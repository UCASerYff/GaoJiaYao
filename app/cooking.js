(function (root) {
  'use strict';

  const maxTimerSeconds = 24 * 60 * 60;
  const measurements = ['公斤', '千克', '克', '毫升', '升', '大勺', '小勺', '汤匙', '茶匙', '个', '片', '根', '粒',
    '勺', '块', '把', '碗', '只', 'kg', 'mg', 'g', 'ml', 'l', 'tbsp', 'tsp', 'oz', 'lb'];
  let refreshTimer;

  function getCore(core) {
    return core ?? (typeof module !== 'undefined' && module.exports ? require('./core.js') : root.GaoCore);
  }

  function fail(message) { throw new Error(message); }
  function obj(value, caption) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${caption}格式无效。`);
    return value;
  }
  function id(value) {
    if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) fail('烹饪资料标识无效。');
    return value;
  }
  function text(value, length, caption, required = false) {
    if (typeof value !== 'string' || value.trim().length > length || (required && !value.trim())) {
      fail(`${caption}格式无效，最多 ${length} 个字。`);
    }
    return value.trim();
  }
  function integer(value, min, max, message) {
    if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
    if (!Number.isSafeInteger(value) || value < min || value > max) fail(message);
    return value;
  }
  function time(value) { return integer(value, 0, 8_640_000_000_000_000, '烹饪时间无效。'); }
  function servingCount(value) { return integer(value, 1, 100, '份数须为 1 到 100 的整数。'); }
  function photoData(value) {
    const media = typeof module !== 'undefined' && module.exports ? require('./media.js') : root.GaoMedia;
    return media.validatePhoto(value);
  }
  function array(value = [], message) {
    if (!Array.isArray(value)) fail(message);
    return value;
  }
  function unique(items) {
    if (new Set(items.map((entry) => entry.id)).size !== items.length) fail('烹饪资料中有重复标识。');
    return items;
  }

  function session(value, core) {
    obj(value, '烹饪进度');
    const recipe = core.recipe(value.recipe);
    if (recipe.id !== value.recipeId) fail('烹饪进度与食谱不符。');
    return {
      id: id(value.id), recipeId: recipe.id, recipe,
      servings: servingCount(value.servings), startedAt: time(value.startedAt),
      step: integer(value.step, 0, recipe.steps.length - 1, '烹饪步骤无效。'),
    };
  }

  function log(value, core) {
    obj(value, '烹饪记录');
    core.addDays(value.date, 0);
    const stockOperationId = value.stockOperationId == null ? null : id(value.stockOperationId);
    const stockUndone = value.stockUndone ?? false;
    if (typeof stockUndone !== 'boolean' || (stockUndone && !stockOperationId)) fail('库存扣除状态无效。');
    const logId = id(value.id);
    if (stockOperationId && stockOperationId !== logId) fail('库存扣除标识与烹饪记录不符。');
    return {
      id: logId, recipeId: id(value.recipeId), title: text(value.title, 100, '食谱名称', true),
      date: value.date, servings: servingCount(value.servings),
      notes: text(value.notes ?? '', 3000, '烹饪笔记'), rating: integer(value.rating ?? 0, 0, 5, '评分须为 0 到 5。'),
      photo: photoData(value.photo), nextAdjustment: text(value.nextAdjustment ?? '', 3000, '下次调整'),
      stockOperationId, stockUndone,
    };
  }

  function timer(value) {
    obj(value, '计时器');
    const cookingId = value.cookingId == null ? null : id(value.cookingId);
    const step = value.step == null ? null : integer(value.step, 0, 99, '计时器步骤无效。');
    if ((cookingId === null) !== (step === null)) fail('计时器与烹饪进度不符。');
    const seconds = integer(value.seconds, 1, maxTimerSeconds, '计时须为 1 秒到 24 小时。');
    const deadline = time(value.deadline);
    if (deadline < seconds * 1000) fail('计时器结束时间无效。');
    return { id: id(value.id), label: text(value.label, 60, '计时器名称', true), seconds, deadline, cookingId, step };
  }

  function validate(data, core) {
    core = getCore(core);
    const cookLogs = unique(array(data.cookLogs, '烹饪历史格式无效。').map((entry) => log(entry, core)));
    const cooking = data.cooking == null ? null : session(data.cooking, core);
    if (cooking && cookLogs.some((entry) => entry.id === cooking.id)) fail('已登记的烹饪不能仍在进行。');
    return { ...data, cookLogs, cooking, timers: unique(array(data.timers, '计时器格式无效。').map(timer)) };
  }

  function start(data, info, core) {
    core = getCore(core);
    const recipe = info.recipe ?? data.recipes.find((entry) => entry.id === info.recipeId);
    if (!recipe) fail('找不到要烹饪的食谱。');
    const servings = servingCount(info.servings ?? recipe.servings);
    if (data.cooking) {
      if (data.cooking.recipeId === recipe.id && data.cooking.servings === servings) return data;
      fail('有一项烹饪正在进行。请继续或结束当前烹饪。');
    }
    const cooking = session({ id: info.id, recipeId: recipe.id, recipe, servings, startedAt: info.now ?? Date.now(), step: 0 }, core);
    const cookLogs = data.cookLogs ?? [];
    if (cookLogs.some((entry) => entry.id === cooking.id)) fail('这项烹饪已经登记。');
    return { ...data, cookLogs, timers: data.timers ?? [], cooking };
  }

  function active(data, cookingId) {
    if (!data.cooking || data.cooking.id !== cookingId) fail('本次烹饪已结束或发生变化。');
    return data.cooking;
  }

  function move(data, cookingId, step) {
    const cooking = active(data, cookingId);
    step = integer(step, 0, cooking.recipe.steps.length - 1, '烹饪步骤无效。');
    return { ...data, cooking: { ...cooking, step } };
  }

  function addTimer(data, info) {
    const seconds = integer(info.seconds, 1, maxTimerSeconds, '计时须为 1 秒到 24 小时。');
    const now = time(info.now ?? Date.now());
    const item = timer({ ...info, seconds, deadline: now + seconds * 1000,
      cookingId: data.cooking?.id, step: data.cooking?.step });
    const timers = data.timers ?? [];
    return { ...data, timers: unique([...timers, item]) };
  }

  function remainingSeconds(item, now = Date.now()) {
    return Math.max(0, Math.ceil((item.deadline - now) / 1000));
  }

  function finish(data, info, pantry, core) {
    const cookLogs = data.cookLogs ?? [];
    if (cookLogs.some((entry) => entry.id === info.cookingId)) return data;
    const current = active(data, info.cookingId);
    core = getCore(core);
    const deduct = Boolean(info.preview?.changes.length);
    const record = log({ ...info, id: current.id, recipeId: current.recipeId, title: current.recipe.title,
      stockOperationId: deduct ? current.id : null, stockUndone: false }, core);
    if (deduct) {
      if (info.preview.date !== record.date) fail('日期有变化，请重新预览库存扣除。');
      const check = pantry.previewCooking(data, current.recipe, record.servings, record.date, core);
      if (JSON.stringify(check) !== JSON.stringify(info.preview)) fail('份数或库存有变化，请重新预览。');
      data = pantry.applyCooking(data, current.id, info.preview, core);
    }
    return { ...data, cookLogs: [...cookLogs, record], cooking: null };
  }

  function undoDeduction(data, logId, pantry) {
    const source = data.cookLogs.find((entry) => entry.id === logId);
    if (!source?.stockOperationId || source.stockUndone) return data;
    const next = pantry.undoStock(data, source.stockOperationId);
    return { ...next, cookLogs: data.cookLogs.map((entry) => entry.id === logId ? { ...entry, stockUndone: true } : entry) };
  }

  function normalize(value) {
    return value.replace(/([0-9０-９])(?=[¼½¾⅐-⅞])/g, '$1 ').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function escapePattern(value) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function amountText(value) {
    if (value === '半') return '1/2';
    const digits = '〇一二三四五六七八九';
    const chinese = value.replace('两', '二');
    if (chinese.includes('十')) {
      const [tens, ones] = chinese.split('十');
      return String((tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0));
    }
    return digits.includes(chinese) ? String(digits.indexOf(chinese)) : value;
  }

  function nameLocations(step, names) {
    const occupied = [];
    for (const name of [...names].sort((a, b) => b.length - a.length)) {
      for (let index = step.indexOf(name); index !== -1; index = step.indexOf(name, index + 1)) {
        const end = index + name.length;
        if ((/[a-z0-9]/.test(name[0]) && /[a-z0-9]/.test(step[index - 1] ?? '')) ||
            (/[a-z0-9]/.test(name.at(-1)) && /[a-z0-9]/.test(step[end] ?? '')) ||
            occupied.some((span) => index < span.end && span.index < end)) continue;
        occupied.push({ index, end, name });
      }
    }
    return occupied.sort((a, b) => a.index - b.index);
  }

  function stepAmounts(recipe, servings, step, core) {
    core = getCore(core);
    const ingredients = core.scaledIngredients(recipe, servings);
    const normalized = normalize(step);
    const byName = new Map();
    for (const item of ingredients) {
      const name = normalize(item.name);
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(item);
    }
    const names = nameLocations(normalized, byName.keys());
    const unitPattern = [...new Set([...measurements, ...ingredients.map((item) => normalize(item.unit))])]
      .sort((a, b) => b.length - a.length).map(escapePattern).join('|');
    const digits = '[一二两三四五六七八九]';
    const quantity = `((?:\\d+ )?\\d+ */ *\\d+|\\d*\\.\\d+|\\d+|${digits}?十${digits}?|${digits}|半)`;
    const measure = `${quantity} *(${unitPattern})(?![a-z])`;
    const prefix = new RegExp(`(?<![\\d/.一二两三四五六七八九十半])${measure} *$`);
    const suffix = new RegExp(`^[ :（(]*${measure}`);
    const amounts = new Map();
    const claimed = new Set();
    for (const span of names) {
      const after = suffix.exec(normalized.slice(span.end).replaceAll('⁄', '/'));
      const before = prefix.exec(normalized.slice(0, span.index).replaceAll('⁄', '/'));
      const match = after ?? before;
      if (!amounts.has(span.name)) amounts.set(span.name, []);
      if (!match) continue;
      const offset = (after ? span.end : 0) + match.index + match[0].indexOf(match[1]);
      if (claimed.has(offset)) continue;
      try {
        const amount = core.scaledIngredients({ servings: recipe.servings,
          ingredients: [{ name: byName.get(span.name)[0].name, amount: amountText(match[1]),
            unit: match[2] === 'ml' ? 'mL' : match[2] }] }, servings)[0];
        amounts.get(span.name).push({ ...amount, explicit: true });
        claimed.add(offset);
      } catch {
        // Leave the recipe total available when the step text cannot be converted.
      }
    }
    return [...amounts].flatMap(([name, explicit]) => explicit.length ? explicit :
      byName.get(name).map((item) => ({ ...item, explicit: false })));
  }

  async function commit(ctx, change, message, showError) {
    try {
      return await ctx.persist(change(ctx.data), message, showError);
    } catch (error) {
      showError(error.message);
      return false;
    }
  }

  function confirmation(ctx, title, details, action, change, message) {
    const { form, body, save, showError } = ctx.editDialog(title);
    const dialog = form.closest('dialog');
    body.append(ctx.element('p', '', details));
    save.textContent = action;
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      showError();
      save.disabled = true;
      if (await commit(ctx, change, message, showError)) {
        dialog.close();
        ctx.render();
      }
      save.disabled = false;
    });
    dialog.showModal();
  }

  function completionDialog(ctx, current) {
    const { element, button, field, input, core } = ctx;
    const { form, body, save, showError } = ctx.editDialog('登记本次烹饪');
    const dialog = form.closest('dialog');
    const details = element('div', 'cook-form-grid');
    const date = input(core.dateOf(), { type: 'date', min: core.firstDate, max: core.lastDate, required: true });
    const servings = input(current.servings, { type: 'number', min: 1, max: 100, required: true });
    const rating = element('select');
    for (const value of [0, 1, 2, 3, 4, 5]) rating.add(new Option(value ? `${value} / 5` : '暂未评分', String(value)));
    details.append(field('烹饪日期', date), field('实际份数', servings), field('评分', rating));
    const notes = Object.assign(element('textarea'), { rows: 3, maxLength: 3000 });
    const adjustment = Object.assign(element('textarea'), { rows: 3, maxLength: 3000 });
    const photos = element('div', 'cook-photo-field');
    const file = input('', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    const photoPreview = element('img', 'cook-photo-preview');
    photoPreview.alt = '本次料理照片预览';
    photoPreview.hidden = true;
    let photo = '';
    const removePhoto = button('移除照片', 'secondary', () => {
      photo = '';
      file.value = '';
      photoPreview.removeAttribute('src');
      removePhoto.hidden = true;
      photoPreview.hidden = true;
    });
    removePhoto.hidden = true;
    file.addEventListener('change', async () => {
      if (!file.files.length) return;
      file.disabled = true;
      save.disabled = true;
      showError();
      try {
        photo = photoData(await ctx.photo(file.files[0]));
        photoPreview.src = photo;
        photoPreview.hidden = !photo;
        removePhoto.hidden = !photo;
      } catch (error) {
        showError(error.message);
        file.value = '';
      } finally {
        file.disabled = false;
        save.disabled = false;
      }
    });
    photos.append(field('本地照片', file), photoPreview, removePhoto);
    body.append(details, field('烹饪笔记', notes), field('下次调整', adjustment), photos);

    let preview;
    let confirmed;
    const pantry = root.GaoPantry;
    if (pantry) {
      const stock = element('section', 'cook-stock-preview');
      const output = element('div', 'cook-stock-output');
      const resetPreview = () => {
        preview = undefined;
        confirmed = undefined;
        output.replaceChildren();
      };
      for (const control of [date, servings]) {
        control.addEventListener('input', resetPreview);
        control.addEventListener('change', resetPreview);
      }
      const previewButton = button('预览库存扣除', 'secondary', () => {
        showError();
        resetPreview();
        if (!date.reportValidity() || !servings.reportValidity()) return;
        try {
          const session = active(ctx.data, current.id);
          preview = pantry.previewCooking(ctx.data, session.recipe, servings.value, date.value, core);
          const quantities = element('ul', 'cook-stock-rows');
          for (const row of preview.requirements) {
            const missing = row.missing === '0' ? '' : ` · 缺 ${row.missing} ${row.unit}`;
            quantities.append(element('li', '', `${row.name} · 需 ${row.amount} ${row.unit} · 可扣 ${row.available} ${row.unit}${missing}`));
          }
          output.append(quantities);
          if (preview.changes.length) {
            confirmed = input('', { type: 'checkbox' });
            const check = element('label', 'include-meal cook-consent');
            check.append(confirmed, element('span', '', '确认从库存扣除上列可扣数量'));
            output.append(check);
          } else {
            output.append(element('p', 'muted', '当前没有可扣除的相容库存。'));
          }
        } catch (error) {
          showError(error.message);
        }
      });
      stock.append(previewButton, output);
      body.append(stock);
    }

    save.textContent = '登记烹饪';
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (file.disabled || save.disabled) return;
      showError();
      const details = { cookingId: current.id, date: date.value, servings: servings.value, notes: notes.value,
        rating: rating.value, photo, nextAdjustment: adjustment.value, preview: confirmed?.checked ? preview : undefined };
      save.disabled = true;
      if (await commit(ctx, (data) => finish(data, details, pantry, core), '已登记本次烹饪。', showError)) {
        dialog.close();
        ctx.render();
      }
      save.disabled = false;
    });
    dialog.showModal();
    date.focus();
  }

  function formatTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
    const unit = String(seconds % 60).padStart(2, '0');
    return hours ? `${hours}:${minutes}:${unit}` : `${minutes}:${unit}`;
  }

  function timerPanel(ctx, current) {
    const { element, button, field, input } = ctx;
    const panel = element('section', 'cook-panel cook-timers');
    const heading = element('h2', '', '计时器');
    const form = element('form', 'cook-timer-form');
    const label = input('', { maxLength: 60, placeholder: current ? `步骤 ${current.step + 1}` : '料理计时' });
    const minutes = input(5, { type: 'number', min: 0, max: 1440, step: 1, required: true });
    const seconds = input(0, { type: 'number', min: 0, max: 59, step: 1, required: true });
    const submit = element('button', 'secondary', '开始计时');
    submit.type = 'submit';
    const error = element('p', 'form-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const showError = (message) => {
      error.textContent = message;
      error.hidden = !message;
    };
    form.append(field('名称', label), field('分', minutes), field('秒', seconds), submit);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      showError();
      submit.disabled = true;
      const details = { id: ctx.id(), label: label.value.trim() || label.placeholder, seconds: Number(minutes.value) * 60 + Number(seconds.value) };
      if (await commit(ctx, (data) => addTimer(data, details), '', showError)) ctx.render();
      submit.disabled = false;
    });
    panel.append(heading, form, error);

    const rows = element('ul', 'cook-timer-list');
    const status = element('p', 'cook-timer-status');
    status.setAttribute('role', 'status');
    const displays = (ctx.data.timers ?? []).map((item) => {
      const row = element('li', 'cook-timer-row');
      const time = element('output', 'cook-timer-digits');
      const remove = button('移除', 'secondary', async () => {
        showError();
        if (await commit(ctx, (data) => ({ ...data, timers: data.timers.filter((entry) => entry.id !== item.id) }), '', showError)) ctx.render();
      });
      remove.setAttribute('aria-label', `移除 ${item.label} 计时器`);
      row.append(element('strong', '', item.label), time, remove);
      rows.append(row);
      return { item, time, previous: undefined };
    });
    panel.append(rows, status);

    function update() {
      const now = Date.now();
      let ticking = false;
      const finished = [];
      for (const view of displays) {
        const remaining = remainingSeconds(view.item, now);
        if (remaining !== view.previous) {
          if (!remaining && view.previous > 0) finished.push(view.item.label);
          view.time.textContent = remaining ? formatTime(remaining) : '时间到';
          view.time.classList.toggle('finished', remaining === 0);
          view.previous = remaining;
        }
        ticking ||= remaining > 0;
      }
      if (finished.length) status.textContent = `${finished.join('、')}时间到。`;
      return ticking;
    }
    if (update()) {
      refreshTimer = setInterval(() => {
        if (!panel.isConnected || !update()) clearInterval(refreshTimer);
      }, 500);
    }
    return panel;
  }

  function cookHistory(ctx) {
    const { element, button } = ctx;
    const section = element('section', 'cook-panel cook-history');
    section.append(element('h2', '', '烹饪历史'));
    const entries = [...(ctx.data.cookLogs ?? [])].reverse().sort((a, b) => b.date.localeCompare(a.date));
    if (!entries.length) {
      section.append(element('p', 'muted', '完成烹饪后可以在这里回顾记录。'));
      return section;
    }
    const list = element('ul', 'cook-history-list');
    for (const entry of entries) {
      const item = element('li', 'cook-history-entry');
      const details = element('div', 'cook-log-details');
      const overview = [entry.date, `${entry.servings} 份`, entry.rating ? `${entry.rating} / 5 分` : ''].filter(Boolean);
      details.append(element('h3', '', entry.title), element('p', 'muted', overview.join(' · ')));
      if (entry.notes) details.append(element('p', 'cook-log-text', entry.notes));
      if (entry.nextAdjustment) {
        details.append(element('h4', '', '下次调整'), element('p', 'cook-log-text', entry.nextAdjustment));
      }
      if (entry.stockOperationId) {
        if (entry.stockUndone) {
          details.append(element('p', 'muted', '已撤销库存扣除'));
        } else if (root.GaoPantry) {
          details.append(button('撤销库存扣除', 'secondary', () =>
            confirmation(ctx, '撤销库存扣除', '恢复本次登记扣除的库存数量，烹饪记录继续保留。', '确认撤销',
              (data) => undoDeduction(data, entry.id, root.GaoPantry), '已撤销本次库存扣除。')));
        }
      }
      item.append(details);
      if (entry.photo) {
        const photo = element('img', 'cook-log-photo');
        photo.alt = `${entry.title}的料理照片`;
        photo.loading = 'lazy';
        photo.src = entry.photo;
        item.append(photo);
      }
      list.append(item);
    }
    section.append(list);
    return section;
  }

  function cookingStep(ctx, current) {
    const { element, button } = ctx;
    const task = element('section', 'cook-panel cook-step-panel');
    const heading = element('div', 'cook-step-head');
    const stepCount = current.recipe.steps.length;
    const label = element('div', 'cook-step-label');
    label.append(element('h2', '', current.recipe.title), element('p', 'muted', `${current.servings} 份`));
    const progress = element('progress', 'cook-progress');
    progress.max = stepCount;
    progress.value = current.step + 1;
    progress.setAttribute('aria-label', '烹饪步骤进度');
    const tracker = element('div', 'cook-step-progress');
    tracker.append(element('span', '', `第 ${current.step + 1} 步 · 共 ${stepCount} 步`), progress);
    heading.append(label, tracker);

    const instruction = current.recipe.steps[current.step];
    const words = element('p', 'cook-instruction', instruction);
    const quantities = stepAmounts(current.recipe, current.servings, instruction, ctx.core);
    const ingredients = element('div', 'cook-step-ingredients');
    ingredients.append(element('h3', '', '本步食材'));
    if (quantities.length) {
      const items = element('ul', 'cook-ingredient-list');
      for (const item of quantities) {
        const row = element('li', '');
        const quantity = `${item.amount} ${item.unit}`;
        row.append(element('span', '', item.name), element('strong', '', quantity));
        if (!item.explicit) row.append(element('span', 'muted', '食谱总量 · 本步用量依步骤'));
        items.append(row);
      }
      ingredients.append(items);
    } else {
      ingredients.append(element('p', 'muted', '本步没有对应食材用量。'));
    }

    const error = element('p', 'form-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const saveError = (message) => {
      error.textContent = message;
      error.hidden = !message;
    };
    const goto = async (step) => {
      saveError();
      if (await commit(ctx, (data) => move(data, current.id, step), '', saveError)) ctx.render();
    };
    const controls = element('div', 'cook-navigation');
    const prev = button('上一步', 'secondary', () => goto(current.step - 1));
    prev.disabled = current.step === 0;
    const next = current.step === stepCount - 1 ?
      button('完成并登记', 'primary', () => completionDialog(ctx, current)) :
      button('下一步', 'primary', () => goto(current.step + 1));
    controls.append(prev, next);
    task.append(heading, words, ingredients, error, controls);
    return task;
  }

  function render(ctx) {
    clearInterval(refreshTimer);
    const { element, button, empty, workspace, actions, setPage } = ctx;
    const current = ctx.data.cooking;
    const layout = element('div', 'cook-layout');
    const main = element('div', 'cook-main');
    if (current) {
      actions.append(
        button('放弃本次', 'secondary', () =>
          confirmation(ctx, '放弃本次烹饪', '本次进度将清除，已开启的计时器可继续使用。', '确认放弃',
            (data) => { active(data, current.id); return { ...data, cooking: null }; }, '已放弃本次烹饪。')),
        button('登记本次', 'secondary', () => completionDialog(ctx, current)),
      );
      main.append(cookingStep(ctx, current));
    } else {
      main.append(empty('还没有进行中的烹饪', '打开食谱，按实际份数开始烹饪。', button('前往食谱', 'primary', () => setPage('recipes'))));
    }
    main.append(cookHistory(ctx));
    layout.append(main, timerPanel(ctx, current));
    workspace.replaceChildren(layout);
  }

  const cooking = { addTimer, finish, move, remainingSeconds, render, start, stepAmounts, undoDeduction, validate };
  if (typeof module !== 'undefined' && module.exports) module.exports = cooking;
  else root.GaoCooking = Object.freeze(cooking);
})(globalThis);
