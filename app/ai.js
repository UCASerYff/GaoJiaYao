(function (root) {
  'use strict';

  const defaultModel = 'gpt-5.4-mini';
  const textLimit = 60000;
  const sourceKinds = Object.freeze({ page: '公开网页', image: '图片', video: '视频', text: '文字或字幕' });
  const mediaTypes = /^(?:image\/(?:jpeg|png|webp)|video\/(?:mp4|webm|quicktime))$/i;
  const webVttSignature = /^\uFEFF?WEBVTT(?:[ \t\r\n]|$)/;

  function modelId(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(name)) throw new Error('请输入有效的 OpenAI 模型 ID。');
    return name;
  }

  function webURL(value, base) {
    if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f\\]/.test(value.trim())) {
      throw new Error('请输入完整的公开 HTTP 或 HTTPS 链接。');
    }
    let url;
    try { url = base ? new URL(value.trim(), base) : new URL(value.trim()); }
    catch { throw new Error('请输入完整的公开 HTTP 或 HTTPS 链接。'); }
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.port ||
        /(^|\.)(localhost|local|internal|home|test|invalid)$/.test(url.hostname.replace(/\.$/, ''))) {
      throw new Error('请使用公开的标准 HTTP 或 HTTPS 链接。');
    }
    url.hash = '';
    return url;
  }

  function clean(value, limit) {
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, limit);
  }

  function source(value) {
    if (value == null) return undefined;
    if (typeof value !== 'object' || !Object.hasOwn(sourceKinds, value.kind) || typeof value.label !== 'string') {
      throw new Error('食谱来源不完整。');
    }
    let url = '';
    if (value.url) {
      const parsed = webURL(value.url);
      parsed.search = '';
      url = parsed.href;
    }
    return { kind: value.kind, label: clean(value.label, 160), url };
  }

  function emptyDraft(provenance) {
    return { title: '', servings: null, minutes: null, ingredients: [], steps: [], source: provenance };
  }

  function supportedText(value, limit) {
    if (value === null) return '';
    if (typeof value !== 'string') throw new Error('AI 返回的文字字段格式不正确。');
    return clean(value, limit);
  }

  function supportedNumber(value, max) {
    if (value === null) return null;
    if (!Number.isInteger(value) || value < 1 || value > max) throw new Error('AI 返回的份数或耗时格式不正确。');
    return value;
  }

  function draftFromModel(json, provenance) {
    let data;
    try {
      if (typeof json !== 'string' || json.length > 350000) throw new Error();
      data = JSON.parse(json);
    } catch { throw new Error('AI 未返回有效的食谱 JSON，请更换模型或调整输入后重试。'); }
    if (!data || Array.isArray(data) || !Array.isArray(data.ingredients) || data.ingredients.length > 100 ||
        !Array.isArray(data.steps) || data.steps.length > 100) throw new Error('AI 返回的食材或步骤不符合食谱格式。');
    const result = {
      title: supportedText(data.title, 100), servings: supportedNumber(data.servings, 100),
      minutes: supportedNumber(data.minutes, 1440),
      ingredients: data.ingredients.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('AI 返回的食材记录格式不正确。');
        return { name: supportedText(item.name, 100), amount: supportedText(item.amount, 24), unit: supportedText(item.unit, 24) };
      }).filter((item) => item.name || item.amount || item.unit),
      steps: data.steps.map((entry) => {
        if (typeof entry !== 'string') throw new Error('AI 返回的步骤格式不正确。');
        return clean(entry, 2000).replace(/\s*\r?\n\s*/g, ' ');
      }).filter(Boolean),
      source: provenance,
    };
    if (!result.title && !result.ingredients.length && !result.steps.length) throw new Error('输入中没识别到菜谱，请补充文字、字幕或更清晰的截图。');
    return result;
  }

  function htmlText(value) {
    if (typeof value !== 'string') return '';
    if (!/[<&]/.test(value)) return clean(value, textLimit);
    const template = document.createElement('template');
    template.innerHTML = value;
    for (const item of template.content.querySelectorAll('script,style,noscript,template')) item.remove();
    return clean(template.content.textContent, textLimit);
  }

  function nodes(value, types) {
    const matches = [];
    const stack = [value];
    while (stack.length && matches.length < 30) {
      const item = stack.pop();
      if (!item || typeof item !== 'object') continue;
      if (Array.isArray(item)) {
        for (let i = item.length - 1; i >= 0; i--) stack.push(item[i]);
        continue;
      }
      for (const type of [item['@type']].flat()) {
        if (typeof type === 'string' && types.includes(type.split(/[\/#]/).at(-1))) {
          matches.push({ type: type.split(/[\/#]/).at(-1), item });
          break;
        }
      }
      for (const key of ['@graph', 'mainEntity', 'hasPart', 'itemListElement', 'item', 'video', 'subjectOf']) {
        if (item[key]) stack.push(item[key]);
      }
    }
    return matches;
  }

  function whole(value, max) {
    const found = /^(\d{1,4})(?:\s*(?:人份|份|人|servings?))?$/i.exec(String(value ?? '').trim());
    const count = found ? Number(found[1]) : 0;
    return count >= 1 && count <= max ? count : null;
  }

  function minutesFromDuration(value) {
    if (typeof value !== 'string') return null;
    const fields = /^PT(?:(\d{1,3})H)?(?:(\d{1,4})M)?(?:(\d{1,4})S)?$/i.exec(value);
    if (!fields) return null;
    const total = Number(fields[1] || 0) * 60 + Number(fields[2] || 0) + Math.ceil(Number(fields[3] || 0) / 60);
    return whole(total, 1440);
  }

  function instructionStrings(value) {
    const result = [];
    const walk = (entry, depth) => {
      if (depth > 10 || result.length >= 100) return;
      if (typeof entry === 'string') {
        const lines = htmlText(entry).split(/\r?\n/).map((line) => clean(line, 2000)).filter(Boolean);
        result.push(...lines.slice(0, 100 - result.length));
      } else if (Array.isArray(entry)) {
        for (const row of entry) walk(row, depth + 1);
      } else if (entry && typeof entry === 'object') {
        if (entry.itemListElement || entry.steps) walk(entry.itemListElement || entry.steps, depth + 1);
        else if (entry.text || entry.name) walk(entry.text || entry.name, depth + 1);
      }
    };
    walk(value, 0);
    return result;
  }

  function mappedRecipe(value, provenance, parseText) {
    const draft = emptyDraft(provenance);
    draft.title = clean(htmlText(value.name), 100);
    draft.servings = whole(Array.isArray(value.recipeYield) ? value.recipeYield[0] : value.recipeYield, 100);
    draft.minutes = minutesFromDuration(value.totalTime);
    if (draft.minutes === null) {
      const prep = minutesFromDuration(value.prepTime);
      const cook = minutesFromDuration(value.cookTime);
      if (prep !== null && cook !== null) draft.minutes = whole(prep + cook, 1440);
    }
    const original = Array.isArray(value.recipeIngredient) ? value.recipeIngredient.slice(0, 100)
      .map(htmlText).filter(Boolean) : [];
    draft.ingredients = original.map((line) => {
      const result = parseText(`食谱\n食材：\n${line}`);
      const parsed = result.ingredients[0];
      return parsed ? { ...parsed, hint: clean(line, 160) } : { name: '', amount: '', unit: '', hint: clean(line, 160) };
    });
    draft.steps = instructionStrings(value.recipeInstructions);
    return { draft, text: [draft.title, '网页标注的原始食材', ...original, '网页标注的原始步骤', ...draft.steps].join('\n') };
  }

  function assetURL(raw, base) {
    try { return webURL(raw, base).href; } catch { return ''; }
  }

  function inspectHTML(markup, provenance, parseText) {
    const template = document.createElement('template');
    template.innerHTML = markup;
    const doc = template.content;
    const facts = [];
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try { facts.push(...nodes(JSON.parse(script.textContent), ['Recipe', 'VideoObject'])); } catch { /* Other sources remain available. */ }
    }
    const recipe = facts.filter(({ type }) => type === 'Recipe').map(({ item }) => mappedRecipe(item, provenance, parseText))
      .find(({ draft }) => draft.ingredients.length || draft.steps.length);
    const movie = facts.find(({ type }) => type === 'VideoObject')?.item;
    const track = doc.querySelector('video track[src][kind="captions"],video track[src][kind="subtitles"],video track[src]:not([kind])');
    const playable = doc.querySelector('video[src],video source[src]');
    const subtitle = assetURL(track?.getAttribute('src'), provenance.url);
    const video = assetURL(playable?.getAttribute('src') || movie?.contentUrl, provenance.url);
    const transcript = htmlText(movie?.transcript);
    for (const element of doc.querySelectorAll('script,style,noscript,iframe,template,svg,form,nav,footer')) element.remove();
    const main = doc.querySelector('main,article,[role="main"]') || doc;
    const body = clean(main.textContent.replace(/\s+/g, ' '), textLimit);
    return { draft: recipe?.draft, text: clean([recipe?.text, transcript, body].filter(Boolean).join('\n\n'), textLimit), subtitle, video };
  }

  function captionText(value) {
    const normalized = value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const webVtt = webVttSignature.test(normalized);
    const timing = /^(?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3}[ \t]+-->[ \t]+(?:\d{2,}:)?\d{2}:\d{2}[.,]\d{3}(?:[ \t]+.*)?$/;
    const cues = [];
    let timed = false;
    for (const [index, block] of normalized.split(/\n(?:[ \t]*\n)+/).entries()) {
      const lines = block.split('\n');
      const first = lines[0].trim();
      if ((webVtt && index === 0) || /^NOTE(?:[ \t]|$)/.test(first)) continue;
      const timingLine = lines.slice(0, 2).findIndex((line) => timing.test(line.trim()));
      if (timingLine === -1) continue;
      timed = true;
      for (const line of lines.slice(timingLine + 1)) cues.push(line);
    }
    const lines = webVtt || timed ? cues : normalized.split('\n');
    return clean(lines.map((line) => htmlText(line.trim())).filter(Boolean).join('\n'), textLimit);
  }

  function remoteFile(result) {
    if (typeof result.base64 !== 'string' || result.base64.length > 42 * 1024 * 1024) throw new Error('公开媒体超过可读取大小。');
    const binary = atob(result.base64);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new File([bytes], '公开媒体', { type: result.mime });
  }

  function videoEvent(video, name, operation) {
    return new Promise((resolve, reject) => {
      const end = (error) => {
        clearTimeout(timer);
        video.removeEventListener(name, done);
        video.removeEventListener('error', failed);
        if (error) reject(error);
        else resolve();
      };
      const done = () => end();
      const failed = () => end(new Error('无法读取该视频编码。可改用 MP4、截图或字幕。'));
      const timer = setTimeout(() => end(new Error('读取视频画面超时。可改用截图或字幕。')), 5000);
      video.addEventListener(name, done, { once: true });
      video.addEventListener('error', failed, { once: true });
      try { operation(); } catch { failed(); }
    });
  }

  async function videoFrames(file, media) {
    if (file.size > 60 * 1024 * 1024) throw new Error('本地视频请控制在 60 MB 以内，也可提供截图或字幕。');
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    try {
      await videoEvent(video, 'loadeddata', () => { video.src = url; video.load(); });
      if (!video.videoWidth || !Number.isFinite(video.duration) || video.duration <= 0 || video.duration > 1200) {
        throw new Error('请选择最长 20 分钟、可在本机解码的视频。');
      }
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d');
      const frames = [];
      for (const at of [0.08, 0.25, 0.48, 0.7, 0.9]) {
        const time = video.duration * at;
        if (Math.abs(video.currentTime - time) > 0.02) await videoEvent(video, 'seeked', () => { video.currentTime = time; });
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const jpeg = media.validatePhoto(canvas.toDataURL('image/jpeg', 0.76));
        if (!frames.includes(jpeg)) frames.push(jpeg);
      }
      if (!frames.length) throw new Error('未能抽取视频画面。请尝试上传截图。');
      return frames;
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  async function prepare(input, dependencies) {
    const { api, media, parseText, decodeFile } = dependencies;
    const supplemental = clean(input.text, textLimit);
    let provenance = source({ kind: 'text', label: '用户提供的文字或字幕' });
    let images = [];
    let observed = '';
    let draft;
    let message = '';
    if (input.url && input.file) throw new Error('请每次只提供一个链接或本地文件，可同时补充文字。');
    async function useMedia(file, originalKind) {
      if (!mediaTypes.test(file.type)) throw new Error('请选择 JPG、PNG、WebP 图片，或 MP4、WebM、MOV 视频。');
      if (file.type.startsWith('image/')) images = [await media.photo(file)];
      else images = await videoFrames(file, media);
      if (originalKind === 'video') message = '将只发送代表帧及下面预览的文字，视频和声音不上传。';
    }
    if (input.file) {
      const file = input.file;
      if (/\.(?:txt|md|srt|vtt)$/i.test(file.name)) {
        observed = decodeFile(await file.arrayBuffer());
        if (/\.(?:srt|vtt)$/i.test(file.name)) observed = captionText(observed);
        provenance = source({ kind: 'text', label: file.name });
      } else {
        const recognized = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
          mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }[file.name.split('.').at(-1).toLowerCase()];
        const typed = mediaTypes.test(file.type) || !recognized ? file : new File([file], file.name, { type: recognized });
        const kind = typed.type.startsWith('video/') ? 'video' : 'image';
        provenance = source({ kind, label: file.name });
        try { await useMedia(typed, kind); }
        catch (error) {
          if (!supplemental || kind !== 'video') throw error;
          message = '视频画面无法解码，将只发送下面预览的字幕或文字。';
        }
      }
    } else if (input.url) {
      const url = webURL(input.url);
      const result = await api.aiFetch(url.href);
      const mime = result?.mime;
      const fetched = webURL(result?.url);
      const kind = mime?.startsWith('video/') ? 'video' : mime?.startsWith('image/') ? 'image' : 'page';
      provenance = source({ kind, label: fetched.hostname, url: fetched.href });
      if (mediaTypes.test(mime || '')) await useMedia(remoteFile(result), kind);
      else if (mime === 'text/html' || mime === 'application/xhtml+xml') {
        if (typeof result.text !== 'string' || result.text.length > 3 * 1024 * 1024) throw new Error('网页内容过大或无法阅读。请改用文字或截图。');
        const found = inspectHTML(result.text, { ...provenance, url: fetched.href }, parseText);
        observed = found.text;
        draft = found.draft;
        if (draft) draft.source = provenance;
        if (!draft && found.subtitle) {
          try {
            const response = await api.aiFetch(found.subtitle);
            if (['text/vtt', 'text/plain', 'application/x-subrip', 'application/srt', 'text/srt'].includes(response.mime) && typeof response.text === 'string') {
              const captions = captionText(response.text);
              if (captions) observed = `${captions}\n\n${observed}`;
            }
          } catch { message = '公开字幕未能读取，可补充字幕文本或截图。'; }
        }
        if (!draft && found.video) {
          try {
            const response = await api.aiFetch(found.video);
            if (response.mime.startsWith('video/')) await useMedia(remoteFile(response), 'video');
          } catch { message ||= '公开视频画面未能读取，可补充本地文件或截图。'; }
        }
      } else if (typeof result.text === 'string') {
        const isCaption = mime !== 'text/plain' || /\.(?:srt|vtt)$/i.test(fetched.pathname) || webVttSignature.test(result.text);
        observed = isCaption ? captionText(result.text) : clean(result.text, textLimit);
      } else throw new Error('此链接未提供可读取的公开网页、字幕或视频文件。');
    }
    const text = clean([supplemental, observed].filter(Boolean).join('\n\n'), textLimit);
    if (!images.length && !draft && !text) throw new Error('未找到可用内容。可补充文字、字幕、截图或本地视频。');
    return { source: provenance, text, images, direct: draft, message };
  }

  function createState() {
    let input = Object.freeze({ url: '', file: undefined, text: '' });
    let prepared;
    let result;
    let operation;
    let feedback = '';
    let redraw;

    const notify = () => redraw?.();
    function setInput(next) {
      if (input.url === next.url && input.file === next.file && input.text === next.text) return;
      input = Object.freeze(next);
      prepared = undefined;
      result = undefined;
      operation = undefined;
      feedback = '';
      notify();
    }

    async function run(pending, success, perform, finish) {
      const ticket = {};
      operation = ticket;
      feedback = pending;
      notify();
      try {
        const value = await perform();
        if (operation !== ticket) return;
        finish(value);
        feedback = success;
      } catch (error) {
        if (operation === ticket) feedback = error.message;
      } finally {
        if (operation === ticket) {
          operation = undefined;
          notify();
        }
      }
    }

    return {
      get current() { return { input, prepared, result, busy: Boolean(operation), feedback }; },
      subscribe(listener) { redraw = listener; notify(); },
      setURL(url) { setInput({ ...input, url, file: url.trim() ? undefined : input.file }); },
      setFile(file) { setInput({ ...input, file, url: file ? '' : input.url }); },
      setText(text) { setInput({ ...input, text }); },
      prepare(dependencies) {
        if (operation) return;
        const submittedInput = { ...input, url: input.url.trim() };
        prepared = undefined;
        result = undefined;
        return run('正在读取来源…', '来源已准备，可查看下面的内容。', () => prepare(submittedInput, dependencies), (value) => {
          prepared = Object.freeze({ ...value, images: Object.freeze(value.images) });
        });
      },
      extract(api, model, preview) {
        if (operation || !preview || prepared !== preview) return;
        const request = { model, text: preview.text, images: preview.images };
        result = undefined;
        return run('OpenAI 正在识别…', '已识别，请打开草稿核对。',
          async () => draftFromModel(await api.aiExtract(request), preview.source), (draft) => { result = draft; });
      },
      consume(preview, draft) {
        if (operation || !preview || !draft || prepared !== preview || (draft !== result && draft !== preview.direct)) return;
        prepared = undefined;
        result = undefined;
        feedback = '已保存到食谱库。';
        notify();
      },
    };
  }

  function render(ctx, state) {
    const { element, button, field, input, workspace, api } = ctx;
    if (!api?.aiStatus) {
      workspace.replaceChildren(ctx.empty('AI 服务连接不可用', '请从正式的桌面应用打开 AI 导入。'));
      return;
    }
    const layout = element('div', 'ai-layout');
    const setting = element('section', 'ai-card');
    const sourcePanel = element('section', 'ai-card');
    const output = element('section', 'ai-card ai-output');
    output.hidden = true;
    layout.append(setting, sourcePanel, output);
    workspace.replaceChildren(layout);
    let configured = false;
    let currentModel = ctx.data.aiModel;
    let credentialVersion = 0;

    const password = input('', { type: 'password', maxLength: 512, autocomplete: 'off', placeholder: '输入你自己的 OpenAI API Key', spellcheck: false });
    const model = input(currentModel, { maxLength: 100, spellcheck: false, autocomplete: 'off' });
    const credential = element('p', 'muted ai-key-status', '正在读取本机凭据状态…');
    const settingsFeedback = element('p', 'ai-feedback');
    settingsFeedback.setAttribute('role', 'status');
    const remove = button('删除密钥', 'secondary', async () => {
      credentialVersion++;
      remove.disabled = true;
      try { updateCredential(await api.aiDeleteKey()); settingsFeedback.textContent = '已删除本机密钥。'; }
      catch (error) { settingsFeedback.textContent = error.message; remove.disabled = !configured; }
    });
    const save = button('保存设置', 'secondary', async () => {
      const key = password.value.trim();
      password.value = '';
      save.disabled = true;
      settingsFeedback.textContent = '';
      try {
        const name = modelId(model.value);
        if (key) {
          credentialVersion++;
          updateCredential(await api.aiSetKey(key));
          settingsFeedback.textContent = '本机密钥已保存。';
        }
        if (name !== currentModel) {
          if (!await ctx.persist({ ...ctx.data, aiModel: name }, '', (message) => { settingsFeedback.textContent = message; })) return;
          currentModel = name;
          drawPreview();
        }
        settingsFeedback.textContent = 'AI 设置已保存。';
      } catch (error) { settingsFeedback.textContent = error.message; }
      finally { save.disabled = false; }
    });
    function updateCredential(state) {
      configured = state.configured === true;
      credential.textContent = configured ? '已保存密钥 ••••••••' : '尚未保存密钥';
      remove.disabled = !configured;
      drawPreview();
    }
    remove.disabled = true;
    const settingsActions = element('div', 'ai-actions');
    settingsActions.append(save, remove);
    setting.append(element('h2', '', 'OpenAI API 设置'), credential, field('API Key', password), field('模型 ID', model),
      element('p', 'muted', '文字需要支持 JSON 输出的模型。识别图片和视频画面还需支持视觉输入。'), settingsActions, settingsFeedback);

    const link = input('', { type: 'url', maxLength: 2048, placeholder: 'https://', spellcheck: false });
    const file = input('', { type: 'file', accept: 'image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov,.mp4,.webm,.txt,.md,.srt,.vtt' });
    const notes = Object.assign(element('textarea'), { rows: 4, maxLength: textLimit, placeholder: '可粘贴菜谱正文或视频字幕' });
    const feedback = element('p', 'ai-feedback');
    feedback.setAttribute('role', 'status');
    const selectedFile = element('span', 'muted');
    const clearFile = button('清除已选文件', 'secondary', () => state.setFile(undefined));
    const selected = element('div', 'ai-actions');
    selected.append(selectedFile, clearFile);
    const inspect = button('准备导入内容', 'primary', () => state.prepare({
      api, media: root.GaoMedia, parseText: root.GaoRecipes.parseRecipeText, decodeFile: root.GaoRecipes.decodeRecipeFile,
    }));
    link.addEventListener('input', () => state.setURL(link.value));
    notes.addEventListener('input', () => state.setText(notes.value));
    const chooseFile = () => {
      const chosen = file.files[0];
      if (!chosen) return;
      state.setFile(chosen);
    };
    file.addEventListener('input', chooseFile);
    file.addEventListener('change', chooseFile);
    sourcePanel.append(element('h2', '', '来源'), field('公开菜谱或视频链接', link), field('本地图片、视频或字幕', file),
      selected, field('补充文字', notes), element('p', 'muted', '准备链接时会访问该公开来源。内容在你点击发送后才会交给 OpenAI。'), inspect, feedback);

    function draftActions(preview, value, label, busy) {
      const open = (targetId) => {
        const current = state.current;
        if (!layout.isConnected || current.busy || current.prepared !== preview ||
            (value !== current.result && value !== current.prepared.direct)) return;
        ctx.openRecipeDraft(value, targetId, () => state.consume(preview, value));
      };
      const controls = element('div', 'ai-actions');
      const create = button(label, 'primary', () => open());
      create.disabled = busy;
      controls.append(create);
      if (ctx.data.recipes.length) {
        const target = element('select');
        target.add(new Option('选择要覆盖的现有食谱', ''));
        for (const item of ctx.data.recipes) target.add(new Option(item.title, item.id));
        const replace = button('打开覆盖草稿', 'secondary', () => open(target.value));
        replace.disabled = true;
        target.disabled = busy;
        target.addEventListener('change', () => { replace.disabled = busy || !target.value; });
        controls.append(field('现有食谱', target), replace);
      }
      return controls;
    }

    function drawPreview() {
      if (!layout.isConnected) return;
      const { input: currentInput, prepared, result, busy, feedback: message } = state.current;
      if (link.value !== currentInput.url) link.value = currentInput.url;
      if (notes.value !== currentInput.text) notes.value = currentInput.text;
      if (file.files.length && file.files[0] !== currentInput.file) file.value = '';
      selected.hidden = !currentInput.file;
      selectedFile.textContent = currentInput.file?.name || '';
      inspect.disabled = busy;
      feedback.textContent = message;
      output.replaceChildren();
      output.hidden = !prepared;
      if (!prepared) return;
      output.append(element('h2', '', '提交前预览'));
      output.append(element('p', 'ai-destination', `接收服务 OpenAI API · 模型 ${currentModel}`));
      output.append(element('p', 'muted', `${sourceKinds[prepared.source.kind]} · ${prepared.source.label}`));
      if (prepared.message) output.append(element('p', 'muted', prepared.message));
      if (prepared.direct) {
        output.append(element('p', '', '此网页标注了 Recipe 数据，可直接填入草稿。'), draftActions(prepared, prepared.direct, '直接用网页数据填入', busy));
      }
      if (prepared.text) {
        const display = Object.assign(element('textarea'), { value: prepared.text, readOnly: true, rows: 5 });
        output.append(field('将发送的文字', display));
      }
      if (prepared.images.length) {
        const images = element('div', 'ai-frames');
        prepared.images.forEach((image, index) => {
          const preview = element('img');
          preview.src = image;
          preview.alt = `准备发送的画面 ${index + 1}`;
          images.append(preview);
        });
        output.append(element('p', '', `将发送 ${prepared.images.length} 张压缩图片`), images);
      }
      const send = button('发送给 OpenAI 并识别', 'primary', () => {
        if (layout.isConnected && configured) return state.extract(api, currentModel, prepared);
      });
      send.disabled = busy || !configured;
      output.append(send);
      if (!configured) output.append(element('p', 'muted', '设置 API Key 后可发送给 OpenAI。'));
      if (result) output.append(element('h3', '', result.title || '还需填写食谱名称'), draftActions(prepared, result, '打开新食谱草稿', busy));
    }
    state.subscribe(drawPreview);
    const initialVersion = credentialVersion;
    api.aiStatus().then((state) => { if (credentialVersion === initialVersion) updateCredential(state); },
      (error) => { if (credentialVersion === initialVersion) credential.textContent = error.message; });
  }

  const ai = { defaultModel, modelId, webURL, source, draftFromModel, nodes, minutesFromDuration, inspectHTML, captionText, prepare, videoFrames, createState, render };
  if (typeof module !== 'undefined' && module.exports) module.exports = ai;
  else root.GaoAI = Object.freeze(ai);
})(globalThis);
