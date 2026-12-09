# EG-Desk Visual Brief System v2 - Antigravity & Claude Code Guide

Enable **Antigravity** and **Claude Code** (or any local CLI/MCP agent) to express explanations as rich, interactive **EG-Desk Visual Briefs** rendered directly inside your running EG-Desk Canvas or Viewport Side-Dock instead of walls of plain chat text.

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

## 2. MCP Tools (`egdesk-brief`)

| Tool | Purpose |
|---|---|
| `egdesk_present_brief` | Validate and push a rich Visual Brief live into EG-Desk (`blocks[]` or `markdown` shorthand; `dryRun: true` validates offline). |
| `egdesk_update_brief` | Progressively update an existing Visual Brief in place by `id` (`title`, `blocks`, `appendBlocks`, `steps`, `markdown`) via SSE `brief.updated`. |
| `egdesk_canvas_context` | Read sanitized active board title + open cards metadata (`cardId`, `kind`, `title`, `host`, `pinned`) to link Spotlight / Flow nodes to real Desk cards. |
| `egdesk_brief_templates` | Inspect schema limits, all 15 visual block types, layouts, and 7 ready-to-use templates (works offline). |
| `egdesk_brief_list` | List recently presented Visual Briefs stored in EG-Desk. |
| `egdesk_brief_get` | Fetch a full brief by `id` (or omit `id` for `latest`), including a computed 2-way `decisionSummary` for checklist feedback. |
| `egdesk_brief_dismiss` | Dismiss/remove a brief by `id`. |

---

## 3. Localhost Bridge HTTP + SSE API

All endpoints are **loopback-only** (`127.0.0.1` / `localhost` / `[::1]`) and guarded by `guardBridgeRequest`. Enabled by default (`EGDESK_VISUAL_BRIEF`; opt out with `EGDESK_VISUAL_BRIEF=off`).

| Method & Path | Description |
|---|---|
| `POST /v1/brief/present` | Validate, persist (`<dataDir>/briefs/visual-briefs.json`, bounded to 40 briefs), and broadcast SSE `brief.presented`. |
| `GET /v1/brief/latest` | Return the newest brief (`?includeHistory=1` also returns compact history). |
| `GET /v1/brief/list` | Return brief summaries (`?limit=20`, `?full=1`). |
| `GET /v1/brief/templates` | Return schema metadata and 7 starter templates. |
| `GET /v1/brief/context` | Return sanitized open board + cards metadata (`board.{id,title}`, `cards[].{cardId,kind,title,host,pinned}`; zero file bodies or secrets). |
| `GET /v1/brief/:id` | Fetch one brief by ID (includes 2-way `decisionSummary` when checklist items exist). |
| `POST /v1/brief/:id/update` | Update an existing brief in place (`title`, `blocks`, `appendBlocks`, `steps`, `markdown`) and broadcast SSE `brief.updated`. |
| `POST /v1/brief/:id/checklist` | Persist interactive checklist item status (`{ blockId, itemIndex, status }`) and broadcast SSE `brief.checklist.updated`. |
| `DELETE /v1/brief/:id` | Dismiss brief (CLI/MCP) and broadcast SSE `brief.dismissed`. |
| `POST /v1/brief/:id/dismiss` | Dismiss brief (Firefox overlay; preserves pinned CORS `OPTIONS` contract). |

---

## 4. The 15 Composable Visual Design Blocks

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

See also the ready-to-install agent skill at [`docs/skills/egdesk-visual-brief/SKILL.md`](./skills/egdesk-visual-brief/SKILL.md).

### Header Controls, Layouts, Dense-Brief TOC & Guided Tour
- **Copy as Markdown (`마크다운 복사`)**: Serializes any Visual Brief back to clean GFM via `briefToMarkdown()`.
- **Dense-Brief Usability**: Briefs with 4+ blocks automatically display a Jump-to-Section TOC chip strip (`.egd-vbrief-toc`) and quiet per-block collapse toggles (`aria-expanded`).
- **Layouts**: `story` (vertical narrative), `compare` (2-column emphasis), `flow-detail` (diagram + detail).
- **Display Modes**: `auto`, `side-dock` (pins into EG-Desk Viewport Side-Dock at 1x scale), `canvas`.
- **Guided Canvas Tour (`투어 시작 · N단계`)**: Automatically appears whenever a brief links 2+ Desk cards (`spotlight` targets or `cardRef` on `flow`, `sequence`, `layers`, `tabs`, `timeline`, `quadrant`), gliding cleanly across each card with floating on-site callouts.
