import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const clientApi = '/_matrix/client/v3';
const packageRoot = '/opt/probe-tools/node_modules/@matrix-org/matrix-sdk-crypto-wasm';
const files = new Map([
  ['/', ['/home/probe/index.html', 'text/html']],
  ['/client.mjs', ['/home/probe/client.mjs', 'text/javascript']],
  ['/sdk/index.mjs', [packageRoot + '/index.mjs', 'text/javascript']],
  ['/sdk/pkg/matrix_sdk_crypto_wasm_bg.js', [packageRoot + '/pkg/matrix_sdk_crypto_wasm_bg.js', 'text/javascript']],
  ['/sdk/pkg/matrix_sdk_crypto_wasm_bg.wasm', [packageRoot + '/pkg/matrix_sdk_crypto_wasm_bg.wasm', 'application/wasm']],
]);
const verificationEvents = new Set([
  'request', 'ready', 'start', 'accept', 'key', 'mac', 'done', 'cancel',
].map(name => 'm.key.verification.' + name));

const truth = {
  reference: { calls: {}, plaintextSeen: false, keyTargets: [], saved: [], verification: {} },
  fixture: { calls: {}, plaintextSeen: false, keyTargets: [], saved: [], verification: {} },
};

const users = new Map();
const credentials = new Map();
const changed = [];
const rooms = new Map();
let stream = 0;
let revision = 0;

function result(code, body = {}) {
  return { code, body };
}

function safeCallCategory(parts) {
  return parts[0] === 'keys' ? 'keys/' + parts[1] :
    parts[0] === 'rooms' && parts[2] ? 'rooms/' + parts[2] : parts[0];
}

function makeDevice(user, device) {
  const account = users.get(user);
  if (account.devices.has(device)) credentials.delete(account.devices.get(device).token);
  const item = { user, id: device, token: randomUUID(), oneTimeKeys: new Map(), events: [] };
  account.devices.set(device, item);
  credentials.set(item.token, item);
  changed.push({ user, at: ++stream });
  revision += 1;
  return result(200, { user_id: user, device_id: device, access_token: item.token });
}

function sync(device, query) {
  const since = Number(query.get('since') || '0');
  const joined = {};
  for (const [id, room] of rooms) {
    if (!room.members.has(device.user)) continue;
    joined[id] = { timeline: {
      events: room.events.filter(item => item.at > since).map(item => item.event),
      limited: false,
    } };
  }
  const oneTimeCount = [...device.oneTimeKeys.keys()].filter(key => key.startsWith('signed_curve25519:')).length;
  return result(200, {
    next_batch: String(stream),
    to_device: { events: device.events.filter(item => item.at > since).map(item => item.event) },
    device_lists: { changed: [...new Set(changed.filter(item => item.at > since).map(item => item.user))], left: [] },
    device_one_time_keys_count: { signed_curve25519: oneTimeCount },
    device_unused_fallback_key_types: device.fallback ? ['signed_curve25519'] : [],
    rooms: { join: joined },
  });
}

function handleFixture(req, parts, query, body) {
  const [action, sub, name, type, transaction] = parts;
  const method = req.method;
  if (action === 'register' && method === 'POST') {
    const user = '@' + body.username + ':probe.invalid';
    if (users.has(user)) return result(400, { errcode: 'M_USER_IN_USE' });
    users.set(user, { password: body.password, devices: new Map() });
    return makeDevice(user, body.device_id);
  }
  if (action === 'login' && method === 'POST') {
    const user = '@' + body.identifier.user + ':probe.invalid';
    if (users.get(user)?.password !== body.password) return result(403, { errcode: 'M_FORBIDDEN' });
    return makeDevice(user, body.device_id);
  }

  const device = credentials.get(req.headers.authorization?.replace(/^Bearer /, ''));
  if (!device) return result(401, { errcode: 'M_UNKNOWN_TOKEN' });

  if (action === 'sync' && method === 'GET') return sync(device, query);
  if (action === 'revision' && method === 'GET') return result(200, { revision });
  if (action === 'createRoom' && method === 'POST') {
    const id = '!probe' + randomUUID().slice(0, 8) + ':probe.invalid';
    rooms.set(id, { members: new Set([device.user]), invites: new Set(body.invite), events: [], transactions: new Map() });
    return result(200, { room_id: id });
  }
  if (action === 'join' && method === 'POST') {
    const room = rooms.get(sub);
    if (!room?.invites.has(device.user)) return result(403, { errcode: 'M_FORBIDDEN' });
    room.members.add(device.user);
    stream += 1;
    return result(200, { room_id: sub });
  }
  if (action === 'delete_devices' && method === 'POST') {
    const account = users.get(device.user);
    if (account.password !== body.auth?.password) return result(401, { errcode: 'M_UNAUTHORIZED' });
    for (const id of body.devices) {
      const revoked = account.devices.get(id);
      if (!revoked) continue;
      credentials.delete(revoked.token);
      account.devices.delete(id);
      changed.push({ user: device.user, at: ++stream });
      revision += 1;
    }
    return result(200);
  }

  if (action === 'keys' && method === 'POST') {
    if (sub === 'upload') {
      if (body.device_keys) {
        if (body.device_keys.user_id !== device.user || body.device_keys.device_id !== device.id) {
          return result(400, { errcode: 'M_INVALID_PARAM' });
        }
        device.keys = body.device_keys;
        changed.push({ user: device.user, at: ++stream });
      }
      for (const [key, value] of Object.entries(body.one_time_keys || {})) device.oneTimeKeys.set(key, value);
      device.fallback ||= Object.keys(body.fallback_keys || {}).length > 0;
      return result(200, { one_time_key_counts: { signed_curve25519: device.oneTimeKeys.size } });
    }
    if (sub === 'query') {
      const response = {};
      for (const [user, ids] of Object.entries(body.device_keys || {})) {
        response[user] = {};
        for (const item of users.get(user)?.devices.values() || []) {
          if (item.keys && (!ids.length || ids.includes(item.id))) response[user][item.id] = item.keys;
        }
      }
      return result(200, { device_keys: response, failures: {} });
    }
    if (sub === 'claim') {
      const response = {};
      for (const [user, ids] of Object.entries(body.one_time_keys || {})) {
        response[user] = {};
        for (const [id, algorithm] of Object.entries(ids)) {
          const peer = users.get(user)?.devices.get(id);
          const key = [...(peer?.oneTimeKeys.keys() || [])].find(item => item.startsWith(algorithm + ':'));
          if (!key) continue;
          response[user][id] = { [key]: peer.oneTimeKeys.get(key) };
          peer.oneTimeKeys.delete(key);
        }
      }
      return result(200, { one_time_keys: response, failures: {} });
    }
  }

  if (action === 'sendToDevice' && method === 'PUT' &&
      (['m.room.encrypted', 'm.room_key.withheld'].includes(sub) || verificationEvents.has(sub))) {
    if (Number(req.headers['x-probe-device-revision']) !== revision) return result(409, { errcode: 'PROBE_STALE_DEVICES' });
    for (const [user, messages] of Object.entries(body.messages || {})) {
      for (const [id, content] of Object.entries(messages)) {
        const peer = users.get(user)?.devices.get(id);
        if (peer) peer.events.push({ at: ++stream, event: { sender: device.user, type: sub, content } });
      }
    }
    return result(200);
  }
  if (action === 'rooms') {
    const room = rooms.get(sub);
    if (!room?.members.has(device.user)) return result(403, { errcode: 'M_FORBIDDEN' });
    if (name === 'messages' && method === 'GET') {
      return result(200, { chunk: room.events.map(item => item.event).reverse() });
    }
    if (name === 'send' && type === 'm.room.encrypted' && method === 'PUT') {
      const tx = device.token + ':' + transaction;
      const existing = room.transactions.get(tx);
      if (existing) return result(200, { event_id: existing });
      if (Number(req.headers['x-probe-device-revision']) !== revision) return result(409, { errcode: 'PROBE_STALE_DEVICES' });
      const event = { event_id: '$probe' + (++stream), room_id: sub, sender: device.user,
                      origin_server_ts: Date.now(), type, content: body, unsigned: {} };
      room.events.push({ at: stream, event });
      room.transactions.set(tx, event.event_id);
      return result(200, { event_id: event.event_id });
    }
  }
  return result(404, { errcode: 'M_UNRECOGNIZED' });
}

async function connection(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1:19080');
  if (files.has(url.pathname) && req.method === 'GET') {
    const [file, mime] = files.get(url.pathname);
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' }).end(await readFile(file));
    return;
  }
  if (url.pathname === '/proof') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(truth));
    return;
  }
  const mode = url.pathname.split('/')[1];
  if (!Object.hasOwn(truth, mode) || !url.pathname.startsWith('/' + mode + clientApi + '/')) {
    res.writeHead(404).end();
    return;
  }
  const path = url.pathname.slice(mode.length + 1);
  const parts = path.slice(clientApi.length + 1).split('/').map(decodeURIComponent);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString();
  const body = raw ? JSON.parse(raw) : {};
  const audit = truth[mode];
  const category = safeCallCategory(parts);
  audit.calls[category] = (audit.calls[category] || 0) + 1;
  audit.plaintextSeen ||= raw.includes('LOCK01_PRIVATE_');
  if (parts[0] === 'sendToDevice' && parts[1] === 'm.room.encrypted') {
    audit.keyTargets.push(Object.entries(body.messages || {}).flatMap(([user, items]) =>
      Object.keys(items).map(device => user + '/' + device)).sort());
  }

  let response;
  if (mode === 'reference') {
    const headers = { 'Content-Type': 'application/json' };
    if (req.headers.authorization) headers.Authorization = req.headers.authorization;
    const target = 'http://probe-synapse:8008' + path + url.search;
    const remote = await fetch(target, { method: req.method, headers, body: raw || undefined, signal: AbortSignal.timeout(12000) });
    response = result(remote.status, await remote.json());
  } else {
    response = handleFixture(req, parts, url.searchParams, body);
  }
  if (response.code === 200 && parts[0] === 'sendToDevice' && verificationEvents.has(parts[1])) {
    const name = parts[1].slice('m.key.verification.'.length);
    audit.verification[name] = (audit.verification[name] || 0) + 1;
  }
  if (response.code === 200 && parts[0] === 'rooms' && parts[2] === 'send') {
    audit.saved.push({ eventId: response.body.event_id, sessionId: body.session_id, encrypted: !!body.ciphertext });
  }
  res.writeHead(response.code, { 'Content-Type': 'application/json' }).end(JSON.stringify(response.body));
}

createServer((req, res) => connection(req, res).catch(error => {
  console.error(error.message);
  res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: error.message }));
})).listen(19080, '127.0.0.1');
