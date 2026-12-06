// R3-v-fix-review: regression tests for 5 review defects (High 1 + Medium 2 + Low 2)
// behind existing default-off flags, plus V9 hook scope & git-show off-path byte-identity proof.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as CFC from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');

const BASE_COMMIT = '9e02f292cc1a6ca1c104b27a53ad62472642d637';
const CANDIDATE_COMMIT = 'a48e2d64b322213aa999d2eb196e468e5a9d7a36';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');

function extractJsBlock(src, name) {
  const begin = src.indexOf(`  // EGD-DESIGN-V9-${name}-JS-BEGIN`);
  const end = src.indexOf(`  // EGD-DESIGN-V9-${name}-JS-END`);
  assert.ok(begin > 0 && end > begin, `missing JS block ${name}`);
  return src.slice(begin, end);
}

// ---- Lightweight fake DOM ----
function makeEl(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    id: props.id || '',
    title: props.title || '',
    value: props.value || '',
    hidden: Boolean(props.hidden),
    isConnected: true,
    style: props.style ? { ...props.style } : {},
    children: [],
    parentNode: null,
    dataset,
    attrs,
    listeners,
    onclick: props.onclick || null,
    onkeydown: props.onkeydown || null,
    classList: {
      contains: c => classSet.has(c),
      add: (...cs) => cs.forEach(c => c && classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') node.id = String(v);
      if (k === 'hidden') node.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'hidden') node.hidden = false;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    get textContent() { return node.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); },
    set textContent(v) {
      for (const ch of node.children) if (ch && typeof ch === 'object') ch.parentNode = null;
      node.children = v ? [String(v)] : [];
    },
    append(...cs) { for (const c of cs) node.appendChild(c); },
    appendChild(child) {
      if (child == null || child === false) return null;
      if (typeof child === 'string' || typeof child === 'number') {
        node.children.push(String(child));
        return null;
      }
      if (child.parentNode) child.remove();
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child == null || child === false) return null;
      if (child.parentNode) child.remove();
      child.parentNode = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    replaceChildren(...items) {
      for (const ch of node.children) if (ch && typeof ch === 'object') ch.parentNode = null;
      node.children = [];
      for (const ch of items.flat()) node.appendChild(ch);
    },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    get nextSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 ? (node.parentNode.children[idx + 1] || null) : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (list) listeners.set(type, list.filter(x => x !== fn));
    },
    dispatchEvent(ev) {
      const e = {
        target: node,
        currentTarget: node,
        defaultPrevented: false,
        preventDefault() { e.defaultPrevented = true; },
        stopPropagation() { e._stopped = true; },
        ...ev,
      };
      if (e.type === 'click' && typeof node.onclick === 'function') node.onclick(e);
      if (e.type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(e);
      for (const fn of (listeners.get(e.type) || []).slice()) fn(e);
      return e;
    },
    focus() {},
    contains(target) {
      for (let cur = target; cur; cur = cur.parentNode) if (cur === node) return true;
      return false;
    },
    matches(sel) {
      return String(sel || '').split(',').some(part => {
        const clean = part.trim().replace(/^:scope\s*>\s*/, '').replace(/^:scope\s*/, '');
        const tagMatch = /^[a-zA-Z0-9_-]+/.exec(clean);
        let rest = clean;
        if (tagMatch) {
          if (node.tagName !== tagMatch[0].toUpperCase()) return false;
          rest = rest.slice(tagMatch[0].length);
        }
        const tokens = rest.match(/#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]/g) || [];
        for (const tok of tokens) {
          if (tok.startsWith('#') && node.id !== tok.slice(1)) return false;
          if (tok.startsWith('.') && !node.classList.contains(tok.slice(1))) return false;
          if (tok.startsWith('[')) {
            const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(tok);
            if (!m) return false;
            if (m[2] === undefined ? !node.hasAttribute(m[1]) : node.getAttribute(m[1]) !== m[2]) return false;
          }
        }
        return true;
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (typeof ch !== 'object') continue;
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  if (props.class) for (const c of String(props.class).split(/\s+/).filter(Boolean)) classSet.add(c);
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'value', 'hidden', 'style', 'data', 'onclick', 'onkeydown'].includes(k) || v == null || v === false) continue;
    node.setAttribute(k, v === true ? '' : v);
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) {
      dataset[k] = String(v);
      attrs.set(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
    }
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

// ============================================================================
// High #1: W7/W11 P4 transitive prohibited filtering in EGDeskOntologyMapV2
// ============================================================================

test('High #1: filterProhibitedGraph removes earlier child nodes & snapshotId/occurrence chains via fixpoint loop', () => {
  const graph = {
    mapV2: true,
    // Intentionally place child/descendant nodes BEFORE the prohibited subject & snapshot
    nodes: [
      { id: 'fact-via-about', type: 'fact', aboutConceptId: 'fact-on-snap', label: '간접 누출 사실' },
      { id: 'fact-on-snap', type: 'fact', snapshotId: 'snap-secret', label: '스냅샷 경유 금지 사실' },
      { id: 'fact-via-occ', type: 'fact', partId: 'occ-child', label: '부품 경유 금지 사실' },
      { id: 'fact-child-before', type: 'fact', subjectId: 'subj-secret', label: '배열 앞쪽 하위 사실' },
      { id: 'subj-ok', type: 'world_subject', label: '정상 주체' },
      { id: 'fact-ok', type: 'fact', subjectId: 'subj-ok', label: '정상 사실', supersededBy: 'fact-on-snap' },
      { id: 'subj-secret', type: 'world_subject', label: '금지 주체', prohibited: true },
    ],
    snapshots: [
      { snapshotId: 'snap-secret', subjectId: 'subj-secret', rootRef: 'occ-root', label: '금지 스냅샷' },
      { snapshotId: 'snap-ok', subjectId: 'subj-ok', rootRef: 'occ-ok', label: '정상 스냅샷' },
    ],
    occurrences: [
      // Child occurrence placed BEFORE parent occurrence
      { refId: 'occ-child', parentRef: 'occ-root', conceptId: 'c-child', snapshotId: 'snap-other' },
      { refId: 'occ-root', conceptId: 'c-root', snapshotId: 'snap-secret' },
      { refId: 'occ-ok', conceptId: 'c-ok', snapshotId: 'snap-ok' },
    ],
    edges: [
      { id: 'e-bad', source: 'fact-via-about', target: 'subj-ok' },
      { id: 'e-ok', source: 'fact-ok', target: 'subj-ok' },
    ],
    membrainLog: [
      { changeId: 'log-bad-transitive', kind: 'fact_note', factId: 'fact-via-about' },
      { changeId: 'log-ok', kind: 'fact_note', factId: 'fact-ok', subjectId: 'subj-ok' },
    ],
    lint: {
      findings: [
        { id: 'lint-bad', nodeId: 'fact-on-snap', message: 'secret lint' },
        { id: 'lint-ok', nodeId: 'fact-ok', message: 'ok lint' },
      ],
    },
  };

  const filtered = MapV2.filterProhibitedGraph(graph);
  assert.deepEqual(filtered.nodes.map(n => n.id), ['subj-ok', 'fact-ok']);
  assert.equal(filtered.nodes.find(n => n.id === 'fact-ok').supersededBy, null);
  assert.deepEqual(filtered.snapshots.map(s => s.snapshotId), ['snap-ok']);
  assert.deepEqual(filtered.occurrences.map(o => o.refId), ['occ-ok']);
  assert.deepEqual(filtered.edges.map(e => e.id), ['e-ok']);
  assert.deepEqual(filtered.membrainLog.map(l => l.changeId), ['log-ok']);
  assert.deepEqual(filtered.lint.findings.map(f => f.id), ['lint-ok']);
});

test('High #1: extractUsedMemoriesFromRun auto-merges graph prohibitions & transitive closure and checks subjectId/snapshotId', () => {
  const graph = {
    mapV2: true,
    nodes: [
      { id: 'fact-on-snap', type: 'fact', snapshotId: 'snap-secret', label: '스냅샷 경유 비밀' },
      { id: 'fact-child', type: 'fact', subjectId: 'subj-secret', label: '주체 경유 비밀' },
      { id: 'subj-secret', type: 'world_subject', label: '금지 주체', doNotRemember: true },
      { id: 'subj-ok', type: 'world_subject', label: '공개 주체' },
      { id: 'fact-ok', type: 'fact', subjectId: 'subj-ok', label: '공개 사실' },
    ],
    snapshots: [
      { snapshotId: 'snap-secret', subjectId: 'subj-secret', label: '비밀 스냅샷' },
    ],
  };

  const run = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:fact-on-snap', kind: 'fact' },
          { id: 'ontology:fact-child', kind: 'fact' },
          { id: 'snapshot:snap-secret', kind: 'snapshot' },
          { id: 'ontology:fact-with-subj', subjectId: 'subj-secret', label: '직접 주체 참조 비밀' },
          { id: 'ontology:fact-ok', kind: 'fact' },
        ],
      },
    }],
  };

  // Even without passing prohibitedIds, graph prohibitions + transitive closure must apply automatically
  const used = MapV2.extractUsedMemoriesFromRun(run, { graph });
  assert.deepEqual(used.map(x => x.nodeId), ['fact-ok']);
  assert.equal(used[0].title, '공개 사실');

  const receipt = MapV2.buildUsedMemoryReceipt(run, { graph });
  assert.ok(receipt.text.includes('공개 사실'), `receipt text should include allowed fact: ${receipt.text}`);
  assert.equal(receipt.text.includes('비밀'), false);
  assert.deepEqual(receipt.factIds, ['fact-ok']);
  assert.deepEqual(receipt.snapshotIds, []);

  // Even when graph is omitted, explicit prohibitedIds blocks items matching item.subjectId
  const usedNoGraph = MapV2.extractUsedMemoriesFromRun(
    {
      usedMemories: [
        { id: 'ontology:f-1', subjectId: 'subj-blocked', title: '숨겨야 할 기억' },
        { id: 'ontology:f-2', subjectId: 'subj-safe', title: '정상 기억' },
      ],
    },
    { prohibitedIds: new Set(['subj-blocked']) },
  );
  assert.deepEqual(usedNoGraph.map(x => x.nodeId), ['f-2']);
});

// ============================================================================
// Medium #1: W11 hyphenated sensitive headers/keys inline masking
// ============================================================================

test('Medium #1: sanitizeDebugText masks hyphenated api-key and private-key headers/JSON/KV pairs', () => {
  const cases = [
    ['Request failed with X-Api-Key: sk_live_demo_99999999', 'sk_live_demo_99999999'],
    ['payload {"x-api-key": "demo-header-val-42"}', 'demo-header-val-42'],
    ['config private-key=raw_pem_body_xyz123', 'raw_pem_body_xyz123'],
    ['payload {"private-key": "pem-inline-secret-99"}', 'pem-inline-secret-99'],
    ['header x-private-key: inline_val_777', 'inline_val_777'],
  ];

  for (const [raw, secretFrag] of cases) {
    const out = Inspector.sanitizeDebugText(raw, 240);
    assert.ok(out.includes(Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedSecret), `expected redaction in: ${out}`);
    assert.equal(out.includes(secretFrag), false, `secret "${secretFrag}" leaked in: ${out}`);
  }

  // Benign non-sensitive keys must not be over-masked
  const benign = Inspector.sanitizeDebugText('item-key=card-12 authFailed=0', 200);
  assert.ok(benign.includes('item-key=card-12'));
  assert.ok(benign.includes('authFailed=0'));
});

// ============================================================================
// Medium #2: W7 syncOntologyWorldLoopActive default-off path isolation
// ============================================================================

test('Medium #2: syncOntologyWorldLoopActive does 0 DOM queries and 0 card re-renders when flag is off', () => {
  let queryCalls = 0;
  let cardRenders = 0;
  let lookOn = false;

  const card = makeEl('div', { class: 'egd-ontology-card' });
  card._ontologyGraph = { mapV2: true };
  card._ontologyRender = () => { cardRenders += 1; };

  const usedRow = makeEl('div', { class: 'egd-ontology-loop-used-row' });
  const receipts = makeEl('div', { class: 'egd-codex-receipts' }, usedRow);
  const input = makeEl('textarea', { class: 'egd-codex-input', data: { memoryLoopAction: 'correct', memoryLoopItem: 'fact-1' } });
  const root = makeEl('html', {}, card, receipts, input);

  const doc = {
    documentElement: root,
    querySelectorAll(sel) {
      queryCalls += 1;
      return root.querySelectorAll(sel);
    },
  };
  const win = {
    setTimeout: fn => fn(),
    addEventListener() {},
    removeEventListener() {},
  };
  const state = { codex: { connected: true, threads: [] } };

  const block = extractJsBlock(jsSrc, 'ONTOWORLDLOOP');
  const api = new Function(
    'state', 'document', 'window', 'designVirtualWatch',
    `${block}\nreturn { syncOntologyWorldLoopActive, bridgeOntologyWorldLoopField };`,
  )(state, doc, win, { isOn: () => lookOn });

  // Flag is OFF: toggling designVirtual OFF -> ON -> OFF must cause 0 DOM queries and 0 renders
  assert.equal(api.syncOntologyWorldLoopActive(), false);
  lookOn = true;
  assert.equal(api.syncOntologyWorldLoopActive(), false);
  lookOn = false;
  assert.equal(api.syncOntologyWorldLoopActive(), false);
  assert.equal(queryCalls, 0, 'flag-off sync must not query DOM');
  assert.equal(cardRenders, 0, 'flag-off sync must not re-render ontology cards');

  // Enable flag + look ON -> activates and re-renders once
  lookOn = true;
  api.bridgeOntologyWorldLoopField({ capabilities: { ontologyWorldLoop: true } });
  assert.ok(cardRenders >= 1);

  // Turn look OFF -> cleans up DOM & resets history guard
  const rendersBeforeOff = cardRenders;
  lookOn = false;
  assert.equal(api.syncOntologyWorldLoopActive(), false);
  assert.equal(cardRenders, rendersBeforeOff + 1);
  assert.equal(input.dataset.memoryLoopAction, undefined);
  assert.equal(input.dataset.memoryLoopItem, undefined);
  assert.equal(root.querySelectorAll('.egd-ontology-loop-used-row').length, 0);

  // Subsequent call while still OFF does 0 DOM queries again
  const queriesAfterCleanup = queryCalls;
  assert.equal(api.syncOntologyWorldLoopActive(), false);
  assert.equal(queryCalls, queriesAfterCleanup, 'subsequent off calls after cleanup must not query DOM');
});

// ============================================================================
// Low #1: W11 Tab 1 KPI excludes prohibited & transitive prohibited records
// ============================================================================

test('Low #1: buildOntologyDebugSection excludes prohibited records from Tab 1 KPI and matches MapV2 counts', () => {
  const graph = {
    mapV2: true,
    // Stale unfiltered counts that include prohibited items
    counts: { subjects: 2, facts: 3, totalLogs: 3, lintFindings: 2 },
    nodes: [
      { id: 'fact-trans', type: 'fact', snapshotId: 'snap-forbid', label: '전이 금지 사실' },
      { id: 'fact-forbid', type: 'fact', subjectId: 'subj-forbid', label: '금지 주체 사실' },
      { id: 'subj-forbid', type: 'world_subject', label: '금지 주체', prohibited: true },
      { id: 'subj-ok', type: 'world_subject', label: '정상 주체' },
      { id: 'fact-ok', type: 'fact', subjectId: 'subj-ok', label: '정상 사실' },
    ],
    snapshots: [
      { snapshotId: 'snap-forbid', subjectId: 'subj-forbid', label: '금지 스냅샷' },
      { snapshotId: 'snap-ok', subjectId: 'subj-ok', label: '정상 스냅샷' },
    ],
    membrainLog: [
      { changeId: 'log-forbid-1', kind: 'fact_note', factId: 'fact-forbid', canRevert: true },
      { changeId: 'log-forbid-2', kind: 'fact_note', factId: 'fact-trans', canRevert: true },
      { changeId: 'log-ok', kind: 'fact_note', factId: 'fact-ok', subjectId: 'subj-ok', canRevert: true },
    ],
    lint: {
      findings: [
        { id: 'lint-forbid', nodeId: 'fact-trans', message: 'hidden' },
        { id: 'lint-ok', nodeId: 'fact-ok', message: 'visible' },
      ],
    },
  };

  const mapModel = MapV2.buildOntologyWorldModel(graph);
  const debugSection = Inspector.buildOntologyDebugSection({ ontology: { graph } });
  const byKey = Object.fromEntries(debugSection.metrics.map(m => [m.key, m.value]));

  assert.equal(byKey.subjects, mapModel.counts.subjects);
  assert.equal(byKey.subjects, 1);
  assert.equal(byKey.facts, mapModel.counts.facts);
  assert.equal(byKey.facts, 1);
  assert.equal(byKey.logs, mapModel.counts.totalLogs);
  assert.equal(byKey.logs, 1);
  assert.equal(byKey.lintFindings, 1);
  assert.equal(byKey.revertable, 1);
});

// ============================================================================
// Low #2: W13 syncChatFirstComposerActive prefers live thread on look OFF->ON
// ============================================================================

test('Low #2: syncChatFirstComposerActive looks up latest thread in state.codex.threads before _egdCfcContext fallback', () => {
  let lookOn = true;
  const root = makeEl('html');
  const attachBtn = makeEl('button', { type: 'button', data: { testid: 'chat-attach-open' } }, '+');
  const tray = makeEl('div', { class: 'egd-chat-input-tray' }, attachBtn);
  const input = makeEl('textarea', { class: 'egd-codex-input', data: { threadId: 'th-1' } });
  const inputRow = makeEl('div', { class: 'egd-codex-input-row' }, tray, input);
  const footer = makeEl('div', { class: 'egd-codex-footer' }, inputRow);
  const host = makeEl('div', { id: 'egd-codex-hud', class: 'egd-codex-hud' }, footer);
  root.appendChild(host);

  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const staleThread = { id: 'th-1', title: '구버전 방', inputSources: [], briefingInputs: [] };
  const freshThread = {
    id: 'th-1',
    title: '최신 방',
    inputSources: [{ id: 'src-1', kind: 'file', label: '새 첨부' }],
    briefingInputs: [],
  };
  const state = {
    codex: {
      connected: true,
      activeThreadId: 'th-1',
      authStatus: { isLoggedIn: true },
      engines: [{ id: 'codex', status: 'ready' }],
      threads: [staleThread],
    },
  };

  const block = extractJsBlock(jsSrc, 'CHATFIRSTCOMPOSER');
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch', 'ChatState',
    'ChatStatusView', 'codexRuns', 'chatRequestProjectSelection', 'chatRoomProjectState',
    'TAG', 'console',
    `${block}\nreturn { bridgeChatFirstComposerField, chatFirstComposerEnhance, syncChatFirstComposerActive };`,
  )(
    { importESModule: () => CFC }, state, doc, { addEventListener() {}, removeEventListener() {} },
    makeEl, { isOn: () => lookOn }, ChatState, { waitingAskCount: () => 0 }, () => [],
    () => ({ target: null, invalid: false }), () => ({ status: 'ready', value: { status: 'none' } }),
    '[test]', console,
  );

  api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
  api.chatFirstComposerEnhance({ footer, thread: staleThread, codex: state.codex });
  assert.equal(footer._egdCfcContext.thread, staleThread);

  // Toggle look OFF -> cleanup clears _egdCfcSync, leaving _egdCfcContext with staleThread
  lookOn = false;
  assert.equal(api.syncChatFirstComposerActive(), false);
  assert.equal(footer._egdCfcSync, undefined);

  // Replace thread in state.codex.threads with freshThread
  state.codex.threads = [freshThread];

  // Toggle look ON -> must re-enhance using freshThread, not staleThread
  lookOn = true;
  assert.equal(api.syncChatFirstComposerActive(), true);
  assert.equal(footer._egdCfcContext.thread, freshThread, 'must prefer latest thread from state.codex.threads');

  // Fallback check: when thread is no longer in state.codex.threads, falls back to _egdCfcContext.thread
  lookOn = false;
  assert.equal(api.syncChatFirstComposerActive(), false);
  state.codex.threads = [];
  lookOn = true;
  assert.equal(api.syncChatFirstComposerActive(), true);
  assert.equal(footer._egdCfcContext.thread, freshThread, 'falls back to cached _egdCfcContext.thread when absent from live threads');
});

// ============================================================================
// V9 hook scope & git-show off-path byte-identity proof (EGUARD-safe)
// ============================================================================

test('R3-v-fix-review keeps V9 hook scope clean and onCodexChange first line pinned', () => {
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
});

function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r\n/g, '\n');
}

test('R3-v-fix-review off-path byte-identity (git show 9e02f292 vs pinned implementation commit, EGUARD-safe)', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. No new flags or CSS changes: bridge, real-engine-check, and surface CSS are byte-identical to BASE_COMMIT
  for (const rel of [
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'overlay/CSS/eg-desk-surface.uc.css',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, rel), gitShow(BASE_COMMIT, rel), `${rel} unchanged from B`);
  }

  // 2. eg-desk-surface.uc.js outside existing W7/W13 V9 flag blocks is byte-identical to BASE_COMMIT
  const stripFlagJs = src => src.replace(
    /  \/\/ EGD-DESIGN-V9-(ONTOWORLDLOOP|CHATFIRSTCOMPOSER)-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-\1-JS-END/g,
    '  // STRIPPED $1',
  );
  assert.equal(
    stripFlagJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripFlagJs(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside existing W7/W13 flag blocks is byte-identical to B',
  );
});
