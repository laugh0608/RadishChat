async (defaultPage) => {
  const backend = "__BACKEND__";
  const browser = defaultPage.context().browser();
  const contexts = [];
  const check = (condition, message, evidence) => {
    if (!condition) throw new Error(backend + ': ' + message + (evidence ? ' ' + JSON.stringify(evidence) : ''));
  };
  const api = (page, method, args = {}) => page.evaluate(
      ({ method, args }) => window.probe[method](args), { method, args });
  const messages = {
    first: 'LOCK01_PRIVATE_OFFLINE_FIRST',
    stale: 'LOCK01_PRIVATE_PREPARED_BEFORE_REVOCATION',
    second: 'LOCK01_PRIVATE_AFTER_REVOCATION',
  };
  async function open(username, device, register) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.goto('http://127.0.0.1:19080/');
    await page.waitForFunction(() => typeof window.probe?.start === 'function');
    const identity = await api(page, 'start', { backend, username, device, register });
    return { page, ...identity };
  }
  function call(client, method, args) { return api(client.page, method, args); }
  function verify(client, peer, fingerprint = peer.fingerprint) {
    return call(client, 'confirm', { peer: peer.userId, device: peer.device, fingerprint });
  }
  function read(client, roomId, event, sender) {
    return call(client, 'read', { roomId, event, sender: sender.userId, device: sender.device });
  }
  function wire(data, eventId) { return data.find(event => event.event_id === eventId); }

  try {
    const alice = await open('alice', 'A1', true);
    const oldBob = await open('bob', 'B1', true);
    const newBob = await open('bob', 'B2', false);
    const roomId = await call(alice, 'createRoom', { peer: oldBob.userId });
    await call(oldBob, 'join', { roomId });
    await call(alice, 'pull', { roomId });
    await call(oldBob, 'pull', { roomId });
    await call(newBob, 'pull', { roomId });
    await call(alice, 'track', { users: [oldBob.userId] });
    await call(oldBob, 'track', { users: [alice.userId] });
    await call(newBob, 'track', { users: [alice.userId] });

    check(!await verify(alice, oldBob, newBob.fingerprint), 'mismatched out-of-band fingerprint accepted');
    const unverified = await call(alice, 'build', {
      roomId, peer: oldBob.userId, permittedDevice: oldBob.device, message: messages.first,
    });
    check(unverified.held, 'send before locally trusted verification did not pause');
    check(await verify(alice, oldBob) && await verify(oldBob, alice) && await verify(newBob, alice),
          'local fingerprint verification failed');
    check(!await call(alice, 'isTrusted', { peer: newBob.userId, device: newBob.device }),
          'new Bob device trusted from login alone');

    const prepared = await call(alice, 'build', {
      roomId, peer: oldBob.userId, permittedDevice: oldBob.device, message: messages.first,
    });
    check(!prepared.held && typeof prepared.content.ciphertext === 'string', 'first message not encrypted');
    const sent = await call(alice, 'send', { roomId, prepared, transaction: 'offline-first' });
    check(sent.status === 200, 'first message not delivered', sent);
    const eventId = sent.data.event_id;
    const bypass = await call(newBob, 'pull', { roomId });
    const publicWire = wire(bypass.timeline, eventId);
    check(publicWire && !(await read(newBob, roomId, publicWire, alice)).readable,
          'unconfirmed Bob device read a group key or the timeline did not contain encrypted event');
    check(!(await read(oldBob, roomId, publicWire, alice)).readable,
          'old Bob already read the message before polling its device queue');
    const caughtUp = await call(oldBob, 'pull', { roomId });
    const firstWire = wire(caughtUp.timeline, eventId);
    check(firstWire && caughtUp.encryptedDeviceMessages > 0, 'offline backlog missed ciphertext or encrypted device event');
    const firstClear = await read(oldBob, roomId, firstWire, alice);
    check(firstClear.readable && firstClear.body === messages.first, 'offline recipient could not decrypt', firstClear);

    const stale = await call(alice, 'build', { roomId, peer: oldBob.userId, permittedDevice: oldBob.device, message: messages.stale });
    check(stale.content.session_id === prepared.content.session_id, 'stale envelope did not use the old session');
    check(await call(newBob, 'remove', { device: oldBob.device }) === 200, 'device deletion failed');
    check(await call(oldBob, 'status') === 401, 'revoked device access token still works');

    const staleSent = await call(alice, 'send', { roomId, prepared: stale, transaction: 'queued-before-revoke' });
    let staleAcceptedAndReadable = false;
    if (backend === 'reference') {
      check(staleSent.status === 200, 'reference server disposition of the stale ciphertext changed', staleSent);
      const referenceHistory = await call(newBob, 'history', { roomId });
      const staleWire = wire(referenceHistory.chunk, staleSent.data.event_id);
      check(staleWire, 'accepted stale event was not returned by the reference server');
      const readByRevoked = await read(oldBob, roomId, staleWire, alice);
      staleAcceptedAndReadable = readByRevoked.readable && readByRevoked.body === messages.stale;
      check(staleAcceptedAndReadable, 'old local session unexpectedly declined a copy of stale ciphertext', readByRevoked);
    } else {
      check(staleSent.status === 409 && staleSent.data.errcode === 'PROBE_STALE_DEVICES',
            'fixture did not reject the stale device revision', staleSent);
    }

    const refresh = await call(alice, 'pull', { roomId });
    check(refresh.changedUsers.includes(oldBob.userId), 'device change absent from sync');
    check(!await call(alice, 'isTrusted', { peer: oldBob.userId, device: oldBob.device }),
          'removed device remains eligible after querying the refreshed device list');
    check(await verify(alice, newBob), 'replacement Bob device fingerprint not verified');

    const rotated = await call(alice, 'build', {
      roomId, peer: newBob.userId, permittedDevice: newBob.device, message: messages.second, rotate: true,
    });
    check(!rotated.held && rotated.content.session_id !== prepared.content.session_id, 'sending session not rotated');
    const newEvent = await call(alice, 'send', { roomId, prepared: rotated, transaction: 'after-revoke' });
    check(newEvent.status === 200, 'new message not sent', newEvent);
    const latest = await call(newBob, 'pull', { roomId });
    const secondWire = wire(latest.timeline, newEvent.data.event_id);
    check(secondWire && latest.encryptedDeviceMessages > 0, 'replacement device missed ciphertext or key');
    const secondClear = await read(newBob, roomId, secondWire, alice);
    check(secondClear.readable && secondClear.body === messages.second, 'replacement device could not read rotated session', secondClear);
    const oldCopy = await read(oldBob, roomId, secondWire, alice);
    check(!oldCopy.readable && oldCopy.reason !== 'trust', 'revoked local state was able to read a copy of new ciphertext or sender check did not run');
    check(!(await read(newBob, roomId, firstWire, alice)).readable, 'replacement device could decrypt messages from before it was approved');

    const { [backend]: proof } = await alice.page.evaluate(async () =>
      (await fetch('http://127.0.0.1:19080/proof')).json());
    check(!proof.plaintextSeen && proof.saved.every(event => event.encrypted), 'clear probe text reached the relay');
    const expectedTargets = [oldBob.userId + '/B1', newBob.userId + '/B2'];
    check(JSON.stringify(proof.keyTargets.flat()) === JSON.stringify(expectedTargets),
          'device fanout differed', proof.keyTargets);
    return {
      backend, wrongFingerprintBlocked: true, offlineCiphertextDecrypted: true,
      unconfirmedDeviceBlocked: true, revokedTokenStatus: 401,
      staleSendStatus: staleSent.status, staleAcceptedAndReadable, rotatedNewMessageDecrypted: true,
      revokedDeviceCannotDecryptNew: true, replacementCannotDecryptOld: true,
      plaintextSeenAtRelay: proof.plaintextSeen, keyTargets: proof.keyTargets,
      routes: proof.calls, eventIds: proof.saved.map(event => event.eventId),
    };
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}
