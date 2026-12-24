/* ============================================================
   50-loading.js — loading, autosave, drafts, export
   ============================================================ */
state.loadToken = 0;

/* ---------- autosave ---------- */
function checkAutoSaveAvailable() {
  try {
    const k = 'mc-skin-studio:probe';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    state.autoSaveEnabled = true;
  } catch (err) {
    state.autoSaveEnabled = false;
  }
  return state.autoSaveEnabled;
}

function scheduleAutoSave() {
  if (!state.loaded || !state.autoSaveEnabled || !state.dirty) return;
  clearTimeout(state.saveTimer);
  setSaveState('saving', '正在保存…');
  state.saveTimer = setTimeout(() => {
    state.saveTimer = null;
    flushAutoSave();
  }, 360);
}

function flushAutoSave(force = false) {
  if (state.saveTimer) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
  }
  if (!state.loaded) return false;
  if (!state.autoSaveEnabled) {
    setSaveState('error', '草稿保存不可用');
    return false;
  }
  if (!state.dirty && !force) return false;
  const rec = buildDraftRecord();
  const ok = saveDraftRecord(rec);
  if (ok) {
    state.dirty = false;
    state.lastAutoSaveAt = rec.savedAt;
    state.saveErrorShown = false;
    setSaveState('saved', `草稿已保存 ${formatTime(rec.savedAt)}`);
    return true;
  }
  setSaveState('error', '草稿保存失败');
  if (!state.saveErrorShown) {
    state.saveErrorShown = true;
    toast('浏览器无法写入本地草稿（可能是存储空间不足或隐私模式）。当前编辑仍可导出 PNG。', 'error', 5200);
  }
  return false;
}

/* ---------- imports ---------- */
function isPngSignature(u8) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!u8 || u8.length < 8) return false;
  for (let i = 0; i < 8; i++) if (u8[i] !== sig[i]) return false;
  return true;
}

function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = url;
  });
}

async function decodeImageBlob(blob) {
  let bitmap = null;
  let revokeUrl = null;
  try {
    if (typeof createImageBitmap === 'function') {
      try { bitmap = await createImageBitmap(blob); } catch (err) { bitmap = null; }
    }
    if (!bitmap) {
      revokeUrl = URL.createObjectURL(blob);
      bitmap = await loadImageElement(revokeUrl);
    }
    const width = bitmap.width || bitmap.naturalWidth || 0;
    const height = bitmap.height || bitmap.naturalHeight || 0;
    if (width <= 0 || height <= 0) throw new Error('图片尺寸无效');
    if (width > 512 || height > 512) {
      if (bitmap.close) bitmap.close();
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
      throw new Error(`图片尺寸为 ${width}×${height}，仅支持 64×64 或 64×32。`);
    }
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0);
    const data = ctx.getImageData(0, 0, width, height).data;
    if (bitmap && bitmap.close) bitmap.close();
    if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    return { width, height, data };
  } catch (err) {
    if (bitmap && bitmap.close) bitmap.close();
    if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    throw err;
  }
}

function applyLoadedPixels(pixels, meta = {}) {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  state.sessionId++;
  const source = meta.source || { kind: 'local', label: '本地', name: '未命名皮肤' };
  const model = meta.model === 'slim' ? 'slim' : 'classic';
  const armLayout = meta.armLayout === 'slim' || meta.armLayout === 'classic' ? meta.armLayout : model;
  const preserveAuto = state.armAutoConvert;
  adoptPixels(pixels, { model, armLayout, source, layer: 'base' });
  state.armAutoConvert = preserveAuto;
  state.dirty = true;
  state.saveErrorShown = false;
  state.lastAutoSaveAt = 0;
  state.hover = null;
  state.stroke = null;
  closeArmPopover();
  closeDialog(dom.loadDialog);
  invalidateAll();
  syncUI();
  clearHoverStatus();
  flushAutoSave();
  return true;
}

async function loadLocalFile(file) {
  if (!file) return false;
  clearLoadErrors();
  const fail = (msg) => {
    if (dom.loadDialog && dom.loadDialog.open) {
      // A file can also be dropped while another source tab is showing; make
      // sure the error is visible instead of writing into a hidden panel.
      if (sourceTab !== 'local') setSourceTab('local');
      showLoadError('local', msg);
    } else {
      toast(msg, 'error', 4200);
    }
    return false;
  };
  if (file.size > 8 * 1024 * 1024) return fail('文件过大（超过 8 MB），请确认这是皮肤 PNG。');
  try {
    const buf = await file.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(8, buf.byteLength));
    if (!isPngSignature(head)) return fail('不是有效的 PNG 文件，请选择 64×64 或 64×32 的皮肤 PNG。');
    const blob = new Blob([buf], { type: 'image/png' });
    const decoded = await decodeImageBlob(blob);
    if (!((decoded.width === 64 && decoded.height === 64) || (decoded.width === 64 && decoded.height === 32))) {
      return fail(`图片尺寸为 ${decoded.width}×${decoded.height}，仅支持 64×64 或 64×32 的皮肤。`);
    }
    const norm = normalizeImportedPixels(decoded.data, decoded.width, decoded.height);
    const name = (file.name || '本地皮肤').replace(/\.png$/i, '').trim() || '本地皮肤';
    // Local PNGs carry no model metadata; infer slim from the arm dead zones
    // so a slim design is not later remapped as if it were classic.
    const inferredSlim = !norm.legacy && detectSlimLayout(norm.pixels);
    const model = norm.legacy ? 'classic' : (inferredSlim ? 'slim' : 'classic');
    applyLoadedPixels(norm.pixels, {
      model, armLayout: model,
      source: { kind: 'local', label: '本地', name },
    });
    const notes = [];
    if (inferredSlim) notes.push('按手臂死区识别为纤细模型');
    if (norm.legacy) notes.push('旧版 64×32 已补齐左肢并升级为 64×64');
    if (norm.cleaned > 0) notes.push(`清理 ${norm.cleaned} 个叠加层底色像素`);
    toast(`已载入本地皮肤：${name}${notes.length ? '（' + notes.join('；') + '）' : ''}`, 'success', notes.length ? 4800 : 3200);
    return true;
  } catch (err) {
    // Invalid/picked files are a normal user-facing error path; keep the console clean.
    console.warn('load local failed:', err && err.message ? err.message : err);
    return fail(err && err.message ? err.message : '读取 PNG 失败，请重试。');
  } finally {
    if (dom.fileInput) dom.fileInput.value = '';
  }
}

function loadDemoSkin(opts = {}) {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  closeDialog(dom.loadDialog);
  closeDialog(dom.draftDialog);
  closeArmPopover();
  adoptPixels(getDemoPixels(), {
    model: 'classic', armLayout: 'classic',
    source: { kind: 'demo', label: '示例', name: '苔原旅人' },
    layer: 'base',
  });
  state.armAutoConvert = false;
  state.tool = 'brush';
  state.brushSize = 1;
  state.colorHex = '#E8B88F';
  state.opacity = 1;
  state.mirrorMode = 'off';
  state.guide = true;
  state.recent = [];
  state.dirty = false;
  state.loaded = true;
  state.lastAutoSaveAt = 0;
  state.saveErrorShown = false;
  state.draftRecord = null;
  invalidateAll();
  syncUI();
  clearHoverStatus();
  updateAvatar();
  setSaveState(state.autoSaveEnabled ? 'idle' : 'error', state.autoSaveEnabled ? '草稿自动保存' : '草稿保存不可用');
  if (opts.toast) toast('已载入示例皮肤。', 'success');
}

function loadBlankSkin() {
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  closeDialog(dom.loadDialog);
  closeArmPopover();
  adoptPixels(blankPixels(), {
    model: 'classic', armLayout: 'classic',
    source: { kind: 'blank', label: '空白', name: '未命名皮肤' },
    layer: 'base',
  });
  state.armAutoConvert = false;
  state.tool = 'brush';
  state.brushSize = 1;
  state.colorHex = '#E8B88F';
  state.opacity = 1;
  state.mirrorMode = 'off';
  state.guide = true;
  state.recent = [];
  state.dirty = true;
  state.loaded = true;
  state.saveErrorShown = false;
  invalidateAll();
  syncUI();
  clearHoverStatus();
  updateAvatar();
  flushAutoSave();
  toast('已新建空白皮肤。', 'success');
}

/* ---------- draft restore ---------- */
function openDraftDialog(record) {
  state.draftRecord = record;
  const name = record.source && record.source.name ? record.source.name : '未命名皮肤';
  const label = record.source && record.source.label ? record.source.label : '本地';
  const modelLabel = record.model === 'slim' ? '纤细模型' : '经典模型';
  const time = formatTime(record.savedAt || Date.now());
  if (dom.draftSummary) {
    dom.draftSummary.textContent = `“${name}” · 来自${label} · ${modelLabel} · ${time} 自动保存。恢复后可继续编辑，也可以丢弃并查看示例皮肤。`;
  }
  openDialog(dom.draftDialog);
}

function restoreDraftRecord(record) {
  if (!record) return false;
  closeDialog(dom.draftDialog);
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  const oldSource = record.source && typeof record.source === 'object' ? record.source : {};
  const source = {
    kind: 'draft',
    label: '草稿',
    name: oldSource.name || '我的皮肤',
  };
  adoptPixels(record.pixels, {
    model: record.model === 'slim' ? 'slim' : 'classic',
    armLayout: record.armLayout === 'slim' ? 'slim' : 'classic',
    source,
    layer: record.layer === 'overlay' ? 'overlay' : 'base',
  });
  state.armAutoConvert = !!record.armAutoConvert;
  state.tool = ['brush', 'eraser', 'bucket', 'eyedropper'].includes(record.tool) ? record.tool : 'brush';
  state.brushSize = BRUSH_SIZES.includes(record.brushSize) ? record.brushSize : 1;
  state.colorHex = normalizeHex(record.colorHex) || '#E8B88F';
  state.opacity = clamp(Number(record.opacity), 0, 1);
  if (Number.isNaN(state.opacity)) state.opacity = 1;
  state.mirrorMode = ['off', 'face', 'body'].includes(record.mirrorMode) ? record.mirrorMode : 'off';
  state.guide = record.guide !== false;
  state.showOverlay = state.layer === 'base' ? !!record.showOverlay : false;
  state.overlayHighlight = record.overlayHighlight !== false;
  state.view3d = {
    yaw: Number.isFinite(Number(record.view3d?.yaw)) ? Number(record.view3d.yaw) : DEFAULT_VIEW3D.yaw,
    pitch: clamp(Number.isFinite(Number(record.view3d?.pitch)) ? Number(record.view3d.pitch) : DEFAULT_VIEW3D.pitch, -1.2, 1.34),
    dist: clamp(Number.isFinite(Number(record.view3d?.dist)) ? Number(record.view3d.dist) : DEFAULT_VIEW3D.dist, 42, 150),
  };
  state.recent = Array.isArray(record.recent) ? record.recent.slice(0, 8).map(c => ({
    hex: normalizeHex(c && c.hex) || '#000000',
    opacity: clamp(Number(c && c.opacity), 0, 1) || 0,
  })).filter(c => c.hex) : [];
  state.dirty = false;
  state.loaded = true;
  state.lastAutoSaveAt = record.savedAt || Date.now();
  state.saveErrorShown = false;
  state.draftRecord = null;
  state.sessionId++;
  state.hover = null;
  state.stroke = null;
  invalidateAll();
  syncUI();
  clearHoverStatus();
  updateAvatar();
  setSaveState(state.autoSaveEnabled ? 'saved' : 'error',
    state.autoSaveEnabled ? `已恢复草稿 ${formatTime(record.savedAt || Date.now())}` : '草稿保存不可用');
  return true;
}

function discardDraftAndLoadDemo() {
  clearDraftRecord();
  state.draftRecord = null;
  closeDialog(dom.draftDialog);
  loadDemoSkin({ initial: true });
}

/* ---------- online loading ---------- */
function parseUuidLike(q) {
  const compact = String(q || '').replace(/-/g, '');
  return /^[0-9a-fA-F]{32}$/.test(compact) ? compact.toLowerCase() : null;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 22000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function readApiJson(res) {
  let data = null;
  try { data = await res.json(); } catch (err) { data = null; }
  if (!res.ok || !data || data.ok === false) {
    let msg = data && data.error ? data.error : '';
    if (!msg) {
      if (res.status === 429) msg = '请求过于频繁，请稍后再试。';
      else if (res.status === 404) msg = '未找到对应的玩家或角色。';
      else msg = `请求失败（HTTP ${res.status}）。`;
    }
    throw new Error(msg);
  }
  return data;
}

/* Parse `textures.SKIN.metadata.model` from a Yggdrasil profile's base64
   properties. Used for the PlayerDB fallback (file:// mode), which exposes the
   same profile properties but no normalized `model` field. */
function parseTexturesModel(properties) {
  if (!Array.isArray(properties)) return null;
  for (const prop of properties) {
    if (!prop || prop.name !== 'textures' || typeof prop.value !== 'string') continue;
    try {
      const bytes = base64ToBytes(prop.value);
      const json = JSON.parse(new TextDecoder().decode(bytes));
      const model = json && json.textures && json.textures.SKIN &&
        json.textures.SKIN.metadata && json.textures.SKIN.metadata.model;
      if (model === 'slim') return 'slim';
    } catch (err) { /* ignore malformed property, try next */ }
  }
  return null;
}

async function lookupOfficial(q) {
  if (state.apiMode === 'launcher') {
    const res = await fetchWithTimeout('/api/official/lookup?q=' + encodeURIComponent(q));
    const data = await readApiJson(res);
    if (!data.textureUrl) throw new Error('该玩家没有可用的皮肤纹理。');
    return {
      source: 'official', id: data.id || '', name: data.name || q,
      model: data.model === 'slim' ? 'slim' : null,
      textureUrl: data.textureUrl,
    };
  }
  return lookupViaPlayerDb(q);
}

async function lookupViaPlayerDb(q) {
  const uuid = parseUuidLike(q);
  const candidates = uuid ? [uuid, q] : [q];
  let lastErr = null;
  for (const cand of candidates) {
    try {
      const res = await fetchWithTimeout('https://playerdb.co/api/player/minecraft/' + encodeURIComponent(cand), { mode: 'cors' }, 18000);
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      if (res.ok && data && data.success && data.data && data.data.player) {
        const p = data.data.player;
        if (!p.skin_texture) throw new Error('该玩家没有可用的皮肤纹理');
        return {
          source: 'official',
          id: p.raw_id || '',
          name: p.username || q,
          model: parseTexturesModel(p.properties),
          textureUrl: String(p.skin_texture).replace(/^http:/i, 'https:'),
        };
      }
      if (res.status === 404 || (data && data.code === 'player.not_found')) {
        throw new Error('未找到该正版玩家');
      }
      lastErr = new Error((data && data.message) || `镜像返回 HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error('官网查询失败（当前为直接打开模式，已尝试第三方镜像 PlayerDB）。请检查网络，或使用“启动皮肤工坊.bat”直连 Mojang。' + (lastErr && lastErr.message ? ` 详情：${lastErr.message}` : ''));
}

async function lookupLittleSkin(q) {
  if (state.apiMode !== 'launcher') {
    throw new Error('LittleSkin 在线加载需要本地启动器：请用“启动皮肤工坊.bat”打开。');
  }
  const res = await fetchWithTimeout('/api/littleskin/lookup?q=' + encodeURIComponent(q));
  const data = await readApiJson(res);
  if (!data.textureUrl) throw new Error('该角色没有可用的皮肤纹理。');
  return {
    source: 'littleskin', id: data.id || '', name: data.name || q,
    model: data.model === 'slim' ? 'slim' : null,
    textureUrl: data.textureUrl,
  };
}

async function fetchTextureDecoded(url) {
  let blob;
  const cleanUrl = String(url || '').replace(/^http:\/\//i, 'https://');
  if (state.apiMode === 'launcher') {
    const res = await fetchWithTimeout('/api/texture?url=' + encodeURIComponent(cleanUrl), {}, 30000);
    if (!res.ok) {
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      throw new Error((data && data.error) || `皮肤纹理下载失败（HTTP ${res.status}）。`);
    }
    blob = await res.blob();
  } else {
    const res = await fetchWithTimeout(cleanUrl, { mode: 'cors' }, 25000);
    if (!res.ok) throw new Error(`皮肤纹理下载失败（HTTP ${res.status}）。`);
    blob = await res.blob();
  }
  return decodeImageBlob(blob);
}

function friendlyLoadError(err) {
  if (err && err.name === 'AbortError') return '请求超时，请检查网络后重试。';
  const raw = err && err.message ? String(err.message) : '';
  if (!raw) return '加载失败，请稍后重试。';
  if (/Failed to fetch|NetworkError|Load failed|fetch failed|network error/i.test(raw)) {
    return '网络请求失败：请检查网络连接，以及本地启动器是否仍在运行。';
  }
  return raw;
}

function setBtnBusy(btn, busy, text) {
  if (!btn) return;
  if (busy) {
    if (!btn.dataset.idleText) btn.dataset.idleText = btn.textContent.trim();
    btn.classList.add('is-loading');
    btn.disabled = true;
    if (text) btn.textContent = text;
  } else {
    btn.classList.remove('is-loading');
    btn.disabled = false;
    btn.textContent = btn.dataset.idleText || '加载';
  }
}

async function submitOnline(scope) {
  const isOfficial = scope === 'official';
  const input = isOfficial ? dom.officialInput : dom.littleInput;
  const btn = isOfficial ? dom.officialSubmit : dom.littleSubmit;
  // Ignore repeated Enter presses while a request is already in flight.
  if (btn && btn.disabled) return;
  const q = (input && input.value ? input.value : '').trim();
  clearLoadErrors();
  if (!q) {
    showLoadError(scope, isOfficial ? '请输入正版玩家名或 UUID。' : '请输入 LittleSkin 游戏角色名或 UUID。');
    if (input) input.focus();
    return;
  }
  if (q.length > 64) {
    showLoadError(scope, '输入内容过长，请检查玩家名或 UUID。');
    return;
  }
  if (!isOfficial && state.apiMode !== 'launcher') {
    showLoadError(scope, 'LittleSkin 在线加载需要本地启动器，请用“启动皮肤工坊.bat”打开。');
    return;
  }
  const token = ++state.loadToken;
  setBtnBusy(btn, true, '加载中');
  try {
    const result = isOfficial ? await lookupOfficial(q) : await lookupLittleSkin(q);
    const decoded = await fetchTextureDecoded(result.textureUrl);
    if (token !== state.loadToken) return;
    if (!((decoded.width === 64 && decoded.height === 64) || (decoded.width === 64 && decoded.height === 32))) {
      throw new Error(`皮肤图片尺寸为 ${decoded.width}×${decoded.height}，仅支持 64×64 或 64×32。`);
    }
    const norm = normalizeImportedPixels(decoded.data, decoded.width, decoded.height);
    const metaSlim = !norm.legacy && result.model === 'slim';
    const inferredSlim = !norm.legacy && !metaSlim && detectSlimLayout(norm.pixels);
    const model = norm.legacy ? 'classic' : (metaSlim || inferredSlim ? 'slim' : 'classic');
    const label = isOfficial ? '官网' : 'LittleSkin';
    applyLoadedPixels(norm.pixels, {
      model,
      armLayout: model,
      source: { kind: isOfficial ? 'official' : 'littleskin', label, name: result.name || q },
    });
    const notes = [];
    if (metaSlim) notes.push('自动识别为纤细模型');
    else if (inferredSlim) notes.push('按手臂死区识别为纤细模型');
    if (norm.legacy) notes.push('旧版 64×32 已补齐左肢并升级为 64×64');
    if (norm.cleaned > 0) notes.push(`清理 ${norm.cleaned} 个叠加层底色像素`);
    const labelText = isOfficial ? '官网' : ' LittleSkin ';
    toast(`已载入${labelText}皮肤：${result.name || q}${notes.length ? '（' + notes.join('；') + '）' : ''}`, 'success', notes.length ? 4800 : 3200);
  } catch (err) {
    if (token !== state.loadToken) return;
    showLoadError(scope, friendlyLoadError(err));
  } finally {
    setBtnBusy(btn, false);
  }
}

/* ---------- export ---------- */
function timestampForFile(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

async function exportPng() {
  if (!state.loaded) return;
  try {
    const c = document.createElement('canvas');
    c.width = TEX; c.height = TEX;
    const ctx = c.getContext('2d');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(state.pixels), TEX, TEX), 0, 0);
    const blob = await new Promise(resolve => c.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG 编码失败');
    const base = sanitizeFilename(state.source.name || 'skin');
    const filename = `${base}-${timestampForFile()}.png`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(`已导出 ${filename}`, 'success', 3400);
  } catch (err) {
    console.error('export failed', err);
    toast('导出 PNG 失败，请重试。', 'error', 3800);
  }
}
