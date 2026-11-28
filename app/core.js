(function (root) {
  'use strict';

  const slots = Object.freeze({ breakfast: '早餐', lunch: '午餐', dinner: '晚餐' });
  const firstDate = '0001-01-01';
  const lastDate = '9999-12-31';
  const units = new Map();
  const ai = () => typeof module !== 'undefined' && module.exports ? require('./ai.js') : root.GaoAI;
  function registerUnit(group, factor, label, aliases) {
    for (const key of aliases) units.set(key, { group, factor: BigInt(factor), label });
  }
  registerUnit('mass', 1, 'g', ['g', '克']);
  registerUnit('mass', 1000, 'kg', ['kg', '千克', '公斤']);
  registerUnit('volume', 1, 'mL', ['ml', '毫升']);
  registerUnit('volume', 1000, 'L', ['l', '升']);
  registerUnit('volume', 15, '大勺', ['大勺', '汤匙', 'tbsp']);
  registerUnit('volume', 5, '小勺', ['小勺', '茶匙', 'tsp']);

  function fail(message) { throw new Error(message); }
  function gcd(a, b) {
    if (a < 0n) a = -a;
    if (b < 0n) b = -b;
    while (b !== 0n) [a, b] = [b, a % b];
    return a;
  }
  function rational(n, d = 1n) {
    if (d === 0n) fail('用量的分母不能为零。');
    if (d < 0n) return rational(-n, -d);
    const divisor = gcd(n, d);
    return { n: n / divisor, d: d / divisor };
  }
  function add(a, b) { return rational(a.n * b.d + b.n * a.d, a.d * b.d); }
  function subtract(a, b) { return rational(a.n * b.d - b.n * a.d, a.d * b.d); }
  function compare(a, b) {
    const delta = a.n * b.d - b.n * a.d;
    return delta === 0n ? 0 : delta > 0n ? 1 : -1;
  }
  function scale(a, multiplier, denominator = 1n) {
    return rational(a.n * BigInt(multiplier), a.d * BigInt(denominator));
  }
  function quantity(value) {
    if (typeof value !== 'string') fail('请输入用量。');
    const input = value.replace(/([0-9０-９])(?=[¼½¾⅐-⅞])/g, '$1 ')
      .normalize('NFKC').trim().replace(/⁄/g, '/');
    const fraction = /^(?:(\d{1,6})\s+)?(\d{1,6})\s*\/\s*(\d{1,6})$/.exec(input);
    const decimal = /^(\d{1,6})?(?:\.(\d{1,6}))?$/.exec(input);
    if (fraction) {
      const denominator = BigInt(fraction[3]);
      const numerator = BigInt(fraction[2]) + BigInt(fraction[1] || '0') * denominator;
      if (numerator > 0n && denominator > 0n) return rational(numerator, denominator);
    }
    if (decimal && (decimal[1] || decimal[2])) {
      const denominator = 10n ** BigInt((decimal[2] || '').length);
      const numerator = BigInt(decimal[1] || '0') * denominator + BigInt(decimal[2] || '0');
      if (numerator > 0n) return rational(numerator, denominator);
    }
    fail('用量须大于 0，可用整数、小数或分数，例如 0.5、1/2 或 1 1/2。');
  }

  function formatQuantity(value) {
    if (value.n < 0n) return `−${formatQuantity({ n: -value.n, d: value.d })}`;
    if (value.d === 1n) return String(value.n);
    for (let digits = 1; digits <= 3; digits++) {
      const base = 10n ** BigInt(digits);
      if (base % value.d === 0n) {
        const fixed = String(value.n * base / value.d).padStart(digits + 1, '0');
        return `${fixed.slice(0, -digits)}.${fixed.slice(-digits)}`;
      }
    }
    const whole = value.n / value.d;
    const remainder = value.n % value.d;
    return `${whole ? `${whole} ` : ''}${remainder}/${value.d}`;
  }

  function string(value, caption, max) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
      fail(`${caption}须填写，且最多 ${max} 个字。`);
    }
    return value.trim();
  }
  function servings(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) {
      fail('人数须为 1 到 100 的整数。');
    }
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count < 1 || count > 100) fail('人数须为 1 到 100 的整数。');
    return count;
  }
  function identifier(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) fail('资料标识无效。');
    return value;
  }
  function bool(value) {
    if (typeof value !== 'boolean') fail('资料状态无效。');
    return value;
  }
  function normalizeText(value) { return value.normalize('NFKC').trim().replace(/\s+/g, ' '); }
  function normalizeKey(value) { return normalizeText(value).toLowerCase(); }
  function unitInfo(value) {
    const key = normalizeText(value);
    return units.get(key.toLowerCase()) || { group: `unit:${key}`, factor: 1n, label: value };
  }

  function recipe(input) {
    if (!input || !Array.isArray(input.ingredients) || !input.ingredients.length || input.ingredients.length > 100) {
      fail('请添加 1 到 100 种食材。');
    }
    if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 100) {
      fail('请填写 1 到 100 个步骤。');
    }
    function names(value, caption) {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.length > 20) fail(caption + '最多可填写 20 项。');
      const seen = new Set();
      return value.map((item) => string(item, caption, 40)).filter((item) => {
        const key = normalizeKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    const difficulty = input.difficulty ?? '';
    if (!['', 'easy', 'medium', 'advanced'].includes(difficulty)) fail('请选择有效的难度。');
    const minutes = input.minutes === '' || input.minutes == null ? null : Number(input.minutes);
    if (minutes !== null && (
      (typeof input.minutes !== 'number' && (typeof input.minutes !== 'string' || !/^\d+$/.test(input.minutes))) ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 1440)) {
      fail('耗时须为 1 到 1440 的整数分钟。');
    }
    const media = typeof module !== 'undefined' && module.exports ? require('./media.js') : root.GaoMedia;
    const cover = media.validatePhoto(input.cover);
    const provenance = input.source === undefined ? undefined : ai().source(input.source);
    return {
      id: identifier(input.id),
      title: string(input.title, '食谱名称', 100),
      servings: servings(input.servings),
      favorite: bool(input.favorite),
      tags: names(input.tags, '标签'),
      tools: names(input.tools, '器具'),
      difficulty,
      ...(provenance ? { source: provenance } : {}),
      minutes,
      cover,
      ingredients: input.ingredients.map((ingredient) => {
        const amount = string(ingredient.amount, '用量', 24);
        quantity(amount);
        return { name: string(ingredient.name, '食材名称', 100), amount, unit: string(ingredient.unit, '单位', 24) };
      }),
      steps: input.steps.map((step) => string(step, '步骤', 2000)),
    };
  }

  function dateObject(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < firstDate || value > lastDate) {
      fail('日期无效。');
    }
    const parsed = new Date(`${value}T12:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail('日期无效。');
    return parsed;
  }
  function addDays(value, days) {
    const date = dateObject(value);
    date.setUTCDate(date.getUTCDate() + days);
    const result = date.toISOString().slice(0, 10);
    if (result < firstDate || result > lastDate) fail('日期超出范围。');
    return result;
  }
  function weekStart(value) { return addDays(value, -((dateObject(value).getUTCDay() + 6) % 7)); }
  const lastWeek = weekStart(lastDate);
  function weekDays(monday) {
    const length = monday === lastWeek ? (dateObject(lastDate).getUTCDay() || 7) : 7;
    return Array.from({ length }, (_, offset) => addDays(monday, offset));
  }
  function dateOf(date = new Date()) {
    return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function meal(input, recipes) {
    dateObject(input.date);
    if (!Object.hasOwn(slots, input.slot) || !recipes.has(input.recipeId)) fail('菜单的餐次或食谱无效。');
    return {
      id: identifier(input.id), date: input.date, slot: input.slot, recipeId: input.recipeId,
      servings: servings(input.servings), included: bool(input.included),
    };
  }

  function decodeChecked(value) {
    const fields = typeof value === 'string' && /^(\d+)\/(\d+)$/.exec(value);
    if (!fields) fail('采购数量无效。');
    const n = BigInt(fields[1]);
    const d = BigInt(fields[2]);
    if (n <= 0n || d <= 0n) fail('采购数量无效。');
    return rational(n, d);
  }
  function parseLibrary(json) {
    let data;
    try { data = JSON.parse(json); } catch { fail('资料库内容无法读取。'); }
    if (!data || ![1, 2].includes(data.schema)) fail('资料库版本不受支持。');
    if (!Array.isArray(data.recipes) || !Array.isArray(data.meals) || !Array.isArray(data.purchases)) {
      fail('资料库结构不完整。');
    }
    const recipes = data.recipes.map(recipe);
    const recipeIds = new Set(recipes.map((entry) => entry.id));
    const meals = data.meals.map((entry) => meal(entry, recipeIds));
    const mealIds = new Set(meals.map((entry) => entry.id));
    if (recipes.length !== recipeIds.size || meals.length !== mealIds.size) fail('资料库中有重复标识。');
    const purchaseIds = new Set();
    const purchases = data.purchases.map((entry) => {
      if (weekStart(entry.week) !== entry.week) fail('采购周无效。');
      const key = string(entry.key, '食材分组', 640);
      const identity = JSON.stringify([entry.week, key]);
      if (purchaseIds.has(identity)) fail('资料库中有重复采购条目。');
      purchaseIds.add(identity);
      const { n, d } = decodeChecked(entry.amount);
      return { week: entry.week, key, amount: `${n}/${d}` };
    });
    const base = { ...emptyLibrary(), recipes, meals, purchases };
    if (data.schema === 1) return base;
    if (data.aiModel !== undefined) base.aiModel = ai().modelId(data.aiModel);
    const fields = ['stock', 'stockTransactions', 'manualItems', 'shoppingAdjustments', 'cookLogs', 'timers'];
    for (const field of fields) {
      if (!Array.isArray(data[field])) fail('新版资料库缺少必要记录。');
      base[field] = data[field];
    }
    if (!data.shoppingOptions || typeof data.shoppingOptions !== 'object' || Array.isArray(data.shoppingOptions) ||
        (data.cooking !== null && (!data.cooking || typeof data.cooking !== 'object' || Array.isArray(data.cooking)))) {
      fail('新版资料库缺少采购选项或烹饪状态。');
    }
    base.shoppingOptions = data.shoppingOptions;
    base.cooking = data.cooking;
    const cjs = typeof module !== 'undefined' && module.exports;
    const pantry = cjs ? require('./pantry.js') : root.GaoPantry;
    const cooking = cjs ? require('./cooking.js') : root.GaoCooking;
    const normalized = { ...base, ...pantry.validate(base, core) };
    return cooking.validate(normalized, core) ?? normalized;
  }
  function emptyLibrary() {
    return {
      schema: 2, recipes: [], meals: [], purchases: [], stock: [], stockTransactions: [], manualItems: [],
      shoppingAdjustments: [], shoppingOptions: { shortagesOnly: false }, cookLogs: [], cooking: null, timers: [],
      aiModel: ai().defaultModel,
    };
  }

  function findRecipes(recipes, query, favorites) {
    const tokens = normalizeKey(query).split(' ').filter(Boolean);
    return recipes.filter((entry) => {
      if (favorites && !entry.favorite) return false;
      const text = normalizeKey([entry.title, ...(entry.tags || []), ...(entry.tools || []),
        ...entry.ingredients.map((item) => item.name), ...entry.steps].join(' '));
      return tokens.every((token) => text.includes(token));
    });
  }
  function scaledIngredients(entry, count) {
    return entry.ingredients.map((item) => ({
      ...item,
      amount: formatQuantity(scale(quantity(item.amount), servings(count), entry.servings)),
    }));
  }
  function buildShopping(data, week) {
    const recipes = new Map(data.recipes.map((entry) => [entry.id, entry]));
    const checked = new Map(data.purchases.filter((entry) => entry.week === week).map((entry) => [entry.key, entry]));
    const grouped = new Map();
    for (const plan of data.meals) {
      if (!plan.included || weekStart(plan.date) !== week) continue;
      const entry = recipes.get(plan.recipeId);
      for (const item of entry.ingredients) {
        const unit = unitInfo(item.unit);
        const key = JSON.stringify([normalizeKey(item.name), unit.group]);
        const amount = scale(quantity(item.amount), unit.factor * BigInt(plan.servings), entry.servings);
        const current = grouped.get(key);
        if (current) {
          current.total = add(current.total, amount);
          current.units.add(unit.label);
          current.sources.add(entry.title);
        } else {
          grouped.set(key, { key, name: item.name, unit, total: amount, units: new Set([unit.label]), sources: new Set([entry.title]) });
        }
      }
    }
    return Array.from(grouped.values(), (entry) => {
      const { n, d } = entry.total;
      const saved = checked.get(entry.key);
      const alreadyPurchased = saved && decodeChecked(saved.amount);
      const isChecked = Boolean(alreadyPurchased && n * alreadyPurchased.d <= alreadyPurchased.n * d);
      const useBase = entry.units.size > 1 && ['mass', 'volume'].includes(entry.unit.group);
      const displayUnit = useBase ? (entry.unit.group === 'mass' ? 'g' : 'mL') : entry.unit.label;
      return {
        key: entry.key, name: entry.name, unit: displayUnit,
        amount: formatQuantity(scale(entry.total, 1n, useBase ? 1n : entry.unit.factor)),
        canonicalAmount: `${n}/${d}`, checked: isChecked, sources: [...entry.sources],
      };
    }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.unit.localeCompare(b.unit));
  }
  function setPurchased(data, week, key, checked) {
    const item = buildShopping(data, week).find((entry) => entry.key === key);
    if (!item) fail('这项食材已不在采购单中。');
    const purchases = data.purchases.filter((entry) => entry.week !== week || entry.key !== key);
    if (checked) purchases.push({ week, key, amount: item.canonicalAmount });
    return { ...data, purchases };
  }

  const core = { slots, firstDate, lastDate, lastWeek, recipe, meal, scaledIngredients, addDays, weekStart, weekDays, dateOf,
    parseLibrary, emptyLibrary, findRecipes, buildShopping, setPurchased,
    exact: Object.freeze({ quantity, formatQuantity, rational, add, scale, subtract, compare, unitInfo, normalizeKey, decodeChecked }) };
  if (typeof module !== 'undefined' && module.exports) module.exports = core;
  else root.GaoCore = Object.freeze(core);
})(globalThis);
