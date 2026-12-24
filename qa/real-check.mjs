#!/usr/bin/env node
/**
 * qa/real-check.mjs — 真实无头 Chrome/Edge 全能力验收（需要非受限环境）
 *
 * 与 qa/selftest.mjs（mock CDP）互补：本脚本启动真实浏览器，用 qa/testpages/* 实测：
 *   启动/随机端口/DevToolsActivePort/连接 → WebGL（软件渲染）→ 页面交互：
 *   鼠标 move/down/up/click/clickSelector、wheel、键盘 type/press（含 Shift/Ctrl/中文）、
 *   setFileInput（真实 PNG 文件 + 图片尺寸解码）→ console/pageerror/Log → confirm 对话框 dismiss/accept
 *   → 截图 → Browser.close 优雅关闭/进程/端口/profile 清理。
 *
 * 用法（请在非受限终端运行；DSH workspace-write 沙箱内 Chrome 无法启动）：
 *   node qa/real-check.mjs
 *   node qa/real-check.mjs --browser edge
 *   node qa/real-check.mjs --skip-webgl
 *   node qa/real-check.mjs --json
 *
 * 产物：qa/out/real/real-check-report.json、qa/out/real/*.png（webgl、interaction-initial、interaction-full、interaction-after-input）
 * 退出码：0 全部步骤通过；1 有步骤失败或启动失败；2 参数错误。
 */
import {
  launch,
  QA_DIR,
  VERSION,
} from './cdp.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(QA_DIR, 'out', 'real');
const FIXTURE = path.join(QA_DIR, 'fixtures', 'classic-markers.png');

const USAGE = `qa/real-check.mjs v${VERSION} — 真实无头浏览器全能力验收

用法：
  node qa/real-check.mjs [选项]

选项：
  --browser <chrome|edge|path>   浏览器；默认 chrome
  --out-dir <dir>                产物目录；默认 qa/out/real
  --skip-webgl                   跳过 WebGL 步骤（仅验证交互/输入/清理）
  --timeout <ms>                 单次 CDP 操作超时；默认 15000
  --json                         标准输出仅输出 JSON
  --help, -h                     显示帮助

产物：<out-dir>/real-check-report.json、webgl.png、interaction-initial.png、interaction-after-input.png
注意：本脚本会启动真实 Chrome；在 DSH workspace-write 沙箱内会因命名管道被拒而失败（预期）。
`;

function parseArgs(argv) {
  const o = { browser: 'chrome', outDir: OUT_DIR, skipWebgl: false, timeout: 15000, json: false, help: false };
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
      case '--browser':
        o.browser = take();
        break;
      case '--out-dir':
        o.outDir = path.resolve(take());
        break;
      case '--skip-webgl':
        o.skipWebgl = true;
        break;
      case '--timeout': {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error('--timeout 需要正数');
        o.timeout = Math.round(n);
        break;
      }
      case '--json':
        o.json = true;
        break;
      default:
        throw new Error(`未知选项：${arg}（使用 --help 查看用法）`);
    }
  }
  return o;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pid, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAlive(pid)) return true;
    await sleep(80);
  }
  return !isAlive(pid);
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
    return { exitCode: 2, report: { ok: false, error: { message: e.message } } };
  }
  if (opts.help) {
    out(USAGE);
    return { exitCode: 0, report: null };
  }
  mkdirSync(opts.outDir, { recursive: true });
  const startedAt = Date.now();
  const steps = [];
  const evidence = {};
  let page = null;
  let cleanup = null;
  let browserInfo = null;
  let launchError = null;

  async function step(name, fn) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? null });
      if (!opts.json) out(`✔ ${name} (${Date.now() - t0}ms)${detail && detail.summary ? ` — ${detail.summary}` : ''}`);
    } catch (e) {
      steps.push({ name, ok: false, ms: Date.now() - t0, error: e?.message || String(e), stack: e?.stack || String(e) });
      if (!opts.json) {
        err(`✖ ${name} (${Date.now() - t0}ms)`);
        err(`  ${String(e?.message || e).split('\n').join('\n  ')}`);
      }
    }
  }

  // 注意：file:// URL 的 query 必须拼在编码后的路径之后；若把 "interaction.html?errors=1" 整段交给
  // pathToFileURL，会把 "?" 编码成 %3F 当成文件名（真实运行踩过的坑）。这里拆开处理。
  const pageUrl = (file, query = '') => {
    const [name, inlineQuery] = String(file).split('?');
    const base = pathToFileURL(path.join(QA_DIR, 'testpages', name)).href;
    const q = query || inlineQuery || '';
    return q ? `${base}?${q}` : base;
  };

  // 在触发导航的同时等待 dialog；导航失败时取消等待，避免遗留 Promise 拒绝（unhandledRejection）。
  async function dialogDuring(navigateFn, timeout = 5000) {
    const ac = new AbortController();
    const p = page.waitForEvent('dialog', { timeout, signal: ac.signal });
    p.catch(() => {});
    try {
      await navigateFn();
    } catch (e) {
      ac.abort();
      await p.catch(() => {});
      throw e;
    }
    return await p;
  }

  try {
    await step('launch', async () => {
      page = await launch({
        browser: opts.browser,
        timeout: opts.timeout,
        viewport: '1440x900',
        webgl: true,
      });
      browserInfo = page.browser;
      if (!page.browser.owned) throw new Error('launch() 应拥有浏览器进程');
      if (!(page.browser.pid > 0)) throw new Error('缺少浏览器 pid');
      if (!(page.browser.port > 0)) throw new Error('缺少随机调试端口');
      if (!existsSync(path.join(page.browser.profileDir, 'DevToolsActivePort'))) throw new Error('缺少 DevToolsActivePort');
      return { summary: `${page.browser.product || page.browser.name} pid=${page.browser.pid} port=${page.browser.port}`, pid: page.browser.pid, port: page.browser.port, product: page.browser.product };
    });

    if (!page) throw new Error(launchError || '浏览器未启动，后续步骤跳过');

    if (!opts.skipWebgl) {
      await step('webgl', async () => {
        await page.navigate(pageUrl('webgl.html'), { timeout: opts.timeout });
        await page.waitForFunction('window.__webglReady === true', { timeout: Math.max(opts.timeout, 20000), interval: 100 });
        const result = await page.evaluate('window.__webglResult');
        evidence.webgl = result;
        const shot = await page.screenshot({ path: path.join(opts.outDir, 'webgl.png') });
        evidence.webglScreenshot = { path: shot.path, bytes: shot.bytes, width: shot.width, height: shot.height };
        if (!result || !result.ok) {
          throw new Error(
            `WebGL 检测未通过：primary=${result?.primary} webgl2=${result?.contexts?.webgl2} webgl1=${result?.contexts?.webgl} error=${result?.error || ''} errors=${(result?.errors || []).join(' | ')}`,
          );
        }
        return {
          summary: `${result.primary} · ${result.unmaskedRenderer || result.renderer} · colors=${result.distinctColors} · glError=${result.glError}`,
          result,
          screenshot: evidence.webglScreenshot,
        };
      });
    } else {
      steps.push({ name: 'webgl', ok: true, skipped: true, ms: 0, detail: { summary: 'skipped by --skip-webgl' } });
      if (!opts.json) out('↷ webgl (skipped)');
    }

    await step('interaction-clean', async () => {
      await page.navigate(pageUrl('interaction.html'), { timeout: opts.timeout });
      await page.waitForFunction('window.__ready === true', { timeout: opts.timeout, interval: 100 });
      await page.waitForSelector('#delayed', { timeout: opts.timeout, state: 'visible' });
      await page.waitForFunction('window.__delayedPresent === true', { timeout: opts.timeout });
      const info = await page.evaluate(() => ({
        title: document.title,
        ready: window.__ready,
        delayed: window.__delayedPresent,
        canvas: document.querySelectorAll('canvas').length,
        target: !!document.querySelector('#target'),
        file: !!document.querySelector('#file'),
        text: !!document.querySelector('#text'),
      }));
      evidence.cleanPage = info;
      const shot = await page.screenshot({ path: path.join(opts.outDir, 'interaction-initial.png') });
      evidence.interactionInitialScreenshot = { path: shot.path, bytes: shot.bytes, width: shot.width, height: shot.height };
      // 真实 Chrome 的整页截图（页面 min-height 1600 > 视口 900）：验证 getLayoutMetrics + clip + captureBeyondViewport
      const fullShot = await page.screenshot({ path: path.join(opts.outDir, 'interaction-full.png'), fullPage: true });
      evidence.interactionFullScreenshot = { path: fullShot.path, bytes: fullShot.bytes, width: fullShot.width, height: fullShot.height };
      if (fullShot.width !== 1440 || fullShot.height < 1600) {
        throw new Error(`整页截图尺寸异常：${fullShot.width}x${fullShot.height}（期望 1440x≥1600）`);
      }
      if (readFileSync(fullShot.path).subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
        throw new Error('整页截图不是合法 PNG');
      }
      if (info.title !== 'QA Interaction Probe') throw new Error(`标题不符：${info.title}`);
      if (!info.ready || !info.delayed) throw new Error('ready / delayed 标志未生效');
      const hasLog = page.console.some((c) => c.type === 'log' && c.text.includes('QA interaction page ready'));
      if (!hasLog) throw new Error(`未捕获 console.log('QA interaction page ready')；实际 console=${JSON.stringify(page.console.map((c) => c.text))}`);
      if (page.pageErrors.length > 0) throw new Error(`干净页面出现 pageError：${page.pageErrors.map((e) => e.message).join(' | ')}`);
      return { summary: `title=${info.title} · console=${page.console.length} · pageErrors=0`, info, screenshot: evidence.interactionInitialScreenshot };
    });

    await step('mouse', async () => {
      await page.mouseMove(120, 90, { steps: 3 });
      await page.mouseMove(180, 120, { steps: 3 });
      await page.mouseDown({ x: 200, y: 130, button: 'left' });
      await page.wait(40);
      await page.mouseUp({ x: 200, y: 130, button: 'left' });
      const center = await page.elementCenter('#target');
      if (Math.abs(center.x - 200) > 2 || Math.abs(center.y - 130) > 2) throw new Error(`#target 中心坐标异常：${JSON.stringify(center)}`);
      await page.clickSelector('#target');
      await page.wheel(200, 130, { deltaX: 0, deltaY: 120 });
      await page.wait(100);
      await page.wheel(200, 130, { deltaX: 0, deltaY: -120 });
      await page.wait(200);
      const probe = await page.evaluate(() => ({
        counts: window.__eventCounts,
        targetClicks: window.__targetClicks,
        trusted: window.__events.filter((e) => e.type === 'click').map((e) => ({ target: e.target, trusted: e.trusted, x: e.x, y: e.y })),
        events: window.__events.slice(-8),
        scrollY: window.scrollY,
      }));
      evidence.mouse = probe;
      const c = probe.counts || {};
      const problems = [];
      if (!((c.mousemove || 0) >= 2)) problems.push(`mousemove=${c.mousemove || 0}`);
      if (!((c.mousedown || 0) >= 2)) problems.push(`mousedown=${c.mousedown || 0}`);
      if (!((c.mouseup || 0) >= 2)) problems.push(`mouseup=${c.mouseup || 0}`);
      if (!((c.click || 0) >= 2)) problems.push(`click=${c.click || 0}`);
      if (!((c.wheel || 0) >= 2)) problems.push(`wheel=${c.wheel || 0}`);
      if (!(probe.targetClicks >= 2)) problems.push(`targetClicks=${probe.targetClicks}`);
      if (!probe.trusted.some((t) => t.target === 'target' && t.trusted === true)) problems.push(`click.target/trusted=${JSON.stringify(probe.trusted)}`);
      if (problems.length) throw new Error(`鼠标/滚轮事件不达标：${problems.join(', ')}；counts=${JSON.stringify(c)}`);
      return { summary: `counts=${JSON.stringify(c)} targetClicks=${probe.targetClicks} clickTrusted=yes`, counts: c, targetClicks: probe.targetClicks };
    });

    await step('keyboard', async () => {
      await page.clickSelector('#text');
      await page.wait(80);
      const active0 = await page.evaluate(() => document.activeElement && document.activeElement.id);
      if (active0 !== 'text') throw new Error(`点击后 #text 未聚焦（activeElement=${active0}）`);
      await page.type('Ab1!');
      await page.wait(80);
      let v = await page.evaluate(() => document.querySelector('#text').value);
      if (v !== 'Ab1!') throw new Error(`type('Ab1!') 后值应为 "Ab1!"，实际 ${JSON.stringify(v)}`);
      await page.press('Backspace');
      await page.wait(60);
      v = await page.evaluate(() => document.querySelector('#text').value);
      if (v !== 'Ab1') throw new Error(`Backspace 后值应为 "Ab1"，实际 ${JSON.stringify(v)}`);
      await page.type('中文');
      await page.wait(100);
      v = await page.evaluate(() => document.querySelector('#text').value);
      if (v !== 'Ab1中文') throw new Error(`type('中文') 后值应为 "Ab1中文"，实际 ${JSON.stringify(v)}`);
      await page.press('a', { modifiers: 2 }); // Ctrl+A：不应插入 'a'
      await page.wait(60);
      await page.press('Enter');
      await page.wait(60);
      await page.press('Tab');
      await page.wait(80);
      const state = await page.evaluate(() => ({
        value: document.querySelector('#text').value,
        inputCount: window.__textInputCount,
        keydowns: window.__events.filter((e) => e.type === 'keydown').map((e) => ({ key: e.key, code: e.code, modifiers: e.modifiers, target: e.target })),
        keyups: window.__eventCounts.keyup || 0,
      }));
      evidence.keyboard = state;
      const problems = [];
      if (state.value !== 'Ab1中文') problems.push(`最终值=${JSON.stringify(state.value)}（Ctrl+A/Enter/Tab 不应改变文本）`);
      if (!(state.inputCount >= 3)) problems.push(`input 事件数=${state.inputCount}`);
      const kd = state.keydowns;
      if (!kd.some((k) => k.key === 'A' && k.modifiers && k.modifiers.shift === true)) problems.push('缺少 Shift+A keydown');
      if (!kd.some((k) => k.key === '!' && k.modifiers && k.modifiers.shift === true)) problems.push('缺少 !（Shift+1）keydown');
      if (!kd.some((k) => k.key === 'a' && k.modifiers && k.modifiers.ctrl === true)) problems.push('缺少 Ctrl+A keydown');
      if (!kd.some((k) => k.key === 'Enter')) problems.push('缺少 Enter keydown');
      if (!kd.some((k) => k.key === 'Tab')) problems.push('缺少 Tab keydown');
      if (!(state.keyups >= 6)) problems.push(`keyup=${state.keyups}`);
      if (problems.length) throw new Error(`键盘输入不达标：${problems.join('；')}；keydowns=${JSON.stringify(kd)}`);
      return { summary: `value="Ab1中文" keydowns=${kd.length} inputEvents=${state.inputCount}`, value: state.value, keydowns: kd.length };
    });

    await step('file-input', async () => {
      if (!existsSync(FIXTURE)) throw new Error(`缺少 fixture：${FIXTURE}`);
      const r = await page.setFileInput('#file', FIXTURE);
      await page.waitForFunction('window.__fileInfo && window.__fileInfo.ready === true', { timeout: opts.timeout, interval: 100 });
      const info = await page.evaluate('window.__fileInfo');
      evidence.fileInput = { result: r, pageInfo: info };
      const problems = [];
      if (!info) problems.push('window.__fileInfo 为空（change 事件可能未触发）');
      else {
        if (info.count !== 1) problems.push(`count=${info.count}`);
        if (!info.names || info.names[0] !== 'classic-markers.png') problems.push(`names=${JSON.stringify(info.names)}`);
        if (!info.magicHex || !info.magicHex.startsWith('89 50 4e 47')) problems.push(`magicHex=${info.magicHex}`);
        if (info.width !== 64 || info.height !== 64) problems.push(`图片尺寸=${info.width}x${info.height}`);
      }
      if (r.count !== 1 || r.names[0] !== 'classic-markers.png') problems.push(`回读结果=${JSON.stringify({ count: r.count, names: r.names })}`);
      if (problems.length) throw new Error(`文件输入不达标：${problems.join('；')}；eventsDispatchedByHarness=${r.eventsDispatchedByHarness}`);
      const shot = await page.screenshot({ path: path.join(opts.outDir, 'interaction-after-input.png') });
      evidence.afterInputScreenshot = { path: shot.path, bytes: shot.bytes, width: shot.width, height: shot.height };
      return {
        summary: `name=classic-markers.png size=${info.sizes?.[0]} magic="${info.magicHex}" dims=${info.width}x${info.height} nativeChange=${r.eventsDispatchedByHarness ? 'no(harness补发)' : 'yes'}`,
        nativeEvents: r.nativeEvents,
        eventsDispatchedByHarness: r.eventsDispatchedByHarness,
      };
    });

    await step('console-and-pageerror', async () => {
      await page.navigate(pageUrl('interaction.html', 'errors=1'), { timeout: opts.timeout });
      const start = Date.now();
      while (Date.now() - start < 6000) {
        const consoleErr = page.console.some((c) => c.type === 'error');
        if (page.pageErrors.length >= 1 && consoleErr) break;
        await page.wait(100);
      }
      await page.wait(350);
      const details = {
        pageErrors: page.pageErrors,
        console: page.console,
        logErrors: page.logs.filter((l) => l.level === 'error'),
      };
      evidence.errors = details;
      const problems = [];
      if (!details.pageErrors.some((e) => /QA uncaught boom/.test(e.message))) problems.push(`未捕获异常未计入 pageErrors（pageErrors=${details.pageErrors.length}）`);
      if (!details.console.some((c) => c.type === 'error' && /QA console error/.test(c.text))) problems.push('console.error 未被捕获');
      if (!details.console.some((c) => c.type === 'warning' && /QA console warning/.test(c.text))) problems.push('console.warn 未被捕获为 warning');
      if (problems.length) throw new Error(`${problems.join('；')}；console=${JSON.stringify(details.console.map((c) => `[${c.type}] ${c.text}`))}`);
      const rejected = details.pageErrors.some((e) => /unhandled rejection|in promise/i.test(`${e.message} ${e.text || ''}`));
      return {
        summary: `pageErrors=${details.pageErrors.length} consoleErr=${details.console.filter((c) => c.type === 'error').length} logErr=${details.logErrors.length} unhandledRejection=${rejected}`,
        pageErrors: details.pageErrors.length,
        consoleErrors: details.console.filter((c) => c.type === 'error').length,
        logErrors: details.logErrors.length,
        unhandledRejectionCaptured: rejected,
      };
    });

    await step('dialog-dismiss', async () => {
      page.dialogAction = 'dismiss';
      const d = await dialogDuring(() => page.navigate(pageUrl('interaction.html', 'dialog=1'), { timeout: opts.timeout }));
      await page.waitForFunction('window.__dialogResult === false', { timeout: 4000, interval: 100 });
      if (d.type !== 'confirm') throw new Error(`对话框类型应为 confirm，实际 ${d.type}`);
      if (d.autoHandled !== 'dismiss') throw new Error(`autoHandled=${d.autoHandled}`);
      evidence.dialogDismiss = { dialog: d, result: await page.evaluate('window.__dialogResult'), opened: await page.evaluate('window.__dialogOpened') };
      return { summary: `message=${JSON.stringify(d.message)} auto=${d.autoHandled} confirm→false` };
    });

    await step('dialog-accept', async () => {
      page.dialogAction = 'accept';
      const d = await dialogDuring(() => page.navigate(pageUrl('interaction.html', 'dialog=1'), { timeout: opts.timeout }));
      await page.waitForFunction('window.__dialogResult === true', { timeout: 4000, interval: 100 });
      if (d.autoHandled !== 'accept') throw new Error(`autoHandled=${d.autoHandled}`);
      evidence.dialogAccept = { dialog: d, result: await page.evaluate('window.__dialogResult') };
      return { summary: `message=${JSON.stringify(d.message)} auto=${d.autoHandled} confirm→true` };
    });
  } catch (e) {
    launchError = e;
    if (!steps.some((s) => s.name === 'launch')) steps.push({ name: 'launch', ok: false, error: e.message, stack: e.stack });
    else steps.push({ name: 'setup', ok: false, error: e.message });
    if (!opts.json) err(`✖ 未捕获：${e.message}`);
  } finally {
    if (page) {
      try {
        cleanup = await page.close({ timeout: 5000 });
      } catch (e) {
        cleanup = { error: e.message };
      }
    }
  }

  // 清理验收
  if (page && browserInfo && browserInfo.owned) {
    const t0 = Date.now();
    try {
      const pid = browserInfo.pid;
      const port = browserInfo.port;
      const profileDir = browserInfo.profileDir;
      const exited = await waitForExit(pid, 4000);
      let portClosed = false;
      try {
        await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(800) });
      } catch {
        portClosed = true;
      }
      let profileRemoved = false;
      try {
        profileRemoved = !existsSync(profileDir);
      } catch {
        profileRemoved = false;
      }
      const problems = [];
      if (!cleanup || cleanup.browserCloseRequested !== true) problems.push(`browserCloseRequested=${cleanup?.browserCloseRequested}`);
      if (!cleanup || cleanup.exited !== true) problems.push(`cleanup.exited=${cleanup?.exited}`);
      if (cleanup && cleanup.exitCode !== 0) problems.push(`exitCode=${cleanup.exitCode}`);
      if (!cleanup || cleanup.profileRemoved !== true) problems.push(`profileRemoved=${cleanup?.profileRemoved}`);
      if (!exited) problems.push('浏览器进程仍存活（僵尸进程）');
      if (!portClosed) problems.push('调试端口仍可连接');
      if (!profileRemoved) problems.push('profile 目录未删除');
      steps.push({
        name: 'cleanup',
        ok: problems.length === 0,
        ms: Date.now() - t0,
        error: problems.length ? problems.join('；') : undefined,
        detail: { cleanup, exited, portClosed, profileRemoved, pid, port, summary: problems.length ? problems.join('；') : `pid=${pid} 已退出，port=${port} 已关闭，profile 已删除` },
      });
      if (!opts.json) {
        if (problems.length) {
          err(`✖ cleanup (${Date.now() - t0}ms)`);
          err(`  ${problems.join('；')}`);
        } else out(`✔ cleanup (${Date.now() - t0}ms) — pid=${pid} 已退出，port=${port} 已关闭，profile 已删除`);
      }
    } catch (e) {
      steps.push({ name: 'cleanup', ok: false, error: e.message });
      if (!opts.json) err(`✖ cleanup：${e.message}`);
    }
  }

  const failed = steps.filter((s) => !s.ok);
  const exitCode = failed.length ? 1 : 0;
  const report = {
    ok: exitCode === 0,
    harness: { name: 'qa/real-check.mjs', version: VERSION },
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    browser: browserInfo
      ? {
          name: browserInfo.name,
          product: browserInfo.product ?? null,
          pid: browserInfo.pid ?? null,
          port: browserInfo.port ?? null,
          executablePath: browserInfo.executablePath ?? null,
          owned: !!browserInfo.owned,
        }
      : null,
    options: { browser: opts.browser, skipWebgl: opts.skipWebgl },
    summary: { total: steps.length, passed: steps.length - failed.length, failed: failed.length, failedSteps: failed.map((s) => s.name) },
    steps,
    evidence,
    cleanup,
    exitCode,
    ...(launchError ? { error: { message: launchError.message } } : {}),
  };
  const reportPath = path.join(opts.outDir, 'real-check-report.json');
  try {
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  } catch (e) {
    err(`⚠ 写入报告失败：${e.message}`);
  }
  report.reportPath = reportPath;

  if (opts.json) {
    out(JSON.stringify(report, null, 2));
  } else {
    out('');
    out(`真实浏览器验收：${report.summary.passed}/${report.summary.total} 通过${failed.length ? `，失败：${failed.map((f) => f.name).join(', ')}` : ''}`);
    out(`报告：${reportPath}`);
    if (failed.length) {
      for (const f of failed) {
        out(`  ✖ ${f.name}: ${String(f.error || '').split('\n')[0]}`);
      }
    }
  }
  return { exitCode, report };
}

async function main() {
  try {
    const { exitCode } = await run(process.argv.slice(2));
    process.exitCode = exitCode;
  } catch (e) {
    console.error(`✖ real-check 未捕获错误：${e?.stack || e}`);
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

export { run };
