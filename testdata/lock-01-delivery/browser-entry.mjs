const panel = document.getElementById('lock01-probe');
const button = document.createElement('button');
const status = document.createElement('p');
const chat = panel.hasAttribute('data-chat');
button.type = 'button';
button.textContent = chat ? '加载加密私聊试验' : '加载加密探针';
status.setAttribute('role', 'status');
status.setAttribute('aria-label', '加密探针状态');
panel.append(button, status);

function blocksDynamicJavaScript() {
  try {
    return new Function('return false')();
  } catch (error) {
    return error.name === 'EvalError';
  }
}

button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = '加载中';
  const start = performance.now();
  let result;
  try {
    const sdk = chat ? await import('./browser-chat.mjs') : await import('./browser-crypto.mjs');
    window.lock01Crypto = await sdk.startup(panel.dataset.room);
    status.textContent = '加密探针已就绪';
    result = { ready: true, elapsedMs: Math.round(performance.now() - start) };
  } catch (error) {
    status.textContent = '加密无法加载。普通聊天仍可使用。';
    result = { ready: false, error: error.name };
  }
  window.lock01Load = { ...result, dynamicJavaScriptBlocked: blocksDynamicJavaScript() };
});
