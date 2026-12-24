#!/usr/bin/env node
/**
 * qa/cdp.mjs — 零依赖 Chrome/Edge DevTools Protocol (CDP) 客户端 + CLI
 *
 * 设计目标：
 *  - 仅使用 Node 24 内置能力（child_process / fetch / WebSocket / fs），不依赖 npm 包；
 *  - 用 child_process.spawn 启动本机 Chrome/Edge 无头模式：随机调试端口（--remote-debugging-port=0，
 *    由浏览器写入 DevToolsActivePort）+ 临时 user-data-dir；
 *  - 通过 Node 内置 WebSocket 连接 /json/list 返回的 page target；
 *  - 等待页面加载 / 请求 / 响应 / 选择器 / 自定义条件 / 网络空闲；
 *  - evaluate(JS)、截图（base64 + 保存文件）、鼠标 move/down/up/click、wheel、键盘、setFileInput；
 *  - 收集 console、pageerror、Log 条目、网络请求、JS 对话框；
 *  - 优雅关闭（Browser.close）→ 等待退出 → 兜底 taskkill 进程树 → 清理临时 profile；
 *  - 既可作为 CLI（node qa/cdp.mjs ...），也可作为模块 import。
 *
 * 注意（DSH 沙箱）：若在受限执行环境中运行，Chrome/Edge 可能因命名管道/进程句柄被拒绝而无法启动
 *（crashpad / mojo platform_channel 报“拒绝访问”）。这不是本脚本能绕过的；请改在非受限终端运行，
 * 或使用 --attach 连接外部已启动的无头浏览器。详见 qa/README.md。
 */

import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

export const VERSION = '1.0.0';
export const QA_DIR = path.dirname(fileURLToPath(import.meta.url));
export const TMP_DIR = path.join(QA_DIR, 'tmp');
export const DEFAULT_VIEWPORT = Object.freeze({ width: 1440, height: 900 });
export const DEFAULT_TIMEOUT = 30_000;

/** 无头 + 稳定性 + 禁用后台噪声的默认参数。 */
const BASE_ARGS = [
  '--headless=new',
  '--remote-debugging-port=0',
  '--remote-allow-origins=*',
  // 本机自动化场景（仅访问 127.0.0.1 测试页）默认关闭 Chrome 沙箱与崩溃上报：
  //  - --no-sandbox：在受限/嵌套环境中稳定启动（root 的 danger-full-access 实测需要）
  //  - --disable-crash-reporter / --disable-breakpad：避免 crashpad handler 干扰
  // 如不需要，可通过 extraArgs 之外的方式自行改造；详见 qa/README.md 的安全说明。
  '--no-sandbox',
  '--disable-crash-reporter',
  '--disable-breakpad',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-sync',
  '--disable-extensions',
  '--disable-popup-blocking',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
  '--mute-audio',
  '--hide-scrollbars',
  '--force-device-scale-factor=1',
];

/**
 * 软件 WebGL（SwiftShader）参数：不依赖真实 GPU。
 * Chrome 137+ 在无 GPU 环境下默认禁用软件 WebGL 回退，需显式 --enable-unsafe-swiftshader。
 * 实测说明见 qa/README.md；运行 `node qa/webgl-check.mjs` 可复核本机有效组合。
 */
const WEBGL_ARGS = [
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
];

export const BUTTON_BITS = Object.freeze({ left: 1, right: 2, middle: 4, back: 8, forward: 16 });
const MODIFIER_BITS = Object.freeze({ Alt: 1, Control: 2, Meta: 4, Shift: 8 });

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const randId = () => randomBytes(3).toString('hex');

function abortError() {
  const err = new Error('操作已取消');
  err.name = 'AbortError';
  return err;
}

/** 把本地文件路径 / localhost:port / 完整 URL 统一成可导航 URL。 */
export function normalizeUrl(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('URL 不能为空');
  const s = input.trim();
  // localhost:8765 / 127.0.0.1:8765[/path] 自动补 http://
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(s)) return `http://${s}`;
  const isDrivePath = /^[a-zA-Z]:[\\/]/.test(s);
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s);
  if (hasScheme && !isDrivePath) return s;
  // 其余视为本地路径；允许 "page.html?errors=1#hash" 形式（query/hash 不能交给 pathToFileURL 编码）
  const suffixIndex = s.search(/[?#]/);
  if (suffixIndex >= 0) {
    const filePart = s.slice(0, suffixIndex);
    const suffix = s.slice(suffixIndex);
    return pathToFileURL(path.resolve(filePart)).href + suffix;
  }
  return pathToFileURL(path.resolve(s)).href;
}

/** 仅 hash 不同的同文档导航（不会触发 load 事件）。 */
function isSameDocumentNavigation(fromUrl, toUrl) {
  try {
    const a = new URL(fromUrl);
    const b = new URL(toUrl);
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search && a.hash !== b.hash;
  } catch {
    return false;
  }
}

function normalizeViewport(viewport) {
  if (viewport === undefined || viewport === null) {
    return { ...DEFAULT_VIEWPORT, deviceScaleFactor: 1, mobile: false };
  }
  if (typeof viewport === 'string') {
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(viewport.trim());
    if (!m) throw new Error(`--viewport 格式应为 WxH，例如 1440x900（收到：${viewport}）`);
    return { width: Number(m[1]), height: Number(m[2]), deviceScaleFactor: 1, mobile: false };
  }
  const width = Number(viewport.width ?? DEFAULT_VIEWPORT.width);
  const height = Number(viewport.height ?? DEFAULT_VIEWPORT.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`viewport 宽高必须为正数（收到：${JSON.stringify(viewport)}）`);
  }
  return {
    width: Math.round(width),
    height: Math.round(height),
    deviceScaleFactor: Number(viewport.deviceScaleFactor ?? 1) || 1,
    mobile: !!viewport.mobile,
  };
}

/**
 * 函数字面量字符串（CLI 中方便写 `--eval "() => ..."`）。
 * 注意：不把 IIFE（如 `(() => {...})()`）当作函数字面量——那本身就是一个完整表达式；
 * 因此参数列表用 `[^()]*`，遇到嵌套括号（如 `((...) => ...)()`）不会误判。
 */
function looksLikeFunctionExpression(source) {
  const s = String(source).trim();
  return (
    /^(?:async\s+)?function\b/.test(s) ||
    /^(?:async\s*)?\([^()]*\)\s*=>/.test(s) ||
    /^(?:async\s+)?[A-Za-z_$][\w$]*\s*=>/.test(s)
  );
}

function resolveBrowserPath(selection) {
  const env = process.env;
  const candidates = {
    chrome: [
      env.CHROME_PATH,
      env.CDP_BROWSER,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ],
    edge: [
      env.EDGE_PATH,
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null,
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
    ],
  };
  const raw = selection || env.CDP_BROWSER || 'auto';
  if (raw !== 'auto' && raw !== 'chrome' && raw !== 'edge') {
    if (existsSync(raw)) {
      const base = path.basename(raw).toLowerCase();
      const name = /msedge/.test(base) ? 'edge' : /chrome/.test(base) ? 'chrome' : base;
      return { name, executablePath: path.resolve(raw), realChrome: /chrome|msedge|chromium/i.test(base) };
    }
    throw new Error(`找不到浏览器可执行文件：${raw}（可用 --browser chrome|edge 或环境变量 CDP_BROWSER/CHROME_PATH/EDGE_PATH）`);
  }
  const order = raw === 'auto' ? ['chrome', 'edge'] : [raw];
  const tried = [];
  for (const kind of order) {
    for (const candidate of candidates[kind]) {
      if (!candidate) continue;
      tried.push(candidate);
      if (existsSync(candidate)) {
        return { name: kind, executablePath: candidate, realChrome: true };
      }
    }
  }
  throw new Error(
    `未找到可用的 Chrome/Edge。已尝试：\n  ${tried.join('\n  ')}\n` +
      '请安装 Chrome/Edge，或用 --browser <可执行文件路径> / CDP_BROWSER 指定。',
  );
}

async function fetchJson(url, { timeout = 5000, ...init } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetch(url, { ...init, signal: ac.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}（${url}）`);
    return await res.json();
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`请求超时（${timeout}ms）：${url}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function removeDir(dir) {
  if (!dir) return true;
  for (let i = 0; i < 15; i++) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch {
      /* 文件可能仍被占用，重试 */
    }
    if (!existsSync(dir)) return true;
    await sleep(100);
  }
  return !existsSync(dir);
}

/** 同步杀进程树（Windows 用 taskkill /T /F；POSIX 用进程组/直接 SIGKILL）。 */
function killTreeSync(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return false;
  try {
    if (process.platform === 'win32') {
      let ok = false;
      try {
        const r = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
          timeout: 5000,
        });
        ok = r.status === 0;
      } catch {
        ok = false;
      }
      if (!ok) {
        // taskkill 被拒绝/不可用时，至少终止直接子进程（Chrome 可能留下子进程，正常环境 taskkill 会成功）
        try {
          child.kill('SIGKILL');
          ok = true;
        } catch {
          /* ignore */
        }
      }
      return ok;
    }
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }
    return true;
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    return false;
  }
}

function readTail(filePath, maxBytes = 6000) {
  try {
    if (!filePath || !existsSync(filePath)) return '';
    const txt = readFileSync(filePath, 'utf8');
    return txt.slice(-maxBytes).trim();
  } catch {
    return '';
  }
}

/** 极简事件发射器：on() 返回取消函数。 */
class Emitter {
  constructor() {
    this._listeners = new Map();
  }
  on(event, handler) {
    if (typeof handler !== 'function') throw new TypeError('on() 需要函数');
    let set = this._listeners.get(event);
    if (!set) {
      set = new Set();
      this._listeners.set(event, set);
    }
    set.add(handler);
    return () => this.off(event, handler);
  }
  off(event, handler) {
    const set = this._listeners.get(event);
    if (set) {
      set.delete(handler);
      if (set.size === 0) this._listeners.delete(event);
    }
  }
  emit(event, ...args) {
    const set = this._listeners.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      try {
        handler(...args);
      } catch (err) {
        queueMicrotask(() => {
          // 监听器自身异常不应悄无声息地吞掉，但也不应破坏 CDP 消息循环
          console.error(`[qa/cdp] 事件 ${event} 监听器异常:`, err);
        });
      }
    }
  }
  removeAllListeners() {
    this._listeners.clear();
  }
}

// ---------------------------------------------------------------------------
// 底层 WebSocket CDP 连接
// ---------------------------------------------------------------------------

class WSConnection {
  constructor(url, { timeout = 15_000, label = 'ws' } = {}) {
    this.url = url;
    this.timeout = timeout;
    this.label = label;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.closeInfo = null;
    this.onEvent = () => {};
    this.onClose = () => {};
    this._ws = null;
  }

  async connect() {
    if (typeof WebSocket === 'undefined') {
      throw new Error('当前 Node 没有内置 WebSocket（需要 Node >= 22；本脚本针对 Node 24）。');
    }
    const ws = new WebSocket(this.url);
    this._ws = ws;
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`WebSocket 连接超时（${this.timeout}ms）：${this.url}`)), this.timeout);
        const onOpen = () => {
          clearTimeout(timer);
          cleanup();
          resolve();
        };
        const onError = () => {
          clearTimeout(timer);
          cleanup();
          reject(new Error(`WebSocket 连接失败：${this.url}`));
        };
        const cleanup = () => {
          ws.removeEventListener('open', onOpen);
          ws.removeEventListener('error', onError);
        };
        ws.addEventListener('open', onOpen);
        ws.addEventListener('error', onError);
      });
    } catch (err) {
      this.closed = true;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      throw err;
    }
    ws.addEventListener('message', (ev) => {
      this._handleMessage(ev).catch((err) => {
        console.error(`[qa/cdp] ${this.label} 消息处理异常:`, err);
      });
    });
    ws.addEventListener('close', (ev) => {
      this.closed = true;
      this.closeInfo = { code: ev.code, reason: ev.reason || '' };
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`CDP 连接已断开（${this.label}），${p.method} 未完成${ev.reason ? `：${ev.reason}` : ''}`));
      }
      this.pending.clear();
      this.onClose(this.closeInfo);
    });
    ws.addEventListener('error', () => {
      /* close 事件会跟进；错误详情由 pending 拒绝信息体现 */
    });
  }

  async _handleMessage(ev) {
    let data = ev.data;
    if (typeof data !== 'string') {
      if (data instanceof ArrayBuffer) data = Buffer.from(data).toString('utf8');
      else if (ArrayBuffer.isView(data)) data = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
      else if (data && typeof data.text === 'function') data = await data.text();
      else data = String(data);
    }
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        const err = new Error(`CDP ${pending.method} 失败：${msg.error.message || JSON.stringify(msg.error)}${msg.error.code !== undefined ? `（code ${msg.error.code}）` : ''}`);
        err.cdpError = msg.error;
        pending.reject(err);
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }
    if (msg.method) this.onEvent(msg.method, msg.params ?? {});
  }

  send(method, params = {}, timeout = this.timeout) {
    if (this.closed || !this._ws) {
      return Promise.reject(new Error(`CDP 连接已关闭，无法发送 ${method}`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时（${timeout}ms）`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this._ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 发送失败：${err.message}`));
      }
    });
  }

  async close() {
    if (!this._ws || this.closed) {
      this.closed = true;
      return;
    }
    const ws = this._ws;
    await new Promise((resolve) => {
      if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) return resolve();
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        resolve();
      }, 800);
      ws.addEventListener(
        'close',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      try {
        ws.close();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
    this.closed = true;
  }
}

// ---------------------------------------------------------------------------
// 键盘映射
// ---------------------------------------------------------------------------

const KEY_DEFS = (() => {
  const defs = {
    Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
    Tab: { key: 'Tab', code: 'Tab', vk: 9 },
    Escape: { key: 'Escape', code: 'Escape', vk: 27 },
    Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
    Delete: { key: 'Delete', code: 'Delete', vk: 46 },
    Insert: { key: 'Insert', code: 'Insert', vk: 45 },
    Home: { key: 'Home', code: 'Home', vk: 36 },
    End: { key: 'End', code: 'End', vk: 35 },
    PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
    PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
    ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
    ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
    ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
    ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
    Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
    Shift: { key: 'Shift', code: 'ShiftLeft', vk: 16, modifier: 8 },
    Control: { key: 'Control', code: 'ControlLeft', vk: 17, modifier: 2 },
    Alt: { key: 'Alt', code: 'AltLeft', vk: 18, modifier: 1 },
    Meta: { key: 'Meta', code: 'MetaLeft', vk: 91, modifier: 4 },
    CapsLock: { key: 'CapsLock', code: 'CapsLock', vk: 20 },
  };
  for (let i = 1; i <= 12; i++) defs[`F${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };
  return defs;
})();

const KEY_ALIASES = {
  Esc: 'Escape',
  Return: 'Enter',
  Del: 'Delete',
  Ctrl: 'Control',
  Cmd: 'Meta',
  Command: 'Meta',
  Win: 'Meta',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  ' ': 'Space',
};

const PUNCT_DEFS = {
  '`': { code: 'Backquote', vk: 192, shift: '~' },
  '-': { code: 'Minus', vk: 189, shift: '_' },
  '=': { code: 'Equal', vk: 187, shift: '+' },
  '[': { code: 'BracketLeft', vk: 219, shift: '{' },
  ']': { code: 'BracketRight', vk: 221, shift: '}' },
  '\\': { code: 'Backslash', vk: 220, shift: '|' },
  ';': { code: 'Semicolon', vk: 186, shift: ':' },
  "'": { code: 'Quote', vk: 222, shift: '"' },
  ',': { code: 'Comma', vk: 188, shift: '<' },
  '.': { code: 'Period', vk: 190, shift: '>' },
  '/': { code: 'Slash', vk: 191, shift: '?' },
  ' ': { code: 'Space', vk: 32 },
  '!': { code: 'Digit1', vk: 49, shift: true },
  '@': { code: 'Digit2', vk: 50, shift: true },
  '#': { code: 'Digit3', vk: 51, shift: true },
  '$': { code: 'Digit4', vk: 52, shift: true },
  '%': { code: 'Digit5', vk: 53, shift: true },
  '^': { code: 'Digit6', vk: 54, shift: true },
  '&': { code: 'Digit7', vk: 55, shift: true },
  '*': { code: 'Digit8', vk: 56, shift: true },
  '(': { code: 'Digit9', vk: 57, shift: true },
  ')': { code: 'Digit0', vk: 48, shift: true },
};
const SHIFTED_PUNCT = new Map();
for (const [base, def] of Object.entries(PUNCT_DEFS)) {
  if (typeof def.shift === 'string') SHIFTED_PUNCT.set(def.shift, { code: def.code, vk: def.vk, base });
}

/** 解析按键名/字符为 CDP 键盘描述。 */
export function resolveKey(key) {
  if (typeof key !== 'string' || key === '') throw new Error('按键不能为空');
  let name = key;
  if (KEY_ALIASES[name]) name = KEY_ALIASES[name];
  if (KEY_DEFS[name]) return { ...KEY_DEFS[name] };
  // 单个可打印字符（含空格）
  if ([...name].length === 1) {
    const ch = name;
    const cp = ch.codePointAt(0);
    if (ch === ' ') return { key: ' ', code: 'Space', vk: 32, text: ' ' };
    if (/[a-z]/i.test(ch)) {
      const upper = ch.toUpperCase();
      const isUpper = ch === upper && ch !== ch.toLowerCase();
      return { key: ch, code: `Key${upper}`, vk: upper.charCodeAt(0), text: ch, shift: isUpper || undefined };
    }
    if (/[0-9]/.test(ch)) return { key: ch, code: `Digit${ch}`, vk: ch.charCodeAt(0), text: ch };
    if (PUNCT_DEFS[ch]) {
      const d = PUNCT_DEFS[ch];
      return { key: ch, code: d.code, vk: d.vk, text: ch, shift: d.shift === true ? true : undefined };
    }
    if (SHIFTED_PUNCT.has(ch)) {
      const d = SHIFTED_PUNCT.get(ch);
      return { key: ch, code: d.code, vk: d.vk, text: ch, shift: true };
    }
    return { key: ch, code: '', vk: cp, text: ch };
  }
  throw new Error(`不支持的按键名：${key}（可用：Enter/Tab/Escape/Backspace/Delete/方向键/单字符等）`);
}

// ---------------------------------------------------------------------------
// Page：CDP 会话与高层 API
// ---------------------------------------------------------------------------

/**
 * 一个 page target 的 CDP 会话。
 * 通常由 launch()/attach() 创建；也可手动 new Page({ wsUrl }) 后 await page.connect()。
 */
export class Page extends Emitter {
  constructor({
    wsUrl,
    browserWsUrl = null,
    endpoint = null,
    child = null,
    profileDir = null,
    logPath = null,
    keepProfile = false,
    browser = {},
    timeout = DEFAULT_TIMEOUT,
    viewport = null,
    dialogAction = 'dismiss',
    dialogPrompt = undefined,
    executableArgs = [],
    extraArgs = [],
  } = {}) {
    super();
    if (!wsUrl) throw new Error('Page 需要 wsUrl');
    this.wsUrl = wsUrl;
    this.browserWsUrl = browserWsUrl;
    this.endpoint = endpoint;
    this.child = child;
    this.profileDir = profileDir;
    this.logPath = logPath;
    this.keepProfile = !!keepProfile;
    this.browser = { owned: false, ...browser };
    this.timeout = timeout;
    this.viewport = viewport ? normalizeViewport(viewport) : null;
    this.dialogAction = dialogAction; // 'dismiss' | 'accept' | 'ignore'
    this.dialogPrompt = dialogPrompt;
    this.executableArgs = executableArgs;
    this.extraArgs = extraArgs;

    // 页面状态与采集
    this.url = 'about:blank';
    this.titleValue = '';
    this.console = [];
    this.pageErrors = [];
    this.logs = [];
    this.dialogs = [];
    this.requests = [];
    this.responses = [];
    this.failedRequests = [];
    this._inflight = new Map();
    this._lastNetworkActivity = Date.now();

    // 生命周期
    this._ws = null;
    this._wsClosed = false;
    this._closing = false;
    this._closed = false;
    this._closePromise = null;
    this.closeInfo = null;

    // 输入状态
    this._mouse = { x: 0, y: 0, buttons: 0 };
    this._mousePosKnown = false;

    // 子进程退出跟踪 + 进程退出兜底
    this._childExited = false;
    this._childExitCode = child ? child.exitCode : null;
    this._childSignal = child ? child.signalCode : null;
    this._childExitWaiters = [];
    if (child) {
      if (child.exitCode !== null || child.signalCode !== null) {
        this._childExited = true;
      } else {
        child.once('exit', (code, signal) => {
          this._childExited = true;
          this._childExitCode = code;
          this._childSignal = signal;
          const waiters = this._childExitWaiters.splice(0);
          for (const w of waiters) w();
        });
      }
      this._exitHook = () => {
        if (!this._childExited) {
          try {
            killTreeSync(child);
          } catch {
            /* ignore */
          }
        }
      };
      process.once('exit', this._exitHook);
    } else {
      this._exitHook = null;
    }
  }

  get closed() {
    return this._closed;
  }

  // ---------------- 连接 ----------------

  async connect({ applyViewport = true } = {}) {
    this._ws = new WSConnection(this.wsUrl, { timeout: Math.min(this.timeout, 15_000), label: 'page' });
    this._ws.onEvent = (method, params) => this._handleEvent(method, params);
    this._ws.onClose = (info) => {
      this._wsClosed = true;
      this.emit('disconnected', info);
    };
    await this._ws.connect();
    // 先启用各域，确保导航前就开始收集 console / 异常 / 网络。
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Log.enable');
    await this.send('Network.enable');
    await this.send('DOM.enable');
    if (applyViewport && this.viewport) await this.setViewport(this.viewport);
    return this;
  }

  _assertOpen() {
    if (this._wsClosed || (this._ws && this._ws.closed)) throw new Error('页面连接已断开（浏览器可能已退出或页面已关闭）');
  }

  send(method, params = {}, timeout = this.timeout) {
    if (!this._ws) return Promise.reject(new Error('尚未连接 CDP'));
    return this._ws.send(method, params, timeout);
  }

  // ---------------- 事件分发与采集 ----------------

  _handleEvent(method, params) {
    switch (method) {
      case 'Runtime.consoleAPICalled': {
        const entry = this._makeConsoleEntry(params);
        this.console.push(entry);
        this.emit('console', entry);
        break;
      }
      case 'Runtime.exceptionThrown': {
        const entry = this._makePageError(params.exceptionDetails || {});
        this.pageErrors.push(entry);
        this.emit('pageerror', entry);
        break;
      }
      case 'Log.entryAdded': {
        const e = params.entry || {};
        const entry = {
          level: e.level || 'info',
          source: e.source || '',
          text: e.text || '',
          url: e.url || null,
          line: e.lineNumber !== undefined ? e.lineNumber + 1 : null,
          stackTrace: e.stackTrace || null,
          at: Date.now(),
        };
        this.logs.push(entry);
        this.emit('log', entry);
        break;
      }
      case 'Network.requestWillBeSent': {
        const req = params.request || {};
        const entry = {
          requestId: params.requestId,
          url: req.url || '',
          method: req.method || 'GET',
          resourceType: params.type || '',
          headers: req.headers || {},
          postData: req.postData,
          frameId: params.frameId || null,
          redirect: !!params.redirectResponse,
          ts: params.timestamp ?? Date.now(),
        };
        this.requests.push(entry);
        this._inflight.set(params.requestId, entry);
        this._lastNetworkActivity = Date.now();
        this.emit('request', entry);
        break;
      }
      case 'Network.responseReceived': {
        const r = params.response || {};
        const entry = {
          requestId: params.requestId,
          url: r.url || '',
          status: r.status ?? 0,
          statusText: r.statusText || '',
          mimeType: r.mimeType || '',
          headers: r.headers || {},
          fromDiskCache: !!r.fromDiskCache,
          fromServiceWorker: !!r.fromServiceWorker,
          protocol: r.protocol || null,
          ts: params.timestamp ?? Date.now(),
        };
        this.responses.push(entry);
        this._lastNetworkActivity = Date.now();
        this.emit('response', entry);
        break;
      }
      case 'Network.loadingFinished': {
        this._inflight.delete(params.requestId);
        this._lastNetworkActivity = Date.now();
        this.emit('loadingFinished', params);
        break;
      }
      case 'Network.loadingFailed': {
        const req = this._inflight.get(params.requestId) || this.requests.find((r) => r.requestId === params.requestId);
        this._inflight.delete(params.requestId);
        const entry = {
          requestId: params.requestId,
          url: req?.url || '',
          errorText: params.errorText || 'unknown error',
          canceled: !!params.canceled,
          type: params.type || req?.resourceType || '',
          ts: params.timestamp ?? Date.now(),
        };
        this.failedRequests.push(entry);
        this._lastNetworkActivity = Date.now();
        this.emit('requestfailed', entry);
        break;
      }
      case 'Page.frameNavigated': {
        const frame = params.frame;
        if (frame && !frame.parentId && frame.url) this.url = frame.url;
        break;
      }
      case 'Page.javascriptDialogOpening': {
        const entry = {
          type: params.type || 'alert',
          message: params.message || '',
          defaultPrompt: params.defaultPrompt || '',
          url: params.url || '',
          at: Date.now(),
          autoHandled: null,
        };
        this.dialogs.push(entry);
        if (this.dialogAction === 'accept' || this.dialogAction === 'dismiss') {
          const accept = this.dialogAction === 'accept';
          entry.autoHandled = accept ? 'accept' : 'dismiss';
          const payload = { accept };
          if (accept) payload.promptText = this.dialogPrompt ?? entry.defaultPrompt ?? '';
          this.send('Page.handleJavaScriptDialog', payload, 5000).catch(() => {
            /* 对话框可能已被页面关闭；忽略 */
          });
        }
        this.emit('dialog', entry);
        break;
      }
      case 'Inspector.targetCrashed': {
        this.emit('crash', params);
        break;
      }
      default:
        break;
    }
    // 原始 CDP 事件（可用 page.on('Page.loadEventFired', ...) 订阅）
    this.emit(method, params);
  }

  _formatRemoteObject(o) {
    if (!o || typeof o !== 'object') return String(o);
    if (o.type === 'undefined') return 'undefined';
    if (o.type === 'string') return o.value ?? '';
    if (o.type === 'number' || o.type === 'boolean') return String(o.value);
    if (o.type === 'bigint') return o.unserializableValue ?? `${o.value}n`;
    if (o.type === 'symbol') return o.description ?? 'Symbol()';
    if (o.type === 'function') return o.description ?? 'function';
    if (o.subtype === 'null') return 'null';
    if (o.subtype === 'error') return o.description ?? 'Error';
    if (o.unserializableValue !== undefined) return String(o.unserializableValue);
    if (o.value !== undefined) {
      try {
        return typeof o.value === 'string' ? o.value : JSON.stringify(o.value);
      } catch {
        return String(o.value);
      }
    }
    return o.description ?? `[${o.type}${o.subtype ? `:${o.subtype}` : ''}]`;
  }

  _makeConsoleEntry(params) {
    const args = params.args || [];
    const formatted = args.map((a) => this._formatRemoteObject(a));
    const frame = params.stackTrace?.callFrames?.[0];
    return {
      // CDP 规范中 console.warn 的 type 是 "warning"；个别 mock/版本可能给 "warn"，这里统一成 "warning"
      type: params.type === 'warn' ? 'warning' : params.type || 'log',
      text: formatted.join(' '),
      args: formatted,
      url: frame?.url || null,
      line: frame?.lineNumber !== undefined ? frame.lineNumber + 1 : null,
      column: frame?.columnNumber !== undefined ? frame.columnNumber + 1 : null,
      at: Date.now(),
    };
  }

  _makePageError(details) {
    const ex = details.exception || {};
    const frames = (details.stackTrace?.callFrames || []).map((f) => ({
      functionName: f.functionName || '',
      url: f.url || '',
      line: f.lineNumber !== undefined ? f.lineNumber + 1 : null,
      column: f.columnNumber !== undefined ? f.columnNumber + 1 : null,
    }));
    const message = ex.description || details.text || '未知页面异常';
    return {
      name: ex.className || null,
      message,
      text: details.text || null,
      url: details.url || frames[0]?.url || null,
      line: details.lineNumber !== undefined ? details.lineNumber + 1 : frames[0]?.line ?? null,
      column: details.columnNumber !== undefined ? details.columnNumber + 1 : frames[0]?.column ?? null,
      frames,
      at: Date.now(),
    };
  }

  // ---------------- 通用等待 ----------------

  async wait(ms) {
    await sleep(ms);
  }

  waitForEvent(event, { predicate = null, timeout = this.timeout, signal = null } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      let timer = null;
      let off = null;
      let onAbort = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (off) off();
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      };
      onAbort = () => {
        cleanup();
        reject(abortError());
      };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        cleanup();
        reject(new Error(`等待事件 ${event} 超时（${timeout}ms）`));
      }, timeout);
      off = this.on(event, (...args) => {
        const payload = args[0];
        try {
          if (predicate && !predicate(...args)) return;
        } catch (err) {
          cleanup();
          reject(err);
          return;
        }
        cleanup();
        resolve(payload);
      });
    });
  }

  _isTransientError(err) {
    const m = String(err?.message || '');
    if (this._wsClosed || /页面连接已断开|CDP 连接已断开|连接已关闭/.test(m)) return false;
    return /Execution context was destroyed|Cannot find context|Execution context is not available|Cannot find default execution context|Inspected target navigated|Execution context with given id was not found/i.test(m);
  }

  // ---------------- 导航 ----------------

  async navigate(rawUrl, options = {}) {
    const {
      waitUntil = 'load',
      timeout = this.timeout,
      referrer,
      idleTime = 500,
    } = options;
    if (!['load', 'domcontentloaded', 'networkidle', 'none', 'commit'].includes(waitUntil)) {
      throw new Error(`waitUntil 不支持：${waitUntil}（可用：load|domcontentloaded|networkidle|none）`);
    }
    const url = normalizeUrl(rawUrl);
    const sameDoc = isSameDocumentNavigation(this.url, url);
    let eventName = null;
    if (!sameDoc && waitUntil !== 'none' && waitUntil !== 'commit') {
      eventName = waitUntil === 'domcontentloaded' ? 'Page.domContentEventFired' : 'Page.loadEventFired';
    }

    const ac = new AbortController();
    let waitPromise = null;
    let waiterError = null;
    if (eventName) {
      waitPromise = this.waitForEvent(eventName, { timeout, signal: ac.signal }).catch((err) => {
        waiterError = err;
      });
    }

    // 清理上一次导航遗留的 in-flight 状态，避免影响 networkidle 判断
    this._inflight.clear();
    this._lastNetworkActivity = Date.now();

    let res;
    try {
      res = await this.send('Page.navigate', { url, ...(referrer ? { referrer } : {}) }, timeout);
    } catch (err) {
      ac.abort();
      if (waitPromise) await waitPromise;
      throw err;
    }

    if (res?.errorText) {
      ac.abort();
      if (waitPromise) await waitPromise;
      throw new Error(`导航失败（${res.errorText}）：${url}`);
    }

    if (eventName) {
      if (res && !res.loaderId) {
        // 同文档 / 无 loaderId 的导航不会触发 load 事件
        ac.abort();
        await waitPromise;
        await sleep(60);
      } else {
        await waitPromise;
        if (waiterError && waiterError.name !== 'AbortError') {
          const label = eventName === 'Page.domContentEventFired' ? 'DOMContentLoaded' : 'load';
          throw new Error(`导航等待 ${label} 事件失败（${timeout}ms）：${url} — ${waiterError.message}`);
        }
      }
    } else {
      await sleep(60);
    }

    if (sameDoc) this.url = url;
    if (waitUntil === 'networkidle') {
      await this.waitForNetworkIdle({ timeout, idleTime });
    }
    return { url, loaderId: res?.loaderId ?? null, frameId: res?.frameId ?? null };
  }

  async goto(url, options = {}) {
    return this.navigate(url, options);
  }

  /** 与 navigate({waitUntil:'load'}) 等价，便于在触发导航（点击/JS）前调用。 */
  waitForLoad({ timeout = this.timeout } = {}) {
    return this.waitForEvent('Page.loadEventFired', { timeout });
  }

  // ---------------- 等待选择器 / 条件 / 请求 ----------------

  async waitForSelector(selector, options = {}) {
    const {
      timeout = this.timeout,
      interval = 100,
      state: rawState = 'attached',
      visible = undefined,
    } = options;
    if (typeof selector !== 'string' || !selector) throw new Error('waitForSelector 需要 CSS 选择器字符串');
    const state = visible === true ? 'visible' : visible === false ? 'hidden' : rawState;
    if (!['attached', 'visible', 'detached', 'hidden'].includes(state)) {
      throw new Error(`waitForSelector state 不支持：${state}（可用：attached|visible|detached|hidden）`);
    }
    const sel = JSON.stringify(selector);
    const visibleFn = `(el) => { if (!el) return false; const r = el.getBoundingClientRect && el.getBoundingClientRect(); if (!r || r.width <= 0 || r.height <= 0) return false; const s = (typeof getComputedStyle === 'function' ? getComputedStyle(el) : { display: 'block', visibility: 'visible', opacity: '1' }); return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0'; }`;
    let expr;
    switch (state) {
      case 'attached':
        expr = `(() => { const el = document.querySelector(${sel}); return !!el; })()`;
        break;
      case 'visible':
        expr = `(() => { const el = document.querySelector(${sel}); return (${visibleFn})(el); })()`;
        break;
      case 'detached':
        expr = `(() => { const el = document.querySelector(${sel}); return !el; })()`;
        break;
      case 'hidden':
        expr = `(() => { const el = document.querySelector(${sel}); return !(${visibleFn})(el); })()`;
        break;
    }
    const started = Date.now();
    let lastErr = null;
    let injectedTransient = false;
    while (Date.now() - started < timeout) {
      try {
        const ok = await this.evaluate(expr, { timeout: Math.max(1000, Math.min(5000, timeout)) });
        if (ok) {
          if (injectedTransient) {
            // 仅用于测试等待在导航中重试：不改变结果
          }
          return true;
        }
      } catch (err) {
        if (this._wsClosed || this._closed) throw err;
        lastErr = err;
        if (!this._isTransientError(err)) {
          // 选择器语法错误等：继续重试，超时后给出最后错误
        }
      }
      const remain = timeout - (Date.now() - started);
      if (remain <= 0) break;
      await sleep(Math.min(interval, remain));
    }
    throw new Error(
      `waitForSelector 超时（${timeout}ms）：${selector}（state=${state}）` +
        (lastErr ? `；最后错误：${lastErr.message}` : ''),
    );
  }

  async waitForFunction(fnOrExpr, options = {}) {
    const { timeout = this.timeout, interval = 100, args = [] } = options;
    const started = Date.now();
    const preview = typeof fnOrExpr === 'function' ? fnOrExpr.toString() : String(fnOrExpr);
    let lastErr = null;
    while (Date.now() - started < timeout) {
      try {
        const value = await this.evaluate(fnOrExpr, {
          args,
          timeout: Math.max(1000, Math.min(5000, timeout)),
          awaitPromise: true,
        });
        if (value) return value;
        lastErr = null;
      } catch (err) {
        if (this._wsClosed || this._closed) throw err;
        lastErr = err;
        if (!this._isTransientError(err)) {
          // 用户函数抛错：立即失败，避免掩盖真实 bug
          throw new Error(`waitForFunction 执行失败：${err.message}（表达式：${preview.slice(0, 200)}）`);
        }
      }
      const remain = timeout - (Date.now() - started);
      if (remain <= 0) break;
      await sleep(Math.min(interval, remain));
    }
    throw new Error(
      `waitForFunction 超时（${timeout}ms）` +
        (lastErr ? `；最后错误：${lastErr.message}` : '') +
        `；表达式：${preview.slice(0, 300)}`,
    );
  }

  async waitForNetworkIdle({ timeout = this.timeout, idleTime = 500 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      const now = Date.now();
      if (this._inflight.size === 0 && now - this._lastNetworkActivity >= idleTime) {
        return { idleTime, inflight: 0 };
      }
      await sleep(Math.min(50, Math.max(10, idleTime)));
    }
    const pending = [...this._inflight.values()].slice(0, 6).map((r) => `${r.method} ${r.url}`);
    throw new Error(
      `waitForNetworkIdle 超时（${timeout}ms，idleTime=${idleTime}ms）；仍在进行的请求（${this._inflight.size}）：${pending.join(' | ') || '（无，可能持续有请求活动）'}`,
    );
  }

  _makeMatcher(predicate) {
    if (predicate === undefined || predicate === null) return () => true;
    if (typeof predicate === 'string') return (item) => String(item.url || '').includes(predicate);
    if (predicate instanceof RegExp) {
      return (item) => {
        predicate.lastIndex = 0;
        return predicate.test(String(item.url || ''));
      };
    }
    if (typeof predicate === 'function') return (item) => !!predicate(item);
    if (typeof predicate === 'object') {
      const urlPred = predicate.url;
      const statusPred = predicate.status;
      const methodPred = predicate.method;
      const typePred = predicate.resourceType;
      return (item) => {
        if (urlPred !== undefined) {
          if (urlPred instanceof RegExp) {
            urlPred.lastIndex = 0;
            if (!urlPred.test(String(item.url || ''))) return false;
          } else if (!String(item.url || '').includes(String(urlPred))) return false;
        }
        if (statusPred !== undefined) {
          if (Array.isArray(statusPred) ? !statusPred.includes(item.status) : item.status !== statusPred) return false;
        }
        if (methodPred !== undefined && String(item.method || '').toUpperCase() !== String(methodPred).toUpperCase()) return false;
        if (typePred !== undefined && item.resourceType !== typePred) return false;
        return true;
      };
    }
    throw new Error('请求匹配条件需要是字符串、正则、函数或对象');
  }

  _describePredicate(predicate) {
    if (predicate === undefined || predicate === null) return '（任意）';
    if (typeof predicate === 'string') return JSON.stringify(predicate);
    if (predicate instanceof RegExp) return String(predicate);
    if (typeof predicate === 'function') return '(函数)';
    return JSON.stringify(predicate);
  }

  async waitForRequest(predicate, { timeout = this.timeout, includeExisting = false } = {}) {
    const match = this._makeMatcher(predicate);
    if (includeExisting) {
      const hit = this.requests.find((r) => match(r));
      if (hit) return hit;
    }
    try {
      return await this.waitForEvent('request', { predicate: (r) => match(r), timeout });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      const seen = this.requests.slice(-8).map((r) => `${r.method} ${r.url}`).join(' | ') || '（无）';
      throw new Error(`waitForRequest 超时（${timeout}ms），条件：${this._describePredicate(predicate)}；已见请求：${seen}`);
    }
  }

  async waitForResponse(predicate, { timeout = this.timeout, includeExisting = false } = {}) {
    if (typeof predicate === 'function') {
      const fn = predicate;
      const match = (r) => !!fn(r);
      if (includeExisting) {
        const hit = this.responses.find(match);
        if (hit) return hit;
      }
      try {
        return await this.waitForEvent('response', { predicate: match, timeout });
      } catch {
        const seen = this.responses.slice(-8).map((r) => `${r.status} ${r.url}`).join(' | ') || '（无）';
        throw new Error(`waitForResponse 超时（${timeout}ms），条件：(函数)；已见响应：${seen}`);
      }
    }
    const match = this._makeMatcher(predicate);
    if (includeExisting) {
      const hit = this.responses.find((r) => match(r));
      if (hit) return hit;
    }
    try {
      return await this.waitForEvent('response', { predicate: (r) => match(r), timeout });
    } catch {
      const seen = this.responses.slice(-8).map((r) => `${r.status} ${r.url}`).join(' | ') || '（无）';
      throw new Error(`waitForResponse 超时（${timeout}ms），条件：${this._describePredicate(predicate)}；已见响应：${seen}`);
    }
  }

  // ---------------- JS 求值 ----------------

  _buildExpression(expression, args = []) {
    if (typeof expression === 'function') {
      const serializedArgs = JSON.stringify(Array.isArray(args) ? args : []);
      return `(${expression.toString()})(...${serializedArgs})`;
    }
    if (typeof expression === 'string') {
      const s = expression.trim();
      if (!s) throw new Error('evaluate 表达式不能为空');
      if (looksLikeFunctionExpression(s)) {
        const serializedArgs = JSON.stringify(Array.isArray(args) ? args : []);
        return `(${s})(...${serializedArgs})`;
      }
      if (Array.isArray(args) && args.length > 0) {
        throw new Error('字符串形式的 evaluate 表达式不支持 args；请传入函数，例如 (a) => a + 1');
      }
      return expression;
    }
    throw new TypeError('evaluate 需要字符串表达式或函数');
  }

  async _evaluateRaw(expression, { args = [], timeout = this.timeout, awaitPromise = true, returnByValue = true, userGesture = true } = {}) {
    this._assertOpen();
    const expr = this._buildExpression(expression, args);
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression: expr,
        awaitPromise,
        returnByValue,
        userGesture,
        includeCommandLineAPI: false,
        generatePreview: false,
        silent: false,
      },
      timeout,
    );
    return { res, expr };
  }

  /**
   * 执行 JS 并返回可 JSON 序列化的值。
   * - expression 可以是字符串表达式，或函数（会被序列化调用；不能捕获闭包变量，参数通过 options.args 传入且必须可 JSON 序列化）
   * - 字符串若以函数字面量开头（`() =>` / `function`）会自动调用
   * - 断言/异常会抛出 EvaluationError
   * - NaN/Infinity/-0/BigInt 以字符串形式返回
   */
  async evaluate(expression, options = {}) {
    const { res, expr } = await this._evaluateRaw(expression, options);
    if (res.exceptionDetails) {
      const details = res.exceptionDetails;
      const msg = details.exception?.description || details.text || '未知异常';
      const err = new Error(`evaluate 失败：${msg}`);
      err.name = 'EvaluationError';
      err.expression = expr;
      err.exceptionDetails = details;
      throw err;
    }
    const result = res.result || {};
    if (result.type === 'undefined') return undefined;
    if (result.unserializableValue !== undefined) return result.unserializableValue;
    if (options.returnByValue === false) {
      return {
        objectId: result.objectId ?? null,
        type: result.type ?? null,
        subtype: result.subtype ?? null,
        className: result.className ?? null,
        description: result.description ?? null,
        value: result.value,
      };
    }
    return result.value;
  }

  /** 返回远端对象句柄（objectId）；注意调用 releaseObject() 释放。 */
  async evaluateHandle(expression, options = {}) {
    const { res } = await this._evaluateRaw(expression, { ...options, returnByValue: false });
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || '未知异常';
      const err = new Error(`evaluateHandle 失败：${msg}`);
      err.name = 'EvaluationError';
      err.exceptionDetails = res.exceptionDetails;
      throw err;
    }
    const result = res.result || {};
    return { objectId: result.objectId ?? null, type: result.type ?? null, subtype: result.subtype ?? null, description: result.description ?? null };
  }

  async releaseObject(objectId) {
    if (!objectId) return;
    await this.send('Runtime.releaseObject', { objectId }).catch(() => {});
  }

  async title() {
    const t = await this.evaluate('document.title');
    return typeof t === 'string' ? t : '';
  }

  // ---------------- 截图 ----------------

  /**
   * 截图并返回 { base64, path, bytes, width, height, format }。
   * @param {object} options
   * @param {string} [options.path] 保存路径（自动创建目录）
   * @param {boolean} [options.fullPage] 整页截图（Page.getLayoutMetrics + captureBeyondViewport）
   * @param {'png'|'jpeg'|'webp'} [options.format]
   * @param {number} [options.quality] jpeg/webp 质量
   * @param {{x:number,y:number,width:number,height:number,scale?:number}} [options.clip]
   */
  async screenshot(options = {}) {
    const {
      path: filePath,
      format = 'png',
      quality,
      fullPage = false,
      clip,
      captureBeyondViewport,
      timeout = Math.max(this.timeout, 60_000),
    } = options;
    if (!['png', 'jpeg', 'webp'].includes(format)) throw new Error(`不支持的截图格式：${format}`);
    let clipObj = clip || null;
    if (fullPage) {
      const metrics = await this.send('Page.getLayoutMetrics', {}, timeout);
      const size = metrics.cssContentSize || metrics.contentSize;
      if (!size || !size.width || !size.height) throw new Error('整页截图失败：无法获取页面内容尺寸');
      clipObj = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
    }
    const params = {
      format,
      fromSurface: true,
      captureBeyondViewport: fullPage ? true : captureBeyondViewport ?? undefined,
    };
    if (format === 'jpeg' || format === 'webp') params.quality = quality ?? 90;
    if (clipObj) params.clip = clipObj;
    if (params.captureBeyondViewport === undefined) delete params.captureBeyondViewport;
    const res = await this.send('Page.captureScreenshot', params, timeout);
    if (!res?.data) throw new Error('截图失败：CDP 未返回图片数据');
    let savedPath = null;
    let bytes = null;
    if (filePath) {
      savedPath = path.resolve(filePath);
      mkdirSync(path.dirname(savedPath), { recursive: true });
      const buf = Buffer.from(res.data, 'base64');
      if (buf.length === 0) throw new Error('截图失败：图片数据为空');
      writeFileSync(savedPath, buf);
      bytes = buf.length;
    }
    const vp = this.viewport || DEFAULT_VIEWPORT;
    return {
      base64: res.data,
      path: savedPath,
      bytes,
      format,
      width: clipObj ? Math.round(clipObj.width) : Math.round(vp.width),
      height: clipObj ? Math.round(clipObj.height) : Math.round(vp.height),
    };
  }

  // ---------------- 视口 / 鼠标 / 滚轮 ----------------

  async setViewport(viewport) {
    const vp = normalizeViewport(viewport);
    this.viewport = vp;
    await this.send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.deviceScaleFactor,
      mobile: vp.mobile,
      screenWidth: vp.width,
      screenHeight: vp.height,
    });
    return vp;
  }

  mousePosition() {
    return { x: this._mouse.x, y: this._mouse.y, buttons: this._mouse.buttons };
  }

  async _dispatchMouse(type, payload, timeout) {
    await this.send(
      'Input.dispatchMouseEvent',
      {
        type,
        x: payload.x,
        y: payload.y,
        button: payload.button ?? 'none',
        buttons: payload.buttons ?? 0,
        clickCount: payload.clickCount ?? 0,
        modifiers: payload.modifiers ?? 0,
        ...(payload.deltaX !== undefined ? { deltaX: payload.deltaX } : {}),
        ...(payload.deltaY !== undefined ? { deltaY: payload.deltaY } : {}),
        ...(payload.pointerType ? { pointerType: payload.pointerType } : {}),
      },
      timeout,
    );
  }

  async mouseMove(x, y, { steps = 1, timeout = this.timeout, modifiers = 0 } = {}) {
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error('mouseMove 需要数值坐标');
    const tx = Number(x);
    const ty = Number(y);
    const n = Math.max(1, Math.floor(steps));
    const sx = this._mouse.x;
    const sy = this._mouse.y;
    for (let i = 1; i <= n; i++) {
      const px = i === n ? tx : sx + ((tx - sx) * i) / n;
      const py = i === n ? ty : sy + ((ty - sy) * i) / n;
      await this._dispatchMouse('mouseMoved', { x: px, y: py, button: 'none', buttons: this._mouse.buttons, modifiers }, timeout);
      this._mouse.x = px;
      this._mouse.y = py;
    }
    this._mousePosKnown = true;
    return { x: tx, y: ty, steps: n };
  }

  async mouseDown({ x, y, button = 'left', clickCount = 1, modifiers = 0, timeout = this.timeout } = {}) {
    const bit = BUTTON_BITS[button];
    if (bit === undefined) throw new Error(`mouseDown button 不支持：${button}（left|right|middle|back|forward）`);
    if (x !== undefined || y !== undefined) {
      if (x !== undefined) this._mouse.x = Number(x);
      if (y !== undefined) this._mouse.y = Number(y);
      this._mousePosKnown = true;
    }
    const buttons = this._mouse.buttons | bit;
    await this._dispatchMouse('mousePressed', { x: this._mouse.x, y: this._mouse.y, button, buttons, clickCount, modifiers }, timeout);
    this._mouse.buttons = buttons;
    return { x: this._mouse.x, y: this._mouse.y, button, buttons, clickCount };
  }

  async mouseUp({ x, y, button = 'left', clickCount = 1, modifiers = 0, timeout = this.timeout } = {}) {
    const bit = BUTTON_BITS[button];
    if (bit === undefined) throw new Error(`mouseUp button 不支持：${button}`);
    if (x !== undefined || y !== undefined) {
      if (x !== undefined) this._mouse.x = Number(x);
      if (y !== undefined) this._mouse.y = Number(y);
      this._mousePosKnown = true;
    }
    const buttons = this._mouse.buttons & ~bit;
    await this._dispatchMouse('mouseReleased', { x: this._mouse.x, y: this._mouse.y, button, buttons, clickCount, modifiers }, timeout);
    this._mouse.buttons = buttons;
    return { x: this._mouse.x, y: this._mouse.y, button, buttons, clickCount };
  }

  async click(x, y, { button = 'left', clickCount = 1, delay = 0, modifiers = 0, timeout = this.timeout } = {}) {
    await this.mouseMove(x, y, { timeout });
    await this.mouseDown({ x, y, button, clickCount, modifiers, timeout });
    if (delay > 0) await sleep(delay);
    await this.mouseUp({ x, y, button, clickCount, modifiers, timeout });
    return { x: Number(x), y: Number(y), button, clickCount };
  }

  async wheel(x, y, { deltaX = 0, deltaY = 0, modifiers = 0, timeout = this.timeout } = {}) {
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new Error('wheel 需要数值坐标 (x, y)');
    if (!Number.isFinite(Number(deltaX)) || !Number.isFinite(Number(deltaY))) throw new Error('wheel 需要数值 deltaX/deltaY');
    this._mouse.x = Number(x);
    this._mouse.y = Number(y);
    this._mousePosKnown = true;
    await this._dispatchMouse(
      'mouseWheel',
      { x: this._mouse.x, y: this._mouse.y, button: 'none', buttons: this._mouse.buttons, deltaX: Number(deltaX), deltaY: Number(deltaY), modifiers },
      timeout,
    );
    return { x: this._mouse.x, y: this._mouse.y, deltaX: Number(deltaX), deltaY: Number(deltaY) };
  }

  /** 滚动到元素中心并返回其视口坐标；找不到返回 null。 */
  async elementCenter(selector, { timeout = this.timeout } = {}) {
    if (typeof selector !== 'string' || !selector) throw new Error('elementCenter 需要 CSS 选择器');
    const info = await this.evaluate(
      (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        if (typeof el.scrollIntoView === 'function') {
          try {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          } catch {
            // 旧版本不支持 behavior:'instant' 时退回默认（无 CSS smooth 时同样是即时滚动）
            try {
              el.scrollIntoView({ block: 'center', inline: 'center' });
            } catch {
              /* ignore */
            }
          }
        }
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
      },
      { args: [selector], timeout },
    );
    return info;
  }

  async clickSelector(selector, options = {}) {
    const { timeout = this.timeout, ...clickOptions } = options;
    const info = await this.elementCenter(selector, { timeout });
    if (!info) throw new Error(`clickSelector 找不到元素：${selector}`);
    if (info.width <= 0 || info.height <= 0) throw new Error(`clickSelector 元素不可见（宽高为 0）：${selector}`);
    // scrollIntoView 后等一帧再取一次坐标，避免布局尚未稳定
    await sleep(50);
    const fresh = await this.elementCenter(selector, { timeout });
    if (!fresh) throw new Error(`clickSelector 元素在滚动后消失：${selector}`);
    return this.click(fresh.x, fresh.y, clickOptions);
  }

  // ---------------- 键盘 ----------------

  _keyDescriptor(key, { modifiers = 0, text } = {}) {
    const def = resolveKey(key);
    let mods = Number(modifiers) || 0;
    if (def.shift) mods |= MODIFIER_BITS.Shift;
    let payloadText = text !== undefined ? text : def.text;
    if (payloadText !== undefined && payloadText !== null && (mods & (MODIFIER_BITS.Alt | MODIFIER_BITS.Control | MODIFIER_BITS.Meta))) {
      // Ctrl/Alt/Meta 组合键不产生文本输入，避免 Ctrl+A 变成插入 "a"
      payloadText = undefined;
    }
    return { def, mods, payloadText };
  }

  async keyDown(key, { modifiers = 0, text, timeout = this.timeout } = {}) {
    const { def, mods, payloadText } = this._keyDescriptor(key, { modifiers, text });
    const hasText = payloadText !== undefined && payloadText !== null;
    const payload = {
      type: hasText ? 'keyDown' : 'rawKeyDown',
      key: def.key,
      code: def.code || undefined,
      windowsVirtualKeyCode: def.vk,
      nativeVirtualKeyCode: def.vk,
      modifiers: mods,
    };
    if (hasText) {
      payload.text = String(payloadText);
      payload.unmodifiedText = String(payloadText);
    }
    if (!payload.code) delete payload.code;
    await this.send('Input.dispatchKeyEvent', payload, timeout);
    return { key: def.key, code: def.code || '', modifiers: mods, text: hasText ? String(payloadText) : null };
  }

  async keyUp(key, { modifiers = 0, timeout = this.timeout } = {}) {
    const { def, mods } = this._keyDescriptor(key, { modifiers });
    await this.send(
      'Input.dispatchKeyEvent',
      {
        type: 'keyUp',
        key: def.key,
        code: def.code || undefined,
        windowsVirtualKeyCode: def.vk,
        nativeVirtualKeyCode: def.vk,
        modifiers: mods,
      },
      timeout,
    );
    return { key: def.key, code: def.code || '', modifiers: mods };
  }

  async press(key, { modifiers = 0, delay = 0, text, timeout = this.timeout } = {}) {
    const down = await this.keyDown(key, { modifiers, text, timeout });
    if (delay > 0) await sleep(delay);
    await this.keyUp(key, { modifiers, timeout });
    return { key: down.key, code: down.code, modifiers: down.modifiers, text: down.text };
  }

  async insertText(text, { timeout = this.timeout } = {}) {
    if (typeof text !== 'string') throw new Error('insertText 需要字符串');
    await this.send('Input.insertText', { text }, timeout);
    return { text };
  }

  /**
   * 逐字符输入。ASCII 走真实 keyDown/keyUp；非 ASCII（如中文）走 Input.insertText。
   * 换行/Tab 分别映射为 Enter/Tab 键。
   */
  async type(text, { delay = 0, timeout = this.timeout } = {}) {
    if (typeof text !== 'string') throw new Error('type 需要字符串');
    let pendingNonAscii = '';
    const flush = async () => {
      if (pendingNonAscii) {
        await this.insertText(pendingNonAscii, { timeout });
        pendingNonAscii = '';
      }
    };
    for (const ch of text) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x20 && cp <= 0x7e) {
        await flush();
        await this.press(ch, { timeout });
      } else if (ch === '\n' || ch === '\r') {
        await flush();
        await this.press('Enter', { timeout });
      } else if (ch === '\t') {
        await flush();
        await this.press('Tab', { timeout });
      } else if (cp > 0x7f) {
        pendingNonAscii += ch;
        continue;
      } else {
        // 其他控制字符：忽略
        continue;
      }
      if (delay > 0) await sleep(delay);
    }
    await flush();
    return { text, length: [...text].length };
  }

  // ---------------- 文件输入 ----------------

  /**
   * 给 <input type="file"> 设置真实文件路径（绝对路径校验存在）。
   * 返回回读到的文件名，便于断言。支持 selector 由调用方传入；多文件需 input 带 multiple。
   */
  async setFileInput(selector, files, { timeout = this.timeout } = {}) {
    if (typeof selector !== 'string' || !selector) throw new Error('setFileInput 需要 CSS 选择器');
    const list = (Array.isArray(files) ? files : [files]).map((f) => path.resolve(String(f)));
    if (list.length === 0) throw new Error('setFileInput 至少需要一个文件路径');
    for (const f of list) {
      let st;
      try {
        st = await fsp.stat(f);
      } catch {
        throw new Error(`setFileInput 文件不存在：${f}`);
      }
      if (!st.isFile()) throw new Error(`setFileInput 不是普通文件：${f}`);
    }

    // 1) 在元素上装 input/change 探测器：不同 Chrome 版本对 DOM.setFileInputFiles 是否原生触发事件不一致，
    //    若原生未触发，harness 会在设置文件后补发 input/change，保证应用能收到变更。
    await this.evaluate(
      (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const probe = { input: 0, change: 0 };
        window.__qaHarnessFileProbe = probe;
        const onInput = () => {
          probe.input += 1;
        };
        const onChange = () => {
          probe.change += 1;
        };
        el.addEventListener('input', onInput, { capture: true, once: true });
        el.addEventListener('change', onChange, { capture: true, once: true });
        el.__qaHarnessProbe = { onInput, onChange };
        return true;
      },
      { args: [selector], timeout },
    );

    const handle = await this.evaluateHandle((sel) => document.querySelector(sel), { args: [selector], timeout });
    if (!handle.objectId) throw new Error(`setFileInput 找不到文件输入框：${selector}`);
    try {
      await this.send('DOM.setFileInputFiles', { files: list, objectId: handle.objectId }, timeout);
    } finally {
      await this.releaseObject(handle.objectId);
    }

    const readInputInfo = async () => {
      try {
        return await this.evaluate(
          (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const names = el.files ? Array.from(el.files).map((f) => f.name) : [];
            return { names, count: names.length, inputType: el.type || null, multiple: !!el.multiple };
          },
          { args: [selector], timeout },
        );
      } catch {
        return null;
      }
    };
    // 立即回读一次：有些应用（如 MC皮肤工坊）在 change 处理完成后会清空 input.value，稍后就读不到了
    const initialInfo = await readInputInfo();

    // 2) 等待原生 change（最多 ~240ms）
    const readProbe = async () => {
      try {
        return await this.evaluate(
          () => (window.__qaHarnessFileProbe ? { input: window.__qaHarnessFileProbe.input || 0, change: window.__qaHarnessFileProbe.change || 0 } : { input: 0, change: 0 }),
          { timeout: 3000 },
        );
      } catch {
        return { input: 0, change: 0 };
      }
    };
    let probe = await readProbe();
    for (let i = 0; i < 6 && (!probe || probe.change === 0); i++) {
      await sleep(40);
      probe = await readProbe();
    }

    // 3) 原生未触发则补发 input + change（冒泡）
    let eventsDispatchedByHarness = false;
    if (!probe || probe.change === 0) {
      await this.evaluate(
        (sel) => {
          const el = document.querySelector(sel);
          if (!el) return false;
          try {
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } catch {
            return false;
          }
          return true;
        },
        { args: [selector], timeout },
      );
      eventsDispatchedByHarness = true;
      await sleep(50);
    }

    // 4) 回读 input.files；若应用已清空 input.value，则退回 initialInfo / 请求文件名
    let info = initialInfo && initialInfo.count > 0 ? initialInfo : null;
    let lastInfo = null;
    for (let i = 0; i < 8; i++) {
      lastInfo = await readInputInfo();
      if (lastInfo && lastInfo.count > 0) {
        info = lastInfo;
        break;
      }
      await sleep(40);
    }
    const requestedNames = list.map((f) => path.basename(f));
    const readbackCount = lastInfo ? lastInfo.count : 0;
    const inputClearedByPage = readbackCount === 0;
    const names = info && info.names && info.names.length ? info.names : requestedNames;
    const count = info && info.count > 0 ? info.count : requestedNames.length;
    const inputType = (lastInfo && lastInfo.inputType) || (info && info.inputType) || null;
    const multiple = !!(lastInfo && lastInfo.multiple) || !!(info && info.multiple);

    // 5) 清理探测器（不污染应用环境）
    await this.evaluate(
      (sel) => {
        const el = document.querySelector(sel);
        try {
          if (el && el.__qaHarnessProbe) {
            el.removeEventListener('input', el.__qaHarnessProbe.onInput, { capture: true });
            el.removeEventListener('change', el.__qaHarnessProbe.onChange, { capture: true });
            delete el.__qaHarnessProbe;
          }
        } catch {
          /* ignore */
        }
        try {
          delete window.__qaHarnessFileProbe;
        } catch {
          /* ignore */
        }
      },
      { args: [selector], timeout },
    ).catch(() => {});

    return {
      selector,
      files: list,
      // names/count 始终反映“成功设置的文件”（请求列表兜底）；readbackCount 反映回读时 input.files 的实际情况
      names,
      count,
      readbackCount,
      inputClearedByPage,
      inputType,
      multiple,
      eventsDispatchedByHarness,
      nativeEvents: probe || { input: 0, change: 0 },
    };
  }

  async setInputFiles(selector, files, options = {}) {
    return this.setFileInput(selector, files, options);
  }

  // ---------------- 对话框 ----------------

  async handleDialog(accept = true, promptText = undefined) {
    const payload = { accept: !!accept };
    if (accept && promptText !== undefined) payload.promptText = String(promptText);
    await this.send('Page.handleJavaScriptDialog', payload);
    return { accept: !!accept, promptText: payload.promptText ?? null };
  }

  // ---------------- 错误检查 ----------------

  errorChecks() {
    const consoleErrors = this.console.filter((c) => c.type === 'error' || c.type === 'assert');
    const logErrors = this.logs.filter((l) => l.level === 'error');
    return {
      pageErrors: this.pageErrors,
      consoleErrors,
      logErrors,
      failedRequests: this.failedRequests,
      hasErrors: this.pageErrors.length > 0 || consoleErrors.length > 0 || logErrors.length > 0,
    };
  }

  // ---------------- 关闭 ----------------

  async _waitChildExit(ms) {
    if (!this.child || this._childExited) return true;
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve(false);
      }, Math.max(0, ms));
      this._childExitWaiters.push(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /** 通过 browser 级 WebSocket 发送 Browser.close（优雅退出），等待响应或 socket 关闭。 */
  async _requestBrowserClose(timeoutMs) {
    if (!this.browserWsUrl) throw new Error('缺少 browser WebSocket 地址');
    if (typeof WebSocket === 'undefined') throw new Error('当前 Node 没有内置 WebSocket');
    const ws = new WebSocket(this.browserWsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        reject(new Error('连接 browser WebSocket 超时'));
      }, Math.min(timeoutMs, 3000));
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('连接 browser WebSocket 失败'));
        },
        { once: true },
      );
    });
    try {
      ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, Math.min(Math.max(timeoutMs, 500), 2000));
        ws.addEventListener('close', finish, { once: true });
        ws.addEventListener('message', (ev) => {
          try {
            const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
            if (msg.id === 1) setTimeout(finish, 60);
          } catch {
            /* ignore */
          }
        });
      });
    } finally {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }

  async _doClose(timeout) {
    const info = {
      owned: !!this.browser.owned,
      browserCloseRequested: false,
      pageBrowserCloseRequested: false,
      killed: false,
      exited: false,
      exitCode: null,
      signal: null,
      profileDir: this.profileDir,
      profileRemoved: false,
      profileKept: false,
      disconnected: false,
    };
    if (this.browser.owned && this.child) {
      // 1) 优先 Browser.close（优雅退出整个浏览器）
      try {
        await this._requestBrowserClose(timeout);
        info.browserCloseRequested = true;
      } catch (err) {
        info.browserCloseError = err.message;
      }
      let exited = await this._waitChildExit(Math.max(500, timeout));
      if (!exited) {
        // 2) 某些环境 Browser.close 无响应；尝试从 page 会话发一次
        try {
          await this.send('Browser.close', {}, Math.min(1500, Math.max(500, timeout)));
          info.pageBrowserCloseRequested = true;
        } catch {
          /* ignore */
        }
        exited = await this._waitChildExit(1500);
      }
      if (!exited) {
        // 3) 兜底：杀进程树
        info.killed = killTreeSync(this.child);
        exited = await this._waitChildExit(2500);
      }
      info.exited = exited;
      info.exitCode = this.child.exitCode;
      info.signal = this.child.signalCode;
    } else {
      info.disconnected = true;
    }

    try {
      if (this._ws) await this._ws.close();
    } catch {
      /* ignore */
    }

    if (this.browser.owned && this.profileDir) {
      if (this.keepProfile) {
        info.profileKept = true;
      } else {
        info.profileRemoved = await removeDir(this.profileDir);
      }
    }

    if (this._exitHook) {
      process.removeListener('exit', this._exitHook);
      this._exitHook = null;
    }
    this.closeInfo = info;
    this.emit('close', info);
    return info;
  }

  /** 幂等关闭：Browser.close → 等待退出 → 兜底杀进程树 → 删除临时 profile。 */
  async close({ timeout = 5000 } = {}) {
    if (this._closed) return this.closeInfo;
    if (this._closing && this._closePromise) return this._closePromise;
    this._closing = true;
    this._closePromise = this._doClose(timeout)
      .catch((err) => {
        // 关闭流程绝不能掩盖主流程错误；记录后返回基础信息
        const fallback = { owned: !!this.browser.owned, error: err.message, exitCode: this.child?.exitCode ?? null };
        this.closeInfo = fallback;
        return fallback;
      })
      .finally(() => {
        this._closing = false;
        this._closed = true;
        this._wsClosed = true;
      });
    return this._closePromise;
  }
}

// ---------------------------------------------------------------------------
// launch / attach
// ---------------------------------------------------------------------------

/**
 * 启动无头 Chrome/Edge 并连接其 page target。
 *
 * @param {object} [options]
 * @param {'auto'|'chrome'|'edge'|string} [options.browser] 浏览器种类或可执行文件路径；也可用 CDP_BROWSER/CHROME_PATH/EDGE_PATH
 * @param {object|string} [options.viewport] {width,height,deviceScaleFactor,mobile} 或 "1440x900"
 * @param {number} [options.timeout] 单次 CDP 操作超时（默认 30000ms）
 * @param {number} [options.launchTimeout] 等待浏览器启动超时（默认 30000ms）
 * @param {boolean} [options.webgl=true] 是否附加 SwiftShader 软件 WebGL 参数
 * @param {string[]} [options.extraArgs] 追加浏览器参数（写在默认参数之后）
 * @param {string} [options.profileDir] 指定 user-data-dir；默认 qa/tmp/profile-<ts>-<rand>
 * @param {boolean} [options.keepProfile=false] 关闭后保留 profile（调试用）
 * @param {string} [options.logPath] 浏览器 stdout/stderr 日志文件；默认 <profile>/browser.log
 * @param {'dismiss'|'accept'|'ignore'} [options.dialogAction='dismiss'] JS 对话框默认行为
 * @param {string} [options.dialogPrompt] prompt() 自动接受时的输入
 * @param {string} [options.executablePath] 直接指定可执行文件（如测试用 mock）
 * @param {string[]} [options.executableArgs] 可执行文件前置参数（仅测试用）
 * @returns {Promise<Page>}
 */
export async function launch(options = {}) {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  const viewport = normalizeViewport(options.viewport);
  const keepProfile = !!options.keepProfile;
  const selection = resolveBrowserPath(options.executablePath || options.browser);
  const launchTimeout = options.launchTimeout ?? 30_000;
  const webgl = options.webgl !== false;
  const extraArgs = [...(options.extraArgs || [])];
  const executableArgs = [...(options.executableArgs || [])];
  const profileDir = path.resolve(options.profileDir || path.join(TMP_DIR, `profile-${Date.now()}-${randId()}`));
  const logPath = path.resolve(options.logPath || path.join(profileDir, 'browser.log'));

  mkdirSync(profileDir, { recursive: true });
  mkdirSync(path.dirname(logPath), { recursive: true });
  // 清掉上次遗留的 DevToolsActivePort，避免读到陈旧端口
  try {
    rmSync(path.join(profileDir, 'DevToolsActivePort'), { force: true });
  } catch {
    /* ignore */
  }

  const chromeArgs = [
    ...BASE_ARGS,
    ...(webgl ? WEBGL_ARGS : []),
    `--user-data-dir=${profileDir}`,
    `--window-size=${viewport.width},${viewport.height}`,
    ...extraArgs,
    'about:blank',
  ];

  let child = null;
  let page = null;

  try {
    // 注意：在受限沙箱中，pipe stdio 会 EPERM；把 stdout/stderr 重定向到文件即可（也便于诊断）。
    let fd = null;
    try {
      fd = openSync(logPath, 'a');
      child = spawn(selection.executablePath, [...executableArgs, ...chromeArgs], {
        stdio: ['ignore', fd, fd],
        windowsHide: true,
        detached: false,
      });
      child.on('error', () => {
        /* 错误在轮询中通过 exit/exitCode 与日志体现 */
      });
    } finally {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }

    // 1) 等待 DevToolsActivePort（随机端口由浏览器写入）
    const portFile = path.join(profileDir, 'DevToolsActivePort');
    let port = null;
    const start = Date.now();
    while (Date.now() - start < launchTimeout) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`浏览器进程提前退出（exitCode=${child.exitCode}, signal=${child.signalCode}）`);
      }
      if (existsSync(portFile)) {
        try {
          const lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
          const p = Number(lines[0]);
          if (Number.isInteger(p) && p > 0) {
            port = p;
            break;
          }
        } catch {
          /* 文件可能正在写入，下一轮再读 */
        }
      }
      await sleep(50);
    }
    if (!port) throw new Error(`等待 DevToolsActivePort 超时（${launchTimeout}ms）`);

    // 2) 读取 /json/version 与 /json/list（page target）
    let version = null;
    let targets = null;
    let lastApiErr = null;
    const apiStart = Date.now();
    while (Date.now() - apiStart < 10_000) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`浏览器进程在暴露 DevTools 后退出（exitCode=${child.exitCode}, signal=${child.signalCode}）`);
      }
      try {
        version = await fetchJson(`http://127.0.0.1:${port}/json/version`, { timeout: 3000 });
        targets = await fetchJson(`http://127.0.0.1:${port}/json/list`, { timeout: 3000 });
        if (Array.isArray(targets)) break;
      } catch (err) {
        lastApiErr = err;
        targets = null;
      }
      await sleep(100);
    }
    if (!Array.isArray(targets)) {
      throw new Error(`无法读取 /json/list（端口 ${port}）：${lastApiErr?.message || '无响应'}`);
    }
    let target = targets.find((t) => t && t.type === 'page' && t.webSocketDebuggerUrl);
    if (!target) {
      // 兜底：尝试新建 page target（部分启动方式可能没有默认 about:blank）
      try {
        const created = await fetchJson(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', timeout: 3000 });
        if (created?.webSocketDebuggerUrl) target = created;
      } catch {
        /* ignore */
      }
    }
    if (!target) throw new Error('未找到可用的 page target（/json/list 为空或缺少 webSocketDebuggerUrl）');

    // 3) browser 级 WebSocket 地址（用于优雅 Browser.close）
    let browserWsUrl = version?.webSocketDebuggerUrl || null;
    if (!browserWsUrl) {
      try {
        const lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
        const p = lines[1];
        if (p) browserWsUrl = /^wss?:\/\//.test(p) ? p : `ws://127.0.0.1:${port}${p.startsWith('/') ? '' : '/'}${p}`;
      } catch {
        /* ignore */
      }
    }

    page = new Page({
      wsUrl: target.webSocketDebuggerUrl,
      browserWsUrl,
      endpoint: `http://127.0.0.1:${port}`,
      child,
      profileDir,
      logPath,
      keepProfile,
      executableArgs,
      extraArgs,
      timeout,
      viewport,
      dialogAction: options.dialogAction ?? 'dismiss',
      dialogPrompt: options.dialogPrompt,
      browser: {
        name: options.browserName || selection.name,
        executablePath: selection.executablePath,
        realChrome: selection.realChrome,
        pid: child.pid,
        port,
        owned: true,
        profileDir,
        product: version?.Browser || null,
        protocolVersion: version?.['Protocol-Version'] || null,
        userAgent: version?.['User-Agent'] || null,
        targetId: target.id || null,
      },
    });
    await page.connect({ applyViewport: true });
    return page;
  } catch (err) {
    const logTail = readTail(logPath);
    if (page) {
      try {
        await page.close({ timeout: 2500 });
      } catch {
        /* ignore */
      }
    } else {
      if (child && child.exitCode === null) {
        try {
          killTreeSync(child);
        } catch {
          /* ignore */
        }
      }
      if (!keepProfile) await removeDir(profileDir);
    }
    const sandboxHint =
      /crash server failed to launch|platform_channel|OpenProcess|crashpad_client_win|拒绝访问|Access is denied/i.test(logTail)
        ? '\n提示：检测到受限执行环境拒绝命名管道/进程句柄（DSH 沙箱等）。Chrome/Edge 无法在此类环境中启动；请在非受限终端运行本脚本，或使用 --attach 连接外部已启动的无头浏览器。详见 qa/README.md。'
        : '';
    const e = new Error(
      `启动无头浏览器失败：${err.message}${sandboxHint}${logTail ? `\n--- 浏览器日志 ${logPath}（末尾）---\n${logTail}` : ''}`,
    );
    e.cause = err;
    e.logPath = logPath;
    throw e;
  }
}

/**
 * 连接一个已经启动的浏览器（不负责启动/关闭浏览器进程）。
 * endpoint 可以是 http://127.0.0.1:9222、host:port，或 page 级 ws://.../devtools/page/<id>。
 * 适合在 DSH 沙箱内连接外部（非受限终端）启动的无头浏览器。
 */
export async function attach(options = {}) {
  const endpointRaw = options.endpoint || options.url;
  if (!endpointRaw) throw new Error('attach 需要 endpoint，例如 http://127.0.0.1:9222');
  const timeout = options.timeout ?? DEFAULT_TIMEOUT;
  let wsUrl = null;
  let browserWsUrl = options.browserWsUrl || null;
  let endpoint = null;
  let targetId = null;
  let product = null;
  let protocolVersion = null;
  let userAgent = null;

  if (/^wss?:\/\//i.test(endpointRaw)) {
    if (!/\/devtools\/page\//.test(endpointRaw)) {
      throw new Error('attach 的 ws:// 地址需要是 page target（.../devtools/page/...）；或改传 http://host:port');
    }
    wsUrl = endpointRaw;
  } else {
    let base = endpointRaw.replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
    endpoint = base;
    let lastErr = null;
    const start = Date.now();
    while (Date.now() - start < 10_000) {
      try {
        const version = await fetchJson(`${base}/json/version`, { timeout: 2500 });
        product = version.Browser || null;
        protocolVersion = version['Protocol-Version'] || null;
        userAgent = version['User-Agent'] || null;
        if (!browserWsUrl) browserWsUrl = version.webSocketDebuggerUrl || null;
        const targets = await fetchJson(`${base}/json/list`, { timeout: 2500 });
        let target = (targets || []).find((t) => t && t.type === 'page' && t.webSocketDebuggerUrl);
        if (!target) {
          try {
            const created = await fetchJson(`${base}/json/new?about:blank`, { method: 'PUT', timeout: 2500 });
            if (created?.webSocketDebuggerUrl) target = created;
          } catch {
            /* ignore */
          }
        }
        if (target) {
          wsUrl = target.webSocketDebuggerUrl;
          targetId = target.id || null;
          break;
        }
        lastErr = new Error('没有可用的 page target');
      } catch (err) {
        lastErr = err;
      }
      await sleep(200);
    }
    if (!wsUrl) throw new Error(`attach 失败：无法连接 ${base}（${lastErr?.message || '无 page target'}）`);
  }

  const page = new Page({
    wsUrl,
    browserWsUrl,
    endpoint,
    timeout,
    viewport: null,
    dialogAction: options.dialogAction ?? 'dismiss',
    dialogPrompt: options.dialogPrompt,
    browser: {
      name: 'attached',
      executablePath: null,
      realChrome: true,
      pid: null,
      port: endpoint ? Number(new URL(endpoint).port || 80) : null,
      owned: false,
      endpoint,
      product,
      protocolVersion,
      userAgent,
      targetId,
    },
  });
  try {
    await page.connect({ applyViewport: false });
    if (options.viewport) await page.setViewport(options.viewport);
    try {
      page.url = await page.evaluate('location.href');
    } catch {
      /* ignore */
    }
    if (options.viewport) {
      page.viewport = normalizeViewport(options.viewport);
    } else {
      try {
        const dims = await page.evaluate('({ width: window.innerWidth, height: window.innerHeight })');
        if (dims && dims.width > 0 && dims.height > 0) {
          page.viewport = { width: Math.round(dims.width), height: Math.round(dims.height), deviceScaleFactor: 1, mobile: false };
        }
      } catch {
        /* ignore */
      }
    }
    return page;
  } catch (err) {
    try {
      await page.close({ timeout: 1000 });
    } catch {
      /* ignore */
    }
    throw new Error(`attach 后初始化失败：${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `qa/cdp.mjs v${VERSION} — 零依赖 Chrome/Edge CDP 自动化 harness

启动方式（任选其一）：
  node qa/cdp.mjs --url <url|本地html路径> [选项]        # 启动无头 Chrome/Edge
  node qa/cdp.mjs --attach <http://127.0.0.1:9222> [--url <url>] [选项]  # 连接已启动的无头浏览器（不负责关闭）

常用选项：
  --url <url>                 要打开的 URL 或本地 HTML 文件路径（localhost:8765 会自动补 http://）
  --screenshot <path>         截图保存路径（PNG；自动创建目录）
  --full-page                 整页截图（配合 --screenshot）
  --viewport <WxH>            视口，默认 1440x900
  --wait <ms>                 导航后额外等待
  --wait-selector <css>       等待元素 attached（可重复；—在 --wait 之后执行）
  --wait-selector-visible <css> 等待元素可见（可重复）
  --wait-function <js>        等待自定义条件为真（表达式或 () => ...，可重复）
  --wait-request <substr>     等待匹配的请求（匹配已有请求；可重复）
  --wait-response <substr>    等待匹配的响应（匹配已有响应；可重复）
  --wait-network-idle         等待网络空闲（默认 500ms；可用 --network-idle-time 调整）
  --wait-until <load|domcontentloaded|networkidle>  导航等待策略，默认 load
  --eval-before <js>          在动作之前执行 JS（可重复；函数字面量会自动调用）
  --eval <js>                 在动作之后、截图之前执行 JS（可重复；结果进入 summary.evals）
  --wait-after <ms>           在动作之后、--eval/截图之前额外等待（适合等异步加载/动画）
  --wait-after-function <js>  在动作之后等待自定义条件为真（可重复；适合等上传解析完成）
  --move <x,y>                鼠标移动（可重复，按出现顺序执行）
  --click <x,y>               鼠标左键点击（可重复，按顺序）
  --wheel <dx,dy>             滚轮（位置为上一次鼠标位置；无则视口中心；可重复）
  --press <key>               按键（如 Enter/Tab/Escape/ArrowDown/A；可重复）
  --type <text>               键入文本（ASCII 走真实按键；非 ASCII 用 insertText；可重复）
  --file-input <sel=path>     给文件输入框设置真实文件（可重复，如 --file-input "#file=qa/fixtures/classic-markers.png"）
  --accept-dialogs            自动接受 alert/confirm/prompt（默认自动 dismiss）
  --browser <chrome|edge|path> 浏览器选择；默认自动探测 Chrome→Edge
  --timeout <ms>              单次 CDP 操作超时，默认 30000
  --extra-arg <arg>           追加浏览器启动参数（可重复；用于 WebGL/调试 flag 试验）
  --no-webgl-flags            不附加默认 SwiftShader 参数
  --keep-profile              保留临时 user-data-dir（调试）
  --profile-dir <dir>         指定 user-data-dir
  --log <path>                浏览器 stdout/stderr 日志文件（默认 <profile>/browser.log）
  --attach <endpoint>         连接已启动浏览器（http://host:port 或 page ws://）
  --json                      标准输出仅输出 JSON summary
  --json-out <path>           把 JSON summary 写入文件
  --fail-on-error             出现 pageerror / console.error / Log error 时退出码 3
  --help, -h                  显示帮助
  --version                   显示版本

退出码：0 成功；1 运行失败（启动/导航/等待/evaluate 异常等）；2 参数错误；3 --fail-on-error 命中。

示例：
  node qa/cdp.mjs --url "http://127.0.0.1:8765/" --screenshot qa/out/app-home.png --wait 800 --json
  node qa/cdp.mjs --url qa/testpages/webgl.html --wait 800 --eval "window.__webglResult" --json
  node qa/cdp.mjs --url qa/testpages/interaction.html --wait-selector "#delayed" --click 120,120 --eval "window.__events.length" --json
  node qa/cdp.mjs --attach http://127.0.0.1:9222 --url "http://127.0.0.1:8765/" --screenshot qa/out/app.png --json

模块用法：
  import { launch, attach } from './qa/cdp.mjs';
  const page = await launch({ viewport: '1440x900' });
  try { await page.navigate('http://127.0.0.1:8765/'); await page.screenshot({ path: 'qa/out/app.png' }); }
  finally { console.log(await page.close()); }
`;

/** 极简、无依赖的 CLI 参数解析。 */
export function parseCli(argv) {
  const opts = {
    url: null,
    screenshot: null,
    fullPage: false,
    viewport: '1440x900',
    wait: 0,
    waitSelectors: [],
    waitSelectorsVisible: [],
    waitFunctions: [],
    waitRequests: [],
    waitResponses: [],
    waitNetworkIdle: false,
    networkIdleTime: 500,
    waitUntil: 'load',
    evalBefore: [],
    evals: [],
    waitAfter: 0,
    waitAfterFunctions: [],
    actions: [],
    acceptDialogs: false,
    browser: null,
    timeout: DEFAULT_TIMEOUT,
    extraArgs: [],
    webgl: true,
    keepProfile: false,
    profileDir: null,
    logPath: null,
    attach: null,
    json: false,
    jsonOut: null,
    failOnError: false,
    help: false,
    version: false,
    positional: [],
  };
  const need = (flag, i) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数值`);
    return argv[i + 1];
  };
  const parsePair = (flag, val) => {
    const parts = String(val).split(',').map((s) => s.trim());
    if (parts.length !== 2 || parts.some((s) => s === '' || !Number.isFinite(Number(s)))) {
      throw new Error(`${flag} 格式应为 x,y（收到：${val}）`);
    }
    return { x: Number(parts[0]), y: Number(parts[1]) };
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    if (arg === '--') {
      opts.positional.push(...argv.slice(i + 1));
      break;
    }
    let inlineValue = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      const idx = arg.indexOf('=');
      inlineValue = arg.slice(idx + 1);
      arg = arg.slice(0, idx);
    }
    const take = () => {
      if (inlineValue !== null) return inlineValue;
      const v = need(arg, i);
      i += 1;
      return v;
    };
    const takeInt = (flag, { min = 0 } = {}) => {
      const raw = take();
      const n = Number(raw);
      if (!Number.isFinite(n) || n < min) throw new Error(`${flag} 需要 >= ${min} 的数字（收到：${raw}）`);
      return Math.round(n);
    };
    switch (arg) {
      case '--help':
      case '-h':
        opts.help = true;
        break;
      case '--version':
        opts.version = true;
        break;
      case '--url':
        opts.url = take();
        break;
      case '--screenshot':
        opts.screenshot = take();
        break;
      case '--full-page':
        opts.fullPage = true;
        break;
      case '--viewport':
        opts.viewport = take();
        break;
      case '--wait':
        opts.wait = takeInt('--wait');
        break;
      case '--wait-selector':
        opts.waitSelectors.push(take());
        break;
      case '--wait-selector-visible':
        opts.waitSelectorsVisible.push(take());
        break;
      case '--wait-function':
        opts.waitFunctions.push(take());
        break;
      case '--wait-request':
        opts.waitRequests.push(take());
        break;
      case '--wait-response':
        opts.waitResponses.push(take());
        break;
      case '--wait-network-idle':
        opts.waitNetworkIdle = inlineValue !== null ? !/^(0|false|no)$/i.test(inlineValue) : true;
        break;
      case '--network-idle-time':
        opts.networkIdleTime = takeInt('--network-idle-time');
        break;
      case '--wait-until': {
        const v = take();
        if (!['load', 'domcontentloaded', 'networkidle', 'none', 'commit'].includes(v)) {
          throw new Error(`--wait-until 不支持：${v}（可用：load|domcontentloaded|networkidle|none）`);
        }
        opts.waitUntil = v;
        break;
      }
      case '--eval-before':
        opts.evalBefore.push(take());
        break;
      case '--eval':
        opts.evals.push(take());
        break;
      case '--wait-after':
        opts.waitAfter = takeInt('--wait-after');
        break;
      case '--wait-after-function':
        opts.waitAfterFunctions.push(take());
        break;
      case '--move': {
        const { x, y } = parsePair('--move', take());
        opts.actions.push({ type: 'move', x, y });
        break;
      }
      case '--click': {
        const { x, y } = parsePair('--click', take());
        opts.actions.push({ type: 'click', x, y });
        break;
      }
      case '--wheel': {
        const raw = take();
        const parts = String(raw).split(',').map((s) => s.trim());
        if (parts.length !== 2 || parts.some((s) => s === '' || !Number.isFinite(Number(s)))) {
          throw new Error(`--wheel 格式应为 dx,dy（收到：${raw}）`);
        }
        opts.actions.push({ type: 'wheel', deltaX: Number(parts[0]), deltaY: Number(parts[1]) });
        break;
      }
      case '--press':
        opts.actions.push({ type: 'press', key: take() });
        break;
      case '--type':
        opts.actions.push({ type: 'type', text: take() });
        break;
      case '--file-input': {
        const raw = take();
        const eq = raw.indexOf('=');
        if (eq <= 0 || eq === raw.length - 1) throw new Error(`--file-input 格式应为 "selector=path"（收到：${raw}）`);
        const selector = raw.slice(0, eq).trim();
        const file = raw.slice(eq + 1).trim();
        if (!selector || !file) throw new Error(`--file-input 格式应为 "selector=path"（收到：${raw}）`);
        opts.actions.push({ type: 'file-input', selector, path: file });
        break;
      }
      case '--accept-dialogs':
        opts.acceptDialogs = true;
        break;
      case '--browser':
        opts.browser = take();
        break;
      case '--timeout':
        opts.timeout = takeInt('--timeout', { min: 1 });
        break;
      case '--extra-arg':
        opts.extraArgs.push(take());
        break;
      case '--no-webgl-flags':
        opts.webgl = false;
        break;
      case '--keep-profile':
        opts.keepProfile = true;
        break;
      case '--profile-dir':
        opts.profileDir = take();
        break;
      case '--log':
        opts.logPath = take();
        break;
      case '--attach':
        opts.attach = take();
        break;
      case '--json':
        opts.json = true;
        break;
      case '--json-out':
        opts.jsonOut = take();
        break;
      case '--fail-on-error':
        opts.failOnError = true;
        break;
      default:
        if (arg.startsWith('-')) throw new Error(`未知选项：${arg}（使用 --help 查看用法）`);
        opts.positional.push(arg);
    }
  }
  if (!opts.url && opts.positional.length > 0) opts.url = opts.positional[0];
  if (opts.positional.length > 1) throw new Error(`多余的参数：${opts.positional.slice(1).join(' ')}`);
  return opts;
}

function jsonSafeValue(value) {
  if (value === undefined) return { value: null, isUndefined: true };
  if (typeof value === 'bigint') return { value: String(value) };
  if (typeof value === 'function' || typeof value === 'symbol') return { value: String(value) };
  if (value === null || typeof value !== 'object') return { value };
  try {
    return { value: JSON.parse(JSON.stringify(value)) };
  } catch {
    return { value: String(value) };
  }
}

function formatEvalValue(value, isUndefined = false) {
  if (isUndefined || value === undefined) return 'undefined';
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function printHumanSummary(summary, out) {
  const lines = [];
  lines.push(`▶ ${summary.finalUrl || summary.url}`);
  if (summary.title) lines.push(`  title: ${summary.title}`);
  if (summary.browser) {
    const b = summary.browser;
    const idParts = [];
    if (b.product) idParts.push(b.product);
    else if (b.name) idParts.push(b.name);
    if (b.pid) idParts.push(`pid=${b.pid}`);
    if (b.port) idParts.push(`port=${b.port}`);
    idParts.push(b.owned ? 'owned' : 'attached');
    lines.push(`  browser: ${idParts.join(' · ')}`);
  }
  if (summary.screenshot) {
    const s = summary.screenshot;
    const kb = s.bytes !== null && s.bytes !== undefined ? `, ${(s.bytes / 1024).toFixed(1)} KB` : '';
    lines.push(`  screenshot: ${s.path} (${s.width}x${s.height}${kb})`);
  }
  if (summary.evalBefore?.length) {
    for (const [i, e] of summary.evalBefore.entries()) {
      lines.push(`  eval-before[${i}]: ${e.expression}`);
      lines.push(`    => ${formatEvalValue(e.value, e.isUndefined).replace(/\n/g, '\n    ')}`);
    }
  }
  if (summary.waits?.length) {
    lines.push(`  waits (${summary.waits.length}): ${summary.waits.map((w) => `${w.type}:${w.selector ?? w.expression ?? w.url ?? ''}`).join(' | ')}`);
  }
  if (summary.actions?.length) {
    lines.push(`  actions (${summary.actions.length}): ${summary.actions.map((a) => a.type).join(' → ')}`);
  }
  if (summary.evals?.length) {
    for (const [i, e] of summary.evals.entries()) {
      lines.push(`  eval[${i}]: ${e.expression}`);
      lines.push(`    => ${formatEvalValue(e.value, e.isUndefined).replace(/\n/g, '\n    ')}`);
    }
  }
  if (summary.console?.length) {
    lines.push(`  console (${summary.console.length}):`);
    for (const c of summary.console) {
      const loc = c.url ? ` (${c.url}${c.line ? `:${c.line}` : ''})` : '';
      lines.push(`    [${c.type}] ${c.text}${loc}`);
    }
  } else {
    lines.push('  console: (none)');
  }
  if (summary.pageErrors?.length) {
    lines.push(`  pageErrors (${summary.pageErrors.length}):`);
    for (const e of summary.pageErrors) {
      const loc = e.url ? ` (${e.url}${e.line ? `:${e.line}` : ''})` : '';
      lines.push(`    ${String(e.message).replace(/\n/g, '\n    ')}${loc}`);
    }
  } else {
    lines.push('  pageErrors: (none)');
  }
  if (summary.logs?.length) {
    const interesting = summary.logs.filter((l) => l.level === 'error' || l.level === 'warning');
    if (interesting.length) {
      lines.push(`  logs (${interesting.length}/${summary.logs.length} warning+error):`);
      for (const l of interesting) {
        lines.push(`    [${l.level}/${l.source}] ${l.text}${l.url ? ` (${l.url})` : ''}`);
      }
    }
  }
  if (summary.dialogs?.length) {
    lines.push(`  dialogs (${summary.dialogs.length}): ${summary.dialogs.map((d) => `${d.type}:${JSON.stringify(d.message)}${d.autoHandled ? ` → ${d.autoHandled}` : ''}`).join(' | ')}`);
  }
  if (summary.network) {
    lines.push(`  network: ${summary.network.requestCount} requests / ${summary.network.responseCount} responses / ${summary.network.failedRequests?.length || 0} failed`);
  }
  if (summary.cleanup) {
    const c = summary.cleanup;
    const parts = [];
    if (c.owned) {
      parts.push(`browserClose=${c.browserCloseRequested}`);
      parts.push(`killed=${c.killed}`);
      parts.push(`exitCode=${c.exitCode}`);
      if (c.profileKept) parts.push('profile=kept');
      else parts.push(`profileRemoved=${c.profileRemoved}`);
    } else {
      parts.push('attached (did not close browser)');
    }
    lines.push(`  cleanup: ${parts.join(', ')}`);
    if (c.profileDir && c.profileKept) lines.push(`  profileDir: ${c.profileDir}`);
  }
  if (summary.failedByErrors) lines.push('  ⚠ 检测到页面错误（--fail-on-error 生效）');
  if (summary.error) lines.push(`  ✖ ${String(summary.error.message || summary.error).replace(/\n/g, '\n  ')}`);
  out(lines.join('\n'));
}

/**
 * 以编程方式运行 CLI（测试/集成也可调用）；不调用 process.exit。
 * @param {string[]} argv
 * @param {{stdout?: (s:string)=>void, stderr?: (s:string)=>void, onPage?: (page: Page)=>void}} [io]
 * @returns {Promise<{exitCode: number, summary: object|null}>}
 */
export async function runCli(argv, io = {}) {
  const out = io.stdout || ((s) => process.stdout.write(`${s}\n`));
  const err = io.stderr || ((s) => process.stderr.write(`${s}\n`));
  const startedAt = Date.now();
  let opts;
  try {
    opts = parseCli(argv);
  } catch (e) {
    const wantJson = argv.includes('--json');
    if (wantJson) out(JSON.stringify({ ok: false, error: { message: e.message }, exitCode: 2 }, null, 2));
    else {
      err(`✖ 参数错误：${e.message}`);
      err('使用 --help 查看用法');
    }
    return { exitCode: 2, summary: { ok: false, error: { message: e.message }, exitCode: 2 } };
  }
  if (opts.help) {
    out(USAGE);
    return { exitCode: 0, summary: null };
  }
  if (opts.version) {
    out(VERSION);
    return { exitCode: 0, summary: null };
  }
  if (!opts.attach && !opts.url) {
    const msg = '需要 --url <url>（或 --attach <endpoint>）';
    if (opts.json) out(JSON.stringify({ ok: false, error: { message: msg }, exitCode: 2 }, null, 2));
    else {
      err(`✖ ${msg}`);
      err('使用 --help 查看用法');
    }
    return { exitCode: 2, summary: { ok: false, error: { message: msg }, exitCode: 2 } };
  }

  let page = null;
  let cleanup = null;
  let cleanupError = null;
  let runError = null;
  let requestedUrl = opts.url || null;
  let screenshotInfo = null;
  let waitResults = [];
  let actionResults = [];
  let evalBeforeResults = [];
  let evalResults = [];
  let title = '';
  let finalUrl = opts.url || '';
  let browserInfo = null;
  let viewportInfo = null;

  try {
    if (opts.attach) {
      page = await attach({
        endpoint: opts.attach,
        timeout: opts.timeout,
        dialogAction: opts.acceptDialogs ? 'accept' : 'dismiss',
      });
    } else {
      page = await launch({
        browser: opts.browser,
        viewport: opts.viewport,
        timeout: opts.timeout,
        webgl: opts.webgl,
        extraArgs: opts.extraArgs,
        profileDir: opts.profileDir,
        keepProfile: opts.keepProfile,
        logPath: opts.logPath,
        dialogAction: opts.acceptDialogs ? 'accept' : 'dismiss',
      });
    }
    io.onPage?.(page);
    browserInfo = page.browser;
    viewportInfo = page.viewport;

    if (opts.url) {
      requestedUrl = opts.url;
      await page.navigate(opts.url, { waitUntil: opts.waitUntil, timeout: opts.timeout });
    } else {
      requestedUrl = page.url;
    }
    if (opts.wait > 0) await page.wait(opts.wait);

    for (const selector of opts.waitSelectors) {
      await page.waitForSelector(selector, { timeout: opts.timeout, state: 'attached' });
      waitResults.push({ type: 'selector', selector, state: 'attached' });
    }
    for (const selector of opts.waitSelectorsVisible) {
      await page.waitForSelector(selector, { timeout: opts.timeout, state: 'visible' });
      waitResults.push({ type: 'selector', selector, state: 'visible' });
    }
    for (const fn of opts.waitFunctions) {
      const value = await page.waitForFunction(fn, { timeout: opts.timeout });
      waitResults.push({ type: 'function', expression: fn, value: jsonSafeValue(value).value });
    }
    for (const needle of opts.waitRequests) {
      const req = await page.waitForRequest(needle, { timeout: opts.timeout, includeExisting: true });
      waitResults.push({ type: 'request', match: needle, url: req.url, method: req.method });
    }
    for (const needle of opts.waitResponses) {
      const res = await page.waitForResponse(needle, { timeout: opts.timeout, includeExisting: true });
      waitResults.push({ type: 'response', match: needle, url: res.url, status: res.status });
    }
    if (opts.waitNetworkIdle) {
      const r = await page.waitForNetworkIdle({ timeout: opts.timeout, idleTime: opts.networkIdleTime });
      waitResults.push({ type: 'networkidle', idleTime: r.idleTime });
    }

    for (const expression of opts.evalBefore) {
      const value = await page.evaluate(expression);
      evalBeforeResults.push({ expression, ...jsonSafeValue(value) });
    }

    // 按出现顺序执行动作
    for (const action of opts.actions) {
      if (action.type === 'move') {
        const r = await page.mouseMove(action.x, action.y);
        actionResults.push({ type: 'move', x: r.x, y: r.y });
      } else if (action.type === 'click') {
        const r = await page.click(action.x, action.y);
        actionResults.push({ type: 'click', x: r.x, y: r.y, button: r.button });
      } else if (action.type === 'wheel') {
        const center = page.viewport || DEFAULT_VIEWPORT;
        const pos = page.mousePosition();
        const x = page._mousePosKnown ? pos.x : Math.round(center.width / 2);
        const y = page._mousePosKnown ? pos.y : Math.round(center.height / 2);
        const r = await page.wheel(x, y, { deltaX: action.deltaX, deltaY: action.deltaY });
        actionResults.push({ type: 'wheel', x: r.x, y: r.y, deltaX: r.deltaX, deltaY: r.deltaY });
      } else if (action.type === 'press') {
        const r = await page.press(action.key);
        actionResults.push({ type: 'press', key: r.key, code: r.code });
      } else if (action.type === 'type') {
        const r = await page.type(action.text);
        actionResults.push({ type: 'type', text: r.text, length: r.length });
      } else if (action.type === 'file-input') {
        const r = await page.setFileInput(action.selector, action.path);
        actionResults.push({ type: 'file-input', selector: r.selector, files: r.files, names: r.names, count: r.count });
      } else {
        throw new Error(`未知动作：${action.type}`);
      }
    }

    // 动作之后、eval/截图之前：等待异步加载/动画/上传解析
    if (opts.waitAfter > 0) {
      await page.wait(opts.waitAfter);
      waitResults.push({ type: 'after-wait', ms: opts.waitAfter });
    }
    for (const fn of opts.waitAfterFunctions) {
      const value = await page.waitForFunction(fn, { timeout: opts.timeout });
      waitResults.push({ type: 'after-function', expression: fn, value: jsonSafeValue(value).value });
    }

    for (const expression of opts.evals) {
      const value = await page.evaluate(expression);
      evalResults.push({ expression, ...jsonSafeValue(value) });
    }

    if (opts.screenshot) {
      const shot = await page.screenshot({ path: opts.screenshot, fullPage: opts.fullPage });
      screenshotInfo = { path: shot.path, bytes: shot.bytes, width: shot.width, height: shot.height, format: shot.format };
    }
  } catch (e) {
    runError = e;
  } finally {
    if (page) {
      // 关闭前采集 title/最终 URL（关闭后不能再 Runtime.evaluate；此前这里导致 CLI summary.title 恒为空）
      try {
        title = title || (await page.title());
      } catch {
        /* ignore */
      }
      finalUrl = page.url || finalUrl;
      browserInfo = browserInfo || page.browser;
      viewportInfo = viewportInfo || page.viewport;
      try {
        cleanup = await page.close({ timeout: Math.min(opts.timeout, 8000) });
      } catch (e) {
        cleanupError = e.message;
      }
    }
  }

  const errorChecks = page
    ? {
        pageErrorCount: page.pageErrors.length,
        consoleErrorCount: page.console.filter((c) => c.type === 'error' || c.type === 'assert').length,
        logErrorCount: page.logs.filter((l) => l.level === 'error').length,
        failedRequestCount: page.failedRequests.length,
        hasErrors: page.errorChecks().hasErrors,
      }
    : { pageErrorCount: 0, consoleErrorCount: 0, logErrorCount: 0, failedRequestCount: 0, hasErrors: false };
  const failedByErrors = !runError && opts.failOnError && errorChecks.hasErrors;
  const exitCode = runError ? 1 : failedByErrors ? 3 : 0;

  const summary = {
    ok: !runError,
    harness: { name: 'qa/cdp.mjs', version: VERSION },
    url: requestedUrl,
    finalUrl: page ? finalUrl || null : null,
    title,
    browser: browserInfo
      ? {
          name: browserInfo.name,
          product: browserInfo.product ?? null,
          protocolVersion: browserInfo.protocolVersion ?? null,
          pid: browserInfo.pid ?? null,
          port: browserInfo.port ?? null,
          owned: !!browserInfo.owned,
          executablePath: browserInfo.executablePath ?? null,
          targetId: browserInfo.targetId ?? null,
          userAgent: browserInfo.userAgent ?? null,
        }
      : null,
    viewport: viewportInfo || null,
    screenshot: screenshotInfo,
    waits: waitResults,
    actions: actionResults,
    evalBefore: evalBeforeResults,
    evals: evalResults,
    console: page?.console || [],
    pageErrors: page?.pageErrors || [],
    dialogs: page?.dialogs || [],
    logs: page?.logs || [],
    network: page
      ? {
          requestCount: page.requests.length,
          responseCount: page.responses.length,
          failedRequests: page.failedRequests,
          requests: page.requests.map((r) => ({ method: r.method, url: r.url, resourceType: r.resourceType })),
          responses: page.responses.map((r) => ({ url: r.url, status: r.status, mimeType: r.mimeType })),
        }
      : null,
    errorChecks,
    failedByErrors,
    cleanup: cleanup || (cleanupError ? { error: cleanupError } : null),
    ...(cleanupError ? { cleanupError } : {}),
    ...(runError ? { error: { message: runError.message, name: runError.name || 'Error', logPath: runError.logPath || null } } : {}),
    durationMs: Date.now() - startedAt,
    exitCode,
  };

  if (opts.jsonOut) {
    try {
      const p = path.resolve(opts.jsonOut);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    } catch (e) {
      err(`⚠ 写入 --json-out 失败：${e.message}`);
    }
  }

  if (opts.json) {
    out(JSON.stringify(summary, null, 2));
  } else {
    if (runError) {
      err(`✖ ${runError.message}`);
    }
    if (page && (page.console.length || page.pageErrors.length || page.logs.some((l) => l.level === 'error' || l.level === 'warning'))) {
      // 即使失败也输出已采集的 console/pageErrors，便于定位
      const mini = {
        finalUrl,
        title,
        browser: summary.browser,
        screenshot: screenshotInfo,
        waits: waitResults,
        actions: actionResults,
        evalBefore: evalBeforeResults,
        evals: evalResults,
        console: summary.console,
        pageErrors: summary.pageErrors,
        logs: summary.logs,
        dialogs: summary.dialogs,
        network: summary.network,
        cleanup: summary.cleanup,
        error: summary.error,
        failedByErrors,
      };
      printHumanSummary(mini, out);
    } else if (!runError) {
      printHumanSummary(summary, out);
    }
    if (runError) {
      if (opts.screenshot && summary.screenshot === null) {
        // 截图未完成
      }
      if (cleanup?.profileDir && cleanup?.profileKept) err(`  profileDir: ${cleanup.profileDir}`);
    }
  }
  return { exitCode, summary };
}

async function main() {
  let pageRef = null;
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    try {
      await pageRef?.close({ timeout: 2500 });
    } catch {
      /* ignore */
    }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', () => stop('SIGINT'));
  process.once('SIGTERM', () => stop('SIGTERM'));
  try {
    const { exitCode } = await runCli(process.argv.slice(2), {
      onPage: (p) => {
        pageRef = p;
      },
    });
    process.exitCode = exitCode;
  } catch (e) {
    console.error(`✖ 未捕获错误：${e?.stack || e}`);
    process.exitCode = 1;
  }
}

const isMain = (() => {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  } catch {
    return false;
  }
})();

if (isMain) {
  main();
}

export default { launch, attach, Page, normalizeUrl, resolveKey, parseCli, runCli, VERSION };
