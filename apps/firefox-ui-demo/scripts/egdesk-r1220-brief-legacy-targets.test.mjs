// Round 20261220 lane/brief: verify legacy brief target accuracy and store persistence:
// checklist itemId check (6.5), userNotes matching/editing (7.1, 7.2, 7.4, 7.5),
// spatial edge rebinding guard (8.2), and persistToDisk failure rollback (5, 6.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs';
import { briefToStandaloneHtml, createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createSpatialBriefController, projectBriefToSpatialPlan } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

function makeFakeDoc() {
  const mk = tag => {
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      id: '',
      textContent: '',
      innerHTML: '',
      value: '',
      hidden: false,
      disabled: false,
      isConnected: true,
      style: { setProperty(k, v) { this[k] = v; } },
      dataset: {},
      attributes: new Map(),
      children: [],
      parentNode: null,
      listeners: new Map(),
      classList: {
        _set: new Set(),
        add(...cs) { cs.forEach(c => this._set.add(c)); },
        remove(...cs) { cs.forEach(c => this._set.delete(c)); },
        contains(c) { return this._set.has(c); },
        toggle(c, f) { if (f === undefined ? !this._set.has(c) : f) this._set.add(c); else this._set.delete(c); },
      },
      setAttribute(k, v) {
        this.attributes.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      hasAttribute(k) { return this.attributes.has(k); },
      removeAttribute(k) { this.attributes.delete(k); },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) if (n) this.appendChild(n); },
      replaceChildren(...nodes) { this.children = []; this.append(...nodes); },
      remove() {
        if (this.parentNode) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx >= 0) this.parentNode.children.splice(idx, 1);
          this.parentNode = null;
        }
        this.isConnected = false;
      },
      addEventListener(type, fn) { (this.listeners.get(type) || this.listeners.set(type, []).get(type)).push(fn); },
      removeEventListener(type, fn) {
        const list = this.listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      querySelectorAll(sel) {
        const out = [];
        const match = n => {
          if (sel.startsWith('.')) return n.className.split(/\s+/).includes(sel.slice(1)) || n.classList.contains(sel.slice(1));
          const m = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
          if (m) return n.getAttribute(m[1]) === m[2];
          return n.tagName.toLowerCase() === sel.toLowerCase();
        };
        const walk = cur => {
          for (const ch of cur.children || []) {
            if (match(ch)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      focus() {},
      getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }; },
    };
    return node;
  };
  return {
    createElement: tag => mk(tag),
    createElementNS: (_ns, tag) => mk(tag),
    createTextNode: text => ({ nodeType: 3, textContent: String(text), children: [] }),
    body: mk('body'),
    documentElement: mk('html'),
  };
}

test('6.5 checklist update rejects mismatched itemId after reorder and never toggles wrong item B', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r1220-chk-'));
  try {
    const store = createVisualBriefStore({ dataDir: dir });
    const presented = store.present({
      id: 'brief-chk',
      title: 'Checklist Reorder',
      blocks: [
        {
          id: 'blk-1',
          type: 'checklist',
          items: [
            { id: 'item-B', label: 'Task B', status: 'todo' },
            { id: 'item-A', label: 'Task A', status: 'todo' },
          ],
        },
      ],
    });
    assert.equal(presented.ok, true);

    // Client clicked item-A when it was at index 0 before reorder -> sends itemIndex: 0, itemId: 'item-A'
    const res = store.updateChecklistItem('brief-chk', {
      blockId: 'blk-1',
      itemIndex: 0,
      itemId: 'item-A',
      status: 'done',
    });
    assert.equal(res.ok, false, 'must reject when itemId at itemIndex does not match');
    assert.equal(res.code, 'CHECKLIST_ITEM_MISMATCH');
    const stored = store.get('brief-chk');
    assert.equal(stored.blocks[0].items[0].id, 'item-B');
    assert.equal(stored.blocks[0].items[0].status, 'todo', 'item B must remain todo');

    // Also verify HTTP route passes itemId through and returns 409 Conflict on mismatch
    const broadcasts = [];
    let boundHandler = null;
    const srv = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${srv.address().port}`);
      await boundHandler(req, res, url);
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address();
    boundHandler = createVisualBriefHttpHandler({
      store,
      port,
      broadcast: ev => broadcasts.push(ev),
    });
    try {
      const respMismatch = await fetch(`http://127.0.0.1:${port}/v1/brief/brief-chk/checklist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ blockId: 'blk-1', itemIndex: 0, itemId: 'item-A', status: 'done' }),
      });
      assert.equal(respMismatch.status, 409, 'HTTP must return 409 on checklist itemId mismatch');
      assert.equal(store.get('brief-chk').blocks[0].items[0].status, 'todo');

      // Valid matching itemId succeeds and broadcasts itemId
      const respOk = await fetch(`http://127.0.0.1:${port}/v1/brief/brief-chk/checklist`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ blockId: 'blk-1', itemIndex: 1, itemId: 'item-A', status: 'done' }),
      });
      assert.equal(respOk.status, 200);
      assert.equal(store.get('brief-chk').blocks[0].items[1].status, 'done');
      assert.equal(broadcasts.at(-1)?.itemId, 'item-A');
    } finally {
      await new Promise(resolve => srv.close(resolve));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('7.1 and 7.4 Mode A renderer and HTML export never duplicate reordered notes or sibling prefix p vs p-2', () => {
  // 7.1: blocks reordered to [B, A], single note belongs to B (nodeId sb-d-B, blockId B, stale blockIndex 1)
  const briefReorder = {
    id: 'd',
    title: 'Reorder Test',
    blocks: [
      { id: 'B', type: 'callout', body: 'Block B body' },
      { id: 'A', type: 'callout', body: 'Block A body' },
    ],
    userNotes: [
      { nodeId: 'sb-d-B', blockId: 'B', blockIndex: 1, text: 'Note only for B' },
    ],
  };
  const htmlReorder = briefToStandaloneHtml(briefReorder);
  const countReorder = (htmlReorder.match(/Note only for B/g) || []).length;
  assert.equal(countReorder, 1, 'reordered note for B must render once (on B), not duplicated onto A via stale blockIndex');

  // 7.4: sibling callout blocks p and p-2; note for p-2 must NOT render onto p via prefix sb-d-p-
  const briefPrefix = {
    id: 'd',
    title: 'Prefix Test',
    blocks: [
      { id: 'p', type: 'callout', body: 'Block p body' },
      { id: 'p-2', type: 'callout', body: 'Block p-2 body' },
    ],
    userNotes: [
      { nodeId: 'sb-d-p-2', blockId: 'p-2', blockIndex: 1, text: 'Note only for p-2' },
    ],
  };
  const htmlPrefix = briefToStandaloneHtml(briefPrefix);
  const countPrefix = (htmlPrefix.match(/Note only for p-2/g) || []).length;
  assert.equal(countPrefix, 1, 'note for p-2 must not match sibling block p via prefix sb-d-p-');

  const doc = makeFakeDoc();
  const view = createVisualBriefView({ document: doc, brief: briefPrefix });
  const noteTextMatches = view.element.querySelectorAll('.egd-vbrief-user-note-text').map(n => n.textContent);
  assert.deepEqual(noteTextMatches, ['Note only for p-2'], 'Mode A DOM must show note only once (on p-2)');
  view.destroy?.();
});

test('7.2 and 7.5 userNote editing respects blockId mismatch and prioritizes exact nodeId over earlier index-only note', async () => {
  // 7.2: node-less note for B at stale blockIndex 1 after reorder [B, A]
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r1220-note-'));
  try {
    const store = createVisualBriefStore({ dataDir: dir });
    store.present({
      id: 'd',
      title: 'Note Target Test',
      blocks: [
        { id: 'B', type: 'callout', body: 'Block B' },
        { id: 'A', type: 'callout', body: 'Block A' },
      ],
      userNotes: [
        { blockId: 'B', blockIndex: 1, text: 'Original B note' },
      ],
    });
    // Spatial projection for A (blockIndex 1) must NOT show B's note
    const plan = projectBriefToSpatialPlan(store.get('d'));
    const nodeA = plan.nodes.find(n => n.blockId === 'A');
    const nodeB = plan.nodes.find(n => n.blockId === 'B');
    assert.equal(nodeB.userNote, 'Original B note');
    assert.equal(nodeA.userNote || '', '', 'node A must not display note with blockId B');

    // Editing A (blockIndex 1, blockId A) must NOT overwrite or delete B's note in store
    const upd = store.upsertBriefUserNote('d', { nodeId: 'sb-d-A', blockId: 'A', blockIndex: 1, text: 'New A note' });
    assert.equal(upd.ok, true);
    assert.ok(upd.userNotes.some(n => n.blockId === 'B' && n.text === 'Original B note'), 'B note preserved');
    assert.ok(upd.userNotes.some(n => n.nodeId === 'sb-d-A' && n.text === 'New A note'), 'A note added separately');

    // 7.5: array has [index-only note A at idx 0, exact nodeId note B at idx 0]
    // Host offline fallback must match exact nodeId B first (same as server), NOT index-only A
    const hostDoc = makeFakeDoc();
    const host = createVisualBriefHost({ document: hostDoc, window: { setTimeout, clearTimeout }, enabled: true });
    host.presentLocal({
      id: 'b75',
      title: 'Coexist Notes',
      blocks: [{ id: 'p', type: 'callout', body: 'Body P' }],
      userNotes: [
        { blockIndex: 0, text: 'Legacy index note A' },
        { nodeId: 'sb-b75-p', blockId: 'p', blockIndex: 0, text: 'Node note B' },
      ],
    });
    const hostRes = await host.saveSpatialNodeNote('b75', { nodeId: 'sb-b75-p', blockId: 'p', blockIndex: 0, text: 'Edited C' });
    assert.equal(hostRes.ok, true);
    assert.ok(hostRes.userNotes.some(n => !n.nodeId && n.text === 'Legacy index note A'), 'legacy index-only note A must stay intact');
    assert.ok(hostRes.userNotes.some(n => n.nodeId === 'sb-b75-p' && n.text === 'Edited C'), 'exact nodeId note B must be updated to C');
    host.dispose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('8.2 refreshCardEdges does not silently rebind explicit cardId edge X to same-title card Y when X is hidden', () => {
  const doc = makeFakeDoc();
  const world = doc.createElement('div');
  const ctrl = createSpatialBriefController({
    document: doc,
    window: { addEventListener() {}, removeEventListener() {}, requestAnimationFrame: fn => { fn(); return 1; }, cancelAnimationFrame() {} },
    worldLayer: world,
    getCanvasCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
  });

  const brief = {
    id: 'b-edge',
    title: 'Edge Test',
    blocks: [{ id: 'blk-1', type: 'callout', body: 'See target' }],
  };
  const cardX = { id: 'card-X', kind: 'browser', title: 'Same Title', url: 'https://x.example/', geometry: { x: 800, y: 100, width: 320, height: 220 } };
  const cardY = { id: 'card-Y', kind: 'browser', title: 'Same Title', url: 'https://y.example/', geometry: { x: 1400, y: 100, width: 320, height: 220 } };

  const expanded = ctrl.expand(brief, { openCanvasCards: [cardX, cardY], anchor: { x: 100, y: 100 } });
  const nodeId = expanded.plan.nodes[0].nodeId;
  const attached = ctrl.attachExternalCardRef('b-edge', nodeId, cardX);
  assert.equal(attached.ok, true);
  assert.equal(expanded.plan.edges.find(e => e.kind === 'card-ref')?.targetCardId, 'card-X');

  // X is temporarily hidden (e.g. collapsed frame / side-dock); only Y with same title is visible
  ctrl.refreshCardEdges([cardY], 'b-edge');
  const edgeAfterHide = expanded.plan.edges.find(e => e.kind === 'card-ref');
  assert.equal(edgeAfterHide?.targetCardId, 'card-X', 'must NOT rebind explicit card-X edge to card-Y');

  // When X returns, edge still tracks X
  const movedX = { ...cardX, geometry: { x: 900, y: 150, width: 320, height: 220 } };
  ctrl.refreshCardEdges([movedX, cardY], 'b-edge');
  assert.equal(edgeAfterHide?.targetCardId, 'card-X');
  assert.equal(edgeAfterHide?.targetCardRect?.x, 900);
  ctrl.dispose();
});

test('5 and 6.3 store rolls back in-memory state and returns ok:false when persistToDisk fails', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-r1220-ro-'));
  const briefsDir = path.join(dir, 'briefs');
  const targetFile = path.join(briefsDir, 'visual-briefs.json');
  mkdirSync(briefsDir, { recursive: true });
  try {
    const store = createVisualBriefStore({ dataDir: dir });
    const init = store.present({
      id: 'b-persist',
      title: 'Initial Title',
      blocks: [{ id: 'c1', type: 'checklist', items: [{ id: 'i1', label: 'One', status: 'todo' }] }],
    });
    assert.equal(init.ok, true);

    // Replace visual-briefs.json with a non-empty directory so renameSync(tmp, safeFile) fails inside persistToDisk
    rmSync(targetFile, { force: true });
    mkdirSync(targetFile, { recursive: true });
    writeFileSync(path.join(targetFile, 'blocker'), 'x');
    const failedChk = store.updateChecklistItem('b-persist', { blockId: 'c1', itemIndex: 0, itemId: 'i1', status: 'done' });
    assert.equal(failedChk.ok, false, 'must report failure when disk write fails');
    assert.equal(failedChk.code, 'PERSIST_FAILED');
    assert.equal(store.get('b-persist').blocks[0].items[0].status, 'todo', 'in-memory item must be rolled back to todo');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
