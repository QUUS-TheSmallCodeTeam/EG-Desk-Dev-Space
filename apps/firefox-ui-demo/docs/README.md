# EG-Desk Firefox Shell Documentation Index

- **Updated**: 2026-12-13 (Certified `3fad9fb4`: 12 Locked Philosophies + Live Agent Wiki + Semantic Zoom + Keycast HUD + POV/Chaos Harness + Flows 17-37 Blind Visual Audits)
- **Scope**: Authoritative map of active architecture specs, agent/MCP guides, runtime contracts, decision-loop logs, and historical archives under `apps/firefox-ui-demo/docs/`.
- **App Entry**: [`../README.md`](../README.md) · **Repo Docs Entry**: [`../../../docs/README.md`](../../../docs/README.md)

---

## 1. Active Current Docs (Start Here)

Read these first to understand the shipped `2026-12-12` EG-Desk Firefox Shell architecture, UX contracts, and external agent integrations.

| Document | Audience | What It Covers |
|---|---|---|
| [`../README.md`](../README.md) | Developers & Operators | Current EG-Desk Firefox Shell overview: Physical-World Spatial Canvas UX, centralized PII/secret/URL/file-path redaction (`EGDeskTextSanitizer.sys.mjs`), Flagship Obsidian-Style Visual Ontology Graph (`EGDeskOntologyMapV2.sys.mjs` + `overlay/resources/surface/EGDeskSurfaceOntology.mjs`), Continuous Resource Utilization, 8-Tool MCP Stdio, pinned Node `v24.22.1`, macOS Enterprise Policy (`DisableAppUpdate=1`), CSS freeze & hygiene gates. |
| [`design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) | Product, Surface & Agent Engineers | **Proposed Architecture (2026-12-13, Design Only)**: Reframe Briefing from a separate `14,109`-line system into a Principle built on unified 1st-class Desk Canvas Design Tools (Entity Frames, magnetic connectors, 4 shared visual widgets, `Storyline` camera paths, 6 `desk_*` agent choreography tools), plus 4-phase Brief sunset and doc-deletion principles. |
| [`EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md`](./EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md) | External Agents & Integrators | Visual Brief System v5.6: all 8 MCP Stdio tools (`egdesk-brief-mcp-stdio.mjs`), 16 XSS-safe composable visual blocks (including Philosophy #6 1st-person `approval-receipt` & `POST /v1/brief/:id/approval`), 9 templates (`spatial-flow-walkthrough`), loopback HTTP/SSE routes, Mode B (`spatial-canvas`) <-> Mode A (Side-Dock/card shell) toggle with `setTabHidden` Side-Dock auto-dedup, physical icon controls (`▶`, `+`, `↺`, `⤡`), bidirectional `○` edge ports, Post-it memos, Universal Drag-to-Chat (`EGDeskTextSanitizer.sys.mjs`), and `egdesk_resource_utilization`. |
| [`skills/egdesk-visual-brief/SKILL.md`](./skills/egdesk-visual-brief/SKILL.md) | Antigravity / CLI Agents | Installable agent skill (`name: egdesk-visual-brief`) bundled by `scripts/egdesk-brief-cli.mjs setup --skill`. |
| [`design/EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./design/EGDESK_ANTI_SLOP_IA_CONTRACT.md) | UI/UX & Surface Engineers | Canonical Single Source of Truth for Topbar, `⌘K`, Minimap, Board Switcher, Settings -> Advanced, Chat Card, Side-Dock Visual Brief, Physical-World UX (`1동작=1액션` Drag-to-Snap, zero ERP card buttons, zero duplicate stack headers), and hard repo merge gates (`L1..L17856` freeze zone, `EVEMESSYCRAFT` zero-scheme-selector rules, hygiene scan). |
| [`design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) | Ontology & Canvas Engineers | Flagship Visual Ontology Graph (`그래프 \| 목록 \| 실물 · 시간축 \| 기억`), live `vm_stat` machine + expiring quota nodes, Entity Frames (`캔버스에 묶기`), Merge + Undo, and Entity Frame jump <-> Visual Graph active-node sync. |
| [`design/EGDESK_RESOURCE_UTILIZATION_THEORY.md`](./design/EGDESK_RESOURCE_UTILIZATION_THEORY.md) | Runtime & Agent Engineers | Continuous Resource Utilization (`helper/resource-utilization.mjs`), shipped Phases R1-R5, macOS `vm_stat` active memory, local `0600` expiring quota windows, Zero Paid-Credit Harvest, No Busywork Rule, and 73/73 real-corpus replay results. |
| [`design/EGDESK_SIDE_SPACE_STACK_AND_FIRST_RUN.md`](./design/EGDESK_SIDE_SPACE_STACK_AND_FIRST_RUN.md) | Surface Engineers | Dual Chat Side Space (`tabs` | `stack` KakaoTalk vertical panes) and Browser-First 1.0x Focus launch contract. |
| [`design/EGDESK_AGENT_CAMERA_FOLLOW.md`](./design/EGDESK_AGENT_CAMERA_FOLLOW.md) | Surface & Brief Engineers | Live Agent Camera Follow and multi-level spatial camera choreography (`desk`, `board`, `entity`, `card`, `detail`). |
| [`design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md) | Product, Surface & Ontology Engineers | Shipped Core Spec (2026-12-12): Concept-to-Card Semantic Zoom (`macroEnter: 0.55`, `macroExit: 0.58`, `microEnter: 1.15`, `[펼쳐두기]` Pin-Open), persistent `conceptLinks`, obstacle-aware inter-row gutter SVG Flow Edges, and bidirectional Visual Ontology Graph double-click jump. |
| [`design/EGDESK_INPUT_KEYCAST_HUD.md`](./design/EGDESK_INPUT_KEYCAST_HUD.md) | Surface & QA Engineers | Shipped Design Spec (2026-12-12): Privacy-first opt-in edge Input Keycast HUD (`키 입력 표시`, default OFF, 0-echo on passwords/Shadow DOM/sensitive inputs) for live shortcut/combo visibility and multimodal `.mp4` video QA review. |
| [`AGENT_LLM_WIKI_DESIGN.md`](./AGENT_LLM_WIKI_DESIGN.md) | Runtime, Ontology & Agent Engineers | Live Agent llm-wiki (`W0-W5`: per-agent SQLite WAL, bounded 16-store LRU pool, Read-Time Live ACL re-verification, Ownership-Based Forget, 0-byte technical-secret gate, Ontology `기억` tab) and Rust `code-map` (`R0`). |
| [`design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md) | Surface & QA Engineers | Active QA Philosophy (2026-12-12): Non-linear, interruption-driven simulation & video review philosophy, 4-platform empirical Expert Blind Spot taxonomy (`6,264` sessions / `801` verified blind spots), POV-grounded Blind Visual Auditor protocol (incl. Codex >= 30% -> Antigravity multimodal fallback), and certified Flows 17-37 ledger. |
| [`design/EGDESK_POV_TIMESERIAL_HARNESS.md`](./design/EGDESK_POV_TIMESERIAL_HARNESS.md) | Surface, Ontology & QA Engineers | Canonical Architecture Spec (2026-12-12): Why LLMs lack visuospatial & time-serial cognition (`72.7%` static-vision failure paradox), 7 deterministic computational harness primitives (`Horizon_k`, Action-Transition Probes, High-Frequency Box-Delta Sketchpad, Epoch Clocks, World-Tick Bus, Invariant Ledger, Dry-Run Blast-Radius Sandbox), and `egdesk.pov-auditor-packet/1` Context Firewall schema. |

---

## 2. Design Philosophy & Core Runtime Specs

Canonical reference specs, accessibility audits, and subsystem architecture contracts (several are pinned by automated regression tests; see Section 5).

### Design Philosophy & CSS Governance (`docs/design/`)
- [`design/EGDESK_UIUX_PHILOSOPHY.md`](./design/EGDESK_UIUX_PHILOSOPHY.md) - Core UI/UX philosophy (Desk-first experience, P1-P17).
- [`design/EGDESK_PROGRESSIVE_DISCLOSURE.md`](./design/EGDESK_PROGRESSIVE_DISCLOSURE.md) - Progressive disclosure principles and `EGDESK_PROGRESSIVE_DISCLOSURE` contract.
- [`design/EGDESK_STATE_TABLE.md`](./design/EGDESK_STATE_TABLE.md) - Accent usage table (V6) and five-stage state appearance table (V7).
- [`design/VIRTUAL_DESIGN.md`](./design/VIRTUAL_DESIGN.md) - Canonical `:root.egd-design-virtual` CSS layer contract (`eg-desk-surface.uc.css` `EGD-DESIGN-VIRTUAL-BEGIN .. END`).
- [`design/EGDESK_HAS_AUDIT.md`](./design/EGDESK_HAS_AUDIT.md) - Surface CSS `:has()` selector performance audit (`HASPERF`).
- [`design/EGDESK_ONTOLOGY_WORLD.md`](./design/EGDESK_ONTOLOGY_WORLD.md) - DREAM ontology world model (facts, hearsay, thoughts, non-blocking recording) and Situated POV / Three-Wall Boundary Discipline.
- [`AGENT_LLM_WIKI_DESIGN.md`](./AGENT_LLM_WIKI_DESIGN.md) - Agent llm-wiki & Rust `code-map` architecture (2026-12-12 shipped: `W0-W5` SQLite WAL + 4MB WAL cap + Bounded LRU 16-store pool, live `/v1/agent-wiki/*` HTTP + event-bus auto-ingest, Read-Time Live ACL 5-mode URI proxy-decode lattice, Ownership-Based Forget, Ontology `기억` tab integration, and `R0` Rust `code-map`).
- [`design/EGDESK_ENGINE_ANTIGRAVITY.md`](./design/EGDESK_ENGINE_ANTIGRAVITY.md) - Third conversation engine integration: Google Antigravity (`EGDESK_ENGINE_ANTIGRAVITY`).

### Subsystem Architecture & Runtime Contracts (`docs/`)
- [`EGDESK_DESIGN_CONTRAST.md`](./EGDESK_DESIGN_CONTRAST.md) - WCAG 2.x relative luminance contrast verification (`DSN-03`).
- [`VIEWPORT_LAYOUT_INTERACTION_MODEL.md`](./VIEWPORT_LAYOUT_INTERACTION_MODEL.md) - Viewport chrome, safe areas, HUD visibility, and card presentation modes.
- [`ONTOLOGY_SQLITE_STORAGE.md`](./ONTOLOGY_SQLITE_STORAGE.md) - SQLite ontology storage canonical boundary and import/migration contract.
- [`ONTOLOGY_CANVAS_RENDERING.md`](./ONTOLOGY_CANVAS_RENDERING.md) - Snapshot lens and shared Desk Window Shell rendering notes.
- [`DESK_AGENDA_CARD_RUNTIME_MODEL.md`](./DESK_AGENDA_CARD_RUNTIME_MODEL.md) - Desk, Board, and Desk Window runtime model.
- [`DESK_SPATIAL_AUDIT.md`](./DESK_SPATIAL_AUDIT.md) - 2D workspace spatial placement, paint, and hit-test audit definitions.
- [`JOINT_BOARD_RUNTIME.md`](./JOINT_BOARD_RUNTIME.md) - Live multi-user Joint Board text-card collaboration runtime path.
- [`BOARD_COLLABORATION_AND_CROSS_AGENT_DESIGN.md`](./BOARD_COLLABORATION_AND_CROSS_AGENT_DESIGN.md) - Shared Board collaboration & cross-agent execution design and acceptance criteria.
- [`BOARD_THREAD_MULTI_AGENT.md`](./BOARD_THREAD_MULTI_AGENT.md) - Multi-agent Board thread routing (`@mention` lead routing and turn caps).
- [`BROWSER_AGENT_OBSERVATION_RUNTIME.md`](./BROWSER_AGENT_OBSERVATION_RUNTIME.md) - Guarded browser observation/tool runtime and masked screenshot boundaries.
- [`BROWSER_TASK_PROCEDURE_MEMORY.md`](./BROWSER_TASK_PROCEDURE_MEMORY.md) - Recorded browser task procedure memory and journal (`EGDESK_BROWSER_PROCEDURES`).
- [`DECISION_MODEL_CONTEXT_SETUP.md`](./DECISION_MODEL_CONTEXT_SETUP.md) - Decision model context setup, MemBrain turn wiring, and conditional browser reflection.
- [`HUMAN_IN_LOOP_WORKFLOW_AWAIT_MODEL.md`](./HUMAN_IN_LOOP_WORKFLOW_AWAIT_MODEL.md) - Workflow dependency graph and human-in-the-loop pause/resume model.
- [Answer Briefing comments & areas](./egdesk%2Dbriefing-comments-and-areas.md) - Answer Briefing step comments (`CHAT-05`) and Canvas region targets (`CNV-07`).
- [`host-activity-control.md`](./host-activity-control.md) - Off-Desk host activity viewer (`CU-01`, `CU-02`, `CU-05`).
- [`RUN_RESULT_SURFACE.md`](./RUN_RESULT_SURFACE.md) - Run Result card surface (`CODE-06`).
- [`PACKAGING_PATH_PLAN.md`](./PACKAGING_PATH_PLAN.md) - Packaging and distribution path plan (`RT-02`, `D-R4..R6`).

---

## 3. Decision Loop & Experimental Logs

- [`decision-loop/README.md`](./decision-loop/README.md) - Decision-loop methodology and run instructions.
- [`decision-loop/ledger.md`](./decision-loop/ledger.md) - Chronological decision-loop ledger.
- `decision-loop/results/` - Recorded round evaluation reports (`round-b-results.md`, `round-d-results.md`, `round-e-results.md`, `round-f-results.md`, `round-g-results.md`).

---

## 4. Historical Archive & Superseded Drafts

Preserved for engineering provenance, research history, and audit trails. Do **not** treat these files as current UI/runtime specifications; refer to Section 1 instead.

| File | Era | Superseded By / Notes |
|---|---|---|
| [`RESEARCH.md`](./RESEARCH.md) | 2026-04-17 | Early Firefox autoconfig vs fork vs GeckoView POC investigation. |
| [`CHAT_MULTI_SESSION_UX_OPTIONS_2026-04-19.md`](./CHAT_MULTI_SESSION_UX_OPTIONS_2026-04-19.md) | 2026-04-19 | Early messenger HUD option exploration; superseded by Dual Chat Side Space & Anti-Slop IA Contract. |
| [`CHAT_UIUX_REFERENCE_NOTES_2026-04-19.md`](./CHAT_UIUX_REFERENCE_NOTES_2026-04-19.md) | 2026-04-19 | Early Chat HUD reference notes; superseded by `EGDESK_UIUX_PHILOSOPHY.md` & `EGDESK_ANTI_SLOP_IA_CONTRACT.md`. |
| [`CODEX_HUD_DESIGN_V1.md`](./CODEX_HUD_DESIGN_V1.md) | 2026-04-19 | Initial Codex HUD v1 draft; superseded by current Chat Card & Side-Dock stack specs. |
| [`MULTI_CLI_CHAT_UIUX_IMPLEMENTATION_PLAN_V1.md`](./MULTI_CLI_CHAT_UIUX_IMPLEMENTATION_PLAN_V1.md) | 2026-04-19 | Initial multi-CLI integration plan; superseded by shipped Codex/Claude/Antigravity bridge engines. |
| [`CHAT_CANVAS_AGENT_LAYER_MODEL.md`](./CHAT_CANVAS_AGENT_LAYER_MODEL.md) | 2026-05-18 | Early chat/canvas/agent layer note; see `EGDESK_ANTI_SLOP_IA_CONTRACT.md` for current IA. |
| [`CHAT_DESIGN_GRAMMAR_V1.md`](./CHAT_DESIGN_GRAMMAR_V1.md) | 2026-05-19 | Early chat grammar note; see `EGDESK_ANTI_SLOP_IA_CONTRACT.md` Section 4.1. |
| [`AI_CANVAS_ANNOTATION_LAYER.md`](./AI_CANVAS_ANNOTATION_LAYER.md) | 2026-05-19 / 10-31 | Early annotation & memo draft; Spatial Brief Post-it memos & Entity Frames now ship in `EGDeskBriefSpatialCanvas.sys.mjs` & `EGDeskEntityFrames.sys.mjs`. |
| [`CANVAS_RUN_PLAYBACK_MODEL.md`](./CANVAS_RUN_PLAYBACK_MODEL.md) | 2026-05-19 | Explicitly superseded by Answer Briefing and Spatial Flow Tour. |
| [`PATH_1_5_STABILIZATION.md`](./PATH_1_5_STABILIZATION.md) | 2026-05-18 / 11-19 | Historical Path 1.5 stabilization gate record. |
| [`ONTOLOGY_VISUAL_DESIGN_SPEC.md`](./ONTOLOGY_VISUAL_DESIGN_SPEC.md) | 2026-07-19 | Early ontology visual baseline; superseded by Flagship Obsidian-Style Visual Graph (`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`). |
| [`ONTOLOGY_VISUAL_DIAGNOSIS.md`](./ONTOLOGY_VISUAL_DIAGNOSIS.md) | 2026-07-19 | Early ontology visual diagnosis; superseded by Flagship Obsidian-Style Visual Graph. |
| [`ROUND_L_FLAGS.md`](./ROUND_L_FLAGS.md), [`ROUND_L_NEW_TEXTS.md`](./ROUND_L_NEW_TEXTS.md) | 2026-12-01 | Round L feature-flag and UI copy audit ledgers. |
| [`ROUND_M_FLAGS.md`](./ROUND_M_FLAGS.md), [`ROUND_M_NEW_TEXTS.md`](./ROUND_M_NEW_TEXTS.md) | 2026-12-01 | Round M feature-flag and UI copy audit ledgers. |
| [`design/NEXT_CONVERSATION_FIRST_PLAN.md`](./design/NEXT_CONVERSATION_FIRST_PLAN.md) | 2026-12-01 | Pre-overhaul conversation-first transition plan; superseded by `EGDESK_ANTI_SLOP_IA_CONTRACT.md`. |

---

## 5. Test-Pinned Documentation Guardrails

Before editing any document below, run its paired regression test with pinned Node `v24.22.1` (`--test-concurrency=2`) because the test reads the Markdown file directly and asserts headings, tables, or tokens:

| Documentation File | Paired Test Suite |
|---|---|
| `docs/design/EGDESK_STATE_TABLE.md` | `scripts/egdesk-state-table-doc.test.mjs` |
| `docs/design/EGDESK_HAS_AUDIT.md` | `scripts/egdesk-design-v9-haslite.test.mjs` |
| `docs/design/EGDESK_PROGRESSIVE_DISCLOSURE.md` | [progressive-disclosure test](../scripts/egdesk%2Dprogressive-disclosure.test.mjs) |
| `docs/design/EGDESK_UIUX_PHILOSOPHY.md` | [chat-header-single-line test](../scripts/egdesk%2Dchat-header-single-line.test.mjs) |
| `docs/design/EGDESK_AGENT_CAMERA_FOLLOW.md` & `EGDESK_SIDE_SPACE_STACK_AND_FIRST_RUN.md` | `scripts/egdesk-agent-camera-follow.test.mjs` |
| `docs/design/VIRTUAL_DESIGN.md` | `scripts/egdesk-design-virtual.test.mjs` |
| `docs/EGDESK_DESIGN_CONTRAST.md` | `scripts/egdesk-palette-tokens.test.mjs` |
| `docs/VIEWPORT_LAYOUT_INTERACTION_MODEL.md` | `scripts/egdesk-surface-keys.test.mjs` |
| `docs/skills/egdesk-visual-brief/SKILL.md` | `scripts/egdesk-brief-cli.test.mjs` |
