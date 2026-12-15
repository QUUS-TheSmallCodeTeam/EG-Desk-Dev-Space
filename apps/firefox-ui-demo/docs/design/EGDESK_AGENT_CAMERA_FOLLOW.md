# EG-Desk Live Agent Camera Follow & Multi-Level Spatial Choreography

- **Status**: Canonical Design Spec (Wave 4-B)
- **Owner Modules**:
  - `apps/firefox-ui-demo/overlay/resources/EGDeskAgentCameraFollow.sys.mjs`
  - `apps/firefox-ui-demo/overlay/resources/EGDeskPreziTour.sys.mjs`
- **Verification Suite**: `apps/firefox-ui-demo/scripts/egdesk-agent-camera-follow.test.mjs`
- **Surface Integrator Target**: `apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js` + `apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css` (`EGD-DESIGN-VIRTUAL` block only)

---

## 1. Product North Star

EG-Desk separates **working alongside an agent** from **watching an agent work**:

1. **Silent Background Execution by Default**: When the user asks an agent to inspect pages, compare documents, or run browser actions while the user is reading or editing elsewhere on the Desk, the agent works quietly in the background. It **never** steals the viewport camera, never forces focus jumps, and never interrupts the user's current context.
2. **Explicit Opt-In "Watch Agent Work"**: Whenever the user wants to watch the agent's live spatial journey across the Canvas, clicking Chat's `.egd-codex-working-bubble` (`...`) toggles **Agent Camera Follow** on. The camera smoothly glides to the card the agent is currently inspecting, follows calm scroll cues as the agent reads, highlights the active target card, and sweeps smoothly to the next card in sequence.
3. **Zero-Friction Immediate Yield**: The user ALWAYS owns the camera. The very first wheel tick, pointerdown, canvas drag, pinch/zoom, or `Escape` key immediately detaches follow mode, cancels any in-flight glide, clears the active highlight, and hides the follow pill while the agent continues its task uninterrupted in the background.
4. **Multi-Level Spatial Choreography**: Moving between cards or nested frames does not snap in jarring linear jumps. Transitions travel along a smooth 3-phase parabolic camera arc (**zoom-out overview -> curved pan -> zoom-in detail**) grounded in a 5-level spatial hierarchy (`Desk -> Board -> Entity Frame -> Card -> Detail`).

---

## 2. Opt-In Trigger & Lifecycle

### 2.1 Entry & Exit Controls

| Trigger | Action | Reason Code |
|---|---|---|
| Click Chat `.egd-codex-working-bubble` (`...`) while OFF | `toggleFollowing({ agentName, runId, label })` -> enters follow mode | `start` |
| Click Chat `.egd-codex-working-bubble` (`...`) while ON | `toggleFollowing()` -> detaches follow mode cleanly | `'toggle'` |
| Click `[그만 보기]` button (`data-testid="agent-follow-stop"`) on floating pill | `stopFollowing('pill-button')` | `'pill-button'` |
| Any user `wheel`, `pointerdown`, `drag`, `pan`, `zoom`, `touchstart`, `pinch`, `focus` | `onUserInput(reason)` -> immediate detach | `reason` |
| Keyboard `Escape` | `onUserInput('escape')` -> immediate detach | `'escape'` |
| Agent emits `{ type: 'done' }` | `stopFollowing('done')` -> auto-clean finish | `'done'` |

### 2.2 Background Silence & Mid-Run Catch-Up

- When `following === false`:
  - `onAgentStep(step)` returns `{ handled: false, ignored: true, reason: 'not-following' }`.
  - Zero calls to `setCameraTarget`, zero DOM mutations on card highlight attributes, zero pill mounting or visibility changes.
  - Only the latest non-`done` background step is remembered in memory (`lastBackgroundStep`).
- When the user clicks `.egd-codex-working-bubble` mid-run (`catchUpOnStart: true`):
  - If `lastBackgroundStep` matches the run (or no `runId` filter is set), the controller immediately glides to that active card so the user sees where the agent is right now without waiting for the next step event.
- If `session.runId` is specified and an incoming step carries a different `runId`, that unrelated run's step is safely ignored (`reason: 'run-mismatch'`).

---

## 3. Live Agent Step Event Stream Contract

The controller consumes normalized step objects via `onAgentStep(rawStep)`. Both canonical step names and upstream browser-agent op aliases (e.g. from `EGDeskBrowserStepsView` / `browser.task.step`) normalize cleanly via `normalizeAgentFollowStep(raw)`:

```js
{
  type: 'focus-card' | 'scroll-card' | 'click-target' | 'done',
  cardId: 'egd-browser-card-12',
  cardRect: { x: 420, y: 180, width: 920, height: 640 }, // optional if resolveCardRect(cardId) is wired
  scrollDeltaY: 480,                                     // used by 'scroll-card' (+down / -up)
  targetRect: { x: 120, y: 310, width: 160, height: 40 },// optional sub-region for 'click-target'
  label: 'Supabase 로그 확인 중',                        // concise human task caption
  agentName: 'Codex',                                    // optional actor label
  runId: 'run-42',                                       // optional run scoping key
}
```

### Step Semantics

1. **`focus-card`** *(aliases: `agent-focus-card`, `focus`, `observe`, `read`, `navigate`)*:
   - Clears previous card highlight attributes (`data-agent-follow-target`, `data-agent-follow-scroll`, `data-agent-follow-action`) and applies `data-agent-follow-target="true"` to the new active card.
   - Computes target framing camera via `computeCardFollowCameraTarget({ cardRect, viewport, currentCamera })` (padding `56px`, readable zoom band `0.55..1.15`, preferred `0.95`).
   - Plans a parabolic spatial camera arc (`planPreziCameraArc`) from current camera to target camera and dispatches smooth glide (or instant cut under reduced motion).
   - Updates the floating pill task caption.
2. **`scroll-card`** *(aliases: `agent-scroll-card`, `scroll`)*:
   - If the scrolled card differs from the currently framed card, glides to frame it first.
   - Computes a calm scroll cue via `computeScrollFollowCue({ cardId, scrollDeltaY, reducedMotion })` (`direction: 'down' | 'up'`, `durationMs` clamped `180..420ms`, or `0ms` under reduced motion).
   - Sets `data-agent-follow-scroll="down" | "up"` on the active card element and invokes `onScrollCue(scrollCue, step)` so the surface can animate the inner browser/document scroll smoothly.
3. **`click-target`** *(aliases: `agent-click-target`, `click`, `fill`, `submit`)*:
   - Frames the card if not already active, keeps `data-agent-follow-target="true"`, sets `data-agent-follow-action="click"`, and invokes `onClickCue({ cardId, targetRect, label, reducedMotion }, step)` so the surface can paint a subtle target pulse.
4. **`done`** *(aliases: `finish`, `complete`, `completed`)*:
   - Ends follow mode cleanly (`stopFollowing('done')`), clearing all highlights and hiding the floating pill.

---

## 4. Floating Follow Pill & Visual Cues

- **Element**: `#egd-agent-follow-pill[data-testid="agent-follow-pill"]`
- **Semantics**: `role="status"`, `aria-live="polite"`, `data-reduced-motion="true" | "false"`
- **Copy Format**:
  - Label span (`.egd-agent-follow-pill-label`): `"에이전트 따라보는 중 · <현재 작업> · ESC로 해제"`
  - Stop button (`.egd-agent-follow-stop-btn[data-testid="agent-follow-stop"]`): `"그만 보기"`
- **Card Highlight Attributes**:
  - `data-agent-follow-target="true"` on the single active target card (soft calm perimeter glow in `EGD-DESIGN-VIRTUAL` CSS; removed immediately on card switch, `done`, or user yield).
  - `data-agent-follow-scroll="down" | "up"` during active scroll cues.
  - `data-agent-follow-action="click"` during click cues.

---

## 5. Multi-Level Spatial Choreography (`EGDeskPreziTour.sys.mjs`)

### 5.1 Five-Level Spatial Hierarchy

`PREZI_HIERARCHY_LEVELS`:

1. `desk` (`책상`, zoom `< 0.35`, ideal `0.28`): Multi-board overview of the entire workspace.
2. `board` (`보드`, zoom `0.35..0.58`, ideal `0.46`): Active project board containing Entity Frames and standalone cards.
3. `entity-frame` (`엔티티 프레임`, zoom `0.58..0.84`, ideal `0.72`): Semantic Ontology container (e.g. `서버`, `결제`) grouping live Browser/File/Terminal cards.
4. `card` (`카드`, zoom `0.84..1.35`, ideal `1.0`): Individual interactive Browser, Chat, File, Terminal, Memo, or Brief card.
5. `detail` (`세부 영역`, zoom `>= 1.35`, ideal `1.55`): Zoomed-in sub-region, code excerpt, or diagram stage inside a card.

Helpers: `createHierarchyNode`, `buildHierarchyPath`, `stepHierarchyUp`, `stepHierarchyDown`, `findHierarchyCommonAncestor`, `resolveHierarchyLevelForZoom`, and `planHierarchyTransition`.

When navigating between two sibling cards inside different Entity Frames, `planHierarchyTransition` computes their **Lowest Common Ancestor (LCA)** (the parent `Board`) and sets the arc's `apexZoomOverride` to the LCA's ideal zoom so the camera naturally rises just high enough to show the spatial relationship before descending into the destination frame.

### 5.2 Three-Phase Parabolic Camera Arc

`planPreziCameraArc({ fromCamera, toCamera, viewport, reducedMotion })` + `samplePreziArc(arc, t)`:

1. **Phase 1 (`zoom-out`, `t in [0, 0.32)`)**: Eases smoothly (`easeInOutCubic`) in log-zoom space from `fromCamera.zoom` toward `apexZoom`.
2. **Phase 2 (`pan`, `t in [0.32, 0.68)`)**: Sweeps the focal point along a gentle quadratic Bezier curve across the overview altitude (`controlWorld` arches slightly upward to avoid mechanical axis slides).
3. **Phase 3 (`zoom-in`, `t in [0.68, 1.0]`)**: Eases smoothly from overview altitude down into `toCamera.zoom`, guaranteeing exact convergence to `toCamera` at `t = 1`.
4. **Short-Distance Restraint**: When `fromCamera` and `toCamera` are already close (local pan or in-place zoom), `apexZoom` stays at `Math.min(from.zoom, to.zoom)` with zero artificial zoom dip.

### 5.3 Smooth Bezier SVG Hierarchy Connectors

`computeHierarchyConnectorPath(parentRect, childRect, options)` computes cubic Bezier SVG paths (`M x1 y1 C cx1 cy1, cx2 cy2, x2 y2`) linking parent and child rectangles:

- **Horizontal layout**: Opposing left/right midpoints with horizontal tangent handles.
- **Vertical layout**: Opposing top/bottom midpoints with vertical tangent handles.
- **Nested layout** (child rect inside parent rect, e.g. Card inside Entity Frame): Anchors from parent header rail to child top edge with non-degenerate vertical-to-horizontal tangent handles so nested visual links remain legible.

---

## 6. Accessibility & Reduced Motion

- Respects `prefers-reduced-motion: reduce` (or explicit `reducedMotion: true` option):
  - `planPreziCameraArc` collapses to `{ reducedMotion: true, durationMs: 0, phases: [{ name: 'instant', start: 0, end: 1 }] }`.
  - `samplePreziArc(arc, t)` returns `toCamera` immediately for all `t in [0, 1]`.
  - `EGDeskAgentCameraFollow` dispatches `setCameraTarget(target, { immediate: true, durationMs: 0 })` and scroll cues with `durationMs: 0`.
  - Floating pill sets `data-reduced-motion="true"`.
- Keyboard accessibility: `Escape` detaches follow mode cleanly without leaving focus trapped; `[그만 보기]` is a native `<button type="button">`.

---

## 7. Surface Integration Contract (Wave 4-C Checklist)

1. Instantiate `createAgentCameraFollowController({ document, getViewport: safeViewportRect, getCamera, setCameraTarget: state.setCanvasViewportTarget, resolveCardElement, resolveCardRect, onScrollCue, onClickCue })` once in `eg-desk-surface.uc.js`.
2. Wire `.egd-codex-working-bubble` click handler to `followController.toggleFollowing({ agentName, runId, label })` (updating tooltip/active indicator state via `AGENT_FOLLOW_COPY`).
3. Call `followController.attachInputListeners(viewport)` (or call `followController.onUserInput(reason)` inside existing wheel/pointerdown/drag/Escape handlers) so user camera ownership is unconditional.
4. Forward live `browser.task.step` / agent step frames to `followController.onAgentStep(step)`.
5. Add styling for `#egd-agent-follow-pill` and `[data-agent-follow-target="true"]` strictly inside the `EGD-DESIGN-VIRTUAL` CSS block (L25208+) with zero `!important` and zero raw hex/rgb literals.

---

## 8. Focus-View Camera-Only Zoom Coexistence & Harness Note (2026-12-15)

- **What changed**:
  - Single-card Focus View (`mode === 'focus'`) and Maximize (`mode === 'maximized'`) now use pure camera pan/zoom framing via `EGDeskCameraFocus.sys.mjs` (temporary name, pending approval; commits `cb4d0455`, `b5a20327`, 레인 `p2f-camera-focus-flag-cap`) rather than resizing the card to 1x viewport size, keeping card world coordinates immutable and surrounding cards visible. `focusStageSyncFrame` calls `CameraFocus.shouldUseCameraOnlyFocus` directly (레인 `p2f-camera-focus-flag-cap`), and `computeCameraFocusPose` caps upward zoom at `CAMERA_FOCUS_ZOOM_CAP = 2` (temporary name; large cards can still zoom below `1x` to fit). When Layer 2 card chrome (`EGDESK_CARD_CHROME_LAYER`, temporary name, default ON) is enabled, `computeCameraFocusPose` reserves top clearance (`32px` bar + `4px` top gap) via `applyChromeBarTopClearance`. In-flight `focusStageAnimator` glides cancel immediately on user wheel, key, `Escape`, or exit actions (matching Section 1 user camera ownership). See [`../VIEWPORT_LAYOUT_INTERACTION_MODEL.md`](../VIEWPORT_LAYOUT_INTERACTION_MODEL.md) for the full camera-only focus contract.
  - 2-pane Focus Split top clearance (`splitbar`): When Layer 2 card chrome is enabled (`cardChromeLayerOn()`), `!state.surface.initialBrowserFocus`, and at least one split pane is not chromeless, `focusStageSyncFrame` reserves `32px` (`CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX`, `topGap: 0`) via `CameraFocus.applyChromeBarTopClearance` before calling `FocusStage.computeCrispFocusSplitFrames` and stores `split._lastSafeRect = splitSafe`, keeping both split panes' chrome bars inside the viewport and clickable.
  - Test harness alignment (`f1-camera-follow`, commit `6059c606`): `apps/firefox-ui-demo/scripts/egdesk-agent-camera-follow.test.mjs` now supplies `TAG: '[eg-desk-surface]'` and a no-op `ChromeUtils: { importESModule: () => ({}) }` stub inside `followSurface()` so sliced zoom/pan tests run cleanly alongside the card scroll rail `importESModule` call.
- **Flags & defaults**:
  - `EGDESK_CAMERA_FOCUS_ZOOM` (temporary name, pending approval; `helper/codex-bridge-server.mjs`, registered in `BRIDGE_COMPOSITION`): **default ON**, opt out via `=off/0/false/no/disabled` (capability `cameraFocusZoom`, temporary name; omitted when off). When off, Focus View and Maximize revert to the pre-P2 1x crisp focus stage (`FocusStage.computeCrispFocusFrame`), decided once per focus session (`_cameraFocusZoom`). The camera zoom path also requires the Virtual look to be on (`designVirtualWatch.isOn()`, Lane LOOKOFF2FIX, same principle as `cardChromeLayerOn`): with the look off the 1x crisp focus stage is used regardless of this flag.
  - `CAMERA_FOCUS_ZOOM_CAP` (temporary name, pending approval): **`2`**.
  - Top clearance reads `EGDESK_CARD_CHROME_LAYER` (temporary name, pending approval; default ON, opt out `=off/0/false/no/disabled`).
- **Related modules & tests**:
  - Modules: `apps/firefox-ui-demo/overlay/resources/EGDeskCameraFocus.sys.mjs` (temporary name, pending approval), `apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`, `apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css` (`EGD-DESIGN-V9-CAMFOCUS`, temporary name, pending approval), `apps/firefox-ui-demo/helper/codex-bridge-server.mjs`, `apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs`.
  - Tests: `apps/firefox-ui-demo/scripts/egdesk-camera-focus.test.mjs`, `apps/firefox-ui-demo/scripts/egdesk-agent-camera-follow.test.mjs`, `apps/firefox-ui-demo/scripts/egdesk-round-m-off-path.test.mjs`.
- **Known limitations**:
  - `EGDeskCameraFocus` is excluded for `initialBrowserFocus === true` and 2-pane Focus Split (`hasSplit === true`, which continues to resize cards via `EGDeskFocusStage.sys.mjs`, now using the `32px` top-cleared `splitSafe` rect when Layer 2 chrome is active).
  - Inside `egdesk-agent-camera-follow.test.mjs`, `ChromeUtils.importESModule` returns `{}` so scroll rail behavior is not exercised by that suite (covered separately by `scripts/egdesk-card-scroll-rail.test.mjs`).
- **Pending owner decisions**:
  - Final naming and default cap approval for temporary identifiers (`EGDESK_CAMERA_FOCUS_ZOOM`, `cameraFocusZoom`, `CAMERA_FOCUS_ZOOM_CAP = 2`, `EGDeskCameraFocus`, `egd-camera-focus-active`, `EGD-DESIGN-V9-CAMFOCUS`).
