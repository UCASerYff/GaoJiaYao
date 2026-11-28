(function (root) {
  'use strict';

  const locations = Object.freeze({ fridge: '冰箱', freezer: '冷冻', pantry: '常温' });
  const categories = Object.freeze({ produce: '蔬菜水果', protein: '肉禽水产', dairy: '蛋奶豆制品', staple: '米面主食',
    seasoning: '调味干货', frozen: '冷冻食品', other: '其他' });
  const zero = Object.freeze({ n: 0n, d: 1n });
  const getCore = (provided) => provided || root.GaoCore || require('./core.js');
  const records = (data, key) => data[key] === undefined ? [] : data[key];
  const encode = ({ n, d }) => `${n}/${d}`;
  const decode = (value, exact) => value === '0/1' ? zero : exact.decodeChecked(value);
  const positive = (value) => value.n > 0n;
  const remaining = (a, b, exact) => exact.compare(a, b) > 0 ? exact.subtract(a, b) : zero;
  const minimum = (a, b, exact) => exact.compare(a, b) <= 0 ? a : b;
  const date = (value, core) => core.addDays(value, 0);
  const choose = (value, choices, label) => {
    if (typeof value !== 'string' || !Object.hasOwn(choices, value)) throw new Error(`${label}无效。`);
    return value;
  };
  const string = (value, max, label) => {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new Error(`${label}无效。`);
    return value.trim();
  };
  const identifier = (value) => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(value)) throw new Error('库存资料标识无效。');
    return value;
  };
  const mapRows = (values, transform, identity) => {
    if (!Array.isArray(values)) throw new Error('库存或采购资料结构不完整。');
    const result = values.map(transform);
    if (new Set(result.map(identity)).size !== result.length) throw new Error('库存或采购资料包含重复标识。');
    return result;
  };
  const itemKey = (name, unit, exact) => JSON.stringify([exact.normalizeKey(name), exact.unitInfo(unit).group]);
  const weeklyKey = (value) => JSON.stringify([value.week, value.key]);
  const amountIn = (amount, unit, exact) => exact.formatQuantity(exact.scale(amount, 1n, exact.unitInfo(unit).factor));
  const stale = (lot, when) => lot.expiresOn !== '' && lot.expiresOn < when;

  function lowerUnit(unit, useBase, exact) {
    const { group, label } = exact.unitInfo(unit);
    if (useBase && group === 'mass') return 'g';
    if (useBase && group === 'volume') return 'mL';
    return label;
  }

  function amountInput(value, unit, exact) {
    if (typeof value === 'string' && /^(?:0+(?:\.0+)?|\.0+|0\s*\/\s*[1-9]\d*)$/.test(value.normalize('NFKC').trim())) return zero;
    return exact.scale(exact.quantity(value), exact.unitInfo(unit).factor);
  }

  function weekOf(value, core) {
    if (core.weekStart(value) !== value) throw new Error('采购周无效。');
    return value;
  }

  function readLot(entry, core) {
    return {
      id: identifier(entry.id), name: string(entry.name, 100, '食材名称'), unit: string(entry.unit, 24, '单位'),
      location: choose(entry.location, locations, '存放位置'), expiresOn: entry.expiresOn === '' ? '' : date(entry.expiresOn, core),
      amount: encode(decode(entry.amount, core.exact)), minimum: encode(decode(entry.minimum, core.exact)),
      category: choose(entry.category, categories, '食材类别'),
    };
  }

  function readTransaction(entry, core) {
    const kind = choose(entry.kind, { cooking: true, purchase: true }, '库存操作类型');
    if (typeof entry.undone !== 'boolean') throw new Error('库存操作状态无效。');
    const changes = mapRows(entry.changes, (change) => {
      const lotId = identifier(change.lotId);
      const before = change.before === null ? null : readLot(change.before, core);
      const after = change.after === null ? null : readLot(change.after, core);
      if ((!before && !after) || (before && before.id !== lotId) || (after && after.id !== lotId)) throw new Error('库存操作批次无效。');
      return { lotId, before, after };
    }, (change) => change.lotId);
    const entries = mapRows(entry.entries, (item) => ({ week: weekOf(item.week, core), key: string(item.key, 640, '食材分类'),
      amount: encode(core.exact.decodeChecked(item.amount)) }), weeklyKey);
    if ((kind === 'cooking' && entries.length) || (kind === 'purchase' && (!entries.length || entries.length !== changes.length))) {
      throw new Error('入库操作和流水数量不一致。');
    }
    if (kind === 'purchase' && changes.some(({ before, after }, index) => before || !after || after.amount !== entries[index].amount
      || itemKey(after.name, after.unit, core.exact) !== entries[index].key)) throw new Error('入库操作的食材批次不一致。');
    return { id: identifier(entry.id), kind, date: date(entry.date, core), changes, entries, undone: entry.undone };
  }

  function validate(data, providedCore) {
    const core = getCore(providedCore);
    const stock = mapRows(records(data, 'stock'), (lot) => readLot(lot, core), (lot) => lot.id);
    const stockTransactions = mapRows(records(data, 'stockTransactions'), (entry) => readTransaction(entry, core), (entry) => entry.id);
    const manualItems = mapRows(records(data, 'manualItems'), (item) => ({ id: identifier(item.id), week: weekOf(item.week, core),
      name: string(item.name, 100, '食材名称'), unit: string(item.unit, 24, '单位'), amount: encode(core.exact.decodeChecked(item.amount)),
      category: choose(item.category, categories, '采购类别') }), (item) => item.id);
    const shoppingAdjustments = mapRows(records(data, 'shoppingAdjustments'), (item) => ({ week: weekOf(item.week, core),
      key: string(item.key, 640, '食材分类'), amount: item.amount === null ? null : encode(decode(item.amount, core.exact)),
      category: item.category === '' ? '' : choose(item.category, categories, '采购类别') }), weeklyKey);
    const shoppingOptions = data.shoppingOptions === undefined ? { shortagesOnly: false } : data.shoppingOptions;
    if (!shoppingOptions || typeof shoppingOptions.shortagesOnly !== 'boolean') throw new Error('采购单显示选项无效。');
    return { stock, stockTransactions, manualItems, shoppingAdjustments, shoppingOptions: { shortagesOnly: shoppingOptions.shortagesOnly } };
  }

  function makeLot(fields, providedCore, prior) {
    const core = getCore(providedCore);
    const exact = core.exact;
    const unchangedAmount = (key) => prior && fields.unit === prior.unit && fields[key] === amountIn(decode(prior[key], exact), prior.unit, exact);
    return readLot({ ...fields, amount: unchangedAmount('amount') ? prior.amount : encode(amountInput(fields.amount, fields.unit, exact)),
      minimum: unchangedAmount('minimum') ? prior.minimum : encode(amountInput(fields.minimum || '0', fields.unit, exact)) }, core);
  }

  function demand(recipe, count, exact) {
    const result = new Map();
    for (const item of recipe.ingredients) {
      const key = itemKey(item.name, item.unit, exact);
      const total = exact.scale(exact.quantity(item.amount), exact.unitInfo(item.unit).factor * BigInt(count), recipe.servings);
      const current = result.get(key);
      if (current) {
        current.total = exact.add(current.total, total);
        current.labels.add(exact.unitInfo(item.unit).label);
      } else {
        result.set(key, { key, name: item.name, unit: item.unit, total, labels: new Set([exact.unitInfo(item.unit).label]) });
      }
    }
    return [...result.values()];
  }

  function stockByKey(stock, exact) {
    const byKey = new Map();
    for (const lot of stock) {
      const key = itemKey(lot.name, lot.unit, exact);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(lot);
    }
    for (const lots of byKey.values()) lots.sort((a, b) => (a.expiresOn || '9999-99-99').localeCompare(b.expiresOn || '9999-99-99'));
    return byKey;
  }

  function allocate(stock, requirement, when, exact) {
    let missing = requirement.total;
    const changes = [];
    for (const lot of stock.get(requirement.key) || []) {
      if (!positive(missing)) break;
      if (stale(lot, when)) continue;
      const balance = decode(lot.amount, exact);
      if (!positive(balance)) continue;
      const use = minimum(balance, missing, exact);
      missing = remaining(missing, use, exact);
      const after = { ...lot, amount: encode(remaining(balance, use, exact)) };
      changes.push({ lotId: lot.id, before: lot, after });
    }
    return { missing, changes };
  }

  function basisFor(stock, keys, when, exact) {
    const selected = new Set(keys);
    return JSON.stringify(stock.filter((lot) => selected.has(itemKey(lot.name, lot.unit, exact)) && !stale(lot, when)));
  }

  function previewCooking(data, recipe, count, when, providedCore) {
    const core = getCore(providedCore);
    const exact = core.exact;
    date(when, core);
    if (!/^(?:[1-9]\d?|100)$/.test(String(count))) throw new Error('人数须为 1 到 100 的整数。');
    const stock = records(data, 'stock');
    const grouped = stockByKey(stock, exact);
    const changes = [];
    const expiryUsed = [];
    const requirements = demand(recipe, count, exact).map((item) => {
      const result = allocate(grouped, item, when, exact);
      changes.push(...result.changes);
      expiryUsed.push(...result.changes.map(({ before }) => before.expiresOn).filter(Boolean));
      const unit = lowerUnit(item.unit, item.labels.size > 1, exact);
      return { key: item.key, name: item.name, unit, amount: amountIn(item.total, unit, exact),
        available: amountIn(remaining(item.total, result.missing, exact), unit, exact), missing: amountIn(result.missing, unit, exact) };
    });
    return { date: when, requirements, changes, basis: basisFor(stock, requirements.map(({ key }) => key), when, exact),
      earliestExpiry: expiryUsed.sort()[0] || '' };
  }

  function updateStock(stock, changes, forward) {
    const replacements = new Map(changes.map(({ lotId, before, after }) => [lotId, forward ? after : before]));
    const current = stock.map((lot) => replacements.has(lot.id) ? replacements.get(lot.id) : lot).filter(Boolean);
    const known = new Set(stock.map(({ id }) => id));
    return [...current, ...[...replacements].filter(([id, lot]) => lot && !known.has(id)).map(([, lot]) => lot)];
  }

  function commit(data, entry) {
    const history = records(data, 'stockTransactions');
    const stock = records(data, 'stock');
    const byId = new Map(stock.map((lot) => [lot.id, lot]));
    if (entry.changes.some(({ lotId, before }) => JSON.stringify(byId.get(lotId) || null) !== JSON.stringify(before))) {
      throw new Error('库存已变化，请重新确认这批食材。');
    }
    return { ...data, stock: updateStock(stock, entry.changes, true), stockTransactions: [...history, entry] };
  }

  function duplicateOperation(data, id, kind) {
    identifier(id);
    const same = records(data, 'stockTransactions').find((entry) => entry.id === id);
    if (same && same.kind !== kind) throw new Error('库存流水标识重复。');
    return Boolean(same);
  }

  function applyCooking(data, operationId, preview, providedCore) {
    const core = getCore(providedCore);
    if (duplicateOperation(data, operationId, 'cooking')) return data;
    date(preview.date, core);
    const basis = basisFor(records(data, 'stock'), preview.requirements.map(({ key }) => key), preview.date, core.exact);
    if (preview.basis !== basis) throw new Error('可用库存已变化，请重新预览扣减。');
    return commit(data, { id: operationId, kind: 'cooking', date: preview.date, changes: preview.changes, entries: [], undone: false });
  }

  function undoStock(data, operationId) {
    const history = records(data, 'stockTransactions');
    const index = history.findIndex((entry) => entry.id === operationId);
    if (index < 0) throw new Error('找不到这笔库存操作。');
    const request = history[index];
    if (request.undone) return data;
    const stock = records(data, 'stock');
    const byId = new Map(stock.map((lot) => [lot.id, lot]));
    const affected = new Set(request.changes.map(({ lotId }) => lotId));
    const laterChanges = history.slice(index + 1).some((entry) => !entry.undone && entry.changes.some(({ lotId }) => affected.has(lotId)));
    if (laterChanges || request.changes.some(({ lotId, after }) => JSON.stringify(byId.get(lotId) || null) !== JSON.stringify(after))) {
      throw new Error('相关批次已有后续变化，无法撤销。');
    }
    return { ...data, stock: updateStock(stock, request.changes, false), stockTransactions: history.map((entry, i) =>
      i === index ? { ...entry, undone: true } : entry) };
  }

  function planShortages(data, week, today, core) {
    const exact = core.exact;
    const kitchen = stockByKey(records(data, 'stock'), exact);
    const recipes = new Map(data.recipes.map((entry) => [entry.id, entry]));
    const meals = data.meals.filter((meal) => meal.included && core.weekStart(meal.date) === week).sort((a, b) => a.date.localeCompare(b.date));
    const missing = new Map();
    for (const meal of meals) {
      const chosen = recipes.get(meal.recipeId);
      if (!chosen) continue;
      for (const item of demand(chosen, meal.servings, exact)) {
        const next = allocate(kitchen, item, meal.date < today ? today : meal.date, exact);
        missing.set(item.key, exact.add(missing.get(item.key) || zero, next.missing));
        if (next.changes.length) kitchen.set(item.key, updateStock(kitchen.get(item.key), next.changes, true));
      }
    }
    return missing;
  }

  function pickCategory(name) {
    if (/冷冻|冰淇淋|雪糕|冻饺|速冻/.test(name)) return 'frozen';
    if (/盐|糖|油|酱|醋|香料|胡椒|料酒|调味|花椒|孜然/.test(name)) return 'seasoning';
    if (/鸡蛋|鸭蛋|牛奶|酸奶|奶酪|芝士|奶油|豆腐|豆浆/.test(name)) return 'dairy';
    if (/鸡|鸭|鱼|虾|肉|牛排|生蚝|三文鱼|贝类/.test(name)) return 'protein';
    if (/米|面|吐司|全麦|馒头|年糕|燕麦|意粉/.test(name)) return 'staple';
    if (/菜|番茄|瓜|萝卜|葱|蒜|姜|茄|菇|果|梨|蕉|柠檬|橙|葡萄|土豆|青椒|甜椒|芹|笋|生菜/.test(name)) return 'produce';
    return 'other';
  }

  function creditedPurchases(data, week, exact) {
    const credited = new Map();
    for (const transaction of records(data, 'stockTransactions')) {
      if (transaction.undone || transaction.kind !== 'purchase') continue;
      for (const entry of transaction.entries) {
        if (entry.week === week) credited.set(entry.key, exact.add(credited.get(entry.key) || zero, decode(entry.amount, exact)));
      }
    }
    return credited;
  }

  function shoppingRows(data, week, today, providedCore) {
    const core = getCore(providedCore);
    const exact = core.exact;
    const shortages = data.shoppingOptions?.shortagesOnly ? planShortages(data, week, today, core) : null;
    const grouped = new Map(core.buildShopping(data, week).map((entry) => [entry.key, { ...entry, manualIds: [], category: pickCategory(entry.name),
      total: shortages ? shortages.get(entry.key) || zero : decode(entry.canonicalAmount, exact), labels: new Set([exact.unitInfo(entry.unit).label]) }]));
    for (const manual of records(data, 'manualItems').filter((entry) => entry.week === week)) {
      const key = itemKey(manual.name, manual.unit, exact);
      if (!grouped.has(key)) grouped.set(key, { ...manual, key, total: zero, labels: new Set(), sources: [], manualIds: [] });
      const item = grouped.get(key);
      item.category = manual.category;
      item.total = exact.add(item.total, decode(manual.amount, exact));
      item.labels.add(exact.unitInfo(manual.unit).label);
      item.manualIds.push(manual.id);
    }
    const adjustments = new Map(records(data, 'shoppingAdjustments').filter((entry) => entry.week === week).map((item) => [item.key, item]));
    const checked = new Map(data.purchases.filter((entry) => entry.week === week).map((entry) => [entry.key, decode(entry.amount, exact)]));
    const credited = creditedPurchases(data, week, exact);
    return [...grouped.values()].map((entry) => {
      const adjustment = adjustments.get(entry.key);
      const total = adjustment?.amount != null ? decode(adjustment.amount, exact) : entry.total;
      const unit = lowerUnit(entry.unit, entry.labels.size > 1, exact);
      // Shortages already exclude usable stock. A confirmation for that view adds to earlier receipts.
      const checkTarget = shortages ? exact.add(total, credited.get(entry.key) || zero) : total;
      return { key: entry.key, name: entry.name, unit, amount: amountIn(total, unit, exact), canonicalAmount: encode(total), checkAmount: encode(checkTarget),
        category: adjustment?.category || entry.category, checked: positive(total) && exact.compare(checked.get(entry.key) || zero, checkTarget) >= 0,
        sources: entry.sources, manualIds: entry.manualIds, adjustment };
    }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.unit.localeCompare(b.unit));
  }

  function buildShopping(data, week, today, providedCore) {
    return shoppingRows(data, week, today, providedCore).filter((item) => item.canonicalAmount !== '0/1');
  }

  function setPurchased(data, week, key, checked, today, providedCore) {
    const item = buildShopping(data, week, today, providedCore).find((entry) => entry.key === key);
    if (!item || item.canonicalAmount === '0/1') throw new Error('这项食材已不在采购单中。');
    const purchases = data.purchases.filter((entry) => entry.week !== week || entry.key !== key);
    if (checked) purchases.push({ week, key, amount: item.checkAmount });
    return { ...data, purchases };
  }

  function purchaseCandidates(data, week, today, providedCore) {
    const core = getCore(providedCore);
    const exact = core.exact;
    const credited = creditedPurchases(data, week, exact);
    return buildShopping(data, week, today, core).filter((item) => item.checked).map((item) => {
      const pending = remaining(decode(item.checkAmount, exact), credited.get(item.key) || zero, exact);
      return { ...item, amount: amountIn(pending, item.unit, exact), canonicalAmount: encode(pending) };
    }).filter((item) => item.canonicalAmount !== '0/1');
  }

  function receivePurchase(data, operationId, week, today, selection, providedCore) {
    const core = getCore(providedCore);
    if (duplicateOperation(data, operationId, 'purchase')) return data;
    date(today, core);
    const candidates = new Map(purchaseCandidates(data, week, today, core).map((item) => [item.key, item]));
    if (!selection.length) throw new Error('请选择要入库的食材。');
    const selected = mapRows(selection, (record) => {
      const item = candidates.get(record.key);
      if (!item || item.canonicalAmount !== record.canonicalAmount) throw new Error('已购数量发生变化，请重新确认入库。');
      const after = readLot({ id: record.id, name: item.name, unit: item.unit, category: item.category,
        amount: item.canonicalAmount, minimum: '0/1', location: record.location, expiresOn: record.expiresOn }, core);
      return { item, after };
    }, ({ item }) => item.key);
    if (new Set(selected.map(({ after }) => after.id)).size !== selected.length) throw new Error('入库批次标识重复。');
    return commit(data, { id: operationId, kind: 'purchase', date: today, undone: false,
      entries: selected.map(({ item }) => ({ week, key: item.key, amount: item.canonicalAmount })),
      changes: selected.map(({ after }) => ({ lotId: after.id, before: null, after })) });
  }

  function minutesFor(recipe) {
    return recipe.minutes ?? 0;
  }

  function recommend(data, criteria, today, providedCore) {
    const core = getCore(providedCore);
    const tags = criteria.tag ? core.exact.normalizeKey(criteria.tag) : '';
    return data.recipes.filter((recipe) => (!tags || (recipe.tags || []).some((tag) => core.exact.normalizeKey(tag) === tags))
      && (!criteria.maxMinutes || (minutesFor(recipe) > 0 && minutesFor(recipe) <= criteria.maxMinutes))).map((recipe) => {
      const preview = previewCooking(data, recipe, recipe.servings, today, core);
      return { recipe, minutes: minutesFor(recipe), ...preview, missingCount: preview.requirements.filter((item) => item.missing !== '0').length,
        covered: preview.requirements.filter((item) => item.available !== '0').length };
    }).filter((suggestion) => !criteria.availableOnly || suggestion.missingCount === 0)
      .sort((a, b) => a.missingCount - b.missingCount || b.covered - a.covered
        || (a.earliestExpiry || '9999-99-99').localeCompare(b.earliestExpiry || '9999-99-99')
        || (a.minutes || Infinity) - (b.minutes || Infinity) || a.recipe.title.localeCompare(b.recipe.title, 'zh-CN'));
  }

  function select(ctx, choices, value) {
    const select = ctx.element('select');
    for (const [key, label] of Object.entries(choices)) {
      const option = ctx.element('option', '', label);
      option.value = key;
      select.append(option);
    }
    select.value = value;
    return select;
  }

  function checkbox(ctx, label, checked, className = '') {
    const control = ctx.input('', { type: 'checkbox', checked });
    const wrap = ctx.element('label', `include-meal ${className}`.trim());
    wrap.append(control, ctx.element('span', '', label));
    return { control, wrap };
  }

  function submit(ctx, panel, change, message) {
    panel.form.addEventListener('submit', async (event) => {
      event.preventDefault();
      panel.showError();
      try {
        const next = change(ctx.data);
        panel.save.disabled = true;
        if (await ctx.persist(next, message, panel.showError)) {
          panel.form.closest('dialog').close();
          ctx.render();
        }
      } catch (error) { panel.showError(error.message); }
      finally { panel.save.disabled = false; }
    });
  }

  function showPanel(panel, focus) {
    panel.form.closest('dialog').showModal();
    (focus || panel.save).focus();
  }

  function stockDialog(ctx, lot) {
    const { core, element, input, field, button } = ctx;
    const exact = core.exact;
    const panel = ctx.editDialog(lot ? '编辑库存批次' : '添加库存');
    const lotId = lot?.id || ctx.id();
    const name = input(lot?.name || '', { required: true, maxLength: 100 });
    const unit = input(lot?.unit || '', { required: true, maxLength: 24, placeholder: '如 g、kg、个' });
    const amount = input(lot ? amountIn(decode(lot.amount, exact), lot.unit, exact) : '', { required: true, maxLength: 160 });
    const lower = input(lot ? amountIn(decode(lot.minimum, exact), lot.unit, exact) : '', { maxLength: 160, placeholder: '选填，0 表示不提醒' });
    const where = select(ctx, locations, lot?.location || 'fridge');
    const category = select(ctx, { '': '按食材名称分类', ...categories }, lot?.category || '');
    const expiry = input(lot?.expiresOn || '', { type: 'date', min: core.firstDate, max: core.lastDate });
    const amountFields = element('div', 'pantry-quantity-fields');
    amountFields.append(field('剩余数量', amount), field('单位', unit), field('低库存阈值', lower));
    const storage = element('div', 'pantry-form-columns');
    storage.append(field('存放位置', where), field('保质期', expiry), field('类别', category));
    panel.body.append(field('食材名称', name), amountFields, storage);
    const checkPrior = (data) => {
      if (JSON.stringify(data.stock.find(({ id }) => id === lotId)) !== JSON.stringify(lot)) throw new Error('库存批次刚刚更新，请重新打开。');
    };
    submit(ctx, panel, (data) => {
      checkPrior(data);
      const next = makeLot({ id: lotId, name: name.value, unit: unit.value.trim(), amount: amount.value, minimum: lower.value,
        category: category.value || pickCategory(name.value), location: where.value, expiresOn: expiry.value }, core, lot);
      const stock = lot ? data.stock.map((earlier) => earlier.id === lotId ? next : earlier) : [...data.stock, next];
      return { ...data, stock };
    }, '库存已保存。');
    if (lot) panel.actions.prepend(button('删除批次', 'danger', async () => {
      try {
        checkPrior(ctx.data);
        if (await ctx.persist({ ...ctx.data, stock: ctx.data.stock.filter(({ id }) => id !== lotId) }, '库存批次已删除。', panel.showError)) {
          panel.form.closest('dialog').close();
          ctx.render();
        }
      } catch (error) { panel.showError(error.message); }
    }));
    showPanel(panel, name);
  }

  function expiryState(lot, today, core) {
    if (!lot.expiresOn) return '';
    if (lot.expiresOn < today) return '已过期';
    if (lot.expiresOn === today) return '今天到期';
    const daysUntilLimit = Math.floor((Date.parse(core.lastDate) - Date.parse(today)) / 86400000);
    const threshold = core.addDays(today, Math.min(3, daysUntilLimit));
    return lot.expiresOn <= threshold ? '临期' : '';
  }

  function renderInventory(ctx) {
    const { core, element, button, workspace, empty, actions } = ctx;
    const stock = records(ctx.data, 'stock');
    const exact = core.exact;
    const today = core.dateOf();
    actions.append(button('添加库存', 'primary', () => stockDialog(ctx)));
    if (!stock.length) {
      workspace.replaceChildren(empty('库存是空的', '记录冰箱、冷冻和常温食材。', button('添加库存', 'secondary', () => stockDialog(ctx))));
      return;
    }
    const totals = new Map();
    const thresholds = new Map();
    for (const lot of stock) {
      const key = itemKey(lot.name, lot.unit, exact);
      if (!stale(lot, today)) totals.set(key, exact.add(totals.get(key) || zero, decode(lot.amount, exact)));
      const threshold = decode(lot.minimum, exact);
      if (exact.compare(threshold, thresholds.get(key) || zero) > 0) thresholds.set(key, threshold);
    }
    const view = element('div', 'pantry-grid');
    for (const [location, title] of Object.entries(locations)) {
      const inner = element('section', 'pantry-section');
      inner.append(element('h2', '', title));
      const list = element('ul', 'pantry-stock-list');
      const ordered = stock.filter((lot) => lot.location === location)
        .sort((a, b) => (a.expiresOn || '9999-99-99').localeCompare(b.expiresOn || '9999-99-99') || a.name.localeCompare(b.name, 'zh-CN'));
      for (const lot of ordered) {
        const row = element('li', 'pantry-stock-row');
        const info = element('div', 'pantry-stock-info');
        const key = itemKey(lot.name, lot.unit, exact);
        const expiry = expiryState(lot, today, core);
        info.append(element('strong', '', lot.name), element('span', 'muted', lot.expiresOn ? `${lot.expiresOn} 到期` : '未设保质期'));
        const tags = element('div', 'pantry-badges');
        if (expiry) tags.append(element('span', 'pantry-badge pantry-warning', expiry));
        if (lot.amount === '0/1') tags.append(element('span', 'pantry-badge pantry-warning', '已用完'));
        const threshold = thresholds.get(key);
        if (threshold && exact.compare(totals.get(key) || zero, threshold) <= 0) {
          tags.append(element('span', 'pantry-badge pantry-warning', '库存偏低'));
        }
        if (tags.childNodes.length) info.append(tags);
        const quantity = element('span', 'amount', `${amountIn(decode(lot.amount, exact), lot.unit, exact)} ${lot.unit}`);
        const edit = button('编辑', 'secondary pantry-small-control', () => stockDialog(ctx, lot));
        edit.setAttribute('aria-label', `编辑${lot.name}库存`);
        row.append(info, quantity, edit);
        list.append(row);
      }
      inner.append(list.childNodes.length ? list : element('p', 'pantry-no-stock muted', '这里还没有食材。'));
      view.append(inner);
    }
    workspace.replaceChildren(view);
  }

  const ideaCriteria = { tag: '', maxMinutes: 0, availableOnly: false };

  function renderIdeas(ctx) {
    const { core, element, field, button, workspace, empty } = ctx;
    const data = ctx.data;
    if (!data.recipes.length) {
      workspace.replaceChildren(empty('还没有可推荐的食谱', '先保存食谱，再按库存和耗时筛选。', button('查看食谱', 'secondary', () => ctx.setPage('recipes'))));
      return;
    }
    const tags = [...new Set(data.recipes.flatMap((entry) => entry.tags || []))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    if (ideaCriteria.tag && !tags.includes(ideaCriteria.tag)) ideaCriteria.tag = '';
    const tag = select(ctx, Object.fromEntries([['', '全部标签'], ...tags.map((tag) => [tag, tag])]), ideaCriteria.tag);
    const time = select(ctx, { '': '不限', 15: '15 分钟内', 30: '30 分钟内', 60: '60 分钟内' }, String(ideaCriteria.maxMinutes || ''));
    const enough = checkbox(ctx, '只看食材齐全', ideaCriteria.availableOnly);
    const filters = element('div', 'pantry-controls');
    const list = element('div', 'pantry-ideas');
    filters.append(field('食谱标签', tag), field('所需时间', time), enough.wrap);
    function refresh() {
      const today = core.dateOf();
      const items = recommend(data, ideaCriteria, today, core);
      if (!items.length) {
        list.replaceChildren(empty('没有符合条件的食谱', '可调整标签、时长或库存筛选。'));
        return;
      }
      const cards = items.map(({ recipe, minutes, requirements, missingCount }) => {
        const card = element('article', 'pantry-section pantry-idea');
        const heading = element('div', 'pantry-card-head');
        heading.append(element('h2', '', recipe.title), element('span', `pantry-badge ${missingCount ? 'pantry-warning' : ''}`,
          missingCount ? `缺 ${missingCount} 种` : '食材齐全'));
        const meta = [minutes ? `${minutes} 分钟` : '', `${recipe.servings} 人份`, ...(recipe.tags || [])].filter(Boolean);
        card.append(heading, element('p', 'muted', meta.join(' · ')));
        const missing = requirements.filter((item) => item.missing !== '0').map((item) => `${item.name} ${item.missing} ${item.unit}`);
        if (missing.length) card.append(element('p', 'pantry-shortages', `还需要 ${missing.join('、')}`));
        const controls = element('div', 'pantry-card-controls');
        controls.append(button('查看食谱', 'secondary', () => ctx.chooseRecipe(recipe.id)),
          button('开始烹饪', 'primary', () => ctx.startCooking(recipe, recipe.servings)));
        card.append(controls);
        return card;
      });
      list.replaceChildren(...cards);
    }
    for (const control of [tag, time, enough.control]) control.addEventListener('change', () => {
      ideaCriteria.tag = tag.value;
      ideaCriteria.maxMinutes = Number(time.value);
      ideaCriteria.availableOnly = enough.control.checked;
      refresh();
    });
    workspace.replaceChildren(filters, list);
    refresh();
  }

  function manualDialog(ctx) {
    const { core, element, field, input } = ctx;
    const panel = ctx.editDialog('添加采购食材');
    const itemId = ctx.id();
    const name = input('', { required: true, maxLength: 100 });
    const amount = input('', { required: true, maxLength: 24, placeholder: '如 1、0.5 或 1/2' });
    const unit = input('', { required: true, maxLength: 24 });
    const category = select(ctx, { '': '按食材名称分类', ...categories }, '');
    const row = element('div', 'pantry-form-columns');
    row.append(field('数量', amount), field('单位', unit), field('类别', category));
    panel.body.append(field('食材名称', name), row);
    submit(ctx, panel, (data) => {
      const normalized = string(unit.value, 24, '单位');
      const quantity = core.exact.scale(core.exact.quantity(amount.value), core.exact.unitInfo(normalized).factor);
      const item = { id: itemId, week: ctx.week, name: string(name.value, 100, '食材名称'), unit: normalized,
        amount: encode(quantity), category: category.value || pickCategory(name.value) };
      return { ...data, manualItems: [...data.manualItems, item] };
    }, '已添加采购食材。');
    showPanel(panel, name);
  }

  function adjustmentDialog(ctx, item) {
    const { core, element, button, input, field } = ctx;
    const panel = ctx.editDialog(`调整${item.name}`);
    const value = item.adjustment?.amount == null ? '' : amountIn(decode(item.adjustment.amount, core.exact), item.unit, core.exact);
    const quantity = input(value, { maxLength: 160, placeholder: `自动计算 ${item.amount} ${item.unit}` });
    const category = select(ctx, { '': `自动分类（${categories[item.category]}）`, ...categories }, item.adjustment?.category || '');
    panel.body.append(field(`采购数量（${item.unit}）`, quantity), field('类别', category),
      element('p', 'muted', '留空使用计算数量，填 0 排除该项。'));
    if (item.manualIds.length) {
      const remove = button('移除此项手填数量', 'danger', async () => {
        const ids = new Set(item.manualIds);
        const data = ctx.data;
        if (await ctx.persist({ ...data, manualItems: data.manualItems.filter((entry) => !ids.has(entry.id)) }, '已移除手填数量。', panel.showError)) {
          panel.form.closest('dialog').close();
          ctx.render();
        }
      });
      panel.actions.prepend(remove);
    }
    submit(ctx, panel, (data) => {
      const adjustments = data.shoppingAdjustments.filter((record) => record.week !== ctx.week || record.key !== item.key);
      if (quantity.value.trim() || category.value) {
        const amount = quantity.value.trim() ? (quantity.value === value ? item.adjustment.amount : encode(amountInput(quantity.value, item.unit, core.exact))) : null;
        adjustments.push({ week: ctx.week, key: item.key, amount, category: category.value });
      }
      return { ...data, shoppingAdjustments: adjustments };
    }, '采购单已调整。');
    showPanel(panel, quantity);
  }

  function purchaseDialog(ctx, candidates, today) {
    const { core, element, input, field } = ctx;
    const panel = ctx.editDialog('确认将已购品入库');
    const operationId = ctx.id();
    panel.save.textContent = '确认入库';
    panel.body.append(element('p', '', '确认所选食材已买到，再把下面的数量加入库存。'));
    const lotFields = candidates.map((item) => {
      const row = element('div', 'pantry-receipt-row');
      const checked = checkbox(ctx, `${item.name} · ${item.amount} ${item.unit}`, true);
      const where = select(ctx, locations, item.category === 'frozen' ? 'freezer' :
        ['produce', 'dairy', 'protein'].includes(item.category) ? 'fridge' : 'pantry');
      const expires = input('', { type: 'date', min: today, max: core.lastDate });
      row.append(checked.wrap, field('存放位置', where), field('到期日（选填）', expires));
      panel.body.append(row);
      return { key: item.key, canonicalAmount: item.canonicalAmount, checked: checked.control, where, expires, id: ctx.id() };
    });
    submit(ctx, panel, (data) => receivePurchase(data, operationId, ctx.week, today, lotFields.filter((lot) => lot.checked.checked)
      .map((lot) => ({ key: lot.key, id: lot.id, canonicalAmount: lot.canonicalAmount, location: lot.where.value, expiresOn: lot.expires.value })), core),
    '已购食材已入库。');
    showPanel(panel);
  }

  function undoPurchaseDialog(ctx, receipt) {
    const panel = ctx.editDialog('撤销这笔入库');
    panel.save.textContent = '确认撤销';
    const names = receipt.changes.map(({ after }) => after.name).join('、');
    panel.body.append(ctx.element('p', '', `${receipt.date} 入库的 ${names}。仍在原状的批次会从库存撤回。`));
    submit(ctx, panel, (data) => undoStock(data, receipt.id), '入库已撤销。');
    showPanel(panel);
  }

  function shareShopping(week, items) {
    const safe = (value) => value.replace(/[\\\[\]`*_]/g, '\\$&').replace(/\s+/g, ' ');
    const sections = Object.entries(categories).map(([key, label]) => {
      const list = items.filter((item) => item.category === key).map((item) =>
        `- [${item.checked ? 'x' : ' '}] ${safe(item.name)} ${item.amount} ${safe(item.unit)}`);
      return list.length ? [`## ${label}`, ...list].join('\n') : '';
    });
    return [`# 采购单 · ${week} 起`, ...sections.filter(Boolean)].join('\n\n');
  }

  function renderShopping(ctx) {
    const { core, element, button, workspace, actions, week, weekNav, empty } = ctx;
    const today = core.dateOf();
    const data = ctx.data;
    const rows = shoppingRows(data, week, today, core);
    const items = rows.filter(({ canonicalAmount }) => canonicalAmount !== '0/1');
    const hiddenAdjustments = rows.filter((item) => item.canonicalAmount === '0/1' && item.adjustment?.amount === '0/1');
    const eligible = purchaseCandidates(data, week, today, core);
    const receipt = records(data, 'stockTransactions').findLast((entry) => !entry.undone && entry.kind === 'purchase' &&
      entry.entries.some((item) => item.week === week));
    actions.append(button('手动添加', 'secondary', () => manualDialog(ctx)));
    if (items.length) actions.append(button('分享', 'secondary', () => ctx.shareText('分享采购单', shareShopping(week, items))));
    if (eligible.length) actions.append(button('已购入库', 'primary', () => purchaseDialog(ctx, eligible, today)));
    if (receipt) actions.append(button('撤销上次入库', 'secondary', () => undoPurchaseDialog(ctx, receipt)));
    const toolbar = element('div', 'week-toolbar');
    const have = items.filter((item) => item.checked).length;
    toolbar.append(weekNav(), element('span', 'shopping-progress', `已购 ${have} / ${items.length} 项`));
    const shortagesOnly = data.shoppingOptions?.shortagesOnly || false;
    const mode = checkbox(ctx, '按库存合并本周缺料', shortagesOnly, 'pantry-shopping-mode');
    mode.control.addEventListener('change', async () => {
      const next = mode.control.checked;
      if (await ctx.persist({ ...ctx.data, shoppingOptions: { shortagesOnly: next } }, next ? '按可用库存列出缺料。' : '已恢复全量采购。')) ctx.render();
      else mode.control.checked = shortagesOnly;
    });
    workspace.replaceChildren(toolbar, mode.wrap);
    if (!items.length) workspace.append(empty('本周采购单是空的', shortagesOnly ? '当前采购项已被库存覆盖，或没有选入采购的菜单。' :
      '从每周菜单选入食谱，也可以手动添加采购项。', button('前往每周菜单', 'secondary', () => ctx.setPage('week'))));
    for (const [category, label] of Object.entries(categories)) {
      const matching = items.filter((entry) => entry.category === category);
      if (!matching.length) continue;
      const section = element('section', 'pantry-shopping-category');
      const list = element('ul', 'shopping-list');
      for (const item of matching) {
        const row = element('li', 'pantry-shopping-row');
        const toggle = button('', 'shop-item', async () => {
          try {
            if (await ctx.persist(setPurchased(ctx.data, week, item.key, !item.checked, today, core))) {
              ctx.render();
              [...workspace.querySelectorAll('.shop-item')].find((control) => control.dataset.key === item.key)?.focus();
            }
          } catch (error) { ctx.notice(error.message, true); }
        });
        toggle.dataset.key = item.key;
        toggle.setAttribute('role', 'checkbox');
        toggle.setAttribute('aria-checked', String(item.checked));
        const mark = element('span', 'check-mark', item.checked ? '✓' : '');
        mark.setAttribute('aria-hidden', 'true');
        const descriptions = element('span', 'shopping-description');
        descriptions.append(element('strong', '', item.name));
        const sources = [...item.sources, ...(item.manualIds.length ? ['手动添加'] : [])];
        if (sources.length) descriptions.append(element('span', 'muted', sources.join('、')));
        toggle.append(mark, descriptions, element('strong', 'amount', `${item.amount} ${item.unit}`));
        const adjust = button('调整', 'secondary pantry-small-control', () => adjustmentDialog(ctx, item));
        adjust.setAttribute('aria-label', `调整${item.name}采购数量`);
        row.append(toggle, adjust);
        list.append(row);
      }
      section.append(element('h2', '', label), list);
      workspace.append(section);
    }
    if (hiddenAdjustments.length) {
      const hidden = element('details', 'pantry-hidden-adjustments');
      hidden.append(element('summary', '', '已排除的采购项'));
      for (const item of hiddenAdjustments) hidden.append(button(item.name, 'secondary', () => adjustmentDialog(ctx, item)));
      workspace.append(hidden);
    }
  }

  const pantry = { locations, categories, validate, makeLot, previewCooking, applyCooking, undoStock,
    buildShopping, setPurchased, purchaseCandidates, receivePurchase, recommend, renderInventory, renderIdeas, renderShopping };
  if (typeof module !== 'undefined' && module.exports) module.exports = pantry;
  else root.GaoPantry = Object.freeze(pantry);
})(globalThis);
