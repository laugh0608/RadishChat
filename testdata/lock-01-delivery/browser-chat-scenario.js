async driver => {
  const origin = new URL(driver.url()).origin;
  const browser = driver.context().browser();
  const contexts = [];
  const password = 'fixture-only-password';
  let room, stage = 'enrollment';
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const call = (client, method, input) => client.page.evaluate(
    ({ method, input }) => window.lock01Crypto[method](input), { method, input });
  const session = page => ({ page });

  async function load(page) {
    await page.getByRole('button', { name: '加载加密私聊试验' }).click();
    await page.waitForFunction(() => window.lock01Load !== undefined);
    check(await page.evaluate(() => window.lock01Load.ready), 'WASM failed to initialize');
  }

  async function open(username, register = true, activate = true, base = origin) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(`${base}/lock01-chat`);
    await load(page);
    return { page, ...await call(session(page), 'start', { username, password, register, activate }) };
  }

  const pull = client => call(client, 'pullVerification', { room });
  const action = (client, peer, flowId, operation, compared) => call(client, 'sasAction',
    { room, peer: peer.userId, flowId, action: operation, compared });
  const state = (client, peer, flowId) => call(client, 'sasState', { peer: peer.userId, flowId });
  const confirmPair = (client, peer, flowId) => call(client, 'confirmPair',
    { room, peer: peer.userId, peerDevice: peer.deviceId, flowId });

  async function startSas(a, b) {
    await call(a, 'track', { room, peer: b.userId });
    await call(b, 'track', { room, peer: a.userId });
    const id = await call(a, 'requestSas', { room, peer: b.userId, peerDevice: b.deviceId });
    await pull(b);
    check((await state(b, a, id))?.phase === 'Requested', 'target did not receive the SAS request');
    await action(b, a, id, 'ready');
    await pull(a);
    await action(a, b, id, 'start');
    await pull(b);
    await action(b, a, id, 'accept');
    await pull(a);
    await pull(b);
    await pull(a);
    const front = await state(a, b, id), back = await state(b, a, id);
    check(front.emoji.length === 7 && front.emoji.join() === back.emoji.join(), 'real SAS codes did not agree');
    return { id, emoji: front.emoji };
  }

  async function finishSas(a, b, flow) {
    await action(a, b, flow.id, 'compare', flow.emoji);
    await pull(b);
    const pending = await state(a, b, flow.id);
    check(pending.confirmed && pending.phase !== 'Done', 'one-sided SAS completed');
    await action(b, a, flow.id, 'compare', flow.emoji);
    await pull(a);
    await pull(b);
    await pull(a);
    const left = await state(a, b, flow.id), right = await state(b, a, flow.id);
    check(left?.phase === 'Done' && right?.phase === 'Done', `both SDKs must finish SAS (${left?.phase}, ${right?.phase})`);
    check(!(await confirmPair(a, b, flow.id)).paired, 'server paired a single confirmation');
    check((await confirmPair(b, a, flow.id)).paired, 'server did not bind both confirmations');
  }

  async function reload(client) {
    await client.page.reload();
    await load(client.page);
    const reopened = await call(client, 'start');
    check(!reopened.blocked && reopened.deviceId === client.deviceId && reopened.fingerprint === client.fingerprint, 'browser reload lost the device');
  }

  async function attemptEarlyConfirm(client, peer, flowId) {
    return client.page.evaluate(async ({ room, peer, flowId }) => (await fetch(`/api/v1/encryption/rooms/${encodeURIComponent(room)}/verification/${flowId}/confirm`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: peer.deviceId, fingerprint: peer.fingerprint }),
    })).status, { room, peer: { deviceId: peer.deviceId, fingerprint: peer.fingerprint }, flowId });
  }

  try {
    const a = await open('alice');
    const b = await open('bob');
    const replacement = await open('bob', false, false);
    const created = await call(a, 'create', 'bob');
    room = created.id;
    check(created.kind === 'encrypted-direct' && (await call(b, 'create', 'alice')).id === room, 'encrypted room was duplicated');
    check((await call(b, 'rooms'))[0].id === room, 'peer did not list the encrypted room');
    check((await a.page.evaluate(async () => (await (await fetch('/api/v1/rooms')).json()).length)) === 0, 'encrypted room leaked into ordinary chat');

    stage = 'mismatched SAS';
    const wrong = await startSas(a, b);
    check(await attemptEarlyConfirm(a, b, wrong.id) === 409, 'server accepted confirmation before SAS');
    const different = [...wrong.emoji];
    different[0] = (different[0] + 1) % 64;
    await action(a, b, wrong.id, 'compare', different);
    await pull(b);
    check((await state(b, a, wrong.id)).code === 'm.mismatched_sas', 'bad SAS was not cancelled');
    check(await attemptEarlyConfirm(a, b, wrong.id) === 409, 'cancelled flow enabled pairing');
    stage = 'first SAS';
    await finishSas(a, b, await startSas(a, b));

    const duplicateTab = await a.page.context().newPage();
    await duplicateTab.goto(`${origin}/lock01-chat`);
    await load(duplicateTab);
    check((await call(session(duplicateTab), 'start')).blocked, 'second tab took the device operation lock');
    await duplicateTab.close();

    stage = 'lost receipt and reload';
    await b.page.context().setOffline(true);
    const first = await call(a, 'prepare', { room, text: 'LOCK01_REAL_FIRST' });
    check(first.envelopeCount === 1, 'first send did not include exactly one key envelope');
    const original = await call(a, 'pending', room);
    check(!original.includes('LOCK01_REAL_FIRST'), 'pending request stored plaintext');
    const messagesURL = `${origin}/api/v1/encryption/rooms/${encodeURIComponent(room)}/messages`;
    const failed = await a.page.evaluate(async ({ url, wire }) => {
      const delivery = JSON.parse(wire);
      delivery.requestId = 'fixture-reject-envelope';
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(delivery) });
      return { status: response.status, result: await response.json(), megolm: Object.keys(delivery.ciphertext), olm: Object.keys(delivery.envelopes[0].payload) };
    }, { url: messagesURL, wire: original });
    check(failed.status === 500 && (await call(a, 'history', { room })).messages.length === 0,
      `failure did not roll back history and envelope (${JSON.stringify(failed)})`);
    const network = new RegExp(`${messagesURL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    await a.page.route(network, async route => {
      const response = await route.fetch();
      check(response.status() === 201, 'the server did not commit before the lost response');
      await route.abort();
    });
    check((await call(a, 'send', { room })).lost, 'did not lose the send response');
    await a.page.unroute(network);
    await reload(a);
    check(await call(a, 'pending', room) === original, 'browser changed the frozen request after reload');
    const retry = await call(a, 'send', { room });
    check(retry.status === 200, 'replay did not return the previous receipt');
    const second = await call(a, 'prepare', { room, text: 'LOCK01_REAL_SECOND' });
    check(second.session !== first.session, 'recovery kept the previous outbound session');
    check((await call(a, 'send', { room })).status === 201, 'second send failed');

    stage = 'offline inbox';
    await b.page.context().setOffline(false);
    const interrupted = await call(b, 'inbox', { room, interrupt: true });
    check(interrupted.count === 2, 'offline inbox did not contain both envelopes');
    await reload(b);
    const resumed = await call(b, 'inbox', { room });
    check(resumed.batchToken === interrupted.batchToken && resumed.count === 2, 'inbox skipped the unacknowledged batch');
    await call(b, 'ackInbox', { room, batchToken: resumed.batchToken });
    check((await call(b, 'inbox', { room })).count === 0, 'acknowledged batch returned again');
    const history = await call(b, 'history', { room });
    check(history.messages.length === 2 && history.messages[0].id === retry.data.id, 'visible message history has a duplicate');
    check(await call(b, 'decrypt', { room, message: history.messages[0] }) === 'LOCK01_REAL_FIRST', 'first message did not decrypt');
    check(await call(b, 'decrypt', { room, message: history.messages[1] }) === 'LOCK01_REAL_SECOND', 'second message did not decrypt');
    stage = 'key backup';
    const deleted = await call(b, 'createBackup');
    const backup = await call(b, 'createBackup');
    check(deleted.count === 2 && backup.count === 2, 'expected two keys per real SDK backup');
    const backupBase = '/api/v1/encryption/backups';
    const backupPath = `${backupBase}/${backup.version}`;
    const deletePath = `${backupBase}/${deleted.version}`;
    const api = (client, { path, method = 'GET', body }) => client.page.evaluate(async ({ path, method, body }) => {
      const response = await fetch(path, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body });
      return { status: response.status, data: response.status === 204 ? null : await response.json() };
    }, { path, method, body });
    check((await api(a, { path: `${backupPath}/rooms` })).status === 404, 'peer could read another account backup');

    stage = 'revocation and replacement SAS';
    await call(b, 'activate', replacement.deviceId);
    check(await pull(replacement) === 0, 'same-account device received an unrelated SAS event');
    const queued = await call(a, 'prepare', { room, text: 'LOCK01_REAL_BEFORE_REVOKE' });
    check(queued.envelopeCount === 1, 'changed roster did not create a pending envelope for the original device');
    const queuedWire = await call(a, 'pending', room);
    const queuedReceipt = await call(a, 'send', { room });
    check(queuedReceipt.status === 201, 'send before revocation failed');
    const pending = await call(b, 'inbox', { room, interrupt: true });
    check(pending.count === 1, 'snapshot should capture an unacknowledged envelope');
    check((await api(b, { path: '/lock01-chat-fixture/backup', method: 'POST' })).status === 204, 'could not snapshot current state');
    check((await api(b, { path: deletePath, method: 'DELETE' })).status === 204, 'backup deletion failed');
    await call(a, 'prepare', { room, text: 'LOCK01_STALE' });
    await call(replacement, 'revoke', b.deviceId);
    check((await call(b, 'inbox', { room })).status === 403, 'revoked device read inbox');
    const oldReceipt = await a.page.evaluate(async ({ url, wire }) => {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: wire });
      return { status: response.status, ...await response.json() };
    }, { url: messagesURL, wire: queuedWire });
    check(oldReceipt.status === 200 && oldReceipt.id === queuedReceipt.data.id, 'revoking a recipient invalidated the sender receipt');
    stage = 'replacement key restore before pairing';
    const wrongKey = await call(replacement, 'restoreHistory', { version: backup.version, room });
    check(wrongKey.reason === 'backup-key-mismatch', 'another recovery key was accepted');
    const recovered = await call(replacement, 'restoreHistory', { ...backup, room });
    check(recovered.imported === 2 && recovered.messages.map(item => item.body).join() === 'LOCK01_REAL_FIRST,LOCK01_REAL_SECOND',
      'recovery did not return just the backed-up messages');
    check((await api(replacement, { path: `${backupPath}/keys?epoch=${replacement.epoch}`, method: 'PUT', body: '{"rooms":{}}' })).status === 409,
      'paused backup version still accepted uploads');
    check((await api(replacement, { path: `${deletePath}/rooms` })).status === 404, 'deleted version could be read');
    check((await api(replacement, { path: `/api/v1/encryption/rooms/${encodeURIComponent(room)}/envelopes?epoch=${replacement.epoch}` })).status === 403,
      'history recovery granted a live envelope before SAS');
    stage = 'replacement SAS';
    await finishSas(a, replacement, await startSas(a, replacement));
    check((await call(a, 'send', { room })).status === 409, 'stale roster accepted the old request');
    await call(a, 'discard', room);
    const fresh = await call(a, 'prepare', { room, text: 'LOCK01_REAL_AFTER_REVOKE' });
    check(fresh.session !== second.session, 'revocation did not rotate the Megolm session');
    check((await call(a, 'send', { room })).status === 201, 'send after replacement failed');
    check((await call(replacement, 'inbox', { room })).count === 1, 'replacement received historical envelopes');
    const newest = (await call(replacement, 'history', { room, after: queuedReceipt.data.id })).messages[0];
    check(await call(replacement, 'decrypt', { room, message: newest }) === 'LOCK01_REAL_AFTER_REVOKE', 'new device could not decrypt');
    check(await call(replacement, 'missingKey', { room, message: history.messages[0] }), 'replacement could decrypt old history');
    check(await call(b, 'missingKey', { room, message: newest }), 'revoked device decrypted new ciphertext with old keys');

    stage = 'instance restore';
    const restored = await api(a, { path: '/lock01-chat-fixture/restore', method: 'POST', body: JSON.stringify({ version: backup.version }) });
    check(restored.status === 200, 'restored instance did not start');
    const readerContext = await browser.newContext({ ignoreHTTPSErrors: true });
    contexts.push(readerContext);
    const reader = session(await readerContext.newPage());
    await reader.page.goto(`${restored.data.origin}/lock01-chat`);
    await load(reader.page);
    check((await api(reader, { path: '/api/v1/login', method: 'POST', body: JSON.stringify({ username: 'bob', password }) })).status === 200,
      'could not log in for history-only recovery');
    const restoredHistory = await call(reader, 'restoreHistory', { ...backup, room });
    check(JSON.stringify(restoredHistory.messages) === JSON.stringify(recovered.messages), 'account-only restore did not preserve backed-up history');
    check((await api(reader, { path: '/api/v1/encryption/device' })).status === 403, 'history-only recovery registered a device');
    const a2 = await open('alice', false, true, restored.data.origin);
    const b2 = { ...reader, ...await call(reader, 'start', { password }) };
    check(a2.epoch !== a.epoch && a2.userId === a.userId && b2.userId === b.userId, 'instance restore changed identity or reused the epoch');
    check((await call(a2, 'create', 'bob')).id === room, 'restored room identity changed');
    check((await api(b2, { path: `${deletePath}/rooms` })).status === 404, 'snapshot restored a deleted version to the read API');
    check((await api(b2, { path: `${backupPath}/keys?epoch=${b2.epoch}`, method: 'PUT', body: '{"rooms":{}}' })).status === 409,
      'released historical version accepted a new upload');
    await finishSas(a2, b2, await startSas(a2, b2));
    const historyPath = `/api/v1/encryption/rooms/${encodeURIComponent(room)}/messages`;
    check((await api(a2, { path: historyPath, method: 'POST', body: queuedWire })).status === 409, 'restored room accepted old frozen delivery');
    check((await api(b2, { path: `${historyPath}?epoch=${a.epoch}` })).status === 409, 'restored room accepted old history epoch');
    const oldAck = JSON.stringify({ epoch: b2.epoch, batchToken: pending.batchToken });
    check((await api(b2, { path: `/api/v1/encryption/rooms/${encodeURIComponent(room)}/envelopes/ack`, method: 'POST', body: oldAck })).status === 409,
      'restored room accepted an old inbox token stamped with the fresh epoch');
    check((await call(b2, 'history', { room })).messages.length === 0, 'live room contained old messages after fresh SAS');
    const postRestore = await call(a2, 'prepare', { room, text: 'LOCK01_REAL_AFTER_RESTORE' });
    check(postRestore.session !== queued.session && (await call(a2, 'send', { room })).status === 201, 'fresh epoch could not send');
    check((await call(b2, 'inbox', { room })).count === 1, 'fresh epoch included an old or missing envelope');
    const restoredLive = (await call(b2, 'history', { room })).messages[0];
    check(await call(b2, 'decrypt', { room, message: restoredLive }) === 'LOCK01_REAL_AFTER_RESTORE', 'could not decrypt after fresh SAS');
    return { result: 'LOCK01_CONFIRMED_CHAT_PASSED', browser: browser.version(), messages: 4,
      actualSas: true, exactRetry: true, cursorReplay: true, tabLock: true, revocation: true,
      recoveredSessions: recovered.imported, freshEpoch: true };
  } catch (error) {
    throw new Error(`${stage}: ${error.message}`);
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
