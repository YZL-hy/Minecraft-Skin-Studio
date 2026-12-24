/* ============================================================
   40-ui.js — DOM references, sync, palette, avatar, dialogs, toasts
   ============================================================ */
const $ = id => document.getElementById(id);
const dom = {
  app: $('app'),
  skinCurrent: $('skinCurrent'),
  avatarCanvas: $('avatarCanvas'),
  skinName: $('skinName'),
  skinBadge: $('skinBadge'),
  undoBtn: $('undoBtn'), redoBtn: $('redoBtn'),
  loadBtn: $('loadBtn'), exportBtn: $('exportBtn'), helpBtn: $('helpBtn'),
  guideToggle: $('guideToggle'),
  mirrorMode: $('mirrorMode'),
  zoomOutBtn: $('zoomOutBtn'), zoomInBtn: $('zoomInBtn'), zoomFitBtn: $('zoomFitBtn'), zoomLabel: $('zoomLabel'),
  colorWell: $('colorWell'), colorWellFill: $('colorWellFill'), hexInput: $('hexInput'),
  alphaSlider: $('alphaSlider'), alphaValue: $('alphaValue'), alphaWrap: $('alphaWrap'), palette: $('palette'),
  textureStage: $('textureStage'), textureCanvas: $('textureCanvas'), layerChip2d: $('layerChip2d'),
  legend: $('legend'), hoverSwatch2d: $('hoverSwatch2d'), hoverInfo2d: $('hoverInfo2d'),
  modelSwitch: $('modelSwitch'), layerSwitch: $('layerSwitch'), overlayToggle: $('overlayToggle'), overlayToggleText: $('overlayToggleText'),
  overlaySwitchWrap: $('overlaySwitchWrap'), armLayoutBtn: $('armLayoutBtn'), armMismatchDot: $('armMismatchDot'),
  resetViewBtn: $('resetViewBtn'), view3dStage: $('view3dStage'), view3dCanvas: $('view3dCanvas'), viewChip: $('viewChip'), view3dHint: $('view3dHint'),
  webglFallback: $('webglFallback'), hoverSwatch3d: $('hoverSwatch3d'), hoverInfo3d: $('hoverInfo3d'),
  saveState: $('saveState'), saveStateText: $('saveStateText'),
  armPopover: $('armPopover'), armPopoverClose: $('armPopoverClose'), armStatus: $('armStatus'), autoConvertToggle: $('autoConvertToggle'), armMarkBtn: $('armMarkBtn'),
  loadDialog: $('loadDialog'), loadClose: $('loadClose'), officialInput: $('officialInput'), officialSubmit: $('officialSubmit'),
  officialNote: $('officialNote'), officialError: $('officialError'), littleInput: $('littleInput'), littleSubmit: $('littleSubmit'),
  littleNote: $('littleNote'), littleError: $('littleError'), dropzone: $('dropzone'), fileInput: $('fileInput'),
  blankBtn: $('blankBtn'), demoBtn: $('demoBtn'), localError: $('localError'),
  draftDialog: $('draftDialog'), draftSummary: $('draftSummary'), draftRestore: $('draftRestore'), draftDiscard: $('draftDiscard'),
  helpDialog: $('helpDialog'), helpClose: $('helpClose'),
  colorDialog: $('colorDialog'),
  toastStack: $('toastStack'), dropOverlay: $('dropOverlay'),
  modelTag: $('modelTag'),
  sourceTabs: Array.from(document.querySelectorAll('.source-tab')),
  sourcePanels: Array.from(document.querySelectorAll('.source-panel')),
  toolButtons: Array.from(document.querySelectorAll('[data-tool]')),
  sizeButtons: Array.from(document.querySelectorAll('[data-size]')),
  armTargetButtons: Array.from(document.querySelectorAll('[data-arm-target]')),
  armLayoutButtons: Array.from(document.querySelectorAll('[data-arm-target]')),
  modelButtons: Array.from(document.querySelectorAll('#modelSwitch [data-model]')),
  layerButtons: Array.from(document.querySelectorAll('#layerSwitch [data-layer]')),
};

let sourceTab = 'official';
let armPopoverOpen = false;

const avatarTex = document.createElement('canvas');
avatarTex.width = TEX;
avatarTex.height = TEX;
const avatarTexCtx = avatarTex.getContext('2d');
const AVATAR_BASE = [8, 8, 8, 8];
const AVATAR_OVERLAY = [40, 8, 8, 8];

function iconHtml(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

/* ---------- toasts ---------- */
function toast(message, kind = 'info', duration = 3200) {
  if (!dom.toastStack) return;
  while (dom.toastStack.children.length >= 4) dom.toastStack.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const icon = kind === 'success' ? 'check' : kind === 'warn' || kind === 'error' ? 'warning' : 'sparkles';
  el.innerHTML = iconHtml(icon);
  const span = document.createElement('span');
  span.textContent = message;
  el.appendChild(span);
  dom.toastStack.appendChild(el);
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add('out');
    setTimeout(() => el.remove(), 220);
  };
  setTimeout(remove, duration);
  el.addEventListener('click', remove);
}

/* ---------- source / history / save UI ---------- */
function updateSourceUI() {
  const name = state.source?.name || '未命名皮肤';
  const label = state.source?.label || '本地';
  if (dom.skinName) dom.skinName.textContent = name;
  if (dom.skinBadge) dom.skinBadge.textContent = label;
  document.title = `${name} · 皮肤工坊`;
}
function updateHistoryUI() {
  if (!dom.undoBtn) return;
  const u = state.history.undo.length;
  const r = state.history.redo.length;
  dom.undoBtn.disabled = u === 0;
  dom.redoBtn.disabled = r === 0;
  dom.undoBtn.title = u ? `撤销 (Ctrl+Z) · ${u} 步` : '撤销 (Ctrl+Z)';
  dom.redoBtn.title = r ? `重做 (Ctrl+Shift+Z / Ctrl+Y) · ${r} 步` : '重做 (Ctrl+Shift+Z / Ctrl+Y)';
}
function setSaveState(mode, text) {
  state.saveState = mode;
  if (!dom.saveState) return;
  dom.saveState.classList.remove('saving', 'error');
  if (mode === 'saving') dom.saveState.classList.add('saving');
  if (mode === 'error') dom.saveState.classList.add('error');
  dom.saveStateText.textContent = text;
}

/* ---------- legend, palette, colour, avatar ---------- */
function buildLegend() {
  if (!dom.legend) return;
  const items = PART_META.map(p =>
    `<span class="legend-item"><span class="legend-dot" style="background:${p.color}"></span>${p.label}</span>`
  );
  dom.legend.innerHTML = items.join('') +
    `<span class="legend-item"><span class="legend-hatch"></span>叠加层</span>`;
}

function renderPalette() {
  if (!dom.palette) return;
  dom.palette.innerHTML = '';
  const addSwatch = (hex, opacity, titlePrefix, aria) => {
    const rgb = hexToRgb(hex);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch-btn';
    btn.style.background = rgbaCss(rgb.r, rgb.g, rgb.b, opacity);
    btn.title = `${titlePrefix} ${hex.toUpperCase()}${opacity < 0.999 ? ` · ${Math.round(opacity * 100)}%` : ''}`;
    btn.setAttribute('aria-label', aria || btn.title);
    const active = (normalizeHex(state.colorHex) === normalizeHex(hex)) &&
      (state.layer === 'base' || Math.abs(state.opacity - opacity) < 0.02);
    if (active) btn.classList.add('active');
    btn.addEventListener('click', () => {
      state.colorHex = normalizeHex(hex) || state.colorHex;
      state.opacity = clamp(opacity, 0, 1);
      syncUI();
      scheduleAutoSave();
      mark2DDirty();
    });
    dom.palette.appendChild(btn);
  };
  for (const hex of PALETTE_PRESETS) addSwatch(hex, 1, '预设');
  if (state.recent.length) {
    const sep = document.createElement('span');
    sep.className = 'palette-sep';
    dom.palette.appendChild(sep);
    const lbl = document.createElement('span');
    lbl.className = 'palette-label';
    lbl.textContent = '最近';
    dom.palette.appendChild(lbl);
    for (const c of state.recent) addSwatch(c.hex, c.opacity, '最近');
  }
}

function updateColorUI() {
  const { r, g, b } = hexToRgb(state.colorHex);
  const isBase = state.layer === 'base';
  const effA = state.layer === 'overlay' ? state.opacity : 1;
  if (dom.colorWellFill) dom.colorWellFill.style.background = rgbaCss(r, g, b, effA);
  if (dom.hexInput && document.activeElement !== dom.hexInput) {
    dom.hexInput.value = normalizeHex(state.colorHex) || '#000000';
    dom.hexInput.classList.remove('invalid');
  }
  if (dom.alphaSlider) {
    dom.alphaSlider.disabled = isBase;
    dom.alphaWrap?.classList.toggle('disabled', isBase);
    dom.alphaSlider.value = isBase ? '100' : String(Math.round(state.opacity * 100));
    dom.alphaValue.textContent = isBase ? '100%' : `${Math.round(state.opacity * 100)}%`;
    dom.alphaWrap.title = isBase ? '基础层在游戏中强制不透明，不透明度仅对叠加层生效' : '叠加层颜色的不透明度';
  }
  if (dom.colorWell) dom.colorWell.title = isBase ? '打开精细调色盘（RGB / HSV；基础层始终不透明）' : '打开精细调色盘（RGB / HSV；不透明度在工具栏调整）';
}

function updateAvatar() {
  if (!dom.avatarCanvas) return;
  const c = dom.avatarCanvas;
  const ctx = c.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  if (!state.loaded) return;
  avatarTexCtx.putImageData(new ImageData(new Uint8ClampedArray(state.pixels), TEX, TEX), 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(avatarTex, AVATAR_BASE[0], AVATAR_BASE[1], AVATAR_BASE[2], AVATAR_BASE[3], 0, 0, c.width, c.height);
  ctx.drawImage(avatarTex, AVATAR_OVERLAY[0], AVATAR_OVERLAY[1], AVATAR_OVERLAY[2], AVATAR_OVERLAY[3], 0, 0, c.width, c.height);
}

/* ---------- hover status ---------- */
function updateHoverUI(target) {
  if (!target) { clearHoverStatus(); return; }
  const part = scene.parts.find(p => p.key === target.part);
  const region = regionAt(scene, target.tx, target.ty);
  const layer = target.layer || (region ? region.layer : 'base');
  const faceLabel = FACE_LABELS[target.face] || (region ? region.faceLabel : '');
  const partLabel = part ? part.label : (region ? region.partLabel : target.part);
  const pixel = getPixel(target.tx, target.ty);
  const alpha = pixel[3];
  let text = `${partLabel} · ${faceLabel} · ${layer === 'overlay' ? '叠加层' : '基础层'} · (${target.tx}, ${target.ty})`;
  if (alpha === 0) text += ' · 透明';
  else if (alpha < 255) text += ` · ${Math.round(alpha / 255 * 100)}%`;
  if (dom.hoverInfo2d) dom.hoverInfo2d.textContent = text;
  if (dom.hoverInfo3d) dom.hoverInfo3d.textContent = text;
  const sw = `rgba(${pixel[0]}, ${pixel[1]}, ${pixel[2]}, ${alpha / 255})`;
  for (const el of [dom.hoverSwatch2d, dom.hoverSwatch3d]) {
    if (!el) continue;
    el.hidden = false;
    el.style.setProperty('--swatch', sw);
  }
}
function clearHoverStatus() {
  if (dom.hoverInfo2d) dom.hoverInfo2d.textContent = '悬停查看部位与坐标';
  if (dom.hoverInfo3d) dom.hoverInfo3d.textContent = '在模型上移动查看对应像素';
  if (dom.hoverSwatch2d) dom.hoverSwatch2d.hidden = true;
  if (dom.hoverSwatch3d) dom.hoverSwatch3d.hidden = true;
}

/* ---------- model / layer / overlay UI ---------- */
function updateArmPopoverUI() {
  if (!dom.armStatus) return;
  const layoutLabel = state.armLayout === 'slim' ? '纤细布局' : '经典布局';
  const modelLabel = state.model === 'slim' ? '纤细模型' : '经典模型';
  const same = state.armLayout === state.model;
  dom.armStatus.innerHTML = `当前贴图：<strong>${layoutLabel}</strong> · 预览模型：<strong>${modelLabel}</strong> ` +
    (same ? '<span class="ok">布局一致</span>' : '<span class="warn">布局不一致，手臂可能错位</span>');
  for (const btn of dom.armTargetButtons) {
    const target = btn.dataset.armTarget;
    const isCurrent = target === state.armLayout;
    btn.disabled = isCurrent;
    btn.classList.toggle('is-current', isCurrent);
    btn.textContent = isCurrent ? (target === 'classic' ? '当前：经典布局' : '当前：纤细布局') : (target === 'classic' ? '转为经典布局' : '转为纤细布局');
  }
  if (dom.autoConvertToggle) dom.autoConvertToggle.checked = !!state.armAutoConvert;
  if (dom.armMarkBtn) dom.armMarkBtn.hidden = same;
  if (dom.armMismatchDot) dom.armMismatchDot.hidden = same;
  if (dom.armLayoutBtn) {
    dom.armLayoutBtn.classList.toggle('is-mismatch', !same);
    dom.armLayoutBtn.title = same
      ? '手臂贴图布局与当前模型一致'
      : `贴图为${layoutLabel}，预览为${modelLabel}；点此转换或查看说明`;
  }
}

function syncOverlayControls() {
  const isOverlay = state.layer === 'overlay';
  if (dom.overlayToggle) dom.overlayToggle.checked = isOverlay ? state.overlayHighlight : state.showOverlay;
  if (dom.overlayToggleText) dom.overlayToggleText.textContent = isOverlay ? '位置高亮' : '显示叠加层';
  if (dom.overlaySwitchWrap) {
    dom.overlaySwitchWrap.title = isOverlay
      ? '编辑叠加层时显示幽灵外壳与悬停面 0.5Hz 呼吸高亮'
      : '编辑基础层时显示或隐藏叠加层（默认隐藏，便于绘制基础层）';
  }
  if (dom.layerChip2d) {
    dom.layerChip2d.textContent = isOverlay ? '叠加层' : '基础层';
    dom.layerChip2d.style.color = isOverlay ? 'var(--amber)' : '';
  }
}

function syncUI() {
  if (!dom.app) return;
  // model / layer segments
  for (const b of dom.modelButtons) b.classList.toggle('active', b.dataset.model === state.model);
  for (const b of dom.layerButtons) b.classList.toggle('active', b.dataset.layer === state.layer);
  if (dom.modelTag) dom.modelTag.textContent = state.model === 'slim' ? '纤细模型' : '经典模型';
  if (dom.viewChip) dom.viewChip.textContent = `${state.model === 'slim' ? '纤细' : '经典'} · ${state.layer === 'overlay' ? '叠加层' : '基础层'}`;
  syncOverlayControls();
  updateArmPopoverUI();
  // tools
  for (const b of dom.toolButtons) b.classList.toggle('active', b.dataset.tool === state.tool);
  for (const b of dom.sizeButtons) b.classList.toggle('active', Number(b.dataset.size) === state.brushSize);
  if (dom.mirrorMode) dom.mirrorMode.value = state.mirrorMode;
  if (dom.guideToggle) dom.guideToggle.checked = state.guide;
  // colour / opacity
  updateColorUI();
  renderPalette();
  // history, source, zoom
  updateHistoryUI();
  updateSourceUI();
  updateZoomLabel();
  if (dom.layerChip2d) dom.layerChip2d.textContent = state.layer === 'overlay' ? '叠加层' : '基础层';
  // cursor affordance
  updateCanvasCursor();
}

function updateCanvasCursor(over) {
  if (!dom.textureCanvas || !dom.view3dCanvas) return;
  let c = 'crosshair';
  if (state.tool === 'eyedropper') c = 'copy';
  else if (state.tool === 'bucket') c = 'cell';
  if (over === 'pan') c = 'grabbing';
  if (over === 'rotate') c = 'grabbing';
  dom.textureCanvas.style.cursor = c;
  dom.view3dCanvas.style.cursor = c;
}

/* ---------- dialogs ---------- */
function refreshModalBodyClass() {
  const anyOpen = !!document.querySelector('dialog[open]');
  document.body.classList.toggle('modal-open', anyOpen);
}
function openDialog(dialog) {
  if (!dialog) return;
  if (!dialog.open) {
    try { dialog.showModal(); } catch (err) { dialog.setAttribute('open', ''); }
  }
  document.body.classList.add('modal-open');
  state.activeDialog = dialog;
}
function closeDialog(dialog) {
  if (!dialog) return;
  if (dialog.open) {
    try { dialog.close(); } catch (err) { dialog.removeAttribute('open'); }
  }
  refreshModalBodyClass();
  if (state.activeDialog === dialog) state.activeDialog = null;
}

function applyModeNotes() {
  if (!dom.officialNote || !dom.littleNote) return;
  if (state.apiMode === 'launcher') {
    dom.officialNote.className = 'inline-note info';
    dom.officialNote.textContent = '已连接本地启动器，直接查询 Mojang 官方接口；只读取公开档案与皮肤纹理。';
    dom.littleNote.className = 'inline-note info';
    dom.littleNote.textContent = '通过本地启动器查询 LittleSkin。请输入游戏角色名或角色 UUID，不是皮肤站账号名。';
    if (dom.littleInput) dom.littleInput.disabled = false;
    if (dom.littleSubmit) dom.littleSubmit.disabled = false;
  } else {
    dom.officialNote.className = 'inline-note warn';
    dom.officialNote.textContent = '当前不是通过启动器打开：官网查询会改走第三方镜像 PlayerDB，稳定性和隐私取决于第三方。要直连 Mojang，请用 启动皮肤工坊.bat 打开。';
    dom.littleNote.className = 'inline-note warn';
    dom.littleNote.textContent = 'LittleSkin 拒绝 file:// 来源的请求，当前无法在线读取。请使用 启动皮肤工坊.bat 打开，或先加载官网/本地文件。';
    if (dom.littleInput) dom.littleInput.disabled = true;
    if (dom.littleSubmit) dom.littleSubmit.disabled = true;
  }
}

function setSourceTab(name) {
  if (!['official', 'littleskin', 'local'].includes(name)) return;
  if (name === 'littleskin' && state.apiMode !== 'launcher') {
    // Still show the panel with its warning, but input/submit remain disabled.
  }
  sourceTab = name;
  for (const t of dom.sourceTabs) {
    const on = t.dataset.source === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  for (const p of dom.sourcePanels) p.classList.toggle('active', p.dataset.panel === name);
  clearLoadErrors();
  setTimeout(() => {
    if (name === 'official' && dom.officialInput && !dom.officialInput.disabled) dom.officialInput.focus();
    else if (name === 'littleskin' && dom.littleInput && !dom.littleInput.disabled) dom.littleInput.focus();
  }, 30);
}
function clearLoadErrors() {
  for (const el of [dom.officialError, dom.littleError, dom.localError]) {
    if (!el) continue;
    el.hidden = true;
    el.textContent = '';
  }
}
function showLoadError(scope, message) {
  const el = scope === 'official' ? dom.officialError : scope === 'littleskin' ? dom.littleError : dom.localError;
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
}
function openLoadDialog(tab) {
  clearLoadErrors();
  applyModeNotes();
  setSourceTab(tab || sourceTab || 'official');
  openDialog(dom.loadDialog);
  if (dom.loadDialog && dom.loadDialog.open) {
    setTimeout(() => {
      if ((tab || sourceTab) === 'official' && dom.officialInput) dom.officialInput.focus();
    }, 50);
  }
}
function openHelpDialog() { openDialog(dom.helpDialog); }

function openArmPopover() {
  if (!dom.armPopover) return;
  armPopoverOpen = true;
  updateArmPopoverUI();
  dom.armPopover.hidden = false;
  dom.armLayoutBtn?.setAttribute('aria-expanded', 'true');
}
function closeArmPopover() {
  if (!dom.armPopover) return;
  armPopoverOpen = false;
  dom.armPopover.hidden = true;
  dom.armLayoutBtn?.setAttribute('aria-expanded', 'false');
}

/* ---------- state-change helpers ---------- */
function invalidateAll() {
  mark2DDirty();
  mark3DTextureDirty();
  mark3DGeometryDirty();
  updateAvatar();
}
function notifyPixelsChanged() {
  state.dirty = true;
  mark2DDirty();
  mark3DTextureDirty();
  updateAvatar();
}

function setTool(tool) {
  if (!['brush', 'eraser', 'bucket', 'eyedropper'].includes(tool)) return;
  state.tool = tool;
  syncUI();
}
function setBrushSize(size) {
  if (!BRUSH_SIZES.includes(size)) return;
  state.brushSize = size;
  syncUI();
}
function setColorHex(hex, opacity, opts = {}) {
  const h = normalizeHex(hex);
  if (!h) return false;
  state.colorHex = h;
  if (opacity != null) state.opacity = clamp(Number(opacity), 0, 1);
  syncUI();
  if (!opts.noSave) scheduleAutoSave();
  return true;
}

function setLayer(layer, opts = {}) {
  if (layer !== 'base' && layer !== 'overlay') return;
  if (state.layer === layer) return;
  state.layer = layer;
  if (layer === 'base') {
    state.showOverlay = false; // requirement: hide overlay while editing base
  }
  state.hover = null;
  state.stroke = null;
  clearHoverStatus();
  syncUI();
  mark2DDirty();
  if (typeof clearHoverStatus === 'function') clearHoverStatus();
  if (typeof scheduleAutoSave === 'function') scheduleAutoSave();
}
