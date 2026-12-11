# EG-Desk Visual Brief System v5.6 - Antigravity & Claude Code Guide

Enable **Antigravity** and **Claude Code** (or any local CLI/MCP agent) to express explanations as rich, interactive **EG-Desk Visual Briefs** rendered directly inside your running EG-Desk Canvas or Viewport Side-Dock instead of walls of plain chat text.

> **Auto-Brief Threshold Philosophy (owner 2026-12-12)**: Keep simple answers (`<= 3 lines`) quietly in Chat to avoid noisy popups. Whenever an explanation involves comparisons, architectures, causal flows, or multiple files/cards, the agent should proactively present an interactive Visual Brief on the Canvas and leave only a concise 1-line pointer in Chat.

---

## 1. Quick Setup (1 Minute)

### Claude Code (MCP Stdio Server)
Run once from your shell (replace `<REPO>` with your EG-Desk checkout path):
```bash
node <REPO>/apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent claude-code
```
This prints the exact `claude mcp add egdesk-brief ...` command and `.mcp.json` snippet pointing to `apps/firefox-ui-demo/helper/egdesk-brief-mcp-stdio.mjs`.

Optional snippet for your project's `CLAUDE.md`:
> When explaining an architecture, multi-file refactor, diff, trade-off decision, root-cause analysis, or multi-step walkthrough, prefer presenting an **EG-Desk Visual Brief** via `egdesk_present_brief` (call `egdesk_brief_templates` first if you need block examples).

### Antigravity (MCP Config + Skill)
Print the exact `mcp_config.json` entry:
```bash
node <REPO>/apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent antigravity
```
Add the printed `egdesk-brief` entry into `~/.gemini/antigravity/mcp_config.json`.

### Zero-Friction CLI (No MCP Required)
Any agent or script with shell access can also send briefs immediately:
```bash
# Check EG-Desk bridge health & capability
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs health

# Send a starter template pinned to the Side-Dock
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs present --template architecture-explainer --pin

# Pipe custom JSON from stdin
cat my-brief.json | node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs present --stdin --source claude-code

# Or convert structured Markdown directly into rich visual blocks (Hero, SVG Flow, Diff, Matrix, Callouts, Checklists)
cat explanation.md | node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs present --md-stdin --source antigravity --pin

# Print copy-paste MCP config + ready-to-save Antigravity SKILL.md / CLAUDE.md block
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent all --skill

# Inspect open EG-Desk board & cards metadata (for Spotlight & Flow cardRef linking)
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs context

# Safe config/skill installer (dry-run by default; writes ONLY with --apply --out <path>)
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --install --agent antigravity
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --install --skill --apply --out ./egdesk-visual-brief-SKILL.md

# Validate offline without EG-Desk running
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs present --file my-brief.json --dry-run
```
Set `EGDESK_BRIDGE_PORT` (or pass `--port <port>`) if running an isolated EG-Desk instance on a non-default port.

---

## 2. MCP Tools (`egdesk-brief` - 8 Tools)

Server: `apps/firefox-ui-demo/helper/egdesk-brief-mcp-stdio.mjs` (schema v2, 16 visual blocks including `approval-receipt`, 9 starter templates).

| Tool | Purpose |
|---|---|
| `egdesk_present_brief` | Validate and push a rich Visual Brief live into EG-Desk (`blocks[]` or `markdown` shorthand; `displayMode: "auto" \| "side-dock" \| "canvas" \| "focus" \| "spatial-canvas"`; `dryRun: true` validates offline). |
| `egdesk_update_brief` | Progressively update an existing Visual Brief in place by `id` (`title`, `blocks`, `appendBlocks`, `steps`, `displayMode`, `markdown`) via SSE `brief.updated`, preserving canvas origin and user-dragged spatial card coordinates. |
| `egdesk_canvas_context` | Read sanitized active board title + open cards metadata (`cardId`, `kind`, `title`, `host`, `pinned`) to link Spotlight / Flow nodes to real Desk cards. |
| `egdesk_brief_templates` | Inspect schema limits, all 16 visual block types, layouts, and 9 ready-to-use templates including `spatial-flow-walkthrough` (works offline). |
| `egdesk_brief_list` | List recently presented Visual Briefs stored in EG-Desk. |
| `egdesk_brief_get` | Fetch a full brief by `id` (or omit `id` for `latest`), including 2-way `decisionSummary` (checklist feedback), `approvalSummary` (1-click approval receipts), and user Post-it notes (`userNotes`, `userNotesCount`). |
| `egdesk_brief_dismiss` | Dismiss/remove a brief by `id`. |
| `egdesk_resource_utilization` | Strictly read-only live resource-utilization posture (`physicalLoad`, `expiryPressure`, `depletionRisk`, `initiative`, `suggestedConcurrency`, `shouldConserve`, `shouldHarvestExpiring`, `koreanInsight`, `backlog`, `quotas`, plus optional `includeBriefSummary: true`) for continuous agent self-regulation without paid-credit waste. Never returns secrets, emails, or raw text. |

---

## 3. Localhost Bridge HTTP + SSE API

All endpoints are **loopback-only** (`127.0.0.1` / `localhost` / `[::1]`) and guarded by `guardBridgeRequest`. Enabled by default (`EGDESK_VISUAL_BRIEF`; opt out with `EGDESK_VISUAL_BRIEF=off`).

| Method & Path | Description |
|---|---|
| `POST /v1/brief/present` | Validate, persist (`<dataDir>/briefs/visual-briefs.json`, bounded to 40 briefs), and broadcast SSE `brief.presented`. |
| `GET /v1/brief/latest` | Return the newest brief (`?includeHistory=1` also returns compact history). |
| `GET /v1/brief/list` | Return brief summaries (`?limit=20`, `?full=1`). |
| `GET /v1/brief/templates` | Return schema metadata and 9 starter templates (including `spatial-flow-walkthrough`). |
| `GET /v1/brief/context` | Return sanitized open board + cards metadata (`board.{id,title}`, `cards[].{cardId,kind,title,host,pinned}`; zero file bodies or secrets). |
| `GET /v1/brief/:id` | Fetch one brief by ID (includes 2-way `decisionSummary` and `approvalSummary` when checklist or approval-receipt items exist). |
| `POST /v1/brief/:id/update` | Update an existing brief in place (`title`, `blocks`, `appendBlocks`, `steps`, `markdown`) and broadcast SSE `brief.updated`. |
| `POST /v1/brief/:id/checklist` | Persist interactive checklist item status (`{ blockId, itemIndex, status }`) and broadcast SSE `brief.checklist.updated`. |
| `POST /v1/brief/:id/approval` | Persist 1st-person approval receipt decision (`{ blockId, decision: 'approved' \| 'cancelled' }`, returns `409 ALREADY_DECIDED` on post-decision flip) and broadcast SSE `brief.approval.updated`. |
| `POST /v1/brief/:id/note` | Upsert an inline user node note, append a new warm Post-it memo card (`user-note-*`), or remove a user memo card and broadcast SSE `brief.note.updated`. |
| `DELETE /v1/brief/:id` | Dismiss brief (CLI/MCP) and broadcast SSE `brief.dismissed`. |
| `POST /v1/brief/:id/dismiss` | Dismiss brief (Firefox overlay; preserves pinned CORS `OPTIONS` contract). |
| `GET /v1/resource-utilization` | Return live host telemetry (including macOS `vm_stat` active memory), merged engine/local quotas, continuous posture evaluation, and read-only ontology resource projection. |
| `GET /v1/resource-utilization/brief` | Return a ready-to-present Visual Brief summarizing current machine & quota posture. |
| `GET/POST/DELETE /v1/resource-utilization/quotas[/:id]` | List, upsert, or remove user-managed expiring subscription reset windows (persisted with `0600` permissions; also editable in Settings `계정` -> `할당량 초기화 일정`). Paid credits are always protected (`isPaidCredit: true`, never harvested). |

---

## 4. The 16 Composable Visual Design Blocks

Every block is validated by `EGDeskBriefSchema.sys.mjs` and rendered by `EGDeskBriefRenderer.sys.mjs` using **strict DOM/SVG APIs only (`createElement`, `createElementNS`, `textContent`; zero `innerHTML` and zero raw CSS color strings)**.

1. **`hero`** - Editorial headline banner (`eyebrow`, `headline`, `lead`, `tone`, `badges[]`).
2. **`metrics`** - 1-6 KPI/stat cards (`label`, `value`, `unit`, `delta`, `trend: up|down|flat`, `tone`, `caption`).
3. **`flow`** - Auto-laid-out SVG node-edge architecture/pipeline diagram (`direction: horizontal|vertical`, `nodes[]` with `kind`, optional `group` swimlane bands, and clickable `cardRef` / `spotlightCardId` links to live Desk cards, plus `edges[]` with `style: solid|dashed`).
4. **`sequence`** - Auto-laid-out SVG sequence diagram for agent/API/client-server interactions (`actors[]`, `messages: [{ from, to, label, style: solid|dashed, tone? }]`). Also auto-parsed from ```` ```sequence ```` or `A ->> B: msg` Markdown!
5. **`layers`** - Stacked architecture layer bands (`layers: [{ name, tone?, badge?, caption?, items: [{ label, detail?, tone?, cardRef? }] }]`).
6. **`tabs`** - Accessible multi-view tabbed panels (`tabs: [{ id?, label, badge?, summary?, items?, code?, cardRef? }]`) with isolated `ArrowLeft`/`ArrowRight` keyboard navigation.
7. **`actions`** - Interactive follow-up action buttons (`items: [{ label, detail?, tone?, type: 'open-file'|'open-url'|'spotlight-card'|'ask-chat'|'focus-split', path?, line?, url?, target?, prompt?, primary?, secondary? }]`).
8. **`compare`** - 2-column comparison (`mode: before-after|side-by-side|pros-cons`, `left`, `right` with `heading`, `badge`, `summary`, `points[]`, optional `code`, plus bottom `verdict`).
9. **`code`** - Code or diff snippet (`filename`, `language`, `kind: snippet|diff`, `content` or `lines[]`, `highlightLines[]`, 1-click Copy button, automatic `+`/`-`/`@@` diff styling).
10. **`checklist`** - Persistent interactive action checklist with progress counter (`items: [{ label, detail, status: done|in-progress|todo|blocked|warn, owner, spotlightCardId }]`) **OR** Decision Matrix (`variant: 'matrix'`, `columns[]`, `rows: [{ label, recommended, cells }]`).
11. **`callout`** - Semantic callout box (`tone: info|tip|success|warning|danger`, `title`, `body`, `bullets[]`).
12. **`spotlight`** - Live Canvas Card linker (`targets: [{ label, cardId?, cardType?, titleMatch?, urlMatch?, canvasRect?, annotationSetId?, note? }]`) with smooth camera glide + on-site highlight ring + 1-click **Jump-Back (`원래 시점`)**.
13. **`bar-chart`** - Horizontal SVG bar/proportion comparison chart (`subtitle`, `unit`, `max`, `items: [{ label, value, valueText?, tone, caption? }]`).
14. **`timeline`** - Chronological milestone trail (`items: [{ time?, title, detail?, status: done|active|upcoming|warn, badge?, cardRef? }]`).
15. **`quadrant`** - Auto-laid-out 2x2 SVG Quadrant/Matrix plot (`xAxis: { low, high }`, `yAxis: { low, high }`, `quadrants: [tl, tr, bl, br]`, `points: [{ id?, label, x, y, tone?, detail?, cardRef? }]`) with clickable cardRef points.
16. **`approval-receipt`** - Philosophy #6 1st-person plain-language 1-click approval receipt (`actionType`, `headline`, `targetLabel`, `previewLines[]`, `consequence`, `status: pending|approved|cancelled`; rejects raw dev jargon/tokens; warm danger tint while pending, calm green on approved, muted gray on cancelled).

See also the ready-to-install agent skill at [`docs/skills/egdesk-visual-brief/SKILL.md`](./skills/egdesk-visual-brief/SKILL.md).

### Header Controls, Layouts, Dense-Brief TOC & Guided Tour
- **Copy as Markdown (`마크다운 복사`)**: Serializes any Visual Brief back to clean GFM via `briefToMarkdown()`.
- **Dense-Brief Usability**: Briefs with 4+ blocks automatically display a Jump-to-Section TOC chip strip (`.egd-vbrief-toc`) and quiet per-block collapse toggles (`aria-expanded`).
- **Layouts**: `story` (vertical narrative), `compare` (2-column emphasis), `flow-detail` (diagram + detail).
- **Display Modes**: `auto`, `side-dock` (pins into EG-Desk Viewport Side-Dock at 1x scale), `canvas` (single Canvas card), `focus` (Focus Mode presenter), `spatial-canvas` (mounts Mode A Shell and auto-expands Mode B Spatial Canvas Body).
- **Guided Canvas Tour (`투어 시작 · N단계`)**: Automatically appears whenever a brief links 2+ Desk cards (`spotlight` targets or `cardRef` on `flow`, `sequence`, `layers`, `tabs`, `timeline`, `quadrant`), gliding cleanly across each card with floating on-site callouts.

---

## 5. Unified Spatial Brief (Mode B Canvas Body <-> Mode A Shell) & Spatial Flow Choreography

Every Visual Brief shares a single source of truth across two synchronized views:

- **Mode B (Spatial Canvas Body)**: Projects the brief's blocks into real interactive, draggable spatial node cards inside an enclosing Group Frame on the infinite Canvas (placed beside open cards with zero overlap), connected by directional SVG narrative/flow arrows with pill labels and dashed live Canvas reference arrows (`card-ref`) pointing directly to matching open Desk cards.
- **Mode A (Shell View)**: Renders the same brief inside the Viewport Side-Dock (or single Canvas card) with section TOC, step controls, checklist progress, and copy/export actions.

### Presenting & Updating in Spatial Canvas (`displayMode: "spatial-canvas"`)
Pass `displayMode: "spatial-canvas"` to `egdesk_present_brief` to mount the Shell and expand the Spatial Canvas Body immediately:
```json
{
  "title": "API Gateway & Live Telemetry Architecture",
  "displayMode": "spatial-canvas",
  "blocks": [
    { "id": "b-hero", "type": "hero", "headline": "Request Pipeline", "lead": "Live connected spatial cards." },
    { "id": "b-flow", "type": "flow", "title": "Pipeline", "nodes": [
      { "id": "n-client", "label": "Client", "kind": "start", "cardRef": { "label": "Live Browser", "cardType": "browser" } },
      { "id": "n-api", "label": "API Server", "kind": "process" }
    ], "edges": [
      { "from": "n-client", "to": "n-api", "label": "API Call" }
    ] }
  ]
}
```
When streaming progressive changes via `egdesk_update_brief` (`POST /v1/brief/:id/update`), the Spatial Canvas updates in place while preserving the frame's initial canvas anchor (`originX`/`originY`), user-dragged node positions, active step highlight, and 2-way checklist state.

### Single-Source Toggle (`캔버스에 펼치기` <-> `⤡`) & Mode B Side-Dock Auto-Dedup
- Click **`캔버스에 펼치기`** in the Mode A Shell header to expand any existing brief into Mode B Spatial Canvas cards without duplicating state.
- **Mode B Auto-Dedup of Side-Dock (`setTabHidden`)**: When presenting with `displayMode: "spatial-canvas"` (or expanding into Mode B on the Canvas), EG-Desk calls `setTabHidden` on the Visual Brief Side-Dock tab so the duplicate brief tab is hidden in both Tabs (`tabs`) and Stack (`stack`) modes while expanded on the Canvas. If other Side-Dock tabs exist (e.g., Chat or Files), they remain focused without stealing active tab focus; if no other tabs exist, the Side-Dock collapses cleanly.
- Click **`⤡`** (`브리프를 카드로 접기`) in the Spatial Canvas Group Frame header (or **`카드로 접기`** in the Shell header) to collapse the Spatial Canvas back to the Shell with zero orphaned DOM/SVG nodes and restore the Visual Brief tab in Side-Dock cleanly (`setTabHidden(..., false)`).
- Advancing steps in the Shell highlights and glides the camera to the corresponding spatial node card; toggling a checklist item in either view persists via `POST /v1/brief/:id/checklist` and syncs across both views.

### Physical-World Spatial Canvas Interactions (`▶`, `+`, `↺`, `⤡`, `○` Ports & Drag-to-Chat)
Spatial Canvas follows EG-Desk's **1-gesture physical affordance** model (`1동작=1액션`): zero ERP text button rows on cards and zero mid-drag keyboard modifier combinations.

- **Minimal Icon Group Frame Header (`▶`, `+`, `↺`, `⤡`)**:
  - **`▶`** (`공간 흐름 투어 시작` / 종료): Launches the built-in semantic-zoom guided tour directly over the spatial nodes and linked live Desk cards. The Tour HUD mounts outside the world transform (`이전` / `다음` / `종료`, keyboard `ArrowLeft` / `ArrowRight` / `Escape`) with active node highlight, dimmed inactive nodes, and smooth parabolic zoom arcs.
  - **`+`** (`새 사용자 메모 카드 추가`): Spawns a warm Post-it memo card (`내 메모`) directly inside the Spatial Brief. Click to edit inline (`⌘/Ctrl+Enter` save, `Esc` cancel), delete with `×`, or drag freely. Notes persist via `POST /v1/brief/:id/note` and are returned in `egdesk_brief_get` (`userNotes`, `userNotesCount`).
  - **`↺`** (`카드 배치를 기본 격자로 정렬`): Appears after manual node dragging so users can snap nodes back to the default grid in one click.
  - **`⤡`** (`브리프를 카드로 접기`): Collapses Mode B back into the Mode A Shell cleanly.
- **Whole-Board Frame Drag**: Drag the Spatial Brief Group Frame header to move the entire spatial board (enclosing frame, all projected node cards, SVG narrative/flow edges, and live `card-ref` connectors) as one cohesive unit while keeping relative node layouts and user-dragged positions intact across `egdesk_update_brief` updates.
- **Bidirectional `○` Edge Connector Ports**: Every spatial node card exposes quiet `○` connector port dots on both its left and right edges. Drag directly from either `○` dot onto any open Canvas Desk card to attach a live `card-ref` arrow. Attached links persist across live brief updates, re-route automatically as cards move, and deduplicate overlapping multi-edge target labels into a single pill per bundle.
- **Universal Drag-to-Chat Handoff**: Drag the Spatial Brief frame, any spatial node card, or any open Canvas card (Browser, File with active filename prefill, Memo, Terminal) directly onto a Canvas Chat card or Side-Dock Chat. For Spatial Briefs, EG-Desk composes a concise Korean prompt (`buildSpatialBriefChatPrompt`, `<= 1200` chars) redacted through the shared `EGDeskTextSanitizer.sys.mjs` sanitizer (PII/secrets/URLs/file paths), bundling the brief title, summary, checklist status, and all user Post-it notes for immediate co-creation.

### Continuous Self-Regulation (`egdesk_resource_utilization`)
Call `egdesk_resource_utilization` before spawning parallel subagents or background sweeps:
- Check `shouldConserve` and `suggestedConcurrency` to throttle gracefully when host CPU/active memory is under pressure or the user is actively interacting in the foreground.
- Check `shouldHarvestExpiring` and `expiryPressure` to prioritize safe, high-value background work before a **perishable subscription window** resets.
- **Zero Paid-Credit Harvest**: Pay-as-you-go API credits are automatically protected (`isPaidCredit: true`, `perishable: false`) and never trigger expiry harvesting. Users can record subscription reset schedules in Settings `계정` -> `할당량 초기화 일정`.
- Pass `{ "includeBriefSummary": true }` when you also want a compact summary of the current resource-utilization Visual Brief.

### Spatial Flow Choreography & `spatial-flow-walkthrough` Template
Add optional spatial zoom metadata to `steps[]`, `flow.nodes[]`, or `cardRef` targets to guide smooth parabolic camera arcs across zoom levels:

| Field | Values / Format | Purpose |
|---|---|---|
| `level` | `"desk" \| "board" \| "entity" \| "card" \| "detail"` | Declares the semantic zoom tier and renders the spatial hierarchy breadcrumb chip. |
| `parentRef` | `string` (e.g. `"전체 보기"`, `"서버 그룹"`) | Shows the parent container context in the breadcrumb trail. |
| `zoomHint` | `number` (e.g. `0.28` for desk, `0.72` for entity, `1.0` for card, `1.25` for detail) | Guides target camera zoom scale along the parabolic arc. |

Inspect or present the 9th built-in showcase template **`spatial-flow-walkthrough`** for a complete Desk Overview -> Entity Group -> Target Card -> Detail inspection example:
```bash
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs present --template spatial-flow-walkthrough --pin
```
