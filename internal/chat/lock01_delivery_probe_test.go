//go:build lock01probe

package chat

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync/atomic"
	"testing"
	"time"
)

// These tables and routes exist only in the explicitly enabled integration test.
const lockProbeSchema = `
CREATE TABLE probe_versions (account INTEGER PRIMARY KEY REFERENCES users(id), version INTEGER NOT NULL);
CREATE TABLE probe_devices (
  id TEXT PRIMARY KEY, account INTEGER NOT NULL REFERENCES probe_versions(account),
  session_digest BLOB NOT NULL UNIQUE, confirmed INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE probe_deliveries (
  id INTEGER PRIMARY KEY, room INTEGER NOT NULL REFERENCES rooms(id),
  sender TEXT NOT NULL REFERENCES probe_devices(id), request_id TEXT NOT NULL,
  digest BLOB NOT NULL, ciphertext TEXT NOT NULL, UNIQUE (room, sender, request_id)
);
CREATE TABLE probe_envelopes (
  delivery INTEGER NOT NULL REFERENCES probe_deliveries(id), target TEXT NOT NULL REFERENCES probe_devices(id),
  payload TEXT NOT NULL, PRIMARY KEY (delivery, target)
);`

var (
	errProbeDevice = errors.New("device-ineligible")
	errProbeRoster = errors.New("device-list-changed")
)

type lockProbeEnvelope struct {
	Target  string          `json:"target"`
	Payload json.RawMessage `json:"payload"`
}

type lockProbeRequest struct {
	RequestID     string              `json:"requestId"`
	SenderVersion int                 `json:"senderVersion"`
	PeerVersion   int                 `json:"peerVersion"`
	Ciphertext    json.RawMessage     `json:"ciphertext"`
	Envelopes     []lockProbeEnvelope `json:"envelopes"`
}

type lockProbeMembership struct {
	room, account, peer        int64
	device                     string
	senderVersion, peerVersion int
}

type lockDeliveryProbe struct{ *Server }

func (p lockDeliveryProbe) withDevice(w http.ResponseWriter, r *http.Request, u user, action func(*sql.Tx, lockProbeMembership) error) bool {
	ctx := r.Context()
	m := lockProbeMembership{room: intID(r.PathValue("room")), account: u.ID}
	err := p.userTransaction(r, u.ID, func(tx *sql.Tx) error {
		member, err := access(r, tx, m.room, m.account)
		if err != nil {
			return err
		}
		if member.roomKind != "direct" {
			return errMissing
		}
		err = tx.QueryRowContext(ctx, `SELECT d.id, v.version FROM probe_devices d JOIN probe_versions v ON v.account=d.account
			WHERE d.account=? AND d.session_digest=? AND d.active=1 AND d.confirmed=1`, m.account, digest(p.sessionToken(r))).Scan(&m.device, &m.senderVersion)
		if errors.Is(err, sql.ErrNoRows) {
			return errProbeDevice
		}
		if err != nil {
			return err
		}
		err = tx.QueryRowContext(ctx, `SELECT v.account, v.version FROM members m JOIN probe_versions v ON v.account=m.user_id
			WHERE m.room_id=? AND m.user_id<>?`, m.room, m.account).Scan(&m.peer, &m.peerVersion)
		if errors.Is(err, sql.ErrNoRows) {
			return errMissing
		}
		if err != nil {
			return err
		}
		return action(tx, m)
	})
	switch {
	case err == nil:
		return true
	case errors.Is(err, errProbeDevice):
		fail(w, http.StatusForbidden, errProbeDevice.Error())
	case errors.Is(err, errProbeRoster):
		fail(w, http.StatusConflict, errProbeRoster.Error())
	default:
		roomError(w, "lock01-probe", err)
	}
	return false
}

func (p lockDeliveryProbe) directory(w http.ResponseWriter, r *http.Request, u user) {
	result := struct {
		SenderVersion int      `json:"senderVersion"`
		PeerVersion   int      `json:"peerVersion"`
		Devices       []string `json:"devices"`
	}{Devices: []string{}}
	if p.withDevice(w, r, u, func(tx *sql.Tx, m lockProbeMembership) error {
		result.SenderVersion, result.PeerVersion = m.senderVersion, m.peerVersion
		rows, err := tx.QueryContext(r.Context(), `SELECT id FROM probe_devices WHERE account=? AND active=1 ORDER BY id`, m.peer)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var device string
			if err := rows.Scan(&device); err != nil {
				return err
			}
			result.Devices = append(result.Devices, device)
		}
		return rows.Err()
	}) {
		reply(w, http.StatusOK, result)
	}
}

func (p lockDeliveryProbe) send(w http.ResponseWriter, r *http.Request, u user) {
	var input lockProbeRequest
	if !readJSON(w, r, &input) {
		return
	}
	if input.RequestID == "" || len(input.Ciphertext) == 0 {
		fail(w, http.StatusBadRequest, "missing delivery fields")
		return
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		internal(w, "lock01-probe", err)
		return
	}
	fingerprint := sha256.Sum256(encoded)
	status := http.StatusOK
	var id int64
	ctx := r.Context()
	if p.withDevice(w, r, u, func(tx *sql.Tx, m lockProbeMembership) error {
		var existing []byte
		err := tx.QueryRowContext(ctx, `SELECT id, digest FROM probe_deliveries WHERE room=? AND sender=? AND request_id=?`,
			m.room, m.device, input.RequestID).Scan(&id, &existing)
		switch {
		case err == nil && bytes.Equal(existing, fingerprint[:]):
			return nil
		case err == nil:
			return errRequestConflict
		case !errors.Is(err, sql.ErrNoRows):
			return err
		}
		if input.SenderVersion != m.senderVersion || input.PeerVersion != m.peerVersion {
			return errProbeRoster
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO probe_deliveries(room, sender, request_id, digest, ciphertext)
			VALUES (?, ?, ?, ?, ?) RETURNING id`, m.room, m.device, input.RequestID, fingerprint[:], string(input.Ciphertext)).Scan(&id); err != nil {
			return err
		}
		for _, e := range input.Envelopes {
			result, err := tx.ExecContext(ctx, `INSERT INTO probe_envelopes(delivery, target, payload)
				SELECT ?, id, ? FROM probe_devices WHERE id=? AND active=1 AND confirmed=1 AND account IN (?, ?)`,
				id, string(e.Payload), e.Target, m.account, m.peer)
			if err != nil {
				return err
			}
			count, err := result.RowsAffected()
			if err != nil {
				return err
			}
			if count != 1 {
				return errProbeDevice
			}
		}
		status = http.StatusCreated
		return nil
	}) {
		reply(w, status, map[string]int64{"id": id})
	}
}

func (p lockDeliveryProbe) pull(w http.ResponseWriter, r *http.Request, u user) {
	after, limit := int64(0), int64(-1)
	if r.URL.Query().Has("after") {
		var err error
		after, err = strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
		if err != nil || after < 0 {
			fail(w, http.StatusBadRequest, "invalid probe cursor")
			return
		}
		limit = 1
	}
	type delivery struct {
		ID         int64           `json:"id"`
		Ciphertext json.RawMessage `json:"ciphertext"`
		Envelope   json.RawMessage `json:"envelope"`
	}
	result := []delivery{}
	if p.withDevice(w, r, u, func(tx *sql.Tx, m lockProbeMembership) error {
		rows, err := tx.QueryContext(r.Context(), `SELECT d.id, d.ciphertext, e.payload FROM probe_deliveries d
			JOIN probe_envelopes e ON e.delivery=d.id WHERE d.room=? AND e.target=? AND d.id>?
			ORDER BY d.id LIMIT ?`, m.room, m.device, after, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item delivery
			var ciphertext, envelope string
			if err := rows.Scan(&item.ID, &ciphertext, &envelope); err != nil {
				return err
			}
			item.Ciphertext, item.Envelope = json.RawMessage(ciphertext), json.RawMessage(envelope)
			result = append(result, item)
		}
		return rows.Err()
	}) {
		reply(w, http.StatusOK, result)
	}
}

const lockProbeRoute = "/api/v1/lock01-probe/{room}"

func (p lockDeliveryProbe) register(t *testing.T, loseConfirmation bool) {
	p.mux.HandleFunc("GET "+lockProbeRoute+"/devices", p.withUser(p.directory))
	p.mux.HandleFunc("POST "+lockProbeRoute+"/send", p.withUser(p.send))
	p.mux.HandleFunc("GET "+lockProbeRoute+"/pull", p.withUser(p.pull))
	p.mux.HandleFunc("DELETE "+lockProbeRoute+"/devices/{device}", p.withUser(p.revoke))
	if loseConfirmation {
		var drops atomic.Int32
		p.mux.HandleFunc("POST "+lockProbeRoute+"/drop-confirmation", p.withUser(func(w http.ResponseWriter, r *http.Request, u user) {
			result := httptest.NewRecorder()
			p.send(result, r, u)
			want := http.StatusCreated
			if drops.Add(1) > 1 {
				// Chromium can replay the POST after losing the connection before it sees headers.
				want = http.StatusOK
			}
			if result.Code != want {
				t.Errorf("write before dropping confirmation returned %d, want %d", result.Code, want)
				w.WriteHeader(result.Code)
				return
			}
			t.Logf("dropping HTTP %d confirmation", result.Code)
			conn, _, err := http.NewResponseController(w).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			conn.Close()
		}))
	}
}

func newLockProbeRoom(t *testing.T, i instance, extraBobDevices ...string) (room, map[string]string) {
	t.Helper()
	a, alice := addUser(t, i.host.URL, "alice")
	b, bob := addUser(t, i.host.URL, "bob")
	var direct room
	call(t, a, i.host.URL, "POST", "/rooms/direct", map[string]string{"username": "bob"}, http.StatusOK, &direct)
	if _, err := i.s.db.Exec(lockProbeSchema); err != nil {
		t.Fatal(err)
	}
	if _, err := i.s.db.Exec(`INSERT INTO probe_versions VALUES (?, 1), (?, 1)`, alice.ID, bob.ID); err != nil {
		t.Fatal(err)
	}
	clients := map[string]*http.Client{"A1": a, "B1": b}
	for _, id := range extraBobDevices {
		clients[id] = browser(t)
		call(t, clients[id], i.host.URL, "POST", "/login", credentials{Username: "bob", Password: "fixture-only-password"}, http.StatusOK)
	}
	return direct, seedLockProbeDevices(t, i, clients, alice.ID, bob.ID)
}

func (p lockDeliveryProbe) revoke(w http.ResponseWriter, r *http.Request, u user) {
	ctx := r.Context()
	target := r.PathValue("device")
	if p.withDevice(w, r, u, func(tx *sql.Tx, m lockProbeMembership) error {
		var revoked string
		err := tx.QueryRowContext(ctx, `UPDATE probe_devices SET active=0 WHERE id=? AND account=? AND active=1 RETURNING id`,
			target, m.account).Scan(&revoked)
		if errors.Is(err, sql.ErrNoRows) {
			return errProbeDevice
		}
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE probe_versions SET version=version+1 WHERE account=?`, m.account); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM probe_envelopes WHERE target=?`, target)
		return err
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func TestLOCK01DeliveryIntegration(t *testing.T) {
	for _, scenario := range []struct {
		name                  string
		deliveries, envelopes int
	}{
		{"delivery", 1, 2},
		{"revoke_before_send", 2, 2},
		{"send_before_revoke", 1, 1},
		{"partial_write_rollback", 0, 0},
		{"lost_confirmation", 1, 1},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			i := newInstance(t, Config{Registration: RegistrationOpen})
			var sqliteVersion string
			if err := i.s.db.QueryRow(`SELECT sqlite_version()`).Scan(&sqliteVersion); err != nil {
				t.Fatal(err)
			}
			t.Logf("SQLite %s", sqliteVersion)
			direct, cookies := newLockProbeRoom(t, i, "B2", "B3")
			probe := lockDeliveryProbe{i.s}
			probe.register(t, scenario.name == "lost_confirmation")
			if scenario.name == "partial_write_rollback" {
				if _, err := i.s.db.Exec(`CREATE TRIGGER probe_fail_second_envelope BEFORE INSERT ON probe_envelopes
					WHEN NEW.target='B2' AND EXISTS (SELECT 1 FROM probe_envelopes WHERE delivery=NEW.delivery AND target='B1')
					BEGIN SELECT RAISE(ABORT, 'probe failed after the first envelope'); END`); err != nil {
					t.Fatal(err)
				}
			}
			input, err := json.Marshal(map[string]any{"origin": i.host.URL, "room": direct.ID, "cookies": cookies, "scenario": scenario.name})
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			script := filepath.Join("..", "..", "testdata", "lock-01-delivery", "integration-probe.cjs")
			cmd := exec.CommandContext(ctx, "node", script)
			cmd.Stdin = bytes.NewReader(input)
			output, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("Matrix WASM probe: %v\n%s", err, output)
			}
			t.Logf("%s", bytes.TrimSpace(output))
			var deliveries, envelopes, ordinary, plaintext int
			err = i.s.db.QueryRow(`SELECT (SELECT count(*) FROM probe_deliveries), (SELECT count(*) FROM probe_envelopes),
				(SELECT count(*) FROM messages),
				(SELECT count(*) FROM probe_deliveries WHERE instr(ciphertext, 'SYNTHETIC_LOCK01') > 0) +
				(SELECT count(*) FROM probe_envelopes WHERE instr(payload, 'SYNTHETIC_LOCK01') > 0)`).
				Scan(&deliveries, &envelopes, &ordinary, &plaintext)
			if err != nil {
				t.Fatal(err)
			}
			if deliveries != scenario.deliveries || envelopes != scenario.envelopes || ordinary != 0 {
				t.Fatalf("stored deliveries/envelopes/ordinary messages = %d/%d/%d, want %d/%d/0",
					deliveries, envelopes, ordinary, scenario.deliveries, scenario.envelopes)
			}
			if plaintext != 0 {
				t.Fatal("encrypted storage contains the synthetic message marker in plaintext")
			}
		})
	}
}

func seedLockProbeDevices(t *testing.T, i instance, clients map[string]*http.Client, alice, bob int64) map[string]string {
	t.Helper()
	origin, err := url.Parse(i.host.URL)
	if err != nil {
		t.Fatal(err)
	}
	cookies := make(map[string]string, len(clients))
	for id, client := range clients {
		account := bob
		if id == "A1" {
			account = alice
		}
		for _, cookie := range client.Jar.Cookies(origin) {
			if cookie.Name != sessionCookie {
				continue
			}
			if _, err := i.s.db.Exec(`INSERT INTO probe_devices(id, account, session_digest, confirmed) VALUES (?, ?, ?, ?)`,
				id, account, digest(cookie.Value), id != "B3"); err != nil {
				t.Fatal(err)
			}
			cookies[id] = cookie.String()
		}
		if _, found := cookies[id]; !found {
			t.Fatalf("device %s has no account session", id)
		}
	}
	return cookies
}
