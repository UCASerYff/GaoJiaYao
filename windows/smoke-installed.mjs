import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [binaryPath, python = 'python', screenshot] = process.argv.slice(2);
assert(binaryPath, 'Pass the built or installed GaoJiaYao.exe path.');
const binary = resolve(binaryPath);
const temporary = await mkdtemp(join(tmpdir(), 'GaoJiaYao-smoke-'));
const library = join(temporary, 'Library');
const credentials = join(temporary, '.Library-gaojiayao-ai');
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
  await click('[data-page=ai]');
  await text('.ai-key-status', '尚未保存密钥');
  assert(await browser.evaluate(`Object.keys(window.pywebview.api).every(name =>
    ['load', 'save', 'copy_text', 'flush_result', 'ai_status', 'ai_set_key', 'ai_delete_key', 'ai_fetch', 'ai_extract'].includes(name))`));
  await assert.rejects(access(credentials));
  const fixtures = ['sk-isolated-smoke-first', 'sk-isolated-smoke-replacement'];
  const payloads = [];
  for (const fixture of fixtures) {
    await fill('.ai-card input[type=password]', fixture);
    await clickText('.ai-card button', '保存设置');
    await text('.ai-feedback', 'AI 设置已保存');
    await text('.ai-key-status', '已保存密钥 ••••••••');
    const leaves = await readdir(credentials);
    assert.equal(leaves.length, 1);
    payloads.push(await readFile(join(credentials, leaves[0])));
    assert(!fixtures.some((value) => payloads.at(-1).includes(Buffer.from(value))), 'The key appeared in the credential file.');
    assert(await browser.evaluate('!document.querySelector(".ai-card input[type=password]").value'));
  }
  assert(!payloads[0].equals(payloads[1]), 'Replacing the key should rewrite its protected blob.');
  await assert.rejects(access(library));
  assert(await browser.evaluate('window.pywebview.api.ai_status().then(r => r.ok && r.value.configured === true && r.value.masked === "••••••••")'));
  assert(await browser.evaluate('window.pywebview.api.ai_fetch("http://127.0.0.1/").then(r => !r.ok)'));
  await click('[data-page=recipes]');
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
  assert.equal(JSON.parse(saved).schema, 2);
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
  await click('[data-page=ai]');
  await text('.ai-key-status', '已保存密钥 ••••••••');
  await clickText('.ai-card button', '删除密钥');
  await text('.ai-key-status', '尚未保存密钥');
  assert.equal((await readdir(credentials)).length, 0);
  await click('[data-page=shopping]');
  await text(tomato, '1175 g');
  await element(`${tomato}[aria-checked="true"]`);
  assert.equal(await readFile(join(library, 'library.json'), 'utf8'), saved);
  shell('exit');
  assert.equal((await once(relaunched, 'exit'))[0], 0);

  const { recipes, meals, purchases } = JSON.parse(saved);
  const legacy = JSON.stringify({ schema: 1, meals, purchases, recipes: recipes.map(
    ({ id, title, favorite, servings, ingredients, steps }) => ({ id, title, favorite, servings, ingredients, steps })) });
  await writeFile(join(library, 'library.json'), legacy, 'utf8');
  const migrating = start();
  browser = await connect();
  await element('.recipe-row');
  await click('[data-page=shopping]');
  await element(`${tomato}[aria-checked="true"]`);
  assert.equal(await readFile(join(library, 'library.json'), 'utf8'), legacy, 'Read-only load should not write a migration.');
  await click('[data-page=recipes]');
  await click('.recipe-detail [data-favorite]');
  const migrated = await retry(async () => {
    const savedData = JSON.parse(await readFile(join(library, 'library.json'), 'utf8'));
    return savedData.schema === 2 && savedData;
  }, 'The first write did not persist version 2.');
  assert.deepEqual(migrated.meals, meals);
  assert.deepEqual(migrated.purchases, purchases);
  assert.equal(migrated.recipes.length, recipes.length);
  await click('[data-page=inventory]');
  await clickText('#page-actions button', '添加库存');
  await fill('#editor .form-body > label input', '番茄');
  await fill('.pantry-quantity-fields label:nth-child(1) input', '300');
  await fill('.pantry-quantity-fields label:nth-child(2) input', 'g');
  await click('#editor button[type=submit]');
  await editorClosed();
  await text('.pantry-stock-row', '300 g');
  await click('[data-page=recipes]');
  await fill('#recipe-search', '番茄炒蛋');
  await clickText('.detail-actions button', '开始烹饪');
  await text('.cook-step-panel', '番茄炒蛋');
  await clickText('.cook-navigation button', '下一步');
  await text('.cook-step-progress', '第 2 步');
  await fill('.cook-timer-form label:nth-child(1) input', '热锅');
  await fill('.cook-timer-form label:nth-child(2) input', '0');
  await fill('.cook-timer-form label:nth-child(3) input', '1');
  await click('.cook-timer-form button[type=submit]');
  await text('.cook-timer-list', '热锅');
  await fill('.cook-timer-form label:nth-child(1) input', '炖煮');
  await click('.cook-timer-form button[type=submit]');
  await text('.cook-timer-list', '炖煮');
  const runningTimers = JSON.parse(await readFile(join(library, 'library.json'), 'utf8')).timers;
  assert.equal(runningTimers.length, 2);
  shell('close');
  await retry(() => !shell('probe').visible, 'The timer workbench did not close to the tray.');
  await delay(1250);
  shell('open-from-tray');
  await retry(() => shell('probe').visible, 'The timer workbench did not reopen.');
  await text('.cook-timer-row', '时间到');
  assert.deepEqual(JSON.parse(await readFile(join(library, 'library.json'), 'utf8')).timers, runningTimers);
  await clickText('#page-actions button', '登记本次');
  await fill('#editor textarea', '用临期番茄');
  await clickText('.cook-stock-preview button', '预览库存扣除');
  await text('.cook-stock-output', '可扣 300 g');
  await click('.cook-consent input');
  await click('#editor button[type=submit]');
  await editorClosed();
  await text('.cook-history', '用临期番茄');
  const deducted = JSON.parse(await readFile(join(library, 'library.json'), 'utf8'));
  assert.equal(deducted.cookLogs.length, 1);
  assert.equal(deducted.stock.find((lot) => lot.name === '番茄').amount, '0/1');
  await clickText('.cook-history button', '撤销库存扣除');
  await click('#editor button[type=submit]');
  await editorClosed();
  await text('.cook-history', '已撤销库存扣除');
  shell('exit');
  assert.equal((await once(migrating, 'exit'))[0], 0);

  const cookingReload = start();
  browser = await connect();
  await element('.recipe-row');
  await click('[data-page=cooking]');
  await text('.cook-history', '用临期番茄');
  await text('.cook-history', '已撤销库存扣除');
  await text('.cook-timer-list', '炖煮');
  await click('[data-page=inventory]');
  await text('.pantry-stock-row', '300 g');
  shell('exit');
  assert.equal((await once(cookingReload, 'exit'))[0], 0);

  console.log(JSON.stringify({ valid: true, actualWebView2: true, persistedAfterRestart: true, aiCredentials: true,
    migratedV1: true, cookingHistory: true, timersAfterHide: true, inventoryUndo: true,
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
