/* ============================================================
   35-tools.js — brush, bucket, eyedropper, mirror & model helpers
   ============================================================ */
function mirrorTargetForTexel(layer, tx, ty, faceRef) {
  if (state.mirrorMode === 'off') return null;
  if (state.mirrorMode === 'face') {
    const r = faceRef.region;
    return { tx: r.x * 2 + r.w - 1 - tx, ty, layer, part: faceRef.part, face: faceRef.face };
  }
  if (state.mirrorMode === 'body') {
    const t = scene.mirrorMap.get(`${layer}:${ty * TEX + tx}`);
    if (!t) return null;
    return { tx: t.tx, ty: t.ty, layer: t.layer, part: t.part, face: t.face };
  }
  return null;
}

/* Brush footprint (clipped to the target face), plus mirrored targets. */
function collectBrushTargets(faceRef, tx, ty) {
  const r = faceRef.region;
  const size = state.brushSize;
  const start = -Math.floor((size - 1) / 2);
  const out = new Map();
  const add = (x, y, layer) => {
    out.set(y * TEX + x, { tx: x, ty: y, layer });
  };
  for (let oy = 0; oy < size; oy++) {
    for (let ox = 0; ox < size; ox++) {
      const px = tx + start + ox, py = ty + start + oy;
      if (px < r.x || px >= r.x + r.w || py < r.y || py >= r.y + r.h) continue;
      add(px, py, faceRef.layer);
      const m = mirrorTargetForTexel(faceRef.layer, px, py, faceRef);
      if (m) add(m.tx, m.ty, m.layer);
    }
  }
  return Array.from(out.values());
}

function writePaintPixel(tx, ty, layer, color, erase) {
  if (tx < 0 || ty < 0 || tx >= TEX || ty >= TEX) return false;
  const i = pixelIndex(tx, ty);
  const P = state.pixels;
  let r, g, b, a;
  if (erase) {
    r = 0; g = 0; b = 0; a = 0;
  } else {
    r = color.r; g = color.g; b = color.b;
    a = layer === 'overlay' ? color.a : 255;
  }
  if (P[i] === r && P[i + 1] === g && P[i + 2] === b && P[i + 3] === a) return false;
  P[i] = r; P[i + 1] = g; P[i + 2] = b; P[i + 3] = a;
  return true;
}

/* Apply pencil/eraser at a texel on a face. Returns number of pixels changed. */
function applyBrushAt(faceRef, tx, ty) {
  const erase = state.tool === 'eraser';
  const color = currentPaintColor();
  const targets = collectBrushTargets(faceRef, tx, ty);
  let changed = 0;
  for (const t of targets) {
    if (writePaintPixel(t.tx, t.ty, t.layer, color, erase)) changed++;
  }
  return changed;
}

/* Flood fill constrained to the clicked face; mirrors filled pixels when
   mirror drawing is on. Returns number of pixels changed. */
function applyFloodFillAt(faceRef, tx, ty) {
  const r = faceRef.region;
  const P = state.pixels;
  const si = pixelIndex(tx, ty);
  const target = [P[si], P[si + 1], P[si + 2], P[si + 3]];
  const color = currentPaintColor();
  const fill = { r: color.r, g: color.g, b: color.b, a: faceRef.layer === 'overlay' ? color.a : 255 };
  if (target[0] === fill.r && target[1] === fill.g && target[2] === fill.b && target[3] === fill.a) return 0;

  const visited = new Uint8Array(TEX_PIXELS);
  const stack = [ty * TEX + tx];
  const filled = [];
  visited[ty * TEX + tx] = 1;
  while (stack.length) {
    const k = stack.pop();
    const x = k % TEX, y = (k - x) / TEX;
    const i = k * 4;
    if (P[i] !== target[0] || P[i + 1] !== target[1] || P[i + 2] !== target[2] || P[i + 3] !== target[3]) continue;
    filled.push([x, y]);
    const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dy] of neighbors) {
      const nx = x + dx, ny = y + dy;
      if (nx < r.x || nx >= r.x + r.w || ny < r.y || ny >= r.y + r.h) continue;
      const nk = ny * TEX + nx;
      if (visited[nk]) continue;
      visited[nk] = 1;
      stack.push(nk);
    }
  }

  const targets = new Map();
  for (const [x, y] of filled) {
    targets.set(y * TEX + x, { tx: x, ty: y, layer: faceRef.layer });
    const m = mirrorTargetForTexel(faceRef.layer, x, y, faceRef);
    if (m) targets.set(m.ty * TEX + m.tx, { tx: m.tx, ty: m.ty, layer: m.layer });
  }
  let changed = 0;
  for (const t of targets.values()) {
    if (writePaintPixel(t.tx, t.ty, t.layer, color, false)) changed++;
  }
  return changed;
}

/* Sample a texel for the eyedropper. Transparent pixels are rejected. */
function sampleTexel(tx, ty) {
  const p = getPixel(tx, ty);
  if (p[3] === 0) return { ok: false, pixel: p };
  state.colorHex = rgbToHex(p[0], p[1], p[2]);
  state.opacity = clamp(p[3] / 255, 0, 1);
  return { ok: true, pixel: p };
}

/* Convert arm texture between layouts explicitly. */
function convertArmsTo(target) {
  if (target !== 'classic' && target !== 'slim') return { ok: false, reason: 'invalid' };
  if (target === state.armLayout) return { ok: false, reason: 'same' };
  const from = state.armLayout;
  pushHistory();
  state.pixels = convertArmLayout(state.pixels, from, target);
  state.armLayout = target;
  state.dirty = true;
  invalidateAll();
  syncUI();
  clearHoverStatus();
  scheduleAutoSave();
  updateHistoryUI();
  return { ok: true, from, target };
}

/* Non-destructive layout correction: mark the existing arm pixels as already
   using the current preview model's layout, without resampling anything.
   Useful when the import heuristic guessed wrong or a slim/classic texture was
   authored in the other model's layout. */
function markArmLayoutAsCurrent() {
  if (state.armLayout === state.model) return { ok: false, reason: 'same' };
  const from = state.armLayout;
  pushHistory();
  state.armLayout = state.model;
  state.dirty = true;
  invalidateAll();
  syncUI();
  clearHoverStatus();
  scheduleAutoSave();
  updateHistoryUI();
  return { ok: true, from, layout: state.armLayout };
}

/* Switch classic/slim. Only changes UV read frames; optionally auto-converts
   the arm texture if that option is enabled and layouts differ. */
function switchModelTo(newModel) {
  if (newModel !== 'classic' && newModel !== 'slim') return { ok: false, reason: 'invalid' };
  if (newModel === state.model) return { ok: false, reason: 'same' };
  const oldModel = state.model;
  let converted = false;
  if (state.armAutoConvert && state.armLayout !== newModel) {
    // Auto conversion is a single transaction that changes both pixels and
    // model; Undo restores both, Redo reapplies both.
    pushHistory(true);
    state.pixels = convertArmLayout(state.pixels, state.armLayout, newModel);
    state.armLayout = newModel;
    converted = true;
  }
  state.model = newModel;
  scene = buildScene(newModel);
  state.hover = null;
  state.stroke = null;
  state.dirty = true;
  invalidateAll();
  syncUI();
  clearHoverStatus();
  scheduleAutoSave();
  updateHistoryUI();
  return {
    ok: true, oldModel, model: newModel, converted,
    layout: state.armLayout, mismatch: state.armLayout !== state.model,
  };
}
