package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
)

type encryptedRoom struct {
	ID   string `json:"id"`
	Peer string `json:"peerUsername"`
	Kind string `json:"kind"`
}

func encryptionRoomMember(ctx context.Context, tx *sql.Tx, userID int64, room string, d encryptionDevice) (int64, error) {
	if d.State != "active" {
		return 0, errEncryptionDevice
	}
	var peer int64
	err := tx.QueryRowContext(ctx, `SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END FROM encryption_rooms
		WHERE id=? AND ? IN (user_a,user_b)`, userID, room, userID).Scan(&peer)
	if errors.Is(err, sql.ErrNoRows) {
		err = errMissing
	}
	return peer, err
}

func (s *Server) createEncryptedRoom(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Username string `json:"username"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	result := encryptedRoom{Kind: "encrypted-direct", Peer: normalizeUser(input.Username)}
	if !usernamePattern.MatchString(result.Peer) || result.Peer == u.Username {
		fail(w, http.StatusBadRequest, "请输入另一个本地账号的用户名")
		return
	}
	ctx := r.Context()
	var peer int64
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State != "active" {
			return errEncryptionDevice
		}
		err := tx.QueryRowContext(ctx, `SELECT u.id FROM users u JOIN encryption_accounts a ON a.user_id=u.id
			WHERE u.username=? AND u.status='active'`, result.Peer).Scan(&peer)
		if errors.Is(err, sql.ErrNoRows) {
			return errMissing
		}
		if err != nil {
			return err
		}
		a, b := min(u.ID, peer), max(u.ID, peer)
		if _, err := tx.ExecContext(ctx, `INSERT INTO encryption_rooms(id,user_a,user_b)
			SELECT '!'||lower(hex(randomblob(16)))||':'||namespace||'.invalid',?,? FROM encryption_instance
			WHERE singleton=1 ON CONFLICT(user_a,user_b) DO NOTHING`, a, b); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT id FROM encryption_rooms WHERE user_a=? AND user_b=?`, a, b).Scan(&result.ID)
	})
	if err != nil {
		encryptionError(w, "create-encrypted-room", err)
		return
	}
	s.events.notify(u.ID, peer)
	reply(w, http.StatusOK, result)
}

func (s *Server) listEncryptedRooms(w http.ResponseWriter, r *http.Request, u user) {
	result := []encryptedRoom{}
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State != "active" {
			return errEncryptionDevice
		}
		rows, err := tx.QueryContext(r.Context(), `SELECT r.id,u.username FROM encryption_rooms r
			JOIN users u ON u.id=CASE WHEN r.user_a=? THEN r.user_b ELSE r.user_a END
			WHERE ? IN (r.user_a,r.user_b) ORDER BY r.id`, u.ID, u.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			item := encryptedRoom{Kind: "encrypted-direct"}
			if err := rows.Scan(&item.ID, &item.Peer); err != nil {
				return err
			}
			result = append(result, item)
		}
		return rows.Err()
	})
	if err != nil {
		encryptionError(w, "list-encrypted-rooms", err)
		return
	}
	reply(w, http.StatusOK, result)
}

func encryptionVerificationDevices(ctx context.Context, tx *sql.Tx, peer int64, epoch string) ([]encryptionPeerDevice, error) {
	rows, err := tx.QueryContext(ctx, `SELECT a.matrix_id,d.id,a.version,d.device_keys FROM encryption_devices d
		JOIN encryption_accounts a ON a.user_id=d.user_id JOIN users u ON u.id=d.user_id
		WHERE d.user_id=? AND d.epoch=? AND d.state='active' AND d.expires>unixepoch() AND u.status='active' ORDER BY d.id`, peer, epoch)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return readEncryptionPeerDevices(rows)
}

func readEncryptionPeerDevices(rows *sql.Rows) ([]encryptionPeerDevice, error) {
	result := []encryptionPeerDevice{}
	for rows.Next() {
		var item encryptionPeerDevice
		var keys string
		if err := rows.Scan(&item.UserID, &item.DeviceID, &item.Version, &keys); err != nil {
			return nil, err
		}
		item.Keys = json.RawMessage(keys)
		result = append(result, item)
	}
	return result, rows.Err()
}

func (s *Server) encryptionVerificationDirectory(w http.ResponseWriter, r *http.Request, u user) {
	var peers []encryptionPeerDevice
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		ctx := r.Context()
		peer, err := encryptionRoomMember(ctx, tx, u.ID, r.PathValue("room"), d)
		if err != nil {
			return err
		}
		peers, err = encryptionVerificationDevices(ctx, tx, peer, d.Epoch)
		return err
	})
	if err != nil {
		encryptionError(w, "encryption-verification-directory", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"peers": peers})
}
