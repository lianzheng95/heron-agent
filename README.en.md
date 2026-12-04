<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="96" height="96" />

<h1>Heron</h1>

<p><strong>Always on, only about you — a local-first, always-on personal AI agent.</strong></p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-0f766e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-0d9488?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  <a href="docs/sources.md"><img src="https://img.shields.io/badge/Plugins-46%20Built--in%20%C2%B7%2095%20Tools-14b8a6?style=flat-square" alt="46 Plugins 95 Tools" /></a>
  <a href="docs/memory-rsi.md"><img src="https://img.shields.io/badge/Memory%20RSI-4--Layer%20Hybrid-0369a1?style=flat-square" alt="Memory RSI" /></a>
  <a href="https://github.com/lianzheng95/heron-agent/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lianzheng95/heron-agent/ci.yml?branch=main&amp;style=flat-square" alt="CI" /></a>
  <a href="docs/CHANGELOG.md"><img src="https://img.shields.io/badge/version-0.9.0-0f766e?style=flat-square" alt="v0.9.0" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="README.md">简体中文</a> · <strong>English</strong>
  &nbsp;|&nbsp;
  <a href="#overview">Overview</a> ·
  <a href="#heron-agent-design">Architecture</a> ·
  <a href="#installation--quick-start">Quick Start</a> ·
  <a href="#usage-examples">Examples</a> ·
  <a href="#license">License</a>
</p>

</div>

---

## Overview

**Heron** is an open-source, **local-first, always-on personal AI agent** that runs directly on your machine.

Instead of a stateless chat window or brittle cron scripts, Heron pairs a resident conversational orchestrator with isolated background workers that watch your sources 24/7, distill what actually matters into **daily & weekly briefings**, and improve over time with a 4-layer memory engine.

- **Resident Orchestrator + Isolated Workers**: Chat in real time while standing monitors, scheduled jobs, and one-off tasks run in short-lived isolated worker processes — even after you close the browser tab.
- **46 Hot-Pluggable Plugins (95 Tools)**: Mail (IMAP), Feishu, DingTalk, WeCom, Telegram, Slack, GitHub, Obsidian, Notion, Yuque, Todoist, TickTick, CalDAV, arXiv, Amap, finance, weather, and health — official APIs, open protocols, and offline archives only (zero brittle scrapers).
- **34 Professional Workbenches, each with its own conversation**: Finance, consulting, marketing, design, education, healthcare, legal, product, engineering, data, writing, media and life services. A **Workbench** button sits next to **Plugins** under Agent capabilities; pick a scenario, configure it, then click **Start conversation** — the chat is merged into the left conversation list with a scenario icon and a small “Workbench · scenario” hint, while messages and artifacts stay isolated and can be saved as Markdown, Word, Excel, PowerPoint or web pages.
- **4-Layer Memory RSI**: Combines deterministic exact matching (boundaries, entity keys, tags) with bilingual BM25 + semantic retrieval, automatic merge/superseding, Ebbinghaus decay, and online weight adaptation.
- **End-to-End Provenance & Briefings**: Clean `Chat → Task (Inbox / Results) → Briefing (Daily / Weekly) → Saved` workflow with persisted provenance tags across SQLite, Memory RSI, and daily on-disk journals (`memory/journal/YYYY-MM-DD.md`).
- **Local-First & Private**: Single-machine SQLite (WAL), strictly bound to `127.0.0.1`, secrets stored only in local `data/users/<name>/config.json`, with daily spend caps, quiet hours, and optional human approval before outbound delivery.

---

## Heron Agent Design

```mermaid
flowchart LR
  subgraph Sources["46 Hot-Pluggable Plugins (Poll & Push)"]
    S1["Mail & IM<br/>IMAP · Feishu · DingTalk · WeCom · Telegram · Slack"]
    S2["Knowledge & Tasks<br/>Obsidian · Notion · Yuque · Todoist · TickTick · CalDAV"]
    S3["Dev / Ops / Life<br/>GitHub · GitLab · Sentry · arXiv · Amap · FX · Weather"]
  end

  subgraph CP["Resident Control Plane (127.0.0.1 · SQLite WAL)"]
    CHAT["Chat Orchestrator<br/>Real-Time Q&A · Task Dispatch"]
    INBOX["Unified Inbox<br/>Dedupe Events · Route"]
    QUEUE["Durable Queue<br/>Leases · Pacing · Budget Guard"]
    MEM["4-Layer Memory RSI & Journal<br/>USER.md · Episodic/Semantic · Provenance"]
    GW["Tool Gateway<br/>SSRF Guard · Path Containment · Audit"]
    OUT["Briefings & Outbox<br/>Daily/Weekly · Bookmarks · Approval"]
  end

  subgraph TP["Ephemeral Task Plane"]
    W["Isolated Worker Process<br/>Scoped Plugin Tools + Step/Cost/Time Caps"]
  end

  Sources --> INBOX --> QUEUE --> W
  CHAT --> QUEUE
  MEM <--> CHAT
  MEM <--> W
  W <--> GW
  CHAT <--> GW
  W --> OUT
```

### Key Architectural Guarantees
1. **Scoped Plugin Isolation**: Each plugin defines its own masked config fields, source adapter, tools, and prompt fragment. Workers only receive capabilities belonging to their task's plugins.
2. **Crash-Safe Always-On Execution**: Unified inbox deduplication, jittered durable timers with exponential backoff, lease recovery after OS sleep/restarts, daily spend ceilings, and quiet hours.
3. **Full Provenance Ledger**: Every monitor, schedule, inbox event, task result, bookmark, and Memory RSI item records its upstream lineage (`originChatSessionId`, `monitorId`, `scheduleId`, `eventId`, `provenanceTags`) both in SQLite and on disk.

See [`docs/architecture.md`](docs/architecture.md), [`docs/sources.md`](docs/sources.md), [`docs/plugins.md`](docs/plugins.md), and [`docs/memory-rsi.md`](docs/memory-rsi.md) for deep dives.

---

## Installation & Quick Start

### Prerequisite
- **Node.js ≥ 24** (uses built-in `node:sqlite`, no external database required)

### Install & Run

```bash
git clone <repository-url>
cd heron-agent
npm install

# Development (hot reload)
npm run dev

# Or production build & start
npm run build
npm start
```

Open **http://127.0.0.1:8787** in your browser:
1. Choose any local username (isolated per-user local directory).
2. Add your model API key in **Settings** (DeepSeek or Anthropic, or try Demo Mode first).
3. Enable & test any connector live on the **Plugins** page — no restart required.

### Optional 24/7 Background Daemon

```bash
npm run daemon       # Start supervised background daemon
npm run daemon:stop  # Stop daemon

# Optional Windows autostart / tray
npm run autostart:install
npm run tray
```

### 4. Desktop App

The desktop build shares the same server and React bundle as the web mode; Electron only adds the window, tray and local-service lifecycle:

```bash
npm run desktop        # build and open the desktop app
npm run desktop:pack   # unpacked app in release/win-unpacked/
npm run desktop:dist   # Windows installer + portable build in release/
```

- Packaged data lives in `%APPDATA%\Heron\data`; development uses the repo `data/`.
- Closing the window hides it to the tray and keeps the service running; the tray can open data/log folders, toggle autostart, or quit.
- Markdown/JSON exports are saved to the OS downloads folder with a notification; chat, monitors, briefings, plugins, self-evolution, settings and the workbench are all shared with the web mode.
- Builds are unsigned, so SmartScreen may warn; use `ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` behind slow networks.
- See [`docs/desktop.md`](docs/desktop.md).

### 5. Workbench

A **Workbench** button now sits next to **Plugins** and **Self-evolution** under Agent capabilities. Click it to open the workbench catalog: choose a scenario, configure its name, instructions and skills, then click **Start conversation**. The chat is merged into the left conversation list with a scenario icon and a small “Workbench · scenario” hint under the title; the artifact canvas sits beside it.

- 34 scenarios: investment research, consulting, FP&A, accounting, marketing, creative design, e-commerce, teaching, healthcare, academic research, legal, HR, admin, product, engineering, coding, project management, data analysis, growth, long-form writing, media, translation, sales, formal documents, customer support, careers, personal assistant, university student, new-media creation, story writing, video assembly, game production, travel planning and home renovation.
- Selecting a scenario opens a configuration dialog first; existing workbenches can be reconfigured via **Configure / Continue** without losing their conversation or artifacts.
- 18 composable skills: deep research, data analysis, spreadsheets, long documents, slides, web pages, summaries, translation, review, meeting notes, planning, creative briefs, business writing, technical design, fact-checking, interviews, role-play and more.
- **22/22 Doubao Work coverage**: formal documents, coding and accounting are the three standalone workbenches identified from the official 22-workbench screenshot; the remaining directions are covered by the same or more granular Heron scenarios. See [`docs/doubao-workbench-coverage.md`](docs/doubao-workbench-coverage.md).
- The university-student, new-media, story, video, game, travel and home-renovation scenarios follow the first batch of Doubao Work workbenches; Heron keeps finer splits for finance/admin and product/project where useful.
- Six deliverable formats beside the conversation: Markdown, HTML, CSV, Excel, Word and PowerPoint, with preview, download and delete; any reply can be saved as an artifact.
- Each workbench conversation is isolated from normal chat and from other workbenches; the fallback for ordinary chat never attaches to a workbench session.
- Every workbench can be renamed, re-scoped, pinned, duplicated, config-shared or deleted; deleting it also deletes its conversation and artifacts.
- See [`docs/workbench.md`](docs/workbench.md).

---

## Usage Examples

- **Research & Open-Source Radar**: *"Watch arXiv for new Agent & Memory papers and track releases on `owner/repo`. Keep only papers with open code or novel methods, summarized in under 200 words."*
- **Daily Morning Schedule**: *"Every morning at 08:30, check my commute route, unread IMAP emails, and due tasks, and compile a concise morning briefing."*
- **One-Off Background Task**: *"Read `https://example.com/post` and extract 3 concrete architecture takeaways."*
- **Daily & Weekly Review**: Open **Briefings → Daily / Weekly** in the left rail (or ask *"Give me this week's report"* in chat) to review Mon–Sun output trends, source splits, bookmarked highlights, and clickable provenance links back to the originating task or conversation.

---

## Privacy & Security

- **Local-only listener**: bound to `127.0.0.1:8787`, no telemetry, no third-party cloud hosting.
- **Credential isolation**: API keys and plugin credentials live only in `data/users/<name>/config.json` (gitignored), never in SQLite, and are never forwarded to isolated worker processes.
- **Layered guards**: public-URL SSRF protection (`server/net.ts`), `realpath`-based path containment, per-run step/cost/time budgets, and optional human approval before outbound delivery.

---

## Documentation

| Doc | What it covers |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | Control plane / task plane design |
| [`docs/sources.md`](docs/sources.md) | 46 built-in plugins and 95 tools |
| [`docs/plugins.md`](docs/plugins.md) | Plugin SDK and custom plugin guide |
| [`docs/desktop.md`](docs/desktop.md) | Desktop architecture, tray/autostart, packaging and tests |
| [`docs/workbench.md`](docs/workbench.md) | 34 professional workbenches, skills, artifact formats and API |
| [`docs/doubao-workbench-coverage.md`](docs/doubao-workbench-coverage.md) | Doubao Work's 22 workbenches mapped to Heron |
| [`docs/memory-rsi.md`](docs/memory-rsi.md) | 4-layer Memory RSI engine |
| [`.github/SECURITY.md`](.github/SECURITY.md) | Security model and vulnerability reporting |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | Release history |

---

## License

Released under the **[MIT License](LICENSE)**.
