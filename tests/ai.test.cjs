const assert = require('node:assert/strict');
const test = require('node:test');
const ai = require('../app/ai.js');
const core = require('../app/core.js');

test('validates model IDs, web links, and provenance stored without queries or fragments', () => {
  assert.equal(ai.modelId(' gpt-5.4-mini '), 'gpt-5.4-mini');
  for (const text of ['', 'x\ny', 'https://other.example', '带空格 model']) assert.throws(() => ai.modelId(text), /模型/);
  for (const text of ['file:///tmp/secret', 'http://localhost', 'http://login@example.com/', 'https://example.com:10000/a', 'http://x.local/a']) {
    assert.throws(() => ai.webURL(text), /公开/);
  }
  assert.equal(ai.webURL('../track.vtt', 'https://recipes.example/watch/abc/').href, 'https://recipes.example/watch/track.vtt');
  assert.deepEqual(ai.source({ kind: 'page', label: '  料理站 ', url: 'https://recipes.example/dish?unused=1#instructions' }),
    { kind: 'page', label: '料理站', url: 'https://recipes.example/dish' });
});

test('keeps unavailable ingredients, units, serving counts and minutes editable and blank', () => {
  const data = { title: '芝麻拌豆腐', servings: null, minutes: null,
    ingredients: [{ name: '芝麻', amount: '1/2', unit: '小勺' }, { name: '豆腐', amount: null, unit: null }], steps: ['拌匀。'] };
  const origin = ai.source({ kind: 'video', label: '家用料理.mp4' });
  const draft = ai.draftFromModel(JSON.stringify(data), origin);
  assert.equal(draft.servings, null);
  assert.equal(draft.minutes, null);
  assert.deepEqual(draft.ingredients, [{ name: '芝麻', amount: '1/2', unit: '小勺' }, { name: '豆腐', amount: '', unit: '' }]);
  assert.deepEqual(draft.source, origin);
  assert.throws(() => ai.draftFromModel('{'), /JSON/);
  assert.throws(() => ai.draftFromModel(JSON.stringify({ ...data, servings: 3.5 })), /份数/);
  assert.throws(() => ai.draftFromModel(JSON.stringify({ ...data, ingredients: [{ name: '盐' }] })), /文字/);
  assert.throws(() => ai.draftFromModel(JSON.stringify({ ...data, steps: [null] })), /步骤/);
  assert.throws(() => ai.draftFromModel('{"title":null,"servings":null,"minutes":null,"ingredients":[],"steps":[]}'), /没识别/);
});

test('selects real Recipe and VideoObject nodes, including nested JSON-LD graphs', () => {
  const recipe = { '@type': ['Thing', 'https://schema.org/Recipe'], name: '丝瓜汤' };
  const video = { '@type': 'VideoObject', contentUrl: 'https://recipes.example/video.mp4' };
  assert.deepEqual(ai.nodes({ '@graph': [{ '@type': 'BreadcrumbList' }, { mainEntity: [recipe, video] }] }, ['Recipe', 'VideoObject']),
    [{ type: 'Recipe', item: recipe }, { type: 'VideoObject', item: video }]);
  assert.equal(ai.minutesFromDuration('PT1H10M1S'), 71);
  assert.equal(ai.minutesFromDuration('P1D'), null);
});

test('keeps AI preferences and provenance without a secret in the recipe library', () => {
  const recipe = core.recipe({ id: 'tofu', title: '豆腐', favorite: false, servings: 2,
    ingredients: [{ name: '豆腐', amount: '1/2', unit: '块' }], steps: ['切块。'],
    source: { kind: 'page', label: '配方页', url: 'https://recipes.example/tofu?token=synthetic-value' } });
  const data = { ...core.emptyLibrary(), aiModel: 'gpt-5.4-mini', recipes: [recipe], aiKey: 'never-write-synthetic-key' };
  const parsed = core.parseLibrary(JSON.stringify(data));
  assert.deepEqual(parsed.recipes[0].source, { kind: 'page', label: '配方页', url: 'https://recipes.example/tofu' });
  assert.equal(parsed.aiModel, ai.defaultModel);
  assert(!JSON.stringify(parsed).includes('synthetic'));
});

test('public-source fetch uses typed data and leaves timeout failures available to the form', async () => {
  const calls = [];
  const deps = { api: { aiFetch: async (url) => {
    calls.push(url);
    if (url.includes('/slow')) throw new Error('读取来源超时。');
    return { text: '把番茄切开。', mime: 'text/plain', url };
  } } };
  const result = await ai.prepare({ url: 'https://recipes.example/a', file: null, text: '补充步骤。' }, deps);
  assert.equal(result.text, '补充步骤。\n\n把番茄切开。');
  assert.deepEqual(calls, ['https://recipes.example/a']);
  await assert.rejects(ai.prepare({ url: 'https://recipes.example/slow', file: null, text: '' }, deps), /超时/);
  await assert.rejects(ai.prepare({ url: 'https://recipes.example/a', file: {}, text: '' }, deps), /每次只/);
});
