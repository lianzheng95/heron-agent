# Heron 桌面应用（Electron）

Heron 已全面聚焦为**纯本地桌面端应用**：由 Electron 主进程统一托管本地 Express + `node:sqlite` 核心引擎与 React 渲染界面，原生内建窗口、系统托盘、开机自启、文件下载通知、系统目录选择器与进程崩溃自愈，不再维护独立 Web 浏览器模式或外挂守护/托盘脚本。

```
┌──────────────────────────── Heron.exe ────────────────────────────┐
│ Electron 主进程（desktop/main.cjs）                                │
│   ├─ 找空闲端口（优先 8787）→ 启动 dist/server/index.js 子进程      │
│   ├─ 等待 /api/health → BrowserWindow 加载 http://127.0.0.1:<port> │
│   ├─ 托盘 / 开机启动 / 单实例 / 窗口位置 / 外部链接                 │
│   └─ IPC：系统文件夹选择器、打开本地目录、导出文件静默落盘下载目录   │
│                                                                    │
│ 渲染进程 = dist/web（React 桌面 UI 界面）                           │
└────────────────────────────────────────────────────────────────────┘
```

## 启动与打包

```bash
npm install                 # 首次需要下载 Electron（约 100MB）
npm run desktop             # 构建并打开桌面应用
npm run desktop:pack        # 生成免安装目录 release/win-unpacked/（macOS: .app，Linux: linux-unpacked）
npm run desktop:dist        # 生成正式安装包（Setup.exe / .dmg / .AppImage）到 release/
npm run desktop:dist -- --review  # 本地审核版，独立输出到 release/review-<版本>-<日期>/，关闭发布
```

国内网络下载 Electron / electron-builder 依赖较慢时，可设置镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

`npm run desktop` 会先执行完整的 `npm run build`（`scripts/build-all.mjs`：服务端 tsc + 前端 Vite），再通过 `scripts/launch-app.mjs` 启动 Electron。启动器会自动清掉环境里的 `ELECTRON_RUN_AS_NODE`，并在 Windows 下自动修正被沙箱工作区继承的 `Low Mandatory Level` 标签。

## 数据与日志

| 形态 | 用户空间根目录（`<用户名>/` 存放该用户全部数据） | 日志目录 |
|---|---|---|
| 开发模式（`npm run desktop`） | 仓库 `workspace/<用户名>/` | 仓库 `logs/`，profile 在 `.desktop-profile/` |
| 安装版（`Setup.exe`） | `%APPDATA%\Heron\workspace\<用户名>\`；首次启动写入 `%APPDATA%\Heron\data-root.json` 固定数据目录，之后所有版本都沿用，升级永不搬家。本机 `npm run desktop:pack` 生成的免安装目录会共用仓库 `workspace/`；对外分发的 `desktop:dist` 安装包不含任何构建机路径 | `%APPDATA%\Heron\logs` |

- 可用 `HERON_WORKSPACE_ROOT` / `DATA_DIR` / `HERON_LOG_DIR` 覆盖；测试还支持 `HERON_USER_DATA_DIR`、`HERON_WINDOW_STATE`、`HERON_DOWNLOADS_DIR`。
- 升级自动迁移：首次启动自动检测旧版 `data/users/<name>/` 并无损迁移到 `workspace/<name>/`（含 `.heron/`、`files/`、`conversations/`、`tasks/`、`checkpoints/`、`memory/`、`journal/`、`exports/`、`workbench-files/`、`pet/`）。
- 服务端日志写入 `logs/server.log`，桌面壳日志写入 `logs/desktop.log`。访问记录按路由模板保留状态码、请求编号和耗时。桌面端过滤原始子进程输出。旧日志、备份和历史浏览器缓存仍由本机用户保管。
- 端口优先使用 8787；被占用时自动选择空闲端口，窗口加载实际地址。

## 桌面行为

- **启动画面**：先显示 `desktop/splash.html`，服务就绪后切换到应用，不出现白屏。
- **独立透明陪伴桌宠窗口（`?mode=pet`）**：Electron 主进程提供独立透明、置顶、无边框桌宠窗（与主应用共用同一个本地后端服务和实时 SSE 流），支持透明区域鼠标穿透（`setIgnoreMouseEvents`）、全桌面拖拽记忆位置、托盘「显示陪伴桌宠」及主界面顶部「🐾 桌宠」一键呼出/隐藏，并在设置与桌宠面板中支持单图自动去白底自定义形象。
- **桌宠动画系统（Seedream + Seedance · 50 场景）**：`assets/pet/animations/` 下保存 50 套 Seedance 透明视频资产（`videos/<id>/*.webm` VP9-alpha 448×512/24fps + poster；第一代 10 套逐帧资产仍保留在本地，但已不被 `manifest.json` 引用），`manifest.json` v2 统一描述。`web/src/PetAnimation.tsx` 双引擎播放：逐帧路径保留 40-90ms 交叉淡化（旧 manifest 兼容与回退）；当前 50 个场景全部走视频路径：透明 `<video>`（poster 桥接、一次性 `onEnded` 回落、加载失败回退静态立绘、`prefers-reduced-motion` 只显示海报）。场景覆盖智能体运作（待机/思考/回复/工作/订票/搜索/写文档/编码/读邮件/巡检/等定时/完成庆祝/失败/等待确认/重连/记忆整理/进化/多任务/夜间守夜）、用户交互（开场/悬停/点击/拖拽/双击/右键/听打字/目送/欢迎回来/被夸/被批评/久坐提醒）、闲时生活（休息打盹/起床/喝茶/看窗外/追羽毛/梳理/听歌/看书/写日记/折纸飞机/浇花/整理/晒太阳）、节日天气（看雨/数星星/生日/圣诞/热/冷）。服务端关键词与 outbox/夜间状态驱动新 action，客户端支持交互触发与**闲时时段轮播**；主聊天表扬/批评词跨窗口送达桌宠。展开面板「场景」chip 为「自动 + 50 场景」（可滚动、一次性带重播），浏览器打开 `/?mode=pet-gallery` 进入分类验收画廊。生成与验收管线见 [桌宠动画系统](pet-animations.md)，清单见 [50 场景清单](pet-animation-catalog.md)。
- **自绘标题栏（frameless）**：主窗口 `frame: false`，`web/src/TitleBar.tsx` 是唯一标题栏。最左侧 Heron 图标菜单提供「新对话 / 新任务 / 用户配置 / 检查更新 / 关于」；第二个按钮折叠/展开左侧工作栏（`heron:sidebar-collapsed` 持久化，折叠时 `inert` 移出 Tab 顺序）；最右侧为最小化、最大化/还原、关闭。整条标题栏是拖动区，按钮/输入框/菜单为 `no-drag`；窗口状态由主进程 `heron:window-state` 事件同步。
- **版本更新中心**：每次打开 Heron，本地服务在启动 4 秒后检查一次最新版本，之后每天本地时间 **09:00** 再检查（`HERON_UPDATE_FEED_URL` / `HERON_UPDATE_CHECK_AT` 可覆盖）。版本号唯一来源是 `package.json`（`server/version.ts` 运行时读取）。
  - **提醒**：只要有新版本未安装，**每次启动都会弹出一次**「可以更新了」卡片（`UpdateReminder`，不自动消失，可直接进入更新中心）；通知中心对同一版本只记一条。运行中由每日检查发现的新版本也会弹出。
  - **发布源**：GitHub `releases/latest`（仓库还没有正式 Release 时显示「还没有发布过正式版本」，不是报错；Release 被撤回后客户端不再推送它）。安装包按平台自动选择：Windows `*-Setup.exe`、macOS `.dmg`（区分 arm64）、Linux `.AppImage`；`Portable`、`.blockmap`、`latest.yml` 永不被选中。Release 正文可用 `<!-- minSupportedVersion: 0.30.0 -->`、`<!-- mandatory: true -->` 声明最低可直升版本 / 重要更新（HTML 注释在 GitHub 页面不可见）。
  - **安装**：标题栏菜单 →「检查更新」打开 `UpdateModal`：下载有进度条、可取消，写入 `%APPDATA%/Heron/updates`（先写 `.part`，SHA-256 校验通过才落盘，已下载且完整的安装包不重复下载）。点「安装」先显示将被暂停的运行中任务（`/api/updates/preflight`），确认后**自动**为每个用户做 SQLite 备份（`/api/updates/backup`），再启动安装程序。
  - **做到一半的工作**：退出时主进程通过 IPC 让服务端优雅停机（Windows 没有可捕获的 SIGTERM），运行中的任务放回队列且**不计入重试次数**；新版本启动时立即接管上一进程遗留的任务，从 checkpoint 断点继续。
  - **数据库升级**：旧 schema 的数据库在迁移前自动快照到 `<用户>/.heron/backups/pre-upgrade-*.db`（保留最近 5 份），迁移在单个事务里完成；旧版 Heron 打开新版数据库时不会调低版本号。`workspace/` 不在程序目录内，覆盖安装不会删除用户数据。
- **个人工作足迹本地落盘**：针对已开启的飞书信息源（云文档编辑与协同）及绑定本地工作区/Git，自动记录至 SQLite（`activity_logs`）并同步镜像到 `workspace/<user>/journal/YYYY-MM-DD.md`，无缝融入日报、周报与桌宠记忆。
- **关闭 = 隐藏到托盘**：关闭窗口不会停止本地服务；托盘菜单可重新打开、查看目录、退出。
- **开机启动**：安装版托盘菜单提供开关（`app.setLoginItemSettings`，带 `--hidden` 静默启动）。开发模式不显示该菜单。
- **单实例**：重复启动会聚焦已有窗口。
- **窗口位置**：正常尺寸/位置持久化，显示器变化导致越界时回退默认尺寸。
- **通知**：Electron 会话只放行 `notifications` 与剪贴板权限；任务完成提醒可正常弹出。
- **导出**：前端 `downloadFile()` 检测到 `window.heronDesktop` 后，通过 IPC 把字节交给主进程写入系统下载目录（自动去重命名），完成后发系统通知；Web 模式仍走浏览器下载。
- **外部链接**：非本地地址交给系统浏览器打开，应用内不允许导航离开本地服务。
- **服务自愈**：服务端异常退出后按退避自动重启（最多 5 次），窗口自动重载。

## 安全边界

- 渲染进程启用 `contextIsolation` 和 `sandbox`，关闭 `nodeIntegration`。原生调用核对当前窗口、顶层页面与活动服务地址。主窗口与桌宠使用各自的权限。读取剪贴板要求主窗口获得焦点。
- 文件导出要求来自主窗口，单文件上限 50 MB，输出限制在下载目录内且不覆盖已有文件。打开产物目录仅接受现有目录。
- 窗口控制与更新安装 IPC 同样校验发送方是主窗口。渲染进程只能指定要下载的**版本号**：下载地址和 SHA-256 由主进程从本地服务 `/api/updates` 自行读取，地址必须是 GitHub 发布域名（或自定义更新源的同一域名），没有发布 SHA-256 的版本拒绝应用内下载；下载上限 400MB；安装只运行主进程自己校验过的那个文件，启动前重新计算 SHA-256。
- 桌面窗口连接 `127.0.0.1` 的本地服务，外部模型、插件和更新源可能使用网络。浏览器 API 请求须同源。失效的用户选择会停止业务操作。本地档案免密，其他本机程序可能访问同一服务。
- **构建未签名**：Windows SmartScreen 可能提示，正式分发需要配置代码签名证书。

## 打包说明与工程加固

桌面构建全链路已固化在 `scripts/build-all.mjs`、`scripts/launch-app.mjs` 与 `scripts/pack-desktop.mjs` 中，确保用户在源码克隆后无需额外环境变量或管理员权限即可一次编通（同时支撑应用内「自进化 → 一键重编译桌面 APP」无头调用）：

- **跨平台产物支持**：`electron-builder.yml` 与 `scripts/pack-desktop.mjs` 按当前宿主机系统自动选择目标：
  - Windows：`Heron-<version>-Setup.exe`（NSIS 安装包，支持覆盖升级旧版本且完整保留 `workspace/<用户名>/` 用户数据）、`release/win-unpacked/`（免安装绿色目录，双击秒开）。已移除解压缓慢的 `Portable.exe`。
  - macOS：`.dmg` + `.zip`（或 `release/mac*/Heron.app`）。
  - Linux：`.AppImage` + `.tar.gz`（或 `release/linux-unpacked/`）。
- **构建防错与自愈机制**：
  1. **工作区内隔离临时目录**：编译和打包分别使用唯一的 `.tmp-build-*` 和 `.tmp-pack-*` 临时目录。服务端在空目录中编译成功后替换旧产物，避免已删除的模块残留。
  2. **Windows 完整性级别自动归一化与二进制冒烟自检**：当仓库位于 AI IDE 工作区或受保护解压目录时，子目录可能继承 `Mandatory Label\Low Mandatory Level`，导致生成的 `Setup.exe` 无法写入 `%LOCALAPPDATA%\Programs\Heron\Uninstall Heron.exe`、`Heron.exe` 因 Chromium 主进程完整性断言（`0x80000003`）静默退出。构建脚本会在打包前后自动执行 `icacls ... /setintegritylevel "(OI)(CI)M"`、清理 `:Zone.Identifier` 标记，并对 `Heron.exe` 进行进程实跑冒烟校验（`SMOKE_OK`）后才判定构建成功。
  3. **免管理员免签名默认配置**：未显式传入 `CSC_LINK` 时默认设置 `CSC_IDENTITY_AUTO_DISCOVERY=false`，避免非管理员权限解压 `winCodeSign` 符号链接报错。
  4. **无头会话 NSIS 卸载器纯 Node 回退**：在后台服务或无交互终端执行 `desktop:dist` 时，若 NSIS 卸载器 stub 无法在当前会话直接运行，自动回退到 `app-builder-lib` 内置的 `UninstallerReader` 纯 Node PE 解析器提取卸载器，并在异常时自动清理 `<10MB` 的半成品残骸，最后强制校验安装包体积（`≥ 30MB`）。
  5. **文件占用前置检测**：打包前预先检测 `release/` 下目标可执行文件是否被正在运行的 Heron 托盘进程锁定（`EBUSY` / `EPERM`），第一时间提示用户先退出托盘。
- **`asar` 故意关闭**：服务端作为独立 Node 子进程运行，并通过 `express.static` 直接读取 `dist/web`，纯文件目录可以避免 asar 路径带来的整类问题。
- **纯净打包边界**：`release/` 已纳入 `.gitignore`，不随源码提交大体积二进制；打包只包含运行所需内容（`dist/`、`desktop/`、品牌图标、生产依赖），不包含测试、源码、本地数据与日志。

## 已知限制

- 本地开源构建默认未做代码签名，Windows SmartScreen 首次启动可能提示「Windows 已保护你的电脑」（点「更多信息 → 仍要运行」即可）；正式商业分发可配置 `CSC_LINK` / `CSC_KEY_PASSWORD` 签名证书。
- 自动化 CI / 沙箱对 Chromium 使用工作区外的 profile 有限制，因此自动化测试通过 `HERON_USER_DATA_DIR` 指向工作区隔离 profile；安装版默认读写 `%APPDATA%\Heron`。

## 测试

- Playwright Electron E2E：启动、免登直达工作区、SSE 对话、插件目录、设置、日报导出下载、通知/剪贴板、关闭到托盘、退出停服、重启持久化、端口占用回退；另有 v0.33 标题栏/侧栏折叠/更新中心/生活订阅的 Playwright 验证。
- 打包后的 `release/win-unpacked/Heron.exe` 使用同一套 E2E 验证（对话、插件目录、导出）。
- 单元测试覆盖窗口位置校验、下载去重命名、空闲端口探测。
- Web 模式回归：`npm run typecheck`、构建、`/api/health`、私有回归套件。
