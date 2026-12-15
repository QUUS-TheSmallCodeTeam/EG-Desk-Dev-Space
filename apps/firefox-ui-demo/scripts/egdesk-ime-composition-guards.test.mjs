// 임시 이름: egdesk-ime-composition-guards.test.mjs
// IME 조합 중(isComposing === true 또는 keyCode === 229) 키 이벤트가 전송·닫기·초기화·포커스 이동을
// 일으키지 않음을 검증하고, 조합 중이 아닐 때는 기존 동작이 그대로 유지됨을 함께 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as FocusNavigation from '../overlay/resources/EGDeskFocusNavigation.sys.mjs';
import * as BriefRenderer from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import * as MemoryEvidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';
import * as AgentCameraFollow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import * as BriefSpatialCanvas from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as SurfaceTerminal from '../overlay/resources/surface/EGDeskSurfaceTerminal.mjs';
import * as JointSpatialAuditView from '../overlay/resources/EGDeskJointSpatialAuditView.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as SpatialTour from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs';

const surfaceSource = readFileSync(
  new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

const terminalSource = readFileSync(
  new URL('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');

const COMPOSING_CASES = [
  { label: 'isComposing=true', init: { isComposing: true, keyCode: 0 } },
  { label: 'keyCode=229', init: { isComposing: false, keyCode: 229 } },
];

// ------------------------------------------------------------ Shared mini DOM

function createMiniDom() {
  const byId = new Map();

  class FakeEvent {
    constructor(type, init = {}) {
      Object.assign(this, {
        bubbles: true,
        key: '',
        code: '',
        keyCode: 0,
        which: init.keyCode || 0,
        isComposing: false,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
      }, init);
      this.type = type;
      this.defaultPrevented = false;
      this.stopped = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
    stopImmediatePropagation() { this.stopped = true; }
  }

  function matchSingleSelector(node, sel) {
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
      this.selectionStart = null;
      this.selectionEnd = null;
      this._textContent = '';
      this.isContentEditable = false;
      this.dataset = {};
      this.focusedCount = 0;
      this.clickedCount = 0;
      this.scrollTop = 0;
      this.clientWidth = 1280;
      this.clientHeight = 800;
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
        toArray: () => [...self._classes],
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
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(val) { if (val) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(val) { if (val) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
    get type() { return this.getAttribute('type') || (this.tagName === 'INPUT' ? 'text' : ''); }
    set type(val) { this.setAttribute('type', val); }
    get tabIndex() { return Number(this.getAttribute('tabindex') ?? (['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'A'].includes(this.tagName) ? 0 : -1)); }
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
      return String(selector).split(',').some(part => matchSingleSelector(this, part));
    }
    closest(selector) {
      for (let cur = this; cur; cur = cur.parentNode) {
        if (cur.matches?.(selector)) return cur;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = node => {
        for (const c of node.children) {
          if (c.matches?.(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getBoundingClientRect() { return { left: 10, top: 10, right: 210, bottom: 50, width: 200, height: 40 }; }
    getClientRects() { return this.hidden ? [] : [this.getBoundingClientRect()]; }
    focus() {
      if (!this.isConnected || this.disabled) return;
      const prev = this.ownerDocument.activeElement;
      this.ownerDocument.activeElement = this;
      this.focusedCount += 1;
      if (prev && prev !== this && prev !== this.ownerDocument.body) {
        dispatch(prev, new FakeEvent('focusout', { relatedTarget: this }));
      }
      if (prev !== this) {
        dispatch(this, new FakeEvent('focusin', { relatedTarget: prev }));
      }
    }
    blur() {
      if (this.ownerDocument.activeElement === this) {
        this.ownerDocument.activeElement = this.ownerDocument.body;
      }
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
  doc.createTextNode = (txt) => String(txt ?? '');
  doc.getElementById = (id) => {
    const found = byId.get(id) || null;
    return found && found.isConnected ? found : null;
  };
  doc.querySelectorAll = (sel) => doc.documentElement.querySelectorAll(sel);
  doc.querySelector = (sel) => doc.documentElement.querySelector(sel);

  win.document = doc;
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  win.requestAnimationFrame = (fn) => { fn(0); return 1; };
  win.cancelAnimationFrame = () => {};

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
        if (event.stopped) break;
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

  return { win, doc, el, dispatch, FakeEvent };
}

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected markers ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

// ------------------------------------------------------------ 1. EGDeskFocusNavigation

test('EGDeskFocusNavigation.bindToolbar: composing ArrowLeft/ArrowRight on URL input keeps focus; non-composing moves focus', () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  const prevBtn = el('button', { type: 'button', class: 'egd-card-nav-btn' }, '뒤로');
  const urlInput = el('input', { type: 'text', class: 'egd-card-url', value: '한글' });
  const nextBtn = el('button', { type: 'button', class: 'egd-card-nav-btn' }, '복제');
  const toolbar = el('div', {}, prevBtn, urlInput, nextBtn);
  doc.body.append(toolbar);

  const binding = FocusNavigation.bindToolbar(toolbar, { label: 'Browser 카드 도구' });
  try {
    urlInput.focus();
    assert.equal(doc.activeElement, urlInput);

    // Caret at end: composing ArrowRight must NOT steal focus from URL input
    urlInput.selectionStart = urlInput.selectionEnd = urlInput.value.length;
    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(urlInput, new FakeEvent('keydown', { key: 'ArrowRight', ...init }));
      assert.equal(doc.activeElement, urlInput, `ArrowRight (${label}) must keep focus in URL input`);
      assert.equal(ev.defaultPrevented, false, `ArrowRight (${label}) must not preventDefault`);
    }

    // Caret at start: composing ArrowLeft must NOT steal focus from URL input
    urlInput.selectionStart = urlInput.selectionEnd = 0;
    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(urlInput, new FakeEvent('keydown', { key: 'ArrowLeft', ...init }));
      assert.equal(doc.activeElement, urlInput, `ArrowLeft (${label}) must keep focus in URL input`);
      assert.equal(ev.defaultPrevented, false, `ArrowLeft (${label}) must not preventDefault`);
    }

    // Non-composing ArrowLeft at caret 0 moves focus to prevBtn as before
    const evLeft = dispatch(urlInput, new FakeEvent('keydown', { key: 'ArrowLeft', keyCode: 37 }));
    assert.equal(doc.activeElement, prevBtn, 'non-composing ArrowLeft moves to previous button');
    assert.equal(evLeft.defaultPrevented, true);

    // Return to urlInput at caret end: non-composing ArrowRight moves focus to nextBtn
    urlInput.focus();
    urlInput.selectionStart = urlInput.selectionEnd = urlInput.value.length;
    const evRight = dispatch(urlInput, new FakeEvent('keydown', { key: 'ArrowRight', keyCode: 39 }));
    assert.equal(doc.activeElement, nextBtn, 'non-composing ArrowRight moves to next button');
    assert.equal(evRight.defaultPrevented, true);
  } finally {
    binding.destroy();
  }
});

test('EGDeskFocusNavigation.bindTooltipTriggers: composing Escape keeps tooltip open; non-composing Escape hides it', () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  const btn = el('button', { type: 'button', 'aria-label': '도움말', 'data-egd-tooltip': '도움말 (Esc)' }, '?');
  const root = el('div', {}, btn);
  doc.body.append(root);
  const tips = FocusNavigation.bindTooltipTriggers(root, {
    controller: FocusNavigation.createTooltipController(),
    isFocusVisible: () => true,
  });
  try {
    tips.controller.show('tip-1', { immediate: true });
    assert.equal(tips.controller.getState().openId, 'tip-1');

    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(btn, new FakeEvent('keydown', { key: 'Escape', ...init }));
      assert.equal(tips.controller.getState().openId, 'tip-1', `Escape (${label}) must not dismiss tooltip`);
      assert.equal(ev.defaultPrevented, false);
    }

    dispatch(btn, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
    assert.equal(tips.controller.getState().openId, null, 'non-composing Escape dismisses tooltip');
  } finally {
    tips.destroy();
  }
});

// ------------------------------------------------------------ 2. EGDeskBriefRenderer

test('EGDeskBriefRenderer: TOC filterInput & moreMenu ignore composing Escape and still respond to non-composing Escape', () => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const host = el('div', { class: 'brief-host' });
  doc.body.append(host);

  const brief = {
    version: '1.0',
    id: 'ime-brief-1',
    title: 'IME 테스트 브리핑',
    blocks: Array.from({ length: 6 }, (_, i) => ({
      id: `blk-${i}`,
      type: 'callout',
      title: `섹션 ${i + 1}`,
      tone: 'info',
      body: `내용 ${i + 1}`,
    })),
  };

  const view = BriefRenderer.createVisualBriefView({
    document: doc,
    window: win,
    brief,
    onSaveAsMemo: () => {},
    onExportHtml: () => {},
  });
  host.append(view.element);
  try {
    const filterInput = view.element.querySelector('.egd-vbrief-toc-filter');
    assert.ok(filterInput, 'TOC filter input should render for 6+ blocks');
    filterInput.value = '섹션';

    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(filterInput, new FakeEvent('keydown', { key: 'Escape', ...init }));
      assert.equal(filterInput.value, '섹션', `TOC filter Escape (${label}) must not clear value`);
      assert.equal(ev.defaultPrevented, false);
    }

    const evClear = dispatch(filterInput, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
    assert.equal(filterInput.value, '', 'non-composing Escape clears TOC filter value');
    assert.equal(evClear.defaultPrevented, true);

    const moreBtn = view.element.querySelector('.egd-vbrief-btn-more');
    const moreMenu = view.element.querySelector('.egd-vbrief-more-menu');
    assert.ok(moreBtn && moreMenu, 'moreMenu should exist');
    moreBtn.click();
    assert.equal(moreMenu.hidden, false, 'moreMenu opens on click');

    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', ...init }));
      assert.equal(moreMenu.hidden, false, `moreMenu Escape (${label}) must keep menu open`);
      assert.equal(ev.defaultPrevented, false);
    }

    dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
    assert.equal(moreMenu.hidden, true, 'non-composing Escape closes moreMenu');
  } finally {
    view.destroy?.();
  }
});

// ------------------------------------------------------------ 3. EGDeskMemoryEvidence

test('EGDeskMemoryEvidence: panel Escape ignores composing events and closes on non-composing Escape', async () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  let closed = 0;
  const panel = MemoryEvidence.mountEvidencePanel({
    el,
    host: doc.body,
    request: async () => ({ captures: [], rows: [], decisionMode: 'off' }),
    current: () => true,
    agentName: '하나',
    close: () => { closed += 1; panel.remove(); },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(panel.isConnected, true);

  for (const { label, init } of COMPOSING_CASES) {
    const ev = dispatch(panel, new FakeEvent('keydown', { key: 'Escape', ...init }));
    assert.equal(closed, 0, `Escape (${label}) must not close MemoryEvidence panel`);
    assert.equal(panel.isConnected, true);
    assert.equal(ev.defaultPrevented, false);
  }

  dispatch(panel, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
  assert.equal(closed, 1, 'non-composing Escape closes MemoryEvidence panel');
  assert.equal(panel.isConnected, false);
});

// ------------------------------------------------------------ 4. EGDeskAgentCameraFollow

test('EGDeskAgentCameraFollow: capture Escape ignores composing events and yields follow on non-composing Escape', () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  const card = el('div', { id: 'card-1', class: 'egd-canvas-card' });
  doc.body.append(card);

  const stops = [];
  const ctrl = AgentCameraFollow.createAgentCameraFollowController({
    document: doc,
    mountRoot: doc.body,
    eventTarget: doc,
    getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    setCameraTarget: () => {},
    resolveCardElement: () => card,
    resolveCardRect: () => ({ x: 100, y: 100, width: 400, height: 300 }),
    onStop: (info) => stops.push(info),
    reducedMotion: true,
  });

  ctrl.attachInputListeners(doc);
  try {
    ctrl.startFollowing({ runId: 'run-ime-1', cardId: 'card-1', label: '확인 중' });
    assert.equal(ctrl.isFollowing(), true);

    for (const { label, init } of COMPOSING_CASES) {
      dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', ...init }));
      assert.equal(ctrl.isFollowing(), true, `Escape (${label}) must not yield camera follow`);
      assert.equal(stops.length, 0);
    }

    dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
    assert.equal(ctrl.isFollowing(), false, 'non-composing Escape yields camera follow');
    assert.equal(stops.length, 1);
  } finally {
    ctrl.detachInputListeners?.();
    ctrl.destroy?.();
  }
});

// ------------------------------------------------------------ 5. EGDeskBoardLifecycle

test('EGDeskBoardLifecycle.boardRowKeyAction: returns null while composing; keeps rename/delete/menu when not composing', () => {
  for (const { label, init } of COMPOSING_CASES) {
    assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'F2', ...init }), null, `F2 (${label})`);
    assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'Delete', ...init }), null, `Delete (${label})`);
    assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'Backspace', ...init }), null, `Backspace (${label})`);
    assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'F10', shiftKey: true, ...init }), null, `Shift+F10 (${label})`);
  }
  assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'F2' }), 'rename');
  assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'Delete' }), 'delete');
  assert.equal(BoardLifecycle.boardRowKeyAction({ key: 'F10', shiftKey: true }), 'actions');
});

// ------------------------------------------------------------ 6. EGDeskBriefSpatialCanvas

test('EGDeskBriefSpatialCanvas: drag onEscapeCancel ignores composing Escape and cancels on non-composing Escape', () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  const worldLayer = el('div', { id: 'world' });
  const edgeLayer = el('svg', { id: 'edges' });
  doc.body.append(edgeLayer, worldLayer);

  const ctrl = BriefSpatialCanvas.createSpatialBriefController({
    document: doc,
    worldLayer,
    edgeLayer,
    clientToWorld: (x, y) => ({ x, y }),
  });
  const brief = {
    version: '1.0',
    id: 'ime-spatial-1',
    title: 'Spatial IME',
    blocks: [
      { id: 'n1', type: 'callout', title: 'Node 1', tone: 'info', body: 'Body' },
    ],
  };

  try {
    ctrl.expand(brief, { anchorWorld: { x: 100, y: 100 } });
    const portEl = worldLayer.querySelector('.egd-spatial-brief-port')
      || worldLayer.querySelector('[data-port-side]');
    assert.ok(portEl, 'spatial node connection port should exist');

    const beforeListeners = doc.listeners.filter(l => l.type === 'keydown').length;
    dispatch(portEl, new FakeEvent('pointerdown', { button: 0, clientX: 50, clientY: 50, pointerId: 1 }));
    const duringListeners = doc.listeners.filter(l => l.type === 'keydown').length;
    assert.ok(duringListeners > beforeListeners, 'port drag session should install Escape cancel listener');

    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(doc, new FakeEvent('keydown', { key: 'Escape', ...init }));
      assert.equal(
        doc.listeners.filter(l => l.type === 'keydown').length,
        duringListeners,
        `Escape (${label}) must not cancel active spatial drag`,
      );
      assert.equal(ev.defaultPrevented, false);
    }

    const cancelEv = dispatch(doc, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
    assert.equal(cancelEv.defaultPrevented, true, 'non-composing Escape cancels spatial drag');
    assert.equal(
      doc.listeners.filter(l => l.type === 'keydown').length,
      beforeListeners,
      'drag listener removed after non-composing Escape cancel',
    );
  } finally {
    ctrl.destroy?.();
  }
});

// ------------------------------------------------------------ 7. EGDeskFocusStage & 8. EGDeskSideDock

test('EGDeskFocusStage & EGDeskSideDock: composing keys do not open/resize/move focus; non-composing keys work', () => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const canvas = el('div', { id: 'egd-canvas-layer' });
  const stageHost = el('div');
  doc.documentElement.append(canvas, stageHost);

  const switcher = FocusStage.createFocusCardSwitcher({
    window: win,
    document: doc,
    el,
    listCards: () => [
      { id: 'c1', label: '대화', current: true },
      { id: 'c2', label: '브라우저', current: false },
    ],
  });
  stageHost.append(switcher.buttonEl, switcher.menuEl);
  switcher.buttonEl.hidden = false;

  for (const { label, init } of COMPOSING_CASES) {
    const ev = dispatch(switcher.buttonEl, new FakeEvent('keydown', { key: 'ArrowDown', ...init }));
    assert.equal(switcher.isOpen(), false, `FocusCardSwitcher ArrowDown (${label}) must not open menu`);
    assert.equal(ev.defaultPrevented, false);
  }
  const evOpen = dispatch(switcher.buttonEl, new FakeEvent('keydown', { key: 'ArrowDown', keyCode: 40 }));
  assert.equal(switcher.isOpen(), true, 'non-composing ArrowDown opens FocusCardSwitcher menu');
  assert.equal(evOpen.defaultPrevented, true);
  switcher.dispose();

  const ratios = [];
  const split = FocusStage.createFocusSplitControls({
    window: win,
    document: doc,
    el,
    listCandidates: () => [{ id: 'c2', label: '브라우저' }],
    onRatioChange: (r) => ratios.push(r),
  });
  stageHost.append(split.buttonEl, split.menuEl, split.dividerEl);
  split.buttonEl.hidden = false;

  for (const { label, init } of COMPOSING_CASES) {
    const ev = dispatch(split.buttonEl, new FakeEvent('keydown', { key: 'ArrowDown', ...init }));
    assert.equal(split.isMenuOpen(), false, `FocusSplit toggle ArrowDown (${label}) must not open menu`);
    assert.equal(ev.defaultPrevented, false);
  }
  const evSplitOpen = dispatch(split.buttonEl, new FakeEvent('keydown', { key: 'ArrowDown', keyCode: 40 }));
  assert.equal(split.isMenuOpen(), true, 'non-composing ArrowDown opens FocusSplit menu');
  assert.equal(evSplitOpen.defaultPrevented, true);
  split.closeMenu({ restoreFocus: false });

  split.sync({
    visible: true,
    isSplit: true,
    splitRatio: 0.5,
    dividerRect: { left: 500, top: 0, width: 8, height: 800 },
    safeRect: { left: 0, width: 1000 },
  });
  for (const { label, init } of COMPOSING_CASES) {
    const ev = dispatch(split.dividerEl, new FakeEvent('keydown', { key: 'ArrowRight', ...init }));
    assert.equal(ratios.length, 0, `FocusSplit divider ArrowRight (${label}) must not resize`);
    assert.equal(ev.defaultPrevented, false);
  }
  const evResize = dispatch(split.dividerEl, new FakeEvent('keydown', { key: 'ArrowRight', keyCode: 39 }));
  assert.equal(ratios.length, 1, 'non-composing ArrowRight resizes split divider');
  assert.equal(evResize.defaultPrevented, true);
  split.dispose();

  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    onRequestCanvasHost: () => canvas,
  });
  const card1 = el('div', { id: 'dock-c1', class: 'egd-canvas-card' });
  const card2 = el('div', { id: 'dock-c2', class: 'egd-canvas-card' });
  canvas.append(card1, card2);
  dock.pinCard(card1, { label: '카드 1' });
  dock.pinCard(card2, { label: '카드 2' });

  const dockPanel = dock.getElement();
  assert.ok(dockPanel, 'SideDock panel mounted');
  const tabs = dockPanel.querySelectorAll('[role="tab"]');
  assert.equal(tabs.length, 2, 'SideDock rendered 2 tabs');
  const activeBefore = dock.activeEntry()?.id;
  const activeTab = tabs.find(t => t.getAttribute('aria-selected') === 'true') || tabs[0];
  activeTab.focus();

  for (const { label, init } of COMPOSING_CASES) {
    const ev = dispatch(activeTab, new FakeEvent('keydown', { key: 'ArrowRight', ...init }));
    assert.equal(dock.activeEntry()?.id, activeBefore, `SideDock tab ArrowRight (${label}) must not switch tab`);
    assert.equal(ev.defaultPrevented, false);
  }
  const evTab = dispatch(activeTab, new FakeEvent('keydown', { key: 'ArrowRight', keyCode: 39 }));
  assert.notEqual(dock.activeEntry()?.id, activeBefore, 'non-composing ArrowRight switches SideDock tab');
  assert.equal(evTab.defaultPrevented, true);
  dock.dispose?.();
});

// ------------------------------------------------------------ 9. EGDeskFileView

test('EGDeskFileView: composing keys do not switch tabs or click tree items; non-composing keys do', () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  const view = FileView.createEGDeskFileView({
    document: doc,
    service: {
      listDirectory: async () => ({ entries: [], nextCursor: null }),
      search: async () => ({ matches: [], truncated: false }),
      readFile: async () => ({ kind: 'text', text: '' }),
      createDraft: async () => ({}),
      updateDraft: async () => ({}),
      saveDraft: async () => ({}),
      saveAs: async () => ({}),
      diffDraft: async () => ({ hunks: [] }),
    },
    parts: {},
  });
  doc.body.append(view.element);
  try {
    const tablist = view.element.querySelector('[role="tablist"]');
    const tabs = tablist ? tablist.querySelectorAll('[role="tab"]') : [];
    assert.ok(tabs.length >= 2, 'file view tabs should exist');
    tabs[0].disabled = false;
    tabs[1].disabled = false;
    tabs[0].focus();

    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(tabs[0], new FakeEvent('keydown', { key: 'ArrowRight', ...init }));
      assert.equal(ev.defaultPrevented, false, `FileView tab ArrowRight (${label}) must be ignored`);
      assert.equal(doc.activeElement, tabs[0]);
    }

    const evRight = dispatch(tabs[0], new FakeEvent('keydown', { key: 'ArrowRight', keyCode: 39 }));
    assert.equal(evRight.defaultPrevented, true, 'non-composing ArrowRight switches FileView tab');
    assert.equal(doc.activeElement, tabs[1]);

    const tree = view.element.querySelector('[role="tree"]');
    assert.ok(tree, 'file tree should exist');
    for (let cur = tree; cur; cur = cur.parentNode) { if (cur.hidden) cur.hidden = false; }
    const itemA = el('li', { role: 'treeitem', tabindex: '0' }, 'a.txt');
    const itemB = el('li', { role: 'treeitem', tabindex: '-1' }, 'b.txt');
    tree.append(itemA, itemB);
    itemA.focus();

    for (const { label, init } of COMPOSING_CASES) {
      const evEnter = dispatch(itemA, new FakeEvent('keydown', { key: 'Enter', ...init }));
      const evDown = dispatch(itemA, new FakeEvent('keydown', { key: 'ArrowDown', ...init }));
      assert.equal(itemA.clickedCount, 0, `FileView tree Enter (${label}) must not click item`);
      assert.equal(doc.activeElement, itemA, `FileView tree ArrowDown (${label}) must not move focus`);
      assert.equal(evEnter.defaultPrevented, false);
      assert.equal(evDown.defaultPrevented, false);
    }

    const evTreeDown = dispatch(itemA, new FakeEvent('keydown', { key: 'ArrowDown', keyCode: 40 }));
    assert.equal(evTreeDown.defaultPrevented, true);
    assert.equal(doc.activeElement, itemB, 'non-composing ArrowDown moves tree focus');
    const evTreeEnter = dispatch(itemB, new FakeEvent('keydown', { key: 'Enter', keyCode: 13 }));
    assert.equal(evTreeEnter.defaultPrevented, true);
    assert.equal(itemB.clickedCount, 1, 'non-composing Enter clicks tree item');
  } finally {
    view.destroy?.();
  }
});

// ------------------------------------------------------------ 10. EGDeskSurfaceTerminal

test('EGDeskSurfaceTerminal: closeConfirm Escape ignores composing events and dismisses on non-composing Escape', () => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const host = el('div', { id: 'egd-canvas-layer' });
  doc.body.append(host);

  const names = [...terminalSource.match(/const \{([\s\S]*?)\} = deps;/)[1].matchAll(/\b[A-Za-z_]\w*\b/g)].map(m => m[0]);
  const deps = Object.fromEntries(names.map(n => [n, () => {}]));
  const frameWindow = {
    terminalAPI: {
      hostEventKey: '00000000-0000-4000-8000-000000000001',
      ptyId: 'pty-running',
      isConnected: () => true,
      focus: () => {},
      kill: async () => ({ ok: true }),
    },
  };
  Object.assign(deps, {
    TAG: 'ime-unit',
    el: (tag, props, ...kids) => {
      const n = el(tag, props, ...kids);
      if (tag === 'iframe') {
        n.contentWindow = frameWindow;
        n.src = props?.src || '';
        n.contentDocument = { documentURI: n.src };
      }
      return n;
    },
    allocCardSeq: () => 1,
    raiseCardZ: () => 5,
    state: { activeEntityId: null },
    boardCloseRequests: new Set(),
    RunResult: {
      extractErrorText: ErrorText.extractErrorText,
      summarizeRunResult: () => ({ outcome: 'passed', headline: '완료' }),
      renderRunResultCard: () => el('div'),
    },
    makeSourceRef: (kind, details) => ({ kind, ...details }),
    resolveCanvasCardPlacement: () => ({ x: 10, y: 20, width: 640, height: 400 }),
    spawnDeskWindowShell: (options) => {
      const root = el('div', { id: options.id, class: `egd-canvas-card egd-desk-window ${options.className || ''}` });
      const cleanups = [];
      const requestClose = () => { for (const fn of cleanups) fn(); root.remove(); return true; };
      const closeDot = el('span', { class: 'egd-card-dot egd-card-dot-close', onclick: ev => { ev.stopPropagation(); requestClose(); } });
      const identity = el('div', { class: 'egd-desk-window-identity' });
      const actions = el('div', { class: 'egd-desk-window-actions' });
      const topbar = el('div', { class: 'egd-card-topbar egd-desk-window-titlebar' }, closeDot, identity, actions);
      const header = el('div', { class: `egd-card-header ${options.headerClassName || ''}` }, topbar);
      const content = el('div', { class: `egd-card-body ${options.bodyClassName || ''}` });
      root.append(header, content);
      host.append(root);
      return { root, slots: { header, topbar, identity, actions, content }, requestClose, registerCleanup: fn => cleanups.push(fn) };
    },
  });

  const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const savedWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: doc });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win });
  try {
    const zone = SurfaceTerminal.createTerminalZone(deps);
    const card = zone.spawnTerminalCard({});
    const closeDot = card.querySelector('.egd-card-dot-close');
    const confirm = card.querySelector('.egd-terminal-close-confirm');
    assert.ok(closeDot && confirm, 'terminal close dot and confirm popover exist');

    // Click close dot on running terminal -> opens confirmation popover (hidden = false)
    closeDot.click();
    assert.equal(confirm.hidden, false, 'close confirm popover opens');

    for (const { label, init } of COMPOSING_CASES) {
      const ev = dispatch(confirm, new FakeEvent('keydown', { key: 'Escape', ...init }));
      assert.equal(confirm.hidden, false, `Escape (${label}) must keep terminal close confirm open`);
      assert.equal(ev.defaultPrevented, false);
    }

    const evReal = dispatch(confirm, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
    assert.equal(confirm.hidden, true, 'non-composing Escape dismisses terminal close confirm');
    assert.equal(evReal.defaultPrevented, true);
  } finally {
    if (savedDoc) Object.defineProperty(globalThis, 'document', savedDoc); else delete globalThis.document;
    if (savedWin) Object.defineProperty(globalThis, 'window', savedWin); else delete globalThis.window;
  }
});

// ------------------------------------------------------------ 11. EGDeskJointSpatialAuditView

test('EGDeskJointSpatialAuditView: dialog Escape ignores composing events and closes on non-composing Escape', () => {
  const { doc, el, dispatch, FakeEvent } = createMiniDom();
  const audit = JointSpatialAuditView.createJointAudit({
    document: doc,
    el,
    identity: () => 'me',
    getBoard: () => ({ epoch: 1, cards: [] }),
    byId: () => ({ id: 'proj-1', jointAccess: 1, members: [] }),
    describe: () => ['요약 한 줄'],
  });

  audit.open('b1');
  assert.equal(audit.isOpen(), true);
  const dialog = doc.getElementById('egd-joint-spatial-audit');
  assert.ok(dialog, 'joint audit dialog mounted');

  for (const { label, init } of COMPOSING_CASES) {
    dispatch(dialog, new FakeEvent('keydown', { key: 'Escape', ...init }));
    assert.equal(audit.isOpen(), true, `Escape (${label}) must keep joint audit dialog open`);
    assert.ok(doc.getElementById('egd-joint-spatial-audit'));
  }

  dispatch(dialog, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
  assert.equal(audit.isOpen(), false, 'non-composing Escape closes joint audit dialog');
  assert.equal(doc.getElementById('egd-joint-spatial-audit'), null);
});

// ------------------------------------------------------------ 12. eg-desk-surface.uc.js: showBoardScopeChooser

test('eg-desk-surface.uc.js showBoardScopeChooser (#egd-board-scope): composing Escape (isComposing & keyCode 229) keeps dialog open; non-composing Escape closes it', () => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();
  const trigger = el('button', { type: 'button' }, '새 보드');
  doc.body.append(trigger);
  trigger.focus();

  const fnSlice = sliceBetween(
    surfaceSource,
    '  function showBoardScopeChooser() {',
    '\n  // ── Round i (L64, flag EGDESK_BOARD_DRAW)',
  );

  const showBoardScopeChooser = new Function(
    'document', 'window', 'el', 'closeAgendaSwitcher', 'canSaveLocalBoardView',
    'cardKindForPersistence', 'presentationBadgeLabel', 'cardLabelForViewportRail',
    'saveCurrentAgendaState', 'newAgendaId', 'boardDoneNotice', 'jointUI',
    `${fnSlice}\nreturn showBoardScopeChooser;`,
  )(
    doc, win, el, () => {}, () => false,
    () => 'browser', () => '카드', () => '카드',
    () => ({ cards: [] }), () => 'agenda-1', () => {}, undefined,
  );

  const dialog = showBoardScopeChooser();
  const input = dialog.querySelector('input');
  assert.ok(dialog && input, 'board scope dialog and name input mounted');
  input.value = '새한글보드';

  for (const { label, init } of COMPOSING_CASES) {
    const ev = dispatch(input, new FakeEvent('keydown', { key: 'Escape', ...init }));
    assert.equal(dialog.isConnected, true, `Escape (${label}) must keep #egd-board-scope open`);
    assert.equal(input.value, '새한글보드', `Escape (${label}) must preserve typed Hangul text`);
    assert.equal(ev.defaultPrevented, false);
  }

  const evClose = dispatch(input, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
  assert.equal(evClose.defaultPrevented, true);
  assert.equal(dialog.isConnected, false, 'non-composing Escape closes #egd-board-scope');
  assert.equal(doc.activeElement, trigger, 'focus returns to trigger after closing #egd-board-scope');
});

// ------------------------------------------------------------ 13. eg-desk-surface.uc.js: handleArrowRowKeydown & tooltip hideOnKey

test('eg-desk-surface.uc.js arrow-row & tooltip capture listeners ignore composing keys and keep non-composing behavior', () => {
  const block = sliceBetween(
    surfaceSource,
    '  const ARROW_ROW_ROOTS = ',
    '\n  function boot() {',
  );
  const listeners = [];
  const win = {
    addEventListener: (type, fn, capture) => listeners.push({ type, fn, capture: !!capture }),
    removeEventListener: () => {},
  };
  const tipNode = { hidden: false, isConnected: true, style: {}, textContent: '도움말' };
  const doc = {
    activeElement: null,
    getElementById: (id) => (id === 'egd-key-tooltip' ? tipNode : null),
    documentElement: { appendChild() {}, querySelectorAll: () => [] },
  };
  const api = new Function(
    'ArrowRowNavigation', 'SurfaceKeys', 'window', 'document', 'el', 'MutationObserver', 'requestAnimationFrame',
    `${block}\nreturn { handleArrowRowKeydown, installArrowRowKeys };`,
  )(FocusNavigation, SurfaceKeys, win, doc, () => tipNode, class { observe() {} disconnect() {} }, () => 0);

  api.installArrowRowKeys();
  const focused = [];
  const root = { isConnected: true, items: [], querySelectorAll() { return this.items; } };
  const mkBtn = (name) => {
    const node = {
      name,
      disabled: false,
      tabIndex: 0,
      focus() { focused.push(name); },
      getAttribute: () => null,
      textContent: name,
      matches: (sel) => sel !== ':focus-visible',
      closest: (sel) => (sel.includes('#egd-dock') ? root : null),
      getClientRects: () => [{}],
    };
    root.items.push(node);
    return node;
  };
  const a = mkBtn('a');
  mkBtn('b');

  for (const { label, init } of COMPOSING_CASES) {
    const ev = { key: 'ArrowRight', target: a, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...init };
    api.handleArrowRowKeydown(ev);
    assert.deepEqual(focused, [], `ArrowRight (${label}) must not move arrow-row focus`);
    assert.equal(ev.defaultPrevented, false);
  }

  const evReal = { key: 'ArrowRight', target: a, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, isComposing: false, keyCode: 39 };
  api.handleArrowRowKeydown(evReal);
  assert.deepEqual(focused, ['b'], 'non-composing ArrowRight moves arrow-row focus');
  assert.equal(evReal.defaultPrevented, true);

  const captureKeydown = listeners.find(l => l.type === 'keydown' && l.capture);
  assert.ok(captureKeydown, 'tooltip capture keydown listener registered');
  for (const { label, init } of COMPOSING_CASES) {
    tipNode.hidden = false;
    captureKeydown.fn({ key: 'Escape', ...init });
    assert.equal(tipNode.hidden, false, `tooltip capture Escape (${label}) must not hide tooltip`);
  }
  tipNode.hidden = false;
  captureKeydown.fn({ key: 'Escape', isComposing: false, keyCode: 27 });
  assert.equal(tipNode.hidden, true, 'non-composing tooltip capture Escape hides tooltip');
});

// ------------------------------------------------------------ 14. eg-desk-surface.uc.js: Esc selection clear & Esc layer stack

test('eg-desk-surface.uc.js installEscapeLayers & egdesk.escClearSelection: composing Escape never closes layers or clears selection; non-composing respects layer-first then selection-clear', () => {
  const { win, doc, el, dispatch, FakeEvent } = createMiniDom();

  const selectionSlice = sliceBetween(
    surfaceSource,
    '  function setActiveEntity(entity) {',
    '\n  function viewportToCanvasPoint(',
  );
  const escHelperSlice = sliceBetween(
    surfaceSource,
    '  const ESC_CLEAR_SELECTION_PREF =',
    '\n  // ---- Escape layers (UX-06) ----',
  );
  const installSlice = sliceBetween(
    surfaceSource,
    '  function installEscapeLayers() {',
    '\n  installEscapeLayers();',
  );
  const readPrefSlice = sliceBetween(
    surfaceSource,
    '  function readSurfacePref(key) {',
    '\n  function writeSurfacePref(',
  );

  const state = { activeEntityId: 'card-1', selectedEntityIds: new Set(['card-1']), codex: {} };
  const card = el('div', { id: 'card-1', class: 'egd-canvas-card egd-entity-active egd-entity-selected' });
  const input = el('input', { type: 'text', class: 'egd-codex-input', value: '한글' });
  doc.body.append(card, input);

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  function registerEscapeLayer(layer) {
    const id = escapeLayers.push(layer);
    return () => { if (id) escapeLayers.remove(id); };
  }

  let modalOpen = true;
  const api = new Function(
    'window', 'document', 'state', 'EscapeLayerStack', 'escapeLayers', 'registerEscapeLayer',
    'SurfaceKeys', 'ChatFirstComposer', 'SpatialTour', 'servicesRef',
    'closeQuickSearch', 'closeFocusView', 'closeContextMenu', 'isInFocusView',
    'syncSelectionUI', 'notifySelectionChange', 'updateSelectionHUD', 'clearCanvasSelectionExtras',
    'syncWorldLayer', 'markDeskDirty', 'updateActiveEntityVisual',
    `let forwardingEscape = false;\n${readPrefSlice}\n${selectionSlice}\n${escHelperSlice}\n${installSlice}\nreturn { installEscapeLayers, clearCanvasSelectionByEsc };`,
  )(
    win, doc, state, EscapeLayerStack, escapeLayers, registerEscapeLayer,
    SurfaceKeys, ChatFirstComposer, SpatialTour, () => ({ prefs: { getStringPref: () => 'true' } }),
    () => {}, () => {}, () => {}, () => false,
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
  );

  api.installEscapeLayers();
  registerEscapeLayer({
    id: 'test-top-modal',
    kind: 'modal',
    isOpen: () => modalOpen,
    dismiss: () => { modalOpen = false; },
  });

  // 1) Inside text input while composing: neither modal closes nor selection clears
  input.focus();
  for (const { label, init } of COMPOSING_CASES) {
    dispatch(input, new FakeEvent('keydown', { key: 'Escape', ...init }));
    assert.equal(modalOpen, true, `input composing Escape (${label}) must not close top layer`);
    assert.equal(card.classList.contains('egd-entity-selected'), true, `input composing Escape (${label}) must not clear selection`);
  }

  // 2) On canvas body while composing: neither modal closes nor selection clears
  doc.activeElement = doc.body;
  for (const { label, init } of COMPOSING_CASES) {
    dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', ...init }));
    assert.equal(modalOpen, true, `canvas composing Escape (${label}) must not close top layer`);
    assert.equal(card.classList.contains('egd-entity-selected'), true, `canvas composing Escape (${label}) must not clear selection`);
  }

  // 3) First non-composing Escape on canvas closes top layer FIRST and keeps selection
  dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
  assert.equal(modalOpen, false, 'non-composing Escape closes top layer first');
  assert.equal(card.classList.contains('egd-entity-selected'), true, 'selection stays intact while top layer consumes Escape');

  // 4) Non-composing Escape inside text input still does NOT clear canvas selection (input owns Esc)
  input.focus();
  dispatch(input, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
  assert.equal(card.classList.contains('egd-entity-selected'), true, 'non-composing Escape inside text field must not clear canvas selection');

  // 5) Non-composing Escape on canvas with no open layer clears selection (egdesk.escClearSelection=true)
  doc.activeElement = doc.body;
  dispatch(doc.body, new FakeEvent('keydown', { key: 'Escape', keyCode: 27 }));
  assert.equal(card.classList.contains('egd-entity-selected'), false, 'non-composing Escape on canvas clears selection when flag is on');
  assert.equal(state.activeEntityId, null, 'activeEntityId cleared on non-composing Escape');
});

// ------------------------------------------------------------ 15. eg-desk-surface.uc.js: legacy switcher search & portable dialog guards

test('eg-desk-surface.uc.js legacy switcher search & portable dialog Escape handlers enforce isComposing || keyCode === 229', () => {
  const switcherBlock = sliceBetween(
    surfaceSource,
    "class: 'egd-agenda-switch-search-input',",
    "class: 'egd-agenda-switch-filters'",
  );
  assert.match(switcherBlock, /if \(ev\.isComposing \|\| ev\.keyCode === 229\) return;/);

  const onKeyMatch = switcherBlock.match(/onkeydown:\s*(\(ev\)\s*=>\s*\{[\s\S]*?\n\s*\}),/);
  assert.ok(onKeyMatch, 'expected switcher search onkeydown handler');
  const state = { agenda: { switcherQuery: '한글검색' } };
  let rerendered = 0;
  const onKeyDown = new Function('state', 'renderAgain', `return ${onKeyMatch[1]};`)(state, () => { rerendered += 1; });

  for (const { label, init } of COMPOSING_CASES) {
    const ev = { key: 'Escape', prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...init };
    onKeyDown(ev);
    assert.equal(state.agenda.switcherQuery, '한글검색', `switcher Escape (${label}) must not clear query`);
    assert.equal(rerendered, 0);
    assert.equal(ev.prevented, false);
  }
  const evReal = { key: 'Escape', isComposing: false, keyCode: 27, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  onKeyDown(evReal);
  assert.equal(state.agenda.switcherQuery, '', 'non-composing Escape clears switcher query');
  assert.equal(rerendered, 1);
  assert.equal(evReal.prevented, true);

  // Portable dialog Escape handler
  const portableBlock = sliceBetween(
    surfaceSource,
    "id: 'egd-portable-dialog'",
    'const flow = portableFlow();',
  );
  assert.match(portableBlock, /if \(ev\.isComposing \|\| ev\.keyCode === 229 \|\| ev\.key !== 'Escape'\) return;/);
  const pMatch = portableBlock.match(/panel\.addEventListener\('keydown',\s*(\(ev\)\s*=>\s*\{[\s\S]*?\n\s*\})\);/);
  assert.ok(pMatch, 'expected portable dialog keydown listener');
  let portableClosed = 0;
  const pHandler = new Function('closePortableDialog', `return ${pMatch[1]};`)(() => { portableClosed += 1; });

  for (const { label, init } of COMPOSING_CASES) {
    const ev = { key: 'Escape', prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...init };
    pHandler(ev);
    assert.equal(portableClosed, 0, `portable dialog Escape (${label}) must not close dialog`);
    assert.equal(ev.prevented, false);
  }
  const pReal = { key: 'Escape', isComposing: false, keyCode: 27, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } };
  pHandler(pReal);
  assert.equal(portableClosed, 1, 'non-composing Escape closes portable dialog');
  assert.equal(pReal.prevented, true);
});
