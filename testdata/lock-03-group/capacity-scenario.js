async driver => {
  const {origin, hash} = new URL(driver.url()), warm = hash === '#warm', partial = hash === '#partial';
  const room = '!lock03:probe.invalid', contexts = [], pages = {}, directory = {};
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const call = (page, method, ...args) => page.evaluate(({method, args}) => window.groupProbe[method](...args), {method, args});
  async function request(page, suffix, status = 200, body) {
    const route = await call(page, 'route', room, suffix);
    const reply = await call(page, 'request', route, body ? 'POST' : 'GET', body);
    check(reply.status === status, suffix + ' expected ' + status + ' got ' + reply.status);
    return reply.data;
  }
  async function reload(id) {
    const page = pages[id];
    await page.reload();
    await page.waitForFunction(() => !!window.groupProbe);
    await call(page, 'open', {id, limited: true, resume: true});
    await call(page, 'configure', directory);
  }
  const expectedText = n => 'LOCK03_SYNTHETIC ' + n;
  const prepare = (page, n) => call(page, 'prepare', {room, requestId: 'fixture-' + n, text: expectedText(n)});
  const send = (page, lose = false) => call(page, 'send', {room, lose});
  const ack = (page, token) => request(page, '/ack', 204, {token});
  const counts = () => request(pages.A1, '/counts');
  const samples = [];
  async function sample(label) {
    const db = await counts();
    check(!db.b2Claims && !db.B2, 'outside device received a key or envelope');
    const clients = {};
    for (const id of ['A1','B1','C1']) {
      clients[id] = await call(pages[id], 'inspect', room);
      check(clients[id].outgoing === 0, id + ' exposed a background key share');
    }
    samples.push({label, messages: db.messages, queued: [db.A1,db.B1,db.C1], claimed: [db.b1Claims,db.b2Claims,db.c1Claims],
      sqliteBytes: db.pages * db.pageSize, clients});
    return db;
  }

  // Only advance after the entire page decrypted. The interrupted attempt must
  // survive an IndexedDB reopen, even for events imported before the reload.
  async function drain(id, expected, interrupt = false) {
    const page = pages[id];
    let count = 0, batches = 0;
    while (count < expected.length) {
      const batch = await request(page, '/pull');
      const entries = batch.messages;
      check(batch.token && entries.length === Math.min(50, expected.length - count), id + ' wrong batch size at ' + count);
      if (interrupt && !batches) {
        for (const item of entries.slice(0, 3)) check(await call(page, 'read', item) === expectedText(item.id), 'first import');
        await reload(id);
        const repeated = await request(page, '/pull?after=999999');
        check(JSON.stringify(repeated) === JSON.stringify(batch), 'incomplete batch changed on reload');
      }
      const bodies = await page.evaluate(async messages => {
        const result = [];
        for (const item of messages) result.push(await window.groupProbe.read(item));
        return result;
      }, entries);
      for (let index = 0; index < entries.length; index++, count++) {
        const item = entries[index];
        check(item.id === expected[count] && bodies[index] === expectedText(item.id),
          id + ' missing, out of order or undecryptable at ' + expected[count]);
      }
      if (interrupt && !batches) {
        const dropped = await page.evaluate(async ({room, token}) => {
          const probe = window.groupProbe;
          try {
            await probe.request(probe.route(room, '/ack?dropReply'), 'POST', {token});
            return false;
          } catch (error) {
            return error instanceof TypeError;
          }
        }, {room, token: batch.token});
        check(dropped && (await counts())[id] === expected.length - count, 'lost ack did not commit');
      }
      await ack(page, batch.token);
      if (interrupt && !batches) check((await counts())[id] === expected.length - count, 'retry removed later pages');
      batches++;
    }
    const empty = await request(page, '/pull');
    check(!empty.token && !empty.messages.length, id + ' inbox not empty');
    return batches;
  }

  let stage = 'bootstrap';
  try {
    let external;
    for (const id of ['A1','B1','B2','C1']) {
      const context = await driver.context().browser().newContext();
      contexts.push(context);
      const page = pages[id] = await context.newPage();
      await page.goto(origin + '/lock03-session/' + id);
      await page.waitForFunction(() => !!window.groupProbe);
      const keys = await call(page, 'open', {id, limited: true, reserve: (warm || partial) && id === 'B2'});
      if (keys.external) external = keys.external;
      directory[id] = {device_keys: keys.device_keys};
      await call(id === 'B2' ? pages.B1 : page, 'activate', id);
    }
    const {A1: a, B1: b, B2: extra, C1: c} = pages;
    if (warm || partial) {
      const known = partial ? {B1: directory.B1, B2: directory.B2} : {B2: directory.B2};
      const prior = await call(a, 'prime', external, known);
      check(prior.claimed.join() === 'B2' && prior.requested.join() === (partial ? 'B1,B2' : 'B2'),
        'incorrect pre-existing session');
    }
    for (const page of Object.values(pages)) await call(page, 'configure', directory);
    await request(a, '/roster', 204, {device:'C1', admit:true});
    await call(a, 'denyB2');
    await request(extra, '/pull', 404);
    const {limit} = await sample('start');
    if (partial) {
      // A previous out-of-group claim omitted B1. The next SDK request can
      // temporarily omit that admitted device too. Fail before persistence.
      let rejected = false;
      try { await prepare(a, 1); } catch (error) {
        rejected = error.message.includes('incomplete roster, raw targets: B2,C1');
      }
      const db = await sample('partial');
      check(rejected && !db.messages && !db.B1 && !db.C1 && !db.b1Claims && db.c1Claims === 1 &&
        !samples.at(-1).clients.A1.pending,
        'incomplete recipient set did not fail closed');
      // Reopen the same persistent SDK store and retry preparation explicitly.
      await reload('A1');
    }
    const total = warm ? limit : 2;
    await c.context().setOffline(true);
    const online = {A1: [], B1: []};
    let mixed = 0, acknowledged = 0, first, overflowWire;
    for (let n = 1; n <= total; n++) {
      stage = 'send ' + n;
      const sender = n % 2 ? a : b;
      const prepared = await prepare(sender, n);
      check(!prepared.claims.claimed.includes('B2'), 'unauthorized key claim');
      if (n === 1) {
        const body = JSON.parse(prepared.wire);
        first = {revision: body.revision, claims: prepared.claims, raw: prepared.rawTargets,
          selected: body.envelopes.map(e => e.target)};
        const allowedClaims = partial ? 'B1' : 'B1,C1';
        check(first.revision === 2 && first.claims.requested.join() === (warm || partial ? allowedClaims : 'B1,B2,C1') &&
          first.claims.claimed.join() === allowedClaims && first.raw.join() === (warm || partial ? 'B1,B2,C1' : 'B1,C1') &&
          first.selected.join() === 'B1,C1', 'unexpected first recipients ' + JSON.stringify(first));
        const [one, two] = body.envelopes;
        for (const envelopes of [[one], [one,two,one], [one,two,{...one,target:'B2'}],
          [{...one,payload:two.payload},two]]) await request(a, '/send', 403, {...body,envelopes});
        const db = await counts();
        check(db.b1Claims === 1 && db.c1Claims === 1, 'unexpected first key consumption');
        check(!db.messages && !db.B1 && !db.B2 && !db.C1, 'invalid send partially committed');
      }
      const sent = await send(sender, n === 1);
      check(sent.status === 201 && sent.data.id === n, 'unexpected send result ' + sent.status);
      if (prepared.mixed) {
        check(!sent.acknowledgements && !prepared.acknowledgementCandidates, 'mixed request acknowledged');
        mixed++;
      }
      acknowledged += sent.acknowledgements;
      if (n === 1) {
        await reload('A1');
        const retry = await send(a);
        check(retry.status === 200 && retry.data.id === n && retry.wire === prepared.wire && !retry.acknowledgements,
          'reloaded claim or receipt mismatch');
      }
      if (n === 1 || n === total) {
        const ciphertext = JSON.parse(prepared.wire).ciphertext;
        check(await call(extra, 'read', {room, id:n, sender:n % 2 ? 'A1' : 'B1', ciphertext}) === null, 'outside decryption');
      }
      online[n % 2 ? 'B1' : 'A1'].push(n);
      if (n % 50 === 0 || n === total) {
        for (const id of ['A1','B1']) await drain(id, online[id].splice(0));
      }
      if ([1,30,500,total-1,total].includes(n)) {
        const db = await sample('after-' + n);
        check(db.messages === n && db.C1 === n, 'wrong offline queue depth');
      }
    }
    await request(extra, '/pull', 404);
    if (warm) {
      stage = 'overflow';
      check(mixed === total / 2 && acknowledged === total / 2, 'unexpected SDK share accounting');
      const overflow = await prepare(a, total + 1);
      overflowWire = overflow.wire;
      const refused = await send(a);
      check(refused.status === 429 && refused.wire === overflowWire && (await call(a, 'inspect', room)).pending,
        'capacity did not preserve pending send');
      const db = await sample('rejected');
      check(db.messages === total && !db.A1 && !db.B1 && db.C1 === total, 'partial overflow');
      await reload('A1');
      check((await call(a, 'inspect', room)).pending, 'pending send missing after reload');
    }
    stage = 'reconnect';
    const start = Date.now();
    await c.context().setOffline(false);
    const pagesRead = await drain('C1', Array.from({length:total}, (_,i)=>i+1), warm);
    const reconnectMs = Date.now() - start;
    if (warm) {
      stage = 'resume original';
      const sent = await send(a, true);
      const replay = await send(a);
      check(sent.status === 201 && sent.data.id === total+1 && replay.status === 200 &&
        replay.data.id === sent.data.id && replay.wire === sent.wire && replay.wire === overflowWire,
        'overflow retry mismatch');
      await drain('B1', [total+1]);
      await drain('C1', [total+1]);
    }
    const final = await sample('drained');
    check(final.messages === total + Number(warm) && !final.A1 && !final.B1 && !final.C1 &&
      !samples.at(-1).clients.A1.pending, 'wrong final state');
    return {result:'LOCK03_RESTRICTED_PASSED', mode:hash, version:driver.context().browser().version(),
      first, mixed, acknowledged, pagesRead, reconnectMs, samples};
  } catch (err) {
    throw new Error(stage + ': ' + err.message);
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
