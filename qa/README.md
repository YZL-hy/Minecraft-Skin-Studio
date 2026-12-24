# qa/ — MC 皮肤工坊：零依赖浏览器自动化测试基础设施

> 写作用域：**仅 `qa/`**（不修改 `MC皮肤工坊/`、`design/`）。
> 硬性约束：**零 npm install / 零 pip install / 不下载、不安装任何软件**。
> 仅使用本机 Chrome/Edge、Node 24 内置能力（`WebSocket`、`fetch`、`child_process`、`fs`）、Python 3.15 + Pillow。
> 禁止 Playwright / Puppeteer / Selenium 等任何第三方依赖；`qa/` 下没有 `package.json` / `node_modules`。

> **公开版本说明**：本仓库是 v1.1.0 的公开快照。为保护隐私，文档与 `qa/out/` 历史记录中的本机用户名、桌面目录及临时 profile 绝对路径已统一替换为 `C:\path\to\workspace` / `C:/path/to/workspace` 等占位路径，原本为 UTF-16LE 的 5 个日志/证据文件已转为 UTF-8；应用代码、测试脚本、测试数据与技术结论未改动。下文命令中的工作目录请替换为你自己的仓库根目录。

本目录提供一套可直接用于验收 MC 皮肤工坊的测试基础设施：

| 能力 | 文件 |
|---|---|
| 零依赖 CDP 客户端 + CLI（启动/导航/等待/evaluate/截图/鼠标/键盘/文件输入/console/pageerror/清理） | [`cdp.mjs`](cdp.mjs) |
| 真实 Chrome 全能力验收（WebGL / 鼠标 / 键盘 / file input / 错误 / 对话框 / 清理） | [`real-check.mjs`](real-check.mjs) |
| 无头 WebGL 有效 flags 矩阵 | [`webgl-check.mjs`](webgl-check.mjs) |
| 应用冒烟测试（初始截图 + 页面信息 + 安全选点鼠标/滚轮 + console/errors） | [`smoke.mjs`](smoke.mjs) |
| Tab 图层切换 + RGB/HSV 精细调色盘验收（真实 Chrome；73 项） | [`color-tab-check.mjs`](color-tab-check.mjs)、[`color-tab-report.md`](color-tab-report.md) |
| GitHub Pages 在线预览验收（根跳转、静态模式、官网 PlayerDB 回退） | [`pages-online-check.mjs`](pages-online-check.mjs)、[`pages-report.md`](pages-report.md) |
| 不依赖真实 Chrome 的协议/CLI/清理自测（mock CDP 服务器） | [`selftest.mjs`](selftest.mjs)、[`tests/mock-browser.mjs`](tests/mock-browser.mjs) |
| Pillow 测试贴图生成器 + 校验 | [`make-fixtures.py`](make-fixtures.py)、[`fixtures/`](fixtures/) |
| 最小 WebGL / 交互测试页 | [`testpages/`](testpages/) |

---

## 0. 最快上手（复制即用）

工作目录：`C:\path\to\workspace\projects\Minecraft皮肤编辑器`

```powershell
# 1) 不需要浏览器的自测：mock CDP + 真实子进程/端口/profile/清理（沙箱内可跑）
node qa/selftest.mjs

# 2) 重新生成/校验测试贴图（本机 Python + Pillow）
python qa/make-fixtures.py
python qa/make-fixtures.py --check

# 3) 真实 Chrome 全能力验收（需要在非受限终端 / danger-full-access 运行）
node qa/real-check.mjs

# 4) WebGL 有效 flags 矩阵（真实 Chrome）
node qa/webgl-check.mjs
node qa/webgl-check.mjs --browsers chrome,edge

# 5) 应用启动后（server.py）做冒烟验收
node qa/smoke.mjs --url http://127.0.0.1:8765/ --name app --wait 1200 --fail-on-error

# 6) 单次 CDP CLI：打开页面 + 等待 + 截图 + evaluate + 输出 JSON
node qa/cdp.mjs --url qa/testpages/interaction.html --wait-function "window.__ready === true" `
  --screenshot qa/out/interaction.png --eval "window.__eventCounts" --json

# 7) v1.1.0：Tab 切换编辑层 + RGB/HSV 精细调色盘验收（真实 Chrome；需要 danger-full-access）
node qa/color-tab-check.mjs
```

> v1.1.0 验收产物：`out/feature/color-tab-report.json`、`out/feature/*.png`、`out/feature/v11-smoke-report.json`；摘要见 [`color-tab-report.md`](color-tab-report.md)，精选截图在 `out/final/09`–`14`。
>
> GitHub Pages 在线预览验收产物：`out/pages/`、[`pages-report.md`](pages-report.md)；复现脚本 [`pages-online-check.mjs`](pages-online-check.mjs) 需要真实 Chrome 与公网，不属于 73 项离线套件。

> **重要环境说明**：在 DSH 的 `workspace-write` 沙箱中，Chrome/Edge 因命名管道/进程句柄被拒绝而**无法启动**
>（详见 §2 与 [`out/evidence/sandbox-block-note.md`](out/evidence/sandbox-block-note.md)）。
> 真实浏览器相关命令请在**非受限终端**（root 的 `danger-full-access`）运行；如果只能在本沙箱内执行，
> 可用 `--attach` 连接外部已启动的无头浏览器（见 §4.3）。

---

## 1. 交付物清单

```
qa/
├─ cdp.mjs                    零依赖 CDP 客户端/CLI（含 launch/attach/Page/CLI/清理）
├─ selftest.mjs               端到端自测（mock CDP + 真实子进程/端口/清理；9 项）
├─ real-check.mjs             真实 Chrome 全能力验收（WebGL/鼠标/键盘/文件/错误/对话框/清理）
├─ webgl-check.mjs            真实 WebGL flags 矩阵（7 组配置）
├─ smoke.mjs                  应用冒烟测试（截图/页面信息/鼠标滚轮/console/errors）
├─ color-tab-check.mjs        v1.1.0 Tab 图层切换 + RGB/HSV 调色盘验收（真实 Chrome，73 项）
├─ color-tab-report.md        v1.1.0 功能验收摘要与截图索引
├─ pages-online-check.mjs     GitHub Pages 预览验收（跳转、静态模式、官网 PlayerDB 回退；真实 Chrome + 公网）
├─ pages-report.md            GitHub Pages 源码部署验收摘要与证据索引
├─ make-fixtures.py           Pillow 标记贴图生成 + 逐像素校验 + manifest/README
├─ README.md                  本文件
├─ fixtures/
│  ├─ classic-markers.png             64×64 经典布局基底层标记（叠加层透明）
│  ├─ classic-overlay-markers.png     64×64 经典布局 + 1.8 叠加层洋红框标记
│  ├─ legacy-64x32.png                64×32 旧版格式标记（右臂/右腿可辨）
│  ├─ slim-markers.png                64×64 纤细手臂（3px）标记
│  ├─ *-preview.png                   10× 最近邻预览（透明处棋盘格）
│  ├─ manifest.json                   机器可读真源（UV 矩形/颜色/标签/叠加层/sha256）
│  └─ README.md                       贴图详细说明（由 make-fixtures.py 生成）
├─ testpages/
│  ├─ webgl.html / webgl.js           最小 WebGL 能力测试页
│  └─ interaction.html / interaction.js  鼠标/滚轮/键盘/文件/延迟/错误/对话框测试页
├─ tests/
│  └─ mock-browser.mjs                零依赖 mock CDP 浏览器（仅供 selftest/smoke 自测）
├─ out/                       测试产物（截图、报告、证据；可清理）
│  ├─ selftest-report.json / selftest.log
│  ├─ webgl-matrix.json / webgl/*.png（真实运行产物）
│  ├─ real/real-check-report.json / *.png（真实运行产物）
│  ├─ pages/                  GitHub Pages 预览验收产物（report、模式检查、在线回退、截图）
│  └─ evidence/               沙箱阻塞证据（sandbox-block-*）
└─ tmp/                       临时 profile（默认自动删除；保持为空）
```

---

## 2. 环境与实测状态（必读）

本机环境（生成/测试时）：

| 项 | 值 |
|---|---|
| OS | Windows（工作目录 `C:\path\to\workspace\projects\Minecraft皮肤编辑器`） |
| Node | v24.21.0（`WebSocket` / `fetch` 内置） |
| Python / Pillow | 3.15.2 / 13.0.0（本机自带，无安装） |
| Chrome | 158.0.8127.109（`C:\Program Files\Google\Chrome\Application\chrome.exe`） |
| Edge | 159.0.4402.72（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`） |

### 2.1 沙箱阻塞（已实测，附证据）

`qa-engineer` 子会话运行在 DSH `workspace-write` 沙箱中。Chrome/Edge 的 crashpad 与 Mojo IPC 依赖
命名管道/进程句柄，而沙箱 ACL 受限令牌拒绝这些操作，导致浏览器自终止：

- Chrome：`crashpad_client_win.cc: OpenProcess: 拒绝访问 (0x5)` + `crash server failed to launch, self-terminating`；
  加 `--no-sandbox` 后进一步 `FATAL:mojo\public\cpp\platform\platform_channel.cc:112 Check failed: . : 拒绝访问 (0x5)`。
- Edge：`crashpad_client_win.cc:457 OpenProcess: 拒绝访问 (0x5)` + `platform_channel.cc:187 Check failed`。
- 已尝试无效：`--disable-crash-reporter`、`--disable-breakpad`、`--no-sandbox`、`--disable-gpu-sandbox`、
  `--single-process`、`--in-process-gpu`、`--disable-gpu`、`--headless=old`、`--disable-features=MojoIpcz`、
  detached / `Start-Process`、Chrome 与 Edge。
- 证据：[`out/evidence/sandbox-block-note.md`](out/evidence/sandbox-block-note.md)、
  [`out/evidence/sandbox-block-real-launch.json`](out/evidence/sandbox-block-real-launch.json)、
  [`out/evidence/sandbox-block-webgl-matrix.json`](out/evidence/sandbox-block-webgl-matrix.json)。

**对照**：root 会话以 `danger-full-access` 实测无头 Chrome 可正常启动（核心参数：
`--headless=new --no-sandbox --disable-gpu --disable-crash-reporter --no-first-run --no-default-browser-check
--user-data-dir=<temp> --window-size=... --screenshot=<path> file:///...`）。
因此 `qa/cdp.mjs` 默认参数已包含 `--headless=new --no-sandbox --disable-crash-reporter --disable-breakpad`
（`--disable-gpu` 仅按需通过 `--extra-arg` 追加；WebGL 场景默认不传它）。

### 2.2 实测状态总表

| 验证项 | 运行环境 | 状态 | 证据 |
|---|---|---|---|
| 贴图生成 + 逐像素校验 + `--check` | 沙箱（Python+Pillow） | ✅ 通过（4 张皮肤，36/36/24/36 面；sha 一致） | `fixtures/manifest.json`、`fixtures/README.md`；`python qa/make-fixtures.py --check` |
| 贴图人工目检 | 沙箱 | ✅ 四张预览均用 `read_image` 检查，颜色/字母/方向标记/顶底图案/叠加层洋红框可辨 | `fixtures/*-preview.png` |
| `selftest.mjs`（mock CDP + 真实子进程/端口/清理） | 沙箱 | ✅ 9/9 通过 | `out/selftest-report.json`、`out/selftest.log` |
| `smoke.mjs --attach`（mock 页面） | 沙箱 | ✅ 通过（选点 `grid` → `div#app`；click/wheel/console 计数正确；`--fail-on-error` 退出 3） | `out/selftest/selftest-smoke-*.json` |
| `cdp.mjs` 启动失败诊断 + 清理 | 沙箱 | ✅ 退出 1，错误含沙箱提示；无残留 profile | `out/evidence/sandbox-block-real-launch.json` |
| `webgl-check.mjs` 沙箱内行为 | 沙箱 | ✅ 7/7 正确报告「无法启动」并退出 1 | `out/evidence/sandbox-block-webgl-matrix.json` |
| **无头 WebGL 有效 flags**（`webgl-check.mjs`） | root danger-full-access（真实 Chrome 158） | ✅ 7/7 配置可用；默认三件套走 SwiftShader（WebGL2，4 色，`glError=0`） | `out/webgl-matrix.json`、`out/webgl/*.png`、§6.2 |
| **真实 Chrome 全能力验收**（`real-check.mjs`） | root danger-full-access（真实 Chrome 158） | <!-- REAL_STATUS -->✅ **10/10 通过**（复跑）：launch / webgl / interaction-clean（含 fullPage 1440×1600）/ mouse / keyboard / file-input（原生 change=yes）/ console-and-pageerror / dialog-dismiss / dialog-accept / cleanup。首轮 5/10 的 mouse/keyboard/errors/dialog 失败均为脚本问题（`page.waitFor` 笔误、file URL query 编码、dialog 等待未取消），已修复并复跑验证。<!-- /REAL_STATUS --> | `out/real/real-check-report.json`、`out/real/*.png`、`out/evidence/real-run2-success-report.json` |
| 应用主页面冒烟（`smoke.mjs --url http://127.0.0.1:8899/`） | Lead，真实 Chrome 158（server 在 8899） | ✅ 通过：`exit=0`；1440×900 截图；3 canvas；console=0、pageErrors=0；鼠标/滚轮 OK（安全点 `h2#title3d`）；cleanup 正常。仅 WebGL 驱动 warning（ReadPixels 性能提示，非 error） | `out/app-report.json`、`out/app-initial.png` |

> 真实 Chrome 的行为细节（WebGL、键盘、file input 原生 change、对话框、`Browser.close` 退出码等）
> 以 `node qa/real-check.mjs` / `node qa/webgl-check.mjs` 的实测结果为准；mock 只覆盖协议/CLI/清理逻辑，
> **不验证**真实渲染、WebGL 与页面视觉。

---

## 3. 架构速览

```
  测试脚本（selftest / real-check / webgl-check / smoke / 你的脚本）
        │  import { launch, attach } / runCli
        ▼
  qa/cdp.mjs
   ├─ launch()  ── child_process.spawn(chrome/edge, 随机端口=0, 临时 user-data-dir, --headless=new)
   │                 ├─ 轮询 <profile>/DevToolsActivePort → port
   │                 ├─ GET /json/version、/json/list → page target
   │                 └─ WebSocket(page ws) → Page 对象
   ├─ attach()  ── 连接外部已启动的 http://host:port 或 page ws://（不拥有/不关闭浏览器）
   ├─ Page      ── 事件采集 + 等待 + evaluate + 截图 + 输入 + 文件 + 对话框 + 关闭
   └─ CLI       ── parseCli / runCli / 人类可读或 JSON summary
        │
        ├─ CDP WebSocket（Node 24 内置 WebSocket，零依赖）
        └─ WebSocket(browser ws) → Browser.close() → 等待退出 → taskkill 兜底 → 删除 profile
```

- 启动参数：`--headless=new --remote-debugging-port=0 --remote-allow-origins=* --no-sandbox
  --disable-crash-reporter --disable-breakpad --no-first-run ... --user-data-dir=<临时> --window-size=<viewport>`；
  默认追加 SwiftShader WebGL 三件套（可用 `--no-webgl-flags` / `webgl:false` 关闭）。
- Chrome 的 stdout/stderr 重定向到 `<profile>/browser.log`（文件描述符），不经过 pipe：
  既避免沙箱/受限环境下 pipe `EPERM`，也便于启动失败时自动附带日志尾部。
- 每次启动使用随机端口（`--remote-debugging-port=0`，端口由 Chrome 写入 `DevToolsActivePort`）
  与唯一临时 `user-data-dir`（默认 `qa/tmp/profile-<ts>-<rand>`），不干扰用户正在运行的 Chrome 实例。
- 默认关闭浏览器时：`Browser.close`（browser 级 WS）→ 等待子进程退出 → 无响应则 page WS 再发一次
  `Browser.close` → 仍无响应则 `taskkill /PID <pid> /T /F`（POSIX：进程组/SIGKILL）→ 重试删除 profile。
  同时注册 `process.once('exit')` 兜底杀子进程；CLI 捕获 SIGINT/SIGTERM 清理。
- 不打开任何可见浏览器窗口：只使用 `--headless=new`；`--attach` 只连接用户/外部已启动的无头实例。

---

## 4. `qa/cdp.mjs` CLI

### 4.1 用法

```text
node qa/cdp.mjs --url <url|本地html路径> [选项]
node qa/cdp.mjs --attach <http://127.0.0.1:9222> [--url <url>] [选项]
```

`--url` 支持：
- `http://` / `https://` / `file://` / `data:` 等完整 URL；
- `localhost:8765`、`127.0.0.1:8765/path`（自动补 `http://`）；
- 本地 HTML 路径（如 `qa/testpages/webgl.html`、`C:\...\interaction.html`）→ 自动转 `file://`。

### 4.2 选项

| 选项 | 说明 |
|---|---|
| `--url <url>` | 要打开的 URL 或本地 HTML 路径；也可作为第一个位置参数 |
| `--screenshot <path>` | 截图保存路径（PNG；自动创建目录） |
| `--full-page` | 整页截图（`Page.getLayoutMetrics` + `captureBeyondViewport`；配合 `--screenshot`） |
| `--viewport <WxH>` | 视口，默认 `1440x900` |
| `--wait <ms>` | 导航完成后额外等待（默认 0） |
| `--wait-until <load\|domcontentloaded\|networkidle\|none>` | 导航等待策略，默认 `load` |
| `--wait-selector <css>` | 等待元素 attached（可重复；在 `--wait` 之后执行） |
| `--wait-selector-visible <css>` | 等待元素可见（可重复） |
| `--wait-function <js>` | 等待自定义条件为真；表达式或 `() => ...`（自动调用；可重复） |
| `--wait-request <substr>` | 等待匹配的请求（**匹配已有请求**；可重复） |
| `--wait-response <substr>` | 等待匹配的响应（**匹配已有响应**；可重复） |
| `--wait-network-idle` | 等待网络空闲（`--network-idle-time`，默认 500ms） |
| `--eval-before <js>` | 在动作之前执行 JS（可重复） |
| `--eval <js>` | 在动作之后、截图之前执行 JS（可重复；结果在 `summary.evals`） |
| `--wait-after <ms>` | 在动作之后、`--eval`/截图之前额外等待（适合等异步加载/动画/上传解析） |
| `--wait-after-function <js>` | 在动作之后等待自定义条件为真（可重复；如等上传后的状态变化） |
| `--move <x,y>` | 鼠标移动（可重复；与 click/wheel/... 按出现顺序执行） |
| `--click <x,y>` | 鼠标左键点击（可重复，按顺序） |
| `--wheel <dx,dy>` | 滚轮（位置=上一次鼠标位置；无则视口中心；可重复） |
| `--press <key>` | 按键（`Enter`/`Tab`/`Escape`/`Backspace`/`ArrowDown`/`A` 等；可重复） |
| `--type <text>` | 键入文本（ASCII 走真实按键、非 ASCII 走 `insertText`；可重复） |
| `--file-input <sel=path>` | 给文件输入框设置真实文件（可重复；`#file=qa/fixtures/classic-markers.png`） |
| `--accept-dialogs` | 自动接受 alert/confirm/prompt（默认自动 dismiss） |
| `--browser <chrome\|edge\|path>` | 浏览器选择；默认自动探测 Chrome→Edge（也可 `CDP_BROWSER`/`CHROME_PATH`/`EDGE_PATH`） |
| `--timeout <ms>` | 单次 CDP 操作超时，默认 30000 |
| `--extra-arg <arg>` | 追加浏览器启动参数（可重复；写在默认参数之后，用于 flags 试验） |
| `--no-webgl-flags` | 不附加默认 SwiftShader 参数 |
| `--keep-profile` | 关闭后保留临时 user-data-dir（调试；路径会打印） |
| `--profile-dir <dir>` | 指定 user-data-dir |
| `--log <path>` | 浏览器 stdout/stderr 日志文件（默认 `<profile>/browser.log`） |
| `--attach <endpoint>` | 连接已启动浏览器（`http://host:port` 或 page 级 `ws://.../devtools/page/...`） |
| `--json` | 标准输出只输出 JSON summary |
| `--json-out <path>` | 同时把 JSON summary 写入文件 |
| `--fail-on-error` | 出现 pageerror / console.error（含 assert） / Log error 时退出码 3 |
| `--help, -h` / `--version` | 帮助 / 版本 |

**执行顺序**：导航 → `--wait` → `--wait-selector*` → `--wait-function*` → `--wait-request*` →
`--wait-response*` → `--wait-network-idle` → `--eval-before*` → 动作（严格按参数出现顺序） →
`--wait-after` → `--wait-after-function*` → `--eval*` → `--screenshot` → 汇总/关闭。  
**注意**：CLI 的 `--wait-request` / `--wait-response` 使用 `includeExisting: true`（匹配导航中已发生的请求/响应）；
若要等待「点击之后才发生」的请求，请用模块 API（先 `const p = page.waitForRequest(...)` 再触发动作）。

### 4.3 命令行示例

```powershell
# 打开应用首页并截图 + 输出 JSON（含 console/pageErrors）
node qa/cdp.mjs --url http://127.0.0.1:8765/ --screenshot qa/out/app-home.png --wait 800 --json

# 本地测试页：等待 ready、执行动作、eval、截图
node qa/cdp.mjs --url qa/testpages/interaction.html `
  --wait-function "() => window.__ready === true" `
  --move 150,110 --click 200,130 --click 240,261 --type "Hi" --press Enter `
  --file-input "#file=qa/fixtures/classic-markers.png" `
  --screenshot qa/out/interaction.png --eval "window.__eventCounts" --eval "window.__fileInfo" --json

# WebGL 测试页
node qa/cdp.mjs --url qa/testpages/webgl.html --wait-function "window.__webglReady === true" `
  --screenshot qa/out/webgl.png --eval "window.__webglResult" --json

# 错误页 + --fail-on-error → 退出码 3（仍输出 JSON 与已采集的 console/pageErrors）
node qa/cdp.mjs --url "qa/testpages/interaction.html?errors=1" --wait 600 --fail-on-error --json

# 连接外部已启动的无头浏览器（沙箱内可用；浏览器由外部终端启动）
node qa/cdp.mjs --attach http://127.0.0.1:9222 --url http://127.0.0.1:8765/ --screenshot qa/out/app-attach.png --json
```

外部启动无头浏览器示例（需在非受限终端；端口自定，注意不要暴露到公网）：

```powershell
$profile = Join-Path $env:TEMP ("qa-cdp-" + [guid]::NewGuid().ToString("N"))
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --headless=new --no-sandbox --disable-crash-reporter --no-first-run --no-default-browser-check `
  --remote-debugging-port=9222 --remote-allow-origins=* --user-data-dir="$profile" `
  --window-size=1440,900 --use-angle=swiftshader --enable-unsafe-swiftshader `
  --ignore-gpu-blocklist --disable-background-networking about:blank
# 然后在任意终端（含沙箱内）：
node qa/cdp.mjs --attach http://127.0.0.1:9222 --url qa/testpages/webgl.html `
  --wait-function "window.__webglReady === true" --eval "window.__webglResult" --json
```

> `--attach` 不拥有/不关闭外部浏览器：CLI 结束只断开 page WebSocket；请在外部手动结束进程并删除 profile。
> 一个 page target 只应有一个调试客户端；不要同时打开 DevTools 或其他自动化工具。

### 4.4 退出码

| 退出码 | 含义 |
|---|---|
| 0 | 成功（未命中 `--fail-on-error`） |
| 1 | 运行失败：启动/导航/等待/evaluate/动作/文件不存在等异常 |
| 2 | 参数错误（未知选项、缺值、格式错误、缺 `--url` 且无 `--attach`） |
| 3 | `--fail-on-error` 命中（pageerror / console.error/assert / Log error） |

失败时：人类模式打印 `✖ 错误` + 已采集的 console/pageErrors/Log/network/cleanup；`--json` 输出带
`ok:false, error:{message,...}` 的 summary，仍尽量包含已采集信息；退出前一定尝试关闭页面并清理进程/profile。

### 4.5 JSON summary 字段（`--json` / `--json-out`）

```jsonc
{
  "ok": true,                       // 仅表示 harness 流程成功，不代表页面无错误
  "harness": { "name": "qa/cdp.mjs", "version": "1.0.0" },
  "url": "...", "finalUrl": "...", "title": "...",
  "browser": { "name": "chrome", "product": "Chrome/158...", "protocolVersion": "1.3",
               "pid": 1234, "port": 54321, "owned": true, "executablePath": "...", "targetId": "..." },
  "viewport": { "width": 1440, "height": 900, "deviceScaleFactor": 1, "mobile": false },
  "screenshot": { "path": "...", "bytes": 12345, "width": 1440, "height": 900, "format": "png" },
  "waits": [ { "type": "selector|function|request|response|networkidle", ... } ],
  "actions": [ { "type": "move|click|wheel|press|type|file-input", ... } ],
  "evalBefore": [ { "expression": "...", "value": ... } ],
  "evals": [ { "expression": "...", "value": ..., "isUndefined": true? } ],
  "console": [ { "type": "log|info|warning|error|...", "text": "...", "args": ["..."], "url": "...", "line": 1, "column": 1, "at": 0 } ],
  "pageErrors": [ { "name": "Error", "message": "Error: ...", "text": "Uncaught", "url": "...", "line": 42, "column": 7, "frames": [...], "at": 0 } ],
  "dialogs": [ { "type": "confirm", "message": "...", "defaultPrompt": "", "url": "...", "autoHandled": "dismiss|accept" } ],
  "logs": [ { "level": "error|warning|info|...", "source": "network|javascript|...", "text": "...", "url": "...", "line": 0 } ],
  "network": { "requestCount": 2, "responseCount": 2, "failedRequests": [],
               "requests": [ { "method": "GET", "url": "...", "resourceType": "Document" } ],
               "responses": [ { "url": "...", "status": 200, "mimeType": "text/html" } ] },
  "errorChecks": { "pageErrorCount": 0, "consoleErrorCount": 0, "logErrorCount": 0,
                   "failedRequestCount": 0, "hasErrors": false },
  "failedByErrors": false,
  "cleanup": { "owned": true, "browserCloseRequested": true, "pageBrowserCloseRequested": false,
               "killed": false, "exited": true, "exitCode": 0, "signal": null,
               "profileDir": "...", "profileRemoved": true, "profileKept": false, "disconnected": false },
  "durationMs": 1234,
  "exitCode": 0,
  "error": { "message": "...", "name": "Error", "logPath": "..." }  // 仅失败时
}
```

- `line` / `column` 统一为 **1-based**（CDP 原始值为 0-based，已 +1）。
- `console` 的 `type` 统一：`console.warn` → `"warning"`（CDP 规范用词）。
- `--fail-on-error` 只检查：`pageErrors`、`console` 中 `type=error/assert`、`logs` 中 `level=error`；
  `network.failedRequests` 单独报告，不单独触发退出码 3（但通常伴随 `Log error`）。

---

## 5. `qa/cdp.mjs` 模块 API

```js
import { launch, attach, runCli, normalizeUrl, resolveKey } from './qa/cdp.mjs';

const page = await launch({ viewport: '1440x900', webgl: true });
try {
  await page.navigate('http://127.0.0.1:8765/');
  await page.waitForSelector('#app', { state: 'visible', timeout: 10000 });
  await page.waitForFunction(() => window.__ready === true);
  const title = await page.title();
  const shot = await page.screenshot({ path: 'qa/out/app.png', fullPage: true });
  console.log(title, shot.bytes, page.console, page.pageErrors);
} finally {
  console.log(await page.close()); // Browser.close → 等退出 → taskkill 兜底 → 删 profile
}
```

### 5.1 `launch(options)` / `attach(options)`

`launch(options)` 返回 `Promise<Page>`（拥有浏览器进程）：

| 选项 | 默认 | 说明 |
|---|---|---|
| `browser` | `auto` | `'chrome'` / `'edge'` / 可执行文件路径；环境变量 `CDP_BROWSER`、`CHROME_PATH`、`EDGE_PATH` 亦生效 |
| `executablePath` | — | 直接指定可执行文件（会跳过探测；测试可用 `process.execPath` + `executableArgs` 跑 mock） |
| `executableArgs` | `[]` | 可执行文件前置参数（测试/特殊包装用） |
| `viewport` | `1440x900` | `{width,height,deviceScaleFactor,mobile}` 或 `'WxH'` |
| `timeout` | `30000` | 单次 CDP 操作超时 |
| `launchTimeout` | `30000` | 等待启动/DevToolsActivePort 的超时 |
| `webgl` | `true` | 是否追加 SwiftShader 三件套 |
| `extraArgs` | `[]` | 追加浏览器参数（写在默认参数之后；后出现者覆盖） |
| `profileDir` | `qa/tmp/profile-<ts>-<rand>` | user-data-dir；关闭后默认删除 |
| `keepProfile` | `false` | 保留 profile（调试） |
| `logPath` | `<profile>/browser.log` | 浏览器 stdout/stderr 日志 |
| `dialogAction` | `'dismiss'` | `'dismiss'` / `'accept'` / `'ignore'`（`ignore` 时需自行 `page.handleDialog()`） |
| `dialogPrompt` | — | prompt() 自动接受时的输入 |
| `browserName` | — | 覆盖 summary 中的浏览器名（测试用） |

`attach({ endpoint, timeout, dialogAction, viewport? })`：
- `endpoint`：`http://127.0.0.1:9222`、`host:port`，或 page 级 `ws://.../devtools/page/...`；
- 读取 `/json/version` + `/json/list`，选第一个 page target（没有时尝试 `PUT /json/new?about:blank`）；
- 不拥有浏览器：`page.close()` 只断开 WS，返回 `cleanup.disconnected=true`；
- 默认不改视口；若传 `viewport` 则 `setViewport`；否则从 `innerWidth/innerHeight` 读取。

### 5.2 `Page` 属性

| 属性 | 说明 |
|---|---|
| `page.url` | 当前 URL（由 `Page.frameNavigated` / 同文档导航更新） |
| `page.browser` | `{name, product, protocolVersion, pid, port, owned, executablePath, profileDir, userAgent, targetId, ...}` |
| `page.viewport` | 当前视口 `{width,height,deviceScaleFactor,mobile}` |
| `page.console` | `{type,text,args,url,line,column,at}[]`（实时累积） |
| `page.pageErrors` | `{name,message,text,url,line,column,frames,at}[]`（未捕获异常与未处理 Promise 拒绝） |
| `page.logs` | `Log.entryAdded`：`{level,source,text,url,line,at}[]` |
| `page.dialogs` | `{type,message,defaultPrompt,url,autoHandled,at}[]` |
| `page.requests` / `page.responses` / `page.failedRequests` | 网络记录（`{requestId,url,method,resourceType,...}` / `{url,status,mimeType,...}`） |
| `page.dialogAction` | `'dismiss'`/`'accept'`/`'ignore'`；可在运行中修改，下一次 dialog 生效 |
| `page.closed` | 是否已关闭 |
| `page.requests` 等为普通数组，可随时读取/断言 | |

### 5.3 事件（`page.on(event, fn)` 返回取消函数）

- 原始 CDP 事件名：`page.on('Page.loadEventFired', ...)`、`page.on('Network.responseReceived', ...)` 等；
- 语义事件：`console`（entry）、`pageerror`（entry）、`log`（entry）、`request`（req）、`response`（res）、
  `requestfailed`（entry）、`dialog`（entry）、`close`（closeInfo）、`disconnected`（信息）、`crash`。
- `page.waitForEvent(event, { predicate, timeout, signal })`：等待某个事件；`predicate` 接收事件载荷。

### 5.4 等待 API

| 方法 | 说明 |
|---|---|
| `page.wait(ms)` | 简单等待 |
| `page.navigate(url, {waitUntil, timeout, referrer, idleTime})` | 导航并等待；`waitUntil`: `load`（默认）/`domcontentloaded`/`networkidle`/`none`/`commit`；同文档 hash 导航不等待 load；`errorText` 抛错 |
| `page.goto(...)` | `navigate` 别名 |
| `page.waitForLoad({timeout})` | 等待 `Page.loadEventFired`（需在触发导航前调用） |
| `page.waitForSelector(selector, {state, visible, timeout, interval})` | `state`: `attached`（默认）/`visible`/`detached`/`hidden`；`visible:true/false` 为别名；每 100ms 轮询；导航导致的执行上下文销毁自动重试 |
| `page.waitForFunction(fnOrExpr, {args, timeout, interval})` | 轮询至真值并返回该值；函数字面量字符串自动调用；用户函数抛错立即失败（上下文销毁类错误自动重试） |
| `page.waitForRequest(predicate, {timeout, includeExisting})` | `predicate`: 字符串（url 包含）/RegExp/函数/对象 `{url,method,resourceType}`；默认只等新请求 |
| `page.waitForResponse(predicate, {timeout, includeExisting})` | 同上；对象可含 `{url,status}`；函数/对象匹配 |
| `page.waitForNetworkIdle({timeout, idleTime=500})` | 直到无 in-flight 请求且 `idleTime` 内无网络活动；长轮询/SSE/WebSocket 不适用（WebSocket 不走 requestWillBeSent） |

超时报错会带上条件、已见请求/响应摘要或最后错误，便于定位。

### 5.5 `evaluate` / `evaluateHandle`

```js
await page.evaluate('1 + 1');                         // 2
await page.evaluate('document.title');                // 字符串
await page.evaluate('() => window.__ready === true'); // 函数字面量字符串自动调用
await page.evaluate((a, b) => a + b, { args: [2, 3] }); // 5
await page.evaluate('Promise.resolve(42)');           // 42（awaitPromise 默认 true）
await page.evaluate('NaN');                           // 'NaN'（unserializableValue 以字符串返回）
const h = await page.evaluateHandle((sel) => document.querySelector(sel), { args: ['#target'] });
await page.releaseObject(h.objectId);
```

- `expression` 为函数：序列化后在页面执行；**不能捕获 Node 端闭包变量**；参数经 `options.args` 以 JSON 传入。
- 字符串以 `function` / `() =>` / `async () =>` 等函数字面量开头时自动调用；IIFE（`(() => {...})()`）按表达式执行。
- `Runtime.evaluate` 异常会抛出 `EvaluationError`（`err.exceptionDetails`、`err.expression`）。
- 返回值按 CDP `returnByValue` 返回（可 JSON 序列化）；DOM 节点/函数等不可序列化对象请用
  `evaluateHandle` + `returnByValue:false`；`evaluate` 对非可序列化对象返回 `undefined`。
- `options`：`{args, timeout, awaitPromise=true, returnByValue=true, userGesture=true}`。
- 大对象注意 JSON 序列化；`page.evaluate('window.__mockStats')` 之类返回对象可直接读取。

### 5.6 截图

```js
const shot = await page.screenshot({
  path: 'qa/out/app.png',   // 可选；自动 mkdir；返回 base64 + 保存文件
  fullPage: false,          // true → 内容整页（getLayoutMetrics + clip + captureBeyondViewport）
  format: 'png',            // 'png' | 'jpeg' | 'webp'
  quality: 90,              // jpeg/webp
  clip: {x, y, width, height, scale: 1},
});
// shot = { base64, path, bytes, format, width, height }
```

- 始终返回 `base64`（即使不传 `path`；此时 `path=null, bytes=null`）。
- `fullPage:true` 的 `width/height` 为内容尺寸（CSS px）；普通截图为视口尺寸。
- 截图在 `fromSurface:true` 下抓取渲染表面；headless + SwiftShader 下可用。

### 5.7 鼠标 / 滚轮

坐标均为**视口 CSS 像素**（左上角 `(0,0)`，与截图/视口一致）。

```js
await page.mouseMove(x, y, { steps: 8 });       // 可插值多步，产生 mousemove
await page.mouseDown({ x, y, button: 'left' }); // 按下并保持
await page.mouseUp({ x, y, button: 'left' });   // 抬起；同一位置 left → click
await page.click(x, y, { button: 'left', clickCount: 1, delay: 0 });
await page.wheel(x, y, { deltaX: 0, deltaY: 120 });
const c = await page.elementCenter('#target');  // scrollIntoView + getBoundingClientRect → {x,y,width,height}|null
await page.clickSelector('#target');            // 滚到元素中心并点击（推荐对按钮/输入框使用）
await page.mousePosition();                     // {x,y,buttons}
```

- `button`: `left|right|middle|back|forward`；`buttons` 位掩码自动维护（move 携带当前按键，up 清除）。
- `clickSelector` 会 `scrollIntoView({block:'center'})` 后重新取坐标；元素被遮挡/固定定位/0 尺寸时会报错或点到覆盖物。
- 鼠标事件在 headless 下不经真实光标；页面应能收到 `mousedown/mouseup/click`（已由测试页与 real-check 验证）。

### 5.8 键盘

```js
await page.press('Enter');                 // 按下+抬起
await page.press('A');                     // 自动 Shift（modifiers=8）
await page.press('a', { modifiers: 2 });   // Ctrl+A（不插入文本）
await page.type('Ab1!');                   // 逐字符真实按键
await page.type('中文');                   // 非 ASCII → Input.insertText
await page.press('Tab');
await page.insertText('直接插入');          // Input.insertText
await page.keyDown('Shift'); await page.keyUp('Shift'); // 手动按住
```

- 支持：单字符（字母/数字/US 标点/空格）、`Enter/Tab/Escape/Backspace/Delete/Insert/Home/End/PageUp/PageDown/
  ArrowLeft/ArrowUp/ArrowRight/ArrowDown/F1..F12/Shift/Control/Alt/Meta/CapsLock`，以及别名
  `Esc/Return/Del/Ctrl/Cmd/Command/Left/Right/Up/Down`。
- `modifiers` 位：Alt=1、Ctrl=2、Meta=4、Shift=8。大写字母与需要 Shift 的标点会自动置 Shift。
- 含 Ctrl/Alt/Meta 的组合键不发送 `text`（避免 Ctrl+A 插入 "a"）。
- `type()`：ASCII 可打印字符 → 真实 `keyDown/keyUp`；`\n`/`\r` → Enter；`\t` → Tab；非 ASCII → `insertText`；
  其他控制字符忽略。`<input type="text">` 中 Enter 不产生换行（HTML 行为）；需要换行请用 `<textarea>`。
- 仅 US 键盘布局；不处理输入法/组合键/死键/非拉丁键盘布局；`insertText` 不产生 keydown。
- `keyDown` 会记录并发送；`keyUp` 需与 `keyDown` 配对（`press` 自动配对）。

### 5.9 `setFileInput(selector, files, {timeout})`

```js
const r = await page.setFileInput('#file', 'qa/fixtures/classic-markers.png');
// r = { selector, files:[abs...], names:['classic-markers.png'], count:1,
//       readbackCount:1, inputClearedByPage:false, inputType:'file', multiple:false,
//       eventsDispatchedByHarness:false|true, nativeEvents:{input,change} }
const r2 = await page.setFileInput('#file', ['a.png', 'b.png']); // input 需带 multiple
await page.setInputFiles('#file', '...'); // 别名
```

- 校验文件存在且是普通文件；选择器找不到/不是文件输入框 → 抛错。
- 用 `Runtime.evaluateHandle` 取元素 `objectId`，发 `DOM.setFileInputFiles`（真实绝对路径），再回读 `input.files`。
- **事件兼容**：不同 Chrome 版本对 `DOM.setFileInputFiles` 是否原生触发 `input/change` 不一致。harness 会先装
  捕获期探针，等待原生 `change`（最多 ~240ms）；若未触发，则补发 `input` + `change`（`bubbles:true`），
  并在结果中标记 `eventsDispatchedByHarness:true`。探针随后清理。
  真实 Chrome 158 实测原生触发（`nativeEvents.change=1`，未补发）；mock 不原生触发，覆盖补发分支。
- **应用清空 input.value 的兜底**：部分应用（如 MC皮肤工坊的 `loadLocalFile`）在 change 处理完成后会
  `input.value = ''`，此时再读 `input.files` 为空。`names/count` 始终返回“成功设置的文件”（回读不到时用请求文件
  列表兜底）；`readbackCount` 是回读时实际的 `input.files.length`，`inputClearedByPage=true` 表示页面已清空。
  CLI 的 `--file-input` 动作结果同样使用该兜底字段。
- 多个文件需 `<input multiple>`；单文件 input 传多个可能被截断或报错（以 Chrome 行为为准）。
- 支持隐藏的 `<input type=file>`（不需要可见/可点击）。
- 上传后的异步解析（如应用解码 PNG/升级旧版）不在 `setFileInput` 内等待：CLI 请加
  `--wait-after <ms>` 或 `--wait-after-function <js>`；模块调用请用 `page.waitForFunction(...)` 等条件。

### 5.10 对话框

- 默认 `dialogAction='dismiss'`：`alert/confirm/prompt/beforeunload` 打开时立即自动 dismiss/取消，
  记录到 `page.dialogs`（`autoHandled:'dismiss'`），避免页面 JS 永久阻塞。
- `dialogAction='accept'`（CLI `--accept-dialogs`）：自动接受；`prompt()` 可配 `dialogPrompt`。
- `dialogAction='ignore'`：不自动处理，需调用 `const p = page.waitForEvent('dialog'); ...; await page.handleDialog(true, 'text')`。
- 收到 `Page.javascriptDialogOpening` 后记录 `{type,message,defaultPrompt,url,autoHandled,at}` 并触发 `dialog` 事件。

### 5.11 关闭与进程清理

```js
const info = await page.close({ timeout: 5000 });
// info = { owned, browserCloseRequested, pageBrowserCloseRequested, killed, exited,
//          exitCode, signal, profileDir, profileRemoved, profileKept, disconnected }
```

顺序：
1. 通过 browser 级 WebSocket 发 `Browser.close`（browser WS 地址来自 `/json/version` 或 `DevToolsActivePort` 第二行）；
2. 等待子进程退出（`timeout`）；浏览器 WS 无响应时从 page WS 再发一次 `Browser.close` 并等待；
3. 仍未退出 → Windows `taskkill /PID <pid> /T /F`（失败则 `child.kill('SIGKILL')`）；POSIX 杀进程组/SIGKILL；
4. 关闭 page WS；
5. 重试删除临时 profile（`rmSync` 最多 ~1.5s；`--keep-profile` 时保留并返回路径）；
6. 移除 `process.once('exit')` 兜底钩子。
- `close()` 幂等；并发调用返回同一 Promise；关闭出错不抛出（记入 `closeInfo.error`），不掩盖主流程错误。
- 兜底已用 mock 验证：故意忽略 `Browser.close` 时，`close()` 走 taskkill，`killed=true`、进程退出、端口释放、profile 删除（`selftest` 第 5 项）。
- 进程退出钩子：即使脚本异常退出，`process.once('exit')` 也会同步杀子进程（不能保证删除 profile，但不会留 Chrome 僵尸）。
- 实测清理后：`@pid` 不存在、调试端口不可连、profile 目录不存在（mock 测试断言；真实 Chrome 由 `real-check.mjs` 的 cleanup 步骤断言）。

---

## 6. 无头 WebGL 验证

### 6.1 测试页 `qa/testpages/webgl.html`

自检内容（纯内联 + 本地 JS，无外部依赖/无网络）：

1. 尝试创建 WebGL2 → WebGL1（主画布），并在独立画布探测 `webgl2`/`webgl`/`experimental-webgl`；
2. 编译/链接 GLSL（WebGL2 用 `#version 300 es`，WebGL1 用 GLSL ES 1.00）；
3. 上传 2×2 程序化 RGBA 贴图（红/绿/蓝/黄）+ NEAREST 采样；
4. 绘制全屏四边形，`gl.finish()`，`readPixels` 采样四象限 + 中心，统计不同颜色数（要求 ≥3）与非黑样本（≥4）；
5. 记录 `VERSION/VENDOR/RENDERER/SHADING_LANGUAGE_VERSION/MAX_TEXTURE_SIZE`、`WEBGL_debug_renderer_info`
   的 `UNMASKED_RENDERER/VENDOR`、上下文属性、`gl.getError()`、`isContextLost()`、`toDataURL` 前缀；
6. 结果写入 `window.__webglResult`，完成标记 `window.__webglReady = true`；页面 `#status` 显示 OK/FAILED，`#out` 显示 JSON。

运行：

```powershell
node qa/cdp.mjs --url qa/testpages/webgl.html --wait-function "window.__webglReady === true" `
  --screenshot qa/out/webgl.png --eval "window.__webglResult" --json
node qa/webgl-check.mjs                    # 7 组 flags 矩阵（Chrome）
node qa/webgl-check.mjs --browsers chrome,edge
```

### 6.2 WebGL 有效 flags（实测结果）

<!-- WEBGL_RESULTS_START -->
**实测环境**：Chrome 158.0.8127.109，root 以 `danger-full-access` 运行 `node qa/webgl-check.mjs`（2026-12-21）。
结果：**7/7 配置全部可用**；`qa/out/webgl-matrix.json` + `qa/out/webgl/chrome-*.png` 为证据。7 个配置全部
`webgl2`、`distinctColors=4`、`glError=0`、退出清理 `exitCode=0 / profileRemoved=true`。

| 配置 | 启动参数（除 harness 基础参数外） | primary | 实际 renderer（`UNMASKED_RENDERER`） | 结果 |
|---|---|---|---|---|
| `default-webgl-flags`（harness 默认） | `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` | webgl2 | `ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)` | ✅ 软件渲染（不依赖真实 GPU） |
| `no-webgl-flags` | 无 | webgl2 | `ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Laptop GPU (0x00002D59) Direct3D11 vs_5_0 ps_5_0, D3D11)` | ✅ 本机走硬件 GPU |
| `swiftshader-only` | `--use-angle=swiftshader --enable-unsafe-swiftshader` | webgl2 | SwiftShader（同 default） | ✅ |
| `angle-swiftshader-ignore-blocklist` | `--use-gl=angle --use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` | webgl2 | SwiftShader | ✅ |
| `swiftshader-plus-disable-gpu` | 默认三件套 + `--disable-gpu` | webgl2 | SwiftShader | ✅（`--disable-gpu` 仍能走 SwiftShader） |
| `enable-unsafe-only` | `--enable-unsafe-swiftshader` | webgl2 | NVIDIA RTX 5060（D3D11） | ✅ 本机走硬件 GPU（无 GPU 环境可作软件回退候选） |
| `swiftshader-no-gpu-sandbox` | `--use-angle=swiftshader --enable-unsafe-swiftshader --disable-gpu-sandbox` | webgl2 | SwiftShader | ✅ |

**结论（本机实测）**：
- 默认参数 `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` **有效**，强制走 SwiftShader
  软件渲染（WebGL2、4 色、`glError=0`）；满足「不依赖真实 GPU」的要求，已作为 `cdp.mjs` 的 `WEBGL_ARGS` 默认值。
- 备用/最小可用组合：`--use-angle=swiftshader --enable-unsafe-swiftshader`（软件）或仅
  `--enable-unsafe-swiftshader`（本机走 NVIDIA；无 GPU 环境可尝试软件回退）。`--use-gl=angle`、`--ignore-gpu-blocklist`、
  `--disable-gpu-sandbox`、`--disable-gpu` 在该组合下非必需，但都未破坏可用性。
- 若机器无真实 GPU：`no-webgl-flags` 这类依赖硬件的配置可能失败；请保留默认三件套（或至少 `--use-angle=swiftshader
  --enable-unsafe-swiftshader`），并运行 `webgl-check.mjs` 复核。
- `real-check.mjs` 的 WebGL 步骤同时通过：WebGL2 / SwiftShader / 4 色 / `glError=0`，截图见 `qa/out/real/webgl.png`。
  `classic-markers.png` 等 fixture 的 WebGL 贴图上传属于应用验收，另行测试。

> 说明：以上结果来自 root 的 danger-full-access 真实运行；`qa-engineer` 的 workspace-write 沙箱内 7 个配置均在
> 「启动浏览器」阶段失败（证据见 `out/evidence/sandbox-block-webgl-matrix.json`），因此沙箱内无法得出 flags 结论。
<!-- WEBGL_RESULTS_END -->

### 6.3 若 WebGL 确实不可用（替代验证方案）

若在非受限终端运行矩阵后仍有 `anyLaunched=true` 但 `anyOk=false`：

1. **先看诊断**：`out/webgl-matrix.json` 的 `rows[].result.contexts / errors / glError / contextCreationErrors`，
   以及 `qa/out/webgl/<browser>-<config>.png` 截图里的 `#status/#out`；再试 `--browsers edge` 与
   `--extra-arg --disable-gpu`、`--extra-arg --use-angle=swiftshader-webgl`（受本脚本默认三件套之外的候选）。
2. **在真实 GPU 机器上复核**：去掉 `--use-angle=swiftshader` 等（`webgl:false`）或直接运行
   `node qa/cdp.mjs --url qa/testpages/webgl.html --no-webgl-flags ...`；确认不是环境无 GPU + 软件回退被禁。
3. **应用侧的降级验收**（无 WebGL 时仍可做）：
   - 校验应用在 `canvas.getContext('webgl')/('webgl2')` 返回 `null` 时不崩溃，显示中文错误提示/2D 回退/上传仍可用；
   - 用 2D 画布或 DOM 层验证皮肤 UV 预览/贴图上传/文件选择等非 WebGL 路径；
   - 对 3D 数学/UV 拾取做纯函数单测（本仓库无测试框架，可用 `node` 直接 import 或 `assert` 脚本）；
   - 用 Playwright 等不在本项目约束内，不引入。
4. **不要用 mock 验证 WebGL**：`qa/tests/mock-browser.mjs` 不实现 GL，`real-check.mjs --skip-webgl` 可跳过 WebGL，
   仅用于验证 harness/交互/清理。

---

## 7. Fixtures（`qa/fixtures/`）

详见 **[`fixtures/README.md`](fixtures/README.md)**（由脚本生成，含完整 36 面颜色/标签/UV 表、叠加层表、校验说明）。

| 文件 | 尺寸 | 用途 | sha256（前 16 位） |
|---|---|---|---|
| `classic-markers.png` | 64×64 | 经典 4px 手臂；6 部位 × 6 面唯一颜色/标签/方向标记；基底层全不透明；叠加层透明 | `08f7d6068190b172` |
| `classic-overlay-markers.png` | 64×64 | 基底层同 classic + 1.8 叠加层每面洋红 1px 框+对角线（验证叠加层渲染/UV/开关） | `2b166e346e23f90d` |
| `legacy-64x32.png` | 64×32 | 旧版格式；头/躯干/右臂/右腿标记；右臂/右腿颜色+字母+方向标记+四肢带可辨；用于镜像补齐与 64×64 升级 | `e1b4355f1aa5c382` |
| `slim-markers.png` | 64×64 | 纤细 3px 手臂；手臂占 x40..54 / x32..46；用于 slim 布局与错误按 4px 处理的回归 | `d54b125ff755e9c8` |
| `*-preview.png` | 10× 最近邻 | 人工目检；透明处灰白棋盘格；含外框 | 见 manifest |
| `manifest.json` | — | 每个面 `{x,y,w,h,color,rgb,contrast,label,pattern}`、叠加层矩形、盒参数、sha256、统计 | — |

标记规则摘要：
- **唯一颜色**：36 色（6 部位 × 6 面），同部位/面在 classic/slim/legacy 中颜色一致；颜色按
  `[head, torso, right_arm, left_arm, right_leg, left_leg] × [front, back, left, right, top, bottom]` 顺序取 `PALETTE`。
- **方向标记**：顶行 `x=1..w-1` 为对比色，左上角 `(0,0)` 保持基色，右下角 `(w-1,h-1)` 为对比色 → 可检测镜像/翻转/旋转。
- **标签**（自绘 3×5 点阵，不依赖字体）：头 `HF/HB/HL/HR/HT/HD`、躯干 `TF/TB/TL/TR`、四肢侧面 `F/B/L/R`；
  顶/底面与躯干顶/底（8×4 放不下 5 行）用图案；四肢顶/底（4×4 或 3×4）用图案 + 唯一颜色。
- **顶/底**：顶面 = 居中实心对比块；底面 = 贯穿 X 对角线。
- **四肢部位带**：侧面第 9–10 行，手臂偶数局部列、腿奇数局部列画对比点（4px 宽也能分辨手臂/腿）。
- **纯基底层 fixture** 的叠加层区域全透明；`classic-overlay-markers.png` 的叠加层每面洋红框+对角线（其余透明）。
- 注意：`classic-markers.png` 的 `(0,0)` 属于头部基底层（`right` 侧面），为不透明标记；与 task-2 原创示例皮肤
  「左上角透明」的设计约定不同——标记图要求基底层每个面填满不透明。

校验与重新生成：

```powershell
python qa/make-fixtures.py           # 生成 + 逐像素校验 + 写 manifest/README
python qa/make-fixtures.py --check   # 只校验现有文件与 manifest/sha 一致
```

脚本内置断言：尺寸/RGBA、基底层全不透明、矩形不越界不重叠、36 色唯一、方向标记（左上/顶行/右下）、
标签与图案存在、叠加层/未使用像素透明、slim 窄臂区域透明、classic-overlay 基底层逐像素等于 classic 等。

3D 拾取/UV 核对建议：
- 用 `manifest.json` 反查每个 `(part, face)` 的 UV 矩形；拾取结果反查命中面。
- 采样点避开字形/方向标记（如近左上/右下角的基色区域以外的小块），或直接用面颜色做区域匹配。
- 旧版升级：断言左臂/左腿非透明且颜色/图案来自右臂/右腿调色板；右臂/右腿映射以应用规范为准，fixture 不预设
  整块复制还是逐面翻转，但右臂/右腿的字母+方向标记+四肢带+颜色足以区分不同实现。

---

## 8. 测试页（`qa/testpages/`）

### 8.1 `webgl.html` / `webgl.js`

见 §6.1。查询参数无；通过 `file://` 或 HTTP 均可运行，无外部资源。

### 8.2 `interaction.html` / `interaction.js`

固定布局（`1440×900` 视口下）：

| 元素 | 位置（CSS px） | 说明 |
|---|---|---|
| `#target` | left 80, top 80, 240×100 → 中心 `(200,130)` | 带 `tabindex` 的蓝色方块；点击计数 `window.__targetClicks` |
| `#text` | left 80, top 240, 320×42 → 中心 `(240,261)` | `<input type="text">`；`input` 事件计数 `window.__textInputCount` |
| `#file` | left 80, top 300, 420×38 | `<input type="file" accept="image/png">` |
| `#delayed` | ~350ms 后插入；left 80, top 390 | 验证 `waitForSelector`/`waitForFunction` |
| `#status` / `#log` | 右上 / 下方 | 人工查看用；`#log` 不拦截鼠标 |
| body | `min-height:1600px` | 可滚动，验证 wheel |

暴露状态（`evaluate` 断言用）：
- `window.__events`：最近 600 条 `mousemove/mousedown/mouseup/click/dblclick/contextmenu/wheel/keydown/keyup`
  （含 `x,y,button,buttons,deltaX,deltaY,key,code,modifiers:{shift,ctrl,alt,meta},target,trusted,t`）；
- `window.__eventCounts`：按类型累计（不受 600 上限影响）；
- `window.__targetClicks`、`window.__textInputCount`、`window.__ready`（~700ms 变 true）、
  `window.__delayedPresent`、`window.__lastEvent`；
- `window.__fileInfo`：文件 `change` 后异步填充 `{count,names,sizes,types,lastModified,magicHex,width,height,ready,error}`；
  `magicHex` 为前 8 字节 PNG 魔数，`width/height` 由 `createImageBitmap` 解码；`ready` 置 true；
- `window.__dialogOpened` / `window.__dialogResult`：`confirm()` 是否打开及返回值。

查询参数：
- `?errors=1`：约 120ms 后输出 `console.log/info/warn/error`；200ms 抛未捕获 `Error('QA uncaught boom (errors=1)')`；
  260ms `Promise.reject(new Error('QA unhandled rejection (errors=1)'))`；并插入一个不存在的图片触发资源错误。
- `?dialog=1`：约 300ms 弹出 `confirm('QA confirm dialog?')`；自动 dismiss → `false`，accept → `true`。

说明：`qa/tests/mock-browser.mjs` 不加载上述 HTML/JS；它用 `vm` 模拟了同名状态与事件，仅用于协议/CLI/清理自测。

---

## 9. 自测与验收脚本

### 9.1 `qa/selftest.mjs`（沙箱内可跑；mock CDP + 真实子进程）

```powershell
node qa/selftest.mjs
```

测试项（9 项，全部通过，见 `out/selftest-report.json` / `out/selftest.log`）：

1. 静态工具：`normalizeUrl`（含本地路径 `?query`）/ `parseCli` / `resolveKey`；
2. `launch(mock)`：真实子进程、随机端口、`DevToolsActivePort`、`/json/list`、导航/load、等待
   （selector/function/request/response/networkidle）、evaluate（表达式/函数/args/Promise/异常/NaN/函数字面量/句柄）、
   截图（视口 + fullPage）、console、关闭、端口释放、进程退出、profile 删除、CLI summary.title/finalUrl 采集；
3. 鼠标/滚轮/键盘/文件输入：move(steps)/down/up/click/clickSelector/wheel、`type('Ab1!')`/Enter/Backspace/Ctrl+A/
   中文 insertText/Tab、`setFileInput`（事件补发、回读、缺失文件/选择器错误）；
4. `setFileInput` 回读兜底：模拟应用在 `change` 后清空 `input.value`（Mock 的 `--mock-clear-file-input`），
   断言仍返回设置的文件名/数量，`inputClearedByPage=true`、`readbackCount=0`；
5. 事件/错误/对话框/超时/恢复：confirm dismiss & accept、console/pageerror/Log、导航错误、
   selector/function/request/response 超时、无 load 导航超时后恢复；
6. `Browser.close` 无响应时兜底 taskkill + 清理 profile/端口；
7. CLI（`--attach`）：等待 → 动作（move/click/wheel/click/type/press/file-input）→ `--wait-after` /
   `--wait-after-function` → eval → fullPage 截图 → JSON summary；`--fail-on-error` 退出 3；`--accept-dialogs`；
   文件不存在退出 1；参数错误退出 2；`--help`；人类可读输出（含 title）；
8. `smoke.mjs --attach`（mock 页面）：初始截图、页面信息、安全选点、鼠标/滚轮探测、console、报告、
   `--fail-on-error` 退出 3；
9. fixtures manifest/sha256 与测试页/文件完整性。

mock 的边界：不渲染页面、不执行真实 DOM 布局/GL、不验证 WebGL、不验证 Chrome 真实事件语义；只验证
harness 的协议交互、CLI、等待逻辑、进程/端口/profile 清理。真实行为由 `real-check.mjs` 验证。

### 9.2 `qa/real-check.mjs`（真实 Chrome 全能力验收）

```powershell
node qa/real-check.mjs
node qa/real-check.mjs --browser edge
node qa/real-check.mjs --skip-webgl
node qa/real-check.mjs --json
```

步骤：
1. `launch`：owned 浏览器、pid/port、DevToolsActivePort；
2. `webgl`：打开 `webgl.html` → 等待 `__webglReady` → 断言 `__webglResult.ok`（含 renderer/context/glError/四象限）→ 截图 `webgl.png`；
3. `interaction-clean`：标题/`__ready`/`#delayed` 可见/console.log 捕获/干净页无 pageError → 视口截图
   `interaction-initial.png` + **整页截图** `interaction-full.png`（断言 1440×≥1600、PNG 魔数）；
4. `mouse`：多步 move、mouseDown/Up、clickSelector（中心 (200,130)）、wheel ±120 → 断言页面 `__eventCounts` 与
   `__targetClicks`、click 事件 `trusted` 且 target=`target`；
5. `keyboard`：点击聚焦 `#text` → `type('Ab1!')` → Backspace → `type('中文')` → Ctrl+A → Enter → Tab →
   断言最终值 `Ab1中文`、`input` 事件、Shift+A / `!` / Ctrl+A / Enter / Tab 的 keydown 与 keyup 计数；
6. `file-input`：`setFileInput('#file', qa/fixtures/classic-markers.png)` → 等待 `__fileInfo.ready` → 断言文件名/size/
   PNG 魔数 `89 50 4e 47`/`createImageBitmap` 64×64；记录原生 change 还是 harness 补发 → 截图 `interaction-after-input.png`；
7. `console-and-pageerror`：`interaction.html?errors=1` → 断言 pageErrors 含 `QA uncaught boom`、console.error 与
   console.warning 捕获；记录 Log errors 与 unhandled rejection 是否捕获；
8. `dialog-dismiss` / `dialog-accept`：`interaction.html?dialog=1`，断言 `confirm` 分别返回 `false`/`true` 且 `autoHandled` 正确；
9. `cleanup`：退出后检查 `browserCloseRequested=true`、`exited=true`、`exitCode=0`、`profileRemoved=true`、
   进程已退出（无僵尸）、端口不可连、profile 目录不存在。

产物：`out/real/real-check-report.json` + 截图（`webgl.png`、`interaction-initial.png`、`interaction-full.png`、
`interaction-after-input.png`）。退出码：0 全部通过；1 有失败；2 参数错误。

**真实运行结果（root，danger-full-access，Chrome 158.0.8127.109，2026-12-21 22:09）：✅ 10/10 通过，5.1s。**
证据：`out/real/real-check-report.json`、`out/evidence/real-run2-success-report.json`、`out/real/*.png`。

| 步骤 | 实测结果 |
|---|---|
| launch | Chrome/158.0.8127.109，pid=125264，随机端口 58714，`DevToolsActivePort` 存在 |
| webgl | **webgl2** · SwiftShader（ANGLE Vulkan 1.3.0 SwiftShader Device (Subzero)）· `distinctColors=4` · `glError=0` |
| interaction-clean | title=`QA Interaction Probe`；`__ready`/`#delayed` 可见；console.log 捕获；pageErrors=0；视口截图 1440×900、**fullPage 截图 1440×1600**（PNG 魔数正确） |
| mouse | `{mousemove:7, mousedown:2, mouseup:2, click:2, wheel:2}`；`targetClicks=2`；click 事件 `isTrusted=true`、target=`target` |
| keyboard | 最终值 `Ab1中文`；8 个 keydown（`A,b,1,!,Backspace,a,Enter,Tab`）与 8 个 keyup；`input` 事件 6；Shift+A/`!`/Ctrl+A 修饰键正确；中文走 `insertText` |
| file-input | 文件名 `classic-markers.png`、size=1459、PNG 魔数 `89 50 4e 47 0d 0a 1a 0a`、`createImageBitmap` 64×64；**原生 change=1**（`eventsDispatchedByHarness=false`、`readbackCount=1`） |
| console-and-pageerror | pageErrors=2（未捕获 `QA uncaught boom` + **unhandledRejection 已捕获**）；console 中 error/warning 均捕获；Log error=1（404 资源） |
| dialog-dismiss | `confirm('QA confirm dialog?')` → false；`autoHandled=dismiss` |
| dialog-accept | `confirm('QA confirm dialog?')` → true；`autoHandled=accept` |
| cleanup | `browserCloseRequested=true, killed=false, exited=true, exitCode=0`；pid 已退出、端口已关闭、profile 已删除（无僵尸） |

首轮（5/10）的问题均已修复并由复跑验证：`page.waitFor`→`page.wait` 笔误、`file://` + query 拼接、dialog 等待未取消。
`fullPage` 截图也在复跑中通过（1440×1600）。

### 9.3 `qa/smoke.mjs`（应用冒烟）

```powershell
node qa/smoke.mjs --url http://127.0.0.1:8765/ --name app `
  --wait-function "window.__skinStudio && window.__skinStudio.ready === true" --wait 500 --fail-on-error
node qa/smoke.mjs --url qa/testpages/interaction.html --wait-function "window.__ready === true" --name testpage
node qa/smoke.mjs --attach http://127.0.0.1:9222 --url http://127.0.0.1:8765/ --name app-attach
```

流程与产物：
- 启动/连接 → 打开 URL → `load` + `--wait`（默认 700ms）+ 可选 `--wait-selector` / `--wait-function` /
  `--wait-network-idle` → **初始截图** `out/<name>-initial.png` → 页面信息（title/readyState/视口/scrollHeight/
  canvas/visible canvas/button/link/input 数/正文长度）→ 鼠标测试 → 收集 console/pageErrors/Log/网络/对话框 →
  关闭清理 → 写 `out/<name>-report.json`，打印摘要。
- **安全选点**（启发式，避免误点按钮导致上传弹窗/跳转，也尽量避免点到绘制型 canvas 改动皮肤）：
  1) 优先在视口网格中找空白点：`elementFromPoint` 非交互（`closest('button,a,input,select,textarea,label,summary,[role=button],[role=link],[onclick],[contenteditable]')`
     为空且 cursor≠pointer）且**不是 canvas** → 用该点（点击空白容器通常无副作用）；
  2) 其次选可见 canvas 中心（若 canvas 被覆盖则取覆盖点，要求非交互）；
  3) 回退视口中心；若回退点仍命中交互元素，则**跳过点击**，只测 move + wheel；
  4) `--mouse-at x,y` 可指定坐标（按用户选择执行完整序列）。
  > 应用（MC皮肤工坊）的 2D/3D canvas 左键会绘制/拾取，若网格找不到非 canvas 空白点，可能落到 canvas；
  > 验收时可用 `--mouse-at` 指定空白坐标，或 `--no-mouse` 跳过；初始截图始终在鼠标测试之前保存。
- 鼠标序列：`mouseMove` 多步 → `mouseMove` 到点 → `mouseDown` → 40ms → `mouseUp`（click）→ `wheel(+120)` →
  `wheel(-120)`；页面需在捕获期收到事件（注入 `window.__qaSmoke` 探针，测完清理）。
- 退出码：0 成功；1 运行失败；2 参数错误；3 `--fail-on-error`（pageerror / console.error / Log error）；
  5 鼠标探测失败（`--no-strict-mouse` 降级为警告；`--no-mouse` 跳过；默认严格）。
- 注意：`--fail-on-error` 会把 `console.error`、资源 404 等算作失败；若应用有预期内错误日志，请不加或改用 `--json` 人工查看。
- 初始截图在鼠标测试前截取；若需点击后的画面，可用 `cdp.mjs --click ... --screenshot ...` 或扩展 smoke。

**应用实测（Lead，真实 Chrome 158，server 端口 8899，2026-12-21 22:10）**：`exit=0`，`out/app-report.json` + `out/app-initial.png`。
- 标题 `苔原旅人 · 皮肤工坊`；`readyState=complete`；3 个可见 canvas、66 个按钮、10 个 input；正文 290 字。
- 鼠标安全点自动选中 `h2#title3d`@(720,135)（grid 空白/非交互点，避开 2D/3D canvas）；`mousemove=7, mousedown=1, mouseup=1, click=1, wheel=2`，`mouse.ok=true`。
- `console=0`、`pageErrors=0`；网络 3 个请求（`/`、`/api/health`、`/favicon.ico`）全部成功、无 failed。
- `logs` 中有 4 条 `warning/rendering`：`[.WebGL-...]GL Driver Message ... GPU stall due to ReadPixels`（SwiftShader + 应用 3D 拾取 ReadPixels 的性能提示，非 error；`--fail-on-error` 不因此失败）。
- cleanup：`Browser.close` 生效、`exitCode=0`、profile 删除、无僵尸、端口释放。
- 截图目检：2D 展开图（苔原旅人示例）、3D 预览、WebGL 标签/工具栏/图例均正常渲染（见 `out/app-initial.png`）。

### 9.4 `qa/webgl-check.mjs`

```powershell
node qa/webgl-check.mjs
node qa/webgl-check.mjs --browsers chrome,edge --out-dir qa/out/webgl --json-out qa/out/webgl-matrix.json
```

- 7 组配置（见 §6.2）；每个配置独立启动/导航/等待/截图/关闭；输出每行状态与最终建议 flags，写 JSON。
- 退出码：0 至少一个配置 WebGL 可用；4 浏览器能启动但全部配置 WebGL 不可用；1 全部配置浏览器都无法启动；2 参数错误。
- 截图：`out/webgl/<browser>-<config>.png`；失败时截图仍会保存，便于查看页面上的 FAILED 诊断。

---

## 10. 已知限制与注意事项

### 10.1 环境/沙箱
- **DSH workspace-write 沙箱内无法启动 Chrome/Edge**（命名管道/进程句柄被拒）；这不是参数问题。请用
  danger-full-access/本机非受限终端，或 `--attach` 外部无头实例。详见 §2.1。
- 沙箱内 Node `spawn` 使用 pipe stdio 会 `EPERM`；`cdp.mjs` 已把浏览器输出重定向到文件（`<profile>/browser.log`）。
- 若外部 `--attach` 的浏览器退出/崩溃：CLI 会得到连接断开错误，但不会关闭该外部浏览器；请自行清理。
- **安全**：默认 `--no-sandbox` + `--remote-allow-origins=*` 仅适合本机、短时、访问受信测试页；不要对公网暴露调试端口，
  不要在不可信页面复用它。`--attach` 只连接本机/受信 endpoint。
- 不干扰用户日常 Chrome：唯一 user-data-dir + 随机端口，不会连接到已有用户 profile；也不会 kill 非本工具启动的进程
  （`taskkill` 只针对我们 spawn 的 pid 及其进程树）。
- 启动失败清理：自动 `taskkill /T /F`、删除 profile、打印浏览器日志尾部与沙箱提示；不会留下 Chrome 僵尸。
  进程异常退出由 `process.once('exit')` 兜底；SIGINT/SIGTERM 由 CLI 捕获优雅关闭。

### 10.2 harness/协议
- 只连接一个 page target（主 frame）；本工具未实现 iframe/OOPIF 深度遍历、多标签页/popup、worker、Service Worker 级操作。
- 未实现：网络请求拦截/改写/离线、请求体检查、下载管理、文件选择器（`Page.fileChooserOpened`）交互、触屏/拖拽、
  截图对比、视频录制、PDF/打印、无障碍树、性能 trace。
- `evaluate` 只返回可 JSON 序列化值；`undefined`→`undefined`；`NaN/Infinity/-0/BigInt`→字符串；DOM 节点用
  `evaluateHandle`；函数不能捕获 Node 闭包；args 必须 JSON 可序列化。
- `waitForFunction` 对用户函数抛错立即失败；导航上下文销毁类错误自动重试；`waitForSelector` 对所有错误重试至超时并带最后错误。
- `waitForRequest/Response` 只能看到 `Network.enable` 之后的流量；Service Worker 缓存命中可能不产生网络事件；
  WebSocket 帧不在此 API 范围；`waitForNetworkIdle` 对长轮询/SSE 不适用。
- 键盘为 US 布局；输入法/死键/组合输入不支持；`insertText` 无 keydown 事件。`<input>` 的 Enter 行为由 HTML 决定。
- 对话框默认自动 dismiss（避免阻塞）；依赖 confirm 确认的应用流程需 `dialogAction:'accept'` 或 `--accept-dialogs` /
  手动 handleDialog；`beforeunload` 也可能被自动处理。
- `setFileInput` 的 `change` 事件在不同 Chrome 版本可能行为不同；harness 探测后按需补发，结果中标记
  `eventsDispatchedByHarness`。若应用监听 `input` 而非 `change`，两者都会补发；若应用依赖 `isTrusted`，补发事件为 `false`
  （原生触发时为 `true`）——极少数要求可信事件的场景需真实文件选择器（未实现）。
  真实 Chrome 158 实测：`DOM.setFileInputFiles` **原生触发** `change`/`input`（`nativeEvents.change=1`），未走补发分支；
  mock 环境不原生触发，用于验证补发分支。两条路径均已覆盖。
- 剪贴板、权限（地理/通知/摄像头/麦克风）、认证、证书错误、跨域限制未特殊处理；按 Chrome 默认。
- `fullPage` 截图对超长页面（> 16384px 等）可能失败；超大图可能受 CDP/内存限制。
- 截图宽度/高度：普通截图为视口 CSS 尺寸（deviceScaleFactor=1）；fullPage 为内容尺寸；实际图片像素受 dsf 影响（固定 1）。
- 等待/元素坐标基于主 frame CSS 像素；`clickSelector` 对 fixed 元素、被遮挡元素、动画中元素、0 尺寸元素不可靠；
  需精确控制时用 `--click x,y` / `page.click(x,y)` 并配合截图/`elementCenter`。
- 超时：默认 30s（`--timeout`）；`--wait-function` 等不支持单独超时（统一用 `--timeout`）；导航 `waitUntil:'networkidle'` 也使用该超时。
- `--wait-request`/`--wait-response` CLI 只匹配已有（导航期间）请求；后续请求请用模块 API。
- `--json` 输出包含请求列表，可能较大；`--json-out` 可写文件。
- 真实 Chrome 启动参数包含 `--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints`；
  若应用依赖这些特性，可用 `--extra-arg` 覆盖/移除（Chrome 同一 flag 后者生效），或修改 `BASE_ARGS`。
- `--browser` 自动探测顺序 Chrome→Edge；也可直接传可执行文件路径；`--extra-arg` 写在默认参数之后。
- 高 DPI/缩放：强制 `--force-device-scale-factor=1` + dsf=1；如需 2x 截图请改 `deviceScaleFactor`/移除强制参数。
- 中文路径：`file://` 路径由 `pathToFileURL` 编码；Chrome 可读取；`--user-data-dir` 在 `qa/tmp`（工作区内）避免权限问题。
- 未实现页面加载失败后的自动重试/回退；`navigate` 抛错后可用 `page` 继续（如果连接仍在）。
- `--fail-on-error` 不把 `network.failedRequests` 单独计入；favicon/404 等通常同时产生 `Log error`，会触发。
- **WebGL warning 噪声**：应用 3D 拾取使用 `readPixels`，在 SwiftShader 下 Chrome 会输出 `Log.entryAdded`
  `level=warning, source=rendering`（`GPU stall due to ReadPixels`）。这是性能提示而非错误，`--fail-on-error`
  不会触发；`smoke`/`cdp` 的 `logs` 会记录（人类输出会显示 warning+error）。若希望输出干净，可在应用侧避免频繁
  `readPixels`，但不影响本 harness 的验收判定。
- 应用 `smoke` 的鼠标自动选点可能落在面板标题等非交互元素（如 `h2#title3d`）；这是预期安全行为。若需验证
  特定画布/按钮交互，请用 `--mouse-at x,y` 或 `cdp.mjs --click x,y`，并配合应用调试 API `window.__skinStudio`
  的 `pickAt/ getPixel/ getState` 做断言。

### 10.3 mock/自测
- mock 只模拟 cdp.mjs 用到的 CDP 子集；不会真正渲染、执行交互页面脚本、或验证 WebGL/像素；`mock` 的 DOM/事件是
  手工模拟，不能替代真实浏览器验收。
- `qa/tests/mock-browser.mjs` 的 WebSocket 服务端是手写 RFC6455 子集（文本帧/分片/ping/close），仅用于测试；
  不支持压缩扩展、二进制大帧等（Node 客户端默认不压缩）。
- `selftest.mjs` 中 `setFileInput` 的 `eventsDispatchedByHarness:true` 是 mock 不原生触发 change 时的预期；真实 Chrome 由
  `real-check.mjs` 记录实际路径（原生或补发）。
- `real-check.mjs` 的 `unhandledRejectionCaptured` 取决于 Chrome 对未处理 Promise 拒绝的 `Runtime.exceptionThrown` 上报；
  脚本对「未捕获异常 + console.error/warn」做严格断言，对 unhandled rejection 只记录不强制失败。
- 截图在 mock 模式下返回固定 fixture PNG（不是真实渲染）；仅验证 base64→文件保存、PNG 魔数、尺寸参数与 fullPage clip。

---

## 11. 故障排查

| 现象 | 处理 |
|---|---|
| `启动无头浏览器失败：浏览器进程提前退出` + crashpad/mojo 日志 | 你在受限沙箱内。改用非受限终端或 `--attach`。`--no-sandbox` 不能解决命名管道被拒。 |
| 找不到 Chrome/Edge | 传 `--browser "C:\Program Files\Google\Chrome\Application\chrome.exe"` 或设 `CDP_BROWSER`；自动探测还支持环境变量 `CHROME_PATH`/`EDGE_PATH`。 |
| `等待 DevToolsActivePort 超时` | 启动慢/被杀；查看 `<profile>/browser.log`（`--keep-profile` 或报错中给出的 `logPath`）；确认 profile 目录可写、端口未被策略拦截。 |
| 导航超时但浏览器正常 | 页面 load 事件被长资源/阻塞脚本拖住：用 `--wait-until domcontentloaded` + `--wait-selector`/`--wait-function`，或提大 `--timeout`。 |
| `waitForSelector` 超时 | 检查是否在 iframe/shadow DOM 内（不支持）；用 `--wait-function` 打印 `document.body.innerHTML`/查询结果定位；确认状态是 `visible` 还是 `attached`。 |
| 鼠标点击无效果 | 坐标是视口 CSS 像素；先 `elementCenter`/截图确认位置；元素可能被覆盖/在视口外；用 `clickSelector` 或提大等待。 |
| 输入没进入输入框 | 先点击输入框确认 `document.activeElement`；检查是否被禁用/只读；非 ASCII 用 insertText（应可）；定位键盘布局。 |
| 文件 input 没收到 change | `setFileInput` 会自动补发 input+change；若应用自己监听别的元素或校验 `isTrusted`，参见 §10.2。 |
| WebGL 不可用 | 跑 `webgl-check.mjs` 看矩阵与截图诊断；见 §6.3。 |
| 残留 Chrome / 端口占用 | 正常 `close()` 会清理；若强杀脚本，`process.exit` 钩子杀子进程；仍残留时可手动查 `qa/tmp/profile-*` 与报错里的 pid；`--keep-profile` 会打印 profile 路径。 |
| `--attach` 报 `fetch failed` | 外部浏览器未启动/端口不对/被防火墙拦；先用 `Invoke-WebRequest http://127.0.0.1:<port>/json/version` 验证。 |
| 截图空白/缺 canvas | 等待不足或渲染失败：加 `--wait`/`--wait-function`；检查 console/pageErrors；WebGL 场景先确认 `__webglResult.ok`。 |
| 中文路径/输出乱码 | PowerShell 控制台编码：`[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)`；脚本输出 UTF-8。 |

---

## 12. 与 task-3 要求的对应

| 要求 | 实现/证据 |
|---|---|
| 零依赖 CDP 客户端/CLI；child_process.spawn 启动无头 Chrome/Edge；随机端口；临时 user-data-dir | `cdp.mjs` `launch()`（`--remote-debugging-port=0` + `DevToolsActivePort`；`qa/tmp/profile-*`）；mock 自测与真实启动失败诊断均验证 |
| 通过 Node 内置 WebSocket 连接 `/json/list` page target | `WSConnection`（Node 24 内置 `WebSocket`）+ `/json/list` 选择 page target；mock 端到端通过；真实 Chrome 158 已实测启动/连接/导航/截图/关闭（`real-check` 首轮 launch/webgl/interaction-clean/file-input/cleanup 通过） |
| 等待页面/请求/选择器/自定义条件 | `navigate`/`waitForLoad`/`waitForSelector`/`waitForFunction`/`waitForRequest`/`waitForResponse`/`waitForNetworkIdle`/`waitForEvent`；mock 全部覆盖 |
| evaluate(JS) | 字符串/函数/args/awaitPromise/异常/NaN/函数字面量/句柄；mock 覆盖（真实 real-check 覆盖） |
| 截图（base64 + 保存文件） | `screenshot({path, fullPage, format, clip...})` 返回 `{base64,path,bytes,...}`；mock 验证 PNG 魔数/尺寸/fullPage clip |
| 鼠标 move/down/up/click、wheel、键盘、setFileInput（真实路径） | `mouseMove/mouseDown/mouseUp/click/clickSelector/wheel`、`keyDown/keyUp/press/type/insertText`、`setFileInput`；mock 覆盖；`real-check` 真实验收 |
| 收集 console 与 pageerror | `console`/`pageErrors`/`logs`/`dialogs`/网络；mock 覆盖（真实 real-check 覆盖） |
| 优雅关闭与进程/端口/profile 清理 | Browser.close → 等待 → page 兜底 → taskkill /T /F → 删除 profile；`process.exit` 钩子；mock 验证正常关闭 + 忽略 close 的兜底；真实由 `real-check` cleanup 步骤验收 |
| CLI `--url --screenshot --wait --eval` 等；可被 import | `runCli`/CLI + `export { launch, attach, Page, runCli, ... }`；selftest CLI 全流程 |
| WebGL 测试页 + 有效 flags + README | `testpages/webgl.html`+`webgl.js`、`webgl-check.mjs`、§6；真实 Chrome 158 实测 7/7 可用，默认三件套走 SwiftShader（WebGL2、4 色、`glError=0`）；沙箱阻塞证据另存 |
| fixtures：classic 64×64、legacy 64×32、slim；每面唯一颜色/图案；README | `make-fixtures.py` + `fixtures/`（4 张皮肤 + 预览 + manifest + README）；逐像素校验与 `read_image` 目检 |
| `smoke.mjs` 可用于后续应用页面验收 | `smoke.mjs`（截图/页面信息/安全鼠标/滚轮/console/errors/退出码）；mock 通过；**应用主页面实测通过**（Lead，真实 Chrome 158，端口 8899：exit 0、1440×900 截图、3 canvas、console 0、pageErrors 0、mouse OK、cleanup 正常），见 `out/app-report.json`、`out/app-initial.png` |
| 实际运行验证 harness 并确保无僵尸/端口残留 | 沙箱内：mock 全链路（9/9）+ 启动失败清理；真实 Chrome（root danger-full-access）：`real-check.mjs` **10/10**、`webgl-check.mjs` **7/7**；cleanup 断言进程退出/端口关闭/profile 删除（无僵尸），见 §2.2、§6.2、§9.2 |
| 写作用域仅 `qa/` | 所有文件均在 `qa/`；未修改 `MC皮肤工坊/`、`design/`；`qa/tmp/` 已清空，profile 自动删除 |

---

## 13. 给 Lead 的验收清单（应用就绪后）

```powershell
# 0) （非受限终端）先验 harness 与 WebGL（各约 20–40s）
node qa/real-check.mjs
node qa/webgl-check.mjs

# 1) 启动 server.py（task-1，127.0.0.1:8765；可用 --port 0 自动端口，按实际端口替换）
python MC皮肤工坊/server.py --no-open

# 2) 应用冒烟：初始截图 + console/pageErrors + 鼠标/滚轮 + 报告
node qa/smoke.mjs --url http://127.0.0.1:8765/ --name app `
  --wait-function "window.__skinStudio && window.__skinStudio.ready === true" --wait 500 --fail-on-error

# 3) 更细的交互验收（应用暴露了 window.__skinStudio 调试 API；先看 app-initial.png）
node qa/cdp.mjs --url http://127.0.0.1:8765/ `
  --wait-function "window.__skinStudio && window.__skinStudio.ready === true" --wait 500 `
  --screenshot qa/out/app-home.png `
  --eval "({title: document.title, responsive: !!document.documentElement.dataset.ready, state: window.__skinStudio.getState(), scene: window.__skinStudio.getSceneInfo(), view3d: window.__skinStudio.getView3D()})" --json

# 4) 上传 fixture 验收（应用有隐藏的 input#fileInput，change 事件会直接触发本地加载，无需先打开弹窗）
#    注意：--wait 在动作之前执行；上传后的异步解码/升级用 --wait-after-function 等状态变化。
#    应用加载完成后会清空 input.value；setFileInput 返回的 names/count 仍为请求文件（readbackCount=0、inputClearedByPage=true）。
node qa/cdp.mjs --url http://127.0.0.1:8765/ `
  --wait-function "window.__skinStudio && window.__skinStudio.ready === true" --wait 300 `
  --file-input "#fileInput=qa/fixtures/classic-markers.png" `
  --wait-after-function 'window.__skinStudio && window.__skinStudio.getState().source.kind === "local" && window.__skinStudio.getState().skinName === "classic-markers"' `
  --eval "({name: window.__skinStudio.getState().skinName, badge: window.__skinStudio.getState().skinBadge, model: window.__skinStudio.getState().model, source: window.__skinStudio.getState().source, webglOK: window.__skinStudio.getState().webglOK, pixel00: window.__skinStudio.getPixel(0,0), pixelHeadFront: window.__skinStudio.getPixel(8,8)})" `
  --screenshot qa/out/app-after-upload.png --json

# 5) 旧版 / slim / 叠加层 fixture 同理；旧版 64×32 上传后检查 __skinStudio.getPixels().length === 64*64*4、
#    左臂/左腿区域与 model 状态；叠加层可用 __skinStudio.setLayer('overlay') 后截图/取像素
```

验收时请重点看：`out/app-initial.png`、`out/app-report.json` 的 `console`/`pageErrors`/`logs`/`mouse`/`cleanup`；
`smoke` 的 `--fail-on-error` 退出码；`real-check` 的步骤与 `cleanup`；`webgl-check` 的有效配置表。

应用现有调试接口（来自 `MC皮肤工坊.html`，只读参考；如后续改动以应用为准）：
`window.__skinStudio.ready`、`getState()`（`webglOK/model/source/skinName/skinBadge/layer/...`）、`getPixels()`、
`getPixel(x,y)`、`getRegionAt(x,y)`、`getSceneInfo()`、`getView2D()`、`getView3D()`、`projectModelPoint`、
`pickAt(clientX, clientY, layer)`、`setTool`/`setLayer`/`setMirror`/`switchModel`/`convertArms`、`undo`/`redo`、
`applyRawPixels`、`loadDemoSkin`/`loadBlankSkin`、`readDraftRaw`/`clearDraft` 等。
- 首次加载若浏览器里已有草稿，应用会弹出「发现上次的草稿」对话框；干净 profile 默认载入示例皮肤。
- `#fileInput` 是隐藏的 `<input type=file>`，`change` 监听器直接调用本地加载；`DOM.setFileInputFiles` 会触发。
- 2D/3D canvas 左键可能绘制/拾取：用 smoke 时若自动选点落到了 canvas，可加 `--mouse-at x,y` 指空白处或 `--no-mouse`；
  smoke 的初始截图在鼠标动作之前保存。

---

## 14. 参考与附注

- 贴图 UV 公式、各面颜色/标签/叠加层表：见 [`fixtures/README.md`](fixtures/README.md) 与 [`fixtures/manifest.json`](fixtures/manifest.json)。
- 沙箱阻塞证据：见 [`out/evidence/sandbox-block-note.md`](out/evidence/sandbox-block-note.md)。
- 自测报告：见 [`out/selftest-report.json`](out/selftest-report.json)。
- 本次实现未使用任何 npm/pip 安装、未下载任何软件；仅调用本机 `node`、`python`、Chrome/Edge。
- 如需清理测试产物：删除 `qa/out/` 下报告/截图与 `qa/tmp/` 内容即可（不影响脚本与 fixtures）。
