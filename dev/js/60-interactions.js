/* ============================================================
   60-interactions.js — pointer, keyboard and UI event handling
   ============================================================ */
let ptr2d = null;
let ptr3d = null;
let dragDepth = 0;

/* ---------- helpers ---------- */
function centerOfCanvas(canvas) {
  const r = canvas.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function refreshHoverStatus() {
  if (state.hover) updateHoverUI(state.hover);
  else clearHoverStatus();
  mark2DDirty();
}
function clearHoverTarget() {
  state.hover = null;
  clearHoverStatus();
  mark2DDirty();
}
function setHoverTarget(target) {
  state.hover = target;
  if (target) updateHoverUI(target);
  else clearHoverStatus();
  mark2DDirty();
}
function setUnusedHover() {
  state.hover = null;
  if (dom.hoverInfo2d) dom.hoverInfo2d.textContent = '未使用区域（当前模型不读取）';
  if (dom.hoverInfo3d) dom.hoverInfo3d.textContent = '未使用区域（当前模型不读取）';
  if (dom.hoverSwatch2d) dom.hoverSwatch2d.hidden = true;
  if (dom.hoverSwatch3d) dom.hoverSwatch3d.hidden = true;
  mark2DDirty();
}
function hoverFrom2DAt(clientX, clientY) {
  const hit = texelFromClient2D(clientX, clientY);
  if (!hit.inside) { clearHoverTarget(); return; }
  if (hit.region) {
    setHoverTarget({
      part: hit.region.part, layer: hit.region.layer, face: hit.region.face,
      tx: hit.tx, ty: hit.ty, source: '2d',
    });
  } else if (hit.inTex) {
    setUnusedHover();
  } else {
    clearHoverTarget();
  }
}
function hoverFrom3DAt(clientX, clientY) {
  const rect = dom.view3dCanvas.getBoundingClientRect();
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
    clearHoverTarget();
    return;
  }
  const hit = pick3D(clientX, clientY);
  if (hit) {
    setHoverTarget({
      part: hit.part, layer: hit.layer, face: hit.face,
      tx: hit.tx, ty: hit.ty, source: '3d',
    });
  } else {
    clearHoverTarget();
  }
}

function bresenhamLine(x0, y0, x1, y1, cb) {
  let x = x0, y = y0;
  const dx = Math.abs(x1 - x0);
  const sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0);
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 512; guard++) {
    cb(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
}

function handleEyedropperAt(tx, ty) {
  const res = sampleTexel(tx, ty);
  if (!res.ok) {
    toast('该像素是透明的，未更改颜色。', 'info', 1800);
    return false;
  }
  pushRecentColor(state.colorHex, state.opacity);
  syncUI();
  mark2DDirty();
  scheduleAutoSave();
  return true;
}

function handleBucketAt(faceRef, tx, ty) {
  const pending = snapshotState();
  const changed = applyFloodFillAt(faceRef, tx, ty);
  if (!changed) {
    toast('这个区域已经是当前颜色。', 'info', 1800);
    return false;
  }
  commitHistorySnapshot(pending);
  notifyPixelsChanged();
  pushRecentColor(state.colorHex, state.layer === 'overlay' ? state.opacity : 1);
  scheduleAutoSave();
  if (state.hover) updateHoverUI(state.hover);
  mark2DDirty();
  return true;
}

/* ---------- 2D pointer ---------- */
function on2DPointerDown(e) {
  if (!state.loaded) return;
  if (e.button === 2 || e.button === 1) {
    e.preventDefault();
    ptr2d = {
      mode: 'pan', pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      panX: state.pan2d.x, panY: state.pan2d.y,
    };
    try { dom.textureCanvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    updateCanvasCursor('pan');
    return;
  }
  if (e.button !== 0) return;
  const hit = texelFromClient2D(e.clientX, e.clientY);
  if (!hit.inside) return;
  if (!hit.region) {
    if (hit.inTex) {
      setUnusedHover();
      toast('当前模型不读取这个区域，无法绘制。', 'info', 2000);
    }
    return;
  }
  e.preventDefault();
  const region = hit.region;
  const tool = state.tool;
  if (tool !== 'eyedropper' && region.layer !== state.layer) {
    setLayer(region.layer);
  }
  const faceRef = findFace(scene, region.part, region.layer, region.face);
  if (!faceRef) return;
  setHoverTarget({
    part: region.part, layer: region.layer, face: region.face,
    tx: hit.tx, ty: hit.ty, source: '2d',
  });

  if (tool === 'eyedropper') {
    handleEyedropperAt(hit.tx, hit.ty);
    return;
  }
  if (tool === 'bucket') {
    handleBucketAt(faceRef, hit.tx, hit.ty);
    return;
  }

  // brush / eraser
  const pending = snapshotState();
  ptr2d = {
    mode: 'paint', pointerId: e.pointerId, tool,
    lastTx: hit.tx, lastTy: hit.ty, layer: region.layer,
    changed: false, historyCommitted: false, pendingSnapshot: pending,
    colorHex: state.colorHex, opacity: state.opacity,
  };
  try { dom.textureCanvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const changed = applyBrushAt(faceRef, hit.tx, hit.ty);
  if (changed) {
    ptr2d.changed = true;
    ptr2d.historyCommitted = true;
    commitHistorySnapshot(pending);
    notifyPixelsChanged();
  }
  mark2DDirty();
}

function on2DPointerMove(e) {
  if (ptr2d) {
    if (ptr2d.pointerId !== e.pointerId) return;
    if (ptr2d.mode === 'pan') {
      const dx = e.clientX - ptr2d.startX;
      const dy = e.clientY - ptr2d.startY;
      state.pan2d.x = ptr2d.panX + dx;
      state.pan2d.y = ptr2d.panY + dy;
      clampPan2D();
      mark2DDirty();
      return;
    }
    if (ptr2d.mode === 'paint') {
      const hit = texelFromClient2D(e.clientX, e.clientY);
      if (!hit.inside) { clearHoverTarget(); return; }
      if (!hit.inTex) { clearHoverTarget(); return; }
      if (!hit.region) { setUnusedHover(); return; }
      setHoverTarget({
        part: hit.region.part, layer: hit.region.layer, face: hit.region.face,
        tx: hit.tx, ty: hit.ty, source: '2d',
      });
      if (hit.region.layer !== ptr2d.layer) return;
      let any = false;
      bresenhamLine(ptr2d.lastTx, ptr2d.lastTy, hit.tx, hit.ty, (x, y) => {
        const rr = regionAt(scene, x, y);
        if (!rr || rr.layer !== ptr2d.layer) return;
        const f = findFace(scene, rr.part, rr.layer, rr.face);
        if (!f) return;
        if (applyBrushAt(f, x, y)) any = true;
      });
      ptr2d.lastTx = hit.tx;
      ptr2d.lastTy = hit.ty;
      if (any) {
        if (!ptr2d.historyCommitted) {
          ptr2d.historyCommitted = true;
          commitHistorySnapshot(ptr2d.pendingSnapshot);
        }
        ptr2d.changed = true;
        notifyPixelsChanged();
      }
      mark2DDirty();
      return;
    }
  }
  hoverFrom2DAt(e.clientX, e.clientY);
}

function finish2DStroke(e, cancelled = false) {
  if (!ptr2d || ptr2d.pointerId !== e.pointerId) return;
  const p = ptr2d;
  ptr2d = null;
  try { dom.textureCanvas.releasePointerCapture(p.pointerId); } catch (err) { /* ignore */ }
  updateCanvasCursor();
  if (p.mode === 'paint' && p.changed) {
    // The base layer is forced opaque; remember the colour actually painted.
    if (p.tool !== 'eraser') pushRecentColor(p.colorHex, p.layer === 'overlay' ? p.opacity : 1);
    scheduleAutoSave();
  }
  if (cancelled) clearHoverTarget();
  else hoverFrom2DAt(e.clientX, e.clientY);
  mark2DDirty();
}

function on2DWheel(e) {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  // Negative deltaY (wheel up) zooms in for 2D, matching the 3D wheel direction.
  const factor = Math.exp(-clamp(e.deltaY, -240, 240) * 0.0015);
  applyZoom2D(state.zoom2d * factor, e.clientX, e.clientY);
  hoverFrom2DAt(e.clientX, e.clientY);
}

/* ---------- 3D pointer ---------- */
function on3DPointerDown(e) {
  if (e.button === 2 || e.button === 1) {
    e.preventDefault();
    ptr3d = {
      mode: 'rotate', pointerId: e.pointerId,
      lastX: e.clientX, lastY: e.clientY,
    };
    try { dom.view3dCanvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    state.hover = null;
    clearHoverStatus();
    mark2DDirty();
    updateCanvasCursor('rotate');
    return;
  }
  if (e.button !== 0 || !state.loaded) return;
  const hit = pick3D(e.clientX, e.clientY);
  if (!hit) return;
  e.preventDefault();
  setHoverTarget({
    part: hit.part, layer: hit.layer, face: hit.face,
    tx: hit.tx, ty: hit.ty, source: '3d',
  });
  const tool = state.tool;
  if (tool === 'eyedropper') {
    handleEyedropperAt(hit.tx, hit.ty);
    return;
  }
  if (tool === 'bucket') {
    handleBucketAt(hit.faceRef, hit.tx, hit.ty);
    return;
  }
  const pending = snapshotState();
  ptr3d = {
    mode: 'paint', pointerId: e.pointerId, tool, layer: state.layer,
    lastX: e.clientX, lastY: e.clientY,
    changed: false, historyCommitted: false, pendingSnapshot: pending,
    colorHex: state.colorHex, opacity: state.opacity,
  };
  try { dom.view3dCanvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  const changed = applyBrushAt(hit.faceRef, hit.tx, hit.ty);
  if (changed) {
    ptr3d.changed = true;
    ptr3d.historyCommitted = true;
    commitHistorySnapshot(pending);
    notifyPixelsChanged();
  }
  mark2DDirty();
}

function on3DPointerMove(e) {
  if (ptr3d) {
    if (ptr3d.pointerId !== e.pointerId) return;
    if (ptr3d.mode === 'rotate') {
      const dx = e.clientX - ptr3d.lastX;
      const dy = e.clientY - ptr3d.lastY;
      ptr3d.lastX = e.clientX;
      ptr3d.lastY = e.clientY;
      orbit3D(dx, dy);
      state.hover = null;
      clearHoverStatus();
      mark2DDirty();
      return;
    }
    if (ptr3d.mode === 'paint') {
      const rect = dom.view3dCanvas.getBoundingClientRect();
      const x0 = ptr3d.lastX, y0 = ptr3d.lastY;
      const x1 = e.clientX, y1 = e.clientY;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.min(240, Math.ceil(dist / 2.4)));
      let any = false;
      for (let i = 1; i <= steps; i++) {
        const cx = x0 + (x1 - x0) * i / steps;
        const cy = y0 + (y1 - y0) * i / steps;
        if (cx < rect.left || cx > rect.right || cy < rect.top || cy > rect.bottom) continue;
        const hit = pick3D(cx, cy);
        if (!hit) continue;
        if (applyBrushAt(hit.faceRef, hit.tx, hit.ty)) any = true;
      }
      ptr3d.lastX = x1;
      ptr3d.lastY = y1;
      if (any) {
        if (!ptr3d.historyCommitted) {
          ptr3d.historyCommitted = true;
          commitHistorySnapshot(ptr3d.pendingSnapshot);
        }
        ptr3d.changed = true;
        notifyPixelsChanged();
      }
      hoverFrom3DAt(e.clientX, e.clientY);
      return;
    }
  }
  hoverFrom3DAt(e.clientX, e.clientY);
}

function finish3DStroke(e, cancelled = false) {
  if (!ptr3d || ptr3d.pointerId !== e.pointerId) return;
  const p = ptr3d;
  ptr3d = null;
  try { dom.view3dCanvas.releasePointerCapture(p.pointerId); } catch (err) { /* ignore */ }
  updateCanvasCursor();
  if (p.mode === 'paint' && p.changed) {
    if (p.tool !== 'eraser') pushRecentColor(p.colorHex, p.layer === 'overlay' ? p.opacity : 1);
    scheduleAutoSave();
  }
  if (cancelled) clearHoverTarget();
  else hoverFrom3DAt(e.clientX, e.clientY);
  mark2DDirty();
}

function on3DWheel(e) {
  e.preventDefault();
  zoom3DBy(e.deltaY);
  hoverFrom3DAt(e.clientX, e.clientY);
}

/* ---------- undo / redo ---------- */
function doUndo() {
  if (undoHistory()) refreshHoverStatus();
}
function doRedo() {
  if (redoHistory()) refreshHoverStatus();
}

/* ---------- keyboard ---------- */
function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) return true;
  if (tag === 'INPUT') {
    const type = (target.type || 'text').toLowerCase();
    // Checkboxes, sliders, colour inputs and buttons live in the toolbar; focusing
    // them must not disable B/E/G/I, M, [ ] or Ctrl+Z. Only text-like fields block shortcuts.
    return !['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'file'].includes(type);
  }
  return false;
}
function onKeyDown(e) {
  if (e.key === 'Escape') {
    if (armPopoverOpen) {
      closeArmPopover();
      e.preventDefault();
      return;
    }
    if (document.querySelector('dialog[open]')) return;
    if (state.hover) clearHoverTarget();
    return;
  }
  if (document.querySelector('dialog[open]')) return;
  if (isTypingTarget(e.target)) return;
  // Tab toggles the editing layer. Keep native Tab navigation in fields,
  // selects, dialogs and the arm-layout popover; Shift/Ctrl/Alt/Meta+Tab
  // always keep their default focus / browser behaviour.
  if (e.key === 'Tab') {
    if (e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || armPopoverOpen) return;
    e.preventDefault();
    if (e.repeat) return;
    setLayer(state.layer === 'base' ? 'overlay' : 'base');
    mark2DDirty();
    return;
  }
  const key = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (mod) {
    if (key === 'z') {
      e.preventDefault();
      if (e.shiftKey) doRedo(); else doUndo();
    } else if (key === 'y') {
      e.preventDefault();
      doRedo();
    }
    return;
  }
  if (e.altKey) return;
  if (key === 'b') { setTool('brush'); e.preventDefault(); }
  else if (key === 'e') { setTool('eraser'); e.preventDefault(); }
  else if (key === 'g') { setTool('bucket'); e.preventDefault(); }
  else if (key === 'i') { setTool('eyedropper'); e.preventDefault(); }
  else if (key === '[' || key === ']') {
    const idx = BRUSH_SIZES.indexOf(state.brushSize);
    const next = clamp(idx + (key === ']' ? 1 : -1), 0, BRUSH_SIZES.length - 1);
    setBrushSize(BRUSH_SIZES[next]);
    e.preventDefault();
  } else if (key === 'm') {
    state.mirrorMode = state.mirrorMode === 'off' ? 'body' : 'off';
    syncUI();
    scheduleAutoSave();
    e.preventDefault();
  }
}

/* ---------- drag & drop ---------- */
function hasFileDrag(e) {
  const dt = e.dataTransfer;
  if (!dt) return false;
  try { return Array.from(dt.types || []).includes('Files'); } catch (err) { return false; }
}
function resetDragUI() {
  dragDepth = 0;
  if (dom.dropOverlay) dom.dropOverlay.hidden = true;
  dom.dropzone?.classList.remove('dragover');
}

/* ---------- event binding ---------- */
function bindUIEvents() {
  // toolbar tools & sizes
  for (const btn of dom.toolButtons) {
    btn.addEventListener('click', () => setTool(btn.dataset.tool));
  }
  for (const btn of dom.sizeButtons) {
    btn.addEventListener('click', () => setBrushSize(Number(btn.dataset.size)));
  }
  dom.guideToggle?.addEventListener('change', () => {
    state.guide = !!dom.guideToggle.checked;
    mark2DDirty();
    scheduleAutoSave();
  });
  dom.mirrorMode?.addEventListener('change', () => {
    state.mirrorMode = ['off', 'face', 'body'].includes(dom.mirrorMode.value) ? dom.mirrorMode.value : 'off';
    scheduleAutoSave();
  });

  // zoom
  dom.zoomInBtn?.addEventListener('click', () => {
    const c = centerOfCanvas(dom.textureCanvas);
    applyZoom2D(state.zoom2d * 1.5, c.x, c.y);
  });
  dom.zoomOutBtn?.addEventListener('click', () => {
    const c = centerOfCanvas(dom.textureCanvas);
    applyZoom2D(state.zoom2d / 1.5, c.x, c.y);
  });
  dom.zoomFitBtn?.addEventListener('click', () => {
    reset2DView();
  });

  // colours
  initColorPicker();
  bindColorPickerEvents();
  dom.hexInput?.addEventListener('input', () => {
    const h = normalizeHex(dom.hexInput.value);
    if (h) {
      state.colorHex = h;
      dom.hexInput.classList.remove('invalid');
      syncUI();
      scheduleAutoSave();
    } else {
      dom.hexInput.classList.add('invalid');
    }
  });
  dom.hexInput?.addEventListener('blur', () => {
    dom.hexInput.classList.remove('invalid');
    syncUI();
  });
  dom.hexInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const h = normalizeHex(dom.hexInput.value);
      if (h) { state.colorHex = h; syncUI(); scheduleAutoSave(); }
      dom.hexInput.blur();
    }
  });
  dom.alphaSlider?.addEventListener('input', () => {
    if (state.layer !== 'overlay') return;
    state.opacity = clamp(Number(dom.alphaSlider.value) / 100, 0, 1);
    updateColorUI();
  });
  dom.alphaSlider?.addEventListener('change', () => {
    if (state.layer !== 'overlay') return;
    state.opacity = clamp(Number(dom.alphaSlider.value) / 100, 0, 1);
    syncUI();
    scheduleAutoSave();
  });

  // 2D canvas
  dom.textureCanvas.addEventListener('pointerdown', on2DPointerDown);
  dom.textureCanvas.addEventListener('pointermove', on2DPointerMove);
  dom.textureCanvas.addEventListener('pointerup', (e) => finish2DStroke(e, false));
  dom.textureCanvas.addEventListener('pointercancel', (e) => finish2DStroke(e, true));
  dom.textureCanvas.addEventListener('pointerleave', () => {
    if (!ptr2d) clearHoverTarget();
  });
  dom.textureCanvas.addEventListener('wheel', on2DWheel, { passive: false });
  dom.textureCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  // No double-click reset on the 2D texture: two clicks are two paint actions.

  // 3D canvas
  dom.view3dCanvas.addEventListener('pointerdown', on3DPointerDown);
  dom.view3dCanvas.addEventListener('pointermove', on3DPointerMove);
  dom.view3dCanvas.addEventListener('pointerup', (e) => finish3DStroke(e, false));
  dom.view3dCanvas.addEventListener('pointercancel', (e) => finish3DStroke(e, true));
  dom.view3dCanvas.addEventListener('pointerleave', () => {
    if (!ptr3d) clearHoverTarget();
  });
  dom.view3dCanvas.addEventListener('wheel', on3DWheel, { passive: false });
  dom.view3dCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
  dom.view3dCanvas.addEventListener('dblclick', (e) => {
    // Only reset on empty background: double-clicking the model should not paint
    // twice and then unexpectedly spin the camera back.
    if (pick3D(e.clientX, e.clientY)) return;
    reset3DView();
    hoverFrom3DAt(e.clientX, e.clientY);
    mark2DDirty();
  });

  // model / layer / overlay
  for (const btn of dom.modelButtons) {
    btn.addEventListener('click', () => {
      const res = switchModelTo(btn.dataset.model);
      if (!res.ok) return;
      const label = res.model === 'slim' ? '纤细' : '经典';
      if (res.converted) {
        toast(`已切换为${label}模型，并自动转换手臂贴图。`, 'success', 3400);
      } else if (res.mismatch) {
        toast(`已切换为${label}模型；手臂贴图仍为${res.layout === 'slim' ? '纤细' : '经典'}布局，可在“手臂布局”中转换。`, 'info', 4200);
      } else {
        toast(`已切换为${label}模型。`, 'info', 2200);
      }
      mark2DDirty();
    });
  }
  for (const btn of dom.layerButtons) {
    btn.addEventListener('click', () => {
      if (state.layer === btn.dataset.layer) return;
      setLayer(btn.dataset.layer);
      mark2DDirty();
    });
  }
  dom.overlayToggle?.addEventListener('change', () => {
    if (state.layer === 'overlay') state.overlayHighlight = !!dom.overlayToggle.checked;
    else state.showOverlay = !!dom.overlayToggle.checked;
    syncOverlayControls();
    scheduleAutoSave();
  });

  // arm layout popover
  dom.armLayoutBtn?.addEventListener('click', () => {
    if (armPopoverOpen) closeArmPopover();
    else openArmPopover();
  });
  dom.armPopoverClose?.addEventListener('click', closeArmPopover);
  for (const btn of dom.armTargetButtons) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.armTarget;
      const res = convertArmsTo(target);
      if (res.ok) {
        const label = target === 'slim' ? '纤细' : '经典';
        if (state.armLayout !== state.model) {
          toast(`已转为${label}布局；当前预览为${state.model === 'slim' ? '纤细' : '经典'}模型，布局不一致。`, 'warn', 4400);
        } else {
          toast(`已将手臂贴图转为${label}布局（可撤销）。`, 'success', 3400);
        }
        closeArmPopover();
      } else if (res.reason === 'same') {
        toast('手臂贴图已经是该布局。', 'info', 2000);
      }
    });
  }
  dom.armMarkBtn?.addEventListener('click', () => {
    const res = markArmLayoutAsCurrent();
    if (res.ok) {
      toast(`已将现有手臂贴图标记为${state.model === 'slim' ? '纤细' : '经典'}布局（未改动贴图，可撤销）。`, 'success', 3600);
      closeArmPopover();
    }
  });
  dom.autoConvertToggle?.addEventListener('change', () => {
    state.armAutoConvert = !!dom.autoConvertToggle.checked;
    updateArmPopoverUI();
    scheduleAutoSave();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!armPopoverOpen) return;
    if (dom.armPopover.contains(e.target)) return;
    if (dom.armLayoutBtn && dom.armLayoutBtn.contains(e.target)) return;
    closeArmPopover();
  });

  // header actions
  dom.undoBtn?.addEventListener('click', doUndo);
  dom.redoBtn?.addEventListener('click', doRedo);
  dom.loadBtn?.addEventListener('click', () => openLoadDialog(sourceTab));
  dom.exportBtn?.addEventListener('click', exportPng);
  dom.helpBtn?.addEventListener('click', openHelpDialog);
  dom.resetViewBtn?.addEventListener('click', () => {
    reset3DView();
    state.hover = null;
    clearHoverStatus();
    mark2DDirty();
  });

  // dialogs
  dom.loadClose?.addEventListener('click', () => {
    state.loadToken++;
    closeDialog(dom.loadDialog);
  });
  dom.helpClose?.addEventListener('click', () => closeDialog(dom.helpDialog));
  for (const dialog of [dom.loadDialog, dom.helpDialog, dom.draftDialog, dom.colorDialog]) {
    if (!dialog) continue;
    dialog.addEventListener('close', () => {
      if (dialog === dom.loadDialog) state.loadToken++;
      if (state.activeDialog === dialog) state.activeDialog = null;
      refreshModalBodyClass();
    });
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      if (dialog === dom.draftDialog) return;
      if (dialog === dom.loadDialog) state.loadToken++;
      closeDialog(dialog);
    });
  }
  dom.loadDialog?.addEventListener('cancel', () => {
    state.loadToken++;
  });
  dom.draftDialog?.addEventListener('cancel', (e) => e.preventDefault());

  // source tabs & online loading
  for (const tab of dom.sourceTabs) {
    tab.addEventListener('click', () => setSourceTab(tab.dataset.source));
  }
  dom.officialSubmit?.addEventListener('click', () => submitOnline('official'));
  dom.littleSubmit?.addEventListener('click', () => submitOnline('littleskin'));
  dom.officialInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitOnline('official'); }
  });
  dom.littleInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitOnline('littleskin'); }
  });

  // local files
  dom.dropzone?.addEventListener('click', () => dom.fileInput?.click());
  dom.dropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); dom.fileInput?.click(); }
  });
  dom.dropzone?.addEventListener('dragover', (e) => {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    dom.dropzone.classList.add('dragover');
  });
  dom.dropzone?.addEventListener('dragleave', () => dom.dropzone.classList.remove('dragover'));
  dom.fileInput?.addEventListener('change', () => {
    const f = dom.fileInput.files && dom.fileInput.files[0];
    if (f) loadLocalFile(f);
  });
  dom.blankBtn?.addEventListener('click', loadBlankSkin);
  dom.demoBtn?.addEventListener('click', () => loadDemoSkin({ toast: true }));

  // draft dialog
  dom.draftRestore?.addEventListener('click', () => {
    if (state.draftRecord) restoreDraftRecord(state.draftRecord);
  });
  dom.draftDiscard?.addEventListener('click', discardDraftAndLoadDemo);

  // global drag/drop
  window.addEventListener('dragenter', (e) => {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    dragDepth++;
    if (dom.dropOverlay) dom.dropOverlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFileDrag(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) {
      if (dom.dropOverlay) dom.dropOverlay.hidden = true;
      dom.dropzone?.classList.remove('dragover');
    }
  });
  window.addEventListener('drop', (e) => {
    if (!hasFileDrag(e)) return;
    e.preventDefault();
    resetDragUI();
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length) loadLocalFile(files[0]);
  });

  // keyboard
  window.addEventListener('keydown', onKeyDown);

  // misc
  dom.skinCurrent?.addEventListener('dblclick', () => openLoadDialog(sourceTab));
}

/* ---------- render loop ---------- */
function renderTick(now) {
  render2DIfNeeded();
  if (g3.inited && !g3.failed) {
    try { render3D(now / 1000); } catch (err) { console.error('3D render error', err); }
  }
  requestAnimationFrame(renderTick);
}
