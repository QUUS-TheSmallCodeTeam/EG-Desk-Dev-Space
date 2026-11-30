// L96 (round k, 4th lane; developer flag EGDESK_CLAUDE_PRIVATE_FORK, default off): a Claude conversation's internal turns (briefing design / redesign / component text, heartbeat writer)
// run on a private fork of the conversation (L82 privateFork) when the engine can branch (L81); a refused fork falls back to the fresh thread. Flag off: as before. MemBrain's body write is untouched.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { harnessWorld, result, text } from './egdesk-claude-harness.fixture.mjs'

const FLAG = 'EGDESK_CLAUDE_PRIVATE_FORK'
const withFlag = async (value, fn) => { const old = process.env[FLAG]; if (value === null) delete process.env[FLAG]; else process.env[FLAG] = value; try { return await fn() } finally { if (old === undefined) delete process.env[FLAG]; else process.env[FLAG] = old } }
const world = (t, { fork = true } = {}) => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'l96-home-')); t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  return harnessWorld(t, { env: {}, claudeOptions: { ...(fork ? { forkEphemeral: () => true } : {}), claudeHome: home },
    script: (n, ctx) => [...text(n, ctx.options.forkSession === true ? '포크 답' : ctx.index > 0 ? '새 스레드 답' : '본 답'), ...result()] })
}
const turn = async w => { const a = await w.send('안녕'); await w.settled(a); await new Promise(r => setTimeout(r, 200)); await w.drain(); return w.runOf(a) }

test('the flag is named in the real-engine check\'s not-reproduced list', () => {
  assert.match(fs.readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /EGDESK_CLAUDE_PRIVATE_FORK/)
})

test('flag on + branching engine: an internal text turn (the briefing flow\'s runText) runs on a fork of the conversation', async t => withFlag('on', async () => {
  const w = world(t); const run = await turn(w)
  assert.equal(w.chat.canInternalTurn(run), true)
  const before = w.transports.length
  const out = await w.chat.internalText(run, 'design the briefing', { preamble: false })
  assert.equal(out, '포크 답'); assert.equal(w.transports.length, before + 1)
  const o = w.transports.at(-1).options
  assert.equal(o.forkSession, true); assert.equal(o.resume, w.transports[0].options.sessionId); assert.equal((o.tools ?? []).length, 0)
}))

test('flag on, the fork refused: the fresh thread, as now', async t => withFlag('on', async () => {
  const w = world(t); const run = await turn(w)
  w.claude.forkThread = async () => { throw Object.assign(new Error('refused'), { code: 'FORK_SOURCE_MOVED' }) }
  const out = await w.chat.internalText(run, 'design the briefing', { preamble: false })
  assert.equal(out, '새 스레드 답'); const o = w.transports.at(-1).options
  assert.equal(o.forkSession ?? false, false); assert.equal(o.resume ?? null, null)
}))

test('flag on, the engine cannot branch (L81 off): no internal turn, as before', async t => withFlag('on', async () => {
  const w = world(t, { fork: false }); const run = await turn(w)
  assert.equal(w.chat.canInternalTurn(run), false)
  const before = w.transports.length
  assert.equal(await w.chat.internalText(run, 'x', { preamble: false }), null); assert.equal(w.transports.length, before)
}))

test('flag off: no internal turn on a plain Claude conversation, byte for byte as before', async t => withFlag(null, async () => {
  const w = world(t); const run = await turn(w)
  assert.equal(w.chat.canInternalTurn(run), false); assert.equal(w.chat.claudePrivateForkOn(run), false)
  const before = w.transports.length
  assert.equal(await w.chat.internalText(run, 'x', { preamble: false }), null); assert.equal(w.transports.length, before)
}))

test('MemBrain\'s body write does not use the fork', async t => withFlag('on', async () => {
  const w = world(t); const run = await turn(w); const before = w.transports.length
  await w.chat.membrainText(run, 'write', { timeoutMs: 3000 })
  for (const tr of w.transports.slice(before)) assert.notEqual(tr.options.forkSession, true)
}))

test('Codex engine: claudePrivateForkOn is false', () => {
  const rt = Object.create((await_proto()))
  assert.equal(rt.claudePrivateForkOn({ conversationId: 'c' }), false)
})
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
function await_proto() { const p = Object.create(CodexChatRuntime.prototype); p.runEngine = () => 'codex'; p.engineOf = () => ({}); p.threadOperationSlot = () => 's'; return p }
