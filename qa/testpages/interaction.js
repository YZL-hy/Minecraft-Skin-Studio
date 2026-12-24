/* qa/testpages/interaction.js — 鼠标/滚轮/键盘/文件/延迟元素/错误/对话框 测试页
 *
 * 查询参数：
 *   ?errors=1  触发 console.error / console.warn / 未捕获异常 / 未处理 Promise 拒绝 / 404 资源
 *   ?dialog=1  自动弹出 confirm() 对话框（检验 harness 的自动处理）
 *
 * 暴露的状态（供 CDP evaluate 断言）：
 *   window.__events        最近 600 条鼠标/滚轮/键盘事件
 *   window.__eventCounts   按事件类型计数（不受上限影响）
 *   window.__targetClicks  #target 点击次数
 *   window.__ready         页面“就绪”标志（约 700ms 后为 true）
 *   window.__delayedPresent  #delayed 是否已插入（约 350ms 后）
 *   window.__fileInfo     文件输入 change 后的文件名/大小/魔术字节/图片尺寸（ready=true）
 *   window.__dialogOpened / __dialogResult  confirm 对话框结果
 *   window.__textInputCount  #text 的 input 事件次数
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var MAX_EVENTS = 600;
  window.__events = [];
  window.__eventCounts = {};
  window.__targetClicks = 0;
  window.__textInputCount = 0;
  window.__ready = false;
  window.__delayedPresent = false;
  window.__fileInfo = null;
  window.__dialogOpened = false;
  window.__dialogResult = null;
  window.__lastEvent = null;

  var target = document.getElementById('target');
  var text = document.getElementById('text');
  var file = document.getElementById('file');
  var statusEl = document.getElementById('status');
  var logEl = document.getElementById('log');
  var delayedSlot = document.getElementById('delayed-slot');

  function refreshLog() {
    if (!logEl) return;
    var tail = window.__events.slice(-12);
    var lines = ['eventCounts: ' + JSON.stringify(window.__eventCounts)];
    for (var i = 0; i < tail.length; i++) {
      var e = tail[i];
      var bits = [e.type];
      if (e.x !== undefined) bits.push('(' + e.x + ',' + e.y + ')');
      if (e.button !== undefined && (e.type === 'mousedown' || e.type === 'mouseup' || e.type === 'click')) bits.push('btn=' + e.button);
      if (e.deltaY !== undefined) bits.push('dy=' + e.deltaY);
      if (e.key !== undefined) bits.push('key=' + JSON.stringify(e.key));
      if (e.target) bits.push('->' + e.target);
      lines.push(bits.join(' '));
    }
    lines.push('targetClicks=' + window.__targetClicks + ' text=' + JSON.stringify(text ? text.value : ''));
    logEl.textContent = lines.join('\n');
  }

  function record(type, e) {
    var entry = {
      type: type,
      t: Math.round(performance.now()),
      target: (e.target && (e.target.id || e.target.tagName)) || null,
    };
    if (e.clientX !== undefined) { entry.x = e.clientX; entry.y = e.clientY; }
    if (e.button !== undefined) entry.button = e.button;
    if (e.buttons !== undefined) entry.buttons = e.buttons;
    if (e.deltaX !== undefined) { entry.deltaX = e.deltaX; entry.deltaY = e.deltaY; }
    if (e.key !== undefined) { entry.key = e.key; entry.code = e.code; entry.modifiers = { shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey }; }
    entry.trusted = !!e.isTrusted;
    window.__lastEvent = entry;
    window.__eventCounts[type] = (window.__eventCounts[type] || 0) + 1;
    if (window.__events.length < MAX_EVENTS) window.__events.push(entry);
    refreshLog();
  }

  // 捕获阶段监听 window，保证即使应用 stopPropagation 也能观测到
  ['mousemove', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel', 'keydown', 'keyup'].forEach(function (type) {
    window.addEventListener(
      type,
      function (e) {
        record(type, e);
        if (type === 'click' && target && (e.target === target || target.contains(e.target))) {
          window.__targetClicks += 1;
        }
        refreshLog();
      },
      true,
    );
  });

  text.addEventListener('input', function () {
    window.__textInputCount += 1;
    refreshLog();
  });

  // 文件输入：记录真实文件元数据 + 魔术字节 + 可解码图片尺寸
  file.addEventListener('change', function () {
    var files = Array.prototype.slice.call(file.files || []);
    var info = {
      count: files.length,
      names: files.map(function (f) { return f.name; }),
      sizes: files.map(function (f) { return f.size; }),
      types: files.map(function (f) { return f.type; }),
      lastModified: files.map(function (f) { return f.lastModified; }),
      ready: false,
      error: null,
      source: 'change',
    };
    window.__fileInfo = info;
    (async function () {
      try {
        if (files[0]) {
          var headBuf = await files[0].slice(0, 8).arrayBuffer();
          info.magicHex = Array.prototype.map
            .call(new Uint8Array(headBuf), function (b) { return b.toString(16).padStart(2, '0'); })
            .join(' ');
          if (typeof createImageBitmap === 'function') {
            var bmp = await createImageBitmap(files[0]);
            info.width = bmp.width;
            info.height = bmp.height;
            if (bmp.close) bmp.close();
          }
        }
      } catch (err) {
        info.error = String((err && err.message) || err);
      }
      info.ready = true;
      refreshLog();
    })();
  });

  // 延迟元素 & 就绪标志
  setTimeout(function () {
    var el = document.createElement('div');
    el.id = 'delayed';
    el.textContent = 'delayed element (appeared at ~350ms)';
    delayedSlot.appendChild(el);
    window.__delayedPresent = true;
    refreshLog();
  }, 350);

  setTimeout(function () {
    window.__ready = true;
    statusEl.textContent = 'READY · delayed present';
    statusEl.className = 'ready';
    refreshLog();
  }, 700);

  // 可选：错误触发
  if (params.get('errors') === '1') {
    setTimeout(function () {
      console.log('QA console log (errors=1)');
      console.info('QA console info (errors=1)');
      console.warn('QA console warning (errors=1)');
      console.error('QA console error (errors=1)');
      var img = new Image();
      img.src = 'qa-missing-resource-' + Date.now() + '.png';
      document.body.appendChild(img);
    }, 120);
    setTimeout(function () {
      throw new Error('QA uncaught boom (errors=1)');
    }, 200);
    setTimeout(function () {
      Promise.reject(new Error('QA unhandled rejection (errors=1)'));
    }, 260);
  }

  // 可选：对话框触发
  if (params.get('dialog') === '1') {
    setTimeout(function () {
      window.__dialogOpened = true;
      window.__dialogResult = window.confirm('QA confirm dialog?');
      refreshLog();
    }, 300);
  }

  console.log('QA interaction page ready');
  setTimeout(function () {
    statusEl.textContent = 'booting… (delayed/ready timers pending)';
  }, 0);
  refreshLog();
})();
