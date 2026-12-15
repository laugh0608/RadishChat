package chat

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"testing"
)

func TestEncryptionSnapshotQuarantinesOldAccountAndConsumedKey(t *testing.T) {
	dir := t.TempDir()
	source := filepath.Join(dir, "chat.sqlite")
	i := encryptionTestInstance(t, source, "")
	a, b := encryptionTestClient(t, i), encryptionTestClient(t, i)
	var alice, bob, suspended user
	for _, entry := range []struct {
		name   string
		client *http.Client
		user   *user
	}{{"alice", a, &alice}, {"bob", b, &bob}, {"suspended", encryptionTestClient(t, i), &suspended}} {
		call(t, entry.client, i.host.URL, "POST", "/register", credentials{Username: entry.name, Password: encryptionTestPassword}, 201, entry.user)
	}
	da, db := encryptionTestEnroll(t, i, a), encryptionTestEnroll(t, i, b)
	uploadA, uploadB, wanted := encryptionTestUploads(t, da, db)
	for _, entry := range []struct {
		client *http.Client
		device *encryptionDevice
		upload matrixKeyUpload
	}{{a, &da, uploadA}, {b, &db, uploadB}} {
		call(t, entry.client, i.host.URL, "POST", "/encryption/keys/upload", entry.upload, 200)
		call(t, entry.client, i.host.URL, "POST", "/encryption/devices/"+entry.device.ID+"/activate", nil, 204)
		call(t, entry.client, i.host.URL, "GET", "/encryption/device", nil, 200, entry.device)
	}
	var room encryptedRoom
	call(t, a, i.host.URL, "POST", "/encryption/rooms/direct", map[string]string{"username": bob.Username}, 200, &room)
	if _, err := i.s.db.Exec(`INSERT INTO encryption_device_pairs VALUES (?,?,?,?)`, room.ID, da.ID, db.ID, da.Epoch); err != nil {
		t.Fatal(err)
	}
	if _, err := i.s.db.Exec(`INSERT INTO encryption_envelope_progress(room_id,device_id,last_ack) VALUES (?,?,'pre-restore-ack')`,
		room.ID, db.ID); err != nil {
		t.Fatal(err)
	}
	oldOrigin, err := url.Parse(i.host.URL)
	if err != nil {
		t.Fatal(err)
	}
	savedCookies := b.Jar.Cookies(oldOrigin)

	i.host.Close()
	if err := i.s.Close(); err != nil {
		t.Fatal(err)
	}
	restarted := encryptionTestInstance(t, source, "")
	for _, client := range []*http.Client{a, b} {
		client.Transport = restarted.host.Client().Transport
	}
	var unchanged encryptionDevice
	call(t, b, restarted.host.URL, "GET", "/encryption/device", nil, 200, &unchanged)
	if unchanged.ID != db.ID || unchanged.Epoch != db.Epoch || unchanged.Version != db.Version {
		t.Fatal("normal restart lost the current device, directory or epoch")
	}
	roomPath := "/encryption/rooms/" + url.PathEscape(room.ID)
	ack := map[string]string{"epoch": db.Epoch, "batchToken": "pre-restore-ack"}
	call(t, b, restarted.host.URL, "POST", roomPath+"/envelopes/ack", ack, 204)
	checkDBInt(t, restarted.s.db, "SELECT count(*) FROM encryption_one_time_keys WHERE consumed=1", 0)

	snapshot, target := filepath.Join(dir, "backup.sqlite"), filepath.Join(dir, "restored.sqlite")
	if err := BackupDatabase(t.Context(), source, snapshot); err != nil {
		t.Fatal(err)
	}
	if direct, err := New(Config{Database: snapshot}); err == nil {
		direct.Close()
		t.Fatal("server started directly from a marked backup")
	}
	claim := map[string]any{"epoch": da.Epoch, "senderVersion": da.Version, "peerVersion": db.Version, "one_time_keys": wanted}
	call(t, a, restarted.host.URL, "POST", roomPath+"/keys/claim", claim, 200)
	checkDBInt(t, restarted.s.db, "SELECT count(*) FROM encryption_one_time_keys WHERE consumed=1", 1)
	call(t, b, restarted.host.URL, "DELETE", "/encryption/devices/"+db.ID, nil, 204)
	if err := DisableLocalAccount(t.Context(), source, suspended.ID); err != nil {
		t.Fatal(err)
	}

	if err := CopyDatabase(t.Context(), snapshot, target); err != nil {
		t.Fatal(err)
	}
	restored := encryptionTestInstance(t, target, "")
	checkDBInt(t, restored.s.db, "SELECT count(*) FROM encryption_recovery_accounts WHERE approved_at IS NULL", 3)
	checkDBInt(t, restored.s.db, "SELECT count(*) FROM encryption_one_time_keys", 0)
	checkDBInt(t, restored.s.db, "SELECT count(*) FROM encryption_device_pairs", 0)
	checkDBInt(t, restored.s.db, "SELECT count(*) FROM encryption_envelope_progress", 0)
	checkDBInt(t, restored.s.db, "SELECT count(*) FROM encryption_devices WHERE token_hash IS NOT NULL", 0)
	if err := DisableLocalAccount(t.Context(), target, suspended.ID); err != nil {
		t.Fatal(err)
	}
	if err := AllowRestoredEncryptionAccount(t.Context(), target, suspended.ID, "fixture-suspension"); err == nil {
		t.Fatal("could approve an account disabled during reconciliation")
	}
	if err := AllowRestoredEncryptionBackup(t.Context(), target, bob.ID, "00000000000000000000000000000000", "fixture-missing"); !errors.Is(err, errEncryptionBackup) {
		t.Fatalf("unexpected result for missing backup: %v", err)
	}
	origin, err := url.Parse(restored.host.URL)
	if err != nil {
		t.Fatal(err)
	}
	client := encryptionTestClient(t, restored)
	client.Jar.SetCookies(origin, savedCookies)
	call(t, client, restored.host.URL, "GET", "/encryption/device", nil, 401)
	call(t, client, restored.host.URL, "POST", "/login", credentials{Username: suspended.Username, Password: encryptionTestPassword}, 401)
	call(t, client, restored.host.URL, "POST", "/login", credentials{Username: bob.Username, Password: encryptionTestPassword}, 200)
	call(t, client, restored.host.URL, "GET", "/encryption/backups", nil, 403)
	call(t, client, restored.host.URL, "POST", "/encryption/devices", map[string]string{"password": encryptionTestPassword}, 403)
	if err := AllowRestoredEncryptionAccount(t.Context(), target, bob.ID, "fixture-bob-verified"); err != nil {
		t.Fatal(err)
	}
	call(t, client, restored.host.URL, "GET", "/encryption/device", nil, 403)
	fresh := encryptionTestEnroll(t, restored, client)
	if fresh.ID == db.ID || fresh.MatrixID != db.MatrixID || fresh.Epoch == db.Epoch {
		t.Fatal("enrollment reused the old device or epoch or changed the stable account")
	}
	call(t, client, restored.host.URL, "POST", "/encryption/keys/upload", uploadB, 400)
}

func TestRestoreLegacyEncryptionSnapshotsUpgradesAndIsolates(t *testing.T) {
	for _, version := range []int{12, 13, 14} {
		t.Run(fmt.Sprintf("v%d", version), func(t *testing.T) {
			dir := t.TempDir()
			source := filepath.Join(dir, "legacy.sqlite")
			db, err := sqliteDatabase(source, "rwc")
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			schema := schemaV1 + migrateV1ToV2 + migrateV2ToV3 + migrateV3ToV4 + migrateV4ToV5 + migrateV5ToV6 +
				migrateV6ToV7 + migrateV7ToV8 + migrateV8ToV9 + migrateV9ToV10 + migrateV10ToV11 + migrateV11ToV12
			if version >= 13 {
				schema += migrateV12ToV13
			}
			if version == 14 {
				schema += migrateV13ToV14
			}
			if _, err := db.Exec(schema + `INSERT INTO users(id,username,display_name) VALUES (1,'alice','Alice');
				INSERT INTO encryption_accounts(user_id,matrix_id) VALUES (1,'@alice:fixture.invalid');`); err != nil {
				t.Fatal(err)
			}
			if version == 14 {
				if _, err := db.Exec(`INSERT INTO users(id,username,display_name) VALUES (2,'bob','Bob');
					INSERT INTO encryption_accounts(user_id,matrix_id) VALUES (2,'@bob:fixture.invalid');
					INSERT INTO encryption_devices(id,user_id,epoch,state,enrollment_until,expires)
					SELECT 'fixture-device',1,epoch,'revoked',0,0 FROM encryption_instance;
					INSERT INTO encryption_rooms VALUES ('fixture-room',1,2);
					INSERT INTO encryption_messages(id,room_id,epoch,sender,request_id,fingerprint,
						sender_version,peer_version,session_id,sent_at,ciphertext)
					SELECT '$fixture','fixture-room',epoch,'fixture-device','fixture-v14-request',X'012345',
						1,1,'fixture-session',42,'legacy-ciphertext' FROM encryption_instance;`); err != nil {
					t.Fatal(err)
				}
			}
			target := filepath.Join(dir, "restored.sqlite")
			if err := CopyDatabase(t.Context(), source, target); err != nil {
				t.Fatal(err)
			}
			restored, err := sqliteDatabase(target, "ro")
			if err != nil {
				t.Fatal(err)
			}
			defer restored.Close()
			checkDBInt(t, db, "PRAGMA user_version", version)
			checkDBInt(t, restored, "PRAGMA user_version", currentSchemaVersion)
			checkDBInt(t, restored, "SELECT count(*) FROM encryption_recovery_accounts WHERE user_id=1 AND approved_at IS NULL", 1)
			checkDBInt(t, restored, "SELECT count(*) FROM encryption_accounts WHERE matrix_id='@alice:fixture.invalid'", 1)
			if version == 14 {
				checkDBInt(t, restored, `SELECT count(*) FROM encryption_messages WHERE id='$fixture'
					AND fingerprint=X'012345' AND sent_at=42 AND ciphertext='legacy-ciphertext' AND expires_at IS NULL`, 1)
			}
		})
	}
}
