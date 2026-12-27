---
name: egdesk-desk-briefing
description: Orchestrate Figma-style visual explanations directly on the EG-Desk canvas using 1st-class Desk tools (real cards, chromeless vector Artboards, Entity Frames, magnetic connectors, shared visual widgets, and opt-in Storyline camera tours) under Briefing-as-Principle.
---

# EG-Desk Briefing as a Principle (`egdesk` Single-Tool MCP & `desk_*` Native Canvas Tools)

**Briefing is a Principle, not a detached mini-app — think Figma / FigJam directly on the Desk.**
Instead of dumping prose reports into chat or hacking fake `file://` browser tabs with URL bars, combine real Desk workspaces (files, web pages, terminals, memos), **1st-class Chromeless Vector Artboards** (`diagram` `variant: "artboard"`), `Entity Frame` sections, magnetic port connectors, shared visual widgets (`compare`, `chart`, `diagram`, `approval`), and opt-in `Storyline` camera tours.

## Single-Tool Unified MCP Entry (`egdesk` — Preferred)

When connected to the unified EG-Desk MCP stdio server (`apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs`), `tools/list` exposes **one tool**: `egdesk` with input `{ action?, args?, sessionToken? }`.

1. **First call (no `action`) — Guidance Hook**: Call `egdesk` with `{}` first. The server returns:
   - Live sanitized context summary from the local EG-Desk bridge (active board, visible cards, selected cards, ongoing work — or an explicit notice if unreadable).
   - EG-Desk working rules loaded from the repository docs/`SKILL.md`.
   - The full list of available `action` names and their `argsSchema` (native `desk_*`, read-only card `egdesk_list_cards`/`egdesk_read_card`, and transitional `egdesk_*_brief` actions).
   - A per-session `sessionToken`.
2. **Subsequent calls (`action` + `args`)**: Pass `{ "action": "desk_inspect", "args": {}, "sessionToken": "<token>" }` (or `desk_annotate`, `desk_arrange`, `desk_connect`, `desk_audit_visual`, `desk_choreograph`, `desk_resource_posture`, `egdesk_list_cards`, `egdesk_read_card`).
   - Calling any `action` before the initial action-less guidance call is rejected by the server (`GUIDANCE_REQUIRED`).
   - Unknown actions or schema-invalid `args` are rejected with the expected schema.

```json
// Step 1: initial guidance call (required before any action)
{}

// Step 2: run a Desk action using the returned sessionToken
{
  "action": "desk_annotate",
  "sessionToken": "<token-from-step-1>",
  "args": {
    "kind": "widget",
    "undoGroupId": "explain-flow",
    "spec": { "widgetType": "diagram", "variant": "artboard", "title": "3단계 동작 도식", "panels": [] }
  }
}
```

> Direct multi-tool MCP registration (`egdesk-desk-mcp-stdio.mjs`, exposing the 7 `desk_*` tools directly below) remains supported for backward compatibility, but single-tool `egdesk` (`egdesk-mcp-stdio.mjs`) is preferred.
> EG-Desk 채팅 카드의 에이전트(Antigravity·Claude·Codex)는 브리지 기본 설정으로 단일 도구(`egdesk`)를 자동으로 받습니다(`EGDESK_SINGLE_TOOL_MCP=off`로 기존 방식 복귀 가능).

## 3-Question Self-Gate (Check Before Calling Any Mutating Tool)

At least ONE must be true before you place or arrange anything on the Desk canvas:
1. **Real Workspace or Visual Progression**: Does the explanation connect real Desk cards or show a multi-stage visual flow/state diagram?
2. **3x Visual Advantage**: Is spatial placement, vector schematic diagramming, comparison, proportional data, or magnetic connection 3x clearer than plain chat?
3. **Direct On-Canvas Action**: Does the user need to inspect, test, zoom, or explicitly approve an irreversible external action (Philosophy #6) on the canvas?

If none apply, **do not touch the canvas**; reply in 1–3 crisp lines in chat.

## Figma-Style Spatial Design Principles (Good vs Bad)

1. **Chromeless Native Artboards — Never Fake `file://` Browser Slides**
   - **Good**: Use `desk_annotate` with `widgetType: "diagram", variant: "artboard"` to draw crisp, infinite-zoom native vector SVG schematics (`panels[]` or full-canvas `svg` AST using semantic `var(--egd-*)` tokens) with ZERO URL bar or browser chrome.
   - **Bad**: Opening temporary `.html` files inside `browser` cards just to draw a diagram (exposes ugly `file:///...` URL bars and back/forward toolbars). Reserve `browser` cards strictly for real web pages.
   - **Colors**: `fill`, `stroke` and `stop-color` take only `var(--egd-*)` / `var(--egdv-*)` tokens, `none`, `transparent`, `currentColor`, or a `url(#id)` that points into the same `svg`. A raw `#hex`, `rgb()` or color name is dropped (the shape then inherits its color) and listed under `warnings` in the `desk_annotate` answer, so read that list and send the spec again with tokens.
   - **Ids and references**: every artboard and every panel gets its own id prefix when it is drawn, so two artboards can both define `id="arrow"` for `marker-end="url(#arrow)"` without touching each other or the Desk's own elements. Define each referenced id inside the same `svg`: a `url(#...)` with no definition there is dropped (and listed under `warnings`), and a repeated id keeps the first one.
   - **Size**: one artboard (its `svg` and all `panels[]` together) holds at most 240 SVG nodes and 8 levels of nesting; anything past that is cut without a warning.
2. **Cohesion vs Separation (No Arbitrary Island Fragmentation)**
   - **Good**: Keep tightly coupled stages (`① 평소 → ② 클릭 → ③ 집중 보기`) or side-by-side design variants (`A / B / C`) inside **ONE cohesive Artboard** so the eye compares them in one glance. Split into separate Desk cards ONLY when each object is an independently interactive workspace (e.g., an Artboard beside a live File, Chat, or Approval receipt).
   - **Bad**: Splitting 3 options into 5 identical island cards connected with filler arrows.
3. **Position = Meaning & Whole-Board-Aware Placement (Never Dedicated Brief Zones)**
   - **Good**: Use `placementIntent` (`{ anchorIds, relation, topic }`) on `desk_annotate` so artifacts land naturally beside their anchor cards in 0px²-overlap pockets (aligned to the board's real flow) and **update an existing artifact in-place** when the same topic/anchor already exists.
   - **Bad**: Dumping cards into a mechanical "dedicated brief zone", duplicating an existing explanation card, or forcing unrelated cards into uniform rows with fake arrows.
4. **Zero Expert Blind Spot & Zero Fake Data**
   - **Good**: Lead with everyday human language ("흐릿하던 버튼 테두리를 또렷하게", "트랙패드 활공 중 실수 스크롤 0%") and real before→after deltas. Visually show states with icons, arrows, and clean schematics instead of prose paragraphs.
   - **Bad**: Developer jargon as headlines (`Flow 114`, `CSS L1..17856: 0B`, `6.21:1`), fake `100%` bar charts, or inserting unrelated live cards just to show off components.
5. **Readable Opening Scale & Mandatory 2-Layer Self-Inspection (`desk_audit_visual`)**
   - **Good**: Frame at ~`75–100%` zoom inside the safe Desk viewport. **Before reporting any visual output to the user, run `desk_audit_visual`**: Layer A deterministically checks live DOM/SVG leaf geometry (0px² inner/outer overlap, zero clipping, `>=11px` font, no placeholders/HUD occlusion), and Layer B runs blind `gemini-decision-2` element-by-element critique (`E1..En`). Fix flagged elements and re-audit until it passes.
   - **Bad**: Zooming out to unreadable `50–60%` walls of text or reporting visual cards without passing `desk_audit_visual`.
6. **Shared Toolset, Opt-In Camera & Atomic Undo**
   - Group related mutations under ONE `undoGroupId` so `⌘Z` cleanly reverts everything.
   - Registering a `Storyline` NEVER hijacks the user's camera; it only offers `[흐름 따라가기 ▶]`.
   - Every magnetic connector MUST carry a concise 1–3 word real causal/deliverable label.

## Native `desk_*` Tool Reference (7 Tools)

| Tool | Bridge Endpoint | Purpose |
|---|---|---|
| `desk_inspect` | `GET /v1/desk/inspect` | Read sanitized open cards, Entity Frames, connectors, zoom, board topography, and contextual free pockets |
| `desk_arrange` | `POST /v1/desk/arrange` | Place/align real cards and create/group/fold/unfold `Entity Frame` sections (`undoGroupId`) |
| `desk_connect` | `POST /v1/desk/connect` | Create/update/remove labeled magnetic port connectors (`state`: `idle`/`active`/`done`/`blocked`) |
| `desk_annotate` | `POST /v1/desk/annotate` | Spawn or update-in-place (`placementIntent`, with post-placement auto-nudge skipping fullscreen) 1st-class `memo`, `highlight`, `arrow`, or shared visual widgets (`compare`, `chart` incl. `kpi`, `diagram` incl. `artboard`, `approval`) |
| `desk_audit_visual` | `POST /v1/desk/visual-audit` | Run mandatory 2-layer visual self-inspection (Layer A element + board-level geometry & 1-shot `repairSuggestions`, Layer B 6s foreground `gemini-decision-2` critique) before reporting visual outputs |
| `desk_choreograph` | `POST /v1/desk/choreograph` | Register an opt-in `Storyline` (`[{ targetId, targetKind, zoom: 'macro'|'meso'|'micro', caption }]`) without moving camera |
| `desk_resource_posture` | `GET /v1/resource-utilization` | Inspect host CPU/RAM/disk load posture before running heavy work |

## Part II Widget, Board Audit & Placement Notes

- **Widgets**: `chart` accepts `variant: "kpi"` (alias for `metrics`) with dynamic multi-line tile height; `compare:matrix` wraps long Korean column headers cleanly; 5+ rank linear diagrams fold into compact serpentine bands while multi-branch/`layered` stay layered; `approval` is P7-honest async and stamps `decidedAt` only after confirmation.
- **Board-Level `desk_audit_visual`**: Detects `connector_pill_collision`, `frame_header_overlap`, and zoom-invariant `card_misalignment` (`strictAlignment: true`), returning machine-readable 1-shot `repairSuggestions` (`resize_card`, `move_card`, `align_cards`). Live `gemini-decision-2` uses a 6s foreground timeout and auto-resolves Gemini keys from settings/`GEMINI_API_KEY`. Only when the person's decision model setting is 사용 does it send outside; while it is 끔 (also when never chosen) or 기록만 nothing is sent and the answer is `decision_mode_off`; the overlap and clipping check on this computer still runs.
- **Layout & Auto-Nudge**: Use `planStorylineSequenceLayout` (`row`, `grid`, `hub-and-spoke`, `compare-pair`) for multi-card stories. `desk_annotate` runs post-placement auto-nudge/resize for minor overflow or HUD graze while skipping fullscreen and human-locked cards.
- **CLI & VPC Routing**: `egdesk-desk-cli.mjs` supports `--vpc <vpc:id>` (`X-EGDesk-VPC-Id` broker routing) plus `vpc-status` and `vpc-receipts`.

## Chromeless Vector Artboard Example (`desk_annotate`)

```json
{
  "kind": "widget",
  "undoGroupId": "explain-flow",
  "geometry": { "x": 120, "y": 90, "width": 720, "height": 520 },
  "spec": {
    "widgetType": "diagram",
    "variant": "artboard",
    "title": "3단계 동작 도식",
    "badge": "반영 완료",
    "panels": [
      {
        "step": "1",
        "eyebrow": "평소 (비활성)",
        "title": "레일 숨김 · 캔버스 활공",
        "tone": "neutral",
        "svg": {
          "viewBox": "0 0 240 160",
          "children": [
            { "tag": "defs", "children": [
              { "tag": "marker", "attrs": { "id": "arrow", "refX": "6", "refY": "3", "markerWidth": "6", "markerHeight": "6", "orient": "auto" }, "children": [
                { "tag": "path", "attrs": { "d": "M0 0 L6 3 L0 6 Z", "fill": "var(--egd-on-surface-variant)" } }
              ] }
            ] },
            { "tag": "rect", "attrs": { "x": "30", "y": "20", "width": "140", "height": "120", "rx": "12", "fill": "var(--egd-surface-elevated)", "stroke": "var(--egd-on-surface-variant)", "stroke-width": "2.5" } },
            { "tag": "line", "attrs": { "x1": "170", "y1": "80", "x2": "226", "y2": "80", "stroke": "var(--egd-on-surface-variant)", "stroke-width": "3", "marker-end": "url(#arrow)" } }
          ]
        },
        "rules": [{ "key": "우측 레일", "value": "완전 숨김" }]
      }
    ],
    "footer": "오른쪽 카드를 클릭해 실제 동작을 체험해 보세요"
  }
}
```

## Quick MCP Setup

```bash
node apps/firefox-ui-demo/scripts/egdesk-desk-cli.mjs setup --agent all
```
