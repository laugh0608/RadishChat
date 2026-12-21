package chat

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

const backupApplicationID = 0x5243424b // RCBK

// CopyDatabase 写入一份供恢复使用的独立副本。
func CopyDatabase(ctx context.Context, source, destination string) error {
	return copyDatabase(ctx, source, destination, false)
}

// BackupDatabase 生成必须先经过 CopyDatabase 恢复才能启动的备份文件。
func BackupDatabase(ctx context.Context, source, destination string) error {
	return copyDatabase(ctx, source, destination, true)
}

func rejectBackupFile(ctx context.Context, db rowQuerier) error {
	var applicationID int
	if err := db.QueryRowContext(ctx, "PRAGMA application_id").Scan(&applicationID); err != nil {
		return fmt.Errorf("读取 SQLite 应用标记: %w", err)
	}
	if applicationID == backupApplicationID {
		return errors.New("SQLite 备份文件须先执行 restore")
	}
	return nil
}

func copyDatabase(ctx context.Context, source, destination string, backup bool) error {
	source, err := filepath.Abs(source)
	if err != nil {
		return err
	}
	destination, err = filepath.Abs(destination)
	if err != nil {
		return err
	}
	info, err := os.Stat(source)
	if err != nil {
		return fmt.Errorf("读取源数据库: %w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("源数据库必须是普通文件")
	}
	for _, suffix := range []string{"", "-journal", "-wal", "-shm"} {
		name := destination + suffix
		if _, err := os.Lstat(name); err == nil {
			return fmt.Errorf("目标数据库或辅助文件已存在: %s: %w", name, os.ErrExist)
		} else if !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("检查目标数据库: %w", err)
		}
	}
	dir := filepath.Dir(destination)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return fmt.Errorf("创建目标目录: %w", err)
	}
	temp, err := os.CreateTemp(dir, ".radishchat-copy-*.sqlite")
	if err != nil {
		return fmt.Errorf("创建数据库临时文件: %w", err)
	}
	path := temp.Name()
	defer os.Remove(path)
	if err := temp.Close(); err != nil {
		return err
	}
	if err := snapshotDatabase(ctx, source, path); err != nil {
		return fmt.Errorf("生成 SQLite 快照: %w", err)
	}
	if err := prepareDatabaseCopy(ctx, path, backup); err != nil {
		return fmt.Errorf("验证或清理 SQLite 快照: %w", err)
	}
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	if err := errors.Join(file.Sync(), file.Close()); err != nil {
		return fmt.Errorf("同步 SQLite 快照: %w", err)
	}
	// 在同一目录发布已验证的文件。若另一个进程先创建了目标，链接会失败。
	if err := os.Link(path, destination); err != nil {
		return fmt.Errorf("保存 SQLite 副本: %w", err)
	}
	return nil
}

func snapshotDatabase(ctx context.Context, source, path string) error {
	db, err := sqliteDatabase(source, "ro")
	if err != nil {
		return err
	}
	defer db.Close()
	var version int
	if err := db.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version < 1 || version > currentSchemaVersion {
		return fmt.Errorf("未支持的数据库版本 %d", version)
	}
	_, err = db.ExecContext(ctx, "VACUUM INTO ?", path)
	return err
}

func prepareDatabaseCopy(ctx context.Context, path string, backup bool) error {
	db, err := sqliteDatabase(path, "rw")
	if err != nil {
		return err
	}
	defer db.Close()
	if _, err := db.ExecContext(ctx, "PRAGMA secure_delete = ON"); err != nil {
		return err
	}
	return transaction(ctx, db, func(tx *sql.Tx) error {
		var version int
		if err := tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
			return err
		}
		if !backup && version >= encryptionDeviceSchemaVersion && version < encryptionRecoverySchemaVersion {
			if version == encryptionDeviceSchemaVersion {
				if _, err := tx.ExecContext(ctx, migrateV12ToV13); err != nil {
					return fmt.Errorf("升级副本的加密投递结构: %w", err)
				}
			}
			if _, err := tx.ExecContext(ctx, migrateV13ToV14); err != nil {
				return fmt.Errorf("升级副本的加密恢复结构: %w", err)
			}
			version = encryptionRecoverySchemaVersion
		}
		if !backup && version == encryptionRecoverySchemaVersion {
			if _, err := tx.ExecContext(ctx, migrateV14ToV15); err != nil {
				return fmt.Errorf("升级副本的加密消息到期结构: %w", err)
			}
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM sessions; DELETE FROM oidc_flows"); err != nil {
			return err
		}
		// 恢复后旧页面可能已拿到新登录。逐行轮换普通会话资格，保留加入下界和消息去重记录。
		if !backup && version >= membershipIDSchemaVersion {
			if _, err := tx.ExecContext(ctx, "UPDATE members SET membership_id = lower(hex(randomblob(16)))"); err != nil {
				return fmt.Errorf("轮换恢复副本的成员资格标识: %w", err)
			}
		}
		if version >= accountStateSchemaVersion {
			if _, err := tx.ExecContext(ctx, "DELETE FROM account_recovery_codes"); err != nil {
				return fmt.Errorf("清除账号恢复码: %w", err)
			}
		}
		if version >= botSchemaVersion {
			if _, err := tx.ExecContext(ctx, "UPDATE bots SET token_hash=NULL WHERE token_hash IS NOT NULL"); err != nil {
				return fmt.Errorf("清除 Bot 凭据: %w", err)
			}
		}
		if version >= botInstallationSchemaVersion {
			if _, err := tx.ExecContext(ctx, "DELETE FROM bot_installations"); err != nil {
				return fmt.Errorf("清除 Bot 安装授权: %w", err)
			}
		}
		if version >= encryptionDeviceSchemaVersion {
			if err := sanitizeEncryptionCopy(ctx, tx, !backup); err != nil {
				return fmt.Errorf("清除副本的加密设备授权: %w", err)
			}
		}
		if version >= encryptionRecoverySchemaVersion {
			if err := isolateEncryptionCopy(ctx, tx); err != nil {
				return fmt.Errorf("隔离副本的加密账号和密钥备份: %w", err)
			}
		}
		applicationID := 0
		if backup {
			applicationID = backupApplicationID
		}
		if _, err := tx.ExecContext(ctx, fmt.Sprintf("PRAGMA application_id = %d", applicationID)); err != nil {
			return fmt.Errorf("写入 SQLite 副本标记: %w", err)
		}
		if version >= encryptionChatSchemaVersion {
			if _, err := tx.ExecContext(ctx, `DELETE FROM encryption_verifications; DELETE FROM encryption_envelopes;
				DELETE FROM encryption_envelope_progress`); err != nil {
				return fmt.Errorf("清除副本的加密投递与验证状态: %w", err)
			}
		}
		var integrity string
		if err := tx.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&integrity); err != nil {
			return err
		}
		if integrity != "ok" {
			return errors.New("SQLite 完整性检查未通过")
		}
		var invalidReference bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM pragma_foreign_key_check)").Scan(&invalidReference); err != nil {
			return err
		}
		if invalidReference {
			return errors.New("SQLite 外键检查未通过")
		}
		return nil
	})
}
