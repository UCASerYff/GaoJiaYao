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

test('keeps spoken subtitle lines while dropping WebVTT metadata and cue identifiers', async () => {
  const caption = [
    '\uFEFFWEBVTT cooking lesson',
    'Kind: captions',
    'Language: en',
    '',
    'NOTE editorial note',
    'Do not include this text.',
    '',
    'STYLE',
    '::cue { color: lime; }',
    '',
    'REGION',
    'id:steps',
    'width:75%',
    '',
    'cue-step-one',
    '00:00.200 --> 00:01.000 region:steps align:start',
    'Cut the tomato.',
    '2',
    '',
    'cue-step-two',
    '00:01.000 --> 00:02.000',
    'Add salt and stir.',
    '',
    'NOTE',
    '00:02.000 --> 00:03.000',
    'This whole note is private to the subtitle file.',
    '',
  ].join('\r\n');
  const expected = 'Cut the tomato.\n2\nAdd salt and stir.';
  assert.equal(ai.captionText(caption), expected);
  assert.equal(ai.captionText('WEBVTT\n\nSTYLE\n::cue { color: lime; }'), '');
  assert.equal(ai.captionText('WEBVTT\n\nREGION\n00:00.000 --> 00:01.000\nMix.'), 'Mix.');
  assert.equal(ai.captionText('1\n00:00:01,500 --> 00:00:02,100\nAdd salt.\n\n2\n00:00:02,100 --> 00:00:03,200\nMix.'), 'Add salt.\nMix.');
  assert.equal(ai.captionText('Plain transcript:\nCut the tomato.\n2'), 'Plain transcript:\nCut the tomato.\n2');

  const file = new File([caption], 'steps.vtt', { type: 'text/vtt' });
  const preview = await ai.prepare({ file, text: '补充文字。' }, { decodeFile: (data) => new TextDecoder().decode(data) });
  assert.equal(preview.text, `补充文字。\n\n${expected}`);
  const publicPreview = await ai.prepare({ url: 'https://recipes.example/captions', text: '' }, {
    api: { aiFetch: async (url) => ({ url, mime: 'text/plain', text: caption }) },
  });
  assert.equal(publicPreview.text, expected);
});

test('selects one source, retaining notes across file switches and clearing stale previews', async () => {
  const state = ai.createState();
  const file = new File(['本地操作。'], 'steps.txt', { type: 'text/plain' });
  const deps = { decodeFile: (data) => new TextDecoder().decode(data), api: {
    aiFetch: async (url) => ({ url, mime: 'text/plain', text: '网页操作。' }),
  } };
  state.setText('补充文字。');
  state.setURL('https://recipes.example/original');
  state.setFile(file);
  assert.deepEqual(state.current.input, { url: '', file, text: '补充文字。' });
  await state.prepare(deps);
  assert.equal(state.current.prepared.text, '补充文字。\n\n本地操作。');
  state.setURL('https://recipes.example/replacement');
  assert.deepEqual(state.current.input, { url: 'https://recipes.example/replacement', file: undefined, text: '补充文字。' });
  assert.equal(state.current.prepared, undefined);
  await state.prepare(deps);
  assert.equal(state.current.prepared.text, '补充文字。\n\n网页操作。');
  state.setFile(file);
  state.setFile(undefined);
  assert.deepEqual(state.current.input, { url: '', file: undefined, text: '补充文字。' });
  await state.prepare(deps);
  assert.equal(state.current.prepared.text, '补充文字。');
});

test('keeps the same preview and draft through view replacement until confirmed save', async () => {
  const state = ai.createState();
  const file = new File(['sample'], 'photo.png', { type: 'image/png' });
  const image = 'data:image/jpeg;base64,/9j/synthetic';
  const requests = [];
  state.setFile(file);
  state.setText('番茄去蒂。');
  await state.prepare({ media: { photo: async (value) => { assert.equal(value, file); return image; } } });
  const firstView = state.current;
  await state.extract({ aiExtract: async (request) => {
    requests.push(request);
    return JSON.stringify({ title: '拌番茄', servings: null, minutes: null, ingredients: [], steps: ['番茄去蒂。'] });
  } }, ai.defaultModel, firstView.prepared);
  assert.deepEqual(requests, [{ model: ai.defaultModel, text: firstView.prepared.text, images: [image] }]);
  assert.equal(requests[0].images, firstView.prepared.images);

  let view;
  state.subscribe(() => { view = state.current; });
  assert.equal(view.result.title, '拌番茄');
  assert.equal(view.prepared, firstView.prepared);
  assert.equal(view.input.file, file);
  assert.equal(view.input.text, '番茄去蒂。');
  assert.equal(ai.createState().current.result, undefined);
  state.consume(firstView.prepared, {});
  assert.equal(view.result.title, '拌番茄');
  state.consume(firstView.prepared, view.result);
  assert.equal(view.result, undefined);
  assert.equal(view.prepared, undefined);
  assert.equal(view.input.file, file);
});

test('source edits defeat stale preparation, stale submit buttons, and late recognition', async () => {
  const state = ai.createState();
  let oldFetch;
  let oldRecognition;
  const calls = [];
  const deps = { api: { aiFetch: (url) => new Promise((resolve) => { oldFetch = () => resolve({ url, mime: 'text/plain', text: '旧网页' }); }) } };
  const aiApi = { aiExtract: (request) => {
    calls.push(request.text);
    const recipe = (title) => JSON.stringify({ title, servings: null, minutes: null, ingredients: [], steps: ['拌匀。'] });
    if (request.text === '先前来源') return new Promise((resolve) => { oldRecognition = () => resolve(recipe('旧草稿')); });
    return Promise.resolve(recipe('新草稿'));
  } };
  state.setURL('https://recipes.example/slow');
  const stalePreparation = state.prepare(deps);
  assert.equal(state.current.busy, true);
  assert.equal(state.prepare(deps), undefined);
  state.setURL('');
  state.setText('先前来源');
  await state.prepare(deps);
  const oldPreview = state.current.prepared;
  oldFetch();
  await stalePreparation;
  assert.equal(state.current.prepared, oldPreview);
  const staleResult = state.extract(aiApi, ai.defaultModel, oldPreview);
  assert.equal(state.extract(aiApi, ai.defaultModel, oldPreview), undefined);
  state.setText('当前来源');
  await state.prepare(deps);
  const latestPreview = state.current.prepared;
  assert.equal(state.extract(aiApi, ai.defaultModel, oldPreview), undefined);
  await state.extract(aiApi, ai.defaultModel, latestPreview);
  oldRecognition();
  await staleResult;
  assert.deepEqual(calls, ['先前来源', '当前来源']);
  assert.equal(state.current.prepared, latestPreview);
  assert.equal(state.current.result.title, '新草稿');
  assert.equal(state.current.busy, false);
});
