# EG-DESK

EG-DESK runs natively on **Firefox Shell** (`apps/firefox-ui-demo/`): Firefox provides the real Gecko browser surface (popups, IME, DevTools, WebRTC, file dialogs, extensions, profiles), while EG-DESK overlays a Physical-World 2D Spatial Canvas, Dual Chat Side Space, Obsidian-style Visual Ontology Graph, Continuous Resource Utilization engine, and an 8-tool MCP Visual Brief bridge directly into Firefox chrome.

The old Electron/Vite app under `src/` (including `src/CODEBASE_STRUCTURE.md`) is preserved strictly as a **historical legacy POC** and is no longer the active implementation path.

## 2026-12-27 · Explore a device across time

Open the [interactive ontology reader](./apps/firefox-ui-demo/docs/ONTOLOGY_SQLITE_STORAGE.md#development-wiki-reader) to see which virtual layers sit on a physical device. Pick a layer, move along the timeline and open its evidence. Same-name layers have separate places. The reader follows an object between observations only when a recorded relation supports the connection.

**Try the comparison offline.** From the repository root, use Node.js 24.22.1 to create a standalone HTML file with sample data.

```sh
out="$(mktemp -d)"
node apps/firefox-ui-demo/scripts/egdesk-ontology-reader-export.mjs --demo-plan "$out/plan.html"
printf '%s\n' "$out/plan.html"
```

Open the printed file in Firefox. Choose **포개기** (overlay) to compare the plan against the measurement. Select each virtual layer to see which one matches a measurement and which one lacks evidence. Use **Esc** to step back. The example needs no account, API key or profile.

- Use `--demo` for the timeline walkthrough. On macOS, `--this-mac` creates a single observation from the model code and OS version. Choose a fresh output path each time. Keep device exports private.
- The [development wiki](./plugins/egdesk-dev-wiki/README.md) connects repository guidance to Claude Code, Codex and Antigravity. Its local reader distinguishes a prepared message, a confirmed receipt and a later recorded action. Hook setup varies by provider.
- The [side chat design](./apps/firefox-ui-demo/docs/design/EGDESK_SIDE_AGENT_CHAT.md) explains how an agent's conversation relates to work on the desk. For the reasoning behind earlier choices, see the [design history](./docs/references/design-synthesis/egdesk-design-history.md).

## Start Here (Documentation Entry Points)

| Entry Point | Purpose |
|---|---|
| [`apps/firefox-ui-demo/docs/README.md`](./apps/firefox-ui-demo/docs/README.md) | **Active Firefox Shell Documentation Hub**: structured map of current specs, agent/MCP guides, runtime contracts, test-pinned guardrails, and historical archives. |
| [`apps/firefox-ui-demo/README.md`](./apps/firefox-ui-demo/README.md) | Firefox Shell architecture overview, installation, pinned Node `v24.22.1`, macOS Enterprise Policy (`DisableAppUpdate=1`), CSS freeze zone, and hygiene gates. |
| [`apps/firefox-ui-demo/docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./apps/firefox-ui-demo/docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) | **Briefing as a Principle & Unified Canvas Design Tools (2026-12-13)**: owner-approved direction replacing the separate Visual Brief system with 1st-class Desk Canvas tools (`Entity Frames`, magnetic connectors, 4 shared visual widgets, `Storyline`, 6 `desk_*` agent choreography tools). |
| [`docs/README.md`](./docs/README.md) | Korean product documentation entry, Atlas manual, technical contracts, and design synthesis. |
| [`docs/codex/project-context.md`](./docs/codex/project-context.md) | Contributor & AI agent project context: source precedence, governance, build/test commands, and repo boundaries. |
| [`ontology/index.md`](./ontology/index.md) | Preserved ontology seed and cross-links to the shipped Visual Ontology Graph and resource constellation. |

## Current Shipped Architecture (`2026-12-12`)

Active product development lives exclusively in [`apps/firefox-ui-demo/`](./apps/firefox-ui-demo/README.md) (certified `1,077` JS test files / `15,127 PASS`, `3` Rust crates / `115 PASS`, zero warnings, and Flows 17-37 real Headless Gecko + Blind Visual Audits):

- **Physical-World Spatial Canvas UX** ([Anti-Slop IA Contract](./apps/firefox-ui-demo/docs/design/EGDESK_ANTI_SLOP_IA_CONTRACT.md)): `1동작=1액션` Drag-to-Snap (top-edge 1.0x Focus Mode, Side-Dock pin, 44px outer edge-pan), minimal icon Spatial Brief header (`▶`, `+`, `↺`, `⤡`) with zero ERP text button bars, warm Post-it memos (OS-aware `⌘/Ctrl+Enter`), bidirectional `○` edge ports, Universal Drag-to-Chat (active File filename prefill + safe fixed Side-Dock drop target), 50/50 Focus Split with centered Focus Capsule, delimiter-aware `<wbr>` minimized desktop tiles, and KakaoTalk-style Side Space (`tabs` | `stack`).
- **Flagship Visual Ontology Graph & Live Agent Wiki** ([Spatial Ontology & Entity Frames](./apps/firefox-ui-demo/docs/design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) · [Agent llm-wiki Design](./apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md)): visual-first SVG constellation (**`그래프 | 목록 | 기기·사용량 | 기억`**), live macOS `vm_stat` machine + expiring subscription quota nodes (`GET /ontology/graph?includeResources=1`), Entity Frames (`캔버스에 묶기`) with bidirectional active-node sync, 1-click Merge + Undo, and SQLite WAL Agent Wiki (`W0-W5`, bounded 16-store LRU pool, Read-Time Live ACL re-verification, Ownership-Based Forget, technical-secret 0-byte gate, plus Rust `code-map`).
- **Semantic Metaphor Zoom & Privacy-First Keycast HUD** ([Semantic Zoom](./apps/firefox-ui-demo/docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md) · [Input Keycast HUD](./apps/firefox-ui-demo/docs/design/EGDESK_INPUT_KEYCAST_HUD.md)): Macro/Meso/Micro zoom (`macroEnter: 0.55`, `microEnter: 1.15`, `[펼쳐두기]` Pin-Open), persistent `conceptLinks` with inter-row gutter SVG Flow Edges, bidirectional Visual Graph dblclick jump, and opt-in edge Input Keycast HUD (`키 입력 표시`, default OFF, 0-echo on passwords/Shadow DOM).
- **Continuous Resource Utilization** ([Resource Utilization Theory](./apps/firefox-ui-demo/docs/design/EGDESK_RESOURCE_UTILIZATION_THEORY.md)): real-corpus calibrated self-regulation (`helper/resource-utilization.mjs`, Phases R1-R5, 73/73 replay pass), macOS `vm_stat` active memory telemetry, local `0600` expiring quota reset schedules editable in Settings (`계정` -> `할당량 초기화 일정`), Zero Paid-Credit Harvest, No Busywork Rule, and surplus sandbox lint planning.
- **Briefing as a Principle & Canvas Design Tools** ([Architecture & Sunset Plan](./apps/firefox-ui-demo/docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md)): owner-approved architectural direction unifying Briefing into 1st-class Desk Canvas design primitives (replacing the separate slide-printer Visual Brief subsystem across Phases 1-3; legacy loopback HTTP + SSE MCP bridge remains available during transition).
- **POV / Time-Serial Harness & Interleaved Video QA** ([POV Harness](./apps/firefox-ui-demo/docs/design/EGDESK_POV_TIMESERIAL_HARNESS.md) · [Chaos Video QA](./apps/firefox-ui-demo/docs/design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md)): 7 deterministic time-serial primitives (`Horizon_k`, Action-Transition Probes, Epoch Clocks, Invariant Ledger, Blast-Radius Sandbox) and independent zero-code-context Blind Visual Audits across Flows 17-37.

The legacy Electron/Vite app in `src/` remains historical reference material for early canvas/OSR and IPC experiments; do not add new product features there.

## Repository Structure

```text
EG-Desk-Dev-Space/
├── apps/
│   └── firefox-ui-demo/              # Active Firefox Shell implementation
│       ├── README.md                 # App overview, install, and ops contracts
│       ├── docs/                     # Authoritative docs hub (docs/README.md)
│       │   ├── design/               # Canonical IA, Ontology, Briefing Principle, Resource & QA specs
│       │   └── skills/               # Transitional agent skills (egdesk-visual-brief/SKILL.md)
│       ├── overlay/
│       │   ├── JS/                   # Firefox chrome runtime entrypoints
│       │   ├── CSS/                  # Surface styles (L1..L17856 freeze zone + VIRTUAL layer)
│       │   └── resources/            # Pure ES modules (.sys.mjs / surface/*.mjs) & vendor assets
│       ├── helper/                   # Localhost bridge, 8-tool MCP stdio, SQLite ontology, resource engine
│       ├── helper-rust/              # Rust helper modules
│       └── scripts/                  # Installers, pinned Node bootstrap, CLI, and node:test suites
├── plugins/
│   ├── egdesk-dev-wiki/              # Local development wiki: MCP tools and hooks for Claude Code, Codex, Antigravity
│   └── code-map/                     # Repository map: MCP tools and hooks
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

Last updated: 2026-12-28

## License

EG-Desk is licensed under the [Mozilla Public License 2.0](./LICENSE).
Third-party code vendored under `apps/firefox-ui-demo/overlay/resources/vendor/` keeps its own license (see the `LICENSE` file in each folder).
