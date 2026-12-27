import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function between(startMarker, endMarker) {
  const s = surfaceSrc.indexOf(startMarker);
  assert.ok(s >= 0, `missing start marker: ${startMarker}`);
  const e = surfaceSrc.indexOf(endMarker, s + startMarker.length);
  assert.ok(e > s, `missing end marker: ${endMarker}`);
  return surfaceSrc.slice(s, e);
}

function makeFakeEl(tag, props = {}, ...children) {
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    className: props?.class || '',
    dataset: { ...(props?.data || {}) },
    hidden: Boolean(props?.hidden),
    props,
    isConnected: true,
    scrollHeight: 1000,
    scrollTop: 100,
    clientHeight: 400,
    children: [],
    parentNode: null,
    getBoundingClientRect: () => ({ top: 0, bottom: 400 }),
    appendChild(child) {
      if (!child) return child;
      if (typeof child === 'object') child.parentNode = this;
      this.children.push(child);
      return child;
    },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    fire(type, ev = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn({ stopPropagation() {}, ...ev });
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const out = [];
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = n => {
        for (const c of n.children || []) {
          if (c && typeof c === 'object') {
            if (cls && String(c.className || '').split(/\s+/).includes(cls)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    },
  };
  for (const ch of children.flat()) if (ch) node.appendChild(ch);
  return node;
}

function buildNewMessageButton(onClick) {
  const btn = makeFakeEl('button', { type: 'button', onclick: () => onClick() }, '새 메시지');
  btn.addEventListener('click', () => onClick());
  return makeFakeEl('div', { class: 'egd-codex-new-message-dock' }, btn);
}

function compileFullRenderNoticeBlock() {
  const block = between(
    '      const msgEl = body.querySelector(".egd-codex-messages");',
    '      else pendingMessageScroll = null; // no log drawn: nothing to carry',
  );
  // Strip rAF execution so we can drive syncJumpBottom / scroll synchronously.
  const wrapped = `
    let newMessageNotice = stateIn.newMessageNotice;
    let pendingMessageScroll = stateIn.pendingMessageScroll;
    let askRevealThreadId = null;
    const requestAnimationFrame = (fn) => { rafs.push(fn); };
    const deskIcon = () => el('svg', {});
    ${block}
    return {
      get newMessageNotice() { return newMessageNotice; },
      set newMessageNotice(v) { newMessageNotice = v; },
      get pendingMessageScroll() { return pendingMessageScroll; },
      msgEl,
    };
  `;
  return new Function(
    'body', 'activeThread', 'messageState', 'stateIn', 'rafs',
    'ChatHistoryView', 'buildCodexNewMessageButton', 'el',
    wrapped,
  );
}

test('returning A -> List -> A and A -> B -> A with zero new answers does not show a false new-message badge, while genuine unresolved notice in A survives B', () => {
  const runBlock = compileFullRenderNoticeBlock();
  const body = makeFakeEl('div');
  body._egdThreadScrollMemory = new Map([
    ['room-a', { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1', top: 120, atBottom: false, anchor: null }],
    ['room-b', { threadId: 'room-b', lastUserMessageId: 'ub1', lastAnswerId: 'b1', top: 50, atBottom: false, anchor: null }],
  ]);

  // Case 1 (7.1): A -> List (messageState=null) -> A with same lastAnswerId 'a1' -> NO false badge!
  const msgAFromList = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1' } });
  body.children = [msgAFromList];
  const r1 = runBlock(body, { id: 'room-a' }, null, { newMessageNotice: null, pendingMessageScroll: null }, [], ChatHistoryView, buildNewMessageButton, makeFakeEl);
  assert.equal(r1.newMessageNotice, null, 'A -> List -> A with zero new messages must NOT show new-message notice');

  // Case 2 (7.1): A -> B (messageState.lastAnswerId='b1') -> A (lastAnswerId='a1') -> NO false badge!
  const msgAFromB = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1' } });
  body.children = [msgAFromB];
  const messageStateFromB = { threadId: 'room-b', lastUserMessageId: 'ub1', lastAnswerId: 'b1', top: 50, atBottom: false, anchor: null };
  const r2 = runBlock(body, { id: 'room-a' }, messageStateFromB, { newMessageNotice: null, pendingMessageScroll: null }, [], ChatHistoryView, buildNewMessageButton, makeFakeEl);
  assert.equal(r2.newMessageNotice, null, 'A -> B -> A with zero new messages must NOT compare A against B lastAnswerId');

  // Case 3 (7.4): A receives genuine new answer 'a2' while reading above -> notice created -> visit B -> return to A (still 'a2') -> notice MUST be preserved!
  const msgANew = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a2' } });
  body.children = [msgANew];
  const messageStateA1 = { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1', top: 120, atBottom: false, anchor: null };
  const r3 = runBlock(body, { id: 'room-a' }, messageStateA1, { newMessageNotice: null, pendingMessageScroll: null }, [], ChatHistoryView, buildNewMessageButton, makeFakeEl);
  assert.deepEqual(r3.newMessageNotice, { threadId: 'room-a', messageId: 'a2' });
  body._egdThreadScrollMemory.set('room-a', { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a2', top: 120, atBottom: false, anchor: null });

  // Visit B (clears current single newMessageNotice because B has no new answers)
  const msgB = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-b', lastUserMessageId: 'ub1', lastAnswerId: 'b1' } });
  body.children = [msgB];
  const r4 = runBlock(body, { id: 'room-b' }, { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a2', top: 120, atBottom: false, anchor: null }, { newMessageNotice: r3.newMessageNotice, pendingMessageScroll: null }, [], ChatHistoryView, buildNewMessageButton, makeFakeEl);
  assert.equal(r4.newMessageNotice, null);

  // Return to A (still reading above at a2, never clicked or scrolled to bottom) -> unresolved notice MUST remain!
  const msgAReturn = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a2' } });
  body.children = [msgAReturn];
  const r5 = runBlock(body, { id: 'room-a' }, messageStateFromB, { newMessageNotice: r4.newMessageNotice, pendingMessageScroll: null }, [], ChatHistoryView, buildNewMessageButton, makeFakeEl);
  assert.deepEqual(
    r5.newMessageNotice,
    { threadId: 'room-a', messageId: 'a2' },
    'returning A -> B -> A must preserve A unresolved new-message notice until user reads bottom or clicks it',
  );
});

test('collapsed detached chat card (0x0 layout) is not falsely treated as atBottom', () => {
  const snapshotBlock = between(
    '      const messageState = pendingMessageScroll?.element === oldMessages || pendingMessageScroll?.orphan',
    '      pendingMessageScroll = messageState ? { element: null, orphan: true, state: messageState } : null;',
  );
  const body = makeFakeEl('div');
  body._egdThreadScrollMemory = new Map([
    ['room-a', { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1', top: 150, atBottom: false, anchor: null }],
  ]);
  const collapsedOld = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1' } });
  collapsedOld.scrollHeight = 0;
  collapsedOld.scrollTop = 0;
  collapsedOld.clientHeight = 0;

  const evalSnapshot = new Function(
    'body', 'oldMessages', 'pendingMessageScroll', 'ChatHistoryView',
    `${snapshotBlock}\nreturn messageState;`,
  );
  const sampled = evalSnapshot(body, collapsedOld, null, ChatHistoryView);
  assert.equal(
    sampled.atBottom,
    false,
    'collapsed 0x0 log must preserve prior atBottom:false instead of computing 0-0-0 < 24 as true',
  );
  assert.equal(sampled.top, 150);
});

test('incremental lifecycle new-message dock hides jump-bottom dock and clears on manual scroll to bottom', () => {
  const fullBlock = between(
    '      const msgEl = body.querySelector(".egd-codex-messages");',
    '      else pendingMessageScroll = null; // no log drawn: nothing to carry',
  );
  const incBlock = between(
    '          if (wasAtBottom) {\n            liveMsgEl.scrollTop = liveMsgEl.scrollHeight;',
    '          taskAnswerReveal.afterRender();',
  );
  const body = makeFakeEl('div');
  const msgEl = makeFakeEl('div', { class: 'egd-codex-messages', data: { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1' } });
  msgEl.scrollHeight = 1000;
  msgEl.scrollTop = 100;
  msgEl.clientHeight = 400;
  body.children = [msgEl];
  const rafs = [];
  const session = new Function(
    'body', 'activeThread', 'messageState', 'rafs', 'ChatHistoryView', 'buildCodexNewMessageButton', 'el',
    `let newMessageNotice = null;
     let pendingMessageScroll = null;
     let askRevealThreadId = null;
     const requestAnimationFrame = (fn) => { rafs.push(fn); };
     const deskIcon = () => el('svg', {});
     function runFull() { ${fullBlock} }
     function runInc(liveMsgEl, wasAtBottom, prevLastAnswerId, nextLastAnswerId) { ${incBlock} }
     return { runFull, runInc, get notice() { return newMessageNotice; } };`,
  )(
    body,
    { id: 'room-a' },
    { threadId: 'room-a', lastUserMessageId: 'u1', lastAnswerId: 'a1', top: 100, atBottom: false, anchor: null },
    rafs,
    ChatHistoryView,
    buildNewMessageButton,
    makeFakeEl,
  );
  session.runFull();
  rafs.forEach(fn => fn());
  const jumpDock = msgEl.querySelector('.egd-codex-jump-bottom-dock');
  assert.ok(jumpDock, 'jump-bottom dock exists');
  assert.equal(jumpDock.hidden, false, 'jump-bottom dock visible when >160px from bottom and no new-message notice');

  // Now incremental lifecycle adds new answer 'a2' while reading above!
  session.runInc(msgEl, false, 'a1', 'a2');

  const newDock = msgEl.querySelector('.egd-codex-new-message-dock');
  assert.ok(newDock, 'incremental lifecycle appended new-message dock');
  assert.equal(jumpDock.hidden, true, 'jump-bottom dock must hide immediately when incremental new-message dock appears');

  // User manually scrolls to bottom -> new-message dock MUST be removed!
  msgEl.scrollTop = 600;
  msgEl.fire('scroll');
  assert.equal(
    msgEl.querySelector('.egd-codex-new-message-dock'),
    null,
    'manual scroll to bottom must remove incrementally added new-message dock',
  );
  assert.equal(session.notice, null, 'manual scroll to bottom must clear newMessageNotice state');
});
