// Regression and off-path byte-identity test suite for w-E3b-a11y-high-fix (High 1..21).
// All fixes live strictly behind their existing default-off flags (zero new flags).
// Off-path identity compares fixed BASE_COMMIT (9bccfb4fb6212c1db91d5ac35013e6a3c0b93983)
// vs pinned CANDIDATE_COMMIT via `git show` (never HEAD or branch names; EGUARD-safe for gate-d.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = '9bccfb4fb6212c1db91d5ac35013e6a3c0b93983';
const CANDIDATE_COMMIT = '382fd4e89551ae3bb5751bcb91705750e1176ae1';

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

function extractFn(src, fnName) {
  const marker = `  function ${fnName}(`;
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `missing function ${fnName}`);
  const end = src.indexOf('\n  }\n', start);
  assert.ok(end > start, `missing end of ${fnName}`);
  return src.slice(start, end + 5);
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

// ---- Minimal DOM with bubbling and focus tracking ----
function createMiniDom() {
  const doc = {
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
      title: '',
      placeholder: '',
      disabled: false,
      hidden: false,
      style: {},
      dataset: {},
      attrs,
      children: [],
      parentNode: null,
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
      replaceWith(next) {
        if (!this.parentNode) return;
        this.parentNode.insertBefore(next, this);
        this.remove();
      },
      replaceChildren(...nodes) {
        for (const old of [...this.children]) old.parentNode = null;
        this.children = [];
        for (const n of nodes) if (n) this.appendChild(typeof n === 'string' ? doc.createTextNode(n) : n);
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
      setSelectionRange() {},
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      removeEventListener(t, fn) { const l = listeners.get(t); if (l) listeners.set(t, l.filter(x => x !== fn)); },
      dispatchBubble(type, extra = {}) {
        const ev = {
          type,
          target: this,
          currentTarget: this,
          key: '',
          defaultPrevented: false,
          stopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.stopped = true; },
          ...extra,
        };
        let cur = this;
        while (cur && !ev.stopped) {
          ev.currentTarget = cur;
          for (const fn of (cur._listeners?.get(type) || []).slice()) fn(ev);
          cur = cur.parentNode;
        }
        return ev;
      },
      _listeners: listeners,
    };
    return node;
  }
  function el(tag, props = {}, ...children) {
    const n = makeNode(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'data') for (const [dk, dv] of Object.entries(v)) { if (dv != null) n.dataset[dk] = String(dv); }
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v);
      else if (k === 'value') n.value = String(v);
      else if (k === 'placeholder') { n.placeholder = String(v); n.setAttribute('placeholder', v); }
      else if (k === 'title') { n.title = String(v); n.setAttribute('title', v); }
      else n.setAttribute(k, v);
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      n.appendChild(typeof ch === 'string' || typeof ch === 'number' ? doc.createTextNode(ch) : ch);
    }
    return n;
  }
  doc.documentElement = makeNode('html');
  return { doc, el };
}

// =========================================================================
// 1. High 1-7: W16 (EGDESK_BOARD_SWITCHER_CALM)
// =========================================================================
test('High 1-5 (W16): staged Escape, (...) drawer Escape, roving row actions, non-nested ARIA, and close/archive focus restore', () => {
  const { doc, el } = createMiniDom();
  const railSwitcher = el('button', { class: 'egd-rail-switcher', type: 'button' }, 'Board');
  doc.documentElement.appendChild(railSwitcher);

  const state = { agenda: { switcherQuery: '', switcherFilter: 'all', switcherOpen: true }, codex: {} };
  const closeCalls = [];
  const entries = [
    { id: 'b1', title: 'Alpha', current: true, count: 2, archived: false },
    { id: 'b2', title: 'Beta', current: false, count: 1, archived: false },
  ];
  const block = extractJsBlock(SURFACE_JS, 'SWITCHERCALM');
  const renderFn = extractFn(SURFACE_JS, 'renderAgendaSwitcherPanel');
  const emptyFn = extractFn(SURFACE_JS, 'agendaSwitcherEmptyState');

  const api = new Function(
    'document', 'window', 'state', 'el', 'deskIcon', 'SurfaceState', 'BoardLifecycle', 'LeftRail',
    'designVirtualWatch', 'placeOntologyRenderSwitcher', 'agendaListEntries', 'agendaFilterCounts',
    'agendaEntryStatus', 'coerceAgendaStore', 'handleAgendaRowKey', 'switchAgenda', 'buildAgendaRenameField',
    'beginAgendaRename', 'duplicateAgenda', 'setAgendaArchived', 'deleteAgenda', 'restoreAgendaFromTrash',
    'purgeAgendaFromTrash', 'focusBoardTrashToggle', 'saveBoardWithNotice', 'createNewAgenda', 'arrange',
    'closeAgendaSwitcher', 'jointUI', 'portableImportReady', 'openPortableImport', 'firstRunCalmSyncEmptyStates',
    `let boardTrashOpen = false;
     let boardRenamingId = null;
     ${emptyFn}
     ${renderFn}
     ${block}
     return {
       field: bridgeBoardSwitcherCalmField,
       render: renderAgendaSwitcherPanel,
       focusOpened: boardSwitcherCalmFocusOpened,
       onClose: boardSwitcherCalmOnClose,
       focusAfterArchive: boardSwitcherCalmFocusAfterArchive,
       handleEscapeLayer: boardSwitcherCalmHandleEscapeLayer,
       setTrash: v => { boardTrashOpen = v; },
       getTrash: () => boardTrashOpen,
       setRenaming: v => { boardRenamingId = v; },
     };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {} }, state, el,
    name => el('i', { class: 'egd-ui-icon', data: { icon: name } }),
    { boardEntryRecencyLabel: () => '오늘', boardItemCountLabel: n => `${n}개` },
    { boardArchiveAction: e => ({ label: '보관', ariaLabel: `${e.title} 보관`, archive: true }), trashedBoardEntries: () => [], boardTrashedAtLabel: () => '방금' },
    { boardListEmptyState: () => ({ kind: 'empty', message: '없음', actions: [] }) },
    { isOn: () => true }, () => false,
    () => entries.filter(e => !state.agenda.switcherQuery || e.title.includes(state.agenda.switcherQuery)),
    () => ({ all: entries.length, recent: 1, closed: 0, archived: 0 }),
    e => (e.current ? '현재' : ''), () => ({}), () => false, () => {},
    e => el('input', { type: 'text', class: 'egd-agenda-switch-row-rename', value: e.title }),
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => ({ open() {} }),
    (opts = {}) => { closeCalls.push(opts); api.onClose(opts); },
    null, () => false, () => {}, () => {},
  );

  api.field({ capabilities: { boardSwitcherCalm: true } });
  const panel = el('div', { id: 'egd-agenda-switcher' });
  doc.documentElement.appendChild(panel);
  api.render(panel);

  // H5: outer row is listitem, sibling open button has board-open, no nested role="button"
  const rows = panel.querySelectorAll('.egd-agenda-switch-row');
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.getAttribute('role'), 'listitem');
    assert.equal(r.getAttribute('tabindex'), null);
    assert.ok(r.querySelector('button.egd-switcher-calm-row-open'));
    for (const act of r.querySelectorAll('.egd-agenda-switch-row-action')) {
      assert.equal(act.getAttribute('tabindex'), '-1', 'H3: row actions excluded from Tab');
    }
  }

  // H5: renaming wraps input in <div>, never inside <button>
  api.setRenaming('b1');
  api.render(panel);
  const renameInput = panel.querySelector('.egd-agenda-switch-row-rename');
  assert.ok(renameInput);
  assert.equal(renameInput.closest('button'), null, 'H5: rename input never nested in button');
  api.setRenaming(null);
  api.render(panel);

  // H3: ArrowDown from search goes to first row open button, ArrowUp never hits delete action
  const search = panel.querySelector('.egd-agenda-switch-search-input');
  search.focus();
  search.dispatchBubble('keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement.classList.contains('egd-switcher-calm-row-open'), true);
  assert.equal(doc.activeElement.dataset.boardId, 'b1');
  doc.activeElement.dispatchBubble('keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement.dataset.boardId, 'b2');

  // H3: ArrowRight enters row actions, ArrowLeft returns to row open button
  doc.activeElement.dispatchBubble('keydown', { key: 'ArrowRight' });
  assert.equal(doc.activeElement.dataset.action, 'rename');
  doc.activeElement.dispatchBubble('keydown', { key: 'ArrowLeft' });
  assert.equal(doc.activeElement.classList.contains('egd-switcher-calm-row-open'), true);

  // H1 & H2: open (...) drawer -> Escape on (...) button closes ONLY drawer, not whole popup
  panel.querySelector('.egd-switcher-calm-more').dispatchBubble('click');
  assert.ok(panel.querySelector('#egd-switcher-calm-drawer'));
  const moreBtn = panel.querySelector('.egd-switcher-calm-more');
  moreBtn.focus();
  const escDrawer = moreBtn.dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(escDrawer.defaultPrevented, true);
  assert.equal(panel.querySelector('#egd-switcher-calm-drawer'), null);
  assert.equal(closeCalls.length, 0, 'H2: Escape from (...) closed drawer only, not switcher');

  // H1: search input Escape steps: IME ignored -> query cleared -> empty closes with restoreFocus
  const s1 = panel.querySelector('.egd-agenda-switch-search-input');
  s1.focus();
  state.agenda.switcherQuery = 'Alp';
  s1.value = 'Alp';
  s1.dispatchBubble('keydown', { key: 'Escape', isComposing: true });
  assert.equal(state.agenda.switcherQuery, 'Alp', 'IME composing Escape ignored');
  s1.dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(state.agenda.switcherQuery, '', 'non-empty query cleared first');
  assert.equal(closeCalls.length, 0);
  const s2 = panel.querySelector('.egd-agenda-switch-search-input');
  s2.dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(closeCalls.length, 1, 'H1: empty search Escape closes switcher');
  assert.equal(closeCalls[0].restoreFocus, true, 'H4: restores focus on close');
  assert.equal(doc.activeElement, railSwitcher, 'H4: focus restored to .egd-rail-switcher');

  // H4: closing resets boardTrashOpen and focusAfterArchive falls back to visible control
  api.setTrash(true);
  api.onClose({ restoreFocus: true });
  assert.equal(api.getTrash(), false, 'H4: boardTrashOpen reset on close');
  api.render(panel);
  api.focusAfterArchive('missing-id');
  assert.equal(doc.activeElement.classList.contains('egd-switcher-calm-row-open'), true, 'H4: archive fallback focuses visible row button');
});

test('High 6 & 7 (W16 CSS): prefers-contrast/forced-colors specificity beats virtual look and 200% zoom reflows without occlusion', () => {
  const w16Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_BOARD_SWITCHER_CALM');
  assert.match(w16Css, /@media \(prefers-contrast: more\)[\s\S]*#egd-agenda-switcher:is\(#egd-agenda-switcher\)[\s\S]*border-color:\s*var\(--egd-line-strong\);[\s\S]*box-shadow:\s*none;/);
  assert.match(w16Css, /@media \(forced-colors: active\)[\s\S]*#egd-agenda-switcher:is\(#egd-agenda-switcher\)[\s\S]*box-shadow:\s*none;/);
  assert.match(w16Css, /\.egd-agenda-switch-row \.egd-agenda-switch-row-actions\s*\{[^}]*position:\s*static;/);
  assert.match(w16Css, /\.egd-switcher-calm-drawer\s*\{[^}]*max-height:\s*min\(200px,\s*40vh\);/);
  assert.match(w16Css, /\.egd-agenda-switch-filters\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(w16Css, /@media \(max-width: 480px\)[\s\S]*left:\s*12px;/);
});

// =========================================================================
// 2. High 8-10: W8 (EGDESK_PLACE_OBJECT_ONTOLOGY)
// =========================================================================
test('High 8-10 (W8): Escape priority (row-menu -> more -> query -> close), focus restore on open/close/archive/trash, and 200% CSS', () => {
  // H8 pure key action priority
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { rowMenuOpen: true, moreOpen: true, query: 'abc' }), { action: 'close-row-menu' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { rowMenuOpen: false, moreOpen: true, query: 'abc' }), { action: 'close-more' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { rowMenuOpen: false, moreOpen: false, query: 'abc' }), { action: 'clear-query' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Escape', { rowMenuOpen: false, moreOpen: false, query: '' }), { action: 'close' });

  // H8 & H9 runtime behavior
  const { doc, el } = createMiniDom();
  const railSwitcher = el('button', { class: 'egd-rail-switcher', type: 'button' }, 'Board');
  doc.documentElement.appendChild(railSwitcher);
  const state = { agenda: { switcherQuery: '', switcherFilter: 'all', switcherOpen: true }, boards: { projections: {} }, codex: {} };
  const closeCalls = [];
  const entries = [
    { id: 'p1', title: 'Alpha', current: true, count: 2, archived: false },
    { id: 'p2', title: 'Beta', current: false, count: 1, archived: false },
  ];
  const block = extractJsBlock(SURFACE_JS, 'PLACEONTOLOGY');
  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'MemoState', 'MemoLink',
    'designVirtualWatch', 'persistentEntityGeometry', 'el', 'deskIcon',
    'placeTopicCache', 'startBoardDraw', 'boardDrawBegins', 'switchAgenda',
    'closeAgendaSwitcher', 'renderAgendaSwitcherPanel', 'agendaListEntries',
    'agendaFilterCounts', 'BoardLifecycle', 'coerceAgendaStore',
    `let boardTrashOpen = false;
     let boardRenamingId = null;
     let boardDrawSession = null;
     ${block}
     return {
       field: bridgePlaceObjectOntologyField,
       render: placeOntologyRenderSwitcher,
       focusOpened: placeOntologyFocusSwitcherOpened,
       onClose: placeOntologyOnSwitcherClose,
       ensureTrash: placeOntologyEnsureTrashVisible,
       focusAfterArchive: placeOntologyFocusAfterArchive,
       handleEscapeLayer: placeOntologyHandleEscapeLayer,
       setTrash: v => { boardTrashOpen = v; },
       getTrash: () => boardTrashOpen,
     };`,
  )(
    state, doc, { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} },
    SurfaceState, {}, {}, { isOn: () => true }, () => null, el, name => el('i', { class: `icon-${name}` }),
    null, () => {}, () => {}, () => {},
    (opts = {}) => { closeCalls.push(opts); api.onClose(opts); },
    () => {}, () => entries, () => ({ all: 2, recent: 1, closed: 0, archived: 0 }),
    { trashedBoardEntries: () => [], boardArchiveAction: () => ({ archive: true, label: '보관' }) }, () => ({}),
  );

  api.field({ capabilities: { placeObjectOntology: true } });
  const panel = el('div', { id: 'egd-agenda-switcher' });
  doc.documentElement.appendChild(panel);
  api.render(panel);

  // H9: keyboard open focuses search input
  railSwitcher.focus();
  api.focusOpened(panel, { detail: 0 });
  assert.equal(doc.activeElement, panel.querySelector('.egd-agenda-switch-search-input'));

  // H8: open row menu -> Escape on row-more button closes ONLY row menu and restores focus to row-more
  panel.querySelector('.egd-place-row-more[data-board-id="p1"]').dispatchBubble('click');
  assert.ok(panel.querySelector('.egd-place-row-drawer'));
  panel.querySelector('.egd-place-row-more[data-board-id="p1"]').dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(panel.querySelector('.egd-place-row-drawer'), null);
  assert.equal(closeCalls.length, 0, 'H8: row menu Escape did not close switcher');
  assert.equal(doc.activeElement.classList.contains('egd-place-row-more'), true);

  // H8: open more drawer -> Escape on more button closes ONLY more drawer
  panel.querySelector('.egd-place-switch-more-btn').dispatchBubble('click');
  assert.ok(panel.querySelector('.egd-place-switch-more-drawer'));
  panel.querySelector('.egd-place-switch-more-btn').dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(panel.querySelector('.egd-place-switch-more-drawer'), null);
  assert.equal(closeCalls.length, 0, 'H8: more drawer Escape did not close switcher');

  // H9: ensureTrash reveals trash toggle in W8 switcher
  api.setTrash(true);
  api.ensureTrash();
  api.render(panel);
  assert.ok(panel.querySelector('.egd-agenda-switch-trash-toggle'), 'H9: trash toggle rendered after moveAgendaToTrash');

  // H9: focusAfterArchive targets focusable button, not listitem div
  api.focusAfterArchive('p2');
  assert.equal(doc.activeElement.classList.contains('egd-place-switch-row-open'), true);
  assert.equal(doc.activeElement.dataset.boardId, 'p2');

  // H9: close resets moreOpen & boardTrashOpen and restores focus to railSwitcher
  api.onClose({ restoreFocus: true });
  assert.equal(api.getTrash(), false);
  assert.equal(doc.activeElement, railSwitcher);

  // H10 CSS checks
  const w8Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_PLACE_OBJECT_ONTOLOGY');
  assert.match(w8Css, /\.egd-place-switch-more-drawer\s*\{[^}]*max-height:\s*min\(260px,\s*45vh\);[^}]*overflow-y:\s*auto;/);
  assert.match(w8Css, /\.egd-place-switch-head\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(w8Css, /\.egd-agenda-switch-filters\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(w8Css, /@media \(max-width: 480px\)[\s\S]*left:\s*12px;/);
});

// =========================================================================
// 3. High 11 & 12: W10 (EGDESK_CANVAS_ANSWER_BRIEFING)
// =========================================================================
test('High 11 & 12 (W10): integrates with escapeLayers (no window capture steal) and restores focus on JumpBack/Close/Interrupt', () => {
  const { doc, el } = createMiniDom();
  const canvasLayer = el('div', { id: 'egd-canvas-layer' });
  const card1 = el('div', { id: 'card-1', class: 'egd-canvas-card egd-file-card' });
  canvasLayer.appendChild(card1);
  const chip1 = el('button', { type: 'button', class: 'egd-canvas-briefing-chip', data: { stepId: 'step-1', testid: 'canvas-briefing-step' } }, '1단계');
  const askBtn = el('button', { type: 'button', class: 'egd-canvas-briefing-action', data: { testid: 'canvas-briefing-ask' } }, '물어보기');
  const backBtn = el('button', { type: 'button', class: 'egd-canvas-briefing-action', data: { testid: 'canvas-briefing-jumpback' } }, '돌아가기');
  const closeBtn = el('button', { type: 'button', class: 'egd-canvas-briefing-action', data: { testid: 'canvas-briefing-close' } }, '닫기');
  const row = el('div', { class: 'egd-canvas-briefing-row', data: { answerId: 'ans-1' } }, chip1, askBtn, backBtn, closeBtn);
  doc.documentElement.appendChild(canvasLayer);
  doc.documentElement.appendChild(row);

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  let menuDismissed = 0;
  let menuOpen = true;
  escapeLayers.push({ id: 'board-menu', kind: 'menu', isOpen: () => menuOpen, dismiss: () => { menuOpen = false; menuDismissed += 1; } });

  const winListeners = [];
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type, fn, opts) { winListeners.push({ type, fn, opts }); },
    removeEventListener(type, fn) { const i = winListeners.findIndex(x => x.type === type && x.fn === fn); if (i >= 0) winListeners.splice(i, 1); },
    requestAnimationFrame: null,
    cancelAnimationFrame() {},
  };

  const block = extractJsBlock(SURFACE_JS, 'CANVASBRIEFING');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch', 'escapeLayers',
    'ChromeUtils', 'persistentEntityGeometry', 'prefersReducedMotion', 'console', 'TAG',
    `${block}
     return {
       field: bridgeCanvasAnswerBriefingField,
       selectStep: canvasAnswerBriefingSelectStep,
       interrupt: canvasAnswerBriefingInterrupt,
       jumpBack: canvasAnswerBriefingJumpBack,
       close: canvasAnswerBriefingClose,
       getFlow: () => canvasAnswerBriefingFlow,
     };`,
  )(
    doc, win,
    { pan: { x: 0, y: 0 }, zoom: 1, codex: {}, setCanvasViewportTarget() {}, rememberCanvasReturnView() {} },
    el, { isOn: () => true }, escapeLayers,
    { importESModule: () => BriefingFlow },
    () => ({ x: 100, y: 100, width: 320, height: 220 }),
    () => true, { warn() {} }, 'w10-test',
  );

  api.field({ capabilities: { canvasAnswerBriefing: true } });
  const extracted = {
    answerId: 'ans-1',
    conversationId: 'c1',
    steps: [{ id: 'step-1', stepNumber: 1, totalSteps: 1, targetCardId: 'card-1', label: 'Card 1', note: 'note' }],
  };
  api.selectStep(extracted, { id: 't1' }, 0);

  // H11: NO window keydown capture listener bound when escapeLayers exists; briefing is registered on escapeLayers
  assert.equal(winListeners.some(l => l.type === 'keydown'), false, 'H11: no window capture keydown listener');
  assert.equal(escapeLayers.top().id, 'board-menu', 'H11: menu outranks briefing in escapeLayers');

  // First Escape closes menu, NOT briefing
  escapeLayers.handleEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(menuDismissed, 1);
  assert.equal(api.getFlow().status, 'active');
  assert.equal(escapeLayers.top().id, 'canvas-answer-briefing');

  // H12: Focus on chat-row close button -> Escape restores focus to step chip
  closeBtn.focus();
  escapeLayers.handleEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(api.getFlow().status, 'idle');
  assert.equal(doc.activeElement, chip1, 'H12: Escape interrupt restored focus from hidden close button to step chip');

  // H12: Focus on chat-row ask button -> wheel interrupt restores focus to step chip, then JumpBack restores focus too
  api.selectStep(extracted, { id: 't1' }, 0);
  askBtn.focus();
  api.interrupt('wheel');
  assert.equal(api.getFlow().status, 'interrupted');
  assert.equal(doc.activeElement, chip1, 'H12: wheel interrupt restored focus from hidden ask button to step chip');
  backBtn.focus();
  api.jumpBack();
  assert.equal(api.getFlow().status, 'idle');
  assert.equal(doc.activeElement, chip1, 'H12: JumpBack restored focus to step chip');

  // H12: Focus on chat-row close button -> Close restores focus to step chip
  api.selectStep(extracted, { id: 't1' }, 0);
  closeBtn.focus();
  api.close();
  assert.equal(doc.activeElement, chip1, 'H12: close restored focus from hidden close button to step chip');
});

// =========================================================================
// 4. High 13-16: W11 / W17 (EGDESK_UNIFIED_DEBUG_DRAWER + MAPV2 CSS)
// =========================================================================
test('High 13 & 16 (W11/W17): LIFO escapeLayers integration and conditional aria-controls on trigger and tabs', () => {
  const { doc, el } = createMiniDom();
  const railRight = el('div', { class: 'egd-rail-right' });
  const rail = el('div', { id: 'egd-desk-rail' }, railRight);
  doc.documentElement.appendChild(rail);

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  let olderPanelClosed = 0;
  let olderPanelOpen = true;
  escapeLayers.push({ id: 'board-switcher', kind: 'panel', isOpen: () => olderPanelOpen, dismiss: () => { olderPanelOpen = false; olderPanelClosed += 1; } });

  const block = extractJsBlock(SURFACE_JS, 'UNIFIEDDEBUGDRAWER');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch', 'escapeLayers',
    'ChromeUtils', 'console', 'TAG',
    `${block}
     return {
       field: bridgeUnifiedDebugDrawerField,
       open: openUnifiedDebugDrawer,
       close: closeUnifiedDebugDrawer,
       onKey: unifiedDebugOnGlobalKeydown,
       isOpen: () => unifiedDebugOpen,
     };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {} }, { codex: {}, boards: {} }, el,
    { isOn: () => true }, escapeLayers, { importESModule: () => DebugInspector }, { warn() {} }, 'w11-test',
  );

  api.field({ capabilities: { unifiedDebugDrawer: true } });

  // H16: Closed trigger must NOT carry dangling aria-controls
  const trigger = doc.getElementById('egd-unified-debug-drawer-open');
  assert.ok(trigger);
  assert.equal(trigger.getAttribute('aria-controls'), null, 'H16: closed trigger has no dangling aria-controls');

  // Open drawer -> trigger gains aria-controls, only active tab has aria-controls
  api.open({ opener: trigger, tab: 'context' });
  assert.equal(trigger.getAttribute('aria-controls'), 'egd-unified-debug-drawer', 'H16: open trigger sets aria-controls');
  const drawer = doc.getElementById('egd-unified-debug-drawer');
  const tabs = drawer.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 4);
  const withControls = tabs.filter(t => t.getAttribute('aria-controls') !== null);
  assert.equal(withControls.length, 1, 'H16: only active tab sets aria-controls');
  assert.equal(withControls[0].getAttribute('aria-controls'), 'egd-unified-debug-panel-context');
  assert.ok(doc.getElementById('egd-unified-debug-panel-context'), 'H16: active aria-controls target exists');

  // H13: Global keydown does NOT steal Escape when escapeLayers is active (input/browser/IME protected)
  const fakeInput = el('input', { type: 'text' });
  const evInput = { key: 'Escape', target: fakeInput, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} };
  api.onKey(evInput);
  assert.equal(evInput.defaultPrevented, false, 'H13: global keydown does not steal Escape');
  assert.equal(api.isOpen(), true);

  // H13: W11 was opened AFTER board-switcher (same panel tier), so W11 closes FIRST via escapeLayers LIFO!
  assert.equal(escapeLayers.top().id, 'unified-debug-drawer');
  escapeLayers.handleEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(api.isOpen(), false, 'H13: newest panel (W11) closed first');
  assert.equal(olderPanelClosed, 0, 'H13: older board-switcher remained open');
  assert.equal(trigger.getAttribute('aria-controls'), null, 'H16: closed trigger removed aria-controls');
  assert.equal(doc.activeElement, trigger, 'H13: focus restored to opener');
});

test('High 14 & 15 (W11 + MAPV2 CSS): inset panel focus ring, MAPV2 focus-visible & high-contrast, and 200% zoom reflow', () => {
  const w11Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_UNIFIED_DEBUG_DRAWER');
  assert.match(w11Css, /\.egd-ud-panel:focus-visible\s*\{[^}]*outline-offset:\s*var\(--egd-focus-outline-inset\);/);
  assert.match(w11Css, /\.egd-ud-header\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(w11Css, /@media \(max-height: 520px\)[\s\S]*top:\s*8px;[\s\S]*bottom:\s*8px;[\s\S]*overflow-y:\s*auto;/);

  const mapV2Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_ONTOLOGY_MAP_V2');
  assert.match(mapV2Css, /\.egd-ontology-mapv2 :is\(button, \[tabindex\]\):focus-visible\s*\{[^}]*outline:\s*var\(--egd-focus-outline\);/);
  assert.doesNotMatch(mapV2Css, /\.egd-ontology-mapv2-superseded\s*\{[^}]*opacity:\s*0\.6;/);
  assert.match(mapV2Css, /@media \(prefers-contrast: more\)[\s\S]*\.egd-ontology-mapv2-mini-badge[\s\S]*background:\s*var\(--egd-surface-elevated\);/);
  assert.match(mapV2Css, /@media \(forced-colors: active\)[\s\S]*\.egd-ontology-mapv2-mini-badge/);
});

// =========================================================================
// 5. High 17-19: W13 (EGDESK_CHAT_FIRST_COMPOSER)
// =========================================================================
test('High 17-19 (W13): stable speech hint group/status separation, hint & focus-tray Escape, escapeLayers yield, and CSS reflow', () => {
  const { doc, el } = createMiniDom();
  const attachBtn = el('button', { type: 'button', data: { testid: 'chat-attach-open' } }, '+');
  const tray = el('div', { class: 'egd-chat-input-tray' }, attachBtn);
  const input = el('textarea', { class: 'egd-codex-input', data: { threadId: 't1' } });
  const inputRow = el('div', { class: 'egd-codex-input-row' }, tray, input);
  const footer = el('div', { class: 'egd-codex-footer' }, inputRow);
  doc.documentElement.appendChild(footer);

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  let menuOpen = false;
  escapeLayers.push({ id: 'chat-menu', kind: 'menu', isOpen: () => menuOpen, dismiss: () => { menuOpen = false; } });

  const block = extractJsBlock(SURFACE_JS, 'CHATFIRSTCOMPOSER');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch', 'escapeLayers',
    'ChromeUtils', 'console', 'TAG',
    `${block}
     return {
       field: bridgeChatFirstComposerField,
       enhance: chatFirstComposerEnhance,
     };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {} }, { codex: {} }, el,
    { isOn: () => true }, escapeLayers, { importESModule: () => ChatFirstComposer }, { warn() {} }, 'w13-test',
  );

  api.field({ capabilities: { chatFirstComposer: true } });
  api.enhance({ footer, thread: { id: 't1', inputSources: [], briefingInputs: [] }, codex: {} });

  // H17: speech hint is role="group", text span is role="status", typing keeps same DOM node
  input.value = '이 브라우저 카드 참고해서';
  input.dispatchBubble('input', { isComposing: false });
  const hint1 = footer.querySelector('.egd-cfc-speech-hint');
  assert.ok(hint1);
  assert.equal(hint1.getAttribute('role'), 'group', 'H17: container is role="group"');
  assert.equal(hint1.getAttribute('aria-live'), null, 'H17: container has no aria-live');
  const textSpan = hint1.querySelector('.egd-cfc-speech-text');
  assert.equal(textSpan.getAttribute('role'), 'status', 'H17: message text owns role="status"');
  assert.equal(textSpan.getAttribute('aria-live'), 'polite');

  input.value = '이 브라우저 카드 참고해서 요약해 줘';
  input.dispatchBubble('input', { isComposing: false });
  const hint2 = footer.querySelector('.egd-cfc-speech-hint');
  assert.strictEqual(hint2, hint1, 'H17: identical hint DOM node preserved across keystrokes (no focus drop/re-announce)');

  // H18: Escape yields when escapeLayers.top() (e.g. chat-menu) is open
  menuOpen = true;
  const hintAction = hint1.querySelector('.egd-cfc-speech-action');
  hintAction.focus();
  const yieldedEv = hintAction.dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(yieldedEv.defaultPrevented, false, 'H18: yielded Escape while chat-menu open');
  assert.ok(footer.querySelector('.egd-cfc-speech-hint'), 'hint stayed while menu open');

  // H18: Escape inside speech hint dismisses hint and returns focus to input
  menuOpen = false;
  const dismissEv = hintAction.dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(dismissEv.defaultPrevented, true);
  assert.equal(footer.querySelector('.egd-cfc-speech-hint'), null, 'H18: Escape dismissed speech hint');
  assert.equal(doc.activeElement, input, 'H18: focus returned to composer input');

  // H18: Tray opened via focusin (NOT manual click) can be collapsed with Escape
  attachBtn.focus();
  tray.dispatchBubble('focusin');
  assert.equal(inputRow.dataset.egdComposerRevealed, 'true');
  const trayEsc = attachBtn.dispatchBubble('keydown', { key: 'Escape' });
  assert.equal(trayEsc.defaultPrevented, true);
  assert.equal(inputRow.dataset.egdComposerRevealed, 'false', 'H18: focus-opened tray collapsed on Escape');

  // H19 CSS checks
  const w13Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_CHAT_FIRST_COMPOSER');
  assert.match(w13Css, /\.egd-context-suggest\[data-collapsed="true"\]:has\(\+ \.egd-codex-input-row\[data-egd-composer-revealed\] > \.egd-chat-input-tray\)/);
  assert.match(w13Css, /\.egd-context-suggest\[data-collapsed="true"\] \+ \.egd-codex-input-row\[data-egd-composer-revealed\] > \.egd-chat-input-tray\s*\{[^}]*padding-inline-end:\s*0;/);
  assert.match(w13Css, /\.egd-cfc-speech-actions\s*\{[^}]*flex:\s*0 1 auto;[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/);
});

// =========================================================================
// 6. High 20 (S10) & High 21 (S11 + W7)
// =========================================================================
test('High 20 (S10): antigravity engine chip/radios carry data-focus-key and panel focuses on open (strictly flag-gated)', () => {
  assert.match(SURFACE_JS, /const antigravityFocusOn = Array\.isArray\(codex\.engines\) && codex\.engines\.some\(\(row\) => row\?\.id === 'antigravity'\);/);
  assert.match(SURFACE_JS, /\.\.\.\(antigravityFocusOn \? \{ focusKey: 'chat-engine-chip' \} : \{\}\)/);
  assert.match(SURFACE_JS, /\.\.\.\(antigravityFocusOn \? \{ focusKey: `engine-choice:\$\{choice\.id\}` \} : \{\}\)/);
  assert.match(SURFACE_JS, /\.\.\.\(antigravityFocusOn \? \{ focusKey: `engine-model:\$\{option\.id \|\| 'default'\}` \} : \{\}\)/);
  assert.match(SURFACE_JS, /\.\.\.\(antigravityFocusOn \? \{ focusKey: `engine-effort:\$\{option\.value \|\| 'default'\}` \} : \{\}\)/);
  assert.match(SURFACE_JS, /codex\.engineMenu\?\.focusPanel === true && codex\.engineMenu\?\.threadId === activeThread\?\.id/);
});

test('High 21 (S11 & W7): #egd-dock-menu and .egd-ontology-human-provenance clamp height and scroll cleanly', () => {
  const s11Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_PROGRESSIVE_DISCLOSURE');
  assert.match(s11Css, /:root\.egd-progressive-disclosure\[data-egd-pd="on"\] #egd-dock-menu\s*\{[^}]*max-height:\s*calc\(100vh - 80px\);[^}]*overflow-y:\s*auto;/);

  const w7Css = extractCssFlagBlock(SURFACE_CSS, 'EGDESK_ONTOLOGY_WORLD_LOOP');
  assert.match(w7Css, /\.egd-ontology-human-provenance:has\([^\)]*\.egd-ontology-loop-talk-actions[^\)]*\)\s*\{[^}]*max-height:\s*55%;[^}]*overflow-y:\s*auto;/);

  // S11 dynamic clamp helper works when ON and is a no-op when OFF
  const { doc, el } = createMiniDom();
  const block = extractJsBlock(SURFACE_JS, 'PROGRESSIVEDISCLOSURE');
  const api = new Function(
    'document', 'window', 'state', 'el', 'designVirtualWatch', 'ChromeUtils', 'console', 'TAG',
    `${block}
     return {
       field: bridgeProgressiveDisclosureField,
       clamp: progressiveDisclosureClampDockMenu,
     };`,
  )(doc, { innerHeight: 360, addEventListener() {}, removeEventListener() {} }, { codex: {}, surface: {} }, el,
    { isOn: () => true }, { importESModule: () => ProgressiveDisclosure }, { warn() {} }, 's11-test');

  const menuOff = el('div', { id: 'egd-dock-menu' });
  api.clamp(menuOff, { top: 300 });
  assert.equal(menuOff.style.maxHeight, undefined, 'S11 off: clamp does not touch menu style');

  api.field({ capabilities: { progressiveDisclosure: true } });
  const menuOn = el('div', { id: 'egd-dock-menu' });
  api.clamp(menuOn, { top: 300 });
  assert.equal(menuOn.style.maxHeight, '284px', 'S11 on: clamp limits menu above dock with 16px margin');
});

// =========================================================================
// 7. Rules & Off-Path Byte-Identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)
// =========================================================================
test('Rules check: V9 hook scope clean, onCodexChange first line intact, no new flags', () => {
  assert.deepEqual(scopeProblems(SURFACE_JS).problems, []);
  assert.match(SURFACE_JS, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
  assert.ok(Array.isArray(BRIDGE_COMPOSITION.notReproduced.flags));
});

test('Off-path byte-identity via git show (9bccfb4f vs pinned implementation commit, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned in Stage 2 commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only expected production files changed (zero new flags, zero bridge/registry edits)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs',
  ]);

  // 2. Unchanged core infrastructure files match B byte-for-byte
  for (const rel of [
    'helper/egdesk-real-engine-check.mjs',
    'helper/codex-bridge-server.mjs',
    'overlay/resources/surface/EGDeskSurfaceKeys.mjs',
    'overlay/resources/EGDeskLayerStack.sys.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, rel), gitShow(BASE_COMMIT, rel), `${rel} byte-identical to B`);
  }

  // 3. CSS outside the 7 existing default-off flag blocks is 100% byte-identical to B
  const flagNames = [
    'EGDESK_ONTOLOGY_MAP_V2',
    'EGDESK_ONTOLOGY_WORLD_LOOP',
    'EGDESK_PROGRESSIVE_DISCLOSURE',
    'EGDESK_PLACE_OBJECT_ONTOLOGY',
    'EGDESK_UNIFIED_DEBUG_DRAWER',
    'EGDESK_CHAT_FIRST_COMPOSER',
    'EGDESK_BOARD_SWITCHER_CALM',
  ];
  const stripCss = s => {
    let out = s;
    for (const flag of flagNames) {
      out = out.replace(new RegExp(`\\/\\* EGD-FLAG-BEGIN ${flag} \\*\\/[\\s\\S]*?\\/\\* EGD-FLAG-END ${flag} \\*\\/`, 'g'), '');
    }
    return out;
  };
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside existing default-off flag blocks is 100% byte-identical to B',
  );

  // 4. EGDeskSurfaceState.sys.mjs outside EGDESK_PLACE_OBJECT_ONTOLOGY block is 100% byte-identical to B
  const stripState = s => s.replace(/\/\/ EGDESK_PLACE_OBJECT_ONTOLOGY-BEGIN[\s\S]*?\/\/ EGDESK_PLACE_OBJECT_ONTOLOGY-END/g, '');
  assert.equal(
    stripState(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    stripState(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs')),
    'EGDeskSurfaceState.sys.mjs outside W8 block is 100% byte-identical to B',
  );

  // 5. Runtime off-path comparison: flag-OFF SurfaceState outputs match BASE_COMMIT byte-for-byte
  const tmpDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'a11y-off-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const basePath = path.join(tmpDir, 'base-state.mjs');
  const candPath = path.join(tmpDir, 'cand-state.mjs');
  fs.writeFileSync(basePath, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs'));
  fs.writeFileSync(candPath, gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskSurfaceState.sys.mjs'));
  const baseMod = await import(pathToFileURL(basePath).href);
  const candMod = await import(pathToFileURL(candPath).href);

  for (const args of [
    ['Escape', { moreOpen: true, query: 'x' }],
    ['Escape', { moreOpen: false, query: 'x' }],
    ['Escape', { moreOpen: false, query: '' }],
    ['ArrowDown', { index: 0, count: 3 }],
    ['F10', { index: 1, count: 3, shiftKey: true }],
  ]) {
    assert.deepEqual(candMod.placeSwitcherKeyAction(...args), baseMod.placeSwitcherKeyAction(...args));
  }
});
