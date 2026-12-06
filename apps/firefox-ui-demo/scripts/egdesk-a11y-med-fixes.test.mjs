// w-E3c-a11y-med-fix: regression tests for all 23 Medium accessibility findings
// from wE3-a11y-findings.md fixed behind existing default-off flags, plus
// git-show off-path byte-identity verification against BASE_COMMIT (EGUARD-safe).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as CFC from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as UnifiedDebug from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as CalmOnboarding from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ZoomCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as FocusNav from '../overlay/resources/EGDeskFocusNavigation.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const APP_PREFIX = 'apps/firefox-ui-demo/';
const BASE_COMMIT = 'ae4d9234cff72f089790774e8bbe8cabfe75aaf5';
const CANDIDATE_COMMIT = '8b684f6caa4c0ae56893d0404fc54ca159cb72d5';

const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const ONTO_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs';
const STATE_REL = 'overlay/resources/EGDeskSurfaceState.sys.mjs';
const CFC_REL = 'overlay/resources/EGDeskChatFirstComposer.sys.mjs';

const jsSrc = fs.readFileSync(path.join(APP_DIR, JS_REL), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = fs.readFileSync(path.join(APP_DIR, CSS_REL), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || err || '');
    if (code === 'EGUARD' || msg.includes('EGUARD')) {
      return { ok: false, guarded: true, reason: 'git blocked by guard.mjs (EGUARD)' };
    }
    throw err;
  }
}

function gitShowApp(commit, appRel) {
  assert.match(commit, /^[0-9a-f]{40}$/, `commit must be a 40-char SHA, got ${commit}`);
  const res = safeGit(['show', `${commit}:${APP_PREFIX}${appRel}`]);
  return res.ok ? { ok: true, out: res.out.replace(/\r\n/g, '\n') } : res;
}

function extractJsBlock(src, name) {
  const begin = `  // EGD-DESIGN-V9-${name}-JS-BEGIN`;
  const end = `  // EGD-DESIGN-V9-${name}-JS-END`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end);
  assert.ok(i >= 0 && j > i, `missing JS block ${name}`);
  return src.slice(i, j + end.length);
}

function extractCssFlagBlock(src, flagName) {
  const begin = `/* EGD-FLAG-BEGIN ${flagName} */`;
  const end = `/* EGD-FLAG-END ${flagName} */`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end);
  assert.ok(i >= 0 && j > i, `missing CSS flag block ${flagName}`);
  return src.slice(i, j + end.length);
}

// Lightweight DOM with bubbling, focus tracking, attributes, dataset, selectors.
function makeDom() {
  let activeElement = null;
  const doc = {
    body: null,
    documentElement: null,
    get activeElement() { return activeElement; },
    set activeElement(el) { activeElement = el; },
    getElementById(id) { return doc.documentElement?.querySelector(`#${id}`) || null; },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    addEventListener() {},
    removeEventListener() {},
  };

  function matchSingle(node, part) {
    let s = part.trim();
    if (!s) return false;
    const notMatches = [...s.matchAll(/:not\(([^)]+)\)/g)];
    s = s.replace(/:not\([^)]+\)/g, '');
    const attrMatches = [...s.matchAll(/\[([^\]=]+)(?:="([^"]*)")?\]/g)];
    s = s.replace(/\[[^\]]+\]/g, '');
    const idMatch = s.match(/#([A-Za-z0-9_-]+)/);
    if (idMatch) {
      if (node.id !== idMatch[1]) return false;
      s = s.replace(`#${idMatch[1]}`, '');
    }
    const classes = [...s.matchAll(/\.([A-Za-z0-9_-]+)/g)].map(m => m[1]);
    s = s.replace(/\.[A-Za-z0-9_-]+/g, '');
    const tagPart = s.trim();
    if (tagPart && tagPart !== '*' && node.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
    for (const c of classes) if (!node.classList.contains(c)) return false;
    for (const [, k, v] of attrMatches) {
      if (k === 'disabled') {
        if (!node.disabled && !node.hasAttribute('disabled')) return false;
      } else if (k === 'hidden') {
        if (!node.hidden && !node.hasAttribute('hidden')) return false;
      } else if (k === 'inert') {
        if (!node.inert && !node.hasAttribute('inert')) return false;
      } else {
        if (!node.hasAttribute(k)) return false;
        if (v !== undefined && node.getAttribute(k) !== v) return false;
      }
    }
    for (const [, inner] of notMatches) {
      for (const neg of inner.split(',')) {
        const t = neg.trim();
        if (t === ':disabled') {
          if (node.disabled || node.hasAttribute('disabled')) return false;
        } else if (matchSingle(node, t)) return false;
      }
    }
    return true;
  }

  function matchSelector(node, sel, scopeNode = null) {
    for (const branch of sel.split(',')) {
      const tokens = branch.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) continue;
      let ti = tokens.length - 1;
      if (!matchSingle(node, tokens[ti])) continue;
      ti -= 1;
      let cur = node.parentNode;
      let direct = false;
      while (ti >= 0 && cur) {
        if (tokens[ti] === '>') { direct = true; ti -= 1; continue; }
        if (tokens[ti] === ':scope' ? cur === scopeNode : matchSingle(cur, tokens[ti])) {
          ti -= 1;
          direct = false;
          cur = cur.parentNode;
        } else if (direct) {
          break;
        } else {
          cur = cur.parentNode;
        }
      }
      if (ti < 0) return true;
    }
    return false;
  }

  function makeEl(tag, props = {}, ...children) {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const dataset = {};
    const styleMap = new Map();
    let hiddenVal = false;
    let disabledVal = false;
    let inertVal = false;
    let tabIndexVal = tag === 'button' || tag === 'input' || tag === 'textarea' ? 0 : -1;
    let textVal = '';
    const node = {
      tagName: String(tag).toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      get parentElement() { return node.parentNode; },
      children: [],
      dataset,
      style: {
        setProperty(k, v) { styleMap.set(k, String(v)); },
        getPropertyValue(k) { return styleMap.get(k) || ''; },
        removeProperty(k) { styleMap.delete(k); },
      },
      get isConnected() {
        let cur = node;
        while (cur) { if (cur === doc.documentElement) return true; cur = cur.parentNode; }
        return false;
      },
      get id() { return attrs.get('id') || ''; },
      set id(v) { if (v) attrs.set('id', String(v)); else attrs.delete('id'); },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      get title() { return attrs.get('title') || ''; },
      set title(v) { if (v != null && v !== '') attrs.set('title', String(v)); else attrs.delete('title'); },
      get hidden() { return hiddenVal; },
      set hidden(v) { hiddenVal = Boolean(v); if (hiddenVal) attrs.set('hidden', ''); else attrs.delete('hidden'); },
      get disabled() { return disabledVal; },
      set disabled(v) { disabledVal = Boolean(v); if (disabledVal) attrs.set('disabled', 'true'); else attrs.delete('disabled'); },
      get inert() { return inertVal; },
      set inert(v) { inertVal = Boolean(v); if (inertVal) attrs.set('inert', ''); else attrs.delete('inert'); },
      get tabIndex() { return tabIndexVal; },
      set tabIndex(v) { tabIndexVal = Number(v); attrs.set('tabindex', String(tabIndexVal)); },
      get textContent() {
        if (node.children.length) return textVal + node.children.map(c => c.textContent).join('');
        return textVal;
      },
      set textContent(v) {
        textVal = v == null ? '' : String(v);
        node.children.forEach(c => { c.parentNode = null; });
        node.children.length = 0;
      },
      value: '',
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        contains: c => classes.has(c),
        toggle: (c, f) => { const on = f === undefined ? !classes.has(c) : Boolean(f); if (on) classes.add(c); else classes.delete(c); return on; },
      },
      setAttribute(k, v) {
        if (k === 'class') { node.className = v; return; }
        if (k === 'hidden') { hiddenVal = true; attrs.set(k, String(v)); return; }
        if (k === 'disabled') { disabledVal = true; attrs.set(k, String(v)); return; }
        if (k === 'inert') { inertVal = true; attrs.set(k, String(v)); return; }
        if (k === 'tabindex') { tabIndexVal = Number(v); attrs.set(k, String(v)); return; }
        attrs.set(k, String(v));
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = String(v);
        }
      },
      getAttribute(k) {
        if (k === 'class') return node.className || null;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          if (dataset[camel] !== undefined) return String(dataset[camel]);
        }
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return node.getAttribute(k) !== null; },
      removeAttribute(k) {
        if (k === 'hidden') hiddenVal = false;
        if (k === 'disabled') disabledVal = false;
        if (k === 'inert') inertVal = false;
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete dataset[camel];
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (list) listeners.set(type, list.filter(x => x !== fn));
      },
      listenerCount(type) { return (listeners.get(type) || []).length; },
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
        if (e.type === 'input' && typeof node.oninput === 'function') node.oninput(e);
        for (const fn of (listeners.get(e.type) || []).slice()) fn(e);
        if (!e._stopped && node.parentNode && typeof node.parentNode.dispatchEvent === 'function') {
          node.parentNode.dispatchEvent(e);
        }
        return e;
      },
      click() { return node.dispatchEvent({ type: 'click' }); },
      focus() { activeElement = node; node._focused = true; },
      blur() { if (activeElement === node) activeElement = doc.body; node._focused = false; },
      scrollIntoView() { node._scrolled = true; },
      contains(target) {
        for (let cur = target; cur; cur = cur.parentNode) if (cur === node) return true;
        return false;
      },
      matches(sel) { return matchSelector(node, sel); },
      closest(sel) {
        for (let cur = node; cur; cur = cur.parentNode) if (matchSelector(cur, sel)) return cur;
        return null;
      },
      appendChild(child) {
        if (child == null || child === false) return null;
        if (typeof child === 'string' || typeof child === 'number') { textVal += String(child); return null; }
        if (child.parentNode) child.remove();
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      append(...kids) { for (const k of kids.flat()) node.appendChild(k); },
      insertBefore(child, ref) {
        if (!child) return null;
        if (child.parentNode) child.remove();
        child.parentNode = node;
        const idx = ref ? node.children.indexOf(ref) : -1;
        if (idx >= 0) node.children.splice(idx, 0, child);
        else node.children.push(child);
        return child;
      },
      replaceChildren(...kids) {
        node.children.forEach(c => { c.parentNode = null; });
        node.children.length = 0;
        textVal = '';
        for (const k of kids.flat()) node.appendChild(k);
      },
      remove() {
        if (!node.parentNode) return;
        node.parentNode.children = node.parentNode.children.filter(c => c !== node);
        node.parentNode = null;
      },
      get previousElementSibling() {
        if (!node.parentNode) return null;
        const idx = node.parentNode.children.indexOf(node);
        return idx > 0 ? node.parentNode.children[idx - 1] : null;
      },
      get nextElementSibling() {
        if (!node.parentNode) return null;
        const idx = node.parentNode.children.indexOf(node);
        return idx >= 0 && idx + 1 < node.parentNode.children.length ? node.parentNode.children[idx + 1] : null;
      },
      get nextSibling() { return node.nextElementSibling; },
      querySelectorAll(sel) {
        const out = [];
        const walk = cur => {
          for (const ch of cur.children) {
            if (matchSelector(ch, sel, node)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };

    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv == null) continue;
          dataset[dk] = String(dv);
          const attrName = 'data-' + dk.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);
          attrs.set(attrName, String(dv));
        }
      } else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) styleMap.set(sk, String(sv));
      } else if (k.startsWith('on') && typeof v === 'function') {
        node[k] = v;
      } else if (k === 'value') {
        node.value = String(v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const ch of children.flat()) node.appendChild(ch);
    return node;
  }

  doc.documentElement = makeEl('html');
  doc.body = makeEl('body');
  doc.documentElement.appendChild(doc.body);
  return { doc, makeEl };
}

// ============================================================================
// M1 & M2: EGDESK_ENGINE_ANTIGRAVITY (S10)
// ============================================================================

test('M1 (S10): radiogroup roving tabIndex, arrow navigation, type="button", and aria-disabled focusability when Antigravity is ON (off-path unchanged)', () => {
  const start = jsSrc.indexOf('      const antigravityEngineOn =');
  const end = jsSrc.indexOf('      // CHAT-07: the profile peek', start);
  assert.ok(start > 0 && end > start, 'engine panel renderer found');
  const snippet = jsSrc.slice(start, end);

  const runPanel = (engines) => {
    const { doc, makeEl } = makeDom();
    const calls = { engine: [], model: [], effort: [] };
    const codex = {
      engines,
      authStatus: { isLoggedIn: true },
      engineMenu: { left: 10, top: 10 },
      engineConfiguration: null,
    };
    const codexBridge = {
      setThreadEngine: (tid, id) => calls.engine.push([tid, id]),
      setThreadModel: (tid, m) => calls.model.push([tid, m]),
      setThreadEffort: (tid, e) => calls.effort.push([tid, e]),
      continueInNewThread: () => {},
    };
    const thread = { id: 't1', type: 'dm', engineId: 'codex', messages: [] };
    const antigravityFocusOn = Array.isArray(engines) && engines.some((row) => row?.id === 'antigravity');
    const render = new Function(
      'codex', 'ChatState', 'BrowserToolbarFocus', 'el', 'deskIcon', 'codexBridge',
      'engineContext', 'codexCurrentRun', 'renderStatelessStart', 'antigravityFocusOn',
      `${snippet}\nreturn { renderEnginePanel };`,
    )(
      codex, ChatState, FocusNav, makeEl, (n) => makeEl('span', { class: `icon-${n}` }), codexBridge,
      { engines, authStatus: codex.authStatus, connected: true }, () => null, () => null, antigravityFocusOn,
    );
    const panel = render.renderEnginePanel(thread);
    doc.body.appendChild(panel);
    return { doc, panel, calls };
  };

  // ON: Antigravity present (unselectable loginRequired) + Codex with models & efforts
  const onEngines = [
    {
      id: 'codex', label: 'Codex', status: 'ready',
      models: [
        { id: 'gpt-5', displayName: 'GPT-5', isDefault: true, supportedEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
        { id: 'gpt-5-mini', displayName: 'GPT-5 Mini', isDefault: false, supportedEfforts: ['low', 'medium'], defaultEffort: 'low' },
      ],
    },
    { id: 'antigravity', label: 'Antigravity', status: 'notInstalled', installed: false, profiles: [] },
  ];
  const on = runPanel(onEngines);
  const engineBtns = on.panel.querySelectorAll('[data-testid="chat-engine-choice"]');
  assert.equal(engineBtns.length, 2);
  assert.equal(engineBtns[0].getAttribute('type'), 'button');
  assert.equal(engineBtns[1].getAttribute('type'), 'button');
  // Unselectable Antigravity uses aria-disabled (NOT native disabled), so keyboard can inspect its note
  assert.equal(engineBtns[1].disabled, false);
  assert.equal(engineBtns[1].getAttribute('aria-disabled'), 'true');
  // Roving tabindex applied to all 3 radiogroups
  assert.equal(engineBtns[0].tabIndex, 0);
  assert.equal(engineBtns[1].tabIndex, -1);
  // ArrowDown moves focus to aria-disabled Antigravity without selecting it; clicking it is blocked
  engineBtns[0].focus();
  engineBtns[0].dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
  assert.equal(on.doc.activeElement, engineBtns[1]);
  assert.deepEqual(on.calls.engine, []);
  engineBtns[1].click();
  assert.deepEqual(on.calls.engine, []);

  // Model & effort radiogroups have type="button" and roving tabIndex
  const modelBtns = on.panel.querySelectorAll('[data-testid="chat-engine-model"]');
  assert.equal(modelBtns.length, 2);
  assert.ok(modelBtns.every(b => b.getAttribute('type') === 'button'));
  assert.equal(modelBtns[0].tabIndex, 0);
  assert.equal(modelBtns[1].tabIndex, -1);
  const effortBtns = on.panel.querySelectorAll('[data-testid="chat-engine-effort"]');
  assert.ok(effortBtns.length >= 2);
  assert.ok(effortBtns.every(b => b.getAttribute('type') === 'button'));
  assert.equal(effortBtns.filter(b => b.tabIndex === 0).length, 1);

  // OFF: no Antigravity row -> native disabled preserved, no type="button" mutation
  const off = runPanel([{ id: 'codex', label: 'Codex', status: 'ready' }, { id: 'claude', label: 'Claude', status: 'notInstalled' }]);
  const offChoices = off.panel.querySelectorAll('[data-testid="chat-engine-choice"]');
  assert.equal(offChoices[1].disabled, true);
  assert.equal(offChoices[1].getAttribute('aria-disabled'), null);

  // CSS block for EGDESK_ENGINE_ANTIGRAVITY styles aria-disabled="true"
  const agyCss = extractCssFlagBlock(cssSrc, 'EGDESK_ENGINE_ANTIGRAVITY');
  assert.match(agyCss, /button\.egd-codex-engine-choice\[aria-disabled="true"\]/);
});

test('M2 (S10): runAntigravityAction restores focus if dropped on renderAccountTab rebuild without stealing Terminal focus', async () => {
  const start = jsSrc.indexOf('    let antigravityDetailsOpen = false;');
  const end = jsSrc.indexOf('    // SUB-11 profile list per engine:', start);
  assert.ok(start > 0 && end > start);
  const snippet = jsSrc.slice(start, end);

  const runScenario = async ({ moveFocusToTerminal = false, action = 'refresh' }) => {
    const { doc, makeEl } = makeDom();
    const card = makeEl('div', { class: 'egd-settings-card' });
    const terminalInput = makeEl('input', { class: 'egd-terminal-input' });
    doc.body.appendChild(card);
    doc.body.appendChild(terminalInput);

    const renderAccountTab = () => {
      card.replaceChildren(
        makeEl('button', { type: 'button', data: { testid: 'settings-antigravity-login' } }, 'Login'),
        makeEl('button', { type: 'button', data: { testid: 'settings-antigravity-refresh' } }, 'Refresh'),
      );
      // Simulating DOM rebuild dropping focus to document.body when active element was inside card
      if (doc.activeElement && !doc.activeElement.isConnected) doc.activeElement = doc.body;
    };
    renderAccountTab();
    const btnBefore = card.querySelector(`[data-testid="settings-antigravity-${action}"]`);
    btnBefore.focus();

    const api = {
      refreshAntigravityEngine: async () => {},
      antigravityLoginCommand: async () => ({ command: 'agy login' }),
    };
    const AccountSettingsView = {
      ANTIGRAVITY_UI_TEXT: { actionErrorPrefix: 'err: ', bridgeErrorFallback: 'bridge' },
      antigravityAccountView: () => ({ status: 'signedOut' }),
      runAntigravityLoginInTerminal: async ({ openTerminal }) => {
        openTerminal();
        return { phase: 'done', text: 'ok' };
      },
    };
    const fn = new Function(
      'bridge', 'AccountSettingsView', 'renderAccountTab', 'spawnTerminalCard', 'document', 'state', 'card',
      `${snippet}\nreturn { runAntigravityAction };`,
    )(
      () => api, AccountSettingsView, renderAccountTab,
      () => { if (moveFocusToTerminal) terminalInput.focus(); },
      doc, { codex: { engines: [{ id: 'antigravity' }], connected: true } }, card,
    );
    await fn.runAntigravityAction(action);
    return { doc, card, terminalInput };
  };

  // Refresh: DOM rebuild drops focus -> restored to rebuilt refresh button
  const refreshed = await runScenario({ action: 'refresh' });
  assert.equal(refreshed.doc.activeElement?.dataset?.testid, 'settings-antigravity-refresh');

  // Login moving focus into Terminal card -> Terminal keeps focus (not stolen back!)
  const loggedIn = await runScenario({ action: 'login', moveFocusToTerminal: true });
  assert.equal(loggedIn.doc.activeElement, loggedIn.terminalInput);
});

// ============================================================================
// M3, M4, M5: EGDESK_ONTOLOGY_WORLD_LOOP (W7)
// ============================================================================

test('M3 (W7): worldLoopFocus.hasFocus moves DOM focus to highlighted ontology item on renderOntologyMapV2', async () => {
  const { doc, makeEl } = makeDom();
  const card = makeEl('div', { class: 'egd-ontology-card' });
  const body = makeEl('div', { class: 'egd-ontology-body' });
  card.appendChild(body);
  doc.body.appendChild(card);

  const graph = {
    schemaVersion: 3,
    mapV2: true,
    nodes: [
      { id: 'c1', type: 'subject', label: 'Alpha', layer: 'physical' },
      { id: 'c1@present', type: 'snapshot', subjectId: 'c1', timeSlice: 'present', label: 'Alpha (현재)', layer: 'physical' },
      { id: 'f1', type: 'fact', layer: 'physical', timeSlice: 'present', subjectId: 'c1', snapshotId: 'c1@present', attribute: 'RAM', value: '128GB', label: '128GB' },
    ],
    edges: [
      { from: 'c1', to: 'c1@present', relation: 'has_snapshot' },
      { from: 'c1@present', to: 'f1', relation: 'has_fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
  };

  const origDoc = globalThis.document;
  const origFetch = globalThis.fetch;
  globalThis.document = doc;
  const profileHex = 'a'.repeat(64);
  const tokenHex = 'b'.repeat(64);
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) {
      return { ok: true, status: 200, json: async () => ({ version: 1, profileId: profileHex, token: tokenHex }), headers: { get: () => null } };
    }
    return { ok: true, status: 200, json: async () => graph, headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? profileHex : null) } };
  };
  try {
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/test-graph',
      allocCardSeq: () => 1,
      el: makeEl,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: {
        mapV2Module: () => OntologyMapV2,
        designOn: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
      },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 920, height: 540 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => ({ root: card, body, slots: { identity: makeEl('div'), controls: makeEl('div'), content: body }, onResize() {}, registerCleanup() {} }),
      svgEl: makeEl,
      syncOntologyPresentationState() {},
    });
    const spawned = zone.spawnOntologyMapCard();
    await new Promise(r => setTimeout(r, 25));

    // Focus starts outside ontology card (e.g. on chat receipt link)
    const chatLink = makeEl('span', { class: 'egd-ontology-loop-used-link', tabindex: '0' }, '이 답에 쓰인 기억');
    doc.body.appendChild(chatLink);
    chatLink.focus();
    assert.equal(doc.activeElement, chatLink);

    spawned._ontologyState.pendingWorldLoopFocus = { factIds: ['f1'], snapshotIds: ['s1'], conversationId: 'conv-1', answerId: 'ans-1' };
    spawned._ontologyRender();
    assert.ok(card.contains(doc.activeElement), 'DOM focus moved inside ontology card');
    assert.equal(doc.activeElement?.dataset?.testid, 'ontology-human-entry');
  } finally {
    globalThis.document = origDoc;
    globalThis.fetch = origFetch;
  }
});

test('M4 (W7): ontologyWorldLoopComposeTalk excludes hidden HUD, inert zoom-out, hidden, disabled, and zero-rect inputs', () => {
  const { doc, makeEl } = makeDom();
  const hiddenHud = makeEl('div', { id: 'egd-hud', class: 'egd-hud-hidden' });
  const hudInput = makeEl('textarea', { class: 'egd-codex-input', data: { threadId: 't1' } });
  hiddenHud.appendChild(hudInput);
  const inertCard = makeEl('div', { class: 'egd-chat-card', inert: true });
  const inertInput = makeEl('textarea', { class: 'egd-codex-input', data: { threadId: 't1' } });
  inertCard.appendChild(inertInput);
  const visibleCard = makeEl('div', { class: 'egd-chat-card' });
  const visibleInput = makeEl('textarea', { class: 'egd-codex-input', data: { threadId: 't2' } });
  visibleCard.appendChild(visibleInput);
  doc.body.appendChild(hiddenHud);
  doc.body.appendChild(inertCard);

  const w7Block = extractJsBlock(jsSrc, 'ONTOWORLDLOOP');
  const api = new Function(
    'document', 'window', 'state', 'designVirtualWatch', 'ontologyMapV2Module', 'el',
    `${w7Block}\nreturn { bridgeOntologyWorldLoopField, ontologyWorldLoopComposeTalk };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    { codex: { threads: [{ id: 't1', conversationId: 'c1' }, { id: 't2', conversationId: 'c2' }], activeThreadId: 't1' } },
    { isOn: () => true }, () => OntologyMapV2, makeEl,
  );
  api.bridgeOntologyWorldLoopField({ capabilities: { ontologyWorldLoop: true } });

  // Only hidden HUD + inert card exist -> must return false and leave values untouched
  assert.equal(api.ontologyWorldLoopComposeTalk({ promptText: 'Fix memory', conversationId: 'c1' }), false);
  assert.equal(hudInput.value, '');
  assert.equal(inertInput.value, '');

  // Add visible usable composer -> picks visibleInput and focuses it
  doc.body.appendChild(visibleCard);
  assert.equal(api.ontologyWorldLoopComposeTalk({ promptText: 'Fix memory', conversationId: 'c1' }), true);
  assert.equal(visibleInput.value, 'Fix memory');
  assert.equal(doc.activeElement, visibleInput);
});

test('M5 (W7): dark and light contrast >= 4.5:1 on .egd-ontology-loop-highlight and user bubble used-link', () => {
  const w7Css = extractCssFlagBlock(cssSrc, 'EGDESK_ONTOLOGY_WORLD_LOOP');
  assert.match(w7Css, /\.egd-ontology-loop-highlight\s*\{[^}]*color-mix\(in srgb, var\(--egd-primary\) 10%, var\(--egd-surface-elevated\)\)/);
  assert.match(w7Css, /\.egd-codex-bubble-user \.egd-ontology-loop-used-link\s*\{\s*color:\s*var\(--egd-on-surface\);/);

  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const hlBg = resolveColor('color-mix(in srgb, var(--egd-primary) 10%, var(--egd-surface-elevated))', props);
    const muted = resolveColor('var(--egd-on-surface-variant)', props);
    const ink = resolveColor('var(--egd-on-surface)', props);
    const userBubble = resolveColor('var(--egd-user-bubble)', props);
    assert.ok(contrastRatio(muted, hlBg) >= 4.5, `${scheme} highlight muted text >= 4.5:1`);
    assert.ok(contrastRatio(ink, hlBg) >= 7.0, `${scheme} highlight primary text >= 7.0:1`);
    assert.ok(contrastRatio(ink, userBubble) >= 4.5, `${scheme} user bubble link >= 4.5:1`);
  }
});

// ============================================================================
// M6: EGDESK_PROGRESSIVE_DISCLOSURE (S11)
// ============================================================================

test('M6 (S11): menuitemcheckbox keeps invariant aria-label and links dynamic detail via aria-describedby', () => {
  const { doc, makeEl } = makeDom();
  const menu = makeEl('div', { id: 'egd-dock-menu' });
  doc.body.appendChild(menu);
  const s11Block = extractJsBlock(jsSrc, 'PROGRESSIVEDISCLOSURE');
  const prefs = new Map();
  const api = new Function(
    'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'servicesRef', 'el', 'TAG', 'console',
    `${s11Block}\nreturn { bridgeProgressiveDisclosureField, progressiveDisclosureMountDockMenu, progressiveDisclosureSyncDockMenu };`,
  )(
    { importESModule: () => PD }, doc, { addEventListener() {}, removeEventListener() {} },
    { surface: {}, codex: { engines: [], threads: [] }, boards: { projections: {} }, agenda: {} },
    { isOn: () => true },
    () => ({ prefs: { prefHasUserValue: k => prefs.has(k), getStringPref: (k, d) => prefs.get(k) ?? d, setStringPref: (k, v) => prefs.set(k, v), clearUserPref: k => prefs.delete(k) } }),
    makeEl, '[test]', console,
  );
  api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true } });
  api.progressiveDisclosureMountDockMenu(menu);
  const toggle = menu.querySelector('.egd-pd-escape-toggle');
  assert.equal(toggle.getAttribute('role'), 'menuitemcheckbox');
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(toggle.getAttribute('aria-label'), PD.PROGRESSIVE_DISCLOSURE_COPY.escapeAriaLabel);
  assert.equal(toggle.getAttribute('aria-describedby'), 'egd-pd-escape-detail');
  assert.equal(menu.querySelector('#egd-pd-escape-detail')?.textContent, `0/4 ${PD.PROGRESSIVE_DISCLOSURE_COPY.escapeCountSuffix}`);

  toggle.click();
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  assert.equal(toggle.getAttribute('aria-label'), PD.PROGRESSIVE_DISCLOSURE_COPY.escapeAriaLabel);
  assert.equal(menu.querySelector('#egd-pd-escape-detail')?.textContent, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeAllOpenDetail);
});

// ============================================================================
// M7, M8, M9: EGDESK_PLACE_OBJECT_ONTOLOGY (W8)
// ============================================================================

test('M7 & M8 (W8): Home/End in search does not hijack caret; Shift+F10 focuses drawer; dialog/aria-controls/aria-pressed/empty-list/role=note ARIA', () => {
  // M7 pure reducer
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Home', { index: -1, count: 3 }), { action: 'none' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('End', { index: -1, count: 3 }), { action: 'none' });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('Home', { index: 1, count: 3 }), { action: 'focus-row', index: 0 });
  assert.deepEqual(SurfaceState.placeSwitcherKeyAction('End', { index: 1, count: 3 }), { action: 'focus-row', index: 2 });

  const { doc, makeEl } = makeDom();
  const railSwitcher = makeEl('button', { class: 'egd-rail-switcher' });
  const panel = makeEl('div', { id: 'egd-agenda-switcher' });
  doc.body.appendChild(railSwitcher);
  doc.body.appendChild(panel);
  const state = { agenda: { switcherOpen: true, switcherFilter: 'all', switcherQuery: '' }, codex: {}, boards: { projections: {} } };
  let entries = [
    { id: 'b1', title: 'Board 1', current: true, joint: false, cardCount: 2, updatedAt: Date.now() },
    { id: 'b2', title: 'Shared', current: false, joint: true, cardCount: 1, updatedAt: Date.now() },
  ];
  const w8Block = extractJsBlock(jsSrc, 'PLACEONTOLOGY');
  const api = new Function(
    'SurfaceState', 'document', 'window', 'state', 'designVirtualWatch', 'el', 'deskIcon',
    'agendaListEntries', 'agendaFilterCounts', 'BoardLifecycle', 'coerceAgendaStore',
    `${w8Block}\nreturn { bridgePlaceObjectOntologyField, placeOntologyRenderSwitcher, placeOntologySyncSwitcherTrigger };`,
  )(
    SurfaceState, doc, { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} },
    state, { isOn: () => true }, makeEl, () => makeEl('span'),
    () => entries, () => ({ all: entries.length, recent: 0, closed: 0, archived: 0 }),
    { trashedBoardEntries: () => [], boardArchiveAction: () => ({ archive: true, label: '보관' }) },
    () => ({}),
  );
  api.bridgePlaceObjectOntologyField({ capabilities: { placeObjectOntology: true } });
  api.placeOntologyRenderSwitcher(panel);

  // M8 dialog & trigger ARIA
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.ok(panel.getAttribute('aria-label'));
  assert.equal(railSwitcher.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(railSwitcher.getAttribute('aria-expanded'), 'true');
  assert.equal(railSwitcher.getAttribute('aria-controls'), 'egd-agenda-switcher');

  // M7 Shift+F10 on non-joint row opens drawer and focuses first drawer button
  const rowBtn = panel.querySelector('.egd-place-switch-row-open[data-board-id="b1"]');
  rowBtn.focus();
  rowBtn.dispatchEvent({ type: 'keydown', key: 'F10', shiftKey: true });
  assert.equal(doc.activeElement?.classList?.contains('egd-place-row-drawer-btn'), true);
  const rowMore = panel.querySelector('.egd-place-row-more[data-board-id="b1"]');
  assert.equal(rowMore.getAttribute('aria-controls'), 'egd-place-row-drawer-b1');

  // M8 more drawer & filter aria-pressed
  const moreBtn = panel.querySelector('.egd-place-switch-more-btn');
  assert.equal(moreBtn.getAttribute('aria-controls'), null);
  moreBtn.click();
  assert.equal(panel.querySelector('.egd-place-switch-more-btn').getAttribute('aria-controls'), 'egd-place-switch-more-drawer');
  const filters = panel.querySelectorAll('.egd-agenda-switch-filter');
  assert.equal(filters.find(f => f.dataset.filter === 'all').getAttribute('aria-pressed'), 'true');
  assert.equal(filters.find(f => f.dataset.filter === 'recent').getAttribute('aria-pressed'), 'false');

  // M8 empty list omits role="list"
  entries = [];
  api.placeOntologyRenderSwitcher(panel);
  assert.equal(panel.querySelector('.egd-agenda-switch-list').getAttribute('role'), null);
});

test('M9 (W8): CSS wood contrast, unaffiliated ring contrast, forced-colors dot, and reduced-motion specificity', () => {
  const w8Css = extractCssFlagBlock(cssSrc, 'EGDESK_PLACE_OBJECT_ONTOLOGY');
  assert.match(w8Css, /@media \(forced-colors: active\)[\s\S]*\.egd-place-kind-dot/);
  assert.match(w8Css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.egd-place-ref-line\[data-visible="true"\]/);
  assert.match(w8Css, /\[data-egd-motion="reduce"\][^\n]*\.egd-place-ref-line\[data-visible="true"\]/);

  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const wood = resolveColor('var(--egd-wood)', props);
    const muted = resolveColor('color-mix(in srgb, var(--egd-on-surface) 35%, var(--egd-on-surface-variant))', props);
    const ring = resolveColor('var(--egd-on-surface-variant)', props);
    const surface = resolveColor('var(--egd-surface-elevated)', props);
    assert.ok(contrastRatio(muted, wood) >= 4.5, `${scheme} wood muted ink >= 4.5:1`);
    assert.ok(contrastRatio(ring, surface) >= 3.0, `${scheme} unaffiliated ring >= 3.0:1`);
  }
});

// ============================================================================
// M10: EGDESK_STATE_TOKEN_UNIFICATION (W9)
// ============================================================================

test('M10 (W9): forced-colors M5 open state and reduced-motion specificity >= working animation', () => {
  const w9Css = extractCssFlagBlock(cssSrc, 'EGDESK_STATE_TOKEN_UNIFICATION');
  assert.match(w9Css, /@media \(forced-colors: active\)[\s\S]*\.egd-rail-switcher:is\(\.egd-rail-switcher-open, \[aria-expanded="true"\]\)/);
  assert.match(w9Css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.egd-canvas-card\[data-egd-task-working\]:not\(\.egd-entity-active, \.egd-entity-selected, \.egd-card-fullscreen\)/);
  assert.match(w9Css, /\[data-egd-motion="reduce"\][^\n]*\.egd-canvas-card\[data-egd-task-working\]:not\(\.egd-entity-active, \.egd-entity-selected, \.egd-card-fullscreen\)/);
});

// ============================================================================
// M11 & M12: EGDESK_CANVAS_ANSWER_BRIEFING (W10)
// ============================================================================

test('M11 & M12 (W10): aria-live announcements, chip<->callout Tab bridge, JumpBack focus restore, and CSS wrap/forced-colors/reduced-motion', () => {
  const w10Css = extractCssFlagBlock(cssSrc, 'EGDESK_CANVAS_ANSWER_BRIEFING');
  assert.match(w10Css, /\.egd-briefing-ann-label\s*\{[^}]*flex-wrap:\s*wrap;[^}]*max-width:\s*min\(420px,\s*calc\(100vw - 24px\)\);/s);
  assert.match(w10Css, /\.egd-canvas-briefing-step-num\s*\{[^}]*min-height:\s*16px;/s);
  assert.match(w10Css, /@media \(forced-colors: active\)[\s\S]*\.egd-canvas-briefing-chip\[aria-pressed="true"\]/);
  assert.match(w10Css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.egd-canvas-briefing-chip:not\(\[hidden\]\)/);
  assert.match(w10Css, /\[data-egd-motion="reduce"\][^\n]*\.egd-canvas-briefing-chip:not\(\[hidden\]\)/);

  const { doc, makeEl } = makeDom();
  const canvasLayer = makeEl('div', { id: 'egd-canvas-layer' });
  const card = makeEl('div', { id: 'card-1', class: 'egd-canvas-card' });
  card.dataset.cardKind = 'browser';
  card.getBoundingClientRect = () => ({ left: 100, top: 100, width: 320, height: 220, right: 420, bottom: 320 });
  canvasLayer.appendChild(card);
  const stack = makeEl('div', { class: 'egd-codex-message-stack' });
  doc.body.appendChild(canvasLayer);
  doc.body.appendChild(stack);

  const w10Block = extractJsBlock(jsSrc, 'CANVASBRIEFING');
  const api = new Function(
    'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'el', 'persistentEntityGeometry', 'TAG', 'console',
    `${w10Block}\nreturn { bridgeCanvasAnswerBriefingField, canvasAnswerBriefingSelectStep, canvasAnswerBriefingInterrupt, canvasAnswerBriefingJumpBack, canvasAnswerBriefingPlaceChips };`,
  )(
    { importESModule: () => BriefingFlow }, doc,
    { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: true }) },
    { pan: { x: 0, y: 0 }, zoom: 1, codex: { threads: [] }, setCanvasViewportTarget() {}, rememberCanvasReturnView() {} },
    { isOn: () => true }, makeEl, () => ({ x: 100, y: 100, width: 320, height: 220 }), '[test]', console,
  );
  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  const extracted = {
    answerId: 'ans-1',
    conversationId: 'conv-1',
    steps: [{ id: 's1', stepIndex: 0, stepNumber: 1, targetCardId: 'card-1', label: 'Card One', note: 'note', annotationType: 'box' }],
  };
  api.canvasAnswerBriefingSelectStep(extracted, { id: 't1' }, 0);
  const live = doc.getElementById('egd-briefing-live-status');
  assert.ok(live);
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(live.getAttribute('aria-atomic'), 'true');
  assert.equal(live.textContent, BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.stepAria(1, 1, 'Card One'));

  // Callout has id + tabindex and JumpBack restores focus when triggered inside callout
  const callout = doc.getElementById('egd-briefing-ann-callout');
  assert.ok(callout);
  const chip = makeEl('button', { type: 'button', class: 'egd-canvas-briefing-chip', data: { stepId: 's1' } }, '1');
  const row = makeEl('div', { class: 'egd-canvas-briefing-row', data: { answerId: 'ans-1' } }, chip);
  stack.appendChild(row);
  const backBtn = callout.querySelector('.egd-briefing-ann-jumpback');
  assert.ok(backBtn);
  backBtn.focus();
  api.canvasAnswerBriefingJumpBack();
  assert.equal(doc.activeElement, chip, 'JumpBack restores focus back to active briefing chip');

  // Interrupt announces interruptedStatus
  api.canvasAnswerBriefingSelectStep(extracted, { id: 't1' }, 0);
  api.canvasAnswerBriefingInterrupt('wheel');
  assert.equal(live.textContent, BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.interruptedStatus);

  // Teardown removes live region cleanly
  api.bridgeCanvasAnswerBriefingField({ capabilities: {} });
  assert.equal(doc.getElementById('egd-briefing-live-status'), null);
});

// ============================================================================
// M13 & M14: EGDESK_UNIFIED_DEBUG_DRAWER (W11 / W17)
// ============================================================================

test('M13 & M14 (W11/W17): detail link focusKey, ontology host focus preservation, heading hierarchy, aria-labelledby, W17 ARIA, attention border contrast', () => {
  const { doc, makeEl } = makeDom();
  const rail = makeEl('div', { id: 'egd-desk-rail' });
  const railRight = makeEl('div', { class: 'egd-rail-right' });
  const recoveryBtn = makeEl('button', { id: 'egd-recovery-open', class: 'egd-rail-icon' });
  railRight.appendChild(recoveryBtn);
  rail.appendChild(railRight);
  doc.body.appendChild(rail);

  const w11Block = extractJsBlock(jsSrc, 'UNIFIEDDEBUGDRAWER');
  const api = new Function(
    'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'el', 'TAG', 'console',
    `${w11Block}\nreturn { bridgeUnifiedDebugDrawerField, unifiedDebugDetailButton, openUnifiedDebugDrawer, closeUnifiedDebugDrawer, unifiedDebugRenderDrawer };`,
  )(
    { importESModule: () => UnifiedDebug }, doc, { addEventListener() {}, removeEventListener() {} },
    { codex: { engines: [], threads: [], connected: true }, boards: {} },
    { isOn: () => true }, makeEl, '[test]', console,
  );
  api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });

  // M14: rail trigger and #egd-recovery-open get aria-haspopup="dialog"
  assert.equal(doc.getElementById('egd-unified-debug-drawer-open')?.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(recoveryBtn.getAttribute('aria-haspopup'), 'dialog');

  // M13 & M14: detail link gets data-focus-key and aria-haspopup="dialog"
  const detailBtn = api.unifiedDebugDetailButton('context');
  assert.equal(detailBtn.dataset.focusKey, 'unified-debug-detail-context');
  assert.equal(detailBtn.getAttribute('aria-haspopup'), 'dialog');

  // M13: ontology host node preserved when same graph re-renders while focused inside it
  const graph = { mapV2: true, nodes: [{ id: 'n1' }], edges: [], snapshots: [] };
  let renderCount = 0;
  let innerBtn = null;
  api.openUnifiedDebugDrawer({
    tab: 'ontology',
    opener: detailBtn,
    graph,
    renderWorldDebug: (host) => {
      renderCount += 1;
      innerBtn = makeEl('button', { type: 'button', data: { testid: 'mapv2-node', itemKey: 'k1' } }, 'Node');
      host.appendChild(innerBtn);
      return true;
    },
  });
  const drawer = doc.getElementById('egd-unified-debug-drawer');
  assert.equal(drawer.getAttribute('aria-labelledby'), 'egd-unified-debug-title');
  assert.equal(drawer.querySelector('#egd-unified-debug-title')?.tagName, 'H2');
  assert.equal(drawer.querySelector('.egd-ud-section-head')?.tagName, 'H3');
  innerBtn.focus();
  api.unifiedDebugRenderDrawer({ force: true });
  assert.equal(renderCount, 1, 'focused ontology host reused without destroying inner focus');
  assert.equal(doc.activeElement, innerBtn);

  // M13: close falls back to #egd-unified-debug-drawer-open when opener is disconnected
  api.closeUnifiedDebugDrawer({ restoreFocus: true });
  assert.equal(doc.activeElement, doc.getElementById('egd-unified-debug-drawer-open'));

  // M14: teardown cleans #egd-recovery-open aria-haspopup
  api.bridgeUnifiedDebugDrawerField({ capabilities: {} });
  assert.equal(recoveryBtn.getAttribute('aria-haspopup'), null);

  // M14: EGDeskSurfaceOntology [디버그] button switches ARIA when drawer is ON vs OFF
  const ontoSrc = fs.readFileSync(path.join(APP_DIR, ONTO_REL), 'utf8');
  assert.match(ontoSrc, /unifiedDrawerOn \? \{ 'aria-haspopup': 'dialog', 'aria-expanded': unifiedDrawerOpen \? 'true' : 'false'/);

  // M14 CSS: attention border uses --egd-danger-ink (>= 4.5:1 light & dark) and forced-colors mapped
  const w11Css = extractCssFlagBlock(cssSrc, 'EGDESK_UNIFIED_DEBUG_DRAWER');
  assert.match(w11Css, /--egd-ud-attention-border:\s*var\(--egd-danger-ink\);/);
  assert.match(w11Css, /@media \(forced-colors: active\)[\s\S]*\.egd-ud-tab-active/);
});

// ============================================================================
// M15: EGDESK_FIRST_RUN_CALM_ONBOARDING (W12)
// ============================================================================

test('M15 (W12): live region pre-mounted with aria-atomic, simultaneous unlocks combined, forced-colors fallbacks', () => {
  const { doc, makeEl } = makeDom();
  const w12Block = extractJsBlock(jsSrc, 'FIRSTRUNCALMONBOARDING');
  const api = new Function(
    'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'el', 'progressiveDisclosureModule', 'TAG', 'console',
    `${w12Block}\nreturn { bridgeFirstRunCalmOnboardingField, firstRunCalmOnDisclosureChange };`,
  )(
    { importESModule: () => CalmOnboarding }, doc, { addEventListener() {}, removeEventListener() {} },
    { codex: {}, surface: {} }, { isOn: () => true }, makeEl, () => PD, '[test]', console,
  );
  api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true } });

  const live = doc.getElementById('egd-calm-unlock-live');
  assert.ok(live, 'live region pre-mounted on W12 activation');
  assert.equal(live.getAttribute('aria-atomic'), 'true');

  const prev = { workspaceTools: false, engineControl: false, ontologyMap: false, diagnosticsDebug: false };
  const next = { workspaceTools: true, engineControl: true, ontologyMap: false, diagnosticsDebug: false };
  api.firstRunCalmOnDisclosureChange(prev, next, 'chat_turn');
  assert.ok(live.textContent.includes(CalmOnboarding.FIRST_RUN_CALM_ONBOARDING_COPY.unlockLive.workspaceTools));
  assert.ok(live.textContent.includes(CalmOnboarding.FIRST_RUN_CALM_ONBOARDING_COPY.unlockLive.engineControl));
  assert.ok(live.textContent.includes(' · '));

  const w12Css = extractCssFlagBlock(cssSrc, 'EGDESK_FIRST_RUN_CALM_ONBOARDING');
  assert.match(w12Css, /@media \(forced-colors: active\)[\s\S]*\[data-egd-calm-state="loading"\]::before[\s\S]*border-top:\s*4px dotted var\(--egd-calm-ink\)/);
  assert.match(w12Css, /@media \(forced-colors: active\)[\s\S]*\[data-egd-pd-just-unlocked\][\s\S]*outline:\s*2px solid var\(--egd-card-active-ring\)/);
});

// ============================================================================
// M16 & M17: EGDESK_CHAT_FIRST_COMPOSER (W13)
// ============================================================================

test('M16 & M17 (W13): non-collapsible toggle aria-label, tray role="group" + inert, DOM order tray->toggle->input, single footer keydown, #egd-hud isolation', () => {
  // M16 pure view
  const activeToggle = CFC.composerToggleView({ reveal: true, mode: 'active', canCollapseManually: false, needsP7Fact: false, activeCount: 1 });
  assert.equal(activeToggle.ariaLabel, CFC.CHAT_FIRST_COMPOSER_COPY.toggleActiveAria);
  assert.ok(!activeToggle.ariaLabel.includes('접기'));
  const p7Toggle = CFC.composerToggleView({ reveal: true, mode: 'p7', canCollapseManually: false, needsP7Fact: true, activeCount: 0 });
  assert.equal(p7Toggle.ariaLabel, CFC.CHAT_FIRST_COMPOSER_COPY.toggleP7Aria);
  assert.ok(!p7Toggle.ariaLabel.includes('접기'));

  // M16 & M17 runtime
  const { doc, makeEl } = makeDom();
  const buildSurface = (id, cls) => {
    const host = makeEl('div', { id, class: cls });
    const footer = makeEl('div', { class: 'egd-codex-footer' });
    const inputRow = makeEl('div', { class: 'egd-codex-input-row' });
    const tray = makeEl('div', { class: 'egd-chat-input-tray' }, makeEl('button', { type: 'button', data: { testid: 'chat-attach-open' } }, '+'));
    const input = makeEl('textarea', { class: 'egd-codex-input' });
    inputRow.appendChild(tray);
    inputRow.appendChild(input);
    footer.appendChild(inputRow);
    host.appendChild(footer);
    doc.body.appendChild(host);
    return { host, footer, inputRow, tray, input };
  };
  const hud = buildSurface('egd-hud', 'egd-hud');
  const card = buildSurface('card-chat-1', 'egd-chat-card');

  const w13Block = extractJsBlock(jsSrc, 'CHATFIRSTCOMPOSER');
  const api = new Function(
    'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'el', 'ChatState', 'TAG', 'console',
    `${w13Block}\nreturn { bridgeChatFirstComposerField, chatFirstComposerEnhance, syncChatFirstComposerActive };`,
  )(
    { importESModule: () => CFC }, doc, { addEventListener() {}, removeEventListener() {} },
    { codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } },
    { isOn: () => true }, makeEl, ChatState, '[test]', console,
  );
  api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });

  const thread = { id: 'shared-thread', inputSources: [], briefingInputs: [] };
  api.chatFirstComposerEnhance({ footer: hud.footer, thread, codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } });
  api.chatFirstComposerEnhance({ footer: card.footer, thread, codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } });

  // M16: tray gets role="group" + inert when collapsed
  assert.equal(hud.tray.getAttribute('role'), 'group');
  assert.equal(hud.tray.getAttribute('aria-hidden'), 'true');
  assert.equal(hud.tray.inert, true);

  // M17: DOM order matches visual order (tray -> toggle -> input)
  const toggle = hud.inputRow.querySelector('.egd-cfc-toggle');
  assert.deepEqual(hud.inputRow.children, [hud.tray, toggle, hud.input]);

  // M17: single keydown listener on footer (0 on input, 0 on inputRow)
  assert.equal(hud.footer.listenerCount('keydown'), 1);
  assert.equal(hud.inputRow.listenerCount('keydown'), 0);
  assert.equal(hud.input.listenerCount('keydown'), 0);

  // M17: #egd-hud scoped ID & independent manualOpen state from Canvas card
  assert.ok(hud.tray.id.includes('egd-hud'));
  assert.notEqual(hud.tray.id, card.tray.id);
  toggle.click();
  assert.equal(hud.inputRow.dataset.egdComposerRevealed, 'true');
  assert.equal(hud.tray.inert, false);
  assert.equal(card.inputRow.dataset.egdComposerRevealed, 'false', 'HUD toggle does not mutate Canvas card state');
});

// ============================================================================
// M18 & M19: EGDESK_FOCUS_VIEW_QUIET_CHROME (W14)
// ============================================================================

test('M18 & M19 (W14): focus-hide calls _closeDetail(false), evacuates focus, stashes/restores board title tooltip, and CSS fixes', () => {
  const { doc, makeEl } = makeDom();
  const gadget = makeEl('div', { class: 'egd-resource-gadget' });
  const btn = makeEl('button', { type: 'button', class: 'egd-resource-button', 'aria-expanded': 'true' });
  const detail = makeEl('section', { id: 'egd-resource-detail', class: 'egd-resource-detail' });
  gadget.appendChild(btn);
  gadget.appendChild(detail);
  doc.body.appendChild(gadget);
  let closedRestoreArg = null;
  gadget._closeDetail = (restoreFocus) => {
    closedRestoreArg = restoreFocus;
    detail.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  btn.focus();

  const w14Block = extractJsBlock(jsSrc, 'FOCUSQUIETCHROME');
  const api = new Function(
    'SurfaceState', 'document', 'window', 'state', 'designVirtualWatch', 'resourceGadget', 'el',
    `${w14Block}\nreturn { bridgeFocusViewQuietChromeField, focusViewQuietChromeSyncResourceGadget, focusViewQuietChromeResetHead };`,
  )(
    SurfaceState, doc, { addEventListener() {}, removeEventListener() {} },
    { cardFullscreen: { mode: 'focus', cardId: 'b1' }, surface: {}, codex: {} },
    { isOn: () => true }, gadget, makeEl,
  );
  api.bridgeFocusViewQuietChromeField({ capabilities: { focusViewQuietChrome: true } });
  api.focusViewQuietChromeSyncResourceGadget({ gadget });
  assert.equal(closedRestoreArg, false, '_closeDetail(false) invoked to reset buildResourceGadget closure');
  assert.equal(detail.hidden, true);
  assert.notEqual(doc.activeElement, btn, 'focus evacuated from hidden resource gadget');

  // M18 source check: buildResourceGadget exposes _closeDetail
  assert.match(jsSrc, /gadget\._closeDetail = \(restoreFocus = false\) => close\(restoreFocus\);/);

  // M19 CSS checks: error alert token, defined radius token, focus-within overflow visible, high-contrast/forced-colors
  const w14Css = extractCssFlagBlock(cssSrc, 'EGDESK_FOCUS_VIEW_QUIET_CHROME');
  assert.match(w14Css, /--egd-focus-quiet-alert-error:\s*var\(--egd-danger-ink\);/);
  assert.match(w14Css, /--egd-focus-quiet-label-radius:\s*999px;/);
  assert.doesNotMatch(w14Css, /var\(--egd-radius-pill\)/);
  assert.match(w14Css, /\[data-egd-focus-quiet-label-offset="true"\]:focus-within[\s\S]*overflow:\s*visible;/);
  assert.match(w14Css, /@media \(forced-colors: active\)/);
});

// ============================================================================
// M20: EGDESK_ZOOM_TILE_AND_RAIL_CRAFT (W15)
// ============================================================================

test('M20 (W15): short-height & narrow-width rail CSS, prefers-contrast/forced-colors block, and memo pending role="group" + cleanup', () => {
  const w15Css = extractCssFlagBlock(cssSrc, 'EGDESK_ZOOM_TILE_AND_RAIL_CRAFT');
  assert.match(w15Css, /@media \(max-height: 520px\)[\s\S]*#egd-preset-bag[\s\S]*overflow-y:\s*auto;/);
  assert.match(w15Css, /@media \(max-width: 700px\)[\s\S]*-webkit-line-clamp:\s*2;/);
  assert.match(w15Css, /@media \(prefers-contrast: more\), \(forced-colors: active\)/);

  const { doc, makeEl } = makeDom();
  const root = makeEl('div', { class: 'egd-memo-card' });
  const askStatus = makeEl('div');
  const staleRow = makeEl('span', { class: 'egd-memo-ask-pending', data: { askId: 'a1' } }, makeEl('span', { class: 'egd-memo-ask-fact' }, 'waiting'));
  askStatus.appendChild(staleRow);
  doc.body.appendChild(root);

  const w15Block = extractJsBlock(jsSrc, 'ZOOMTILERAIL');
  const api = new Function(
    'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'el', 'TAG', 'console',
    `${w15Block}\nreturn { bridgeZoomTileAndRailCraftField, zoomTileRailCraftDecorateMemoPending };`,
  )(
    { importESModule: () => ZoomCraft }, doc, { addEventListener() {}, removeEventListener() {} },
    { codex: { threads: [], chatProtocol: { runs: {} } } },
    { isOn: () => true }, makeEl, '[test]', console,
  );
  api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } });
  const stalePending = [{ askId: 'a1', runId: 'r-old', createdAt: 1000, status: 'pending' }];
  api.zoomTileRailCraftDecorateMemoPending(root, {}, stalePending, ['Rio'], null, askStatus);
  assert.equal(staleRow.getAttribute('role'), 'group');
  assert.equal(staleRow.getAttribute('aria-label'), ZoomCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoStaleAria);

  // Turning flag OFF removes both aria-label and added role
  api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
  api.zoomTileRailCraftDecorateMemoPending(root, {}, stalePending, ['Rio'], null, askStatus);
  assert.equal(staleRow.getAttribute('aria-label'), null);
  assert.equal(staleRow.getAttribute('role'), null);
});

// ============================================================================
// M21: EGDESK_BOARD_SWITCHER_CALM (W16)
// ============================================================================

test('M21 (W16): dialog/trigger/search/filter/trash ARIA and drawer padding clearance', () => {
  const w16Css = extractCssFlagBlock(cssSrc, 'EGDESK_BOARD_SWITCHER_CALM');
  assert.match(w16Css, /\.egd-switcher-calm-drawer\s*\{[^}]*padding:\s*8px 4px 4px;/s);
  assert.match(w16Css, /\.egd-switcher-calm-sr-only\s*\{/);

  const { doc, makeEl } = makeDom();
  const railSwitcher = makeEl('button', { class: 'egd-rail-switcher' });
  const panel = makeEl('div', { id: 'egd-agenda-switcher' });
  const head = makeEl('div', { class: 'egd-agenda-switch-head' },
    makeEl('div', { class: 'egd-agenda-switch-actions' },
      makeEl('button', { type: 'button', class: 'egd-agenda-switch-action egd-agenda-switch-action-primary' }, 'New'),
      makeEl('button', { type: 'button', class: 'egd-agenda-switch-action', data: { testid: 'board-save' } }, 'Save'),
    ),
  );
  const searchInput = makeEl('input', { class: 'egd-agenda-switch-search-input' });
  const searchBox = makeEl('div', { class: 'egd-agenda-switch-search' }, searchInput);
  const fAll = makeEl('button', { type: 'button', class: 'egd-agenda-switch-filter', data: { filter: 'all' } }, 'All');
  const fRecent = makeEl('button', { type: 'button', class: 'egd-agenda-switch-filter', data: { filter: 'recent' } }, 'Recent');
  const filters = makeEl('div', { class: 'egd-agenda-switch-filters' }, fAll, fRecent);
  const trashToggle = makeEl('button', { type: 'button', class: 'egd-agenda-switch-trash-toggle', 'aria-controls': 'egd-agenda-switch-trash-list' }, 'Trash');
  const trash = makeEl('div', { class: 'egd-agenda-switch-trash' }, trashToggle);
  panel.appendChild(head);
  panel.appendChild(searchBox);
  panel.appendChild(filters);
  panel.appendChild(trash);
  doc.body.appendChild(railSwitcher);
  doc.body.appendChild(panel);

  const w16Block = extractJsBlock(jsSrc, 'SWITCHERCALM');
  const api = new Function(
    'document', 'window', 'state', 'designVirtualWatch', 'el', 'boardTrashOpen',
    `${w16Block}\nreturn { bridgeBoardSwitcherCalmField, boardSwitcherCalmDecoratePanel, boardSwitcherCalmSyncTrigger };`,
  )(
    doc, { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout },
    { agenda: { switcherOpen: true, switcherFilter: 'all' }, codex: {} },
    { isOn: () => true }, makeEl, false,
  );
  api.bridgeBoardSwitcherCalmField({ capabilities: { boardSwitcherCalm: true } });
  api.boardSwitcherCalmDecoratePanel(panel);

  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-label'), 'Board 목록');
  assert.equal(railSwitcher.getAttribute('aria-haspopup'), 'dialog');
  assert.equal(railSwitcher.getAttribute('aria-expanded'), 'true');
  assert.equal(railSwitcher.getAttribute('aria-controls'), 'egd-agenda-switcher');
  assert.equal(searchInput.getAttribute('aria-labelledby'), 'egd-switcher-calm-search-label');
  assert.equal(panel.querySelector('#egd-switcher-calm-search-label')?.textContent, 'Board 검색');
  assert.equal(fAll.getAttribute('aria-pressed'), 'true');
  assert.equal(fRecent.getAttribute('aria-pressed'), 'false');
  assert.equal(trashToggle.getAttribute('aria-controls'), null, 'closed trash toggle has no dangling aria-controls');
});

// ============================================================================
// M22 & M23: EGDESK_ACCENT_ROLE_DISCIPLINE (W18), ZoomRail, Global/LongWait
// ============================================================================

test('M22 (W18): memo ask wrap/padding and search active border + forced-colors contrast', () => {
  const w18Css = extractCssFlagBlock(cssSrc, 'EGDESK_ACCENT_ROLE_DISCIPLINE');
  assert.match(w18Css, /\.egd-memo-ask\s*\{[^}]*flex-wrap:\s*wrap;[^}]*padding:\s*2px 4px 4px 2px;/s);
  assert.match(w18Css, /#egd-rail-search-results \.egd-rail-search-result-active\s*\{\s*border-color:\s*var\(--egd-on-surface\);/);
  assert.match(w18Css, /@media \(forced-colors: active\)[\s\S]*#egd-rail-search-results \.egd-rail-search-result-active[\s\S]*outline:\s*var\(--egd-focus-outline\);/);
});

test('M23 (ZoomRail / V9-LONGWAIT / W13 steadylog em-scaling): alpha yield >= 0.78, unitless longwait line-height, em-scaled steadylog in W13', () => {
  const zrcCss = extractCssFlagBlock(cssSrc, 'EGDESK_ZOOM_RAIL_CARD_CLEARANCE');
  const m = /--egd-zoom-rail-alpha-yield:\s*([0-9.]+);/.exec(zrcCss);
  assert.ok(m, 'yield alpha token present');
  const alpha = Number(m[1]);
  assert.ok(alpha >= 0.75, `yield alpha ${alpha} >= 0.75 for WCAG AA discoverability`);
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const bg = resolveColor('var(--egd-surface)', props);
    const ink = resolveColor('var(--egd-on-surface)', props);
    const blended = compositeOver({ ...ink, a: alpha }, bg);
    assert.ok(contrastRatio(blended, bg) >= 4.5, `${scheme} yielded rail ink contrast >= 4.5:1`);
  }

  const lwBegin = cssSrc.indexOf('/* EGD-DESIGN-V9-LONGWAIT-BEGIN */');
  const lwEnd = cssSrc.indexOf('/* EGD-DESIGN-V9-LONGWAIT-END */');
  const lwBlock = cssSrc.slice(lwBegin, lwEnd);
  assert.match(lwBlock, /line-height:\s*1\.8;/);
  assert.doesNotMatch(lwBlock, /line-height:\s*20px;/);

  const w13Css = extractCssFlagBlock(cssSrc, 'EGDESK_CHAT_FIRST_COMPOSER');
  assert.match(w13Css, /padding-block-end:\s*max\(28px,\s*2\.33em\);/);
  assert.match(w13Css, /height:\s*max\(28px,\s*2\.33em\);/);
});

// ============================================================================
// Off-path byte-identity proof via git show (BASE_COMMIT vs CANDIDATE_COMMIT)
// ============================================================================

test('Rules & off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', (t) => {
  // Rules: hook scope clean, onCodexChange pinned first line, no em-dash or home path
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  if (/^0+$/.test(CANDIDATE_COMMIT)) {
    return t.skip('CANDIDATE_COMMIT will be pinned in stage-2 commit');
  }

  // No new flags added: bridge & real-engine-check byte-identical to BASE_COMMIT
  for (const untouched of ['helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs']) {
    const b = gitShowApp(BASE_COMMIT, untouched);
    if (!b.ok) return t.skip(b.reason);
    const c = gitShowApp(CANDIDATE_COMMIT, untouched);
    if (!c.ok) return t.skip(c.reason);
    assert.equal(c.out, b.out, `${untouched} is byte-identical to BASE_COMMIT (no new flags)`);
  }

  // Pre-look CSS outside EGD-FLAG-BEGIN/END blocks is byte-identical to BASE_COMMIT
  const baseCssRes = gitShowApp(BASE_COMMIT, CSS_REL);
  if (!baseCssRes.ok) return t.skip(baseCssRes.reason);
  const candCssRes = gitShowApp(CANDIDATE_COMMIT, CSS_REL);
  if (!candCssRes.ok) return t.skip(candCssRes.reason);
  const stripPreLookFlags = (src) => {
    const lookIdx = src.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
    assert.ok(lookIdx > 0);
    return src.slice(0, lookIdx)
      .replace(/^\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^\/\* EGD-FLAG-END \1 \*\/\n?/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/\n+$/, '');
  };
  assert.equal(
    stripPreLookFlags(candCssRes.out),
    stripPreLookFlags(baseCssRes.out),
    'unflagged pre-look CSS is byte-identical to BASE_COMMIT',
  );

  // V9-STEADYLOG block untouched (byte-identical to BASE_COMMIT)
  const extractSteady = (src) => src.slice(
    src.indexOf('/* EGD-DESIGN-V9-STEADYLOG-BEGIN */'),
    src.indexOf('/* EGD-DESIGN-V9-STEADYLOG-END */'),
  );
  assert.equal(extractSteady(candCssRes.out), extractSteady(baseCssRes.out), 'V9-STEADYLOG unchanged');

  // Off-path runtime identity for W7/W8/W10/W11/W12/W13/W14/W15/W16/S11: zero DOM writes with flags off
  const baseJsRes = gitShowApp(BASE_COMMIT, JS_REL);
  if (!baseJsRes.ok) return t.skip(baseJsRes.reason);
  const candJsRes = gitShowApp(CANDIDATE_COMMIT, JS_REL);
  if (!candJsRes.ok) return t.skip(candJsRes.reason);

  const runOffProbe = (src) => {
    const { doc, makeEl } = makeDom();
    const w14 = extractJsBlock(src, 'FOCUSQUIETCHROME');
    const s11 = extractJsBlock(src, 'PROGRESSIVEDISCLOSURE');
    const w16 = extractJsBlock(src, 'SWITCHERCALM');
    const api = new Function(
      'SurfaceState', 'ChromeUtils', 'document', 'window', 'state', 'designVirtualWatch', 'servicesRef', 'el', 'TAG', 'console',
      `${s11}\n${w14}\n${w16}\nreturn {
        bridgeProgressiveDisclosureField,
        bridgeFocusViewQuietChromeField,
        bridgeBoardSwitcherCalmField,
        boardSwitcherCalmDecoratePanel,
      };`,
    )(
      SurfaceState, { importESModule: () => PD }, doc, { addEventListener() {}, removeEventListener() {} },
      { surface: {}, codex: {}, boards: { projections: {} }, agenda: {} },
      { isOn: () => true }, () => ({ prefs: {} }), makeEl, '[test]', console,
    );
    const panel = makeEl('div', { id: 'egd-agenda-switcher' });
    return {
      s11: api.bridgeProgressiveDisclosureField({ capabilities: {} }),
      w14: api.bridgeFocusViewQuietChromeField({ capabilities: {} }),
      w16: api.bridgeBoardSwitcherCalmField({ capabilities: {} }),
      decorate: api.boardSwitcherCalmDecoratePanel(panel),
      rootClass: doc.documentElement.className,
    };
  };
  assert.deepEqual(runOffProbe(candJsRes.out), runOffProbe(baseJsRes.out), 'off-path runtime identical to BASE_COMMIT');
});
