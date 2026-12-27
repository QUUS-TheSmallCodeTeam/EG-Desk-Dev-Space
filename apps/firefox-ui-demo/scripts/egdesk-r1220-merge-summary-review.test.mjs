import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_SRC = fs.readFileSync(path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.notEqual(s, -1, `missing start marker: ${startMarker}`);
  const e = src.indexOf(endMarker, s);
  assert.notEqual(e, -1, `missing end marker: ${endMarker}`);
  return src.slice(s, e);
}

function makeMiniDom({ visibilityState = 'visible' } = {}) {
  const docListeners = new Map();
  let doc;
  class Node {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this._text = '';
      this._value = '';
      this.parentNode = null;
      this.isConnected = true;
      this.scrollTop = 0;
      this.classList = {
        _set: new Set(),
        add: (...cs) => cs.forEach((c) => { if (c) this.classList._set.add(c); }),
        remove: (...cs) => cs.forEach((c) => this.classList._set.delete(c)),
        contains: (c) => this.classList._set.has(c),
        toggle: (c, f) => (f === undefined
          ? (this.classList._set.has(c) ? (this.classList._set.delete(c), false) : (this.classList._set.add(c), true))
          : (f ? this.classList._set.add(c) : this.classList._set.delete(c), !!f)),
      };
    }
    get className() { return [...this.classList._set].join(' '); }
    set className(v) {
      this.classList._set = new Set(String(v || '').split(/\s+/).filter(Boolean));
      this.attrs.set('class', String(v || ''));
    }
    get textContent() {
      return this.children.length
        ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('')
        : this._text;
    }
    set textContent(v) { this.children = []; this._text = String(v ?? ''); }
    get value() { return this._value; }
    set value(v) { this._value = String(v ?? ''); }
    get firstChild() { return this.children[0] || null; }
    setAttribute(k, v) {
      const key = String(k);
      const val = String(v);
      this.attrs.set(key, val);
      if (key === 'hidden') this.hidden = true;
      if (key === 'class') this.className = val;
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    removeAttribute(k) {
      const key = String(k);
      this.attrs.delete(key);
      if (key === 'hidden') this.hidden = false;
    }
    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(c) {
      if (c && typeof c === 'object') {
        if (c.parentNode && typeof c.remove === 'function') c.remove();
        c.parentNode = this;
        c.isConnected = true;
      }
      this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      if (!ref) return this.appendChild(c);
      const idx = this.children.indexOf(ref);
      if (idx < 0) return this.appendChild(c);
      if (c && typeof c === 'object') { c.parentNode = this; c.isConnected = true; }
      this.children.splice(idx, 0, c);
      return c;
    }
    replaceChildren(...nodes) {
      for (const old of this.children) if (old && typeof old === 'object') old.parentNode = null;
      this.children = [];
      this._text = '';
      for (const n of nodes) this.appendChild(n);
    }
    removeChild(c) {
      const idx = this.children.indexOf(c);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        if (c && typeof c === 'object') c.parentNode = null;
      }
      return c;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
      this.isConnected = false;
    }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; }
    select() {}
    setSelectionRange() {}
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c && typeof c === 'object' && typeof c.contains === 'function' && c.contains(target));
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatchEvent(ev) {
      const event = {
        type: ev.type,
        target: ev.target || this,
        currentTarget: this,
        stopPropagation() {},
        preventDefault() {},
        ...ev,
      };
      for (const fn of [...(this.listeners.get(event.type) || [])]) fn(event);
      return true;
    }
    querySelectorAll(sel) {
      const out = [];
      const attrMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      const classMatch = /^\.([A-Za-z0-9_-]+)$/.exec(sel);
      const visit = (n) => {
        for (const c of n.children || []) {
          if (!c || typeof c !== 'object') continue;
          if (attrMatch && c.dataset?.testid === attrMatch[1]) out.push(c);
          else if (classMatch && c.classList?.contains(classMatch[1])) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const body = new Node('body');
  const execCalls = [];
  doc = {
    body,
    documentElement: new Node('html'),
    activeElement: body,
    visibilityState,
    createElement: (tag) => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    createTextNode: (t) => String(t ?? ''),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of [...(docListeners.get(ev.type) || [])]) fn(ev);
    },
    execCommand(cmd) { execCalls.push(cmd); return true; },
  };
  const win = {
    document: doc,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    navigator: {},
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win, body, execCalls, Node };
}

function makeOntologyHarness({ openBrief, copyText } = {}) {
  const { doc, win, body } = makeMiniDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  globalThis.document = doc;
  globalThis.window = win;

  const timers = new Map();
  let nextTimer = 1;
  globalThis.setTimeout = (fn) => {
    const id = nextTimer++;
    timers.set(id, fn);
    return { _id: id, unref() {} };
  };
  globalThis.clearTimeout = (t) => {
    if (t && typeof t === 'object' && '_id' in t) timers.delete(t._id);
  };

  const el = (tag, props = {}, ...children) => {
    const node = doc.createElement(tag);
    node.ownerDocument = doc;
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv === undefined || dv === null) continue;
          node.dataset[dk] = String(dv);
          node.attrs.set(`data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(dv));
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node[k] = v;
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, '');
        if (k === 'disabled') node.disabled = true;
        if (k === 'hidden') node.hidden = true;
      } else {
        node.setAttribute(k, String(v));
        if (k === 'value') node.value = String(v);
      }
    }
    for (const child of children.flat()) {
      if (child === undefined || child === null || child === false) continue;
      node.appendChild(typeof child === 'object' ? child : String(child));
    }
    return node;
  };

  const root = el('div', { class: 'egd-canvas-card egd-ontology-card' });
  const stage = el('div', { class: 'egd-card-body' });
  const identity = el('div');
  root.appendChild(identity);
  root.appendChild(stage);
  body.appendChild(root);

  const profileId = 'a'.repeat(64);
  const graph = {
    schemaVersion: 3,
    ok: true,
    mapV2: true,
    windowLog: true,
    recentChanges: [
      { changeId: 'chg-undo-1', canRevert: true, summary: '이전 확정 변경', createdAt: '2026-12-20T09:00:00Z' },
    ],
    membrainLog: [
      { changeId: 'chg-undo-1', canRevert: true, summary: '이전 확정 변경', createdAt: '2026-12-20T09:00:00Z' },
    ],
    nodes: [
      { id: 'subj-alpha', type: 'world_subject', label: '알파 배포', layer: 'virtual' },
      { id: 'subj-beta', type: 'world_subject', label: '베타 백업', layer: 'virtual' },
      { id: 'fact-a1', type: 'fact', subjectId: 'subj-alpha', label: '서울 리전 배포', value: '서울 리전 배포', timeSlice: 'present', layer: 'virtual', updatedAt: '2026-12-20T09:00:00Z' },
      { id: 'fact-b1', type: 'fact', subjectId: 'subj-beta', label: '매일 새벽 3시 백업', value: '매일 새벽 3시 백업', timeSlice: 'present', layer: 'virtual', updatedAt: '2026-12-20T09:01:00Z' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
  };

  globalThis.fetch = async (u) => ({
    ok: true,
    status: 200,
    headers: { get: () => profileId },
    json: async () => (String(u).endsWith('egdesk-ontology-binding.json')
      ? { version: 1, profileId, token: 'b'.repeat(64) }
      : graph),
  });

  const cleanups = [];
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onOpenVisualBrief: openBrief,
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 920, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => ({
      root,
      slots: { identity, content: stage },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      copyText,
    },
  });

  const cleanup = () => {
    cleanups.forEach((fn) => { try { fn(); } catch {} });
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
    globalThis.fetch = prevFetch;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  };
  return { doc, win, body, stage, timers, zone, cleanup };
}

test('F3a/F3b/F3c/F3d: VisualBriefHost headless consistency, setCollapsed throw safety, single setHostMode, and sync onRemove guard', () => {
  const briefA = { id: 'b-a', title: 'A', blocks: [{ id: 'a1', type: 'callout', title: 'A', body: 'A body' }] };
  const briefB = { id: 'b-b', title: 'B', blocks: [{ id: 'b1', type: 'callout', title: 'B', body: 'B body' }] };

  // F3a: Headless host (no mount host) consistently returns ok:true with headless:true for both A and B
  {
    const { doc, win } = makeMiniDom();
    const host = createVisualBriefHost({ document: doc, window: win });
    const rA = host.presentLocal(briefA);
    assert.equal(rA.ok, true, 'headless presentLocal(A) must not contradict state commit with ok:false');
    assert.equal(host.getActive()?.id, 'b-a');
    assert.equal(host.getHistory().length, 1);

    const rB = host.presentLocal(briefB);
    assert.equal(rB.ok, true, 'headless presentLocal(B) must succeed consistently on the second call too');
    assert.equal(host.getActive()?.id, 'b-b');
    assert.equal(host.getHistory().length, 2);
    host.dispose();
  }

  // F3b: dock.setCollapsed throwing after mountCustomTab must NOT leave canvas + dock split-brain
  {
    const { doc, win } = makeMiniDom();
    const tabs = new Map();
    let canvasClosed = 0;
    const dock = {
      isPinned: (id) => tabs.has(id),
      listEntries: () => [...tabs.values()],
      activeEntry: () => null,
      isCollapsed: () => false,
      setCollapsed() { throw new Error('dock-collapse-boom'); },
      mountCustomTab(spec) { tabs.set(spec.id, spec); return true; },
      removeTab(id) { tabs.delete(id); },
    };
    const host = createVisualBriefHost({
      document: doc,
      window: win,
      getSideDock: () => dock,
      spawnCanvasBriefCard: (_b, viewEl, { cardId }) => {
        const card = doc.createElement('div');
        card.id = cardId;
        card.appendChild(viewEl);
        card._deskWindowShell = { slots: { content: card }, setTitle() {} };
        return card;
      },
      closeCanvasCard: (card) => { canvasClosed += 1; card.remove(); },
    });
    assert.equal(host.presentLocal(briefA, { hostMode: 'canvas' }).ok, true);
    const rB = host.presentLocal(briefB, { hostMode: 'side-dock' });
    assert.equal(rB.ok, true, 'setCollapsed throw must not fail mount after mountCustomTab succeeded');
    assert.equal(canvasClosed, 1, 'canvas A must be detached cleanly so dock + canvas split-brain cannot happen');
    assert.equal(host.getHostMode(), 'side-dock');
    assert.equal(host.getActive()?.id, 'b-b');
    host.dispose();
  }

  // F3c: pinToSideDock failure must NOT call view.setHostMode twice
  {
    const { doc, win } = makeMiniDom();
    const modeCalls = [];
    const dock = {
      isPinned: () => false,
      listEntries: () => [],
      activeEntry: () => null,
      isCollapsed: () => false,
      setCollapsed() {},
      mountCustomTab: () => false,
      removeTab() {},
    };
    const host = createVisualBriefHost({
      document: doc,
      window: win,
      getSideDock: () => dock,
      renderer: {
        createVisualBriefView: ({ hostMode }) => {
          let curMode = hostMode;
          const el = doc.createElement('div');
          return {
            element: el,
            getHostMode: () => curMode,
            setHostMode: (m) => { curMode = m; modeCalls.push(m); },
            getStepIndex: () => 0,
            updateBrief: () => true,
            setSpatialExpanded: () => {},
            destroy: () => {},
          };
        },
      },
      spawnCanvasBriefCard: (_b, viewEl, { cardId }) => {
        const card = doc.createElement('div');
        card.id = cardId;
        card.appendChild(viewEl);
        card._deskWindowShell = { slots: { content: card }, setTitle() {} };
        return card;
      },
      closeCanvasCard: (card) => card.remove(),
    });
    assert.equal(host.presentLocal(briefA, { hostMode: 'canvas' }).ok, true);
    modeCalls.length = 0;
    assert.equal(host.pinToSideDock(), false);
    assert.deepEqual(modeCalls, [], 'failed pinToSideDock must not mutate view hostMode before mount succeeds');
    host.dispose();
  }

  // F3d: synchronous old onRemove inside dock.mountCustomTab must NOT clear activeBrief A when B mount returns false
  {
    const { doc, win } = makeMiniDom();
    const tabs = new Map();
    let triggerSyncRemoveOnNextMount = false;
    const dock = {
      isPinned: (id) => tabs.has(id),
      listEntries: () => [...tabs.values()],
      activeEntry: () => [...tabs.values()][0] || null,
      isCollapsed: () => false,
      setCollapsed() {},
      mountCustomTab(spec) {
        if (triggerSyncRemoveOnNextMount) {
          const old = tabs.get(spec.id);
          old?.onRemove?.();
          return false;
        }
        tabs.set(spec.id, spec);
        return true;
      },
      removeTab(id) { tabs.delete(id); },
    };
    const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock });
    assert.equal(host.presentLocal(briefA, { hostMode: 'side-dock' }).ok, true);
    triggerSyncRemoveOnNextMount = true;
    const rB = host.presentLocal(briefB, { hostMode: 'side-dock' });
    assert.equal(rB.ok, false);
    assert.equal(host.getActive()?.id, 'b-a', 'synchronous old onRemove during failed mountCustomTab must not clear A');
    host.dispose();
  }
});

test('F2a/F2b/F2c: BriefRenderer blocks sync SecurityError fallback, close+reopen menu race, and blur-to-body fallback', async () => {
  const brief = {
    id: 'brief-copy-rev',
    title: '복사 검토 브리프',
    blocks: [{ id: 'code-1', type: 'code', title: '코드', content: 'const x = 1;', language: 'js' }],
  };

  // F2a: sync SecurityError must NOT call execCommand fallback
  {
    const { doc, win, execCalls } = makeMiniDom();
    win.navigator = {
      clipboard: {
        writeText() {
          const err = new Error('denied');
          err.name = 'SecurityError';
          throw err;
        },
      },
    };
    const view = createVisualBriefView({ document: doc, window: win, brief });
    const btn = view.element.querySelector('[data-testid="vbrief-code-copy"]');
    assert.ok(btn);
    btn.focus();
    btn.dispatchEvent({ type: 'click' });
    assert.equal(execCalls.length, 0, 'sync SecurityError must never fall back to execCommand');
    assert.notEqual(btn.dataset.copied, 'true');
    view.destroy();
  }

  // F2b: close and reopen moreMenu during async writeText rejection invalidates stale fallback
  {
    const { doc, win, execCalls } = makeMiniDom();
    let rejectWrite;
    win.navigator = {
      clipboard: {
        writeText() {
          return new Promise((_res, rej) => { rejectWrite = rej; });
        },
      },
    };
    const view = createVisualBriefView({ document: doc, window: win, brief });
    const moreBtn = view.element.querySelector('[data-testid="vbrief-more-menu-btn"]');
    const copyMdBtn = view.element.querySelector('[data-testid="vbrief-copy-md"]');
    assert.ok(moreBtn && copyMdBtn);
    moreBtn.dispatchEvent({ type: 'click' }); // open #1
    copyMdBtn.focus();
    copyMdBtn.dispatchEvent({ type: 'click' });
    moreBtn.dispatchEvent({ type: 'click' }); // close
    moreBtn.dispatchEvent({ type: 'click' }); // reopen #2
    rejectWrite(new Error('transient'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCalls.length, 0, 'stale copyMd fallback must not fire after menu close+reopen');
    view.destroy();
  }

  // F2c: focus moving to doc.body during async writeText rejection cancels fallback
  {
    const { doc, win, body, execCalls } = makeMiniDom();
    let rejectWrite;
    win.navigator = {
      clipboard: {
        writeText() {
          return new Promise((_res, rej) => { rejectWrite = rej; });
        },
      },
    };
    const view = createVisualBriefView({ document: doc, window: win, brief });
    const btn = view.element.querySelector('[data-testid="vbrief-code-copy"]');
    assert.ok(btn);
    btn.focus();
    btn.dispatchEvent({ type: 'click' });
    doc.activeElement = body; // simulate blur / click outside
    rejectWrite(new Error('transient'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCalls.length, 0, 'blurred to doc.body must cancel delayed execCommand fallback');
    view.destroy();
  }
});

test('F1a/F1b/F1c/F1d: Ontology ignores closed-menu brief failure, preserves timer on other-subject copy fail, shows error beside Undo banner, and never steals editable focus', async () => {
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  // F1a: closing menu before async overviewBrief fails must not show error banner or replace search input
  {
    let resolveOpen;
    const h = makeOntologyHarness({
      openBrief: () => new Promise((res) => { resolveOpen = res; }),
      copyText: () => true,
    });
    try {
      const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await flush();
      const v2 = card._ontologyState._mapV2;
      const moreBtn = h.stage.querySelector('[data-testid="ontology-human-more"]');
      assert.ok(moreBtn);
      moreBtn.onclick({ stopPropagation() {} });
      const overviewBtn = h.stage.querySelector('[data-testid="ontology-human-overview-brief"]');
      assert.ok(overviewBtn);
      const searchBefore = h.stage.querySelector('[data-testid="ontology-human-search"]');
      overviewBtn.onclick({ stopPropagation() {} });
      v2.humanMoreOpen = false;
      resolveOpen({ ok: false });
      await flush();
      assert.equal(v2.bannerNote || null, null, 'stale overviewBrief failure after menu close must not set banner');
      assert.equal(h.stage.querySelector('[data-testid="ontology-human-search"]') === searchBefore, true);
    } finally {
      h.cleanup();
    }
  }

  // F1b: copy A ok -> switch to B -> copy B fail must not leave A stuck copied=true without timer
  {
    let nextOk = true;
    const h = makeOntologyHarness({
      openBrief: () => ({ ok: true }),
      copyText: () => nextOk,
    });
    try {
      const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await flush();
      const v2 = card._ontologyState._mapV2;
      const btnA = h.stage.querySelector('[data-testid="ontology-human-copy-summary"]');
      assert.ok(btnA);
      const subjA = v2.humanSubjectId || btnA.dataset.subjectId;
      btnA.onclick({ stopPropagation() {} });
      assert.equal(v2.copiedSubjectId, subjA);
      assert.equal(h.timers.size, 1);

      const subjBtnB = h.stage.querySelectorAll('.egd-ontology-human-row')[1];
      if (subjBtnB) subjBtnB.onclick({ stopPropagation() {} });
      else { v2.humanSubjectId = 'subj-beta'; }
      nextOk = false;
      const btnB = h.stage.querySelector('[data-testid="ontology-human-copy-summary"]');
      assert.ok(btnB);
      btnB.onclick({ stopPropagation() {} });
      assert.equal(v2.copiedSubjectId, subjA, 'subject alpha stays copied until its timer expires');
      assert.equal(h.timers.size, 1, 'subject alpha timer must stay preserved when subject beta copy fails');
      for (const fn of [...h.timers.values()]) fn();
      assert.equal(v2.copiedSubjectId, null, 'P-ON1: firing alpha timer after beta failure must clear copiedSubjectId');
      assert.equal(v2.copiedTimer, null);
      const subjBtnA = h.stage.querySelectorAll('.egd-ontology-human-row')[0];
      if (subjBtnA) subjBtnA.onclick({ stopPropagation() {} });
      else { v2.humanSubjectId = subjA; }
      assert.notEqual(
        h.stage.querySelector('[data-testid="ontology-human-copy-summary"]')?.dataset?.copied,
        'true',
        'P-ON1: returning to alpha after timer fired must not be stuck copied=true',
      );
    } finally {
      h.cleanup();
    }
  }

  // F1c: failed brief open while changeId Undo banner is active still shows error feedback alongside Undo banner
  {
    const h = makeOntologyHarness({
      openBrief: () => ({ ok: false }),
      copyText: () => true,
    });
    try {
      const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await flush();
      const v2 = card._ontologyState._mapV2;
      v2.bannerNote = { text: '확정 완료', tone: 'ok', changeId: 'chg-undo-1' };
      h.stage.querySelector('[data-testid="ontology-human-brief-summary"]').onclick({ stopPropagation() {} });
      assert.equal(v2.bannerNote?.changeId, 'chg-undo-1', 'changeId Undo banner remains intact');
      assert.ok(h.stage.querySelector('[data-testid="ontology-human-banner-undo"]'), 'undo button stays mounted');
      const secondary = h.stage.querySelector('[data-testid="ontology-human-banner-secondary"]');
      assert.ok(secondary && secondary.textContent.includes('표시할 브리프가 없습니다.'), 'failure notice must be visible alongside Undo banner');
      // P-ON4: new changeId banner must not resurrect old secondary error
      v2.bannerNote = { text: '새 확정', tone: 'ok', changeId: 'chg-undo-2' };
      h.stage.querySelector('[data-testid="ontology-human-search"]').oninput?.({ target: { value: '' } });
      assert.equal(h.stage.querySelector('[data-testid="ontology-human-banner-secondary"]'), null, 'P-ON4: old secondary error must not render under a new changeId Undo banner');
    } finally {
      h.cleanup();
    }
  }

  // F1d: async copy resolving while focus is in editable search input must not steal focus
  {
    let resolveCopy;
    const h = makeOntologyHarness({
      openBrief: () => ({ ok: true }),
      copyText: () => new Promise((res) => { resolveCopy = res; }),
    });
    try {
      const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await flush();
      const search = h.stage.querySelector('[data-testid="ontology-human-search"]');
      const copyBtn = h.stage.querySelector('[data-testid="ontology-human-copy-summary"]');
      assert.ok(search && copyBtn);
      search.focus();
      copyBtn.onclick({ stopPropagation() {} });
      resolveCopy(true);
      await flush();
      assert.equal(h.doc.activeElement?.dataset?.testid, 'ontology-human-search', 'async copy completion must not steal focus from editable search input');
    } finally {
      h.cleanup();
    }
  }
});

test('F4a/F4b/F4c: atomicUndoGroup undo/redo boundary, failed coalesce drop safety, and Design Bar private browser card exclusion', () => {
  // F4a + F4c
  {
    const atomicStart = SURFACE_SRC.indexOf('    const atomicUndoSnapshots = new Map();');
    const atomicEnd = SURFACE_SRC.indexOf('    const applyHistoryStep =', atomicStart);
    assert.ok(atomicStart !== -1);
    const blockEnd = SURFACE_SRC.indexOf('    const redoLayout =', atomicStart);
    const endIdx = SURFACE_SRC.indexOf('\n', blockEnd) + 1;
    const atomicAndUndoSrc = SURFACE_SRC.slice(atomicStart, endIdx);

    const makeHarness = (wrapRecord) => {
      const hist = CanvasLayout.createLayoutHistory(30);
      const history = wrapRecord ? wrapRecord(hist) : hist;
      const state = { activeEntityId: null, canvasConnectors: { list: () => [] }, entityFrames: { serialize: () => [] } };
      const document = { getElementById: () => null };
      const api = new Function(
        'state', 'document', 'history', 'CanvasLayout', 'isDeskCanvasCard', 'closeCanvasCard', 'reopenSpawnUndone',
        'cloneJson', 'readLiveRect', 'boardNotice', 'applyHistoryStep', 'scheduleGroupFrames', 'updateToolbar',
        'refreshDeskMinimap', 'refreshDeskRail', 'syncStorylineUndoButton',
        'scheduleDeskSessionSave', 'markAgendaDirty', 'applyPersistentEntityGeometry', 'isCardFullscreen',
        `${atomicAndUndoSrc}\nreturn { state, undoLayout, redoLayout };`,
      )(
        state, document, history, CanvasLayout, () => false, () => {}, () => {},
        (v) => JSON.parse(JSON.stringify(v)), () => null, () => {}, (res) => Boolean(res), () => {}, () => {},
        () => {}, () => {}, () => {},
        () => {}, () => {}, () => {}, () => false,
      );
      return { ...api, hist };
    };

    const snap = (id) => ({
      before: { frames: [{ frameId: 'f0', label: `before-${id}` }], connectors: null },
      after: { frames: [{ frameId: 'f1', label: `after-${id}` }], connectors: null, createdCards: [], createdShapes: [] },
      movedItems: [],
    });

    // F4a: X1 -> Undo -> Redo -> X2 must NOT coalesce X2 into X1
    const h1 = makeHarness();
    h1.state.recordAtomicUndoGroup('tok-X', snap('X1'));
    h1.undoLayout();
    h1.redoLayout();
    h1.state.recordAtomicUndoGroup('tok-X', snap('X2'));
    assert.equal(h1.hist.size().undo, 2, 'X2 after undo/redo must start a new undo entry instead of overwriting X1');

    // F4c: failed second record must NOT drop previous X1
    let callNum = 0;
    const h2 = makeHarness((hist) => ({
      top: () => hist.top(),
      drop: (tok) => hist.drop(tok),
      record: (arg) => {
        callNum += 1;
        if (callNum === 2) return false;
        return hist.record(arg);
      },
      undo: (fn) => hist.undo(fn),
      redo: (fn) => hist.redo(fn),
    }));
    assert.equal(h2.state.recordAtomicUndoGroup('tok-X', snap('X1')).ok, true);
    assert.equal(h2.state.recordAtomicUndoGroup('tok-X', snap('X2')).ok, false);
    assert.equal(h2.hist.size().undo, 1, 'failed coalescing record must preserve previous X1 entry');
  }

  // F4b: Design Bar groupBtn rejects private browser card & authCardEntityId & data-joint-managed attribute
  {
    const { doc, Node } = makeMiniDom();
    const canvas = new Node('div');
    canvas.id = 'egd-canvas-layer';
    const privBrowser = new Node('div');
    privBrowser.id = 'priv-browser-1';
    privBrowser.classList.add('egd-canvas-card', 'egd-entity-selected');
    privBrowser._xulBrowser = { loadContext: { usePrivateBrowsing: true } };
    const normalCard = new Node('div');
    normalCard.id = 'normal-1';
    normalCard.classList.add('egd-canvas-card');
    canvas.appendChild(privBrowser);
    canvas.appendChild(normalCard);
    doc.body.appendChild(canvas);
    doc.getElementById = (id) => (id === 'egd-canvas-layer' ? canvas : id === 'priv-browser-1' ? privBrowser : id === 'normal-1' ? normalCard : null);
    doc.querySelectorAll = (sel) => {
      if (sel === '#egd-canvas-layer > .egd-entity-selected') {
        return canvas.children.filter((c) => c.classList.contains('egd-entity-selected'));
      }
      if (sel === '#egd-canvas-layer > .egd-canvas-card.egd-entity-selected') {
        return canvas.children.filter((c) => c.classList.contains('egd-canvas-card') && c.classList.contains('egd-entity-selected'));
      }
      if (sel === '#egd-canvas-layer > .egd-canvas-card') {
        return canvas.children.filter((c) => c.classList.contains('egd-canvas-card'));
      }
      return [];
    };

    const notices = [];
    const promoteCalls = [];
    const groupBtnSrc = sliceBetween(SURFACE_SRC, '    const groupBtn = makeToolBtn({', '    const memoBtn = makeToolBtn({');
    const state = {
      canvasConnectors: { setConnectMode() {}, serialize: () => [], attachPortsToAll() {}, syncAll() {} },
      entityFrames: {
        listFrames: () => [],
        serialize: () => [],
        store: { getFrameForCard: () => null },
        promoteSubject: (d) => { promoteCalls.push(d); return { frame: { frameId: 'f1', label: d.label } }; },
      },
      recordAtomicUndoGroup: () => ({ ok: true }),
      boards: { projections: {} },
    };
    const btn = new Function(
      'makeToolBtn', 'closeWidgetMenu', 'state', 'document', 'boardNotice', 'boardDoneNotice', 'persistentEntityGeometry',
      `${groupBtnSrc}\nreturn groupBtn;`,
    )(
      (cfg) => cfg, () => {}, state, doc, (m) => notices.push(m), (m) => notices.push(m),
      () => ({ x: 100, y: 100, width: 300, height: 200 }),
    );
    btn.onclick();
    assert.equal(promoteCalls.length, 0, 'private browser card must not pass Design Bar groupBtn into promoteSubject');
    assert.ok(notices.length >= 1, 'Design Bar groupBtn must show notice when only ineligible card is selected');
  }
});

test('P-ON2/P-ON3/P-ON4/P-ON5, P-VH1~VH4, P-BR1~BR3, P-SF1~SF3 regressions', async () => {
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const briefA = { id: 'b-a', title: 'A', blocks: [{ id: 'a1', type: 'callout', title: 'A', body: 'A body' }] };
  const briefB = { id: 'b-b', title: 'B', blocks: [{ id: 'b1', type: 'callout', title: 'B', body: 'B body' }] };

  // P-VH1: explicit getSideDock: () => null is a configured runtime host, not headless
  {
    const host = createVisualBriefHost({ getSideDock: () => null });
    const r = host.presentLocal(briefA);
    assert.equal(r.ok, false, 'P-VH1: configured getSideDock returning null must fail closed');
    assert.equal(host.getActive(), null);
    host.dispose();
  }

  // P-VH2: headless spatial expansion forwards passive/fromBridge/isHydrate
  {
    let seenExtra = null;
    const host = createVisualBriefHost({
      onSpatialExpand: (_b, ctx) => { seenExtra = ctx; return true; },
    });
    const spatialBrief = { id: 'sp-1', title: 'S', displayMode: 'spatial-canvas', blocks: [{ id: 'h1', type: 'callout', title: 'H', body: 'B' }] };
    const r = host.present(spatialBrief, { fromBridge: true, isHydrate: true });
    assert.equal(r.ok, true);
    assert.equal(seenExtra?.passive, true);
    assert.equal(seenExtra?.fromBridge, true);
    assert.equal(seenExtra?.isHydrate, true);
    host.dispose();
  }

  // P-VH3: sync old onRemove during failed spawnCanvasBriefCard preserves A
  {
    const { doc, win } = makeMiniDom();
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
    const host = createVisualBriefHost({
      document: doc,
      window: win,
      getSideDock: () => dock,
      spawnCanvasBriefCard: () => {
        tabs.get('visual-brief')?.onRemove?.();
        return null;
      },
      closeCanvasCard: (c) => c.remove(),
    });
    assert.equal(host.presentLocal(briefA, { hostMode: 'side-dock' }).ok, true);
    assert.equal(host.presentLocal(briefB, { hostMode: 'canvas' }).ok, false);
    assert.equal(host.getActive()?.id, 'b-a', 'P-VH3: sync onRemove in spawnCanvasBriefCard must not clear A');
    host.dispose();
  }

  // P-VH4: mountView.setHostMode throwing after mountCustomTab is contained without split-brain
  {
    const { doc, win } = makeMiniDom();
    const tabs = new Map();
    let canvasClosed = 0;
    let calls = 0;
    const dock = {
      isPinned: (id) => tabs.has(id),
      listEntries: () => [...tabs.values()],
      activeEntry: () => null,
      isCollapsed: () => false,
      setCollapsed() {},
      mountCustomTab(spec) { tabs.set(spec.id, spec); return true; },
      removeTab(id) { tabs.delete(id); },
    };
    const host = createVisualBriefHost({
      document: doc,
      window: win,
      getSideDock: () => dock,
      renderer: {
        createVisualBriefView: ({ hostMode }) => ({
          element: doc.createElement('div'),
          getHostMode: () => hostMode,
          setHostMode: (m) => { if (m === 'side-dock') { calls++; throw new Error('setHostMode-boom'); } },
          getStepIndex: () => 0,
          updateBrief: () => true,
          setSpatialExpanded: () => {},
          destroy: () => {},
        }),
      },
      spawnCanvasBriefCard: (_b, el, { cardId }) => {
        const card = doc.createElement('div');
        card.id = cardId;
        card.appendChild(el);
        card._deskWindowShell = { slots: { content: card }, setTitle() {} };
        return card;
      },
      closeCanvasCard: (c) => { canvasClosed += 1; c.remove(); },
    });
    assert.equal(host.presentLocal(briefA, { hostMode: 'canvas' }).ok, true);
    assert.equal(host.pinToSideDock(), true, 'P-VH4: pinToSideDock must actually invoke setHostMode("side-dock") and contain its throw');
    assert.equal(canvasClosed, 1, 'P-VH4: canvas A must be detached even if setHostMode throws');
    assert.equal(host.getHostMode(), 'side-dock');
    assert.equal(calls, 1);
    assert.equal(host.getActive()?.id, 'b-a');
    assert.equal(host.unpinToCanvas(), true);
    assert.equal(host.presentLocal(briefB, { hostMode: 'side-dock' }).ok, true);
    assert.equal(canvasClosed, 2);
    assert.equal(host.getActive()?.id, 'b-b');
    host.dispose();
  }

  // P-BR1: navigator.clipboard getter throwing SecurityError blocks execCommand fallback
  {
    const { doc, win, execCalls } = makeMiniDom();
    Object.defineProperty(win.navigator, 'clipboard', {
      configurable: true,
      get() {
        const err = new Error('denied');
        err.name = 'SecurityError';
        throw err;
      },
    });
    const brief = { id: 'br1', title: 'B1', blocks: [{ id: 'c1', type: 'code', title: 'C', content: 'x', language: 'js' }] };
    const view = createVisualBriefView({ document: doc, window: win, brief });
    const btn = view.element.querySelector('[data-testid="vbrief-code-copy"]');
    btn.focus();
    btn.dispatchEvent({ type: 'click' });
    assert.equal(execCalls.length, 0, 'P-BR1: clipboard getter SecurityError must not fall back to execCommand');
    view.destroy();
  }

  // P-BR2: async rejection while activeElement === doc.body cancels execCommand fallback
  {
    const { doc, win, body, execCalls } = makeMiniDom();
    let rejectWrite;
    win.navigator = { clipboard: { writeText: () => new Promise((_res, rej) => { rejectWrite = rej; }) } };
    const brief = { id: 'br2', title: 'B2', blocks: [{ id: 'c1', type: 'code', title: 'C', content: 'x', language: 'js' }] };
    const view = createVisualBriefView({ document: doc, window: win, brief });
    const btn = view.element.querySelector('[data-testid="vbrief-code-copy"]');
    doc.activeElement = body;
    btn.dispatchEvent({ type: 'click' });
    rejectWrite(new Error('transient'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCalls.length, 0, 'P-BR2: async fallback must not fire when activeElement is doc.body');
    view.destroy();
  }

  // P-BR3: exportHtmlBtn rapid clicks cancel previous reset timer
  {
    const { doc, win } = makeMiniDom();
    const timers = [];
    win.setTimeout = (fn) => { timers.push({ fn, cleared: false }); return timers.length; };
    win.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
    const brief = { id: 'br3', title: 'B3', blocks: [{ id: 't1', type: 'callout', title: 'T', body: 'B' }] };
    const view = createVisualBriefView({ document: doc, window: win, brief });
    const expBtn = view.element.querySelector('[data-testid="vbrief-export-html"]');
    assert.ok(expBtn);
    expBtn.dispatchEvent({ type: 'click' });
    expBtn.dispatchEvent({ type: 'click' });
    const firstActive = timers.find((t) => !t.cleared);
    assert.ok(firstActive, 'second click keeps a live timer');
    for (const t of timers.slice(0, -1)) if (!t.cleared) t.fn();
    assert.equal(expBtn.dataset.exported, 'true', 'P-BR3: expired first timer must not reset second export state');
    view.destroy();
  }

  // P-ON2 + P-ON3 + P-ON5
  {
    let resolveOpen;
    let resolveExport;
    const h = makeOntologyHarness({
      openBrief: () => new Promise((r) => { resolveOpen = r; }),
      copyText: () => new Promise((r) => { resolveExport = r; }),
    });
    try {
      const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await flush();
      const v2 = card._ontologyState._mapV2;
      // P-ON2 via real button toggle close + reopen
      const moreBtn = h.stage.querySelector('[data-testid="ontology-human-more"]');
      moreBtn.onclick({ stopPropagation() {} });
      h.stage.querySelector('[data-testid="ontology-human-overview-brief"]').onclick({ stopPropagation() {} });
      moreBtn.onclick({ stopPropagation() {} }); // close
      moreBtn.onclick({ stopPropagation() {} }); // reopen
      const searchBefore = h.stage.querySelector('[data-testid="ontology-human-search"]');
      resolveOpen({ ok: false });
      await flush();
      assert.equal(v2.bannerNote || null, null, 'P-ON2: stale overviewBrief failure after menu close+reopen must be ignored');
      assert.equal(h.stage.querySelector('[data-testid="ontology-human-search"]') === searchBefore, true);

      // P-ON3: exportAllMdBtn ignores closed menu
      const exportBtn = h.stage.querySelector('[data-testid="ontology-human-export-md"]');
      assert.ok(exportBtn, 'P-ON3: exportAllMdBtn must be mounted');
      exportBtn.onclick({ stopPropagation() {} });
      moreBtn.onclick({ stopPropagation() {} }); // close
      const searchBeforeExp = h.stage.querySelector('[data-testid="ontology-human-search"]');
      resolveExport(false);
      await flush();
      assert.equal(v2.bannerNote || null, null, 'P-ON3: stale exportAllMd failure after menu close must be ignored');
      assert.equal(h.stage.querySelector('[data-testid="ontology-human-search"]') === searchBeforeExp, true);

      // P-ON5: blur to doc.body during async copy must not steal focus back
      const copyBtn = h.stage.querySelector('[data-testid="ontology-human-copy-summary"]');
      copyBtn.focus();
      copyBtn.onclick({ stopPropagation() {} });
      h.doc.activeElement = h.body;
      resolveExport(true);
      await flush();
      assert.equal(h.doc.activeElement === h.body, true, 'P-ON5: async copy must not steal focus back from doc.body');
    } finally {
      h.cleanup();
    }
  }

  // P-SF1 + P-SF2 + P-SF3
  {
    const atomicStart = SURFACE_SRC.indexOf('    const atomicUndoSnapshots = new Map();');
    const blockEnd = SURFACE_SRC.indexOf('    const redoLayout =', atomicStart);
    const atomicAndUndoSrc = SURFACE_SRC.slice(atomicStart, SURFACE_SRC.indexOf('\n', blockEnd) + 1);
    const makeAtomic = (wrapHist, { limit = 30 } = {}) => {
      const hist = CanvasLayout.createLayoutHistory({ limit });
      const history = wrapHist ? wrapHist(hist) : hist;
      const state = { activeEntityId: null, canvasConnectors: { list: () => [] }, entityFrames: { serialize: () => [] } };
      const document = { getElementById: () => null };
      const api = new Function(
        'state', 'document', 'history', 'CanvasLayout', 'isDeskCanvasCard', 'closeCanvasCard', 'reopenSpawnUndone',
        'cloneJson', 'readLiveRect', 'boardNotice', 'applyHistoryStep', 'scheduleGroupFrames', 'updateToolbar',
        'refreshDeskMinimap', 'refreshDeskRail', 'syncStorylineUndoButton',
        'scheduleDeskSessionSave', 'markAgendaDirty', 'applyPersistentEntityGeometry', 'isCardFullscreen',
        `${atomicAndUndoSrc}\nreturn { state, atomicUndoSnapshots };`,
      )(
        state, document, history, CanvasLayout, () => false, () => {}, () => {},
        (v) => JSON.parse(JSON.stringify(v)), () => null, () => {}, (r) => Boolean(r), () => {}, () => {},
        () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => false,
      );
      return { ...api, hist };
    };
    const mk = (id, cardGeomX = null) => ({
      before: { frames: [{ frameId: 'f0', label: `b-${id}` }], connectors: null },
      after: {
        frames: [{ frameId: 'f1', label: `a-${id}` }],
        connectors: null,
        createdCards: cardGeomX != null ? [{ id: 'c1', geometry: { x: cardGeomX, y: 10, width: 100, height: 100 } }] : [],
        createdShapes: [],
      },
      movedItems: cardGeomX != null ? [{ id: 'c1', before: { x: 0, y: 0, width: 100, height: 100 }, after: { x: cardGeomX, y: 10, width: 100, height: 100 } }] : [],
    });

    // P-SF1: full capacity-30 stack preserves step-1 on coalesce
    const h1 = makeAtomic();
    for (let i = 1; i <= 29; i++) h1.state.recordAtomicUndoGroup(`step-${i}`, mk(`s${i}`));
    h1.state.recordAtomicUndoGroup('tok-X', mk('X1'));
    assert.equal(h1.hist.size().undo, 30);
    h1.state.recordAtomicUndoGroup('tok-X', mk('X2'));
    assert.equal(h1.hist.size().undo, 30, 'P-SF1: coalescing on full 30-entry stack must keep size 30');

    assert.equal(h1.atomicUndoSnapshots.keys().next().value, 'step-1#1');
    for (let i = 0; i < 29; i++) assert.equal(h1.hist.undo().status, 'undone');
    assert.equal(h1.hist.undo().token, 'step-1#1');
    // P-SF2: failed coalesce does not mutate prevEntry.after.createdCards[0].geometry
    let n = 0;
    const h2 = makeAtomic((hist) => ({
      top: () => hist.top(),
      drop: (t) => hist.drop(t),
      record: (a) => (++n === 2 ? false : hist.record(a)),
      undo: (fn) => hist.undo(fn),
      redo: (fn) => hist.redo(fn),
    }));
    const x1Spec = mk('X1', 10);
    assert.equal(h2.state.recordAtomicUndoGroup('tok-X', x1Spec).ok, true);
    assert.equal(h2.state.recordAtomicUndoGroup('tok-X', mk('X2', 999)).ok, false);
    assert.equal(x1Spec.after.createdCards[0].geometry.x, 10, 'P-SF2: failed coalesce must not mutate original createdCards geometry');

    // P-SF3: failed non-coalescing record at full capacity does not evict oldest snapshot
    let m = 0;
    const cap = Number(CanvasLayout.LAYOUT_HISTORY_LIMIT) || 50;
    const h3 = makeAtomic((hist) => ({
      top: () => hist.top(),
      drop: (t) => hist.drop(t),
      record: (a) => (++m === cap + 1 ? false : hist.record(a)),
      undo: (fn) => hist.undo(fn),
      redo: (fn) => hist.redo(fn),
    }), { limit: cap });
    for (let i = 1; i <= cap; i++) h3.state.recordAtomicUndoGroup(`tok-${i}`, mk(String(i)));
    const oldestBefore = h3.atomicUndoSnapshots.keys().next().value;
    assert.equal(h3.state.recordAtomicUndoGroup('tok-fail', mk('fail')).ok, false);
    assert.equal(h3.hist.size().undo, cap);
    assert.equal(h3.atomicUndoSnapshots.size, cap);
    assert.equal(h3.atomicUndoSnapshots.keys().next().value, oldestBefore, 'P-SF3: failed record must not evict oldest atomicUndoSnapshots entry');
  }
});

test('F3 round regressions: non-coalescing owner/geometry safety, ontology renderKey/revert/provCopy, renderer chrome blur/editable/saveMemo, host detach/restore guards', async () => {
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

  // F3-SF1 + F3-SF2: non-coalescing & coalescing failed recordAtomicUndoGroup never mutates caller geometry or live _egdUndoOwnerToken
  {
    const atomicStart = SURFACE_SRC.indexOf('    const atomicUndoSnapshots = new Map();');
    const blockEnd = SURFACE_SRC.indexOf('    const redoLayout =', atomicStart);
    const atomicAndUndoSrc = SURFACE_SRC.slice(atomicStart, SURFACE_SRC.indexOf('\n', blockEnd) + 1);
    const liveCard = { id: 'c1', isConnected: true, _egdUndoOwnerToken: 'original-owner' };
    const makeWithLive = (wrapHist) => {
      const hist = CanvasLayout.createLayoutHistory({ limit: 30 });
      const history = wrapHist ? wrapHist(hist) : hist;
      const state = { activeEntityId: null, canvasConnectors: { list: () => [] }, entityFrames: { serialize: () => [] } };
      const document = { getElementById: (id) => (id === 'c1' ? liveCard : null) };
      const api = new Function(
        'state', 'document', 'history', 'CanvasLayout', 'isDeskCanvasCard', 'closeCanvasCard', 'reopenSpawnUndone',
        'cloneJson', 'readLiveRect', 'boardNotice', 'applyHistoryStep', 'scheduleGroupFrames', 'updateToolbar',
        'refreshDeskMinimap', 'refreshDeskRail', 'syncStorylineUndoButton',
        'scheduleDeskSessionSave', 'markAgendaDirty', 'applyPersistentEntityGeometry', 'isCardFullscreen',
        `${atomicAndUndoSrc}\nreturn { state };`,
      )(
        state, document, history, CanvasLayout, (el) => Boolean(el), () => {}, () => {},
        (v) => JSON.parse(JSON.stringify(v)), () => null, () => {}, (r) => Boolean(r), () => {}, () => {},
        () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => false,
      );
      return { ...api, hist };
    };
    const mk = (x) => ({
      before: { frames: [{ frameId: 'f0' }], connectors: null },
      after: { frames: [{ frameId: 'f1' }], connectors: null, createdCards: [{ id: 'c1', geometry: { x: 10, y: 10, width: 100, height: 100 } }], createdShapes: [] },
      movedItems: [{ id: 'c1', before: { x: 10, y: 10, width: 100, height: 100 }, after: { x, y: 10, width: 100, height: 100 } }],
    });

    const repeat = makeWithLive();
    const same = mk(77);
    for (let i = 0; i < 2; i++) assert.equal(repeat.state.recordAtomicUndoGroup('tok-X', same).ok, true);
    assert.equal(repeat.hist.undo().status, 'undone');
    liveCard._egdUndoOwnerToken = 'original-owner';
    // F3-SF1
    const hFail = makeWithLive((hist) => ({ top: () => hist.top(), drop: (t) => hist.drop(t), record: () => false, undo: (f) => hist.undo(f), redo: (f) => hist.redo(f) }));
    const spec = mk(777);
    assert.equal(hFail.state.recordAtomicUndoGroup('tok-fail', spec).ok, false);
    assert.equal(spec.after.createdCards[0].geometry.x, 10, 'F3-SF1: failed non-coalescing record must not mutate caller geometry');
    assert.equal(liveCard._egdUndoOwnerToken, 'original-owner', 'F3-SF1: failed non-coalescing record must not overwrite live owner token');

    // F3-SF2
    let n = 0;
    const hCoalesce = makeWithLive((hist) => ({ top: () => hist.top(), drop: (t) => hist.drop(t), record: (a) => (++n === 2 ? false : hist.record(a)), undo: (f) => hist.undo(f), redo: (f) => hist.redo(f) }));
    liveCard._egdUndoOwnerToken = null;
    assert.equal(hCoalesce.state.recordAtomicUndoGroup('tok-X', mk(10)).ok, true);
    const ownerX1 = liveCard._egdUndoOwnerToken;
    assert.ok(ownerX1);
    assert.equal(hCoalesce.state.recordAtomicUndoGroup('tok-X', mk(999)).ok, false);
    assert.equal(liveCard._egdUndoOwnerToken, ownerX1, 'F3-SF2: failed coalescing X2 must not overwrite X1 live owner token');
    assert.equal(hCoalesce.hist.undo(() => null).status, 'undone', 'F3-SF2: X1 undo must stay valid (not stale)');
  }

  // F3-BR1 + F3-BR2 + F3-BR3
  {
    const { doc, win, execCalls } = makeMiniDom();
    let rejectWrite;
    win.navigator = { clipboard: { writeText: () => new Promise((_res, rej) => { rejectWrite = rej; }) } };
    const brief = { id: 'br-f3', title: 'F3', blocks: [{ id: 'c1', type: 'code', title: 'C', content: 'x', language: 'js' }] };
    const view = createVisualBriefView({ document: doc, window: win, brief, onSaveAsMemo: () => true });
    const btn = view.element.querySelector('[data-testid="vbrief-code-copy"]');
    doc.activeElement = doc.documentElement;
    btn.dispatchEvent({ type: 'click' });
    rejectWrite(new Error('transient'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCalls.length, 0, 'F3-BR1: chrome blur to documentElement must cancel async execCommand fallback');
    doc.activeElement = null;
    btn.dispatchEvent({ type: 'click' });
    rejectWrite(new Error('transient'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCalls.length, 0, 'F3-BR1: chrome blur to null must cancel async execCommand fallback');
    for (const tagName of ['input', 'textarea']) {
      doc.activeElement = { tagName };
      btn.dispatchEvent({ type: 'click' });
      rejectWrite(new Error('transient'));
      await flush();
      assert.equal(execCalls.length, 0);
    }
    const inp = doc.createElement('input');
    inp.focus();
    btn.dispatchEvent({ type: 'click' });
    rejectWrite(new Error('transient'));
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCalls.length, 0, 'F3-BR2: focused <input> must not lose focus to async execCommand fallback');
    view.destroy();

    const timers = [];
    const { doc: d2, win: w2 } = makeMiniDom();
    w2.setTimeout = (fn) => { timers.push({ fn, cleared: false }); return timers.length; };
    w2.clearTimeout = (id) => { if (timers[id - 1]) timers[id - 1].cleared = true; };
    const v2 = createVisualBriefView({ document: d2, window: w2, brief, onSaveAsMemo: () => true });
    const saveBtn = v2.element.querySelector('[data-testid="vbrief-save-memo"]');
    assert.ok(saveBtn);
    saveBtn.dispatchEvent({ type: 'click' });
    saveBtn.dispatchEvent({ type: 'click' });
    for (const t of timers.slice(0, -1)) if (!t.cleared) t.fn();
    assert.equal(saveBtn.dataset.saved, 'true', 'F3-BR3: saveMemoBtn rapid clicks must not reset early on first timer');
    v2.destroy();
  }

  // F3-VH2 + F3-VH3
  {
    const { doc, win } = makeMiniDom();
    const tabs = new Map();
    let probed = 0;
    let throwCollapse = false;
    const dock = {
      isPinned: (id) => tabs.has(id),
      listEntries: () => [...tabs.values()],
      activeEntry: () => null,
      isCollapsed: () => false,
      setCollapsed() { if (throwCollapse) { probed++; throw new Error('restore-collapse-boom'); } },
      setTabHidden() {},
      setStackItemCollapsed() {},
      selectTab() {},
      mountCustomTab(spec) { tabs.set(spec.id, spec); return true; },
      removeTab(id) { tabs.delete(id); },
    };
    const host = createVisualBriefHost({
      document: doc,
      window: win,
      getSideDock: () => dock,
      spawnCanvasBriefCard: (_b, el, { cardId }) => {
        const card = doc.createElement('div');
        card.id = cardId;
        card.appendChild(el);
        card._deskWindowShell = { slots: { content: card }, setTitle() {} };
        return card;
      },
      closeCanvasCard: () => { throw new Error('close-card-boom'); },
    });
    const bA = { id: 'b-a', title: 'A', blocks: [{ id: 'a1', type: 'callout', title: 'A', body: 'A' }] };
    const bB = { id: 'b-b', title: 'B', displayMode: 'spatial-canvas', blocks: [{ id: 'b1', type: 'callout', title: 'B', body: 'B' }] };
    assert.equal(host.presentLocal(bA, { hostMode: 'canvas' }).ok, true);
    assert.equal(host.presentLocal(bB, { hostMode: 'side-dock' }).ok, true, 'F3-VH2: closeCanvasCard throw must be contained');
    assert.equal(host.getActive()?.id, 'b-b');
    throwCollapse = true;
    assert.doesNotThrow(() => host.collapseFromSpatialCanvas('b-b'), 'F3-VH3: restoreSideDockOnSpatialCollapse throw must be contained');
    assert.equal(probed, 1);
    const pinned = dock.isPinned;
    dock.isPinned = () => { throw new Error('restore-collapse-boom'); };
    assert.doesNotThrow(() => host.collapseFromSpatialCanvas('b-b'));
    assert.equal(host.pinToSideDock(), false);
    dock.isPinned = pinned;
    host.dispose();
  }

  // F3-ON3b: non-changeId copy error banner clears when retry succeeds
  {
    let nextOk = false;
    const h = makeOntologyHarness({ openBrief: () => ({ ok: true }), copyText: () => nextOk });
    try {
      h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await flush();
      const copyBtn = h.stage.querySelector('[data-testid="ontology-human-copy-summary"]');
      copyBtn.onclick({ stopPropagation() {} });
      assert.equal(h.stage.querySelector('[data-testid="ontology-human-banner-status"]')?.dataset?.tone, 'error');
      nextOk = true;
      h.stage.querySelector('[data-testid="ontology-human-copy-summary"]').onclick({ stopPropagation() {} });
      assert.equal(Boolean(h.stage.querySelector('[data-testid="ontology-human-banner-status"]')), false, 'F3-ON3b: non-changeId copy error banner must clear on retry success');
    } finally {
      h.cleanup();
    }
  }
});

test('F3: provenance timer, banner identity and revert', async () => {
  let result = true;
  const h = makeOntologyHarness({ openBrief: () => ({ ok: false }), copyText: () => result });
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const click = n => h.stage.querySelector(`[data-testid="ontology-human-${n}"]`).onclick({ stopPropagation() {} });
  try {
    const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    await flush();
    const v = card._ontologyState._mapV2;
    click('entry');
    click('prov-copy');
    const first = v.copiedItemKey;
    assert.ok(first && v.copiedItemTimer);
    h.stage.querySelectorAll('[data-testid="ontology-human-topic"]').find(e => e.dataset.subjectId === 'subj-beta').onclick({ stopPropagation() {} });
    click('entry');
    assert.notEqual(v.humanSelectedKey, first);
    result = false;
    click('prov-copy');
    assert.equal(v.copiedItemKey, first);
    assert.ok(v.copiedItemTimer);
    for (const fn of [...h.timers.values()]) fn();
    assert.equal(v.copiedItemKey, null);
    v.bannerNote = { text: '확정 완료', tone: 'ok', changeId: 'chg-undo-1' };
    click('brief-summary');
    assert.equal(v._secondaryBannerNote.forChangeId, 'chg-undo-1');
    assert.ok(h.stage.querySelector('[data-testid="ontology-human-banner-secondary"]'));
    const fetchBefore = globalThis.fetch;
    globalThis.fetch = async u => String(u).endsWith('log/revert')
      ? { ok: true, status: 200, json: async () => ({ status: 'reverted' }) } : fetchBefore(u);
    click('banner-undo');
    await flush();
    assert.equal(v._secondaryBannerNote, null);
    assert.equal(v.bannerNote.text, MapV2.ONTOLOGY_AGENCY_TEXT.revertDone);
  } finally { h.cleanup(); }
});
