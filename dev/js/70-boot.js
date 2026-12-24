/* ============================================================
   70-boot.js — initialization, environment detection, debug API
   ============================================================ */
async function detectApiMode() {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') {
    state.apiMode = 'browser';
    return state.apiMode;
  }
  try {
    const res = await fetchWithTimeout('/api/health', {}, 1700);
    if (res.ok) {
      let data = null;
      try { data = await res.json(); } catch (err) { data = null; }
      if (data && data.ok) {
        state.apiMode = 'launcher';
        return state.apiMode;
      }
    }
  } catch (err) { /* file:// or generic server */ }
  state.apiMode = 'browser';
  return state.apiMode;
}

function onViewportResize() {
  resize2DCanvas();
  resize3DCanvas();
  clampPan2D();
  mark2DDirty();
}

function exposeDebugApi() {
  window.__skinStudio = {
    version: '1.1.0',
    ready: false,
    getState() {
      return {
        loaded: state.loaded,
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
        zoom2d: state.zoom2d,
        pan2d: { ...state.pan2d },
        view3d: { ...state.view3d },
        source: { ...state.source },
        hover: state.hover ? { ...state.hover } : null,
        undo: state.history.undo.length,
        redo: state.history.redo.length,
        dirty: state.dirty,
        apiMode: state.apiMode,
        autoSaveEnabled: state.autoSaveEnabled,
        saveState: state.saveState,
        webglOK: state.webglOK,
        saveText: dom.saveStateText ? dom.saveStateText.textContent : '',
        skinName: dom.skinName ? dom.skinName.textContent : '',
        skinBadge: dom.skinBadge ? dom.skinBadge.textContent : '',
        hoverInfo: dom.hoverInfo3d ? dom.hoverInfo3d.textContent : '',
        modal: state.activeDialog ? state.activeDialog.id : null,
      };
    },
    getPixels() { return Array.from(state.pixels); },
    getPixel(x, y) { return getPixel(x, y); },
    getRegionAt(x, y) {
      const r = regionAt(scene, x, y);
      return r ? { part: r.part, layer: r.layer, face: r.face, x: r.x, y: r.y, w: r.w, h: r.h } : null;
    },
    getSceneInfo() {
      return {
        model: scene.model,
        regions: scene.regions.map(r => ({ part: r.part, layer: r.layer, face: r.face, x: r.x, y: r.y, w: r.w, h: r.h })),
        mirrorMapSize: scene.mirrorMap.size,
        baseFaces: scene.baseFaces.length,
        overlayFaces: scene.overlayFaces.length,
      };
    },
    getView2D() {
      const rect = dom.textureCanvas.getBoundingClientRect();
      const v = get2DViewMetrics(rect.width, rect.height);
      return { ...v, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } };
    },
    getView3D() {
      const rect = dom.view3dCanvas.getBoundingClientRect();
      return {
        ...state.view3d,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        inited: g3.inited, failed: g3.failed,
        width: g3.width, height: g3.height,
      };
    },
    projectModelPoint: projectModelPoint3D,
    pickAt(clientX, clientY, layer) {
      const h = pick3D(clientX, clientY, layer);
      return h ? { part: h.part, layer: h.layer, face: h.face, tx: h.tx, ty: h.ty } : null;
    },
    setTool, setBrushSize,
    setColor(hex, opacity) { return setColorHex(hex, opacity); },
    setLayer,
    setMirror(mode) {
      if (!['off', 'face', 'body'].includes(mode)) return;
      state.mirrorMode = mode;
      syncUI();
    },
    setView3D(yaw, pitch, dist) {
      state.view3d = {
        yaw: Number.isFinite(Number(yaw)) ? Number(yaw) : DEFAULT_VIEW3D.yaw,
        pitch: clamp(Number.isFinite(Number(pitch)) ? Number(pitch) : DEFAULT_VIEW3D.pitch, -1.2, 1.34),
        dist: clamp(Number.isFinite(Number(dist)) ? Number(dist) : DEFAULT_VIEW3D.dist, 42, 150),
      };
      state.hover = null;
      clearHoverStatus();
      mark2DDirty();
    },
    switchModel(to) { return switchModelTo(to); },
    convertArms(to) { return convertArmsTo(to); },
    markArmLayout() { return markArmLayoutAsCurrent(); },
    undo() { return doUndo(); },
    redo() { return doRedo(); },
    applyRawPixels(rgba, opts = {}) {
      const model = opts.model === 'slim' ? 'slim' : 'classic';
      const pixels = rgba instanceof Uint8ClampedArray ? new Uint8ClampedArray(rgba) : new Uint8ClampedArray(rgba);
      if (pixels.length !== PIXEL_BYTES) throw new Error('pixels must be 64*64*4 bytes');
      applyLoadedPixels(pixels, {
        model,
        armLayout: model,
        source: { kind: opts.kind || 'local', label: opts.label || '本地', name: opts.name || '测试皮肤' },
      });
      return true;
    },
    loadDemoSkin,
    loadBlankSkin,
    applyLoadedPixels,
    exportPng,
    flushAutoSave,
    clearDraft() { clearDraftRecord(); },
    readDraftRaw() { try { return localStorage.getItem(DRAFT_KEY); } catch (err) { return null; } },
    openLoadDialog,
    openHelpDialog,
    openColorDialog,
    closeColorDialog,
    getColorLab() { return cpGetLabState(); },
    getArmStatus() { return { model: state.model, armLayout: state.armLayout, mismatch: state.model !== state.armLayout }; },
    getDraftRecord() { return state.draftRecord; },
  };
}

async function boot() {
  buildLegend();
  checkAutoSaveAvailable();
  setSaveState(state.autoSaveEnabled ? 'idle' : 'error', state.autoSaveEnabled ? '草稿自动保存' : '草稿保存不可用');
  bindUIEvents();
  resize2DCanvas();
  resize3DCanvas();
  init3D();
  window.addEventListener('resize', onViewportResize);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      // Avoid feedback loops when nothing changed.
      resize2DCanvas();
      resize3DCanvas();
      clampPan2D();
      mark2DDirty();
    });
    ro.observe(dom.textureStage);
    ro.observe(dom.view3dStage);
  }
  window.addEventListener('pagehide', () => { if (state.dirty) flushAutoSave(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.dirty) flushAutoSave();
  });
  exposeDebugApi();
  requestAnimationFrame(renderTick);

  const detectPromise = detectApiMode()
    .then(() => { applyModeNotes(); })
    .catch(() => { state.apiMode = 'browser'; applyModeNotes(); });

  const draft = readDraftRecord();
  if (draft) {
    state.draftRecord = draft;
    openDraftDialog(draft);
    requestAnimationFrame(() => { resize2DCanvas(); resize3DCanvas(); mark2DDirty(); });
  } else {
    loadDemoSkin({ initial: true });
    requestAnimationFrame(() => { resize2DCanvas(); resize3DCanvas(); mark2DDirty(); });
  }

  await detectPromise;
  resize2DCanvas();
  resize3DCanvas();
  mark2DDirty();
  if (window.__skinStudio) window.__skinStudio.ready = true;
  document.documentElement.dataset.ready = '1';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
