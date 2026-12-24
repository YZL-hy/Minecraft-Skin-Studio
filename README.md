# MC皮肤工坊 · Minecraft Skin Studio

单文件、离线可用的 Minecraft 皮肤编辑器：**2D 展开图 + 3D 实时预览**双向联动，支持**基础层 / 叠加层**、**经典 / 纤细模型**、本地启动器在线加载，以及 **HSV / RGB 精细调色盘**。

**v1.1.0** · 单文件构建 **274,004 bytes** · SHA-256 `a06d9dfc1861e21deb96803793640af9772483aca8bc2160329a37af21c72f50`

**在线预览**：[GitHub Pages](https://yzl-hy.github.io/Minecraft-Skin-Studio/) · **发布版本**：[v1.1.0 Release](https://github.com/YZL-hy/Minecraft-Skin-Studio/releases/tag/v1.1.0) · **许可证**：[MIT](LICENSE)

> 编辑与导出完全在浏览器本地完成，不上传账号、不保存任何用户凭据。只有“在线加载”需要本地启动器代理，且需要网络。
>
> GitHub Pages 在线预览是纯静态托管，不运行本地服务：官网会改用 PlayerDB 镜像，LittleSkin 不可用；需要直连 Mojang / LittleSkin 时请使用本地启动器。

| 2D 展开图 + 3D 预览 | HSV / RGB 精细调色盘 |
|:---:|:---:|
| ![2D 展开图与 3D 预览](qa/out/final/01-base-desktop.png) | ![HSV / RGB 精细调色盘](qa/out/final/10-color-hsv.png) |
| **`Tab` 切换到叠加层** — 幽灵壳与位置高亮 | **纤细模型 + 叠加层** — 自动转换手臂布局 |
| ![Tab 切换到叠加层](qa/out/final/09-tab-overlay.png) | ![纤细模型与叠加层](qa/out/final/02-overlay-slim.png) |

更多截图见 [`qa/out/final/`](qa/out/final)，功能验收摘要见 [`qa/color-tab-report.md`](qa/color-tab-report.md)。

---

## 功能亮点

- **双视图编辑**：2D 展开图与 WebGL 3D 预览；两处都能直接落笔。左键按下即画、拖动连续上色；右键拖动旋转（3D）/平移（2D）；滚轮缩放，2D 支持 `Ctrl + 滚轮`；3D 双击空白处或按钮重置视角。
- **图层**：基础层 / 叠加层；`Tab` 一键切换（例外见下）。按钮激活态、2D/3D 层标签、幽灵壳与“位置高亮”开关同步。3D 只拾取当前编辑层；基础层模式默认隐藏叠加层，可勾选“显示叠加层”查看。
- **模型**：经典（4px 手臂）/ 纤细（3px 手臂）共用同一张 64×64 贴图；切换只改变 UV 读取框，不自动改像素。手臂布局支持“按当前预览模型转换”与“仅标记，不转换”，均可撤销。64×32 旧皮肤导入时自动补齐并升级为 64×64；不支持 128×128。
- **加载**：Mojang 官方、LittleSkin、本地 PNG。`启动皮肤工坊.bat` 会启动仅监听 `127.0.0.1` 的本地服务，代理官网与 LittleSkin 的公开查询/纹理请求；直接打开 HTML 时官网退回 PlayerDB，LittleSkin 不可用。
- **绘制工具**：铅笔、橡皮、油漆桶、取色器；1 / 2 / 4 像素笔刷；镜像（关闭 / 当前面 / 身体左右）；叠加层不透明度；2D 分区提示（身体部位色块 + 叠加层斜纹）。
- **精细调色盘**：色相 × 饱和度色域 + 独立明度滑杆 + 不透明预览；HSV / RGB 切换、十六进制输入；48 个基本色 + 最多 24 个自定义色；支持鼠标/指针拖拽与完整键盘操作；`确定` 才应用。
- **安全网**：80 步撤销/重做；约 0.36 秒防抖自动草稿；导出 64×64 PNG；选色本身不进入撤销历史。
- **零第三方运行时依赖**：页面为单个 HTML（内联 CSS / JS / 示例皮肤），无 CDN、无外部脚本、无框架；本地服务只用 Python 标准库。

### 加载来源对照

| 来源 | 输入 | 本地启动器 | 说明 |
|---|---|---|---|
| 官网 | 正版玩家名或 UUID | 需要（推荐） | 经本地服务直连 Mojang 公开接口；直接打开 HTML 时退回 PlayerDB 镜像 |
| LittleSkin | 游戏角色名或 UUID（不是皮肤站账号名） | 需要 | 直连 LittleSkin 公开接口，经本地服务代理 |
| 本地文件 | 64×64 或 64×32 PNG | 不需要 | 点击或拖入；64×32 自动升级；128×128 不支持 |

官网 / LittleSkin 若返回 `metadata.model = slim` 会自动切到纤细模型；本地文件或缺少模型元数据的来源会按手臂死区推断经典/纤细，推断可能有误，可用“手臂布局 → 仅标记，不转换”修正。

---

## 快速开始

### 在线预览（GitHub Pages，免安装）

打开 **<https://yzl-hy.github.io/Minecraft-Skin-Studio/>**，会自动进入成品编辑器。该预览由 GitHub Pages 纯静态托管，不运行 `server.py`：

- 可以加载内置示例、编辑、撤销、导出 PNG，以及加载本地 PNG；
- “官网”会自动改用 PlayerDB 镜像；
- “LittleSkin”不可用；
- 需要直连 Mojang / LittleSkin 时，请使用下面的 Windows 启动器。

### Windows 一键启动（推荐，在线加载可用）

1. 安装 **Python 3**（运行时只用标准库，无需 `pip install`；实测 3.15.2）。
2. 双击 [`MC皮肤工坊/启动皮肤工坊.bat`](MC皮肤工坊/启动皮肤工坊.bat)。
3. 浏览器会自动打开 `http://127.0.0.1:8765/`；端口被占用时会自动尝试后续端口（以窗口内显示为准）。
4. **在线加载期间不要关闭黑色窗口**；关闭窗口或 `Ctrl+C` 即停止本地服务。

启动器不会注册后台服务、计划任务或开机自启项，也不会自动下载/安装任何东西。

### 直接打开（离线编辑）

直接打开 [`MC皮肤工坊/MC皮肤工坊.html`](MC皮肤工坊/MC皮肤工坊.html) 即可离线编辑、撤销、导出 PNG。此时：

- “官网”会改用 PlayerDB 镜像；
- “LittleSkin”不可用，页面会明确提示；
- 需要官网 / LittleSkin 直连时，请改用 Windows 启动器。

### 命令行（Windows / macOS / Linux）

```bash
# 在仓库根目录；Linux/macOS 用 python3
python "MC皮肤工坊/server.py" --port 8765 --no-open
```

随后打开 `http://127.0.0.1:8765/`。`--help` 可查看端口、自动打开浏览器、版本等参数。完整说明见 [`MC皮肤工坊/使用说明.md`](MC皮肤工坊/使用说明.md)。

---

## 快捷键

| 快捷键 | 作用 |
|---|---|
| `Tab` | 切换基础层 / 叠加层（焦点在画布或按钮上时） |
| `B` / `E` / `G` / `I` | 铅笔 / 橡皮 / 油漆桶 / 取色器 |
| `[` / `]` | 减小 / 增大笔刷 |
| `M` | 镜像开关 |
| `Ctrl + Z` | 撤销 |
| `Ctrl + Shift + Z` / `Ctrl + Y` | 重做 |
| `Esc` | 关闭弹窗或“手臂布局”菜单 |

> **`Tab` 的例外**：焦点在文本/数字输入框、下拉框、弹窗内或“手臂布局”菜单内时，保留浏览器原生 Tab 焦点导航；`Shift + Tab`、`Ctrl / Alt / Meta + Tab` 始终保留默认行为。也就是说，画布与按钮上的 Tab 前进焦点被让给了图层切换——这是为了 `Tab` 快速切层的取舍。帮助弹窗、按钮 `title` 与使用说明中均有相同说明。

---

## 仓库结构

| 路径 | 内容 |
|---|---|
| [`MC皮肤工坊/`](MC皮肤工坊) | 发布成品：单文件 HTML、`server.py`、Windows 启动器、完整 `使用说明.md` |
| [`dev/`](dev) | 可维护源码：`index.template.html`、`app.css`、分模块 `js/*.js`、`build.py` 与开发期探究脚本 |
| [`design/`](design) | 原创示例皮肤“苔原旅人”的设计说明、生成脚本与预览图 |
| [`qa/`](qa) | 零第三方依赖的 CDP 测试基础设施、测试贴图、验收报告与截图 |
| [`index.html`](index.html)、`.nojekyll` | GitHub Pages 在线预览入口（自动跳转到成品编辑器）；`.nojekyll` 关闭 Jekyll 处理 |
| [`LICENSE`](LICENSE) | MIT 许可证全文 |

`MC皮肤工坊/` 是可直接使用的成品；`dev/` 是它的源码。页面构建时会把 `design/demo-skin.png` 的原始 RGBA 内嵌进单文件 HTML。`index.html` 只负责把 Pages 首页跳转到 `MC皮肤工坊/MC皮肤工坊.html`，不是第二个编辑器。

---

## 构建与测试

### 重新构建单文件 HTML

```bash
python dev/build.py
```

- 需要 Python 3；若安装了 Pillow，会嵌入 [`design/demo-skin.png`](design/demo-skin.png) 作为内置示例皮肤；缺少 Pillow 时会退回占位示例皮肤，产物与发布版不同。
- Node 仅用于可选的 `node --check` 语法检查；没有 Node 也可构建。
- 冻结哈希对应 **Windows 构建（CRLF）**；在 Linux/macOS 上构建会得到 LF 版本，功能相同但字节与哈希不同。仓库中的成品 HTML 已按冻结字节保存。

### 自动化测试

QA 目录要求 Node 24+、本机 Chrome/Edge，以及 Python + Pillow 用于测试贴图/像素校验；**不需要 npm install 或 pip install 安装第三方测试框架**。详见 [`qa/README.md`](qa/README.md)。

```bash
# 不依赖浏览器的 CDP 协议 / CLI / 清理自测（mock 浏览器）
node qa/selftest.mjs

# v1.1.0 Tab 图层切换 + RGB/HSV 精细调色盘验收（真实 Chrome，73 项）
node qa/color-tab-check.mjs

# 应用冒烟（需先启动本地服务或直接指定 HTML）
node qa/smoke.mjs --url "MC皮肤工坊/MC皮肤工坊.html" --fail-on-error --name v11-smoke

# GitHub Pages 在线预览：官网 PlayerDB 回退（需公网；不属于 73 项离线套件）
node qa/pages-online-check.mjs
```

在 Windows 的受限沙箱/终端中，Chrome 可能因命名管道/进程句柄权限无法启动；请在普通终端运行真实浏览器测试。详细环境说明与历史证据见 [`qa/README.md`](qa/README.md)。

### v1.1.0 验收记录

| 检查 | 结果 | 证据 |
|---|---|---|
| Tab + 精细调色盘（真实 Chrome 158 headless + SwiftShader） | **73 / 73**，0 pageerror / 0 console error | [`qa/color-tab-report.md`](qa/color-tab-report.md)、[`qa/out/feature/color-tab-report.json`](qa/out/feature/color-tab-report.json) |
| 应用冒烟 `--fail-on-error` | 通过；仅 4 条已知 WebGL `ReadPixels` 性能 warning | [`qa/out/feature/v11-smoke-report.json`](qa/out/feature/v11-smoke-report.json) |
| 3D / 2D 连续拖拽与撤销 | 各写入 5 个连续像素；撤销后与初始差异 0 | [`qa/out/evidence/interaction/frozen-drag.json`](qa/out/evidence/interaction/frozen-drag.json) |
| 导出保真 | 64×64 PNG 解码后与状态像素 **4096 像素差异 0**；仅 (40,14) 为 `0,255,255,128` | [`qa/color-tab-report.md`](qa/color-tab-report.md) §5、[`qa/out/final/export-fidelity.png`](qa/out/final/export-fidelity.png) |
| 本地服务 | `server.py --version` 与 `/api/health` 均为 `1.1.0`；启动器参数透传正常 | [`qa/color-tab-report.md`](qa/color-tab-report.md) §5 |
| 构建一致性 | 274,004 bytes；SHA-256 `a06d9dfc…c72f50`；页面无外部脚本/占位符 | 上述验收报告 |
| GitHub Pages 在线预览 | 根地址自动跳转；真实 Chrome 加载示例、WebGL 正常；官网 **Notch** 经 PlayerDB 加载成功；0 JS 异常。静态模式有 2 个预期网络 404（`/api/health`、`/favicon.ico`） | [`qa/pages-report.md`](qa/pages-report.md)、[`qa/out/pages/`](qa/out/pages) |

> **范围说明**：`qa/audit-report.md` 中的独立审查针对 **v1.0.0**（236,337 bytes）；v1.1.0 新增功能做了专项验收与回归，**没有进行第二轮独立审查**。`qa/color-tab-report.md` 明确记录了这一边界。Pages 部署另见 [`qa/pages-report.md`](qa/pages-report.md)。QA 在无头 Chrome + SwiftShader 环境中执行，未覆盖真实 GPU 与 Firefox/Safari 的完整矩阵。
>
> **公开仓库处理**：为保护隐私，文档与 `qa/out/` 历史记录中的本机用户名、桌面目录和临时 profile 路径已替换为 `C:\path\to\workspace` 等占位路径，5 个 UTF-16LE 日志/证据文件已转为 UTF-8；应用代码、测试脚本、测试数据与技术结论未改动，成品 HTML 的 SHA-256 保持不变。详见 [`qa/README.md`](qa/README.md) 顶部说明。

---

## 已知限制

- 仅支持 64×64 与 64×32 皮肤；128×128 高清皮肤不支持。64×32 导入会补齐并升级为 64×64。
- 以桌面 Chrome / Edge + 鼠标为主。触屏使用 Pointer Events，可绘制，但 3D 旋转/缩放、右键平移与触屏长按等未做真机验收；Firefox / Safari 未做完整验收。
- 在线加载依赖本地启动器与 Mojang / LittleSkin / PlayerDB 的公开接口；第三方接口的可用性、限流与变更不受本项目控制。直接打开 HTML 时 LittleSkin 不可用。
- [GitHub Pages 在线预览](https://yzl-hy.github.io/Minecraft-Skin-Studio/)为纯静态托管，不运行本地服务：官网走 PlayerDB 镜像，LittleSkin 不可用；完整在线加载请使用本地启动器。草稿保存在浏览器 `localStorage`，并按访问地址（含端口）隔离，因此 Pages 预览与本地启动器不会自动同步草稿。
- 草稿（`mc-skin-studio:draft:v1`）与调色偏好（`mc-skin-studio:color-prefs:v1`）保存在浏览器 `localStorage`，按浏览器 + 访问地址（含端口）隔离，不跨设备同步；清除站点数据会丢失。更改启动端口后旧端口草稿不会自动出现。
- 自定义颜色只在调色对话框内维护，最多 24 个；不会替换工具栏的 30 个预设 / 最近颜色。调色预览显示不透明色，叠加层不透明度仍由工具栏滑杆控制。
- `Tab` 接管画布/按钮上的前进焦点；需要键盘反向遍历用 `Shift + Tab`，输入框、下拉框、弹窗与“手臂布局”菜单内保留原生 Tab。
- v1.1.0 未做独立审查；测试为无头 Chrome + SwiftShader 的定向验收，不等同于真实硬件 GPU、多浏览器与触屏真机的完整矩阵。

---

## 许可证与声明

- **许可证**：本项目采用 [MIT License](LICENSE)，Copyright (c) 2026 YZL-hy。你可以自由使用、修改、分发、商用和闭源再发布，只需在所有副本或重要部分中保留版权声明与许可证文本；软件按“原样”提供，不含任何担保。
- **作者**：[@YZL-hy](https://github.com/YZL-hy)。
- **非官方项目**：本项目与 Mojang Studios / Microsoft 无关联，也未获其认可或赞助。Minecraft 名称及相关权利归其权利人所有。
- **素材**：内置示例皮肤“苔原旅人”、设计图与测试贴图为项目内原创生成；在线查询与纹理来自 Mojang / LittleSkin / PlayerDB 的公开接口，其内容归各自权利人所有。
- 请遵守 Minecraft 相关使用条款与各皮肤站规则，不要上传或分享侵权、违规内容。
