// Round n (talknote): the engine is told which requests EG-Desk handles itself after the answer, only while the flag of that talk flow is on.
// Fake engine only. Off: the engine's turn/start request is byte for byte the request without the block.
import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { claudeTurnContent } from './claude-engine-adapter.mjs'
import { TALK_NOTE_SHOW, TALK_NOTE_BIND, TALK_NOTE_HEAD, TALK_NOTE_KEY, TALK_NOTE_MEMBERSHIP, TALK_NOTE_MEMORY, TALK_NOTE_PROCEDURE, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL, talkRequestsNote } from './egdesk-talk-note.mjs'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';

const FLAGS = ['EGDESK_BOARD_MEMBERSHIP_BY_TALK', 'EGDESK_BOARD_BIND_BY_TALK', 'EGDESK_BOARD_THREAD_BIND', 'EGDESK_CHAT_SETTINGS_BY_TALK', 'EGDESK_RUN_PROJECT_BY_TALK', 'EGDESK_PROCEDURE_BY_TALK', 'EGDESK_BROWSER_PROCEDURES', 'EGDESK_MEMBRAIN_AUTO', 'EGDESK_MEMBRAIN_ONTOLOGY']
const MESSAGE = '이 채팅 카드는 물류 Board에 넣어줘. 그리고 좀 더 꼼꼼하게 답해줘'

test('the block: one sentence per flag that is on, in the kind of conversation where its flow runs; null with none', () => {
  assert.match(TALK_NOTE_KEY, /^[A-Za-z][A-Za-z0-9_]{0,63}$/)
  assert.equal(talkRequestsNote({ env: {} }), null); assert.equal(talkRequestsNote({ env: {}, boardRoom: true }), null)
  // flags that have no sentence of their own, and half pairs, add nothing
  assert.equal(talkRequestsNote({ env: { EGDESK_RUN_PROJECT_BY_TALK: 'on', EGDESK_PROCEDURE_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on', EGDESK_MEMBRAIN_AUTO: 'on' } }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_BROWSER_PROCEDURES: 'on', EGDESK_MEMBRAIN_ONTOLOGY: 'on' } }), null)
  for (const boardRoom of [false, true]) {
    assert.equal(talkRequestsNote({ env: { EGDESK_PROCEDURE_BY_TALK: 'on', EGDESK_BROWSER_PROCEDURES: 'on' }, boardRoom }), [TALK_NOTE_HEAD, TALK_NOTE_PROCEDURE, TALK_NOTE_TAIL].join('\n'))
    assert.equal(talkRequestsNote({ env: { EGDESK_MEMBRAIN_AUTO: 'on', EGDESK_MEMBRAIN_ONTOLOGY: 'on' }, boardRoom }), [TALK_NOTE_HEAD, TALK_NOTE_MEMORY, TALK_NOTE_TAIL].join('\n'))
  }
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' }, boardRoom: true }), null, 'card membership by talk is asked in a DM only')
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_MEMBERSHIP_BY_TALK: '1' } }), null, 'only the exact value on')
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_BIND_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, boardRoom: true }), [TALK_NOTE_HEAD, TALK_NOTE_BIND, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_BIND_BY_TALK: 'on' }, boardRoom: true }), null, 'the Board connection by talk needs EGDESK_BOARD_THREAD_BIND')
  assert.equal(talkRequestsNote({ env: { EGDESK_BOARD_BIND_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' } }), null, 'a DM has no Board connection')
  assert.equal(talkRequestsNote({ env: { EGDESK_CHAT_SETTINGS_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_CHAT_SETTINGS_BY_TALK: 'on' }, boardRoom: true }), [TALK_NOTE_HEAD, TALK_NOTE_SETTINGS, TALK_NOTE_TAIL].join('\n'))
  const all = Object.fromEntries(FLAGS.map(f => [f, 'on']))
  assert.equal(talkRequestsNote({ env: all }), [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_PROCEDURE, TALK_NOTE_SETTINGS, TALK_NOTE_MEMORY, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: all, boardRoom: true }), [TALK_NOTE_HEAD, TALK_NOTE_BIND, TALK_NOTE_PROCEDURE, TALK_NOTE_SETTINGS, TALK_NOTE_MEMORY, TALK_NOTE_TAIL].join('\n'))
  // fixed words: what the engine must not do is said, and no em dash
  assert.match(TALK_NOTE_TAIL, /do not say that you cannot do it/); assert.match(TALK_NOTE_TAIL, /do not use tools to do it yourself/)
  // round n (talknote2): the engine requests nothing, states no outcome, and the screen may not apply the change
  assert.ok(TALK_NOTE_HEAD.includes('the screen itself reads the person\'s message and handles the kinds of request listed below'))
  assert.ok(TALK_NOTE_HEAD.includes('You request nothing and apply nothing.'))
  assert.ok(TALK_NOTE_HEAD.includes('in its own receipt line (or one question) under your answer'))
  assert.ok(TALK_NOTE_HEAD.includes('it may not apply the change when it is not sure'))
  assert.ok(TALK_NOTE_TAIL.includes('do not promise or report an outcome'))
  assert.ok(TALK_NOTE_TAIL.includes('do not say that you will request, pass on or apply it'))
  assert.ok(TALK_NOTE_TAIL.includes('do not say that it is done or will be done'))
  assert.ok(TALK_NOTE_TAIL.includes('Do not repeat what the receipt shows.'))
  assert.ok(TALK_NOTE_TAIL.includes('Answer the rest of the message as usual.'))
  assert.ok(TALK_NOTE_TAIL.includes('When the message is only such a request, answer with one short neutral acknowledgement that states no outcome.'))
  // the old words that made the engine say it would request it are gone
  assert.doesNotMatch([TALK_NOTE_HEAD, TALK_NOTE_TAIL].join(' '), /leave it to EG-Desk|Acknowledge it in a few words/)
  const whole = talkRequestsNote({ env: all })
  assert.ok(whole.length < 1500, String(whole.length)); assert.doesNotMatch(whole, /[\uAC00-\uD7A3]/)
  for (const text of [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_BIND, TALK_NOTE_PROCEDURE, TALK_NOTE_SETTINGS, TALK_NOTE_MEMORY, TALK_NOTE_TAIL]) assert.doesNotMatch(text, /\u2014/)
})

async function turnStart(env, body = {}, decision = { mode: 'on', configured: true }) {
  const saved = Object.fromEntries(FLAGS.map(f => [f, process.env[f]]))
  for (const f of FLAGS) delete process.env[f]
  Object.assign(process.env, env)
  try {
    const calls = []
    const chat = new CodexChatRuntime({
      request: async (method, params) => { calls.push([method, params]); if (method === 'thread/start') return { thread: { id: 'conv-1' }, cwd: params.cwd }
        if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }; return {} },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'codex:talknote',
      ...(decision ? { decisionContext: { mode: () => decision.mode, configured: () => decision.configured } } : {}),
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
  assert.equal(noteOf(off.start), null); assert.doesNotMatch(JSON.stringify(off.calls), /egdesk_talk_requests|the screen itself reads|You request nothing/)
  const offBytes = JSON.stringify(off.calls)
  // flags without a sentence (and a half pair) leave every request of the turn unchanged
  for (const env of [{ EGDESK_RUN_PROJECT_BY_TALK: 'on' }, { EGDESK_PROCEDURE_BY_TALK: 'on' }, { EGDESK_BROWSER_PROCEDURES: 'on' }, { EGDESK_MEMBRAIN_AUTO: 'on' }, { EGDESK_MEMBRAIN_ONTOLOGY: 'on' }, { EGDESK_BOARD_BIND_BY_TALK: 'on', EGDESK_BOARD_THREAD_BIND: 'on' }, { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'off' }]) {
    assert.equal(JSON.stringify((await turnStart(env)).calls), offBytes, JSON.stringify(env))
  }
  for (const [env, sentence, absent] of [
    [{ EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' }, TALK_NOTE_MEMBERSHIP, [TALK_NOTE_BIND, TALK_NOTE_SETTINGS, TALK_NOTE_PROCEDURE, TALK_NOTE_MEMORY]],
    [{ EGDESK_CHAT_SETTINGS_BY_TALK: 'on' }, TALK_NOTE_SETTINGS, [TALK_NOTE_BIND, TALK_NOTE_MEMBERSHIP, TALK_NOTE_PROCEDURE, TALK_NOTE_MEMORY]],
    [{ EGDESK_PROCEDURE_BY_TALK: 'on', EGDESK_BROWSER_PROCEDURES: 'on' }, TALK_NOTE_PROCEDURE, [TALK_NOTE_BIND, TALK_NOTE_MEMBERSHIP, TALK_NOTE_SETTINGS, TALK_NOTE_MEMORY]],
    [{ EGDESK_MEMBRAIN_AUTO: 'on', EGDESK_MEMBRAIN_ONTOLOGY: 'on' }, TALK_NOTE_MEMORY, [TALK_NOTE_BIND, TALK_NOTE_MEMBERSHIP, TALK_NOTE_SETTINGS, TALK_NOTE_PROCEDURE]],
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

test('static: outside the words of the note and its two new flow lines the module is the base module', async t => {
  const { execFileSync } = await import('node:child_process'); const { readFileSync } = await import('node:fs')
  // Round n (Main): a checkout without the base commit (the gate's copy) skips this static check, as the other lanes' checks do
  try { execFileSync('git', ['cat-file', '-e', '37c9b657^{commit}'], { cwd: new URL('.', import.meta.url), stdio: 'ignore' }) } catch { t.skip('base commit not in this checkout'); return }
  const cut = text => text.split('\n').filter(line => !/^\/\/|^export const TALK_NOTE_(HEAD|TAIL|PROCEDURE|MEMORY|SHOW|OPEN|FLOW|MEMSHOW|MEMO) = |lines\.push\(TALK_NOTE_(PROCEDURE|MEMORY|SHOW|OPEN|FLOW|MEMSHOW|MEMO)\)$|^\s*\/\/ Round o \(fixready\)|if \(usable !== true\) return null|^ \* (usable|efforts):|if \(efforts !== true\) env = /.test(line)).join('\n').replace(', usable = true', '').replace(', efforts = true', '')
  const base = execGitSyncCached(['show', '37c9b657:apps/firefox-ui-demo/helper/egdesk-talk-note.mjs'], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.equal(cut(readFileSync(new URL('./egdesk-talk-note.mjs', import.meta.url), 'utf8')), cut(base))
  // the runtime's call is untouched: same line as the base
  const line = text => text.split('\n').filter(l => /talkRequestsNote|TALK_NOTE_KEY/.test(l)).join('\n').replace('usable: this.talkFlowsUsable(), ', '').replace("efforts: engine.id !== 'antigravity', ", '')
    .replace("...(untoldCommand ? { [APPROVAL_RESULT_KEY]: untoldCommand.join('\\n\\n') } : {}), ", '') // 17e7bf583: a command that ran without an answer is told in the next turn; its key stands in the same line
  assert.equal(line(readFileSync(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')), line(execGitSyncCached(['show', '37c9b657:apps/firefox-ui-demo/helper/codex-chat-runtime.mjs'], { cwd: new URL('.', import.meta.url), encoding: 'utf8', maxBuffer: 1 << 28 })))
})

test('round o SHOWBYTALK: EGDESK_SHOW_BY_TALK adds one line in a DM only; the tail still promises and reports nothing; off is the base block', () => {
  assert.equal(talkRequestsNote({ env: { EGDESK_SHOW_BY_TALK: 'off' } }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_SHOW_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_SHOW, TALK_NOTE_TAIL].join('\n'))
  assert.equal(talkRequestsNote({ env: { EGDESK_SHOW_BY_TALK: 'on' }, boardRoom: true }), null)
  assert.equal(talkRequestsNote({ env: { EGDESK_SHOW_BY_TALK: 'on', EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on' } }), [TALK_NOTE_HEAD, TALK_NOTE_MEMBERSHIP, TALK_NOTE_SHOW, TALK_NOTE_TAIL].join('\n'))
  assert.match(TALK_NOTE_SHOW, /Showing a card that is on the Desk/)
  assert.equal(TALK_NOTE_SHOW.includes('\u2014'), false)
})

test('round o FIXREADY: the note is attached only while the Decision model is usable (mode on or advisory, and a saved key); otherwise the request is the one with every flag off', async () => {
  const all = { EGDESK_BOARD_MEMBERSHIP_BY_TALK: 'on', EGDESK_CHAT_SETTINGS_BY_TALK: 'on', EGDESK_PROCEDURE_BY_TALK: 'on', EGDESK_BROWSER_PROCEDURES: 'on' }
  assert.equal(talkRequestsNote({ env: all, usable: false }), null)
  assert.ok(talkRequestsNote({ env: all, usable: true })); assert.equal(talkRequestsNote({ env: all }), talkRequestsNote({ env: all, usable: true }))
  const off = await turnStart({}), offBytes = JSON.stringify(off.calls)
  for (const mode of ['on', 'advisory']) assert.ok(noteOf((await turnStart(all, {}, { mode, configured: true })).start), mode)
  for (const decision of [{ mode: 'off', configured: true }, { mode: 'on', configured: false }, { mode: 'advisory', configured: false }, { mode: 'off', configured: false }, null]) {
    const run = await turnStart(all, {}, decision)
    assert.equal(noteOf(run.start), null, JSON.stringify(decision)); assert.equal(JSON.stringify(run.calls), offBytes, JSON.stringify(decision))
  }
})

test('round o FIXREADY: the runtime reads mode and key per turn, and a throwing reader counts as not usable', () => {
  const chat = new CodexChatRuntime({ request: async () => ({}), respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, getOwnerKey: () => 'k',
    decisionContext: { mode: () => { throw new Error('x') }, configured: () => true } })
  assert.equal(chat.talkFlowsUsable(), false)
})

test('round o FIXREADY: bridge wiring, the procedure talk host and the bind capability use the same fact', async () => {
  const { readFileSync } = await import('node:fs'); const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /const decisionUsable = \(\) => \{/)
  assert.match(server, /on: \(\) => procedureTalkOn\(\) && procedureTalk !== null && decisionUsable\(\)/)
  assert.match(server, /\.\.\.\(boardBindTalk && decisionUsable\(\) \? \{ boardBindByTalk: true \} : \{\}\),/)
})
