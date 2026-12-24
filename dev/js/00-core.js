/* ============================================================
   00-core.js — constants, UV geometry, conversions, utilities
   ============================================================ */
const TEX = 64;
const TEX_PIXELS = TEX * TEX;
const PIXEL_BYTES = TEX_PIXELS * 4;
const FACE_ORDER = ['front', 'back', 'left', 'right', 'top', 'bottom'];
const FACE_LABELS = { front: '正面', back: '背面', left: '左侧', right: '右侧', top: '顶面', bottom: '底面' };
const FACE_SHORT = { front: '前', back: '后', left: '左', right: '右', top: '顶', bottom: '底' };
const FACE_NORMALS = {
  front: [0, 0, 1], back: [0, 0, -1],
  left: [1, 0, 0], right: [-1, 0, 0],
  top: [0, 1, 0], bottom: [0, -1, 0],
};
const MIRROR_PART = {
  head: 'head', body: 'body',
  rightArm: 'leftArm', leftArm: 'rightArm',
  rightLeg: 'leftLeg', leftLeg: 'rightLeg',
};
const LIMB_KEYS = ['rightArm', 'leftArm', 'rightLeg', 'leftLeg'];

/* Part definitions. UV origins are the top-left of each 8×8×8 / 8×12×4 style
   base box in the 64×64 texture. `expand` is the total outward growth of the
   outer layer (head 1px, body/arms/legs 0.5px), matching vanilla geometry. */
const PART_META = [
  { key: 'head', label: '头部', short: '头', color: '#60a5fa', baseUV: [0, 0], overlayUV: [32, 0], dims: [8, 8, 8], expand: 1, pos: [0, 28, 0] },
  { key: 'body', label: '躯干', short: '身', color: '#f59e0b', baseUV: [16, 16], overlayUV: [16, 32], dims: [8, 12, 4], expand: 0.5, pos: [0, 18, 0] },
  { key: 'rightArm', label: '右臂', short: '右臂', color: '#34d399', baseUV: [40, 16], overlayUV: [40, 32], dims: [4, 12, 4], expand: 0.5, pos: [-6, 18, 0] },
  { key: 'leftArm', label: '左臂', short: '左臂', color: '#22d3ee', baseUV: [32, 48], overlayUV: [48, 48], dims: [4, 12, 4], expand: 0.5, pos: [6, 18, 0] },
  { key: 'rightLeg', label: '右腿', short: '右腿', color: '#c084fc', baseUV: [0, 16], overlayUV: [0, 32], dims: [4, 12, 4], expand: 0.5, pos: [-2, 6, 0] },
  { key: 'leftLeg', label: '左腿', short: '左腿', color: '#f472b6', baseUV: [16, 48], overlayUV: [0, 48], dims: [4, 12, 4], expand: 0.5, pos: [2, 6, 0] },
];

const GUIDE_BASE_ALPHA = 0.065;
const GUIDE_OVERLAY_ALPHA = 0.10;
const MIRROR_LABELS = { off: '关闭', face: '当前面', body: '身体左右' };
const TOOL_LABELS = { brush: '铅笔', eraser: '橡皮', bucket: '油漆桶', eyedropper: '取色器' };

const PALETTE_PRESETS = [
  '#f2c9a2', '#d9a47a', '#b97e55', '#7d5037', '#3d2a20', '#1b1512',
  '#f5f1e8', '#c9d2dc', '#8a97a8', '#4b5563', '#1f2937', '#0d1117',
  '#2f6b5e', '#245247', '#3e8877', '#e0a84a', '#c58d35', '#8a5a35',
  '#3a3f4b', '#5a3f2e', '#b33a3a', '#e05d5d', '#e8b84a', '#e86a92',
  '#5b8def', '#3b5bdb', '#7c5cff', '#b07cf0', '#3ddc97', '#34d399',
];

/* ---------- numeric helpers ---------- */
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function lerp(a, b, t) { return a + (b - a) * t; }
function vecAdd(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
function vecSub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function vecScale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
function vecDot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function vecCross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function vecLen(a) { return Math.hypot(a[0], a[1], a[2]); }
function vecNorm(a) { const l = vecLen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

/* ---------- colour helpers ---------- */
function normalizeHex(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(s)) s = s.split('').map(c => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(s)) return null;
  return '#' + s.toUpperCase();
}
function hexToRgb(hex) {
  const h = normalizeHex(hex) || '#000000';
  return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) };
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase();
}
/* RGB (0–255) ↔ HSV (H 0–360, S/V 0–100). Kept as plain numbers so the colour
   dialog can hold hue/saturation while value is zero without losing the pick. */
function rgbToHsv(r, g, b) {
  const rr = clamp(Number(r), 0, 255) / 255;
  const gg = clamp(Number(g), 0, 255) / 255;
  const bb = clamp(Number(b), 0, 255) / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const d = max - min;
  let h = 0;
  if (d > 1e-9) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max <= 1e-9 ? 0 : (d / max) * 100, v: max * 100 };
}
function hsvToRgb(h, s, v) {
  const hh = ((Number(h) % 360) + 360) % 360;
  const ss = clamp(Number(s), 0, 100) / 100;
  const vv = clamp(Number(v), 0, 100) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let r = 0, g = 0, b = 0;
  if (hh < 60) { r = c; g = x; }
  else if (hh < 120) { r = x; g = c; }
  else if (hh < 180) { g = c; b = x; }
  else if (hh < 240) { g = x; b = c; }
  else if (hh < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}
function rgbaCss(r, g, b, a) { return `rgba(${r | 0}, ${g | 0}, ${b | 0}, ${Math.max(0, Math.min(1, a))})`; }
function parseRgbaCss(str) {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?\s*\)/i.exec(str || '');
  if (!m) return null;
  return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
}

/* ---------- bytes / base64 ---------- */
function bytesToBase64(bytes) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + chunk, bytes.length)));
  }
  return btoa(out);
}
function base64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function formatTime(ts) {
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function sanitizeFilename(name) {
  let s = (name || 'skin').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
  s = s.replace(/\s+/g, '-').slice(0, 48);
  return s || 'skin';
}
function uid() { return Math.random().toString(36).slice(2, 9); }

/* ============================================================
   UV layout
   For a box with UV origin (u,v) and bounding size (w,h,d):
     +x / left  (character's left side):  u+w+d .. u+w+2d, v+d .. v+d+h
     -x / right (character's right side): u     .. u+d,    v+d .. v+d+h
     +y / top:                            u+d   .. u+d+w,  v   .. v+d
     -y / bottom:                         u+w+d .. u+w+2d, v   .. v+d
     +z / front:                          u+d   .. u+d+w,  v+d .. v+d+h
     -z / back:                           u+w+2d.. u+2w+2d,v+d .. v+d+h
   ============================================================ */
function faceRects(u, v, w, h, d) {
  return {
    front:  { x: u + d,          y: v + d, w: w, h: h },
    back:   { x: u + w + 2 * d,  y: v + d, w: w, h: h },
    left:   { x: u + w + d,      y: v + d, w: d, h: h },
    right:  { x: u,              y: v + d, w: d, h: h },
    top:    { x: u + d,          y: v,     w: w, h: d },
    bottom: { x: u + w + d,      y: v,     w: w, h: d },
  };
}

function getPartDefs(model) {
  const armW = model === 'slim' ? 3 : 4;
  const armX = 4 + armW / 2;
  return PART_META.map(p => {
    const def = {
      ...p,
      baseUV: p.baseUV.slice(),
      overlayUV: p.overlayUV.slice(),
      dims: p.dims.slice(),
      pos: p.pos.slice(),
    };
    if (p.key === 'rightArm') { def.dims = [armW, 12, 4]; def.pos = [-armX, 18, 0]; }
    if (p.key === 'leftArm') { def.dims = [armW, 12, 4]; def.pos = [armX, 18, 0]; }
    return def;
  });
}

function getFaceRect(model, partKey, layer, face) {
  const part = getPartDefs(model).find(p => p.key === partKey);
  if (!part) return null;
  const uv = layer === 'overlay' ? part.overlayUV : part.baseUV;
  return faceRects(uv[0], uv[1], part.dims[0], part.dims[1], part.dims[2])[face];
}

/* Build the 3D face corners for a box. Corner order is always:
   [top-left, top-right, bottom-left, bottom-right] with texture-invariant
   orientation validated against the vanilla/skinview3d UV mapping. */
function faceCorners(pos, dims, face) {
  const [cx, cy, cz] = pos;
  const [w, h, d] = dims;
  const x0 = cx - w / 2, x1 = cx + w / 2;
  const y0 = cy - h / 2, y1 = cy + h / 2;
  const z0 = cz - d / 2, z1 = cz + d / 2;
  switch (face) {
    case 'front':  return [[x0, y1, z1], [x1, y1, z1], [x0, y0, z1], [x1, y0, z1]];
    case 'back':   return [[x1, y1, z0], [x0, y1, z0], [x1, y0, z0], [x0, y0, z0]];
    case 'left':   return [[x1, y1, z1], [x1, y1, z0], [x1, y0, z1], [x1, y0, z0]];
    case 'right':  return [[x0, y1, z0], [x0, y1, z1], [x0, y0, z0], [x0, y0, z1]];
    case 'top':    return [[x0, y1, z0], [x1, y1, z0], [x0, y1, z1], [x1, y1, z1]];
    case 'bottom': return [[x0, y0, z0], [x1, y0, z0], [x0, y0, z1], [x1, y0, z1]];
    default: return null;
  }
}

function pointOnFace(face, u, v) {
  const [tl, tr, bl] = face.corners;
  return [
    tl[0] + u * (tr[0] - tl[0]) + v * (bl[0] - tl[0]),
    tl[1] + u * (tr[1] - tl[1]) + v * (bl[1] - tl[1]),
    tl[2] + u * (tr[2] - tl[2]) + v * (bl[2] - tl[2]),
  ];
}

/* Project a 3D point onto a face; returns local (u,v) when the point lies on
   the face's rectangle (within a small tolerance). */
function projectToFace(face, p, tol = 0.004) {
  const [tl, tr, bl] = face.corners;
  const e1 = vecSub(tr, tl);
  const e2 = vecSub(bl, tl);
  const dp = vecSub(p, tl);
  const n = vecCross(e1, e2);
  const nl = vecLen(n);
  if (nl < 1e-9) return null;
  const planeDist = Math.abs(vecDot(dp, n)) / nl;
  if (planeDist > tol) return null;
  const l1 = vecDot(e1, e1);
  const l2 = vecDot(e2, e2);
  if (l1 < 1e-9 || l2 < 1e-9) return null;
  const u = vecDot(dp, e1) / l1;
  const v = vecDot(dp, e2) / l2;
  if (u < -0.0005 || u > 1.0005 || v < -0.0005 || v > 1.0005) return null;
  return { u: clamp(u, 0, 1), v: clamp(v, 0, 1) };
}

function buildMirrorMap(scene) {
  const map = new Map();
  const faces = scene.faces;
  for (const f of faces) {
    const r = f.region;
    for (let ty = r.y; ty < r.y + r.h; ty++) {
      for (let tx = r.x; tx < r.x + r.w; tx++) {
        const u = (tx + 0.5 - r.x) / r.w;
        const v = (ty + 0.5 - r.y) / r.h;
        const p = pointOnFace(f, u, v);
        const mp = [-p[0], p[1], p[2]];
        const targetPart = MIRROR_PART[f.part];
        let hit = null;
        for (const tf of faces) {
          if (tf.part !== targetPart || tf.layer !== f.layer) continue;
          const local = projectToFace(tf, mp);
          if (local) { hit = { face: tf, ...local }; break; }
        }
        if (!hit) continue;
        const reg = hit.face.region;
        const tx2 = clamp(Math.floor(reg.x + hit.u * reg.w), reg.x, reg.x + reg.w - 1);
        const ty2 = clamp(Math.floor(reg.y + hit.v * reg.h), reg.y, reg.y + reg.h - 1);
        map.set(`${f.layer}:${ty * TEX + tx}`, {
          layer: f.layer, part: hit.face.part, face: hit.face.face, tx: tx2, ty: ty2,
        });
      }
    }
  }
  return map;
}

function buildScene(model) {
  const parts = getPartDefs(model);
  const regions = [];
  const faces = [];
  for (const part of parts) {
    for (const layer of ['base', 'overlay']) {
      const uv = layer === 'overlay' ? part.overlayUV : part.baseUV;
      const uvDims = part.dims;
      const geoDims = layer === 'overlay' ? part.dims.map(v => v + part.expand) : part.dims;
      const rects = faceRects(uv[0], uv[1], uvDims[0], uvDims[1], uvDims[2]);
      for (const faceName of FACE_ORDER) {
        const rr = rects[faceName];
        const region = {
          id: regions.length,
          part: part.key,
          layer,
          face: faceName,
          x: rr.x, y: rr.y, w: rr.w, h: rr.h,
          partLabel: part.label,
          partShort: part.short,
          color: part.color,
          faceLabel: FACE_LABELS[faceName],
          faceShort: FACE_SHORT[faceName],
        };
        regions.push(region);
        const corners = faceCorners(part.pos, geoDims, faceName);
        const cx = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) / 4;
        const cy = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) / 4;
        const cz = (corners[0][2] + corners[1][2] + corners[2][2] + corners[3][2]) / 4;
        faces.push({
          id: faces.length,
          part: part.key,
          layer,
          face: faceName,
          region,
          corners,
          normal: FACE_NORMALS[faceName],
          center: [cx, cy, cz],
          texX: rr.x, texY: rr.y, texW: rr.w, texH: rr.h,
          partLabel: part.label,
          color: part.color,
        });
      }
    }
  }
  const regionMap = new Int16Array(TEX_PIXELS).fill(-1);
  for (const r of regions) {
    for (let yy = r.y; yy < r.y + r.h; yy++) {
      for (let xx = r.x; xx < r.x + r.w; xx++) regionMap[yy * TEX + xx] = r.id;
    }
  }
  const baseFaces = faces.filter(f => f.layer === 'base');
  const overlayFaces = faces.filter(f => f.layer === 'overlay');
  const scene = { model, parts, regions, regionMap, faces, baseFaces, overlayFaces, mirrorMap: null };
  scene.mirrorMap = buildMirrorMap(scene);
  return scene;
}

function findFace(scene, part, layer, face) {
  return scene.faces.find(f => f.part === part && f.layer === layer && f.face === face) || null;
}
function regionAt(scene, x, y) {
  if (x < 0 || y < 0 || x >= TEX || y >= TEX) return null;
  const id = scene.regionMap[y * TEX + x];
  return id >= 0 ? scene.regions[id] : null;
}

/* ============================================================
   Pixel import / legacy conversion / matte cleaning
   ============================================================ */
function pixelIndex(x, y) { return (y * TEX + x) * 4; }

function copyPixel(dst, dx, dy, src, sx, sy) {
  const di = pixelIndex(dx, dy), si = pixelIndex(sx, sy);
  dst[di] = src[si]; dst[di + 1] = src[si + 1]; dst[di + 2] = src[si + 2]; dst[di + 3] = src[si + 3];
}

/* Legacy 64×32 → 64×64. Vanilla mirroring: for each face of the right limb,
   copy it horizontally flipped into the corresponding face of the left limb;
   the two side faces are swapped (right→left, left→right). */
function convertLegacy64x32(src) {
  const out = new Uint8ClampedArray(PIXEL_BYTES);
  out.set(src.subarray(0, 64 * 32 * 4), 0);
  const limbs = [
    { srcUV: [0, 16], dstUV: [16, 48] },   // right leg → left leg
    { srcUV: [40, 16], dstUV: [32, 48] },  // right arm → left arm
  ];
  const faceSwap = { front: 'front', back: 'back', top: 'top', bottom: 'bottom', right: 'left', left: 'right' };
  for (const limb of limbs) {
    const srcRects = faceRects(limb.srcUV[0], limb.srcUV[1], 4, 12, 4);
    const dstRects = faceRects(limb.dstUV[0], limb.dstUV[1], 4, 12, 4);
    for (const sf of FACE_ORDER) {
      const df = faceSwap[sf];
      const sr = srcRects[sf], dr = dstRects[df];
      for (let yy = 0; yy < sr.h; yy++) {
        for (let xx = 0; xx < sr.w; xx++) {
          const sx = sr.x + xx, sy = sr.y + yy;
          if (sx >= 64 || sy >= 32) continue;
          const dx = dr.x + (sr.w - 1 - xx);
          const dy = dr.y + yy;
          copyPixel(out, dx, dy, src, sx, sy);
        }
      }
    }
  }
  return out;
}

let _overlayMaskCache = null;
function getOverlayMask() {
  if (_overlayMaskCache) return _overlayMaskCache;
  const mask = new Uint8Array(TEX_PIXELS);
  for (const model of ['classic', 'slim']) {
    for (const part of getPartDefs(model)) {
      const uv = part.overlayUV;
      const rects = faceRects(uv[0], uv[1], part.dims[0], part.dims[1], part.dims[2]);
      for (const rr of Object.values(rects)) {
        for (let yy = rr.y; yy < rr.y + rr.h; yy++) {
          for (let xx = rr.x; xx < rr.x + rr.w; xx++) mask[yy * TEX + xx] = 1;
        }
      }
    }
  }
  _overlayMaskCache = mask;
  return mask;
}

/* Per README: transparency is keyed off the upper-left pixel; if it is opaque
   (a matte), remove exact matches only inside transparent components
   (overlay regions, incl. helm in legacy skins). */
function cleanMatte(pixels) {
  const r = pixels[0], g = pixels[1], b = pixels[2], a = pixels[3];
  if (a === 0) return 0;
  const mask = getOverlayMask();
  let count = 0;
  for (let i = 0; i < TEX_PIXELS; i++) {
    if (!mask[i]) continue;
    const j = i * 4;
    if (pixels[j] === r && pixels[j + 1] === g && pixels[j + 2] === b && pixels[j + 3] === a) {
      pixels[j] = 0; pixels[j + 1] = 0; pixels[j + 2] = 0; pixels[j + 3] = 0;
      count++;
    }
  }
  return count;
}

/* Arm-layout conversion: classic 4px ↔ slim 3px. For each arm, base and
   overlay: depth faces (left/right) copy unchanged; front/back/top/bottom
   resample width with centre-aligned nearest-neighbour. The target 16×16 arm
   UV block is cleared first, so dead columns end up transparent. */
function convertArmLayout(src, fromModel, toModel) {
  if (fromModel === toModel) return new Uint8ClampedArray(src);
  const out = new Uint8ClampedArray(src);
  const fromParts = getPartDefs(fromModel);
  const toParts = getPartDefs(toModel);
  const widthFaces = new Set(['front', 'back', 'top', 'bottom']);
  const armBlocks = {
    rightArm: { base: [40, 16, 16, 16], overlay: [40, 32, 16, 16] },
    leftArm: { base: [32, 48, 16, 16], overlay: [48, 48, 16, 16] },
  };
  for (const armKey of ['rightArm', 'leftArm']) {
    for (const layer of ['base', 'overlay']) {
      const srcPart = fromParts.find(p => p.key === armKey);
      const dstPart = toParts.find(p => p.key === armKey);
      const srcUV = layer === 'overlay' ? srcPart.overlayUV : srcPart.baseUV;
      const dstUV = layer === 'overlay' ? dstPart.overlayUV : dstPart.baseUV;
      const wS = srcPart.dims[0], wT = dstPart.dims[0];
      const srcRects = faceRects(srcUV[0], srcUV[1], wS, 12, 4);
      const dstRects = faceRects(dstUV[0], dstUV[1], wT, 12, 4);
      const [bx, by, bw, bh] = armBlocks[armKey][layer];
      for (let yy = by; yy < by + bh; yy++) {
        for (let xx = bx; xx < bx + bw; xx++) {
          const j = pixelIndex(xx, yy);
          out[j] = 0; out[j + 1] = 0; out[j + 2] = 0; out[j + 3] = 0;
        }
      }
      for (const face of FACE_ORDER) {
        const sr = srcRects[face], dr = dstRects[face];
        if (widthFaces.has(face)) {
          for (let yy = 0; yy < dr.h; yy++) {
            for (let xx = 0; xx < dr.w; xx++) {
              const sxLocal = Math.min(sr.w - 1, Math.floor((xx + 0.5) * sr.w / dr.w));
              copyPixel(out, dr.x + xx, dr.y + yy, src, sr.x + sxLocal, sr.y + yy);
            }
          }
        } else {
          // Side faces are depth × height (4 × 12) in both layouts; copy as-is.
          for (let yy = 0; yy < dr.h; yy++) {
            for (let xx = 0; xx < dr.w; xx++) {
              copyPixel(out, dr.x + xx, dr.y + yy, src, sr.x + xx, sr.y + yy);
            }
          }
        }
      }
    }
  }
  return out;
}

/* Heuristic for local / metadata-less 64×64 skins: slim arms never read the
   right arm's x=54–55 base columns or the left arm's x=46–47 base columns;
   classic arms use those columns for the back face. If both dead zones are
   fully transparent while the arm bases still contain art, treat the texture
   as slim. Inferred layouts can always be corrected non-destructively with
   the "仅标记，不转换" action in the arm-layout popover. */
function detectSlimLayout(pixels) {
  // Right arm back-face dead columns: x=54–55, y=20..31.
  for (let y = 20; y < 32; y++) {
    for (const x of [54, 55]) {
      if (pixels[(y * TEX + x) * 4 + 3] !== 0) return false;
    }
  }
  // Left arm back-face dead columns: x=46–47, y=52..63.
  // (x=46–47 at y=20..31 belongs to the right arm's front face, so those rows
  // must NOT be checked against the left-arm dead zone.)
  for (let y = 52; y < 64; y++) {
    for (const x of [46, 47]) {
      if (pixels[(y * TEX + x) * 4 + 3] !== 0) return false;
    }
  }
  let armOpaque = 0;
  for (let y = 16; y < 32; y++) {
    for (let x = 40; x < 56; x++) {
      if (pixels[(y * TEX + x) * 4 + 3] !== 0) armOpaque++;
    }
  }
  for (let y = 48; y < 64; y++) {
    for (let x = 32; x < 48; x++) {
      if (pixels[(y * TEX + x) * 4 + 3] !== 0) armOpaque++;
    }
  }
  return armOpaque > 0;
}

/* ============================================================
   Demo skin (inlined raw RGBA base64 by build.py)
   ============================================================ */
let _demoPixelsCache = null;
function getDemoPixels() {
  if (_demoPixelsCache) return new Uint8ClampedArray(_demoPixelsCache);
  try {
    if (typeof DEMO_RGBA_B64 === 'string' && DEMO_RGBA_B64.length > 100) {
      const bytes = base64ToBytes(DEMO_RGBA_B64);
      if (bytes.length === PIXEL_BYTES) {
        _demoPixelsCache = new Uint8ClampedArray(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        return new Uint8ClampedArray(_demoPixelsCache);
      }
    }
  } catch (err) {
    console.warn('demo decode failed', err);
  }
  return blankPixels();
}
function blankPixels() { return new Uint8ClampedArray(PIXEL_BYTES); }

/* ============================================================
   Matrix helpers (WebGL column-major)
   ============================================================ */
function mat4Identity() { return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); }
function mat4Perspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}
function mat4LookAt(eye, target, up) {
  const z = vecNorm(vecSub(eye, target));
  const x = vecNorm(vecCross(up, z));
  const y = vecCross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -vecDot(x, eye), -vecDot(y, eye), -vecDot(z, eye), 1,
  ]);
}
function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}
