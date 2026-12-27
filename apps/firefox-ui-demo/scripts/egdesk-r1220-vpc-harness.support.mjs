import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as BridgePort from '../overlay/resources/EGDeskBridgePort.sys.mjs';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.resolve(HERE, '..');
export const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

export function flushMicrotasks(turns = 10) {
  let p = Promise.resolve();
  for (let i = 0; i < turns; i += 1) p = p.then(() => {});
  return p;
}

export function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export function createStrictMockDom() {
  let sinkViolations = 0;
  let activeElement = null;
  const byId = new Map();
  const windowListeners = new Map();

  const failSink = (kind) => {
    sinkViolations += 1;
    throw new Error(`Unsafe HTML sink invoked: ${kind}`);
  };

  function matchesSimple(node, sel) {
    let s = sel.trim();
    if (!s) return false;
    if (s.startsWith('#')) return node.id === s.slice(1);
    const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
    let m;
    while ((m = attrRe.exec(s))) {
      const [, attrName, attrVal] = m;
      const actual = attrName === 'type'
        ? (node.type || node.getAttribute('type'))
        : (attrName === 'value' ? (node.value || node.getAttribute('value')) : node.getAttribute(attrName));
      if (attrVal === undefined) {
        if (actual === null || actual === undefined) return false;
      } else if (actual !== attrVal) {
        return false;
      }
    }
    s = s.replace(attrRe, '');
    if (!s) return true;
    if (s.startsWith('.')) return s.split('.').filter(Boolean).every((c) => node.classList.contains(c));
    if (s.includes('.')) {
      const [tagPart, ...classes] = s.split('.');
      if (tagPart && node.localName !== tagPart.toLowerCase()) return false;
      return classes.every((c) => node.classList.contains(c));
    }
    return node.localName === s.toLowerCase();
  }

  function matchesSelector(node, selector) {
    for (const part of selector.split(',').map((p) => p.trim()).filter(Boolean)) {
      const tokens = part.split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        if (matchesSimple(node, tokens[0])) return true;
      } else if (tokens.length >= 2 && matchesSimple(node, tokens[tokens.length - 1])) {
        let cur = node.parentNode;
        let idx = tokens.length - 2;
        while (cur && idx >= 0) {
          if (matchesSimple(cur, tokens[idx])) idx -= 1;
          cur = cur.parentNode;
        }
        if (idx < 0) return true;
      }
    }
    return false;
  }

  function createElement(tag) {
    const localName = String(tag || 'div').toLowerCase();
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const dataset = {};
    let text = '';
    const classSet = () => new Set(String(node.className || '').split(/\s+/).filter(Boolean));

    const node = {
      nodeType: 1,
      localName,
      tagName: localName.toUpperCase(),
      id: '',
      className: '',
      type: localName === 'button' ? 'submit' : '',
      name: '',
      value: '',
      placeholder: '',
      rows: 1,
      checked: false,
      disabled: false,
      readOnly: false,
      hidden: false,
      selected: false,
      title: '',
      scrollTop: 0,
      scrollHeight: 400,
      clientHeight: 200,
      style: {},
      dataset,
      children,
      parentNode: null,
      get parentElement() { return this.parentNode; },
      ownerDocument: null,
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement || cur === doc.body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get firstChild() { return children[0] || null; },
      get textContent() { return children.length === 0 ? text : children.map((c) => c.textContent).join(''); },
      set textContent(v) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = String(v ?? '');
      },
      get innerHTML() { return ''; },
      set innerHTML(_v) { failSink('innerHTML'); },
      get outerHTML() { return ''; },
      set outerHTML(_v) { failSink('outerHTML'); },
      insertAdjacentHTML() { failSink('insertAdjacentHTML'); },
      classList: {
        contains(c) { return classSet().has(c); },
        add(...cs) {
          const s = classSet();
          for (const c of cs) if (c) s.add(c);
          node.className = Array.from(s).join(' ');
        },
        remove(...cs) {
          const s = classSet();
          for (const c of cs) s.delete(c);
          node.className = Array.from(s).join(' ');
        },
      },
      setAttribute(name, val) {
        const str = String(val);
        attrs.set(name, str);
        if (name === 'id') { node.id = str; byId.set(str, node); }
        if (name === 'class') node.className = str;
        if (name === 'title') node.title = str;
        if (name === 'hidden') node.hidden = true;
        if (name.startsWith('data-')) {
          dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = str;
        }
      },
      getAttribute(name) {
        if (name === 'id') return node.id || null;
        if (name === 'class') return node.className || null;
        if (name === 'title') return node.title || attrs.get('title') || null;
        return attrs.has(name) ? attrs.get(name) : null;
      },
      removeAttribute(name) {
        attrs.delete(name);
        if (name === 'id') { byId.delete(node.id); node.id = ''; }
        if (name === 'hidden') node.hidden = false;
        if (name.startsWith('data-')) {
          delete dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())];
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        child.ownerDocument = doc;
        children.push(child);
        if (child.id) byId.set(child.id, child);
        if (localName === 'select' && child.localName === 'option') {
          if (child.selected || !node.value) node.value = child.value;
        }
        return child;
      },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        child.ownerDocument = doc;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) {
          children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      remove() { if (node.parentNode) node.parentNode.removeChild(node); },
      replaceChildren(...next) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        for (const ch of next) node.appendChild(ch);
      },
      contains(target) { return target === node || children.some((c) => c.contains?.(target)); },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (matchesSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatchEvent(ev) {
        const evt = ev && typeof ev === 'object' ? ev : { type: String(ev || '') };
        evt.target = evt.target || node;
        evt.currentTarget = node;
        evt.preventDefault = evt.preventDefault || (() => { evt.defaultPrevented = true; });
        evt.stopPropagation = evt.stopPropagation || (() => { evt._stopped = true; });
        for (const fn of Array.from(listeners.get(evt.type) || [])) fn(evt);
        if (evt.bubbles && node.parentNode && !evt._stopped) node.parentNode.dispatchEvent(evt);
        return !evt.defaultPrevented;
      },
      click() {
        if (node.disabled) return;
        node.dispatchEvent({ type: 'click', bubbles: true });
        if (localName === 'button' && node.type === 'submit') {
          let cur = node.parentNode;
          while (cur) {
            if (cur.localName === 'form') {
              cur.dispatchEvent({ type: 'submit', bubbles: true });
              break;
            }
            cur = cur.parentNode;
          }
        }
      },
      focus() { activeElement = node; },
      scrollIntoView() {},
    };
    return node;
  }

  let doc = null;
  const documentElement = createElement('html');
  const body = createElement('body');
  doc = {
    documentElement,
    body,
    get activeElement() { return activeElement; },
    set activeElement(el) { activeElement = el; },
    createElement,
    getElementById: (id) => {
      const hit = byId.get(id);
      return (hit && hit.isConnected) ? hit : documentElement.querySelector(`#${id}`);
    },
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  documentElement.ownerDocument = doc;
  body.ownerDocument = doc;
  documentElement.appendChild(body);

  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const win = {
    document: doc,
    CustomEvent,
    navigator: { clipboard: { writeText: async () => {} } },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { windowListeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      for (const fn of Array.from(windowListeners.get(ev.type) || [])) fn(ev);
      return true;
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (fn) => { fn(Date.now()); return 1; },
    cancelAnimationFrame() {},
  };
  doc.defaultView = win;
  return { doc, win, body, documentElement, getSinkViolations: () => sinkViolations };
}

export function createVpcSandbox({ dom, fetchImpl, setTimeoutImpl, clearTimeoutImpl }) {
  const vpcStart = SURFACE_JS.indexOf('  // Calm Virtual PC host state & P15 provenance helper');
  const vpcEnd = SURFACE_JS.indexOf('  async function syncVisualBriefFromBridge', vpcStart);
  assert.ok(vpcStart > 0 && vpcEnd > vpcStart);
  const vpcSlice = SURFACE_JS.slice(vpcStart, vpcEnd);

  const hud = dom.doc.createElement('div');
  hud.setAttribute('id', 'egd-hud');
  const hudBody = dom.doc.createElement('div');
  hudBody.setAttribute('id', 'egd-hud-body');
  hud.appendChild(hudBody);
  dom.body.appendChild(hud);

  const rail = dom.doc.createElement('div');
  rail.setAttribute('id', 'egd-desk-rail');
  const railLeft = dom.doc.createElement('div');
  railLeft.className = 'egd-rail-left';
  rail.appendChild(railLeft);
  dom.body.appendChild(rail);

  const state = {
    hudOpen: true,
    hudApp: 'chat',
    activeAgendaId: 'agenda-default',
    codex: { chatDockMode: 'drawer' },
  };
  const escapeStack = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });

  const sandbox = {
    window: dom.win,
    document: dom.doc,
    navigator: dom.win.navigator,
    CustomEvent: dom.win.CustomEvent,
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Promise,
    JSON,
    RegExp,
    Error,
    URL,
    URLSearchParams,
    encodeURIComponent,
    decodeURIComponent,
    setTimeout: setTimeoutImpl || ((fn, ms) => {
      const h = globalThis.setTimeout(fn, ms);
      h?.unref?.();
      return h;
    }),
    clearTimeout: clearTimeoutImpl || globalThis.clearTimeout,
    state,
    BRIDGE_PORT_MODULE: BridgePort,
    ESCAPE_LAYER_STACK: EscapeLayerStack,
    TextSanitizer,
    deskBridgeFetchJson: async (endpoint, opts = {}) => (opts.fetchImpl || fetchImpl)(endpoint, opts),
    boardNotice: () => {},
    escapeLayers: escapeStack,
  };

  vm.runInNewContext(vpcSlice, sandbox);
  return { vpcHost: state.vpcHost, state, hud, hudBody, railLeft };
}
