# EG-Desk Anti-AI-Slop Information Architecture Contract

- **Status**: Canonical Single Source of Truth (Post-Video Overhaul 2026-12-10; reconciled 2026-12-13 with [`EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md))
- **Scope**: Topbar, `⌘K` Command Search, Minimap, Board Switcher, Settings -> Advanced Diagnostics, Chat Card, Spatial Interactions, and Repo Guardrails.
- **Purpose**: Prevent Worker A / Worker B feature duplication and keep EG-Desk feeling like **ONE integrated native macOS application** (Claude Desktop / Codex / Antigravity / Arc caliber) rather than bolted-together web dashboards or ERP tools.
- **Related Docs**: [`EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md), [`EGDESK_UIUX_PHILOSOPHY.md`](./EGDESK_UIUX_PHILOSOPHY.md), [`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](./EGDESK_SPATIAL_ONTOLOGY_FRAMES.md), [`EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md`](./EGDESK_INTERLEAVED_CHAOS_VIDEO_QA.md), [`EGDESK_POV_TIMESERIAL_HARNESS.md`](./EGDESK_POV_TIMESERIAL_HARNESS.md)

---

## 1. Five Non-Negotiable Product Laws

1. **One Integrated Native macOS App**: Every surface shares one calm chrome language, one spatial camera model, and one focus hierarchy. Zero bolted-together SaaS banners, zero 4-layer nested card boxes, zero developer debug buttons in primary user chrome.
2. **One Job, One Home (Zero Feature Duplication)**: Every capability has exactly one canonical home. If two surfaces perform the same lookup, switching, or diagnostic job, one of them is slop and MUST be removed.
3. **Every Button Earns Its Pixel**: Rarely used, destructive, or diagnostic controls never occupy topbar or card-header real estate. Demote them to overflow menus or `Settings -> Advanced`.
4. **Design for Real Messy Daily States**: Every UI change must be evaluated under active Chat with errors/tool-status/attachments, zoomed-in and zoomed-out live browsing, overflowing Side-Dock scrollbars, and multi-card dragging -- never only empty starter demos.
5. **Preserve Accessibility & Test Contracts**: Visual decluttering never removes keyboard navigation, ARIA roles/labels, or pinned `data-testid` contracts without coordinated test updates.

---

## 2. Topbar Contract (`#egd-desk-rail`)

The topbar holds strictly three quiet zones:

```text
[ ● ● ● ]  [ ● Board Name ▾ ]       [ 검색 또는 AI에게 요청…   ⌘K ]       [ Minimap ] [ Side ] [ ⋯ ] [ Live Rings ]
  Left: Window + Board Context         Center: Command / Search Bar          Right: 3 Tools + Live Resource Gadget
```

### Allowed vs Forbidden Topbar Controls

| Zone | Element | Verdict | Rule |
|---|---|---|---|
| Left | `#egd-window-controls` | **KEEP** | Native macOS close/minimize/zoom controls. |
| Left | `.egd-rail-switcher` | **KEEP** | Primary Board context pill; owns Board switching, creation, save, and close inside its popover. |
| Left | `.egd-rail-record-status` | **QUIET** | Render ONLY on save failure/error; completely hidden while healthy/saved. |
| Left | `.egd-rail-presentation` | **REMOVE** | Eliminated once Green Traffic Light enters true 1.0x Focus Mode (no confusing two-tier maximized vs focus split). |
| Center | `.egd-rail-search` | **KEEP** | Single Spotlight-like command/search/AI entry (`⌘K`). |
| Center | `.egd-joint-rail-materials` | **DEMOTE** | Belongs in Board header/menu, never global topbar. |
| Right | Minimap toggle (`미니맵`) | **KEEP** | Spatial bird's-eye overview toggle. |
| Right | `#egd-side-dock-toggle` | **KEEP** | Primary Side Space toggle (`⌘⇧\`) with subtle count badge. |
| Right | `#egd-desk-menu-open` (`⋯`) | **CLEAN** | Strictly user workspace file actions (`내보내기…`, `가져오기…`). NEVER contains `진단 서랍 열기`. |
| Right | `.egd-resource-gadget` | **KEEP (LIVE)** | Compact live CPU/Memory/Disk/Network rings with 2-3s active polling and concise hover readout; toggleable in Settings. |
| Right | `#egd-unified-debug-drawer-open` (`진단`) | **FORBIDDEN ON TOPBAR** | Moved strictly to `Settings -> Advanced` + hidden dev shortcut. |
| Right | `.egd-rail-restore-btn`, `.egd-rail-close-agenda-btn` | **FORBIDDEN ON TOPBAR** | Redundant with Board Switcher and Left Rail. |
| Right | `#egd-recovery-open` (`복구 기록`) | **FORBIDDEN ON TOPBAR** | Moved strictly to `Settings -> Advanced` (surface one-time dismissible banner only when crash recovery is actually pending). |
| Right | `.egd-rail-notice-btn` (dead bell) | **REMOVE** | Dead placeholder DOM is forbidden. |

---

## 3. Non-Overlapping IA Roles: `⌘K` vs Minimap vs Board Switcher vs Settings

| Surface | Single Canonical Job | MUST Contain | MUST NOT Contain |
|---|---|---|---|
| **`⌘K` (`#egd-rail-search-results`)** | Instant keyboard-first search, jump, command, and AI ask | Scope tabs: **`전체` / `카드` / `저장한 보드`** (never `'캔버스'` for card scope!); matching open cards, saved boards, quick actions, and `Agent 요청` row. | Spatial mini-canvas radar or Board CRUD forms. |
| **Minimap (`#egd-desk-minimap`)** | Purely spatial bird's-eye viewport navigation & drag-pan radar | Interactive `.egd-minimap-map` showing Boards, Cards, Entity Frames, active highlight, draggable viewport rect, compact caption (`zoom % · N개 카드`), and 1-click `전체 맞춤` fit button. Tiny overlap-disambiguation popup on map click only. | **NO `.egd-minimap-search` input**, **NO duplicate full text list of open cards/boards**. |
| **Board Switcher (`#egd-agenda-switcher` + `#egd-preset-bag`)** | Board lifecycle: switch, create, rename, save, and close Boards | Saved/open Board list, `+ 새 보드`, per-board save/close actions. Left rail stays visually calm (`opacity: 1`, `scale: 1`, zero ghostly hover dimming or `scale: 0.9` shrink jumps). | Individual web-page/card search or developer diagnostics. |
| **Settings -> Advanced (`고급 · 진단`)** | All developer, diagnostic, and recovery internals | `진단 서랍 열기` (`#egd-unified-debug-drawer`), `복구 기록`, raw bridge/engine diagnostics, telemetry/resource visibility toggles. | Primary daily workflow shortcuts that belong in `⌘K` or Bottom Dock. |

---

## 4. Native Surface Standards: Chat Card & Side-Dock Visual Brief

### 4.1 Chat Card Standard (Claude Desktop / Codex / Antigravity Caliber)

- **Calm Hairline Status Bar (`.egd-codex-run-status`)**:
  - Single quiet 28px hairline status row above the composer (`12px` text, `6px` semantic dot token, concise human label such as `응답 확인 필요` rather than raw bridge jargon, right-aligned ghost action `활동 보기` / `재시도`).
  - Never stack multiple boxy receipt banners between messages and composer; quiet receipts live as subtle `11px` metadata under the assistant response.
- **Unified Single-Shell Composer (`.egd-codex-input-row`)**:
  - One clean rounded container (`border-radius: 14px`, calm well fill, crisp 1px focus ring, zero inner horizontal divider borders).
  - **Conditional Attachment Strip**: Hidden when 0 attachments. Each attached card renders as a compact `24px` pill chip (`[icon] Title` + crisp `×` remove button with accessible `aria-label`; no verbose `· 미전송` or `빼기` text).
  - **Zero Redundant Scope Summary**: Hide `"이번에 Agent가 볼 자료 N개"` when the identical attachments are already visible as chips; show `.egd-chat-send-scope` disclosure only when changed prior sources require explicit review.
  - **Clean Bottom Action Bar**: Left cluster has `+` attach trigger and compact project/engine trigger; right cluster has circular primary Send/Stop button only (move `'Enter 전송 · Shift+Enter 줄바꿈'` strictly into tooltip / `aria-description`).
- **Editorial Message Breathing Room**:
  - User turns render as soft right-aligned pills; assistant turns render as clean borderless editorial prose without heavy gray card boxes.
- **Dual Chat Spatial Semantics & Zero Duplicate Stack Headers**:
  - **Canvas Chat** = Board/Project group room spatially anchored beside its work cards and Entity Frames.
  - **Side Space (`#egd-side-dock`)** = Always-1.0x personal/quick communication column supporting both single-tab and KakaoTalk-style vertical multi-pane stack (`tabs` | `stack`). In `stack` mode, cards that already render native header chrome MUST NOT show a duplicate Side-Dock stack header (`2b8cdbf9`).

### 4.2 Side-Dock Visual Brief Standard (`[data-egd-brief-host="side-dock"]`, Transitional / Sunsetting)

> **Sunset Pointer (`2026-12-13` Owner Direction)**: Do NOT build new separate Visual Brief system features here. Per [`EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md`](./EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md), Briefing is a **Principle** built on unified Desk Canvas Design Tools (`Entity Frames`, magnetic connectors, 4 shared visual widgets, `Storyline`). The rules below govern only the existing legacy Visual Brief DOM until Phase 3 deletion.

- **Flatten Nested ERP Boxes**: Inside Side-Dock, `.egd-vbrief-block` uses hairline top dividers (`border: 0; border-radius: 0; background: transparent; border-top: 1px solid var(--egdv-edge-soft)`) instead of 4 nested rounded card borders. Keep tinted wells (`var(--egdv-well)`) exclusively for callouts, code snippets, and SVG diagram stages.
- **Compact 1-Line Header**: Merge source badge and timestamp into one quiet `11px` eyebrow above a `16px` semibold title, with compact right-aligned utility actions (`Present` + `⋯` overflow menu) instead of wrapping pill rows.
- **Slim Sticky Tour Stepper**: `.egd-vbrief-tour` renders as a calm `32px` hairline sticky bar (`top: 0`, `1/N < >`) without heavy drop shadows colliding with Side-Dock tabs.
- **Always-Visible Native Scrollbar**: `.egd-vbrief` and `#egd-side-dock .egd-side-dock-stage` MUST maintain high-contrast, unmistakable macOS scrollbar thumb visibility (never invisible `--egd-outline` hairline thumbs) with subtle top/bottom overflow edge cues.

---

## 5. Spatial Interaction & First-Run Standards

1. **Green Traffic Light = True 1.0x Focus Mode**: Clicking the green traffic light on any card enters true full-viewport Focus Mode (hiding `#egd-desk-rail`, `#egd-preset-bag`, and `#egd-dock`, while cleanly reserving Side-Dock width if open). Clicking again, pressing `Esc`, or zooming out returns seamlessly to Canvas.
2. **Yellow Traffic Light = Square Desktop Iconification**: Minimizing a card collapses it into a crisp square desktop icon tile (`96x96px` / `104x104px`) showing site favicon/kind glyph + 2-line title, preserving original world `width`/`height` losslessly on restore.
3. **Zoom-Out Usable Card Controls**: Below `0.65x` zoom, inverse-scaled floating hover controls keep `Focus`, `Side-Dock`, and `Close` clickable at screen-readable sizes.
4. **1-Gesture Physical Drag-to-Snap & Edge Pan (`1동작=1액션`)**: Single physical drag gesture with zero mid-drag keyboard modifier combos (`Option`/`ESC`). Dragging a single card to the top edge previews and snaps to Focus Mode; dragging to the Side-Dock edge previews and pins to Side Space; dragging into the outer `44px` canvas margin smoothly pans the viewport while keeping the card locked under the pointer.
5. **Zero ERP Card Buttons on Spatial Briefs & Universal Drag-to-Chat**: Spatial Brief Group Frames use minimal icon-only header controls (`▶` Spatial Flow Tour, `+` warm Post-it memo, `↺` reset grid, `⤡` collapse to Shell) with zero ERP text buttons (`[메모]`, `[연결]`, `[이어서 대화]`). Spatial node cards expose bidirectional `○` edge connector port dots (left/right) for live `card-ref` dragging, and dragging ANY card (Spatial Brief, Browser, File with active filename prefill, Memo, Terminal) onto Canvas Chat or Side-Dock Chat hands off an automatically PII/secret-redacted prompt.
6. **Clean Panning & Zero Floating Dots**: Offscreen `.egd-edge-dot` indicators and idle connector port dots MUST NOT clutter normal browsing. Empty `.egd-board-region` surfaces pass clicks/wheel/pan directly to the canvas camera.
7. **Browser-First Clean Launch & WCAG AA Contrast**: Fresh/empty sessions launch directly into crisp 1.0x full-viewport Browser Focus Mode with macOS Enterprise Policy `DisableAppUpdate=1` (zero Firefox update popups, zero chrome clutter); exiting Focus smoothly reveals a purposeful Canvas. Visual surfaces including the Obsidian-style Ontology Visual Graph MUST meet WCAG AA contrast across Light and Dark themes (`3948947c`).

---

## 6. Hard Repo Guardrails (Merge Gate for All Workers)

Every PR or wave merge MUST pass all five automated gates:

1. **CSS Virtual Zone Isolation & `EVEMESSYCRAFT` Purity**: In `apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css`, **0 bytes modified in `L1..L17856`**. All new styling lives strictly inside `/* ==== EGD-DESIGN-VIRTUAL-BEGIN ==== */` (`L17857+`), with **0 `!important`**, **0 raw hex/rgb/hsl color literals**, **0 `#NNN` tokens inside comments**, and **0 scheme selectors** (`[data-egd-theme]` / `@media (prefers-color-scheme)`) inside `EGD-DESIGN-V9-EVEMESSYCRAFT` (`22f42bcb`).
2. **Hygiene Gate**: The external CI/harness verification script (`hygiene-scan.sh <base-commit>`, maintained outside this repository) exits `CLEAN` (zero key-like strings matching `sk-[A-Za-z0-9_-]{20,}`, zero private names, zero emails, zero local home paths, zero em-dash characters `\u2014`).
3. **Ontology Copy & Form Invariants**: `EGDeskOntologyMapV2.ONTOLOGY_WORLD_LOOP_COPY` retains its exact 18 keys; Human Map renders zero inline `<form>`, `<textarea>`, or `<select>` controls; zero literal Korean strings inside `EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN .. END`.
4. **Deterministic Test Execution**: Always run Node tests with `--test-concurrency=2` and a short per-worker `TMPDIR`, never overlapping heavy test suites with live Firefox QA.
5. **Single Live Window Hygiene**: After any live Firefox visual QA, verify strictly 1 live Firefox window remains with zero stray background processes.
