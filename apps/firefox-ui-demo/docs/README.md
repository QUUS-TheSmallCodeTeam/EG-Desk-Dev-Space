# EG-Desk Firefox Shell Documentation Index

- **Updated**: 2026-12-15 (Round 2026-12-15 active spec updates: Layer 2 card chrome & screen-fixed overlays/labels incl. card & overlay occlusion clip-path, semantic `outline`/`marker` bar exclusion & CSS geometry invariant (`egdesk-semantic-level-css-geometry.test.mjs`) & horizontal connector pill placement, look-gated activation, keyboard/ARIA + grip drag fix + roving board-menu/hidden-control filtering + close-button/key reopen + opt-in focus/off-screen Tab policy (`EGDESK_CHROME_FOCUS_TAB`, dynamic `focusin`/`scroll` listeners) + opt-in `Alt+Shift+Arrow` grip keyboard resize (`EGDESK_CARD_CHROME_KB_RESIZE` / `egdesk.cardChromeKbResize`), legacy header relocation & opt-in widget title edit button, opt-in low-zoom 6px grip strip / 24px compact bar (`EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID`, selectable threshold `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD`, bar min-width occlusion) & standalone opt-in NW/NE corner handle outset (`EGDESK_CHROME_CORNER_HANDLE_OUTSET`), full-8px east resize handle + content-box resize start, same-frame zero-read camera sync (+ shorthand `pan.y=0` transform parsing, one settle re-measure, Dock geometry signature, glide edge-dots/minimap/semantic-projection layout spike elimination), chrome-layer occlusion reuse, sub-pixel resize start, bar focus keep on density change, opt-in 1x quickbar hide (`EGDESK_QUICKBAR_HIDE_AT_1X`) & chrome-bar quickbar hide (`EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR`) + unmeasured first-frame conservative occlusion pad; camera-only Focus View zoom with rollback flag (look-gated: look off = 1x path, explicit `designVirtualWatch` dependency), 2x cap, 2-split 32px chrome-bar top clearance, bottom pill clearance & opt-in first-frame transition clock (`egdesk.focusClockOnFirstFrame`); empty-desk marquee multi-select + opt-in marquee shape follow (`EGDESK_MARQUEE_SHAPE_FOLLOW` / `egdesk.marqueeShapeFollow`) & opt-in lowest-rank Esc clear selection (incl. storyline `hasHigherOverlay` parity); error-object notice normalization via shared extractors (`EGDeskErrorText.sys.mjs`, `helper/egdesk-error-text.mjs`); dev board script + safety guards; single-tool `egdesk` MCP + auto-injection + guidance budget, room-scope filtering, required `sessionToken`, Codex output limit & opt-in fail-closed legacy tool response redaction (single-tool/stdio + Antigravity direct card MCP, registered in `BRIDGE_COMPOSITION`); screen/camera recording + step timeline + user-initiated nonce gate, opt-in peer report check (`EGDESK_RECORDING_REPORT_CHECK`), default-off mic without permission prompt, first-frame mask hold + opt-in hold-until-first (`EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST`, 60s cap), atomic sidecar write + in-flight `finish()` wait, default-omitted console/js.error text (recursive nested stripping; both Chrome & bridge opt-in required) & `[local-file:.ext]` normalization incl. embedded free-text `file://` boundaries + tokenized sensitive-field matcher; artboard SVG ID isolation + CSS scoping + look-off inline structural fallback; unified Desk wheel matrix + iframe wheel lock + chrome-bar wheel parity + opt-in side-dock inactive-card wheel scroll (`egdesk.sideDockWheel`) + `egdesk.deskWheelUnified=off` native scrollbar restore; Desk code wrap & opt-in Desk wide-table clip (`EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP`); forget-queue pre-request persistence; plus Unified Desk Canvas Design Tools Phases 1-2 + 12 Locked Philosophies + Live Agent Wiki + Semantic Zoom + Keycast HUD + POV/Chaos Harness + Default Antigravity Gemini 4 Neon & Strict Gemini-Only Decision Routing + Light-Mode Core Priority + Flows 17-114 65x Consecutive Blind Visual Audits; DOCS7 follow-up (lanes merged after docs6, cited by lane name, all default off and provisional names pending owner approval): card chrome `EGDESK_CHROME_OCCLUDED_BAR_DIM` / `EGDESK_CARD_CHROME_TOP_CLAMP` / `EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD` / `EGDESK_CARD_CHROME_TRANSLATE` / `EGDESK_CARD_CHROME_LOOKOFF` / `EGDESK_CARD_CHROME_SUBBAR` / `EGDESK_CARD_CHROME_PILL` / `EGDESK_CHROME_LAYER_PILL` / `EGDESK_CARD_EDGE_SCREEN_PX` / `EGDESK_WIDGET_TITLE_NAME_BOX` / `EGDESK_TILE_TITLE_SEPARATOR`, perf `EGDESK_CARD_CHROME_OCCLUSION_CACHE` / `EGDESK_CARD_CHROME_PARTIAL_SYNC` / `EGDESK_SCROLL_RAIL_CAMERA_DEFER` / `EGDESK_PERF_SETTLE_DEFER`, focus `EGDESK_FOCUS_EXIT_SMOOTH` / `EGDESK_FOCUS_LOOKOFF` / `EGDESK_FOCUS_HIDE_BOARD_LABEL`, Esc `EGDESK_ESC_TOP_ONLY`, wheel/drag `EGDESK_WHEEL_BY_INPUT` + `EGDESK_TRACKPAD_THREE_FINGER_SCROLL` + `egdesk.chromeBarWheel` + `EGDESK_LEFT_DRAG_PAN`, recording/exit `EGDESK_RECORDING_DIR_BY_ID` / `EGDESK_GRACEFUL_EXIT`, default-path IME composition guards, memo drag-cancel cleanup and CLI `process.exitCode` exits, 126 V9 marker blocks)
- **Scope**: Authoritative map of active architecture specs, runtime contracts, test-pinned doc guardrails, and remaining reference docs under `apps/firefox-ui-demo/docs/`.
- **App Entry**: [`../README.md`](../README.md) · **Repo Docs Entry**: [`../../../docs/README.md`](../../../docs/README.md)

---

## 1. Active Current Docs (Start Here)

Read these first to understand the shipped `2026-12-12` EG-Desk Firefox Shell architecture, UX contracts, and external agent integrations.

| Document | Audience | What It Covers |
|---|---|---|
| [`../README.md`](../README.md) | Developers & Operators | Current EG-Desk Firefox Shell overview: Physical-World Spatial Canvas UX, centralized PII/secret/URL/file-path redaction (`EGDeskTextSanitizer.sys.mjs`), Flagship Obsidian-Style Visual Ontology Graph (`EGDeskOntologyMapV2.sys.mjs` + `overlay/resources/surface/EGDeskSurfaceOntology.mjs`), Continuous Resource Utilization, 8-Tool MCP Stdio, pinned Node `v24.22.1`, macOS Enterprise Policy (`DisableAppUpdate=1`), CSS freeze & hygiene gates. |
| [`design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) | Product, Surface & Agent Engineers | **Locked & Shipped Through Phase 2 (2026-12-13)**: Reframe Briefing from a separate system into a Principle built on unified 1st-class Desk Canvas Design Tools (Entity Frames, magnetic port connectors, 4 shared visual widgets, opt-in `Storyline` camera tours, atomic `undoGroupId` 1-step `⌘Z`, 6 native `desk_*` Bridge/MCP/CLI tools), with Phase 3 legacy Brief deletion gated on owner sign-off. |
| [`design/EGDESK_PHASE3_LEGACY_BRIEF_DECOMMISSION_PLAN.md`](./design/EGDESK_PHASE3_LEGACY_BRIEF_DECOMMISSION_PLAN.md) | Product & Surface Engineers | **Proposed (Owner Approval Required - Zero Deletion)**: Complete Phase 3 dependency map, shared-utility extraction traps (`sanitizeCanvasContext`, `briefFetchJson`), exact 54-test & CSS blast radius, and 4-commit rollback-safe execution blueprint for decommissioning the legacy Visual Brief subsystem. |
| [`skills/egdesk-desk-briefing/SKILL.md`](./skills/egdesk-desk-briefing/SKILL.md) | Antigravity / Claude Code / Codex Agents | Primary Phase 2 agent skill (`name: egdesk-desk-briefing`) documenting single-tool `egdesk` MCP entry (`helper/egdesk-mcp-stdio.mjs`, preferred) alongside the 3-Question Self-Gate, 5 Commandments, and 6 native `desk_*` canvas choreography tools (`scripts/egdesk-desk-cli.mjs setup --skill`). |
| [`skills/egdesk-visual-brief/SKILL.md`](./skills/egdesk-visual-brief/SKILL.md) | Antigravity / CLI Agents | Legacy transitional agent skill (`name: egdesk-visual-brief`, Sunset notice applied; retained alongside legacy `egdesk-brief` until Phase 3 removal). |
| [`design/EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./design/EGDESK_ANTI_SLOP_IA_CONTRACT.md) | UI/UX & Surface Engineers | Canonical Single Source of Truth for Topbar, `⌘K`, Minimap, Board Switcher, Settings -> Advanced, Chat Card, Side-Dock Visual Brief, Physical-World UX (`1동작=1액션` Drag-to-Snap, zero ERP card buttons, zero duplicate stack headers), and hard repo merge gates (`L1..L17856` freeze zone, `EVEMESSYCRAFT` zero-scheme-selector rules, hygiene scan). |
| [`design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) | Ontology & Canvas Engineers | Flagship Visual Ontology Graph (`그래프 \| 목록 \| 실물 · 시간축 \| 기억`), live `vm_stat` machine + expiring quota nodes, Entity Frames (`캔버스에 묶기`), Merge + Undo, and Entity Frame jump <-> Visual Graph active-node sync. |
| [`design/EGDESK_RESOURCE_UTILIZATION_THEORY.md`](./design/EGDESK_RESOURCE_UTILIZATION_THEORY.md) | Runtime & Agent Engineers | Continuous Resource Utilization (`helper/resource-utilization.mjs`), shipped Phases R1-R5, macOS `vm_stat` active memory, local `0600` expiring quota windows, Zero Paid-Credit Harvest, No Busywork Rule, and 73/73 real-corpus replay results. |
| [`design/EGDESK_SIDE_SPACE_STACK_AND_FIRST_RUN.md`](./design/EGDESK_SIDE_SPACE_STACK_AND_FIRST_RUN.md) | Surface Engineers | Dual Chat Side Space (`tabs` | `stack` KakaoTalk vertical panes) and Browser-First 1.0x Focus launch contract. |
| [`design/EGDESK_AGENT_CAMERA_FOLLOW.md`](./design/EGDESK_AGENT_CAMERA_FOLLOW.md) | Surface & Brief Engineers | Live Agent Camera Follow and multi-level spatial camera choreography (`desk`, `board`, `entity`, `card`, `detail`). |
| [`design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md) | Product, Surface & Ontology Engineers | Shipped Core Spec (2026-12-12): Concept-to-Card Semantic Zoom (`macroEnter: 0.55`, `macroExit: 0.58`, `microEnter: 1.15`, `[펼쳐두기]` Pin-Open), persistent `conceptLinks`, obstacle-aware inter-row gutter SVG Flow Edges, and bidirectional Visual Ontology Graph double-click jump. |
| [`design/EGDESK_INPUT_KEYCAST_HUD.md`](./design/EGDESK_INPUT_KEYCAST_HUD.md) | Surface & QA Engineers | Shipped Design Spec (2026-12-12): Privacy-first opt-in edge Input Keycast HUD (`키 입력 표시`, default OFF, 0-echo on passwords/Shadow DOM/sensitive inputs) for live shortcut/combo visibility and multimodal `.mp4` video QA review. |
| [`AGENT_LLM_WIKI_DESIGN.md`](./AGENT_LLM_WIKI_DESIGN.md) | Runtime, Ontology & Agent Engineers | Live Agent llm-wiki (`W0-W5`: per-agent SQLite WAL, bounded 16-store LRU pool, Read-Time Live ACL re-verification, Ownership-Based Forget, 0-byte technical-secret gate, Ontology `기억` tab) and Rust `code-map` (`R0`). |
| [`design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./design/EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md) | Surface & QA Engineers | Active QA Philosophy (2026-12-14): Non-linear, interruption-driven simulation & video review philosophy, 4-platform empirical Expert Blind Spot taxonomy (`6,264` sessions / `801` verified blind spots), POV-grounded Blind Visual Auditor protocol, and certified Flows 17-114 (`65` consecutive Blind Visual & Motion `PASS`es) ledger. |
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
- [`design/EGDESK_ENGINE_ANTIGRAVITY.md`](./design/EGDESK_ENGINE_ANTIGRAVITY.md) - Third conversation engine integration: Google Antigravity (`EGDESK_ENGINE_ANTIGRAVITY`, plus default routing via `EGDESK_DEFAULT_ENGINE=antigravity` + `EGDESK_ANTIGRAVITY_MODEL=gemini-4-neon-high` and strict Gemini-only Decision Model via `EGDESK_DECISION_PROVIDER=gemini` + `EGDESK_DECISION_FALLBACK=off`).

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

## 3. Pruned Historical Drafts & Logs (Preserved in Git History)

Per the `2026-12-13` Owner Conversation-Progression Memory Recreation audits (Pass 1 + Pass 2, [`EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) §6), **532 conflicting, superseded, or ephemeral documents** (including `EGDESK_VISUAL_BRIEF_AGENT_GUIDE.md`, April-July pre-Graph/pre-Side-Space Chat & Ontology drafts, Electron/Theia/ABP/WebContentsView/Stitch-era drafts, `compose-team-v2/`, `docs/superpowers/`, `subagent_reports/`, `ROUND_L/M` scratch ledgers, `NEXT_CONVERSATION_FIRST_PLAN.md`, `decision-loop/**`, and `docs/references/session-handoffs/**`) were removed from the active working tree to prevent agent grep pollution and implementation inertia. All removed history remains permanently accessible via `git log`.

Remaining non-conflicting historical/reference docs kept in place:
- [`PACKAGING_PATH_PLAN.md`](./PACKAGING_PATH_PLAN.md) - Unapproved packaging/distribution options draft (`RT-02`, `D-R4..R6`).
- [`PATH_1_5_STABILIZATION.md`](./PATH_1_5_STABILIZATION.md) - Path 1.5 local stabilization gate record.

---

## 4. Test-Pinned Documentation Guardrails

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
| `docs/VIEWPORT_LAYOUT_INTERACTION_MODEL.md` | `scripts/egdesk-surface-keys.test.mjs`, `scripts/egdesk-card-chrome-layer.test.mjs` |
| `docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md` | `scripts/wave8-audit-hardening.test.mjs` |
| `docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md` | `helper/egdesk-mcp-stdio.test.mjs` |
| `docs/skills/egdesk-desk-briefing/SKILL.md` | `scripts/egdesk-artboard-widget.test.mjs`, `helper/egdesk-mcp-stdio.test.mjs` |
| `docs/skills/egdesk-visual-brief/SKILL.md` | `scripts/egdesk-brief-cli.test.mjs`, `scripts/wave13-formal-uri-lattice-and-ux.test.mjs`, `scripts/wave14-visual-approval-contrast-and-ergonomics.test.mjs`, `helper/egdesk-mcp-stdio.test.mjs` |
