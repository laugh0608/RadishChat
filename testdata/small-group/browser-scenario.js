// All user actions go through the rendered Web UI. Only transport faults are injected.
async (owner, {phase, invite, password}) => {
  const browser = owner.context().browser(), origin = new URL(owner.url()).origin;
  const peers = [], errors = [], checks = [];
  const group = '清晨小队', bot = '集合提醒';
  const names = ['alba', 'basil', 'cedar'];
  const lines = [
    '周日骑行，先在北门集合？', '我先确认一下哪条路好走。',
    '北门施工，改在**南门碰面**可以吗？', '我可以。几点出发？',
    '早上八点半，沿河骑到桥边。', '我带打气筒，在南门等你们。',
    '八点半到南门，我带水。', '好的，周日见！',
    '回来确认一下，还是八点半吗？', '对，八点半，南门见。',
    '我们从桥边折返。', '我重新进群了，请再说一下集合点。', '八点半在南门碰面。'
  ];
  let step = 'open';
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  const btn = (p, name) => p.getByRole('button', {name, exact:true});
  const input = p => p.getByRole('textbox', {name:/^消息/});
  const room = p => p.getByRole('navigation', {name:'会话列表'}).getByRole('button', {name:new RegExp(group)});
  const see = (p, text) => p.getByText(text, {exact:true}).waitFor();
  const network = (p, text) => see(p, text);
  const focused = target => target.evaluate(el => el.ownerDocument.activeElement === el);
  const plain = i => lines[i].replaceAll('**', '');
  const groupMessages = p => p.locator('.message-feed article .markdown');
  async function tabTo(p, target) {
    await target.waitFor();
    for (let i = 0; i < 32; i++) {
      if (await focused(target)) return;
      await p.keyboard.press('Tab');
    }
    throw new Error('keyboard target unreachable');
  }
  async function activate(p, target) {
    await tabTo(p, target);
    await p.keyboard.press('Enter');
  }
  async function type(p, target, text) {
    await target.click();
    await p.keyboard.type(text);
  }
  async function watch(p, method, suffix, status, act) {
    const [response] = await Promise.all([p.waitForResponse(r =>
      r.request().method() === method && new URL(r.url()).pathname.endsWith(suffix)), act()]);
    check(response.status() === status, method + ' ' + suffix + ' returned ' + response.status());
    return response;
  }
  async function member(width, height) {
    const context = await browser.newContext({viewport:{width, height}});
    peers.push(context);
    const page = await context.newPage();
    observe(page);
    await page.goto(origin);
    return page;
  }
  function observe(p) {
    p.setDefaultTimeout(10000);
    p.on('pageerror', e => errors.push(e.name));
  }
  async function ready(p, username) {
    await see(p, '@' + username);
    await network(p, '已连接');
    check(await focused(p.getByRole('heading', {name:'会话', exact:true})), 'missing list focus');
    check(!await p.getByText('加密私聊 · 候选').count(), 'unexpected preview');
  }
  async function register(p, username, keyboard = false) {
    step = 'register ' + username;
    const start = btn(p, '没有账号？在此服务器注册');
    if (keyboard) await activate(p, start);
    else await start.click();
    await tabTo(p, p.getByLabel('用户名'));
    for (const value of [username, username, password, keyboard ? 'invalid' : invite]) {
      await p.keyboard.type(value);
      await p.keyboard.press('Tab');
    }
    const submit = () => p.keyboard.press('Enter');
    if (keyboard) {
      await watch(p, 'POST', '/register', 403, submit);
      await see(p, '请输入有效的邀请码');
      await p.keyboard.press('Shift+Tab');
      check(await focused(p.getByLabel('邀请码')), 'cannot correct invite');
      await p.keyboard.press('ControlOrMeta+a');
      await p.keyboard.type(invite);
      await p.keyboard.press('Tab');
    }
    await watch(p, 'POST', '/register', 201, submit);
    await ready(p, username);
  }
  async function login(p, username, correct = false) {
    step = 'return ' + username;
    await see(p, '登录聊天');
    check(!await btn(p, '没有账号？在此服务器注册').count(), 'registration still offered');
    await tabTo(p, p.getByLabel('用户名'));
    await p.keyboard.type(username);
    await p.keyboard.press('Tab');
    await p.keyboard.type(correct ? 'invalid-password' : password);
    await p.keyboard.press('Tab');
    const submit = () => p.keyboard.press('Enter');
    if (correct) {
      await watch(p, 'POST', '/login', 401, submit);
      await see(p, '用户名或密码不正确');
      await p.keyboard.press('Shift+Tab');
      check(await focused(p.getByLabel('密码', {exact:true})), 'cannot correct password');
      await p.keyboard.press('ControlOrMeta+a');
      await p.keyboard.type(password);
      await p.keyboard.press('Tab');
    }
    await watch(p, 'POST', '/login', 200, submit);
    await ready(p, username);
  }
  async function enter(p, keyboard = false) {
    if (keyboard) await activate(p, room(p));
    else await room(p).click();
    const heading = p.getByRole('heading', {name:group});
    await heading.waitFor();
    check(await focused(heading), 'missing group focus');
    const notice = p.locator('#conversation-privacy');
    check(await notice.isVisible() && await heading.getAttribute('aria-describedby') === 'conversation-privacy', 'group privacy link');
    const text = await notice.innerText();
    check(['本次加入后','服务器保存正文','数据库或备份','群 Bot 无权读取聊天正文和群历史'].every(
      part => text.includes(part)), 'missing privacy disclosure');
    if (keyboard) {
      await p.keyboard.press('Tab');
      check(await focused(btn(p, '跳到消息编辑区')), 'skip link');
      await p.keyboard.press('Enter');
      check(await focused(input(p)), 'missing editor focus');
    }
  }
  async function history(p, start, end) {
    await see(p, plain(end));
    const bodies = await groupMessages(p).allTextContents();
    const expected = lines.slice(start, end + 1).map(line => line.replaceAll('**',''));
    check(JSON.stringify(bodies) === JSON.stringify(expected), 'wrong history ' + start + '-' + end);
    check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 &&
      document.querySelector('.message-feed').clientHeight > 0), 'layout overflow or hidden chat');
  }
  async function send(p, i, shortcut = false) {
    step = 'send ' + i;
    check(await input(p).inputValue() === '', 'draft unexpectedly present');
    if (shortcut) {
      await tabTo(p, input(p));
      await p.keyboard.type(lines[i]);
    } else await type(p, input(p), lines[i]);
    if (i === 2) {
      await btn(p, '预览').click();
      await see(p.locator('.preview strong'), '南门碰面');
      await btn(p, '返回编辑').click();
    }
    await watch(p, 'POST', '/messages', 201, () =>
      shortcut ? p.keyboard.press('Control+Enter') : btn(p, '发送').click());
    await p.waitForFunction(() => document.querySelector('#message')?.value === '');
    check(await focused(input(p)), 'editor lost focus after send');
  }
  async function addThird() {
    await btn(owner, '成员').click();
    await type(owner, owner.getByLabel('添加成员'), names[2]);
    await btn(owner, '添加').click();
    await see(owner.locator('.members'), '@' + names[2]);
    await btn(owner, '成员').click();
  }
  async function logout(p, keyboard = false) {
    for (const name of ['返回会话列表', '退出']) {
      if (keyboard) await activate(p, btn(p, name));
      else await btn(p, name).click();
    }
    await see(p, '登录聊天');
    check(!await groupMessages(p).count(), 'chat retained after logout');
  }
  async function retry(p) {
    step = 'drop receipt';
    const cdp = await p.context().newCDPSession(p);
    await cdp.send('Fetch.enable', {patterns:[{urlPattern:origin + '/api/v1/rooms/*/messages', requestStage:'Response'}]});
    try {
      const dropped = new Promise((resolve, reject) => {
        cdp.on('Fetch.requestPaused', async ({requestId, request, responseStatusCode}) => {
          try {
            if (request.method !== 'POST') return await cdp.send('Fetch.continueRequest', {requestId});
            check(responseStatusCode === 201, 'message not committed');
            const {body, base64Encoded} = await cdp.send('Fetch.getResponseBody', {requestId});
            const json = base64Encoded ? await p.evaluate(b => atob(b), body) : body;
            const receipt = JSON.parse(json);
            await cdp.send('Fetch.failRequest', {requestId, errorReason:'Failed'});
            resolve({wire:request.postData, id:receipt.id, sentAt:receipt.sentAt});
          } catch (e) { reject(e); }
        });
      });
      await p.keyboard.press('Control+Enter');
      const [saved] = await Promise.all([dropped, see(p, '未收到发送确认。草稿已保留，可重试发送。')]);
      check(await input(p).inputValue() === lines[6], 'lost unconfirmed draft');
      await history(owner, 0, 6);
      step = 'retry from button';
      await cdp.send('Fetch.disable');
      const retry = await watch(p, 'POST', '/messages', 200, () => activate(p, btn(p, '重试发送')));
      const result = await retry.json();
      check(saved.wire === retry.request().postData() && result.id === saved.id && result.sentAt === saved.sentAt,
        'changed request or receipt');
      await p.waitForFunction(() => document.querySelector('#message').value === '');
      checks.push('committed-retry-same-id');
    } finally {
      await cdp.detach();
    }
  }
  async function report(b) {
    step = 'report disclosure';
    const last = b.locator('.message-feed article').last();
    await activate(b, btn(last, '举报此消息'));
    await see(last, '提交后，本实例的维护者可查看这条消息。');
    // Headless macOS does not drive the native popup with arrows. Use type-ahead
    // on the focused select. keyboard.type would insert CJK text without a char event.
    const reason = last.getByLabel('举报原因');
    await tabTo(b, reason);
    const cdp = await b.context().newCDPSession(b);
    try {
      await cdp.send('Input.dispatchKeyEvent', {type:'rawKeyDown', key:'其'});
      await cdp.send('Input.dispatchKeyEvent', {type:'char', key:'其', text:'其', unmodifiedText:'其'});
      await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'其'});
    } finally {
      await cdp.detach();
    }
    check(await reason.inputValue() === 'other', 'reason not selected');
    step = 'report submit';
    const submitted = await watch(b, 'POST', '/reports', 201, () => activate(b, btn(last, '提交举报')));
    check(submitted.request().postDataJSON().reason === 'other', 'incorrect report reason');
    await last.getByText(/^已提交举报，编号 \d+$/).waitFor();
    checks.push('report-notice-and-receipt');

  }
  // Observe an already connected peer. A poll or the initial frame on reconnect
  // must not pass as a hint caused by the write.
  async function crossAccount(peer, suffix, target, write) {
    await network(peer, '已连接');
    const cdp = await peer.context().newCDPSession(peer);
    let sync = false, reconnect = false, refreshed = false;
    const observeList = response => {
      if (sync && response.request().method() === 'GET' && response.status() === 200 &&
          new URL(response.url()).pathname.endsWith(suffix)) refreshed = true;
    };
    try {
      await cdp.send('Network.enable');
      cdp.on('Network.eventSourceMessageReceived', ({eventName, data}) => {
        if (eventName === 'sync' && data === '{}') sync = true;
      });
      cdp.on('Network.requestWillBeSent', ({type}) => {
        if (type === 'EventSource') reconnect = true;
      });
      peer.on('response', observeList);
      await write();
      const start = Date.now();
      await target.waitFor({timeout:5000});
      const elapsed = Date.now() - start;
      check(sync && !reconnect, 'missing sync on existing connection');
      check(refreshed, 'no list refresh after sync');
      return elapsed;
    } finally {
      peer.off('response', observeList);
      await cdp.detach();
    }
  }
  const ping = b => btn(b, '向 ' + bot + ' 发送 ping');
  const receive = '接收成员发给此 Bot 的命令';
  const reply = '在群里回复此 Bot 收到的命令';
  async function rejectDuringPreview(c, id) {
    step = 'reject while an older preview is in flight';
    const field = owner.getByLabel('待安装 Bot ID');
    await type(owner, field, id);
    await btn(owner, '查看 Bot 权限').click();
    await btn(owner, '确认安装').click();
    await see(owner, '待 Bot 所有者审批');
    await btn(c, '拒绝安装').waitFor({timeout:5000});
    await type(owner, field, id);
    const cdp = await owner.context().newCDPSession(owner);
    try {
      await cdp.send('Fetch.enable', {patterns:[{
        urlPattern:origin + '/api/v1/rooms/*/bots/' + id + '/installation', requestStage:'Response'
      }]});
      const paused = new Promise(resolve => cdp.once('Fetch.requestPaused', resolve));
      await btn(owner, '查看 Bot 权限').click();
      const {requestId, responseStatusCode} = await paused;
      check(responseStatusCode === 200, 'preview failed');
      const grant = await owner.locator('#group-bots [data-installation]').getAttribute('data-installation');
      await watch(c, 'DELETE', '/bot-installations/' + grant, 204, () => btn(c, '拒绝安装').click());
      await owner.getByText('本群暂无 Bot 安装。', {exact:true}).waitFor({timeout:5000});
      await cdp.send('Fetch.continueRequest', {requestId});
      await owner.locator('#group-bots input:enabled').first().waitFor();
      check(!await owner.locator('.bot-preview').count(), 'late preview restored a rejected installation');
      await see(c, '暂无群安装。');
      checks.push('late-preview-discarded');
    } finally {
      await cdp.detach();
    }
  }
  async function installation(b, c) {
    step = 'create bot as third member';
    await btn(c, '返回会话列表').click();
    await btn(c, '管理 Bot').click();
    await type(c, c.getByLabel('Bot 名称'), bot);
    await btn(c, '创建 Bot').click();
    const id = await c.getByLabel('Bot ID', {exact:true}).inputValue();
    await see(c, '暂无群安装。');
    step = 'request installation';
    await btn(owner, '群 Bot').click();
    await rejectDuringPreview(c, id);
    step = 'preview a fresh request';
    await btn(owner, '查看 Bot 权限').click();
    await owner.getByRole('checkbox', {name:receive}).click();
    await owner.getByRole('checkbox', {name:reply}).click();
    step = 'keep unsubmitted permissions across a background refresh';
    const refresh = await owner.waitForResponse(r => r.request().method() === 'GET' &&
      new URL(r.url()).pathname.endsWith('/bot-installations'), {timeout:15000});
    check(refresh.status() === 200 && (await refresh.json()).length === 0, 'unexpected pre-install list');
    check(await owner.getByRole('checkbox', {name:receive}).isChecked() &&
      await owner.getByRole('checkbox', {name:reply}).isChecked(), 'permission choices lost');
    checks.push('pre-install-refresh');
    step = 'observe application';
    checks.push({pendingMs:await crossAccount(c, '/bots/' + id + '/installations', btn(c, '批准安装'),
      () => watch(owner, 'PUT', '/installation', 200, () => btn(owner, '确认安装').click()))});
    await see(owner, '待 Bot 所有者审批');
    await type(owner, owner.getByLabel('待安装 Bot ID'), id);
    await btn(owner, '查看 Bot 权限').click();
    await see(owner.locator('.bot-preview'), '待 Bot 所有者审批');
    await activate(b, btn(b, '群 Bot'));
    await see(b, '本群暂无已生效的 Bot。');
    check(!await ping(b).count(), 'pending bot available');
  }
  async function approve(b, c) {
    step = 'approve installation';
    checks.push({activeMs:await crossAccount(b, '/bot-installations', b.getByText('已生效', {exact:true}),
      () => watch(c, 'POST', '/approve', 204, () => btn(c, '批准安装').click()))});
    await owner.locator('#group-bots [data-installation]').getByText('已生效', {exact:true}).waitFor({timeout:5000});
    check(!await owner.locator('.bot-preview').count(), 'stale pending preview');
    checks.push('stale-preview-cleared');
    const grants = await b.locator('.bot-permissions li').allTextContents();
    check(grants.length === 3 && ['查看此 Bot 在本群的安装信息和权限', receive, reply].every(
      permission => grants.includes(permission)), 'wrong grants');
    checks.push('permissions-and-approval');
    step = 'logout';
    await activate(b, btn(b, '群 Bot'));
    await btn(owner, '群 Bot').click();
    await btn(c, '返回会话').click();
    await enter(c);
    await history(c, 2, 7);
    for (const p of [b, c, owner]) await logout(p, p === b);
    checks.push('logout');
  }
  async function remove(b, c) {
    step = 'member ping after login';
    await btn(owner, '群 Bot').click();
    await activate(b, btn(b, '群 Bot'));
    await see(b, '已生效');
    await btn(c, '群 Bot').click();
    await ping(c).waitFor();
    await watch(b, 'POST', '/commands', 202, () => activate(b, ping(b)));
    await see(b, '已向 ' + bot + ' 提交 ping');
    step = 'remove installation';
    const deleteButton = btn(owner, '移除安装');
    await deleteButton.waitFor();
    const installation = await owner.locator('#group-bots [data-installation]').getAttribute('data-installation');
    // Delay only C's list requests. B observes the real refresh independently,
    // while C can still click the old button and exercise server authorization.
    const cdp = await c.context().newCDPSession(c);
    try {
      await cdp.send('Fetch.enable', {patterns:[{urlPattern:origin + '/api/v1/rooms/*/bot-installations'}]});
      checks.push({removalMs:await crossAccount(b, '/bot-installations', b.getByText(/原安装已移除，原授权已结束/),
        () => watch(owner, 'DELETE', '/bot-installations/' + installation, 204, () => deleteButton.click()))});
      await watch(c, 'POST', '/commands', 404, () => ping(c).click());
      await see(c, 'Bot、群组或安装授权不存在');
      checks.push('stale-button-rejected');
    } finally {
      await cdp.send('Fetch.disable');
      await cdp.detach();
    }
    await c.getByText(/原安装已移除，原授权已结束/).waitFor({timeout:5000});
    await btn(c, '群 Bot').click();
    check(!await ping(b).count(), 'revoked bot available');
    await activate(b, btn(b, '群 Bot'));
    await btn(owner, '群 Bot').click();
    checks.push('ping-accepted', 'installation-removed');
  }
  async function discuss(b, c) {
    await register(owner, names[0]);
    await register(b, names[1], true);
    await register(c, names[2]);
    checks.push('three-invites-and-correction');
    step = 'create group';
    await btn(owner, '建群组').click();
    await type(owner, owner.getByLabel('群名称'), group);
    await type(owner, owner.getByLabel('初始成员'), names[1]);
    await btn(owner, '创建群组').click();
    await see(owner, '对话从第一条消息开始。');
    await enter(b, true);
    await send(owner, 0);
    await history(b, 0, 0);
    await send(b, 1, true);
    await history(owner, 0, 1);
    step = 'late join';
    check(!await room(c).count(), 'outsider sees group');
    await addThird();
    await enter(c);
    await see(c, '对话从第一条消息开始。');
    check(!await groupMessages(c).count(), 'pre-join history');
    await activate(b, btn(b, '成员'));
    await see(b, '@alba · 群主');
    check(!await b.getByRole('button', {name:/^移除/}).count(), 'member can manage group');
    await activate(b, btn(b, '成员'));
    await send(owner, 2);
    await history(c, 2, 2);
    await see(c.locator('.message-feed strong'), '南门碰面');
    await send(b, 3, true);
    await history(b, 0, 3);
    checks.push('keyboard-members', 'join-boundary', 'privacy', 'markdown');
    step = 'offline draft';
    const part = '我带水。';
    await tabTo(b, input(b));
    await b.keyboard.type(part);
    await b.keyboard.press('Home');
    await b.context().setOffline(true);
    await network(b, '已离线');
    check(await btn(b, '发送').isDisabled(), 'offline send enabled');
    await b.keyboard.press('Control+Enter');
    await send(owner, 4);
    await send(c, 5);
    step = 'offline history';
    await history(b, 0, 3);
    await b.context().setOffline(false);
    await network(b, '已连接');
    await history(b, 0, 5);
    await b.locator('.composer button.primary:enabled').waitFor();
    check(await focused(input(b)) && await input(b).inputValue() === part &&
      await input(b).evaluate(el => el.selectionStart === 0 && el.selectionEnd === 0), 'lost draft or caret');
    await b.keyboard.type('八点半到南门，');
    check(await input(b).inputValue() === lines[6], 'incorrect decision');
    checks.push('offline-catchup', 'draft-focus-caret');
    await retry(b);
    await send(owner, 7);
    step = 'compare decision';
    await history(owner, 0, 7);
    await history(b, 0, 7);
    await history(c, 2, 7);
    checks.push('history-8-8-6');
    await report(b);
  }
  async function revisit(b, c) {
    for (const [i, p] of [owner, b, c].entries()) {
      await login(p, names[i], p === b);
      await enter(p, p === b);
      await history(p, i === 2 ? 2 : 0, 7);
    }
    await remove(b, c);
    await send(b, 8, true);
    await send(owner, 9);
    await history(c, 2, 9);
    checks.push('closed-registration', 'login-correction', 'return-and-resume');
    step = 'remove and rejoin';
    await type(c, input(c), '临时备注');
    await btn(c, '预览').click();
    await see(c.locator('.preview'), '临时备注');
    const drafts = () => c.evaluate(() => Object.keys(sessionStorage).filter(key => key.startsWith('radishchat.draft.')).length);
    check(await drafts() === 1, 'missing pre-removal draft');
    await btn(owner, '成员').click();
    await btn(owner, '移除 cedar').click();
    await see(c, '此会话已不可访问');
    check(!await c.locator('.conversation').count() && !await room(c).count() && await drafts() === 0,
      'revocation retained content or storage');
    await btn(owner, '成员').click();
    await send(owner, 10);
    await addThird();
    await enter(c, true);
    await see(c, '对话从第一条消息开始。');
    check(!await groupMessages(c).count() && !await input(c).inputValue() && !await c.locator('.preview').count(),
      'previous membership state survived');
    await send(c, 11);
    await send(owner, 12);
    await history(owner, 0, 12);
    await history(b, 0, 12);
    await history(c, 11, 12);
    checks.push('revocation-draft-cleanup', 'history-13-13-2');
  }
  try {
    observe(owner);
    await owner.setViewportSize({width:1280, height:800});
    if (phase === 'discussion' || phase === 'return') {
      const b = await member(390, 844), c = await member(768, 900);
      if (phase === 'discussion') await discuss(b, c);
      else await revisit(b, c);
    } else {
      const pages = browser.contexts().flatMap(ctx => ctx.pages());
      const b = pages.find(p => p.viewportSize()?.width === 390);
      const c = pages.find(p => p.viewportSize()?.width === 768);
      check(b && c && pages.length === 3, 'lost participant session');
      peers.push(b.context(), c.context());
      observe(b);
      observe(c);
      if (phase === 'request') await installation(b, c);
      else if (phase === 'approve') await approve(b, c);
      else throw new Error('unknown phase');
    }
    check(!errors.length, 'unhandled browser error');
    return {passed:phase, chrome:browser.version(), checks};
  } catch (e) {
    return {step, reason:e.message.split('\n')[0].replaceAll(password,'[redacted]').replaceAll(invite,'[redacted]')};
  } finally {
    if (phase === 'approve' || phase === 'return') {
      for (const context of peers) await context.close();
    }
  }
}
