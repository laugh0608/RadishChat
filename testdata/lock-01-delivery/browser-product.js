async driver => {
  const origin = new URL(driver.url()).origin;
  const browser = driver.context().browser();
  const contexts = [];
  const password = 'fixture-only-password';
  let stage = 'access';
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const click = (page, name) => page.getByRole('button', {name, exact: true}).click();
  async function page(width) {
    const context = await browser.newContext({viewport: {width, height: 850}});
    contexts.push(context);
    const result = await context.newPage();
    result.setDefaultTimeout(10000);
    return result;
  }
  async function auth(p, username, register, base = origin) {
    await p.goto(base);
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

  async function timedScenario(a, b) {
    const posts = /\/api\/v1\/encryption\/rooms\/[^/]+\/messages$/;
    const history = /\/api\/v1\/encryption\/rooms\/[^/]+\/messages\?epoch=/;
    const single = /\/api\/v1\/encryption\/rooms\/[^/]+\/messages\/[^/]+\?epoch=/;
    const envelopes = /\/api\/v1\/encryption\/rooms\/[^/]+\/envelopes\?epoch=/;
    const option = p => p.getByRole('checkbox', {name: '24 小时后到期'});
    const text = (p, marker) => p.getByText(marker, {exact: true});
    const fixture = (path, body) => a.evaluate(async ({path, body}) => {
      const response = await fetch('/lock02-product' + path, {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body: body === undefined ? undefined : JSON.stringify(body)});
      if (!response.ok) throw new Error('Fixture ' + path + ' failed with ' + response.status);
      return response.status === 204 ? null : response.json();
    }, {path, body});
    const tick = now => fixture('/clock', {now});
    const published = p => p.waitForResponse(r => posts.test(r.url()) && r.request().method() === 'POST');
    async function deliver(marker, timed = false) {
      const response = published(a);
      if (timed) {
        await option(a).check();
        await a.getByText('发送后 24 小时到期，离线也会计时。', {exact: false}).waitFor();
        await a.getByLabel('加密消息', {exact: true}).fill(marker);
        await click(a, '发送限时消息');
      } else await send(a, marker);
      const result = await response;
      const wire = result.request().postDataJSON(), receipt = await result.json();
      check(result.status() === 201 && (wire.timed === true) === timed, 'incorrect timed send request or receipt');
      check(!result.request().postData().includes(marker), 'Web sent plaintext');
      check(timed ? receipt.expiresAt - receipt.sentAt === 86400000 : receipt.expiresAt === undefined,
        'incorrect expiry on the real backend receipt');
      return {receipt, wire, url: result.url()};
    }
    async function visible(p, hidden) {
      await p.evaluate(hidden => {
        Object.defineProperty(document, 'hidden', {value: hidden, configurable: true});
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    }

    stage = 'LOCK-02 per-message rotation and real backup';
    const kept = 'LOCK02_WEB_KEPT', earlyText = 'LOCK02_WEB_EARLY', lateText = 'LOCK02_WEB_LATE';
    const ordinary = await deliver(kept);
    const early = await deliver(earlyText, true);
    await text(b, earlyText).waitFor();
    await option(a).waitFor();
    check(!await option(a).isChecked(), 'timed selection carried into the next message');
    await tick(early.receipt.sentAt + 3600000);
    const late = await deliver(lateText, true);
    const keptAfter = 'LOCK02_WEB_KEPT_AFTER';
    const after = await deliver(keptAfter);
    await text(b, lateText).waitFor();
    await text(b, keptAfter).waitFor();
    check(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'narrow timed chat overflows');
    check(new Set([ordinary, early, late, after].map(item => item.wire.ciphertext.session_id)).size === 4,
      'timed/ordinary transitions reused a session');
    await click(b, '密钥备份与历史恢复');
    await click(b, '生成恢复材料');
    const material = await b.getByLabel('新恢复材料').inputValue();
    await click(b, '我已保存，开始备份');
    await text(b, '备份已有 2 把会话密钥。').waitFor();
    const version = await b.getByLabel('备份版本').locator('option').nth(1).getAttribute('value');
    await click(b, '关闭历史恢复');
    await fixture('/backup');

    stage = 'LOCK-02 open view, resume and late history response';
    await visible(b, true);
    await text(b, earlyText).waitFor({state: 'detached'});
    await b.context().setOffline(true);
    await b.evaluate(marker => {
      window.fixtureReappeared = false;
      new MutationObserver(() => {
        if (document.body.textContent.includes(marker)) window.fixtureReappeared = true;
      }).observe(document.body, {subtree: true, childList: true, characterData: true});
    }, earlyText);
    const nearExpiry = early.receipt.expiresAt - 4500;
    await b.evaluate(({pattern, nearExpiry, expiresAt}) => {
      const normalFetch = window.fetch, matches = new RegExp(pattern);
      const resume = new Promise(resolve => { window.fixtureReleaseHistory = resolve; });
      window.fetch = async (path, options) => {
        const response = await normalFetch(path, options);
        if (!document.hidden && !window.fixtureHeldHistory && response.ok && matches.test(String(path))) {
          const {serverTime} = await response.clone().json();
          if (serverTime >= nearExpiry && serverTime < expiresAt) {
            window.fixtureHeldHistory = true;
            await resume;
          }
        }
        return response;
      };
    }, {pattern: history.source, nearExpiry, expiresAt: early.receipt.expiresAt});
    try {
      const recheck = a.waitForResponse(async r => history.test(r.url()) && r.ok()
        && (await r.json()).serverTime >= nearExpiry);
      await tick(nearExpiry);
      await a.evaluate(() => window.dispatchEvent(new Event('focus')));
      await recheck;
      await text(a, earlyText).waitFor();
      await visible(b, false);
      check(await text(b, earlyText).count() === 0, 'resume exposed plaintext before checking time');
      await b.context().setOffline(false);
      await b.waitForFunction(() => window.fixtureHeldHistory);
      await text(a, earlyText).waitFor({state: 'detached'});
    } finally {
      await b.evaluate(() => window.fixtureReleaseHistory());
    }
    await text(b, lateText).waitFor();
    check(!await b.evaluate(() => window.fixtureReappeared) && await text(a, lateText).isVisible(),
      'expired plaintext flashed after resuming or caused a still-valid message to disappear');

    stage = 'LOCK-02 snapshot recovery';
    const restored = await fixture('/restore', {version});
    const reader = await page(420);
    await auth(reader, 'bob', false, restored.origin);
    await openEncrypted(reader);
    await click(reader, '密钥备份与历史恢复');
    await click(reader, '刷新备份列表');
    await reader.getByLabel('备份版本').selectOption(version);
    await reader.getByLabel('要恢复的私聊').selectOption({index: 1});
    await reader.getByLabel('历史恢复材料').fill(material);
    await click(reader, '恢复所选历史');
    const recovered = reader.getByRole('list', {name: '恢复的历史'});
    await text(recovered, kept).waitFor();
    await text(recovered, keptAfter).waitFor();
    check(await recovered.locator('li').count() === 2, 'restored snapshot exposed a timed message');
    const sender = await page(520);
    await auth(sender, 'alice', false, restored.origin);
    await openEncrypted(sender);
    await enroll(sender, true);
    const stale = await sender.evaluate(async ({url, body}) => {
      const response = await fetch(new URL(url).pathname, {method: 'POST', headers: {'Content-Type': 'application/json'}, body});
      return {status: response.status, error: (await response.json()).error};
    }, {url: early.url, body: JSON.stringify(early.wire)});
    check(stale.status === 409 && stale.error === 'encryption-epoch-changed', 'restored instance accepted an old timed send');

    stage = 'LOCK-02 expiry between envelope and message read';
    let intercepted, proceed;
    const reading = new Promise(resolve => { intercepted = resolve; });
    const singleRead = new Promise(resolve => { proceed = resolve; });
    await b.route(single, async route => {
      intercepted(route.request().url());
      await singleRead;
      await route.continue();
    });
    try {
      const race = await deliver('LOCK02_WEB_SINGLE_RACE', true);
      const readURL = await reading;
      check(decodeURIComponent(new URL(readURL).pathname).endsWith('/' + race.receipt.id), 'wrong single-message request intercepted');
      await tick(race.receipt.expiresAt);
      const expiredRead = b.waitForResponse(r => r.url() === readURL && r.status() === 410);
      proceed();
      await expiredRead;
    } finally {
      proceed();
      await b.unroute(single);
    }

    stage = 'LOCK-02 exact lost receipt retry and empty-batch confirmation';
    await b.evaluate(pattern => {
      const normalFetch = window.fetch, matches = new RegExp(pattern);
      window.fixtureHoldBatch = true;
      window.fetch = async (path, options) => {
        const response = await normalFetch(path, options);
        if (window.fixtureHoldBatch && response.ok && matches.test(String(path))) {
          const batch = await response.clone().json();
          if (batch.events.length) {
            window.fixtureReservedBatch ??= batch;
            return new Response(JSON.stringify({error: 'fixture envelope response lost'}), {status: 502});
          }
        }
        return response;
      };
    }, envelopes.source);
    await a.evaluate(pattern => {
      const original = window.fetch, matches = new RegExp(pattern);
      window.fetch = async (path, options) => {
        const response = await original(path, options);
        if (!window.fixtureDelivery && options?.method === 'POST' && matches.test(String(path))) {
          window.fixtureDelivery = {wire: options.body, status: response.status, receipt: await response.json()};
          return new Response(JSON.stringify({error: 'fixture timed receipt lost'}), {status: 502});
        }
        return response;
      };
    }, posts.source);
    await option(a).check();
    await a.getByLabel('加密消息', {exact: true}).fill('LOCK02_WEB_LOST');
    await click(a, '发送限时消息');
    await text(a, 'fixture timed receipt lost').waitFor();
    const record = await a.evaluate(() => window.fixtureDelivery);
    await b.waitForFunction(() => window.fixtureReservedBatch);
    const heldBatch = await b.evaluate(() => window.fixtureReservedBatch);
    check(record.status === 201 && heldBatch.events[0].messageId === record.receipt.id, 'missing committed timed message or reserved batch');
    await b.context().setOffline(true);
    await b.evaluate(() => { window.fixtureHoldBatch = false; });
    await tick(record.receipt.expiresAt);
    await a.reload();
    await choose(a, 'bob');
    const retry = published(a);
    await click(a, '原样重试待发消息');
    const accepted = await retry;
    check(accepted.status() === 200 && accepted.request().postData() === record.wire
      && JSON.stringify(await accepted.json()) === JSON.stringify(record.receipt), 'retry changed the frozen request, receipt or expiry');
    const emptyAck = b.waitForResponse(r => r.url().endsWith('/envelopes/ack') && r.status() === 204
      && r.request().postDataJSON()?.batchToken === heldBatch.batchToken);
    const liveAfter = 'LOCK02_WEB_AFTER_EMPTY';
    await deliver(liveAfter);
    await b.context().setOffline(false);
    await emptyAck;
    await text(b, liveAfter).waitFor();
    check(await text(b, 'LOCK02_WEB_LOST').count() === 0 && await text(b, 'LOCK02_WEB_SINGLE_RACE').count() === 0,
      'offline receiver displayed an expired message');

    return {result: 'LOCK02_PRODUCT_WEB_PASSED', browser: browser.version(), actualSas: true, independentSessions: 4,
      foregroundExpiry: true, deferredHistory: true, staleSingleRead: 410, emptyBatchAck: true,
      exactTimedRetry: true, snapshotRecoveredMessages: 2};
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
    if (info.timedEncryptedChatPreview) return await timedScenario(a, b);
    check(await a.getByRole('checkbox', {name: '24 小时后到期'}).count() === 0, 'disabled timed option appeared');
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
