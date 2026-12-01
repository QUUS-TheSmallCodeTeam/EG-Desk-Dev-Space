// Round n (talknote): the engine is told which requests EG-Desk handles itself after the answer, only while the flag of that talk flow is on.
// Fake engine only. Off: the engine's turn/start request is byte for byte the request without the block.
import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { claudeTurnContent } from './claude-engine-adapter.mjs'
import { TALK_NOTE_BIND, TALK_NOTE_HEAD, TALK_NOTE_KEY, TALK_NOTE_MEMBERSHIP, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL, talkRequestsNote } from './egdesk-talk-note.mjs'

const FLAGS = ['EGDESK_BOARD_MEMBERSHIP_BY_TALK', 'EGDESK_BOARD_BIND_BY_TALK', 'EGDESK_BOARD_THREAD_BIND', 'EGDESK_CHAT_SETTINGS_BY_TALK', 'EGDESK_RUN_PROJECT_BY_TALK', 'EGDESK_PROCEDURE_BY_TALK']
const MESSAGE = '이 채팅 카드는 물류 Board에 넣어줘. 그리고 좀 더 꼼꼼하게 답해줘'

test('the block: one sentence per flag that is on, in the kind of conversation where its flow runs; null with none', () => {
  assert.match(TALK_NOTE_KEY, /^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  assert.equal(talkRequestsNote({ env: {} }), null); assert.equal(talkRequestsNote({ env: {}, boardRoom: true }), null)
  // flags that have no sentence of their own add nothing
  assert.equal(talkRequestsNote({ env: { EGDESK_RUN_PROJECT_BY_TALK: 'on', EGDESK_PROCEDURE_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' } }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' }, boardRoom: true }), null, 'card membership by talk is asked in a DM only')
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: '1' } }), null, 'only the exact value on')
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_BIND_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, boardRoom: true }), [TALK_NOTE_HEAD, TALK_NOTE_BIND, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_BIND_BY_TALK: 'on' }, boardRoom: true }), null, 'the Board connection by talk needs EGDESK_BOARD_THREAD_BIND')
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_BIND_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' } }), null, 'a DM has no Board connection')
  assert.equal(talkRequestsNote({ env: { EGDESK_CHAT_SETTINGS_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_CHAT_SETTINGS_BY_TALK: 'on' }, boardRoom: true }), [TALK_NOTE_HEAD, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
  const all = Object.fromEntries(FLAGS.map(f => [f, 'on']))
  assert.equal(talkRequestsNote({ env: all }), [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: all, boardRoom: true }), [TALK_NOTE_HEAD, TALK_NOTE_BIND, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
  // fixed words: what the engine must not do is said, and no em dash
  assert.match(TALK_NOTE_TAIL, /do not say that you cannot do it/); assert.match(TALK_NOTE_TAIL, /do not use tools to do it yourself/)
  for (const text of [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_BIND, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL]) assert.doesNotMatch(text, /\u2014/)
})

async function turnStart(env, body = {}) {
  const saved = Object.fromEntries(FLAGS.map(f => [f, process.env[f]]))
  for (const f of FLAGS) delete process.env[f]
  Object.assign(process.env, env)
  try {
    const calls = []
    const chat = new CodexChatRuntime({
      request: async (method, params) => { calls.push([method, params]); if (method === 'thread/start') return { thread: { id: 'conv-1' }, cwd: params.cwd }
        if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }; return {} },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:talknote',
    })
    chat.setConnection(true)
    await chat.send({ message: MESSAGE, clientThreadId: 'ui', requestId: 'r1', ...body })
    const starts = calls.filter(([m]) => m === 'turn/start').map(([, p]) => p)
    assert.equal(starts.length, 1)
    return { start: starts[0], calls }
  } finally { for (const f of FLAGS) { if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f] } }
}
const noteOf = start => start.additionalContext?.[TALK_NOTE_KEY] ?? null
const without = start => { const copy = structuredClone(start); if (copy.additionalContext) { delete copy.additionalContext[TALK_NOTE_KEY]; if (!Object.keys(copy.additionalContext).length) delete copy.additionalContext } return copy }

test('Codex turn: each flag on adds its sentence to the turn context; all off the request is byte for byte the same', async () => {
  const off = await turnStart({})
  assert.equal(noteOf(off.start), null); assert.doesNotMatch(JSON.stringify(off.calls), /egdesk_talk_requests|EG-Desk itself reads/)
  const offBytes = JSON.stringify(off.calls)
  // flags without a sentence (and a half pair) leave every request of the turn unchanged
  for (const env of [{ EGDESK_RUN_PROJECT_BY_TALK: 'on' }, { EGDESK_PROCEDURE_BY_TALK: 'on' }, { EGDESK_BOARD_BIND_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'off' }]) {
    assert.equal(JSON.stringify((await turnStart(env)).calls), offBytes, JSON.stringify(env))
  }
  for (const [env, sentence, absent] of [
    [{ EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' }, TALK_NOTE_MEMBERSHIP, [TALK_NOTE_BIND, TALK_NOTE_SETTINGS]],
    [{ EGDESK_CHAT_SETTINGS_BY_TALK: 'on' }, TALK_NOTE_SETTINGS, [TALK_NOTE_BIND, TALK_NOTE_MEMBERSHIP]],
  ]) {
    const run = await turnStart(env), entry = noteOf(run.start)
    assert.ok(entry, JSON.stringify(run.start.additionalContext)); assert.equal(entry.kind, 'application')
    assert.equal(entry.value, [TALK_NOTE_HEAD, sentence, TALK_NOTE_TAIL].join('\n'))
    for (const other of absent) assert.ok(!entry.value.includes(other))
    // nothing of the person: not the message, not a Board name
    assert.doesNotMatch(entry.value, /물류|꼼꼼|채팅 카드/); assert.doesNotMatch(entry.value, /[\uAC00-\uD7A3]/)
    // the person's message is untouched and everything else of the request is what it is with the flag off
    assert.deepEqual(run.start.input, off.start.input)
    assert.equal(JSON.stringify(without(run.start)), JSON.stringify(off.start))
    assert.equal(JSON.stringify(run.calls.filter(([m]) => m !== 'turn/start')), JSON.stringify(off.calls.filter(([m]) => m !== 'turn/start')), 'thread start and every other request unchanged')
  }
  const both = noteOf((await turnStart({ EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on', EGDESK_CHAT_SETTINGS_BY_TALK: 'on' })).start)
  assert.equal(both.value, [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
})

test('Claude turn: the same turn context becomes one EG-Desk context block before the message; off the content is the plain message', async () => {
  const off = await turnStart({}), on = await turnStart({ EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' })
  assert.equal(claudeTurnContent(off.start), MESSAGE)
  const content = claudeTurnContent(on.start)
  assert.deepEqual(content, [{ type: 'text', text: `[EG-Desk context: ${TALK_NOTE_KEY}]\n${[TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_TAIL].join('\n')}` }, { type: 'text', text: MESSAGE }])
})
