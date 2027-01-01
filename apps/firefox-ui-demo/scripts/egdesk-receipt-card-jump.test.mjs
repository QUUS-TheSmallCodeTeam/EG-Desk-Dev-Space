import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  RECEIPT_CARD_JUMP_FLAG,
  RECEIPT_CARD_JUMP_CAPABILITY,
  RECEIPT_CARD_JUMP_LINK_CLASS,
  RECEIPT_CARD_JUMP_LINK_TESTID,
  RECEIPT_CARD_JUMP_ROW_TESTID,
  RECEIPT_CARD_JUMP_STATUS_TESTID,
  RECEIPT_CARD_JUMP_COPY,
  GENERAL_CARD_KINDS,
  receiptCardJumpEnabled,
  resolveReceiptCardTarget,
  extractReceiptCardTargets,
  receiptCardJumpAriaLabel,
  executeReceiptCardJump,
  createReceiptCardJumpControl,
  mountReceiptCardJumpRow,
} from '../overlay/resources/EGDeskReceiptCardJump.sys.mjs';
import * as MemoryEvidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE_SOURCE = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
const SURFACE_SOURCE = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function createFakeDom() {
  class FakeNode {
    constructor(tag, text = '') {
      this.tag = tag;
      this.text = text;
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this.className = '';
      this.style = {};
      this.hidden = false;
      this.parentNode = null;
      this.isConnected = true;
      this.value = '';
      const node = this;
      this.classList = {
        add(...names) {
          for (const name of names) {
            if (name && !node.classList.contains(name)) {
              node.className = `${node.className} ${name}`.trim();
            }
          }
        },
        remove(...names) {
          const drop = new Set(names);
          node.className = node.className.split(/\s+/).filter(item => item && !drop.has(item)).join(' ');
        },
        contains(name) {
          return node.className.split(/\s+/).includes(name);
        },
      };
    }
    get firstChild() { return this.children[0] || null; }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 ? (this.parentNode.children[idx + 1] || null) : null;
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.remove();
      child.parentNode = this;
      child.isConnected = this.isConnected;
      this.children.push(child);
      return child;
    }
    append(...items) {
      for (const item of items) {
        if (item == null) continue;
        if (typeof item === 'string') this.appendChild(new FakeNode('#text', item));
        else this.appendChild(item);
      }
    }
    insertBefore(child, ref) {
      if (!child) return child;
      if (child.parentNode) child.remove();
      child.parentNode = this;
      child.isConnected = this.isConnected;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }
    replaceChildren(...items) {
      for (const child of this.children) {
        child.parentNode = null;
        child.isConnected = false;
      }
      this.children = [];
      this.text = '';
      this.append(...items);
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      }
      this.isConnected = false;
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
      if (name === 'id') this.id = String(value);
    }
    getAttribute(name) {
      return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
    }
    removeAttribute(name) {
      delete this.attributes[name];
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    dispatch(type, extra = {}) {
      const event = {
        type,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...extra,
      };
      for (const fn of [...(this.listeners[type] || [])]) fn(event);
      return event;
    }
    focus() { this.focused = (this.focused || 0) + 1; }
    get textContent() {
      return this.text + this.children.map(child => child.textContent).join('');
    }
    set textContent(val) {
      this.replaceChildren();
      this.text = String(val ?? '');
    }
    all(pred) {
      const out = [];
      for (const child of this.children) {
        if (pred(child)) out.push(child);
        out.push(...child.all(pred));
      }
      return out;
    }
    querySelector(sel) {
      const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      if (m) return this.all(n => n.dataset?.testid === m[1])[0] || null;
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        return this.all(n => n.classList.contains(cls))[0] || null;
      }
      return null;
    }
  }

  const byId = new Map();
  const doc = {
    documentElement: new FakeNode('html'),
    createElement(tag) { return new FakeNode(tag); },
    createTextNode(text) { return new FakeNode('#text', String(text)); },
    getElementById(id) {
      const node = byId.get(id);
      return node && node.isConnected ? node : null;
    },
    registerCard(id, kind, { title = '', memoId = '' } = {}) {
      const card = new FakeNode('article');
      card.id = id;
      card.className = `egd-canvas-card egd-desk-window egd-${kind}-card`;
      card.setAttribute('title', title);
      if (kind === 'memo') card._memoRecord = { id: memoId || id, title };
      byId.set(id, card);
      return card;
    },
  };

  function el(tag, props = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'data' && typeof v === 'object') Object.assign(node.dataset, v);
      else if (k === 'onclick' && typeof v === 'function') node.addEventListener('click', v);
      else if (k === 'onkeydown' && typeof v === 'function') node.addEventListener('keydown', v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else node.setAttribute(k, v);
    }
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') node.appendChild(doc.createTextNode(String(child)));
      else node.appendChild(child);
    }
    return node;
  }

  return { doc, el, FakeNode };
}

function extractSurfaceV9Section(source) {
  const begin = source.indexOf('// EGD-DESIGN-V9-RECEIPTCARDJUMP-JS-BEGIN');
  const end = source.indexOf('// EGD-DESIGN-V9-RECEIPTCARDJUMP-JS-END');
  assert.ok(begin >= 0 && end > begin, 'eg-desk-surface.uc.js must define EGD-DESIGN-V9-RECEIPTCARDJUMP-JS-BEGIN/END');
  return source.slice(begin, end + '// EGD-DESIGN-V9-RECEIPTCARDJUMP-JS-END'.length);
}

test('default-off flag wiring: bridge capability, real-engine-check, and receiptCardJumpEnabled', () => {
  assert.equal(RECEIPT_CARD_JUMP_FLAG, 'EGDESK_RECEIPT_CARD_JUMP');
  assert.equal(RECEIPT_CARD_JUMP_CAPABILITY, 'receiptCardJump');
  assert.deepEqual(GENERAL_CARD_KINDS, ['browser', 'file', 'memo', 'terminal']);

  // Bridge exposes receiptCardJump by default via isDefaultOnFlag with explicit =off/0/false/no/disabled opt-out
  const capMatch = BRIDGE_SOURCE.match(/\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_RECEIPT_CARD_JUMP\) \? \{ receiptCardJump: true \} : \{\}\),?/);
  assert.ok(capMatch, 'codex-bridge-server.mjs must conditionally expose receiptCardJump: true behind isDefaultOnFlag(process.env.EGDESK_RECEIPT_CARD_JUMP)');

  // Registered in BRIDGE_COMPOSITION.notReproduced.flags
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_RECEIPT_CARD_JUMP'),
    'egdesk-real-engine-check.mjs must register EGDESK_RECEIPT_CARD_JUMP in BRIDGE_COMPOSITION.notReproduced.flags',
  );

  // Capability check helper: default off unless explicitly true
  assert.equal(receiptCardJumpEnabled(null), false);
  assert.equal(receiptCardJumpEnabled({}), false);
  assert.equal(receiptCardJumpEnabled({ capabilities: {} }), false);
  assert.equal(receiptCardJumpEnabled({ capabilities: { receiptCardJump: false } }), false);
  assert.equal(receiptCardJumpEnabled({ capabilities: { receiptCardJump: 'on' } }), false);
  assert.equal(receiptCardJumpEnabled({ capabilities: { receiptCardJump: true } }), true);
});

test('OFF path: zero DOM changes, zero event handlers, zero lazy module load, and click no-op', () => {
  const { doc, el } = createFakeDom();
  const section = extractSurfaceV9Section(SURFACE_SOURCE);

  let lazyLoadCount = 0;
  const ReceiptCardJumpProxy = new Proxy({}, {
    get(_t, key) {
      lazyLoadCount += 1;
      throw new Error(`Lazy module should never be accessed while OFF (accessed ${String(key)})`);
    },
  });

  const state = { codex: {}, panTarget: { x: 100, y: 200 }, zoomTarget: 1, panModifier: false };
  const calls = [];
  const runtime = new Function(
    'document', 'window', 'el', 'state', 'ReceiptCardJump', 'SurfaceState',
    'cardKindForPersistence', 'persistentEntityGeometry', 'safeViewportRect',
    'focusCanvasCard', 'setActiveEntity', 'isCardFullscreen', 'jumpBackRemember',
    'talkFxApplied', 'designVirtualWatch', 'recordCameraSettleMs', 'memoByTalkRoot',
    'cardZ', 'contextCandidateLabel', 'cardLabelForViewportRail',
    `${section}
     return { bridgeReceiptCardJumpField, receiptCardJumpOn, receiptCardJumpToCard, receiptCardJumpOpen, drawReceiptCardJumpRow, drawReadReceiptCardJumpButton };`,
  )(
    doc, { setTimeout: fn => fn() }, el, state, ReceiptCardJumpProxy,
    { revealRectPan: () => ({ x: 0, y: 0 }) },
    () => 'browser', () => ({ x: 0, y: 0, width: 400, height: 300 }), () => ({ left: 0, top: 0, right: 1200, bottom: 800 }),
    c => calls.push(['focus', c.id]), c => calls.push(['select', c.id]), () => false,
    () => { calls.push(['jumpBack']); return true; },
    (k, f) => { calls.push(['fx', k, f?.view?.id]); return true; },
    { isOn: () => true }, () => 0, () => null, 10, () => '', () => '',
  );

  // Flag unset / off: no key added to bridge state field
  assert.deepEqual(runtime.bridgeReceiptCardJumpField({ capabilities: {} }), {});
  assert.equal(runtime.receiptCardJumpOn(), false);
  assert.equal(runtime.receiptCardJumpOpen(), undefined);

  // Drawing a receipt with a valid structured card ref does nothing when OFF
  const stack = el('div', { class: 'egd-codex-message-stack' });
  const bubble = el('div', { class: 'egd-codex-message-line' });
  stack.appendChild(bubble);
  const message = {
    role: 'assistant',
    answerId: 'ans-off-1',
    inputReferences: [{ localSource: { label: '주문서', kind: 'browser', sourceRef: { viewId: 'card-browser-1' } } }],
  };
  const block = runtime.drawReceiptCardJumpRow({ message, messageStack: stack, receiptBlock: null, after: bubble });
  assert.equal(block, null);
  assert.equal(stack.children.length, 1);
  assert.equal(runtime.drawReadReceiptCardJumpButton(message.inputReferences[0]), null);

  // Attempting to jump while OFF is a complete no-op
  const res = runtime.receiptCardJumpToCard({ cardId: 'card-browser-1', kind: 'browser' });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, true);
  assert.deepEqual(calls, []);
  assert.equal(lazyLoadCount, 0, 'lazy Proxy must not import EGDeskReceiptCardJump.sys.mjs while OFF');

  // Verify surface uses lazy Proxy (not eager top-level import)
  assert.match(
    SURFACE_SOURCE,
    /new Proxy\(\{\},\s*\{\s*get:\s*\(_, key\)\s*=>\s*\(receiptCardJumpModule \|\|= ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskReceiptCardJump\.sys\.mjs'\)\)\[key\]\s*\}\)/,
    'eg-desk-surface.uc.js must load EGDeskReceiptCardJump.sys.mjs via lazy Proxy',
  );
});

test('ON path: structured references for all 4 general card kinds (browser, file, memo, terminal) jump, select, focus, record jump-back, and trigger arrival FX', () => {
  const { doc, el } = createFakeDom();
  const fixtures = [
    {
      kind: 'browser',
      cardId: 'card-browser-1',
      label: '주문 관리',
      receipt: { localSource: { label: '주문 관리', kind: 'browser', sourceRef: { viewId: 'card-browser-1' } } },
      expectedAria: '주문 관리 카드로 이동',
    },
    {
      kind: 'file',
      cardId: 'card-file-2',
      label: '3월 정산.csv',
      receipt: { cardRef: { cardId: 'card-file-2', kind: 'file', title: '3월 정산.csv' } },
      expectedAria: '3월 정산.csv 카드로 이동',
    },
    {
      kind: 'memo',
      cardId: 'card-memo-3',
      label: '회의 메모',
      receipt: { memoId: 'card-memo-3', label: '회의 메모' },
      expectedAria: '회의 메모 카드로 이동',
    },
    {
      kind: 'terminal',
      cardId: 'card-terminal-4',
      label: '배포 터미널',
      receipt: { target: { windowId: 'card-terminal-4', cardKind: 'terminal', name: '배포 터미널' } },
      expectedAria: '배포 터미널 카드로 이동',
    },
  ];

  for (const item of fixtures) {
    doc.registerCard(item.cardId, item.kind, { title: item.label });
  }

  for (const item of fixtures) {
    const resolved = resolveReceiptCardTarget(item.receipt);
    assert.ok(resolved, `expected structured target for ${item.kind}`);
    assert.equal(resolved.cardId, item.cardId);
    assert.equal(resolved.kind, item.kind);
    assert.equal(resolved.ariaLabel, item.expectedAria);

    const trace = [];
    const statusHost = el('div', { role: 'status', hidden: true });
    const control = createReceiptCardJumpControl({
      el,
      target: resolved,
      statusHost,
      onJump: (target) => executeReceiptCardJump(target, {
        isEnabled: true,
        findCard: (id) => doc.getElementById(id),
        isGeneralCard: (card) => GENERAL_CARD_KINDS.some(k => card.classList.contains(`egd-${k}-card`)),
        rememberJumpBack: (card) => { trace.push(['jumpBack', card.id]); return true; },
        selectCard: (card) => { trace.push(['select', card.id]); },
        focusCard: (card) => { trace.push(['focus', card.id]); },
        panToCard: (card) => { trace.push(['pan', card.id]); return { moved: true }; },
        arriveFx: (card, meta) => { trace.push(['arriveFx', card.id, meta.moved]); return true; },
        announceStatus: (msg) => { trace.push(['status', msg]); },
        clearStatus: () => { statusHost.textContent = ''; statusHost.hidden = true; },
      }),
    });

    assert.ok(control);
    assert.equal(control.getAttribute('role'), 'link');
    assert.equal(control.getAttribute('tabindex'), '0');
    assert.equal(control.getAttribute('aria-label'), item.expectedAria);
    assert.equal(control.dataset.testid, RECEIPT_CARD_JUMP_LINK_TESTID);
    assert.equal(control.dataset.cardId, item.cardId);
    assert.equal(control.dataset.egdLeads, `card:${item.cardId}`, 'pointed at, it shows that card on the Desk');
    assert.equal(control.dataset.cardKind, item.kind);
    assert.ok(control.className.includes('egd-codex-receipt-link'));

    // Click triggers full jump pipeline
    control.dispatch('click');
    assert.deepEqual(trace, [
      ['jumpBack', item.cardId],
      ['select', item.cardId],
      ['focus', item.cardId],
      ['pan', item.cardId],
      ['arriveFx', item.cardId, true],
    ]);

    // Keyboard Enter and Space also trigger jump
    trace.length = 0;
    control.dispatch('keydown', { key: 'Enter' });
    assert.equal(trace.length, 5);
    assert.equal(trace[3][1], item.cardId);

    trace.length = 0;
    control.dispatch('keydown', { key: ' ' });
    assert.equal(trace.length, 5);
    assert.equal(trace[4][1], item.cardId);
  }
});

test('ON path: closed or missing card shows quiet role="status" notice without throwing or moving viewport', () => {
  const { el } = createFakeDom();
  const stack = el('div', { class: 'egd-codex-message-stack' });
  const bubble = el('div', { class: 'egd-codex-message-line' });
  stack.appendChild(bubble);

  const targets = extractReceiptCardTargets({
    receipts: [
      { cardId: 'card-closed-99', kind: 'browser', label: '닫힌 문서' },
    ],
  });
  assert.equal(targets.length, 1);

  const movedCalls = [];
  const block = mountReceiptCardJumpRow({
    el,
    stack,
    receiptBlock: null,
    after: bubble,
    answerId: 'ans-closed-1',
    targets,
    onJump: (target, { statusEl }) => executeReceiptCardJump(target, {
      isEnabled: true,
      findCard: () => null, // closed / missing
      rememberJumpBack: () => { movedCalls.push('jumpBack'); return true; },
      selectCard: () => { movedCalls.push('select'); },
      focusCard: () => { movedCalls.push('focus'); },
      panToCard: () => { movedCalls.push('pan'); return { moved: true }; },
      arriveFx: () => { movedCalls.push('arriveFx'); return true; },
      announceStatus: (msg) => {
        if (statusEl) {
          statusEl.textContent = msg;
          statusEl.hidden = false;
        }
      },
    }),
  });

  assert.ok(block);
  const link = block.querySelector(`[data-testid="${RECEIPT_CARD_JUMP_LINK_TESTID}"]`);
  const statusNode = block.querySelector(`[data-testid="${RECEIPT_CARD_JUMP_STATUS_TESTID}"]`);
  assert.ok(link);
  assert.ok(statusNode);
  assert.equal(statusNode.getAttribute('role'), 'status');
  assert.equal(statusNode.hidden, true);

  // Clicking a closed card must not throw and must keep camera untouched
  assert.doesNotThrow(() => link.dispatch('click'));
  assert.deepEqual(movedCalls, []);
  assert.equal(statusNode.hidden, false);
  assert.equal(statusNode.textContent, '해당 카드가 현재 보드에 열려 있지 않습니다.');
  assert.equal(statusNode.textContent, RECEIPT_CARD_JUMP_COPY.missingCardStatus);
});

test('no keyword guessing: plain-text receipts, ontology-only targets, and non-general cards create zero jump controls', () => {
  const { el } = createFakeDom();
  const nonTargets = [
    null,
    undefined,
    '브라우저 카드 card-browser-1 로 이동',
    { text: '브라우저에서 주문서 카드를 확인했습니다.' },
    { text: '터미널 실행 완료 (card-terminal-1)', message: '파일 card-file-2 읽음' },
    { id: 'receipt-row-1', text: '메모에 적어 두었습니다.' },
    { target: { conceptId: 'concept-1', snapshotId: 'snap-1' }, text: '기억에 남겼습니다.' },
    { cardId: 'card-chat-1', kind: 'chat', label: '대화방' },
    { cardId: 'card-onto-1', kind: 'ontology', label: '기억 지도' },
    { cardId: 'card-settings-1', kind: 'settings', label: '설정' },
    { cardId: '   ', kind: 'browser', label: '빈 아이디' },
    { cardId: 'bad\u0000id', kind: 'browser', label: '제어문자' },
  ];

  for (const raw of nonTargets) {
    assert.equal(resolveReceiptCardTarget(raw), null, `must not guess or allow target from ${JSON.stringify(raw)}`);
  }

  const extracted = extractReceiptCardTargets({
    receipts: [
      { id: 'r1', text: '브라우저와 터미널과 파일과 메모를 모두 확인했습니다.' },
      { id: 'r2', target: { conceptId: 'c1' }, text: '기억 저장 완료' },
    ],
  });
  assert.deepEqual(extracted, []);

  const stack = el('div', { class: 'egd-codex-message-stack' });
  const bubble = el('div', { class: 'egd-codex-message-line' });
  stack.appendChild(bubble);
  const block = mountReceiptCardJumpRow({ el, stack, receiptBlock: null, after: bubble, answerId: 'ans-plain', targets: extracted, onJump: () => {} });
  assert.equal(block, null);
  assert.equal(stack.children.length, 1);
  assert.equal(stack.querySelector(`[data-testid="${RECEIPT_CARD_JUMP_ROW_TESTID}"]`), null);
});

test('accessibility: aria-label follows withRo Korean particle rules and avoids duplicate "카드 카드"', () => {
  // Default card-suffixed form: "<카드명> 카드로 이동"
  assert.equal(receiptCardJumpAriaLabel({ label: '견적서', kind: 'file' }), '견적서 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '전산', kind: 'browser' }), '전산 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '견적서 카드', kind: 'file' }), '견적서 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '', kind: 'browser' }), '브라우저 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '', kind: 'file' }), '파일 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '', kind: 'memo' }), '메모 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '', kind: 'terminal' }), '터미널 카드로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '', kind: null }), '카드로 이동');

  // Direct withRo batchim rule verification (final consonant != ㄹ -> 으로, vowel or ㄹ -> 로)
  assert.equal(receiptCardJumpAriaLabel({ label: '전산', includeCardSuffix: false }), '전산으로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '영업팀', includeCardSuffix: false }), '영업팀으로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: 'Board 3', includeCardSuffix: false }), 'Board 3으로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '브라우저', includeCardSuffix: false }), '브라우저로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '파일', includeCardSuffix: false }), '파일로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '터미널', includeCardSuffix: false }), '터미널로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: '메모', includeCardSuffix: false }), '메모로 이동');
  assert.equal(receiptCardJumpAriaLabel({ label: 'Plan A', includeCardSuffix: false }), 'Plan A로 이동');
});

test('surface V9 runtime ON path + MemoryEvidence panel integration', async () => {
  const { doc, el } = createFakeDom();
  const section = extractSurfaceV9Section(SURFACE_SOURCE);
  const ReceiptCardJumpMod = await import('../overlay/resources/EGDeskReceiptCardJump.sys.mjs');

  const browserCard = doc.registerCard('card-b-10', 'browser', { title: '주문 페이지' });
  const fileCard = doc.registerCard('card-f-20', 'file', { title: '정산표' });
  const memoCard = doc.registerCard('card-m-30', 'memo', { title: '확인 메모', memoId: 'memo-rec-30' });
  const terminalCard = doc.registerCard('card-t-40', 'terminal', { title: '빌드 로그' });

  const state = {
    codex: {},
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    panModifier: false,
    setCanvasPanTarget(pan) {
      state.panTarget = pan;
      events.push(['pan', pan.x, pan.y]);
    },
  };
  const events = [];

  const runtime = new Function(
    'document', 'window', 'el', 'state', 'ReceiptCardJump', 'SurfaceState',
    'cardKindForPersistence', 'persistentEntityGeometry', 'safeViewportRect',
    'focusCanvasCard', 'setActiveEntity', 'isCardFullscreen', 'jumpBackRemember',
    'talkFxApplied', 'designVirtualWatch', 'recordCameraSettleMs', 'memoByTalkRoot',
    'cardZ', 'contextCandidateLabel', 'cardLabelForViewportRail',
    `${section}
     return { bridgeReceiptCardJumpField, receiptCardJumpOn, receiptCardJumpToCard, receiptCardJumpOpen, drawReceiptCardJumpRow, drawReadReceiptCardJumpButton };`,
  )(
    doc, { setTimeout: fn => fn() }, el, state, ReceiptCardJumpMod,
    { revealRectPan: (rect) => ({ x: -rect.x, y: -rect.y }) },
    (card) => {
      if (card.classList.contains('egd-browser-card')) return 'browser';
      if (card.classList.contains('egd-file-card')) return 'file';
      if (card.classList.contains('egd-memo-card')) return 'memo';
      if (card.classList.contains('egd-terminal-card')) return 'terminal';
      return 'card';
    },
    (card) => ({ x: card.id === 'card-b-10' ? 400 : 800, y: 120, width: 320, height: 240 }),
    () => ({ left: 0, top: 0, right: 1280, bottom: 720 }),
    (card) => events.push(['focus', card.id]),
    (card) => events.push(['select', card.id]),
    () => false,
    () => { events.push(['jumpBack']); return true; },
    (kind, facts) => { events.push(['fx', kind, facts?.view?.id]); return true; },
    { isOn: () => true },
    () => 0,
    (memoId) => (memoId === 'memo-rec-30' ? memoCard : null),
    10,
    (card) => card.getAttribute('title') || '',
    () => '카드',
  );

  // Enable capability via bridge state
  Object.assign(state.codex, runtime.bridgeReceiptCardJumpField({ capabilities: { receiptCardJump: true } }));
  assert.equal(state.codex.receiptCardJumpUi, true);
  assert.equal(runtime.receiptCardJumpOn(), true);

  // Render answer receipt row with all 4 general card types + 1 closed card
  const stack = el('div', { class: 'egd-codex-message-stack' });
  const bubble = el('div', { class: 'egd-codex-message-line' });
  stack.appendChild(bubble);

  const block = runtime.drawReceiptCardJumpRow({
    message: {
      role: 'assistant',
      answerId: 'ans-on-1',
      inputReferences: [
        { localSource: { label: '주문 페이지', kind: 'browser', sourceRef: { viewId: browserCard.id } } },
        { localSource: { label: '정산표', kind: 'file', sourceRef: { viewId: fileCard.id } } },
      ],
      receipts: [
        { memoId: 'memo-rec-30', label: '확인 메모' },
        { windowId: terminalCard.id, kind: 'terminal', label: '빌드 로그' },
        { cardId: 'card-gone-50', kind: 'browser', label: '사라진 탭' },
      ],
    },
    messageStack: stack,
    receiptBlock: null,
    after: bubble,
  });

  assert.ok(block);
  const links = block.all(n => n.dataset?.testid === RECEIPT_CARD_JUMP_LINK_TESTID);
  assert.equal(links.length, 5);
  const linkByCard = (id) => links.find(n => n.dataset.cardId === id);

  // Click all 4 general card links (browser, file, memo via memoByTalkRoot, terminal)
  for (const [refId, domId] of [
    [browserCard.id, browserCard.id],
    [fileCard.id, fileCard.id],
    ['memo-rec-30', memoCard.id],
    [terminalCard.id, terminalCard.id],
  ]) {
    events.length = 0;
    const link = linkByCard(refId);
    assert.ok(link, `link for ${refId} must exist`);
    link.dispatch('click');
    assert.ok(events.some(e => e[0] === 'jumpBack'), `jumpBack for ${refId}`);
    assert.ok(events.some(e => e[0] === 'select' && e[1] === domId), `select for ${refId}`);
    assert.ok(events.some(e => e[0] === 'focus' && e[1] === domId), `focus for ${refId}`);
    assert.ok(events.some(e => e[0] === 'fx' && e[1] === 'show' && e[2] === domId), `arriveFx for ${refId}`);
  }

  // Click closed card link -> status shown, no focus/select
  events.length = 0;
  linkByCard('card-gone-50').dispatch('click');
  assert.deepEqual(events, []);
  const statusEl = block.querySelector(`[data-testid="${RECEIPT_CARD_JUMP_STATUS_TESTID}"]`);
  assert.equal(statusEl.hidden, false);
  assert.equal(statusEl.textContent, '해당 카드가 현재 보드에 열려 있지 않습니다.');

  // MemoryEvidence panel integration with openCard (ON)
  const openCard = runtime.receiptCardJumpOpen();
  assert.equal(typeof openCard, 'function');
  let closedPanel = false;
  const host = el('div');
  const panel = MemoryEvidence.mountEvidencePanel({
    el,
    host,
    request: async (action) => {
      if (action === 'state') {
        return {
          captures: [],
          rows: [
            { id: 'row-open', label: '열린 파일 근거', cardRef: { cardId: fileCard.id, kind: 'file', label: '정산표' } },
            { id: 'row-closed', label: '닫힌 카드 근거', cardRef: { cardId: 'card-closed-ev', kind: 'browser', label: '이전 페이지' } },
            { id: 'row-plain', label: '브라우저 텍스트만 있는 근거' },
          ],
          decisionMode: 'on',
        };
      }
      return {};
    },
    current: () => !closedPanel,
    close: () => { closedPanel = true; panel.remove(); },
    agentName: '하나',
    openCard,
  });
  await new Promise(resolve => setImmediate(resolve));

  const evLinks = panel.all(n => n.dataset?.egMemory === 'card-jump');
  assert.equal(evLinks.length, 2, 'only rows with structured card refs get a card-jump link (never plain text rows)');
  assert.equal(evLinks[0].getAttribute('aria-label'), '정산표 카드로 이동');
  assert.equal(evLinks[1].getAttribute('aria-label'), '이전 페이지 카드로 이동');

  // Clicking closed-card evidence link keeps panel open and updates role="status"
  evLinks[1].dispatch('click');
  assert.equal(closedPanel, false);
  const panelStatus = panel.all(n => n.dataset?.egMemory === 'status')[0];
  assert.equal(panelStatus.textContent, '해당 카드가 현재 보드에 열려 있지 않습니다.');

  // Clicking open-card evidence link jumps to card and closes panel
  events.length = 0;
  evLinks[0].dispatch('click');
  assert.equal(closedPanel, true);
  assert.ok(events.some(e => e[0] === 'focus' && e[1] === fileCard.id));
  assert.ok(events.some(e => e[0] === 'fx' && e[1] === 'show' && e[2] === fileCard.id));

  // Verify CSS class constant matches design token stylesheet
  assert.ok(RECEIPT_CARD_JUMP_LINK_CLASS.includes('egd-codex-receipt-link'));
});
