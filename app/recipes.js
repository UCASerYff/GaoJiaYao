(function (root) {
  'use strict';

  const difficulties = Object.freeze({ easy: '简单', medium: '中等', advanced: '进阶' });
  const orders = Object.freeze({
    library: '默认顺序', title: '食谱名称', favorites: '收藏优先', time: '耗时最短', recent: '最近烹饪', frequent: '烹饪次数',
  });
  const sectionLabel = '(食材(?:清单)?|用料|材料|(?:烹饪)?步骤|做法|制作方法)';
  const sectionHeading = new RegExp('^' + sectionLabel + '\\s*(?:[:：]\\s*(.*))?$');
  const hasRecipeSection = new RegExp('^[ \\t]*(?:#{1,6}[ \\t]+)?' + sectionLabel + '[ \\t]*(?:[:：].*)?$', 'm');

  function splitNames(value) {
    return value.split(/[、,，;；\n]+/).map((item) => item.trim()).filter(Boolean);
  }

  function decodeRecipeFile(buffer) {
    const bytes = new Uint8Array(buffer);
    if (bytes.length > 240000) throw new Error('食谱文本文件超过可导入的大小。');
    let source;
    try {
      if (bytes[0] === 0xff && bytes[1] === 0xfe) source = new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
      else if (bytes[0] === 0xfe && bytes[1] === 0xff) source = new TextDecoder('utf-16be', { fatal: true }).decode(bytes);
      else {
        try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
        catch { source = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
      }
    } catch { throw new Error('无法读取食谱文本文件，请用 UTF-8 编码保存后重试。'); }
    if (source.length > 60000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(source)) {
      throw new Error('请选择最多 60,000 个字的纯文本食谱。');
    }
    return source.replace(/\r\n?/g, '\n');
  }

  function orderRecipes(entries, order, cookLogs = []) {
    if (order === 'library') return entries;
    const stats = new Map();
    for (const log of cookLogs) {
      const item = stats.get(log.recipeId) || { date: '', count: 0 };
      item.count++;
      if (log.date > item.date) item.date = log.date;
      stats.set(log.recipeId, item);
    }
    const byTitle = (left, right) => left.title.localeCompare(right.title, 'zh-CN', { numeric: true });
    const compare = {
      title: byTitle,
      favorites: (left, right) => Number(right.favorite) - Number(left.favorite) || byTitle(left, right),
      time: (left, right) => (left.minutes ?? Infinity) - (right.minutes ?? Infinity) || byTitle(left, right),
      recent: (left, right) => (stats.get(right.id)?.date || '').localeCompare(stats.get(left.id)?.date || '') || byTitle(left, right),
      frequent: (left, right) => (stats.get(right.id)?.count || 0) - (stats.get(left.id)?.count || 0) || byTitle(left, right),
    };
    return [...entries].sort(compare[order] || byTitle);
  }

  function pasteIngredient(line) {
    const number = '(?:(?:[0-9０-９]+\\s+)?[0-9０-９]+\\s*[/⁄／]\\s*[0-9０-９]+|[0-9０-９]*[¼½¾⅐-⅞]|[0-9０-９]*[.．][0-9０-９]+|[0-9０-９]+)';
    const unit = '(?:千克|公斤|毫升|大勺|小勺|汤匙|茶匙|kg|ml|tbsp|tsp|oz|lb|g|l|克|升|斤|两|个|只|颗|根|片|块|把|撮|勺|袋|杯|瓶|枚|条)';
    const range = number + '(?:\\s*' + unit + ')?\\s*[-‐‑‒–—−－~～〜至到]\\s*' + number;
    const ranged = (name, unit) => ({ name: name.trim(), amount: '', unit, hint: line });
    const columns = line.split(/[|｜\t]/).map((part) => part.trim());
    if (columns.length === 3 && columns.every(Boolean)) {
      const [name, amount, unit] = columns;
      if (new RegExp('^' + range + '$', 'i').test(amount)) return ranged(name, unit);
      return { name, amount, unit };
    }
    const rangeFirst = new RegExp('^' + range + '\\s*(' + unit + ')(?:\\s+|(?=[\\u3400-\\u9fff]))(.+)$', 'i').exec(line);
    if (rangeFirst) return ranged(rangeFirst[2], rangeFirst[1]);
    const rangeLast = new RegExp('^(.+?)\\s*[:：]?\\s*' + range + '(?:\\s*(' + unit + ')|\\s+(\\S+))$', 'i').exec(line);
    if (rangeLast) return ranged(rangeLast[1], rangeLast[2] || rangeLast[3]);
    const nameFirst = new RegExp('^(.+?)\\s*[:：]?\\s*(' + number + ')\\s*(' + unit + ')$', 'i').exec(line);
    if (nameFirst) return { name: nameFirst[1].replace(/[:：]\s*$/, '').trim(), amount: nameFirst[2], unit: nameFirst[3] };
    const amountFirst = new RegExp('^(' + number + ')\\s*(' + unit + ')(?:\\s+|(?=[\\u3400-\\u9fff]))(.+)$', 'i').exec(line);
    if (amountFirst) return { name: amountFirst[3], amount: amountFirst[1], unit: amountFirst[2] };
    const spaces = new RegExp('^(.+?)\\s+(' + number + ')\\s+(\\S+)$').exec(line);
    if (spaces) return { name: spaces[1], amount: spaces[2], unit: spaces[3] };
    const unmeasured = /^(.+?)\s*(?:[:：]\s*)?(?:适量|少许|酌量|若干)$/.exec(line);
    return { name: unmeasured ? unmeasured[1] : line, amount: '', unit: '' };
  }

  function parseSingleRecipe(value) {
    const result = { title: '', servings: '', tags: [], tools: [], difficulty: '', minutes: '',
      ingredients: [], steps: [], unresolved: [] };
    const unescape = (text) => text.replace(/\\([\\*#_[\]<>\x60])/g, '$1');
    let section = '';
    for (const source of value.split(/\r\n?|\n/)) {
      const line = source.trim().replace(/^#{1,6}\s+/, '')
        .replace(/^(?:[-*+•]\s+|\d+(?:\.(?=\D)|[、)）])\s*)/, '').trim();
      if (!line || /^-{3,}$/.test(line)) continue;
      const field = /^(?:(?:食谱)?(?:名称|菜名)|(?:原食谱)?人数|份量|分量|标签|难度|耗时|时间|器具|厨具)\s*[:：]/.exec(line);
      if (field) {
        const name = field[0].slice(0, -1).trim();
        const body = unescape(line.slice(field[0].length).trim());
        if (name.endsWith('名称') || name.endsWith('菜名')) result.title = body;
        else if (/人数|量/.test(name)) {
          const count = /^\s*(\d+)\s*(?:人份?|份)?$/.exec(body.normalize('NFKC'));
          if (count) result.servings = count[1]; else result.unresolved.push(line);
        } else if (name === '标签') result.tags = splitNames(body);
        else if (name === '器具' || name === '厨具') result.tools = splitNames(body);
        else if (name === '难度') {
          result.difficulty = Object.keys(difficulties).find((key) => key === body || difficulties[key] === body) || '';
          if (!result.difficulty) result.unresolved.push(line);
        } else {
          const duration = /^(?:(\d+)\s*(?:小时|h))?\s*(?:(\d+)\s*(?:分钟|分|min)?)?$/i.exec(body.normalize('NFKC'));
          if (duration && (duration[1] || duration[2])) result.minutes = String(60 * Number(duration[1] || 0) + Number(duration[2] || 0));
          else result.unresolved.push(line);
        }
        continue;
      }
      const heading = sectionHeading.exec(line);
      if (heading) section = /食材|用料|材料/.test(heading[1]) ? 'ingredients' : 'steps';
      const content = unescape(heading ? heading[2] || '' : line);
      if (!content) continue;
      if (section === 'ingredients') {
        const row = pasteIngredient(content);
        result.ingredients.push(row);
        if (!row.amount) result.unresolved.push(line);
      } else if (section === 'steps') result.steps.push(content);
      else if (!result.title) result.title = content;
      else result.unresolved.push(line);
    }
    if (result.ingredients.length > 100 || result.steps.length > 100) {
      throw new Error('每份食谱最多填写 100 种食材和 100 个步骤。');
    }
    return result;
  }

  function parseRecipeDocuments(value) {
    if (value.length > 60000) throw new Error('粘贴文本最多可填 60,000 个字。');
    const documents = [];
    let current = '';
    for (const part of value.replace(/\r\n?/g, '\n').split(/(?=^[ \t]*#[ \t]+\S)/m)) {
      const heading = /^[ \t]*#[ \t]+(.+)$/.exec(part.split('\n', 1)[0])?.[1].trim();
      const divider = /(?:^|\n)[ \t]*-{3,}[ \t]*\n[ \t\n]*$/.test(current);
      if (current.trim() && heading && !sectionHeading.test(heading) &&
          (divider || hasRecipeSection.test(current) && hasRecipeSection.test(part))) {
        documents.push(current);
        current = '';
      }
      current += part;
    }
    documents.push(current);
    return documents.map(parseSingleRecipe);
  }

  function parseRecipeText(value) {
    const documents = parseRecipeDocuments(value);
    if (documents.length !== 1) throw new Error('检测到多份食谱。请在粘贴导入中逐份核对。');
    return documents[0];
  }

  function makeMarkdown(entries) {
    const escape = (text) => text.replace(/\s*\r?\n\s*/g, ' ').replace(/[\\*#_[\]<>\x60]/g, '\\$&');
    return entries.map((entry) => {
      const lines = ['# ' + escape(entry.title), '', '人数：' + entry.servings + ' 人份'];
      if (entry.minutes) lines.push('耗时：' + entry.minutes + ' 分钟');
      if (entry.difficulty) lines.push('难度：' + difficulties[entry.difficulty]);
      if (entry.tags?.length) lines.push('标签：' + entry.tags.map(escape).join('、'));
      if (entry.tools?.length) lines.push('器具：' + entry.tools.map(escape).join('、'));
      if (entry.source) lines.push('来源：' + [entry.source.label, entry.source.url].filter(Boolean).map(escape).join(' · '));
      lines.push('', '## 食材', '');
      for (const item of entry.ingredients) {
        lines.push('- ' + [item.name, item.amount, item.unit].map(escape).join(' '));
      }
      lines.push('', '## 步骤', '');
      entry.steps.forEach((step, index) => lines.push((index + 1) + '. ' + escape(step)));
      return lines.join('\n');
    }).join('\n\n---\n\n');
  }

  const recipes = { difficulties, orders, splitNames, decodeRecipeFile, orderRecipes, parseRecipeDocuments, parseRecipeText, makeMarkdown };
  if (typeof module !== 'undefined' && module.exports) module.exports = recipes;
  else root.GaoRecipes = Object.freeze(recipes);
})(globalThis);
