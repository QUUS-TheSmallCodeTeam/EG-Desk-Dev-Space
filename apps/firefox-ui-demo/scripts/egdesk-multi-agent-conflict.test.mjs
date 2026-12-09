// Z-S6 (G2-14; flag EGDESK_MULTI_AGENT_CONFLICT, capability multiAgentConflict, default off):
// Acceptance tests for multi-agent same-card contention indicator and waiting-agent 1-line status.
// Verifies: (1) default-off zero-DOM / zero-capability / zero-root-attr behavior,
// (2) P5 quietness for 0 or 1 agent, (3) 2-agent and 3+-agent conflict badge + waiting line
// + Korean particle a11y + immediate resolution when the active agent finishes,
// (4) strict CSS scoping inside EGD-DESIGN-VIRTUAL with semantic tokens only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const SURFACE_CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const MODULE_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskMultiAgentConflict.sys.mjs');

const readText = (filePath) => fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');

async function loadConflictModule() {
  return import('../overlay/resources/EGDeskMultiAgentConflict.sys.mjs');
}

function makeFakeElement(tag = 'div', attrs = {}, children = []) {
  const attrMap = new Map();
  const classSet = new Set();
  const datasetStore = {};
  const node = {
    tagName: String(tag).toUpperCase(),
    id: '',
    isConnected: true,
    parentNode: null,
    children: [],
    textContent: '',
    writes: 0,
    reads: 0,
    dataset: new Proxy(datasetStore, {
      get(target, prop) { node.reads += 1; return target[prop]; },
      set(target, prop, value) { node.writes += 1; target[prop] = String(value); return true; },
      deleteProperty(target, prop) { node.writes += 1; delete target[prop]; return true; },
    }),
    classList: {
      add(...cls) { for (const c of cls) { node.writes += 1; classSet.add(c); } },
      remove(...cls) { for (const c of cls) { node.writes += 1; classSet.delete(c); } },
      contains(c) { node.reads += 1; return classSet.has(c); },
    },
    setAttribute(k, v) {
      node.writes += 1;
      const val = String(v);
      attrMap.set(k, val);
      if (k === 'class') {
        classSet.clear();
        for (const c of val.split(/\s+/).filter(Boolean)) classSet.add(c);
      } else if (k === 'id') {
        node.id = val;
      } else if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        datasetStore[camel] = val;
      }
    },
    getAttribute(k) {
      node.reads += 1;
      if (k === 'class') return [...classSet].join(' ');
      return attrMap.has(k) ? attrMap.get(k) : null;
    },
    removeAttribute(k) {
      node.writes += 1;
      attrMap.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete datasetStore[camel];
      }
    },
    hasAttribute(k) {
      node.reads += 1;
      return attrMap.has(k);
    },
    appendChild(child) {
      node.writes += 1;
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    replaceChildren(...next) {
      node.writes += 1;
      for (const old of node.children) old.parentNode = null;
      node.children = [];
      let text = '';
      for (const item of next) {
        if (item == null || item === false) continue;
        if (typeof item === 'string') {
          text += item;
        } else {
          item.parentNode = node;
          node.children.push(item);
        }
      }
      if (node.children.length === 0) node.textContent = text;
      else node.textContent = node.children.map((c) => c.textContent).join('');
    },
    querySelector(sel) {
      node.reads += 1;
      const clsMatch = sel.match(/\.([A-Za-z0-9_-]+)/);
      if (!clsMatch) return null;
      const wanted = clsMatch[1];
      const walk = (list) => {
        for (const child of list) {
          if (child.classList?.contains(wanted)) return child;
          const nested = walk(child.children || []);
          if (nested) return nested;
        }
        return null;
      };
      return walk(node.children);
    },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.writes += 1;
      node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
      node.parentNode = null;
    },
    _datasetRaw: datasetStore,
  };
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'data' && v && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        const attrName = `data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
        node.setAttribute(attrName, dv);
      }
    } else if (v != null && v !== false) {
      node.setAttribute(k, v);
    }
  }
  const textParts = [];
  for (const child of children) {
    if (child == null || child === false) continue;
    if (typeof child === 'string') textParts.push(child);
    else node.appendChild(child);
  }
  if (textParts.length) node.textContent = textParts.join('');
  else if (node.children.length) node.textContent = node.children.map((c) => c.textContent).join('');
  node.writes = 0;
  node.reads = 0;
  return node;
}

function elHelper(tag, attrs = {}, ...children) {
  return makeFakeElement(tag, attrs, children.flat());
}

function extractSurfaceSection(source) {
  const beginMarker = '  // EGD-DESIGN-V9-MULTIAGENTCONFLICT-JS-BEGIN';
  const endMarker = '  // EGD-DESIGN-V9-MULTIAGENTCONFLICT-JS-END';
  const begin = source.indexOf(beginMarker);
  const end = source.indexOf(endMarker, begin);
  assert.ok(begin > 0 && end > begin, 'EGD-DESIGN-V9-MULTIAGENTCONFLICT-JS section must exist in eg-desk-surface.uc.js');
  return source.slice(begin, end + endMarker.length);
}

async function createSurfaceSectionHarness({ lookOn = true } = {}) {
  const mod = await loadConflictModule();
  const source = readText(SURFACE_JS_PATH);
  const section = extractSurfaceSection(source);
  const root = makeFakeElement('html');
  let isLookOn = lookOn;
  let observerCb = null;
  const unloadListeners = [];
  const doc = {
    documentElement: root,
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    addEventListener(ev, fn) { if (ev === 'unload') unloadListeners.push(fn); },
    removeEventListener(ev, fn) {
      if (ev === 'unload') {
        const idx = unloadListeners.indexOf(fn);
        if (idx >= 0) unloadListeners.splice(idx, 1);
      }
    },
    MutationObserver: class FakeMO {
      constructor(cb) { this.cb = cb; observerCb = cb; }
      observe() {}
      disconnect() { observerCb = null; }
    },
  };
  const state = { codex: { threads: [] } };
  const designVirtualWatch = { isOn: () => isLookOn };
  const fn = compileFunction(
    `${section}
    return {
      multiAgentConflictOn,
      bridgeMultiAgentConflictField,
      syncMultiAgentConflictActive,
      multiAgentConflictController,
      multiAgentConflictOnCardClose,
      multiAgentConflictHandleDisconnect,
      multiAgentConflictSyncMemo,
    };`,
    [
      'MultiAgentConflict', 'AgentIdentityView', 'ChatState',
      'document', 'window', 'state', 'el', 'designVirtualWatch',
      'browserToolRunBindings', 'browserToolCancelledRuns',
      'codexRuns', 'codexThreadAgentProfile', 'codexAgentProfile',
    ],
  );
  const api = fn(
    mod, null, null,
    doc, win, state, elHelper, designVirtualWatch,
    new Map(), new Set(),
    () => [], () => null, () => null,
  );
  return {
    mod,
    root,
    state,
    api,
    setLook(next) {
      isLookOn = next;
      observerCb?.();
    },
    triggerUnload() {
      for (const fn of [...unloadListeners]) fn();
    },
  };
}

// ---- 1. Default OFF path: capability, registry, root attribute, and zero DOM ----

test('bridge exposes multiAgentConflict via isDefaultOnFlag(EGDESK_MULTI_AGENT_CONFLICT) and real-engine-check registers flag', () => {
  const bridgeSrc = readText(BRIDGE_PATH);
  assert.match(
    bridgeSrc,
    /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_MULTI_AGENT_CONFLICT\) \? \{ multiAgentConflict: true \} : \{\}\),/,
    'codex-bridge-server.mjs must conditionally spread multiAgentConflict behind isDefaultOnFlag(process.env.EGDESK_MULTI_AGENT_CONFLICT)',
  );
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_MULTI_AGENT_CONFLICT'),
    'EGDESK_MULTI_AGENT_CONFLICT must be listed in BRIDGE_COMPOSITION.notReproduced.flags',
  );
  assert.ok(fs.existsSync(MODULE_PATH), 'EGDeskMultiAgentConflict.sys.mjs module must exist');
});

test('default off: surface hook leaves root dataset unset, adds no state keys, and creates zero conflict DOM', async () => {
  const { mod, root, state, api } = await createSurfaceSectionHarness({ lookOn: true });
  assert.equal(mod.MULTI_AGENT_CONFLICT_FLAG, 'EGDESK_MULTI_AGENT_CONFLICT');
  assert.equal(mod.MULTI_AGENT_CONFLICT_CAPABILITY, 'multiAgentConflict');
  for (const val of [undefined, null, '', 'off', '1', 'true', 'ON', false]) {
    assert.equal(mod.multiAgentConflictFlagOn(val), false, `env=${String(val)}`);
  }
  assert.equal(mod.multiAgentConflictFlagOn('on'), true);
  assert.equal(mod.multiAgentConflictEnabled({ capabilities: {} }), false);
  assert.equal(mod.multiAgentConflictEnabled({ capabilities: { multiAgentConflict: false } }), false);
  assert.equal(mod.multiAgentConflictEnabled({ capabilities: { multiAgentConflict: true } }), true);

  const fieldOff = api.bridgeMultiAgentConflictField({ capabilities: {} });
  assert.deepEqual(fieldOff, {}, 'OFF bridgeState adds no multiAgentConflictUi key');
  assert.equal(api.multiAgentConflictOn(), false);
  assert.equal(root._datasetRaw.egdMultiAgentConflict, undefined, 'root dataset attribute must stay unset when OFF');
  assert.equal(root.writes, 0, 'OFF path performs zero DOM writes on documentElement');
  assert.equal(state.multiAgentConflict, undefined, 'state.multiAgentConflict stays absent when OFF');

  // Even when 2 agents contend while OFF, zero DOM nodes are created.
  const card = makeFakeElement('div', { id: 'card-off-1', class: 'egd-canvas-card egd-browser-card' });
  const view = api.multiAgentConflictController().syncParticipants(card, [
    { agentKey: 'impl', name: '구현 담당', runKey: 'run-1' },
    { agentKey: 'review', name: '검토·검증 담당', runKey: 'run-2' },
  ]);
  assert.equal(view.visible, false);
  assert.equal(card.children.length, 0, 'OFF path creates zero conflict DOM children');
  assert.equal(card.hasAttribute(mod.MULTI_AGENT_CONFLICT_CARD_ATTR), false);
});

// ---- 2. EGDESK_MULTI_AGENT_CONFLICT=on: pure state model + P5 + 2/3+ contention + resolution ----

test('ON pure model: P5 hides indicator for 0 (idle), 1 (single agent), and same-agent duplicate tasks', async () => {
  const mod = await loadConflictModule();

  // 0 agents (idle)
  let st = mod.createCardContention();
  let view = mod.buildMultiAgentConflictView(st);
  assert.equal(view.visible, false);
  assert.equal(view.conflict, false);
  assert.equal(view.totalAgents, 0);
  assert.equal(view.waitingCount, 0);
  assert.equal(view.badgeText, '');
  assert.equal(view.waitLine, '');
  assert.equal(view.ariaLabel, '');

  // 1 agent working
  st = mod.contendJoin(st, { agentKey: 'agent-impl', name: '구현 담당', runKey: 'r-1' }, 100);
  view = mod.buildMultiAgentConflictView(st);
  assert.equal(view.visible, false, 'single agent working must stay quiet (P5)');
  assert.equal(view.conflict, false);
  assert.equal(view.totalAgents, 1);
  assert.equal(view.activeAgent.name, '구현 담당');

  // Same agent joining a second task on the same card is NOT a multi-agent conflict
  st = mod.contendJoin(st, { agentKey: 'agent-impl', name: '구현 담당', runKey: 'r-2' }, 120);
  view = mod.buildMultiAgentConflictView(st);
  assert.equal(view.visible, false, 'same agent with multiple tasks must not self-conflict');
  assert.equal(view.totalAgents, 1);
  assert.equal(view.waitingCount, 0);
});

test('ON pure model & DOM: 2 agents and 3+ agents contention render Korean wait line, a11y particles, and resolve immediately on finish', async () => {
  const { mod, root, state, api } = await createSurfaceSectionHarness({ lookOn: true });

  const fieldOn = api.bridgeMultiAgentConflictField({ capabilities: { multiAgentConflict: true } });
  assert.deepEqual(fieldOn, { multiAgentConflictUi: true });
  assert.equal(api.multiAgentConflictOn(), true);
  assert.equal(root._datasetRaw.egdMultiAgentConflict, '1', 'root dataset.egdMultiAgentConflict must be "1" when ON');
  assert.ok(state.multiAgentConflict, 'state.multiAgentConflict controller hook is exposed when ON');

  const card = makeFakeElement('div', { id: 'card-browser-1', class: 'egd-canvas-card egd-browser-card' });

  // Single agent -> P5: no DOM created
  let view = state.multiAgentConflict.join(card, { agentKey: 'p-impl', name: '구현 담당', runKey: 'run-a' }, 1000);
  assert.equal(view.visible, false);
  assert.equal(card.children.length, 0, 'P5: single agent produces 0 conflict DOM nodes');

  // 2nd agent contends -> conflict badge + wait line rendered
  view = state.multiAgentConflict.join(card, { agentKey: 'p-review', name: '검토·검증 담당', runKey: 'run-b' }, 1050);
  assert.equal(view.visible, true);
  assert.equal(view.conflict, true);
  assert.equal(view.badgeText, '동시 작업 충돌');
  assert.equal(view.waitLine, '검토·검증 담당 대기 중 · 구현 담당 작업 후 이어짐');
  assert.equal(
    view.ariaLabel,
    '동시 작업 충돌: 구현 담당이 작업 중이며 검토·검증 담당이 대기 중입니다. 구현 담당 작업이 끝나면 이어서 진행합니다.',
  );
  // No technical IDs, English abbreviations, or em-dashes in user-visible copy
  for (const text of [view.badgeText, view.waitLine, view.ariaLabel]) {
    assert.equal(/p-impl|p-review|run-a|run-b|card-browser-1|\u2014/.test(text), false, `no tech ID or em-dash: ${text}`);
  }

  assert.equal(card.children.length, 1);
  assert.equal(card.getAttribute(mod.MULTI_AGENT_CONFLICT_CARD_ATTR), 'conflict');
  const node = card.children[0];
  assert.equal(node.getAttribute('role'), 'status');
  assert.equal(node.getAttribute('aria-live'), 'polite');
  assert.equal(node.getAttribute('aria-atomic'), 'true');
  assert.equal(node.getAttribute('aria-label'), view.ariaLabel);
  assert.equal(node.getAttribute('data-testid'), 'card-multi-agent-conflict');
  assert.ok(node.textContent.includes('동시 작업 충돌'));
  assert.ok(node.textContent.includes('검토·검증 담당 대기 중 · 구현 담당 작업 후 이어짐'));

  // Re-joining same state does not cause redundant DOM writes (quiet aria-live)
  const writesBefore = node.writes;
  state.multiAgentConflict.join(card, { agentKey: 'p-review', name: '검토·검증 담당', runKey: 'run-b' }, 1080);
  assert.equal(node.writes, writesBefore, 'unchanged signature skips DOM rewrite');

  // 3rd agent contends -> "B 외 1명 대기 중 · A 작업 후 이어짐"
  view = state.multiAgentConflict.join(card, { agentKey: 'p-research', name: '리서치', runKey: 'run-c' }, 1100);
  assert.equal(view.visible, true);
  assert.equal(view.waitingCount, 2);
  assert.equal(view.totalAgents, 3);
  assert.equal(view.waitLine, '검토·검증 담당 외 1명 대기 중 · 구현 담당 작업 후 이어짐');
  assert.equal(
    view.ariaLabel,
    '동시 작업 충돌: 구현 담당이 작업 중이며 검토·검증 담당 외 1명이 대기 중입니다. 구현 담당 작업이 끝나면 이어서 진행합니다.',
  );
  assert.ok(node.textContent.includes('검토·검증 담당 외 1명 대기 중 · 구현 담당 작업 후 이어짐'));

  // Active agent finishes -> immediately promotes 1st waiting agent (검토·검증 담당) and updates wait line for 리서치
  view = state.multiAgentConflict.leave(card, { runKey: 'run-a' });
  assert.equal(view.visible, true);
  assert.equal(view.activeAgent.name, '검토·검증 담당');
  assert.equal(view.waitingCount, 1);
  assert.equal(view.waitLine, '리서치 대기 중 · 검토·검증 담당 작업 후 이어짐');
  // Korean particle check: 리서치 has no batchim -> "리서치가"
  assert.equal(
    view.ariaLabel,
    '동시 작업 충돌: 검토·검증 담당이 작업 중이며 리서치가 대기 중입니다. 검토·검증 담당 작업이 끝나면 이어서 진행합니다.',
  );
  assert.equal(card.children.length, 1);
  assert.ok(node.textContent.includes('리서치 대기 중 · 검토·검증 담당 작업 후 이어짐'));

  // Next active agent finishes -> only 리서치 remains -> conflict resolves immediately & DOM removed (P5)
  view = state.multiAgentConflict.leave(card, { runKey: 'run-b' });
  assert.equal(view.visible, false);
  assert.equal(view.conflict, false);
  assert.equal(view.activeAgent.name, '리서치');
  assert.equal(card.children.length, 0, 'conflict DOM must be removed immediately when only 1 agent remains');
  assert.equal(card.hasAttribute(mod.MULTI_AGENT_CONFLICT_CARD_ATTR), false);

  // Turning capability OFF cleans up root dataset and any active DOM
  state.multiAgentConflict.syncParticipants(card, [
    { agentKey: 'p-1', name: '리서치', runKey: 'r1' },
    { agentKey: 'p-2', name: '코드 탐색', runKey: 'r2' },
  ]);
  assert.equal(card.children.length, 1);
  api.bridgeMultiAgentConflictField({ capabilities: {} });
  assert.equal(root._datasetRaw.egdMultiAgentConflict, undefined, 'root dataset removed when capability turns OFF');
  assert.equal(card.children.length, 0, 'active conflict DOM cleaned up when capability turns OFF');
  assert.equal(state.multiAgentConflict, undefined);
});

test('Korean subject particle helper handles batchim and non-batchim Hangul names accurately', async () => {
  const mod = await loadConflictModule();
  assert.equal(mod.withSubjectParticle('구현 담당'), '구현 담당이');
  assert.equal(mod.withSubjectParticle('검토·검증 담당'), '검토·검증 담당이');
  assert.equal(mod.withSubjectParticle('코드 탐색'), '코드 탐색이');
  assert.equal(mod.withSubjectParticle('리서치'), '리서치가');
  assert.equal(mod.withSubjectParticle('기본 도구'), '기본 도구가');
  assert.equal(mod.withSubjectParticle('민지'), '민지가');
});

// ---- 3. CSS strict scoping, semantic tokens, hygiene, and V9 hook scope ----

test('CSS block sits inside EGD-DESIGN-VIRTUAL, strictly scoped to :root.egd-design-virtual[data-egd-multi-agent-conflict="1"], tokens only', () => {
  const css = readText(SURFACE_CSS_PATH);
  const lookBegin = css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const lookEnd = css.lastIndexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  const blockBeginMarker = '/* EGD-DESIGN-V9-MULTIAGENTCONFLICT-BEGIN';
  const blockEndMarker = '/* EGD-DESIGN-V9-MULTIAGENTCONFLICT-END */';
  const begin = css.indexOf(blockBeginMarker);
  const end = css.indexOf(blockEndMarker, begin);

  assert.ok(lookBegin > 0 && lookEnd > lookBegin, 'EGD-DESIGN-VIRTUAL markers must exist');
  assert.ok(begin > lookBegin && end > begin && end < lookEnd, 'MULTIAGENTCONFLICT CSS block must sit inside EGD-DESIGN-VIRTUAL-BEGIN..END');
  assert.equal(css.split('EGD-DESIGN-V9-MULTIAGENTCONFLICT').length - 1, 2, 'marker appears exactly once as BEGIN/END pair');

  const block = css.slice(begin, end + blockEndMarker.length);
  assert.equal(/\u2014/.test(block), false, 'no em-dash in CSS block');
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(block), false, 'no hardcoded hex colors in CSS block');
  assert.equal(/\brgba?\s*\(/i.test(block), false, 'no hardcoded rgb/rgba colors in CSS block');
  assert.equal(/transition\s*:\s*[^;]*\ball\b/i.test(block), false, 'transition: all is forbidden');

  // Must use existing semantic warning / surface / text tokens
  assert.match(block, /--egd-warning\b/, 'uses --egd-warning semantic token');
  assert.match(block, /--egd-onsite-warning-halo\b/, 'uses --egd-onsite-warning-halo semantic token');
  assert.match(block, /--egd-surface/, 'uses --egd-surface* token');
  assert.match(block, /--egd-text-/, 'uses --egd-text* token');

  const rules = readCssRules(block);
  assert.ok(rules.length >= 4, `expected >= 4 scoped CSS rules, got ${rules.length}`);
  const REQUIRED_PREFIX = ':root.egd-design-virtual[data-egd-multi-agent-conflict="1"]';
  for (const rule of rules) {
    for (const selector of rule.selectors) {
      assert.ok(
        selector.startsWith(REQUIRED_PREFIX),
        `every selector must be strictly scoped with ${REQUIRED_PREFIX}: ${selector}`,
      );
    }
    for (const [prop, value] of rule.declarations) {
      if (prop === 'font-size' || prop === 'font') {
        const pxMatch = value.match(/(?:^|\s)([\d.]+)px(?:\/|\s|$)/);
        if (pxMatch) {
          assert.ok(Number(pxMatch[1]) >= 10, `font size < 10px forbidden (${prop}: ${value})`);
        }
      }
      if (prop === 'transition') {
        assert.equal(/\ball\b/i.test(value), false, `transition: all forbidden (${value})`);
      }
    }
  }
});

test('surface JS V9 section has clean hook scope and connects both bridge hydrate sites', () => {
  const js = readText(SURFACE_JS_PATH);
  const { problems } = scopeProblems(js);
  assert.deepEqual(problems, [], `V9 hook scope problems: ${problems.join('; ')}`);
  const hydrateMatches = js.match(/\.\.\.\(typeof bridgeMultiAgentConflictField === 'function' \? bridgeMultiAgentConflictField\(bridgeState\) : \{\}\)/g) || [];
  assert.equal(hydrateMatches.length, 2, 'bridgeMultiAgentConflictField must be wired at both bridge state hydrate sites');
});
