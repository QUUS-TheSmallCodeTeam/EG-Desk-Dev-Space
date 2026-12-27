import test from 'node:test';
import assert from 'node:assert/strict';

import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';

function makeBriefDom({ execCommand = undefined } = {}) {
  class Node {
    constructor(tag) {
      this.tagName = String(tag || 'div').toLowerCase();
      this.children = [];
      this.attrs = new Map();
      this.dataset = {};
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this._text = '';
      this.parentNode = null;
      this.isConnected = true;
    }
    get className() { return this.attrs.get('class') || ''; }
    set className(v) { this.attrs.set('class', String(v || '')); }
    get textContent() { return this.children.length ? this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('') : this._text; }
    set textContent(v) { this.children = []; this._text = String(v ?? ''); }
    setAttribute(k, v) { this.attrs.set(String(k), String(v)); if (k === 'hidden') this.hidden = true; }
    getAttribute(k) { return this.attrs.has(String(k)) ? this.attrs.get(String(k)) : null; }
    removeAttribute(k) { this.attrs.delete(String(k)); if (k === 'hidden') this.hidden = false; }
    appendChild(c) {
      if (c && typeof c === 'object') { c.parentNode = this; c.isConnected = true; }
      this.children.push(c);
      return c;
    }
    replaceChildren(...nodes) {
      for (const old of this.children) if (old && typeof old === 'object') old.parentNode = null;
      this.children = [];
      this._text = '';
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
        this.isConnected = false;
      }
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatch(type, detail = {}) {
      const ev = { type, target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...detail };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
    }
    dispatchEvent(ev) {
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
      return true;
    }
    select() { doc.activeElement = this; }
    focus() { doc.activeElement = this; }
    contains(target) {
      if (target === this) return true;
      return this.children.some((c) => c && typeof c === 'object' && typeof c.contains === 'function' && c.contains(target));
    }
    querySelectorAll(sel) {
      const out = [];
      const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      const visit = (n) => {
        for (const c of n.children || []) {
          if (!c || typeof c !== 'object') continue;
          if (m && c.dataset?.testid === m[1]) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const docListeners = new Map();
  const doc = {
    body: new Node('body'),
    activeElement: null,
    visibilityState: 'visible',
    createElement: (tag) => new Node(tag),
    createElementNS: (_ns, tag) => new Node(tag),
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(fn); },
    removeEventListener(t, fn) { docListeners.get(t)?.delete(fn); },
    dispatch(t, ev = {}) { for (const fn of [...(docListeners.get(t) || [])]) fn({ type: t, stopPropagation() {}, preventDefault() {}, ...ev }); },
  };
  if (execCommand !== undefined) doc.execCommand = execCommand;
  return doc;
}

function makeFakeTimers() {
  const map = new Map();
  let nextId = 1;
  return {
    map,
    setTimeout(fn, ms) { const id = nextId++; map.set(id, { fn, ms }); return id; },
    clearTimeout(id) { map.delete(id); },
    fire(id) {
      const entry = map.get(id);
      if (!entry) return false;
      map.delete(id);
      entry.fn();
      return true;
    },
    fireAll() {
      for (const [id, entry] of [...map.entries()]) {
        map.delete(id);
        entry.fn();
      }
    },
  };
}

const sampleBrief = (id = 'b-copy-test') => ({
  id,
  title: 'Copy Verification Brief',
  blocks: [
    { id: 'code-a', type: 'code', title: 'Block A', content: 'const a = 1;' },
    { id: 'code-b', type: 'code', title: 'Block B', content: 'const b = 2;' },
  ],
});

test('BriefRenderer copy: missing API, sync throw, execCommand false/throw, and permission denial never claim success or leak textarea', async () => {
  // 1. Neither clipboard nor execCommand -> no false success
  const timers1 = makeFakeTimers();
  const doc1 = makeBriefDom();
  const view1 = createVisualBriefView({
    document: doc1,
    window: { navigator: {}, setTimeout: timers1.setTimeout, clearTimeout: timers1.clearTimeout },
    brief: sampleBrief('b-no-api'),
  });
  const codeBtn1 = view1.element.querySelectorAll('[data-testid="vbrief-code-copy"]')[0];
  const mdBtn1 = view1.element.querySelector('[data-testid="vbrief-copy-md"]');
  codeBtn1.dispatch('click');
  mdBtn1.dispatch('click');
  await Promise.resolve();
  assert.equal(codeBtn1.dataset.copied, undefined, 'missing API must not mark code copied');
  assert.equal(codeBtn1.textContent, '복사');
  assert.equal(mdBtn1.dataset.copied, undefined, 'missing API must not mark markdown copied');
  assert.equal(mdBtn1.textContent, '마크다운 복사');
  assert.equal(timers1.map.size, 0, 'failed copies must not schedule timers');

  // 2. writeText throws synchronously + execCommand throws -> no false success and textarea removed in finally
  const timers2 = makeFakeTimers();
  const doc2 = makeBriefDom({
    execCommand: () => { throw new Error('execCommand crashed'); },
  });
  const view2 = createVisualBriefView({
    document: doc2,
    window: {
      navigator: { clipboard: { writeText: () => { throw new Error('sync throw'); } } },
      setTimeout: timers2.setTimeout,
      clearTimeout: timers2.clearTimeout,
    },
    brief: sampleBrief('b-throw'),
  });
  const codeBtn2 = view2.element.querySelectorAll('[data-testid="vbrief-code-copy"]')[0];
  codeBtn2.dispatch('click');
  await Promise.resolve();
  assert.equal(codeBtn2.dataset.copied, undefined);
  assert.equal(doc2.body.children.length, 0, 'temporary textarea must be cleaned up even when execCommand throws');

  // 3. Explicit permission denial (NotAllowedError) must NOT fall back to execCommand
  let execCalls = 0;
  const timers3 = makeFakeTimers();
  const doc3 = makeBriefDom({
    execCommand: () => { execCalls += 1; return true; },
  });
  const permErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
  const view3 = createVisualBriefView({
    document: doc3,
    window: {
      navigator: { clipboard: { writeText: () => Promise.reject(permErr) } },
      setTimeout: timers3.setTimeout,
      clearTimeout: timers3.clearTimeout,
    },
    brief: sampleBrief('b-denied'),
  });
  const codeBtn3 = view3.element.querySelectorAll('[data-testid="vbrief-code-copy"]')[0];
  codeBtn3.dispatch('click');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(execCalls, 0, 'NotAllowedError must not bypass with execCommand');
  assert.equal(codeBtn3.dataset.copied, undefined);

  // 4. execCommand returns false -> no false success and textarea cleaned up
  const timers4 = makeFakeTimers();
  const doc4 = makeBriefDom({ execCommand: () => false });
  const view4 = createVisualBriefView({
    document: doc4,
    window: { navigator: {}, setTimeout: timers4.setTimeout, clearTimeout: timers4.clearTimeout },
    brief: sampleBrief('b-false'),
  });
  const codeBtn4 = view4.element.querySelectorAll('[data-testid="vbrief-code-copy"]')[0];
  codeBtn4.dispatch('click');
  await Promise.resolve();
  assert.equal(codeBtn4.dataset.copied, undefined);
  assert.equal(doc4.body.children.length, 0);
});

test('BriefRenderer copy: per-button timers do not stomp re-clicks or unrelated timers, and destroy/menu-close blocks late fallback', async () => {
  // 1. Button A clicked twice: first timer must NOT clear second click's copied state; save-memo timer untouched
  const timers = makeFakeTimers();
  const doc = makeBriefDom();
  const view = createVisualBriefView({
    document: doc,
    window: {
      navigator: { clipboard: { writeText: () => Promise.resolve(undefined) } },
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
    },
    onSaveAsMemo: () => true,
    brief: sampleBrief('b-timers'),
  });
  const [btnA, btnB] = view.element.querySelectorAll('[data-testid="vbrief-code-copy"]');
  const memoBtn = view.element.querySelector('[data-testid="vbrief-save-memo"]');

  memoBtn.dispatch('click');
  assert.equal(memoBtn.dataset.saved, 'true');
  const memoTimerId = [...timers.map.keys()][0];

  btnA.dispatch('click');
  await Promise.resolve();
  assert.equal(btnA.dataset.copied, 'true');
  const firstATimerId = [...timers.map.keys()].find((id) => id !== memoTimerId);

  // Second click on A cancels first timer for A only, leaves memo timer intact
  btnA.dispatch('click');
  await Promise.resolve();
  assert.equal(timers.map.has(memoTimerId), true, 'second copy on A must not cancel memo save timer');
  assert.equal(timers.map.has(firstATimerId), false, 'second copy on A cancels first reset timer for A');
  assert.equal(btnA.dataset.copied, 'true');

  // Click B -> A's second timer remains active and expires independently
  btnB.dispatch('click');
  await Promise.resolve();
  assert.equal(btnB.dataset.copied, 'true');
  assert.equal(timers.map.size, 3, 'memo, A, and B each hold their own timer');

  // 2. Late rejection after destroy() or menu close must NOT run execCommand fallback or schedule timers
  let fallbackCalls = 0;
  let rejectPending = null;
  const timers2 = makeFakeTimers();
  const doc2 = makeBriefDom({ execCommand: () => { fallbackCalls += 1; return true; } });
  const view2 = createVisualBriefView({
    document: doc2,
    window: {
      navigator: { clipboard: { writeText: () => new Promise((_res, rej) => { rejectPending = rej; }) } },
      setTimeout: timers2.setTimeout,
      clearTimeout: timers2.clearTimeout,
    },
    brief: sampleBrief('b-destroy'),
  });
  view2.element.querySelectorAll('[data-testid="vbrief-code-copy"]')[0].dispatch('click');
  view2.destroy();
  rejectPending(new Error('transient error'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(fallbackCalls, 0, 'destroyed view must never execute late clipboard fallback');
  assert.equal(timers2.map.size, 0, 'destroyed view must never schedule post-destroy timers');

  // 3. Menu closed via Escape before copy-md rejects -> no late execCommand fallback
  let rejectMd = null;
  let mdFallbackCalls = 0;
  const timers3 = makeFakeTimers();
  const doc3 = makeBriefDom({ execCommand: () => { mdFallbackCalls += 1; return true; } });
  const view3 = createVisualBriefView({
    document: doc3,
    window: {
      navigator: { clipboard: { writeText: () => new Promise((_res, rej) => { rejectMd = rej; }) } },
      setTimeout: timers3.setTimeout,
      clearTimeout: timers3.clearTimeout,
    },
    brief: sampleBrief('b-menu-close'),
  });
  view3.element.querySelector('[data-testid="vbrief-more-menu-btn"]').dispatch('click');
  view3.element.querySelector('[data-testid="vbrief-copy-md"]').dispatch('click');
  doc3.dispatch('keydown', { key: 'Escape' });
  rejectMd(new Error('clipboard failure'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(mdFallbackCalls, 0, 'closed menu must suppress late markdown fallback');

  // 4. Late copy fulfillment must NOT overwrite newer HTML export srLive announcement
  let resolveSlowCopy = null;
  const timers4 = makeFakeTimers();
  const doc4 = makeBriefDom();
  const view4 = createVisualBriefView({
    document: doc4,
    window: {
      navigator: { clipboard: { writeText: () => new Promise((res) => { resolveSlowCopy = res; }) } },
      setTimeout: timers4.setTimeout,
      clearTimeout: timers4.clearTimeout,
    },
    onExportHtml: () => {},
    brief: sampleBrief('b-sr-order'),
  });
  view4.element.querySelectorAll('[data-testid="vbrief-code-copy"]')[0].dispatch('click');
  view4.element.querySelector('[data-testid="vbrief-export-html"]').dispatch('click');
  const srLive4 = view4.element.querySelector('[data-testid="vbrief-sr-live"]');
  assert.equal(srLive4.textContent, 'HTML 파일로 내보냈습니다.');
  resolveSlowCopy(undefined);
  await Promise.resolve();
  assert.equal(srLive4.textContent, 'HTML 파일로 내보냈습니다.', 'stale copy must not overwrite newer export announcement');
});

test('BriefRenderer updateBrief with invalid brief does not mutate currentHistory before validation', () => {
  const doc = makeBriefDom();
  const view = createVisualBriefView({
    document: doc,
    brief: sampleBrief('b-valid'),
    history: [
      { id: 'b-valid', title: 'Valid Brief' },
      { id: 'b-prev', title: 'Previous Brief' },
    ],
  });
  const res = view.updateBrief(
    { title: '', blocks: [] },
    {
      history: [
        { id: 'b-corrupt-1', title: 'Corrupt History Entry' },
        { id: 'b-corrupt-2', title: 'Corrupt History Entry 2' },
      ],
    },
  );
  assert.equal(res.ok, false);
  // Re-render current brief without passing history -> history menu must still reflect original history, not corrupt one
  view.setHostMode('side-dock');
  const histLabels = view.element.querySelectorAll('[data-testid="vbrief-history-item"]').map((n) => n.textContent);
  assert.equal(histLabels.some((t) => t.includes('Corrupt History Entry')), false, 'invalid updateBrief must not mutate currentHistory');
});
