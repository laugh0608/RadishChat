//go:build lock01probe && lock01browser

package chat

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLOCK01BrowserIntegration(t *testing.T) {
	webDir, cli := os.Getenv("LOCK01_WEB_DIR"), os.Getenv("LOCK01_PLAYWRIGHT_CLI")
	if webDir == "" || cli == "" {
		t.Fatal("run testdata/lock-01-delivery/run-browser-probe.sh from the checkout")
	}
	entries, err := filepath.Glob(filepath.Join(webDir, "assets", "lock01-entry-*.js"))
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected one Vite entry for the probe, got %d (%v)", len(entries), err)
	}
	i := newInstance(t, Config{Registration: RegistrationOpen, WebDir: webDir})
	direct, cookieHeaders := newLockProbeRoom(t, i, "B3")
	lockDeliveryProbe{i.s}.register(t, true)
	i.s.mux.HandleFunc("GET /lock01-web/session/{device}", func(w http.ResponseWriter, r *http.Request) {
		cookies, err := http.ParseCookie(cookieHeaders[r.PathValue("device")])
		if err != nil || len(cookies) != 1 {
			http.NotFound(w, r)
			return
		}
		i.s.setSession(w, cookies[0].Value)
		http.Redirect(w, r, "/lock01-web/candidate", http.StatusSeeOther)
	})
	i.s.mux.HandleFunc("GET /lock01-web/{policy}", func(w http.ResponseWriter, r *http.Request) {
		policy := r.PathValue("policy")
		if policy != "current" && policy != "candidate" {
			http.NotFound(w, r)
			return
		}
		original := r.Clone(r.Context())
		original.URL.Path = "/"
		original.Header.Del("If-Modified-Since")
		original.Header.Del("If-None-Match")
		page := httptest.NewRecorder()
		i.s.ServeHTTP(page, original)
		if page.Code != http.StatusOK || !bytes.Contains(page.Body.Bytes(), []byte("</body>")) {
			http.Error(w, "probe needs the built Go index page", http.StatusInternalServerError)
			return
		}
		for key, values := range page.Header() {
			w.Header()[key] = values
		}
		w.Header().Del("Content-Length")
		w.Header().Del("Last-Modified")
		w.Header().Set("Cache-Control", "no-store")
		if policy == "candidate" {
			csp := w.Header().Get("Content-Security-Policy")
			w.Header().Set("Content-Security-Policy", strings.Replace(csp, "script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';", 1))
		}
		entry := fmt.Sprintf(`<div id="lock01-probe" data-room="%d"></div><script type="module" src="/assets/%s"></script></body>`,
			direct.ID, filepath.Base(entries[0]))
		_, _ = w.Write(bytes.Replace(page.Body.Bytes(), []byte("</body>"), []byte(entry), 1))
	})

	runLockBrowserScenario(t, cli, i.host.URL, "browser-scenario.js", "LOCK01_BROWSER_PASSED", "")
	var deliveries, envelopes int
	err = i.s.db.QueryRow(`SELECT (SELECT count(*) FROM probe_deliveries), (SELECT count(*) FROM probe_envelopes)`).Scan(&deliveries, &envelopes)
	if err != nil || deliveries != 2 || envelopes != 2 {
		t.Fatalf("probe deliveries/envelopes = %d/%d, want 2/2 (%v)", deliveries, envelopes, err)
	}
}

func TestLOCK01BrowserConfirmedChat(t *testing.T) {
	webDir, cli := os.Getenv("LOCK01_WEB_DIR"), os.Getenv("LOCK01_PLAYWRIGHT_CLI")
	entries, err := filepath.Glob(filepath.Join(webDir, "assets", "lock01-entry-*.js"))
	if webDir == "" || cli == "" || err != nil || len(entries) != 1 {
		t.Fatal("run testdata/lock-01-delivery/run-browser-probe.sh to build the browser fixture")
	}
	dir := t.TempDir()
	i := encryptionTestInstance(t, filepath.Join(dir, "chat.sqlite"), webDir)
	backupPath := filepath.Join(dir, "backup.sqlite")
	restoredPath := filepath.Join(dir, "restored.sqlite")
	if _, err := i.s.db.Exec(`CREATE TRIGGER reject_probe_envelope BEFORE INSERT ON encryption_envelopes
		WHEN EXISTS (SELECT 1 FROM encryption_messages WHERE id=NEW.message_id AND request_id='fixture-reject-envelope')
		BEGIN SELECT RAISE(ABORT,'injected envelope write failure'); END`); err != nil {
		t.Fatal(err)
	}
	installChatBrowserPage(i.s, entries[0])
	i.s.mux.HandleFunc("POST /lock01-chat-fixture/backup", func(w http.ResponseWriter, r *http.Request) {
		if err := BackupDatabase(r.Context(), i.cfg.Database, backupPath); err != nil {
			t.Errorf("fixture backup: %v", err)
			fail(w, 500, "fixture backup failed")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	i.s.mux.HandleFunc("POST /lock01-chat-fixture/restore", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Version string `json:"version"`
		}
		if !readJSON(w, r, &input) {
			return
		}
		ctx := r.Context()
		restore := func() (*httptest.Server, error) {
			if err := CopyDatabase(ctx, backupPath, restoredPath); err != nil {
				return nil, err
			}
			for _, userID := range []int64{1, 2} {
				if err := AllowRestoredEncryptionAccount(ctx, restoredPath, userID, "fixture-account-verified"); err != nil {
					return nil, err
				}
			}
			if err := AllowRestoredEncryptionBackup(ctx, restoredPath, 2, input.Version, "fixture-backup-verified"); err != nil {
				return nil, err
			}
			host := httptest.NewUnstartedServer(nil)
			cfg := i.cfg
			cfg.Database, cfg.PublicURL = restoredPath, "https://"+host.Listener.Addr().String()
			s, err := New(cfg)
			if err != nil {
				host.Close()
				return nil, err
			}
			installChatBrowserPage(s, entries[0])
			host.Config.Handler = s
			host.StartTLS()
			t.Cleanup(func() { host.Close(); s.Close() })
			return host, nil
		}
		host, err := restore()
		if err != nil {
			t.Errorf("fixture restore: %v", err)
			fail(w, 500, "fixture restore failed")
			return
		}
		reply(w, http.StatusOK, map[string]string{"origin": host.URL})
	})
	fixtureSPKI := sha256.Sum256(i.host.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, i.host.URL+"/lock01-chat", "browser-chat-scenario.js", "LOCK01_CONFIRMED_CHAT_PASSED",
		base64.StdEncoding.EncodeToString(fixtureSPKI[:]))
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages", 4)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages WHERE ciphertext LIKE '%LOCK01_REAL_%'", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM messages", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_envelopes", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_device_pairs", 1)
	restored, err := sqliteDatabase(restoredPath, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	checkDBInt(t, restored, "SELECT count(*) FROM encryption_messages", 4)
	checkDBInt(t, restored, "SELECT count(*) FROM encryption_messages WHERE ciphertext LIKE '%LOCK01_REAL_%'", 0)
	checkDBInt(t, restored, "SELECT count(*) FROM encryption_envelopes", 0)
	checkDBInt(t, restored, "SELECT count(*) FROM encryption_device_pairs", 1)
	checkDBInt(t, restored, "SELECT count(*) FROM encryption_one_time_keys WHERE device_id IN (SELECT id FROM encryption_devices WHERE state='revoked')", 0)
}

func TestLOCK01BrowserProductionWeb(t *testing.T) {
	webDir, cli := os.Getenv("LOCK01_WEB_DIR"), os.Getenv("LOCK01_PLAYWRIGHT_CLI")
	if webDir == "" || cli == "" {
		t.Fatal("run testdata/lock-01-delivery/run-browser-probe.sh to build the product Web")
	}
	host := httptest.NewUnstartedServer(nil)
	cfg := Config{PublicURL: "https://" + host.Listener.Addr().String(), Database: filepath.Join(t.TempDir(), "chat.sqlite"),
		WebDir: webDir, Registration: RegistrationOpen, EncryptionDeviceKeys: true, EncryptionWeb: true}
	s, err := New(cfg)
	if err != nil {
		host.Close()
		t.Fatal(err)
	}
	host.Config.Handler = s
	host.StartTLS()
	t.Cleanup(func() { host.Close(); s.Close() })
	t.Cleanup(func() {
		if !t.Failed() {
			return
		}
		var events string
		_ = s.db.QueryRow(`SELECT coalesce(group_concat(kind||'='||n), '') FROM (
			SELECT replace(type,'m.key.verification.','') AS kind,count(*) AS n FROM encryption_verification_events GROUP BY type)`).Scan(&events)
		var cancelled, confirms, pairs int
		_ = s.db.QueryRow(`SELECT (SELECT count(*) FROM encryption_verifications WHERE cancelled=1),
			(SELECT coalesce(sum(initiator_confirmed+receiver_confirmed),0) FROM encryption_verifications),
			(SELECT count(*) FROM encryption_device_pairs)`).Scan(&cancelled, &confirms, &pairs)
		t.Logf("SAS fixture events %s, cancellations %d, confirmations %d, pairs %d", events, cancelled, confirms, pairs)
	})
	fixtureSPKI := sha256.Sum256(host.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, host.URL, "browser-product.js", "LOCK01_PRODUCT_WEB_PASSED",
		base64.StdEncoding.EncodeToString(fixtureSPKI[:]))
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_messages", 3)
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_messages WHERE instr(ciphertext,'LOCK01_WEB_')>0", 0)
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_backup_keys WHERE instr(session_data,'LOCK01_WEB_')>0", 0)
	checkDBInt(t, s.db, "SELECT count(*) FROM messages WHERE instr(body,'LOCK01_WEB_')>0", 0)
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_device_pairs", 1)
	var roomID string
	if err := s.db.QueryRow("SELECT id FROM encryption_rooms").Scan(&roomID); err != nil {
		t.Fatal(err)
	}
	client := browser(t)
	client.Transport = host.Client().Transport
	var alice user
	call(t, client, host.URL, "POST", "/login", credentials{Username: "alice", Password: encryptionTestPassword}, 200, &alice)
	call(t, client, host.URL, "GET", "/rooms/"+url.PathEscape(roomID)+"/messages", nil, 404)
	bot := createTestBot(t, client, host.URL, "Synthetic Guard")
	token := rotateTestBot(t, client, host.URL, bot.ID)
	req, err := http.NewRequest(http.MethodGet, host.URL+"/api/v1/bot/rooms/"+url.PathEscape(roomID)+"/installation", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	response, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("Bot could address an encrypted room: %d", response.StatusCode)
	}
	exportPath := filepath.Join(t.TempDir(), "export.json")
	if err := ExportAccountData(t.Context(), cfg.Database, alice.ID, alice.Username, exportPath); err != nil {
		t.Fatal(err)
	}
	exported, err := os.ReadFile(exportPath)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(exported, []byte("LOCK01_WEB_")) || bytes.Contains(exported, []byte(roomID)) {
		t.Fatal("maintenance export included encrypted private message data")
	}
}

func installChatBrowserPage(s *Server, entryPath string) {
	s.mux.HandleFunc("GET /lock01-chat", func(w http.ResponseWriter, r *http.Request) {
		original := r.Clone(r.Context())
		original.URL.Path = "/"
		original.Header.Del("If-Modified-Since")
		original.Header.Del("If-None-Match")
		page := httptest.NewRecorder()
		s.ServeHTTP(page, original)
		if page.Code != http.StatusOK || !bytes.Contains(page.Body.Bytes(), []byte("</body>")) {
			http.Error(w, "probe needs the built Go index page", http.StatusInternalServerError)
			return
		}
		for key, values := range page.Header() {
			w.Header()[key] = values
		}
		w.Header().Del("Content-Length")
		w.Header().Del("Last-Modified")
		w.Header().Set("Cache-Control", "no-store")
		csp := w.Header().Get("Content-Security-Policy")
		w.Header().Set("Content-Security-Policy", strings.Replace(csp, "script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';", 1))
		entry := fmt.Sprintf(`<section aria-label="加密私聊试验" id="lock01-probe" data-chat></section><script type="module" src="/assets/%s"></script></body>`,
			filepath.Base(entryPath))
		_, _ = w.Write(bytes.Replace(page.Body.Bytes(), []byte("</body>"), []byte(entry), 1))
	})
}

func runLockBrowserScenario(t *testing.T, cli, base, filename, want, fixtureSPKI string) {
	t.Helper()
	scenario, err := filepath.Abs(filepath.Join("..", "..", "testdata", "lock-01-delivery", filename))
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	run := func(ctx context.Context, args ...string) ([]byte, error) {
		cmd := exec.CommandContext(ctx, cli, append([]string{"-s=lock01"}, args...)...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "PWTEST_DAEMON_SESSION_DIR="+filepath.Join(dir, "daemon"))
		return cmd.CombinedOutput()
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if output, err := run(ctx, "close"); err != nil {
			t.Errorf("close probe browser: %v\n%s", err, output)
		}
	})
	ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
	defer cancel()
	args := []string{"open", base, "--browser=chrome", "--idle-timeout=60000"}
	if fixtureSPKI != "" {
		config := filepath.Join(dir, "fixture-browser.json")
		settings := fmt.Sprintf(`{"browser":{"launchOptions":{"args":[%q]}}}`, "--ignore-certificate-errors-spki-list="+fixtureSPKI)
		if err := os.WriteFile(config, []byte(settings), 0600); err != nil {
			t.Fatal(err)
		}
		args = append(args, "--config="+config)
	}
	if output, err := run(ctx, args...); err != nil {
		t.Fatalf("open probe browser: %v\n%s", err, output)
	}
	output, err := run(ctx, "--raw", "run-code", "--filename="+scenario)
	if err != nil || !bytes.Contains(output, []byte(want)) {
		t.Fatalf("browser scenario: %v\n%s", err, output)
	}
	t.Logf("%s", bytes.TrimSpace(output))
}
