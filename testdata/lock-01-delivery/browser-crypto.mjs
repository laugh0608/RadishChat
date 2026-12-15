import {
  CollectStrategy, DecryptionSettings, DeviceId, DeviceLists, EncryptionAlgorithm,
  EncryptionSettings, LocalTrust, OlmMachine, RequestType, RoomId, TrustRequirement,
  UserId, initAsync,
} from '@matrix-org/matrix-sdk-crypto-wasm';

const alice = '@alice:probe.invalid';
const bob = '@bob:probe.invalid';
const matrixRoom = '!private:probe.invalid';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

export async function startup(room) {
  await initAsync();
  const route = `/api/v1/lock01-probe/${room}`;
  let machine, device, resumed;

  const storage = name => `lock01-browser:${room}:${device}:${name}`;
  const readLocal = (name, empty = null) => JSON.parse(localStorage.getItem(storage(name))) ?? empty;
  const writeLocal = (name, value) => localStorage.setItem(storage(name), JSON.stringify(value));
  const syncState = () => readLocal('sync', { cursor: 0, deliveries: [] });

  async function request(path, body) {
    const response = await fetch(route + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body,
    });
    return { status: response.status, data: await response.json() };
  }

  async function ack(request, response) {
    await machine.markRequestAsSent(request.id, request.type, JSON.stringify(response));
  }

  async function open({ id, resume = false }) {
    device = id;
    resumed = resume;
    machine = await OlmMachine.initialize(new UserId(id === 'A1' ? alice : bob), new DeviceId(id),
      `lock01-browser-${id}`, 'synthetic-lock01-only');
    const fingerprint = machine.identityKeys.ed25519.toBase64();
    if (resume) return { fingerprint };
    const pending = (await machine.outgoingRequests()).find(item => item.type === RequestType.KeysUpload);
    check(pending, 'missing keys upload');
    const keys = JSON.parse(pending.body);
    await ack(pending, { one_time_key_counts: { signed_curve25519: Object.keys(keys.one_time_keys).length } });
    return { fingerprint, keys };
  }

  async function setPeer({ user, devices, trusted }) {
    await machine.updateTrackedUsers([new UserId(user)]);
    const query = (await machine.outgoingRequests()).find(item => item.type === RequestType.KeysQuery);
    check(query, 'missing keys query');
    const keys = Object.fromEntries(Object.entries(devices).map(([id, entry]) => [id, entry.keys.device_keys]));
    await ack(query, { device_keys: { [user]: keys }, failures: {} });
    const target = await machine.getDevice(new UserId(user), new DeviceId(trusted), 0);
    check(target?.ed25519Key?.toBase64() === devices[trusted].fingerprint, 'peer public key did not match');
    await target.setLocalTrust(LocalTrust.Verified);
  }

  async function claim(devices) {
    const pending = await machine.getMissingSessions([new UserId(bob)]);
    if (!pending) return;
    const ids = Object.keys(JSON.parse(pending.body).one_time_keys[bob]);
    const keys = Object.fromEntries(ids.map(id => {
      const key = Object.entries(devices[id].keys.one_time_keys)[0];
      return [id, Object.fromEntries([key])];
    }));
    await ack(pending, { one_time_keys: { [bob]: keys }, failures: {} });
  }

  async function share() {
    const settings = new EncryptionSettings();
    settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
    settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
    return machine.shareRoomKey(new RoomId(matrixRoom), [new UserId(bob)], settings);
  }

  async function pendingHash() {
    const pending = readLocal('pending');
    if (!pending) return null;
    const bytes = new TextEncoder().encode(pending.wire);
    const sum = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(sum), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function prepare({ message, requestId, devices }) {
    check(!readLocal('pending'), 'a send is still pending');
    const roster = await request('/devices');
    check(roster.status === 200, 'could not get the device list');
    const { senderVersion, peerVersion, devices: directory } = roster.data;
    check(directory.join(',') === 'B1,B3', 'unexpected device list');
    await claim(devices);
    const envelopes = [], grants = [], withheld = [];
    for (const outgoing of await share()) {
      const targets = JSON.parse(outgoing.body).messages[bob];
      check(outgoing.type === RequestType.ToDevice, 'unexpected SDK request');
      if (outgoing.event_type === 'm.room_key.withheld') {
        withheld.push(...Object.keys(targets));
        continue;
      }
      check(outgoing.event_type === 'm.room.encrypted', 'unexpected SDK event');
      grants.push({ id: outgoing.id, type: outgoing.type });
      for (const [target, payload] of Object.entries(targets)) envelopes.push({ target, payload });
    }
    check(envelopes.length === 1 && envelopes[0].target === 'B1', 'unconfirmed device got a key or trusted device missed one');
    const ciphertext = JSON.parse(await machine.encryptRoomEvent(new RoomId(matrixRoom), 'm.room.message',
      JSON.stringify({ msgtype: 'm.text', body: message })));
    const wire = JSON.stringify({ requestId, senderVersion, peerVersion, ciphertext, envelopes });
    writeLocal('pending', { wire, grants });
    return { hash: await pendingHash(), session: ciphertext.session_id, withheld };
  }

  async function recoverSDKState(pending) {
    const requests = (await share()).filter(item => item.event_type === 'm.room.encrypted');
    if (requests.length === 0) return { extraGrants: 0, rotated: false };
    const { envelopes } = JSON.parse(pending.wire);
    const sameID = requests.every(request => pending.grants.some(grant => grant.id === request.id));
    const samePayload = requests.every(request => {
      const targets = Object.entries(JSON.parse(request.body).messages[bob]);
      return targets.length === envelopes.length && targets.every(([id, payload]) =>
        envelopes.some(item => item.target === id && JSON.stringify(item.payload) === JSON.stringify(payload)));
    });
    // The receipt confirms the frozen payload. Discard newly prepared SDK work before the next message.
    const rotated = await machine.invalidateGroupSession(new RoomId(matrixRoom));
    check(rotated, 'could not discard the old outbound group session');
    return { extraGrants: requests.length, sameID, samePayload, rotated };
  }

  async function send({ loseConfirmation = false } = {}) {
    const pending = readLocal('pending');
    check(pending, 'no frozen delivery');
    let result;
    try {
      result = await request(loseConfirmation ? '/drop-confirmation' : '/send', pending.wire);
    } catch (error) {
      if (loseConfirmation && error instanceof TypeError) return { lost: true };
      throw error;
    }
    check(result.status === 200 || result.status === 201, `delivery returned HTTP ${result.status}`);
    for (const grant of pending.grants) await ack(grant, {});
    const recovery = resumed ? await recoverSDKState(pending) : null;
    resumed = false;
    localStorage.removeItem(storage('pending'));
    return { status: result.status, id: result.data.id, recovery };
  }

  async function pull({ interrupt = false } = {}) {
    const state = syncState();
    const result = await request(`/pull?after=${state.cursor}`);
    if (result.status !== 200) return { status: result.status, cursor: state.cursor };
    const [delivery] = result.data;
    if (!delivery) return { status: result.status, ...state };
    const sender = await machine.getDevice(new UserId(alice), new DeviceId('A1'), 0);
    check(sender?.isVerified(), 'sender trust missing');
    await machine.receiveSyncChanges(JSON.stringify([
      { type: 'm.room.encrypted', sender: alice, content: delivery.envelope },
    ]), new DeviceLists([], []), new Map(), new Set());
    const event = { type: 'm.room.encrypted', sender: alice, event_id: `$browser-${delivery.id}`,
      origin_server_ts: 0, content: delivery.ciphertext };
    const decrypted = await machine.decryptRoomEvent(JSON.stringify(event), new RoomId(matrixRoom),
      new DecryptionSettings(TrustRequirement.Untrusted));
    const message = JSON.parse(decrypted.event).content.body;
    if (interrupt) return { imported: delivery.id, cursor: state.cursor };
    const next = { cursor: delivery.id, deliveries: [...new Set([...state.deliveries, delivery.id])] };
    writeLocal('sync', next);
    return { status: result.status, message, ...next };
  }

  return { open, setPeer, prepare, send, pull, pendingHash, syncState };
}
