package chat

import (
	"context"
	"crypto/ed25519"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
)

const (
	matrixOneTimeAlgorithm = "signed_curve25519"
	maxOneTimeKeys         = 100
)

var matrixOneTimeKeyID = regexp.MustCompile(`^signed_curve25519:[A-Za-z0-9_+/-]{1,64}$`)

// These supported Matrix objects contain only validated ASCII strings. Field order
// and the ordering of map keys from encoding/json implement their canonical form.
type matrixDeviceIdentity struct {
	Algorithms []string          `json:"algorithms"`
	DeviceID   string            `json:"device_id"`
	Keys       map[string]string `json:"keys"`
	UserID     string            `json:"user_id"`
}

type matrixSignatures map[string]map[string]string

type matrixDeviceKeys struct {
	matrixDeviceIdentity
	Signatures matrixSignatures `json:"signatures"`
}

type matrixOneTimeKey struct {
	Key        string           `json:"key"`
	Signatures matrixSignatures `json:"signatures"`
}

type matrixKeyUpload struct {
	DeviceKeys  *matrixDeviceKeys           `json:"device_keys"`
	OneTimeKeys map[string]matrixOneTimeKey `json:"one_time_keys"`
	Fallback    map[string]json.RawMessage  `json:"fallback_keys"`
}

func matrixBytes(value string, size int) ([]byte, bool) {
	decoded, err := base64.RawStdEncoding.Strict().DecodeString(value)
	return decoded, err == nil && len(decoded) == size && base64.RawStdEncoding.EncodeToString(decoded) == value
}

func verifyMatrixSignature(public ed25519.PublicKey, claim any, signature string) bool {
	encoded, err := json.Marshal(claim)
	sig, ok := matrixBytes(signature, ed25519.SignatureSize)
	return err == nil && ok && ed25519.Verify(public, encoded, sig)
}

func (k *matrixDeviceKeys) validate(d encryptionDevice) (ed25519.PublicKey, error) {
	signingID := "ed25519:" + d.ID
	public, signatureOK := matrixBytes(k.Keys[signingID], ed25519.PublicKeySize)
	_, identityOK := matrixBytes(k.Keys["curve25519:"+d.ID], 32)
	const olm, megolm = "m.olm.v1.curve25519-aes-sha2", "m.megolm.v1.aes-sha2"
	if k.UserID != d.MatrixID || k.DeviceID != d.ID || len(k.Keys) != 2 || !signatureOK || !identityOK ||
		len(k.Algorithms) != 2 || !slices.Contains(k.Algorithms, olm) || !slices.Contains(k.Algorithms, megolm) ||
		!verifyMatrixSignature(public, k.matrixDeviceIdentity, k.Signatures[d.MatrixID][signingID]) {
		return nil, errEncryptionKey
	}
	return public, nil
}

func (s *Server) uploadEncryptionKeys(w http.ResponseWriter, r *http.Request, u user) {
	var input matrixKeyUpload
	if !readJSON(w, r, &input) {
		return
	}
	if len(input.Fallback) != 0 || len(input.OneTimeKeys) > maxOneTimeKeys {
		encryptionError(w, "upload-encryption-keys", errEncryptionKey)
		return
	}
	ctx := r.Context()
	var remaining int
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		public, err := storeMatrixDeviceKeys(ctx, tx, u.ID, d, input.DeviceKeys)
		if err != nil {
			return err
		}
		for id, key := range input.OneTimeKeys {
			if err := storeOneTimeKey(ctx, tx, d, public, id, key); err != nil {
				return err
			}
		}
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM encryption_one_time_keys
			WHERE device_id=? AND consumed=0`, d.ID).Scan(&remaining); err != nil {
			return err
		}
		if remaining > maxOneTimeKeys {
			return errEncryptionCapacity
		}
		return nil
	})
	if err != nil {
		encryptionError(w, "upload-encryption-keys", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"one_time_key_counts": map[string]int{matrixOneTimeAlgorithm: remaining}})
}

func storeMatrixDeviceKeys(ctx context.Context, tx *sql.Tx, userID int64, d encryptionDevice, keys *matrixDeviceKeys) (ed25519.PublicKey, error) {
	if keys == nil {
		if !d.keys.Valid {
			return nil, errEncryptionKey
		}
		var existing matrixDeviceKeys
		if err := json.Unmarshal([]byte(d.keys.String), &existing); err != nil {
			return nil, err
		}
		return existing.validate(d)
	}
	public, err := keys.validate(d)
	if err != nil {
		return nil, err
	}
	signingID := "ed25519:" + d.ID
	keys.Signatures = matrixSignatures{d.MatrixID: {signingID: keys.Signatures[d.MatrixID][signingID]}}
	payload, err := json.Marshal(keys)
	if err != nil {
		return nil, err
	}
	if d.keys.Valid {
		if d.keys.String != string(payload) {
			return nil, errEncryptionKeyReuse
		}
		return public, nil
	}
	if _, err := tx.ExecContext(ctx, "UPDATE encryption_devices SET device_keys=? WHERE id=?", string(payload), d.ID); err != nil {
		return nil, err
	}
	return public, advanceEncryptionDirectory(ctx, tx, userID)
}

func storeOneTimeKey(ctx context.Context, tx *sql.Tx, d encryptionDevice, public ed25519.PublicKey, id string, key matrixOneTimeKey) error {
	signingID := "ed25519:" + d.ID
	_, ok := matrixBytes(key.Key, 32)
	if !ok || !matrixOneTimeKeyID.MatchString(id) ||
		!verifyMatrixSignature(public, map[string]string{"key": key.Key}, key.Signatures[d.MatrixID][signingID]) {
		return errEncryptionKey
	}
	key.Signatures = matrixSignatures{d.MatrixID: {signingID: key.Signatures[d.MatrixID][signingID]}}
	payload, err := json.Marshal(key)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO encryption_one_time_keys(device_id,key_id,public_key,payload)
		VALUES (?,?,?,?) ON CONFLICT(device_id,key_id) DO NOTHING`, d.ID, id, key.Key, string(payload))
	if recordConflict(err) {
		return errEncryptionKeyReuse
	}
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 1 {
		return err
	}
	var existing string
	if err := tx.QueryRowContext(ctx, `SELECT public_key FROM encryption_one_time_keys WHERE device_id=? AND key_id=?`,
		d.ID, id).Scan(&existing); err != nil {
		return err
	}
	if existing != key.Key {
		return errEncryptionKeyReuse
	}
	return nil
}

type encryptionPeerDevice struct {
	UserID   string          `json:"userId"`
	DeviceID string          `json:"deviceId"`
	Version  int64           `json:"version"`
	Keys     json.RawMessage `json:"deviceKeys"`
}

func encryptionRoomPeers(ctx context.Context, tx *sql.Tx, userID int64, room string, d encryptionDevice) ([]encryptionPeerDevice, error) {
	if d.State != "active" {
		return nil, errEncryptionDevice
	}
	var peer int64
	err := tx.QueryRowContext(ctx, `SELECT CASE WHEN user_a=? THEN user_b ELSE user_a END FROM encryption_rooms
		WHERE id=? AND ? IN (user_a,user_b)`, userID, room, userID).Scan(&peer)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errMissing
	}
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT DISTINCT a.matrix_id, target.id, a.version, target.device_keys
		FROM encryption_device_pairs p JOIN encryption_devices target
		ON target.id=CASE WHEN p.device_a=? THEN p.device_b ELSE p.device_a END
		JOIN encryption_accounts a ON a.user_id=target.user_id JOIN users u ON u.id=target.user_id
		WHERE p.room_id=? AND p.epoch=? AND ? IN (p.device_a,p.device_b)
		AND target.user_id=? AND target.epoch=p.epoch AND target.state='active'
		AND target.expires>unixepoch() AND u.status='active' ORDER BY target.id`, d.ID, room, d.Epoch, d.ID, peer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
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

func (s *Server) encryptionRoomDevices(w http.ResponseWriter, r *http.Request, u user) {
	var current encryptionDevice
	var peers []encryptionPeerDevice
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		current = d
		var err error
		peers, err = encryptionRoomPeers(r.Context(), tx, u.ID, r.PathValue("room"), d)
		return err
	})
	if err != nil {
		encryptionError(w, "encryption-room-devices", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"device": current, "peers": peers})
}

func (s *Server) claimEncryptionKeys(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Epoch         string                       `json:"epoch"`
		SenderVersion int64                        `json:"senderVersion"`
		PeerVersion   int64                        `json:"peerVersion"`
		OneTime       map[string]map[string]string `json:"one_time_keys"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	if input.Epoch == "" || input.SenderVersion < 1 || input.PeerVersion < 1 || len(input.OneTime) != 1 {
		encryptionError(w, "claim-encryption-key", errEncryptionKey)
		return
	}
	var targetUser, targetID string
	for userID, devices := range input.OneTime {
		if len(devices) != 1 {
			encryptionError(w, "claim-encryption-key", errEncryptionKey)
			return
		}
		for deviceID, algorithm := range devices {
			if algorithm != matrixOneTimeAlgorithm {
				encryptionError(w, "claim-encryption-key", errEncryptionKey)
				return
			}
			targetUser, targetID = userID, deviceID
		}
	}
	ctx := r.Context()
	var keyID, payload string
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		peers, err := encryptionRoomPeers(ctx, tx, u.ID, r.PathValue("room"), d)
		if err != nil {
			return err
		}
		index := slices.IndexFunc(peers, func(p encryptionPeerDevice) bool { return p.UserID == targetUser && p.DeviceID == targetID })
		if index < 0 {
			return errEncryptionPair
		}
		if input.Epoch != d.Epoch {
			return errEncryptionEpoch
		}
		if input.SenderVersion != d.Version || input.PeerVersion != peers[index].Version {
			return errEncryptionVersion
		}
		err = tx.QueryRowContext(ctx, `UPDATE encryption_one_time_keys SET consumed=1 WHERE rowid=(
			SELECT rowid FROM encryption_one_time_keys WHERE device_id=? AND consumed=0 ORDER BY rowid LIMIT 1
		) RETURNING key_id,payload`, targetID).Scan(&keyID, &payload)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return err
	})
	if err != nil {
		encryptionError(w, "claim-encryption-key", err)
		return
	}
	result := map[string]map[string]map[string]json.RawMessage{}
	if keyID != "" {
		result[targetUser] = map[string]map[string]json.RawMessage{targetID: {keyID: json.RawMessage(payload)}}
	}
	reply(w, http.StatusOK, map[string]any{"one_time_keys": result, "failures": map[string]any{}})
}
