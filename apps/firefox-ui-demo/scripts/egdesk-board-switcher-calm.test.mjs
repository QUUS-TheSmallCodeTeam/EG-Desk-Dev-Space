// W16 (flag EGDESK_BOARD_SWITCHER_CALM, capability boardSwitcherCalm, default off): the Board switcher popup keeps
// switch, search and 새 Board in view, moves the rest behind (...) and row hover/focus, and paints on a solid token background.
// Held here: every control still reachable (keyboard included), solid background tokens with the dark / more-contrast /
// forced-colors / reduced-motion pairs, zero DOM access when off, on/off transition clean-up, V9 hook scope, one copy constant,
// and off-path identity against B (git show, pinned commit ids only).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { contrastRatio, parseColor, readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'b4a3997aa9f0d78a9cf57769afb10e9d44cda35f';
const CANDIDATE_COMMIT = 'b33bc73f20b9018a0da8bbc589546966e226671e';

const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const CHECK_REL = 'helper/egdesk-real-engine-check.mjs';

function gitShow(ref, rel) {
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'],
  });
}
const baseText = rel => gitShow(BASE_COMMIT, rel);
const candidateText = rel => gitShow(CANDIDATE_COMMIT, rel);
const workingText = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');

const BASE_JS = (() => {
  try { return baseText(JS_REL); }
  catch (error) {
    if (error.code !== 'EGUARD') throw error;
    return null;
  }
})();
const needsGit = { skip: BASE_JS === null && 'gate guard blocks git' };
const CAND_JS = workingText(JS_REL);
const CAND_CSS = workingText(CSS_REL);

// ---------------------------------------------------------------------------------------------------------------------
// A small DOM, enough for the switcher panel: classes, dataset, attributes, children, selectors, listeners, focus.
// ---------------------------------------------------------------------------------------------------------------------
class TextNode {
  constructor(text) { this.nodeType = 3; this.textContent = String(text); this.parentNode = null; }
}
class FakeNode {
  constructor(doc, tag) {
    this.nodeType = 1; this.doc = doc; this.tagName = String(tag).toLowerCase();
    this.attrs = new Map(); this.dataset = {}; this.children = []; this.parentNode = null; this.listeners = new Map();
    this.className = ''; this.style = {};
  }
  get classList() {
    const node = this;
    const names = () => String(node.className || '').split(/\s+/).filter(Boolean);
    return {
      contains: n => names().includes(n),
      add: n => { if (!names().includes(n)) node.className = [...names(), n].join(' '); },
      remove: n => { node.className = names().filter(x => x !== n).join(' '); },
    };
  }
  get id() { return this.attrs.get('id') ?? ''; }
  get textContent() { return this.children.map(c => c.textContent || '').join(''); }
  set textContent(v) { this.children = []; if (v) this.appendChild(new TextNode(v)); }
  get value() { return this._value ?? this.attrs.get('value') ?? ''; }
  set value(v) { this._value = String(v); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }
  appendChild(child) { if (child.parentNode) child.remove(); child.parentNode = this; this.children.push(child); return child; }
  insertBefore(child, ref) {
    if (child.parentNode) child.remove();
    const index = ref ? this.children.indexOf(ref) : -1;
    child.parentNode = this;
    if (index < 0) this.children.push(child); else this.children.splice(index, 0, child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  replaceChildren(...nodes) {
    for (const old of [...this.children]) old.parentNode = null;
    this.children = [];
    for (const n of nodes) if (n) this.appendChild(typeof n === 'string' ? new TextNode(n) : n);
  }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  removeEventListener(type, fn) { const l = this.listeners.get(type); if (l) l.splice(l.indexOf(fn), 1); }
  dispatch(type, extra = {}) {
    const ev = { type, target: this, currentTarget: this, key: '', defaultPrevented: false, stopped: false, ...extra,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    for (const fn of this.listeners.get(type) || []) fn(ev);
    return ev;
  }
  focus() { this.doc.activeElement = this; }
  setSelectionRange() {}
  closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  matches(sel) { return sel.split(',').some(part => matchesCompound(this, part.trim())); }
  querySelectorAll(sel) {
    const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
    const out = [];
    const walk = node => {
      for (const ch of node.children) {
        if (ch.nodeType !== 1) continue;
        if (parts.some(part => matchesDescendant(ch, part, this))) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function matchesCompound(node, compound) {
  let rest = compound;
  const not = [];
  rest = rest.replace(/:not\(([^)]*\][^)]*|[^)]*)\)/g, (_, inner) => { not.push(inner.trim()); return ''; });
  for (const inner of not) if (matchesCompound(node, inner)) return false;
  const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
  if (tag && node.tagName !== tag[0].toLowerCase()) return false;
  for (const m of rest.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
  for (const m of rest.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
  for (const m of rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    const name = m[1];
    const has = name.startsWith('data-')
      ? Object.prototype.hasOwnProperty.call(node.dataset, name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())) || node.attrs.has(name)
      : node.attrs.has(name);
    if (!has) return false;
    if (m[2] !== undefined) {
      const value = name.startsWith('data-') ? (node.dataset[name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] ?? node.attrs.get(name)) : node.attrs.get(name);
      if (value !== m[2]) return false;
    }
  }
  return true;
}
function matchesDescendant(node, selector, scope) {
  const tokens = selector.split(/\s+/).filter(Boolean);
  if (!matchesCompound(node, tokens[tokens.length - 1])) return false;
  let cursor = node.parentNode;
  for (let i = tokens.length - 2; i >= 0; i--) {
    while (cursor && cursor !== scope.parentNode && !matchesCompound(cursor, tokens[i])) cursor = cursor.parentNode;
    if (!cursor || cursor === scope.parentNode) return false;
    cursor = cursor.parentNode;
  }
  return true;
}
function serialize(node) {
  if (node.nodeType === 3) return node.textContent;
  const attrs = new Map(node.attrs);
  if (node.className) attrs.set('class', node.className);
  for (const [k, v] of Object.entries(node.dataset)) attrs.set(`data-${k.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`, String(v));
  const text = [...attrs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ` ${k}="${v}"`).join('');
  return `<${node.tagName}${text}>${node.children.map(serialize).join('')}</${node.tagName}>`;
}
function makeDocument() {
  const doc = { activeElement: null };
  doc.createElement = tag => new FakeNode(doc, tag);
  doc.createTextNode = text => new TextNode(text);
  doc.documentElement = new FakeNode(doc, 'html');
  doc.querySelector = selector => doc.documentElement.querySelector(selector);
  doc.getElementById = id => {
    const walk = node => { for (const ch of node.children) { if (ch.nodeType !== 1) continue; if (ch.id === id) return ch; const hit = walk(ch); if (hit) return hit; } return null; };
    return walk(doc.documentElement);
  };
  return doc;
}

// ---------------------------------------------------------------------------------------------------------------------
// Harness: compiles the real renderAgendaSwitcherPanel (from B or from the candidate) and, for the candidate, the real
// V9 SWITCHERCALM block, over the same stubs.
// ---------------------------------------------------------------------------------------------------------------------
function extractFn(src, name) {
  const start = src.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, `${name} found`);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end + 5);
}
function extractBlock(src) {
  const m = src.match(/ {2}\/\/ EGD-DESIGN-V9-SWITCHERCALM-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-SWITCHERCALM-JS-END\n/);
  return m ? m[0] : null;
}

const ENTRIES = Object.freeze([
  { id: 'b1', title: '물류 Board', current: true, count: 3, archived: false },
  { id: 'b2', title: '계획', current: false, count: 0, archived: false },
  { id: 'b3', title: '지난 일', current: false, count: 5, archived: true },
]);
const TRASHED = Object.freeze([{ id: 't1', title: '버린 Board', count: 1, deletedAt: 1 }]);

function makeHarness(src, { cap = false, look = true, place = false, doc = null, windowStub = null, elCounter = null, boards = ENTRIES } = {}) {
  const document = doc || makeDocument();
  const calls = [];
  const state = { agenda: { switcherQuery: '', switcherFilter: 'all' }, codex: {} };
  const lookBox = { on: look };
  const designVirtualWatch = { isOn: () => lookBox.on };
  const makeEl = (tag, props = {}, ...children) => {
    if (elCounter) elCounter.n += 1;
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'data') for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
      else node.setAttribute(k, v);
    }
    for (const c of children) { if (c == null) continue; node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); }
    return node;
  };
  const block = extractBlock(src);
  const prelude = 'let boardTrashOpen = false;\nlet boardRenamingId = null;\n';
  const body = `${prelude}${extractFn(src, 'agendaSwitcherEmptyState')}${extractFn(src, 'renderAgendaSwitcherPanel')}${block || ''}
return {
  render: renderAgendaSwitcherPanel,
  focusOpened: typeof boardSwitcherCalmFocusOpened === 'function' ? boardSwitcherCalmFocusOpened : null,
  setTrash: v => { boardTrashOpen = v; }, getTrash: () => boardTrashOpen,
  setRenaming: v => { boardRenamingId = v; },
  decorate: typeof boardSwitcherCalmDecoratePanel === 'function' ? boardSwitcherCalmDecoratePanel : null,
  sync: typeof syncBoardSwitcherCalmActive === 'function' ? syncBoardSwitcherCalmActive : null,
  field: typeof bridgeBoardSwitcherCalmField === 'function' ? bridgeBoardSwitcherCalmField : null,
  copy: typeof BOARD_SWITCHER_CALM_COPY !== 'undefined' ? BOARD_SWITCHER_CALM_COPY : null,
};`;
  const params = ['document', 'window', 'state', 'el', 'deskIcon', 'SurfaceState', 'BoardLifecycle', 'LeftRail', 'designVirtualWatch',
    'placeOntologyRenderSwitcher', 'agendaListEntries', 'agendaFilterCounts', 'agendaEntryStatus', 'coerceAgendaStore', 'handleAgendaRowKey',
    'switchAgenda', 'buildAgendaRenameField', 'beginAgendaRename', 'duplicateAgenda', 'setAgendaArchived', 'deleteAgenda',
    'restoreAgendaFromTrash', 'purgeAgendaFromTrash', 'focusBoardTrashToggle', 'saveBoardWithNotice', 'createNewAgenda', 'arrange',
    'closeAgendaSwitcher', 'jointUI', 'portableImportReady', 'openPortableImport', 'firstRunCalmSyncEmptyStates', 'console', 'TAG'];
  const record = name => (...a) => { calls.push([name, ...a.filter(x => typeof x === 'string')]); };
  let h = null;
  const args = [
    document, windowStub || { addEventListener() {}, removeEventListener() {} }, state, makeEl,
    name => makeEl('i', { class: 'egd-ui-icon', data: { icon: name } }),
    { boardEntryRecencyLabel: () => '오늘', boardItemCountLabel: n => `항목 ${n}개` },
    {
      boardArchiveAction: entry => ({ label: entry.archived ? '보관함에서 꺼내기' : '보관함으로 옮기기', ariaLabel: `Board ${entry.title} 보관`, archive: !entry.archived }),
      trashedBoardEntries: () => TRASHED, boardTrashedAtLabel: () => '방금',
    },
    { boardListEmptyState: () => ({ kind: 'empty', message: '비어 있습니다', actions: ['new'] }) },
    designVirtualWatch,
    place ? panel => { panel.dataset.egdPlaceSwitcher = 'light'; panel.replaceChildren(makeEl('div', { class: 'egd-place-switch-head' }, 'W8')); return true; } : () => false,
    () => boards.map(e => ({ ...e })), () => ({ all: boards.length, recent: boards.filter(e => !e.archived).length, closed: 0, archived: boards.filter(e => e.archived).length }),
    entry => (entry.current ? '현재' : ''), () => ({}), () => false,
    record('switch'), entry => makeEl('input', { class: 'egd-agenda-switch-row-rename', value: entry.title }), record('rename'), record('duplicate'),
    record('archive'), record('delete'), record('restore'), record('purge'),
    () => { calls.push(['focus-trash-toggle']); document.getElementById('egd-agenda-switcher')?.querySelector('.egd-agenda-switch-trash-toggle')?.focus(); },
    () => { calls.push(['save']); }, () => { calls.push(['new-board']); },
    () => ({ open: (...a) => calls.push(['arrange', ...a.filter(x => typeof x === 'string')]) }), () => calls.push(['close-switcher']),
    () => ({ panel: name => calls.push(['joint', name]) }), () => true, () => {}, () => {},
    { warn() {} }, 'w16-test',
  ];
  h = compileFunction(body, params)(...args);
  if (cap) h.field({ capabilities: { boardSwitcherCalm: true } });
  const panel = makeEl('div', { id: 'egd-agenda-switcher', class: 'egd-edge egd-frosted' });
  return { ...h, document, state, calls, lookBox, panel, root: document.documentElement,
    open() { document.documentElement.appendChild(panel); h.render(panel); return panel; } };
}

const CONTROL_SEL = 'button, input, [role="button"], [tabindex]';
function controls(panel) {
  return panel.querySelectorAll('button').concat(panel.querySelectorAll('input'), panel.querySelectorAll('[role="button"]'));
}
function ident(node) {
  return [node.tagName, node.dataset.testid || '', node.dataset.action || '', node.dataset.filter || '', node.getAttribute('aria-label') || '',
    node.getAttribute('title') || '', node.className.replace(/\s*egd-switcher-calm-[\w-]+/g, '').trim()].join('|');
}
function topLevelIdents(panel) { return controls(panel).map(ident).sort(); }
void CONTROL_SEL;

// ---------------------------------------------------------------------------------------------------------------------
// 1. Function kept: every control of the original panel is still reachable.
// ---------------------------------------------------------------------------------------------------------------------
test('an empty Board menu puts the Desk record before the compact saved-Board row and omits search', () => {
  const boards = [];
  const h = makeHarness(CAND_JS, { cap: true, boards });
  const panel = h.open();
  assert.equal(panel.querySelector('.egd-agenda-switch-search-input'), null);
  h.focusOpened(panel, { detail: 0 });
  assert.equal(h.document.activeElement, panel.querySelector('.egd-agenda-switch-empty-actions button'));
  const placePanel = { dataset: { egdPlaceSwitcher: 'light' }, querySelector: selector =>
    selector === '[data-testid="place-switcher-draw"]' ? { focus: () => { placePanel.primaryFocused = true; } } : null };
  const placeFocus = compileFunction(`${extractFn(CAND_JS, 'placeOntologyFocusSwitcherOpened')}\nreturn placeOntologyFocusSwitcherOpened;`,
    ['placeObjectOntologyOn', 'document'])(() => true, h.document);
  assert.equal(placeFocus(placePanel, { detail: 0 }), true);
  assert.equal(placePanel.primaryFocused, true);
  boards.push({ ...ENTRIES[0] });
  h.render(panel);
  assert.ok(panel.querySelector('.egd-agenda-switch-search-input'));
  const render = extractFn(CAND_JS, 'renderAgendaSwitcherPanel');
  const place = extractFn(CAND_JS, 'placeOntologyRenderSwitcher');
  for (const path of [render, place]) {
    assert.match(path, /buildSwitcherDeskRecord\(\)[\s\S]{0,100}counts\.all \|\| counts\.archived\) \? \[el\('div', \{ class: 'egd-agenda-switch-search'/);
  }
  assert.match(CAND_CSS, /\.egd-agenda-switch-empty\[data-kind="none-saved"\][^{]*\{[^}]*flex-direction: row/);
});

test('calm on: the closed popup shows only switch, search and 새 Board; the rest is behind (...) and every control is reachable there', () => {
  const off = makeHarness(CAND_JS, { cap: false }); // flag off: the original panel
  const offPanel = off.open();
  const offIdents = topLevelIdents(offPanel);

  const on = makeHarness(CAND_JS, { cap: true });
  const panel = on.open();
  assert.equal(panel.dataset.egdSwitcherCalm, '1');
  // closed: header has 새 Board + (...) only, one search field, three rows
  const head = panel.querySelector('.egd-agenda-switch-head');
  const headButtons = head.querySelectorAll('button');
  assert.deepEqual(headButtons.map(b => b.getAttribute('aria-label')).sort(), [on.copy.moreAria, '새 보드'].sort());
  assert.equal(panel.querySelectorAll('.egd-agenda-switch-search-input').length, 1);
  assert.equal(panel.querySelectorAll('.egd-agenda-switch-row').length, 3);
  for (const hidden of ['[data-testid="board-save"]', '[data-testid="desk-fast-arrange"]', '[data-testid="joint-hub"]', '.egd-agenda-switch-filter', '.egd-agenda-switch-trash-toggle']) {
    assert.equal(panel.querySelector(hidden), null, `${hidden} is not on the closed popup`);
  }
  assert.equal(panel.querySelector('#egd-switcher-calm-drawer'), null);
  const more = panel.querySelector('.egd-switcher-calm-more');
  assert.equal(more.getAttribute('aria-expanded'), 'false');
  assert.equal(more.getAttribute('aria-controls'), null);
  // the controls that stay in view outside the rows: 새 Board, (...), search
  const outsideRows = controls(panel).filter(n => !n.closest('.egd-agenda-switch-row'));
  assert.equal(outsideRows.length, 3, `3 controls outside the rows, got ${outsideRows.map(ident).join(' ; ')}`);

  // open (...) with the keyboard-reachable button
  more.dispatch('click');
  const open = on.document.getElementById('egd-agenda-switcher');
  const drawer = open.querySelector('#egd-switcher-calm-drawer');
  assert.ok(drawer, 'drawer is there');
  assert.equal(open.querySelector('.egd-switcher-calm-more').getAttribute('aria-expanded'), 'true');
  assert.equal(open.querySelector('.egd-switcher-calm-more').getAttribute('aria-controls'), 'egd-switcher-calm-drawer');
  assert.equal(on.document.activeElement, open.querySelector('.egd-switcher-calm-more'), 'focus stays on (...)');
  for (const reach of ['[data-testid="board-save"]', '[data-testid="desk-fast-arrange"]', '[data-testid="joint-hub"]', '.egd-agenda-switch-trash-toggle']) {
    assert.ok(drawer.querySelector(reach), `${reach} sits in the drawer`);
  }
  assert.equal(drawer.querySelectorAll('.egd-agenda-switch-filter').length, 4);

  // nothing lost: the opened popup holds every control of the original (with row open upgraded from nested div[role=button] to sibling button), plus only (...)
  const normRowIdent = id => id.replace(/^div\|board-open\|\|\|/, 'button|board-open|||').replace(/\|egd-agenda-switch-row(?:\s+egd-agenda-switch-row-current)?$/, '|').replace(/\|$/, '|').replace(/^input\|\|\|\|\|/, 'input||||보드 검색…|');
  const normOff = offIdents.map(normRowIdent).sort();
  const normOn = topLevelIdents(open).map(normRowIdent).sort();
  const extra = normOn.filter(id => !normOff.includes(id));
  assert.equal(extra.length, 1);
  assert.match(extra[0], /board-switcher-more/);
  assert.deepEqual(normOff.filter(id => !normOn.includes(id)), [], 'no original control is missing');

  // the row actions stay in the DOM behind roving tabindex (-1) so Tab visits 1 stop per row while ArrowRight/Left enter actions
  for (const row of open.querySelectorAll('.egd-agenda-switch-row')) {
    assert.equal(row.getAttribute('role'), 'listitem');
    assert.ok(row.querySelector('.egd-switcher-calm-row-open'), 'sibling open button');
    const actions = row.querySelectorAll('.egd-agenda-switch-row-action');
    assert.deepEqual(actions.map(a => a.dataset.action), ['rename', 'duplicate', 'archive', 'delete']);
    for (const a of actions) { assert.equal(a.getAttribute('tabindex'), '-1'); assert.equal(a.hasAttribute('hidden'), false); assert.equal(a.hasAttribute('disabled'), false); }
  }
  assert.equal(off.panel.querySelectorAll('.egd-agenda-switch-row-action').length, open.querySelectorAll('.egd-agenda-switch-row-action').length);
});

test('calm on: moved controls keep their handlers (save, arrange, joint, list views, trash, restore, purge)', () => {
  const h = makeHarness(CAND_JS, { cap: true });
  const panel = h.open();
  panel.querySelector('.egd-switcher-calm-more').dispatch('click');
  let p = h.document.getElementById('egd-agenda-switcher');
  p.querySelector('[data-testid="board-save"]').dispatch('click');
  p = h.document.getElementById('egd-agenda-switcher');
  assert.ok(h.calls.some(c => c[0] === 'save'));
  assert.ok(p.querySelector('#egd-switcher-calm-drawer'), 'the drawer survives the redraw a save causes');
  p.querySelector('[data-testid="desk-fast-arrange"]').dispatch('click');
  p.querySelector('[data-testid="joint-hub"]').dispatch('click');
  assert.ok(h.calls.some(c => c[0] === 'arrange'));
  assert.ok(h.calls.some(c => c[0] === 'joint' && c[1] === 'hub'));
  // a list view
  p.querySelector('.egd-agenda-switch-filter[data-filter="recent"]').dispatch('click');
  p = h.document.getElementById('egd-agenda-switcher');
  assert.equal(h.state.agenda.switcherFilter, 'recent');
  assert.ok(p.querySelector('#egd-switcher-calm-drawer .egd-agenda-switch-filter-active'), 'the active view is marked in the drawer');
  // trash toggle opens the list and the drawer stays
  p.querySelector('.egd-agenda-switch-trash-toggle').dispatch('click');
  p = h.document.getElementById('egd-agenda-switcher');
  assert.equal(h.getTrash(), true);
  assert.ok(p.querySelector('#egd-switcher-calm-drawer .egd-agenda-switch-trash-list'));
  assert.ok(p.querySelector('[data-testid="board-restore"]') && p.querySelector('[data-testid="board-purge"]'));
  assert.equal(h.document.activeElement, p.querySelector('.egd-agenda-switch-trash-toggle'), 'focus returns to the trash toggle');
  p.querySelector('[data-testid="board-restore"]').dispatch('click');
  p.querySelector('[data-testid="board-purge"]').dispatch('click');
  assert.ok(h.calls.some(c => c[0] === 'restore') && h.calls.some(c => c[0] === 'purge'));
  // row actions
  const row = p.querySelector('.egd-agenda-switch-row[data-board-id="b2"]');
  for (const action of ['rename', 'duplicate', 'archive', 'delete']) row.querySelector(`[data-action="${action}"]`).dispatch('click');
  for (const name of ['rename', 'duplicate', 'archive', 'delete']) assert.ok(h.calls.some(c => c[0] === name), `${name} still runs`);
  row.querySelector('.egd-switcher-calm-row-open').dispatch('click');
  assert.ok(h.calls.some(c => c[0] === 'switch'), 'a row click still switches');
});

test('calm on: (...) and Escape close the drawer and the trash with it; a trash opened elsewhere opens the drawer; a view other than 전체 stays visible when closed', () => {
  const h = makeHarness(CAND_JS, { cap: true });
  h.open();
  const get = () => h.document.getElementById('egd-agenda-switcher');
  // a delete elsewhere opens the trash: the drawer follows and (...) closes both
  h.setTrash(true);
  h.render(get());
  assert.ok(get().querySelector('#egd-switcher-calm-drawer .egd-agenda-switch-trash-list'));
  get().querySelector('.egd-switcher-calm-more').dispatch('click');
  assert.equal(h.getTrash(), false);
  assert.equal(get().querySelector('#egd-switcher-calm-drawer'), null);
  assert.equal(h.document.activeElement, get().querySelector('.egd-switcher-calm-more'));
  // Escape inside the drawer
  get().querySelector('.egd-switcher-calm-more').dispatch('click');
  const ev = get().querySelector('#egd-switcher-calm-drawer').dispatch('keydown', { key: 'Escape' });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(ev.stopped, true);
  assert.equal(get().querySelector('#egd-switcher-calm-drawer'), null);
  // another key does nothing
  get().querySelector('.egd-switcher-calm-more').dispatch('click');
  get().querySelector('#egd-switcher-calm-drawer').dispatch('keydown', { key: 'a' });
  assert.ok(get().querySelector('#egd-switcher-calm-drawer'));
  // a view other than 전체 with the drawer closed: a one-line note that undoes it
  h.state.agenda.switcherFilter = 'archived';
  get().querySelector('.egd-switcher-calm-more').dispatch('click'); // close
  const note = get().querySelector('.egd-switcher-calm-filter-note');
  assert.ok(note, 'note is shown');
  assert.equal(note.querySelector('.egd-switcher-calm-filter-note-text').textContent, h.copy.filterNote.replace('{filter}', h.copy.filterLabels.archived));
  note.querySelector('.egd-switcher-calm-filter-reset').dispatch('click');
  assert.equal(h.state.agenda.switcherFilter, 'all');
  assert.equal(get().querySelector('.egd-switcher-calm-filter-note'), null);
  // a fresh panel starts with the drawer closed
  const again = makeHarness(CAND_JS, { cap: true });
  again.open();
  again.document.getElementById('egd-agenda-switcher').querySelector('.egd-switcher-calm-more').dispatch('click');
  const fresh = again.document.createElement('div');
  fresh.setAttribute('id', 'x');
  again.render(fresh);
  assert.equal(fresh.querySelector('#egd-switcher-calm-drawer'), null);
});

test('the words searched for go when the list closes; the chosen view stays, and the next open lists every Board', () => {
  const h = makeHarness(CAND_JS, { cap: true });
  const close = compileFunction(`${extractFn(CAND_JS, 'closeAgendaSwitcher')}\nreturn closeAgendaSwitcher;`, ['document', 'window', 'state'])(
    h.document, { removeEventListener() {} }, h.state);
  h.open();
  h.state.agenda.switcherQuery = '물류';
  h.render(h.panel);
  assert.equal(h.panel.querySelector('.egd-agenda-switch-search-input').getAttribute('value'), '물류');
  close();
  assert.equal(h.document.getElementById('egd-agenda-switcher'), null);
  assert.equal(h.state.agenda.switcherQuery, '');
  assert.notEqual(h.open().querySelector('.egd-agenda-switch-search-input').getAttribute('value'), '물류');
  // a view picked on purpose is kept: its note over the list says so and undoes it
  h.state.agenda.switcherFilter = 'archived';
  close();
  assert.equal(h.state.agenda.switcherFilter, 'archived');
});

test('calm on: the rename draft field, the empty state and the W8 switcher are left alone', () => {
  const h = makeHarness(CAND_JS, { cap: true });
  h.setRenaming('b2');
  const panel = h.open();
  assert.ok(panel.querySelector('.egd-agenda-switch-row[data-board-id="b2"] .egd-agenda-switch-row-rename'));
  // W8 place switcher on: its own panel is drawn and the calm rebuild does not run on it
  const w8 = makeHarness(CAND_JS, { cap: true, place: true });
  const w8Panel = w8.open();
  assert.equal(w8Panel.dataset.egdPlaceSwitcher, 'light');
  assert.equal(w8Panel.dataset.egdSwitcherCalm, undefined);
  assert.equal(w8Panel.querySelector('.egd-switcher-calm-more'), null);
  assert.equal(w8Panel.textContent, 'W8');
  assert.ok(w8.root.classList.contains('egd-board-switcher-calm'), 'the solid background still applies (root class)');
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. Solid background, token pairs, scoping (CSS)
// ---------------------------------------------------------------------------------------------------------------------
const FLAG_BLOCK = CAND_CSS.match(/\/\* EGD-FLAG-BEGIN EGDESK_BOARD_SWITCHER_CALM \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_BOARD_SWITCHER_CALM \*\/\n/)?.[0] || '';

function cssRules(css) {
  // Flat rule list with the media wrappers that enclose each rule.
  const out = [];
  const walk = (text, media) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const head = text.slice(i, open).replace(/\/\*[\s\S]*?\*\//g, '').trim();
      let depth = 1, j = open + 1;
      while (j < text.length && depth) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
      const inner = text.slice(open + 1, j - 1);
      if (head.startsWith('@media')) walk(inner, [...media, head.slice(6).trim()]);
      else out.push({ selector: head, body: inner, media });
      i = j;
    }
  };
  walk(css, []);
  return out;
}

test('CSS: the flagged block exists once, every selector is scoped to the root class, and only tokens paint', () => {
  assert.ok(FLAG_BLOCK, 'EGD-FLAG block present');
  assert.equal((CAND_CSS.match(/EGD-FLAG-BEGIN EGDESK_BOARD_SWITCHER_CALM/g) || []).length, 1);
  assert.ok(CAND_CSS.indexOf('EGD-FLAG-END EGDESK_BOARD_SWITCHER_CALM') < CAND_CSS.indexOf('EGD-DESIGN-VIRTUAL-BEGIN'), 'sits before the virtual-look section like W15');
  const rules = cssRules(FLAG_BLOCK);
  assert.ok(rules.length >= 15);
  for (const rule of rules) {
    for (const sel of rule.selector.split(',').map(s => s.trim())) {
      assert.match(sel, /^:root(\[data-egd-theme="dark"\]|:not\(\[data-egd-theme="light"\]\))?\.egd-board-switcher-calm(\[data-egd-board-switcher-calm="1"\])?(\[data-egd-motion="reduce"\])? #egd-agenda-switcher/, `scoped: ${sel}`);
    }
  }
  const noComments = FLAG_BLOCK.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(noComments), false, 'no hex colour');
  assert.equal(/\b(rgb|rgba|hsl|hsla|oklch|lab)\(/.test(noComments), false, 'no colour function');
  assert.equal(/:\s*(white|black|transparent|red|green|blue|gray|grey)\b/i.test(noComments), false, 'no colour keyword');
  assert.equal(/opacity:\s*0?\.\d/.test(noComments), false, 'no fractional opacity');
  const colours = [...noComments.matchAll(/(?:background|border-color|border|color|outline|box-shadow):\s*([^;]+);/g)].map(m => m[1]);
  for (const value of colours) {
    if (/^(none|0|inherit)$/.test(value.trim())) continue;
    assert.match(value, /var\(--egd-|^\d+px solid var\(--egd-/, `colour from a token: ${value}`);
  }
});

test('CSS: the popup background is solid (token, no blur) with the dark, more-contrast, forced-colors and reduced-motion pairs', () => {
  const rules = cssRules(FLAG_BLOCK);
  const plain = rules.find(r => r.media.length === 0 && /^:root\.egd-board-switcher-calm\[data-egd-board-switcher-calm="1"\] #egd-agenda-switcher$/.test(r.selector));
  assert.ok(plain, 'base rule');
  assert.match(plain.body, /background:\s*var\(--egd-surface-elevated\);/);
  assert.match(plain.body, /(?<!-webkit-)backdrop-filter:\s*none;/);
  assert.match(plain.body, /-webkit-backdrop-filter:\s*none;/);
  assert.equal(/color-mix|transparent|opacity/.test(plain.body), false, 'nothing translucent in the background rule');
  assert.match(plain.body, /(?:^|;)\s*color:\s*var\(--egd-on-surface\);/);
  assert.ok(!rules.some(r => r.media.includes('(prefers-color-scheme: dark)') || r.selector.includes('data-egd-theme')), 'the popup uses the root palette without theme overrides');
  const sheet = readCssRules(CAND_CSS);
  const pair = (selector, media) => {
    const rule = sheet.find(r => r.selectors.includes(selector) && r.media.join(' ') === media && r.declarations.some(([key]) => key === '--egd-surface-elevated'));
    assert.ok(rule, selector + ' ' + media);
    const props = Object.fromEntries(rule.declarations);
    return [props['--egd-on-surface'], props['--egd-surface-elevated']];
  };
  const light = pair(':root', '');
  const dark = pair(':root', '(prefers-color-scheme: dark)');
  assert.notDeepEqual(light, dark);
  assert.deepEqual(pair(':root[data-egd-theme="light"]', ''), light);
  assert.deepEqual(pair(':root[data-egd-theme="dark"]', ''), dark);
  for (const palette of [light, dark]) {
    const [ink, surface] = palette.map(parseColor);
    assert.equal(ink.a, 1);
    assert.equal(surface.a, 1);
    assert.ok(contrastRatio(ink, surface) >= 4.5, 'opaque popup text reaches WCAG AA');
  }
  assert.deepEqual(pair(':root[data-egd-theme]', '(forced-colors: active)'), ['CanvasText', 'Canvas']);
  // more contrast, forced colors
  assert.ok(rules.some(r => r.media.includes('(prefers-contrast: more)') && /border:\s*2px solid var\(--egd-line-strong\)/.test(r.body)), 'more contrast');
  const forced = rules.filter(r => r.media.includes('(forced-colors: active)'));
  assert.ok(forced.some(r => /background:\s*var\(--egd-surface-elevated\)/.test(r.body) && /border:\s*1px solid var\(--egd-outline\)/.test(r.body)), 'forced colors');
  // reduced motion: the system query and the Settings attribute both stop the fade
  const motionSystem = rules.find(r => r.media.includes('(prefers-reduced-motion: reduce)') && /egd-agenda-switch-row-actions/.test(r.selector));
  const motionSetting = rules.find(r => /\[data-egd-motion="reduce"\]/.test(r.selector) && /egd-agenda-switch-row-actions/.test(r.selector));
  assert.match(motionSystem?.body || '', /transition:\s*none;/);
  assert.match(motionSetting?.body || '', /transition:\s*none;/);
  // the tokens used resolve to solid colours in every mode of the surface sheet (alpha 1)
  for (const token of ['--egd-surface-elevated']) {
    const decls = [...CAND_CSS.matchAll(new RegExp(`${token}:\\s*([^;]+);`, 'g'))].map(m => m[1].trim());
    assert.ok(decls.length >= 3, `${token} declared for light, dark and forced colors`);
    for (const d of decls) assert.match(d, /^(#[0-9A-Fa-f]{6}|Canvas|inherit)$/, `${token} is opaque: ${d}`);
  }
  // no other rule later in the sheet repaints the popup background (the virtual look only sets border and shadow)
  const afterBlock = CAND_CSS.slice(CAND_CSS.indexOf('EGD-FLAG-END EGDESK_BOARD_SWITCHER_CALM'));
  for (const rule of cssRules(afterBlock)) {
    if (!/#egd-agenda-switcher/.test(rule.selector) || /(^|\s)\.egd-agenda-switch-/.test(rule.selector.replace(/^[^ ]+ /, ''))) continue;
    assert.equal(/(^|;|\s)background(-color)?:/.test(rule.body), false, `later rule must not set a background: ${rule.selector}`);
  }
});

test('CSS: row actions are hidden until hover or focus, take no pointer hit while hidden, and show for hover and focus-within', () => {
  const rules = cssRules(FLAG_BLOCK);
  const hidden = rules.find(r => /\.egd-agenda-switch-row \.egd-agenda-switch-row-actions$/.test(r.selector) && r.media.length === 0);
  assert.match(hidden.body, /opacity:\s*0;/);
  assert.match(hidden.body, /pointer-events:\s*none;/);
  assert.equal(/display:\s*none|visibility:\s*hidden/.test(hidden.body), false, 'still focusable: not display none / visibility hidden');
  const reveal = rules.find(r => /:hover \.egd-agenda-switch-row-actions/.test(r.selector) && /:focus-within \.egd-agenda-switch-row-actions/.test(r.selector));
  assert.match(reveal.body, /opacity:\s*1;/);
  assert.match(reveal.body, /pointer-events:\s*auto;/);
  assert.ok(rules.some(r => /focus-visible/.test(r.selector) && /#egd-agenda-switcher/.test(r.selector) && /outline:/.test(r.body)), 'focus ring on (...)');
  // yields to W8's own switcher
  for (const r of rules) if (/egd-switcher-calm|egd-agenda-switch-row/.test(r.selector)) assert.match(r.selector, /:not\(\[data-egd-place-switcher\]\)/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. Off: zero DOM access, never-on and after on -> off
// ---------------------------------------------------------------------------------------------------------------------
function countingDocument() {
  const touched = [];
  const target = makeDocument();
  const wrap = (obj, label) => new Proxy(obj, {
    get(t, k) { touched.push(`${label}.${String(k)}`); return Reflect.get(t, k); },
    set(t, k, v) { touched.push(`${label}.${String(k)}=`); return Reflect.set(t, k, v); },
    has(t, k) { touched.push(`${label}.has.${String(k)}`); return Reflect.has(t, k); },
  });
  return { doc: wrap(target, 'document'), touched, real: target, wrap };
}

test('off: with the capability absent nothing reads or writes the document, the root, a panel or the window', () => {
  const { doc, touched, wrap } = countingDocument();
  const windowTouched = [];
  const windowStub = new Proxy({}, { get(_, k) { windowTouched.push(String(k)); return undefined; }, set() { windowTouched.push('set'); return true; } });
  const elCounter = { n: 0 };
  const h = makeHarness(CAND_JS, { cap: false, doc, windowStub, elCounter });
  touched.length = 0; // exclude harness setup
  const before = elCounter.n;
  assert.deepEqual(h.field({ capabilities: {} }), {});
  assert.deepEqual(h.field({}), {});
  assert.deepEqual(h.field(null), {});
  assert.equal(h.sync(), false);
  h.lookBox.on = false;
  assert.equal(h.sync(), false);
  h.lookBox.on = true;
  // a panel handed to the hook: decorate does not even look at it
  const inertPanel = wrap({}, 'panel');
  assert.equal(h.decorate(inertPanel), false);
  assert.equal(elCounter.n, before, 'no element was built');
  assert.deepEqual(touched, []);
  assert.deepEqual(windowTouched, []);
  assert.equal(touched.length + windowTouched.length, 0, 'DOM access count: 0');
});

test('off with the capability on but the look off: no class, no rebuild, no DOM access beyond what the look change needs (none)', () => {
  const { doc, touched } = countingDocument();
  const h = makeHarness(CAND_JS, { cap: false, look: false, doc });
  touched.length = 0;
  h.field({ capabilities: { boardSwitcherCalm: true } }); // cap on, look off: a no-op for the DOM
  h.sync();
  assert.equal(touched.filter(t => !/\.documentElement$|\.addEventListener$|\.MutationObserver$/.test(t)).length, 0, touched.join(','));
  assert.equal(doc.documentElement.classList.contains('egd-board-switcher-calm'), false);
});

function normBaseCopy(html) {
  return html
    .replaceAll('<div class="egd-agenda-switch-title">Board</div>', '<div class="egd-agenda-switch-title">보드</div>')
    .replaceAll('선택한 Board 저장', '현재 보드 저장')
    .replaceAll('새 Board', '새 보드')
    .replaceAll('지금 책상 빠른 정리…', '책상 빠른 정리')
    .replaceAll('Board 검색...', '보드 검색…')
    .replaceAll('이 Board를 Board 목록으로 되돌립니다', '이 보드를 보드 목록으로 되돌립니다')
    .replace(/aria-label="Board ([^"]+?) (열기|이름 변경|복제|삭제|복구|완전히 삭제)"/g, 'aria-label="보드 $1 $2"');
}

test('transitions: on adds the root class and rebuilds an open popup; off removes class, attributes and drawer and the popup equals the original again; later off calls touch nothing', needsGit, () => {
  const { doc, touched, real } = countingDocument();
  const h = makeHarness(CAND_JS, { cap: false, doc });
  const baseH = makeHarness(BASE_JS, { cap: false });
  const baseSerial = normBaseCopy(serialize(baseH.open()));

  const panel = h.open();
  const offSerial = serialize(panel);
  assert.equal(offSerial, baseSerial, 'flag off: popup equals B (with Z-C5/Z-C5b copy)');
  const enabled = h.field({ capabilities: { boardSwitcherCalm: true } });
  assert.deepEqual(enabled, { boardSwitcherCalmUi: true });
  Object.assign(h.state.codex, enabled);
  assert.ok(real.documentElement.classList.contains('egd-board-switcher-calm'));
  assert.equal(real.documentElement.getAttribute('data-egd-board-switcher-calm'), '1');
  assert.equal(panel.dataset.egdSwitcherCalm, '1', 'the open popup was rebuilt');
  assert.ok(panel.querySelector('.egd-switcher-calm-more'));
  panel.querySelector('.egd-switcher-calm-more').dispatch('click');
  assert.ok(panel.querySelector('#egd-switcher-calm-drawer'));
  // look off: back to the original popup, class and attribute gone
  h.lookBox.on = false;
  h.sync();
  assert.equal(real.documentElement.classList.contains('egd-board-switcher-calm'), false);
  assert.equal(real.documentElement.hasAttribute('data-egd-board-switcher-calm'), false);
  assert.equal(panel.dataset.egdSwitcherCalm, undefined);
  assert.equal(panel.querySelector('#egd-switcher-calm-drawer'), null);
  assert.equal(serialize(panel), baseSerial, 'look off: popup equals B');
  // look back on
  h.lookBox.on = true;
  h.sync();
  assert.ok(panel.querySelector('.egd-switcher-calm-more'));
  assert.equal(panel.querySelector('#egd-switcher-calm-drawer'), null, 'a fresh calm popup starts closed');
  // capability off again
  assert.deepEqual(h.field({ capabilities: {} }), { boardSwitcherCalmUi: false }, 'once on, a later off is written as false');
  assert.equal(real.documentElement.classList.contains('egd-board-switcher-calm'), false);
  assert.equal(serialize(panel), baseSerial, 'capability off: popup equals B');
  // after the clean-up the off path is silent again
  touched.length = 0;
  h.field({ capabilities: {} });
  h.sync();
  assert.equal(h.decorate(panel), false);
  assert.deepEqual(touched, [], 'no DOM access once clean (EverActive reset)');
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. One copy constant, V9 hook scope, wiring
// ---------------------------------------------------------------------------------------------------------------------
test('copy: every Korean string the block adds lives in BOARD_SWITCHER_CALM_COPY', () => {
  const block = extractBlock(CAND_JS);
  assert.ok(block);
  const codeOnly = block.split('\n').filter(line => !/^\s*\/\//.test(line)).join('\n');
  const constStart = codeOnly.indexOf('const BOARD_SWITCHER_CALM_COPY = Object.freeze({');
  const constEnd = codeOnly.indexOf('\n  });\n', constStart) + 7;
  assert.ok(constStart >= 0 && constEnd > constStart);
  const outside = codeOnly.slice(0, constStart) + codeOnly.slice(constEnd);
  assert.equal(/[가-힣]/.test(outside), false, 'no user-facing text outside the constant');
  assert.equal((block.match(/const BOARD_SWITCHER_CALM_COPY/g) || []).length, 1, 'one constant');
  assert.equal(/title:\s*'|aria-label':\s*'/.test(outside), false, 'no literal title or aria-label');
  const h = makeHarness(CAND_JS, { cap: true });
  assert.ok(Object.isFrozen(h.copy));
  assert.ok(Object.isFrozen(h.copy.filterLabels));
});

test('V9 hook scope: the SWITCHERCALM section is visible to its typeof hooks and the whole file still passes', () => {
  const { problems, sectionCount } = scopeProblems(CAND_JS);
  assert.deepEqual(problems, []);
  assert.ok(sectionCount > 5);
  assert.match(CAND_JS, /EGD-DESIGN-V9-SWITCHERCALM-JS-BEGIN/);
  // every hook into B's code is a one-line typeof guard
  const hooks = CAND_JS.split('\n').filter(line => /typeof (boardSwitcherCalmFocusOpened|boardSwitcherCalmDecoratePanel|syncBoardSwitcherCalmActive|bridgeBoardSwitcherCalmField) === 'function'/.test(line));
  assert.equal(hooks.length, 5);
  for (const line of hooks) assert.match(line, /^\s*(\.\.\.\()?if \(typeof \w+ === 'function'\) \w+\(.*\); \/\/ EGDESK_BOARD_SWITCHER_CALM \(default off\)|^\s*\.\.\.\(typeof bridgeBoardSwitcherCalmField === 'function' \? bridgeBoardSwitcherCalmField\(bridgeState\) : \{\}\), \/\/ EGDESK_BOARD_SWITCHER_CALM \(default off\): no key$/);
});

test('V9 hook scope: no hook sits before a pinned first line (every function B has keeps the same first body line, onCodexChange included)', needsGit, () => {
  const firstLines = src => {
    const lines = src.split('\n');
    const map = new Map();
    lines.forEach((line, i) => {
      const m = /^  (?:async )?function ([A-Za-z0-9_$]+)\(.*\{\s*$/.exec(line);
      if (m && !map.has(m[1])) map.set(m[1], lines[i + 1]);
    });
    return map;
  };
  const base = firstLines(BASE_JS), cand = firstLines(CAND_JS);
  // Lines changed on purpose: the save state moved into the list of boards, a new memo is tied only to a window a person chose, a Desk too long for one preference is kept in pieces, closing a board first asks the cards that may refuse, and going to a board, a shared one too, says what waits there.
  const changedFirstLines = {
    clearCanvasEntitiesForRestore: "    const cards = Array.from(document.querySelectorAll('.egd-canvas-card'));",
    noteDeskRecord: '    deskRecordStatus = RecordStatus.nextRecordStatus(deskRecordStatus, { saved, copy, at: Date.now() });',
    syncDeskRecordStatus: '    if (!status) return;',
    spawnMemoFromDock: '    const chosen = state.memoSelectedWindow;',
    writeSurfacePref: '    try {',
    rawDeskRecord: '    const prefs = servicesRef().prefs;',
    switchAgenda: '    // Someone who goes there hears what waits there. A Board opened behind their back says nothing.',
  };
  let compared = 0;
  for (const [name, first] of base) {
    if (!cand.has(name)) continue;
    compared += 1;
    // D4b, Z-C5b Option A, syncBoardToStore, and Round 20261215 REOPEN (01c2a0b5) change only documented literals/selectors on these pinned lines, not their location.
    const expected = name === 'spawnBrowserCard'
      ? first.replace('egdesk.perf.staggerBrowserLoad, default off', 'egdesk.perf.staggerBrowserLoad, default on')
      : name === 'showAgendaTransitionGuard'
        ? first.replace("title = 'Board',", "title = '보드',")
        : name === 'cardLabelForViewportRail'
          ? first.replace("if (!card) return '창';", "if (!card) return '카드';")
          : name === 'buildMinimapBoardRegion'
            ? first.replace('${board.title} Board로 이동', '${board.title} 보드로 이동')
            : name === 'buildPresetBag'
              ? first.replace("'aria-label': 'Desk 도구',", "'aria-label': '책상 도구',")
              : name === 'syncBoardToStore'
                ? '    // Claim before awaiting: another save (including one without a draw prior) can start meanwhile.'
                : name === 'reopenKey'
                  ? first.replace("'.egd-card-dot-close'", 'REOPEN_CLOSE_SELECTOR')
                  : name === 'browserSecurityKind' // fb052d8da: a page that did not open shows no lock, so the opened document is read too
                    ? first.replace('browserSecurityKind(url);', 'browserSecurityKind(url, documentUrl);')
                    : name === 'browserSecurityGlyph' // fb052d8da: the caller hands over the kind it already read
                      ? first.replace('browserSecurityKind(url)', 'kind')
                      : name === 'browserVisibleAddress' // 8436e5bbd: the address is shown in its own letters, so the answer is no longer one line
                        ? "    const address = String(url || '');"
                        : name === 'drawMembrainUnsure' // d482946d3: a memory the Agent is unsure of is said under its answer in the quiet look too, so the early return is gone
                          ? "    if (typeof drawMembrainFailLine === 'function') block = drawMembrainFailLine(Receipts, block, stack, controller, key, message, after);"
                          : name === 'codexActivityButtonLabel' // 4020a9601: a request that has already ended is kept with its reason and is not counted as waiting
                            ? first.replace('pendingApprovals?.length', 'pendingApprovals?.filter(item => !item.stale).length')
                            : name === 'mountComposerMention' // 591c20c4c: the list names only whom the AI that takes the message can call; the call goes on to the next line
                              ? first.replace(".includes('claude-board') });", ".includes('claude-board'),")
                              : name === 'browserToolGrantFor' // 787bbec58: whether a grant holds is asked in one place, which also looks at the missing ids; 1e36554ff: the menu only looks, so asking there does not end the grant
                                ? '    return browserToolGrantHolds(clientThreadId, cardId, look);'
                                : first;
    if (name === 'openAttentionNotice') continue; // ef1e718d1: its whole body is read below
    assert.equal(cand.get(name), changedFirstLines[name] ?? expected, `${name} keeps its first body line`);
  }
  assert.ok(compared > 500, `functions compared: ${compared}`);
  assert.match(CAND_JS, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
});

// ef1e718d1: with EGDESK_AGENT_CHAT_LIST on, 보기 on the notice opens the waiting Agent's room at its question. The switch is asked first, only a room that waits leaves early,
// and with the switch off what runs is what B runs, to the letter.
const noticeBody = src => /^  function openAttentionNotice\(\) \{\n([^]*?)\n  \}\n/m.exec(src)[1].split('\n').filter(line => line.trim() && !/^\s*\/\//.test(line));
function noticeProblems(src, base) {
  const lines = noticeBody(src), off = noticeBody(base), problems = [];
  if (lines[0] !== "    const next = typeof agentListOn === 'function' && agentListOn() ? SurfaceAttention.nextAttention(attentionModel) : null;") problems.push(`the switch is not asked first: ${lines[0]}`);
  const end = lines.length - off.length;
  if (lines.slice(end).join('\n') !== off.join('\n')) problems.push('with the switch off it does not end as B does');
  if (!/^    if \(next && .*\) \{$/.test(lines[1] || '') || lines.findIndex(line => line === '    }') !== end - 1 || lines[end - 2] !== '      return;') problems.push('something stands between the switch, its one branch and what B runs');
  return problems;
}

test('the notice: with the list of Agents off 보기 does what it did in B, and a slip in any of its lines is seen here', needsGit, () => {
  assert.deepEqual(noticeProblems(CAND_JS, BASE_JS), []);
  const comment = CAND_JS.match(/^  function openAttentionNotice\(\) \{\n(    \/\/ .*\n)/m)[1], asks = "typeof agentListOn === 'function' && agentListOn() ? SurfaceAttention.nextAttention(attentionModel) : null;";
  const end = '      return;\n    }\n    dismissAttentionNotice();\n    if (!state.peekChatForAttention';
  const slips = {
    'it returns before anything': [comment, `${comment}    return;\n`],
    'it closes the panel first': [comment, `${comment}    toggleHUD(null);\n`],
    'off, the notice is not put away': [end, end.replace('    dismissAttentionNotice();\n', '')],
    'the switch is not asked': [asks, 'SurfaceAttention.nextAttention(attentionModel);'],
    'off, it stops after the branch': [end, end.replace('    }\n', '    }\n    return;\n')],
    'off, the Chat is not opened as it was left': [", { preserveConversation: true });\n  }\n  // The run's room: its Board Thread member names", ");\n  }\n  // The run's room: its Board Thread member names"],
  };
  for (const [slip, [from, to]] of Object.entries(slips)) {
    assert.equal(CAND_JS.split(from).length, 2, `${slip}: one place`);
    assert.notDeepEqual(noticeProblems(CAND_JS.replace(from, () => to), BASE_JS), [], slip);
  }
});

test('flag registration: BRIDGE_COMPOSITION lists EGDESK_BOARD_SWITCHER_CALM; the bridge capability uses isDefaultOnFlag with explicit opt-out; W8 and W15 flags stay registered', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_BOARD_SWITCHER_CALM'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_BOARD_SWITCHER_CALM').length, 1);
  for (const f of ['EGDESK_PLACE_OBJECT_ONTOLOGY', 'EGDESK_ZOOM_TILE_AND_RAIL_CRAFT']) assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(f), f);
  const bridge = workingText(BRIDGE_REL);
  assert.match(bridge, /^ {8}\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_BOARD_SWITCHER_CALM\) \? \{ boardSwitcherCalm: true \} : \{\}\),$/m);
  assert.equal((bridge.match(/EGDESK_BOARD_SWITCHER_CALM/g) || []).length, 2, 'comment + condition only');
});

test('coexistence with W8 (place switcher) and W15 (zoom tile craft): distinct keys, classes and capability fields', () => {
  assert.equal(extractBlock(CAND_JS).includes('egd-place-'), false, 'the block does not touch W8 classes');
  assert.equal(extractBlock(CAND_JS).includes('zoomTile'), false);
  assert.ok(CAND_JS.includes('typeof placeOntologyRenderSwitcher === \'function\' && placeOntologyRenderSwitcher(panel)) return;'), 'W8 hook still first');
  const lines = CAND_JS.split('\n');
  const renderAt = lines.findIndex(l => l.startsWith('  function renderAgendaSwitcherPanel('));
  assert.match(lines[renderAt + 1], /placeOntologyRenderSwitcher/, 'the W8 hook is still the first line of the render');
  const all = makeHarness(CAND_JS, { cap: true });
  assert.deepEqual(all.field({ capabilities: { boardSwitcherCalm: true, placeObjectOntology: true, zoomTileAndRailCraft: true } }), { boardSwitcherCalmUi: true });
  assert.equal(all.root.classList.contains('egd-board-switcher-calm'), true);
  assert.equal(all.root.classList.contains('egd-place-object-ontology'), false);
  assert.equal(all.root.classList.contains('egd-zoom-tile-rail-craft'), false);
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. Off-path identity against B (git show, pinned ids)
// ---------------------------------------------------------------------------------------------------------------------
function without(text, predicate) { return text.split('\n').filter(line => !predicate(line)).join('\n'); }

test('B is the commit this work grew from (pinned id, git show)', needsGit, () => {
  const sha = execFileSync('git', ['rev-parse', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  assert.equal(sha, BASE_COMMIT);
  {
    execFileSync('git', ['merge-base', '--is-ancestor', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT });
    const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    const prod = changed.filter(f => !f.endsWith('.test.mjs')).sort();
    assert.deepEqual(prod, [
      'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
      'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
      'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
      'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    ]);
  }
});

test('off path (static): taking out the flagged additions leaves B byte for byte (JS, CSS, bridge, flag list)', needsGit, () => {
  // JS: the V9 section and exactly five hook lines
  const lines = candidateText(JS_REL).split('\n');
  const begin = lines.findIndex(l => l.includes('EGD-DESIGN-V9-SWITCHERCALM-JS-BEGIN'));
  const end = lines.findIndex(l => l.includes('EGD-DESIGN-V9-SWITCHERCALM-JS-END'));
  assert.ok(begin > 0 && end > begin);
  const outside = [...lines.slice(0, begin), ...lines.slice(end + 1)];
  const hookLines = outside.filter(l => /boardSwitcherCalm|BoardSwitcherCalm|BOARD_SWITCHER_CALM/.test(l));
  assert.equal(hookLines.length, 5, 'five hook lines outside the section');
  const jsBack = outside.filter(l => !hookLines.includes(l)).join('\n');
  assert.equal(jsBack, BASE_JS, 'JS minus additions === B');
  // CSS: only the flagged block
  const cssBack = candidateText(CSS_REL).replace(/\/\* EGD-FLAG-BEGIN EGDESK_BOARD_SWITCHER_CALM \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_BOARD_SWITCHER_CALM \*\/\n\n/, '');
  assert.equal(cssBack, baseText(CSS_REL), 'CSS minus flagged block === B');
  // bridge: comment + conditional spread
  assert.equal(without(candidateText(BRIDGE_REL), l => /EGDESK_BOARD_SWITCHER_CALM/.test(l)), baseText(BRIDGE_REL));
  // flag list: one line
  assert.equal(without(candidateText(CHECK_REL), l => /EGDESK_BOARD_SWITCHER_CALM/.test(l)), baseText(CHECK_REL));
});

test('off path (run): the original popup drawn by B and by the candidate with the flag off is identical byte for byte, in every state', needsGit, () => {
  const pinnedJs = candidateText(JS_REL);
  const scenarios = [
    { name: 'plain', setup: () => {} },
    { name: 'view recent', setup: h => { h.state.agenda.switcherFilter = 'recent'; } },
    { name: 'view archived', setup: h => { h.state.agenda.switcherFilter = 'archived'; } },
    { name: 'trash open', setup: h => { h.setTrash(true); } },
    { name: 'query', setup: h => { h.state.agenda.switcherQuery = '물류'; } },
    { name: 'renaming', setup: h => { h.setRenaming('b2'); } },
  ];
  for (const sc of scenarios) {
    const base = makeHarness(BASE_JS, { cap: false });
    const cand = makeHarness(pinnedJs, { cap: false });
    for (const h of [base, cand]) { sc.setup(h); h.open(); }
    assert.equal(serialize(cand.panel), serialize(base.panel), `scenario ${sc.name}`);
    assert.equal(cand.panel.dataset.egdSwitcherCalm, undefined);
    assert.equal(cand.root.classList.contains('egd-board-switcher-calm'), false);
    // a second draw (the panel redraws itself on many actions) stays identical too
    base.render(base.panel); cand.render(cand.panel);
    assert.equal(serialize(cand.panel), serialize(base.panel), `scenario ${sc.name} (redraw)`);
  }
  // even with the capability on, the look off draws B's popup (with Z-C5/Z-C5b copy)
  const lookOff = makeHarness(CAND_JS, { cap: true, look: false });
  const base = makeHarness(BASE_JS, { cap: false });
  lookOff.open(); base.open();
  assert.equal(serialize(lookOff.panel), normBaseCopy(serialize(base.panel)), 'look off');
});

test('the candidate is the pinned implementation commit', needsGit, () => {
  const sha = execFileSync('git', ['rev-parse', CANDIDATE_COMMIT + '^{commit}'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  assert.equal(sha, CANDIDATE_COMMIT);
});

// Native focus traversal, hit testing and the CSS cascade need a layout engine, not FakeNode.
// Headless Firefox (Gecko) speaks over a dynamic Marionette port with a disposable profile and no application server.
test('isolated browser: native Tab and arrows, pointer reveal, full label, solid surface and zero off mutations', needsGit, async t => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'w16-layout-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  const run = expression => gecko.eval(expression);
  const key = async name => gecko.pressKey(name);
  const snippet = src => ['agendaSwitcherEmptyState', 'renderAgendaSwitcherPanel'].map(n => extractFn(src, n)).join('\n') + '\n' + (extractBlock(src) || '');
  await gecko.exec(`var ENTRIES=${JSON.stringify(ENTRIES)}, TRASHED=${JSON.stringify(TRASHED)};
    var assert={ok(x){if(!x) throw Error('missing fixture function')}};
    var compileFunction=(body,params)=>new Function(...params,body);
    ${extractBlock} ${extractFn} ${makeHarness} ${normBaseCopy}
    var build=(src,cap)=>makeHarness(src,{doc:document,windowStub:window,cap});
    var css=document.createElement('style'); css.textContent=${JSON.stringify(CAND_CSS)}; document.head.append(css);
    var base=build(${JSON.stringify(snippet(BASE_JS))},false); base.open(); var baseline=normBaseCopy(base.panel.outerHTML); base.panel.remove();
    var h=build(${JSON.stringify(snippet(CAND_JS))},false); h.open();
    var panel=h.panel, q=s=>panel.querySelector(s), root=document.documentElement;
    var mo=new MutationObserver(()=>{}); mo.observe(root,{attributes:true,childList:true,subtree:true,characterData:true});
    h.field({capabilities:{}});h.sync();h.decorate(panel); var changes=mo.takeRecords().length; mo.disconnect();`);
  assert.deepEqual(await run('[baseline===panel.outerHTML,changes]'), [true, 0]);
  await gecko.exec(`root.classList.add('egd-design-virtual','egd-ambient-desk-chrome');root.dataset.egdAmbientChrome='on';root.dataset.egdMotion='reduce';
    h.field({capabilities:{boardSwitcherCalm:true}});
    var row=q('.egd-agenda-switch-row'), acts=row.querySelector('.egd-agenda-switch-row-actions');
    var ctl='button:not([tabindex="-1"]), input, [tabindex="0"]', all=()=>Array.from(panel.querySelectorAll(ctl));
    var cssOf=n=>getComputedStyle(n), focused=()=>all().indexOf(document.activeElement);
    var show=n=>{for(let p=n;p&&p!==panel;p=p.parentElement)if(cssOf(p).opacity==='0')return false;return n.getClientRects().length>0};`);
  assert.equal(await run('all().filter(show).length'), ENTRIES.length + 3);
  assert.match(await run('cssOf(panel).backgroundColor'), /^rgb\(\d+, \d+, \d+\)$/);
  assert.deepEqual(await run('[cssOf(acts).opacity,cssOf(acts).transitionDuration,cssOf(panel).backdropFilter]'), ['0', '0s', 'none']);
  for (const system of ['light', 'dark']) {
    await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: system }]);
    for (const setting of [null, 'light', 'dark']) {
      await gecko.exec(setting ? 'root.dataset.egdTheme=' + JSON.stringify(setting) : 'delete root.dataset.egdTheme');
      const [ink, surface] = await run('[cssOf(panel).color, cssOf(panel).backgroundColor]');
      const expected = (setting || system) === 'dark' ? 'dark' : 'light';
      const tokens = await run("['--egd-on-surface','--egd-surface-elevated'].map(key=>cssOf(root).getPropertyValue(key).trim())");
      assert.deepEqual([ink, surface].map(parseColor), tokens.map(parseColor), expected + ' popup follows the selected palette');
      assert.equal(parseColor(surface).a, 1);
      assert.ok(contrastRatio(parseColor(ink), parseColor(surface)) >= 4.5, expected + ' rendered contrast');
    }
  }
  await gecko.exec('delete root.dataset.egdTheme');
  await gecko.setEmulatedMedia([]);
  const [x,y] = await run('(()=>{const r=row.getBoundingClientRect();return [r.left+5,r.top+r.height/2]})()');
  await gecko.mouseMove(x, y);
  assert.equal(await run('cssOf(acts).opacity'), '1');
  await gecko.mouseMove(0, 0);
  assert.equal(await run('h.focusOpened(panel,{detail:0});document.activeElement===q(".egd-agenda-switch-search-input")'), true);
  await gecko.exec('all()[0].focus()'); await key('Tab'); assert.equal(await run('focused()'), 1);
  await key('Enter'); assert.equal(await run('!!q("#egd-switcher-calm-drawer")'), true);
  const total = await run('all().length');
  for (let i=2;i<total;i++) { await key('Tab'); assert.equal(await run('focused()'), i, `Tab to control ${i}`); }
  assert.equal(await run(`q('[data-testid="desk-fast-arrange"]').scrollWidth <= q('[data-testid="desk-fast-arrange"]').clientWidth`), true);
  await gecko.exec('all()[0].focus()');
  for (let i=1;i<=total;i++) { await key('ArrowDown'); assert.equal(await run('focused()'), i%total, `Arrow to control ${i}`); }
  await gecko.exec('var newRow=q(".egd-agenda-switch-row"), openBtn=newRow.querySelector(".egd-switcher-calm-row-open");openBtn.focus()'); assert.deepEqual(await run('[cssOf(newRow.querySelector(".egd-agenda-switch-row-actions")).opacity,cssOf(openBtn).outlineStyle]'),['1','solid']);
  await key('ArrowRight'); assert.equal(await run('document.activeElement.dataset.action'), 'rename');
  await key('ArrowLeft'); assert.equal(await run('document.activeElement===openBtn'), true);
});

test('the overflow label does not promise a save on every Desk', () => {
  assert.match(CAND_JS, /moreAria: '보드 목록 더보기',/);
  const chooser = CAND_JS.match(/  function showBoardScopeChooser\(\) \{[^]*?\n  \}\n/)?.[0];
  assert.doesNotMatch(chooser, /joint-form|jointUI/);
});
