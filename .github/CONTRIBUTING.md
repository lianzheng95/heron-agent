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
```

A Playwright UI smoke run lives in the internal QA tree (it needs a built server on
:8787 plus Chrome/Edge); it is optional and not part of the public gate.

`npm test` compiles `server/` and `tests/` with `tsc` first, then runs `node --test`. A pull request that changes behaviour without a test is likely to be asked for one — this project's history is a series of small, verifiable fixes.

## Conventions

- TypeScript strict, no `any` unless the boundary is genuinely untyped (Pi event payloads are the known case).
- No new runtime dependency without a short justification in the pull request. The app deliberately keeps its dependency surface small.
- Comments explain *why*, not *what*. If code and comment disagree, that is a bug.
- Keep the bilingual documentation in sync: a user-visible change updates `README.md` (Chinese) and `README.en.md` (English); a release updates `docs/CHANGELOG.md`.
- For UI work: measure the current layout first, change the shared token or class, then measure again. Every visual change needs a before/after screenshot in the pull request.

## Adding a tool

Tools ship as part of a plugin:

1. Add a `PluginManifest` in `server/plugins/builtin/<id>.ts` with its `fields`, optional `source`, `tools`, `workerInstructions`, `chatHint` and `test` hook.
2. Register it in `server/plugins/registry.ts` (`BUILTIN_PLUGINS`). Workers and chat receive the plugin's tools automatically; there is no hardcoded tool list to edit.
3. If it introduces a new source type, extend `server/types.ts` and `web/src/types.ts`, then the editor lists in `web/src/MonitorEditor.tsx` and `web/src/monitor-config.ts`.
4. Tests in `tests/plugin-<id>.test.ts`, plus the generic constraints in `tests/plugins.test.ts` (unique tool names, source ownership, permissions, prompt isolation).
5. Update the catalog in `docs/sources.md` and the SDK notes in `docs/plugins.md`.

## Upgrading Pi

Pi is pinned to an exact version. When bumping it:

1. Change both `@earendil-works/pi-agent-core` and `@earendil-works/pi-ai` in `package.json`, run `npm install --package-lock-only`.
2. Run `npm test` — `tests/pi-loop.test.ts` and `tests/chat-tools.test.ts` use Pi's faux provider and catch contract drift.
3. Manually run one chat turn and one background task: the app depends on `initialState.messages`, `state.systemPrompt`, the `subscribe` event shapes and the `terminate` tool-result convention.
4. Note the upgrade in `docs/CHANGELOG.md`.

## Data and secrets

Never commit `.env`, `data/`, `data-*/`, traces or backups — they are gitignored, keep it that way. API keys belong in `.env` or a user's `data/users/<name>/config.json`, never in code or tests.

## Community

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues: see [SECURITY.md](SECURITY.md) and do not open a public issue.
