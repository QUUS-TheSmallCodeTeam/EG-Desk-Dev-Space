import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createIdleBriefingFlowState,
  selectBriefingFlowStep,
} from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import {
  briefingDraftWithout,
  briefingInputsForRefs,
} from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import { briefToStandaloneHtml } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'),
  'utf8',
);
const SPATIAL_SRC = fs.readFileSync(
  path.resolve(__dirname, '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs'),
  'utf8',
);

function extractHandler(name, nextMarker) {
  const start = SURFACE_SRC.indexOf(`      ${name}:`);
  assert.notEqual(start, -1, `${name} handler must exist`);
  const end = SURFACE_SRC.indexOf(`      ${nextMarker}:`, start);
  assert.notEqual(end, -1, `${nextMarker} marker must follow ${name}`);
  return SURFACE_SRC.slice(start, end).trim().replace(/,\s*$/, '');
}

test('rev-brief 1a: onAskAboutBrief does not schedule 60ms retry while IME composing', () => {
  const snippet = extractHandler('onAskAboutBrief', 'onOpenUrl');
  const timers = [];
  const rafs = [];
  const events = [];
  const composer = {
    value: '조합중',
    disabled: false,
    hidden: false,
    isConnected: true,
    _egdComposing: true,
    dataset: { threadId: 'room-a' },
    focus() {},
    setSelectionRange() {},
    dispatchEvent(ev) { events.push(ev.type); },
  };
  const chatCard = {
    id: 'chat-card-1',
    isConnected: true,
    querySelector(sel) { return sel === '.egd-codex-input' ? composer : null; },
  };
  const state = {
    codex: {
      chatCardEntityId: 'chat-card-1',
      hudView: 'list',
      activeThreadId: 'room-a',
      activityRoomGeneration: 1,
      boardRoomSelectionRevision: 1,
    },
  };
  const handlers = new Function(
    'state', 'document', 'window', 'sideDockInstance', 'visualBriefHostInstance',
    'spawnCodexChatCard', 'pinCardToSideDock', 'focusCanvasCard', 'revealOpenCanvasCard',
    `return { ${snippet} };`,
  )(
    state,
    { getElementById: (id) => (id === 'chat-card-1' ? chatCard : null), activeElement: composer },
    { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, requestAnimationFrame: (fn) => { rafs.push(fn); return rafs.length; } },
    null,
    null,
    () => chatCard,
    () => {},
    () => {},
    () => {},
  );

  handlers.onAskAboutBrief({ id: 'b1' }, '질문문');
  assert.equal(timers.length, 0, 'must not schedule 60ms retry while composing');
  composer._egdComposing = false;
  for (const t of timers) t.fn();
  while (rafs.length) rafs.shift()();
  assert.equal(composer.value, '조합중', 'must not overwrite composing text after composition ends');
  assert.equal(events.length, 0);
});

test('rev-brief 1b: onAskAboutBrief with empty initial activeThreadId does not inject into room-b on 60ms retry', () => {
  const snippet = extractHandler('onAskAboutBrief', 'onOpenUrl');
  const timers = [];
  const rafs = [];
  const events = [];
  let currentInput = null;
  const chatCard = {
    id: 'chat-card-1',
    isConnected: true,
    querySelector(sel) { return sel === '.egd-codex-input' ? currentInput : null; },
  };
  const state = {
    codex: {
      chatCardEntityId: 'chat-card-1',
      hudView: 'list',
      activeThreadId: '',
      activityRoomGeneration: 1,
      boardRoomSelectionRevision: 1,
    },
  };
  const handlers = new Function(
    'state', 'document', 'window', 'sideDockInstance', 'visualBriefHostInstance',
    'spawnCodexChatCard', 'pinCardToSideDock', 'focusCanvasCard', 'revealOpenCanvasCard',
    `return { ${snippet} };`,
  )(
    state,
    { getElementById: (id) => (id === 'chat-card-1' ? chatCard : null), activeElement: null },
    { setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, requestAnimationFrame: (fn) => { rafs.push(fn); return rafs.length; } },
    null,
    null,
    () => chatCard,
    () => {},
    () => {},
    () => {},
  );

  handlers.onAskAboutBrief({ id: 'b1' }, 'A질문');
  assert.equal(timers.length, 1, 'schedules retry when composer not mounted');

  state.codex.activeThreadId = 'room-b';
  currentInput = {
    value: 'B초안',
    disabled: false,
    hidden: false,
    isConnected: true,
    dataset: { threadId: 'room-b' },
    focused: false,
    focus() { this.focused = true; },
    setSelectionRange() {},
    dispatchEvent(ev) { events.push(ev.type); },
  };

  timers[0].fn();
  while (rafs.length) rafs.shift()();
  assert.equal(currentInput.value, 'B초안', 'must not inject into room-b when click started with empty threadId');
  assert.equal(currentInput.focused, false);
  assert.equal(events.length, 0);
});

test('rev-brief 3: selectBriefingFlowStep respects explicit empty steps array', () => {
  const base = {
    ...createIdleBriefingFlowState(),
    status: 'active',
    steps: Object.freeze([{ id: 's1', targetCardId: 'card-a', label: 'A' }]),
    activeIndex: 0,
  };
  const res = selectBriefingFlowStep(base, 0, { steps: [] });
  assert.equal(res.state.status, 'idle');
  assert.equal(res.state.steps.length, 0, 'explicit empty steps must not fall back to old steps');
});

test('rev-brief 4a: attachBriefingComment stores ref.sourceIds so restart keeps only needed evidence', () => {
  const start = SURFACE_SRC.indexOf('      attachBriefingComment(');
  assert.notEqual(start, -1, 'attachBriefingComment method must exist');
  const end = SURFACE_SRC.indexOf('      detachBriefingComment(', start);
  assert.notEqual(end, -1, 'detachBriefingComment marker must follow attachBriefingComment');
  const snippet = SURFACE_SRC.slice(start, end).replace(/\/\/[^\n]*\n/g, '').trim().replace(/,\s*$/, '');
  const thread = {
    id: 't1',
    preparingInput: false,
    briefingInputs: [],
    briefingCommentRefs: [],
    messages: [
      {
        role: 'assistant',
        briefing: {
          id: 'b1',
          steps: [{ id: 'st1', targets: [{ sourceId: 's1' }, { sourceId: 's2' }] }],
        },
      },
    ],
  };
  const state = {
    codex: { activeThreadId: 't1', threadDrafts: { t1: '' } },
  };
  const handlers = new Function(
    'state', 'getCodexThreadById', 'ChatState', 'getCodexThreadDraft',
    'BriefingState', 'updateThreadById', 'emit',
    `return { setDraft(v, tid){ state.codex.threadDrafts[tid]=v; }, ${snippet} };`,
  )(
    state,
    () => thread,
    { nativeBindingHeld: () => false },
    (codex, tid) => codex.threadDrafts[tid] || '',
    {
      addBriefingCommentRef: (refs, c) => [...(refs || []), { commentId: c.commentId, commentSeq: c.commentSeq, briefingId: c.briefingId, stepId: c.stepId }],
    },
    (_tid, updater) => { Object.assign(thread, updater(thread)); },
    () => {},
  );

  handlers.attachBriefingComment(
    't1',
    { commentId: 'c1', commentSeq: 1, briefingId: 'b1', stepId: 'st1', text: '의견1', contextSnapshotIds: ['s1'] },
    [{ sourceId: 's1', hash: 'h1' }, { sourceId: 's2', hash: 'h2' }],
    () => true,
  );
  assert.deepEqual(thread.briefingCommentRefs[0].sourceIds, ['s1']);
  const retained = briefingInputsForRefs(
    [{ sourceId: 's1', hash: 'h1' }, { sourceId: 's2', hash: 'h2' }],
    thread.briefingCommentRefs,
    thread.messages,
    { commentSourcesById: new Map() },
  );
  assert.deepEqual(retained.map((i) => i.sourceId), ['s1']);
});

test('rev-brief 4b: briefingDraftWithout strips orphan surrounding blank lines', () => {
  assert.equal(briefingDraftWithout('\n\n의견1\n\n', '의견1'), '');
  assert.equal(briefingDraftWithout('\n\n의견1\n\n뒤글', '의견1'), '뒤글');
  assert.equal(briefingDraftWithout('앞글\n\n의견1\n\n뒤글', '의견1'), '앞글\n\n뒤글');
});

test('rev-brief 5a: EGDeskBriefSpatialCanvas guards explicitCardId at both fallback lookup sites', () => {
  const sites = [
    SPATIAL_SRC.indexOf('const liveCard = liveById.get(rec.targetCardId)'),
    SPATIAL_SRC.indexOf('const liveCard = cardById.get(rec.targetCardId)'),
  ];
  for (const idx of sites) {
    assert.notEqual(idx, -1, 'expected fallback lookup site');
    const slice = SPATIAL_SRC.slice(Math.max(0, idx - 160), idx + 180);
    assert.match(slice, /!explicitCardId\s*&&\s*rec\.cardRef/, 'explicit cardId must not fall back to resolveBriefTargetCard');
  }
});

test('rev-brief 5b: EGDeskBriefRenderer does not leak legacy f-2 sub-node note onto sibling flow block f', () => {
  const html = briefToStandaloneHtml({
    id: 'b1',
    title: 'Flow test',
    blocks: [
      { id: 'f', type: 'flow', nodes: [{ id: 'step0', label: 'F0' }, { id: 'step1', label: 'F1' }] },
      { id: 'f-2', type: 'flow', nodes: [{ id: 'step0', label: 'F20' }, { id: 'step1', label: 'F21' }] },
    ],
    userNotes: [
      { nodeId: 'sb-b1-f-2-step0', blockIndex: 1, text: 'note on f-2' },
    ],
  });
  const count = (html.match(/note on f-2/g) || []).length;
  assert.equal(count, 1, 'legacy sub-node note for f-2 must render exactly once');
});

function makeFakeDoc() {
  const mk = (tag) => {
    const attrs = new Map();
    const classes = new Set();
    const node = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: { setProperty() {}, removeProperty() {} },
      dataset: {},
      children: [],
      parentNode: null,
      textContent: '',
      className: '',
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (f ? classes.add(c) : classes.delete(c), !!f)),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      appendChild(c) { if (c) { c.parentNode = this; this.children.push(c); } return c; },
      removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
      replaceChildren(...kids) { this.children = kids.filter(Boolean); for (const c of this.children) c.parentNode = this; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll() { return []; },
      querySelector() { return null; },
      focus() {},
      getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }; },
    };
    return node;
  };
  return {
    createElement: (tag) => mk(tag),
    createElementNS: (_ns, tag) => mk(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text), children: [] }),
    body: mk('body'),
    documentElement: mk('html'),
  };
}

test('rev-brief 5c: upsertBriefUserNote and saveSpatialNodeNote do not overwrite legacy node note with missing blockId', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-mb-note-'));
  try {
    const store = createVisualBriefStore({ dataDir: tmpDir });
    const presented = store.present({
      id: 'b-note',
      title: 'Note test',
      blocks: [
        { id: 'b2', type: 'callout', body: 'second' },
      ],
      userNotes: [
        { nodeId: 'sb-b-note-b1', blockIndex: 0, text: 'original b1 node note' },
      ],
    });
    assert.equal(presented.ok, true);
    const res = store.upsertBriefUserNote('b-note', { blockId: 'b2', blockIndex: 0, text: 'b2 new note' });
    assert.equal(res.ok, true);
    assert.equal(res.userNotes.length, 2, 'must keep original nodeId note untouched');
    assert.ok(res.userNotes.some((n) => n.nodeId === 'sb-b-note-b1' && n.text === 'original b1 node note'));
    assert.ok(res.userNotes.some((n) => n.blockId === 'b2' && n.text === 'b2 new note'));

    const host = createVisualBriefHost({ document: makeFakeDoc(), window: { setTimeout, clearTimeout }, enabled: true });
    host.presentLocal({
      id: 'b-host-note',
      title: 'Host note test',
      blocks: [{ id: 'b2', type: 'callout', body: 'second' }],
      userNotes: [{ nodeId: 'sb-b-host-note-b1', blockIndex: 0, text: 'original b1 node note' }],
    });
    const hostRes = await host.saveSpatialNodeNote('b-host-note', { blockId: 'b2', blockIndex: 0, text: 'b2 new note' });
    assert.equal(hostRes.ok, true);
    assert.equal(hostRes.userNotes.length, 2, 'host must keep original nodeId note untouched');
    host.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rev-brief 5d: EGDeskVisualBriefHost.updateChecklist rolls back status and returns false on HTTP error', async () => {
  const reverted = [];
  const host = createVisualBriefHost({
    document: makeFakeDoc(),
    window: { setTimeout, clearTimeout },
    enabled: true,
    onChecklistChange: (ev) => reverted.push(ev),
    fetchJson: async () => {
      const err = new Error('CHECKLIST_ITEM_MISMATCH');
      err.status = 409;
      throw err;
    },
  });
  host.presentLocal({
    id: 'b-chk',
    title: 'Checklist test',
    blocks: [{ id: 'c1', type: 'checklist', items: [{ id: 'i1', label: 'A', status: 'todo' }] }],
  });
  const ok = await host.updateChecklist('b-chk', 'c1', 0, 'done');
  assert.equal(ok, false, 'HTTP failure must return false');
  assert.equal(host.getActive().blocks[0].items[0].status, 'todo', 'optimistic status must roll back');
  assert.equal(reverted[reverted.length - 1].status, 'todo', 'onChecklistChange must be notified of rollback');
  host.dispose();
});

test('rev-brief 5e: brief store rolls back remaining 6 mutations when persistToDisk fails', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-mb-persist-'));
  const filePath = path.join(tmpDir, 'briefs', 'visual-briefs.json');
  try {
    const store = createVisualBriefStore({ dataDir: tmpDir });
    const seeded = store.present({
      id: 'b-leg',
      title: 'Persist test',
      blocks: [
        { id: 'r1', type: 'approval-receipt', actionType: 'send-email', headline: 'R', targetLabel: 'Team', previewLines: ['S'], requestId: 'req-1', status: 'pending' },
        { id: 'user-note-1', type: 'callout', tone: 'tip', title: 'Memo', body: 'Hello' },
      ],
    });
    assert.equal(seeded.ok, true);
    const seqBefore = store.stats().seq;

    // Force persistToDisk failure by replacing target file with a directory
    fs.rmSync(filePath, { force: true });
    fs.mkdirSync(filePath);

    assert.equal(store.dismiss('b-leg'), false, 'dismiss must return false on persist failure');
    assert.equal(store.stats().count, 1, 'dismiss must roll back memory');
    assert.equal(store.stats().seq, seqBefore);

    const recRes = store.setApprovalReceiptStatus('b-leg', { blockId: 'r1', decision: 'approved' });
    assert.equal(recRes.ok, false);
    assert.equal(recRes.code, 'PERSIST_FAILED');
    assert.equal(store.get('b-leg').blocks[0].status, 'pending');
    assert.equal(store.stats().seq, seqBefore);

    const addRes = store.appendBriefUserCard('b-leg', { title: 'New', body: 'Body' });
    assert.equal(addRes.ok, false);
    assert.equal(addRes.code, 'PERSIST_FAILED');
    assert.equal(store.get('b-leg').blocks.length, 2);
    assert.equal(store.stats().seq, seqBefore);

    const remRes = store.removeBriefUserCard('b-leg', 'user-note-1');
    assert.equal(remRes.ok, false);
    assert.equal(remRes.code, 'PERSIST_FAILED');
    assert.equal(store.get('b-leg').blocks.length, 2);
    assert.equal(store.stats().seq, seqBefore);

    const updRes = store.updateBrief('b-leg', { title: 'Changed' });
    assert.equal(updRes.ok, false);
    assert.equal(updRes.code, 'PERSIST_FAILED');
    assert.equal(store.get('b-leg').title, 'Persist test');
    assert.equal(store.stats().seq, seqBefore);

    assert.equal(store.clear(), 0, 'clear must return 0 on persist failure');
    assert.equal(store.stats().count, 1);
    assert.equal(store.stats().seq, seqBefore);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
