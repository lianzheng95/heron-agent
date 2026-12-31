<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="80" height="80" />

<h1>Heron</h1>

<p><a href="README.md">简体中文</a> · <strong>English</strong></p>

<p>
  <a href="#introduction">Introduction</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#core-capabilities">Core capabilities</a> ·
  <a href="#data-and-privacy">Data and privacy</a> ·
  <a href="#test-results">Test results</a> ·
  <a href="#documentation">Documentation</a>
</p>

</div>

## Introduction

Heron is a personal AI assistant that runs on your computer. Ask it to research a topic or work with your files in chat. It can also track changes in the background, send regular reports and alert you when something new happens.

| Goal | Example request |
| --- | --- |
| Prepare for a lab meeting | Find three recent papers on long-context models. Compare their experimental methods in a five-slide presentation. |
| Check a budget | Compare this month’s expenses with my budget spreadsheet. Show how much is left in each category and flag any overspending. |
| Track projects | Every Monday at 9 am, put a summary of last week’s releases from these GitHub repositories in my Heron inbox. Include links to the release notes. |

## Quick start

1. [Download the Windows installer](https://github.com/lianzheng95/heron-agent/releases/latest) or [run from source](docs/getting-started.md#从源码运行), then create a local user.
2. Choose a model provider and enter your API key. Enable the plugins you need and connect any relevant data sources.
3. Open a chat and describe the task. For recurring work, specify when it should run and where to deliver the results.

Heron can keep running in the system tray after you close the main window. Keep your computer awake for scheduled tasks.

## Core capabilities

### Runtime

Heron stores conversations and memories locally and keeps a scheduler running in the background. When a task is due or a monitored event matches your criteria, Heron starts a separate process that exits when the task ends. Both chat and background tasks use DeepSeek Harness (DSH) to call models and tools. [Runtime architecture](docs/architecture.md)

### Three-layer design

| Layer | What it does | Lab meeting example |
| --- | --- | --- |
| [Plugins](docs/sources.md) | Each plugin focuses on one domain. It can supply a data source, tools or both. The 45 built-in plugins support 40 source types and 193 tools. | The arXiv plugin finds papers. The slides plugin builds the presentation. |
| [Workbenches](docs/workbench.md) | Combine plugins and skills, and save recurring instructions. Choose from 36 built-in scenarios. Each workbench has its own chat. | Save your search criteria and preferred presentation format in a research workbench. |
| Tasks | Specify the goal, inputs, deadline and deliverable for one assignment. | This week, focus on long-context models and deliver five slides by Friday. |

- **Free tasks** in a regular chat can use any enabled plugin you’ve authorized. You can start without a workbench.
- **Workbench tasks** inherit the workbench settings and use the plugins you selected within the scenario’s limits.

<details>
<summary>View the Heron architecture diagram</summary>

![Free tasks and workbench tasks share plugins and an execution framework. Schedules and events trigger background tasks, with checks before delivery.](docs/design/heron-agent-architecture.svg)

</details>

### Tool discovery

When many tools are available in a free task, Heron selects a small set for the current request and loads more as the conversation develops. Ask Heron to find papers and it can start with the arXiv search tool. Follow up with “Turn the comparison into slides” and it can load the presentation tools. Heron checks permissions before every call. [How tool discovery works](docs/plugins.md#自由对话的工具发现)

### Execution and delivery

Run a task immediately, schedule it or monitor a source for changes. Heron checks sources, key figures and output files against the task requirements, then delivers results to your chat, workspace or inbox. If a background task fails, the run history records the reason. [Background task guide](docs/background-tasks.md)

### Always-on user profile

On Windows, the Always-on activity workbench shows how much time you spent in selected apps over the past seven days. Heron distinguishes recurring habits from temporary tasks. Only habits you confirm become part of your long-term profile. [Activity tracking and controls](docs/skydive.md)

## Data and privacy

- Heron **stores your workspace, conversations and memories locally**. Local accounts have no password. Configuration files may contain plaintext API keys, so protect your workspace and backups.
- When you use **cloud models or external services**, Heron sends them the content needed to process your request. [Data and permissions](docs/getting-started.md#数据与权限)
- Desktop observation requires separate consent. By default, it tracks app usage time locally. **Cloud observation is off by default**. It sends screenshots of selected windows to DeepSeek. Heron shows the scope and [estimated cost](docs/skydive.md#实时观察费用和采样) before you enable it.

## Test results

We tested Heron with DeepSeek Flash, public data sources and isolated business samples. The test suite contains 830 tasks. This comparison covers only the **320 tasks** scored under all four configurations. A strict pass requires valid results from the necessary tools on each turn and a conversation that meets the overall task requirements.

| Metric | Baseline | Optimized |
| --- | ---: | ---: |
| Strict pass rate | 72.8% (233/320) | **84.1% (269/320)** |
| Cross-plugin pass rate | 66.7% | 84.3% |
| Pass rate for tasks with at least five turns | 59.7% | 79.1% |
| Tool recall | 94.8% | 98.7% |
| Input token cache hit rate | 53.6% | 55.8% |

Total token usage rose by about 0.4%. Including time in the shared queue, 95th-percentile latency per turn rose from 10.29 to 26.20 seconds. [Methodology, full results and limitations](docs/evaluation.md)

## Documentation

Most guides are in Simplified Chinese.

- **User guides** · [Setup](docs/getting-started.md) · [Plugins and data sources](docs/sources.md) · [Workbenches](docs/workbench.md) · [Desktop app](docs/desktop.md)
- **Office apps** · [Documents](docs/office-suite/docs.md) · [Spreadsheets](docs/office-suite/sheets.md) · [Slides](docs/office-suite/slides.md)
- **Development and testing** · [Plugin development](docs/plugins.md) · [Task verification examples](docs/task-verification.md) · [Contributing](.github/CONTRIBUTING.md)

[All documentation](docs/README.md) · [Changelog](docs/CHANGELOG.md) · [Report a security issue](.github/SECURITY.md) · [MIT license](LICENSE)
