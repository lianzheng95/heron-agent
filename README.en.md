<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="80" height="80" />

<h1>Heron</h1>

<p>
  <a href="README.md">简体中文</a> · <strong>English</strong>
  &nbsp;|&nbsp;
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/CHANGELOG.md">Changelog</a>
</p>

</div>

Heron is a personal AI assistant that runs on your computer. Ask it to research a topic, analyze a spreadsheet or write a report. It can also track changes in the background and deliver regular updates to your inbox.

## Try a task

| Goal | Example request |
| --- | --- |
| [Track a project](docs/background-tasks.md) | Every Monday at 9 am, send my Heron inbox a summary of last week’s releases from these GitHub repositories. Include links to the release notes. |
| [Check a budget](docs/office-suite/sheets.md) | Compare this month’s expenses with my budget spreadsheet. Show the balance for each category and flag any overspending. |
| [Prepare a research talk](docs/workbench.md) | Find three recent papers on long-context models. Compare their experimental methods in a five-slide presentation. |

## Quick start

1. [Download the Windows installer](https://github.com/lianzheng95/heron-agent/releases/latest) or [run from source](docs/getting-started.md). Create a local profile.
2. Choose a model provider and enter your API key. Enable the plugins you need and connect your [data sources](docs/sources.md).
3. Open a chat and describe the task. For recurring work, specify when it should run and where to deliver the result.

Heron can stay in the system tray when you close the window. Keep your computer awake and Heron running for scheduled tasks.

## How Heron works

**45 plugins provide 193 tools.** Each plugin covers a domain such as paper search, calendars or spreadsheets. A plugin can provide tools with or without a data source.

- **Free tasks** start in chat. Heron [discovers tools on demand](docs/plugins.md#自由对话的工具发现) across all enabled plugins, within your permissions.
- **Workbenches** save your plugin selection, instructions and output format for recurring workflows. Start with one of [36 built-in workbenches](docs/workbench.md).

Both use DeepSeek Harness (DSH) and can delegate work to the background. Background tasks use authorized tools, check sources and files before delivery, and record the reason for a failure. [Background tasks and delivery](docs/background-tasks.md)

<details>
<summary>View the architecture diagram (Chinese)</summary>

![Free tasks and workbenches share plugins, scheduling and delivery checks](docs/design/heron-agent-architecture.svg)

[Architecture](docs/architecture.md) · [Plugin development](docs/plugins.md) · [Verification examples](docs/task-verification.md)

</details>

## Data and privacy

Workspaces, conversations and memory stay on your computer. Local profiles have no password. Configuration files can contain plaintext keys, so protect the workspace and its backups.

Cloud models and external plugins receive the content they need to handle your requests. **Cloud desktop observation is off by default.** Heron shows the capture scope and estimated cost before you enable it. [Data and permissions](docs/getting-started.md#数据与权限) · [Desktop observation and costs](docs/skydive.md)

## Evaluation

Across **320 tasks** scored under all four configurations with a live model, the strict pass rate rose from **72.8% to 84.1%** (269/320). Tool recall rose from 94.8% to 98.7%. The optimized configuration has yet to complete the full 830-task suite. [Method, latency and limitations](docs/evaluation.md)

---

[MIT License](LICENSE) · [Contributing](.github/CONTRIBUTING.md) · [Report a security issue](.github/SECURITY.md)
