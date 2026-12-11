import { api, apiJSON, RequestError } from '../api';

export type OwnedDevice = {deviceId: string; state: 'pending' | 'active'};
export type Device = OwnedDevice & {
  userId: string; epoch: string; version: number; fingerprint?: string;
  one_time_key_counts?: Record<string, number>;
};
export type Peer = {userId: string; deviceId: string; version: number; deviceKeys: {keys: Record<string, string>}};
export type Room = {id: string; peerUsername: string; kind: 'encrypted-direct'};
export type CipherMessage = {id: string; sender: string; deviceId: string; sentAt: number; expiresAt?: number; ciphertext: unknown};
export type TextMessage = {id: string; own: boolean; sentAt: number; expiresAt?: number; body?: string};
export type History = {messages: CipherMessage[]; more: boolean; serverTime?: number};
export type DeviceEvent = {type: string; sender: string; content: {transaction_id?: string; from_device?: string}};
export type Backup = {
  version: string; epoch: string; userId: string; algorithm: string;
  auth_data: {public_key: string}; writable: boolean;
};
export type BackupKeys = {
  sessions: Record<string, {session_data: {ephemeral: string; mac: string; ciphertext: string}}>;
  next: string;
};

export const roomPath = (room: string) => '/rooms/' + encodeURIComponent(room);
export const search = (values: Record<string, string>) => '?' + new URLSearchParams(values);
export const backupPath = (version: string) => '/backups/' + encodeURIComponent(version);

export class EncryptionAPI {
  constructor(readonly signal: AbortSignal) {}

  get<T>(path: string) { return api<T>('/encryption' + path, 'GET', undefined, this.signal); }
  change<T>(path: string, method: string, data?: unknown) { return api<T>('/encryption' + path, method, data, this.signal); }
  sendJSON<T>(path: string, method: string, body: string) {
    return apiJSON<T>('/encryption' + path, method, body, this.signal);
  }

  async device() {
    try { return await this.get<Device>('/device'); }
    catch (error) {
      if (error instanceof RequestError && error.message === 'device-ineligible') return null;
      throw error;
    }
  }
}

const messages: Record<string, string> = {
  'device-ineligible': '当前设备已失效，请重新打开加密私聊。',
  'device-pair-required': '两台设备完成核对后才能收发。',
  'password-required': '密码未通过验证，请核对后重试。',
  'encryption-epoch-changed': '实例已经恢复，请重新打开加密私聊，核对历史后再决定是否重发。',
  'device-list-changed': '设备已有变化。请核对当前设备后再发送。',
  'encryption-session-changed': '会话密钥已有变化。请刷新设备状态后重试。',
  'timed-messages-disabled': '此实例已暂停发送限时消息。',
  'encryption-recovery-required': '实例恢复后，维护者需要先复核此账号。',
  'verification-incomplete-or-stale': '本次核对已过期或尚未完成，可以重新发起。',
  'backup-version-unavailable': '此备份版本目前无法读取。',
  'backup-version-not-active': '此备份已经暂停或只读。可创建新备份。',
};

export function encryptionError(error: unknown) {
  if (error instanceof RequestError) return messages[error.message] ?? error.message;
  return error instanceof EncryptionError ? error.message : '加密操作未完成，请检查连接后重试。';
}

export class EncryptionError extends Error {}

export class DeviceChangedError extends EncryptionError {
  constructor() { super('设备已变更。请重新打开加密私聊。'); }
}
