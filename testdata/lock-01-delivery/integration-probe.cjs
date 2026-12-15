const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const {
  CollectStrategy, DecryptionErrorCode, DecryptionSettings, DeviceId, DeviceLists,
  EncryptionAlgorithm, EncryptionSettings, LocalTrust, OlmMachine, RequestType,
  RoomId, TrustRequirement, UserId, initAsync,
} = require('@matrix-org/matrix-sdk-crypto-wasm');

const { origin, room, cookies, scenario } = JSON.parse(readFileSync(0, 'utf8'));
const aliceId = '@alice:probe.invalid';
const bobId = '@bob:probe.invalid';
const roomId = '!private:probe.invalid';
const route = `${origin}/api/v1/lock01-probe/${room}`;

async function request(device, method, url, body, extraHeaders = {}) {
  const headers = { Origin: origin, ...extraHeaders };
  if (device) headers.Cookie = cookies[device];
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(url, { method, headers, body, signal: AbortSignal.timeout(5000) });
}

async function call(device, method, url, status, body, headers) {
  const response = await request(device, method, url, body, headers);
  const text = await response.text();
  assert.equal(response.status, status, `${device} ${method} ${new URL(url).pathname}`);
  return text ? JSON.parse(text) : undefined;
}

async function acknowledge(machine, request, response) {
  await machine.markRequestAsSent(request.id, request.type, JSON.stringify(response));
}

async function upload(machine) {
  const request = (await machine.outgoingRequests()).find(item => item.type === RequestType.KeysUpload);
  assert.ok(request);
  const keys = JSON.parse(request.body);
  await acknowledge(machine, request, {
    one_time_key_counts: { signed_curve25519: Object.keys(keys.one_time_keys).length },
  });
  return keys;
}

async function applyDirectory(alice, peers, roster, refresh = false) {
  if (refresh) {
    await alice.receiveSyncChanges('[]', new DeviceLists([new UserId(bobId)], []), new Map(), new Set());
  } else {
    await alice.updateTrackedUsers([new UserId(bobId)]);
  }
  const query = (await alice.outgoingRequests()).find(item => item.type === RequestType.KeysQuery);
  assert.ok(query);
  const deviceKeys = Object.fromEntries(roster.devices.map(id => [id, peers[id].keys.device_keys]));
  await acknowledge(alice, query, { device_keys: { [bobId]: deviceKeys }, failures: {} });
  for (const id of roster.devices.filter(id => id !== 'B3')) {
    const target = await alice.getDevice(new UserId(bobId), new DeviceId(id), 0);
    assert.equal(target.ed25519Key.toBase64(), peers[id].machine.identityKeys.ed25519.toBase64());
    await target.setLocalTrust(LocalTrust.Verified);
  }
}

async function claimSessions(alice, peers) {
  const claim = await alice.getMissingSessions([new UserId(bobId)]);
  if (!claim) return;
  const ids = Object.keys(JSON.parse(claim.body).one_time_keys[bobId]);
  const oneTimeKeys = Object.fromEntries(ids.map(id => {
    const key = peers[id].oneTimeKeys.shift();
    assert.ok(key);
    return [id, Object.fromEntries([key])];
  }));
  await acknowledge(alice, claim, { one_time_keys: { [bobId]: oneTimeKeys }, failures: {} });
}

async function prepare(alice, peers, roster, requestId, targets) {
  await claimSessions(alice, peers);
  const settings = new EncryptionSettings();
  settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
  settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
  const requests = await alice.shareRoomKey(new RoomId(roomId), [new UserId(bobId)], settings);
  const grants = [];
  const envelopes = [];
  const withheldTargets = [];
  for (const request of requests) {
    assert.equal(request.type, RequestType.ToDevice);
    const { messages } = JSON.parse(request.body);
    assert.deepEqual(Object.keys(messages), [bobId]);
    if (request.event_type === 'm.room_key.withheld') {
      // This event reports withholding. It carries no room key and has no probe endpoint.
      const devices = Object.keys(messages[bobId]);
      assert.deepEqual(devices, ['B3']);
      withheldTargets.push(...devices);
      continue;
    }
    assert.equal(request.event_type, 'm.room.encrypted');
    grants.push(request);
    for (const [target, payload] of Object.entries(messages[bobId])) envelopes.push({ target, payload });
  }
  envelopes.sort((a, b) => a.target.localeCompare(b.target));
  assert.deepEqual(envelopes.map(item => item.target), targets);

  const message = `SYNTHETIC_LOCK01 ${requestId}`;
  const ciphertext = JSON.parse(await alice.encryptRoomEvent(new RoomId(roomId), 'm.room.message',
    JSON.stringify({ msgtype: 'm.text', body: message })));
  assert.equal(typeof ciphertext.ciphertext, 'string');
  const { senderVersion, peerVersion } = roster;
  const payload = { requestId, senderVersion, peerVersion, ciphertext, envelopes };
  return { message, grants, withheldTargets, payload, wire: JSON.stringify(payload) };
}

function decrypt(machine, delivery) {
  const event = {
    type: 'm.room.encrypted', sender: aliceId, event_id: `$probe-${delivery.id}`,
    origin_server_ts: 0, content: delivery.ciphertext,
  };
  return machine.decryptRoomEvent(JSON.stringify(event), new RoomId(roomId),
    new DecryptionSettings(TrustRequirement.Untrusted));
}

async function verifyDelivery(machine, device, delivery, prepared, receipt) {
  assert.equal(delivery.id, receipt.id);
  assert.deepEqual(delivery.ciphertext, prepared.payload.ciphertext);
  assert.deepEqual(delivery.envelope, prepared.payload.envelopes.find(item => item.target === device).payload);
  await machine.receiveSyncChanges(JSON.stringify([
    { type: 'm.room.encrypted', sender: aliceId, content: delivery.envelope },
  ]), new DeviceLists([], []), new Map(), new Set());
  const result = await decrypt(machine, delivery);
  assert.equal(JSON.parse(result.event).content.body, prepared.message);
}

async function main() {
  await initAsync();
  const machines = [];
  async function device(user, id) {
    const machine = await OlmMachine.initialize(new UserId(user), new DeviceId(id));
    machines.push(machine);
    return machine;
  }

  try {
    const alice = await device(aliceId, 'A1');
    await upload(alice);
    const peers = {};
    for (const id of ['B1', 'B2', 'B3']) {
      const machine = await device(bobId, id);
      const keys = await upload(machine);
      peers[id] = { machine, keys, oneTimeKeys: Object.entries(keys.one_time_keys) };
    }

    const directory = () => call('A1', 'GET', `${route}/devices`, 200);
    const pull = (id, status = 200) => call(id, 'GET', `${route}/pull`, status);
    const revoke = () => call('B1', 'DELETE', `${route}/devices/B2`, 204);
    async function send(prepared, status) {
      const result = await call('A1', 'POST', `${route}/send`, status, prepared.wire);
      if (status === 200 || status === 201) {
        for (const grant of prepared.grants) await acknowledge(alice, grant, {});
      }
      return result;
    }

    const roster = await directory();
    assert.deepEqual(roster, { senderVersion: 1, peerVersion: 1, devices: ['B1', 'B2', 'B3'] });
    await applyDirectory(alice, peers, roster);
    const original = await prepare(alice, peers, roster, 'original', ['B1', 'B2']);
    assert.deepEqual(original.withheldTargets, ['B3']);

    switch (scenario) {
      case 'delivery': {
        const staleSender = { ...original.payload, senderVersion: 0 };
        assert.deepEqual(await call('A1', 'POST', `${route}/send`, 409, JSON.stringify(staleSender)),
          { error: 'device-list-changed' });
        const receipt = await send(original, 201);
        const history = await pull('B1');
        assert.equal(history.length, 1);
        await verifyDelivery(peers.B1.machine, 'B1', history[0], original, receipt);
        assert.equal((await call('B3', 'GET', `${origin}/api/v1/me`, 200)).username, 'bob');
        assert.deepEqual(await pull('B3', 403), { error: 'device-ineligible' });
        await pull(null, 401);
        await call('B1', 'GET', `${route}/pull`, 404, undefined, { 'X-RadishChat-Membership': 'invalid' });
        break;
      }
      case 'revoke_before_send': {
        const receipt = await send(original, 201);
        const before = await pull('B2');
        assert.equal(before.length, 1);
        await verifyDelivery(peers.B2.machine, 'B2', before[0], original, receipt);
        const queued = await prepare(alice, peers, roster, 'queued', []);
        await revoke();
        assert.deepEqual(await send(queued, 409), { error: 'device-list-changed' });
        assert.deepEqual(await pull('B2', 403), { error: 'device-ineligible' });

        const freshRoster = await directory();
        assert.deepEqual(freshRoster, { senderVersion: 1, peerVersion: 2, devices: ['B1', 'B3'] });
        const revokedTarget = { ...original.payload, requestId: 'revoked-target', peerVersion: freshRoster.peerVersion };
        assert.deepEqual(await call('A1', 'POST', `${route}/send`, 403, JSON.stringify(revokedTarget)),
          { error: 'device-ineligible' });
        await applyDirectory(alice, peers, freshRoster, true);
        await alice.invalidateGroupSession(new RoomId(roomId));
        const fresh = await prepare(alice, peers, freshRoster, 'rekeyed', ['B1']);
        assert.notEqual(fresh.payload.ciphertext.session_id, original.payload.ciphertext.session_id);
        const after = await send(fresh, 201);
        const history = await pull('B1');
        assert.equal(history.length, 2);
        await verifyDelivery(peers.B1.machine, 'B1', history[1], fresh, after);
        await assert.rejects(decrypt(peers.B2.machine, history[1]),
          error => error.code === DecryptionErrorCode.MissingRoomKey);
        break;
      }
      case 'send_before_revoke': {
        const receipt = await send(original, 201);
        assert.equal((await pull('B2'))[0].id, receipt.id);
        await revoke();
        assert.deepEqual(await pull('B2', 403), { error: 'device-ineligible' });
        const remaining = await pull('B1');
        assert.equal(remaining.length, 1);
        await verifyDelivery(peers.B1.machine, 'B1', remaining[0], original, receipt);
        break;
      }
      case 'partial_write_rollback':
        await send(original, 500);
        assert.deepEqual(await pull('B1'), []);
        assert.deepEqual(await pull('B2'), []);
        break;
      case 'lost_confirmation': {
        await assert.rejects(request('A1', 'POST', `${route}/drop-confirmation`, original.wire),
          error => error.cause?.code === 'UND_ERR_SOCKET');
        const [committed] = await pull('B1');
        assert.ok(committed);
        await revoke();
        const retry = await send(original, 200);
        assert.deepEqual(retry, { id: committed.id });
        const altered = { ...original.payload, envelopes: original.payload.envelopes.slice(0, 1) };
        await call('A1', 'POST', `${route}/send`, 409, JSON.stringify(altered));
        const remaining = await pull('B1');
        assert.equal(remaining.length, 1);
        await verifyDelivery(peers.B1.machine, 'B1', remaining[0], original, retry);
        assert.deepEqual(await pull('B2', 403), { error: 'device-ineligible' });
        break;
      }
      default:
        assert.fail(`Unknown scenario: ${scenario}`);
    }
    console.log(`${scenario}: Matrix WASM / Go HTTP / SQLite passed`);
  } finally {
    for (const machine of machines.reverse()) machine.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
