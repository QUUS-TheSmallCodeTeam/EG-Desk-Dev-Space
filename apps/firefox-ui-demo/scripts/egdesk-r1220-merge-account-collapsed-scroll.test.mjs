import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

test('F13: 0x0 collapsed oldMessages with no prior memory does not persist bogus atBottom:true', () => {
  const start = surfaceSrc.indexOf('      // Until this draw sets its own intent, the carried state stays pending');
  const end = surfaceSrc.indexOf('      pendingMessageScroll = messageState ?', start);
  assert.ok(start >= 0 && end > start);
  const blockSrc = surfaceSrc.slice(start, end);

  const mem = new Map();
  const body = { _egdThreadScrollMemory: mem };
  const oldMessages = { dataset: { threadId: 't-new' }, scrollHeight: 0, clientHeight: 0 };
  const messageState = { threadId: 't-new', lastAnswerId: 'a1', top: 0, atBottom: true, anchor: null };
  new Function('body', 'oldMessages', 'pendingMessageScroll', 'messageState', blockSrc)(body, oldMessages, null, messageState);
  assert.equal(mem.has('t-new'), false, '0x0 collapsed log with no prior memory must not pollute _egdThreadScrollMemory');
});

test('F15: _egdThreadUnreadNotice prunes deleted thread IDs not present in threadsList', () => {
  const start = surfaceSrc.indexOf('        if (typeof body !== \'undefined\' && msgEl.dataset.threadId) {');
  const end = surfaceSrc.indexOf('\n        if (newMessageNotice) {', start);
  assert.ok(start >= 0 && end > start);
  const blockSrc = surfaceSrc.slice(start, end);

  const uMap = new Map([['deleted-room', { threadId: 'deleted-room', answerId: 'a0' }], ['alive-room', { threadId: 'alive-room', answerId: 'a1' }]]);
  const body = { _egdThreadUnreadNotice: uMap };
  const msgEl = { dataset: { threadId: 'alive-room' } };
  const threadsList = [{ id: 'alive-room' }];
  new Function('body', 'msgEl', 'newMessageNotice', 'threadsList', blockSrc)(body, msgEl, null, threadsList);
  assert.equal(uMap.has('deleted-room'), false, 'deleted room must be pruned from _egdThreadUnreadNotice');
});
