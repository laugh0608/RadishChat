//go:build lock01probe && lock01browser

package chat

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestLOCK02BrowserProductionWeb(t *testing.T) {
	webDir, cli := os.Getenv("LOCK01_WEB_DIR"), os.Getenv("LOCK01_PLAYWRIGHT_CLI")
	if webDir == "" || cli == "" {
		t.Fatal("run testdata/lock-01-delivery/run-browser-probe.sh to build the product Web")
	}
	dir := t.TempDir()
	cert := timedBrowserCertificate(t)
	var offset atomic.Int64
	start := func(path string, timed bool) (*httptest.Server, *Server, error) {
		host := httptest.NewUnstartedServer(nil)
		cfg := Config{PublicURL: "https://" + host.Listener.Addr().String(), Database: path, WebDir: webDir,
			Registration: RegistrationOpen, EncryptionDeviceKeys: true, EncryptionWeb: true, EncryptionTimedMessages: timed}
		s, err := New(cfg)
		if err != nil {
			host.Close()
			return nil, nil, err
		}
		s.encryptionNow = func() time.Time { return time.Now().Add(time.Duration(offset.Load()) * time.Millisecond) }
		host.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
		host.Config.Handler = s
		host.StartTLS()
		t.Cleanup(func() { host.Close(); s.Close() })
		return host, s, nil
	}

	source := filepath.Join(dir, "source.sqlite")
	snapshot := filepath.Join(dir, "snapshot.sqlite")
	host, s, err := start(source, true)
	if err != nil {
		t.Fatal(err)
	}
	s.mux.HandleFunc("POST /lock02-product/clock", func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Now int64 }
		if !readJSON(w, r, &input) {
			return
		}
		offset.Store(input.Now - time.Now().UnixMilli())
		w.WriteHeader(http.StatusNoContent)
	})
	s.mux.HandleFunc("POST /lock02-product/backup", func(w http.ResponseWriter, r *http.Request) {
		if err := BackupDatabase(r.Context(), source, snapshot); err != nil {
			t.Errorf("create timed browser snapshot: %v", err)
			fail(w, 500, "fixture backup failed")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	s.mux.HandleFunc("POST /lock02-product/restore", func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Version string }
		if !readJSON(w, r, &input) {
			return
		}
		restore := func() (string, error) {
			ctx := r.Context()
			path := filepath.Join(dir, "restored.sqlite")
			if err := CopyDatabase(ctx, snapshot, path); err != nil {
				return "", err
			}
			for _, id := range []int64{1, 2} {
				if err := AllowRestoredEncryptionAccount(ctx, path, id, "timed-browser-fixture-account"); err != nil {
					return "", err
				}
			}
			if err := AllowRestoredEncryptionBackup(ctx, path, 2, input.Version, "timed-browser-fixture-backup"); err != nil {
				return "", err
			}
			restored, _, err := start(path, false)
			if err != nil {
				return "", err
			}
			return restored.URL, nil
		}
		origin, err := restore()
		if err != nil {
			t.Errorf("restore timed browser snapshot: %v", err)
			fail(w, 500, "fixture restore failed")
			return
		}
		reply(w, 200, map[string]string{"origin": origin})
	})
	spki := sha256.Sum256(host.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, host.URL, "browser-product.js", "LOCK02_PRODUCT_WEB_PASSED",
		base64.StdEncoding.EncodeToString(spki[:]))
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_messages", 7)
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_messages WHERE expires_at IS NOT NULL", 4)
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_messages WHERE instr(ciphertext,'LOCK02_WEB_')>0", 0)
	checkDBInt(t, s.db, "SELECT count(*) FROM encryption_backup_keys", 2)
	checkDBInt(t, s.db, `SELECT count(*) FROM encryption_backup_keys k JOIN encryption_messages m
		ON k.room_id=m.room_id AND k.session_id=m.session_id WHERE m.expires_at IS NOT NULL`, 0)
	restoredDB, err := sqliteDatabase(filepath.Join(dir, "restored.sqlite"), "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer restoredDB.Close()
	checkDBInt(t, restoredDB, "SELECT count(*) FROM encryption_messages WHERE expires_at IS NOT NULL", 2)
	checkDBInt(t, restoredDB, "SELECT count(*) FROM encryption_envelopes", 0)
}

func timedBrowserCertificate(t *testing.T) tls.Certificate {
	t.Helper()
	ca, certificate := &x509.Certificate{SerialNumber: big.NewInt(1), IsCA: true, BasicConstraintsValid: true,
		Subject:  pkix.Name{CommonName: "RadishChat LOCK-02 test CA"},
		KeyUsage: x509.KeyUsageCertSign}, &x509.Certificate{SerialNumber: big.NewInt(2),
		Subject:     pkix.Name{CommonName: "127.0.0.1"},
		IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)}, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		KeyUsage: x509.KeyUsageDigitalSignature}
	ca.NotBefore, ca.NotAfter = time.Now().Add(-time.Minute), time.Now().Add(time.Hour)
	certificate.NotBefore, certificate.NotAfter = ca.NotBefore, ca.NotAfter
	issuerKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &issuerKey.PublicKey, issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	leafDER, err := x509.CreateCertificate(rand.Reader, certificate, ca, &key.PublicKey, issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	root, err := x509.ParseCertificate(caDER)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(leafDER)
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(root)
	if _, err := leaf.Verify(x509.VerifyOptions{DNSName: "127.0.0.1", Roots: roots}); err != nil {
		t.Fatal(err)
	}
	if err := leaf.VerifyHostname("wrong.radishchat.test"); err == nil {
		t.Fatal("wrong hostname accepted by the fixture certificate")
	}
	return tls.Certificate{Certificate: [][]byte{leafDER, caDER}, PrivateKey: key, Leaf: leaf}
}
