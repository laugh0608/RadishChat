import * as sdk from './sdk/index.mjs';
import {createSDK, ids} from './sdk-fixture.mjs';

const run = crypto.randomUUID(), deviceIDs = Object.keys(ids);
let local, client, uploads;
const pendingKey = room => `lock03-pending:${local}:${room}`;
const route = (room, path) => '/api/v1/lock03-probe/' + encodeURIComponent(room) + path;

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method, body: typeof body === 'string' ? body : body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : {'Content-Type': 'application/json'},
  });
  return {status: response.status, data: response.status === 204 ? null : await response.json()};
}

const open = createSDK(sdk, users => Object.fromEntries(users.map(user => [user,
  Object.fromEntries(deviceIDs.filter(id => ids[id] === user).map(id => [id, uploads[id].device_keys])),
])), device => {
  const storageKey = `lock03-one-time-offset:${local}:${device}`;
  const offset = Number(localStorage.getItem(storageKey) ?? 0);
  const keys = Object.entries(uploads[device].one_time_keys);
  const key = keys[deviceIDs.indexOf(local) + deviceIDs.length * offset];
  if (!key) throw new Error('fixture ran out of one-time keys');
  localStorage.setItem(storageKey, String(offset + 1));
  return key;
});

window.groupProbe = {
  async open({id, resume = false}) {
    local = id;
    await sdk.initAsync();
    client = await open(id, 'lock03-fixture-' + id);
    if (!resume) return client.upload();
  },
  async configure(keys) {
    uploads = keys;
    await client.verify(deviceIDs.filter(id => id !== local));
  },
  request, route,
  async prepare({room, requestId, text}) {
    if (localStorage.getItem(pendingKey(room))) throw new Error('fixture send is still pending');
    const roster = await request(route(room, '/roster'));
    if (roster.status !== 200) throw new Error('fixture roster unavailable');
    const {epoch, revision, targets} = roster.data;
    await client.rotate(room);
    const {ciphertext, grants} = await client.prepare(room, targets, text);
    const all = grants.flatMap(grant => grant.envelopes);
    const envelopes = all.filter(e => targets.includes(e.target)).sort((a, b) => a.target.localeCompare(b.target));
    if (envelopes.map(e => e.target).join(',') !== targets.join(',')) throw new Error('fixture recipients did not match roster');
    const wire = JSON.stringify({epoch, revision, requestId, ciphertext, envelopes});
    const eligible = grants.filter(grant => grant.envelopes.every(e => targets.includes(e.target)));
    const mixed = all.length !== envelopes.length;
    localStorage.setItem(pendingKey(room), JSON.stringify({wire, run, eligible, mixed}));
    return {wire, rawTargets: all.map(e => e.target).sort(), acknowledgementCandidates: eligible.length};
  },
  async send({room, lose = false}) {
    const pending = JSON.parse(localStorage.getItem(pendingKey(room)));
    if (!pending) throw new Error('no frozen fixture send');
    const result = await request(route(room, '/send'), 'POST', pending.wire);
    if (!lose && [200, 201].includes(result.status)) {
      if (pending.run === run) {
        for (const grant of pending.eligible) await client.ack(grant);
      }
      if (pending.mixed || pending.run !== run) await client.rotate(room);
      localStorage.removeItem(pendingKey(room));
    }
    return {...result, wire: pending.wire};
  },
  discard(room) { localStorage.removeItem(pendingKey(room)); },
  async read(delivery) {
    if (delivery.payload) await client.receive(delivery);
    return client.read(delivery);
  },
};
