/**
 * egdesk-wave52r-audit-and-firefox-fixes.test.mjs
 *
 * Wave 52R Red->Green Verification Suite covering ALL 8 6th-Blind-Audit Findings
 * (#W52R-1..#W52R-8) + ALL 3 Real-Firefox Regressions (#D15-1..#D15-3):
 *   - #W52R-1: Lone-surrogate secret smuggling stripped before clipWellFormedText / toWellFormedString
 *              in sanitizeContextTitle() and wellFormedDeep().
 *   - #W52R-2: toggleHUD('chat') under active VPC when Owner chatDockMode==='canvas' opens #egd-hud
 *              for VPC without focusing/clobbering Owner's canvas chat card or mounting duplicate Codex.
 *   - #W52R-3: chatView.syncDrawer() in #egd-hud sibling mode respects active non-chat HUD apps
 *              ('files' | 'board' | 'ontology'), keeping #egd-hud-body visible & #egd-hud-vpc-body hidden.
 *   - #W52R-4: VPC Manager always attaches capture-phase Tab trap on window/document regardless of
 *              escapeLayers (cleaning up on closeManager, not hijacking Escape when hasEscapeStack),
 *              and renderManagerBody() recovers lost focus cleanly to newly rendered inline controls.
 *   - #W52R-5: Mutating /v1/desk/arrange|connect|annotate|choreograph postBoardScope enforces
 *              checkOfflineActive:false so stale offline snapshot never bypasses live board verification.
 *   - #W52R-6: readVpcThreadHistoryReadOnly projects rowid AS "_egdesk_rowid" as deterministic final
 *              tie-breaker on ALL messages ordering branches, and guards native_messages so older rows
 *              never overwrite newer rows.
 *   - #W52R-7: POST /v1/desk/visual-audit re-verifies VPC lease after await readBody() before
 *              dispatchSurfaceRpc('audit_visual'); GET /v1/desk/inspect records deny audit receipts
 *              when VPC headers are invalid.
 *   - #W52R-8: setActiveHost() increments openSourceSeq when !suppressHostChangeSync, invalidating
 *              in-flight chatView.openSource() navigations.
 *   - #D15-1:  assignFlowDiagramRows folds mostly-linear 5+ rank graphs (branchingRankCount <= 1 &&
 *              maxRankWidth <= 2, e.g. Wave 20 7-node cyclic architecture graph) into compact serpentine
 *              bands while preserving 6 layered rows for Wave 44/52 8-node branching DAGs; renderVisualWidget
 *              sets SVG minWidth ONLY when layout.width > 1148 so normal diagrams have 0px horizontal clip.
 *   - #D15-2:  runWidgetPostPlacementSelfAudit returns { selfAudit: null, autoRepaired: false }
 *              immediately when isCardFullscreen(targetCard) is true so fullscreen cards never drift.
 *   - #D15-3:  chatView.syncDrawer() for the SAME already-mounted activeHost preserves existing
 *              .egd-vpc-chat-overlay / threads / messages DOM while refreshing in the background
 *              (zero blank flash across Bridge SSE reconnect / cold restart).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';
import { createDeskToolsHttpHandler } from '../helper/egdesk-desk-tools-http.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const DEFAULT_ROUND_TMP = os.tmpdir();

function resolvePrivateTmpBase() {
  for (const dir of [process.env.TMPDIR, DEFAULT_ROUND_TMP, os.tmpdir()]) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        return fs.realpathSync.native(dir);
      }
    } catch {}
  }
  return fs.realpathSync.native(os.tmpdir());
}

function makePrivateTmpDir(t, prefix = 'egdesk-w52r-') {
  const base = resolvePrivateTmpBase();
  const raw = fs.mkdtempSync(path.join(base, prefix));
  const canonical = fs.realpathSync.native(raw);
  fs.chmodSync(canonical, 0o700);
  t.after(() => {
    try {
      const real = fs.existsSync(canonical) ? fs.realpathSync.native(canonical) : canonical;
      assert.ok(path.basename(real).startsWith(prefix));
      fs.rmSync(real, { recursive: true, force: true });
    } catch {}
  });
  return canonical;
}

function extractFunctionSlice(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `Could not locate ${signature}`);
  const headerLineEnd = src.indexOf('\n', start);
  const braceStart = src.lastIndexOf('{', headerLineEnd);
  assert.ok(braceStart > start, `Could not locate opening brace for ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = braceStart; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (escaped) { escaped = false; continue; }
    if (inSingle || inDouble || inTemplate) {
      if (ch === '\\') { escaped = true; continue; }
      if (inSingle && ch === "'") inSingle = false;
      else if (inDouble && ch === '"') inDouble = false;
      else if (inTemplate && ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function block for ${signature}`);
}

function createMockDom() {
  let activeElement = null;
  const windowListeners = new Map();
  const docListeners = new Map();

  function matchesSimpleSelector(node, sel) {
    const s = sel.trim();
    if (!s) return false;
    if (s.startsWith('#')) return node.id === s.slice(1);
    const attrMatch = s.match(/^([.a-zA-Z0-9_-]*)\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const [, base, attrName, attrVal] = attrMatch;
      if (base && !matchesSimpleSelector(node, base)) return false;
      const actual = node.getAttribute(attrName);
      if (attrVal === undefined) return actual !== null;
      return actual === attrVal;
    }
    if (s.startsWith('.')) {
      const classes = s.split('.').filter(Boolean);
      return classes.every((c) => node.classList.contains(c));
    }
    if (s.includes('.')) {
      const [tagPart, ...classes] = s.split('.');
      if (tagPart && node.localName !== tagPart.toLowerCase()) return false;
      return classes.every((c) => node.classList.contains(c));
    }
    return node.localName === s.toLowerCase();
  }

  function matchesSelector(node, selector) {
    const parts = selector.split(',').map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      if (part.includes('>')) {
        const segs = part.split('>').map((x) => x.trim()).filter(Boolean);
        if (segs.length === 2) {
          if (matchesSimpleSelector(node, segs[1]) && node.parentNode && matchesSimpleSelector(node.parentNode, segs[0])) {
            return true;
          }
          continue;
        }
      }
      const tokens = part.split(/\s+/).filter(Boolean);
      if (tokens.length === 1) {
        if (matchesSimpleSelector(node, tokens[0])) return true;
      } else if (tokens.length >= 2) {
        if (!matchesSimpleSelector(node, tokens[tokens.length - 1])) continue;
        let cur = node.parentNode;
        let idx = tokens.length - 2;
        while (cur && idx >= 0) {
          if (matchesSimpleSelector(cur, tokens[idx])) idx -= 1;
          cur = cur.parentNode;
        }
        if (idx < 0) return true;
      }
    }
    return false;
  }

  function createStyleObj() {
    const props = new Map();
    const toCss = (k) => String(k).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    const obj = {
      setProperty(k, v) { props.set(toCss(k), String(v)); },
      getPropertyValue(k) { return props.get(toCss(k)) || ''; },
      removeProperty(k) { props.delete(toCss(k)); },
    };
    return new Proxy(obj, {
      set(target, prop, value) {
        if (typeof prop === 'string' && !(prop in target)) {
          props.set(toCss(prop), String(value));
          return true;
        }
        target[prop] = value;
        return true;
      },
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop === 'string') return props.get(toCss(prop)) || '';
        return undefined;
      },
    });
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
      type: '',
      name: '',
      value: '',
      checked: false,
      disabled: false,
      readOnly: false,
      required: false,
      hidden: false,
      rows: 2,
      placeholder: '',
      parentNode: null,
      children,
      dataset,
      style: createStyleObj(),
      get firstChild() { return children[0] || null; },
      get nextSibling() {
        if (!node.parentNode) return null;
        const sibs = node.parentNode.children || [];
        const i = sibs.indexOf(node);
        return i >= 0 && i + 1 < sibs.length ? sibs[i + 1] : null;
      },
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement || cur === doc.body) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get textContent() {
        if (children.length === 0) return text;
        return children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = String(v ?? '');
      },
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
        toggle(c, force) {
          const s = classSet();
          const has = s.has(c);
          const next = force !== undefined ? Boolean(force) : !has;
          if (next) s.add(c); else s.delete(c);
          node.className = Array.from(s).join(' ');
          return next;
        },
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') node.id = val;
        if (key === 'class') node.className = val;
        if (key === 'type') node.type = val;
        if (key === 'name') node.name = val;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = val;
        }
      },
      getAttribute(k) {
        const key = String(k);
        if (key === 'id' && node.id) return node.id;
        if (key === 'class' && node.className) return node.className;
        if (key === 'name' && node.name) return node.name;
        if (key === 'type' && node.type) return node.type;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          if (Object.hasOwn(dataset, camel)) return String(dataset[camel]);
        }
        return attrs.has(key) ? attrs.get(key) : null;
      },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      appendChild(ch) {
        if (ch.parentNode && typeof ch.remove === 'function') ch.remove();
        ch.parentNode = node;
        children.push(ch);
        return ch;
      },
      insertBefore(ch, ref) {
        if (ch.parentNode && typeof ch.remove === 'function') ch.remove();
        ch.parentNode = node;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, ch);
        else children.push(ch);
        return ch;
      },
      removeChild(ch) {
        const i = children.indexOf(ch);
        if (i >= 0) {
          children.splice(i, 1);
          ch.parentNode = null;
        }
        return ch;
      },
      replaceChildren(...next) {
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
        text = '';
        for (const ch of next) if (ch) node.appendChild(ch);
      },
      remove() {
        if (!node.parentNode) return;
        node.parentNode.removeChild(node);
      },
      replaceWith(next) {
        if (!node.parentNode) return;
        const p = node.parentNode;
        const i = p.children.indexOf(node);
        if (i >= 0) {
          next.parentNode = p;
          p.children.splice(i, 1, next);
          node.parentNode = null;
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatchEvent(ev) {
        const eventObj = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        if (!eventObj.target) eventObj.target = node;
        if (typeof eventObj.preventDefault !== 'function') {
          eventObj.defaultPrevented = false;
          eventObj.preventDefault = () => { eventObj.defaultPrevented = true; };
        }
        if (typeof eventObj.stopPropagation !== 'function') {
          eventObj._stopped = false;
          eventObj.stopPropagation = () => { eventObj._stopped = true; };
        }
        const list = listeners.get(eventObj.type) || [];
        for (const fn of [...list]) fn(eventObj);
        return !eventObj.defaultPrevented;
      },
      click() {
        if (node.disabled) return;
        const ev = {
          type: 'click',
          target: node,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() {},
        };
        if (typeof node.onclick === 'function') node.onclick(ev);
        node.dispatchEvent(ev);
      },
      focus() { activeElement = node; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (root) => {
          for (const ch of root.children || []) {
            if (matchesSelector(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) {
        return node.querySelectorAll(sel)[0] || null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 640, bottom: 480, width: 640, height: 480 };
      },
    };
    return node;
  }

  const doc = {
    documentElement: null,
    body: null,
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement,
    createElementNS(_ns, tag) { return createElement(tag); },
    createTextNode(t) { return { nodeType: 3, textContent: String(t ?? '') }; },
    getElementById(id) {
      const walk = (root) => {
        if (!root) return null;
        if (root.id === id) return root;
        for (const ch of root.children || []) {
          const hit = walk(ch);
          if (hit) return hit;
        }
        return null;
      };
      return walk(doc.documentElement);
    },
    querySelectorAll(sel) { return doc.documentElement.querySelectorAll(sel); },
    querySelector(sel) { return doc.documentElement.querySelector(sel); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      const list = docListeners.get(ev.type) || [];
      for (const fn of [...list]) fn(ev);
      return true;
    },
  };
  doc.documentElement = createElement('html');
  doc.body = createElement('body');
  doc.documentElement.appendChild(doc.body);

  const win = {
    document: doc,
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1' }; },
    addEventListener(type, fn, capture = false) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push({ fn, capture: Boolean(capture) });
    },
    removeEventListener(type, fn, capture = false) {
      const list = windowListeners.get(type);
      if (!list) return;
      const i = list.findIndex((item) => item.fn === fn && item.capture === Boolean(capture));
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      const eventObj = ev && typeof ev === 'object' ? ev : { type: String(ev) };
      if (typeof eventObj.preventDefault !== 'function') {
        eventObj.defaultPrevented = false;
        eventObj.preventDefault = () => { eventObj.defaultPrevented = true; };
      }
      if (typeof eventObj.stopPropagation !== 'function') {
        eventObj._stopped = false;
        eventObj.stopPropagation = () => { eventObj._stopped = true; };
      }
      const list = windowListeners.get(eventObj.type) || [];
      for (const entry of [...list]) entry.fn(eventObj);
      return !eventObj.defaultPrevented;
    },
    getListenerCount(type) {
      return (windowListeners.get(type) || []).length;
    },
  };
  return { doc, win };
}

class MockCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = Boolean(init.bubbles);
    this.defaultPrevented = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() {}
}

function buildVpcOverlayRuntime({
  doc,
  win,
  deskBridgeFetchJsonImpl = null,
  toggleHudSpy = null,
  escapeLayers = undefined,
  stateExtra = {},
} = {}) {
  const startMarker = '  // Calm Virtual PC host state & P15 provenance helper';
  const endMarker = '  async function syncVisualBriefFromBridge';
  const start = SURFACE_JS.indexOf(startMarker);
  const end = SURFACE_JS.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, 'state.vpcHost IIFE markers must exist');
  const vpcBlock = SURFACE_JS.slice(start, end);

  const state = { hudOpen: false, hudApp: null, agenda: { activeAgendaId: 'board-alpha' }, ...stateExtra };
  const ctx = {
    state,
    document: doc,
    window: win,
    CustomEvent: MockCustomEvent,
    sanitizeInspectText: (s) => TextSanitizer.redactLocalPathsInSnippet(TextSanitizer.redactSensitiveText(String(s || ''))),
    ...(deskBridgeFetchJsonImpl ? { deskBridgeFetchJson: deskBridgeFetchJsonImpl } : {}),
    ...(toggleHudSpy ? { toggleHUD: toggleHudSpy } : {}),
    ...(escapeLayers !== undefined ? { escapeLayers } : {}),
  };
  vm.runInNewContext(vpcBlock, ctx);
  return { state, vpcHost: state.vpcHost };
}

async function startHttpTestServer(t, handlerFn) {
  let boundPort = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${boundPort}`);
    const handled = await handlerFn(req, res, url, boundPort);
    if (!handled) sendJson(res, 404, { ok: false, error: 'Not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  boundPort = server.address().port;
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return {
    port: boundPort,
    async request(method, pathname, body, headers = {}) {
      const init = {
        method,
        headers: {
          Host: `127.0.0.1:${boundPort}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
      };
      if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
      const res = await fetch(`http://127.0.0.1:${boundPort}${pathname}`, init);
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: res.status, text, json };
    },
  };
}

// ============================================================================
// 1. #W52R-1: Lone-surrogate secret smuggling in sanitizeContextTitle & wellFormedDeep
// ============================================================================

test('#W52R-1: sanitizeContextTitle and sanitizeCanvasContext redact lone-surrogate smuggled secrets while preserving emoji', () => {
  const smuggledSk = 'sk-\uD800abcdefghijklmno123';
  const smuggledKr = '비밀\uD800번호: topsecret99';
  const smuggledBearer = 'Bearer\uD800eyJhbGciOiJIUzI1NiJ9';

  const outSk = TextSanitizer.sanitizeContextTitle(smuggledSk);
  assert.equal(outSk.includes('abcdefghijklmno123'), false, `sk lone-surrogate secret must be redacted (got ${JSON.stringify(outSk)})`);
  assert.equal(outSk.includes('\uFFFD'), false, 'lone surrogate must not turn into U+FFFD before redaction');
  assert.ok(outSk.includes('[redacted]'), `expected [redacted] in ${JSON.stringify(outSk)}`);

  const outKr = TextSanitizer.sanitizeContextTitle(smuggledKr);
  assert.equal(outKr.includes('topsecret99'), false, `Korean lone-surrogate secret must be redacted (got ${JSON.stringify(outKr)})`);
  assert.ok(outKr.includes('[redacted]'), `expected [redacted] in ${JSON.stringify(outKr)}`);

  const outBearer = TextSanitizer.sanitizeContextTitle(smuggledBearer);
  assert.equal(outBearer.includes('eyJhbGciOiJIUzI1NiJ9'), false, `Bearer lone-surrogate secret must be redacted (got ${JSON.stringify(outBearer)})`);
  assert.ok(outBearer.includes('[redacted]'), `expected [redacted] in ${JSON.stringify(outBearer)}`);

  // sanitizeCanvasContext invokes both sanitizeContextTitle & wellFormedDeep(..., scrubSecrets=true)
  const ctxSnap = TextSanitizer.sanitizeCanvasContext({
    board: { id: 'board-1', title: `🚀 ${smuggledSk}` },
    cards: [
      { cardId: 'card-1', kind: 'note', title: `${smuggledKr} | ${smuggledBearer}` },
    ],
    capturedAt: Date.now(),
  });
  assert.equal(ctxSnap.ok, true);
  assert.ok(ctxSnap.board.title.includes('🚀'), 'valid emoji surrogate pair must be preserved');
  assert.equal(ctxSnap.board.title.includes('abcdefghijklmno123'), false, 'board title secret must be redacted');
  assert.equal(ctxSnap.cards[0].title.includes('topsecret99'), false, 'card title Korean secret must be redacted');
  assert.equal(ctxSnap.cards[0].title.includes('eyJhbGciOiJIUzI1NiJ9'), false, 'card title Bearer secret must be redacted');

  // Direct verification that wellFormedDeep passes raw string directly to maskExtendedSecrets
  const sanitizerSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskTextSanitizer.sys.mjs'), 'utf8');
  const wfSlice = extractFunctionSlice(sanitizerSrc, 'function wellFormedDeep(');
  const wfFn = vm.runInNewContext(
    `${wfSlice}\nwellFormedDeep`,
    {
      maskExtendedSecrets: TextSanitizer.maskExtendedSecrets,
      toWellFormedString: (s) => String(s).toWellFormed(),
    },
  );
  const deepRes = wfFn({ a: smuggledSk, b: smuggledKr, c: '🚀 safe' }, true, '[redacted]');
  assert.equal(deepRes.a.includes('abcdefghijklmno123'), false, 'wellFormedDeep must redact lone-surrogate sk token');
  assert.equal(deepRes.b.includes('topsecret99'), false, 'wellFormedDeep must redact lone-surrogate Korean secret');
  assert.equal(deepRes.c, '🚀 safe', 'wellFormedDeep preserves valid emoji');
});

// ============================================================================
// 2. #W52R-2: toggleHUD('chat') under active VPC when Owner chatDockMode==='canvas'
// ============================================================================

test('#W52R-2: toggleHUD("chat") under active VPC opens #egd-hud without focusing/clobbering Owner canvas chat card or mounting duplicate Codex', () => {
  const { doc } = createMockDom();
  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  hud.classList.add('egd-hud-hidden');
  hud._drawerFocus = true;
  const titleEl = doc.createElement('div');
  titleEl.className = 'egd-hud-title';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(titleEl);
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const ownerChatCard = doc.createElement('div');
  ownerChatCard.id = 'card-owner-chat';
  doc.body.appendChild(ownerChatCard);

  let activeHost = 'vpc:demo-01';
  let setActiveEntityCalls = 0;
  let mountCodexCalls = 0;
  let syncDrawerCalls = 0;
  let unlockCalls = 0;

  const state = {
    hudOpen: false,
    hudApp: null,
    codex: {
      chatDockMode: 'canvas',
      chatCardEntityId: 'card-owner-chat',
      hudView: 'conversation',
    },
    codexBridge: { openHudHome() {} },
    vpcHost: {
      OWNER_HOST_ID: 'pc:owner',
      getActiveHost: () => activeHost,
      chatView: {
        syncDrawer() { syncDrawerCalls += 1; },
      },
    },
  };

  const toggleSrc = extractFunctionSlice(SURFACE_JS, '  function toggleHUD(');
  const toggleHUD = vm.runInNewContext(`${toggleSrc}\ntoggleHUD`, {
    state,
    document: doc,
    cardZ: 10,
    revealPresentationHiddenHud: () => false,
    drawerReuseOn: () => false,
    drawerFocusLock(_h, _b, lock) { if (lock === false) unlockCalls += 1; },
    setActiveEntity() { setActiveEntityCalls += 1; },
    syncHudViewportFit() {},
    syncMaximizeHudAfterToggle() {},
    getCodexThreadById: () => null,
    mountCodexHUD() { mountCodexCalls += 1; },
    detachCodexChatFromHud() {},
    el: (tag) => doc.createElement(tag),
  });

  // Under active VPC host, toggleHUD('chat') MUST open #egd-hud for VPC without touching Owner's canvas chat card!
  toggleHUD('chat', '대화');
  assert.equal(setActiveEntityCalls, 0, 'must NOT focus Owner canvas chat card while VPC host is active');
  assert.equal(state.hudOpen, true, 'must open #egd-hud for VPC chat');
  assert.equal(state.hudApp, 'chat', 'state.hudApp must be "chat"');
  assert.equal(hud.classList.contains('egd-hud-hidden'), false, '#egd-hud must be visible');
  assert.equal(unlockCalls, 1, 'must unlock drawer focus');
  assert.equal(state.codex.chatDockMode, 'canvas', 'must NOT clobber Owner chatDockMode');
  assert.equal(state.codex.chatCardEntityId, 'card-owner-chat', 'must NOT clobber Owner chatCardEntityId');
  assert.equal(mountCodexCalls, 0, 'must NOT mount duplicate Owner Codex instance');
  assert.equal(syncDrawerCalls, 1, 'must invoke state.vpcHost.chatView.syncDrawer()');

  // Owner parity: switching back to pc:owner keeps canvas-chat focus behavior intact
  state.hudOpen = false;
  state.hudApp = null;
  hud.classList.add('egd-hud-hidden');
  activeHost = 'pc:owner';
  toggleHUD('chat', '대화');
  assert.equal(setActiveEntityCalls, 1, 'under pc:owner, toggleHUD("chat") must still focus Owner canvas chat card');
  assert.equal(state.hudOpen, false, 'under pc:owner with canvas chat, #egd-hud remains closed');
});

// ============================================================================
// 3. #W52R-3: chatView.syncDrawer() never hides active non-chat HUD ('files'|'board'|'ontology')
// ============================================================================

test('#W52R-3: chatView.syncDrawer() in #egd-hud sibling mode preserves active non-chat HUD apps', async () => {
  const { doc, win } = createMockDom();
  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hudBody.textContent = '파일 패널 내용';
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const mockFetch = async (endpoint) => {
    if (endpoint.includes('/threads')) {
      return { ok: true, status: 'active', threads: [{ clientThreadId: 'th-1', title: '테스트', messageCount: 1 }] };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'user', text: '안녕' }] };
    }
    return { ok: true, sessions: [{ vpcId: 'vpc:hud-guard', label: '가드 테스트', status: 'active' }] };
  };

  const rt = buildVpcOverlayRuntime({
    doc,
    win,
    deskBridgeFetchJsonImpl: mockFetch,
    stateExtra: { hudOpen: true, hudApp: 'files' },
  });

  // Switch to VPC while 'files' HUD is open -> syncDrawer MUST keep hudBody visible and vpcBody hidden
  rt.vpcHost.setActiveHost('vpc:hud-guard');
  await rt.vpcHost.chatView.syncDrawer();
  assert.equal(hudBody.hidden, false, '#egd-hud-body MUST remain visible while hudApp === "files"');
  const vpcBodyBefore = doc.getElementById('egd-hud-vpc-body');
  if (vpcBodyBefore) {
    assert.equal(vpcBodyBefore.hidden, true, '#egd-hud-vpc-body MUST remain hidden while hudApp === "files"');
  }

  // Open 'chat' HUD -> now VPC sibling container becomes visible and mounts overlay
  rt.state.hudApp = 'chat';
  await rt.vpcHost.chatView.syncDrawer();
  const vpcBodyChat = doc.getElementById('egd-hud-vpc-body');
  assert.ok(vpcBodyChat, '#egd-hud-vpc-body should exist when chat HUD is active');
  assert.equal(hudBody.hidden, true, '#egd-hud-body hides when VPC chat HUD is active');
  assert.equal(vpcBodyChat.hidden, false, '#egd-hud-vpc-body is visible when VPC chat HUD is active');

  // Switch HUD to 'board' or 'ontology' and trigger syncDrawer() (e.g. SSE reconnect) -> MUST unhide hudBody & hide vpcBody!
  for (const app of ['board', 'ontology']) {
    rt.state.hudApp = app;
    await rt.vpcHost.chatView.syncDrawer();
    assert.equal(hudBody.hidden, false, `#egd-hud-body MUST be visible when hudApp === "${app}"`);
    assert.equal(vpcBodyChat.hidden, true, `#egd-hud-vpc-body MUST be hidden when hudApp === "${app}"`);
  }
});

// ============================================================================
// 4. #W52R-4: Manager always traps Tab on window capture + renderManagerBody focus recovery
// ============================================================================

test('#W52R-4: VPC Manager traps Tab on window capture even with escapeLayers active & recovers focus on renderManagerBody()', async () => {
  const { doc, win } = createMockDom();
  const bgBtn = doc.createElement('button');
  bgBtn.className = 'egd-bg-canvas-btn';
  bgBtn.textContent = '배경 버튼';
  doc.body.appendChild(bgBtn);

  const pushedLayers = [];
  const removedLayerIds = [];
  let layerCounter = 0;
  const mockEscapeLayers = {
    push(layer) {
      const id = `layer-${++layerCounter}`;
      pushedLayers.push({ id, layer });
      return id;
    },
    remove(id) {
      removedLayerIds.push(id);
    },
  };

  const mockFetch = async () => ({
    ok: true,
    sessions: [
      {
        vpcId: 'vpc:focus-01',
        label: '포커스 테스트',
        status: 'active',
        leaseRevision: 1,
        lease: { allowTools: ['file_read'] },
      },
    ],
  });

  const rt = buildVpcOverlayRuntime({
    doc,
    win,
    deskBridgeFetchJsonImpl: mockFetch,
    escapeLayers: mockEscapeLayers,
  });

  const beforeListeners = win.getListenerCount('keydown');
  await rt.vpcHost.openManager({ triggerEl: bgBtn });
  assert.equal(pushedLayers.length, 1, 'escapeLayers.push must be used when available');
  assert.equal(win.getListenerCount('keydown'), beforeListeners + 1, 'window capture keydown listener MUST attach even when hasEscapeStack is true');

  const panel = doc.querySelector('.egd-vpc-manager-panel');
  assert.ok(panel);

  // Move focus OUTSIDE dialog (simulating focus slip to background button) -> window capture Tab MUST pull focus back into dialog!
  bgBtn.focus();
  assert.equal(doc.activeElement, bgBtn);
  const tabOutsideEv = { type: 'keydown', key: 'Tab', shiftKey: false };
  win.dispatchEvent(tabOutsideEv);
  assert.equal(tabOutsideEv.defaultPrevented, true, 'Tab while focus is outside modal must be intercepted by window capture');
  assert.equal(panel.contains(doc.activeElement), true, 'Tab trap must move focus back inside .egd-vpc-manager-panel');

  // Escape on window capture MUST NOT close manager directly when hasEscapeStack is true (delegated to escapeLayers!)
  const escEv = { type: 'keydown', key: 'Escape' };
  win.dispatchEvent(escEv);
  assert.equal(rt.vpcHost.isManagerOpen(), true, 'capture handler must leave Escape to escapeLayers when hasEscapeStack is true');

  // Focus recovery inside renderManagerBody(): focus '권한 수정' button -> click -> body clears & rebuilds -> focus moves to inline lease checkbox!
  const editLeaseBtn = panel.querySelector('button[data-vpc-action="edit-lease"]');
  assert.ok(editLeaseBtn, 'edit-lease button must exist');
  editLeaseBtn.focus();
  assert.equal(doc.activeElement, editLeaseBtn);
  editLeaseBtn.click();
  const leaseEditor = panel.querySelector('.egd-vpc-lease-editor');
  assert.ok(leaseEditor, 'inline lease editor must render');
  assert.equal(panel.contains(doc.activeElement), true, 'focus must stay inside managerPanel after renderManagerBody()');
  assert.equal(leaseEditor.contains(doc.activeElement), true, 'focus must land on first newly rendered inline lease control');

  // Focus '대화 정리' button -> click -> focus moves cleanly into inline purge confirmation box!
  const purgeBtn = panel.querySelector('button[data-vpc-action="purge"]');
  assert.ok(purgeBtn, 'purge button must exist');
  purgeBtn.focus();
  purgeBtn.click();
  const purgeConfirm = panel.querySelector('.egd-vpc-purge-confirm');
  assert.ok(purgeConfirm, 'inline purge confirm box must render');
  assert.equal(purgeConfirm.contains(doc.activeElement), true, 'focus must land on inline purge confirm control');

  // closeManager() cleans up BOTH escapeLayers and window capture keydown listener!
  rt.vpcHost.closeManager({ restoreFocus: true });
  assert.equal(removedLayerIds.length, 1, 'closeManager must remove escapeLayers entry');
  assert.equal(win.getListenerCount('keydown'), beforeListeners, 'closeManager must remove window capture keydown listener');
});

// ============================================================================
// 5. #W52R-5: Mutating routes postBoardScope uses checkOfflineActive: false
// ============================================================================

test('#W52R-5: Mutating /v1/desk/* routes fail closed when live reply omits boardId even if stale offline snapshot matches allowBoardIds', async (t) => {
  const dataDir = makePrivateTmpDir(t, 'egdesk-w52r-5-');
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry, dataDir });
  const sess = registry.createSession({
    vpcId: 'vpc:mut-board-check',
    label: 'Board Scope Test',
    agentProfileId: 'agent:test',
    computeAccount: { provider: 'local:codex' },
    lease: { allowTools: ['desk_write'], allowBoardIds: ['board-alpha'] },
  });

  let nextReply = () => ({ ok: true, result: { op: 'annotate', createdId: 'leak-note-1' } });
  let handlerRef = null;
  let boundBaseUrl = '';
  const srv = await startHttpTestServer(t, (req, res, url, port) => {
    if (!handlerRef) {
      boundBaseUrl = `http://127.0.0.1:${port}`;
      handlerRef = createDeskToolsHttpHandler({
        port,
        guard: guardBridgeRequest,
        send: sendJson,
        readBody: readJsonBody,
        broadcast: (ev) => {
          if (ev.type === 'desk.command') {
            setImmediate(() => {
              const out = nextReply(ev.payload);
              void fetch(`${boundBaseUrl}/v1/desk/respond`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ requestId: ev.requestId, ...out }),
              });
            });
          }
        },
        clientCount: () => 1,
        // Stale offline snapshot matching leased board-alpha!
        getOfflineContext: () => ({ board: { id: 'board-alpha', title: 'Alpha' }, cards: [] }),
        vpcBroker: broker,
        vpcRegistry: registry,
        rpcTimeoutMs: 1000,
      });
    }
    return handlerRef(req, res, url);
  });

  // Missing boardId on live RPC reply MUST fail closed 403 BOARD_NOT_PERMITTED despite stale offline snapshot!
  const denied = await srv.request(
    'POST',
    '/v1/desk/annotate',
    { kind: 'memo', text: '누락 보드 ID 테스트' },
    { 'X-EGDesk-VPC-Id': sess.vpcId },
  );
  assert.equal(denied.status, 403, `mutating reply without live boardId must fail closed 403 (got ${denied.status}: ${denied.text})`);
  assert.equal(denied.json?.code, 'BOARD_NOT_PERMITTED');
  assert.equal(denied.text.includes('leak-note-1'), false, 'denied response must not leak unverified payload');

  // Positive live boardId on reply -> 200 OK
  nextReply = () => ({ ok: true, result: { op: 'annotate', boardId: 'board-alpha', createdId: 'verified-note-1' } });
  const allowed = await srv.request(
    'POST',
    '/v1/desk/annotate',
    { kind: 'memo', text: '검증 보드 ID 테스트' },
    { 'X-EGDesk-VPC-Id': sess.vpcId },
  );
  assert.equal(allowed.status, 200, `verified live boardId must pass 200 (got ${allowed.status}: ${allowed.text})`);
  assert.equal(allowed.json?.createdId, 'verified-note-1');
});

// ============================================================================
// 6. #W52R-6: Deterministic _egdesk_rowid tie-breaker & native_messages newest-wins
// ============================================================================

test('#W52R-6: readVpcThreadHistoryReadOnly uses _egdesk_rowid tie-breaker on tied timestamps/seqs and keeps newest native_messages row', async (t) => {
  const dataDir = makePrivateTmpDir(t, 'egdesk-w52r-6-');
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry, dataDir });
  const sess = registry.createSession({
    vpcId: 'vpc:tiebreak-01',
    label: 'Tiebreak Test',
    agentProfileId: 'agent:test',
    computeAccount: { provider: 'local:codex' },
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-alpha'] },
  });

  const chatDir = path.join(dataDir, 'chat');
  fs.mkdirSync(chatDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(chatDir, 'vpc-tiebreak-01.sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE threads (
        local_conversation_id TEXT PRIMARY KEY,
        client_thread_id TEXT,
        title TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );
      CREATE TABLE messages (
        local_conversation_id TEXT,
        local_message_id TEXT,
        role TEXT,
        text TEXT,
        created_at INTEGER
      );
      CREATE TABLE native_messages (
        local_conversation_id TEXT,
        local_message_id TEXT,
        message_id TEXT
      );
    `);
    const sameTs = 1765920000000;
    db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)').run('conv-1', 'th-tie', '동일 시각 테스트', sameTs, sameTs);
    const insMsg = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)');
    for (let i = 1; i <= 6; i += 1) {
      insMsg.run('conv-1', `lm-${i}`, i % 2 === 1 ? 'user' : 'assistant', `turn-${i}`, sameTs);
    }
    // Insert older native_messages row FIRST (rowid=1), newer row SECOND (rowid=2) for lm-6
    const insNm = db.prepare('INSERT INTO native_messages VALUES (?, ?, ?)');
    insNm.run('conv-1', 'lm-6', 'native-old-stale');
    insNm.run('conv-1', 'lm-6', 'native-new-latest');
  } finally {
    db.close();
  }
  fs.chmodSync(dbPath, 0o600);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(`${dbPath}${suffix}`)) fs.chmodSync(`${dbPath}${suffix}`, 0o600);
  }

  let vpcHandler = null;
  const srv = await startHttpTestServer(t, (req, res, url, port) => {
    if (!vpcHandler) {
      vpcHandler = createVpcHttpHandler({
        port,
        dataDir,
        registry,
        broker,
        guard: guardBridgeRequest,
        send: sendJson,
        readBody: readJsonBody,
        enabled: () => true,
      });
    }
    return vpcHandler(req, res, url);
  });
  const res = await srv.request('GET', `/v1/vpc/sessions/${encodeURIComponent(sess.vpcId)}/threads/th-tie/history?limit=3`);
  assert.equal(res.status, 200, `history fetch failed: ${res.text}`);
  assert.deepEqual(
    res.json.messages.map((m) => m.text),
    ['turn-4', 'turn-5', 'turn-6'],
    'tied created_at rows MUST deterministically select latest 3 rows by _egdesk_rowid in ascending order',
  );
  const lastMsg = res.json.messages.at(-1);
  assert.equal(
    lastMsg.messageId,
    'native-new-latest',
    `older native_messages row must NEVER overwrite newer row (got ${lastMsg.messageId})`,
  );
});

// ============================================================================
// 7. #W52R-7: visual-audit pre-RPC lease re-check after readBody + inspect invalid header deny receipts
// ============================================================================

test('#W52R-7: POST /v1/desk/visual-audit re-verifies lease after readBody before RPC, and GET /v1/desk/inspect records deny receipts on invalid VPC headers', async (t) => {
  const dataDir = makePrivateTmpDir(t, 'egdesk-w52r-7-');
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry, dataDir });
  const sess = registry.createSession({
    vpcId: 'vpc:visual-toctou',
    label: 'Visual Audit TOCTOU',
    agentProfileId: 'agent:test',
    computeAccount: { provider: 'local:codex' },
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-alpha'] },
  });

  let auditRpcDispatches = 0;
  let revokeDuringReadBody = false;
  let handlerRef = null;
  let boundBaseUrl = '';
  const srv = await startHttpTestServer(t, (req, res, url, port) => {
    if (!handlerRef) {
      boundBaseUrl = `http://127.0.0.1:${port}`;
      handlerRef = createDeskToolsHttpHandler({
        port,
        guard: guardBridgeRequest,
        send: sendJson,
        readBody: async (r, opts) => {
          const parsed = await readJsonBody(r, opts);
          if (revokeDuringReadBody) {
            revokeDuringReadBody = false;
            registry.revokeLease(sess.vpcId, { reason: 'revoked_during_readBody' });
          }
          return parsed;
        },
        broadcast: (ev) => {
          if (ev.type === 'desk.command') {
            auditRpcDispatches += 1;
            setImmediate(() => {
              void fetch(`${boundBaseUrl}/v1/desk/respond`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  requestId: ev.requestId,
                  ok: true,
                  result: { boardId: 'board-alpha', auditedCardIds: [] },
                }),
              });
            });
          }
        },
        clientCount: () => 1,
        getOfflineContext: () => ({ board: { id: 'board-alpha', title: 'Alpha' }, cards: [] }),
        vpcBroker: broker,
        vpcRegistry: registry,
        rpcTimeoutMs: 1000,
      });
    }
    return handlerRef(req, res, url);
  });

  // (a) Revoke lease during await readBody(...) on POST /v1/desk/visual-audit -> 403 LEASE_REVOKED & 0 RPC dispatches!
  revokeDuringReadBody = true;
  const vaRes = await srv.request(
    'POST',
    '/v1/desk/visual-audit',
    { cardId: 'card-1', runDecisionAudit: false },
    { 'X-EGDesk-VPC-Id': sess.vpcId },
  );
  assert.equal(vaRes.status, 403, `revoked-during-readBody visual-audit must fail closed 403 (got ${vaRes.status}: ${vaRes.text})`);
  assert.equal(vaRes.json?.code, 'LEASE_REVOKED');
  assert.equal(auditRpcDispatches, 0, 'must dispatch 0 audit_visual RPCs when lease revoked during readBody');
  const vaReceipts = broker.getAuditReceipts({ vpcId: sess.vpcId, limit: 50 });
  assert.ok(
    vaReceipts.some((r) => r.tool === 'desk_audit_visual' && r.ok === false && r.code === 'LEASE_REVOKED'),
    'must record deny receipt for revoked-during-readBody visual-audit',
  );

  // (b) GET /v1/desk/inspect with invalid lease revision header for a valid vpcId -> 400 + deny audit receipt!
  const badRevRes = await srv.request(
    'GET',
    '/v1/desk/inspect?boardId=board-alpha',
    undefined,
    { 'X-EGDesk-VPC-Id': sess.vpcId, 'X-EGDesk-VPC-Lease-Revision': 'not-a-number' },
  );
  assert.equal(badRevRes.status, 400);
  assert.equal(badRevRes.json?.code, 'INVALID_LEASE_REVISION');
  const badRevReceipts = broker.getAuditReceipts({ vpcId: sess.vpcId, limit: 50 });
  assert.ok(
    badRevReceipts.some((r) => r.tool === 'desk_inspect' && r.ok === false && r.code === 'INVALID_LEASE_REVISION'),
    'GET /v1/desk/inspect must record deny receipt for valid vpcId with invalid lease revision',
  );

  // (c) GET /v1/desk/inspect with invalid/missing VPC ID + revision header -> 400 + deny audit receipt!
  const missingIdRes = await srv.request(
    'GET',
    '/v1/desk/inspect',
    undefined,
    { 'X-EGDesk-VPC-Lease-Revision': '1' },
  );
  assert.equal(missingIdRes.status, 400);
  assert.equal(missingIdRes.json?.code, 'INVALID_VPC_ID');
  const allReceipts = broker.getAuditReceipts({ limit: 50 });
  assert.ok(
    allReceipts.some((r) => r.tool === 'desk_inspect' && r.ok === false && r.code === 'INVALID_VPC_ID'),
    'GET /v1/desk/inspect must record deny receipt on invalid/missing VPC ID header',
  );
});

// ============================================================================
// 8. #W52R-8: setActiveHost() invalidates in-flight chatView.openSource()
// ============================================================================

test('#W52R-8: explicit setActiveHost() increments openSourceSeq and invalidates in-flight chatView.openSource()', async () => {
  const { doc, win } = createMockDom();
  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  hud.classList.add('egd-hud-hidden');
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  let releaseSessions = null;
  let toggleHudCalls = 0;
  const mockFetch = async (endpoint) => {
    if (endpoint.startsWith('/v1/vpc/sessions?')) {
      await new Promise((r) => { releaseSessions = r; });
      return { ok: true, sessions: [{ vpcId: 'vpc:beta-race', label: 'Beta', status: 'active' }] };
    }
    return { ok: true, status: 'active', threads: [], messages: [] };
  };

  const rt = buildVpcOverlayRuntime({
    doc,
    win,
    deskBridgeFetchJsonImpl: mockFetch,
    toggleHudSpy: () => { toggleHudCalls += 1; },
  });

  // Start openSource('vpc:beta-race') while syncFromBridge is paused in flight
  const openPromise = rt.vpcHost.chatView.openSource({ vpcId: 'vpc:beta-race', threadId: 'th-beta' });
  assert.ok(typeof releaseSessions === 'function', 'openSource should be awaiting syncFromBridge');

  // User explicitly switches to pc:owner BEFORE openSource resolves
  const sw = rt.vpcHost.setActiveHost('pc:owner');
  assert.equal(sw.ok, true);

  // Now release the slow syncFromBridge response
  releaseSessions();
  const openRes = await openPromise;
  assert.equal(openRes.ok, false);
  assert.equal(openRes.stale, true, 'in-flight openSource MUST be invalidated as stale by explicit setActiveHost()');
  assert.equal(rt.vpcHost.getActiveHost(), 'pc:owner', 'activeHost MUST stay pc:owner');
  assert.equal(toggleHudCalls, 0, 'stale openSource MUST NOT open HUD');
});

// ============================================================================
// 9. #D15-1: Compact serpentine for mostly-linear 5+ rank graphs + SVG minWidth only when > 1148px
// ============================================================================

test('#D15-1: Wave 20 7-node graph folds to compact serpentine bands, Wave 44/52 8-node branching DAG keeps 6 rows, and SVG minWidth only applies > 1148px', () => {
  // (a) Exact Wave 20 7-node cyclic architecture graph (6 ranks, branchingRankCount === 1, maxRankWidth === 2)
  const wave20Graph = {
    id: 'map.egdesk_dev_space_architecture',
    widgetType: 'diagram',
    variant: 'flow',
    title: '시딩된 실개발 온톨로지 구조',
    nodes: [
      { id: 'design_system', label: '디자인 시스템', sublabel: '토큰 · 접근성 규격', tone: 'primary' },
      { id: 'firefox_overlay', label: 'Firefox 오버레이', sublabel: 'eg-desk-surface.uc.js', tone: 'primary' },
      { id: 'desk_http', label: 'Desk HTTP 브리지', sublabel: '127.0.0.1 로컬 API', tone: 'neutral' },
      { id: 'mcp_stdio', label: 'MCP 도구 서버', sublabel: '에이전트 툴 라우터', tone: 'neutral' },
      { id: 'membrain', label: 'Membrain 온톨로지', sublabel: '실개발 지식 그래프', tone: 'good' },
      { id: 'agent_runtime', label: 'AI 코딩 에이전트', sublabel: '검증 · 자율 구현', tone: 'good' },
      { id: 'dev_workspace', label: '실개발 워크스페이스', sublabel: '코드 · 회귀 테스트', tone: 'warn' },
    ],
    edges: [
      { from: 'design_system', to: 'firefox_overlay', label: '반영' },
      { from: 'firefox_overlay', to: 'desk_http', label: '연결됨' },
      { from: 'desk_http', to: 'mcp_stdio', label: '의존' },
      { from: 'membrain', to: 'agent_runtime', label: '근거' },
      { from: 'mcp_stdio', to: 'agent_runtime', label: '연결됨' },
      { from: 'agent_runtime', to: 'dev_workspace', label: '반영' },
      { from: 'dev_workspace', to: 'membrain', label: '근거' },
      { from: 'firefox_overlay', to: 'membrain', label: '의존' },
    ],
  };

  const w20Audit = VisualWidgets.auditWidgetInnerSpecGeometry(wave20Graph);
  assert.equal(w20Audit.ok, true, `Wave 20 graph inner audit failed: ${JSON.stringify(w20Audit.defects)}`);
  const w20Ys = [...new Set(w20Audit.nodeRects.map((n) => n.y))].sort((a, b) => a - b);
  assert.equal(w20Ys.length, 2, `Wave 20 mostly-linear 7-node graph must fold into 2 compact serpentine bands (got ${w20Ys.length} rows)`);
  const w20Rec = VisualWidgets.computeWidgetRecommendedSize(wave20Graph);
  assert.ok(w20Rec.height <= 500, `Wave 20 compact graph card height must stay viewport-safe (got ${w20Rec.height}px)`);
  assert.ok(w20Rec.diagramBounds.width <= 1148, `Wave 20 diagram width should be <= 1148 (got ${w20Rec.diagramBounds.width}px)`);

  // Rendered normal diagram (<= 1148px) MUST omit min-width so SVG scales responsively with 0px horizontal clip!
  const { doc } = createMockDom();
  const w20Rendered = VisualWidgets.renderVisualWidget(doc, wave20Graph);
  assert.equal(w20Rendered.ok, true);
  const w20Svg = w20Rendered.element.querySelector('.egd-widget-flow-svg');
  assert.equal(
    w20Svg.style.getPropertyValue('min-width'),
    '',
    'normal diagram (layout.width <= 1148) must omit SVG min-width to prevent horizontal clip',
  );

  // (b) Wave 44/52 8-node 6-rank branching DAG (branchingRankCount === 2) STILL preserves 6 strict layered rows!
  const branching6 = {
    widgetType: 'diagram',
    variant: 'graph',
    title: '6계층 분기 아키텍처',
    nodes: [
      { id: 'r0', label: '요청 수신' },
      { id: 'r1a', label: '인증 검증' },
      { id: 'r1b', label: '캐시 조회' },
      { id: 'r2', label: '오케스트레이터' },
      { id: 'r3a', label: 'DB 저장' },
      { id: 'r3b', label: '감사 로그' },
      { id: 'r4', label: '이벤트 발행' },
      { id: 'r5', label: '완료 알림' },
    ],
    edges: [
      { from: 'r0', to: 'r1a' },
      { from: 'r0', to: 'r1b' },
      { from: 'r1a', to: 'r2' },
      { from: 'r1b', to: 'r2' },
      { from: 'r2', to: 'r3a' },
      { from: 'r2', to: 'r3b' },
      { from: 'r3a', to: 'r4' },
      { from: 'r3b', to: 'r4' },
      { from: 'r4', to: 'r5' },
    ],
  };
  const brAudit = VisualWidgets.auditWidgetInnerSpecGeometry(branching6);
  assert.equal(brAudit.ok, true);
  const brYs = [...new Set(brAudit.nodeRects.map((n) => n.y))].sort((a, b) => a - b);
  assert.equal(brYs.length, 6, '8-node 6-rank branching DAG (branchingRankCount===2) must keep all 6 layered rows');

  // (c) Wide diagram (> 1148px) MUST STILL set SVG min-width so effective font >= 11px inside scrollable wrap!
  const wideDiagram = {
    widgetType: 'diagram',
    variant: 'flow',
    title: '초광폭 4노드 파이프라인',
    nodes: [
      { id: 'w1', label: '초광폭 첫 번째 데이터 수집 노드', sublabel: '원본 스키마 정규화' },
      { id: 'w2', label: '초광폭 두 번째 정책 검증 노드', sublabel: '보안·민감정보 필터' },
      { id: 'w3', label: '초광폭 세 번째 변환 처리 노드', sublabel: '분산 워커 병렬 실행' },
      { id: 'w4', label: '초광폭 네 번째 최종 영속 노드', sublabel: '감사 로그·스냅샷' },
    ],
    edges: [
      { from: 'w1', to: 'w2', label: '초광폭 첫 번째 구간 전달물 라벨' },
      { from: 'w2', to: 'w3', label: '초광폭 두 번째 구간 전달물 라벨' },
      { from: 'w3', to: 'w4', label: '초광폭 세 번째 구간 전달물 라벨' },
    ],
  };
  const wideRec = VisualWidgets.computeWidgetRecommendedSize(wideDiagram);
  assert.ok(wideRec.diagramBounds.width > 1148);
  const wideRendered = VisualWidgets.renderVisualWidget(doc, wideDiagram);
  const wideSvg = wideRendered.element.querySelector('.egd-widget-flow-svg');
  const wideMinW = Number.parseFloat(wideSvg.style.getPropertyValue('min-width'));
  assert.ok(Number.isFinite(wideMinW) && wideMinW > 0, `wide diagram (> 1148px) must keep SVG min-width (got ${wideMinW})`);
  const effFont = VisualWidgets.INNER_SPATIAL_TOKENS.minFontPx * (wideMinW / wideRec.diagramBounds.width);
  assert.ok(effFont >= VisualAudit.VISUAL_AUDIT_MIN_FONT_PX - 1e-6, `effective font must remain >= 11px (got ${effFont})`);
});

// ============================================================================
// 10. #D15-2: runWidgetPostPlacementSelfAudit skips fullscreen cards completely
// ============================================================================

test('#D15-2: runWidgetPostPlacementSelfAudit immediately returns { selfAudit: null, autoRepaired: false } for fullscreen cards', () => {
  const fnStart = SURFACE_JS.indexOf('        const runWidgetPostPlacementSelfAudit = (targetCard, isChromeless) => {');
  assert.ok(fnStart > 0, 'Could not locate runWidgetPostPlacementSelfAudit');
  const fnSlice = extractFunctionSlice(SURFACE_JS.slice(fnStart), '        const runWidgetPostPlacementSelfAudit = (targetCard, isChromeless) => {');

  let auditCalls = 0;
  let applyGeomCalls = 0;
  const fullscreenCard = {
    id: 'card-fs-widget',
    isConnected: true,
    classList: { contains: (c) => c === 'egd-card-fullscreen' },
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 }),
  };

  const runSelfAudit = vm.runInNewContext(`${fnSlice}\nrunWidgetPostPlacementSelfAudit`, {
    skipAutoAudit: false,
    state: { zoom: 1, cardFullscreen: { cardId: 'card-fs-widget', mode: 'focus' } },
    document: {
      documentElement: { getAttribute: () => null, dataset: {} },
      getElementById: () => null,
      querySelectorAll: () => [],
    },
    window: { getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }) },
    isCardFullscreen: (c) => c === fullscreenCard,
    VisualAudit: {
      extractVisualElementInventory: () => {
        auditCalls += 1;
        return { cardId: fullscreenCard.id, elements: [] };
      },
      auditVisualRegionGeometry: () => {
        auditCalls += 1;
        return {
          ok: false,
          defects: [{ code: 'hud_overlap', cardId: fullscreenCard.id }],
          repairSuggestions: [{
            action: 'move_card',
            cardId: fullscreenCard.id,
            suggestedGeometry: { x: 100, y: 120, width: 520, height: 340 },
          }],
        };
      },
    },
    persistentEntityGeometry: () => ({ x: 10, y: 10, width: 520, height: 340 }),
    applyPersistentEntityGeometry: () => { applyGeomCalls += 1; },
  });

  const res = runSelfAudit(fullscreenCard, false);
  assert.deepEqual({ ...res }, { selfAudit: null, autoRepaired: false }, 'fullscreen card must bypass self-audit cleanly');
  assert.equal(auditCalls, 0, 'must NOT audit fullscreen card geometry');
  assert.equal(applyGeomCalls, 0, 'must NOT mutate fullscreen card geometry');
});

// ============================================================================
// 11. #D15-3: Same-host syncDrawer() preserves existing DOM while refreshing in background
// ============================================================================

test('#D15-3: chatView.syncDrawer() for the same mounted activeHost preserves threads & messages DOM during background refresh (zero blank flash)', async () => {
  const { doc, win } = createMockDom();
  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const KOREAN_MSG_1 = '가상 PC 격리 대화 테스트 — 오너 DB 무오염 확인';
  const KOREAN_MSG_2 = '브리지 재시작 후 새 메시지 동기화 완료';

  let phase = 1;
  let releaseRefreshThreads = null;
  let releaseRefreshHistory = null;

  const mockFetch = async (endpoint) => {
    if (endpoint.includes('/threads/th-1/history')) {
      if (phase === 2) {
        await new Promise((r) => { releaseRefreshHistory = r; });
        return {
          ok: true,
          status: 'active',
          messages: [
            { role: 'user', text: KOREAN_MSG_1, ts: Date.now() - 1000 },
            { role: 'assistant', text: KOREAN_MSG_2, ts: Date.now() },
          ],
        };
      }
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'user', text: KOREAN_MSG_1, ts: Date.now() - 1000 }],
      };
    }
    if (endpoint.includes('/threads')) {
      if (phase === 2) {
        await new Promise((r) => { releaseRefreshThreads = r; });
      }
      return {
        ok: true,
        status: 'active',
        threads: [{ clientThreadId: 'th-1', title: '격리 스레드 1', messageCount: phase }],
      };
    }
    return { ok: true, sessions: [{ vpcId: 'vpc:live-demo', label: '라이브 데모', status: 'active' }] };
  };

  const rt = buildVpcOverlayRuntime({
    doc,
    win,
    deskBridgeFetchJsonImpl: mockFetch,
    stateExtra: { hudOpen: true, hudApp: 'chat' },
  });

  // Initial mount & render of VPC chat overlay
  rt.vpcHost.setActiveHost('vpc:live-demo');
  await rt.vpcHost.chatView.syncDrawer();
  const initialOverlay = doc.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay');
  assert.ok(initialOverlay && initialOverlay.isConnected, 'initial overlay must mount');
  assert.equal(initialOverlay.getAttribute('data-vpc-host-id'), 'vpc:live-demo');
  assert.ok(
    initialOverlay.querySelector('.egd-vpc-chat-msg-text')?.textContent?.includes(KOREAN_MSG_1),
    'initial Korean message must be visible',
  );

  // Simulate Bridge SSE reconnect triggering same-host syncDrawer() while fetch is STILL in flight!
  phase = 2;
  const refreshPromise = rt.vpcHost.chatView.syncDrawer();
  assert.ok(typeof releaseRefreshThreads === 'function', 'background threads refresh must be in flight');

  // CRITICAL #D15-3 assertion: while refresh is in flight, existing overlay + threads + Korean message MUST stay visible!
  const midFlightOverlay = doc.querySelector('#egd-hud-vpc-body .egd-vpc-chat-overlay');
  assert.equal(midFlightOverlay, initialOverlay, 'same-host syncDrawer must reuse existing overlay node without teardown');
  const midFlightMsgs = Array.from(midFlightOverlay.querySelectorAll('.egd-vpc-chat-msg-text')).map((n) => n.textContent);
  assert.ok(
    midFlightMsgs.some((t) => t.includes(KOREAN_MSG_1)),
    `existing Korean message MUST remain visible mid-refresh (got ${JSON.stringify(midFlightMsgs)})`,
  );
  const midFlightThreads = midFlightOverlay.querySelectorAll('.egd-vpc-chat-thread-item');
  assert.equal(midFlightThreads.length, 1, 'existing thread list MUST remain visible mid-refresh');

  // Release threads fetch -> history fetch still in flight -> message MUST STILL remain visible!
  releaseRefreshThreads();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(typeof releaseRefreshHistory === 'function', 'background history refresh must be in flight');
  const midHistMsgs = Array.from(midFlightOverlay.querySelectorAll('.egd-vpc-chat-msg-text')).map((n) => n.textContent);
  assert.ok(
    midHistMsgs.some((t) => t.includes(KOREAN_MSG_1)),
    'existing Korean message MUST remain visible while history fetch is still in flight',
  );

  // Release history fetch -> DOM swaps cleanly in-place with BOTH messages!
  releaseRefreshHistory();
  await refreshPromise;
  const finalMsgs = Array.from(midFlightOverlay.querySelectorAll('.egd-vpc-chat-msg-text')).map((n) => n.textContent);
  assert.deepEqual(finalMsgs, [KOREAN_MSG_1, KOREAN_MSG_2], 'DOM must swap in-place cleanly once refresh resolves');
});

// ============================================================================
// 12. #A7-4: Returning to pc:owner closes #egd-hud when Owner chat is detached to canvas
// ============================================================================

test('#A7-4: chatView.syncDrawer() closes #egd-hud cleanly on return to pc:owner when Owner chat is detached to canvas', async () => {
  const { doc, win } = createMockDom();
  const hud = doc.createElement('div');
  hud.id = 'egd-hud';
  hud.classList.add('egd-hud-hidden');
  hud._drawerFocus = true;
  const titleEl = doc.createElement('div');
  titleEl.className = 'egd-hud-title';
  const hudBody = doc.createElement('div');
  hudBody.id = 'egd-hud-body';
  hud.appendChild(titleEl);
  hud.appendChild(hudBody);
  doc.body.appendChild(hud);

  const ownerChatCard = doc.createElement('div');
  ownerChatCard.id = 'card-owner-chat-a7';
  doc.body.appendChild(ownerChatCard);

  const mockFetch = async (endpoint) => {
    if (endpoint.includes('/threads')) {
      return { ok: true, status: 'active', threads: [{ clientThreadId: 'th-a7', title: 'A7 격리', messageCount: 1 }] };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'user', text: 'A7 메시지' }] };
    }
    return { ok: true, sessions: [{ vpcId: 'vpc:a7-detached', label: 'A7 세션', status: 'active' }] };
  };

  let focusLockCalls = [];
  let maxHudSyncCalls = 0;
  let setActiveEntityCalls = 0;

  const startMarker = '  // Calm Virtual PC host state & P15 provenance helper';
  const endMarker = '  async function syncVisualBriefFromBridge';
  const start = SURFACE_JS.indexOf(startMarker);
  const end = SURFACE_JS.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start);
  const vpcBlock = SURFACE_JS.slice(start, end);
  const toggleSrc = extractFunctionSlice(SURFACE_JS, '  function toggleHUD(');

  const state = {
    hudOpen: false,
    hudApp: null,
    agenda: { activeAgendaId: 'board-alpha' },
    codex: {
      chatDockMode: 'canvas',
      chatCardEntityId: 'card-owner-chat-a7',
      hudView: 'conversation',
    },
    codexBridge: { openHudHome() {} },
  };
  const ctx = {
    state,
    document: doc,
    window: win,
    CustomEvent: MockCustomEvent,
    cardZ: 10,
    sanitizeInspectText: (s) => TextSanitizer.redactLocalPathsInSnippet(TextSanitizer.redactSensitiveText(String(s || ''))),
    deskBridgeFetchJson: mockFetch,
    revealPresentationHiddenHud: () => false,
    drawerReuseOn: () => false,
    drawerFocusLock(_h, _b, lock) { focusLockCalls.push(Boolean(lock)); },
    setActiveEntity() { setActiveEntityCalls += 1; },
    syncHudViewportFit() {},
    syncMaximizeHudAfterToggle() { maxHudSyncCalls += 1; },
    getCodexThreadById: () => null,
    mountCodexHUD() {},
    detachCodexChatFromHud() {},
    el: (tag) => doc.createElement(tag),
  };
  vm.runInNewContext(`${toggleSrc}\n${vpcBlock}\nthis.toggleHUD = toggleHUD;`, ctx);
  state._vpcCloseHud = () => ctx.toggleHUD(null);
  const { vpcHost } = state;

  // 1. Switch to VPC and open chat HUD while Owner chat stays detached on canvas
  await vpcHost.syncFromBridge();
  vpcHost.setActiveHost('vpc:a7-detached');
  ctx.toggleHUD('chat', '대화');
  await vpcHost.chatView.syncDrawer();
  assert.equal(state.hudOpen, true);
  assert.equal(state.hudApp, 'chat');
  assert.equal(hud.classList.contains('egd-hud-hidden'), false);
  const vpcBody = doc.getElementById('egd-hud-vpc-body');
  assert.ok(vpcBody && vpcBody.hidden === false);
  assert.equal(hudBody.hidden, true);
  assert.equal(state.codex.chatDockMode, 'canvas');

  // 2a. Return to pc:owner via "내 PC로 돌아가기" button (with boot _vpcCloseHud hook) -> closes #egd-hud cleanly!
  focusLockCalls = [];
  const maxSyncBefore = maxHudSyncCalls;
  const returnBtn = vpcBody.querySelector('.egd-vpc-chat-return-btn');
  assert.ok(returnBtn, 'return-to-owner button must exist in VPC chat banner');
  returnBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(vpcHost.getActiveHost(), 'pc:owner');
  assert.equal(hud.classList.contains('egd-hud-hidden'), true, '#A7-4: #egd-hud MUST be hidden when returning to pc:owner with detached canvas chat');
  assert.equal(state.hudOpen, false, '#A7-4: state.hudOpen MUST become false');
  assert.equal(state.hudApp, null, '#A7-4: state.hudApp MUST become null');
  assert.equal(hud.dataset.app, '', '#A7-4: hud.dataset.app MUST clear');
  assert.equal(vpcBody.hidden, true, '#egd-hud-vpc-body must be hidden');
  assert.equal(hudBody.hidden, false, '#egd-hud-body must not remain stuck hidden for future HUD opens');
  assert.equal(state.codex.chatDockMode, 'canvas', 'Owner canvas chatDockMode must remain intact');
  assert.equal(state.codex.chatCardEntityId, 'card-owner-chat-a7', 'Owner canvas chatCardEntityId must remain intact');
  assert.ok(focusLockCalls.includes(true), '#A7-4: drawerFocusLock(hud, body, true) should lock hidden drawer');
  assert.ok(maxHudSyncCalls > maxSyncBefore, '#A7-4: syncMaximizeHudAfterToggle should be notified on close');

  // 2b. Fallback path without _vpcCloseHud (e.g. pre-boot or isolated harness) also hides #egd-hud cleanly
  delete state._vpcCloseHud;
  vpcHost.setActiveHost('vpc:a7-detached');
  ctx.toggleHUD('chat', '대화');
  await vpcHost.chatView.syncDrawer();
  assert.equal(hud.classList.contains('egd-hud-hidden'), false);
  focusLockCalls = [];
  vpcHost.setActiveHost('pc:owner');
  await vpcHost.chatView.syncDrawer();
  assert.equal(hud.classList.contains('egd-hud-hidden'), true, '#A7-4 fallback: #egd-hud MUST hide even without _vpcCloseHud');
  assert.equal(state.hudOpen, false);
  assert.equal(state.hudApp, null);
  assert.equal(hud.dataset.app, '');
  assert.ok(focusLockCalls.includes(true));
  state._vpcCloseHud = () => ctx.toggleHUD(null);

  // Clicking chat dock under pc:owner afterward still focuses Owner canvas card cleanly
  ctx.toggleHUD('chat', '대화');
  assert.equal(setActiveEntityCalls, 1);
  assert.equal(state.hudOpen, false);

  // 3. Guard: non-chat HUD ('files') with chatDockMode==='canvas' MUST stay open when returning to pc:owner
  hud.classList.remove('egd-hud-hidden');
  hud.dataset.app = 'files';
  state.hudOpen = true;
  state.hudApp = 'files';
  vpcHost.setActiveHost('vpc:a7-detached');
  await vpcHost.chatView.syncDrawer();
  vpcHost.setActiveHost('pc:owner');
  await vpcHost.chatView.syncDrawer();
  assert.equal(hud.classList.contains('egd-hud-hidden'), false, 'non-chat HUD app must remain open on return to pc:owner');
  assert.equal(state.hudOpen, true);
  assert.equal(state.hudApp, 'files');

  // 4. Guard: docked Owner chat (chatDockMode==='hud') MUST remain open when returning to pc:owner
  state.codex.chatDockMode = 'hud';
  state.codex.chatCardEntityId = null;
  hud.dataset.app = 'chat';
  state.hudOpen = true;
  state.hudApp = 'chat';
  vpcHost.setActiveHost('vpc:a7-detached');
  await vpcHost.chatView.syncDrawer();
  vpcHost.setActiveHost('pc:owner');
  await vpcHost.chatView.syncDrawer();
  assert.equal(hud.classList.contains('egd-hud-hidden'), false, 'docked Owner chat HUD must remain open on return to pc:owner');
  assert.equal(state.hudOpen, true);
  assert.equal(state.hudApp, 'chat');
});
