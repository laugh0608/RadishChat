// Run each phase in Bob's original Chrome tab, across container changes.
async (bob, phase, {invite, origin = new URL(bob.url()).origin, state = {}, reconnectAt, rotated}) => {
  const sameOrigin = reconnectAt !== undefined;
  const context = bob.context();
  const [first, late] = context.pages();
  if (sameOrigin) bob = first;
  const browser = context.browser(), peers = [];
  const password = 'upgrade-fixture-only';
  const originalText = id => 'RC_UPGRADE_' + id;
  const text = id => phase === 'rollback' && id >= 6 ? 'RC_UPGRADE_restored_' + id : originalText(id);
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
  async function history(page, query, first, last, more = false, key) {
    const result = await api(page, messages() + query, 200, undefined, key);
    check(result.more === more && same(result.messages.map(m => m.id), range(first,last)) &&
      result.messages.every(m => m.markdown === text(m.id)), 'history ' + query + ' differs');
  }
  const visible = page => page.locator('.message-feed article .markdown');
  const bundle = page => page.locator('script[type="module"][src]').getAttribute('src');
  async function feed(last, page = bob) {
    const bodies = visible(page);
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

  async function checkRotation() {
    const current = await membership();
    const key = current.membershipId;
    check(key && new Set([state.old, state.current, key]).size === 3 && current.lastMessageId === 5,
      'restore retained old membership or changed cursor');
    for (const [index, old] of [state.old, state.current].entries()) {
      await api(bob, room() + '/members', 404, undefined, old);
      await api(bob, messages(), 404, undefined, old);
      await api(bob, messages(), 404, request(100 + index), old);
      await api(bob, messages() + '/4/reports', 404, {reason:'other'}, old);
      await api(bob, room() + '/leave', 404, {}, old);
    }
    const denied = await api(bob, messages(), 409, request(2), key);
    check(same(Object.keys(denied), ['error']), 'old receipt disclosed');
    await history(bob, '?before=4', 4, 3, false, key);
    await history(bob, '?after=2', 4, 5, false, key);
    await history(bob, '?after=0', 4, 5, false, key);
    await history(bob, '?after=0', 4, 5);
    return key;
  }

  async function dropReceipt(page, id) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Fetch.enable', {patterns:[{urlPattern:origin + '/api/v1' + messages(), requestStage:'Response'}]});
    const dropped = new Promise((resolve, reject) => {
      cdp.on('Fetch.requestPaused', async ({requestId, request, responseStatusCode}) => {
        try {
          if (request.method !== 'POST') return await cdp.send('Fetch.continueRequest', {requestId});
          check(responseStatusCode === 201, 'expected committed send');
          const {body, base64Encoded} = await cdp.send('Fetch.getResponseBody', {requestId});
          const receipt = JSON.parse(base64Encoded ? await page.evaluate(value => atob(value), body) : body);
          check(receipt.id === id && receipt.markdown === text(id), 'wrong original receipt');
          await cdp.send('Fetch.failRequest', {requestId, errorReason:'Failed'});
          resolve({wire:request.postData, sentAt:receipt.sentAt});
        } catch (error) { reject(error); }
      });
    });
    try {
      const input = page.locator('#message');
      await input.fill(text(id));
      await page.getByRole('button', {name:'发送', exact:true}).click();
      const [original] = await Promise.all([dropped, page.getByRole('button', {name:'重试发送'}).waitFor()]);
      check(await input.inputValue() === text(id), 'lost unconfirmed draft');
      return original;
    } finally {
      await cdp.detach();
    }
  }

  const draft = page => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)),
    'radishchat.draft.' + state.bob + ':' + state.room + ':' + state.current);
  async function pending(page, id) {
    const saved = await draft(page);
    return saved?.text === originalText(id) && saved.requestId === state.requests[id] &&
      await page.locator('#message').inputValue() === saved.text &&
      await page.getByRole('button', {name:'重试发送'}).isVisible();
  }
  async function openHistory(page, last) {
    await page.locator('#room-' + state.room).click();
    await page.locator('.older').click();
    await feed(last, page);
  }
  async function offline() {
    await context.setOffline(true);
    for (const page of context.pages()) await page.getByText('已离线', {exact:true}).waitFor();
  }

  async function revisit(page) {
    // Chrome can combine a wire 304 with cached HTML into an apparent 200.
    const cdp = await context.newCDPSession(page);
    const dates = new Map(), statuses = new Map();
    let documentId;
    try {
      await cdp.send('Network.enable');
      cdp.on('Network.requestWillBeSent', event => {
        if (event.type === 'Document' && event.request.url === origin + '/') documentId = event.requestId;
      });
      cdp.on('Network.requestWillBeSentExtraInfo', event => {
        const header = Object.entries(event.headers).find(([key]) => key.toLowerCase() === 'if-modified-since');
        if (header) dates.set(event.requestId, header[1]);
      });
      cdp.on('Network.responseReceivedExtraInfo', event => {
        statuses.set(event.requestId, event.statusCode);
      });
      await page.reload();
      const entry = await bundle(page);
      check(entry === state.entry || entry === state.upgraded, 'unknown Web entry');
      check(statuses.has(documentId), 'missing document response status');
      return {since:dates.get(documentId), status:statuses.get(documentId), web:entry === state.entry ? 'P2' : 'P3'};
    } finally {
      await cdp.detach();
    }
  }

  async function resumeLateTab(alice) {
    // Restore real network access only after the other tab has installed the new session cookie.
    await offline();
    await late.unroute('**/api/v1/**');
    for (let id = 7; id <= reconnectAt; id++) await send(alice, id);
    const [list, read] = await Promise.all([
      late.waitForResponse(r => r.url() === origin + '/api/v1/rooms' && r.status() === 200),
      late.waitForResponse(r => r.url().startsWith(origin + '/api/v1' + messages()) && r.status() === 200),
      context.setOffline(false),
    ]);
    const [room] = await list.json();
    check(room.id === state.room && room.membershipId === state.current && room.lastMessageId === reconnectAt,
      'wrong room on reconnect');
    await late.getByText('已连接', {exact:true}).waitFor();
    const after = new URL(read.url()).searchParams.get('after');
    const received = (await read.json()).messages.length;
    const initial = await visible(late).allTextContents();
    const reused = range(6,58);
    const oldAtReconnect = reused.filter(id => initial.includes(originalText(id))).length;
    const pendingAtReconnect = await pending(late, 58);

    // End every run just beyond the old cursor. Compare both UIs with authoritative history.
    for (let id = reconnectAt + 1; id <= 59; id++) await send(alice, id);
    await feed(59);
    await late.getByText(text(59), {exact:true}).waitFor();
    await history(alice, '?after=5', 6, 55, true);
    await history(alice, '?after=55', 56, 59);
    const bodies = await visible(late).allTextContents();
    const old = reused.filter(id => bodies.includes(originalText(id))).length;
    const missing = reused.filter(id => !bodies.includes(text(id))).length;
    const mixed = !same(bodies, range(4,59).map(text));
    const pendingAt59 = await pending(late, 58);
    const reload = await revisit(late);
    await openHistory(late, 59);
    const pendingAfterReload = await pending(late, 58);
    // Separate stale HTML from sessionStorage by loading a fresh P2 entry in the same tab.
    await late.goto(origin + '/?rollback-late');
    check(await bundle(late) === state.entry, 'wrong late Web control');
    await openHistory(late, 59);
    const pendingInP2 = await pending(late, 58);
    await history(alice, '?after=59', 60, 59);
    return {last:room.lastMessageId, after, received, oldAtReconnect, new6:initial.includes(text(6)), pendingAtReconnect,
      old, missing, mixed, pendingAt59, reload, reloadHistory:true, pendingAfterReload, pendingInP2};
  }

  try {
    if (phase === 'v11') {
      const alice = await user('alice'), carol = await user('carol');
      await user('bob', bob);
      state.bob = (await api(bob, '/me')).id;
      state.entry = await bundle(bob);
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
      state.pending = await dropReceipt(bob, 5);
      await boundary();
      await history(alice, '', 1, 5);
      return {phase, state, checks:{chrome:browser.version(), lostReceipt:5, rejoined:true}};
    }

    if (phase === 'prepare-tabs') {
      state.upgraded = await bundle(bob);
      check(state.upgraded && state.upgraded !== state.entry, 'missing P3 entry');
      const other = await context.newPage();
      await other.goto(origin);
      await openHistory(other, 56);
      state.requests = {};
      for (const [page, id] of [[bob,57], [other,58]]) {
        state.requests[id] = JSON.parse((await dropReceipt(page, id)).wire).requestId;
        check(state.requests[id] && await pending(page, id), 'missing per-tab request');
      }
      await feed(58);
      await feed(58, other);
      await offline();
      return {phase, state, checks:{offlineTabs:2, visibleThrough:58, lostReceipts:[57,58]}};
    }

    if (phase === 'rollback') {
      let old, firstReload, late401 = 0, latePosts = 0;
      if (sameOrigin) {
        check(context.pages().length === 2 && await pending(bob,57) && await pending(late,58), 'lost original tabs');
        for (const page of [bob, late]) {
          check(new URL(page.url()).origin === origin && !await page.evaluate(() => navigator.onLine), 'tab changed');
        }
        late.setDefaultTimeout(12000);
        late.on('response', r => { if (r.status() === 401) late401++; });
        late.on('request', r => { if (r.method() === 'POST' && r.url() === origin + '/api/v1' + messages()) latePosts++; });
        await late.route('**/api/v1/**', route => route.abort('internetdisconnected'));
        [old] = await Promise.all([
          bob.waitForResponse(r => r.url() === origin + '/api/v1/rooms' && r.status() === 401),
          context.setOffline(false),
        ]);
        await bob.getByLabel('用户名', {exact:true}).waitFor();
        check(!await visible(bob).count() && !await editor.count() && !await draft(bob), '401 retained chat state');
      } else {
        old = await bob.goto(origin + '/api/v1/me');
      }
      const header = await old.request().headerValue('cookie');
      check(header?.includes('__Host-radishchat_session=') && old.status() === 401, 'old session was not rejected');
      if (sameOrigin) firstReload = await revisit(bob);
      // Use an uncached URL for the control login. Keep its cookie and origin unchanged.
      const control = await bob.goto(sameOrigin ? origin + '/?rollback-control' : origin);
      check(await bundle(bob) === state.entry, 'wrong rollback Web');
      await bob.getByLabel('用户名', {exact:true}).fill('bob');
      await bob.getByLabel('密码', {exact:true}).fill(password);
      await button('登录').click();
      await bob.locator('#room-' + state.room).click();
      await feed(5);
      check(!await editor.inputValue() && !await draft(bob), 'unexpected draft after login');
      check((await api(bob, '/me')).id === state.bob, 'different account');
      if (rotated) {
        await checkRotation();
        return {phase, checks:{oldSession:401, rejected:10, beforeJoin:409, visible:[4,5], optionalHeader:true}};
      }
      await boundary();
      const alice = await user('alice');
      await history(alice, '', 1, 5);
      await history(alice, '?after=5', 6, 5);
      await send(alice, 6);
      await feed(6);
      if (sameOrigin) {
        const result = await resumeLateTab(alice);
        check(late401 === 0 && latePosts === 0, 'late tab saw 401 or tried to resend');
        const p2Modified = await control.headerValue('last-modified');
        const stale = firstReload.web !== 'P2' || result.reload.web !== 'P2' ||
          result.oldAtReconnect > 0 || result.mixed || result.pendingAtReconnect ||
          result.pendingAt59 || result.pendingAfterReload || result.pendingInP2;
        return {phase, state:stale, checks:{oldSession:401, cleared:true, firstReload, p2Modified,
          late401, latePosts, ...result}};
      }
      return {phase, checks:{oldSession:401, originalHistory:5, bobHistory:[4,5], resumed:true}};
    }

    check(phase === 'v15', 'unknown phase');
    await bob.reload();
    const entry = await bundle(bob);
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
