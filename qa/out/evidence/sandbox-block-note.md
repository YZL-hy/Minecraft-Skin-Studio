# 沙箱阻塞真实 Chrome 的证据（qa-engineer 子会话，2026-12-21）

本目录记录 `qa-engineer` 在 **DSH workspace-write 沙箱**中尝试启动真实无头 Chrome/Edge 的失败证据。
结论：Chrome/Edge 的 crashpad 与 Mojo IPC 依赖命名管道/进程句柄；沙箱 ACL 受限令牌拒绝这些操作，
浏览器在 `DevTools listening` 之前/之后立即自终止。**这不是 harness 参数或代码问题**；root 会话以
`danger-full-access` 运行时可正常启动（见 README「实测状态」）。

## 环境

- 工作目录：`C:\path\to\workspace`
- Node：v24.21.0（内置 WebSocket / fetch）
- Python：3.15.2 + Pillow 13.0.0
- Chrome：158.0.8127.109（`C:\Program Files\Google\Chrome\Application\chrome.exe`）
- Edge：159.0.4402.72（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）

## 1. 通过 `qa/cdp.mjs` 的真实启动尝试

命令：

```powershell
node qa/cdp.mjs --url qa/testpages/interaction.html --screenshot qa/out/real-test.png --json
```

退出码 1，未生成截图，临时 profile 已清理；完整 JSON 见 `sandbox-block-real-launch.json`
（关键 `error.message`）：

```
启动无头浏览器失败：浏览器进程提前退出（exitCode=4294930433, signal=null）
提示：检测到受限执行环境拒绝命名管道/进程句柄（DSH 沙箱等）。Chrome/Edge 无法在此类环境中启动；
请在非受限终端运行本脚本，或使用 --attach 连接外部已启动的无头浏览器。详见 qa/README.md。
--- 浏览器日志 ...（末尾）---
[1221/215311.048:ERROR:third_party\crashpad\crashpad\client\crashpad_client_win.cc:431] OpenProcess: 拒绝访问。 (0x5)
[96532:102388:1221/215311.154:FATAL:mojo\public\cpp\platform\platform_channel.cc:112] Check failed: . : 拒绝访问。 (0x5)
[1221/215311.154:ERROR:third_party\crashpad\crashpad\client\crashpad_client_win.cc:145] crash server failed to launch, self-terminating
```

## 2. WebGL flags 矩阵尝试

命令：

```powershell
node qa/webgl-check.mjs --json
```

7 组 flags 全部在「启动浏览器」阶段失败（`launched:false`、`anyLaunched:false`），退出码 1；
完整 JSON 见 `sandbox-block-webgl-matrix.json`。因此 **WebGL 有效 flags 无法在本沙箱内实测**；
真实矩阵由 root 以 `danger-full-access` 运行 `node qa/webgl-check.mjs` 后回填到 qa/README.md。

## 3. 已尝试但无效的浏览器参数（手动探测）

除 `qa/cdp.mjs` 默认参数（`--headless=new --no-sandbox --disable-crash-reporter --disable-breakpad
--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`）外，还逐一尝试：

- `--disable-crash-reporter`、`--disable-breakpad`（单独/组合）
- `--no-sandbox`、`--disable-gpu-sandbox`
- `--single-process`（配合 `--no-sandbox --disable-crash-reporter --disable-breakpad`）
- `--in-process-gpu`、`--disable-gpu`
- `--headless=old`
- `--disable-features=MojoIpcz`、`--use-mojo-ipcz=false`
- Chrome 与 Edge 均同样失败；其中 Edge 的日志为
  `crashpad_client_win.cc:457 OpenProcess: 拒绝访问 (0x5)`、
  `FATAL:mojo\public\cpp\platform\platform_channel.cc:187 Check failed: . : 拒绝访问 (0x5)`。

## 4. 对照：root 的 danger-full-access 启动

root 会话报告（2026-12-21，本任务协作消息）：

> 已打通：root 以 danger-full-access 运行 Chrome 无头成功。可用命令核心参数：
> `chrome.exe --headless=new --no-sandbox --disable-gpu --disable-crash-reporter --no-first-run
> --no-default-browser-check --user-data-dir=<temp> --window-size=... --screenshot=<path> file:///...`

因此 `qa/cdp.mjs` 默认参数已包含 `--headless=new --no-sandbox --disable-crash-reporter --disable-breakpad`
（`--disable-gpu` 仅作为非 WebGL 场景的可选 `--extra-arg`）。真实验收命令见 qa/README.md。

## 5. 沙箱内已完成、不依赖真实浏览器的验证

- `python qa/make-fixtures.py`：4 张标记皮肤 + 预览 + manifest + README 生成成功，逐像素断言全过；
- `python qa/make-fixtures.py --check`：通过；
- `node qa/selftest.mjs`：9/9 通过（mock CDP 服务器 + 真实子进程/端口/profile/清理；含 smoke 与 CLI）；
- `node qa/cdp.mjs` / `qa/smoke.mjs` / `qa/real-check.mjs` / `qa/webgl-check.mjs` 的参数校验、错误路径与
  启动失败清理（无僵尸进程、无残留 profile）均已实测。

真实的 Chrome 行为（WebGL、键盘、file input 原生 change、对话框、Browser.close 退出码等）以 root 的
`node qa/real-check.mjs` / `node qa/webgl-check.mjs` 结果为准，见 qa/README.md。

## 6. 真实运行（root，danger-full-access，2026-12-21 22:04）

### 6.1 无头 WebGL：`node qa/webgl-check.mjs`

**7/7 配置全部可用**（Chrome 158.0.8127.109）；完整数据见 `webgl-matrix-real.json` 与 `qa/out/webgl/*.png`。
- 默认 `default-webgl-flags`（`--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`）：
  WebGL2，SwiftShader，`distinctColors=4`，`glError=0` → **有效、强制软件渲染、不依赖真实 GPU**。
- `swiftshader-only` / `angle-swiftshader-ignore-blocklist` / `swiftshader-plus-disable-gpu` /
  `swiftshader-no-gpu-sandbox`：均走 SwiftShader，OK。
- `no-webgl-flags` 与 `enable-unsafe-only`：本机走 NVIDIA GeForce RTX 5060（D3D11），OK（有 GPU 环境）。
- 每个配置清理：`killed=false, exited=true, exitCode=0, profileRemoved=true`。
- 另有 `real-check` 的 WebGL 步骤：WebGL2 + SwiftShader、4 色、`glError=0`；截图 `qa/out/real/webgl.png`
  （已用 read_image 目检：四象限红/绿/蓝/黄正确渲染，状态 "WebGL OK"）。

### 6.2 真实 Chrome 全能力验收：`node qa/real-check.mjs`（首轮 5/10 → 修复后复跑 10/10）

首轮（`real-run1-report.json`）通过：launch、webgl、interaction-clean、file-input、cleanup。
- file-input：真实 Chrome 158 上 `DOM.setFileInputFiles` **原生触发 change**（`nativeEvents.change=1`、
  `eventsDispatchedByHarness=false`）；`window.__fileInfo` 解码出 PNG 魔数 `89 50 4e 47 0d 0a 1a 0a`、64×64。
- cleanup：`Browser.close` 生效，`kill=false, exited=true, exitCode=0`，端口关闭、profile 删除、无僵尸。
- 首轮失败原因（均为脚本/URL 拼接问题，不是浏览器或协议能力问题）：
  1. mouse/keyboard：脚本误用 `page.waitFor(...)`（API 为 `page.wait`）→ 已全部替换；
  2. errors/dialog：`file://` URL 把 `?errors=1` 编码成 `%3F` → `pageUrl()` 拆分 file/query，且 `normalizeUrl`
     支持本地路径 `?query`/`#hash`；selftest 增加断言；
  3. dialog 等待在导航失败时遗留 unhandled rejection → `dialogDuring()` 用 AbortController + `.catch` 取消；
- 修复后 `node qa/selftest.mjs` 9/9 通过（新增 setFileInput 清空 input.value 回读兜底、--wait-after 测试）。

**复跑结果（root，danger-full-access，2026-12-21 22:09）：`node qa/real-check.mjs` 10/10 通过，5.1s**
（证据：`real-run2-success-report.json`、`qa/out/real/real-check-report.json`、`qa/out/real/*.png`）：
- launch：Chrome/158.0.8127.109，pid=125264，port=58714，DevToolsActivePort 存在；
- webgl：WebGL2 · SwiftShader（ANGLE Vulkan 1.3.0 SwiftShader Device (Subzero)）· 4 色 · `glError=0`；
- interaction-clean：标题/ready/延迟元素/console.log/无 pageError；视口截图 1440×900 + **fullPage 截图 1440×1600**；
- mouse：`{mousemove:7,mousedown:2,mouseup:2,click:2,wheel:2}`，`targetClicks=2`，click `isTrusted=true`；
- keyboard：最终值 `Ab1中文`；keydown `A,b,1,!,Backspace,a,Enter,Tab`（8）与 keyup（8）；input 事件 6；
- file-input：`classic-markers.png`、size=1459、PNG 魔数 `89 50 4e 47 0d 0a 1a 0a`、64×64；原生 change=1；
  `eventsDispatchedByHarness=false`、`readbackCount=1`；
- console-and-pageerror：pageErrors=2（含 unhandledRejection=true）、console error/warning 捕获、Log error=1；
- dialog-dismiss / dialog-accept：confirm 分别返回 false / true，autoHandled=dismiss / accept；
- cleanup：`browserCloseRequested=true, killed=false, exited=true, exitCode=0`；进程退出、端口关闭、profile 删除。

### 6.3 应用主页面冒烟：`node qa/smoke.mjs --url http://127.0.0.1:8899/ --name app --wait-function ... --wait 500 --fail-on-error`

Lead 真实运行（Chrome 158，server 端口 8899，2026-12-21 22:10）：**exit=0 通过**；证据 `app-smoke-report.json`、
`app-smoke-initial.png`（已用 read_image 目检：2D 展开图、3D 预览、工具栏/图例/按钮正常渲染）。
- 标题 `苔原旅人 · 皮肤工坊`；3 个可见 canvas、66 按钮、10 input；pageInfo `bodyTextLength=290`；
- 鼠标自动安全点 `h2#title3d`@(720,135)（避开绘制型 canvas）；`mousemove=7, mousedown=1, mouseup=1, click=1, wheel=2`，`mouse.ok=true`；
- console=0、pageErrors=0；网络 3 请求（`/`、`/api/health`、`/favicon.ico`）均成功；
- `logs` 仅 4 条 `warning/rendering`（SwiftShader `GPU stall due to ReadPixels` 性能提示，非 error）；
- cleanup：`browserCloseRequested=true, killed=false, exited=true, exitCode=0`，profile 删除、端口释放、无僵尸。

至此：真实 Chrome 全能力验收 10/10、WebGL flags 7/7、mock 自测 9/9、fixtures 校验通过、应用主页面冒烟通过。
