const assert = require('node:assert/strict');
const sdk = require('@matrix-org/matrix-sdk-crypto-wasm');

async function main() {
  const {createSDK, ids, matrixRoom} = await import('./sdk-fixture.mjs');
  await sdk.initAsync();
  const keys = {}, oneTimeKeys = {}, devices = {};
  const directory = users => Object.fromEntries(users.map(user => [user,
    Object.fromEntries(Object.keys(ids).filter(id => ids[id] === user).map(id => [id, keys[id]])),
  ]));
  const open = createSDK(sdk, directory, device => oneTimeKeys[device].shift());
  let nextID = 0;

  async function useSession(sender, targets, text) {
    const prepared = await devices[sender].prepare(matrixRoom, targets, text);
    const rawTargets = prepared.grants.flatMap(grant => grant.envelopes.map(item => item.target)).sort();
    const delivery = {id: ++nextID, sender, room: matrixRoom, ciphertext: prepared.ciphertext};
    const selected = prepared.grants.flatMap(grant => grant.envelopes).filter(item => targets.includes(item.target));
    assert.deepEqual(selected.map(item => item.target).sort(), [...targets].sort());
    for (const envelope of selected) {
      await devices[envelope.target].receive({...delivery, payload: envelope.payload});
      assert.equal(await devices[envelope.target].read(delivery), text);
    }
    const acknowledged = [];
    for (const grant of prepared.grants) {
      if (grant.envelopes.every(item => targets.includes(item.target))) {
        await devices[sender].ack(grant);
        acknowledged.push(...grant.envelopes.map(item => item.target));
      }
    }
    // Never reuse a session after allowing only part of the SDK's sharing request.
    if (rawTargets.some(target => !targets.includes(target))) assert(await devices[sender].rotate(matrixRoom));
    return {delivery, rawTargets, acknowledged};
  }

  try {
    for (const id of Object.keys(ids)) {
      devices[id] = await open(id);
      const upload = await devices[id].upload();
      keys[id] = upload.device_keys;
      oneTimeKeys[id] = Object.entries(upload.one_time_keys);
    }
    for (const [id, device] of Object.entries(devices)) {
      await device.verify(Object.keys(ids).filter(peer => peer !== id));
    }
    const first = await useSession('A1', ['B1', 'C1'], 'first fixture message');
    assert.deepEqual(first.rawTargets, ['B1', 'B2', 'C1']);
    assert(!first.acknowledged.includes('B2'));
    assert.equal(await devices.B2.read(first.delivery), null);
    const second = await useSession('A1', ['B1', 'C1'], 'next fixture message');
    assert.notEqual(second.delivery.ciphertext.session_id, first.delivery.ciphertext.session_id);
    assert.equal(await devices.B2.read(second.delivery), null);

    const afterReplacement = await useSession('A1', ['B2', 'C1'], 'message after fixture replacement');
    assert.equal(await devices.B1.read(afterReplacement.delivery), null);
    assert.equal(await devices.B2.read(first.delivery), null);
    console.log(JSON.stringify({
      result: 'LOCK03_SDK_RECIPIENTS_PASSED', rawTargets: first.rawTargets,
      deliveredTargets: ['B1', 'C1'], acknowledgedTargets: first.acknowledged,
      nextSessionChanged: true, replacementDecryptedOnlyNew: true,
    }));
  } finally {
    for (const device of Object.values(devices)) device.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
