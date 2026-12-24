/* qa/testpages/webgl.js — 无头 WebGL 能力自检（零外部依赖）
 * 结果挂在 window.__webglResult；完成标记 window.__webglReady = true。
 * 检查项：
 *  1) WebGL2 / WebGL1 / experimental-webgl 上下文是否可创建；
 *  2) 着色器编译/链接；
 *  3) 2×2 程序化贴图上传 + NEAREST 采样；
 *  4) 绘制全屏四边形并用 readPixels 采样四象限，要求 ≥3 种不同颜色且非全黑；
 *  5) 记录 renderer / vendor / unmasked renderer / 版本 / 最大纹理尺寸等。
 */
(function () {
  'use strict';

  var result = {
    ok: false,
    ready: false,
    primary: null,
    contexts: {},
    contextCreationErrors: [],
    renderer: null,
    vendor: null,
    unmaskedRenderer: null,
    unmaskedVendor: null,
    version: null,
    shadingLanguageVersion: null,
    maxTextureSize: null,
    maxViewportDims: null,
    contextAttributes: null,
    contextLost: null,
    shaderCompiled: false,
    programLinked: false,
    textureUploaded: false,
    drawOk: false,
    glError: null,
    quadrants: null,
    distinctColors: 0,
    nonBlackSamples: 0,
    canvasPngDataUrlPrefix: null,
    errors: [],
    elapsedMs: null,
    userAgent: navigator.userAgent,
  };
  window.__webglResult = result;
  window.__webglReady = false;
  var startedAt = performance.now();

  function finish() {
    result.elapsedMs = Math.round((performance.now() - startedAt) * 10) / 10;
    result.ready = true;
    window.__webglReady = true;
    render();
  }

  function render() {
    var status = document.getElementById('status');
    var out = document.getElementById('out');
    if (status) {
      status.textContent = result.ok ? 'WebGL OK（软件/硬件渲染可用）' : 'WebGL FAILED（详见下方诊断）';
      status.className = result.ok ? 'ok' : 'fail';
    }
    if (out) out.textContent = JSON.stringify(result, null, 2);
  }

  window.addEventListener('error', function (e) {
    result.errors.push('window.error: ' + (e.message || String(e.error || e)));
  });
  window.addEventListener('unhandledrejection', function (e) {
    result.errors.push('unhandledrejection: ' + String(e.reason));
  });

  function attachCreationError(canvas, label) {
    canvas.addEventListener('webglcontextcreationerror', function (e) {
      result.contextCreationErrors.push(label + ': ' + (e.statusMessage || '(no statusMessage)'));
    });
  }

  function tryContext(canvas, type, label, attrs) {
    try {
      var ctx = canvas.getContext(type, attrs);
      if (ctx) result.contexts[type] = true;
      else result.contexts[type] = false;
      if (!ctx) result.errors.push(label + ' getContext("' + type + '") 返回 null');
      return ctx;
    } catch (err) {
      result.contexts[type] = false;
      result.errors.push(label + ' getContext("' + type + '") 抛错: ' + (err && err.message ? err.message : String(err)));
      return null;
    }
  }

  function compileShader(gl, type, source) {
    var shader = gl.createShader(type);
    if (!shader) throw new Error('createShader 返回 null');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      var log = gl.getShaderInfoLog(shader) || '(no info log)';
      gl.deleteShader(shader);
      throw new Error('着色器编译失败: ' + log);
    }
    return shader;
  }

  function buildProgram(gl, isWebGL2) {
    var vsSource, fsSource;
    if (isWebGL2) {
      vsSource = [
        '#version 300 es',
        'in vec2 aPos;',
        'in vec2 aUV;',
        'out vec2 vUV;',
        'void main() {',
        '  vUV = aUV;',
        '  gl_Position = vec4(aPos, 0.0, 1.0);',
        '}',
      ].join('\n');
      fsSource = [
        '#version 300 es',
        'precision mediump float;',
        'uniform sampler2D uTex;',
        'in vec2 vUV;',
        'out vec4 outColor;',
        'void main() {',
        '  vec3 c = texture(uTex, vUV).rgb;',
        '  outColor = vec4(c, 1.0);',
        '}',
      ].join('\n');
    } else {
      vsSource = [
        'attribute vec2 aPos;',
        'attribute vec2 aUV;',
        'varying vec2 vUV;',
        'void main() {',
        '  vUV = aUV;',
        '  gl_Position = vec4(aPos, 0.0, 1.0);',
        '}',
      ].join('\n');
      fsSource = [
        'precision mediump float;',
        'uniform sampler2D uTex;',
        'varying vec2 vUV;',
        'void main() {',
        '  vec3 c = texture2D(uTex, vUV).rgb;',
        '  gl_FragColor = vec4(c, 1.0);',
        '}',
      ].join('\n');
    }
    var vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
    var fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
    result.shaderCompiled = true;
    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      var log = gl.getProgramInfoLog(program) || '(no link log)';
      gl.deleteProgram(program);
      throw new Error('program link 失败: ' + log);
    }
    result.programLinked = true;
    return program;
  }

  function readPixel(gl, x, y) {
    var out = new Uint8Array(4);
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return [out[0], out[1], out[2], out[3]];
  }

  function analyze(gl, width, height) {
    var pts = [
      { name: 'bottom-left', x: Math.floor(width * 0.25), y: Math.floor(height * 0.25) },
      { name: 'bottom-right', x: Math.floor(width * 0.75), y: Math.floor(height * 0.25) },
      { name: 'top-left', x: Math.floor(width * 0.25), y: Math.floor(height * 0.75) },
      { name: 'top-right', x: Math.floor(width * 0.75), y: Math.floor(height * 0.75) },
      { name: 'center', x: Math.floor(width * 0.5), y: Math.floor(height * 0.5) },
    ];
    var quadrants = {};
    var colors = {};
    var nonBlack = 0;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      var c = readPixel(gl, p.x, p.y);
      quadrants[p.name] = c;
      colors[c[0] + ',' + c[1] + ',' + c[2]] = true;
      if (c[0] + c[1] + c[2] > 24) nonBlack++;
    }
    result.quadrants = quadrants;
    result.distinctColors = Object.keys(colors).length;
    result.nonBlackSamples = nonBlack;
    result.canvasPngDataUrlPrefix = (function () {
      try {
        var c = document.getElementById('gl');
        return c && c.toDataURL('image/png').slice(0, 32);
      } catch (e) {
        return 'toDataURL-error: ' + (e && e.message ? e.message : String(e));
      }
    })();
    return result.distinctColors >= 3 && nonBlack >= 4;
  }

  function probeContexts() {
    var attrs = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'default' };
    // 独立画布探测各上下文类型（同一 canvas 一旦创建某类型便不能再创建另一类型）
    var c2 = document.createElement('canvas');
    attachCreationError(c2, 'probe-webgl2');
    var g2 = tryContext(c2, 'webgl2', 'probe-webgl2', attrs);
    var c1 = document.createElement('canvas');
    attachCreationError(c1, 'probe-webgl1');
    var g1 = tryContext(c1, 'webgl', 'probe-webgl1', attrs);
    var ce = document.createElement('canvas');
    attachCreationError(ce, 'probe-experimental');
    tryContext(ce, 'experimental-webgl', 'probe-experimental', attrs);
    // 释放探测上下文，避免占用过多 WebGL context
    try {
      var lose = g2 && g2.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch (e) { /* ignore */ }
    try {
      var lose1 = g1 && g1.getExtension('WEBGL_lose_context');
      if (lose1) lose1.loseContext();
    } catch (e) { /* ignore */ }
    return { webgl2: !!g2, webgl: !!g1 };
  }

  try {
    var canvas = document.getElementById('gl');
    var attrs = { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'default' };
    attachCreationError(canvas, 'primary');
    var isWebGL2 = false;
    var gl = null;
    // 主画布优先 WebGL2；若不可用则用 WebGL1
    try {
      gl = canvas.getContext('webgl2', attrs);
      if (gl) isWebGL2 = true;
    } catch (e) {
      result.errors.push('primary webgl2 抛错: ' + (e && e.message ? e.message : String(e)));
    }
    if (!gl) {
      try {
        gl = canvas.getContext('webgl', attrs);
      } catch (e2) {
        result.errors.push('primary webgl 抛错: ' + (e2 && e2.message ? e2.message : String(e2)));
      }
    }
    result.primary = gl ? (isWebGL2 ? 'webgl2' : 'webgl') : null;
    var probes = probeContexts();
    result.contexts = {
      webgl2: probes.webgl2 || result.primary === 'webgl2',
      webgl: probes.webgl || result.primary === 'webgl',
      experimental: result.contexts['experimental-webgl'] === true,
      'primary-type': result.primary,
    };

    if (!gl) {
      result.error = '无法创建任何 WebGL 上下文（webgl2 / webgl1 均为 null）';
      result.errors.push(result.error);
      finish();
      return;
    }

    result.contextLost = gl.isContextLost();
    result.contextAttributes = gl.getContextAttributes ? gl.getContextAttributes() : null;
    result.version = gl.getParameter(gl.VERSION);
    result.vendor = gl.getParameter(gl.VENDOR);
    result.renderer = gl.getParameter(gl.RENDERER);
    result.shadingLanguageVersion = gl.getParameter(gl.SHADING_LANGUAGE_VERSION);
    result.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    var vd = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    result.maxViewportDims = vd ? [vd[0], vd[1]] : null;
    try {
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        result.unmaskedRenderer = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        result.unmaskedVendor = gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL);
      }
    } catch (e3) {
      result.errors.push('WEBGL_debug_renderer_info: ' + (e3 && e3.message ? e3.message : String(e3)));
    }

    // 编译/链接
    var program = buildProgram(gl, isWebGL2);

    // 2×2 程序化贴图：红、绿、蓝、黄
    var texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      2,
      2,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      new Uint8Array([
        255, 0, 0, 255, 0, 255, 0, 255,
        0, 0, 255, 255, 255, 255, 0, 255,
      ]),
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    result.textureUploaded = true;

    // 几何：全屏四边形（TRIANGLE_STRIP）
    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        -1, -1, 0, 0,
        1, -1, 1, 0,
        -1, 1, 0, 1,
        1, 1, 1, 1,
      ]),
      gl.STATIC_DRAW,
    );

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.clearColor(0.02, 0.03, 0.06, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(program);

    var aPos = gl.getAttribLocation(program, 'aPos');
    var aUV = gl.getAttribLocation(program, 'aUV');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(aUV);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 16, 8);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(gl.getUniformLocation(program, 'uTex'), 0);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.finish();
    result.drawOk = true;
    result.glError = gl.getError();
    if (result.glError !== gl.NO_ERROR) result.errors.push('gl.getError() = 0x' + result.glError.toString(16));

    var pixelsOk = analyze(gl, canvas.width, canvas.height);
    result.ok =
      result.primary !== null &&
      result.shaderCompiled &&
      result.programLinked &&
      result.textureUploaded &&
      result.drawOk &&
      result.glError === gl.NO_ERROR &&
      !result.contextLost &&
      pixelsOk;
  } catch (err) {
    result.error = err && err.stack ? String(err.stack) : String(err);
    result.errors.push(result.error);
    result.ok = false;
  } finally {
    finish();
  }
})();
