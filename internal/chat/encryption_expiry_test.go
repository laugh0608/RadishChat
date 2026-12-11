package chat

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestTimedEncryptionDelivery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "expiry.sqlite")
	var clock atomic.Int64
	clock.Store(time.Now().UnixMilli())
	start := func(enabled bool) instance {
		t.Helper()
		host := httptest.NewUnstartedServer(nil)
		cfg := Config{PublicURL: "https://" + host.Listener.Addr().String(), Database: path,
			Registration: RegistrationOpen, EncryptionDeviceKeys: true, EncryptionTimedMessages: enabled}
		s, err := New(cfg)
		if err != nil {
			host.Close()
			t.Fatal(err)
		}
		s.encryptionNow = func() time.Time { return time.UnixMilli(clock.Load()) }
		host.Config.Handler = s
		host.StartTLS()
		t.Cleanup(func() { host.Close(); s.Close() })
		return instance{s: s, host: host, cfg: cfg}
	}
	i := start(true)
	alice, bob := encryptionTestClient(t, i), encryptionTestClient(t, i)
	var bobUser user
	call(t, alice, i.host.URL, "POST", "/register", credentials{Username: "alice", Password: encryptionTestPassword}, 201)
	call(t, bob, i.host.URL, "POST", "/register", credentials{Username: "bob", Password: encryptionTestPassword}, 201, &bobUser)

	a, b := encryptionTestEnroll(t, i, alice), encryptionTestEnroll(t, i, bob)
	aKeys, bKeys := signedEncryptionFixture(t, a), signedEncryptionFixture(t, b)
	for _, fixture := range []struct {
		client *http.Client
		device *encryptionDevice
		keys   matrixKeyUpload
	}{{alice, &a, aKeys}, {bob, &b, bKeys}} {
		call(t, fixture.client, i.host.URL, "POST", "/encryption/keys/upload", fixture.keys, 200)
		call(t, fixture.client, i.host.URL, "POST", "/encryption/devices/"+fixture.device.ID+"/activate", nil, 204)
		call(t, fixture.client, i.host.URL, "GET", "/encryption/device", nil, 200, fixture.device)
	}
	var room encryptedRoom
	call(t, alice, i.host.URL, "POST", "/encryption/rooms/direct", map[string]string{"username": "bob"}, 200, &room)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := i.s.db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO encryption_device_pairs VALUES (?,?,?,?)", room.ID, a.ID, b.ID, a.Epoch)
	roomPath := "/encryption/rooms/" + url.PathEscape(room.ID)
	messages := roomPath + "/messages"
	epochQuery := "?epoch=" + url.QueryEscape(b.Epoch)
	packet := func(v any) json.RawMessage {
		t.Helper()
		data, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	newSession := func() string { return base64.RawStdEncoding.EncodeToString(randBytes32()) }
	delivery := func(label, session string, timed bool) encryptionSendInput {
		senderKey := aKeys.DeviceKeys.Keys["curve25519:"+a.ID]
		peerKey := bKeys.DeviceKeys.Keys["curve25519:"+b.ID]
		return encryptionSendInput{Epoch: a.Epoch, RequestID: "fixture-" + label + "-request",
			SenderVersion: a.Version, PeerVersion: b.Version, Timed: timed,
			Ciphertext: packet(matrixMegolmMessage{Algorithm: "m.megolm.v1.aes-sha2", Ciphertext: "YQ",
				SenderKey: senderKey, DeviceID: a.ID, SessionID: session}),
			Envelopes: []encryptionEnvelope{{Target: b.ID, Payload: packet(map[string]any{
				"algorithm": "m.olm.v1.curve25519-aes-sha2", "sender_key": senderKey,
				"ciphertext": map[string]any{peerKey: map[string]any{"body": "YQ", "type": 0}},
			})}},
		}
	}
	send := func(input encryptionSendInput, status int) encryptionReceipt {
		t.Helper()
		var result encryptionReceipt
		call(t, alice, i.host.URL, "POST", messages, input, status, &result)
		return result
	}
	checkError := func(client *http.Client, method, route string, input any, status int, code string) {
		t.Helper()
		var result struct{ Error string }
		call(t, client, i.host.URL, method, route, input, status, &result)
		if result.Error != code {
			t.Fatalf("%s %s: got %q, want %q", method, route, result.Error, code)
		}
	}
	batch := func() (string, []string) {
		t.Helper()
		var result struct {
			BatchToken string
			Events     []struct{ MessageID string }
		}
		call(t, bob, i.host.URL, "GET", roomPath+"/envelopes"+epochQuery, nil, 200, &result)
		ids := make([]string, 0, len(result.Events))
		for _, event := range result.Events {
			ids = append(ids, event.MessageID)
		}
		return result.BatchToken, ids
	}
	ack := func(token string) {
		t.Helper()
		call(t, bob, i.host.URL, "POST", roomPath+"/envelopes/ack",
			map[string]string{"epoch": b.Epoch, "batchToken": token}, 204)
	}

	earlyKey, regularKey, lateKey := newSession(), newSession(), newSession()
	first := delivery("early", earlyKey, true)
	exec(`CREATE TRIGGER fail_expiry_envelope BEFORE INSERT ON encryption_envelopes
		BEGIN SELECT RAISE(ABORT,'fixture write failure'); END`)
	call(t, alice, i.host.URL, "POST", messages, first, 500)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages", 0)
	exec("DROP TRIGGER fail_expiry_envelope")
	clock.Add(10)
	early := send(first, 201)
	if early.SentAt != clock.Load() || early.ExpiresAt-early.SentAt != (24*time.Hour).Milliseconds() {
		t.Fatalf("unexpected timed receipt: %+v", early)
	}
	regular := send(delivery("regular", regularKey, false), 201)
	if regular.ExpiresAt != 0 {
		t.Fatal("an ordinary message got an expiry")
	}
	clock.Add(20)
	late := send(delivery("late", lateKey, true), 201)
	for _, invalid := range []encryptionSendInput{
		delivery("same-timed-session", earlyKey, true),
		delivery("non-timed-uses-timed", earlyKey, false),
		delivery("timed-uses-non-timed", regularKey, true),
	} {
		checkError(alice, "POST", messages, invalid, 409, "encryption-session-changed")
	}

	backupVersion := strings.Repeat("a", 32)
	exec(`INSERT INTO encryption_backups(id,user_id,epoch,public_key,auth_data,state)
		VALUES (?,?,?,?,'{}','active')`, backupVersion, bobUser.ID, b.Epoch, newSession())
	key := matrixBackupSession{Verified: true, Data: matrixBackupEnvelope{Ephemeral: newSession(), MAC: "YQ", Ciphertext: "YQ"}}
	backupPath := "/encryption/backups/" + backupVersion
	type backupReceipt struct {
		Count int
		ETag  string
	}
	putKeys := func(keys map[string]matrixBackupSession) backupReceipt {
		t.Helper()
		var result backupReceipt
		call(t, bob, i.host.URL, "PUT", backupPath+"/keys"+epochQuery,
			map[string]any{"rooms": map[string]any{room.ID: map[string]any{"sessions": keys}}}, 200, &result)
		return result
	}
	if result := putKeys(map[string]matrixBackupSession{earlyKey: key}); result.Count != 0 || result.ETag != "0" {
		t.Fatalf("a timed-only upload altered the backup: %+v", result)
	}
	mixed := map[string]matrixBackupSession{earlyKey: key, regularKey: key, lateKey: key}
	if result := putKeys(mixed); result.Count != 1 || result.ETag != "1" || putKeys(mixed) != result {
		t.Fatalf("mixed upload or replay altered the wrong keys: %+v", result)
	}
	var restored encryptionHistoryPage
	call(t, bob, i.host.URL, "GET", backupPath+"/rooms/"+url.PathEscape(room.ID)+"/messages", nil, 200, &restored)
	if len(restored.Messages) != 1 || restored.Messages[0].ID != regular.ID {
		t.Fatalf("recovery returned unexpected history: %+v", restored)
	}

	clock.Store(early.ExpiresAt - 1)
	var item struct {
		encryptionMessage
		ServerTime int64
	}
	single := messages + "/" + url.PathEscape(early.ID)
	call(t, bob, i.host.URL, "GET", single+epochQuery, nil, 200, &item)
	if item.ExpiresAt != early.ExpiresAt || item.ServerTime != clock.Load() || len(item.Ciphertext) == 0 {
		t.Fatalf("missing live ciphertext or timing data: %+v", item)
	}
	oldToken, ids := batch()
	if oldToken == "" || !slices.Equal(ids, []string{early.ID, regular.ID, late.ID}) {
		t.Fatalf("unexpected initial batch: %v", ids)
	}
	clock.Store(early.ExpiresAt)
	checkError(bob, "GET", single+epochQuery, nil, 410, "encryption-message-expired")
	checkError(bob, "GET", single+"?epoch=old", nil, 409, "encryption-epoch-changed")
	call(t, encryptionTestClient(t, i), i.host.URL, "GET", single+epochQuery, nil, 401)
	if token, ids := batch(); token != oldToken || !slices.Equal(ids, []string{regular.ID, late.ID}) {
		t.Fatalf("partial expiry changed batch bounds or contents: %q %v", token, ids)
	}
	afterEarly := messages + epochQuery + "&after=" + url.QueryEscape(early.ID)
	var history encryptionHistoryPage
	call(t, bob, i.host.URL, "GET", messages+epochQuery, nil, 200, &history)
	if history.ServerTime != clock.Load() || len(history.Messages) != 2 || history.Messages[0].ID != regular.ID {
		t.Fatalf("expired ciphertext stayed in history: %+v", history)
	}
	call(t, bob, i.host.URL, "GET", afterEarly, nil, 200, &history)
	if len(history.Messages) != 2 || history.Messages[0].ID != regular.ID || history.Messages[1].ID != late.ID {
		t.Fatalf("expired cursor could not page to the surviving messages: %+v", history)
	}
	if send(first, 200) != early {
		t.Fatal("retry changed the original deadline")
	}
	changed := first
	changed.Timed = false
	call(t, alice, i.host.URL, "POST", messages, changed, 409)
	ack(oldToken)

	last := send(delivery("pending", newSession(), true), 201)
	emptyToken, ids := batch()
	if emptyToken == "" || !slices.Equal(ids, []string{last.ID}) {
		t.Fatal("missing initial single-item batch")
	}
	next := send(delivery("next", newSession(), false), 201)
	clock.Store(last.ExpiresAt)
	for range 2 {
		if err := pruneExpiredEncryptionMessages(t.Context(), i.s.db, clock.Load()); err != nil {
			t.Fatal(err)
		}
	}
	if token, ids := batch(); token != emptyToken || len(ids) != 0 {
		t.Fatalf("expired batch crossed its upper bound: %q %v", token, ids)
	}
	ack(emptyToken)
	ack(emptyToken)
	if token, ids := batch(); token == "" || token == emptyToken || !slices.Equal(ids, []string{next.ID}) {
		t.Fatalf("acknowledging the empty batch lost the following message: %q %v", token, ids)
	}
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages WHERE expires_at IS NOT NULL AND ciphertext=''", 3)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_envelopes", 1)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM encryption_messages", 5)

	i.host.Close()
	if err := i.s.Close(); err != nil {
		t.Fatal(err)
	}
	i = start(false)
	alice.Transport, bob.Transport = i.host.Client().Transport, i.host.Client().Transport
	if send(first, 200) != early {
		t.Fatal("restart or disabling timed sends changed the stored receipt")
	}
	checkError(alice, "POST", messages, delivery("disabled", newSession(), true), 403, "timed-messages-disabled")
	checkError(bob, "GET", single+epochQuery, nil, 410, "encryption-message-expired")
	call(t, bob, i.host.URL, "GET", afterEarly, nil, 200, &history)
	if len(history.Messages) != 2 || history.Messages[0].ID != regular.ID || history.Messages[1].ID != next.ID {
		t.Fatalf("cleanup or restart broke the expired cursor: %+v", history)
	}
}
