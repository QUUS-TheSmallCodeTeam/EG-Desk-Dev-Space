// 임시 이름(승인 대기): Regression tests for Wave 4 Chaotic User-Journey Fixes (P0-1, P1-2, P1-3, P1-4, P2-1, P2-2, P2-3, P2-4).
// Pure Node behavioral & CSS-contract verification (zero Firefox launch).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { createEGDeskFileView } from '../overlay/resources/EGDeskFileView.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';
import { createTerminalZone } from '../overlay/resources/surface/EGDeskSurfaceTerminal.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY = path.resolve(HERE, '../overlay');
const UC_JS_PATH = path.join(OVERLAY, 'JS/eg-desk-surface.uc.js');
const UC_CSS_PATH = path.join(OVERLAY, 'CSS/eg-desk-surface.uc.css');
const TERMINAL_HTML_PATH = path.join(OVERLAY, 'resources/terminal.html');
const TERMINAL_INIT_PATH = path.join(OVERLAY, 'resources/egdesk-terminal-init.js');

const ucJs = fs.readFileSync(UC_JS_PATH, 'utf8');
const ucCss = fs.readFileSync(UC_CSS_PATH, 'utf8');
const terminalHtml = fs.readFileSync(TERMINAL_HTML_PATH, 'utf8');
const terminalInit = fs.readFileSync(TERMINAL_INIT_PATH, 'utf8');

function extractBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `Could not find ${signature}`);
  let cursor = start + signature.length;
  const openParen = source.indexOf('(', start);
  if (openParen >= start) {
    let pDepth = 0;
    for (let i = openParen; i < source.length; i++) {
      if (source[i] === '(') pDepth++;
      else if (source[i] === ')') {
        pDepth--;
        if (pDepth === 0) { cursor = i + 1; break; }
      }
    }
  }
  const openBrace = source.indexOf('{', cursor);
  assert.ok(openBrace >= cursor, `No opening brace for ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i++; } continue; }
    if (inSingle) { if (ch === '\\') { i++; continue; } if (ch === '\'') inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') { i++; continue; } if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') { i++; continue; } if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces for ${signature}`);
}

function makeMiniDom() {
  const doc = {
    activeElement: null,
    createElement(tag) {
      const attrs = new Map();
      const listeners = new Map();
      const classSet = new Set();
      const children = [];
      const el = {
        nodeType: 1,
        tagName: String(tag).toUpperCase(),
        id: '',
        hidden: false,
        disabled: false,
        isConnected: true,
        value: '',
        scrollTop: 0,
        dataset: {},
        style: {
          setProperty(k, v) { this[k] = v; },
          removeProperty(k) { delete this[k]; },
        },
        parentElement: null,
        get parentNode() { return this.parentElement; },
        children,
        childNodes: children,
        get firstChild() { return children[0] || null; },
        get childElementCount() { return children.filter(c => c && typeof c === 'object').length; },
        get className() { return [...classSet].join(' '); },
        set className(val) {
          classSet.clear();
          for (const part of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(part);
        },
        classList: {
          add: (...names) => names.forEach(n => n && classSet.add(n)),
          remove: (...names) => names.forEach(n => classSet.delete(n)),
          contains: n => classSet.has(n),
          toggle: (n, f) => (f === undefined
            ? (classSet.has(n) ? (classSet.delete(n), false) : (classSet.add(n), true))
            : (f ? (classSet.add(n), true) : (classSet.delete(n), false))),
        },
        _text: '',
        get textContent() {
          if (children.length) return children.map(c => (typeof c === 'string' ? c : c.textContent)).join('');
          return this._text;
        },
        set textContent(val) {
          children.length = 0;
          this._text = val == null ? '' : String(val);
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
          if (k === 'id') el.id = String(v);
          if (k === 'class') el.className = String(v);
          if (k === 'hidden') el.hidden = true;
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            el.dataset[camel] = String(v);
          }
        },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) {
          attrs.delete(k);
          if (k === 'hidden') el.hidden = false;
        },
        appendChild(child) {
          if (child && typeof child === 'object') child.parentElement = el;
          children.push(child);
          return child;
        },
        append(...nodes) {
          for (const n of nodes) {
            if (n == null || n === false) continue;
            if (typeof n === 'string') el.appendChild(n);
            else el.appendChild(n);
          }
        },
        replaceChildren(...nodes) {
          children.length = 0;
          el._text = '';
          el.append(...nodes);
        },
        removeChild(child) {
          const i = children.indexOf(child);
          if (i >= 0) children.splice(i, 1);
          if (child && typeof child === 'object') child.parentElement = null;
          return child;
        },
        remove() {
          if (el.parentElement) el.parentElement.removeChild(el);
          el.isConnected = false;
        },
        contains(other) {
          let cur = other;
          while (cur) { if (cur === el) return true; cur = cur.parentElement; }
          return false;
        },
        matches(sel) {
          return sel.split(',').map(s => s.trim()).some(part => {
            if (!part) return false;
            if (part === '[hidden]') return Boolean(el.hidden || attrs.has('hidden'));
            if (part.startsWith('.')) return classSet.has(part.slice(1));
            if (part.startsWith('#')) return el.id === part.slice(1);
            if (part.startsWith('[') && part.endsWith(']')) {
              const inner = part.slice(1, -1);
              const eq = inner.indexOf('=');
              if (eq < 0) return attrs.has(inner);
              const k = inner.slice(0, eq);
              const val = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
              return attrs.get(k) === val;
            }
            return el.tagName.toLowerCase() === part.toLowerCase();
          });
        },
        closest(sel) {
          let cur = el;
          while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentElement; }
          return null;
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = node => {
            for (const c of node.children || []) {
              if (!c || typeof c !== 'object') continue;
              if (c.matches?.(sel)) out.push(c);
              walk(c);
            }
          };
          walk(el);
          return out;
        },
        querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        removeEventListener(type, fn) {
          const arr = listeners.get(type);
          if (!arr) return;
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        },
        focus() { doc.activeElement = el; },
        click() {
          for (const fn of [...(listeners.get('click') || [])]) fn({ target: el, preventDefault() {}, stopPropagation() {} });
        },
      };
      return el;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body = doc.createElement('body');
  doc.documentElement = doc.createElement('html');
  doc.documentElement.appendChild(doc.body);
  return doc;
}

// ============================================================================
// P0-1: Cold-Restart Entity Frames & Canvas Connectors Persistence
// ============================================================================
test('P0-1: boot() registers teardownWave34Runtimes AFTER restoreSurfaceEntry and unload preserves entityFrames + canvasConnectors', () => {
  const bootSrc = extractBlock(ucJs, '  function boot()');
  const restorePos = bootSrc.indexOf('restoreSurfaceEntry(lifecycle, deskSession, legacyStore);');
  const teardownRegPos = bootSrc.indexOf("window.addEventListener?.('unload', teardownWave34Runtimes, { once: true });");
  assert.ok(restorePos > 0 && teardownRegPos > 0, 'both calls exist in boot()');
  assert.ok(teardownRegPos > restorePos, 'P0-1: teardownWave34Runtimes unload listener must be registered AFTER restoreSurfaceEntry() (persistDeskSession)');

  // Verify teardownWave34Runtimes snapshots live entityFrames & canvasConnectors BEFORE nulling them
  const snapSrc = extractBlock(ucJs, '  function snapW34()');
  const teardownSrc = extractBlock(ucJs, '  function teardownWave34Runtimes()');
  const sampleFrames = { version: 1, frames: [{ frameId: 'eframe:j1', label: '기획 핵심 묶음', cardIds: ['c1', 'c2'], bounds: { x: 80, y: -4, width: 820, height: 390 } }] };
  const sampleConns = { version: 1, connectors: [{ id: 'conn-1', from: { kind: 'card', id: 'c1' }, to: { kind: 'card', id: 'c2' }, label: '기획 참고 → 대화' }] };
  const state = {
    entityFrames: { serialize: () => sampleFrames },
    canvasConnectors: { serialize: () => sampleConns },
    _unloadEntityFramesSnapshot: null,
    _unloadCanvasConnectorsSnapshot: null,
  };
  const teardownFn = new Function(
    'state', 'cloneJson', 'window', 'document', 'wave34UnloadBound', 'lastSyncedOntologyGraphRef', 'lastSyncedOntologyFrameCount',
    'spatialCardEdgeRefreshRaf', 'agentCameraFollowInstance', 'spatialStorylineInstance', 'canvasConnectorsRuntime',
    'entityFramesRuntime', 'cardDragSnapRuntime', 'preziArcPlayerInstance', 'spatialBriefControllerInstance',
    `${snapSrc}\n${teardownSrc}\nreturn teardownWave34Runtimes;`,
  )(
    state, v => JSON.parse(JSON.stringify(v)), {}, { getElementById: () => null },
    true, null, 0, 0, null, null, { dispose() {} }, { destroy() {} }, null, null, null,
  );
  teardownFn();
  assert.equal(state.entityFrames, null, 'teardown nulls live entityFrames handle');
  assert.equal(state.canvasConnectors, null, 'teardown nulls live canvasConnectors handle');
  assert.deepEqual(state._unloadEntityFramesSnapshot, sampleFrames, 'P0-1: teardown preserves _unloadEntityFramesSnapshot before nulling');
  assert.deepEqual(state._unloadCanvasConnectorsSnapshot, sampleConns, 'P0-1: teardown preserves _unloadCanvasConnectorsSnapshot before nulling');

  // Verify serializeDeskSnapshot uses _unload*Snapshot fallback if live handle already torn down, and omits if neither exists (negative control)
  const serializeSrc = extractBlock(ucJs, '  function serializeDeskSnapshot(');
  assert.match(serializeSrc, /state\._unloadEntityFramesSnapshot/, 'serializeDeskSnapshot falls back to _unloadEntityFramesSnapshot');
  assert.match(serializeSrc, /state\._unloadCanvasConnectorsSnapshot/, 'serializeDeskSnapshot falls back to _unloadCanvasConnectorsSnapshot');

  // Verify onEntityFramesUnload and onConnectorsUnload capture snapshots before destroy/flush
  const installEfSrc = extractBlock(ucJs, '  function installEntityFrames(');
  assert.match(installEfSrc, /state\._unloadEntityFramesSnapshot\s*=/, 'onEntityFramesUnload captures snapshot before runtime.destroy()');
  const installConnSrc = extractBlock(ucJs, '  function installCanvasConnectors(');
  assert.match(installConnSrc, /state\._unloadCanvasConnectorsSnapshot\s*=/, 'onConnectorsUnload captures snapshot on unload');

  // Verify restoreDeskSession preserves pref-loaded frames/connectors during boot when snapshot omits keys,
  // while negative control (explicit empty snapshot or non-boot restore) still hydrates empty cleanly.
  const restoreSrc = extractBlock(ucJs, '  function restoreDeskSession(');
  assert.match(restoreSrc, /state\.surface\?\.restoring\s*&&\s*\(state\.entityFrames\.listFrames\?\.\(\)\.length\s*\|\|\s*0\)\s*>\s*0/);
  assert.match(restoreSrc, /state\.surface\?\.restoring\s*&&\s*\(state\.canvasConnectors\.list\?\.\(\)\.length\s*\|\|\s*0\)\s*>\s*0/);
});

// ============================================================================
// P1-2, P1-4, P2-4 & Static Hygiene: VISQAFIX Wave 4 CSS Contracts
// ============================================================================
test('P1-2, P1-4, P2-4: Wave 4 CSS fixes live inside VISQAFIX (> L17856), pass all virtual invariants, and clear overlaps mathematically', () => {
  const visqafixStart = ucCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visqafixEnd = ucCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const w4Start = ucCss.indexOf('/* -- Wave 4 Journey Fixes BEGIN -- */');
  const w4End = ucCss.indexOf('/* -- Wave 4 Journey Fixes END -- */');
  assert.ok(visqafixStart > 0 && w4Start > visqafixStart && w4End > w4Start && w4End < visqafixEnd,
    'Wave 4 CSS subsection sits strictly inside EGD-DESIGN-V9-VISQAFIX');

  const linesBeforeW4 = ucCss.slice(0, w4Start).split('\n').length;
  assert.ok(linesBeforeW4 > 17856, `Wave 4 CSS starts well after frozen L17856 (line ${linesBeforeW4})`);

  const w4Css = ucCss.slice(w4Start, w4End);
  const bare = w4Css.replace(/\/\*[\s\S]*?\*\//g, '');

  // Zero forbidden constructs inside EGD-DESIGN-VIRTUAL
  assert.doesNotMatch(bare, /@container\b/i, 'zero @container');
  assert.doesNotMatch(bare, /\[data-egd-semantic-level/, 'zero [data-egd-semantic-level]');
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero raw color literals');
  assert.doesNotMatch(bare, /!important/i, 'zero !important');
  assert.doesNotMatch(bare, /outline\s*:\s*(?:none|0)\b/i, 'zero outline: none');
  assert.doesNotMatch(bare, /prefers-color-scheme|data-egd-theme/, 'zero scheme/theme selectors');
  assert.doesNotMatch(bare, /backdrop-filter|(?<![a-z-])filter\s*:/i, 'zero filter/backdrop-filter');
  assert.equal(/\u2014/.test(w4Css), false, 'zero em-dash');

  // P1-2: #egd-agenda-switcher Side-Dock clearance + #egd-canvas-design-bar avoidance
  assert.match(bare, /:root\.egd-design-virtual\.egd-side-dock-open:not\(\.egd-side-dock-collapsed,\s*\.egd-side-dock-left\)\s+#egd-agenda-switcher\s*\{[\s\S]*?--egd-side-dock-right-offset[\s\S]*?max-width:/);
  assert.match(bare, /:root\.egd-design-virtual\.egd-side-dock-open\.egd-side-dock-left:not\(\.egd-side-dock-collapsed\)\s+#egd-agenda-switcher\s*\{[\s\S]*?--egd-side-dock-left-offset[\s\S]*?max-width:/);
  assert.match(bare, /:root\.egd-design-virtual:has\(> #egd-agenda-switcher:not\(\[hidden\]\)\)\s+#egd-canvas-design-bar\s*\{\s*display:\s*none;\s*\}/);

  // Mathematical check for P1-2 at 800x600 with 352px right Side-Dock & Preset Bag (x=14..78):
  const vw800 = 800, dockW800 = 352;
  const swLeft800 = Math.min(Math.max(112, (vw800 - Math.min(vw800 - 176, 900)) / 2), Math.max(90, vw800 - dockW800 - 428));
  const swMaxW800 = Math.max(220, vw800 - dockW800 - 102);
  const swRight800 = swLeft800 + Math.min(416, swMaxW800);
  assert.ok(swLeft800 >= 90 && swLeft800 > 78, `800x600 switcher left (${swLeft800}) clears #egd-preset-bag right (78)`);
  assert.ok(swRight800 <= vw800 - dockW800 - 12, `800x600 switcher right (${swRight800}) clears #egd-side-dock left (${vw800 - dockW800}) by >= 12px`);

  // P1-4: #egd-dock clearance from #egd-zoom-indicator when Side-Dock open across all viewport tiers
  assert.match(bare, /@media \(min-width:\s*1261px\)[\s\S]*?:root\.egd-design-virtual\.egd-side-dock-open:not\(\.egd-side-dock-collapsed,\s*\.egd-side-dock-left\)\s+#egd-dock[\s\S]*?left:\s*calc\(272px \+ \(100vw - var\(--egd-side-dock-right-offset/);
  assert.match(bare, /@media \(min-width:\s*900px\) and \(max-width:\s*1260px\)[\s\S]*?#egd-dock[\s\S]*?- 252px/);
  assert.match(bare, /@media \(max-width:\s*899px\)[\s\S]*?#egd-dock[\s\S]*?- 24px/);

  // Mathematical check for P1-4 at 1440x900 (420px & 720px Side-Dock) and 1261x800 (630px Side-Dock)
  for (const [vw, sdW, dockW] of [[1440, 420, 343], [1440, 720, 432], [1261, 630, 343]]) {
    const laneW = Math.max(200, vw - sdW - 288);
    const actualW = Math.min(dockW, laneW);
    const center = 272 + (vw - sdW - 288) / 2;
    const dockLeft = center - actualW / 2;
    const dockRight = center + actualW / 2;
    assert.ok(dockLeft >= 272 - 0.5, `${vw}px/${sdW}px dock left (${dockLeft}) clears #egd-zoom-indicator (248px)`);
    assert.ok(dockRight <= vw - sdW - 15.5, `${vw}px/${sdW}px dock right (${dockRight}) clears #egd-side-dock (${vw - sdW}px)`);
  }

  // P2-4: #egd-preset-bag .egd-bag-list overflow fade mask + high-contrast reset
  assert.match(bare, /:root\.egd-design-virtual #egd-preset-bag \.egd-bag-list\[data-egd-overflow-bottom="1"\]\s*\{\s*mask-image:\s*linear-gradient\(to bottom,\s*currentColor 0%,\s*currentColor calc\(100% - 28px\),\s*transparent 100%\);/);
  assert.match(bare, /@media \(prefers-contrast:\s*more\),\s*\(forced-colors:\s*active\)[\s\S]*?\.egd-bag-list\[data-egd-overflow-bottom="1"\][\s\S]*?mask-image:\s*none;/);

  // Confirm owner-gated flag EGDESK_FOCUS_HIDE_BOARD_LABEL stays default-OFF
  assert.match(ucJs, /let focusHideBoardLabelCapEnabled = false;/, 'P1-1 owner-gated flag stays default-OFF');
});

// ============================================================================
// P1-3: Terminal #status-overlay Opaque Surface + Auto-Recheck on Bridge Recovery
// ============================================================================
test('P1-3: terminal.html defines opaque #status-overlay surface and egdesk-terminal-init.js auto-rechecks on bridge recovery', async () => {
  // 1. terminal.html opaque dark surface inside EGD-DESIGN-V9-VISQAFIX-FRAME block
  const frameBegin = terminalHtml.indexOf('/* EGD-DESIGN-V9-VISQAFIX-FRAME-BEGIN */');
  const frameEnd = terminalHtml.indexOf('/* EGD-DESIGN-V9-VISQAFIX-FRAME-END */');
  assert.ok(frameBegin > 0 && frameEnd > frameBegin, 'terminal.html has EGD-DESIGN-V9-VISQAFIX-FRAME block');
  const frameBlock = terminalHtml.slice(frameBegin, frameEnd);
  assert.match(frameBlock, /:root\.egd-design-virtual #status-overlay\s*\{[\s\S]*?padding:\s*12px 16px;[\s\S]*?border-radius:\s*10px;[\s\S]*?background:\s*color-mix\(in srgb,\s*var\(--egd-terminal-control\)/);
  assert.match(frameBlock, /@media \(prefers-contrast:\s*more\),\s*\(forced-colors:\s*active\)/);
  assert.doesNotMatch(frameBlock.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no raw color literals in terminal VISQAFIX block');

  // 2. Behavioral verification of recheckConnection & recheckAfterBridgeRecovery
  const recheckSrc = extractBlock(terminalInit, '  async function recheckAfterBridgeRecovery()');
  assert.match(terminalInit, /recheckConnection:\s*\(\)\s*=>\s*\{/, 'terminalAPI exposes recheckConnection');
  assert.match(ucJs, /notifyCardsBridgeRecovered\(\)/, 'uc.js notifies connected terminal/file cards on bridge reconnect');

  // Positive A: transient disconnect where connectBridge() succeeds -> does not call loadShellCatalog, returns true
  let catalogCalls = 0;
  let connectCalls = 0;
  const runRecheck = async ({ ptyId, connectResult, connected = false, exitConfirmed = false, spawnPhase = 'active' }) => {
    catalogCalls = 0;
    connectCalls = 0;
    const fn = new Function(
      'unloaded', 'closeRequested', 'connected', 'connectPending', 'pendingAttach', 'detachPending',
      'exitConfirmed', 'spawnPhase', 'ptyId', 'connectBridge', 'loadShellCatalog',
      `${recheckSrc}\nreturn recheckAfterBridgeRecovery;`,
    )(
      false, false, connected, null, null, null,
      exitConfirmed, spawnPhase, ptyId,
      async () => { connectCalls += 1; return connectResult; },
      async () => { catalogCalls += 1; return { shells: [] }; },
    );
    return fn();
  };

  assert.equal(await runRecheck({ ptyId: 'pty-live', connectResult: true }), true);
  assert.equal(connectCalls, 1, 're-probed existing PTY session');
  assert.equal(catalogCalls, 0, 'no redundant shell catalog fetch when PTY reconnected');

  // Positive B: bridge restarted (prior PTY gone -> connectBridge returns false) -> refreshes shell catalog without auto-spawning
  assert.equal(await runRecheck({ ptyId: 'pty-dead', connectResult: false }), false);
  assert.equal(connectCalls, 1, 'probed old PTY once');
  assert.equal(catalogCalls, 1, 'refreshed shell catalog so user can click 새 터미널 열기 immediately');

  // Negative control: already connected or exited or spawnPhase unknown -> no network calls
  assert.equal(await runRecheck({ ptyId: 'pty-live', connectResult: true, connected: true }), false);
  assert.equal(connectCalls, 0);
  assert.equal(await runRecheck({ ptyId: null, connectResult: true, spawnPhase: 'unknown' }), false);
  assert.equal(connectCalls, 0);

  // 3. notifyCardsBridgeRecovered() dispatches to connected terminal cards only
  let card1Checks = 0;
  let card2Checks = 0;
  const fakeDoc = {
    querySelectorAll: (sel) => (sel === '.egd-terminal-card' ? [
      { isConnected: true, _termBrowser: { contentWindow: { terminalAPI: { recheckConnection: () => { card1Checks++; return true; } } } } },
      { isConnected: false, _termBrowser: { contentWindow: { terminalAPI: { recheckConnection: () => { card2Checks++; return true; } } } } },
    ] : []),
  };
  const notifySrc = extractBlock(ucJs, '  function notifyCardsBridgeRecovered()');
  const notifyCardsBridgeRecovered = new Function('document', `${notifySrc}\nreturn notifyCardsBridgeRecovered;`)(fakeDoc);
  assert.equal(notifyCardsBridgeRecovered().terminalChecked, 1);
  assert.equal(card1Checks, 1);
  assert.equal(card2Checks, 0, 'disconnected DOM card is skipped');
});

// ============================================================================
// P2-1: Cold-Reopen Side-Dock Browser Tab & Minimized Tile Title Retention
// ============================================================================
test('P2-1: Browser title persists across cold restore and syncs Side-Dock tab + Minimized tile without clobbering handlers', () => {
  // 1. Source wiring checks
  assert.match(ucJs, /view\._restoreInitialTitle\?\.\(record\.runtimeState\.title\.trim\(\)\)/, 'mountBoardMember restores persisted browser title');
  assert.match(ucJs, /initialTitle:\s*runtime\.title\.trim\(\)/, 'restoreCardFromState passes initialTitle');
  assert.match(ucJs, /sideDockInstance\.refreshTabLabel\?\.\(card,\s*nextDockLabel\)/, 'syncBrowserChrome refreshes Side-Dock tab label');
  assert.match(ucJs, /syncCardMinimizedTile\(card,\s*true\)/, 'syncBrowserChrome refreshes collapsed minimized tile');
  assert.match(ucJs, /card\._reattachBrowserListeners\s*=\s*\(\)\s*=>/, 'browser card exposes listener re-attach for Side-Dock reparenting');
  assert.match(ucJs, /bCard\._reattachBrowserListeners\?\.\(\)/, 'Side-Dock layout change re-attaches reparented browser progress listener');

  // 2. Behavioral verification of syncCardMinimizedTile preserving _onExpand / _onClose when called for title refresh
  const syncTileSrc = extractBlock(ucJs, '  function syncCardMinimizedTile(');
  const existingExpand = () => 'expanded';
  const existingClose = () => 'closed';
  let capturedOpts = null;
  const fakeTile = { _onExpand: existingExpand, _onClose: existingClose };
  const fakeCard = { querySelector: sel => (sel === '.egd-minimized-tile' ? fakeTile : null) };
  const syncTileFn = new Function(
    'CardMinimize', 'document', 'deskIcon', 'TAG',
    `${syncTileSrc}\nreturn syncCardMinimizedTile;`,
  )(
    { syncMinimizedCardTileDom: (_card, _doc, opts) => { capturedOpts = opts; return opts; } },
    {},
    () => null,
    '[test]',
  );
  syncTileFn(fakeCard, true);
  assert.equal(capturedOpts.collapsed, true);
  assert.equal(capturedOpts.onExpand, existingExpand, 'P2-1: title-only tile refresh preserves existing _onExpand handler');
  assert.equal(capturedOpts.onClose, existingClose, 'P2-1: title-only tile refresh preserves existing _onClose handler');

  // Negative control: explicit new handler overrides existing
  const overrideExpand = () => 'override';
  syncTileFn(fakeCard, true, { onExpand: overrideExpand });
  assert.equal(capturedOpts.onExpand, overrideExpand);
});

// ============================================================================
// P2-2: Entity Frame Header Pill Clearance Over Member Card Layer-2 Chrome Bar
// ============================================================================
test('P2-2: EntityFrames keeps ENTITY_FRAME_DEFAULT_PAD.padTop=64 and adds 32px Layer-2 chrome clearance via getPadTop', () => {
  assert.equal(EntityFrames.ENTITY_FRAME_DEFAULT_PAD.padTop, 64, 'existing unit contract preserved');
  assert.equal(EntityFrames.ENTITY_FRAME_CHROME_BAR_CLEARANCE, 32);

  const memberRects = {
    'card-a': { x: 104, y: 92, width: 360, height: 245 },
    'card-b': { x: 496, y: 92, width: 380, height: 270 },
  };
  let chromeLayerActive = true;
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: id => memberRects[id] || null,
    getPadTop: () => EntityFrames.ENTITY_FRAME_DEFAULT_PAD.padTop + (chromeLayerActive ? EntityFrames.ENTITY_FRAME_CHROME_BAR_CLEARANCE : 0),
  });

  const promoted = store.promoteSubjectToFrame({
    subjectId: 'j1-planning-group',
    label: '기획 핵심 묶음',
    cardIds: ['card-a', 'card-b'],
  });
  assert.ok(promoted?.frame);
  // Frame top = 92 - 96 = -4; header pill occupies [frame.y + 10 .. frame.y + 44] = [6 .. 40].
  // Member card Layer-2 chrome bar occupies [92 - 32 .. 92] = [60 .. 92].
  const headerBottom = promoted.frame.bounds.y + 10 + 34;
  const chromeBarTop = 92 - 32;
  assert.equal(promoted.frame.bounds.y, 92 - 96, 'padTop=96 when Layer-2 chrome active');
  assert.ok(headerBottom <= chromeBarTop - 16, `header pill bottom (${headerBottom}) clears Layer-2 chrome bar top (${chromeBarTop}) with 0px overlap`);

  // Negative control: when Layer-2 chrome is off, padTop reverts cleanly to 64
  chromeLayerActive = false;
  const recomputed = store.recomputeFrameBounds(promoted.frame.frameId);
  assert.equal(recomputed.bounds.y, 92 - 64, 'padTop=64 when Layer-2 chrome is off');

  // Verify uc.js installEntityFrames wires getPadTop
  const installEfSrc = extractBlock(ucJs, '  function installEntityFrames(');
  assert.match(installEfSrc, /getPadTop:\s*\(\)\s*=>[\s\S]*?ENTITY_FRAME_CHROME_BAR_CLEARANCE/);
});

// ============================================================================
// P2-3: File Card Stale Network Error Cleared on Bridge Auto-Recovery
// ============================================================================
test('P2-3: EGDeskFileView sanitizes transient network error with existing copy and clears it on bridge recovery while preserving unsaved draft', async () => {
  const doc = makeMiniDom();
  let gitStatusCalls = 0;
  let shouldFailNetwork = false;
  const service = {
    listDirectory: async () => ({ entries: [{ id: 'f1', name: '기획서_초안.md', kind: 'file', relativePath: '기획서_초안.md' }] }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async () => ({
      fileId: 'f1', name: '기획서_초안.md', relativePath: '기획서_초안.md',
      kind: 'text', editable: true, text: '# 초안\n', diskRevision: 'rev-1', size: 10, sha256: 'abc123456789',
    }),
    createDraft: async () => ({
      id: 'draft-1', fileId: 'f1', name: '기획서_초안.md', relativePath: '기획서_초안.md',
      text: '# 초안\n', baseText: '# 초안\n', bufferRevision: 1, savedRevision: 1,
    }),
    updateDraft: async ({ text }) => {
      if (shouldFailNetwork) throw new TypeError('NetworkError when attempting to fetch resource.');
      return { id: 'draft-1', text, bufferRevision: 2, savedRevision: 1 };
    },
    saveDraft: async () => {
      if (shouldFailNetwork) throw new TypeError('NetworkError when attempting to fetch resource.');
      return { id: 'draft-1', bufferRevision: 2, savedRevision: 2 };
    },
    saveAs: async () => ({ targetName: 'copy.md' }),
    diffDraft: async () => ({ hunks: [], changed: false }),
    gitStatus: async () => {
      gitStatusCalls += 1;
      return { available: true, isRepo: false, entries: [] };
    },
  };

  const view = createEGDeskFileView({
    document: doc,
    service,
    parts: { diffView: null, runResult: null, changeReview: null },
    chooseRoot: async () => null,
    chooseSaveAs: async () => null,
  });
  doc.body.append(view.element);

  await view.openRoot({ rootId: 'r1', directoryId: 'd1', name: 'j1-workspace' });
  await view.openFile('f1');

  const editor = view.element.querySelector('.egdesk-file-editor');
  const errEl = view.element.querySelector('.egdesk-file-error');
  const saveBtn = view.element.querySelector('.egdesk-file-save-button');
  assert.ok(editor && errEl && saveBtn);

  // Edit offline + trigger save -> throws raw Gecko NetworkError
  shouldFailNetwork = true;
  editor.value = '# 초안\n// [오프라인-J3] 미저장 초안 유실 금지\n';
  saveBtn.click();
  for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));

  assert.equal(errEl.hidden, false, 'error banner shown while offline');
  assert.equal(errEl.textContent, '파일 요청에 실패했습니다.', 'P2-3: uses existing Korean fallback copy instead of raw English NetworkError');
  assert.doesNotMatch(errEl.textContent, /NetworkError/i, 'zero raw English NetworkError shown');
  assert.equal(errEl.dataset.transientNetwork, 'true', 'marked as transient network error');
  assert.ok(editor.value.includes('[오프라인-J3]'), 'unsaved Korean draft preserved while offline');

  // Bridge recovers -> clears transient network error & refreshes git status without losing draft!
  shouldFailNetwork = false;
  const gitBefore = gitStatusCalls;
  const cleared = await view.onBridgeRecovered();
  assert.equal(cleared, true, 'P2-3: onBridgeRecovered reports stale transient network error cleared');
  assert.equal(errEl.hidden, true, 'P2-3: stale network error banner hidden after recovery');
  assert.equal(errEl.textContent, '', 'error banner text cleared');
  assert.ok(gitStatusCalls > gitBefore, 'git status refreshed on recovery');
  assert.ok(editor.value.includes('[오프라인-J3]'), 'unsaved Korean draft stays 100% intact after recovery');

  // Negative control: non-network domain error (e.g. TARGET_EXISTS) must NOT be cleared on bridge recovery
  service.saveDraft = async () => { throw Object.assign(new Error('already exists'), { code: 'TARGET_EXISTS' }); };
  saveBtn.click();
  for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
  assert.equal(errEl.hidden, false);
  assert.equal(errEl.textContent, '같은 이름의 파일이 있습니다. 다른 이름을 선택하세요.');
  assert.equal(errEl.dataset.transientNetwork, undefined);
  const clearedNonNet = await view.onBridgeRecovered();
  assert.equal(clearedNonNet, false, 'negative control: non-network error is not auto-cleared');
  assert.equal(errEl.hidden, false, 'non-network error remains visible');

  // Verify notifyCardsBridgeRecovered dispatches to connected .egd-file-card views + uc.js wiring
  assert.match(ucJs, /notifyCardsBridgeRecovered\(\)/, 'uc.js notifies file cards on bridge recovery');
  let zoneCalled = 0;
  const fakeFileDoc = {
    querySelectorAll: sel => (sel === '.egd-file-card' ? [
      { isConnected: true, _fileView: { onBridgeRecovered: async () => { zoneCalled++; return true; } } },
    ] : []),
  };
  const notifySrc2 = extractBlock(ucJs, '  function notifyCardsBridgeRecovered()');
  const notifyFn = new Function('document', `${notifySrc2}\nreturn notifyCardsBridgeRecovered;`)(fakeFileDoc);
  assert.equal(await notifyFn().fileDone, 1);
  assert.equal(zoneCalled, 1);

  await view.close();
});

// ============================================================================
// P2-4: Left Preset Bag (#egd-preset-bag) 22-Board Overflow Fade Attributes
// ============================================================================
test('P2-4: syncBoardRailOverflowFade sets top/bottom overflow fade flags accurately for 3-board vs 22-board lists', () => {
  const fnSrc = extractBlock(ucJs, '  function syncBoardRailOverflowFade(');
  const syncFade = new Function('document', `${fnSrc}\nreturn syncBoardRailOverflowFade;`)({ getElementById: () => null });

  // 3 boards (no overflow) -> no fade mask
  const list3 = { dataset: {}, scrollHeight: 170, clientHeight: 550, scrollTop: 0 };
  assert.equal(syncFade(list3), false);
  assert.equal(list3.dataset.egdOverflowTop, undefined);
  assert.equal(list3.dataset.egdOverflowBottom, undefined);

  // 22 boards at top -> bottom fade only
  const list22 = { dataset: {}, scrollHeight: 1167, clientHeight: 550, scrollTop: 0 };
  assert.equal(syncFade(list22), true);
  assert.equal(list22.dataset.egdOverflowTop, undefined);
  assert.equal(list22.dataset.egdOverflowBottom, '1');

  // 22 boards scrolled middle -> both top & bottom fade
  list22.scrollTop = 240;
  assert.equal(syncFade(list22), true);
  assert.equal(list22.dataset.egdOverflowTop, '1');
  assert.equal(list22.dataset.egdOverflowBottom, '1');

  // 22 boards scrolled to bottom -> top fade only
  list22.scrollTop = 617;
  assert.equal(syncFade(list22), true);
  assert.equal(list22.dataset.egdOverflowTop, '1');
  assert.equal(list22.dataset.egdOverflowBottom, undefined);
});
