package chat

import (
	"context"
	"database/sql"
	"time"
)

const encryptionMessageLifetime = 24 * time.Hour

const migrateV14ToV15 = `
ALTER TABLE encryption_messages ADD COLUMN expires_at INTEGER CHECK (expires_at>sent_at);
CREATE INDEX encryption_message_room_session ON encryption_messages(room_id,session_id);
CREATE INDEX encryption_backup_room_session ON encryption_backup_keys(room_id,session_id);
CREATE INDEX encryption_message_expiry ON encryption_messages(expires_at,sequence)
  WHERE expires_at IS NOT NULL AND ciphertext<>'';
PRAGMA user_version = 15;
`

func pruneExpiredEncryptionMessages(ctx context.Context, db *sql.DB, now int64) error {
	const batchSize = 256
	const due = `(SELECT id FROM encryption_messages
		WHERE expires_at<=? AND ciphertext<>'' ORDER BY expires_at,sequence LIMIT ?)`
	for {
		var cleared int64
		err := transaction(ctx, db, func(tx *sql.Tx) error {
			if _, err := tx.ExecContext(ctx, "DELETE FROM encryption_envelopes WHERE message_id IN "+due, now, batchSize); err != nil {
				return err
			}
			result, err := tx.ExecContext(ctx, "UPDATE encryption_messages SET ciphertext='' WHERE id IN "+due, now, batchSize)
			if err != nil {
				return err
			}
			cleared, err = result.RowsAffected()
			return err
		})
		if err != nil || cleared < batchSize {
			return err
		}
	}
}
