<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="96" height="96" />

<h1>Heron</h1>

<p><strong>Always on. Only about you. A local-first, always-on personal AI agent.</strong></p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-0f766e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/releases"><img src="https://img.shields.io/badge/dev-1.2.1-0f766e?style=flat-square" alt="v1.2.1-dev" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lianzheng95/heron-agent/ci.yml?branch=main&amp;style=flat-square" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>English</strong> · <a href="README.md">简体中文</a>
  &nbsp;|&nbsp;
  <a href="#what-is-heron">Overview</a> ·
  <a href="#capabilities">Capabilities</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#documentation">Docs</a>
</p>

</div>

---

## What is Heron

**Development build v1.2.1 is unreleased.** The latest published release is v1.0.8.

Heron is a personal AI assistant that runs on your computer. Ask it to research a question, create a document or spreadsheet, or monitor sources on a schedule. The desktop app can stay in the system tray and deliver results to your inbox and briefings.

**45 plugins provide 193 tools. The 36 built-in workbenches combine plugins for specific workflows.** Each plugin focuses on one domain and can provide tools with or without a data source. Free tasks can discover chat tools across all enabled plugins within your permissions. Workbench tasks also follow the scenario and plugin selection. Both use DeepSeek Harness (DSH) to run the model and tools.

Heron tracks sources and dates across turns. For example, it can reconcile a monthly spending cap with recorded expenses, then separate transport costs when you narrow a reimbursement request. It checks conflicting claims before delivery and turns tools off during draft corrections.

Your workspace, credentials and memory are stored locally. Cloud models and external plugins receive relevant requests when you use them. See [Privacy and security](#privacy-and-security).

### v1.2.1 security and privacy

This patch restricts desktop permissions and browser access to the API, reduces personal information in logs and disables caching of document attachments. Requests for a missing profile stop and prompt you to select a profile again. See [Privacy and security](#privacy-and-security) and the [changelog](docs/CHANGELOG.md).

### Historical v1.2.0 model evaluation

**On the 320 tasks scored across all four versions, the strict pass rate rose from 72.8% to 84.1% (269/320).** The evaluation used `deepseek-flash`, public data and isolated business records. Each conversation had to meet the accuracy, coverage, usability and continuity thresholds, with valid results for every required tool group on each turn.

| Matched tasks | Baseline | Default reasoning |
|---|---:|---:|
| All matched tasks | 233/320 | 269/320 |
| All plugin tasks | 164/228 | 182/228 |
| Business tasks within plugins | 123/147 | 133/147 |
| Workbench tasks | 64/86 | 81/86 |
| Free tasks | 5/6 | 6/6 |
| Cross-plugin tasks | 72/108 | 91/108 |
| Five or more turns | 40/67 | 53/67 |
| Mean quality score out of 100 | 92.3 | 94.6 |
| Tool recall | 94.8% | 98.7% |
| Input cache hit rate | 53.6% | 55.8% |
| Total tokens used for execution | 5,462,625 | 5,483,039 |
| P95 turn time including queueing | 10.29 s | 26.20 s |

Cross-plugin and multi-turn tasks overlap with the other groups. Turn times include time spent in the shared queue, where the default version waited longer.

Only the baseline has scores for all 830 tasks. The matched set includes 305 original tasks and 15 new ones. **The 84.1% result applies only to this subset.** Later fixes for budgets, reimbursement and catalog metrics have passed offline tests and await a live rerun. [Task catalog](test/reports/v1.2.0/matrix-plus-20261231/TASKS.md) · [Matched results and regressions](test/reports/v1.2.0/matrix-plus-20261231/CHECKPOINT.md) · [Method and limitations](test/reports/v1.2.0/matrix-plus-20261231/README.md)

<details>
<summary>Background delivery and earlier evaluations</summary>

Workers must submit a result through `finish_task`. A missed deadline or missing submission leaves a failed run with diagnostic evidence.

The [functional evaluation](test/EVALUATION.md) retains 240 baseline tasks and adds 24 workspace tasks across 12 scenarios. Run `npm run test:harness` for offline engineering checks. The live `npm run test:functional` suite uses `deepseek-flash`, requires a working connection and a `DEEPSEEK_API_KEY`, and may incur charges. In the [four-round evaluation](test/WORKSPACE-20261217.md), v1.1.4 passed 19 of 24 tasks. Errors remain in change records and final replies.

</details>

## Capabilities

### Agent runtime

- **Chat orchestrator + isolated workers**: chats answer in real time; monitors, schedules and one-off tasks run in short-lived worker processes with step / cost / time budgets.
- **Reliable scheduling**: deduplicated inbox, persistent timers with jitter and backoff, lease recovery, daily cost caps and quiet hours.
- **Multi-model routing, per-node binding & forks**: configure one API key per provider to unlock all of its models; configure distinct **default orchestrator** and **default worker** models, switch models per session or message node, and fork any conversation from any message.
- **Provenance**: every task, result, briefing and memory carries source tags and can be traced back in the UI.

### Plugins, workbenches and tasks

A plugin covers one domain and can provide a data source, tools or both. Free chat can draw on all enabled plugins. A workbench combines a selection of plugins with a role, skills and delivery requirements. Either entry point can delegate work to a background worker.

![Heron architecture diagram in Chinese. Free chat and workbenches share plugins, permission checks and the DeepSeek Harness execution loop.](docs/design/heron-agent-architecture.svg)

Heron ranks eligible tools locally. When an ordinary free chat has more than 18 candidates, the first request includes up to 12 common or matching tools plus `tool_search`. Dedicated office requests can retain additional tools. In an offline example about new papers and upcoming events, the first request sent 11 definitions from a pool of 190 candidates, including paper search and calendar lookup.

The model can use `tool_search` to load up to six matches per page or browse with `*` without loading any. DeepSeek Harness makes new matches available on the next step of the same turn. Each user message starts a fresh selection. Search respects tool switches, task constraints and file access rules. Background workers keep their own delegated permissions.

In a [DeepSeek Flash evaluation](test/reports/v1.2.0/tool-discovery-20261230/RESULTS.md), 20 read-only tasks ran twice against isolated synthetic data. Tuning raised first-step recall from 36/68 to 68/68 and reduced total tokens by 37.3% compared with the initial discovery implementation. All 40 runs returned the required facts with supporting tool results. Of those, 37 also met the formatting requirements. The results include retests of cases used for tuning.

A [live evaluation with public data](test/reports/v1.2.0/external-discovery-20261230/RESULTS.md) covered seven new eight-turn business conversations. Compared with the previous discovery version, first-step recall rose from 38/49 to 49/49, total tokens fell by 28.6%, and uncached input fell by 44.5%. Strict passes rose from 44/56 to 45/56. Both versions passed 15/16 turns on the final held-out cases. Changing the tool list reduced prefix cache reuse. Restoring the original list soon afterwards recovered the earlier hits. The report separates tool results, blind quality scores, and held-out cases.

A [multi-turn evaluation](test/reports/v1.2.0/conversation-state-20261230/RESULTS.md) repeated four new nine-turn scenarios three times each. The baseline passed every turn in 4/12 conversations and the revised version passed 5/12. Both covered all 84 required tool selections on the first step. Total tokens fell by 5.2%, while input cache reuse fell from 69.1% to 66.6%.

### Always-on activity profile

On Windows, open **Workbenches → Personal productivity → Always-on · 活动画像**. Enable Open Skydive, select apps and confirm in the desktop dialog. App timing, local frame comparison and local OCR require no paid API. Pause from the tray.

**Live observation is a high-cost option and starts off.** The workbench and native confirmation dialog show an estimated CNY 44.33–427.81 per month for eight hours a day over 30 days. The desktop dialog defaults to Cancel. Heron checks the selected foreground window every second and can send one or two screenshots every five seconds. Summaries run about every five minutes. The daily limit is CNY 36 at peak rates. Restarting or switching users requires fresh consent. Existing grants stay at their original frequency.

Low-frequency cloud observation remains available at an estimated CNY 2.88–11.17 per month, capped at CNY 1.20 per day. It sends at most one screenshot every two minutes. Both cloud modes use a registered official DeepSeek connection. Screenshots may contain sensitive information. See [cost assumptions and offline coverage](docs/skydive.md#实时观察费用和采样) and the earlier [low-frequency benchmark](test/reports/v1.2.0/skydive-vision-20261230/RESULTS.md).

The workbench shows daily totals, app switches and hourly activity. It keeps 30 days of local aggregates. Multiple recurring patterns from the last seven days come with supporting dates. Short projects and weak signals stay separate and cannot be saved as habits. See the [14-day comparison](test/reports/v1.2.0/skydive-cycle-20261230/RESULTS.md). Only habits you confirm enter long-term memory. Allowing tools to read summaries is a separate choice and may send aggregates to the configured model. See [controls and data handling](docs/skydive.md).

### Sources and tools (45 plugins · 40 source types · 193 tools)

| Category | Coverage |
|---|---|
| Messaging & mail | Feishu, DingTalk, WeCom notifications, local mail archives, webhooks (including Slack events) |
| Knowledge & productivity | Obsidian, Feishu documents, Base, Sheets and ICS calendars |
| Engineering & ops | GitHub, npm/PyPI advisories, uptime & TLS checks, Hacker News, V2EX |
| Finance, research & life | **A-share real-time market stream & multi-factor quant watch** (keyless dual-provider quotes/K-lines, buy/sell/position-sizing signal alerts, strictly read-only — never executes trades), FX & crypto, arXiv, Hugging Face, PubMed, podcasts, RSS, Amap, weather, bills, health |
| Flash-sale & recruiting | **Taobao / JD flagship flash-sale restock watch & safe auto-add-to-cart alerts** (1-click local browser QR login, keyless product search, 30s out-of-stock restock polling, never submits orders or pays), **BOSS Zhipin / Maimai resume-prerequisite 5-D job matching** (PDF/Word/Markdown resume upload), 12306, flights/hotels, Meituan, Dianping |

Plugins can be enabled, disabled and connection-tested in the app, or written by yourself — see [plugins](docs/plugins.md).

### Workbenches (36 scenarios)

Finance, consulting, accounting, marketing, design, e-commerce, teaching, healthcare, research, legal, HR, product, engineering, project management, data, writing, media, translation, sales, recruiting, personal assistant and more.

- Every workbench is an **independent conversation** with its own brief, skills and artifact canvas.
- Choose domain plugins when creating or editing a workbench. Clearing all selections keeps only the shared capabilities allowed by that scenario. Selecting a plugin leaves its global switch unchanged.
- Artifacts export to Markdown / HTML / CSV / Excel / Word / PowerPoint and can be imported into the online editors.

### Online docs / sheets / slides

A built-in office suite engineered for full Feishu / Lark Docs, Sheets and Slides parity — unified by an immersive single-header editor shell and a nested Cloud Drive folder tree, and exposed to the agent through **107 tools**.

- **Docs**: block editing, floating selection bubble toolbar, per-span font sizes, categorised `/` slash menu, offline Mermaid diagrams (flowcharts, sequence, state & mindmaps), 14-tone callouts, quoted selection comments, outline, version history, Word / Markdown import & export.
- **Sheets**: multi-sheet tabs with tab colours & drag reorder, **116 functions** with live formula autocomplete & parameter signature hints, point-and-click cell references with coloured overlays & `F4` `$` cycling, format painter, conditional formatting, capsule validation pills, pivot tables, charts, 10 formula-backed templates, Excel / CSV import & export.
- **Slides**: 8 layouts, 6 themes, double-click inline shape text, rubber-band marquee & multi-selection quick bar, canvas zoom & clipboard/drag-and-drop image upload, element animations & live slide transitions, presenter mode with `G` slide grid overview & `W` pen annotations, PPTX import & export.

### Memory and briefings

- **4-layer Memory RSI**: working context → episodic memory → semantic memory → core profile, with dedupe, corrections and forgetting-curve weights.
- **Full-system activity capture & zero-Feishu local file diff perception**: captures all user operations inside Heron (Office suite, Workbenches, Automations, Chat turns, Bookmarks, Profile, Plugins) and perceives external local files (`.pptx`, `.docx`, `.xlsx`, `.pdf`, code & Markdown across Desktop, Documents, OS Recent `.lnk` shortcuts and bound workspaces — even without Feishu connected), producing **`git diff`-style structural change summaries** (slide count/title deltas, sheet/formula changes, `+N / -M` line stats and Git commit rollups) coalesced over 30-minute rolling sessions.
- **Editable profile & resume**: `memory/USER.md` and `memory/RESUME.md` live locally — inspect, edit or roll back at any time.
- **Daily / weekly briefings** summarise monitor output, full-system footprints with diff badges and spend with category filters, one-click in-app deep links and Markdown export.

### Desktop pet

- **50 animated scenes**: 50 transparent Seedance video scenes (24fps, including 10 upgraded from the first frame-by-frame set), covering agent states, mouse interactions, idle life, holidays and weather.
- Driven by real state (thinking / replying / working / booking / night watch) and by hover, click, drag, double-click, right-click, praise and scolding; supports custom avatar upload with one-click video-model animation generation.
- Generated assets are large and not checked in; regenerate them locally per [pet animations](docs/pet-animations.md). Without them the pet falls back to static art.

### Desktop app

- Electron app with tray, launch at login, native menus, frameless title bar and crash recovery.
- **Auto-update** checks GitHub Releases at startup and daily, verifies SHA-256, and keeps `workspace` data across upgrades.

## Quick start

### Requirements

- **Node.js ≥ 24** (`node:sqlite` is built in)
- npm (ships with Node)
- Windows / macOS / Linux

### Run from source

```bash
git clone https://github.com/lianzheng95/heron-agent.git
cd heron-agent
npm install
npm run desktop        # build and launch the desktop app
```

> Behind slow networks, set `ELECTRON_MIRROR` and `ELECTRON_BUILDER_BINARIES_MIRROR` before installing — see [docs/desktop.md](docs/desktop.md).

### Package the desktop app

| Command | Output | Notes |
|---|---|---|
| `npm run desktop:pack` | `release/win-unpacked/Heron.exe` | Portable directory, about a minute |
| `npm run desktop:dist` | `release/Heron-<version>-Setup.exe` | Installer (Windows NSIS) |

On macOS and Linux, build on the matching OS to produce `.dmg` / `.zip` / `.AppImage` / `.tar.gz`.

Installers are published on [GitHub Releases](https://github.com/lianzheng95/heron-agent/releases). Local builds are unsigned; on Windows choose “More info → Run anyway” if SmartScreen appears.

## Configuration

Copy `.env.example` to `.env` and fill in what you need; most settings can also be changed in the app.

| Variable | Purpose |
|---|---|
| `PI_PROVIDER` / `PI_MODEL` | Default model provider and model |
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` | Provider API keys (can also be entered in the app) |
| `PORT` | Local port, default `8787` |
| `DATA_DIR` | Data directory, default `./workspace` |
| `DEMO_MODE` | Set to `1` for a zero-cost offline demo |
| `GITHUB_TOKEN` | Optional: GitHub rate limits and update checks |

Model keys saved in Settings live in `workspace/<user>/.heron/config.json`. Protect any local `.env` files used for model credentials as well.

### First launch

1. Create a local user name; Heron creates `workspace/<user>/`.
2. Pick a provider and paste a key, or enable demo mode.
3. Closing the window keeps Heron in the tray; quit from the tray menu.

## Layout

```text
server/            resident service: scheduler, workers, plugins, memory, office suite (TS)
web/               React UI and the three office apps
desktop/           Electron main process, preload and tray
assets/            brand and pet art
scripts/           build, packaging and pet-animation pipelines
docs/              architecture, plugins, office suite, pet, changelog
workspace/<user>/  local user data (gitignored)
```

## Commands

```bash
npm run desktop         # build and launch the desktop app
npm run build           # build server + web into dist/
npm run desktop:pack    # portable directory
npm run desktop:dist    # installer
npm run desktop:dist -- --review  # isolated local review build with publishing disabled
npm run typecheck       # TypeScript checks
npm run check:secrets   # scan git-tracked files for secrets
```

## Privacy and security

- **Local access.** The server defaults to `127.0.0.1:8787` and checks browser origins, including ports. Local profiles have no password. Other programs with access to this service may access your data. Use separate operating system accounts on shared computers.
- **Credentials.** The config contains plaintext credentials. Restrict access to the workspace and backups. Newly written config and account files use owner-only permissions on POSIX systems and inherit directory permissions on Windows.
- **Logs and caches.** Access logs use route templates. The desktop app filters raw server output. Chat, event streams and document attachments use `no-store`. Upgrading leaves existing logs, browser caches, conversations and backups in place.
- **Desktop permissions.** Exports, updates and observation require the main window’s top-level page. Clipboard reads also require focus. Cloud observation is off by default and requires confirmation of scope and estimated costs.
- **External services.** Models, plugins and update checks can contact external services. Review your provider and permissions before sharing data. [Report a security issue](.github/SECURITY.md)

## Documentation

| Document | Contents |
|---|---|
| [v1.0.8 release notes](docs/releases/v1.0.8.md) | Shopping & flash-sale reliability overhaul: native browser Client Hints & rate-limit backoff, Taobao+Tmall session-cookie vault & anti-flash-close QR login, official flagship alias & multi-row SKU precision cart add, source isolation self-healing & cross-task switching confirmation guardrail |
| [v1.0.7 release notes](docs/releases/v1.0.7.md) | Flash-sale restock watch overhaul: 1-click local browser QR login, keyless flagship search & URL auto-binding, 30s out-of-stock watch & instant safe auto-add-to-cart |
| [v1.0.6 release notes](docs/releases/v1.0.6.md) | 4 flagship always-on capabilities (A-share quant watch, flash-sale safe auto-cart, resume-first BOSS/Maimai matching, zero-Feishu local PPT/file diff perception) & default tips |
| [v1.0.5 release notes](docs/releases/v1.0.5.md) | Full Feishu-parity Office Suite upgrade & internal app activity perception for briefings |
| [v1.0.4 release notes](docs/releases/v1.0.4.md) | 48px title bar & shell rework, onboarding, task/chat UX, single-column settings & dual model routing |
| [v1.0.3 release notes](docs/releases/v1.0.3.md) | Transparent colour icon, workspace picker rework |
| [v1.0.2 release notes](docs/releases/v1.0.2.md) | Icon, faster updates, shell/visual polish, model fix |
| [v1.0.1 release notes](docs/releases/v1.0.1.md) | UX fixes, briefing rebuild and pet animations 50/50 |
| [v1.0.0 release notes](docs/releases/v1.0.0.md) | First stable release, installer and checksum |
| [Changelog](docs/CHANGELOG.md) | v1.2.1 development progress, v1.0.8 and earlier releases |
| [Architecture](docs/architecture.md) | Control plane / task plane and data flow |
| [Sources](docs/sources.md) | 45 plugins and 193 tools |
| [Plugin SDK](docs/plugins.md) | Writing your own plugin |
| [Workbenches](docs/workbench.md) | 36 scenarios, skills and artifacts |
| [Office suite](docs/office-suite/ARCHITECTURE.md) | Docs / sheets / slides architecture and API |
| [Memory RSI](docs/memory-rsi.md) | Four-layer memory design |
| [Desktop](docs/desktop.md) | Tray, autostart, packaging, upgrades |
| [Pet animations](docs/pet-animations.md) | 50 scenes and the generation pipeline |
| [Multiple APIs & forks](docs/multi-api-and-fork.md) | Connection registry and conversation forks |

## License

[MIT License](LICENSE) © 2026 Heron contributors
