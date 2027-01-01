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

<!-- GitHub stripes rows within each row group. Put the header second and give each data row its own group for both themes. -->
<table>
  <thead>
    <tr></tr>
    <tr><th width="165" align="left">Goal</th><th align="left">Try this in chat</th></tr>
  </thead>
  <tbody>
    <tr><td><a href="docs/workbench.md">Prepare for a lab meeting</a></td><td>Find three recent papers on long-context models. Compare their experimental methods in a five-slide presentation.</td></tr>
  </tbody>
  <tbody>
    <tr><td><a href="docs/getting-started.md#核对预算">Check a budget</a></td><td>I’ve imported “Monthly expenses” and “Category budgets” into Heron Sheets. Show the remaining budget by category and flag overspending. Leave both sheets unchanged.</td></tr>
  </tbody>
  <tbody>
    <tr><td><a href="docs/background-tasks.md">Track projects</a></td><td>Every Monday at 9 am, put a summary of last week’s releases from these GitHub repositories in my Heron inbox. Include links to the release notes.</td></tr>
  </tbody>
</table>

## Quick start

1. [Download the Windows installer](https://github.com/lianzheng95/heron-agent/releases/latest) or [run from source](docs/getting-started.md#从源码运行), then create a local user.
2. Choose a model provider and enter your API key. Enable the plugins you need and connect any relevant data sources.
3. Start a new chat and try a [self-contained example](docs/getting-started.md#试用新会话样例) or describe your task. For recurring work, specify when it should run and where to deliver the results.

Heron can keep running in the system tray after you close the main window. Keep your computer awake for scheduled tasks.

## Core capabilities

### Runtime

Heron stores conversations and memories locally and keeps a scheduler running in the background. When a task is due or a monitored event matches your criteria, Heron starts a separate process that exits when the task ends. Both chat and background tasks use DeepSeek Harness (DSH) to call models and tools. [Runtime architecture](docs/architecture.md)

### Three-layer design

<table>
  <thead>
    <tr></tr>
    <tr><th width="150" nowrap align="left">Layer</th><th align="left">What it does</th><th align="left">Lab meeting example</th></tr>
  </thead>
  <tbody>
    <tr><td nowrap><a href="docs/sources.md">Plugins</a></td><td>Each plugin serves one domain with a data source, tools or both. The 45 built-in plugins offer 40 source types and 193 tools.</td><td>Use arXiv to find papers and the slides plugin to build a deck.</td></tr>
  </tbody>
  <tbody>
    <tr><td nowrap><a href="docs/workbench.md">Workbenches</a></td><td>Group plugins and skills. Save custom rules for any of the 36 built-in roles. Each has a separate chat.</td><td>Save search filters and a slide format for your lab.</td></tr>
  </tbody>
  <tbody>
    <tr><td nowrap><a href="docs/background-tasks.md">Tasks</a></td><td>Set the goal, inputs, deadline and type of output.</td><td>Cover long-context models this week. Deliver five slides by Friday.</td></tr>
  </tbody>
</table>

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

We ran DeepSeek Flash on **830 tasks** with public data and isolated fixtures. Both the baseline and the default reasoning configuration used frozen server snapshots. A strict pass requires valid tool results and a satisfactory response across the whole conversation. Desktop delivery, scheduled execution and notifications are tested separately.

<table>
  <thead>
    <tr></tr>
    <tr><th align="left">Metric</th><th align="right">Baseline</th><th align="right">Default reasoning</th></tr>
  </thead>
  <tbody>
    <tr><td>Strict pass rate</td><td align="right">71.9% (597/830)</td><td align="right"><strong>86.4% (717/830)</strong></td></tr>
  </tbody>
  <tbody>
    <tr><td>Cross-plugin pass rate</td><td align="right">68.2%</td><td align="right">87.4%</td></tr>
  </tbody>
  <tbody>
    <tr><td>Pass rate for tasks with at least five turns</td><td align="right">62.9%</td><td align="right">83.7%</td></tr>
  </tbody>
  <tbody>
    <tr><td>Tool recall</td><td align="right">95.4%</td><td align="right">99.1%</td></tr>
  </tbody>
  <tbody>
    <tr><td>Input token cache hit rate</td><td align="right">56.9%</td><td align="right">57.0%</td></tr>
  </tbody>
</table>

Total token usage rose by 5.8%. The 95th percentile of turn latency, including time in the shared queue, went from 15.44 to 19.36 seconds. [Full results and limitations](docs/evaluation.md)

In a separate [450-task plugin retest](test/reports/plugin-retest-20270101/README.md), the strict pass rate rose from 80.4% to 82.4%, driven by permission checks. The pass rate on the 290 business tasks fell from 92.1% to 89.3%.

## Documentation

Most guides are in Simplified Chinese.

- **User guides** · [Setup](docs/getting-started.md) · [Plugins and data sources](docs/sources.md) · [Workbenches](docs/workbench.md) · [Desktop app](docs/desktop.md)
- **Office apps** · [Documents](docs/office-suite/docs.md) · [Spreadsheets](docs/office-suite/sheets.md) · [Slides](docs/office-suite/slides.md)
- **Development and testing** · [Plugin development](docs/plugins.md) · [Task verification examples](docs/task-verification.md) · [Contributing](.github/CONTRIBUTING.md)

[All documentation](docs/README.md) · [Changelog](docs/CHANGELOG.md) · [Report a security issue](.github/SECURITY.md) · [MIT license](LICENSE)
