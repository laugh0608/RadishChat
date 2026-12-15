//go:build lock01probe && lock01browser

package chat

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const lock03Room = "!lock03:probe.invalid"
const lock03FreshRoom = "!lock03-restored:probe.invalid"
const lock03Path = "/api/v1/lock03-probe/{room}"

const lock03Schema = `
CREATE TABLE lock03_rooms (id TEXT PRIMARY KEY, owner INTEGER NOT NULL, epoch TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1);
CREATE TABLE lock03_devices (id TEXT PRIMARY KEY, account INTEGER NOT NULL, session_hash BLOB NOT NULL UNIQUE);
CREATE TABLE lock03_members (
  room TEXT NOT NULL REFERENCES lock03_rooms, account INTEGER NOT NULL, device TEXT NOT NULL REFERENCES lock03_devices,
  admission INTEGER NOT NULL, floor INTEGER NOT NULL, PRIMARY KEY (room,account)
);
CREATE TABLE lock03_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES lock03_rooms, sender TEXT NOT NULL,
  admission INTEGER NOT NULL, request_id TEXT NOT NULL, fingerprint BLOB NOT NULL, session_id TEXT NOT NULL, ciphertext TEXT NOT NULL,
  sent_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec')*1000 AS INTEGER)),
  UNIQUE(room,sender,request_id), UNIQUE(room,sender,session_id)
);
CREATE TABLE lock03_envelopes (
  message_id INTEGER NOT NULL REFERENCES lock03_messages, target TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(message_id,target)
);
CREATE TABLE lock03_batches (
  room TEXT NOT NULL, device TEXT NOT NULL, admission INTEGER NOT NULL, token TEXT NOT NULL UNIQUE,
  through INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(room,device)
);
CREATE TRIGGER lock03_fail_second_envelope BEFORE INSERT ON lock03_envelopes
WHEN NEW.target='C1' AND (SELECT request_id FROM lock03_messages WHERE id=NEW.message_id)='fixture-write-failure'
BEGIN SELECT RAISE(ABORT,'injected fixture envelope failure'); END;
`

type lock03Probe struct {
	*Server
	restricted bool
	membership bool
}

type lock03Access struct {
	room, device, epoch                            string
	owner, revision, admission, floor, joinedAfter int64
}

func (p lock03Probe) room(w http.ResponseWriter, r *http.Request, u user, run func(*sql.Tx, lock03Access) error) bool {
	ctx := r.Context()
	view := lock03Access{room: r.PathValue("room")}
	err := p.userTransaction(r, u.ID, func(tx *sql.Tx) error {
		var currentEpoch string
		err := tx.QueryRowContext(ctx, `SELECT r.owner,r.revision,r.epoch,i.epoch FROM lock03_rooms r
			CROSS JOIN encryption_instance i WHERE r.id=?`, view.room).Scan(&view.owner, &view.revision, &view.epoch, &currentEpoch)
		if errors.Is(err, sql.ErrNoRows) {
			return errMissing
		}
		if err != nil {
			return err
		}
		if currentEpoch != view.epoch {
			return errEncryptionRecovery
		}
		err = tx.QueryRowContext(ctx, `SELECT d.id,m.admission,m.floor FROM lock03_devices d
			JOIN lock03_members m ON m.account=d.account AND m.device=d.id
			WHERE m.room=? AND d.account=? AND d.session_hash=?`, view.room, u.ID, digest(p.sessionToken(r))).
			Scan(&view.device, &view.admission, &view.floor)
		if errors.Is(err, sql.ErrNoRows) {
			return errMissing
		}
		if err != nil {
			return err
		}
		if p.membership {
			d, err := lookupEncryptionDevice(ctx, tx, u.ID, encryptionDeviceToken(r))
			if err != nil {
				return err
			}
			if d.ID != view.device || d.State != "active" {
				return errEncryptionDevice
			}
			err = tx.QueryRowContext(ctx, "SELECT joined_after FROM lock03_accounts WHERE room=? AND account=?",
				view.room, u.ID).Scan(&view.joinedAfter)
			if errors.Is(err, sql.ErrNoRows) {
				return errMissing
			}
			if err != nil {
				return err
			}
			view.floor = max(view.floor, view.joinedAfter)
		}
		return run(tx, view)
	})
	if err != nil {
		encryptionError(w, "lock03-probe", err)
	}
	return err == nil
}

func (p lock03Probe) roster(w http.ResponseWriter, r *http.Request, u user) {
	targets := []string{}
	var view lock03Access
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		view = m
		var err error
		targets, err = lock03Targets(r, tx, m)
		return err
	}) {
		reply(w, 200, map[string]any{"targets": targets, "epoch": view.epoch, "revision": view.revision,
			"admission": view.admission, "floor": view.floor, "joinedAfter": view.joinedAfter})
	}
}

func lock03Targets(r *http.Request, tx *sql.Tx, m lock03Access) ([]string, error) {
	rows, err := tx.QueryContext(r.Context(), "SELECT device FROM lock03_members WHERE room=? AND device<>? ORDER BY device", m.room, m.device)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []string{}
	for rows.Next() {
		var device string
		if err := rows.Scan(&device); err != nil {
			return nil, err
		}
		list = append(list, device)
	}
	return list, rows.Err()
}

func (p lock03Probe) changeRoster(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Device string
		Admit  bool
	}
	if !readJSON(w, r, &input) {
		return
	}
	ctx := r.Context()
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		if m.owner != u.ID {
			return errEncryptionDevice
		}
		var account int64
		if err := tx.QueryRowContext(ctx, "SELECT account FROM lock03_devices WHERE id=?", input.Device).Scan(&account); err != nil {
			return err
		}
		if account == m.owner {
			return errEncryptionDevice
		}
		// Clear the previous device's group queue and batch before granting a new admission.
		for _, query := range []string{
			`DELETE FROM lock03_envelopes WHERE message_id IN (SELECT id FROM lock03_messages WHERE room=?)
				AND target IN (SELECT device FROM lock03_members WHERE room=? AND account=?)`,
			`DELETE FROM lock03_batches WHERE room=? AND device IN (SELECT device FROM lock03_members WHERE room=? AND account=?)`,
		} {
			if _, err := tx.ExecContext(ctx, query, m.room, m.room, account); err != nil {
				return err
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM lock03_members WHERE room=? AND account=?", m.room, account); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE lock03_rooms SET revision=revision+1 WHERE id=?", m.room); err != nil {
			return err
		}
		if input.Admit {
			_, err := tx.ExecContext(ctx, `INSERT INTO lock03_members
				SELECT ?,?,?,?,coalesce(max(id),0) FROM lock03_messages WHERE room=?`,
				m.room, account, input.Device, m.revision+1, m.room)
			return err
		}
		return nil
	}) {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (p lock03Probe) send(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Epoch      string               `json:"epoch"`
		Revision   int64                `json:"revision"`
		Admission  int64                `json:"admission"`
		RequestID  string               `json:"requestId"`
		Ciphertext json.RawMessage      `json:"ciphertext"`
		Envelopes  []encryptionEnvelope `json:"envelopes"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	var content matrixMegolmMessage
	if !readMatrixPacket(input.Ciphertext, &content) || content.SessionID == "" || input.RequestID == "" {
		fail(w, 400, "invalid probe message")
		return
	}
	canonical, err := json.Marshal(input)
	if err != nil {
		internal(w, "lock03-probe-encode", err)
		return
	}
	fingerprint := sha256.Sum256(canonical)
	var id, sentAt int64
	status := http.StatusOK
	ctx := r.Context()
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		if input.Epoch != m.epoch {
			return errEncryptionEpoch
		}
		if input.Admission != m.admission {
			return errRequestConflict
		}
		var admission int64
		var previous []byte
		err := tx.QueryRowContext(ctx, `SELECT id,sent_at,admission,fingerprint FROM lock03_messages
			WHERE room=? AND sender=? AND request_id=?`, m.room, m.device, input.RequestID).Scan(&id, &sentAt, &admission, &previous)
		if err == nil {
			if admission == m.admission && slices.Equal(previous, fingerprint[:]) {
				return nil
			}
			return errRequestConflict
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if input.Revision != m.revision {
			return errEncryptionVersion
		}
		targets, err := lock03Targets(r, tx, m)
		if err != nil {
			return err
		}
		proposed := make([]string, 0, len(input.Envelopes))
		for _, envelope := range input.Envelopes {
			proposed = append(proposed, envelope.Target)
		}
		slices.Sort(proposed)
		if len(targets) == 0 || !slices.Equal(targets, proposed) {
			return errEncryptionDevice
		}
		if p.restricted {
			if err := checkLock03Envelopes(r, tx, m, input.Envelopes); err != nil {
				return err
			}
		}
		var used bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM lock03_messages WHERE room=? AND sender=? AND session_id=?)`,
			m.room, m.device, content.SessionID).Scan(&used); err != nil {
			return err
		}
		if used {
			return errEncryptionSession
		}
		if err := tx.QueryRowContext(ctx, `INSERT INTO lock03_messages(room,sender,admission,request_id,fingerprint,session_id,ciphertext)
			VALUES(?,?,?,?,?,?,?) RETURNING id,sent_at`, m.room, m.device, m.admission, input.RequestID, fingerprint[:],
			content.SessionID, string(input.Ciphertext)).Scan(&id, &sentAt); err != nil {
			return err
		}
		for _, e := range input.Envelopes {
			if _, err := tx.ExecContext(ctx, "INSERT INTO lock03_envelopes VALUES(?,?,?)", id, e.Target, string(e.Payload)); err != nil {
				return err
			}
		}
		status = http.StatusCreated
		return nil
	}) {
		reply(w, status, map[string]int64{"id": id, "sentAt": sentAt})
	}
}

func (p lock03Probe) pull(w http.ResponseWriter, r *http.Request, u user) {
	type message struct {
		ID         int64           `json:"id"`
		Sender     string          `json:"sender"`
		Room       string          `json:"room"`
		Ciphertext json.RawMessage `json:"ciphertext"`
		Payload    json.RawMessage `json:"payload,omitempty"`
	}
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	limit := -1
	if p.restricted {
		// Page the oldest unconfirmed envelopes regardless of the history cursor.
		after, limit = 0, 50
	}
	items := []message{}
	var token string
	ctx := r.Context()
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		// A saved batch bounds replays. Previously confirmed history is read without its envelope.
		var through int64
		err := tx.QueryRowContext(ctx, `SELECT token,through FROM lock03_batches
			WHERE room=? AND device=? AND admission=? AND confirmed=0`,
			m.room, m.device, m.admission).Scan(&token, &through)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT m.id,m.sender,m.ciphertext,e.payload FROM lock03_messages m
			LEFT JOIN lock03_envelopes e ON e.message_id=m.id AND e.target=?
			WHERE m.room=? AND m.id>? AND (?=0 OR m.id<=?) AND (NOT ? OR e.target IS NOT NULL)
			ORDER BY m.id LIMIT ?`,
			m.device, m.room, max(after, m.floor), through, through, p.restricted, limit)
		if err != nil {
			return err
		}
		defer rows.Close()
		var last int64
		for rows.Next() {
			item := message{Room: m.room}
			var ciphertext string
			var payload sql.NullString
			if err := rows.Scan(&item.ID, &item.Sender, &ciphertext, &payload); err != nil {
				return err
			}
			item.Ciphertext = json.RawMessage(ciphertext)
			if payload.Valid {
				item.Payload = json.RawMessage(payload.String)
				last = item.ID
			}
			items = append(items, item)
		}
		if err := rows.Err(); err != nil || token != "" || last == 0 {
			return err
		}
		token = randomText(24)
		_, err = tx.ExecContext(ctx, `INSERT INTO lock03_batches(room,device,admission,token,through) VALUES(?,?,?,?,?)
			ON CONFLICT(room,device) DO UPDATE SET admission=excluded.admission,token=excluded.token,
			through=excluded.through,confirmed=0`, m.room, m.device, m.admission, token, last)
		return err
	}) {
		reply(w, 200, map[string]any{"messages": items, "token": token})
	}
}

func (p lock03Probe) ack(w http.ResponseWriter, r *http.Request, u user) {
	var input struct{ Token string }
	if !readJSON(w, r, &input) {
		return
	}
	ctx := r.Context()
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		var through int64
		err := tx.QueryRowContext(ctx, `UPDATE lock03_batches SET confirmed=1
			WHERE room=? AND device=? AND admission=? AND token=? RETURNING through`,
			m.room, m.device, m.admission, input.Token).Scan(&through)
		if errors.Is(err, sql.ErrNoRows) {
			return errRequestConflict
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM lock03_envelopes WHERE target=? AND message_id IN
			(SELECT id FROM lock03_messages WHERE room=? AND id<=?)`, m.device, m.room, through)
		return err
	}) {
		if p.restricted && r.URL.Query().Has("dropReply") {
			panic(http.ErrAbortHandler) // Drop the connection after the confirmation commits.
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (p lock03Probe) installRoutes() {
	p.mux.HandleFunc("GET "+lock03Path+"/roster", p.withUser(p.roster))
	if p.membership {
		p.mux.HandleFunc("POST "+lock03Path+"/members", p.withUser(p.members))
		p.mux.HandleFunc("POST "+lock03Path+"/claim", p.withUser(p.claim))
	} else {
		p.mux.HandleFunc("POST "+lock03Path+"/roster", p.withUser(p.changeRoster))
	}
	p.mux.HandleFunc("POST "+lock03Path+"/send", p.withUser(p.send))
	p.mux.HandleFunc("GET "+lock03Path+"/pull", p.withUser(p.pull))
	p.mux.HandleFunc("POST "+lock03Path+"/ack", p.withUser(p.ack))
}

func lock03BrowserAssets(t *testing.T, s *Server) {
	t.Helper()
	repo := filepath.Join("..", "..")
	fixture := filepath.Join(repo, "testdata", "lock-03-group")
	sdk := filepath.Join(repo, "web", "node_modules", "@matrix-org", "matrix-sdk-crypto-wasm")
	for name, file := range map[string]string{
		"browser.mjs": filepath.Join(fixture, "browser.mjs"), "sdk-fixture.mjs": filepath.Join(fixture, "sdk-fixture.mjs"),
		"sas-fixture.mjs":                        filepath.Join(fixture, "sas-fixture.mjs"),
		"backup-fixture.mjs":                     filepath.Join(fixture, "backup-fixture.mjs"),
		"sdk/index.mjs":                          filepath.Join(sdk, "index.mjs"),
		"sdk/pkg/matrix_sdk_crypto_wasm_bg.js":   filepath.Join(sdk, "pkg", "matrix_sdk_crypto_wasm_bg.js"),
		"sdk/pkg/matrix_sdk_crypto_wasm_bg.wasm": filepath.Join(sdk, "pkg", "matrix_sdk_crypto_wasm_bg.wasm"),
	} {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		s.mux.HandleFunc("GET /lock03-ui/"+name, func(w http.ResponseWriter, _ *http.Request) {
			if strings.HasSuffix(name, ".wasm") {
				w.Header().Set("Content-Type", "application/wasm")
			} else {
				w.Header().Set("Content-Type", "text/javascript")
			}
			_, _ = w.Write(data)
		})
	}
	s.mux.HandleFunc("GET /lock03-ui", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", strings.Replace(webPolicy, "script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';", 1))
		_, _ = fmt.Fprint(w, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>LOCK-03 群聊探针</title><script type="module" src="/lock03-ui/browser.mjs"></script></html>`)
	})
}

func lock03Sessions(t *testing.T, i instance, register bool, room string) {
	t.Helper()
	tokens := map[string]string{}
	e := func(query string, args ...any) {
		t.Helper()
		if _, err := i.s.db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	base := i.host.URL
	origin, err := url.Parse(base)
	if err != nil {
		t.Fatal(err)
	}
	for _, device := range []struct{ id, username string }{{"A1", "alice"}, {"B1", "bob"}, {"B2", "bob"}, {"C1", "carol"}} {
		client := encryptionTestClient(t, i)
		var u user
		creds := credentials{Username: device.username, Password: encryptionTestPassword}
		if register && device.id != "B2" {
			call(t, client, base, "POST", "/register", creds, 201, &u)
		} else {
			call(t, client, base, "POST", "/login", creds, 200, &u)
		}
		for _, cookie := range client.Jar.Cookies(origin) {
			if cookie.Name == "__Host-"+sessionCookie {
				tokens[device.id] = cookie.Value
				break
			}
		}
		if tokens[device.id] == "" {
			t.Fatal("missing fixture cookie")
		}
		e(`INSERT INTO lock03_devices VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET session_hash=excluded.session_hash`,
			device.id, u.ID, digest(tokens[device.id]))
	}
	e(`INSERT INTO lock03_rooms(id,owner,epoch)
		SELECT ?,d.account,i.epoch FROM lock03_devices d CROSS JOIN encryption_instance i WHERE d.id='A1'`, room)
	e(`INSERT INTO lock03_members SELECT ?,account,id,1,0 FROM lock03_devices WHERE id IN ('A1','B1')`, room)
	i.s.mux.HandleFunc("GET /lock03-session/{device}", func(w http.ResponseWriter, r *http.Request) {
		token := tokens[r.PathValue("device")]
		if token == "" {
			http.NotFound(w, r)
			return
		}
		i.s.setSession(w, token)
		http.Redirect(w, r, "/lock03-ui", http.StatusSeeOther)
	})
}

func TestLOCK03BrowserGroupProbe(t *testing.T) {
	cli := os.Getenv("LOCK03_PLAYWRIGHT_CLI")
	if cli == "" {
		t.Fatal("run testdata/lock-03-group/run-browser-probe.sh")
	}
	dir := t.TempDir()
	i := encryptionTestInstance(t, filepath.Join(dir, "active.sqlite"), "")
	if _, err := i.s.db.Exec(lock03Schema); err != nil {
		t.Fatal(err)
	}
	lock03Sessions(t, i, true, lock03Room)
	lock03BrowserAssets(t, i.s)
	lock03Probe{Server: i.s}.installRoutes()
	snapshot := filepath.Join(dir, "snapshot.sqlite")
	restoredPath := filepath.Join(dir, "restored.sqlite")
	oldWirePath := filepath.Join(dir, "before-snapshot.json")
	i.s.mux.HandleFunc("POST /lock03-snapshot", func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Wire string }
		if !readJSON(w, r, &input) {
			return
		}
		if err := BackupDatabase(r.Context(), i.cfg.Database, snapshot); err != nil {
			t.Errorf("backup group fixture: %v", err)
			fail(w, 500, "fixture backup failed")
			return
		}
		if err := os.WriteFile(oldWirePath, []byte(input.Wire), 0600); err != nil {
			t.Errorf("save frozen group fixture request: %v", err)
			fail(w, 500, "fixture write failed")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	spki := sha256.Sum256(i.host.Certificate().RawSubjectPublicKeyInfo)
	if !t.Run("active", func(t *testing.T) {
		runLockBrowserScenario(t, cli, i.host.URL+"/lock03-ui", "../lock-03-group/browser-scenario.js",
			"LOCK03_BROWSER_GROUP_PASSED", base64.StdEncoding.EncodeToString(spki[:]))
	}) {
		return
	}
	checkDBInt(t, i.s.db, "SELECT count(*) FROM messages", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM lock03_messages WHERE instr(ciphertext,'LOCK03_SYNTHETIC')>0", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM lock03_messages WHERE request_id='fixture-write-failure'", 0)

	i.host.Close()
	if err := i.s.Close(); err != nil {
		t.Fatal(err)
	}
	if err := CopyDatabase(t.Context(), snapshot, restoredPath); err != nil {
		t.Fatal(err)
	}
	restored := encryptionTestInstance(t, restoredPath, "")
	lock03Sessions(t, restored, false, lock03FreshRoom)
	lock03BrowserAssets(t, restored.s)
	lock03Probe{Server: restored.s}.installRoutes()
	oldWire, err := os.ReadFile(oldWirePath)
	if err != nil {
		t.Fatal(err)
	}
	restored.s.mux.HandleFunc("GET /lock03-old-wire", func(w http.ResponseWriter, _ *http.Request) {
		reply(w, 200, map[string]string{"wire": string(oldWire)})
	})
	restoredSPKI := sha256.Sum256(restored.host.Certificate().RawSubjectPublicKeyInfo)
	t.Run("restored", func(t *testing.T) {
		runLockBrowserScenario(t, cli, restored.host.URL+"/lock03-ui#restored", "../lock-03-group/browser-scenario.js",
			"LOCK03_BROWSER_RESTORE_PASSED", base64.StdEncoding.EncodeToString(restoredSPKI[:]))
	})
}
