---
id: egdesk.ontology.index
type: index
layer: ontology
summary: Entry point for the preserved EG-Desk ontology seed and modeling contracts.
relations:
  defines:
    - egdesk.world
    - ontology.canonical_concept
    - ontology.facet
    - ontology.projection
    - ontology.cross_facet_binding
    - ontology.binding_type
    - axis.space
    - axis.time
    - axis.virtual
    - view.projection
    - view.identity_rail
    - view.time_sliced_spatial_pane
    - view.time_sliced_flat_deck
    - facet.space
    - facet.topology
    - facet.time
    - facet.storage
    - facet.intent
    - facet.action
    - reality.base
    - architecture.runtime
    - compute
    - cpu
    - ram
    - disk
    - desktop
    - terminal
    - time.past
    - time.present
    - time.future
    - time.multiverse
    - operation.layer
    - actor.runtime
    - output.structured
    - egdesk.desk
    - egdesk.agenda
    - egdesk.card
    - egdesk.run_bubble
    - egdesk.run_playback
    - entity.llm_chat_session
    - entity.desktop_runtime
    - entity.chat_memory
    - map.local_runtime_inventory
    - map.llm_chat_runtime_assembly
    - view.egdesk.faceted_concept_model
---

# EG-Desk Ontology

This folder is the preserved authoring and migration seed for EG-Desk's ontology-aware operating world.

For each initialized Firefox profile, SQLite is the operational source of
truth. Markdown remains readable and linkable authoring material; generated
graphs and the web UI do not overwrite that database. There is no automatic
seed refresh or reverse synchronization. See
[Ontology SQLite Storage](../apps/firefox-ui-demo/docs/ONTOLOGY_SQLITE_STORAGE.md)
for import, preservation, and verification operations.

## Core Sentence

EG-Desk is an ontology-aware operating desk that projects reality, compute architecture, and time-axis representatives into a live work surface.

```text
Reality
+ Hardware and software architecture
+ Time-axis representatives
  - Past
  - Present
  - Future
  - Multiverse
= EG-Desk virtual operating world
```

## Primary Load Order

For the current composite-lens v2 viewer, load this contract first:

1. [[schema.md]]
2. the selected file under `snapshots/`
3. [[concepts/time-sliced-spatial-pane.md]]
4. [[views/time-sliced-flat-deck.md]]
5. [[canvas-rendering-plan.md]]

The snapshot occurrence tree and reference edges control the visible viewer.
The broader faceted model below remains authoring metadata and future explorer
material; it does not add a third runtime stratum or a right-side rail to v2.

## Broader Ontology Load Order

For an LLM or parser, start here:

1. [[concepts/egdesk-world.md]]
2. [[schema.md]]
3. [[concepts/canonical-concept.md]]
4. [[concepts/time-sliced-spatial-pane.md]]
5. [[views/time-sliced-flat-deck.md]]
6. [[canvas-rendering-plan.md]]
7. [[concepts/facet.md]]
8. [[concepts/axes/axis-space.md]]
9. [[concepts/axes/axis-time.md]]
10. [[concepts/axes/axis-virtual.md]]
11. [[concepts/binding-type.md]]
12. [[concepts/projection.md]]
13. [[concepts/cross-facet-binding.md]]
14. [[concepts/view-projection.md]]
15. [[concepts/facets/facet-space.md]]
16. [[concepts/facets/facet-topology.md]]
17. [[concepts/facets/facet-time.md]]
18. [[concepts/facets/facet-storage.md]]
19. [[concepts/facets/facet-intent.md]]
20. [[concepts/facets/facet-action.md]]
21. [[concepts/reality.md]]
22. [[concepts/architecture-runtime.md]]
23. [[concepts/time-past.md]]
24. [[concepts/time-present.md]]
25. [[concepts/time-future.md]]
26. [[concepts/time-multiverse.md]]
27. [[concepts/operation-layer.md]]
28. [[concepts/actor-runtime.md]]
29. [[concepts/source-ref.md]]
30. [[concepts/structured-output.md]]
31. [[concepts/egdesk-desk.md]]
32. [[concepts/egdesk-agenda.md]]
33. [[concepts/egdesk-card.md]]
34. [[concepts/egdesk-run-bubble.md]]
35. [[concepts/egdesk-run-playback.md]]

For concrete assembly examples, load:

1. [[examples/llm-chat-session.md]]
2. [[examples/desktop-runtime.md]]
3. [[examples/chat-memory.md]]

For custom relation maps, load:

1. [[maps/local-runtime-inventory.md]]
2. [[maps/llm-chat-runtime-assembly.md]]

For visual overviews, open:

1. [[views/egdesk-world-graph.md]]
2. [[views/faceted-concept-model.md]]
3. [[views/time-sliced-flat-deck.md]]

For the canvas-native rendering path, the first six documents above are the
normative contract. [[concepts/identity-rail.md]] is deferred and must not be
treated as part of the current Ontology Card layout.

## Boundary

Subagents, tools, browser controllers, and human collaborators are runtime actors inside the EG-Desk world. They are not the root ontology.

The root ontology is:

```text
canonical concepts
  -> three primary axes
      -> Space
      -> Time
      -> Virtual
  -> binding types
      -> storage / topology / intent / action
  -> world topology
      -> reality
      -> architecture
      -> time representatives
      -> operation layer
      -> actors and actions
```

The flat-deck viewer reads separate past/present/future composite snapshots through two runtime strata, `virtual` and `physical`. It renders the selected reference and its direct children as a local rectangle composition; reused, cyclic, cross-layer, and temporal relationships remain reference edges. Information and meaning are virtual concept attributes, not an additional runtime stratum.

## Concept Definition Boundary

Use different document weights for different concept classes:

```text
generic object handles
  -> thin page
  -> aliases / abbreviations / source identity hints
  -> relation maps declare context-specific assembly

EG-Desk product concepts
  -> short real definition
  -> boundaries against generic meanings
  -> stable product relations
  -> relation maps only for specific runtime assembly
```

Examples:

- `desktop` is a generic object handle for the visible operating plane.
- `egdesk.desk` is the EG-Desk product concept for a computer-level live work surface.
- `terminal`, `cpu`, `ram`, and `disk` stay thin handles.
- `egdesk.agenda`, `egdesk.card`, `egdesk.run_bubble`, and `egdesk.run_playback` keep product definitions because their meaning is custom to EG-Desk.

## Shipped Visual Ontology Graph, Live Agent Wiki & Resource Constellation (`2026-12-12`)

In the active Firefox Shell runtime (`apps/firefox-ui-demo/`), the Ontology Card opens directly into a visual-first Obsidian-style SVG constellation (`EGDeskOntologyMapV2.sys.mjs` + `overlay/resources/surface/EGDeskSurfaceOntology.mjs`) alongside live physical machine telemetry, expiring quota telemetry, and per-agent SQLite WAL memory:

- **Visual Ontology Graph, Entity Frames & Semantic Zoom** ([`EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](../apps/firefox-ui-demo/docs/design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md) · [`EGDESK_SEMANTIC_METAPHOR_ZOOM.md`](../apps/firefox-ui-demo/docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md)): unified segmented switcher **`그래프 | 목록 | 실물 · 시간축 | 기억`**, floating node detail inspection, 1-click duplicate `[합치기]` with `되돌리기` undo, WCAG AA Light/Dark contrast, Entity Frame promotion onto the 2D Canvas (**`캔버스에 묶기`**, `EGDeskEntityFrames.sys.mjs`), Macro/Meso/Micro Semantic Metaphor Zoom with persistent `conceptLinks` SVG flow edges, and bidirectional active-node sync (`기억` jump & Visual Graph double-click glide).
- **Live Agent Wiki (`기억` Tab & Rust `code-map`)** ([`AGENT_LLM_WIKI_DESIGN.md`](../apps/firefox-ui-demo/docs/AGENT_LLM_WIKI_DESIGN.md)): integrates per-agent SQLite WAL memory (`W0-W5`, bounded 16-store LRU pool, `/v1/agent-wiki/*`, Read-Time Live ACL re-verification, Ownership-Based Forget, 0-byte technical-secret blocking) inside the Ontology Card under One Job, One Home.
- **Live macOS Machine & Expiring Quota Constellation** ([`EGDESK_RESOURCE_UTILIZATION_THEORY.md`](../apps/firefox-ui-demo/docs/design/EGDESK_RESOURCE_UTILIZATION_THEORY.md)): `GET /ontology/graph?includeResources=1` projects live macOS `vm_stat` machine telemetry and user-configured expiring subscription quota windows (`0600` local store, Settings `계정` -> `할당량 초기화 일정`, instant live graph sync) onto the constellation, powering continuous self-regulation (`helper/resource-utilization.mjs`, Phases R1-R5, 73/73 real-corpus replay) with Zero Paid-Credit Harvest and the No Busywork Rule.
- **DREAM Ontology World Model** ([`EGDESK_ONTOLOGY_WORLD.md`](../apps/firefox-ui-demo/docs/design/EGDESK_ONTOLOGY_WORLD.md)): facts, hearsay, thoughts, and non-blocking recording inside per-profile SQLite.
- **Firefox Shell Documentation Hub**: [`apps/firefox-ui-demo/docs/README.md`](../apps/firefox-ui-demo/docs/README.md).

## Existing Project Anchors

This ontology wraps existing EG-Desk product/runtime decisions rather than replacing them:

- **Spatial Ontology Graph & Entity Frames**: [`apps/firefox-ui-demo/docs/design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md`](../apps/firefox-ui-demo/docs/design/EGDESK_SPATIAL_ONTOLOGY_FRAMES.md)
- **Continuous Resource Utilization & Quota Constellation**: [`apps/firefox-ui-demo/docs/design/EGDESK_RESOURCE_UTILIZATION_THEORY.md`](../apps/firefox-ui-demo/docs/design/EGDESK_RESOURCE_UTILIZATION_THEORY.md)
- **DREAM Ontology World Model**: [`apps/firefox-ui-demo/docs/design/EGDESK_ONTOLOGY_WORLD.md`](../apps/firefox-ui-demo/docs/design/EGDESK_ONTOLOGY_WORLD.md)
- **SQLite Storage Boundary**: [`apps/firefox-ui-demo/docs/ONTOLOGY_SQLITE_STORAGE.md`](../apps/firefox-ui-demo/docs/ONTOLOGY_SQLITE_STORAGE.md)
- **Desk / Board / Card**: [`apps/firefox-ui-demo/docs/DESK_AGENDA_CARD_RUNTIME_MODEL.md`](../apps/firefox-ui-demo/docs/DESK_AGENDA_CARD_RUNTIME_MODEL.md)
- **Chat / Canvas / Agent layer (historical note)**: [`apps/firefox-ui-demo/docs/CHAT_CANVAS_AGENT_LAYER_MODEL.md`](../apps/firefox-ui-demo/docs/CHAT_CANVAS_AGENT_LAYER_MODEL.md)
- **Run Playback (historical/superseded by Answer Briefing & Spatial Flow Tour)**: [`apps/firefox-ui-demo/docs/CANVAS_RUN_PLAYBACK_MODEL.md`](../apps/firefox-ui-demo/docs/CANVAS_RUN_PLAYBACK_MODEL.md)
- **Browser Agent Observation**: [`apps/firefox-ui-demo/docs/BROWSER_AGENT_OBSERVATION_RUNTIME.md`](../apps/firefox-ui-demo/docs/BROWSER_AGENT_OBSERVATION_RUNTIME.md)
- **Ontology Bridge**: [`docs/vision/ontology-bridge.md`](../docs/vision/ontology-bridge.md)
