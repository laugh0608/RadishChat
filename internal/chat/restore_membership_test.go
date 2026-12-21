package chat

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const restoreMessageRows = `
  (2,1,2,'prior admission',20,'fixture-prior-request'),
  (3,1,1,'before rejoin',30,'fixture-boundary-request'),
  (4,1,1,'after rejoin',40,'fixture-visible-request'),
  (5,1,2,'confirmed',50,'fixture-confirmed-request'),
  (6,2,1,'direct',60,'fixture-direct-request')`

var restoreMembershipSchemas = []string{
	schemaV1 + `
    INSERT INTO users(id,username,display_name) VALUES (1,'alice','Alice'),(2,'bob','Bob');
    INSERT INTO sessions VALUES (randomblob(32),1,9999999999);
    INSERT INTO rooms(id,kind,name,owner_id) VALUES (1,'group','Fixture',1);
    INSERT INTO rooms(id,kind,direct_a,direct_b) VALUES (2,'direct',1,2);
    INSERT INTO members VALUES (1,1),(1,2),(2,1),(2,2);
    INSERT INTO messages(id,room_id,sender_id,body,sent_at,request_id) VALUES ` + restoreMessageRows + ";",
	migrateV1ToV2 + `UPDATE members SET joined_after_message_id=CASE WHEN room_id=1 AND user_id=2 THEN 3 ELSE 0 END;`,
	migrateV2ToV3, migrateV3ToV4, migrateV4ToV5, migrateV5ToV6, migrateV6ToV7, migrateV7ToV8,
	migrateV8ToV9, migrateV9ToV10, migrateV10ToV11, migrateV11ToV12, migrateV12ToV13,
	migrateV13ToV14, migrateV14ToV15,
}

func restoreMembershipFixture(t *testing.T, path string, version int, extra string) [4]string {
	t.Helper()
	db, err := sqliteDatabase(path, "rwc")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec(strings.Join(restoreMembershipSchemas[:version], "\n") + extra); err != nil {
		t.Fatal(err)
	}
	return checkRestoreMembership(t, path, version, 0, 1)
}

func checkRestoreMembership(t *testing.T, path string, version, marker, sessions int) [4]string {
	t.Helper()
	db, err := sqliteDatabase(path, "ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	checkDBInt(t, db, "PRAGMA user_version", version)
	checkDBInt(t, db, "PRAGMA application_id", marker)
	checkDBInt(t, db, "SELECT count(*) FROM sessions", sessions)
	checkDBInt(t, db, "SELECT owner_id FROM rooms WHERE id=1 AND kind='group'", 1)
	checkDBInt(t, db, "SELECT count(*) FROM rooms WHERE id=2 AND kind='direct' AND direct_a=1 AND direct_b=2", 1)
	checkDBInt(t, db, "SELECT count(*) FROM members", 4)
	checkDBInt(t, db, "SELECT count(*) FROM messages", 5)
	checkDBInt(t, db, `SELECT count(*) FROM messages WHERE (id,room_id,sender_id,body,sent_at,request_id) IN (`+restoreMessageRows+")", 5)
	if version >= 2 {
		checkDBInt(t, db, `SELECT count(*) FROM members WHERE joined_after_message_id=
    CASE WHEN room_id=1 AND user_id=2 THEN 3 ELSE 0 END`, 4)
	}
	if version < membershipIDSchemaVersion {
		checkDBInt(t, db, "SELECT count(*) FROM pragma_table_info('members') WHERE name='membership_id'", 0)
		return [4]string{}
	}
	return restoreMembershipIDs(t, db)
}

func restoreMembershipIDs(t *testing.T, db *sql.DB) [4]string {
	t.Helper()
	var ids [4]string
	for i := range ids {
		if err := db.QueryRow("SELECT membership_id FROM members WHERE room_id=? AND user_id=?", i/2+1, i%2+1).Scan(&ids[i]); err != nil {
			t.Fatal(err)
		}
	}
	return ids
}

func TestRestoreMembershipAcrossSchemas(t *testing.T) {
	for version := 1; version <= len(restoreMembershipSchemas); version++ {
		t.Run(fmt.Sprintf("v%d", version), func(t *testing.T) {
			dir := t.TempDir()
			source, backup := filepath.Join(dir, "source.sqlite"), filepath.Join(dir, "backup.sqlite")
			original := restoreMembershipFixture(t, source, version, "")
			if err := BackupDatabase(t.Context(), source, backup); err != nil {
				t.Fatal(err)
			}
			seen := make(map[string]bool)
			for _, id := range original {
				seen[id] = true
			}
			want := version
			if version >= encryptionDeviceSchemaVersion {
				want = currentSchemaVersion
			}
			for _, name := range []string{"first.sqlite", "second.sqlite"} {
				target := filepath.Join(dir, name)
				if err := CopyDatabase(t.Context(), backup, target); err != nil {
					t.Fatal(err)
				}
				ids := checkRestoreMembership(t, target, want, 0, 0)
				// v1/v2 直到首次打开迁移到 v3 才有资格标识。其余版本在恢复时就应完成轮换。
				db, err := openDB(target)
				if err != nil {
					t.Fatal(err)
				}
				defer db.Close()
				if version == 1 {
					checkDBInt(t, db, "SELECT count(*) FROM members WHERE room_id=1 AND joined_after_message_id=5", 2)
					checkDBInt(t, db, "SELECT count(*) FROM members WHERE room_id=2 AND joined_after_message_id=0", 2)
				} else {
					checkDBInt(t, db, "SELECT joined_after_message_id FROM members WHERE room_id=1 AND user_id=2", 3)
				}
				if _, err := db.Exec(`INSERT INTO messages(room_id,sender_id,body,sent_at,request_id)
    VALUES (1,2,'confirmed',50,'fixture-confirmed-request')`); !recordConflict(err) {
					t.Fatalf("message deduplication changed: %v", err)
				}
				opened := restoreMembershipIDs(t, db)
				if version >= membershipIDSchemaVersion && opened != ids {
					t.Errorf("%s: opening the database changed restored memberships", name)
				}
				for _, id := range opened {
					if len(id) != 32 || seen[id] {
						t.Errorf("%s: invalid or reused membership", name)
						break
					}
					seen[id] = true
				}
			}
			if checkRestoreMembership(t, source, version, 0, 1) != original {
				t.Fatal("source membership changed")
			}
			if checkRestoreMembership(t, backup, version, backupApplicationID, 0) != original {
				t.Fatal("backup membership changed")
			}
		})
	}
}

func TestRestoreMembershipFailureDoesNotPublish(t *testing.T) {
	dir := t.TempDir()
	source, backup := filepath.Join(dir, "source.sqlite"), filepath.Join(dir, "backup.sqlite")
	original := restoreMembershipFixture(t, source, 11, `
    CREATE TRIGGER stop_rotation BEFORE UPDATE OF membership_id ON members WHEN OLD.room_id=2
    BEGIN SELECT RAISE(ABORT,'fixture blocked rotation'); END;`)
	// 先直接对合成库验证事务回滚，包括轮换前删除的登录会话。
	if err := prepareDatabaseCopy(t.Context(), source, false); err == nil || !strings.Contains(err.Error(), "fixture blocked rotation") {
		t.Fatalf("expected rollback, got %v", err)
	}
	if checkRestoreMembership(t, source, 11, 0, 1) != original {
		t.Fatal("failed transaction changed membership")
	}
	if err := BackupDatabase(t.Context(), source, backup); err != nil {
		t.Fatal(err)
	}
	destination := t.TempDir()
	err := CopyDatabase(t.Context(), backup, filepath.Join(destination, "restore.sqlite"))
	if err == nil || !strings.Contains(err.Error(), "fixture blocked rotation") {
		t.Errorf("expected membership update failure, got %v", err)
	}
	if files, err := os.ReadDir(destination); err != nil || len(files) != 0 {
		t.Errorf("restore left files: %v (%v)", files, err)
	}
	if checkRestoreMembership(t, backup, 11, backupApplicationID, 0) != original {
		t.Fatal("failed restore changed backup")
	}
}
