package chat

import (
	"context"
	"database/sql"
	"fmt"
)

const migrateV11ToV12 = `
CREATE TABLE encryption_instance (
  singleton INTEGER PRIMARY KEY CHECK (singleton=1),
  namespace TEXT NOT NULL,
  epoch TEXT NOT NULL
);
INSERT INTO encryption_instance VALUES (1, lower(hex(randomblob(16))), lower(hex(randomblob(16))));
CREATE TABLE encryption_accounts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  matrix_id TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version>0)
);
CREATE TABLE encryption_devices (
  id TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES encryption_accounts(user_id),
  epoch TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','active','revoked')),
  token_hash BLOB UNIQUE CHECK (token_hash IS NULL OR length(token_hash)=32),
  enrollment_until INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  device_keys TEXT,
  CHECK ((state='revoked')=(token_hash IS NULL)),
  CHECK (state<>'active' OR device_keys IS NOT NULL)
);
CREATE INDEX encryption_devices_user ON encryption_devices(user_id, state);
CREATE TABLE encryption_one_time_keys (
  device_id TEXT NOT NULL REFERENCES encryption_devices(id),
  key_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0,1)),
  PRIMARY KEY (device_id,key_id),
  UNIQUE (device_id,public_key)
);
CREATE INDEX encryption_available_keys ON encryption_one_time_keys(device_id, key_id) WHERE consumed=0;
CREATE TABLE encryption_rooms (
  id TEXT PRIMARY KEY NOT NULL,
  user_a INTEGER NOT NULL REFERENCES encryption_accounts(user_id),
  user_b INTEGER NOT NULL REFERENCES encryption_accounts(user_id),
  CHECK (user_a<user_b),
  UNIQUE (user_a,user_b)
);
-- A row represents completion of both devices' confirmations. SAS writes these in the next slice.
CREATE TABLE encryption_device_pairs (
  room_id TEXT NOT NULL REFERENCES encryption_rooms(id),
  device_a TEXT NOT NULL REFERENCES encryption_devices(id),
  device_b TEXT NOT NULL REFERENCES encryption_devices(id),
  epoch TEXT NOT NULL,
  PRIMARY KEY (room_id,device_a,device_b),
  CHECK (device_a<>device_b)
);
PRAGMA user_version = 12;
`

func revokeEncryptionDevices(ctx context.Context, tx *sql.Tx, userID int64, deviceID string) error {
	res, err := tx.ExecContext(ctx, `UPDATE encryption_devices SET state='revoked', token_hash=NULL
		WHERE user_id=? AND state<>'revoked' AND (?='' OR id=?)`, userID, deviceID, deviceID)
	if err != nil {
		return fmt.Errorf("撤销加密设备凭据: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil || n == 0 {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM encryption_device_pairs WHERE device_a IN
		(SELECT id FROM encryption_devices WHERE user_id=? AND state='revoked') OR device_b IN
		(SELECT id FROM encryption_devices WHERE user_id=? AND state='revoked')`, userID, userID); err != nil {
		return fmt.Errorf("撤销加密设备配对: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM encryption_one_time_keys WHERE device_id IN
		(SELECT id FROM encryption_devices WHERE user_id=? AND state='revoked')`, userID); err != nil {
		return fmt.Errorf("撤销一次性密钥库存: %w", err)
	}
	return advanceEncryptionDirectory(ctx, tx, userID)
}

func advanceEncryptionDirectory(ctx context.Context, tx *sql.Tx, userID int64) error {
	_, err := tx.ExecContext(ctx, `UPDATE encryption_accounts SET version=version+1 WHERE user_id=?`, userID)
	return err
}

func sanitizeEncryptionCopy(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM encryption_device_pairs;
		DELETE FROM encryption_one_time_keys;
		UPDATE encryption_devices SET state='revoked', token_hash=NULL WHERE state<>'revoked';
		UPDATE encryption_instance SET epoch=lower(hex(randomblob(16))) WHERE singleton=1;
		UPDATE encryption_accounts SET version=version+1`)
	return err
}
