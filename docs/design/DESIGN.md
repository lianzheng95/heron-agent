# Heron Design System (`DESIGN.md` — Stitch Ready)

> A precision, local-first personal agent design system built for **Heron Web** and ready to import into **Google Stitch** (`stitch.withgoogle.com`) for companion Web & Mobile App iteration.

## 1. Visual North Star — *Heron Precision*
- **Aesthetic**: Calm, editorial clarity meets a high-craft developer telemetry console (inspired by Linear, Raycast, and still water at dusk).
- **Signature Accent**: **Heron Teal** (`#0f766e` in Light / `#2dd4bf` in Dark) — unmistakably technical, calm over multi-hour sessions, high WCAG AA/AAA legibility.
- **Two Modes (Explicit Toggle + OS Sync)**:
  - **Porcelain Light (`[data-theme="light"]`)**: Canvas `#f5f7f9`, Surface `#ffffff`, Secondary `#f8fafc`, Border `#e2e8f0`, Ink `#0f172a` / `#475569` / `#64748b`, Accent `#0f766e`, Accent Soft `#e6f7f5`.
  - **Obsidian Dark (`[data-theme="dark"]`)**: Canvas `#090d12`, Surface `#10161e`, Secondary `#151d28`, Border `#1e293b`, Ink `#f1f5f9` / `#94a3b8` / `#7c8ea3`, Accent `#2dd4bf`, Accent Soft `rgba(45, 212, 191, 0.14)`.
- **Typography**:
  - UI Sans: `"Geist", "Inter", "SF Pro Text", "PingFang SC", "Noto Sans SC", system-ui, sans-serif`
  - Monospace / Telemetry: `"Geist Mono", "JetBrains Mono", ui-monospace, monospace` with `font-variant-numeric: tabular-nums` on every counter, cost, latency, and timestamp.
- **Radius & Elevation**:
  - Cards `14px`, Inputs/Buttons `10px`, Pills `999px`.
  - Translucent frosted glass Topbar (`backdrop-filter: blur(20px)`) and floating `⌘K` Command Palette (`box-shadow: 0 24px 64px -20px rgba(2, 6, 23, 0.45)`).

## 2. Core Layout Architecture (Web Desktop)
1. **Topbar (60px frosted glass)**:
   - Left: Minimalist geometric Heron SVG mark (with subtle pulsing teal beacon when monitors are active) + `Heron` wordmark + version pill.
   - Right: Live Always-On status pill (`监控中 · N` / `待命`), Global Search input, `⌘K` Command Palette trigger, Light/Dark theme switch.
2. **Left Navigation Rail (256px)**:
   - Collapsible sections: Conversations (`新对话`), Standing Monitors (grouped with unread dots), Workspace (`收件箱`, `全部结果`, `收藏夹`), Control Plane (`插件 46`, `自进化`, `运行台`, `每日摘要`, `设置`).
3. **Primary Workspace**:
   - **Chat Orchestrator**: Centered editorial reading column (`max-width: 780px`), structured tool-call disclosure cards, inline Profile Probe multiple-choice card, floating glass composer.
   - **Plugin Switchboard**: Filterable category cards (Source / Channel / Capability / Always-On) with instant hot-toggle, masked secret forms, live connection test feedback, and one-click source creation.
   - **Command Palette (`⌘K`)**: Keyboard-first navigation across views, monitors, and quick actions.

## 3. Google Stitch Prompt Blueprints (Web & Mobile App)

### Stitch Prompt — Desktop Web Control Plane
> Design a modern, ultra-clean local-first AI personal agent desktop web app called **Heron**. Use a deep Obsidian dark theme (`#090d12` canvas, `#10161e` cards, `#1e293b` 1px borders) with luminous Heron Teal (`#2dd4bf`) accents and crisp Inter + JetBrains Mono typography. Layout: 60px translucent glass topbar (geometric teal heron SVG mark, live status pill "Watching · 4", search input, `⌘K` command palette trigger, theme toggle), 256px left navigation rail (Chat sessions, grouped Always-On Monitors with unread teal dots, Inbox, Results, Saved, Plugins catalog, Self-Evolution, Ops), and a calm centered chat/workspace canvas with floating glass composer, expandable tool-execution pills, and Memory RSI insight badges. High whitespace, zero visual clutter, tabular numerals.

### Stitch Prompt — Mobile Companion App (iOS / Android)
> Design a companion mobile app for **Heron** (Always-On Personal AI Agent) matching the Heron Precision design system (Obsidian `#090d12` dark & Porcelain `#f5f7f9` light, Heron Teal `#2dd4bf` / `#0f766e` accent, 14px rounded cards, subtle hairline borders). 4 bottom tabs: **Briefing** (morning digest + urgent alerts from Amap commute, IMAP mail, Todoist, FX thresholds), **Chat** (resident orchestrator with voice/quick-action chips), **Monitors** (live toggle cards with health badges & daily spend progress), and **Memory** (L1/L2/L3 Memory RSI cards with thumbs-up/down feedback buttons).
