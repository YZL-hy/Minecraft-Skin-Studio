import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const page = await launch({ viewport: '1440x900' });
const out = {};
try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(450);
  // rotate
  await page.mouseMove(1200, 600);
  await page.mouseDown({ x: 1200, y: 600, button: 'right' });
  await page.mouseMove(1100, 620, { steps: 5 });
  await page.mouseUp({ x: 1100, y: 620, button: 'right' });
  await page.wait(250);
  out.rotated = await page.evaluate('window.__skinStudio.getState().view3d');
  // double click on empty background (bottom-left of 3D stage)
  await page.click(790, 790, { clickCount: 2 });
  await page.wait(350);
  out.afterBgDbl = await page.evaluate('window.__skinStudio.getState().view3d');
  // rotate again, then double click on model: must not reset; camera stays
  await page.mouseMove(1200, 600);
  await page.mouseDown({ x: 1200, y: 600, button: 'right' });
  await page.mouseMove(1100, 620, { steps: 5 });
  await page.mouseUp({ x: 1100, y: 620, button: 'right' });
  await page.wait(250);
  const before = await page.evaluate('({v:window.__skinStudio.getState().view3d, px:window.__skinStudio.getPixel(22,22), undo:window.__skinStudio.getState().undo})');
  await page.click(1060, 450, { clickCount: 2 });
  await page.wait(400);
  const after = await page.evaluate('({v:window.__skinStudio.getState().view3d, px:window.__skinStudio.getPixel(22,22), undo:window.__skinStudio.getState().undo})');
  out.modelDbl = { before, after };
  // 2D double click must not reset zoom (it paints)
  await page.evaluate("window.__skinStudio.setLayer('base'); window.__skinStudio.setColor('#FF0000');");
  await page.clickSelector('#zoomInBtn');
  await page.wait(250);
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  const zBefore = await page.evaluate('window.__skinStudio.getState().zoom2d');
  await page.click(v.rect.left + v.offsetX + 10.5*v.scale, v.rect.top + v.offsetY + 11.5*v.scale, { clickCount: 2 });
  await page.wait(300);
  out.zoomDbl = { zBefore, zAfter: await page.evaluate('window.__skinStudio.getState().zoom2d'), undo: await page.evaluate('window.__skinStudio.getState().undo') };
  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  console.log(JSON.stringify(out, null, 2));
} catch (e) { console.error(e); console.log(JSON.stringify(out, null, 2)); process.exitCode = 1; }
finally { await page.close(); }
