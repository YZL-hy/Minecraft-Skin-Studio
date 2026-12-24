/* ============================================================
   20-render2d.js — 2D unfolded texture viewport
   ============================================================ */
const textureCanvas = document.getElementById('textureCanvas');
const textureCtx = textureCanvas.getContext('2d');
const texCanvas = document.createElement('canvas');
texCanvas.width = TEX;
texCanvas.height = TEX;
const texCanvasCtx = texCanvas.getContext('2d', { willReadFrequently: false });

let dirty2d = true;
let last2dMetrics = { fit: 8, scale: 8, offsetX: 0, offsetY: 0, W: 0, H: 0 };
let last2dDpr = 1;
const UI_FONT_STACK = (getComputedStyle(document.body).getPropertyValue('--font-sans') || '').trim()
  || '"Segoe UI", "Microsoft YaHei", sans-serif';

function mark2DDirty() { dirty2d = true; }
function reset2DDirty() { dirty2d = true; }

function fitScaleFor(W, H) {
  // Keep room for the stage chips at the top while using more horizontal space
  // on narrow layouts (otherwise a 390px phone would only fit 4px/texel).
  const marginX = 14, marginY = 36;
  const byW = (W - marginX * 2) / TEX;
  const byH = (H - marginY * 2) / TEX;
  return Math.max(3, Math.floor(Math.min(byW, byH)));
}

function get2DViewMetrics(W, H) {
  const fit = fitScaleFor(W, H);
  const scale = fit * state.zoom2d;
  const offsetX = (W - TEX * scale) / 2 + state.pan2d.x;
  const offsetY = (H - TEX * scale) / 2 + state.pan2d.y;
  return { fit, scale, offsetX, offsetY, W, H, texSize: TEX * scale };
}

function clampPan2D() {
  const rect = textureCanvas.getBoundingClientRect();
  const W = rect.width, H = rect.height;
  if (W <= 0 || H <= 0) return;
  if (state.zoom2d <= 1.001) { state.pan2d.x = 0; state.pan2d.y = 0; return; }
  const fit = fitScaleFor(W, H);
  const scale = fit * state.zoom2d;
  const texSize = TEX * scale;
  const minVisible = 96;
  const limX = Math.max(0, (W + texSize) / 2 - minVisible);
  const limY = Math.max(0, (H + texSize) / 2 - minVisible);
  state.pan2d.x = clamp(state.pan2d.x, -limX, limX);
  state.pan2d.y = clamp(state.pan2d.y, -limY, limY);
}

function updateZoomLabel() {
  const el = document.getElementById('zoomLabel');
  if (el) el.textContent = Math.round(state.zoom2d * 100) + '%';
  const fitBtn = document.getElementById('zoomFitBtn');
  if (fitBtn) fitBtn.classList.toggle('is-active', state.zoom2d <= 1.001);
}

function applyZoom2D(newZoom, anchorClientX, anchorClientY) {
  const rect = textureCanvas.getBoundingClientRect();
  const W = rect.width, H = rect.height;
  if (W <= 0 || H <= 0) return;
  const old = get2DViewMetrics(W, H);
  const ax = (anchorClientX == null ? rect.left + W / 2 : anchorClientX) - rect.left;
  const ay = (anchorClientY == null ? rect.top + H / 2 : anchorClientY) - rect.top;
  const texX = (ax - old.offsetX) / old.scale;
  const texY = (ay - old.offsetY) / old.scale;
  const z = clamp(newZoom, ZOOM_MIN, ZOOM_MAX);
  if (Math.abs(z - state.zoom2d) < 1e-4) return;
  state.zoom2d = z;
  if (z <= 1.001) {
    state.pan2d.x = 0;
    state.pan2d.y = 0;
  } else {
    const newScale = old.fit * z;
    const centeredX = (W - TEX * newScale) / 2;
    const centeredY = (H - TEX * newScale) / 2;
    state.pan2d.x = ax - texX * newScale - centeredX;
    state.pan2d.y = ay - texY * newScale - centeredY;
    clampPan2D();
  }
  updateZoomLabel();
  mark2DDirty();
}

function zoom2DBy(factor, anchorClientX, anchorClientY) {
  applyZoom2D(state.zoom2d * factor, anchorClientX, anchorClientY);
}
function reset2DView() {
  state.zoom2d = 1;
  state.pan2d.x = 0;
  state.pan2d.y = 0;
  updateZoomLabel();
  mark2DDirty();
}

function resize2DCanvas() {
  const rect = textureCanvas.getBoundingClientRect();
  const W = Math.max(1, Math.round(rect.width));
  const H = Math.max(1, Math.round(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const bw = Math.max(1, Math.round(rect.width * dpr));
  const bh = Math.max(1, Math.round(rect.height * dpr));
  if (textureCanvas.width !== bw || textureCanvas.height !== bh) {
    textureCanvas.width = bw;
    textureCanvas.height = bh;
  }
  last2dDpr = dpr;
  last2dMetrics = get2DViewMetrics(rect.width, rect.height);
  mark2DDirty();
}

function texelFromClient2D(clientX, clientY) {
  const rect = textureCanvas.getBoundingClientRect();
  const W = rect.width, H = rect.height;
  const view = get2DViewMetrics(W, H);
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  const tx = Math.floor((x - view.offsetX) / view.scale);
  const ty = Math.floor((y - view.offsetY) / view.scale);
  const inTex = tx >= 0 && ty >= 0 && tx < TEX && ty < TEX;
  const region = inTex ? regionAt(scene, tx, ty) : null;
  return { x, y, tx, ty, inTex, region, view, inside: x >= 0 && y >= 0 && x <= W && y <= H };
}

function formatRgbaForCss(c) {
  return rgbaCss(c[0], c[1], c[2], c[3] / 255);
}

function drawRegionUnderlay(ctx, region, view) {
  const s = view.scale;
  const x = view.offsetX + region.x * s;
  const y = view.offsetY + region.y * s;
  const w = region.w * s;
  const h = region.h * s;
  const base = hexToRgb(region.color);
  const isOverlay = region.layer === 'overlay';
  ctx.fillStyle = rgbaCss(base.r, base.g, base.b, isOverlay ? GUIDE_OVERLAY_ALPHA : GUIDE_BASE_ALPHA);
  ctx.fillRect(x, y, w, h);
  if (isOverlay) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.strokeStyle = rgbaCss(base.r, base.g, base.b, 0.15);
    ctx.lineWidth = 1;
    const step = 6;
    for (let d = -h; d < w + h; d += step) {
      ctx.beginPath();
      ctx.moveTo(x + d, y + h);
      ctx.lineTo(x + d + h, y);
      ctx.stroke();
    }
    ctx.restore();
  }
  // Labels live under the texture so opaque skin pixels are never covered.
  const fs = clamp(Math.round(s * 0.82), 7, 11);
  if (w >= fs * 1.6 && h >= fs + 2) {
    ctx.save();
    ctx.font = `600 ${fs}px ${UI_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let text = region.partShort + region.faceShort + (isOverlay ? '+' : '');
    if (ctx.measureText(text).width > w - 4) text = region.partShort + region.faceShort;
    if (ctx.measureText(text).width > w - 4) text = region.faceShort;
    if (ctx.measureText(text).width <= w - 2) {
      ctx.fillStyle = rgbaCss(base.r, base.g, base.b, isOverlay ? 0.66 : 0.52);
      ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
    }
    ctx.restore();
  }
}

function drawRegionBorders(ctx, region, view) {
  const s = view.scale;
  const x = Math.round(view.offsetX + region.x * s);
  const y = Math.round(view.offsetY + region.y * s);
  const x2 = Math.round(view.offsetX + (region.x + region.w) * s);
  const y2 = Math.round(view.offsetY + (region.y + region.h) * s);
  const base = hexToRgb(region.color);
  const isOverlay = region.layer === 'overlay';
  ctx.save();
  ctx.lineWidth = 1;
  ctx.strokeStyle = rgbaCss(base.r, base.g, base.b, isOverlay ? 0.46 : 0.24);
  ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, x2 - x - 1), Math.max(1, y2 - y - 1));
  ctx.restore();
}

function drawCheckerInside(ctx, x, y, size) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, size, size);
  ctx.clip();
  const cs = 12;
  for (let yy = 0; yy < size; yy += cs) {
    for (let xx = 0; xx < size; xx += cs) {
      const even = (Math.floor(xx / cs) + Math.floor(yy / cs)) % 2 === 0;
      ctx.fillStyle = even ? '#0b1016' : '#0e141c';
      ctx.fillRect(x + xx, y + yy, Math.min(cs, size - xx), Math.min(cs, size - yy));
    }
  }
  ctx.restore();
}

function render2D() {
  const rect = textureCanvas.getBoundingClientRect();
  const W = rect.width, H = rect.height;
  if (W <= 0 || H <= 0) return;
  if (textureCanvas.width < 2 || textureCanvas.height < 2) resize2DCanvas();
  const view = get2DViewMetrics(W, H);
  last2dMetrics = view;
  const sx = textureCanvas.width / W;
  const sy = textureCanvas.height / H;
  const ctx = textureCtx;
  ctx.setTransform(sx, 0, 0, sy, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = false;

  // Studio backdrop
  ctx.fillStyle = '#080b0f';
  ctx.fillRect(0, 0, W, H);
  const cxp = view.offsetX + view.texSize / 2;
  const cyp = view.offsetY + view.texSize / 2;
  const glow = ctx.createRadialGradient(cxp, cyp, view.texSize * 0.08, cxp, cyp, Math.max(W, H) * 0.62);
  glow.addColorStop(0, 'rgba(45,212,191,0.065)');
  glow.addColorStop(0.55, 'rgba(22,54,60,0.025)');
  glow.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // Texture plate shadow + plate
  const tx0 = view.offsetX, ty0 = view.offsetY, ts = view.texSize;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = '#0b0f15';
  ctx.fillRect(tx0, ty0, ts, ts);
  ctx.restore();
  drawCheckerInside(ctx, tx0, ty0, ts);

  // Guide underlay (opaque pixels of the skin will cover it, as designed)
  if (state.guide) {
    for (const region of scene.regions) drawRegionUnderlay(ctx, region, view);
  }

  // Skin texture
  const img = new ImageData(new Uint8ClampedArray(state.pixels), TEX, TEX);
  texCanvasCtx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(texCanvas, tx0, ty0, ts, ts);

  // Thin region borders sit above the texture so zones stay visible when painted.
  if (state.guide) {
    for (const region of scene.regions) drawRegionBorders(ctx, region, view);
  }

  // Outer plate border
  ctx.strokeStyle = 'rgba(255,255,255,0.13)';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(tx0) + 0.5, Math.round(ty0) + 0.5, Math.round(ts) - 1, Math.round(ts) - 1);

  // Hover cursor (screen-space, works for both 2D and 3D hover targets)
  const hover = state.hover;
  if (hover && hover.tx >= 0 && hover.ty >= 0) {
    const hx = Math.round(view.offsetX + hover.tx * view.scale);
    const hy = Math.round(view.offsetY + hover.ty * view.scale);
    const hsz = Math.max(2, Math.round(view.scale));
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(hx, hy, hsz, hsz);
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.lineWidth = 3;
    ctx.strokeRect(hx + 1.5, hy + 1.5, hsz - 3, hsz - 3);
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(hx + 1.5, hy + 1.5, hsz - 3, hsz - 3);
    ctx.restore();
  }
}

function render2DIfNeeded() {
  if (!dirty2d) return;
  dirty2d = false;
  try {
    render2D();
  } catch (err) {
    console.error('2D render error', err);
  }
}
