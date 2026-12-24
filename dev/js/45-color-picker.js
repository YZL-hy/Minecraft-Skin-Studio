/* ============================================================
   45-color-picker.js — fine RGB/HSV colour dialog, palettes, prefs
   ============================================================ */
const COLOR_PREFS_KEY = 'mc-skin-studio:color-prefs:v1';
const CUSTOM_COLOR_LIMIT = 24;

/* 48 basic colours, arranged 12 × 4 on desktop (8 × 6 on narrow screens). */
const BASIC_COLOR_PALETTE = [
  '#F0A0A0', '#FF5555', '#C75C5C', '#B5523F', '#7A2E1F', '#8FE3E8', '#63DDE2', '#3BA7F0', '#2465E8', '#1D3BA8', '#1D4E9A', '#17457D',
  '#F2C9A2', '#FFF3A0', '#FFE94D', '#FFA94D', '#FF8A3D', '#B06A2C', '#A6A23D', '#9FB4F5', '#7C6BE8', '#3E9EE8', '#183E88', '#6B2F8F',
  '#B9F0A8', '#A5E85B', '#63D96B', '#39C75B', '#7AE0A8', '#AAB55A', '#F5A8C8', '#E58FE8', '#E85CD0', '#EE4F8C', '#8592F0', '#9E2A5C',
  '#2F8A3F', '#1F7A5A', '#3C7C7E', '#3D6F7A', '#1E5C2E', '#1F4F55', '#6A2E9E', '#4A2A7E', '#1C1C1C', '#8A8A8A', '#C9C9C9', '#FFFFFF',
];

const cpDom = {
  dialog: $('colorDialog'),
  closeBtn: $('colorDialogClose'),
  confirm: $('cpConfirm'),
  cancel: $('cpCancel'),
  field: $('cpField'),
  ring: $('cpFieldRing'),
  previewWrap: $('cpPreviewWrap'),
  preview: $('cpPreview'),
  value: $('cpValue'),
  valueTrack: $('cpValueTrack'),
  valueThumb: $('cpValueThumb'),
  hex: $('cpHex'),
  mode: $('cpMode'),
  nums: [$('cpNum1'), $('cpNum2'), $('cpNum3')],
  labels: [$('cpNumLabel1'), $('cpNumLabel2'), $('cpNumLabel3')],
  basic: $('cpBasic'),
  custom: $('cpCustom'),
  add: $('cpAddCustom'),
  openBtn: $('colorDialogBtn'),
};

const cpDraft = { r: 0, g: 0, b: 0, h: 0, s: 0, v: 0 };
const cpState = { mode: 'hsv', custom: [], inited: false };

/* ---------- draft helpers ---------- */
function cpHex() {
  return rgbToHex(cpDraft.r, cpDraft.g, cpDraft.b);
}

function cpApplyHex(hex) {
  const h = normalizeHex(hex);
  if (!h) return false;
  const rgb = hexToRgb(h);
  cpDraft.r = rgb.r;
  cpDraft.g = rgb.g;
  cpDraft.b = rgb.b;
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
  cpDraft.h = hsv.h;
  cpDraft.s = hsv.s;
  cpDraft.v = hsv.v;
  return true;
}

function cpApplyRgb(r, g, b) {
  cpDraft.r = clamp(Math.round(Number(r) || 0), 0, 255);
  cpDraft.g = clamp(Math.round(Number(g) || 0), 0, 255);
  cpDraft.b = clamp(Math.round(Number(b) || 0), 0, 255);
  const hsv = rgbToHsv(cpDraft.r, cpDraft.g, cpDraft.b);
  cpDraft.h = hsv.h;
  cpDraft.s = hsv.s;
  cpDraft.v = hsv.v;
}

function cpApplyHsv(h, s, v) {
  cpDraft.h = clamp(Number.isFinite(Number(h)) ? Number(h) : cpDraft.h, 0, 360);
  cpDraft.s = clamp(Number.isFinite(Number(s)) ? Number(s) : cpDraft.s, 0, 100);
  cpDraft.v = clamp(Number.isFinite(Number(v)) ? Number(v) : cpDraft.v, 0, 100);
  const rgb = hsvToRgb(cpDraft.h, cpDraft.s, cpDraft.v);
  cpDraft.r = rgb.r;
  cpDraft.g = rgb.g;
  cpDraft.b = rgb.b;
}

/* Value zero makes any hue/saturation edit look black. Nudge value up on the
   first HS interaction so dragging in the field gives visible feedback. */
function cpEnsureVisibleValue() {
  if (cpDraft.v <= 0.001) cpDraft.v = 100;
}

/* ---------- preferences (independent of the draft) ---------- */
function cpLoadPrefs() {
  let mode = 'hsv';
  let custom = [];
  try {
    const raw = localStorage.getItem(COLOR_PREFS_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (data && (data.mode === 'hsv' || data.mode === 'rgb')) mode = data.mode;
      if (data && Array.isArray(data.custom)) {
        for (const item of data.custom) {
          const hex = normalizeHex(item);
          if (hex && !custom.includes(hex)) custom.push(hex);
          if (custom.length >= CUSTOM_COLOR_LIMIT) break;
        }
      }
    }
  } catch (err) { /* private mode or blocked storage: keep in-memory defaults */ }
  cpState.mode = mode;
  cpState.custom = custom;
}

function cpSavePrefs() {
  try {
    localStorage.setItem(COLOR_PREFS_KEY, JSON.stringify({ mode: cpState.mode, custom: cpState.custom }));
  } catch (err) { /* ignore */ }
}

/* ---------- palette rendering ---------- */
function cpBuildBasic() {
  if (!cpDom.basic) return;
  cpDom.basic.innerHTML = '';
  for (const hex of BASIC_COLOR_PALETTE) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cp-swatch';
    btn.dataset.hex = hex;
    btn.style.background = hex;
    btn.title = `基本颜色 ${hex}`;
    btn.setAttribute('aria-label', `基本颜色 ${hex}`);
    btn.setAttribute('aria-pressed', 'false');
    btn.tabIndex = -1;
    btn.addEventListener('click', () => {
      cpApplyHex(hex);
      cpRender();
    });
    cpDom.basic.appendChild(btn);
  }
}

function cpRenderCustom() {
  if (!cpDom.custom) return;
  cpDom.custom.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (let slotIndex = 0; slotIndex < CUSTOM_COLOR_LIMIT; slotIndex++) {
    const slot = document.createElement('div');
    slot.className = 'cp-custom-slot';
    const hex = cpState.custom[slotIndex];
    if (hex) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cp-swatch';
      btn.dataset.hex = hex;
      btn.style.background = hex;
      btn.title = `使用自定义颜色 ${hex}（Delete 移除）`;
      btn.setAttribute('aria-label', `自定义颜色 ${hex}，按 Delete 移除`);
      btn.setAttribute('aria-pressed', 'false');
      btn.tabIndex = -1;
      btn.addEventListener('click', () => {
        cpApplyHex(hex);
        cpRender();
      });
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'cp-custom-remove';
      rm.tabIndex = -1;
      rm.textContent = '×';
      rm.title = `移除自定义颜色 ${hex}`;
      rm.setAttribute('aria-label', `从自定义颜色移除 ${hex}`);
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        cpRemoveCustom(hex);
      });
      slot.append(btn, rm);
    } else {
      const empty = document.createElement('span');
      empty.className = 'cp-custom-empty';
      empty.setAttribute('aria-hidden', 'true');
      slot.appendChild(empty);
    }
    frag.appendChild(slot);
  }
  cpDom.custom.appendChild(frag);
}

function cpSyncSwatchState(hex) {
  for (const grid of [cpDom.basic, cpDom.custom]) {
    if (!grid) continue;
    const swatches = Array.from(grid.querySelectorAll('.cp-swatch'));
    let activeIndex = swatches.findIndex((b) => b.dataset.hex === hex);
    swatches.forEach((btn, index) => {
      const on = index === activeIndex;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.tabIndex = on ? 0 : -1;
    });
    /* Roving tabindex: when the current colour is not in this grid, the first
       swatch remains reachable with Tab so arrow keys can explore the palette. */
    if (activeIndex < 0 && swatches.length) swatches[0].tabIndex = 0;
  }
}

function cpUpdateAddButton(hex) {
  if (!cpDom.add) return;
  const exists = cpState.custom.includes(hex);
  const full = cpState.custom.length >= CUSTOM_COLOR_LIMIT;
  cpDom.add.disabled = exists || full;
  cpDom.add.title = full
    ? `自定义颜色已满（${CUSTOM_COLOR_LIMIT} 个）；移除不需要的颜色后再添加`
    : exists
      ? '当前颜色已在自定义颜色中'
      : '将当前颜色加入自定义颜色';
  cpDom.add.setAttribute('aria-label', cpDom.add.title);
}

/* ---------- render ---------- */
function cpNumberValues() {
  return cpState.mode === 'rgb'
    ? [cpDraft.r, cpDraft.g, cpDraft.b]
    : [Math.round(cpDraft.h), Math.round(cpDraft.s), Math.round(cpDraft.v)];
}

function cpRender(forceInputs = false) {
  if (!cpDom.dialog) return;
  const hex = cpHex();
  const active = document.activeElement;

  if (cpDom.hex && active !== cpDom.hex) {
    cpDom.hex.value = hex;
    cpDom.hex.classList.remove('invalid');
  }
  if (cpDom.ring) {
    cpDom.ring.style.left = `${clamp(cpDraft.h, 0, 360) / 360 * 100}%`;
    cpDom.ring.style.top = `${100 - clamp(cpDraft.s, 0, 100)}%`;
  }
  if (cpDom.preview) cpDom.preview.style.background = hex;
  if (cpDom.previewWrap) {
    const alphaNote = state.layer === 'overlay'
      ? ` · 叠加层不透明度 ${Math.round(state.opacity * 100)}% 在工具栏调整`
      : '';
    cpDom.previewWrap.title = `当前颜色预览 ${hex}${alphaNote}`;
  }
  if (cpDom.valueTrack) {
    const top = hsvToRgb(cpDraft.h, cpDraft.s, 100);
    cpDom.valueTrack.style.background = `linear-gradient(to top, #000000 0%, ${rgbToHex(top.r, top.g, top.b)} 100%)`;
  }
  if (cpDom.value) {
    cpDom.value.style.setProperty('--vtop', String(clamp((100 - cpDraft.v) / 100, 0, 1)));
    cpDom.value.setAttribute('aria-valuenow', String(Math.round(cpDraft.v)));
    cpDom.value.setAttribute('aria-valuetext', `值 ${Math.round(cpDraft.v)}%`);
  }
  if (cpDom.mode) cpDom.mode.value = cpState.mode;

  const isRgb = cpState.mode === 'rgb';
  const labels = isRgb ? ['红', '绿', '蓝'] : ['色调', '饱和度', '值'];
  const shortAria = isRgb ? ['红色 R', '绿色 G', '蓝色 B'] : ['色调 H', '饱和度 S', '明度 V'];
  const mins = isRgb ? [0, 0, 0] : [0, 0, 0];
  const maxs = isRgb ? [255, 255, 255] : [360, 100, 100];
  const values = cpNumberValues();
  cpDom.nums.forEach((input, index) => {
    if (!input) return;
    input.min = String(mins[index]);
    input.max = String(maxs[index]);
    input.step = '1';
    input.setAttribute('aria-label', `${shortAria[index]}，范围 ${mins[index]} 到 ${maxs[index]}`);
    input.title = `${shortAria[index]}（${mins[index]}–${maxs[index]}）`;
    if (forceInputs || active !== input) input.value = String(values[index]);
    if (cpDom.labels[index]) cpDom.labels[index].textContent = labels[index];
  });

  cpUpdateAddButton(hex);
  cpSyncSwatchState(hex);
}

/* ---------- dialog actions ---------- */
function openColorDialog() {
  if (!cpDom.dialog || cpDom.dialog.open) return;
  if (!cpState.inited) initColorPicker();
  cpApplyHex(state.colorHex || '#E8B88F');
  cpDom.hex?.classList.remove('invalid');
  cpRenderCustom();
  cpRender();
  if (typeof closeArmPopover === 'function') closeArmPopover();
  openDialog(cpDom.dialog);
  const focusField = () => {
    if (cpDom.dialog.open && cpDom.field) cpDom.field.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusField);
  else setTimeout(focusField, 0);
}

function closeColorDialog() {
  if (cpDom.dialog) closeDialog(cpDom.dialog);
}

function cpConfirm() {
  if (!cpDom.dialog || !cpDom.dialog.open) return;
  const hex = cpHex();
  closeColorDialog();
  setColorHex(hex);
}

function cpAddCustomColor() {
  const hex = cpHex();
  if (cpState.custom.includes(hex) || cpState.custom.length >= CUSTOM_COLOR_LIMIT) return;
  cpState.custom.unshift(hex);
  cpSavePrefs();
  cpRenderCustom();
  cpRender();
  const first = cpDom.custom?.querySelector('.cp-swatch');
  if (first) first.focus({ preventScroll: true });
}

function cpRemoveCustom(hex) {
  const index = cpState.custom.indexOf(hex);
  if (index < 0) return;
  cpState.custom.splice(index, 1);
  cpSavePrefs();
  cpRenderCustom();
  cpRender();
  if (cpDom.add && !cpDom.add.disabled) {
    cpDom.add.focus({ preventScroll: true });
  } else {
    const first = cpDom.custom?.querySelector('.cp-swatch');
    (first || cpDom.field)?.focus({ preventScroll: true });
  }
}

function cpGetLabState() {
  return {
    open: !!(cpDom.dialog && cpDom.dialog.open),
    hex: cpHex(),
    mode: cpState.mode,
    hsv: { h: cpDraft.h, s: cpDraft.s, v: cpDraft.v },
    rgb: { r: cpDraft.r, g: cpDraft.g, b: cpDraft.b },
    custom: cpState.custom.slice(),
  };
}

/* ---------- pointer + keyboard interaction ---------- */
function cpBindDrag(el, onMove) {
  if (!el) return;
  let pointerId = null;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    if (el.setPointerCapture) {
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
    pointerId = e.pointerId;
    onMove(e);
  });
  el.addEventListener('pointermove', (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    onMove(e);
  });
  const end = (e) => {
    if (pointerId === null || e.pointerId !== pointerId) return;
    pointerId = null;
    if (el.releasePointerCapture) {
      try { el.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    }
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', () => { pointerId = null; });
}

function cpFieldPointer(e) {
  const rect = cpDom.field.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
  const y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
  cpEnsureVisibleValue();
  cpApplyHsv(x * 360, (1 - y) * 100, cpDraft.v);
  cpRender();
}

function cpValuePointer(e) {
  const rect = cpDom.value.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
  cpApplyHsv(cpDraft.h, cpDraft.s, (1 - y) * 100);
  cpRender();
}

function cpGetGridColumns(grid) {
  const style = getComputedStyle(grid);
  const cols = (style.gridTemplateColumns || '').split(' ').filter(Boolean).length;
  return cols > 0 ? cols : 12;
}

function cpMoveSwatchFocus(grid, swatches, nextIndex) {
  const next = clamp(nextIndex, 0, swatches.length - 1);
  swatches.forEach((btn, index) => { btn.tabIndex = index === next ? 0 : -1; });
  swatches[next].focus({ preventScroll: true });
}

/* ---------- init + bind ---------- */
function initColorPicker() {
  if (cpState.inited) return;
  cpLoadPrefs();
  cpApplyHex(state.colorHex || '#E8B88F');
  cpBuildBasic();
  cpRender();
  cpState.inited = true;
}

function bindColorPickerEvents() {
  if (!cpDom.dialog) return;

  const openers = [dom.colorWell, cpDom.openBtn];
  for (const btn of openers) {
    if (!btn) continue;
    btn.addEventListener('click', openColorDialog);
  }

  cpDom.closeBtn?.addEventListener('click', closeColorDialog);
  cpDom.cancel?.addEventListener('click', closeColorDialog);
  cpDom.confirm?.addEventListener('click', cpConfirm);

  cpDom.hex?.addEventListener('input', () => {
    const raw = cpDom.hex.value;
    const hex = normalizeHex(raw);
    if (hex) {
      cpDom.hex.classList.remove('invalid');
      cpApplyHex(hex);
      cpRender();
    } else {
      cpDom.hex.classList.add('invalid');
    }
  });
  cpDom.hex?.addEventListener('blur', () => {
    const hex = normalizeHex(cpDom.hex.value);
    if (hex) cpApplyHex(hex);
    cpDom.hex.value = cpHex();
    cpDom.hex.classList.remove('invalid');
    cpRender();
  });
  cpDom.hex?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      cpDom.hex.blur();
    }
  });

  cpDom.mode?.addEventListener('change', () => {
    cpState.mode = cpDom.mode.value === 'rgb' ? 'rgb' : 'hsv';
    cpSavePrefs();
    // R/G/B and H/S/V fields have different meanings and ranges; force all
    // three inputs to refresh even if one of them still owns focus.
    cpRender(true);
  });

  cpDom.nums.forEach((input, index) => {
    if (!input) return;
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (raw === '') return;
      const value = Number(raw);
      if (!Number.isFinite(value)) return;
      if (cpState.mode === 'rgb') {
        const rgbValues = [cpDraft.r, cpDraft.g, cpDraft.b];
        rgbValues[index] = clamp(Math.round(value), 0, 255);
        cpApplyRgb(rgbValues[0], rgbValues[1], rgbValues[2]);
      } else {
        const hsvValues = [cpDraft.h, cpDraft.s, cpDraft.v];
        hsvValues[index] = index === 0 ? clamp(value, 0, 360) : clamp(value, 0, 100);
        cpApplyHsv(hsvValues[0], hsvValues[1], hsvValues[2]);
      }
      cpRender();
    });
    input.addEventListener('blur', () => {
      input.value = String(cpNumberValues()[index]);
      cpRender();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      }
    });
  });

  cpBindDrag(cpDom.field, cpFieldPointer);
  cpBindDrag(cpDom.value, cpValuePointer);

  cpDom.field?.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 1;
    let dh = 0, ds = 0;
    if (e.key === 'ArrowLeft') dh = -step;
    else if (e.key === 'ArrowRight') dh = step;
    else if (e.key === 'ArrowUp') ds = step;
    else if (e.key === 'ArrowDown') ds = -step;
    else if (e.key === 'PageUp') ds = 10;
    else if (e.key === 'PageDown') ds = -10;
    else if (e.key === 'Home') { e.preventDefault(); cpEnsureVisibleValue(); cpApplyHsv(0, cpDraft.s, cpDraft.v); cpRender(); return; }
    else if (e.key === 'End') { e.preventDefault(); cpEnsureVisibleValue(); cpApplyHsv(360, cpDraft.s, cpDraft.v); cpRender(); return; }
    else return;
    e.preventDefault();
    cpEnsureVisibleValue();
    cpApplyHsv(cpDraft.h + dh, cpDraft.s + ds, cpDraft.v);
    cpRender();
  });

  cpDom.value?.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 10 : 1;
    let dv = 0;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') dv = step;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') dv = -step;
    else if (e.key === 'PageUp') dv = 10;
    else if (e.key === 'PageDown') dv = -10;
    else if (e.key === 'Home') { e.preventDefault(); cpApplyHsv(cpDraft.h, cpDraft.s, 0); cpRender(); return; }
    else if (e.key === 'End') { e.preventDefault(); cpApplyHsv(cpDraft.h, cpDraft.s, 100); cpRender(); return; }
    else return;
    e.preventDefault();
    cpApplyHsv(cpDraft.h, cpDraft.s, cpDraft.v + dv);
    cpRender();
  });

  cpDom.basic?.addEventListener('keydown', (e) => {
    const btn = e.target.closest && e.target.closest('.cp-swatch');
    if (!btn) return;
    const swatches = Array.from(cpDom.basic.querySelectorAll('.cp-swatch'));
    const index = swatches.indexOf(btn);
    const cols = cpGetGridColumns(cpDom.basic);
    let next = index;
    if (e.key === 'ArrowLeft') next = index - 1;
    else if (e.key === 'ArrowRight') next = index + 1;
    else if (e.key === 'ArrowUp') next = index - cols;
    else if (e.key === 'ArrowDown') next = index + cols;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = swatches.length - 1;
    else return;
    e.preventDefault();
    cpMoveSwatchFocus(cpDom.basic, swatches, next);
  });

  cpDom.custom?.addEventListener('keydown', (e) => {
    const btn = e.target.closest && e.target.closest('.cp-swatch');
    if (!btn) return;
    const hex = btn.dataset.hex;
    const swatches = Array.from(cpDom.custom.querySelectorAll('.cp-swatch'));
    const index = swatches.indexOf(btn);
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      cpRemoveCustom(hex);
      return;
    }
    let next = index;
    if (e.key === 'ArrowLeft') next = index - 1;
    else if (e.key === 'ArrowRight') next = index + 1;
    else if (e.key === 'ArrowUp') next = index - 6;
    else if (e.key === 'ArrowDown') next = index + 6;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = swatches.length - 1;
    else return;
    e.preventDefault();
    cpMoveSwatchFocus(cpDom.custom, swatches, next);
  });

  cpDom.add?.addEventListener('click', cpAddCustomColor);
}
