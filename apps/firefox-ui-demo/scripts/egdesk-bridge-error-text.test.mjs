import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as S from '../overlay/resources/EGDeskChatState.sys.mjs'

const ENGLISH = {
  NATIVE_CWD_UNVERIFIED: 'The original working folder was not recorded; this conversation cannot be resumed safely',
  CWD_CHANGE_UNSUPPORTED: 'A Claude conversation keeps the folder it started in',
  NATIVE_TOOL_MANIFEST_UNVERIFIED: 'Tool manifest not verified',
  THREAD_NOT_FOUND: 'This one-time conversation has ended',
  ENGINE_BUSY: '2 Claude conversations are already working',
  ENGINE_VERSION_UNSUPPORTED: 'unsupported',
  CHAT_CHOICE_SCOPE: 'No verified idle Codex Agent DM for this request',
  MEMORY_DM_UNAVAILABLE: 'No verified Agent DM for this request',
  CLAUDE_START_FAILED: 'start failed',
}

test('every table entry is Korean, English-free, no em dash', () => {
  for (const [code, text] of Object.entries(S.BRIDGE_ERROR_TEXTS)) {
    assert.match(text, /[가-힣]/, code)
    assert.doesNotMatch(text.replace(/EG-Desk|Claude|Codex|Agent|AI/g, ''), /[A-Za-z]{3,}/, code)
    assert.ok(!text.includes('\u2014'), code)
  }
})
test('English bridge message becomes Korean per code', () => {
  for (const [code, message] of Object.entries(ENGLISH)) {
    const text = S.bridgeErrorDisplayText({ code, message })
    assert.equal(text, S.BRIDGE_ERROR_TEXTS[code], code)
    assert.doesNotMatch(text, /not recorded|No verified|working|started/)
  }
})
test('existing Korean message, unknown code, no code stay untouched', () => {
  assert.equal(S.bridgeErrorDisplayText({ code: 'ENGINE_BUSY', message: '이미 한국어입니다' }), null)
  assert.equal(S.bridgeErrorDisplayText({ code: 'SOMETHING_ELSE', message: 'raw' }), null)
  assert.equal(S.bridgeErrorDisplayText({ message: 'raw' }), null)
  assert.equal(S.bridgeErrorDisplayText({ code: 'constructor', message: 'x' }), null)
  assert.equal(S.bridgeErrorDisplayText(null), null)
})
test('runErrorNotice shows Korean for coded English, keeps others', () => {
  assert.equal(S.runErrorNotice({ code: 'ENGINE_STALLED', message: 'The engine accepted the turn and stayed silent' }).text, S.BRIDGE_ERROR_TEXTS.ENGINE_STALLED)
  assert.equal(S.runErrorNotice({ code: 'X', message: 'plain model text' }).text, 'plain model text')
  assert.equal(S.runErrorNotice({ kind: 'auth' }).text, '다시 로그인이 필요합니다.')
})
test('existing fork and context texts unchanged', () => {
  assert.equal(S.chatForkErrorText({ code: 'FORK_TARGET_EXISTS', status: 409 }), '분기할 새 대화방이 이미 쓰이고 있습니다. 다시 분기해 주세요.')
  assert.equal(S.claudeContextSendErrorText('CLAUDE_CONTEXT_UNSUPPORTED').startsWith('현재 Claude 연결'), true)
})
test('surface routes resume, stop, poll, send and picture errors through the table', () => {
  const src = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.equal((src.match(/ChatState\.bridgeErrorDisplayText\(error(?:, state\.codex)?\)/g) || []).length, 6)
})
