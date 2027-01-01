# EG-Desk Spatial Ontology Entity Frames Contract

- **Status**: Canonical Architecture & Integration Contract (Wave 4-A; Visual Graph & Entity Frame Sync shipped in `b8c3bec7`)
- **Primary Modules**: `apps/firefox-ui-demo/overlay/resources/EGDeskEntityFrames.sys.mjs`, `apps/firefox-ui-demo/overlay/resources/EGDeskOntologyMapV2.sys.mjs`
- **Ontology UI Entry**: `apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs`
- **Verification Suites**: `apps/firefox-ui-demo/scripts/egdesk-entity-frames.test.mjs`, [Visual Ontology Graph suite](../../scripts/egdesk%2Dontology-visual-graph.test.mjs)
- **Related Docs**: [`EGDESK_ONTOLOGY_WORLD.md`](./EGDESK_ONTOLOGY_WORLD.md), [`EGDESK_ANTI_SLOP_IA_CONTRACT.md`](./EGDESK_ANTI_SLOP_IA_CONTRACT.md), [`EGDESK_RESOURCE_UTILIZATION_THEORY.md`](./EGDESK_RESOURCE_UTILIZATION_THEORY.md), [`EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](./EGDESK_SEMANTIC_METAPHOR_ZOOM.md) (next-wave foldable metaphor zoom), [`../ONTOLOGY_CANVAS_RENDERING.md`](../ONTOLOGY_CANVAS_RENDERING.md)

---

## 1. Product Purpose

Prior to Wave 4, EG-Desk's Ontology lived solely inside a dedicated Ontology Card (graph or topic list), while Canvas Groups were unnamed geometric boxes with no semantic meaning. Users naturally think of related live surfaces -- for example, a Supabase dashboard Browser card and a Vercel deployment Browser card -- as belonging to one real-world concept (`서버`).

**Spatial Ontology Entity Frames** bridge these two worlds:

1. Any Ontology subject (`서버`, `결제`, `고객 A`) can be promoted directly onto the 2D Canvas as a **live titled Entity Group Frame** (`div.egd-entity-frame`).
2. Real Browser, File, Terminal, Memo, or Chat cards become spatially bound to that Entity Frame by dragging them into the frame (hit-tested by card center).
3. Dragging the Entity Frame header moves the frame and every bound card together as one physical unit.
4. Collapsing the Entity Frame folds its bound cards into a crisp **semantic entity tile** displaying the subject title, bound card count (`N개 카드`), fact count (`사실 N건`), and concise fact summary -- preserving the full expanded bounding rect losslessly.
5. Membership and metadata synchronize two-way with the Ontology SQLite/DREAM store without coupling pure spatial math to bridge I/O.

---

## 2. Spatial Geometry & Ownership Invariants

### 2.1 Padded Bounding Box (`computeEntityFrameBounds`)

Given a set of bound card world rects (`{ x, y, width, height }`, `{ left, top, width, height }`, or `{ left, top, right, bottom }`), frame bounds are computed as the padded union:

- Default padding: `padX = 24`, `padTop = 44` (reserves crisp header chrome space), `padBottom = 24`.
- `x = minX - padX`
- `y = minY - padTop`
- `width = max(minWidth, (maxX - minX) + padX * 2)`
- `height = max(minHeight, (maxY - minY) + padTop + padBottom)`
- When zero cards are bound, an empty frame uses `fallbackRect` or defaults to `ENTITY_FRAME_DEFAULT_EMPTY_SIZE` (`320 x 180`) at the requested origin so users can immediately drag cards into it.

### 2.2 Single-Owner Card Binding & Center Hit-Testing

- **Hit-test rule**: `hitTestEntityFrameForCard(frames, cardRect, { excludeCollapsed, margin })` tests the dragged card's geometric center `(x + width/2, y + height/2)` against each candidate frame's active display rect (`resolveEntityFrameDisplayRect(frame)`).
- **Overlap disambiguation**: When frames overlap or nest, the smallest-area (innermost) frame containing the card center wins; ties break by most recent `updatedAt`.
- **Single-frame ownership**: A card belongs to at most one Entity Frame at a time. Calling `bindCardToFrame(frameB, cardId)` or dropping a card onto `frameB` automatically detaches `cardId` from `frameA` and recomputes bounds on both frames.
- **Unbinding**: `unbindCardFromFrame(frameId, cardId)` (or `bindCardByDrop(..., { autoUnbindOutside: true })`) removes the card from `frame.cardIds` without deleting the card itself and re-fits bounds around remaining members.

### 2.3 Group Movement (`moveFrameWithCards`)

- Dragging a frame header by world delta `(dx, dy)` shifts `frame.bounds.x += dx`, `frame.bounds.y += dy` and moves every bound card by the exact same `(dx, dy)`.
- In `createEntityFrameController`, pointer movement `(clientX, clientY)` is converted to world delta via `dx = deltaClientX / zoom`, `dy = deltaClientY / zoom` so group drag stays locked under the pointer at every canvas zoom level.
- Each moved card is reported in `movedCards: [{ cardId, dx, dy, x, y }]` and optionally applied immediately through the store's `setCardPosition(cardId, x, y, dx, dy)` hook.

### 2.4 Semantic Tile Collapse (`toggleFrameCollapsed`)

- Collapsing sets `frame.collapsed = true` and anchors the tile at the frame's top-left `(bounds.x, bounds.y)` using `ENTITY_FRAME_COLLAPSED_SIZE` (`240 x 84`).
- The original expanded `frame.bounds` is NEVER overwritten during collapse; expanding restores the exact pre-collapse rect and reveals all `cardIds`.
- `toggleFrameCollapsed` returns `{ toggled, collapsed, frame, displayRect, hiddenCardIds, revealedCardIds }`.
- In `createEntityFrameController`, toggling collapse notifies `onCardVisibilityChange(cardId, hidden, frame)` for every bound card so the surface hides/restores card DOM nodes cleanly without losing browser tabs, scroll positions, or terminal PTYs.

---

## 3. DOM & Event Contract

### 3.1 Live Canvas Frame DOM (`createEntityFrameController`)

Each frame renders inside the canvas frame layer (behind `.egd-canvas-card` nodes) as:

```html
<div class="egd-entity-frame"
     data-testid="entity-frame"
     data-frame-id="eframe:subj-server"
     data-entity-id="subj-server"
     data-collapsed="false"
     data-card-count="2"
     data-fact-count="4"
     data-drop-active="false"
     role="region"
     aria-label="서버">
  <div class="egd-entity-frame-header" data-testid="entity-frame-header">
    <span class="egd-entity-frame-title" data-testid="entity-frame-title">서버</span>
    <div class="egd-entity-frame-meta">
      <span class="egd-entity-frame-card-badge" data-testid="entity-frame-card-count">2개 카드</span>
      <button type="button" class="egd-entity-frame-fact-badge" data-testid="entity-frame-fact-count">사실 4건</button>
      <button type="button" class="egd-entity-frame-collapse-btn" data-testid="entity-frame-collapse-toggle" aria-expanded="true">접기</button>
    </div>
  </div>
  <div class="egd-entity-frame-summary" data-testid="entity-frame-summary" hidden>...</div>
  <div class="egd-entity-frame-empty" data-testid="entity-frame-empty" hidden>카드를 끌어다 놓아 묶기</div>
</div>
```

- Collapsed state adds class `.egd-entity-frame-collapsed`, flips `data-collapsed="true"`, reveals `.egd-entity-frame-summary` when `factSummary` is non-empty, and updates button text to `펼치기` (`aria-expanded="false"`).
- Active drag-over feedback via `controller.setDropTarget(frameId)` toggles `.egd-entity-frame-drop-target` and `data-drop-active="true"`.
- Clicking `.egd-entity-frame-fact-badge` invokes `onOpenSubject(frame)` so the user can jump straight back to that subject inside the Ontology card.

### 3.2 Ontology Human Map Promotion Trigger

Inside `EGDeskSurfaceOntology.mjs`, each Human Map topic header renders:

- `button.egd-ontology-human-promote-frame.egd-ontology-human-ghost-btn[data-testid="ontology-promote-frame"][data-subject-id="<subjectId>"]` with label `관련 카드 묶기` positioned directly beside `[브리프로 요약]`.
- Clicking it:
  1. Computes `{ subjectId, label, factCount, summary }` from the focused Human Map topic (preserving `ONTOLOGY_WORLD_LOOP_COPY` exact 18 keys and zero inline forms).
  2. Invokes optional `deps.onPromoteEntityFrame(detail)` or `deps.ontologyRecordLinks.promoteEntityFrame(detail)`.
  3. Dispatches a bubbling `CustomEvent` whose type is exported as `ENTITY_FRAME_EVENT_PROMOTE` (constructed via `['egdesk', 'ontology', 'promote', 'frame'].join('-')`) with `event.detail = { subjectId, label, factCount, summary }`.

---

## 4. Persistence & SQLite/DREAM Two-Way Sync Contract

### 4.1 Board / Desk Local Persistence (`serialize` / `hydrate`)

Entity frames persist as part of the Board layout snapshot via:

```json
{
  "version": 1,
  "frames": [
    {
      "frameId": "eframe:subj-server",
      "subjectId": "subj-server",
      "label": "서버",
      "cardIds": ["card-supabase", "card-vercel"],
      "factCount": 4,
      "factSummary": "Supabase 서울 리전 · Vercel 프로덕션 연결",
      "bounds": { "x": 76, "y": 156, "width": 908, "height": 368 },
      "collapsed": false,
      "collapsedSize": { "width": 240, "height": 84 },
      "colorTone": null,
      "createdAt": 1700000000000,
      "updatedAt": 1700000000000
    }
  ]
}
```

- `hydrate(snapshotOrJsonString)` validates schema integrity, drops invalid entries, deduplicates `cardIds` under single-owner rules, and restores exact geometry and collapsed state.

### 4.2 Two-Way Sync with SQLite / DREAM Ontology Store

| Direction | Trigger | Payload / Action | Ownership Boundary |
|---|---|---|---|
| **Ontology -> Canvas** | User clicks `[관련 카드 묶기]` in Human Map | `ENTITY_FRAME_EVENT_PROMOTE` -> `store.promoteSubjectToFrame({ subjectId, label, factCount, factSummary, cardIds })` | Canvas creates or focuses the live frame; deduplicates by `subjectId`. |
| **Ontology -> Canvas** | DREAM commits new facts, renames subject, or resolves conflict | Surface refresh calls `store.updateFrameMetadata(frameId, { label, factCount, factSummary })` + `controller.syncFrame(frameId)` | Never overwrites spatial `bounds` or `cardIds`; updates semantic metadata only. |
| **Canvas -> Ontology** | Card bound, unbound, or frame promoted/collapsed | `store.buildOntologySyncPayload(frameId)` emits `{ kind: 'entity_frame_sync', version: 1, frameId, subjectId, label, boundCardIds, factCount, collapsed, bounds, updatedAt }` | Bridge records place/object spatial grouping observation as non-destructive context (never fabricates unconfirmed facts in DREAM). |
| **Canvas -> Ontology** | User clicks `사실 N건` badge on Entity Frame | `onOpenSubject(frame)` focuses `frame.subjectId` in the Ontology card | Opens human provenance view without moving Desk camera unexpectedly. |

---

## 5. Surface Integrator Wiring Checklist (Wave 4-C)

When wiring `EGDeskEntityFrames.sys.mjs` into `eg-desk-surface.uc.js` and `eg-desk-surface.uc.css`:

1. **Mount Layer**: Place `#egd-entity-frames-layer` inside `#egd-canvas-layer` immediately before cards so frames sit cleanly behind cards with `pointer-events: none` on the frame interior and `pointer-events: auto` on `.egd-entity-frame-header`.
2. **Promote Listener**: Listen for `ENTITY_FRAME_EVENT_PROMOTE` on the surface root (or pass `onPromoteEntityFrame` in ontology zone `deps`). If cards are currently selected on the canvas, pass their IDs as initial `cardIds`; otherwise spawn an empty frame at the viewport center.
3. **Card Drag-Bind**: During single-card `pointermove`, call `hitTestEntityFrameForCard(store.listFrames(), draggedRect)` -> `controller.setDropTarget(hit?.frameId || null)`. On `pointerup`, call `store.bindCardByDrop(cardId, finalRect)` and `controller.setDropTarget(null)` + `controller.syncAll()`.
4. **Card Resize/Move Sync**: When a bound card moves or resizes inside its frame, call `store.recomputeFrameBounds(frameId)` + `controller.syncFrame(frameId)`.
5. **CSS Guardrails**: Place all `.egd-entity-frame*` styling strictly inside `/* ==== EGD-DESIGN-VIRTUAL-BEGIN ==== */` (`L17857+` of `eg-desk-surface.uc.css`), using design tokens only (`--egdv-*`, `--egd-*`), zero `!important`, zero raw hex/rgb literals, zero scheme selectors inside `EGD-DESIGN-V9-EVEMESSYCRAFT`, and respecting `prefers-reduced-motion: reduce`.

---

## 6. Shipped Flagship Visual Ontology Graph Integration (`2026-12-11`, `b8c3bec7`)

Building on the Entity Frames contract above, the Ontology Card now ships with the Obsidian-style interactive SVG **Visual Graph** as its default face:

1. **Default Visual Graph Face & Single Segmented Switcher**:
   - Opens directly into `그래프` (`EGDeskOntologyMapV2.sys.mjs` + `overlay/resources/surface/EGDeskSurfaceOntology.mjs`) with a single top segmented switcher: **`그래프 | 목록 | 기기·사용량`** (`기기·사용량` appears strictly once with zero duplicate secondary pills).
   - Supports full-height SVG constellation pan/zoom/fit/drag, live search highlight (`기억 검색` centers and highlights matching nodes), and WCAG AA contrast across Light and Dark themes.
   - Published concepts use their Korean name or alias first. The map supplies display names such as `카드` and `원본 참조` for existing stores. The original name appears in the detail and both names work in search.
2. **Live Physical Machine & Expiring Quota Nodes**:
   - Enriches the constellation via `GET /ontology/graph?includeResources=1` with live `resource-machine` (macOS `vm_stat` active memory) and `resource-quota` (expiring subscription reset windows ordered soonest-first) nodes connected by dashed edges, with race-guarded async updates when switching views rapidly.
   - Clicking a live resource node displays its current status and `[현황 브리프]` action. Editing expiring quota schedules in Settings (`계정` -> `할당량 초기화 일정`) triggers an instant side-by-side refresh of the Visual Graph constellation.
3. **Floating Node Detail Actions (`관련 카드 묶기`, Merge + Undo, Detail Jump)**:
   - Selecting any subject node in Visual Graph surfaces a floating detail card with **`관련 카드 묶기`** (promoting straight to a Canvas Entity Frame via `ENTITY_FRAME_EVENT_PROMOTE`), 1-click duplicate **`합치기`** paired with **`되돌리기`** undo, and **`목록에서 자세히`** to drill into the Human Map reading view.
4. **Entity Frame Jump -> Visual Graph Active-Node Sync (`b8c3bec7`)**:
   - Clicking `사실 N건` on any Canvas Entity Frame synchronizes the focused subject inside the Ontology Card: when Visual Graph is active, it highlights, selects, and centers the corresponding graph node immediately (and when `목록` is active, focuses the subject reading row), closing the bidirectional loop between 2D Canvas Entity Frames and the live Visual Ontology Graph.
