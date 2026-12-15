const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { initAsync, OlmMachine, UserId, DeviceId, RequestType } = require('@matrix-org/matrix-sdk-crypto-wasm');

async function open(identity) {
  return OlmMachine.initialize(new UserId(identity.userId), new DeviceId(identity.deviceId));
}

async function upload(machine) {
  const request = (await machine.outgoingRequests()).find(item => item.type === RequestType.KeysUpload);
  const payload = JSON.parse(request.body);
  await machine.markRequestAsSent(request.id, request.type, JSON.stringify({
    one_time_key_counts: { signed_curve25519: Object.keys(payload.one_time_keys).length },
  }));
  return payload;
}

async function main() {
  await initAsync();
  const [a, b] = JSON.parse(readFileSync(0, 'utf8'));
  const alice = await open(a);
  const bob = await open(b);
  try {
    const aliceUpload = await upload(alice);
    const bobUpload = await upload(bob);
    await alice.updateTrackedUsers([new UserId(b.userId)]);
    const query = (await alice.outgoingRequests()).find(item => item.type === RequestType.KeysQuery);
    await alice.markRequestAsSent(query.id, query.type, JSON.stringify({
      device_keys: { [b.userId]: { [b.deviceId]: bobUpload.device_keys } }, failures: {},
    }));
    const claim = await alice.getMissingSessions([new UserId(b.userId)]);
    assert.ok(claim);
    process.stdout.write(JSON.stringify({ alice: aliceUpload, bob: bobUpload, ...JSON.parse(claim.body) }));
  } finally {
    alice.close();
    bob.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
