# 安装与配置

[返回首页](../README.md) · [文档目录](README.md) · [桌面端说明](desktop.md)

## 安装桌面版

在 Windows 上，前往 [GitHub Releases](https://github.com/lianzheng95/heron-agent/releases/latest)，在 Assets 中选择以 `-Setup.exe` 结尾的安装程序。安装包包含运行环境，无需另装 Node.js。若系统提示发布者未知，请先确认下载来源。

## 从源码运行

Windows、macOS 和 Linux 均可使用 Node.js 24 或更高版本和 npm。项目使用 Node.js 内置的 SQLite，无需额外安装数据库。

```bash
git clone https://github.com/lianzheng95/heron-agent.git
cd heron-agent
npm ci
npm run desktop
```

首次运行会下载 Electron 并构建应用。如果下载很慢，参阅[桌面端安装与镜像配置](desktop.md#启动与打包)。

## 第一次使用

1. **创建本地用户**。 Heron 为每位用户建立独立目录，保存对话、任务、记忆和模型配置。
2. **连接模型**。 在引导页选择服务商和模型，填写 API Key。也可以稍后在「用户配置」里填写。需要为不同任务选择模型时，查看[模型连接与对话分支](multi-api-and-fork.md)。
3. **按任务启用插件**。 在「插件」中打开需要的功能，检查连接状态和读写权限。只处理本地文档时，可以先使用办公插件。需要跟踪项目动态时，再接入 [GitHub 等信息源](sources.md)。
4. **先试一次**。 例如，把一份表格放入工作区，让 Heron「读取这份表格，列出金额最高的三项，保留原文件」。确认使用的文件和结果后，再按需要设置[定时任务](background-tasks.md)。

关闭主窗口后，Heron 可以继续在系统托盘运行。要完全停止后台任务，请从托盘菜单退出应用。

## 环境变量

从源码运行时，可将仓库根目录的 [`.env.example`](../.env.example) 复制为 `.env`。常用选项如下。

| 变量 | 用途 |
| --- | --- |
| `PI_PROVIDER`、`PI_MODEL` | 默认服务商和模型 |
| `DEEPSEEK_API_KEY`、`ANTHROPIC_API_KEY` | 对应服务商的密钥，也可在应用内填写 |
| `GITHUB_TOKEN` | 可选，用于 GitHub 查询和更新检查 |
| `DEMO_MODE` | 设为 `1` 可使用演示模式，演示结果不代表真实模型效果 |
| `PORT` | 单独运行服务时的端口，默认 `8787`。桌面端会自动选择可用端口 |

## 数据与权限

- **文件位置**。 源码启动时，数据一般在仓库的 `workspace/<用户名>/` 下。Windows 安装版默认保存在 `%APPDATA%\Heron\workspace\<用户名>\`。更换安装目录不等于迁移数据。参阅[数据与日志](desktop.md#数据与日志)。
- **本机访问**。 服务绑定在 `127.0.0.1`，并检查浏览器请求来源和端口。用户档案不设密码，其他能访问本机服务的程序也可能读取数据。多人共用电脑时，请使用不同的操作系统账户。
- **凭据**。 在设置中保存的密钥可能以明文写入用户目录下的 `.heron/config.json`。请限制工作区、`.env` 和备份的访问权限，分享诊断材料前先检查内容。
- **日志与缓存**。 访问日志使用路由模板，桌面端过滤服务进程的原始输出。聊天、事件流和文档附件要求浏览器不缓存内容。升级会保留历史日志、缓存、对话和备份。
- **外部请求**。 云端模型会接收处理任务所需的输入。插件查询和更新检查也可能联网。使用第三方服务前，请检查授权范围和计费设置。
- **桌面观察**。 云端观察默认关闭。开启后，授权应用的截图可能发给模型服务商。请先阅读[观察方式、费用与删除方法](skydive.md)。

## 开发与打包

| 命令 | 用途 |
| --- | --- |
| `npm run desktop` | 编译并启动桌面应用 |
| `npm run build` | 构建服务端与网页资源到 `dist/` |
| `npm run typecheck` | 检查 TypeScript 类型 |
| `npm run test:harness` | 运行当前仓库提供的工程回归测试 |
| `npm run check:secrets` | 扫描 Git 跟踪文件中的常见密钥特征 |
| `npm run desktop:pack` | 生成本机免安装目录 |
| `npm run desktop:dist` | 生成当前平台的安装包 |
| `npm run desktop:dist -- --review` | 在独立目录生成审核版，禁用自动发布 |

服务端代码在 `server/`，前端在 `web/`，桌面窗口和原生功能在 `desktop/`。构建及打包命令由 `scripts/` 提供。详见[架构设计](architecture.md)与[贡献指南](../.github/CONTRIBUTING.md)。
