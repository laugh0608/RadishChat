async driver => {
  const room = '!lock03:probe.invalid', other = '!other:probe.invalid';
  const origin = new URL(driver.url()).origin, browser = driver.context().browser();
  const contexts = [], pages = {}, directory = {}, milestones = [];
  const a = 'A1', b = 'B1', c = 'C1', next = 'B2';
  const check = (ok, reason) => { if (!ok) throw new Error(reason); };
  const call = (id, method, ...args) => pages[id].evaluate(({method, args}) =>
    window.groupProbe[method](...args), {method, args});
  async function http(id, path, status, body, method = body ? 'POST' : 'GET') {
    const reply = await call(id, 'request', path, method, body);
    check(reply.status === status, [id, path, body?.op, reply.status, reply.data?.error, 'expected', status].join(' '));
    return reply.data;
  }
  const path = (suffix, group = room) => '/api/v1/lock03-probe/' + encodeURIComponent(group) + suffix;
  const request = (id, suffix, status = 200, body) => http(id, path(suffix), status, body);
  const members = (id, body, status = 200, group = room) => http(id, path('/members', group), status, body);
  const invite = async (device, group = room) =>
    (await members(a, {op:'invite', user:directory[device].device_keys.user_id}, 200, group)).invite;
  const accept = (device, invite, status = 200, group = room) => members(device, {op:'accept', invite}, status, group);
  const join = (device, invite, status = 200) => members(device, {op:'join', invite}, status);
  const fingerprint = id => directory[id].device_keys.keys['ed25519:' + id];
  const ready = id => pages[id].waitForFunction(() => !!window.groupProbe);
  async function reload(id) {
    await pages[id].reload();
    await ready(id);
    await call(id, 'open', {id, limited:true, resume:true});
    await call(id, 'configure', directory, room);
  }
  async function admitted(id, revision, floor, targets) {
    const state = await request(id, '/roster');
    check(state.revision === revision && state.admission === revision && state.floor === floor &&
      state.targets.join() === targets.sort().join(), id + ' unexpected admission at revision ' + revision);
    check(state.joinedAfter === (id === next ? 2 : floor), id + ' account history boundary changed');
    milestones.push([id, revision, state.joinedAfter, floor]);
    check(!(await request(id, '/pull')).messages.length, id + ' inherited history');
  }
  async function deniedClaim(id, device, status) {
    const {epoch, revision, admission} = await request(a, '/roster');
    await request(id, '/claim', status, {epoch, revision, admission, device});
  }

  let completed = 0;
  async function pair(member, guest, invitation, mode = 'ok') {
    const flow = await call(member, 'sas', {action:'request', invite:invitation, device:guest});
    const step = (id, action, compared) => call(id, 'sas', {invite:invitation, flow,
      device:id === guest ? member : guest, action, compared});
    const pull = id => step(id, 'pull');
    const confirmation = {op:'confirm', device:guest, flow, invite:invitation, fingerprint:fingerprint(guest)};
    await pull(guest);
    check((await step(guest, 'state')).phase === 'Requested', 'missing targeted request');
    if (mode === 'cancel') {
      await step(guest, 'cancel');
      await join(guest, invitation, 409);
      await pull(member);
      check((await step(member, 'state')).phase === 'Cancelled', 'peer missed cancellation');
      return;
    }
    await step(guest, 'ready');
    await pull(member);
    await step(member, 'start');
    await pull(guest);
    await step(guest, 'accept');
    await pull(member);
    await pull(guest);
    await pull(member);
    const left = await step(member, 'state'), right = await step(guest, 'state');
    check(left.code.length === 3 && left.code.join() === right.code.join(), 'SAS comparison failed');
    if (mode === 'mismatch') {
      await step(member, 'compare', [0,0,0]);
      await join(guest, invitation, 409);
      await pull(guest);
      check((await step(guest, 'state')).phase === 'Cancelled', 'peer missed mismatch');
      return;
    }
    await step(member, 'compare', right.code);
    await pull(guest);
    const pending = await step(member, 'state');
    check(pending.confirmed && pending.phase !== 'Done', 'one endpoint completed SAS alone');
    await members(member, confirmation, 409);
    await step(guest, 'compare', left.code);
    await pull(member);
    await pull(guest);
    await pull(member);
    for (const id of [member, guest]) check((await step(id, 'state')).phase === 'Done', id + ' SAS not done');
    await step(guest, 'confirm');
    await join(guest, invitation, 409);
    if (mode === 'fingerprint') {
      await members(member, {...confirmation, fingerprint:fingerprint(next)}, 409);
      await members(member, confirmation, 409);
      await join(guest, invitation, 409);
      await members(a, {op:'withdraw', invite:invitation});
      return;
    }
    await step(member, 'confirm');
    completed++;
    return confirmation;
  }
  async function start(guest) {
    const invitation = await invite(guest);
    await accept(guest, invitation);
    return invitation;
  }
  async function add(guest, peers, revision, floor) {
    const invitation = await start(guest);
    for (const peer of peers) await pair(peer, guest, invitation);
    await join(guest, invitation);
    await admitted(guest, revision, floor, peers);
  }

  const prepare = (id, label) => call(id, 'prepare', {room, requestId:label, text:'LOCK03_SYNTHETIC ' + label});
  const send = (id, lose = false) => call(id, 'send', {room, lose});
  const ack = (id, token, status = 204) => request(id, '/ack', status, {token});
  let last = 0;
  async function publish(sender, label, lose = false) {
    const prepared = await prepare(sender, label);
    const sent = await send(sender, lose);
    check(sent.status === 201 && sent.wire === prepared.wire && sent.data.id === ++last && sent.data.sentAt > 0,
      'unexpected commit ' + label);
    return {room, sender, label, wire:sent.wire, ...sent.data, ciphertext:JSON.parse(sent.wire).ciphertext};
  }
  async function receive(id, message, confirm = true) {
    const batch = await request(id, '/pull');
    check(batch.token && batch.messages.length === 1 && batch.messages[0].id === message.id, id + ' delivery mismatch');
    check(await call(id, 'read', batch.messages[0]) === 'LOCK03_SYNTHETIC ' + message.label, id + ' decrypt failed');
    if (confirm) await ack(id, batch.token);
    return batch.token;
  }
  async function missing(id, {sender, id:sequence, ciphertext}) {
    check(await call(id, 'read', {room, sender, id:sequence, ciphertext}) === null, id + ' read excluded ciphertext');
  }
  let stage = 'isolated devices';
  try {
    for (const id of [a,b,next,c]) {
      const context = await browser.newContext();
      contexts.push(context);
      const page = pages[id] = await context.newPage();
      await page.goto(origin + '/lock03-session/' + id);
      await ready(id);
      directory[id] = await call(id, 'open', {id, limited:true});
      await call(id === next ? b : id, 'activate', id);
    }
    for (const id of [a,b,next,c]) await call(id, 'configure', directory, room);
    stage = 'invitation authorization and timeout';
    const expired = await invite(b);
    await accept(c, expired, 403);
    await members(a, {op:'expire', invite:expired});
    await accept(b, expired, 409);
    await members(a, {op:'withdraw', invite:expired});
    const withdrawn = await start(b);
    await members(a, {op:'withdraw', invite:withdrawn});
    await join(b, withdrawn, 409);
    await members(b, {op:'invite', user:directory[c].device_keys.user_id}, 403);
    for (const mode of ['cancel','mismatch','fingerprint']) {
      stage = 'reject ' + mode;
      await pair(a, b, await start(b), mode);
      await request(b, '/roster', 404);
    }
    stage = 'expiry after both confirmations';
    const late = await start(b);
    await pair(a, b, late);
    await members(a, {op:'expire', invite:late});
    await join(b, late, 409);
    await request(b, '/pull', 404);
    stage = 'cross-room flow and competing admission';
    const first = await start(b);
    await accept(next, first, 403);
    const proof = await pair(a, b, first);
    const elsewhere = await invite(b, other);
    await accept(b, elsewhere, 200, other);
    await members(a, {...proof, invite:elsewhere}, 409, other);
    await members(b, {op:'join', invite:elsewhere}, 409, other);
    await members(a, {op:'withdraw', invite:elsewhere}, 200, other);
    const races = await Promise.all([1,2].map(() => call(b, 'request', path('/members'), 'POST', {op:'join', invite:first})));
    check(races.map(item => item.status).sort().join() === '200,409', 'concurrent join changed the roster twice');
    await admitted(b, 2, 0, [a]);

    stage = 'pending guest and changing roster';
    const pending = await start(c);
    await pair(a, c, pending);
    await join(c, pending, 409);
    await request(c, '/pull', 404);
    await deniedClaim(a, c, 403);
    await deniedClaim(c, a, 404);
    const before = await publish(a, 'before-C');
    await receive(b, before);
    const reply = await publish(b, 'before-C-reply');
    await receive(a, reply);
    await members(b, {op:'remove', device:a}, 403);
    await members(b, {op:'leave'});
    await join(c, pending, 409);
    await request(b, '/pull', 404);
    await add(b, [a], 4, last);
    await request(b, '/send', 409, reply.wire);
    await add(c, [a,b], 5, last);
    await missing(c, before);
    await missing(c, reply);

    stage = 'second envelope rollback';
    await prepare(a, 'fixture-write-failure');
    check((await send(a)).status === 500, 'injected write did not fail');
    const counts = await request(a, '/counts');
    check(counts.messages === last && !counts.B1 && !counts.C1, 'partial commit or receipt');
    await call(a, 'discard', room);

    stage = 'commit before removal and rejection after removal';
    const fromC = await publish(c, 'old-C');
    await receive(a, fromC);
    await receive(b, fromC);
    const lost = await publish(a, 'ignored-response', true);
    await receive(b, lost);
    const oldToken = await receive(c, lost, false);
    const stale = await prepare(b, 'stale');
    await members(a, {op:'remove', device:c});
    await request(c, '/pull', 404);
    await request(c, '/send', 404, fromC.wire);
    await ack(c, oldToken, 404);
    await deniedClaim(c, a, 404);
    const refused = await send(b);
    check(refused.status === 409 && refused.wire === stale.wire, 'stale request submitted');
    await call(b, 'discard', room);
    await reload(a);
    const altered = JSON.parse(lost.wire);
    await request(a, '/send', 409, {...altered, revision:altered.revision+1});
    const tab = await pages[a].context().newPage();
    await tab.goto(origin + '/lock03-ui');
    await tab.waitForFunction(() => !!window.groupProbe);
    const [replayed, duplicate] = await Promise.all([
      send(a), tab.evaluate(({path, wire}) => window.groupProbe.request(path, 'POST', wire),
        {path:path('/send'), wire:lost.wire}),
    ]);
    await tab.close();
    check(replayed.wire === lost.wire && [replayed, duplicate].every(item =>
      item.status === 200 && item.data.id === lost.id && item.data.sentAt === lost.sentAt), 'receipt changed on retry');
    check((await request(a, '/counts')).messages === last, 'duplicate after retries');
    const during = await publish(a, 'after-removal');
    await receive(b, during);
    await missing(c, during);
    await add(c, [a,b], 7, last);
    await ack(c, oldToken, 409);
    await request(c, '/send', 409, fromC.wire);
    await missing(c, during);

    stage = 'revocation cleanup rollback';
    const forB = await publish(a, 'pre-revocation');
    const bToken = await receive(b, forB, false);
    await receive(c, forB);
    const frozen = await prepare(b, 'revoked-device');
    await http(next, '/api/v1/encryption/devices/B1', 500, undefined, 'DELETE');
    check((await http(b, '/api/v1/encryption/device', 200)).deviceId === b, 'device revocation partially committed');
    const kept = await request(b, '/pull');
    check(kept.token === bToken && kept.messages.length === 1 && kept.messages[0].id === forB.id &&
      (await request(b, '/roster')).revision === 7, 'group revocation partially committed');
    await members(a, {op:'clear-revocation-fault'});
    stage = 'real device revocation and replacement';
    await http(next, '/api/v1/encryption/devices/B1', 204, undefined, 'DELETE');
    await http(b, '/api/v1/encryption/device', 403);
    await request(b, '/pull', 404);
    await request(b, '/send', 404, frozen.wire);
    await ack(b, bToken, 404);
    await deniedClaim(b, c, 404);
    await deniedClaim(a, b, 403);
    await request(next, '/pull', 404);
    check(!(await request(a, '/counts')).B1, 'revocation retained B1 envelopes');
    const gap = await publish(a, 'after-revocation');
    await receive(c, gap);
    await missing(b, gap);
    await add(next, [a,c], 9, last);
    await ack(next, bToken, 409);
    await request(next, '/send', 409, frozen.wire);
    await missing(next, forB);
    await missing(next, gap);
    // Reopen the persistent stores to avoid the first probe's transient
    // missing-session suppression after earlier partial B1/B2 claims.
    await reload(a);
    await reload(c);
    const replaced = await publish(a, 'after-replacement');
    await receive(next, replaced);
    await receive(c, replaced);
    await missing(b, replaced);
    await missing(next, forB);
    const fromNew = await publish(next, 'from-replacement');
    await receive(a, fromNew);
    const disabledToken = await receive(c, fromNew, false);

    stage = 'account maintenance and remaining peers';
    await http(c, '/lock03-disable-carol', 204, {});
    await request(c, '/roster', 401);
    await request(c, '/pull', 401);
    await ack(c, disabledToken, 401);
    await request(c, '/send', 401, fromC.wire);
    await deniedClaim(a, c, 403);
    const final = await request(a, '/roster');
    check(final.revision === 10 && final.targets.join() === next, 'disabled account stayed in roster');
    const after = await publish(a, 'after-disable');
    await receive(next, after);
    await missing(c, after);
    await missing(b, after);
    const db = await request(a, '/counts');
    check(db.messages === last && !db.A1 && !db.B1 && !db.B2 && !db.C1, 'incorrect final delivery totals');
    return {result:'LOCK03_MEMBERSHIP_PASSED', browser:browser.version(), completed, milestones,
      messages:last, revision:final.revision, concurrentAdmission:true, retryId:lost.id, preservedTime:true,
      revocationRollback:true, actualRevocation:true, accountDisabled:true};
  } catch (error) {
    throw new Error(stage + ': ' + error.message);
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
