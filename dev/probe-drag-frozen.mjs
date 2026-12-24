import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const page = await launch({ viewport: '1440x900' });
const out = {};
const getPixels = () => page.evaluate('window.__skinStudio.getPixels()');
function diff(before, after) {
  const changed = [];
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== after[i] || before[i+1] !== after[i+1] || before[i+2] !== after[i+2] || before[i+3] !== after[i+3]) {
      changed.push([(i/4)%64, Math.floor((i/4)/64), [after[i], after[i+1], after[i+2], after[i+3]]]);
    }
  }
  return changed;
}
try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(450);

  // 3D continuous drag on base body front
  const before3 = await getPixels();
  await page.evaluate("window.__skinStudio.setLayer('base'); window.__skinStudio.setTool('brush'); window.__skinStudio.setBrushSize(1); window.__skinStudio.setColor('#FF0033');");
  await page.mouseMove(1060, 430);
  await page.wait(120);
  out.pickStart = await page.evaluate('window.__skinStudio.pickAt(1060,430,"base")');
  out.pickEnd = await page.evaluate('window.__skinStudio.pickAt(1060,500,"base")');
  await page.mouseDown({ x: 1060, y: 430, button: 'left' });
  await page.mouseMove(1060, 500, { steps: 8 });
  await page.wait(80);
  await page.mouseUp({ x: 1060, y: 500, button: 'left' });
  await page.wait(450);
  const after3 = await getPixels();
  out.drag3D = { changed: diff(before3, after3), undo: await page.evaluate('window.__skinStudio.getState().undo') };
  await page.screenshot({ path: path.join(ROOT, 'qa', 'out', 'final', '08-frozen-drag.png') });

  // Undo 3D drag
  await page.evaluate("document.querySelector('#view3dCanvas').focus()");
  await page.press('z', { modifiers: 2 });
  await page.wait(400);
  out.afterUndo = { diffFromInitial: diff(before3, await getPixels()).length, undo: await page.evaluate('window.__skinStudio.getState().undo'), redo: await page.evaluate('window.__skinStudio.getState().redo') };

  // 2D continuous drag across head front (10,11) -> (13,13)
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  const x0 = v.rect.left + v.offsetX + 10.5 * v.scale;
  const y0 = v.rect.top + v.offsetY + 11.5 * v.scale;
  const x1 = v.rect.left + v.offsetX + 13.5 * v.scale;
  const y1 = v.rect.top + v.offsetY + 13.5 * v.scale;
  const before2 = await getPixels();
  await page.evaluate("window.__skinStudio.setColor('#00AAFF');");
  await page.mouseMove(x0, y0);
  await page.wait(100);
  await page.mouseDown({ x: x0, y: y0, button: 'left' });
  await page.mouseMove(x1, y1, { steps: 8 });
  await page.wait(80);
  await page.mouseUp({ x: x1, y: y1, button: 'left' });
  await page.wait(450);
  out.drag2D = { changed: diff(before2, await getPixels()), undo: await page.evaluate('window.__skinStudio.getState().undo') };
  out.after = await page.evaluate('window.__skinStudio.getState()');
  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  fs.writeFileSync(path.join(ROOT, 'qa', 'out', 'evidence', 'interaction', 'frozen-drag.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} catch (e) { console.error(e); console.log(JSON.stringify(out, null, 2)); process.exitCode = 1; }
finally { await page.close(); }
