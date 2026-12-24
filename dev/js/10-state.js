/* ============================================================
   10-state.js — editor state, history, draft persistence helpers
   ============================================================ */
const DRAFT_KEY = 'mc-skin-studio:draft:v1';
const HISTORY_LIMIT = 80;
const DEFAULT_VIEW3D = { yaw: -0.48, pitch: 0.18, dist: 78 };
const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
const BRUSH_SIZES = [1, 2, 4];

const state = {
  pixels: blankPixels(),
  model: 'classic',
  armLayout: 'classic',
  armAutoConvert: false,
  layer: 'base',
  tool: 'brush',
  brushSize: 1,
  colorHex: '#E8B88F',
  opacity: 1,
  mirrorMode: 'off',
  guide: true,
  showOverlay: false,
  overlayHighlight: true,
  zoom2d: 1,
  pan2d: { x: 0, y: 0 },
  view3d: { ...DEFAULT_VIEW3D },
  hover: null,
  source: { kind: 'demo', label: '示例', name: '苔原旅人' },
  loaded: false,
  dirty: false,
  recent: [],
  apiMode: 'browser',
  saveTimer: null,
  saveState: 'idle',
  saveErrorShown: false,
  history: { undo: [], redo: [] },
  autoSaveEnabled: true,
  lastAutoSaveAt: 0,
  webglOK: true,
  stroke: null,
  pointer: null,
  activeDialog: null,
  draftRecord: null,
  sessionId: 0,
};
let scene = buildScene('classic');

/* ---------- pixel helpers ---------- */
function getPixel(x, y) {
  const i = pixelIndex(x, y);
  return [state.pixels[i], state.pixels[i + 1], state.pixels[i + 2], state.pixels[i + 3]];
}
function setPixel(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= TEX || y >= TEX) return false;
  const i = pixelIndex(x, y);
  const P = state.pixels;
  if (P[i] === r && P[i + 1] === g && P[i + 2] === b && P[i + 3] === a) return false;
  P[i] = r; P[i + 1] = g; P[i + 2] = b; P[i + 3] = a;
  return true;
}
function currentPaintColor() {
  const { r, g, b } = hexToRgb(state.colorHex);
  const a = state.layer === 'overlay' ? clamp(Math.round(state.opacity * 255), 0, 255) : 255;
  return { r, g, b, a };
}
function setStatePixels(pixels) {
  state.pixels = pixels instanceof Uint8ClampedArray ? pixels : new Uint8ClampedArray(pixels);
}
function pushRecentColor(hex, opacity) {
  const h = normalizeHex(hex) || '#000000';
  const op = clamp(Number(opacity) || 0, 0, 1);
  state.recent = state.recent.filter(c => !(c.hex === h && Math.abs(c.opacity - op) < 0.02));
  state.recent.unshift({ hex: h, opacity: op });
  if (state.recent.length > 8) state.recent.length = 8;
}

/* ---------- history ---------- */
function snapshotState() {
  return {
    pixels: new Uint8ClampedArray(state.pixels),
    model: state.model,
    armLayout: state.armLayout,
    // Model selection is normally a view state, not an undoable edit: switching
    // classic/slim must not be reverted when undoing an earlier brush stroke.
    // Only an automatic arm-layout conversion records the model as part of the
    // transaction so Undo can restore both layout and model together.
    restoreModel: false,
  };
}
function commitHistorySnapshot(snapshot) {
  if (!snapshot) return;
  state.history.undo.push(snapshot);
  if (state.history.undo.length > HISTORY_LIMIT) state.history.undo.shift();
  state.history.redo.length = 0;
  if (typeof updateHistoryUI === 'function') updateHistoryUI();
}
function pushHistory(restoreModel = false) {
  const snap = snapshotState();
  snap.restoreModel = !!restoreModel;
  commitHistorySnapshot(snap);
}
function restoreSnapshot(snap) {
  const targetModel = snap.restoreModel ? snap.model : state.model;
  const modelChanged = state.model !== targetModel;
  state.pixels = new Uint8ClampedArray(snap.pixels);
  if (snap.restoreModel) state.model = snap.model;
  state.armLayout = (snap.armLayout === 'slim' || snap.armLayout === 'classic')
    ? snap.armLayout
    : state.model;
  state.dirty = true;
  if (modelChanged) scene = buildScene(state.model);
  state.hover = null;
  state.stroke = null;
  if (typeof invalidateAll === 'function') invalidateAll();
  if (typeof syncUI === 'function') syncUI();
  if (typeof clearHoverStatus === 'function') clearHoverStatus();
}
function undoHistory() {
  if (!state.history.undo.length) return false;
  const current = snapshotState();
  const snap = state.history.undo.pop();
  // If the undone entry included a model change (auto conversion), redo should
  // restore the model too; ordinary pixel undo leaves the current model alone.
  current.restoreModel = !!snap.restoreModel;
  state.history.redo.push(current);
  restoreSnapshot(snap);
  if (typeof updateHistoryUI === 'function') updateHistoryUI();
  if (typeof scheduleAutoSave === 'function') scheduleAutoSave();
  return true;
}
function redoHistory() {
  if (!state.history.redo.length) return false;
  const current = snapshotState();
  const snap = state.history.redo.pop();
  current.restoreModel = !!snap.restoreModel;
  state.history.undo.push(current);
  restoreSnapshot(snap);
  if (typeof updateHistoryUI === 'function') updateHistoryUI();
  if (typeof scheduleAutoSave === 'function') scheduleAutoSave();
  return true;
}
function resetHistory() {
  state.history.undo.length = 0;
  state.history.redo.length = 0;
  if (typeof updateHistoryUI === 'function') updateHistoryUI();
}

/* ---------- draft persistence ---------- */
function buildDraftRecord() {
  return {
    v: 1,
    savedAt: Date.now(),
    pixels: bytesToBase64(new Uint8Array(state.pixels.buffer, state.pixels.byteOffset, state.pixels.byteLength)),
    model: state.model,
    armLayout: state.armLayout,
    armAutoConvert: state.armAutoConvert,
    layer: state.layer,
    tool: state.tool,
    brushSize: state.brushSize,
    colorHex: state.colorHex,
    opacity: state.opacity,
    mirrorMode: state.mirrorMode,
    guide: state.guide,
    showOverlay: state.showOverlay,
    overlayHighlight: state.overlayHighlight,
    view3d: { ...state.view3d },
    recent: state.recent.slice(0, 8),
    source: { ...state.source },
  };
}
function saveDraftRecord(record) {
  try {
    const payload = record || buildDraftRecord();
    localStorage.setItem(DRAFT_KEY, JSON.stringify(payload));
    state.lastAutoSaveAt = payload.savedAt || Date.now();
    return true;
  } catch (err) {
    return false;
  }
}
function readDraftRecord() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const rec = JSON.parse(raw);
    if (!rec || rec.v !== 1 || typeof rec.pixels !== 'string') return null;
    const bytes = base64ToBytes(rec.pixels);
    if (bytes.length !== PIXEL_BYTES) return null;
    if (rec.model !== 'classic' && rec.model !== 'slim') return null;
    if (rec.armLayout !== 'classic' && rec.armLayout !== 'slim') rec.armLayout = rec.model;
    rec.pixels = bytes;
    return rec;
  } catch (err) {
    return null;
  }
}
function clearDraftRecord() {
  try { localStorage.removeItem(DRAFT_KEY); } catch (err) { /* ignore */ }
  state.lastAutoSaveAt = 0;
}

/* Convert a raw ImageData / Uint8ClampedArray from an image into 64×64 pixels.
   Returns { pixels, legacy, cleaned }. */
function normalizeImportedPixels(raw, width, height) {
  if (width === 64 && height === 32) {
    const pixels = convertLegacy64x32(raw);
    const cleaned = cleanMatte(pixels);
    return { pixels, legacy: true, cleaned, converted: true };
  }
  if (width === 64 && height === 64) {
    const pixels = new Uint8ClampedArray(raw);
    const cleaned = cleanMatte(pixels);
    return { pixels, legacy: false, cleaned, converted: false };
  }
  throw new Error('INVALID_SIZE');
}

/* Apply an imported / constructed image to the editor state. Does not write
   history; callers reset history as appropriate. */
function adoptPixels(pixels, opts = {}) {
  state.pixels = new Uint8ClampedArray(pixels);
  state.model = opts.model === 'slim' ? 'slim' : 'classic';
  state.armLayout = opts.armLayout === 'classic' || opts.armLayout === 'slim'
    ? opts.armLayout
    : state.model;
  if (opts.source) state.source = { ...opts.source };
  state.layer = opts.layer === 'overlay' ? 'overlay' : 'base';
  state.showOverlay = false;
  state.overlayHighlight = true;
  state.hover = null;
  state.stroke = null;
  state.dirty = false;
  state.loaded = true;
  state.view3d = { ...DEFAULT_VIEW3D };
  state.zoom2d = 1;
  state.pan2d = { x: 0, y: 0 };
  scene = buildScene(state.model);
  resetHistory();
  if (typeof invalidateAll === 'function') invalidateAll();
  if (typeof syncUI === 'function') syncUI();
  if (typeof clearHoverStatus === 'function') clearHoverStatus();
}
