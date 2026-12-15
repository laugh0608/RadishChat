package chat

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
)

const migrateV13ToV14 = `
CREATE TABLE encryption_recovery_accounts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  evidence TEXT,
  approved_at INTEGER,
  CHECK ((evidence IS NULL)=(approved_at IS NULL))
);
CREATE TABLE encryption_backups (
  id TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES encryption_accounts(user_id),
  epoch TEXT NOT NULL,
  public_key TEXT NOT NULL,
  auth_data TEXT,
  etag INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL CHECK (state IN ('active','paused','isolated','read_only','deleted')),
  recovery_evidence TEXT,
  approved_at INTEGER,
  CHECK ((auth_data IS NULL)=(state='deleted')),
  CHECK ((recovery_evidence IS NOT NULL)=(state='read_only')),
  CHECK ((approved_at IS NULL)=(recovery_evidence IS NULL)),
  UNIQUE (user_id,public_key)
);
CREATE UNIQUE INDEX encryption_active_backup ON encryption_backups(user_id) WHERE state='active';
CREATE INDEX encryption_backups_by_owner ON encryption_backups(user_id,id);
CREATE TABLE encryption_backup_keys (
  version TEXT NOT NULL REFERENCES encryption_backups(id),
  room_id TEXT NOT NULL REFERENCES encryption_rooms(id),
  session_id TEXT NOT NULL,
  first_message_index INTEGER NOT NULL,
  forwarded_count INTEGER NOT NULL,
  is_verified INTEGER NOT NULL CHECK (is_verified IN (0,1)),
  session_data TEXT NOT NULL,
  PRIMARY KEY (version,room_id,session_id)
);
CREATE INDEX encryption_history_by_room ON encryption_messages(room_id,sequence);
PRAGMA user_version = 14;
`

var (
	errEncryptionRecovery   = errors.New("encryption-recovery-required")
	errEncryptionBackup     = errors.New("backup-version-unavailable")
	errEncryptionBackupEdit = errors.New("backup-version-not-active")
	encryptionOpaqueID      = regexp.MustCompile(`^[0-9a-f]{32}$`)
	recoveryEvidenceID      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)
)

func isolateEncryptionCopy(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO encryption_recovery_accounts(user_id)
		SELECT id FROM users WHERE true ON CONFLICT(user_id) DO UPDATE SET evidence=NULL,approved_at=NULL;
		UPDATE encryption_backups SET state='isolated',recovery_evidence=NULL,approved_at=NULL WHERE state<>'deleted'`)
	return err
}

func requireEncryptionRecoveryAccess(ctx context.Context, tx *sql.Tx, userID int64) error {
	var isolated bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM encryption_recovery_accounts
		WHERE user_id=? AND approved_at IS NULL)`, userID).Scan(&isolated); err != nil {
		return err
	}
	if isolated {
		return errEncryptionRecovery
	}
	return nil
}

// AllowRestoredEncryptionAccount 记录维护者依据独立记录核对后的放行决定。
func AllowRestoredEncryptionAccount(ctx context.Context, database string, userID int64, evidence string) error {
	if userID < 1 || !recoveryEvidenceID.MatchString(evidence) {
		return errors.New("须提供有效的用户 ID 和快照外记录编号")
	}
	db, err := openMaintenanceDB(ctx, database, "rw")
	if err != nil {
		return err
	}
	defer db.Close()
	var approved int64
	err = db.QueryRowContext(ctx, `UPDATE encryption_recovery_accounts SET evidence=coalesce(evidence,?),
		approved_at=coalesce(approved_at,unixepoch()) WHERE user_id=? AND EXISTS (
		  SELECT 1 FROM users WHERE id=? AND status='active' AND password IS NOT NULL
		    AND NOT EXISTS(SELECT 1 FROM external_accounts WHERE user_id=users.id)
		) RETURNING user_id`, evidence, userID, userID).Scan(&approved)
	if errors.Is(err, sql.ErrNoRows) {
		return errors.New("账号未处于可放行的恢复状态")
	}
	return err
}

// AllowRestoredEncryptionBackup 仅批准指定快照版本的读取，调用前须核对版本状态及所有者选择。
func AllowRestoredEncryptionBackup(ctx context.Context, database string, userID int64, version, evidence string) error {
	if userID < 1 || !encryptionOpaqueID.MatchString(version) || !recoveryEvidenceID.MatchString(evidence) {
		return errors.New("须提供有效的用户 ID、备份版本和快照外记录编号")
	}
	db, err := openMaintenanceDB(ctx, database, "rw")
	if err != nil {
		return err
	}
	defer db.Close()
	var approved string
	err = db.QueryRowContext(ctx, `UPDATE encryption_backups SET state='read_only',
		recovery_evidence=coalesce(recovery_evidence,?),approved_at=coalesce(approved_at,unixepoch())
		WHERE user_id=? AND id=? AND state IN ('isolated','read_only') AND EXISTS (
		  SELECT 1 FROM encryption_recovery_accounts a JOIN users u ON u.id=a.user_id
		  WHERE a.user_id=? AND a.approved_at IS NOT NULL AND u.status='active'
		) RETURNING id`, evidence, userID, version, userID).Scan(&approved)
	if errors.Is(err, sql.ErrNoRows) {
		return errEncryptionBackup
	}
	return err
}
