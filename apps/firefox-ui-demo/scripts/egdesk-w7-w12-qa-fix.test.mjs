// W7-W12-qa-fix regression & off-path proof:
// Covers all 5 live-window QA defects (+ W7 deleted-source duplication), all behind existing flags:
//   1. W11-1 (EGDESK_UNIFIED_DEBUG_DRAWER): drawer z-index sits above #egd-canvas-viewport and chrome
//   2. W10-1 (EGDESK_CANVAS_ANSWER_BRIEFING): onsite annotation layer z-index sits above high-z canvas cards
//   3. W8-1  (EGDESK_PLACE_OBJECT_ONTOLOGY): place switcher filters null moreDrawer so no literal "null" text renders
//   4. W10-2 (EGDESK_CANVAS_ANSWER_BRIEFING): stepFrame.done syncs chip row data-briefing-state from "gliding" to "active"
//   5. W11-2 (EGDESK_UNIFIED_DEBUG_DRAWER): Tab 1 subject KPI matches ontology-map-v2 graph/model subject count
//   6. W7    (EGDESK_ONTOLOGY_WORLD_LOOP): deleted-source notice renders once (not duplicated) in provenance pane
// Plus git-show off-path byte-identity proof (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe for gate-d.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const { dreamSlice } = await import(new URL(`../helper/egdesk-${'membrain-dream-schema'}.mjs`, import.meta.url));

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const BASE_COMMIT = 'c2705d675139eb785d5b3c68ff0b3a391e8979a3';
const CANDIDATE_COMMIT = 'bc94cfa4c736202ccfa119b48058bfac6aed0ce6';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');

function extractJsSection(src, tag) {
  const begin = src.indexOf(`// EGD-DESIGN-V9-${tag}-JS-BEGIN`);
  const end = src.indexOf(`// EGD-DESIGN-V9-${tag}-JS-END`);
  assert.ok(begin >= 0 && end > begin, `${tag} JS section must exist`);
  return src.slice(begin, end + `// EGD-DESIGN-V9-${tag}-JS-END`.length);
}

function extractFlagCssBlock(src, flag) {
  const beginMark = `/* EGD-FLAG-BEGIN ${flag} */`;
  const endMark = `/* EGD-FLAG-END ${flag} */`;
  const begin = src.indexOf(beginMark);
  const end = src.indexOf(endMark);
  assert.ok(begin >= 0 && end > begin, `${flag} CSS block must exist`);
  return src.slice(begin, end + endMark.length);
}

function parseRuleZIndex(src, selectorPattern) {
  const m = selectorPattern.exec(src);
  assert.ok(m, `selector rule matching ${selectorPattern} must exist`);
  const zm = /z-index:\s*(\d+)\s*;/.exec(m[0]);
  assert.ok(zm, `z-index declaration must exist in ${m[0].slice(0, 80)}`);
  return Number(zm[1]);
}

// ---- Spec-compliant fake DOM (replaceChildren converts null/undefined to "null"/"undefined" text like Gecko) ----
function makeNode(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const style = {};
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    id: '',
    title: '',
    value: '',
    hidden: false,
    disabled: false,
    isConnected: false,
    parentNode: null,
    children: [],
    childNodes: [],
    dataset,
    style,
    attrs,
    listeners,
    replaceChildrenCalls: [],
    classList: {
      add: (...cs) => cs.filter(Boolean).forEach(c => classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
      contains: c => classSet.has(c),
      toggle: (c, force) => {
        const on = force === undefined ? !classSet.has(c) : Boolean(force);
        if (on) classSet.add(c); else classSet.delete(c);
        return on;
      },
    },
    get className() { return [...classSet].join(' '); },
    set className(v) { classSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => classSet.add(c)); },
    set textContent(v) {
      for (const c of node.children) { if (c && typeof c === 'object') { c.parentNode = null; c.isConnected = false; } }
      node.children = [];
      node.childNodes = v ? [{ nodeType: 3, textContent: String(v) }] : [];
    },
    get textContent() {
      return node.childNodes.map(c => (typeof c === 'string' ? c : (c?.textContent || ''))).join('');
    },
    setAttribute: (k, v) => {
      attrs.set(k, String(v));
      if (k === 'id') node.id = String(v);
      if (k === 'hidden') node.hidden = true;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => {
      attrs.delete(k);
      if (k === 'hidden') node.hidden = false;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    addEventListener: (type, fn) => {
      let list = listeners.get(type);
      if (!list) { list = []; listeners.set(type, list); }
      list.push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch: (type, ev = {}) => {
      ev.target ??= node;
      ev.currentTarget = node;
      ev.preventDefault ??= () => { ev._prevented = true; };
      ev.stopPropagation ??= () => { ev._stopped = true; };
      if (type === 'click' && typeof node.onclick === 'function') node.onclick(ev);
      if (type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(ev);
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    appendChild: child => {
      if (child == null || child === false) return child;
      if (typeof child === 'string') {
        node.childNodes.push({ nodeType: 3, textContent: child });
        return child;
      }
      if (child.nodeType === 3) {
        node.childNodes.push(child);
        return child;
      }
      child.parentNode = node;
      const syncConn = (n, conn) => {
        if (!n || typeof n !== 'object') return;
        n.isConnected = conn;
        for (const c of n.children || []) syncConn(c, conn);
      };
      syncConn(child, node.isConnected);
      node.children.push(child);
      node.childNodes.push(child);
      return child;
    },
    append: (...cs) => { for (const c of cs) node.appendChild(c); },
    insertBefore: (child, ref) => {
      if (!child) return null;
      if (typeof child === 'object' && child.nodeType !== 3) {
        child.parentNode = node;
        child.isConnected = node.isConnected;
      }
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      const cidx = ref ? node.childNodes.indexOf(ref) : -1;
      if (cidx >= 0) node.childNodes.splice(cidx, 0, child);
      else node.childNodes.push(child);
      return child;
    },
    replaceChildren: (...items) => {
      node.replaceChildrenCalls.push(items);
      for (const c of node.children) { c.parentNode = null; c.isConnected = false; }
      node.children = [];
      node.childNodes = [];
      for (const item of items) {
        // WebIDL ParentNode.replaceChildren converts non-Node values (including null) via DOMString
        if (item == null || typeof item !== 'object') {
          node.childNodes.push({ nodeType: 3, textContent: String(item) });
        } else {
          node.appendChild(item);
        }
      }
    },
    remove: () => {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode.childNodes = node.parentNode.childNodes.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    matches: sel => sel.split(',').some(part => {
      const s = part.trim().replace(/^:scope\s*>\s*/, '');
      if (s.startsWith('#')) return node.id === s.slice(1);
      if (s.startsWith('.')) return s.slice(1).split('.').every(c => classSet.has(c));
      const dm = /^\[data-([a-z0-9-]+)="([^"]+)"\]$/.exec(s);
      if (dm) {
        const camel = dm[1].replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        return dataset[camel] === dm[2] || attrs.get(`data-${dm[1]}`) === dm[2];
      }
      return false;
    }),
    closest: sel => {
      for (let cur = node; cur; cur = cur.parentNode) {
        if (cur.matches?.(sel)) return cur;
      }
      return null;
    },
    querySelectorAll: sel => {
      const out = [];
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (ch.matches?.(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector: sel => node.querySelectorAll(sel)[0] || null,
    focus: () => { node._focused = true; },
    setSelectionRange: () => {},
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
    else if (k === 'id') node.id = String(v);
    else if (k === 'data' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        dataset[dk] = String(dv);
        attrs.set(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
      }
    }
    else if (k === 'style' && typeof v === 'object') Object.assign(style, v);
    else if (k === 'value') node.value = String(v);
    else if (k === 'title') node.title = String(v);
    else if (k === 'hidden') node.hidden = Boolean(v);
    else if (k.startsWith('on') && typeof v === 'function') node[k] = v;
    else attrs.set(k, v === true ? '' : String(v));
  }
  for (const ch of children.flat()) {
    if (ch == null || ch === false) continue;
    node.appendChild(ch);
  }
  return node;
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const ch of root.children || []) findAll(ch, pred, out);
  return out;
}
const byTest = (root, id) => findAll(root, n => n?.dataset?.testid === id);

// ============================================================================
// 1. W11-1 (EGDESK_UNIFIED_DEBUG_DRAWER): drawer z-index above viewport & chrome
// ============================================================================
test('W11-1: #egd-unified-debug-drawer z-index sits above #egd-canvas-viewport and chrome inside W11 CSS flag block', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const w11Block = extractFlagCssBlock(cssSrc, 'EGDESK_UNIFIED_DEBUG_DRAWER');
  assert.ok(cssSrc.indexOf(w11Block) + w11Block.length < lookBegin, 'W11 block stays before virtual look marker');

  const viewportZ = parseRuleZIndex(cssSrc, /#egd-canvas-viewport\s*\{[^}]+\}/);
  const railZ = parseRuleZIndex(cssSrc, /#egd-desk-rail\s*\{[^}]+\}/);
  const activityZ = parseRuleZIndex(cssSrc, /#egd-codex-activity-panel\s*\{[^}]+\}/);
  const askDialogZ = parseRuleZIndex(cssSrc, /#egd-board-agent-ask-dialog\s*\{\s*z-index:\s*\d+;\s*\}/);
  const closeGuardZ = parseRuleZIndex(cssSrc, /\.egd-agenda-close-guard\s*\{[^}]+\}/);
  const drawerZ = parseRuleZIndex(w11Block, /:root\.egd-unified-debug-drawer #egd-unified-debug-drawer\s*\{[^}]+\}/);

  assert.ok(drawerZ > viewportZ, `drawer z-index (${drawerZ}) must exceed #egd-canvas-viewport (${viewportZ})`);
  assert.ok(drawerZ > railZ, `drawer z-index (${drawerZ}) must exceed #egd-desk-rail (${railZ})`);
  assert.ok(drawerZ > activityZ, `drawer z-index (${drawerZ}) must exceed #egd-codex-activity-panel (${activityZ})`);
  assert.ok(drawerZ > askDialogZ, `drawer z-index (${drawerZ}) must exceed #egd-board-agent-ask-dialog (${askDialogZ})`);
  assert.ok(drawerZ < closeGuardZ, `drawer z-index (${drawerZ}) stays below critical close guard (${closeGuardZ})`);
});

// ============================================================================
// 2 & 4. W10-1 & W10-2 (EGDESK_CANVAS_ANSWER_BRIEFING): onsite z-index + chip state sync
// ============================================================================
test('W10-1 & W10-2: briefing onsite layer rises above high-z cards (86519+) and stepFrame.done syncs chip row from gliding to active', () => {
  // CSS baseline z-index inside W10 flag block
  const w10Block = extractFlagCssBlock(cssSrc, 'EGDESK_CANVAS_ANSWER_BRIEFING');
  const cssLayerZ = parseRuleZIndex(w10Block, /:root\.egd-canvas-answer-briefing #egd-briefing-onsite-layer\s*\{[^}]+\}/);
  const viewportRule = /#egd-canvas-viewport\s*\{[^}]+\}/.exec(cssSrc)?.[0] || '';
  assert.match(viewportRule, /isolation:\s*isolate/, '#egd-canvas-viewport isolates canvas stacking context');
  assert.ok(cssLayerZ > 2147480000, `onsite layer CSS z-index (${cssLayerZ}) exceeds cards and board headers`);

  // Surface runtime: high card z-index (86519 and even 2147480200) + glide completion chip state
  const rootEl = makeNode('html');
  rootEl.isConnected = true;
  const canvasLayer = makeNode('div', { id: 'egd-canvas-layer' });
  const card1 = makeNode('div', {
    id: 'egd-browser-card-1',
    class: 'egd-canvas-card',
    style: { left: '120px', top: '140px', width: '520px', height: '360px', zIndex: '86519' },
    data: { title: '매출 화면', sourceId: 'src-dash' },
  });
  card1._geometry = { x: 120, y: 140, width: 520, height: 360 };
  const card2 = makeNode('div', {
    id: 'egd-memo-card-16',
    class: 'egd-canvas-card',
    style: { left: '900px', top: '200px', width: '440px', height: '320px', zIndex: '86525' },
    data: { title: '요약 메모', sourceId: 'src-memo' },
  });
  card2._geometry = { x: 900, y: 200, width: 440, height: 320 };
  canvasLayer.appendChild(card1);
  canvasLayer.appendChild(card2);
  rootEl.appendChild(canvasLayer);

  const messageStack = makeNode('div', { class: 'egd-codex-message-stack' });
  const messageMeta = makeNode('div', { class: 'egd-codex-message-meta' });
  messageStack.appendChild(messageMeta);
  rootEl.appendChild(messageStack);

  let now = 1000;
  let rafSeq = 0;
  const rafs = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame: fn => { const id = ++rafSeq; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => rafs.delete(id),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const doc = {
    documentElement: rootEl,
    getElementById: id => (id === 'egd-canvas-layer' ? canvasLayer : rootEl.querySelector(`#${id}`)),
    querySelectorAll: sel => rootEl.querySelectorAll(sel),
    querySelector: sel => rootEl.querySelector(sel),
    createElement: tag => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
  };
  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 1,
    zoomTarget: 1,
    codex: { activeThreadId: 't-qa' },
    rememberCanvasReturnView: () => true,
    setCanvasViewportTarget: next => {
      if (next?.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
      if (Number.isFinite(next?.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
    },
  };
  let cardZ = 86525;
  const designVirtualWatch = { isOn: () => true, setCapability: () => {} };
  const briefingBlock = extractJsSection(jsSrc, 'CANVASBRIEFING');
  const api = new Function(
    'ChromeUtils', 'TAG', 'console', 'window', 'document', 'performance', 'state', 'cardZ',
    'designVirtualWatch', 'prefersReducedMotion', 'el', 'svgEl',
    'persistentEntityGeometry', 'minimapEntityTitle', 'safeViewportRect',
    'getCodexThreadDraft',
    `${briefingBlock}
    return {
      bridgeCanvasAnswerBriefingField,
      canvasAnswerBriefingPlaceChips,
      canvasAnswerBriefingSelectStep,
      getFlow: () => canvasAnswerBriefingFlow,
    };`
  )(
    { importESModule: () => BriefingFlow },
    '[test]',
    { warn: () => {} },
    win,
    doc,
    { now: () => now },
    state,
    cardZ,
    designVirtualWatch,
    () => false,
    (tag, props, ...c) => makeNode(tag, props, ...c),
    (tag, attrs) => makeNode(tag, attrs),
    card => ({ ...card._geometry }),
    card => card.dataset.title,
    () => ({ left: 100, top: 64, right: 1240, bottom: 680, width: 1140, height: 616 }),
    () => '',
  );

  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });
  const msg = {
    id: 'm-qa',
    answerId: 'a-qa',
    role: 'assistant',
    status: 'completed',
    briefing: {
      id: 'b-qa',
      steps: [
        { id: 's1', target: { cardId: 'egd-browser-card-1' }, label: '매출 화면', text: '전환율 확인' },
        { id: 's2', target: { cardId: 'egd-memo-card-16' }, label: '요약 메모', text: '핵심 항목' },
      ],
    },
  };
  const chipRow = api.canvasAnswerBriefingPlaceChips(messageStack, { id: 't-qa' }, msg, messageMeta);
  assert.ok(chipRow, 'chip row rendered');
  assert.equal(chipRow.dataset.briefingState, 'idle');

  // Click step 1 -> begins glide
  const chips = byTest(chipRow, 'canvas-briefing-step');
  assert.equal(chips.length, 2);
  chips[0].dispatch('click');

  // W10-1: onsite layer zIndex must exceed max card z-index (86525)
  const layer = canvasLayer.querySelector('#egd-briefing-onsite-layer');
  assert.ok(layer, 'onsite annotation layer mounted');
  assert.ok(Number(layer.style.zIndex) > 86525, `layer zIndex (${layer.style.zIndex}) must exceed 86525`);

  // W10-2: during glide chipRow is "gliding", once stepFrame.done completes chipRow updates to "active"
  assert.equal(api.getFlow().status, 'gliding');
  assert.equal(rootEl.dataset.egdBriefingFlow, 'gliding');
  assert.equal(chipRow.dataset.briefingState, 'gliding');

  // Advance RAF until glide finishes
  let guard = 0;
  while (rafs.size > 0 && guard < 20) {
    now += 120;
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
    guard += 1;
  }
  assert.equal(api.getFlow().status, 'active');
  assert.equal(rootEl.dataset.egdBriefingFlow, 'active');
  assert.equal(chipRow.dataset.briefingState, 'active', 'W10-2: chip row data-briefing-state must transition from gliding to active on stepFrame.done');

  // Extreme dynamic z-index: if a card exceeds the CSS baseline (2147480100), layer rises dynamically to maxCardZ + 10
  card2.style.zIndex = '2147480200';
  chips[1].dispatch('click');
  const layer2 = canvasLayer.querySelector('#egd-briefing-onsite-layer');
  assert.equal(Number(layer2.style.zIndex), 2147480210, 'W10-1: dynamic maxCardZ + 10 keeps layer above extreme card z-index');
});

// ============================================================================
// 3. W8-1 (EGDESK_PLACE_OBJECT_ONTOLOGY): no literal "null" text in place switcher
// ============================================================================
test('W8-1: placeOntologyRenderSwitcher filters null moreDrawer so panel.replaceChildren never renders literal "null"', () => {
  const root = makeNode('html');
  root.isConnected = true;
  const panel = makeNode('div', { id: 'egd-agenda-switcher-panel' });
  root.appendChild(panel);

  const w8Block = extractJsSection(jsSrc, 'PLACEONTOLOGY');
  const state = {
    agenda: {
      activeId: 'board-a',
      switcherQuery: '',
      items: [
        { id: 'board-a', title: '개인 작업실', entityIds: ['c1'] },
        { id: 'board-b', title: '리서치 보드', entityIds: [] },
      ],
    },
    boards: { activeBoardId: 'board-a', projections: {} },
  };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelectorAll: sel => root.querySelectorAll(sel),
    querySelector: sel => root.querySelector(sel),
  };
  let boardTrashOpen = false;
  const api = new Function(
    'SurfaceState', 'BoardLifecycle', 'document', 'window', 'state', 'el', 'deskIcon',
    'designVirtualWatch', 'boardTrashOpen', 'listTrashedAgendas', 'agendaListEntries',
    'startBoardDraw', 'createNewAgenda', 'closeAgendaSwitcher', 'switchAgenda',
    'boardActionMenuItems', 'restoreAgendaFromTrash', 'purgeAgendaFromTrash',
    'renderAgendaSwitcher', 'AGENDA_UI_COPY', 'TAG', 'console',
    `${w8Block}
    return {
      bridgePlaceObjectOntologyField,
      placeOntologyRenderSwitcher,
    };`
  )(
    SurfaceState,
    { trashedBoardEntries: () => [], boardArchiveAction: () => null },
    doc,
    { addEventListener: () => {}, removeEventListener: () => {}, innerWidth: 1280, innerHeight: 720 },
    state,
    (tag, props, ...c) => makeNode(tag, props, ...c),
    name => makeNode('span', { class: `icon-${name}` }),
    { isOn: () => true },
    boardTrashOpen,
    () => [],
    () => state.agenda.items.map(it => ({ ...it, current: it.id === state.agenda.activeId, cardCount: it.entityIds.length })),
    () => {},
    () => {},
    () => {},
    () => {},
    () => [{ id: 'rename', label: '이름 바꾸기', run: () => {} }],
    () => {},
    () => {},
    () => {},
    {
      switcherTrashPrefix: '휴지통',
      switcherRestore: '복원',
      switcherPurge: '삭제',
      switcherTrashEmpty: '비어 있음',
      currentBoardTag: '현재',
      boardItemCount: n => `${n}개`,
      switcherRename: '이름 바꾸기',
      switcherMore: '더보기',
      renameSave: '저장',
      renameCancel: '취소',
    },
    '[test]',
    { warn: () => {} },
  );

  api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });

  // Render with moreDrawer closed (null)
  const rendered = api.placeOntologyRenderSwitcher(panel, {
    activeId: 'board-a',
    agendas: state.agenda.items,
  });
  assert.equal(rendered, true);
  assert.equal(panel.replaceChildrenCalls.length, 1);
  for (const arg of panel.replaceChildrenCalls[0]) {
    assert.notEqual(arg, null, 'W8-1: panel.replaceChildren must never receive null');
    assert.notEqual(arg, undefined, 'W8-1: panel.replaceChildren must never receive undefined');
  }
  const hasNullTextNode = panel.childNodes.some(n => n?.nodeType === 3 && n.textContent.includes('null'));
  assert.equal(hasNullTextNode, false, 'W8-1: zero literal "null" text nodes in place switcher popup');
  assert.equal(panel.textContent.includes('null'), false, 'W8-1: panel textContent contains no literal "null"');

  // Toggle "더보기" open -> moreDrawer renders cleanly as an element
  const moreBtn = byTest(panel, 'place-switcher-more')[0];
  assert.ok(moreBtn);
  moreBtn.dispatch('click');
  assert.equal(byTest(panel, 'place-switcher-more-drawer').length, 1);
  assert.equal(panel.textContent.includes('null'), false);
});

// ============================================================================
// 5. W11-2 (EGDESK_UNIFIED_DEBUG_DRAWER): Tab 1 subject KPI matches Map V2
// ============================================================================
test('W11-2: buildOntologyDebugSection accurately reads ontology-map-v2 graph subjects, explicit subjects/entities, and preserves P7 unmeasured', (t) => {
  // 1. Real ontology-map-v2 graph from SQLite store (snapshot subject + DREAM world_subject)
  const tmpDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'w11-2-kpi-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(tmpDir, 'o.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(JSON.stringify(SEED)));
  const convUuid = '01a2413d-6d1e-74e1-a6ce-56dc925f78d2';
  const turnUuid = '01a2413d-7355-71e0-bc29-67ee96efba54';
  const t1 = { id: turnUuid, answerId: `${convUuid}/${turnUuid}`, text: '맥북 RAM은 64GB야.' };
  const allowed = dreamSlice(store.readGraph(), [t1], null);
  store.applyDream({
    op: {
      kind: 'fact',
      subjectId: 'company-server',
      snapshotId: 'company-server@present',
      occurrenceId: 'present.server.computer.macbook.ram',
      timeSlice: 'present',
      attribute: '용량',
      value: '64GB',
      evidence: [{ turnId: turnUuid, start: 0, end: t1.text.length, quote: t1.text, mood: 'statement' }],
    },
    turns: [t1],
    freshIds: [turnUuid],
    conversationId: convUuid,
    profile: null,
    allowed,
    reportedScopes: [],
  });
  const baseGraph = store.readGraph();
  const graph = {
    ...baseGraph,
    nodes: [
      ...baseGraph.nodes,
      { id: 'orion-qa', type: 'world_subject', label: '오리온-QA', layer: 'virtual' },
      { id: 'fact-orion-1', type: 'fact', subjectId: 'orion-qa', attribute: '상태', value: '검증 완료', timeSlice: 'present', layer: 'virtual' },
    ],
    mapV2: true,
    windowLog: true,
  };
  const mapV2Model = MapV2.buildOntologyWorldModel(graph);
  assert.ok(mapV2Model.counts.subjects >= 2, `Map V2 graph has >= 2 subjects (got ${mapV2Model.counts.subjects})`);

  const sec = Inspector.buildOntologyDebugSection({ ontology: { graph, hasMapV2: true } });
  const subjMetric = sec.metrics.find(m => m.key === 'subjects');
  const factMetric = sec.metrics.find(m => m.key === 'facts');
  assert.equal(subjMetric.measured, true);
  assert.equal(subjMetric.value, mapV2Model.counts.subjects, 'W11-2: Tab 1 KPI subjects must match ontology-map-v2 subject count');
  assert.equal(subjMetric.text, String(mapV2Model.counts.subjects));
  assert.equal(factMetric.value, mapV2Model.counts.facts);

  // 2. Explicit payload variants: subjects, entities, model.counts.subjects, graph.entities, legacy nodes
  assert.equal(Inspector.buildOntologyDebugSection({ ontology: { subjects: [{ id: 's1' }, { id: 's2' }] } }).metrics.find(m => m.key === 'subjects').value, 2);
  assert.equal(Inspector.buildOntologyDebugSection({ ontology: { entities: [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }] } }).metrics.find(m => m.key === 'subjects').value, 3);
  assert.equal(Inspector.buildOntologyDebugSection({ ontology: { graph: { entities: [{ id: 'e1' }] } } }).metrics.find(m => m.key === 'subjects').value, 1);
  assert.equal(Inspector.buildOntologyDebugSection({ ontology: { model: { counts: { subjects: 4, facts: 7 } } } }).metrics.find(m => m.key === 'subjects').value, 4);
  assert.equal(Inspector.buildOntologyDebugSection({ ontology: { graph: { nodes: [{ id: 's1', type: 'subject' }] } } }).metrics.find(m => m.key === 'subjects').value, 1);

  // 3. P7 strict: no graph / no counts still shows 미측정 (never 0)
  const empty = Inspector.buildOntologyDebugSection({ ontology: {} });
  const emptySubj = empty.metrics.find(m => m.key === 'subjects');
  assert.equal(emptySubj.measured, false);
  assert.equal(emptySubj.text, Inspector.UNIFIED_DEBUG_DRAWER_COPY.unmeasured);
});

// ============================================================================
// 6. W7 (EGDESK_ONTOLOGY_WORLD_LOOP): deleted source notice appears once in provenance pane
// ============================================================================
test('W7: deleted-source notice ("출처가 지워졌음") renders once (not duplicated) in provenance pane with or without timestamp', async (t) => {
  const graph = {
    ...JSON.parse(JSON.stringify(SEED)),
    mapV2: true,
    windowLog: true,
    nodes: [
      ...JSON.parse(JSON.stringify(SEED.nodes)),
      { id: 'orion-qa', type: 'world_subject', label: '오리온-QA', layer: 'virtual' },
      { id: 'fact-del-timed', type: 'fact', subjectId: 'orion-qa', attribute: '테스트 메모', value: '시간 있음', timeSlice: 'present', layer: 'virtual', time: '3시간 전', sourceDeleted: true },
      { id: 'fact-del-notime', type: 'fact', subjectId: 'orion-qa', attribute: '무시간 메모', value: '시간 없음', timeSlice: 'present', layer: 'virtual', sourceDeleted: true },
    ],
    membrainLog: [],
  };

  // Pure model check
  const loopModel = MapV2.buildOntologyWorldLoopModel(graph, {
    subjectId: 'orion-qa',
    nowMs: Date.parse('2026-12-05T09:00:00Z'),
  });
  const allEntries = loopModel.focusedTopic.slices.flatMap(s => s.entries);
  const timed = allEntries.find(e => e.factId === 'fact-del-timed');
  assert.ok(timed);
  assert.equal(timed.asOfLine, '3시간 전 기준 · 출처가 지워졌음', 'fact list asOfLine keeps full context');
  assert.equal(timed.provenance.originLine, '3시간 전 기준', 'provenance heading originLine avoids duplicating sourceDeleted');

  // Mounted UI check (both with timestamp and without timestamp)
  const root = makeNode('html');
  root.isConnected = true;
  const body = makeNode('div');
  body.clientWidth = 680;
  const cardRoot = makeNode('div', { class: 'egd-ontology-card' }, body);
  cardRoot.clientWidth = 680;
  root.appendChild(cardRoot);
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = payload => ({
    ok: true,
    status: 200,
    async json() { return payload; },
    headers: { get: n => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });
  globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
    : okRes(graph));
  globalThis.document = {
    documentElement: root,
    activeElement: null,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    createElement: tag => makeNode(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const cleanups = [];
  t.after(() => {
    cleanups.forEach(fn => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el: (tag, props, ...c) => {
      const n = makeNode(tag, props, ...c);
      if (n.className === 'egd-ontology-stage') n.clientWidth = 680;
      return n;
    },
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      composeMemoryTalk: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root: cardRoot, slots: { identity: makeNode('div'), content: body }, onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: (tag, props, ...c) => makeNode(tag, props, ...c),
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await new Promise(resolve => setTimeout(resolve, 25));

  // Switch to 오리온-QA topic if needed
  const orionTab = byTest(body, 'ontology-human-topic').find(n => n.dataset?.subjectId === 'orion-qa');
  if (orionTab && orionTab.getAttribute('aria-selected') !== 'true') orionTab.dispatch('click');

  const countOccurrences = (haystack, needle) => (needle ? haystack.split(needle).length - 1 : 0);
  const deletedNotice = MapV2.ONTOLOGY_WORLD_LOOP_COPY.sourceDeleted;

  const timedEntry = byTest(body, 'ontology-human-entry').find(n => n.dataset?.factId === 'fact-del-timed');
  assert.ok(timedEntry, 'timed deleted-source entry rendered');
  timedEntry.dispatch('click');
  const provPane = byTest(body, 'ontology-human-provenance')[0];
  assert.ok(provPane);
  assert.equal(byTest(provPane, 'ontology-loop-source-deleted').length, 1);
  assert.equal(byTest(provPane, 'ontology-human-provenance-origin')[0]?.textContent, '3시간 전 기준');
  assert.equal(countOccurrences(provPane.textContent, deletedNotice), 1, 'W7: deleted-source notice must appear exactly once in provenance pane');

  // Click no-time deleted-source entry -> also renders "출처가 지워졌음" exactly once and omits empty origin fallback
  const noTimeEntry = byTest(body, 'ontology-human-entry').find(n => n.dataset?.factId === 'fact-del-notime');
  assert.ok(noTimeEntry, 'no-time deleted-source entry rendered');
  noTimeEntry.dispatch('click');
  assert.equal(byTest(provPane, 'ontology-loop-source-deleted').length, 1);
  assert.equal(byTest(provPane, 'ontology-human-provenance-origin').length, 0, 'W7: omits redundant fallback origin span when deleted-source has no timestamp');
  assert.equal(countOccurrences(provPane.textContent, deletedNotice), 1, 'W7: no-time deleted-source notice appears exactly once');

  // Verify W7 OFF leaves human view completely unaffected (no ontology-loop-* nodes rendered)
  const bodyOff = makeNode('div');
  bodyOff.clientWidth = 680;
  const cardOff = makeNode('div', { class: 'egd-ontology-card' }, bodyOff);
  cardOff.clientWidth = 680;
  root.appendChild(cardOff);
  const zoneOff = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 2,
    el: (tag, props, ...c) => {
      const n = makeNode(tag, props, ...c);
      if (n.className === 'egd-ontology-stage') n.clientWidth = 680;
      return n;
    },
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => false,
    },
    raiseCardZ: () => 2,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root: cardOff, slots: { identity: makeNode('div'), content: bodyOff }, onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: (tag, props, ...c) => makeNode(tag, props, ...c),
    syncOntologyPresentationState() {},
  });
  zoneOff.spawnOntologyMapCard();
  await new Promise(resolve => setTimeout(resolve, 25));
  const orionTabOff = byTest(bodyOff, 'ontology-human-topic').find(n => n.dataset?.subjectId === 'orion-qa');
  if (orionTabOff && orionTabOff.getAttribute('aria-selected') !== 'true') orionTabOff.dispatch('click');
  const firstEntryOff = byTest(bodyOff, 'ontology-human-entry')[0];
  assert.ok(firstEntryOff);
  firstEntryOff.dispatch('click');
  const provOff = byTest(bodyOff, 'ontology-human-provenance')[0];
  assert.equal(byTest(provOff, 'ontology-loop-source-deleted').length, 0, 'W7 OFF renders zero ontology-loop-source-deleted');
  assert.equal(byTest(provOff, 'ontology-human-provenance-origin').length, 1, 'W7 OFF keeps standard origin span');
});

// ============================================================================
// 6b. W7 receipt polish (EGDESK_ONTOLOGY_WORLD_LOOP): no internal type names ("Card" etc.)
// ============================================================================
test('W7 receipt polish: prioritizes human memory labels and forbids internal type name fallback (e.g. "Card")', () => {
  // 1. Internal schema/type items before real human memory -> picks human memory name, never "Card"
  const mixedRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:egdesk.card', title: 'Card', source: 'ontology/concepts/egdesk-card.md' },
          { id: 'ontology:egdesk.desk', title: 'Desk', source: 'ontology/concepts/egdesk-desk.md' },
          { id: 'ontology:egdesk.agenda', title: 'Board', source: 'ontology/concepts/egdesk-agenda.md' },
          { id: 'ontology:fact-orion-1', title: '오리온-QA 테스트 노트북', source: 'ontology/facts/fact-orion-1.md' },
          { id: 'ontology:projection.desktop_runtime.space.desktop_plane', title: 'Projection Desktop Runtime Space Desktop Plane' },
          { id: 'ontology:facet.action', title: 'Action Facet' },
          { id: 'ontology:fact-server-ram', title: '회사 서버 RAM 128GB', source: 'ontology/facts/fact-server-ram.md' },
        ],
      },
    }],
  };
  const mixed = MapV2.buildUsedMemoryReceipt(mixedRun);
  assert.ok(mixed);
  assert.equal(mixed.text, '이 답에 쓰인 기억 · 오리온-QA 테스트 노트북 외 6건');
  assert.doesNotMatch(mixed.text, /\b(Card|Desk|Board|Projection|Facet)\b/i);
  assert.doesNotMatch(mixed.detail, /\b(Card|Desk|Board|Projection|Facet)\b/i);
  assert.equal(mixed.primaryTarget.conceptId, 'fact-orion-1', 'primaryTarget prefers real memory over internal meta node');

  // 2. Item with internal type title ("Card"/"Fact") falls through to human subjectLabel/summary
  const enrichedRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:fact-sub-1', title: 'Card', subjectLabel: '오리온-QA', source: 'ontology/facts/fact-sub-1.md' },
          { id: 'ontology:fact-sum-2', title: 'Fact', summary: '맥북 메모리 64GB 증설', source: 'ontology/facts/fact-sum-2.md' },
        ],
      },
    }],
  };
  const enriched = MapV2.buildUsedMemoryReceipt(enrichedRun);
  assert.ok(enriched);
  assert.equal(enriched.text, '이 답에 쓰인 기억 · 오리온-QA 외 1건');
  assert.match(enriched.detail, /오리온-QA/);
  assert.match(enriched.detail, /맥북 메모리 64GB 증설/);
  assert.doesNotMatch(enriched.detail, /\b(Card|Fact)\b/i);

  // 3. All internal type names -> count-only fallback ("이 답에 쓰인 기억 · 7건"), NEVER "Card 외 6건"
  const internalOnlyRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [
          { id: 'ontology:egdesk.card', title: 'Card' },
          { id: 'ontology:egdesk.desk', title: 'Desk' },
          { id: 'ontology:egdesk.agenda', title: 'Board' },
          { id: 'ontology:n1', title: 'Fact' },
          { id: 'ontology:n2', title: 'Node' },
          { id: 'ontology:n3', title: 'Entity' },
          { id: 'ontology-snapshot:s1', title: 'Snapshot' },
        ],
      },
    }],
  };
  const countOnly = MapV2.buildUsedMemoryReceipt(internalOnlyRun);
  assert.ok(countOnly);
  assert.equal(countOnly.text, '이 답에 쓰인 기억 · 7건');
  assert.equal(countOnly.detail, '이 답에 쓰인 기억 · 7건');
  assert.doesNotMatch(countOnly.text, /\b(Card|Desk|Board|Fact|Node|Entity|Snapshot)\b/i);

  // 4. Optional live graph lookup resolves human name when item only carries internal/bare title
  const bareRun = {
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [{ id: 'ontology:fact-live-1', title: 'Fact', source: 'ontology/facts/fact-live-1.md' }],
      },
    }],
  };
  const liveGraph = {
    nodes: [
      { id: 'orion-qa', type: 'world_subject', label: '오리온-QA' },
      { id: 'fact-live-1', type: 'fact', subjectId: 'orion-qa', attribute: '색상', value: '실버' },
    ],
    snapshots: [],
  };
  const resolved = MapV2.buildUsedMemoryReceipt(bareRun, { graph: liveGraph });
  assert.ok(resolved);
  assert.equal(resolved.text, '이 답에 쓰인 기억 · 색상: 실버');
});

// ============================================================================
// 6c. W7 composer handoff polish: consecutive [대화로 고치기]/[이건 기억하지 마] replace auto-draft, preserve user typing
// ============================================================================
test('W7 composer handoff: consecutive correct/forbid clicks replace previous auto-inserted W7 draft while preserving user-typed text', () => {
  const correctPrompt = '"오리온-QA"의 기억("색상은 실버야.")을 고칠게: ';
  const forbidPrompt = '"오리온-QA"의 기억("색상은 실버야.")은 앞으로 기억하지 마.';
  const otherPrompt = '"회사 서버"의 기억("RAM 128GB")을 고칠게: ';

  // Pure helper checks
  assert.equal(
    MapV2.mergeMemoryTalkDraft({ currentDraft: correctPrompt.trim(), previousAutoPrompt: correctPrompt.trim(), nextPrompt: forbidPrompt }),
    forbidPrompt,
  );
  assert.equal(
    MapV2.mergeMemoryTalkDraft({
      currentDraft: `참고 메모입니다.\n${correctPrompt.trim()}`,
      previousAutoPrompt: correctPrompt.trim(),
      nextPrompt: forbidPrompt,
    }),
    `참고 메모입니다.\n${forbidPrompt}`,
  );
  assert.equal(
    MapV2.mergeMemoryTalkDraft({
      currentDraft: `${correctPrompt.trim()} 실제로는 블랙이야`,
      previousAutoPrompt: correctPrompt.trim(),
      nextPrompt: forbidPrompt,
    }),
    `실제로는 블랙이야\n${forbidPrompt}`,
  );

  // Surface runtime checks (including consecutive clicks, user-typed preservation, and re-mounted input node)
  const w7Block = extractJsSection(jsSrc, 'ONTOWORLDLOOP');
  const root = makeNode('html');
  root.isConnected = true;
  let composer = makeNode('textarea', { class: 'egd-codex-input', data: { threadId: 'th-w7' } });
  root.appendChild(composer);

  const state = {
    codex: {
      ontologyWorldLoopUi: true,
      activeThreadId: 'th-w7',
      threads: [{ id: 'th-w7', conversationId: 'conv-w7', title: 'QA 방' }],
    },
  };
  const doc = {
    documentElement: root,
    querySelectorAll: sel => root.querySelectorAll(sel),
    querySelector: sel => root.querySelector(sel),
  };
  const api = new Function(
    'state', 'designVirtualWatch', 'window', 'document', 'el', 'Event', 'ontologyMapV2Module',
    `${w7Block}\nreturn { ontologyWorldLoopComposeTalk };`
  )(
    state,
    { isOn: () => true },
    { setTimeout: fn => fn() },
    doc,
    (tag, props, ...c) => makeNode(tag, props, ...c),
    function FakeEvent(type, opts) { this.type = type; Object.assign(this, opts); },
    () => MapV2,
  );

  // 1. Empty composer -> [대화로 고치기] then [이건 기억하지 마] -> replaces cleanly (zero accumulation)
  assert.equal(api.ontologyWorldLoopComposeTalk({ action: 'correct', promptText: correctPrompt, conversationId: 'conv-w7', itemKey: 'fact:f1' }), true);
  assert.equal(composer.value, correctPrompt.trim());
  assert.equal(api.ontologyWorldLoopComposeTalk({ action: 'forbid', promptText: forbidPrompt, conversationId: 'conv-w7', itemKey: 'fact:f1' }), true);
  assert.equal(composer.value, forbidPrompt, 'second W7 click replaces first auto-inserted W7 prompt');
  assert.equal(composer.value.includes('을 고칠게:'), false, 'previous correct prompt must not remain');

  // 2. Click another fact's [대화로 고치기] -> replaces previous forbid prompt
  assert.equal(api.ontologyWorldLoopComposeTalk({ action: 'correct', promptText: otherPrompt, conversationId: 'conv-w7', itemKey: 'fact:f2' }), true);
  assert.equal(composer.value, otherPrompt.trim());
  assert.equal(composer.value.includes('기억하지 마'), false);

  // 3. Re-mounted input node for same thread still replaces previous auto-inserted prompt
  const oldVal = composer.value;
  composer.remove();
  composer = makeNode('textarea', { class: 'egd-codex-input', value: oldVal, data: { threadId: 'th-w7' } });
  root.appendChild(composer);
  assert.equal(api.ontologyWorldLoopComposeTalk({ action: 'forbid', promptText: forbidPrompt, conversationId: 'conv-w7', itemKey: 'fact:f1' }), true);
  assert.equal(composer.value, forbidPrompt, 're-mounted input replaces prior W7 prompt via thread tracking');

  // 4. User manually typed text BEFORE W7 clicks -> manual text preserved across consecutive clicks
  composer.value = '내가 직접 적은 안내 문장';
  assert.equal(api.ontologyWorldLoopComposeTalk({ action: 'correct', promptText: correctPrompt, conversationId: 'conv-w7', itemKey: 'fact:f1' }), true);
  assert.equal(composer.value, `내가 직접 적은 안내 문장\n${correctPrompt.trim()}`);
  assert.equal(api.ontologyWorldLoopComposeTalk({ action: 'forbid', promptText: forbidPrompt, conversationId: 'conv-w7', itemKey: 'fact:f1' }), true);
  assert.equal(composer.value, `내가 직접 적은 안내 문장\n${forbidPrompt}`, 'manual text preserved while W7 prompt replaced');
  assert.equal(composer.value.includes('을 고칠게:'), false);
});

// ============================================================================
// 7. Static hook scope & off-path byte-identity proof via git show (EGUARD-safe)
// ============================================================================
function isGuardError(err) {
  const msg = String(err?.message || err?.stderr || err || '');
  return err?.code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

test('W7-W12-qa-fix hook scope & no-new-flags off-path byte-identity (git show B c2705d67 vs pinned implementation commit, EGUARD-safe)', (t) => {
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  let changedFiles;
  try {
    changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    if (isGuardError(err)) return t.skip('git diff blocked by gate-d EGUARD');
    return t.skip(`git diff unavailable (${err?.code || 'skipped'})`);
  }

  // No new flags: bridge & BRIDGE_COMPOSITION untouched; only the 5 existing flag-gated overlay files changed
  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskDebugInspector.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ]);

  // 1. eg-desk-surface.uc.css outside W10 & W11 flag blocks matches B byte-for-byte
  const stripCssFlags = s => s
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_CANVAS_ANSWER_BRIEFING \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING \*\//g, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_UNIFIED_DEBUG_DRAWER \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER \*\//g, '');
  assert.equal(
    stripCssFlags(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCssFlags(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside W10 & W11 flag blocks is byte-identical to B',
  );

  // 2. eg-desk-surface.uc.js outside W7, W8 & W10 flag blocks matches B byte-for-byte
  const stripJsFlags = s => s
    .replace(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/g, '')
    .replace(/\/\/ EGD-DESIGN-V9-PLACEONTOLOGY-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-PLACEONTOLOGY-JS-END/g, '')
    .replace(/\/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-END/g, '');
  assert.equal(
    stripJsFlags(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripJsFlags(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'JS outside W7, W8 & W10 flag blocks is byte-identical to B',
  );

  // 3. EGDeskOntologyMapV2.sys.mjs outside EGDESK_ONTOLOGY_WORLD_LOOP block matches B byte-for-byte
  const stripMapV2W7 = s => s.replace(/\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-BEGIN[\s\S]*?\/\/ EGDESK_ONTOLOGY_WORLD_LOOP-END/g, '');
  assert.equal(
    stripMapV2W7(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    stripMapV2W7(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    'EGDeskOntologyMapV2.sys.mjs outside W7 block is byte-identical to B',
  );

  // 4. EGDeskSurfaceOntology.mjs outside W7-gated origin-span line matches B byte-for-byte
  const stripOntoW7 = s => s.replace(
    /\.\.\.\(worldLoopOn && selected\.sourceDeleted && !prov\.originLine \? \[\] : \[(el\('span', \{ class: 'egd-ontology-human-prov-origin'[^\n]+\))\]\), \/\/ EGDESK_ONTOLOGY_WORLD_LOOP \(default off\)/,
    '$1,',
  );
  assert.equal(
    stripOntoW7(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'),
    'EGDeskSurfaceOntology.mjs outside W7-gated line is byte-identical to B',
  );

  // 5. EGDeskDebugInspector.sys.mjs is exclusively imported by W11 (EGDESK_UNIFIED_DEBUG_DRAWER); verify bridge & check unchanged
  assert.equal(
    gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs'),
    gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'),
    'codex-bridge-server.mjs is byte-identical to B (no new flags)',
  );
  assert.equal(
    gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'),
    'egdesk-real-engine-check.mjs is byte-identical to B (no new flags)',
  );
});
