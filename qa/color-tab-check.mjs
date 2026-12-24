#!/usr/bin/env node
/**
 * qa/color-tab-check.mjs — Tab 图层切换 + 精细调色盘（RGB/HSV）验收
 *
 * 真实 Chrome 无头运行：读取 qa/cdp.mjs。需要非受限终端（Chrome 进程/命名管道）。
 * 覆盖：Tab 切换与例外、调色盘布局、HSV/RGB 双向同步、十六进制、色域/明度拖拽、
 * 自动提升明度、确定/取消/Esc/背景关闭、基本色板键盘导航、自定义颜色增删与持久化、
 * 手机/1366 视口布局、控制台与页面错误。
 */
import { launch } from './cdp.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const QA_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(QA_DIR, '..');
const APP = pathToFileURL(path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).href;
const OUT = path.join(QA_DIR, 'out', 'feature');
fs.mkdirSync(OUT, { recursive: true });

const checks = [];
const errors = [];
const shots = [];
const check = (name, pass, detail = '') => {
  checks.push({ name, pass: !!pass, detail: detail === undefined ? '' : String(detail) });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? `  [${detail}]` : ''}`);
};
const near = (a, b, tol = 1) => Math.abs(Number(a) - Number(b)) <= tol;

let page = null;
try {
  page = await launch({ viewport: '1440x900', timeout: 30000 });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (e) => { if (e.type === 'error') errors.push('console: ' + e.text); });

  const state = () => page.evaluate('window.__skinStudio.getState()');
  const lab = () => page.evaluate('window.__skinStudio.getColorLab()');
  const active = () => page.evaluate(`(() => {
    const el = document.activeElement;
    if (!el) return null;
    return { id: el.id || '', tag: el.tagName, cls: typeof el.className === 'string' ? el.className : '', hex: el.dataset ? (el.dataset.hex || '') : '' };
  })()`);
  const blur = () => page.evaluate("(() => { const el = document.activeElement; if (el && el.blur) el.blur(); return true; })()");
  const shot = async (name) => {
    const file = path.join(OUT, name);
    await page.screenshot({ path: file });
    shots.push(path.relative(ROOT, file).replace(/\\/g, '/'));
  };
  const setMode = async (mode) => {
    await page.evaluate(`(() => {
      const m = document.querySelector('#cpMode');
      m.value = ${JSON.stringify(mode)};
      m.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.wait(80);
  };
  const replaceInput = async (selector, text) => {
    await page.clickSelector(selector);
    await page.press('a', { modifiers: 2 });
    await page.type(String(text));
    await page.wait(70);
  };

  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(500);
  const apiVersion = await page.evaluate('window.__skinStudio.version');
  check('应用版本为 1.1.0', apiVersion === '1.1.0', apiVersion);

  /* ---------- 1. Tab layer toggle + native-Tab exceptions ---------- */
  await blur();
  let st = await state();
  check('初始为编辑基础层', st.layer === 'base', st.layer);
  await page.press('Tab');
  // The segmented control fades over 140ms; headless Chrome can defer the
  // first composited frame, so allow generous settle time before sampling CSS.
  await page.wait(850);
  st = await state();
  const overlayActive = await page.evaluate(`!!document.querySelector('#layerSwitch [data-layer="overlay"].active')`);
  const overlayLook = await page.evaluate(`(() => {
    const b = document.querySelector('#layerSwitch [data-layer="overlay"]');
    const s = getComputedStyle(b);
    return {
      color: s.color,
      bg: s.backgroundColor,
      chip3d: document.querySelector('#viewChip').textContent,
      chip2d: document.querySelector('#layerChip2d').textContent,
      toggleText: document.querySelector('#overlayToggleText').textContent,
      toggleChecked: document.querySelector('#overlayToggle').checked,
    };
  })()`);
  check('Tab：基础层 → 叠加层', st.layer === 'overlay', st.layer);
  check('Tab 后叠加层按钮变为激活态', overlayActive && overlayLook.color === 'rgb(246, 196, 83)', JSON.stringify(overlayLook));
  check('Tab 后 2D/3D 层标签与高亮开关同步', overlayLook.chip2d === '叠加层' && overlayLook.chip3d === '经典 · 叠加层' && overlayLook.toggleText === '位置高亮' && overlayLook.toggleChecked === true, JSON.stringify(overlayLook));
  await shot('01-tab-overlay.png');
  await page.press('Tab');
  await page.wait(140);
  st = await state();
  check('Tab：叠加层 → 基础层', st.layer === 'base', st.layer);

  await page.clickSelector('#hexInput');
  await page.wait(80);
  await page.press('Tab');
  await page.wait(120);
  st = await state();
  const afterHexTab = await active();
  check('输入框内 Tab 不切换图层', st.layer === 'base', st.layer);
  check('输入框内 Tab 保持默认焦点导航', afterHexTab && afterHexTab.id !== 'hexInput', JSON.stringify(afterHexTab));

  await blur();
  await page.press('Tab', { modifiers: 8 });
  await page.wait(120);
  st = await state();
  check('Shift+Tab 不切换图层（保留反向焦点导航）', st.layer === 'base', st.layer);

  await page.clickSelector('#layerSwitch [data-layer="base"]');
  await page.wait(80);
  await page.press('Tab');
  await page.wait(140);
  st = await state();
  check('焦点在图层按钮上时 Tab 仍可切换图层', st.layer === 'overlay', st.layer);
  await page.evaluate("window.__skinStudio.setLayer('base')");
  await blur();
  await page.wait(100);

  /* ---------- 2. Color dialog opens with reference-like structure ---------- */
  await page.clickSelector('#colorWell');
  await page.wait(380);
  let L = await lab();
  st = await state();
  check('点击颜色块打开调色对话框', L.open === true && st.modal === 'colorDialog', `open=${L.open}, modal=${st.modal}`);
  let act = await active();
  check('打开后焦点位于色相/饱和度区', act && act.id === 'cpField', JSON.stringify(act));
  const layout = await page.evaluate(`(() => {
    const r = (s) => { const el = document.querySelector(s); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
    const card = r('#colorDialog .modal-card');
    const basic = r('#cpBasic');
    const custom = r('#cpCustom');
    const swatches = [...document.querySelectorAll('#cpBasic .cp-swatch')];
    const customSlots = [...document.querySelectorAll('#cpCustom .cp-custom-slot')];
    const gridCols = (s) => getComputedStyle(document.querySelector(s)).gridTemplateColumns.split(' ').filter(Boolean).length;
    return {
      card, basic, custom,
      field: r('#cpField'), preview: r('#cpPreviewWrap'), value: r('#cpValue'), side: r('.color-lab-side'),
      basicCount: swatches.length,
      basicCols: gridCols('#cpBasic'),
      customSlots: customSlots.length,
      customCols: gridCols('#cpCustom'),
      customFilled: document.querySelectorAll('#cpCustom .cp-swatch').length,
      emptySlots: document.querySelectorAll('#cpCustom .cp-custom-empty').length,
      labels: [...document.querySelectorAll('.cp-num-label')].map((e) => e.textContent),
      values: [...document.querySelectorAll('.cp-num')].map((e) => e.value),
      hex: document.querySelector('#cpHex').value,
      title: document.querySelector('#colorDialogTitle').textContent,
      overflowX: document.querySelector('.modal-color .modal-card').scrollWidth - document.querySelector('.modal-color .modal-card').clientWidth,
      labelsAll: ['色调', '饱和度', '值'],
      buttons: [...document.querySelectorAll('.cp-foot-actions .btn')].map((e) => e.textContent),
    };
  })()`);
  check('基本颜色 48 个（12 列）', layout.basicCount === 48 && layout.basicCols === 12, `${layout.basicCount}/${layout.basicCols}`);
  check('自定义颜色 24 个槽位（6 列）', layout.customSlots === 24 && layout.customCols === 6 && layout.emptySlots === 24, `${layout.customSlots}/${layout.customCols}`);
  check('基本色与自定义色网格行高对齐', Math.abs(layout.basic.h - layout.custom.h) <= 2, `${layout.basic.h}px vs ${layout.custom.h}px`);
  check('初始模式为 HSV 且数值正确', L.mode === 'hsv' && layout.labels.join(',') === '色调,饱和度,值' && layout.hex === '#E8B88F', JSON.stringify({ mode: L.mode, labels: layout.labels, values: layout.values, hex: layout.hex }));
  check('初始 HSV 数值对应 #E8B88F', layout.values[0] === '28' && layout.values[1] === '38' && layout.values[2] === '91', layout.values.join('/'));
  check('确定/取消按钮按参考图左右排列', layout.buttons.join(',') === '确定,取消', layout.buttons.join(','));
  check('对话框无横向溢出', layout.overflowX <= 0, layout.overflowX);
  await shot('02-color-hsv.png');

  // Tab inside the modal stays native and never toggles layers.
  const layerBeforeDialogTab = (await state()).layer;
  await page.press('Tab');
  await page.wait(100);
  act = await active();
  st = await state();
  check('弹窗内 Tab 不切换图层并移动焦点', st.layer === layerBeforeDialogTab && act && act.id === 'cpValue', `layer=${st.layer}, focus=${JSON.stringify(act)}`);
  await page.press('Escape');
  await page.wait(300);
  L = await lab();
  st = await state();
  check('Esc 关闭调色对话框并清理模态状态', L.open === false && st.modal === null, `open=${L.open}, modal=${st.modal}`);

  /* ---------- 3. HSV / RGB / HEX conversion ---------- */
  await page.clickSelector('#colorWell');
  await page.wait(350);
  await replaceInput('#cpNum1', '120');
  await replaceInput('#cpNum2', '100');
  await replaceInput('#cpNum3', '100');
  await page.press('Tab');
  await page.wait(120);
  L = await lab();
  let previewBg = await page.evaluate(`getComputedStyle(document.querySelector('#cpPreview')).backgroundColor`);
  check('HSV 输入 120/100/100 → #00FF00', L.hex === '#00FF00', `${L.hex} (${L.hsv.h}/${L.hsv.s}/${L.hsv.v})`);
  check('预览块同步为绿色', previewBg === 'rgb(0, 255, 0)', previewBg);

  await setMode('rgb');
  await page.wait(100);
  let rgbInfo = await page.evaluate(`({ labels: [...document.querySelectorAll('.cp-num-label')].map(e => e.textContent), values: [...document.querySelectorAll('.cp-num')].map(e => e.value), mode: document.querySelector('#cpMode').value })`);
  check('切换 RGB：标签与数值同步', rgbInfo.mode === 'rgb' && rgbInfo.labels.join(',') === '红,绿,蓝' && rgbInfo.values.join(',') === '0,255,0', JSON.stringify(rgbInfo));

  await replaceInput('#cpNum1', '18');
  await replaceInput('#cpNum2', '52');
  await replaceInput('#cpNum3', '86');
  await page.clickSelector('#cpNumLabel3');
  await page.wait(120);
  L = await lab();
  check('RGB 输入 18/52/86 → #123456', L.hex === '#123456', `${L.hex} (${L.rgb.r}/${L.rgb.g}/${L.rgb.b})`);
  await shot('03-color-rgb.png');

  await setMode('hsv');
  await page.wait(100);
  let hsvInfo = await page.evaluate(`({ labels: [...document.querySelectorAll('.cp-num-label')].map(e => e.textContent), values: [...document.querySelectorAll('.cp-num')].map(e => e.value) })`);
  check('切换 HSV：#123456 反算 210/79/34', hsvInfo.labels.join(',') === '色调,饱和度,值' && hsvInfo.values.join(',') === '210,79,34', JSON.stringify(hsvInfo));

  await replaceInput('#cpHex', 'FF8800');
  await page.press('Enter');
  await page.wait(140);
  L = await lab();
  let hexInfo = await page.evaluate(`({ value: document.querySelector('#cpHex').value, invalid: document.querySelector('#cpHex').classList.contains('invalid') })`);
  check('十六进制输入 FF8800 → #FF8800，HSV 32/100/100', L.hex === '#FF8800' && hexInfo.value === '#FF8800' && !hexInfo.invalid && near(L.hsv.h, 32, 0.2) && near(L.hsv.s, 100, 0.1) && near(L.hsv.v, 100, 0.1), `${L.hex}, ${JSON.stringify(hexInfo)}, hsv=${L.hsv.h.toFixed(2)}/${L.hsv.s.toFixed(1)}/${L.hsv.v.toFixed(1)}`);

  await replaceInput('#cpHex', 'ZZZZZZ');
  await page.wait(80);
  const invalidState = await page.evaluate(`({ value: document.querySelector('#cpHex').value, invalid: document.querySelector('#cpHex').classList.contains('invalid'), preview: getComputedStyle(document.querySelector('#cpPreview')).backgroundColor })`);
  check('非法十六进制标红且不改当前颜色', invalidState.invalid === true && invalidState.preview !== 'rgb(0, 0, 0)', JSON.stringify(invalidState));
  await page.press('Tab');
  await page.wait(120);
  const repaired = await page.evaluate(`({ value: document.querySelector('#cpHex').value, invalid: document.querySelector('#cpHex').classList.contains('invalid') })`);
  check('失焦后非法十六进制恢复为当前颜色', repaired.value === '#FF8800' && repaired.invalid === false, JSON.stringify(repaired));

  /* ---------- 4. HS field + value slider drag / keyboard ---------- */
  let fieldRect = await page.evaluate(`(() => { const b = document.querySelector('#cpField').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
  const p1 = { x: fieldRect.x + fieldRect.w * 0.25, y: fieldRect.y + fieldRect.h * 0.25 };
  const p2 = { x: fieldRect.x + fieldRect.w * 0.5, y: fieldRect.y + fieldRect.h * 0.5 };
  await page.mouseMove(p1.x, p1.y, { steps: 4 });
  await page.mouseDown({ x: p1.x, y: p1.y });
  await page.mouseMove(p2.x, p2.y, { steps: 8 });
  await page.mouseUp({ x: p2.x, y: p2.y });
  await page.wait(150);
  L = await lab();
  check('拖动色相×饱和度区到中心 → 180/50/100', near(L.hsv.h, 180, 2) && near(L.hsv.s, 50, 2) && near(L.hsv.v, 100, 1), `${L.hsv.h.toFixed(1)}/${L.hsv.s.toFixed(1)}/${L.hsv.v.toFixed(1)} → ${L.hex}`);
  check('中心点颜色与 HSV 换算一致（#80FFFF）', L.hex === '#80FFFF', L.hex);

  let valueRect = await page.evaluate(`(() => { const b = document.querySelector('#cpValue').getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
  const vTop = { x: valueRect.x + valueRect.w * 0.5, y: valueRect.y + valueRect.h * 0.25 };
  const vMid = { x: valueRect.x + valueRect.w * 0.5, y: valueRect.y + valueRect.h * 0.5 };
  await page.mouseMove(vTop.x, vTop.y, { steps: 4 });
  await page.mouseDown({ x: vTop.x, y: vTop.y });
  await page.mouseMove(vMid.x, vMid.y, { steps: 8 });
  await page.mouseUp({ x: vMid.x, y: vMid.y });
  await page.wait(150);
  L = await lab();
  check('拖动明度滑杆到中点 → 值约 50，色调/饱和度不变', near(L.hsv.h, 180, 2) && near(L.hsv.s, 50, 2) && near(L.hsv.v, 50, 2), `${L.hsv.h.toFixed(1)}/${L.hsv.s.toFixed(1)}/${L.hsv.v.toFixed(1)} → ${L.hex}`);

  await page.evaluate("document.querySelector('#cpValue').focus()");
  await page.press('Home');
  await page.wait(120);
  L = await lab();
  check('值滑杆 Home → 值 0（纯黑）', near(L.hsv.v, 0, 0.1) && L.hex === '#000000', `${L.hsv.v}/${L.hex}`);
  const fieldCenter = { x: fieldRect.x + fieldRect.w * 0.5, y: fieldRect.y + fieldRect.h * 0.5 };
  await page.click(fieldCenter.x, fieldCenter.y);
  await page.wait(150);
  L = await lab();
  check('值为 0 时点击色域自动提升明度并显示颜色', near(L.hsv.v, 100, 1) && near(L.hsv.h, 180, 2) && near(L.hsv.s, 50, 2) && L.hex === '#80FFFF', `${L.hsv.h.toFixed(1)}/${L.hsv.s.toFixed(1)}/${L.hsv.v.toFixed(1)} → ${L.hex}`);

  await page.evaluate("document.querySelector('#cpField').focus()");
  await page.press('ArrowRight');
  await page.wait(80);
  let L2 = await lab();
  check('色域方向键：色调 +1', near(L2.hsv.h, L.hsv.h + 1, 0.2), `${L.hsv.h.toFixed(1)} → ${L2.hsv.h.toFixed(1)}`);
  await page.press('ArrowUp', { modifiers: 8 });
  await page.wait(80);
  L = await lab();
  check('色域 Shift+↑：饱和度 +10', near(L.hsv.s, L2.hsv.s + 10, 0.2), `${L2.hsv.s.toFixed(1)} → ${L.hsv.s.toFixed(1)}`);

  await page.press('Escape');
  await page.wait(300);

  /* ---------- 5. Confirm / cancel / Escape / backdrop ---------- */
  const undoTarget = await state();
  await page.clickSelector('#colorWell');
  await page.wait(320);
  await setMode('rgb');
  await replaceInput('#cpNum1', '18');
  await replaceInput('#cpNum2', '52');
  await replaceInput('#cpNum3', '86');
  await page.clickSelector('#cpNumLabel3');
  await page.wait(80);
  await page.clickSelector('#cpConfirm');
  await page.wait(320);
  st = await state();
  L = await lab();
  const applied = await page.evaluate(`({ hexInput: document.querySelector('#hexInput').value, well: getComputedStyle(document.querySelector('#colorWellFill')).backgroundColor, dialogOpen: document.querySelector('#colorDialog').open })`);
  check('确定后应用颜色并关闭对话框', st.colorHex === '#123456' && L.open === false && applied.dialogOpen === false, `${st.colorHex}, open=${L.open}`);
  check('工具栏颜色块与十六进制框同步', applied.hexInput === '#123456' && ['rgb(18, 52, 86)', 'rgba(18, 52, 86, 1)'].includes(applied.well), JSON.stringify(applied));
  check('选色不进入撤销历史', st.undo === undoTarget.undo && st.redo === undoTarget.redo, `undo=${st.undo}`);
  await shot('04-color-applied.png');

  await page.clickSelector('#colorWell');
  await page.wait(320);
  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#F0A0A0"]');
  await page.wait(80);
  await page.clickSelector('#cpCancel');
  await page.wait(300);
  st = await state();
  check('取消不改变当前颜色并清理模态状态', st.colorHex === '#123456' && st.modal === null, `${st.colorHex}, modal=${st.modal}`);

  await page.clickSelector('#colorDialogBtn');
  await page.wait(320);
  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#63DDE2"]');
  await page.wait(80);
  await page.press('Escape');
  await page.wait(300);
  st = await state();
  L = await lab();
  check('Esc 不应用预览颜色', st.colorHex === '#123456' && L.open === false && st.modal === null, `${st.colorHex}, open=${L.open}, modal=${st.modal}`);

  await page.clickSelector('#colorWell');
  await page.wait(320);
  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#FF5555"]');
  await page.wait(80);
  await page.click(20, 20);
  await page.wait(320);
  st = await state();
  L = await lab();
  check('点击背景关闭且不应用颜色', st.colorHex === '#123456' && L.open === false && st.modal === null, `${st.colorHex}, open=${L.open}, modal=${st.modal}`);

  /* ---------- 6. Basic palette keyboard roving + custom colours ---------- */
  await page.clickSelector('#colorWell');
  await page.wait(350);
  await page.evaluate("document.querySelector('#cpBasic .cp-swatch').focus()");
  await page.press('ArrowRight');
  await page.wait(80);
  let focusIdx = await page.evaluate(`(() => { const sw = [...document.querySelectorAll('#cpBasic .cp-swatch')]; return sw.indexOf(document.activeElement); })()`);
  check('基本色板 → 移动 1 格', focusIdx === 1, focusIdx);
  await page.press('ArrowDown');
  await page.wait(80);
  focusIdx = await page.evaluate(`(() => { const sw = [...document.querySelectorAll('#cpBasic .cp-swatch')]; return sw.indexOf(document.activeElement); })()`);
  check('基本色板 ↓ 移动一行（+12）', focusIdx === 13, focusIdx);
  const enterHex = await page.evaluate(`document.activeElement.dataset.hex`);
  await page.press('Enter');
  await page.wait(120);
  L = await lab();
  check('基本色板 Enter 选中颜色', L.hex === enterHex, `${enterHex} → ${L.hex}`);

  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#FF5555"]');
  await page.wait(80);
  let addState = await page.evaluate(`({ disabled: document.querySelector('#cpAddCustom').disabled, title: document.querySelector('#cpAddCustom').title })`);
  check('未收藏颜色时 + 可用', addState.disabled === false, JSON.stringify(addState));
  await page.clickSelector('#cpAddCustom');
  await page.wait(140);
  L = await lab();
  addState = await page.evaluate(`({ disabled: document.querySelector('#cpAddCustom').disabled, title: document.querySelector('#cpAddCustom').title, filled: document.querySelectorAll('#cpCustom .cp-swatch').length })`);
  check('+ 添加自定义颜色 #FF5555', L.custom.length === 1 && L.custom[0] === '#FF5555' && addState.filled === 1, JSON.stringify(L.custom));
  check('当前色已在自定义中时 + 禁用并说明原因', addState.disabled === true && /已在自定义颜色中/.test(addState.title), addState.title);

  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#63DDE2"]');
  await page.wait(80);
  await page.clickSelector('#cpAddCustom');
  await page.wait(140);
  L = await lab();
  check('再次添加后新颜色排在最前', L.custom.length === 2 && L.custom[0] === '#63DDE2' && L.custom[1] === '#FF5555', JSON.stringify(L.custom));
  await shot('05-color-custom.png');

  // Remove the newest custom colour with the hover × button.
  const firstSlot = await page.elementCenter('#cpCustom .cp-custom-slot:first-child');
  await page.mouseMove(firstSlot.x, firstSlot.y);
  await page.wait(180);
  const removeCenter = await page.elementCenter('#cpCustom .cp-custom-slot:first-child .cp-custom-remove');
  await page.mouseMove(removeCenter.x, removeCenter.y);
  await page.wait(160);
  const removeVisible = await page.evaluate(`(() => { const el = document.querySelector('#cpCustom .cp-custom-slot:first-child .cp-custom-remove'); const s = getComputedStyle(el); return { opacity: s.opacity, pointer: s.pointerEvents }; })()`);
  check('悬停时显示自定义颜色移除按钮', Number(removeVisible.opacity) > 0.9 && removeVisible.pointer === 'auto', JSON.stringify(removeVisible));
  await page.click(removeCenter.x, removeCenter.y);
  await page.wait(160);
  L = await lab();
  const plusAfterRemove = await page.evaluate(`({ disabled: document.querySelector('#cpAddCustom').disabled, filled: document.querySelectorAll('#cpCustom .cp-swatch').length })`);
  check('点击 × 移除自定义颜色', L.custom.length === 1 && L.custom[0] === '#FF5555' && plusAfterRemove.filled === 1, JSON.stringify(L.custom));
  check('移除当前色后 + 恢复可用', plusAfterRemove.disabled === false, JSON.stringify(plusAfterRemove));

  await page.evaluate("document.querySelector('#cpCustom .cp-swatch').focus()");
  await page.press('Delete');
  await page.wait(160);
  L = await lab();
  const emptyCount = await page.evaluate(`document.querySelectorAll('#cpCustom .cp-custom-empty').length`);
  check('自定义色块 Delete 移除', L.custom.length === 0 && emptyCount === 24, JSON.stringify(L.custom));

  // Persist two custom colours + RGB mode, then reload and reopen.
  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#FF5555"]');
  await page.clickSelector('#cpAddCustom');
  await page.wait(100);
  await page.clickSelector('#cpBasic .cp-swatch[data-hex="#63DDE2"]');
  await page.clickSelector('#cpAddCustom');
  await page.wait(100);
  await setMode('rgb');
  await page.clickSelector('#cpCancel');
  await page.wait(300);
  const stored = await page.evaluate(`(() => { try { return JSON.parse(localStorage.getItem('mc-skin-studio:color-prefs:v1')); } catch (e) { return { error: String(e) }; } })()`);
  check('自定义色与模式写入本机偏好', stored && stored.mode === 'rgb' && Array.isArray(stored.custom) && stored.custom.length === 2, JSON.stringify(stored));

  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(500);
  st = await state();
  check('重新打开页面不产生草稿弹窗', st.modal === null && st.loaded === true, `modal=${st.modal}`);
  await page.clickSelector('#colorWell');
  await page.wait(350);
  L = await lab();
  const persisted = await page.evaluate(`({ labels: [...document.querySelectorAll('.cp-num-label')].map(e => e.textContent), filled: document.querySelectorAll('#cpCustom .cp-swatch').length, mode: document.querySelector('#cpMode').value })`);
  check('刷新后自定义颜色保留', L.open === true && L.custom.length === 2 && persisted.filled === 2 && L.custom[0] === '#63DDE2', JSON.stringify(L.custom));
  check('刷新后 RGB 模式保留', L.mode === 'rgb' && persisted.mode === 'rgb' && persisted.labels.join(',') === '红,绿,蓝', JSON.stringify(persisted));
  await page.clickSelector('#cpCancel');
  await page.wait(300);

  // Seed a full 24-colour palette to exercise the limit and removal recovery.
  const seed24 = [
    '#F0A0A0', '#FF5555', '#C75C5C', '#B5523F', '#7A2E1F', '#8FE3E8', '#63DDE2', '#3BA7F0', '#2465E8', '#1D3BA8', '#1D4E9A', '#17457D',
    '#F2C9A2', '#FFF3A0', '#FFE94D', '#FFA94D', '#FF8A3D', '#B06A2C', '#A6A23D', '#9FB4F5', '#7C6BE8', '#3E9EE8', '#183E88', '#6B2F8F',
  ];
  await page.evaluate(`(() => { localStorage.setItem('mc-skin-studio:color-prefs:v1', JSON.stringify({ mode: 'rgb', custom: ${JSON.stringify(seed24)} })); })()`);
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(450);
  await page.clickSelector('#colorWell');
  await page.wait(350);
  const fullState = await page.evaluate(`(() => ({
    filled: document.querySelectorAll('#cpCustom .cp-swatch').length,
    empties: document.querySelectorAll('#cpCustom .cp-custom-empty').length,
    disabled: document.querySelector('#cpAddCustom').disabled,
    title: document.querySelector('#cpAddCustom').title,
  }))()`);
  check('自定义颜色达到 24 个上限时显示已满', fullState.filled === 24 && fullState.empties === 0 && fullState.disabled === true && /已满/.test(fullState.title), JSON.stringify(fullState));
  await page.evaluate("document.querySelector('#cpCustom .cp-swatch').focus()");
  await page.press('Delete');
  await page.wait(180);
  const afterCapRemove = await page.evaluate(`(() => ({
    filled: document.querySelectorAll('#cpCustom .cp-swatch').length,
    empties: document.querySelectorAll('#cpCustom .cp-custom-empty').length,
    disabled: document.querySelector('#cpAddCustom').disabled,
  }))()`);
  check('从 24 个上限移除一个后恢复添加能力', afterCapRemove.filled === 23 && afterCapRemove.empties === 1 && afterCapRemove.disabled === false, JSON.stringify(afterCapRemove));
  await page.press('Escape');
  await page.wait(300);

  await page.evaluate(`(() => { try { localStorage.removeItem('mc-skin-studio:color-prefs:v1'); } catch (e) {} })()`);
  await page.navigate(APP);
  await page.waitForFunction(() => window.__skinStudio && window.__skinStudio.ready === true);
  await page.wait(450);

  /* ---------- 7. Responsive layout ---------- */
  await page.setViewport('1366x768');
  await page.wait(300);
  await page.clickSelector('#colorWell');
  await page.wait(350);
  const mid = await page.evaluate(`(() => {
    const card = document.querySelector('#colorDialog .modal-card').getBoundingClientRect();
    const body = document.querySelector('.color-modal-body');
    const foot = document.querySelector('.cp-foot').getBoundingClientRect();
    return { x: Math.round(card.x), y: Math.round(card.y), w: Math.round(card.width), h: Math.round(card.height), bottom: Math.round(card.bottom), vw: innerWidth, vh: innerHeight, scrollable: body.scrollHeight > body.clientHeight, footVisible: foot.top >= 0 && foot.bottom <= innerHeight + 1 };
  })()`);
  check('1366×768：对话框完整落在视口内', mid.x >= 0 && mid.w <= mid.vw && mid.y >= 0 && mid.bottom <= mid.vh + 1, JSON.stringify(mid));
  check('1366×768：底部按钮可见', mid.footVisible === true, JSON.stringify({ bottom: mid.bottom, footVisible: mid.footVisible }));
  await page.press('Escape');
  await page.wait(300);

  await page.setViewport('390x844');
  await page.wait(350);
  await page.evaluate('window.scrollTo(0, 0)');
  await page.clickSelector('#colorWell');
  await page.wait(400);
  const mob = await page.evaluate(`(() => {
    const card = document.querySelector('#colorDialog .modal-card').getBoundingClientRect();
    const field = document.querySelector('#cpField').getBoundingClientRect();
    const body = document.querySelector('.color-modal-body');
    const foot = document.querySelector('.cp-foot').getBoundingClientRect();
    const cols = (s) => getComputedStyle(document.querySelector(s)).gridTemplateColumns.split(' ').filter(Boolean).length;
    return {
      x: Math.round(card.x), y: Math.round(card.y), w: Math.round(card.width), h: Math.round(card.height), bottom: Math.round(card.bottom),
      vw: innerWidth, vh: innerHeight, bodyScrollW: body.scrollWidth, bodyClientW: body.clientWidth,
      field: { w: Math.round(field.width), h: Math.round(field.height) },
      basicCols: cols('#cpBasic'), customCols: cols('#cpCustom'),
      footVisible: foot.top >= 0 && foot.bottom <= innerHeight + 1,
      docOverflow: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);
  check('390×844：卡片不超出视口且无横向滚动', mob.x >= 0 && mob.w <= mob.vw && mob.y >= 0 && mob.bottom <= mob.vh + 1 && mob.bodyScrollW <= mob.bodyClientW + 1 && mob.docOverflow <= 0, JSON.stringify(mob));
  check('390×844：基本色 8 列 / 自定义色 6 列', mob.basicCols === 8 && mob.customCols === 6, `${mob.basicCols}/${mob.customCols}`);
  check('390×844：控件收窄为 240px 高', mob.field.h === 240, JSON.stringify(mob.field));
  check('390×844：底部按钮可见', mob.footVisible === true, JSON.stringify({ bottom: mob.bottom, footVisible: mob.footVisible }));
  await shot('06-color-mobile.png');
  await page.evaluate(`(() => { const b = document.querySelector('.color-modal-body'); b.scrollTop = b.scrollHeight; })()`);
  await page.wait(250);
  await shot('07-color-mobile-palettes.png');
  await page.press('Escape');
  await page.wait(300);

  /* ---------- 8. Documentation hooks visible in-app ---------- */
  const helpHasTab = await page.evaluate(`(() => { const el = document.querySelector('#helpDialog'); return !!el && el.textContent.includes('切换基础层 / 叠加层') && el.textContent.includes('精细调色盘'); })()`);
  const layerTitles = await page.evaluate(`[...document.querySelectorAll('#layerSwitch [data-layer]')].map((b) => b.title).join('|')`);
  check('内置帮助包含 Tab 与精细调色盘说明', helpHasTab === true, helpHasTab);
  check('图层按钮提示标明 Tab', /Tab/.test(layerTitles), layerTitles);

  /* ---------- 9. End-to-end: dialog colour is used by brush; Tab steers strokes ---------- */
  await page.setViewport('1440x900');
  await page.evaluate('window.scrollTo(0, 0)');
  await page.wait(450);
  await page.evaluate("window.__skinStudio.setLayer('base'); window.__skinStudio.setTool('brush'); window.__skinStudio.setBrushSize(1);");
  await page.clickSelector('#colorWell');
  await page.wait(350);
  await replaceInput('#cpHex', '336699');
  await page.press('Enter');
  await page.wait(140);
  await page.clickSelector('#cpConfirm');
  await page.wait(350);
  st = await state();
  check('对话框确定的颜色成为当前画笔颜色', st.colorHex === '#336699', st.colorHex);

  await blur();
  let view2d = await page.evaluate('window.__skinStudio.getView2D()');
  const basePt = { x: view2d.rect.left + view2d.offsetX + 10.5 * view2d.scale, y: view2d.rect.top + view2d.offsetY + 11.5 * view2d.scale };
  const beforeBase = await page.evaluate('window.__skinStudio.getPixel(10, 11)');
  await page.mouseMove(basePt.x, basePt.y);
  await page.wait(80);
  await page.mouseDown({ x: basePt.x, y: basePt.y, button: 'left' });
  await page.mouseUp({ x: basePt.x, y: basePt.y, button: 'left' });
  await page.wait(450);
  const afterBase = await page.evaluate('window.__skinStudio.getPixel(10, 11)');
  check('基础层实际落笔使用调色盘所选颜色', afterBase.join(',') === '51,102,153,255', `${beforeBase.join(',')} → ${afterBase.join(',')}`);
  await page.evaluate('window.__skinStudio.undo()');
  await page.wait(350);
  const restoredBase = await page.evaluate('window.__skinStudio.getPixel(10, 11)');
  check('落笔可撤销并恢复原像素', restoredBase.join(',') === beforeBase.join(','), `${afterBase.join(',')} → ${restoredBase.join(',')}`);

  await blur();
  await page.press('Tab');
  await page.wait(850);
  st = await state();
  check('调色盘关闭后 Tab 仍可切换到叠加层', st.layer === 'overlay', st.layer);
  view2d = await page.evaluate('window.__skinStudio.getView2D()');
  const ovPt = { x: view2d.rect.left + view2d.offsetX + 40.5 * view2d.scale, y: view2d.rect.top + view2d.offsetY + 14.5 * view2d.scale };
  const beforeOv = await page.evaluate('window.__skinStudio.getPixel(40, 14)');
  await page.mouseMove(ovPt.x, ovPt.y);
  await page.wait(80);
  await page.mouseDown({ x: ovPt.x, y: ovPt.y, button: 'left' });
  await page.mouseUp({ x: ovPt.x, y: ovPt.y, button: 'left' });
  await page.wait(450);
  const afterOv = await page.evaluate('window.__skinStudio.getPixel(40, 14)');
  check('Tab 切到叠加层后落笔写入叠加层像素', afterOv.join(',') === '51,102,153,255', `${beforeOv.join(',')} → ${afterOv.join(',')}`);
  await page.evaluate('window.__skinStudio.undo()');
  await page.wait(300);
  await page.evaluate('window.__skinStudio.clearDraft()');

  check('无页面异常 / 控制台错误', errors.length === 0, errors.join(' | '));
} catch (err) {
  check('脚本执行未抛出异常', false, err && err.stack ? err.stack : String(err));
  errors.push('script: ' + (err && err.message ? err.message : String(err)));
} finally {
  if (page) {
    try { await page.close(); } catch (err) { errors.push('cleanup: ' + String(err)); }
  }
}

const passed = checks.filter((c) => c.pass).length;
const failed = checks.length - passed;
const report = {
  feature: 'tab-layer-toggle + fine RGB/HSV color dialog',
  generatedAt: new Date().toISOString(),
  app: path.relative(ROOT, path.join(ROOT, 'MC皮肤工坊', 'MC皮肤工坊.html')).replace(/\\/g, '/'),
  passed,
  failed,
  total: checks.length,
  ok: failed === 0,
  checks,
  errors,
  screenshots: shots,
};
const reportPath = path.join(OUT, 'color-tab-report.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
console.log(`\n${passed}/${checks.length} checks passed; report: ${reportPath}`);
if (failed) process.exitCode = 1;
