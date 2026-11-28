# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [semantic versioning](https://semver.org/). While the major version is
0, minor versions may include breaking changes; they are called out explicitly.

This file is the single authoritative release list.

## Unreleased

### Fixed

- **Platform webhook sources were invisible in the UI.** Creating a Feishu / Slack / Email / WeCom / DingTalk / Ruliu source returned a callback endpoint, but the webhook list only rendered `type === "webhook"`, so the URL and token could not be copied and the channel could not be connected. The list now covers every user-configurable push source, shows the platform label and (for platform sources) a hint about `PUBLIC_BASE_URL`/tunnels. `scripts/ui-smoke.mjs` now creates a Feishu source and fails if its callback URL is not visible.
- **Source polling bypassed the SSRF guard.** RSS / ICS / arXiv polling used a bare `fetch`, so a source URL could read loopback, LAN or cloud-metadata endpoints even though the docs promised the same guard as webhook delivery. Polling now goes through `safeFetchText()` (protocol, literal host, resolved address and every redirect hop are checked) and a regression test covers loopback/private/metadata/non-HTTP targets.

## 0.6.1 — 2026-11-29

### Changed

- **Full tool permissions by default.** A task created without an explicit tool list (every new Monitor, every one-off task, every scheduled task) now receives the whole gateway tool set instead of the three read-only network tools. The old default made half the product look broken: a Monitor could not read local files, search arXiv, remember something or notify the user unless the tools were hand-picked. Narrowing the bundle per Monitor still works and is still enforced (out-of-bundle calls are refused and audited).
- The Monitor editor starts with every tool checked, so what the UI shows is what the worker gets.

### Fixed

- **Source polling goes through the SSRF guard.** RSS and ICS sources used a bare `fetch`, so a source URL could read loopback, LAN or cloud-metadata endpoints and feed the response into the inbox and the model context. Polling now uses the same guarded fetch as `web_fetch` and webhook delivery (protocol allowlist, resolved-IP checks, per-hop redirect validation).
- **Platform webhook sources show their callback URL.** The source list filtered on `type === "webhook"`, so Feishu / Slack / WeCom / DingTalk / Ruliu / Email sources were created but their endpoint was never displayed. The smoke run now asserts a Feishu endpoint is visible after creation.

### Verified

261 tests, typecheck, build and the UI smoke run are green.

## 0.6.0 — 2026-11-28

The release where Heron can be told *when* to work, not only *what* to watch.

### Added

- **One-off tasks.** `POST /api/tasks` and the chat tool `create_task` queue a job with the user's own instruction — no Monitor, no source. The worker receives the instruction as the authoritative request (not as scraped content), can use the same tools, and the result lands in the results list.
- **Schedules.** `POST /api/schedules` and `schedule_task` run an instruction at a local `HH:MM` on `once` / `daily` / `weekdays` / `weekly`; a fired schedule becomes an ordinary manual task, so it inherits the worker budget and audit trail. `list_schedules`, `cancel_schedule`, and `GET/PATCH/DELETE /api/schedules` manage them.
- **Automation controls.** Global pause (`paused`), quiet hours (`quietStart`/`quietEnd`, wrapping midnight) and a daily cost ceiling (`dailyCostCapUsd`) with a one-time warning per day. Pause stops dispatch without deleting work; quiet hours hold delivery, not work.
- **Ops panel**: pause toggle, quiet-hours window, daily ceiling, and a schedule list with add / pause / delete.
- `schedules` now appear in `/api/bootstrap` state; the schema moves to version 11 (`tasks.instruction`, `schedules` table).

### Changed

- `Task` can carry its own `instruction`; the worker prompt distinguishes "filter this item against a Monitor" from "do what the user asked".
- The manual source type is push-only, so it never schedules polls.

### Verified

258 tests (new: scheduling maths, schedule → task → demo worker, pause, cost ceiling, manual-task prompt framing), typecheck, build, and the UI smoke run on both an empty and a populated instance.

## 0.5.0 — 2026-11-28

The release that makes the project publishable.

### Added

- **Product name: Heron.** The UI, prompts, package name and documentation now use it. Internal identifiers (`alwayson.db`, the `alwayson_*` metrics prefix, the `alwayson:` localStorage key) keep the working name so existing data does not need a migration; that cleanup is tracked for 1.0.
- **Bilingual documentation.** `README.md` (English) and `README.zh.md` (Chinese) with identical structure: introduction, quick start, architecture (control plane / task plane / five primitives / domain model / tools), security model, configuration, data layout, testing, status and roadmap.
- **`CHANGELOG.md`** with per-release entries, and updated Chinese release notes.
- **CI** (`.github/workflows/ci.yml`): install, typecheck, test and build on Ubuntu and Windows.
- **Community files**: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, issue and pull-request templates.
- `.nvmrc`, `.editorconfig`.

### Changed

- Pi dependencies are pinned to exact versions (`1.6.0`) instead of `^1.6.0`. As an application, reproducibility beats automatic minor upgrades; upgrade deliberately and let the faux-provider tests validate the contract.
- `package.json`: real description, `license`, `keywords`.
- `ui-smoke` resolves Chrome/Edge via `CHROME_PATH` and platform default paths instead of Windows-only hardcoding.

### Removed

- The 610 MB `vendor/pi` reference checkout is no longer tracked (4,765 of 4,978 files). It was never referenced by the build; the dependency is the npm package. The directory stays on disk, ignored.
- 58 unreferenced screenshots, the generated `docs/autotest-report.md` and a DSH-specific helper script (`scripts/audit/asar.mjs`) were deleted before the first public archive. The screenshots still referenced by the release notes are kept.

## 0.4.0 — 2026-11-28

### Added

- **New home screen**: centered composer, workspace/model/running-state chips, starter prompts and the three most recent results, so opening the app answers "what happened while I was away". Falls back to the familiar bottom composer once a conversation has content.
- **Tool surface**: `arxiv_search`, `web_search` (Tavily or Brave, with automatic provider fallback), `read_file`, `list_files`, `remember`, `notify_user` — all behind the tool gateway, so they inherit the capability bundle, audit row and budget guard. Chat gained `read_file`, `list_files`, `arxiv_search`, `web_search` and shares the gateway for page fetches.
- **Chat memory**: the system prompt now carries the rendered profile, the last 12 turns, the local time and an explicit precedence rule (boundaries > output preferences > monitor intent). The chat agent is rebuilt each turn, so a restart no longer erases context.
- **Profile revisions**: every profile write keeps a timestamped snapshot (last 20 kept) and can be restored.
- **Resilience tests**: lease ownership, queue starvation, outbox crash-mid-send, concurrent drains, SSRF, file sandbox.

### Changed

- Corrections supersede the fact they negate ("不要每周五发日报" now replaces "每周五发日报" instead of being dropped as a duplicate).
- Profile prompt rendering is per-dimension with newest-first eviction, so boundaries survive a long interests list.
- `reconcileTasks` renews the lease of a task this process still owns instead of requeueing it; the dispatch slot can no longer leak on a database error.
- Cancelling a task kills its worker.
- Outbox claims rows atomically and reclaims interrupted sends; delivered messages can no longer be lost in `sending`.
- Queue eligibility is filtered in SQL, so one monitor's backlog cannot starve another.
- Webhook delivery and source polling are SSRF-guarded; numeric query parameters can no longer produce 500s; export and config downloads authenticate properly.
- Design tokens: `--radius` defined, global `:focus-visible`, AA contrast for tertiary text and primary buttons, responsive header fixes.

### Fixed

- 全部结果 / 收件箱 / 今日摘要 were unreachable from the UI despite existing as views.
- "New chat" created an empty session on every click; empty sessions no longer appear.

## 0.3.0 — 2026-11-28

### Added

- **Local multi-user**: login is registration. A username becomes the data directory (`data/users/<name>/`) with its own database, memory, traces and backups; users are isolated and rehydrated on restart.
- Per-user API identity via `x-user`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`.
- Structured logs, request ids, `/api/metrics`, `/api/ready`, graceful SIGINT/SIGTERM.

## 0.2.0 — 2026-11-28

### Added

- Continuous analysis: analyze whenever something new arrives, at most `topK` per batch, with a daily cap.
- Results grouped by batch into sessions.
- Five-dimension profile (`PROFILE.md`) injected into every run.
- Per-run traces (`data/traces/<runId>.json`) and per-turn usage/cost in chat.
- Tool gateway in the control plane: workers request tools over IPC, credentials stay in the parent.

## 0.1.0 — 2026-11-25

### Added

- First runnable prototype: a web UI over a JSON state file, driven by in-process `setInterval`.

### Known limitations

- State lived in one JSON file, timers were not durable, a crash left `running` tasks stuck, there was no memory layer and no budget.

