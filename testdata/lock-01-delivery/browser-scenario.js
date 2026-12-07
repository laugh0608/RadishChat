async (driver) => {
  const origin = new URL(driver.url()).origin;
  const browser = driver.context().browser();
  const contexts = [];
  const timeout = 10000;
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  const api = (page, method, input) => page.evaluate(
    ({ method, input }) => window.lock01Crypto[method](input), { method, input });

  async function pageFor(device) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(timeout);
    if (device) await page.goto(`${origin}/lock01-web/session/${device}`);
    return page;
  }

  async function measure(page) {
    await page.getByRole('button', { name: '加载加密探针' }).click();
    await page.waitForFunction(() => window.lock01Load !== undefined, undefined, { timeout });
    return page.evaluate(() => window.lock01Load);
  }

  async function coldDevice(id) {
    const page = await pageFor(id);
    const entry = await page.request.get(page.url());
    check(entry.headers()['content-security-policy'].includes("script-src 'self' 'wasm-unsafe-eval'"), 'candidate policy missing');
    const ordinary = await page.request.get(`${origin}/api/v1/info`);
    check((await ordinary.json()).endToEndEncryption === false, 'ordinary capability changed');
    const before = await page.evaluate(() => performance.getEntriesByType('resource').filter(e => e.name.endsWith('.wasm')).length);
    check(before === 0, 'WASM was fetched before activation');
    const response = page.waitForResponse(r => r.url().endsWith('.wasm'), { timeout });
    const ready = await measure(page);
    const wasm = await response;
    check(ready.ready && ready.dynamicJavaScriptBlocked, 'candidate load failed or permits dynamic JavaScript');
    check(wasm.ok() && new URL(wasm.url()).origin === origin && wasm.headers()['content-type'] === 'application/wasm',
          'WASM must use same-origin HTTP with application/wasm');
    const bytes = (await wasm.body()).length;
    const key = await api(page, 'open', { id });
    return { page, key, bytes, elapsed: ready.elapsedMs };
  }

  async function reopen(page, id) {
    const response = await page.reload();
    check(response.ok(), `${id} reload returned HTTP ${response.status()}`);
    check((await measure(page)).ready, 'reload could not initialize WASM');
    return api(page, 'open', { id, resume: true });
  }

  try {
    const blocked = await pageFor('A1');
    const response = await blocked.goto(`${origin}/lock01-web/current`);
    check(!response.headers()['content-security-policy'].includes('wasm-unsafe-eval'), 'current policy changed');
    const current = await measure(blocked);
    check(!current.ready && current.error === 'CompileError' && current.dynamicJavaScriptBlocked, 'current CSP did not block compilation as expected');
    await blocked.getByText('加密无法加载。普通聊天仍可使用。', { exact: true }).waitFor();
    await blocked.getByRole('navigation', { name: '会话列表' }).getByRole('button', { name: /@bob/ }).click();
    await blocked.getByPlaceholder('写点什么…').fill('LOCK01 普通聊天回退');
    await blocked.getByRole('button', { name: '发送', exact: true }).click();
    await blocked.getByText('LOCK01 普通聊天回退', { exact: true }).waitFor();

    const missing = await pageFor();
    await missing.route('**/*.wasm', route => route.abort());
    await missing.goto(`${origin}/lock01-web/candidate`);
    const assetError = await measure(missing);
    check(!assetError.ready && assetError.error === 'TypeError', 'missing WASM did not use the fallback');
    await missing.getByText('加密无法加载。普通聊天仍可使用。', { exact: true }).waitFor();
    await missing.getByRole('heading', { name: '登录聊天' }).waitFor();

    const sender = await coldDevice('A1');
    const receiver = await coldDevice('B1');
    const unconfirmed = await coldDevice('B3');
    const bobDevices = { B1: receiver.key, B3: unconfirmed.key };
    await api(sender.page, 'setPeer', { user: '@bob:probe.invalid', devices: bobDevices, trusted: 'B1' });
    await api(receiver.page, 'setPeer', { user: '@alice:probe.invalid', devices: { A1: sender.key }, trusted: 'A1' });
    check((await api(unconfirmed.page, 'pull')).status === 403, 'logged-in unconfirmed device could pull');
    await receiver.page.getByRole('navigation', { name: '会话列表' }).getByRole('button', { name: /@alice/ }).waitFor();
    await receiver.page.context().setOffline(true);
    check(!await receiver.page.evaluate(() => navigator.onLine), 'recipient is still online');
    const first = await api(sender.page, 'prepare', { message: 'LOCK01_PRIVATE_FIRST', requestId: 'browser-first', devices: bobDevices });
    check(first.withheld.join(',') === 'B3', 'SDK withholding event targeted the wrong device');
    check(!await sender.page.evaluate(() => Object.values(localStorage).some(value => value.includes('LOCK01_PRIVATE_FIRST'))),
      'pending state contains plaintext');
    check((await api(sender.page, 'send', { loseConfirmation: true })).lost, 'expected a missing HTTP confirmation');
    const reloaded = await reopen(sender.page, 'A1');
    check(reloaded.fingerprint === sender.key.fingerprint, 'sender device changed after reload');
    check(await api(sender.page, 'pendingHash') === first.hash, 'prepared bytes changed across reload');
    const retry = await api(sender.page, 'send');
    check(retry.status === 200 && await api(sender.page, 'pendingHash') === null, 'original receipt did not clear pending state');
    check(retry.recovery?.extraGrants === 1 && retry.recovery.sameID && retry.recovery.samePayload && retry.recovery.rotated,
      'SDK recovery did not discard the identical pending grant');
    const next = await api(sender.page, 'prepare', { message: 'LOCK01_PRIVATE_SECOND', requestId: 'browser-second', devices: bobDevices });
    check(next.session !== first.session, 'post-recovery send did not change Megolm session');
    const second = await api(sender.page, 'send');
    check(second.status === 201 && second.id > retry.id, 'second encrypted delivery failed');

    await receiver.page.context().setOffline(false);
    const interrupted = await api(receiver.page, 'pull', { interrupt: true });
    check(interrupted.imported === retry.id && interrupted.cursor === 0, 'cursor advanced before processing completed');
    const resumedReceiver = await reopen(receiver.page, 'B1');
    check(resumedReceiver.fingerprint === receiver.key.fingerprint, 'recipient device changed after reload');
    check((await api(receiver.page, 'syncState')).cursor === 0, 'interrupted pull moved stored cursor');
    const caughtUp = await api(receiver.page, 'pull');
    check(caughtUp.cursor === retry.id && caughtUp.message === 'LOCK01_PRIVATE_FIRST', 'first offline delivery did not decrypt');
    const more = await api(receiver.page, 'pull');
    check(more.cursor === second.id && more.message === 'LOCK01_PRIVATE_SECOND', 'second offline delivery did not decrypt');
    const final = await api(receiver.page, 'pull');
    check(final.deliveries.join(',') === `${retry.id},${second.id}` && !final.message, 'duplicate or missing delivery');

    return {
      result: 'LOCK01_BROWSER_PASSED', browser: browser.version(), currentCsp: current.error, failedWasm: assetError.error,
      wasmBytes: sender.bytes, coldMs: [sender.elapsed, receiver.elapsed, unconfirmed.elapsed], sdkRecovery: retry.recovery,
      reloadRecoveredBytes: true, ordinaryFallback: true, cursorReplayDeliveries: final.deliveries.length,
    };
  } finally {
    for (const context of contexts.reverse()) await context.close();
  }
}
