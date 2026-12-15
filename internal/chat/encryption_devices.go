package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"
)

const (
	encryptionDeviceCookie  = "radishchat_encryption_device"
	encryptionDeviceAge     = 90 * 24 * time.Hour
	encryptionEnrollmentAge = 15 * time.Minute
	encryptionDeviceLimit   = 16
)

var (
	errEncryptionDevice         = errors.New("device-ineligible")
	errEncryptionPair           = errors.New("device-pair-required")
	errEncryptionPassword       = errors.New("password-required")
	errEncryptionEpoch          = errors.New("encryption-epoch-changed")
	errEncryptionVersion        = errors.New("device-list-changed")
	errEncryptionKey            = errors.New("invalid-device-key")
	errEncryptionKeyReuse       = errors.New("device-key-conflict")
	errEncryptionCapacity       = errors.New("device-key-capacity")
	errEncryptionEnrollment     = errors.New("device-already-enrolled")
	errEncryptionVerification   = errors.New("verification-incomplete-or-stale")
	errEncryptionSession        = errors.New("encryption-session-changed")
	errEncryptionTimedDisabled  = errors.New("timed-messages-disabled")
	errEncryptionMessageExpired = errors.New("encryption-message-expired")
)

type encryptionDevice struct {
	ID               string         `json:"deviceId"`
	MatrixID         string         `json:"userId"`
	Epoch            string         `json:"epoch"`
	Version          int64          `json:"version"`
	State            string         `json:"state"`
	Fingerprint      string         `json:"fingerprint,omitempty"`
	OneTimeKeyCounts map[string]int `json:"one_time_key_counts,omitempty"`
	keys             sql.NullString
}

func (s *Server) encryptionDeviceRoutes() {
	const base = "/api/v1/encryption"
	s.mux.HandleFunc("POST "+base+"/devices", s.withUser(s.enrollEncryptionDevice))
	s.mux.HandleFunc("GET "+base+"/devices", s.withUser(s.listOwnedEncryptionDevices))
	s.mux.HandleFunc("GET "+base+"/device", s.withUser(s.currentEncryptionDevice))
	s.mux.HandleFunc("POST "+base+"/devices/{device}/activate", s.withUser(s.activateEncryptionDevice))
	s.mux.HandleFunc("DELETE "+base+"/devices/{device}", s.withUser(s.removeEncryptionDevice))
	s.mux.HandleFunc("POST "+base+"/keys/upload", s.withUser(s.uploadEncryptionKeys))
	s.mux.HandleFunc("GET "+base+"/rooms/{room}/devices", s.withUser(s.encryptionRoomDevices))
	s.mux.HandleFunc("POST "+base+"/rooms/{room}/keys/claim", s.withUser(s.claimEncryptionKeys))
	s.mux.HandleFunc("GET "+base+"/rooms", s.withUser(s.listEncryptedRooms))
	s.mux.HandleFunc("POST "+base+"/rooms/direct", s.withUser(s.createEncryptedRoom))
	s.mux.HandleFunc("GET "+base+"/rooms/{room}/verification/devices", s.withUser(s.encryptionVerificationDirectory))
	s.mux.HandleFunc("GET "+base+"/rooms/{room}/verification/events", s.withUser(s.listVerificationEvents))
	s.mux.HandleFunc("POST "+base+"/rooms/{room}/verification/events", s.withUser(s.sendVerificationEvent))
	s.mux.HandleFunc("POST "+base+"/rooms/{room}/verification/{flow}/confirm", s.withUser(s.confirmEncryptionVerification))
	s.mux.HandleFunc("GET "+base+"/rooms/{room}/messages", s.withUser(s.listEncryptedMessages))
	s.mux.HandleFunc("GET "+base+"/rooms/{room}/messages/{message}", s.withUser(s.getEncryptedMessage))
	s.mux.HandleFunc("POST "+base+"/rooms/{room}/messages", s.withUser(s.sendEncryptedMessage))
	s.mux.HandleFunc("GET "+base+"/rooms/{room}/envelopes", s.withUser(s.listEncryptionEnvelopes))
	s.mux.HandleFunc("POST "+base+"/rooms/{room}/envelopes/ack", s.withUser(s.acknowledgeEncryptionEnvelopes))
	s.mux.HandleFunc("POST "+base+"/backups", s.withUser(s.createEncryptionBackup))
	s.mux.HandleFunc("GET "+base+"/backups", s.withUser(s.listEncryptionBackups))
	s.mux.HandleFunc("DELETE "+base+"/backups/{version}", s.withUser(s.deleteEncryptionBackup))
	s.mux.HandleFunc("PUT "+base+"/backups/{version}/keys", s.withUser(s.uploadEncryptionBackup))
	s.mux.HandleFunc("GET "+base+"/backups/{version}/rooms", s.withUser(s.listEncryptionBackupRooms))
	s.mux.HandleFunc("GET "+base+"/backups/{version}/rooms/{room}/keys", s.withUser(s.readEncryptionBackup))
	s.mux.HandleFunc("GET "+base+"/backups/{version}/rooms/{room}/messages", s.withUser(s.listRecoveryMessages))
}

func encryptionError(w http.ResponseWriter, operation string, err error) {
	status := http.StatusForbidden
	switch err {
	case errEncryptionDevice, errEncryptionPair, errEncryptionRecovery, errEncryptionTimedDisabled:
	case errEncryptionMessageExpired:
		status = http.StatusGone
	case errEncryptionBackup:
		status = http.StatusNotFound
	case errEncryptionPassword:
		status = http.StatusUnauthorized
	case errEncryptionKey:
		status = http.StatusBadRequest
	case errEncryptionEpoch, errEncryptionVersion, errEncryptionKeyReuse, errEncryptionEnrollment, errEncryptionVerification, errEncryptionSession, errEncryptionBackupEdit:
		status = http.StatusConflict
	case errEncryptionCapacity:
		status = http.StatusTooManyRequests
	default:
		roomError(w, operation, err)
		return
	}
	reply(w, status, map[string]string{"error": err.Error()})
}

func encryptionDeviceToken(r *http.Request) string {
	return cookie(r, "__Host-"+encryptionDeviceCookie)
}

func lookupEncryptionDevice(ctx context.Context, tx *sql.Tx, accountID int64, token string) (encryptionDevice, error) {
	var d encryptionDevice
	if token == "" {
		return d, errEncryptionDevice
	}
	err := tx.QueryRowContext(ctx, `SELECT d.id,a.matrix_id,d.epoch,a.version,d.state,d.device_keys
		FROM encryption_devices d JOIN encryption_accounts a ON a.user_id=d.user_id
		JOIN encryption_instance i ON i.epoch=d.epoch
		WHERE d.user_id=? AND d.token_hash=? AND d.expires>unixepoch()
		AND (d.state='active' OR (d.state='pending' AND d.enrollment_until>unixepoch()))`,
		accountID, digest(token)).Scan(&d.ID, &d.MatrixID, &d.Epoch, &d.Version, &d.State, &d.keys)
	if errors.Is(err, sql.ErrNoRows) {
		err = errEncryptionDevice
	}
	return d, err
}

func (s *Server) encryptionDeviceTransaction(r *http.Request, userID int64, operation func(*sql.Tx, encryptionDevice) error) error {
	return s.userTransaction(r, userID, func(tx *sql.Tx) error {
		if err := requireEncryptionRecoveryAccess(r.Context(), tx, userID); err != nil {
			return err
		}
		d, err := lookupEncryptionDevice(r.Context(), tx, userID, encryptionDeviceToken(r))
		if err != nil {
			return err
		}
		return operation(tx, d)
	})
}

func (s *Server) enrollEncryptionDevice(w http.ResponseWriter, r *http.Request, u user) {
	if !s.limit(w, "enroll-ip:"+s.clientHost(r), 35) || !s.limit(w, "enroll-account:"+strconv.FormatInt(u.ID, 10), 12) {
		return
	}
	var input struct {
		Password string `json:"password"`
	}
	if !readJSON(w, r, &input) {
		return
	}
	if len(input.Password) > 256 {
		encryptionError(w, "enroll-encryption-device", errEncryptionPassword)
		return
	}
	ctx := r.Context()
	var hash sql.NullString
	err := s.db.QueryRowContext(ctx, `SELECT password FROM users WHERE id=?
		AND NOT EXISTS (SELECT 1 FROM external_accounts WHERE user_id=users.id)`, u.ID).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) || err == nil && !hash.Valid {
		encryptionError(w, "enroll-encryption-device", errEncryptionDevice)
		return
	}
	if err != nil {
		encryptionError(w, "enroll-encryption-device", err)
		return
	}
	if !s.acquirePassword(w) {
		return
	}
	proven := verifyPassword(input.Password, hash.String)
	<-s.gate
	if !proven {
		encryptionError(w, "enroll-encryption-device", errEncryptionPassword)
		return
	}
	token := randomText(32)
	d := encryptionDevice{State: "pending"}
	err = s.userTransaction(r, u.ID, func(tx *sql.Tx) error {
		if err := requireEncryptionRecoveryAccess(ctx, tx, u.ID); err != nil {
			return err
		}
		var current bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND password=?
			AND NOT EXISTS (SELECT 1 FROM external_accounts WHERE user_id=users.id))`, u.ID, hash.String).Scan(&current); err != nil {
			return err
		}
		if !current {
			return errEncryptionPassword
		}
		_, err := lookupEncryptionDevice(ctx, tx, u.ID, encryptionDeviceToken(r))
		if err == nil {
			return errEncryptionEnrollment
		}
		if !errors.Is(err, errEncryptionDevice) {
			return err
		}
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM encryption_devices WHERE user_id=? AND expires>unixepoch()
			AND (state='active' OR (state='pending' AND enrollment_until>unixepoch()))`, u.ID).Scan(&count); err != nil {
			return err
		}
		if count >= encryptionDeviceLimit {
			return errEncryptionCapacity
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO encryption_accounts(user_id,matrix_id)
			SELECT ?, '@'||lower(hex(randomblob(16)))||':'||namespace||'.invalid' FROM encryption_instance
			WHERE singleton=1 ON CONFLICT(user_id) DO NOTHING`, u.ID); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `SELECT matrix_id,version,epoch FROM encryption_accounts,encryption_instance
			WHERE user_id=? AND singleton=1`, u.ID).Scan(&d.MatrixID, &d.Version, &d.Epoch); err != nil {
			return err
		}
		now := time.Now()
		return tx.QueryRowContext(ctx, `INSERT INTO encryption_devices(id,user_id,epoch,state,token_hash,enrollment_until,expires)
			VALUES (lower(hex(randomblob(16))),?,?,'pending',?,?,?) RETURNING id`,
			u.ID, d.Epoch, digest(token), now.Add(encryptionEnrollmentAge).Unix(), now.Add(encryptionDeviceAge).Unix()).Scan(&d.ID)
	})
	if err != nil {
		encryptionError(w, "enroll-encryption-device", err)
		return
	}
	s.setCookie(w, encryptionDeviceCookie, token, "/", int(encryptionDeviceAge.Seconds()))
	reply(w, http.StatusCreated, d)
}

func (s *Server) currentEncryptionDevice(w http.ResponseWriter, r *http.Request, u user) {
	var result encryptionDevice
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		result = d
		if d.keys.Valid {
			var keys matrixDeviceKeys
			if err := json.Unmarshal([]byte(d.keys.String), &keys); err != nil {
				return err
			}
			result.Fingerprint = keys.Keys["ed25519:"+d.ID]
		}
		var count int
		if err := tx.QueryRowContext(r.Context(), `SELECT count(*) FROM encryption_one_time_keys WHERE device_id=? AND consumed=0`, d.ID).Scan(&count); err != nil {
			return err
		}
		result.OneTimeKeyCounts = map[string]int{matrixOneTimeAlgorithm: count}
		return nil
	})
	if err != nil {
		encryptionError(w, "encryption-device", err)
		return
	}
	reply(w, http.StatusOK, result)
}

func (s *Server) listOwnedEncryptionDevices(w http.ResponseWriter, r *http.Request, u user) {
	type ownedDevice struct {
		DeviceID string `json:"deviceId"`
		State    string `json:"state"`
	}
	result := []ownedDevice{}
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		rows, err := tx.QueryContext(r.Context(), `SELECT id,state FROM encryption_devices
			WHERE user_id=? AND epoch=? AND expires>unixepoch()
			AND (state='active' OR (state='pending' AND enrollment_until>unixepoch())) AND (?='active' OR id=?)
			ORDER BY id`, u.ID, d.Epoch, d.State, d.ID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var item ownedDevice
			if err := rows.Scan(&item.DeviceID, &item.State); err != nil {
				return err
			}
			result = append(result, item)
		}
		return rows.Err()
	})
	if err != nil {
		encryptionError(w, "list-owned-encryption-devices", err)
		return
	}
	reply(w, http.StatusOK, result)
}

func (s *Server) activateEncryptionDevice(w http.ResponseWriter, r *http.Request, u user) {
	ctx, target := r.Context(), r.PathValue("device")
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		if d.State == "pending" && d.ID != target {
			return errEncryptionDevice
		}
		var id string
		err := tx.QueryRowContext(ctx, `UPDATE encryption_devices SET state='active'
			WHERE id=? AND user_id=? AND epoch=? AND state='pending' AND device_keys IS NOT NULL
			AND enrollment_until>unixepoch() AND expires>unixepoch()
			AND (?='active' OR NOT EXISTS (SELECT 1 FROM encryption_devices
				WHERE user_id=? AND epoch=? AND state='active' AND expires>unixepoch())) RETURNING id`,
			target, u.ID, d.Epoch, d.State, u.ID, d.Epoch).Scan(&id)
		if errors.Is(err, sql.ErrNoRows) {
			var active bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM encryption_devices WHERE id=? AND user_id=?
				AND epoch=? AND state='active' AND expires>unixepoch())`, target, u.ID, d.Epoch).Scan(&active); err != nil {
				return err
			}
			if active {
				return nil
			}
			return errEncryptionDevice
		}
		if err != nil {
			return err
		}
		return advanceEncryptionDirectory(ctx, tx, u.ID)
	})
	if err != nil {
		encryptionError(w, "activate-encryption-device", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) removeEncryptionDevice(w http.ResponseWriter, r *http.Request, u user) {
	target := r.PathValue("device")
	self := false
	err := s.encryptionDeviceTransaction(r, u.ID, func(tx *sql.Tx, d encryptionDevice) error {
		self = d.ID == target
		if d.State != "active" && !self {
			return errEncryptionDevice
		}
		var owned bool
		if err := tx.QueryRowContext(r.Context(), `SELECT EXISTS(SELECT 1 FROM encryption_devices WHERE id=? AND user_id=? AND epoch=?)`,
			target, u.ID, d.Epoch).Scan(&owned); err != nil {
			return err
		}
		if !owned {
			return errMissing
		}
		return revokeEncryptionDevices(r.Context(), tx, u.ID, target)
	})
	if err != nil {
		encryptionError(w, "revoke-encryption-device", err)
		return
	}
	if self {
		s.setCookie(w, encryptionDeviceCookie, "", "/", -1)
	}
	w.WriteHeader(http.StatusNoContent)
}
