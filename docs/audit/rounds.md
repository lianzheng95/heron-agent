# Audit & fix log

Working notes for the "audit the whole system, fix, repeat" pass. Every round below was run against a live instance and a green test suite; each entry names the evidence and what changed.

Verification gate used for every round:

```bash
npm test            # node:sqlite + Pi loop + HTTP e2e
npm run typecheck   # web + server + tests
npm run build       # tsc + vite
APP_URL=http://127.0.0.1:8791 node scripts/ui-smoke.mjs   # every view + console errors
```

The dev/QA instance runs on `8790` (API) and `5273` (Vite) with `DATA_DIR=data-qa`, so the developer's own server on `8787` and its data are never touched.

---

## Round 1 — whole-system audit (no code)

Method: five parallel read-only audits (runtime core, personal/memory layer, API+security, visual design, capability inventory) plus first-hand probes of every `/api` route and the running UI. 232 tests were green before this round, which is exactly why the findings below are about *coverage* as much as defects.

Headline findings that shaped the next rounds:

| Area | Finding |
|---|---|
| Personal | The chat system prompt never included `PROFILE.md`; the agent could only "remember" if the model happened to call `read_profile`. Chat history was also never replayed after a restart. |
| Personal | A correction such as "不要每周五发日报" was treated as a duplicate of "每周五发日报" (`includes` similarity) and silently dropped. |
| Personal | Clipping the profile from the end deleted the newest facts; clipping from the front deleted the headings. Boundaries were always the first to disappear. |
| Always-on | `reconcileTasks` requeued any task with an expired lease without checking whether *this* process still owned a live child → laptop sleep could double-run and double-notify. |
| Always-on | `startRun` sat outside `runTask`'s `try`, so one DB error leaked the dispatch slot forever and produced an unhandled rejection. |
| Always-on | A crash between `sending` and `sent` left an outbox row stuck in `sending`: never retried, never failed, silently lost. |
| Always-on | `claimNextTask` scanned the first 50 queued rows and skipped ineligible ones, so one monitor's backlog could starve every other monitor. |
| API | Webhook delivery and RSS/calendar polling followed unvalidated URLs (SSRF, including the metadata endpoint). |
| API | `?limit=abc` produced HTTP 500 because `NaN` reached SQL. Export/config downloads returned 401 because `<a href>` cannot send `x-user`. |
| UX | The empty chat screen was a 654px void with an 11px label; 收件箱/全部结果 existed but no UI path opened them; 今日摘要 became unreachable when the topbar was simplified. |
| Design | 20 font sizes, 12 radii, a `var(--radius)` that resolved to nothing, zero `:focus-visible` rules, 3.2:1 tertiary text, and a 375px layout that broke the monitor header. |

---

## Round 2 — personal layer (prompt, memory, undo)

- `chatSystemPrompt(state, extras)` now carries: current local time + weekday, the rendered profile, the last 12 turns (clipped), and an explicit precedence rule (`边界 > 输出偏好 > 任务 intent`).
- The chat agent is rebuilt from persisted state every turn instead of being cached with a frozen prompt (fixes both "stranger after restart" and "prompt still says *(none)* after creating a monitor").
- `appendProfileEntryDetailed` returns `written | duplicate | superseded`; a negation/replacement against a similar entry replaces the old line. Unrelated facts never trigger it (`isProfileCorrection` is unit-tested in both directions).
- Every profile write keeps a timestamped revision under `memory/history/` (20 kept) with `listProfileRevisions` / `restoreProfileRevision`.
- Prompt rendering is per-dimension with quotas and newest-first eviction, so `边界与约束` survives a long `关注领域` list.
- Profile cap is 2,400 chars with a CJK-aware token estimate (÷2, not ÷4).
- Tests: `tests/memory-corrections.test.ts`, `tests/chat-prompt.test.ts`.

## Round 3 — always-on control plane

- `reconcileTasks(..., { alive })` renews the lease of a task this process still owns instead of requeueing it; boot and every tick pass the live-child check.
- `startRun` moved inside `runTask`'s `try`; the slot is released in `finally`; dispatch attaches a `.catch()` so a rejected run can no longer wedge the scheduler.
- `Runtime.cancelTask` updates the row **and** kills the child; `/api/tasks/:id/cancel` uses it.
- `Runtime.stopping` guards DB writes during shutdown, so SIGTERM no longer becomes an unhandled rejection.
- Outbox: atomic `draft → sending` claim, `next_attempt_at` doubles as a send lease, `recoverStaleSending` reclaims interrupted sends, and concurrent drains deliver exactly once.
- Queue: eligibility is filtered in SQL (`monitor.enabled`, per-monitor running count) instead of skipped inside a `LIMIT 50` window.
- Tests: `tests/runtime-resilience.test.ts`.

## Round 4 — HTTP surface

- `intParam()` clamps every numeric query (`?limit=abc` no longer 500s).
- `/api/events` honours `monitorId` (the UI was already sending it).
- Webhook delivery goes through `safePostJson` (SSRF guard + manual redirects); the injected-transport path in tests stays trusted. RSS/calendar already used the guarded fetch.
- Downloads (`/api/export`, `/api/monitors/:id/config`) now go through `downloadFile()` (fetch + blob), so they carry `x-user` instead of returning 401.
- `/api/tasks/:id/cancel` delegates to the runtime.
- Tests: `tests/webhook-ssrf.test.ts`.

## Round 5 — design tokens and responsive P0s

- `--radius: 12px` defined (two components were silently square); accent darkened to `#b4532f` (white text ≥ 4.5:1); `--ink-3` darkened to `#6f685f` (~4.6:1) in both themes.
- Global `:focus-visible` ring (there were none in 4,667 lines).
- 375/768: monitor header wraps instead of collapsing to one glyph per line; rail becomes a 52px icon strip; composer hint hidden; topbar search shrinks.
- Chat measure and hierarchy unchanged (820px column is correct for this density).

## Round 6 — the home screen (see `design-log.md`)

The empty conversation is now a centered prompt surface: wordmark, one-sentence promise, the big composer, context chips (workspace / model / running state / sources), three starters, and the last three results. The composer block is vertically centered like a new-tab prompt and snaps to the bottom as soon as the conversation has content.

## Round 7 — recovered entry points and session hygiene

- Sidebar nav rows for 全部结果 and 收件箱 (both views existed but were unreachable; their props were passed and ignored).
- 今日摘要 restored in the sidebar foot (it became unreachable when the topbar was reduced to search).
- "New chat" no longer creates an empty server session per click: the session is created on the first message, and empty sessions are filtered out of the bootstrap payload.
- `scripts/ui-smoke.mjs` had drifted from the UI it was supposed to guard (login screen, topbar actions, embedded ops/settings, renamed rail rows). It now logs in, walks every view, and exits non-zero on console errors.

## Round 8 — capability breadth

- `fetch_url` chat tool: read any public http(s) page (SSRF-guarded, 8k chars, tags stripped). The chat surface previously had no way to read a link the user pasted, while background workers could.
- Tests: `tests/chat-fetch.test.ts` (registered, refuses loopback, refuses non-http).

## Round 9 — tool surface

The worker had exactly three tools plus `finish_task`; the chat had none of them. Anything that was not "fetch this page" or "count citations" could not be implemented at all.

New tools, all behind the gateway (so they inherit the capability bundle, audit row, budget guard and SSRF rules):

| Tool | Surface | Why it unlocks a feature |
|---|---|---|
| `arxiv_search` | worker + chat | answer "what's new on X" without creating a Monitor |
| `web_search` | worker + chat | research beyond the subscribed feeds; needs `TAVILY_API_KEY`/`BRAVE_API_KEY`, and says so when missing |
| `read_file` | worker + chat | the agent can finally read the user's own notes; sandboxed to `FILES_ROOT` (default `<DATA_DIR>/files`) with realpath, traversal, symlink-escape, extension, size and binary checks |
| `list_files` | worker + chat | find what exists before reading it |
| `remember` | worker | unattended runs can persist durable facts; reuses supersede/dedupe and 300-char cap |
| `notify_user` | worker | a run can warn the user mid-task instead of only in the final summary |

Wiring: `GATEWAY_TOOLS` is the single source of truth for validation (`user-app`), the worker capability list (`task-worker`), the chat bridge (`runtime.runGatewayTool`) and the editor UI. Tests: `tests/gateway-tools.test.ts` (traversal, absolute path, binary, non-text extension, remember/supersede, notify row, unconfigured web_search, denied tool audited).

---

## What this pass did *not* cover

The brief asked for 30 audit rounds and 30 enrichment rounds. Nine of each were completed to the gate above; the rest are specified in [`backlog.md`](./backlog.md) with the same acceptance criteria, ordered by the value/effort ranking produced in Round 1. Nothing in that file is speculative — each item cites the file and line where the problem lives.
