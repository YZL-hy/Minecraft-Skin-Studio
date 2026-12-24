import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const SHOTS = path.join(ROOT, 'dev', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = {};
const log = (...a) => console.log(...a);

const page = await launch({ viewport: '1440x900', timeout: 30000 });
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (e) => { if (e.type === 'error') errors.push('console: ' + e.text); });

try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(500);
  results.initial = await page.evaluate('window.__skinStudio.getState()');
  await page.screenshot({ path: path.join(SHOTS, 'probe-01-initial.png') });

  // ---- 3D picking sanity ----
  results.picks = await page.evaluate(`(() => {
    const s = window.__skinStudio;
    return [[1060,380],[1060,450],[1000,450],[1060,600]].map(([x,y]) => ({x,y,base:s.pickAt(x,y,'base'), overlay:s.pickAt(x,y,'overlay')}));
  })()`);
  log('picks', JSON.stringify(results.picks));

  // ---- overlay mode + hover pulse screenshots ----
  await page.clickSelector('#layerSwitch [data-layer="overlay"]');
  await page.wait(250);
  await page.mouseMove(1040, 400);
  await page.wait(250);
  results.overlayHover = await page.evaluate('window.__skinStudio.getState()');
  await page.screenshot({ path: path.join(SHOTS, 'probe-02-overlay-a.png') });
  await page.wait(1000);
  await page.screenshot({ path: path.join(SHOTS, 'probe-03-overlay-b.png') });

  // ---- base mode + overlay hidden / shown ----
  await page.clickSelector('#layerSwitch [data-layer="base"]');
  await page.wait(250);
  await page.mouseMove(1300, 780);
  await page.wait(200);
  results.baseMode = await page.evaluate('window.__skinStudio.getState()');
  await page.screenshot({ path: path.join(SHOTS, 'probe-04-base-hidden.png') });
  await page.clickSelector('#overlaySwitchWrap');
  await page.wait(300);
  results.baseShowOverlay = await page.evaluate('window.__skinStudio.getState()');
  await page.screenshot({ path: path.join(SHOTS, 'probe-05-base-show-overlay.png') });
  await page.clickSelector('#overlaySwitchWrap');
  await page.wait(200);

  // ---- 3D drag painting on base body ----
  await page.mouseMove(1060, 430);
  await page.wait(120);
  results.pickDragStart = await page.evaluate('window.__skinStudio.pickAt(1060,430,"base")');
  await page.evaluate("window.__skinStudio.setColor('#FF0033')");
  const before = await page.evaluate('window.__skinStudio.getPixels()');
  await page.mouseMove(1060, 430);
  await page.mouseDown({ x: 1060, y: 430, button: 'left' });
  await page.mouseMove(1060, 500, { steps: 8 });
  await page.wait(80);
  await page.mouseMove(1060, 460, { steps: 4 });
  await page.mouseUp({ x: 1060, y: 460, button: 'left' });
  await page.wait(450);
  const after = await page.evaluate('window.__skinStudio.getPixels()');
  const changed = [];
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== after[i] || before[i+1] !== after[i+1] || before[i+2] !== after[i+2] || before[i+3] !== after[i+3]) {
      changed.push({ x: (i / 4) % 64, y: Math.floor((i / 4) / 64), rgb: [after[i], after[i+1], after[i+2], after[i+3]] });
    }
  }
  results.dragPaint = { changedCount: changed.length, changed: changed.slice(0, 30), state: await page.evaluate('window.__skinStudio.getState()') };
  log('drag changed', changed.length, changed.slice(0, 12));
  await page.screenshot({ path: path.join(SHOTS, 'probe-06-drag-painted.png') });

  // ---- undo / redo ----
  await page.press('z', { modifiers: 2 }); // ctrl+z
  await page.wait(350);
  results.afterUndo = await page.evaluate(`({state: window.__skinStudio.getState(), px: window.__skinStudio.getPixel(22,22), diffFromBefore: (() => { const p = window.__skinStudio.getPixels(); let n=0; for(let i=0;i<p.length;i+=4){ if(p[i]!==${JSON.stringify(before)}[i] || p[i+1]!==${JSON.stringify(before)}[i+1] || p[i+2]!==${JSON.stringify(before)}[i+2] || p[i+3]!==${JSON.stringify(before)}[i+3]) n++; } return n; })()})`);
  await page.press('y', { modifiers: 2 }); // ctrl+y
  await page.wait(350);
  results.afterRedo = await page.evaluate('window.__skinStudio.getState()');

  // ---- 2D paint + auto layer ----
  await page.evaluate("window.__skinStudio.setLayer('base')");
  const view2 = await page.evaluate('window.__skinStudio.getView2D()');
  const sx = view2.rect.left + view2.offsetX + (10 + 0.5) * view2.scale;
  const sy = view2.rect.top + view2.offsetY + (11 + 0.5) * view2.scale;
  results.texel10 = await page.evaluate(`(() => { const r = document.querySelector('#textureCanvas').getBoundingClientRect(); return {x:${sx}, y:${sy}}; })()`);
  await page.evaluate("window.__skinStudio.setColor('#00AAFF')");
  await page.mouseMove(sx, sy);
  await page.wait(150);
  await page.screenshot({ path: path.join(SHOTS, 'probe-07-2d-hover.png') });
  await page.mouseDown({ x: sx, y: sy, button: 'left' });
  await page.mouseMove(sx + 3 * view2.scale, sy + 2 * view2.scale, { steps: 5 });
  await page.mouseUp({ x: sx + 3 * view2.scale, y: sy + 2 * view2.scale, button: 'left' });
  await page.wait(300);
  results.paint2d = await page.evaluate(`({state: window.__skinStudio.getState(), pts: [[10,11],[11,11],[12,11],[13,11],[10,12],[11,13]].map(([x,y])=>({x,y,p:window.__skinStudio.getPixel(x,y)}))})`);
  await page.screenshot({ path: path.join(SHOTS, 'probe-08-2d-painted.png') });

  // ---- mirror body: right arm front ----
  await page.clickSelector('#layerSwitch [data-layer="base"]');
  await page.evaluate("window.__skinStudio.setTool('brush'); window.__skinStudio.setColor('#0000FF'); window.__skinStudio.setMirror('body');");
  const beforeMirror = await page.evaluate('window.__skinStudio.getPixels()');
  await page.mouseMove(1000, 450);
  await page.wait(100);
  results.armPick = await page.evaluate('window.__skinStudio.pickAt(1000,450,"base")');
  await page.mouseDown({ x: 1000, y: 450, button: 'left' });
  await page.mouseUp({ x: 1000, y: 450, button: 'left' });
  await page.wait(300);
  const afterMirror = await page.evaluate('window.__skinStudio.getPixels()');
  const mirrorChanged = [];
  for (let i = 0; i < beforeMirror.length; i += 4) {
    if (beforeMirror[i] !== afterMirror[i] || beforeMirror[i+1] !== afterMirror[i+1] || beforeMirror[i+2] !== afterMirror[i+2] || beforeMirror[i+3] !== afterMirror[i+3]) {
      mirrorChanged.push({ x: (i/4)%64, y: Math.floor((i/4)/64), rgb: [afterMirror[i], afterMirror[i+1], afterMirror[i+2], afterMirror[i+3]] });
    }
  }
  results.mirrorBody = { pick: results.armPick, changed: mirrorChanged };
  log('mirror changed', mirrorChanged);
  await page.evaluate("window.__skinStudio.setMirror('off')");
  await page.screenshot({ path: path.join(SHOTS, 'probe-09-mirror.png') });

  // ---- model switch to slim ----
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(500);
  results.slim = await page.evaluate('({state: window.__skinStudio.getState(), info: window.__skinStudio.getSceneInfo(), pick: window.__skinStudio.pickAt(1060,450,"base")})');
  await page.mouseMove(1300, 760);
  await page.wait(200);
  await page.screenshot({ path: path.join(SHOTS, 'probe-10-slim-base.png') });
  await page.clickSelector('#layerSwitch [data-layer="overlay"]');
  await page.mouseMove(1040, 400);
  await page.wait(450);
  results.slimOverlay = await page.evaluate('window.__skinStudio.getState()');
  await page.screenshot({ path: path.join(SHOTS, 'probe-11-slim-overlay.png') });

  // ---- convert arms to slim ----
  await page.clickSelector('#armLayoutBtn');
  await page.wait(250);
  await page.screenshot({ path: path.join(SHOTS, 'probe-12-arm-popover.png') });
  const beforeConvert = await page.evaluate('window.__skinStudio.getPixels()');
  await page.clickSelector('#armPopover [data-arm-target="slim"]');
  await page.wait(500);
  const afterConvert = await page.evaluate('window.__skinStudio.getPixels()');
  let convertDiff = 0;
  for (let i = 0; i < beforeConvert.length; i += 4) if (beforeConvert[i] !== afterConvert[i] || beforeConvert[i+1] !== afterConvert[i+1] || beforeConvert[i+2] !== afterConvert[i+2] || beforeConvert[i+3] !== afterConvert[i+3]) convertDiff++;
  results.convertArms = { diff: convertDiff, state: await page.evaluate('window.__skinStudio.getState()'), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await page.screenshot({ path: path.join(SHOTS, 'probe-13-slim-converted.png') });

  // ---- rotate / zoom ----
  const v3before = await page.evaluate('window.__skinStudio.getView3D()');
  await page.mouseMove(1180, 560);
  await page.mouseDown({ x: 1180, y: 560, button: 'right' });
  await page.mouseMove(1090, 600, { steps: 6 });
  await page.mouseUp({ x: 1090, y: 600, button: 'right' });
  await page.wheel(1180, 560, { deltaY: -240 });
  await page.wait(350);
  const v3after = await page.evaluate('window.__skinStudio.getView3D()');
  results.camera = { before: v3before, after: v3after };
  await page.screenshot({ path: path.join(SHOTS, 'probe-14-rotated.png') });

  // ---- keyboard shortcuts ----
  await page.press('e');
  await page.wait(100);
  await page.press('b');
  await page.wait(100);
  results.keyboard = await page.evaluate('window.__skinStudio.getState().tool');

  // ---- local file loading ----
  await page.clickSelector('#loadBtn');
  await page.wait(250);
  await page.clickSelector('.source-tab[data-source="local"]');
  await page.wait(200);
  await page.setFileInput('#fileInput', [path.join(ROOT, 'qa', 'fixtures', 'classic-markers.png')]);
  await page.wait(1000);
  results.localLoad = await page.evaluate('({state: window.__skinStudio.getState(), modal: document.querySelector("dialog[open]")?.id || null})');
  await page.screenshot({ path: path.join(SHOTS, 'probe-15-local-classic.png') });
  // legacy load
  await page.clickSelector('#loadBtn');
  await page.wait(200);
  await page.clickSelector('.source-tab[data-source="local"]');
  await page.wait(150);
  await page.setFileInput('#fileInput', [path.join(ROOT, 'qa', 'fixtures', 'legacy-64x32.png')]);
  await page.wait(1000);
  results.legacyLoad = await page.evaluate('window.__skinStudio.getState()');
  await page.screenshot({ path: path.join(SHOTS, 'probe-16-local-legacy.png') });

  results.errors = errors;
  console.log('ERRORS', errors);
} catch (err) {
  console.error('PROBE FAILED:', err);
  results.failure = String(err && err.stack || err);
  try { await page.screenshot({ path: path.join(SHOTS, 'probe-failure.png') }); } catch {}
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe-results.json'), JSON.stringify(results, null, 2));
  try { await page.close(); } catch {}
}
