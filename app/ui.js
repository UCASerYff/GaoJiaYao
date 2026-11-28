(function () {
  'use strict';
  const core = window.GaoCore;
  const byId = (id) => document.getElementById(id);
  const workspace = byId('workspace');
  const editor = byId('editor');
  const pages = {
    recipes: ['食谱', ''],
    ai: ['AI 导入', '从公开链接、本地图片或视频生成可编辑的食谱草稿。'],
    ideas: ['今天吃什么', '用库存、可用时间和标签筛选菜谱。'],
    week: ['每周菜单', '安排每天的三餐，选入采购单的菜单会按人数汇总。'],
    shopping: ['采购单', '同种食材按兼容单位合并。勾选后会保留已购数量。'],
    inventory: ['库存', '查看冰箱、冷冻和常温食材。'],
    cooking: ['烹饪与记录', ''],
  };

  let native;
  let data;
  let pending;
  let page = 'recipes';
  const aiState = GaoAI.createState();
  let week = core.weekStart(core.dateOf());
  let selectedRecipe;
  let previewServings;
  let query = '';
  let favorites = false;

  function element(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.append(content);
    return node;
  }

  function button(label, className, action) {
    const node = element('button', className, label);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function field(label, input) {
    const node = element('label', 'field');
    node.append(element('span', '', label), input);
    return node;
  }

  function input(value, properties = {}) {
    return Object.assign(element('input'), { value, ...properties });
  }

  function smallDate(value) {
    const parts = value.split('-');
    return `${Number(parts[1])}月${Number(parts[2])}日`;
  }

  function showNotice(message = '', error = false) {
    const notice = byId('notice');
    notice.textContent = message;
    notice.classList.toggle('error', error);
    notice.hidden = !message;
  }

  function empty(title, description, action, className = '') {
    const node = element('div', `empty ${className}`.trim());
    node.append(element('h2', '', title), element('p', '', description));
    if (action) node.append(action);
    return node;
  }

  function setPage(next) {
    if (page === 'cooking' && next !== page) window.GaoCooking?.leave?.();
    page = next;
    showNotice();
    render();
  }

  function apiReady() {
    if (window.gaoNative) return Promise.resolve(window.gaoNative);
    const resolveWindows = () => {
      const invoke = async (action, ...args) => {
        const reply = await window.pywebview.api[action](...args);
        if (!reply?.ok) throw new Error(reply?.error || '本机资料操作失败。');
        return reply.value;
      };
      return { load: () => invoke('load'), save: (json) => invoke('save', json), copy: (text) => invoke('copy_text', text),
        aiStatus: () => invoke('ai_status'), aiSetKey: (key) => invoke('ai_set_key', key), aiDeleteKey: () => invoke('ai_delete_key'),
        aiFetch: (url) => invoke('ai_fetch', url), aiExtract: (request) => invoke('ai_extract', request) };
    };
    if (window.pywebview?.api?.load) return Promise.resolve(resolveWindows());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('pywebviewready', onReady);
        reject(new Error('应用与本机资料服务未连接。'));
      }, 12000);
      function onReady() {
        clearTimeout(timer);
        resolve(resolveWindows());
      }
      window.addEventListener('pywebviewready', onReady, { once: true });
    });
  }

  async function persist(next, message, showError = () => {}) {
    if (pending) {
      showError('资料正在保存，请稍候重试。');
      return false;
    }
    showNotice();
    try {
      const verified = core.parseLibrary(JSON.stringify(next));
      pending = Promise.resolve().then(() => native.save(JSON.stringify(verified)));
      await pending;
      data = verified;
      if (message) showNotice(message);
      return true;
    } catch (error) {
      const failure = `保存失败。${error.message}`;
      showNotice(failure, true);
      showError(failure);
      return false;
    } finally {
      pending = undefined;
    }
  }

  window.gaoFlushPending = async () => { await pending; };

  function featureContext() {
    return { core, api: native, get data() { return data; }, element, button, field, input, editDialog, empty, persist, render, workspace,
      actions: byId('page-actions'), week, weekNav, setPage, id, shareText, startCooking,
      photo: GaoMedia.photo, notice: showNotice, openRecipeDraft: (draft, targetId, onSaved) => {
        const existing = targetId ? data.recipes.find((item) => item.id === targetId) : undefined;
        if (targetId && !existing) { showNotice('原食谱已不存在。', true); return; }
        editRecipe(existing, { draft, onSaved });
      }, chooseRecipe: (recipeId) => {
        selectedRecipe = recipeId;
        previewServings = undefined;
        favorites = false;
        query = '';
        setPage('recipes');
      } };
  }

  async function startCooking(recipe, servings) {
    try {
      const next = GaoCooking.start(data, { recipe, servings, id: id(), now: Date.now() }, core);
      if (next === data || await persist(next)) setPage('cooking');
    } catch (error) {
      setPage('cooking');
      showNotice(error.message, true);
    }
  }

  function shareText(title, markdown) {
    const { form, body, actions, save } = editDialog(title);
    const output = Object.assign(element('textarea'), { value: markdown, readOnly: true, rows: 14 });
    const status = element('p', 'muted');
    status.setAttribute('role', 'status');
    body.append(field('Markdown', output), status);
    actions.firstElementChild.textContent = '关闭';
    save.textContent = '复制 Markdown';
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      output.focus();
      output.select();
      try {
        if (native.copy) await native.copy(markdown);
        else await navigator.clipboard.writeText(markdown);
      } catch {
        try {
          if (!document.execCommand?.('copy')) throw new Error();
        } catch {
          status.textContent = '内容已选中，可使用 Ctrl+C 或 ⌘C 复制。';
          return;
        }
      }
      status.textContent = '已复制 Markdown。';
    });
    editor.showModal();
    output.select();
  }

  function render() {
    for (const control of byId('navigation').querySelectorAll('button')) {
      control.disabled = !data;
      if (control.dataset.page === page) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    }
    byId('page-title').textContent = pages[page][0];
    const description = byId('page-description');
    description.textContent = pages[page][1];
    description.hidden = !description.textContent;
    byId('page-actions').replaceChildren();
    if (!data) return;
    if (page === 'recipes') renderRecipes();
    else if (page === 'ai') GaoAI.render(featureContext(), aiState);
    else if (page === 'week') renderWeek();
    else if (page === 'shopping') GaoPantry.renderShopping(featureContext());
    else if (page === 'inventory') GaoPantry.renderInventory(featureContext());
    else if (page === 'ideas') GaoPantry.renderIdeas(featureContext());
    else GaoCooking.render(featureContext());
  }

  function renderRecipes() {
    const actions = byId('page-actions');
    actions.append(button('AI 导入', 'secondary', () => setPage('ai')),
      button('粘贴导入', 'secondary', () => editRecipe(undefined, { paste: true })),
      button('新建食谱', 'primary', () => editRecipe()));
    if (!data.recipes.length) {
      const demo = button('载入示例', 'secondary', async () => {
        if (await persist(GaoSamples.addSamples(data, week, core), '已载入 4 份食谱和当前周的示例菜单。')) render();
      });
      workspace.replaceChildren(empty('第一份食谱', '新建食谱，或载入示例体验从每周菜单到采购单的完整流程。', demo, 'welcome'));
      return;
    }

    const view = element('div', 'recipe-layout');
    const rail = element('aside', 'recipe-rail');
    rail.setAttribute('aria-label', '食谱目录');
    const search = input(query, { type: 'search', placeholder: '搜索菜名、食材、器具或步骤', id: 'recipe-search' });
    search.setAttribute('aria-label', search.placeholder);
    const filters = element('div', 'segments');
    const list = element('div', 'recipe-list');
    const detail = element('article', 'recipe-detail');
    const all = button('全部', '', () => { favorites = false; update(); });
    const saved = button('已收藏', '', () => { favorites = true; update(); });
    const settings = renderRecipes.settings ??= { order: 'library', selecting: false, selected: new Set() };
    const controls = element('div', 'recipe-controls');
    const order = element('select');
    order.setAttribute('aria-label', '食谱排序');
    for (const [value, label] of Object.entries(GaoRecipes.orders)) order.add(new Option(label, value));
    order.value = settings.order;
    order.addEventListener('change', () => { settings.order = order.value; update(); });
    const select = button('多选', 'secondary', () => {
      settings.selecting = !settings.selecting;
      if (!settings.selecting) settings.selected.clear();
      update();
    });
    const share = button('分享 Markdown', 'secondary', () => {
      const entries = data.recipes.filter((entry) => settings.selected.has(entry.id));
      const ordered = GaoRecipes.orderRecipes(entries, settings.order, data.cookLogs);
      if (ordered.length) shareText('分享食谱', GaoRecipes.makeMarkdown(ordered));
    });
    function updateShare() {
      share.textContent = '分享 Markdown（' + settings.selected.size + '）';
      share.disabled = !settings.selected.size;
      share.hidden = !settings.selecting;
      select.textContent = settings.selecting ? '取消多选' : '多选';
      select.setAttribute('aria-pressed', String(settings.selecting));
    }
    controls.append(order, select);
    filters.append(all, saved);
    rail.append(search, filters, controls, share, list);
    view.append(rail, detail);
    workspace.replaceChildren(view);
    search.addEventListener('input', () => { query = search.value; update(); });

    function update(focusRecipe = false) {
      all.setAttribute('aria-pressed', String(!favorites));
      saved.setAttribute('aria-pressed', String(favorites));
      updateShare();
      const visible = GaoRecipes.orderRecipes(core.findRecipes(data.recipes, query, favorites),
        settings.order, data.cookLogs);
      if (!visible.some((entry) => entry.id === selectedRecipe)) {
        selectedRecipe = visible[0]?.id;
        previewServings = undefined;
      }
      list.replaceChildren();
      for (const entry of visible) {
        const row = button('', 'recipe-row', () => {
          selectedRecipe = entry.id;
          previewServings = undefined;
          update(true);
        });
        row.append(element('strong', '', entry.title), element('span', 'muted', `${entry.servings} 人份 · ${entry.ingredients.length} 种食材`));
        if (entry.id === selectedRecipe) row.setAttribute('aria-current', 'true');
        if (entry.favorite) {
          const heart = element('span', 'row-heart', '♥');
          heart.setAttribute('aria-label', '已收藏');
          row.append(heart);
        }
        if (settings.selecting) {
          const result = element('div', 'recipe-choice');
          const check = input('', { type: 'checkbox', checked: settings.selected.has(entry.id) });
          check.setAttribute('aria-label', '选中食谱 ' + entry.title);
          check.addEventListener('change', () => {
            if (check.checked) settings.selected.add(entry.id);
            else settings.selected.delete(entry.id);
            updateShare();
          });
          result.append(check, row);
          list.append(result);
        } else list.append(row);
      }
      if (!visible.length) list.append(element('p', 'list-empty', favorites ? '没有符合条件的已收藏食谱。' : '没有符合条件的食谱。'));
      const entry = visible.find((choice) => choice.id === selectedRecipe);
      if (entry) showRecipe(entry, detail, update);
      else detail.replaceChildren(empty('没有可显示的食谱', '试试其他关键词，或切换到全部食谱。'));
      if (focusRecipe) list.querySelector('[aria-current]')?.focus();
    }

    update();
  }

  function showRecipe(entry, detail, refresh) {
    const header = element('header', 'recipe-head');
    const text = element('div');
    text.append(element('h2', '', entry.title), element('p', 'muted', `原食谱 ${entry.servings} 人份`));
    const actions = element('div', 'detail-actions');
    const favorite = button(entry.favorite ? '♥ 已收藏' : '♡ 收藏', 'secondary', async () => {
      const recipes = data.recipes.map((item) => item.id === entry.id ? { ...item, favorite: !item.favorite } : item);
      if (await persist({ ...data, recipes })) {
        refresh();
        detail.querySelector('[data-favorite]')?.focus();
      }
    });
    favorite.dataset.favorite = '';
    favorite.setAttribute('aria-pressed', String(entry.favorite));
    actions.append(favorite, button('编辑', 'secondary', () => editRecipe(entry)),
      button('复制为变体', 'secondary', () => editRecipe(entry, { variant: true })),
      button('开始烹饪', 'primary', () => startCooking(entry, previewServings || entry.servings)),
      button('安排到菜单', 'secondary', () => editMeal({ recipeId: entry.id, servings: previewServings || entry.servings })));
    header.append(text, actions);
    const metadata = element('div', 'recipe-meta');
    if (entry.difficulty) metadata.append(element('span', 'recipe-tag', GaoRecipes.difficulties[entry.difficulty]));
    if (entry.minutes) metadata.append(element('span', 'recipe-tag', entry.minutes + ' 分钟'));
    for (const tag of entry.tags || []) metadata.append(element('span', 'recipe-tag', tag));
    const cover = element('img', 'recipe-cover');
    cover.alt = '';
    if (entry.cover) cover.src = entry.cover;
    const tools = element('p', 'recipe-tools');
    if (entry.tools?.length) tools.append(element('strong', '', '器具 '), entry.tools.join('、'));
    const ingredientHead = element('div', 'section-head');
    const controls = element('div', 'servings-control');
    const count = input(String(previewServings || entry.servings), { type: 'number', min: 1, max: 100, required: true });
    count.setAttribute('aria-label', '换算人数');
    const ingredientList = element('ul', 'ingredient-list');
    const reduce = button('−', 'step-count', () => setCount(-1));
    const increase = button('+', 'step-count', () => setCount(1));
    reduce.setAttribute('aria-label', '减少一人份');
    increase.setAttribute('aria-label', '增加一人份');
    function setCount(delta) {
      count.value = String(Math.max(1, Math.min(100, (previewServings || entry.servings) + delta)));
      drawIngredients();
    }
    function drawIngredients() {
      if (!count.validity.valid) return;
      previewServings = Number(count.value);
      ingredientList.replaceChildren();
      for (const item of core.scaledIngredients(entry, count.value)) {
        const row = element('li');
        row.append(element('span', '', item.name), element('strong', 'amount', `${item.amount} ${item.unit}`));
        ingredientList.append(row);
      }
      reduce.disabled = previewServings === 1;
      increase.disabled = previewServings === 100;
    }
    count.addEventListener('input', drawIngredients);
    count.addEventListener('blur', () => {
      if (!count.validity.valid) count.value = String(previewServings || entry.servings);
    });
    controls.append(reduce, count, element('span', 'muted', '人份'), increase);
    ingredientHead.append(element('h3', '', '食材'), controls);
    const steps = element('ol', 'steps');
    for (const step of entry.steps) steps.append(element('li', '', step));
    detail.replaceChildren(header);
    if (entry.source) {
      const provenance = [entry.source.label, entry.source.url].filter(Boolean).join(' · ');
      if (provenance) detail.append(element('p', 'muted ai-recipe-source', `来源 ${provenance}`));
    }
    if (entry.cover) detail.append(cover);
    if (metadata.children.length) detail.append(metadata);
    if (tools.textContent) detail.append(tools);
    detail.append(ingredientHead, ingredientList, element('h3', 'steps-heading', '步骤'), steps);
    drawIngredients();
  }

  function weekNav() {
    const nav = element('div', 'week-nav');
    const moveWeek = (days, target) => {
      week = days ? core.addDays(week, days) : core.weekStart(core.dateOf());
      render();
      byId(target)?.focus();
    };
    const previous = button('‹', 'secondary narrow', () => moveWeek(-7, 'previous-week'));
    const next = button('›', 'secondary narrow', () => moveWeek(7, 'next-week'));
    const today = button('本周', 'secondary', () => moveWeek(0, 'current-week'));
    previous.id = 'previous-week';
    next.id = 'next-week';
    today.id = 'current-week';
    previous.disabled = week === core.firstDate;
    next.disabled = week === core.lastWeek;
    previous.setAttribute('aria-label', '上一周');
    next.setAttribute('aria-label', '下一周');
    const year = week.slice(0, 4);
    const last = core.weekDays(week).at(-1);
    const endYear = last.slice(0, 4);
    const endLabel = endYear === year ? smallDate(last) : `${endYear}年 ${smallDate(last)}`;
    nav.append(previous, element('span', 'week-label', `${year}年 ${smallDate(week)} – ${endLabel}`), next, today);
    return nav;
  }

  function renderWeek() {
    const meals = data.meals.filter((entry) => core.weekStart(entry.date) === week);
    const actions = byId('page-actions');
    const add = button('添加菜单', 'primary', () => editMeal({ date: dayInWeek(), slot: 'dinner' }));
    add.disabled = !data.recipes.length;
    actions.append(add);
    const toolbar = element('div', 'week-toolbar');
    toolbar.append(weekNav(), button(`查看采购单 · ${meals.filter((entry) => entry.included).length} 道菜`, 'secondary', () => setPage('shopping')));
    if (!data.recipes.length) {
      workspace.replaceChildren(toolbar, empty('先添加一份食谱', '有了食谱，就能在这里安排一周的菜单。', button('前往食谱', 'primary', () => setPage('recipes'))));
      return;
    }
    const grid = element('div', 'calendar');
    const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    for (const [offset, date] of core.weekDays(week).entries()) {
      const column = element('section', 'day');
      const heading = element('h2', 'day-heading');
      heading.append(element('strong', '', names[offset]), element('span', 'muted', smallDate(date)));
      if (date === core.dateOf()) heading.classList.add('today');
      column.append(heading);
      for (const [slot, label] of Object.entries(core.slots)) {
        const cell = element('div', 'meal-slot');
        const cellHead = element('div', 'slot-head');
        const plus = button('+', 'add-meal', () => editMeal({ date, slot }));
        plus.setAttribute('aria-label', `添加${names[offset]}${label}`);
        cellHead.append(element('h3', '', label), plus);
        cell.append(cellHead);
        for (const plan of meals.filter((entry) => entry.date === date && entry.slot === slot)) {
          const entry = data.recipes.find((choice) => choice.id === plan.recipeId);
          const tile = button('', `meal-tile ${plan.included ? '' : 'excluded'}`, () => editMeal(plan));
          tile.append(element('strong', '', entry.title), element('span', '', `${plan.servings} 人份${plan.included ? '' : ' · 未选入'}`));
          cell.append(tile);
        }
        column.append(cell);
      }
      grid.append(column);
    }
    workspace.replaceChildren(toolbar, grid);
  }

  function dayInWeek() {
    const today = core.dateOf();
    return core.weekStart(today) === week ? today : week;
  }

  function editDialog(title) {
    const form = element('form', 'form');
    const heading = element('div', 'dialog-head');
    const label = element('h2', '', title);
    label.id = 'editor-title';
    const close = button('×', 'secondary narrow', () => { if (!pending) editor.close(); });
    close.setAttribute('aria-label', '关闭编辑');
    heading.append(label, close);
    const body = element('div', 'form-body');
    const error = element('p', 'form-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const actions = element('div', 'dialog-actions');
    const save = element('button', 'primary', '保存');
    save.type = 'submit';
    actions.append(button('取消', 'secondary', () => { if (!pending) editor.close(); }), save);
    form.append(heading, body, error, actions);
    editor.replaceChildren(form);
    function showError(message) {
      error.textContent = message;
      error.hidden = !message;
    }
    return { form, body, actions, save, showError };
  }

  function id() {
    return Array.from(window.crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join('');
  }

  function personInput(value) { return input(value, { type: 'number', min: 1, max: 100, required: true }); }

  function editRecipe(entry, { variant = false, paste = false, draft, onSaved } = {}) {
    const savedEntry = variant ? undefined : entry;
    const caption = draft ? (entry ? '覆盖前核对食谱草稿' : '核对导入食谱草稿') :
      variant ? '复制食谱变体' : entry ? '编辑食谱' : paste ? '粘贴导入食谱' : '新建食谱';
    const { form, body, save, showError } = editDialog(caption);
    if (draft && entry) save.textContent = '覆盖并保存';
    const initial = draft || entry;
    const basics = element('div', 'form-basics');
    const initialTitle = variant ? entry.title.slice(0, 96) + '（变体）' : initial?.title || '';
    const title = input(initialTitle, { required: true, maxLength: 100 });
    const servings = personInput(draft ? (draft.servings ?? '') : (entry?.servings || 2));
    basics.append(field('食谱名称', title), field('原食谱人数', servings));
    const rows = element('div', 'ingredient-editor');
    const add = button('添加食材', 'secondary', () => addRow({}, true));
    const steps = Object.assign(element('textarea'), { rows: 5, required: true, value: initial?.steps.join('\n') || '', placeholder: '每行填写一个步骤' });
    const metadata = element('div', 'recipe-form-meta');
    const tags = input((entry?.tags || []).join('、'), { maxLength: 820, placeholder: '用顿号或逗号分隔' });
    const tools = input((entry?.tools || []).join('、'), { maxLength: 820, placeholder: '例如 炒锅、菜刀' });
    const minutes = input(initial?.minutes ?? '', { type: 'number', min: 1, max: 1440, placeholder: '1–1440' });
    const difficulty = element('select');
    difficulty.add(new Option('未设置', ''));
    for (const [value, label] of Object.entries(GaoRecipes.difficulties)) difficulty.add(new Option(label, value));
    difficulty.value = entry?.difficulty || '';
    metadata.append(field('标签', tags), field('器具', tools), field('耗时（分钟）', minutes), field('难度', difficulty));

    let cover = entry?.cover || '';
    let photoTicket = 0;
    let loadingCover = false;
    const coverFields = element('div', 'recipe-form-cover');
    const photo = input('', { type: 'file', accept: 'image/jpeg,image/png,image/webp' });
    const preview = element('img', 'recipe-cover-preview');
    preview.alt = '';
    const removeCover = button('移除封面', 'secondary', () => {
      if (pending) return;
      photoTicket++;
      cover = '';
      photo.value = '';
      loadingCover = false;
      save.disabled = false;
      setPreview();
    });
    const photoStatus = element('p', 'muted');
    photoStatus.setAttribute('role', 'status');
    function setPreview() {
      if (cover) preview.src = cover;
      else preview.removeAttribute('src');
      preview.hidden = !cover;
      removeCover.hidden = !cover;
      photoStatus.textContent = '';
    }
    photo.addEventListener('change', async () => {
      const file = photo.files[0];
      if (!file || pending) return;
      const ticket = ++photoTicket;
      loadingCover = true;
      save.disabled = true;
      photoStatus.textContent = '正在压缩封面…';
      showError();
      try {
        const result = await GaoMedia.photo(file);
        if (ticket === photoTicket) {
          cover = result;
          setPreview();
        }
      } catch (error) {
        if (ticket === photoTicket) showError(error.message);
      } finally {
        if (ticket === photoTicket) {
          loadingCover = false;
          save.disabled = false;
          photo.value = '';
          photoStatus.textContent = '';
        }
      }
    });
    setPreview();
    coverFields.append(field('封面图片', photo), preview, removeCover, photoStatus);

    function addRow(item, focus = false) {
      if (rows.children.length >= 100) return;
      const row = element('div', 'ingredient-fields');
      const name = input(item.name || '', { required: true, maxLength: 100, placeholder: '例如 番茄' });
      const amount = input(item.amount || '', { required: true, maxLength: 24, placeholder: '如 1/2' });
      const unit = input(item.unit || '', { required: true, maxLength: 24, placeholder: '如 g' });
      const remove = button('×', 'secondary narrow remove-ingredient', () => { row.remove(); add.disabled = false; });
      remove.setAttribute('aria-label', '移除此项食材');
      row.append(field('名称', name), field('用量', amount), field('单位', unit), remove);
      if (item.hint) row.append(element('p', 'muted ai-ingredient-hint', `原文 ${item.hint}`));
      rows.append(row);
      add.disabled = rows.children.length === 100;
      if (focus) name.focus();
    }
    for (const item of initial?.ingredients.length ? initial.ingredients : [{}]) addRow(item);
    const provenance = initial?.source;
    const sourceFields = element('div', 'form-basics ai-source-fields');
    const sourceLabel = input(provenance?.label || '', { maxLength: 160 });
    const sourceLink = input(provenance?.url || '', { type: 'url', maxLength: 2048 });
    if (provenance) sourceFields.append(field('来源名称', sourceLabel), field('来源链接', sourceLink));
    if (draft) body.append(element('p', 'muted', entry ? `保存将覆盖「${entry.title}」。请核对数值、单位和步骤后再保存。` : '请核对识别结果并补齐空白。保存后才会加入食谱库。'));
    let pasteInput;
    let nextPasteDraft;
    if (paste) {
      const importer = element('section', 'recipe-importer');
      pasteInput = Object.assign(element('textarea'), {
        rows: 7, maxLength: 60000, placeholder: '番茄炒蛋\n人数：2\n食材：\n番茄 300 g\n鸡蛋 3 个\n步骤：\n番茄切块，鸡蛋打散。',
      });
      const feedback = element('p', 'muted');
      feedback.setAttribute('role', 'status');
      const fileInput = input('', { type: 'file', accept: '.txt,.md,text/plain,text/markdown' });
      let fileTicket = 0;
      let drafts = [];
      let draftIndex = 0;
      pasteInput.addEventListener('input', () => { fileTicket++; });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files[0];
        if (!file) return;
        const ticket = ++fileTicket;
        fileInput.value = '';
        showError();
        feedback.textContent = '';
        try {
          if (!/\.(txt|md)$/i.test(file.name) || file.size > 240000) {
            throw new Error('请选择 240 KB 以内的 .txt 或 .md 食谱文件。');
          }
          const contents = GaoRecipes.decodeRecipeFile(await file.arrayBuffer());
          if (ticket === fileTicket) {
            pasteInput.value = contents;
            feedback.textContent = '已读取文件，可以修改文本或提取到表单。';
          }
        } catch (error) { if (ticket === fileTicket) showError(error.message); }
      });
      function fillPasteDraft() {
        const parsed = drafts[draftIndex];
        title.value = parsed.title;
        servings.value = parsed.servings || '2';
        tags.value = parsed.tags.join('、');
        tools.value = parsed.tools.join('、');
        minutes.value = parsed.minutes;
        difficulty.value = parsed.difficulty;
        steps.value = parsed.steps.join('\n');
        rows.replaceChildren();
        for (const item of parsed.ingredients.length ? parsed.ingredients : [{}]) addRow(item);
        const progress = drafts.length > 1 ? '第 ' + (draftIndex + 1) + ' / ' + drafts.length + ' 份。' : '';
        const review = parsed.unresolved.length ?
          '请确认 ' + parsed.unresolved.length + ' 行内容：' + parsed.unresolved.slice(0, 3).map((line) => line.slice(0, 70)).join('；') :
          '已填入表单，请检查后保存。';
        feedback.textContent = progress + review;
        save.textContent = draftIndex + 1 < drafts.length ? '保存并核对下一份' : '保存';
        title.focus();
      }
      const extract = button('提取到表单', 'secondary', () => {
        if (pending) return;
        fileTicket++;
        showError();
        feedback.textContent = '';
        try {
          if (!pasteInput.value.trim()) throw new Error('请先粘贴食谱文本。');
          drafts = GaoRecipes.parseRecipeDocuments(pasteInput.value);
          draftIndex = 0;
          if (drafts.length > 1) {
            pasteInput.readOnly = true;
            fileInput.disabled = true;
            extract.disabled = true;
          }
          fillPasteDraft();
        } catch (error) { showError(error.message); }
      });
      nextPasteDraft = () => {
        if (draftIndex + 1 >= drafts.length) return false;
        draftIndex++;
        photoTicket++;
        cover = '';
        photo.value = '';
        setPreview();
        fillPasteDraft();
        return true;
      };
      importer.append(field('粘贴食谱文本', pasteInput), field('打开本地文本（.txt 或 .md）', fileInput), extract, feedback);
      body.append(importer);
    }
    body.append(basics, metadata);
    if (provenance) body.append(sourceFields);
    body.append(element('h3', '', '食材'), rows, add, field('步骤', steps), coverFields);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (loadingCover || save.disabled) return;
      showError();
      try {
        const ingredients = [...rows.children].map((row) => {
          const [name, amount, unit] = Array.from(row.querySelectorAll('input'), (node) => node.value);
          return { name, amount, unit };
        });
        const next = core.recipe({ id: savedEntry?.id || id(), title: title.value, servings: servings.value,
          favorite: savedEntry?.favorite || false, tags: GaoRecipes.splitNames(tags.value), tools: GaoRecipes.splitNames(tools.value),
          minutes: minutes.value, difficulty: difficulty.value, cover, ingredients,
          source: provenance ? { kind: provenance.kind, label: sourceLabel.value, url: sourceLink.value } : undefined,
          steps: steps.value.split(/\r?\n/).filter((line) => line.trim()) });
        const recipes = savedEntry ? data.recipes.map((item) => item.id === next.id ? next : item) : [...data.recipes, next];
        save.disabled = true;
        if (await persist({ ...data, recipes }, '食谱已保存。', showError)) {
          selectedRecipe = next.id;
          previewServings = undefined;
          query = '';
          favorites = false;
          if (!nextPasteDraft?.()) {
            editor.close();
            if (draft) {
              onSaved?.();
              setPage('recipes');
              showNotice('食谱已保存。');
              return;
            }
          }
          render();
        }
      } catch (error) { showError(error.message); }
      finally { save.disabled = false; }
    });
    editor.showModal();
    (pasteInput || title).focus();
  }

  function editMeal(initial) {
    const { form, body, actions, save, showError } = editDialog(initial.id ? '编辑菜单' : '添加菜单');
    const date = input(initial.date || dayInWeek(), { type: 'date', min: core.firstDate, max: core.lastDate, required: true });
    const slot = element('select');
    for (const [key, label] of Object.entries(core.slots)) slot.add(new Option(label, key));
    slot.value = initial.slot || 'dinner';
    const recipe = element('select');
    for (const entry of data.recipes) recipe.add(new Option(entry.title, entry.id));
    recipe.value = initial.recipeId || data.recipes[0].id;
    const defaultServings = () => data.recipes.find((entry) => entry.id === recipe.value).servings;
    const servings = personInput(initial.servings || defaultServings());
    recipe.addEventListener('change', () => { servings.value = defaultServings(); });
    const included = input('', { type: 'checkbox', checked: initial.included ?? true });
    const note = element('label', 'include-meal');
    note.append(included, element('span', '', '选入本周采购单'));
    const grid = element('div', 'meal-fields');
    grid.append(field('日期', date), field('餐次', slot), field('食谱', recipe), field('人数', servings));
    body.append(grid, note);
    if (initial.id) {
      actions.prepend(button('开始烹饪', 'secondary', () => {
        if (pending) return;
        const saved = data.recipes.find((entry) => entry.id === initial.recipeId);
        editor.close();
        startCooking(saved, initial.servings);
      }));
      actions.prepend(button('移除菜单', 'danger', async () => {
        if (await persist({ ...data, meals: data.meals.filter((entry) => entry.id !== initial.id) }, '已移除菜单。', showError)) {
          editor.close();
          render();
        }
      }));
    }
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      showError();
      try {
        const next = core.meal({ id: initial.id || id(), date: date.value, slot: slot.value, recipeId: recipe.value,
          servings: servings.value, included: included.checked }, new Set(data.recipes.map((entry) => entry.id)));
        const meals = initial.id ? data.meals.map((entry) => entry.id === next.id ? next : entry) : [...data.meals, next];
        save.disabled = true;
        if (await persist({ ...data, meals }, '菜单已保存。', showError)) {
          week = core.weekStart(next.date);
          page = 'week';
          editor.close();
          render();
        }
      } catch (error) { showError(error.message); }
      finally { save.disabled = false; }
    });
    editor.showModal();
    (initial.id ? date : recipe).focus();
  }

  async function boot() {
    showNotice();
    try {
      native = native || await apiReady();
      const json = await native.load();
      data = json === null ? core.emptyLibrary() : core.parseLibrary(json);
      render();
    } catch (error) {
      data = undefined;
      showNotice(error.message, true);
      workspace.replaceChildren(empty('资料库未打开', '请检查资料目录和文件，再重新读取。', button('重新读取', 'secondary', boot)));
      render();
    }
  }

  byId('navigation').addEventListener('click', (event) => {
    const control = event.target.closest('[data-page]');
    if (control && data) setPage(control.dataset.page);
  });
  editor.addEventListener('cancel', (event) => { if (pending) event.preventDefault(); });
  render();
  boot();
})();
