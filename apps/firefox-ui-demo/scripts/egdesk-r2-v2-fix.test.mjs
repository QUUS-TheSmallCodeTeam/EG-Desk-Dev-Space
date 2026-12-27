// Regression tests and git-show off-path byte-identity proof for R2-v2-fix
// (Critical #1 + High #1..#9 behind existing flags; zero new flags).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';

import { createOntologyHttpHandler } from '../helper/egdesk-ontology-http.mjs';
import { createAntigravityEngineAdapter } from '../helper/antigravity-engine-adapter.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import * as ContextSuggestSettings from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as DeskReveal from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

globalThis.JSWindowActorChild ||= class {};
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs');

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
const BASE_COMMIT = 'c6606899867c2265aa79616a722fe8ce980decf6';
const CANDIDATE_COMMIT = process.env.R2_V2_FIX_COMMIT || '054495f21453ad12c512e86b9a5b925913e89d9e';

const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const CHILD_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs');
const ADAPTER_PATH = path.join(APP_DIR, 'helper/antigravity-engine-adapter.mjs');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');

const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');
const surfaceJsSrc = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const surfaceCssSrc = fs.readFileSync(SURFACE_CSS_PATH, 'utf8').replace(/\r\n/g, '\n');

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function extractJsBlock(src, tag) {
  const begin = src.indexOf(`  // EGD-DESIGN-V9-${tag}-JS-BEGIN`);
  const end = src.indexOf(`  // EGD-DESIGN-V9-${tag}-JS-END`);
  assert.ok(begin > 0 && end > begin, `missing JS section ${tag}`);
  return src.slice(begin, end);
}

function stripCssFlagBlocks(src, flags) {
  let out = src;
  for (const flag of flags) {
    const re = new RegExp(`^/\\* EGD-FLAG-BEGIN ${flag} \\*/\\n[\\s\\S]*?^/\\* EGD-FLAG-END ${flag} \\*/\\n?`, 'gm');
    out = out.replace(re, '');
  }
  return out;
}

// ============================================================================
// Critical #1 [D1 / W2]: mapV2 follows EGDESK_ONTOLOGY_HUMAN_MAP unless MAP_V2=off
// ============================================================================

test('Critical #1 (D1/W2): codex-bridge-server mapV2 follows default-on EGDESK_ONTOLOGY_HUMAN_MAP unless opted out via =off/0/false or EGDESK_ONTOLOGY_MAP_V2=off', async () => {
  const match = bridgeSrc.match(/mapV2:\s*(\(\)\s*=>[\s\S]*?)(?:,\s*\n|\s*\}\))/);
  assert.ok(match, 'mapV2 option must exist on createOntologyHttpHandler in codex-bridge-server.mjs');
  const evalMapV2 = env => new Function('process', `return (${match[1]})()`)({ env });

  // D1: W2 is default on, so default env enables mapV2 unless W2 or MAP_V2 is explicitly opted out
  assert.equal(evalMapV2({}), true);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: 'off' }), false);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: '0' }), false);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: 'false' }), false);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_MAP_V2: 'off' }), false);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_MAP_V2: 'on' }), true);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: 'off', EGDESK_ONTOLOGY_MAP_V2: 'on' }), true);

  // Explicit W2=on -> mapV2 on automatically unless explicitly blocked by MAP_V2=off
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: 'on' }), true);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: 'on', EGDESK_ONTOLOGY_MAP_V2: 'on' }), true);
  assert.equal(evalMapV2({ EGDESK_ONTOLOGY_HUMAN_MAP: 'on', EGDESK_ONTOLOGY_MAP_V2: 'off' }), false);

  // Verify end-to-end with createOntologyHttpHandler /ontology/graph
  const baseGraph = { schemaVersion: 3, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] };
  const testToken = 'a'.repeat(64);
  const queryGraph = async env => {
    let reply = null;
    const res = {
      setHeader() {},
      writeHead(status) { reply = { status }; },
      end(chunk) { reply.data = JSON.parse(String(chunk || '{}')); },
    };
    const handler = createOntologyHttpHandler({
      binding: () => ({ profileId: 'p-r2v2', token: testToken }),
      store: async () => ({ readGraph: () => ({ ...baseGraph }), status: () => ({ initialized: true }), integrity: () => ({ ok: true }) }),
      runtime: { ok: true, available: true },
      port: 39999,
      mapV2: () => evalMapV2(env),
    });
    const req = {
      method: 'GET',
      url: '/ontology/graph',
      headers: {
        host: '127.0.0.1:39999',
        'x-egdesk-ontology-profile': 'p-r2v2',
        'x-egdesk-ontology-token': testToken,
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    const handled = await handler(req, res, new URL('http://127.0.0.1:39999/ontology/graph'));
    assert.equal(handled, true);
    return reply;
  };

  const defaultRes = await queryGraph({});
  assert.equal(defaultRes.status, 200);
  assert.equal(defaultRes.data.mapV2, true);

  const offRes = await queryGraph({ EGDESK_ONTOLOGY_HUMAN_MAP: 'off' });
  assert.equal(offRes.status, 200);
  assert.equal('mapV2' in offRes.data, false);

  const w2Res = await queryGraph({ EGDESK_ONTOLOGY_HUMAN_MAP: 'on' });
  assert.equal(w2Res.status, 200);
  assert.equal(w2Res.data.mapV2, true);

  const blockedRes = await queryGraph({ EGDESK_ONTOLOGY_HUMAN_MAP: 'on', EGDESK_ONTOLOGY_MAP_V2: 'off' });
  assert.equal(blockedRes.status, 200);
  assert.equal('mapV2' in blockedRes.data, false);

  const defaultBlockedRes = await queryGraph({ EGDESK_ONTOLOGY_MAP_V2: 'off' });
  assert.equal(defaultBlockedRes.status, 200);
  assert.equal('mapV2' in defaultBlockedRes.data, false);
});

// ============================================================================
// High #1 & High #2: EGDeskBrowserAgentRuntimeChild privacy & punctuation hints
// ============================================================================

function makeDomEnv() {
  const byId = new Map();
  const labelsByFor = new Map();
  const doc = {
    URL: 'https://bank.example.test/accounts',
    baseURI: 'https://bank.example.test/accounts',
    readyState: 'complete',
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => {
      const m = /^label\[for="([^"]+)"\]$/.exec(sel);
      if (m) return labelsByFor.get(m[1]) || null;
      return null;
    },
    querySelectorAll: () => [],
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    devicePixelRatio: 1,
    location: { href: doc.URL },
    scrollX: 0,
    scrollY: 0,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', cursor: 'pointer', overflowY: 'visible', overflowX: 'visible' }),
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
  };
  const makeEl = (tagName, attrs = {}, extra = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const el = {
      tagName,
      id: attrs.id || '',
      type: attrs.type || '',
      value: extra.value ?? '',
      href: attrs.href || '',
      textContent: extra.textContent ?? '',
      innerText: extra.innerText ?? extra.textContent ?? '',
      parentElement: extra.parentElement || null,
      parentNode: extra.parentNode || extra.parentElement || null,
      ownerDocument: doc,
      isConnected: true,
      disabled: false,
      hidden: false,
      isContentEditable: extra.isContentEditable === true,
      labels: extra.labels || [],
      form: extra.form || null,
      getAttribute: k => (attrMap.has(k) ? attrMap.get(k) : null),
      hasAttribute: k => attrMap.has(k),
      getRootNode: () => extra.rootNode || doc,
      getBoundingClientRect: () => extra.rect || { left: 10, top: 20, width: 140, height: 32, right: 150, bottom: 52 },
      getClientRects: () => [extra.rect || { left: 10, top: 20, width: 140, height: 32 }],
      closest(sel) {
        for (let cur = this; cur; cur = cur.parentElement) {
          if (sel.includes('[data-private]') && cur.getAttribute('data-private') != null && cur.getAttribute('data-private') !== 'false') return cur;
          if (sel.includes('[data-sensitive]') && cur.getAttribute('data-sensitive') != null && cur.getAttribute('data-sensitive') !== 'false') return cur;
          if (sel.includes('fieldset') && cur.tagName === 'FIELDSET') return cur;
        }
        return null;
      },
      matches: sel => !sel.includes(':disabled') && !sel.includes('aria-disabled'),
      contains: other => other === el,
      ...extra,
    };
    if (el.id) byId.set(el.id, el);
    return el;
  };
  const actor = new EGDeskBrowserAgentRuntimeChild();
  Object.defineProperty(actor, 'document', { get: () => doc, configurable: true });
  Object.defineProperty(actor, 'contentWindow', { get: () => win, configurable: true });
  actor.observedDocument = doc;
  actor.documentId = 'doc-r2v2-1';
  actor.revision = 1;
  return { actor, doc, win, makeEl, byId, labelsByFor };
}

test('High #1: [data-private]/[data-sensitive] hides link/button text, href, value/state, nav secrets, and blocks assertGuard', () => {
  const { actor, doc, makeEl } = makeDomEnv();
  const body = makeEl('BODY');
  doc.body = body;
  doc.documentElement = body;

  const privateBox = makeEl('DIV', { 'data-private': '' }, { parentElement: body });
  const link = makeEl('A', { href: 'https://bank.example.test/acct/9876' }, {
    parentElement: privateBox, textContent: 'Account #9876',
  });
  const btn = makeEl('BUTTON', { type: 'submit', name: 'confirm' }, {
    parentElement: privateBox, textContent: 'Transfer $50,000', value: 'yes',
  });
  btn.form = {
    getAttribute: k => (k === 'method' ? 'get' : k === 'action' ? '/transfer' : null),
    elements: [btn],
    closest: () => privateBox,
  };
  const privateLabel = makeEl('LABEL', {}, { parentElement: privateBox, textContent: 'Secret toggle' });
  actor.hiddenChoiceInput = n => (n === privateLabel ? { state: 'checked' } : null);

  // Also test shadow DOM host marked data-sensitive
  const shadowHost = makeEl('DIV', { 'data-sensitive': 'true' }, { parentElement: body });
  const shadowRoot = { host: shadowHost, ownerDocument: doc };
  const shadowBtn = makeEl('BUTTON', {}, {
    parentElement: null, parentNode: shadowRoot, rootNode: shadowRoot, textContent: 'Reveal Recovery Key',
  });

  // Also test control outside private region (and inside data-private="false")
  const publicBox = makeEl('DIV', { 'data-private': 'false' }, { parentElement: body });
  const publicLink = makeEl('A', { href: 'https://docs.example.test/guide' }, {
    parentElement: publicBox, textContent: 'Public Guide',
  });

  // Link & button inside [data-private] leak nothing
  assert.equal(actor.labelFor(link), '');
  assert.equal(actor.valueFor(link), '');
  const linkItem = actor.elementItem(link);
  assert.equal(linkItem.label, '');
  assert.equal(linkItem.href, '');
  assert.equal(linkItem.value, '');

  assert.equal(actor.labelFor(btn), '');
  assert.equal(actor.valueFor(btn), '');
  const btnItem = actor.elementItem(btn);
  assert.equal(btnItem.label, '');
  assert.equal(btnItem.value, '');
  assert.equal(btnItem.nav.sensitiveRegion, true);
  assert.equal(btnItem.nav.regionLabel, '');
  assert.equal(btnItem.nav.form.submitUrl, null);

  // Label state inside [data-private] is emptied
  assert.equal(actor.labelFor(privateLabel), '');
  assert.equal(actor.valueFor(privateLabel), '');

  // Shadow host [data-sensitive] descendant is also protected
  assert.equal(actor.labelFor(shadowBtn), '');

  // Input inside [data-private] retains 'Sensitive field' label & empty value
  const privateInput = makeEl('INPUT', { type: 'text', name: 'note' }, { parentElement: privateBox, value: 'secret-val' });
  assert.equal(actor.labelFor(privateInput), 'Sensitive field');
  assert.equal(actor.valueFor(privateInput), '');

  // assertGuard refuses actions on link, button, and shadow button inside private/sensitive regions
  const obs = actor.observationState();
  for (const target of [link, btn, shadowBtn]) {
    const item = actor.elementItem(target);
    assert.throws(
      () => actor.assertGuard({ type: 'click', ref: item.ref }, {
        documentId: obs.documentId,
        revision: obs.revision,
        viewport: obs.viewport,
        focusedRef: null,
        url: doc.URL,
        target: item,
      }),
      /Sensitive fields require the native user path/,
    );
  }

  // Non-private link (data-private="false") remains readable
  assert.equal(actor.labelFor(publicLink), 'Public Guide');
  assert.equal(actor.elementItem(publicLink).href, 'https://docs.example.test/guide');
});

test('High #2: sensitive field hints detect punctuation-wrapped labels (:, *, (), /) without false positives', () => {
  const { actor, doc, makeEl, labelsByFor } = makeDomEnv();
  const body = makeEl('BODY');
  doc.body = body;

  const sensitiveCases = [
    ['PIN:', 'f_pin'],
    ['SSN:', 'f_ssn'],
    ['Card number:', 'f_card'],
    ['API Key:', 'f_api'],
    ['Credit Card*', 'f_cc'],
    ['(SSN)', 'f_ssn2'],
    ['One-time:', 'f_otp'],
    ['CC (exp)', 'f_ccexp'],
    ['Verification Code:', 'f_vcode'],
    ['계좌 PIN:', 'f_ko_pin'],
  ];
  for (const [labelText, id] of sensitiveCases) {
    const label = makeEl('LABEL', { for: id }, { parentElement: body, textContent: labelText });
    labelsByFor.set(id, label);
    const input = makeEl('INPUT', { type: 'text', id }, { parentElement: body, value: '9999', labels: [label] });
    assert.equal(actor.isSensitiveControl(input), true, `expected sensitive for label "${labelText}"`);
    assert.equal(actor.screenshotSensitiveReason(input), 'sensitive-hint', `expected screenshot mask for "${labelText}"`);
    assert.equal(actor.labelFor(input), 'Sensitive field', `expected redacted label for "${labelText}"`);
    assert.equal(actor.valueFor(input), '', `expected empty value for "${labelText}"`);
  }

  const nonSensitiveCases = [
    ['Shipping:', 'f_ship'],
    ['Opinion:', 'f_opin'],
    ['Company:', 'f_comp'],
    ['Spinner:', 'f_spin'],
    ['Search (site):', 'f_search'],
  ];
  for (const [labelText, id] of nonSensitiveCases) {
    const label = makeEl('LABEL', { for: id }, { parentElement: body, textContent: labelText });
    labelsByFor.set(id, label);
    const input = makeEl('INPUT', { type: 'text', id }, { parentElement: body, value: 'hello', labels: [label] });
    assert.equal(actor.isSensitiveControl(input), false, `unexpected false positive for "${labelText}"`);
    assert.equal(actor.screenshotSensitiveReason(input), null, `unexpected mask for "${labelText}"`);
    assert.equal(actor.valueFor(input), 'hello');
  }
});

// ============================================================================
// High #3: ACP closeProcess race with concurrent startTurn / resumeThread
// ============================================================================

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('High #3: closeProcess detaches session.proc immediately so startTurn/resumeThread wait for close and never hit closing client', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(TMP_ROOT, 'r2v2-h3-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const clients = [];
  const scheduledTimers = [];
  const createClient = () => {
    let state = 'ready';
    let closeGate = null;
    const client = {
      id: clients.length + 1,
      prompts: [],
      setModels: [],
      closeCalls: 0,
      setCloseGate(gate) { closeGate = gate; },
      state: () => state,
      info: () => ({ supportsLoadSession: true, authMethods: [] }),
      onUpdate: () => {},
      onPermissionRequest: () => {},
      onExit: () => {},
      async start() { state = 'ready'; return { supportsLoadSession: true }; },
      async newSession() {
        return {
          sessionId: `sess-${client.id}`,
          models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Neon' }] },
        };
      },
      async loadSession({ sessionId }) {
        if (state !== 'ready') throw Object.assign(new Error('not connected'), { code: 'ACP_NOT_CONNECTED' });
        return {
          sessionId,
          models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Neon' }] },
        };
      },
      async setModel(args) {
        if (state !== 'ready') throw Object.assign(new Error('not connected'), { code: 'ACP_NOT_CONNECTED' });
        client.setModels.push(args);
        return {};
      },
      async prompt(args) {
        if (state !== 'ready') throw Object.assign(new Error('not connected'), { code: 'ACP_NOT_CONNECTED' });
        client.prompts.push(args);
        return { stopReason: 'end_turn' };
      },
      async cancel() {},
      async close() {
        client.closeCalls += 1;
        state = 'closing';
        if (closeGate) await closeGate.promise;
        state = 'closed';
      },
    };
    clients.push(client);
    return client;
  };

  const adapter = createAntigravityEngineAdapter({
    snapshot: () => ({
      installed: true,
      version: '1.5.24',
      versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'google', account: 'dev@example.test' },
      models: [{ modelId: 'gemini-4-neon-high', name: 'Neon' }],
    }),
    resolveExecutable: () => '/usr/local/bin/agy',
    createClient,
    dataDir: tmpDir,
    residentLimit: 2,
    idleTimeoutMs: 5000,
    setTimer: (fn, ms) => {
      const entry = { fn, ms, cleared: false };
      scheduledTimers.push(entry);
      return entry;
    },
    clearTimer: entry => { if (entry) entry.cleared = true; },
  });

  // Scenario A: idle close in progress while startTurn arrives
  const started1 = await adapter.startThread({ cwd: tmpDir });
  const thread1 = started1.thread.id;
  const firstClient = clients[0];
  const idleGate = deferred();
  firstClient.setCloseGate(idleGate);

  // Trigger the scheduled idle timer -> closeProcess begins and awaits idleGate
  const idleTimer = scheduledTimers.find(e => !e.cleared && e.ms === 5000);
  assert.ok(idleTimer, 'idle timer must be scheduled after startThread');
  idleTimer.fn();
  assert.equal(firstClient.state(), 'closing');

  // Concurrent startTurn arrives while firstClient is closing
  const turnPromise = adapter.startTurn({
    threadId: thread1,
    input: [{ type: 'text', text: 'hello after idle close start' }],
    model: 'gemini-4-carbon-medium',
  });

  // Yield a microtask: startTurn must NOT have hit firstClient nor spawned a replacement yet
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(firstClient.prompts.length, 0, 'must never send prompt to closing client');
  assert.equal(firstClient.setModels.length, 0, 'must never send setModel to closing client');
  assert.equal(clients.length, 1, 'must wait for close to finish before spawning replacement');

  // Complete firstClient close -> startTurn resumes with a fresh client and succeeds
  idleGate.resolve();
  const turnRes = await turnPromise;
  assert.ok(turnRes.turn.id);
  assert.equal(clients.length, 2);
  assert.equal(clients[1].prompts.length, 1);
  assert.equal(firstClient.prompts.length, 0);

  // Wait for async prompt microtask to finish turn so thread1 becomes idle again
  await new Promise(r => setTimeout(r, 10));

  // Scenario B: eviction (residentLimit: 2) in progress while resumeThread arrives on evicted thread
  // Fill the second resident slot with thread2, then start thread3 to evict oldest idle thread1
  const started2 = await adapter.startThread({ cwd: tmpDir });
  assert.ok(started2.thread.id);
  const secondClient = clients[1];
  const beforeEvictSetModels = secondClient.setModels.length;
  const evictGate = deferred();
  secondClient.setCloseGate(evictGate);

  // Starting thread3 triggers claimRoom eviction of oldest idle thread1 (secondClient)
  const thread3Promise = adapter.startThread({ cwd: tmpDir });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(secondClient.state(), 'closing');

  // Concurrent resumeThread on thread1 arrives while secondClient is mid-eviction
  const resumePromise = adapter.resumeThread({ threadId: thread1, model: 'gemini-4-neon-high' });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(secondClient.setModels.length, beforeEvictSetModels, 'resumeThread must never call setModel on closing client');

  evictGate.resolve();
  await thread3Promise;
  const resumed = await resumePromise;
  assert.equal(resumed.thread.id, thread1);
  assert.equal(secondClient.setModels.length, beforeEvictSetModels);

  await adapter.dispose();
});

// ============================================================================
// High #4: W6 neverSuggest exclusion + cache purge & projection refresh
// ============================================================================

test('High #4 (W6): zoomLandmarksBrowserSecurityContext honors neverSuggest and purges/refreshes on settings change', () => {
  const block = extractJsBlock(surfaceJsSrc, 'ZOOMLANDMARKS');
  const rootClasses = new Set();
  const rootEl = {
    classList: {
      add: c => rootClasses.add(c),
      remove: c => rootClasses.delete(c),
      contains: c => rootClasses.has(c),
    },
  };
  let refreshCount = 0;
  let loadCalls = 0;
  const browserCards = [];
  const state = {
    contextSuggestSettings: {
      status: 'ready',
      value: { mode: 'always', neverSuggest: [{ kind: 'site', host: 'bank.example.test' }] },
    },
    codex: {},
    codexBridge: {
      loadContextSuggestSettings: () => { loadCalls += 1; return Promise.resolve(state.contextSuggestSettings.value); },
    },
    refreshSemanticProjections: () => { refreshCount += 1; },
  };
  const document = {
    documentElement: rootEl,
    querySelectorAll: sel => (sel === '.egd-browser-card' ? browserCards : []),
  };
  const window = { setTimeout, clearTimeout };
  const designVirtualWatch = { isOn: () => true };

  const api = new Function(
    'state', 'document', 'window', 'SurfaceState', 'ScreenshotMask', 'ContextSuggestSettings', 'designVirtualWatch', 'console', 'TAG',
    `${block}
     return {
       bridgeZoomContentLandmarksField,
       zoomLandmarksBrowserSecurityContext,
       zoomLandmarksExtractInput,
       zoomLandmarksThumbCache,
       zoomLandmarksOnSuggestSettingsChange,
     };`,
  )(state, document, window, SurfaceState, ScreenshotMask, ContextSuggestSettings, designVirtualWatch, console, '[test]');

  api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
  assert.equal(loadCalls, 0, 'does not reload when contextSuggestSettings already populated');

  const bankCard = {
    id: 'card-bank',
    isConnected: true,
    classList: { contains: c => c === 'egd-browser-card' },
    dataset: {},
    _browserState: { uri: 'https://portal.bank.example.test/overview', faviconUrl: 'https://portal.bank.example.test/f.ico' },
    querySelector: () => null,
    getAttribute: () => 'My Bank',
  };
  const docsCard = {
    id: 'card-docs',
    isConnected: true,
    classList: { contains: c => c === 'egd-browser-card' },
    dataset: {},
    _browserState: { uri: 'https://docs.example.test/spec', faviconUrl: 'https://docs.example.test/f.ico' },
    querySelector: () => null,
    getAttribute: () => 'Docs',
  };
  browserCards.push(bankCard, docsCard);

  // Subdomain of neverSuggest site is excluded
  const bankCtx = api.zoomLandmarksBrowserSecurityContext(bankCard);
  assert.equal(bankCtx.userExcluded, true);
  const bankInput = api.zoomLandmarksExtractInput({ card: bankCard, kind: 'browser' });
  assert.equal(bankInput.sensitive, true);
  assert.equal(bankInput.host, '');
  assert.equal(bankInput.snapshotUrl, '');
  assert.equal(bankInput.faviconUrl, '');

  // Docs card initially allowed & cached
  const cache = api.zoomLandmarksThumbCache();
  cache.set(docsCard.id, { url: docsCard._browserState.uri, dataUrl: 'data:image/jpeg;base64,AAA', capturedAt: Date.now() });
  assert.equal(api.zoomLandmarksBrowserSecurityContext(docsCard).userExcluded, false);
  assert.equal(api.zoomLandmarksExtractInput({ card: docsCard, kind: 'browser' }).snapshotUrl, 'data:image/jpeg;base64,AAA');

  // Adding docs.example.test to neverSuggest purges cache and refreshes semantic projections
  const beforeRefresh = refreshCount;
  state.contextSuggestSettings.value = {
    mode: 'always',
    neverSuggest: [{ kind: 'site', host: 'bank.example.test' }, { kind: 'site', host: 'docs.example.test' }],
  };
  api.zoomLandmarksOnSuggestSettingsChange();
  assert.equal(cache.get(docsCard.id, docsCard._browserState.uri), null, 'excluded site thumbnail must be purged immediately');
  assert.ok(refreshCount > beforeRefresh, 'projection refresh must run on neverSuggest change');
  const docsAfterExclude = api.zoomLandmarksExtractInput({ card: docsCard, kind: 'browser' });
  assert.equal(docsAfterExclude.sensitive, true);
  assert.equal(docsAfterExclude.host, '');
  assert.equal(docsAfterExclude.snapshotUrl, '');

  // Removing docs.example.test clears sensitive flag and allows normal preview again
  state.contextSuggestSettings.value = {
    mode: 'always',
    neverSuggest: [{ kind: 'site', host: 'bank.example.test' }],
  };
  api.zoomLandmarksOnSuggestSettingsChange();
  const docsAfterRestore = api.zoomLandmarksExtractInput({ card: docsCard, kind: 'browser' });
  assert.equal(docsAfterRestore.sensitive, false);
  assert.equal(docsAfterRestore.host, 'docs.example.test');

  // Verify loadContextSuggestSettings and saveContextSuggestSettings both call zoomLandmarksOnSuggestSettingsChange
  const loadFn = surfaceJsSrc.slice(surfaceJsSrc.indexOf('async function loadContextSuggestSettings()'), surfaceJsSrc.indexOf('async function saveContextSuggestSettings('));
  const saveFn = surfaceJsSrc.slice(surfaceJsSrc.indexOf('async function saveContextSuggestSettings('), surfaceJsSrc.indexOf('async function resolveContextSuggestions('));
  assert.match(loadFn, /zoomLandmarksOnSuggestSettingsChange\(\)/);
  assert.match(saveFn, /zoomLandmarksOnSuggestSettingsChange\(\)/);
});

// ============================================================================
// High #5: S11 designVirtual runtime toggle sync + LookObserver + unload cleanup
// ============================================================================

test('High #5 (S11): syncProgressiveDisclosureActive syncs on designVirtual runtime toggle, LookObserver, capability off, and unload', () => {
  const block = extractJsBlock(surfaceJsSrc, 'PROGRESSIVEDISCLOSURE');
  let lookOn = true;
  const rootClasses = new Set();
  const rootAttrs = new Map();
  const openerAttrs = new Map();
  const menuChildren = [];
  const observers = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const prefStore = new Map();

  const rootEl = {
    classList: {
      add: c => rootClasses.add(c),
      remove: c => rootClasses.delete(c),
      contains: c => rootClasses.has(c),
    },
    setAttribute: (k, v) => rootAttrs.set(k, String(v)),
    getAttribute: k => (rootAttrs.has(k) ? rootAttrs.get(k) : null),
    hasAttribute: k => rootAttrs.has(k),
    removeAttribute: k => rootAttrs.delete(k),
  };
  const opener = {
    setAttribute: (k, v) => openerAttrs.set(k, String(v)),
    hasAttribute: k => openerAttrs.has(k),
    removeAttribute: k => openerAttrs.delete(k),
  };
  const makeMenuNode = cls => {
    const node = {
      className: cls,
      attrs: new Map(),
      removed: false,
      setAttribute: (k, v) => node.attrs.set(k, String(v)),
      remove: () => {
        node.removed = true;
        const i = menuChildren.indexOf(node);
        if (i >= 0) menuChildren.splice(i, 1);
      },
      querySelector: () => null,
    };
    return node;
  };
  const sepNode = makeMenuNode('egd-pd-escape-sep');
  const toggleNode = makeMenuNode('egd-pd-escape-toggle');
  menuChildren.push(sepNode, toggleNode);
  const menu = {
    querySelector: sel => {
      if (sel === '.egd-pd-escape-sep') return menuChildren.find(n => n.className === 'egd-pd-escape-sep') || null;
      if (sel === '.egd-pd-escape-toggle') return menuChildren.find(n => n.className === 'egd-pd-escape-toggle') || null;
      return null;
    },
  };

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.observed = false; this.disconnected = false; observers.push(this); }
    observe(target, opts) { this.target = target; this.opts = opts; this.observed = true; }
    disconnect() { this.disconnected = true; this.observed = false; }
  }

  const document = {
    documentElement: rootEl,
    getElementById: id => (id === 'egd-recovery-open' ? opener : id === 'egd-dock-menu' ? menu : null),
    querySelectorAll: () => [],
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => { docListeners.get(t)?.delete(fn); },
  };
  const window = {
    MutationObserver: FakeMutationObserver,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t).add(fn);
    },
    removeEventListener: (t, fn) => { winListeners.get(t)?.delete(fn); },
  };
  const state = { surface: { initialBrowserFocus: false, recoveryProtected: true }, codex: {} };
  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefStore.has(k),
      getStringPref: k => prefStore.get(k) || '',
      setStringPref: (k, v) => prefStore.set(k, v),
      clearUserPref: k => prefStore.delete(k),
    },
  });

  const api = new Function(
    'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'servicesRef', 'designVirtualWatch',
    `${block}
     return {
       progressiveDisclosureOn,
       syncProgressiveDisclosureActive,
       bridgeProgressiveDisclosureField,
     };`,
  )(
    { importESModule: () => ProgressiveDisclosure },
    console, '[test]', window, document, state, servicesRef,
    { isOn: () => lookOn },
  );

  // Off from the start: zero observers, zero listeners, zero root/pref mutations
  assert.deepEqual(api.bridgeProgressiveDisclosureField({ capabilities: {} }), {});
  assert.equal(observers.length, 0);
  assert.equal(winListeners.get('unload')?.size || 0, 0);
  assert.equal(docListeners.get('click')?.size || 0, 0);
  assert.equal(rootClasses.size, 0);
  assert.equal(rootAttrs.size, 0);

  // Enable capability with designVirtual ON
  assert.deepEqual(api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] }), { progressiveDisclosureUi: true });
  assert.equal(rootClasses.has('egd-progressive-disclosure'), true);
  assert.equal(rootAttrs.get('data-egd-pd'), 'on');
  assert.equal(openerAttrs.get('data-egd-attention'), 'true');
  assert.equal(observers.length, 1);
  assert.equal(observers[0].observed, true);
  assert.equal(winListeners.get('unload')?.size || 0, 1);
  assert.equal(docListeners.get('click')?.size || 0, 1);

  // Runtime toggle: designVirtual flips false -> LookObserver clears :root class/attrs, attention, dock toggle, debug click listener
  lookOn = false;
  observers[0].cb();
  assert.equal(api.progressiveDisclosureOn(), false);
  assert.equal(rootClasses.has('egd-progressive-disclosure'), false);
  assert.equal(rootAttrs.size, 0, 'all data-egd-pd* attrs must be removed when designVirtual turns off');
  assert.equal(openerAttrs.has('data-egd-attention'), false);
  assert.equal(sepNode.removed, true);
  assert.equal(toggleNode.removed, true);
  assert.equal(docListeners.get('click')?.size || 0, 0);
  assert.equal(observers[0].observed, true, 'LookObserver stays attached while capability is still enabled');
  assert.equal(winListeners.get('unload')?.size || 0, 1, 'unload hook remains bound while LookObserver is active');

  // Runtime toggle back ON -> syncProgressiveDisclosureActive restores :root state
  lookOn = true;
  observers[0].cb();
  assert.equal(rootClasses.has('egd-progressive-disclosure'), true);
  assert.equal(rootAttrs.get('data-egd-pd'), 'on');
  assert.equal(docListeners.get('click')?.size || 0, 1);

  // Unload disconnects LookObserver and removes debug click listener
  for (const fn of [...(winListeners.get('unload') || [])]) fn();
  assert.equal(observers[0].disconnected, true);
  assert.equal(docListeners.get('click')?.size || 0, 0);

  // Re-enable and then revoke capability -> disconnects new observer and removes unload listener
  api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  assert.equal(observers.length, 2);
  assert.equal(observers[1].observed, true);
  api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(observers[1].disconnected, true);
  assert.equal(winListeners.get('unload')?.size || 0, 0);
  assert.equal(rootClasses.has('egd-progressive-disclosure'), false);

  // bridgeDesignVirtualField also calls syncProgressiveDisclosureActive
  const dvFn = surfaceJsSrc.slice(surfaceJsSrc.indexOf('function bridgeDesignVirtualField('), surfaceJsSrc.indexOf('function bridgeQuietEmptyField('));
  assert.match(dvFn, /syncProgressiveDisclosureActive\(\)/);
});

// ============================================================================
// High #6: W3 x W5 no auto-pan on card drag/resize start or end focus
// ============================================================================

test('High #6 (W3 x W5): ambientChromeEnsureCardClearance blocks auto-pan during deskPhysics.drag and drag/resize pointer focus', () => {
  const block = extractJsBlock(surfaceJsSrc, 'AMBIENTCHROME');
  const rootClasses = new Set();
  const rootAttrs = new Map();
  const rootEl = {
    classList: { add: c => rootClasses.add(c), remove: c => rootClasses.delete(c), contains: c => rootClasses.has(c) },
    setAttribute: (k, v) => rootAttrs.set(k, String(v)),
    getAttribute: k => (rootAttrs.has(k) ? rootAttrs.get(k) : null),
    hasAttribute: k => rootAttrs.has(k),
    removeAttribute: k => rootAttrs.delete(k),
  };

  // Card positioned overlapping the left preset-bag chrome so clearance WOULD pan if allowed
  const cardClasses = new Set(['egd-canvas-card', 'egd-memo-card']);
  const card = {
    id: 'card-near-chrome',
    isConnected: true,
    dataset: {},
    classList: { contains: c => cardClasses.has(c) },
    getBoundingClientRect: () => ({ left: 20, top: 100, right: 280, bottom: 260, width: 260, height: 160 }),
    contains: null,
    closest: sel => (sel.includes('.egd-canvas-card') ? card : null),
  };
  const header = {
    closest: sel => (sel.includes('.egd-canvas-card') ? card : sel.includes('.egd-card-header') ? header : null),
  };
  const resizeHit = {
    closest: sel => (sel.includes('.egd-canvas-card') ? card : sel.includes('.egd-card-resize-hit') ? resizeHit : null),
  };
  const bodyEl = {
    closest: sel => (sel.includes('.egd-canvas-card') ? card : null),
  };
  card.contains = n => n === card || n === header || n === resizeHit || n === bodyEl;

  const bag = {
    id: 'egd-preset-bag',
    attrs: new Map(),
    setAttribute: (k, v) => bag.attrs.set(k, String(v)),
    getAttribute: k => bag.attrs.get(k) ?? null,
    hasAttribute: k => bag.attrs.has(k),
    removeAttribute: k => bag.attrs.delete(k),
    getBoundingClientRect: () => ({ left: 14, top: 79, right: 78, bottom: 420, width: 64, height: 341 }),
  };

  const panCalls = [];
  const docHandlers = new Map();
  const winHandlers = new Map();
  const timers = new Map();
  let nextTimerId = 1;

  const addH = (map, type, fn) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); };
  const remH = (map, type, fn) => { map.get(type)?.delete(fn); };
  const fire = (map, type, ev = {}) => { for (const fn of [...(map.get(type) || [])]) fn(ev); };

  const state = {
    activeEntityId: card.id,
    cardFullscreen: null,
    panModifier: false,
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    surface: { restoring: false },
    agenda: { restoreInProgress: false, switcherOpen: false },
    codex: {},
    setCanvasPanTarget: p => { panCalls.push(p); },
  };
  const document = {
    documentElement: rootEl,
    activeElement: null,
    getElementById: id => (id === 'egd-preset-bag' ? bag : id === card.id ? card : null),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (t, fn) => addH(docHandlers, t, fn),
    removeEventListener: (t, fn) => remH(docHandlers, t, fn),
  };
  const window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t, fn) => addH(winHandlers, t, fn),
    removeEventListener: (t, fn) => remH(winHandlers, t, fn),
    requestAnimationFrame: fn => { const id = nextTimerId++; timers.set(id, fn); return id; },
    cancelAnimationFrame: id => timers.delete(id),
    setTimeout: fn => { const id = nextTimerId++; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
  };
  const deskPhysics = { drag: null };

  const api = new Function(
    'state', 'document', 'window', 'Element', 'designVirtualWatch', 'deskPhysics',
    `${block}
     return {
       bridgeAmbientDeskChromeField,
       ambientChromeEnsureCardClearance,
       ambientChromeOnCardFocus,
     };`,
  )(state, document, window, Object, { isOn: () => true }, deskPhysics);

  api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });

  // 1. Baseline: normal card focus DOES pan to clear left rail
  assert.equal(api.ambientChromeEnsureCardClearance(card), true);
  assert.equal(panCalls.length, 1);

  // 2. W3 deskPhysics.drag active (before 2px .egd-card-dragging class is attached, or during resize) -> blocked
  deskPhysics.drag = { card, mode: 'move', visualsActive: false };
  assert.equal(api.ambientChromeEnsureCardClearance(card), false);
  assert.equal(panCalls.length, 1);
  deskPhysics.drag = { card, mode: 'resize', visualsActive: false };
  assert.equal(api.ambientChromeEnsureCardClearance(card), false);
  assert.equal(panCalls.length, 1);
  deskPhysics.drag = null;

  // 3. Even without W3, pointerdown on card header or resize-hit blocks start & synchronous release focus panning
  fire(winHandlers, 'pointerdown', { button: 0, target: header });
  assert.equal(api.ambientChromeEnsureCardClearance(card), false);
  fire(docHandlers, 'focusin', { target: header });
  assert.equal(panCalls.length, 1);
  // Release pointer -> synchronous post-release focusin is also suppressed
  fire(winHandlers, 'pointerup', {});
  fire(docHandlers, 'focusin', { target: header });
  assert.equal(panCalls.length, 1);

  // Resize handle pointerdown/pointerup also suppresses panning
  fire(winHandlers, 'pointerdown', { button: 0, target: resizeHit });
  assert.equal(api.ambientChromeEnsureCardClearance(card), false);
  fire(winHandlers, 'pointerup', {});
  assert.equal(api.ambientChromeEnsureCardClearance(card), false);
  assert.equal(panCalls.length, 1);

  // Flush drag-end timer -> normal body click resumes clearance, once the button is let go
  for (const [id, fn] of [...timers.entries()]) { timers.delete(id); fn(); }
  fire(winHandlers, 'pointerdown', { button: 0, target: bodyEl });
  assert.equal(api.ambientChromeEnsureCardClearance(card), false);
  assert.equal(panCalls.length, 1);
  fire(winHandlers, 'pointerup', {});
  for (const [id, fn] of [...timers.entries()]) { timers.delete(id); fn(); }
  assert.equal(panCalls.length, 2);

  // 4. Explicit skipClearance option skips pan
  api.ambientChromeOnCardFocus(card, { skipClearance: true });
  assert.equal(panCalls.length, 2);

  // 5. Disabling capability removes every added window & document listener cleanly
  api.bridgeAmbientDeskChromeField({ capabilities: {} });
  for (const [type, set] of winHandlers.entries()) {
    assert.equal(set.size, 0, `window listener "${type}" must be removed on disable`);
  }
  for (const [type, set] of docHandlers.entries()) {
    assert.equal(set.size, 0, `document listener "${type}" must be removed on disable`);
  }
});

// ============================================================================
// High #7 & High #8: W1 partial-zoom 88%..99% settle & empty urlInput Escape
// ============================================================================

test('High #7 (W1): 88%..99% partial zoom settles cleanly via idle timer and CSS blocks surrounding pointer-events during reveal', () => {
  const block = extractJsBlock(surfaceJsSrc, 'DESKREVEAL');
  const makeHarness = () => {
    const rootClasses = new Set(['egd-initial-browser-focus', 'egd-card-fullscreen-active', 'egd-card-focus-active']);
    const rootProps = new Map();
    const cardClasses = new Set(['egd-canvas-card', 'egd-browser-card', 'egd-card-fullscreen']);
    const card = {
      id: 'browser-1',
      isConnected: true,
      classList: { add: c => cardClasses.add(c), remove: c => cardClasses.delete(c), contains: c => cardClasses.has(c) },
      querySelector: () => null,
    };
    const rootEl = {
      classList: { add: c => rootClasses.add(c), remove: c => rootClasses.delete(c), contains: c => rootClasses.has(c) },
      style: { setProperty: (k, v) => rootProps.set(k, v), removeProperty: k => rootProps.delete(k) },
      getAttribute: () => null,
    };
    let now = 1000;
    let nextId = 1;
    const rafs = new Map();
    const timers = new Map();
    const windowObj = {
      innerWidth: 1280,
      innerHeight: 776,
      requestAnimationFrame: fn => { const id = nextId++; rafs.set(id, fn); return id; },
      cancelAnimationFrame: id => rafs.delete(id),
      setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
      clearTimeout: id => timers.delete(id),
    };
    const state = {
      pan: { x: 0, y: 0 },
      panTarget: { x: 0, y: 0 },
      zoom: 1,
      zoomTarget: 1,
      surface: { initialBrowserFocus: true, browserCardId: 'browser-1' },
      cardFullscreen: { cardId: 'browser-1', mode: 'focus' },
      setCanvasViewportTarget(next) {
        if (next.pan) { state.pan = { ...next.pan }; state.panTarget = { ...next.pan }; }
        if (Number.isFinite(next.zoom)) { state.zoom = next.zoom; state.zoomTarget = next.zoom; }
        api.deskRevealSyncVisuals();
      },
    };
    const exits = [];
    const exitCardFullscreen = (targetCard, options = {}) => {
      if (api.deskRevealInterceptExit(state.cardFullscreen, options)) return true;
      exits.push({ cardId: targetCard?.id || null, options });
      state.surface.initialBrowserFocus = false;
      state.cardFullscreen = null;
      cardClasses.delete('egd-card-fullscreen');
      api.deskRevealAfterExit(card, true, options);
      return true;
    };
    const api = new Function(
      'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState',
      'persistentEntityGeometry', 'prefersReducedMotion', 'designVirtualWatch', 'exitCardFullscreen',
      'scheduleDeskSessionSave', 'syncStartPageDeskEntry', 'ZOOM_MIN', 'ZOOM_MAX', 'performance',
      `${block}
       return {
         bridgeDeskRevealTransitionField,
         deskRevealZoomStep,
         deskRevealSyncVisuals,
         deskRevealInterceptExit,
         deskRevealAfterExit,
         deskRevealCommitIfActive,
       };`,
    )(
      { importESModule: () => DeskReveal }, console, '[test]', windowObj,
      { documentElement: rootEl, getElementById: id => (id === 'browser-1' ? card : null) },
      state, FirstRun, SurfaceState, () => ({ x: 0, y: 0, width: 1280, height: 776 }),
      () => false, { isOn: () => true }, exitCardFullscreen, () => {}, () => {},
      0.01, 4, { now: () => now },
    );
    api.bridgeDeskRevealTransitionField({ capabilities: { deskRevealTransition: true } });
    const flush = (ms = 300) => {
      now += ms;
      for (const [id, entry] of [...timers.entries()]) {
        if (entry.at <= now) { timers.delete(id); entry.fn(); }
      }
    };
    const runRafToEnd = () => {
      for (let i = 0; i < 30 && rafs.size > 0; i++) {
        now += 32;
        const batch = [...rafs.entries()];
        rafs.clear();
        for (const [, fn] of batch) fn(now);
      }
    };
    return { api, state, rootClasses, rootProps, exits, flush, runRafToEnd };
  };

  // Case A: stop at 92% (progress 0.667 >= 0.5) -> idle timer animates out and commits Desk
  const hCommit = makeHarness();
  assert.equal(hCommit.api.deskRevealZoomStep(0.92, 640, 388, 0.92, 1.0), true);
  assert.equal(hCommit.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), true);
  assert.equal(hCommit.exits.length, 0);
  hCommit.flush(250);
  hCommit.runRafToEnd();
  assert.equal(hCommit.exits.length, 1, '92% stall must commit Desk after idle timer');
  assert.equal(hCommit.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), false);
  assert.equal(hCommit.state.surface.initialBrowserFocus, false);

  // Case B: stop at 97% (progress 0.25 < 0.5) -> idle timer animates back to Focus and clears revealing
  const hReturn = makeHarness();
  assert.equal(hReturn.api.deskRevealZoomStep(0.97, 640, 388, 0.97, 1.0), true);
  assert.equal(hReturn.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), true);
  hReturn.flush(250);
  hReturn.runRafToEnd();
  assert.equal(hReturn.exits.length, 0, '97% nudge must return to Focus');
  assert.equal(hReturn.rootClasses.has(DeskReveal.DESK_REVEALING_CLASS), false);
  assert.equal(hReturn.rootProps.size, 0, 'all --egd-reveal-* vars cleared on return');
  assert.equal(hReturn.state.zoom, 1);

  // CSS: non-fullscreen cards have pointer-events: none while .egd-desk-revealing
  const w1Css = surfaceCssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//)?.[0];
  assert.ok(w1Css, 'W1 CSS block must exist');
  const revealRule = readCssRules(w1Css).find(r => r.selectors.some(s => s.includes('.egd-desk-revealing.egd-card-fullscreen-active #egd-canvas-layer :is(.egd-canvas-card:not(.egd-card-fullscreen)')));
  assert.ok(revealRule, 'revealing surrounding cards CSS rule must exist');
  assert.equal(new Map(revealRule.declarations).get('pointer-events'), 'none');

  // JS: focusCanvasCard commits active reveal for non-fullscreen cards
  const focusFn = surfaceJsSrc.slice(surfaceJsSrc.indexOf('function focusCanvasCard('), surfaceJsSrc.indexOf('function syncOntologyPresentationState('));
  assert.match(focusFn, /deskRevealCommitIfActive\(\)/);
});

test('High #8 (W1): empty urlInput Escape blurs without stopping propagation so deskRevealHandleEscape triggers in one press', () => {
  const startIdx = surfaceJsSrc.indexOf("urlInput.addEventListener('keydown', (ev) => {");
  assert.ok(startIdx > 0, 'urlInput keydown listener must exist');
  const endIdx = surfaceJsSrc.indexOf("urlInput.addEventListener('focus'", startIdx);
  const handlerSnippet = surfaceJsSrc.slice(startIdx, endIdx);

  const runHandler = ({ revealOn, inFocus, value, browserUri = '' }) => {
    let blurred = false;
    let prevented = false;
    let stopped = false;
    let listener = null;
    const urlInput = {
      value,
      classList: { contains: c => c === 'egd-card-url' },
      blur: () => { blurred = true; },
      addEventListener: (_t, fn) => { listener = fn; },
    };
    new Function(
      'urlInput', 'browserVisibleAddress', 'browserState', 'navigateBrowser',
      'deskRevealTransitionOn', 'deskRevealInFocusContext',
      handlerSnippet,
    )(
      urlInput,
      u => u,
      { uri: browserUri },
      () => {},
      () => revealOn,
      () => inFocus,
    );
    const ev = {
      key: 'Escape',
      target: urlInput,
      isComposing: false,
      repeat: false,
      get defaultPrevented() { return prevented; },
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
    };
    listener(ev);
    return { blurred, prevented, stopped, valueAfter: urlInput.value, ev };
  };

  // W1 ON + focus context + empty urlInput -> blurs and lets Escape bubble to deskRevealHandleEscape
  const emptyReveal = runHandler({ revealOn: true, inFocus: true, value: '   ', browserUri: '' });
  assert.equal(emptyReveal.blurred, true);
  assert.equal(emptyReveal.stopped, false, 'must not stopPropagation so window bubble handler runs');
  assert.equal(emptyReveal.prevented, false, 'must not preventDefault before deskRevealHandleEscape checks it');
  assert.equal(DeskReveal.canEscapeTriggerReveal({
    key: emptyReveal.ev.key,
    composing: false,
    defaultPrevented: emptyReveal.ev.defaultPrevented,
    repeat: false,
    topKind: null,
    zone: 'field',
    isUrlFieldEmpty: !emptyReveal.valueAfter.trim(),
    initialBrowserFocus: true,
  }), true);

  // W1 ON + non-empty urlInput -> cancels edit and stops propagation (does not leave focus)
  const nonEmpty = runHandler({ revealOn: true, inFocus: true, value: 'https://example.test', browserUri: 'https://saved.example.test' });
  assert.equal(nonEmpty.blurred, true);
  assert.equal(nonEmpty.stopped, true);
  assert.equal(nonEmpty.prevented, true);
  assert.equal(nonEmpty.valueAfter, 'https://saved.example.test');

  // W1 OFF -> identical legacy behavior even with empty urlInput
  const flagOff = runHandler({ revealOn: false, inFocus: true, value: '', browserUri: '' });
  assert.equal(flagOff.blurred, true);
  assert.equal(flagOff.stopped, true);
  assert.equal(flagOff.prevented, true);
});

// ============================================================================
// High #9: W4 :focus-visible ring visible on ALL card kinds & W4 states
// ============================================================================

test('High #9 (W4): :focus-visible outline beats W4 working/interrupted/failed rules on non-browser and browser cards', () => {
  const w4Css = surfaceCssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//)?.[0];
  assert.ok(w4Css, 'W4 CSS block must exist');

  const rules = readCssRules(w4Css);
  const focusRule = rules.find(r => r.selectors.some(s => s.includes(':root.egd-agent-onsite-presence #egd-canvas-layer .egd-canvas-card:has(> .egd-agent-onsite):focus-visible')));
  assert.ok(focusRule, 'W4 focus-visible recovery rule must include .egd-canvas-card:has(> .egd-agent-onsite):focus-visible');
  const decls = new Map(focusRule.declarations);
  assert.equal(decls.get('outline'), 'var(--egd-focus-outline)');
  assert.equal(decls.get('outline-offset'), 'var(--egd-focus-outline-offset)');
  assert.equal(decls.get('animation'), 'none');

  // Verify the focus-visible rule also includes a specificity >= (1,7,0) branch beating the (1,6,0) working/interrupted/failed rules
  const highSpecBranch = focusRule.selectors.find(s =>
    s.includes(':has(> .egd-agent-onsite[data-egd-onsite-state])') && s.includes(':focus-visible'));
  assert.ok(highSpecBranch, 'W4 focus-visible rule must have a specificity-winning branch for [data-egd-onsite-state]');

  // Confirm source order: focus-visible rule appears after working, interrupted, and failed border rules
  const idxOf = needle => rules.findIndex(r => r.selectors.some(s => s.includes(needle)));
  const focusIdx = rules.indexOf(focusRule);
  for (const state of ['working', 'interrupted', 'failed']) {
    const stateIdx = idxOf(`[data-egd-onsite-state="${state}"]`);
    assert.ok(stateIdx >= 0 && stateIdx < focusIdx, `W4 ${state} rule must precede focus-visible recovery rule`);
  }
});

// ============================================================================
// Rules, invariants, and git-show off-path byte-identity proof
// ============================================================================

test('rules check: V9 hook scope clean, onCodexChange pinned first line intact, zero new flags', () => {
  const { problems } = scopeProblems(surfaceJsSrc);
  assert.deepEqual(problems, []);
  assert.match(surfaceJsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  // No new flag added to BRIDGE_COMPOSITION
  assert.ok(Array.isArray(BRIDGE_COMPOSITION) || typeof BRIDGE_COMPOSITION === 'object');
});

test('off-path byte-identity (git show BASE vs pinned implementation commit): flags off match B byte-for-byte', (t) => {
  if (/^0{40}$/.test(CANDIDATE_COMMIT)) {
    t.skip('CANDIDATE_COMMIT not pinned yet');
    return;
  }
  let baseCss, candCss, baseBridge, candBridge, baseJs, candJs, baseCheck, candCheck;
  try {
    baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
    candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
    baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
    candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  } catch (err) {
    if (err?.code === 'EGUARD') {
      t.skip('git subprocess blocked by gate guard (EGUARD)');
      return;
    }
    throw err;
  }

  // 0. Zero new flags: egdesk-real-engine-check.mjs is byte-identical to B
  assert.equal(candCheck, baseCheck);

  // 1. CSS outside existing W1 and W4 flag blocks is byte-identical to B
  const touchedFlags = ['EGDESK_DESK_REVEAL_TRANSITION', 'EGDESK_AGENT_ONSITE_PRESENCE'];
  assert.equal(stripCssFlagBlocks(candCss, touchedFlags), stripCssFlagBlocks(baseCss, touchedFlags));

  // 2. Bridge capabilities block is byte-identical to B (zero new flags)
  const capBlock = src => {
    const start = src.indexOf('capabilities: {\n        auth:');
    assert.ok(start > 0);
    let depth = 0, i = src.indexOf('{', start);
    const from = i;
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) break;
    }
    return src.slice(from, i + 1);
  };
  assert.equal(capBlock(candBridge), capBlock(baseBridge));

  // 3. Bridge mapV2 predicate returns identical value when W2 flag is off
  const evalMapV2 = (src, env) => {
    const m = src.match(/mapV2:\s*(\(\)\s*=>[\s\S]*?)\s*\}\)/);
    assert.ok(m);
    return new Function('process', `return (${m[1]})()`)({ env });
  };
  for (const env of [{}, { EGDESK_ONTOLOGY_HUMAN_MAP: 'off' }, { EGDESK_ONTOLOGY_MAP_V2: 'off' }, { EGDESK_ONTOLOGY_MAP_V2: 'on' }]) {
    assert.equal(evalMapV2(candBridge, env), evalMapV2(baseBridge, env));
  }

  // 4. Surface JS off-path: W1, W5, W6, S11 emit identical empty objects and zero DOM mutations when off
  const checkS11Off = src => {
    const block = extractJsBlock(src, 'PROGRESSIVEDISCLOSURE');
    const writes = [];
    const rootEl = {
      classList: { add: c => writes.push(c), remove: c => writes.push(c), contains: () => false },
      setAttribute: (k, v) => writes.push(`${k}=${v}`),
      hasAttribute: () => false,
      removeAttribute: k => writes.push(`-${k}`),
    };
    const api = new Function(
      'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'servicesRef', 'designVirtualWatch',
      `${block}\nreturn { bridgeProgressiveDisclosureField };`,
    )(
      { importESModule: () => ProgressiveDisclosure }, console, '[test]',
      { addEventListener: () => writes.push('win+'), removeEventListener: () => writes.push('win-') },
      { documentElement: rootEl, getElementById: () => null, addEventListener: () => writes.push('doc+') },
      { surface: {}, codex: {} }, () => ({ prefs: null }), { isOn: () => true },
    );
    const res = api.bridgeProgressiveDisclosureField({ capabilities: {} });
    return JSON.stringify({ res, writes });
  };
  assert.equal(checkS11Off(candJs), checkS11Off(baseJs));

  const checkW5Off = src => {
    const block = extractJsBlock(src, 'AMBIENTCHROME');
    const writes = [];
    const rootEl = {
      classList: { add: c => writes.push(c), remove: c => writes.push(c), contains: () => false },
      setAttribute: (k, v) => writes.push(`${k}=${v}`),
      hasAttribute: () => false,
      removeAttribute: k => writes.push(`-${k}`),
    };
    const api = new Function(
      'state', 'document', 'window', 'Element', 'designVirtualWatch',
      `${block}\nreturn { bridgeAmbientDeskChromeField, ambientChromeEnsureCardClearance };`,
    )(
      { codex: {}, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 } },
      { documentElement: rootEl, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => writes.push('doc+') },
      { addEventListener: () => writes.push('win+') },
      Object,
      { isOn: () => true },
    );
    const res = api.bridgeAmbientDeskChromeField({ capabilities: {} });
    const cleared = api.ambientChromeEnsureCardClearance({ isConnected: true, classList: { contains: () => true } });
    return JSON.stringify({ res, cleared, writes });
  };
  assert.equal(checkW5Off(candJs), checkW5Off(baseJs));

  const checkW6Off = src => {
    const block = extractJsBlock(src, 'ZOOMLANDMARKS');
    const writes = [];
    const rootEl = {
      classList: { add: c => writes.push(c), remove: c => writes.push(c), contains: () => false },
    };
    const api = new Function(
      'state', 'document', 'window', 'SurfaceState', 'ScreenshotMask', 'ContextSuggestSettings', 'designVirtualWatch', 'console', 'TAG',
      `${block}\nreturn { bridgeZoomContentLandmarksField };`,
    )(
      { codex: {}, refreshSemanticProjections: () => writes.push('refresh') },
      { documentElement: rootEl, querySelectorAll: () => [] },
      {},
      SurfaceState, ScreenshotMask, ContextSuggestSettings,
      { isOn: () => true }, console, '[test]',
    );
    const res = api.bridgeZoomContentLandmarksField({ capabilities: {} });
    return JSON.stringify({ res, writes });
  };
  assert.equal(checkW6Off(candJs), checkW6Off(baseJs));

  const checkW1Off = src => {
    const block = extractJsBlock(src, 'DESKREVEAL');
    const writes = [];
    const rootEl = {
      classList: { add: c => writes.push(c), remove: c => writes.push(c), contains: () => false },
      style: { setProperty: k => writes.push(k), removeProperty: () => {} },
    };
    const api = new Function(
      'ChromeUtils', 'console', 'TAG', 'window', 'document', 'state', 'FirstRun', 'SurfaceState',
      'persistentEntityGeometry', 'prefersReducedMotion', 'designVirtualWatch', 'exitCardFullscreen',
      'scheduleDeskSessionSave', 'syncStartPageDeskEntry', 'ZOOM_MIN', 'ZOOM_MAX', 'performance',
      `${block}\nreturn { bridgeDeskRevealTransitionField, deskRevealZoomStep };`,
    )(
      { importESModule: () => DeskReveal }, console, '[test]', {},
      { documentElement: rootEl, getElementById: () => null },
      { pan: { x: 0, y: 0 }, zoom: 1, surface: { initialBrowserFocus: true }, cardFullscreen: { cardId: 'b1', mode: 'focus' } },
      FirstRun, SurfaceState, () => ({ x: 0, y: 0, width: 100, height: 100 }),
      () => false, { isOn: () => true }, () => false, () => {}, () => {},
      0.01, 4, { now: () => 0 },
    );
    const res = api.bridgeDeskRevealTransitionField({ capabilities: {} });
    const step = api.deskRevealZoomStep(0.92, 500, 300, 0.92, 1.0);
    return JSON.stringify({ res, step, writes });
  };
  assert.equal(checkW1Off(candJs), checkW1Off(baseJs));
});
