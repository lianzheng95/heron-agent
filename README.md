<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="80" height="80" />

<h1>Heron</h1>

<p><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p>
  <a href="#简介">简介</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#核心能力">核心能力</a> ·
  <a href="#数据与隐私">数据与隐私</a> ·
  <a href="#测试结果">测试结果</a> ·
  <a href="#文档">文档</a>
</p>

</div>

## 简介

Heron 是一款运行在你电脑上的个人 AI 助手。你可以在对话里让它查资料、处理文件，也可以让它在后台跟踪变化，定期汇报或在有新进展时提醒你。

<!-- GitHub 按行组交替着色。表头使用第二行，每个内容行独立分组，以适配浅色和深色主题。 -->
<table>
  <thead>
    <tr></tr>
    <tr><th width="118" nowrap align="left">场景</th><th align="left">在对话中试试这些指令</th></tr>
  </thead>
  <tbody>
    <tr><td nowrap><a href="docs/workbench.md">准备组会</a></td><td>找三篇关于长上下文模型的新论文，比较它们的实验方法，做成五页演示稿。</td></tr>
  </tbody>
  <tbody>
    <tr><td nowrap><a href="docs/getting-started.md#核对预算">核对预算</a></td><td>我已把《本月账单》和《分类预算》导入「在线表格」。请按类别算出还剩多少钱，标出超支项，保留原表。</td></tr>
  </tbody>
  <tbody>
    <tr><td nowrap><a href="docs/background-tasks.md">跟踪项目</a></td><td>每周一早上九点，把这些 GitHub 仓库过去一周的发布记录整理成简报，附上原文链接，放进收件箱。</td></tr>
  </tbody>
</table>

## 快速开始

1. [下载 Windows 安装包](https://github.com/lianzheng95/heron-agent/releases/latest)或[从源码启动](docs/getting-started.md#从源码运行)，创建本地用户。
2. 选择模型服务商，填写 API Key。在「插件」中开启所需功能，连接相应的信息源。
3. 打开对话，描述要完成的任务。需要定期执行时，告诉 Heron 何时运行、结果放在哪里。

关闭主窗口后，Heron 仍可在系统托盘中运行。要让任务按时执行，请让电脑保持唤醒。

## 核心能力

### 运行时

Heron 在本机保存对话和记忆。调度器常驻后台，在指定时间或监控条件满足时启动独立进程，任务完成后进程退出。前台对话和后台任务都通过 DeepSeek Harness（DSH）调用模型和工具。[运行架构](docs/architecture.md)

### 三层框架

<table>
  <thead>
    <tr></tr>
    <tr><th width="120" nowrap align="left">层次</th><th align="left">作用</th><th align="left">以准备组会为例</th></tr>
  </thead>
  <tbody>
    <tr><td nowrap><a href="docs/sources.md">插件层</a></td><td>每个插件专注一个领域，可以接入信息源、提供工具，或兼具两者。45 个内置插件共支持 40 种信息源和 193 个工具。</td><td>arXiv 插件检索论文，在线演示插件制作幻灯片。</td></tr>
  </tbody>
  <tbody>
    <tr><td nowrap><a href="docs/workbench.md">工作台层</a></td><td>按场景组合插件和技能，保存常用要求。内置 36 种场景，每个工作台都有独立对话。</td><td>在「科研学术」工作台里设定检索范围和汇报格式。</td></tr>
  </tbody>
  <tbody>
    <tr><td nowrap><a href="docs/background-tasks.md">任务层</a></td><td>指定本次目标、输入、时间和交付物。</td><td>这周只看长上下文模型，周五前交付五页演示稿。</td></tr>
  </tbody>
</table>

- **自由任务**可以直接在普通对话中使用所有已启用且获授权的插件，无需创建工作台。
- **工作台任务**沿用该工作台的配置，在场景允许的范围内使用你选定的插件。

<details>
<summary>查看 Heron 架构图</summary>

![自由任务与工作台任务共用插件和执行框架，后台任务由时间或事件触发，核验后交付](docs/design/heron-agent-architecture.svg)

</details>

### 工具发现

自由任务可用的工具较多时，Heron 先选出与当前请求相关的工具，再随对话按需补充。例如，先用 arXiv 查论文，等你说「把对比结果做成幻灯片」时，再加载演示工具。每次调用前都会重新检查权限。[工具发现机制](docs/plugins.md#自由对话的工具发现)

### 执行与交付

任务可以立即执行、按时运行，也可以持续监控信息源。Heron 会按要求核对来源、关键数字和输出文件，再把结果交付到对话、工作区或收件箱。后台任务未能完成时，可以查看运行记录和失败原因。[后台任务指南](docs/background-tasks.md)

### Always-on 用户画像

在 Windows 版的「Always-on · 活动画像」工作台中，你可以回顾近七天在所选应用上花了多少时间。Heron 会区分重复出现的习惯和临时任务，只有经你确认的习惯才会写入长期画像。[活动画像与控制选项](docs/skydive.md)

## 数据与隐私

- 工作区、对话和记忆**保存在本机**。本地账户不设密码，配置文件可能含有明文密钥，请妥善保管工作区和备份。[数据与权限](docs/getting-started.md#数据与权限)
- 使用**云端模型或外部服务**时，Heron 会向相应服务发送处理任务所需的内容。
- 桌面观察需单独授权，默认仅在本机统计所选应用的使用时长。**云端观察默认关闭**，开启后会向 DeepSeek 发送所选窗口的截图。启用前会提示采集范围和[预计费用](docs/skydive.md#实时观察费用和采样)。

## 测试结果

我们使用 DeepSeek Flash、公开外部数据和隔离的业务样本进行测试。题库共 830 题，下表仅对比四组配置都已评分的 **320 道题**。每轮都取得必要的工具结果，且整段对话满足任务要求，才算严格通过。

<table>
  <thead>
    <tr></tr>
    <tr><th align="left">指标</th><th align="right">基线</th><th align="right">优化后</th></tr>
  </thead>
  <tbody>
    <tr><td>严格通过率</td><td align="right">72.8% (233/320)</td><td align="right"><strong>84.1% (269/320)</strong></td></tr>
  </tbody>
  <tbody>
    <tr><td>跨插件任务通过率</td><td align="right">66.7%</td><td align="right">84.3%</td></tr>
  </tbody>
  <tbody>
    <tr><td>至少五轮的任务通过率</td><td align="right">59.7%</td><td align="right">79.1%</td></tr>
  </tbody>
  <tbody>
    <tr><td>工具召回率</td><td align="right">94.8%</td><td align="right">98.7%</td></tr>
  </tbody>
  <tbody>
    <tr><td>输入缓存命中率</td><td align="right">53.6%</td><td align="right">55.8%</td></tr>
  </tbody>
</table>

总 Token 用量增加约 0.4%。计入共享队列等待后，单轮耗时 P95 从 10.29 秒升至 26.20 秒。[测试方法、完整数据与局限](docs/evaluation.md)

## 文档

- **使用指南** · [安装与配置](docs/getting-started.md) · [插件与信息源](docs/sources.md) · [工作台](docs/workbench.md) · [桌面端](docs/desktop.md)
- **办公应用** · [文档](docs/office-suite/docs.md) · [表格](docs/office-suite/sheets.md) · [演示](docs/office-suite/slides.md)
- **开发与测试** · [插件开发](docs/plugins.md) · [任务核验案例](docs/task-verification.md) · [贡献指南](.github/CONTRIBUTING.md)

[全部文档](docs/README.md) · [更新日志](docs/CHANGELOG.md) · [安全反馈](.github/SECURITY.md) · [MIT 许可证](LICENSE)
