#!/usr/bin/env node
/**
 * qa/smoke.mjs — 应用冒烟测试：打开 URL → 初始截图 → 收集 console/pageerror → 基本鼠标事件 → 报告
 *
 * 用法：
 *   node qa/smoke.mjs                                  # 默认 http://127.0.0.1:8765/
 *   node qa/smoke.mjs --url http://127.0.0.1:8765/ --name app
 *   node qa/smoke.mjs --url qa/testpages/interaction.html --wait-function "window.__ready === true"
 *   node qa/smoke.mjs --attach http://127.0.0.1:9222 --url http://127.0.0.1:8765/ --name app
 *
 * 行为：
 *   1. 启动无头 Chrome/Edge（或 --attach 外部无头浏览器）；
 *   2. 打开 URL，等待 load + --wait（默认 700ms）+ 可选 wait-selector / wait-function / network-idle；
 *   3. 截取初始截图（qa/out/<name>-initial.png）；
 *   4. 采集页面信息（标题、canvas 数、按钮数、正文长度等）；
 *   5. 注入捕获阶段事件探测器，按「非 canvas 非交互空白网格 → canvas 中心 → 中心回退」选点，执行
 *      mousemove(多步) → mousedown → mouseup（click）→ wheel(+120) → wheel(-120)，读取页面实际收到的
 *      鼠标/滚轮事件数；回退点命中交互元素时只测 move + wheel（不冒险点击按钮/链接）；可用 --mouse-at x,y 指定；
 *   6. 收集 console / pageerror / Log / 网络失败 / 对话框；
 *   7. 关闭并清理；写报告 qa/out/<name>-report.json，打印摘要。
 *
 * 退出码：0 成功；1 运行失败（启动/导航/等待/截图等）；2 参数错误；
 *         3 命中 --fail-on-error（pageerror / console.error / Log error）；
 *         5 鼠标事件探测失败（可加 --no-strict-mouse 降级为警告；--no-mouse 跳过鼠标测试）。
 *
 * 限制：--fail-on-error 会因 console.error / 资源 404 等报错；应用若有预期内的 console.error 请勿加该 flag。
 * 鼠标安全点选择是启发式的（非 canvas 空白网格 > canvas 中心 > 中心回退），不能保证对所有页面 100% 无副作用。
 */
import {
  launch,
  attach,
  normalizeUrl,
  VERSION,
  QA_DIR,
  DEFAULT_VIEWPORT,
  DEFAULT_TIMEOUT,
} from './cdp.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_URL = process.env.QA_URL || 'http://127.0.0.1:8765/';

const USAGE = `qa/smoke.mjs v${VERSION} — 应用冒烟测试（无依赖 CDP harness）

用法：
  node qa/smoke.mjs [--url <url|本地路径>] [选项]

选项：
  --url <url>              要测试的页面；默认 http://127.0.0.1:8765/（也可用环境变量 QA_URL 或第一个位置参数）
  --name <name>            产物名前缀；默认 smoke → qa/out/smoke-initial.png / smoke-report.json
  --out-dir <dir>          产物目录；默认 qa/out
  --viewport <WxH>         视口；默认 1440x900
  --wait <ms>              导航完成后额外等待；默认 700
  --wait-selector <css>    等待元素 attached（可重复）
  --wait-function <js>     等待自定义条件（可重复；表达式或 () => ...）
  --wait-network-idle      等待网络空闲（idleTime 300ms）
  --full-page              初始截图使用整页截图
  --browser <chrome|edge|path>  浏览器；默认自动探测
  --timeout <ms>           单次 CDP 操作超时；默认 30000
  --attach <endpoint>      连接已启动的无头浏览器（不负责启动/关闭）
  --extra-arg <flag>       追加浏览器参数（可重复）
  --no-webgl-flags         不附加 SwiftShader 参数
  --mouse-at <x,y>         鼠标测试固定坐标；默认自动选 canvas/安全空白点
  --no-mouse               跳过鼠标/滚轮测试
  --no-strict-mouse        鼠标事件不达标只警告，不使退出码变为 5
  --fail-on-error          出现 pageerror / console.error / Log error 时退出码 3
  --json                   标准输出仅输出 JSON 报告
  --help, -h               显示帮助

示例：
  node qa/smoke.mjs --url http://127.0.0.1:8765/ --name app --fail-on-error
  node qa/smoke.mjs --url qa/testpages/interaction.html --wait-function "window.__ready === true" --name testpage
  node qa/smoke.mjs --url qa/testpages/webgl.html --wait-function "window.__webglReady === true" --name webgl
`;

function parseSmokeArgs(argv) {
  const o = {
    url: null,
    name: 'smoke',
    outDir: path.join(QA_DIR, 'out'),
    viewport: '1440x900',
    wait: 700,
    waitSelectors: [],
    waitFunctions: [],
    waitNetworkIdle: false,
    fullPage: false,
    browser: null,
    timeout: DEFAULT_TIMEOUT,
    attach: null,
    extraArgs: [],
    webgl: true,
    mouseAt: null,
    mouse: true,
    strictMouse: true,
    failOnError: false,
    json: false,
    help: false,
    positional: [],
  };
  const need = (flag, i) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} 缺少参数值`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      const k = arg.indexOf('=');
      inline = arg.slice(k + 1);
      arg = arg.slice(0, k);
    }
    const take = () => {
      if (inline !== null) return inline;
      const v = need(arg, i);
      i += 1;
      return v;
    };
    switch (arg) {
      case '--help':
      case '-h':
        o.help = true;
        break;
      case '--url':
        o.url = take();
        break;
      case '--name':
        o.name = take();
        break;
      case '--out-dir':
        o.outDir = take();
        break;
      case '--viewport':
        o.viewport = take();
        break;
      case '--wait': {
        const n = Number(take());
        if (!Number.isFinite(n) || n < 0) throw new Error('--wait 需要 >= 0 的数字');
        o.wait = Math.round(n);
        break;
      }
      case '--wait-selector':
        o.waitSelectors.push(take());
        break;
      case '--wait-function':
        o.waitFunctions.push(take());
        break;
      case '--wait-network-idle':
        o.waitNetworkIdle = true;
        break;
      case '--full-page':
        o.fullPage = true;
        break;
      case '--browser':
        o.browser = take();
        break;
      case '--timeout': {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error('--timeout 需要正数');
        o.timeout = Math.round(n);
        break;
      }
      case '--attach':
        o.attach = take();
        break;
      case '--extra-arg':
        o.extraArgs.push(take());
        break;
      case '--no-webgl-flags':
        o.webgl = false;
        break;
      case '--mouse-at': {
        const raw = take();
        const parts = raw.split(',').map((s) => s.trim());
        if (parts.length !== 2 || parts.some((s) => s === '' || !Number.isFinite(Number(s)))) throw new Error(`--mouse-at 格式应为 x,y（收到：${raw}）`);
        o.mouseAt = { x: Number(parts[0]), y: Number(parts[1]) };
        break;
      }
      case '--no-mouse':
        o.mouse = false;
        break;
      case '--no-strict-mouse':
        o.strictMouse = false;
        break;
      case '--fail-on-error':
        o.failOnError = true;
        break;
      case '--json':
        o.json = true;
        break;
      default:
        if (arg.startsWith('-')) throw new Error(`未知选项：${arg}（使用 --help 查看用法）`);
        o.positional.push(arg);
    }
  }
  if (!o.url && o.positional.length) o.url = o.positional[0];
  if (o.positional.length > 1) throw new Error(`多余的参数：${o.positional.slice(1).join(' ')}`);
  if (!o.url) o.url = DEFAULT_URL;
  return o;
}

function captureIo() {
  const out = [];
  const err = [];
  return { out, err, io: { stdout: (s) => out.push(String(s)), stderr: (s) => err.push(String(s)) } };
}

function fmtValue(v) {
  if (v === undefined) return 'undefined';
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

async function runSmoke(argv, io = {}) {
  const out = io.stdout || ((s) => process.stdout.write(`${s}\n`));
  const err = io.stderr || ((s) => process.stderr.write(`${s}\n`));
  const startedAt = Date.now();
  let opts;
  try {
    opts = parseSmokeArgs(argv);
  } catch (e) {
    if (argv.includes('--json')) out(JSON.stringify({ ok: false, error: { message: e.message }, exitCode: 2 }, null, 2));
    else {
      err(`✖ 参数错误：${e.message}`);
      err('使用 --help 查看用法');
    }
    return { exitCode: 2, report: { ok: false, error: { message: e.message }, exitCode: 2 } };
  }
  if (opts.help) {
    out(USAGE);
    return { exitCode: 0, report: null };
  }

  const outDir = path.resolve(opts.outDir);
  mkdirSync(outDir, { recursive: true });
  const safeName = String(opts.name).replace(/[^\w.-]+/g, '_') || 'smoke';
  const shotPath = path.join(outDir, `${safeName}-initial.png`);
  const reportPath = path.join(outDir, `${safeName}-report.json`);

  let page = null;
  let cleanup = null;
  let runError = null;
  let browserInfo = null;
  let viewport = null;
  let title = '';
  let finalUrl = '';
  let screenshot = null;
  let pageInfo = null;
  let mouse = { tested: false, ok: true, skipped: true, reason: 'not run' };
  let waitResults = [];

  try {
    page = opts.attach
      ? await attach({ endpoint: opts.attach, timeout: opts.timeout, dialogAction: 'dismiss' })
      : await launch({
          browser: opts.browser,
          viewport: opts.viewport,
          timeout: opts.timeout,
          webgl: opts.webgl,
          extraArgs: opts.extraArgs,
          dialogAction: 'dismiss',
        });
    io.onPage?.(page);
    browserInfo = page.browser;
    viewport = page.viewport;

    if (opts.url) {
      await page.navigate(opts.url, { waitUntil: 'load', timeout: opts.timeout });
    }
    if (opts.wait > 0) await page.wait(opts.wait);
    for (const sel of opts.waitSelectors) {
      await page.waitForSelector(sel, { timeout: opts.timeout, state: 'attached' });
      waitResults.push({ type: 'selector', selector: sel });
    }
    for (const fn of opts.waitFunctions) {
      await page.waitForFunction(fn, { timeout: opts.timeout });
      waitResults.push({ type: 'function', expression: fn });
    }
    if (opts.waitNetworkIdle) {
      const r = await page.waitForNetworkIdle({ timeout: opts.timeout, idleTime: 300 });
      waitResults.push({ type: 'networkidle', idleTime: r.idleTime });
    }

    // 初始截图（在鼠标测试之前，保持“初始”状态）
    const shot = await page.screenshot({ path: shotPath, fullPage: opts.fullPage });
    screenshot = { path: shot.path, bytes: shot.bytes, width: shot.width, height: shot.height, format: shot.format };

    // 页面静态信息
    pageInfo = await page.evaluate(() => {
      const canvases = [...document.querySelectorAll('canvas')];
      const visibleCanvases = canvases.filter((c) => {
        const r = c.getBoundingClientRect();
        return r.width > 20 && r.height > 20;
      });
      return {
        title: document.title,
        readyState: document.readyState,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        bodyScrollHeight: document.body ? document.body.scrollHeight : 0,
        canvasCount: canvases.length,
        visibleCanvasCount: visibleCanvases.length,
        buttonCount: document.querySelectorAll('button, [role="button"]').length,
        linkCount: document.querySelectorAll('a[href]').length,
        inputCount: document.querySelectorAll('input, select, textarea').length,
        bodyTextLength: document.body ? (document.body.innerText || '').length : 0,
      };
    });

    // 鼠标 / 滚轮探测
    if (opts.mouse) {
      const inject = await page.evaluate(() => {
        window.__qaSmoke = { counts: {}, last: {}, startedAt: Date.now() };
        const types = ['mousemove', 'mousedown', 'mouseup', 'click', 'wheel', 'contextmenu'];
        for (const t of types) {
          window.addEventListener(
            t,
            (e) => {
              const s = window.__qaSmoke;
              s.counts[t] = (s.counts[t] || 0) + 1;
              s.last[t] = {
                x: Math.round(e.clientX),
                y: Math.round(e.clientY),
                button: e.button,
                buttons: e.buttons,
                deltaY: e.deltaY,
                target: e.target && (e.target.id || e.target.tagName || ''),
              };
            },
            { capture: true, passive: true },
          );
        }
        return true;
      });
      if (!inject) throw new Error('注入鼠标事件探测器失败');

      // 选点：优先 canvas 中心，其次非交互空白；都找不到则中心回退（跳过点击，仅 move+wheel）
      let point = opts.mouseAt;
      let pointMethod = opts.mouseAt ? 'explicit' : 'auto';
      let pointTarget = null;
      let pointInteractive = false;
      let skipClick = false;
      if (!point) {
        const picked = await page.evaluate(() => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const interactiveSel = 'button, a, input, select, textarea, label, summary, [role="button"], [role="link"], [onclick], [contenteditable="true"]';
          const describe = (x, y) => {
            const el = document.elementFromPoint(x, y);
            if (!el) return null;
            let cursor = 'auto';
            try {
              cursor = getComputedStyle(el).cursor || 'auto';
            } catch {
              /* ignore */
            }
            const interactive = !!(el.closest && el.closest(interactiveSel));
            return {
              x,
              y,
              tag: (el.tagName || '').toLowerCase(),
              id: el.id || '',
              cursor,
              interactive,
              inCanvas: el.tagName === 'CANVAS',
            };
          };
          const canvases = [...document.querySelectorAll('canvas')].filter((c) => {
            const r = c.getBoundingClientRect();
            return r.width > 20 && r.height > 20 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
          });
          // 1) 优先：网格空白点，且不落在 canvas 上（避免在绘制型/编辑型画布上误点改数据）
          const grid = [
            [0.5, 0.5],
            [0.5, 0.35],
            [0.5, 0.65],
            [0.3, 0.5],
            [0.7, 0.5],
            [0.15, 0.5],
            [0.85, 0.5],
            [0.5, 0.15],
            [0.5, 0.85],
            [0.2, 0.2],
            [0.8, 0.2],
            [0.2, 0.8],
            [0.8, 0.8],
            [0.06, 0.5],
            [0.94, 0.5],
            [0.5, 0.06],
            [0.5, 0.94],
          ];
          for (const [fx, fy] of grid) {
            const x = Math.round(vw * fx);
            const y = Math.round(vh * fy);
            const d = describe(x, y);
            if (d && !d.interactive && d.cursor !== 'pointer' && d.tag !== 'canvas') {
              return { ...d, method: 'grid', canvasCount: canvases.length };
            }
          }
          // 2) 其次：可见 canvas 中心（若 canvas 被覆盖则取覆盖点并检查）
          for (const c of canvases) {
            const r = c.getBoundingClientRect();
            const x = Math.round(Math.max(2, Math.min(vw - 2, r.left + r.width / 2)));
            const y = Math.round(Math.max(2, Math.min(vh - 2, r.top + r.height / 2)));
            const d = describe(x, y);
            if (d && !d.interactive) return { ...d, method: 'canvas', canvasCount: canvases.length };
          }
          // 3) 中心回退（若命中交互元素，调用方会跳过点击）
          const x = Math.round(vw / 2);
          const y = Math.round(vh / 2);
          const d = describe(x, y);
          return { ...(d || { x, y, tag: '?', id: '', cursor: 'auto', interactive: false }), method: 'fallback-center', canvasCount: canvases.length };
        });
        point = { x: picked.x, y: picked.y };
        pointMethod = picked.method;
        pointTarget = picked.tag + (picked.id ? `#${picked.id}` : '');
        pointInteractive = !!picked.interactive;
        if (picked.method === 'fallback-center' && picked.interactive) {
          skipClick = true;
          pointMethod = 'fallback-center-skip-click';
        }
      } else {
        pointTarget = await page.evaluate(
          (pt) => {
            const el = document.elementFromPoint(pt.x, pt.y);
            return el ? (el.tagName || '').toLowerCase() + (el.id ? `#${el.id}` : '') : null;
          },
          { args: [point] },
        );
      }

      // 执行：move（多步）→ down/up（click）→ wheel(+120) → wheel(-120)
      const startX = Math.max(1, Math.round(point.x - 28));
      const startY = Math.max(1, Math.round(point.y - 18));
      await page.mouseMove(startX, startY, { steps: 3 });
      await page.mouseMove(point.x, point.y, { steps: 4 });
      let clickAttempted = false;
      if (!skipClick) {
        await page.mouseDown({ x: point.x, y: point.y, button: 'left' });
        await page.wait(40);
        await page.mouseUp({ x: point.x, y: point.y, button: 'left' });
        clickAttempted = true;
      }
      await page.wheel(point.x, point.y, { deltaX: 0, deltaY: 120 });
      await page.wait(60);
      await page.wheel(point.x, point.y, { deltaX: 0, deltaY: -120 });
      await page.wait(180);

      const probe = await page.evaluate('window.__qaSmoke');
      const counts = probe?.counts || {};
      const checks = {
        mousemove: (counts.mousemove || 0) >= 2,
        wheel: (counts.wheel || 0) >= 2,
        mousedown: clickAttempted ? (counts.mousedown || 0) >= 1 : true,
        mouseup: clickAttempted ? (counts.mouseup || 0) >= 1 : true,
        click: clickAttempted ? (counts.click || 0) >= 1 : true,
      };
      const ok = Object.values(checks).every(Boolean);
      mouse = {
        tested: true,
        ok,
        point,
        pointMethod,
        pointTarget,
        pointInteractive,
        clickAttempted,
        clickSkipped: !clickAttempted,
        checks,
        counts,
        last: probe?.last || {},
      };
      await page.evaluate(() => {
        try {
          delete window.__qaSmoke;
        } catch {
          /* ignore */
        }
        return true;
      }).catch(() => {});
      await page.wait(60);
    } else {
      mouse = { tested: false, ok: true, skipped: true, reason: '--no-mouse' };
    }

    title = await page.title().catch(() => '');
    finalUrl = page.url || '';
  } catch (e) {
    runError = e;
  } finally {
    if (page) {
      // 关闭前兜底采集 title/URL（中途失败时也能在报告里看到）
      if (!title) {
        try {
          title = await page.title();
        } catch {
          /* ignore */
        }
      }
      if (!finalUrl) finalUrl = page.url || '';
      try {
        cleanup = await page.close({ timeout: Math.min(opts.timeout, 8000) });
      } catch (e) {
        cleanup = { error: e.message };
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
  const mouseFailed = !runError && opts.mouse && mouse.tested && !mouse.ok;
  let exitCode = 0;
  if (runError) exitCode = 1;
  else if (failedByErrors) exitCode = 3;
  else if (mouseFailed && opts.strictMouse) exitCode = 5;

  const report = {
    ok: !runError,
    harness: { name: 'qa/smoke.mjs', version: VERSION },
    url: opts.url,
    finalUrl: page ? finalUrl : null,
    title,
    browser: browserInfo
      ? {
          name: browserInfo.name,
          product: browserInfo.product ?? null,
          pid: browserInfo.pid ?? null,
          port: browserInfo.port ?? null,
          owned: !!browserInfo.owned,
          executablePath: browserInfo.executablePath ?? null,
        }
      : null,
    viewport: viewport || null,
    waits: waitResults,
    screenshot,
    pageInfo,
    mouse,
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
        }
      : null,
    errorChecks,
    failedByErrors,
    mouseFailed,
    cleanup: cleanup || null,
    ...(runError ? { error: { message: runError.message, name: runError.name || 'Error', logPath: runError.logPath || null } } : {}),
    durationMs: Date.now() - startedAt,
    exitCode,
  };
  report.reportPath = reportPath;
  try {
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  } catch (e) {
    err(`⚠ 写入报告失败：${e.message}`);
  }

  if (opts.json) {
    out(JSON.stringify(report, null, 2));
  } else {
    const lines = [];
    lines.push(`▶ smoke: ${report.finalUrl || opts.url}`);
    if (title) lines.push(`  title: ${title}`);
    if (report.browser) {
      const b = report.browser;
      lines.push(`  browser: ${[b.product || b.name, b.pid ? `pid=${b.pid}` : null, b.port ? `port=${b.port}` : null, b.owned ? 'owned' : 'attached'].filter(Boolean).join(' · ')}`);
    }
    if (screenshot) lines.push(`  screenshot: ${screenshot.path} (${screenshot.width}x${screenshot.height}, ${(screenshot.bytes / 1024).toFixed(1)} KB)`);
    if (pageInfo) {
      lines.push(
        `  page: ready=${pageInfo.readyState}, canvas=${pageInfo.canvasCount} (visible ${pageInfo.visibleCanvasCount}), buttons=${pageInfo.buttonCount}, links=${pageInfo.linkCount}, inputs=${pageInfo.inputCount}, bodyText=${pageInfo.bodyTextLength}`,
      );
    }
    if (mouse.tested) {
      lines.push(`  mouse: ${mouse.ok ? 'OK' : 'FAILED'} @ (${mouse.point.x},${mouse.point.y}) [${mouse.pointMethod}${mouse.pointTarget ? ` → ${mouse.pointTarget}` : ''}] counts=${fmtValue(mouse.counts)}`);
      if (mouse.clickSkipped) lines.push('    （未点击：未找到安全非交互点/被跳过，仅测试 move + wheel）');
      if (!mouse.ok) lines.push(`    checks=${fmtValue(mouse.checks)}`);
    } else {
      lines.push(`  mouse: skipped (${mouse.reason || 'disabled'})`);
    }
    if (report.console.length) {
      lines.push(`  console (${report.console.length}):`);
      for (const c of report.console) lines.push(`    [${c.type}] ${c.text}${c.url ? ` (${c.url}${c.line ? `:${c.line}` : ''})` : ''}`);
    } else lines.push('  console: (none)');
    if (report.pageErrors.length) {
      lines.push(`  pageErrors (${report.pageErrors.length}):`);
      for (const e of report.pageErrors) lines.push(`    ${String(e.message).replace(/\n/g, '\n    ')}${e.url ? ` (${e.url}${e.line ? `:${e.line}` : ''})` : ''}`);
    } else lines.push('  pageErrors: (none)');
    const interestingLogs = report.logs.filter((l) => l.level === 'error' || l.level === 'warning');
    if (interestingLogs.length) {
      lines.push(`  logs (${interestingLogs.length}/${report.logs.length} warning+error):`);
      for (const l of interestingLogs) lines.push(`    [${l.level}/${l.source}] ${l.text}${l.url ? ` (${l.url})` : ''}`);
    }
    if (report.dialogs.length) lines.push(`  dialogs (${report.dialogs.length}): ${report.dialogs.map((d) => `${d.type}:${JSON.stringify(d.message)} → ${d.autoHandled || 'ignored'}`).join(' | ')}`);
    if (report.network) lines.push(`  network: ${report.network.requestCount} requests / ${report.network.responseCount} responses / ${report.network.failedRequests.length} failed`);
    if (report.cleanup) {
      const c = report.cleanup;
      lines.push(
        c.owned
          ? `  cleanup: browserClose=${c.browserCloseRequested}, killed=${c.killed}, exitCode=${c.exitCode}, profileRemoved=${c.profileRemoved}`
          : `  cleanup: attached (did not close browser)`,
      );
    }
    if (failedByErrors) lines.push('  ⚠ 页面错误命中 --fail-on-error（退出码 3）');
    if (mouseFailed) lines.push(`  ⚠ 鼠标事件探测失败（退出码 ${opts.strictMouse ? 5 : 0}${opts.strictMouse ? '' : '，已降级警告'}）`);
    if (runError) lines.push(`  ✖ ${String(runError.message).replace(/\n/g, '\n  ')}`);
    lines.push(`  report: ${reportPath}`);
    if (opts.json === false) out(lines.join('\n'));
  }
  return { exitCode, report };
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
    const { exitCode } = await runSmoke(process.argv.slice(2), {
      stdout: (s) => process.stdout.write(`${s}\n`),
      stderr: (s) => process.stderr.write(`${s}\n`),
      onPage: (p) => {
        pageRef = p;
      },
    });
    process.exitCode = exitCode;
  } catch (e) {
    console.error(`✖ smoke 未捕获错误：${e?.stack || e}`);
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

if (isMain) main();

export { runSmoke, parseSmokeArgs };
