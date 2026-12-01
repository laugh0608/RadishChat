import {
  BackupDecryptionKey, CollectStrategy, DecryptionErrorCode, DecryptionSettings, DeviceId, DeviceLists, EncryptionAlgorithm,
  EncryptionSettings, LocalTrust, OlmMachine, RequestType, RoomId, TrustRequirement, UserId,
  VerificationMethod, VerificationRequestPhase, initAsync,
} from '/sdk/index.mjs';

await initAsync();
const path = '/_matrix/client/v3';
const password = 'Lock01SyntheticPassword2026';
const encode = encodeURIComponent;
let mode, token, userId, machine, since;

async function call(method, suffix, body, deviceRevision) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (token) headers.set('Authorization', 'Bearer ' + token);
  if (deviceRevision !== undefined) headers.set('X-Probe-Device-Revision', String(deviceRevision));
  const response = await fetch('/' + mode + path + suffix, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

async function ok(method, suffix, body, deviceRevision) {
  const response = await call(method, suffix, body, deviceRevision);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(method + ' ' + suffix + ' -> ' + response.status + ' ' + (response.data.errcode || ''));
  }
  return response.data;
}

async function revision() {
  if (mode !== 'fixture') return undefined;
  return (await ok('GET', '/revision')).revision;
}

async function complete(request, deviceRevision) {
  let method = 'POST';
  let endpoint;
  if (request.type === RequestType.KeysUpload) endpoint = '/keys/upload';
  else if (request.type === RequestType.KeysQuery) endpoint = '/keys/query';
  else if (request.type === RequestType.KeysClaim) endpoint = '/keys/claim';
  else if (request.type === RequestType.KeysBackup) {
    method = 'PUT';
    endpoint = '/room_keys/keys?version=' + encode(request.version);
  }
  else if (request.type === RequestType.ToDevice) {
    method = 'PUT';
    endpoint = '/sendToDevice/' + encode(request.event_type) + '/' + encode(request.txn_id);
  } else throw new Error('Unexpected request type: ' + RequestType[request.type]);
  const response = await ok(method, endpoint, JSON.parse(request.body), deviceRevision);
  await machine.markRequestAsSent(request.id, request.type, JSON.stringify(response));
}

async function drain() {
  for (let i = 0; i < 6; i += 1) {
    const requests = await machine.outgoingRequests();
    if (requests.length === 0) return;
    for (const request of requests) await complete(request, await revision());
  }
  throw new Error('Outgoing request queue did not settle');
}

async function start({ backend, username, device, register, forwardHistory }) {
  if (!['reference', 'fixture'].includes(backend)) throw new Error('Invalid probe backend');
  mode = backend;
  let account;
  if (register) {
    const data = { username, password, device_id: device, auth: { type: 'm.login.dummy' } };
    const response = await call('POST', '/register', data);
    if (response.status === 401 && response.data.session) {
      data.auth.session = response.data.session;
      account = await ok('POST', '/register', data);
    } else if (response.status === 200) {
      account = response.data;
    } else throw new Error('Register -> ' + response.status + ' ' + (response.data.errcode || ''));
  } else {
    account = await ok('POST', '/login', {
      type: 'm.login.password', identifier: { type: 'm.id.user', user: username },
      password, device_id: device,
    });
  }
  token = account.access_token;
  userId = account.user_id;
  machine = await OlmMachine.initialize(new UserId(userId), new DeviceId(device), 'lock01-delivery-probe',
                                        'synthetic-lock01-store-only');
  if (forwardHistory === false) {
    machine.roomKeyRequestsEnabled = false;
    machine.roomKeyForwardingEnabled = false;
  }
  await drain();
  return { userId, device, fingerprint: machine.identityKeys.ed25519.toBase64() };
}

async function track({ users }) {
  await machine.updateTrackedUsers(users.map(user => new UserId(user)));
  await drain();
}

async function pull({ roomId } = {}) {
  const query = new URLSearchParams({ timeout: '0' });
  if (since) query.set('since', since);
  const data = await ok('GET', '/sync?' + query.toString());
  const updates = data.device_lists || {};
  const makeIds = (list) => (list || []).map(id => new UserId(id));
  const deviceMessages = data.to_device?.events || [];
  await machine.receiveSyncChanges(JSON.stringify(deviceMessages),
    new DeviceLists(makeIds(updates.changed), makeIds(updates.left)),
    new Map(Object.entries(data.device_one_time_keys_count || {})),
    new Set(data.device_unused_fallback_key_types || []));
  since = data.next_batch;
  await drain();
  return {
    encryptedDeviceMessages: deviceMessages.filter(event => event.type === 'm.room.encrypted').length,
    changedUsers: updates.changed || [],
    timeline: (data.rooms?.join?.[roomId]?.timeline?.events || []).filter(event => event.type === 'm.room.encrypted'),
  };
}

async function confirm({ peer, device, fingerprint }) {
  const target = await machine.getDevice(new UserId(peer), new DeviceId(device), 0);
  if (!target || target.isDeleted() || target.ed25519Key?.toBase64() !== fingerprint) return false;
  await target.setLocalTrust(LocalTrust.Verified);
  return target.isVerified();
}

async function isTrusted({ peer, device }) {
  const target = await machine.getDevice(new UserId(peer), new DeviceId(device), 0);
  return !!target && !target.isDeleted() && target.isVerified();
}

async function requestSas({ peer, device }) {
  const target = await machine.getDevice(new UserId(peer), new DeviceId(device), 0);
  if (!target || target.isDeleted()) throw new Error('Verification device unavailable');
  const [flow, outgoing] = target.requestVerification([VerificationMethod.SasV1]);
  await complete(outgoing, await revision());
  return flow.flowId;
}

function sasState({ peer, flowId }) {
  const flow = machine.getVerificationRequest(new UserId(peer), flowId);
  if (!flow) return null;
  const sas = flow.getVerification();
  return {
    phase: VerificationRequestPhase[flow.phase()],
    device: flow.otherDeviceId?.toString(),
    code: flow.cancelInfo?.cancelCode(),
    emoji: Array.from(sas?.emojiIndex() ?? []),
    decimals: Array.from(sas?.decimals() ?? []),
    confirmedHere: sas?.haveWeConfirmed() ?? false,
  };
}

async function sasAction({ peer, flowId, action, comparedEmoji }) {
  const flow = machine.getVerificationRequest(new UserId(peer), flowId);
  if (!flow) throw new Error('Verification request unavailable');
  const sas = flow.getVerification();
  let outgoing;
  switch (action) {
    case 'ready': outgoing = [flow.acceptWithMethods([VerificationMethod.SasV1])]; break;
    case 'start': outgoing = [(await flow.startSas())?.[1]]; break;
    case 'accept': outgoing = [sas?.accept()]; break;
    case 'cancel': outgoing = [flow.cancel()]; break;
    case 'compare': {
      const ownEmoji = sas?.emojiIndex();
      if (!ownEmoji || comparedEmoji?.length !== ownEmoji.length) throw new Error('SAS codes unavailable');
      outgoing = ownEmoji.every((item, index) => item === comparedEmoji[index]) ?
        await sas.confirm() : [sas.cancelWithCode('m.mismatched_sas')];
      break;
    }
    default: throw new Error('Unknown SAS action: ' + action);
  }
  for (const request of outgoing) {
    if (!request) throw new Error('SDK did not issue a request for ' + action);
    await complete(request, await revision());
  }
}

async function build({ roomId, peer, permittedDevice, message, rotate = false }) {
  if (!await isTrusted({ peer, device: permittedDevice })) return { held: true };
  const deviceRevision = await revision();
  if (rotate) await machine.invalidateGroupSession(new RoomId(roomId));
  const claim = await machine.getMissingSessions([new UserId(peer)]);
  if (claim) await complete(claim, deviceRevision);
  const settings = new EncryptionSettings();
  settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
  settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
  const grants = await machine.shareRoomKey(new RoomId(roomId), [new UserId(peer)], settings);
  for (const request of grants) await complete(request, deviceRevision);
  const content = JSON.parse(await machine.encryptRoomEvent(new RoomId(roomId), 'm.room.message',
                                             JSON.stringify({ msgtype: 'm.text', body: message })));
  return { held: false, content, deviceRevision };
}

async function send({ roomId, prepared, transaction }) {
  return call('PUT', '/rooms/' + encode(roomId) + '/send/m.room.encrypted/' + encode(transaction),
              prepared.content, prepared.deviceRevision);
}

async function read({ roomId, event, sender, device }) {
  if (event.sender !== sender || !await isTrusted({ peer: sender, device })) return { readable: false, reason: 'trust' };
  return decrypt({ roomId, event });
}

async function decrypt({ roomId, event }) {
  try {
    const decoded = await machine.decryptRoomEvent(JSON.stringify(event), new RoomId(roomId),
      new DecryptionSettings(TrustRequirement.Untrusted));
    return { readable: true, body: JSON.parse(decoded.event).content.body };
  } catch (error) {
    const hint = String(error.message || error);
    return { readable: false, reason: hint.slice(0, 230), missingKey: error.code === DecryptionErrorCode.MissingRoomKey };
  }
}

async function createBackup() {
  const secret = BackupDecryptionKey.createRandomKey();
  const { algorithm, publicKeyBase64 } = secret.megolmV1PublicKey;
  const authData = { public_key: publicKeyBase64 };
  const signatures = await machine.sign(JSON.stringify(authData));
  authData.signatures = JSON.parse(signatures.asJSON());
  const { version } = await ok('POST', '/room_keys/version', { algorithm, auth_data: authData });
  await machine.enableBackupV1(publicKeyBase64, version);
  const request = await machine.backupRoomKeys();
  if (!request) throw new Error('No session keys are available to back up');
  await complete(request);
  if (await machine.backupRoomKeys()) throw new Error('Expected one backup batch');
  await machine.disableBackup();
  return { version, recoveryKey: secret.toBase64() };
}

async function backupSessions(roomId, version) {
  const { sessions } = await ok('GET', '/room_keys/keys/' + encode(roomId) + '?version=' + encode(version));
  for (const { session_data: data } of Object.values(sessions)) {
    if (Object.keys(data).sort().join(',') !== 'ciphertext,ephemeral,mac' ||
        !Object.values(data).every(value => typeof value === 'string' && value.length > 0)) {
      throw new Error('Unexpected encrypted backup envelope');
    }
  }
  return Object.entries(sessions);
}

async function inspectBackup({ roomId }) {
  const { version } = await ok('GET', '/room_keys/version');
  const entries = await backupSessions(roomId, version);
  return { version, sessions: entries.map(([id]) => id) };
}

async function restoreBackup({ roomId, recoveryKey }) {
  const info = await ok('GET', '/room_keys/version');
  const secret = BackupDecryptionKey.fromBase64(recoveryKey);
  const { algorithm, publicKeyBase64 } = secret.megolmV1PublicKey;
  if (info.algorithm !== algorithm || info.auth_data?.public_key !== publicKeyBase64) {
    return { importedCount: 0, reason: 'backup-key-mismatch' };
  }
  const sessions = new Map();
  for (const [id, { session_data: data }] of await backupSessions(roomId, info.version)) {
    const session = JSON.parse(secret.decryptV1(data.ephemeral, data.mac, data.ciphertext));
    // Matrix backup responses carry the room and session IDs outside the encrypted key data.
    sessions.set(id, { ...session, room_id: roomId, session_id: id });
  }
  const result = await machine.importBackedUpRoomKeys(new Map([[new RoomId(roomId), sessions]]),
    () => {}, info.version);
  return { importedCount: result.importedCount, totalCount: result.totalCount };
}

async function createRoom({ peer }) {
  const data = await ok('POST', '/createRoom', {
    invite: [peer], preset: 'trusted_private_chat', is_direct: true, creation_content: { 'm.federate': false },
    initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
  });
  return data.room_id;
}

async function remove({ device }) {
  const challenge = { type: 'm.login.password', identifier: { type: 'm.id.user', user: userId }, password };
  let response = await call('POST', '/delete_devices', { devices: [device], auth: challenge });
  if (response.status === 401 && response.data.session) {
    response = await call('POST', '/delete_devices', { devices: [device], auth: { ...challenge, session: response.data.session } });
  }
  return response.status;
}

window.probe = {
  start, track, pull, confirm, isTrusted, build, send, read, createRoom, remove,
  requestSas, sasAction, sasState, decrypt, createBackup, inspectBackup, restoreBackup,
  testRecoveryKey: () => BackupDecryptionKey.createRandomKey().toBase64(),
  join: ({ roomId }) => ok('POST', '/join/' + encode(roomId), {}),
  status: async () => (await call('GET', '/sync?timeout=0')).status,
  history: ({ roomId }) => ok('GET', '/rooms/' + encode(roomId) + '/messages?dir=b&limit=20'),
  close: () => machine.close(),
};
