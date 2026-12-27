// A new room of several shows the engine that answers in it; a room that is already there keeps the faces it has.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readSurfaceSource } from './egdesk-surface-source.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { classifyBoardDelivery } from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const surface = readSurfaceSource();
const cut = (from, to) => { const start = surface.indexOf(from), end = surface.indexOf(to, start); assert.ok(start > 0 && end > start, from); return surface.slice(start, end); };
const engines = [{ id: 'codex', label: 'Codex', status: 'ready' }, { id: 'claude', label: 'Claude', status: 'ready' }, { id: 'antigravity', label: 'Antigravity', status: 'ready' }];

function world(codex = {}) {
  const state = { codex: { engines, authStatus: null, recentEngineId: null, profileEngines: null, chatCapabilities: [], threads: [], threadNonce: 0, threadDrafts: {}, ...codex } }, saved = [];
  let made = 0;
  const bridge = new Function('state', 'ChatState', 'SELF_MEMBER', 'createCodexThread', 'emit', 'getCodexThreadById', 'updateThreadById', 'saveBoardMembers',
    `${cut('  function roomEngineName(thread) {', '\n\n')}
    return { ${cut('      createThread(type = \'dm\', options = {}) {', '      // A room of several opens with the')} ${cut('      setThreadEngine(threadId, engineId) {', '      // Model and effort apply per turn')} };`)(
    state, ChatState, '나', (type, title, _text, options) => ({ id: `t${++made}`, type, title, messages: [], participantRoles: Object.fromEntries(options.participants.map((name, i) => [name, i ? 'member' : 'owner'])), ...options }),
    () => {}, (all, id) => all.threads.find(row => row.id === id) || null, (id, change) => { state.codex.threads = state.codex.threads.map(row => (row.id === id ? change(row) : row)); }, id => saved.push(id));
  return { state, bridge, saved, room: () => state.codex.threads[0] };
}

test('the first face of a new room of several is the engine that answers there', () => {
  for (const [codex, options, face] of [[{}, {}, 'Codex'], [{ recentEngineId: 'claude' }, {}, 'Claude'], [{ recentEngineId: 'antigravity' }, {}, 'Antigravity'],
    [{}, { engineId: 'claude' }, 'Claude'], [{ recentEngineId: 'claude' }, { engineId: 'codex' }, 'Codex'],
    [{ profileEngines: { p1: 'claude' } }, { profileEnabled: true, agentProfileId: 'p1' }, 'Claude'],
    [{ recentEngineId: 'claude', engines: [engines[0], { id: 'claude', label: 'Claude', status: 'disabled' }] }, {}, 'Codex']]) {
    const w = world(codex);
    w.bridge.createThread('group', options);
    assert.deepEqual(w.room().participants, ['나', face], JSON.stringify([codex.recentEngineId, options]));
    // createRoomOfSeveral writes the chosen engine into the room right after
    const room = { ...w.room(), ...(options.engineId ? { engineId: options.engineId } : {}) };
    assert.equal({ codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity' }[ChatState.chatThreadEngineId(room, w.state.codex)], face);
    assert.match(w.room().title, /^대화 \d+$/);
  }
});

test('a room for two is named as before', () => {
  const w = world({ recentEngineId: 'claude' });
  w.bridge.createThread('dm');
  assert.deepEqual([w.room().participants, w.room().title], [['나', 'Claude'], 'Claude 1']);
});

test('before anything is said, choosing another engine changes that face; other faces, and rooms that have begun, stay', () => {
  const w = world();
  w.bridge.createThread('group');
  const first = w.room();
  w.state.codex.threads = [{ ...first, participants: ['나', 'Codex', '검증 담당'], participantRoles: { 나: 'owner', Codex: 'admin', '검증 담당': 'member' }, participantAgents: { '검증 담당': { profileId: 'v' } } }];
  w.bridge.setThreadEngine(first.id, 'claude');
  assert.deepEqual([w.room().participants, w.room().participantRoles, w.room().participantAgents, w.room().engineId],
    [['나', 'Claude', '검증 담당'], { 나: 'owner', Claude: 'admin', '검증 담당': 'member' }, { '검증 담당': { profileId: 'v' } }, 'claude']);
  assert.deepEqual(w.saved, [first.id]);
  // an Agent the person named Codex is not the engine; a face that is not the engine's is left alone; a begun room does not change its engine at all
  for (const row of [{ participants: ['나', 'Codex'], participantAgents: { Codex: { profileId: 'mine' } } }, { participants: ['나', '검증 담당'] }, { participants: ['나', 'Codex'], conversationId: 'c1', engineId: 'codex' }]) {
    const kept = world();
    kept.state.codex.threads = [{ id: 'k', type: 'group', title: '대화 1', messages: [], participantRoles: {}, ...row }];
    kept.bridge.setThreadEngine('k', 'claude');
    assert.deepEqual([kept.room().participants, kept.saved], [row.participants, []], JSON.stringify(row));
  }
});

test('an older room that says Codex while Claude answers is not rewritten when it is opened', () => {
  assert.equal(surface.split('roomFacePatch(').length - 1, 2, 'its definition and the choice of an engine, nowhere else');
});

test('the face a new room begins with answers when it is called by name', () => {
  const call = (face, engine) => classifyBoardDelivery({ message: `@${face} 확인해 줘`, members: [{ kind: 'person', label: '나' }, { kind: 'agent', label: face }], engine });
  assert.deepEqual([call('Claude', 'claude').route, call('Claude', 'claude').explicitEngine], ['room', true]);
  assert.equal(call('Codex', 'claude').code, 'BOARD_UNRESOLVED_ADDRESS', 'what the wrong face led to');
});
