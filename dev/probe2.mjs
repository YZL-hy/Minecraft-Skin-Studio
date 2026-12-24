import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const page = await launch({ viewport: '1440x900' });
const out = {};
try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready);
  await page.wait(400);
  await page.evaluate(`(() => {
    window.__ev = [];
    const c = document.querySelector('#textureCanvas');
    for (const t of ['pointerdown','pointermove','pointerup']) {
      c.addEventListener(t, (e) => window.__ev.push({t, x:e.clientX, y:e.clientY, btn:e.button, id:e.pointerId, target:e.target.id}), true);
    }
    window.addEventListener('keydown', (e) => window.__ev.push({t:'keydown', key:e.key, code:e.code, ctrl:e.ctrlKey, meta:e.metaKey, shift:e.shiftKey, target:e.target.tagName, active:document.activeElement.tagName}), true);
  })()`);
  const view = await page.evaluate('window.__skinStudio.getView2D()');
  out.view = view;
  // click one texel and drag 3x2
  await page.evaluate("window.__skinStudio.setLayer('base'); window.__skinStudio.setColor('#00AAFF');");
  const sx = view.rect.left + view.offsetX + (10 + 0.5) * view.scale;
  const sy = view.rect.top + view.offsetY + (11 + 0.5) * view.scale;
  out.start = { sx, sy };
  await page.mouseMove(sx, sy);
  await page.wait(120);
  out.hoverBefore = await page.evaluate('window.__skinStudio.getState().hover');
  const before = await page.evaluate('window.__skinStudio.getPixels()');
  await page.mouseDown({ x: sx, y: sy, button: 'left' });
  await page.wait(80);
  await page.mouseMove(sx + 3 * view.scale, sy + 2 * view.scale, { steps: 5 });
  await page.wait(120);
  await page.mouseUp({ x: sx + 3 * view.scale, y: sy + 2 * view.scale, button: 'left' });
  await page.wait(450);
  const after = await page.evaluate('window.__skinStudio.getPixels()');
  const changed = [];
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== after[i] || before[i+1] !== after[i+1] || before[i+2] !== after[i+2] || before[i+3] !== after[i+3]) {
      changed.push([(i/4)%64, Math.floor((i/4)/64)]);
    }
  }
  out.after2d = { changed, hover: await page.evaluate('window.__skinStudio.getState().hover'), events: await page.evaluate('window.__ev') };
  out.events2d = await page.evaluate('window.__ev.slice()');
  // reset events
  await page.evaluate('window.__ev.length = 0');
  // Ctrl+Z with modifiers flag
  await page.press('z', { modifiers: 2 });
  await page.wait(350);
  out.afterCtrlZ = { state: await page.evaluate('window.__skinStudio.getState()'), events: await page.evaluate('window.__ev.slice()') };
  // Undo button
  await page.evaluate('window.__ev.length = 0');
  out.beforeBtn = await page.evaluate('({undo: window.__skinStudio.getState().undo, redo: window.__skinStudio.getState().redo, tool: window.__skinStudio.getState().tool, active: document.activeElement.tagName})');
  await page.clickSelector('#undoBtn');
  await page.wait(400);
  out.afterUndoBtn = { state: await page.evaluate('window.__skinStudio.getState()'), events: await page.evaluate('window.__ev.slice()') };
  // tool keys
  await page.evaluate("document.querySelector('#view3dCanvas').focus()");
  await page.press('e');
  await page.wait(120);
  out.afterE = await page.evaluate('window.__skinStudio.getState().tool');
  await page.press('b');
  await page.wait(120);
  out.afterB = await page.evaluate('window.__skinStudio.getState().tool');
  // Redo via button
  const beforeRedo = await page.evaluate('window.__skinStudio.getState()');
  await page.clickSelector('#redoBtn');
  await page.wait(350);
  out.afterRedoBtn = { state: await page.evaluate('window.__skinStudio.getState()'), before: { undo: beforeRedo.undo, redo: beforeRedo.redo } };
  // save state
  out.save = await page.evaluate("({text: document.querySelector('#saveStateText').textContent, raw: (window.__skinStudio.readDraftRaw()||'').length})");
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error('FAILED', e);
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  await page.close();
}
