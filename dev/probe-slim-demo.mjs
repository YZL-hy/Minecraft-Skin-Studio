import { launch } from '../qa/cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const page = await launch({ viewport: '1440x900' });
try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(500);
  await page.clickSelector('#armLayoutBtn');
  await page.wait(180);
  await page.evaluate("document.querySelector('#autoConvertToggle').click()");
  await page.wait(100);
  await page.evaluate("document.querySelector('#armPopoverClose').click()");
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(500);
  await page.evaluate("window.__skinStudio.setLayer('overlay'); window.__skinStudio.setView3D(-0.9, 0.12, 70);");
  await page.mouseMove(1040, 400);
  await page.wait(700);
  await page.screenshot({ path: path.join(ROOT, 'dev', 'shots', 'slim-demo-auto-overlay.png') });
  console.log(JSON.stringify({ state: await page.evaluate('window.__skinStudio.getState()'), arm: await page.evaluate('window.__skinStudio.getArmStatus()') }, null, 2));
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  await page.close();
}
