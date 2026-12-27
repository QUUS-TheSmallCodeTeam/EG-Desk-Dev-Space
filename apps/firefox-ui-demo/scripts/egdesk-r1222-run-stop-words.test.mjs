import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';
import { publicError, STOP_CAUSES } from '../helper/codex-chat-values.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

test('a run the engine stopped says why and what to do next in Korean, with the engine words kept apart', () => {
  const codex = info => Chat.runErrorNotice(publicError({ message: `Raw ${info}`, codexErrorInfo: info }, 'TURN_FAILED', 'codex'));
  const claude = code => Chat.runErrorNotice(publicError({ message: `Claude could not finish the turn (${code})`, code, kind: 'model', codexErrorInfo: 'badRequest' }, 'TURN_FAILED', 'claude'));
  for (const [name, notice] of [['contextWindowExceeded', codex('contextWindowExceeded')], ['prompt_too_long', claude('prompt_too_long')]]) {
    assert.equal(notice.text, '대화가 너무 길어져 이어가지 못했습니다. 새 대화로 시작해 주세요.', name);
    assert.match(notice.detail, new RegExp(name));
  }
  assert.equal(claude('model_not_found').text, '고른 모델을 찾지 못했습니다. 모델을 바꿔 다시 보내 주세요.');
  assert.equal(claude('max_output_tokens').text, '답이 너무 길어 중간에 끊겼습니다. 나누어 요청해 주세요.');
  assert.equal(codex('badRequest').text, 'AI 엔진이 이 요청을 받아들이지 않았습니다. 내용을 바꿔 다시 보내 주세요.');
  // The button beside it is the step the sentence names: another room, the same words again, or none when the words must change.
  assert.deepEqual(['contextWindowExceeded', 'sessionBudgetExceeded', 'flexUnavailable', 'badRequest'].map(info => [codex(info).action, codex(info).resend]),
    [['new-room', false], ['new-room', false], [null, true], [null, false]]);
  // Every cause the helper can name has its sentence, short enough for the conversation to show it whole.
  assert.deepEqual([...new Set(STOP_CAUSES.values())].sort(), Object.keys(Chat.RUN_STOP_TEXTS).sort());
  for (const text of Object.values(Chat.RUN_STOP_TEXTS)) assert.deepEqual(Chat.chatOperationalNotice(text, { run: true }), { text, detail: null });
});

test('a cause EG-Desk does not know is never guessed, and an engine that already speaks Korean is left alone', () => {
  // Claude sends one Codex name for every model failure: without its own token the cause stays unknown.
  assert.equal(publicError({ message: 'Claude could not finish the turn (model_error)', code: 'model_error', codexErrorInfo: 'badRequest' }, 'TURN_FAILED', 'claude').cause, undefined);
  for (const info of ['other', 'constructor', '__proto__', '', 3, null, {}]) assert.equal(publicError({ message: 'x', codexErrorInfo: info }, 'TURN_FAILED', 'codex').cause, undefined, String(info));
  assert.equal(Chat.runErrorNotice({ code: 'TURN_FAILED', kind: 'unknown', message: 'the model request failed' }).text, 'the model request failed');
  assert.equal(Chat.runErrorNotice({ code: 'MODEL_UNAVAILABLE', kind: 'model', cause: 'refused', message: '선택한 모델을 사용할 수 없습니다.' }).text, '선택한 모델을 사용할 수 없습니다.');
  assert.equal(Chat.runErrorNotice({ kind: 'model', cause: 'constructor', message: 'raw' }).text, 'raw');
});

test('the conversation offers 새 대화로 이어가기 for a full room and never 다시 보내기 where the same words must fail again', () => {
  assert.match(surface, /runError\.action === 'new-room' \? el\('button', \{\s*class: 'egd-codex-chip', data: \{ testid: 'chat-run-error-new-room' \}, onclick: \(\) => openNewRoom\(\(\) => codexBridge\.continueInNewThread\(activeThread\.id\)\),\s*\}, '새 대화로 이어가기'\) : null/);
  assert.match(surface, /!runError\.action && runError\.resend !== false && !\['quota', 'permission'\]\.includes\(runError\.kind\)/);
});

test('the activity record puts engine English behind 자세히 instead of printing it under a heading that already says it failed', () => {
  const at = surface.indexOf("data: { testid: 'chat-run-error-raw' }");
  assert.ok(at > 0);
  const block = surface.slice(surface.lastIndexOf('if (run.error) {', at), at + 120);
  assert.match(block, /const korean = \/\[가-힣\]\/\.test\(notice\.text\), raw = korean \? notice\.detail : notice\.text;/);
  assert.match(block, /if \(korean\) rows\.push\(el\('p', \{ class: 'egd-codex-error' \}, notice\.text\)\);/);
  assert.match(block, /el\('summary', \{\}, '자세히'\)/);
});
