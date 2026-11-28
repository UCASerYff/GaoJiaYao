const assert = require('node:assert/strict');
const test = require('node:test');
const core = require('../app/core.js');
const guides = require('../app/recipes.js');

const recipe = (extras = {}) => core.recipe({
  id: 'small-dish', title: '蒜蓉油麦菜', servings: 2, favorite: true,
  ingredients: [{ name: '油麦菜', amount: '300', unit: 'g' }], steps: ['起锅下蒜末，加入油麦菜。'],
  ...extras,
});

test('legacy recipes remain valid and metadata gets normalized on reload', () => {
  const legacy = recipe();
  assert.deepEqual({ tags: legacy.tags, tools: legacy.tools, difficulty: legacy.difficulty,
    minutes: legacy.minutes, cover: legacy.cover }, { tags: [], tools: [], difficulty: '', minutes: null, cover: '' });
  const metadata = recipe({ tools: [' 炒锅 ', '木铲'], tags: ['快手', '　快手', 'ＶＥＧ', 'veg'],
    difficulty: 'easy', minutes: '15', cover: 'data:image/jpeg;base64,/9j/4AAQ' });
  assert.equal(metadata.minutes, 15);
  assert.deepEqual(metadata.tags, ['快手', 'ＶＥＧ']);
  const read = core.parseLibrary(JSON.stringify({ ...core.emptyLibrary(), recipes: [metadata] })).recipes[0];
  assert.deepEqual(read, metadata);
  assert.deepEqual(core.findRecipes([legacy, metadata], '炒锅 快手 油麦菜', true), [metadata]);
  assert.throws(() => recipe({ minutes: 1.5 }), /耗时/);
  assert.throws(() => recipe({ minutes: true }), /耗时/);
  assert.throws(() => recipe({ difficulty: 'hard' }), /难度/);
  assert.throws(() => recipe({ tags: '快手' }), /标签/);
  assert.throws(() => recipe({ cover: 'https://example.com/photo.jpg' }), /照片/);
});

test('paste understands structured Markdown, ingredient layouts and unresolved amounts', () => {
  const parsed = guides.parseRecipeText([
    '# 蒜蓉油麦菜', '', '人数：３ 人份', '难度：简单', '耗时：1小时 5分钟', '标签：快手、素菜', '器具：炒锅，木铲',
    '## 用料', '- 油麦菜 300g', '- 1.5克盐', '- 生抽：1 1/2 大勺', '- 橄榄油｜⅓｜小勺', '- 糖 少许',
    '## 做法', '1. 在锅里爆香蒜末。', '2.倒入油麦菜。',
  ].join('\n'));
  assert.deepEqual(parsed, {
    title: '蒜蓉油麦菜', servings: '3', difficulty: 'easy', minutes: '65', tags: ['快手', '素菜'],
    tools: ['炒锅', '木铲'], ingredients: [
      { name: '油麦菜', amount: '300', unit: 'g' },
      { name: '盐', amount: '1.5', unit: '克' },
      { name: '生抽', amount: '1 1/2', unit: '大勺' },
      { name: '橄榄油', amount: '⅓', unit: '小勺' },
      { name: '糖', amount: '', unit: '' },
    ], steps: ['在锅里爆香蒜末。', '倒入油麦菜。'], unresolved: ['糖 少许'],
  });
  assert.throws(() => guides.parseRecipeText('x'.repeat(60001)), /最多/);
});

test('decodes local UTF-8, BOM UTF-16 and legacy Chinese text files', () => {
  const fixture = '# 菜谱\r\n食材\r\n番茄 300 g';
  const normalized = fixture.replace(/\r\n/g, '\n');
  assert.equal(guides.decodeRecipeFile(Buffer.from(fixture)), normalized);
  assert.equal(guides.decodeRecipeFile(Buffer.from('\ufeff' + fixture, 'utf16le')), normalized);
  assert.equal(guides.decodeRecipeFile(Buffer.from('\ufeff' + fixture, 'utf16le').swap16()), normalized);
  assert.equal(guides.decodeRecipeFile(Buffer.from([0xb7, 0xac, 0xc7, 0xd1])), '番茄');
  assert.throws(() => guides.decodeRecipeFile(Buffer.from([0x01, 0x02, 0x03])), /纯文本/);
});

test('shared Markdown becomes separate drafts without mixing servings, ingredients or steps', () => {
  const first = recipe();
  const second = recipe({ id: 'soup', title: '面汤', servings: 4,
    ingredients: [{ name: '面', amount: '200', unit: 'g' }], steps: ['煮面。'] });
  const markdown = guides.makeMarkdown([first, second]);
  for (const source of [markdown, markdown.replace('\n---\n', '\n'), markdown.replaceAll('\n', '\r\n')]) {
    const drafts = guides.parseRecipeDocuments(source);
    assert.deepEqual(drafts.map((draft) => [draft.title, draft.servings, draft.ingredients, draft.steps, draft.unresolved]), [
      [first.title, '2', first.ingredients, first.steps, []],
      [second.title, '4', second.ingredients, second.steps, []],
    ]);
  }
  assert.throws(() => guides.parseRecipeText(markdown), /多份食谱/);
  assert.equal(guides.parseRecipeDocuments('# 单份\n---\n# 食材\n盐 1 g\n# 做法\n搅拌。').length, 1);
});

test('ingredient ranges keep the real name and original input for explicit review', () => {
  const ranges = ['番茄 2-3 个', '面粉 100到200 g', '½–1 小勺盐', '糖｜1～2｜小勺', '油 ½ mL 至 5 mL'];
  const parsed = guides.parseRecipeText(['汤', '食材：', ...ranges, '粗盐 1 1/2 大勺', '步骤：', '搅拌。'].join('\n'));
  assert.deepEqual(parsed.ingredients, [
    { name: '番茄', amount: '', unit: '个', hint: ranges[0] },
    { name: '面粉', amount: '', unit: 'g', hint: ranges[1] },
    { name: '盐', amount: '', unit: '小勺', hint: ranges[2] },
    { name: '糖', amount: '', unit: '小勺', hint: ranges[3] },
    { name: '油', amount: '', unit: 'mL', hint: ranges[4] },
    { name: '粗盐', amount: '1 1/2', unit: '大勺' },
  ]);
  assert.deepEqual(parsed.unresolved, ranges);
});

test('sorts independently from the stored recipe order using cook history', () => {
  const entries = [
    recipe({ id: 'low', title: '凉拌12', minutes: 20, favorite: true }),
    recipe({ id: 'recent', title: '凉拌2', favorite: false }),
    recipe({ id: 'frequent', title: '凉拌3', minutes: 8, favorite: false }),
  ];
  const history = [
    { recipeId: 'frequent', date: '2026-11-29' },
    { recipeId: 'recent', date: '2026-12-02' },
    { recipeId: 'frequent', date: '2026-11-28' },
  ];
  const ids = (result) => result.map((entry) => entry.id);
  assert.deepEqual(ids(guides.orderRecipes(entries, 'title', history)), ['recent', 'frequent', 'low']);
  assert.deepEqual(ids(guides.orderRecipes(entries, 'favorites', history)), ['low', 'recent', 'frequent']);
  assert.deepEqual(ids(guides.orderRecipes(entries, 'time', history)), ['frequent', 'low', 'recent']);
  assert.deepEqual(ids(guides.orderRecipes(entries, 'recent', history)), ['recent', 'frequent', 'low']);
  assert.deepEqual(ids(guides.orderRecipes(entries, 'frequent', history)), ['frequent', 'recent', 'low']);
  assert.deepEqual(ids(guides.orderRecipes(entries, 'library', history)), ['low', 'recent', 'frequent']);
});

test('shares selected recipes as Markdown with friendly units and no image data', () => {
  const first = recipe({ title: '家常 [炒菜]', minutes: 15, difficulty: 'medium', tags: ['家常'], tools: ['炒锅'],
    cover: 'data:image/jpeg;base64,/9j/4AAQ' });
  const second = recipe({ id: 'soup', title: '家常汤' });
  const markdown = guides.makeMarkdown([first, second]);
  assert.match(markdown, /耗时：15 分钟\n难度：中等\n标签：家常\n器具：炒锅/);
  assert.match(markdown, /## 食材\n\n- 油麦菜 300 g/);
  assert.match(markdown, /## 步骤\n\n1\. 起锅/);
  assert.match(markdown, /\n---\n\n# 家常汤/);
  assert.doesNotMatch(markdown, /data:image/);
  assert.equal(guides.parseRecipeText(guides.makeMarkdown([first])).title, first.title);
});
