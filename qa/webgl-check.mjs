#!/usr/bin/env node
/**
 * qa/webgl-check.mjs — 无头 WebGL 有效 flags 矩阵（真实 Chrome/Edge）
 *
 * 对每个候选启动参数组合：启动无头浏览器 → 打开 qa/testpages/webgl.html →
 * 等待 window.__webglReady → 读取 window.__webglResult（WebGL 上下文、着色器、贴图、readPixels 四象限）
 * → 截图 → 关闭清理。输出表格 + JSON（默认 qa/out/webgl-matrix.json）。
 *
 * 用法：
 *   node qa/webgl-check.mjs                     # 只测 Chrome，全部候选配置
 *   node qa/webgl-check.mjs --browsers chrome,edge
 *   node qa/webgl-check.mjs --out-dir qa/out/webgl --json-out qa/out/webgl-matrix.json
 *
 * 退出码：0 至少一个配置 WebGL 可用；4 浏览器能启动但所有配置 WebGL 均不可用；
 *         1 所有配置连浏览器都无法启动（例如在 DSH 沙箱内）；2 参数错误。
 *
 * 注意：脚本自身不下载/安装任何东西；依赖本机 Chrome/Edge。DSH workspace-write 沙箱会阻止
 * Chrome 启动（命名管道/进程句柄被拒绝），请在非受限终端运行，或让已启动的外部浏览器通过
 * cdp.mjs --attach 手动验证 WebGL 页。
 */
import { launch, QA_DIR, VERSION } from './cdp.mjs';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBGL_PAGE = path.join(HERE, 'testpages', 'webgl.html');

/** 候选 flags 组合。基础参数（--headless=new/--no-sandbox/...）始终由 qa/cdp.mjs 提供。 */
const CONFIGS = [
  {
    id: 'default-webgl-flags',
    label: '默认（SwiftShader 三件套：--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist）',
    webgl: true,
    extraArgs: [],
  },
  {
    id: 'no-webgl-flags',
    label: '不加任何 WebGL flag（对照）',
    webgl: false,
    extraArgs: [],
  },
  {
    id: 'swiftshader-only',
    label: '仅 --use-angle=swiftshader --enable-unsafe-swiftshader',
    webgl: false,
    extraArgs: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  },
  {
    id: 'angle-swiftshader-ignore-blocklist',
    label: '--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist',
    webgl: false,
    extraArgs: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  },
  {
    id: 'swiftshader-plus-disable-gpu',
    label: '默认三件套 + --disable-gpu',
    webgl: true,
    extraArgs: ['--disable-gpu'],
  },
  {
    id: 'enable-unsafe-only',
    label: '仅 --enable-unsafe-swiftshader（对照）',
    webgl: false,
    extraArgs: ['--enable-unsafe-swiftshader'],
  },
  {
    id: 'swiftshader-no-gpu-sandbox',
    label: '--use-angle=swiftshader --enable-unsafe-swiftshader --disable-gpu-sandbox',
    webgl: false,
    extraArgs: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
  },
];

const USAGE = `qa/webgl-check.mjs v${VERSION} — 无头 WebGL flags 矩阵（真实浏览器）

用法：
  node qa/webgl-check.mjs [选项]

选项：
  --browsers <a,b>      浏览器列表：chrome、edge 或可执行文件路径；默认 chrome
  --out-dir <dir>       WebGL 截图目录；默认 qa/out/webgl
  --json-out <path>     矩阵结果 JSON；默认 qa/out/webgl-matrix.json
  --timeout <ms>        单次 CDP 操作超时；默认 15000
  --no-screenshots      不保存每配置的 WebGL 截图
  --json                标准输出仅输出 JSON（不打印表格）
  --help, -h            显示帮助

配置：${CONFIGS.map((c) => c.id).join('、')}
`;

function parseArgs(argv) {
  const o = {
    browsers: ['chrome'],
    outDir: path.join(QA_DIR, 'out', 'webgl'),
    jsonOut: path.join(QA_DIR, 'out', 'webgl-matrix.json'),
    timeout: 15000,
    screenshots: true,
    json: false,
    help: false,
  };
  const need = (f, i) => {
    if (i + 1 >= argv.length) throw new Error(`${f} 缺少参数值`);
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
      case '--browsers':
        o.browsers = take()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (!o.browsers.length) throw new Error('--browsers 不能为空');
        break;
      case '--out-dir':
        o.outDir = path.resolve(take());
        break;
      case '--json-out':
        o.jsonOut = path.resolve(take());
        break;
      case '--timeout': {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error('--timeout 需要正数');
        o.timeout = Math.round(n);
        break;
      }
      case '--no-screenshots':
        o.screenshots = false;
        break;
      case '--json':
        o.json = true;
        break;
      default:
        throw new Error(`未知选项：${arg}（使用 --help 查看用法）`);
    }
  }
  return o;
}

function firstLine(s, max = 220) {
  const t = String(s || '').split(/\r?\n/)[0];
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function pad(s, n) {
  s = String(s);
  // 简易按显示宽度补空格（中文按 2 列估算）
  let w = 0;
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e7f ? 2 : 1;
  return s + ' '.repeat(Math.max(0, n - w));
}

async function run(argv, io = {}) {
  const out = io.stdout || ((s) => process.stdout.write(`${s}\n`));
  const err = io.stderr || ((s) => process.stderr.write(`${s}\n`));
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    if (argv.includes('--json')) out(JSON.stringify({ ok: false, error: { message: e.message }, exitCode: 2 }, null, 2));
    else {
      err(`✖ 参数错误：${e.message}`);
      err('使用 --help 查看用法');
    }
    return { exitCode: 2 };
  }
  if (opts.help) {
    out(USAGE);
    return { exitCode: 0 };
  }
  if (!existsSync(WEBGL_PAGE)) {
    err(`✖ 找不到测试页：${WEBGL_PAGE}`);
    return { exitCode: 1 };
  }
  mkdirSync(opts.outDir, { recursive: true });
  mkdirSync(path.dirname(opts.jsonOut), { recursive: true });
  const pageUrl = pathToFileURL(WEBGL_PAGE).href;
  const startedAt = Date.now();
  const rows = [];
  let anyLaunched = false;
  let anyOk = false;

  for (const browser of opts.browsers) {
    for (const cfg of CONFIGS) {
      const row = {
        browser,
        config: cfg.id,
        label: cfg.label,
        webglFlags: cfg.webgl,
        extraArgs: cfg.extraArgs,
        ok: false,
        launched: false,
        result: null,
        screenshot: null,
        console: [],
        pageErrors: [],
        logs: [],
        cleanup: null,
        error: null,
        durationMs: 0,
      };
      const t0 = Date.now();
      let page = null;
      try {
        page = await launch({
          browser,
          webgl: cfg.webgl,
          extraArgs: cfg.extraArgs,
          timeout: opts.timeout,
          viewport: '1280x800',
          profileDir: path.join(opts.outDir, `profile-${String(browser).replace(/[^\w.-]+/g, '_')}-${cfg.id}`),
        });
        row.launched = true;
        anyLaunched = true;
        row.browserInfo = { name: page.browser.name, product: page.browser.product, executablePath: page.browser.executablePath };
        await page.navigate(pageUrl, { timeout: opts.timeout });
        try {
          await page.waitForFunction('window.__webglReady === true', { timeout: opts.timeout, interval: 100 });
        } catch (waitErr) {
          row.waitNote = waitErr.message;
        }
        try {
          row.result = await page.evaluate('window.__webglResult');
        } catch (evalErr) {
          row.error = `读取 __webglResult 失败：${evalErr.message}`;
        }
        if (opts.screenshots) {
          try {
            const shot = await page.screenshot({ path: path.join(opts.outDir, `${String(browser).replace(/[^\w.-]+/g, '_')}-${cfg.id}.png`) });
            row.screenshot = { path: shot.path, bytes: shot.bytes, width: shot.width, height: shot.height };
          } catch (shotErr) {
            row.screenshotError = shotErr.message;
          }
        }
        row.console = page.console;
        row.pageErrors = page.pageErrors;
        row.logs = page.logs.filter((l) => l.level === 'error' || l.level === 'warning');
        row.ok = !!(row.result && row.result.ok === true);
      } catch (e) {
        row.error = e.message;
      } finally {
        if (page) {
          try {
            row.cleanup = await page.close({ timeout: 5000 });
          } catch (e) {
            row.cleanup = { error: e.message };
          }
        }
        row.durationMs = Date.now() - t0;
      }
      if (row.ok) anyOk = true;
      rows.push(row);
      if (!opts.json) {
        const status = row.ok ? 'OK  ' : row.launched ? 'FAIL' : 'ERR ';
        const r = row.result || {};
        const detail = row.ok
          ? `${r.primary || '?'} · ${r.unmaskedRenderer || r.renderer || '?'} · colors=${r.distinctColors}`
          : firstLine(row.error || (row.waitNote ? `等待 WebGL 完成超时；${row.waitNote}` : 'WebGL 不可用'), 160);
        out(`[${browser}] ${status} ${pad(cfg.id, 34)} ${detail}`);
      }
    }
  }

  const working = rows.filter((r) => r.ok);
  const summary = {
    anyOk,
    anyLaunched,
    workingConfigs: working.map((r) => ({ browser: r.browser, config: r.config, extraArgs: r.extraArgs, webglFlags: r.webglFlags, renderer: r.result?.unmaskedRenderer || r.result?.renderer || null, primary: r.result?.primary || null })),
    testedConfigs: CONFIGS.map((c) => ({ id: c.id, label: c.label, webglFlags: c.webgl, extraArgs: c.extraArgs })),
  };
  const report = {
    harness: { name: 'qa/webgl-check.mjs', version: VERSION },
    page: pageUrl,
    browsers: opts.browsers,
    environment: { platform: process.platform, arch: process.arch, node: process.version, cwd: process.cwd() },
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    summary,
    rows,
  };
  writeFileSync(opts.jsonOut, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  let exitCode;
  if (anyOk) exitCode = 0;
  else if (anyLaunched) exitCode = 4;
  else exitCode = 1;

  if (opts.json) {
    out(JSON.stringify(report, null, 2));
  } else {
    out('');
    if (working.length) {
      out(`✔ 可用配置（${working.length}/${rows.length}）：`);
      for (const r of working) {
        const flags = [...(r.webglFlags ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] : []), ...r.extraArgs];
        out(`  - [${r.browser}] ${r.config} → ${r.result?.primary || '?'} · ${r.result?.unmaskedRenderer || r.result?.renderer || '?'}`);
        out(`    flags: ${flags.length ? flags.join(' ') : '（无额外 WebGL flags）'}`);
        const ar = r.result?.contextAttributes;
        if (ar) out(`    context: antialias=${ar.antialias}, preserveDrawingBuffer=${ar.preserveDrawingBuffer}, powerPreference=${ar.powerPreference || 'default'}`);
      }
    } else if (anyLaunched) {
      out('✖ 浏览器可启动，但所有配置均未获得可用 WebGL（详见 JSON 的 result/error/console）。');
    } else {
      out('✖ 所有配置均无法启动浏览器：');
      const first = rows[0];
      out(`  ${first?.error ? first.error : '未知错误'}`);
      out('  提示：若在 DSH workspace-write 沙箱内运行，Chrome 会因命名管道/进程句柄被拒绝而自终止；请改在非受限终端运行，');
      out('        或使用 `node qa/cdp.mjs --attach http://127.0.0.1:<port> ...` 连接外部已启动的无头浏览器。');
    }
    out(`  矩阵 JSON：${opts.jsonOut}`);
    if (opts.screenshots) out(`  截图目录：${opts.outDir}`);
    out(`  耗时：${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  }
  return { exitCode, report };
}

async function main() {
  try {
    const { exitCode } = await run(process.argv.slice(2));
    process.exitCode = exitCode;
  } catch (e) {
    console.error(`✖ webgl-check 未捕获错误：${e?.stack || e}`);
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

export { run, CONFIGS };
