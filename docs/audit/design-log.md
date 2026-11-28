# Design log — home screen and tokens

Checklist: [`.claude/skills/design-review/SKILL.md`](../../.claude/skills/design-review/SKILL.md), adapted from `jezweb/claude-skills` (design-review) and `github/awesome-copilot` (web-design-reviewer). Both are public skills; the adaptation keeps their seven passes and severity model and adds this project's token rules.

All measurements were taken with Playwright against the built app at 1440×900 (and 375×812 for the responsive pass).

## Round 5 — tokens

| Finding | Measured | Fix |
|---|---|---|
| `.search-section` / `.cluster` had square corners | `border-radius: var(--radius)` where `--radius` is never defined | define `--radius: 12px` |
| 12 distinct radii | 2,3,4,5,6,8,9,10,11,16,18,20,999 | tokens defined; the deepest offenders remain (see backlog) |
| Tertiary text below AA | `--ink-3 #8f887d` = 3.17:1 on `--canvas`, 2.98:1 on `--surface-3` | `#6f685f` ≈ 4.6:1 |
| Primary button text below AA | white on `#c96442` = 3.90:1 at 12–13px | `#b4532f` ≈ 4.77:1 |
| No keyboard focus styling | 0 `:focus-visible` rules; UA ring 1.02:1 on dark canvas | one token ring for every interactive element |
| Dark borders invisible | `--line #2e2a25` on `#1b1917` = 1.23:1 | `#332e28` / `#443e36` |

## Round 6 — empty conversation

Before: 1 child element (`.chat-day`, 11px, 3.17:1) between a 654px void and a bottom composer. Squint test: only the white composer slab had weight; the screen read as "unloaded".

After (1440×900): wordmark 26px, one-sentence lede, 820px composer card centered at 52–54% of the viewport, a 4-chip context row (workspace, model, running state, source count), three starter pills, and the three most recent results with status dots and relative time.

Structural decisions:

- **Composer stays the same component.** The empty state reuses `.composer` inside a centered `.composer-wrap.is-home` rather than duplicating an input; there is one input, one keyboard model, one placeholder pipeline.
- **Context chips are real data**, not decoration: `bootstrap.system.db.path`, `settings.providerLabel/model`, running task count, source count.
- **"最近结果" is the always-on half of the screen.** A personal agent should answer "what happened while I was away" before the first message, not only after a prompt.
- **No stats row when empty.** "第 0 轮 · 工具 0 次 · 0 tokens" is noise on a fresh conversation; it appears once the conversation has content.
- **Starters are three, not four**, so they sit on one line at 1440 and two lines at 1280 without orphan wrapping.

Responsive:

| Width | Result |
|---|---|
| 1440 | full stack centered, starters on one line |
| 1280 | starters wrap to two lines, otherwise identical |
| 768 | content column `100% - 28px`, monitor header wraps, rail keeps labels |
| 375 | rail becomes a 52px icon strip with `+` still reachable, composer hint hidden, monitor toolbar wraps |

## Round 7 — recovered surfaces

- Sidebar gained 全部结果 / 收件箱 rows. They existed as views with props wired from `App.tsx` but no renderer, so two product areas were dead code.
- 今日摘要 moved to the sidebar foot next to 运行台 / 设置. The topbar is now brand + search only, which is calmer, but it must not orphan a feature — it had.
- Empty chat sessions are filtered from the sidebar payload; clicking "+" four times used to leave four identical "新对话" rows.

## Known unfinished (see backlog)

- Three content widths (820 chat / 900 views / 760 embedded ops) still cause a horizontal jump when switching views.
- 20 font sizes and ~117 raw radius declarations remain; a real type scale is a multi-file change and belongs in its own round with screenshots per view.
- Ops footer text collides with the left edge at narrow widths.
- Icons mix one SVG set with unicode glyphs (◍ ⌖ ★ ▤ ⚙).
