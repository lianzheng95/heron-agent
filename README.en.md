<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="96" height="96" />

<h1>Heron</h1>

<p><strong>Always on. Only about you. A local-first, always-on personal AI agent.</strong></p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-0f766e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/releases"><img src="https://img.shields.io/badge/version-1.0.8-0f766e?style=flat-square" alt="v1.0.8" /></a>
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

**Current version v1.0.8** (v1.0.0 was the first stable release).

Heron is an always-on personal AI agent that runs on your own computer. It watches your sources, runs tasks in the background, writes daily and weekly briefings, and remembers you over time.

- **Local-first**: data, keys and memory stay in `workspace/<user>/`; the server listens on `127.0.0.1` only; no telemetry.
- **Always on**: lives in the system tray, keeps working when the window is closed, and resumes tasks after restart, sleep or network loss.
- **More than chat**: conversation → task → inbox → briefing → favourites form one traceable loop.

## Capabilities

### Agent runtime

- **Chat orchestrator + isolated workers**: chats answer in real time; monitors, schedules and one-off tasks run in short-lived worker processes with step / cost / time budgets.
- **Reliable scheduling**: deduplicated inbox, persistent timers with jitter and backoff, lease recovery, daily cost caps and quiet hours.
- **Multi-model routing, per-node binding & forks**: configure one API key per provider to unlock all of its models; configure distinct **default orchestrator** and **default worker** models, switch models per session or message node, and fork any conversation from any message.
- **Provenance**: every task, result, briefing and memory carries source tags and can be traced back in the UI.

### Sources and tools (60 plugins · 230 tools)

| Category | Coverage |
|---|---|
| Messaging & mail | IMAP mailboxes (163/QQ/Gmail/Outlook…), Feishu, DingTalk, WeCom, Telegram, Slack, webhooks |
| Knowledge & productivity | Obsidian, Notion, Yuque, Todoist, TickTick, Linear, Readwise, Raindrop, CalDAV |
| Engineering & ops | GitHub, GitLab, npm/PyPI advisories, uptime & TLS checks, Sentry, Jira, Hacker News, V2EX |
| Finance, research & life | **A-share real-time market stream & multi-factor quant watch** (keyless dual-provider quotes/K-lines, buy/sell/position-sizing signal alerts, strictly read-only — never executes trades), FX & crypto, arXiv, Hugging Face, PubMed, YouTube, Reddit, podcasts, RSS, Amap, weather, bills, health |
| Flash-sale & recruiting | **Taobao / JD flagship flash-sale restock watch & safe auto-add-to-cart alerts** (1-click local browser QR login, keyless product search, 30s out-of-stock restock polling, never submits orders or pays), **BOSS Zhipin / Maimai resume-prerequisite 5-D job matching** (PDF/Word/Markdown resume upload), 12306, flights/hotels, Meituan, Dianping |

Plugins can be enabled, disabled and connection-tested in the app, or written by yourself — see [plugins](docs/plugins.md).

### Workbenches (34 scenarios)

Finance, consulting, accounting, marketing, design, e-commerce, teaching, healthcare, research, legal, HR, product, engineering, project management, data, writing, media, translation, sales, recruiting, personal assistant and more.

- Every workbench is an **independent conversation** with its own brief, skills and artifact canvas.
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
| `TAVILY_API_KEY` / `BRAVE_API_KEY` | Optional web search |
| `GITHUB_TOKEN` | Optional: GitHub rate limits and update checks |

Keys live only in `workspace/<user>/.heron/config.json`; they are never written to SQLite or passed to workers.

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
npm run typecheck       # TypeScript checks
npm run check:secrets   # scan git-tracked files for secrets
```

## Privacy and security

- **Local only**: binds `127.0.0.1:8787`; no telemetry, no cloud hosting.
- **Key isolation**: API keys and plugin credentials stay local, out of SQLite and out of workers.
- **Boundaries**: SSRF protection, workspace path confinement, tool allow-lists and approval before outbound actions.
- **Reporting**: see [.github/SECURITY.md](.github/SECURITY.md).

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
| [Changelog](docs/CHANGELOG.md) | 1.0.8 – 1.0.0 and historical changes |
| [Architecture](docs/architecture.md) | Control plane / task plane and data flow |
| [Sources](docs/sources.md) | 60 plugins and 230 tools |
| [Plugin SDK](docs/plugins.md) | Writing your own plugin |
| [Workbenches](docs/workbench.md) | 34 scenarios, skills and artifacts |
| [Office suite](docs/office-suite/ARCHITECTURE.md) | Docs / sheets / slides architecture and API |
| [Memory RSI](docs/memory-rsi.md) | Four-layer memory design |
| [Desktop](docs/desktop.md) | Tray, autostart, packaging, upgrades |
| [Pet animations](docs/pet-animations.md) | 50 scenes and the generation pipeline |
| [Multiple APIs & forks](docs/multi-api-and-fork.md) | Connection registry and conversation forks |

## License

[MIT License](LICENSE) © 2026 Heron contributors
