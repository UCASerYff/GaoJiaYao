import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [binaryPath, python = 'python', screenshot] = process.argv.slice(2);
assert(binaryPath, 'Pass the built or installed GaoJiaYao.exe path.');
const binary = resolve(binaryPath);
const temporary = await mkdtemp(join(tmpdir(), 'GaoJiaYao-smoke-'));
const library = join(temporary, 'Library');
const shellProbe = fileURLToPath(new URL('./smoke-shell.py', import.meta.url));
const children = [];
const sockets = [];
const env = { ...process.env, TEMP: temporary, TMP: temporary,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --disable-background-networking' };

async function retry(probe, description) {
  const until = Date.now() + 20000;
  let last;
  do {
    try {
      const result = await probe();
      if (result) return result;
    } catch (error) { last = error; }
    await delay(100);
  } while (Date.now() < until);
  throw new Error(description, { cause: last });
}

function shell(command) {
  const output = execFileSync(python, ['-B', shellProbe, library, command], { encoding: 'utf8', windowsHide: true });
  return output ? JSON.parse(output) : undefined;
}

function start() {
  const child = spawn(binary, ['--data-dir', library], { env, windowsHide: true, stdio: 'ignore' });
  children.push(child);
  child.on('error', (error) => { console.error(error); });
  return child;
}

async function connect() {
  const target = await retry(async () => {
    for (const name of await readdir(temporary)) {
      if (!name.startsWith('GaoJiaYao-webview-')) continue;
      try {
        const file = await readFile(join(temporary, name, 'EBWebView', 'DevToolsActivePort'), 'utf8');
        const [port] = file.split('\n');
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
        const page = (await response.json()).find((item) => item.type === 'page' && item.url.endsWith('/app/index.html'));
        if (page) return page;
      } catch { /* WebView2 does not publish a target until its profile exists. */ }
    }
  }, 'The actual WebView2 did not open the packaged recipe page.');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  sockets.push(socket);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const call = pending.get(message.id);
    if (!call) return;
    clearTimeout(call.timer);
    pending.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message));
    else call.resolve(message.result);
  });
  function send(method, params) {
    return new Promise((resolve, reject) => {
      const callId = ++id;
      const timer = setTimeout(() => { pending.delete(callId); reject(new Error(method)); }, 5000);
      pending.set(callId, { resolve, reject, timer });
      socket.send(JSON.stringify({ id: callId, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  return { socket, send, evaluate };
}

try {
  const application = start();
  let browser = await connect();
  const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
  const element = (selector) => retry(() => browser.evaluate(`Boolean(${query(selector)})`), `Missing ${selector}`);
  const click = async (selector) => { await element(selector); await browser.evaluate(`${query(selector)}.click()`); };
  const clickText = (selector, value) => browser.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find(control => control.textContent.includes(${JSON.stringify(value)})).click()`);
  const fill = (selector, value) => browser.evaluate(`(() => {
    const control = ${query(selector)};
    control.value = ${JSON.stringify(value)};
    control.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const editorClosed = () => retry(() => browser.evaluate('!document.querySelector("#editor").open'), 'The editor did not close.');
  const text = (selector, value) => retry(() => browser.evaluate(`${query(selector)}?.textContent.includes(${JSON.stringify(value)})`),
    `Missing ${value} in ${selector}`);
  await text('#workspace', '第一份食谱');
  await retry(() => browser.evaluate('document.querySelector(".brand img").naturalWidth === 128'), 'Missing packaged icon.');
  await browser.evaluate('[...document.querySelectorAll("#workspace button")].find(b => b.textContent.includes("载入示例")).click()');
  await text('.recipe-detail h2', '番茄炒蛋');
  await click('[data-page=shopping]');
  const tomato = `.shop-item[data-key='["番茄","mass"]']`;
  await text(tomato, '800 g');
  await text(`.shop-item[data-key='["鸡蛋","unit:个"]']`, '7 个');
  await text(`.shop-item[data-key='["鸡蛋","mass"]']`, '100 g');

  await click('[data-page=recipes]');
  await fill('#recipe-search', '蛋花浮起');
  await text('.recipe-detail h2', '番茄蛋花汤');
  await click('.recipe-detail [data-favorite]');
  await element('.recipe-detail [data-favorite][aria-pressed="true"]');
  await clickText('#page-actions button', '新建食谱');
  await fill('.form-basics input', '香菜拌番茄');
  await fill('.ingredient-fields label:nth-child(1) input', '番茄');
  await fill('.ingredient-fields label:nth-child(2) input', '1/4');
  await fill('.ingredient-fields label:nth-child(3) input', 'kg');
  await fill('#editor textarea', '番茄切块\n拌入香菜');
  await click('#editor button[type=submit]');
  await editorClosed();
  await text('.recipe-detail h2', '香菜拌番茄');
  await clickText('.detail-actions button', '编辑');
  await fill('#editor textarea', '番茄切块\n拌入切碎的香菜');
  await click('#editor button[type=submit]');
  await editorClosed();
  await text('.steps', '切碎的香菜');
  await fill('.servings-control input', '3');
  await text('.ingredient-list', '0.375 kg');
  await clickText('.detail-actions button', '安排到菜单');
  await click('#editor button[type=submit]');
  await editorClosed();
  await text('.calendar', '香菜拌番茄');
  await click('[data-page=shopping]');
  await text(tomato, '1175 g');
  await click(tomato);
  await element(`${tomato}[aria-checked="true"]`);
  const saved = await readFile(join(library, 'library.json'), 'utf8');
  assert.equal(JSON.parse(saved).schema, 1);
  assert.equal(JSON.parse(saved).recipes.length, 5);
  assert.equal(JSON.parse(saved).purchases.length, 1);
  if (screenshot) {
    const image = await browser.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(resolve(screenshot), Buffer.from(image.data, 'base64'));
  }

  const native = await retry(() => { const result = shell('probe'); return result.visible && result; }, 'Main HWND is missing.');
  assert(native.registered, 'Explorer did not register the notification-area icon.');
  for (const { actual, expected, matchesArtwork } of Object.values(native.icons)) {
    assert.deepEqual(actual, expected);
    assert(matchesArtwork, 'The actual taskbar window HICON differs from the native source frame.');
  }
  assert(native.bounds[2] > native.bounds[0] && native.bounds[3] > native.bounds[1]);
  shell('close');
  await retry(() => { const state = shell('probe'); return state.window === native.window && !state.visible; }, 'Close should keep the tray running.');
  shell('open-from-tray');
  await retry(() => { const state = shell('probe'); return state.window === native.window && state.visible; }, 'Tray action did not restore the window.');
  shell('close');
  await retry(() => !shell('probe').visible, 'The workbench did not hide.');
  assert.equal((await once(start(), 'exit'))[0], 0);
  await retry(() => { const state = shell('probe'); return state.window === native.window && state.visible; }, 'Second launch did not restore the first window.');
  shell('exit');
  assert.equal((await once(application, 'exit'))[0], 0);
  assert.deepEqual(shell('probe'), {});
  browser.socket.close();

  const relaunched = start();
  browser = await connect();
  await element('.recipe-row');
  await click('[data-page=shopping]');
  await text(tomato, '1175 g');
  await element(`${tomato}[aria-checked="true"]`);
  assert.equal(await readFile(join(library, 'library.json'), 'utf8'), saved);
  shell('exit');
  assert.equal((await once(relaunched, 'exit'))[0], 0);
  console.log(JSON.stringify({ valid: true, actualWebView2: true, persistedAfterRestart: true,
    reusedWindow: true, fullExit: true, dpi: native.dpi, windowIcons: native.icons, explorerTrayBounds: native.bounds,
    ...shell('tray-icon') }));
} finally {
  for (const socket of sockets) socket.close();
  for (const child of children) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {}
    }
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 8 });
}
