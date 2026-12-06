// Regression and off-path byte-identity test suite for w-E3d-a11y-low-fix (Low 1..7).
// All fixes live strictly behind their existing default-off flags (zero new flags, zero display copy edits).
// Off-path identity compares fixed BASE_COMMIT (15a033e005931e30094d853514d4d24ddd141df7)
// vs pinned CANDIDATE_COMMIT via `git show` (never HEAD or branch names; EGUARD-safe for guard.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ShowNotTell from '../overlay/resources/EGDeskShowNotTell.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = '15a033e005931e30094d853514d4d24ddd141df7';
const CANDIDATE_COMMIT = 'ac7398c2fb27c37326bba56cf7c8d6d8af512b01';

const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const SURFACE_CSS = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

function extractJsBlock(src, name) {
  const begin = `// EGD-DESIGN-V9-${name}-JS-BEGIN`;
  const end = `// EGD-DESIGN-V9-${name}-JS-END`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end, i);
  assert.ok(i >= 0 && j > i, `missing JS block ${name}`);
  return src.slice(i, j + end.length);
}

function extractCssFlagBlock(css, flagName) {
  const begin = `/* EGD-FLAG-BEGIN ${flagName} */`;
  const end = `/* EGD-FLAG-END ${flagName} */`;
  const i = css.indexOf(begin);
  const j = css.indexOf(end, i);
  assert.ok(i >= 0 && j > i, `missing CSS flag block ${flagName}`);
  return css.slice(i, j + end.length);
}

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

// ---- Minimal DOM with attribute/class/querySelector/event support ----
function createMiniDom() {
  const doc = {
    hidden: false,
    activeElement: null,
    documentElement: null,
    createElement(tag) { return makeNode(tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text), parentNode: null, remove() {} }; },
    getElementById(id) { return doc.documentElement?.querySelector(`#${id}`) || null; },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    listeners: new Map(),
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); },
    removeEventListener(t, fn) { const l = this.listeners.get(t); if (l) this.listeners.set(t, l.filter(x => x !== fn)); },
  };
  function matchesCompound(node, compound) {
    let rest = compound.trim();
    const nots = [];
    rest = rest.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner.trim()); return ''; });
    for (const inner of nots) if (matchesCompound(node, inner)) return false;
    const tagM = /^[a-z][a-z0-9-]*/i.exec(rest);
    if (tagM && node.tagName !== tagM[0].toLowerCase()) return false;
    for (const m of rest.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
    for (const m of rest.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
    for (const m of rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      const k = m[1];
      if (k === 'hidden') {
        if (!node.hidden && !node.attrs.has('hidden')) return false;
        continue;
      }
      const camel = k.startsWith('data-') ? k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
      const has = camel ? (Object.prototype.hasOwnProperty.call(node.dataset, camel) || node.attrs.has(k)) : node.attrs.has(k);
      if (!has) return false;
      if (m[2] !== undefined) {
        const val = camel ? (node.dataset[camel] ?? node.attrs.get(k)) : node.attrs.get(k);
        if (String(val) !== m[2]) return false;
      }
    }
    return true;
  }
  function matchesDescendant(node, sel, scope) {
    const rawParts = sel.split(/\s*>\s*/);
    if (rawParts.length > 1) {
      if (!matchesCompound(node, rawParts[rawParts.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = rawParts.length - 2; i >= 0; i--) {
        if (!cur || cur === scope.parentNode || !matchesCompound(cur, rawParts[i])) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    const parts = sel.split(/\s+/).filter(Boolean);
    if (!parts.length || !matchesCompound(node, parts[parts.length - 1])) return false;
    let cur = node.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && cur !== scope.parentNode && !matchesCompound(cur, parts[i])) cur = cur.parentNode;
      if (!cur || cur === scope.parentNode) return false;
      cur = cur.parentNode;
    }
    return true;
  }
  function makeNode(tag) {
    const classSet = new Set();
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      nodeType: 1,
      tagName: String(tag).toLowerCase(),
      localName: String(tag).toLowerCase(),
      ownerDocument: doc,
      id: '',
      value: '',
      disabled: false,
      hidden: false,
      style: {},
      dataset: {},
      attrs,
      children: [],
      parentNode: null,
      get title() { return attrs.get('title') || ''; },
      set title(v) {
        if (v === '' || v == null) attrs.delete('title');
        else attrs.set('title', String(v));
      },
      get isConnected() {
        let cur = this;
        while (cur) { if (cur === doc.documentElement) return true; cur = cur.parentNode; }
        return false;
      },
      get className() { return [...classSet].join(' '); },
      set className(v) { classSet.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c); },
      classList: {
        add(...cs) { cs.forEach(c => classSet.add(c)); },
        remove(...cs) { cs.forEach(c => classSet.delete(c)); },
        contains(c) { return classSet.has(c); },
      },
      get textContent() { return this.children.map(c => c.textContent || '').join(''); },
      set textContent(v) { this.children = v ? [doc.createTextNode(v)] : []; },
      get firstChild() { return this.children[0] || null; },
      get nextSibling() {
        if (!this.parentNode) return null;
        const i = this.parentNode.children.indexOf(this);
        return i >= 0 ? this.parentNode.children[i + 1] || null : null;
      },
      setAttribute(k, v) {
        if (k === 'id') this.id = String(v);
        else if (k === 'class') this.className = String(v);
        else if (k === 'hidden') this.hidden = true;
        else if (k === 'disabled') this.disabled = true;
        else if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
        attrs.set(k, String(v));
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return String(this.dataset[camel]);
        }
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return k === 'hidden' ? (this.hidden || attrs.has('hidden')) : attrs.has(k); },
      removeAttribute(k) {
        if (k === 'hidden') this.hidden = false;
        if (k === 'disabled') this.disabled = false;
        if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
        attrs.delete(k);
      },
      appendChild(child) {
        if (!child) return null;
        if (child.parentNode) child.remove();
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) if (n != null && n !== false) this.appendChild(typeof n === 'string' ? doc.createTextNode(n) : n);
      },
      insertBefore(child, ref) {
        if (!child) return null;
        if (child.parentNode) child.remove();
        child.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx < 0) this.children.push(child);
        else this.children.splice(idx, 0, child);
        return child;
      },
      remove() {
        if (!this.parentNode) return;
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
        this.parentNode = null;
      },
      contains(target) {
        let cur = target;
        while (cur) { if (cur === this) return true; cur = cur.parentNode; }
        return false;
      },
      matches(sel) { return sel.split(',').some(p => matchesCompound(this, p)); },
      closest(sel) {
        for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) {
          if (cur.matches(sel)) return cur;
        }
        return null;
      },
      querySelectorAll(sel) {
        const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
        const out = [];
        const walk = n => {
          for (const ch of n.children || []) {
            if (ch.nodeType !== 1) continue;
            if (parts.some(p => matchesDescendant(ch, p, this))) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      focus() { doc.activeElement = this; },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      removeEventListener(t, fn) { const l = listeners.get(t); if (l) listeners.set(t, l.filter(x => x !== fn)); },
      dispatchEvent(ev) {
        const e = { target: this, currentTarget: this, ...ev };
        for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
        return e;
      },
    };
    return node;
  }
  const root = makeNode('html');
  doc.documentElement = root;
  function el(tag, props = {}, ...children) {
    const node = makeNode(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'id') node.id = String(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) {
            node.dataset[dk] = String(dv);
            node.attrs.set(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
          }
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      node.appendChild(typeof ch === 'string' ? doc.createTextNode(ch) : ch);
    }
    return node;
  }
  return { doc, root, el };
}

// =========================================================================
// 1. Low 1 (W7 + W2): used-memory receipt omits role="status", 0-topic omits tablist/tabpanel
// =========================================================================
test('Low 1 (W7 + W2): used-memory receipt row omits role="status", and empty ontology omits tablist/tabpanel roles', async (t) => {
  const { doc, root, el } = createMiniDom();
  const stack = el('div', { class: 'egd-codex-message-stack' });
  const msgLine = el('div', { class: 'egd-codex-message' }, 'answer');
  stack.appendChild(msgLine);
  root.appendChild(stack);

  const w7Block = extractJsBlock(SURFACE_JS, 'ONTOWORLDLOOP');
  const buildW7 = (flagOn) => {
    const api = new Function(
      'document', 'window', 'state', 'el', 'designVirtualWatch',
      'ontologyMapV2Module', 'openOntologyWorldLoopUsedMemories', 'console', 'TAG',
      `${w7Block}
       return { bridgeOntologyWorldLoopField, drawOntologyWorldLoopReceipt, ontologyWorldLoopOn };`,
    )(
      doc, { addEventListener() {}, removeEventListener() {}, setTimeout() { return 1; }, clearTimeout() {} }, { codex: {} }, el,
      { isOn: () => true }, () => OntologyMapV2, () => {}, { warn() {} }, 'low1-test',
    );
    api.bridgeOntologyWorldLoopField({ capabilities: flagOn ? { ontologyWorldLoop: true } : {} });
    return api;
  };

  const run = {
    runId: 'run-1',
    answerId: 'ans-1',
    conversationId: 'conv-1',
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [{ id: 'ontology:fact-alpha', title: 'Alpha fact', source: 'ontology/facts/fact-alpha.md' }],
      },
    }],
  };

  // Flag OFF: returns null / untouched receiptBlock with zero DOM mutations
  const w7Off = buildW7(false);
  assert.equal(w7Off.ontologyWorldLoopOn(), false);
  assert.equal(
    w7Off.drawOntologyWorldLoopReceipt({ activeThread: { conversationId: 'conv-1' }, message: { role: 'assistant', answerId: 'ans-1' }, messageStack: stack, receiptBlock: null, after: msgLine, run }),
    null,
  );
  assert.equal(stack.querySelector('.egd-ontology-loop-used-row'), null);

  // Flag ON: receipt row mounts interactive role="link" without wrapping it in role="status"
  const w7On = buildW7(true);
  assert.equal(w7On.ontologyWorldLoopOn(), true);
  const block = w7On.drawOntologyWorldLoopReceipt({
    activeThread: { conversationId: 'conv-1' },
    message: { role: 'assistant', answerId: 'ans-1', conversationId: 'conv-1' },
    messageStack: stack,
    receiptBlock: null,
    after: msgLine,
    run,
  });
  assert.ok(block);
  const usedRow = block.querySelector('.egd-ontology-loop-used-row');
  assert.ok(usedRow, 'used-memory receipt row mounted');
  assert.equal(usedRow.getAttribute('role'), null, 'Low 1: historical receipt row must not have role="status"');
  const link = usedRow.querySelector('.egd-ontology-loop-used-link');
  assert.ok(link, 'interactive link preserved');
  assert.equal(link.getAttribute('role'), 'link');
  assert.equal(link.getAttribute('tabindex'), '0');

  // Part B: EGDeskSurfaceOntology.mjs omits role="tablist"/"tabpanel" when 0 topics, keeps them when >= 1 topic
  const oldDoc = globalThis.document;
  const oldFetch = globalThis.fetch;
  const cleanups = [];
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.document = oldDoc;
    globalThis.fetch = oldFetch;
  });

  const renderHumanGraph = async (graphPayload) => {
    const env = createMiniDom();
    const card = env.el('div', { id: 'card-onto-1', class: 'egd-ontology-card' });
    const body = env.el('div', { class: 'egd-ontology-body' });
    card.clientWidth = 680;
    body.clientWidth = 680;
    card.appendChild(body);
    env.root.appendChild(card);
    globalThis.document = env.doc;
    const PROFILE = 'a'.repeat(64);
    const TOKEN = 'b'.repeat(64);
    const okRes = (payload) => ({
      ok: true,
      status: 200,
      json: async () => payload,
      headers: { get: n => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
    });
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) {
        return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
      }
      return okRes(graphPayload);
    };
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/graph',
      allocCardSeq: () => 1,
      el: env.el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: {
        mapV2Module: () => OntologyMapV2,
        humanMapOn: () => true,
        worldLoopOn: () => true,
        designOn: () => true,
        roomNameFor: () => 'room',
        openSource: () => false,
      },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => ({
        root: card,
        slots: { identity: env.el('div'), content: body },
        onResize() {},
        registerCleanup: fn => cleanups.push(fn),
      }),
      svgEl: env.el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    await new Promise(resolve => setTimeout(resolve, 20));
    return { env, body };
  };

  // Empty graph (0 topics) -> no tablist / no tabpanel roles
  const emptyRendered = await renderHumanGraph({
    schemaVersion: 3,
    mapV2: true,
    nodes: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
  });
  const emptyTopics = emptyRendered.body.querySelector('[data-testid="ontology-human-topics"]');
  const emptyMain = emptyRendered.body.querySelector('[data-testid="ontology-human-main"]');
  assert.ok(emptyTopics && emptyMain);
  assert.equal(emptyTopics.getAttribute('role'), null, 'Low 1: 0 topics omits role="tablist"');
  assert.equal(emptyTopics.getAttribute('aria-label'), null, 'Low 1: generic div with 0 topics omits aria-label');
  assert.equal(emptyMain.getAttribute('role'), null, 'Low 1: 0 topics omits role="tabpanel"');
  assert.equal(emptyMain.getAttribute('aria-labelledby'), null, 'Low 1: 0 topics omits aria-labelledby');

  // Non-empty graph (>= 1 topic) -> tablist + tabpanel + aria-labelledby intact
  const sampleGraph = {
    schemaVersion: 3,
    mapV2: true,
    nodes: [
      { id: 'subj:alpha', kind: 'subject', layer: 'real', label: 'Alpha', status: 'active', updatedAt: '2026-12-05T00:00:00.000Z' },
    ],
    snapshots: [
      { id: 'snap:1', subjectId: 'subj:alpha', conceptId: 'subj:alpha', nodeId: 'subj:alpha', layer: 'real', timeSlice: 'present', topic: 'Alpha', statement: 'Alpha RAM 64GB', status: 'active', updatedAt: '2026-12-05T00:00:00.000Z' },
    ],
    occurrences: [],
    referenceEdges: [],
  };
  const fullRendered = await renderHumanGraph(sampleGraph);
  const fullTopics = fullRendered.body.querySelector('[data-testid="ontology-human-topics"]');
  const fullMain = fullRendered.body.querySelector('[data-testid="ontology-human-main"]');
  assert.equal(fullTopics.getAttribute('role'), 'tablist', 'Low 1: >= 1 topic keeps role="tablist"');
  assert.ok(fullTopics.getAttribute('aria-label'), 'Low 1: tablist keeps aria-label');
  assert.equal(fullMain.getAttribute('role'), 'tabpanel', 'Low 1: >= 1 topic keeps role="tabpanel"');
  assert.ok(fullMain.getAttribute('aria-labelledby'), 'Low 1: tabpanel keeps aria-labelledby');
});

// =========================================================================
// 2. Low 2 (W9): syncStateTokenUnificationActive resyncs stale aria-expanded
// =========================================================================
test('Low 2 (W9): syncStateTokenUnificationActive always resyncs stale aria-expanded to state.agenda.switcherOpen', () => {
  const { doc, root, el } = createMiniDom();
  const switcher = el('button', { class: 'egd-rail-switcher', 'aria-expanded': 'true' });
  const rail = el('div', { id: 'egd-desk-rail' }, switcher);
  root.appendChild(rail);

  const state = { codex: {}, agenda: { switcherOpen: false } };
  const w9Block = extractJsBlock(SURFACE_JS, 'STATETOKEN');
  const api = new Function(
    'document', 'window', 'state', 'designVirtualWatch',
    `${w9Block}
     return { bridgeStateTokenUnificationField, syncStateTokenUnificationActive, stateTokenUnificationOn };`,
  )(doc, { addEventListener() {}, removeEventListener() {} }, state, { isOn: () => true });

  // Flag OFF: untouched
  api.bridgeStateTokenUnificationField({ capabilities: {} });
  assert.equal(switcher.getAttribute('aria-expanded'), 'true', 'W9 off leaves existing attribute untouched');

  // Flag ON with switcherOpen=false: stale "true" is corrected to "false"
  api.bridgeStateTokenUnificationField({ capabilities: { stateTokenUnification: true } });
  assert.equal(switcher.getAttribute('aria-expanded'), 'false', 'Low 2: stale aria-expanded="true" resynced to "false"');

  // Flag ON with switcherOpen=true: stale "false" is corrected to "true"
  state.agenda.switcherOpen = true;
  api.syncStateTokenUnificationActive();
  assert.equal(switcher.getAttribute('aria-expanded'), 'true', 'Low 2: stale aria-expanded="false" resynced to "true"');
});

// =========================================================================
// 3. Low 3 (W12): placeholder role="alert"/"status" sync + hidden desk-menu guard
// =========================================================================
test('Low 3 (W12): syncs role="alert"/"status" on error/loading placeholders with clean teardown, and guards hidden desk-menu anchor', () => {
  const { doc, root, el } = createMiniDom();
  const deskMenuBtn = el('button', { id: 'egd-desk-menu-open', class: 'egd-rail-icon' });
  const debugBtn = el('button', { class: 'egd-ontology-human-debug-btn' });
  const boardEmpty = el('div', { class: 'egd-agenda-switch-empty' }, 'empty');
  const ontoLoading = el('div', { class: 'egd-ontology-loading' }, 'loading');
  const ontoError = el('div', { class: 'egd-ontology-error', role: 'alert' }, 'native error');
  const chatAuthErr = el('div', { class: 'egd-codex-empty-state' }, el('div', { class: 'egd-codex-auth-card' }, 'auth'));
  const chatPureEmpty = el('div', { class: 'egd-codex-empty-state' }, 'empty');
  root.appendChild(el('div', { id: 'egd-desk-rail' }, deskMenuBtn));
  root.appendChild(debugBtn);
  root.appendChild(boardEmpty);
  root.appendChild(ontoLoading);
  root.appendChild(ontoError);
  root.appendChild(chatAuthErr);
  root.appendChild(chatPureEmpty);

  let deskMenuCalls = 0;
  let debugClicks = 0;
  let recoveryCalls = 0;
  debugBtn.click = () => { debugClicks += 1; };

  const w12Block = extractJsBlock(SURFACE_JS, 'FIRSTRUNCALMONBOARDING');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch',
    'ShowNotTell', 'FirstRun', 'progressiveDisclosureModule', 'progressiveDisclosureOn',
    'toggleDeskMenu', 'openDeskRecoveryEntry', 'console', 'TAG',
    `${w12Block}
     return {
       bridgeFirstRunCalmOnboardingField,
       firstRunCalmSyncEmptyStates,
       firstRunCalmClearEmptyStates,
       firstRunCalmRunToolCommand,
     };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {} }, { codex: {}, surface: {} }, el,
    { isOn: () => true }, ShowNotTell, FirstRun, () => ProgressiveDisclosure, () => false,
    () => { deskMenuCalls += 1; return 'opened'; },
    () => { recoveryCalls += 1; return 'recovery'; },
    { warn() {} }, 'low3-test',
  );

  // Flag OFF: zero role mutations
  api.bridgeFirstRunCalmOnboardingField({ capabilities: {} });
  api.firstRunCalmSyncEmptyStates(doc);
  assert.equal(chatAuthErr.getAttribute('role'), null);
  assert.equal(ontoLoading.getAttribute('role'), null);

  // Flag ON: error gets role="alert", loading gets role="status", pure empty stays clean
  api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true } });
  assert.equal(chatAuthErr.getAttribute('role'), 'alert', 'Low 3a: error empty-state gets role="alert"');
  assert.equal(chatAuthErr.getAttribute('data-egd-calm-role'), 'alert');
  assert.equal(ontoLoading.getAttribute('role'), 'status', 'Low 3a: loading state gets role="status"');
  assert.equal(ontoLoading.getAttribute('data-egd-calm-role'), 'status');
  assert.equal(ontoError.getAttribute('role'), 'alert', 'Low 3a: native role="alert" preserved');
  assert.equal(ontoError.getAttribute('data-egd-calm-role'), null, 'Low 3a: native role not claimed as W12-owned');
  assert.equal(boardEmpty.getAttribute('role'), null, 'Low 3a: static empty omits noisy live role');
  assert.equal(chatPureEmpty.getAttribute('role'), null, 'Low 3a: pure chat empty omits noisy live role');

  // Transitioning chatAuthErr -> pure empty removes W12-owned role="alert"
  chatAuthErr.querySelector('.egd-codex-auth-card').remove();
  api.firstRunCalmSyncEmptyStates(doc);
  assert.equal(chatAuthErr.getAttribute('role'), null, 'Low 3a: role="alert" removed when error resolves to empty');
  assert.equal(chatAuthErr.getAttribute('data-egd-calm-role'), null);

  // Hidden #egd-desk-menu-open blocks toggleDeskMenu; visible allows it
  deskMenuBtn.hidden = true;
  assert.equal(api.firstRunCalmRunToolCommand('desk-menu'), null, 'Low 3b: hidden desk-menu anchor is skipped');
  assert.equal(deskMenuCalls, 0);
  deskMenuBtn.hidden = false;
  assert.equal(api.firstRunCalmRunToolCommand('desk-menu'), 'opened', 'Low 3b: visible desk-menu anchor opens');
  assert.equal(deskMenuCalls, 1);

  // Hidden debugBtn falls back instead of clicking a hidden control
  debugBtn.hidden = true;
  assert.equal(api.firstRunCalmRunToolCommand('debug'), 'recovery');
  assert.equal(debugClicks, 0);
  assert.equal(recoveryCalls, 1);

  // Teardown cleans W12-owned roles while keeping pre-existing native role="alert"
  api.bridgeFirstRunCalmOnboardingField({ capabilities: {} });
  assert.equal(ontoLoading.getAttribute('role'), null, 'Low 3a: W12-owned role="status" cleaned on teardown');
  assert.equal(ontoError.getAttribute('role'), 'alert', 'Low 3a: native role="alert" preserved on teardown');
});

// =========================================================================
// 4. Low 4 (W14): zoomInput excluded from title stash, zoomValue hint & zoomInput error aria-describedby
// =========================================================================
test('Low 4 (W14): excludes .egd-zoom-input from title stash, preserves zoomValue hint, and announces validation errors via aria-describedby', () => {
  const { doc, root, el } = createMiniDom();
  const zoomValue = el('button', {
    class: 'egd-zoom-value',
    'aria-label': 'Canvas 배율 직접 입력',
    title: '배율 직접 입력 (1~400%)',
  }, '100%');
  const zoomInput = el('input', {
    class: 'egd-zoom-input',
    'aria-label': 'Canvas 배율(%)',
  });
  const indicator = el('div', { id: 'egd-zoom-indicator' }, zoomValue, zoomInput);
  const keyTip = el('div', { id: 'egd-key-tooltip', role: 'tooltip', hidden: true });
  root.appendChild(indicator);
  root.appendChild(keyTip);

  const w14Block = extractJsBlock(SURFACE_JS, 'FOCUSQUIETCHROME');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch', 'SurfaceState', 'console', 'TAG',
    `${w14Block}
     return {
       bridgeFocusViewQuietChromeField,
       focusViewQuietChromeDismissZoomTooltips,
       focusViewQuietChromeSyncZoomError,
       focusViewQuietChromeOnIndicatorPointerOver,
       focusViewQuietChromeOn,
     };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {} }, { codex: {}, surface: {} }, el,
    { isOn: () => true }, SurfaceState, { warn() {} }, 'low4-test',
  );

  // Flag OFF: syncZoomError is a strict no-op
  api.bridgeFocusViewQuietChromeField({ capabilities: {} });
  assert.equal(api.focusViewQuietChromeSyncZoomError(zoomInput, '1~400% 범위'), false);
  assert.equal(zoomInput.getAttribute('aria-describedby'), null);
  assert.equal(doc.getElementById('egd-focus-quiet-zoom-error'), null);

  // Flag ON: invalid zoomInput title is NOT stashed/stripped by dismiss, and error is exposed via aria-describedby + role="alert"
  api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  zoomInput.setAttribute('aria-invalid', 'true');
  zoomInput.title = '1~400% 사이의 숫자를 입력해 주세요.';
  assert.equal(api.focusViewQuietChromeSyncZoomError(zoomInput, zoomInput.title), true);

  const errLive = doc.getElementById('egd-focus-quiet-zoom-error');
  assert.ok(errLive, 'Low 4: live error region mounted');
  assert.equal(errLive.getAttribute('role'), 'alert');
  assert.equal(errLive.getAttribute('aria-live'), 'assertive');
  assert.equal(errLive.textContent, '1~400% 사이의 숫자를 입력해 주세요.');
  assert.equal(zoomInput.getAttribute('aria-describedby'), 'egd-focus-quiet-zoom-error');

  // Dismissing tooltips stashes zoomValue title (preserving via aria-describedby) but leaves zoomInput title intact
  api.focusViewQuietChromeDismissZoomTooltips({ indicator, target: zoomInput, eventType: 'click' });
  assert.equal(zoomInput.getAttribute('title'), '1~400% 사이의 숫자를 입력해 주세요.', 'Low 4: zoomInput title never stashed/removed');
  assert.equal(zoomValue.getAttribute('title'), null, 'zoomValue native title stashed');
  assert.equal(zoomValue.getAttribute('aria-describedby'), 'egd-focus-quiet-zoom-hint', 'Low 4: zoomValue range hint preserved via aria-describedby');
  const hintNode = doc.getElementById('egd-focus-quiet-zoom-hint');
  assert.equal(hintNode?.textContent, '배율 직접 입력 (1~400%)');

  // Clearing error + re-hovering zoomInput NEVER restores stale error title
  zoomInput.removeAttribute('aria-invalid');
  zoomInput.title = '';
  api.focusViewQuietChromeSyncZoomError(zoomInput, '');
  assert.equal(zoomInput.getAttribute('aria-describedby'), null);
  assert.equal(errLive.textContent, '');
  api.focusViewQuietChromeOnIndicatorPointerOver({ target: zoomInput });
  assert.equal(zoomInput.getAttribute('title'), null, 'Low 4: stale error message is never restored on zoomInput hover');

  // Hovering zoomValue restores native title and cleans aria-describedby hint
  api.focusViewQuietChromeOnIndicatorPointerOver({ target: zoomValue });
  assert.equal(zoomValue.getAttribute('title'), '배율 직접 입력 (1~400%)');
  assert.equal(zoomValue.getAttribute('aria-describedby'), null);
  assert.equal(doc.getElementById('egd-focus-quiet-zoom-hint'), null);

  // Teardown cleans all W14 zoom ARIA helpers
  api.focusViewQuietChromeDismissZoomTooltips({ indicator, eventType: 'click' });
  api.focusViewQuietChromeSyncZoomError(zoomInput, 'range error');
  api.bridgeFocusViewQuietChromeField({ capabilities: {} });
  assert.equal(zoomValue.getAttribute('title'), '배율 직접 입력 (1~400%)');
  assert.equal(zoomValue.getAttribute('aria-describedby'), null);
  assert.equal(zoomInput.getAttribute('aria-describedby'), null);
  assert.equal(doc.getElementById('egd-focus-quiet-zoom-hint'), null);
  assert.equal(doc.getElementById('egd-focus-quiet-zoom-error'), null);

  // Verify installCanvasPanZoom hooks exist and remain flag-gated
  assert.equal((SURFACE_JS.match(/focusViewQuietChromeSyncZoomError\(zoomInput,/g) || []).length, 3);
});

// =========================================================================
// 5. Low 5 (S11 & W7 CSS) & Low 7 cascade proof
// =========================================================================
test('Low 5 (S11 & W7 CSS): explicit :focus-visible outline rules; Low 7 cascade proof intact', () => {
  const w7Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_ONTOLOGY_WORLD_LOOP');
  assert.match(
    w7Css,
    /\.egd-ontology-loop-forbid-btn:focus-visible\s*\{[^}]*outline:\s*var\(--egd-focus-outline\);[^}]*outline-offset:\s*var\(--egd-focus-outline-offset\);/,
    'Low 5: .egd-ontology-loop-forbid-btn has explicit :focus-visible outline',
  );

  const s11Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_PROGRESSIVE_DISCLOSURE');
  assert.match(
    s11Css,
    /:root\.egd-progressive-disclosure\[data-egd-pd="on"\] #egd-dock-menu \.egd-pd-escape-toggle:focus-visible\s*\{[^}]*outline:\s*var\(--egd-focus-outline\);[^}]*outline-offset:\s*var\(--egd-focus-outline-offset\);/,
    'Low 5: .egd-pd-escape-toggle has explicit :focus-visible outline',
  );

  // Low 7 cascade proof: equal specificity (0,2,0), :focus-visible follows :hover so focus outline wins
  const hoverIdx = SURFACE_CSS.indexOf('.egd-ontology-stage-mini-tool:hover {');
  const focusIdx = SURFACE_CSS.indexOf('.egd-ontology-stage-mini-tool:focus-visible {');
  assert.ok(hoverIdx > 0 && focusIdx > hoverIdx, 'Low 7 false-positive proof: :focus-visible appears after :hover');
});

// =========================================================================
// 6. Rules & Off-Path Byte-Identity via git show (15a033e0 vs pinned CANDIDATE_COMMIT, EGUARD-safe)
// =========================================================================
test('Rules check: V9 hook scope clean, onCodexChange first line intact, no new flags', () => {
  assert.deepEqual(scopeProblems(SURFACE_JS).problems, []);
  assert.match(SURFACE_JS, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
  assert.ok(Array.isArray(BRIDGE_COMPOSITION.notReproduced.flags));
});

test('Off-path byte-identity via git show (15a033e0 vs pinned implementation commit, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned in Stage 2 commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by guard.mjs EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only expected production files changed (zero new flags, zero bridge/registry/copy edits)
  let changed;
  try {
    changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    if (isGuardError(err)) return t.skip('git diff blocked by guard.mjs EGUARD');
    throw err;
  }
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ]);

  // 2. Unchanged core infrastructure & copy modules match B byte-for-byte
  for (const rel of [
    'helper/egdesk-real-engine-check.mjs',
    'helper/codex-bridge-server.mjs',
    'overlay/resources/EGDeskSurfaceState.sys.mjs',
    'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs',
    'overlay/resources/EGDeskFirstRun.sys.mjs',
    'overlay/resources/EGDeskShowNotTell.sys.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, rel), gitShow(BASE_COMMIT, rel), `${rel} byte-identical to B`);
  }

  // 3. CSS outside the 2 edited default-off flag blocks (W7, S11) is 100% byte-identical to B
  const stripCss = s => {
    let out = s;
    for (const flag of ['EGDESK_ONTOLOGY_WORLD_LOOP', 'EGDESK_PROGRESSIVE_DISCLOSURE']) {
      out = out.replace(new RegExp(`\\/\\* EGD-FLAG-BEGIN ${flag} \\*\\/[\\s\\S]*?\\/\\* EGD-FLAG-END ${flag} \\*\\/`, 'g'), '');
    }
    return out;
  };
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside W7/S11 default-off flag blocks is 100% byte-identical to B',
  );

  // 4. EGDeskSurfaceOntology.mjs outside default-off W2/W7 human-map block is 100% byte-identical to B
  const stripOnto = s => s.replace(/\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/g, '');
  assert.equal(
    stripOnto(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    stripOnto(gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    'EGDeskSurfaceOntology.mjs outside ONTOHUMANMAP default-off block is 100% byte-identical to B',
  );

  // 5. eg-desk-surface.uc.js outside the 4 edited default-off flag blocks and 3 W14 zoom-error hooks is 100% byte-identical to B
  const stripSurfaceJs = s => {
    let out = s;
    for (const name of ['ONTOWORLDLOOP', 'STATETOKEN', 'FIRSTRUNCALMONBOARDING', 'FOCUSQUIETCHROME']) {
      out = out.replace(new RegExp(`\\/\\/ EGD-DESIGN-V9-${name}-JS-BEGIN[\\s\\S]*?\\/\\/ EGD-DESIGN-V9-${name}-JS-END`, 'g'), '');
    }
    out = out
      .replace(/\n      if \(typeof focusViewQuietChromeSyncZoomError === 'function'\) focusViewQuietChromeSyncZoomError\(zoomInput, ''\); \/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME \(default off\)/g, '')
      .replace(/\n        if \(typeof focusViewQuietChromeSyncZoomError === 'function'\) focusViewQuietChromeSyncZoomError\(zoomInput, parsed\.message\); \/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME \(default off\)/g, '')
      .replace(/ if \(typeof focusViewQuietChromeSyncZoomError === 'function'\) focusViewQuietChromeSyncZoomError\(zoomInput, ''\); \}\); \/\/ EGDESK_FOCUS_VIEW_QUIET_CHROME \(default off\)/g, ' });');
    return out;
  };
  assert.equal(
    stripSurfaceJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurfaceJs(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside W7/W9/W12/W14 default-off blocks and hooks is 100% byte-identical to B',
  );
});
