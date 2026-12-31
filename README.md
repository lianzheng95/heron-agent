<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="80" height="80" />

<h1>Heron</h1>

<p>
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  &nbsp;|&nbsp;
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/README.md">使用文档</a> ·
  <a href="docs/CHANGELOG.md">更新日志</a>
</p>

</div>

Heron 是一款运行在你电脑上的个人 AI 助手。你可以在对话里让它查资料、做表格、写报告，也可以让它在后台持续跟踪变化，定期把结果送到收件箱。

## Heron 能做什么

| 你想做什么 | 试着这样说 |
| --- | --- |
| [跟踪项目动态](docs/background-tasks.md) | 每周一早上九点，把这些 GitHub 仓库过去一周的发版记录整理成简报，附上原文链接，放到收件箱里。 |
| [核对预算](docs/office-suite/sheets.md) | 对照本月账单和预算表，按类别算出还剩多少钱。把超支的项目标出来。 |
| [准备组会](docs/workbench.md) | 找三篇最近发表的长上下文研究论文，比较它们的实验方法，整理成五页演示稿。 |

## 快速开始

1. [下载 Windows 安装包](https://github.com/lianzheng95/heron-agent/releases/latest)或[从源码启动](docs/getting-started.md)，创建本地用户。
2. 选择模型服务商，填写 API Key。在「插件」中启用需要的工具，按需连接[信息源](docs/sources.md)。
3. 打开对话，描述要做的事。需要定期执行时，告诉 Heron 什么时候运行、结果放在哪里。

关闭主窗口后，Heron 仍可在系统托盘中运行。要让任务按时执行，请让电脑保持唤醒。

## Heron 如何工作

Heron 内置 **45 个插件、193 个工具**。每个插件专注一个领域，如论文检索、日历或表格。插件可以连接数据源，也可以只提供工具。

- **自由任务**适合临时需求。Heron 会根据对话内容，在你的授权范围内从所有已启用的插件中[按需选择工具](docs/plugins.md#自由对话的工具发现)。
- **工作台**适合有固定流程的工作。你可以从 [36 个内置场景](docs/workbench.md)中选择一个，保存常用插件、工作要求和交付格式。

两种入口共用 DeepSeek Harness（DSH），都支持[后台执行与交付](docs/background-tasks.md)。后台任务只使用已授权的工具，交付前会核对来源和文件，失败时会记录原因。

<details>
<summary>查看架构图</summary>

![自由任务和工作台如何共用插件，以及后台任务如何调度、核验和交付](docs/design/heron-agent-architecture.svg)

[架构设计](docs/architecture.md) · [插件开发](docs/plugins.md) · [任务核验案例](docs/task-verification.md)

</details>

## 数据与隐私

工作区、对话和记忆保存在本机。本地账户不设密码，配置文件可能含有明文密钥。请妥善保管工作区和备份。

使用云端模型或外部插件时，相关内容会发送给所选服务。**云端桌面观察默认关闭**，开启前会提示截图范围和预计费用。[数据与权限](docs/getting-started.md#数据与权限) · [桌面观察与费用](docs/skydive.md)

## 评测结果

我们用真实模型对比了四组配置。题库共 830 题，其中 320 题完成了全部四组评测。在这 320 题上，严格通过率从 **72.8% 提升到 84.1%**，工具召回率从 94.8% 提升到 98.7%。[评测方法、耗时与局限](docs/evaluation.md)

---

[MIT 许可证](LICENSE) · [参与开发](.github/CONTRIBUTING.md) · [反馈安全问题](.github/SECURITY.md)
