const assert = require('node:assert/strict');
const test = require('node:test');
const core = require('../app/core.js');
const samples = require('../app/samples.js');

const week = '2026-11-23';
const sample = () => samples.addSamples(core.emptyLibrary(), week, core);
const rowOf = (data, name, unit, monday = week) =>
  core.buildShopping(data, monday).find((row) => row.name === name && row.unit === unit);
const roundTrip = (data) => core.parseLibrary(JSON.stringify(data));

test('creates, searches and scales a recipe with exact fractions', () => {
  const entry = core.recipe({
    id: 'dressing', title: '  香油拌笋  ', servings: '3', favorite: true,
    ingredients: [{ name: '笋', amount: '1½', unit: '根' }, { name: '香油', amount: '1/3', unit: '大勺' }],
    steps: ['水开后焯笋。', '拌入香油。'],
  });
  assert.equal(entry.title, '香油拌笋');
  assert.equal(core.findRecipes([entry], '焯笋　香油', true)[0], entry);
  assert.deepEqual(core.findRecipes([{ ...entry, favorite: false }], '笋', true), []);
  assert.deepEqual(core.scaledIngredients(entry, 6).map((row) => row.amount), ['3', '2/3']);
  assert.deepEqual(core.scaledIngredients(entry, 1).map((row) => row.amount), ['0.5', '1/9']);
  assert.throws(() => core.recipe({ ...entry, servings: 0 }), /人数/);
  assert.throws(() => core.recipe({ ...entry, servings: true }), /人数/);
  assert.throws(() => core.recipe({ ...entry, ingredients: [{ name: '笋', amount: '1/0', unit: '根' }] }), /用量/);
});

test('aggregates planned servings and preserves incompatible quantities as separate rows', () => {
  const data = sample();
  assert.equal(data.recipes.length, 4);
  assert.equal(data.meals.length, 4);
  assert.equal(rowOf(data, '番茄', 'g').amount, '800');
  assert.deepEqual(rowOf(data, '番茄', 'g').sources, ['番茄炒蛋', '番茄蛋花汤']);
  assert.equal(rowOf(data, '鸡蛋', '个').amount, '7');
  assert.equal(rowOf(data, '鸡蛋', 'g').amount, '100');
  assert.equal(rowOf(data, '植物油', 'mL').amount, '60');
  assert.equal(rowOf(data, '盐', '小勺').amount, '2.5');
  const customUnits = {
    ...data, recipes: data.recipes.map((entry) => entry.id === 'sample-tomato'
      ? { ...entry, ingredients: [...entry.ingredients, { name: '自定义', amount: '1', unit: 'Cup' }, { name: '自定义', amount: '2', unit: 'Ｃｕｐ' }, { name: '自定义', amount: '1', unit: 'CUP' }] }
      : entry),
  };
  assert.equal(rowOf(customUnits, '自定义', 'Cup').amount, '6');
  assert.equal(rowOf(customUnits, '自定义', 'CUP').amount, '2');
  const excluded = { ...data, meals: data.meals.map((plan) => ({ ...plan, included: plan.recipeId !== 'sample-soup' })) };
  assert.equal(rowOf(excluded, '番茄', 'g').amount, '600');
  assert.equal(rowOf(excluded, '水', 'L'), undefined);
  assert.equal(core.weekStart('2026-11-29'), week);
  assert.equal(core.weekStart('2026-11-30'), '2026-11-30');
  assert.equal(core.addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(core.weekStart('0001-01-01'), '0001-01-01');
  assert.equal(core.weekDays(core.weekStart('9999-12-31')).at(-1), '9999-12-31');
  assert.throws(() => core.addDays('9999-12-31', 1), /日期/);
});

test('saved purchase quantities survive restarts, reopen when needed, and stay independent across weeks', () => {
  const data = sample();
  const tomato = rowOf(data, '番茄', 'g');
  const countedEggs = rowOf(data, '鸡蛋', '个');
  const purchases = roundTrip(core.setPurchased(core.setPurchased(data, week, tomato.key, true), week, countedEggs.key, true));
  assert.equal(rowOf(purchases, '番茄', 'g').checked, true);
  assert.equal(rowOf(purchases, '鸡蛋', 'g').checked, false);
  const withServings = (count) => ({
    ...purchases, meals: purchases.meals.map((plan) => plan.recipeId === 'sample-tomato' ? { ...plan, servings: count } : plan),
  });
  assert.equal(rowOf(roundTrip(withServings(6)), '番茄', 'g').checked, false);
  assert.equal(rowOf(roundTrip(withServings(2)), '番茄', 'g').checked, true);
  const unchecked = roundTrip(core.setPurchased(purchases, week, tomato.key, false));
  assert.equal(rowOf(unchecked, '番茄', 'g').checked, false);
  assert.equal(rowOf(unchecked, '鸡蛋', '个').checked, true);
  const nextWeek = { ...purchases, meals: purchases.meals.map((plan) => ({ ...plan, date: core.addDays(plan.date, 7) })) };
  assert.equal(rowOf(roundTrip(nextWeek), '番茄', 'g', '2026-11-30').checked, false);
});

test('rejects missing, malformed, duplicate and future-schema data', () => {
  const data = sample();
  assert.deepEqual(roundTrip(data), data);
  assert.throws(() => core.parseLibrary('{'), /无法读取/);
  assert.throws(() => roundTrip({ ...data, schema: 3 }), /版本/);
  assert.throws(() => roundTrip({ ...data, meals: [], purchases: null }), /不完整/);
  assert.throws(() => roundTrip({ ...data, meals: [{ ...data.meals[0], recipeId: 'other' }] }), /无效/);
  assert.throws(() => roundTrip({ ...data, meals: [{ ...data.meals[0], date: '2026-02-31' }] }), /日期/);
  assert.throws(() => roundTrip({ ...data, recipes: [...data.recipes, data.recipes[0]] }), /重复/);
});

test('opens v1 data without dropping recipes, menu servings or purchases and writes v2', () => {
  const data = sample();
  const tomato = rowOf(data, '番茄', 'g');
  const { recipes, meals, purchases } = core.setPurchased(data, week, tomato.key, true);
  const originalRecipes = recipes.map(({ id, title, servings, favorite, ingredients, steps }) => ({
    id, title, servings, favorite, ingredients, steps,
  }));
  const original = { schema: 1, recipes: originalRecipes, meals, purchases };
  const upgraded = roundTrip(original);
  assert.equal(upgraded.schema, 2);
  assert.deepEqual(upgraded.recipes.map(({ id, title, servings, favorite, ingredients, steps }) => ({
    id, title, servings, favorite, ingredients, steps,
  })), originalRecipes);
  assert.deepEqual(upgraded.meals, meals);
  assert.deepEqual(upgraded.purchases, purchases);
  assert.equal(rowOf(upgraded, '番茄', 'g').checked, true);
  assert.equal(upgraded.cooking, null);
  assert.deepEqual(upgraded.stock, []);
  assert.deepEqual(roundTrip(upgraded), upgraded);
});
