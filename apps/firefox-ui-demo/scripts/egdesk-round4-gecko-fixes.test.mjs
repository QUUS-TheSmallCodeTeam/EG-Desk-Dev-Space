import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as Prezi from '../overlay/resources/EGDeskPreziTour.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');

function makeClassList() {
  const set = new Set();
  return {
    add: (...names) => names.forEach((n) => n && set.add(n)),
    remove: (...names) => names.forEach((n) => n && set.delete(n)),
    contains: (name) => set.has(name),
  };
}

// ---------------------------------------------------------------------------
// 1. P0 BUG: Gecko rAF DOMHighResTimeStamp vs Date.now() Clock Mismatch
// ---------------------------------------------------------------------------

test('Round 4 P0: EGDeskFocusStage createFocusAnimator completes smoothly under Gecko rAF vs Date.now() clock mismatch', () => {
  const doc = { documentElement: { classList: makeClassList() } };
  const frames = [];
  const applied = [];
  let completed = 0;

  // Real Firefox .sys.mjs scenario: win.performance is absent (falls back to Date.now() ~1.79e12),
  // while window.requestAnimationFrame delivers DOMHighResTimeStamp (~30000ms).
  const win = {
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    cancelAnimationFrame: () => {},
  };

  const animator = FocusStage.createFocusAnimator({
    window: win,
    document: doc,
    prefersReducedMotion: () => false,
    applyCamera: (cam) => applied.push(cam),
    durationMs: 260,
  });

  const fromCam = { pan: { x: 97, y: 116 }, zoom: 0.72 };
  const toCam = { pan: { x: -420, y: -180 }, zoom: 1.0 };

  assert.equal(animator.animate(fromCam, toCam, { onComplete: () => { completed += 1; } }), true);
  assert.equal(animator.isActive(), true);
  assert.equal(frames.length, 1);

  // Frame 1 at 30000ms establishes rAF origin (must NOT freeze at elapsed=0 forever)
  frames.shift()(30000);
  assert.equal(animator.isActive(), true);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].zoom, fromCam.zoom);

  // Frame 2 at 30130ms -> midpoint glide (zoom and pan actively moving toward destination)
  frames.shift()(30130);
  assert.equal(animator.isActive(), true);
  assert.equal(applied.length, 2);
  assert.ok(applied[1].zoom > fromCam.zoom && applied[1].zoom < toCam.zoom, `expected mid-glide zoom, got ${applied[1].zoom}`);
  assert.ok(applied[1].pan.x < fromCam.pan.x && applied[1].pan.x > toCam.pan.x, `expected mid-glide pan.x, got ${applied[1].pan.x}`);

  // Frame 3 at 30300ms -> elapsed 300ms >= 260ms -> finishes cleanly at exact toCam
  frames.shift()(30300);
  assert.equal(animator.isActive(), false);
  assert.equal(completed, 1);
  assert.equal(doc.documentElement.classList.contains(FocusStage.FOCUS_TRANSITION_CLASS), false);
  assert.deepEqual(applied.at(-1), toCam);
});

test('Round 4 P0: EGDeskFocusStage handles vsync timestamp slightly before performance.now(), undefined rAF arg, and durationMs <= 0', () => {
  const doc = { documentElement: { classList: makeClassList() } };

  // Case A: vsync timestamp earlier than performance.now()
  const framesA = [];
  const appliedA = [];
  let perfNow = 30008;
  const animA = FocusStage.createFocusAnimator({
    window: {
      performance: { now: () => perfNow },
      requestAnimationFrame: (cb) => { framesA.push(cb); return framesA.length; },
      cancelAnimationFrame: () => {},
    },
    document: doc,
    applyCamera: (c) => appliedA.push(c),
    durationMs: 200,
  });
  const fromCam = { pan: { x: 0, y: 0 }, zoom: 0.6 };
  const toCam = { pan: { x: -300, y: -150 }, zoom: 1.0 };
  animA.animate(fromCam, toCam);
  framesA.shift()(30000);
  assert.equal(animA.isActive(), true);
  framesA.shift()(30220);
  assert.equal(animA.isActive(), false);
  assert.deepEqual(appliedA.at(-1), toCam);

  // Case B: rAF callback passes undefined -> uses clock cleanly
  const framesB = [];
  const appliedB = [];
  let clockB = 500;
  const animB = FocusStage.createFocusAnimator({
    window: {
      performance: { now: () => clockB },
      requestAnimationFrame: (cb) => { framesB.push(cb); return framesB.length; },
      cancelAnimationFrame: () => {},
    },
    document: doc,
    applyCamera: (c) => appliedB.push(c),
    durationMs: 200,
  });
  animB.animate(fromCam, toCam);
  clockB = 600;
  framesB.shift()(undefined);
  assert.equal(animB.isActive(), true);
  clockB = 720;
  framesB.shift()(undefined);
  assert.equal(animB.isActive(), false);
  assert.deepEqual(appliedB.at(-1), toCam);

  // Case C: durationMs <= 0 snaps synchronously
  const appliedC = [];
  let doneC = false;
  const animC = FocusStage.createFocusAnimator({
    window: { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} },
    document: doc,
    applyCamera: (c) => appliedC.push(c),
    durationMs: 0,
  });
  assert.equal(animC.animate(fromCam, toCam, { onComplete: () => { doneC = true; } }), false);
  assert.equal(doneC, true);
  assert.deepEqual(appliedC, [toCam]);
});

test('Round 4 P0: EGDeskPreziTour createPreziArcPlayer completes smoothly under Gecko Date.now() vs rAF timestamp mismatch', () => {
  const viewport = { left: 0, top: 0, width: 1440, height: 900 };
  const fromCamera = Prezi.worldCenterToCamera({ x: 200, y: 200 }, 1.0, viewport);
  const toCamera = Prezi.worldCenterToCamera({ x: 2600, y: 900 }, 1.0, viewport);
  const arc = Prezi.planPreziCameraArc({ fromCamera, toCamera, viewport, durationMs: 500 });

  const frames = [];
  const samples = [];
  let completedSample = null;

  // Simulate Gecko .sys.mjs where now() returns Date.now() (~1.79e12) while rAF passes ~30000ms
  const player = Prezi.createPreziArcPlayer({
    setCamera: (cam, meta) => samples.push({ cam, meta }),
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    cancelAnimationFrame: () => {},
    now: () => 1790000000000,
  });

  assert.equal(player.play(arc, { onComplete: (s) => { completedSample = s; } }), true);
  assert.equal(player.isRunning(), true);

  // Frame 1: 30000ms (t = 0)
  frames.shift()(30000);
  assert.equal(player.isRunning(), true);
  assert.equal(samples[0].meta.t, 0);
  assert.equal(samples[0].meta.phase, 'zoom-out');

  // Frame 2: 30250ms (t = 0.5 -> pan phase with active camera movement)
  frames.shift()(30250);
  assert.equal(player.isRunning(), true);
  assert.equal(samples[1].meta.t, 0.5);
  assert.equal(samples[1].meta.phase, 'pan');
  assert.notEqual(samples[1].cam.pan.x, fromCamera.pan.x);

  // Frame 3: 30600ms (elapsed 600 >= 500 -> t = 1 -> completes at destination)
  frames.shift()(30600);
  assert.equal(player.isRunning(), false);
  assert.ok(completedSample);
  assert.equal(completedSample.t, 1);
  assert.equal(samples.at(-1).cam.pan.x, toCamera.pan.x);
  assert.equal(samples.at(-1).cam.pan.y, toCamera.pan.y);
  assert.equal(samples.at(-1).cam.zoom, toCamera.zoom);
});

test('Round 4 P0: EGDeskPreziTour handles default clock vs arbitrary Gecko rAF epoch without instant-snap on frame 1', () => {
  const viewport = { left: 0, top: 0, width: 1280, height: 800 };
  const fromCamera = Prezi.worldCenterToCamera({ x: 100, y: 100 }, 1.0, viewport);
  const toCamera = Prezi.worldCenterToCamera({ x: 2000, y: 700 }, 1.0, viewport);
  const arc = Prezi.planPreziCameraArc({ fromCamera, toCamera, viewport, durationMs: 400 });

  const frames = [];
  const applied = [];
  let done = false;

  // Default now (globalThis.performance.now in Node is ~100ms), while rAF starts at 30000ms
  const player = Prezi.createPreziArcPlayer({
    setCamera: (cam, meta) => applied.push({ cam, meta }),
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length; },
    cancelAnimationFrame: () => {},
  });

  player.play(arc, { onComplete: () => { done = true; } });
  frames.shift()(30000);
  assert.equal(player.isRunning(), true, 'must anchor to rAF timestamp rather than snapping on frame 1');
  assert.equal(done, false);

  frames.shift()(30200);
  assert.equal(player.isRunning(), true);
  assert.equal(applied.at(-1).meta.phase, 'pan');

  frames.shift()(30450);
  assert.equal(player.isRunning(), false);
  assert.equal(done, true);
  assert.equal(applied.at(-1).cam.pan.x, toCamera.pan.x);
});

// ---------------------------------------------------------------------------
// 2. REAL BUG: Snapshot-Backed Ontology Subjects Near-Duplicate Merge Peers
// ---------------------------------------------------------------------------

function makeSnapshotBackedDupGraph() {
  return {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      {
        id: 'server',
        label: '회사 서버',
        type: 'concept_handle',
        layer: 'runtime',
        summary: 'Root concept handle for snapshot-backed company-server subject',
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: null,
        snapshotId: null,
        timeSlice: null,
        snapshotStatus: null,
        continuesFrom: null,
        rootRef: null,
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
      {
        id: 'snapshot.company_server.present',
        label: '회사 서버 · 현재',
        type: 'snapshot',
        layer: 'virtual',
        summary: 'Present snapshot of company-server',
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        timeSlice: 'present',
        snapshotStatus: 'observed',
        continuesFrom: null,
        rootRef: 'present.server',
        occurrences: [
          {
            refId: 'present.server',
            conceptId: 'server',
            parentRef: null,
            relation: 'contains',
            layer: 'virtual',
            label: '회사 서버',
            order: 10,
          },
        ],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
      {
        id: 'company-server-dup',
        label: '회사서버',
        type: 'world_subject',
        layer: 'virtual',
        summary: 'Duplicate subject node without space',
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: null,
        snapshotId: null,
        timeSlice: null,
        snapshotStatus: null,
        continuesFrom: null,
        rootRef: null,
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
      {
        id: 'fact-snap-1',
        label: '회사 서버 · 사실',
        type: 'fact',
        layer: 'virtual',
        about: 'company-server',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        timeSlice: 'present',
        value: 'GPU는 RTX 4090이다',
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
      {
        id: 'fact-dup-1',
        label: '회사서버 · 사실',
        type: 'fact',
        layer: 'virtual',
        about: 'company-server-dup',
        subjectId: 'company-server-dup',
        snapshotId: null,
        timeSlice: 'present',
        value: 'SSH 포트는 2222번이다',
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
      {
        id: 'board:ops',
        label: '회사 서버',
        type: 'place',
        layer: 'runtime',
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: null,
        snapshotId: null,
        timeSlice: null,
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
      {
        id: 'secret-dup',
        label: '회사 서버',
        type: 'world_subject',
        layer: 'virtual',
        prohibited: true,
        aliases: [],
        abbreviations: {},
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: null,
        snapshotId: null,
        timeSlice: null,
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '',
      },
    ],
    edges: [
      { id: 'fact-dup-1:about:company-server-dup', source: 'fact-dup-1', target: 'company-server-dup', relation: 'about', kind: 'fact' },
    ],
    snapshots: [
      {
        id: 'snapshot.company_server.present',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        timeSlice: 'present',
        status: 'observed',
        continuesFrom: null,
        rootRef: 'present.server',
        label: '회사 서버 · 현재',
        occurrences: [
          {
            refId: 'present.server',
            conceptId: 'server',
            parentRef: null,
            relation: 'contains',
            layer: 'virtual',
            label: '회사 서버',
            order: 10,
          },
        ],
        referenceEdges: [],
      },
    ],
    occurrences: [
      {
        refId: 'present.server',
        snapshotId: 'company-server@present',
        snapshotDocId: 'snapshot.company_server.present',
        subjectId: 'company-server',
        timeSlice: 'present',
        status: 'observed',
        conceptId: 'server',
        parentRef: null,
        relation: 'contains',
        layer: 'virtual',
        label: '회사 서버',
        order: 10,
      },
    ],
    referenceEdges: [],
    membrainLog: [],
  };
}

test('Round 4 Ontology: snapshot-backed 회사 서버 resolves underlying concept node and pairs with 회사서버', () => {
  const graph = makeSnapshotBackedDupGraph();

  // Focusing snapshot-backed topic (id: company-server, underlying node: server)
  const wlmSnap = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'company-server' });
  const snapTopic = wlmSnap.topics.find((t) => t.id === 'company-server');
  const dupTopic = wlmSnap.topics.find((t) => t.id === 'company-server-dup');
  assert.ok(snapTopic, 'snapshot-backed company-server topic exists');
  assert.ok(dupTopic, 'direct company-server-dup topic exists');
  assert.equal(snapTopic.mergeNodeId, 'server');
  assert.equal(dupTopic.mergeNodeId, 'company-server-dup');

  assert.equal(snapTopic.nearDuplicatePeers.length, 1);
  assert.equal(snapTopic.nearDuplicatePeers[0].id, 'company-server-dup');
  assert.equal(snapTopic.nearDuplicatePeers[0].label, '회사서버');
  assert.equal(wlmSnap.focusedTopic.nearDuplicatePeers.length, 1);
  assert.equal(wlmSnap.focusedTopic.nearDuplicatePeers[0].id, 'company-server-dup');

  // Focusing direct topic (id: company-server-dup) -> peer.id must be actual mergeable node id ('server')!
  const wlmDup = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'company-server-dup' });
  assert.equal(wlmDup.focusedTopic.nearDuplicatePeers.length, 1);
  assert.equal(wlmDup.focusedTopic.nearDuplicatePeers[0].id, 'server');
  assert.equal(wlmDup.focusedTopic.nearDuplicatePeers[0].topicId, 'company-server');
  assert.equal(wlmDup.focusedTopic.nearDuplicatePeers[0].label, '회사 서버');

  // Place and prohibited nodes must never appear in nearDuplicatePeers
  for (const t of wlmSnap.topics) {
    assert.ok(!t.nearDuplicatePeers.some((p) => p.id === 'board:ops' || p.id === 'secret-dup'));
  }

  // Pinned O-16 contract: exact 18 keys on ONTOLOGY_WORLD_LOOP_COPY
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});

test('Round 4 Ontology: resolved snapshot-backed mergeNodeId and peer ID succeed end-to-end in store.mergeSubjects and revert cleanly', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-r4-snap-merge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());

  const initialGraph = makeSnapshotBackedDupGraph();
  store.importGraph(initialGraph);

  const beforeGraph = store.readGraph();
  const wlmSnap = MapV2.buildOntologyWorldLoopModel(beforeGraph, { subjectId: 'company-server' });
  const peer = wlmSnap.focusedTopic.nearDuplicatePeers[0];
  assert.ok(peer, 'expected near-duplicate peer for snapshot-backed 회사 서버');
  assert.equal(wlmSnap.focusedTopic.mergeNodeId, 'server');
  assert.equal(peer.id, 'company-server-dup');

  // store.mergeSubjects must accept the resolved mergeable concept node ID ('server') and peer ID without 404
  const merged = store.mergeSubjects(wlmSnap.focusedTopic.mergeNodeId, peer.id, {
    provenance: { source: 'round4-test' },
  });
  assert.ok(merged.changeId, 'mergeSubjects records reversible changeId');
  assert.ok(merged.changed > 0, 'mergeSubjects mutates graph');

  const afterMerge = store.readGraph();
  const targetNode = afterMerge.nodes.find((n) => n.id === 'server');
  assert.ok(targetNode);
  assert.ok(targetNode.aliases.includes('회사서버'), 'merged snapshot concept preserves duplicate subject label as alias');
  assert.equal(afterMerge.nodes.some((n) => n.id === 'company-server-dup'), false, 'duplicate subject node removed after merge');

  // Reversible undo restores exact pre-merge graph
  const reverted = store.revertChange(merged.changeId);
  assert.equal(reverted.reverted, true);
  const afterRevert = store.readGraph();
  assert.equal(afterRevert.nodes.some((n) => n.id === 'company-server-dup'), true);
});

// ---------------------------------------------------------------------------
// 3. VISUAL POLISH: Entity Frame padTop Clearance >= 60
// ---------------------------------------------------------------------------

test('Round 4 Entity Frames: ENTITY_FRAME_DEFAULT_PAD.padTop provides >= 60px clearance', () => {
  assert.ok(EntityFrames.ENTITY_FRAME_DEFAULT_PAD.padTop >= 60, `expected padTop >= 60, got ${EntityFrames.ENTITY_FRAME_DEFAULT_PAD.padTop}`);
  const card = { x: 120, y: 240, width: 420, height: 300 };
  const bounds = EntityFrames.computeEntityFrameBounds([card]);
  const clearance = card.y - bounds.y;
  assert.ok(clearance >= 60, `expected top clearance >= 60px, got ${clearance}px`);
});

// ---------------------------------------------------------------------------
// 4 & 5. CSS: Stack-Mode Chat Header Zero-Overlap & Compact Visual Brief Chrome
// ---------------------------------------------------------------------------

test('Round 4 CSS: Stack-mode Chat header aligns actions right (zero left icon overlap) and Visual Brief chrome is compact inside EGD-DESIGN-VIRTUAL', () => {
  const css = fs.readFileSync(CSS_PATH, 'utf8');
  const vStart = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const vEnd = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ====');
  assert.ok(vStart > 0 && vEnd > vStart, 'EGD-DESIGN-VIRTUAL markers exist');

  const waveStart = css.indexOf('/* EGD-DESIGN-V9-WAVE34CRAFT-BEGIN */', vStart);
  const waveEnd = css.indexOf('/* EGD-DESIGN-V9-WAVE34CRAFT-END */', waveStart);
  assert.ok(waveStart > vStart && waveEnd > waveStart && waveEnd < vEnd, 'WAVE34CRAFT block lives inside EGD-DESIGN-VIRTUAL');
  const wave34 = css.slice(waveStart, waveEnd);

  // Task 4: Stack-mode Chat card header aligns remaining controls to flex-end (far right)
  assert.match(
    wave34,
    /\.egd-side-dock-stage\[data-layout="stack"\]\s+\.egd-side-dock-stack-body\s*>\s*\.egd-side-dock-card\.egd-chat-card\s*>\s*\.egd-chat-card-head\s*>\s*\.egd-chat-card-header\s*\{[^}]*justify-content:\s*flex-end;/,
    'Stack-mode Chat header must right-align its overlay actions so they never overlap the left back icon',
  );

  // Task 5: Half-height Stack-mode Visual Brief hides tags strip & compacts header/tour/canvas-tour/toc
  assert.match(
    wave34,
    /\.egd-side-dock-stage\[data-layout="stack"\]:has\(\.egd-side-dock-stack-item\[data-collapsed="false"\]\s*~\s*\.egd-side-dock-stack-item\[data-collapsed="false"\]\)[^{]*\.egd-vbrief-tags\s*\{[^}]*display:\s*none;/,
    'Half-height multi-pane Stack-mode Visual Brief hides .egd-vbrief-tags to keep Hero above the fold',
  );
  assert.match(
    wave34,
    /\.egd-side-dock-stage\[data-layout="stack"\][^{]*\.egd-vbrief-header\s*\{[^}]*padding-bottom:\s*6px;/,
    'Stack-mode Visual Brief tightens header padding',
  );
  assert.match(
    wave34,
    /\.egd-side-dock-stage\[data-layout="stack"\][^{]*:is\(\.egd-vbrief-tour,\s*\.egd-vbrief-tour\[data-compact="true"\],\s*\.egd-vbrief-step-bar\)\s*\{[^}]*min-height:\s*26px;/,
    'Stack-mode Visual Brief tightens tour/step bar',
  );
  assert.match(
    wave34,
    /\.egd-side-dock-stage\[data-layout="stack"\][^{]*:is\(\.egd-vbrief-canvas-tour,\s*\.egd-vbrief-tour-bar\)\s*\{[^}]*padding:\s*4px 8px;/,
    'Stack-mode Visual Brief tightens canvas tour bar',
  );
  assert.match(
    wave34,
    /\.egd-side-dock-stage\[data-layout="stack"\][^{]*\.egd-vbrief-toc\s*\{[^}]*padding:\s*2px 0;/,
    'Stack-mode Visual Brief tightens TOC strip',
  );

  // Pinned CSS hygiene invariants inside WAVE34CRAFT
  assert.doesNotMatch(wave34, /!important/, 'zero !important in WAVE34CRAFT');
  assert.doesNotMatch(wave34, /backdrop-filter/, 'zero backdrop-filter in WAVE34CRAFT');
  assert.doesNotMatch(wave34, /#[0-9a-fA-F]{3,8}\b/, 'zero raw hex literals in WAVE34CRAFT');
  assert.doesNotMatch(wave34, /\brgba?\s*\(/, 'zero raw rgb/rgba literals in WAVE34CRAFT');
});
