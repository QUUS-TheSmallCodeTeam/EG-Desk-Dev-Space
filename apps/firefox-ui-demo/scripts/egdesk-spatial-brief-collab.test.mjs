import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';

import {
  VISUAL_BRIEF_LIMITS,
  briefToMarkdown,
  normalizeBriefUserNotes,
  sanitizeBriefUserNoteText,
  summarizeBriefUserNotes,
  validateVisualBrief,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import {
  buildSpatialBriefChatPrompt,
  createSpatialBriefController,
  projectBriefToSpatialPlan,
} from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import {
  briefToMarkdown as exportBriefToMarkdown,
  briefToStandaloneHtml,
  createVisualBriefView,
} from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs';
import { createBriefMcpServer } from '../helper/egdesk-brief-mcp-core.mjs';

const HTML_NS = 'http://www.w3.org/1999/xhtml';

/**
 * Strict XSS-hardened DOM fake (forbids innerHTML / outerHTML / insertAdjacentHTML)
 * with focus tracking, propagation tracking, dataset, style, and query helpers.
 */
function createStrictCollabDom() {
  let activeElement = null;

  class FakeNode {
    constructor(tagName, namespaceURI = null) {
      this.tagName = String(tagName || 'div').toLowerCase();
      this.namespaceURI = namespaceURI;
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this._textContent = '';
      this.classList = {
        add: cls => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          set.add(cls);
          this.className = [...set].join(' ');
        },
        remove: cls => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          set.delete(cls);
          this.className = [...set].join(' ');
        },
        contains: cls => this.className.split(/\s+/).includes(cls),
      };
    }

    get innerHTML() { throw new Error('SECURITY VIOLATION: innerHTML read forbidden'); }
    set innerHTML(_) { throw new Error('SECURITY VIOLATION: innerHTML write forbidden'); }
    get outerHTML() { throw new Error('SECURITY VIOLATION: outerHTML read forbidden'); }
    set outerHTML(_) { throw new Error('SECURITY VIOLATION: outerHTML write forbidden'); }
    insertAdjacentHTML() { throw new Error('SECURITY VIOLATION: insertAdjacentHTML forbidden'); }

    get isConnected() {
      let curr = this;
      while (curr.parentNode) curr = curr.parentNode;
      return curr._isRoot === true;
    }

    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v)); }

    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._textContent = String(v);
      for (const c of this.children) c.parentNode = null;
      this.children = [];
    }

    focus() { activeElement = this; }
    blur() {
      if (activeElement === this) activeElement = null;
      this.dispatch('blur');
    }

    setAttribute(k, v) { this.attrs.set(String(k), String(v)); }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    removeAttribute(k) { this.attrs.delete(String(k)); }

    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._textContent = '';
      for (const n of nodes) this.appendChild(n);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    dispatch(type, event = {}) {
      let stopped = false;
      let prevented = false;
      const ev = {
        target: this,
        bubbles: true,
        preventDefault() { prevented = true; },
        stopPropagation() { stopped = true; },
        get defaultPrevented() { return prevented; },
        get propagationStopped() { return stopped; },
        ...event,
        type,
      };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
      if (ev.bubbles && !stopped && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
        this.parentNode.dispatchEvent(ev);
      }
      return ev;
    }

    dispatchEvent(event) {
      if (!event?.type) return false;
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
      if (event.bubbles && !event.propagationStopped && this.parentNode && typeof this.parentNode.dispatchEvent === 'function') {
        this.parentNode.dispatchEvent(event);
      }
      return true;
    }

    matchesSelector(sel) {
      if (sel.startsWith('.')) {
        return this.className.split(/\s+/).includes(sel.slice(1));
      }
      const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(sel);
      if (attrMatch) {
        const [, attrName, expected] = attrMatch;
        if (this.attrs.get(attrName) === expected) return true;
        if (attrName.startsWith('data-')) {
          const camel = attrName.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          return this.dataset[camel] === expected;
        }
        return false;
      }
      return this.tagName === sel.toLowerCase();
    }

    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const child of node.children) {
          if (child.matchesSelector(sel)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }

  const docListeners = new Map();
  const rootStage = new FakeNode('div', HTML_NS);
  rootStage._isRoot = true;
  const worldLayer = new FakeNode('div', HTML_NS);
  const edgeLayer = new FakeNode('div', HTML_NS);
  rootStage.appendChild(edgeLayer);
  rootStage.appendChild(worldLayer);

  const doc = {
    body: rootStage,
    get activeElement() { return activeElement; },
    createElement: tag => new FakeNode(tag, null),
    createElementNS: (ns, tag) => new FakeNode(tag, ns),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event = {}) {
      const ev = { preventDefault() {}, stopPropagation() {}, ...event, type };
      for (const fn of [...(docListeners.get(type) || [])]) fn(ev);
      return ev;
    },
  };

  return { doc, rootStage, worldLayer, edgeLayer, FakeNode };
}

function sampleCollabBrief(overrides = {}) {
  return {
    id: 'brief-collab-demo',
    title: 'Collaborative Architecture Review',
    subtitle: '2-way live thinking board between user and agent',
    displayMode: 'spatial-canvas',
    accent: 'primary',
    source: { agent: 'antigravity', label: 'Antigravity' },
    blocks: [
      {
        id: 'b-hero',
        type: 'hero',
        eyebrow: 'DESIGN REVIEW',
        headline: 'Live Co-Editing Spatial Brief',
        lead: 'Annotate any spatial card directly or add your own memo cards.',
      },
      {
        id: 'b-metrics',
        type: 'metrics',
        title: 'Key Budgets',
        items: [
          { label: 'Latency', value: '<40', unit: 'ms', tone: 'success' },
          { label: 'XSS Surface', value: '0', unit: 'html', tone: 'primary' },
        ],
      },
      {
        id: 'b-check',
        type: 'checklist',
        title: 'Decision Checklist',
        items: [
          { id: 'chk-1', label: 'Approve Option A', status: 'done' },
          { id: 'chk-2', label: 'Review edge cases', status: 'todo' },
        ],
      },
    ],
    steps: [
      { id: 's1', title: 'Overview', caption: 'Inspect hero', blockIds: ['b-hero'] },
      { id: 's2', title: 'Budgets', caption: 'Inspect metrics', blockIds: ['b-metrics'] },
      { id: 's3', title: 'Checklist', caption: 'Confirm decisions', blockIds: ['b-check'] },
    ],
    ...overrides,
  };
}

async function startEphemeralBriefServer(dataDir) {
  const store = createVisualBriefStore({ dataDir });
  const events = [];
  let port = 0;
  let handler = () => false;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (await handler(req, res, url)) return;
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  handler = createVisualBriefHttpHandler({
    store,
    port,
    broadcast: ev => events.push(ev),
    clientCount: () => 1,
  });

  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    store,
    events,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test('Schema userNotes: sanitizes raw HTML, enforces caps, preserves backward compatibility, and exports to markdown', () => {
  // Backward compatibility: brief without userNotes omits userNotes field completely
  const plainChecked = validateVisualBrief(sampleCollabBrief());
  assert.equal(plainChecked.ok, true);
  assert.equal(Object.hasOwn(plainChecked.brief, 'userNotes'), false);
  assert.deepEqual(summarizeBriefUserNotes(plainChecked.brief), { userNotes: [], userNotesCount: 0 });

  // Raw HTML/script/style tags are stripped cleanly while plain arrows/math survive
  const sanitized = sanitizeBriefUserNoteText(
    '<script>alert(1)</script><img src=x onerror=alert(2)>Check <b>p99 < 40ms</b> & A -> B<style>body{}</style>'
  );
  assert.equal(sanitized.includes('<script'), false);
  assert.equal(sanitized.includes('<img'), false);
  assert.equal(sanitized.includes('<b>'), false);
  assert.equal(sanitized.includes('<style'), false);
  assert.ok(sanitized.includes('Check p99 < 40ms & A -> B'));

  // Capped cleanly at maxUserNotes and maxUserNoteChars
  const manyNotes = Array.from({ length: VISUAL_BRIEF_LIMITS.maxUserNotes + 10 }, (_, i) => ({
    nodeId: `sb-brief-collab-demo-n-${i}`,
    blockIndex: i % 3,
    text: `Note ${i} ${'x'.repeat(VISUAL_BRIEF_LIMITS.maxUserNoteChars + 50)}`,
    updatedAt: 1700000000000 + i,
  }));
  const normalized = normalizeBriefUserNotes(manyNotes);
  assert.equal(normalized.length, VISUAL_BRIEF_LIMITS.maxUserNotes);
  assert.ok(normalized.every(n => n.text.length <= VISUAL_BRIEF_LIMITS.maxUserNoteChars));

  // Validated brief carries sanitized userNotes and includes them in markdown export
  const withNotes = validateVisualBrief(sampleCollabBrief({
    userNotes: [
      { nodeId: 'sb-brief-collab-demo-b-metrics', blockIndex: 1, text: '<em>Keep</em> latency < 40ms!' },
      { nodeId: 'sb-brief-collab-demo-b-hero', blockIndex: 0, text: '   ' }, // empty skipped
    ],
  }));
  assert.equal(withNotes.ok, true);
  assert.equal(withNotes.brief.userNotes.length, 1);
  assert.equal(withNotes.brief.userNotes[0].text, 'Keep latency < 40ms!');

  const md = briefToMarkdown(withNotes.brief);
  assert.ok(md.includes('## User Notes'));
  assert.ok(md.includes('Keep latency < 40ms!'));
});

test('Spatial Canvas atomic cards & inline note editing API: zero ERP [메모]/[연결] buttons, openNoteEditor -> Escape cancel -> Cmd/Ctrl+Enter save -> blur save -> zero propagation to canvas drag/Space-pan', () => {
  const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
  const savedNotes = [];
  const clickedNodes = [];
  let leakedKeydowns = 0;

  // Listen on parent container to verify typing/Space inside textarea never bubbles to canvas pan/shortcuts
  worldLayer.addEventListener('keydown', () => { leakedKeydowns += 1; });

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeClick: node => clickedNodes.push(node.nodeId),
    onNodeNoteSave: payload => savedNotes.push(payload),
  });

  const expanded = ctrl.expand(sampleCollabBrief({
    userNotes: [
      { nodeId: 'sb-brief-collab-demo-b-hero', blockIndex: 0, text: 'Initial hero note' },
    ],
  }), { originX: 80, originY: 80 });
  assert.equal(expanded.ok, true);

  const nodeEls = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  assert.equal(nodeEls.length, 3);

  // Every atomic content card has ZERO ERP [메모]/[연결] text buttons and mounts tactile .egd-brief-spatial-port (○)
  for (const nodeEl of nodeEls) {
    assert.equal(nodeEl.querySelector('.egd-brief-spatial-note-btn'), null, 'Atomic card must NOT render [메모] ERP text button');
    assert.equal(nodeEl.querySelector('.egd-brief-spatial-link-btn'), null, 'Atomic card must NOT render [연결] ERP text button');
    const port = nodeEl.querySelector('.egd-brief-spatial-port');
    assert.ok(port, 'Every spatial node must mount tactile .egd-brief-spatial-port');
    assert.equal(port.textContent, '○');
    assert.equal(port.getAttribute('data-spatial-action'), 'drag-connect');
    assert.equal(port.getAttribute('data-no-spatial-drag'), 'true');
  }

  // Existing user note renders cleanly at the bottom of the hero card
  const heroEl = nodeEls.find(el => el.dataset.blockId === 'b-hero');
  const existingNoteEl = heroEl.querySelector('.egd-brief-spatial-user-note');
  assert.ok(existingNoteEl);
  assert.ok(existingNoteEl.textContent.includes('Initial hero note'));

  // Metrics card has no user note initially (zero visual noise)
  const metricsEl = nodeEls.find(el => el.dataset.blockId === 'b-metrics');
  assert.equal(metricsEl.querySelector('.egd-brief-spatial-user-note'), null);

  // 1. Programmatic openNoteEditor on metrics node -> opens inline <textarea> without triggering onNodeClick
  const opened1 = ctrl.openNoteEditor(metricsEl.dataset.nodeId, 'brief-collab-demo');
  assert.ok(opened1);
  assert.equal(clickedNodes.length, 0);

  const editorTa1 = metricsEl.querySelector('textarea');
  assert.ok(editorTa1, 'openNoteEditor must open an inline <textarea>');
  assert.equal(doc.activeElement, editorTa1);

  // Space / regular keydown inside textarea must NOT propagate to canvas worldLayer
  editorTa1.value = 'Draft that will be cancelled';
  editorTa1.dispatch('keydown', { key: ' ', code: 'Space' });
  assert.equal(leakedKeydowns, 0, 'Space inside note textarea must not propagate to canvas pan');

  // Escape cancels cleanly without saving
  editorTa1.dispatch('keydown', { key: 'Escape' });
  assert.equal(metricsEl.querySelector('textarea'), null, 'Escape must close inline editor');
  assert.equal(savedNotes.length, 0, 'Escape must NOT call onNodeNoteSave');
  assert.equal(metricsEl.querySelector('.egd-brief-spatial-user-note'), null);

  // 2. Re-open and save via Ctrl/Cmd+Enter (with raw HTML stripped safely!)
  ctrl.openNoteEditor(metricsEl.dataset.nodeId, 'brief-collab-demo');
  const editorTa2 = metricsEl.querySelector('textarea');
  assert.ok(editorTa2);
  editorTa2.value = '<b>Check</b> p99 latency under load <img src=x onerror=alert(1)>';
  editorTa2.dispatch('keydown', { key: 'Enter', metaKey: true });

  assert.equal(metricsEl.querySelector('textarea'), null, 'Cmd+Enter must close editor');
  assert.equal(savedNotes.length, 1);
  assert.equal(savedNotes[0].briefId, 'brief-collab-demo');
  assert.equal(savedNotes[0].nodeId, 'sb-brief-collab-demo-b-metrics');
  assert.equal(savedNotes[0].blockIndex, 1);
  assert.equal(savedNotes[0].text, 'Check p99 latency under load');

  const renderedNote = metricsEl.querySelector('.egd-brief-spatial-user-note');
  assert.ok(renderedNote);
  assert.ok(renderedNote.textContent.includes('Check p99 latency under load'));
  assert.equal(metricsEl.dataset.hasNote, 'true');

  // 3. Clicking existing user-note box re-opens editor and saves via blur
  renderedNote.dispatch('click');
  const editorTa3 = metricsEl.querySelector('textarea');
  assert.equal(editorTa3.value, 'Check p99 latency under load');
  editorTa3.value = 'Updated via blur save';
  editorTa3.blur();

  assert.equal(metricsEl.querySelector('textarea'), null, 'blur must close editor');
  assert.equal(savedNotes.length, 2);
  assert.equal(savedNotes[1].text, 'Updated via blur save');
  assert.ok(metricsEl.querySelector('.egd-brief-spatial-user-note').textContent.includes('Updated via blur save'));

  // 4. Open editor on hero node and collapse() -> clean teardown with zero stale saves and zero orphans
  existingNoteEl.dispatch('click');
  const heroTa = heroEl.querySelector('textarea');
  assert.ok(heroTa);
  heroTa.value = 'Unsaved before collapse';
  ctrl.collapse('brief-collab-demo');
  assert.equal(savedNotes.length, 2, 'collapse teardown must not fire stale save');
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
});

test('Spatial Canvas minimal icon header (+) appends a draggable warm Post-it memo card immediately editable', () => {
  const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
  const addedCalls = [];
  const savedNotes = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onAddUserNote: payload => addedCalls.push(payload),
    onNodeNoteSave: payload => savedNotes.push(payload),
  });

  ctrl.expand(sampleCollabBrief(), { originX: 100, originY: 100 });

  const frameHead = worldLayer.querySelector('.egd-brief-spatial-frame-head');
  assert.ok(frameHead);
  const addNoteBtn = frameHead.querySelector('.egd-brief-spatial-add-note-btn');
  assert.ok(addNoteBtn, 'Header must include .egd-brief-spatial-add-note-btn');
  assert.equal(addNoteBtn.getAttribute('data-spatial-action'), 'add-note');
  assert.equal(addNoteBtn.textContent, '+');
  assert.equal(addNoteBtn.getAttribute('aria-label'), '새 사용자 메모 카드 추가');

  // Verify calm minimal icon controls in frame actions: ▶, +, ↺, ⤡ (ZERO [이어서 대화] ERP text button!)
  const actionsEl = frameHead.querySelector('.egd-brief-spatial-frame-actions');
  const actionButtons = actionsEl.querySelectorAll('button');
  assert.deepEqual(
    actionButtons.map(b => b.textContent),
    ['▶', '+', '↺', '⤡']
  );
  assert.equal(frameHead.querySelector('[data-spatial-action="continue-in-chat"]'), null, 'ZERO [이어서 대화] ERP text button in header');
  const tourBtn = frameHead.querySelector('[data-spatial-action="start-tour"]');
  assert.ok(tourBtn, 'Header must include minimal ▶ tour icon button');
  assert.equal(tourBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(tourBtn.getAttribute('data-no-spatial-drag'), 'true');

  // Clicking + fires onAddUserNote and immediately mounts an editable draggable Post-it callout card
  addNoteBtn.dispatch('click');
  assert.equal(addedCalls.length, 1);
  assert.equal(addedCalls[0].briefId, 'brief-collab-demo');
  assert.equal(addedCalls[0].block.type, 'callout');
  assert.equal(addedCalls[0].block.tone, 'tip');
  assert.equal(addedCalls[0].block.title, '내 메모');

  const nodeEls = worldLayer.querySelectorAll('.egd-brief-spatial-node');
  assert.equal(nodeEls.length, 4);
  const addedNodeEl = nodeEls.find(el => el.dataset.blockId === addedCalls[0].blockId);
  assert.ok(addedNodeEl);
  assert.equal(addedNodeEl.dataset.blockType, 'callout');
  assert.equal(addedNodeEl.dataset.tone, 'tip');
  assert.equal(addedNodeEl.getAttribute('data-user-note'), 'true', 'Post-it memo card sets data-user-note="true"');
  assert.equal(addedNodeEl.querySelector('[data-testid="spatial-node-title"]').textContent, '내 메모');

  // Immediately editable: inline <textarea> is already open and focused!
  const activeTa = addedNodeEl.querySelector('.egd-brief-spatial-note-input');
  assert.ok(activeTa, 'New user memo card must be editable immediately');
  assert.equal(doc.activeElement, activeTa);

  // Subtle delete button (×) renders ONLY on user-note-* cards, NEVER on agent-authored blocks!
  for (const el of nodeEls) {
    const rmBtn = el.querySelector('.egd-brief-spatial-remove-note-btn');
    if (el.dataset.blockId.startsWith('user-note-')) {
      assert.ok(rmBtn, 'user-note-* card must render .egd-brief-spatial-remove-note-btn');
      assert.equal(rmBtn.textContent, '×');
      assert.equal(rmBtn.getAttribute('aria-label'), '내 메모 삭제');
      assert.equal(rmBtn.getAttribute('data-spatial-action'), 'remove-note-card');
      assert.equal(rmBtn.getAttribute('data-no-spatial-drag'), 'true');
    } else {
      assert.equal(rmBtn, null, `Agent-authored block ${el.dataset.blockId} must NEVER render delete button`);
    }
  }

  // Type and commit with Ctrl+Enter
  activeTa.value = 'User brainstorming note on spatial board';
  activeTa.dispatch('keydown', { key: 'Enter', ctrlKey: true });
  assert.equal(savedNotes.length, 1);
  assert.equal(savedNotes[0].nodeId, addedNodeEl.dataset.nodeId);
  assert.equal(savedNotes[0].text, 'User brainstorming note on spatial board');

  // Verify the new user memo card is fully draggable and updates its coordinates live
  const origX = Number(addedNodeEl.dataset.x);
  const origY = Number(addedNodeEl.dataset.y);
  addedNodeEl.dispatch('pointerdown', { button: 0, clientX: 50, clientY: 50 });
  doc.dispatch('pointermove', { clientX: 190, clientY: 130 });
  doc.dispatch('pointerup', { clientX: 190, clientY: 130 });
  assert.equal(Number(addedNodeEl.dataset.x), origX + 140);
  assert.equal(Number(addedNodeEl.dataset.y), origY + 80);

  ctrl.clear();
});

test('POST /v1/brief/:id/note real loopback HTTP persistence + SSE + disk reload + MCP egdesk_brief_get returns userNotes & userNotesCount', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-sce-http-'));
  const srv = await startEphemeralBriefServer(tmpDir);

  try {
    // 1. Present a spatial brief with checklist
    const presentRes = await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleCollabBrief()),
    });
    assert.equal(presentRes.status, 201);

    // 2. Non-loopback origin rejected on /note
    const evilRes = await fetch(`${srv.origin}/v1/brief/brief-collab-demo/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ nodeId: 'sb-brief-collab-demo-b-hero', blockIndex: 0, text: 'blocked' }),
    });
    assert.equal(evilRes.status, 403);

    // 3. Persist inline user note via POST /v1/brief/:id/note (with raw HTML stripped)
    const noteRes = await fetch(`${srv.origin}/v1/brief/brief-collab-demo/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'chrome://browser' },
      body: JSON.stringify({
        nodeId: 'sb-brief-collab-demo-b-metrics',
        blockIndex: 1,
        text: '<script>bad()</script>Verify p99 stays under 40ms',
      }),
    });
    assert.equal(noteRes.status, 200);
    const noteJson = await noteRes.json();
    assert.equal(noteJson.ok, true);
    assert.equal(noteJson.userNotesCount, 1);
    assert.equal(noteJson.userNotes[0].nodeId, 'sb-brief-collab-demo-b-metrics');
    assert.equal(noteJson.userNotes[0].blockIndex, 1);
    assert.equal(noteJson.userNotes[0].text, 'Verify p99 stays under 40ms');
    assert.equal(noteJson.decisionSummary.checkedCount, 1);
    assert.equal(srv.events.at(-1).type, 'brief.note.updated');
    assert.equal(srv.events.at(-1).action, 'upsert-note');

    // 4. Append a new user memo card via POST /v1/brief/:id/note on the exact same Brief ID
    const cardRes = await fetch(`${srv.origin}/v1/brief/brief-collab-demo/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'chrome://browser' },
      body: JSON.stringify({
        action: 'add-card',
        title: '내 메모',
        body: 'Next sprint follow-up: check dark mode contrast',
      }),
    });
    assert.equal(cardRes.status, 200);
    const cardJson = await cardRes.json();
    assert.equal(cardJson.ok, true);
    assert.equal(cardJson.brief.id, 'brief-collab-demo');
    assert.equal(cardJson.brief.blocks.length, 4);
    assert.equal(cardJson.block.type, 'callout');
    assert.equal(cardJson.block.tone, 'tip');
    assert.equal(cardJson.block.title, '내 메모');
    assert.equal(cardJson.block.body, 'Next sprint follow-up: check dark mode contrast');
    assert.equal(srv.events.at(-1).type, 'brief.note.updated');
    assert.equal(srv.events.at(-1).action, 'add-card');

    // 5. MCP egdesk_brief_get surfaces userNotes + userNotesCount right next to decisionSummary!
    const mcp = createBriefMcpServer({ baseUrl: srv.origin });
    const getRes = await mcp.callTool('egdesk_brief_get', { id: 'brief-collab-demo' });
    assert.equal(getRes.isError, undefined);
    const getData = JSON.parse(getRes.content[0].text);
    assert.equal(getData.ok, true);
    assert.equal(getData.decisionSummary.checkedCount, 1);
    assert.equal(getData.decisionSummary.totalCount, 2);
    assert.equal(getData.userNotesCount, 1);
    assert.equal(getData.userNotes.length, 1);
    assert.equal(getData.userNotes[0].text, 'Verify p99 stays under 40ms');
    assert.equal(getData.brief.blocks.length, 4);

    // Also works for latest (omitted id)
    const latestRes = await mcp.callTool('egdesk_brief_get', {});
    assert.equal(latestRes.isError, undefined);
    const latestData = JSON.parse(latestRes.content[0].text);
    assert.equal(latestData.userNotesCount, 1);
    assert.equal(latestData.userNotes[0].text, 'Verify p99 stays under 40ms');

    // 6. Reload store from disk to verify persistence survived across restarts
    const reloadedStore = createVisualBriefStore({ dataDir: tmpDir });
    const reloadedBrief = reloadedStore.get('brief-collab-demo');
    assert.ok(reloadedBrief);
    assert.equal(reloadedBrief.blocks.length, 4);
    assert.equal(reloadedBrief.userNotes.length, 1);
    assert.equal(reloadedBrief.userNotes[0].text, 'Verify p99 stays under 40ms');

    // 7. Clearing a note with empty string removes it cleanly
    const clearRes = await fetch(`${srv.origin}/v1/brief/brief-collab-demo/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeId: 'sb-brief-collab-demo-b-metrics',
        blockIndex: 1,
        text: '',
      }),
    });
    assert.equal(clearRes.status, 200);
    const clearJson = await clearRes.json();
    assert.equal(clearJson.userNotesCount, 0);
    assert.deepEqual(clearJson.userNotes, []);

    // 8. POST /v1/brief/:id/note (action: 'remove-card') refuses agent-authored blocks with 400 PROTECTED_BLOCK
    const refuseAgentRes = await fetch(`${srv.origin}/v1/brief/brief-collab-demo/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'chrome://browser' },
      body: JSON.stringify({
        action: 'remove-card',
        blockId: 'b-hero',
      }),
    });
    assert.equal(refuseAgentRes.status, 400);
    const refuseAgentJson = await refuseAgentRes.json();
    assert.equal(refuseAgentJson.ok, false);
    assert.equal(refuseAgentJson.code, 'PROTECTED_BLOCK');
    assert.equal(srv.store.get('brief-collab-demo').blocks.length, 4, 'Agent block must remain intact');

    // 9. POST /v1/brief/:id/note (action: 'remove-card') deletes user-note-* card, broadcasts SSE, and persists to disk!
    const removeCardRes = await fetch(`${srv.origin}/v1/brief/brief-collab-demo/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'chrome://browser' },
      body: JSON.stringify({
        action: 'remove-card',
        blockId: cardJson.block.id,
      }),
    });
    assert.equal(removeCardRes.status, 200);
    const removeCardJson = await removeCardRes.json();
    assert.equal(removeCardJson.ok, true);
    assert.equal(removeCardJson.removedBlockId, cardJson.block.id);
    assert.equal(removeCardJson.brief.blocks.length, 3);
    assert.equal(srv.events.at(-1).type, 'brief.note.updated');
    assert.equal(srv.events.at(-1).action, 'remove-card');
    assert.equal(srv.events.at(-1).blockId, cardJson.block.id);

    const reloadedAfterDelete = createVisualBriefStore({ dataDir: tmpDir });
    const briefAfterDelete = reloadedAfterDelete.get('brief-collab-demo');
    assert.equal(briefAfterDelete.blocks.length, 3, 'Deletion persists cleanly to disk');
    assert.equal(briefAfterDelete.blocks.some(b => b.id === cardJson.block.id), false);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Unified 2-way sync: Mode A Shell renders saved userNotes in matching sections and Host saveSpatialNodeNote / addSpatialUserNoteCard sync both Shell & Spatial Canvas (online + offline fallback)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-sce-sync-'));
  const srv = await startEphemeralBriefServer(tmpDir);

  try {
    // Seed brief on live loopback bridge
    await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleCollabBrief()),
    });

    const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
    const dockTabs = new Map();
    const fakeDock = {
      mountCustomTab({ id, node, label, onRemove }) {
        dockTabs.set(id, { id, node, label, onRemove });
        return true;
      },
      isPinned: id => dockTabs.has(id),
      selectTab: () => {},
      refreshTabLabel: (id, label) => {
        if (dockTabs.has(id)) dockTabs.get(id).label = label;
      },
      removeTab: id => {
        const entry = dockTabs.get(id);
        dockTabs.delete(id);
        entry?.onRemove?.();
      },
      setCollapsed: () => {},
    };

    const fetchJson = async (pathname, { method = 'GET', body = null } = {}) => {
      const res = await fetch(`${srv.origin}${pathname}`, {
        method,
        headers: body !== null ? { 'Content-Type': 'application/json', Origin: 'chrome://browser' } : { Origin: 'chrome://browser' },
        body: body !== null ? JSON.stringify(body) : undefined,
      });
      return res.json();
    };

    let host = null;
    const spatialCtrl = createSpatialBriefController({
      doc,
      worldLayer,
      edgeLayer,
      onCollapseToShell: id => host.collapseFromSpatialCanvas(id),
      onNodeNoteSave: payload => { void host.saveSpatialNodeNote(payload.briefId, payload); },
      onAddUserNote: payload => { void host.addSpatialUserNoteCard(payload.briefId, payload); },
      onRemoveUserNoteCard: payload => { void host.removeSpatialUserNoteCard(payload.briefId, payload.blockId); },
    });

    host = createVisualBriefHost({
      document: doc,
      getSideDock: () => fakeDock,
      fetchJson,
      onSpatialExpand: (brief, ctx) => {
        if (ctx?.isUpdate) {
          spatialCtrl.update(brief, {
            originX: 60,
            originY: 60,
            ...(ctx?.autoEditNodeId ? { autoEditNodeId: ctx.autoEditNodeId } : {}),
          });
        } else {
          spatialCtrl.expand(brief, { originX: 60, originY: 60 });
        }
      },
      onSpatialCollapse: briefId => spatialCtrl.collapse(briefId),
      onSpatialHighlightNode: (briefId, blockIndex) => spatialCtrl.highlightNode(blockIndex, briefId),
    });

    // Present spatial brief -> both Side-Dock Shell and Spatial Canvas mount
    const pres = host.presentBrief(sampleCollabBrief());
    assert.equal(pres.ok, true);
    assert.equal(pres.spatialExpanded, true);

    // 1. Online saveSpatialNodeNote persists to loopback HTTP and refreshes BOTH Shell and Spatial Canvas!
    const saveRes = await host.saveSpatialNodeNote('brief-collab-demo', {
      nodeId: 'sb-brief-collab-demo-b-metrics',
      blockIndex: 1,
      blockId: 'b-metrics',
      text: 'Synced between Mode A Shell and Mode B Canvas',
    });
    assert.equal(saveRes.ok, true);
    assert.equal(saveRes.persisted, true);
    assert.equal(saveRes.userNotesCount, 1);

    // Verify Mode A Side-Dock Shell displays the saved userNote inside the matching metrics section!
    const shellEl = dockTabs.get('visual-brief').node;
    const metricsSection = shellEl.querySelectorAll('.egd-vbrief-block').find(s => s.dataset.briefBlockId === 'b-metrics');
    assert.ok(metricsSection);
    const shellNoteEl = metricsSection.querySelector('.egd-vbrief-user-note');
    assert.ok(shellNoteEl, 'Mode A Shell must render saved userNote inside matching section');
    assert.ok(shellNoteEl.textContent.includes('Synced between Mode A Shell and Mode B Canvas'));

    // Verify Mode B Spatial Canvas displays the exact same note on the metrics node!
    const canvasMetricsNode = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'b-metrics');
    assert.ok(canvasMetricsNode);
    const canvasNoteEl = canvasMetricsNode.querySelector('.egd-brief-spatial-user-note');
    assert.ok(canvasNoteEl);
    assert.ok(canvasNoteEl.textContent.includes('Synced between Mode A Shell and Mode B Canvas'));

    // 2. Drag hero node, then call addSpatialUserNoteCard -> new card appears in BOTH Shell & Canvas AND preserves drag!
    const canvasHeroNode = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'b-hero');
    const heroOrigX = Number(canvasHeroNode.dataset.x);
    canvasHeroNode.dispatch('pointerdown', { button: 0, clientX: 10, clientY: 10 });
    doc.dispatch('pointermove', { clientX: 130, clientY: 10 });
    doc.dispatch('pointerup', { clientX: 130, clientY: 10 });
    assert.equal(Number(canvasHeroNode.dataset.x), heroOrigX + 120);

    const addCardRes = await host.addSpatialUserNoteCard('brief-collab-demo', {
      title: '내 메모',
      body: 'Added from spatial board header',
    });
    assert.equal(addCardRes.ok, true);
    assert.equal(addCardRes.persisted, true);
    assert.equal(worldLayer.querySelectorAll('.egd-brief-spatial-node').length, 4);
    assert.equal(shellEl.querySelectorAll('.egd-vbrief-block').length, 4);
    const heroAfterAdd = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'b-hero');
    assert.equal(Number(heroAfterAdd.dataset.x), heroOrigX + 120, 'Adding user memo card must preserve dragged coordinates');

    // Newly added user-note-* card opens & focuses inline note editor immediately!
    const addedUserNode = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === addCardRes.block.id);
    assert.ok(addedUserNode);
    const instantInput = addedUserNode.querySelector('.egd-brief-spatial-note-input');
    assert.ok(instantInput, 'host.addSpatialUserNoteCard immediately opens .egd-brief-spatial-note-input');
    assert.equal(doc.activeElement, instantInput, 'Inline note editor receives focus immediately');

    // Non-user-note agent cards NEVER show delete button; removeSpatialUserNoteCard refuses agent blocks!
    assert.equal(heroAfterAdd.querySelector('.egd-brief-spatial-remove-note-btn'), null);
    const refusedHostDelete = await host.removeSpatialUserNoteCard('brief-collab-demo', 'b-hero');
    assert.equal(refusedHostDelete.ok, false);
    assert.equal(refusedHostDelete.code, 'PROTECTED_BLOCK');
    assert.equal(spatialCtrl.removeUserNoteCard('brief-collab-demo', 'b-hero').ok, false);

    // Clicking × on the user-note-* card removes it from Canvas + Shell + Bridge!
    const removeBtn = addedUserNode.querySelector('.egd-brief-spatial-remove-note-btn');
    assert.ok(removeBtn, 'user-note-* card renders subtle × delete button');
    assert.equal(removeBtn.getAttribute('aria-label'), '내 메모 삭제');
    assert.equal(removeBtn.getAttribute('data-spatial-action'), 'remove-note-card');
    removeBtn.dispatch('click');
    await new Promise(resolve => setTimeout(resolve, 25));

    assert.equal(worldLayer.querySelectorAll('.egd-brief-spatial-node').length, 3, 'Canvas removes deleted user-note-* card');
    assert.equal(shellEl.querySelectorAll('.egd-vbrief-block').length, 3, 'Shell removes deleted user-note-* card');
    assert.equal(srv.store.get('brief-collab-demo').blocks.length, 3, 'Bridge store persists user-note-* card removal');
    assert.equal(srv.events.at(-1).type, 'brief.note.updated');
    assert.equal(srv.events.at(-1).action, 'remove-card');

    // 3. Offline fallback: host without fetchJson updates local state & syncs both Shell and Spatial Canvas!
    const offlineDom = createStrictCollabDom();
    const offlineTabs = new Map();
    const offlineDock = {
      mountCustomTab({ id, node, label, onRemove }) { offlineTabs.set(id, { id, node, label, onRemove }); return true; },
      isPinned: id => offlineTabs.has(id),
      selectTab: () => {},
      refreshTabLabel: () => {},
      removeTab: id => offlineTabs.delete(id),
      setCollapsed: () => {},
    };
    const offlineSpatial = createSpatialBriefController({
      doc: offlineDom.doc,
      worldLayer: offlineDom.worldLayer,
      edgeLayer: offlineDom.edgeLayer,
    });
    const offlineHost = createVisualBriefHost({
      document: offlineDom.doc,
      getSideDock: () => offlineDock,
      fetchJson: async () => { throw new Error('offline'); },
      onSpatialExpand: (brief, ctx) => {
        if (ctx?.isUpdate) offlineSpatial.update(brief);
        else offlineSpatial.expand(brief);
      },
      onSpatialCollapse: id => offlineSpatial.collapse(id),
    });
    offlineHost.presentBrief(sampleCollabBrief({ id: 'brief-offline-collab' }));

    const offNoteRes = await offlineHost.saveSpatialNodeNote('brief-offline-collab', {
      nodeId: 'sb-brief-offline-collab-b-check',
      blockIndex: 2,
      text: 'Offline local note still syncs',
    });
    assert.equal(offNoteRes.ok, true);
    assert.equal(offNoteRes.persisted, false);
    const offShellNote = offlineTabs.get('visual-brief').node.querySelector('.egd-vbrief-user-note');
    assert.ok(offShellNote);
    assert.ok(offShellNote.textContent.includes('Offline local note still syncs'));
    const offCanvasNote = offlineDom.worldLayer.querySelector('.egd-brief-spatial-user-note');
    assert.ok(offCanvasNote);
    assert.ok(offCanvasNote.textContent.includes('Offline local note still syncs'));

    const offCardRes = await offlineHost.addSpatialUserNoteCard('brief-offline-collab', {
      title: '내 메모',
      body: 'Offline memo card',
    });
    assert.equal(offCardRes.ok, true);
    assert.equal(offCardRes.persisted, false);
    assert.equal(offlineDom.worldLayer.querySelectorAll('.egd-brief-spatial-node').length, 4);

    // Direct standalone Renderer check for Mode A Shell userNotes rendering
    const standaloneView = createVisualBriefView({
      document: offlineDom.doc,
      hostMode: 'side-dock',
      brief: sampleCollabBrief({
        userNotes: [
          { nodeId: 'sb-brief-collab-demo-b-hero', blockIndex: 0, text: 'Standalone shell note' },
        ],
      }),
    });
    const standaloneHero = standaloneView.element.querySelector('[data-brief-block-id="b-hero"]');
    assert.ok(standaloneHero.querySelector('.egd-vbrief-user-note').textContent.includes('Standalone shell note'));
    standaloneView.destroy();

    host.dispose();
    offlineHost.dispose();
    assert.equal(worldLayer.children.length, 0);
    assert.equal(edgeLayer.children.length, 0);
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Instant focus guard: safe when worldLayer/nodeEl is detached or headless focus() throws', () => {
  const { doc, FakeNode } = createStrictCollabDom();
  const detachedWorld = new FakeNode('div', HTML_NS);
  const detachedEdges = new FakeNode('div', HTML_NS);
  // detachedWorld is NOT appended to rootStage -> isConnected === false!

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer: detachedWorld,
    edgeLayer: detachedEdges,
  });
  ctrl.expand(sampleCollabBrief());
  const addRes = ctrl.addUserNoteCard('brief-collab-demo');
  assert.equal(addRes.ok, true);
  assert.equal(detachedWorld.querySelector('.egd-brief-spatial-note-input'), null, 'Does not open/focus inline editor on detached nodeEl');
  ctrl.clear();

  // Connected DOM where focus() throws in headless environment -> still opens editor cleanly without throwing
  const connected = createStrictCollabDom();
  const origCreateElNS = connected.doc.createElementNS.bind(connected.doc);
  connected.doc.createElementNS = (ns, tag) => {
    const node = origCreateElNS(ns, tag);
    if (String(tag).toLowerCase() === 'textarea') {
      node.focus = () => { throw new Error('headless focus unsupported'); };
    }
    return node;
  };
  const ctrlHeadless = createSpatialBriefController({
    doc: connected.doc,
    worldLayer: connected.worldLayer,
    edgeLayer: connected.edgeLayer,
  });
  ctrlHeadless.expand(sampleCollabBrief());
  const resHeadless = ctrlHeadless.addUserNoteCard('brief-collab-demo');
  assert.equal(resHeadless.ok, true);
  assert.ok(connected.worldLayer.querySelector('.egd-brief-spatial-note-input'), 'Opens inline editor safely even if focus() throws');
  ctrlHeadless.clear();
});

test('R11 Zero visual redundancy: saving note on user-note-1 replaces "새 메모" in block.body, hides duplicate note box in Mode A & Mode B, persists for MCP egdesk_brief_get, while agent cards still render user-note boxes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-sce-r11-'));
  const srv = await startEphemeralBriefServer(tmpDir);

  try {
    await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleCollabBrief({ id: 'brief-r11-demo' })),
    });

    const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
    const dockTabs = new Map();
    const fakeDock = {
      mountCustomTab({ id, node, label, onRemove }) {
        dockTabs.set(id, { id, node, label, onRemove });
        return true;
      },
      isPinned: id => dockTabs.has(id),
      selectTab: () => {},
      refreshTabLabel: () => {},
      removeTab: id => dockTabs.delete(id),
      setCollapsed: () => {},
    };

    const fetchJson = async (pathname, { method = 'GET', body = null } = {}) => {
      const res = await fetch(`${srv.origin}${pathname}`, {
        method,
        headers: body !== null ? { 'Content-Type': 'application/json', Origin: 'chrome://browser' } : { Origin: 'chrome://browser' },
        body: body !== null ? JSON.stringify(body) : undefined,
      });
      return res.json();
    };

    let host = null;
    const spatialCtrl = createSpatialBriefController({
      doc,
      worldLayer,
      edgeLayer,
      onNodeNoteSave: payload => { void host.saveSpatialNodeNote(payload.briefId, payload); },
      onAddUserNote: payload => { void host.addSpatialUserNoteCard(payload.briefId, payload); },
    });

    host = createVisualBriefHost({
      document: doc,
      getSideDock: () => fakeDock,
      fetchJson,
      onSpatialExpand: (brief, ctx) => {
        if (ctx?.isUpdate) {
          spatialCtrl.update(brief, {
            originX: 60,
            originY: 60,
            ...(ctx?.autoEditNodeId ? { autoEditNodeId: ctx.autoEditNodeId } : {}),
          });
        } else {
          spatialCtrl.expand(brief, { originX: 60, originY: 60 });
        }
      },
      onSpatialCollapse: id => spatialCtrl.collapse(id),
    });

    host.presentBrief(sampleCollabBrief({ id: 'brief-r11-demo' }));

    // 1. Add user-note-1 card with default '새 메모' placeholder via Host + Bridge
    const addRes = await host.addSpatialUserNoteCard('brief-r11-demo');
    assert.equal(addRes.ok, true);
    assert.equal(addRes.block.id, 'user-note-1');
    assert.equal(addRes.block.body, '새 메모');

    // 2. Type note text into the open inline editor and commit via Cmd+Enter
    const noteText = '오후 5시 15분 라이브 반영 전 최종 확인';
    const addedNodeBefore = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'user-note-1');
    assert.ok(addedNodeBefore);
    const inputEl = addedNodeBefore.querySelector('.egd-brief-spatial-note-input');
    assert.ok(inputEl);
    inputEl.value = noteText;
    inputEl.dispatch('keydown', { key: 'Enter', metaKey: true });

    // Immediate optimistic DOM update on Spatial Canvas: body replaced, zero '새 메모', zero duplicate .egd-brief-spatial-user-note
    assert.equal(addedNodeBefore.querySelector('.egd-brief-spatial-node-summary').textContent, noteText);
    assert.equal(addedNodeBefore.querySelector('.egd-brief-spatial-user-note'), null);
    assert.equal(addedNodeBefore.textContent.includes('새 메모'), false);

    // Wait for async HTTP persistence + in-place refresh
    await new Promise(resolve => setTimeout(resolve, 35));

    // Verify Store + Disk + MCP egdesk_brief_get all have updated block.body AND persisted userNotes!
    const storedBrief = srv.store.get('brief-r11-demo');
    const storedUserNoteBlock = storedBrief.blocks.find(b => b.id === 'user-note-1');
    assert.equal(storedUserNoteBlock.body, noteText);
    assert.equal(storedBrief.userNotes.length, 1);
    assert.equal(storedBrief.userNotes[0].text, noteText);

    const mcp = createBriefMcpServer({ baseUrl: srv.origin });
    const mcpRes = await mcp.callTool('egdesk_brief_get', { id: 'brief-r11-demo' });
    const mcpData = JSON.parse(mcpRes.content[0].text);
    assert.equal(mcpData.userNotesCount, 1);
    assert.equal(mcpData.userNotes[0].text, noteText);
    assert.equal(mcpData.brief.blocks.find(b => b.id === 'user-note-1').body, noteText);

    // Verify Mode B Spatial Canvas after roundtrip refresh: single clean body, ZERO duplicate user-note box, ZERO '새 메모'
    const canvasUserNoteNode = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'user-note-1');
    assert.ok(canvasUserNoteNode);
    assert.equal(canvasUserNoteNode.querySelector('.egd-brief-spatial-node-summary').textContent, noteText);
    assert.equal(canvasUserNoteNode.querySelector('.egd-brief-spatial-user-note'), null);
    assert.equal(canvasUserNoteNode.textContent.includes('새 메모'), false);
    assert.equal(canvasUserNoteNode.getAttribute('data-has-note'), 'true');
    assert.equal(canvasUserNoteNode.getAttribute('data-user-note'), 'true');

    // Verify Mode A Side-Dock Shell: single clean callout body, ZERO duplicate .egd-vbrief-user-note, ZERO '새 메모'
    const shellEl = dockTabs.get('visual-brief').node;
    const shellUserNoteBlock = shellEl.querySelectorAll('.egd-vbrief-block').find(b => b.dataset.briefBlockId === 'user-note-1');
    assert.ok(shellUserNoteBlock);
    assert.equal(shellUserNoteBlock.querySelector('.egd-vbrief-callout-body').textContent, noteText);
    assert.equal(shellUserNoteBlock.querySelector('.egd-vbrief-user-note'), null);
    assert.equal(shellUserNoteBlock.textContent.includes('새 메모'), false);

    // 3. Saving a note on an agent card (b-hero) STILL renders .egd-brief-spatial-user-note & .egd-vbrief-user-note cleanly!
    const heroNoteText = '히어로 카드 검토 메모';
    const heroSaveRes = await host.saveSpatialNodeNote('brief-r11-demo', {
      nodeId: 'sb-brief-r11-demo-b-hero',
      blockIndex: 0,
      blockId: 'b-hero',
      text: heroNoteText,
    });
    assert.equal(heroSaveRes.ok, true);
    assert.equal(heroSaveRes.userNotesCount, 2);

    const canvasHeroNode = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'b-hero');
    const canvasHeroNote = canvasHeroNode.querySelector('.egd-brief-spatial-user-note');
    assert.ok(canvasHeroNote, 'Agent hero card MUST still render .egd-brief-spatial-user-note');
    assert.ok(canvasHeroNote.textContent.includes(heroNoteText));

    const shellHeroBlock = shellEl.querySelectorAll('.egd-vbrief-block').find(b => b.dataset.briefBlockId === 'b-hero');
    const shellHeroNote = shellHeroBlock.querySelector('.egd-vbrief-user-note');
    assert.ok(shellHeroNote, 'Agent hero block MUST still render .egd-vbrief-user-note in Mode A Shell');
    assert.ok(shellHeroNote.textContent.includes(heroNoteText));

    // 4. Offline fallback also replaces '새 메모' in block.body and avoids duplicate note boxes
    const offlineDom = createStrictCollabDom();
    const offlineTabs = new Map();
    const offlineDock = {
      mountCustomTab({ id, node, label, onRemove }) { offlineTabs.set(id, { id, node, label, onRemove }); return true; },
      isPinned: id => offlineTabs.has(id),
      selectTab: () => {},
      refreshTabLabel: () => {},
      removeTab: id => offlineTabs.delete(id),
      setCollapsed: () => {},
    };
    const offlineSpatial = createSpatialBriefController({
      doc: offlineDom.doc,
      worldLayer: offlineDom.worldLayer,
      edgeLayer: offlineDom.edgeLayer,
    });
    const offlineHost = createVisualBriefHost({
      document: offlineDom.doc,
      getSideDock: () => offlineDock,
      fetchJson: async () => { throw new Error('offline'); },
      onSpatialExpand: (brief, ctx) => {
        if (ctx?.isUpdate) offlineSpatial.update(brief);
        else offlineSpatial.expand(brief);
      },
      onSpatialCollapse: id => offlineSpatial.collapse(id),
    });
    offlineHost.presentBrief(sampleCollabBrief({ id: 'brief-r11-offline' }));
    const offAdd = await offlineHost.addSpatialUserNoteCard('brief-r11-offline');
    assert.equal(offAdd.ok, true);
    assert.equal(offAdd.block.body, '새 메모');

    const offSave = await offlineHost.saveSpatialNodeNote('brief-r11-offline', {
      nodeId: offAdd.nodeId,
      blockIndex: offAdd.blockIndex,
      blockId: offAdd.block.id,
      text: '오프라인 사용자 메모 교체 완료',
    });
    assert.equal(offSave.ok, true);
    assert.equal(offSave.persisted, false);
    assert.equal(offSave.brief.blocks.find(b => b.id === 'user-note-1').body, '오프라인 사용자 메모 교체 완료');
    assert.equal(offSave.userNotesCount, 1);

    const offCanvasNode = offlineDom.worldLayer.querySelectorAll('.egd-brief-spatial-node').find(n => n.dataset.blockId === 'user-note-1');
    assert.equal(offCanvasNode.querySelector('.egd-brief-spatial-node-summary').textContent, '오프라인 사용자 메모 교체 완료');
    assert.equal(offCanvasNode.querySelector('.egd-brief-spatial-user-note'), null);
    assert.equal(offCanvasNode.textContent.includes('새 메모'), false);

    const offShellBlock = offlineTabs.get('visual-brief').node.querySelectorAll('.egd-vbrief-block').find(b => b.dataset.briefBlockId === 'user-note-1');
    assert.equal(offShellBlock.querySelector('.egd-vbrief-callout-body').textContent, '오프라인 사용자 메모 교체 완료');
    assert.equal(offShellBlock.querySelector('.egd-vbrief-user-note'), null);

    host.dispose();
    offlineHost.dispose();
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('End-to-end export parity: Spatial Brief with agent-card user note + user-added 내 메모 (user-note-1) exports clean XSS-safe HTML and Markdown with zero duplicates and zero [object Object]', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eg-sce-e2e-export-'));
  const srv = await startEphemeralBriefServer(tmpDir);

  try {
    await fetch(`${srv.origin}/v1/brief/present`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleCollabBrief({ id: 'brief-e2e-export' })),
    });

    const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
    const dockTabs = new Map();
    const fakeDock = {
      mountCustomTab({ id, node, label, onRemove }) {
        dockTabs.set(id, { id, node, label, onRemove });
        return true;
      },
      isPinned: id => dockTabs.has(id),
      selectTab: () => {},
      refreshTabLabel: () => {},
      removeTab: id => dockTabs.delete(id),
      setCollapsed: () => {},
    };
    const fetchJson = async (pathname, { method = 'GET', body = null } = {}) => {
      const res = await fetch(`${srv.origin}${pathname}`, {
        method,
        headers: body !== null ? { 'Content-Type': 'application/json', Origin: 'chrome://browser' } : { Origin: 'chrome://browser' },
        body: body !== null ? JSON.stringify(body) : undefined,
      });
      return res.json();
    };

    let host = null;
    const spatialCtrl = createSpatialBriefController({
      doc,
      worldLayer,
      edgeLayer,
      onNodeNoteSave: payload => { void host.saveSpatialNodeNote(payload.briefId, payload); },
      onAddUserNote: payload => { void host.addSpatialUserNoteCard(payload.briefId, payload); },
    });
    host = createVisualBriefHost({
      document: doc,
      getSideDock: () => fakeDock,
      fetchJson,
      onSpatialExpand: (brief, ctx) => {
        if (ctx?.isUpdate) spatialCtrl.update(brief, { originX: 60, originY: 60 });
        else spatialCtrl.expand(brief, { originX: 60, originY: 60 });
      },
      onSpatialCollapse: id => spatialCtrl.collapse(id),
    });

    host.presentBrief(sampleCollabBrief({ id: 'brief-e2e-export' }));

    // 1. Save an agent-card user note (with XSS payload + HTML entities) on b-metrics
    const agentNoteRaw = '<script>alert("agent")</script><img src=x onerror=alert(1)>에이전트 카드 확인: p99 < 40ms & 다크모드 OK';
    const agentNoteClean = '에이전트 카드 확인: p99 < 40ms & 다크모드 OK';
    const agentNoteEscaped = '에이전트 카드 확인: p99 &lt; 40ms &amp; 다크모드 OK';
    const agentSave = await host.saveSpatialNodeNote('brief-e2e-export', {
      nodeId: 'sb-brief-e2e-export-b-metrics',
      blockIndex: 1,
      blockId: 'b-metrics',
      text: agentNoteRaw,
    });
    assert.equal(agentSave.ok, true);
    assert.equal(agentSave.persisted, true);

    // 2. Add a user-added 내 메모 card (user-note-1) and save a note with XSS payload + HTML entities
    const addRes = await host.addSpatialUserNoteCard('brief-e2e-export');
    assert.equal(addRes.ok, true);
    assert.equal(addRes.block.id, 'user-note-1');
    assert.equal(addRes.block.title, '내 메모');
    assert.equal(addRes.block.body, '새 메모');

    const userCardNoteRaw = '<script>alert("card")</script><img src=x onerror=alert(2)>내 메모 확인: A < B & 배포 완료';
    const userCardNoteClean = '내 메모 확인: A < B & 배포 완료';
    const userCardNoteEscaped = '내 메모 확인: A &lt; B &amp; 배포 완료';
    const userCardSave = await host.saveSpatialNodeNote('brief-e2e-export', {
      nodeId: addRes.nodeId,
      blockIndex: addRes.blockIndex,
      blockId: 'user-note-1',
      text: userCardNoteRaw,
    });
    assert.equal(userCardSave.ok, true);
    assert.equal(userCardSave.persisted, true);
    assert.equal(userCardSave.userNotesCount, 2);

    // 3. Export persisted live brief via briefToStandaloneHtml() & briefToMarkdown()
    const persistedBrief = srv.store.get('brief-e2e-export');
    assert.ok(persistedBrief);
    assert.equal(persistedBrief.blocks.find(b => b.id === 'user-note-1').body, userCardNoteClean);

    const html = briefToStandaloneHtml(persistedBrief);
    assert.equal(/<script\b/i.test(html), false, 'Standalone HTML must contain zero <script> tags');
    assert.equal(/<img\b/i.test(html), false, 'Standalone HTML must contain zero raw <img> tags');
    assert.equal(/onerror=/i.test(html), false, 'Standalone HTML must contain zero onerror= attributes');
    assert.equal(html.includes('[object Object]'), false, 'Standalone HTML must contain zero [object Object]');
    assert.equal(html.includes('새 메모'), false, 'Standalone HTML must contain zero stale "새 메모"');
    assert.equal(html.split(agentNoteEscaped).length - 1, 1, 'Agent-card user note must appear exactly once in HTML');
    assert.equal(html.split(userCardNoteEscaped).length - 1, 1, 'user-note-1 text must appear exactly once in HTML');

    const md = exportBriefToMarkdown(persistedBrief);
    assert.equal(/<script\b/i.test(md), false, 'Markdown must contain zero <script> tags');
    assert.equal(/<img\b/i.test(md), false, 'Markdown must contain zero raw <img> tags');
    assert.equal(/onerror=/i.test(md), false, 'Markdown must contain zero onerror= attributes');
    assert.equal(md.includes('[object Object]'), false, 'Markdown must contain zero [object Object]');
    assert.equal(md.includes('새 메모'), false, 'Markdown must contain zero stale "새 메모"');
    assert.ok(md.includes('## User Notes'), 'Markdown must include ## User Notes for agent-card note');
    assert.equal(md.split(agentNoteClean).length - 1, 1, 'Agent-card user note must appear exactly once in Markdown');
    assert.equal(md.split(userCardNoteClean).length - 1, 1, 'user-note-1 text must appear exactly once in Markdown');

    // 4. Stale "새 메모" + raw XSS payload check on briefToStandaloneHtml() & briefToMarkdown()
    const rawXssBrief = {
      id: 'brief-e2e-raw-xss',
      title: 'Raw XSS Export Guard',
      blocks: [
        { id: 'b-hero', type: 'hero', headline: 'Guard Check', lead: 'Ensure HTML escapes raw tags.' },
        { id: 'user-note-1', type: 'callout', tone: 'tip', title: '내 메모', body: '새 메모' },
      ],
      userNotes: [
        { nodeId: 'sb-brief-e2e-raw-xss-b-hero', blockId: 'b-hero', blockIndex: 0, text: '<script>evil()</script><img src=x onerror=alert(8)>Raw Agent Note < 5 & ok' },
        { nodeId: 'sb-brief-e2e-raw-xss-user-note-1', blockId: 'user-note-1', blockIndex: 1, text: '<script>bad()</script><img src=x onerror=alert(9)>Raw Card Note < 9 & ok' },
      ],
    };
    const rawHtml = briefToStandaloneHtml(rawXssBrief);
    assert.equal(/<script\b/i.test(rawHtml), false, 'Raw XSS HTML must never contain unescaped <script>');
    assert.equal(/<img\b/i.test(rawHtml), false, 'Raw XSS HTML must never contain unescaped <img>');
    assert.equal(/onerror=/i.test(rawHtml), false, 'Raw XSS HTML must never contain raw onerror=');
    assert.equal(rawHtml.includes('[object Object]'), false);
    assert.equal(rawHtml.includes('새 메모'), false);
    assert.equal(rawHtml.split('Raw Agent Note &lt; 5 &amp; ok').length - 1, 1, 'Raw agent note must appear exactly once in HTML');
    assert.equal(rawHtml.split('Raw Card Note &lt; 9 &amp; ok').length - 1, 1, 'Raw user-note-1 text must appear exactly once in HTML');

    const rawMd = exportBriefToMarkdown(rawXssBrief);
    assert.equal(rawMd.includes('[object Object]'), false);
    assert.equal(rawMd.includes('새 메모'), false);
    assert.equal(rawMd.split('Raw Agent Note < 5 & ok').length - 1, 1, 'Raw agent note must appear exactly once in Markdown');
    assert.equal(rawMd.split('Raw Card Note < 9 & ok').length - 1, 1, 'Raw user-note-1 text must appear exactly once in Markdown');

    // 5. Unvalidated fallback brief directly escapes raw <script> and <img onerror=...> in HTML output
    const fallbackXssHtml = briefToStandaloneHtml({
      title: 'Unvalidated Fallback XSS Check',
      blocks: [],
      userNotes: [
        { nodeId: 'orphan-xss', text: '<script>alert(1)</script><img src=x onerror=alert(2)>Safe Note' },
      ],
    });
    assert.equal(/<script\b/i.test(fallbackXssHtml), false);
    assert.equal(/<img\b/i.test(fallbackXssHtml), false);
    assert.ok(fallbackXssHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt;Safe Note'));
    assert.equal(fallbackXssHtml.includes('[object Object]'), false);

    host.dispose();
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Spatial Brief v2 Prezi Tour coexists safely with inline node note editing: typing Space/Arrows/Escape in note textarea never hijacks active tour', () => {
  const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
  const focusCalls = [];
  const overviewCalls = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeFocus: payload => focusCalls.push(payload),
    onFrameOverview: payload => overviewCalls.push(payload),
  });

  ctrl.expand(sampleCollabBrief({ id: 'brief-tour-collab-guard' }), { originX: 100, originY: 100 });
  const startRes = ctrl.startTour('brief-tour-collab-guard');
  assert.equal(startRes.ok, true);
  assert.equal(startRes.stepIndex, 0);
  assert.equal(overviewCalls.length, 1);

  ctrl.nextTourStep('brief-tour-collab-guard');
  assert.equal(ctrl.getTourState('brief-tour-collab-guard').stepIndex, 1);
  assert.equal(focusCalls.length, 1);

  // Open inline note editor on the first card while tour is active
  const heroEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'b-hero');
  ctrl.openNoteEditor(heroEl.dataset.nodeId, 'brief-tour-collab-guard');
  const textarea = heroEl.querySelector('textarea');
  assert.ok(textarea);
  assert.equal(doc.activeElement, textarea);

  // Dispatch ArrowRight, Space, ArrowLeft, Escape on document while textarea is focused -> tour must NOT advance or stop!
  doc.dispatch('keydown', { key: 'ArrowRight', target: textarea });
  doc.dispatch('keydown', { key: ' ', code: 'Space', target: textarea });
  doc.dispatch('keydown', { key: 'ArrowLeft', target: textarea });
  doc.dispatch('keydown', { key: 'Escape', target: textarea });

  const stateWhileEditing = ctrl.getTourState('brief-tour-collab-guard');
  assert.equal(stateWhileEditing.active, true, 'Tour stays active when keys are pressed inside note textarea');
  assert.equal(stateWhileEditing.stepIndex, 1, 'Tour step must not change while typing in note textarea');

  // Close textarea via Escape on textarea itself, then verify tour Escape stops tour cleanly
  textarea.dispatch('keydown', { key: 'Escape' });
  assert.equal(heroEl.querySelector('textarea'), null);
  // Move focus away from editable input
  heroEl.focus();
  doc.dispatch('keydown', { key: 'Escape', target: heroEl });
  assert.equal(ctrl.getTourState('brief-tour-collab-guard').active, false);

  ctrl.dispose();
  assert.equal(worldLayer.children.length, 0);
  assert.equal(edgeLayer.children.length, 0);
});

test('Human<->Agent Co-Creation: buildSpatialBriefChatPrompt summarizes brief, checklist, and ALL user notes with <=1200 cap, zero em-dash, and PII/secret redaction', () => {
  const emDash = '\u2014';
  const fakeKey = ['sk', 'proj', '1234567890abcdef123456'].join('-');
  const fakeEmail = ['alice', 'example.com'].join('@');
  const fakePhone = ['010', '1234', '5678'].join('-');
  const brief = sampleCollabBrief({
    title: `배포 전환 검토 ${emDash} 최종안`,
    subtitle: `카나리 배포 후 15분 모니터링 ${emDash} 담당자 ${fakeEmail}`,
    blocks: [
      ...sampleCollabBrief().blocks,
      {
        id: 'user-note-1',
        type: 'callout',
        tone: 'tip',
        title: '내 메모',
        body: `롤백 커맨드 먼저 점검할 것 (토큰 ${fakeKey}, 연락처 ${fakePhone})`,
      },
      {
        id: 'user-note-2',
        type: 'callout',
        tone: 'tip',
        title: '내 메모',
        body: '새 메모', // placeholder ignored
      },
    ],
    userNotes: [
      {
        nodeId: 'sb-brief-collab-demo-b-metrics',
        blockIndex: 1,
        blockId: 'b-metrics',
        text: `<b>p99 < 40ms</b> 유지 여부 확인 ${emDash} password=SuperSecret123! Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456`,
      },
      {
        nodeId: 'sb-brief-collab-demo-b-check',
        blockIndex: 2,
        blockId: 'b-check',
        text: '엣지 케이스 테스트 완료 후 승인 예정',
      },
    ],
  });

  const prompt = buildSpatialBriefChatPrompt(brief);
  assert.ok(prompt.length > 40 && prompt.length <= 1200, `Prompt must be bounded <= 1200 chars (got ${prompt.length})`);
  assert.equal(prompt.includes(emDash), false, 'Prompt must contain ZERO em-dash characters');
  assert.ok(prompt.includes('[브리프: 배포 전환 검토 - 최종안]'));
  assert.ok(prompt.includes('체크리스트 (1/2 완료)'));
  assert.ok(prompt.includes('Approve Option A'));
  assert.ok(prompt.includes('Review edge cases'));
  assert.ok(prompt.includes('사용자 메모 (3건):'));
  assert.ok(prompt.includes('p99 < 40ms 유지 여부 확인'));
  assert.ok(prompt.includes('엣지 케이스 테스트 완료 후 승인 예정'));
  assert.ok(prompt.includes('롤백 커맨드 먼저 점검할 것'));
  assert.equal(prompt.includes('새 메모'), false, 'Placeholder user-note card must be omitted');

  // Strict zero raw PII/secrets and zero HTML tags
  assert.equal(prompt.includes(fakeEmail), false, 'Email must be redacted');
  assert.equal(prompt.includes(fakeKey), false, 'API key must be redacted');
  assert.equal(prompt.includes(fakePhone), false, 'Phone number must be redacted');
  assert.equal(prompt.includes('SuperSecret123'), false, 'Password must be redacted');
  assert.equal(prompt.includes('eyJhbGciOiJIUzI1NiJ9'), false, 'Bearer token must be redacted');
  assert.equal(prompt.includes('<b>'), false, 'HTML tags must be stripped');

  // Very long brief with 15 long user notes stays strictly <= 1200 chars with zero em-dash
  const hugeBrief = sampleCollabBrief({
    userNotes: Array.from({ length: 15 }, (_, i) => ({
      nodeId: `sb-brief-collab-demo-n-${i}`,
      blockIndex: i % 3,
      text: `매우 긴 협업 메모 ${i + 1} ${emDash} ${'가나다라마바사 '.repeat(25)}`,
    })),
  });
  const cappedPrompt = buildSpatialBriefChatPrompt(hugeBrief);
  assert.ok(cappedPrompt.length <= 1200, `Huge prompt must be capped <= 1200 chars (got ${cappedPrompt.length})`);
  assert.equal(cappedPrompt.includes(emDash), false, 'Capped prompt must contain ZERO em-dash');
  assert.ok(cappedPrompt.includes('[브리프: Collaborative Architecture Review]'));
  assert.ok(cappedPrompt.includes('사용자 메모 (15건):'));
});

test('Human<->Agent Co-Creation: Drop-to-Discuss onto Chat & programmatic continueInChat commit active note draft and invoke onContinueInChat with full collaborative prompt', () => {
  const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
  const chatCalls = [];
  const savedNotes = [];

  const sideDockEl = doc.createElementNS(HTML_NS, 'aside');
  sideDockEl.setAttribute('id', 'egd-side-dock');
  sideDockEl.getBoundingClientRect = () => ({ left: 1080, top: 0, right: 1440, bottom: 900, width: 360, height: 900 });
  const dockChatPane = doc.createElementNS(HTML_NS, 'div');
  dockChatPane.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  dockChatPane.getBoundingClientRect = () => ({ left: 1080, top: 40, right: 1440, bottom: 900, width: 360, height: 860 });
  sideDockEl.appendChild(dockChatPane);
  doc.body.appendChild(sideDockEl);
  doc.getElementById = (id) => (id === 'egd-side-dock' ? sideDockEl : null);
  doc.querySelector = (sel) => (sel === '#egd-side-dock' ? sideDockEl : null);

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    onNodeNoteSave: payload => savedNotes.push(payload),
    onContinueInChat: (brief, prompt) => {
      chatCalls.push({ brief, prompt });
      return true;
    },
  });

  ctrl.expand(sampleCollabBrief({
    userNotes: [
      { nodeId: 'sb-brief-collab-demo-b-hero', blockIndex: 0, blockId: 'b-hero', text: '기존 개요 메모' },
    ],
  }), { originX: 100, originY: 100 });

  // ZERO [이어서 대화] ERP text button in header
  assert.equal(worldLayer.querySelector('[data-spatial-action="continue-in-chat"]'), null);

  // Open an inline note draft on metrics node and drag frame header onto #egd-side-dock without manually blurring first
  const metricsEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'b-metrics');
  ctrl.openNoteEditor(metricsEl.dataset.nodeId, 'brief-collab-demo');
  const ta = metricsEl.querySelector('textarea');
  assert.ok(ta);
  ta.value = '방금 작성한 지표 확인 메모';

  const frameEl = worldLayer.querySelector('.egd-brief-spatial-frame');
  const headerEl = frameEl.querySelector('.egd-brief-spatial-frame-header');
  const origFrameX = Number(frameEl.dataset.x);
  headerEl.dispatch('mousedown', { button: 0, clientX: 220, clientY: 120 });
  doc.dispatch('mousemove', { clientX: 1200, clientY: 320 });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true, 'Chat dock highlights during drag hover');
  doc.dispatch('mouseup', { clientX: 1200, clientY: 320 });

  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false);
  assert.equal(Number(frameEl.dataset.x), origFrameX, 'Frame snaps back gently after Drop-to-Discuss');
  assert.equal(savedNotes.length, 1, 'In-progress inline note draft is committed before opening chat');
  assert.equal(chatCalls.length, 1, 'onContinueInChat fires once on Drop-to-Discuss');
  assert.equal(chatCalls[0].brief.id, 'brief-collab-demo');
  assert.ok(chatCalls[0].prompt.includes('기존 개요 메모'));
  assert.ok(chatCalls[0].prompt.includes('방금 작성한 지표 확인 메모'));
  assert.ok(chatCalls[0].prompt.includes('체크리스트 (1/2 완료)'));
  assert.ok(chatCalls[0].prompt.length <= 1200);
  assert.equal(chatCalls[0].prompt.includes('\u2014'), false);

  // Programmatic continueInChat(briefId) API also works directly
  const apiRes = ctrl.continueInChat('brief-collab-demo');
  assert.equal(apiRes.ok, true);
  assert.equal(chatCalls.length, 2);

  ctrl.dispose();
});

test('Human<->Agent Co-Creation: tactile .egd-brief-spatial-port rubber-band drag attaches live dashed SVG arrow, detachExternalCardRef removes it, and Escape/empty-drop/dispose leave zero listener leaks', () => {
  const { doc, worldLayer, edgeLayer } = createStrictCollabDom();
  const activeDocListeners = { keydown: 0, pointermove: 0, pointerup: 0, pointercancel: 0, mousemove: 0, mouseup: 0 };
  const origAdd = doc.addEventListener.bind(doc);
  const origRemove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (type, fn) => {
    if (Object.hasOwn(activeDocListeners, type)) activeDocListeners[type] += 1;
    origAdd(type, fn);
  };
  doc.removeEventListener = (type, fn) => {
    if (Object.hasOwn(activeDocListeners, type)) activeDocListeners[type] -= 1;
    origRemove(type, fn);
  };

  const browserCardEl = doc.createElementNS(HTML_NS, 'div');
  browserCardEl.className = 'egd-canvas-card egd-browser-card';
  browserCardEl.setAttribute('id', 'card-browser-prod');
  worldLayer.appendChild(browserCardEl);
  doc.getElementById = (id) => (id === 'card-browser-prod' ? browserCardEl : null);

  let openCards = [
    { id: 'egd-visual-brief-card', type: 'brief', title: 'Self Brief', geometry: { x: 0, y: 0, width: 400, height: 300 } },
    { id: 'sb-brief-collab-demo-b-hero', kind: 'brief-node', title: 'Self Node', geometry: { x: 100, y: 100, width: 300, height: 180 } },
    { id: 'card-browser-prod', type: 'browser', title: 'Production Metrics', geometry: { x: 1200, y: 160, width: 480, height: 320 } },
    { id: 'entity-frame-srv', type: 'entity', kind: 'entity-frame', title: '서버 그룹', geometry: { x: 1200, y: 560, width: 520, height: 360 } },
  ];
  const clickedNodes = [];

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    listOpenCanvasCards: () => openCards,
    onNodeClick: node => clickedNodes.push(node.nodeId),
  });

  ctrl.expand(sampleCollabBrief(), { originX: 120, originY: 120 });

  const metricsEl = worldLayer.querySelectorAll('.egd-brief-spatial-node').find(el => el.dataset.blockId === 'b-metrics');
  assert.equal(metricsEl.querySelector('[data-spatial-action="link-card"]'), null, 'Zero ERP [연결] button on card');
  const portEl = metricsEl.querySelector('.egd-brief-spatial-port');
  assert.ok(portEl, 'Every spatial node mounts tactile .egd-brief-spatial-port');
  assert.equal(portEl.textContent, '○');
  assert.equal(portEl.getAttribute('data-spatial-action'), 'drag-connect');
  assert.equal(portEl.getAttribute('data-no-spatial-drag'), 'true');

  // 1. Drag from port onto empty canvas -> live rubber-band curve renders -> release cancels cleanly with 0 listeners
  portEl.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 900, clientY: 240 });
  assert.ok(edgeLayer.querySelector('.egd-brief-spatial-rubber-edge'), 'Rubber-band dashed SVG curve appears during drag');
  doc.dispatch('pointerup', { clientX: 900, clientY: 240 });
  assert.equal(edgeLayer.querySelector('.egd-brief-spatial-rubber-edge'), null);
  assert.equal(edgeLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 0);
  assert.equal(clickedNodes.length, 0);
  assert.deepEqual(activeDocListeners, { keydown: 0, pointermove: 0, pointerup: 0, pointercancel: 0, mousemove: 0, mouseup: 0 });

  // 2. Drag from port onto open Canvas card -> highlights .egd-card-link-drop-target -> release attaches permanent dashed arrow!
  portEl.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 1350, clientY: 280 });
  assert.equal(browserCardEl.classList.contains('egd-card-link-drop-target'), true);
  doc.dispatch('pointerup', { clientX: 1350, clientY: 280 });

  assert.equal(browserCardEl.classList.contains('egd-card-link-drop-target'), false);
  assert.equal(portEl.getAttribute('data-has-links'), 'true');
  assert.equal(portEl.getAttribute('data-linked-count'), '1');
  const refEdgesAfterAttach = edgeLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref');
  assert.equal(refEdgesAfterAttach.length, 1, 'Dropping on open card snaps live dashed SVG arrow');
  assert.equal(refEdgesAfterAttach[0].getAttribute('data-target-card-id'), 'card-browser-prod');
  assert.equal(refEdgesAfterAttach[0].querySelector('path').getAttribute('stroke-dasharray'), '6 5');
  assert.deepEqual(activeDocListeners, { keydown: 0, pointermove: 0, pointerup: 0, pointercancel: 0, mousemove: 0, mouseup: 0 });

  // 3. Direct detachExternalCardRef cleans up dashed arrow & updates port state
  const detached = ctrl.detachExternalCardRef('brief-collab-demo', metricsEl.dataset.nodeId, 'card-browser-prod');
  assert.equal(detached.ok, true);
  assert.equal(detached.detached, true);
  assert.equal(edgeLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 0);
  assert.equal(portEl.getAttribute('data-has-links'), 'false');
  assert.equal(portEl.getAttribute('data-linked-count'), '0');

  // 4. Escape mid-drag cancels rubber-band cleanly with zero listener leaks
  portEl.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 1350, clientY: 280 });
  assert.equal(browserCardEl.classList.contains('egd-card-link-drop-target'), true);
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(edgeLayer.querySelector('.egd-brief-spatial-rubber-edge'), null);
  assert.equal(browserCardEl.classList.contains('egd-card-link-drop-target'), false);
  assert.equal(edgeLayer.querySelectorAll('.egd-brief-spatial-edge-card-ref').length, 0);
  assert.deepEqual(activeDocListeners, { keydown: 0, pointermove: 0, pointerup: 0, pointercancel: 0, mousemove: 0, mouseup: 0 });

  // 5. Dispose mid-rubber-band drag -> zero DOM orphans & zero listener leaks!
  portEl.dispatch('pointerdown', { button: 0, clientX: 500, clientY: 200 });
  doc.dispatch('pointermove', { clientX: 1350, clientY: 280 });
  ctrl.dispose();
  assert.equal(browserCardEl.classList.contains('egd-card-link-drop-target'), false);
  assert.equal(edgeLayer.children.length, 0);
  assert.deepEqual(activeDocListeners, { keydown: 0, pointermove: 0, pointerup: 0, pointercancel: 0, mousemove: 0, mouseup: 0 }, 'dispose() cleans up all rubber-band document listeners');
});
