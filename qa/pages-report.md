# MC皮肤工坊 · GitHub Pages 在线预览验收

- 验收日期：2026-12-24（Asia/Shanghai）
- 目标地址：<https://yzl-hy.github.io/Minecraft-Skin-Studio/>
- 对应版本：`v1.1.0`（应用代码未改动；成品 HTML 仍为 **274,004 bytes**，SHA-256 `a06d9dfc1861e21deb96803793640af9772483aca8bc2160329a37af21c72f50`）
- 发布方式：GitHub Pages，`legacy` 构建，源 `main` 分支 `/` 目录；根目录 `index.html` 跳转到 `MC皮肤工坊/MC皮肤工坊.html`，`.nojekyll` 关闭 Jekyll 处理
- 运行环境：Windows；真实 Chrome `158.0.8127.109` headless + SwiftShader；Node `24.21.0`；公网 HTTPS 访问 Pages
- 证据目录：[`out/pages/`](out/pages/)；本报告与 `qa/out/pages/` 均为公开版本产物

> 范围说明：本报告只验证 **GitHub Pages 预览部署** 与静态托管下的加载行为，不替代 `color-tab-report.md` 的 73 项功能验收；应用代码与冻结 HTML 均未改动。静态托管不运行 `server.py`，因此 LittleSkin 不可用、官网走 PlayerDB 回退是设计内行为。

---

## 1. 结果摘要

| 检查 | 结果 |
|---|---|
| Pages 构建 | 成功；`build_type=legacy`，`source=main:/`，首次构建约 30–40 秒完成 |
| 根地址 | `https://yzl-hy.github.io/Minecraft-Skin-Studio/` 返回 200；真实 Chrome 自动跳到成品页面 |
| 成品页面 | Pages 上的 `MC皮肤工坊.html` 返回 200，**274,004 bytes**，SHA-256 与仓库冻结值一致 |
| 初始加载 | 内置示例“苔原旅人”正常显示；3 个 canvas；1440×900 无横向溢出；`webglOK=true` |
| 静态模式 | `apiMode=browser`；官网提示与 LittleSkin 禁用提示正常；`console=[]`、`pageErrors=[]` |
| 交互冒烟 | 真实鼠标移动/按下/抬起/点击/滚轮全部通过；`exitCode=0`（不带 `--fail-on-error`；原因见 §3） |
| 官网降级加载 | 从 Pages 实际加载正版玩家 **Notch** 成功：`source.kind=official`、`model=classic`、`loaded=true`；截图见 [`out/pages/pages-online-official.png`](out/pages/pages-online-official.png) |
| LittleSkin | 静态托管下不可用（`apiMode=browser`）；未发起请求，符合设计 |
| 界面文案小问题 | Pages 下 LittleSkin 提示仍沿用 `file://` 措辞；含义（不可用、需启动器）正确，未修改冻结应用 |

![Pages 预览通过 PlayerDB 加载官网皮肤 Notch](out/pages/pages-online-official.png)

---

## 2. 关键证据

### 2.1 根路径跳转与静态模式

`qa/out/pages/pages-mode-check.json`（真实 Chrome，`qa/cdp.mjs`）：

- 打开 `https://yzl-hy.github.io/Minecraft-Skin-Studio/`
- `finalUrl` 为 `.../MC%E7%9A%AE%E8%82%A4%E5%B7%A5%E5%9D%8A/MC%E7%9A%AE%E8%82%A4%E5%B7%A5%E5%9D%8A.html`
- 标题 `苔原旅人 · 皮肤工坊`，`ready=true`，`loaded=true`，`webglOK=true`
- `source={kind:"demo", name:"苔原旅人"}`；`modal=null`
- `apiMode="browser"`；`scrollWidth=1440`、`innerWidth=1440`
- 官网提示：`当前不是通过启动器打开：官网查询会改走第三方镜像 PlayerDB……`
- LittleSkin 提示：`LittleSkin 拒绝 file:// 来源的请求，当前无法在线读取……`（Pages 下措辞沿用 file://，见 §4）

### 2.2 应用冒烟

`qa/smoke.mjs --url "https://yzl-hy.github.io/Minecraft-Skin-Studio/" --wait-function "window.__skinStudio && window.__skinStudio.ready === true" --wait 1800 --name pages-preview --out-dir qa/out/pages`：

- 页面 `ready=complete`，`canvas=3`，`buttons=121`，`inputs=14`
- 鼠标/滚轮：OK（`mousemove=7, mousedown=1, mouseup=1, click=1, wheel=2`）
- `console: (none)`、`pageErrors: (none)`
- `network: 4 requests / 4 responses / 0 failed`
- 日志（6 条）：
  - 2 条预期网络 404：`/api/health`、`/favicon.ico`；
  - 4 条已知 WebGL `ReadPixels` 性能 warning（与本地验收一致）
- 退出码 `0`；报告：[`out/pages/pages-preview-report.json`](out/pages/pages-preview-report.json)
- 截图：[`out/pages/pages-preview-initial.png`](out/pages/pages-preview-initial.png)

### 2.3 官网 PlayerDB 回退（Pages 静态模式）

`node qa/pages-online-check.mjs`（新增脚本，真实 Chrome + 公网）：

- 打开 Pages 根地址 → 自动跳转 → 点击“加载皮肤” → 官网 → 输入 `Notch` → 点击“加载”
- 结果：`ok=true`，`apiMode="browser"`，`source={kind:"official", label:"官网", name:"Notch"}`，`model="classic"`，`loaded=true`，`skinName="Notch"`，`modal=null`
- 页面标题 `Notch · 皮肤工坊`；页面提示已载入官网皮肤，并显示旧版 64×32 补齐与 384 个叠加层底色清理
- 证据：[`out/pages/pages-online-check.json`](out/pages/pages-online-check.json)、[`out/pages/pages-online-official.png`](out/pages/pages-online-official.png)

---

## 3. 为什么没有用 `--fail-on-error` 判定 Pages 冒烟

静态托管必然出现两条浏览器网络错误日志：

1. `GET /api/health` → 404：应用用绝对路径探测本地启动器；Pages 上没有该接口，探测失败后进入普通浏览器模式。这是静态托管的正常降级路径。
2. `GET /favicon.ico` → 404：应用把站点图标交给本地 `server.py` 提供；GitHub Pages 域名根没有该图标，浏览器回退请求落空。不影响页面与功能。

这两条是 **资源 404 日志**，不是 JS 异常；`console=[]`、`pageErrors=[]`。带 `--fail-on-error` 运行会因此返回 3，所以 Pages 冒烟使用退出码 0 的常规模式，并在此明确记录这两条预期 404。`qa/pages-online-check.mjs` 只检查应用加载和官网回退是否成功。

---

## 4. 已知限制与说明

- **LittleSkin 不可用**：GitHub Pages 是纯静态托管，不能运行 `server.py` 的代理；LittleSkin 的在线加载按设计降级为不可用提示。需要直连 Mojang / LittleSkin 时，请下载仓库并使用 `MC皮肤工坊/启动皮肤工坊.bat`。
- **界面提示文案**：Pages 下 LittleSkin 提示仍写作“拒绝 file:// 来源”，实际原因是“未通过本地启动器”；功能结论（不可用）正确。为保持 v1.1.0 冻结 HTML 哈希与 73 项验收证据一致，本次没有修改应用文案。
- **草稿隔离**：Pages 与本地启动器属于不同访问源，`localStorage` 草稿与自定义颜色互不同步；这是浏览器同源策略的结果。
- **验证范围**：只验证了 Pages 部署、初始加载、基础鼠标/滚轮、官网 PlayerDB 回退；未在 Pages 上重跑 73 项完整功能套件（应用代码未变，仍以本地 v1.1.0 验收为准）。无头 Chrome + SwiftShader 不等同于真实 GPU 与 Firefox/Safari 实机。
- **构建时间**：Pages 首次构建为异步；本次约 30–40 秒。后续推送会触发重新构建，部署完成前可能短暂返回旧版本。
- `qa/out/pages/pages-online-official.png` 中加载的 Notch 皮肤来自 PlayerDB 公开接口；其内容归原权利人所有。

---

## 5. 复现方式

在仓库根目录、可访问公网并已安装本机 Chrome/Edge 的终端执行：

```bash
# 根跳转 + 应用加载 + 鼠标/滚轮冒烟（静态托管有 2 条预期 404，故不加 --fail-on-error）
node qa/smoke.mjs --url "https://yzl-hy.github.io/Minecraft-Skin-Studio/" \
  --wait-function "window.__skinStudio && window.__skinStudio.ready === true" \
  --wait 1800 --name pages-preview --out-dir qa/out/pages

# 静态模式基础字段检查（完整字段与提示文案见 pages-mode-check.json）
node qa/cdp.mjs --url "https://yzl-hy.github.io/Minecraft-Skin-Studio/" \
  --wait-function "window.__skinStudio && window.__skinStudio.ready === true" \
  --wait 800 --eval "({ apiMode: window.__skinStudio.getState().apiMode, loaded: window.__skinStudio.getState().loaded, webglOK: window.__skinStudio.getState().webglOK })" --json

# 官网 → PlayerDB 回退（真实网络；默认查询 Notch，可设置 PAGES_PLAYER）
node qa/pages-online-check.mjs
```

> 若把 Pages 部署到其他地址，可用 `PAGES_URL` 覆盖目标 URL；脚本会写入 `qa/out/pages/pages-online-check.json` 与同名 PNG。
