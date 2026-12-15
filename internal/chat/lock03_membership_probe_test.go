//go:build lock01probe && lock01browser

package chat

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The membership probe starts with the owner alone. Device and account revocation
// run unchanged. Test-only triggers attach group cleanup to their transactions.
const lock03MembershipSchema = `
DELETE FROM lock03_members WHERE device='B1';
INSERT INTO lock03_rooms SELECT '!other:probe.invalid',owner,epoch,revision FROM lock03_rooms;
INSERT INTO lock03_members SELECT '!other:probe.invalid',account,device,admission,floor FROM lock03_members;
-- Keep account membership when a device is revoked. Leaving the group or
-- being removed ends both, so a later join establishes a new account floor.
CREATE TABLE lock03_accounts (
  room TEXT NOT NULL REFERENCES lock03_rooms, account INTEGER NOT NULL REFERENCES users,
  joined_after INTEGER NOT NULL, PRIMARY KEY(room,account)
);
INSERT INTO lock03_accounts SELECT room,account,floor FROM lock03_members;
CREATE TRIGGER lock03_join AFTER INSERT ON lock03_members BEGIN
  INSERT INTO lock03_accounts VALUES (NEW.room,NEW.account,NEW.floor) ON CONFLICT DO NOTHING;
END;
CREATE TABLE lock03_invites (
  id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES lock03_rooms, revision INTEGER NOT NULL,
  epoch TEXT NOT NULL, account INTEGER NOT NULL REFERENCES users, guest TEXT REFERENCES encryption_devices,
  expires INTEGER NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE lock03_flows (
  id TEXT PRIMARY KEY, invite TEXT REFERENCES lock03_invites ON DELETE SET NULL,
  member TEXT NOT NULL, member_key TEXT NOT NULL, guest_key TEXT NOT NULL,
  member_ok INTEGER NOT NULL DEFAULT 0, guest_ok INTEGER NOT NULL DEFAULT 0,
  UNIQUE(invite,member)
);
CREATE TABLE lock03_events (
  seq INTEGER PRIMARY KEY, flow TEXT NOT NULL REFERENCES lock03_flows,
  sender TEXT NOT NULL, target TEXT NOT NULL, type TEXT NOT NULL, content TEXT NOT NULL,
  UNIQUE(flow,sender,type)
);
CREATE TRIGGER lock03_forget_events BEFORE DELETE ON lock03_invites BEGIN
  DELETE FROM lock03_events WHERE flow IN (SELECT id FROM lock03_flows WHERE invite=OLD.id);
END;
CREATE TRIGGER lock03_revision AFTER UPDATE OF revision ON lock03_rooms BEGIN
  DELETE FROM lock03_invites WHERE room=NEW.id;
END;
CREATE TRIGGER lock03_depart AFTER DELETE ON lock03_members BEGIN
  DELETE FROM lock03_batches WHERE room=OLD.room AND device=OLD.device;
  DELETE FROM lock03_envelopes WHERE target=OLD.device AND message_id IN
    (SELECT id FROM lock03_messages WHERE room=OLD.room);
  UPDATE lock03_rooms SET revision=revision+1 WHERE id=OLD.room;
END;
CREATE TABLE lock03_fault (device TEXT PRIMARY KEY);
INSERT INTO lock03_fault VALUES ('B1');
CREATE TRIGGER lock03_revoke AFTER UPDATE OF state ON encryption_devices WHEN NEW.state='revoked' BEGIN
  DELETE FROM lock03_invites WHERE guest=NEW.id;
  DELETE FROM lock03_members WHERE device=NEW.id;
  SELECT RAISE(ABORT,'injected fixture revocation failure') WHERE NEW.id IN (SELECT device FROM lock03_fault);
END;
`

type lock03Admission struct {
	Op, User, Device, Invite, Flow, Fingerprint, Type string
	Content                                           map[string]json.RawMessage
	After                                             int64
}

func (p lock03Probe) members(w http.ResponseWriter, r *http.Request, u user) {
	var in lock03Admission
	if !readJSON(w, r, &in) {
		return
	}
	result := map[string]any{}
	ctx, room := r.Context(), r.PathValue("room")
	err := p.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State != "active" {
			return errEncryptionDevice
		}
		var owner, revision int64
		var member bool
		err := tx.QueryRowContext(ctx, `SELECT owner,revision,EXISTS(SELECT 1 FROM lock03_members WHERE room=r.id AND device=?)
            FROM lock03_rooms r WHERE id=? AND epoch=?`, d.ID, room, d.Epoch).Scan(&owner, &revision, &member)
		if err != nil {
			return err
		}
		admin := member && owner == u.ID
		switch in.Op {
		case "clear-revocation-fault":
			if !admin {
				return errEncryptionDevice
			}
			return lock03Change(ctx, tx, "DELETE FROM lock03_fault WHERE device='B1'")
		case "invite":
			if !admin {
				return errEncryptionDevice
			}
			id := randomText(24)
			result["invite"] = id
			return lock03Change(ctx, tx, `INSERT INTO lock03_invites(id,room,revision,epoch,account,expires)
                SELECT ?,?,?,?,a.user_id,unixepoch()+600 FROM encryption_accounts a JOIN users u ON u.id=a.user_id
                WHERE a.matrix_id=? AND u.status='active'
                AND NOT EXISTS (SELECT 1 FROM lock03_members WHERE room=? AND account=a.user_id)`,
				id, room, revision, d.Epoch, in.User, room)
		case "withdraw", "expire":
			if !admin {
				return errEncryptionDevice
			}
			if in.Op == "expire" { // Move only this synthetic invitation's deadline.
				return lock03Change(ctx, tx, "UPDATE lock03_invites SET expires=unixepoch()-1 WHERE room=? AND id=?", room, in.Invite)
			}
			return lock03Change(ctx, tx, "DELETE FROM lock03_invites WHERE room=? AND id=?", room, in.Invite)
		case "leave", "remove":
			if in.Op == "leave" {
				in.Device = d.ID
			} else if !admin {
				return errEncryptionDevice
			}
			if err := lock03Change(ctx, tx, `DELETE FROM lock03_accounts WHERE room=? AND account<>?
                AND account=(SELECT account FROM lock03_members WHERE room=? AND device=?)`, room, owner, room, in.Device); err != nil {
				return err
			}
			return lock03Change(ctx, tx, "DELETE FROM lock03_members WHERE room=? AND device=?", room, in.Device)
		}
		var guest string
		var account int64
		closing := in.Op == "poll" || (in.Op == "event" && in.Type == matrixVerificationPrefix+"cancel")
		err = tx.QueryRowContext(ctx, `SELECT coalesce(guest,''),account FROM lock03_invites
            WHERE id=? AND room=? AND epoch=? AND revision=? AND expires>unixepoch() AND (cancelled=0 OR ?)`,
			in.Invite, room, d.Epoch, revision, closing).Scan(&guest, &account)
		if errors.Is(err, sql.ErrNoRows) {
			return errEncryptionVerification
		}
		if err != nil {
			return err
		}
		if in.Op == "accept" {
			if account != u.ID || guest != "" {
				return errEncryptionDevice
			}
			return lock03Change(ctx, tx, "UPDATE lock03_invites SET guest=? WHERE id=? AND guest IS NULL", d.ID, in.Invite)
		}
		if guest == "" || (!member && guest != d.ID) {
			return errEncryptionDevice
		}
		if in.Op == "join" {
			if guest != d.ID {
				return errEncryptionDevice
			}
			// Each current member needs a distinct completed flow for this guest
			// at this revision. Re-read both immutable device fingerprints.
			err = lock03Change(ctx, tx, `INSERT INTO lock03_members
                SELECT ?,?,?,?,coalesce((SELECT max(id) FROM lock03_messages WHERE room=?),0)
                WHERE (SELECT count(*) FROM lock03_members WHERE room=?) BETWEEN 1 AND 2
                AND NOT EXISTS(SELECT 1 FROM lock03_members m WHERE m.room=? AND NOT EXISTS (
                    SELECT 1 FROM lock03_flows f JOIN encryption_devices a ON a.id=f.member
                    JOIN encryption_devices b ON b.id=? WHERE f.member=m.device AND f.invite=?
                    AND f.member_ok AND f.guest_ok AND a.epoch=b.epoch AND a.state='active' AND a.expires>unixepoch()
                    AND f.member_key=json_extract(a.device_keys,'$.keys."ed25519:'||a.id||'"')
                    AND f.guest_key=json_extract(b.device_keys,'$.keys."ed25519:'||b.id||'"')))`,
				room, u.ID, d.ID, revision+1, room, room, room, guest, in.Invite)
			if err != nil {
				return err
			}
			return lock03Change(ctx, tx, "UPDATE lock03_rooms SET revision=revision+1 WHERE id=?", room)
		}
		return in.sas(ctx, tx, room, d, guest, result)
	})
	if err != nil {
		encryptionError(w, "lock03-membership", err)
		return
	}
	if result["mismatch"] == true {
		// Report the refusal only after the cancellation has committed.
		encryptionError(w, "lock03-membership", errEncryptionVerification)
		return
	}
	reply(w, 200, result)
}

// A stale invitation, an absent target or a missing confirmation must not
// silently advance the roster.
func lock03Change(ctx context.Context, tx *sql.Tx, query string, args ...any) error {
	res, err := tx.ExecContext(ctx, query, args...)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n != 1 {
		return errEncryptionVerification
	}
	return err
}

func (in lock03Admission) sas(ctx context.Context, tx *sql.Tx, room string, d encryptionDevice, guest string, out map[string]any) error {
	member := d.ID
	if d.ID == guest {
		member = in.Device
	} else if in.Device != guest {
		return errEncryptionDevice
	}
	var memberKey, guestKey string
	err := tx.QueryRowContext(ctx, `SELECT json_extract(a.device_keys,'$.keys."ed25519:'||a.id||'"'),
        json_extract(b.device_keys,'$.keys."ed25519:'||b.id||'"')
        FROM lock03_members m JOIN encryption_devices a ON m.device=a.id JOIN encryption_devices b ON b.id=?
        WHERE m.room=? AND m.device=? AND a.epoch=? AND b.epoch=? AND a.state='active' AND b.state='active'
        AND a.expires>unixepoch() AND b.expires>unixepoch()`, guest, room, member, d.Epoch, d.Epoch).Scan(&memberKey, &guestKey)
	if errors.Is(err, sql.ErrNoRows) {
		return errEncryptionDevice
	}
	if err != nil {
		return err
	}
	if in.Op == "event" && in.Type == matrixVerificationPrefix+"request" {
		if d.ID != member {
			return errEncryptionDevice
		}
		err = lock03Change(ctx, tx, `INSERT INTO lock03_flows(id,invite,member,member_key,guest_key)
            VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`, in.Flow, in.Invite, member, memberKey, guestKey)
		if err != nil {
			return err
		}
	}
	var bound bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM lock03_flows WHERE id=? AND invite=?
        AND member=? AND member_key=? AND guest_key=?)`, in.Flow, in.Invite, member, memberKey, guestKey).Scan(&bound)
	if err != nil {
		return err
	}
	if !bound {
		return errEncryptionVerification
	}
	switch in.Op {
	case "event":
		kind, ok := strings.CutPrefix(in.Type, matrixVerificationPrefix)
		flow, source, err := verificationContent(kind, in.Content)
		if !ok || err != nil || flow != in.Flow || (source != "" && source != d.ID) {
			return errEncryptionVerification
		}
		if kind == "cancel" {
			// Deny admission immediately but let the other SDK consume the cancellation.
			if err := lock03Change(ctx, tx, "UPDATE lock03_invites SET cancelled=1 WHERE id=?", in.Invite); err != nil {
				return err
			}
		}
		body, err := json.Marshal(in.Content)
		if err != nil {
			return err
		}
		return lock03Change(ctx, tx, `INSERT INTO lock03_events(flow,sender,target,type,content)
            VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING`, in.Flow, d.ID, in.Device, in.Type, string(body))
	case "poll":
		rows, err := tx.QueryContext(ctx, `SELECT e.seq,a.matrix_id,e.type,e.content FROM lock03_events e
            JOIN encryption_devices d ON d.id=e.sender JOIN encryption_accounts a ON a.user_id=d.user_id
            WHERE e.flow=? AND e.target=? AND e.sender=? AND seq>?
            AND (e.type='m.key.verification.cancel' OR (SELECT cancelled FROM lock03_invites WHERE id=?)=0)
            ORDER BY seq`, in.Flow, d.ID, in.Device, in.After, in.Invite)
		if err != nil {
			return err
		}
		defer rows.Close()
		events := []encryptionVerificationEvent{}
		for rows.Next() {
			var e encryptionVerificationEvent
			var content string
			if err := rows.Scan(&in.After, &e.Sender, &e.Type, &content); err != nil {
				return err
			}
			e.Content = json.RawMessage(content)
			events = append(events, e)
		}
		out["events"], out["after"] = events, in.After
		return rows.Err()
	case "confirm":
		expected := guestKey
		if d.ID == guest {
			expected = memberKey
		}
		if in.Fingerprint != expected {
			out["mismatch"] = true
			return lock03Change(ctx, tx, "UPDATE lock03_invites SET cancelled=1 WHERE id=?", in.Invite)
		}
		return lock03Change(ctx, tx, `UPDATE lock03_flows SET member_ok=member_ok OR member=?,guest_ok=guest_ok OR member<>?
            WHERE id=? AND (SELECT count(DISTINCT type)=7 AND sum(type='m.key.verification.key')=2
            AND sum(type='m.key.verification.mac')=2 AND sum(type='m.key.verification.done')=2
            FROM lock03_events WHERE flow=?)`, d.ID, d.ID, in.Flow, in.Flow)
	}
	return errEncryptionVerification
}

// Claim only from the same current group. No private-chat pair is created.
func (p lock03Probe) claim(w http.ResponseWriter, r *http.Request, u user) {
	var in struct {
		Device, Epoch       string
		Revision, Admission int64
	}
	if !readJSON(w, r, &in) {
		return
	}
	var key string
	var payload string
	if p.room(w, r, u, func(tx *sql.Tx, m lock03Access) error {
		if in.Epoch != m.epoch || in.Revision != m.revision || in.Admission != m.admission {
			return errEncryptionVersion
		}
		err := tx.QueryRowContext(r.Context(), `UPDATE encryption_one_time_keys SET consumed=1 WHERE rowid=(
            SELECT k.rowid FROM encryption_one_time_keys k JOIN lock03_members m ON k.device_id=m.device
            JOIN encryption_devices d ON d.id=m.device JOIN users u ON u.id=m.account
            WHERE m.room=? AND m.device=? AND m.device<>? AND d.epoch=? AND d.state='active' AND u.status='active'
            AND d.expires>unixepoch() AND k.consumed=0 ORDER BY k.rowid LIMIT 1) RETURNING key_id,payload`,
			m.room, in.Device, m.device, m.epoch).Scan(&key, &payload)
		if errors.Is(err, sql.ErrNoRows) {
			return errEncryptionPair
		}
		return err
	}) {
		reply(w, 200, []any{key, json.RawMessage(payload)})
	}
}

func TestLOCK03Membership(t *testing.T) {
	cli := os.Getenv("LOCK03_PLAYWRIGHT_CLI")
	if cli == "" {
		t.Fatal("run testdata/lock-03-group/run-browser-probe.sh")
	}
	db := filepath.Join(t.TempDir(), "membership.sqlite")
	i := encryptionTestInstance(t, db, "")
	if _, err := i.s.db.Exec(lock03Schema); err != nil {
		t.Fatal(err)
	}
	lock03Sessions(t, i, true, lock03Room)
	lock03DeviceFixture(t, i)
	if _, err := i.s.db.Exec(lock03MembershipSchema); err != nil {
		t.Fatal(err)
	}
	lock03BrowserAssets(t, i.s)
	p := lock03Probe{Server: i.s, restricted: true, membership: true}
	p.installRoutes()
	p.mux.HandleFunc("GET "+lock03Path+"/counts", p.withUser(p.counts))
	// Test driver for the real offline maintenance operation, scoped to this
	// instance's synthetic Carol. No product HTTP endpoint exists for it.
	p.mux.HandleFunc("POST /lock03-disable-carol", p.withUser(func(w http.ResponseWriter, r *http.Request, u user) {
		if u.Username != "carol" {
			fail(w, 403, "wrong fixture account")
			return
		}
		if err := DisableLocalAccount(r.Context(), db, u.ID); err != nil {
			t.Errorf("disable fixture: %v", err)
			fail(w, 500, "disable failed")
			return
		}
		w.WriteHeader(204)
	}))
	spki := sha256.Sum256(i.host.Certificate().RawSubjectPublicKeyInfo)
	runLockBrowserScenario(t, cli, i.host.URL+"/lock03-ui", "../lock-03-group/membership-scenario.js",
		"LOCK03_MEMBERSHIP_PASSED", base64.StdEncoding.EncodeToString(spki[:]))
	for _, table := range []string{"messages", "encryption_messages", "encryption_rooms", "encryption_device_pairs", "lock03_envelopes", "lock03_invites", "lock03_events"} {
		checkDBInt(t, i.s.db, "SELECT count(*) FROM "+table, 0)
	}
	checkDBInt(t, i.s.db, `SELECT count(*) FROM lock03_batches WHERE device IN ('B1','C1')`, 0)
	checkDBInt(t, i.s.db, `SELECT count(*) FROM lock03_members WHERE device IN ('B1','C1')`, 0)
	checkDBInt(t, i.s.db, `SELECT count(*) FROM encryption_devices WHERE state='revoked' AND id IN ('B1','C1')`, 2)
	checkDBInt(t, i.s.db, `SELECT count(*) FROM users WHERE username='carol' AND status='disabled'`, 1)
	checkDBInt(t, i.s.db, `SELECT count(*) FROM lock03_messages WHERE request_id='fixture-write-failure' OR instr(ciphertext,'LOCK03_SYNTHETIC')>0`, 0)
	checkDBInt(t, i.s.db, "SELECT count(*) FROM lock03_messages", 10)
	checkDBInt(t, i.s.db, `SELECT count(*) FROM lock03_members m JOIN lock03_accounts a USING(room,account)
		WHERE m.device='B2' AND a.joined_after=2 AND m.floor=7`, 1)
}
