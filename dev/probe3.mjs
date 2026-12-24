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
const clip = { x: 711, y: 192, width: 699, height: 648, scale: 1 };

async function loadFixture(name) {
  const file = path.join(ROOT, 'qa', 'fixtures', name);
  await page.setFileInput('#fileInput', [file]);
  await page.wait(900);
}
async function view(yaw, pitch, dist = 78) {
  await page.evaluate(`window.__skinStudio.setView3D(${yaw}, ${pitch}, ${dist}); window.__skinStudio.setLayer('base'); window.__skinStudio.setMirror('off');`);
  await page.wait(450);
}

try {
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready);
  await page.wait(400);

  // ---- classic overlay markers: orientation views ----
  await loadFixture('classic-overlay-markers.png');
  out.markerLoad = await page.evaluate('window.__skinStudio.getState()');
  const dirs = [
    ['front', 0, 0], ['right', -Math.PI / 2, 0], ['back', Math.PI, 0], ['left', Math.PI / 2, 0],
    ['top', 0, 1.15], ['bottom', 0, -1.05],
  ];
  for (const [name, yaw, pitch] of dirs) {
    await view(yaw, pitch);
    await page.screenshot({ path: path.join(SHOTS, `orient-${name}.png`), clip });
  }
  // overlay layer on front
  await view(0, 0);
  await page.clickSelector('#layerSwitch [data-layer="overlay"]');
  await page.mouseMove(950, 350);
  await page.wait(600);
  await page.screenshot({ path: path.join(SHOTS, 'orient-overlay-front.png'), clip });
  out.overlayMarkersPick = await page.evaluate('window.__skinStudio.pickAt(950,350,"overlay")');

  // ---- slim markers ----
  await page.clickSelector('#layerSwitch [data-layer="base"]');
  await loadFixture('slim-markers.png');
  await view(0, 0);
  await page.screenshot({ path: path.join(SHOTS, 'slim-markers-classicview.png'), clip });
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(600);
  await page.evaluate("window.__skinStudio.setView3D(0,0,78); window.__skinStudio.setLayer('overlay');");
  await page.wait(400);
  await page.screenshot({ path: path.join(SHOTS, 'slim-markers-slimview-overlay.png'), clip });
  out.slimMarkers = await page.evaluate('window.__skinStudio.getState()');

  // ---- auto convert round trip ----
  await loadFixture('classic-markers.png');
  await page.clickSelector('#armLayoutBtn');
  await page.wait(180);
  await page.evaluate("document.querySelector('#autoConvertToggle').click()");
  await page.wait(120);
  await page.evaluate("document.querySelector('#armPopoverClose').click()");
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(600);
  out.autoSlim = await page.evaluate('({state:window.__skinStudio.getState(), arm:window.__skinStudio.getArmStatus()})');
  await page.clickSelector('#modelSwitch [data-model="classic"]');
  await page.wait(600);
  out.autoBack = await page.evaluate('({state:window.__skinStudio.getState(), arm:window.__skinStudio.getArmStatus()})');
  await page.screenshot({ path: path.join(SHOTS, 'auto-convert-back-classic.png') });

  // ---- manual convert checks: classic markers -> slim ----
  await loadFixture('classic-markers.png');
  await page.clickSelector('#modelSwitch [data-model="slim"]');
  await page.wait(300);
  await page.clickSelector('#armLayoutBtn');
  await page.wait(150);
  await page.clickSelector('#armPopover [data-arm-target="slim"]');
  await page.wait(600);
  out.manualConvert = await page.evaluate(`(() => {
    const s = window.__skinStudio;
    const px = s.getPixels();
    const at = (x,y) => { const i=(y*64+x)*4; return [px[i],px[i+1],px[i+2],px[i+3]]; };
    return {
      state: s.getState(), arm: s.getArmStatus(),
      rightArmFront: at(45,25), rightArmBack: at(52,25), dead54: at(54,25), dead55: at(55,25),
      leftArmFront: at(37,57), leftArmBack: at(44,57), deadLeft: at(46,57), deadLeft47: at(47,57),
      classicBackCols: [at(52,25), at(53,25), at(54,25), at(55,25)]
    };
  })()`);
  await page.screenshot({ path: path.join(SHOTS, 'manual-convert-slim.png') });

  // ---- 2D zoom / pan ----
  await loadFixture('classic-markers.png');
  await page.clickSelector('#zoomInBtn');
  await page.wait(250);
  out.zoom1 = await page.evaluate('({state:window.__skinStudio.getState(), view:window.__skinStudio.getView2D()})');
  const v = await page.evaluate('window.__skinStudio.getView2D()');
  await page.mouseMove(300, 500);
  await page.mouseDown({ x: 300, y: 500, button: 'right' });
  await page.mouseMove(360, 550, { steps: 5 });
  await page.mouseUp({ x: 360, y: 550, button: 'right' });
  await page.wait(250);
  out.pan = await page.evaluate('({state:window.__skinStudio.getState(), view:window.__skinStudio.getView2D()})');
  await page.screenshot({ path: path.join(SHOTS, 'zoom-pan.png') });
  await page.clickSelector('#zoomFitBtn');
  await page.wait(200);
  out.zoomFit = await page.evaluate('window.__skinStudio.getState().zoom2d');

  // ---- help dialog screenshot ----
  await page.clickSelector('#helpBtn');
  await page.wait(400);
  await page.screenshot({ path: path.join(SHOTS, 'help.png') });
  out.helpOpen = await page.evaluate('({modal: window.__skinStudio.getState().modal, title: document.querySelector("#helpTitle").textContent})');
  await page.clickSelector('#helpClose');
  await page.wait(200);

  // ---- load dialog screenshot (browser/file mode) ----
  await page.clickSelector('#loadBtn');
  await page.wait(400);
  await page.screenshot({ path: path.join(SHOTS, 'load-dialog-file.png') });
  out.loadDialog = await page.evaluate('({modal: window.__skinStudio.getState().modal, officialNote: document.querySelector("#officialNote").textContent, littleNote: document.querySelector("#littleNote").textContent, littleDisabled: document.querySelector("#littleInput").disabled})');
  await page.clickSelector('#loadClose');
  await page.wait(200);

  // ---- export interception ----
  await page.evaluate(`(() => {
    window.__dl = null;
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function() { if (this.download) { window.__dl = { href: this.href, download: this.download }; } else { orig.call(this); } };
  })()`);
  await page.clickSelector('#exportBtn');
  await page.wait(700);
  out.exportInfo = await page.evaluate(`(async () => {
    const d = window.__dl;
    if (!d) return null;
    const buf = new Uint8Array(await (await fetch(d.href)).arrayBuffer());
    return { download: d.download, bytes: buf.length, magic: Array.from(buf.slice(0,8)), toast: Array.from(document.querySelectorAll('.toast span')).map(e=>e.textContent) };
  })()`);

  out.errors = page.pageErrors.concat(page.console.filter(c => c.type === 'error'));
  console.log(JSON.stringify(out, null, 2));
} catch (e) {
  console.error('FAILED', e);
  try { await page.screenshot({ path: path.join(SHOTS, 'probe3-failure.png') }); } catch {}
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(ROOT, 'dev', 'probe3-results.json'), JSON.stringify(out, null, 2));
  await page.close();
}
