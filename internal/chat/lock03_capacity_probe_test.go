//go:build lock01probe && lock01browser

package chat

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// Fixed identifiers let the SDK share its directory with the original probe.
// Both probes upload and activate via the unmodified HTTPS handlers.
func lock03DeviceFixture(t *testing.T, i instance) {
	t.Helper()
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := i.s.db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO encryption_accounts(user_id,matrix_id)
		SELECT id,'@'||username||':probe.invalid' FROM users`)
	tokens := map[string]string{}
	for _, id := range []string{"A1", "B1", "B2", "C1"} {
		tokens[id] = randomText(32)
		exec(`INSERT INTO encryption_devices(id,user_id,epoch,state,token_hash,enrollment_until,expires)
			SELECT id,account,epoch,'pending',?,unixepoch()+900,unixepoch()+3600
			FROM lock03_devices CROSS JOIN encryption_instance WHERE id=?`, digest(tokens[id]), id)
	}
	i.s.mux.HandleFunc("POST /lock03-credentials", i.s.withUser(func(w http.ResponseWriter, r *http.Request, u user) {
		var id string
		if err := i.s.db.QueryRowContext(r.Context(), `SELECT id FROM lock03_devices WHERE account=? AND session_hash=?`,
			u.ID, digest(i.s.sessionToken(r))).Scan(&id); err != nil {
			t.Errorf("test device lookup: %v", err)
			fail(w, 403, "missing test device")
			return
		}
		i.s.setCookie(w, encryptionDeviceCookie, tokens[id], "/", 3600)
		w.WriteHeader(http.StatusNoContent)
	}))
}

// Only the first batch uses private rooms to restrict one-time key claims.
func lock03ClaimFixture(t *testing.T, i instance) {
	t.Helper()
	lock03DeviceFixture(t, i)
	for _, pair := range [][2]string{{"A1", "B1"}, {"A1", "C1"}, {"B1", "C1"}} {
		a, b := pair[0], pair[1]
		if _, err := i.s.db.Exec(`INSERT INTO encryption_rooms SELECT ?,min(a.account,b.account),max(a.account,b.account)
			FROM lock03_devices a CROSS JOIN lock03_devices b WHERE a.id=? AND b.id=?;
			INSERT INTO encryption_device_pairs SELECT ?,?,?,epoch FROM encryption_instance`, a+b, a, b, a+b, a, b); err != nil {
			t.Fatal(err)
		}
	}
}

func checkLock03Envelopes(r *http.Request, tx *sql.Tx, m lock03Access, envelopes []encryptionEnvelope) error {
	ctx := r.Context()
	curve := func(id string) (string, error) {
		var encoded string
		err := tx.QueryRowContext(ctx, `SELECT device_keys FROM encryption_devices WHERE id=? AND state='active' AND epoch=?`, id, m.epoch).Scan(&encoded)
		if err != nil {
			return "", err
		}
		var keys matrixDeviceKeys
		if err := json.Unmarshal([]byte(encoded), &keys); err != nil {
			return "", err
		}
		return keys.Keys["curve25519:"+id], nil
	}
	sender, err := curve(m.device)
	if err != nil {
		return err
	}
	for _, e := range envelopes {
		target, err := curve(e.Target)
		if err != nil {
			return err
		}
		var packet matrixOlmEnvelope
		if !readMatrixPacket(e.Payload, &packet) || packet.SenderKey != sender || len(packet.Ciphertext) != 1 ||
			packet.Ciphertext[target].Type == nil || packet.Algorithm != "m.olm.v1.curve25519-aes-sha2" {
			return errEncryptionDevice
		}
		var queued int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM lock03_envelopes e JOIN lock03_messages msg ON msg.id=e.message_id
			WHERE msg.room=? AND e.target=?`, m.room, e.Target).Scan(&queued); err != nil {
			return err
		}
		if queued >= encryptionQueueLimit {
			return errEncryptionCapacity
		}
	}
	return nil
}

func (p lock03Probe) counts(w http.ResponseWriter, r *http.Request, u user) {
	result := map[string]int{"limit": encryptionQueueLimit}
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		for name, query := range map[string]string{
			"messages": "SELECT count(*) FROM lock03_messages",
			"pages":    "PRAGMA page_count",
			"pageSize": "PRAGMA page_size",
			"b1Claims": "SELECT count(*) FROM encryption_one_time_keys WHERE device_id='B1' AND consumed=1",
			"b2Claims": "SELECT count(*) FROM encryption_one_time_keys WHERE device_id='B2' AND consumed=1",
			"c1Claims": "SELECT count(*) FROM encryption_one_time_keys WHERE device_id='C1' AND consumed=1",
		} {
			var count int
			if err := tx.QueryRowContext(r.Context(), query).Scan(&count); err != nil {
				return err
			}
			result[name] = count
		}
		for _, id := range []string{"A1", "B1", "B2", "C1"} {
			var count int
			if err := tx.QueryRowContext(r.Context(), "SELECT count(*) FROM lock03_envelopes WHERE target=?", id).Scan(&count); err != nil {
				return err
			}
			result[id] = count
		}
		return nil
	}) {
		reply(w, 200, result)
	}
}

func TestLOCK03RestrictedDelivery(t *testing.T) {
	cli := os.Getenv("LOCK03_PLAYWRIGHT_CLI")
	if cli == "" {
		t.Fatal("run testdata/lock-03-group/run-browser-probe.sh")
	}
	for _, mode := range []string{"cold", "partial", "warm"} {
		t.Run(mode, func(t *testing.T) {
			i := encryptionTestInstance(t, filepath.Join(t.TempDir(), "claims.sqlite"), "")
			if _, err := i.s.db.Exec(lock03Schema); err != nil {
				t.Fatal(err)
			}
			lock03Sessions(t, i, true, lock03Room)
			lock03ClaimFixture(t, i)
			lock03BrowserAssets(t, i.s)
			p := lock03Probe{Server: i.s, restricted: true}
			p.installRoutes()
			p.mux.HandleFunc("GET "+lock03Path+"/counts", p.withUser(p.counts))
			spki := sha256.Sum256(i.host.Certificate().RawSubjectPublicKeyInfo)
			runLockBrowserScenario(t, cli, i.host.URL+"/lock03-ui#"+mode, "../lock-03-group/capacity-scenario.js",
				"LOCK03_RESTRICTED_PASSED", base64.StdEncoding.EncodeToString(spki[:]))
			checkDBInt(t, i.s.db, "SELECT count(*) FROM messages", 0)
			checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages", 0)
			checkDBInt(t, i.s.db, "SELECT count(*) FROM lock03_envelopes", 0)
			checkDBInt(t, i.s.db, "SELECT count(*) FROM lock03_messages WHERE instr(ciphertext,'LOCK03_SYNTHETIC')>0", 0)
			checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_one_time_keys WHERE device_id='B2' AND consumed=1", 0)
			checkDBInt(t, i.s.db, "SELECT count(DISTINCT device_id) FROM encryption_one_time_keys WHERE consumed=1 AND device_id IN ('B1','C1')", 2)
		})
	}
}
