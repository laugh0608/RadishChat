async (defaultPage) => {
  const backend = '__BACKEND__';
  const browser = defaultPage.context().browser();
  const contexts = [];
  const message = 'LOCK01_PRIVATE_AFTER_SAS';
  const check = (condition, label, evidence) => {
    if (!condition) throw new Error(backend + ': ' + label + (evidence ? ' ' + JSON.stringify(evidence) : ''));
  };
  const same = (first, second) => JSON.stringify(first) === JSON.stringify(second);
  const call = (client, method, args = {}) => client.page.evaluate(
    ({ method, args }) => window.probe[method](args), { method, args });

  async function open(username, device, register) {
    const context = await browser.newContext();
    contexts.push(context);
    const client = { page: await context.newPage() };
    await client.page.goto('http://127.0.0.1:19080/');
    await client.page.waitForFunction(() => typeof window.probe?.start === 'function');
    return { ...client, ...await call(client, 'start', { backend, username, device, register }) };
  }

  const action = (client, other, flowId, operation, comparedEmoji) => call(client, 'sasAction', {
    peer: other.userId, flowId, action: operation, comparedEmoji,
  });
  const state = (client, other, flowId) => call(client, 'sasState', { peer: other.userId, flowId });
  const trusted = (client, other) => call(client, 'isTrusted', { peer: other.userId, device: other.device });
  const proof = client => client.page.evaluate(async mode => (await (await fetch('/proof')).json())[mode], backend);

  async function startSas(alice, bob) {
    const flowId = await call(alice, 'requestSas', { peer: bob.userId, device: bob.device });
    await call(bob, 'pull');
    const request = await state(bob, alice, flowId);
    check(request?.phase === 'Requested' && request.device === alice.device, 'request was not received for the expected device', request);
    await action(bob, alice, flowId, 'ready');
    await call(alice, 'pull');
    const ready = await state(alice, bob, flowId);
    check(ready?.phase === 'Ready' && ready.device === bob.device, 'peer did not signal ready', ready);
    await action(alice, bob, flowId, 'start');
    await call(bob, 'pull');
    await action(bob, alice, flowId, 'accept');
    await call(alice, 'pull');
    await call(bob, 'pull');
    await call(alice, 'pull');
    const a = await state(alice, bob, flowId);
    const b = await state(bob, alice, flowId);
    check(a?.emoji.length === 7 && a.decimals.length === 3 && same(a.emoji, b?.emoji) && same(a.decimals, b?.decimals),
      'SAS was not available and identical on both clients', [a?.phase, b?.phase]);
    return { flowId, aliceEmoji: a.emoji, bobEmoji: b.emoji };
  }

  async function checkCancelled(alice, bob, flowId, code) {
    const a = await state(alice, bob, flowId);
    const b = await state(bob, alice, flowId);
    check([a, b].every(side => side?.phase === 'Cancelled' && side.code === code), 'incorrect cancellation', [a, b]);
    check(!await trusted(alice, bob) && !await trusted(bob, alice), 'cancelled flow trusted a peer');
    return [a.code, b.code];
  }

  try {
    const alice = await open('sas_alice', 'SASA', true);
    const bob = await open('sas_bob', 'SASB', true);
    const otherBob = await open('sas_bob', 'SASB2', false);
    const roomId = await call(alice, 'createRoom', { peer: bob.userId });
    await call(bob, 'join', { roomId });
    await call(alice, 'pull', { roomId });
    await call(bob, 'pull', { roomId });
    await call(otherBob, 'pull', { roomId });
    await call(alice, 'track', { users: [bob.userId] });
    await call(bob, 'track', { users: [alice.userId] });
    await call(otherBob, 'track', { users: [alice.userId] });
    const build = () => call(alice, 'build', { roomId, peer: bob.userId, permittedDevice: bob.device, message });
    check((await build()).held && !await trusted(bob, alice), 'login alone enabled encrypted send');

    const mismatch = await startSas(alice, bob);
    const incorrect = mismatch.bobEmoji.map((item, index) => index === 0 ? (item + 1) % 64 : item);
    await action(alice, bob, mismatch.flowId, 'compare', incorrect);
    await call(bob, 'pull');
    const mismatchCodes = await checkCancelled(alice, bob, mismatch.flowId, 'm.mismatched_sas');
    check((await build()).held, 'SAS mismatch enabled encrypted send');

    const aborted = await startSas(alice, bob);
    await action(alice, bob, aborted.flowId, 'compare', aborted.bobEmoji);
    await call(bob, 'pull');
    const first = await state(alice, bob, aborted.flowId);
    const second = await state(bob, alice, aborted.flowId);
    check(first.confirmedHere && !second.confirmedHere && first.phase !== 'Done' && second.phase !== 'Done',
      'one-sided confirmation completed verification', [first.phase, second.phase]);
    check(!await trusted(alice, bob) && !await trusted(bob, alice) && (await build()).held,
      'one-sided confirmation enabled encrypted send');
    await action(bob, alice, aborted.flowId, 'cancel');
    await call(alice, 'pull');
    const cancelCodes = await checkCancelled(alice, bob, aborted.flowId, 'm.user');
    check((await build()).held, 'manual cancellation enabled encrypted send');
    const before = await proof(alice);
    check(before.keyTargets.length === 0 && before.saved.length === 0 && before.verification.cancel >= 2 && !before.verification.done,
      'failed verification produced a delivery or lacked cancellation events', before);

    const accepted = await startSas(alice, bob);
    await action(alice, bob, accepted.flowId, 'compare', accepted.bobEmoji);
    await call(bob, 'pull');
    await action(bob, alice, accepted.flowId, 'compare', accepted.aliceEmoji);
    await call(alice, 'pull');
    await call(bob, 'pull');
    const a = await state(alice, bob, accepted.flowId);
    const b = await state(bob, alice, accepted.flowId);
    check(a?.phase === 'Done' && b?.phase === 'Done', 'both confirmations did not complete SAS', [a, b]);
    check(await trusted(alice, bob) && await trusted(bob, alice), 'completed SAS did not establish device trust');
    check(!await trusted(alice, otherBob), 'another device inherited trust from the verified device');

    const prepared = await build();
    check(!prepared.held && typeof prepared.content?.ciphertext === 'string', 'trusted recipient still held send');
    const sent = await call(alice, 'send', { roomId, prepared, transaction: 'sas-complete' });
    check(sent.status === 200, 'encrypted event was not sent', sent.status);
    const { timeline } = await call(bob, 'pull', { roomId });
    const event = timeline.find(item => item.event_id === sent.data.event_id);
    check(event && (await call(bob, 'read', { roomId, event, sender: alice.userId, device: alice.device })).body === message,
      'verified peer did not decrypt the message');
    const otherSync = await call(otherBob, 'pull', { roomId });
    check(otherSync.encryptedDeviceMessages === 0 && otherSync.timeline.some(item => item.event_id === sent.data.event_id),
      'unverified account sibling received a key or missed the encrypted timeline');
    const after = await proof(alice);
    check(!after.plaintextSeen && same(after.keyTargets.flat(), [bob.userId + '/' + bob.device]) &&
      after.saved.length === 1 && after.saved[0].encrypted && after.verification.done >= 2,
      'unexpected verification or ciphertext delivery metadata', after);
    return {
      backend, equalEmoji: 7, equalDecimals: 3, mismatchCodes, cancelCodes, oneSidedSendHeld: true,
      phases: [a.phase, b.phase], bothTrusted: true, confirmedPeerDecrypted: true,
      otherDeviceKeys: otherSync.encryptedDeviceMessages, plaintextSeen: after.plaintextSeen,
      verificationEvents: after.verification, routes: after.calls,
    };
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}
