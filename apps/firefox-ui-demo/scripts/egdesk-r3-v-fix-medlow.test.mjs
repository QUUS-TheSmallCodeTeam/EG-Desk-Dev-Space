// R3-v-fix-medlow: regression tests for Medium 11 items (#22-#32) + Low 2 items (#33-#34),
// plus git-show off-path byte-identity proof comparing BASE_COMMIT (56f14bd48054acf921f8a96162bae9556ec75d98)
// against pinned CANDIDATE_COMMIT (EGUARD-safe for gate-d.sh). No new flags added.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as ShowNotTell from '../overlay/resources/EGDeskShowNotTell.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as CFC from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');

const BASE_COMMIT = '56f14bd48054acf921f8a96162bae9556ec75d98';
const CANDIDATE_COMMIT = '6426a5a8d4fcd75c5a6db31abe8e6606c53a79f4';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const ontoSrc = readApp('overlay/resources/surface/EGDeskSurfaceOntology.mjs');

function extractJsBlock(src, name) {
  const begin = src.indexOf(`  // EGD-DESIGN-V9-${name}-JS-BEGIN`);
  const end = src.indexOf(`  // EGD-DESIGN-V9-${name}-JS-END`);
  assert.ok(begin > 0 && end > begin, `missing JS block ${name}`);
  return src.slice(begin, end);
}

function extractCssFlagBlock(src, flag) {
  const beginMark = `/* EGD-FLAG-BEGIN ${flag} */`;
  const endMark = `/* EGD-FLAG-END ${flag} */`;
  const begin = src.indexOf(beginMark);
  const end = src.indexOf(endMark);
  assert.ok(begin > 0 && end > begin, `missing CSS flag block ${flag}`);
  return src.slice(begin, end + endMark.length);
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
    clientWidth: 680,
    scrollTop: 0,
    style: props.style ? { ...props.style } : {},
    children: [],
    parentNode: null,
    dataset,
    attrs,
    listeners,
    onclick: props.onclick || null,
    onkeydown: props.onkeydown || null,
    _focused: false,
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
      const e = ev && ev._bubbling ? ev : {
        target: node,
        currentTarget: node,
        defaultPrevented: false,
        preventDefault() { e.defaultPrevented = true; },
        stopPropagation() { e._stopped = true; },
        ...ev,
        _bubbling: true,
      };
      e.currentTarget = node;
      if (e.type === 'click' && typeof node.onclick === 'function') node.onclick(e);
      if (e.type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(e);
      for (const fn of (listeners.get(e.type) || []).slice()) fn(e);
      if (!e._stopped && e.type === 'keydown' && node.parentNode && typeof node.parentNode.dispatchEvent === 'function') {
        node.parentNode.dispatchEvent(e);
      }
      return e;
    },
    focus() {
      node._focused = true;
      node._ownerDoc?.setActive?.(node);
    },
    contains(target) {
      for (let cur = target; cur; cur = cur.parentNode) if (cur === node) return true;
      return false;
    },
    matches(sel) {
      return String(sel || '').split(',').some(part => matchesSimpleChain(node, part.trim()));
    },
    closest(sel) {
      for (let cur = node; cur; cur = cur.parentNode) if (cur.matches(sel)) return cur;
      return null;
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

function matchesAtom(node, atom) {
  let rest = atom.replace(/^:scope\s*/, '').trim();
  if (!rest) return false;
  const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const tokens = rest.match(/#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]/g) || [];
  for (const tok of tokens) {
    if (tok.startsWith('#')) {
      if (node.id !== tok.slice(1)) return false;
    } else if (tok.startsWith('.')) {
      if (!node.classList.contains(tok.slice(1))) return false;
    } else if (tok.startsWith('[')) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(tok);
      if (!m) return false;
      const [, attr, val] = m;
      if (val === undefined) {
        if (!node.hasAttribute(attr)) return false;
      } else if (node.getAttribute(attr) !== val) return false;
    }
  }
  return true;
}

function matchesSimpleChain(node, sel) {
  const clean = sel.replace(/^:scope\s*>\s*/, '');
  const parts = clean.split(/\s*>\s*/);
  if (parts.length > 1) {
    if (!matchesSimpleChain(node, parts[parts.length - 1])) return false;
    return node.parentNode ? matchesSimpleChain(node.parentNode, parts.slice(0, -1).join(' > ')) : false;
  }
  const desc = clean.split(/\s+/);
  if (desc.length === 1) return matchesAtom(node, desc[0]);
  if (!matchesAtom(node, desc[desc.length - 1])) return false;
  const prefix = desc.slice(0, -1).join(' ');
  for (let cur = node.parentNode; cur; cur = cur.parentNode) {
    if (matchesSimpleChain(cur, prefix)) return true;
  }
  return false;
}

// ============================================================================
// #22: W11 unifiedDebugCollectSnapshot schema alignment
// ============================================================================

test('#22 W11 unifiedDebugCollectSnapshot reads suggest.resolution.candidates, boundBoardId/activeProjectionId/projection.title, and resourceGadget DOM fallback', () => {
  const root = makeEl('html');
  const cardView = makeEl('div', { id: 'card-b1', class: 'egd-browser-card' });
  cardView._browserState = { uri: 'https://docs.example.test/q4' };
  const rail = makeEl('div', { id: 'egd-desk-rail' });
  const domResourceGadget = makeEl('div', { class: 'egd-resource-gadget' });
  const sampleResources = {
    sampledAt: new Date().toISOString(),
    cpu: { status: 'ok', percent: 34 },
    memory: { status: 'ok', percent: 52, usedBytes: 8_000_000_000, totalBytes: 16_000_000_000 },
  };
  domResourceGadget._getSnapshot = () => sampleResources;
  rail.appendChild(domResourceGadget);
  root.appendChild(rail);
  root.appendChild(cardView);

  const state = {
    codex: {
      connected: true,
      activeThreadId: 'th-board',
      threads: [
        { id: 'th-board', type: 'group', title: '기획 방', boundBoardId: 'board-plan', engineId: 'codex', inputSources: [], briefingInputs: [] },
      ],
      chatProtocol: { runs: {} },
    },
    boards: {
      activeProjectionId: 'proj-fallback',
      projections: {
        'proj-plan': { id: 'proj-plan', boardId: 'board-plan', title: '기획 Board' },
        'proj-fallback': { id: 'proj-fallback', boardId: 'board-desk', title: '기본 책상 Board' },
      },
    },
    contextSuggest: {
      byThread: {
        'th-board': {
          resolution: {
            candidates: [
              { ref: 'card-b1', kind: 'browser', excludedBy: 'different_account' },
              { ref: 'card-b2', kind: 'file', excludedBy: null },
            ],
          },
        },
      },
    },
  };

  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = { addEventListener() {}, removeEventListener() {} };
  const block = extractJsBlock(jsSrc, 'UNIFIEDDEBUGDRAWER');
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch', 'BoardThread',
    'contextCandidateLabel', 'resourceGadget', 'TAG', 'console',
    `${block}\nreturn { unifiedDebugCollectSnapshot };`,
  )(
    { importESModule: () => Inspector }, state, doc, win, makeEl,
    { isOn: () => true }, BoardThread,
    view => (view?.id === 'card-b1' ? '분기 계획 브라우저' : null),
    null, '[test]', console,
  );

  // 1. Thread boundBoardId -> projection.title, suggest.resolution.candidates excludedBy, DOM resourceGadget fallback
  const snap1 = api.unifiedDebugCollectSnapshot();
  assert.equal(snap1.context.boardName, '기획 Board');
  assert.equal(snap1.context.boardAttached, true);
  assert.equal(snap1.context.excluded.length, 1);
  assert.equal(snap1.context.excluded[0].id, 'card-b1');
  assert.equal(snap1.context.excluded[0].title, '분기 계획 브라우저');
  assert.equal(snap1.context.excluded[0].reason, 'different_account');
  assert.deepEqual(snap1.resources, sampleResources);

  // 2. When thread has no boundBoardId, falls back to state.boards.activeProjectionId -> projection.title
  state.codex.threads[0].boundBoardId = null;
  const snap2 = api.unifiedDebugCollectSnapshot();
  assert.equal(snap2.context.boardName, '기본 책상 Board');
});

// ============================================================================
// #23: W11 security filter (camelCase/kebab-case keys + space & ~/ paths)
// ============================================================================

test('#23 W11 isSensitiveKey catches camelCase and kebab-case keys without false positives on telemetry counters', () => {
  for (const sensitive of [
    'authToken', 'clientSecret', 'x-api-key', 'myApiKey', 'userPassword',
    'accessToken', 'refreshToken', 'privateKeyPem', 'sessionCookie',
    'oauthCredential', 'x-egdesk-mcp-nonce', 'bearerValue', 'keychainEntry',
    'secret_key', 'auth-header',
  ]) {
    assert.equal(Inspector.isSensitiveKey(sensitive), true, `must flag ${sensitive}`);
  }

  for (const benign of [
    'authFailed', 'itemKey', 'recoveryBackupKey', 'inputTokens', 'roomName',
    'boardName', 'status', 'version', 'keyboardHint', 'metricKey',
  ]) {
    assert.equal(Inspector.isSensitiveKey(benign), false, `must not flag ${benign}`);
  }

  const sanitized = Inspector.sanitizeDebugValue({
    authToken: 'secret-val-1',
    clientSecret: 'secret-val-2',
    'x-api-key': 'secret-val-3',
    authFailed: 2,
    roomName: '기획 방',
  });
  assert.equal('authToken' in sanitized, false);
  assert.equal('clientSecret' in sanitized, false);
  assert.equal('x-api-key' in sanitized, false);
  assert.equal(sanitized.authFailed, 2);
  assert.equal(sanitized.roomName, '기획 방');
});

test('#23 W11 SENSITIVE_PATH_RE masks paths with spaces and general ~/ paths without swallowing unrelated text', () => {
  const cases = [
    ['/Users/alice/My Private Docs/a.pdf', ['My Private Docs', 'a.pdf', 'alice']],
    ['open "/Users/alice/My Private Docs/my report.pdf" failed', ['My Private Docs', 'my report.pdf', 'alice']],
    ['read ~/Documents/report.txt failed', ['~/Documents', 'report.txt']],
    ['read ~/My Private Folder/note.md failed', ['My Private Folder', 'note.md']],
    ['C:\\Users\\alice\\My Private Docs\\secret.txt failed', ['My Private Docs', 'secret.txt']],
  ];
  for (const [raw, forbidden] of cases) {
    assert.equal(Inspector.isSensitivePath(raw), true, `isSensitivePath(${raw})`);
    const out = Inspector.sanitizeDebugText(raw, 200);
    assert.ok(out.includes(Inspector.UNIFIED_DEBUG_DRAWER_COPY.redactedPath), `redacted marker in ${out}`);
    for (const frag of forbidden) {
      assert.equal(out.includes(frag), false, `"${frag}" must not leak in "${out}"`);
    }
  }
  const kept = Inspector.sanitizeDebugText('Error at /Users/alice/a.txt and /var/log/sys.log', 200);
  assert.equal(kept.includes('alice'), false);
  assert.ok(kept.includes('and /var/log/sys.log'), `non-user path stays intact: ${kept}`);
});

// ============================================================================
// #24, #25, #34: CSS contrast, forced-colors, and W11 dark symmetry
// ============================================================================

test('#24 W11/W7/W8 WCAG AA contrast >= 4.5:1 (text) and >= 3:1 (UI) in light and dark schemes', () => {
  const w11Block = extractCssFlagBlock(cssSrc, 'EGDESK_UNIFIED_DEBUG_DRAWER');
  const w7Block = extractCssFlagBlock(cssSrc, 'EGDESK_ONTOLOGY_WORLD_LOOP');
  const w8Block = extractCssFlagBlock(cssSrc, 'EGDESK_PLACE_OBJECT_ONTOLOGY');

  assert.match(w11Block, /\.egd-ud-tab-attention:hover,\s*:root\.egd-unified-debug-drawer #egd-unified-debug-drawer \.egd-ud-tab-attention\.egd-ud-tab-active\s*\{\s*color:\s*var\(--egd-ud-ink\);/);
  const w7NoteMatch = w7Block.match(/\.egd-ontology-loop-conflict-note\s*\{[^}]*color:\s*([^;]+);/);
  assert.ok(w7NoteMatch, 'W7 conflict note color rule exists');
  assert.doesNotMatch(w7Block, /inset 2px 0 0 var\(--egd-warning\)/, 'W7 conflict bar uses --egd-warning-ink');
  assert.doesNotMatch(w7Block, /border-left-color:\s*var\(--egd-warning\);/, 'W7 conflict border uses --egd-warning-ink');

  const w8SharedMatch = w8Block.match(/--egd-place-ink-shared:\s*([^;]+);/);
  assert.ok(w8SharedMatch, 'W8 --egd-place-ink-shared token exists');

  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const c = expr => resolveColor(expr, props);

    // W11 attention tab active + hover
    assert.ok(contrastRatio(c('var(--egd-on-surface)'), c('var(--egd-primary-container)')) >= 4.5, `${scheme} W11 active tab`);
    assert.ok(contrastRatio(c('var(--egd-on-surface)'), c('var(--egd-hover)')) >= 4.5, `${scheme} W11 hover tab`);

    // W7 conflict note text & warning-ink bar
    const noteColor = c(w7NoteMatch[1].trim());
    const conflictBg = compositeOver(c('color-mix(in srgb, var(--egd-warning) 6%, transparent)'), c('var(--egd-surface)'));
    assert.ok(contrastRatio(noteColor, c('var(--egd-surface)')) >= 4.5, `${scheme} W7 note on surface`);
    assert.ok(contrastRatio(noteColor, conflictBg) >= 4.5, `${scheme} W7 note on conflict bg`);
    assert.ok(contrastRatio(noteColor, c('var(--egd-hover)')) >= 4.5, `${scheme} W7 note on hover`);
    assert.ok(contrastRatio(c('var(--egd-warning-ink)'), c('var(--egd-surface)')) >= 3.0, `${scheme} W7 bar on surface`);
    assert.ok(contrastRatio(c('var(--egd-warning-ink)'), c('var(--egd-surface-elevated)')) >= 3.0, `${scheme} W7 bar on elevated`);

    // W8 shared Board label
    const sharedColor = c(w8SharedMatch[1].trim());
    assert.ok(contrastRatio(sharedColor, c('var(--egd-surface)')) >= 4.5, `${scheme} W8 shared on surface`);
    assert.ok(contrastRatio(sharedColor, c('var(--egd-surface-elevated)')) >= 4.5, `${scheme} W8 shared on elevated`);
    assert.ok(contrastRatio(sharedColor, c('var(--egd-topbar)')) >= 4.5, `${scheme} W8 shared on topbar`);
  }
});

test('#25 W2/W7 forced-colors: active provides border indicators independent of box-shadow/background', () => {
  const w2Rules = readCssRules(extractCssFlagBlock(cssSrc, 'EGDESK_ONTOLOGY_HUMAN_MAP'))
    .filter(r => r.media.some(m => m.includes('forced-colors: active')));
  const w7Rules = readCssRules(extractCssFlagBlock(cssSrc, 'EGDESK_ONTOLOGY_WORLD_LOOP'))
    .filter(r => r.media.some(m => m.includes('forced-colors: active')));

  const hasBorderDecl = (rules, sel) => rules.some(r =>
    r.selectors.includes(sel) && r.declarations.some(([prop]) => prop === 'border' || prop === 'border-inline-start'));

  assert.equal(hasBorderDecl(w2Rules, '.egd-ontology-human-contradicts'), true);
  assert.equal(hasBorderDecl(w2Rules, '.egd-ontology-human-selected'), true);
  assert.equal(hasBorderDecl(w2Rules, '.egd-ontology-human-part.egd-ontology-human-selected'), true);
  assert.equal(hasBorderDecl(w7Rules, '.egd-ontology-loop-protected'), true);
  assert.equal(hasBorderDecl(w7Rules, '.egd-ontology-loop-conflict'), true);
  assert.equal(hasBorderDecl(w7Rules, '.egd-ontology-loop-highlight'), true);
});

test('#34 W11 system dark media and forced dark/light rules keep color-scheme and border-color symmetry inside flag block', () => {
  const w11Rules = readCssRules(extractCssFlagBlock(cssSrc, 'EGDESK_UNIFIED_DEBUG_DRAWER'));
  const sysDark = w11Rules.find(r =>
    r.media.length === 1 && r.media[0] === '(prefers-color-scheme: dark)'
    && r.selectors.includes(':root:not([data-egd-theme="light"]) #egd-unified-debug-drawer'));
  const forcedDark = w11Rules.find(r =>
    r.media.length === 0 && r.selectors.includes(':root[data-egd-theme="dark"] #egd-unified-debug-drawer'));
  const forcedLight = w11Rules.find(r =>
    r.media.length === 0 && r.selectors.includes(':root[data-egd-theme="light"] #egd-unified-debug-drawer'));

  assert.ok(sysDark, 'system dark rule exists inside W11 flag block');
  assert.ok(forcedDark, 'forced dark twin exists inside W11 flag block');
  assert.ok(forcedLight, 'forced light symmetry rule exists inside W11 flag block');
  assert.deepEqual(sysDark.declarations, forcedDark.declarations);
  const darkDecls = Object.fromEntries(sysDark.declarations);
  assert.equal(darkDecls['color-scheme'], 'dark');
  assert.equal(darkDecls['border-color'], 'var(--egd-line-strong)');
  assert.equal(Object.fromEntries(forcedLight.declarations)['color-scheme'], 'light');
});

// ============================================================================
// #26: W7 keyboard focus retention on correct-talk / forbid-talk buttons
// ============================================================================

test('#26 W7 correct-talk and forbid-talk buttons retain keyboard focus on composer-unavailable error and full card rerender', async (t) => {
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const seed = JSON.parse(readApp('overlay/resources/ontology/graph.json'));
  const graph = {
    ...seed,
    mapV2: true,
    windowLog: true,
    nodes: [
      ...(seed.nodes || []),
      {
        id: 'fact-focus-test',
        type: 'fact',
        layer: 'physical',
        timeSlice: 'present',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        attribute: 'RAM',
        value: '64GB',
        label: 'RAM 64GB',
      },
    ],
  };

  let activeEl = null;
  const fakeDoc = {
    documentElement: makeEl('html'),
    get activeElement() { return activeEl; },
    setActive(n) { activeEl = n; },
    addEventListener() {},
    removeEventListener() {},
  };
  const mk = (tag, props = {}, ...c) => {
    const n = makeEl(tag, props, ...c);
    n._ownerDoc = fakeDoc;
    return n;
  };
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    headers: { get: n => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
    json: async () => (String(url).endsWith('egdesk-ontology-binding.json')
      ? { version: 1, profileId: PROFILE, token: TOKEN }
      : graph),
  });
  const cleanups = [];
  t.after(() => {
    cleanups.forEach(fn => fn());
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const body = mk('div');
  const card = mk('div', { id: 'card-onto-1', class: 'egd-ontology-card' }, body);
  fakeDoc.documentElement.appendChild(card);

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el: mk,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
      composeMemoryTalk: () => false,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => ({ root: card, slots: { identity: mk('div'), content: body }, onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: mk,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await new Promise(r => setTimeout(r, 25));

  const entry = body.querySelector('[data-testid="ontology-human-entry"]');
  assert.ok(entry);
  entry.dispatchEvent({ type: 'click' });

  // 1. Clicking correct-talk when composer is unavailable keeps focus on correct-talk
  const correctBtn1 = body.querySelector('[data-testid="ontology-loop-correct-talk"]');
  assert.ok(correctBtn1);
  correctBtn1.focus();
  correctBtn1.dispatchEvent({ type: 'click' });
  assert.equal(activeEl?.dataset?.testid, 'ontology-loop-correct-talk');
  assert.ok(body.querySelector('[data-testid="ontology-loop-compose-missing"]'));

  // 2. Full card rerender while focused on correct-talk restores focus to correct-talk (not item)
  card._ontologyRender();
  assert.equal(activeEl?.dataset?.testid, 'ontology-loop-correct-talk');

  // 3. Clicking forbid-talk and rerendering keeps focus on forbid-talk
  const forbidBtn1 = body.querySelector('[data-testid="ontology-loop-forbid-talk"]');
  assert.ok(forbidBtn1);
  forbidBtn1.focus();
  forbidBtn1.dispatchEvent({ type: 'click' });
  assert.equal(activeEl?.dataset?.testid, 'ontology-loop-forbid-talk');

  card._ontologyRender();
  assert.equal(activeEl?.dataset?.testid, 'ontology-loop-forbid-talk');
});

// ============================================================================
// #27 & #33: W8 topbar host, boardDrawUi guard, aria-label restore, selection ref lines
// ============================================================================

test('#27 & #33 W8 mounts card badges in slots.topbar, guards boardDrawUi, restores Board aria-label, and hooks selection changes', () => {
  const root = makeEl('html');
  const layer = makeEl('div', { id: 'egd-canvas-layer' });
  const regionHead = makeEl('div', { class: 'egd-board-region-head' },
    makeEl('button', { class: 'egd-board-region-title' }, '개인 작업실'));
  const region = makeEl('div', { id: 'proj-1', class: 'egd-board-region', 'aria-label': '원래 보드 라벨' }, regionHead);
  const topbar = makeEl('div', { class: 'egd-desk-window-titlebar' });
  const header = makeEl('div', { class: 'egd-card-header' }, topbar);
  const card = makeEl('div', { id: 'card-free', class: 'egd-canvas-card egd-desk-window' }, header);
  card._deskWindowShell = { slots: { topbar, header } };
  layer.appendChild(region);
  layer.appendChild(card);
  root.appendChild(layer);

  let lookOn = true;
  let drawCalls = 0;
  let newAgendaCalls = 0;
  const state = {
    activeEntityId: null,
    codex: { boardDrawUi: false },
    agenda: { switcherQuery: '', switcherFilter: 'all' },
    boards: {
      projections: {
        'proj-1': { id: 'proj-1', boardId: 'b-1', title: '개인 작업실', members: [], source: { agenda: {} } },
      },
    },
  };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
  };
  const geoms = new Map([
    ['proj-1', { x: 0, y: 0, width: 600, height: 500 }],
    ['card-free', { x: 40, y: 40, width: 280, height: 220 }],
  ]);

  const block = extractJsBlock(jsSrc, 'PLACEONTOLOGY');
  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'MemoState', 'MemoLink',
    'designVirtualWatch', 'persistentEntityGeometry', 'el', 'deskIcon',
    'startBoardDraw', 'createNewAgenda', 'agendaListEntries', 'agendaFilterCounts',
    'BoardLifecycle', 'coerceAgendaStore',
    `${block}\nreturn { bridgePlaceObjectOntologyField, placeOntologyRenderSwitcher, syncPlaceObjectOntologyActive };`,
  )(
    state, doc, win, SurfaceState, { memoTetherSegment: () => ({ x1: 0, y1: 0, length: 10, angle: 0 }) },
    { directPlaceReferenceLines: () => [] },
    { isOn: () => lookOn },
    node => geoms.get(node?.id) || null,
    makeEl,
    () => makeEl('span'),
    () => { drawCalls += 1; },
    () => { newAgendaCalls += 1; },
    () => [{ id: 'b-1', title: '개인 작업실', current: true, count: 0 }],
    () => ({ all: 1, recent: 1, closed: 0, archived: 0 }),
    { trashedBoardEntries: () => [], boardArchiveAction: () => ({ archive: true, label: '보관' }) },
    () => ({}),
  );

  api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });

  // #27a: Badge placed inside slots.topbar, not stacked as a sibling in slots.header
  assert.ok(topbar.querySelector('.egd-card-place-status'), 'status badge lives inside slots.topbar');
  assert.equal(header.children.filter(c => c.classList.contains('egd-card-place-status')).length, 0);

  // #27b: With boardDrawUi=false, primary switcher button falls back to createNewAgenda(), not startBoardDraw()
  const switcher = makeEl('div', { id: 'egd-agenda-switcher' });
  root.appendChild(switcher);
  api.placeOntologyRenderSwitcher(switcher);
  const primaryOff = switcher.querySelector('.egd-agenda-switch-action-primary');
  assert.equal(primaryOff.dataset.action, 'new');
  primaryOff.onclick({ stopPropagation() {} });
  assert.equal(drawCalls, 0);
  assert.equal(newAgendaCalls, 1);

  // With boardDrawUi=true, primary action exposes canvas-draw and calls startBoardDraw()
  state.codex.boardDrawUi = true;
  api.placeOntologyRenderSwitcher(switcher);
  const primaryOn = switcher.querySelector('.egd-agenda-switch-action-primary');
  assert.equal(primaryOn.dataset.action, 'draw');
  primaryOn.onclick({ stopPropagation() {} });
  assert.equal(drawCalls, 1);

  // #33b: Board aria-label replaced when ON, restored cleanly when OFF
  assert.notEqual(region.getAttribute('aria-label'), '원래 보드 라벨');
  lookOn = false;
  api.syncPlaceObjectOntologyActive();
  assert.equal(region.getAttribute('aria-label'), '원래 보드 라벨');

  // #33a: setActiveEntity and setSelectedEntities call placeOntologyScheduleRefLines()
  const setActiveFn = jsSrc.slice(jsSrc.indexOf('  function setActiveEntity('), jsSrc.indexOf('  function setSelectedEntities('));
  const setSelectedFn = jsSrc.slice(jsSrc.indexOf('  function setSelectedEntities('), jsSrc.indexOf('  function viewportToCanvasPoint('));
  assert.equal((setActiveFn.match(/placeOntologyScheduleRefLines\(\)/g) || []).length, 2);
  assert.equal((setSelectedFn.match(/placeOntologyScheduleRefLines\(\)/g) || []).length, 2);
});

// ============================================================================
// #28: W10 toggle-off cleanup, non-rAF glide settle, Escape guard/focus, askBtn aria-label
// ============================================================================

test('#28 W10 removes briefing rows on OFF, settles non-rAF glide, guards Escape over modals, restores focus, and updates askBtn aria-label', () => {
  const root = makeEl('html');
  const layer = makeEl('div', { id: 'egd-canvas-layer' });
  const c1 = makeEl('div', { id: 'card-1', class: 'egd-canvas-card egd-browser-card', data: { title: '대시보드' } });
  const c2 = makeEl('div', { id: 'card-2', class: 'egd-canvas-card egd-file-card', data: { title: '요약서' } });
  const msgStack = makeEl('div', { class: 'egd-codex-message-stack' });
  const meta = makeEl('div', { class: 'egd-codex-message-meta' });
  msgStack.appendChild(meta);
  root.appendChild(layer);
  layer.appendChild(c1);
  layer.appendChild(c2);
  root.appendChild(msgStack);

  let lookOn = true;
  let activeEl = null;
  const winListeners = new Map();
  const doc = {
    documentElement: root,
    get activeElement() { return activeEl; },
    setActive(n) { activeEl = n; },
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const mk = (tag, props = {}, ...children) => {
    const n = makeEl(tag, props, ...children);
    n._ownerDoc = doc;
    return n;
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    // Intentionally omit requestAnimationFrame to test non-rAF immediate settle
    addEventListener(t, fn) { if (!winListeners.has(t)) winListeners.set(t, new Set()); winListeners.get(t).add(fn); },
    removeEventListener(t, fn) { winListeners.get(t)?.delete(fn); },
  };
  const state = {
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 1,
    zoomTarget: 1,
    codex: { activeThreadId: 't1' },
    rememberCanvasReturnView() {},
    setCanvasViewportTarget(cam) {
      if (cam?.pan) { state.pan = { ...cam.pan }; state.panTarget = { ...cam.pan }; }
      if (Number.isFinite(cam?.zoom)) { state.zoom = cam.zoom; state.zoomTarget = cam.zoom; }
    },
  };
  const geoms = new Map([
    ['card-1', { x: 100, y: 100, width: 420, height: 320 }],
    ['card-2', { x: 760, y: 120, width: 420, height: 320 }],
  ]);

  const block = extractJsBlock(jsSrc, 'CANVASBRIEFING');
  const api = new Function(
    'ChromeUtils', 'TAG', 'console', 'window', 'document', 'performance', 'state',
    'designVirtualWatch', 'prefersReducedMotion', 'el', 'svgEl',
    'persistentEntityGeometry', 'minimapEntityTitle', 'safeViewportRect',
    `${block}\nreturn { bridgeCanvasAnswerBriefingField, canvasAnswerBriefingPlaceChips, syncCanvasAnswerBriefingActive, getFlow: () => canvasAnswerBriefingFlow };`,
  )(
    { importESModule: () => BriefingFlow }, '[test]', console, win, doc,
    { now: () => 1000 }, state, { isOn: () => lookOn }, () => false, mk, mk,
    card => geoms.get(card?.id) || null,
    card => card.dataset?.title || card.id,
    () => ({ left: 80, top: 64, right: 1240, bottom: 680, width: 1160, height: 616 }),
  );

  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });
  const msg = {
    id: 'm1', answerId: 'ans-1', role: 'assistant', status: 'completed',
    briefing: {
      id: 'b1',
      steps: [
        { id: 's1', target: { cardId: 'card-1' }, label: '첫 번째 화면' },
        { id: 's2', target: { cardId: 'card-2' }, label: '두 번째 문서' },
      ],
    },
  };
  const row = api.canvasAnswerBriefingPlaceChips(msgStack, { id: 't1' }, msg, meta);
  assert.ok(row);

  const chips = row.querySelectorAll('.egd-canvas-briefing-chip');
  const askBtn = row.querySelector('[data-testid="canvas-briefing-ask"]');
  assert.equal(chips.length, 2);

  // 1. Click step 0 (no rAF) -> settles to 'active' (never stuck at 'gliding')
  chips[0].onclick({ preventDefault() {}, stopPropagation() {}, currentTarget: chips[0] });
  assert.equal(api.getFlow().status, 'active');
  assert.equal(row.dataset.briefingState, 'active');
  assert.equal(askBtn.getAttribute('aria-label'), BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.askAria('첫 번째 화면'));

  // 2. Click step 1 -> askBtn aria-label dynamically updates to step 1's label
  chips[1].onclick({ preventDefault() {}, stopPropagation() {}, currentTarget: chips[1] });
  assert.equal(askBtn.getAttribute('aria-label'), BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.askAria('두 번째 문서'));

  // 3. Escape while an open modal exists does NOT interrupt briefing
  const modal = mk('aside', { id: 'egd-unified-debug-drawer', role: 'dialog' });
  root.appendChild(modal);
  let escPrevented = false;
  let escStopped = false;
  for (const fn of [...(winListeners.get('keydown') || [])]) {
    fn({ key: 'Escape', preventDefault() { escPrevented = true; }, stopPropagation() { escStopped = true; } });
  }
  assert.equal(escPrevented, false);
  assert.equal(api.getFlow().status, 'active');
  modal.remove();

  // 4. Focus inside onsite layer + Escape -> stops propagation, interrupts, and restores focus to step 1 chip
  const onsiteClose = root.querySelector('[data-testid="briefing-ann-close"]');
  assert.ok(onsiteClose);
  onsiteClose.focus();
  assert.equal(activeEl, onsiteClose);
  for (const fn of [...(winListeners.get('keydown') || [])]) {
    fn({ key: 'Escape', preventDefault() { escPrevented = true; }, stopPropagation() { escStopped = true; } });
  }
  assert.equal(escPrevented, true);
  assert.equal(escStopped, true);
  assert.equal(api.getFlow().status, 'idle');
  assert.equal(activeEl, chips[1], 'focus returns to active briefing step chip');

  // 5. Toggle W10 OFF -> .egd-canvas-briefing-row removed cleanly
  lookOn = false;
  api.syncCanvasAnswerBriefingActive();
  assert.equal(root.querySelectorAll('.egd-canvas-briefing-row').length, 0);
});

// ============================================================================
// #29, #30, #31: W12 empty Board Thread classification, cleanup, W11/S11 debug
// ============================================================================

test('#29, #30, #31 W12 classifies empty Board Thread as empty, cleans up P7 attrs on clear/teardown, and routes debug to W11', () => {
  const root = makeEl('html');
  const dmEmpty = makeEl('div', { class: 'egd-codex-empty-state egd-codex-empty-state-dm', 'data-egd-show': 'quiet' });
  const boardEmpty = makeEl('div', { class: 'egd-codex-empty-state' },
    makeEl('div', { class: 'egd-codex-empty-eyebrow' }, '새 대화'),
    makeEl('div', { class: 'egd-codex-empty-title' }, '어떤 일을 함께할까요?'));
  const boardBlocked = makeEl('div', { class: 'egd-codex-empty-state' },
    makeEl('div', { class: 'egd-codex-empty-eyebrow' },
      makeEl('span', { class: 'egd-codex-engine-badge', data: { testid: 'chat-empty-engine' } }, 'Claude')),
    makeEl('div', { class: 'egd-codex-empty-title' }, '연결 필요'));
  const chip = makeEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });
  const recoveryOpener = makeEl('button', { id: 'egd-recovery-open', class: 'egd-rail-icon' });
  for (const n of [dmEmpty, boardEmpty, boardBlocked, chip, recoveryOpener]) root.appendChild(n);

  let pdOn = false;
  let unifiedOn = true;
  let unifiedOpened = 0;
  let recoveryCount = 2;
  const state = {
    surface: { recoveryProtected: false, recoveryBackupKey: null, recoveryAcknowledged: false },
    codex: {
      connected: false,
      authStatus: { isLoggedIn: true },
      engines: [{ id: 'codex', status: 'error' }],
      threads: [{ id: 'th-1', engineId: 'codex' }],
      activeThreadId: 'th-1',
    },
  };
  const doc = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const win = { addEventListener() {}, removeEventListener() {} };

  const block = extractJsBlock(jsSrc, 'FIRSTRUNCALMONBOARDING');
  const api = new Function(
    'FirstRun', 'ShowNotTell', 'ChatState', 'state', 'document', 'window', 'el',
    'designVirtualWatch', 'progressiveDisclosureModule', 'progressiveDisclosureOn',
    'recoveryStore', 'unifiedDebugDrawerOn', 'openUnifiedDebugDrawer', 'TAG', 'console',
    `${block}\nreturn {
      bridgeFirstRunCalmOnboardingField,
      firstRunCalmSyncEmptyStates,
      firstRunCalmMarkEngineChip,
      firstRunCalmSyncRecoveryFact,
      firstRunCalmRunToolCommand,
      firstRunCalmTeardown,
    };`,
  )(
    FirstRun, ShowNotTell, ChatState, state, doc, win, makeEl,
    { isOn: () => true }, () => PD, () => pdOn,
    () => ({ list: () => Array.from({ length: recoveryCount }) }),
    () => unifiedOn,
    () => { unifiedOpened += 1; return true; },
    '[test]', console,
  );

  api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true }, ...state.codex });

  // #29: Normal empty Board Thread -> 'empty', blocked Board Thread -> 'error'
  assert.equal(dmEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(boardEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(boardBlocked.getAttribute('data-egd-calm-state'), 'error');

  // #30: P7 attrs set while errored, cleared when recovered (and S11 off)
  assert.equal(chip.getAttribute('data-egd-engine-error'), 'true');
  assert.equal(chip.getAttribute('data-egd-p7-fact'), 'true');
  assert.equal(recoveryOpener.getAttribute('data-egd-attention'), 'true');
  assert.equal(recoveryOpener.getAttribute('data-egd-p7-fact'), 'true');

  state.codex.connected = true;
  state.codex.engines = [{ id: 'codex', status: 'ready', installed: true }];
  recoveryCount = 0;
  api.firstRunCalmMarkEngineChip(chip, state.codex.threads[0], state.codex);
  api.firstRunCalmSyncRecoveryFact(0);
  assert.equal(chip.hasAttribute('data-egd-engine-error'), false);
  assert.equal(chip.hasAttribute('data-egd-p7-fact'), false);
  assert.equal(recoveryOpener.hasAttribute('data-egd-attention'), false);
  assert.equal(recoveryOpener.hasAttribute('data-egd-p7-fact'), false);

  // Re-apply P7 attrs and verify teardown clears them when S11 is off
  state.codex.connected = false;
  recoveryCount = 1;
  api.firstRunCalmMarkEngineChip(chip, state.codex.threads[0], state.codex);
  api.firstRunCalmSyncRecoveryFact(1);
  assert.equal(chip.getAttribute('data-egd-engine-error'), 'true');
  assert.equal(recoveryOpener.getAttribute('data-egd-attention'), 'true');
  api.firstRunCalmTeardown();
  assert.equal(chip.hasAttribute('data-egd-engine-error'), false);
  assert.equal(recoveryOpener.hasAttribute('data-egd-attention'), false);

  // When S11 IS active, teardown preserves S11's attributes
  api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true }, ...state.codex });
  pdOn = true;
  api.firstRunCalmTeardown();
  assert.equal(chip.getAttribute('data-egd-engine-error'), 'true');
  assert.equal(recoveryOpener.getAttribute('data-egd-attention'), 'true');
  pdOn = false;

  // #31: W12 debug command prefers W11 openUnifiedDebugDrawer(), and S11 diagnosticsDebug targets W11 button
  api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true }, ...state.codex });
  assert.equal(api.firstRunCalmRunToolCommand('debug'), true);
  assert.equal(unifiedOpened, 1);
  assert.ok(PD.PROGRESSIVE_GROUP_TARGETS.diagnosticsDebug.includes('#egd-desk-rail #egd-unified-debug-drawer-open'));

  // #29 dynamic sync hooks exist in switcher, minimap, memo, chat, and ontology
  assert.match(jsSrc, /firstRunCalmSyncEmptyStates\(panel\)/);
  assert.match(jsSrc, /firstRunCalmSyncEmptyStates\(list\)/);
  assert.match(jsSrc, /firstRunCalmSyncEmptyStates\(root\)/);
  assert.match(jsSrc, /firstRunCalmSyncEmptyStates\(messages\)/);
  assert.match(ontoSrc, /recordLinks\?\.syncCalmEmptyStates\?\.\(/);
});

// ============================================================================
// #32: W13 unique trayId across HUD + Canvas cards and inputRow Escape/focus
// ============================================================================

test('#32 W13 assigns distinct trayIds across HUD and Canvas cards for the same thread and handles inputRow Escape with focus restore', () => {
  const root = makeEl('html');
  let activeEl = null;
  const doc = {
    documentElement: root,
    get activeElement() { return activeEl; },
    setActive(n) { activeEl = n; },
    getElementById: id => root.querySelector(`#${id}`),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const mk = (tag, props = {}, ...c) => {
    const n = makeEl(tag, props, ...c);
    n._ownerDoc = doc;
    return n;
  };
  const makeComposer = (hostId, hostClass) => {
    const attachBtn = mk('button', { type: 'button', data: { testid: 'chat-attach-open' } }, '+');
    const tray = mk('div', { class: 'egd-chat-input-tray' }, attachBtn);
    const input = mk('textarea', { class: 'egd-codex-input' });
    const inputRow = mk('div', { class: 'egd-codex-input-row' }, tray, input);
    const footer = mk('div', { class: 'egd-codex-footer' }, inputRow);
    const host = mk('div', { id: hostId, class: hostClass }, footer);
    root.appendChild(host);
    return { host, footer, inputRow, tray, input, attachBtn };
  };

  const hud = makeComposer('egd-codex-hud', 'egd-codex-hud');
  const card = makeComposer('card-chat-7', 'egd-canvas-card egd-chat-card');
  const state = { codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } };
  const block = extractJsBlock(jsSrc, 'CHATFIRSTCOMPOSER');
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch', 'ChatState',
    'ChatStatusView', 'codexRuns', 'chatRequestProjectSelection', 'chatRoomProjectState',
    'TAG', 'console',
    `${block}\nreturn { bridgeChatFirstComposerField, chatFirstComposerEnhance };`,
  )(
    { importESModule: () => CFC }, state, doc, { addEventListener() {}, removeEventListener() {} },
    mk, { isOn: () => true }, ChatState, { waitingAskCount: () => 0 }, () => [],
    () => ({ target: null, invalid: false }), () => ({ status: 'ready', value: { status: 'none' } }),
    '[test]', console,
  );

  api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
  const sharedThread = { id: 'room-shared', inputSources: [], briefingInputs: [] };
  api.chatFirstComposerEnhance({ footer: hud.footer, thread: sharedThread, codex: state.codex });
  api.chatFirstComposerEnhance({ footer: card.footer, thread: sharedThread, codex: state.codex });

  assert.ok(hud.tray.id && card.tray.id);
  assert.notEqual(hud.tray.id, card.tray.id, 'HUD and Canvas chat card must have distinct trayIds');
  const hudToggle = hud.inputRow.querySelector('[data-testid="chat-composer-controls-toggle"]');
  const cardToggle = card.inputRow.querySelector('[data-testid="chat-composer-controls-toggle"]');
  assert.equal(hudToggle.getAttribute('aria-controls'), hud.tray.id);
  assert.equal(cardToggle.getAttribute('aria-controls'), card.tray.id);

  // Shortcut on inputRow opens tray; focus inside tray + Escape on inputRow collapses and restores focus to toggleBtn
  const openEv = hud.inputRow.dispatchEvent({ type: 'keydown', altKey: true, key: '.', code: 'Period' });
  assert.equal(openEv.defaultPrevented, true);
  assert.equal(hud.inputRow.dataset.egdComposerRevealed, 'true');

  hud.attachBtn.focus();
  assert.equal(activeEl, hud.attachBtn);
  const escEv = hud.inputRow.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(hud.inputRow.dataset.egdComposerRevealed, 'false');
  assert.equal(activeEl, hudToggle, 'focus returns from collapsed tray to toggle button');
});

// ============================================================================
// Hook scope & off-path byte-identity proof via git show (EGUARD-safe)
// ============================================================================

test('R3-v-fix-medlow keeps V9 hook scope clean and onCodexChange first line pinned', () => {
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

test('R3-v-fix-medlow off-path byte-identity (git show 56f14bd4 vs pinned implementation commit, EGUARD-safe)', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. No new flags: codex-bridge-server.mjs & egdesk-real-engine-check.mjs are byte-identical to BASE_COMMIT
  for (const rel of ['helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs']) {
    assert.equal(gitShow(CANDIDATE_COMMIT, rel), gitShow(BASE_COMMIT, rel), `${rel} unchanged from B`);
  }

  // 2. eg-desk-surface.uc.css outside existing EGD-FLAG-BEGIN..END blocks matches BASE_COMMIT byte-for-byte
  const stripFlagCss = src => src.replace(
    /\/\* EGD-FLAG-BEGIN (EGDESK_(?:ONTOLOGY_HUMAN_MAP|ONTOLOGY_WORLD_LOOP|PLACE_OBJECT_ONTOLOGY|UNIFIED_DEBUG_DRAWER)) \*\/[\s\S]*?\/\* EGD-FLAG-END \1 \*\//g,
    '/* STRIPPED $1 */',
  );
  assert.equal(
    stripFlagCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripFlagCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'eg-desk-surface.uc.css outside existing flag blocks is byte-identical to B',
  );

  // 3. eg-desk-surface.uc.js outside existing V9 flag blocks and default-off tagged hooks matches BASE_COMMIT byte-for-byte
  const stripFlagJs = src => src
    .replace(/  \/\/ EGD-DESIGN-V9-(PLACEONTOLOGY|CANVASBRIEFING|UNIFIEDDEBUGDRAWER|FIRSTRUNCALMONBOARDING|CHATFIRSTCOMPOSER)-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-\1-JS-END/g, '  // STRIPPED $1')
    .replace(/\n[^\n]*\/\/ EGDESK_(?:PLACE_OBJECT_ONTOLOGY|FIRST_RUN_CALM_ONBOARDING) \(default off\)[^\n]*/g, '');
  assert.equal(
    stripFlagJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripFlagJs(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside existing flag blocks & default-off hooks is byte-identical to B',
  );

  // 4. EGDeskSurfaceOntology.mjs outside existing W7/W12 default-off hooks matches BASE_COMMIT byte-for-byte
  const stripOnto = src => src
    .replace(/  \/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/g, '  // STRIPPED ONTOWORLDLOOP')
    .replace(/\n[^\n]*\/\/ EGDESK_(?:ONTOLOGY_WORLD_LOOP|FIRST_RUN_CALM_ONBOARDING) \(default off\)[^\n]*/g, '');
  assert.equal(
    stripOnto(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    stripOnto(gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    'EGDeskSurfaceOntology.mjs outside W7/W12 flag hooks is byte-identical to B',
  );
});
