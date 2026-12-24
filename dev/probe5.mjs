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
async function texelCenter2D(tx, ty) {
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  return { x: v.rect.left + v.offsetX + (tx + 0.5) * v.scale, y: v.rect.top + v.offsetY + (ty + 0.5) * v.scale };
}
async function waitReady() {
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(350);
}
async function countColor(target, region) {
  return page.evaluate(`(() => {
    const p = window.__skinStudio.getPixels(); let n = 0; const pts = [];
    const [x0,y0,x1,y1] = ${JSON.stringify(region)};
    for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++) { const i=(y*64+x)*4; if (p[i]===${target[0]} && p[i+1]===${target[1]} && p[i+2]===${target[2]} && p[i+3]===${target[3]}) { n++; pts.push([x,y]); } }
    return {n, pts: pts.slice(0,8)};
  })()`);
}

try {
  await page.navigate(APP);
  await waitReady();

  // ---- 1. keyboard undo after focusing toolbar checkbox ----
  await page.evaluate("window.__skinStudio.setColor('#FF0033')");
  await page.mouseMove(1060, 450);
  await page.mouseDown({ x: 1060, y: 450, button: 'left' });
  await page.mouseUp({ x: 1060, y: 450, button: 'left' });
  await page.wait(300);
  await page.clickSelector('#overlaySwitchWrap');
  await page.wait(200);
  out.beforeCtrlZ = { state: await state(), px: await px(22, 22), active: await page.evaluate('document.activeElement.id || document.activeElement.tagName') };
  await page.press('z', { modifiers: 2 });
  await page.wait(450);
  out.afterCtrlZ = { state: await state(), px: await px(22, 22) };
  await page.press('z', { modifiers: 10 });
  await page.wait(450);
  out.afterCtrlShiftZ = { state: await state(), px: await px(22, 22) };
  await page.clickSelector('#overlaySwitchWrap');
  await page.wait(180);

  // ---- 2. overlay paint + hide/show ----
  await page.evaluate("window.__skinStudio.setLayer('overlay'); window.__skinStudio.setTool('brush'); window.__skinStudio.setColor('#FF00FF');");
  await page.wait(180);
  out.overlayPick = await page.evaluate('window.__skinStudio.pickAt(1040,400,"overlay")');
  await page.mouseMove(1040, 400);
  await page.wait(120);
  out.overlayBefore = await px(40, 14);
  await page.mouseDown({ x: 1040, y: 400, button: 'left' });
  await page.mouseUp({ x: 1040, y: 400, button: 'left' });
  await page.wait(450);
  out.overlayAfter = { px: await px(40, 14), state: await state() };
  await page.screenshot({ path: path.join(SHOTS, 'probe5-overlay-painted.png') });
  await page.clickSelector('#layerSwitch [data-layer="base"]');
  await page.wait(350);
  await page.mouseMove(1300, 780);
  await page.wait(200);
  out.baseHidden = { state: await state(), px: await px(40, 14) };
  await page.screenshot({ path: path.join(SHOTS, 'probe5-overlay-hidden.png') });
  await page.clickSelector('#overlaySwitchWrap');
  await page.wait(350);
  out.baseShown = await state();
  await page.screenshot({ path: path.join(SHOTS, 'probe5-overlay-shown.png') });
  await page.clickSelector('#overlaySwitchWrap');
  await page.wait(180);

  // ---- 3. blank skin: bucket on 2D ----
  await page.evaluate('window.__skinStudio.loadBlankSkin()');
  await page.wait(550);
  out.blankState = await state();
  await page.evaluate("window.__skinStudio.setLayer('base'); window.__skinStudio.setTool('bucket'); window.__skinStudio.setColor('#00CC44');");
  const c = await texelCenter2D(9, 10);
  await page.mouseMove(c.x, c.y);
  await page.wait(120);
  await page.mouseDown({ x: c.x, y: c.y, button: 'left' });
  await page.mouseUp({ x: c.x, y: c.y, button: 'left' });
  await page.wait(450);
  out.bucket = { headFront: await countColor([0, 204, 68, 255], [8, 8, 16, 16]), headSide: await countColor([0, 204, 68, 255], [0, 8, 8, 16]), undo: (await state()).undo };
  await page.screenshot({ path: path.join(SHOTS, 'probe5-bucket-blank.png') });

  // ---- 4. brush size 4 ----
  await page.evaluate('window.__skinStudio.loadBlankSkin()');
  await page.wait(450);
  await page.evaluate("window.__skinStudio.setTool('brush'); window.__skinStudio.setBrushSize(4); window.__skinStudio.setColor('#2266FF');");
  const c2 = await texelCenter2D(12, 12);
  await page.mouseMove(c2.x, c2.y);
  await page.wait(100);
  await page.mouseDown({ x: c2.x, y: c2.y, button: 'left' });
  await page.mouseUp({ x: c2.x, y: c2.y, button: 'left' });
  await page.wait(450);
  out.brush4 = { count: await countColor([34, 102, 255, 255], [0, 0, 64, 64]), pts: (await countColor([34, 102, 255, 255], [0, 0, 64, 64])).pts };

  // ---- 5. mirror current face ----
  await page.evaluate('window.__skinStudio.loadBlankSkin()');
  await page.wait(450);
  await page.evaluate("window.__skinStudio.setTool('brush'); window.__skinStudio.setBrushSize(1); window.__skinStudio.setMirror('face'); window.__skinStudio.setColor('#FF0000');");
  const c3 = await texelCenter2D(9, 9);
  await page.mouseMove(c3.x, c3.y);
  await page.wait(100);
  await page.mouseDown({ x: c3.x, y: c3.y, button: 'left' });
  await page.mouseUp({ x: c3.x, y: c3.y, button: 'left' });
  await page.wait(400);
  out.mirrorFace = { a: await px(9, 9), b: await px(14, 9), other: await px(8, 9), state: await state() };
  await page.evaluate("window.__skinStudio.setMirror('off')");

  // ---- 6. auto-convert + undo/redo ----
  await page.setFileInput('#fileInput', [path.join(ROOT, 'qa', 'fixtures', 'classic-markers.png')]);
  await page.wait(800);
  await page.clickSelector('#armLayoutBtn');
  await page.wait(150);
  await page.evaluate("document.querySelector('#autoConvertToggle').click()");
  await page.wait(100);
  await page.evaluate("document.querySelector('#armPopoverClose').click()");
  await page.wait(100);
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(500);
  out.autoSlim = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await page.press('z', { modifiers: 2 });
  await page.wait(500);
  out.autoUndo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };
  await page.press('y', { modifiers: 2 });
  await page.wait(500);
  out.autoRedo = { state: await state(), arm: await page.evaluate('window.__skinStudio.getArmStatus()') };

  // ---- 7. draft autosave + reload + restore ----
  await page.wait(900);
  out.beforeReload = { state: await state(), pixels: await pixels(), draftLen: await page.evaluate("(window.__skinStudio.readDraftRaw()||'').length") };
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.waitForFunction(() => { const d = document.querySelector('#draftDialog'); return d && d.open; });
  await page.wait(300);
  out.draftDialog = await page.evaluate(`({summary: document.querySelector('#draftSummary').textContent, modal: window.__skinStudio.getState().modal, loaded: window.__skinStudio.getState().loaded})`);
  await page.screenshot({ path: path.join(SHOTS, 'probe5-draft-dialog.png') });
  await page.clickSelector('#draftRestore');
  await page.wait(700);
  out.restored = { state: await state(), pixels: await pixels() };
  let diff = 0;
  for (let i = 0; i < out.beforeReload.pixels.length; i++) if (out.beforeReload.pixels[i] !== out.restored.pixels[i]) diff++;
  out.restoreDiff = diff;
  await page.screenshot({ path: path.join(SHOTS, 'probe5-draft-restored.png') });

  // edit then reload and discard
  await page.evaluate("window.__skinStudio.setColor('#AA00FF')");
  await page.mouseMove(1060, 520);
  await page.mouseDown({ x: 1060, y: 520, button: 'left' });
  await page.mouseUp({ x: 1060, y: 520, button: 'left' });
  await page.wait(900);
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.waitForFunction(() => { const d = document.querySelector('#draftDialog'); return d && d.open; });
  await page.wait(250);
  await page.clickSelector('#draftDiscard');
  await page.wait(700);
  out.discard = { state: await state(), draftRaw: await page.evaluate('window.__skinStudio.readDraftRaw()'), modal: await page.evaluate("document.querySelector('dialog[open]')?.id || null") };
  await page.screenshot({ path: path.join(SHOTS, 'probe5-draft-discarded.png') });

  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error('FAILED', e);
  try { await page.screenshot({ path: path.join(SHOTS, 'probe5-failure.png') }); } catch {}
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe5-results.json'), JSON.stringify(out, null, 2));
  await page.close();
}
