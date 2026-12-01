// This fixture exercises storage and authorization using opaque synthetic data.
package deliveryprobe

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"path/filepath"
	"slices"
	"testing"

	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

const schema = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, device_version INTEGER NOT NULL);
CREATE TABLE devices (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), active INTEGER NOT NULL);
CREATE TABLE members (room TEXT, account_id TEXT REFERENCES accounts(id), PRIMARY KEY (room, account_id));
CREATE TABLE messages (
  id INTEGER PRIMARY KEY, room TEXT NOT NULL, sender TEXT NOT NULL REFERENCES devices(id),
  request_id TEXT NOT NULL, digest BLOB NOT NULL, ciphertext TEXT NOT NULL,
  UNIQUE (room, sender, request_id)
);
CREATE TABLE envelopes (
  message_id INTEGER REFERENCES messages(id), target TEXT REFERENCES devices(id), payload TEXT NOT NULL,
  PRIMARY KEY (message_id, target)
);
INSERT INTO accounts VALUES ('alice', 1), ('bob', 1), ('carol', 1);
INSERT INTO devices VALUES ('A1', 'alice', 1), ('A2', 'alice', 1), ('B1', 'bob', 1), ('B2', 'bob', 1), ('C1', 'carol', 1);
INSERT INTO members VALUES ('direct', 'alice'), ('direct', 'bob');`

var (
	errUnauthorized = errors.New("sender or recipient is unauthorized")
	errStale        = errors.New("device list changed")
	errRequestReuse = errors.New("request ID already used for another delivery")
)

type envelope struct{ Target, Payload string }

type delivery struct {
	Room, Sender, PeerAccount, RequestID, Ciphertext string
	SenderVersion, PeerVersion                       int
	Envelopes                                        []envelope
}

func queued() delivery {
	return delivery{"direct", "A1", "bob", "queued", "ciphertext-1", 1, 1,
		[]envelope{{"A2", "key-for-A2"}, {"B1", "key-for-B1"}, {"B2", "key-for-B2"}}}
}

func memberDevice(tx *sql.Tx, room, device string) (string, int, error) {
	var account string
	var version int
	err := tx.QueryRow(`SELECT d.account_id, a.device_version FROM devices d
		JOIN members m ON m.account_id=d.account_id JOIN accounts a ON a.id=d.account_id
		WHERE m.room=? AND d.id=? AND d.active=1`, room, device).Scan(&account, &version)
	if errors.Is(err, sql.ErrNoRows) {
		err = errUnauthorized
	}
	return account, version, err
}

func deliver(tx *sql.Tx, input delivery) (int64, error) {
	senderAccount, senderVersion, err := memberDevice(tx, input.Room, input.Sender)
	if err != nil {
		return 0, err
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		return 0, err
	}
	digest := sha256.Sum256(encoded)
	var id int64
	var existing []byte
	err = tx.QueryRow(`SELECT id, digest FROM messages WHERE room=? AND sender=? AND request_id=?`,
		input.Room, input.Sender, input.RequestID).Scan(&id, &existing)
	switch {
	case err == nil && slices.Equal(existing, digest[:]):
		return id, nil
	case err == nil:
		return 0, errRequestReuse
	case !errors.Is(err, sql.ErrNoRows):
		return 0, err
	}
	var peerVersion int
	err = tx.QueryRow(`SELECT a.device_version FROM accounts a JOIN members m ON m.account_id=a.id
		WHERE m.room=? AND a.id=? AND a.id<>?`, input.Room, input.PeerAccount, senderAccount).Scan(&peerVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, errUnauthorized
	}
	if err != nil {
		return 0, err
	}
	if input.SenderVersion != senderVersion || input.PeerVersion != peerVersion {
		return 0, errStale
	}
	result, err := tx.Exec(`INSERT INTO messages(room, sender, request_id, digest, ciphertext) VALUES (?, ?, ?, ?, ?)`,
		input.Room, input.Sender, input.RequestID, digest[:], input.Ciphertext)
	if err != nil {
		return 0, err
	}
	id, err = result.LastInsertId()
	if err != nil {
		return 0, err
	}
	for _, item := range input.Envelopes {
		if _, _, err := memberDevice(tx, input.Room, item.Target); err != nil {
			return 0, err
		}
		if _, err := tx.Exec(`INSERT INTO envelopes VALUES (?, ?, ?)`, id, item.Target, item.Payload); err != nil {
			return 0, err
		}
	}
	return id, nil
}

func submit(db *sql.DB, input delivery) (int64, error) {
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	id, err := deliver(tx, input)
	if err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

func revoke(db *sql.DB, device string) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var account string
	if err := tx.QueryRow(`UPDATE devices SET active=0 WHERE id=? AND active=1 RETURNING account_id`, device).Scan(&account); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE accounts SET device_version=device_version+1 WHERE id=?`, account); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM envelopes WHERE target=?`, device); err != nil {
		return err
	}
	return tx.Commit()
}

func pull(db *sql.DB, room, device string) (int, error) {
	tx, err := db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if _, _, err := memberDevice(tx, room, device); err != nil {
		return 0, err
	}
	var count int
	err = tx.QueryRow(`SELECT COUNT(*) FROM envelopes e JOIN messages m ON m.id=e.message_id
		WHERE m.room=? AND e.target=?`, room, device).Scan(&count)
	return count, err
}

func connect(t *testing.T, path, mode string) *sql.DB {
	t.Helper()
	dsn := url.URL{Scheme: "file", Path: path}
	dsn.RawQuery = url.Values{"_txlock": {mode}, "_pragma": {"busy_timeout(0)", "foreign_keys(1)"}}.Encode()
	db, err := sql.Open("sqlite", dsn.String())
	check(t, err)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() { check(t, db.Close()) })
	return db
}

func database(t *testing.T, journal string) (string, *sql.DB) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "delivery.db")
	db := connect(t, path, "immediate")
	var actualJournal, version string
	check(t, db.QueryRow(`PRAGMA journal_mode=`+journal).Scan(&actualJournal))
	check(t, db.QueryRow(`SELECT sqlite_version()`).Scan(&version))
	if actualJournal != journal {
		t.Fatalf("journal mode = %s, want %s", actualJournal, journal)
	}
	t.Logf("SQLite %s, journal_mode=%s", version, actualJournal)
	_, err := db.Exec(schema)
	check(t, err)
	return path, db
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func expect(t *testing.T, got, want error) {
	t.Helper()
	if !errors.Is(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func expectCode(t *testing.T, err error, code int) {
	t.Helper()
	var sqliteErr *sqlite.Error
	if !errors.As(err, &sqliteErr) || sqliteErr.Code() != code {
		t.Fatalf("got %v, want SQLite code %d", err, code)
	}
	t.Logf("SQLite returned code %d", code)
}

func count(t *testing.T, db *sql.DB, query string, want int) {
	t.Helper()
	var got int
	check(t, db.QueryRow(query).Scan(&got))
	if got != want {
		t.Fatalf("%s = %d, want %d", query, got, want)
	}
}

func TestDeliveryTransactions(t *testing.T) {
	t.Run("revoke_before_send", func(t *testing.T) {
		path, sender := database(t, "delete")
		remover := connect(t, path, "immediate")
		check(t, revoke(remover, "B2"))
		_, err := submit(sender, queued())
		expect(t, err, errStale)
		count(t, sender, `SELECT COUNT(*) FROM messages`, 0)
		count(t, sender, `SELECT COUNT(*) FROM envelopes`, 0)

		check(t, revoke(remover, "C1"))
		fresh := delivery{"direct", "A1", "bob", "refreshed", "ciphertext-2", 1, 2,
			[]envelope{{"A2", "new-key-for-A2"}, {"B1", "new-key-for-B1"}}}
		wrongTarget := fresh
		wrongTarget.Envelopes = []envelope{{"B2", "key-for-revoked-device"}}
		_, err = submit(sender, wrongTarget)
		expect(t, err, errUnauthorized)
		_, err = submit(sender, fresh)
		check(t, err)
		count(t, sender, `SELECT COUNT(*) FROM envelopes`, 2)
		_, err = pull(remover, "direct", "B2")
		expect(t, err, errUnauthorized)
		check(t, revoke(remover, "A2"))
		fresh.RequestID = "stale-sender-version"
		_, err = submit(sender, fresh)
		expect(t, err, errStale)
		count(t, sender, `SELECT COUNT(*) FROM messages`, 1)
	})

	t.Run("send_before_revoke_and_retry", func(t *testing.T) {
		path, sender := database(t, "delete")
		other := connect(t, path, "immediate")
		bob := delivery{"direct", "B2", "alice", "bob-sent", "from-B2", 1, 1, []envelope{{"A1", "key-for-A1"}}}
		_, err := submit(sender, bob)
		check(t, err)

		tx, err := sender.Begin()
		check(t, err)
		defer tx.Rollback()
		original := queued()
		id, err := deliver(tx, original)
		check(t, err)
		expectCode(t, revoke(other, "B2"), sqlite3.SQLITE_BUSY)
		check(t, tx.Commit())
		pending, err := pull(other, "direct", "B2")
		check(t, err)
		if pending != 1 {
			t.Fatalf("pending before revocation = %d, want 1", pending)
		}
		check(t, revoke(other, "B2"))
		_, err = pull(other, "direct", "B2")
		expect(t, err, errUnauthorized)
		pending, err = pull(other, "direct", "B1")
		check(t, err)
		if pending != 1 {
			t.Fatalf("pending for remaining device = %d, want 1", pending)
		}
		receipt, err := submit(other, original)
		check(t, err)
		if receipt != id {
			t.Fatalf("replayed receipt = %d, want %d", receipt, id)
		}
		original.Ciphertext = "different-ciphertext"
		_, err = submit(other, original)
		expect(t, err, errRequestReuse)
		_, err = submit(other, bob)
		expect(t, err, errUnauthorized)
		count(t, other, `SELECT COUNT(*) FROM messages`, 2)
		count(t, other, `SELECT COUNT(*) FROM envelopes WHERE target='B2'`, 0)
	})

	t.Run("deferred_wal_snapshot", func(t *testing.T) {
		path, remover := database(t, "wal")
		sender := connect(t, path, "deferred")
		tx, err := sender.Begin()
		check(t, err)
		defer tx.Rollback()
		_, version, err := memberDevice(tx, "direct", "B2")
		check(t, err)
		if version != 1 {
			t.Fatalf("version before revocation = %d, want 1", version)
		}
		check(t, revoke(remover, "B2"))
		_, err = deliver(tx, queued())
		expectCode(t, err, sqlite3.SQLITE_BUSY_SNAPSHOT)
		check(t, tx.Rollback())
		_, err = submit(sender, queued())
		expect(t, err, errStale)
		count(t, remover, `SELECT COUNT(*) FROM messages`, 0)
		count(t, remover, `SELECT COUNT(*) FROM envelopes`, 0)
	})

	t.Run("envelope_failure_rolls_back_delivery", func(t *testing.T) {
		path, sender := database(t, "delete")
		observer := connect(t, path, "immediate")
		_, err := sender.Exec(`CREATE TRIGGER fail_after_first_envelope BEFORE INSERT ON envelopes
			WHEN NEW.target='B1' AND EXISTS (SELECT 1 FROM envelopes WHERE message_id=NEW.message_id AND target='A2')
			BEGIN SELECT RAISE(ABORT, 'injected envelope failure'); END`)
		check(t, err)
		_, err = submit(sender, queued())
		expectCode(t, err, sqlite3.SQLITE_CONSTRAINT_TRIGGER)
		count(t, observer, `SELECT COUNT(*) FROM messages`, 0)
		count(t, observer, `SELECT COUNT(*) FROM envelopes`, 0)
		_, err = sender.Exec(`DROP TRIGGER fail_after_first_envelope`)
		check(t, err)
		_, err = submit(sender, queued())
		check(t, err)
		count(t, observer, `SELECT COUNT(*) FROM messages`, 1)
		count(t, observer, `SELECT COUNT(*) FROM envelopes`, 3)
	})
}
