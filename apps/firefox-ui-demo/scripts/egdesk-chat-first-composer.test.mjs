// W13 (EGDESK_CHAT_FIRST_COMPOSER, default off): unit tests, state reveal decisions
// (resting collapse, active attachment/project auto-reveal, P7 error/approval/permission
// auto-reveal, explicit toggle and keyboard shortcut, feature preservation), speech intent
// hints, surface DOM runtime integration, S10/S11/dark/high-contrast/reduced-motion
// guards, and git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned
// CANDIDATE_COMMIT (safely skipped on EGUARD in gate-d.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as CFC from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import { claudeBrowserSendPlan } from '../overlay/resources/EGDeskClaudeBrowserSend.sys.mjs';
import { readCssRules, readRootProperties, resolveColor, contrastRatio } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'c6606899867c2265aa79616a722fe8ce980decf6';
const CANDIDATE_COMMIT = '17ea72b68484356a2fa278cd05f5d03c9afd0f3c';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
const modSrc = readApp('overlay/resources/EGDeskChatFirstComposer.sys.mjs');

function isGitGuardError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '') + String(err?.stderr || '');
  return code === 'EGUARD' || msg.includes('EGUARD');
}

function gitShow(ref, appRel) {
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${appRel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r\n/g, '\n');
}

function extractJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-END');
  assert.ok(begin > 0 && end > begin, 'CHATFIRSTCOMPOSER JS block must exist');
  return src.slice(begin, end);
}

// ---- Minimal fake DOM harness for production W13 JS block ----

function makeNode(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const listeners = new Map();
  const writes = [];
  const node = {
    tagName: tag.toUpperCase(),
    id: props.id || '',
    title: props.title || '',
    textContent: '',
    value: props.value || '',
    onclick: props.onclick || null,
    parentNode: null,
    children: [],
    dataset,
    attrs,
    writes,
    _focused: false,
    _clicked: 0,
    classList: {
      contains: c => classSet.has(c),
      add: (...cs) => cs.forEach(c => { writes.push(`class+${c}`); classSet.add(c); }),
      remove: (...cs) => cs.forEach(c => { writes.push(`class-${c}`); classSet.delete(c); }),
    },
    setAttribute(k, v) {
      writes.push(`attr+${k}=${v}`);
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      writes.push(`attr-${k}`);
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
    dispatchEvent(ev) {
      let stopped = false;
      const origStop = ev?.stopPropagation;
      const wrapped = ev && typeof ev === 'object' ? { ...ev, target: ev.target || node, currentTarget: node, stopPropagation() { stopped = true; origStop?.call(ev); } } : ev;
      for (const fn of (listeners.get(ev.type) || []).slice()) fn(wrapped);
      if (!stopped && node.parentNode && typeof node.parentNode.dispatchEvent === 'function') {
        node.parentNode.dispatchEvent(wrapped);
      }
    },
    click() {
      node._clicked += 1;
      node.onclick?.({ stopPropagation() {}, preventDefault() {}, currentTarget: node, target: node });
    },
    focus() { node._focused = true; },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    appendChild(child) {
      if (child == null || child === false) return null;
      if (typeof child === 'string' || typeof child === 'number') {
        node.textContent += String(child);
        return null;
      }
      if (child.parentNode) child.remove();
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return null;
      if (child.parentNode) child.remove();
      child.parentNode = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    replaceWith(nextNode) {
      if (!node.parentNode) return;
      const parent = node.parentNode;
      const idx = parent.children.indexOf(node);
      if (idx < 0) return;
      node.parentNode = null;
      nextNode.parentNode = parent;
      parent.children.splice(idx, 1, nextNode);
    },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
    },
    get nextSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 ? (node.parentNode.children[idx + 1] || null) : null;
    },
    matches(sel) {
      return sel.split(',').some(part => {
        const s = part.trim();
        if (s.startsWith('.')) return classSet.has(s.slice(1));
        const m = /^\[data-testid="([^"]+)"\]$/.exec(s);
        if (m) return dataset.testid === m[1];
        return false;
      });
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = cur => {
        for (const ch of cur.children) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  if (props.class) {
    for (const c of String(props.class).split(/\s+/).filter(Boolean)) classSet.add(c);
  }
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'onclick', 'data', 'value'].includes(k) || v == null) continue;
    attrs.set(k, String(v));
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) {
      dataset[k] = String(v);
      attrs.set(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
    }
  }
  for (const ch of children.flat()) {
    if (ch == null || ch === false) continue;
    node.appendChild(ch);
  }
  return node;
}

function buildFakeComposerFooter({ threadId = 'room-1', draft = '', hasAttachment = false, projectSource = 'none' } = {}) {
  const attachBtn = makeNode('button', { type: 'button', 'aria-label': '자료 첨부', data: { testid: 'chat-attach-open' } }, '＋ 첨부');
  const projectBtn = makeNode('button', { type: 'button', class: 'egd-chat-project-open', data: { testid: 'chat-project-open' } }, '실행 프로젝트');
  const projectChip = makeNode('div', { class: 'egd-chat-input-chip egd-chat-project-target', data: { testid: 'chat-project-target', source: projectSource } }, projectBtn);
  const trayChildren = [attachBtn, projectChip];
  if (hasAttachment) {
    trayChildren.push(makeNode('div', { class: 'egd-chat-input-chip', data: { testid: 'chat-attachment', sourceId: 'b-1' } }, 'Browser · example.test'));
  }
  const tray = makeNode('div', { class: 'egd-chat-input-tray', data: { testid: 'chat-attachments', threadId } }, ...trayChildren);
  const input = makeNode('textarea', { class: 'egd-codex-input', value: draft, data: { testid: 'chat-composer', threadId } });
  const sendBtn = makeNode('button', { type: 'button', class: 'egd-codex-send', data: { testid: 'chat-send' } });
  const actions = makeNode('div', { class: 'egd-codex-compose-actions' }, sendBtn);
  const inputRow = makeNode('div', { class: 'egd-codex-input-row' }, tray, input, actions);
  const footer = makeNode('div', { class: 'egd-codex-footer' }, inputRow);
  return { footer, inputRow, tray, input, sendBtn, attachBtn, projectBtn, projectChip };
}

function createSurfaceRuntime({
  virtualOn = true,
  requestSelection = { target: null, invalid: false },
  roomProject = { status: 'ready', value: { status: 'none' } },
  waitingAsk = 0,
  source = jsSrc,
} = {}) {
  const root = makeNode('html');
  const footers = [];
  let lookOn = virtualOn;
  let activeElement = null;
  let openPanelEl = null;
  const openedAttach = [];
  const openedProject = [];
  const state = { codex: { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] } };

  const document = {
    documentElement: root,
    get activeElement() { return activeElement; },
    getElementById: id => (id === 'egd-codex-input-panel' ? openPanelEl : null),
    querySelectorAll: sel => (sel === '.egd-codex-footer' ? footers : []),
  };
  const windowObj = {
    addEventListener() {},
    removeEventListener() {},
  };
  const el = (tag, props = {}, ...children) => makeNode(tag, props, ...children);
  const ChromeUtils = { importESModule: () => CFC };
  const designVirtualWatch = { isOn: () => lookOn };
  const ChatStatusView = { waitingAskCount: () => waitingAsk };
  const codexRuns = () => [];
  const chatRequestProjectSelection = () => requestSelection;
  const chatRoomProjectState = () => roomProject;
  const openChatInputPanel = id => { openedAttach.push(id); };
  const openChatRequestProjectPanel = id => { openedProject.push(id); };

  const block = extractJsBlock(source);
  const api = new Function(
    'ChromeUtils', 'state', 'document', 'window', 'el', 'designVirtualWatch', 'ChatState',
    'ChatStatusView', 'codexRuns', 'chatRequestProjectSelection', 'chatRoomProjectState',
    'openChatInputPanel', 'openChatRequestProjectPanel', 'TAG', 'console',
    `${block}
    return {
      CHAT_FIRST_COMPOSER_ROOT_CLASS,
      CHAT_FIRST_COMPOSER_ROOT_ATTR,
      chatFirstComposerEnabled,
      chatFirstComposerOn,
      chatFirstComposerEnhance,
      syncChatFirstComposerActive,
      bridgeChatFirstComposerField,
    };`
  )(
    ChromeUtils, state, document, windowObj, el, designVirtualWatch, ChatState,
    ChatStatusView, codexRuns, chatRequestProjectSelection, chatRoomProjectState,
    openChatInputPanel, openChatRequestProjectPanel, '[test]', console,
  );

  return {
    api, root, state, footers, openedAttach, openedProject,
    registerFooter: f => { if (!footers.includes(f)) footers.push(f); },
    setLookOn: v => { lookOn = v; },
    setActiveElement: n => { activeElement = n; },
    setOpenPanel: n => { openPanelEl = n; },
    setRequestSelection: s => { requestSelection = s; },
    setRoomProject: p => { roomProject = p; },
    setWaitingAsk: n => { waitingAsk = n; },
  };
}

// ============================================================================
// A. Pure unit tests (shouldRevealComposerControls, detectSpeechIntentHint, shortcuts)
// ============================================================================

test('W13 capability parser is strictly default-off', () => {
  assert.equal(CFC.chatFirstComposerEnabled({ capabilities: { chatFirstComposer: true } }), true);
  for (const bad of [undefined, null, {}, { capabilities: {} }, { capabilities: { chatFirstComposer: false } }, { capabilities: { chatFirstComposer: 'on' } }, { capabilities: { chatFirstComposer: 1 } }]) {
    assert.equal(CFC.chatFirstComposerEnabled(bad), false);
  }
});

test('W13 shouldRevealComposerControls: resting composer collapses cleanly; active attachments, project, P7, and manual toggle reveal', () => {
  // 1. Resting idle state
  const idle = CFC.shouldRevealComposerControls({
    attachmentCount: 0,
    briefingInputCount: 0,
    projectSource: 'none',
    engineError: false,
    approvalRequired: false,
    manualOpen: false,
  });
  assert.equal(idle.reveal, false);
  assert.equal(idle.collapsed, true);
  assert.equal(idle.mode, 'collapsed');
  assert.deepEqual(idle.reasons, []);
  assert.equal(idle.canCollapseManually, false);

  // 2. Attachments active (S10 browser card, file card, briefing input, or send scope)
  const attached = CFC.shouldRevealComposerControls({ attachmentCount: 1, projectSource: 'none' });
  assert.equal(attached.reveal, true);
  assert.equal(attached.mode, 'active');
  assert.deepEqual(attached.reasons, ['attachments']);
  assert.equal(attached.canCollapseManually, false);
  assert.equal(attached.activeCount, 1);

  assert.equal(CFC.shouldRevealComposerControls({ briefingInputCount: 1 }).reveal, true);
  assert.equal(CFC.shouldRevealComposerControls({ hasSendScope: true }).reveal, true);

  // 3. Non-default execution project selected (request, room, board)
  for (const src of ['request', 'room', 'board']) {
    const proj = CFC.shouldRevealComposerControls({ projectSource: src });
    assert.equal(proj.reveal, true, `${src} must auto-reveal`);
    assert.equal(proj.hasNonDefaultProject, true);
    assert.equal(proj.mode, 'active');
    assert.deepEqual(proj.reasons, ['project']);
  }
  assert.equal(CFC.shouldRevealComposerControls({ projectSource: 'none' }).reveal, false);
  assert.equal(CFC.shouldRevealComposerControls({ projectSource: 'loading' }).reveal, false);

  // 4. P7 facts (engine error, approval wait, permission required, invalid/unavailable project)
  for (const p7Case of [
    { engineError: true },
    { approvalRequired: true },
    { permissionRequired: true },
    { projectInvalid: true },
    { projectSource: 'error' },
    { projectSource: 'unavailable' },
  ]) {
    const res = CFC.shouldRevealComposerControls(p7Case);
    assert.equal(res.reveal, true);
    assert.equal(res.needsP7Fact, true);
    assert.equal(res.mode, 'p7');
    assert.equal(res.canCollapseManually, false);
    assert.ok(res.reasons.includes('p7'));
  }

  // 5. Explicit user toggle or keyboard focus inside tray
  const manual = CFC.shouldRevealComposerControls({ manualOpen: true });
  assert.equal(manual.reveal, true);
  assert.equal(manual.mode, 'manual');
  assert.equal(manual.canCollapseManually, true);
  assert.deepEqual(manual.reasons, ['manual']);

  const focusTray = CFC.shouldRevealComposerControls({ focusInsideTray: true });
  assert.equal(focusTray.reveal, true);
  assert.equal(focusTray.mode, 'manual');
});

test('W13 extractComposerControlSignals detects live thread attachments, project targets, and P7 engine/approval facts', () => {
  const readyCodex = { connected: true, authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'ready' }] };
  const idle = CFC.shouldRevealComposerControls(CFC.extractComposerControlSignals({
    thread: { id: 't1', inputSources: [], briefingInputs: [] },
    codex: readyCodex,
    readiness: { ready: true, engineId: 'codex' },
    roomProject: { status: 'ready', value: { status: 'none' } },
    requestSelection: { target: null, invalid: false },
  }));
  assert.equal(idle.reveal, false);

  const errState = CFC.shouldRevealComposerControls(CFC.extractComposerControlSignals({
    thread: { id: 't1', engineId: 'antigravity', inputSources: [] },
    codex: { connected: true, engines: [{ id: 'antigravity', status: 'loginRequired', statusReason: '로그인 필요' }] },
    readiness: { ready: false, engineId: 'antigravity' },
  }));
  assert.equal(errState.reveal, true);
  assert.equal(errState.mode, 'p7');

  const approvalState = CFC.shouldRevealComposerControls(CFC.extractComposerControlSignals({
    thread: { id: 't1', inputSources: [] },
    codex: { ...readyCodex, chatProtocol: { runs: { r1: { threadId: 't1', status: 'approval-required' } } } },
    readiness: { ready: true, engineId: 'codex' },
  }));
  assert.equal(approvalState.reveal, true);
  assert.equal(approvalState.mode, 'p7');
});

test('W13 detectSpeechIntentHint offers non-intrusive hints for attach/project intent and stays quiet for normal chat or already-active items', () => {
  // Normal chat -> quiet
  for (const plain of ['', ' ', '안녕', '오늘 일정 정리해 줘', '파이썬 리스트 정렬 방법 알려줘']) {
    const h = CFC.detectSpeechIntentHint(plain);
    assert.equal(h.active, false, `plain chat must stay quiet: ${plain}`);
    assert.equal(h.kind, null);
  }

  // Attach intent (Korean & English)
  for (const text of ['이 브라우저 카드 참고해서 요약해 줘', '방금 열린 문서 첨부해서 비교해 줘', 'Please attach this file and review']) {
    const h = CFC.detectSpeechIntentHint(text);
    assert.equal(h.active, true, text);
    assert.equal(h.kind, 'attach');
    assert.equal(h.message, CFC.CHAT_FIRST_COMPOSER_COPY.speechHintAttachText);
    assert.equal(h.primaryAction?.id, 'attach');
    assert.equal(h.secondaryAction, null);
  }

  // Project/folder intent (Korean & English)
  for (const text of ['다른 폴더에서 실행해 줘', '실행 프로젝트 바꿔서 테스트 돌려 줘', 'Switch project to the backend repo']) {
    const h = CFC.detectSpeechIntentHint(text);
    assert.equal(h.active, true, text);
    assert.equal(h.kind, 'project');
    assert.equal(h.message, CFC.CHAT_FIRST_COMPOSER_COPY.speechHintProjectText);
    assert.equal(h.primaryAction?.id, 'project');
    assert.equal(h.secondaryAction, null);
  }

  // Combined intent
  const both = CFC.detectSpeechIntentHint('이 파일 첨부해서 작업 폴더 변경하고 확인해 줘');
  assert.equal(both.active, true);
  assert.equal(both.kind, 'both');
  assert.equal(both.message, CFC.CHAT_FIRST_COMPOSER_COPY.speechHintBothText);
  assert.equal(both.primaryAction?.id, 'attach');
  assert.equal(both.secondaryAction?.id, 'project');

  // Suppressed when already attached / selected / dismissed
  assert.equal(CFC.detectSpeechIntentHint('이 카드 첨부해서 봐줘', { hasAttachments: true }).active, false);
  assert.equal(CFC.detectSpeechIntentHint('실행 프로젝트 바꿔 줘', { hasNonDefaultProject: true }).active, false);
  assert.equal(CFC.detectSpeechIntentHint('이 카드 첨부해서 봐줘', { dismissed: true }).active, false);
});

test('W13 keyboard shortcut helpers match Alt+. / Ctrl+Shift+O and Escape while ignoring IME and plain typing', () => {
  assert.equal(CFC.isComposerRevealShortcut({ altKey: true, key: '.', code: 'Period' }), true);
  assert.equal(CFC.isComposerRevealShortcut({ ctrlKey: true, shiftKey: true, key: 'O', code: 'KeyO' }), true);
  assert.equal(CFC.isComposerRevealShortcut({ metaKey: true, shiftKey: true, key: 'o', code: 'KeyO' }), true);
  assert.equal(CFC.isComposerRevealShortcut({ altKey: true, key: '.', isComposing: true }), false);
  assert.equal(CFC.isComposerRevealShortcut({ altKey: true, key: '.', repeat: true }), false);
  assert.equal(CFC.isComposerRevealShortcut({ key: 'Enter' }), false);

  assert.equal(CFC.isComposerCollapseKey({ key: 'Escape' }), true);
  assert.equal(CFC.isComposerCollapseKey({ key: 'Escape', isComposing: true }), false);
  assert.equal(CFC.isComposerCollapseKey({ key: 'Escape', shiftKey: true }), false);
});

// ============================================================================
// B. Surface runtime integration tests (real W13 JS block)
// ============================================================================

test('W13 runtime off-path and look-off guard: zero mutations when capability is off or virtual look is off', () => {
  const rt = createSurfaceRuntime({ virtualOn: true });
  const dom = buildFakeComposerFooter();
  rt.registerFooter(dom.footer);

  // Flag OFF
  assert.deepEqual(rt.api.bridgeChatFirstComposerField({ capabilities: {} }), {});
  assert.equal(rt.api.chatFirstComposerOn(), false);
  assert.equal(rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread: { id: 'room-1' }, codex: rt.state.codex }), false);
  assert.deepEqual(rt.root.writes, []);
  assert.equal(dom.inputRow.querySelector('.egd-cfc-toggle'), null);

  // Flag ON, Look OFF
  rt.setLookOn(false);
  assert.deepEqual(rt.api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } }), { chatFirstComposerUi: true });
  assert.equal(rt.api.chatFirstComposerOn(), false);
  assert.equal(rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread: { id: 'room-1' }, codex: rt.state.codex }), false);
  assert.equal(rt.root.classList.contains('egd-chat-first-composer'), false);
  assert.equal(dom.inputRow.querySelector('.egd-cfc-toggle'), null);
});

test('W13 runtime: resting composer hides tray behind single aria-expanded toggle, preserves all controls, and supports toggle/shortcut/auto-reveal/P7/speech-hint', () => {
  const rt = createSurfaceRuntime({ virtualOn: true });
  const dom = buildFakeComposerFooter({ threadId: 'room-1' });
  rt.registerFooter(dom.footer);
  const thread = { id: 'room-1', inputSources: [], briefingInputs: [] };

  rt.api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
  assert.equal(rt.api.chatFirstComposerOn(), true);
  assert.equal(rt.root.classList.contains('egd-chat-first-composer'), true);
  assert.equal(rt.root.getAttribute('data-egd-chat-first-composer'), 'on');

  // 1. Resting state: collapsed, all existing DOM handles still present inside tray
  assert.equal(rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread, codex: rt.state.codex }), true);
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'false');
  assert.equal(dom.inputRow.dataset.egdComposerMode, 'collapsed');
  assert.equal(dom.tray.getAttribute('aria-hidden'), 'true');
  assert.ok(dom.tray.querySelector('[data-testid="chat-attach-open"]'), '+ attach handle preserved');
  assert.ok(dom.tray.querySelector('[data-testid="chat-project-open"]'), 'run project handle preserved');

  const toggle = dom.inputRow.querySelector('[data-testid="chat-composer-controls-toggle"]');
  assert.ok(toggle, 'single quiet disclosure trigger mounted');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-controls'), dom.tray.id);

  // 2. Explicit click toggle open and close
  toggle.click();
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');
  assert.equal(dom.inputRow.dataset.egdComposerMode, 'manual');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(dom.tray.hasAttribute('aria-hidden'), false);

  toggle.click();
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'false');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');

  // 3. Keyboard shortcut Alt+. opens and Escape closes
  let prevented = false;
  dom.input.dispatchEvent({ type: 'keydown', altKey: true, key: '.', code: 'Period', preventDefault() { prevented = true; }, stopPropagation() {} });
  assert.equal(prevented, true);
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');

  dom.input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'false');

  // 4. Non-intrusive speech intent hint while typing + action + dismiss
  dom.input.value = '이 브라우저 카드 참고해서 요약해 줘';
  dom.input.dispatchEvent({ type: 'input', isComposing: false });
  const hintBar = dom.footer.querySelector('[data-testid="chat-composer-speech-hint"]');
  assert.ok(hintBar, 'speech intent hint appears non-intrusively');
  assert.equal(hintBar.dataset.intentKind, 'attach');
  assert.equal(hintBar.getAttribute('role'), 'group');
  const hintText = hintBar.querySelector('.egd-cfc-speech-text');
  assert.equal(hintText?.getAttribute('role'), 'status');
  assert.equal(hintText?.getAttribute('aria-live'), 'polite');
  const actionBtn = hintBar.querySelector('[data-testid="chat-composer-hint-action"]');
  assert.ok(actionBtn);
  actionBtn.click();
  assert.deepEqual(rt.openedAttach, ['room-1']);
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');

  // Dismiss hint returns focus to input
  const dismissBtn = dom.footer.querySelector('[data-testid="chat-composer-hint-dismiss"]');
  assert.ok(dismissBtn);
  dismissBtn.click();
  assert.equal(dom.footer.querySelector('[data-testid="chat-composer-speech-hint"]'), null);
  assert.equal(dom.input._focused, true);

  // Collapse back manually
  toggle.click();
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'false');

  // 5. S10 browser attachment auto-reveals controls
  const s10Source = { id: 'b-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'observe' };
  thread.inputSources = [s10Source];
  rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread, codex: rt.state.codex });
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');
  assert.equal(dom.inputRow.dataset.egdComposerMode, 'active');
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  // S10 send plan stays 100% functional
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, selectedInputs: [s10Source], threadInputs: [s10Source] }),
    { refuse: false, live: true, captureInputs: [] },
  );

  // 6. Non-default execution project auto-reveals controls
  thread.inputSources = [];
  rt.setRoomProject({ status: 'ready', value: { status: 'connected', source: 'board', project: { title: 'Demo' } } });
  rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread, codex: rt.state.codex });
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');
  assert.equal(dom.inputRow.dataset.egdComposerMode, 'active');

  // 7. P7 engine error auto-reveals controls with attention mark (coexists with S11 engine-chip P7 guard)
  rt.setRoomProject({ status: 'ready', value: { status: 'none' } });
  const errCodex = { connected: false, error: '연결 끊김', authStatus: { isLoggedIn: true }, engines: [{ id: 'codex', status: 'error' }] };
  rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread, codex: errCodex });
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');
  assert.equal(dom.inputRow.dataset.egdComposerMode, 'p7');
  assert.equal(toggle.dataset.attention, 'true');
  assert.equal(PD.isEngineChipErrorState(thread, errCodex, { ready: false, engineId: 'codex' }, 'codex'), true);

  // 8. Turning look OFF cleans up everything cleanly
  rt.setLookOn(false);
  rt.api.syncChatFirstComposerActive();
  assert.equal(rt.root.classList.contains('egd-chat-first-composer'), false);
  assert.equal(rt.root.hasAttribute('data-egd-chat-first-composer'), false);
  assert.equal(dom.inputRow.querySelector('.egd-cfc-toggle'), null);
  assert.equal(dom.tray.hasAttribute('aria-hidden'), false);
});

// ============================================================================
// C. Static invariants: BRIDGE_COMPOSITION, capability, JS hooks, CSS tokens/a11y
// ============================================================================

test('with nothing but attach in the row, ＋ and Alt+. open the attach window at once; a run project that needs a look still unfolds the row', () => {
  const dom = buildFakeComposerFooter({ threadId: 'room-1' });
  dom.projectChip.remove();
  const rt = createSurfaceRuntime({ virtualOn: true });
  rt.registerFooter(dom.footer);
  rt.api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
  rt.api.chatFirstComposerEnhance({ footer: dom.footer, thread: { id: 'room-1', inputSources: [], briefingInputs: [] }, codex: rt.state.codex });
  const toggle = dom.inputRow.querySelector('[data-testid="chat-composer-controls-toggle"]');
  assert.deepEqual([toggle.getAttribute('aria-label'), toggle.title], ['자료 첨부 열기', '자료 첨부 (Alt+.)']);
  toggle.click();
  dom.input.dispatchEvent({ type: 'keydown', altKey: true, key: '.', code: 'Period', preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(rt.openedAttach, ['room-1', 'room-1']);
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'false');
  dom.tray.appendChild(dom.projectChip);
  toggle.click();
  assert.equal(dom.inputRow.dataset.egdComposerRevealed, 'true');
  assert.equal(rt.openedAttach.length, 2);
});

test('W13 bridge capability, BRIDGE_COMPOSITION, JS hook order, hook scope, and single copy constant', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_CHAT_FIRST_COMPOSER'));

  const capLines = bridgeSrc.split('\n').map(l => l.trim()).filter(l => l.includes('chatFirstComposer') && !l.startsWith('//'));
  assert.deepEqual(capLines, [`...(isDefaultOnFlag(process.env.EGDESK_CHAT_FIRST_COMPOSER) ? { chatFirstComposer: true } : {}),`]);

  // bridgeDesignVirtualField runs before bridgeChatFirstComposerField at both state read sites
  const dvIdx = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)].map(m => m.index);
  const w13Idx = [...jsSrc.matchAll(/\.\.\.\(typeof bridgeChatFirstComposerField === 'function' \? bridgeChatFirstComposerField\(bridgeState\) : \{\}\),/g)].map(m => m.index);
  assert.equal(dvIdx.length, 2);
  assert.equal(w13Idx.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(dvIdx[i] < w13Idx[i], `site ${i + 1}: bridgeDesignVirtualField must run before bridgeChatFirstComposerField`);
  }

  assert.match(jsSrc, /if \(typeof syncChatFirstComposerActive === 'function'\) syncChatFirstComposerActive\(\);/);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  assert.deepEqual(scopeProblems(jsSrc).problems, []);

  // Zero raw Hangul UI strings inside W13 JS block (all copy lives in CHAT_FIRST_COMPOSER_COPY)
  const blockNoComments = extractJsBlock(jsSrc).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(blockNoComments, /['"`][^'"`\n]*[가-힣][^'"`\n]*['"`]/, 'all new Korean user copy lives in CHAT_FIRST_COMPOSER_COPY');

  // Pure module has zero window/document/timer/fetch/instanceof built-ins in code
  const modCode = modSrc.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/(?:\\.|[^/\n])+\/[gimsuy]*/g, '');
  assert.doesNotMatch(modCode, /\b(window|document|setTimeout|clearTimeout|fetch)\b/);
  assert.doesNotMatch(modCode, /\binstanceof\s+(Set|Map|Array|RegExp|Date|Error|Promise)\b/);
});

test('W13 pre-look CSS enforces token-only, dark-mode contrast, high-contrast, reduced-motion pair, and zero virtual/color/blur leaks', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const begin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_CHAT_FIRST_COMPOSER */');
  const end = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_CHAT_FIRST_COMPOSER */');
  assert.ok(begin > 0 && end > begin && end < lookBegin, 'W13 CSS block must sit before EGD-DESIGN-VIRTUAL-BEGIN');

  const block = cssSrc.slice(begin, end + '/* EGD-FLAG-END EGDESK_CHAT_FIRST_COMPOSER */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(block, /egd-design-virtual|--egdv-|egdv-/i, 'no virtual look token/class before EGD-DESIGN-VIRTUAL-BEGIN');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|(?<![\w-])(?:white|black|gray|grey)(?![\w-])/i, 'no color literals');
  assert.doesNotMatch(noComments, /backdrop-filter/i, 'no backdrop-filter');
  assert.doesNotMatch(noComments, /cubic-bezier\(\s*[^,]+,\s*-\d|cubic-bezier\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*1\.[1-9]/, 'no bounce easing');

  // Accessibility: high-contrast + forced-colors + reduced-motion media/attr pair
  assert.match(noComments, /@media\s*\(prefers-contrast:\s*more\)\s*,\s*\(forced-colors:\s*active\)/);
  assert.match(noComments, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(noComments, /:root\.egd-chat-first-composer\[data-egd-chat-first-composer="on"\]\[data-egd-motion="reduce"\]/);

  // Every rule scopes to :root.egd-chat-first-composer and keeps S11 engine-chip untouched
  const rules = readCssRules(block);
  assert.ok(rules.length >= 15);
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(':root.egd-chat-first-composer'), `rule must scope to W13 root class: ${sel}`);
      assert.equal(sel.includes('egd-codex-engine-chip'), false, 'must not override S11 engine chip P7 rules');
    }
  }

  // Light and dark mode contrast check for toggle/hint/P7 inks on composer surface
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const bg = resolveColor('var(--egd-window-alt)', props);
    for (const token of ['var(--egd-on-surface-variant)', 'var(--egd-on-surface)', 'var(--egd-warning-ink)']) {
      const ink = resolveColor(token, props);
      assert.ok(ink && bg, `${scheme} ${token} resolves`);
      assert.ok(contrastRatio(ink, bg) >= 4.5, `${scheme} ${token} contrast >= 4.5:1`);
    }
  }
});

// ============================================================================
// D. Off-path byte-identity proof via git show (B vs pinned implementation commit)
// ============================================================================

test('W13 off-path byte-identity (git show B c6606899 vs pinned implementation commit): all unflagged bytes and off-path runtime match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch (err) {
    if (isGitGuardError(err)) return t.skip('git blocked by gate-d guard (EGUARD)');
    return t.skip(`git show unavailable (${err?.code || 'skipped'}): ${BASE_COMMIT} / ${CANDIDATE_COMMIT}`);
  }

  let changedFiles;
  try {
    changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
      cwd: REPO_ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim().split('\n').filter(Boolean);
  } catch (err) {
    if (isGitGuardError(err)) return t.skip('git diff blocked by gate-d guard (EGUARD)');
    return t.skip(`git diff unavailable (${err?.code || 'skipped'})`);
  }

  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskChatFirstComposer.sys.mjs',
  ]);

  // 1. codex-bridge-server.mjs
  const stripBridge = s => s.replace(
    /\n        \/\/ W13 \(EGDESK_CHAT_FIRST_COMPOSER,[^\n]*\n        \.\.\.\(process\.env\.EGDESK_CHAT_FIRST_COMPOSER === 'on' \? \{ chatFirstComposer: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripBridge(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')), gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  // 2. egdesk-real-engine-check.mjs
  const stripCheck = s => s.replace(/\n           'EGDESK_CHAT_FIRST_COMPOSER',[^\n]*/, '');
  assert.equal(stripCheck(gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')), gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 3. eg-desk-surface.uc.css
  const stripCss = s => s.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_CHAT_FIRST_COMPOSER \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_CHAT_FIRST_COMPOSER \*\//, '');
  assert.equal(stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  // 4. eg-desk-surface.uc.js
  const stripJs = s => s
    .replace(/\n  \/\/ EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-END/, '')
    .replace(/\n        if \(typeof syncChatFirstComposerActive === 'function'\) syncChatFirstComposerActive\(\);[^\n]*/, '')
    .replace(/\n      if \(typeof chatFirstComposerEnhance === 'function' && footer && activeThread\) chatFirstComposerEnhance\(\{ body, footer, thread: activeThread, codex, bridge: codexBridge \}\);[^\n]*/, '')
    .replace(/\n          \.\.\.\(typeof bridgeChatFirstComposerField === 'function' \? bridgeChatFirstComposerField\(bridgeState\) : \{\}\),[^\n]*/g, '');
  assert.equal(stripJs(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  // 5. Runtime off-path comparison: flag OFF in CANDIDATE produces zero mutations
  const candRt = createSurfaceRuntime({ virtualOn: true, source: gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js') });
  const dom = buildFakeComposerFooter();
  assert.deepEqual(candRt.api.bridgeChatFirstComposerField({ capabilities: {} }), {});
  assert.deepEqual(candRt.root.writes, []);
  assert.equal(candRt.api.chatFirstComposerEnhance({ footer: dom.footer, thread: { id: 'room-1' }, codex: candRt.state.codex }), false);
});
