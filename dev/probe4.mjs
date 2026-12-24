import { launch } from '../qa/cdp.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'dev', 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const page = await launch({ viewport: '1440x900' });
const out = {};
const URL = 'http://127.0.0.1:8899/';

async function openDialog() {
  await page.clickSelector('#loadBtn');
  await page.waitForSelector('#loadDialog[open]');
  await page.wait(250);
}
async function fill(sel, text) {
  await page.clickSelector(sel);
  await page.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value=''; el.focus(); })()`);
  await page.type(text);
}
async function waitLoaded(name) {
  await page.waitForFunction(`(() => { const s = window.__skinStudio; return s && s.ready && s.getState().source.name === ${JSON.stringify(name)} && !document.querySelector('#loadDialog[open]'); })()`, { timeout: 30000 });
  await page.wait(900);
}

try {
  await page.navigate(URL);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready);
  await page.wait(500);
  out.boot = await page.evaluate('({state: window.__skinStudio.getState(), title: document.title})');

  await openDialog();
  out.launcherDialog = await page.evaluate(`({
    modal: window.__skinStudio.getState().modal,
    officialNote: document.querySelector('#officialNote').textContent,
    littleNote: document.querySelector('#littleNote').textContent,
    littleDisabled: document.querySelector('#littleInput').disabled,
    apiMode: window.__skinStudio.getState().apiMode
  })`);
  await page.screenshot({ path: path.join(SHOTS, 'online-dialog-launcher.png') });

  // Official Notch (legacy 64x32 → upgraded)
  await fill('#officialInput', 'Notch');
  await page.clickSelector('#officialSubmit');
  await waitLoaded('Notch');
  out.notch = await page.evaluate(`(() => {
    const s = window.__skinStudio; const st = s.getState();
    const px = s.getPixels(); const at = (x,y) => { const i=(y*64+x)*4; return [px[i],px[i+1],px[i+2],px[i+3]]; };
    return { state: st, toasts: Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent),
      leftArmPixel: at(40,55), rightArmPixel: at(44,25), leftLegPixel: at(22,55), legacyLower: at(0,0) };
  })()`);
  await page.screenshot({ path: path.join(SHOTS, 'online-notch.png') });

  // Official Dream (slim metadata)
  await openDialog();
  await fill('#officialInput', 'Dream');
  await page.clickSelector('#officialSubmit');
  await waitLoaded('Dream');
  out.dream = await page.evaluate(`({state: window.__skinStudio.getState(), arm: window.__skinStudio.getArmStatus(), toasts: Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)})`);
  await page.screenshot({ path: path.join(SHOTS, 'online-dream-slim.png') });

  // LittleSkin notch
  await openDialog();
  await page.clickSelector('.source-tab[data-source="littleskin"]');
  await page.wait(150);
  await fill('#littleInput', 'notch');
  await page.clickSelector('#littleSubmit');
  await waitLoaded('notch');
  out.little = await page.evaluate(`({state: window.__skinStudio.getState(), toasts: Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent)})`);
  await page.screenshot({ path: path.join(SHOTS, 'online-littleskin.png') });

  // Error path: nonexistent official player
  await openDialog();
  await page.clickSelector('.source-tab[data-source="official"]');
  await page.wait(100);
  await fill('#officialInput', 'zz_no_such_player_98765');
  await page.clickSelector('#officialSubmit');
  await page.waitForFunction(`(() => { const e = document.querySelector('#officialError'); return e && !e.hidden && e.textContent.trim().length > 0; })()`, { timeout: 30000 });
  out.errorCase = await page.evaluate(`({error: document.querySelector('#officialError').textContent, btn: document.querySelector('#officialSubmit').textContent, loading: document.querySelector('#officialSubmit').classList.contains('is-loading'), state: window.__skinStudio.getState()})`);
  await page.screenshot({ path: path.join(SHOTS, 'online-error.png') });
  await page.clickSelector('#loadClose');
  await page.wait(200);

  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error('FAILED', e);
  try { await page.screenshot({ path: path.join(SHOTS, 'probe4-failure.png') }); } catch {}
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe4-results.json'), JSON.stringify(out, null, 2));
  await page.close();
}
