# Security policy

## Supported versions

The project is pre-1.0. Only the latest release receives security fixes.

| Version | Supported |
|---|---|
| 0.7.x | ✅ |
| < 0.7 | ❌ |

## Reporting a vulnerability

Please **do not open a public issue**. Report vulnerabilities privately via
GitHub Security Advisories (**Security → Advisories → Report a vulnerability**)
with:

- what you found and where (file, route, or behaviour),
- a minimal reproduction,
- the impact you believe it has.

You can expect an acknowledgement within a few days and a fix or a written
assessment in the next release. Credit is given in the release notes unless you
prefer to stay anonymous.

## Threat model

Heron is **local software for one trusted person on one trusted machine**. It is
not a multi-tenant service, and it does not defend against a hostile local user.

Assumptions:

- The operating system account and the machine are trusted. Local malware is out of scope.
- The server binds to `127.0.0.1`. Exposing the port to a network is unsupported and
  turns the missing authentication into a real vulnerability.
- Model providers, and the web pages the agent fetches, are untrusted input.
- The user reviews outbound messages when approval is enabled.

What the code does defend against, and where it lives:

| Area | Defence | Code |
|---|---|---|
| Server-side request forgery | Protocol allowlist, literal and DNS-resolved private/loopback/metadata ranges, manual redirects revalidated per hop | `server/net.ts` |
| Source and webhook URLs | Same guard, applied at poll time, not just at creation time | `server/sources.ts`, `server/outbox.ts` |
| Cross-site request forgery | Origin allowlist on write requests | `server/http.ts` |
| Path traversal / local file scope | Single `FILES_ROOT`, `realpath` containment, symlink-escape refusal, text-extension allowlist, size cap, binary detection | `server/fs-tools.ts` |
| Worker capability escalation | Per-monitor capability bundle, enforced again in the gateway, denials audited | `server/gateway.ts`, `server/task-worker.ts` |
| Prompt injection from fetched content | Content treated as data; tool use is confined to the bundle; outbound delivery can require approval | `server/core.ts`, `server/gateway.ts` |
| Runaway cost | Per-run step, cost and wall-clock budgets; only `finish_task` survives budget exhaustion | `server/budget.ts`, `server/task-worker.ts` |
| Secret exposure | Keys stay in `.env` / per-user `config.json`; workers receive a whitelisted environment; source secrets are stripped from worker payloads | `server/worker-env.ts`, `server/runtime.ts` |
| Runaway spend or noise | Global pause, quiet hours and a daily spend ceiling on top of per-run/per-monitor budgets | `server/runtime.ts`, `server/store.ts` |
| Desktop shell | Electron renderer runs with `contextIsolation`, `sandbox` and no Node integration; the preload exposes only version info and a sender-validated, 50 MB-capped export IPC; external links open in the system browser | `desktop/main.cjs`, `desktop/preload.cjs` |

Known limitations, stated plainly:

- **The local username is not a credential.** `x-user` selects a data directory. Any
  local process that knows a username can read that user's data. Per-user tokens are
  on the roadmap.
- Model API keys are stored in plaintext in `config.json`; OS keychain integration is
  not implemented.
- Run traces contain the full prompt (including the profile) and model output for 30
  days by default.
- Windows desktop builds are not code-signed yet, so SmartScreen may warn until a
  signing certificate is configured.
