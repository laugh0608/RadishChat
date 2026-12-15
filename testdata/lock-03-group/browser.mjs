import * as sdk from './sdk/index.mjs';
import {createSDK, ids} from './sdk-fixture.mjs';
import {groupSas} from './sas-fixture.mjs';
import {backupFixture} from './backup-fixture.mjs';

const run = crypto.randomUUID(), deviceIDs = Object.keys(ids);
let local, client, uploads, restricted, sas;
const pendingKey = room => `lock03-pending:${local}:${room}`;
const route = (room, path) => '/api/v1/lock03-probe/' + encodeURIComponent(room) + path;

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method, body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : {'Content-Type': 'application/json'},
  });
  return {status: response.status, data: response.status === 204 ? null : await response.json()};
}

const api = '/api/v1/encryption';
async function checked(path, method, body, status = 200) {
  const reply = await request(path, method, body);
  if (reply.status !== status) throw new Error(path + ' returned ' + reply.status);
  return reply.data;
}

// The pair-specific rooms use the real private-chat claim handler. The test
// grants no pair for B2, even if the SDK has an older Olm session with it.
async function claim(device, denied = false, room = [local, device === 'B2' ? 'B1' : device].sort().join('')) {
  const path = api + '/rooms/' + encodeURIComponent(room);
  const {device: self, peers} = await checked(path + '/devices');
  if (peers.length !== 1 || peers[0].userId !== ids[device] || (!denied && peers[0].deviceId !== device))
    throw new Error('unexpected paired directory');
  const result = await checked(path + '/keys/claim', 'POST', {
    epoch: self.epoch, senderVersion: self.version, peerVersion: peers[0].version,
    one_time_keys: {[ids[device]]: {[device]: 'signed_curve25519'}},
  }, denied ? 403 : 200);
  if (denied) {
    if (result.error !== 'device-pair-required') throw new Error('wrong exclusion reason');
    return;
  }
  const entries = Object.entries(result.one_time_keys[ids[device]]?.[device] ?? {});
  if (entries.length !== 1) throw new Error('missing claimed key');
  return entries[0];
}

const open = createSDK(sdk, users => Object.fromEntries(users.map(user => [user,
  Object.fromEntries(Object.keys(uploads).filter(id => ids[id] === user).map(id => [id, uploads[id].device_keys])),
])), (device, targets) => {
  if (restricted) return targets.includes(device) ? claim(device) : null;
  const storageKey = `lock03-one-time-offset:${local}:${device}`;
  const offset = Number(localStorage.getItem(storageKey) ?? 0);
  const keys = Object.entries(uploads[device].one_time_keys);
  const key = keys[deviceIDs.indexOf(local) + deviceIDs.length * offset];
  if (!key) throw new Error('fixture ran out of one-time keys');
  localStorage.setItem(storageKey, String(offset + 1));
  return key;
});

window.groupProbe = {
  async open({id, resume = false, limited = false, reserve = false, enrolledUser}) {
    restricted = limited;
    local = id;
    if (enrolledUser) ids[id] = enrolledUser;
    await sdk.initAsync();
    client = await open(id, 'lock03-fixture-' + id);
    if (resume) return;
    if (!restricted) return client.upload();
    if (!enrolledUser) await checked('/lock03-credentials', 'POST', undefined, 204);
    let external;
    const upload = await client.upload(keys => {
      // One synthetic key for the pre-existing, out-of-group session only.
      if (reserve) {
        external = Object.entries(keys.one_time_keys)[0];
        delete keys.one_time_keys[external[0]];
      }
      return checked(api + '/keys/upload', 'POST', keys);
    });
    return {device_keys: upload.device_keys, external};
  },
  async prime(key, knownDevices) {
    uploads = knownDevices;
    await client.verify(['B2']);
    return client.establish(['B2'], target => target === 'B2' ? key : null);
  },
  denyB2: () => claim('B2', true),
  async inspect(room) {
    return {outgoing: await client.outgoingShares(), pending: !!localStorage.getItem(pendingKey(room)),
      bytes: (await navigator.storage.estimate()).usage};
  },
  async activate(id) {
    await checked(api + '/devices/' + id + '/activate', 'POST', undefined, 204);
  },
  async configure(keys, room) {
    uploads = keys;
    const peers = Object.keys(keys).filter(id => id !== local);
    if (room) {
      for (const id of peers) ids[id] = keys[id].device_keys.user_id;
      sas = groupSas(sdk, client, ids, input => checked(route(room, '/members'), 'POST', input));
      return client.track(peers);
    }
    await client.verify(peers);
  },
  sas: input => sas(input),
  ...backupFixture(sdk, ids, () => client, checked, claim),
  request, route,
  async prepare({room, requestId, text}) {
    if (localStorage.getItem(pendingKey(room))) throw new Error('fixture send is still pending');
    const roster = await request(route(room, '/roster'));
    if (roster.status !== 200) throw new Error('fixture roster unavailable');
    const {epoch, revision, admission, targets} = roster.data;
    await client.rotate(room);
    const groupClaim = device => {
      if (!targets.includes(device)) return null;
      return checked(route(room, '/claim'), 'POST', {epoch, revision, admission, device});
    };
    const {ciphertext, grants, claims} = await client.prepare(room, targets, text, sas ? groupClaim : undefined);
    const all = grants.flatMap(grant => grant.envelopes);
    const envelopes = all.filter(e => targets.includes(e.target)).sort((a, b) => a.target.localeCompare(b.target));
    if (envelopes.map(e => e.target).join(',') !== targets.join(',')) {
      await client.rotate(room);
      throw new Error('incomplete roster, raw targets: ' + all.map(e => e.target).sort().join());
    }
    for (const {target, payload} of envelopes) {
      const key = uploads[target].device_keys.keys['curve25519:' + target];
      if (Object.keys(payload.ciphertext).length !== 1 || !payload.ciphertext[key]) throw new Error('wrong inner recipient');
    }
    const wire = JSON.stringify({epoch, revision, admission, requestId, ciphertext, envelopes});
    const eligible = grants.filter(grant => grant.envelopes.every(e => targets.includes(e.target)))
      .map(({id, type}) => ({id, type}));
    const mixed = all.length !== envelopes.length;
    localStorage.setItem(pendingKey(room), JSON.stringify({wire, run, eligible, mixed}));
    return {wire, claims, mixed, rawTargets: all.map(e => e.target).sort(), acknowledgementCandidates: eligible.length};
  },
  async send({room, lose = false}) {
    const pending = JSON.parse(localStorage.getItem(pendingKey(room)));
    if (!pending) throw new Error('no frozen fixture send');
    const result = await request(route(room, '/send'), 'POST', pending.wire);
    let acknowledgements = 0;
    if (!lose && [200, 201].includes(result.status)) {
      if (pending.run === run) {
        for (const grant of pending.eligible) {
          await client.ack(grant);
          acknowledgements++;
        }
      }
      if (pending.mixed || pending.run !== run) await client.rotate(room);
      localStorage.removeItem(pendingKey(room));
    }
    return {...result, acknowledgements, wire: pending.wire};
  },
  discard(room) { localStorage.removeItem(pendingKey(room)); },
  async read(delivery) {
    if (delivery.payload) await client.receive(delivery);
    return client.read(delivery);
  },
};
