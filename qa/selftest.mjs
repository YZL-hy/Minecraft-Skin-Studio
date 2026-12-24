#!/usr/bin/env node
/**
 * qa/selftest.mjs — 用 mock CDP 浏览器（qa/tests/mock-browser.mjs）对 qa/cdp.mjs 做端到端自测
 *
 * 覆盖：
 *  - 真实子进程启动/DevToolsActivePort/随机端口/page target 连接/优雅关闭/进程与 profile 清理；
 *  - Browser.close 无响应时的兜底 taskkill 清理；
 *  - navigate / 等待 load / waitForSelector / waitForFunction / waitForRequest / waitForResponse / waitForNetworkIdle；
 *  - evaluate（表达式/函数/args/Promise/异常/NaN/函数字面量自动调用）；
 *  - 截图（视口 & fullPage；base64→文件；PNG 魔数）；
 *  - 鼠标 move/down/up/click/clickSelector、wheel；键盘 type/press/Backspace/Enter/Tab/修饰键/非 ASCII insertText；
 *  - setFileInput（真实文件、回读文件名、缺失文件/选择器错误、原生无 change 时补发事件）；
 *  - console / pageerror / Log / 网络请求 / JS 对话框（dismiss & accept）；
 *  - CLI：--attach 全动作流程、--json、--fail-on-error、--accept-dialogs、--file-input 错误、参数错误、--help；
 *  - fixtures manifest/sha256 与 testpages 存在性。
 *
 * 说明：mock 不是浏览器、不渲染页面、不验证 WebGL；真实 Chrome/WebGL 请用 qa/webgl-check.mjs 与 qa/smoke.mjs。
 * 运行：node qa/selftest.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { launch, attach, runCli, normalizeUrl, resolveKey, parseCli, VERSION } from './cdp.mjs';
import { runSmoke } from './smoke.mjs';
import { startMockBrowser } from './tests/mock-browser.mjs';

const QA_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(QA_DIR);
const OUT = path.join(QA_DIR, 'out', 'selftest');
const MOCK = path.join(QA_DIR, 'tests', 'mock-browser.mjs');
const FIXTURE = path.join(QA_DIR, 'fixtures', 'classic-markers.png');
const REPORT = path.join(QA_DIR, 'out', 'selftest-report.json');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const results = [];
let currentMock = null;
const activePages = new Set();

function captureIo() {
  const out = [];
  const err = [];
  return { out, err, io: { stdout: (s) => out.push(String(s)), stderr: (s) => err.push(String(s)) } };
}

async function runTest(name, fn) {
  const started = Date.now();
  try {
    await fn();
    const ms = Date.now() - started;
    results.push({ name, ok: true, ms });
    console.log(`✔ ${name} (${ms}ms)`);
  } catch (err) {
    const ms = Date.now() - started;
    results.push({ name, ok: false, ms, error: err?.stack || String(err) });
    console.error(`✖ ${name} (${ms}ms)`);
    console.error(`  ${String(err?.message || err).split('\n').join('\n  ')}`);
  }
}

async function track(page) {
  activePages.add(page);
  return page;
}

async function closePage(page, options) {
  activePages.delete(page);
  try {
    return await page.close(options);
  } catch {
    return null;
  }
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function pngMagic(file) {
  return readFileSync(file).subarray(0, 8).toString('hex');
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pid, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !isAlive(pid);
}

function launchMock(extra = {}) {
  return launch({
    executablePath: process.execPath,
    executableArgs: [MOCK],
    webgl: false,
    timeout: 6000,
    viewport: '1280x800',
    ...extra,
  });
}

// ===========================================================================
// 测试
// ===========================================================================

await runTest('静态工具：normalizeUrl / parseCli / resolveKey', async () => {
  assert.equal(normalizeUrl('http://127.0.0.1:8765/'), 'http://127.0.0.1:8765/');
  assert.equal(normalizeUrl('localhost:8765'), 'http://localhost:8765');
  assert.equal(normalizeUrl('127.0.0.1:8765/app?x=1'), 'http://127.0.0.1:8765/app?x=1');
  const localPage = path.join(QA_DIR, 'testpages', 'interaction.html');
  assert.equal(normalizeUrl(localPage), pathToFileURL(localPage).href);
  assert.ok(normalizeUrl(localPage).startsWith('file:///'));
  assert.ok(normalizeUrl(localPage).includes('interaction.html'));
  assert.equal(normalizeUrl('qa/testpages/interaction.html'), pathToFileURL(path.resolve('qa/testpages/interaction.html')).href);
  // 本地路径带 query/hash：query 必须拼在编码后的 file URL 之后，而不是被编码成 %3F
  assert.equal(
    normalizeUrl('qa/testpages/interaction.html?errors=1'),
    `${pathToFileURL(path.resolve('qa/testpages/interaction.html')).href}?errors=1`,
  );
  assert.equal(
    normalizeUrl('qa/testpages/interaction.html?dialog=1#x'),
    `${pathToFileURL(path.resolve('qa/testpages/interaction.html')).href}?dialog=1#x`,
  );
  assert.ok(!normalizeUrl('qa/testpages/interaction.html?errors=1').includes('%3F'), '不应把 ? 编码成 %3F');
  assert.throws(() => normalizeUrl('   '), /URL 不能为空/);

  const opts = parseCli([
    '--url', 'http://x/',
    '--screenshot', 'a.png',
    '--move', '10,20',
    '--click', '30,40',
    '--wheel', '0,120',
    '--type', 'Hi',
    '--press', 'Enter',
    '--file-input', '#file=qa/fixtures/classic-markers.png',
    '--eval', '1+1',
    '--eval-before', '0',
    '--wait-selector', '#delayed',
    '--wait-selector-visible', '#app',
    '--wait-function', '() => true',
    '--wait-request', '/a',
    '--wait-response', '/b',
    '--wait-network-idle',
    '--accept-dialogs',
    '--fail-on-error',
    '--json',
    '--extra-arg', '--foo=1',
  ]);
  assert.equal(opts.url, 'http://x/');
  assert.equal(opts.screenshot, 'a.png');
  assert.deepEqual(opts.actions.map((a) => a.type), ['move', 'click', 'wheel', 'type', 'press', 'file-input']);
  assert.deepEqual(opts.actions[2], { type: 'wheel', deltaX: 0, deltaY: 120 });
  assert.equal(opts.actions[5].selector, '#file');
  assert.equal(opts.actions[5].path, 'qa/fixtures/classic-markers.png');
  assert.deepEqual(opts.evals, ['1+1']);
  assert.deepEqual(opts.evalBefore, ['0']);
  assert.equal(opts.waitNetworkIdle, true);
  assert.equal(opts.failOnError, true);
  assert.equal(opts.json, true);
  assert.deepEqual(opts.extraArgs, ['--foo=1']);
  assert.equal(parseCli(['http://x/']).url, 'http://x/');
  assert.throws(() => parseCli(['--nope']), /未知选项/);
  assert.throws(() => parseCli(['--click', 'abc']), /格式应为 x,y/);
  assert.throws(() => parseCli(['--file-input', 'nope']), /selector=path/);
  assert.throws(() => parseCli(['--url']), /缺少参数值/);

  const enter = resolveKey('Enter');
  assert.equal(enter.vk, 13);
  assert.equal(enter.text, '\r');
  assert.equal(resolveKey('A').shift, true);
  assert.equal(resolveKey('A').code, 'KeyA');
  assert.equal(resolveKey('a').shift, undefined);
  assert.equal(resolveKey('!').shift, true);
  assert.equal(resolveKey('!').code, 'Digit1');
  assert.equal(resolveKey('Esc').key, 'Escape');
  assert.equal(resolveKey('Ctrl').modifier, 2);
  assert.equal(resolveKey(' ').code, 'Space');
  assert.throws(() => resolveKey('NotAKeyName'), /不支持的按键名/);
  assert.equal(typeof VERSION, 'string');
});

await runTest('launch(mock)：启动/随机端口/导航/等待/evaluate/网络/截图/关闭/清理', async () => {
  const profileDir = path.join(OUT, 'profile-launch');
  const page = await track(launchMock({ profileDir }));
  let closeInfo = null;
  let pid = null;
  let port = null;
  try {
    pid = page.browser.pid;
    port = page.browser.port;
    assert.equal(page.browser.owned, true);
    assert.ok(pid > 0, '应有子进程 pid');
    assert.ok(port > 0, '应有随机调试端口');
    assert.match(page.browser.product || '', /MockCDP/);
    assert.ok(existsSync(path.join(profileDir, 'DevToolsActivePort')), '应生成 DevToolsActivePort');

    await page.navigate('http://mock.local/app?x=1', { timeout: 5000 });
    assert.equal(page.url, 'http://mock.local/app?x=1');
    assert.equal(await page.title(), 'Mock CDP Page');
    assert.equal(await page.evaluate('1+1'), 2);
    assert.equal(await page.evaluate((a, b) => a + b, { args: [2, 3] }), 5);
    assert.equal(await page.evaluate('() => document.title'), 'Mock CDP Page'); // 函数字面量字符串自动调用
    assert.equal(await page.evaluate('Promise.resolve(42)'), 42);
    assert.equal(await page.evaluate('NaN'), 'NaN');
    assert.equal(await page.evaluate('Infinity'), 'Infinity');
    await assert.rejects(() => page.evaluate('(() => { throw new Error("eval-boom") })()'), /eval-boom/);
    const handle = await page.evaluateHandle((sel) => document.querySelector(sel), { args: ['#target'] });
    assert.ok(handle.objectId, 'evaluateHandle 应返回 objectId');
    await page.releaseObject(handle.objectId);

    // 等待延迟元素与 ready 标志
    await page.waitForSelector('#delayed', { timeout: 4000, interval: 50 });
    assert.equal(await page.evaluate('window.__delayedPresent'), true);
    await page.waitForFunction('window.__ready === true', { timeout: 4000, interval: 50 });
    await page.waitForFunction(() => document.querySelector('#app') !== null, { timeout: 2000 });

    // 网络请求/响应/空闲
    const req = await page.waitForRequest('/mock.css', { includeExisting: true, timeout: 1000 });
    assert.match(req.url, /\/mock\.css$/);
    const res = await page.waitForResponse((r) => r.url.includes('/mock.css') && r.status === 200, { includeExisting: true, timeout: 1000 });
    assert.equal(res.status, 200);
    await page.waitForNetworkIdle({ idleTime: 120, timeout: 3000 });
    const pingReqP = page.waitForRequest('/api/ping', { timeout: 2000 });
    const pingResP = page.waitForResponse((r) => r.url.includes('/api/ping'), { timeout: 2000 });
    pingReqP.catch(() => {});
    pingResP.catch(() => {});
    await page.evaluate('window.__mockPing()');
    const pingReq = await pingReqP;
    const pingRes = await pingResP;
    assert.match(pingReq.url, /\/api\/ping/);
    assert.equal(pingRes.status, 200);

    await page.wait(120);
    assert.ok(page.requests.some((r) => r.url === 'http://mock.local/app?x=1' && r.resourceType === 'Document'));
    assert.ok(page.console.some((c) => c.type === 'log' && c.text.includes('QA interaction page ready')));
    assert.equal(page.pageErrors.length, 0);
    assert.equal(page.errorChecks().hasErrors, false);
    assert.equal(page.logs.filter((l) => l.level === 'error').length, 0);

    // 整页截图
    const fullPng = path.join(OUT, 'launch-full.png');
    const full = await page.screenshot({ path: fullPng, fullPage: true });
    assert.equal(full.width, 1280);
    assert.equal(full.height, 2200);
    assert.ok(full.bytes > 50);
    assert.equal(pngMagic(fullPng), '89504e470d0a1a0a');
    assert.equal(full.base64, readFileSync(fullPng).toString('base64'));
    assert.ok(full.base64.length > 100);

    // 视口截图
    const vpPng = path.join(OUT, 'launch-viewport.png');
    const vp = await page.screenshot({ path: vpPng });
    assert.equal(vp.width, 1280);
    assert.equal(vp.height, 800);
    assert.equal(pngMagic(vpPng), '89504e470d0a1a0a');

    const stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.screenshotCalls.length, 2);
    assert.equal(stats.screenshotCalls[0].fullPage, true);
    assert.deepEqual(stats.screenshotCalls[0].clip, { x: 0, y: 0, width: 1280, height: 2200, scale: 1 });
    assert.equal(stats.screenshotCalls[0].captureBeyondViewport, true);
    assert.equal(stats.screenshotCalls[1].fullPage, false);
    assert.equal(stats.screenshotCalls[1].clip, null);
  } finally {
    closeInfo = await closePage(page, { timeout: 3000 });
  }
  assert.equal(closeInfo.browserCloseRequested, true);
  assert.equal(closeInfo.exited, true);
  assert.equal(closeInfo.exitCode, 0);
  assert.equal(closeInfo.profileRemoved, true);
  assert.equal(existsSync(profileDir), false, 'profile 应被删除');
  assert.equal(await waitForExit(pid), true, '浏览器子进程应已退出');
  await assert.rejects(() => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(600) }), '关闭后端口应不可连接');
});

await runTest('鼠标/滚轮/键盘/文件输入（含事件补发与错误路径）', async () => {
  const page = await track(launchMock({ profileDir: path.join(OUT, 'profile-input') }));
  try {
    await page.navigate('http://mock.local/input', { timeout: 5000 });
    await page.mouseMove(100, 100, { steps: 3 });
    await page.mouseDown({ x: 200, y: 130 });
    let stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.clickLog.filter((c) => c.type === 'mousedown').length, 1);
    await page.mouseUp({ x: 200, y: 130 });
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.targetClicks, 1);
    await page.click(200, 130);
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.targetClicks, 2);
    const center = await page.elementCenter('#target');
    assert.deepEqual({ x: center.x, y: center.y, width: center.width, height: center.height }, { x: 200, y: 130, width: 240, height: 100 });
    await page.clickSelector('#target');
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.targetClicks, 3);
    await page.wheel(300, 300, { deltaX: 0, deltaY: 120 });

    const events = await page.evaluate('window.__events');
    assert.ok(events.some((e) => e.type === 'mousemove'));
    assert.equal(events.filter((e) => e.type === 'mousedown').length, 3);
    assert.equal(events.filter((e) => e.type === 'mouseup').length, 3);
    assert.equal(events.filter((e) => e.type === 'click').length, 3);
    const firstDown = events.find((e) => e.type === 'mousedown');
    assert.equal(firstDown.button, 'left');
    assert.equal(firstDown.buttons, 1);
    assert.equal(firstDown.target, '#target');
    const firstUp = events.find((e) => e.type === 'mouseup');
    assert.equal(firstUp.buttons, 0);
    const wheelEv = events.find((e) => e.type === 'wheel');
    assert.equal(wheelEv.deltaY, 120);
    assert.equal(wheelEv.x, 300);
    assert.equal(wheelEv.y, 300);

    // 键盘：先点击输入框聚焦
    await page.clickSelector('#text');
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.focus, '#text');
    await page.type('Ab1!');
    assert.equal(await page.evaluate('document.querySelector("#text").value'), 'Ab1!');
    await page.press('Enter');
    assert.equal(await page.evaluate('document.querySelector("#text").value'), 'Ab1!\n');
    await page.press('Backspace');
    assert.equal(await page.evaluate('document.querySelector("#text").value'), 'Ab1!');
    await page.type('中文');
    assert.equal(await page.evaluate('document.querySelector("#text").value'), 'Ab1!中文');
    await page.press('a', { modifiers: 2 }); // Ctrl+A 不应插入字符
    assert.equal(await page.evaluate('document.querySelector("#text").value'), 'Ab1!中文');
    await page.press('Tab');
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.focus, '#target');
    const keyLog = stats.keyLog;
    assert.ok(keyLog.some((k) => k.type === 'keyDown' && k.key === 'A' && k.code === 'KeyA' && k.modifiers === 8 && k.text === 'A'), 'Shift+A 应带 modifiers=8 与 text');
    assert.ok(keyLog.some((k) => k.type === 'keyDown' && k.key === '!' && k.code === 'Digit1' && k.modifiers === 8 && k.text === '!'), '! 应映射为 Shift+1');
    assert.ok(keyLog.some((k) => k.key === 'Enter' && k.text === '\r'), 'Enter 应带 text=\\r');
    assert.ok(keyLog.some((k) => k.type === 'rawKeyDown' && k.key === 'a' && k.modifiers === 2 && k.text === null), 'Ctrl+A 不应带 text');
    assert.ok(keyLog.some((k) => k.type === 'insertText' && k.text === '中文'), '非 ASCII 应走 insertText');
    assert.ok(keyLog.some((k) => k.type === 'rawKeyDown' && k.key === 'Tab'), 'Tab 应发送 rawKeyDown');

    // 文件输入：mock 原生不触发 change，harness 应补发 input/change 并可回读文件
    const fileRes = await page.setFileInput('#file', FIXTURE);
    assert.equal(fileRes.count, 1);
    assert.deepEqual(fileRes.names, ['classic-markers.png']);
    assert.equal(fileRes.readbackCount, 1);
    assert.equal(fileRes.inputClearedByPage, false);
    assert.equal(fileRes.inputType, 'file');
    assert.equal(fileRes.eventsDispatchedByHarness, true, 'mock 无原生 change，harness 应补发');
    assert.equal(fileRes.nativeEvents.change, 0);
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.files['#file'][0].name, 'classic-markers.png');
    assert.equal(stats.files['#file'][0].size, statSync(FIXTURE).size);
    const fileInfo = await page.evaluate('window.__fileInfo');
    assert.equal(fileInfo.count, 1);
    assert.deepEqual(fileInfo.names, ['classic-markers.png']);
    assert.equal(fileInfo.ready, true);
    assert.equal('commands' in stats, false); // __mockStats 不暴露 commands 原始数组

    // 错误路径
    await assert.rejects(() => page.setFileInput('#file', path.join(OUT, 'does-not-exist.png')), /文件不存在/);
    await assert.rejects(() => page.setFileInput('#nope', FIXTURE), /找不到文件输入框/);
    await assert.rejects(() => page.setFileInput('', FIXTURE), /需要 CSS 选择器/);
  } finally {
    const info = await closePage(page, { timeout: 3000 });
    assert.equal(info.exited, true, '输入测试结束应正常关闭');
    assert.equal(info.profileRemoved, true);
  }
});

await runTest('setFileInput 回读兜底：应用在 change 后清空 input.value 时仍返回设置的文件', async () => {
  const page = await track(launchMock({ profileDir: path.join(OUT, 'profile-file-cleared'), extraArgs: ['--mock-clear-file-input'] }));
  try {
    await page.navigate('http://mock.local/upload', { timeout: 5000 });
    const r = await page.setFileInput('#file', FIXTURE);
    assert.equal(r.count, 1);
    assert.deepEqual(r.names, ['classic-markers.png']);
    assert.equal(r.readbackCount, 0, '应用清空后 input.files 回读应为 0');
    assert.equal(r.inputClearedByPage, true);
    assert.equal(r.eventsDispatchedByHarness, true);
    assert.equal(r.inputType, 'file');
    assert.equal(await page.evaluate('document.querySelector("#file").files.length'), 0);
    const s = await page.evaluate('window.__mockStats');
    assert.equal(s.files['#file'].length, 0);
  } finally {
    const info = await closePage(page, { timeout: 3000 });
    assert.equal(info.exited, true);
    assert.equal(info.profileRemoved, true);
  }
});

await runTest('事件/错误/对话框/超时/恢复：console、pageerror、Log、dismiss & accept、导航失败', async () => {
  const page = await track(launchMock({ profileDir: path.join(OUT, 'profile-events') }));
  try {
    // 1) 对话框：默认 dismiss
    const dialogP = page.waitForEvent('dialog', { timeout: 3000 });
    await page.navigate('http://mock.local/dialog?dialog=1', { timeout: 4000 });
    const d1 = await dialogP;
    assert.equal(d1.type, 'confirm');
    assert.equal(d1.autoHandled, 'dismiss');
    await page.waitForFunction('window.__mockStats.dialogAccepted === false', { timeout: 2000 });
    let stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.dialogAccepted, false);
    assert.equal(page.dialogs.length, 1);
    assert.equal(await page.evaluate('window.__dialogOpened'), true);
    assert.equal(await page.evaluate('window.__dialogResult'), false);

    // 2) 对话框：accept
    page.dialogAction = 'accept';
    const dialogP2 = page.waitForEvent('dialog', { timeout: 3000 });
    await page.navigate('http://mock.local/dialog?dialog=1', { timeout: 4000 });
    const d2 = await dialogP2;
    assert.equal(d2.autoHandled, 'accept');
    await page.waitForFunction('window.__mockStats.dialogAccepted === true', { timeout: 2000 });
    stats = await page.evaluate('window.__mockStats');
    assert.equal(stats.dialogAccepted, true);
    assert.equal(page.dialogs.length, 2);
    assert.equal(await page.evaluate('window.__dialogResult'), true);
    page.dialogAction = 'dismiss';

    // 3) console / pageerror / Log
    await page.navigate('http://mock.local/errors?errors=1', { timeout: 4000 });
    await page.waitForFunction('window.__mockStats.consoleErrors >= 2', { timeout: 3000 });
    await page.wait(280);
    assert.equal(page.pageErrors.length, 2, '应捕获 2 个未捕获异常（含 unhandled rejection）');
    assert.match(page.pageErrors[0].message, /QA uncaught boom/);
    assert.match(page.pageErrors[1].message, /QA unhandled rejection/);
    assert.equal(page.pageErrors[0].line, 42, 'line 应为 1-based（mock lineNumber=41）');
    assert.equal(page.pageErrors[0].url, 'http://mock.local/errors?errors=1');
    assert.equal(page.pageErrors[0].name, 'Error');
    assert.ok(page.console.some((c) => c.type === 'log' && c.text.includes('QA console log')));
    assert.ok(page.console.some((c) => c.type === 'info' && c.text.includes('QA console info')));
    assert.ok(page.console.some((c) => c.type === 'warning' && c.text.includes('QA console warning')));
    assert.ok(page.console.some((c) => c.type === 'error' && c.text.includes('QA console error')));
    assert.ok(page.console.some((c) => c.type === 'error' && /Uncaught Error: QA uncaught boom/.test(c.text)));
    const errorLogs = page.logs.filter((l) => l.level === 'error');
    assert.ok(errorLogs.length >= 1, '应捕获 Log.entryAdded error（404 资源）');
    assert.ok(errorLogs.some((l) => l.source === 'network' && /Failed to load resource/.test(l.text)));
    const checks = page.errorChecks();
    assert.equal(checks.hasErrors, true);
    assert.equal(checks.consoleErrors.length >= 2, true);
    assert.equal(checks.logErrors.length >= 1, true);

    // 4) 导航错误
    await assert.rejects(() => page.navigate('http://mock.local/unreachable', { timeout: 2000 }), /ERR_CONNECTION_REFUSED/);
    assert.equal(await page.evaluate('1+1'), 2, '导航失败后页面仍可交互');

    // 5) 选择器/函数/请求/响应 超时
    await assert.rejects(() => page.waitForSelector('#never-exists', { timeout: 260, interval: 40 }), /waitForSelector 超时/);
    await assert.rejects(() => page.waitForFunction('false', { timeout: 260, interval: 40 }), /waitForFunction 超时/);
    await assert.rejects(() => page.waitForFunction('(() => { throw new Error("cond-boom") })()', { timeout: 1500 }), /cond-boom/);
    await assert.rejects(() => page.waitForRequest('/never-request', { timeout: 260 }), /waitForRequest 超时/);
    await assert.rejects(() => page.waitForResponse((r) => r.url.includes('/never-response'), { timeout: 260 }), /waitForResponse 超时/);

    // 6) 导航无 load：超时后恢复
    await assert.rejects(() => page.navigate('http://mock.local/never-load', { timeout: 340 }), /导航等待|超时/);
    await page.navigate('http://mock.local/recovered', { timeout: 4000 });
    await page.wait(120);
    assert.equal(page.url, 'http://mock.local/recovered');
    assert.equal(await page.evaluate('1+2'), 3);
  } finally {
    const info = await closePage(page, { timeout: 3000 });
    assert.equal(info.exited, true);
    assert.equal(info.profileRemoved, true);
  }
});

await runTest('Browser.close 无响应：兜底杀进程树 + 清理 profile/端口', async () => {
  const profileDir = path.join(OUT, 'profile-ignore-close');
  const page = await track(
    launchMock({
      profileDir,
      extraArgs: ['--mock-ignore-close'],
    }),
  );
  let pid = null;
  let port = null;
  let info = null;
  try {
    await page.navigate('http://mock.local/hang', { timeout: 3000 });
    pid = page.browser.pid;
    port = page.browser.port;
    const t0 = Date.now();
    info = await closePage(page, { timeout: 700 });
    const elapsed = Date.now() - t0;
    assert.equal(info.killed, true, '应走 taskkill 兜底');
    assert.equal(info.exited, true, '进程应已退出');
    assert.ok(elapsed >= 1000, `应经历等待/兜底流程（耗时 ${elapsed}ms）`);
    assert.equal(info.profileRemoved, true, 'profile 应被清理');
    assert.equal(existsSync(profileDir), false);
    assert.equal(await waitForExit(pid), true, '子进程应已退出');
    await assert.rejects(() => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(600) }), '端口应已释放');
  } finally {
    if (page && !page.closed) await page.close({ timeout: 500 });
  }
});

await runTest('CLI（--attach）：全动作流程、JSON summary、fail-on-error、accept-dialogs、错误路径、help', async () => {
  currentMock = await startMockBrowser({ port: 0 });
  const endpoint = currentMock.endpoint;
  try {
    // --- 成功路径：等待 → 动作 → eval → 整页截图 ---
    const cap = captureIo();
    const res = await runCli(
      [
        '--attach', endpoint,
        '--url', 'http://mock.local/cli?x=1',
        '--screenshot', path.join(OUT, 'cli-attach.png'),
        '--full-page',
        '--wait-selector', '#delayed',
        '--wait-function', '() => window.__ready === true',
        '--wait-request', '/mock.css',
        '--eval-before', '1+2',
        '--move', '150,110',
        '--click', '200,130',
        '--wheel', '0,120',
        '--click', '240,261',
        '--type', 'Hi',
        '--press', 'Enter',
        '--file-input', `#file=${FIXTURE}`,
        '--wait-after', '50',
        '--wait-after-function', "window.__mockStats.inputValue.length === 3",
        '--eval', 'window.__mockStats',
        '--eval', '() => window.__mockStats.inputValue',
        '--json',
      ],
      cap.io,
    );
    assert.equal(res.exitCode, 0, `CLI 应成功；stderr=${cap.err.join('\n')}`);
    const summary = JSON.parse(cap.out.join('\n'));
    assert.equal(summary.ok, true);
    assert.equal(summary.exitCode, 0);
    assert.equal(summary.title, 'Mock CDP Page', 'summary.title 应在关闭前采集');
    assert.equal(summary.finalUrl, 'http://mock.local/cli?x=1');
    assert.equal(summary.browser.owned, false);
    assert.equal(summary.cleanup.disconnected, true);
    assert.equal(summary.evalBefore[0].value, 3);
    assert.equal(summary.evals[0].value.targetClicks, 1);
    assert.equal(summary.evals[0].value.inputValue, 'Hi\n');
    assert.equal(summary.evals[0].value.files['#file'][0].name, 'classic-markers.png');
    assert.equal(summary.evals[1].value, 'Hi\n');
    assert.deepEqual(
      summary.actions.map((a) => a.type),
      ['move', 'click', 'wheel', 'click', 'type', 'press', 'file-input'],
    );
    assert.equal(summary.actions[4].text, 'Hi');
    assert.equal(summary.actions[6].names[0], 'classic-markers.png');
    assert.equal(summary.screenshot.width, 1440);
    assert.equal(summary.screenshot.height, 2200);
    assert.equal(pngMagic(path.join(OUT, 'cli-attach.png')), '89504e470d0a1a0a');
    assert.equal(summary.waits.find((w) => w.type === 'selector').selector, '#delayed');
    assert.ok(summary.waits.some((w) => w.type === 'function'));
    assert.ok(summary.waits.some((w) => w.type === 'request' && w.url.includes('/mock.css')));
    assert.ok(summary.waits.some((w) => w.type === 'after-wait' && w.ms === 50));
    const afterFn = summary.waits.find((w) => w.type === 'after-function');
    assert.ok(afterFn, '应有 after-function 等待');
    assert.equal(afterFn.value, true);
    assert.ok(summary.console.some((c) => c.type === 'log' && c.text.includes('QA interaction page ready')));
    assert.equal(summary.pageErrors.length, 0);
    assert.ok(summary.network.requestCount >= 2);
    assert.equal(summary.network.failedRequests.length, 0);
    // mock 仍存活（--attach 不应关闭外部浏览器）
    const ver = await (await fetch(`${endpoint}/json/version`)).json();
    assert.match(ver.Browser, /MockCDP/);

    // --- --fail-on-error：退出码 3 ---
    const capE = captureIo();
    const resE = await runCli(
      ['--attach', endpoint, '--url', 'http://mock.local/errors?errors=1', '--wait', '650', '--fail-on-error', '--json'],
      capE.io,
    );
    assert.equal(resE.exitCode, 3, `应因页面错误退出 3；stderr=${capE.err.join('\n')}`);
    const sumE = JSON.parse(capE.out.join('\n'));
    assert.equal(sumE.ok, true);
    assert.equal(sumE.failedByErrors, true);
    assert.equal(sumE.errorChecks.hasErrors, true);
    assert.equal(sumE.pageErrors.length, 2);
    assert.ok(sumE.console.some((c) => c.type === 'error'));
    assert.ok(sumE.logs.some((l) => l.level === 'error'));
    assert.equal(sumE.cleanup.disconnected, true);

    // --- --accept-dialogs：对话框自动接受 ---
    const capD = captureIo();
    const resD = await runCli(
      ['--attach', endpoint, '--url', 'http://mock.local/dialog?dialog=1', '--wait', '550', '--accept-dialogs', '--eval', 'window.__mockStats', '--json'],
      capD.io,
    );
    assert.equal(resD.exitCode, 0, `对话框 CLI 应成功；stderr=${capD.err.join('\n')}`);
    const sumD = JSON.parse(capD.out.join('\n'));
    assert.equal(sumD.dialogs.length, 1);
    assert.equal(sumD.dialogs[0].autoHandled, 'accept');
    assert.equal(sumD.evals[0].value.dialogAccepted, true);

    // --- --file-input 文件不存在：退出码 1，错误信息明确 ---
    const capF = captureIo();
    const resF = await runCli(
      ['--attach', endpoint, '--url', 'http://mock.local/x', '--file-input', `#file=${path.join(OUT, 'no-such-file.png')}`, '--json'],
      capF.io,
    );
    assert.equal(resF.exitCode, 1);
    const sumF = JSON.parse(capF.out.join('\n'));
    assert.equal(sumF.ok, false);
    assert.match(sumF.error.message, /文件不存在/);
    assert.equal(sumF.cleanup.disconnected, true);

    // --- 参数错误 / 缺少 URL / help ---
    const capA = captureIo();
    const resA = await runCli(['--json', '--bogus'], capA.io);
    assert.equal(resA.exitCode, 2);
    assert.equal(JSON.parse(capA.out.join('\n')).exitCode, 2);

    const capM = captureIo();
    const resM = await runCli(['--json'], capM.io);
    assert.equal(resM.exitCode, 2);
    assert.match(JSON.parse(capM.out.join('\n')).error.message, /需要 --url/);

    const capH = captureIo();
    const resH = await runCli(['--help'], capH.io);
    assert.equal(resH.exitCode, 0);
    const helpText = capH.out.join('\n');
    assert.match(helpText, /qa\/cdp\.mjs/);
    assert.match(helpText, /--screenshot/);
    assert.match(helpText, /--attach/);

    // --- 人类可读输出 ---
    const capHuman = captureIo();
    const resHuman = await runCli(
      ['--attach', endpoint, '--url', 'http://mock.local/human', '--wait', '180', '--screenshot', path.join(OUT, 'cli-human.png')],
      capHuman.io,
    );
    assert.equal(resHuman.exitCode, 0, `human CLI 应成功；stderr=${capHuman.err.join('\n')}`);
    const humanText = capHuman.out.join('\n');
    assert.match(humanText, /title: Mock CDP Page/);
    assert.match(humanText, /console \(1\)/);
    assert.match(humanText, /cleanup: attached/);
    assert.match(humanText, /screenshot:/);
    assert.ok(existsSync(path.join(OUT, 'cli-human.png')));
  } finally {
    if (currentMock) {
      await currentMock.stop();
      currentMock = null;
    }
  }
});

await runTest('smoke.mjs（--attach mock）：初始截图/页面信息/安全选点/鼠标滚轮探测/console/退出码', async () => {
  currentMock = await startMockBrowser({ port: 0 });
  try {
    const cap = captureIo();
    const res = await runSmoke(
      ['--attach', currentMock.endpoint, '--url', 'http://mock.local/smoke', '--name', 'selftest-smoke', '--out-dir', OUT, '--wait', '200', '--json'],
      cap.io,
    );
    assert.equal(res.exitCode, 0, `smoke 应成功；stderr=${cap.err.join('\n')}`);
    const report = JSON.parse(cap.out.join('\n'));
    assert.equal(report.ok, true);
    assert.equal(report.exitCode, 0);
    assert.equal(report.mouse.tested, true);
    assert.equal(report.mouse.ok, true);
    assert.equal(report.mouse.pointMethod, 'grid');
    assert.equal(report.mouse.pointTarget, 'div#app');
    assert.equal(report.mouse.clickAttempted, true);
    assert.equal(report.mouse.counts.mousedown, 1);
    assert.equal(report.mouse.counts.mouseup, 1);
    assert.equal(report.mouse.counts.click, 1);
    assert.equal(report.mouse.counts.wheel, 2);
    assert.ok(report.mouse.counts.mousemove >= 2, '应收到多步 mousemove');
    assert.equal(report.pageInfo.canvasCount, 0);
    assert.equal(report.pageInfo.buttonCount, 0);
    assert.equal(report.pageInfo.inputCount, 2);
    assert.equal(report.console.length, 1);
    assert.match(report.console[0].text, /QA interaction page ready/);
    assert.equal(report.pageErrors.length, 0);
    assert.equal(report.cleanup.disconnected, true);
    assert.ok(existsSync(report.screenshot.path), '初始截图应存在');
    assert.equal(pngMagic(report.screenshot.path), '89504e470d0a1a0a');
    assert.ok(existsSync(report.reportPath), 'JSON 报告应存在');

    // 错误页：--fail-on-error → 退出码 3；鼠标测试仍完成
    const capE = captureIo();
    const resE = await runSmoke(
      ['--attach', currentMock.endpoint, '--url', 'http://mock.local/errors?errors=1', '--name', 'selftest-smoke-errors', '--out-dir', OUT, '--wait', '650', '--fail-on-error', '--json'],
      capE.io,
    );
    assert.equal(resE.exitCode, 3, `错误页应退出 3；stderr=${capE.err.join('\n')}`);
    const repE = JSON.parse(capE.out.join('\n'));
    assert.equal(repE.failedByErrors, true);
    assert.equal(repE.pageErrors.length, 2);
    assert.equal(repE.console.filter((c) => c.type === 'error').length >= 2, true);
    assert.equal(repE.mouse.ok, true, '错误页上鼠标测试仍应通过');
    assert.equal(repE.errorChecks.hasErrors, true);

    // 人类可读输出
    const capH = captureIo();
    const resH = await runSmoke(
      ['--attach', currentMock.endpoint, '--url', 'http://mock.local/smoke-human', '--name', 'selftest-smoke-human', '--out-dir', OUT, '--wait', '150'],
      capH.io,
    );
    assert.equal(resH.exitCode, 0, `human smoke 应成功；stderr=${capH.err.join('\n')}`);
    const txt = capH.out.join('\n');
    assert.match(txt, /mouse: OK/);
    assert.match(txt, /screenshot:/);
    assert.match(txt, /report:/);
    assert.match(txt, /console \(1\)/);
  } finally {
    if (currentMock) {
      await currentMock.stop();
      currentMock = null;
    }
  }
});

await runTest('fixtures manifest/sha256 与测试页文件完整性', async () => {
  const manifestPath = path.join(QA_DIR, 'fixtures', 'manifest.json');
  assert.ok(existsSync(manifestPath), '缺少 qa/fixtures/manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expected = ['classic-markers.png', 'classic-overlay-markers.png', 'legacy-64x32.png', 'slim-markers.png'];
  for (const name of expected) {
    const info = manifest.fixtures[name];
    assert.ok(info, `manifest 缺少 ${name}`);
    const file = path.join(QA_DIR, 'fixtures', name);
    assert.ok(existsSync(file), `缺少 ${file}`);
    assert.equal(sha256File(file), info.sha256, `${name} sha256 不一致`);
    assert.ok(existsSync(path.join(QA_DIR, 'fixtures', info.preview)), `缺少预览 ${info.preview}`);
    assert.deepEqual([info.width, info.height], [name === 'legacy-64x32.png' ? 64 : 64, name === 'legacy-64x32.png' ? 32 : 64]);
  }
  assert.equal(manifest.fixtures['classic-markers.png'].stats.baseFaces, 36);
  assert.equal(manifest.fixtures['slim-markers.png'].stats.baseFaces, 36);
  assert.equal(manifest.fixtures['legacy-64x32.png'].stats.baseFaces, 24);
  assert.equal(manifest.fixtures['classic-overlay-markers.png'].stats.overlayPixels > 0, true);
  assert.equal(manifest.fixtures['classic-markers.png'].stats.overlayPixels, 0);
  assert.equal(manifest.layouts.classic.parts.length, 6);
  assert.equal(manifest.layouts.slim.parts.find((p) => p.part === 'right_arm').box.w, 3);
  assert.equal(manifest.layouts.legacy64x32.parts.length, 4);

  for (const f of ['webgl.html', 'webgl.js', 'interaction.html', 'interaction.js']) {
    assert.ok(existsSync(path.join(QA_DIR, 'testpages', f)), `缺少测试页 ${f}`);
  }
  // 仅断言源码/测试页/文档等核心交付物；out/ 下产物可清理，不作为自测前置条件
  for (const f of [
    'cdp.mjs',
    'smoke.mjs',
    'webgl-check.mjs',
    'real-check.mjs',
    'make-fixtures.py',
    'README.md',
    'fixtures/README.md',
    'tests/mock-browser.mjs',
  ]) {
    assert.ok(existsSync(path.join(QA_DIR, f)), `缺少 qa/${f}`);
  }
});

// ===========================================================================
// 汇总
// ===========================================================================

for (const page of [...activePages]) {
  try {
    await page.close({ timeout: 800 });
  } catch {
    /* ignore */
  }
}
if (currentMock) {
  try {
    await currentMock.stop();
  } catch {
    /* ignore */
  }
}

const failed = results.filter((r) => !r.ok);
const report = {
  harness: 'qa/selftest.mjs',
  version: VERSION,
  startedAt: new Date().toISOString(),
  mode: 'mock-cdp (qa/tests/mock-browser.mjs) — 不验证真实 Chrome/WebGL',
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  results,
};
mkdirSync(path.dirname(REPORT), { recursive: true });
writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log('');
console.log(`自测完成：${report.passed}/${report.total} 通过，${report.failed} 失败；报告：${REPORT}`);
if (failed.length) {
  for (const f of failed) console.error(`  ✖ ${f.name}`);
  process.exitCode = 1;
} else {
  console.log('提示：以上为 mock CDP 协议/CLI/进程清理自测；真实 Chrome 与 WebGL 需运行 qa/smoke.mjs 与 qa/webgl-check.mjs（见 qa/README.md）。');
}
