import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const section = (from, to) => { const start = surface.indexOf(from), end = surface.indexOf(to, start); assert.ok(start >= 0 && end > start, from); return surface.slice(start, end); };

test('opening the room or the card again does not cut off the project read a message on its way waits for', async () => {
  const reads = [], codex = { activeThreadId: 'dm', threads: [{ id: 'dm', messages: [] }], threadDrafts: { dm: '질문' }, threadDraftRevisions: { dm: 0 } };
  const scope = () => { const controller = new AbortController(); let ended = false; return { signal: controller.signal, abort: () => controller.abort(), finish() { ended = true; }, current: () => !ended }; };
  const none = { roomId: 'dm', status: 'none' }, defaults = new Map();
  const bridge = vm.runInNewContext(`({ ${section('      async readRoomProjectDefault(', '      invalidateRoomProjectDefaults(')}${section('      async prepareRoomProjectSend(', '      async saveRoomProjectDefault(')} })`, {
    state: { codex }, ChatState: { clientThreadBinding: thread => thread?.id, snapshotChatDraft: (thread, text, revision) => ({ text, revision }), chatDraftMatches: (thread, text, revision, draft) => text === draft.text && revision === draft.revision },
    getCodexThreadById: (current, id) => current.threads.find(thread => thread.id === id), updateThreadById: (id, update) => { codex.threads = codex.threads.map(update); }, emit() {},
    chatRoomProjectDefaults: defaults, chatRoomProjectState: thread => defaults.get(thread?.id), chatProjectDraftActions: new Map(), chatRequestProjectSelection: () => ({ target: null }),
    normalizeChatRoomProjectDefault: value => value, chatRoomProjectTargetsMatch: () => true, chatRoomProjectExpectation: value => ({ roomId: value.roomId }), CHAT_ROOM_PROJECT_UNAVAILABLE: '기본 프로젝트', CHAT_REQUEST_PROJECT_INVALID: '실행 프로젝트',
    watchMemoRead: () => ({ current: () => true, release() {} }), window: { setTimeout: () => 0, clearTimeout() {} },
    fetchJson: (path, { signal }) => new Promise((resolve, reject) => { reads.push(() => resolve({ ok: true, result: none })); signal.addEventListener('abort', () => reject(new Error('aborted'))); }),
  }, { filename: 'surface' });
  bridge.createProjectScope = scope;
  const earlier = bridge.readRoomProjectDefault('dm', { force: true }).catch(error => error.message);
  const send = bridge.prepareRoomProjectSend('dm', none);
  assert.equal(await earlier, 'aborted', 'the send itself still reads anew');
  const opened = bridge.refreshRoomProjectDefault('dm');
  for (const answer of reads) answer();
  assert.equal((await send)?.roomId, 'dm', 'the message goes out');
  await opened; assert.equal(reads.length, 2);
  const plain = bridge.readRoomProjectDefault('dm', { force: true }).catch(error => error.message);
  const newer = bridge.refreshRoomProjectDefault('dm');
  for (const answer of reads) answer();
  assert.equal(await plain, 'aborted', 'with nothing on its way the newest read still wins');
  await newer; assert.equal(codex.threads[0].sendError, undefined);
});
