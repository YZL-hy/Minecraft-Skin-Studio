#!/usr/bin/env node
/**
 * GitHub Pages 在线预览验收（真实 Chrome + 网络；不属于核心 73 项离线套件）。
 *
 * 验证内容：
 *   1. 打开 Pages 根地址并跟随根 index.html 的跳转；
 *   2. 进入成品编辑器，确认应用 ready；
 *   3. 通过“加载皮肤 → 官网 → Notch”实际走一遍静态托管下的 PlayerDB 回退；
 *   4. 保存加载后的截图与 JSON 结果到 qa/out/pages/。
 *
 * 用法（在仓库根目录）：
 *   node qa/pages-online-check.mjs
 *   PAGES_URL="https://yzl-hy.github.io/Minecraft-Skin-Studio/" node qa/pages-online-check.mjs
 *
 * 说明：静态托管的根路径会返回 404（/api/health、/favicon.ico）用于探测本地启动器，
 * 这是预期行为；本脚本只检查应用本身是否加载成功与官网 PlayerDB 回退是否可用。
 * LittleSkin 在静态托管下按设计不可用，需本地启动器。
 */
import { launch } from './cdp.mjs';
import fs from 'node:fs';
import path from 'node:path';

const target = process.env.PAGES_URL || 'https://yzl-hy.github.io/Minecraft-Skin-Studio/';
const player = process.env.PAGES_PLAYER || 'Notch';
const outDir = path.resolve('qa/out/pages');
fs.mkdirSync(outDir, { recursive: true });

const page = await launch({ viewport: '1440x900', timeout: 45000 });
let result;
let failed = false;
try {
  await page.navigate(target);
  await page.waitForFunction('window.__skinStudio && window.__skinStudio.ready === true', { timeout: 30000 });

  const evalSource = `(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const readErr = () => {
      const e = document.getElementById('officialError');
      return e && !e.hidden ? (e.textContent || '').trim() : '';
    };
    document.getElementById('loadBtn').click();
    await sleep(500);
    const input = document.getElementById('officialInput');
    if (!input) return { ok: false, stage: 'input', error: 'officialInput missing' };
    input.value = ${JSON.stringify(player)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('officialSubmit').click();
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const s = window.__skinStudio.getState();
      const err = readErr();
      if (s.source && s.source.kind === 'official' && s.loaded) {
        return { ok: true, apiMode: s.apiMode, source: s.source, model: s.model, loaded: s.loaded, skinName: s.skinName, modal: s.modal, error: null };
      }
      if (err) return { ok: false, stage: 'request', error: err, apiMode: s.apiMode, source: s.source };
    }
    const s = window.__skinStudio.getState();
    return { ok: false, stage: 'timeout', error: readErr() || 'timeout', apiMode: s.apiMode, source: s.source };
  })()`;

  result = await page.evaluate(evalSource, { timeout: 60000 });
  result.finalUrl = await page.evaluate('location.href');
  result.title = await page.title();
  await new Promise(r => setTimeout(r, 700));
  const shot = await page.screenshot({ path: path.join(outDir, 'pages-online-official.png') });
  // 记录仓库相对路径，避免在公开 QA 证据里写入本机绝对路径。
  result.screenshot = { path: 'qa/out/pages/pages-online-official.png', bytes: shot.bytes, width: shot.width, height: shot.height };
  failed = !result.ok;
} finally {
  await page.close();
}

const reportPath = path.join(outDir, 'pages-online-check.json');
fs.writeFileSync(reportPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(result, null, 2));
console.log(`report: ${reportPath}`);
if (failed) {
  console.error('Pages 在线回退验收未通过。');
  process.exitCode = 1;
}
