# Phase 3 Legacy Visual Brief Decommission - Readiness Delta Audit v3 (Round 2026-12-17 Part I + II + III)

- **Audit Version**: **v3** (supersedes v2 at `e8b44736` and v1 at `a8cf7b07`)
- **Audit Mode**: Strictly Read-Only (`0` production deletions; legacy Visual Brief deletion remains gated on explicit owner sign-off)
- **Target Branch / Final Locked HEAD**: `int/20261217` @ **`e645ff89`** (`e645ff89da370a7a121571620ebffe9c7a10cc94`; every line reference below verified verbatim at `e645ff89`)
  - Cumulative Round 2026-12-17 (`507b8830..e645ff89`): `162` commits, `111` files changed (`29` production [`6` added, `23` modified], `4` docs, `78` tests [`65` added, `13` modified])
  - Part III Delta (`e8b44736..e645ff89`): `22` commits, `48` files changed, `16` new test suites (`4` live real-Firefox E2E + `12` unit/security/regression; **`0` new production runtime couplings** to legacy Visual Brief files)
- **Baseline Blueprint**: `apps/firefox-ui-demo/docs/design/EGDESK_PHASE3_LEGACY_BRIEF_DECOMMISSION_PLAN.md` (authored `2026-12-13` at commit `3d02bcbb`, owner sign-off still pending)

---

## Executive Summary (P0 Blockers: `2 -> 0`, Part III Production Couplings: `0`)

Round 2026-12-17 Part II resolved both v1 P0 runtime/security blockers, and Part III (`e8b44736..e645ff89`) added **`0` new production runtime couplings** to legacy Visual Brief files while preserving `0B` diff across all 6 frozen contracts. All remaining Phase 3 items are strictly owner-approval-gated legacy deletions, surgical adjacency boundaries, and mechanical test end-marker / re-export cleanup (**zero runtime blockers remain**):

| Severity | Area | Status at `e645ff89` (vs v2 `e8b44736`) | Impact on Phase 3 Execution |
|---|---|---|---|
| **P0 -> RESOLVED (`0` left)** | `overlay/JS/eg-desk-surface.uc.js` (`L47073-47132`, `L50197`, `L50684`) | **Resolved & preserved through Wave 74C (`e645ff89`)**: `state.vpcHost.fetchSessions` (`L50684`) and `handleDeskCommandBridgeEvent` (`L50197`) call standalone `deskBridgeFetchJson` (`L47073-47124`, `BRIDGE_PORT_MODULE.bridgeOrigin(...)`, `AbortController` timeout, zero `VisualBriefHost` dependency). `briefFetchJson` (`L47126-47132`) remains solely a thin delegator for legacy callers. | Deleting `VisualBriefHost` / `briefFetchJson` does not break boot/reconnect VPC rail sync or `/v1/desk/respond` RPC in Firefox. |
| **P0 -> RESOLVED (`0` left)** | `helper/codex-bridge-server.mjs` (`L84`, `L1985`, `L2067`) + `overlay/resources/EGDeskTextSanitizer.sys.mjs` | **Resolved & preserved through Wave 74C (`e645ff89`)**: `codex-bridge-server.mjs` imports `sanitizeCanvasContext` directly from pure-ESM `overlay/resources/EGDeskTextSanitizer.sys.mjs` (`L84`), with zero import from `egdesk-brief-schema.mjs` or `EGDeskBriefSchema.sys.mjs`. | Deleting `egdesk-brief-schema.mjs` and `EGDeskBriefSchema.sys.mjs` carries `0` secret-redaction or surrogate regression risk. |
| **P1 (Test Marker / Re-Export / Bridge-Guard Cleanup)** | `15` Round 2026-12-17 suites (`12` overlay slice + `1` `/health` + `1` re-export parity + `1` bridge route-preservation guard in `wave46`) + `1` pre-existing MCP test | `12` overlay/E2E suites (`5` Part I + `4` Part II + `3` Part III: `wave65a`, `wave68b`, `wave72b`) slice `state.vpcHost` using `syncVisualBriefFromBridge` as end-marker (`wave30` also checks `L202` boot regex, `wave48` also slices `briefFetchJson`); `1` HTTP suite checks `/health.visualBrief` & `/health.briefApi`; `1` Wave 45 suite asserts transitional re-export equivalence; `1` Wave 46 suite checks `createVisualBriefStore`/`createVisualBriefHttpHandler` (`L350-351`). | Mechanical cleanup in Phase 3 Commit 1 (`// EGD-VPC-HOST-END` sentinel) and Commit 2/4 when legacy files and bridge routes are deleted. |
| **P2 (Surgical Boundaries / Hygiene)** | `eg-desk-surface.uc.js` (`L40565-40566`, `L54061`), `codex-bridge-server.mjs` (`L28`, `L2264-2268`, `L2493`), `EGDeskCanvasLayout.sys.mjs` (`L1255`), `EGDeskVisualAudit.sys.mjs` (`L584`), `egdesk-real-engine-check.mjs` (`L148-150`), `egdesk-mcp-stdio.test.mjs` (`L370-371`) | Adjacent boot/health/capability lines, `'brief'`/`'visual-brief'` in `PLACEMENT_ARTIFACT_KINDS`, benign CSS class string check `'egd-vbrief-quad-dot'` in `EGDeskVisualAudit.sys.mjs:L584` (zero import/deletion dependency), and post-Phase-3 MCP action count (`17 - 8 = 9`). | Low risk; preserve adjacent Round 2026-12-17 lines (`state.vpcHost?.syncFromBridge()`, `deskTools`, `agentWiki`, `vpc`, `EGDESK_DESK_TOOLS`, `EGDESK_VPC`). |
| **Clean (`0` Couplings)** | `overlay/CSS/eg-desk-surface.uc.css` (`44,841L`), `6` new production modules, `49` other Round 2026-12-17 test suites (`28` live Firefox E2E incl. Waves 67/67B/69/71 + `21` unit/security incl. Waves 63/63B/64/65B/66/68A/70/72A/74) | All Round 2026-12-17 CSS lines sit strictly inside `EGD-DESIGN-V9-VISQAFIX` (`L41522..L44839`); `0B` diff in frozen `L1..L17856` and legacy `L25883..L36380`. | Zero new CSS or live-Firefox E2E blast radius. |

---

## 1. P0 Blockers Resolved (`e645ff89` Verified Locations)

### 1.1 Resolved P0 #1: Standalone `deskBridgeFetchJson` (`overlay/JS/eg-desk-surface.uc.js`)
- **Verified Exact Line Numbers (`e645ff89`)**:
  - Standalone helper: `apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js:L47073-47124` (`async function deskBridgeFetchJson(path, options = {})`), resolving origin via `BRIDGE_PORT_MODULE.bridgeOrigin(...)` with `AbortController` timeout and zero `VisualBriefHost` reference.
  - Legacy thin delegator: `L47126-47132` (`async function briefFetchJson(path, options = {})`), delegating to `deskBridgeFetchJson(path, options)` for legacy `VisualBriefHost`.
  - Desk RPC caller decoupled: `L50197` (`await deskBridgeFetchJson('/v1/desk/respond', { method: 'POST', body })`).
  - VPC host caller decoupled: `L50684` (`fetchSessions`, backed by `vpcBridgeFetch` preferring `deskBridgeFetchJson`).
- **Remaining Surgical Boundary (P2, Owner-Gated Commit 1)**:
  - Boot hook adjacency: `L40565` (`syncVisualBriefFromBridge`) vs `L40566` (`state.vpcHost?.syncFromBridge()`, **MUST PRESERVE**).
  - End-sentinel adjacency: `state.vpcHost` closes immediately before `L54061` (`async function syncVisualBriefFromBridge(options = {})`). In Phase 3 Commit 1, insert `// EGD-VPC-HOST-END` immediately before `L54061` and repoint the `12` overlay slice tests before removing `syncVisualBriefFromBridge`.

### 1.2 Resolved P0 #2: Unified Hardened `sanitizeCanvasContext` (`EGDeskTextSanitizer.sys.mjs` + `codex-bridge-server.mjs`)
- **Verified Exact Line Numbers (`e645ff89`)**:
  - Single source of truth: `apps/firefox-ui-demo/overlay/resources/EGDeskTextSanitizer.sys.mjs` (`toWellFormedString`, `clipWellFormedText`, `maskExtendedSecrets`, `sanitizeCanvasContext`).
  - Bridge server direct import: `apps/firefox-ui-demo/helper/codex-bridge-server.mjs:L84` (`import { sanitizeCanvasContext } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'`), with **zero import from `egdesk-brief-schema.mjs` or `EGDeskBriefSchema.sys.mjs`**.
  - Active bridge callers: `L1985` (`vpcBroker.deskInspector`) and `L2067` (`handleDeskToolsHttp.getOfflineContext`).
- **Remaining Surgical Boundary (P2, Owner-Gated)**:
  - `codex-bridge-server.mjs:L28` imports `extractVisualBriefCanvasContext` from `./codex-bridge-http.mjs` (keep or alias to `extractDeskCanvasContext` in Phase 3).
  - `/health` (`L2264, L2268`) and capabilities (`L2493`): remove only `visualBrief` / `briefApi` while preserving adjacent `deskTools`, `deskApi`, `agentWiki`, and `vpc`.

### 1.3 Other P2 Production Boundaries (`e645ff89`)
- `apps/firefox-ui-demo/overlay/resources/EGDeskCanvasLayout.sys.mjs:L1255`: `PLACEMENT_ARTIFACT_KINDS` includes `'brief'`, `'briefing'`, `'visual-brief'` (harmless snapshot tolerance; keep `'briefing'`).
- `apps/firefox-ui-demo/overlay/resources/EGDeskVisualAudit.sys.mjs:L584`: checks `childClasses.has('egd-vbrief-quad-dot')` alongside `egd-widget-quad-dot` / `quad-dot` (pure string check, zero file/import coupling).
- `apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs:L148-150`: remove only `L148` (`'EGDESK_VISUAL_BRIEF'`), preserving `L149` (`'EGDESK_DESK_TOOLS'`) and `L150` (`'EGDESK_VPC'`).

### 1.4 `overlay/CSS/eg-desk-surface.uc.css` (`44,841L` Total) - Zero New Couplings
- Frozen contract `L1..L17856`: **`0B` diff** vs `507b8830`.
- Contiguous legacy block (`EGD-DESIGN-V9-VISUALBRIEF`): `L25883..L27509` (`0B` diff).
- Mixed legacy block (`PHASE3CRAFT..PASSC`): `L27511..L36380` (`0B` diff).
- Active post-legacy sections (`CANVASTOOLS..VISQAFIX`): `L36382..L44839`; all Round 2026-12-17 CSS lines sit strictly inside `EGD-DESIGN-V9-VISQAFIX` (`L41522..L44839`) with `0` legacy Visual Brief selectors.

---

## 2. Reconciled Phase 3 Test Blast Radius (`507b8830..e645ff89`)

Across all `78` test files touched in Round 2026-12-17 (`65` added, `13` modified):

1. **12 overlay/E2E suites slicing `state.vpcHost` via `syncVisualBriefFromBridge` end-marker** (repoint to `// EGD-VPC-HOST-END` in Phase 3 Commit 1):
   - Part I (`5`): `egdesk-wave2-overlay-spatial-audit-vpc.test.mjs`, `egdesk-wave22-security-endurance-audit.test.mjs`, `egdesk-wave23-chaotic-journeys-e2e.test.mjs`, `egdesk-wave30-cold-restart-fixes.test.mjs` (also updates `L202` boot-hook regex), `egdesk-wave31-overlay-fixes.test.mjs`
   - Part II (`4`): `egdesk-live-wave39-real-130thread-migration-firefox-e2e.test.mjs`, `egdesk-wave48-vpc-chat-and-manager-ui.test.mjs` (also drops `L529`/`L1178` transitional `briefFetchJson` assertions when `briefFetchJson` is removed), `egdesk-wave52-overlay-security-and-polish.test.mjs`, `egdesk-wave52r-audit-and-firefox-fixes.test.mjs`
   - Part III (`3`): `egdesk-wave65a-overlay-vpc-audit-and-perf.test.mjs:L548`, `egdesk-wave68b-audit14-overlay-races-and-toast-fixes.test.mjs:L481`, `egdesk-wave72b-audit16-flyfx-flap-preserve-and-polish.test.mjs:L434`
2. **1 HTTP suite asserting `/health.visualBrief` & `/health.briefApi`**:
   - `scripts/egdesk-wave2-spatial-audit-vpc-http.test.mjs`
3. **1 Part II transitional re-export parity suite**:
   - `scripts/egdesk-wave45-vpc-persistence-chat-and-sanitizer.test.mjs` (remove legacy re-export assertions when `EGDeskBriefSchema.sys.mjs` & `egdesk-brief-schema.mjs` are deleted while keeping `EGDeskTextSanitizer.sys.mjs` tests intact)
4. **1 Part II bridge route-preservation guard suite**:
   - `scripts/egdesk-wave46-bridge-vpc-broker-and-gemini-audit.test.mjs` (keep `L344-348` negative `doesNotMatch` verifying `codex-bridge-server.mjs` no longer imports `egdesk-brief-schema.mjs`; remove `L350-351` `createVisualBriefStore`/`createVisualBriefHttpHandler` assertions when legacy bridge routes are deleted in Phase 3 Commit 2)
5. **1 non-breaking Round 2026-12-17 suite** (zero breakage on deletion):
   - `scripts/egdesk-wave32-broker-deep-hardening.test.mjs` (comment-only)
6. **1 pre-existing modified MCP test**:
   - `helper/egdesk-mcp-stdio.test.mjs` - post-Phase-3 unified action count will be **`9`** (`7 desk + 2 card`, up from `8` due to `desk_audit_visual`).
7. **49 newly added Round 2026-12-17 test suites** (incl. Part III live E2E Waves 67/67B/69/71 and unit/security Waves 63/63B/64/65B/66/68A/70/72A/74): **`0` legacy Visual Brief couplings** (`12 + 1 + 1 + 1 + 1 + 49 = 65` newly added suites total).

---

## 3. Phase 3 Readiness Verdict (`e645ff89`)

- **Runtime P0 Blockers**: **`0`** (both v1 P0 blockers resolved in Part II and `0` new production couplings added in Part III).
- **Frozen Contracts (`507b8830..e645ff89`)**: **`0B` diff** across all 6 frozen contracts.
- **Next Gate**: Strictly awaiting explicit owner sign-off to execute the 4-commit decommission blueprint (`EGDESK_PHASE3_LEGACY_BRIEF_DECOMMISSION_PLAN.md`). No legacy Visual Brief files have been deleted.
