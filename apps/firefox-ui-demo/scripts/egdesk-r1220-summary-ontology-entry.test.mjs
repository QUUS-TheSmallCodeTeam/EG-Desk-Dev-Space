import test from 'node:test';
import assert from 'node:assert/strict';

import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

function makeNode(tag, props = {}, ...children) {
  const listeners = new Map();
  const classes = new Set();
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    attrs: {},
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: false,
    disabled: false,
    value: '',
    _text: '',
    classList: {
      add(...cs) { cs.forEach((c) => c && classes.add(c)); },
      remove(...cs) { cs.forEach((c) => classes.delete(c)); },
      contains(c) { return classes.has(c); },
      toggle(c, f) { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    get textContent() { return this.children.length ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') : this._text; },
    set textContent(v) { this.children = []; this._text = String(v ?? ''); },
    setAttribute(k, v) {
      this.attrs[k] = String(v);
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; },
    appendChild(child) {
      if (child && typeof child === 'object') child.parentNode = this;
      this.children.push(child);
      return child;
    },
    append(...kids) {
      for (const k of kids) this.appendChild(k);
    },
    replaceChildren(...kids) {
      this.children = [];
      this._text = '';
      for (const k of kids) this.appendChild(k);
    },
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      const event = { target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...(ev || {}) };
      if (event.type === 'click' && typeof this.onclick === 'function') this.onclick(event);
      for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      return true;
    },
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c && typeof c === 'object' && typeof c.contains === 'function' && c.contains(target));
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '.egd-ontology-card' && cur.classList?.contains?.('egd-ontology-card')) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      const classMatch = /^\.([A-Za-z0-9_-]+)$/.exec(sel);
      const visit = (n) => {
        if (!n || typeof n !== 'object') return;
        for (const c of n.children || []) {
          if (!c || typeof c !== 'object') continue;
          if (testIdMatch && c.dataset?.testid === testIdMatch[1]) out.push(c);
          else if (classMatch && c.classList?.contains?.(classMatch[1])) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    focus() { if (node.ownerDocument) node.ownerDocument.activeElement = node; },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') node.className = v;
    else if (k === 'data' && v && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        node.dataset[dk] = String(dv);
        node.attrs[`data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`] = String(dv);
      }
    } else if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
    else if (k === 'hidden') { node.hidden = Boolean(v); if (v) node.attrs.hidden = ''; }
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k === 'onclick' || k === 'oninput' || k === 'onkeydown') node[k] = v;
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  for (const ch of children.flat()) {
    if (ch === null || ch === undefined || ch === false) continue;
    if (typeof ch === 'string' || typeof ch === 'number') node.appendChild(String(ch));
    else node.appendChild(ch);
  }
  return node;
}

function twoTopicGraph() {
  return {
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
      { id: 'fact-b1', type: 'fact', subjectId: 'subj-beta', label: '매일 새벽 3시 백업', value: '매일 새벽 3시 백업', timeSlice: 'present', layer: 'virtual', updatedAt: '2026-12-20T09:00:00Z' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
  };
}

function createHarness({
  graph = twoTopicGraph(),
  onOpenVisualBrief,
  copyText,
  navigatorClipboard,
  mapV2Override = null,
} = {}) {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;

  const timers = new Map();
  let timerSeq = 1;
  globalThis.setTimeout = (fn, ms) => {
    const id = timerSeq++;
    timers.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = (id) => { timers.delete(id); };

  const fakeDoc = {
    activeElement: null,
    body: makeNode('body'),
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; },
  };
  const el = (tag, props = {}, ...children) => {
    const n = makeNode(tag, props, ...children);
    n.ownerDocument = fakeDoc;
    return n;
  };
  const root = el('div', { class: 'egd-canvas-card egd-ontology-card' });
  const body = el('div', { class: 'egd-card-body' });
  const identity = el('div');
  root.appendChild(identity);
  root.appendChild(body);
  fakeDoc.body.appendChild(root);

  const cleanups = [];
  const profileId = 'a'.repeat(64);
  globalThis.document = fakeDoc;
  globalThis.fetch = async (u) => ({
    ok: true,
    status: 200,
    headers: { get: () => profileId },
    json: async () => (String(u).endsWith('egdesk-ontology-binding.json')
      ? { version: 1, profileId, token: 'b'.repeat(64) }
      : graph),
  });
  if (navigatorClipboard !== undefined) {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: navigatorClipboard === null ? {} : { clipboard: navigatorClipboard },
    });
  }

  const mapMod = mapV2Override || MapV2;
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ...(onOpenVisualBrief ? { onOpenVisualBrief } : {}),
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 920, height: 640 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology' }),
    spawnDeskWindowShell: () => ({
      root,
      slots: { identity, content: body },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
    ontologyRecordLinks: {
      mapV2Module: () => mapMod,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
      ...(copyText !== undefined ? { copyText } : {}),
    },
  });

  const restore = () => {
    cleanups.forEach((fn) => { try { fn(); } catch {} });
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    else delete globalThis.navigator;
  };

  const flushMicrotasks = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };

  const fireAllTimers = () => {
    for (const [id, entry] of [...timers.entries()]) {
      timers.delete(id);
      entry.fn();
    }
  };

  return { zone, root, body, fakeDoc, timers, flushMicrotasks, fireAllTimers, restore };
}

test('Overview & subject visual brief: null payload, {ok:false}, undefined, throw, and rejected Promise never claim success or close overflow menu', async () => {
  // 1. Overview builder returns null -> handler MUST NOT be called, menu stays open, error banner shown
  let calls = 0;
  const nullBuilderMod = { ...MapV2, buildOverviewVisualBrief: () => null, buildSubjectVisualBrief: () => null };
  const h1 = createHarness({
    mapV2Override: nullBuilderMod,
    onOpenVisualBrief: () => { calls += 1; return { ok: true }; },
  });
  try {
    h1.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    await h1.flushMicrotasks();

    // Open overflow menu -> click overview brief
    h1.body.querySelector('[data-testid="ontology-human-more"]').onclick({ stopPropagation() {} });
    assert.equal(h1.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden, false);
    h1.body.querySelector('[data-testid="ontology-human-overview-brief"]').onclick({ stopPropagation() {} });
    assert.equal(calls, 0, 'null payload must not invoke openBriefHandler');
    assert.equal(
      h1.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden,
      false,
      'overflow menu stays open on null payload so user can access export',
    );
    const nullBanner = h1.body.querySelector('[data-testid="ontology-human-banner-status"]');
    assert.ok(nullBanner && nullBanner.dataset.tone === 'error', 'null payload surfaces error banner');
  } finally {
    h1.restore();
  }

  // 2. Handler returns { ok: false, brief: { id: 'x' } } -> failure (menu stays open, error banner shown)
  let returnMode = 'ok-false';
  const h2 = createHarness({
    onOpenVisualBrief: () => {
      if (returnMode === 'ok-false') return { ok: false, brief: { id: 'fake' }, reason: 'mount-failed' };
      if (returnMode === 'undefined') return undefined;
      if (returnMode === 'throw') throw new Error('boom');
      if (returnMode === 'reject') return Promise.reject(new Error('async-boom'));
      return { ok: true };
    },
  });
  try {
    const card2 = h2.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    await h2.flushMicrotasks();

    for (const mode of ['ok-false', 'undefined', 'throw', 'reject']) {
      returnMode = mode;
      if (h2.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden) {
        h2.body.querySelector('[data-testid="ontology-human-more"]').onclick({ stopPropagation() {} });
      }
      h2.body.querySelector('[data-testid="ontology-human-overview-brief"]').onclick({ stopPropagation() {} });
      await h2.flushMicrotasks();
      assert.equal(
        h2.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden,
        false,
        `overview menu must remain open on ${mode}`,
      );
      const errBanner = h2.body.querySelector('[data-testid="ontology-human-banner-status"]');
      assert.ok(errBanner && errBanner.dataset.tone === 'error', `error banner shown on ${mode}`);
    }

    // 3. Existing changeId Undo banner must NOT be overwritten when brief open fails
    const v2 = card2._ontologyState._mapV2;
    v2.bannerNote = { text: '확정 완료', tone: 'ok', changeId: 'chg-undo-1' };
    returnMode = 'ok-false';
    h2.body.querySelector('[data-testid="ontology-human-brief-summary"]').onclick({ stopPropagation() {} });
    await h2.flushMicrotasks();
    assert.equal(v2.bannerNote?.changeId, 'chg-undo-1', 'brief open failure preserves existing changeId undo banner');
    assert.ok(h2.body.querySelector('[data-testid="ontology-human-banner-undo"]'), 'undo button stays mounted');

    // 4. Success ({ ok: true }) closes overflow menu cleanly
    returnMode = 'ok-true';
    if (h2.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden) {
      h2.body.querySelector('[data-testid="ontology-human-more"]').onclick({ stopPropagation() {} });
    }
    h2.body.querySelector('[data-testid="ontology-human-overview-brief"]').onclick({ stopPropagation() {} });
    await h2.flushMicrotasks();
    assert.equal(h2.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden, true, 'overview menu closes on ok:true');
  } finally {
    h2.restore();
  }
});

test('Ontology 3 copy actions: missing clipboard, rejection, non-true injected return, and sync throw never show copied state', async () => {
  // Case A: navigator.clipboard absent
  const hAbsent = createHarness({ navigatorClipboard: null });
  try {
    hAbsent.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    await hAbsent.flushMicrotasks();

    // Subject summary copy
    hAbsent.body.querySelector('[data-testid="ontology-human-copy-summary"]').onclick({ stopPropagation() {} });
    await hAbsent.flushMicrotasks();
    assert.equal(hAbsent.body.querySelector('[data-testid="ontology-human-copy-summary"]').dataset.copied, 'false');
    assert.equal(hAbsent.timers.size, 0, 'failed copy must not schedule 1600ms reset timer');

    // Export all MD copy -> menu stays open, no success banner
    hAbsent.body.querySelector('[data-testid="ontology-human-more"]').onclick({ stopPropagation() {} });
    hAbsent.body.querySelector('[data-testid="ontology-human-export-md"]').onclick({ stopPropagation() {} });
    await hAbsent.flushMicrotasks();
    assert.equal(hAbsent.body.querySelector('[data-testid="ontology-human-more-menu"]').hidden, false, 'export menu stays open on failure');
    assert.equal(hAbsent.body.querySelector('[data-testid="ontology-human-banner-status"]')?.dataset?.tone, 'error');

    // Provenance single-fact copy -> dataset.copied stays false, no timer
    const entry = hAbsent.body.querySelectorAll('.egd-ontology-human-entry')[0];
    entry.onclick({ stopPropagation() {} });
    hAbsent.body.querySelector('[data-testid="ontology-human-prov-copy"]').onclick({ stopPropagation() {} });
    await hAbsent.flushMicrotasks();
    assert.equal(hAbsent.body.querySelector('[data-testid="ontology-human-prov-copy"]').dataset.copied, 'false');
    assert.equal(hAbsent.timers.size, 0, 'failed provenance copy must not schedule timer');
  } finally {
    hAbsent.restore();
  }

  // Case B: injected copyText returns non-true (number / undefined / false) or throws -> never succeeds
  for (const badReturn of [0, 1, undefined, null, false, 'throw', 'reject']) {
    const hBad = createHarness({
      copyText: () => {
        if (badReturn === 'throw') throw new Error('denied');
        if (badReturn === 'reject') return Promise.reject(new Error('denied'));
        return badReturn;
      },
    });
    try {
      hBad.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
      await hBad.flushMicrotasks();
      hBad.body.querySelector('[data-testid="ontology-human-copy-summary"]').onclick({ stopPropagation() {} });
      await hBad.flushMicrotasks();
      assert.equal(
        hBad.body.querySelector('[data-testid="ontology-human-copy-summary"]').dataset.copied,
        'false',
        `injected copyText returning ${String(badReturn)} must not mark copied`,
      );
    } finally {
      hBad.restore();
    }
  }
});

test('Ontology copy concurrency, stale response guard, focus preservation, and changeId Undo protection', async () => {
  // 1. Two concurrent subject copy requests: request 1 resolves late AFTER request 2 rejects -> must stay NOT copied
  const resolvers = [];
  const hRace = createHarness({
    navigatorClipboard: {
      writeText: () => new Promise((resolve, reject) => { resolvers.push({ resolve, reject }); }),
    },
  });
  try {
    const card = hRace.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    await hRace.flushMicrotasks();

    const btn1 = hRace.body.querySelector('[data-testid="ontology-human-copy-summary"]');
    btn1.onclick({ stopPropagation() {} });
    btn1.onclick({ stopPropagation() {} });
    assert.equal(resolvers.length, 2);

    // Move user focus to search input while async copy is in flight
    const searchInput = hRace.body.querySelector('[data-testid="ontology-human-search"]');
    if (searchInput) hRace.fakeDoc.activeElement = searchInput;

    // Second request fails first, then first request resolves late
    resolvers[1].reject(new Error('denied'));
    await hRace.flushMicrotasks();
    assert.equal(hRace.body.querySelector('[data-testid="ontology-human-copy-summary"]').dataset.copied, 'false');
    resolvers[0].resolve(undefined);
    await hRace.flushMicrotasks();
    assert.equal(
      hRace.body.querySelector('[data-testid="ontology-human-copy-summary"]').dataset.copied,
      'false',
      'stale first copy resolve must not overwrite newer failure',
    );
    if (searchInput) {
      assert.equal(hRace.fakeDoc.activeElement?.dataset?.testid, 'ontology-human-search', 'async copy settle must not steal focus from search input');
    }

    // 2. Selecting an item and copying a fact must preserve an existing changeId Undo banner
    const v2 = card._ontologyState._mapV2;
    v2.bannerNote = { text: '충돌 확정됨', tone: 'ok', changeId: 'chg-undo-1' };
    const entry = hRace.body.querySelectorAll('.egd-ontology-human-entry')[0];
    entry.onclick({ stopPropagation() {} });
    assert.equal(v2.bannerNote?.changeId, 'chg-undo-1', 'selecting item must not clear active changeId undo banner');

    // Provenance copy succeeds asynchronously (via platform Promise<void>)
    const provBtn = hRace.body.querySelector('[data-testid="ontology-human-prov-copy"]');
    provBtn.onclick({ stopPropagation() {} });
    resolvers[2].resolve(undefined);
    await hRace.flushMicrotasks();
    assert.equal(hRace.body.querySelector('[data-testid="ontology-human-prov-copy"]').dataset.copied, 'true');
    assert.equal(v2.bannerNote?.changeId, 'chg-undo-1', 'provenance copy must not overwrite changeId undo banner');
    assert.ok(hRace.body.querySelector('[data-testid="ontology-human-banner-undo"]'), 'undo button remains visible after copy');

    // 3. 1600ms expiry updates live provenance button in current DOM without stale closure
    hRace.fireAllTimers();
    assert.equal(
      hRace.body.querySelector('[data-testid="ontology-human-prov-copy"]').dataset.copied,
      'false',
      '1600ms expiry resets live provenance button in current DOM',
    );
  } finally {
    hRace.restore();
  }
});

test('Ontology 1600ms summary copy expiry preserves live search input DOM node and stale async brief settle after view change is ignored', async () => {
  let resolveBrief = null;
  const h = createHarness({
    copyText: () => true,
    onOpenVisualBrief: () => new Promise((resolve) => { resolveBrief = resolve; }),
  });
  try {
    const card = h.zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    await h.flushMicrotasks();

    // 1. Copy summary -> 1600ms expiry updates button in place WITHOUT replacing search input node
    h.body.querySelector('[data-testid="ontology-human-copy-summary"]').onclick({ stopPropagation() {} });
    assert.equal(h.body.querySelector('[data-testid="ontology-human-copy-summary"]').dataset.copied, 'true');
    const liveSearchBeforeExpiry = h.body.querySelector('[data-testid="ontology-human-search"]');
    h.fireAllTimers();
    assert.equal(h.body.querySelector('[data-testid="ontology-human-copy-summary"]').dataset.copied, 'false');
    assert.equal(
      h.body.querySelector('[data-testid="ontology-human-search"]'),
      liveSearchBeforeExpiry,
      '1600ms copy reset must update button in place without replacing search input DOM node',
    );

    // 2. Overview brief opens async -> user closes menu / supersedes before failure settles -> stale failure ignored
    h.body.querySelector('[data-testid="ontology-human-more"]').onclick({ stopPropagation() {} });
    h.body.querySelector('[data-testid="ontology-human-overview-brief"]').onclick({ stopPropagation() {} });
    assert.equal(typeof resolveBrief, 'function');
    const v2 = card._ontologyState._mapV2;
    v2.humanMoreOpen = false;
    v2.bannerNote = null;
    v2._briefOpenSeq += 1; // superseded by newer action
    resolveBrief({ ok: false });
    await h.flushMicrotasks();
    assert.equal(v2.humanMoreOpen, false, 'stale brief failure must not reopen closed menu');
    assert.equal(v2.bannerNote, null, 'stale brief failure must not set error banner');

    // 3. Conflict filter must NOT be flipped to 'all' by non-mutating copy banner
    v2.humanFilter = 'conflicts';
    const entry = h.body.querySelectorAll('.egd-ontology-human-entry')[0];
    entry.onclick({ stopPropagation() {} });
    h.body.querySelector('[data-testid="ontology-human-prov-copy"]').onclick({ stopPropagation() {} });
    assert.equal(v2.humanFilter, 'conflicts', 'copy banner must not flip humanFilter from conflicts to all');
  } finally {
    h.restore();
  }
});
