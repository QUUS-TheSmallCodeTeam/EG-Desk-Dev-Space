import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = path.join(__dirname, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js');
const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');

test('boardNoticeAfterLateStart removes only the started member when two deferred agents share a display label', () => {
  const notice = {
    unknown: false,
    requestId: 'r1',
    text: '접수: 선행자 · 보류: 분석가, 분석가',
    groups: [['접수', ['선행자']], ['보류', ['분석가', '분석가']]],
    recipients: [
      { profileId: 'p0', label: '선행자', group: '접수' },
      { profileId: 'p1', label: '분석가', group: '보류' },
      { profileId: 'p2', label: '분석가', group: '보류' },
    ],
  };

  // Only p1 starts -> p2 must STILL remain in 보류!
  const afterP1 = BoardThread.boardNoticeAfterLateStart(notice, 'r1~p1', '분석가', 'p1');
  assert.ok(afterP1, 'notice must not disappear while second same-named agent p2 is still deferred');
  assert.equal(afterP1.text, '접수: 선행자, 분석가 · 보류: 분석가');

  // Legacy notice without recipients array must also remove only one occurrence of the duplicate label.
  const legacy = {
    unknown: false,
    requestId: 'r1',
    text: '접수: 선행자 · 보류: 분석가, 분석가',
    groups: [['접수', ['선행자']], ['보류', ['분석가', '분석가']]],
  };
  const afterLegacy = BoardThread.boardNoticeAfterLateStart(legacy, 'r1~p1', '분석가');
  assert.ok(afterLegacy, 'legacy notice must keep the second duplicate name in 보류');
  assert.equal(afterLegacy.text, '접수: 선행자, 분석가 · 보류: 분석가');
});

test('boardNoticeAfterLateStart reconciles a late-started member whose runtime event has null label using its planned profileId label', () => {
  const notice = {
    unknown: false,
    requestId: 'r2',
    text: '접수: 솔빛 · 보류: 달빛, 별빛',
    groups: [['접수', ['솔빛']], ['보류', ['달빛', '별빛']]],
    recipients: [
      { profileId: 'sun', label: '솔빛', group: '접수' },
      { profileId: 'moon', label: '달빛', group: '보류' },
      { profileId: 'star', label: '별빛', group: '보류' },
    ],
  };

  // Runtime sent details.board.label = null -> caller fell back to 'Agent', passing profileId 'moon'.
  const afterMoon = BoardThread.boardNoticeAfterLateStart(notice, 'r2~moon', 'Agent', 'moon');
  assert.ok(afterMoon);
  assert.equal(
    afterMoon.text,
    '접수: 솔빛, 달빛 · 보류: 별빛',
    'must match by profileId and move 달빛 from 보류 to 접수 instead of leaving 달빛 deferred and adding Agent',
  );
});

test('late-started Board Lead updates boardRoutes and boardSubmitNotice using the main room requestId', () => {
  const notice = {
    unknown: false,
    requestId: 'req-lead-1',
    text: '접수: 물결 · 보류: 솔빛',
    groups: [['접수', ['물결']], ['보류', ['솔빛']]],
    recipients: [
      { profileId: 'water', label: '물결', group: '접수' },
      { profileId: 'sun', label: '솔빛', group: '보류' },
    ],
  };

  // Late Lead starts with the room's own requestId ('req-lead-1', no '~' suffix).
  const cleared = BoardThread.boardNoticeAfterLateStart(notice, 'req-lead-1', '솔빛', 'sun');
  assert.equal(
    cleared,
    null,
    'when the late Lead starts on the main room requestId and no deferred members remain, the notice must clear',
  );

  // Surface must reconcile late Lead on admitted run.started events as well as non-Lead members.
  assert.match(
    surfaceSrc,
    /reconcileLateBoardLead\(event,\s*run\)/,
    'surface must reconcile deferred Lead route and boardSubmitNotice on admitted run.started',
  );
});
