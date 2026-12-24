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
  await page.evaluate(`(() => {
    window.__wheelEvents = [];
    const c = document.querySelector('#textureCanvas');
    c.addEventListener('wheel', (e) => window.__wheelEvents.push({ctrl:e.ctrlKey, meta:e.metaKey, dy:e.deltaY}), true);
    window.addEventListener('wheel', (e) => window.__wheelEvents.push({win:true, ctrl:e.ctrlKey, dy:e.deltaY}), true);
  })()`);
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  const x = v.rect.left + v.rect.width / 2, y = v.rect.top + v.rect.height / 2;
  await page.mouseMove(x, y);
  await page.wait(150);
  await page.evaluate('window.__wheelEvents.length = 0');
  await page.wheel(x, y, { deltaY: -120 });
  await page.wait(250);
  out.plainWheel = { zoom: await page.evaluate('window.__skinStudio.getState().zoom2d'), events: await page.evaluate('window.__wheelEvents.slice()') };
  await page.evaluate('window.__wheelEvents.length = 0');
  await page.wheel(x, y, { deltaY: -120, modifiers: 2 });
  await page.wait(250);
  out.modifierWheel = { zoom: await page.evaluate('window.__skinStudio.getState().zoom2d'), events: await page.evaluate('window.__wheelEvents.slice()') };
  await page.evaluate('window.__wheelEvents.length = 0');
  await page.keyDown('Control');
  await page.wait(80);
  await page.wheel(x, y, { deltaY: -120 });
  await page.keyUp('Control');
  await page.wait(250);
  out.keyHoldWheel = { zoom: await page.evaluate('window.__skinStudio.getState().zoom2d'), events: await page.evaluate('window.__wheelEvents.slice()') };
  console.log(JSON.stringify(out, null, 2));
} catch (e) { console.error(e); console.log(JSON.stringify(out, null, 2)); process.exitCode = 1; }
finally { await page.close(); }
