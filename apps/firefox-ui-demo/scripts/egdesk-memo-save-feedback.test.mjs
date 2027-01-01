import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

test('the memo says it is saved at each pause and once more on leaving, and a failure stays until a write succeeds', () => {
  const start = source.indexOf('  function bindMemoSaveFeedback(');
  assert.notEqual(start, -1);
  const end = source.indexOf('\n  }\n', start) + '\n  }'.length;
  const timers = new Map();
  let seq = 0;
  const bind = Function('setTimeout', 'clearTimeout', `${source.slice(start, end)}\nreturn bindMemoSaveFeedback;`)(
    callback => { timers.set(++seq, callback); return seq; }, id => timers.delete(id));
  const notice = { textContent: '', dataset: {}, setAttribute(name, value) { this[name] = value; } };
  const feedback = bind(notice, '처음');
  const contents = () => notice.textContent;
  feedback.finish();
  assert.equal(contents(), '', 'an untouched memo has no receipt');
  feedback.edit('되돌릴 글');
  feedback.edit('처음');
  feedback.finish();
  feedback.record('처음', true);
  assert.equal(contents(), '', 'undoing back to the saved text has no receipt');
  feedback.edit('첫 편집');
  feedback.record('첫 편집', true);
  assert.deepEqual([contents(), notice['aria-live'], timers.size], ['저장됨', 'off', 0], 'a pause says it quietly and it stays');
  feedback.edit('첫 편집을 이어서');
  assert.equal(contents(), '', 'the next letter is not saved yet');
  feedback.edit('첫 편집');
  feedback.finish();
  assert.deepEqual([contents(), notice['aria-live']], ['저장됨', 'polite']);
  feedback.record('첫 편집', true);
  assert.equal(seq, 1, 'an unrelated desk write cannot repeat the announcement');
  for (const callback of timers.values()) callback();
  assert.equal(contents(), '');

  feedback.edit('다음 편집');
  feedback.finish();
  assert.equal(contents(), '');
  feedback.record('첫 편집', true);
  assert.equal(contents(), '', 'an older snapshot cannot confirm this draft');
  feedback.record('다음 편집', false);
  assert.equal(contents(), '저장 실패');
  assert.equal(timers.size, 0);
  feedback.edit('다시 편집');
  feedback.finish();
  assert.equal(contents(), '저장 실패', 'typing does not dismiss an unresolved failure');
  feedback.record('다시 편집', true);
  assert.equal(contents(), '저장됨');
  feedback.clear();
  assert.equal(timers.size, 0);
});

test('only the memos in the written Desk snapshot receive its write result', async () => {
  const start = source.indexOf('  function persistDeskSession(');
  const end = source.indexOf('\n  }\n', start) + '\n  }'.length;
  const writes = [];
  const memo = id => ({ _noteMemoTextSave: (text, saved) => writes.push([id, text, saved]) });
  const roots = { first: memo('first'), second: memo('second') };
  let prefFailure = false;
  let journalResult = Promise.resolve({ stored: 'prefs' });
  const scope = {
    SurfaceState: { canPersistDeskSession: () => true },
    state: { surface: {}, codex: {} },
    document: { getElementById: id => id === 'egd-canvas-layer' ? {} : roots[id] },
    serializeDeskSnapshot: () => ({ cards: [{ id: 'first', type: 'memo', runtimeState: { text: '쓸 내용' } }] }),
    deskStoreSync: () => ({ saveDesk: () => journalResult }),
    writeSurfacePref: () => true,
    servicesRef: () => ({ prefs: { savePrefFile() { if (prefFailure) throw Error('write failed'); } } }),
    DESK_SESSION_PREF: 'desk',
  };
  const persist = Function(...Object.keys(scope), `
    let deskRecordStatus;
    function noteDeskRecord(saved) { return deskRecordStatus = { saved }; }
    ${source.slice(start, end)}
    return persistDeskSession;
  `)(...Object.values(scope));
  assert.equal(persist(), true);
  assert.deepEqual(writes.splice(0), [['first', '쓸 내용', true]]);

  prefFailure = true;
  assert.equal(persist(), false);
  assert.deepEqual(writes.splice(0), [['first', '쓸 내용', false]]);
  await journalResult;
  assert.deepEqual(writes, [], 'a fallback that did not write cannot confirm the memo');

  journalResult = Promise.resolve({ stored: 'both' });
  assert.equal(persist(), false);
  await journalResult;
  assert.deepEqual(writes, [['first', '쓸 내용', false]], 'a copy in the recovery record is not what the next start opens');
});
