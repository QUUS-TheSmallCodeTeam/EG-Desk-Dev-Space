# EG-Desk Dual Chat Side Space Stack & Browser-First Launch Contract

- **Status**: Canonical Design Spec (Wave 4-B, documenting Wave 3-B modules + Wave 4 IA contract)
- **Owner Modules**:
  - `apps/firefox-ui-demo/overlay/resources/EGDeskSideDock.sys.mjs`
  - `apps/firefox-ui-demo/overlay/resources/EGDeskFirstRun.sys.mjs`
  - `apps/firefox-ui-demo/overlay/resources/egdesk-start.html`
  - `apps/firefox-ui-demo/overlay/resources/egdesk-start.js`
- **Verification Suites**:
  - `apps/firefox-ui-demo/scripts/egdesk-first-run.test.mjs`
  - Side-Dock Focus-Stage & Stack unit tests in `apps/firefox-ui-demo/scripts/`

---

## 1. Dual Chat Spatial Semantics: Canvas Group Room vs Side Space Strip

A core design law of EG-Desk is **One Job, One Home** with clear spatial meaning. Chat is not duplicated arbitrarily across two places; **Canvas Chat** and **Side Space** play deliberately distinct spatial roles:

| Dimension | Canvas Chat (2D Spatial Group Room) | Side Space (`#egd-side-dock`, Vertical Strip) |
|---|---|---|
| **Spatial Mental Model** | **Project / Board Group Room** anchored directly beside the Browser, File, Terminal, and Entity Frame cards it discusses | **KakaoTalk-style Personal / Quick Communication Strip** docked cleanly at viewport edge |
| **Scale & Camera Behavior** | Moves and zooms with the 2D infinite Canvas (`0.22x..2.0x`), framed alongside evidence cards during Spatial Flow tours and Agent Camera Follow | **Always 1.0x crisp native scale**, immune to canvas pan/zoom, and remains accessible even during full-viewport Browser Focus Mode |
| **Multi-Item Composition** | Spatially arranged side-by-side or grouped inside Entity Frames on the 2D plane | **Vertical Stack (`stack`)** or **Tabbed (`tabs`)** narrow column (`320px..640px`, default `420px`) |
| **Typical Contents** | Board-scoped deep research threads, shared task context, multi-card agent runs | Quick Agent DM + Scratch Memo + Live Visual Brief stacked vertically for constant side-by-side reference |
| **Zero-Loss Handoff** | Click "사이드에 고정" (or drag card to viewport right/left snap edge) -> moves live DOM node into Side Space while remembering exact Canvas `(x, y, width, height)` | Click "캔버스로 보내기" -> restores live DOM node (including active terminal PTY, editor cursor, or chat scroll position) back to its saved Canvas rect |

### Why Both Exist Without Feeling Like "AI Slop"

- When the user zooms out to organize a large Board, a Canvas Chat card shrinks with its project cluster like a room on a floor plan.
- Meanwhile, the Side Space stays crisp at 1.0x along the right (or left) edge like a narrow column of KakaoTalk chat/note windows, letting the user chat, jot a memo, or scan a Visual Brief while navigating the Canvas or reading a full-screen Browser page in Focus Mode.

---

## 2. KakaoTalk-Style Vertical Stack Side Space (`EGDeskSideDock.sys.mjs`)

### 2.1 Dual Layout Modes (`tabs` vs `stack`)

`EGDeskSideDock` supports two persisted layout modes (`SIDE_DOCK_LAYOUT_MODES = ['tabs', 'stack']`):

- **`tabs` mode**: Classic single-visible-pane inspector showing 1 active card at a time with top tab switching (`Alt+[` / `Alt+]`, arrow keys, Home/End).
- **`stack` mode (KakaoTalk Vertical Stack)**: Displays up to **`SIDE_DOCK_STACK_MAX_VISIBLE = 3`** pinned cards simultaneously in one vertical column (for example: quick Chat on top, Memo in the middle, Visual Brief at the bottom).

### 2.2 Vertical Stack Layout Mechanics

1. **Visible Window Selection (`computeSideDockStackVisibleIds`)**:
   - When `<= 3` cards are pinned, all pinned cards appear in the vertical stack in pin order.
   - When `> 3` cards are pinned, the stack renders a contiguous 3-card window that **always includes `activeTabId`** so clicking any overflow tab brings it immediately into the visible vertical stack without losing order.
2. **Accordion Collapse Headers (`stackCollapsedIds`)**:
   - Each stacked pane header exposes a crisp collapse/expand toggle (`스택 카드 접기` / `스택 카드 펼치기`).
   - Collapsed panes fold to a compact single-line header strip while remaining mounted and clickable; expanded panes automatically redistribute the remaining vertical height.
3. **Draggable Horizontal Splitters & Normalized Weights**:
   - Between every adjacent pair of expanded stack panes sits a horizontal splitter (`스택 패널 높이 조절`).
   - `normalizeSideDockStackWeights(ids, savedWeights, minRatio)` guarantees all expanded pane flex weights sum to `1.0` while enforcing a floor of `SIDE_DOCK_STACK_MIN_RATIO = 0.15` (15%) per pane so no pane can ever collapse accidentally to an unusable sliver.
   - `resizeSideDockStackPair(weights, upperId, lowerId, deltaRatio)` transfers height smoothly between adjacent panes via pointer drag or keyboard (`ArrowUp` / `ArrowDown` stepping by `0.05`, `Shift+Arrow` by `0.10`, double-click resetting to equal split).
4. **Viewport Coexistence & Popover Containment**:
   - `sideDockReservedWidth({ open, collapsed, width, viewportWidth })` informs both the 2D Canvas camera framing (including Agent Camera Follow & First Desk Reveal) and full-viewport Focus Mode (`.egd-card-focus-stage.egd-side-dock-open`) so content never hides behind the Side Space.
   - `computeSideDockMenuBounds(dockRect, options)` keeps all menus/popovers opened inside Side Space strictly inside the panel bounds with `0px` spill onto the Canvas.
5. **Cross-Restart Persistence**:
   - Persisted under `SIDE_DOCK_PREF_KEY` (`egdesk.sideDock.v1`) via `normalizeSideDockPrefs`, storing `width`, `collapsed`, `side` (`'right' | 'left'`), `layoutMode`, `stackCollapsedIds`, `stackWeights`, `pinnedCardIds`, `pinnedCards` (semantic descriptors: `id`, `kind`, `sourceKey`, `memoId`), and `activeCard`.
   - `matchSideDockDescriptor` re-binds live cards across browser restarts even when sequential DOM IDs change.

---

## 3. Browser-First Clean Launch & Purposeful Desk Reveal (`EGDeskFirstRun.sys.mjs`)

### 3.1 Launch Decision Rules (`shouldLaunchIntoBrowserFocus`)

A fresh or empty EG-Desk launch must **never** drop the user onto a lonely, empty gray canvas with confusing floating tutorial arrows. Instead, EG-Desk opens directly into a crisp **1.0x full-viewport Browser Focus Mode**:

| Session State | Launch Target | Rationale |
|---|---|---|
| Fresh install / zero saved session (`!deskSession && !legacyStore`) | **Browser Focus Mode (`1.0x`)** | Immediate utility: behaves like a calm, native macOS browser from second zero |
| Empty desk session (`isDeskSessionEmpty === true`, zero cards/strokes/boards) | **Browser Focus Mode (`1.0x`)** | Never confront the user with an empty void |
| Untouched start-page-only session (`isUntouchedStartBrowserOnly === true`, `hasEnteredDesk !== true`) | **Browser Focus Mode (`1.0x`)** | User has not yet revealed the Desk; preserve clean browser start |
| Explicit browser mode (`lifecycle.mode === 'browser'` or `initialBrowserFocus === true`) | **Browser Focus Mode (`1.0x`)** | Respect last explicit browser-first mode |
| Populated Desk session (saved cards, boards, strokes, or legacy items) | **Restore Saved Desk** | Returning users land straight back in their workspace |
| Crash recovery pending (`recoveryProtected === true`) | **Restore Desk (Recovery Flow)** | Never hide pending recovery behind first-run focus |

### 3.2 Browser Focus Launch Plan (`buildBrowserFocusLaunchPlan`)

When launching into Browser Focus Mode:

- `mode: 'focus'`, `zoom: 1`, `fullViewport: true`, `chromeHidden: true` (top rail, left rail, and bottom dock stay completely hidden).
- `suppressEmptyCanvasArrows: true` (no faint empty-canvas tutorial arrows).
- Loads `BROWSER_FIRST_DEFAULT_START_URI` (`chrome://userchrome/content/egdesk-start.html`) or reuses an existing untouched browser card (`reuseCardId`), focusing the URL input immediately (`focusUrlInput: true`).
- Zero Firefox software update popups (`app.update.*` disabled by Wave 1 launcher/userjs guardrails).
- The start page exposes a single calm `책상` (`exitDeskLabel`) affordance (`data-desk-entry="available"`) alongside standard browser browsing.

### 3.3 Purposeful Desk Reveal (`buildFirstDeskRevealPlan`)

When the user exits Focus Mode onto the Desk for the first time (clicking `책상`, pressing `Escape` / focus-exit, or zooming out):

1. **Preserve the Live Browser Card**: The webpage the user was just browsing shrinks smoothly into a balanced world-space card (`browserRect`, default up to `880x640` proportional to available workspace) centered inside the safe Canvas region (`zoom >= 0.75`, computed to fit cleanly inside top/left/bottom chrome and right reserved space).
2. **Never an Empty Lonely Desk**:
   - `suppressCanvasHintArrows: true` eliminates cluttered tutorial arrows.
   - On desktop viewports (`width >= 1024px`) when no other cards exist and Side Space has no existing tabs, the reveal plan recommends `sideDock.action: 'open-empty-quickstart'` with `recommendedLayoutMode: 'stack'` and ready quick-start triggers (`['chat', 'memo', 'ontology', 'brief']`), so the user immediately sees their live Browser card on the left and a calm 1.0x Side Space ready for Chat/Memo/Brief on the right.
   - If Side Space already has pinned tabs, `sideDock.action` is `'preserve'`.
   - On narrow viewports (`width < 1024px`) or when other cards already populate the Canvas, `sideDock.action` is `'ready-collapsed'` so the Canvas retains maximum breathing room.
3. **Calm Motion & Reduced Motion**:
   - Standard transition: `animate: true`, `durationMs: 220` (crisp native macOS reveal, zero bounce/stutter).
   - Under `prefers-reduced-motion: reduce`: `animate: false`, `durationMs: 0` (instant cut).

---

## 4. Non-Negotiable Anti-Slop Alignment

- **Zero Duplicate Chrome**: Side Space layout switching (`탭 보기` / `스택 보기`) lives exclusively inside `#egd-side-dock`'s own header, never duplicated on `#egd-desk-rail`.
- **Single Focus System**: Green traffic-light button on every card enters the same true 1.0x Focus Mode used by Browser-First Launch (`.egd-card-focus-active`), reserving Side Space width cleanly when open.
- **Calm Empty States**: Quiet, factual Korean copy (`EGDeskFirstRun.sys.mjs` & `EGDeskSideDock.sys.mjs`) with zero marketing slogans, zero tutorial modals, and zero empty-canvas arrow clutter.
