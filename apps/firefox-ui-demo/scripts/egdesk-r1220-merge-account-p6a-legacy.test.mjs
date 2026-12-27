import test from 'node:test';
import assert from 'node:assert/strict';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

test('P6a: boardNoticeAfterLateStart legacy path is idempotent when the deferred name is already absent', () => {
  const legacyNotice = {
    requestId: 'req-1',
    groups: [['접수', ['선행자']], ['보류', ['분석가']], ['CPU 포화로 미실행', ['과부하자']]],
    text: '접수: 선행자 · 보류: 분석가 · CPU 포화로 미실행: 과부하자 · 자동으로 시작하지 않습니다. CPU 사용량이 줄면 미실행 Agent만 다시 @로 불러 주세요.',
  };
  const after1 = BoardThread.boardNoticeAfterLateStart(legacyNotice, 'req-1~p2', '분석가', null);
  const after2 = BoardThread.boardNoticeAfterLateStart(after1, 'req-1~p2', '분석가', null);
  assert.equal(after1.text, '접수: 선행자, 분석가 · CPU 포화로 미실행: 과부하자 · 자동으로 시작하지 않습니다. CPU 사용량이 줄면 미실행 Agent만 다시 @로 불러 주세요.');
  assert.equal(after2.text, after1.text, 'duplicate legacy late-start must not append name twice');
});
