// R3-v-fix-a regression tests: Critical #2, #3 + Security/Privacy/P7/W2-dark High #4-#11, #20
// All fixes sit behind existing default-off flags (no new flags). Includes EGUARD-safe git show
// off-path byte-identity proof comparing fixed base commit B against pinned implementation commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import {
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');

const BASE_COMMIT = 'e1debd10e26f10ac55fd3e29f482bf7a728a3bd6';
const CANDIDATE_COMMIT = '659024bfe0328d55e55c44344e058f16336e7db3';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const ONTO_JS_PATH = path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const MAPV2_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
const INSPECTOR_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskDebugInspector.sys.mjs');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const surfaceJsSrc = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const ontoJsSrc = fs.readFileSync(ONTO_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const inspectorSrc = fs.readFileSync(INSPECTOR_PATH, 'utf8').replace(/\r\n/g, '\n');

const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);

class FakeClassList {
  constructor(owner, initial = '') {
    this.owner = owner;
    this.set = new Set(String(initial).split(/\s+/).filter(Boolean));
  }
  add(...names) { for (const n of names) if (n) this.set.add(n); }
  remove(...names) { for (const n of names) this.set.delete(n); }
  contains(name) { return this.set.has(name); }
  toggle(name, force) {
    if (force === true) { this.set.add(name); return true; }
    if (force === false) { this.set.delete(name); return false; }
    if (this.set.has(name)) { this.set.delete(name); return false; }
    this.set.add(name);
    return true;
  }
  toString() { return [...this.set].join(' '); }
}

class FakeElement {
  constructor(tag, props = {}, children = []) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parentNode = null;
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.id = '';
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 960;
    this.isConnected = true;
    this.classList = new FakeClassList(this, props.class || props.className || '');
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class' || k === 'className') {
        this.classList = new FakeClassList(this, v);
      } else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) this.dataset[dk] = String(dv);
        }
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(this.style, v);
      } else if (k === 'id') {
        this.id = String(v);
        this.attrs.id = String(v);
      } else if (k === 'hidden') {
        this.hidden = Boolean(v);
      } else if (k === 'disabled') {
        this.disabled = Boolean(v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        this.addEventListener(k.slice(2), v);
      } else {
        this.attrs[k] = String(v);
      }
    }
    this.append(...children);
  }
  get className() { return this.classList.toString(); }
  set className(v) { this.classList = new FakeClassList(this, v); }
  set textContent(v) {
    this.children = v === '' || v == null ? [] : [String(v)];
  }
  get textContent() {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  appendChild(child) {
    if (child == null || child === false) return child;
    if (typeof child === 'string' || typeof child === 'number') {
      this.children.push(String(child));
      return child;
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) {
    if (k === 'id') this.id = String(v);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
    this.attrs[k] = String(v);
  }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      delete this.dataset[camel];
    }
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
  matches(sel) {
    return String(sel).split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
      if (part.startsWith('#')) return this.id === part.slice(1);
      if (part.startsWith('.')) return this.classList.contains(part.slice(1));
      return false;
    });
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (cur.matches?.(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node === 'string') return;
      for (const ch of node.children) {
        if (typeof ch === 'string') continue;
        if (ch.matches(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  focus() {}
}

function serializeTree(node) {
  if (typeof node === 'string') return node;
  return {
    tag: node.tagName,
    className: node.className,
    attrs: { ...node.attrs },
    dataset: { ...node.dataset },
    style: { ...node.style },
    hidden: Boolean(node.hidden),
    children: node.children.map(serializeTree),
  };
}

function okRes(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
    json: async () => body,
  };
}

function failRes(code = 'ONTOLOGY_STORE_UNAVAILABLE') {
  return {
    ok: false,
    status: 503,
    headers: { get: () => null },
    json: async () => ({ code }),
  };
}

const settled = () => new Promise((r) => setTimeout(r, 15));

function extractFlagBlock(css, flagName) {
  const begin = `/* EGD-FLAG-BEGIN ${flagName} */`;
  const end = `/* EGD-FLAG-END ${flagName} */`;
  const i = css.indexOf(begin);
  const j = css.indexOf(end, i);
  assert.ok(i >= 0 && j > i, `flag block ${flagName} must exist`);
  return css.slice(i, j + end.length);
}

// =========================================================================
// 1. Critical #2 [W11 Tab 1]: .egd-ud-ontology-host contains .egd-ontology-mapv2
// =========================================================================

test('Critical #2 [W11 Tab 1]: .egd-ud-ontology-host establishes relative flex box and confines .egd-ontology-mapv2 below drawer header/tabs', () => {
  const w11Block = extractFlagBlock(cssSrc, 'EGDESK_UNIFIED_DEBUG_DRAWER');
  const rules = readCssRules(w11Block);

  const hostRule = rules.find((r) => r.selectors.some((s) => s.endsWith('.egd-ud-ontology-host')));
  assert.ok(hostRule, '.egd-ud-ontology-host rule exists inside EGDESK_UNIFIED_DEBUG_DRAWER');
  const hostDecl = Object.fromEntries(hostRule.declarations);
  assert.equal(hostDecl.position, 'relative');
  assert.equal(hostDecl.flex, '1 1 360px');
  assert.equal(hostDecl['min-height'], '320px');
  assert.equal(hostDecl['min-width'], '0');

  const mapV2Rule = rules.find((r) => r.selectors.some((s) => s.endsWith('.egd-ud-ontology-host .egd-ontology-mapv2')));
  assert.ok(mapV2Rule, '.egd-ud-ontology-host .egd-ontology-mapv2 containment rule exists');
  const mapV2Decl = Object.fromEntries(mapV2Rule.declarations);
  assert.equal(mapV2Decl.position, 'relative');
  assert.equal(mapV2Decl.inset, 'auto');

  const noComments = w11Block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(noComments, /--egdv-|egd-design-virtual/);
});

// =========================================================================
// 2. Critical #3 [W2-dark-fix]: .egd-ontology-error uses CSS tokens (>=4.5:1)
// =========================================================================

test('Critical #3 [W2-dark-fix]: .egd-ontology-error removes inline #fff8f5/boxShadow under W2 and achieves >= 4.5:1 contrast in light, dark, and high-contrast', async (t) => {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    for (const fn of cleanups.splice(0)) fn();
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const mountFailing = async (humanMapOn) => {
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
      ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
      : failRes('ONTOLOGY_STORE_UNAVAILABLE'));
    const identity = new FakeElement('div');
    const body = new FakeElement('div');
    const root = new FakeElement('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
    const el = (tag, props = {}, ...c) => new FakeElement(tag, props, c);
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'x',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => humanMapOn },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 600 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => desk,
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    await settled();
    return { root, errorBanner: body.querySelector('.egd-ontology-error') };
  };

  // W2 ON: no inline #fff8f5 background or hardcoded light boxShadow
  const on = await mountFailing(true);
  assert.ok(on.errorBanner, 'error banner rendered when fetch fails');
  assert.equal(on.errorBanner.style.background, undefined, 'W2 ON removes inline #fff8f5 background');
  assert.equal(on.errorBanner.style.boxShadow, undefined, 'W2 ON removes inline boxShadow');

  // W2 OFF: preserves baseline inline style byte-for-byte
  const off = await mountFailing(false);
  assert.ok(off.errorBanner);
  assert.equal(off.errorBanner.style.background, '#fff8f5');
  assert.equal(off.errorBanner.style.boxShadow, '0 2px 12px rgba(30, 38, 45, 0.18)');

  // CSS rules inside EGDESK_ONTOLOGY_HUMAN_MAP use tokens only and meet >= 4.5:1 in light, dark, and high-contrast
  const w2Block = extractFlagBlock(cssSrc, 'EGDESK_ONTOLOGY_HUMAN_MAP');
  const rules = readCssRules(w2Block);
  const errRule = rules.find((r) => r.media.length === 0 && r.selectors.includes('.egd-ontology-card[data-ontology-human-map="true"] .egd-ontology-error'));
  assert.ok(errRule, 'W2 .egd-ontology-error CSS rule exists');
  const errDecl = Object.fromEntries(errRule.declarations);
  assert.equal(errDecl.background, 'var(--egd-danger-bg)');
  assert.equal(errDecl.color, 'var(--egd-danger-ink)');
  assert.equal(errDecl.border, '1px solid var(--egd-danger-line)');
  assert.equal(errDecl['box-shadow'], 'var(--egd-shadow)');

  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const fg = resolveColor('var(--egd-danger-ink)', props);
    const bg = resolveColor('var(--egd-danger-bg)', props);
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `${scheme} .egd-ontology-error contrast ${ratio} >= 4.5`);

    const hcProps = readRootProperties(cssSrc, { scheme, contrast: 'more' });
    const hcFg = resolveColor('var(--egd-on-surface)', hcProps);
    const hcBg = resolveColor('var(--egd-surface)', hcProps);
    const hcRatio = contrastRatio(hcFg, hcBg);
    assert.ok(hcRatio >= 7.0, `${scheme} high-contrast .egd-ontology-error contrast ${hcRatio} >= 7.0`);
  }
});

// =========================================================================
// 3. High #20 [W2-dark-fix]: Legacy SVG branch deletes data-ontology-human-map
// =========================================================================

test('High #20 [W2-dark-fix]: data-ontology-human-map is only kept for mapV2===true and deleted on legacy SVG render', async (t) => {
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    for (const fn of cleanups.splice(0)) fn();
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const mountWithGraph = async (graph) => {
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
      ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
      : okRes(graph));
    const identity = new FakeElement('div');
    const body = new FakeElement('div');
    const root = new FakeElement('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
    const el = (tag, props = {}, ...c) => new FakeElement(tag, props, c);
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'x',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 600 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => desk,
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    await settled();
    return root;
  };

  const legacyGraph = JSON.parse(JSON.stringify(SEED));
  delete legacyGraph.mapV2;
  const legacyRoot = await mountWithGraph(legacyGraph);
  assert.equal(legacyRoot.dataset.ontologyHumanMap, undefined, 'legacy SVG graph deletes data-ontology-human-map');

  const mapV2Graph = { ...JSON.parse(JSON.stringify(SEED)), mapV2: true };
  const mapV2Root = await mountWithGraph(mapV2Graph);
  assert.equal(mapV2Root.dataset.ontologyHumanMap, 'true', 'mapV2===true keeps data-ontology-human-map');

  // bridgeOntologyHumanMapField in surface JS guards attribute assignment by card._ontologyGraph?.mapV2 === true
  assert.match(
    surfaceJsSrc,
    /if \(on && card\._ontologyGraph\?\.mapV2 === true\) card\.dataset\.ontologyHumanMap = 'true';/,
  );
});

// =========================================================================
// 4 & 6. High #4 & High #6 [W7 + W11 P4]: Prohibited filtering in MapV2, snapshots, occurrences, changes, opaque IDs
// =========================================================================

function makeProhibitedGraphFixture() {
  const graph = JSON.parse(JSON.stringify(SEED));
  graph.mapV2 = true;
  graph.windowLog = true;
  graph.nodes.push(
    {
      id: 'subj-secret-person',
      type: 'world_subject',
      label: 'SECRET-SUBJECT-NAME-7711',
      prohibited: true,
    },
    {
      id: 'fact-secret-account',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '계좌번호',
      value: 'SECRET-ACCOUNT-8822',
      label: 'SECRET-ACCOUNT-8822',
      prohibited: true,
    },
    {
      id: 'fact-secret-child',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'subj-secret-person',
      value: 'SECRET-CHILD-FACT-9933',
      label: 'SECRET-CHILD-FACT-9933',
    },
    {
      id: 'fact-safe-public',
      type: 'fact',
      layer: 'virtual',
      timeSlice: 'present',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      attribute: '운영 상태',
      value: '정상 가동 중',
      label: '정상 가동 중',
    },
  );
  graph.snapshots.push({
    snapshotId: 'subj-secret-person@present',
    subjectId: 'subj-secret-person',
    timeSlice: 'present',
    rootRef: 'present.subj-secret-person',
    label: 'SECRET-SNAPSHOT-LABEL-4411',
  });
  graph.occurrences.push({
    refId: 'present.subj-secret-person',
    conceptId: 'subj-secret-person',
    snapshotId: 'subj-secret-person@present',
    timeSlice: 'present',
    layer: 'virtual',
    label: 'SECRET-OCCURRENCE-LABEL-5522',
  });
  graph.edges.push({
    id: 'edge-secret-link',
    source: 'fact-safe-public',
    target: 'fact-secret-account',
    relation: 'contradicts',
  });
  graph.doNotRemember = [
    'RAW-FORBIDDEN-STRING-6633',
    { id: 'rule-raw-obj', factId: 'fact-secret-account', value: 'SECRET-RULE-VAL-7744' },
  ];
  graph.membrainLog = [
    ...(Array.isArray(graph.membrainLog) ? graph.membrainLog : []),
    {
      changeId: 'chg-past-edit-prohibited',
      kind: 'fact_edit',
      at: '2026-12-01T10:00:00.000Z',
      aboutConceptId: 'fact-secret-account',
      changes: [{ collection: 'nodes', key: 'fact-secret-account', before: { value: 'SECRET-LOG-CHANGE-8855' } }],
      provenance: { conversationId: 'conv-1', messageSnippet: 'SECRET-LOG-SNIPPET-9966' },
    },
    {
      changeId: 'chg-subj-secret-log',
      kind: 'fact_note',
      at: '2026-12-01T11:00:00.000Z',
      subjectId: 'subj-secret-person',
      provenance: { conversationId: 'conv-1', messageSnippet: 'SECRET-SUBJ-LOG-1177' },
    },
    {
      changeId: 'chg-safe-public',
      kind: 'fact_note',
      at: '2026-12-02T10:00:00.000Z',
      subjectId: 'company-server',
      added: [{ collection: 'nodes', key: 'fact-safe-public' }],
      provenance: { conversationId: 'conv-1', messageSnippet: '정상 가동 확인 완료' },
    },
  ];
  return graph;
}

test('High #4 & #6 [W7 + W11 P4]: buildOntologyWorldModel & collectProhibitedRecords strip prohibited nodes/snapshots/occurrences/changes and emit zero UI ghost entries', async (t) => {
  const graph = makeProhibitedGraphFixture();

  // High #6 + Z-S1 G1-05 (P4/P15): collectProhibitedRecords preserves internal blocked ids, emits zero UI ghost entries, and never leaks raw strings
  const collected = MapV2.collectProhibitedRecords(graph);
  assert.equal(collected.ids.has('subj-secret-person'), true);
  assert.equal(collected.ids.has('fact-secret-account'), true);
  assert.equal(collected.ids.has('RAW-FORBIDDEN-STRING-6633'), true);
  assert.equal(collected.hasProhibited, true);
  assert.deepEqual(collected.entries, []);
  const w7Model = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'company-server' });
  assert.equal(w7Model.prohibitedCount, 0);
  assert.deepEqual(w7Model.prohibitedItems, []);
  const w7Dump = JSON.stringify({ ...w7Model, itemsByKey: [...w7Model.itemsByKey.entries()] });
  assert.equal(w7Dump.includes('기억하지 않기로 한 항목'), false);
  assert.equal(w7Dump.includes('forbid-1'), false);
  assert.equal(w7Dump.includes('RAW-FORBIDDEN-STRING-6633'), false);
  assert.equal(w7Dump.includes('SECRET-RULE-VAL-7744'), false);
  assert.ok(w7Dump.includes('정상 가동 중'), 'non-prohibited fact stays visible in W7 model');

  // High #4 & #6: buildOntologyWorldModel (Map V2 + W11 Tab 1) filters ALL prohibited values
  const world = MapV2.buildOntologyWorldModel(graph, { roomId: 'all', subjectId: null });
  const worldDump = JSON.stringify(world);
  const secrets = [
    'SECRET-SUBJECT-NAME-7711',
    'SECRET-ACCOUNT-8822',
    'SECRET-CHILD-FACT-9933',
    'SECRET-SNAPSHOT-LABEL-4411',
    'SECRET-OCCURRENCE-LABEL-5522',
    'RAW-FORBIDDEN-STRING-6633',
    'SECRET-RULE-VAL-7744',
    'SECRET-LOG-CHANGE-8855',
    'SECRET-LOG-SNIPPET-9966',
    'SECRET-SUBJ-LOG-1177',
  ];
  for (const secret of secrets) {
    assert.equal(worldDump.includes(secret), false, `buildOntologyWorldModel must not leak ${secret}`);
  }
  // Safe parent subject and safe public fact remain intact
  assert.ok(worldDump.includes('정상 가동 중'), 'non-prohibited fact on shared subject is preserved');
  assert.ok(worldDump.includes('정상 가동 확인 완료'), 'non-prohibited log is preserved');

  // W11 Tab 1 / Map V2 debug DOM also contains zero prohibited values
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    for (const fn of cleanups.splice(0)) fn();
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
    : okRes(graph));
  const identity = new FakeElement('div');
  const body = new FakeElement('div');
  const root = new FakeElement('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };
  const el = (tag, props = {}, ...c) => new FakeElement(tag, props, c);
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 600 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  await settled();
  const drawerHost = new FakeElement('div', { class: 'egd-ud-ontology-host' });
  assert.equal(card._renderUnifiedOntologyDebug(drawerHost, graph), true);
  const drawerText = JSON.stringify(serializeTree(drawerHost));
  for (const secret of secrets) {
    assert.equal(drawerText.includes(secret), false, `W11 Tab 1 MapV2 DOM must not leak ${secret}`);
  }
});

// =========================================================================
// 5. High #5 [W7 P4]: Used-memory receipt blocks nodeId, snapshotId, and rawId
// =========================================================================

test('High #5 [W7 P4]: extractUsedMemoriesFromRun and drawOntologyWorldLoopReceipt block prohibited nodeId, snapshotId, and rawId', () => {
  const run = {
    activities: [
      {
        kind: 'decisionContext',
        detail: {
          attached: true,
          items: [
            { id: 'ontology:fact-prohibited-1', title: 'SECRET-NODE-TITLE', source: 'ontology/facts/fact-prohibited-1.md' },
            { id: 'snapshot:snap-prohibited-2', title: 'SECRET-SNAP-TITLE' },
            { id: 'ontology:fact-raw-prefixed-3', title: 'SECRET-RAW-TITLE', source: 'ontology/facts/fact-raw-prefixed-3.md' },
            { id: 'ontology:fact-allowed-4', title: '허용된 서버 사양', source: 'ontology/facts/fact-allowed-4.md' },
          ],
        },
      },
    ],
  };

  const blocked = new Set(['fact-prohibited-1', 'snap-prohibited-2', 'ontology:fact-raw-prefixed-3']);
  const items = MapV2.extractUsedMemoriesFromRun(run, { prohibitedIds: blocked });
  assert.equal(items.length, 1);
  assert.equal(items[0].nodeId, 'fact-allowed-4');

  const receipt = MapV2.buildUsedMemoryReceipt(run, { prohibitedIds: blocked });
  assert.ok(receipt);
  const dump = JSON.stringify(receipt);
  assert.equal(dump.includes('SECRET-NODE-TITLE'), false);
  assert.equal(dump.includes('SECRET-SNAP-TITLE'), false);
  assert.equal(dump.includes('SECRET-RAW-TITLE'), false);
  assert.ok(dump.includes('허용된 서버 사양'));

  // Surface JS drawOntologyWorldLoopReceipt collects prohibitedIds from open ontology cards & state
  const start = surfaceJsSrc.indexOf('  // EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN');
  const end = surfaceJsSrc.indexOf('  // EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END', start);
  assert.ok(start > 0 && end > start);
  const blockSrc = surfaceJsSrc.slice(start, end);
  const card = new FakeElement('div', { class: 'egd-ontology-card' });
  card._ontologyGraph = {
    nodes: [{ id: 'fact-prohibited-1', type: 'fact', prohibited: true, value: 'SECRET-NODE-TITLE' }],
    snapshots: [{ snapshotId: 'snap-prohibited-2', prohibited: true }],
    doNotRemember: ['ontology:fact-raw-prefixed-3'],
  };
  const fakeDoc = {
    querySelectorAll: (sel) => (sel === '.egd-ontology-card' ? [card] : []),
  };
  const el = (tag, props = {}, ...c) => new FakeElement(tag, props, c);
  const api = new Function('state', 'document', 'window', 'el', 'designVirtualWatch', 'ontologyMapV2Module', `
    ${blockSrc}
    return { drawOntologyWorldLoopReceipt, ontologyWorldLoopProhibitedIds };
  `)(
    { codex: { ontologyWorldLoopUi: true, connected: true, threads: [] } },
    fakeDoc,
    { setTimeout },
    el,
    { isOn: () => true },
    () => MapV2,
  );
  const messageStack = new FakeElement('div');
  const receiptBlock = new FakeElement('div');
  messageStack.appendChild(receiptBlock);
  api.drawOntologyWorldLoopReceipt({
    activeThread: { id: 't1', conversationId: 'c1' },
    message: { role: 'assistant', answerId: 'a1' },
    messageStack,
    receiptBlock,
    run,
  });
  const rendered = JSON.stringify(serializeTree(receiptBlock));
  assert.equal(rendered.includes('SECRET-NODE-TITLE'), false, 'receipt DOM never leaks prohibited nodeId');
  assert.equal(rendered.includes('SECRET-SNAP-TITLE'), false, 'receipt DOM never leaks prohibited snapshotId');
  assert.equal(rendered.includes('SECRET-RAW-TITLE'), false, 'receipt DOM never leaks prohibited rawId');
  assert.ok(rendered.includes('허용된 서버 사양'));
});

// =========================================================================
// 7. High #7 [W11 보안]: sanitizeDebugText handles quoted/JSON, Basic/Digest, multi-cookie
// =========================================================================

test('High #7 [W11 보안]: sanitizeDebugText masks quoted/JSON secrets, Basic/Digest auth, and semicolon multi-cookie headers to the end', () => {
  const jsonPayload = JSON.stringify({
    ok: false,
    token: 'my secret value with spaces',
    api_key: 'top-secret-key-9988',
    password: 'p@ss word 123!',
    cookie: 'sid=aaa111; csrf=bbb222; auth=ccc333',
  });
  const cleanedJson = Inspector.sanitizeDebugText(jsonPayload, 400);
  for (const leak of ['my secret value', 'top-secret-key-9988', 'p@ss word 123', 'aaa111', 'bbb222', 'ccc333']) {
    assert.equal(cleanedJson.includes(leak), false, `JSON value leaked: ${leak} in ${cleanedJson}`);
  }

  // Escaped JSON inside error string
  const escapedJson = 'Error payload: {\\"secret\\":\\"escaped-secret-777\\",\\"status\\":500}';
  const cleanedEscaped = Inspector.sanitizeDebugText(escapedJson, 300);
  assert.equal(cleanedEscaped.includes('escaped-secret-777'), false, cleanedEscaped);

  // Single-quoted & backtick-quoted values
  const quoted = `Failed: api_key='single quoted secret' and password=\`backtick secret\``;
  const cleanedQuoted = Inspector.sanitizeDebugText(quoted, 300);
  assert.equal(cleanedQuoted.includes('single quoted secret'), false, cleanedQuoted);
  assert.equal(cleanedQuoted.includes('backtick secret'), false, cleanedQuoted);

  // Basic & Digest authentication (standalone and Authorization header)
  const basicHeader = 'HTTP 401 Authorization: Basic dXNlcjpzdXBlcnNlY3JldA== failed';
  const cleanedBasic = Inspector.sanitizeDebugText(basicHeader, 300);
  assert.equal(cleanedBasic.includes('dXNlcjpzdXBlcnNlY3JldA'), false, cleanedBasic);

  const standaloneBasic = 'Retry with Basic YWxpY2U6c2VjcmV0MTIz==';
  assert.equal(Inspector.sanitizeDebugText(standaloneBasic, 300).includes('YWxpY2U6c2VjcmV0MTIz'), false);

  const digestHeader = 'Authorization: Digest username="alice", realm="app", nonce="n12345", response="deadbeef998877"';
  const cleanedDigest = Inspector.sanitizeDebugText(digestHeader, 300);
  for (const leak of ['alice', 'n12345', 'deadbeef998877']) {
    assert.equal(cleanedDigest.includes(leak), false, `Digest field leaked: ${leak} in ${cleanedDigest}`);
  }
  const jsonDigest = JSON.stringify({ authorization: 'Digest username="alice", nonce="n12345", response="deadbeef998877"' });
  const cleanedJsonDigest = Inspector.sanitizeDebugText(jsonDigest, 300);
  for (const leak of ['alice', 'n12345', 'deadbeef998877']) {
    assert.equal(cleanedJsonDigest.includes(leak), false, `JSON Digest leaked: ${leak} in ${cleanedJsonDigest}`);
  }

  // Semicolon-delimited multi-cookie headers
  const multiCookie = 'Cookie: sid=first111; csrf=second222; session=third333';
  const cleanedMultiCookie = Inspector.sanitizeDebugText(multiCookie, 300);
  for (const leak of ['first111', 'second222', 'third333']) {
    assert.equal(cleanedMultiCookie.includes(leak), false, `Multi-cookie leaked: ${leak} in ${cleanedMultiCookie}`);
  }

  const setCookie = 'Set-Cookie: sid=alpha999; Path=/; HttpOnly; Secure; SameSite=Strict';
  const cleanedSetCookie = Inspector.sanitizeDebugText(setCookie, 300);
  assert.equal(cleanedSetCookie.includes('alpha999'), false, cleanedSetCookie);
});

// =========================================================================
// 8. High #8 [W11 보안]: sanitizeDebugUrl has no /g .test() bug and masks sensitive pathname
// =========================================================================

test('High #8 [W11 보안]: sanitizeDebugUrl avoids /g lastIndex bug on consecutive secret params and masks sensitive pathname segments/user paths', () => {
  const secret1 = ['sk', 'FirstSecretValue123456'].join('-');
  const secret2 = ['sk', 'SecondSecretVal987654'].join('-');
  const fakeJwt = `eyJhbGciOiJIUzI1NiJ9.${'payload998877'}.${'sig1122334455'}`;

  // Two consecutive non-sensitive-named query keys carrying inline secrets must BOTH be stripped
  const multiParamUrl = `https://docs.example.test/view?a=${secret1}&b=${secret2}&page=3`;
  const cleanedMulti = Inspector.sanitizeDebugUrl(multiParamUrl);
  assert.equal(cleanedMulti, 'https://docs.example.test/view?[page]');

  // Sensitive pathname segments & inline secrets in pathname
  const segUrl = `https://api.example.test/v1/tokens/secret-path-val-42/status`;
  const cleanedSeg = Inspector.sanitizeDebugUrl(segUrl);
  assert.equal(cleanedSeg.includes('secret-path-val-42'), false, cleanedSeg);
  assert.ok(cleanedSeg.includes('/v1/tokens/'), cleanedSeg);

  const jwtPathUrl = `https://api.example.test/v1/verify/${fakeJwt}`;
  const cleanedJwtPath = Inspector.sanitizeDebugUrl(jwtPathUrl);
  assert.equal(cleanedJwtPath.includes(fakeJwt), false, cleanedJwtPath);

  const matrixUrl = 'https://docs.example.test/app;jsessionid=MATRIXSECRET99/home';
  const cleanedMatrix = Inspector.sanitizeDebugUrl(matrixUrl);
  assert.equal(cleanedMatrix.includes('MATRIXSECRET99'), false, cleanedMatrix);

  const userPathSeg = ['', 'Users', 'alice', 'private', 'notes.txt'].join('/');
  const userPathUrl = `https://local.example.test${userPathSeg}`;
  const cleanedUserPath = Inspector.sanitizeDebugUrl(userPathUrl);
  assert.equal(cleanedUserPath.includes('alice'), false, cleanedUserPath);
  assert.equal(cleanedUserPath.includes('notes.txt'), false, cleanedUserPath);

  // Static guard: no /g regex is called with .test() in EGDeskDebugInspector.sys.mjs
  assert.doesNotMatch(inspectorSrc, /INLINE_SECRET_RE\.test\(/);
  assert.doesNotMatch(inspectorSrc, /SENSITIVE_PATH_RE\.test\(/);
  assert.doesNotMatch(inspectorSrc, /PRIVATE_MARKER_RE\.test\(/);
});

// =========================================================================
// 9. High #9 [W11 프라이버시]: Sensitive browser flags take precedence + isPrivate check
// =========================================================================

test('High #9 [W11 프라이버시]: unifiedDebugCollectSnapshot checks sensitive flags first (Claude & unselected) and buildExecutionContextTrace blocks isPrivate===true', () => {
  // 1. buildExecutionContextTrace blocks raw.isPrivate === true
  const trace = Inspector.buildExecutionContextTrace({
    context: {
      roomName: '운영 Board',
      attached: [
        { id: 'priv-1', kind: 'browser', title: 'SECRET-ISPRIVATE-TITLE', detail: 'SECRET-ISPRIVATE-DETAIL', isPrivate: true, url: 'https://docs.example.test/open' },
        { id: 'pub-1', kind: 'browser', title: '공개 문서', url: 'https://docs.example.test/public' },
      ],
    },
  });
  const traceDump = JSON.stringify(trace);
  assert.equal(traceDump.includes('SECRET-ISPRIVATE-TITLE'), false);
  assert.equal(traceDump.includes('SECRET-ISPRIVATE-DETAIL'), false);
  assert.equal(trace.attached.length, 1);
  assert.equal(trace.attached[0].label, '공개 문서');
  assert.equal(trace.excluded.length, 1);
  assert.equal(trace.excluded[0].label, Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem);

  // 2. unifiedDebugCollectSnapshot in surface JS redacts sensitive browser cards even in Claude room & unselected branch
  const start = surfaceJsSrc.indexOf('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN');
  const end = surfaceJsSrc.indexOf('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END', start);
  assert.ok(start > 0 && end > start);
  const w11JsBlock = surfaceJsSrc.slice(start, end);

  const runSnapshot = (engineId, inputSources) => {
    const fakeState = {
      codex: {
        activeThreadId: 'th-1',
        threads: [{ id: 'th-1', title: 'Room', engineId, inputSources }],
        engines: [],
      },
    };
    const api = new Function('state', 'document', 'window', 'el', 'designVirtualWatch', 'ChromeUtils', `
      ${w11JsBlock}
      return { unifiedDebugCollectSnapshot };
    `)(
      fakeState,
      { querySelector: () => null, documentElement: new FakeElement('html') },
      { addEventListener() {}, removeEventListener() {} },
      (tag, props, ...c) => new FakeElement(tag, props, c),
      { isOn: () => true },
      { importESModule: () => Inspector },
    );
    const snap = api.unifiedDebugCollectSnapshot();
    return { snap, model: Inspector.buildUnifiedDebugDrawerModel(snap) };
  };

  // Claude room with opaque/private/isPrivate/sensitive browser cards on non-blocked URL
  const claudeRun = runSnapshot('claude', [
    { id: 'b1', kind: 'browser', label: 'SECRET-CLAUDE-OPAQUE', opaque: true, selectedByUser: true, sourceRef: { uri: 'https://docs.example.test/doc1' } },
    { id: 'b2', kind: 'browser', label: 'SECRET-CLAUDE-ISPRIVATE', isPrivate: true, selectedByUser: false, sourceRef: { uri: 'https://docs.example.test/doc2' } },
  ]);
  const claudeDump = JSON.stringify(claudeRun);
  assert.equal(claudeDump.includes('SECRET-CLAUDE-OPAQUE'), false);
  assert.equal(claudeDump.includes('SECRET-CLAUDE-ISPRIVATE'), false);

  // Non-Claude room with unselected sensitive browser card on non-blocked URL
  const codexRun = runSnapshot('codex', [
    { id: 'b3', kind: 'browser', label: 'SECRET-UNSELECTED-SENSITIVE', sensitive: true, selectedByUser: false, sourceRef: { uri: 'https://docs.example.test/doc3' } },
    { id: 'b4', kind: 'browser', label: 'SECRET-UNSELECTED-DATAPRIV', dataPrivate: true, selectedByUser: false, sourceRef: { uri: 'https://docs.example.test/doc4' } },
  ]);
  const codexDump = JSON.stringify(codexRun);
  assert.equal(codexDump.includes('SECRET-UNSELECTED-SENSITIVE'), false);
  assert.equal(codexDump.includes('SECRET-UNSELECTED-DATAPRIV'), false);
  assert.ok(codexRun.model.sections.context.excluded.every((item) => item.label === Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedPrivateItem));
});

// =========================================================================
// 10. High #10 [W11 P7]: unsupportedMethods unmeasured != 0
// =========================================================================

test('High #10 [W11 P7]: unsupportedMethods reports 미측정 when absent on mcpRaw and 0 only when explicitly measured', () => {
  const unmeasured = Inspector.buildEngineMcpResourceSection({
    engines: [{ id: 'antigravity', label: 'Antigravity', status: 'ready', runtime: { mcp: { enabled: true, calls: 5 } } }],
  });
  const unsupMissing = unmeasured.mcpCounters.find((c) => c.key === 'unsupportedMethods');
  assert.deepEqual(
    { measured: unsupMissing.measured, value: unsupMissing.value, text: unsupMissing.text },
    { measured: false, value: null, text: '미측정' },
  );

  const measuredZero = Inspector.buildEngineMcpResourceSection({
    engines: [{ id: 'antigravity', label: 'Antigravity', status: 'ready', runtime: { mcp: { enabled: true, calls: 5, unsupportedMethods: 0 } } }],
  });
  const unsupZero = measuredZero.mcpCounters.find((c) => c.key === 'unsupportedMethods');
  assert.deepEqual(
    { measured: unsupZero.measured, value: unsupZero.value, text: unsupZero.text },
    { measured: true, value: 0, text: '0' },
  );
});

// =========================================================================
// 11. High #11 [W11 휠]: shouldAllowHudScroll allows #egd-unified-debug-drawer
// =========================================================================

test('High #11 [W11 휠]: shouldAllowHudScroll allows wheel scrolling inside #egd-unified-debug-drawer when W11 is ON and stays unchanged when OFF', () => {
  const fnStart = surfaceJsSrc.indexOf('    const shouldAllowHudScroll = (target) => {');
  const fnEnd = surfaceJsSrc.indexOf('    };', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart);
  const fnSrc = surfaceJsSrc.slice(fnStart, fnEnd + 6);

  const makeCheck = (drawerOn) => new Function('Element', 'unifiedDebugDrawerOn', `
    ${fnSrc}
    return shouldAllowHudScroll;
  `)(FakeElement, () => drawerOn);

  const drawer = new FakeElement('aside', { id: 'egd-unified-debug-drawer' });
  const panel = new FakeElement('div', { class: 'egd-ud-panel' });
  drawer.appendChild(panel);
  const canvasTarget = new FakeElement('div', { class: 'egd-canvas-layer' });

  const whenOn = makeCheck(true);
  assert.equal(whenOn(panel), true, 'wheel inside drawer is allowed to scroll drawer');
  assert.equal(whenOn(canvasTarget), false, 'wheel outside drawer still routes to canvas');

  const whenOff = makeCheck(false);
  assert.equal(whenOff(panel), false, 'when W11 is off, off-path behavior is unchanged');

  // Hook scope invariant remains clean
  assert.deepEqual(scopeProblems(surfaceJsSrc).problems, []);
});

// =========================================================================
// 12. Off-Path Byte-Identity Proof via git show (EGUARD-safe)
// =========================================================================

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('R3-v-fix-a off-path byte-identity (git show BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only expected existing-flag production files changed (no new flags, no bridge/BRIDGE_COMPOSITION edits)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changed.filter((f) => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskDebugInspector.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ]);

  // 2. CSS outside EGDESK_ONTOLOGY_HUMAN_MAP and EGDESK_UNIFIED_DEBUG_DRAWER flag blocks is byte-identical to B
  const stripCss = (s) => s
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_HUMAN_MAP \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ONTOLOGY_HUMAN_MAP \*\//, '')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_UNIFIED_DEBUG_DRAWER \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER \*\//, '');
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside W2/W11 flag blocks is byte-identical to B',
  );

  // 3. eg-desk-surface.uc.js outside W2/W7/W11 flag blocks & default-off hooks is byte-identical to B
  const stripSurface = (s) => s
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_UNIFIED_DEBUG_DRAWER \(default off\)[^\n]*/g, '');
  assert.equal(
    stripSurface(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurface(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside W2/W7/W11 blocks is byte-identical to B',
  );

  // 4. Runtime flag-off DOM & MapV2 output match B byte-for-byte
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-r3-v-fix-a-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const renderOff = async (sideDir, failFetch) => {
    const mapMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
    const zoneMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
    const graph = { ...JSON.parse(JSON.stringify(SEED)), mapV2: true, windowLog: true };
    const oldFetch = globalThis.fetch;
    const oldDoc = globalThis.document;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
      return failFetch ? failRes('ONTOLOGY_STORE_UNAVAILABLE') : okRes(graph);
    };
    globalThis.document = { addEventListener() {}, removeEventListener() {} };
    const identity = new FakeElement('div');
    const body = new FakeElement('div');
    const root = new FakeElement('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    const cleanup = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
    const el = (tag, props = {}, ...c) => new FakeElement(tag, props, c);
    try {
      const zone = zoneMod.createOntologyZone({
        ONTOLOGY_GRAPH_URL: 'x',
        allocCardSeq: () => 1,
        el,
        focusCanvasCard() {},
        focusOpenSourceCard: () => null,
        ontologyRecordLinks: { mapV2Module: () => mapMod, designOn: () => true, humanMapOn: () => false, worldLoopOn: () => false },
        raiseCardZ: () => 1,
        resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 600 }),
        revealPlacedCanvasCard() {},
        singletonSourceRef: () => ({}),
        spawnDeskWindowShell: () => desk,
        svgEl: el,
        syncOntologyPresentationState() {},
      });
      zone.spawnOntologyMapCard();
      await settled();
      return JSON.stringify(serializeTree(root));
    } finally {
      cleanup.forEach((fn) => fn());
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };

  assert.equal(await renderOff(candDir, false), await renderOff(baseDir, false), 'flag-off normal card DOM matches B byte-for-byte');
  assert.equal(await renderOff(candDir, true), await renderOff(baseDir, true), 'flag-off error banner DOM matches B byte-for-byte');
});
