// Loaded with playwright-cli run-code. Only the private runner reads the result.
async (owner, input) => {
  const {phase, invite, password, botId, count} = input;
  const browser = owner.context().browser(), origin = new URL(owner.url()).origin;
  const bot = '回声助手', group = '周末约跑', message = '明天七点在东门集合。';
  const btn = (p, name) => p.getByRole('button', {name, exact:true});
  const see = (p, text) => p.getByText(text, {exact:true}).waitFor();
  let step = 'prepare';
  const check = (ok, why) => { if (!ok) throw new Error(why); };
  async function type(p, label, text) {
    await p.getByLabel(label).click();
    await p.keyboard.type(text);
  }
  async function action(p, method, suffix, status, act) {
    const [r] = await Promise.all([p.waitForResponse(r => r.request().method() === method &&
      new URL(r.url()).pathname.endsWith(suffix)), act()]);
    check(r.status() === status, method + ' ' + suffix + ' status ' + r.status());
    return status === 204 ? null : r.json();
  }
  async function peer(width) {
    const ctx = await browser.newContext({viewport:{width, height:860}});
    const p = await ctx.newPage();
    await p.goto(origin);
    return p;
  }
  async function register(p, name) {
    await btn(p, '没有账号？在此服务器注册').click();
    await type(p, '用户名', name);
    await type(p, '密码', password);
    await type(p, '邀请码', invite);
    await action(p, 'POST', '/register', 201, () => btn(p, '注册并登录').click());
    await see(p, '已连接');
  }
  async function session(p) {
    const cookie = (await p.context().cookies(origin)).find(c => c.name === '__Host-radishchat_session');
    check(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Lax', 'session flags');
    return cookie.name + '=' + cookie.value;
  }
  async function enter(p) {
    await p.getByRole('navigation').getByRole('button', {name:new RegExp(group)}).click();
    await p.getByRole('heading', {name:group}).waitFor();
  }
  async function rotate(p) {
    const result = await action(p, 'POST', '/credential/rotate', 200, () => btn(p, '签发或轮换凭据').click());
    const field = p.getByLabel('本次 Bot 凭据');
    check(result.token && await field.inputValue() === result.token, 'credential display');
    await btn(p, '隐藏凭据').click();
    check(!await field.count(), 'credential not hidden');
    return result.token;
  }
  const ping = p => btn(p, '向 ' + bot + ' 发送 ping');
  async function request(id) {
    step = 'enter-id';
    const field = owner.getByLabel('待安装 Bot ID');
    check(await field.inputValue() === '', 'previous Bot ID');
    await type(owner, '待安装 Bot ID', id);
    step = 'preview';
    await btn(owner, '查看 Bot 权限').click();
    for (const name of [/接收成员/, /在群里回复/]) await owner.getByRole('checkbox', {name}).click();
    step = 'submit';
    const grant = await action(owner, 'PUT', '/installation', 200, () => btn(owner, '确认安装').click());
    check(grant.state === 'pending' && grant.botId === id, 'not pending');
    step = 'pending';
    await btn(developer, '批准安装').waitFor();
    check(!await ping(member).count(), 'command before approval');
    return grant.installationId;
  }
  async function approve() {
    await action(developer, 'POST', '/approve', 204, () => btn(developer, '批准安装').click());
    await ping(member).waitFor();
  }
  async function ordinary() {
    await type(owner, /^消息/, '东门见，记得带水。');
    const row = await action(owner, 'POST', '/messages', 201, () => owner.keyboard.press('Control+Enter'));
    await see(member.locator('.markdown'), row.markdown);
    return row;
  }
  async function send() {
    const result = await action(member, 'POST', '/commands', 202, () => ping(member).press('Enter'));
    await see(member, '已向 ' + bot + ' 提交 ping');
    return result.eventId;
  }
  async function history(n) {
    for (const p of [owner, member]) {
      const rows = p.locator('.message-feed article');
      await rows.nth(n + 1).getByText('pong', {exact:true}).waitFor();
      check(await rows.count() === n + 2, 'history count');
      await see(rows.first().locator('.markdown'), message);
      await see(rows.nth(1).locator('.markdown'), '东门见，记得带水。');
      for (let i = 2; i < n + 2; i++) {
        await see(rows.nth(i).locator('.message-bot'), 'Bot');
        await see(rows.nth(i).locator('strong'), bot);
        await see(rows.nth(i).locator('.markdown'), 'pong');
      }
    }
  }
  async function report() {
    const row = member.locator('.message-feed article').first();
    await see(row.locator('.markdown'), message);
    await btn(row, '举报此消息').click();
    await see(row, '提交后，本实例的维护者可查看这条消息。');
    const reason = row.getByLabel('举报原因');
    await reason.focus();
    // Send a native type-ahead character to the focused Chrome select.
    const cdp = await member.context().newCDPSession(member);
    try {
      await cdp.send('Input.dispatchKeyEvent', {type:'rawKeyDown', key:'其'});
      await cdp.send('Input.dispatchKeyEvent', {type:'char', key:'其', text:'其', unmodifiedText:'其'});
      await cdp.send('Input.dispatchKeyEvent', {type:'keyUp', key:'其'});
    } finally {
      await cdp.detach();
    }
    check(await reason.inputValue() === 'other', 'reason not selected');
    const result = await action(member, 'POST', '/reports', 201, () => btn(row, '提交举报').press('Enter'));
    await see(row, '已提交举报，编号 ' + result.id);
    return result.id;
  }
  async function login(p, name, secret) {
    await type(p, '用户名', name);
    await type(p, '密码', secret);
    await action(p, 'POST', '/login', 200, () => btn(p, '登录').click());
    await see(p, '已连接');
    return session(p);
  }
  async function recover() {
    await btn(developer, '忘记密码？').click();
    await type(developer, '用户名', 'cedar');
    await type(developer, '恢复码', input.code);
    await type(developer, '新密码', password);
    await action(developer, 'POST', '/auth/local/recover', 204, () => btn(developer, '重置密码').click());
    await see(developer, '密码已重置，请使用新密码登录。');
    const cookie = await login(developer, 'cedar', password);
    await btn(developer, '管理 Bot').click();
    check(await developer.getByLabel('Bot ID', {exact:true}).inputValue() === botId, 'lost Bot definition');
    await see(developer, '暂无群安装。');
    return cookie;
  }
  const pages = browser.contexts().flatMap(ctx => ctx.pages());
  const at = width => pages.find(p => p.viewportSize()?.width === width);
  const fresh = ['setup', 'resume', 'restore'].includes(phase);
  const member = fresh ? await peer(390) : at(390);
  const developer = fresh ? await peer(768) : at(768);
  const errors = [];
  for (const p of [owner, member, developer]) {
    p.setDefaultTimeout(10000);
    p.on('pageerror', e => errors.push(e.name));
  }
  async function run() {
    if (phase === 'setup') {
      await register(owner, 'alba');
      await register(member, 'basil');
      await register(developer, 'cedar');
      await btn(owner, '建群组').click();
      await type(owner, '群名称', group);
      await type(owner, '初始成员', 'basil,cedar');
      const room = await action(owner, 'POST', '/rooms/group', 201, () => btn(owner, '创建群组').click());
      await enter(member);
      await enter(developer);
      await type(developer, /^消息/, message);
      const human = await action(developer, 'POST', '/messages', 201, () => developer.keyboard.press('Control+Enter'));
      await see(member.locator('.markdown'), message);
      await btn(developer, '返回会话列表').click();
      await btn(developer, '管理 Bot').click();
      await type(developer, 'Bot 名称', bot);
      const created = await action(developer, 'POST', '/bots', 201, () => btn(developer, '创建 Bot').click());
      const token = await rotate(developer);
      for (const p of [owner, member]) await btn(p, '群 Bot').click();
      await see(member, '本群暂无已生效的 Bot。');
      const grant = await request(created.id);
      return {room:room.id, bot:created.id, token, grant, human,
        cookies:await Promise.all([owner, member, developer].map(session))};
    }
    if (phase === 'restore' || phase === 'resume') {
      const cookies = [];
      for (const [p, name] of [[owner, 'alba'], [member, 'basil'], [developer, 'cedar']]) {
        await see(p, '登录聊天');
        check(await btn(p, '没有账号？在此服务器注册').count() === (phase === 'restore' ? 0 : 1), 'registration mode');
        cookies.push(await login(p, name, name === 'cedar' ? input.newPassword : password));
      }
      for (const p of [owner, member]) {
        await enter(p);
        await btn(p, '群 Bot').click();
      }
      await see(owner, '本群暂无 Bot 安装。');
      await see(member, '本群暂无已生效的 Bot。');
      await history(count);
      await btn(developer, '管理 Bot').click();
      check(await developer.getByLabel('Bot ID', {exact:true}).inputValue() === botId, 'lost restored Bot');
      await see(developer, '暂无群安装。');
      return cookies;
    }
    if (phase === 'report') {
      const active = member.locator('#group-bots [data-installation]');
      check(await active.getAttribute('data-installation') === input.grant, 'wrong active installation');
      return report();
    }
    if (phase === 'disabled') {
      // The previous installation's notice may still be on screen. Wait for the
      // active list to become empty as well as the current account to sign out.
      await Promise.all([owner.getByText('本群暂无 Bot 安装。', {exact:true}).waitFor({timeout:20000}),
        member.getByText('本群暂无已生效的 Bot。', {exact:true}).waitFor({timeout:20000}),
        member.getByText(/原授权已结束/).waitFor({timeout:20000}),
        developer.getByText('登录聊天', {exact:true}).waitFor({timeout:20000})]);
      check(!await ping(member).count() && !await member.locator('#group-bots [data-installation]').count()
        && !await developer.locator('.bot-manager').count(), 'retained access');
      return;
    }
    if (phase === 'recover') return recover();
    if (phase === 'rotate') return rotate(developer);
    if (phase === 'remove') {
      await action(owner, 'DELETE', '/bot-installations/' + input.grant, 204, () => btn(owner, '移除安装').click());
      await member.getByText(/原授权已结束/).waitFor();
      check(!await ping(member).count(), 'revoked button');
      await see(developer, '暂无群安装。');
      return;
    }
    if (phase === 'request') return request(botId);
    if (phase === 'approve') return approve();
    if (phase === 'ordinary') return ordinary();
    if (phase === 'send') return send();
    if (phase === 'history') return history(count);
    throw new Error('unknown phase');
  }
  try {
    const value = await run();
    check(!errors.length, 'unhandled page error');
    return {phase, value};
  } catch (error) {
    // Raw Playwright exceptions can contain form values.
    const code = error.message.match(/status (\d{3})/)?.[1];
    const reason = ['Timeout', 'strict mode violation', 'closed', 'retained access', 'previous Bot ID',
      'command before approval', 'wrong active installation', 'history count', 'unhandled page error']
      .find(tag => error.message.includes(tag));
    return {phase, failure:step + ' ' + (code || reason || 'action failed')};
  }
}
