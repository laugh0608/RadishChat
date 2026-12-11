//go:build lock01probe && lock01browser

package chat

import (
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
)

func TestLOCK02BrowserExpiry(t *testing.T) {
	webDir, cli := os.Getenv("LOCK01_WEB_DIR"), os.Getenv("LOCK01_PLAYWRIGHT_CLI")
	entries, err := filepath.Glob(filepath.Join(webDir, "assets", "lock01-entry-*.js"))
	if webDir == "" || cli == "" || err != nil || len(entries) != 1 {
		t.Fatal("run testdata/lock-01-delivery/run-browser-probe.sh to build the browser fixture")
	}
	i := encryptionTestInstance(t, filepath.Join(t.TempDir(), "lock02.sqlite"), webDir)
	installChatBrowserPage(i.s, entries[0])
	installExpiryProbe(t, i.s)
	fixtureSPKI := sha256.Sum256(i.host.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, i.host.URL+"/lock01-chat#lock02-probe",
		"browser-chat-scenario.js", "LOCK02_EXPIRY_PROBE_PASSED", base64.StdEncoding.EncodeToString(fixtureSPKI[:]))
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages", 6)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM lock02_probe_deadlines", 4)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_envelopes", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_backup_keys", 2)
	checkDBInt(t, i.s.db, `SELECT count(*) FROM encryption_backup_keys k
		JOIN encryption_messages m ON m.room_id=k.room_id AND m.session_id=k.session_id
		JOIN lock02_probe_deadlines d ON d.message_id=m.id`, 0)
}

func installExpiryProbe(t *testing.T, s *Server) {
	t.Helper()
	if _, err := s.db.Exec(`CREATE TABLE lock02_probe_deadlines (
		message_id TEXT PRIMARY KEY REFERENCES encryption_messages(id), expires_at INTEGER NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	var clock atomic.Int64
	s.mux.HandleFunc("POST /lock02-probe/deadlines", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			ID        string `json:"id"`
			ExpiresAt int64  `json:"expiresAt"`
		}
		if !readJSON(w, r, &input) {
			return
		}
		if _, err := s.db.ExecContext(r.Context(), "INSERT INTO lock02_probe_deadlines VALUES (?,?)", input.ID, input.ExpiresAt); err != nil {
			t.Errorf("seed probe deadline: %v", err)
			fail(w, 500, "could not seed deadline")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	s.mux.HandleFunc("POST /lock02-probe/clock", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Now int64 `json:"now"`
		}
		if !readJSON(w, r, &input) {
			return
		}
		// Simulate cleanup while leaving LOCK-01's batch token and upper bound intact.
		if _, err := s.db.ExecContext(r.Context(), `DELETE FROM encryption_envelopes WHERE message_id IN
			(SELECT message_id FROM lock02_probe_deadlines WHERE expires_at<=?)`, input.Now); err != nil {
			t.Errorf("advance probe clock: %v", err)
			fail(w, 500, "could not advance clock")
			return
		}
		clock.Store(input.Now)
		w.WriteHeader(http.StatusNoContent)
	})
	s.mux.HandleFunc("GET /lock02-probe/rooms/{room}/messages/{message}", func(w http.ResponseWriter, r *http.Request) {
		original := r.Clone(r.Context())
		original.URL.Path = "/api/v1/encryption/rooms/" + r.PathValue("room") + "/messages/" + r.PathValue("message")
		original.URL.RawPath = ""
		result := httptest.NewRecorder()
		s.ServeHTTP(result, original)
		if result.Code == http.StatusOK {
			var expired bool
			if err := s.db.QueryRowContext(r.Context(), `SELECT EXISTS (
				SELECT 1 FROM lock02_probe_deadlines WHERE message_id=? AND expires_at<=?
			)`, r.PathValue("message"), clock.Load()).Scan(&expired); err != nil {
				t.Errorf("read probe deadline: %v", err)
				fail(w, 500, "could not read deadline")
				return
			}
			if expired {
				fail(w, http.StatusGone, "probe-message-expired")
				return
			}
		}
		for key, values := range result.Header() {
			w.Header()[key] = values
		}
		w.WriteHeader(result.Code)
		_, _ = w.Write(result.Body.Bytes())
	})
}
