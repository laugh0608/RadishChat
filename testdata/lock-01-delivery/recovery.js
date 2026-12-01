async (defaultPage) => {
  const browser = defaultPage.context().browser();
  const contexts = [];
  const bobName = 'recovery_bob';
  const messages = {
    backed: 'LOCK01_PRIVATE_IN_KEY_BACKUP',
    unbacked: 'LOCK01_PRIVATE_AFTER_KEY_BACKUP',
    afterReplacement: 'LOCK01_PRIVATE_AFTER_DEVICE_REPLACEMENT',
  };
  const check = (condition, label) => { if (!condition) throw new Error(label); };
  const call = (client, method, args = {}) => client.page.evaluate(
    ({ method, args }) => window.probe[method](args), { method, args });

  async function open(username, device, register) {
    const context = await browser.newContext();
    contexts.push(context);
    const client = { context, page: await context.newPage() };
    await client.page.goto('http://127.0.0.1:19080/');
    await client.page.waitForFunction(() => typeof window.probe?.start === 'function');
    return { ...client, ...await call(client, 'start', {
      backend: 'reference', username, device, register, forwardHistory: false,
    }) };
  }

  const track = (client, ...users) => call(client, 'track', { users: users.map(user => user.userId) });
  const trusted = (client, peer) => call(client, 'isTrusted', { peer: peer.userId, device: peer.device });
  const fingerprint = (client, peer) => call(client, 'confirm', {
    peer: peer.userId, device: peer.device, fingerprint: peer.fingerprint,
  });

  async function approveWithSas(survivor, replacement) {
    const flowId = await call(survivor, 'requestSas', { peer: replacement.userId, device: replacement.device });
    const action = (client, peer, operation, comparedEmoji) => call(client, 'sasAction', {
      peer: peer.userId, flowId, action: operation, comparedEmoji,
    });
    const state = (client, peer) => call(client, 'sasState', { peer: peer.userId, flowId });
    await call(replacement, 'pull');
    await action(replacement, survivor, 'ready');
    await call(survivor, 'pull');
    await action(survivor, replacement, 'start');
    await call(replacement, 'pull');
    await action(replacement, survivor, 'accept');
    await call(survivor, 'pull');
    await call(replacement, 'pull');
    await call(survivor, 'pull');
    const a = await state(survivor, replacement);
    const b = await state(replacement, survivor);
    check(a?.emoji.length === 7 && b?.emoji.length === 7 && a.emoji.every((item, index) => item === b.emoji[index]),
      'same-account verification did not display matching SAS');
    await action(survivor, replacement, 'compare', b.emoji);
    await call(replacement, 'pull');
    await action(replacement, survivor, 'compare', a.emoji);
    await call(survivor, 'pull');
    await call(replacement, 'pull');
    check((await state(survivor, replacement))?.phase === 'Done' && (await state(replacement, survivor))?.phase === 'Done' &&
      await trusted(survivor, replacement) && await trusted(replacement, survivor), 'same-account device confirmation failed');
  }

  async function history(client, roomId, events) {
    const { chunk } = await call(client, 'history', { roomId });
    return events.map(id => {
      const event = chunk.find(item => item.event_id === id);
      check(event?.type === 'm.room.encrypted', 'chat history is missing an expected encrypted event');
      return event;
    });
  }

  async function checkMissingKeys(client, roomId, events, label) {
    for (const event of events) {
      const result = await call(client, 'decrypt', { roomId, event });
      check(!result.readable && result.missingKey, label + ': SDK did not report a missing session key');
    }
  }

  try {
    const alice = await open('recovery_alice', 'RA', true);
    const lost = await open(bobName, 'RB1', true);
    const survivor = await open(bobName, 'RB2', false);
    const roomId = await call(alice, 'createRoom', { peer: lost.userId });
    await call(lost, 'join', { roomId });
    await call(alice, 'pull');
    await call(lost, 'pull');
    await call(survivor, 'pull');
    await track(alice, lost);
    for (const bob of [lost, survivor]) {
      await track(bob, alice);
      check(await fingerprint(alice, bob) && await fingerprint(bob, alice), 'initial trusted device setup failed');
    }

    const build = (bob, message, rotate) => call(alice, 'build', {
      roomId, peer: bob.userId, permittedDevice: bob.device, message, rotate,
    });
    async function send(bob, label, rotate = false) {
      const prepared = await build(bob, messages[label], rotate);
      check(!prepared.held && typeof prepared.content?.ciphertext === 'string', 'trusted device send was held');
      const response = await call(alice, 'send', { roomId, prepared, transaction: label });
      check(response.status === 200, 'ciphertext delivery failed');
      return { id: response.data.event_id, session: prepared.content.session_id };
    }

    const backed = await send(lost, 'backed');
    await call(lost, 'pull');
    await call(survivor, 'pull');
    const [original] = await history(survivor, roomId, [backed.id]);
    const read = (bob, event) => call(bob, 'read', { roomId, event, sender: alice.userId, device: alice.device });
    check((await read(lost, original)).body === messages.backed && (await read(survivor, original)).body === messages.backed,
      'initial devices did not receive the original session');

    // The synthetic recovery material stays in the browser driver, outside the homeserver.
    const backup = await call(survivor, 'createBackup');
    const unbacked = await send(lost, 'unbacked', true);
    check(backed.session !== unbacked.session, 'unbacked control unexpectedly reused the backed-up key');
    await call(survivor, 'pull');
    const [recent] = await history(survivor, roomId, [unbacked.id]);
    check((await read(survivor, recent)).body === messages.unbacked, 'unbacked control is not a valid encrypted event');

    check(await call(survivor, 'remove', { device: lost.device }) === 200, 'lost device was not revoked');
    check(await call(lost, 'status') === 401, 'lost device token still works');
    await lost.context.close();
    const replacement = await open(bobName, 'RB3', false);
    await call(replacement, 'pull');
    await call(survivor, 'pull');
    await call(alice, 'pull');
    await track(replacement, alice, survivor);
    await track(survivor, replacement);
    const olderIds = [backed.id, unbacked.id];
    const older = await history(replacement, roomId, olderIds);
    check((await build(replacement, messages.afterReplacement)).held && !await trusted(survivor, replacement),
      'password login created device trust');
    await checkMissingKeys(replacement, roomId, older, 'replacement before device confirmation');
    await approveWithSas(survivor, replacement);
    check((await build(replacement, messages.afterReplacement)).held, 'peer trusted the replacement through account continuity alone');
    check(await fingerprint(alice, replacement) && await fingerprint(replacement, alice), 'peer confirmation of replacement failed');
    await checkMissingKeys(replacement, roomId, older, 'confirmed replacement');

    const newMessage = await send(replacement, 'afterReplacement', true);
    await call(replacement, 'pull');
    const [latest] = await history(replacement, roomId, [newMessage.id]);
    check((await read(replacement, latest)).body === messages.afterReplacement, 'confirmed replacement could not read new messages');

    const recovery = await open(bobName, 'RB4', false);
    for (const old of [survivor, replacement]) {
      check(await call(recovery, 'remove', { device: old.device }) === 200, 'previous device could not be revoked');
      check(await call(old, 'status') === 401, 'previous device retained an active token');
      await old.context.close();
    }
    await call(recovery, 'pull');
    await call(alice, 'pull');
    await track(recovery, alice);
    const historyAfterLoss = await history(recovery, roomId, [...olderIds, newMessage.id]);
    await checkMissingKeys(recovery, roomId, historyAfterLoss, 'all devices lost and only login available');
    const metadata = await call(recovery, 'inspectBackup', { roomId });
    check(metadata.version === backup.version && metadata.sessions.length === 1 && metadata.sessions[0] === backed.session,
      'backup did not contain exactly the intended encrypted session');

    const wrongKey = await call(recovery, 'testRecoveryKey');
    const rejected = await call(recovery, 'restoreBackup', { roomId, recoveryKey: wrongKey });
    check(rejected.importedCount === 0 && rejected.reason === 'backup-key-mismatch', 'wrong recovery material was not rejected');
    await checkMissingKeys(recovery, roomId, historyAfterLoss, 'wrong recovery material');
    const restored = await call(recovery, 'restoreBackup', { roomId, recoveryKey: backup.recoveryKey });
    check(restored.importedCount === 1 && restored.totalCount === 1, 'correct recovery material did not import the backed-up key');
    check((await call(recovery, 'decrypt', { roomId, event: historyAfterLoss[0] })).body === messages.backed,
      'backed-up history was not recoverable');
    await checkMissingKeys(recovery, roomId, historyAfterLoss.slice(1), 'sessions absent from backup');
    check((await read(recovery, historyAfterLoss[0])).reason === 'trust' &&
      (await build(recovery, messages.afterReplacement)).held, 'restoring history established device trust');
    check(await fingerprint(recovery, alice), 'recovered device could not independently confirm the historical sender');
    check((await read(recovery, historyAfterLoss[0])).body === messages.backed &&
      (await build(recovery, messages.afterReplacement)).held, 'sender confirmation did not expose only the recovered history');

    const { reference } = await alice.page.evaluate(async () => (await (await fetch('/proof')).json()));
    check(!reference.plaintextSeen && reference.saved.length === 3 && reference.saved.every(event => event.encrypted),
      'unexpected cleartext or history on the transport');
    return {
      replacement: { sameAccountSas: true, peerConfirmation: true, oldMessagesMissingKeys: 2, newMessageDecrypted: true },
      loginOnly: { ciphertexts: historyAfterLoss.length, missingKeys: 3, encryptedBackupSessions: metadata.sessions.length },
      wrongRecoveryKey: rejected.reason,
      backupRestore: { ...restored, backedMessageDecrypted: true, unbackedMessagesMissingKeys: 2, deviceTrustRestored: false },
      oldDeviceTokens: 401, plaintextSeen: reference.plaintextSeen, routes: reference.calls,
    };
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}
