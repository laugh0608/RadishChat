async driver => {
  const origin = new URL(driver.url()).origin;
  const browser = driver.context().browser();
  const contexts = [];
  const password = 'fixture-only-password';
  let stage = 'access';
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const click = (page, name) => page.getByRole('button', {name, exact: true}).click();
  async function page(width) {
    const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width, height: 850}});
    contexts.push(context);
    const result = await context.newPage();
    result.setDefaultTimeout(10000);
    return result;
  }
  async function auth(p, username, register) {
    await p.goto(origin);
    if (register) await click(p, '没有账号？在此服务器注册');
    await p.getByLabel('用户名', {exact: true}).fill(username);
    await p.getByLabel('密码', {exact: true}).fill(password);
    await click(p, register ? '注册并登录' : '登录');
    await p.getByRole('link', {name: '加密私聊 · 候选'}).waitFor();
  }
  async function openEncrypted(p) {
    await p.getByRole('link', {name: '加密私聊 · 候选'}).click();
    await p.getByRole('heading', {name: '加密私聊', exact: true}).waitFor();
  }
  async function enroll(p, activate) {
    await p.getByLabel('本地账号密码').fill(password);
    await click(p, '登记设备');
    await p.getByRole('button', {name: '启用此设备'}).waitFor();
    if (activate) {
      await click(p, '启用此设备');
      await p.getByLabel('对方用户名').waitFor();
    }
  }
  async function pair(a, b, peerName) {
    const sasStatus = [];
    const receipt = response => {
      if (response.request().method() === 'POST' && response.url().includes('/verification/')) {
        sasStatus.push(`${response.request().postDataJSON()?.type?.replace('m.key.verification.', '') ?? 'confirm'}=${response.status()}`);
      }
    };
    a.on('response', receipt);
    b.on('response', receipt);
    await a.getByRole('button', {name: '开始设备核对', exact: false}).click();
    await click(b, '接受设备核对');
    await a.getByLabel('核对数字').waitFor();
    await b.getByLabel('核对数字').waitFor();
    check(await a.getByLabel('核对数字').textContent() === await b.getByLabel('核对数字').textContent(), 'SAS decimal values differ');
    await click(a, '数字一致，确认设备');
    check(await b.getByText('此设备已与对方设备确认。').count() === 0, 'one confirmation activated the room');
    await click(b, '数字一致，确认设备');
    try {
      await Promise.all([a, b].map(p => p.getByText('此设备已与对方设备确认。').waitFor()));
    } catch (error) {
      const [left, right] = await Promise.all([a, b].map(p => p.locator('main').innerText()));
      throw new Error(`${error.message}\nSAS HTTP results: ${sasStatus.join(', ')}\nFirst device: ${left}\nSecond device: ${right}`);
    }
    a.off('response', receipt);
    b.off('response', receipt);
    await b.getByRole('heading', {name: `与 @${peerName} 的加密私聊`}).waitFor();
  }
  async function send(p, text) {
    await p.getByLabel('加密消息', {exact: true}).fill(text);
    await click(p, '加密发送');
  }
  async function choose(p, peer) {
    await p.getByRole('navigation', {name: '加密私聊列表'}).getByRole('button', {name: `@${peer}`, exact: true}).press('Enter');
    await p.getByRole('heading', {name: `与 @${peer} 的加密私聊`}).waitFor();
    await p.waitForFunction(() => document.activeElement?.id === 'encrypted-room-heading');
  }
  async function resource(p) {
    return p.evaluate(() => performance.getEntriesByType('resource').filter(entry => entry.name.endsWith('.wasm'))
      .map(entry => ({ms: Math.round(entry.duration), transfer: entry.transferSize, size: entry.encodedBodySize})));
  }
  try {
    const a = await page(1100), b = await page(390);
    const root = await a.goto(origin);
    check(!root.headers()['content-security-policy'].includes('wasm-unsafe-eval'), 'ordinary page CSP enables WASM');
    await auth(a, 'alice', true);
    await auth(b, 'bob', true);
    check((await resource(a)).length === 0, 'ordinary entry loaded WASM');
    const info = await a.evaluate(async () => (await fetch('/api/v1/info')).json());
    check(info.encryptedChatPreview && !info.endToEndEncryption, 'candidate is advertised as released');

    stage = 'WASM fallback';
    const failed = await page(800);
    await auth(failed, 'bob', false);
    await failed.route('**/*.wasm', route => route.abort());
    await openEncrypted(failed);
    await failed.getByText('浏览器未能加载加密组件。', {exact: false}).waitFor();
    await failed.getByRole('link', {name: '返回普通会话'}).click();
    await failed.getByRole('heading', {name: '会话', exact: true}).waitFor();

    stage = 'device enrollment';
    const wasm = a.waitForResponse(response => response.url().endsWith('.wasm'));
    const navigation = a.waitForResponse(response => response.url() === origin + '/encrypted');
    await openEncrypted(a);
    await openEncrypted(b);
    const headers = (await wasm).headers();
    const csp = (await navigation).headers()['content-security-policy'];
    check(csp.includes("script-src 'self' 'wasm-unsafe-eval';") && !csp.includes("'unsafe-eval'"), 'encrypted entry lost isolated CSP');
    check(headers['content-type'] === 'application/wasm' && headers['cache-control'].includes('immutable'), 'WASM MIME or cache headers invalid');
    await enroll(a, true);
    await enroll(b, true);
    const cold = await resource(a);
    await a.reload();
    await a.getByLabel('对方用户名').waitFor();
    const warm = await resource(a);
    const duplicate = await a.context().newPage();
    await duplicate.goto(origin + '/encrypted');
    await duplicate.getByText('此账号的加密私聊已在另一个标签页打开。').waitFor();
    await duplicate.close();
    check(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'narrow page overflows');

    stage = 'SAS';
    await a.getByLabel('对方用户名').fill('bob');
    await click(a, '打开加密私聊');
    await a.waitForFunction(() => document.activeElement?.id === 'encrypted-room-heading');
    await choose(b, 'alice');
    await pair(a, b, 'alice');
    stage = 'ciphertext delivery';
    const wireBodies = [];
    a.on('request', request => {
      const body = request.postData();
      if (request.url().includes('/api/v1/') && body) wireBodies.push(body);
    });
    await b.evaluate(() => {
      window.fixtureNotices = [];
      const events = new EventSource('/api/v1/events');
      events.addEventListener('sync', event => window.fixtureNotices.push(event.data));
    });
    await send(a, 'LOCK01_WEB_FIRST');
    await b.getByText('LOCK01_WEB_FIRST', {exact: true}).waitFor();
    await b.waitForFunction(() => window.fixtureNotices.length > 0);
    check(!(await b.evaluate(() => window.fixtureNotices.join())).includes('LOCK01_WEB_'), 'SSE leaked plaintext');
    check(wireBodies.some(body => body.includes('"ciphertext"')) && wireBodies.every(body => !body.includes('LOCK01_WEB_')), 'API sent plaintext');

    stage = 'frozen retry after reload';
    const sendRoute = /\/api\/v1\/encryption\/rooms\/[^/]+\/messages$/;
    await a.evaluate(pattern => {
      const normalFetch = window.fetch;
      const matches = new RegExp(pattern);
      window.fetch = async (path, options) => {
        const response = await normalFetch(path, options);
        if (!window.fixtureDelivery && options?.method === 'POST' && matches.test(String(path))) {
          window.fixtureDelivery = {wire: options.body, status: response.status};
          return new Response(JSON.stringify({error: 'fixture delivery receipt lost'}), {status: 502});
        }
        return response;
      };
    }, sendRoute.source);
    await send(a, 'LOCK01_WEB_RETRY');
    await a.getByText('fixture delivery receipt lost', {exact: true}).waitFor();
    const firstDelivery = await a.evaluate(() => window.fixtureDelivery);
    check(firstDelivery?.status === 201, 'original delivery did not commit');
    await a.reload();
    await choose(a, 'bob');
    const replay = a.waitForResponse(response => sendRoute.test(response.url()) && response.request().method() === 'POST');
    await click(a, '原样重试待发消息');
    const confirmed = await replay;
    check(confirmed.status() === 200 && confirmed.request().postData() === firstDelivery.wire, 'frozen request was not replayed exactly');
    await b.getByText('LOCK01_WEB_RETRY', {exact: true}).waitFor();

    stage = 'backup and account-only history';
    await click(b, '密钥备份与历史恢复');
    await click(b, '生成恢复材料');
    const material = await b.getByLabel('新恢复材料').inputValue();
    await click(b, '我已保存，开始备份');
    await b.getByText('备份已有', {exact: false}).waitFor();
    const reader = await page(420);
    await auth(reader, 'bob', false);
    await openEncrypted(reader);
    await click(reader, '密钥备份与历史恢复');
    await click(reader, '刷新备份列表');
    await reader.getByLabel('备份版本').selectOption({index: 1});
    await reader.getByLabel('要恢复的私聊').selectOption({index: 1});
    const wrong = material[0] === 'A' ? 'B' : 'A';
    await reader.getByLabel('历史恢复材料').fill(wrong + material.slice(1));
    await click(reader, '恢复所选历史');
    await reader.getByText('恢复材料与所选备份版本不匹配。').waitFor();
    await reader.getByLabel('历史恢复材料').fill(material);
    await click(reader, '恢复所选历史');
    const history = reader.getByRole('list', {name: '恢复的历史'});
    await history.getByText('LOCK01_WEB_FIRST', {exact: true}).waitFor();
    await history.getByText('LOCK01_WEB_RETRY', {exact: true}).waitFor();
    check(await reader.getByRole('button', {name: '登记设备'}).isVisible(), 'history reading silently enrolled a device');
    await click(reader, '关闭历史恢复');
    check(await reader.getByText('LOCK01_WEB_FIRST', {exact: true}).count() === 0, 'closing history retained plaintext');

    stage = 'replacement and fresh session';
    await enroll(reader, false);
    await click(b, '关闭历史恢复');
    await b.getByText('设备管理', {exact: true}).click();
    b.on('dialog', dialog => dialog.accept());
    await click(b, '启用该设备');
    await reader.getByLabel('对方用户名').waitFor();
    await click(b, '撤销此设备');
    await b.getByText('设备已撤销。').waitFor();
    await a.getByText('双方需在各自的浏览器里打开此私聊并核对设备。').waitFor();
    await choose(reader, 'alice');
    await pair(a, reader, 'alice');
    await reader.context().setOffline(true);
    await send(a, 'LOCK01_WEB_AFTER_REPLACE');
    await a.getByText('LOCK01_WEB_AFTER_REPLACE', {exact: true}).waitFor();
    await reader.context().setOffline(false);
    await reader.getByText('LOCK01_WEB_AFTER_REPLACE', {exact: true}).waitFor();
    check(await reader.getByText('LOCK01_WEB_FIRST', {exact: true}).count() === 0, 'replacement decrypted prior history in live view');
    await click(reader, '退出');
    await reader.getByRole('heading', {name: '登录聊天'}).waitFor();
    check(await reader.getByText('LOCK01_WEB_AFTER_REPLACE', {exact: true}).count() === 0, 'logout retained decrypted message');
    return {result: 'LOCK01_PRODUCT_WEB_PASSED', browser: browser.version(), cold, warm, compactWidth: 390, messages: 3};
  } catch (error) {
    throw new Error(`${stage}: ${error.message}`);
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
