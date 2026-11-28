import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const edge = process.env.GAO_TEST_EDGE ||
  join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const temporary = await mkdtemp(join(tmpdir(), 'GaoJiaYao-browser-'));
const site = join(temporary, 'app');
const profile = join(temporary, 'profile');

async function retry(probe, message) {
  const end = Date.now() + 10000;
  let error;
  while (Date.now() < end) {
    try {
      const result = await probe();
      if (result) return result;
    } catch (caught) { error = caught; }
    await delay(50);
  }
  throw new Error(message, { cause: error });
}

let browser;
let socket;
try {
  await cp(join(root, 'app'), site, { recursive: true });
  await copyFile(join(root, 'branding', 'AppIcon-128.png'), join(site, 'icon.png'));
  const address = pathToFileURL(join(site, 'index.html')).href;
  browser = spawn(edge, ['--headless=new', '--disable-gpu', '--disable-background-networking', '--no-first-run',
    '--disable-extensions', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  let launchError;
  browser.on('error', (error) => { launchError = error; });
  const port = await retry(() => readFile(join(profile, 'DevToolsActivePort'), 'utf8').then((file) => Number(file.split('\n')[0])),
    'Edge did not expose its local DevTools port.');
  assert.ifError(launchError);
  const target = await retry(async () => {
    const result = await fetch(`http://127.0.0.1:${port}/json/list`);
    return (await result.json()).find((item) => item.type === 'page');
  }, 'Edge did not open a test page.');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');

  const pending = new Map();
  const runtimeErrors = [];
  let id = 0;
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') runtimeErrors.push(message.params.exceptionDetails.text);
    const record = pending.get(message.id);
    if (!record) return;
    pending.delete(message.id);
    clearTimeout(record.timer);
    if (message.error) record.reject(new Error(message.error.message));
    else record.resolve(message.result);
  });
  function send(method, params = {}) {
    const call = ++id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(call); reject(new Error(`Timed out in ${method}`)); }, 20000);
      pending.set(call, { resolve, reject, timer });
      socket.send(JSON.stringify({ id: call, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  const literal = JSON.stringify;
  const query = (selector) => `document.querySelector(${literal(selector)})`;
  const exists = (selector) => retry(() => evaluate(`Boolean(${query(selector)})`), `Missing ${selector}`);
  const click = async (selector) => {
    await exists(selector);
    await evaluate(`${query(selector)}.click()`);
  };
  const clickText = (scope, text) => evaluate(`[...document.querySelectorAll(${literal(scope)})].find(button => button.textContent.includes(${literal(text)})).click()`);
  const fill = (selector, value) => evaluate(`(() => {
    const control = ${query(selector)};
    control.value = ${literal(value)};
    control.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const text = (selector, value) => retry(() => evaluate(`${query(selector)}?.textContent.includes(${literal(value)})`), `Missing "${value}" in ${selector}`);
  const title = (value) => text('#page-title', value);
  const closeDialog = () => retry(() => evaluate('!document.querySelector("#editor").open'), 'The editor did not close.');
  const visibleCount = (selector) => evaluate(`document.querySelectorAll(${literal(selector)}).length`);
  const view = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.gaoNative = {
    load: async () => localStorage.getItem('test-library'),
    save: async (document) => {
      if (window.rejectNextSave) {
        window.rejectNextSave = false;
        throw new Error('模拟写入错误');
      }
      localStorage.setItem('test-library', document);
    }
  };` });
  await view(1180, 820);
  await send('Page.navigate', { url: address });
  await text('#workspace', '第一份食谱');
  await retry(() => evaluate('document.querySelector(".brand img").naturalWidth === 128'), 'The branded image did not load.');
  await clickText('#workspace button', '载入示例');
  await text('.recipe-detail h2', '番茄炒蛋');
  assert.equal(await visibleCount('.recipe-row'), 4);
  await fill('.servings-control input', '4');
  await text('.ingredient-list', '600 g');
  await fill('#recipe-search', '蛋花浮起');
  await text('.recipe-detail h2', '番茄蛋花汤');
  assert.equal(await visibleCount('.recipe-row'), 1);
  await click('.recipe-detail [data-favorite]');
  await exists('.recipe-detail [data-favorite][aria-pressed="true"]');
  await fill('#recipe-search', '');
  await clickText('.segments button', '已收藏');
  assert.equal(await visibleCount('.recipe-row'), 2);

  await clickText('#page-actions button', '新建食谱');
  await fill('.form-basics input', '香菜拌番茄');
  const [ingredient, amount, unit] = [1, 2, 3].map((position) => `.ingredient-fields label:nth-child(${position}) input`);
  await fill(ingredient, '番茄');
  await fill(amount, '1/0');
  await fill(unit, 'kg');
  await fill('#editor textarea', '番茄切块\n拌入香菜');
  await click('#editor button[type=submit]');
  await text('#editor [role=alert]', '用量须大于 0');
  await fill(amount, '1/4');
  await evaluate('window.rejectNextSave = true');
  await click('#editor button[type=submit]');
  await text('#notice.error', '模拟写入错误');
  assert.equal(await evaluate('document.querySelector(".form-basics input").value'), '香菜拌番茄');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("test-library")).recipes.length'), 4);
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.recipe-detail h2', '香菜拌番茄');
  await clickText('.detail-actions button', '编辑');
  await fill('#editor textarea', '番茄切块\n拌入切碎的香菜');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.steps', '切碎的香菜');

  await click('[data-page=week]');
  await title('每周菜单');
  assert.equal(await visibleCount('.calendar .day'), 7);
  await click('[data-page=shopping]');
  const tomato = '.shop-item[data-key=\'["番茄","mass"]\']';
  await text(tomato, '800 g');
  await text('.shop-item[data-key=\'["鸡蛋","unit:个"]\']', '7 个');
  await text('.shop-item[data-key=\'["鸡蛋","mass"]\']', '100 g');
  await click(tomato);
  await exists(`${tomato}[aria-checked="true"]`);
  await send('Page.reload');
  await exists('.recipe-row');
  await click('[data-page=shopping]');
  await exists(`${tomato}[aria-checked="true"]`);
  await click('[data-page=week]');
  await clickText('.meal-tile', '番茄蛋花汤');
  await fill('.meal-fields input[type=number]', '4');
  await click('#editor button[type=submit]');
  await closeDialog();
  await click('[data-page=shopping]');
  await text(tomato, '1000 g');
  await exists(`${tomato}[aria-checked="false"]`);
  await click('[data-page=week]');
  await clickText('.meal-tile', '番茄蛋花汤');
  await click('#editor input[type=checkbox]');
  await click('#editor button[type=submit]');
  await closeDialog();
  await click('[data-page=shopping]');
  await text(tomato, '600 g');
  await exists(`${tomato}[aria-checked="true"]`);

  await click('[data-page=recipes]');
  await fill('#recipe-search', '香菜');
  await fill('.servings-control input', '3');
  await clickText('.detail-actions button', '安排到菜单');
  assert.equal(await evaluate('document.querySelector(".meal-fields input[type=number]").value'), '3');
  await click('#editor button[type=submit]');
  await closeDialog();
  await title('每周菜单');
  await text('.calendar', '香菜拌番茄');
  await click('[data-page=shopping]');
  await text(tomato, '975 g');
  await exists(`${tomato}[aria-checked="false"]`);
  await click('#next-week');
  await text('#workspace', '本周采购单是空的');
  await click('#previous-week');
  await text(tomato, '975 g');

  for (const width of [1180, 680, 360, 300]) {
    await view(width, 760);
    for (const page of ['recipes', 'week', 'shopping']) {
      await click(`[data-page=${page}]`);
      const layout = await evaluate('({ viewport: innerWidth, content: document.documentElement.scrollWidth })');
      assert(layout.content <= layout.viewport, `${page} overflowed at ${width}px: ${layout.content}px`);
    }
    await click('[data-page=recipes]');
    await clickText('#page-actions button', '新建食谱');
    const dialog = await evaluate('document.querySelector("#editor").getBoundingClientRect().toJSON()');
    assert(dialog.left >= 0 && dialog.right <= width && dialog.top >= 0 && dialog.bottom <= 760,
      `Recipe dialog overflowed at ${width}px`);
    await clickText('.dialog-actions button', '取消');
    await closeDialog();
  }

  const saved = await evaluate('localStorage.getItem("test-library")');
  await evaluate('localStorage.setItem("test-library", "invalid-json")');
  await send('Page.reload');
  await text('#workspace', '资料库未打开');
  assert.equal(await visibleCount('#navigation button:disabled'), 3);
  assert.equal(await evaluate('localStorage.getItem("test-library")'), 'invalid-json');
  await evaluate(`localStorage.setItem("test-library", ${literal(saved)})`);
  await clickText('#workspace button', '重新读取');
  await exists('.recipe-row');
  assert.equal(await visibleCount('#navigation button:disabled'), 0);
  assert.deepEqual(runtimeErrors, []);
  console.log('PASS Edge recipes, serving conversion, weekly menu, purchase persistence, narrow layouts and recovery.');
} finally {
  socket?.close();
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
    const closed = once(browser, 'exit');
    browser.kill();
    await Promise.race([closed, delay(3000)]);
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
