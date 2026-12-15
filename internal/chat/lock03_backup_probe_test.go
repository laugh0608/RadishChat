//go:build lock01probe && lock01browser

package chat

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
)

// Run the same device, private-chat and backup handlers on both sides of a
// real snapshot. Only the source enables new timed messages.
func lock03BackupInstance(t *testing.T, path string, timed bool) (instance, error) {
	host := httptest.NewUnstartedServer(nil)
	cfg := Config{PublicURL: "https://" + host.Listener.Addr().String(), Database: path,
		Registration: RegistrationOpen, EncryptionDeviceKeys: true, EncryptionTimedMessages: timed}
	s, err := New(cfg)
	if err != nil {
		host.Close()
		return instance{}, err
	}
	lock03Probe{Server: s, restricted: true, membership: true}.installRoutes()
	host.Config.Handler = s
	if timed {
		host.Config.Handler = lock03DropFirstBackupReceipt(s)
	}
	host.StartTLS()
	t.Cleanup(func() { host.Close(); s.Close() })
	return instance{s: s, cfg: cfg, host: host}, nil
}

// Observe the real handler after commit. Neither the mixed rejection nor
// the timed-only control saves a key, so both replies must pass through.
func lock03DropFirstBackupReceipt(s *Server) http.Handler {
	var dropped atomic.Bool
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut || !strings.HasPrefix(r.URL.Path, "/api/v1/encryption/backups/") {
			s.ServeHTTP(w, r)
			return
		}
		result := httptest.NewRecorder()
		s.ServeHTTP(result, r)
		var receipt struct {
			Count int
			ETag  string
		}
		if result.Code == http.StatusOK && json.Unmarshal(result.Body.Bytes(), &receipt) == nil &&
			receipt.Count == 1 && receipt.ETag == "1" && dropped.CompareAndSwap(false, true) {
			// Send headers but no receipt bytes. Closing before any response
			// would let the browser transparently retry the idempotent PUT.
			w.Header().Set("Content-Length", strconv.Itoa(result.Body.Len()))
			w.WriteHeader(http.StatusOK)
			w.(http.Flusher).Flush()
			panic(http.ErrAbortHandler)
		}
		for key, values := range result.Header() {
			w.Header()[key] = values
		}
		w.WriteHeader(result.Code)
		_, _ = w.Write(result.Body.Bytes())
	})
}

func TestLOCK03BackupIsolation(t *testing.T) {
	cli := os.Getenv("LOCK03_PLAYWRIGHT_CLI")
	if cli == "" {
		t.Fatal("run testdata/lock-03-group/run-browser-probe.sh")
	}
	dir := t.TempDir()
	snapshot, restored := filepath.Join(dir, "snapshot.sqlite"), filepath.Join(dir, "restored.sqlite")
	source, err := lock03BackupInstance(t, filepath.Join(dir, "source.sqlite"), true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.s.db.Exec(lock03Schema); err != nil {
		t.Fatal(err)
	}
	lock03Sessions(t, source, true, lock03Room)
	lock03DeviceFixture(t, source)
	// The earlier membership test deliberately faults B1 revocation. A snapshot
	// sanitizes every device, so don't arm that unrelated fault here.
	if _, err := source.s.db.Exec(lock03MembershipSchema + "DELETE FROM lock03_fault;"); err != nil {
		t.Fatal(err)
	}
	lock03BrowserAssets(t, source.s)
	source.s.mux.HandleFunc("POST /lock03-snapshot", func(w http.ResponseWriter, r *http.Request) {
		if err := BackupDatabase(r.Context(), source.cfg.Database, snapshot); err != nil {
			t.Errorf("snapshot: %v", err)
			fail(w, 500, "fixture snapshot failed")
			return
		}
		w.WriteHeader(204)
	})
	// Start recovery from a separate test driver so both the original HTTPS
	// listener and database can close before the snapshot is copied.
	ready := make(chan *Server, 1)
	control := http.NewServeMux()
	control.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"origin": source.host.URL})
	})
	control.HandleFunc("POST /restore", func(w http.ResponseWriter, r *http.Request) {
		source.host.Close()
		if err := source.s.Close(); err != nil {
			t.Errorf("stop original instance: %v", err)
			fail(w, 500, "fixture stop failed")
			return
		}
		if err := CopyDatabase(r.Context(), snapshot, restored); err != nil {
			t.Errorf("restore: %v", err)
			fail(w, 500, "fixture restore failed")
			return
		}
		fresh, err := lock03BackupInstance(t, restored, false)
		if err != nil {
			t.Errorf("start restored: %v", err)
			fail(w, 500, "fixture start failed")
			return
		}
		// Share only the static test page and SDK files, never the source sessions.
		fresh.s.mux.Handle("GET /lock03-ui", source.s.mux)
		fresh.s.mux.Handle("GET /lock03-ui/", source.s.mux)
		lock03RecoveryRoutes(t, fresh)
		ready <- fresh.s
		reply(w, 200, map[string]string{"origin": fresh.host.URL})
	})
	driver := httptest.NewTLSServer(control)
	t.Cleanup(driver.Close)
	spki := sha256.Sum256(driver.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, driver.URL, "../lock-03-group/backup-scenario.js",
		"LOCK03_BACKUP_ISOLATION_PASSED", base64.StdEncoding.EncodeToString(spki[:]))
	var fresh *Server
	select {
	case fresh = <-ready:
	default:
		t.Fatal("missing restored instance")
	}
	original, err := openMaintenanceDB(t.Context(), source.cfg.Database, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer original.Close()
	for _, db := range []*sql.DB{original, fresh.db} {
		checkDBInt(t, db, "SELECT count(*) FROM encryption_backup_keys", 2)
		checkDBInt(t, db, `SELECT count(*) FROM encryption_backup_keys k JOIN encryption_messages m
			ON m.room_id=k.room_id AND m.session_id=k.session_id WHERE m.expires_at IS NULL`, 2)
		checkDBInt(t, db, `SELECT count(*) FROM encryption_backup_keys k JOIN lock03_messages m ON m.session_id=k.session_id`, 0)
		checkDBInt(t, db, "SELECT count(*) FROM encryption_messages WHERE expires_at IS NOT NULL", 1)
		checkDBInt(t, db, "SELECT count(*) FROM encryption_backups WHERE etag=2", 1)
		checkDBInt(t, db, "SELECT count(*) FROM messages", 0)
		checkDBInt(t, db, "SELECT count(*) FROM lock03_messages WHERE instr(ciphertext,'LOCK03_SYNTHETIC')>0", 0)
	}
	checkDBInt(t, original, "SELECT count(*) FROM lock03_members WHERE room='!lock03:probe.invalid'", 2)
	checkDBInt(t, original, "SELECT count(*) FROM encryption_backups WHERE state='active'", 1)
	checkDBInt(t, original, "SELECT count(*) FROM lock03_accounts WHERE room='!lock03:probe.invalid'", 2)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_accounts WHERE room='!lock03:probe.invalid'", 3)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM encryption_backups WHERE state='read_only'", 1)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM encryption_device_pairs", 0)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM encryption_envelopes", 0)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_envelopes", 0)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_batches WHERE room='!lock03:probe.invalid'", 0)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_members WHERE room='!lock03:probe.invalid'", 0)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_members WHERE room='!lock03-restored:probe.invalid'", 3)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_messages WHERE room='!lock03:probe.invalid'", 1)
	checkDBInt(t, fresh.db, "SELECT count(*) FROM lock03_messages WHERE room='!lock03-restored:probe.invalid'", 3)
}

// These test-only controls perform the existing maintenance decisions separately.
// The backup owner is the synthetic Bob. The group is recreated by Alice.
func lock03RecoveryRoutes(t *testing.T, i instance) {
	s := i.s
	s.mux.HandleFunc("POST /lock03-release-account", s.withUser(func(w http.ResponseWriter, r *http.Request, u user) {
		if err := AllowRestoredEncryptionAccount(r.Context(), i.cfg.Database, u.ID, "lock03-synthetic-account"); err != nil {
			t.Errorf("release account: %v", err)
			fail(w, 500, "account release failed")
			return
		}
		w.WriteHeader(204)
	}))
	s.mux.HandleFunc("POST /lock03-release-backup", s.withUser(func(w http.ResponseWriter, r *http.Request, u user) {
		var in struct{ Version string }
		if !readJSON(w, r, &in) {
			return
		}
		if err := AllowRestoredEncryptionBackup(r.Context(), i.cfg.Database, u.ID, in.Version, "lock03-synthetic-backup"); err != nil {
			encryptionError(w, "lock03-release-backup", err)
			return
		}
		w.WriteHeader(204)
	}))
	s.mux.HandleFunc("POST /lock03-bind", s.withUser(func(w http.ResponseWriter, r *http.Request, u user) {
		ctx := r.Context()
		err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
			if d.State != "active" {
				return errEncryptionDevice
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO lock03_devices VALUES(?,?,?)", d.ID, u.ID, digest(s.sessionToken(r))); err != nil {
				return err
			}
			if u.Username != "alice" {
				return nil
			}
			if _, err := tx.ExecContext(ctx, "INSERT INTO lock03_rooms(id,owner,epoch) VALUES(?,?,?)", lock03FreshRoom, u.ID, d.Epoch); err != nil {
				return err
			}
			_, err := tx.ExecContext(ctx, "INSERT INTO lock03_members VALUES(?,?,?,1,0)", lock03FreshRoom, u.ID, d.ID)
			return err
		})
		if err != nil {
			encryptionError(w, "lock03-bind", err)
			return
		}
		w.WriteHeader(204)
	}))
}
