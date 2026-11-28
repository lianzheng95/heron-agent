# Heron

> A local-first, always-on personal agent that lives on your machine.
> It keeps watch over the sources you care about, picks the few things worth reading,
> and remembers one person over months.

Heron is not a chat window with a cron job attached. It is a **resident control plane** (it never sleeps while the app runs) plus a **task plane of short-lived workers** (one process per item, which exits when it is done). The control plane watches sources, turns events into queued work, enforces budgets and permissions, and delivers results. Workers do one piece of thinking at a time and cannot outlive their budget.

- **Always-on half** — durable inbox, timers, leases, crash recovery, outbound delivery with retries. Close the window and it keeps working; restart the process and unfinished work resumes exactly once.
- **Personal half** — a five-dimension profile, per-monitor progress notes, and a chat prompt that always carries both. It knows your goals, your preferences and your red lines, and it learns from corrections instead of repeating itself.

Everything is local: SQLite (WAL) as the single source of truth, the server bound to `127.0.0.1`, no telemetry.

![Heron home screen](screenshots/heron-home.png)

---

## What it does

| | |
|---|---|
| **Watch** | arXiv, RSS/Atom, ICS calendars, and push webhooks (generic, Feishu, Slack, email inbound, WeCom, DingTalk, Ruliu). Every item lands in one inbox before anything is routed. |
| **Judge** | A Monitor is a standing instruction in your own words (`intent`) over one or more sources. No product-wide length, tone or structure rules — the intent is the specification. |
| **Work** | Each item becomes one task and one worker process with a capability bundle, a step budget, a cost budget and a wall-clock limit. |
| **Remember** | `PROFILE.md` (identity, goals, interests, output preferences, boundaries) is injected into every run; per-monitor `PROGRESS.md` carries continuity between items. Writes are versioned and reversible. |
| **Deliver** | Results grouped by batch in the app, an outbox with aggregation, approval and retry, a daily digest, a weekly report, markdown/JSON export, and desktop notifications. |
| **Do it now / on a clock** | Ask for a single job with `create_task` (no Monitor, no source), or say "every morning at 9" and a schedule fires the same instruction as an ordinary task. |
| **Stay in bounds** | Global pause, quiet hours that hold delivery instead of work, and a daily spend ceiling that warns once and then stops dispatch. |
| **Operate** | Ops console: queue, leases, timers, inbox, outbox, approvals, memory, run traces, tool-call audit, Prometheus metrics, `/api/ready`, backups and retention. |

## Quick start

Requirements: **Node.js ≥ 24** (uses the built-in `node:sqlite`) on Windows, macOS or Linux. The desktop extras (tray, autostart, Windows service) are Windows-first.

```bash
git clone https://github.com/lianzheng95/heron-agent.git heron && cd heron
npm install
cp .env.example .env        # add DEEPSEEK_API_KEY or ANTHROPIC_API_KEY
npm run dev                 # API on :8787, UI on :5173
```

Open <http://127.0.0.1:5173>. The first screen asks for a local username; typing a new one creates that user's data directory. No password — this is a single-machine, single-owner app (see [Security](#security-model)).

Production build:

```bash
npm run build
npm start                   # http://127.0.0.1:8787
```

Ask it for something:

> Watch arXiv cs.CL for agent papers that ship code. Skip anything without an experiment section; give me motivation, method and result in under 400 characters.

The chat turns that into a Monitor, picks sensible defaults (5 items per batch, 50 per day, ~$0.003 per item) and tells you what it will cost. Adjust anything in the Monitor editor.

## Architecture

```
┌──────────────────────────── control plane (resident) ────────────────────────────┐
│ source watchers ──► inbox ──► monitor matcher ──► queue ──► dispatcher           │
│      ▲                                   │                     │               │
│   timers (poll / follow-up)              │                     ▼               │
│                                   sessions & batches    worker: one per task   │
│ memory (profile + progress) ◄────────────┘                     │               │
│ outbox (aggregate · approve · retry) ◄── results ◄─────────────┘               │
│ tool gateway (SSRF guard · capability bundle · audit) ◄── IPC ──┘               │
└─────────────────────────────────────────────────────────────────────────────────┘
```

**Control plane** — the only process that touches the database and credentials. It owns the scheduler, the queue, leases, the outbox, memory files and the tool gateway. It never holds a model session open between runs.

**Task plane** — a supervisor forks a worker per task item. The worker receives its task, source, monitor intent, memory pack and a capability list; it returns one finished piece of text (or a cancellation with a reason) and exits. If it hangs, the parent kills it at the wall-clock limit; if the machine sleeps, the lease is renewed or the task is requeued exactly once.

**Five primitives** (the same set Anthropic describes in [Building always-on agents](https://claude.com/resources/articles/building-always-on-agents)):

| Primitive | Implementation |
|---|---|
| **Inbox** | `events` with `UNIQUE(source_id, dedupe_key)`; push and pull share one entry point; unrouted events stay visible |
| **Timers** | `timers` table, deterministic jitter, exponential backoff, missed periods counted and never replayed |
| **Memory** | `PROFILE.md` (five dimensions, per-dimension prompt quota, newest-first eviction, revision history) and `monitor/<id>/PROGRESS.md` |
| **Permissions** | per-monitor capability bundle; every tool call goes through the gateway and is audited; outbound messages can require approval |
| **Outbox** | aggregate window, atomic claim, stale-send recovery, retries with backoff, local/webhook channels |

### Domain model

`Source` (where it comes from + which tools it may use) → `Event` (one item in the inbox) → `Monitor` (your intent + sources + volume + tools + delivery) → `Task` (one item, one worker) → `Session` (a batch of tasks, shown as one report) → `Run` (provider, model, tokens, cost, trace). Chat is a separate stream of `ChatSession`/`ChatMessage` rows with tool traces and usage per turn.

### Tools

Workers and chat share one gateway, so they share the same guards and audit trail:

`web_fetch`, `citations_lookup`, `github_search_code`, `arxiv_search`, `web_search` (Tavily or Brave, with automatic provider fallback), `read_file`, `list_files` (sandboxed to `FILES_ROOT`), `remember` (durable profile write from an unattended run), `notify_user` (message the user before the task ends), plus `finish_task` inside the worker.

A Monitor's `tools` list is its capability bundle. Tools outside it are refused **and recorded** as `denied`. The default bundle is read-only and network-only: `web_fetch`, `citations_lookup`, `github_search_code`.

## Security model

Heron assumes **one trusted person on one trusted machine**. It is local software, not a multi-tenant service.

- The server listens on `127.0.0.1` only; write requests are checked against an origin allowlist.
- The local username selects a data directory. It is **not a password**: any local process that knows the name can read that user's data. Do not expose the port to a network.
- Model API keys live in `data/users/<name>/config.json` (gitignored), not in the database. OS keychain integration is not implemented yet.
- Outbound HTTP goes through one guard: protocol allowlist, literal and DNS-resolved private-range checks, manual redirect handling with every hop revalidated. This applies to `web_fetch`, `web_search`, webhook delivery and source polling.
- Local file access is confined to `FILES_ROOT` (default `<DATA_DIR>/files`) with `realpath` containment, traversal and symlink-escape refusal, a text-extension allowlist, a 256 KB cap and binary detection.
- Run traces store the exact prompt (including the profile) and model output in `data/users/<name>/traces/` for 30 days by default. That is deliberate debuggability — delete the directory if you do not want it.
- No telemetry is sent by Heron. Note that Pi (the agent loop dependency) adds an attribution header to model requests by default; set `identity: { attribution: null }` if you want requests to look neutral to the provider.

See [`SECURITY.md`](SECURITY.md) for the reporting process and the full threat model.

## Configuration

`.env` (see [`.env.example`](.env.example)):

| Variable | Purpose |
|---|---|
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` | Model provider key (or set it per user in Settings) |
| `PORT`, `DATA_DIR` | Server port and data root (default `./data`) |
| `POLL_INTERVAL_MS`, `WORKER_TICK_MS` | Scheduler cadence |
| `GITHUB_TOKEN` | Higher rate limit for `github_search_code` |
| `TAVILY_API_KEY` / `BRAVE_API_KEY` | Web search; without one, `web_search` says so instead of guessing |
| `FILES_ROOT` | The only directory the agent may read local files from |

Per-user settings (provider, model, keys) live in the app; the profile is a plain markdown file you can edit by hand.

## Data layout

```
data/users/<name>/
├─ alwayson.db              # SQLite (WAL): sources, monitors, events, tasks, runs, outbox, chat
├─ config.json              # provider / model / key (gitignored)
├─ memory/PROFILE.md        # long-term profile (five dimensions, hand-editable)
├─ memory/history/          # last 20 profile revisions (undo)
├─ memory/monitor/<id>/PROGRESS.md
├─ traces/<runId>.json      # full prompt/output/tool transcript per run
├─ backups/  exports/  outbox.log
```

> The database filename still uses the project's working name. Renaming it would force a data migration; it is tracked for the 1.0 cleanup.

## Testing

```bash
npm test            # 258 tests (node:test), compiled with tsc first
npm run typecheck   # web + server + tests
npm run build       # production build
npm run ui:smoke    # Playwright walk over every view; fails on console errors
```

The suite covers store and migrations, inbox routing and dedupe, timer semantics, lease expiry and crash recovery, budget and tool guards, gateway capability boundaries and SSRF, outbound approval and retry, profile correction and history, queue starvation, session grouping, local multi-user isolation, and end-to-end HTTP.

## Status and roadmap

`0.6.0` — usable daily for information work **and** for the two things a personal agent needs beyond watching: one-off jobs and a clock. Honest about what it is not:

- **Not yet packaged as a desktop app.** The "desktop" mode opens a browser app window; tray/autostart are Windows-only scripts. Electron packaging, sleep/wake handling and keychain integration are open work.
- **No page-change or folder watchers.** A source is a feed, a calendar or a webhook; "tell me when this page changes" still needs a feed.
- **No file writes, shell, email send or calendar writes.** Read-only tools only, by design, until an approval flow exists for side effects.
- **No PDF/Office parsing.** HTML pages and plain text only.
- **Semantic search is still `LIKE`.** Multi-word and near-miss queries underperform on Chinese.

The full, evidence-backed list lives in [`docs/audit/backlog.md`](docs/audit/backlog.md); what was already fixed is in [`docs/audit/rounds.md`](docs/audit/rounds.md).

## Contributing

Issues and pull requests are welcome — see [`CONTRIBUTING.md`](CONTRIBUTING.md). For anything security related, follow [`SECURITY.md`](SECURITY.md) instead of opening a public issue.

## Acknowledgements

- [Pi](https://github.com/earendil-works/pi) (`@earendil-works/pi-agent-core`, `pi-ai`, MIT) — the agent loop and model gateway.
- Anthropic's [Building effective agents for always-on use](https://claude.com/resources/articles/building-always-on-agents) — the five primitives this architecture is built around.

## Changelog

Per-release changes: [`CHANGELOG.md`](CHANGELOG.md) (authoritative) · detailed Chinese notes: [`docs/releases.zh.md`](docs/releases.zh.md).

## License

MIT — see [`LICENSE`](LICENSE).

中文说明：[`README.zh.md`](README.zh.md)
