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
  const recipeMarkup = '<main>公开菜谱的正文<script type="application/ld+json">' + JSON.stringify({ '@graph': [{
    '@type': ['Thing', 'Recipe'], name: '番茄蒸蛋', recipeYield: '2 人份', totalTime: 'PT20M',
    recipeIngredient: ['鸡蛋 2 个', '盐'], recipeInstructions: [{ '@type': 'HowToSection', itemListElement: [{ text: '蒸熟。' }] }],
  }] }) + '</script><script>throw new Error("page source executed")</script></main>';
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.aiCalls = []; window.aiConfigured = false; window.gaoNative = {
    load: async () => localStorage.getItem('test-library'),
    save: async (document) => {
      if (window.rejectNextSave) {
        window.rejectNextSave = false;
        throw new Error('模拟写入错误');
      }
      localStorage.setItem('test-library', document);
    },
    aiStatus: async () => ({ configured: window.aiConfigured, masked: window.aiConfigured ? '••••••••' : '' }),
    aiSetKey: async (words) => {
      if (words !== 'synthetic-fixture-credential-123') throw new Error('Unexpected synthetic credential.');
      window.aiConfigured = true;
      return window.gaoNative.aiStatus();
    },
    aiDeleteKey: async () => { window.aiConfigured = false; return window.gaoNative.aiStatus(); },
    aiFetch: async (url) => {
      if (url.includes('/slow')) throw new Error('读取公开来源超时。');
      if (url.endsWith('/track.vtt')) return { url, mime: 'text/vtt', text: 'WEBVTT\\n\\nNOTE\\nfixture editor note\\n\\nSTYLE\\n::cue { color: lime; }\\n\\nfixture-cue-id\\n00:00.000 --> 00:01.000\\n字幕 提醒加入菜叶' };
      if (url.endsWith('/watch')) return { url, mime: 'text/html', text: '<main>厨房短片<video><track kind="captions" src="/track.vtt"></video></main>' };
      return { url, mime: 'text/html', text: ${literal(recipeMarkup)} };
    },
    aiExtract: async (request) => {
      window.aiCalls.push(request);
      if (!window.aiConfigured) throw new Error('未配置密钥。');
      if (window.aiReturnMalformed) return '{not-json';
      return JSON.stringify({ title: request.text.includes('字幕') ? '字幕食谱' : request.images.length ? '画面食谱' : '网页食谱',
        servings: null, minutes: null, ingredients: [{ name: '芝麻', amount: '1/2', unit: '小勺' },
          { name: '豆腐', amount: null, unit: null }], steps: ['拌匀。'] });
    },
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

  await view(680, 760);
  await clickText('#page-actions button', '粘贴导入');
  const pasted = [
    '# 蒜蓉油麦菜', '人数：2', '难度：简单', '耗时：15分钟', '标签：素菜、家常', '器具：炒锅',
    '## 食材', '- 油麦菜 300g', '- 蒜 2 瓣', '## 步骤', '1. 爆香蒜末。', '2. 倒入油麦菜。',
  ].join('\n');
  await evaluate('(() => { const transfer = new DataTransfer(); ' +
    'transfer.items.add(new File([' + literal(pasted) + '], "fixture.md", { type: "text/markdown" })); ' +
    'const field = document.querySelector(".recipe-importer input[type=file]"); field.files = transfer.files; ' +
    'field.dispatchEvent(new Event("change", { bubbles: true })); })()');
  await text('.recipe-importer [role=status]', '已读取文件');
  assert.equal(await evaluate('document.querySelector(".recipe-importer textarea").value'), pasted);
  await fill('.recipe-importer textarea', pasted.replace('家常', '下饭'));
  await clickText('.recipe-importer button', '提取到表单');
  assert.equal(await evaluate('document.querySelector(".form-basics input").value'), '蒜蓉油麦菜');
  await evaluate('(async () => { const canvas = document.createElement("canvas"); canvas.width = 64; canvas.height = 32; ' +
    'const context = canvas.getContext("2d"); context.fillStyle = "#6d8b54"; context.fillRect(0, 0, 64, 32); ' +
    'const png = await new Promise(resolve => canvas.toBlob(resolve, "image/png")); const transfer = new DataTransfer(); ' +
    'transfer.items.add(new File([png], "fixture.png", { type: "image/png" })); const field = document.querySelector(".recipe-form-cover input"); ' +
    'field.files = transfer.files; field.dispatchEvent(new Event("change", { bubbles: true })); })()');
  await exists('.recipe-cover-preview:not([hidden])');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.recipe-detail h2', '蒜蓉油麦菜');
  await text('.recipe-meta', '15 分钟');
  await text('.recipe-meta', '下饭');
  await text('.recipe-tools', '炒锅');
  await retry(() => evaluate('document.querySelector(".recipe-cover")?.naturalWidth === 64'),
    'The compressed cover did not render.');
  await clickText('.detail-actions button', '复制为变体');
  assert.equal(await evaluate('document.querySelector(".form-basics input").value'), '蒜蓉油麦菜（变体）');
  await fill('.form-basics input', '油麦菜快炒');
  await fill('.recipe-form-meta input[type=number]', '7');
  await click('#editor button[type=submit]');
  await closeDialog();
  await fill('#recipe-search', '炒锅 油麦菜');
  assert.equal(await visibleCount('.recipe-row'), 2);
  await evaluate('(() => { const order = document.querySelector(".recipe-controls select"); order.value = "time"; ' +
    'order.dispatchEvent(new Event("change")); })()');
  await text('.recipe-list .recipe-row', '油麦菜快炒');
  await clickText('.recipe-controls button', '多选');
  await click('.recipe-choice:nth-child(1) input');
  await click('.recipe-choice:nth-child(2) input');
  await clickText('.recipe-rail > button', '分享 Markdown');
  const markdown = await evaluate('document.querySelector("#editor textarea").value');
  assert.match(markdown, /# 油麦菜快炒/);
  assert.match(markdown, /# 蒜蓉油麦菜/);
  assert.doesNotMatch(markdown, /data:image/);
  await evaluate('Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("blocked"); } } }); ' +
    'document.execCommand = () => false;');
  await click('#editor button[type=submit]');
  await text('#editor [role=status]', '内容已选中');
  assert(await evaluate('document.querySelector("#editor textarea").selectionEnd === document.querySelector("#editor textarea").value.length'));
  await clickText('.dialog-actions button', '关闭');
  await closeDialog();

  await clickText('#page-actions button', '粘贴导入');
  await fill('.recipe-importer textarea', [
    '# 莲藕小菜', '人数：2', '## 食材', '- 莲藕 1-2 根', '## 步骤', '1. 切莲藕。',
    '---', '# 蚕豆汤', '人数：4', '## 食材', '- 蚕豆 200 g', '## 步骤', '1. 煮蚕豆。',
  ].join('\n'));
  await clickText('.recipe-importer button', '提取到表单');
  await text('.recipe-importer [role=status]', '第 1 / 2 份');
  await text('.ai-ingredient-hint', '莲藕 1-2 根');
  assert.equal(await evaluate(query(ingredient) + '.value'), '莲藕');
  assert.equal(await evaluate(query(amount) + '.value'), '');
  await click('#editor button[type=submit]');
  assert(await evaluate('!JSON.parse(localStorage.getItem("test-library")).recipes.some(item => item.title === "莲藕小菜")'));
  await fill(amount, '2');
  await evaluate('(() => { const submit = document.querySelector("#editor button[type=submit]"); submit.click(); submit.click(); })()');
  await text('.recipe-importer [role=status]', '第 2 / 2 份');
  assert.equal(await evaluate(query(ingredient) + '.value'), '蚕豆');
  assert.equal(await evaluate('document.querySelector(".form-basics input[type=number]").value'), '4');
  assert.equal(await evaluate('JSON.parse(localStorage.getItem("test-library")).recipes.filter(item => item.title === "莲藕小菜").length'), 1);
  assert(await evaluate('!JSON.parse(localStorage.getItem("test-library")).recipes.some(item => item.title === "蚕豆汤")'));
  await click('#editor button[type=submit]');
  await closeDialog();
  const batch = await evaluate('JSON.parse(localStorage.getItem("test-library")).recipes.filter(item => ["莲藕小菜", "蚕豆汤"].includes(item.title))');
  assert.deepEqual(batch.map((item) => [item.title, item.servings, item.ingredients[0].name, item.steps]), [
    ['莲藕小菜', 2, '莲藕', ['切莲藕。']], ['蚕豆汤', 4, '蚕豆', ['煮蚕豆。']],
  ]);
  assert.notEqual(batch[0].id, batch[1].id);

  const saved = await evaluate('localStorage.getItem("test-library")');
  await evaluate('localStorage.setItem("test-library", "invalid-json")');
  await send('Page.reload');
  await text('#workspace', '资料库未打开');
  assert.equal(await visibleCount('#navigation button:disabled'), 7);
  assert.equal(await evaluate('localStorage.getItem("test-library")'), 'invalid-json');
  await evaluate(`localStorage.setItem("test-library", ${literal(saved)})`);
  await clickText('#workspace button', '重新读取');
  await exists('.recipe-row');
  assert.equal(await visibleCount('#navigation button:disabled'), 0);

  await view(980, 800);
  await click('[data-page=inventory]');
  await clickText('#page-actions button', '添加库存');
  await fill('#editor .form-body > label input', '番茄');
  await fill('.pantry-quantity-fields label:nth-child(1) input', '300');
  await fill('.pantry-quantity-fields label:nth-child(2) input', 'g');
  await fill('.pantry-quantity-fields label:nth-child(3) input', '350');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.pantry-stock-row', '库存偏低');
  await text('.pantry-stock-row', '300 g');

  await click('[data-page=ideas]');
  await text('.pantry-ideas', '还需要');
  await evaluate('(() => { const control = document.querySelector(".pantry-controls select:nth-of-type(1)"); ' +
    'control.value = "快手"; control.dispatchEvent(new Event("change")); })()');
  assert(await evaluate('[...document.querySelectorAll(".pantry-idea")].every(card => card.textContent.includes("快手"))'));

  await click('[data-page=shopping]');
  await text(tomato, '975 g');
  await click('.pantry-shopping-mode input');
  await text(tomato, '675 g');
  await click('.pantry-shopping-mode input');
  await text(tomato, '975 g');
  await clickText('#page-actions button', '手动添加');
  await fill('#editor .form-body > label input', '白芝麻');
  await fill('.pantry-form-columns label:nth-child(1) input', '1');
  await fill('.pantry-form-columns label:nth-child(2) input', '包');
  await click('#editor button[type=submit]');
  await closeDialog();
  const sesame = `.shop-item[data-key='["白芝麻","unit:包"]']`;
  await text(sesame, '1 包');
  await click('button[aria-label="调整白芝麻采购数量"]');
  await fill('#editor .form-body > label input', '2');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text(sesame, '2 包');
  await click(sesame);
  await exists(`${sesame}[aria-checked="true"]`);
  await clickText('#page-actions button', '分享');
  assert.match(await evaluate('document.querySelector("#editor textarea").value'), /- \[x\] 白芝麻 2 包/);
  await clickText('.dialog-actions button', '关闭');
  await clickText('#page-actions button', '已购入库');
  await text('#editor-title', '确认');
  assert(!await evaluate('JSON.parse(localStorage.getItem("test-library")).stock.some(item => item.name === "白芝麻")'));
  await click('#editor button[type=submit]');
  await closeDialog();
  assert(await evaluate('JSON.parse(localStorage.getItem("test-library")).stock.some(item => item.name === "白芝麻")'));
  await clickText('#page-actions button', '撤销上次入库');
  await click('#editor button[type=submit]');
  await closeDialog();
  assert(!await evaluate('JSON.parse(localStorage.getItem("test-library")).stock.some(item => item.name === "白芝麻")'));

  await click('[data-page=recipes]');
  await fill('#recipe-search', '番茄炒蛋');
  await clickText('.detail-actions button', '开始烹饪');
  await text('.cook-step-panel', '番茄炒蛋');
  await text('.cook-step-ingredients', '300 g');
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
  const timers = await evaluate('JSON.parse(localStorage.getItem("test-library")).timers');
  await send('Page.reload');
  await exists('.recipe-row');
  await click('[data-page=cooking]');
  await text('.cook-step-progress', '第 2 步');
  await text('.cook-timer-list', '热锅');
  await text('.cook-timer-list', '炖煮');
  assert.deepEqual(await evaluate('JSON.parse(localStorage.getItem("test-library")).timers'), timers);
  await clickText('#page-actions button', '登记本次');
  await fill('#editor textarea:nth-of-type(1)', '少油更清爽');
  await evaluate('document.querySelector("#editor .cook-form-grid select").value = "4"');
  await clickText('.cook-stock-preview button', '预览库存扣除');
  await text('.cook-stock-output', '可扣 300 g');
  await click('.cook-consent input');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.cook-history', '少油更清爽');
  await text('.cook-history', '4 / 5 分');
  await clickText('.cook-history button', '撤销库存扣除');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.cook-history', '已撤销库存扣除');
  await click('[data-page=inventory]');
  await text('.pantry-stock-row', '300 g');

  await view(300, 760);
  for (const page of ['inventory', 'ideas', 'cooking']) {
    await click(`[data-page=${page}]`);
    const layout = await evaluate('({ viewport: innerWidth, content: document.documentElement.scrollWidth })');
    assert(layout.content <= layout.viewport, `${page} overflowed at 300px: ${layout.content}px`);
  }

  await click('[data-page=ai]');
  const compact = await evaluate('({ viewport: innerWidth, content: document.documentElement.scrollWidth })');
  assert(compact.content <= compact.viewport, `AI import overflowed at 300px: ${compact.content}px`);
  await view(1000, 850);
  await text('.ai-key-status', '尚未保存密钥');
  const key = '#workspace input[type=password]';
  const publicLink = '#workspace input[type=url]';
  await fill(publicLink, 'https://recipes.example/egg?privateQuery=skip');
  await clickText('#workspace button', '准备导入内容');
  await text('.ai-destination', 'OpenAI API · 模型 gpt-5.4-mini');
  assert(await evaluate('[...document.querySelectorAll(".ai-output button")].find(b => b.textContent.includes("发送给 OpenAI")).disabled'));
  assert.equal(await evaluate('window.aiCalls.length'), 0);
  await clickText('.ai-output button', '直接用网页数据填入');
  await text('#editor-title', '核对导入食谱草稿');
  assert.equal(await evaluate('document.querySelector("#editor .form-basics input").value'), '番茄蒸蛋');
  assert.equal(await evaluate('document.querySelector("#editor .recipe-form-meta input[type=number]").value'), '20');
  assert.equal(await evaluate('document.querySelector("#editor .ai-source-fields input[type=url]").value'), 'https://recipes.example/egg');
  assert.equal(await evaluate('document.querySelector(".ingredient-fields:nth-child(2) label:nth-child(2) input").value'), '');
  await clickText('.dialog-actions button', '取消');
  await closeDialog();
  await title('AI 导入');
  await text('.ai-output', '直接用网页数据填入');
  assert.equal(await evaluate(query(publicLink) + '.value'), 'https://recipes.example/egg?privateQuery=skip');

  await fill(key, 'synthetic-fixture-credential-123');
  await fill('.ai-card:first-child input:not([type=password])', 'vision-fixture');
  await clickText('#workspace button', '保存设置');
  await text('.ai-key-status', '••••••••');
  assert.equal(await evaluate('document.querySelector("#workspace input[type=password]").value'), '');
  assert(!await evaluate('localStorage.getItem("test-library").includes("synthetic-fixture-credential-123")'));
  await fill(publicLink, 'https://recipes.example/slow');
  await clickText('#workspace button', '准备导入内容');
  await text('.ai-card:nth-child(2) .ai-feedback', '超时');
  const chooseTextFile = () => evaluate('(() => { const transfer = new DataTransfer(); ' +
    'transfer.items.add(new File(["fixture"], "清除选取.txt", { type: "text/plain" })); ' +
    'const field = document.querySelector("#workspace input[type=file]"); field.files = transfer.files; ' +
    'field.dispatchEvent(new Event("change", { bubbles: true })); })()');
  await chooseTextFile();
  assert.equal(await evaluate(query(publicLink) + '.value'), '');
  await clickText('.ai-card:nth-child(2) button', '清除已选文件');
  assert.equal(await evaluate('document.querySelector("#workspace input[type=file]").files.length'), 0);
  await chooseTextFile();
  await fill(publicLink, 'https://recipes.example/watch');
  await clickText('#workspace button', '准备导入内容');
  await text('.ai-destination', 'vision-fixture');
  const captionPreview = await evaluate('document.querySelector(".ai-output textarea").value');
  assert.match(captionPreview, /字幕 提醒加入菜叶/);
  assert.doesNotMatch(captionPreview, /fixture editor note|::cue|fixture-cue-id/);
  assert.equal(await evaluate('window.aiCalls.length'), 0);
  await clickText('.ai-output button', '发送给 OpenAI');
  await text('.ai-output h3', '字幕食谱');
  assert.deepEqual(await evaluate('Object.keys(window.aiCalls[0]).sort()'), ['images', 'model', 'text']);
  assert.equal(await evaluate('window.aiCalls[0].text'), captionPreview);
  await clickText('.ai-output button', '打开新食谱草稿');
  await text('#editor-title', '核对导入食谱草稿');
  await clickText('.dialog-actions button', '取消');
  await closeDialog();
  await text('.ai-output h3', '字幕食谱');
  assert.equal(await evaluate('window.aiCalls.length'), 1);

  await fill(publicLink, '');
  await evaluate(`(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 48; canvas.height = 24;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = 'teal'; ctx.fillRect(0, 0, 48, 24);
    const photo = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    const transfer = new DataTransfer(); transfer.items.add(new File([photo], '盘子.png', {type:'image/png'}));
    const field = document.querySelector('#workspace input[type=file]'); field.files = transfer.files;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await clickText('#workspace button', '准备导入内容');
  await exists('.ai-frames img');
  assert.equal(await evaluate('window.aiCalls.length'), 1);
  await evaluate('window.aiReturnMalformed = true');
  await clickText('.ai-output button', '发送给 OpenAI');
  await text('.ai-card:nth-child(2) .ai-feedback', 'JSON');
  await evaluate('window.aiReturnMalformed = false');
  await clickText('.ai-output button', '发送给 OpenAI');
  await text('.ai-output h3', '画面食谱');
  assert(await evaluate('window.aiCalls.at(-1).images.length === 1 && window.aiCalls.at(-1).images[0].startsWith("data:image/jpeg;base64,")'));
  await clickText('.ai-output button', '打开新食谱草稿');
  await text('#editor-title', '核对导入食谱草稿');
  assert.equal(await evaluate('document.querySelector("#editor .form-basics input[type=number]").value'), '');
  assert.equal(await evaluate('document.querySelector(".ingredient-fields label:nth-child(3) input").value'), '小勺');
  assert.equal(await evaluate('document.querySelector(".ingredient-fields:nth-child(2) label:nth-child(3) input").value'), '');
  await fill('#editor .form-basics input', '核对过的芝麻豆腐');
  await fill('#editor .form-basics input[type=number]', '2');
  await fill('.ingredient-fields:nth-child(2) label:nth-child(2) input', '1');
  await fill('.ingredient-fields:nth-child(2) label:nth-child(3) input', '块');
  await click('#editor button[type=submit]');
  await closeDialog();
  await text('.recipe-detail h2', '核对过的芝麻豆腐');
  await text('.ai-recipe-source', '盘子.png');

  await click('[data-page=ai]');
  assert(await evaluate('document.querySelector(".ai-output").hidden'));
  const videoFile = fileURLToPath(new URL('./fixtures/synthetic-96x64.webm', import.meta.url));
  const { root: documentNode } = await send('DOM.getDocument');
  const { nodeId: localVideoInput } = await send('DOM.querySelector', { nodeId: documentNode.nodeId, selector: '#workspace input[type=file]' });
  const beforeVideo = await evaluate('window.aiCalls.length');
  await send('DOM.setFileInputFiles', { nodeId: localVideoInput, files: [videoFile] });
  assert.equal(await evaluate('document.querySelector("#workspace input[type=file]").files[0].name'), 'synthetic-96x64.webm');
  await clickText('#workspace button', '准备导入内容');
  const videoFrames = await retry(() => evaluate(`(() => {
    const frames = [...document.querySelectorAll('.ai-frames img')];
    return frames.length > 1 && frames.every(img => img.naturalWidth === 96 && img.naturalHeight === 64) && frames.map(img => img.src);
  })()`), 'Edge did not decode multiple 96×64 local video frames.');
  assert.equal(new Set(videoFrames).size, videoFrames.length);
  assert.equal(await evaluate('window.aiCalls.length'), beforeVideo);
  await clickText('.ai-output button', '发送给 OpenAI');
  await text('.ai-output h3', '画面食谱');
  const videoRequest = await evaluate('window.aiCalls.at(-1)');
  assert.deepEqual(Object.keys(videoRequest).sort(), ['images', 'model', 'text']);
  assert.deepEqual(videoRequest.images, videoFrames);
  assert(videoRequest.images.every((frame) => frame.startsWith('data:image/jpeg;base64,')));

  await clickText('#workspace button', '删除密钥');
  await text('.ai-key-status', '尚未保存密钥');
  assert(!await evaluate('document.body.innerText.includes("synthetic-fixture-credential-123")'));
  assert.deepEqual(runtimeErrors, []);
  console.log('PASS Edge recipe imports, inventory, cooking, AI webpage/photo/captions/local-video frames, credential masking and editable drafts.');
} finally {
  socket?.close();
  if (browser?.pid && browser.exitCode === null && browser.signalCode === null) {
    const closed = once(browser, 'exit');
    browser.kill();
    await Promise.race([closed, delay(3000)]);
  }
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
