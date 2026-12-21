package chat

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWebEntryRollback(t *testing.T) {
	dir := t.TempDir()
	s := &Server{cfg: Config{WebDir: dir, EncryptionWeb: true, EncryptionDeviceKeys: true}, mux: http.NewServeMux()}
	s.webRoutes()
	request := func(method, path, since string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		if since != "" {
			r.Header.Set("If-Modified-Since", since)
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		return w
	}
	write := func(name, content string, modified time.Time) {
		t.Helper()
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(path, modified, modified); err != nil {
			t.Fatal(err)
		}
	}

	// A cached timestamp from the previous deployment can equal or exceed the restored file's.
	stamp := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	since := stamp.Format(http.TimeFormat)
	for _, version := range []struct {
		content, condition string
		modified           time.Time
	}{
		{`<script src="/assets/app-NewBuild.js"></script>`, "", stamp},
		{`<script src="/assets/app-SameTime.js"></script>`, since, stamp},
		{`<script src="/assets/app-OldBuild.js"></script>`, since, stamp.Add(-time.Hour)},
	} {
		write("index.html", version.content, version.modified)
		for _, path := range []string{"/", "/encrypted"} {
			for _, method := range []string{http.MethodGet, http.MethodHead} {
				w := request(method, path, version.condition)
				want := version.content
				if method == http.MethodHead {
					want = ""
				}
				if w.Code != http.StatusOK || w.Body.String() != want ||
					w.Header().Get("Cache-Control") != "no-cache" || w.Header().Get("Last-Modified") != "" {
					t.Errorf("%s %s (mtime %s, since %q): %d %v %q", method, path, version.modified, version.condition, w.Code, w.Header(), w.Body.String())
				}
			}
		}
	}

	if err := os.Mkdir(filepath.Join(dir, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	const asset = "assets/app-OldBuild.js"
	write(asset, "old build", stamp)
	w := request(http.MethodGet, "/"+asset, "")
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" ||
		w.Header().Get("Last-Modified") != since {
		t.Fatalf("unexpected asset response: %d %v", w.Code, w.Header())
	}
	if w := request(http.MethodGet, "/"+asset, since); w.Code != http.StatusNotModified {
		t.Fatalf("conditional asset request returned %d", w.Code)
	}
}

func TestWebEntryRequiresRegularFile(t *testing.T) {
	dir := t.TempDir()
	s := &Server{cfg: Config{WebDir: dir}, mux: http.NewServeMux()}
	s.webRoutes()
	for _, state := range []string{"missing", "directory"} {
		if state == "directory" {
			if err := os.Mkdir(filepath.Join(dir, "index.html"), 0700); err != nil {
				t.Fatal(err)
			}
		}
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
		if w.Code != http.StatusNotFound {
			t.Errorf("%s index.html returned %d", state, w.Code)
		}
	}
}
