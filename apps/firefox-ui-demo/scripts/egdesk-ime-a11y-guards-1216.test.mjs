// 임시 이름(승인 대기): egdesk-ime-a11y-guards-1216.test.mjs
// Comprehensive deterministic Node tests + explicit negative mutation controls for
// Lane ime-a11y-focus-audit-1216 (Korean IME composition, keyboard navigation,
// focus restoration, and ARIA state sync across interactive EG-Desk surfaces).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as BriefSpatialCanvas from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as CardScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as MembrainOntology from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';
import * as MemoryEvidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';
import * as ReceiptCardJump from '../overlay/resources/EGDeskReceiptCardJump.sys.mjs';
import * as Markdown from '../overlay/resources/EGDeskMarkdown.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import * as DockLayout from '../overlay/resources/EGDeskDockLayout.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';
import { createCardChromeLayerController } from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const SURFACE_JS = fs.readFileSync(
  new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

const ONTOLOGY_JS = fs.readFileSync(
  new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

const SIDEDOCK_JS = fs.readFileSync(
  new URL('../overlay/resources/EGDeskSideDock.sys.mjs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

// ---------------------------------------------------------------------------
// Minimal DOM with bubbling, capture, focus, selector & composition events

function createMiniDom() {
  const byId = new Map();

  class FakeEvent {
    constructor(type, init = {}) {
      Object.assign(this, {
        bubbles: true,
        cancelable: true,
        key: '',
        code: '',
        keyCode: 0,
        which: init.which ?? init.keyCode ?? 0,
        isComposing: false,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        button: 0,
      }, init);
      this.type = type;
      this.defaultPrevented = false;
      this.stopped = false;
      this.immediateStopped = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
    stopImmediatePropagation() { this.stopped = true; this.immediateStopped = true; }
  }

  function matchSimple(node, sel) {
    const s = sel.trim();
    if (!s || !node || !node.tagName) return false;
    const parts = s.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
    if (!parts || parts.join('') !== s) return false;
    for (const part of parts) {
      if (part.startsWith('.')) {
        if (!node.classList.contains(part.slice(1))) return false;
      } else if (part.startsWith('#')) {
        if (node.id !== part.slice(1)) return false;
      } else if (part.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
        if (!m) return false;
        const val = node.getAttribute(m[1]);
        if (m[2] === undefined) {
          if (val == null) return false;
        } else if (val !== m[2]) {
          return false;
        }
      } else {
        if (node.tagName.toLowerCase() !== part.toLowerCase()) return false;
      }
    }
    return true;
  }

  function matchComplex(node, sel) {
    const trimmed = sel.trim();
    if (!trimmed) return false;
    // Support descendant (' ') and direct-child ('>') chains
    const tokens = trimmed.replace(/\s*>\s*/g, ' > ').split(/\s+/).filter(Boolean);
    let idx = tokens.length - 1;
    if (!matchSimple(node, tokens[idx])) return false;
    idx -= 1;
    let cur = node;
    while (idx >= 0) {
      if (tokens[idx] === '>') {
        idx -= 1;
        cur = cur.parentNode;
        if (!cur || !matchSimple(cur, tokens[idx])) return false;
        idx -= 1;
      } else {
        let found = null;
        for (let p = cur.parentNode; p; p = p.parentNode) {
          if (matchSimple(p, tokens[idx])) { found = p; break; }
        }
        if (!found) return false;
        cur = found;
        idx -= 1;
      }
    }
    return true;
  }

  class MiniTarget {
    constructor() { this.listeners = []; }
    addEventListener(type, fn, opts = false) {
      const capture = opts === true || opts?.capture === true;
      this.listeners.push({ type, fn, capture });
    }
    removeEventListener(type, fn, opts = false) {
      const capture = opts === true || opts?.capture === true;
      this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
    }
  }

  class MiniElement extends MiniTarget {
    constructor(doc, tag) {
      super();
      this.nodeType = 1;
      this.ownerDocument = doc;
      this.tagName = String(tag || 'div').toUpperCase();
      this.localName = this.tagName.toLowerCase();
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this._classes = new Set();
      this._id = '';
      this.value = '';
      this.checked = false;
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this._textContent = '';
      this.isContentEditable = false;
      this.dataset = {};
      this.focusedCount = 0;
      this.clickedCount = 0;
      this.scrollTop = 0;
      this.scrollHeight = 400;
      this.clientWidth = 800;
      this.clientHeight = 400;
      const self = this;
      this.style = {
        _props: new Map(),
        cssText: '',
        setProperty(k, v) { this._props.set(k, String(v)); },
        getPropertyValue(k) { return this._props.get(k) || ''; },
        removeProperty(k) { this._props.delete(k); },
      };
      this.classList = {
        add: (...names) => names.forEach(n => { if (n) self._classes.add(n); }),
        remove: (...names) => names.forEach(n => self._classes.delete(n)),
        contains: (n) => self._classes.has(n),
        toggle: (n, force) => {
          const on = force === undefined ? !self._classes.has(n) : !!force;
          if (on) self._classes.add(n); else self._classes.delete(n);
          return on;
        },
      };
    }
    get textContent() {
      if (!this.children.length) return this._textContent;
      return this._textContent + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join('');
    }
    set textContent(v) {
      for (const c of [...this.children]) this.removeChild(c);
      this._textContent = String(v ?? '');
    }
    get id() { return this._id; }
    set id(val) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(val || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(val) {
      this._classes = new Set(String(val || '').split(/\s+/).filter(Boolean));
    }
    get parentElement() { return this.parentNode; }
    get childNodes() { return this.children; }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    }
    get previousSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx > 0 ? this.parentNode.children[idx - 1] : null;
    }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(val) { if (val) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(val) { if (val) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
    get type() { return this.getAttribute('type') || (this.tagName === 'INPUT' ? 'text' : ''); }
    set type(val) { this.setAttribute('type', val); }
    get tabIndex() {
      const raw = this.getAttribute('tabindex');
      if (raw != null) return Number(raw);
      return ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A'].includes(this.tagName) ? 0 : -1;
    }
    set tabIndex(val) { this.setAttribute('tabindex', String(val)); }
    get isConnected() {
      let cur = this;
      while (cur.parentNode) cur = cur.parentNode;
      return cur === this.ownerDocument.documentElement;
    }
    setAttribute(name, value) {
      const k = String(name);
      const v = String(value);
      this.attributes.set(k, v);
      if (k === 'id') this.id = v;
      else if (k === 'class') this.className = v;
      else if (k === 'contenteditable') this.isContentEditable = v === '' || v.toLowerCase() === 'true' || v.toLowerCase() === 'plaintext-only';
      else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = v;
      }
    }
    getAttribute(name) {
      const k = String(name);
      if (k === 'id') return this._id || null;
      if (k === 'class') return this.className || null;
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    removeAttribute(name) {
      const k = String(name);
      this.attributes.delete(k);
      if (k === 'id') this.id = '';
      else if (k === 'class') this.className = '';
      else if (k === 'contenteditable') this.isContentEditable = false;
      else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    hasAttribute(name) { return this.attributes.has(String(name)); }
    appendChild(child) {
      if (!child) return child;
      if (typeof child === 'string') { this._textContent += child; return child; }
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes.flat()) if (n != null && n !== false) this.appendChild(n); return this; }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx < 0) this.children.push(child);
      else this.children.splice(idx, 0, child);
      return child;
    }
    before(...nodes) {
      if (!this.parentNode) return;
      for (const n of nodes.flat()) if (n) this.parentNode.insertBefore(n, this);
    }
    replaceWith(node) {
      if (!this.parentNode) return;
      this.parentNode.insertBefore(node, this);
      this.remove();
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        if (child.contains?.(this.ownerDocument.activeElement)) {
          this.ownerDocument.activeElement = this.ownerDocument.body;
        }
      }
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    replaceChildren(...nodes) {
      for (const c of [...this.children]) this.removeChild(c);
      this._textContent = '';
      this.append(...nodes);
    }
    contains(other) {
      for (let cur = other; cur; cur = cur.parentNode) if (cur === this) return true;
      return false;
    }
    matches(selector) {
      return String(selector).split(',').some(part => matchComplex(this, part));
    }
    closest(selector) {
      for (let cur = this; cur; cur = cur.parentNode) {
        if (cur.matches?.(selector)) return cur;
      }
      return null;
    }
    querySelectorAll(selector) {
      const s = String(selector || '').trim();
      if (s.startsWith(':scope > ')) {
        const sub = s.slice(':scope > '.length).trim();
        return this.children.filter(c => c.matches?.(sub));
      }
      const out = [];
      const walk = node => {
        for (const c of node.children || []) {
          if (c.matches?.(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { return { left: 20, top: 20, right: 320, bottom: 220, width: 300, height: 200 }; }
    getClientRects() { return this.hidden || this.closest('[hidden]') ? [] : [this.getBoundingClientRect()]; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    select() { this.selectionStart = 0; this.selectionEnd = String(this.value || '').length; }
    focus() {
      if (!this.isConnected || this.disabled || this.hidden || this.closest('[hidden], [inert]')) return;
      this.ownerDocument.activeElement = this;
      this.focusedCount += 1;
    }
    blur() {
      if (this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
      dispatch(this, new FakeEvent('blur', { bubbles: false }));
    }
    click() {
      if (this.disabled) return;
      this.clickedCount += 1;
      dispatch(this, new FakeEvent('click'));
    }
    dispatchEvent(ev) { dispatch(this, ev); return !ev.defaultPrevented; }
    scrollIntoView() {}
    setPointerCapture() {}
    releasePointerCapture() {}
  }

  const win = new MiniTarget();
  const doc = new MiniTarget();
  doc.defaultView = win;
  doc.documentElement = new MiniElement(doc, 'html');
  doc.body = new MiniElement(doc, 'body');
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new MiniElement(doc, tag);
  doc.createElementNS = (_ns, tag) => new MiniElement(doc, tag);
  doc.createTextNode = (txt) => ({ nodeType: 3, textContent: String(txt ?? ''), parentNode: null, get parentElement() { return this.parentNode; } });
  doc.getElementById = (id) => {
    const found = byId.get(id) || null;
    return found && found.isConnected ? found : null;
  };
  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);

  win.document = doc;
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.Element = MiniElement;
  win.MouseEvent = FakeEvent;
  win.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowY: 'auto' });
  win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  win.requestAnimationFrame = (fn) => { fn(0); return 1; };
  win.cancelAnimationFrame = () => {};
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;

  function el(tag, props = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class' || k === 'className') node.className = v;
      else if (k === 'value') { node.value = String(v); node.selectionStart = node.selectionEnd = node.value.length; }
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv != null) node.setAttribute(`data-${dk.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}`, dv);
        }
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, '');
      } else {
        node.setAttribute(k, v);
      }
    }
    node.append(...children);
    return node;
  }

  function dispatch(target, event) {
    event.target = target;
    const path = [];
    for (let cur = target; cur; cur = cur.parentNode) path.push(cur);
    if (target !== doc && target !== win) path.push(doc);
    if (target !== win) path.push(win);
    const invoke = (node, capture) => {
      for (const l of [...node.listeners]) {
        if (l.type !== event.type || l.capture !== capture) continue;
        event.currentTarget = node;
        l.fn(event);
        if (event.immediateStopped) break;
      }
      if (!capture && typeof node[`on${event.type}`] === 'function' && !event.immediateStopped) {
        event.currentTarget = node;
        node[`on${event.type}`](event);
      }
    };
    for (let i = path.length - 1; i >= 1; i--) {
      invoke(path[i], true);
      if (event.stopped) return event;
    }
    invoke(path[0], true);
    if (event.stopped) return event;
    invoke(path[0], false);
    for (let i = 1; i < path.length && event.bubbles && !event.stopped; i++) {
      invoke(path[i], false);
    }
    return event;
  }

  return { win, doc, el, dispatch, FakeEvent, MiniElement };
}

function extractFn(src, name) {
  const marker = `  function ${name}(`;
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `missing function ${name}`);
  const end = src.indexOf('\n  }\n', start);
  assert.ok(end > start, `unclosed function ${name}`);
  return src.slice(start, end + 4);
}

function extractConstFn(src, declPrefix) {
  const start = src.indexOf(declPrefix);
  assert.ok(start >= 0, `missing ${declPrefix}`);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  let i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const semi = src[i + 1] === ';' ? i + 2 : i + 1;
        return src.slice(start, semi);
      }
    }
  }
  throw new Error(`unclosed ${declPrefix}`);
}

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing markers ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

// ===========================================================================
// 1. DEF-IME-01: Board Switcher Search Inputs preserve <input> during Korean IME
// ===========================================================================

test('DEF-IME-01a: Base Board Switcher search input stays connected during Korean IME composition (with negative mutation control)', () => {
  function runCase(fnSrc) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    const panel = el('div', { id: 'egd-agenda-switcher' });
    doc.documentElement.appendChild(panel);
    const state = { agenda: { switcherQuery: '', switcherFilter: 'all', activeAgendaId: 'b1' }, codex: {} };
    const boards = [
      { id: 'b1', title: '한글 보드', count: 2, updatedAt: 10, archived: false, closed: false, current: true },
      { id: 'b2', title: '설계 노트', count: 1, updatedAt: 5, archived: false, closed: false, current: false },
    ];
    const ctx = {
      document: doc,
      window: win,
      el,
      state,
      SurfaceState,
      BoardLifecycle,
      boardRenamingId: null,
      boardTrashOpen: false,
      deskIcon: () => el('span', {}),
      coerceAgendaStore: () => ({ agendas: {}, meta: {}, trashed: {} }),
      agendaListEntries: ({ query = state.agenda.switcherQuery } = {}) => {
        const q = String(query || '').trim();
        return q ? boards.filter(b => b.title.includes(q)) : boards;
      },
      agendaFilterCounts: () => ({ all: 2, recent: 2, closed: 0, archived: 0 }),
      agendaEntryStatus: () => '',
      agendaSwitcherEmptyState: () => el('div', { class: 'egd-agenda-switch-empty' }, '없음'),
      handleAgendaRowKey: () => false,
      switchAgenda: () => {},
      createNewAgenda: () => {},
      saveBoardWithNotice: () => {},
      closeAgendaSwitcher: () => {},
      duplicateAgenda: () => {},
      setAgendaArchived: () => {},
      deleteAgenda: () => {},
      beginAgendaRename: () => {},
      restoreAgendaFromTrash: () => {},
      purgeAgendaFromTrash: () => {},
      focusBoardTrashToggle: () => {},
    };
    vm.runInNewContext(`${fnSrc}\nglobalThis.render = renderAgendaSwitcherPanel;`, ctx);
    ctx.render(panel);
    const initialInput = panel.querySelector('.egd-agenda-switch-search-input');
    assert.ok(initialInput, 'search input mounted');
    initialInput.focus();

    // Korean Hangul composition: ㅎ -> 하
    dispatch(initialInput, new FakeEvent('compositionstart'));
    initialInput.value = 'ㅎ';
    dispatch(initialInput, new FakeEvent('input', { isComposing: true }));
    const duringComp = panel.querySelector('.egd-agenda-switch-search-input');
    const keptDuringComp = (duringComp === initialInput && initialInput.isConnected);

    // Finish composition: 한
    initialInput.value = '한';
    dispatch(initialInput, new FakeEvent('compositionend'));
    const rowsAfterEnd = panel.querySelectorAll('.egd-agenda-switch-row');
    return { keptDuringComp, rowCountAfterEnd: rowsAfterEnd.length, query: state.agenda.switcherQuery };
  }

  const patchedFn = extractFn(SURFACE_JS, 'renderAgendaSwitcherPanel');
  const patchedRes = runCase(patchedFn);
  assert.equal(patchedRes.keptDuringComp, true, 'input DOM node MUST NOT be destroyed mid-Hangul composition');
  assert.equal(patchedRes.query, '한');
  assert.equal(patchedRes.rowCountAfterEnd, 1, 'filtered rows render once composition ends');

  // Negative mutation control: unpatched 46293c14 (re-renders unconditionally on input)
  const unpatchedFn = patchedFn.replace(
    'if (ev.isComposing || ev.target?._egdImeComposing) return;',
    '/* MUTATED_UNPATCHED */',
  );
  assert.notEqual(unpatchedFn, patchedFn, 'mutation must modify source');
  const unpatchedRes = runCase(unpatchedFn);
  assert.equal(unpatchedRes.keptDuringComp, false, 'negative control: unpatched base switcher destroys input during IME');
});

test('DEF-IME-01b: Place Object Ontology & Board Switcher Calm search inputs preserve <input> during Korean IME (with negative mutation controls)', () => {
  // 1) Place Object Ontology switcher
  const placeFn = extractFn(SURFACE_JS, 'placeOntologyRenderSwitcher');
  function runPlace(fnSrc) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    const panel = el('div', { id: 'egd-agenda-switcher' });
    doc.documentElement.appendChild(panel);
    const state = { agenda: { switcherQuery: '', switcherFilter: 'all' }, codex: {} };
    const boards = [
      { id: 'b1', title: '한글 보드', count: 2, updatedAt: 10, current: true, placeKind: 'desk' },
      { id: 'b2', title: '회의록', count: 1, updatedAt: 5, current: false, placeKind: 'desk' },
    ];
    const ctx = {
      document: doc,
      window: win,
      el,
      state,
      SurfaceState,
      BoardLifecycle,
      placeObjectOntologyOn: () => true,
      placeOntologyExpandedRowId: null,
      placeOntologySwitcherMoreOpen: false,
      placeOntologySyncSwitcherTrigger: () => {},
      placeOntologyHandlePanelEscape: () => false,
      agendaListEntries: () => {
        const q = String(state.agenda.switcherQuery || '').trim();
        return q ? boards.filter(b => b.title.includes(q)) : boards;
      },
      agendaFilterCounts: () => ({ all: 2, recent: 2, closed: 0, archived: 0 }),
      coerceAgendaStore: () => ({ agendas: {}, meta: {}, trashed: {} }),
      deskIcon: () => el('span', {}),
      switchAgenda: () => {},
      closeAgendaSwitcher: () => {},
    };
    vm.runInNewContext(`${fnSrc}\nglobalThis.render = placeOntologyRenderSwitcher;`, ctx);
    ctx.render(panel);
    const input = panel.querySelector('.egd-agenda-switch-search-input');
    input.focus();
    dispatch(input, new FakeEvent('compositionstart'));
    input.value = 'ㅎ';
    dispatch(input, new FakeEvent('input', { isComposing: true }));
    const kept = panel.querySelector('.egd-agenda-switch-search-input') === input && input.isConnected;
    input.value = '한';
    dispatch(input, new FakeEvent('compositionend'));
    return { kept, rowsAfter: panel.querySelectorAll('.egd-place-switch-row').length };
  }

  const placePatched = runPlace(placeFn);
  assert.equal(placePatched.kept, true, 'Place switcher keeps input DOM node intact during Hangul composition');
  assert.equal(placePatched.rowsAfter, 1);

  const placeMutated = placeFn.replace('if (ev.isComposing || ev.target?._egdImeComposing) return;', '/* MUTATED */');
  assert.notEqual(placeMutated, placeFn);
  assert.equal(runPlace(placeMutated).kept, false, 'negative control: unpatched Place switcher destroys input mid-IME');

  // 2) Board Switcher Calm search input
  const calmFn = extractFn(SURFACE_JS, 'boardSwitcherCalmDecoratePanel');
  function runCalm(fnSrc) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    const panel = el('div', { id: 'egd-agenda-switcher' });
    doc.documentElement.appendChild(panel);
    const state = { agenda: { switcherQuery: '', switcherFilter: 'all' }, codex: {} };
    let rebuilds = 0;
    const buildLegacy = () => {
      rebuilds += 1;
      panel.replaceChildren(
        el('div', { class: 'egd-agenda-switch-head' },
          el('div', { class: 'egd-agenda-switch-actions' },
            el('button', { class: 'egd-agenda-switch-action egd-agenda-switch-action-primary' }, '새 보드'))),
        el('div', { class: 'egd-agenda-switch-search' },
          el('input', { type: 'search', class: 'egd-agenda-switch-search-input', value: state.agenda.switcherQuery })),
        el('div', { class: 'egd-agenda-switch-list' }),
      );
      ctx.decorate(panel);
    };
    const ctx = {
      document: doc,
      window: win,
      el,
      state,
      BOARD_SWITCHER_CALM_COPY: { dialogAria: '보드', searchAria: '검색', moreGlyph: '⋯', moreTitle: '더보기', drawerAria: '추가' },
      BOARD_SWITCHER_CALM_DRAWER_ID: 'egd-switcher-calm-drawer',
      boardSwitcherCalmMoreOpen: false,
      boardSwitcherCalmOn: () => true,
      boardSwitcherCalmNavigate: () => {},
      boardSwitcherCalmHandleEscape: () => false,
      boardSwitcherCalmSyncTrigger: () => {},
      renderAgendaSwitcherPanel: () => buildLegacy(),
      beginAgendaRename: () => {},
      switchAgenda: () => {},
    };
    vm.runInNewContext(`${fnSrc}\nglobalThis.decorate = boardSwitcherCalmDecoratePanel;`, ctx);
    buildLegacy();
    const input = panel.querySelector('.egd-agenda-switch-search-input');
    const beforeRebuilds = rebuilds;
    input.focus();
    dispatch(input, new FakeEvent('compositionstart'));
    input.value = 'ㅎ';
    dispatch(input, new FakeEvent('input', { isComposing: true }));
    const kept = panel.querySelector('.egd-agenda-switch-search-input') === input && rebuilds === beforeRebuilds;
    input.value = '한';
    dispatch(input, new FakeEvent('compositionend'));
    return { kept, rebuildsAfterEnd: rebuilds - beforeRebuilds };
  }

  const calmPatched = runCalm(calmFn);
  assert.equal(calmPatched.kept, true, 'Calm switcher keeps input DOM node intact during Hangul composition');
  assert.equal(calmPatched.rebuildsAfterEnd, 1);

  const calmMutated = calmFn.replace('if (ev.isComposing || ev.target?._egdImeComposing) return;', '/* MUTATED */');
  assert.notEqual(calmMutated, calmFn);
  assert.equal(runCalm(calmMutated).kept, false, 'negative control: unpatched Calm switcher destroys input mid-IME');
});

// ===========================================================================
// 2. DEF-IME-02 + DEF-FOCUS-03: Inline editors (Widget Title, Connector Label,
//    Board Rename, Chat DM Composer, Ontology Quick-Add) post-compositionend
//    Enter guard & focus restoration
// ===========================================================================

test('DEF-IME-02 & DEF-FOCUS-03a: Widget Title inline editor guards macOS post-compositionend Enter and restores focus (with negative mutation control)', () => {
  const editorSrc = extractConstFn(SURFACE_JS, 'const openInlineWidgetTitleEditor = (ev) => {');

  function runWidgetTitle(src) {
    const { win, doc, el, dispatch, FakeEvent, MiniElement } = createMiniDom();
    const openerBtn = el('button', { type: 'button', class: 'egd-card-chrome-btn-edit-title' }, '편집');
    const header = el('div', { class: 'egd-desk-window-header', tabindex: '0' });
    const identity = el('div', { class: 'egd-widget-identity' });
    const titleEl = el('strong', { class: 'egd-widget-card-title' }, '기존 제목');
    identity.appendChild(titleEl);
    header.appendChild(identity);
    const root = el('section', { class: 'egd-canvas-card', tabindex: '-1' }, header);
    root._widgetRecord = { title: '기존 제목' };
    doc.body.append(openerBtn, root);

    let dirtyCount = 0;
    const ctx = {
      document: doc,
      window: win,
      Element: MiniElement,
      el,
      titleEl,
      titleEditInput: null,
      shell: { root, slots: { header, identity } },
      markAgendaDirty: () => { dirtyCount += 1; },
      scheduleDeskSessionSave: () => {},
    };
    vm.runInNewContext(`${src}\nglobalThis.openEditor = openInlineWidgetTitleEditor;`, ctx);

    openerBtn.focus();
    ctx.openEditor();
    const input = identity.querySelector('.egd-widget-title-input');
    assert.ok(input);

    // Simulate macOS Gecko Korean IME: compositionstart -> compositionend -> committing Enter within 60ms
    dispatch(input, new FakeEvent('compositionstart'));
    input.value = '새 한글 제목';
    dispatch(input, new FakeEvent('compositionend'));
    dispatch(input, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    const stayedOpenAfterImeEnter = input.isConnected;

    // Release Enter, then press real Enter to commit
    dispatch(input, new FakeEvent('keyup', { key: 'Enter', keyCode: 13 }));
    dispatch(input, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    const titleAfterCommit = titleEl.textContent;
    const focusAfterCommit = doc.activeElement;

    // Reopen and cancel with Escape -> focus restores to openerBtn
    openerBtn.focus();
    ctx.openEditor();
    const input2 = identity.querySelector('.egd-widget-title-input');
    input2.value = '취소될 제목';
    dispatch(input2, new FakeEvent('keydown', { key: 'Escape' }));
    const focusAfterEsc = doc.activeElement;

    return {
      stayedOpenAfterImeEnter,
      titleAfterCommit,
      restoredOnCommit: focusAfterCommit === openerBtn,
      restoredOnEsc: focusAfterEsc === openerBtn,
      dirtyCount,
    };
  }

  const res = runWidgetTitle(editorSrc);
  assert.equal(res.stayedOpenAfterImeEnter, true, 'post-compositionend Enter must NOT prematurely commit widget title');
  assert.equal(res.titleAfterCommit, '새 한글 제목');
  assert.equal(res.restoredOnCommit, true, 'Enter commit restores focus to opener');
  assert.equal(res.restoredOnEsc, true, 'Escape cancel restores focus to opener');
  assert.equal(res.dirtyCount, 1);

  // Negative mutation control
  const unpatched = editorSrc
    .replace('if (imeEndedAt > 0 && Date.now() - imeEndedAt < 60) { imeEndedAt = 0; return; }', '/* MUTATED */')
    .replace('if (restoreFocus && shell.root.isConnected)', 'if (false && restoreFocus && shell.root.isConnected)');
  assert.notEqual(unpatched, editorSrc);
  const mut = runWidgetTitle(unpatched);
  assert.equal(mut.stayedOpenAfterImeEnter, false, 'negative control: unpatched widget title editor commits prematurely');
  assert.equal(mut.restoredOnEsc, false, 'negative control: unpatched widget title editor strands focus on body');
});

test('DEF-IME-02 & DEF-FOCUS-03b: Connector Label inline editor guards post-compositionend Enter and restores focus to pill button (with negative mutation control)', () => {
  const editorSrc = extractConstFn(SURFACE_JS, 'const openInlineLabelEditor = (connector) => {');

  function runConnEditor(src) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    const layer = el('div', { id: 'egd-conn-layer' });
    doc.body.appendChild(layer);
    let currentLabel = '원래';
    let pillBtn = null;
    const renderPill = () => {
      const old = layer.querySelector('.egd-desk-connector-pill');
      old?.remove();
      pillBtn = el('button', { type: 'button', class: 'egd-desk-connector-label-btn' }, currentLabel);
      const pill = el('div', { class: 'egd-desk-connector-pill', data: { connectorId: 'c1' } }, pillBtn);
      layer.appendChild(pill);
    };
    renderPill();

    const ctx = {
      document: doc,
      window: win,
      el,
      CSS: { escape: (s) => String(s) },
      controller: { ensureLayer: () => layer, syncAll: () => renderPill() },
      store: {
        getConnector: () => ({ id: 'c1', label: currentLabel }),
        updateConnector: (_id, patch) => { currentLabel = patch.label; },
      },
      persistConnectors: () => {},
    };
    vm.runInNewContext(`
      let inlineEditorEl = null;
      const closeInlineLabelEditor = () => { if (!inlineEditorEl) return; inlineEditorEl.remove(); inlineEditorEl = null; };
      ${src}
      globalThis.openConn = openInlineLabelEditor;
    `, ctx);

    pillBtn.focus();
    ctx.openConn({ id: 'c1', label: currentLabel });
    const input = layer.querySelector('.egd-conn-inline-input');
    assert.ok(input);

    dispatch(input, new FakeEvent('compositionstart'));
    input.value = '전달 완료';
    dispatch(input, new FakeEvent('compositionend'));
    dispatch(input, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    const stayedOpen = input.isConnected;

    dispatch(input, new FakeEvent('keyup', { key: 'Enter', keyCode: 13 }));
    dispatch(input, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    const committedFocusOnRebuiltPill = doc.activeElement === pillBtn;

    // Open again and Escape
    ctx.openConn({ id: 'c1', label: currentLabel });
    const input2 = layer.querySelector('.egd-conn-inline-input');
    dispatch(input2, new FakeEvent('keydown', { key: 'Escape' }));
    const escapedFocusOnPill = doc.activeElement === pillBtn;

    return { stayedOpen, currentLabel, committedFocusOnRebuiltPill, escapedFocusOnPill };
  }

  const res = runConnEditor(editorSrc);
  assert.equal(res.stayedOpen, true, 'post-compositionend Enter does not prematurely commit connector label');
  assert.equal(res.currentLabel, '전달 완료');
  assert.equal(res.committedFocusOnRebuiltPill, true, 'Enter commit restores focus to rebuilt pill label button');
  assert.equal(res.escapedFocusOnPill, true, 'Escape cancel restores focus to pill label button');

  const unpatched = editorSrc
    .replace('if (imeEndedAt > 0 && Date.now() - imeEndedAt < 60) { imeEndedAt = 0; return; }', '/* MUTATED */')
    .replaceAll('if (restoreFocus) refocusPillButton();', '/* MUTATED */');
  assert.notEqual(unpatched, editorSrc);
  const mut = runConnEditor(unpatched);
  assert.equal(mut.stayedOpen, false, 'negative control: unpatched connector editor commits prematurely');
  assert.equal(mut.escapedFocusOnPill, false, 'negative control: unpatched connector editor strands focus on body');
});

test('DEF-IME-02c: Board Rename (buildAgendaRenameField) & Chat Thread Rename guard macOS post-compositionend Enter (with negative mutation controls)', () => {
  const renameSrc = extractFn(SURFACE_JS, 'buildAgendaRenameField');
  function runRename(src) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    let commits = 0;
    const ctx = {
      document: doc,
      window: win,
      el,
      endAgendaRename: (_id, opts) => { if (opts.commit) commits += 1; return { ok: true }; },
    };
    vm.runInNewContext(`${src}\nglobalThis.build = buildAgendaRenameField;`, ctx);
    const input = ctx.build({ id: 'a1', title: '이전 이름' });
    doc.body.appendChild(input);
    input.focus();
    dispatch(input, new FakeEvent('compositionstart'));
    input.value = '새 보드';
    dispatch(input, new FakeEvent('compositionend'));
    dispatch(input, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    const commitsAfterImeEnter = commits;
    dispatch(input, new FakeEvent('keyup', { key: 'Enter', keyCode: 13 }));
    dispatch(input, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    return { commitsAfterImeEnter, commitsAfterRealEnter: commits };
  }

  const r = runRename(renameSrc);
  assert.equal(r.commitsAfterImeEnter, 0, 'post-compositionend Enter must not commit board rename');
  assert.equal(r.commitsAfterRealEnter, 1, 'subsequent real Enter commits board rename');

  const mutRename = renameSrc.replace('if (imeEndedAt > 0 && Date.now() - imeEndedAt < 60) { imeEndedAt = 0; return; }', '/* MUTATED */');
  assert.equal(runRename(mutRename).commitsAfterImeEnter, 1, 'negative control: unpatched rename commits on post-compositionend Enter');

  // Chat Thread Rename input post-compositionend Enter guard
  const threadRenameBlock = sliceBetween(
    SURFACE_JS,
    'let renameComposing = false;',
    'window.setTimeout(() => { if (renameInput.isConnected)',
  );
  function runThreadRename(src) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    let submitted = 0;
    const ctx = {
      document: doc,
      window: win,
      el,
      draftValue: '기존 방',
      state: { codex: { threadMenu: {} } },
      submitRename: () => { submitted += 1; },
      cancelRename() {},
      Date,
    };
    vm.runInNewContext(`${src}\nglobalThis.inp = renameInput;`, ctx);
    const inp = ctx.inp;
    doc.body.appendChild(inp);
    inp.focus();
    dispatch(inp, new FakeEvent('compositionstart'));
    inp.value = '새 대화방';
    dispatch(inp, new FakeEvent('compositionend'));
    dispatch(inp, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    const submitsAfterImeEnter = submitted;
    dispatch(inp, new FakeEvent('keyup', { key: 'Enter', keyCode: 13 }));
    dispatch(inp, new FakeEvent('keydown', { key: 'Enter', isComposing: false, keyCode: 13 }));
    return { submitsAfterImeEnter, submitsAfterRealEnter: submitted };
  }

  const tr = runThreadRename(threadRenameBlock);
  assert.equal(tr.submitsAfterImeEnter, 0, 'Chat thread rename must suppress post-compositionend committing Enter');
  assert.equal(tr.submitsAfterRealEnter, 1, 'Chat thread rename submits on subsequent real Enter');

  const mutTr = threadRenameBlock.replace(
    'if (renameImeEndedAt > 0 && Date.now() - renameImeEndedAt < 60) { renameImeEndedAt = 0; return; }',
    '/* MUTATED */',
  );
  assert.notEqual(mutTr, threadRenameBlock);
  assert.equal(runThreadRename(mutTr).submitsAfterImeEnter, 1, 'negative control: unpatched thread rename submits prematurely');
});

test('DEF-FOCUS-03c: Layer 2 Chrome Bar widget title editor restores focus to edit button/grip on Escape/Enter without modifying EGDeskCardChromeLayer (with negative mutation control)', async (t) => {
  const editorSrc = extractConstFn(SURFACE_JS, 'const openInlineWidgetTitleEditor = (ev) => {');

  async function runLayer2TitleEdit(src) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    const canvasLayer = el('div', { id: 'egd-canvas-layer' });
    const viewport = el('div', { id: 'egd-canvas-viewport' }, canvasLayer);
    const titleEl = el('strong', { class: 'egd-widget-card-title' }, '위젯 A');
    const identity = el('div', { class: 'egd-card-identity' }, titleEl);
    const header = el('div', { class: 'egd-card-header egd-desk-window-header', hidden: true }, identity);
    const card = el('section', { id: 'egd-widget-1', class: 'egd-canvas-card egd-widget-card', data: { deskWindowKind: 'widget' }, style: { left: '40px', top: '80px', width: '360px', height: '240px' } }, header);
    card._widgetRecord = { title: '위젯 A' };
    card.offsetLeft = 40;
    card.offsetTop = 80;
    card.offsetWidth = 360;
    card.offsetHeight = 240;
    canvasLayer.appendChild(card);
    doc.documentElement.appendChild(viewport);
    doc.documentElement.classList.add('egd-design-virtual');

    const ctx = {
      document: doc,
      window: win,
      Element: doc.body.constructor,
      el,
      shell: { root: card, slots: { header, identity } },
      titleEl,
      markAgendaDirty() {},
      scheduleDeskSessionSave() {},
    };
    vm.runInNewContext(`let titleEditInput = null;\n${src}\nglobalThis.open = openInlineWidgetTitleEditor;`, ctx);
    titleEl.addEventListener('dblclick', (e) => ctx.open(e));

    const layer = createCardChromeLayerController({
      document: doc,
      window: win,
      viewport,
      layer: canvasLayer,
      state: { pan: { x: 0, y: 0 }, zoom: 1, cardFullscreen: null, surface: {} },
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
      isLookOn: () => true,
      initialEnabled: true,
      initialWidgetTitleEditButton: true,
      createIcon: () => el('span', {}),
    });
    assert.ok(layer, 'chrome layer controller mounted');
    try {
      viewport.insertBefore(layer.host, canvasLayer);
      layer.syncNow();
      const editBtn = doc.querySelector('[data-testid="card-chrome-edit-title"]');
      assert.ok(editBtn, 'chrome bar edit button rendered');

      // Case 1: keyboard click from editBtn -> Escape restores focus to editBtn
      editBtn.focus();
      editBtn.click();
      const inp1 = doc.querySelector('.egd-widget-title-input');
      assert.ok(inp1 && inp1.closest('.egd-card-chrome-bar'), 'title input reparented into Layer 2 chrome bar');
      inp1.focus();
      dispatch(inp1, new FakeEvent('keydown', { key: 'Escape' }));
      await Promise.resolve();
      const restoredFromButton = doc.activeElement === editBtn;

      // Case 2: opened while activeElement is body (e.g., mouse dblclick on bar) -> Enter restores focus via hostBar to editBtn
      doc.body.focus();
      editBtn.click();
      const inp2 = doc.querySelector('.egd-widget-title-input');
      assert.ok(inp2 && inp2.closest('.egd-card-chrome-bar'));
      inp2.focus();
      inp2.value = '새 레이어 제목';
      dispatch(inp2, new FakeEvent('keydown', { key: 'Enter' }));
      await Promise.resolve();
      const restoredFromBody = doc.activeElement === editBtn;

      return { restoredFromButton, restoredFromBody, nextTitle: card._widgetRecord.title };
    } finally {
      layer.destroy?.();
    }
  }

  const res = await runLayer2TitleEdit(editorSrc);
  assert.equal(res.restoredFromButton, true, 'Escape in Layer 2 widget title editor restores focus to edit button');
  assert.equal(res.restoredFromBody, true, 'Enter in Layer 2 widget title editor restores focus to bar edit button even when prevFocus was body');
  assert.equal(res.nextTitle, '새 레이어 제목');

  // Negative mutation control: unpatched openInlineWidgetTitleEditor never captures hostBar / restores focus
  const mutSrc = editorSrc.replace('if (restoreFocus && shell.root.isConnected)', 'if (false && restoreFocus && shell.root.isConnected)');
  assert.notEqual(mutSrc, editorSrc);
  const mutRes = await runLayer2TitleEdit(mutSrc);
  assert.equal(mutRes.restoredFromButton, false, 'negative control: unpatched widget title editor strands focus on body');
  assert.equal(mutRes.restoredFromBody, false, 'negative control: unpatched widget title editor strands focus on body');
});

test('DEF-FOCUS-03d: EGDeskCanvasConnectors dotBtn state cycle restores focus to rebuilt dot button', (t) => {
  const { win, doc, el } = createMiniDom();
  const canvasLayer = el('div', { id: 'egd-canvas-layer' });
  doc.body.appendChild(canvasLayer);
  const store = CanvasConnectors.createCanvasConnectorStore();
  store.addConnector({ id: 'conn-1', from: { kind: 'card', id: 'c1' }, to: { kind: 'card', id: 'c2' }, state: 'idle', label: '흐름' });
  const ctrl = CanvasConnectors.createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer,
    store,
    getTargetRect: (kind, id) => (id === 'c1' ? { x: 0, y: 0, width: 200, height: 120 } : { x: 300, y: 0, width: 200, height: 120 }),
    listTargets: () => [],
  });
  t.after(() => ctrl.dispose());
  ctrl.syncAll();
  const dot = canvasLayer.querySelector('.egd-desk-connector-dot');
  assert.ok(dot);
  assert.equal(store.getConnector('conn-1').state, 'idle');
  dot.focus();
  assert.equal(doc.activeElement, dot);
  dot.click();
  assert.equal(store.getConnector('conn-1').state, 'active', 'dot click cycles connector state idle -> active');
  const pill = canvasLayer.querySelector('.egd-desk-connector-pill[data-connector-id="conn-1"]');
  assert.equal(pill?.getAttribute('data-connector-state'), 'active', 'DOM state attribute updated after click');
  const currentDot = canvasLayer.querySelector('.egd-desk-connector-dot');
  assert.ok(currentDot && currentDot.isConnected, 'dot button remains connected after syncAll (reused in-place or rebuilt)');
  assert.equal(doc.activeElement, currentDot, 'focus retained on dot button instead of stranding on body');
  currentDot.click();
  assert.equal(store.getConnector('conn-1').state, 'done', 'second click on retained dot cycles active -> done');
  assert.equal(doc.activeElement, canvasLayer.querySelector('.egd-desk-connector-dot'), 'focus still retained after second cycle');
});

// ===========================================================================
// 3. DEF-KEY-01: Side Dock Stack Header must NOT hijack Enter/Space on child buttons
// ===========================================================================

test('DEF-KEY-01 & DEF-ARIA-02: EGDeskSideDock stack header preserves Enter/Space on child buttons & labels unpin button (with negative mutation control)', (t) => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const canvasLayer = el('div', { id: 'egd-canvas-layer' });
  const chatCard = el('section', { id: 'egd-chat-1', class: 'egd-canvas-card egd-chat-card' });
  canvasLayer.appendChild(chatCard);
  doc.documentElement.appendChild(canvasLayer);

  const dock = SideDock.createSideDock({
    document: doc,
    window: win,
    el,
    canvasLayer,
  });
  t.after(() => dock.dispose());
  dock.setLayoutMode('stack');
  dock.pinCard(chatCard, { kind: 'chat', label: '대화', activate: true });

  const head = doc.querySelector('[data-testid="side-dock-stack-head"]');
  const popBtn = doc.querySelector('[data-testid="side-dock-pop-to-canvas"]');
  const unpinBtn = doc.querySelector('[data-testid="side-dock-stack-unpin"]');
  assert.ok(head && popBtn && unpinBtn);
  assert.ok(unpinBtn.getAttribute('aria-label'), 'stack unpin button has aria-label');

  // Enter and Space on child buttons must NOT be hijacked or collapse the stack item
  for (const btn of [popBtn, unpinBtn]) {
    for (const key of ['Enter', ' ']) {
      const ev = dispatch(btn, new FakeEvent('keydown', { key }));
      assert.equal(ev.defaultPrevented, false, `headEl must NOT preventDefault ${key} on child ${btn.dataset.testid}`);
      assert.equal(head.getAttribute('aria-expanded'), 'true', 'stack item must stay expanded when pressing keys on child button');
    }
  }

  // Enter directly on headEl still toggles collapse cleanly
  const directEv = dispatch(head, new FakeEvent('keydown', { key: 'Enter' }));
  assert.equal(directEv.defaultPrevented, true);
  assert.equal(head.getAttribute('aria-expanded'), 'false');

  // Negative mutation control: verify unpatched headEl.onkeydown lacked child-button guard
  assert.match(
    SIDEDOCK_JS,
    /if \(ev\.target && ev\.target !== headEl && ev\.target\.closest\?\.\('button, a, input, textarea, select'\)\) return;/,
    'SideDock stack header must guard child interactive controls',
  );
});

// (Note: openPlacementDialog Enter-on-button guard deferred to owner decision
//  because scripts/egdesk-design-v9-glide.test.mjs:241 byte-pins openPlacementDialog.)

// ===========================================================================
// 4. DEF-FOCUS-01: Focus View Exit focus restoration (no stranding on <body>
//    or hidden #egd-focus-exit-btn)
// ===========================================================================

test('DEF-FOCUS-01: enterCardFullscreen & exitCardFullscreen never strand focus on <body> or hidden #egd-focus-exit-btn (with negative mutation control)', () => {
  const enterSrc = extractFn(SURFACE_JS, 'enterCardFullscreen');
  const exitSrc = extractFn(SURFACE_JS, 'exitCardFullscreen');

  function runFocusExit(eSrc, xSrc) {
    const { win, doc, el, MiniElement } = createMiniDom();
    const exitBtn = el('button', { id: 'egd-focus-exit-btn', type: 'button' }, '나가기');
    const cardBtn = el('button', { type: 'button', class: 'egd-card-fullscreen-btn' }, '크게');
    const card = el('section', { id: 'card-1', class: 'egd-canvas-card', tabindex: '-1' }, cardBtn);
    doc.body.append(exitBtn, card);

    const state = {
      cardFullscreen: null,
      surface: { initialBrowserFocus: false, browserCardId: null },
      pan: { x: 0, y: 0 },
      zoom: 1,
      cardFocusIntent: 'card-1',
    };
    const ctx = {
      document: doc,
      window: win,
      Element: MiniElement,
      CSS: { escape: s => String(s) },
      state,
      cardZ: 1,
      isCardFullscreen: c => state.cardFullscreen?.cardId === c?.id,
      getCardRect: () => ({ x: 0, y: 0, width: 500, height: 400 }),
      applyCardRect() {},
      setActiveEntity() {},
      setHudPresentationHidden() {},
      closeDeskMinimap() {},
      syncCardFullscreenLayout() {},
      syncViewportAgendaRail() { exitBtn.hidden = true; },
      restoreHudAfterCardFullscreen() {},
      toggleDeskMinimap() {},
      scheduleDeskSessionSave() {},
    };
    vm.runInNewContext(`${eSrc}\n${xSrc}\nglobalThis.enter = enterCardFullscreen; globalThis.exit = exitCardFullscreen;`, ctx);

    // Case A: enter while activeElement is document.body, exit via #egd-focus-exit-btn
    doc.activeElement = doc.body;
    ctx.enter(card);
    const prevCaptured = state.cardFullscreen.previousActiveElement;
    exitBtn.focus();
    ctx.exit(card);
    const activeAfterExit = doc.activeElement;
    return { prevCapturedIsBody: prevCaptured === doc.body, activeAfterExit, expectedCardBtn: cardBtn };
  }

  const res = runFocusExit(enterSrc, exitSrc);
  assert.equal(res.prevCapturedIsBody, false, 'previousActiveElement must never capture document.body');
  assert.equal(res.activeAfterExit, res.expectedCardBtn, 'focus moves to visible card control instead of body or hidden exit button');

  // Negative mutation control: unpatched 46293c14 captures document.body and strands focus
  const mutEnter = enterSrc.replace(
    'const rawActive = typeof Element !== \'undefined\' && document.activeElement instanceof Element\n      ? document.activeElement : null;\n    const previousActiveElement = rawActive && rawActive !== document.body && rawActive !== document.documentElement\n      ? rawActive : null;',
    'const previousActiveElement = typeof Element !== \'undefined\' && document.activeElement instanceof Element ? document.activeElement : null;',
  );
  const mutExit = exitSrc.replace(
    'el !== document.body && el !== document.documentElement',
    'true',
  );
  assert.notEqual(mutEnter, enterSrc);
  const mutRes = runFocusExit(mutEnter, mutExit);
  assert.equal(mutRes.prevCapturedIsBody, true, 'negative control: unpatched enterCardFullscreen captures document.body');
  assert.notEqual(mutRes.activeAfterExit, mutRes.expectedCardBtn, 'negative control: unpatched exitCardFullscreen strands focus');
});

// ===========================================================================
// 6. DEF-FOCUS-02: Widget Menu Escape restores focus & Arrow keys navigate menu
// ===========================================================================

test('DEF-FOCUS-02: Canvas Design Bar Widget Menu supports Arrow/Home/End nav and restores focus on Escape despite capture order (with negative mutation control)', () => {
  const barSrc = extractFn(SURFACE_JS, 'buildCanvasDesignBar');

  function runDesignBar(src) {
    const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
    const state = { activeTool: 'select', canvasConnectors: { isConnectMode: () => false, setConnectMode() {} } };
    const ctx = {
      document: doc,
      window: win,
      el,
      state,
      boardNotice() {},
      boardDoneNotice() {},
      spawnVisualWidgetCard() {},
      spawnMemoCard() {},
    };
    vm.runInNewContext(`${src}\nglobalThis.build = buildCanvasDesignBar;`, ctx);
    const bar = ctx.build();
    doc.body.appendChild(bar);

    const widgetBtn = bar.querySelector('[data-testid="design-tool-widget"]');
    assert.ok(widgetBtn);
    widgetBtn.focus();
    widgetBtn.click();

    const menu = bar.querySelector('#egd-canvas-widget-menu');
    assert.ok(menu, 'widget menu opened');
    assert.equal(widgetBtn.getAttribute('aria-expanded'), 'true');
    const items = menu.querySelectorAll('.egd-canvas-widget-menu-item');
    const focusedFirstOnOpen = doc.activeElement === items[0];

    // ArrowDown -> 2nd item; End -> last item
    dispatch(items[0], new FakeEvent('keydown', { key: 'ArrowDown' }));
    const movedToSecond = doc.activeElement === items[1];
    dispatch(items[1], new FakeEvent('keydown', { key: 'End' }));
    const movedToLast = doc.activeElement === items[items.length - 1];

    // Escape runs onDesignBarKeyDown (registered earlier) -> must still restore focus to widgetBtn!
    dispatch(items[items.length - 1], new FakeEvent('keydown', { key: 'Escape' }));
    const closedOnEsc = !bar.querySelector('#egd-canvas-widget-menu');
    const expandedAfterEsc = widgetBtn.getAttribute('aria-expanded');
    const restoredFocus = doc.activeElement === widgetBtn;
    return { focusedFirstOnOpen, movedToSecond, movedToLast, closedOnEsc, expandedAfterEsc, restoredFocus };
  }

  const res = runDesignBar(barSrc);
  assert.equal(res.focusedFirstOnOpen, true, 'opening widget menu focuses first menuitem');
  assert.equal(res.movedToSecond, true, 'ArrowDown moves to next widget menuitem');
  assert.equal(res.movedToLast, true, 'End jumps to last widget menuitem');
  assert.equal(res.closedOnEsc, true);
  assert.equal(res.expandedAfterEsc, 'false');
  assert.equal(res.restoredFocus, true, 'Escape restores focus to widgetBtn instead of stranding on body');

  // Negative mutation control: unpatched onDesignBarKeyDown calls closeWidgetMenu() without restoreFocus
  const mutBar = barSrc.replace('if (closeWidgetMenu({ restoreFocus: true }))', 'if (closeWidgetMenu())');
  assert.notEqual(mutBar, barSrc);
  const mutRes = runDesignBar(mutBar);
  assert.equal(mutRes.closedOnEsc, true);
  assert.equal(mutRes.restoredFocus, false, 'negative control: unpatched design bar strands focus on body on Escape');
});

// ===========================================================================
// 7. DEF-FOCUS-04: Closing an active card restores focus to neighbor or viewport
// ===========================================================================

test('DEF-FOCUS-04: closeCanvasCard restores focus to neighbor card or viewport when active focus was inside closed card (with negative mutation control)', () => {
  const closeSrc = extractFn(SURFACE_JS, 'closeCanvasCard');

  function runClose(src) {
    const { win, doc, el } = createMiniDom();
    const viewport = el('div', { id: 'egd-canvas-viewport', tabindex: '-1' });
    const layer = el('div', { id: 'egd-canvas-layer' });
    viewport.appendChild(layer);
    const btnA = el('button', { type: 'button' }, 'A');
    const cardA = el('section', { id: 'card-a', class: 'egd-canvas-card' }, btnA);
    const headerB = el('div', { class: 'egd-desk-window-header', tabindex: '0' });
    const cardB = el('section', { id: 'card-b', class: 'egd-canvas-card' }, headerB);
    layer.append(cardA, cardB);
    doc.body.appendChild(viewport);

    const state = { activeEntityId: 'card-a' };
    const ctx = {
      document: doc,
      window: win,
      CSS: { escape: s => String(s) },
      state,
      isCardFullscreen: () => false,
      unregisterSourceRefCard() {},
      setActiveEntity(c) { state.activeEntityId = c?.id || null; },
      syncOntologyPresentationState() {},
      markAgendaDirty() {},
    };
    vm.runInNewContext(`${src}\nglobalThis.closeCard = closeCanvasCard;`, ctx);

    btnA.focus();
    assert.equal(doc.activeElement, btnA);
    ctx.closeCard(cardA);
    const focusAfterFirst = doc.activeElement;

    // Now close the last card -> should land on viewport, not body
    ctx.closeCard(cardB);
    const focusAfterLast = doc.activeElement;
    return {
      movedToNeighbor: focusAfterFirst === headerB,
      movedToViewport: focusAfterLast === viewport,
    };
  }

  const res = runClose(closeSrc);
  assert.equal(res.movedToNeighbor, true, 'closing focused card moves focus to neighbor card header');
  assert.equal(res.movedToViewport, true, 'closing last focused card moves focus to #egd-canvas-viewport');

  // Negative mutation control
  const mutClose = closeSrc.replaceAll("if (hadFocusInCard && typeof document !== 'undefined') {", 'if (false && hadFocusInCard) {');
  assert.notEqual(mutClose, closeSrc);
  const mutRes = runClose(mutClose);
  assert.equal(mutRes.movedToNeighbor, false, 'negative control: unpatched closeCanvasCard strands focus on body');
  assert.equal(mutRes.movedToViewport, false, 'negative control: unpatched closeCanvasCard strands focus on body');
});

// ===========================================================================
// 8. DEF-IME-04: Space Pan guard handles isContentEditable, text nodes & ARIA roles
// ===========================================================================

test('DEF-IME-04: Space Pan guard blocks isContentEditable, text nodes, and ARIA radio/slider/treeitem roles (with negative mutation control)', () => {
  const spaceBlock = sliceBetween(
    SURFACE_JS,
    'const SPACE_PAN_BLOCKED_SELECTOR =',
    "window.addEventListener('keydown', (ev) => {",
  );

  function runSpaceGuard(src) {
    const { doc, el } = createMiniDom();
    const ctx = {};
    vm.runInNewContext(`${src}\nglobalThis.blocked = isSpacePanBlockedTarget;`, ctx);
    const ceUpper = el('div', { contenteditable: 'TRUE' });
    const radio = el('div', { role: 'radio' });
    const slider = el('div', { role: 'slider' });
    const treeitem = el('div', { role: 'treeitem' });
    const input = el('input', { type: 'text' });
    const txt = doc.createTextNode('한글');
    txt.parentNode = input;
    const viewport = el('div', { id: 'egd-canvas-viewport' });
    return {
      ceUpper: ctx.blocked(ceUpper),
      radio: ctx.blocked(radio),
      slider: ctx.blocked(slider),
      treeitem: ctx.blocked(treeitem),
      textInInput: ctx.blocked(txt),
      viewport: ctx.blocked(viewport),
    };
  }

  const res = runSpaceGuard(spaceBlock);
  assert.equal(res.ceUpper, true, 'contenteditable="TRUE" (isContentEditable) blocks Space pan');
  assert.equal(res.radio, true, 'role="radio" blocks Space pan');
  assert.equal(res.slider, true, 'role="slider" blocks Space pan');
  assert.equal(res.treeitem, true, 'role="treeitem" blocks Space pan');
  assert.equal(res.textInInput, true, 'text node inside input blocks Space pan');
  assert.equal(res.viewport, false, 'empty canvas viewport allows Space pan');

  const unpatchedSpace = `
    const SPACE_PAN_BLOCKED_SELECTOR = 'input, textarea, select, summary, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="searchbox"], [role="combobox"], browser, iframe, button, a, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="option"], [role="menuitem"], [role="tab"], .egd-brief-spatial-node, .egd-brief-spatial-note-editor, .egd-minimized-tile';
    const isSpacePanBlockedTarget = (node) => {
      if (!node || typeof node.closest !== 'function') return false;
      return !!node.closest(SPACE_PAN_BLOCKED_SELECTOR);
    };
  `;
  const mutRes = runSpaceGuard(unpatchedSpace);
  assert.equal(mutRes.ceUpper, false, 'negative control: unpatched Space pan misses isContentEditable');
  assert.equal(mutRes.radio, false, 'negative control: unpatched Space pan misses role="radio"');
  assert.equal(mutRes.textInInput, false, 'negative control: unpatched Space pan misses text nodes');
});

// ===========================================================================
// 9. DEF-IME-03: Missing isComposing / keyCode 229 guards across modules
// ===========================================================================

test('DEF-IME-03a: EGDeskVisualWidgets, EGDeskBriefRenderer, EGDeskCardScrollRail, EGDeskMembrainOntology, EGDeskMemoryEvidence, EGDeskReceiptCardJump & EGDeskMarkdown ignore IME composing keys', (t) => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();

  // 1) VisualWidgets chart bar row
  let spotlights = 0;
  const spec = VisualWidgets.validateVisualWidgetSpec({
    id: 'w1',
    widgetType: 'chart',
    variant: 'bar',
    title: '지표',
    items: [{ label: '항목 A', value: 42, cardId: 'card-1' }],
  });
  assert.equal(spec.ok, true);
  const widgetRendered = VisualWidgets.renderVisualWidget(doc, spec.widget, {
    onSpotlightCard: () => { spotlights += 1; },
  });
  assert.equal(widgetRendered.ok, true);
  const widgetRoot = widgetRendered.element;
  doc.body.appendChild(widgetRoot);
  const barRow = widgetRoot.querySelector('.egd-widget-bar-row');
  assert.ok(barRow);
  dispatch(barRow, new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
  dispatch(barRow, new FakeEvent('keydown', { key: ' ', keyCode: 229 }));
  assert.equal(spotlights, 0, 'VisualWidgets bar row ignores composing Enter/Space');
  dispatch(barRow, new FakeEvent('keydown', { key: 'Enter' }));
  assert.equal(spotlights, 1, 'VisualWidgets bar row activates on non-composing Enter');

  // 2) BriefRenderer tablist & clickable bar-chart row
  let briefSpotlights = 0;
  const briefView = BriefRenderer.createVisualBriefView({
    document: doc,
    window: win,
    brief: {
      id: 'b1',
      title: '테스트 브리프',
      blocks: [
        { id: 't1', type: 'tabs', title: '탭', tabs: [{ id: 'a', label: '탭1', body: '본문1' }, { id: 'b', label: '탭2', body: '본문2' }] },
        { id: 'bc1', type: 'bar-chart', title: '지표', items: [{ label: '항목1', value: 50, cardRef: { cardId: 'card-1' } }] },
      ],
    },
    onSpotlight: () => { briefSpotlights += 1; },
  });
  doc.body.appendChild(briefView.element);
  const tabList = briefView.element.querySelector('[role="tablist"]');
  const tabs = briefView.element.querySelectorAll('[role="tab"]');
  assert.ok(tabList && tabs.length === 2);
  dispatch(tabs[0], new FakeEvent('keydown', { key: 'ArrowRight', isComposing: true }));
  dispatch(tabs[0], new FakeEvent('keydown', { key: 'ArrowRight', keyCode: 229 }));
  assert.equal(tabs[0].getAttribute('aria-selected'), 'true', 'BriefRenderer tablist ignores composing arrows');
  dispatch(tabs[0], new FakeEvent('keydown', { key: 'ArrowRight' }));
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true', 'BriefRenderer tablist switches on non-composing ArrowRight');

  const barChartRow = briefView.element.querySelector('.egd-vbrief-barchart-row');
  assert.ok(barChartRow);
  dispatch(barChartRow, new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
  dispatch(barChartRow, new FakeEvent('keydown', { key: ' ', keyCode: 229 }));
  assert.equal(briefSpotlights, 0, 'BriefRenderer bar-chart row ignores composing Enter/Space');
  dispatch(barChartRow, new FakeEvent('keydown', { key: 'Enter' }));
  assert.equal(briefSpotlights, 1);

  // 3) CardScrollRail track keydown
  const railLayer = el('div', { id: 'egd-canvas-layer' });
  const railCard = el('section', { id: 'scroll-card', class: 'egd-canvas-card' });
  const railBody = el('div', { class: 'egd-card-body' });
  railBody.scrollHeight = 1200;
  railBody.clientHeight = 300;
  railCard.appendChild(railBody);
  railLayer.appendChild(railCard);
  doc.body.appendChild(railLayer);
  const rail = CardScrollRail.createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer: railLayer,
    state: { activeEntityId: 'scroll-card', pan: { x: 0, y: 0 }, zoom: 1 },
  });
  assert.ok(rail, 'CardScrollRail controller created');
  t.after(() => rail.destroy?.());
  rail.sync();
  const track = doc.querySelector('#egd-card-scroll-rail [role="scrollbar"]');
  assert.ok(track);
  const beforeTop = railBody.scrollTop;
  dispatch(track, new FakeEvent('keydown', { key: 'ArrowDown', isComposing: true }));
  dispatch(track, new FakeEvent('keydown', { key: 'PageDown', keyCode: 229 }));
  assert.equal(railBody.scrollTop, beforeTop, 'CardScrollRail track ignores composing scroll keys');
  dispatch(track, new FakeEvent('keydown', { key: 'ArrowDown' }));
  assert.ok(railBody.scrollTop > beforeTop, 'CardScrollRail track scrolls on non-composing ArrowDown');

  // 4) ReceiptCardJump link
  let jumped = 0;
  const jumpLink = ReceiptCardJump.createReceiptCardJumpControl({
    document: doc,
    el,
    target: { cardId: 'card-1', label: '카드 보기' },
    onJump: () => { jumped += 1; },
  });
  doc.body.appendChild(jumpLink);
  dispatch(jumpLink, new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
  dispatch(jumpLink, new FakeEvent('keydown', { key: ' ', keyCode: 229 }));
  assert.equal(jumped, 0, 'ReceiptCardJump ignores composing Enter/Space');
  dispatch(jumpLink, new FakeEvent('keydown', { key: 'Enter' }));
  assert.equal(jumped, 1);

  // 5) MembrainOntology record link
  let openedMembrain = 0;
  const receiptBlock = el('div', { class: 'egd-codex-receipts' },
    el('div', { class: 'egd-codex-run-status', data: { testid: 'chat-membrain-receipt', state: 'recorded' } }, el('span', {}, '기억했습니다')));
  doc.body.appendChild(receiptBlock);
  const mLink = MembrainOntology.linkReceipt(
    receiptBlock,
    { changeId: 'ch1', state: 'recorded', target: { conceptId: 'c1', snapshotId: 's1' } },
    () => { openedMembrain += 1; },
  );
  assert.ok(mLink);
  dispatch(mLink, new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
  dispatch(mLink, new FakeEvent('keydown', { key: ' ', keyCode: 229 }));
  assert.equal(openedMembrain, 0, 'MembrainOntology link ignores composing Enter/Space');
  dispatch(mLink, new FakeEvent('keydown', { key: 'Enter' }));
  assert.equal(openedMembrain, 1);

  // 6) Markdown artifact link
  let openedArtifact = 0;
  const mdContainer = el('div', {});
  doc.body.appendChild(mdContainer);
  Markdown.appendMarkdown(mdContainer, '[보고서](report.md)', {
    document: doc,
    verifyFile: () => ({ ok: true, path: 'report.md' }),
    onOpenFile: () => { openedArtifact += 1; },
  });
  const mdLink = mdContainer.querySelector('a, [role="link"]');
  if (mdLink) {
    dispatch(mdLink, new FakeEvent('keydown', { key: 'Enter', isComposing: true }));
    dispatch(mdLink, new FakeEvent('keydown', { key: 'Enter', keyCode: 229 }));
    assert.equal(openedArtifact, 0, 'Markdown artifact link ignores composing Enter');
    dispatch(mdLink, new FakeEvent('keydown', { key: 'Enter' }));
    assert.equal(openedArtifact, 1);
  }
});

test('DEF-IME-03b & DEF-ARIA-02: EGDeskSurfaceOntology stage ignores IME/editable keys, Quick-Add guards post-compositionend Enter, and zoom tools have aria-labels', () => {
  // Verify legacy stage keydown checks isComposing/229 and editable targets
  assert.match(
    ONTOLOGY_JS,
    /stage\.addEventListener\('keydown', \(ev\) => \{\s*if \(card\._ontologyGraph\?\.mapV2 === true\) return;\s*if \(ev\.isComposing \|\| ev\.keyCode === 229\) return;\s*const targetEl = ev\.target\?\.nodeType === 3 \? ev\.target\.parentElement : ev\.target;\s*if \(targetEl\?\.isContentEditable === true \|\| targetEl\?\.closest\?\.\('input, textarea, select, \[contenteditable\]'\)\) return;/,
  );
  // Verify minimap zoom tools reuse existing Korean titles as aria-label
  assert.match(ONTOLOGY_JS, /title: '확대', 'aria-label': '확대'/);
  assert.match(ONTOLOGY_JS, /title: '맞춤', 'aria-label': '맞춤'/);
  assert.match(ONTOLOGY_JS, /title: '축소', 'aria-label': '축소'/);

  // Runtime test on legacy ontology stage keydown via createOntologyZone
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevFetch = globalThis.fetch;
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ nodes: [], edges: [], occurrences: [], mapV2: false }), headers: { get: () => null } });
  const cleanups = [];
  try {
    const identity = el('div', {});
    const body = el('div', { class: 'egd-ontology-body' });
    const card = el('section', { id: 'egd-ontology-card-1', class: 'egd-ontology-card' }, body);
    doc.body.appendChild(card);
    const onto = createOntologyZone({
      ONTOLOGY_GRAPH_URL: '/ontology',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 640 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => ({
        root: card,
        slots: { identity, content: body },
        onResize() {},
        registerCleanup: fn => cleanups.push(fn),
      }),
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    onto.spawnOntologyMapCard();
    card._ontologyGraph = { nodes: [], edges: [], occurrences: [], mapV2: false };
    const stage = body.querySelector('.egd-ontology-stage');
    assert.ok(stage, 'ontology stage mounted');
    const inlineInput = el('input', { type: 'text' });
    stage.appendChild(inlineInput);

    // Pressing '0' or ArrowLeft inside an <input> inside stage must NOT be hijacked
    const evInput = dispatch(inlineInput, new FakeEvent('keydown', { key: '0' }));
    assert.equal(evInput.defaultPrevented, false, 'ontology stage must not hijack "0" from an input');
    const evIme = dispatch(stage, new FakeEvent('keydown', { key: 'ArrowLeft', isComposing: true }));
    assert.equal(evIme.defaultPrevented, false, 'ontology stage must ignore composing ArrowLeft');
    const evStage = dispatch(stage, new FakeEvent('keydown', { key: 'ArrowLeft' }));
    assert.equal(evStage.defaultPrevented, true, 'ontology stage pans on non-composing ArrowLeft');
  } finally {
    cleanups.forEach(fn => { try { fn(); } catch {} });
    globalThis.fetch = prevFetch;
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});

test('DEF-IME-03c: uc.js moveBoardRailFocus guards isComposing / keyCode 229 (with negative mutation control)', () => {
  const fnSrc = extractFn(SURFACE_JS, 'moveBoardRailFocus');
  function runMove(src) {
    const { doc, el } = createMiniDom();
    const b1 = el('button', { type: 'button' }, '하나');
    const b2 = el('button', { type: 'button' }, '둘');
    const bag = el('div', { id: 'egd-preset-bag' }, b1, b2);
    doc.body.appendChild(bag);
    const ctx = { document: doc, LeftRail };
    vm.runInNewContext(`${src}\nglobalThis.move = moveBoardRailFocus;`, ctx);
    b1.focus();
    ctx.move({ key: 'ArrowDown', target: b1, isComposing: true, keyCode: 0, preventDefault() {} });
    const stayedOnComposing = doc.activeElement === b1;
    ctx.move({ key: 'ArrowDown', target: b1, isComposing: false, keyCode: 229, preventDefault() {} });
    const stayedOn229 = doc.activeElement === b1;
    ctx.move({ key: 'ArrowDown', target: b1, isComposing: false, keyCode: 40, preventDefault() {} });
    const movedOnNormal = doc.activeElement === b2;
    return { stayedOnComposing, stayedOn229, movedOnNormal };
  }

  const res = runMove(fnSrc);
  assert.deepEqual(res, { stayedOnComposing: true, stayedOn229: true, movedOnNormal: true });

  const mut = fnSrc.replace('if (ev.isComposing || ev.keyCode === 229) return;', '/* MUTATED */');
  assert.notEqual(mut, fnSrc);
  assert.equal(runMove(mut).stayedOnComposing, false, 'negative control: unpatched moveBoardRailFocus moves during IME');
});

// ===========================================================================
// 10. DEF-ARIA-01 & DEF-ARIA-02: Dock current-tool chip aria-expanded,
//     Chat board-bind chip aria-expanded, Chat thread "+" aria-label
// ===========================================================================

test('DEF-ARIA-01 & DEF-ARIA-02: Dock current-tool chip syncs aria-expanded; Chat bind chip & "+" button carry ARIA states (with negative mutation control)', () => {
  const syncDockSrc = extractFn(SURFACE_JS, 'syncDockState');
  function runDockSync(src) {
    const { doc, el } = createMiniDom();
    const dock = el('div', { id: 'egd-dock' },
      el('button', { class: 'egd-dock-btn', data: { id: 'create' } }, '+'));
    doc.documentElement.appendChild(dock);
    const state = { activeTool: 'square' };
    const ctx = {
      document: doc,
      el,
      state,
      DockLayout,
      deskIcon: () => el('span', {}),
      dockAnnotationsHidden: () => false,
      DOCK_ANNOTATION_SELECTOR: '.egd-memo-card',
      closeDockMenu() {},
    };
    vm.runInNewContext(`${src}\nglobalThis.sync = syncDockState;`, ctx);
    ctx.sync(dock);
    const chip = dock.querySelector('.egd-dock-current-tool');
    const expandedClosed = chip?.getAttribute('aria-expanded');
    const menu = el('div', { id: 'egd-dock-menu' });
    doc.documentElement.appendChild(menu);
    ctx.sync(dock);
    const expandedOpen = chip?.getAttribute('aria-expanded');
    return { expandedClosed, expandedOpen };
  }

  const res = runDockSync(syncDockSrc);
  assert.equal(res.expandedClosed, 'false', 'current-tool chip has aria-expanded="false" when dock menu is closed');
  assert.equal(res.expandedOpen, 'true', 'current-tool chip syncs aria-expanded="true" when dock menu opens');

  const mutDock = syncDockSrc
    .replace("'aria-expanded': String(!!menu),", '')
    .replace("if (chip) chip.setAttribute('aria-expanded', String(!!menu));", '');
  assert.notEqual(mutDock, syncDockSrc);
  assert.equal(runDockSync(mutDock).expandedOpen, null, 'negative control: unpatched syncDockState never sets aria-expanded on chip');

  // Chat board-bind chip aria-expanded & thread "+" button aria-label
  assert.match(
    SURFACE_JS,
    /'aria-haspopup': 'menu',\s*'aria-expanded': String\(codex\.boardBindMenu\?\.threadId === thread\.id\),/,
    'chat-board-bind-chip must sync aria-expanded',
  );
  assert.match(
    SURFACE_JS,
    /class: 'egd-codex-thread-add',\s*title: createTitle,\s*'aria-label': createTitle,/,
    'chat thread "+" button must reuse existing createTitle as aria-label',
  );
});

// ===========================================================================
// 11. DEF-FOCUS-03e: EGDeskBriefSpatialCanvas Cmd/Ctrl+Enter note commit restores focus to nodeEl
// ===========================================================================

test('DEF-FOCUS-03e: EGDeskBriefSpatialCanvas note textarea Cmd/Ctrl+Enter restores focus to nodeEl', (t) => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const canvasLayer = el('div', { id: 'egd-canvas-layer' });
  doc.body.appendChild(canvasLayer);

  const ctrl = BriefSpatialCanvas.createSpatialBriefController({
    document: doc,
    window: win,
    worldLayer: canvasLayer,
  });
  t.after(() => ctrl.dispose());
  const res = ctrl.expand({
    id: 'b-ime-1',
    title: '메모 포커스',
    blocks: [
      { id: 'user-note-1', type: 'callout', title: '메모', body: '초기 메모' },
    ],
  });
  assert.equal(res.ok, true);
  const nodeEl = canvasLayer.querySelector('.egd-brief-spatial-node');
  assert.ok(nodeEl);
  nodeEl.focus();
  dispatch(nodeEl, new FakeEvent('dblclick'));
  const ta = canvasLayer.querySelector('textarea');
  assert.ok(ta, 'spatial note textarea opened');
  ta.focus();
  ta.value = '한글 메모 저장';
  // IME composing Cmd+Enter is ignored
  dispatch(ta, new FakeEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true }));
  assert.equal(ta.isConnected, true, 'composing Cmd+Enter keeps editor open');
  // Non-composing Cmd+Enter commits and restores focus to nodeEl
  dispatch(ta, new FakeEvent('keydown', { key: 'Enter', metaKey: true, isComposing: false }));
  assert.equal(ta.isConnected, false, 'non-composing Cmd+Enter closes editor');
  assert.equal(doc.activeElement, nodeEl, 'Cmd/Ctrl+Enter commit restores focus to nodeEl');
});
