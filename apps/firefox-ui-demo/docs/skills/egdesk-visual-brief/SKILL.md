---
name: egdesk-visual-brief
description: Express complex explanations, architectures, code diffs, trade-off decisions, metrics, timelines, and desk walkthroughs as live interactive EG-Desk Visual Briefs instead of plain walls of text.
---

# EG-Desk Visual Brief Skill (Sunset Pending Phase 1-3 Migration)

> **Sunset Notice (2026-12-13 Owner Direction)**: Briefing is a **Principle**, NOT a separate slide-printer system. See [`../../design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](../../design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) for the target unified Canvas Design Tools & 6 `desk_*` choreography tools architecture. Until Phases 1-3 complete, **NEVER dump completion summaries, commit counts, or 2-block `hero + table` text reports** into EG-Desk briefs; use Chat for short summaries (`<= 3` lines) and only open a visual brief when real multi-card flows, visual comparisons/charts, or 1st-person approvals require spatial canvas space.

Use this skill following **Philosophy #12**: keep simple `<= 3` line replies quietly in Chat; whenever explaining a system architecture, comparing options, showing causal flows, summarizing multi-file/card work, or requesting a 1st-person irreversible approval, proactively open an interactive EG-Desk Visual Brief and leave a concise 1-line Chat pointer.

## 0. Preferred Single-Tool MCP Entry (`egdesk`)

When connected via the unified single-tool MCP server (`apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs`), use the single `egdesk` tool first:
1. Call `egdesk` with `{}` (no `action`) to receive live EG-Desk context, working rules, available actions (`desk_*` preferred, plus read-only card actions and legacy `egdesk_*_brief` actions) with `argsSchema`, and a `sessionToken`. Calling any `action` before this step is rejected by the server (`GUIDANCE_REQUIRED`).
2. Call `egdesk` with `{ "action": "<action_name>", "args": { ... }, "sessionToken": "<token>" }`.

The direct 8-tool server (`egdesk-brief-mcp-stdio.mjs`) instructions below remain intact for legacy compatibility.
EG-Desk 채팅 카드의 에이전트는 브리지 기본 설정으로 단일 도구(`egdesk`)를 자동으로 받습니다(`EGDESK_SINGLE_TOOL_MCP=off`로 끌 수 있습니다).

## 1. 3-Step Workflow

1. **Inspect Live Desk Context & Resource Posture (Optional but Recommended)**
   - Call MCP tool `egdesk_canvas_context` (or CLI `egdesk-brief context`) to read the sanitized active board title and open cards (`cardId`, `kind`, `title`, `host`, `pinned`).
   - Use real `cardId` / `titleMatch` / `cardType` values in `spotlight` blocks or `cardRef` links on `flow`, `sequence`, `layers`, `tabs`, `timeline`, and `quadrant` items so clicking an element glides EG-Desk's camera straight to that live card.
   - Before fanning out heavy parallel work or background sweeps, call the 8th MCP tool **`egdesk_resource_utilization`** (optionally `{ includeBriefSummary: true }`) to read the live sanitized machine & quota posture (`physicalLoad`, `expiryPressure`, `depletionRisk`, `suggestedConcurrency`, `shouldConserve`, `shouldHarvestExpiring`, `koreanInsight`). Respect `shouldConserve` / `suggestedConcurrency` for continuous self-regulation without paid-credit waste (a paid credit is never counted as expiring, but nothing stops work from using it; expiring subscription windows are configured via Settings `계정` -> `할당량 초기화 일정`).
2. **Compose a Visual-First Brief**
   - Call `egdesk_brief_templates` if you want any of the **9 starter templates** (`architecture-explainer`, `before-after-diff`, `decision-matrix`, `incident-postmortem`, `step-walkthrough`, `code-review-workbench`, `studio-architecture-tour`, `decision-tradeoff-studio`, `spatial-flow-walkthrough`).
   - Prefer structured `blocks[]` using the composable design blocks below, **OR** pass structured `markdown` shorthand (auto-designed into Hero, KPI Metrics, Bar-Chart, Before/After Compare, Flow/Sequence SVG, Timeline, Diff, Matrix, Callouts, and Guided Steps).
3. **Present or Progressively Update Live in EG-Desk (8 MCP Tools)**
   - Available MCP tools (`egdesk-brief-mcp-stdio.mjs`): `egdesk_present_brief`, `egdesk_update_brief`, `egdesk_canvas_context`, `egdesk_brief_templates`, `egdesk_brief_list`, `egdesk_brief_get`, `egdesk_brief_dismiss`, `egdesk_resource_utilization`.
   - Call `egdesk_present_brief` (or CLI `egdesk-brief present` / `POST http://127.0.0.1:39218/v1/brief/present`) to create a live Visual Brief.
   - As you investigate, refine, or complete steps, call `egdesk_update_brief` (or CLI `egdesk-brief update <id>` / `POST /v1/brief/:id/update` with `appendBlocks`, updated `blocks`, or `markdown`) to progressively refine the **same** live Brief in place (zero duplicate spam; preserves the user's current tour step, dragged spatial card positions, and scroll position).
   - Set `displayMode: "side-dock"` when the user is inspecting Canvas cards alongside your explanation, `displayMode: "canvas"` for a wide standalone presentation, or **`displayMode: "spatial-canvas"`** to project blocks directly as draggable Spatial Canvas cards inside a Group Frame with **Mode B Side-Dock auto-dedup** (calls `setTabHidden` to hide the duplicate Visual Brief tab in both `tabs` and `stack` Side-Dock modes while expanded on the Canvas, keeping other Side-Dock tabs focused or collapsing an otherwise empty Side-Dock, and restores the Brief tab cleanly on `⤡` collapse).
   - **Physical-World Spatial Canvas Affordances**: The Spatial Brief Group Frame header exposes minimal icon controls only (`▶` Spatial Flow Tour start/stop with Tour HUD `이전`/`다음`/`종료` and parabolic zoom arcs, `+` spawn warm Post-it inline memo card, `↺` reset grid layout, `⤡` collapse to Mode A Shell) with zero ERP text button strips and zero mid-drag keyboard combos. Users drag the frame header to move the whole board, drag from left or right **`○`** edge connector port dots on any spatial node card onto open Desk cards to attach live `card-ref` arrows (preserved across `egdesk_update_brief` with deduplicated edge pills), and drag the brief or any Desk card directly onto Canvas Chat or Side-Dock Chat (**Universal Drag-to-Chat**, automatically PII/secret-redacted).
   - **2-Way Decision, Approval Receipt & Post-it Note Feedback Loop**: When you include a `checklist` block, checkboxes sync back via `decisionSummary`; when you include an `approval-receipt` block (Philosophy #6 plain-language 1st-person preview of a real external action), the user's 1-click approve/cancel decision persists via `POST /v1/brief/:id/approval` and surfaces in `egdesk_brief_get` under `approvalSummary` (`{ total, pending, approved, cancelled, allSettled, receipts[] }`); inline Post-it notes persist via `POST /v1/brief/:id/note`.
   - If EG-Desk is not running, the tool returns `EGDESK_BRIDGE_UNREACHABLE`: gracefully fall back to a concise Markdown answer in chat without retrying in a loop.

## 2. The 15 Composable Visual Design Blocks (+ 1st-Person Approval Receipt)

Every block is strictly validated and rendered with **zero `innerHTML`** and **semantic design tokens only** (never pass raw HTML or hex colors):

| Block Type | Best For | Key Fields |
|---|---|---|
| `hero` | Executive summary banner | `eyebrow`, `headline`, `lead`, `tone`, `badges[]` |
| `metrics` | 2-6 headline KPIs / speedups | `items: [{ label, value, unit, delta, trend, tone }]` |
| `flow` | Architecture / data-flow SVG diagram | `direction`, `nodes: [{ id, label, sublabel, kind, group, cardRef }]`, `edges[]` |
| `sequence` | Client-server / agent interaction SVG diagram | `actors: [{ id, label, sublabel, cardRef }]`, `messages: [{ from, to, label, style }]` |
| `layers` | Stacked architecture layer bands | `layers: [{ name, tone, badge, items: [{ label, detail, cardRef }] }]` |
| `tabs` | Multi-file diffs / role views without scroll walls | `tabs: [{ id, label, summary, items[], code, cardRef }]` |
| `actions` | Interactive follow-up & workbench buttons | `items: [{ label, type: 'open-file'\|'open-url'\|'spotlight-card'\|'ask-chat'\|'focus-split', primary?, secondary?, ... }]` |
| `compare` | Before/After, Pros/Cons, A vs B | `mode`, `left`, `right`, `verdict` |
| `bar-chart` | Proportional SVG comparisons (ms, %, scores) | `unit`, `max`, `items: [{ label, value, tone, caption }]` |
| `timeline` | Chronological phases / incident stories | `items: [{ time, title, detail, status, badge, cardRef }]` |
| `code` | Highlighted code or `+`/`-` diff card | `filename`, `language`, `kind: 'snippet'|'diff'`, `content`, `highlightLines[]` |
| `checklist` | Interactive tasks (persisted!) OR decision matrix | `items[]` OR `variant: 'matrix', columns[], rows[]` |
| `callout` | Warnings, tips, guardrails, verdicts | `tone: 'info'|'tip'|'success'|'warning'|'danger'`, `title`, `body`, `bullets[]` |
| `spotlight` | Direct jump buttons to live Desk cards | `targets: [{ label, cardId?, cardType?, titleMatch?, urlMatch?, note? }]` |
| `quadrant` | 2x2 SVG matrix plot (Impact vs Effort, Risk vs Value) | `xAxis: { low, high }`, `yAxis: { low, high }`, `quadrants: [tl, tr, bl, br]`, `points: [{ label, x, y, tone?, detail?, cardRef? }]` |
| `approval-receipt` | 1st-person plain-language 1-click approval preview (Philosophy #6) | `actionType`, `headline`, `targetLabel`, `previewLines[]`, `consequence`, `status: 'pending'\|'approved'\|'cancelled'` |

## 3. Design Principles

- **Show, don't wall-of-text**: Combine 3-6 visual blocks (`hero` + `metrics`/`bar-chart` + `flow`/`layers`/`quadrant` + `compare`/`tabs` + `checklist`) instead of long prose paragraphs. Briefs with 4+ blocks automatically gain a Jump-to-Section TOC chip strip and collapsible sections.
- **Link to reality**: Attach `cardRef` or a `spotlight` block whenever referencing an open Browser, File, Terminal, Memo, Chat, or Ontology card. Briefs with 2+ linked cards automatically gain a 1-click **Guided Canvas Tour (`투어 시작 · N단계`)** bar that glides across each card with floating on-site callouts.
- **Add Guided Steps (`steps[]`)** with optional `callout` strings for multi-part walkthroughs so EG-Desk renders a floating on-site callout pill on each spotlighted Canvas card (`<-` / `->` navigation).
- **Keep Copy Crisp**: Use concise Korean or English labels matching the user's language, and use semantic tones (`primary`, `info`, `success`, `warning`, `danger`, `neutral`) that adapt automatically to Light, Dark, and High-Contrast themes.
