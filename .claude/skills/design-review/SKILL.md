---
name: design-review
description: Use when reviewing or reshaping AlwaysOn's visual design quality — the chat home, monitor pages, modals, lists, empty states — or when asked "does this look good / why does it look off / make it look like a crafted product". Produces measured findings and a before/after screenshot trail. Not a usability audit; this checks whether it looks professional and intentional.
---

# Design review (AlwaysOn)

Adapted from two public skills so the same checklist can be reused every round:

- `jezweb/claude-skills` → `plugins/frontend/skills/design-review` (layout, typography, colour, hierarchy, consistency, interaction, responsive; severity High/Medium/Low)
- `github/awesome-copilot` → `skills/web-design-reviewer` (measure in the live page → fix at source → re-verify with screenshots; viewports 375/768/1280/1920)

## Non-negotiables for this app

- It is a **desktop product**, not a dashboard. Calm, warm paper surface (`--canvas #f6f3ee`), one accent (terracotta `#c96442`), ink hierarchy `--ink / --ink-2 / --ink-3`.
- Radii come from `--radius-sm 8 / --radius-md 12 / --radius-lg 18`. Anything else is a bug unless it is a pill.
- Spacing follows a 4px scale; section rhythm is 8/12/16/24/32. No 13px, no 27px.
- Type scale: 11 (meta), 12 (label), 13 (dense), 14 (body), 16 (subhead), 20 (page title), 28 (hero). Line-height 1.5–1.7 for body, 1.15–1.3 for titles.
- Body measure in chat is `min(820px, 100% - 48px)`; do not widen it.
- Secondary text must stay ≥ 4.5:1 on `--canvas`; `--ink-3` on `--canvas` is the floor — never lighten it further for information that matters.

## Procedure

1. **Measure, don't guess.** Run the app (`npm run dev`), then use `scripts/audit/shot.mjs` for screenshots and a throwaway Playwright script for `getBoundingClientRect()` / `getComputedStyle()` values. A finding without a px value or a selector is an opinion.
2. **Check the seven passes** below, in order. Each pass lists the failure mode to look for.
3. **Fix at the token/component level**, not per-instance. If three cards disagree on padding, fix the shared class.
4. **Re-shoot the same view** at 1440×900 and (for shell-level changes) 375×812, 768×1024, 1920×1080. Compare before/after.
5. **Log it** in `docs/audit/design-log.md` with the screenshot paths.

## The seven passes

### 1. Layout and spacing
Same gap between sibling cards; aligned left edges across sections; generous padding around content; intentional vertical rhythm; sidebar/content ratio stable at every width.

### 2. Typography
Clear h1 → h2 → body difference; body measure 50–75 chars; line-height in range; a size scale with no orphans; weight used for hierarchy (not everything bold); truncation with ellipsis + title.

### 3. Colour and contrast
Tokens, not raw hex (`grep -nE '#[0-9a-fA-F]{3,6}' web/src/styles.css`); semantic status colours (success/warning/danger) used consistently; dark mode parity via `prefers-color-scheme`; max 3 colours + neutrals; contrast checked for `--ink-3` labels.

### 4. Hierarchy
One dominant element per screen (the message column, the composer, or the page title — never three); squint test; related things grouped; negative space that frames rather than traps.

### 5. Component consistency
Button variants (`primary-btn`, `secondary-btn`, `ghost-btn`, `text-btn`, `icon-btn`) used by role; card padding/radius/shadow identical; inputs same height and focus ring; one icon family at two sizes; one or two shadow levels.

### 6. Interaction
Hover on every clickable thing; visible `:focus-visible`; active state on nav items; 150–200ms transitions; loading is a skeleton or a labelled spinner, never a silent pop; disabled looks disabled.

### 7. Responsive
375 / 768 / 1280 / 1920: no overflow, no overlap, no clipped titles, ≥44px tap targets on the narrow breakpoint.

## Severity

- **P0** looks broken or unprofessional at a glance (invisible text, overlapping panels, clipped titles, wrong-mode surfaces).
- **P1** looks unpolished (inconsistent spacing, mixed radii, hierarchy fighting, truncation without ellipsis).
- **P2** nitpick (1–2px, slightly heavy shadow, a colour that is *almost* the token).

## Output

Append to `docs/audit/design-log.md`:

```
## Round N — <view>
- Finding: <what> · <selector or file:line> · measured <px/ratio> · severity
- Fix: <token/class change>
- After: <screenshot path>
```

Finish a round only when the same screenshot geometry is re-measured and the numbers moved.
