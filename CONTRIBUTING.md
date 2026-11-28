# Contributing to Heron

Thanks for taking a look. Heron is a local-first desktop agent: a resident control plane that watches sources and a task plane of short-lived workers. Small, honest, well-tested changes are the most welcome kind.

## Setup

```bash
npm install
cp .env.example .env      # a model key is required for anything that calls a model
npm run dev               # API :8787, UI :5173
```

Node 24 is required (`node:sqlite`). The repository includes `.nvmrc`.

## Before opening a pull request

Run the same gate CI runs:

```bash
npm run check:secrets     # scans every tracked file for key-looking strings
npm run typecheck
npm test
npm run build
# optional but appreciated for UI changes:
npm run ui:smoke          # needs Chrome/Edge, CHROME_PATH if not in a default location
```

`npm test` compiles `server/` and `tests/` with `tsc` first, then runs `node --test`. A pull request that changes behaviour without a test is likely to be asked for one — this project's history is a series of small, verifiable fixes.

## Conventions

- TypeScript strict, no `any` unless the boundary is genuinely untyped (Pi event payloads are the known case).
- No new runtime dependency without a short justification in the pull request. The app deliberately keeps its dependency surface small.
- Comments explain *why*, not *what*. If code and comment disagree, that is a bug.
- Keep the bilingual documentation in sync: a user-visible change updates `README.md` and `README.zh.md`; a release updates `CHANGELOG.md` (the authoritative list) and, when there is something worth explaining, `docs/releases.zh.md`.
- The designer's rule for UI work is [`.claude/skills/design-review/SKILL.md`](.claude/skills/design-review/SKILL.md): measure, change the token, re-measure.

## Adding a tool

Tools are the easiest way to extend the agent, and the flow is intentionally centralized:

1. Add the name to `GATEWAY_TOOLS` in `server/gateway.ts`.
2. Implement the handler in the same file and route it in the `switch`. Validate and clamp every argument; fail with a readable message rather than throwing.
3. Declare the tool for workers in `server/task-worker.ts` (`gatewayTool(...)`) so the capability bundle can include it.
4. If chat should use it, add a `gatewayChatTool(...)` in `server/pi.ts`.
5. Add it to the editor list in `web/src/MonitorEditor.tsx` and the config parser in `web/src/monitor-config.ts`.
6. Tests in `tests/gateway-tools.test.ts`: the happy path, the refusal path, and the capability-bundle denial.
7. Update the tool table in `docs/capability-catalog.md`.

## Upgrading Pi

Pi is pinned to an exact version. When bumping it:

1. Change both `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` in `package.json`, run `npm install --package-lock-only`.
2. Run `npm test` — `tests/pi-loop.test.ts` and `tests/chat-tools.test.ts` use Pi's faux provider and catch contract drift.
3. Manually run one chat turn and one background task: the app depends on `initialState.messages`, `state.systemPrompt`, the `subscribe` event shapes and the `terminate` tool-result convention.
4. Note the upgrade in `CHANGELOG.md`.

## Data and secrets

Never commit `.env`, `data/`, `data-*/`, traces or backups — they are gitignored, keep it that way. API keys belong in `.env` or a user's `config.json`, never in code or tests.

## Community

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues: see [SECURITY.md](SECURITY.md) and do not open a public issue.
