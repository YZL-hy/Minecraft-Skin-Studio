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
const px = (x, y) => page.evaluate(`window.__skinStudio.getPixel(${x}, ${y})`);
async function waitReady() { await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true); await page.wait(350); }
async function openDialog() { await page.clickSelector('#loadBtn'); await page.waitForSelector('#loadDialog[open]'); await page.wait(220); }
async function fill(sel, text) {
  await page.clickSelector(sel);
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value=''; el.focus(); })()`);
  await page.type(text);
}

try {
  await page.navigate(APP);
  await waitReady();

  // ---- PlayerDB fallback in file mode ----
  await openDialog();
  await page.clickSelector('.source-tab[data-source="official"]');
  await fill('#officialInput', 'Notch');
  await page.clickSelector('#officialSubmit');
  try {
    await page.waitForFunction(`(() => { const s = window.__skinStudio; return s.getState().source.kind === 'official' && !document.querySelector('#loadDialog[open]'); })()`, { timeout: 30000 });
    await page.wait(700);
    out.playerdb = { state: await state(), toasts: await page.evaluate("Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)") };
    await page.screenshot({ path: path.join(SHOTS, 'probe6-playerdb-notch.png') });
  } catch (err) {
    out.playerdb = { error: await page.evaluate("document.querySelector('#officialError')?.textContent || ''"), state: await state() };
    await page.screenshot({ path: path.join(SHOTS, 'probe6-playerdb-error.png') });
    await page.clickSelector('#loadClose');
    await page.wait(150);
  }

  // ---- alpha overlay + eyedropper + eraser ----
  await page.evaluate("window.__skinStudio.loadDemoSkin(); window.__skinStudio.setLayer('overlay'); window.__skinStudio.setColor('#00FFFF', 0.5);");
  await page.wait(500);
  out.alphaPick = await page.evaluate('window.__skinStudio.pickAt(1040,400,"overlay")');
  await page.mouseMove(1040, 400);
  await page.wait(120);
  await page.mouseDown({ x: 1040, y: 400, button: 'left' });
  await page.mouseUp({ x: 1040, y: 400, button: 'left' });
  await page.wait(400);
  out.alphaPaint = { px: await px(40, 14), state: await state() };
  await page.evaluate("window.__skinStudio.setTool('eyedropper'); window.__skinStudio.setColor('#000000');");
  await page.wait(100);
  await page.mouseMove(1040, 400);
  await page.mouseDown({ x: 1040, y: 400, button: 'left' });
  await page.mouseUp({ x: 1040, y: 400, button: 'left' });
  await page.wait(300);
  out.eyedrop = { state: await state(), px: await px(40, 14) };
  await page.evaluate("window.__skinStudio.setTool('eraser');");
  await page.mouseMove(1040, 400);
  await page.mouseDown({ x: 1040, y: 400, button: 'left' });
  await page.mouseUp({ x: 1040, y: 400, button: 'left' });
  await page.wait(350);
  out.eraseOverlay = { px: await px(40, 14), undo: (await state()).undo };

  // ---- 2D ctrl+wheel zoom + reset dblclick in 3D ----
  await page.clickSelector('#layerSwitch [data-layer="base"]');
  await page.wait(200);
  const v2 = await page.evaluate('window.__skinStudio.getView2D()');
  await page.wheel(v2.rect.left + v2.rect.width / 2, v2.rect.top + v2.rect.height / 2, { deltaY: -180, modifiers: 2 });
  await page.wait(300);
  out.ctrlWheel = await state();
  await page.clickSelector('#zoomFitBtn');
  await page.wait(150);
  // rotate then double-click reset
  await page.mouseMove(1200, 600);
  await page.mouseDown({ x: 1200, y: 600, button: 'right' });
  await page.mouseMove(1100, 620, { steps: 5 });
  await page.mouseUp({ x: 1100, y: 620, button: 'right' });
  await page.wait(250);
  out.beforeReset = await page.evaluate('window.__skinStudio.getState().view3d');
  await page.click(1050, 450, { clickCount: 2 });
  await page.wait(300);
  out.afterDblReset = await page.evaluate('window.__skinStudio.getState().view3d');

  // ---- local errors: non-PNG and wrong-size PNG ----
  await openDialog();
  await page.clickSelector('.source-tab[data-source="local"]');
  await page.wait(150);
  await page.setFileInput('#fileInput', [path.join(ROOT, 'MC皮肤工坊', '使用说明.md')]);
  await page.wait(500);
  out.nonPngError = await page.evaluate("document.querySelector('#localError').textContent");
  await page.screenshot({ path: path.join(SHOTS, 'probe6-local-error.png') });
  await page.setFileInput('#fileInput', [path.join(ROOT, 'design', 'demo-turnaround.png')]);
  await page.wait(800);
  out.bigPngError = await page.evaluate("document.querySelector('#localError').textContent");
  await page.clickSelector('#loadClose');
  await page.wait(150);

  // ---- unused area click toast ----
  await page.evaluate('window.__skinStudio.loadDemoSkin();');
  await page.wait(400);
  const v2b = await page.evaluate('window.__skinStudio.getView2D()');
  const ux = v2b.rect.left + v2b.offsetX + 2.5 * v2b.scale;
  const uy = v2b.rect.top + v2b.offsetY + 2.5 * v2b.scale;
  await page.click(ux, uy);
  await page.wait(350);
  out.unusedClick = { toasts: await page.evaluate("Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)"), undo: (await state()).undo };

  // ---- local upload via dialog works after errors ----
  await openDialog();
  await page.clickSelector('.source-tab[data-source="local"]');
  await page.setFileInput('#fileInput', [path.join(ROOT, 'qa', 'fixtures', 'slim-markers.png')]);
  await page.wait(900);
  out.localAfterError = await state();

  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error('FAILED', e);
  try { await page.screenshot({ path: path.join(SHOTS, 'probe6-failure.png') }); } catch {}
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe6-results.json'), JSON.stringify(out, null, 2));
  await page.close();
}
