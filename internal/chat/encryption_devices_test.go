package chat

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

const encryptionTestPassword = "fixture-only-password"

type encryptionClaimResponse struct {
	Keys map[string]map[string]map[string]matrixOneTimeKey `json:"one_time_keys"`
}

func encryptionTestInstance(t *testing.T, path, webDir string) instance {
	t.Helper()
	host := httptest.NewUnstartedServer(nil)
	cfg := Config{PublicURL: "https://" + host.Listener.Addr().String(), Database: path,
		Registration: RegistrationOpen, EncryptionDeviceKeys: true, WebDir: webDir}
	s, err := New(cfg)
	if err != nil {
		host.Close()
		t.Fatal(err)
	}
	host.Config.Handler = s
	host.StartTLS()
	t.Cleanup(func() { host.Close(); s.Close() })
	return instance{s: s, cfg: cfg, host: host}
}

func encryptionTestClient(t *testing.T, i instance) *http.Client {
	t.Helper()
	c := browser(t)
	c.Transport = i.host.Client().Transport
	return c
}

func encryptionTestEnroll(t *testing.T, i instance, c *http.Client) encryptionDevice {
	t.Helper()
	var d encryptionDevice
	response := call(t, c, i.host.URL, "POST", "/encryption/devices", map[string]string{"password": encryptionTestPassword}, 201, &d)
	cookies := response.Cookies()
	if len(cookies) != 1 || cookies[0].Name != "__Host-"+encryptionDeviceCookie || !cookies[0].Secure || !cookies[0].HttpOnly ||
		cookies[0].Path != "/" || cookies[0].SameSite != http.SameSiteLaxMode || d.State != "pending" {
		t.Fatal("enrollment did not create a pending device with a protected cookie")
	}
	return d
}

func signedEncryptionFixture(t *testing.T, d encryptionDevice) matrixKeyUpload {
	t.Helper()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.RawStdEncoding.EncodeToString
	sign := func(value any) matrixSignatures {
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return matrixSignatures{d.MatrixID: {"ed25519:" + d.ID: encode(ed25519.Sign(private, data))}}
	}
	identity := matrixDeviceIdentity{
		Algorithms: []string{"m.olm.v1.curve25519-aes-sha2", "m.megolm.v1.aes-sha2"}, DeviceID: d.ID, UserID: d.MatrixID,
		Keys: map[string]string{"ed25519:" + d.ID: encode(public), "curve25519:" + d.ID: encode(randBytes32())},
	}
	out := matrixKeyUpload{DeviceKeys: &matrixDeviceKeys{matrixDeviceIdentity: identity, Signatures: sign(identity)}, OneTimeKeys: map[string]matrixOneTimeKey{}}
	for _, id := range []string{"one", "two", "three", "four"} {
		key := encode(randBytes32())
		out.OneTimeKeys[matrixOneTimeAlgorithm+":"+id] = matrixOneTimeKey{Key: key, Signatures: sign(map[string]string{"key": key})}
	}
	return out
}

func randBytes32() []byte {
	key := make([]byte, 32)
	rand.Read(key)
	return key
}

func encryptionTestUploads(t *testing.T, alice, bob encryptionDevice) (matrixKeyUpload, matrixKeyUpload, map[string]map[string]string) {
	t.Helper()
	if os.Getenv("LOCK01_TEST_WASM") != "1" {
		return signedEncryptionFixture(t, alice), signedEncryptionFixture(t, bob),
			map[string]map[string]string{bob.MatrixID: {bob.ID: matrixOneTimeAlgorithm}}
	}
	input, err := json.Marshal([]encryptionDevice{alice, bob})
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.CommandContext(t.Context(), "node", "../../testdata/lock-01-delivery/device-keys.cjs")
	cmd.Stdin = bytes.NewReader(input)
	output, err := cmd.Output()
	if err != nil {
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			t.Fatalf("Matrix WASM probe: %s", exit.Stderr)
		}
		t.Fatal(err)
	}
	var fixture struct {
		Alice matrixKeyUpload
		Bob   matrixKeyUpload
		Claim map[string]map[string]string `json:"one_time_keys"`
	}
	if err := json.Unmarshal(output, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Bob.OneTimeKeys) != 50 || fixture.Claim[bob.MatrixID][bob.ID] != matrixOneTimeAlgorithm {
		t.Fatal("unexpected initial Matrix WASM upload or claim")
	}
	return fixture.Alice, fixture.Bob, fixture.Claim
}

func TestEncryptionDeviceEnrollmentAndOneTimeKeyClaims(t *testing.T) {
	i := encryptionTestInstance(t, filepath.Join(t.TempDir(), "chat.sqlite"), "")
	a, b := encryptionTestClient(t, i), encryptionTestClient(t, i)
	var alice, bob user
	call(t, a, i.host.URL, "POST", "/register", credentials{Username: "alice", Password: encryptionTestPassword}, 201, &alice)
	call(t, b, i.host.URL, "POST", "/register", credentials{Username: "bob", Password: encryptionTestPassword}, 201, &bob)
	call(t, a, i.host.URL, "GET", "/encryption/device", nil, 403)
	call(t, a, i.host.URL, "POST", "/encryption/devices", map[string]string{"password": "wrong-fixture-password"}, 401)
	da, db := encryptionTestEnroll(t, i, a), encryptionTestEnroll(t, i, b)
	if da.MatrixID == db.MatrixID || da.ID == db.ID || da.Epoch != db.Epoch {
		t.Fatal("unexpected device identity mapping")
	}
	origin, err := url.Parse(i.host.URL)
	if err != nil {
		t.Fatal(err)
	}
	mixed := encryptionTestClient(t, i)
	mixed.Jar.SetCookies(origin, a.Jar.Cookies(origin))
	for _, c := range b.Jar.Cookies(origin) {
		if c.Name == "__Host-"+encryptionDeviceCookie {
			mixed.Jar.SetCookies(origin, []*http.Cookie{c})
		}
	}
	call(t, mixed, i.host.URL, "GET", "/encryption/device", nil, 403)
	call(t, a, i.host.URL, "POST", "/encryption/devices/"+da.ID+"/activate", nil, 403)
	uploadA, uploadB, wanted := encryptionTestUploads(t, da, db)
	ids := slices.Sorted(maps.Keys(uploadB.OneTimeKeys))
	extraID, extra := ids[3], uploadB.OneTimeKeys[ids[3]]
	for _, id := range ids[3:] {
		delete(uploadB.OneTimeKeys, id)
	}
	call(t, a, i.host.URL, "POST", "/encryption/keys/upload", uploadB, 400)
	call(t, a, i.host.URL, "POST", "/encryption/keys/upload", uploadA, 200)
	tampered := uploadB.OneTimeKeys[ids[0]]
	tampered.Key = base64.RawStdEncoding.EncodeToString(randBytes32())
	call(t, b, i.host.URL, "POST", "/encryption/keys/upload", matrixKeyUpload{
		DeviceKeys: uploadB.DeviceKeys, OneTimeKeys: map[string]matrixOneTimeKey{ids[0]: tampered},
	}, 400)
	call(t, b, i.host.URL, "POST", "/encryption/devices/"+db.ID+"/activate", nil, 403)
	call(t, b, i.host.URL, "POST", "/encryption/keys/upload", uploadB, 200)
	call(t, a, i.host.URL, "POST", "/encryption/devices/"+da.ID+"/activate", nil, 204)
	call(t, b, i.host.URL, "POST", "/encryption/devices/"+db.ID+"/activate", nil, 204)
	call(t, a, i.host.URL, "GET", "/encryption/device", nil, 200, &da)
	call(t, b, i.host.URL, "GET", "/encryption/device", nil, 200, &db)
	if _, err := i.s.db.Exec(`INSERT INTO encryption_rooms VALUES ('room-fixture',?,?)`, alice.ID, bob.ID); err != nil {
		t.Fatal(err)
	}
	const roomPath = "/encryption/rooms/room-fixture"
	claim := map[string]any{"epoch": da.Epoch, "senderVersion": da.Version, "peerVersion": db.Version, "one_time_keys": wanted}
	call(t, a, i.host.URL, "POST", roomPath+"/keys/claim", claim, 403)
	call(t, a, i.host.URL, "POST", "/encryption/rooms/absent/keys/claim", claim, 404)
	if _, err := i.s.db.Exec(`INSERT INTO encryption_device_pairs VALUES ('room-fixture',?,?,?)`, da.ID, db.ID, da.Epoch); err != nil {
		t.Fatal(err)
	}
	var directory struct{ Peers []encryptionPeerDevice }
	call(t, a, i.host.URL, "GET", roomPath+"/devices", nil, 200, &directory)
	if len(directory.Peers) != 1 || directory.Peers[0].DeviceID != db.ID || directory.Peers[0].Version != db.Version {
		t.Fatal("paired directory did not return the intended device and its version")
	}
	stale := maps.Clone(claim)
	stale["peerVersion"] = db.Version - 1
	call(t, a, i.host.URL, "POST", roomPath+"/keys/claim", stale, 409)
	stale = maps.Clone(claim)
	stale["epoch"] = "old-epoch"
	call(t, a, i.host.URL, "POST", roomPath+"/keys/claim", stale, 409)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_one_time_keys WHERE consumed=1", 0)

	path := "/api/v1" + roomPath + "/keys/claim"
	body, err := json.Marshal(claim)
	if err != nil {
		t.Fatal(err)
	}
	loss := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorded := httptest.NewRecorder()
		i.s.ServeHTTP(recorded, r)
		if recorded.Code != 200 {
			t.Errorf("claim before disconnect returned %d", recorded.Code)
		}
		conn, _, err := http.NewResponseController(w).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		conn.Close()
	}))
	defer loss.Close()
	lostClient := loss.Client()
	lostClient.Jar = a.Jar
	if _, err := sendEncryptionClaim(lostClient, i.host.URL, loss.URL+path, body); !errors.Is(err, io.EOF) {
		t.Fatalf("expected confirmation loss, got %v", err)
	}
	var lostID string
	if err := i.s.db.QueryRow(`SELECT key_id FROM encryption_one_time_keys WHERE consumed=1`).Scan(&lostID); err != nil {
		t.Fatal(err)
	}
	results := make(chan struct {
		data encryptionClaimResponse
		err  error
	}, 3)
	for range 3 {
		go func() {
			data, err := sendEncryptionClaim(a, i.host.URL, i.host.URL+path, body)
			results <- struct {
				data encryptionClaimResponse
				err  error
			}{data, err}
		}()
	}
	seen := map[string]bool{lostID: true}
	for range 3 {
		r := <-results
		if r.err != nil {
			t.Fatal(r.err)
		}
		for id, key := range r.data.Keys[db.MatrixID][db.ID] {
			if seen[id] || key.Key != uploadB.OneTimeKeys[id].Key {
				t.Fatal("claim repeated or changed an uploaded public key")
			}
			seen[id] = true
		}
	}
	if len(seen) != 3 {
		t.Fatalf("consumed %d distinct keys, want 3", len(seen))
	}
	var replay struct {
		Count map[string]int `json:"one_time_key_counts"`
	}
	call(t, b, i.host.URL, "POST", "/encryption/keys/upload", uploadB, 200, &replay)
	if replay.Count[matrixOneTimeAlgorithm] != 0 {
		t.Fatal("upload replay restored consumed keys")
	}
	call(t, b, i.host.URL, "POST", "/encryption/keys/upload", matrixKeyUpload{
		OneTimeKeys: map[string]matrixOneTimeKey{matrixOneTimeAlgorithm + ":retry-alias": uploadB.OneTimeKeys[lostID]},
	}, 409)
	call(t, b, i.host.URL, "POST", "/encryption/keys/upload", matrixKeyUpload{OneTimeKeys: map[string]matrixOneTimeKey{extraID: extra}}, 200)

	copyPath := filepath.Join(t.TempDir(), "copy.sqlite")
	if err := CopyDatabase(t.Context(), i.cfg.Database, copyPath); err != nil {
		t.Fatal(err)
	}
	copy, err := sqliteDatabase(copyPath, "ro")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { copy.Close() })
	var epoch string
	if err := copy.QueryRow("SELECT epoch FROM encryption_instance").Scan(&epoch); err != nil || epoch == da.Epoch {
		t.Fatalf("copy epoch was not replaced (%v)", err)
	}
	checkDBInt(t, copy, "SELECT count(*) FROM encryption_devices WHERE token_hash IS NOT NULL", 0)
	checkDBInt(t, copy, "SELECT count(*) FROM encryption_device_pairs", 0)
	checkDBInt(t, copy, "SELECT count(*) FROM encryption_one_time_keys", 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_devices WHERE state='active'", 2)

	replacement := encryptionTestClient(t, i)
	call(t, replacement, i.host.URL, "POST", "/login", credentials{Username: bob.Username, Password: encryptionTestPassword}, 200)
	replacementDevice := encryptionTestEnroll(t, i, replacement)
	if replacementDevice.MatrixID != db.MatrixID || replacementDevice.ID == db.ID {
		t.Fatal("replacement did not retain account identity with a new device ID")
	}
	call(t, replacement, i.host.URL, "POST", "/encryption/keys/upload", signedEncryptionFixture(t, replacementDevice), 200)
	call(t, replacement, i.host.URL, "POST", roomPath+"/keys/claim", claim, 403)
	call(t, replacement, i.host.URL, "POST", "/encryption/devices/"+replacementDevice.ID+"/activate", nil, 403)
	call(t, b, i.host.URL, "POST", "/encryption/devices/"+replacementDevice.ID+"/activate", nil, 204)
	call(t, replacement, i.host.URL, "DELETE", "/encryption/devices/"+db.ID, nil, 204)
	call(t, b, i.host.URL, "POST", "/encryption/keys/upload", uploadB, 403)
	call(t, a, i.host.URL, "POST", roomPath+"/keys/claim", claim, 403)
	if err := DisableLocalAccount(t.Context(), i.cfg.Database, bob.ID); err != nil {
		t.Fatal(err)
	}
	call(t, replacement, i.host.URL, "GET", "/encryption/device", nil, 401)
	code, err := IssueLocalAccountRecovery(t.Context(), i.cfg.Database, alice.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	call(t, a, i.host.URL, "GET", "/encryption/device", nil, 401)
	call(t, a, i.host.URL, "POST", "/auth/local/recover", localRecoveryRequest{
		Username: alice.Username, RecoveryCode: code, NewPassword: "reset-fixture-password",
	}, 204)
	call(t, a, i.host.URL, "POST", "/login", credentials{Username: alice.Username, Password: "reset-fixture-password"}, 200)
	call(t, a, i.host.URL, "GET", "/encryption/device", nil, 403)
	call(t, a, i.host.URL, "GET", "/me", nil, 200)
	call(t, a, i.host.URL, "POST", "/rooms/direct", map[string]string{"username": "bob"}, 200)
}

func TestEncryptionDeviceMigrationPreservesV11Chat(t *testing.T) {
	path := filepath.Join(t.TempDir(), "chat.sqlite")
	legacy, err := sqliteDatabase(path, "rwc")
	if err != nil {
		t.Fatal(err)
	}
	_, err = legacy.Exec(schemaV1 + migrateV1ToV2 + migrateV2ToV3 + migrateV3ToV4 + migrateV4ToV5 + migrateV5ToV6 +
		migrateV6ToV7 + migrateV7ToV8 + migrateV8ToV9 + migrateV9ToV10 + migrateV10ToV11 + `
INSERT INTO users(id,username,display_name) VALUES (1,'alice','Alice'),(2,'bob','Bob');
INSERT INTO rooms(id,kind,direct_a,direct_b) VALUES (7,'direct',1,2);
INSERT INTO members(room_id,user_id,joined_after_message_id,membership_id) VALUES (7,1,0,'alice-v11'),(7,2,0,'bob-v11');
INSERT INTO messages(id,room_id,sender_id,body,sent_at,request_id) VALUES (3,7,1,'existing v11 message',0,'message-fixture-v11');`)
	if err != nil {
		legacy.Close()
		t.Fatal(err)
	}
	token := randomText(32)
	if _, err := legacy.Exec("INSERT INTO sessions VALUES (?,1,unixepoch()+3600)", digest(token)); err != nil {
		legacy.Close()
		t.Fatal(err)
	}
	checkDBInt(t, legacy, "PRAGMA user_version", 11)
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	i := newInstance(t, Config{Database: path})
	checkDBInt(t, i.s.db, "PRAGMA user_version", currentSchemaVersion)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_instance", 1)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_accounts", 0)
	client := browser(t)
	origin, err := url.Parse(i.host.URL)
	if err != nil {
		t.Fatal(err)
	}
	client.Jar.SetCookies(origin, []*http.Cookie{{Name: sessionCookie, Value: token, Path: "/"}})
	var page messagePage
	call(t, client, i.host.URL, "GET", "/rooms/7/messages", nil, 200, &page)
	if len(page.Messages) != 1 || page.Messages[0].Markdown != "existing v11 message" {
		t.Fatal("v11 history did not survive migration")
	}
	call(t, client, i.host.URL, "POST", "/rooms/7/messages", map[string]string{"markdown": "after migration", "requestId": "message-after-v12"}, 201)
	call(t, client, i.host.URL, "GET", "/encryption/device", nil, 404)
	var info map[string]any
	call(t, client, i.host.URL, "GET", "/info", nil, 200, &info)
	if info["endToEndEncryption"] != false {
		t.Fatal("device foundations exposed the product feature as complete")
	}
	if s, err := New(Config{PublicURL: i.host.URL, Database: path, EncryptionDeviceKeys: true}); err == nil {
		s.Close()
		t.Fatal("device keys must require HTTPS")
	}
}

func sendEncryptionClaim(client *http.Client, origin, endpoint string, body []byte) (encryptionClaimResponse, error) {
	var data encryptionClaimResponse
	req, err := http.NewRequest("POST", endpoint, bytes.NewReader(body))
	if err != nil {
		return data, err
	}
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return data, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return data, errors.New(res.Status)
	}
	err = json.NewDecoder(res.Body).Decode(&data)
	return data, err
}
