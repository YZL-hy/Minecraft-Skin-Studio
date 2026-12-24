#!/usr/bin/env node
/**
 * qa/tests/mock-browser.mjs — 零依赖的「假 Chrome」CDP 服务器（仅用于验证 qa/cdp.mjs 的协议层/CLI/清理逻辑）
 *
 * 为什么需要它：DSH 沙箱会拒绝 Chrome 的命名管道/进程句柄，真实 Chrome 无法在沙箱内启动。
 * 本文件用 Node 内置 http + 手写 WebSocket 服务端（RFC6455，零依赖）+ vm 最小 DOM 模拟，
 * 扮演一个可被 qa/cdp.mjs 当作 Chrome 启动的浏览器：
 *   - 被 spawn 为子进程时：解析 --user-data-dir / --remote-debugging-port，写 DevToolsActivePort，
 *     提供 /json/version、/json/list、page WS、browser WS，收到 Browser.close 后正常退出；
 *   - 也可 import { startMockBrowser } 在测试进程内启动（供 --attach 测试）。
 *
 * 它只模拟 cdp.mjs 用到的 CDP 子集与测试页状态，不是浏览器、不渲染页面、不执行真实 WebGL。
 * 真实 Chrome/WebGL 验证请参考 qa/README.md 与 qa/webgl-check.mjs。
 *
 * 模拟的页面行为：
 *   - document.title = "Mock CDP Page"（?errors=1 时为 "Mock CDP Page [errors]"）；
 *   - #app/#target/#text/#file 等元素带固定坐标；#delayed 在导航后 ~350ms 出现；
 *   - window.__ready 在 ~700ms 变为 true；
 *   - 鼠标/滚轮/键盘/insertText 更新 __mockStats、#text.value、#target 点击计数；
 *   - DOM.setFileInputFiles 更新 #file.files（不自动触发 input/change，用于检验 harness 的事件补发）；
 *   - ?errors=1：console.log/info/warn/error + 2 个未捕获异常（含 Promise 拒绝）+ Log 404 错误；
 *   - ?dialog=1：~300ms 后发出 Page.javascriptDialogOpening（confirm）；
 *   - URL 含 "unreachable"：Page.navigate 返回 errorText=net::ERR_CONNECTION_REFUSED；
 *   - URL 含 "never-load"：不发出 Page.loadEventFired（测试导航超时）；
 *   - window.__mockPing()：触发 /api/ping 请求/响应；window.__mockStats 暴露状态。
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PNG = path.resolve(HERE, '../fixtures/classic-markers.png');
// 1x1 透明 PNG 兜底（fixtures 未生成时仍可运行）
const FALLBACK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// ---------------------------------------------------------------------------
// 最小 WebSocket 服务端（RFC6455）
// ---------------------------------------------------------------------------

class MockSocket {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.frag = null;
    this.open = true;
    this.onMessage = null;
    this.onClose = null;
    socket.on('data', (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this._drain();
    });
    socket.on('close', () => this._markClosed());
    socket.on('error', () => this._markClosed());
  }

  _markClosed() {
    if (this.open) this.open = false;
    const cb = this.onClose;
    this.onClose = null;
    if (cb) cb();
  }

  _drain() {
    while (this.open) {
      if (this.buffer.length < 2) return;
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(32 * 1024 * 1024)) {
          this.close();
          return;
        }
        len = Number(big);
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + len) return;
      let mask = null;
      if (masked) {
        mask = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }
      const payload = Buffer.from(this.buffer.subarray(offset, offset + len));
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      this.buffer = this.buffer.subarray(offset + len);

      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this._sendFrame(0xa, payload);
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        if (opcode === 0x0) {
          this.frag = Buffer.concat([this.frag || Buffer.alloc(0), payload]);
        } else {
          this.frag = fin ? payload : Buffer.concat([this.frag || Buffer.alloc(0), payload]);
        }
        if (fin) {
          const data = this.frag.toString('utf8');
          this.frag = null;
          try {
            this.onMessage?.(data);
          } catch (err) {
            // 回调异常不应杀死连接
            process.stderr.write(`[mock-browser] message handler error: ${err?.stack || err}\n`);
          }
        }
      }
    }
  }

  _sendFrame(opcode, payload) {
    if (!this.open) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      /* ignore */
    }
  }

  sendText(text) {
    if (!this.open) return;
    this._sendFrame(0x1, Buffer.from(text, 'utf8'));
  }

  close() {
    if (!this.open) return;
    this._sendFrame(0x8, Buffer.alloc(0));
    this.open = false;
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
    this._markClosed();
  }

  destroy() {
    this.open = false;
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
    this._markClosed();
  }
}

// ---------------------------------------------------------------------------
// 状态 + 模拟页面上下文
// ---------------------------------------------------------------------------

function createState({ ignoreClose = false, clearFileOnChange = false, screenshotPng } = {}) {
  return {
    url: 'about:blank',
    title: 'Mock CDP Page',
    ready: false,
    dom: {
      '#app': { x: 0, y: 0, w: 1440, h: 1600, visible: true, tag: 'DIV' },
      '#target': { x: 80, y: 80, w: 240, h: 100, visible: true, tag: 'DIV' },
      '#text': { x: 80, y: 240, w: 320, h: 42, visible: true, tag: 'INPUT', type: 'text' },
      '#file': { x: 80, y: 300, w: 420, h: 38, visible: true, tag: 'INPUT', type: 'file' },
      '#status': { x: 1200, y: 20, w: 180, h: 30, visible: true, tag: 'DIV' },
    },
    elementObjects: {},
    domListeners: {},
    windowListeners: {},
    files: {},
    fileChanged: false,
    inputValue: '',
    focus: null,
    targetClicks: 0,
    clickLog: [],
    keyLog: [],
    events: [],
    eventCounts: {},
    mouse: { x: 0, y: 0, buttons: 0, pressTarget: null },
    commands: [],
    timers: new Set(),
    handles: new Map(),
    nextHandle: 1,
    dialogs: [],
    dialogOpened: false,
    dialogAccepted: null,
    screenshotCalls: [],
    scrollCalls: 0,
    navigations: 0,
    consoleErrors: 0,
    loaded: false,
    bodyText: 'Mock CDP Page — qa mock-browser',
    ignoreClose,
    clearFileOnChange,
    closing: false,
    viewport: { width: 1440, height: 900 },
    screenshotPng,
    startedAt: Date.now(),
  };
}

function pushLimited(arr, item, limit = 400) {
  if (arr.length < limit) arr.push(item);
  else {
    arr.shift();
    arr.push(item);
  }
}

/** 命中测试（与 interaction.html 的绝对定位布局一致）。 */
function hitTestAt(state, x, y) {
  const order = ['#target', '#text', '#file', '#delayed'];
  for (const sel of order) {
    const r = state.dom[sel];
    if (!r || r.visible === false) continue;
    if (x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) return sel;
  }
  const app = state.dom['#app'];
  if (app && x >= app.x && x < app.x + app.w && y >= app.y && y < app.y + app.h) return '#app';
  return null;
}

function createPageContext(state, { broadcastPage, later, scheduleNetwork }) {
  const toRemote = (value, returnByValue = true) => {
    if (value === undefined) return { type: 'undefined' };
    if (value === null) return { type: 'object', subtype: 'null', value: null };
    const t = typeof value;
    if (t === 'string' || t === 'boolean') return { type: t, value };
    if (t === 'number') {
      if (Number.isNaN(value)) return { type: 'number', unserializableValue: 'NaN' };
      if (!Number.isFinite(value)) return { type: 'number', unserializableValue: value > 0 ? 'Infinity' : '-Infinity' };
      if (Object.is(value, -0)) return { type: 'number', unserializableValue: '-0' };
      return { type: 'number', value };
    }
    if (t === 'bigint') return { type: 'bigint', unserializableValue: `${value}n` };
    if (t === 'function') return { type: 'function', className: 'Function', description: String(value) };
    if (t === 'symbol') return { type: 'symbol', description: String(value) };
    // 模拟 DOM 元素：始终返回 objectId（即使 returnByValue=true 也不可 JSON 化）
    if (value && value.__isMockElement) {
      const objectId = `mock-object-${state.nextHandle++}`;
      state.handles.set(objectId, value);
      return { type: 'object', subtype: 'node', className: 'HTMLElement', description: `mock-element ${value.__selector}`, objectId };
    }
    if (!returnByValue) {
      const objectId = `mock-object-${state.nextHandle++}`;
      state.handles.set(objectId, value);
      return {
        type: 'object',
        className: value && value.constructor ? value.constructor.name : 'Object',
        description: value && value.constructor ? `mock ${value.constructor.name}` : 'mock Object',
        objectId,
      };
    }
    try {
      const json = JSON.parse(JSON.stringify(value));
      return { type: 'object', value: json };
    } catch {
      return { type: 'object', description: String(value) };
    }
  };

  const emitConsole = (rawType, rawArgs) => {
    const type = rawType === 'warn' ? 'warning' : rawType;
    const args = rawArgs.map((a) => toRemote(a, true));
    if (type === 'error' || type === 'assert') state.consoleErrors += 1;
    broadcastPage('Runtime.consoleAPICalled', {
      type,
      args,
      executionContextId: 1,
      timestamp: Date.now() / 1000,
      stackTrace: {
        callFrames: [{ functionName: '', scriptId: '1', url: state.url, lineNumber: 0, columnNumber: 0 }],
      },
    });
  };

  const getElement = (selector) => {
    if (!(selector in state.dom)) return null;
    if (!state.elementObjects[selector]) {
      const info = state.dom[selector];
      const el = {
        __selector: selector,
        __isMockElement: true,
        id: String(selector).replace(/^#/, ''),
        tagName: info.tag || 'DIV',
        type: info.type,
        multiple: false,
        addEventListener(type, fn, opts) {
          if (typeof fn !== 'function') return;
          const bucket = (state.domListeners[selector] ||= {});
          (bucket[type] ||= []).push({ fn, once: !!(opts && (opts.once || opts === true)) });
        },
        removeEventListener(type, fn) {
          const bucket = state.domListeners[selector]?.[type];
          if (!bucket) return;
          const idx = bucket.findIndex((it) => it.fn === fn);
          if (idx >= 0) bucket.splice(idx, 1);
        },
        dispatchEvent(ev) {
          const type = ev && ev.type;
          const bucket = state.domListeners[selector]?.[type] || [];
          const remain = [];
          for (const item of [...bucket]) {
            try {
              item.fn.call(el, ev);
            } catch {
              /* ignore */
            }
            if (!item.once) remain.push(item);
          }
          if (state.domListeners[selector]) state.domListeners[selector][type] = remain;
          // 模拟「应用在 change 处理完后清空 input.value」的行为（如 MC皮肤工坊的 loadLocalFile finally）
          if (state.clearFileOnChange && type === 'change' && selector === '#file') {
            state.files[selector] = [];
          }
          return true;
        },
        getBoundingClientRect() {
          const r = state.dom[selector];
          if (!r || r.visible === false) {
            return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 };
          }
          return { left: r.x, top: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h, x: r.x, y: r.y };
        },
        scrollIntoView() {
          state.scrollCalls += 1;
        },
        focus() {
          state.focus = selector;
        },
        click() {
          if (selector === '#target') state.targetClicks += 1;
        },
        setAttribute() {},
        getAttribute() {
          return null;
        },
      };
      Object.defineProperty(el, 'value', {
        enumerable: true,
        get() {
          return selector === '#text' ? state.inputValue : '';
        },
        set(v) {
          if (selector === '#text') state.inputValue = String(v);
        },
      });
      Object.defineProperty(el, 'files', {
        enumerable: true,
        get() {
          return selector === '#file' ? state.files[selector] || [] : undefined;
        },
      });
      state.elementObjects[selector] = el;
    }
    return state.elementObjects[selector];
  };

  class MockEvent {
    constructor(type, init = {}) {
      this.type = String(type);
      this.bubbles = !!init.bubbles;
      this.cancelable = !!init.cancelable;
      this.target = null;
      this.currentTarget = null;
      this.defaultPrevented = false;
      this.timeStamp = Date.now();
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
    stopPropagation() {}
    stopImmediatePropagation() {}
  }

  const sandbox = {
    Event: MockEvent,
    CustomEvent: MockEvent,
    console: {},
    setTimeout: (fn, ms, ...args) => later(() => fn(...args), ms),
    clearTimeout: (t) => {
      state.timers.delete(t);
      clearTimeout(t);
    },
    setInterval: (fn, ms, ...args) => {
      const t = setInterval(() => {
        try {
          fn(...args);
        } catch {
          /* ignore */
        }
      }, ms);
      state.timers.add(t);
      return t;
    },
    clearInterval: (t) => {
      state.timers.delete(t);
      clearInterval(t);
    },
    requestAnimationFrame: (fn) => later(() => fn(Date.now()), 16),
    cancelAnimationFrame: (t) => {
      state.timers.delete(t);
      clearTimeout(t);
    },
    performance: { now: () => Date.now() - state.startedAt },
    navigator: { userAgent: 'MockCDP/1.0', language: 'zh-CN' },
    location: {
      get href() {
        return state.url;
      },
      get origin() {
        try {
          return new URL(state.url).origin;
        } catch {
          return 'null';
        }
      },
      get pathname() {
        try {
          return new URL(state.url).pathname;
        } catch {
          return '';
        }
      },
      get search() {
        try {
          return new URL(state.url).search;
        } catch {
          return '';
        }
      },
    },
    document: {
      get title() {
        return state.title;
      },
      set title(v) {
        state.title = String(v);
      },
      get readyState() {
        return state.loaded ? 'complete' : 'loading';
      },
      querySelector(selector) {
        return getElement(selector);
      },
      getElementById(id) {
        return getElement(`#${id}`);
      },
      querySelectorAll(selector) {
        const parts = String(selector || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const out = [];
        const add = (sel) => {
          if (sel in state.dom) {
            const el = getElement(sel);
            if (el && !out.includes(el)) out.push(el);
          }
        };
        for (const part of parts) {
          if (part === 'canvas' || part === 'svg' || part === 'button' || part === '[role="button"]' || part === 'a[href]') continue;
          if (part === 'input' || part === 'select' || part === 'textarea' || /^input\[type=/.test(part)) {
            add('#file');
            add('#text');
            continue;
          }
          if (/^#/.test(part)) {
            add(part);
            continue;
          }
          if (part === 'body' || part === 'html' || part === '*') continue;
          for (const key of Object.keys(state.dom)) {
            const info = state.dom[key];
            if ((info.tag || '').toLowerCase() === part.toLowerCase()) add(key);
          }
        }
        return out;
      },
      elementFromPoint(x, y) {
        const sel = hitTestAt(state, Number(x) || 0, Number(y) || 0);
        return sel ? getElement(sel) : null;
      },
      addEventListener(type, fn, opts) {
        if (typeof fn !== 'function') return;
        (state.windowListeners[type] ||= []).push({ fn, once: !!(opts && opts.once) });
      },
      removeEventListener() {},
      createElement(tag) {
        return { tagName: String(tag || 'DIV').toUpperCase(), style: {}, appendChild() {}, setAttribute() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; } };
      },
      get body() {
        return {
          innerText: state.bodyText || 'Mock CDP Page — qa mock-browser',
          scrollHeight: 1600,
          style: {},
          appendChild() {},
          addEventListener() {},
          removeEventListener() {},
        };
      },
      get documentElement() {
        return { scrollHeight: 1600, style: {}, appendChild() {} };
      },
    },
    getComputedStyle(el) {
      const sel = el && el.__selector;
      const info = sel ? state.dom[sel] : null;
      const visible = !info || info.visible !== false;
      let cursor = 'auto';
      if (sel === '#target') cursor = 'pointer';
      else if (sel === '#text' || sel === '#file') cursor = 'text';
      return { display: visible ? 'block' : 'none', visibility: visible ? 'visible' : 'hidden', opacity: '1', cursor };
    },
    addEventListener(type, fn, opts) {
      if (typeof fn !== 'function') return;
      (state.windowListeners[type] ||= []).push({ fn, once: !!(opts && opts.once) });
    },
    removeEventListener() {},
    dispatchEvent(ev) {
      const type = ev && ev.type;
      const bucket = state.windowListeners[type] || [];
      const remain = [];
      for (const item of [...bucket]) {
        try {
          item.fn.call(sandbox, ev);
        } catch {
          /* ignore */
        }
        if (!item.once) remain.push(item);
      }
      state.windowListeners[type] = remain;
      return true;
    },
    __mockPing() {
      const url = `/api/ping?t=${Date.now()}`;
      if (typeof scheduleNetwork === 'function') {
        scheduleNetwork(url, { type: 'Fetch', status: 200, mime: 'application/json', delay: 15 });
      }
      return true;
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  for (const type of ['log', 'info', 'warn', 'error', 'debug']) {
    // Chrome 的 console.warn 在 CDP 中类型为 "warning"（不是 "warn"）
    const cdpType = type === 'warn' ? 'warning' : type;
    sandbox.console[type] = (...args) => emitConsole(cdpType, args);
  }
  sandbox.console.assert = (cond, ...args) => {
    if (!cond) emitConsole('assert', args.length ? args : ['console.assert failed']);
  };

  Object.defineProperty(sandbox, 'innerWidth', { get: () => state.viewport.width, enumerable: true });
  Object.defineProperty(sandbox, 'innerHeight', { get: () => state.viewport.height, enumerable: true });
  Object.defineProperty(sandbox, 'devicePixelRatio', { get: () => 1, enumerable: true });
  Object.defineProperty(sandbox, '__ready', { get: () => state.ready, enumerable: true });
  Object.defineProperty(sandbox, '__delayedPresent', { get: () => !!state.dom['#delayed'], enumerable: true });
  Object.defineProperty(sandbox, '__targetClicks', { get: () => state.targetClicks, enumerable: true });
  Object.defineProperty(sandbox, '__events', { get: () => state.events, enumerable: true });
  Object.defineProperty(sandbox, '__eventCounts', { get: () => state.eventCounts, enumerable: true });
  Object.defineProperty(sandbox, '__dialogOpened', { get: () => state.dialogOpened, enumerable: true });
  Object.defineProperty(sandbox, '__dialogResult', { get: () => state.dialogAccepted, enumerable: true });
  Object.defineProperty(sandbox, '__fileInfo', {
    enumerable: true,
    get() {
      if (!state.fileChanged) return null;
      const files = state.files['#file'] || [];
      return {
        count: files.length,
        names: files.map((f) => f.name),
        sizes: files.map((f) => f.size),
        types: files.map((f) => f.type),
        ready: true,
        source: 'mock',
      };
    },
  });
  Object.defineProperty(sandbox, '__mockStats', {
    enumerable: true,
    get() {
      return {
        url: state.url,
        title: state.title,
        ready: state.ready,
        delayedPresent: !!state.dom['#delayed'],
        targetClicks: state.targetClicks,
        clickLog: state.clickLog.slice(-20),
        keyLog: state.keyLog.slice(-40),
        inputValue: state.inputValue,
        focus: state.focus,
        files: state.files,
        viewport: state.viewport,
        screenshotCalls: state.screenshotCalls.map((c) => ({ format: c.format, fullPage: c.fullPage, clip: c.clip, captureBeyondViewport: c.captureBeyondViewport })),
        dialogs: state.dialogs,
        dialogAccepted: state.dialogAccepted,
        navigations: state.navigations,
        commandCount: state.commands.length,
        scrollCalls: state.scrollCalls,
        consoleErrors: state.consoleErrors,
      };
    },
  });

  const emitWindowEvent = (type, event) => {
    const bucket = state.windowListeners[type] || [];
    const remain = [];
    for (const item of [...bucket]) {
      try {
        item.fn.call(sandbox, event);
      } catch {
        /* ignore */
      }
      if (!item.once) remain.push(item);
    }
    state.windowListeners[type] = remain;
  };

  const context = vm.createContext(sandbox);
  return { sandbox, context, toRemote, getElement, emitConsole, emitWindowEvent };
}

// ---------------------------------------------------------------------------
// startMockBrowser
// ---------------------------------------------------------------------------

/**
 * @param {{port?: number, ignoreClose?: boolean, onClose?: () => void}} [opts]
 */
export async function startMockBrowser(opts = {}) {
  const { port: requestedPort = 0, ignoreClose = false, clearFileOnChange = false, onClose = null } = opts;
  const screenshotPng = existsSync(FIXTURE_PNG)
    ? readFileSync(FIXTURE_PNG).toString('base64')
    : FALLBACK_PNG_BASE64;
  const state = createState({ ignoreClose, clearFileOnChange, screenshotPng });
  const pageSockets = new Set();
  const browserSockets = new Set();
  let server = null;
  let actualPort = 0;
  let shuttingDown = false;
  let closed = false;

  const later = (fn, ms) => {
    const t = setTimeout(() => {
      state.timers.delete(t);
      if (shuttingDown) return;
      try {
        fn();
      } catch (err) {
        process.stderr.write(`[mock-browser] timer error: ${err?.stack || err}\n`);
      }
    }, ms);
    state.timers.add(t);
    return t;
  };

  const broadcastPage = (method, params) => {
    if (shuttingDown) return;
    const msg = JSON.stringify({ method, params });
    for (const s of pageSockets) if (s.open) s.sendText(msg);
  };

  const pageCtx = createPageContext(state, { broadcastPage, later, scheduleNetwork });
  const { context, toRemote, emitWindowEvent } = pageCtx;

  const originOf = (url) => {
    try {
      return new URL(url).origin;
    } catch {
      return 'null';
    }
  };

  const targetInfo = () => ({
    description: '',
    devtoolsFrontendUrl: '',
    id: 'mock-page',
    title: state.title,
    type: 'page',
    url: state.url,
    webSocketDebuggerUrl: `ws://127.0.0.1:${actualPort}/devtools/page/mock-page`,
  });

  const versionInfo = () => ({
    Browser: 'MockCDP/1.0 (qa mock-browser)',
    'Protocol-Version': '1.3',
    'User-Agent': 'MockCDP/1.0',
    'V8-Version': 'mock',
    'WebKit-Version': 'mock',
    webSocketDebuggerUrl: `ws://127.0.0.1:${actualPort}/devtools/browser/mock-browser`,
  });

  // ---- 网络事件辅助 ----
  const timestamp = () => Date.now() / 1000;
  let reqSeq = 0;
  function scheduleNetwork(url, { type = 'Fetch', status = 200, mime = 'application/json', delay = 20, frameId = 'mock-frame' } = {}) {
    const requestId = `mock-req-${++reqSeq}`;
    const loaderId = `mock-loader-${state.navigations}`;
    later(() => {
      broadcastPage('Network.requestWillBeSent', {
        requestId,
        loaderId,
        documentURL: state.url,
        request: { url, method: 'GET', headers: {}, initialPriority: 'High', referrerPolicy: 'strict-origin-when-cross-origin' },
        timestamp: timestamp(),
        wallTime: Date.now() / 1000,
        initiator: { type: 'other' },
        type,
        frameId,
      });
    }, Math.max(1, Math.round(delay * 0.25)));
    later(() => {
      broadcastPage('Network.responseReceived', {
        requestId,
        loaderId,
        timestamp: timestamp(),
        type,
        response: {
          url,
          status,
          statusText: status === 200 ? 'OK' : 'Error',
          headers: { 'content-type': mime },
          mimeType: mime,
          connectionReused: false,
          connectionId: 1,
          encodedDataLength: 64,
          securityState: 'secure',
          protocol: 'mock',
        },
        frameId,
      });
    }, Math.max(2, Math.round(delay * 0.6)));
    later(() => {
      broadcastPage('Network.loadingFinished', { requestId, timestamp: timestamp(), encodedDataLength: 64 });
    }, delay);
  }

  function scheduleDocumentNetwork(requestId, url, navId) {
    const loaderId = `mock-loader-${navId}`;
    const frameId = 'mock-frame';
    later(() => {
      broadcastPage('Network.requestWillBeSent', {
        requestId,
        loaderId,
        documentURL: url,
        request: { url, method: 'GET', headers: {}, initialPriority: 'VeryHigh', referrerPolicy: 'strict-origin-when-cross-origin' },
        timestamp: timestamp(),
        wallTime: Date.now() / 1000,
        initiator: { type: 'other' },
        type: 'Document',
        frameId,
      });
    }, 6);
    later(() => {
      broadcastPage('Network.responseReceived', {
        requestId,
        loaderId,
        timestamp: timestamp(),
        type: 'Document',
        response: {
          url,
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'text/html; charset=utf-8' },
          mimeType: 'text/html',
          connectionReused: false,
          connectionId: 1,
          encodedDataLength: 128,
          securityState: 'secure',
          protocol: 'mock',
        },
        frameId,
      });
    }, 16);
    later(() => {
      broadcastPage('Network.loadingFinished', { requestId, timestamp: timestamp(), encodedDataLength: 128 });
    }, 30);
  }

  // ---- 导航 ----
  function handleNavigate(params) {
    const rawUrl = String(params.url || 'about:blank');
    if (/unreachable|nav-error/.test(rawUrl)) {
      return { frameId: 'mock-frame', errorText: 'net::ERR_CONNECTION_REFUSED' };
    }
    const navId = ++state.navigations;
    state.url = rawUrl;
    state.title = 'Mock CDP Page' + (/errors=1/.test(rawUrl) ? ' [errors]' : '');
    state.ready = false;
    state.loaded = false;
    delete state.dom['#delayed'];
    delete state.elementObjects['#delayed'];
    state.focus = null;
    state.inputValue = '';
    state.files = {};
    state.fileChanged = false;
    state.consoleErrors = 0;
    state.dialogs = [];
    state.dialogOpened = false;
    state.dialogAccepted = null;
    state.targetClicks = 0;
    state.clickLog = [];
    state.keyLog = [];
    state.events = [];
    state.eventCounts = {};
    state.mouse.pressTarget = null;
    const loaderId = `mock-loader-${navId}`;
    const frameId = 'mock-frame';

    later(() => {
      broadcastPage('Page.frameNavigated', {
        frame: { id: frameId, loaderId, url: rawUrl, securityOrigin: originOf(rawUrl), mimeType: 'text/html' },
      });
    }, 5);
    scheduleDocumentNetwork(`doc-${navId}`, rawUrl, navId);
    scheduleNetwork('/mock.css', { type: 'Stylesheet', status: 200, mime: 'text/css', delay: 45 });
    if (!/never-load/.test(rawUrl)) {
      later(() => broadcastPage('Page.domContentEventFired', { timestamp: timestamp() }), 55);
      later(() => {
        state.loaded = true;
        broadcastPage('Page.loadEventFired', { timestamp: timestamp() });
      }, 85);
    }
    later(() => pageCtx.emitConsole('log', ['QA interaction page ready']), 90);
    later(() => {
      state.dom['#delayed'] = { x: 80, y: 390, w: 260, h: 34, visible: true, tag: 'DIV' };
      state.elementObjects['#delayed'] = null;
    }, 350);
    later(() => {
      state.ready = true;
    }, 700);

    if (/errors=1/.test(rawUrl)) {
      later(() => {
        pageCtx.emitConsole('log', ['QA console log (errors=1)']);
        pageCtx.emitConsole('info', ['QA console info (errors=1)']);
        pageCtx.emitConsole('warn', ['QA console warning (errors=1)']);
        pageCtx.emitConsole('error', ['QA console error (errors=1)']);
      }, 120);
      later(() => {
        broadcastPage('Runtime.exceptionThrown', {
          timestamp: timestamp(),
          exceptionDetails: {
            exceptionId: 1,
            text: 'Uncaught',
            lineNumber: 41,
            columnNumber: 6,
            scriptId: '1',
            url: rawUrl,
            stackTrace: {
              callFrames: [{ functionName: '', scriptId: '1', url: rawUrl, lineNumber: 41, columnNumber: 6 }],
            },
            exception: {
              type: 'object',
              subtype: 'error',
              className: 'Error',
              description: 'Error: QA uncaught boom (errors=1)\n    at mock-browser:42:7',
              objectId: 'mock-error-1',
            },
          },
        });
        pageCtx.emitConsole('error', ['Uncaught Error: QA uncaught boom (errors=1)']);
      }, 200);
      later(() => {
        broadcastPage('Runtime.exceptionThrown', {
          timestamp: timestamp(),
          exceptionDetails: {
            exceptionId: 2,
            text: 'Uncaught (in promise)',
            lineNumber: 10,
            columnNumber: 2,
            scriptId: '1',
            url: rawUrl,
            stackTrace: {
              callFrames: [{ functionName: '', scriptId: '1', url: rawUrl, lineNumber: 10, columnNumber: 2 }],
            },
            exception: {
              type: 'object',
              subtype: 'error',
              className: 'Error',
              description: 'Error: QA unhandled rejection (errors=1)\n    at mock-browser:11:3',
              objectId: 'mock-error-2',
            },
          },
        });
      }, 260);
      later(() => {
        broadcastPage('Log.entryAdded', {
          entry: {
            source: 'network',
            level: 'error',
            text: 'Failed to load resource: the server responded with a status of 404 (Not Found)',
            url: 'http://mock.local/qa-missing-resource.png',
            lineNumber: 0,
            timestamp: timestamp(),
          },
        });
      }, 280);
    }

    if (/dialog=1/.test(rawUrl)) {
      later(() => {
        state.dialogOpened = true;
        state.dialogs.push({ type: 'confirm', message: 'QA confirm dialog?', url: rawUrl });
        broadcastPage('Page.javascriptDialogOpening', {
          url: rawUrl,
          message: 'QA confirm dialog?',
          type: 'confirm',
          defaultPrompt: '',
        });
      }, 300);
    }

    return { frameId, loaderId };
  }

  // ---- 求值 ----
  async function handleEvaluate(params) {
    const expression = String(params.expression || '');
    const returnByValue = params.returnByValue !== false;
    const awaitPromise = params.awaitPromise !== false;
    let value;
    try {
      value = vm.runInContext(expression, context, { timeout: 5000, displayErrors: false });
      if (awaitPromise && value && typeof value.then === 'function') {
        value = await Promise.race([
          Promise.resolve(value),
          new Promise((_, reject) => {
            const t = setTimeout(() => {
              state.timers.delete(t);
              reject(new Error('mock evaluate promise timeout (5000ms)'));
            }, 5000);
            state.timers.add(t);
          }),
        ]);
      }
    } catch (err) {
      return {
        exceptionDetails: {
          exceptionId: 1,
          text: 'Uncaught',
          lineNumber: 0,
          columnNumber: 0,
          scriptId: '1',
          url: state.url,
          stackTrace: { callFrames: [{ functionName: '', scriptId: '1', url: state.url, lineNumber: 0, columnNumber: 0 }] },
          exception: {
            type: 'object',
            subtype: 'error',
            className: (err && err.name) || 'Error',
            description: (err && err.stack) || String(err),
            objectId: `mock-error-${state.nextHandle++}`,
          },
        },
      };
    }
    return { result: toRemote(value, returnByValue) };
  }

  // ---- 输入 ----
  function pushEvent(type, extra = {}) {
    state.eventCounts[type] = (state.eventCounts[type] || 0) + 1;
    const entry = { type, t: Date.now() - state.startedAt, ...extra };
    pushLimited(state.events, entry);
    // 模拟 window 捕获监听器（smoke.mjs 的探针依赖此行为）
    const targetSel = extra.target || '#app';
    const targetInfo = state.dom[targetSel] || { tag: 'DIV' };
    emitWindowEvent(type, {
      type,
      clientX: extra.x ?? 0,
      clientY: extra.y ?? 0,
      button: extra.button ?? 0,
      buttons: extra.buttons ?? 0,
      deltaX: extra.deltaX,
      deltaY: extra.deltaY,
      key: extra.key,
      code: extra.code,
      target: { id: String(targetSel).replace(/^#/, ''), tagName: String(targetInfo.tag || 'DIV').toUpperCase() },
      preventDefault() {},
      stopPropagation() {},
    });
  }

  function handleMouse(params) {
    const type = params.type;
    const x = Number(params.x) || 0;
    const y = Number(params.y) || 0;
    const button = params.button || 'none';
    const buttons = Number(params.buttons) || 0;
    state.mouse.x = x;
    state.mouse.y = y;
    state.mouse.buttons = buttons;
    if (type === 'mouseMoved') {
      pushEvent('mousemove', { x, y, buttons });
    } else if (type === 'mousePressed') {
      const target = hitTestAt(state, x, y);
      state.mouse.pressTarget = target;
      if (target === '#text' || target === '#file' || target === '#target') state.focus = target;
      state.clickLog.push({ type: 'mousedown', x, y, button, target });
      pushEvent('mousedown', { x, y, button, buttons, target });
    } else if (type === 'mouseReleased') {
      const target = hitTestAt(state, x, y);
      state.clickLog.push({ type: 'mouseup', x, y, button, target });
      pushEvent('mouseup', { x, y, button, buttons, target });
      if (button === 'left' && state.mouse.pressTarget && state.mouse.pressTarget === target) {
        pushEvent('click', { x, y, button, target });
        if (target === '#target') state.targetClicks += 1;
      }
      state.mouse.pressTarget = null;
    } else if (type === 'mouseWheel') {
      pushEvent('wheel', { x, y, deltaX: params.deltaX ?? 0, deltaY: params.deltaY ?? 0 });
    }
  }

  function handleKey(params) {
    const type = params.type;
    const entry = {
      type,
      key: params.key,
      code: params.code,
      vk: params.windowsVirtualKeyCode,
      text: params.text ?? null,
      modifiers: params.modifiers ?? 0,
    };
    pushLimited(state.keyLog, entry, 300);
    if (type === 'keyDown' || type === 'rawKeyDown') {
      pushEvent('keydown', { key: params.key, code: params.code, modifiers: params.modifiers ?? 0 });
      if (params.key === 'Tab') {
        state.focus = '#target';
      } else if (state.focus === '#text') {
        if (params.key === 'Backspace') state.inputValue = state.inputValue.slice(0, -1);
        else if (params.key === 'Enter') state.inputValue += '\n';
        else if (params.text) state.inputValue += params.text;
      }
    } else if (type === 'keyUp') {
      pushEvent('keyup', { key: params.key, code: params.code, modifiers: params.modifiers ?? 0 });
    }
  }

  function handleInsertText(params) {
    const text = String(params.text || '');
    pushLimited(state.keyLog, { type: 'insertText', text }, 300);
    if (state.focus === '#text') state.inputValue += text;
  }

  function handleSetFileInput(params) {
    const handle = state.handles.get(params.objectId);
    const selector = handle && handle.__selector;
    if (!selector) return { error: { code: -32000, message: 'mock: objectId 不是可用的元素句柄' } };
    const files = [];
    for (const f of params.files || []) {
      if (!existsSync(f)) return { error: { code: -32000, message: `mock: 文件不存在：${f}` } };
      const st = statSync(f);
      files.push({
        name: path.basename(f),
        size: st.size,
        type: /\.png$/i.test(f) ? 'image/png' : 'application/octet-stream',
        lastModified: Math.round(st.mtimeMs),
      });
    }
    state.files[selector] = files;
    state.fileChanged = true;
    return {};
  }

  // ---- 命令分发 ----
  async function handleCommand(socket, kind, msg) {
    const { id, method, params = {} } = msg;
    const respond = (result = {}) => {
      if (socket.open) socket.sendText(JSON.stringify({ id, result }));
    };
    const fail = (code, message) => {
      if (socket.open) socket.sendText(JSON.stringify({ id, error: { code, message } }));
    };
    if (kind === 'page') {
      const summary = { method };
      if (method === 'Runtime.evaluate') summary.expression = String(params.expression || '').slice(0, 220);
      else if (method === 'Input.dispatchMouseEvent' || method === 'Input.dispatchKeyEvent' || method === 'Input.insertText') summary.params = params;
      else if (method === 'DOM.setFileInputFiles') summary.files = params.files;
      else if (method === 'Page.navigate') summary.url = params.url;
      else if (method === 'Page.captureScreenshot') summary.format = params.format;
      state.commands.push(summary);
    } else {
      state.commands.push({ method, params });
    }

    try {
      switch (method) {
        case 'Page.enable':
        case 'Runtime.enable':
        case 'Log.enable':
        case 'Network.enable':
        case 'DOM.enable':
        case 'Page.setLifecycleEventsEnabled':
        case 'Runtime.releaseObject':
          return respond({});
        case 'Page.navigate':
          return respond(handleNavigate(params));
        case 'Runtime.evaluate':
          return respond(await handleEvaluate(params));
        case 'Emulation.setDeviceMetricsOverride':
          state.viewport = {
            width: Number(params.width) || state.viewport.width,
            height: Number(params.height) || state.viewport.height,
            deviceScaleFactor: Number(params.deviceScaleFactor) || 1,
            mobile: !!params.mobile,
          };
          return respond({});
        case 'Page.getLayoutMetrics':
          return respond({
            layoutViewport: { pageX: 0, pageY: 0, clientWidth: state.viewport.width, clientHeight: state.viewport.height },
            visualViewport: { offsetX: 0, offsetY: 0, pageX: 0, pageY: 0, clientWidth: state.viewport.width, clientHeight: state.viewport.height, scale: 1, zoom: 1 },
            contentSize: { x: 0, y: 0, width: state.viewport.width, height: 2200 },
            cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: state.viewport.width, clientHeight: state.viewport.height },
            cssVisualViewport: { offsetX: 0, offsetY: 0, pageX: 0, pageY: 0, clientWidth: state.viewport.width, clientHeight: state.viewport.height, scale: 1, zoom: 1 },
            cssContentSize: { x: 0, y: 0, width: state.viewport.width, height: 2200 },
          });
        case 'Page.captureScreenshot': {
          state.screenshotCalls.push({
            format: params.format || 'png',
            fullPage: !!params.clip,
            clip: params.clip || null,
            captureBeyondViewport: params.captureBeyondViewport ?? null,
            fromSurface: params.fromSurface ?? null,
          });
          return respond({ data: state.screenshotPng });
        }
        case 'Input.dispatchMouseEvent':
          handleMouse(params);
          return respond({});
        case 'Input.dispatchKeyEvent':
          handleKey(params);
          return respond({});
        case 'Input.insertText':
          handleInsertText(params);
          return respond({});
        case 'DOM.setFileInputFiles': {
          const r = handleSetFileInput(params);
          if (r.error) return fail(r.error.code, r.error.message);
          return respond(r);
        }
        case 'Page.handleJavaScriptDialog':
          state.dialogAccepted = !!params.accept;
          state.dialogs.push({ type: 'handled', accepted: !!params.accept, promptText: params.promptText ?? null });
          return respond({});
        case 'Runtime.callFunctionOn': {
          // 未使用；给个明确错误
          return fail(-32601, 'mock-browser: Runtime.callFunctionOn 未实现');
        }
        case 'Browser.close': {
          if (state.ignoreClose) return; // 故意不响应/不退出，用于测试兜底清理
          respond({});
          return later(() => shutdown(), 30);
        }
        case 'Browser.getVersion':
          return respond({ product: 'MockCDP/1.0', revision: 'mock', userAgent: 'MockCDP/1.0', jsVersion: 'mock' });
        default:
          return fail(-32601, `mock-browser: 未实现的方法 ${method}`);
      }
    } catch (err) {
      return fail(-32603, `mock-browser 内部错误: ${err?.message || err}`);
    }
  }

  // ---- HTTP + WebSocket 服务 ----
  const serverSockets = new Set();
  const upgradeSockets = new Set();
  server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const sendJson = (obj, code = 200) => {
      const body = JSON.stringify(obj);
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    try {
      if (u.pathname === '/json/version') return sendJson(versionInfo());
      if (u.pathname === '/json/list' || u.pathname === '/json') return sendJson([targetInfo()]);
      if (u.pathname === '/json/new') return sendJson(targetInfo());
      if (u.pathname === '/json/activate/mock-page') return sendJson({});
      if (u.pathname === '/json/close/mock-page') return sendJson({});
      return sendJson({ error: 'mock-browser: not found' }, 404);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(String(err));
    }
  });
  server.on('connection', (sock) => {
    serverSockets.add(sock);
    sock.on('close', () => serverSockets.delete(sock));
  });
  server.on('upgrade', (req, socket, head) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const key = req.headers['sec-websocket-key'];
      if (!key) {
        socket.destroy();
        return;
      }
      const accept = createHash('sha1').update(key + WS_GUID).digest('base64');
      let kind = null;
      if (u.pathname === '/devtools/page/mock-page') kind = 'page';
      else if (u.pathname === '/devtools/browser/mock-browser') kind = 'browser';
      if (!kind) {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      const ms = new MockSocket(socket);
      upgradeSockets.add(ms);
      if (head && head.length) {
        ms.buffer = Buffer.concat([ms.buffer, head]);
        ms._drain();
      }
      if (kind === 'page') {
        pageSockets.add(ms);
        ms.onClose = () => {
          pageSockets.delete(ms);
          upgradeSockets.delete(ms);
        };
        ms.onMessage = (raw) => {
          let msg;
          try {
            msg = JSON.parse(raw);
          } catch {
            return;
          }
          if (msg && msg.id !== undefined) handleCommand(ms, 'page', msg);
        };
      } else {
        browserSockets.add(ms);
        ms.onClose = () => {
          browserSockets.delete(ms);
          upgradeSockets.delete(ms);
        };
        ms.onMessage = (raw) => {
          let msg;
          try {
            msg = JSON.parse(raw);
          } catch {
            return;
          }
          if (msg && msg.id !== undefined) handleCommand(ms, 'browser', msg);
        };
      }
    } catch {
      try {
        socket.destroy();
      } catch {
        /* ignore */
      }
    }
  });

  async function shutdown(triggeredByClose = true) {
    if (shuttingDown) return;
    shuttingDown = true;
    state.closing = true;
    for (const t of state.timers) clearTimeout(t);
    state.timers.clear();
    for (const ms of [...upgradeSockets]) {
      try {
        ms.close();
      } catch {
        /* ignore */
      }
    }
    upgradeSockets.clear();
    pageSockets.clear();
    browserSockets.clear();
    for (const s of [...serverSockets]) {
      try {
        s.destroy();
      } catch {
        /* ignore */
      }
    }
    serverSockets.clear();
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
      setTimeout(resolve, 500);
    });
    closed = true;
    if (triggeredByClose && typeof onClose === 'function') {
      try {
        onClose();
      } catch {
        /* ignore */
      }
    }
  }

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(requestedPort, '127.0.0.1');
  });
  actualPort = server.address().port;

  return {
    port: actualPort,
    endpoint: `http://127.0.0.1:${actualPort}`,
    pageWsUrl: `ws://127.0.0.1:${actualPort}/devtools/page/mock-page`,
    browserWsUrl: `ws://127.0.0.1:${actualPort}/devtools/browser/mock-browser`,
    state,
    context,
    stop: () => shutdown(false),
    get closed() {
      return closed;
    },
  };
}

// ---------------------------------------------------------------------------
// 作为子进程运行（被 cdp.mjs 当作 Chrome 启动）
// ---------------------------------------------------------------------------

const isMain = (() => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const userDataDirArg = args.find((a) => a.startsWith('--user-data-dir='));
  const portArg = args.find((a) => a.startsWith('--remote-debugging-port='));
  const ignoreClose = args.includes('--mock-ignore-close');
  const clearFileOnChange = args.includes('--mock-clear-file-input');
  const userDataDir = userDataDirArg ? userDataDirArg.slice('--user-data-dir='.length) : null;
  let requestedPort = 0;
  if (portArg) {
    const v = portArg.slice('--remote-debugging-port='.length);
    if (v && v !== '0') requestedPort = Number(v);
  }
  if (!userDataDir) {
    process.stderr.write('[mock-browser] 缺少 --user-data-dir=...\n');
    process.exit(2);
  }
  const devtoolsPortFile = path.join(userDataDir, 'DevToolsActivePort');
  let running = null;
  const stopAndExit = async (code = 0) => {
    try {
      await running?.stop();
    } catch {
      /* ignore */
    }
    process.exit(code);
  };
  process.once('SIGTERM', () => stopAndExit(0));
  process.once('SIGINT', () => stopAndExit(0));
  (async () => {
    try {
      mkdirSync(userDataDir, { recursive: true });
      running = await startMockBrowser({
        port: requestedPort,
        ignoreClose,
        clearFileOnChange,
        onClose: () => {
          // 模拟 Chrome 收到 Browser.close 后自行退出
          setTimeout(() => process.exit(0), 40);
        },
      });
      writeFileSync(devtoolsPortFile, `${running.port}\n/devtools/browser/mock-browser\n`, 'utf8');
      process.stdout.write(`[mock-browser] DevTools listening on ws://127.0.0.1:${running.port}/devtools/browser/mock-browser\n`);
    } catch (err) {
      process.stderr.write(`[mock-browser] 启动失败: ${err?.stack || err}\n`);
      process.exit(1);
    }
  })();
}
