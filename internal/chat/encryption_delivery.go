package chat

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"
)

const encryptionQueueLimit = 1000

type matrixMegolmMessage struct {
	Algorithm  string `json:"algorithm"`
	Ciphertext string `json:"ciphertext"`
	DeviceID   string `json:"device_id,omitempty"`
	SenderKey  string `json:"sender_key,omitempty"`
	SessionID  string `json:"session_id"`
}

type matrixOlmEnvelope struct {
	Algorithm  string `json:"algorithm"`
	SenderKey  string `json:"sender_key"`
	MessageID  string `json:"org.matrix.msgid,omitempty"`
	Ciphertext map[string]struct {
		Body string `json:"body"`
		Type *int   `json:"type"`
	} `json:"ciphertext"`
}

type encryptionEnvelope struct {
	Target  string          `json:"target"`
	Payload json.RawMessage `json:"payload"`
}

type encryptionSendInput struct {
	Epoch         string               `json:"epoch"`
	RequestID     string               `json:"requestId"`
	SenderVersion int64                `json:"senderVersion"`
	PeerVersion   int64                `json:"peerVersion"`
	Ciphertext    json.RawMessage      `json:"ciphertext"`
	Envelopes     []encryptionEnvelope `json:"envelopes"`
}

type encryptionMessage struct {
	ID         string          `json:"id"`
	Sender     string          `json:"sender"`
	Device     string          `json:"deviceId"`
	SentAt     int64           `json:"sentAt"`
	Ciphertext json.RawMessage `json:"ciphertext"`
}

func readMatrixPacket(data json.RawMessage, dest any) bool {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	return dec.Decode(dest) == nil && dec.Decode(new(any)) == io.EOF
}

func validOpaqueCiphertext(data string) bool {
	decoded, err := base64.RawStdEncoding.Strict().DecodeString(data)
	return err == nil && len(decoded) > 0 && base64.RawStdEncoding.EncodeToString(decoded) == data
}

func validateEncryptionSend(input encryptionSendInput) (matrixMegolmMessage, bool) {
	var content matrixMegolmMessage
	if input.Epoch == "" || input.SenderVersion < 1 || input.PeerVersion < 1 ||
		len(input.RequestID) < 16 || !validLabel(input.RequestID, 64) || len(input.Envelopes) > 1 ||
		!readMatrixPacket(input.Ciphertext, &content) || content.Algorithm != "m.megolm.v1.aes-sha2" ||
		!validOpaqueCiphertext(content.Ciphertext) {
		return content, false
	}
	if _, ok := matrixBytes(content.SessionID, 32); !ok {
		return content, false
	}
	for _, envelope := range input.Envelopes {
		var packet matrixOlmEnvelope
		if !readMatrixPacket(envelope.Payload, &packet) || packet.Algorithm != "m.olm.v1.curve25519-aes-sha2" ||
			len(packet.Ciphertext) != 1 || envelope.Target == "" || packet.MessageID != "" && !validLabel(packet.MessageID, 128) {
			return content, false
		}
		for targetKey, cipher := range packet.Ciphertext {
			if _, ok := matrixBytes(targetKey, 32); !ok || !validOpaqueCiphertext(cipher.Body) ||
				cipher.Type == nil || (*cipher.Type != 0 && *cipher.Type != 1) {
				return content, false
			}
		}
	}
	return content, true
}

func (s *Server) sendEncryptedMessage(w http.ResponseWriter, r *http.Request, u user) {
	var input encryptionSendInput
	if !readJSON(w, r, &input) {
		return
	}
	content, valid := validateEncryptionSend(input)
	if !valid {
		encryptionError(w, "send-encrypted-message", errEncryptionKey)
		return
	}
	encoded, err := json.Marshal(input)
	if err != nil {
		encryptionError(w, "send-encrypted-message", err)
		return
	}
	fingerprint := sha256.Sum256(encoded)
	ctx, room := r.Context(), r.PathValue("room")
	var peerID int64
	result := struct {
		ID     string `json:"id"`
		SentAt int64  `json:"sentAt"`
	}{}
	created := false
	err = s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		var err error
		peerID, err = encryptionRoomMember(ctx, tx, u.ID, room, d)
		if err != nil {
			return err
		}
		if input.Epoch != d.Epoch {
			return errEncryptionEpoch
		}
		var existing []byte
		err = tx.QueryRowContext(ctx, `SELECT id,sent_at,fingerprint FROM encryption_messages
			WHERE room_id=? AND epoch=? AND sender=? AND request_id=?`, room, d.Epoch, d.ID, input.RequestID).
			Scan(&result.ID, &result.SentAt, &existing)
		switch {
		case err == nil && bytes.Equal(existing, fingerprint[:]):
			return nil
		case err == nil:
			return errRequestConflict
		case !errors.Is(err, sql.ErrNoRows):
			return err
		}
		peers, err := encryptionRoomPeers(ctx, tx, u.ID, room, d)
		if err != nil {
			return err
		}
		if len(peers) != 1 {
			return errEncryptionPair
		}
		peer := peers[0]
		if input.SenderVersion != d.Version || input.PeerVersion != peer.Version {
			return errEncryptionVersion
		}
		var keys, peerKeys matrixDeviceKeys
		if err := json.Unmarshal([]byte(d.keys.String), &keys); err != nil {
			return err
		}
		if err := json.Unmarshal(peer.Keys, &peerKeys); err != nil {
			return err
		}
		if content.DeviceID != "" && content.DeviceID != d.ID ||
			content.SenderKey != "" && content.SenderKey != keys.Keys["curve25519:"+d.ID] {
			return errEncryptionKey
		}
		for _, envelope := range input.Envelopes {
			if envelope.Target != peer.DeviceID {
				return errEncryptionPair
			}
			var packet matrixOlmEnvelope
			if err := json.Unmarshal(envelope.Payload, &packet); err != nil {
				return err
			}
			if packet.SenderKey != keys.Keys["curve25519:"+d.ID] || packet.Ciphertext[peerKeys.Keys["curve25519:"+peer.DeviceID]].Type == nil {
				return errEncryptionKey
			}
			var count int
			if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM encryption_envelopes WHERE room_id=? AND target=?`, room, peer.DeviceID).Scan(&count); err != nil {
				return err
			}
			if count >= encryptionQueueLimit {
				return errEncryptionCapacity
			}
		}
		var previousSenderVersion, previousPeerVersion int64
		err = tx.QueryRowContext(ctx, `SELECT sender_version,peer_version FROM encryption_messages
			WHERE room_id=? AND epoch=? AND sender=? AND session_id=? LIMIT 1`, room, d.Epoch, d.ID, content.SessionID).
			Scan(&previousSenderVersion, &previousPeerVersion)
		switch {
		case errors.Is(err, sql.ErrNoRows) && len(input.Envelopes) != 1:
			return errEncryptionSession
		case err == nil && (previousSenderVersion != d.Version || previousPeerVersion != peer.Version):
			return errEncryptionSession
		case err != nil && !errors.Is(err, sql.ErrNoRows):
			return err
		}
		result.SentAt = time.Now().UnixMilli()
		if err := tx.QueryRowContext(ctx, `INSERT INTO encryption_messages(id,room_id,epoch,sender,request_id,fingerprint,
			sender_version,peer_version,session_id,sent_at,ciphertext)
			VALUES ('$'||lower(hex(randomblob(16))),?,?,?,?,?,?,?,?,?,?) RETURNING id`, room, d.Epoch, d.ID, input.RequestID,
			fingerprint[:], d.Version, peer.Version, content.SessionID, result.SentAt, string(input.Ciphertext)).Scan(&result.ID); err != nil {
			return err
		}
		for _, envelope := range input.Envelopes {
			if _, err := tx.ExecContext(ctx, `INSERT INTO encryption_envelopes(message_id,room_id,target,content) VALUES (?,?,?,?)`,
				result.ID, room, peer.DeviceID, string(envelope.Payload)); err != nil {
				return err
			}
		}
		created = true
		return nil
	})
	if err != nil {
		encryptionError(w, "send-encrypted-message", err)
		return
	}
	if created {
		s.events.notify(u.ID, peerID)
		reply(w, http.StatusCreated, result)
		return
	}
	reply(w, http.StatusOK, result)
}

func requireEncryptionRoomPair(r *http.Request, tx *sql.Tx, userID int64, d encryptionDevice) error {
	peers, err := encryptionRoomPeers(r.Context(), tx, userID, r.PathValue("room"), d)
	if err != nil {
		return err
	}
	if len(peers) != 1 {
		return errEncryptionPair
	}
	return nil
}

type encryptionHistoryPage struct {
	Messages []encryptionMessage `json:"messages"`
	More     bool                `json:"more"`
}

func (s *Server) getEncryptedMessage(w http.ResponseWriter, r *http.Request, u user) {
	var result encryptionMessage
	var ciphertext string
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if err := requireEncryptionRoomPair(r, tx, u.ID, d); err != nil {
			return err
		}
		if r.URL.Query().Get("epoch") != d.Epoch {
			return errEncryptionEpoch
		}
		err := tx.QueryRowContext(r.Context(), `SELECT m.id,a.matrix_id,m.sender,m.sent_at,m.ciphertext FROM encryption_messages m
			JOIN encryption_devices sender ON sender.id=m.sender JOIN encryption_accounts a ON a.user_id=sender.user_id
			WHERE m.id=? AND m.room_id=? AND m.epoch=?`, r.PathValue("message"), r.PathValue("room"), d.Epoch).
			Scan(&result.ID, &result.Sender, &result.Device, &result.SentAt, &ciphertext)
		if errors.Is(err, sql.ErrNoRows) {
			return errMissing
		}
		return err
	})
	if err != nil {
		encryptionError(w, "get-encrypted-message", err)
		return
	}
	result.Ciphertext = json.RawMessage(ciphertext)
	reply(w, http.StatusOK, result)
}

func (s *Server) listEncryptedMessages(w http.ResponseWriter, r *http.Request, u user) {
	var page encryptionHistoryPage
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if err := requireEncryptionRoomPair(r, tx, u.ID, d); err != nil {
			return err
		}
		if r.URL.Query().Get("epoch") != d.Epoch {
			return errEncryptionEpoch
		}
		var err error
		page, err = readEncryptionHistory(r, tx, d.Epoch, "")
		return err
	})
	if err != nil {
		encryptionError(w, "list-encrypted-messages", err)
		return
	}
	reply(w, http.StatusOK, page)
}

func (s *Server) listRecoveryMessages(w http.ResponseWriter, r *http.Request, u user) {
	var page encryptionHistoryPage
	err := s.encryptionBackupRead(r, u.ID, func(tx *sql.Tx, version string) error {
		var err error
		page, err = readEncryptionHistory(r, tx, "", version)
		return err
	})
	if err != nil {
		encryptionError(w, "list-encryption-recovery-messages", err)
		return
	}
	reply(w, http.StatusOK, page)
}

func readEncryptionHistory(r *http.Request, tx *sql.Tx, epoch, backupVersion string) (encryptionHistoryPage, error) {
	const limit = 50
	ctx, room := r.Context(), r.PathValue("room")
	page := encryptionHistoryPage{Messages: []encryptionMessage{}}
	filter := "m.room_id=? AND m.epoch=?"
	scope := epoch
	if backupVersion != "" {
		filter = `m.room_id=? AND EXISTS (SELECT 1 FROM encryption_backup_keys k
			WHERE k.version=? AND k.room_id=m.room_id AND k.session_id=m.session_id)`
		scope = backupVersion
	}
	var sequence int64
	if after := r.URL.Query().Get("after"); after != "" {
		err := tx.QueryRowContext(ctx, "SELECT sequence FROM encryption_messages m WHERE "+filter+" AND m.id=?",
			room, scope, after).Scan(&sequence)
		if errors.Is(err, sql.ErrNoRows) {
			return page, errEncryptionKey
		}
		if err != nil {
			return page, err
		}
	}
	rows, err := tx.QueryContext(ctx, `SELECT m.id,a.matrix_id,m.sender,m.sent_at,m.ciphertext FROM encryption_messages m
		JOIN encryption_devices sender ON sender.id=m.sender JOIN encryption_accounts a ON a.user_id=sender.user_id
		WHERE `+filter+" AND m.sequence>? ORDER BY m.sequence LIMIT ?", room, scope, sequence, limit+1)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(page.Messages) == limit {
			page.More = true
			break
		}
		var item encryptionMessage
		var ciphertext string
		if err := rows.Scan(&item.ID, &item.Sender, &item.Device, &item.SentAt, &ciphertext); err != nil {
			return page, err
		}
		item.Ciphertext = json.RawMessage(ciphertext)
		page.Messages = append(page.Messages, item)
	}
	return page, rows.Err()
}

func (s *Server) listEncryptionEnvelopes(w http.ResponseWriter, r *http.Request, u user) {
	ctx, room := r.Context(), r.PathValue("room")
	type entry struct {
		encryptionVerificationEvent
		MessageID string `json:"messageId"`
	}
	events := []entry{}
	var token string
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if err := requireEncryptionRoomPair(r, tx, u.ID, d); err != nil {
			return err
		}
		if r.URL.Query().Get("epoch") != d.Epoch {
			return errEncryptionEpoch
		}
		var through int64
		err := tx.QueryRowContext(ctx, `SELECT batch_token,batch_through FROM encryption_envelope_progress WHERE room_id=? AND device_id=?`,
			room, d.ID).Scan(&token, &through)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT e.sequence,e.message_id,a.matrix_id,e.content FROM encryption_envelopes e
			JOIN encryption_messages m ON m.id=e.message_id JOIN encryption_devices sender ON sender.id=m.sender
			JOIN encryption_accounts a ON a.user_id=sender.user_id
			WHERE e.room_id=? AND e.target=? AND m.epoch=? AND (?=0 OR e.sequence<=?) ORDER BY e.sequence LIMIT 50`,
			room, d.ID, d.Epoch, through, through)
		if err != nil {
			return err
		}
		defer rows.Close()
		var last int64
		for rows.Next() {
			item := entry{encryptionVerificationEvent: encryptionVerificationEvent{Type: "m.room.encrypted"}}
			var raw string
			if err := rows.Scan(&last, &item.MessageID, &item.Sender, &raw); err != nil {
				return err
			}
			item.Content = json.RawMessage(raw)
			events = append(events, item)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if token != "" || len(events) == 0 {
			return nil
		}
		token = randomText(24)
		_, err = tx.ExecContext(ctx, `INSERT INTO encryption_envelope_progress(room_id,device_id,batch_token,batch_through)
			VALUES (?,?,?,?) ON CONFLICT(room_id,device_id) DO UPDATE SET batch_token=excluded.batch_token,batch_through=excluded.batch_through`,
			room, d.ID, token, last)
		return err
	})
	if err != nil {
		encryptionError(w, "list-encryption-envelopes", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"events": events, "batchToken": token})
}

func (s *Server) acknowledgeEncryptionEnvelopes(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Epoch string `json:"epoch"`
		Token string `json:"batchToken"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	if input.Token == "" {
		encryptionError(w, "ack-encryption-envelopes", errEncryptionKey)
		return
	}
	ctx, room := r.Context(), r.PathValue("room")
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if err := requireEncryptionRoomPair(r, tx, u.ID, d); err != nil {
			return err
		}
		if input.Epoch != d.Epoch {
			return errEncryptionEpoch
		}
		var last, current string
		var through int64
		err := tx.QueryRowContext(ctx, `SELECT last_ack,batch_token,batch_through FROM encryption_envelope_progress WHERE room_id=? AND device_id=?`,
			room, d.ID).Scan(&last, &current, &through)
		if errors.Is(err, sql.ErrNoRows) {
			return errRequestConflict
		}
		if err != nil || input.Token == last {
			return err
		}
		if input.Token != current {
			return errRequestConflict
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM encryption_envelopes WHERE room_id=? AND target=? AND sequence<=?`, room, d.ID, through); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE encryption_envelope_progress SET last_ack=?,batch_token='',batch_through=0 WHERE room_id=? AND device_id=?`,
			input.Token, room, d.ID)
		return err
	})
	if err != nil {
		encryptionError(w, "ack-encryption-envelopes", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
