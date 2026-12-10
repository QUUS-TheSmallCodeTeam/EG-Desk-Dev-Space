import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import vm from 'node:vm';

import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import {
  buildSpatialBriefChatPrompt,
  createSpatialBriefController,
} from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { guardBridgeRequest, sendJson, setBridgeCors } from '../helper/codex-bridge-http.mjs';
import {
  createLocalQuotaWindowStore,
  createResourceUtilizationHttpHandler,
} from '../helper/resource-utilization.mjs';
import { readSurfaceSource } from './egdesk-surface-source.mjs';

const HOUR_MS = 60 * 60 * 1000;

function makeCaptureBubbleDom() {
  const docListeners = [];

  function removeFromParent(node) {
    if (!node?.parentNode) return;
    const arr = node.parentNode.children;
    const idx = arr.indexOf(node);
    if (idx >= 0) arr.splice(idx, 1);
    node.parentNode = null;
  }

  function makeNode(ns, tagName) {
    const attrs = new Map();
    const listeners = [];
    const node = {
      namespaceURI: ns,
      tagName: String(tagName).toUpperCase(),
      localName: String(tagName).toLowerCase(),
      nodeType: 1,
      children: [],
      parentNode: null,
      ownerDocument: null,
      dataset: {},
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      isConnected: true,
      setAttribute(k, v) {
        const s = String(v);
        attrs.set(k, s);
        if (k === 'class') this.className = s;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = s;
        }
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete this.dataset[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        removeFromParent(child);
        child.parentNode = this;
        child.ownerDocument = doc;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        removeFromParent(child);
        child.parentNode = this;
        child.ownerDocument = doc;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() {
        removeFromParent(this);
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn, options) {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        listeners.push({ type, fn, capture });
      },
      removeEventListener(type, fn, options) {
        const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
        const idx = listeners.findIndex(l => l.type === type && l.fn === fn && l.capture === capture);
        if (idx >= 0) listeners.splice(idx, 1);
      },
      focus() {
        doc.activeElement = this;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (matchesSimpleSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      _listeners: listeners,
    };
    node.ownerDocument = doc;
    return node;
  }

  function matchesSimpleSelector(el, sel) {
    const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attrMatch) {
      const val = el.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    if (sel.startsWith('.')) {
      const cls = sel.slice(1);
      return String(el.className || '').split(/\s+/).includes(cls);
    }
    return el.localName === sel.toLowerCase();
  }

  const doc = {
    activeElement: null,
    defaultView: null,
    createElementNS(ns, tag) {
      return makeNode(ns, tag);
    },
    createElement(tag) {
      return makeNode('http://www.w3.org/1999/xhtml', tag);
    },
    addEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      docListeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, options) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === capture);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
    dispatchEventOn(target, type, extra = {}) {
      let stopped = false;
      const ev = {
        type,
        target,
        currentTarget: null,
        button: 0,
        clientX: 0,
        clientY: 0,
        preventDefault() {},
        stopPropagation() { stopped = true; },
        ...extra,
      };
      const path = [];
      let cur = target;
      while (cur) {
        path.push(cur);
        cur = cur.parentNode;
      }
      // Capture phase: doc -> ancestors -> target
      for (const l of [...docListeners]) {
        if (l.type === type && l.capture) {
          ev.currentTarget = doc;
          l.fn(ev);
        }
      }
      if (stopped) return ev;
      for (let i = path.length - 1; i >= 0; i -= 1) {
        const node = path[i];
        for (const l of [...(node._listeners || [])]) {
          if (l.type === type && l.capture) {
            ev.currentTarget = node;
            l.fn(ev);
          }
        }
        if (stopped) return ev;
      }
      // Bubble phase: target -> ancestors -> doc
      for (let i = 0; i < path.length; i += 1) {
        const node = path[i];
        for (const l of [...(node._listeners || [])]) {
          if (l.type === type && !l.capture) {
            ev.currentTarget = node;
            l.fn(ev);
          }
        }
        if (stopped) return ev;
      }
      for (const l of [...docListeners]) {
        if (l.type === type && !l.capture) {
          ev.currentTarget = doc;
          l.fn(ev);
        }
      }
      return ev;
    },
    _docListeners: docListeners,
  };

  const worldLayer = makeNode('http://www.w3.org/1999/xhtml', 'div');
  const edgeLayer = makeNode('http://www.w3.org/1999/xhtml', 'div');
  return { doc, worldLayer, edgeLayer };
}

function makeSampleBrief(id = 'brief-h8') {
  return {
    id,
    title: '하드닝 테스트 브리프',
    summary: '회귀 테스트용 브리프입니다.',
    layoutMode: 'spatial',
    blocks: [
      { id: 'hero-1', type: 'hero', headline: '핵심 요약', summary: '첫 번째 노드' },
      { id: 'metrics-1', type: 'metrics', title: '지표', items: [{ label: '상태', value: '정상' }] },
    ],
  };
}

// ============================================================================
// P1 #1: Settings Tab 1 local quota - no sync recursion, no initial offline
// flash, offline '다시 확인' recovery without SSE, and card.isConnected guard
// ============================================================================
test('P1 #1: Settings local quota defers initial load (no sync recursion), avoids offline flash, recovers on refresh while SSE offline, and guards disconnected card', async () => {
  const source = readSurfaceSource();
  const start = source.indexOf('const localQuotas = {');
  const end = source.indexOf('// --- Agent 관리:', start);
  assert.ok(start > 0 && end > start, 'localQuotas block exists in eg-desk-surface.uc.js');
  const fragment = source.slice(start, end);

  const fakeEl = (tag, props = {}, ...children) => ({
    tag,
    props,
    data: props.data || {},
    value: props.value ?? '',
    children: children.flat().filter(c => c != null),
    focus() {},
  });
  const walk = (node, list = []) => {
    if (!node || typeof node === 'string') return list;
    list.push(node);
    for (const ch of node.children || []) walk(ch, list);
    return list;
  };

  let bridgeState = 'connecting';
  let offlineFetch = false;
  let pendingResolve = null;
  const requests = [];
  const state = { codex: { connected: false } };
  const card = { isConnected: true, querySelector: () => null };

  let renderDepth = 0;
  let maxRenderDepth = 0;
  let renderCount = 0;
  let rendered = null;

  const fakeFetch = (url, init = {}) => {
    requests.push({ method: (init.method || 'GET').toUpperCase(), url });
    if (offlineFetch) return Promise.reject(new Error('ECONNREFUSED'));
    return new Promise((resolve) => {
      pendingResolve = () => resolve({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          quotas: [
            {
              id: 'claude-weekly',
              provider: 'claude',
              window: 'weekly',
              label: 'Claude 주간',
              remainingPct: 70,
              remainingRatio: 0.7,
              resetsAtMs: Date.now() + 8 * HOUR_MS,
              isExpiring: true,
            },
          ],
        }),
      });
    });
  };

  let api;
  const renderAccountTab = () => {
    renderDepth += 1;
    if (renderDepth > maxRenderDepth) maxRenderDepth = renderDepth;
    renderCount += 1;
    try {
      rendered = api.renderLocalQuotaSection();
    } finally {
      renderDepth -= 1;
    }
  };

  api = vm.runInNewContext(
    `${fragment}\n({ renderLocalQuotaSection, localQuotas, loadLocalQuotas, redrawLocalQuotas });`,
    {
      AccountSettingsView,
      el: fakeEl,
      state,
      card,
      activeTab: 'account',
      codexBridgeNotice: () => ({ state: state.codex.connected ? 'online' : bridgeState }),
      renderAccountTab,
      resolveResourceUtilizationUrl: (p) => `http://127.0.0.1:39218${p}`,
      notifyResourceUtilizationChanged: async () => {},
      fetch: fakeFetch,
      queueMicrotask,
      window: { setTimeout: () => 1, clearTimeout: () => {} },
      AbortController,
    },
    { filename: 'eg-desk-surface.uc.js (P1 #1)' },
  );

  // (a) Initial render while bridge is connecting: zero sync recursion, zero offline flash
  renderAccountTab();
  assert.equal(maxRenderDepth, 1, 'renderAccountTab must never recurse synchronously');
  assert.equal(requests.length, 0, 'initial GET is deferred to microtask');
  assert.equal(rendered.data.state, 'loading', 'initial connecting render must show loading, not offline flash');

  // Drain microtask -> fetch starts, resolve it -> ready
  await Promise.resolve();
  assert.equal(requests.length, 1);
  assert.equal(typeof pendingResolve, 'function');
  pendingResolve();
  pendingResolve = null;
  await new Promise(r => setImmediate(r));
  assert.equal(rendered.data.state, 'ready');

  // (b) Bridge SSE is offline (bridgeOffline === true), user opens offline state then clicks '다시 확인'
  bridgeState = 'offline';
  state.codex.connected = false;
  offlineFetch = true;
  await api.loadLocalQuotas({ showError: true });
  assert.equal(rendered.data.state, 'offline');
  let nodes = walk(rendered);
  assert.equal(nodes.find(n => n.data.testid === 'settings-local-quota-add').props.disabled, 'true');

  // Now bridge HTTP is back up while SSE is still offline (state.codex.connected === false, bridgeState === 'offline')
  offlineFetch = false;
  const refreshBtn = nodes.find(n => n.data.testid === 'settings-local-quotas-refresh');
  assert.ok(refreshBtn, '다시 확인 button rendered in offline state');
  refreshBtn.props.onclick();
  assert.equal(rendered.data.state, 'loading', 'clicking 다시 확인 immediately shows loading instead of offline');
  pendingResolve();
  pendingResolve = null;
  await new Promise(r => setImmediate(r));
  assert.equal(rendered.data.state, 'ready', '다시 확인 cleanly recovers to ready without waiting for SSE');
  nodes = walk(rendered);
  assert.equal(nodes.find(n => n.data.testid === 'settings-local-quota-add').props.disabled, null, 'add button re-enabled after recovery');

  // (c) Disconnected card guard: closing card stops redrawLocalQuotas from re-rendering
  const countBeforeDisconnect = renderCount;
  card.isConnected = false;
  api.redrawLocalQuotas();
  assert.equal(renderCount, countBeforeDisconnect, 'redrawLocalQuotas must no-op when card.isConnected === false');
});

// ============================================================================
// P1 #2: Spatial Brief collapse -> re-expand preserves user [연결] arrows
// ============================================================================
test('P1 #2: Spatial Brief collapse() -> expand() preserves ad-hoc attachedCardRefs arrows and clears them on detach/clear/dispose', () => {
  const { doc, worldLayer, edgeLayer } = makeCaptureBubbleDom();
  const brief = makeSampleBrief('brief-persist-links');
  const extCardV1 = { id: 'card-ext-1', kind: 'browser', title: '참고 문서', x: 960, y: 120, width: 320, height: 220 };
  const extCardV2 = { id: 'card-ext-1', kind: 'browser', title: '참고 문서', x: 1120, y: 260, width: 320, height: 220 };

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    listOpenCanvasCards: () => [extCardV1],
  });

  const expanded1 = ctrl.expand(brief, { openCanvasCards: [extCardV1] });
  const nodeId = expanded1.plan.nodes[0].nodeId;

  const attached = ctrl.attachExternalCardRef(brief.id, nodeId, extCardV1);
  assert.equal(attached.ok, true);
  assert.equal(
    expanded1.plan.edges.filter(e => e.kind === 'card-ref' && e.targetCardId === 'card-ext-1').length,
    1,
  );

  // Collapse to Mode A card
  const collapsed = ctrl.collapse(brief.id);
  assert.equal(collapsed.collapsed, true);
  assert.deepEqual(ctrl.getState().expandedBriefIds, []);

  // Re-expand with moved external card geometry -> arrow must survive and point to updated rect
  const expanded2 = ctrl.expand(brief, { openCanvasCards: [extCardV2] });
  const restoredEdges = expanded2.plan.edges.filter(e => e.kind === 'card-ref' && e.targetCardId === 'card-ext-1');
  assert.equal(restoredEdges.length, 1, 'ad-hoc [연결] edge survives collapse -> expand');
  assert.equal(restoredEdges[0].targetCardRect.x, 1120);
  assert.equal(restoredEdges[0].targetCardRect.y, 260);
  const svgCardRefEdges = expanded2.svgEl
    .querySelectorAll('.egd-brief-spatial-edge')
    .filter(el => el.getAttribute('data-edge-kind') === 'card-ref');
  assert.equal(svgCardRefEdges.length, 1, 'restored edge is mounted in SVG DOM');

  // Detach -> collapse -> expand must NOT resurrect detached link
  const detached = ctrl.detachExternalCardRef(brief.id, nodeId, 'card-ext-1');
  assert.equal(detached.ok, true);
  ctrl.collapse(brief.id);
  const expanded3 = ctrl.expand(brief, { openCanvasCards: [extCardV2] });
  assert.equal(
    expanded3.plan.edges.filter(e => e.kind === 'card-ref' && e.targetCardId === 'card-ext-1').length,
    0,
    'detached link stays removed across collapse -> expand',
  );

  // Re-attach then clear() / dispose() must wipe persisted refs
  ctrl.attachExternalCardRef(brief.id, nodeId, extCardV2);
  ctrl.clear();
  const expanded4 = ctrl.expand(brief, { openCanvasCards: [extCardV2] });
  assert.equal(
    expanded4.plan.edges.filter(e => e.kind === 'card-ref').length,
    0,
    'clear() wipes persistedAttachedCardRefsByBrief',
  );

  ctrl.attachExternalCardRef(brief.id, nodeId, extCardV2);
  ctrl.dispose();
  const expanded5 = ctrl.expand(brief, { openCanvasCards: [extCardV2] });
  assert.equal(
    expanded5.plan.edges.filter(e => e.kind === 'card-ref').length,
    0,
    'dispose() wipes persistedAttachedCardRefsByBrief',
  );
});

// ============================================================================
// P1 #3: Ontology resource timeline async fetch race on debug switch / refresh
// ============================================================================
test('P1 #3: Ontology resource timeline in-flight fetch is invalidated by debugToggleBtn, humanRefreshBtn, and stage disconnect', async (t) => {
  const makeEl = (tag, opts = {}, ...children) => {
    const attrs = new Map();
    const listeners = new Map();
    const clsSet = new Set(String(opts.class || '').split(/\s+/).filter(Boolean));
    let text = '';
    const elObj = {
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      dataset: { ...(opts.data || {}) },
      props: opts,
      style: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      isConnected: true,
      hidden: false,
      disabled: Boolean(opts.disabled),
      clientWidth: 860,
      scrollTop: 0,
      scrollLeft: 0,
      value: opts.value || '',
      get textContent() {
        if (!this.children.length) return text;
        return this.children.map(c => (c.nodeType === 3 ? c.textContent : c.textContent)).join('');
      },
      set textContent(v) {
        text = String(v ?? '');
        for (const ch of this.children) ch.parentNode = null;
        this.children.length = 0;
      },
      classList: {
        add: (...c) => c.forEach(x => clsSet.add(x)),
        remove: (...c) => c.forEach(x => clsSet.delete(x)),
        contains: (c) => clsSet.has(c),
      },
      get className() { return [...clsSet].join(' '); },
      set className(v) { clsSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(x => clsSet.add(x)); },
      appendChild(ch) {
        if (ch == null || ch === false) return ch;
        if (typeof ch === 'string' || typeof ch === 'number') {
          this.children.push({ nodeType: 3, textContent: String(ch), parentNode: elObj });
          return ch;
        }
        ch.parentNode = elObj;
        ch.ownerDocument = elObj.ownerDocument;
        this.children.push(ch);
        return ch;
      },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      replaceChildren(...nodes) { this.children.length = 0; for (const n of nodes) this.appendChild(n); },
      remove() {
        if (this.parentNode) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'hidden') this.hidden = true; },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); if (k === 'hidden') this.hidden = false; },
      closest(sel) {
        for (const s of sel.split(',').map(x => x.trim())) {
          let cur = elObj;
          while (cur) {
            if (s.startsWith('.') && cur.classList?.contains?.(s.slice(1))) return cur;
            cur = cur.parentNode;
          }
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === elObj) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(f => f !== fn)); },
      focus() {},
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (ch.nodeType !== 3) {
              const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
              if (m && ch.dataset?.testid === m[1]) res.push(ch);
              else if (sel.startsWith('.') && ch.classList?.contains?.(sel.slice(1))) res.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return res;
      },
    };
    for (const [k, v] of Object.entries(opts || {})) {
      if (v === undefined || v === null || k === 'class' || k === 'data' || k === 'id' || k === 'style') continue;
      if (k.startsWith('on') && typeof v === 'function') elObj[k] = v;
      else attrs.set(k, String(v));
    }
    if (opts.style && typeof opts.style === 'object') Object.assign(elObj.style, opts.style);
    for (const ch of children.flat()) elObj.appendChild(ch);
    return elObj;
  };

  const settled = async () => {
    for (let i = 0; i < 6; i += 1) await new Promise(r => setImmediate(r));
  };

  const makeGraph = (factLabel) => ({
    schemaVersion: 3,
    mapV2: true,
    sourceRoot: 'ontology',
    sourceHash: `hash-${factLabel}`,
    nodes: [
      {
        id: 'subj-1',
        label: '프로젝트 A',
        type: 'world_subject',
        layer: 'virtual',
        summary: '요약',
        aliases: [],
        abbreviations: {},
        path: 'ontology/concepts/subj-1.md',
        ontologyPath: 'concepts/subj-1.md',
        relations: {},
        relationEdges: [],
        viewCells: [],
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '# 프로젝트 A',
      },
      {
        id: `fact-${factLabel}`,
        type: 'fact',
        layer: 'virtual',
        label: factLabel,
        value: factLabel,
        about: 'subj-1',
        subjectId: 'subj-1',
        timeSlice: 'present',
        path: `ontology/facts/${factLabel}.md`,
        ontologyPath: `facts/${factLabel}.md`,
        body: factLabel,
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
      },
    ],
    edges: [
      { id: `e-${factLabel}`, source: `fact-${factLabel}`, target: 'subj-1', relation: 'about' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
  });

  const graphV1 = makeGraph('OLD_GRAPH_FACT');
  const graphV2 = makeGraph('NEW_REFRESHED_FACT');
  const resourceGraph = {
    ...makeGraph('STALE_RESOURCE_FACT'),
    nodes: [
      ...makeGraph('STALE_RESOURCE_FACT').nodes,
      {
        id: 'resource-quota-claude',
        type: 'resource',
        label: 'Claude 주간 한도',
        layer: 'virtual',
        timeSlice: 'future',
        resetsAt: new Date(Date.now() + 90 * 60 * 1000).toISOString(),
        capacity: { usedRatio: 0.4, remainingRatio: 0.6 },
        perishable: true,
        ephemeralResourceProjection: true,
      },
    ],
  };

  const deferredQueue = [];
  const nextDeferred = () => {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    deferredQueue.push({ resolve });
    return promise;
  };

  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
  let activeBaseGraph = graphV1;
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];

  const cardEl = makeEl('div', { id: 'card-onto-h8', class: 'egd-canvas-card egd-ontology-card' });
  const identitySlot = makeEl('div', { class: 'egd-ontology-identity' });
  const cardBody = makeEl('div', { class: 'egd-card-body' });
  const doc = {
    activeElement: null,
    documentElement: makeEl('div'),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt) }),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => { const n = makeEl(tag); n.ownerDocument = doc; return n; },
    createElementNS: (_ns, tag) => { const n = makeEl(tag); n.ownerDocument = doc; return n; },
    addEventListener() {},
    removeEventListener() {},
    defaultView: { CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } },
  };
  cardEl.ownerDocument = doc;
  identitySlot.ownerDocument = doc;
  cardBody.ownerDocument = doc;
  cardEl.appendChild(identitySlot);
  cardEl.appendChild(cardBody);

  globalThis.document = doc;
  globalThis.fetch = async (url) => {
    const u = String(url);
    const makeResp = (payload) => ({
      ok: true,
      status: 200,
      headers: { get: (k) => (k.toLowerCase() === 'x-egdesk-ontology-profile' ? binding.profileId : null) },
      json: async () => payload,
    });
    if (u.endsWith('egdesk-ontology-binding.json') || u.includes('/ontology/binding')) {
      return makeResp({ version: 1, profileId: binding.profileId, token: binding.token });
    }
    return makeResp(activeBaseGraph);
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    bridgeUrl: (u) => u,
    el: makeEl,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onLoadResourceTimeline: () => nextDeferred(),
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      mapV2On: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      designOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 860, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: makeEl,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await settled();

  // (a) Open resource timeline -> switch to Debug/Graph mode before fetch settles
  const timelineBtn = cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]');
  assert.ok(timelineBtn, 'resource timeline toggle pill exists');
  timelineBtn.onclick({ stopPropagation() {} });
  assert.equal(deferredQueue.length, 1);

  const debugBtn = cardBody.querySelector('[data-testid="ontology-human-debug-toggle"]');
  assert.ok(debugBtn, 'debug toggle button exists');
  debugBtn.onclick({ stopPropagation() {}, currentTarget: debugBtn });
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]'), null, 'switched into debug/graph view');

  // Resolve stale in-flight timeline fetch -> must NOT clobber debug/graph view
  deferredQueue.shift().resolve(resourceGraph);
  await settled();
  assert.equal(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'), null, 'stale timeline fetch must not overwrite debug view');
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]'), null, 'card remains in debug/graph view');

  // (b) Return to human view, start timeline fetch on graphV1, then click Refresh loading graphV2
  const backToHumanBtn = cardBody.querySelector('[data-testid="ontology-human-debug-toggle"]');
  assert.ok(backToHumanBtn, 'return-to-human button exists in debug view');
  backToHumanBtn.onclick({ stopPropagation() {} });
  await settled();

  // Turn off timeline if still toggled, then re-open fresh fetch
  const rtBtn2 = cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]');
  if (rtBtn2.getAttribute('aria-pressed') === 'true') {
    rtBtn2.onclick({ stopPropagation() {} });
  }
  const rtBtn3 = cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]');
  rtBtn3.onclick({ stopPropagation() {} });
  assert.equal(deferredQueue.length, 1);

  // Trigger humanRefreshBtn while timeline fetch is still in flight; bridge now returns graphV2
  activeBaseGraph = graphV2;
  const refreshBtn = cardBody.querySelector('[data-testid="ontology-human-refresh"]');
  assert.ok(refreshBtn, 'human refresh button exists');
  await refreshBtn.onclick({ stopPropagation() {} });
  await settled();

  // Stale fetch #2 resolves AFTER refresh updated graph to graphV2
  deferredQueue.shift().resolve(resourceGraph);
  await settled();

  // Switch back to topic tab and verify NEW_REFRESHED_FACT is intact (never overwritten by stale graphV1 closure)
  const rtBtnAfter = cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]');
  if (rtBtnAfter && rtBtnAfter.getAttribute('aria-pressed') === 'true') {
    rtBtnAfter.onclick({ stopPropagation() {} });
    await settled();
  }
  assert.ok(cardBody.textContent.includes('NEW_REFRESHED_FACT'), 'refreshed graphV2 must remain intact after stale timeline fetch settles');
  assert.equal(cardBody.textContent.includes('OLD_GRAPH_FACT'), false, 'stale graphV1 must never overwrite refreshed graphV2');

  // (c) Disconnected stage guard
  const rtBtn4 = cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]');
  rtBtn4.onclick({ stopPropagation() {} });
  assert.equal(deferredQueue.length, 1);
  const stageEl = cardBody.querySelector('.egd-ontology-stage') || cardBody.children[0];
  assert.ok(stageEl, 'ontology stage exists');
  stageEl.isConnected = false;
  const textBeforeDisconnect = stageEl.textContent;
  deferredQueue.shift().resolve(resourceGraph);
  await settled();
  assert.equal(stageEl.textContent, textBeforeDisconnect, 'disconnected stage must ignore late timeline fetch');
});

// ============================================================================
// P2 #4: removeUserNoteCard() purges attachedCardRefs -> zero ghost arrows
// ============================================================================
test('P2 #4: removeUserNoteCard() purges entry & persisted attachedCardRefs so next [+ 메모] never resurrects a ghost arrow', () => {
  const { doc, worldLayer, edgeLayer } = makeCaptureBubbleDom();
  const brief = makeSampleBrief('brief-ghost-arrow');
  const extCard = { id: 'card-ext-9', kind: 'file', title: '설계서', x: 920, y: 180, width: 300, height: 200 };

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    listOpenCanvasCards: () => [extCard],
  });

  ctrl.expand(brief, { openCanvasCards: [extCard] });
  const added1 = ctrl.addUserNoteCard(brief.id, { title: '첫 메모', body: '링크 붙일 메모' });
  assert.equal(added1.ok, true);
  assert.equal(added1.blockId, 'user-note-1');

  const attached = ctrl.attachExternalCardRef(brief.id, added1.nodeId, extCard);
  assert.equal(attached.ok, true);
  assert.equal(
    ctrl.getState().nodesByBrief[brief.id].some(n => n.nodeId === added1.nodeId),
    true,
  );

  const removed = ctrl.removeUserNoteCard(brief.id, 'user-note-1');
  assert.equal(removed.ok, true);
  assert.equal(
    removed.plan.edges.filter(e => e.kind === 'card-ref' && e.fromNodeId === added1.nodeId).length,
    0,
  );

  // Add a brand-new memo card -> reuses user-note-1
  const added2 = ctrl.addUserNoteCard(brief.id, { title: '새 메모', body: '깨끗한 메모' });
  assert.equal(added2.ok, true);
  assert.equal(added2.blockId, 'user-note-1');
  assert.equal(added2.nodeId, added1.nodeId);
  assert.equal(
    added2.plan.edges.filter(e => e.kind === 'card-ref').length,
    0,
    'new memo card reusing user-note-1 must have zero ghost card-ref arrows',
  );

  // Collapse and re-expand -> persistedAttachedCardRefsByBrief must also stay purged
  ctrl.collapse(brief.id);
  const reexpanded = ctrl.expand(added2.plan.brief, { openCanvasCards: [extCard] });
  assert.equal(
    reexpanded.plan.edges.filter(e => e.kind === 'card-ref').length,
    0,
    'persistedAttachedCardRefsByBrief must not resurrect deleted memo arrow on re-expand',
  );
});

// ============================================================================
// P2 #5: tactile .egd-brief-spatial-port stops pointerdown/mousedown and cleans up all doc listeners
// ============================================================================
test('P2 #5: tactile .egd-brief-spatial-port stops pointerdown/mousedown propagation and cleans up all rubber-band listeners on pointerup, Escape, and blur', () => {
  const { doc, worldLayer, edgeLayer } = makeCaptureBubbleDom();
  const winListeners = [];
  doc.defaultView = {
    addEventListener(type, fn) { winListeners.push({ type, fn }); },
    removeEventListener(type, fn) {
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  let leakedToWorld = 0;
  worldLayer.addEventListener('pointerdown', () => { leakedToWorld += 1; });
  worldLayer.addEventListener('mousedown', () => { leakedToWorld += 1; });

  const brief = makeSampleBrief('brief-capture-port');
  const extCard = { id: 'card-ext-2', kind: 'terminal', title: '빌드 터미널', x: 880, y: 140, width: 320, height: 220 };

  const ctrl = createSpatialBriefController({
    doc,
    worldLayer,
    edgeLayer,
    listOpenCanvasCards: () => [extCard],
  });

  const expanded = ctrl.expand(brief, { openCanvasCards: [extCard] });
  const nodeEl = expanded.nodeEls[0];
  assert.equal(nodeEl.querySelector('[data-spatial-action="link-card"]'), null, 'ERP [연결] button removed from atomic card');
  assert.equal(nodeEl.querySelector('[data-spatial-action="edit-note"]'), null, 'ERP [메모] button removed from atomic card');
  const portEl = nodeEl.querySelector('.egd-brief-spatial-port');
  assert.ok(portEl, 'tactile .egd-brief-spatial-port exists on node');

  // 1. Both pointerdown and follow-up mousedown on port stop propagation (never leak to worldLayer)
  doc.dispatchEventOn(portEl, 'pointerdown', { button: 0, clientX: 400, clientY: 200 });
  doc.dispatchEventOn(portEl, 'mousedown', { button: 0, clientX: 400, clientY: 200 });
  assert.equal(leakedToWorld, 0, 'port pointerdown and mousedown must not bubble to worldLayer');
  doc.dispatchEventOn(worldLayer, 'pointermove', { clientX: 950, clientY: 210 });
  assert.ok(expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge'), 'live rubber-band path renders');

  // Escape cancels drag cleanly with zero leaked doc or window listeners
  doc.dispatchEventOn(worldLayer, 'keydown', { key: 'Escape' });
  assert.equal(expanded.svgEl.querySelector('.egd-brief-spatial-rubber-edge'), null);
  assert.equal(doc._docListeners.length, 0, 'zero doc listeners remain after Escape cancel');
  assert.equal(winListeners.length, 0, 'zero window blur listeners remain after Escape cancel');

  // 2. Drag and drop onto extCard -> attaches permanent dashed arrow with zero leaked listeners
  doc.dispatchEventOn(portEl, 'mousedown', { button: 0, clientX: 400, clientY: 200 });
  doc.dispatchEventOn(worldLayer, 'mousemove', { clientX: 960, clientY: 220 });
  doc.dispatchEventOn(worldLayer, 'mouseup', { clientX: 960, clientY: 220 });
  assert.equal(expanded.plan.edges.filter(e => e.kind === 'card-ref' && e.targetCardId === 'card-ext-2').length, 1);
  assert.equal(doc._docListeners.length, 0, 'zero doc listeners remain after mouseup snap');
  assert.equal(winListeners.length, 0, 'zero window listeners remain after mouseup snap');

  // 3. Header mousedown also stops propagation (never leaks to worldLayer) and cleans up on window.blur
  const headerEl = expanded.frameEl.querySelector('.egd-brief-spatial-frame-header');
  doc.dispatchEventOn(headerEl, 'mousedown', { button: 0, clientX: 200, clientY: 120 });
  assert.equal(leakedToWorld, 0, 'frame header mousedown must not bubble to worldLayer');
  for (const l of [...winListeners]) {
    if (l.type === 'blur') l.fn();
  }
  assert.equal(doc._docListeners.length, 0, 'zero doc listeners remain after window.blur teardown');
  assert.equal(winListeners.length, 0, 'zero window listeners remain after window.blur teardown');
});

// ============================================================================
// P2 #6: redactSensitivePromptText redacts truncated >1600-char PEM private keys
// ============================================================================
test('P2 #6: buildSpatialBriefChatPrompt redacts truncated >1600-char PEM private keys to EOF while preserving surrounding text for complete keys', () => {
  const longKeyBody = 'MIIJKAIBAAKCAgEA'.repeat(160); // > 2500 chars
  const longPem = `주의 메모 시작 -----BEGIN RSA PRIVATE KEY-----\n${longKeyBody}\n-----END RSA PRIVATE KEY-----`;
  const shortPem = '앞쪽 안전 텍스트 -----BEGIN PRIVATE KEY-----\nABC1234567890SECRET\n-----END PRIVATE KEY----- 뒤쪽 안전 텍스트';

  const brief = {
    id: 'brief-pem-redact',
    title: '보안 테스트',
    blocks: [
      { id: 'hero-1', type: 'hero', headline: '개요', summary: '테스트' },
      { id: 'user-note-1', type: 'callout', title: '긴 키 메모', body: longPem },
      { id: 'user-note-2', type: 'callout', title: '짧은 키 메모', body: shortPem },
    ],
  };

  const prompt = buildSpatialBriefChatPrompt(brief);
  assert.ok(prompt.includes('[REDACTED]'), 'redacted marker present');
  assert.equal(prompt.includes('BEGIN RSA PRIVATE KEY'), false, 'truncated PEM header must not leak');
  assert.equal(prompt.includes('MIIJKAIBAAKCAgEA'), false, 'truncated PEM body prefix must not leak');
  assert.equal(prompt.includes('ABC1234567890SECRET'), false, 'short PEM body must not leak');
  assert.ok(prompt.includes('앞쪽 안전 텍스트'), 'text before complete PEM preserved');
  assert.ok(prompt.includes('뒤쪽 안전 텍스트'), 'text after complete PEM preserved');
});

// ============================================================================
// P2 #7: Bridge OPTIONS CORS preflight includes DELETE for /v1/resource-utilization/quotas/*
// ============================================================================
test('P2 #7: codex-bridge-server OPTIONS preflight allows DELETE on /v1/resource-utilization/quotas/:id while preserving generic GET,POST,PUT,OPTIONS', async () => {
  const source = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('const bridgeServer = createServer(async (req, res) => {');
  const end = source.indexOf('  // Profile-bound local ontology;', start);
  assert.ok(start >= 0 && end > start, 'extract production preflight boundary from codex-bridge-server.mjs');

  const port = 39218;
  const handle = vm.runInNewContext(
    `${source.slice(start, end)}\n  sendJson(res, 200, { ok: true })\n}); bridgeServer`,
    {
      BRIDGE_PORT: port,
      CHAT_CHOICE_ENABLED: false,
      URL,
      createServer: (cb) => cb,
      guardBridgeRequest,
      sendJson,
      setBridgeCors,
      handleChatHttp: async () => false,
      handleMemoryEvidenceHttp: async () => false,
    },
  );

  const sendOptions = async (routePath, origin) => {
    const req = Readable.from([]);
    req.method = 'OPTIONS';
    req.url = routePath;
    req.headers = { host: `127.0.0.1:${port}`, ...(origin ? { origin } : {}) };
    req.socket = { remoteAddress: '127.0.0.1' };
    const res = {
      status: null,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      writeHead(code, hdrs) { this.status = code; Object.assign(this.headers, hdrs); },
      end() {},
    };
    await handle(req, res);
    return res;
  };

  for (const origin of ['http://localhost:39218', 'chrome://userchrome', 'chrome://browser']) {
    const quotaPreflight = await sendOptions('/v1/resource-utilization/quotas/claude-weekly', origin);
    assert.equal(quotaPreflight.status, 204);
    assert.equal(quotaPreflight.headers['Access-Control-Allow-Origin'], origin);
    assert.equal(quotaPreflight.headers['Access-Control-Allow-Methods'], 'GET,POST,DELETE,OPTIONS');
  }

  const genericPreflight = await sendOptions('/status', 'chrome://browser');
  assert.equal(genericPreflight.status, 204);
  assert.equal(genericPreflight.headers['Access-Control-Allow-Methods'], 'GET,POST,PUT,OPTIONS');

  const untrustedPreflight = await sendOptions('/v1/resource-utilization/quotas/claude-weekly', 'https://evil.example');
  assert.equal(untrustedPreflight.status, 403);
  assert.equal(untrustedPreflight.headers['Access-Control-Allow-Origin'], undefined);
});

// ============================================================================
// P2 #8: parseEpochTimestampInput rejects (8.64e15, 9e15] with 400 (never 500)
// ============================================================================
test('P2 #8: resource-utilization quota validation rejects timestamps > 8.64e15 with HTTP 400 instead of 500 RangeError', async (t) => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-h8-quota-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const store = createLocalQuotaWindowStore({ dataDir: dir });

  // Direct store boundary tests
  assert.throws(
    () => store.upsert({ provider: 'claude', window: 'weekly', remainingPct: 50, resetAt: 8.7e15 }),
    (err) => err?.code === 'INVALID_QUOTA_WINDOW' && err?.httpStatus === 400,
    '8.7e15 must throw 400 INVALID_QUOTA_WINDOW instead of RangeError',
  );
  assert.throws(
    () => store.upsert({ provider: 'claude', window: 'weekly', remainingPct: 50, resetAt: 9e15 }),
    (err) => err?.code === 'INVALID_QUOTA_WINDOW' && err?.httpStatus === 400,
    '9e15 must throw 400 INVALID_QUOTA_WINDOW instead of RangeError',
  );
  assert.throws(
    () => store.upsert({ provider: 'claude', window: 'weekly', remainingPct: 50, windowStartAt: 8.7e15 }),
    (err) => err?.code === 'INVALID_QUOTA_WINDOW' && err?.httpStatus === 400,
    'out-of-range windowStartAt must throw 400 INVALID_QUOTA_WINDOW',
  );

  // Exact JS max Date boundary 8.64e15 succeeds cleanly
  const maxOk = store.upsert({ provider: 'claude', window: 'weekly', remainingPct: 50, resetAt: 8.64e15 });
  assert.equal(maxOk.ok, true);
  assert.equal(maxOk.quotas[0].resetsAtMs, 8.64e15);
  assert.equal(typeof maxOk.quotas[0].resetsAt, 'string');

  // HTTP handler boundary test: POST /v1/resource-utilization/quotas returns 400 (never 500)
  const handler = createResourceUtilizationHttpHandler({
    quotaStore: store,
  });

  const postQuota = async (payload) => {
    const req = Readable.from([Buffer.from(JSON.stringify(payload), 'utf8')]);
    req.method = 'POST';
    req.url = '/v1/resource-utilization/quotas';
    req.headers = { host: '127.0.0.1:39218', 'content-type': 'application/json' };
    req.socket = { remoteAddress: '127.0.0.1' };
    const res = {
      status: null,
      headers: {},
      body: null,
      setHeader(k, v) { this.headers[k] = v; },
      writeHead(code, hdrs = {}) { this.status = code; Object.assign(this.headers, hdrs); },
      end(raw) { this.body = raw ? JSON.parse(String(raw)) : null; },
    };
    const url = new URL('http://127.0.0.1:39218/v1/resource-utilization/quotas');
    const handled = await handler(req, res, url);
    assert.equal(handled, true);
    return res;
  };

  const badRes = await postQuota({ provider: 'codex', window: 'weekly', remainingPct: 40, resetAt: 8.64e15 + 1000 });
  assert.equal(badRes.status, 400);
  assert.equal(badRes.body.ok, false);
  assert.equal(badRes.body.code, 'INVALID_QUOTA_WINDOW');

  const goodRes = await postQuota({ provider: 'codex', window: 'weekly', remainingPct: 40, resetAt: 8.64e15 });
  assert.equal(goodRes.status, 200);
  assert.equal(goodRes.body.ok, true);
});
