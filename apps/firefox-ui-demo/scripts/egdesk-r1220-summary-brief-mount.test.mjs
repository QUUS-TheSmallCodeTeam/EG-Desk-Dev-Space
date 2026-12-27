import test from 'node:test';
import assert from 'node:assert/strict';

import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

function makeHostDom() {
  class Node {
    constructor(tag) {
      this.tagName = String(tag || 'div').toLowerCase();
      this.children = [];
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this._text = '';
      this.parentNode = null;
      this.isConnected = true;
      this.scrollTop = 0;
    }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v || '')); }
    get textContent() { return this.children.length ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') : this._text; }
    set textContent(v) { this.children = []; this._text = String(v ?? ''); }
    setAttribute(k, v) { this.attrs.set(String(k), String(v)); if (k === 'hidden') this.hidden = true; }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    removeAttribute(k) { this.attrs.delete(String(k)); if (k === 'hidden') this.hidden = false; }
    appendChild(c) {
      if (c && typeof c === 'object') { c.parentNode = this; c.isConnected = true; }
      this.children.push(c);
      return c;
    }
    replaceChildren(...nodes) {
      for (const old of this.children) if (old && typeof old === 'object') old.parentNode = null;
      this.children = [];
      this._text = '';
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      this.isConnected = false;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(ev) {
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
      return true;
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c && typeof c === 'object' && typeof c.contains === 'function' && c.contains(target));
    }
    querySelectorAll(sel) {
      const out = [];
      const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      const visit = (n) => {
        for (const c of n.children || []) {
          if (!c || typeof c !== 'object') continue;
          if (m && c.dataset?.testid === m[1]) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const doc = {
    body: new Node('body'),
    activeElement: null,
    createElement: (tag) => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win: { setTimeout, clearTimeout } };
}

const briefA = {
  id: 'brief-a',
  title: '기존 브리프 A',
  blocks: [{ id: 'a1', type: 'callout', title: 'A 본문', body: 'A 내용 유지' }],
};

const briefB = {
  id: 'brief-b',
  title: '새 브리프 B',
  blocks: [{ id: 'b1', type: 'callout', title: 'B 본문', body: 'B 내용' }],
};

test('VisualBriefHost: invalid brief B never mutates existing active brief A, history, or mounted DOM', () => {
  const { doc, win } = makeHostDom();
  const tabs = new Map();
  const dock = {
    isPinned: (id) => tabs.has(id),
    listEntries: () => [...tabs.values()],
    activeEntry: () => [...tabs.values()][0] || null,
    isCollapsed: () => false,
    setCollapsed() {},
    mountCustomTab(spec) { tabs.set(spec.id, spec); return true; },
    removeTab(id) { tabs.delete(id); },
  };
  const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock });

  const rA = host.presentLocal(briefA, { hostMode: 'side-dock' });
  assert.equal(rA.ok, true);
  assert.equal(host.getActive()?.id, 'brief-a');
  const prevNodeText = tabs.get('visual-brief').node.textContent;

  // Present invalid brief B with an id and different hostMode ('canvas')
  const rBad = host.presentLocal({ id: 'brief-invalid', title: '', blocks: [] }, { hostMode: 'canvas' });
  assert.equal(rBad.ok, false);
  assert.equal(host.getActive()?.id, 'brief-a', 'activeBrief remains A after invalid B');
  assert.equal(host.getHostMode(), 'side-dock', 'hostMode remains side-dock after invalid B');
  assert.equal(
    host.getHistory().some((item) => item.id === 'brief-invalid'),
    false,
    'invalid B must not pollute history',
  );
  assert.equal(tabs.get('visual-brief').node.textContent, prevNodeText, 'mounted DOM of A stays untouched');
  host.dispose();
});

test('VisualBriefHost: Canvas A -> Side-Dock B mount failure keeps Canvas A open, active, and preserves history & spatial state', () => {
  const { doc, win } = makeHostDom();
  let dockRejects = false;
  const closedCards = [];
  const collapsedSpatial = [];
  const tabs = new Map();
  const dock = {
    isPinned: (id) => tabs.has(id),
    listEntries: () => [...tabs.values()],
    activeEntry: () => null,
    isCollapsed: () => false,
    setCollapsed() {},
    mountCustomTab(spec) {
      if (dockRejects) return false;
      tabs.set(spec.id, spec);
      return true;
    },
    removeTab(id) { tabs.delete(id); },
  };
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      const card = doc.createElement('div');
      card.id = cardId;
      card.appendChild(viewEl);
      card._onClose = onClose;
      card._deskWindowShell = { slots: { content: card }, setTitle() {} };
      return card;
    },
    closeCanvasCard: (card) => { closedCards.push(card); card.remove(); },
    onSpatialExpand: () => true,
    onSpatialCollapse: (id) => { collapsedSpatial.push(id); },
  });

  // Mount A on canvas first
  const rA = host.presentLocal(briefA, { hostMode: 'canvas' });
  assert.equal(rA.ok, true);
  assert.equal(host.getActive()?.id, 'brief-a');
  assert.equal(host.getHostMode(), 'canvas');

  // Now attempt to present B in side-dock while dock.mountCustomTab returns false
  dockRejects = true;
  const rB = host.presentLocal(briefB, { hostMode: 'side-dock' });
  assert.equal(rB.ok, false);
  assert.equal(closedCards.length, 0, 'Canvas A card must NOT be closed when Side-Dock B mount returns false');
  assert.equal(host.getActive()?.id, 'brief-a', 'activeBrief remains A');
  assert.equal(host.getHostMode(), 'canvas', 'hostMode remains canvas');
  assert.equal(host.getHistory().some((h) => h.id === 'brief-b'), false, 'failed B must not enter history');
  assert.equal(collapsedSpatial.length, 0, 'failed B must not collapse spatial view');
  host.dispose();
});

test('VisualBriefHost: Side-Dock A -> Canvas B failure keeps Side-Dock A tab mounted, and stale old onRemove/onClose never clears new B', () => {
  const { doc, win } = makeHostDom();
  const tabs = new Map();
  let removedTabs = 0;
  const dock = {
    isPinned: (id) => tabs.has(id),
    listEntries: () => [...tabs.values()],
    activeEntry: () => [...tabs.values()][0] || null,
    isCollapsed: () => false,
    setCollapsed() {},
    mountCustomTab(spec) { tabs.set(spec.id, spec); return true; },
    removeTab(id) { removedTabs += 1; tabs.delete(id); },
  };
  let allowSpawn = false;
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      if (!allowSpawn) return null;
      const card = doc.createElement('div');
      card.id = cardId;
      card.appendChild(viewEl);
      card._onClose = onClose;
      card._deskWindowShell = { slots: { content: card }, setTitle() {} };
      return card;
    },
    closeCanvasCard: (card) => { card.remove(); },
  });

  // Mount A in side-dock
  const rA = host.presentLocal(briefA, { hostMode: 'side-dock' });
  assert.equal(rA.ok, true);
  const oldTabSpec = tabs.get('visual-brief');
  assert.ok(oldTabSpec);

  // Attempt Canvas B while spawnCanvasBriefCard returns null -> Side-Dock A must stay mounted & active!
  const rFail = host.presentLocal(briefB, { hostMode: 'canvas' });
  assert.equal(rFail.ok, false);
  assert.equal(removedTabs, 0, 'Side-Dock A must NOT be removed when Canvas B spawn returns null');
  assert.equal(tabs.has('visual-brief'), true);
  assert.equal(host.getActive()?.id, 'brief-a');
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(host.getHistory().some((h) => h.id === 'brief-b'), false);

  // Now allow spawn -> Canvas B mounts cleanly; firing stale oldTabSpec.onRemove() must NOT clear active B!
  allowSpawn = true;
  const rOk = host.presentLocal(briefB, { hostMode: 'canvas' });
  assert.equal(rOk.ok, true);
  assert.equal(host.getActive()?.id, 'brief-b');
  assert.equal(host.getHostMode(), 'canvas');
  oldTabSpec.onRemove?.();
  assert.equal(host.getActive()?.id, 'brief-b', 'stale onRemove from old Side-Dock A must not clear newly mounted B');
  host.dispose();
});
