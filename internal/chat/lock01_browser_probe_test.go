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
	i := encryptionTestInstance(t, filepath.Join(t.TempDir(), "chat.sqlite"), webDir)
	if _, err := i.s.db.Exec(`CREATE TRIGGER reject_probe_envelope BEFORE INSERT ON encryption_envelopes
		WHEN EXISTS (SELECT 1 FROM encryption_messages WHERE id=NEW.message_id AND request_id='fixture-reject-envelope')
		BEGIN SELECT RAISE(ABORT,'injected envelope write failure'); END`); err != nil {
		t.Fatal(err)
	}
	i.s.mux.HandleFunc("GET /lock01-chat", func(w http.ResponseWriter, r *http.Request) {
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
		csp := w.Header().Get("Content-Security-Policy")
		w.Header().Set("Content-Security-Policy", strings.Replace(csp, "script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';", 1))
		entry := fmt.Sprintf(`<section aria-label="加密私聊试验" id="lock01-probe" data-chat></section><script type="module" src="/assets/%s"></script></body>`,
			filepath.Base(entries[0]))
		_, _ = w.Write(bytes.Replace(page.Body.Bytes(), []byte("</body>"), []byte(entry), 1))
	})
	fixtureSPKI := sha256.Sum256(i.host.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, i.host.URL+"/lock01-chat", "browser-chat-scenario.js", "LOCK01_CONFIRMED_CHAT_PASSED",
		base64.StdEncoding.EncodeToString(fixtureSPKI[:]))
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages", 4)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages WHERE ciphertext LIKE '%LOCK01_REAL_%'", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM messages", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_envelopes", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_device_pairs", 1)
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
