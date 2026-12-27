import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import { publicError } from '../helper/codex-chat-values.mjs';
import { ImmutableContextStore } from '../helper/egdesk-context-store.mjs';
import { MAX_ROOM_MEMBERS } from '../helper/egdesk-chat-store.mjs';

const helperDir = new URL('../helper/', import.meta.url);
const helper = readdirSync(helperDir).filter(name => name.endsWith('.mjs') && !/\.(?:test|fixture)\.mjs$/.test(name))
  .map(name => readFileSync(new URL(name, helperDir), 'utf8').replaceAll("\\'", "'")).join('\n').split('\n');
const shown = (value, options) => Chat.chatOperationalNotice(value, options);
const text = (code, at = 0) => Chat.BRIDGE_REASONS.filter(row => row.code === code)[at].text;

test('each reason is known by words the bridge really says next to that code', () => {
  for (const row of Chat.BRIDGE_REASONS) {
    const said = helper.filter(line => row.words.test(line));
    assert.ok(said.length, `${row.code}: ${row.words}`);
    assert.ok(said.some(line => line.includes(row.code)), `${row.code} is on the line that says it`);
    assert.match(row.text, /[가-힣].*\.$/);
    assert.deepEqual(shown(row.text), { text: row.text, detail: null }, 'short enough to be shown whole');
    // No reason takes over another code's words, apart from the one line three browser codes share.
    const others = said.map(line => /'([A-Z][A-Z_]{5,})'/.exec(line)?.[1]).filter(code => code && code !== row.code);
    assert.deepEqual(others.filter(code => !['BROWSER_UI_TIMEOUT', 'ENOENT'].includes(code)), [], row.code);
  }
});

test('the reason is said in Korean and the bridge words stay under 자세히, with or without a Korean line in front', () => {
  const file = 'This source exceeds the local capture byte limit; no clipped capture was created';
  for (const raw of [file, `자료를 준비하지 못해 전송하지 않았습니다: ${file}`]) assert.deepEqual(shown(raw), { text: text('CAPTURE_LIMIT', 0), detail: raw });
  const page = 'Captured content exceeds the byte limit; no silent clipping is permitted';
  assert.equal(shown(page).text, text('CAPTURE_LIMIT', 1));
  assert.notEqual(text('CAPTURE_LIMIT', 0), text('CAPTURE_LIMIT', 1));
  // It names no cause, so the line in front, which says what failed, is the one kept.
  const vague = 'Bridge request could not be completed';
  assert.deepEqual(shown(vague), { text: text('BRIDGE_INTERNAL_ERROR'), detail: vague });
  assert.deepEqual(shown(`중지 여부를 확인하지 못했습니다: ${vague}`), { text: '중지 여부를 확인하지 못했습니다.', detail: `중지 여부를 확인하지 못했습니다: ${vague}` });
});

test('a file refused in the message box says whether it is kept back, gone or outside the folders', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-refused-'))), desk = path.join(root, 'desk');
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(desk);
  for (const name of ['desk/.env', 'desk/server.key', 'away.txt']) await fs.writeFile(path.join(root, name), 'made up\n');
  const store = new ImmutableContextStore({ dataDir: path.join(root, 'data'), allowedRoots: [desk] });
  for (const [name, code, words] of [['desk/.env', 'SOURCE_UNAVAILABLE', /로그인 정보.*붙이지 않았습니다/], ['desk/server.key', 'SOURCE_UNAVAILABLE', /로그인 정보.*붙이지 않았습니다/],
    ['desk/gone.txt', 'SOURCE_UNAVAILABLE', /^파일을 찾을 수 없거나 열 수 없습니다/], ['away.txt', 'SOURCE_OUTSIDE_ROOT', /^연결한 폴더 밖의 파일입니다/]]) {
    const cause = await store.capture('owner', 'room', { id: 'input', kind: 'file', label: 'x', sourceRef: { path: path.join(root, name) }, captureScope: { type: 'file' } }).then(() => null, error => error);
    assert.equal(cause?.code, code, name);
    assert.match(shown(`자료를 준비하지 못해 전송하지 않았습니다: ${cause.message}`).text, words, name);
  }
  assert.match(shown('자료를 준비하지 못해 전송하지 않았습니다: File changed during capture; retry capture').text, /^붙이는 동안 파일이 바뀌었습니다/);
});

test('a message that may have gone is never told to go again', () => {
  const lead = '접수 여부를 확인하지 못했습니다. 자동으로 다시 보내지 않습니다.';
  for (const words of ['A tool provider failed; its raw diagnostic was withheld.', 'Bridge request could not be completed', 'Claude control response exceeded line limit']) {
    assert.deepEqual(shown(`${lead} ${words}`), { text: lead, detail: `${lead} ${words}` });
  }
});

test('the same code with another meaning keeps the words it came with', () => {
  for (const [code, message] of [['UNSUPPORTED_INPUT', 'This message part cannot be sent to Claude'], ['UNSUPPORTED_INPUT', 'This message part cannot be sent to Antigravity'],
    ['CAPTURE_LIMIT', 'This tool result exceeds the spill byte limit; nothing was stored'], ['CAPTURE_LIMIT', 'Masking changed the line count of this tool result; nothing was stored'],
    ['CONTEXT_NOT_FOUND', 'Context is unavailable for this account'], ['REQUEST_CONFLICT', 'Accepted request event already exists without request record']]) {
    assert.ok(helper.some(line => line.includes(code) && line.includes(message)), message);
    assert.equal(Chat.bridgeReasonText({ code, message }), null, message);
    assert.equal(shown(message).detail, message);
    assert.equal(Chat.runErrorNotice({ code, message }).text, message);
  }
});

test('a failed run says the reason, also where the words speak of permission', () => {
  const row = (message, code) => Chat.runErrorNotice(publicError(message, code));
  const asked = row('Codex requested an unsupported interaction; no permission was granted', 'UNSUPPORTED_INTERACTION');
  assert.equal(asked.text, text('UNSUPPORTED_INTERACTION'));
  assert.match(asked.detail, /unsupported interaction/);
  assert.equal(row('Approval target is unavailable; no permission was granted', 'UNSUPPORTED_APPROVAL_TARGET').text, text('UNSUPPORTED_APPROVAL_TARGET'));
  assert.equal(row('A tool provider failed; its raw diagnostic was withheld.', 'TOOL_PROVIDER_FAILED').text, text('TOOL_PROVIDER_FAILED'));
  assert.equal(Chat.runErrorNotice({ kind: 'permission', message: 'denied' }).text, '권한이 부족합니다.');
});

test('one-meaning refusals are known by their code when the words are withheld', () => {
  assert.equal(Chat.bridgeReasonText({ code: 'CONTEXT_ENGINE_UNSUPPORTED', message: 'Context access was rejected or unavailable; its raw diagnostic was withheld.' }), text('CONTEXT_ENGINE_UNSUPPORTED'));
  assert.equal(Chat.bridgeReasonText({ code: 'COMMAND_RISK_SESSION_FORBIDDEN', message: 'refused' }), text('COMMAND_RISK_SESSION_FORBIDDEN'));
  assert.equal(Chat.bridgeReasonText({ code: 'CONTEXT_FORBIDDEN', message: 'Context access was rejected or unavailable; its raw diagnostic was withheld.' }), null);
  assert.equal(Chat.bridgeReasonText({ code: 'COMMAND_RISK_SESSION_FORBIDDEN', message: '이미 한국어인 안내입니다.' }), null);
  for (const nothing of [null, undefined, {}, { code: 'constructor' }]) assert.equal(Chat.bridgeReasonText(nothing), null);
});

test('a Board room over the limit says how many fit', () => {
  const room = count => ({ id: 'room', type: 'group', profileEnabled: true, agentProfileId: 'lead', participants: ['나', ...Array.from({ length: count - 1 }, (_, i) => `사람 ${i}`)], participantRoles: {} });
  assert.match(BoardThread.BOARD_MEMBER_LIMIT_TEXT, new RegExp(`${MAX_ROOM_MEMBERS}명까지`));
  const source = readFileSync(new URL('../overlay/resources/EGDeskBoardThread.sys.mjs', import.meta.url), 'utf8');
  assert.match(source, new RegExp(`const MAX_ROOM_MEMBERS = ${MAX_ROOM_MEMBERS};`));
  const intent = count => BoardThread.boardDeliveryIntent(room(count), '납기를 정리해 줘', { selfName: '나', clientThreadId: 'room', engine: 'codex' });
  assert.equal(intent(MAX_ROOM_MEMBERS).ok, true);
  assert.deepEqual([intent(MAX_ROOM_MEMBERS + 1).code, intent(MAX_ROOM_MEMBERS + 1).error], ['INVALID_BOARD_MEMBERS', BoardThread.BOARD_MEMBER_LIMIT_TEXT]);
});
