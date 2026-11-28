const assert = require('node:assert/strict');
const test = require('node:test');
const cooking = require('../app/cooking.js');
const core = require('../app/core.js');
const pantry = require('../app/pantry.js');

const recipe = {
  id: 'tomato-eggs', title: '番茄炒蛋', servings: 2, favorite: false,
  ingredients: [
    { name: '番茄', amount: '300', unit: 'g' },
    { name: '鸡蛋', amount: '4', unit: '个' },
    { name: '盐', amount: '1', unit: '小勺' },
    { name: '小葱', amount: '2', unit: '根' },
    { name: '葱', amount: '1', unit: '根' },
  ],
  steps: ['放 2 个鸡蛋，番茄（150 克），加入小葱和盐。', '中火翻炒，盛盘。'],
};

function store() { return cooking.validate({ ...core.emptyLibrary(), recipes: [recipe] }, core); }
function begin() { return cooking.start(store(), { recipe, servings: 4, id: 'session-1', now: 1000 }, core); }

test('shows scaled explicit amounts and distinguishes totals without explicit portions', () => {
  assert.deepEqual(cooking.stepAmounts(recipe, 4, recipe.steps[0], core), [
    { name: '鸡蛋', amount: '4', unit: '个', explicit: true },
    { name: '番茄', amount: '300', unit: '克', explicit: true },
    { name: '小葱', amount: '4', unit: '根', explicit: false },
    { name: '盐', amount: '2', unit: '小勺', explicit: false },
  ]);
  assert.deepEqual(cooking.stepAmounts(recipe, 4, recipe.steps[1], core), []);
  assert.deepEqual(cooking.stepAmounts(recipe, 4, '鸡蛋 1/2 个、再加葱。', core), [
    { name: '鸡蛋', amount: '1', unit: '个', explicit: true },
    { name: '葱', amount: '2', unit: '根', explicit: false },
  ]);
  assert.deepEqual(cooking.stepAmounts(recipe, 4, '放两个鸡蛋和半小勺盐。', core), [
    { name: '鸡蛋', amount: '4', unit: '个', explicit: true },
    { name: '盐', amount: '1', unit: '小勺', explicit: true },
  ]);
});

test('preserves the active snapshot and step, and resumes a matching start', () => {
  let data = begin();
  data = cooking.move(data, data.cooking.id, 1);
  const reloaded = cooking.validate(JSON.parse(JSON.stringify({ ...data, recipes: [] })), core);
  assert.equal(reloaded.cooking.recipe.title, '番茄炒蛋');
  assert.equal(reloaded.cooking.step, 1);
  assert.equal(cooking.start(reloaded, { recipe, servings: 4, id: 'different' }, core), reloaded);
  assert.throws(() => cooking.start(reloaded, { recipe, servings: 2, id: 'different' }, core), /正在进行/);
  assert.throws(() => cooking.move(reloaded, 'wrong-id', 0), /结束或发生变化/);
});

test('multiple timers keep separate deadlines across a saved-state restart', () => {
  let data = begin();
  data = cooking.addTimer(data, { id: 'timer-a', label: '番茄出汁', seconds: 8, now: 1000 });
  data = cooking.move(data, data.cooking.id, 1);
  data = cooking.addTimer(data, { id: 'timer-b', label: '等待出锅', seconds: 5, now: 6000 });
  const reloaded = cooking.validate(JSON.parse(JSON.stringify(data)), core);
  assert.deepEqual(reloaded.timers.map((item) => [item.cookingId, item.step, item.deadline]),
    [['session-1', 0, 9000], ['session-1', 1, 11000]]);
  assert.deepEqual(reloaded.timers.map((item) => cooking.remainingSeconds(item, 9001)), [0, 2]);
  assert.deepEqual(reloaded.timers.map((item) => cooking.remainingSeconds(item, 12000)), [0, 0]);
  assert.throws(() => cooking.addTimer(data, { id: 'timer-a', label: '重复', seconds: 1, now: 6000 }), /重复/);
});

test('records details and atomically uses the confirmed stock transaction once', () => {
  const data = { ...begin(), inventory: 4 };
  let deductions = 0;
  let reversals = 0;
  const pantry = {
    previewCooking: (state, source, servings, date) => ({
      date, requirements: [{ name: source.title, available: String(Math.min(state.inventory, servings)) }],
      changes: [{ lotId: 'test', before: state.inventory, after: Math.max(0, state.inventory - servings) }],
    }),
    applyCooking(state, operationId, preview) {
      assert.equal(operationId, 'session-1');
      deductions++;
      return { ...state, inventory: preview.changes[0].after };
    },
    undoStock(state, operationId) {
      assert.equal(operationId, 'session-1');
      reversals++;
      return { ...state, inventory: state.inventory + 4 };
    },
  };
  const details = { cookingId: 'session-1', date: '2026-11-28', servings: 4, notes: '鸡蛋嫩一些。',
    rating: 5, photo: 'data:image/jpeg;base64,/9j/AAAA', nextAdjustment: '最后放盐。' };
  const preview = pantry.previewCooking(data, recipe, details.servings, details.date);
  assert.throws(() => cooking.finish({ ...data, inventory: 3 }, { ...details, preview }, pantry, core), /重新预览/);
  assert.throws(() => cooking.finish(data, { ...details, date: '2026-11-29', preview }, pantry, core), /重新预览/);
  assert.equal(deductions, 0);
  assert.equal(cooking.finish(data, details, pantry, core).inventory, 4);
  const completed = cooking.finish(data, { ...details, preview }, pantry, core);
  assert.equal(completed.cooking, null);
  assert.equal(completed.inventory, 0);
  assert.deepEqual(cooking.validate(completed, core).cookLogs, [{
    id: 'session-1', recipeId: recipe.id, title: recipe.title, date: details.date,
    servings: 4, notes: details.notes, rating: 5, photo: details.photo, nextAdjustment: details.nextAdjustment,
    stockOperationId: 'session-1', stockUndone: false,
  }]);
  assert.equal(cooking.finish(completed, { ...details, preview }, pantry, core), completed);
  const restored = cooking.undoDeduction(completed, 'session-1', pantry);
  assert.equal(restored.cookLogs[0].stockUndone, true);
  assert.equal(restored.inventory, 4);
  assert.equal(cooking.undoDeduction(restored, 'session-1', pantry), restored);
  assert.equal(deductions, 1);
  assert.equal(reversals, 1);
});

test('deducts compatible stock with the real pantry and preserves the reversible link on reload', () => {
  const lot = pantry.makeLot({ id: 'tomato-stock', name: '番茄', unit: 'kg', amount: '2', minimum: '0',
    location: 'fridge', expiresOn: '2026-12-01', category: 'produce' }, core);
  const data = { ...begin(), stock: [lot] };
  const date = '2026-11-28';
  const preview = pantry.previewCooking(data, data.cooking.recipe, 4, date, core);
  assert.equal(preview.requirements.find((item) => item.name === '番茄').available, '600');
  assert.equal(preview.requirements.find((item) => item.name === '鸡蛋').missing, '8');
  const completed = cooking.finish(data, { cookingId: 'session-1', date, servings: 4, preview }, pantry, core);
  const reloaded = core.parseLibrary(JSON.stringify(completed));
  assert.equal(reloaded.stock[0].amount, '1400/1');
  assert.equal(reloaded.stockTransactions[0].id, reloaded.cookLogs[0].stockOperationId);
  const restored = core.parseLibrary(JSON.stringify(cooking.undoDeduction(reloaded, 'session-1', pantry)));
  assert.equal(restored.stock[0].amount, lot.amount);
  assert.equal(restored.stockTransactions[0].undone, true);
  assert.equal(restored.cookLogs[0].stockUndone, true);
});

test('rejects unreadable cooking data instead of treating it as empty', () => {
  const data = begin();
  assert.throws(() => cooking.validate({ ...data, cookLogs: {} }, core), /历史格式无效/);
  assert.throws(() => cooking.validate({ ...data, cooking: { ...data.cooking, step: 100 } }, core), /步骤无效/);
  assert.throws(() => cooking.validate({ ...data, timers: [{}] }, core), /计时须/);
  assert.throws(() => cooking.finish(data, { cookingId: 'session-1', date: '2026-11-28', servings: 4, photo: 'https://example.com/meal' }, null, core),
    /照片格式无效/);
});
