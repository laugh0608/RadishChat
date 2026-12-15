import {
  BackupDecryptionKey, CollectStrategy, DecryptionSettings, DeviceId, DeviceLists, EncryptionAlgorithm,
  EncryptionSettings, OlmMachine, RequestType, RoomId, Sas, ToDeviceRequest, TrustRequirement, UserId,
  VerificationMethod, VerificationRequestPhase as Phase, initAsync, type VerificationRequest,
} from '@matrix-org/matrix-sdk-crypto-wasm';
import { RequestError } from '../api';
import { backupPath, DeviceChangedError, EncryptionAPI, EncryptionError, roomPath, search,
  type Backup, type BackupKeys, type CipherMessage, type Device, type DeviceEvent, type History, type Peer, type TextMessage } from './api';

type WireRequest = {type: RequestType; id?: string};
type Delivery = {wire: string; run: string; grants: WireRequest[]};
export type Comparison = {id: string; awaitingApproval: boolean; code?: string; approved: boolean};

const verificationPrefix = 'm.key.verification.';
const oneTimeAlgorithm = 'signed_curve25519';
const methods = [VerificationMethod.SasV1];

export async function loadCrypto() {
  try { await initAsync(); }
  catch { throw new EncryptionError('浏览器未能加载加密组件。可以重新加载此页或返回普通会话。'); }
}

export async function lockAccount(account: number, signal: AbortSignal): Promise<() => void> {
  if (!window.isSecureContext || !navigator.locks || !window.indexedDB) {
    throw new EncryptionError('当前环境缺少安全连接、设备互斥或加密存储。');
  }
  try {
    const key = 'radishchat-encryption-storage-check';
    localStorage.setItem(key, '1');
    localStorage.removeItem(key);
  } catch { throw new EncryptionError('浏览器存储不可用，加密私聊已暂停。'); }
  return new Promise((resolve, reject) => {
    navigator.locks.request(`radishchat-encryption-account:${account}`, {ifAvailable: true}, async lock => {
      if (!lock) throw new EncryptionError('此账号的加密私聊已在另一个标签页打开。');
      signal.throwIfAborted();
      await new Promise<void>(release => resolve(release));
    }).catch(reject);
  });
}

export class EncryptionClient {
  private readonly run = crypto.randomUUID();
  private readonly rosters = new Map<string, string>();
  private readonly directories = new Map<string, string>();
  private readonly flows = new Map<string, string>();
  private readonly requests = new Map<string, VerificationRequest>();
  private readonly targets = new Map<string, string>();
  private readonly verificationAfter = new Map<string, number>();
  private readonly announced = new Set<string>();
  private readonly dispatchQueue: {room: string; request: ToDeviceRequest}[] = [];

  private constructor(readonly api: EncryptionAPI, private readonly machine: OlmMachine, public device: Device) {}

  static async open(api: EncryptionAPI, device: Device) {
    let machine: OlmMachine;
    try {
      machine = await OlmMachine.initialize(new UserId(device.userId), new DeviceId(device.deviceId),
        `radishchat-encryption:${device.epoch}:${device.deviceId}`);
    } catch {
      throw new EncryptionError('无法打开浏览器的设备密钥存储，加密私聊已暂停。');
    }
    const client = new EncryptionClient(api, machine, device);
    try {
      if (device.fingerprint && client.fingerprint !== device.fingerprint || device.state === 'active' && !device.fingerprint) {
        throw new EncryptionError('浏览器保存的设备密钥与服务器记录不一致。可撤销此设备并重新登记。');
      }
      machine.roomKeyRequestsEnabled = false;
      machine.roomKeyForwardingEnabled = false;
      if (!device.fingerprint) await client.drain();
      client.device = await api.get<Device>('/device');
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  close() { this.machine.close(); }
  get fingerprint() { return this.machine.identityKeys.ed25519.toBase64(); }

  private async acknowledge(request: WireRequest, result: unknown = {}) {
    if (request.id) await this.machine.markRequestAsSent(request.id, request.type, JSON.stringify(result));
  }

  private async drain() {
    for (const request of await this.machine.outgoingRequests()) {
      if (request.type === RequestType.KeysUpload) {
        await this.acknowledge(request, await this.api.sendJSON('/keys/upload', 'POST', request.body));
      } else if (request instanceof ToDeviceRequest && request.event_type.startsWith(verificationPrefix)) {
        const packet: {messages: Record<string, Record<string, {transaction_id?: string}>>} = JSON.parse(request.body);
        const content = Object.values(packet.messages).flatMap(Object.values)[0];
        const room = content?.transaction_id && this.flows.get(content.transaction_id);
        if (room) await this.wireSas(room, request);
      }
    }
  }

  async refreshDevice() {
    const current = await this.api.device();
    if (!current || current.deviceId !== this.device.deviceId || current.epoch !== this.device.epoch ||
        current.fingerprint !== this.fingerprint) throw new DeviceChangedError();
    this.device = current;
    return current;
  }

  private async importEvents(events: DeviceEvent[]) {
    await this.machine.receiveSyncChanges(JSON.stringify(events), new DeviceLists(),
      new Map(Object.entries(this.device.one_time_key_counts ?? {})));
    await this.drain();
  }

  private async wireSas(room: string, request: unknown) {
    if (request === undefined) return;
    if (!(request instanceof ToDeviceRequest) || !request.event_type.startsWith(verificationPrefix)) {
      throw new EncryptionError('收到无法识别的设备核对事件。');
    }
    this.dispatchQueue.push({room, request});
    await this.flushSas();
  }

  private async flushSas() {
    while (this.dispatchQueue.length) {
      const {room, request} = this.dispatchQueue[0];
      const packet: {messages: Record<string, Record<string, unknown>>} = JSON.parse(request.body);
      const targets = Object.values(packet.messages).flatMap(Object.entries);
      if (targets.length !== 1) throw new EncryptionError('核对事件必须发往一台设备。');
      const [[deviceId, content]] = targets;
      try {
        await this.api.change(roomPath(room) + '/verification/events', 'POST', {deviceId, type: request.event_type, content});
      } catch (error) {
        // A definitive denial ends this event. A transport error can be retried byte-for-byte.
        if (error instanceof RequestError && error.status < 500) this.dispatchQueue.shift();
        throw error;
      }
      this.dispatchQueue.shift();
      await this.acknowledge(request);
    }
  }

  async peers(room: string) {
    const {peers} = await this.api.get<{peers: Peer[]}>(roomPath(room) + '/verification/devices');
    const tag = JSON.stringify(peers.map(peer => [peer.userId, peer.deviceId, peer.version, peer.deviceKeys.keys]));
    const userId = peers[0]?.userId;
    if (userId && tag !== this.directories.get(room)) {
      const request = this.machine.queryKeysForUsers([new UserId(userId)]);
      const keys = Object.fromEntries(peers.map(peer => [peer.deviceId, peer.deviceKeys]));
      await this.acknowledge(request, {device_keys: {[userId]: keys}, failures: {}});
    }
    this.directories.set(room, tag);
    return peers;
  }

  private async knownDevice(peer: Peer) {
    const device = await this.machine.getDevice(new UserId(peer.userId), new DeviceId(peer.deviceId), 0);
    if (!device || device.ed25519Key?.toBase64() !== peer.deviceKeys.keys['ed25519:' + peer.deviceId]) {
      throw new EncryptionError('对端设备指纹与浏览器记录不一致。请重新核对设备。');
    }
    return device;
  }

  async startSas(room: string, peer: Peer) {
    const device = await this.knownDevice(peer);
    const [flow, request] = device.requestVerification(methods);
    this.flows.set(flow.flowId, room);
    this.requests.set(flow.flowId, flow);
    this.targets.set(flow.flowId, peer.deviceId);
    await this.wireSas(room, request);
  }

  private activeFlows(room: string, peers: Peer[]) {
    const requests = [...this.requests.values()].filter(flow => this.flows.get(flow.flowId) === room && !flow.timedOut()
      && flow.phase() !== Phase.Cancelled && peers.some(peer => peer.deviceId === this.targets.get(flow.flowId)));
    return requests.sort((a, b) => a.flowId < b.flowId ? -1 : a.flowId > b.flowId ? 1 : 0);
  }

  async comparison(room: string, peers: Peer[]): Promise<Comparison | undefined> {
    const path = roomPath(room);
    await this.flushSas();
    const {events, after} = await this.api.get<{events: DeviceEvent[]; after: number}>(
      path + '/verification/events' + search({after: String(this.verificationAfter.get(room) ?? 0)}));
    for (const {type, content, sender} of events) {
      if (!content.transaction_id) continue;
      this.flows.set(content.transaction_id, room);
      if (type === verificationPrefix + 'request' && content.from_device &&
          peers.some(peer => peer.userId === sender && peer.deviceId === content.from_device)) {
        this.targets.set(content.transaction_id, content.from_device);
      }
    }
    await this.importEvents(events);
    for (const {sender, content} of events) {
      const id = content.transaction_id;
      if (!id || this.requests.has(id)) continue;
      const flow = this.machine.getVerificationRequest(new UserId(sender), id);
      if (flow) this.requests.set(id, flow);
    }
    this.verificationAfter.set(room, after);

    const flows = this.activeFlows(room, peers);
    const flow = flows.find(item => item.phase() === Phase.Done && !this.announced.has(item.flowId))
      ?? flows.find(item => item.phase() !== Phase.Done);
    if (!flow) return;
    const phase = flow.phase();
    const awaitingApproval = phase === Phase.Requested && !flow.weStarted();
    if (phase === Phase.Ready && flow.weStarted()) await this.wireSas(room, (await flow.startSas())?.[1]);
    const sas = flow.getVerification();
    if (sas instanceof Sas && !sas.weStarted() && !sas.hasBeenAccepted()) await this.wireSas(room, sas.accept());
    if (phase === Phase.Done) {
      const peer = peers.find(item => item.deviceId === this.targets.get(flow.flowId));
      if (!peer || !(await this.knownDevice(peer)).isVerified()) return;
      try {
        await this.api.change(path + '/verification/' + encodeURIComponent(flow.flowId) + '/confirm', 'POST', {
          deviceId: peer.deviceId, fingerprint: peer.deviceKeys.keys['ed25519:' + peer.deviceId],
        });
        this.announced.add(flow.flowId);
      } catch (error) {
        if (!(error instanceof RequestError && error.message === 'verification-incomplete-or-stale')) throw error;
      }
      return;
    }
    return {id: flow.flowId, awaitingApproval, code: sas instanceof Sas ? Array.from(sas.decimals() ?? []).join(' ') : undefined,
      approved: sas instanceof Sas && sas.haveWeConfirmed()};
  }

  async respond(room: string, peers: Peer[], id: string, action: 'accept' | 'match' | 'cancel') {
    const flow: VerificationRequest | undefined = this.activeFlows(room, peers).find(item => item.flowId === id);
    if (!flow) throw new EncryptionError('本次核对已结束，请重新发起。');
    if (action === 'cancel') await this.wireSas(room, flow.cancel());
    if (action === 'accept') await this.wireSas(room, flow.acceptWithMethods(methods));
    if (action === 'match') {
      const sas = flow.getVerification();
      if (!(sas instanceof Sas) || !sas.decimals()?.length) throw new EncryptionError('请等待核对数字。');
      for (const request of await sas.confirm()) await this.wireSas(room, request);
    }
  }

  async pairedPeer(room: string) {
    const {peers} = await this.api.get<{peers: Peer[]}>(roomPath(room) + '/devices');
    const peer = peers[0];
    if (!peer || !(await this.knownDevice(peer)).isVerified()) return undefined;
    return peer;
  }

  private get deliveryPrefix() {
    return `radishchat-lock01-pending:${encodeURIComponent(this.device.userId)}:`;
  }
  private get currentDeliveryPrefix() { return `${this.deliveryPrefix}${this.device.epoch}:${this.device.deviceId}:`; }
  private deliveryKey(room: string) { return this.currentDeliveryPrefix + room; }
  pending(room: string) { return localStorage.getItem(this.deliveryKey(room)) !== null; }
  private oldDeliveries() {
    return Object.keys(localStorage).filter(key => key.startsWith(this.deliveryPrefix) && !key.startsWith(this.currentDeliveryPrefix));
  }
  get oldDeliveryCount() { return this.oldDeliveries().length; }
  discardOldDeliveries() { for (const key of this.oldDeliveries()) localStorage.removeItem(key); }

  async prepare(room: string, body: string, timed: boolean) {
    if (this.pending(room)) throw new EncryptionError('请先确认上一条消息的发送结果。');
    await this.refreshDevice();
    await this.peers(room);
    const peer = await this.pairedPeer(room);
    if (!peer) throw new EncryptionError('两台设备完成核对后才能收发。');
    const roster = JSON.stringify([this.device.epoch, this.device.version, peer.version, peer.deviceId, timed]);
    if (timed || this.rosters.get(room) !== roster) {
      await this.machine.invalidateGroupSession(new RoomId(room));
      this.rosters.set(room, roster);
    }
    const path = roomPath(room);
    const versions = {epoch: this.device.epoch, senderVersion: this.device.version, peerVersion: peer.version};
    const claim = await this.machine.getMissingSessions([new UserId(peer.userId)]);
    if (claim) {
      const response = await this.api.change<{one_time_keys: Record<string, Record<string, unknown>>}>(
        path + '/keys/claim', 'POST', {...versions, one_time_keys: {[peer.userId]: {[peer.deviceId]: oneTimeAlgorithm}}});
      if (!response.one_time_keys[peer.userId]?.[peer.deviceId]) throw new EncryptionError('对端设备正在补充密钥，请稍后重试。');
      await this.acknowledge(claim, response);
    }
    const settings = new EncryptionSettings();
    settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
    settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
    const envelopes: {target: string; payload: unknown}[] = [], grants: WireRequest[] = [];
    try {
      for (const request of await this.machine.shareRoomKey(new RoomId(room), [new UserId(peer.userId)], settings)) {
        if (request.event_type !== 'm.room.encrypted') continue;
        const packet: {messages: Record<string, Record<string, unknown>>} = JSON.parse(request.body);
        const payload = packet.messages[peer.userId]?.[peer.deviceId];
        if (!payload) continue;
        envelopes.push({target: peer.deviceId, payload});
        grants.push({id: request.id, type: request.type});
      }
      const ciphertext: unknown = JSON.parse(await this.machine.encryptRoomEvent(new RoomId(room), 'm.room.message',
        JSON.stringify({msgtype: 'm.text', body})));
      if (timed && envelopes.length !== 1) throw new EncryptionError('无法为限时消息分发独立的会话密钥。');
      const wire = JSON.stringify({...versions, requestId: crypto.randomUUID(), ciphertext, envelopes, timed: timed || undefined});
      if (new TextEncoder().encode(wire).length > 64 * 1024) throw new EncryptionError('加密后的消息太长，请缩短后再发送。');
      const record: Delivery = {wire, grants, run: this.run};
      localStorage.setItem(this.deliveryKey(room), JSON.stringify(record));
    } catch (error) {
      this.rosters.delete(room);
      throw error;
    }
  }

  async sendPending(room: string) {
    const key = this.deliveryKey(room), saved = localStorage.getItem(key);
    if (saved === null) return;
    const {wire, run, grants}: Delivery = JSON.parse(saved);
    await this.api.sendJSON(roomPath(room) + '/messages', 'POST', wire);
    if (run === this.run) {
      for (const grant of grants) await this.acknowledge(grant);
    } else {
      this.rosters.delete(room);
    }
    localStorage.removeItem(key);
  }

  discardPending(room: string) {
    this.rosters.delete(room);
    localStorage.removeItem(this.deliveryKey(room));
  }

  async syncInbox(room: string) {
    const path = roomPath(room);
    const query = search({epoch: this.device.epoch});
    const batch = await this.api.get<{batchToken: string; events: (DeviceEvent & {messageId: string})[]}>(path + '/envelopes' + query);
    if (!batch.batchToken) return [];
    const available: {event: DeviceEvent; message: CipherMessage}[] = [];
    for (const {messageId, type, sender, content} of batch.events) {
      try {
        const message = await this.api.get<CipherMessage>(path + '/messages/' + encodeURIComponent(messageId) + query);
        available.push({event: {type, sender, content}, message});
      } catch (error) {
        if (!(error instanceof RequestError && error.status === 410 && error.message === 'encryption-message-expired')) throw error;
      }
    }
    if (available.length) await this.importEvents(available.map(item => item.event));
    const received: TextMessage[] = [];
    for (const {message} of available) {
      const item = await this.readMessage(room, message);
      if (item.body === undefined) {
        throw new EncryptionError('有待投递密钥尚无法验证，已保留在队列中以便重试。');
      }
      received.push(item);
    }
    await this.api.change(path + '/envelopes/ack', 'POST', {epoch: this.device.epoch, batchToken: batch.batchToken});
    return received;
  }

  history(room: string, after = '') {
    return this.api.get<History>(roomPath(room) + '/messages' + search({epoch: this.device.epoch, after}));
  }

  async readMessage(room: string, message: CipherMessage): Promise<TextMessage> {
    const own = message.sender === this.device.userId;
    if (!own || message.deviceId !== this.device.deviceId) {
      const sender = await this.machine.getDevice(new UserId(message.sender), new DeviceId(message.deviceId), 0);
      if (!sender?.isVerified()) return {id: message.id, own, sentAt: message.sentAt, expiresAt: message.expiresAt};
    }
    return readText(this.machine, room, message, this.device.userId);
  }

  async uploadBackup(backup: Backup) {
    await this.machine.enableBackupV1(backup.auth_data.public_key, backup.version);
    try {
      let count: number | undefined;
      for (let request; (request = await this.machine.backupRoomKeys());) {
        const result = await this.api.sendJSON<{count: number; etag: string}>(
          backupPath(backup.version) + '/keys' + search({epoch: this.device.epoch}), 'PUT', request.body);
        await this.acknowledge(request, result);
        count = result.count;
      }
      return count;
    } finally {
      await this.machine.disableBackup();
    }
  }

  async createBackup(recoveryKey: string) {
    const secret = parseRecoveryKey(recoveryKey);
    try {
      const {algorithm, publicKeyBase64} = secret.megolmV1PublicKey;
      const auth = {public_key: publicKeyBase64};
      const signatures: unknown = JSON.parse((await this.machine.sign(JSON.stringify(auth))).asJSON());
      const {version} = await this.api.change<{version: string}>('/backups', 'POST', {
        epoch: this.device.epoch, algorithm, auth_data: {...auth, signatures},
      });
      return {version, algorithm, epoch: this.device.epoch, userId: this.device.userId, auth_data: auth, writable: true};
    } finally { secret.free(); }
  }
}

async function readText(machine: OlmMachine, room: string, message: CipherMessage, ownId: string): Promise<TextMessage> {
  const text: TextMessage = {id: message.id, own: message.sender === ownId, sentAt: message.sentAt, expiresAt: message.expiresAt};
  const event = JSON.stringify({event_id: message.id, sender: message.sender, origin_server_ts: message.sentAt,
    type: 'm.room.encrypted', content: message.ciphertext});
  try {
    const result = await machine.decryptRoomEvent(event, new RoomId(room), new DecryptionSettings(TrustRequirement.Untrusted));
    const {type, content} = JSON.parse(result.event);
    if (type === 'm.room.message' && content?.msgtype === 'm.text' && typeof content.body === 'string') text.body = content.body;
  } catch { /* A history row can predate the device or first backed-up index. */ }
  return text;
}

function parseRecoveryKey(value: string) {
  try { return BackupDecryptionKey.fromBase64(value.trim()); }
  catch { throw new EncryptionError('恢复材料格式无效。'); }
}

export function newRecoveryKey() {
  const secret = BackupDecryptionKey.createRandomKey();
  try { return secret.toBase64(); }
  finally { secret.free(); }
}

export async function restoreHistory(api: EncryptionAPI, backup: Backup, room: string, value: string) {
  const secret = parseRecoveryKey(value);
  const sessions = new Map();
  const path = backupPath(backup.version) + roomPath(room);
  try {
    const {algorithm, publicKeyBase64} = secret.megolmV1PublicKey;
    if (algorithm !== backup.algorithm || publicKeyBase64 !== backup.auth_data.public_key) {
      throw new EncryptionError('恢复材料与所选备份版本不匹配。');
    }
    let after = '';
    do {
      const page = await api.get<BackupKeys>(path + '/keys' + search({after}));
      for (const [id, {session_data: data}] of Object.entries(page.sessions)) {
        const session = JSON.parse(secret.decryptV1(data.ephemeral, data.mac, data.ciphertext));
        sessions.set(id, {...session, room_id: room, session_id: id});
      }
      after = page.next;
    } while (after);
  } finally { secret.free(); }
  const reader = await OlmMachine.initialize(new UserId(backup.userId), new DeviceId(crypto.randomUUID()));
  try {
    await reader.importBackedUpRoomKeys(new Map([[new RoomId(room), sessions]]), () => {}, backup.version);
    const result: TextMessage[] = [];
    let after = '';
    do {
      const page = await api.get<History>(path + '/messages' + search({after}));
      for (const message of page.messages) result.push(await readText(reader, room, message, backup.userId));
      after = page.more ? page.messages.at(-1)?.id ?? '' : '';
    } while (after);
    return result;
  } finally { reader.close(); }
}
