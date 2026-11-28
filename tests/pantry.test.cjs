const assert = require('node:assert/strict');
const test = require('node:test');
const core = require('../app/core.js');
const pantry = require('../app/pantry.js');

const week = '2026-11-23';
const today = week;
const tomatoKg = { name: '番茄', amount: '0.4', unit: 'kg' };
const ingredients = (...items) => items;

function recipe(id, items, options = {}) {
  return core.recipe({ id, title: id, servings: 2, favorite: false, steps: ['一起处理。'], ingredients: items, ...options });
}

function lot(id, inputs = {}) {
  return pantry.makeLot({ id, name: '番茄', unit: 'g', location: 'fridge', expiresOn: '', amount: '100', minimum: '0',
    category: 'produce', ...inputs }, core);
}

function plan(id, recipeId, day) {
  return { id, recipeId, date: core.addDays(week, day), slot: 'dinner', servings: 2, included: true };
}

test('cooking allocates compatible unexpired batches in FEFO order and applies once', () => {
  const tomatoes = recipe('tomatoes', ingredients({ ...tomatoKg, amount: '1' }));
  const late = lot('late', { amount: '900', expiresOn: '2026-12-03' });
  const early = lot('early', { unit: 'kg', amount: '0.4', expiresOn: '2026-11-24' });
  const expired = lot('expired', { amount: '999', expiresOn: '2026-11-22' });
  const incompatible = lot('incompatible', { amount: '4', unit: '个' });
  const data = { ...core.emptyLibrary(), stock: [late, incompatible, expired, early] };
  const preview = pantry.previewCooking(data, tomatoes, 2, today, core);
  assert.deepEqual(preview.changes.map((change) => [change.lotId, change.after.amount]), [['early', '0/1'], ['late', '300/1']]);
  assert.deepEqual(preview.requirements.map(({ amount, available, missing, unit }) => [amount, available, missing, unit]), [['1', '1', '0', 'kg']]);
  const cooked = pantry.applyCooking(data, 'cooked', preview, core);
  assert.strictEqual(pantry.applyCooking(cooked, 'cooked', preview, core), cooked);
  assert.throws(() => pantry.applyCooking({ ...data, stock: [...data.stock, lot('new-early', { expiresOn: today })] }, 'fresh', preview, core), /重新预览/);
  assert.deepEqual(pantry.undoStock(cooked, 'cooked').stock, data.stock);
});

test('undo protects later edits to the same batch and preserves unrelated changes', () => {
  const tomato = recipe('tomato', ingredients(tomatoKg));
  const data = { ...core.emptyLibrary(), stock: [lot('bushel', { amount: '1000' }), lot('rice', { name: '米' })] };
  const one = pantry.applyCooking(data, 'one', pantry.previewCooking(data, tomato, 2, today, core), core);
  const two = pantry.applyCooking(one, 'two', pantry.previewCooking(one, tomato, 2, today, core), core);
  assert.throws(() => pantry.undoStock(two, 'one'), /后续变化/);
  const edited = { ...one, stock: [{ ...one.stock[0], location: 'freezer' }, one.stock[1]] };
  assert.throws(() => pantry.undoStock(edited, 'one'), /后续变化/);
  const undoTwo = pantry.undoStock(two, 'two');
  const unrelated = { ...undoTwo, stock: [undoTwo.stock[0], { ...undoTwo.stock[1], amount: '111/1' }] };
  const restored = pantry.undoStock(unrelated, 'one');
  assert.deepEqual(restored.stock.map((item) => item.amount), ['1000/1', '111/1']);
  assert.strictEqual(pantry.undoStock(restored, 'one'), restored);
});

test('weekly shortages share inventory between meals and respect their dates', () => {
  const tomato = recipe('tomato', ingredients(tomatoKg, { name: '番茄', amount: '1', unit: '个' }));
  const data = { ...core.emptyLibrary(), recipes: [tomato], meals: [plan('later', 'tomato', 4), plan('now', 'tomato', 0)],
    stock: [lot('early', { amount: '300', expiresOn: today }), lot('later', { amount: '100' }), lot('spoiled', { amount: '10000', expiresOn: '2026-11-22' })],
    manualItems: [{ id: 'manual', week, name: '番茄', unit: 'g', amount: '200/1', category: 'produce' }] };
  const full = pantry.buildShopping(data, week, today, core);
  assert.deepEqual(Object.fromEntries(full.map(({ amount, unit }) => [unit, amount])), { g: '1000', 个: '2' });
  const partial = pantry.buildShopping({ ...data, shoppingOptions: { shortagesOnly: true } }, week, today, core);
  assert.deepEqual(Object.fromEntries(partial.map(({ amount, unit }) => [unit, amount])), { g: '600', 个: '2' });
  assert.equal(pantry.buildShopping(data, core.addDays(week, 7), today, core).length, 0);
});

test('purchase receipts require explicit checked quantity, restore precisely and do not double-credit', () => {
  const initial = { ...core.emptyLibrary(), manualItems: [
    { id: 'manual', week, name: '番茄', unit: 'g', amount: '800/1', category: 'produce' },
  ] };
  const key = pantry.buildShopping(initial, week, today, core)[0].key;
  const request = { id: 'new-lot', key, canonicalAmount: '800/1', location: 'fridge', expiresOn: '2026-11-27' };
  assert.throws(() => pantry.receivePurchase(initial, 'receipt', week, today, [request], core), /重新确认/);
  const checked = pantry.setPurchased(initial, week, key, true, today, core);
  const received = pantry.receivePurchase(checked, 'receipt', week, today, [request], core);
  assert.strictEqual(pantry.receivePurchase(received, 'receipt', week, today, [request], core), received);
  assert.deepEqual(pantry.purchaseCandidates(received, week, today, core), []);
  const adjusted = { ...received, shoppingAdjustments: [{ week, key, amount: '1100/1', category: 'other' }] };
  assert.equal(pantry.buildShopping(adjusted, week, today, core)[0].checked, false);
  const checkedNew = pantry.setPurchased(adjusted, week, key, true, today, core);
  assert.equal(pantry.purchaseCandidates(checkedNew, week, today, core)[0].canonicalAmount, '300/1');
  const later = pantry.receivePurchase(checkedNew, 'receipt-two', week, today, [{ ...request, id: 'top-up', canonicalAmount: '300/1' }], core);
  const undo = pantry.undoStock(later, 'receipt');
  assert.deepEqual(undo.stock.map(({ id }) => id), ['top-up']);
  assert.equal(pantry.buildShopping(undo, week, today, core)[0].checked, true);
  assert.deepEqual(pantry.validate(undo, core).stockTransactions, undo.stockTransactions);
});

test('stock receipts do not cover newly added manual quantities in shortage mode', () => {
  const tomato = recipe('tomato', ingredients(tomatoKg));
  const data = { ...core.emptyLibrary(), recipes: [tomato], meals: [plan('meal', 'tomato', 0)], shoppingOptions: { shortagesOnly: true } };
  const [item] = pantry.buildShopping(data, week, today, core);
  const checked = pantry.setPurchased(data, week, item.key, true, today, core);
  const request = { id: 'first', key: item.key, canonicalAmount: '400/1', location: 'fridge', expiresOn: '' };
  const received = pantry.receivePurchase(checked, 'first-receipt', week, today, [request], core);
  assert.deepEqual(pantry.buildShopping(received, week, today, core), []);
  const extra = { ...received, manualItems: [{ id: 'new', week, name: '番茄', unit: 'g', amount: '100/1', category: 'produce' }] };
  assert.equal(pantry.buildShopping(extra, week, today, core)[0].checked, false);
  const extraChecked = pantry.setPurchased(extra, week, item.key, true, today, core);
  assert.equal(pantry.purchaseCandidates(extraChecked, week, today, core)[0].canonicalAmount, '100/1');
  const stocked = pantry.receivePurchase(extraChecked, 'second-receipt', week, today, [{ ...request, id: 'second', canonicalAmount: '100/1' }], core);
  assert.deepEqual(stocked.stock.map(({ amount }) => amount), ['400/1', '100/1']);
});

test('recommendations filter time and tags and explain exact ingredient shortages', () => {
  const prepared = recipe('ready', ingredients(tomatoKg), { tags: ['家常'], minutes: 10 });
  const missing = recipe('missing', ingredients(tomatoKg, { name: '大米', amount: '150', unit: 'g' }), { tags: ['家常'], minutes: 14 });
  const slow = recipe('slow', ingredients(tomatoKg), { tags: ['家常'], minutes: 90 });
  const data = { ...core.emptyLibrary(), recipes: [missing, slow, prepared], stock: [lot('present', { amount: '400' })] };
  const result = pantry.recommend(data, { tag: '家常', maxMinutes: 15 }, today, core);
  assert.deepEqual(result.map(({ recipe, missingCount }) => [recipe.id, missingCount]), [['ready', 0], ['missing', 1]]);
  assert.deepEqual(result[1].requirements.find(({ name }) => name === '大米'), {
    name: '大米', unit: 'g', key: '["大米","mass"]', amount: '150', available: '0', missing: '150',
  });
  assert.deepEqual(pantry.recommend(data, { tag: '家常', maxMinutes: 15, availableOnly: true }, today, core).map(({ recipe }) => recipe.id), ['ready']);
  assert.throws(() => pantry.validate({ ...data, stock: [lot('a'), lot('a')] }, core), /重复/);
  assert.throws(() => pantry.validate({ ...data, shoppingOptions: { shortagesOnly: 'yes' } }, core), /显示选项/);
});
