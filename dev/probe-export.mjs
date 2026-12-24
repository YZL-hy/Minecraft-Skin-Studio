import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const page = await launch({ viewport: '1440x900' });
const out = {};
try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(400);
  // Paint a 50%-alpha overlay texel.
  await page.evaluate("window.__skinStudio.loadBlankSkin(); window.__skinStudio.setLayer('overlay'); window.__skinStudio.setColor('#00FFFF', 0.5);");
  await page.wait(500);
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  const x = v.rect.left + v.offsetX + 40.5 * v.scale;
  const y = v.rect.top + v.offsetY + 14.5 * v.scale;
  await page.mouseMove(x, y);
  await page.wait(120);
  await page.mouseDown({ x, y, button: 'left' });
  await page.mouseUp({ x, y, button: 'left' });
  await page.wait(450);
  out.painted = await page.evaluate('window.__skinStudio.getPixel(40,14)');
  const pixels = await page.evaluate('window.__skinStudio.getPixels()');
  await page.evaluate(`(() => {
    window.__dl = null;
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() { if (this.download) window.__dl = { href: this.href, download: this.download }; else orig.call(this); };
  })()`);
  await page.clickSelector('#exportBtn');
  await page.wait(700);
  const dl = await page.evaluate(`(async () => {
    const d = window.__dl; if (!d) return null;
    const buf = new Uint8Array(await (await fetch(d.href)).arrayBuffer());
    let bin = ''; for (let i=0;i<buf.length;i++) bin += String.fromCharCode(buf[i]);
    return { name: d.download, bytes: buf.length, b64: btoa(bin) };
  })()`);
  if (dl) {
    fs.writeFileSync(path.join(ROOT, 'qa', 'out', 'final', 'export-fidelity.png'), Buffer.from(dl.b64, 'base64'));
    out.export = { name: dl.name, bytes: dl.bytes, path: 'qa/out/final/export-fidelity.png' };
  } else out.export = null;
  out.state = await page.evaluate('window.__skinStudio.getState()');
  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  // Save raw state pixels for the Python comparison.
  fs.writeFileSync(path.join(ROOT, 'dev', 'export-state-pixels.json'), JSON.stringify(pixels));
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe-export-results.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error(e); console.log(JSON.stringify(out, null, 2)); process.exitCode = 1;
} finally { await page.close(); }
