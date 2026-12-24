/* ============================================================
   30-webgl3d.js — native WebGL preview, picking & highlight
   ============================================================ */
const view3dCanvas = document.getElementById('view3dCanvas');
const view3dStage = document.getElementById('view3dStage');
const webglFallback = document.getElementById('webglFallback');

const FOV_3D = 32 * Math.PI / 180;
const CAM_TARGET = [0, 16.5, 0];
const CAM_NEAR = 0.5;
const CAM_FAR = 500;
const HOVER_PULSE_HZ = 0.5;
const GHOST_COLOR = [1.0, 0.80, 0.42];
const PULSE_COLOR = [1.0, 0.93, 0.72];
const BASE_HOVER_COLOR = [0.78, 1.0, 0.96];

const g3 = {
  gl: null,
  inited: false,
  failed: false,
  errors: [],
  mainBuffer: null,
  bgBuffer: null,
  texture: null,
  progs: {},
  uniforms: {},
  geometryDirty: true,
  geometryModel: null,
  textureDirty: true,
  faceOffsets: new Map(),
  baseVertexCount: 0,
  overlayVertexStart: 0,
  overlayVertexCount: 0,
  cssW: 1,
  cssH: 1,
  width: 1,
  height: 1,
  lastResizeKey: '',
};

/* ---------- shaders ---------- */
const VS_BG = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;
const FS_BG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform vec2 uRes;
void main() {
  vec2 p = vUv;
  float aspect = uRes.x / max(uRes.y, 1.0);
  vec3 top = vec3(0.070, 0.088, 0.120);
  vec3 bot = vec3(0.022, 0.028, 0.038);
  vec3 col = mix(bot, top, smoothstep(0.0, 1.0, p.y));
  vec2 q = vec2((p.x - 0.5) * aspect, p.y - 0.55);
  float d = length(q);
  col += vec3(0.055, 0.18, 0.17) * (1.0 - smoothstep(0.0, 0.72, d));
  vec2 q2 = vec2((p.x - 0.86) * aspect, p.y - 0.86);
  col += vec3(0.13, 0.09, 0.028) * (1.0 - smoothstep(0.0, 0.56, length(q2)));
  vec2 g = vec2((p.x - 0.5) * aspect / 0.32, (p.y - 0.118) / 0.055);
  col = mix(col, vec3(0.010, 0.014, 0.020), (1.0 - smoothstep(0.0, 1.0, length(g))) * 0.62);
  float vig = 1.0 - smoothstep(0.35, 0.86, length(p - 0.5));
  col *= mix(0.74, 1.0, vig);
  gl_FragColor = vec4(col, 1.0);
}
`;
const VS_TEXTURED = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec2 aTexPix;
attribute vec4 aRect;
uniform mat4 uMVP;
varying vec3 vNormal;
varying vec2 vTexPix;
varying vec4 vRect;
void main() {
  vNormal = aNormal;
  vTexPix = aTexPix;
  vRect = aRect;
  gl_Position = uMVP * vec4(aPos, 1.0);
}
`;
const FS_TEXTURED = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vNormal;
varying vec2 vTexPix;
varying vec4 vRect;
uniform sampler2D uTex;
uniform float uAlpha;
void main() {
  vec2 p = clamp(floor(vTexPix + 0.0001), vRect.xy, vRect.zw - vec2(1.0));
  vec4 c = texture2D(uTex, (p + 0.5) / 64.0);
  if (c.a < 0.02) discard;
  vec3 n = normalize(vNormal);
  float d = abs(dot(n, normalize(vec3(0.25, 0.62, 0.78))));
  float shade = 0.80 + 0.20 * d;
  gl_FragColor = vec4(c.rgb * shade, c.a * uAlpha);
}
`;
const FS_GHOST = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec3 vNormal;
varying vec2 vTexPix;
varying vec4 vRect;
uniform sampler2D uTex;
uniform float uGhostAlpha;
uniform vec3 uGhostColor;
void main() {
  vec2 p = clamp(floor(vTexPix + 0.0001), vRect.xy, vRect.zw - vec2(1.0));
  float ta = texture2D(uTex, (p + 0.5) / 64.0).a;
  vec3 n = normalize(vNormal);
  float d = abs(dot(n, normalize(vec3(0.25, 0.62, 0.78))));
  float shade = 0.84 + 0.16 * d;
  float alpha = uGhostAlpha * mix(1.0, 0.30, ta) * shade;
  gl_FragColor = vec4(uGhostColor, alpha);
}
`;
const VS_FLAT = `
attribute vec3 aPos;
attribute vec3 aNormal;
uniform mat4 uMVP;
uniform float uLift;
void main() {
  gl_Position = uMVP * vec4(aPos + aNormal * uLift, 1.0);
}
`;
const FS_FLAT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec4 uColor;
void main() {
  gl_FragColor = uColor;
}
`;

/* ---------- initialization ---------- */
function compileShader(gl, type, source) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh) || 'unknown shader error';
    gl.deleteShader(sh);
    throw new Error('Shader compile failed: ' + log);
  }
  return sh;
}
function createProgram(gl, vsSource, fsSource, name) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.bindAttribLocation(prog, 0, 'aPos');
  gl.bindAttribLocation(prog, 1, 'aNormal');
  gl.bindAttribLocation(prog, 2, 'aTexPix');
  gl.bindAttribLocation(prog, 3, 'aRect');
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error('Program link failed (' + name + '): ' + log);
  }
  return prog;
}
function getUniforms(gl, prog, names) {
  const out = {};
  for (const n of names) out[n] = gl.getUniformLocation(prog, n);
  return out;
}

function init3D() {
  if (g3.inited && !g3.failed) return true;
  try {
    const gl = view3dCanvas.getContext('webgl', {
      alpha: false,
      antialias: true,
      depth: true,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL unavailable');
    g3.gl = gl;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.disable(gl.CULL_FACE);
    gl.depthFunc(gl.LEQUAL);
    g3.progs.bg = createProgram(gl, VS_BG, FS_BG, 'background');
    g3.progs.tex = createProgram(gl, VS_TEXTURED, FS_TEXTURED, 'textured');
    g3.progs.ghost = createProgram(gl, VS_TEXTURED, FS_GHOST, 'ghost');
    g3.progs.flat = createProgram(gl, VS_FLAT, FS_FLAT, 'highlight');
    g3.uniforms.bg = getUniforms(gl, g3.progs.bg, ['uRes']);
    g3.uniforms.tex = getUniforms(gl, g3.progs.tex, ['uMVP', 'uTex', 'uAlpha']);
    g3.uniforms.ghost = getUniforms(gl, g3.progs.ghost, ['uMVP', 'uTex', 'uGhostAlpha', 'uGhostColor']);
    g3.uniforms.flat = getUniforms(gl, g3.progs.flat, ['uMVP', 'uLift', 'uColor']);
    g3.mainBuffer = gl.createBuffer();
    g3.bgBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, g3.bgBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    g3.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, g3.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TEX, TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, state.pixels);
    g3.inited = true;
    g3.failed = false;
    g3.textureDirty = false;
    g3.geometryDirty = true;
    state.webglOK = true;
    if (webglFallback) webglFallback.hidden = true;
    resize3DCanvas();
    return true;
  } catch (err) {
    console.error('WebGL init failed', err);
    g3.failed = true;
    g3.inited = false;
    state.webglOK = false;
    if (webglFallback) webglFallback.hidden = false;
    return false;
  }
}

function mark3DGeometryDirty() { g3.geometryDirty = true; }
function mark3DTextureDirty() { g3.textureDirty = true; }

function resize3DCanvas() {
  const rect = view3dCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.max(1, Math.round(rect.width * dpr));
  const bh = Math.max(1, Math.round(rect.height * dpr));
  if (view3dCanvas.width !== bw || view3dCanvas.height !== bh) {
    view3dCanvas.width = bw;
    view3dCanvas.height = bh;
  }
  g3.cssW = rect.width;
  g3.cssH = rect.height;
  g3.width = view3dCanvas.width;
  g3.height = view3dCanvas.height;
}

/* ---------- camera & rays ---------- */
function getCamera3D() {
  const { yaw, pitch, dist } = state.view3d;
  const cp = Math.cos(pitch);
  const eye = [
    CAM_TARGET[0] + Math.sin(yaw) * cp * dist,
    CAM_TARGET[1] + Math.sin(pitch) * dist,
    CAM_TARGET[2] + Math.cos(yaw) * cp * dist,
  ];
  const forward = vecNorm(vecSub(CAM_TARGET, eye));
  const right = vecNorm(vecCross(forward, [0, 1, 0]));
  const up = vecCross(right, forward);
  return { eye, forward, right, up };
}

function getMVP3D() {
  const cam = getCamera3D();
  const aspect = g3.cssW / Math.max(1, g3.cssH);
  const proj = mat4Perspective(FOV_3D, aspect, CAM_NEAR, CAM_FAR);
  const view = mat4LookAt(cam.eye, CAM_TARGET, [0, 1, 0]);
  return mat4Multiply(proj, view);
}

function rayFromClient3D(clientX, clientY) {
  const rect = view3dCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
  const ny = 1 - ((clientY - rect.top) / rect.height) * 2;
  const cam = getCamera3D();
  const aspect = rect.width / rect.height;
  const tanHalf = Math.tan(FOV_3D / 2);
  const dir = vecNorm([
    cam.forward[0] + cam.right[0] * nx * aspect * tanHalf + cam.up[0] * ny * tanHalf,
    cam.forward[1] + cam.right[1] * nx * aspect * tanHalf + cam.up[1] * ny * tanHalf,
    cam.forward[2] + cam.right[2] * nx * aspect * tanHalf + cam.up[2] * ny * tanHalf,
  ]);
  return { origin: cam.eye, dir, nx, ny, rect };
}

/* Ray-pick against the faces of the active editing layer. Returns the nearest
   face hit plus its texture texel. */
function pick3D(clientX, clientY, layerOverride) {
  if (!g3.gl || g3.failed) return null;
  const ray = rayFromClient3D(clientX, clientY);
  if (!ray) return null;
  const layer = layerOverride || state.layer;
  const faces = layer === 'base' ? scene.baseFaces : scene.overlayFaces;
  let best = null;
  for (const f of faces) {
    const [tl, tr, bl] = f.corners;
    const e1 = vecSub(tr, tl);
    const e2 = vecSub(bl, tl);
    const n = vecCross(e1, e2);
    const denom = vecDot(ray.dir, n);
    if (Math.abs(denom) < 1e-9) continue;
    const t = vecDot(vecSub(tl, ray.origin), n) / denom;
    if (t <= 0.02) continue;
    if (best && t >= best.t) continue;
    const point = vecAdd(ray.origin, vecScale(ray.dir, t));
    const local = projectToFace(f, point, 0.02);
    if (!local) continue;
    const tx = clamp(Math.floor(local.u * f.texW), 0, f.texW - 1) + f.texX;
    const ty = clamp(Math.floor(local.v * f.texH), 0, f.texH - 1) + f.texY;
    best = { t, part: f.part, layer: f.layer, face: f.face, tx, ty, faceRef: f, point };
  }
  return best;
}

/* ---------- geometry buffer ---------- */
function rebuild3DGeometry() {
  const gl = g3.gl;
  if (!gl) return;
  const ordered = [...scene.baseFaces, ...scene.overlayFaces];
  const data = new Float32Array(ordered.length * 6 * 12);
  g3.faceOffsets = new Map();
  let o = 0;
  const triOrder = [0, 1, 2, 1, 3, 2];
  for (let fi = 0; fi < ordered.length; fi++) {
    const f = ordered[fi];
    g3.faceOffsets.set(f.id, fi * 6);
    const texCorner = [
      [f.texX, f.texY],
      [f.texX + f.texW, f.texY],
      [f.texX, f.texY + f.texH],
      [f.texX + f.texW, f.texY + f.texH],
    ];
    for (const ci of triOrder) {
      const p = f.corners[ci];
      const tc = texCorner[ci];
      data[o++] = p[0]; data[o++] = p[1]; data[o++] = p[2];
      data[o++] = f.normal[0]; data[o++] = f.normal[1]; data[o++] = f.normal[2];
      data[o++] = tc[0]; data[o++] = tc[1];
      data[o++] = f.texX; data[o++] = f.texY; data[o++] = f.texX + f.texW; data[o++] = f.texY + f.texH;
    }
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, g3.mainBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  g3.baseVertexCount = scene.baseFaces.length * 6;
  g3.overlayVertexStart = scene.baseFaces.length * 6;
  g3.overlayVertexCount = scene.overlayFaces.length * 6;
  g3.geometryModel = state.model;
  g3.geometryDirty = false;
}

function bindMainGeometry() {
  const gl = g3.gl;
  gl.bindBuffer(gl.ARRAY_BUFFER, g3.mainBuffer);
  const stride = 12 * 4;
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
  gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 32);
}

function uploadTexture3D() {
  const gl = g3.gl;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g3.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TEX, TEX, 0, gl.RGBA, gl.UNSIGNED_BYTE, state.pixels);
  g3.textureDirty = false;
}

/* ---------- rendering ---------- */
function dist2ToPoint(center, eye) {
  const dx = center[0] - eye[0], dy = center[1] - eye[1], dz = center[2] - eye[2];
  return dx * dx + dy * dy + dz * dz;
}

function getActiveHoverFace() {
  const h = state.hover;
  if (!h || h.layer !== state.layer) return null;
  return findFace(scene, h.part, h.layer, h.face);
}

function drawFaceHighlight(gl, face, mvp, color, alpha, lift, additive) {
  if (!face) return;
  const offset = g3.faceOffsets.get(face.id);
  if (offset === undefined) return;
  gl.useProgram(g3.progs.flat);
  gl.uniformMatrix4fv(g3.uniforms.flat.uMVP, false, mvp);
  gl.uniform1f(g3.uniforms.flat.uLift, lift);
  gl.uniform4f(g3.uniforms.flat.uColor, color[0], color[1], color[2], alpha);
  gl.enable(gl.BLEND);
  gl.enable(gl.DEPTH_TEST);
  gl.depthMask(false);
  gl.blendFunc(gl.SRC_ALPHA, additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
  gl.drawArrays(gl.TRIANGLES, offset, 6);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
}

function render3D(timeSec) {
  if (!g3.gl || g3.failed) return;
  if (!g3.inited) return;
  const gl = g3.gl;
  resize3DCanvas();
  if (g3.geometryDirty || g3.geometryModel !== state.model) rebuild3DGeometry();
  if (g3.textureDirty) uploadTexture3D();

  gl.viewport(0, 0, g3.width, g3.height);
  gl.clearColor(0.03, 0.04, 0.055, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Background quad
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.BLEND);
  gl.depthMask(false);
  gl.useProgram(g3.progs.bg);
  gl.uniform2f(g3.uniforms.bg.uRes, g3.cssW, g3.cssH);
  gl.bindBuffer(gl.ARRAY_BUFFER, g3.bgBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  const mvp = getMVP3D();
  const cam = getCamera3D();
  const hoverFace = getActiveHoverFace();

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.depthMask(true);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  bindMainGeometry();

  // 1) Base layer
  gl.useProgram(g3.progs.tex);
  gl.uniformMatrix4fv(g3.uniforms.tex.uMVP, false, mvp);
  gl.uniform1i(g3.uniforms.tex.uTex, 0);
  gl.uniform1f(g3.uniforms.tex.uAlpha, 1);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, g3.texture);
  gl.depthMask(true);
  if (g3.baseVertexCount > 0) gl.drawArrays(gl.TRIANGLES, 0, g3.baseVertexCount);

  // 2) Gentle steady hover on base face (drawn before overlays so overlays can cover it)
  if (hoverFace && hoverFace.layer === 'base') {
    drawFaceHighlight(gl, hoverFace, mvp, BASE_HOVER_COLOR, 0.055, 0.028, true);
  }

  // 3) Overlay textured pixels (if overlay mode, or manually shown in base mode)
  const showOverlay = state.layer === 'overlay' || state.showOverlay;
  if (showOverlay) {
    gl.depthMask(false);
    gl.useProgram(g3.progs.tex);
    gl.uniformMatrix4fv(g3.uniforms.tex.uMVP, false, mvp);
    gl.uniform1i(g3.uniforms.tex.uTex, 0);
    gl.uniform1f(g3.uniforms.tex.uAlpha, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g3.texture);
    const sorted = scene.overlayFaces.slice().sort((a, b) => dist2ToPoint(b.center, cam.eye) - dist2ToPoint(a.center, cam.eye));
    for (const f of sorted) {
      const off = g3.faceOffsets.get(f.id);
      if (off !== undefined) gl.drawArrays(gl.TRIANGLES, off, 6);
    }
  }

  // 4) Ghost shell: all overlay faces, including transparent ones, tinted amber
  if (state.layer === 'overlay' && state.overlayHighlight) {
    gl.depthMask(false);
    gl.useProgram(g3.progs.ghost);
    gl.uniformMatrix4fv(g3.uniforms.ghost.uMVP, false, mvp);
    gl.uniform1i(g3.uniforms.ghost.uTex, 0);
    gl.uniform1f(g3.uniforms.ghost.uGhostAlpha, 0.155);
    gl.uniform3f(g3.uniforms.ghost.uGhostColor, GHOST_COLOR[0], GHOST_COLOR[1], GHOST_COLOR[2]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, g3.texture);
    if (g3.overlayVertexCount > 0) gl.drawArrays(gl.TRIANGLES, g3.overlayVertexStart, g3.overlayVertexCount);
  }

  // 5) 0.5Hz smooth whole-face brightness pulse on the hovered overlay face.
  if (hoverFace && hoverFace.layer === 'overlay' && state.layer === 'overlay' && state.overlayHighlight) {
    const t = (typeof timeSec === 'number' ? timeSec : performance.now() / 1000);
    const pulse = 0.5 - 0.5 * Math.cos(2 * Math.PI * HOVER_PULSE_HZ * t);
    const alpha = 0.055 + 0.19 * pulse;
    drawFaceHighlight(gl, hoverFace, mvp, PULSE_COLOR, alpha, 0.036, true);
  }

  gl.depthMask(true);
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);
}

/* ---------- camera interaction ---------- */
function reset3DView() {
  state.view3d = { ...DEFAULT_VIEW3D };
}
function orbit3D(dx, dy) {
  state.view3d.yaw -= dx * 0.0075;
  state.view3d.pitch = clamp(state.view3d.pitch + dy * 0.006, -1.2, 1.34);
  // keep yaw bounded for numeric stability
  if (state.view3d.yaw > Math.PI * 2) state.view3d.yaw -= Math.PI * 2;
  if (state.view3d.yaw < -Math.PI * 2) state.view3d.yaw += Math.PI * 2;
}
function zoom3DBy(deltaY) {
  const factor = Math.exp(clamp(deltaY, -240, 240) * 0.0012);
  state.view3d.dist = clamp(state.view3d.dist * factor, 42, 150);
}

/* Debug / QA helper: project a model-space point to client coordinates. */
function projectModelPoint3D(point) {
  const mvp = getMVP3D();
  const x = point[0], y = point[1], z = point[2];
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (Math.abs(cw) < 1e-8) return null;
  const rect = view3dCanvas.getBoundingClientRect();
  return {
    x: rect.left + (cx / cw * 0.5 + 0.5) * rect.width,
    y: rect.top + (1 - (cy / cw * 0.5 + 0.5)) * rect.height,
    ndcX: cx / cw, ndcY: cy / cw,
  };
}
