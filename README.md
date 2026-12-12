# EG-DESK

EG-DESK runs natively on **Firefox Shell** (`apps/firefox-ui-demo/`): Firefox provides the real Gecko browser surface (popups, IME, DevTools, WebRTC, file dialogs, extensions, profiles), while EG-DESK overlays a Physical-World 2D Spatial Canvas, Dual Chat Side Space, Obsidian-style Visual Ontology Graph, Continuous Resource Utilization engine, and an 8-tool MCP Visual Brief bridge directly into Firefox chrome.

The old Electron/Vite app under `src/` (including `src/CODEBASE_STRUCTURE.md`) is preserved strictly as a **historical legacy POC** and is no longer the active implementation path.

## Start Here (Documentation Entry Points)

| Entry Point | Purpose |
|---|---|
| [`apps/firefox-ui-demo/docs/README.md`](./apps/firefox-ui-demo/docs/README.md) | **Active Firefox Shell Documentation Hub**: structured map of current specs, agent/MCP guides, runtime contracts, test-pinned guardrails, and historical archives. |
| [`apps/firefox-ui-demo/README.md`](./apps/firefox-ui-demo/README.md) | Firefox Shell architecture overview, installation, pinned Node `v24.22.1`, macOS Enterprise Policy (`DisableAppUpdate=1`), CSS freeze zone, and hygiene gates. |
| [`apps/firefox-ui-demo/docs/EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md`](./apps/firefox-ui-demo/docs/EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md) | **Visual Brief v5.6 & 8-Tool MCP Stdio Guide**: external agent integration (`egdesk-brief-mcp-stdio.mjs`), 16 XSS-safe blocks (incl. 1st-person `approval-receipt`), 9 templates (`spatial-flow-walkthrough`), and [`SKILL.md`](./apps/firefox-ui-demo/docs/skills/egdesk-visual-brief/SKILL.md). |
| [`docs/README.md`](./docs/README.md) | Korean product documentation entry, Atlas manual, technical contracts, and design synthesis. |
| [`docs/codex/project-context.md`](./docs/codex/project-context.md) | Contributor & AI agent project context: source precedence, governance, build/test commands, and repo boundaries. |
| [`ontology/index.md`](./ontology/index.md) | Preserved ontology seed and cross-links to the shipped Visual Ontology Graph and resource constellation. |

## Current Shipped Architecture (`2026-12-12`)

Active product development lives exclusively in [`apps/firefox-ui-demo/`](./apps/firefox-ui-demo/README.md) (certified `1,077` JS test files / `15,127 PASS`, `3` Rust crates / `115 PASS`, zero warnings, and Flows 17-37 real Headless Gecko + Blind Visual Audits):

- **Physical-World Spatial Canvas UX** ([Anti-Slop IA Contract](./apps/firefox-ui-demo/docs/design/EGDESK_ANTI_SLOP_IA_CONTRACT.md)): `1동작=1액션` Drag-to-Snap (top-edge 1.0x Focus Mode, Side-Dock pin, 44px outer edge-pan), minimal icon Spatial Brief header (`▶`, `+`, `↺`, `⤡`) with zero ERP text button bars, warm Post-it memos (OS-aware `⌘/Ctrl+Enter`), bidirectional `○` edge ports, Universal Drag-to-Chat (active File filename prefill + safe fixed Side-Dock drop target), 50/50 Focus Split with centered Focus Capsule, delimiter-aware `<wbr>` minimized desktop tiles, and KakaoTalk-style Side Space (`tabs` | `stack`).
- **Flagship Visual Ontology Graph & Live Agent Wiki** ([Spatial Ontology & Entity Frames](./apps/firefox-ui-demo/docs/design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) · [Agent llm-wiki Design](./apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md)): visual-first SVG constellation (**`그래프 | 목록 | 실물 · 시간축 | 기억`**), live macOS `vm_stat` machine + expiring subscription quota nodes (`GET /ontology/graph?includeResources=1`), Entity Frames (`캔버스에 묶기`) with bidirectional active-node sync, 1-click Merge + Undo, and SQLite WAL Agent Wiki (`W0-W5`, bounded 16-store LRU pool, Read-Time Live ACL re-verification, Ownership-Based Forget, technical-secret 0-byte gate, plus Rust `code-map`).
- **Semantic Metaphor Zoom & Privacy-First Keycast HUD** ([Semantic Zoom](./apps/firefox-ui-demo/docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md) · [Input Keycast HUD](./apps/firefox-ui-demo/docs/design/EGDESK_INPUT_KEYCAST_HUD.md)): Macro/Meso/Micro zoom (`macroEnter: 0.55`, `microEnter: 1.15`, `[펼쳐두기]` Pin-Open), persistent `conceptLinks` with inter-row gutter SVG Flow Edges, bidirectional Visual Graph dblclick jump, and opt-in edge Input Keycast HUD (`키 입력 표시`, default OFF, 0-echo on passwords/Shadow DOM).
- **Continuous Resource Utilization** ([Resource Utilization Theory](./apps/firefox-ui-demo/docs/design/EGDESK_RESOURCE_UTILIZATION_THEORY.md)): real-corpus calibrated self-regulation (`helper/resource-utilization.mjs`, Phases R1-R5, 73/73 replay pass), macOS `vm_stat` active memory telemetry, local `0600` expiring quota reset schedules editable in Settings (`계정` -> `할당량 초기화 일정`), Zero Paid-Credit Harvest, No Busywork Rule, and surplus sandbox lint planning.
- **8-Tool External Agent MCP Stdio (Visual Brief v5.6)** ([Agent Guide](./apps/firefox-ui-demo/docs/EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md)): loopback HTTP + SSE bridge connecting Antigravity, Claude Code, and local CLI agents (`egdesk_present_brief`, `egdesk_update_brief`, `egdesk_canvas_context`, `egdesk_brief_templates`, `egdesk_brief_list`, `egdesk_brief_get`, `egdesk_brief_dismiss`, `egdesk_resource_utilization`) across Mode B (`spatial-canvas`) <-> Mode A (Side-Dock/card shell) with `setTabHidden` auto-dedup and 1st-person `approval-receipt`.
- **POV / Time-Serial Harness & Interleaved Video QA** ([POV Harness](./apps/firefox-ui-demo/docs/design/EGDESK_POV_TIMESERIAL_HARNESS.md) · [Chaos Video QA](./apps/firefox-ui-demo/docs/design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md)): 7 deterministic time-serial primitives (`Horizon_k`, Action-Transition Probes, Epoch Clocks, Invariant Ledger, Blast-Radius Sandbox) and independent zero-code-context Blind Visual Audits across Flows 17-37.

The legacy Electron/Vite app in `src/` remains historical reference material for early canvas/OSR and IPC experiments; do not add new product features there.

## Repository Structure

```text
EG-Desk-Dev-Space/
├── apps/
│   └── firefox-ui-demo/              # Active Firefox Shell implementation
│       ├── README.md                 # App overview, install, and ops contracts
│       ├── docs/                     # Authoritative docs hub (docs/README.md)
│       │   ├── design/               # Canonical IA, Ontology, Resource Utilization, UI/UX specs
│       │   ├── skills/               # Installable agent skills (egdesk-visual-brief/SKILL.md)
│       │   └── decision-loop/        # Decision-loop ledger and round reports
│       ├── overlay/
│       │   ├── JS/                   # Firefox chrome runtime entrypoints
│       │   ├── CSS/                  # Surface styles (L1..L17856 freeze zone + VIRTUAL layer)
│       │   └── resources/            # Pure ES modules (.sys.mjs / surface/*.mjs) & vendor assets
│       ├── helper/                   # Localhost bridge, 8-tool MCP stdio, SQLite ontology, resource engine
│       ├── helper-rust/              # Rust helper modules
│       └── scripts/                  # Installers, pinned Node bootstrap, CLI, and node:test suites
├── ontology/                         # Preserved ontology Markdown seed & contracts (ontology/index.md)
├── docs/                             # Product docs hub (docs/README.md), Codex context, whitepapers
├── ideas/                            # Confirmed Atlas, technical contracts, strategy, and roadmap
├── src/                              # Historical legacy Electron/Vite POC (not active)
├── references/                       # Local external library checkouts (ignored)
├── outputs/                          # Local generated artifacts (ignored)
├── .claude/                          # Historical Claude-style swarm/workflow material
└── AGENTS.md                         # Main agent profile and active doc pointers
```

## Quick Start (Active Firefox Shell)

Bootstrap the pinned project Node runtime (`v24.22.1`, isolated under `apps/firefox-ui-demo/.tmp/node-runtime/`):

```bash
cd apps/firefox-ui-demo
node scripts/install-egdesk-node.mjs
```

Run the local bridge server:

```bash
apps/firefox-ui-demo/scripts/run-codex-bridge.sh
```

Install/sync the Firefox overlay:

```bash
cd apps/firefox-ui-demo/scripts
./install.sh
```

Configure Visual Brief v5.6 MCP for external agents (Claude Code / Antigravity):

```bash
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent claude-code
node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent antigravity --skill
```

See [`apps/firefox-ui-demo/README.md`](./apps/firefox-ui-demo/README.md) for Windows instructions, macOS `DisableAppUpdate=1` setup, deterministic `--test-concurrency=2` test runs, CSS freeze gates, and hygiene verification.

## Historical Legacy Electron/Vite POC (`src/`)

Preserved strictly for historical reference (do not extend for active EG-Desk features):

```bash
npm install
npm run dev
npm run dev:full
npm run build
npm run typecheck
```

Treat `src/` and [`src/CODEBASE_STRUCTURE.md`](./src/CODEBASE_STRUCTURE.md) as legacy unless a task explicitly targets historical Electron/Vite code.

## Local Artifacts

The repository has local-only material that should stay out of commits:

- `references/`: local external library checkouts
- `outputs/`: generated spreadsheets, screenshots, cleanup archives
- `node_modules/`, nested `node_modules/`, Rust `target/`
- browser profiles, MCP state, screenshots, `.bak.*` files

## Project Notes

```text
apps/firefox-ui-demo/ = active Firefox Shell implementation (start at apps/firefox-ui-demo/docs/README.md)
src/                  = historical legacy Electron/Vite POC
```

Last updated: 2026-12-13

## License

EG-Desk is licensed under the [Mozilla Public License 2.0](./LICENSE).
Third-party code vendored under `apps/firefox-ui-demo/overlay/resources/vendor/` keeps its own license (see the `LICENSE` file in each folder).
