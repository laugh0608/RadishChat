async driver => {
  const url = new URL(driver.url()), browser = driver.context().browser();
  const origin = url.origin, restored = url.hash === '#restored';
  const oldRoom = '!lock03:probe.invalid', room = restored ? '!lock03-restored:probe.invalid' : oldRoom;
  const contexts = [];
  let stage = 'device setup';
  const call = (p, method, ...args) => p.evaluate(({method, args}) => window.groupProbe[method](...args), {method, args});
  const check = (value, message) => { if (!value) throw new Error(message); };
  async function request(p, path, status, method = 'GET', body, targetRoom = room) {
    const route = path.startsWith('/lock03-') ? path : await call(p, 'route', targetRoom, path);
    const result = await call(p, 'request', route, method, body);
    check(result.status === status, `${method} ${path}: got ${result.status}, expected ${status} (${result.data?.error ?? ''})`);
    return result.data;
  }
  async function device(id) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(`${origin}/lock03-session/${id}`);
    await page.waitForFunction(() => !!window.groupProbe);
    return {page, keys: await call(page, 'open', {id})};
  }
  const prepare = (p, requestId) => call(p, 'prepare', {room, requestId, text: 'LOCK03_SYNTHETIC ' + requestId});
  const send = (p, lose = false) => call(p, 'send', {room, lose});
  const view = (p, after = 0) => request(p, '/pull?after=' + after, 200);
  async function read(p, item, label) {
    const body = await call(p, 'read', item);
    check(body === (label ? 'LOCK03_SYNTHETIC ' + label : null), `unexpected decrypt result for message ${item.id}`);
  }
  function saved(sender, id, prepared) {
    return {id, room, sender, ciphertext: JSON.parse(prepared.wire).ciphertext};
  }
  async function publish(p, sender, label) {
    const prepared = await prepare(p, label);
    const sent = await send(p);
    check(sent.status === 201, 'fresh message failed to commit');
    return {prepared, sent, delivery: saved(sender, sent.data.id, prepared)};
  }
  async function receive(p, entry, label, after = 0) {
    const batch = await view(p, after);
    const item = batch.messages.find(m => m.id === entry.id);
    check(item, `missing message ${entry.id}`);
    await read(p, item, label);
    return batch;
  }
  const ack = (p, token, status = 204) => request(p, '/ack', status, 'POST', {token});
  const change = (p, device, admit, status = 204) => request(p, '/roster', status, 'POST', {device, admit});

  try {
    const clients = {};
    for (const id of ['A1', 'B1', 'B2', 'C1']) clients[id] = await device(id);
    const keys = Object.fromEntries(Object.entries(clients).map(([id, entry]) => [id, entry.keys]));
    for (const entry of Object.values(clients)) await call(entry.page, 'configure', keys);
    const {A1: {page: a}, B1: {page: b}, B2: {page: extra}, C1: {page: c}} = clients;
    if (restored) {
      stage = 'snapshot isolation and fresh group';
      await request(a, '/pull', 403, 'GET', undefined, oldRoom);
      await request(c, '/roster', 403, 'GET', undefined, oldRoom);
      const old = await request(a, '/lock03-old-wire', 200);
      const stale = await request(a, '/send', 409, 'POST', old.wire);
      check(stale.error === 'encryption-epoch-changed', 'old request crossed instance recovery');
      check((await view(b)).messages.length === 0, 'restored room inherited a timeline');
      const fresh = await publish(a, 'A1', 'after-restore');
      const batch = await receive(b, fresh.delivery, 'after-restore');
      await ack(b, batch.token);
      return {result: 'LOCK03_BROWSER_RESTORE_PASSED', oldGroupIsolated: true, freshRoomDelivered: true};
    }

    stage = 'initial history and trusted but unadmitted device';
    await request(extra, '/pull', 404);
    await request(c, '/roster', 404);
    await change(b, 'C1', true, 403);
    const first = await publish(a, 'A1', 'before-join');
    check(first.prepared.rawTargets.join(',') === 'B1,B2' && first.prepared.acknowledgementCandidates === 0,
      'fixture did not exercise an SDK request mixing permitted and unadmitted devices');
    const firstBatch = await receive(b, first.delivery, 'before-join');
    await ack(b, firstBatch.token);
    await read(extra, first.delivery);
    await read(c, first.delivery);

    stage = 'three senders, offline delivery and transactional rollback';
    await change(a, 'C1', true);
    await b.context().setOffline(true);
    const before = await publish(a, 'A1', 'after-join-alice');
    const rotated = await publish(c, 'C1', 'after-join-carol');
    await b.context().setOffline(false);
    const offline = await receive(b, before.delivery, 'after-join-alice', first.delivery.id);
    await read(b, offline.messages.find(item => item.id === rotated.delivery.id), 'after-join-carol');
    await ack(b, offline.token);
    const fromBob = await publish(b, 'B1', 'after-join-bob');
    const joined = await receive(c, before.delivery, 'after-join-alice');
    check(joined.messages.map(item => item.id).join(',') === [before.delivery.id, rotated.delivery.id, fromBob.delivery.id].join(','),
      'new member did not start at the admission boundary');
    await read(c, joined.messages.find(item => item.id === fromBob.delivery.id), 'after-join-bob');
    await read(c, first.delivery);
    await read(extra, before.delivery);
    await ack(c, joined.token);
    const aliceBatch = await view(a);
    await read(a, aliceBatch.messages.find(item => item.id === rotated.delivery.id), 'after-join-carol');
    await read(a, aliceBatch.messages.find(item => item.id === fromBob.delivery.id), 'after-join-bob');
    await ack(a, aliceBatch.token);
    await prepare(a, 'fixture-write-failure');
    check((await send(a)).status === 500, 'injected second envelope failure did not abort');
    check((await view(c, fromBob.delivery.id)).messages.length === 0, 'partial delivery became visible');
    await call(a, 'discard', room);

    stage = 'send before removal, stale write, and frozen retry after reload';
    const previousMembership = await prepare(b, 'stale-after-removal');
    const lost = await prepare(a, 'confirmation-lost');
    const committed = await send(a, true);
    check(committed.status === 201, 'lost-receipt message did not commit');
    const lostDelivery = saved('A1', committed.data.id, lost);
    const revokedBatch = await receive(c, lostDelivery, 'confirmation-lost', fromBob.delivery.id);
    check((await view(c, fromBob.delivery.id)).token === revokedBatch.token, 'unconfirmed batches did not replay');
    await request(a, '/lock03-snapshot', 204, 'POST', {wire: lost.wire});
    await change(a, 'C1', false);
    await request(c, '/pull', 404);
    await ack(c, revokedBatch.token, 404);
    const rejected = await send(b);
    check(rejected.status === 409 && rejected.wire === previousMembership.wire, 'stale roster write was accepted or modified');
    await call(b, 'discard', room);
    await a.reload();
    await a.waitForFunction(() => !!window.groupProbe);
    await call(a, 'open', {id: 'A1', resume: true});
    const retry = await send(a);
    check(retry.status === 200 && retry.data.id === committed.data.id && retry.wire === lost.wire, 'lost receipt was not replayed exactly');
    await call(a, 'configure', keys);
    const postRemoval = await publish(a, 'A1', 'after-removal');
    const remaining = await receive(b, lostDelivery, 'confirmation-lost', fromBob.delivery.id);
    await read(b, remaining.messages.find(item => item.id === postRemoval.delivery.id), 'after-removal');
    await ack(b, remaining.token);
    await read(c, postRemoval.delivery);
    await read(extra, postRemoval.delivery);
    const remainingBob = await publish(b, 'B1', 'after-removal-bob');
    const remainingAlice = await receive(a, remainingBob.delivery, 'after-removal-bob', postRemoval.delivery.id);
    await ack(a, remainingAlice.token);
    await read(c, remainingBob.delivery);

    stage = 'new admission and device replacement';
    await change(a, 'C1', true);
    check((await view(c)).messages.length === 0, 'rejoined account inherited history');
    await ack(c, revokedBatch.token, 409);
    await request(c, '/send', 409, 'POST', rotated.prepared.wire);
    const rejoined = await publish(b, 'B1', 'after-rejoin');
    const rejoinedBatch = await receive(c, rejoined.delivery, 'after-rejoin');
    await read(c, postRemoval.delivery);
    await ack(c, rejoinedBatch.token);
    await change(a, 'B2', true);
    await request(b, '/pull', 404);
    check((await view(extra)).messages.length === 0, 'replacement inherited history');
    const newDevice = await prepare(a, 'after-replacement');
    const valid = JSON.parse(newDevice.wire);
    const [toReplacement, toCarol] = valid.envelopes;
    const extraEnvelope = {...toReplacement, target: 'B1'};
    await request(a, '/send', 403, 'POST', {...valid, envelopes: [toReplacement]});
    await request(a, '/send', 403, 'POST', {...valid, envelopes: [...valid.envelopes, extraEnvelope]});
    await request(a, '/send', 403, 'POST', {...valid, envelopes: [...valid.envelopes, toCarol]});
    const placed = await send(a);
    check(placed.status === 201, 'rejected target set reserved the send ID');
    const afterReplacement = saved('A1', placed.data.id, newDevice);
    const extraBatch = await receive(extra, afterReplacement, 'after-replacement');
    await ack(extra, extraBatch.token);
    await read(extra, first.delivery);
    await read(b, afterReplacement);
    const replacementSend = await publish(extra, 'B2', 'replacement-sender');
    const replacementAlice = await receive(a, replacementSend.delivery, 'replacement-sender', afterReplacement.id);
    await ack(a, replacementAlice.token);
    const replacementCarol = await receive(c, replacementSend.delivery, 'replacement-sender', rejoined.delivery.id);
    await read(c, replacementCarol.messages.find(item => item.id === afterReplacement.id), 'after-replacement');
    await ack(c, replacementCarol.token);
    await read(b, replacementSend.delivery);
    return {result: 'LOCK03_BROWSER_GROUP_PASSED', browser: browser.version(),
      foreignTrustedDeviceExcluded: true, threeSenders: true, offlineBatch: true, atomicRollback: true,
      exactReloadRetry: true, membershipBoundary: true, replacedDeviceExcluded: true,
      joinedRawTargets: before.prepared.rawTargets, joinedDeliveredTargets: JSON.parse(before.prepared.wire).envelopes.map(e => e.target),
      joinedAcknowledgementCandidates: before.prepared.acknowledgementCandidates};
  } catch (error) {
    throw new Error(`${stage}: ${error.message}`);
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
