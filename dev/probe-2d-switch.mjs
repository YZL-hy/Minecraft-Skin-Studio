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
  await page.wait(400);
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  const x = v.rect.left + v.offsetX + 40.5 * v.scale;
  const y = v.rect.top + v.offsetY + 14.5 * v.scale;
  await page.evaluate("window.__skinStudio.setColor('#FF00FF');");
  await page.mouseMove(x, y);
  await page.wait(180);
  out.hover = await page.evaluate('({hover:window.__skinStudio.getState().hover, info:document.querySelector("#hoverInfo2d").textContent, layer:window.__skinStudio.getState().layer})');
  await page.mouseDown({ x, y, button: 'left' });
  await page.mouseUp({ x, y, button: 'left' });
  await page.wait(450);
  out.after = await page.evaluate(`({state:{layer:window.__skinStudio.getState().layer, showOverlay:window.__skinStudio.getState().showOverlay, overlayHighlight:window.__skinStudio.getState().overlayHighlight, undo:window.__skinStudio.getState().undo}, px:window.__skinStudio.getPixel(40,14), label:document.querySelector('#overlayToggleText').textContent, checked:document.querySelector('#overlayToggle').checked, chip:document.querySelector('#layerChip2d').textContent})`);
  await page.screenshot({ path: path.join(ROOT, 'dev', 'shots', 'probe-2d-autoswitch-overlay.png') });
  console.log(JSON.stringify(out, null, 2));
} catch(e){ console.error(e); console.log(JSON.stringify(out,null,2)); process.exitCode=1; }
finally { await page.close(); }
