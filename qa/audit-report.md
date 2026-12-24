# MC 皮肤工坊 · 独立需求审查报告

- 审查角色：独立审查员（不参与实现；未修改应用、服务器、QA 代码；只写本报告）
- 审查对象（冻结构建）：`MC皮肤工坊/MC皮肤工坊.html` — **236,337 bytes**，SHA-256 `21f3bd4d87f39850bec35406b77e1cd23df8599bfa9e6938439818ce1e8ffb59`，mtime `2026-12-21 22:27:48 +08:00`
- 配套交付：`MC皮肤工坊/server.py`、`MC皮肤工坊/启动皮肤工坊.bat`、`MC皮肤工坊/使用说明.md`、`dev/` 源码与 `design/demo-skin.png`
- 审查时间：2026-12-21 22:15–22:40（Asia/Shanghai）
- 审查方法：逐行读源码；独立重建交付 HTML；Node VM 抽取纯函数做断言；Python import `server.py` + 临时回环端口做 HTTP/安全测试；对既有截图做像素级差分；交叉核对 `dev/probe*-results.json`、`qa/out/` 与文档。**未启动 Chrome、未下载/安装任何软件**。

> **后续版本说明（v1.1.0）**：本报告审查对象是 v1.0.0 冻结构建（236,337 bytes，SHA-256 `21f3bd4d…1e8ffb59`）。之后应用新增了 `Tab` 切换基础层/叠加层与 RGB/HSV 精细调色对话框，构建更新为 v1.1.0（274,004 bytes，SHA-256 `a06d9dfc…c72f50`）；追加的真实浏览器验收见 [`color-tab-report.md`](color-tab-report.md) 与 `out/feature/color-tab-report.json`。本报告原文、结论与数字保留为 v1.0.0 的审查记录；v1.1.0 的增量功能未经过同等范围的独立复审。

---

## 1. 结论

## **通过**

- **没有未解决的“必须修复”缺陷。** 用户明确要求与后续选择逐条有实现、有证据；关键边界（UV/朝向、64×32、手臂布局、镜像、桶/笔刷/透明度、撤销语义、草稿、加载错误、服务端白名单与路径、XSS、响应式）经独立核对成立。
- 审查过程中确实发现了 **十余项真实问题**（其中 4 项功能性：3D 双击误重置、撤销语义回退模型、本地/PlayerDB 纤细识别缺口、`detectSlimLayout` 行范围错误；其余为最近颜色、并发提交、错文件面板、文本可选、文档等），均在代码冻结前由实现方修复；本报告按冻结版本重新验证，全部通过（见 §3、§4、§7）。
- 剩余事项均为 **已声明的限制、残余风险或非阻断建议**（见 §5、§6），不影响核心需求验收。
- 需要提醒的证据链问题（不是当前缺陷）：`qa/out/real/real-check-report.json` 的 10/10 与 `qa/out/webgl-matrix.json` 的 7/7 是 **浏览器 harness 能力验收**，不是功能验收；功能验收证据是 `dev/probe4/5/6/7`、`qa/out/final/` 截图与 `qa/out/evidence/interaction/`。旧 `probe6-results.json` 的 `ctrlWheel` 记录来自修复前构建，已由 `ctrl-wheel-probe.json` 覆盖（见 §6）。

---

## 2. 逐条需求 / 选择对照

图例：✅ = 已核验通过（单元格内括注为限制/备注）。

### 2.1 加载

| 需求 / 选择 | 实现 | 独立复核 | 结果 |
|---|---|---|---|
| 官网加载（名字/UUID） | `server.py` `lookup_official`；`50-loading.js` `lookupOfficial`；`file://` 走 `lookupViaPlayerDb` | 服务端 221 断言；`probe4-results.json` Notch、Dream、UUID；`probe7` `F_playerdbDream`（真实 PlayerDB，file://）| ✅ |
| LittleSkin 加载（角色名/UUID） | `lookup_littleskin`；`lookupLittleSkin`；非 launcher 模式禁用 | 服务端；`probe4` LittleSkin `notch`；`probe3`/`probe6` 故障提示 | ✅ |
| 本地 PNG（64×64 / 64×32） | `loadLocalFile`；`isPngSignature`；`decodeImageBlob`；`normalizeImportedPixels` | 逻辑测试：128×128 拒绝；`probe6`：非 PNG、1152×1108 报错；`probe3` classic/legacy；`probe7` E 组 classic/slim/legacy | ✅ |
| 64×32 自动升级（镜像左肢 + 侧面对调 + 水平翻转） | `00-core.js:315` `convertLegacy64x32` | 独立参考实现逐字节对比（fixture + 随机 64×32）0 差异；Notch 清理 384 像素（probe6 旧记录 + README） | ✅ |
| 官网/LittleSkin 模型元数据 `slim` 自动识别 | `server.py:_detect_model`（skin→textures→root）；`50-loading.js` metaSlim | 服务端单测多种位置/大小写；`probe4` Dream=slim；`probe7` F | ✅ |
| 拿不到 metadata 时的回退（本地/PlayerDB） | 死区启发式 `detectSlimLayout`（右臂 x54–55@y20..31、左臂 x46–47@y52..63 + 手臂非空）；PlayerDB `parseTexturesModel` 读 `properties` | 逻辑测试：slim→true，classic/overlay/demo/legacy→false；PlayerDB 形状单测；`probe7` E/F 真实浏览器 | ✅（误判为已声明限制，见 §5） |
| 128×128 不处理 | 尺寸判断；服务端不做裁剪 | 单测 128×128 拒绝；`probe6` 1152×1108 报错 | ✅ |
| 不上传账号、只读 | 服务端仅 GET/HEAD；无写接口/凭据 | 服务端方法/路由测试；源码审查 | ✅ |

### 2.2 2D / 3D 绘制与“长按左键拖拽上色”

| 需求 / 选择 | 实现 | 独立复核 | 结果 |
|---|---|---|---|
| 2D 左键直接绘制、拖拽连续上色 | `60-interactions.js:114` `on2DPointerDown` + `on2DPointerMove`（Bresenham 跨栅格插值） | `probe-08` 截图差分：2D 画布上出现 4 个连续 texel 的蓝色斜线（(10,10)→(13,12) 对角，逐格核对）+ 末尾悬停框；3D 同步出现同位置蓝色像素（`probe-results.paint2d` 的采样点只命中其中 (12,11)，故以截图差分复核） | ✅ |
| 3D 左键直接绘制、拖拽连续上色 | `on3DPointerDown` + `on3DPointerMove`（分段射线拾取插值，上限 240 段） | `probe-results.dragPaint`：点/拖后在躯干正面连续 5 个 texel 上色；`probe7` A 组真实点击 | ✅ |
| “长按左键可拖拽上色” | 按下立即落笔，按住移动持续落笔（无“长按计时”门槛）；指针捕获用于拖出画布 | 代码路径 + 上述 2D/3D 拖拽；`README` 第 28 行明确“按下立即绘制，拖拽连续上色（长按左键拖拽同样连续上色）” | ✅（触屏未实测，见 §6） |
| 右键旋转/平移、滚轮、双击重置 | 3D：右键/中键旋转、滚轮缩放、双击空白重置；2D：右键/中键平移、Ctrl/⌘+滚轮缩放 | `probe3` 2D 平移（pan 60,50）；`probe-results.camera` / `probe6` 3D 旋转与双击；`ctrl-wheel-probe.json`；双击见 §3.1 | ✅ |
| 2D 与 3D 同步绘制 | 共享 `state.pixels`；2D/3D 各自 `invalidate` + rAF | 截图（2D 笔迹 ↔ 3D 面部蓝线）；`probe5` 叠加层绘制/隐藏/显示；`probe6` 取色/擦除 | ✅ |
| 2D 点击另一层区域自动切层（取色器除外） | `60-interactions.js:140-142`：非取色器且 `region.layer !== state.layer` 时 `setLayer(region.layer)`；取色器不切层 | `qa/out/final/03-2d-overlay-autoswitch.png`（基础层下点击叠加层→自动切到叠加层并落笔，UI 显示叠加层/位置高亮/幽灵壳）；`probe-2d-switch.mjs` + 代码审查；`probe7` 未包含该步 | ✅ |
| 3D 隐藏叠加层以画基础层 | 基础层默认隐藏；`showOverlay` 才显示；`pick3D` 只遍历当前层 faces | `probe-04/05`、`probe5` baseHidden/baseShown；`probe7`；代码审查 `pick3D`（`30-webgl3d.js:308`） | ✅ |
| 隐藏叠加层后基础层可绘制且导出正确 | 可见性只影响渲染；`pick3D` 仅当前层；导出直接读 `state.pixels`（`50-loading.js:534`） | `probe`：基础层模式（叠加层隐藏）下 3D 拖拽仍可在躯干正面落 5 个 base 像素；`probe5`：隐藏时叠加层像素 (40,14) 仍在 `state.pixels`；`exportPng` 与可见性无关（代码审查） | ✅ |
| 叠加层幽灵外壳 + 悬停整面 0.5Hz 呼吸、不描边 | `30-webgl3d.js:12` `HOVER_PULSE_HZ=0.5`；`render3D` ghost 全叠加层外壳（alpha 0.155，透明处更明显，`mix(1,0.30,texAlpha)`）；悬停面用**实心四边形**加色（`drawFaceHighlight`，无任何线框/描边绘制）；alpha `0.055+0.19*pulse` 余弦 | 代码审查：无 line/wireframe 路径，`PULSE_COLOR` 加色只作用于 `hoverFace`；截图差分（旧构建 probe-02/03）：头部正面矩形内 **96.2% 像素亮度变化 >2/255，平均亮度差 19.95/255**，面内 20.86 vs 边缘环 17.51（无额外描边环），面外仅 23 个抗锯齿像素；当前构建 `pulse-compare.png` 两相位平均通道差 **7.76/255**，与 README “约 7–9/255” 一致 | ✅ |
| 切到基础层自动隐藏叠加层、可手动显示 | `40-ui.js:425` `setLayer('base')` 强制 `showOverlay=false`；勾选后显示 | `probe5`：overlay→base 后隐藏，勾选“显示叠加层”恢复；`syncOverlayControls` 标签切换 | ✅ |
| 幽灵/呼吸可关 | 叠加层模式下“位置高亮”开关控制 `overlayHighlight` | `probe` 代码 + 截图；`probe.mjs` 流程 | ✅ |

### 2.3 经典/纤细、手臂布局与撤销

| 需求 / 选择 | 实现 | 独立复核 | 结果 |
|---|---|---|---|
| 切换模型只改 UV 读取框、不自动改像素（默认） | `35-tools.js:158` `switchModelTo`：`armAutoConvert=false` 时只重建场景 | 逻辑测试：像素不变、armLayout 保持；`probe7` A 组 | ✅ |
| 另给手臂布局按面重映射 | `convertArmLayout`（`00-core.js:385`）：base+overlay、清空 16×16 块、正面/背面/顶/底 4↔3 最近邻、内/外侧面（深度×高）原样、左右臂；`convertArmsTo` 可撤销 | 独立参考实现逐字节一致（4 种输入）；死区 x54–55（右臂）、x46–47（左臂）透明；合成色块逐面检查“每个目标面拿到自己源面的颜色”；`probe-results.convertArms.diff=217`（手动转换）、`probe7` C 组（手动转换 + Undo/Redo） | ✅ |
| 自动转换开关 | 默认关闭；开启后切换模型同步转换并入历史（`pushHistory(true)`） | 逻辑测试 + `probe5` + `probe7` B 组（Undo→classic/classic，Redo→slim/slim） | ✅ |
| 切换模型/撤销语义 | `10-state.js:79-147`：快照带 `restoreModel`；普通切换不入栈，撤销旧笔画不回退模型；自动转换作为整体事务；手动转换/仅标记只回退布局/像素 | 逻辑测试 5 组场景 + `probe7` A/B/C 组（见 §3.2） | ✅ |
| 推断错误时的非破坏修正 | `35-tools.js:142` `markArmLayoutAsCurrent`（“仅标记，不转换”）；弹窗按钮 | 逻辑测试：像素 0 变化、仅 armLayout 变化、Undo/Redo 正常；`probe7` D 组（pixelDiff=0）；截图 `qa/out/final/06-arm-layout-mark.png` | ✅ |
| 按钮/提示与模型状态一致 | `40-ui.js:216` 状态条、mismatch 点、按钮禁用、`armMarkBtn` 显隐；toast 文案 | 截图 06；probe7 C/D；代码审查 | ✅ |

### 2.4 工具：笔刷 / 橡皮 / 油漆桶 / 取色器 / 镜像 / 透明度

| 需求 / 选择 | 实现 | 独立复核 | 结果 |
|---|---|---|---|
| 笔刷 1/2/4、裁剪到当前面 | `collectBrushTargets`（`35-tools.js:19`）；`BRUSH_SIZES` | 逻辑测试：1/2/4 像素数；角落裁剪（9/4 px）；锚点：2px→`tx..tx+1`、4px→`tx-1..tx+2`（偶数笔刷的常见实现，需求未规定居中）；`probe5` 16 px | ✅ |
| 橡皮（两层擦为透明） | `writePaintPixel(..., erase=true)` | 逻辑测试：base/overlay 均 → [0,0,0,0]；`probe6` 擦叠加层 | ✅ |
| 油漆桶：当前面内同色连通、不跨面、支持 alpha、镜像 | `applyFloodFillAt`（`35-tools.js:69`） | 逻辑测试：64 px 填满头正面、不渗入相邻面、障碍分割（24 px）、叠加层 alpha 128、已填同色返回 0；身体镜像 48+48=96、当前面镜像 48；`probe5` 64 px | ✅ |
| 镜像“当前面”/“身体左右”，作用于铅笔/橡皮/桶 | `mirrorTargetForTexel`；`00-core.js:204` `buildMirrorMap`（按真实 3D 坐标 x→−x 镜像，四肢左右互换、头/身同部位） | 逻辑测试：MirrorMap 覆盖全部 region texel、对合（bijective）、层保持、3D 对称容差内、同面水平翻转；已知点：9,9↔14,9；20,9↔3,9；46,22↔37,54；49,22↔34,54；46,38↔53,54；6,22↔21,54；17,21↔30,21；`probe5`、`probe-results`（46,22↔37,54） | ✅ |
| 取色器：2D 取点击像素不切层；3D 只取当前层；透明不改色 | `sampleTexel`；2D 分支不调用 `setLayer`；3D 用 `pick3D`（当前层） | 逻辑测试：2D 在 base 层可采样 overlay 像素且 layer 不变；透明拒绝并保留颜色；`probe6` 50% 叠加层拾取（opacity 0.50196） | ✅ |
| 基础层强制不透明；叠加层 0–100% | `currentPaintColor` / `writePaintPixel`：base 强制 255；overlay 用 round(opacity×255)；滑杆 base 禁用 | 逻辑测试：base opacity 0.3 → alpha 255；overlay 0.5 → 128；overlay 0% → alpha 0；`probe6` 128 | ✅ |
| 最近颜色 | `pushRecentColor`；base 记录实际 opaque=1 | 逻辑测试（颜色/透明度）；`probe5` 最近色 UI；代码审查（`60-interactions.js:233/353` 已按层取实际 alpha） | ✅ |
| 历史 80 步、重做清空、逐笔/桶/转换入栈 | `HISTORY_LIMIT=80`；`commitHistorySnapshot`；指针按下取 `pending`，有变化才入栈 | 逻辑测试：85 次落笔→80 条；80 次 Undo→空；新落笔清空 redo；`probe5` 像素恢复 | ✅ |

### 2.5 2D 贴图下方分区 + 细边框

- 实现：`20-render2d.js:130` `drawRegionUnderlay` 在贴图**之前**画部位色块（基础层 alpha 0.065、叠加层 0.10 + 斜纹 0.15）与部位名称；`20-render2d.js:174` `drawRegionBorders` 在贴图**之后**只画 1px 细边框（基础层 0.24、叠加层 0.46）。图例（`buildLegend`）与悬停状态栏补充部位信息。
- 结论：**按“贴图下方分区 + 细边框”实现**；在完全不透明的基底皮肤上，位于底层的部位名称被贴图遮住（README 第 24 行/帮助已如实写明“透明处可见”，由细边框、图例、悬停信息补足）；截图 `final-desktop.png`、`01-base-desktop.png`、`07-overlay-hover.png` 可直观看到叠加层标签与彩色细边框，悬停状态栏显示“部位·面·层·坐标”。
- 备注：细边框叠在不透明像素上时颜色较淡（基础层 alpha 0.24），属于可读性取舍；见 §5 建议。**需求本身满足。**

### 2.6 草稿与导出

| 需求 / 选择 | 实现 | 独立复核 | 结果 |
|---|---|---|---|
| localStorage 自动草稿、防误关 | `10-state.js:150` 记录；`50-loading.js` 360ms 防抖 + `pagehide`/`visibilitychange` flush；损坏/超限降级 | 逻辑测试：草稿字段/像素往返、版本/长度/模型/base64 损坏→null、armLayout 回退；`probe5` 重载弹窗、恢复像素差 0、丢弃清空 | ✅ |
| 草稿恢复模型/armLayout/层/视图 | `restoreDraftRecord`：model、armLayout、layer、tool、color、mirror、view3d、showOverlay 等 | `probe5`（恢复 slim/slim、autoConvert、layer）；代码审查；`readDraftRecord` 校验测试 | ✅ |
| 恢复/丢弃二选一 | 模态弹窗；`cancel` 与背景点击被阻止；Esc 不关闭 | 代码审查；`probe5` 恢复/丢弃截图 | ✅（Esc 例外已写入 §5 备注） |
| 导出 PNG（64×64、含未使用 UV 像素）、不上传 | `exportPng`：`ImageData(state.pixels)` → `toBlob` → 触发下载；文件名 `sanitizeFilename` + 时间戳 | `probe3` 拦截下载：PNG 魔数、字节数、文件名；逻辑测试 `sanitizeFilename`；代码审查：导出直接读 `state.pixels`，与层可见性无关；**导出保真**：`qa/out/evidence/interaction/export-fidelity.json` + `qa/out/final/export-fidelity.png`，我独立解码该 PNG：64×64、仅 (40,14)=`[0,255,255,128]`、其余 4095 像素全透明且 RGB=0，与写入值逐字节一致 | ✅（已核验 50% 单像素；更多 alpha/颜色组合见 §6.1） |

### 2.7 服务端（`server.py`）与启动器

独立 Python 测试 **221 断言全过**（真实回环端口 + 伪造上游）：

- **白名单**：仅 `https://textures.minecraft.net/texture/<64hex>` 与 `https://littleskin.cn/textures/<32–128hex>`；`http` 升级；拒绝相似域名/子域/userinfo/非默认端口/查询串/片段/编码穿越/`file:`/内网/超长/内嵌空白与控制字符/反斜杠。允许首尾空白（strip），README 第 369 行已如实说明。
- **下载防护**：`_NoRedirectHandler` 拒绝 3xx；`Content-Length` 预检 + 流式 8MB 上限；10s 单次/15s 总时限；PNG 魔数+IHDR+宽高非零；404/429（Retry-After 清理）/5xx/超时/DNS 映射。
- **上游解析**：名字 1–16 `[A-Za-z0-9_]`；UUID 可带任意位置连字符、大小写归一；名字 404/204→404；官方名字 502 才回退备用接口，429/400 不回退；`profile_to_result` 校验 id/textures/SKIN/url，`slim` 兼容 `SKIN.metadata`/`textures.metadata`/根 metadata；非法 base64/JSON/字段→502。
- **路由与 HTTP**：`/`、`/index.html` 逐次重读并原样返回真实 HTML（实测字节一致）；`/favicon.ico` 190B；其余（含 `/server.py`、`/使用说明.md`、`/MC皮肤工坊.html`、`/../`、`%2e%2e`、`/design/`、`/qa/`、`/api/*` 未知）→ 404 JSON；POST/PUT/DELETE/PATCH/OPTIONS/TRACE/未知方法 → 405 + `Allow: GET, HEAD`；缺参/非法/超长/超路径 → 400；畸形请求行 → 400 JSON；HEAD 无 body 且 Content-Length 正确；`nosniff`、`no-store`、无 `Access-Control-Allow-Origin`、`127.0.0.1` 独占绑定、端口占用自动 +1、`--port 0`、`--port 99999` 退出 2。
- **XSS/注入**：查询错误文案只含固定文本或 `[A-Za-z0-9_]` 名字；前端对上游 `name`/错误/草稿全部用 `textContent`；toast 只 innerHTML 固定 SVG 图标 + `textContent`；下载名过滤非法字符并截断；JSON `Content-Type` + `nosniff`。未发现可注入点。
- **启动器**：纯 ASCII、`cd /d "%~dp0"`、`chcp 65001` + UTF-8 环境、`python` 需为 Python3、回退 `py -3`、参数 `%*` 透传、仅非 0 退出时 `pause`；实测 `启动皮肤工坊.bat --version` 输出 `server.py 1.0.0` 且退出码 0。

### 2.8 响应式、可访问性、文案

- 1024×768、390×844 截图无横向溢出；1440×900、1366×768 布局正常（`final-1366x768.png`、`responsive-1024.png`、`responsive-mobile.png`、`05-mobile-full.png`）。
- 可访问性基础：`focus-visible` 轮廓、`prefers-reduced-motion` 降低 CSS 动画、两个 canvas `touch-action:none`、图标按钮 `aria-label`、开关/滑杆/输入有 label、`dropzone` 键盘可达（Enter/Space）、toast `aria-live`、对话框原生 `<dialog>` + `aria-labelledby`、手臂弹窗 `aria-haspopup/aria-expanded`；帮助/错误/弹窗文本已恢复可选中（`app.css:989`）。
- 文案：`使用说明.md` 与帮助弹窗已对齐实现——取色器 2D 不切层、3D 双击仅空白处重置、仅标记/撤销语义、死区推断与修正、PlayerDB slim 解析、URL 首尾空白修剪、帮助按钮位置（“右上角”）、透明规则改为引用 skin-spec。未发现与实现相悖的**功能性**声明；个别表述较宽泛或存在例外（“每次改动自动保存”的 dirty 触发、Esc 对草稿弹窗的例外），见 §5.3、§5.10。

---

## 3. 审查过程中发现、并在冻结前修复的问题

> 这些问题在审查开始时真实存在（有代码/测试/截图证据），由实现方在代码冻结前修复；本节记录原始症状与修复后的复核，供追溯。**冻结版本不含这些缺陷。**

### 3.1 3D 双击模型误重置视角 + 帮助/README 与实现矛盾（中）

- 原状：`60-interactions.js` 的 `view3dCanvas` `dblclick` 无条件 `reset3DView()`；左键按下即绘制，因此双击模型会“画两下 + 视角被重置”，与帮助/README 所写“双击模型只绘制、不重置”矛盾。2D 也无条件双击重置缩放，导致双击落笔同时把缩放复位。
- 修复：`60-interactions.js:546-553` 改为 `if (pick3D(e.clientX, e.clientY)) return;` 才重置；2D 的 dblclick 监听移除（`60-interactions.js:534` 注释）；帮助/README 更新为“双击空白处或按钮重置（双击模型只绘制、不重置）”。
- 复核：冻结代码中两处均符合；`dev/probe-dbl.mjs` 覆盖“空白双击重置 / 模型双击不重置 / 2D 双击不重置”。注意：该脚本只打印 stdout、未落盘结果；本报告对双击的结论基于**代码检查 + 帮助/README 一致性**，未独立启动浏览器。

### 3.2 撤销会把非转换的模型切换“倒回去”（中高）

- 原状：历史快照带 `model/armLayout`，但 `switchModelTo` 在自动转换关闭时不入栈；`restoreSnapshot` 无条件恢复 `snap.model`。于是：
  - `classic` 画一笔 → 切 `纤细`（不转换）→ Ctrl+Z：模型回到 `classic`（应为 `slim`，只撤销笔画）；
  - 再画一笔后连续撤销两次：第二次撤销把模型倒回；
  - 手动转换后切回经典再撤销：模型也被倒回，与 README“手动转换只撤销贴图”矛盾。
- 修复：`10-state.js:79-147` 增加 `restoreModel`：普通快照 `false`（撤销不动当前模型），自动转换 `pushHistory(true)`（模型+布局+像素作为整体事务）；`undoHistory/redoHistory` 传播该标记。`35-tools.js:158` 自动转换用 `pushHistory(true)`；`convertArmsTo`/`markArmLayoutAsCurrent` 用普通快照。
- 复核：独立逻辑测试（原 3 个失败断言在修复后全过）：
  - 画→切 slim→Undo：`model=slim, armLayout=classic`，像素回退；Redo 不回退模型；
  - 自动转换 Undo→`classic/classic` 像素回退；Redo→`slim/slim`；
  - 手动转换后切模型再 Undo：模型保持当前值、布局/像素回退；
  - `probe7` A/B/C 组真实浏览器状态一致（`A_afterUndo.model=slim`、`B_undo.model=classic`、`C_undo.model=slim`）。

### 3.3 本地 / PlayerDB 纤细识别缺口与自动转换损坏风险（中高）

- 原状：
  - `loadLocalFile` 固定 `model/armLayout=classic`；本地 slim PNG 载入后按经典渲染；点“纤细”后 `armLayout` 仍为 `classic`，弹窗误报“布局不一致”，并引导点“转为纤细布局”；
  - 若 `armAutoConvert` 之前被打开（`applyLoadedPixels` 会跨载入保留该开关），加载本地 slim 后再切“纤细”会对**已是 slim 布局**的贴图执行 classic→slim 重采样。实测 `slim-markers.png` 有 **173/384 个手臂 texel 被改坏**，例如右臂正面 (46,21) 从 `#9a6324` 变成 `#800000`；
  - `file://` 下 PlayerDB 返回 `data.player.properties` 内含 `textures.SKIN.metadata.model="slim"`（Dream 实测），但旧 `lookupViaPlayerDb` 固定 `model:null`，Dream 会按经典加载。
- 修复：
  - `00-core.js:440` `detectSlimLayout`（死区 + 手臂非空）；`50-loading.js:161` 本地、`:499` 在线无 metadata 时推断；`armLayout=model`；
  - `50-loading.js:350` `parseTexturesModel` 解析 PlayerDB properties 的 `SKIN.metadata.model`；
  - 新增“仅标记，不转换”（`35-tools.js:142`，UI `index.template.html:260`、`40-ui.js:231`、`60-interactions.js:607`）用于非破坏纠正推断错误；README §12.13、第 35/36/519 行说明误判与自动转换假设。
- 复核：
  - 逻辑测试：`detectSlimLayout` 对 slim fixture=true，classic/overlay/demo/legacy=false；`parseTexturesModel` 对 PlayerDB 形状（pretty JSON、`SKIN.metadata.model=slim`）返回 `slim`；mark 仅改 armLayout、像素 0 变化、Undo/Redo 正常；
  - 修复后我另发现 `detectSlimLayout` 初版把左臂死区错写成 y=20..31（该区域其实是右臂正面，任何正常 slim 皮肤都会立刻被判 false），已反馈；实现方改为两段（右臂 x54–55@y20..31、左臂 x46–47@y52..63），复测通过；
  - `probe7` E 组：本地 slim→`slim/slim`、classic→`classic/classic`、legacy→`classic/classic`；F 组：file:// PlayerDB Dream→`slim/slim`、toast“自动识别为纤细模型”。

### 3.4 其他已修复小问题

| 问题 | 修复 | 复核 |
|---|---|---|
| base 层用画笔后“最近颜色”记录旧 opacity（非 255） | `60-interactions.js:233/353` 按层取实际 alpha | 代码检查 |
| Enter 连按可能在加载中再次提交 | `50-loading.js:472` `if (btn && btn.disabled) return;` | 代码检查 |
| 非 PNG 拖到官网/其他 tab 时错误写到隐藏面板 | `loadLocalFile.fail` 自动切到“本地文件”并显示错误（`50-loading.js:137-145`） | `probe7` G：activeTab=local、错误可见、状态仍 demo |
| 网络错误文案偏技术化 | `friendlyLoadError`（超时/断网/启动器停止） | 代码检查 |
| 全页 `user-select:none` 使帮助/错误文本不可选 | `app.css:989` 对 modal/help/inline-note/load-error/draft/toast/arm-status 恢复 `user-select:text` | 代码检查 |
| 纹理 URL 文档写“含空白拒绝”，实现会修剪首尾 | README 第 369 行改为“首尾修剪、内嵌空白拒绝”；测试覆盖内嵌空白/控制字符拒绝 | 服务端单测 |
| 帮助/README “在线加载必须启动器”与官网 PlayerDB 回退不符；取色器例外未写；2D 双击未说明 | 帮助/README 更新（第 23、362、368、372 行等） | 文档核对 |
| README “界面左上/右上帮助按钮” | 改为“右上角‘?’按钮” | 文档核对 |

---

## 4. 必须修复问题

**无未解决的必须修复项。**

- 审查中发现的全部功能性问题（§3.1–3.3）已在冻结前修复并复核；当前冻结物（SHA-256 `21f3bd4d…ffb59`）重建一致、逻辑/服务端/构建/截图证据一致。
- 若后续有人回退 §3.2（撤销语义）或 §3.3（slim 推断/仅标记/PlayerDB 解析）相关代码，则这两项应重新视为**必须修复**。

---

## 5. 建议优化（非阻断；按价值排序）

1. **`cleanMatte` 对 64×64 不透明 (0,0) 的误删风险（规则与风险均已写入 README §12.14，第 520 行）。** 按 skin-spec“左上角像素为底色、仅对透明组件清除”的规则，`00-core.js:365` 会清除叠加层（classic∪slim 并集，1632 像素）中与 (0,0) 完全相同 RGBA 的像素。若一张 **64×64 经典皮肤**恰好把 (0,0) 留成不透明底色、且叠加层有同色合法像素，这些叠加层像素会在导入时被静默删除（toast 仅提示“清理 N 个叠加层底色像素”，无二次确认、不可撤销）。独立复现：把 `classic-markers.png` 的 (0,0) 与叠加层 (40,14) 设为同色，`normalizeImportedPixels` 返回 `cleaned=1` 且 (40,14)→透明。README 第 520 行现已明确说明该风险并建议导入后检查/先备份；仍可考虑对 64×64 清理前确认/预览，或让导入清理可撤销。属于**已声明规则**，不构成违约。
2. **推断 slim 的误判与“自动转换”连锁。** 若经典皮肤恰好把两臂背面最后两列（右 x54–55@y20..31、左 x46–47@y52..63）都留透明且手臂其它处有像素，会被判为 slim（独立复现：修改 classic fixture 后 `detectSlimLayout===true`）。配合开启的“自动转换”，之后切经典会按 slim→classic 重采样，可能改坏贴图（可撤销；可用“仅标记”纠正）。README §12.13 已声明。建议：对**推断**（非 metadata）得到的布局，切模型时先确认或临时关闭自动转换；或在 toast/弹窗里更醒目提示“这是推断结果”；或把“仅标记”入口也放进自动转换的提示里。
3. **草稿只保存像素相关状态。** `scheduleAutoSave` 仅在 `state.dirty` 时写入；`setLayer/setTool/setBrushSize`、无像素改动的调色/镜像/分区开关不会更新草稿（`dirty=false` 时直接 return）。草稿记录里虽然存了这些字段，但只有随后发生像素改动才会一并落盘；完全没画、只调了图层/颜色就关闭，重开后会回到上次保存的偏好。README 第 44 行“每次改动约 0.36 秒后自动保存”略宽于实际。建议：偏好类操作也标脏或单独存；或文档写明“以像素编辑为触发”。
4. **导出保真已复核一例，建议扩展测试矩阵。** 已新增 `qa/out/evidence/interaction/export-fidelity.json` + `qa/out/final/export-fidelity.png`：空白底 + 叠加层 50% 青色单像素，导出 PNG 解码后 4096 像素与 `state.pixels` 差异 0；我独立解码确认 (40,14)=`[0,255,255,128]`、其余全 0。由于 canvas 预乘/反预乘在部分 alpha/RGB 组合上仍可能有 ±1 舍入，建议再覆盖 alpha=1/254、非零 RGB 的 alpha=1、极端色等少量用例即可；当前证据已覆盖最常见的半透明叠加层场景。
5. **可访问性细节。** 来源 tab 用 `role="tab"` 但没有 `aria-controls`、roving `tabindex` 和左右方向键；toast 可点击消失但不能键盘聚焦；手臂弹窗打开后焦点仍停在触发按钮（需 Tab 进入）；`<canvas>` 绘制无键盘替代（绘图应用可接受）；大量 8–10px 字号在 390px 宽屏上偏小。建议补 ARIA tabs 语义或改回普通按钮组，并适度放大关键状态/提示文字。
6. **2D “分区提示”在不透明基底上只能看到细边框。** 标签按“贴图下方”设计，透明处可见；全不透明基础层上部位名被遮住，靠图例/悬停补足。需求字面已满足；若希望更醒目，可提供“标签显示在贴图之上”的次级开关，或略微提高基础层边框对比度（当前 0.24）。
7. **2D 适配在极矮视口会裁切。** `fitScaleFor` 下限 3px/texel（`20-render2d.js:26`）；当 `texture-stage` 高度 < 192px（约浏览器窗口高 < 280–310px 的极端情况）时贴图会超出舞台被 `overflow:hidden` 裁掉。正常 1024/390/1366 无问题；可把下限改为随高度收缩或允许更小缩放。
8. **3D 双击“叠加层外沿”在基础层+显示叠加层时会重置。** 双击判定用 `pick3D`（当前层）——基础层模式下点在比基础层略大的叠加层外沿（如帽子外 0.5px 边）会 pick 不到而被当作“空白”重置；同时这两下也不会落笔。属极窄边缘；可加 `|| pick3D(...,'overlay')` 兜底。
9. **`HEAD /api/*` 会真实访问上游**（`do_HEAD → do_GET` 后省略 body），对官方/LittleSkin 的 HEAD 查询会消耗上游请求；本地使用影响很小，可在 HEAD 时只回响应头。
10. **文档小瑕疵：** `使用说明.md` 章节顺序为 13 → 15 → 14；帮助写“Esc 关闭弹窗/菜单”，但草稿弹窗故意不响应 Esc/背景点击（`cancel` 被 `preventDefault`，必须选“恢复/丢弃”），建议在帮助/README 注明这一例外。另：`qa/out/final/` 的 01–07 截图已在 22:28–22:34 全部对应冻结构建（02–05 于 22:34 重拍），`app-final-report.json`（22:28:48）与 `probe7`（22:28）也均为冻结构建；旧 `probe6-results.json` 仍保留在 `qa/out/evidence/interaction/`，建议在 README 证据说明里标注它属于旧构建/历史记录，避免误读其 `ctrlWheel.zoom=1` 与本地 slim 结论。

---

## 6. 未验证 / 限制 / 证据说明

### 6.1 本审查的边界

- **没有启动 Chrome**（按要求）。浏览器内的真实鼠标/键盘/WebGL/文件选择/CORS 行为没有被我重新执行；我依赖并交叉核对了既有 `dev/probe4/5/6/7` 结果、`qa/out/` 截图与 `qa/out/evidence/interaction/`，并用纯函数/服务端/构建/截图差分做独立验证。`probe7` 是冻结构建上的真实 Chrome 回归（A–G 组、errors=[]），覆盖撤销语义、自动/手动转换、仅标记、本地经典/纤细/旧版、file:// PlayerDB Dream、错误 tab 切换。
- **未调用真实 Mojang/LittleSkin 上游**（避免额外网络/限流；服务端上游路径用伪造 opener 覆盖；官方/LittleSkin 真实调用记录见 `probe4-results.json` 与 README §13/§15）。我通过一次只读 API 请求确认了 PlayerDB 的 Dream 响应形状（`properties` 内 `textures.SKIN.metadata.model=slim`、`skin_texture` 为 https 官方纹理）。
- **未测试触屏**（桌面鼠标为主；`pointer` 事件 + `touch-action:none` 已具备；3D 旋转/平移无触摸手势，README 已列为限制）。
- **未测试 Chrome 以外浏览器**（Edge/Firefox/Safari）、屏幕阅读器、真实 GPU（现有验证为 Chrome 158 + SwiftShader；`webgl-matrix` 亦记录默认无 flag 时可用 RTX 5060 WebGL2）。`<dialog>`、`showModal`、`createImageBitmap`、`TextDecoder`、`AbortController` 均要求较新浏览器。
- **性能/长稳未测**：3D 每帧 rAF 渲染（即使静止）、60fps 下的帧时间/内存/长时草稿写入、频繁切换大贴图；现有证据只覆盖短时交互。
- **导出保真只复核了“50% 单像素”一例**（已确认差异 0）；alpha=1/254、非零 RGB 的极低 alpha 等组合未穷举（§5.4）。
- **128×128**：按需求明确不支持（本地/在线都会拒绝载入）。
- **触屏、超短视口、极端文件名（Windows 保留名/超长 Unicode）** 未做穷举。

### 6.2 证据链说明（重要）

| 证据 | 实际覆盖 | 备注 |
|---|---|---|
| `qa/out/real/real-check-report.json` **10/10** | CDP harness 能力：启动/清理、WebGL 可用、鼠标/滚轮/键盘、原生 file input、console/pageerror、confirm 对话框 | **不是**应用功能 10 项验收；README §15 已如实表述为“真实浏览器能力验收” |
| `qa/out/webgl-matrix.json` **7/7** | 7 种 Chrome WebGL flag 配置可用性 | 同上，非应用功能验收 |
| `qa/out/app-report.json`、`qa/out/final/app-final-report.json` | 应用冒烟（加载、初始截图、安全选点鼠标/滚轮、无 console/pageerror） | `app-final-report.json`（22:28:48，`qa/out/app-frozen-initial.png`）为冻结构建冒烟，errors=0；冻结构建的功能回归同时有 `probe7-results.json`（22:28，errors=[]） |
| `dev/probe4-results.json` | 真实上游：Notch/Dream/LittleSkin/错误路径 | 22:10，launcher 模式；errors=[] |
| `dev/probe5-results.json` | 3D 画、桶、笔刷 4、镜像、自动转换 Undo/Redo、草稿恢复/丢弃、键盘焦点 | 22:11；errors=[]；恢复像素差 0 |
| `dev/probe6-results.json` | PlayerDB Notch、alpha/取色/擦除、用色、2D 缩放、错误、未使用区域 | **22:12 旧构建**；其 `ctrlWheel.zoom=1` 是修复前 `on2DWheel` 符号写反导致，**不代表当前行为**；本地 slim 结果为旧构建（修复前 classic/classic） |
| `dev/probe7-results.json` + `qa/out/final/06,07` | **冻结构建**真实 Chrome 回归：A 撤销/模型、B 自动转换、C 手动转换、D 仅标记、E 本地三种皮肤、F PlayerDB Dream、G 错文件 tab | 22:28；errors=[]；与我的逻辑测试一致 |
| `qa/out/evidence/interaction/ctrl-wheel-probe.json` | 冻结构建 2D 滚轮：普通滚轮不缩放；CDP `modifiers:2`（ctrl=true）→ zoom **1.197217**；keyHold 步骤 | **modifierWheel 是有效证据**；`keyHoldWheel` 步骤未在两步间重置 zoom，且其事件 `ctrl:false`、zoom 与上一步相同，因此该步不构成独立证据（不影响 Ctrl+wheel 结论：真实浏览器 Ctrl+滚轮会产生 ctrlKey=true 的 wheel） |
| `qa/out/evidence/interaction/export-fidelity.json` + `qa/out/final/export-fidelity.png` | 冻结构建导出保真：空白底 + 叠加层 50% 青色单像素 → 导出 PNG 4096 像素与 `state.pixels` 差异 0 | 我独立解码 PNG 复核：`(40,14)=[0,255,255,128]`，其余 4095 像素全透明且 RGB=0；errors=[] |
| `qa/out/final/01-base-desktop.png` … `07-overlay-hover.png` | 冻结构建截图 | 01/06/07 于 22:28–22:29，02–05 于 22:34 重拍，均已对应冻结构建 |
| `dev/probe-dbl.mjs`、`dev/probe-2d-switch.mjs` | 源码在仓；**没有对应的结果文件**（仅 stdout）；`probe-2d-switch` 的结果以 `qa/out/final/03-2d-overlay-autoswitch.png` 截图体现 | 双击/2D 自动切层最终结论分别依据：代码审查 + 帮助文案 + `qa/out/final/03` 截图、`probe7` + 代码；`probe-wheel.mjs` 已在冻结构建上重跑，输出即 `ctrl-wheel-probe.json` |

**构建时间线提示：** `probe-results.json`（22:06）、`probe3`（22:09）、`probe4`（22:10）、`probe5`（22:11）、`probe6`（22:12）来自 22:06–22:12 的中间构建；`probe7`（22:28）、`app-final-report.json`（22:28:48）、`ctrl-wheel-probe.json`（22:30）、`export-fidelity.json/png`（22:34）、`qa/out/final/01–07`（22:28–22:34）来自冻结构建；`使用说明.md` 在冻结后仅作文档/证据微调（22:34 新增 §12.14 等）。中间构建到冻结之间的交互改动集中在：3D 双击判定、2D 滚轮方向、并发/取消与错文件面板、最近颜色、切层/手臂推断/仅标记/撤销语义（均已在 §3 与本报告纯函数测试中复核）。因此 3D 连续拖拽（`dragPaint` 5 px）与 2D 拖拽（`paint2d`）的逐像素记录属于中间构建；冻结构建上由 `probe7` 的 3D 点击落笔、`probe5/6` 的单点/擦除/取色/草稿、`qa/out/final/03` 的 2D 点击自动切层，以及当前源码复核支撑。若希望证据链完全闭合，建议把 `probe.mjs` 的拖拽步骤在冻结构建上重跑并落盘到 `qa/out/evidence/interaction/`。

### 6.3 独立复核的量化结果（可在同环境复跑）

- **应用纯逻辑（Node VM）**：`7,643` 断言，`0` 失败。加载 `00-core.js`、`10-state.js`、`35-tools.js` + 从 `50-loading.js` 抽取的 `parseTexturesModel`；fixture 像素由 Pillow 解码。覆盖：
  - 场景：72 region/72 face、region 不重叠/完整覆盖（classic 3264 / slim 3136 texel）、overlay 膨胀（head 9、body 8.5、arm 4.5/3.5）、6 面 UV 朝向按 skinview3d 映射逐角校验；
  - MirrorMap：覆盖全部 region、对合、层保持、目标部位/面、3D 对称、已知点对、当前面水平翻转；
  - 64×32：独立参考实现 0 差异、上 64×32 原样、左右肢体/侧面翻转、随机输入；非法尺寸拒绝；
  - 手臂转换：4 种输入 × 参考实现 0 差异；非手臂像素不变；合成色块逐面归属；死区透明；4→3→4 映射（0,1,2,3→0,2,3→0,2,2,3）；slim 误转换损坏量化（173/384 texel）；
  - 工具：笔刷 1/2/4 与裁剪、镜像与合并、base 强制不透明/overlay alpha/0%、橡皮、桶（连通/障碍/不跨面/alpha/镜像/去重）、取色（含 2D 不切层/透明拒绝）；
  - 历史：逐笔/桶入栈、Undo/Redo 像素精确、80 上限、redo 清空、模型切换语义 5 场景、自动/手动/仅标记；
  - 草稿：字段/像素往返、6 类损坏输入、armLayout 回退；
  - matte：透明 (0,0) 不清理、只清 overlay 1632 像素、base 保留、64×64 误删复现；
  - 工具函数：hex/filename/rgba。
- **服务端（Python）**：`221` 断言，`0` 失败；含 40+ URL 拒绝用例、白名单允许/升级、分类/UUID、profile 解析/异常、PNG 校验、名字回退、纹理代理错误/大小/重定向/超时、路由/405/400/404/HEAD/畸形请求、端口递增、`--help/--version/--port 99999`、bat ASCII/参数/暂停逻辑；临时回环端口已关闭。
- **构建一致性**：按 `dev/build.py` 逻辑独立重建（含 Windows 文本模式换行）→ 与交付 HTML **逐字节一致**（disk = expected = 236,337 bytes；5,168 个 CRLF；磁盘文本 229,538 字符）；DEMO raw 与 `design/demo-skin.png` 逐字节一致，demo 文件 SHA-256 = `ae0419b6…f2492a2`；105 个 id 无重复；1 个 `<style>`、1 个 `<script>`、无外链脚本/样式/图片；JS `node --check` 通过。
- **fixtures**：`python qa/make-fixtures.py --check` 全部一致（4 张图/36 面/透明与死区断言）。
- **截图差分**：
  - 悬停呼吸（probe-02 vs probe-03，头部正面矩形 1029–1155 × 277–423）：`P(|ΔL|>2)=96.2%`、平均 `|ΔL|=19.95/255`、面内 20.86 vs 边缘环 17.51、面外仅 23 个抗锯齿像素（无描边环）；
  - 当前构建 `pulse-compare.png` 左右相位：平均通道差 `7.76/255`，40.7% 像素 >4；
  - 2D 落笔：`probe-07`→`probe-08` 2D 画布差分出现 4 个连续 texel 蓝色笔迹（(10,10)→(13,12) 对角）+ 3D 同步。
- **导出保真**：独立解码 `qa/out/final/export-fidelity.png`（64×64）：1 个非透明像素 (40,14)=`[0,255,255,128]`，其余 4095 个像素 RGBA=`[0,0,0,0]`；`export-fidelity.json` 显示来源为空白底、写入 `painted=[0,255,255,128]`，据此 4096 像素与 `state.pixels` 差异为 0。
- **HTML 指纹**：`21f3bd4d87f39850bec35406b77e1cd23df8599bfa9e6938439818ce1e8ffb59`。

---

## 7. 剩余风险 / 限制一览（按严重度）

| 级别 | 项 | 状态 |
|---|---|---|
| 低（数据风险，已声明） | 64×64 不透明 (0,0) 底色与叠加层同色像素被 `cleanMatte` 清除；不可撤销 | 规则与误删风险均已写入 README（第 519–520 行）；仍建议确认/限制；见 §5.1 |
| 低（已声明限制） | slim 死区推断可能误判（经典皮肤透明背面列）；与自动转换连锁可能改坏贴图（可撤销 + 仅标记 + §12.13） | 已声明；建议对推断布局更保守；见 §5.2 |
| 低（未穷举） | 导出保真已验 50% 单像素（差异 0）；其它 alpha/颜色组合未穷举 | 建议扩展矩阵；见 §5.4 |
| 低（体验） | 草稿偏好字段仅在发生像素改动后落盘 | 建议/文档；见 §5.3 |
| 低（可访问性） | tabs ARIA、弹窗焦点、8–10px 字号、toast 键盘可达 | 建议；见 §5.5 |
| 低（边界） | 极矮视口 2D 裁切；基础层+显示叠加层时双击叠加层外沿误重置；HEAD 触发上游；文档章节顺序/草稿弹窗 Esc 例外 | 见 §5.7–5.10 |
| 已知限制（需求约定） | 触屏无 3D 旋转/平移手势；128×128 不支持；不处理上传/账号；`file://` 下 LittleSkin 禁用、官网依赖 PlayerDB；草稿仅当前浏览器/源；3D 旋转/缩放依赖鼠标 | README §12/§15 已写明 |
| 环境限制 | 仅验证 Chrome 158 + SwiftShader（另有 RTX 5060 WebGL2 记录）；未测 Edge/Firefox/Safari、真实触摸、屏幕阅读器、长时性能 | 见 §6.1 |

---

## 8. 复审用文件与关键行号（冻结构建）

- 交付：`MC皮肤工坊/MC皮肤工坊.html`（SHA 见上，冻结后未变）、`server.py`、`启动皮肤工坊.bat`、`使用说明.md`（48,985 bytes，22:34:11；冻结后仅文档/证据微调，新增 §12.14 底色误删风险等；行号以本报告完成时约 22:36 为准）
- 源码：
  - `dev/js/00-core.js`: `faceRects` 119、`faceCorners` 157、`buildMirrorMap` 204、`buildScene` 235、`convertLegacy64x32` 315、`getOverlayMask` 344、`cleanMatte` 365、`convertArmLayout` 385、`detectSlimLayout` 440
  - `dev/js/10-state.js`: `snapshotState`/`restoreSnapshot` 79–147、`buildDraftRecord` 150、`readDraftRecord` 182、`normalizeImportedPixels` 205、`adoptPixels` 221
  - `dev/js/20-render2d.js`: `applyZoom2D` 59、`drawRegionUnderlay` 130、`drawRegionBorders` 174、`render2D` 205
  - `dev/js/30-webgl3d.js`: `HOVER_PULSE_HZ` 12、`drawFaceHighlight` 401、`render3D` 417、pulse 499
  - `dev/js/35-tools.js`: `mirrorTargetForTexel` 4、`collectBrushTargets` 19、`applyBrushAt` 56、`applyFloodFillAt` 69、`sampleTexel` 113、`convertArmsTo` 122、`markArmLayoutAsCurrent` 142、`switchModelTo` 158
  - `dev/js/40-ui.js`: `updateArmPopoverUI` 216、`syncOverlayControls` 241、`setLayer` 425
  - `dev/js/50-loading.js`: `loadLocalFile` 133（推断 161）、`parseTexturesModel` 350、`lookupViaPlayerDb` 379、`submitOnline` 467、`exportPng` 526（`putImageData` 534）
  - `dev/js/60-interactions.js`: `on2DPointerDown` 114、`on2DWheel` 241、`on3DPointerDown` 251、`onKeyDown` 388、2D no-dblclick 534、3D dblclick 546、最近色 233/353、弹窗 token 取消（`loadClose`/`close`/`cancel`）
  - `dev/js/70-boot.js`: `detectApiMode`、`boot`、`exposeDebugApi`
  - `dev/index.template.html`: 手臂布局弹窗 246–266（`armMarkBtn` 260）、加载弹窗 272–330、帮助弹窗 349–411
  - `dev/app.css`: focus-visible 71、`touch-action` 457/582、`user-select:text` 989、响应式 895–947、reduced-motion 974
- 服务端：`MC皮肤工坊/server.py`: 常量 33–94、`fetch_json` 174、`classify_query` 276、`normalize_texture_url` 303、`_is_valid_png` 407、`_detect_model` 424、`profile_to_result` 437、`fetch_texture` 553、`WorkshopHandler` 680、`LocalHTTPServer` 924、`create_server` 974
- 证据：`qa/out/final/`、`qa/out/evidence/interaction/`、`qa/out/real/`、`dev/probe*-results.json`、`dev/shots/`、`qa/fixtures/`

> 本报告只写 `qa/audit-report.md`；未修改应用/服务器/QA 代码与测试资产。审查过程中临时测试脚本与 `server.py` import 产生的 `__pycache__` 均放在系统临时目录或已清理，交付目录无新增文件。
