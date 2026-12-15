async driver => {
  const group = '!lock03:probe.invalid', fresh = '!lock03-restored:probe.invalid';
  const root = '/api/v1/encryption', backups = root + '/backups';
  const browser = driver.context().browser(), contexts = [];
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const call = (device, method, ...args) => device.page.evaluate(({method, args}) =>
    window.groupProbe[method](...args), {method, args});
  async function http(device, path, status = 200, body, method = body ? 'POST' : 'GET') {
    const reply = await call(device, 'request', path, method, body);
    check(reply.status === status, [method, path.split('?')[0], reply.status, reply.data?.error, 'expected', status].join(' '));
    return reply.data;
  }
  const route = (room, suffix) => '/api/v1/lock03-probe/' + encodeURIComponent(room) + suffix;
  const members = (device, room, body, status) => http(device, route(room, '/members'), status, body);
  const password = 'fixture-only-password';
  async function open(origin, username, id) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage(), device = {page, id};
    await page.goto(origin + (id ? '/lock03-session/' + id : '/lock03-ui'));
    await page.waitForFunction(() => !!window.groupProbe);
    if (!id) await http(device, '/api/v1/login', 200, {username, password});
    return device;
  }
  async function setup(devices, room) {
    const directory = {};
    for (const device of devices) {
      const enrolled = device.id ? null : await http(device, root + '/devices', 201, {password});
      if (enrolled) device.id = enrolled.deviceId;
      const keys = await call(device, 'open', {id:device.id, limited:true, enrolledUser:enrolled?.userId});
      await call(device, 'activate', device.id);
      device.user = keys.device_keys.user_id;
      directory[device.id] = keys;
      if (enrolled) await http(device, '/lock03-bind', 204, {});
    }
    for (const device of devices) await call(device, 'configure', directory, room);
  }
  async function verify(left, right, invite, direct) {
    let flow;
    function step(device, action, compared) {
      const input = {invite, device:(device === left ? right : left).id, flow, action, compared};
      return direct ? call(device, 'privateVerification', direct, input) : call(device, 'sas', input);
    }
    flow = await step(left, 'request');
    await step(right, 'pull');
    await step(right, 'ready');
    await step(left, 'pull');
    await step(left, 'start');
    await step(right, 'pull');
    await step(right, 'accept');
    const drain = async () => {
      await step(left, 'pull');
      await step(right, 'pull');
      await step(left, 'pull');
    };
    await drain();
    const l = await step(left, 'state'), r = await step(right, 'state');
    check(l.code.length === 3 && l.code.join() === r.code.join(), 'SAS did not match');
    await step(left, 'compare', r.code);
    await step(right, 'pull');
    await step(right, 'compare', l.code);
    await drain();
    const one = await step(left, 'confirm'), both = await step(right, 'confirm');
    if (direct) check(!one.paired && both.paired, 'private pairing failed');
  }
  async function build(room, [owner, second, third]) {
    for (const [guest, peers] of [[second,[owner]], [third,[owner,second]]]) {
      const {invite} = await members(owner, room, {op:'invite', user:guest.user});
      await members(guest, room, {op:'accept', invite});
      for (const peer of peers) await verify(peer, guest, invite);
      await members(guest, room, {op:'join', invite});
      check(!(await http(guest, route(room, '/pull'))).messages.length, 'inherited old history');
    }
    const roster = await http(owner, route(room, '/roster'));
    check(roster.revision === 3 && roster.targets.length === 2, 'group incomplete');
    return roster.epoch;
  }
  async function publish(room, sender, recipients, label, hold) {
    const text = 'LOCK03_SYNTHETIC ' + label;
    const {wire} = await call(sender, 'prepare', {room, text, requestId:label});
    const sent = await call(sender, 'send', {room});
    check(sent.status === 201 && wire === sent.wire, 'group send rejected');
    let token;
    for (const device of recipients) {
      const batch = await http(device, route(room, '/pull'));
      check(batch.token && batch.messages.length === 1 && batch.messages[0].id === sent.data.id, 'wrong delivery');
      check(await call(device, 'read', batch.messages[0]) === text, 'group decryption failed');
      if (device === hold) token = batch.token;
      else await http(device, route(room, '/ack'), 204, {token:batch.token});
    }
    const ciphertext = JSON.parse(wire).ciphertext;
    return {wire, token, id:sent.data.id, ciphertext, sender:sender.user};
  }
  async function blocked(devices, old) {
    const [a,b,c] = devices;
    for (const client of devices) {
      await http(client, route(group, '/roster'), 403);
      await http(client, route(group, '/pull'), 403);
    }
    await http(c, route(group, '/ack'), 403, {token:old.token});
    await http(a, route(group, '/send'), 403, old.wire);
    const {epoch, revision, admission} = JSON.parse(old.wire);
    await http(b, route(group, '/claim'), 403, {epoch, revision, admission, device:'A1'});
  }

  let stage = 'source enrollment';
  try {
    const {origin} = await driver.evaluate(async () => (await fetch('/')).json());
    const a = await open(origin, 'alice', 'A1'), b = await open(origin, 'bob', 'B1'), c = await open(origin, 'carol', 'C1');
    const live = [a,b,c];
    await setup(live, group);
    stage = 'independent private and group verification';
    const {id:direct} = await http(a, root + '/rooms/direct', 200, {username:'bob'});
    await verify(a,b,null,direct);
    await http(b, route(group, '/roster'), 404);
    const epoch = await build(group, live);
    stage = 'three classes of inbound session';
    const send = async (text, timed = false) => {
      const id = await call(a, 'sendPrivate', direct, text, timed);
      return call(b, 'receivePrivate', direct, id, text);
    };
    const first = 'LOCK03_SYNTHETIC first', later = 'LOCK03_SYNTHETIC later';
    const initial = await send(first);
    const timed = await send('LOCK03_SYNTHETIC timed', true);
    const old = await publish(group, a, [b,c], 'before-snapshot', c);
    check(old.token && old.id === 1, 'missing outstanding old batch');
    stage = 'raw negative control';
    const {version, recovery} = await call(b, 'mixedControl', direct, group, timed.ciphertext.session_id);
    const backupPath = backups + '/' + version;
    await http(a, backupPath + '/rooms', 404);
    stage = 'fail closed on incomplete history';
    const upload = /\/api\/v1\/encryption\/backups\/[^/]+\/keys\?epoch=/;
    const history = /\/api\/v1\/encryption\/rooms\/[^/]+\/messages\?epoch=/;
    const writes = [];
    b.page.on('request', request => {
      if (request.method() === 'PUT' && upload.test(request.url())) writes.push(request.postData());
    });
    const page = await http(b, root + '/rooms/' + encodeURIComponent(direct) + '/messages?epoch=' + epoch);
    await b.page.route(history, route => route.fulfill({json:{...page, more:true}}));
    let stopped = false;
    try { await call(b, 'backupPrivate', direct, version); }
    catch (error) { stopped = error.message.includes('partial history cannot authorize backup'); }
    await b.page.unroute(history);
    check(stopped && writes.length === 0, 'incomplete inventory uploaded a backup');
    stage = 'isolated backup and lost acknowledgement';
    for (const n of [1,2]) {
      const source = n === 1 ? initial : await send(later);
      const stored = await call(b, 'backupPrivate', direct, version);
      check(stored.uploaded === 1 && stored.count === n && stored.etag === String(n), 'wrong backup accounting');
      check(stored.retried === (n === 1) && writes.length === n+1, 'retry mismatch: attempts=' + writes.length + ' retried=' + stored.retried);
      if (n === 1) check(writes[0] === writes[1], 'changed body on retry');
      const {rooms} = JSON.parse(writes.at(-1));
      check(Object.keys(rooms).join() === direct && Object.keys(rooms[direct].sessions).join() === source.ciphertext.session_id,
        'unexpected room or session on the wire');
      check((await call(b, 'backupPrivate', direct, version)).uploaded === 0, 'would resend unchanged keys');
      check(writes.length === n + 1, 'unexpected write count');
    }
    stage = 'snapshot before removal';
    await http(a, '/lock03-snapshot', 204, {});
    await members(a, group, {op:'remove', device:c.id});
    await http(c, route(group, '/pull'), 404);
    check((await http(a, route(group, '/roster'))).targets.join() === b.id, 'unexpected source roster');
    const restored = await driver.evaluate(async () => {
      const result = await fetch('/restore', {method:'POST'});
      if (!result.ok) throw new Error('snapshot restore failed');
      return result.json();
    });
    check(restored.origin !== origin, 'expected a separate instance');

    stage = 'separate account and backup approvals';
    const clients = [];
    for (const username of ['alice','bob','carol']) clients.push(await open(restored.origin, username));
    const [a2,b2,c2] = clients;
    await http(b2, backups, 403);
    await http(b2, '/lock03-release-backup', 404, {version});
    await blocked(clients, old);
    for (const client of clients) await http(client, '/lock03-release-account', 204, {});
    check((await http(b2, backups)).length === 0, 'account approval released the backup');
    await http(b2, backupPath + '/rooms', 404);
    await blocked(clients, old);
    await http(a2, '/lock03-release-backup', 404, {version});
    await http(b2, '/lock03-release-backup', 204, {version});
    await blocked(clients, old);
    stage = 'restore only the two non-expiring messages';
    await http(a2, backupPath + '/rooms', 404);
    for (const suffix of ['/keys','/messages']) await http(b2, backupPath + '/rooms/' + encodeURIComponent(group) + suffix, 404);
    const excluded = [{room:direct, message:timed}, {room:group,
      message:{sender:old.sender, id:'$old-group', sentAt:0, ciphertext:old.ciphertext}}];
    check((await call(b2, 'recover', direct, version, null, excluded)).wrongKey, 'wrong material was accepted');
    const result = await call(b2, 'recover', direct, version, recovery, excluded);
    check(result.imported === 2 && JSON.stringify(result.texts) === JSON.stringify([first,later]), 'unapproved recovery');
    stage = 'fresh identities, no inherited claims or history';
    await setup(clients, fresh);
    for (const client of clients) check(!live.some(item => item.id === client.id), 'reused old device');
    await blocked(clients, old);
    const currentEpoch = await build(fresh, clients);
    check(currentEpoch !== epoch, 'epoch reused');
    await http(b2, backupPath + '/keys?epoch=' + currentEpoch, 409, {rooms:{}}, 'PUT');
    await http(a2, route(fresh, '/send'), 409, old.wire);
    await http(c2, route(fresh, '/ack'), 409, {token:old.token});
    stage = 'new group round trip';
    for (const sender of clients) await publish(fresh, sender, clients.filter(item => item !== sender), sender.user);
    await blocked(clients, old);
    for (const client of clients) {
      const clear = await call(client, 'read', {room:group, sender:'A1', id:old.id, ciphertext:old.ciphertext});
      check(clear === null, 'new membership unlocked old ciphertext');
    }
    return {result:'LOCK03_BACKUP_ISOLATION_PASSED', browser:browser.version(), mixed:3, mixedStatus:404,
      counts:[1,2], incompleteStopped:stopped, exactRetry:true, writes:writes.length, recovered:result.imported, excluded:excluded.length,
      oldGroupIsolated:true, freshSenders:clients.length, snapshotBeforeRemoval:true};
  } catch (error) {
    throw new Error(stage + ': ' + error.message);
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
