# Viewport Layout and Interaction Model

**Date**: 2026-05-19
**Status**: Product/runtime architecture decision note
**Scope**: EG-Desk Firefox shell, viewport chrome, safe area, HUD visibility, card presentation modes, runtime diagnostics

> **Terminology correction (2026-08-05):** `runPlayback` and `Run Playback`
> below are legacy implementation labels. Current product meaning is Answer
> Briefing under Contract §8 and Atlas `OBJ-038` / `AI-05`; viewport guidance is
> retained only where it implements the selected Briefing Step's Focus Scope.

**Approved desktop style (2026-10-20):** [screenshot](./egdesk-approved-desktop-style.jpg)
and [interactive HTML proposal](./egdesk-approved-desktop-style.html).
Preserve its *style* and recognisable shell roles, not its example content as
product truth. The Firefox runtime CSS owns the accepted `--egd-*` colors and
surfaces: wood `#E8E2D7` with restrained photographic grain, topbar
`#F9F8F4`, opaque window `#FFFEFA`, text `#252A26`/`#646A61`, sage
`#49634F`, fine borders `#DEDFD8`/`#EAEAE4`. Avoid mechanical HUD grids,
floating bottom content tabs, and always-on metric numbers.

---

## Core Sentence

```text
Canvas is the infinite work world.
Viewport is the user's current camera into that world.
Board is the active work region visible through the viewport.
Cards and annotations are canvas entities.
HUD, rail, dock, and bag are viewport chrome.
```

The viewport layer decides what the user sees now, what controls are allowed to overlap work, and who owns input.

It must not rewrite the saved canvas layout unless the user explicitly commits a layout change.

### 3층 화면 구조 (Layer Principle)

```text
층 1 캔버스(줌 따라감)             // #egd-canvas-layer: 카드 내용(대화 메시지·채팅 자체 메뉴·브라우저 주소창/본문·터미널·파일·메모·온톨로지)과 보드·주석
층 2 카드 크롬(화면 고정 크기, 카드 위치 추적) // #egd-card-chrome-layer (#egd-canvas-viewport 안, #egd-canvas-layer 밖): 이동 손잡이·카드 제목·창 버튼(집중 보기·핀·사이드 스택·닫기)·크기 조절 손잡이
층 3 데스크 HUD(화면 고정)          // #egd-desk-rail, #egd-dock, #egd-preset-bag, #egd-side-dock, #egd-zoom-indicator, #egd-hud
```

- 층 1(카드 내용)은 캔버스 카메라 줌을 그대로 따르며, 내용 영역(기존 헤더 줄 포함)의 `mousedown`은 카드 이동을 시작하지 않는다.
- 층 2(카드 크롬)는 `#egd-canvas-layer`의 `scale` 변환 밖에 두어 줌 배율(40%·100%·200% 등)과 무관하게 화면 기준 고정 높이·글자·버튼·크기 조절 히트 영역을 유지하고, 카드의 화면 사각형 위치만 따라간다. 카드 화면 폭이 120px 미만으로 작아지면 이동 손잡이만 남기고 접는다.
- 층 3(데스크 HUD)은 항상 층 2 위에 화면 고정으로 머물며, 사이드 독과 집중 보기 상태에서도 층 2와 충돌하지 않는다.
- 이름만 붙이는 라벨은 줌과 무관한 화면 고정 크기이고 붙은 대상의 화면 좌표만 따라간다(카드 크롬 레이어가 켜진 동안). 보드 영역 이름표는 0.8 같은 줌 경계 없이 영역 위쪽 가장자리에 같은 크기로 서고, 연결선은 캔버스에 두되 라벨 알약은 선 중점을 따라가며 같은 크기를 유지한다.
- 집중 보기의 자원 가젯은 층 3(데스크 HUD) 노드로 두고, 브라우저 카드 툴바(층 1) 안의 빈 자리 위치만 따라간다. 캔버스 안으로 옮기거나 줌 배율을 상쇄하지 않는다.

---

## Top Bar Meaning

The approved shell keeps a flush, full-width 52 px topbar: macOS window
controls and a compact EG-Desk/Board entry at left, working search in the
center, and account plus a tiny four-mark resource gadget at right. The Board
entry answers which work region is selected; the brand is not a profile hero
or a replacement for Board context. This newer visual decision supersedes the
older suggestion to make the entire topbar a large Board heading.

The resource gadget is viewport chrome, so Canvas pan/zoom never moves it or
changes focus when detail opens. Its real protected bridge values are scoped:
CPU across logical cores, memory as total minus OS-free **including reclaimable
cache**, disk storage of the EG-Desk data volume, and network receive/transmit
rates of the reported interface. No network percentage, no fabricated zero
while unavailable, and no login requirement for local host metrics. Details
appear on demand below the four quiet rings and close on Escape/outside
interaction. A sample older than 15 seconds is unmeasured, not a held value.

The left preset rail stays a narrow floating 64px surface over the Desk, with
line icon over 11px label and a distinct current Desk/file hierarchy. It is
not a fixed full-height sidebar. Preserve the actual preset entries and their
current behaviors; the proposal's smaller list is not a replacement catalog.
The bottom Dock retains **all** real tool groups and actions, but its icons
share one restrained outline grammar with the rail, topbar, and window headers.
The lower-left camera control is a 35px `− / percent / + / fit` group. Buttons
use the existing Canvas camera math, native keyboard activation, and do not
start a Canvas pan gesture. Fit only changes the camera to encompass current
visible Desk Windows; it does not rewrite their saved world coordinates.

---

<a id="viewport-agenda-detection"></a>
## Viewport Board Detection

When the viewport overlaps one or more Board regions, the top bar should resolve the visible Board context.

Default ranking:

```text
1. activeAgendaId if it is visible in the viewport
2. Board region with largest viewport intersection
3. Board containing the active card
4. most recently focused Board
5. Desk-level fallback
```

Display examples:

```text
EG-Desk Board
태화 5월 리포트
UI 리뷰 / 채팅 HUD
3 Boards in view
No active Board
```

If multiple Boards are visible, the top bar names the primary one alone. The others stand in view under their own names, and the tooltip lists them all.

Clicking the compact Board entry should open a Board switcher, not a Desk
selector by default. Selecting a Board changes the viewport camera into the
same Desk world; it does not remove other Boards or Chat views.

---

## Viewport Chrome

Viewport chrome is everything fixed to the screen rather than the canvas world:

```text
Viewport Board Rail   // top bar
Desk Minimap          // map of the wider canvas/Desk
Dock                  // bottom command surface
Preset Bag            // left quick-access surface
HUD                   // right contextual panel
Modal / Drawer        // temporary viewport overlays
Zoom indicator        // debug/product status depending on mode
Diagnostics panel     // developer/runtime inspection
```

Chrome is presentation state. It should be independent from committed Card/Board layout.

---

## Desk Minimap

The minimap is the user's map of the wider Desk/canvas.

The Viewport Board Rail answers:

```text
"What Board am I looking at right now?"
```

The Desk Minimap answers:

```text
"Where am I in the larger Desk?"
```

The minimap should show:

- current viewport rectangle
- Board regions
- card clusters
- active card
- maximized/focused card indicator
- offscreen result/playback targets when relevant

It should not be a second HUD. It should be a compact navigation affordance that can expand on demand.

Default states:

```ts
type MinimapMode =
  | "hidden"
  | "compact"
  | "expanded"
  | "focusTarget";
```

Policy:

```text
normal viewport
  -> compact minimap button or small minimap affordance

large canvas navigation / zoomed out work
  -> expanded minimap allowed

maximized card
  -> compact/off by default, but active maximized card/window is indicated in rail

focus fullscreen
  -> hidden, with temporary edge/shortcut reveal only if needed

run playback
  -> minimap can show the next/previous offscreen step target
```

Minimap interaction:

```text
click minimap button
  -> open compact/expanded minimap

click a Board region
  -> pan/zoom to that Board

drag viewport rectangle
  -> pan canvas

click active card marker
  -> focus active card

type a name in the minimap search
  -> open Boards and Views whose name matches, off screen included
  -> each row names its kind (Board / 브라우저 / 대화 / 파일 / 터미널 …) and,
     for a View, the open Board it belongs to
  -> choosing a row pans the camera only (no zoom, Board or run target change)

several targets under one press
  -> '이 위치의 N개' list, rows named the same way
```

Rail search Canvas results follow the same rule: a chosen card is activated and,
when it sits off screen, the camera pans to reveal it; its subtitle names the
open Board it belongs to.

The minimap should use Desk/canvas world coordinates and should not change saved card geometry.

---

## Safe Area

Safe area is the part of the viewport available for focused work.

```text
viewport bounds
- top Board Rail
- bottom Dock
- left Preset Bag
- visible HUD, if pinned
- modal/drawer exclusions
- margins
= safe work area
```

Safe area is used for:

- new card placement
- card focus
- maximize
- run playback focus steps
- empty-space search
- guided annotation focus

The minimap is viewport chrome, but compact minimap affordances should be excluded from safe-area subtraction unless expanded. A tiny minimap button should not shrink maximized cards.

Safe area should not be used to automatically move ordinary cards every time chrome changes. It is a placement and presentation policy, not a background layout mutator.

---

## Runtime Health Surface

Raw helper status should not be shown as always-visible product UI.

Bad product surface:

```text
헬퍼: 재연결 중
```

Reason:

- `helper` is an implementation detail.
- Always-visible reconnect text makes the product feel broken.
- Some helpers are optional or have graceful fallbacks.

Default policy:

```text
Global product UI
  -> hide helper/bridge/MCP implementation status

Affected card or tool
  -> show user-readable unavailable/retry state only when the feature is blocked

Diagnostics panel
  -> show detailed helper/bridge/MCP state for development and troubleshooting
```

Examples:

```text
Terminal helper down
  -> terminal card says "터미널 연결 중" or "터미널을 시작할 수 없습니다"

Codex bridge down
  -> chat composer says "AI 연결 재시도 중"

Gesture helper down
  -> no visible product status; fallback interaction remains active

Firefox MCP disconnected
  -> diagnostics only; never normal product UI
```

The always-visible helper reconnect pill should move behind diagnostics or be hidden outside development mode.

---

## Card Presentation Modes

Card presentation is viewport state, not saved card layout.

At semantic outline size, a live View remains mounted at the same world
geometry. Its screen-space proxy uses a centered type glyph plus a modest
readable title and source when known; clicking still focuses the original live
View. This visual treatment does not change the detail/outline/marker thresholds.

```ts
type CardPresentationMode =
  | "normal"
  | "maximized"
  | "focusFullscreen";
```

### Normal

```text
Card uses saved canvas/world geometry.
Viewport chrome remains visible.
HUD can open normally.
```

### Maximized

Maximized means the card uses the viewport's safe area while preserving restore geometry.

Policy:

```text
enter maximize
  -> save restoreRect and zIndex
  -> hide HUD by default
  -> keep Board Rail / Dock / Preset Bag visible
  -> fit card into safe area without HUD
  -> do not overwrite saved CardState geometry

exit maximize
  -> restore card rect and zIndex
  -> restore prior HUD state only if user explicitly had it open
```

HUD should be hidden, not minified. Minified HUD still takes visual attention and obstructs the intent of maximize.

Maximized state still needs a clear window/card indicator. Since the HUD is hidden, the user must be able to tell which card is currently maximized and how to exit or inspect it.

Preferred behavior:

```text
Viewport Board Rail
  -> shows active Board
  -> also shows maximized card title/type badge
  -> includes a compact "Maximized" state badge

Maximized card header
  -> may remain visible if it does not fight the content
  -> should expose restore/exit affordance

Focus fullscreen
  -> uses a minimal temporary indicator only on pointer move, shortcut, or edge hover
```

The indicator should identify the active card/window without becoming another HUD. It should be small, stable, and tied to viewport chrome.

Example:

```text
태화 5월 리포트 / Report Card · Maximized
EG-Desk Board / Terminal · Maximized
```

### Focus Fullscreen

Focus fullscreen means the card becomes the whole working screen.

Policy:

```text
enter focus fullscreen
  -> save restoreRect and zIndex
  -> hide HUD / Board Rail / Dock / Preset Bag
  -> card covers full viewport
  -> show only essential escape affordance if needed

exit focus fullscreen
  -> restore previous presentation mode
  -> restore viewport chrome
```

This is stronger than maximize and should be used for distraction-free work.

---

## HUD Visibility While Maximized

HUD should be hidden by default during maximize.

```ts
type HudPresentationMode =
  | "normal"
  | "hiddenForMaximize"
  | "peek"
  | "pinned";
```

### Hidden For Maximize

Default maximized state.

```text
HUD is absent from the visible viewport.
Card uses safe area as if HUD is closed.
```

### Peek

Temporary overlay.

Triggers:

- right edge hover
- agent/avatar/run chip click
- inspect shortcut
- notification click

Policy:

```text
HUD overlays the card
card is not resized
outside click / mouse leave / Esc hides HUD again
```

### Pinned

Explicit user choice.

Policy:

```text
HUD remains open
maximized card safe area is recalculated
restoreRect remains unchanged
```

Pinned HUD during maximize is allowed, but it must be explicit.

---

## Chrome Mode

```ts
type ViewportChromeMode =
  | "normal"
  | "maximizedCard"
  | "focusFullscreen"
  | "runPlayback";
```

Mode effects:

| Mode | Board Rail | Minimap | Dock | Preset Bag | HUD |
|---|---|---|---|---|---|
| `normal` | visible | compact | visible | visible | user state |
| `maximizedCard` | visible | compact/off | visible | visible | hidden by default |
| `focusFullscreen` | hidden | hidden | hidden | hidden | hidden |
| `runPlayback` | visible or compact | focus target | visible or compact | optional | hidden unless step needs it |

Run Playback may temporarily adjust chrome to keep the step target readable.

When `ViewportChromeMode` is `maximizedCard`, the viewport should expose the active maximized card/window identity through a compact indicator in the Board Rail or an equivalent edge affordance.

---

## Auto Layout Policy

Automatic layout should be conservative.

Do auto-place/reflow for:

- new cards
- focus existing card
- maximize / focus fullscreen
- Run Playback step focus
- annotation walkthrough focus
- pinned HUD while a card is maximized

Do not auto-move:

- ordinary user-placed cards
- accepted Board layout
- cards outside the active interaction
- saved geometry just because HUD opens/closes

This distinction prevents EG-Desk from feeling like it is fighting the user's spatial memory.

---

## Placement Operations

UX-05 (decision D-V5). Placement is the one layout mutation the user commits
explicitly; these operations make it precise and reversible without the
Canvas ever rearranging Views on its own.

```text
snap while dragging or resizing
  -> 24px grid, and the edges/centres of other Views and Board regions
  -> reach is 8 screen px (so 16 world px at 50%, 4 at 200%)
  -> a side-by-side neighbour docks 24px away instead of stacking
  -> Option/Alt held: no snap, for as long as it is held
  -> guide lines show on the snapped axis and fade right after release

layout undo
  -> one gesture (drag, resize, arrange, group) = one step, 50 steps kept
  -> ⌘/Ctrl+Z undoes, ⌘/Ctrl+Shift+Z redoes, only while the View bar
     (a card's title row), the Canvas or nothing has focus
  -> text inputs, Terminal and Browser content keep their own ⌘/Ctrl+Z
  -> a step whose Views moved, resized or closed since is dropped, not applied

[선택 N개 겹침 없이 정리]
  -> the selected Views keep their sizes and reading order and pack in rows
     24px apart inside the safe area; a group moves as one block
  -> Views not selected and other Boards' regions are obstacles

[그룹으로 묶기] / [그룹 해제]
  -> a visual bundle that moves and selects together (dashed frame)
  -> separate from Board membership; saved with the Desk, not with a Board
  -> closing a View drops it from its group; a group of one dissolves

[이동…] / [크기…]
  -> x, y or width, height typed in Canvas px, applied as typed (no snap)
  -> a group moves with the View; sizes never go below the View's minimum
```

The placement menu opens on right-click on a View bar, or on the empty
Canvas while something is selected.

Implementation anchors:

```text
EGDeskCanvasLayout.sys.mjs
  -> snapCanvasRect, snapGuideScreenBoxes, createLayoutHistory,
     arrangeWithoutOverlap, arrangeInVisibleArea, createCanvasGroup,
     dissolveCanvasGroups, canvasGroupFrames, parsePlacementInput (pure)

installCanvasPlacementOps()  (eg-desk-surface.uc.js, after installCanvasPanZoom)
  -> one layer over every card type's own titlebar/resize listeners:
     watches the dragged card's style during the pointer gesture and
     rewrites the raw rect to the snapped one before paint, moves the rest
     of the group, records the step; owns the menu, the dialog and ⌘/Ctrl+Z

serializeDeskSnapshot().groups / restoreDeskSession()
  -> groups travel with the Desk record (ids remapped on restore)
```

---

## Board Membership of Shapes and Keyboard Placement

CNV-03 (D-V1~V3, inferred default while the owner has not ruled on shapes):

```text
Board members      -> windows only (Browser, File, Chat, Terminal, memo, …):
                      one window, one Board; shown on its title row;
                      '○○에 넣기 / 빼기' and the drop suggestion apply
Canvas shapes      -> never Board members: no title-row Board label, no
                      넣기/빼기, no drop suggestion, not taken by
                      [선택한 화면 N개 저장]
a shape inside a Board area
                   -> seen there because of where it lies (position only);
                      it is saved with the Desk record (snapshot.shapes) and
                      moves only when the user moves it
older Board records with shape members (kind 'shape')
                   -> still restore as before; nothing new is written that way
```

UX-05 keyboard placement (D-V5), from a focused window title row (Tab
reaches the row; its buttons are the next Tab stop, arrows move between them):

```text
←↑→↓               -> one 24px grid cell (an off-grid window first lands on
                      the grid line ahead); [맞춤] off: plain 24px steps
Shift + arrow      -> five cells (120px)
Option/Alt + arrow -> 1px, no grid (the same release as dragging)
Shift + Space      -> add this window to the selection or take it out
                      (the keyboard path of Shift+click)
each press         -> one layout undo step; ⌘/Ctrl+Z on the row undoes it
```

Windows a Briefing is reading, then windows an Agent is working in, keep
their own off-screen edge dot before the nearest others fold into '+N'.

Rules: `overlay/resources/surface/EGDeskSurfaceKeys.mjs` (pure).

---

## Interaction Ownership

Input ownership is determined by gesture start, current viewport mode, and the
active Desk Window adapter policy. The common Desk Window Shell owns only titlebar,
window-control, resize-handle, focus, and presentation gestures. It does not
reinterpret an adapter's content gestures.

```text
card body
  -> card owns scroll/text/native interaction

card header
  -> card move / presentation toggle

canvas empty space
  -> canvas pan, zoom, marquee, or shape draw

HUD
  -> HUD scroll/click/input

Dock / Rail / Bag
  -> viewport chrome commands

Run Playback overlay
  -> previous/next/comment/add-to-next-Chat/exit controls
```

Wheel policy:

```text
wheel on native-content / document-ui card
  -> adapter content scroll

wheel outside card
  -> canvas pan/zoom policy

cmd + wheel
  -> active card command when explicitly owned; otherwise canvas-level command

wheel inside ontology stage
  -> ontology active-cell pan

cmd/ctrl + wheel inside ontology stage
  -> ontology active-cell zoom

time and layer changes
  -> click targets only

HUD peek overlay
  -> HUD owns wheel while pointer is inside HUD
```

Desk Window adapter policies:

| Policy | Windows | Viewport interaction rule |
|---|---|---|
| `native-content` | Browser, Terminal | content owns pointer, wheel, selection, and keys after card activation |
| `adapter-owned` | Ontology | stage owns its camera and semantic navigation gestures |
| `document-ui` | Settings | chrome-DOM controls own ordinary form and scroll input |

Shared conflict rules:

```text
gesture starts on titlebar
  -> shell move; adapter does not receive the drag

gesture starts on resize target
  -> shell resize; adapter receives only the resulting size notification

gesture starts in Desk Window body
  -> adapter policy wins; the Desk Window never moves

pan modifier starts on shell or permitted activation overlay
  -> Desk camera may claim the gesture

fullscreen/maximized Desk Window
  -> same ownership rules; presentation mode does not rewrite adapter input
```

Keyboard policy:

```text
focused input/terminal/card
  -> focused surface owns ordinary keys

global command shortcut
  -> viewport command layer

Esc
  -> closes topmost temporary state:
     HUD peek
     modal
     run playback overlay
     focus fullscreen
```

---

## Implementation Notes

Current implementation anchors:

```text
spawnDeskWindowShell()
  -> live shared Browser/Ontology window frame and lifecycle
  -> owns titlebar drag, eight-way resize, maximize/restore, sourceRef, and cleanup

safeViewportRect()
  -> should become the shared safe-area resolver

card fullscreen functions
  -> should split into maximized vs focusFullscreen semantics

installNativeGestureHelperBridge()
  -> should stop creating always-visible helper status in product mode

buildDeskRail()
  -> should become Viewport Board Rail
  -> should indicate active maximized card/window when CardPresentationMode is maximized
  -> existing minimap button should open the Desk Minimap, not a generic panel
```

The existing label `메인 데스크` should be treated as a temporary placeholder. The target behavior is Board-in-viewport display.

---

## Acceptance Checks

The model is aligned only if:

- The top bar tells the user which Board they are looking at, not merely which Desk exists.
- The minimap lets the user understand where the current viewport sits in the larger Desk.
- Helper/bridge/MCP internals are hidden unless a feature is blocked or diagnostics are open.
- Maximized cards hide HUD by default.
- Maximized card/window identity is still visible through a compact indicator.
- HUD peek overlays without reflow; HUD pinned reflows only the maximized card.
- Focus fullscreen hides all viewport chrome.
- Safe area is used for placement and presentation, not for arbitrary movement of user-placed cards.
- Snapping, arrange and groups change geometry only inside a user gesture or menu action, and every such change can be undone from the View bar.
- Card presentation state does not overwrite saved CardState world geometry.
- Run Playback can guide the viewport without flooding the canvas.

### 렌더 결과의 기계 판독은 배치 명령과 분리한다

[2D 작업면의 렌더 판정](./DESK_SPATIAL_AUDIT.md): 공용 Board의 화면 좌표 교차, 뷰포트/조상 잘림, 창과 동작별 포인터 표본을 구분한다. 구조화된 경고는 클릭·재배치·공개나 외부 Agent 전송 권한이 아니다.

---

## 라운드 2026-12-15 동작 반영 (코드·커밋 기준)

> 아래 식별자(환경변수·pref·모듈·CSS 블록 이름) 중 `임시 이름(승인 전)` 표기가 붙은 항목은 대표님 승인 전의 코드 작업 이름이며, 확정된 제품 기능 이름이나 새 화면 문구가 아니다.

### 카드 크롬 층(층 2) 및 화면 고정 오버레이·이름표 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `e69f850b`, `cb9b7c1a`, `ae5d4c7f`, `eb3b7629`, `b5a20327`, `939f09d6`, 레인 `quickbar-hide-1x`, `p1f-d-occlusion-lookoff`, `a11y-chrome-bar`, `lookoff-chrome-fix`, `perf-chrome-layers-6372`, `grip-drag-a11y-fix`, `reopen-chrome-close`, `p7-n1-n5`, `p1fe-overlay-occlusion`, `n4fix-hidden-header`, `fullfix-16ec`, `n4fix2-roving-pencil`, `railresize`, `sameframe`, `kbresize`, `focustab`, `r4h1-qbar-pin`, `n3optr-merged`, `flagtests`, `chromesmall`, `railtestfix`, `n6corner`, `grip50`, `qbarn2`, `r8bfix`, `edgedots-r`, 커밋 메시지 “fix A11Y merge that dropped the try opener”):
  1. **카드 크롬 층과 크롬 바**: `#egd-canvas-viewport` 안(`#egd-canvas-layer` 변환 밖)에 층 2 컨테이너 `#egd-card-chrome-layer`(`임시 이름(승인 전)`)를 두고 루트에 `data-egd-card-chrome-layer="1"`을 단다. 대상 카드마다 화면 기준 고정 높이 `32px`의 `.egd-card-chrome-bar`를 카드 위쪽 바깥(`bottom: 100%`, `dockInsideTop = false`)에 붙이고 8방향 크기 조절 영역(`.egd-card-chrome-resize`, 카드 화면 폭·높이 `48px` 이상일 때 표시)을 추적한다. 공통 판정 `cardHasVisibleChromeBar` / `isCardSemanticChromeHidden`(`p7-n1-n5`, `임시 이름(승인 전)`)은 기본적으로 `outline`·`marker` 시맨틱 축약 카드를 모두 크롬 바 대상에서 제외해 축소 순서(`detail -> outline -> marker`)에서 바가 다시 튀어나오지 않게 유지한다.
     - 화면 폭 단계: `< 120px`(`narrow`, 이동 손잡이만), `120..149px`(`tight`, 손잡이·제목·닫기), `150..259px`(`compact`, 손잡이·제목·집중 보기/최대화·닫기), `>= 260px`(`full`, 전체 버튼).
     - 이동·더블클릭은 손잡이·제목(`.egd-card-chrome-grip`, `.egd-card-chrome-title`, `[data-chrome-drag="1"]`)에서만 시작하며, 켜진 동안 `#egd-canvas-layer` 내부의 옛 창 단추·헤더 드래그·옛 크기 조절은 캡처 리스너와 가드로 차단한다.
     - 제목 추출은 `.egd-desk-window-identity strong`을 `.egd-desk-window-identity`보다 먼저 읽어 위젯/결과 카드에서 종류 배지가 제목에 붙는 현상을 막는다(`cb9b7c1a`).
     - 활성 카드 크롬 바(`.egd-card-chrome-item[data-active="1"] > .egd-card-chrome-bar`) 배경은 `var(--egd-surface-elevated)` 토큰(테두리 `var(--egd-outline)`)을 사용한다(레인 `p1f-d-occlusion-lookoff`).
     - **옛 제목 줄 요소 옮김과 위젯 제목 연필 단추 (`n4fix-hidden-header`, `n4fix2-roving-pencil`)**: 크롬 층이 카드 안 옛 제목 줄을 숨기는 동안(`legacyTitleRowHidden`), 기존 요소를 복제하지 않고 자리만 옮겨 둔다(`EGD-DESIGN-V9-N4FIX`, `임시 이름(승인 전)`). 보드 이름표(`.egd-desk-window-board`)와 보드 메뉴(`.egd-desk-window-board-menu`)는 `.egd-card-chrome-bar`의 `.egd-card-chrome-actions` 앞(층 2, `compact`에서 이름표 숨김, `tight`/`narrow`에서 둘 다 숨김)으로, 온톨로지 렌즈(`.egd-ontology-header-lens`)는 `.egd-card-header` 안 숨겨진 제목 줄 뒤(층 1)로 옮기며, 크롬 층이 꺼지거나 카드가 대상에서 빠지거나 첫 실행 브라우저 집중(`egd-initial-browser-focus`, `relocationFocusObserver`)에 들어가면 `restoreRelocatedNodes`가 원래 자리와 원래 `tabindex`로 되돌린다. 선택 플래그 `EGDESK_WIDGET_TITLE_EDIT_BUTTON=on`(`임시 이름(승인 전)`, 기본 꺼짐)이 켜지면 `.egd-widget-card-title`이 있는 위젯 카드 바에 연필 단추(`.egd-card-chrome-btn-edit-title`, `data-chrome-action="edit-title"`, 기존 문구 `'위젯 제목 편집'`, `tight`/`narrow`에서 숨김)가 생기고, 누르면 내부 `dblclick`으로 기존 위젯 제목 편집기(`.egd-widget-title-input`)를 열어 바 제목 자리로 옮긴다(`restoreWidgetTitleEditInput`로 종료·층 꺼짐 시 복원; 플래그 꺼짐 시 아무 요소도 만들지 않음).
     - **저배율 6px 손잡이 띠·24px 콤팩트 바 전환 (`n3optr-merged`, `grip50`)**: 선택 플래그 `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID=on`(`CARD_CHROME_LOWZOOM_HYBRID_FLAG`, `임시 이름(승인 전)`, 기본 꺼짐, capability `lowZoomGripHybrid: true`, 루트 속성 `data-egd-n3opt-d="1"`, `EGD-DESIGN-V9-N3OPTD`)이 켜지면, 줌 경계 이하(기본 `zoom <= 0.405`, `CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD = 0.405`)에서 비전체화면 카드에 `resolveLowZoomHybridMode`(`임시 이름(승인 전)`)를 적용한다(경계 초과 또는 전체화면은 기존 `normal` `32px`). 경계값은 선택 환경변수 `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD`(`임시 이름(승인 전)`, 미설정 시 생략 -> 기본 `0.405` 불변, `0.05~0.99` 소수 예 `0.505` = 50% 이하, capability `lowZoomGripHybridThreshold`, `parseLowZoomGripHybridThreshold` / `parseLowZoomHybridThresholdFlag` / `resolveLowZoomHybridThreshold`)로 바꿀 수 있다. 비활성·휴지 카드는 높이 `6px`의 간격-안전 상단 손잡이 띠(`data-chrome-low-zoom="rail"`, 폭 `48px`·`min-width: 28px`·`max-width: 56%`, 크기 조절 영역 숨김)만 표시해 이웃 카드 덮임을 막고, 활성·선택·호버(`mouseover`/`mouseout`)·키보드 포커스(`focusin`/`focusout`)·드래그/크기 조절 중인 카드(`isCardInteractiveForHybrid`)는 높이 `24px` 콤팩트 바(`data-chrome-low-zoom="compact"`, 손잡이·제목·`20px` 단추)로 확장한다. 저배율 `outline` 카드에는 상시, `marker` 카드에는 활성·선택·호버·포커스 시 바를 허용(`allowSemanticOutline` / `allowSemanticMarker`)하며 시맨틱 축약 카드는 크기 조절 핸들을 끈다. 카드별 실효 바 높이(`chromeBarHeights`)와 바 폭 하한(`resolveChromeBarMinWidth`: `compact` `104px`, `rail` `28px`, `normal` `32px`, `chromeBarMinWidths`, R4-L8)은 `computeChromeOcclusion`과 `EGDeskCardChromeOverlays`(`barHeightForCard`, `barMinWidthForCard`, 빠른 작업 막대 위치·오버레이 가림 계산)에 공유되고, `EGD-DESIGN-V9-N3OPTD`가 NW/NE 모서리 크기 조절 핸들 위치를 조정해 2x2px 겹침을 없앤다. 플래그가 꺼져 있으면 속성·호버/포커스 리스너를 일절 붙이지 않는다.
     - **NW/NE 모서리 크기 조절 손잡이 단독 외곽 이동 (`n6corner`)**: 선택 플래그 `EGDESK_CHROME_CORNER_HANDLE_OUTSET=on`(`CARD_CHROME_CORNER_HANDLE_OUTSET_FLAG`, `임시 이름(승인 전)`, 기본 꺼짐, capability `chromeCornerHandleOutset: true`, 루트 속성 `data-egd-chrome-corner-outset="1"`, `EGD-DESIGN-V9-N6CORNER`)을 켜면 `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID`와 무관하게 층 2 NW/NE 모서리 크기 조절 손잡이를 `top: -44px; left/right: -12px`로 이동해 일반 32px 바 및 25% `narrow` 알약 모서리와의 2x2px 교차를 없앤다(`N3OPTD`의 24px 콤팩트 바에서는 `N3OPTD` 규칙이 명시도 우세로 `-36px`을 유지). 꺼져 있으면 루트 속성과 저배율 리스너를 붙이지 않는다.
     - **동쪽 크기 조절 손잡이 8px 확보 및 시작 크기 `box-sizing` 보정 (`railresize`)**: `EGD-DESIGN-V9-RAILRESIZE`(`임시 이름(승인 전)`)가 `#egd-card-scroll-rail.egd-card-scroll-rail::before`의 왼쪽 호버 쿠션을 `0`(`inset: -4px -7px -4px 0`)으로 줄이고 고정 레일 전환 중 `transform: translateX(0)`을 유지하며, `EGDeskCardChromeOverlays.sys.mjs`의 `computeScrollRailScreenGeometry`가 레일 `left`를 `Math.ceil(rect.right + offsetX - 1e-6)`으로 올려 활성 카드 동쪽 크기 조절 손잡이(`.egd-card-chrome-resize-e`) `8px` 전체가 레일에 가리지 않고 잡히게 한다. 또한 `EGDeskCardChromeLayer.sys.mjs`의 `measureResizeStartCssSize`(`임시 이름(승인 전)`)와 `eg-desk-surface.uc.js`의 기존 크기 조절 시작 경로가 `box-sizing: content-box`일 때 `border`·`padding`을 뺀 CSS 크기로 시작 폭·높이를 재어 시작 시 `+2px` 튐을 없앤다(`border-box`는 `offsetWidth`/`offsetHeight` 그대로 사용).
     - **크기 조절 시작 사각형의 소수 값 보존과 레거시 경로 통합 (`r6lowtest`)**: `measureResizeStartCssSize`(`임시 이름(승인 전)`)는 `getComputedStyle(card)`의 `width`/`height`가 엄격한 `px` 값(`^-?\d+(\.\d+)?px$`)이고 `offsetWidth`/`offsetHeight`에서 `box-sizing` 보정을 뺀 값과 `1px` 이내이면 그 소수 값을 시작 폭·높이로 쓰고(아니면 기존 정수 기준), 새 `measureResizeStartCssOrigin`(`임시 이름(승인 전)`)이 같은 조건으로 `left`/`top`의 소수 값을 시작 원점으로 돌려줘 크기 조절을 시작하는 순간의 정수 반올림 튐(최대 `0.5` 월드 px)을 없앤다. 층 2 크롬 바의 크기 조절 시작(`createCardChromeLayerController`)이 이를 쓰고, `eg-desk-surface.uc.js`의 레거시 크기 조절 두 곳(데스크 창과 설정 카드)도 `measureLegacyResizeStartBox`(`임시 이름(승인 전)`) 하나로 시작 사각형을 구해 같은 값을 쓴다(모듈을 불러오지 못하면 같은 공식으로 직접 계산한다). 새 플래그는 없다(항상 활성).
     - 브라우저 카드의 기존 헤더 줌 보정은 `EGD-DESIGN-V9-CHROMEBROWSER`(`임시 이름(승인 전)`) 블록으로 중화하여 층 1 본문/툴바가 줌을 자연스럽게 따르도록 맞춘다.
  2. **뒤 카드 크롬 및 오버레이 가려짐 잘라 내기와 룩 연동 (`p1f-d-occlusion-lookoff`, `lookoff-chrome-fix`, `p1fe-overlay-occlusion`, `n3optr-merged`)**:
     - **가려짐 잘라 내기**: `EGDeskCardChromeLayer.sys.mjs`의 `computeChromeOcclusion` / `computeChromeOcclusionHoles` / `buildChromeOcclusionClipPath`(`임시 이름(승인 전)`)는 쌓임 순서상 위에 있는 직계 카드(`z-index`가 크거나 같으면 DOM 뒤, 크롬 없는 카드 포함, `hidden`/`visibility:hidden`/`opacity:0` 제외)가 뒤 카드 크롬 영역(`CARD_CHROME_OCCLUSION_OUTSET_PX = 16`, 실효 바 높이 `barHeight`, `임시 이름(승인 전)`)을 가리는 부분을 서로 겹치지 않는 구멍 사각형으로 분해해 `polygon(evenodd, ...)` `clip-path`를 적용한다. `clip-path`는 그림과 클릭 판정을 함께 자르므로 가려진 부분의 바·손잡이는 보이지도 눌리지도 않으며, 항목에 진단 속성 `data-chrome-occluded="1"|"0"`(`CARD_CHROME_OCCLUDED_ATTR`, `임시 이름(승인 전)`)을 기록한다(층 밖 집중 보기 카드는 비교 대상에서 제외). `EGDeskCardChromeOverlays.sys.mjs`도 `occlusionHelpers`(`computeOverlayElementOcclusion`, `CARD_CHROME_RAIL_HOVER_WIDTH_PX = 22`)와 공유 가림 목록(`occluders` + 앞 카드 크롬 바 `overlayOccluders`, 실효 바 높이 `chromeBarHeights` 반영)을 사용해 선택 링·빠른 작업 막대·스크롤 레일 슬롯에 동일한 가림 `clip-path`와 `data-chrome-occluded`를 적용한다(레인 `p1fe-overlay-occlusion`, `n3optr-merged`).
     - **가림 계산 결과 재사용 (`perfocc3`)**: `EGDeskCardChromeLayer`의 프레임 계산이 직계 카드의 순서·쌓임 값·숨김·그려짐 여부·사각형을 직전 프레임과 비교해, 입력이 같은 카드의 가림 결과(`nextOcclusionByCard`)를 그대로 재사용한다(결과는 최적화 전과 비트 단위로 같게 설계됨). 재사용 방식은 둘이다: (1) 순수 팬: 모든 사각형이 같은 양만큼 평행 이동하고 값이 `1/256px` 격자 위의 유한한 값(절댓값 `2^30` 미만, `isOcclusionGridExactValue`·`isOcclusionGridExactRect`, `임시 이름(승인 전)`)이라 덧셈·뺄셈에 반올림 오차가 없을 때, (2) 카메라 정지 중 바뀐 직계 카드가 `4`장 이하일 때. 카드 추가·제거·창 크기 변경 등은 전체 재계산(`occTopologyDirty`), 속성이 바뀐(또는 끌기 중인) 카드는 그 카드만 재계산(`occDirtyCards`)으로 표시한다. 재계산하는 카드마다 자기보다 아래에 있거나 대상 영역 합집합과 겹치지 않는 가림 카드를 미리 제외하고, 쌓임 순서 정렬 사본을 위에서부터 훑다 대상 아래에서 멈추며(`sorted`), 가림 사각형 분할은 시작점 기준 1회 정렬을 쓴다. 오버레이와 공유하는 가림 목록(`occluders`)은 DOM 순서를 그대로 둔다. 새 플래그는 없다(항상 활성).
     - **실제 켜짐 = `capability && 룩 class`**: 크롬 층 CSS가 모두 `:root.egd-design-virtual` 아래에 있으므로 `resolveCardChromeLayerActive({ capEnabled, lookOn })`(`isCardChromeLookOn`, `CARD_CHROME_LAYER_LOOK_CLASS = 'egd-design-virtual'`, 모두 `임시 이름(승인 전)`)로 실제 활성 상태를 결정한다. 루트 `class` 관찰자(`lookObserver`)와 룩 전환 시 `eg-desk-surface.uc.js`의 `state.cardChromeLayer?.refreshLook?.()` 동기 호출(레인 `lookoff-chrome-fix`)을 통해 룩이 꺼지면 크롬 층과 `data-egd-card-chrome-layer`를 즉시 거두고 원래 카드 크롬으로 되돌린다.
     - **오버레이·스크롤 레일 연동**: `onActiveChange`로 `EGDeskCardChromeOverlays`와 `EGDeskCardScrollRail`이 크롬 층의 실제 켜짐 상태를 따른다. 비활성화 또는 꺼짐 시작 시 오버레이는 `host`, `ringsHost`, `railSlot`을 모두 `hidden = true`로 숨기고 빠른 작업 막대 포인터·클릭 리스너를 차단한다(레인 `lookoff-chrome-fix`). `EGDeskCardScrollRail`도 자체 `isLookOn` 판정·`rail.hidden` 동기화·루트 `class` 관찰자를 둬 룩이 꺼진 상태에서 스타일 없는 블록이 노출되지 않게 막는다.
  3. **화면 고정 선택 링·스크롤 레일·빠른 작업 막대 (`quickbar-hide-1x`, `r4h1-qbar-pin`)**: `#egd-card-chrome-layer` 안에 `#egd-card-chrome-overlays`(`임시 이름(승인 전)`)를 마운트해 세 요소를 캔버스 배율 밖으로 옮긴다.
     - 선택/활성 링(`#egd-card-chrome-rings`): 활성·선택 카드마다 줌 배율과 무관한 `2px` 고정 테두리를 그리며, 켜진 동안 캔버스 내부 옛 선택 링은 CSS로 숨긴다.
     - 스크롤 레일(`#egd-card-chrome-rail-slot`): `#egd-card-scroll-rail`을 층 2 슬롯으로 옮겨 `data-chrome-fixed="1"` 상태로 화면 고정 폭 `18px`(호버/드래그/휠/포커스 `22px`), 카드 오른쪽 `+8px`, 뷰포트 안전 범위(`topSafeY: 56px`, `bottomSafeMargin: 12px`, `minHeight: 80px`)로 유지한다. `fx1-rail-css`는 레일 CSS 선택자를 `:root.egd-design-virtual` 아래로 스코핑하고 토큰(`--egd-text-2xs`, `--egd-opacity-disabled`, `--egd-focus-outline`)으로 정리했으며 `EGDeskCardScrollRail.sys.mjs`의 타이머 폴백을 `setSystemTimeout`으로 교체했다.
     - 빠른 작업 막대(`#egd-card-chrome-quickbar`, 기존 줌아웃 막대 `.egd-zoom-out-controls` 대체): 활성 카드에 대해 고정 높이 `36px` 막대(기존 동작 문구: `집중 보기`, `사이드 고정`, `닫기`)를 `above -> below -> pinned-top` 순서로 배치한다. 전체화면·집중 보기·연결 모드·스토리라인 재생 중에는 숨기며, 두 가지 기본 꺼짐 선택 플래그로 추가 숨김 기준을 고를 수 있다: (1) B안 `EGDESK_QUICKBAR_HIDE_AT_1X=on`(`임시 이름(승인 전)`, 기본 꺼짐, capability `quickbarHideAtZoomOne`)은 `shouldHideQuickbarAtZoom(zoom)`(`CARD_CHROME_QUICKBAR_HIDE_ZOOM_THRESHOLD = 1`)에 따라 `zoom >= 1`에서 빠른 작업 막대만 숨기고 `zoom < 1` 막대·선택 링·스크롤 레일은 유지한다(레인 `quickbar-hide-1x`), (2) N-2안 `EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR=on`(`qbarn2`, `CARD_CHROME_QUICKBAR_HIDE_WHEN_CHROME_BAR_FLAG`, `임시 이름(승인 전)`, 기본 꺼짐, capability `quickbarHideWhenChromeBar: true`)은 `shouldHideQuickbarForChromeBar` / `resolveQuickbarChromeBarDensity`(`임시 이름(승인 전)`)에 따라 활성 카드에 실효 높이 `>= 20px`인 `full`(`>= 260px`)·`compact`(`150..259px`) 크롬 바가 보이면 `0.4x`를 포함해 빠른 작업 막대를 숨기고 `outline`·`marker`·`narrow`·`tight`·크롬 없는 카드에서만 표시한다(선택 링·스크롤 레일은 유지, 추가 레이아웃 읽기 0회). 범위 가드 시험(`egdesk-quickbar-zoom-hide.test.mjs`)은 커밋 이력 재작성 뒤에도 동작하도록 QBAR 레인 커밋을 고정 해시 대신 정확한 커밋 제목(`QBAR_LANE_SUBJECT`, `임시 이름(승인 전)`)으로 찾아 `EGDeskCardChromeLayer.sys.mjs` 미수정을 검증한다(레인 `r4h1-qbar-pin`).
     - **빠른 작업 막대 폭 캐시와 구성별 최초 실측·미실측 첫 프레임 가림 보수 확장 (`overlayocc`, `chromesmall`)**: 빠른 작업 막대의 마지막 실측 크기를 단추 구성별(`lastQuickbarSizeByLayout`: 사이드 고정 단추가 있는 3단추 `'3'`, 없는 2단추 `'2'`(`jointManaged` 카드 등))로 따로 캐시하고, 실측 전 기본 폭은 3단추 `CARD_CHROME_QUICKBAR_FALLBACK_WIDTH_PX`(`212`), 2단추 `CARD_CHROME_QUICKBAR_COMPACT_FALLBACK_WIDTH_PX`(`132`, `임시 이름(승인 전)`)로 둔다. 처음 보이는 구성은 캐시가 없으면 다음 프레임에 1회 실측(`quickbarMeasureAttempted`)해 가림 `clip-path`·배치가 단추 수에 맞게 하고, DOM의 사이드 고정 단추 숨김 상태가 현재 구성과 아직 다르면 그 프레임에는 실측하지 않는다(`sideDockMatchesDom`). 또한 미실측 첫 프레임(`quickbarWidthMeasured === false`)에서는 Phase 2 강제 레이아웃을 유발하지 않으면서 넓은 막대의 클릭 가로채기를 막기 위해 가림 계산 폭에만 `resolveQuickbarOcclusionWidth`(`CARD_CHROME_QUICKBAR_UNMEASURED_OCCLUSION_PAD_PX = 160`, 모두 `임시 이름(승인 전)`)로 보수적 여유 폭 `+160px`을 더하고 2프레임에서 실측 폭으로 수렴한다.
  4. **크롬 바 키보드·ARIA, 손잡이 끌기, Tab 정책 및 키보드 크기 조절 (`a11y-chrome-bar`, `reopen-chrome-close`, `fullfix-16ec`, `n4fix2-roving-pencil`, `kbresize`, `focustab`, `grip-drag-a11y-fix`, `n3optr-merged`, 커밋 메시지 “fix A11Y merge that dropped the try opener”)**:
     - 보조 모듈 `EGDeskCardChromeA11y.sys.mjs`(`임시 이름(승인 전)`, `attachCardChromeA11y`)가 `#egd-card-chrome-layer`의 DOM만 읽고 꾸민다(커밋 메시지 “fix A11Y merge that dropped the try opener”에서 초기화 `try` 구문 누락 복구).
     - 이동 손잡이(`.egd-card-chrome-grip`)에 `role="button"`, `aria-roledescription="창 머리"`, `aria-description`(기존 `SurfaceKeys.WINDOW_HEADER_KEY_HINT`와 동일), 기본 `aria-label="카드 이동"`을 부여한다. `eg-desk-surface.uc.js`의 `MOVE_KEY_TARGET_SELECTOR`(`임시 이름(승인 전)`)에 `.egd-card-chrome-grip`을, `VIEW_BAR_FOCUS_SELECTOR`(`임시 이름(승인 전)`)에 `.egd-card-chrome-bar`를 포함해 손잡이 방향키 이동(`24px`/`Shift 120px`/`Option 1px`/`Shift+Space`)과 크롬 바 포커스 `⌘/Ctrl+Z` 실행 취소를 지원한다. `REOPEN_CLOSE_SELECTOR` / `reopenChromeCard`(레인 `reopen-chrome-close`, `fullfix-16ec`)는 기존 `.egd-card-dot-close` 판별을 유지하면서 크롬 바 닫기 단추(`.egd-card-chrome-btn-close`)·빠른 작업 막대 닫기 단추(`[data-testid="card-chrome-quickbar-close"]`)의 신뢰 클릭(전달된 `dot.click()` 포함) 및 `Enter`/`Space` 닫기도 `⌘+Shift+T` 다시 열기 추적에 포함한다.
     - 손잡이에 `role="button"`을 부여한 뒤에도 마우스 끌기가 막히지 않도록 `EGDeskCardChromeLayer.sys.mjs`의 `isChromeDragHandleTarget`·`resolveCardFromChromeTarget`은 `blocker !== handle` 예외로 손잡이를 이동 핸들로 유지한다(레인 `grip-drag-a11y-fix`).
     - 각 `.egd-card-chrome-bar`는 `EGDeskFocusNavigation.bindToolbar`로 `<카드 제목> 창 제어` 이름의 roving toolbar(단일 Tab 정지 + 방향키)로 묶이며, `chromeBarRovingItems` / `chromeBarRovingKey`(`임시 이름(승인 전)`)를 통해 바 안으로 옮겨 온 보드 메뉴(`.egd-desk-window-board-menu`)를 창 단추 앞 순서로 포함하고 밀도 CSS(`display: none`)로 숨겨진 단추는 `isDrawnControl`(`checkVisibility`/`getClientRects`)으로 목록에서 제외한다(밀도 변화 감지를 위해 `data-chrome-density` 속성 관찰 추가, 대역 DOM에서는 전체 유지, 레인 `n4fix2-roving-pencil`). `#egd-card-chrome-layer`(`role="group"`)는 `#egd-canvas-layer` 앞에 배치되며 항목은 카드 DOM 순서(전체화면 카드 최선두)로 정렬된다. 키보드로 조작한 컨트롤이 사라지면 접힌 카드 타일(`.egd-minimized-tile`, 다시 펼칠 때 바 복귀)·사이드 독 핀 버튼·인접 바 손잡이·키보드로 연 집중 보기 종료 시 최대화 버튼으로 포커스를 인계한다(`CHROME_A11Y_FOCUS_MEMORY_MS = 3000`, `CHROME_A11Y_RETURN_MEMORY_MS = 120000`).
     - **집중 보기 비집중 크롬 Tab 제외 및 데스크 화면 밖 크롬 바 Tab·카메라 이동 (`focustab`, `flagtests`, `n3optr-merged`)**: 선택 플래그 `EGDESK_CHROME_FOCUS_TAB=on`(`CARD_CHROME_FOCUS_TAB_FLAG`, `임시 이름(승인 전)`, 기본 꺼짐, capability `chromeFocusTab: true`)이 켜지면, 집중 보기·2분할(`resolveFocusedChromeCardIds(state)`) 중 집중 대상이 아닌 카드 크롬 항목은 `inert`/`pointer-events` 없이(포인터 클릭 유지) 손잡이·창 단추·옮겨 온 보드 메뉴의 `tabindex`만 `-1`로 바꾸고 `data-chrome-focus-excluded="1"`(`CARD_CHROME_FOCUS_EXCLUDED_ATTR`, `임시 이름(승인 전)`)을 단다(원래 `tabindex`는 `savedRelocatedTabIndex`로 저장·복원, `EGDeskCardChromeA11y`의 `planFocusHandoff`·`decorateItems`도 제외 항목을 건너뛰고 `-1` 유지, 집중/2분할 전환 시 `scheduleSync()` 호출). 일반 데스크에서 화면 밖(`isCardOutsideViewportRect`) 카드 크롬 항목은 `hidden` 대신 화면 위 클립 영역(`top: -120px`, `CARD_CHROME_OFFSCREEN_PARK_TOP_PX = -120`, `260×32px`, `data-chrome-offscreen="1"`, `CARD_CHROME_OFFSCREEN_ATTR`, `임시 이름(승인 전)`)에 주차해 Tab 순서에 남기고, 화면 밖 바에 키보드 `focusin`이 들어가면(`onHostFocusIn`) 호스트·뷰포트 스크롤을 `0`으로 유지(`resetHostScroll`)하며 `revealCard`(`revealOpenCanvasCard`)로 해당 카드를 화면에 들인다. `flagtests`(R7-L1·R7-L3)에서 `focusin`과 `scroll` 리스너를 모두 `syncHostFocusTabListeners`(`hostFocusTabListenersAttached`, `임시 이름(승인 전)`) 하나로 묶어 정책이 켜졌을 때(`focusTabPolicyEnabled && !destroyed`)만 붙이고 끄거나 파괴할 때 모두 떼도록 통일했으며(꺼짐 시 호스트 리스너 0개), 꺼짐 마운트 뒤 런타임 `setFocusTabPolicyEnabled(true/false)` 전환도 시험으로 고정했다. 또 옮겨 온 보드 메뉴는 roving 묶음의 첫 정지점(N4FIX2)이므로 그것이 이미 `tabindex=0`으로 돌아왔으면 창 단추에 `0`을 또 주지 않아 Tab 정지점이 둘이 되지 않는다(`r7fix`, R7-M2, `collectRelocatedBarFocusables`로 확인).
     - **크롬 바 이동 손잡이 키보드 크기 조절 (`kbresize`)**: 선택 플래그 `EGDESK_CARD_CHROME_KB_RESIZE` 또는 Firefox pref `egdesk.cardChromeKbResize`(`EGDeskCardChromeKbResize.sys.mjs`, 모두 `임시 이름(승인 전)`, 기본 꺼짐)가 켜지면, `.egd-card-chrome-grip`에 포커스가 있을 때 `Alt+Shift+방향키`(오른쪽/왼쪽 = 폭 `±24` 월드 px, 아래/위 = 높이 `±24` 월드 px, `CARD_CHROME_KB_RESIZE_STEP_PX = 24`)로 카드 크기를 조절한다(`Cmd`/`Ctrl` 조합·IME 조합 제외). 기존 마우스 크기 조절의 `EGDeskChatFrame.resizeFrameRect` 클램프, 카드별 최소 크기(`minCardSize`에 `card._deskWindowShell.minSize` 반영), 레이아웃 실행 취소(`history.record({ label: 'resize', ... })`), 지속 기하 저장·연결선/프레임 갱신을 재사용하며, 집중 보기·2분할 보조 칸·사이드 독·접힌 카드·에이전트 잠금/조작 중 카드·고정 프레임 카드(`.egd-memo-card` 및 연결된 `resizeHits` 없는 카드)에서는 차단한다(`canCardChromeKbResizeCard`). 변경 후 기존 `#egd-window-key-status` 라이브 영역에 새 문구 없이 숫자 크기(`<폭> × <높이>`, `cardChromeKbResizeStatus`)만 알린다.
     - **밀도 변경으로 사라진 바 단추의 키보드 포커스 유지 (`a11yfocuskeep`)**: 크롬 바 안에서 키보드로 포커스를 가진 창 단추나 옮겨 온 보드 메뉴가 폭 단계 변경(`compact`/`tight`/`narrow`)으로 그려지지 않게 되면(`display: none`), `EGDeskCardChromeA11y.sys.mjs`의 `keepBarFocus`가 같은 바에서 가장 가까운 그려진 roving 제어(`findNearestDrawnBarControl`, 모두 숨은 `narrow`에서는 그려진 이동 손잡이)로 포커스를 옮기고 그 제어를 새 단일 Tab 정지점(`tabindex=0`, 나머지 `-1`)으로 만든다(`임시 이름(승인 전)`). 마지막 입력이 키보드이고 포커스가 그 바 안에 있었을 때만 동작하며, 숨겨진 항목과 집중 보기 제외 항목(`data-chrome-focus-excluded="1"`)은 후보에서 빼고, 포커스가 이미 다른 곳으로 옮겨졌으면 건드리지 않는다. 같은 파일의 포커스 인계 계획(`same-control` 경로)도 그려진 단추(`isDrawnControl`)만 후보로 삼는다. 새 플래그는 없다(항상 활성).
  5. **단일 rAF 읽기/쓰기 통합 및 카메라 동일 프레임 0-읽기 동기화 (`perf-chrome-layers-6372`, `fullfix-16ec`, `sameframe`)**:
     - `EGDeskCardChromeLayer`가 프레임 조정자(`setSyncPartner` / `setFrameCoordinator`, `임시 이름(승인 전)`) 역할을 맡아 `EGDeskCardChromeOverlays`(`readWithContext` / `writeWithContext`, 교차 영역 안전을 위해 `stackByCard`를 `typeof shared?.stackByCard?.get === 'function'` 덕타이핑으로 검사, 레인 `fullfix-16ec`)와 `EGDeskCardScrollRail`(`syncGeometry(precomputedScreenGeom)`)을 하나의 읽기/쓰기 주기 안 **Phase 1(일괄 읽기)** -> **Phase 2(일괄 쓰기)**로 실행한다. Phase 1에서 카드별 화면 사각형(`screenRects`)을 1회만 측정해 가림 계산·선택 링·빠른 작업 막대·스크롤 레일에 공유한다.
     - **카메라 변경 동일 프레임 즉시 동기화 (레인 `sameframe`, `chromesmall`)**: `eg-desk-surface.uc.js`의 카메라 `apply()` 끝에서 새 rAF를 기다리지 않고 `state.cardChromeLayer.syncCameraNow()`(`임시 이름(승인 전)`)를 즉시 호출해 크롬 바·선택 링·빠른 작업 막대·스크롤 레일을 같은 프레임에 맞춘다. `flushSync(false, { fastCamera: true })`에서 `useFastCamera`(메타데이터 변경 없음 + `parseLayerCameraTransform`이 현재 카메라와 일치; 레인 `chromesmall`에서 `LAYER_TRANSFORM_RE`가 Gecko의 CSS Transforms Level 1 `pan.y = 0` 축약 직렬화 `translate(<panX>px) scale(<zoom>)`도 `panY = 0`으로 해석해 레이아웃 읽기 폴백을 방지)가 성립하면 캐시된 뷰포트 사각형(`vpRectCache`)과 카드 월드 사각형(`worldRectCache`, `cardGeometrySignature` 변경·저배율 급확대 시 무효화)을 순수 산술(`projectWorldRectToScreen`)로 투영하고, 오버레이도 `fastCamera`일 때 `dockRectCache`·`quickbarSizeCache`·`lastQuickbarSize`(`임시 이름(승인 전)`)를 재사용해 **카메라 전용 경로에서 강제 레이아웃 읽기(`getBoundingClientRect`) 0회**를 유지한다. `layerObserver`는 `isCameraSynced()`가 참이면 중복 rAF 예약을 건너뛴다.
     - 비카메라 동기화에서는 `scheduleCameraSync` / `scheduleSync`와 `headerCache`·`paintedCache`·`dirtyMetadataIds`·`posCache`·`styleCache` 더티 체크 캐시로 변경 없는 헤더 메타데이터 재탐색과 중복 스타일 쓰기를 건너뛴다.
     - 크롬 층·오버레이 비활성 시 `layerObserver`를 해제(`disconnectLayerObserver`)하고, 종료 시 `cardScrollRail.dispose()`, `screenLabelsUnwatch()`, `resourceGadgetHud.destroy()`를 정리한다.
     - **카메라 정지 뒤 1회 안전망 재측정과 Dock 기하 서명 (`r6cache`)**: 빠른 카메라 동기화(`fastCamera`, 0-읽기 경로)가 카드·오버레이를 맞춘 뒤 카메라가 멈추면 CSS만으로 바뀌는 기하(물리 플래그 `transform`, 집중 보기 테두리 등)를 놓치지 않도록 `CARD_CHROME_CAMERA_SETTLE_MS`(`200`ms, 컨트롤러 옵션 `cameraSettleMs`, `임시 이름(승인 전)`) 뒤 비-fast 재측정을 1회 예약한다(`win.setTimeout`/`clearTimeout`만 쓰고 시스템 스코프 전역 타이머는 쓰지 않으며, 일반 실측 경로가 돌거나 소멸·비활성되면 예약을 취소하고 `isPendingCameraSettle()`로 확인한다). `EGDeskCardChromeOverlays.sys.mjs`는 Dock 사각형 캐시를 `hidden`·`className` 대신 기하 서명 `computeDockGeometrySignature(dockNode, doc)`(레이아웃 읽기 0, `임시 이름(승인 전)`)로 무효화한다. 서명에는 Dock의 숨김(`hidden`·`egd-hud-hidden`)·인라인 스타일·자식 구성, Dock 위치에 영향을 주는 루트 클래스 10종(`DOCK_AFFECTING_ROOT_CLASSES`: `egd-design-virtual`, `egd-side-dock-open`, `egd-side-dock-collapsed`, `egd-side-dock-left`, `egd-initial-browser-focus`, `egd-browser-fullscreen-active`, `egd-card-focus-active`, `egd-desk-chrome-enter-from`, `egd-desk-chrome-entering`, `egd-progressive-disclosure`), 브리핑 모드(`data-egd-chrome-mode="briefing"`)와 `:hover`/`:focus-within` 확대 여부, 단계적 공개 속성(`data-egd-pd*`), 루트 사이드 독 폭·좌우 오프셋 CSS 변수가 들어가므로 무관한 루트 클래스(드래그 활성·물리 플래그 등) 전환이 Dock 재측정을 만들지 않는다. 새 플래그는 없다(항상 활성).
     - **극저배율 월드 캐시·빠른 경로 허용과 시맨틱 축약 카드 캐시 (`r6m1fix`, `r8bfix`)**: 카메라 전용 갱신의 월드 사각형 캐시와 빠른 경로(`canCacheWorld`)를 카메라 배율 `0.05` 미만의 극저배율(보드 전체 보기, 카드는 대부분 `marker`)에서도 허용한다. 조건은 `camera.zoom > 0`이고 transform 배율이 카메라 배율과 상대 `0.1%`(`|transform.zoom - camera.zoom| <= camera.zoom * 0.001`) 안에서 같을 때다(저배율에서는 절대 허용치 `0.0005`가 상대적으로 커져서 상대 허용치를 쓴다). 확대 쪽 정밀도는 `tryFastProjectedRect`의 2배 규칙(`zoom0 < 0.25`)이 다시 재서 맞춘다. 시맨틱 축약(`outline`·`marker`) 카드도 월드 사각형을 캐시한다: 이 단계에서도 바깥 상자는 월드 상자 그대로이고(CSS `437..460`행이 감싼 상자와 `z-index`는 두고 칠과 원래 자식만 숨김; 이 불변 조건은 `r8bfix`의 `scripts/egdesk-semantic-level-css-geometry.test.mjs`, `임시 이름(승인 전)`가 고정한다) 투영값이 실측과 같으며, 단계가 바뀌면 서명(시맨틱 단계 포함)이 달라져 다시 잰다. 예전에는 이 배율·단계에서 `apply()` 안 `syncCameraNow`가 카메라 프레임마다 전 카드를 `getBoundingClientRect`(강제 레이아웃)로 다시 쟀다. 카드 크롬 층 모듈 안의 동작이고 새 플래그는 없다. 시험: `scripts/egdesk-card-chrome-sameframe.test.mjs`, `scripts/egdesk-semantic-level-css-geometry.test.mjs`. 임시 이름(승인 전): `r6m1fix`(레인 이름), 코드 주석의 `R6M1FIX`.
     - **오버레이 관찰자 중복 제거와 스크롤 레일 강제 리플로우 회피 (`r4lowfix`, R4-L6·R4-L7)**: 프레임 조정자(`EGDeskCardChromeLayer`)가 이미 `#egd-canvas-layer`의 `childList`·`style`을 관찰하는 동안 `EGDeskCardChromeOverlays`의 `layerObserver`는 오버레이 전용 속성(`data-desk-connect-mode`, `data-desk-connecting`)만 관찰해 중복 콜백을 없앤다(조정자 유무가 바뀌면 관찰자를 다시 연결, `layerObserverCoordinated`). `EGDeskCardScrollRail`의 `applyPosition`은 쓰기 패스(`onSyncGeometry`)에서 미리 계산한 레일 기하 칸이 주어졌는데 비었거나 다른 카드의 값이면 쓰기 직후 레이아웃 읽기(강제 리플로우)를 하지 않고 `scheduleSync()`로 다음 읽기 프레임으로 미루며, `dispose()` 뒤에는 동기화를 예약하지 않는다(`disposed`). 두 식별자는 `임시 이름(승인 전)`이다.
     - **활주 중 가장자리 점·미니맵·시맨틱 투영 레이아웃 스파이크 제거 (`edgedots-r`)**: `EGDeskCardChromeLayer`가 `getKnownClientRect(card)`(`임시 이름(승인 전)`)를 노출해 `eg-desk-surface.uc.js`의 `renderEdgeDots`가 카메라 이동 중 크롬 층 월드 캐시 -> 월드 좌표 산술 투영 -> 최후만 `getBoundingClientRect` 순으로 카드 화면 사각형을 재사용하고, 활주 중(`cameraBatchMoving`) 고정 크롬(`safe`/`dock`) 사각형을 1회 캐시(`cameraBatchEdgeChrome`, `임시 이름(승인 전)`)한다. 미니맵은 활주 중 엔티티·보드 목록(`_minimapGlideCache`, `_minimapGlideMoving`, `임시 이름(승인 전)`)과 동일 크기 시 `clientWidth`/`clientHeight`(`_egdeskMinimapClientSize`)를 재사용하고 세계 서명(`worldSignature`)이 같을 때 뷰포트 표시기만 갱신하며, 메모 카드 위치 동기화는 `memoAnchorCandidates()`를 루프 전 1회 수집한다. 시맨틱 투영 렌더는 `egd-camera-moving` 클래스 변경을 가시성 관찰자에서 거르고 변경 없는 DOM 속성 쓰기를 건너뛰며 읽기/쓰기를 분리해 강제 레이아웃 연쇄를 제거한다. 새 플래그는 없다(항상 활성). 시험: `scripts/egdesk-edgedots-minimap-perf.test.mjs`(`임시 이름(승인 전)`).
  6. **화면 고정 보드 이름표·연결선 라벨·집중 보기 자원 가젯 (`p7-n1-n5`, 커밋 `ae5d4c7f`, 레인 `perf-chrome-layers-6372`)**: `EGDeskScreenLabels.sys.mjs`(`임시 이름(승인 전)`)는 `data-egd-card-chrome-layer`와 `.egd-design-virtual`이 둘 다 켜진 동안 보드 이름표의 `0.8` 줌 경계를 없애 모든 배율에서 `scale: 1 / zoom`을 적용하고, 연결선 알약(`.egd-desk-connector-pill`)의 줌 상한 캡을 제거해 `1 / var(--egd-camera-zoom, 1)`로 유지한다. `EGDeskCanvasConnectors.sys.mjs`의 `resolveConnectorPillPlacement`(`임시 이름(승인 전)`)는 수평 좁은 통로(`spanDx < 175`, `spanDy < 140`, `spanDist < 210`)에서만 `24px` 승강(`above`/`below`)을 허용하고 수직 연결선은 중점에 유지하며 저배율(`lowZoomMin = 0.25`) 확장 시 카드 본문과 겹치지 않는 위치를 고른다. 집중 보기의 자원 가젯은 층 3 노드 `#egd-resource-gadget-hud`(`임시 이름(승인 전)`)에 남겨 둔 채 브라우저 툴바 안 빈 자리(`.egd-resource-gadget-slot`)의 화면 사각형만 추적한다(레인 `perf-chrome-layers-6372`에서 `styleCache` 더티 체크와 노드 분리 시 자동 `release()` 추가).
- **켜고 끄는 플래그와 기본값**:

| 이름 | 기본값 | 켜는 법 | 임시 이름 |
|---|---|---|---|
| `EGDESK_CARD_CHROME_LAYER` (브리지 env -> `cardChromeLayer`) | 켜짐(`on`) | 기본 켜짐 (`off`/`0`/`false`/`no`/`disabled`로 끔; `:root.egd-design-virtual` 룩 함께 필요) | `임시 이름(승인 전)` |
| `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID` (브리지 env -> `lowZoomGripHybrid`) | 꺼짐(`off`) | `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID=on` (`BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD` (브리지 env -> `lowZoomGripHybridThreshold`) | 미설정(기본 `0.405` 불변) | `0.05~0.99` 소수(예: `0.505` = 50% 이하, `BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `EGDESK_CHROME_CORNER_HANDLE_OUTSET` (브리지 env -> `chromeCornerHandleOutset`) | 꺼짐(`off`) | `EGDESK_CHROME_CORNER_HANDLE_OUTSET=on` (`BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `EGDESK_CHROME_FOCUS_TAB` (브리지 env -> `chromeFocusTab`) | 꺼짐(`off`) | `EGDESK_CHROME_FOCUS_TAB=on` (`BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `EGDESK_CARD_CHROME_KB_RESIZE` (크롬 env) / `egdesk.cardChromeKbResize` (Firefox pref) | 꺼짐(`off`) | env `'on'`/`'true'`/`'1'`/`'yes'`/`'enabled'`(우선) 또는 pref `'on'`/`true`/`1` | `임시 이름(승인 전)` |
| `EGDESK_QUICKBAR_HIDE_AT_1X` (브리지 env -> `quickbarHideAtZoomOne`) | 꺼짐(`off`) | `EGDESK_QUICKBAR_HIDE_AT_1X=on` (`BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR` (브리지 env -> `quickbarHideWhenChromeBar`) | 꺼짐(`off`) | `EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR=on` (`BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `EGDESK_WIDGET_TITLE_EDIT_BUTTON` (브리지 env -> `widgetTitleEditButton`) | 꺼짐(`off`) | `EGDESK_WIDGET_TITLE_EDIT_BUTTON=on` (`BRIDGE_COMPOSITION` 등록) | `임시 이름(승인 전)` |
| `egdesk.deskWheelUnified` (Firefox pref, 스크롤 레일 표시 조건) | 켜짐(`on`) | 기본 켜짐 (`'off'`/`'0'`/`'false'`로 끔; `:root.egd-design-virtual` 룩 함께 필요) | 기존 식별자 |

  - 보드 이름표·연결선 라벨·집중 보기 자원 가젯은 별도 플래그 없이 `data-egd-card-chrome-layer` 켜짐 + `:root.egd-design-virtual`(`EGDESK_DESIGN_VIRTUAL`, 브리지 기본 꺼짐 / pref `egdesk.design.virtual` 기본 켜짐)이 모두 켜진 때만 활성화된다.
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskCardChromeLayer.sys.mjs`(`임시 이름(승인 전)`), `overlay/resources/EGDeskCardChromeOverlays.sys.mjs`(`임시 이름(승인 전)`), `overlay/resources/EGDeskCardChromeA11y.sys.mjs`(`임시 이름(승인 전)`), `overlay/resources/EGDeskCardChromeKbResize.sys.mjs`(`임시 이름(승인 전)`), `overlay/resources/EGDeskCardScrollRail.sys.mjs`, `overlay/resources/EGDeskScreenLabels.sys.mjs`(`임시 이름(승인 전)`), `overlay/resources/EGDeskCanvasConnectors.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`, `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-CHROMELAYER`, `EGD-DESIGN-V9-CHROMEBROWSER`, `EGD-DESIGN-V9-CHROMEOVERLAYS`, `EGD-DESIGN-V9-SCREENLABELS`, `EGD-DESIGN-V9-DESKTAIL`, `EGD-DESIGN-V9-N4FIX`, `EGD-DESIGN-V9-N3OPTD`, `EGD-DESIGN-V9-RAILRESIZE`, `EGD-DESIGN-V9-N6CORNER` 모두 `임시 이름(승인 전)`), `helper/codex-bridge-server.mjs`, `helper/egdesk-real-engine-check.mjs`.
  - 시험: `scripts/egdesk-card-chrome-layer.test.mjs`, `scripts/egdesk-card-chrome-title.test.mjs`(`임시 이름(승인 전)`), `scripts/egdesk-card-chrome-overlays.test.mjs`, `scripts/egdesk-card-chrome-a11y.test.mjs`, `scripts/egdesk-card-chrome-a11y-focus-keep.test.mjs`, `scripts/egdesk-card-chrome-cache-safety.test.mjs`, `scripts/egdesk-card-chrome-focustab.test.mjs`, `scripts/egdesk-card-chrome-kb-resize.test.mjs`, `scripts/egdesk-card-chrome-lowzoom-hybrid.test.mjs`, `scripts/egdesk-card-chrome-corner-outset.test.mjs`, `scripts/egdesk-card-chrome-lookoff.test.mjs`, `scripts/egdesk-card-chrome-perf.test.mjs`, `scripts/egdesk-card-chrome-n4fix2.test.mjs`, `scripts/egdesk-rail-resize.test.mjs`, `scripts/egdesk-card-chrome-sameframe.test.mjs`, `scripts/egdesk-semantic-level-css-geometry.test.mjs`, `scripts/egdesk-edgedots-minimap-perf.test.mjs`, `scripts/egdesk-reopen-closed.test.mjs`, `scripts/egdesk-quickbar-zoom-hide.test.mjs`, `scripts/egdesk-quickbar-n2-hide.test.mjs`, `scripts/egdesk-card-scroll-rail.test.mjs`, `scripts/egdesk-screen-labels.test.mjs`, `scripts/egdesk-design-v9-detail-polish.test.mjs`, `scripts/egdesk-design-v9-glide.test.mjs`, `scripts/egdesk-round-m-off-path.test.mjs`.
- **알려진 한계**:
  - 첫 실행 브라우저 집중 화면(`.egd-initial-browser-focus`)에서는 카드 크롬 층 전체가 숨겨지고 기존 카드 제어가 우회된다.
  - 크롬리스 카드(`data-chromeless="true"` / `.egd-widget-chromeless`), 접힌 카드(`.egd-card-collapsed`), `outline`·`marker` 시맨틱 축약 카드(단, `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID=on`일 때는 `outline` 상시·`marker` 활성/호버 시 허용), 사이드 독 카드는 크롬 층 대상에서 제외된다(다만 `#egd-canvas-layer` 직계 카드라면 뒤 카드 크롬 가려짐 계산의 가림 대상에는 포함된다).
  - `EGDESK_CARD_CHROME_KB_RESIZE` / `egdesk.cardChromeKbResize`는 크롬 `Services.env`/`Services.prefs` 직접 읽기이며 브리지 `/v1/state` capability나 `BRIDGE_COMPOSITION`에는 광고되지 않는다. 다만 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에는 일부러 재현하지 않는 플래그로 한 번 등록돼 있다(nextround C3).
  - 카드 우클릭 컨텍스트 메뉴 판별(`eg-desk-surface.uc.js`)은 여전히 `.egd-card-header, .egd-chat-card-header` 기준이며 `.egd-card-chrome-bar`는 포함하지 않는다.
  - 집중 보기 자원 가젯의 초기 레이아웃 전 측정 크기가 `0`이면 슬롯 크기가 기본 `{ width: 120, height: 30 }`으로 폴백한다. 빠른 작업 막대도 첫 표시 측정 전에는 `212px`/`132px` 폴백 폭으로 배치하며(가림 계산은 `+160px` 보수 확장, 레인 `chromesmall`), 다음 프레임 실측으로 수렴한다.
- **대표님 결정 대기 항목**:
  - 임시 식별자(`EGDESK_CARD_CHROME_LAYER`, `cardChromeLayer`, `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID`, `lowZoomGripHybrid`, `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD`, `lowZoomGripHybridThreshold`, `data-egd-n3opt-d`, `EGDESK_CHROME_CORNER_HANDLE_OUTSET`, `chromeCornerHandleOutset`, `data-egd-chrome-corner-outset`, `EGDESK_CHROME_FOCUS_TAB`, `chromeFocusTab`, `data-chrome-focus-excluded`, `data-chrome-offscreen`, `EGDESK_CARD_CHROME_KB_RESIZE`, `egdesk.cardChromeKbResize`, `EGDESK_QUICKBAR_HIDE_AT_1X`, `quickbarHideAtZoomOne`, `EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR`, `quickbarHideWhenChromeBar`, `EGDESK_WIDGET_TITLE_EDIT_BUTTON`, `widgetTitleEditButton`, `EGDeskCardChromeLayer` / `EGDeskCardChromeOverlays` / `EGDeskCardChromeA11y` / `EGDeskCardChromeKbResize` / `EGDeskScreenLabels`, `data-chrome-occluded`, `syncCameraNow`, `measureResizeStartCssSize`, V9 CSS 블록 이름들)의 최종 이름 확정 여부.
  - 빠른 작업 막대 동작 문구(`집중 보기`, `사이드 고정`, `닫기`), 기본 꺼짐 선택 기능 8종(`EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID`, `EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD`, `EGDESK_CHROME_CORNER_HANDLE_OUTSET`, `EGDESK_CHROME_FOCUS_TAB`, `EGDESK_CARD_CHROME_KB_RESIZE`/`egdesk.cardChromeKbResize`, `EGDESK_QUICKBAR_HIDE_AT_1X`, `EGDESK_QUICKBAR_HIDE_WHEN_CHROME_BAR`, `EGDESK_WIDGET_TITLE_EDIT_BUTTON`)의 기본 켜짐 전환 여부, 좁은 카드 폭 단계(`120px` / `150px` / `260px`) 및 저배율 띠·콤팩트 바 기준(기본 `zoom <= 0.405` 대 `0.505`, `6px`/`24px`) 유지 여부.
  - 이번 라운드에 추가된 크롬 층 내부 식별자(`measureResizeStartCssOrigin`, `measureLegacyResizeStartBox`, `CARD_CHROME_CAMERA_SETTLE_MS`, `cameraSettleMs`, `isPendingCameraSettle`, `computeDockGeometrySignature`, `DOCK_AFFECTING_ROOT_CLASSES`, `isOcclusionGridExactValue`, `isOcclusionGridExactRect`, `occTopologyDirty`, `occDirtyCards`, `keepBarFocus`, `findNearestDrawnBarControl`, `syncHostFocusTabListeners`, `resolveQuickbarOcclusionWidth`, `CARD_CHROME_QUICKBAR_UNMEASURED_OCCLUSION_PAD_PX`, `resolveChromeBarMinWidth`, `shouldHideQuickbarForChromeBar`, `getKnownClientRect`)는 모두 `임시 이름(승인 전)`이다.
- **후속 병합 레인**: `backbardim`, `topclamp-r`, `activebar-r`, `perfxlate-r`, `xlatesnap`, `lookoffchrome-r`, `p7chrome-a-r`, `p7chrome-b-r`, `p7chrome-c`, `p7chrome-d`, `p7chrome-e-r`, `perfocc`, `r10l3`, `perfchrome`, `perfrail`, `widgetc-r`, `allflags`, `allflags2`, `occdim`, `subbarsrc`의 기본 꺼짐 플래그와 동작은 아래 '후속 병합 레인의 새 플래그와 기본 동작 변화 (2026-12-15 재개분, 레인 `docs7`)' 절에 있다.

### 집중 보기·최대화 카메라 전용 줌 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `cb4d0455`, `b5a20327`, 레인 `p2f-camera-focus-flag-cap`, `splitbar`):
  - 단일 카드 집중 보기(`mode === 'focus'`)와 초록 점 크게 보기(`mode === 'maximized'`)에서 카드 크기를 1x 뷰포트 크기로 고쳐 쓰던 경로 대신, 카드의 월드 좌표(`left`/`top`/`width`/`height`)를 전혀 바꾸지 않고 캔버스 카메라의 팬·줌만으로 카드에 맞추는 `EGDeskCameraFocus.sys.mjs`(`임시 이름(승인 전)`)를 적용한다.
  - `eg-desk-surface.uc.js`의 `focusStageSyncFrame`은 단일 카드 분기 선택 시 `CameraFocus.shouldUseCameraOnlyFocus({ mode, initialBrowserFocus, hasSplit, enabled: cameraZoomSession })`를 직접 호출한다(레인 `p2f-camera-focus-flag-cap`). 진입 시 `computeCameraFocusPose(world, safe, maxZoom, { chromeBarHeight })`로 목표 카메라를 계산해 `fullscreen.focusCamera`에 저장하며, 확대 배율 위쪽 상한 `CAMERA_FOCUS_ZOOM_CAP = 2`(`임시 이름(승인 전)`)를 적용(`zoom = min(maxZoom, 2, 가로 맞춤, 세로 맞춤)`)해 작은 카드가 2배를 넘어 과도하게 커지지 않게 제한한다(큰 카드가 화면에 맞도록 1배 미만으로 축소되는 아래쪽 맞춤은 막지 않음).
  - 단일 카드 집중 보기에서는 루트에 `egd-camera-focus-active`(`임시 이름(승인 전)`) 클래스를 켠다(`EGD-DESIGN-V9-CAMFOCUS`, `임시 이름(승인 전)`). 주변 카드·도형·메모 테더는 숨기지 않고 그대로 보인다.
  - 카드 크롬 층이 켜진 상태(첫 실행 브라우저 화면·크롬리스 카드 제외)에서는 `applyChromeBarTopClearance`로 `safeRect` 상단에서 크롬 바 높이(`32px`)와 상단 간격(`4px`)만큼 여백을 먼저 확보해 크롬 바가 카드 내용을 가리지 않게 한다(`p1f-a-chrome-bar`).
  - **2분할 집중 보기 상단 크롬 바 여백 (`splitbar`)**: 2분할 집중 보기(`hasSplit === true`)에서도 카드 크롬 층이 켜져 있고(`cardChromeLayerOn()`), 첫 실행 브라우저 화면이 아니며(`!state.surface.initialBrowserFocus`), 두 칸 중 하나 이상이 크롬을 가지면(`dataset.chromeless !== 'true'` && `!.egd-widget-chromeless`) `CameraFocus.applyChromeBarTopClearance(safe, { chromeBarHeight: splitChromeClearance, topGap: 0 })`로 크롬 바 높이 `32px`(`CAMERA_FOCUS_CHROME_BAR_HEIGHT_PX`)만큼 위 여백을 확보한 `splitSafe`를 `FocusStage.computeCrispFocusSplitFrames`에 넘기고 `split._lastSafeRect = splitSafe`로 저장해 두 칸의 크롬 바가 모두 화면 안에 보이고 눌리도록 유지한다.
  - 연속 핀치·휠 줌아웃과 `Cmd-`는 `computeZoomOutStepCamera`(`CAMERA_FOCUS_ZOOM_OUT_STEP = 1.25`, `CAMERA_FOCUS_REVEAL_SETTLE_RATIO = 0.85`)로 현재 배율에서 화면 중심 기준 부드럽게 한 단계씩 빠지며, `Esc` 또는 종료 버튼은 `computeZoomExitTargetCamera`로 유효한 `previousCamera`로 복귀한다. 종료 시 `applyCardRectIfChanged`는 실제로 바뀐 속성만 써서 DOM 크기 쓰기를 0회로 유지한다.
  - 진행 중인 집중 카메라 애니메이션(`focusStageAnimator`)은 사용자 휠·키·`Esc`·종료 입력 시 즉시 취소된다(`deskRevealYieldStageAnimator`). 되돌림 플래그가 꺼진 세션(`_cameraFocusZoom === false`)에서는 세션 시작 시 1회 결정되어 종료까지 P2 이전의 1배 집중 화면(`FocusStage.computeCrispFocusFrame`)과 기존 전환 경로를 유지한다(레인 `p2f-camera-focus-flag-cap`).
  - **룩 꺼짐에서는 옛 1배 집중 화면 (`lookoff2fix-merged`, `chromesmall`)**: `eg-desk-surface.uc.js`의 `cameraFocusZoomOn(virtualWatch = designVirtualWatch)`은 capability(`cameraFocusZoomCapEnabled !== false`)뿐 아니라 Virtual 룩이 켜져 있을 때(`virtualWatch?.isOn?.() === true`)만 참이다(`cardChromeLayerOn`과 같은 원칙; 레인 `chromesmall` R8-L4에서 숨은 `typeof designVirtualWatch` 우회를 없애고 명시 인자 기본값으로 드러내 하네스 미주입 시 조용한 1배 폴백 대신 `ReferenceError`/`TypeError`를 던지게 함). 룩이 꺼져 있으면(또는 플래그가 꺼져 있으면) 단일 카드 집중 보기·크게 보기는 카메라 팬·줌 대신 P2 이전의 1배 집중 화면(`FocusStage.computeCrispFocusFrame`)을 쓰며, 이 판정도 집중 세션 시작 시 1회만 한다(`_cameraFocusZoom`). 같은 병합에서 `EGDeskScreenLabels.sys.mjs`는 Gecko `.sys.mjs` 공유 전역에 `MutationObserver`가 없으므로 창(`win`, `doc.defaultView`, `doc.ownerGlobal`) 순으로 찾는 `resolveMutationObserverCtor`(`임시 이름(승인 전)`)를 써서 `watchChromeLayerAttr`·`createResourceGadgetHud`가 크롬에서도 크롬 층 속성 변화를 관찰한다.
  - **집중 보기 하단 알약 안전 여백 (`pillsafe`)**: 카메라 전용 줌 세션의 집중 보기(`mode === 'focus'`, 2분할 포함, 첫 실행 브라우저 제외)에서 아래 알약(`#egd-focus-capsule`, `#egd-focus-view-exit`)이 카드 하단(채팅 입력창 등)을 가리지 않도록, 실제 요소 사각형에서 안전 영역 하단까지의 거리에 간격(`CAMERA_FOCUS_CHROME_TOP_GAP_PX`, 기본 `4`)을 더한 값을 `focusPillClearance`로 읽어 `bottomClearance` 옵션(`임시 이름(승인 전)`)으로 `computeCameraFocusPose`와 2분할의 `applyChromeBarTopClearance`에 넘긴다. 알약이 숨겨져 있으면 `syncSideDockTriggers()`로 표시를 갱신하고 그래도 숨겨져 있으면 잠시 숨김을 풀어 측정한 뒤 되돌리며, 안전 영역 아래쪽 절반에 있는 알약만 센다. 크게 보기(`maximized`)·첫 실행 브라우저·되돌림(1배) 경로에서는 `0`이다.
  - **집중 보기 전환 프레임 정리와 첫 프레임 시계 선택 플래그 (`focusframe2`, `flagtests`)**: (1) `safeViewportRect`는 루트에 `egd-card-focus-active`가 있으면(집중 모드가 상단 바·Dock·프리셋 가방·HUD를 CSS로 숨김) 이들의 `getBoundingClientRect` 읽기를 생략하고, 집중 모드이면서 Virtual 룩이 켜져 있으면 스토리라인 HUD·캔버스 디자인 막대 읽기도 생략해 루트 클래스 전환 직후의 강제 전체 레이아웃을 피한다. (2) 카메라 전환 애니메이터(`EGDeskFocusStage.sys.mjs`)가 `onTransitionState('start' | 'frame' | 'settle' | 'cancel')`를 알리고, `eg-desk-surface.uc.js`는 전환 중 `state._focusStageTransitionInFlight`로 시맨틱 투영 렌더(`render`)·엣지 점 예약(`scheduleEdgeDots`)·줌아웃 컨트롤 배율 갱신(`syncZoomOutControlScaleCss`, 직전 값 반환; `ffstate`: 추출 시험 환경에서 `state` 바인딩이 없을 때를 위해 `typeof state` 가드를 둔다)을 건너뛰고 `perfZoomCompositeFrame`으로 합성 상태를 켜고 끈다. 시작 시 집중 카드의 시맨틱 단계를 `detail`로 올리고(`promoteFocusedCardSemanticDetail`, 기본 꺼짐 상태의 승격·접근성 복원·`settle`/`cancel` 동작과 비대상 음성 대조를 레인 `flagtests` R8-M2 시험으로 고정), 취소되면 시맨틱 투영·줌아웃 컨트롤 배율·엣지 점을 다시 그린다. (3) 전체화면·사이드 독·2분할 보조 칸의 채팅 카드는 읽기 좋은 높이 맞춤(`fitCodexChatCardToReadableViewport`) 대신 인라인 `maxHeight`를 비운다. (4) 주변 크롬 겹침 계산(`ambientChromeSyncOverlap`)은 카드 전체화면 중에는 활성 카드를 읽지 않는다. (5) 선택 플래그 `egdesk.focusClockOnFirstFrame`(pref) / `EGDESK_FOCUS_CLOCK_ON_FIRST_FRAME`(Firefox 프로세스 환경변수)이 켜지면(정확히 `'on'`, 기본 꺼짐) 전환 시계를 첫 rAF 프레임의 타임스탬프에서 시작한다.
- **켜고 끄는 플래그와 기본값**:
  - `EGDESK_CAMERA_FOCUS_ZOOM`(`임시 이름(승인 전)`, `helper/codex-bridge-server.mjs`, `BRIDGE_COMPOSITION` 등록): **기본 켜짐(`on`)**, `off`/`0`/`false`/`no`/`disabled`로 끈다. 브리지 `/v1/state` capability `cameraFocusZoom: true`(`임시 이름(승인 전)`, 미수신 시 기본 켜짐, 꺼짐 시 키 제거)로 전달되며, 끄면 P2 이전 1배 집중 화면으로 돌아간다(화면 전용).
  - 확대 배율 상한 상수 `CAMERA_FOCUS_ZOOM_CAP`(`임시 이름(승인 전)`): **`2`**.
  - 상단 크롬 바 여백(단일 집중 보기 `32px + 4px`, 2분할 집중 보기 `32px`)은 `EGDESK_CARD_CHROME_LAYER`(기본 켜짐)에 연동되며, 연속 줌아웃 전환은 기존 `EGDESK_DESK_REVEAL_TRANSITION`(기본 켜짐) 및 `prefers-reduced-motion`(0ms 즉시 이동)을 따른다.

| 이름 | 기본값 | 켜는 법 | 임시 이름 |
|---|---|---|---|
| `EGDESK_CAMERA_FOCUS_ZOOM` (브리지 env -> `cameraFocusZoom`) | 켜짐(`on`) | 기본 켜짐 (`off`/`0`/`false`/`no`/`disabled`로 끔). 단 Virtual 룩(`:root.egd-design-virtual`)이 켜져 있을 때만 카메라 전용 줌을 쓰고, 룩이 꺼져 있으면 플래그와 무관하게 옛 1배 집중 화면을 쓴다(`lookoff2fix-merged`) | `임시 이름(승인 전)` |
| `egdesk.focusClockOnFirstFrame` (Firefox pref) / `EGDESK_FOCUS_CLOCK_ON_FIRST_FRAME` (Firefox 프로세스 env) | 꺼짐(`off`) | pref 문자열 `'on'` 또는 env `EGDESK_FOCUS_CLOCK_ON_FIRST_FRAME=on` (둘 중 하나, 정확히 `'on'`; 브리지 `/v1/state` capability 없음) | `임시 이름(승인 전)` (`FOCUS_CLOCK_ON_FIRST_FRAME_PREF`, `focusClockOnFirstFrameOn`, `startOnFirstFrame`) |

- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskCameraFocus.sys.mjs`(`임시 이름(승인 전)`), `overlay/JS/eg-desk-surface.uc.js`, `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-CAMFOCUS`, `임시 이름(승인 전)`), `helper/codex-bridge-server.mjs`, `helper/egdesk-real-engine-check.mjs`.
  - 시험: `scripts/egdesk-camera-focus.test.mjs`, `scripts/egdesk-screen-labels.test.mjs`(`lookoff2fix-merged`의 `MutationObserver` 찾기), `scripts/egdesk-round-m-off-path.test.mjs`.
- **알려진 한계**:
  - 첫 실행 브라우저 집중 화면(`initialBrowserFocus === true`)과 2분할 집중 보기(`hasSplit === true`)는 카메라 전용 줌 대상에서 제외되며, 2분할은 기존 `FocusStage.computeCrispFocusSplitFrames` 크기 배치를 사용한다(크롬 층 활성 시 위 `32px` 여백 적용, 단일 집중 보기로 돌아올 때 `restoreSplitPrimaryIfNeeded`로 primary 카드 크기 복원).
  - 주변 카드 가시성 복원 CSS 규칙은 `:root.egd-design-virtual.egd-camera-focus-active` 아래에만 적용된다.
  - `EGDESK_CAMERA_FOCUS_ZOOM` 전환은 이미 진행 중인 집중 세션 중간에는 바뀌지 않고 다음 집중 세션 진입 시 적용된다.
- **대표님 결정 대기 항목**:
  - `EGDESK_CAMERA_FOCUS_ZOOM`, `cameraFocusZoom`, `CAMERA_FOCUS_ZOOM_CAP`(현재 `2`), `EGDeskCameraFocus`, `egd-camera-focus-active`, `EGD-DESIGN-V9-CAMFOCUS` 등 임시 식별자 및 배율 상한 값 확정 여부.
  - 룩 연동·알약 여백·전환 프레임 정리의 식별자(`cameraFocusZoomOn`, `focusPillClearance`, `bottomClearance`, `onTransitionState`, `_focusStageTransitionInFlight`, `promoteFocusedCardSemanticDetail`, `resolveMutationObserverCtor`)와 첫 프레임 시계 플래그(`egdesk.focusClockOnFirstFrame`, `EGDESK_FOCUS_CLOCK_ON_FIRST_FRAME`, `FOCUS_CLOCK_ON_FIRST_FRAME_PREF`, `startOnFirstFrame`)의 최종 명칭 및 기본 켜짐 전환 여부는 모두 `임시 이름(승인 전)`이다.
- **후속 병합 레인**: `focusexit-2`, `v9order`, `lookofffocus`, `lookoffsplit`, `lookoffsplit2`, `focuslabel`, `flblank`, `perfbatch`의 기본 꺼짐 플래그와 동작은 아래 '후속 병합 레인의 새 플래그와 기본 동작 변화 (2026-12-15 재개분, 레인 `docs7`)' 절에 있다.

### 빈 책상 드래그 다중 선택 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `3dcbbdb8`, `dca4c1d3`, `3fff5725`, 레인 `marqueeshape`):
  - 선택 도구(`activeTool === 'select'`)에서 빈 캔버스(`#egd-canvas-viewport`, `#egd-canvas-layer`)나 보드 영역(`.egd-board-region`) 위를 왼쪽 버튼으로 드래그하면 캔버스 팬 대신 드래그 다중 선택(`marquee`)을 시작한다(`EGDeskCanvasMarquee.sys.mjs`, `임시 이름(승인 전)`). 가운뎃버튼, `Cmd+드래그`, `Shift`/`Space` 팬 수식키, `hand` 도구는 기존처럼 캔버스 팬을 수행하고, 공간 브리프 프레임(`.egd-brief-spatial-frame*`, `-node`, `-port`)은 빈 책상 대상에서 제외한다.
  - 최소 드래그 거리(`minDragPx = 4`, 가로·세로 모두 `> 4px`)를 넘으면 교차하는 `.egd-canvas-card`와 `.egd-canvas-shape`(레이어 안 중첩 도형 포함, 카드/사이드독 내부·숨김·전체화면·사이드독 제외)를 선택하고 그룹 선택 확장을 적용한다.
  - 다중 선택된 카드 중 하나를 드래그하면(층 2 크롬 손잡이 포함) 선택된 모든 카드 ID가 함께 이동 시드(`resolveMoveSeedIds`)로 묶여 1개 실행 취소 단계로 같이 움직인다. 선택된 카드가 있을 때 빈 책상·보드 영역 우클릭 시 다중 카드 배치 메뉴가 열린다.
  - **마퀴 다중 선택 도형 동반 이동 선택 동작 (`marqueeshape`)**: 선택 플래그 `EGDESK_MARQUEE_SHAPE_FOLLOW`(환경변수 우선) 또는 Firefox pref `egdesk.marqueeShapeFollow`(`임시 이름(승인 전)`, 기본 꺼짐)이 켜지면, 선택된 카드를 끌 때 함께 선택된 캔버스 도형(`.egd-canvas-shape`, `resolveFollowShapes`, `collectMarqueeHits`와 같은 제외 기준)도 스냅·가장자리 이동이 반영된 실제 카드 이동량만큼 함께 이동한다(`shapeRideObserver` / `syncShapeRide`, 모두 `임시 이름(승인 전)`). 놓으면 카드·도형 이동을 하나의 실행 취소 단계로 묶어 기록하고 도형마다 `markAgendaDirty('move-shape')`로 저장을 예약하며(실행 취소/다시 실행 시 글자 도형의 `width: max-content` 자동 폭을 `keepRiddenLabelsAutoSized`로 보존), 도형이 함께 끌리는 중 `Esc`(IME 조합 제외)를 누르면 카드·동료 카드·도형을 모두 시작 자리로 되돌리고 실행 취소 단계를 취소한다. 플래그가 꺼져 있으면 기존(카드만 이동)과 바이트 단위로 동일하다.
  - 드래그 도중 `Esc`를 누르면(IME 조합 중 `isComposing`/`keyCode === 229` 제외) 마키를 취소하고 `mousedown` 시점에 스냅샷해 둔 이전 선택·활성 엔티티를 복원한다(`p3f-marquee-followup`).
- **켜고 끄는 플래그와 기본값**:

| 이름 | 기본값 | 켜는 법 | 임시 이름 |
|---|---|---|---|
| `EGDESK_MARQUEE_SHAPE_FOLLOW` (크롬 env) / `egdesk.marqueeShapeFollow` (Firefox pref) | 꺼짐(`off`) | env `'on'`/`'1'`/`'true'`/`'yes'`/`'enabled'`(우선) 또는 pref `true`/`'on'`/`'1'`/`'true'` | `임시 이름(승인 전)` |

  - 빈 책상 드래그 다중 선택 자체에는 별도 기능 플래그가 없다(**기본 활성**, `select` 도구 기본 동작, 상수 `minDragPx = 4`).
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskCanvasMarquee.sys.mjs`(`임시 이름(승인 전)`), `overlay/JS/eg-desk-surface.uc.js`.
  - 시험: `scripts/egdesk-canvas-marquee.test.mjs`, `scripts/egdesk-marquee-shape-follow.test.mjs`(`임시 이름(승인 전)`), `scripts/egdesk-p0-video-fixes.test.mjs`.
- **알려진 한계**:
  - 드래그 중 창 포커스 이탈(`window blur`) 시에는 마키 상자만 닫히고 `Esc`와 달리 이전 선택 스냅샷은 복원되지 않는다(`mousedown`에서 이미 선택이 해제됨).
  - `4px` 이하 클릭은 선택을 비우기만 하며 항목을 선택하지 않는다.
  - `EGDESK_MARQUEE_SHAPE_FOLLOW` / `egdesk.marqueeShapeFollow`는 크롬 직접 읽기이며 브리지 `/v1/state` capability나 `BRIDGE_COMPOSITION`에는 광고되지 않는다. 다만 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에는 일부러 재현하지 않는 플래그로 한 번 등록돼 있다(marqlist `2350e3a5`).
- **대표님 결정 대기 항목**:
  - `EGDeskCanvasMarquee.sys.mjs` 및 내부 도우미 함수 임시 이름 확정 여부, `blur` 시 이전 선택 복원 여부, `EGDESK_MARQUEE_SHAPE_FOLLOW` / `egdesk.marqueeShapeFollow`(결정 추가 28 대안: 카드 드래그 시 마퀴 선택 도형 동반 이동 및 도형 동반 드래그 중 `Esc` 전체 원복 동작)의 채택·기본값·임시 이름 확정 여부.

### 데스크 휠 통일 매트릭스 및 브라우저 iframe 휠 잠금 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `cbb25ffd`, `e244a330`, 레인 `sb-pref`, `r3fix-chrome-wheel`, `sidedockwheel`):
  1. **전 카드 종류 휠 통일 및 Focus 2분할 보강 (`d2-wheel-matrix`)**:
     - `isCardInFocusOrSideDock(card)`가 Focus 2분할의 보조 칸(`.egd-card-focus-split-secondary` 및 `state.cardFullscreen.split.cardId`)도 Focus 면으로 인식하도록 확장했다.
     - `fullscreenPaneTakesWheel(card)`(`임시 이름(승인 전)`)를 문서 휠 라우터(`routeCanvasWheel`)와 채팅·브라우저 카드 휠 리스너에 연결해, 카드 전체화면/집중 보기(2분할 양쪽 칸 포함)에서는 활성 여부와 무관하게 일반 휠이 캔버스를 팬하지 않고 포인터 아래 창이 직접 스크롤되도록 고정했다(에이전트 잠금 `data-egd-card-lease="agent"` 및 통일 휠 꺼짐 시에는 기존 동작 유지).
     - Focus 2분할 진입·종료·맞바꾸기 및 사이드 독 고정·해제·제거·복원 시 `syncAllBrowserCardWheelLocks()`를 호출한다(사이드 독 이동 시 `<browser>` 페이지 재생성을 고려해 `400ms`·`1400ms` 재동기 포함).
     - 매트릭스 시험(`egdesk-desk-wheel-card-matrix.test.mjs`, `임시 이름(승인 전)`)이 소스의 모든 카드 종류 14종(`KINDS`) × 5개 모드(`desk`, `focus`, `side-dock`, `split-primary`, `split-secondary`) × pref 켜짐/꺼짐 × 활성/비활성 × 수식키 조합과 헤드리스 Gecko 스크롤바 숨김/복원을 검증한다.
  2. **브라우저 카드 iframe(동일·별도 프로세스 포함) 휠 잠금 (`d3-iframe-lock`)**:
     - 기존에는 브라우저 카드의 최상위 문서에만 휠 잠금과 스크롤바 숨김을 걸어 내부 `iframe`이 자체 스크롤되던 문제를 해결했다.
     - 부모 프로세스 모듈 `EGDeskCardScrollFrames.sys.mjs`(`임시 이름(승인 전)`)가 잠긴 `<browser>`의 `browserId` 집합을 `Services.ppmm.sharedData`(`WHEEL_LOCK_SHARED_KEY = 'egdesk.cardScroll.wheelLockedBrowsers.v1'`, `임시 이름(승인 전)`)에 즉시 플러시하고, `getAllBrowsingContextsInSubtree()`(또는 깊이 64 제한 순회)로 찾은 모든 기존 프레임 액터에 `EGDeskCardScroll:SetWheelLock`을 보낸다.
     - `EGDeskCardScroll` 액터 등록을 `allFrames: true`로 바꾸고 `DOMWindowCreated`, `DOMDocElementInserted`, `pageshow` 이벤트를 추가해, 나중에 생성되거나 bfcache(`persisted === true`)에서 복원되는 모든 `iframe`도 페이지 내용·URL을 부모로 보내지 않고 `sharedData`를 읽어 잠금·해제를 동기화한다(`EGDeskCardScrollChild.sys.mjs`).
  3. **`egdesk.deskWheelUnified = off` 시 데스크 카드 네이티브 스크롤바 복원 (`sb-pref`)**:
     - `eg-desk-surface.uc.js`에 `DESK_WHEEL_UNIFIED_OFF_CLASS = 'egd-desk-wheel-unified-off'`(`임시 이름(승인 전)`), `syncDeskWheelUnifiedRootClass`, `installDeskWheelUnifiedPrefObserver`(`Services.prefs.addObserver('egdesk.deskWheelUnified', ...)`, `unload` 시 제거)를 추가했다.
     - pref가 꺼지면 루트 클래스 `egd-desk-wheel-unified-off`를 달고 `syncAllBrowserCardWheelLocks()`와 `state.cardScrollRail?.sync?.()`를 즉시 재동기하며, `EGD-DESIGN-V9-SBPREF`(`임시 이름(승인 전)`) CSS 블록이 데스크 카드와 하위 요소의 `scrollbar-width: auto !important`를 복원한다.
  4. **층 2 크롬 바 휠 연동 및 사이드 독 비활성 카드 휠 자체 스크롤 (`r3fix-chrome-wheel`, `sidedockwheel`)**:
     - **크롬 바 휠 연동 (레인 `r3fix-chrome-wheel`)**: 카드 크롬 층이 켜진 동안(`cardChromeLayerOn()`) 층 2 크롬 바 위 일반 휠은 `resolveCardFromChromeTarget(ev.target, document).card`로 대상 카드를 찾아 `fullscreenPaneTakesWheel` 규칙을 그대로 따른다(집중 보기·2분할에서는 캔버스 팬 차단, 일반 데스크에서는 기존처럼 캔버스 팬).
     - **사이드 독 비활성 카드 휠 자체 스크롤 (레인 `sidedockwheel`)**: 선택 pref `egdesk.sideDockWheel`(`SIDE_DOCK_WHEEL_PREF`, `임시 이름(승인 전)`, 기본 꺼짐, `sideDockInactiveWheelOn()` 1500ms 캐시 + `installSideDockWheelPrefObserver` 즉시 반영·`unload` 해제)이 켜져 있고 `egdesk.deskWheelUnified`(기본 켜짐)도 켜진 동안 `fullscreenPaneTakesWheel(card)`가 에이전트 잠금이 아닌 사이드 독 카드(`.egd-side-dock-card` 또는 `data-side-dock-pinned="true"`)에도 적용된다. 비활성 사이드 독 카드 본문·머리줄·크롬 바 위 일반 휠이 캔버스를 팬하지 않고 해당 카드를 스크롤하며, 비활성 브라우저 카드의 클릭 가로채기 방패(`.egd-card-body-capture`) 위 휠은 `deltaMode`(줄=20px, 페이지=`max(120, bodyHeight * 0.85)`, 픽셀=raw)를 환산해 `driveBrowserCardScroll(card, { mode: 'by', value })`로 원격 `<browser>`에 전달한다. 이 전달은 `r7fix`(R7-M1)부터 `egdesk.sideDockWheel`이 켜져 있을 때(`sideDockInactiveWheelOn()`)만 하며, 꺼져 있으면 집중 보기·2분할 칸 등 전체화면 창의 방패 위 휠도 예전처럼 전달 없이 끝난다(플래그 꺼짐 동일성). 사이드 독 스택 보기의 카드 바깥 형제 노드인 스택 머리줄(`.egd-side-dock-stack-head`, `.egd-side-dock-stack-item`) 위 휠도 같은 규칙으로 캔버스 팬을 막는다.
- **켜고 끄는 플래그와 기본값**:

| 이름 | 기본값 | 켜는 법 | 임시 이름 |
|---|---|---|---|
| `egdesk.deskWheelUnified` (Firefox pref) | 켜짐(`on`) | 기본 켜짐 (`'off'`/`'0'`/`'false'`로 끔, 1500ms 캐시 + pref 관찰자 즉시 반영) | 기존 식별자 |
| `egdesk.sideDockWheel` (Firefox pref) | 꺼짐(`off`) | `'on'` / `'1'` / `1` / `'true'` / `true` (`egdesk.deskWheelUnified` 켜짐 필요, 1500ms 캐시 + pref 관찰자 즉시 반영) | `임시 이름(승인 전)` |
| `egdesk.cardScroll.wheelLockedBrowsers.v1` (`sharedData` 키) | 빈 집합 | 잠긴 브라우저 카드가 생길 때 자동 기록 | `임시 이름(승인 전)` |

- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskCardScrollFrames.sys.mjs`(`임시 이름(승인 전)`), `overlay/resources/EGDeskCardScrollChild.sys.mjs`, `overlay/resources/EGDeskCardScrollParent.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`, `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-DESKTAIL`, `EGD-DESIGN-V9-SBPREF` 모두 `임시 이름(승인 전)`).
  - 시험: `scripts/egdesk-desk-wheel-card-matrix.test.mjs`(`임시 이름(승인 전)`), `scripts/egdesk-desk-wheel-card-matrix.support.mjs`(`임시 이름(승인 전)`), `scripts/egdesk-card-scroll-frames.test.mjs`, `scripts/egdesk-design-v9-detail-polish.test.mjs`, `scripts/egdesk-design-v9-secure.test.mjs`.
- **알려진 한계**:
  - 확장·특권 프로세스(`remoteTypes: ['web', 'file']` 밖) 프레임은 `getActor` 예외로 건너뛴다. `browsingContext.browserId`가 없으면 단일 프레임 메시지 전송으로 폴백한다.
  - `egdesk.sideDockWheel`은 Firefox pref 단독 제어이며 브리지 `/v1/state` capability나 환경변수 미러는 없다.
  - 사이드 독 이동 직후 브라우저 휠 잠금 재동기는 `400ms`·`1400ms` 타이머에 의존하며, 단위 시험은 모의 `sharedData` 기반이라 실제 Gecko APZ 스크롤은 검증하지 않는다.
- **대표님 결정 대기 항목**:
  - `EGDeskCardScrollFrames`, `WHEEL_LOCK_SHARED_KEY`, `setBrowserWheelLock`, `fullscreenPaneTakesWheel`, `egdesk.sideDockWheel`(`SIDE_DOCK_WHEEL_PREF`, `sideDockInactiveWheelOn`, `installSideDockWheelPrefObserver`, 기본 켜짐 전환 여부 포함), `egd-desk-wheel-unified-off`, `EGD-DESIGN-V9-SBPREF` 등 임시 식별자 확정 여부.
- **후속 병합 레인**: `leftdrag`(`EGDESK_LEFT_DRAG_PAN` / `egdesk.leftDragPan`, 켜면 빈 캔버스 왼쪽 끌기 = 캔버스 이동·Shift 끌기 = 선택 사각형), `leftdrag-b`(같은 플래그의 Shift 커서), `marqlist`(검사 목록만), `barwheel`(`egdesk.chromeBarWheel`), `wheeldev`(`EGDESK_WHEEL_BY_INPUT` / `egdesk.wheelByInput`), `wheelint-r`(`EGDESK_TRACKPAD_THREE_FINGER_SCROLL`)는 아래 '후속 병합 레인의 새 플래그와 기본 동작 변화 (2026-12-15 재개분, 레인 `docs7`)' 절 1번 표와 4번 '휠'에 있다(모두 기본 꺼짐).

### 데스크 HUD 화면·카메라 녹화 및 단계 타임라인 동작 (2026-12-15)

- **무엇이 바뀌었나** (커밋 `df0d48d1`, `7eee4b06`, `ff7cf5c8`, `dca4c1d3`, `3e632f05`, 레인 `p6s-b-timeline`, `p6s-a-camera-mic-safety`, `tlfix-timeline`, `pushfix`, `tlredact2`, `objfix`, `h0cwinf3r`, `firstmask`, `r8bfix`):
  1. **데스크 HUD 녹화 버튼·공유 세션 이벤트·마스크 생성 (`p6a-record-button-v2`, `p6s-a-camera-mic-safety`)**:
     - 브리지 `helper/egdesk-screen-recording.mjs`는 `GET /v1/recording`, `POST /v1/recording/{start,stop,report}`를 제공하며, 녹화 시작·종료 시 공유 SSE 이벤트 `{ type: 'recording', state: 'started' | 'stopped', id, startedAtMs, dir }`를 발행한다. `'started'` 이벤트에는 `userInitiated: true | false`를 싣고, 실패한 녹화의 `'stopped'` 이벤트에는 `{ saved: false, reason }`을 싣는다(레인 `p6s-a-camera-mic-safety`).
     - 데스크 HUD(층 3) 상단 바 `#egd-desk-rail`에 `#egd-screen-recording-btn`(`임시 이름(승인 전)`, `EGDeskRecordingHud.sys.mjs`)을 마운트해 시작/중지 토글, 경과 시간(`MM:SS` / `H:MM:SS`), 한국어 동작 안내를 표시하고 창에 `CustomEvent('egdesk-recording-state')`를 발행한다. 플래그가 꺼져 있으면 버튼을 숨기고 네트워크 호출을 하지 않는다.
     - **사람 버튼 시작 일회용 값 검증 (`p6s-a-camera-mic-safety`)**: 녹화 버튼을 누를 때 `EGDeskRecordingHud.sys.mjs`가 크롬에서 암호학적 무작위 일회용 값(`pendingNonce`, 48자 hex, `임시 이름(승인 전)`)을 만들어 `POST /v1/recording/start`에 `{ initiator: 'user', nonce }`로 보내고, 이 창의 `located`(또는 `started`) 보고(`POST /v1/recording/report`)에 `userNonce`(`임시 이름(승인 전)`)로 싣는다. 브리지는 요청의 `initiator === 'user'` + `nonce`와 창의 `userNonce`가 일치할 때만(`confirmUserStart`, 1회 확인 후 즉시 폐기, 응답·세션 이벤트·사이드카 미노출) `userInitiated: true`로 확정한다. 에이전트나 로컬 HTTP 호출로 시작한 녹화는 `userInitiated: false`로 화면만 녹화한다.
     - **첫 프레임 가림 대기 및 마스크 생성 (`firstmask`)**: `EGDeskRecordingMask.sys.mjs`(`임시 이름(승인 전)`)는 `EGDeskScreenRecorder.sys.mjs`의 `cardCoverBoxes`를 재사용해 브라우저 카드(`screenshotMask` 응답 실패·인증/사생활·줌·크기 불일치 시 카드 전체 덮음)와 크롬 민감 입력(`input[type="password"]`, `[data-sensitive]`, `[data-private]`)을 디스플레이 포인트 좌표로 변환해 `locate`의 `initialMask`와 주기 폴링(`100..1000ms`, 기본 `200ms` @ 5fps)으로 전달한다(레인 `p6s-a-camera-mic-safety`에서 기본 타이머를 `EGDeskSystemTimer.sys.mjs`의 `setSystemTimeout`/`clearSystemTimeout`으로 교체). `initialMask`가 있으면 브리지가 네이티브 녹화기에 `--hold-until-mask 3000`(`MASK_HOLD_MS = 3000`, `임시 이름(승인 전)`)을 넘기고(단, 선택 플래그 `EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST=on`(`MASK_HOLD_UNTIL_FIRST_FLAG`, `isMaskHoldUntilFirstEnabled`, `MASK_HOLD_MAX_MS = 60000`, 모두 `임시 이름(승인 전)`, 기본 꺼짐)을 켜면 `Math.min(Math.ceil(maxMs), 60000)`을 전달해 `main.swift:60` 상한 안에서 첫 마스크가 올 때까지 최대 60초 전체 가림을 유지한다), 프로세스 기동 직후(`started` 대기 전) `pushMask`(`임시 이름(승인 전)`)로 초기 마스크를 stdin에 즉시 보낸다. 네이티브 녹화기 `main.swift`는 첫 마스크 줄이 도착(`maskSeen`)하거나 대기 시간이 지날 때까지 모든 프레임을 전체 검은 상자로 덮는다. 좌표/배율 오차(`> 0.05`)·박스 상한(`200`개) 초과·오류 시 화면 전체 덮기(`32768pt` 폴백)로 fail-closed 동작한다.
     - **창 보고 송신자 프로세스 확인 선택 플래그 (`h0cwinf3r`)**: 선택 플래그 `EGDESK_RECORDING_REPORT_CHECK=on`(`REPORT_CHECK`, `createReportPeerIdentifier`, `parseLsofPeer`, `reporterPid`, 모두 `임시 이름(승인 전)`, 기본 꺼짐)이 켜지면 `/v1/recording/report`가 루프백 TCP 연결의 상대 프로세스(`lsof`/`ps`, macOS 전용)를 조회해 허용된 Firefox 실행 파일(`firefox`/`firefox-bin`, `EGDESK_FIREFOX_PROFILE` 설정 시 공백 포함 경로까지 일치 검사)인지 검증하고, `'located'` 보고는 송신자 자신의 pid만 허용하며 녹화당 최초 승인 송신자의 후속 보고만 받는다(조회 오류 시 닫힌 쪽으로 거부). 꺼짐 시 기존 루프백+id 검증과 동일하다.
     - **저장 실패 안내 및 브리지 종료/연결 끊김 처리 (레인 `p6s-a-camera-mic-safety`, `objfix`)**: 실패한 녹화의 `'stopped'` 이벤트(`saved: false`)를 받으면 HUD가 저장 완료 문구 대신 `'화면 녹화를 저장하지 못했습니다: <이유>'`를 안내한다(`recorder-exited`/`recorder-killed`/`bridge-closing` 매핑, `describeRecordingError`는 오류 객체가 들어오면 `message -> code` 순으로 꺼내고 `[object Object]`이거나 비어 있으면 `RECORDING_HUD_COPY.reasonNetwork`로 폴백, 레인 `objfix`). `codex-bridge-server.mjs`의 `shutdown()`은 `await screenRecording.closing()`을 대기(상한 `closingCapMs = 8000ms`, 시간 초과 시 사이드카 실패 기록 + `{ saved: false, reason: 'bridge-closing' }` 정지 이벤트 발행)하고, 브리지 SSE 연결이 끊기면 `eg-desk-surface.uc.js`가 `recordingCameraController.onBridgeDisconnected()`와 `screenRecordingHud.onBridgeDisconnected()`를 호출해 카메라·녹화 표시·타이머를 즉시 정지시키고 재연결 시 브리지 상태를 재동기한다.
     - **창 원천(`source: 'window'`) 녹화의 브리지 종료·연결 끊김 처리 (`h0cwinfix`, `r8bfix`)**: 시작 본문의 `source`는 `egdesk-windows`(기본, 네이티브 녹화기)와 `window`(데스크 창 자체의 `drawSnapshot` + `MediaRecorder`, 마스크 적용, 주 창만 녹화) 둘만 허용한다. 종전 `closing()`은 `window` 원천에서 정지 명령만 보내고 바로 돌아와 브리지가 이벤트 스트림을 닫기 전에 `'stopped'` 세션 이벤트가 나간다는 보장이 없었다. 이제 `closing()`은 `window` 원천도 최대 `closingCapMs`(`8000ms`)까지 창의 자체 `'stopped'` 보고를 기다린 뒤 `finish()`로 마무리해 `'stopped'` 세션 이벤트가 스트림 종료보다 먼저 나가게 하고, 시간 안에 보고가 없으면 상태를 `failed`(`error: 'bridge-closing-timeout'`)로 두고 `{ saved: false, reason: 'bridge-closing' }` 정지 이벤트를 발행한다. 창이 아직 `'started'`를 확인하지 않은(`starting`) 시작은 정지 명령만 보내고 즉시 끝나며, 이미 HTTP 정지(`stopping`)가 창의 보고를 기다리는 중이면 두 번째 정지를 보내지 않고 그 정지가 끝나기를(`finished` 대기자, `finish()`가 `'stopped'` 이벤트를 낸 뒤 호출) 기다린다. `r8bfix`(R8B-L1)에서 진행 중인 `finish()` 약속을 `rec.finishing`(`임시 이름(승인 전)`)에 보관해 이미 시작된 `finish()`도 `closing()`이 남은 상한까지 기다리게 하고, 사이드카 기록을 임시 파일 기록 후 rename 하는 원자적 쓰기(`writeSidecarAtomic`, `임시 이름(승인 전)`)로 바꿔 종료 도중 JSON 잘림을 막았다. 크롬 쪽에서는 브리지 SSE 연결이 끊길 때(`eg-desk-surface.uc.js`) 카메라·녹화 표시 정지에 더해, 이 창의 `screenRecorder`가 녹화 중이면 `screenRecorder.stop('bridge-lost')`를 불러 `window` 원천 녹화를 끝내고 자기 파일을 닫게 하며(정지 단추 표시와 실제 녹화 상태를 맞춤), 끊긴 브리지로 가는 보고 실패는 조용히 무시한다. 새 플래그는 없다(`EGDESK_SCREEN_RECORDING` 켜짐일 때만 해당). `bridge-closing-timeout`은 기존 값이며, 새 내부 식별자·값(`ownStop`, `'bridge-lost'`, `finished` 대기자 키, `rec.finishing`, `writeSidecarAtomic`)은 `임시 이름(승인 전)`이다.
     - **브리지가 강제 종료되어 남은 녹화 파일 정리 (`h0cwinf4`)**: `SIGKILL` 등으로 브리지가 `shutdown()`을 못 돌리고 죽으면 녹화 부속 파일(`<id>.json`)이 `starting`/`recording`으로, 단계 기록(`<id>.timeline.jsonl`)이 `recording.stop` 줄 없이 남는다. 다음 브리지가 녹화 서비스를 만들 때(아무것도 기록하기 전) 한 번만 정리한다. 녹화 서비스의 `failLeftoverSidecars`(`EGDESK_SCREEN_RECORDING=on`일 때만)는 부속 파일의 `state`를 `failed`로 바꾸고 비어 있는 `stopReason`·`error`를 `bridge-closing`으로 채운다(나머지 필드는 그대로, `endedAt`은 알 수 없는 채로 둠). 단계 기록 서비스의 `closeLeftoverTimelines`(`EGDESK_SCREEN_RECORDING=on`과 `EGDESK_RECORDING_TIMELINE=on`이 둘 다 켜졌고 `recordingsDir`를 받았을 때, 브리지가 `screenRecording.snapshot().dir`을 넘김)는 마지막 줄이 `recording.stop`이 아닌 기록의 끝에 같은 필드의 `recording.stop` 줄(`reason: 'bridge-closing'`, `wallMs`는 파일에 보이는 마지막 시각이라 `tMs`가 뒤로 가지 않음, `data.lines`)을 덧붙이기만 한다(기존 바이트는 다시 쓰지 않음). 대상은 `start()`가 만드는 id(`rec-<14자리>-<6자리 hex>`) 이름의 `<dataDir>/recordings` 바로 아래 일반 파일뿐이고(심볼릭 링크·하드 링크 제외, `.mp4`/`.webm` 미디어는 열지 않음), 녹화한 브리지(부속 파일 `runtime.bridgePid`)가 더는 살아 있지 않을 때만 건드린다(`isPidAlive`는 신호 `0`으로 존재만 확인하고 `EPERM`은 살아 있음으로 본다. 부속 파일에 이 브리지 자신의 pid 가 적혀 있으면 죽은 브리지의 재사용 pid 로 본다). 빈 파일, 첫 줄이 이 녹화의 `recording.start`(`source: 'desk'`, `data.recordingId` 일치)가 아닌 파일, 이름이 맞지 않는 파일은 건드리지 않는다. 닫힌 기록은 끝 `64KiB`(`LEFTOVER_TAIL_BYTES`)만 읽어 알아보고 열려 있는 기록만 전체를 읽는다. 해당 플래그가 꺼져 있으면 아무것도 읽지 않는다. 시험: `helper/egdesk-recording-leftover.test.mjs`. 임시 이름(승인 전): `closeLeftoverTimelines`, `failLeftoverSidecars`, `readLeftoverSidecar`, `isPidAlive`, `RECORDING_ID`, `recordingsDir`, `LEFTOVER_TAIL_BYTES`(코드 주석 `H0CWIN F4`).
  2. **녹화 중 원형 카메라 HUD 및 마이크 오디오 캡처 (`p6b-camera`, `p6s-a-camera-mic-safety`)**:
     - 네이티브 녹화기 `helper-native/screen-recorder/main.swift`에 `--mic on|off` / `--no-mic` 옵션과 AVFoundation 마이크 캡처(AAC 모노 44.1kHz 128kbps, `CMSyncConvertTime` 호스트 시계 정렬)를 추가했다. 레인 `p6s-a-camera-mic-safety`에서 **마이크 기본값을 꺼짐(`off`)**으로 바꾸고 `AVCaptureDevice.requestAccess(for: .audio)` 호출을 제거해 macOS 권한 팝업을 띄우지 않고 현재 `authorizationStatus`만 조회한다. 브리지 `recorderArgs`(`임시 이름(승인 전)`)는 항상 `--mic on`(오직 `userInitiated === true`) 또는 `--mic off`를 명시적으로 전달해 환경변수가 에이전트/HTTP 녹화에서 마이크를 켜지 못하게 막는다. 권한 미결정·거부·장치 부재 시 영상만 녹화하고 `audio` 이벤트·`started.mic`로 상태를 알리며, HUD는 `'마이크를 쓸 수 없어 소리 없이 녹화합니다'`를 안내한다.
     - `EGDeskRecordingCamera.sys.mjs`(`임시 이름(승인 전)`)는 브리지 `userInitiated === true`와 이 창의 버튼 시작 확인(`confirmUserStart`)이 모두 참인 녹화에서만 `getUserMedia({ video: { ideal: 320x320, facingMode: 'user' }, audio: false })`로 층 3 우측 하단에 드래그 가능한 `148px` 원형 카메라 `#egd-recording-camera-hud`(`임시 이름(승인 전)`)를 표시한다(아니면 `reason: 'not-user-initiated'`). `'started'` 외 모든 상태값은 정지로 처리하며, 중지·브리지 연결 끊김·트랙 종료·`unload`/`pagehide` 시 모든 미디어 트랙을 즉시 정지한다. `×` 버튼은 설정 pref를 영구히 끄지 않고 이번 녹화 세션에서만 끄는 `hideForSession()`으로 동작하며, `:root.egd-design-virtual` 룩이 꺼져도 깨지지 않도록 구조 스타일(`applyStructuralStyle`)을 직접 적용하고 `EGD-DESIGN-V9-RECCAM`의 `:is(:hover, :focus-within)` 선택자 문법을 수정했다(레인 `p6s-a-camera-mic-safety`).
  3. **녹화 동기화 단계 타임라인 및 안전 경화 (`p6c-step-timeline`, `p6s-b-timeline`, `tlredact2`)**:
     - 5개 원천(`browser`, `terminal`, `agent`, `file`, `desk`)의 사건을 `<dir>/<id>.timeline.jsonl` 한 파일에 JSONL(`{ tMs, wallMs, source, cardId, stepId?, kind, data }`)로 기록한다. 단일 기록자(single writer)는 브리지(`helper/egdesk-recording-timeline.mjs`)이며, 크롬(`EGDeskRecordingTimeline.sys.mjs`)은 로컬 파일에 쓰지 않고 `POST /v1/recording/timeline/events`(최대 `256KB`, 배치당 최대 `200`건)로 전송한다.
     - 녹화 세션과 독립된 시작 버튼은 없으며, `status`(우선) 또는 `state`가 `'started'`일 때만 시작하고 그 외 모든 값(`stopped`, `recording`, `failed`, 미상 등)은 중지한다(`p6s-b-timeline`).
     - 크롬 측은 녹화 시작 시에만 참조 카운트 방식으로 `EGDeskRecordingTimeline` `JSWindowActor`(`EGDeskRecordingTimelineParent`/`Child`)와 메타데이터 전용 `NetworkObserver`(`decodeResponseBodies: false`, `bodyLimit: 0`)·데스크 리스너를 붙이고 중지/언로드 시 즉시 해제한다. `Parent`는 콘텐츠가 주장한 `cardId`를 신뢰하지 않고 `browsingContext -> embedderElement`에서 직접 계산한다.
     - 프라이버시/살균(`EGDeskRecordingTimelineCore.sys.mjs`): http(s) 등 원격 URL은 `origin + 마스킹된 path`만 남기고 쿼리·프래그먼트·사용자정보를 전량 제거하며, **`file://` 로컬 파일 URL(`blob:file://`·`view-source:file://`·`jar:file://` 및 텍스트 내장 경로 포함)은 `'file://'`, 디렉터리 경로, 파일 이름을 일절 남기지 않고 `formatLocalFileUrl`(`임시 이름(승인 전)`)로 `[local-file:.확장자]`(영문 1자 이상 포함 1~8자 영숫자 확장자 소문자) 또는 `[local-file]`로 정규화한다(`origin: 'local-file'`, `LOCAL_FILE_ORIGIN` `임시 이름(승인 전)`, `path: null`, `pathRedacted: true`, 레인 `tlredact2`)**. **자유 텍스트 안에 박힌 `file://` 경계 확정 (`tlobj3`)**: `sanitizeText`는 비밀 패턴 치환보다 먼저 `redactEmbeddedFileUrls`(`임시 이름(승인 전)`)로 경로의 끝을 정해 통째로 가린다(옛 단순 `file://` 정규식 규칙은 제거). 앞에 `blob:`·`view-source:`·`jar:`가 붙은 `file://`도 대상이다(`EMBEDDED_FILE_PREFIX_RE`). 따옴표(`"`·`'`)나 `<...>`로 바로 감싼 경로는 짝이 맞는 닫는 문자까지(줄바꿈이나 다른 URL 스킴을 만나면 포기하고 따옴표 없는 규칙으로) 가린다. 따옴표 없는 경로는 공백·따옴표·꺾쇠·`]`·`}`에서 한 토큰을 끊되 짝이 맞는 괄호(`a(1).txt`, `a (1).txt`)는 경로 안에 두고, 짝 없는 `)`와 바로 뒤에 공백·닫는 괄호·문자열 끝이 오는 쉼표·세미콜론에서 끝낸다(경로 안의 `a;b/secret.txt`는 계속 가리고 `plan.pdf; then closed`의 `;`는 밖에 남는다, `r8m1`, R8-M1). 공백이 든 디렉터리·사용자·파일 이름(한글, Windows `\` 경로 포함)은 같은 문장 조각 안에서 공백 뒤에 경로 구분자 토큰이나 확장자 토큰이 이어질 때만 최대 `6`개 토큰(`EMBEDDED_FILE_MAX_LOOKAHEAD_TOKENS`, `임시 이름(승인 전)`)까지 앞을 살펴 경로에 넣는다. 맨 `file://`·`file:///`는 뒤 문장을 먹지 않고 바로 끝나며, 문장 끝 부호(`,`·`.`·`;`·`!`·`?`·숫자가 뒤따르지 않는 `:`)는 `[local-file...]` 밖에 남긴다(예: `opened file:///Users/me/My Docs/plan.pdf, then closed.` -> `opened [local-file:.pdf], then closed.`). `sanitizeUrl`과 데이터 값 살균(`sanitizeDataValue`의 `url`·`filename`·`href`·`uri` 등 URL 키)도 `blob:`·`view-source:`·`jar:`로 감싼 `file:` 값을 `view-source:[local-file:.html]`처럼 접두 스킴만 남기고 정규화하며, 브리지 `helper/egdesk-recording-timeline.mjs`의 `safeFilePathMeta`는 `file:` 계열 경로 메타를 `sanitizeUrl`로 보내 `[local-file...]`만 남긴다. 헤더는 6개 안전 메타데이터 헤더만 허용, 금지 키 24종(`body`, `cookies`, `authorization`, `password`, `otp`, `fieldvalue` 등) 제거, PEM/JWT/API 키/고엔트로피 토큰 치환, 민감 입력 필드 키·라벨 마스킹 및 일반 문자 키 `[key]` 치환을 적용한다. **터미널 출력은 본문 텍스트를 기록하지 않고 `{ sessionId, bytes, lines }` 수치만 기록한다(`p6s-b-timeline`).**
     - **민감 입력 필드 판정 토큰화 (`tlpin`, R4-L5)**: `isSensitiveElementInfo`(`EGDeskRecordingTimelineCore.sys.mjs`)는 옛 부분 문자열 정규식(`pin`·`token`·`secret` 등이 `shipping`·`spinner`·`opinion`·`pinned`·`pinboard`에도 걸리던 `SENSITIVE_FIELD_RE`)을 버리고, `autocomplete`·`name`·`id`·`aria-label`·`placeholder`·`label` 값을 속성별로 따로(속성끼리 이어 붙여 새 낱말이 생기지 않게) `tokenizeFieldIdentifier`(`임시 이름(승인 전)`: NFKC 정규화 후 camelCase·약어·밑줄·하이픈·숫자·한글/영문 경계에서 소문자 토큰으로 분리, 입력은 `2048`자까지)로 쪼개 대조한다. 대조 대상은 정확한 민감 토큰 집합(`password`·`pwd`·`otp`·`pin`·`ipin`·`secret`·`token`·`cvv`·`ssn` 등), 붙여 쓴 소문자 복합어(`confirmpassword`, `userpin`, `apikey`, `cardnumber` 등), 연속 두 토큰 쌍(`card number`, `api key`, `one time`, `auth code`, `social security` 등), `2fa` 계열, 한국어 표현(`비밀번호`, `인증번호`, `주민등록번호`, `핀 번호` 등, `암호화`는 제외)이다. `type="password"`, `data-sensitive`, `data-private`, 민감 `autocomplete` 값(`current-password`, `new-password`, `one-time-code`, `cc-number`, `cc-csc`, `cc-exp`)은 필드 이름과 무관하게 항상 민감으로 본다. `userPin`·`pin_code`·`PIN번호`·`pinBoard`처럼 `pin`이 독립 토큰이면 보수적으로 민감이고, `pinned`·`pinboard`·`shipping`·`spinner`·`opinion`·`암호화 방식` 같은 일반 낱말은 민감이 아니다. 새 플래그와 기록 형식 변화는 없다(`{ tMs, wallMs, source, cardId, stepId?, kind, data }` 그대로).
     - **콘솔·페이지 오류 본문 기본 미기록 (`tlredact2`)**: `buildConsoleEventData`·`buildJsErrorEventData`(`임시 이름(승인 전)`)는 기본값(`includeConsoleText !== true`)에서 브라우저 `console` 사건의 `text`와 `js.error` 사건의 `message`를 기록하지 않고 메타데이터(`level`, `textLength`, `truncated`, 살균된 `filename`, `lineNumber`, `columnNumber`, `js.error`의 `stack`, `attribution`)만 남긴다. 심층 방어로 `buildTimelineEntry`도 `includeConsoleText !== true`이면 종류가 `console`·`js.error`이거나 `console.`·`js.error.`로 시작하는 사건의 `data`에서 `text`·`message`·`args`·`arguments` 키(비교 시 `_`·`-`를 지우고 소문자로 바꿈)를 중첩 객체·배열 안(깊이 `6`까지)까지 재귀적으로 제거한다(`stripConsoleBodyValues`·`isConsoleTextKind`·`CONSOLE_BODY_DATA_KEYS`, 모두 `임시 이름(승인 전)`, `tlobj3`). 최상위 `text`/`message`가 문자열이고 `textLength`가 아직 없을 때만 길이를 `textLength`로 남기며 중첩 값의 길이는 남기지 않는다. 기록 한 줄의 형식(`{ tMs, wallMs, source, cardId, stepId?, kind, data }`)은 바뀌지 않는다. 살균·절단된 본문(`text`/`message`, `redacted`)이 실제 `.timeline.jsonl`에 남으려면 디버그용 선택 플래그가 **크롬 쪽**(Firefox pref `egdesk.recordingTimelineConsoleText` 또는 Firefox 프로세스 env `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT=on`)과 **브리지 쪽**(브리지 프로세스 env `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT=on`) **두 조건 모두** 켜져 있어야 한다(모두 `임시 이름(승인 전)`, 기본 꺼짐).
- **켜고 끄는 플래그와 기본값**:
  - `EGDESK_SCREEN_RECORDING`(`임시 이름(승인 전)`, 브리지 env): **기본 꺼짐(`off`)**, 정확히 `'on'`일 때만 `/v1/recording*` 라우트와 `/v1/state` capability `screenRecording: true` 활성화.
  - `EGDESK_RECORDING_MIC`(`임시 이름(승인 전)`, 네이티브 녹화기 env) / `--mic on|off` / `--no-mic`: **기본 꺼짐(`off`)**, 네이티브 도구 단독 실행 시 `EGDESK_RECORDING_MIC=on` 또는 `--mic on`일 때만 켠다(레인 `p6s-a-camera-mic-safety`). 브리지 경유 실행에서는 브리지가 항상 `--mic on`(오직 사람이 버튼으로 시작한 `userInitiated === true`) 또는 `--mic off`를 명시적으로 전달한다.
  - `--hold-until-mask <ms>`(`임시 이름(승인 전)`, 네이티브 녹화기 CLI, 범위 `0..60000`): CLI **기본값 `0`**, 브리지가 `initialMask`를 함께 넘길 때는 기본 `MASK_HOLD_MS = 3000`을 전달한다.
  - `EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST`(`MASK_HOLD_UNTIL_FIRST_FLAG`, `임시 이름(승인 전)`, 브리지 env): **기본 꺼짐(`off`)**, 정확히 `'on'`이고 `initialMask`가 있으면 `--hold-until-mask`에 `Math.min(Math.ceil(maxMs), MASK_HOLD_MAX_MS)`(`MASK_HOLD_MAX_MS = 60000`, `main.swift:60` 상한 일치)를 전달한다(레인 `firstmask`).
  - `EGDESK_RECORDING_REPORT_CHECK`(`임시 이름(승인 전)`, 브리지 env): **기본 꺼짐(`off`)**, 정확히 `'on'`일 때 `/v1/recording/report`에서 macOS `lsof`/`ps` 기반 송신자 프로세스(`firefox`/`firefox-bin`, `EGDESK_FIREFOX_PROFILE`)와 pid 일치를 검증한다(레인 `h0cwinf3r`).
  - `egdesk.recording.camera` pref(`임시 이름(승인 전)`): **기본 켜짐(`true`)**, `false`/`0`/`'off'`/`'false'`/`'no'`로 끈다(단, 사람이 버튼으로 시작한 녹화의 `started` + `userInitiated: true`에서만 켜진다).
  - `EGDESK_RECORDING_TIMELINE`(`임시 이름(승인 전)`, 브리지/크롬 env) 및 `egdesk.recordingTimeline` pref(`임시 이름(승인 전)`): **기본 꺼짐(`off`)**. `EGDESK_SCREEN_RECORDING=on`과 함께 켜져야만 동작하며, 마스터 플래그가 꺼져 있으면 무조건 비활성(프록시 미생성, 리스너 미등록). 브리지는 둘 다 `'on'`일 때 `/v1/state` `capabilities.recordingTimeline: true`를 광고한다(`codex-bridge-server.mjs`, `BRIDGE_COMPOSITION` 등록).
  - `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT`(`RECORDING_TIMELINE_CONSOLE_TEXT_FLAG`, `임시 이름(승인 전)`, 브리지/크롬 env) 및 `egdesk.recordingTimelineConsoleText` pref(`RECORDING_TIMELINE_CONSOLE_TEXT_PREF`, `임시 이름(승인 전)`): **기본 꺼짐(`off`)**. 녹화 타임라인 자체가 켜져 있어야 하며, 크롬 쪽(`egdesk.recordingTimelineConsoleText` pref 또는 Firefox 프로세스 `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT=on`, `EGDeskRecordingTimeline.sys.mjs:197-198`)과 브리지 쪽(`EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT=on`, `helper/egdesk-recording-timeline.mjs:221`) **두 조건이 모두 켜져야** `.timeline.jsonl`에 살균된 콘솔·오류 본문이 남는다.
- **관련 모듈·시험 파일**:
  - 모듈: `helper/egdesk-screen-recording.mjs`, `helper-native/screen-recorder/main.swift`, `overlay/resources/EGDeskRecordingHud.sys.mjs`, `overlay/resources/EGDeskRecordingMask.sys.mjs`, `overlay/resources/EGDeskRecordingCamera.sys.mjs`, `overlay/resources/EGDeskRecordingTimelineCore.sys.mjs`, `overlay/resources/EGDeskRecordingTimeline.sys.mjs`, `overlay/resources/EGDeskRecordingTimelineParent.sys.mjs`, `overlay/resources/EGDeskRecordingTimelineChild.sys.mjs`, `helper/egdesk-recording-timeline.mjs`, `helper/codex-bridge-server.mjs`, `overlay/JS/eg-desk-surface.uc.js`, `overlay/CSS/eg-desk-surface.uc.css`(`EGD-DESIGN-V9-RECBUTTON`, `EGD-DESIGN-V9-RECCAM`, 모두 `임시 이름(승인 전)`).
  - 시험: `helper/egdesk-screen-recording-p6a.test.mjs`, `helper/egdesk-recording-safety.test.mjs`, `scripts/egdesk-recording-p6a.test.mjs`, `scripts/egdesk-recording-camera.test.mjs`, `scripts/egdesk-recording-camera-safety.test.mjs`, `scripts/build-screen-recorder.test.mjs`, `helper/egdesk-recording-timeline.test.mjs`, `helper/egdesk-recording-timeline-safety.test.mjs`(`tlobj3`·`tlpin` 추가분 포함), `helper/egdesk-screen-recording-closing.test.mjs`, `helper/egdesk-recording-leftover.test.mjs`, `helper/egdesk-recording-report-check.test.mjs`, `helper/egdesk-screen-recording-firstmask.test.mjs`, `scripts/egdesk-recording-bridge-lost.test.mjs`.
- **알려진 한계**:
  - `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT`는 `/v1/state` `capabilities`나 `BRIDGE_COMPOSITION`으로 광고되지 않는다. 따라서 **크롬 쪽만**(`egdesk.recordingTimelineConsoleText` pref 또는 Firefox env) 켜고 브리지 `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT=on`을 켜지 않으면 크롬이 보낸 본문이 브리지 `buildTimelineEntry` 단계에서 제거되고, 반대로 **브리지 쪽만** 켜고 크롬 쪽을 켜지 않으면 크롬(`EGDeskRecordingTimeline.sys.mjs`)이 처음부터 본문을 빼고 전송한다. 이 플래그도 `helper/egdesk-real-engine-check.mjs`의 `BRIDGE_COMPOSITION.notReproduced.flags`에는 일부러 재현하지 않는 플래그로 한 번 등록돼 있다(nextround C3).
  - `EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST=on`은 `helper-native/screen-recorder/main.swift:60`의 `60000ms` 상한에 맞춰 `MASK_HOLD_MAX_MS = 60000`으로 제한되므로, 60초를 넘는 녹화에서 60초 동안 첫 마스크가 끝내 도착하지 않으면 60초 이후에는 가림이 풀린다.
  - `EGDESK_RECORDING_REPORT_CHECK=on`은 macOS `lsof`/`ps` 전용이며(Windows에서는 모두 거부), 실사용 런처에서 Firefox가 소켓을 자식 프로세스에 두면 pid 불일치로 보고가 거부될 수 있다.
  - 크롬 측 타임라인은 브리지 세션 미오픈(`409`) 또는 통신 오류 시 메모리에 최대 `400`건 / `10초`(`PENDING_MAX_ENTRIES`, `PENDING_MAX_AGE_MS`)만 대기한 뒤 버리며, 로컬 파일 폴백 저장은 하지 않는다.
  - 파일 HTTP 감시(`observeFileHttp`)는 항상 `cardId: null`로 기록하며, `EGDeskRecordingTimelineChild`는 `allFrames: false`로 브라우저 카드 최상위 문서에만 붙는다.
  - 네이티브 녹화기 마이크 권한이 미결정(`notDetermined`)이면 권한 팝업을 띄우지 않으므로 소리 없이 영상만 녹화된다.
  - 터미널 출력 텍스트 캡처는 이번 라운드에서 제외되었다(바이트·줄 수만 기록).
  - 자유 텍스트 `file://` 경계는 휴리스틱이다. 확장자도 경로 구분자도 없는 이름 뒤의 괄호 설명 같은 산문은 `[local-file]` 뒤에 그대로 남고(시험 고정: `opened file:///Users/minsoo/README (see notes.txt)` -> `opened [local-file] (see notes.txt)`), 확장자가 없는 파일은 `.확장자` 표식 없이 `[local-file]`만 남는다.
  - 본문 재귀 제거는 키 이름(`text`·`message`·`args`·`arguments`)만 보고 지우므로, 다른 키(예: `detail`) 아래 문자열은 지우지 않고 문자열 살균(`sanitizeText`)만 거친다.
- **대표님 결정 대기 항목**:
  - `EGDESK_SCREEN_RECORDING`, `EGDESK_RECORDING_TIMELINE`, `EGDESK_RECORDING_TIMELINE_CONSOLE_TEXT`, `EGDESK_RECORDING_MIC`, `EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST`, `EGDESK_RECORDING_REPORT_CHECK`, `--hold-until-mask`, `egdesk.recording.camera`, `egdesk.recordingTimeline`, `egdesk.recordingTimelineConsoleText`, `LOCAL_FILE_ORIGIN` 및 모듈/CSS 블록 이름(`임시 이름(승인 전)`)의 최종 명칭 및 기본 켜짐 전환 여부.
  - 단계 기록 가림 도우미 이름(`redactEmbeddedFileUrls`, `EMBEDDED_FILE_PREFIX_RE`, `EMBEDDED_FILE_MAX_LOOKAHEAD_TOKENS`, `stripConsoleBodyValues`, `isConsoleTextKind`, `CONSOLE_BODY_DATA_KEYS`, `tokenizeFieldIdentifier`)과 자유 텍스트 `file://` 경계 휴리스틱(최대 앞보기 `6`토큰)은 `임시 이름(승인 전)`이며 최종 유지 여부는 대표님 결정 대기이다.
  - 녹화 버튼 배치 위치(`#egd-desk-rail`)와 사람 시작 녹화 한정 마이크·카메라 정책 확인.
- **후속 병합 레인**: `recpath-r`(`EGDESK_RECORDING_DIR_BY_ID`), `f3hang`, `f3winguard`, `r9fix-2`, `recreflog`, `w8close`, `exitfix`(`EGDESK_GRACEFUL_EXIT`)는 아래 '후속 병합 레인의 새 플래그와 기본 동작 변화 (2026-12-15 재개분, 레인 `docs7`)' 절에 있다.

### Esc 캔버스 선택 해제 동작 (2026-12-15)

- **무엇이 바뀌었나** (레인 `escsel`, 판정 보강 `escselm1`, 스토리라인 연동 `flagtests`):
  - `EGDeskLayerStack.sys.mjs`에 기존 UX-06 5단계 `ESCAPE_ORDER`(`menu -> confirm -> panel -> peek -> fullscreen`)를 그대로 유지한 채 그 뒤의 최하위 순위 `SELECTION_RANK = ESCAPE_ORDER.length`(`5`, `임시 이름(승인 전)`)를 추가해 `escapeRank('selection')`가 최하위 순위를 반환하도록 했다.
  - `eg-desk-surface.uc.js`가 `escapeLayers`에 `id: 'canvas-selection'`, `kind: 'selection'`(`임시 이름(승인 전)`) 층을 등록한다. 선택 pref `egdesk.escClearSelection`(`임시 이름(승인 전)`, 기본 꺼짐)이 켜져 있고(판정 규칙은 아래 플래그 항목), 첫 실행 브라우저 집중(`initialBrowserFocus`)·책상 전환(`deskReveal.active`) 중이 아니며, 다른 상위 `Esc` 층이 열려 있지 않고 캔버스 활성·다중 선택(`state.activeEntityId` 또는 `.egd-entity-active, .egd-entity-selected`)이 있을 때만 `Esc`가 `setActiveEntity(null)`(활성 ID가 없으면 `setSelectedEntities([], null)`)로 선택을 해제한다.
  - 입력 칸·편집기(`input`, `textarea`, `select`, `contenteditable`, `role="textbox"|"combobox"|"searchbox"`, `.cm-editor`, `.egdesk-file-code-editor`)나 터미널·브라우저/iframe(`browser`, `iframe`, `webview`, `.egd-terminal-body`, `.xterm`)에 이벤트 대상 또는 `document.activeElement`가 있으면 `canvasEscSelectionZone`(`임시 이름(승인 전)`)이 `field`/`content`로 분류하고 `escapeRoute`가 최하위 `selection` 층의 `field` 입력을 capture·bubble 모두 `field-owns-key`로 거절한다(IME 조합 중 `isComposing`/`keyCode === 229`도 제외).
  - 채팅 작성창 접기 키(`isComposerCollapseKey`)의 `Esc`는 최상위 `Esc` 층이 `selection`뿐이면 양보하지 않고 접기를 계속하며(`escselm1`), 그 밖의 층이 열려 있으면 이전처럼 양보한다. 또한 `spatialStoryline`의 `hasHigherOverlay()`도 `egdesk.escClearSelection`이 켜져 있고 최상위 층이 `selection`뿐이면 상위 오버레이에서 제외해 선택된 카드가 있어도 재생 중 스토리라인 `Esc` 중단을 막지 않는다(`flagtests`, 꺼짐 동작 동일).
- **켜고 끄는 플래그와 기본값**:
  - Firefox pref `egdesk.escClearSelection`(`ESC_CLEAR_SELECTION_PREF`, `임시 이름(승인 전)`): **기본 꺼짐(`off`)**. `escClearSelectionOn()`은 pref 타입을 먼저 보고 판정한다(`escselm1`): 불리언 pref는 `true`일 때만, 정수 pref와 없는 pref는 항상 꺼짐, 문자열 pref는 앞뒤 공백을 지우고 JSON 따옴표(`"on"`)를 벗긴 뒤 대소문자 무관 `on`/`true`일 때만 켜진다(`Services.prefs`를 읽을 수 없을 때만 `readSurfacePref`로 폴백).
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskLayerStack.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`.
  - 시험: `scripts/egdesk-esc-clear-selection.test.mjs`.
- **알려진 한계**:
  - Firefox pref 단독 제어이며 브리지 `/v1/state` capability나 환경변수 미러는 없다.
- **대표님 결정 대기 항목**:
  - `egdesk.escClearSelection`, `canvas-selection`, `SELECTION_RANK`(`임시 이름(승인 전)`) 최종 명칭 및 기본 켜짐 전환 여부.
- **후속 병합 레인**: `escime`(`EGDESK_ESC_TOP_ONLY` / `egdesk.escTopOnly`), `esccombo`, `escfix`, `esctoplist`, `memodrag`, `imecheck-r`는 아래 '후속 병합 레인의 새 플래그와 기본 동작 변화 (2026-12-15 재개분, 레인 `docs7`)' 절 1번과 2번에 있다.

### 오류 객체 안내 문자열 정규화 동작 (2026-12-15)

- **무엇이 바뀌었나** (레인 `objfix`, 공유 모듈 단일화와 병합 = 레인 `tlobj3`/R4-L9, helper 통합 = 레인 `helpererr`, 잔여 경로·R8-L1/L2 정리 = 레인 `errtext2`·`errtext2fix`):
  - 오류 응답이나 예외에 문자열 대신 일반 객체가 넘어올 때 안내 배너·상태 알림에 `[object Object]`가 그대로 노출되지 않도록 오류 문자열 해석을 통일했다. 레인 `objfix`에서는 모듈마다 같은 규칙의 도우미를 따로 두었으나(`fileCardErrorText`, `formatFileErrorText`, `terminalErrorText`, `formatErrorText`, `eg-desk-surface.uc.js`의 인라인 삼항식) 레인 `tlobj3`에서 모두 제거하고 새 공유 모듈 `overlay/resources/EGDeskErrorText.sys.mjs`(`임시 이름(승인 전)`) 하나로 합쳤다. 이어 `helpererr`에서 Node helper 쪽에도 같은 규칙의 공유 모듈 `helper/egdesk-error-text.mjs`(`extractErrorText`, `extractErrorCode`, `임시 이름(승인 전)`)를 두고 MCP·JSON-RPC·엔진 트랜스포트·브리지 HTTP·녹화/타임라인·터미널 등 39개 helper 모듈의 오류 문자열화 경로를 통합했다(동결 파일 `helper/egdesk-desk-http.mjs`는 미수정, 응답 JSON 모양·HTTP 상태 코드 불변).
  - 공유 모듈은 두 함수를 낸다(둘 다 `임시 이름(승인 전)`):
    - `extractErrorText(value, options)`: 문자열이면 공백을 정리하고 비었거나 `[object Object]`이면 빈 문자열을 낸다. 객체(`Error` 포함)이면 `message` -> `code` 순으로 비어 있지 않고 `[object Object]`가 아닌 값을 꺼내며, 둘 다 없으면 빈 문자열이다. `null`/`undefined`/그 밖의 원시값도 기본은 빈 문자열이다. 옵션 `ignoreErrorCodes`(배열)에 든 코드는 `[object Error]` 객체의 `code`일 때만 건너뛰어(파일 도우미의 합성 기본 코드 `FILE_REQUEST_FAILED`가 세부 문구가 되지 않게 함) 응답 오류 객체의 같은 코드는 그대로 꺼낸다. 옵션 `coercePrimitive: true`이면 `null`/`undefined`가 아닌 원시값(숫자·불리언)을 `String(value)`로 바꾼 뒤 같은 정리를 한다.
    - `extractErrorCode(packet)`: 응답 패킷의 최상위 `code`를 먼저, 없으면 `packet.error.code`를 같은 정리 규칙으로 꺼내고 둘 다 없으면 빈 문자열을 낸다.
  - 호출 위치:
    - `eg-desk-surface.uc.js`는 `chrome://userchrome/content/EGDeskErrorText.sys.mjs`를 `ErrorText`로 불러와 `boardNotice`(숫자·불리언도 `coercePrimitive`로 문자열화하고 비면 알림을 그리지 않음), 프로젝트 폴더 요청 응답 오류·연결/해제 실패 문구, 화면·창·보드 구성원 유지 문구, 입력 증거 열기 실패 문구, 브라우저 에이전트 브리지 실패(`Browser agent bridge failed` 폴백)·거절 문구, 그리고 `errtext2`로 정리된 기존 `boardNotice(*.message)` 12곳 전체(빈 문구 시 근처 기존 일반 문구만 재사용)에 쓴다.
    - `EGDeskFileCardState.sys.mjs`는 두 함수를 다시 내보내고 복원 오류·닫기 차단 문구에, `EGDeskFileView.sys.mjs`는 파일 서비스 요청 실패(`Object.assign(new Error(errorText), { code, details })`, 코드 기본값 `FILE_REQUEST_FAILED`)·프로젝트 검사 실행 실패 출력에, `EGDeskTerminalState.sys.mjs`는 터미널 종료·입력 오류에, `EGDeskRecordingHud.sys.mjs`의 `describeRecordingError`는 녹화 오류 사유에 쓴다.
    - `EGDeskRunResult.sys.mjs`는 `extractErrorText`를 다시 내보내 `EGDeskSurfaceTerminal.mjs`(`파일을 열지 못했습니다 · <세부>`)가 쓰고, `EGDeskSurfaceFileCard.mjs`는 `FileCardState`를 거쳐 쓴다. `errtext2`(R8-L2)에서 `eg-desk-surface.uc.js`(7곳)·`EGDeskSurfaceFileCard.mjs`·`EGDeskSurfaceTerminal.mjs`의 약한 `typeof` 대체 분기 9곳을 제거하고 공유 모듈을 직접 호출하도록 통일했으며(슬라이스 시험 하네스가 모듈을 빠뜨리면 즉시 `ReferenceError`로 검출, `errtext2fix`에서 `verify-semantic-zoom.test.mjs`에도 `ErrorText` 주입), R8-L1 수정으로 `EGDeskSurfaceFileCard.mjs`의 복원 알림은 빈 `message`에 내부 코드(`FILE_REQUEST_FAILED`)를 붙이지 않고 `requestLocalFilePacket`은 빈 오류 시 OBJFIX 전 기본 문구 `'파일 요청을 완료하지 못했습니다.'`를 복원했다.
  - 세부 문구가 비어 있을 때의 표시: `boardNotice`는 알림을 그리지 않고, 복합 문구(`화면을 유지했습니다`, `파일 카드를 유지했습니다`, `파일을 열지 못했습니다` 등)는 뒤의 `: <세부>`/` · <세부>`를 생략하며, `describeRecordingError`는 기본 네트워크 안내(`RECORDING_HUD_COPY.reasonNetwork`)로 폴백한다. 파일 보기(`EGDeskFileView`)의 오류 영역은 레인 `objfix`에서는 숨겼으나 이제 기존 문구를 재사용한 `파일 요청에 실패했습니다.`(`FILE_REQUEST_FAILED_TEXT`, `임시 이름(승인 전)`)를 보여 주고, 프로젝트 검사 실행 실패의 `output`은 `검사 실행을 확인하지 못했습니다.`로 폴백한다.
- **켜고 끄는 플래그와 기본값**:
  - 별도 기능 플래그 없음(**항상 활성**).
- **관련 모듈·시험 파일**:
  - 모듈: `overlay/resources/EGDeskErrorText.sys.mjs`(`임시 이름(승인 전)`, 신규), `helper/egdesk-error-text.mjs`(`임시 이름(승인 전)`, 신규) 및 helper 39개 모듈, `overlay/JS/eg-desk-surface.uc.js`, `overlay/resources/EGDeskFileCardState.sys.mjs`, `overlay/resources/EGDeskFileView.sys.mjs`, `overlay/resources/EGDeskRecordingHud.sys.mjs`, `overlay/resources/EGDeskRunResult.sys.mjs`, `overlay/resources/EGDeskTerminalState.sys.mjs`, `overlay/resources/surface/EGDeskSurfaceFileCard.mjs`, `overlay/resources/surface/EGDeskSurfaceTerminal.mjs`.
  - 시험: `scripts/egdesk-error-object-notice.test.mjs`(`TLOBJ3-4`, `ERRTEXT2-1..3`), `helper/egdesk-error-text.test.mjs`(`임시 이름(승인 전)`), `helper/egdesk-file-service.test.mjs`(파일 보기 컴파일 시 공유 모듈을 함께 인라인).
- **알려진 한계**:
  - `eg-desk-surface.uc.js`에 레인 `docs5b` 기준 남아 있던 `boardNotice(*.message)` 직접 전달 경로는 `errtext2`에서 모두 공유 해석기(`ErrorText`)를 거치도록 정리했다(잔존 0곳).
  - `ignoreErrorCodes`는 `[object Error]` 객체에만 적용되므로, `Error`가 아닌 일반 객체로 온 `{ code: 'FILE_REQUEST_FAILED' }`는 코드가 그대로 세부 문구가 된다(단, `EGDeskSurfaceFileCard.mjs` 복원 알림은 `error?.message`만 넘겨 내부 코드 노출을 차단한다).
- **대표님 결정 대기 항목**:
  - `EGDeskErrorText`, `helper/egdesk-error-text.mjs`, `extractErrorText`, `extractErrorCode`, `ignoreErrorCodes`, `coercePrimitive`, `FILE_REQUEST_FAILED_TEXT` 등 공유 모듈과 옵션의 임시 이름 유지 여부.

### 후속 병합 레인의 새 플래그와 기본 동작 변화 (2026-12-15 재개분, 레인 `docs7`)

> - **범위**: 레인 `docs6` 병합 뒤 통합 이력 첫 부모에 들어온 레인(`perfxlate-r`부터 `leftdrag-b`까지)과, `docs6` 작업 중에 병합되어 그 문서에 빠진 6개 레인(`f3hang`, `backbardim`, `barwheel`, `recpath-r`, `topclamp-r`, `activebar-r`). 근거는 각 레인의 코드(브리지 능력 주석, `helper/egdesk-real-engine-check.mjs` 플래그 목록, 모듈 머리 주석)와 레인 보고다.
> - **인용**: 이 절은 커밋 해시 대신 레인 이름으로 인용한다(통합 이력의 해시는 공개 이력 재작성 뒤 바뀌어 공개 저장소에 없다). 위 절들의 기존 해시 인용은 그대로 둔다.
> - **이름과 기본값**: 이 절의 새 플래그(환경변수), Firefox pref, 브리지 능력 키, 루트 속성, `sharedData` 키, CSS 블록 이름은 **모두 기본 꺼짐**이고 `임시 이름(대표님 승인 대기)`이다. 새 화면 문구는 없다.

#### 1. 새 플래그 표 (모두 기본 꺼짐, `임시 이름(대표님 승인 대기)`)

| 이름 (종류) | 켜는 법 | 브리지 능력 키 / 루트 표식 | 켰을 때 동작 | 레인 |
|---|---|---|---|---|
| `EGDESK_CHROME_OCCLUDED_BAR_DIM` (브리지 env) | 정확히 `on` | `chromeOccludedBarDim` / `data-egd-chrome-occluded-bar-dim="1"` | 앞 카드에 가려진 뒤 카드 크롬 바 부분을 잘라 숨기는 대신, 기존 토큰으로 흐리게 그린 시각 전용 복제 바(`.egd-card-chrome-dim-item`, `pointer-events: none`, `aria-hidden="true"`)로 보여 준다. 실제 크롬 항목은 기존 `clip-path` 구멍을 유지해 클릭·호버·끌기는 계속 앞 카드가 받는다(결정 16 대안 (나)). | `backbardim`, `allflags` |
| `egdesk.chromeBarWheel` (Firefox pref) | `'on'`/`'1'`/`1`/`'true'`/`true` (1500ms 캐시) | 없음(pref 단독) | 카드 전체화면(집중 보기·최대화·Focus 2분할의 두 칸)에서 카드 밖 크롬 바 위 일반 휠을 그 바의 카드 본문 스크롤로 넘긴다(결정 11 대안 (나)). 수식키 휠, 가로 휠, 데스크·사이드 독 카드, 에이전트가 잡은 카드, 스크롤할 곳이 없는 본문은 지금 규칙(바 위 일반 휠 무시)을 따른다. Browser 카드는 레일과 같은 액터 경로·배율(1.35)로 최상위 문서만 스크롤한다. | `barwheel` |
| `EGDESK_RECORDING_DIR_BY_ID` (브리지 env, 녹화 서비스와 창이 읽음) | 정확히 `on` | 능력 키 없음 | 녹화 방송(창 `start` 명령, `recording` 세션 이벤트)에서 홈 경로가 든 절대 폴더 `dir`를 빼고, 필요한 쪽이 녹화 id로 묻는다(창: 기존 루프백 `GET /v1/recording`, 같은 프로세스 모듈: `dirOf(id)`). 녹화 시작 때 한 번 읽어 한 녹화 안에서 두 모양을 섞지 않는다. 꺼짐은 모든 방송이 예전과 바이트까지 같다. | `recpath-r` |
| `EGDESK_CARD_CHROME_TOP_CLAMP` (브리지 env) | 정확히 `on` | `cardChromeTopClamp` / `data-egd-chrome-top-clamp="1"` | 카드 윗변이 화면 사용 영역(데스크: 상단 바 아래, 집중 보기·2분할: 0) 위로 나가면 크롬 바를 그 안쪽에 불투명 배경(`--egd-surface-elevated`)과 아래 경계선으로 붙이고, 2분할의 위 여백 32px를 없애며, 카드가 화면 밖으로 다 나가면 바도 숨긴다(결정 25 대안 (나) + 추가 29 대안). | `topclamp-r`, `allflags` |
| `EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD` (브리지 env) | 정확히 `on` | `cardChromeActiveBarHead` / `data-egd-active-bar-head="1"` | 활성 카드 크롬 바 배경에 기존 활성 카드 머리 그라데이션 토큰을 다시 쓴다. 새 색·새 토큰 없음, 선택 테두리·가려진 뒤 바·룩 꺼짐 동작은 그대로(결정 16 대안 (나)). | `activebar-r`, `allflags` |
| `EGDESK_CARD_CHROME_TRANSLATE` (브리지 env) | 정확히 `on` | `cardChromeTranslate` / `data-egd-card-chrome-translate="1"` | 층 2 크롬 바·선택 링·빠른 작업 막대·화면 고정 스크롤 레일의 위치를 `left`/`top` 대신 `transform: translate3d`로 쓰고, `syncNow`에서 미리 계산한 레일 화면 기하를 다시 써서 레일 `getBoundingClientRect` 재측정을 없앤다(레일 `transform` 전환도 뺌). 레인 `xlatesnap`(새 플래그 없음): 켬일 때만 창의 `devicePixelRatio`를 읽어 바·선택 링·빠른 작업 막대의 translate 값을 장치 픽셀 격자(`Math.round(v * dpr) / dpr`)에 맞추고, 해상도(dppx) 변화를 `matchMedia`로 구독해 다시 맞춘다. 꺼짐은 DPR을 읽지도 구독하지도 않는다. | `perfxlate-r`, `xlatesnap` |
| `EGDESK_CARD_CHROME_LOOKOFF` (브리지 env) | 정확히 `on` | `cardChromeLookOff` | 룩 꺼짐에서도 층 2 카드 크롬 층과 선택 링을 켜 두고 옛 카드 크롬은 숨긴다(결정 16 대안 (나)). 룩 꺼짐 장식과 집중 보기 동작은 그대로다. | `lookoffchrome-r` |
| `EGDESK_CARD_CHROME_SUBBAR` (브리지 env) | 정확히 `on` | `cardChromeSubbar` / `data-egd-card-chrome-subbar="1"` | 카드 머리의 둘째 줄을 층 2(`#egd-card-chrome-layer`)의 화면 고정 크기로 분리한다: 브라우저 툴바(32px)·메모 타깃바(28px)(레인 `p7chrome-a-r`), 온톨로지 렌즈 줄(22px)·채팅 대화 머리줄(40px)·최소화 타일(96x96px)(레인 `p7chrome-b-r`). 40% 이하(zoom <= 0.405)에서는 활성·선택·호버·초점 카드에만 보인다. | `p7chrome-a-r`, `p7chrome-b-r` |
| `EGDESK_CARD_CHROME_OCCLUSION_CACHE` (브리지 env) | 정확히 `on` | `cardChromeOcclusionCache` | 순수 팬 프레임에서 층 2 크롬 가림과 `overlayOccluders`를 다시 쓰고, `dirtyMetadataIds`가 일부일 때 깨끗한 카드는 `useFastCamera`를 유지한다. 레인 `r10l3`(켬에서만): 장치 픽셀 비율을 가림 캐시 키에 넣어 같은 CSS 크기에서 1x/2x 모니터를 옮기면 캐시를 버리고, 예약된 부분 dirty 동기화가 남아 있으면 동기화가 끝난 것으로 보지 않는다. | `perfocc`, `r10l3` |
| `EGDESK_FOCUS_EXIT_SMOOTH` (env) / `egdesk.focusExitSmooth` (pref), 창이 직접 읽음 | env 정확히 `on`, 또는 문자열 pref `on` | 능력 키 없음 | 집중 보기 종료 경로(`deskRevealAnimateTo`, `exitCardFullscreen`)의 강제 레이아웃, 의미 투영 갱신, 주변 크롬 겹침 동기화를 카메라가 멈춘 뒤로 미룬다. 레인 `v9order`(R10 검토 수정분): 애니메이터가 시작하지 않거나(줄인 움직임·같은 자리) 도중 취소로 끝나면 미룬 동기화를 바로 다시 예약하고, 꺼짐 경로는 플래그를 먼저 보아 상태를 읽지 않는다. | `focusexit-2`, `v9order` |
| `EGDESK_FOCUS_LOOKOFF` (브리지 env) | 정확히 `on` | `focusLookOff` / `data-egd-focus-lookoff` | 룩 꺼짐 집중 보기에서 집중 보기 알약과 종료 단추를 화면 아래 가운데 안에 두고 그 자리만큼 카드 아래를 비우며, 카드 자석 포트 4개를 카드 흐름 밖(가장자리 고정, 쉴 때 숨김)으로 뺀다. 레인 `lookoffsplit`: 룩 꺼짐 2분할에서 오른쪽 칸 카드를 보이게 하고(룩 켬과 같은 보임·불투명·포인터 값, 테두리·모서리·그림자 0) 분할 구분선에 자리 규칙(고정 위치·겹침 순서·끌기 커서)만 준다. 레인 `lookoffsplit2`: 그 오른쪽 칸 카드에 룩 켬과 같은 `min-width: 0; min-height: 0`을 줘, 구분선을 끝(75%)까지 끌어 칸이 카드 기본 최소 폭 320px 아래로 줄어도 카드가 칸 밖으로 넘치지 않는다(전: 1280 폭 2px, 1024 폭 66px, 800 폭 80px 넘침). 플래그가 켜졌을 때만 `<style id="egd-focus-lookoff-style">`을 붙이며 기존 `--egd-*` 토큰만 쓴다. | `lookofffocus`, `lookoffsplit`, `lookoffsplit2` |
| `EGDESK_PERF_SETTLE_DEFER` (브리지 env) | 정확히 `on` | `perfSettleDefer` | 늦게 온 카메라 활주 프레임이 제스처 도중 정확 정착 렌더를 강제하지 않는다. 다음 프레임이 보이는 창에 예약돼 있으면 카메라 묶음 정지 타이머가 140ms 주기로 최대 3번 더 기다리고, 느린 프레임은 입력이 멈춘 뒤에만 목표로 맞춘다. 정착 자세와 겉모습은 같다. | `perfbatch` |
| `EGDESK_WIDGET_TITLE_NAME_BOX` (브리지 env) | 정확히 `on` | `widgetTitleNameBox` | 크롬 층이 숨긴 위젯 카드의 옛 이름 상자(종류 아이콘·종류 표·제목, `.egd-desk-window-identity`)를 카드 본문 윗줄(층 1)로 다시 보여 주고, 그 더블클릭이 기존 위젯 제목 편집기를 연다(결정 17 C안, 새 요소·문구 없음). | `widgetc-r` |
| `EGDESK_FOCUS_HIDE_BOARD_LABEL` (브리지 env) | 정확히 `on` | `focusHideBoardLabel` / `data-egd-focus-hide-board-label="1"` | 집중 보기(단일·2분할) 중 캔버스 보드 영역 틀(`.egd-board-region`)과 보드 이름표를 숨겨 집중 카드 본문·크롬 바·알약 위에 겹치지 않게 한다. | `focuslabel` |
| `EGDESK_TILE_TITLE_SEPARATOR` (브리지 env) | 정확히 `on` | `tileTitleSeparator` | 축소(윤곽·랜드마크) 타일에서 자식이 여럿인 카드 이름 글자(위젯 종류 표와 제목 등)를 기존 가운뎃점 구분자로 잇는다. | `focuslabel` |
| `EGDESK_SCROLL_RAIL_CAMERA_DEFER` (브리지 env) | 정확히 `on` | `scrollRailCameraDefer` | 카메라가 움직이는 동안 스크롤 레일 메트릭 재측정을 멈추고 마지막 레일 기하를 화면 투영만 하며, 정착 뒤 한 번 재측정한다. 카드 스크롤·크기·내용 변화는 바로 무효화한다. | `perfrail` |
| `EGDESK_ESC_TOP_ONLY` (env) / `egdesk.escTopOnly` (pref), 창이 직접 읽음 | env `1`/`on`/`true`, 또는 불리언 pref `true` | 능력 키 없음 | Esc 한 번은 위에서 하나만 처리한다. 앞선 처리기가 이미 쓴 Esc(`defaultPrevented`)나 열린 메뉴 안의 Esc에는 드래그 취소·따라가기 중단·강조 도구 해제 같은 아래 처리기가 양보하고, 열린 온톨로지 그래프 노드 카드가 선택 해제 층보다 먼저 닫힌다. | `escime` |
| `EGDESK_CARD_CHROME_PARTIAL_SYNC` (브리지 env) | 정확히 `on` | `cardChromePartialSync` / `data-egd-card-chrome-partial-sync` | 화면 밖 크롬 바를 `hidden` 속성 대신 임시 표식과 인라인 `visibility`로 숨겨 프레임을 다시 만들지 않고, 크롬 바 끌기 때 끌린 카드와 기하 서명이 바뀐 카드만 재측정하며, 카드 클래스·의미 단계 변화는 빠른 카메라 경로를 유지한 채 그 카드만 재측정한다. | `perfchrome` |
| `EGDESK_CARD_CHROME_PILL` (브리지 env) | 정확히 `on` (카드 크롬 층도 켜져 있어야 적용) | `cardChromePill` / `data-egd-card-chrome-pill="1"`, 알약 표식 `data-connector-placement` | 선 아래에 놓인 연결선 이름 알약과 알약에서 연 이름 편집 칸이 모든 줌에서 화면 크기와 화면 px 간격(24px)을 지킨다. | `p7chrome-d` |
| `EGDESK_CHROME_LAYER_PILL` (브리지 env) | 정확히 `on` (카드 크롬 층도 켜져 있어야 적용) | `chromeLayerPill` / `data-egd-chrome-layer-pill="1"`, 층 2 알약 호스트 `#egd-card-chrome-pill-host` | 연결선 이름 알약과 알약에서 연 이름 편집 칸을 층 1(`#egd-canvas-layer`)에서 층 2(`#egd-card-chrome-layer`) 안의 호스트로 옮겨, 카드 크롬 바가 알약을 덮지 않게 한다. 호스트는 캔버스 층의 카메라 변환을 그대로 받아 알약이 캔버스 좌표와 자기 변환을 유지하고, 크롬 층이 켜졌을 때만 붙으며 연결선 층을 숨기는 보기(집중 보기·전체화면·2분할 등)에서는 숨는다. CSS `EGD-DESIGN-V9-CHROMEPILLLAYER`. | `p7chrome-e-r` |
| `EGDESK_GRACEFUL_EXIT` (브리지·MCP stdio 프로세스 env) | 정확히 `on` | 능력 키 없음(프로세스 종료만) | 브리지 종료가 그동안 `exit` 처리기만 닫던 자기 핸들(상주 app-server, 프로필 서버, rpc, 소켓, 터미널 감시)을 닫고, 사이드카를 쓰는 중인 녹화 마무리를 상한(2000ms)까지 기다린 뒤 `process.exit()` 대신 `process.exitCode`로 자연 종료한다. unref한 워치독은 3000ms 뒤에도 무언가 이벤트 루프를 붙잡고 있을 때만 그것을 기록하고 `process.exit`를 부른다. MCP stdio 4종(`egdesk-mcp-stdio`, `egdesk-desk-mcp-stdio`, `egdesk-brief-mcp-stdio`, `antigravity-card-mcp-stdio`)은 stdin 읽기를 멈추고 자연 종료한다. | `exitfix` |
| `EGDESK_CARD_EDGE_SCREEN_PX` (브리지 env) | 정확히 `on` (룩 켬에서만 적용) | `cardEdgeScreenPx` / `data-egd-card-edge-screen="1"` | 캔버스 카드 아래 모서리 반지름(과 말하기 맥박 계수)을 모든 카메라 줌에서 100% 때의 화면 크기로 둔다. 카드 가장자리와 그림자는 그대로다(그리기만). | `p7chrome-c` |
| `EGDESK_WHEEL_BY_INPUT` (브리지 env) / `egdesk.wheelByInput` (pref) | env 정확히 `on`, 또는 문자열 pref `on` | `wheelByInput`, `sharedData` 키 `egdesk.cardScroll.wheelLinePass.v1` | 입력 종류로 데스크 휠을 가른다. 아래 4번 '휠' 항목. | `wheeldev`, `wheelint-r` |
| `EGDESK_TRACKPAD_THREE_FINGER_SCROLL` (브리지 env) | 정확히 `on` | `trackpadThreeFingerScroll`, 창 보고 `POST /v1/trackpad-three-finger/window`, 상태 `GET /v1/trackpad-three-finger`, `/events` 프레임 `trackpad.three-finger` | 트랙패드 세 손가락 끌기로 데스크 카드를 스크롤한다(macOS 네이티브 도우미 경로). 아래 4번 '휠' 항목. 꺼짐이면 경로가 404이고 도우미를 띄우지 않으며 트랙패드 설정도 읽지 않고 능력 키도 없다. | `wheelint-r` |
| `EGDESK_LEFT_DRAG_PAN` (env) / `egdesk.leftDragPan` (pref), 창이 직접 읽음 | env `on`/`true`/`1`/`yes`/`enabled`(env가 읽히는 값이면 pref보다 먼저 따름, `off` 등도 그대로), 아니면 불리언 pref `true` 또는 문자열 pref 같은 값 | 능력 키 없음 | 선택 도구에서 빈 캔버스 왼쪽 끌기 = 캔버스 이동(누른 점에서 4px를 넘게 움직여야 시작), Shift 단독 끌기 = 선택 사각형. 아래 4번 '휠' 항목. | `leftdrag` |

- 시험 전용 이름(제품 플래그 아님): `EGDESK_WHEELDEV_GECKO_OUT`은 `scripts/egdesk-wheel-by-input-gecko.test.mjs`가 실측 JSON을 남길 경로(선택)다. `egdesk.local`은 `scripts/egdesk-card-chrome-subbar.test.mjs`의 시험 URL 호스트일 뿐이다. `EGDESK_TRACKPAD_THREE_FINGER_SIMULATE`(세 손가락 플래그가 켜져 있을 때만, 그 파일을 표준 입력으로 도우미를 `--simulate`로 돌려 장치를 열지 않음)와 `EGDESK_TRACKPAD_THREE_FINGER_HELPER`(도우미 실행 파일 경로 바꾸기)는 시험·개발용 이름이다(`임시 이름(대표님 승인 대기)`).
- 플래그 조합 충돌 수정(레인 `allflags`, 모두 해당 플래그를 함께 켰을 때만 동작이 바뀜): (1) `EGDESK_CHROME_FOCUS_TAB` + `EGDESK_WIDGET_TITLE_EDIT_BUTTON`: 위젯 연필 단추도 집중 보기 Tab 제외 대상이 된다. (2) `EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD` + `EGDESK_CARD_CHROME_TOP_CLAMP`: 상단에 붙은 바에서도 활성 그라데이션이 남는다(`EGD-DESIGN-V9-ACTIVEBAR` 블록 위치 이동). (3) `EGDESK_CHROME_OCCLUDED_BAR_DIM` + `EGDESK_CARD_CHROME_TOP_CLAMP`: 흐림 바도 상단 고정 위치를 따르고 가림 구멍 판정이 바 위치를 쓴다. (4) `EGDESK_CHROME_OCCLUDED_BAR_DIM` + 집중 보기·2분할: 배경의 비집중 데스크 카드에는 흐림 바를 그리지 않는다.
- 플래그 조합 충돌 수정 2차(레인 `allflags2`, 새 플래그 없음): `EGDESK_FOCUS_LOOKOFF`와 `EGDESK_CARD_CHROME_LOOKOFF`를 함께 켠 룩 꺼짐(루트 `data-egd-focus-lookoff`와 `data-egd-card-chrome-lookoff`가 둘 다 `1`)에서만, 채팅 입력 칸 높이를 `ResizeObserver` 콜백 안에서 바로 바꾸지 않고 다음 애니메이션 프레임에 맞춘다. 룩 꺼짐 전환에서 본문 높이와 입력 칸 높이가 한 번에 바뀌어 `ResizeObserver` 반복 경고가 콘솔 오류로 남던 조합이다. 그 밖의 경우는 지금처럼 바로 맞춘다. uc.js 표식 `ALLFLAGS2-COMPOSER-DEFER-BEGIN`/`END`(`임시 이름(대표님 승인 대기)`). 시험: `scripts/egdesk-allflags2-conflicts.test.mjs`.
- 플래그 조합 결함 수정(레인 `occdim`, 새 플래그 없음): `EGDESK_CARD_CHROME_OCCLUSION_CACHE`와 `EGDESK_CHROME_OCCLUDED_BAR_DIM`을 함께 켰을 때 가려진 카드의 흐림 복제 바(`.egd-card-chrome-dim-item`)가 카메라 정지 뒤와 `syncNow()` 뒤에도 남던 결함을 고쳤다. 빠른 카메라 프레임은 월드 캐시와 카메라 산술로 투영한 사각형으로 가림 구멍을 계산해 배율이 1에 아주 가까울 때 1e-5쯤 오차가 남는데, 캐시 켬 경로의 허용 오차(1e-3) 순수 팬 재사용이 실측 프레임(정지 후 1회 재측정, `syncNow()`, 빠르지 않은 동기화)에서도 그 구멍을 넘겨받았다. 이제 그 재사용은 빠른 프레임에서만 쓰고, 실측 프레임은 캐시 꺼짐 경로처럼 정확 비교나 재계산으로 판정하며 빠른 프레임 결과(`approx` 표시)를 다시 쓰지 않는다. 빠른 프레임 재사용(성능 경로)과 캐시 꺼짐 경로는 그대로다. 모듈: `overlay/resources/EGDeskCardChromeLayer.sys.mjs`. 시험: `scripts/egdesk-card-chrome-occdim.test.mjs`.
- 기존 플래그 뒤에서 바뀐 동작:
  - `EGDESK_RECORDING_REPORT_CHECK`(기존 임시 플래그) 켬이어도 macOS가 아니거나 `/usr/sbin/lsof`·`/bin/ps`가 없으면 보고 송신자 확인을 건너뛰고(꺼짐과 같은 경로) 이유를 한 번만 기록한다(레인 `f3winguard`). 같은 확인에서 실패한 lsof·ps 답은 pid별로 캐시하지 않는다(레인 `r9fix-2`). 확인이 `/report`를 거부하면(403) 그 거부 이유를 브리지 로그에 이유마다 10초에 한 번까지 남긴다. 이유 토큰만 쓰고 pid·경로·요청 본문은 쓰지 않으며, 확인이 꺼져 있으면 이 경로에 오지 않는다. 전에는 거부가 흔적 없이 끝나 녹화가 나중에 `no-window-ack`로만 실패했다(레인 `recreflog`, 새 플래그 없음, 내부 이름 `reportRefusalLog`·`logReportRefusal`은 `임시 이름(대표님 승인 대기)`).
  - `EGDESK_RECORDING_REFUSAL_REASON`(브리지 env, 정확히 `on`, 기본 꺼짐, `임시 이름(대표님 승인 대기)`, 레인 `rechud-1216` / RECHUD (가)): `EGDESK_RECORDING_REPORT_CHECK` 켬과 함께 쓰며 녹화 시작 때 한 번 읽어 고정한다. 시작 중인 녹화 `id`를 지목해 처음 거부된 `/report`의 사유를 고정 허용 목록 토큰(목록 밖은 `reporter-other`, pid·경로·요청 본문 미포함)으로 기록하고, 그 녹화가 `no-window-ack`(504)로 끝날 때만 start 응답의 `recording`과 `GET /v1/recording`의 `last`에 `reporterRefusal`로 내보낸다(403 응답·거부 로그·SSE 방송·`status`/`reason`/`error` 불변, 첫 거부 즉시 실패 없음, 꺼짐은 바이트 동일). HUD는 새 문구 없이 기존 `reasonNoWindow`를 유지한다(`reporter-check-failed` 문구 변경과 (나) 새 문구는 대표님 결정 대기; 내부 이름 `refusalReason`·`reporterRefusal`·`noteReporterRefusal`·`REPORTER_REFUSAL_TOKENS`와 시험 `helper/egdesk-recording-refusal-reason.test.mjs`도 `임시 이름(대표님 승인 대기)`).
  - 녹화 서비스가 켜진 경우 강제 종료된 브리지가 남긴 사이드카 임시 파일(`<id>.json.<pid>.<8 hex>.tmp`)을 그 브리지가 없거나 같은 pid를 다시 쓰는 경우에만 지운다(레인 `r9fix-2`).
  - `egdesk.escClearSelection`(기존 임시 pref) 켬 조합(레인 `esccombo`): 스토리라인 일시정지 HUD가 선택 해제보다 먼저 Esc를 받고(Esc1 재생 중단, Esc2 HUD 닫기, Esc3 선택 해제), 카드·프레임 끌기 도중 Esc는 선택을 풀지 않는다. `egdesk.marqueeShapeFollow` 켬 + 메뉴 열림에서는 Esc 한 번이 메뉴만 닫고, 도형 동반 끌기 Esc 취소 뒤 `_egdLayerChromeDragActive` 표식을 지운다.

#### 2. 기본 동작 변화 (플래그 없이 기본 경로가 바뀐 레인)

- **IME 조합 중 키 무시 (`imecheck-r`)**: overlay의 키 처리기에 조합 중 키(`ev.isComposing || ev.keyCode === 229`)를 무시하는 가드 줄 62개를 더했다(기존 `isComposing` 판정 10곳은 `keyCode === 229`도 함께 보도록 바뀜). 한글 등 입력기가 조합 중인 Enter·Esc·화살표 같은 키가 캔버스·메뉴·카드 동작을 일으키지 않는다. 시험: `scripts/egdesk-ime-composition-guards.test.mjs`.
- **끌기 Esc의 조합 중 키와 취소 표식 (`escime`)**: 카드·프레임 끌기 중 Esc 처리기도 조합 중 Esc를 입력기 몫으로 남긴다. 크롬 층의 끌기가 취소되면 내부 표식 `card._egdLayerChromeDragActive`를 지운다(읽는 곳 없는 내부 표식).
- **메모 끌기 취소 표식 정리 (`memodrag`)**: 메모 카드를 층 2 크롬 바로 끌던 중 취소 경로(`pointercancel`, `_egdCancelDrag()`, 옛 머리줄 끌기의 `blur`·취소)로 끝나면 `dragFrom`, `root._memoDragging`, `card._egdLayerChromeDragActive`, `card._egdLayerChromeResizeActive`를 지운다. 전에는 표식이 남아 기준(anchor) 카드를 옮겨도 메모 위치 동기화가 멈추고 뒤이은 `mouseup`이 잘못 다시 붙였다. 무엇을 언제 저장하는지와 정상 놓기 경로는 그대로다. 시험: `scripts/egdesk-memo-drag-cancel.test.mjs`.
- **Esc 선택 해제 판정 중복 줄 제거 (`escfix`)**: `hasCanvasSelectionForEsc()`에 남아 있던 가드 없는 `isStorylineHudOpenForEsc()` 호출 한 줄을 지웠다. 같은 판정이 바로 윗줄(`typeof` 가드)에 남아 있어 결과는 같고, 함수를 따로 잘라 쓰는 시험에서 참조 오류가 나지 않는다.
- **CLI 종료 방식 (`exitfix` 1단계)**: `helper/antigravity-card-mcp-stdio.mjs`(필수 환경변수 없이 시작할 때), `scripts/egdesk-ontology-compare-cli.mjs`, `scripts/egdesk-ontology-seed-export.mjs`, `scripts/egdesk-ontology-seed-import.mjs`, `scripts/egdesk-screen-map.mjs`, `scripts/egdesk-screen-reach.mjs`의 `process.exit()`를 `process.exitCode` 설정과 `return`으로 바꿨다. 종료 코드·stdout·stderr는 같다(레인 기준 대조 21개 중 20개 바이트 동일, 1개는 `screen-map` 출력에 실린 소스 sha1만 다름). 시험: `scripts/egdesk-exitfix-cli-exit.test.mjs`.
- **녹화 타이머 정리 (`f3hang`)**: 녹화 서비스의 최대 길이 타이머를 `unref`하고 정지·`no-stop-ack` 실패·종료 때 지우며, 종료 대기 타이머도 프로세스 종료가 먼저 오면 지운다. 남은 타이머가 브리지·시험 프로세스를 붙잡지 않는다.
- **카드 동작 응답의 가림 판정 출처 (`r9fix-2`)**: 외부 카드 MCP 전달자와 주입된 `cardServer`/`cardReader` 경로의 카드 동작 응답은 가림기가 스스로 읽은 출처로만 판정하고, 읽기에 실패하면 host·url·title을 비운다(닫힌 쪽 유지). 브리지 기반 읽기와 엔진 경로는 그대로다.
- **스크롤 레일 호버 쿠션 범위 (`r6low`)**: `EGD-DESIGN-V9-RAILRESIZE`의 `::before` 선택자를 화면 고정 레일(`#egd-card-chrome-rail-slot > #egd-card-scroll-rail.egd-card-scroll-rail[data-chrome-fixed="1"]`)로 좁혔다. 룩 켬 + 크롬 층 꺼짐의 월드 레일은 왼쪽 호버 쿠션(`-7px`)을 다시 갖는다(룩 켬 기본 경로의 CSS).
- **타일 제목 공백 처리 복원 (`flblank`)**: 레인 `focuslabel`이 더한 `formatSemanticTitleNodeText()`가 결과를 trim해서, 플래그가 꺼져 있어도 공백만 든 제목 노드가 빈 값이 되어 두 호출부가 다음 대체값(랜드마크 쪽은 `strong`·`aria-label`, 다른 쪽은 `aria-label`·원본 경로·종류)으로 넘어갔다. 이제 이 함수는 trim하지 않고 두 호출부가 대체 순서 뒤에 trim하므로, 꺼짐 동작이 `focuslabel` 병합 전 식(`(titleNode.textContent || fallback).trim()`)과 다시 같다. 시험: `scripts/egdesk-focus-label-blank-title.test.mjs`.
- **동작이 같은 정리**: `intfix1`(주석의 긴 줄표를 쌍점으로 바꾸고 데스크 도크 규칙을 `avoidCards()` 바로 앞 한 줄로 합침), `w5pub`·`ambfix`(`focusExitSmoothOn()` 판정 순서와 주석 위치만 바뀜, 판정 결과 같음), `subbarsrc`(`EGDESK_CARD_CHROME_SUBBAR` 켬일 때 집중 보기 2차 바 위 여백(2분할·단일 집중 공용)을 uc.js 두 곳에 따로 쓰던 높이(브라우저 32, 메모 28, 온톨로지 렌즈 줄 22, 채팅 대화 머리줄 40px) 대신 `subbarClearanceForCard()` 하나가 크롬 층 `resolveCardChromeSubbarHeight()`에서 읽음, 값 같음, 꺼짐이면 부르지 않음, 시험 `scripts/egdesk-subbar-clearance-source.test.mjs`).

#### 3. 시험만 바뀐 레인

- `memolinkfix`(`scripts/egdesk-memo-link.test.mjs`: `edgedots` 뒤 메모 기준 후보를 모으는 전체 패스 수 기대값), `screenlabelsfix`(`scripts/egdesk-screen-labels.test.mjs`: 서브바 층이 켜졌을 때 Browser 툴바 위치 조회), `w8close`(새 시험 `helper/egdesk-recording-w8close.test.mjs`: 브리지 재시작 때 남은 단계 기록 마감과 멱등성), `r8blow`(새 시험 `scripts/egdesk-outline-marker-card-box-geometry.test.mjs`: 윤곽·표식 의미 단계 카드 규칙이 상자 크기·위치 속성을 바꾸지 않음), `pubfix2`(`scripts/egdesk-perf-settle-defer.test.mjs`: 통합 이력 커밋이 없는 공개 사본에서는 공개 재작성 커밋의 같은 파일을 기준으로 읽음), `pillorder`(`scripts/egdesk-card-chrome-pill.test.mjs`: `CHROMEPILL` 블록 뒤에는 뒤 레인의 V9 블록만 올 수 있다는 라운드 규칙, 블록 뒤 빈 줄 유지).
- `esctoplist`(검사 목록만): 실제 엔진 검사가 일부러 재현하지 않는 플래그 목록 `BRIDGE_COMPOSITION.notReproduced.flags`(`helper/egdesk-real-engine-check.mjs`)에 `EGDESK_ESC_TOP_ONLY`를 한 번 더했다. 이 플래그는 브리지가 아니라 창이 직접 읽으므로(`egdesk.escTopOnly`와 함께) 검사에서 재현하지 않는다는 것을 적은 것이고, 동작은 같다. 시험: `helper/egdesk-real-engine-check.test.mjs`.
- `marqlist`(검사 목록만): 같은 목록에 `EGDESK_MARQUEE_SHAPE_FOLLOW`(기존 임시 플래그)와 `EGDESK_LEFT_DRAG_PAN`(레인 `leftdrag`)을 한 번씩 더했다. 둘 다 브리지가 아니라 `overlay/resources/EGDeskCanvasMarquee.sys.mjs`가 env나 pref(`egdesk.marqueeShapeFollow`, `egdesk.leftDragPan`)로 직접 읽으므로 검사에서 재현하지 않는다는 것을 적은 것이고, 동작은 같다. 시험: `helper/egdesk-real-engine-check.test.mjs`.
- `devports`(시험만): `scripts/egdesk-dev-ports.test.mjs`가 세는 uc.js의 브리지 포트 줄 수 기대값을 10에서 11로 올렸다. 레인 `wheelint-r`이 더한 세 손가락 창 보고(`/v1/trackpad-three-finger/window`) 한 줄 때문이며, 모든 줄이 `bridgeUrl()`을 거치는지 보는 단언은 그대로다.

#### 4. 휠: 대표님 방향과 병합된 범위

- **대표님 방향(2026-12-15 13시대)**: 트랙패드 한 손가락 끌기 = 커서 이동, 두 손가락 = 캔버스 이동, 세 손가락 = 호버한 요소 스크롤(없으면 활성 요소). 마우스는 클릭 끌기 = 캔버스 이동, 휠 = 요소 스크롤. 기존 휠 코드는 플래그 뒤에 보존하고 실기기 확인 뒤 제거한다.
- **병합된 범위 (`wheeldev`, `EGDESK_WHEEL_BY_INPUT` / `egdesk.wheelByInput`, 기본 꺼짐)**:
  - Firefox(순정 바이너리 + uc.js)는 `WheelEvent`에 손가락 수를 주지 않으므로 입력 종류(`deltaMode`)로 가른다. 켬일 때 데스크(카드 전체화면·사이드 독 밖)에서 Ctrl/⌘ 휠(핀치 포함)은 지금 경로 그대로, 정밀(PIXEL: 트랙패드 2손가락·매직 마우스) 휠은 어디서나 캔버스 이동, 줄(LINE)·쪽(PAGE) 휠(일반 마우스)은 포인터 아래 요소(없으면 활성 카드)만 스크롤하고 캔버스를 옮기지 않는다. 매직 마우스·정밀 휠 마우스도 PIXEL로 와서 캔버스 이동이 된다(알려진 절충).
  - 줄 한 칸 = 20px, 쪽 한 칸 = 보이는 높이 x 0.72(최소 120px), Browser 카드 페이지는 1.35배로 보낸다(레일·`barwheel`과 같은 값). 가장 이른 window 캡처 리스너가 같은 휠 이벤트의 `deltaMode`를 먼저 읽어 둔다(`dom.event.wheel-deltaMode-lines.disabled` 때문에 웹 호출자가 먼저 읽으면 LINE이 PIXEL로 보고될 수 있어서).
  - 켬일 때는 통일 휠(`egdesk.deskWheelUnified`)이 꺼져 있어도 데스크 Browser 카드 페이지를 잠그고, 창이 `sharedData` 키 `egdesk.cardScroll.wheelLinePass.v1`에 켬 여부를 알려 잠긴 프레임도 줄·쪽 휠은 막지 않는다(페이지가 스스로 스크롤). 사람 입력으로 에이전트가 잡은 카드는 스크롤하지 않는다. 집중 보기·최대화·2분할·사이드 독은 지금 규칙 그대로다.
  - 꺼짐 = 지금 동작 그대로(새 함수는 켬일 때만 무언가를 바꾼다). 모듈: `overlay/resources/EGDeskWheelByInput.sys.mjs`(파일 이름과 새 식별자 모두 `임시 이름(대표님 승인 대기)`), `overlay/resources/EGDeskCardScrollFrames.sys.mjs`, `overlay/resources/EGDeskCardScrollChild.sys.mjs`, `overlay/JS/eg-desk-surface.uc.js`(`WHEELDEV-FLAG-BEGIN` 표식 구간). 시험: `scripts/egdesk-wheel-by-input.test.mjs`, `scripts/egdesk-wheel-by-input-gecko.test.mjs`.
  - 같은 묶음의 크롬 바 휠은 위 표의 `egdesk.chromeBarWheel`(레인 `barwheel`)이다.
- **병합된 범위 (`wheelint-r`, `EGDESK_TRACKPAD_THREE_FINGER_SCROLL`, 기본 꺼짐)**:
  - Gecko는 macOS 트랙패드에서 크롬 JS에 손가락 수도, 세 손가락 연속 이동량도 주지 않는다. 그래서 네이티브 도우미(`helper-native/trackpad-three-finger/main.swift`, `scripts/build-trackpad-three-finger.sh`로 git이 무시하는 `.tmp/bin/`에 빌드, macOS 전용)가 비공개 `MultitouchSupport.framework`를 실행 시 `dlopen`으로 열어 접촉 프레임을 읽는다. 정확히 3개 접촉이면 시작, 중심 이동이 이동, 3개가 아니면 끝이며, 4개 이상으로 올라간 제스처는 3개 아래로 내려가기 전에는 다시 시작하지 않는다. 주어진 Firefox pid가 맨 앞 앱일 때만 이벤트를 보내고, 앞을 잃으면 진행 중 제스처를 끝낸다.
  - 창이 자기 프로세스 id를 `POST /v1/trackpad-three-finger/window`로 알리면(30초에 한 번까지) 브리지가 lsof로 그 요청의 송신자가 바로 그 Firefox 프로세스인지 확인한 뒤(녹화 보고 확인과 같은 방식) 도우미를 `--pid`로 띄우고, 시작·이동·끝 줄마다 창이 이미 열어 둔 `/events` 스트림에 SSE 프레임 `trackpad.three-finger` 하나를 보낸다(새 연결·폴링 없음). `GET /v1/trackpad-three-finger`는 도우미 상태와 macOS 트랙패드 제스처 설정(`defaults read`로 두 트랙패드 도메인을 읽기만 함)을 알려 주며, OS 설정은 쓰지 않는다. QA 격리 사본은 이 창 보고를 라이브 브리지(39218)가 아니라 시험 포트로 보낸다(`scripts/egdesk-qa-fixture-isolation.mjs`의 엔드포인트 바꾸기 규칙 `ENDPOINT_RULES`에 이 URL 추가). 브리지가 닫힐 때 도우미도 멈추며, 도우미는 표준 입력이 닫혀도 스스로 끝난다.
  - 창 쪽(`overlay/resources/EGDeskTrackpadThreeFinger.sys.mjs`)은 데스크 보기에서만(집중 보기·최대화·2분할 카드 전체화면 아님) 움직임을 애니메이션 프레임마다 합쳐 한 번 적용하고, 내용이 손가락을 따라간다(macOS 자연스러운 스크롤: 손가락을 올리면 `scrollTop`이 커짐, 패드 1/1000당 2 CSS px는 임시 값). 세 손가락 플래그만 켜면 포인터 아래 데스크 카드 안에서 그 방향으로 스크롤할 수 있는 가장 가까운 조상(없으면 그 카드의 주 스크롤 상자), Browser 카드는 레일 액터 경로로 페이지(세로만), 포인터가 카드 위가 아니면 활성 카드, 데스크 카드가 아닌 카드(사이드 독·전체화면) 위면 아무것도 하지 않는다.
  - **두 플래그를 함께 켜면(대표님 방향)**: 2손가락(PIXEL 휠) = 캔버스 이동, 3손가락 = 포인터 아래 요소(호버 대상이 없으면 활성 카드) 스크롤, 마우스 휠(LINE) = 요소 스크롤이다. 세 손가락 대상은 줄 휠과 같은 규칙 하나(`EGDeskWheelByInput.pickWheelScrollTarget`, uc.js에서는 `pickDeskWheelScrollTarget` 한 곳)로 고르므로, 에이전트가 잡은 카드는 사람 입력으로 스크롤하지 않고 Terminal은 그 카드의 xterm 스크롤 상자를 쓴다. 한쪽만 켜거나 둘 다 끄면 지금과 같다.
  - 시험: `scripts/egdesk-trackpad-three-finger.test.mjs`, `scripts/egdesk-wheel-three-finger-int.test.mjs`(헤드리스 Gecko 실측은 채팅 위·Browser 위·빈 캔버스 세 곳, 레인 보고 기준).
- **남은 일(대표님 방향, 미병합)**: 기존 휠 코드는 플래그 뒤에 그대로 있고, 실기기 확인 뒤 제거한다. 레인 `wheelint` 보고는 지울 후보와 바뀌는 시험 목록만 정리했고 코드는 바꾸지 않았다. 후보는 데스크 휠 통일 pref `egdesk.deskWheelUnified` 경로, 채팅·Browser 카드의 `routeWheelToCanvas` 분기, `routeCanvasWheel`의 꺼짐 경로 LINE 팬 분기, 크롬 바 휠 넘김(`egdesk.chromeBarWheel`, 줄 휠 규칙이 크롬 바도 카드로 보므로 중복), 레일 위 호버 휠, 세 손가락만 켬 조합 전용 고르기(`pickThreeFingerScrollTarget`)이고, 집중 보기·사이드 독 휠(`fullscreenPaneTakesWheel`, 결정 12)은 남긴다.
- **병합된 범위 (`leftdrag`, `EGDESK_LEFT_DRAG_PAN` / `egdesk.leftDragPan`, 기본 꺼짐)**: 꺼짐 기본은 지금처럼 빈 캔버스 왼쪽 끌기 = 선택 사각형(빈 책상 드래그 다중 선택)이고, 캔버스 이동은 가운데 버튼·⌘·Shift·Space를 누른 채 끌기와 손 도구다. 레인 `wheelint` 보고의 선택지 (가) 지금 그대로, (나) 왼쪽 끌기 = 이동·선택 사각형 = Shift 끌기, (다) 손 도구 기본 가운데 (나)를 이 플래그 뒤에 넣었다.
  - 켬이고 선택 도구일 때만 맨 왼쪽 끌기와 Shift 끌기의 역할을 맞바꾼다. 맨 왼쪽 끌기 = 캔버스 이동(누른 점에서 4px를 넘게 움직였을 때만 시작하고 잡은 캔버스 점이 포인터를 따라감, 그 안에서 놓으면 클릭이라 이동 없음, 빈 캔버스 클릭의 선택 해제는 누를 때 함), Shift 단독 끌기 = 선택 사각형, Space 끌기 = 지금처럼 바로 이동. 4px는 선택 사각형·카드 Shift+클릭·보드 이동과 같은 임계값이다.
  - 손·글상자·연필·도형 도구, 가운데 버튼, ⌘, 보드 그리기, 카드 전체화면(집중 보기·최대화·2분할)은 지금 규칙 그대로이고, 창을 떠나면(blur) 왼쪽 끌기에서 시작한 이동만 멈춘다. 트랙패드 클릭 끌기도 같은 mousedown이라 함께 바뀐다(레인 `wheelint` 보고 기준). 꺼짐이면 해석기가 이동 대기 값(`pending-pan`)을 돌려주지 않아 지금과 같다.
  - 커서(레인 `leftdrag-b`): 켬 + 선택 도구 + 빈 캔버스 위에서 Shift를 누르고 있으면(그때 누르면 선택 사각형) 이동 준비 커서(`egd-pan-ready`, grab)를 걷어 지금 선택 사각형 때와 같은 기본 커서를 보인다. Shift 선택 사각형을 그리는 중에는 카드 위를 지나도 걷힌 채로 두고, 카드 본문 위 Shift(이동)·⌘·Space·가운데 버튼·손 도구·카드 전체화면은 지금 커서 그대로다. 꺼짐이면 커서 동작이 같다.
  - 모듈: `overlay/resources/EGDeskCanvasMarquee.sys.mjs`(새 상수·함수 이름 모두 `임시 이름(대표님 승인 대기)`), `overlay/JS/eg-desk-surface.uc.js`. 시험: `scripts/egdesk-left-drag-pan.test.mjs`, `scripts/egdesk-left-drag-shift-cursor.test.mjs`.
- **대표님 결정 대기**: 빈 캔버스 왼쪽 끌기의 기본값. 지금 기본은 (가) 선택 사각형이고 (나)는 위 플래그로 켤 수 있다. 추천은 실기기에서 (나)를 확인한 뒤 기본 켜짐 여부를 정하는 것이다.

#### 5. 관련 시험 파일 (이 절의 레인이 더하거나 고친 것)

- 카드 크롬 층: `scripts/egdesk-card-chrome-occluded-bar-dim.test.mjs`, `scripts/egdesk-card-chrome-occdim.test.mjs`, `scripts/egdesk-card-chrome-topclamp.test.mjs`, `scripts/egdesk-card-chrome-active-bar.test.mjs`, `scripts/egdesk-card-chrome-translate.test.mjs`, `scripts/egdesk-card-chrome-lookoff-flag.test.mjs`, `scripts/egdesk-card-chrome-subbar.test.mjs`, `scripts/egdesk-card-chrome-subbar-b.test.mjs`, `scripts/egdesk-card-chrome-occlusion-cache.test.mjs`, `scripts/egdesk-card-chrome-partial-sync.test.mjs`, `scripts/egdesk-card-chrome-pill.test.mjs`, `scripts/egdesk-card-chrome-pill-layer.test.mjs`, `scripts/egdesk-card-chrome-widgetc.test.mjs`, `scripts/egdesk-card-edge-screen.test.mjs`, `scripts/egdesk-card-scroll-rail-camera-defer.test.mjs`, `scripts/egdesk-allflags-conflicts.test.mjs`.
- 집중 보기·Esc·키 입력: `scripts/egdesk-focus-exit.test.mjs`, `scripts/egdesk-focus-lookoff.test.mjs`, `scripts/egdesk-focus-label-tile-sep.test.mjs`, `scripts/egdesk-focus-label-blank-title.test.mjs`, `scripts/egdesk-esc-ime-top-only.test.mjs`, `scripts/egdesk-esc-combo.test.mjs`, `scripts/egdesk-ime-composition-guards.test.mjs`, `scripts/egdesk-memo-drag-cancel.test.mjs`.
- 휠·성능: `scripts/egdesk-wheel-by-input.test.mjs`, `scripts/egdesk-wheel-by-input-gecko.test.mjs`, `scripts/egdesk-trackpad-three-finger.test.mjs`, `scripts/egdesk-wheel-three-finger-int.test.mjs`, `scripts/egdesk-left-drag-pan.test.mjs`, `scripts/egdesk-left-drag-shift-cursor.test.mjs`, `scripts/egdesk-chrome-bar-wheel-body.test.mjs`, `scripts/egdesk-perf-settle-defer.test.mjs`.
- 녹화·종료: `scripts/egdesk-recording-dir-by-id.test.mjs`, `helper/egdesk-screen-recording-dir-by-id.test.mjs`, `helper/egdesk-recording-report-recheck.test.mjs`, `helper/egdesk-screen-recording-drain.test.mjs`, `helper/egdesk-graceful-exit.test.mjs`, `scripts/egdesk-exitfix-cli-exit.test.mjs`, `helper/egdesk-recording-w8close.test.mjs`, `helper/egdesk-recording-refusal-log.test.mjs`.

#### 6. 대표님 결정 대기 항목

- 위 표의 모든 플래그·pref·능력 키·루트 속성·`sharedData` 키·CSS 블록 이름(`임시 이름(대표님 승인 대기)`) 확정, 그리고 각 플래그의 기본 켜짐 전환 여부(지금은 모두 기본 꺼짐, 바꾸지 않음). 레인 보고의 추천: `EGDESK_GRACEFUL_EXIT`는 이번 라운드 꺼짐 유지(`exitfix`), `EGDESK_CARD_CHROME_LOOKOFF`는 결정 16 (가) 현행 유지(`lookoffchrome-r`), `EGDESK_FOCUS_HIDE_BOARD_LABEL`은 집중 보기 중 숨김 (가)(`focuslabel`).
- 휠·끌기: 위 4번의 빈 캔버스 왼쪽 끌기 기본값(지금 선택 사각형, `EGDESK_LEFT_DRAG_PAN`으로 캔버스 이동을 켤 수 있음), 두 휠 플래그와 왼쪽 끌기 플래그의 기본 켜짐 전환, 실기기 확인 뒤 기존 휠 코드 제거 시점. 세 손가락은 macOS 시스템 제스처 설정(세 손가락 쓸기·세 손가락 끌기)과 겹칠 수 있어 `GET /v1/trackpad-three-finger`가 그 설정을 읽어 알려 주기만 한다.
