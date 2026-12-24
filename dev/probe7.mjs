import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const SHOTS = path.join(ROOT, 'dev', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const page = await launch({ viewport: '1440x900' });
const out = {};
const state = () => page.evaluate('window.__skinStudio.getState()');
const pixels = () => page.evaluate('window.__skinStudio.getPixels()');
const px = (x, y) => page.evaluate(`window.__skinStudio.getPixel(${x}, ${y})`);
async function waitReady() { await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true); await page.wait(350); }
async function loadFixture(name) {
  await page.setFileInput('#fileInput', [path.join(ROOT, 'qa', 'fixtures', name)]);
  await page.waitForFunction(`(() => { const s = window.__skinStudio.getState(); return s.source.kind === 'local' && s.source.name === ${JSON.stringify(name.replace(/\.png$/, ''))}; })()`, { timeout: 10000 });
  await page.wait(500);
}
async function openArm() { await page.clickSelector('#armLayoutBtn'); await page.wait(180); }
async function closeArm() { await page.evaluate("document.querySelector('#armPopoverClose').click()"); await page.wait(100); }
async function undo() { await page.press('z', { modifiers: 2 }); await page.wait(450); }
async function redo() { await page.press('y', { modifiers: 2 }); await page.wait(450); }
async function paint3DAt(x, y) {
  await page.mouseMove(x, y);
  await page.wait(100);
  await page.mouseDown({ x, y, button: 'left' });
  await page.mouseUp({ x, y, button: 'left' });
  await page.wait(400);
}

try {
  await page.navigate(APP);
  await waitReady();

  // ---------- A. model switch must not be undone by pixel undo ----------
  await page.evaluate("window.__skinStudio.setColor('#FF0033')");
  await paint3DAt(1060, 450);
  out.A_start = { state: await state(), px: await px(22, 22) };
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(450);
  out.A_afterSwitch = { state: await state(), px: await px(22, 22), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await page.evaluate("document.querySelector('#view3dCanvas').focus()");
  await undo();
  out.A_afterUndo = { state: await state(), px: await px(22, 22), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await redo();
  out.A_afterRedo = { state: await state(), px: await px(22, 22), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };

  // ---------- B. auto convert undo restores model + layout ----------
  await page.clickSelector('#modelSwitch [data-model="classic"]');
  await page.wait(350);
  await page.evaluate("window.__skinStudio.setColor('#00AA55')");
  await paint3DAt(1040, 500);
  out.B_start = { state: await state(), undo: (await state()).undo };
  await openArm();
  await page.evaluate("document.querySelector('#autoConvertToggle').click()");
  await page.wait(100);
  await closeArm();
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(500);
  out.B_autoSlim = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await undo();
  out.B_undo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await redo();
  out.B_redo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };

  // turn auto off for subsequent tests
  await openArm();
  await page.evaluate("document.querySelector('#autoConvertToggle').click()");
  await page.wait(100);
  await closeArm();

  // ---------- C. manual conversion undo leaves model alone ----------
  await loadFixture('classic-markers.png');
  out.C_loaded = { state: await state() };
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(400);
  await openArm();
  await page.wait(120);
  await page.screenshot({ path: path.join(SHOTS, 'probe7-arm-mismatch.png') });
  out.C_mismatch = { state: await state(), markVisible: await page.evaluate("!document.querySelector('#armMarkBtn').hidden") };
  await page.clickSelector('#armPopover [data-arm-target="slim"]');
  await page.wait(500);
  out.C_converted = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await page.evaluate("document.querySelector('#view3dCanvas').focus()");
  await undo();
  out.C_undo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await redo();
  out.C_redo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };

  // ---------- D. mark layout only (non-destructive) ----------
  await loadFixture('classic-markers.png');
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(400);
  const beforeMark = await pixels();
  await openArm();
  await page.wait(100);
  out.D_before = { arm: await page.evaluate('window.__skinStudio.getArmStatus()'), markVisible: await page.evaluate("!document.querySelector('#armMarkBtn').hidden") };
  await page.clickSelector('#armMarkBtn');
  await page.wait(500);
  const afterMark = await pixels();
  let markDiff = 0;
  for (let i = 0; i < beforeMark.length; i++) if (beforeMark[i] !== afterMark[i]) markDiff++;
  out.D_after = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()'), pixelDiff: markDiff, markVisible: await page.evaluate("!document.querySelector('#armMarkBtn').hidden") };
  await undo();
  out.D_undo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await redo();
  out.D_redo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };

  // ---------- E. local slim heuristic ----------
  await loadFixture('slim-markers.png');
  out.E_slimLocal = { state: await state(), toast: await page.evaluate("Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)"), p_46_57: await px(46, 57), p_54_25: await px(54, 25) };
  await loadFixture('classic-markers.png');
  out.E_classicLocal = { state: await state(), toast: await page.evaluate("Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)") };
  await loadFixture('legacy-64x32.png');
  out.E_legacyLocal = { state: await state(), toast: await page.evaluate("Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)") };

  // ---------- F. PlayerDB Dream metadata slim (file mode) ----------
  await page.clickSelector('#loadBtn');
  await page.waitForSelector('#loadDialog[open]');
  await page.wait(200);
  await page.clickSelector('.source-tab[data-source="official"]');
  await page.clickSelector('#officialInput');
  await page.evaluate("(() => { const el=document.querySelector('#officialInput'); el.value=''; el.focus(); })()");
  await page.type('Dream');
  await page.clickSelector('#officialSubmit');
  try {
    await page.waitForFunction("(() => { const s=window.__skinStudio; return s.getState().source.kind === 'official' && s.getState().source.name === 'Dream' && !document.querySelector('#loadDialog[open]'); })()", { timeout: 30000 });
    await page.wait(700);
    out.F_playerdbDream = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()'), toast: await page.evaluate("Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)") };
  } catch (err) {
    out.F_playerdbDream = { error: await page.evaluate("document.querySelector('#officialError')?.textContent || ''"), state: await state() };
    await page.clickSelector('#loadClose');
  }

  // ---------- G. non-PNG file dropped while on official tab switches to local error ----------
  await page.evaluate("window.__skinStudio.loadDemoSkin();");
  await page.wait(400);
  await page.clickSelector('#loadBtn');
  await page.waitForSelector('#loadDialog[open]');
  await page.wait(200);
  await page.clickSelector('.source-tab[data-source="official"]');
  await page.setFileInput('#fileInput', [path.join(ROOT, 'MC皮肤工坊', '使用说明.md')]);
  await page.wait(700);
  out.G_dropError = await page.evaluate(`({
    activeTab: document.querySelector('.source-tab.active')?.dataset.source,
    localVisible: document.querySelector('.source-panel[data-panel="local"]')?.classList.contains('active'),
    localError: document.querySelector('#localError')?.textContent,
    localErrorHidden: document.querySelector('#localError')?.hidden,
    state: window.__skinStudio.getState().source.kind
  })`);
  await page.clickSelector('#loadClose');
  await page.wait(200);

  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error('FAILED', e);
  try { await page.screenshot({ path: path.join(SHOTS, 'probe7-failure.png') }); } catch {}
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe7-results.json'), JSON.stringify(out, null, 2));
  await page.close();
}
