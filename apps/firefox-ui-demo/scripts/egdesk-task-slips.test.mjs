// The task list as slips on a cord: what each slip looks like comes from the same view the list is drawn from, and the cords from the plan's own order.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { boardsAtWork, slipCords, slipState, taskSlips, waitLooksAt } from '../overlay/resources/EGDeskTaskSlips.sys.mjs';

const after = (taskId, status = 'waiting') => ({ gateId: `after-${taskId}`, kind: 'task', status, taskId });
const task = (taskId, status, gates = [], more = {}) => ({ taskId, status, approvalRequested: false, gates, ...more });
const boardOf = (tasks, approvals = []) => ({ seen: 1, graphs: [{ graphId: 'g', order: 1, boardId: 'b', titles: {}, planTitle: null, approvals, scope: null,
  graph: { graphId: 'g', runId: 'r', activated: true, cancelRequested: false, recoveryHold: false, tasks } }] });
const slipsOf = (tasks, approvals) => { const board = boardOf(tasks, approvals); return taskSlips(ChatState.taskBoardView(board), board)[0]; };

test('a slip is what the list says: done, running, mine, waiting, failed, stopped; a state nobody knows is not dressed up as one of them', () => {
  const { slips } = slipsOf([
    task('a', 'completed'), task('b', 'running', [after('a', 'satisfied')]), task('c', 'waiting-on-dependency', [after('b')]),
    task('d', 'waiting-on-dependency', [after('a', 'satisfied'), { gateId: 'pick', kind: 'userAction', status: 'waiting', label: '한 곳 고르기' }]),
    task('e', 'approval-required', [{ gateId: 'ok', kind: 'approval', status: 'waiting', requested: true }], { approvalRequested: true }),
    task('f', 'failed'), task('g', 'cancelled'), task('h', 'something-new'),
  ], [{ approvalId: 'ap', taskId: 'e', status: 'pending' }]);
  assert.deepEqual(slips.map(slip => slip.state), ['done', 'running', 'waiting', 'mine', 'mine', 'failed', 'stopped', 'unknown']);
  assert.equal(slipState(null), 'unknown');
});

test('only the step right after an unfinished one is tucked under it', () => {
  const { slips } = slipsOf([task('a', 'completed'), task('b', 'queued', [after('a', 'satisfied')]), task('c', 'waiting-on-dependency', [after('b')]), task('d', 'waiting-on-dependency', [after('b')])]);
  assert.deepEqual(slips.map(slip => slip.tucked), [false, false, true, false], 'd waits for b too, but does not lie next to it');
});

test('steps in a row hang on one cord; a branch gets its own, and a step with no part in it is only passed by', () => {
  const row = slipCords([{ taskId: 'a', after: [] }, { taskId: 'b', after: ['a'] }, { taskId: 'c', after: ['b'] }]);
  assert.equal(row.lanes, 1);
  assert.deepEqual(row.parts.map(parts => parts.map(part => part.part)), [['start'], ['end', 'start'], ['end']]);
  const fork = slipCords([{ taskId: 'a', after: [] }, { taskId: 'b', after: ['a'] }, { taskId: 'x', after: [] }, { taskId: 'c', after: ['b'] }, { taskId: 'd', after: ['a'] }]);
  assert.equal(fork.lanes, 2);
  const cordOf = from => fork.parts.map(parts => parts.find(part => part.from === from)?.part ?? null);
  assert.deepEqual(cordOf('a'), ['start', 'tee', 'through', 'through', 'end']);
  assert.deepEqual(cordOf('b'), [null, 'start', 'through', 'end', null]);
  for (const parts of fork.parts) assert.equal(new Set(parts.map(part => part.lane)).size, parts.length, 'two cords never run in one lane');
  assert.deepEqual(slipCords([{ taskId: 'a', after: ['gone', 'a'] }]), { lanes: 0, parts: [[]] }, 'a step outside the list ties nothing');
});

test('a sign-in looks at a page of that site and nothing else, a file at the card of that folder', () => {
  const login = { kind: 'oauth', origin: 'https://bank.example.com' }, page = uri => ({ id: 'w', _browserState: { uri } });
  assert.equal(waitLooksAt(login, page('https://bank.example.com/login?next=1')), true);
  for (const other of ['https://bank.example.com.evil.example', 'http://bank.example.com/', 'https://example.com/', 'about:blank', undefined]) assert.equal(waitLooksAt(login, page(other)), false, String(other));
  assert.equal(waitLooksAt({ kind: 'oauth' }, page(undefined)), false, 'two unknowns are not the same site');
  assert.equal(waitLooksAt({ kind: 'file', root: 'r1' }, { _fileRecord: { root: 'r1' } }), true);
  assert.equal(waitLooksAt({ kind: 'file', root: 'r1' }, { _fileRecord: { root: 'r2' } }), false);
  assert.equal(waitLooksAt({ kind: 'userAction', label: 'x' }, page('https://bank.example.com/')), false);
});

test('what goes on at a Board comes from its talks and its steps; a Board with nothing going on is not named', () => {
  const pick = { gateId: 'pick', kind: 'userAction', status: 'waiting', label: '한 곳 고르기' };
  const at = (boardId, tasks) => ({ ...boardOf(tasks).graphs[0], graphId: `g-${boardId}`, boardId });
  const board = { seen: 4, graphs: [at('running', [task('a', 'running')]), at('both', [task('a', 'running'), task('b', 'waiting-on-dependency', [pick])]),
    at('over', [task('a', 'completed'), task('b', 'failed'), task('c', 'queued')]), at(null, [task('a', 'running')])] };
  const now = boardsAtWork([{ boardId: 'talk', waits: false }, { boardId: 'over', waits: true }, { boardId: null, waits: true }], ChatState.taskBoardView(board), board);
  assert.deepEqual(Object.fromEntries(now), { talk: { working: true }, over: { waits: true }, running: { working: true }, both: { working: true, waits: true } });
  assert.equal(boardsAtWork([], null, null).size, 0);
});

test('a board distinguishes a question from approval and leaves mixed waits general', () => {
  const status = (...reasons) => boardsAtWork(reasons.map(waits => ({ boardId: 'b', waits })), null, null).get('b');
  assert.deepEqual(status('question', false, 'question'), { waits: true, waitingFor: 'question', working: true });
  assert.deepEqual(status('approval'), { waits: true, waitingFor: 'approval' });
  for (const reasons of [['approval', 'question'], ['question', 'approval', 'question'], [true, 'question'], ['approval', true]]) {
    assert.deepEqual(status(...reasons), { waits: true });
  }
});
