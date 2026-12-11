package chat

import (
	"context"
	"crypto/ed25519"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
)

const (
	matrixBackupAlgorithm    = "m.megolm_backup.v1.curve25519-aes-sha2"
	encryptionBackupLimit    = 8
	encryptionBackupKeyLimit = 4096
	encryptionBackupPageSize = 50
)

type matrixBackupAuth struct {
	PublicKey  string           `json:"public_key"`
	Signatures matrixSignatures `json:"signatures"`
}

type encryptionBackupVersion struct {
	Version   string          `json:"version"`
	Epoch     string          `json:"epoch"`
	UserID    string          `json:"userId"`
	Algorithm string          `json:"algorithm"`
	AuthData  json.RawMessage `json:"auth_data"`
	Writable  bool            `json:"writable"`
}

type matrixBackupEnvelope struct {
	Ciphertext string `json:"ciphertext"`
	Ephemeral  string `json:"ephemeral"`
	MAC        string `json:"mac"`
}

type matrixBackupSession struct {
	FirstIndex uint32               `json:"first_message_index"`
	Forwarded  uint32               `json:"forwarded_count"`
	Verified   bool                 `json:"is_verified"`
	Data       matrixBackupEnvelope `json:"session_data"`
}

func (s *Server) createEncryptionBackup(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Epoch     string           `json:"epoch"`
		Algorithm string           `json:"algorithm"`
		AuthData  matrixBackupAuth `json:"auth_data"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	ctx, auth := r.Context(), input.AuthData
	var version string
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State != "active" {
			return errEncryptionDevice
		}
		if input.Epoch != d.Epoch {
			return errEncryptionEpoch
		}
		var keys matrixDeviceKeys
		if err := json.Unmarshal([]byte(d.keys.String), &keys); err != nil {
			return err
		}
		signingID := "ed25519:" + d.ID
		signer, ok := matrixBytes(keys.Keys[signingID], ed25519.PublicKeySize)
		_, publicKeyOK := matrixBytes(auth.PublicKey, 32)
		if input.Algorithm != matrixBackupAlgorithm || !publicKeyOK || !ok || len(auth.Signatures) != 1 ||
			len(auth.Signatures[d.MatrixID]) != 1 || !verifyMatrixSignature(signer,
			map[string]string{"public_key": auth.PublicKey}, auth.Signatures[d.MatrixID][signingID]) {
			return errEncryptionKey
		}
		encoded, err := json.Marshal(auth)
		if err != nil {
			return err
		}
		var state string
		var currentAuth sql.NullString
		err = tx.QueryRowContext(ctx, `SELECT id,state,auth_data FROM encryption_backups WHERE user_id=? AND public_key=?`,
			u.ID, auth.PublicKey).Scan(&version, &state, &currentAuth)
		if err == nil {
			if state != "active" || currentAuth.String != string(encoded) {
				return errEncryptionBackupEdit
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM encryption_backups WHERE user_id=? AND state<>'deleted'`, u.ID).Scan(&count); err != nil {
			return err
		}
		if count >= encryptionBackupLimit {
			return errEncryptionCapacity
		}
		if _, err := tx.ExecContext(ctx, `UPDATE encryption_backups SET state='paused' WHERE user_id=? AND state='active'`, u.ID); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `INSERT INTO encryption_backups(id,user_id,epoch,public_key,auth_data,state)
			VALUES(lower(hex(randomblob(16))),?,?,?,?,'active') RETURNING id`,
			u.ID, d.Epoch, auth.PublicKey, string(encoded)).Scan(&version)
	})
	if err != nil {
		encryptionError(w, "create-encryption-backup", err)
		return
	}
	reply(w, http.StatusCreated, map[string]string{"version": version})
}

func (s *Server) listEncryptionBackups(w http.ResponseWriter, r *http.Request, u user) {
	ctx := r.Context()
	result := []encryptionBackupVersion{}
	err := s.userTransaction(r, u.ID, func(tx *sql.Tx) error {
		if err := requireEncryptionRecoveryAccess(ctx, tx, u.ID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT b.id,b.epoch,a.matrix_id,b.auth_data,b.state='active'
			FROM encryption_backups b JOIN encryption_accounts a ON a.user_id=b.user_id
			WHERE b.user_id=? AND b.state IN ('active','paused','read_only') ORDER BY b.state<>'active',b.id`, u.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item := encryptionBackupVersion{Algorithm: matrixBackupAlgorithm}
			var auth string
			if err := rows.Scan(&item.Version, &item.Epoch, &item.UserID, &auth, &item.Writable); err != nil {
				return err
			}
			item.AuthData = json.RawMessage(auth)
			result = append(result, item)
		}
		return rows.Err()
	})
	if err != nil {
		encryptionError(w, "list-encryption-backups", err)
		return
	}
	reply(w, http.StatusOK, result)
}

func (s *Server) deleteEncryptionBackup(w http.ResponseWriter, r *http.Request, u user) {
	ctx, version := r.Context(), r.PathValue("version")
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State != "active" {
			return errEncryptionDevice
		}
		var id string
		err := tx.QueryRowContext(ctx, `UPDATE encryption_backups
			SET state='deleted',auth_data=NULL,recovery_evidence=NULL,approved_at=NULL
			WHERE id=? AND user_id=? RETURNING id`, version, u.ID).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			return errEncryptionBackup
		}
		if err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM encryption_backup_keys WHERE version=?`, id)
		return err
	})
	if err != nil {
		encryptionError(w, "delete-encryption-backup", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) uploadEncryptionBackup(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Rooms map[string]struct {
			Sessions map[string]matrixBackupSession `json:"sessions"`
		} `json:"rooms"`
	}
	if !readJSONLimit(w, r, &input, 256<<10) {
		return
	}
	ctx, version := r.Context(), r.PathValue("version")
	var count, etag int
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State != "active" {
			return errEncryptionDevice
		}
		if r.URL.Query().Get("epoch") != d.Epoch {
			return errEncryptionEpoch
		}
		err := tx.QueryRowContext(ctx, `SELECT etag FROM encryption_backups
			WHERE id=? AND user_id=? AND epoch=? AND state='active'`, version, u.ID, d.Epoch).Scan(&etag)
		if errors.Is(err, sql.ErrNoRows) {
			return errEncryptionBackupEdit
		}
		if err != nil {
			return err
		}
		total, changed := 0, false
		for room, batch := range input.Rooms {
			if len(batch.Sessions) == 0 || total+len(batch.Sessions) > 100 {
				return errEncryptionKey
			}
			total += len(batch.Sessions)
			if _, err := encryptionRoomMember(ctx, tx, u.ID, room, d); err != nil {
				return err
			}
			for session, key := range batch.Sessions {
				upserted, err := upsertEncryptionBackupSession(ctx, tx, version, room, session, key)
				if err != nil {
					return err
				}
				changed = changed || upserted
			}
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM encryption_backup_keys WHERE version=?`, version).Scan(&count); err != nil {
			return err
		}
		if count > encryptionBackupKeyLimit {
			return errEncryptionCapacity
		}
		if changed {
			return tx.QueryRowContext(ctx, `UPDATE encryption_backups SET etag=etag+1 WHERE id=? RETURNING etag`, version).Scan(&etag)
		}
		return nil
	})
	if err != nil {
		encryptionError(w, "upload-encryption-backup", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"count": count, "etag": strconv.Itoa(etag)})
}

func upsertEncryptionBackupSession(ctx context.Context, tx *sql.Tx, version, room, session string, key matrixBackupSession) (bool, error) {
	_, sessionOK := matrixBytes(session, 32)
	_, ephemeralOK := matrixBytes(key.Data.Ephemeral, 32)
	if !sessionOK || !ephemeralOK || len(key.Data.MAC) > 64 || !validOpaqueCiphertext(key.Data.MAC) ||
		len(key.Data.Ciphertext) > 2048 || !validOpaqueCiphertext(key.Data.Ciphertext) {
		return false, errEncryptionKey
	}
	data, err := json.Marshal(key.Data)
	if err != nil {
		return false, err
	}
	// Prefer verification, then earlier history, then fewer forwarding hops.
	result, err := tx.ExecContext(ctx, `INSERT INTO encryption_backup_keys
		(version,room_id,session_id,first_message_index,forwarded_count,is_verified,session_data)
		SELECT ?,?,?,?,?,?,? WHERE NOT EXISTS (
			SELECT 1 FROM encryption_messages WHERE room_id=? AND session_id=? AND expires_at IS NOT NULL
		)
		ON CONFLICT(version,room_id,session_id) DO UPDATE SET
		  first_message_index=excluded.first_message_index,forwarded_count=excluded.forwarded_count,
		  is_verified=excluded.is_verified,session_data=excluded.session_data
		WHERE (-excluded.is_verified,excluded.first_message_index,excluded.forwarded_count) <
		  (-encryption_backup_keys.is_verified,encryption_backup_keys.first_message_index,encryption_backup_keys.forwarded_count)`,
		version, room, session, key.FirstIndex, key.Forwarded, key.Verified, string(data), room, session)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count != 0, err
}

func (s *Server) encryptionBackupRead(r *http.Request, userID int64, body func(*sql.Tx, string) error) error {
	ctx, version := r.Context(), r.PathValue("version")
	return s.userTransaction(r, userID, func(tx *sql.Tx) error {
		if err := requireEncryptionRecoveryAccess(ctx, tx, userID); err != nil {
			return err
		}
		var allowed bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM encryption_backups
			WHERE id=? AND user_id=? AND state IN ('active','paused','read_only'))`, version, userID).Scan(&allowed); err != nil {
			return err
		}
		if !allowed {
			return errEncryptionBackup
		}
		if room := r.PathValue("room"); room != "" {
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM encryption_rooms r
				JOIN encryption_backup_keys k ON k.room_id=r.id WHERE r.id=? AND ? IN (r.user_a,r.user_b) AND k.version=?)`,
				room, userID, version).Scan(&allowed); err != nil {
				return err
			}
			if !allowed {
				return errMissing
			}
		}
		return body(tx, version)
	})
}

func (s *Server) listEncryptionBackupRooms(w http.ResponseWriter, r *http.Request, u user) {
	ctx, after := r.Context(), r.URL.Query().Get("after")
	rooms := []encryptedRoom{}
	err := s.encryptionBackupRead(r, u.ID, func(tx *sql.Tx, version string) error {
		rows, err := tx.QueryContext(ctx, `SELECT r.id,u.username FROM encryption_rooms r
			JOIN users u ON u.id=CASE WHEN r.user_a=? THEN r.user_b ELSE r.user_a END
			WHERE r.id>? AND ? IN (r.user_a,r.user_b)
			  AND EXISTS(SELECT 1 FROM encryption_backup_keys k WHERE k.version=? AND k.room_id=r.id)
			ORDER BY r.id LIMIT ?`, u.ID, after, u.ID, version, encryptionBackupPageSize+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			room := encryptedRoom{Kind: "encrypted-direct"}
			if err := rows.Scan(&room.ID, &room.Peer); err != nil {
				return err
			}
			rooms = append(rooms, room)
		}
		return rows.Err()
	})
	if err != nil {
		encryptionError(w, "list-encryption-backup-rooms", err)
		return
	}
	next := ""
	if len(rooms) > encryptionBackupPageSize {
		rooms = rooms[:encryptionBackupPageSize]
		next = rooms[len(rooms)-1].ID
	}
	reply(w, http.StatusOK, map[string]any{"rooms": rooms, "next": next})
}

func (s *Server) readEncryptionBackup(w http.ResponseWriter, r *http.Request, u user) {
	ctx, room, after := r.Context(), r.PathValue("room"), r.URL.Query().Get("after")
	sessions := map[string]matrixBackupSession{}
	next := ""
	err := s.encryptionBackupRead(r, u.ID, func(tx *sql.Tx, version string) error {
		if _, ok := matrixBytes(after, 32); after != "" && !ok {
			return errEncryptionKey
		}
		rows, err := tx.QueryContext(ctx, `SELECT k.session_id,k.first_message_index,k.forwarded_count,k.is_verified,k.session_data
			FROM encryption_backup_keys k WHERE k.version=? AND k.room_id=? AND k.session_id>?
			AND NOT EXISTS (SELECT 1 FROM encryption_messages m
				WHERE m.room_id=k.room_id AND m.session_id=k.session_id AND m.expires_at IS NOT NULL)
			ORDER BY k.session_id LIMIT ?`,
			version, room, after, encryptionBackupPageSize+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		var last string
		for rows.Next() {
			if len(sessions) == encryptionBackupPageSize {
				next = last
				break
			}
			var key matrixBackupSession
			var data string
			if err := rows.Scan(&last, &key.FirstIndex, &key.Forwarded, &key.Verified, &data); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(data), &key.Data); err != nil {
				return err
			}
			sessions[last] = key
		}
		return rows.Err()
	})
	if err != nil {
		encryptionError(w, "read-encryption-backup", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"sessions": sessions, "next": next})
}
