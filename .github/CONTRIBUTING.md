# Contributing to Heron

Thanks for taking a look. Heron is a local-first desktop agent: a resident control plane that watches sources and a task plane of short-lived workers. Small, honest, well-tested changes are the most welcome kind.

## Setup

```bash
npm install
cp .env.example .env      # a model key is required for anything that calls a model
npm run dev               # API :8787, UI :5173
```

Node 24 is required (`node:sqlite`).

## Before opening a pull request

Run the same gate CI runs:

```bash
npm run check:secrets     # scans every tracked file for key-looking strings
npm run typecheck:app
npm run build
```

The full regression suite is maintained outside the public tree and is not required
for a pull request. A Playwright UI smoke run likewise lives in the internal QA tree.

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
4. Regression tests live in the maintainers' private QA tree; keep the plugin typed and self-contained so it can be covered there.
5. Update the catalog in `docs/sources.md` and the SDK notes in `docs/plugins.md`.

## Upgrading the agent runtime

1. Keep the DeepSeek Harness packages compatible with each other and pin the provider SDK `@earendil-works/pi-ai`. Update `package-lock.json` with the dependency change.
2. Run `npm run typecheck`, `npm run test:harness` and `npm run build`.
3. Verify a real chat and a background task. Check tool arguments, cancellation, checkpoint replay and `finish_task`. The live evaluation uses a separate workspace and requires a configured DeepSeek connection. See [the evaluation guide](../test/EVALUATION.md).
4. Note the upgrade and any outstanding checks in `docs/CHANGELOG.md`.

## Data and secrets

Never commit `.env`, `data/`, `data-*/`, traces or backups — they are gitignored, keep it that way. API keys belong in `.env` or a user's `data/users/<name>/config.json`, never in code or tests.

## Community

By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security issues: see [SECURITY.md](SECURITY.md) and do not open a public issue.
