const assert = require('node:assert/strict');
const {
  CollectStrategy, DecryptionSettings, DeviceId, DeviceLists, EncryptionAlgorithm, EncryptionSettings,
  LocalTrust, OlmMachine, RequestType, RoomId, TrustRequirement, UserId, initAsync,
} = require('@matrix-org/matrix-sdk-crypto-wasm');

async function upload(machine) {
  const request = (await machine.outgoingRequests()).find(item => item.type === RequestType.KeysUpload);
  assert.ok(request);
  const body = JSON.parse(request.body);
  await machine.markRequestAsSent(request.id, request.type,
    JSON.stringify({ one_time_key_counts: { signed_curve25519: Object.keys(body.one_time_keys).length } }));
  return body;
}

async function main() {
  await initAsync();
  const aliceId = '@alice:probe.invalid';
  const bobId = '@bob:probe.invalid';
  const roomId = '!private:probe.invalid';
  const alice = await OlmMachine.initialize(new UserId(aliceId), new DeviceId('ALICE'));
  const bob = await OlmMachine.initialize(new UserId(bobId), new DeviceId('BOB'));
  try {
    await upload(alice);
    const bobKeys = await upload(bob);
    await alice.updateTrackedUsers([new UserId(bobId)]);
    const query = (await alice.outgoingRequests()).find(request => request.type === RequestType.KeysQuery);
    assert.ok(query);
    await alice.markRequestAsSent(query.id, query.type,
      JSON.stringify({ device_keys: { [bobId]: { BOB: bobKeys.device_keys } }, failures: {} }));
    const target = await alice.getDevice(new UserId(bobId), new DeviceId('BOB'), 0);
    assert.equal(target.ed25519Key.toBase64(), bob.identityKeys.ed25519.toBase64());
    await target.setLocalTrust(LocalTrust.Verified);

    const claim = await alice.getMissingSessions([new UserId(bobId)]);
    assert.ok(claim);
    const [[keyId, key]] = Object.entries(bobKeys.one_time_keys);
    await alice.markRequestAsSent(claim.id, claim.type,
      JSON.stringify({ one_time_keys: { [bobId]: { BOB: { [keyId]: key } } }, failures: {} }));
    const settings = new EncryptionSettings();
    settings.algorithm = EncryptionAlgorithm.MegolmV1AesSha2;
    settings.sharingStrategy = CollectStrategy.onlyTrustedDevices();
    const [grant, ...otherGrants] = await alice.shareRoomKey(new RoomId(roomId), [new UserId(bobId)], settings);
    assert.equal(otherGrants.length, 0);
    assert.equal(grant.type, RequestType.ToDevice);
    assert.equal(grant.event_type, 'm.room.encrypted');

    const body = 'SYNTHETIC_PREPARE_BEFORE_ACK';
    const content = JSON.parse(await alice.encryptRoomEvent(new RoomId(roomId), 'm.room.message',
      JSON.stringify({ msgtype: 'm.text', body })));
    assert.equal(typeof content.ciphertext, 'string');
    assert.ok(!(await alice.outgoingRequests()).some(request => request.id === grant.id));
    const pending = (await alice.shareRoomKey(new RoomId(roomId), [new UserId(bobId)], settings))
      .find(request => request.id === grant.id);
    assert.ok(pending);
    assert.deepEqual(JSON.parse(pending.body), JSON.parse(grant.body));
    await alice.markRequestAsSent(grant.id, grant.type, '{}');
    assert.ok(!(await alice.shareRoomKey(new RoomId(roomId), [new UserId(bobId)], settings))
      .some(request => request.id === grant.id));

    const message = JSON.parse(grant.body).messages[bobId].BOB;
    await bob.receiveSyncChanges(JSON.stringify([{ type: grant.event_type, sender: aliceId, content: message }]),
      new DeviceLists([], []), new Map(), new Set());
    const event = { type: 'm.room.encrypted', sender: aliceId, event_id: '$synthetic', origin_server_ts: 0, content };
    const decoded = await bob.decryptRoomEvent(JSON.stringify(event), new RoomId(roomId),
      new DecryptionSettings(TrustRequirement.Untrusted));
    assert.equal(JSON.parse(decoded.event).content.body, body);
    console.log('Prepared ciphertext before acknowledgement; recovered pending grant and decrypted after delivery.');
  } finally {
    alice.close();
    bob.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
