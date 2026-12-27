import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

function extractFn(name) {
  const sig = `    function ${name}(`;
  const start = surfaceSrc.indexOf(sig);
  assert.ok(start >= 0, `missing function ${name}`);
  const openBrace = surfaceSrc.indexOf('{', start);
  let depth = 0;
  for (let i = openBrace; i < surfaceSrc.length; i += 1) {
    if (surfaceSrc[i] === '{') depth += 1;
    else if (surfaceSrc[i] === '}') {
      depth -= 1;
      if (depth === 0) return surfaceSrc.slice(start, i + 1);
    }
  }
  assert.fail(`unclosed function ${name}`);
}

test('F5: boardNoticeAfterLateStart preserves CPU pressure and unknown-status guidance suffixes', () => {
  const notice = {
    unknown: true,
    requestId: 'req-1',
    groups: [
      ['접수', ['선행자']],
      ['보류', ['분석가']],
      ['CPU 포화로 미실행', ['과부하자']],
      ['접수 미확인', ['확인필요']],
    ],
    recipients: [
      { profileId: 'p1', label: '선행자', group: '접수' },
      { profileId: 'p2', label: '분석가', group: '보류' },
      { profileId: 'p3', label: '과부하자', group: 'CPU 포화로 미실행' },
      { profileId: 'p4', label: '확인필요', group: '접수 미확인' },
    ],
    text: '접수: 선행자 · 보류: 분석가 · CPU 포화로 미실행: 과부하자 · 접수 미확인: 확인필요',
  };

  const next = BoardThread.boardNoticeAfterLateStart(notice, 'req-1~p2', '분석가', 'p2');
  assert.ok(next, 'notice must remain because CPU pressure and unknown entries remain');
  assert.match(next.text, /접수: 선행자, 분석가/);
  assert.match(next.text, /자동으로 시작하지 않습니다\. CPU 사용량이 줄면 미실행 Agent만 다시 @로 불러 주세요\./);
  assert.match(next.text, /같은 요청을 다시 보내기 전에 활동 기록을 확인하세요\./);

  const legacyNext = BoardThread.boardNoticeAfterLateStart({
    unknown: true,
    requestId: 'req-1',
    groups: notice.groups,
    text: notice.text,
  }, 'req-1~p2', '분석가');
  assert.ok(legacyNext);
  assert.match(legacyNext.text, /접수: 선행자, 분석가/);
  assert.match(legacyNext.text, /자동으로 시작하지 않습니다\. CPU 사용량이 줄면 미실행 Agent만 다시 @로 불러 주세요\./);
  assert.match(legacyNext.text, /같은 요청을 다시 보내기 전에 활동 기록을 확인하세요\./);
});

test('F6: reconcileLateBoardLead rejects non-group rooms and mismatched clientThreadId/roomClientThreadId', () => {
  const src = extractFn('reconcileLateBoardLead');
  const dmRoom = {
    id: 'dm-1',
    type: 'dm',
    clientBindingId: 'bind-dm-1',
    boardRoutes: { lead1: { status: 'deferred', code: BoardThread.BOARD_PEER_TURN_WAIT, requestId: 'req-1' } },
  };
  const groupRoom = {
    id: 'g-1',
    type: 'group',
    clientBindingId: 'bind-g-1',
    boardRoutes: { lead1: { status: 'deferred', code: BoardThread.BOARD_PEER_TURN_WAIT, requestId: 'req-1' } },
  };
  const threads = [dmRoom, groupRoom];
  const state = { codex: { threads } };
  const ChatState = { clientThreadBinding: (t) => t.clientBindingId };
  const reconcileLateBoardLead = new Function(
    'state', 'getCodexThreadById', 'updateThreadById', 'BoardThread', 'ChatState',
    `${src}\nreturn reconcileLateBoardLead;`,
  )(
    state,
    (codex, id) => codex.threads.find(t => t.id === id) || null,
    (id, fn) => { state.codex.threads = state.codex.threads.map(t => (t.id === id ? fn(t) : t)); },
    BoardThread,
    ChatState,
  );

  // DM room must be rejected.
  assert.equal(
    reconcileLateBoardLead({ requestId: 'req-1', clientThreadId: 'bind-dm-1', details: { board: { profileId: 'lead1', label: 'Lead' } } }, { localThreadId: 'dm-1' }),
    false,
  );
  assert.equal(state.codex.threads.find(t => t.id === 'dm-1').boardRoutes.lead1.status, 'deferred');

  // Group room with wrong event.clientThreadId must be rejected.
  assert.equal(
    reconcileLateBoardLead({ requestId: 'req-1', clientThreadId: 'wrong-thread', details: { board: { profileId: 'lead1', label: 'Lead', roomClientThreadId: 'bind-g-1' } } }, { localThreadId: 'g-1' }),
    false,
  );
  // Group room with wrong board.roomClientThreadId must be rejected.
  assert.equal(
    reconcileLateBoardLead({ requestId: 'req-1', clientThreadId: 'bind-g-1', details: { board: { profileId: 'lead1', label: 'Lead', roomClientThreadId: 'wrong-room' } } }, { localThreadId: 'g-1' }),
    false,
  );
  assert.equal(state.codex.threads.find(t => t.id === 'g-1').boardRoutes.lead1.status, 'deferred');

  // Valid group Lead event succeeds.
  assert.equal(
    reconcileLateBoardLead({ requestId: 'req-1', clientThreadId: 'bind-g-1', details: { board: { profileId: 'lead1', label: 'Lead', roomClientThreadId: 'bind-g-1' } } }, { localThreadId: 'g-1' }),
    true,
  );
  assert.equal(state.codex.threads.find(t => t.id === 'g-1').boardRoutes.lead1.status, 'started');
});
