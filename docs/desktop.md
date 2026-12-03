# Heron 桌面应用（Electron）

Heron 的桌面版与 Web 版**共用同一份功能代码**：同一个 Express + `node:sqlite` 服务端，同一份 React 构建产物。Electron 只负责窗口、托盘、开机启动和本地服务生命周期，因此新功能只需要写一次。

```
┌──────────────────────────── Heron.exe ────────────────────────────┐
│ Electron 主进程（desktop/main.cjs）                                │
│   ├─ 找空闲端口（优先 8787）→ 启动 dist/server/index.js 子进程      │
│   ├─ 等待 /api/health → BrowserWindow 加载 http://127.0.0.1:<port> │
│   ├─ 托盘 / 开机启动 / 单实例 / 窗口位置 / 外部链接                 │
│   └─ IPC：导出文件写入系统下载目录                                  │
│                                                                    │
│ 渲染进程 = dist/web（与浏览器模式完全相同的 React 应用）             │
└────────────────────────────────────────────────────────────────────┘
```

## 启动与打包

```bash
npm install                 # 首次需要下载 Electron（约 100MB）
npm run desktop             # 构建并打开桌面应用
npm run desktop:pack        # 生成免安装目录 release/win-unpacked/
npm run desktop:dist        # 生成 Windows 安装包与便携版到 release/
```

国内网络下载 Electron / electron-builder 依赖较慢时，可设置镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

`npm run desktop` 会先执行完整的 `npm run build`（服务端 tsc + 前端 Vite），再通过 `scripts/launch-app.mjs` 启动 Electron。启动器会清掉环境里的 `ELECTRON_RUN_AS_NODE`，避免 Electron 被当作 Node 运行。

## 数据与日志

| 形态 | 数据目录 | 日志目录 |
|---|---|---|
| 开发模式（`npm run desktop`） | 仓库 `data/` | 仓库 `logs/`，profile 在 `.desktop-profile/` |
| 安装版 | `%APPDATA%\Heron\data` | `%APPDATA%\Heron\logs` |
| 便携版 | exe 同目录 `HeronData\data` | 同目录 `HeronData\logs` |

- 可用 `DATA_DIR` / `HERON_LOG_DIR` 覆盖；测试还支持 `HERON_USER_DATA_DIR`、`HERON_WINDOW_STATE`、`HERON_DOWNLOADS_DIR`。
- 从 Web 模式迁移数据：退出桌面应用后，把仓库 `data/` 复制到对应形态的数据目录（安装版 `%APPDATA%\Heron\data`；便携版 `HeronData\data`）即可复用同一批用户、任务与记忆。
- 服务端日志写入 `logs/server.log`，桌面壳日志写入 `logs/desktop.log`；托盘菜单可直接打开两个目录。
- 端口优先使用 8787；被占用时自动选择空闲端口，窗口加载实际地址。

## 桌面行为

- **启动画面**：先显示 `desktop/splash.html`，服务就绪后切换到应用，不出现白屏。
- **关闭 = 隐藏到托盘**：关闭窗口不会停止本地服务；托盘菜单可重新打开、查看目录、退出。
- **开机启动**：安装版托盘菜单提供开关（`app.setLoginItemSettings`，带 `--hidden` 静默启动）。开发模式不显示该菜单。
- **单实例**：重复启动会聚焦已有窗口。
- **窗口位置**：正常尺寸/位置持久化，显示器变化导致越界时回退默认尺寸。
- **通知**：Electron 会话只放行 `notifications` 与剪贴板权限；任务完成提醒可正常弹出。
- **导出**：前端 `downloadFile()` 检测到 `window.heronDesktop` 后，通过 IPC 把字节交给主进程写入系统下载目录（自动去重命名），完成后发系统通知；Web 模式仍走浏览器下载。
- **外部链接**：非本地地址交给系统浏览器打开，应用内不允许导航离开本地服务。
- **服务自愈**：服务端异常退出后按退避自动重启（最多 5 次），窗口自动重载。

## 安全边界

- 渲染进程：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`；预加载脚本只暴露版本信息与一个导出函数。
- 导出 IPC 校验发送方必须是当前应用页面，单文件上限 50MB，文件名限制在下载目录内。
- 应用只连接 `127.0.0.1`，服务端安全模型（SSRF、路径隔离、密钥隔离、审批）与 Web 模式一致。
- **构建未签名**：Windows SmartScreen 可能提示，正式分发需要配置代码签名证书。

## 打包说明

- 使用 electron-builder 生成 NSIS 安装包、便携版和免安装目录：`release/Heron-<version>-Setup.exe`、`release/Heron-<version>-Portable.exe`、`release/win-unpacked/`。
- `asar` 故意关闭：服务端作为独立 Node 子进程运行，并通过 `express.static` 直接读取 `dist/web`，纯文件目录可以避免 asar 路径带来的整类问题。
- 打包只包含运行所需内容（`dist/`、`desktop/`、品牌图标、生产依赖），不包含测试、源码、本地数据与日志。

## 已知限制

- Windows 构建未做代码签名，SmartScreen 可能提示；正式分发前需要配置证书。
- 当前自动化执行环境对 Chromium 使用工作区外的 profile 有限制，因此测试通过 `HERON_USER_DATA_DIR` 指向工作区隔离 profile；安装版使用默认 `%APPDATA%\Heron` 的首次启动请在普通桌面会话验收。
- macOS / Linux 的打包产物尚未生成；`electron-builder` 配置目前只声明 Windows 目标。

## 测试

- Playwright Electron E2E：启动、登录、SSE 对话、46 个插件目录、设置、日报导出下载、通知/剪贴板、关闭到托盘、退出停服、重启持久化、端口占用回退。
- 打包后的 `release/win-unpacked/Heron.exe` 使用同一套 E2E 验证（对话、插件目录、导出）。
- 单元测试覆盖窗口位置校验、下载去重命名、空闲端口探测。
- Web 模式回归：`npm run typecheck`、构建、`/api/health`、私有回归套件。
