# Backlog — remaining rounds

Everything here came out of Round 1 and is still open, ordered by value ÷ effort. Each item names the evidence location and the acceptance check, so a future round can be "done" in the same sense as rounds 2–8: test, typecheck, build, UI smoke, screenshot.

## A. Correctness and safety (finish these before new features)

| # | Item | Evidence | Acceptance |
|---|---|---|---|
| A1 | **Global pause + quiet hours** | no master switch; `runtime.dispatch` runs whenever a monitor is enabled | a paused runtime claims nothing and issues no outbox message; quiet hours suppress `desktop`/`webhook` but keep results in-app; both survive restart |
| A2 | **Daily cost ceiling** | only `maxCostUsd` per run (`budget.ts`); `maxTasksPerDay` counts items, not dollars | setting `dailyCostCapUsd` pauses dispatch at the cap, writes one outbox alert, resets at local midnight; test with a synthetic runs table |
| A3 | **Transient failure retry** | worker `failed` is terminal; only lease expiry requeues (`queue.ts:103`) | 429/5xx/network classified as retryable → exponential backoff to 3 attempts, permanent errors stay terminal |
| A4 | **Watchdog banner** | `supervisorStatus=false` by default, nothing user-visible (`systemStatus`) | `/api/health` reports heartbeat age; UI shows a banner when the last tick is older than 3× tick interval |
| A5 | **Source failure alert** | `consecutive_failures` recorded, never surfaced (`source-health.ts`) | ≥3 consecutive failures produce one outbox message and a source row state, no repeat spam |
| A6 | **Run rows closed on reconcile** | requeue nulls `run_id` but leaves the old run `started` (`queue.ts:41`) | reconcile marks the orphan run failed with `ended_at`; usage panel shows no phantom in-flight runs |
| A7 | **Per-hop hard kill on cancel** | child kill is best-effort; tool requests continue until the process dies | cancelled task's gateway calls are refused (`gateway.ts` checks task status), test covers it |
| A8 | **Secrets out of bootstrap** | `source.config.secret` returned by `/api/bootstrap`, needed only to render the copyable webhook URL (`App.tsx:639`) | dedicated `GET /api/sources/:id/endpoint` returns the URL; bootstrap carries `hasSecret` only |
| A9 | **Length limits on write routes** | POST/PATCH monitor, memory, chat accept up to 1mb (`user-app.ts`) | shared validators; 413/400 with a readable message; tests per route |
| A10 | **Retention inventory** | `source_seen`, `outbox`, `sessions`, `chat_sessions`, `intent_history` never pruned | one retention pass with per-table TTLs + a test that asserts each table shrinks |
| A11 | **Chat request timeout** | `/api/chat` holds the SSE forever if the provider stalls (`runtime.ts:562`) | abort on `res.close` and after N seconds; queued chats get a 429/busy status instead of blocking silently |
| A12 | **Per-user token instead of username** | `x-user` is the entire credential (`index.ts:99`); fine for a single-user desktop, not for a shared box | random token issued at login, stored in localStorage, required on every route; username alone stops working |

## B. Personal agent (know one person, over months)

| # | Item | Evidence | Acceptance |
|---|---|---|---|
| B1 | **People / projects entities** | one flat 5-section `PROFILE.md` (`memory.ts`) | `entities` table (type/name/aliases/notes); chat tools to upsert/find; task prompt injects only matching entities; never injects the whole table |
| B2 | **Commitments with due dates** | no `due_at` anywhere | `commitments` table + timer + one digest section + chat tool; overdue items surface on the home screen |
| B3 | **Agenda from ICS** | `parseIcs` drops DTEND/ATTENDEE/RRULE (`sources.ts`) | parse end time + attendees; `agenda` chat tool answers "明天有什么"; morning brief reuses it |
| B4 | **Feedback loop** | only "add to intent"; reject/cancel/unbookmark leave no trace (`user-app.ts:352`) | rejection reasons aggregate per monitor into the next run's prompt as "previously skipped because…" |
| B5 | **Local files** | ~~no filesystem tool; composer once promised "@ 文件"~~ **done in round 9** (read-only within `FILES_ROOT`) | still missing: `write_file` with an approval step, and PDF/Office text extraction |
| B6 | **History beyond 100 messages** | `CHAT_CAP` deletes rows (`store.ts:35`); no `search_history` tool | archive instead of delete + `search_history` reusing `searchAll`; test that a 300-turn conversation can be searched |
| B7 | **Semantic search** | `LIKE %q%` only (`search.ts`) | FTS5 with a CJK tokenizer over tasks/events/chat/profile; multi-word and near-miss queries return results |

## B2. Tools the agent still lacks (round 10+)

Round 9 added search, files, memory and notify. These remain, in value order:

| # | Tool | Why it is needed | Guard |
|---|---|---|---|
| T1 | `schedule_followup` | "再看一次" / "明天提醒我" — needs the runtime branch that turns a fired timer into a task (see C2) | one-shot timer, visible in Ops, cancellable |
| T2 | `ask_user` | a run that cannot decide needs a deferred question, not a guess; today it can only cancel | parks the task in `waiting_user` with a resume path |
| T3 | `write_file` | drafts the user asked for ("写到 notes/today.md") | approval step + same sandbox + size cap |
| T4 | `calendar_agenda` / `calendar_create` | calendar is currently content, not schedule (`parseIcs` drops DTEND/ATTENDEE) | read: same ICS source; write: CalDAV only, never touch the user's default calendar without approval |
| T5 | `email_send` | outbound email with approval; the inbound side already exists as a webhook | SMTP config + mandatory approval + allowlist of recipients |
| T6 | `browser_open` | real page interaction for pages that need JS | headed browser, per-run profile, no stored cookies by default |
| T7 | `run_command` | the last big capability; deliberately last | opt-in per monitor, command allowlist, cwd inside `FILES_ROOT`, no shell interpolation, 30s cap |

## C. Always-on agent (useful without a prompt)

| # | Item | Evidence | Acceptance |
|---|---|---|---|
| C1 | **Desktop notification channel** | outbox has `local` + `webhook` only; browser Notification API is opt-in and page-bound | `desktop` channel → Windows toast (no extra module), falls back to the local log, never blocks the drain; test the script builder and the fallback |
| C2 | **Reminders / scheduled tasks** | `scheduleFollowup` has zero callers; `fireDueTimers` ignores non-poll payloads (`timers.ts`, `runtime.ts:221`) | user can ask for "每天 9 点…"; a scheduled task runs through the same worker with its own budget; missed occurrences fire once, never replay |
| C3 | **Run a task once, now** | every task needs a source; no one-off task route (`user-app.ts`) | `POST /api/tasks` + `create_task` chat tool; `tasks.instruction` column; result lands in results list with source "手动" |
| C4 | **Proactive chat message** | runs write to the results list, never to chat (`runtime.ts:319`) | a finished background run can append an assistant message + unread badge; chat SSE broadcasts it |
| C5 | **Manual "check now"** | `runtime.wake()` exists, no route/button | per-source and per-monitor button; respects the per-monitor concurrency limit |
| C6 | **Source edit / delete** | only `POST /api/sources` | PATCH/DELETE with monitor-reference protection; UI row actions |
| C7 | **Alert on silent death** | Electron tray/autostart scripts exist but nothing verifies they run (`desktop-launch.ts`) | startup writes a heartbeat; a stale heartbeat on next launch produces a visible "上次没有正常退出" note |

## D. Design debt

| # | Item | Evidence | Acceptance |
|---|---|---|---|
| D1 | **One type scale** | 20 font sizes, 148/190 declarations on a 0.5px grid | 11/12/13/14/16/22 only; diff every view before/after |
| D2 | **One radius per control class** | 12 radii, 117 raw declarations | inputs 8 / cards 12 / modals 18 / pills 999; no raw px radius left |
| D3 | **One content column** | chat 820, views 900, embedded 760 → horizontal jump on navigation | shared shell width and gutter |
| D4 | **One icon family** | SVG set mixed with ◍ ⌖ ★ ▤ ⚙ | every icon from `Icon` at 16px |
| D5 | **Skeletons** | ops/results pop in from empty with a `rise` animation | skeleton rows for list and stat cards |
| D6 | **Transitions** | 120/140ms dominant | 160–180ms unified, `prefers-reduced-motion` respected |

## How to run a future round

1. Pick the highest row that is still open.
2. Reproduce the defect first (a failing test is best; a screenshot with measurements is acceptable).
3. Fix at the shared layer, not the call site.
4. Re-run the gate: `npm test`, `npm run typecheck`, `npm run build`, `APP_URL=… node scripts/ui-smoke.mjs`.
5. Append the round to `rounds.md` (and `design-log.md` for visual work) with the evidence path.
