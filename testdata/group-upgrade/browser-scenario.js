// Run each phase in Bob's original Chrome tab, across container changes.
async (bob, phase, {invite, origin = new URL(bob.url()).origin, state = {}}) => {
  const browser = bob.context().browser(), peers = [];
  const password = 'upgrade-fixture-only';
  const text = id => phase === 'rollback' && id === 6 ? 'RC_UPGRADE_restored' : 'RC_UPGRADE_' + id;
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const range = (first, last) => Array.from({length:last-first+1}, (_,i) => first+i);
  const button = name => bob.getByRole('button', {name, exact:true});
  const editor = bob.locator('#message');
  bob.setDefaultTimeout(12000);

  async function api(page, path, status = 200, body, membership, method = body ? 'POST' : 'GET') {
    const result = await page.evaluate(async ({path, body, method, membership}) => {
      const headers = {'Content-Type':'application/json'};
      if (membership) headers['X-RadishChat-Membership'] = membership;
      const res = await fetch('/api/v1' + path, {method, headers, body:JSON.stringify(body)});
      return {status:res.status, data:res.status === 204 ? null : await res.json()};
    }, {path, body, method, membership});
    check(result.status === status, [method, path, result.status, 'expected', status].join(' '));
    return result.data;
  }

  async function user(username, page) {
    if (!page) {
      const context = await browser.newContext();
      peers.push(context);
      page = await context.newPage();
      await page.goto(origin);
    }
    await api(page, invite ? '/register' : '/login', invite ? 201 : 200,
      {username, password, inviteCode:invite});
    return page;
  }

  const room = () => '/rooms/' + state.room;
  const messages = () => room() + '/messages';
  const request = id => ({markdown:text(id), requestId:'upgrade-fixture-id-' + text(id)});
  async function send(page, id) {
    const message = await api(page, messages(), 201, request(id));
    check(message.id === id, 'unexpected sequence');
  }
  async function history(page, query, first, last, more = false) {
    const result = await api(page, messages() + query);
    check(result.more === more && same(result.messages.map(m => m.id), range(first,last)) &&
      result.messages.every(m => m.markdown === text(m.id)), 'history ' + query + ' differs');
  }
  async function feed(last) {
    const bodies = bob.locator('.message-feed article .markdown');
    await bodies.nth(last-4).waitFor();
    check(same(await bodies.allTextContents(), range(4,last).map(text)), 'visible history differs');
  }
  async function membership() {
    const list = await api(bob, '/rooms');
    check(list.length === 1 && list[0].id === state.room && list[0].memberCount === 3, 'unexpected room');
    return list[0];
  }
  async function boundary() {
    const current = await membership();
    check(current.membershipId === state.current && current.lastMessageId === 5, 'membership or cursor changed');
    const members = await api(bob, room() + '/members', 200, undefined, state.current);
    check(same(members.map(m => m.username).sort(), ['alice','bob','carol']), 'member list changed');
    await api(bob, messages(), 404, undefined, state.old);
    await api(bob, messages(), 404, request(2), state.old);
    const denied = await api(bob, messages(), 409, request(2), state.current);
    check(same(Object.keys(denied), ['error']), 'old receipt disclosed');
    await history(bob, '?before=4', 4, 3);
    await history(bob, '?after=2', 4, 5);
    await history(bob, '?after=0', 4, 5);
  }

  async function dropReceipt() {
    const cdp = await bob.context().newCDPSession(bob);
    await cdp.send('Fetch.enable', {patterns:[{urlPattern:origin + '/api/v1' + messages(), requestStage:'Response'}]});
    const dropped = new Promise((resolve, reject) => {
      cdp.on('Fetch.requestPaused', async ({requestId, request, responseStatusCode}) => {
        try {
          if (request.method !== 'POST') return await cdp.send('Fetch.continueRequest', {requestId});
          check(responseStatusCode === 201, 'expected committed send');
          const {body, base64Encoded} = await cdp.send('Fetch.getResponseBody', {requestId});
          const receipt = JSON.parse(base64Encoded ? await bob.evaluate(value => atob(value), body) : body);
          check(receipt.id === 5 && receipt.markdown === text(5), 'wrong original receipt');
          await cdp.send('Fetch.failRequest', {requestId, errorReason:'Failed'});
          resolve({wire:request.postData, sentAt:receipt.sentAt});
        } catch (error) { reject(error); }
      });
    });
    try {
      await editor.fill(text(5));
      await button('发送').click();
      const [original] = await Promise.all([dropped, button('重试发送').waitFor()]);
      check(await editor.inputValue() === text(5), 'lost unconfirmed draft');
      return original;
    } finally {
      await cdp.detach();
    }
  }

  try {
    if (phase === 'v11') {
      const alice = await user('alice'), carol = await user('carol');
      await user('bob', bob);
      state.bob = (await api(bob, '/me')).id;
      state.entry = await bob.locator('script[type="module"][src]').getAttribute('src');
      state.room = (await api(alice, '/rooms/group', 201, {name:'Upgrade', usernames:['carol']})).id;
      await send(alice, 1);
      await api(alice, room() + '/members', 204, {username:'bob'});
      state.old = (await membership()).membershipId;
      await history(bob, '', 1, 0);
      await send(bob, 2);
      await api(alice, room() + '/members/' + state.bob, 204, undefined, undefined, 'DELETE');
      await api(bob, messages(), 404);
      await send(alice, 3);
      await api(alice, room() + '/members', 204, {username:'bob'});
      const rejoined = await membership();
      state.current = rejoined.membershipId;
      check(state.old && state.current && state.old !== state.current && !rejoined.lastMessageId, 'stale admission');
      await send(carol, 4);
      await bob.reload();
      await bob.locator('#room-' + state.room).click();
      await feed(4);
      state.pending = await dropReceipt();
      await boundary();
      await history(alice, '', 1, 5);
      return {phase, state, checks:{chrome:browser.version(), lostReceipt:5, rejoined:true}};
    }

    if (phase === 'rollback') {
      // Same host, different port and volume. Prove the old cookie reached the old binary.
      const old = await bob.goto(origin + '/api/v1/me');
      const header = await old.request().headerValue('cookie');
      check(header?.includes('__Host-radishchat_session=') && old.status() === 401, 'old session was not rejected');
      await bob.goto(origin);
      check(await bob.locator('script[type="module"][src]').getAttribute('src') === state.entry, 'wrong rollback Web');
      await bob.getByLabel('用户名', {exact:true}).fill('bob');
      await bob.getByLabel('密码', {exact:true}).fill(password);
      await button('登录').click();
      await bob.locator('#room-' + state.room).click();
      await feed(5);
      check((await api(bob, '/me')).id === state.bob, 'different account');
      await boundary();
      const alice = await user('alice');
      await history(alice, '', 1, 5);
      await history(alice, '?after=5', 6, 5);
      await send(alice, 6);
      await feed(6);
      return {phase, checks:{oldSession:401, originalHistory:5, bobHistory:[4,5], resumed:true}};
    }

    check(phase === 'v15', 'unknown phase');
    await bob.reload();
    const entry = await bob.locator('script[type="module"][src]').getAttribute('src');
    check(entry && entry !== state.entry, 'old Web bundle still loaded');
    const info = await api(bob, '/info');
    check(!info.registration && info.endToEndEncryption === false && info.encryptedChatPreview === false &&
      info.timedEncryptedChatPreview === false, 'candidate switches');
    await api(bob, '/encryption/device', 404);
    check(await bob.evaluate(async () => (await fetch('/encrypted')).status) === 404, 'candidate route enabled');
    check((await api(bob, '/me')).id === state.bob, 'upgrade lost session');
    await boundary();
    await bob.locator('#room-' + state.room).click();
    await feed(5);
    check(await editor.inputValue() === text(5), 'draft not recovered after upgrade');
    const [retry] = await Promise.all([
      bob.waitForResponse(r => r.request().method() === 'POST' && r.url() === origin + '/api/v1' + messages()),
      button('重试发送').click(),
    ]);
    const receipt = await retry.json();
    check(retry.status() === 200 && retry.request().postData() === state.pending.wire &&
      receipt.id === 5 && receipt.sentAt === state.pending.sentAt, 'changed request or receipt');
    await bob.waitForFunction(() => document.querySelector('#message').value === '');
    await api(bob, messages(), 409, {...JSON.parse(state.pending.wire), markdown:'RC_UPGRADE_modified'});
    const alice = await user('alice');
    await history(alice, '', 1, 5);
    await bob.context().setOffline(true);
    await bob.getByText('已离线', {exact:true}).waitFor();
    for (let id = 6; id <= 56; id++) await send(alice, id);
    await feed(5);
    const cursors = [];
    const observe = res => {
      if (res.url().startsWith(origin + '/api/v1' + messages() + '?after=') && res.status() === 200)
        cursors.push(Number(new URL(res.url()).searchParams.get('after')));
    };
    bob.on('response', observe);
    await bob.context().setOffline(false);
    await bob.getByText('已连接', {exact:true}).waitFor();
    await feed(56);
    bob.off('response', observe);
    check(cursors.includes(5) && cursors.indexOf(55) > cursors.indexOf(5), 'missing incremental catch-up');
    await history(bob, '?after=5', 6, 55, true);
    await history(bob, '?after=55', 56, 56);
    await history(bob, '?before=6', 4, 5);
    await history(alice, '?after=0', 1, 50, true);
    return {phase, checks:{exactRetry:receipt.id, offline:51, cursors, visible:53}};
  } catch (error) {
    // Omit browser request dumps and the generated function arguments.
    return {failure:error.message.split('\n')[0]};
  } finally {
    for (const peer of peers) await peer.close();
  }
}
