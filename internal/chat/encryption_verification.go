package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const matrixVerificationPrefix = "m.key.verification."

var encryptionFlowID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

var verificationContentFields = map[string][]string{
	"request": {"from_device", "methods", "timestamp"},
	"ready":   {"from_device", "methods"},
	"start":   {"from_device", "method", "hashes", "key_agreement_protocols", "message_authentication_codes", "short_authentication_string"},
	"accept":  {"commitment", "hash", "key_agreement_protocol", "message_authentication_code", "short_authentication_string"},
	"key":     {"key"},
	"mac":     {"mac", "keys"},
	"done":    {},
	"cancel":  {"code", "reason"},
}

type encryptionVerificationEvent struct {
	Type    string          `json:"type"`
	Sender  string          `json:"sender"`
	Content json.RawMessage `json:"content"`
}

type encryptionVerificationFlow struct {
	initiator, receiver                   string
	initiatorConfirmed, receiverConfirmed bool
	cancelled                             bool
}

func verificationFlow(ctx context.Context, tx *sql.Tx, room, id, epoch, device, peer string) (encryptionVerificationFlow, error) {
	var flow encryptionVerificationFlow
	err := tx.QueryRowContext(ctx, `SELECT initiator,receiver,initiator_confirmed,receiver_confirmed,cancelled
		FROM encryption_verifications WHERE room_id=? AND id=? AND epoch=? AND expires>unixepoch()
		AND ((initiator=? AND receiver=?) OR (initiator=? AND receiver=?))`, room, id, epoch, device, peer, peer, device).
		Scan(&flow.initiator, &flow.receiver, &flow.initiatorConfirmed, &flow.receiverConfirmed, &flow.cancelled)
	if errors.Is(err, sql.ErrNoRows) {
		err = errEncryptionVerification
	}
	return flow, err
}

func verificationContent(kind string, fields map[string]json.RawMessage) (id, device string, err error) {
	allowed, known := verificationContentFields[kind]
	if !known || len(fields) != len(allowed)+1 || json.Unmarshal(fields["transaction_id"], &id) != nil || !encryptionFlowID.MatchString(id) {
		return "", "", errEncryptionKey
	}
	for _, field := range allowed {
		if fields[field] == nil || string(fields[field]) == "null" {
			return "", "", errEncryptionKey
		}
	}
	if raw := fields["from_device"]; raw != nil {
		if json.Unmarshal(raw, &device) != nil || device == "" {
			return "", "", errEncryptionKey
		}
	}
	return id, device, nil
}

func (s *Server) sendVerificationEvent(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Target  string                     `json:"deviceId"`
		Type    string                     `json:"type"`
		Content map[string]json.RawMessage `json:"content"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	kind, found := strings.CutPrefix(input.Type, matrixVerificationPrefix)
	id, source, err := verificationContent(kind, input.Content)
	if !found || err != nil || input.Target == "" {
		encryptionError(w, "send-encryption-verification", errEncryptionKey)
		return
	}
	encoded, err := json.Marshal(input.Content)
	if err != nil || len(encoded) > 4096 {
		encryptionError(w, "send-encryption-verification", errEncryptionKey)
		return
	}
	ctx, room := r.Context(), r.PathValue("room")
	var peer int64
	err = s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		var err error
		peer, err = encryptionRoomMember(ctx, tx, u.ID, room, d)
		if err != nil {
			return err
		}
		if source != "" && source != d.ID {
			return errEncryptionDevice
		}
		if _, err := verificationPeer(ctx, tx, peer, d.Epoch, input.Target); err != nil {
			return err
		}
		var previous string
		err = tx.QueryRowContext(ctx, `SELECT content FROM encryption_verification_events e
			JOIN encryption_verifications v ON v.room_id=e.room_id AND v.id=e.flow_id
			WHERE e.room_id=? AND e.flow_id=? AND e.sender=? AND e.target=? AND e.type=? AND v.epoch=?`,
			room, id, d.ID, input.Target, input.Type, d.Epoch).Scan(&previous)
		if err == nil {
			if previous != string(encoded) {
				return errEncryptionVerification
			}
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if kind == "request" {
			if err := startEncryptionVerification(ctx, tx, room, id, d, input.Target); err != nil {
				return err
			}
		}
		flow, err := verificationFlow(ctx, tx, room, id, d.Epoch, d.ID, input.Target)
		if err != nil {
			return err
		}
		if flow.cancelled || flow.initiatorConfirmed && flow.receiverConfirmed || kind == "request" && flow.initiator != d.ID {
			return errEncryptionVerification
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO encryption_verification_events(room_id,flow_id,sender,target,type,content)
			VALUES (?,?,?,?,?,?)`, room, id, d.ID, input.Target, input.Type, string(encoded)); err != nil {
			return err
		}
		if kind == "cancel" {
			_, err = tx.ExecContext(ctx, "UPDATE encryption_verifications SET cancelled=1 WHERE room_id=? AND id=?", room, id)
		}
		return err
	})
	if err != nil {
		encryptionError(w, "send-encryption-verification", err)
		return
	}
	s.events.notify(peer)
	w.WriteHeader(http.StatusNoContent)
}

func startEncryptionVerification(ctx context.Context, tx *sql.Tx, room, id string, d encryptionDevice, target string) error {
	if _, err := tx.ExecContext(ctx, "DELETE FROM encryption_verifications WHERE room_id=? AND expires<=unixepoch()", room); err != nil {
		return err
	}
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM encryption_verifications WHERE room_id=?", room).Scan(&count); err != nil {
		return err
	}
	if count >= 32 {
		return errEncryptionCapacity
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO encryption_verifications(room_id,id,initiator,receiver,epoch,expires)
		VALUES (?,?,?,?,?,unixepoch()+600) ON CONFLICT(room_id,id) DO NOTHING`, room, id, d.ID, target, d.Epoch)
	return err
}

func verificationPeer(ctx context.Context, tx *sql.Tx, userID int64, epoch, deviceID string) (encryptionPeerDevice, error) {
	peers, err := encryptionVerificationDevices(ctx, tx, userID, epoch)
	if err != nil {
		return encryptionPeerDevice{}, err
	}
	idx := slices.IndexFunc(peers, func(peer encryptionPeerDevice) bool { return peer.DeviceID == deviceID })
	if idx < 0 {
		return encryptionPeerDevice{}, errEncryptionDevice
	}
	return peers[idx], nil
}

func (s *Server) listVerificationEvents(w http.ResponseWriter, r *http.Request, u user) {
	var after int64
	if value := r.URL.Query().Get("after"); value != "" {
		var err error
		after, err = strconv.ParseInt(value, 10, 64)
		if err != nil || after < 0 {
			encryptionError(w, "list-encryption-verification", errEncryptionKey)
			return
		}
	}
	events := []encryptionVerificationEvent{}
	ctx, room := r.Context(), r.PathValue("room")
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if _, err := encryptionRoomMember(ctx, tx, u.ID, room, d); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT e.sequence,e.type,a.matrix_id,e.content FROM encryption_verification_events e
			JOIN encryption_verifications v ON v.room_id=e.room_id AND v.id=e.flow_id
			JOIN encryption_devices sender ON sender.id=e.sender
			JOIN encryption_accounts a ON a.user_id=sender.user_id JOIN users u ON u.id=sender.user_id
			WHERE e.target=? AND e.room_id=? AND e.sequence>? AND v.epoch=? AND v.expires>unixepoch()
			AND sender.state='active' AND sender.expires>unixepoch() AND u.status='active'
			ORDER BY e.sequence LIMIT 50`, d.ID, room, after, d.Epoch)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var event encryptionVerificationEvent
			var content string
			if err := rows.Scan(&after, &event.Type, &event.Sender, &content); err != nil {
				return err
			}
			event.Content = json.RawMessage(content)
			events = append(events, event)
		}
		return rows.Err()
	})
	if err != nil {
		encryptionError(w, "list-encryption-verification", err)
		return
	}
	reply(w, http.StatusOK, map[string]any{"events": events, "after": after})
}

func (s *Server) confirmEncryptionVerification(w http.ResponseWriter, r *http.Request, u user) {
	var input struct {
		Target      string `json:"deviceId"`
		Fingerprint string `json:"fingerprint"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	ctx, room, id := r.Context(), r.PathValue("room"), r.PathValue("flow")
	var peer int64
	paired := false
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		var err error
		peer, err = encryptionRoomMember(ctx, tx, u.ID, room, d)
		if err != nil {
			return err
		}
		target, err := verificationPeer(ctx, tx, peer, d.Epoch, input.Target)
		if err != nil {
			return err
		}
		var keys matrixDeviceKeys
		if err := json.Unmarshal(target.Keys, &keys); err != nil {
			return err
		}
		if input.Fingerprint == "" || keys.Keys["ed25519:"+input.Target] != input.Fingerprint {
			return errEncryptionVerification
		}
		flow, err := verificationFlow(ctx, tx, room, id, d.Epoch, d.ID, input.Target)
		if err != nil {
			return err
		}
		if flow.cancelled {
			return errEncryptionVerification
		}
		a, b := d.ID, input.Target
		if u.ID > peer {
			a, b = b, a
		}
		if flow.initiatorConfirmed && flow.receiverConfirmed {
			return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM encryption_device_pairs
				WHERE room_id=? AND epoch=? AND device_a=? AND device_b=?)`, room, d.Epoch, a, b).Scan(&paired)
		}
		var complete bool
		if err := tx.QueryRowContext(ctx, `SELECT count(DISTINCT type)=7 AND
			sum(type='m.key.verification.key')=2 AND sum(type='m.key.verification.mac')=2 AND sum(type='m.key.verification.done')=2
			FROM encryption_verification_events WHERE room_id=? AND flow_id=?`, room, id).Scan(&complete); err != nil {
			return err
		}
		if !complete {
			return errEncryptionVerification
		}
		initiatorConfirmed := flow.initiatorConfirmed || flow.initiator == d.ID
		receiverConfirmed := flow.receiverConfirmed || flow.receiver == d.ID
		if _, err := tx.ExecContext(ctx, `UPDATE encryption_verifications SET initiator_confirmed=?,receiver_confirmed=? WHERE room_id=? AND id=?`,
			initiatorConfirmed, receiverConfirmed, room, id); err != nil {
			return err
		}
		if !initiatorConfirmed || !receiverConfirmed {
			return nil
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM encryption_device_pairs WHERE room_id=?", room); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "INSERT INTO encryption_device_pairs(room_id,device_a,device_b,epoch) VALUES (?,?,?,?)",
			room, a, b, d.Epoch); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "UPDATE encryption_accounts SET version=version+1 WHERE user_id IN (?,?)", u.ID, peer); err != nil {
			return err
		}
		paired = true
		return nil
	})
	if err != nil {
		encryptionError(w, "confirm-encryption-verification", err)
		return
	}
	if paired {
		s.events.notify(u.ID, peer)
	}
	reply(w, http.StatusOK, map[string]bool{"paired": paired})
}
