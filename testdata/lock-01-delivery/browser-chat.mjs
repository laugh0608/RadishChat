import {
  BackupDecryptionKey, CollectStrategy, DecryptionErrorCode, DecryptionSettings, DeviceId, DeviceLists, EncryptionAlgorithm,
  EncryptionSettings, OlmMachine, RequestType, RoomId, TrustRequirement, UserId,
  VerificationMethod, VerificationRequestPhase, initAsync,
} from '@matrix-org/matrix-sdk-crypto-wasm';

const root = '/api/v1/encryption';
const roomPath = id => `/rooms/${encodeURIComponent(id)}`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, data: response.status === 204 ? null : await response.json() };
}

async function ok(path, method, body) {
  const result = await request(root + path, method, body);
  check(result.status >= 200 && result.status < 300, `${method || 'GET'} ${path} returned ${result.status} ${result.data?.error || ''}`);
  return result.data;
}

export async function startup() {
  await initAsync();
  let device, machine, releaseLock, reopened = false;
  const verifications = new Map();
  // Browser profile storage is intentionally local to this host and device.
  const localKey = (room, name) => `lock01-chat:${device.deviceId}:${room}:${name}`;
  const read = (room, name) => JSON.parse(localStorage.getItem(localKey(room, name)));
  const save = (room, name, data) => localStorage.setItem(localKey(room, name), JSON.stringify(data));
  const remove = (room, name) => localStorage.removeItem(localKey(room, name));
  const claimableKeys = 'signed_curve25519';

  function claimBrowserDevice(id) {
    if (!navigator.locks) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      navigator.locks.request(`radishchat-encryption:${id}`, { ifAvailable: true }, async lock => {
        if (!lock) return resolve(false);
        const wait = new Promise(release => { releaseLock = release; });
        resolve(true);
        await wait;
      }).catch(reject);
    });
  }

  async function start({ username, password, register = false, activate = true } = {}) {
    if (username) {
      const result = await request(`/api/v1/${register ? 'register' : 'login'}`, 'POST', { username, password });
      check(result.status === (register ? 201 : 200), 'site enrollment or login failed');
    }
    const current = await request(`${root}/device`);
    reopened = current.status === 200;
    device = reopened ? current.data : await ok('/devices', 'POST', { password });
    if (!await claimBrowserDevice(device.deviceId)) return { blocked: true };
    try {
      machine = await OlmMachine.initialize(new UserId(device.userId), new DeviceId(device.deviceId),
        `radishchat-encryption:${device.deviceId}`, 'synthetic-chat-probe-only');
      machine.roomKeyRequestsEnabled = false;
      machine.roomKeyForwardingEnabled = false;
      await drain();
      if (!reopened && activate) await ok(`/devices/${device.deviceId}/activate`, 'POST');
      device = await ok('/device');
      return { ...device, fingerprint: machine.identityKeys.ed25519.toBase64() };
    } catch (error) {
      machine?.close();
      releaseLock();
      throw error;
    }
  }

  async function acknowledge(outgoing, result = {}) {
    await machine.markRequestAsSent(outgoing.id, outgoing.type, JSON.stringify(result));
  }

  async function dispatch(outgoing, room) {
    const packet = JSON.parse(outgoing.body);
    if (outgoing.type === RequestType.KeysUpload) {
      await acknowledge(outgoing, await ok('/keys/upload', 'POST', packet));
      return true;
    }
    if (!room) return false;
    if (outgoing.type === RequestType.KeysQuery) {
      const { peers } = await ok(`${roomPath(room)}/verification/devices`);
      const keys = {};
      for (const item of peers) (keys[item.userId] ??= {})[item.deviceId] = item.deviceKeys;
      await acknowledge(outgoing, { device_keys: keys, failures: {} });
      return true;
    }
    if (outgoing.type === RequestType.ToDevice && outgoing.event_type.startsWith('m.key.verification.')) {
      const devices = Object.values(packet.messages).flatMap(Object.entries);
      check(devices.length === 1, 'expected a directed SAS event');
      const [[deviceId, content]] = devices;
      await ok(`${roomPath(room)}/verification/events`, 'POST', { deviceId, type: outgoing.event_type, content });
      await acknowledge(outgoing);
      return true;
    }
    return false;
  }

  async function drain(room) {
    for (const item of await machine.outgoingRequests()) await dispatch(item, room);
  }

  async function importEvents(events, changed = []) {
    const { one_time_key_counts } = await ok('/device');
    await machine.receiveSyncChanges(JSON.stringify(events), new DeviceLists(changed.map(id => new UserId(id)), []),
      new Map(Object.entries(one_time_key_counts)));
  }

  async function track({ room, peer }) {
    await machine.updateTrackedUsers([new UserId(peer)]);
    await importEvents([], [peer]);
    await drain(room);
  }

  async function pullVerification({ room }) {
    const cursor = read(room, 'verificationAfter') ?? 0;
    const { events, after } = await ok(`${roomPath(room)}/verification/events?after=${cursor}`);
    await importEvents(events);
    await drain(room);
    save(room, 'verificationAfter', after);
    return events.length;
  }

  async function requestSas({ room, peer, peerDevice }) {
    const target = await machine.getDevice(new UserId(peer), new DeviceId(peerDevice), 0);
    const [flow, first] = target.requestVerification([VerificationMethod.SasV1]);
    verifications.set(`${peer}/${flow.flowId}`, flow);
    await dispatch(first, room);
    return flow.flowId;
  }

  function verification(peer, id) {
    const key = `${peer}/${id}`;
    let flow = verifications.get(key);
    if (!flow) {
      flow = machine.getVerificationRequest(new UserId(peer), id);
      if (flow) verifications.set(key, flow);
    }
    return flow;
  }

  function sasState({ peer, flowId }) {
    const flow = verification(peer, flowId);
    if (!flow) return null;
    const sas = flow.getVerification();
    return { phase: VerificationRequestPhase[flow.phase()], code: flow.cancelInfo?.cancelCode(),
      emoji: Array.from(sas?.emojiIndex() ?? []), confirmed: sas?.haveWeConfirmed() ?? false };
  }

  async function sasAction({ room, peer, flowId, action, compared }) {
    const flow = verification(peer, flowId);
    const sas = flow.getVerification();
    let outgoing;
    switch (action) {
      case 'ready': outgoing = [flow.acceptWithMethods([VerificationMethod.SasV1])]; break;
      case 'start': outgoing = [(await flow.startSas())?.[1]]; break;
      case 'accept': outgoing = [sas.accept()]; break;
      case 'cancel': outgoing = [flow.cancel()]; break;
      case 'compare': outgoing = same(Array.from(sas.emojiIndex()), compared) ? await sas.confirm() : [sas.cancelWithCode('m.mismatched_sas')]; break;
      default: throw new Error('unknown SAS action');
    }
    for (const item of outgoing) await dispatch(item, room);
    await drain(room);
  }

  async function confirmPair({ room, peer, peerDevice, flowId }) {
    check(sasState({ peer, flowId })?.phase === 'Done', 'SAS has not completed locally');
    const target = await machine.getDevice(new UserId(peer), new DeviceId(peerDevice), 0);
    check(target?.isVerified(), 'peer trust missing');
    return ok(`${roomPath(room)}/verification/${encodeURIComponent(flowId)}/confirm`, 'POST',
      { deviceId: peerDevice, fingerprint: target.ed25519Key.toBase64() });
  }

  async function prepare({ room, text, rotate = false }) {
    check(!read(room, 'pending'), 'waiting for confirmation of a previous send');
    const path = roomPath(room);
    const { device: current, peers: [peer] } = await ok(`${path}/devices`);
    check(peer, 'both devices must confirm the SAS before sending');
    const target = await machine.getDevice(new UserId(peer.userId), new DeviceId(peer.deviceId), 0);
    check(target?.isVerified() && target.ed25519Key.toBase64() === peer.deviceKeys.keys[`ed25519:${peer.deviceId}`], 'peer trust missing or changed');
    const roster = [current.epoch, current.version, peer.version, peer.deviceId];
    if (rotate || !same(read(room, 'roster'), roster)) {
      await machine.invalidateGroupSession(new RoomId(room));
      save(room, 'roster', roster);
    }
    const claim = await machine.getMissingSessions([new UserId(peer.userId)]);
    if (claim) {
      const wants = JSON.parse(claim.body).one_time_keys[peer.userId]?.[peer.deviceId];
      check(wants === claimableKeys, 'SDK did not request the paired device');
      const response = await ok(`${path}/keys/claim`, 'POST', { epoch: current.epoch, senderVersion: current.version,
        peerVersion: peer.version, one_time_keys: { [peer.userId]: { [peer.deviceId]: wants } } });
      check(response.one_time_keys[peer.userId]?.[peer.deviceId], 'paired device has no available keys');
      await acknowledge(claim, response);
    }
    const settings = new EncryptionSettings();
    settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
    settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
    const envelopes = [], grants = [];
    for (const outgoing of await machine.shareRoomKey(new RoomId(room), [new UserId(peer.userId)], settings)) {
      if (outgoing.event_type === 'm.room_key.withheld') continue;
      const payload = JSON.parse(outgoing.body).messages[peer.userId]?.[peer.deviceId];
      if (!payload) continue;
      envelopes.push({ target: peer.deviceId, payload });
      grants.push({ id: outgoing.id, type: outgoing.type });
    }
    const ciphertext = JSON.parse(await machine.encryptRoomEvent(new RoomId(room), 'm.room.message',
      JSON.stringify({ msgtype: 'm.text', body: text })));
    const wire = JSON.stringify({ epoch: current.epoch, requestId: crypto.randomUUID(), senderVersion: current.version,
      peerVersion: peer.version, ciphertext, envelopes });
    save(room, 'pending', { wire, grants });
    return { session: ciphertext.session_id, requestId: JSON.parse(wire).requestId, envelopeCount: envelopes.length };
  }

  async function send({ room }) {
    const pending = read(room, 'pending');
    check(pending, 'no frozen delivery');
    let response;
    try {
      response = await request(root + roomPath(room) + '/messages', 'POST', pending.wire);
    } catch (error) {
      if (error instanceof TypeError) return { lost: true };
      throw error;
    }
    if (response.status !== 200 && response.status !== 201) return response;
    for (const grant of pending.grants) await acknowledge(grant);
    if (reopened && pending.grants.length) {
      await machine.invalidateGroupSession(new RoomId(room));
    }
    reopened = false;
    remove(room, 'pending');
    return response;
  }

  async function history({ room, after }) {
    const data = await ok(`${roomPath(room)}/messages?${new URLSearchParams({ epoch: device.epoch, after: after ?? '' })}`);
    return data;
  }

  async function createBackup() {
    const secret = BackupDecryptionKey.createRandomKey();
    try {
      const { algorithm, publicKeyBase64 } = secret.megolmV1PublicKey;
      const auth = { public_key: publicKeyBase64 };
      auth.signatures = JSON.parse((await machine.sign(JSON.stringify(auth))).asJSON());
      const { version } = await ok('/backups', 'POST', { epoch: device.epoch, algorithm, auth_data: auth });
      await machine.enableBackupV1(publicKeyBase64, version);
      try {
        let count = 0;
        for (let outgoing; (outgoing = await machine.backupRoomKeys());) {
          const path = `/backups/${version}/keys?epoch=${device.epoch}`;
          const saved = await ok(path, 'PUT', outgoing.body);
          const replay = await ok(path, 'PUT', outgoing.body);
          check(same(saved, replay), 'backup upload retry changed the count or etag');
          await acknowledge(outgoing, saved);
          count = saved.count;
        }
        return { version, recoveryKey: secret.toBase64(), count };
      } finally {
        await machine.disableBackup();
      }
    } finally {
      secret.free();
    }
  }

  async function restoreHistory({ version, recoveryKey, room }) {
    const info = (await ok('/backups')).find(item => item.version === version);
    if (!info) return { reason: 'backup-unavailable' };
    const secret = recoveryKey ? BackupDecryptionKey.fromBase64(recoveryKey) : BackupDecryptionKey.createRandomKey();
    try {
      const { algorithm, publicKeyBase64 } = secret.megolmV1PublicKey;
      if (info.algorithm !== algorithm || info.auth_data.public_key !== publicKeyBase64) {
        return { reason: 'backup-key-mismatch' };
      }
      const path = `/backups/${version}${roomPath(room)}`;
      const sessions = new Map();
      let after = '';
      do {
        const page = await ok(`${path}/keys?${new URLSearchParams({ after })}`);
        for (const [id, { session_data: data }] of Object.entries(page.sessions)) {
          const session = JSON.parse(secret.decryptV1(data.ephemeral, data.mac, data.ciphertext));
          sessions.set(id, { ...session, room_id: room, session_id: id });
        }
        after = page.next;
      } while (after);
      // Recovery has its own memory-only store and never grants live trust to a device.
      const reader = await OlmMachine.initialize(new UserId(info.userId), new DeviceId(crypto.randomUUID()));
      try {
        const result = await reader.importBackedUpRoomKeys(new Map([[new RoomId(room), sessions]]), () => {}, version);
        const messages = [];
        after = '';
        do {
          const page = await ok(`${path}/messages?${new URLSearchParams({ after })}`);
          for (const message of page.messages) {
            try {
              messages.push({ id: message.id, body: await decryptMessage(reader, room, message) });
            } catch (error) {
              if (![DecryptionErrorCode.MissingRoomKey, DecryptionErrorCode.UnknownMessageIndex].includes(error.code)) throw error;
              messages.push({ id: message.id, unavailable: true });
            }
          }
          after = page.more ? page.messages.at(-1).id : '';
        } while (after);
        return { imported: result.importedCount, messages };
      } finally {
        reader.close();
      }
    } finally {
      secret.free();
    }
  }

  async function decryptMessage(reader, room, message) {
    const event = { event_id: message.id, sender: message.sender, origin_server_ts: message.sentAt,
      type: 'm.room.encrypted', content: message.ciphertext };
    const clear = await reader.decryptRoomEvent(JSON.stringify(event), new RoomId(room), new DecryptionSettings(TrustRequirement.Untrusted));
    return JSON.parse(clear.event).content.body;
  }

  async function decrypt({ room, message }) {
    if (message.deviceId !== device.deviceId || message.sender !== device.userId) {
      const sender = await machine.getDevice(new UserId(message.sender), new DeviceId(message.deviceId), 0);
      check(sender?.isVerified(), 'sender device is not verified locally');
    }
    return decryptMessage(machine, room, message);
  }

  async function inbox({ room, interrupt = false }) {
    const path = roomPath(room);
    const result = await request(`${root}${path}/envelopes?epoch=${device.epoch}`);
    if (result.status !== 200) return { status: result.status };
    const { batchToken, events } = result.data;
    if (!events.length) return { status: 200, count: 0 };
    await importEvents(events.map(({ type, sender, content }) => ({ type, sender, content })));
    const remaining = new Set(events.map(event => event.messageId));
    let after = '';
    while (remaining.size) {
      const page = await history({ room, after });
      for (const message of page.messages) {
        if (remaining.has(message.id)) {
          await decrypt({ room, message });
          remaining.delete(message.id);
        }
      }
      if (!page.more) break;
      after = page.messages.at(-1).id;
    }
    check(remaining.size === 0, 'cannot verify imported keys against ciphertext');
    if (!interrupt) await ackInbox({ room, batchToken });
    return { status: 200, batchToken, count: events.length };
  }

  async function ackInbox({ room, batchToken }) {
    return ok(`${roomPath(room)}/envelopes/ack`, 'POST', { epoch: device.epoch, batchToken });
  }

  async function missingKey(input) {
    try {
      await decrypt(input);
      return false;
    } catch (error) {
      if (error.code === DecryptionErrorCode.MissingRoomKey) return true;
      throw error;
    }
  }

  return { start, track, pullVerification, requestSas, sasAction, sasState, confirmPair, prepare, send, history, decrypt,
    inbox, ackInbox, missingKey, createBackup, restoreHistory,
    create: username => ok('/rooms/direct', 'POST', { username }), rooms: () => ok('/rooms'),
    activate: id => ok(`/devices/${id}/activate`, 'POST'), revoke: id => ok(`/devices/${id}`, 'DELETE'),
    pending: room => read(room, 'pending')?.wire, discard: room => remove(room, 'pending') };
}
