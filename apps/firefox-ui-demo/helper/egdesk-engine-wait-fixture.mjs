import fs from 'node:fs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
// No process, desk, transport, account or real clock. Includes native events buffered before acceptance.
export async function scenario(t, Runtime = CodexChatRuntime, options = {}, before = null) {
  const cwd = fs.realpathSync(createPrivateQaTempDirectory('egdesk-wait-')); t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const timers = new Map(), calls = [], events = []; let now = 1000, id = 0
  const advance = ms => { now += ms; for (const [i, timer] of timers) if (timer.at <= now) { timers.delete(i); timer.fn() } }
  const chat = new Runtime({ ...options, now: () => now, getOwnerKey: () => 'codex:test', emit: e => events.push(e), respond() {},
    setTimer(fn, ms) { timers.set(++id, { at: now + ms, fn }); return id }, clearTimer(i) { timers.delete(i) },
    request: async (method, params) => { calls.push(method); if (method === 'thread/start') return { thread: { id: 'c1' }, cwd: params.cwd }; if (method === 'turn/start') { if (before) await before(notify); return { turn: { id: 't1', status: 'inProgress', items: [] } } } return {} } })
  const notify = (method, p = {}) => chat.handleNotification({ method, params: { threadId: 'c1', turnId: 't1', ...p } })
  chat.streamId = 'test-stream'; chat.setConnection(true); const sent = await chat.send({ message: 'test', clientThreadId: 'ui', requestId: 'req', cwd })
  return { chat, cwd, run: chat.runFor(sent), notify, advance, calls, events, waits: () => events.filter(e => e.event === 'run.engineWait').map(e => e.details) }
}
