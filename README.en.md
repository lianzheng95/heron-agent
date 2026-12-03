<div align="center">

<img src="assets/brand/heron-logo.svg" alt="Heron" width="96" height="96" />

<h1>Heron</h1>

<p><strong>Always on, only about you — a local-first, always-on personal AI agent.</strong></p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-0f766e?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.9-0d9488?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
  <a href="docs/sources.md"><img src="https://img.shields.io/badge/Plugins-46%20Built--in%20%C2%B7%2095%20Tools-14b8a6?style=flat-square" alt="46 Plugins 95 Tools" /></a>
  <a href="docs/memory-rsi.md"><img src="https://img.shields.io/badge/Memory%20RSI-4--Layer%20Hybrid-0369a1?style=flat-square" alt="Memory RSI" /></a>
  <a href="docs/CHANGELOG.md"><img src="https://img.shields.io/badge/Tests-808%20Passing-15803d?style=flat-square" alt="808 Tests Passing" /></a>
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
| [`docs/memory-rsi.md`](docs/memory-rsi.md) | 4-layer Memory RSI engine |
| [`.github/SECURITY.md`](.github/SECURITY.md) | Security model and vulnerability reporting |
| [`docs/CHANGELOG.md`](docs/CHANGELOG.md) | Release history |

---

## Testing & CI

- **808 tests**: `npm test` runs the full `node:test` suite (server, 46 plugins, security boundaries, memory engine and scheduling).
- **Full typecheck**: `npm run typecheck` covers the web, server and test tsconfigs.
- **Secret scan**: `npm run check:secrets` checks every tracked file for key-shaped strings.
- **CI**: Ubuntu and Windows run the gate above, the production build, and a real `/api/health` smoke (asserting `degraded === false`).

---

## License

Released under the **[MIT License](LICENSE)**.
