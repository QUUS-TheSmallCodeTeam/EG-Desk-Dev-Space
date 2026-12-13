# Phase 3: Legacy Visual Brief Decommission & Blast-Radius Blueprint

- **Status**: `Proposed (설계안·소유자 승인 대기 - 코드 무삭제)`
- **Date**: 2026-12-13
- **Parent Spec**: [`EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md) (§5 Phase 3)
- **Scope**: Deterministic dependency map, hidden shared-utility traps, exact CSS & test blast radius, and 4-commit execution + rollback plan for removing the legacy **Visual Brief v2-v5.6** subsystem once the owner approves Phase 3.

> **Hard Scope Boundary (DO NOT MIX SUBSYSTEMS)**:
> - **IN SCOPE (Delete in Phase 3)**: Legacy Visual Brief v2-v5.6 (`EGDeskBriefSpatialCanvas`, `EGDeskBriefRenderer`, `EGDeskBriefSchema`, `EGDeskVisualBriefHost`, `egdesk-brief-*`, `/v1/brief/*`, `EGDESK_VISUAL_BRIEF`, `.egd-vbrief*`, `.egd-brief-spatial*`).
> - **OUT OF SCOPE (100% Active - NEVER Touch)**:
>   1. **Answer Briefing / Desk Briefing** (`EGDeskBriefingFlow.sys.mjs`, `EGDeskBriefingHost.sys.mjs`, `EGDeskBriefingState.sys.mjs`, `helper/egdesk-briefing-*`, `#egd-answer-briefing`, `.egd-briefing-*`).
>   2. **Phases 1-2 Unified Canvas Design Tools** (`EGDeskCanvasConnectors`, `EGDeskVisualWidgets`, `EGDeskSpatialTour`, `egdesk-desk-tools-http`, `egdesk-desk-mcp-*`, `egdesk-desk-cli`, `docs/skills/egdesk-desk-briefing/SKILL.md`, `EGD-DESIGN-V9-CANVASTOOLS`).
>   3. **`EGDeskPreziTour.sys.mjs`** (still imported by `EGDeskAgentCameraFollow`, `EGDeskSpatialTour`, and `eg-desk-surface.uc.js`).
>   4. **Frozen Surfaces**: `overlay/CSS/eg-desk-surface.uc.css` `L1..L17856` (`0B` diff) and `helper/egdesk-desk-http.mjs` (`0B` diff).

---

## 1. Exact Deletion Inventory (~39,300+ Lines Net Reduction)

### 1A. Standalone Legacy Production / CLI / Skill Files (11 files · 18,166 lines)

| File (under `apps/firefox-ui-demo/`) | Lines | Role |
|---|---:|---|
| `overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs` | 5,274 | Legacy Spatial Brief 2D canvas, frame, node, post-it, port, tour |
| `overlay/resources/EGDeskBriefRenderer.sys.mjs` | 4,147 | Legacy 16-block Visual Brief DOM/SVG/HTML renderer |
| `overlay/resources/EGDeskBriefSchema.sys.mjs` | 3,509 | Legacy schema, templates, parser (**extract `sanitizeCanvasContext` first**) |
| `overlay/resources/EGDeskVisualBriefHost.sys.mjs` | 2,521 | Legacy Side-Dock + Canvas card Visual Brief host |
| `helper/egdesk-brief-mcp-core.mjs` | 840 | Legacy 8-tool MCP core (`egdesk_present_brief`, `egdesk_brief_*`) |
| `scripts/egdesk-brief-cli.mjs` | 635 | Legacy CLI (`egdesk-brief` setup/present/update/get/list/dismiss) |
| `helper/egdesk-brief-store.mjs` | 591 | Legacy `briefs.json` ring-buffer persistence store |
| `helper/egdesk-brief-http.mjs` | 530 | Legacy `/v1/brief/*` HTTP & SSE broadcast handler |
| `helper/egdesk-brief-mcp-stdio.mjs` | 58 | Legacy MCP stdio wrapper (`egdesk-brief`) |
| `docs/skills/egdesk-visual-brief/SKILL.md` | 58 | Sunset legacy skill (replaced by `docs/skills/egdesk-desk-briefing/SKILL.md`) |
| `helper/egdesk-brief-schema.mjs` | 3 | Re-export shim to `../overlay/resources/EGDeskBriefSchema.sys.mjs` |

### 1B. Inline Legacy Code Inside Active Shared Files (~6,000+ lines)

1. **`overlay/CSS/eg-desk-surface.uc.css`**:
   - **Frozen `L1..L17856`**: `0` legacy Visual Brief lines (`0B` diff guaranteed).
   - **`L36375..L37559` (`CANVASTOOLS` + `REVEAL`)**: `0` legacy Visual Brief lines.
   - **Contiguous Whole-Section Delete**: `L25883..L27509` (`EGD-DESIGN-V9-VISUALBRIEF-BEGIN..END`, `1,627` lines, verified `0` non-brief selectors).
   - **Pure Legacy Rule Clusters Inside Mixed Sections (`L27511..L36373`)**: `477` rules (`~2,716` rule-lines across `PHASE3CRAFT`..`PASSC`).
   - **41 Mixed-Selector Rules (Surgical Selector Pruning Only - Keep Non-Brief Selectors)**: shared with `#egd-side-dock`, `#egd-focus-split-*`, `.egd-card-link-drop-target`, `.egd-ontology-card`, `.egd-resource-detail`, and high-contrast/reduced-motion media blocks.
2. **`overlay/JS/eg-desk-surface.uc.js` (~1,550 legacy lines across non-contiguous slices)**:
   - **Delete**: `BriefSpatialCanvas`/`VisualBriefHost` imports, spatial layer & card-edge rAF refresh, `spawnVisualBriefCanvasCard`, `deskVisualBriefHost`, `handleVisualBriefBridgeEvent`, `syncVisualBriefFromBridge`, `state.visualBrief`, Chat `'브리프로 보기'`, Side-Dock `'최신 브리프 보기'`, `reframeActiveSpatialBriefForSideDock`, `scheduleSpatialBriefCardEdgesRefresh` (24 call sites), `.egd-brief-spatial-*` pan/focus selectors.
   - **MUST PRESERVE**: Phase 2 `desk_*` runtime (`isDeskCanvasCard`, `sanitizeInspectText`, `buildLiveDeskInspectSnapshot`, `executeDeskToolCommand`, `handleDeskCommandBridgeEvent`, `state.deskTools`) which sits adjacent to the legacy block, plus decoupled `briefFetchJson` -> `deskBridgeFetchJson`!
3. **`helper/codex-bridge-server.mjs`**:
   - Remove `createVisualBriefStore`, `createVisualBriefHttpHandler`, `/v1/brief/*` route dispatch, `visualBrief`/`briefApi` in `/health`, and `EGDESK_VISUAL_BRIEF` capability in `/v1/state`.
   - **Repoint `sanitizeCanvasContext` import** to `EGDeskTextSanitizer.sys.mjs` (still called by Phase 2 `handleDeskToolsHttp.getOfflineContext()`).
4. **Chrome & Helper Cleanup**:
   - `helper/egdesk-real-engine-check.mjs`: remove `'EGDESK_VISUAL_BRIEF'` from `notReproduced.flags`.
   - `overlay/resources/EGDeskSideDock.sys.mjs`: remove `quickActions.brief` / `kindLabels.brief` (keep `mountCustomTab` with neutral default kind).
   - `overlay/resources/EGDeskCardMinimize.sys.mjs`: remove `'brief'` kind / `.egd-vbrief*` selectors.

---

## 2. Critical Shared Utilities & Architectural Decisions Required BEFORE Deletion

| Symbol / Entrypoint | Current Home | Active Consumer (Phase 1-2 / Live UI) | Mandatory Pre-Deletion Action |
|---|---|---|---|
| **`sanitizeCanvasContext`** | `EGDeskBriefSchema.sys.mjs` | `codex-bridge-server.mjs` (`handleDeskToolsHttp.getOfflineContext()` for Phase 2 offline `desk_inspect`) | **Extract first** into `overlay/resources/EGDeskTextSanitizer.sys.mjs` (add `'widget'` to `ALLOWED_CONTEXT_KINDS`) and repoint `codex-bridge-server.mjs`. |
| **`extractVisualBriefCanvasContext`** | `helper/codex-bridge-http.mjs` | `codex-bridge-server.mjs` (`handleDeskToolsHttp.getOfflineContext()`) | **Preserve** in `codex-bridge-http.mjs` (optional alias `extractDeskCanvasContext`). |
| **`briefFetchJson`** | `overlay/JS/eg-desk-surface.uc.js` | Phase 2 `handleDeskCommandBridgeEvent` (`POST /v1/desk/respond`) | **Decouple & preserve**: drop `VisualBriefHost.VISUAL_BRIEF_BRIDGE_ORIGIN`, derive origin from `BRIDGE_PORT_MODULE.bridgeOrigin` + `bridgeUrl`, rename to `deskBridgeFetchJson`. |
| **Resource `[현황 브리프]` & `⌘K` action** | `eg-desk-surface.uc.js` (`openResourceUtilizationBrief`) + `EGDeskRailSearchView.sys.mjs` | Resource Gadget Popover `[현황 브리프]` button, `⌘K` quick action, Ontology Resource Timeline CTA | **Rewire before deleting `deskVisualBriefHost`**: spawn native Phase 1 `EGDeskVisualWidgets` (`chart` + `diagram`) from `GET /v1/resource-utilization`, or open `openResourceUtilizationOntologyMap({ resourceTimeline: true })`. |
| **Ontology `[브리프로 요약]` / `[전체 요약 브리프]`** | `EGDeskOntologyMapV2.sys.mjs` + `EGDeskSurfaceOntology.mjs` | Ontology Human Map CTAs (`onOpenVisualBrief`) | **Owner choice at Phase 3 start**: either remove legacy Ontology brief buttons (keeping native `[캔버스에 묶기]` Entity Frame promotion) or rewire `onOpenVisualBrief` to native Phase 1 Visual Widgets. |

---

## 3. Exact `.test.mjs` Blast Radius (54 Affected Test Files)

1. **Direct Delete (7 pure legacy files · 11,962 lines)**:
   - `helper/egdesk-brief-system.test.mjs`, `scripts/egdesk-brief-cli.test.mjs`, `scripts/egdesk-brief-mcp-e2e.test.mjs`, `scripts/egdesk-brief-renderer.test.mjs`, plus the 3 Spatial/Visual Brief surface suites (`spatial-brief-canvas`, `spatial-brief-collab`, `visual-brief-surface` under `scripts/egdesk-*.test.mjs`).
2. **Migrate 6 Hidden Active Regression Tests FIRST, Then Delete (2 files · 3,240 lines)**:
   - `scripts/egdesk-visual-brief-bridge.test.mjs`: **MUST MIGRATE 3 Ontology HTTP hardening tests** (Phase 2-3 route hardening, `POST /ontology/fact/record`, `POST /ontology/fact/edit`) before deletion.
   - `scripts/` `spatial-brief-surface` suite (`egdesk-spatial-brief-*.test.mjs`): **MUST MIGRATE 3 active surface tests** (`EGDeskSurfaceOntology` `mergeNodeId`, `openAgentTimeline` placement clamp, Right-edge Drag-to-Snap KakaoTalk stack preference) before deletion.
3. **Surgical Edits to Mixed Suites (45 files)**:
   - **29 files importing deleted legacy modules**: remove legacy imports & legacy-only test blocks while preserving all Ontology, Resource, Agent Wiki, Security ACL, Keycast, Board Draw, and Camera Follow tests (`resource-utilization*.test.mjs`, `ontology-phase-*.test.mjs`, `text-sanitizer-and-refactor`, `wave-audit-races`, `milestone5-philosophy-suite`, `passc-philosophies-8-9-12`, `wave3..16*.test.mjs`).
   - **16 static contract / CSS / wiring suites**: prune deleted `.egd-vbrief*`/`.egd-brief-spatial-*` selectors, `EGDESK_VISUAL_BRIEF` capability list entry (`round-m-off-path` test), `onOpenVisualBrief` dep count (`surface-modules` test), and `'brief'` minimize kind (`w34-surface-integration` test).

---

## 4. Safe 4-Commit Execution Order & Instant Rollback Plan

Execute strictly as **4 atomic commits** (each passing tests before advancing):

1. **Commit 1 (`refactor(phase3-prep)` - Zero Deletions, 100% Green)**:
   - Extract `sanitizeCanvasContext` into `EGDeskTextSanitizer.sys.mjs`; decouple `briefFetchJson` -> `deskBridgeFetchJson`; rewire Resource `[현황 브리프]` CTA; migrate the 6 hidden non-brief regression tests out of the 2 legacy test files.
   - Gate: Full JS test suite `100%` green.
2. **Commit 2 (`refactor(phase3-detach)` - Disconnect Runtime)**:
   - Remove `/v1/brief/*` bridge wiring, legacy `eg-desk-surface.uc.js` slices (preserving Phase 2 `desk_*`), and legacy `brief` stubs in `EGDeskSideDock` / `EGDeskCardMinimize` / `egdesk-real-engine-check.mjs`.
   - Gate: `node --check` + Phase 1-2 MCP/CLI/Surface/Off-path suites green.
3. **Commit 3 (`feat(phase3-delete)` - Delete 11 Files + 4,343L CSS)**:
   - Delete `L25883..L27509`, remove the 477 pure legacy rules, and prune legacy selectors from the 41 mixed rules (asserting `0B` diff in `L1..L17856` and `CANVASTOOLS`).
   - `git rm` all 11 legacy files (§1A) and update active docs (`README.md`, `AGENTS.md`, `docs/README.md`, `apps/firefox-ui-demo/README.md`, `apps/firefox-ui-demo/docs/README.md`, design docs).
   - Gate: Zero dangling imports (`rg`), `hygiene-scan.sh CLEAN`, `0` broken `.md` links.
4. **Commit 4 (`test(phase3-cleanup)` - Test Cleanup & Live Gecko Certification)**:
   - `git rm` the 9 legacy test files (§3.1-3.2) and apply surgical edits to the 45 mixed test files (§3.3).
   - Gate: Full surviving JS suite + Rust `helper-rust` + Headless Gecko Flows 38-43 + Cold Restart continuity + Independent Blind Visual & Staff Security Audits `PASS`.

### Rollback Plan
- **Full Instant Rollback**: `git revert <c4> <c3> <c2> <c1>` restores all 18,166L production/CLI/skill files + 15,202L tests + CSS byte-for-byte in seconds.
- **Partial Rollback**: Reverting Commits 2-4 keeps Commit 1's shared-utility extractions and migrated regression tests intact with zero merge conflicts.
- **Live Profile Safety**: Existing `briefs.json` files on disk (if any) are harmlessly ignored once `visualBriefStore` is removed; Desk SQLite & session snapshot schemas remain untouched.
