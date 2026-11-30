// L79: MemBrain's text write on a Claude conversation (CodexChatRuntime.membrainText). The real Claude adapter and the real internal-turn collector; the CLI is a fake transport and the Claude config
// folder is a temporary one. No CLI, login or model is used. The runtime object is the prototype method on a small stand-in (no store, no run table), which is all the method reads.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createInternalTurns } from './codex-internal-turn.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const tmp = t => { const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-membrain-claude-')); t.after(() => fs.rmSync(base, { recursive: true, force: true })); return base }
const answer = (words) => [
  { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'm-1' } } },
  { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } },
  { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: words } } },
  { type: 'assistant', parent_tool_use_id: null, message: { id: 'm-1', role: 'assistant', content: [{ type: 'text', text: words }], usage: { input_tokens: 3, output_tokens: 2 } } },
  { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_stop', index: 0 } },
  { type: 'result', subtype: 'success', is_error: false },
]

function world(t, { engineId = 'claude', reply = '서버는 서버 랙으로 옮겼습니다.', silent = false, failDelete = false, capabilities = null } = {}) {
  const base = tmp(t), home = path.join(base, 'home'), configDir = path.join(home, '.claude'), root = path.join(base, 'project')
  fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(path.join(configDir, 'projects', '-some-project'), { recursive: true })
  fs.writeFileSync(path.join(root, 'keep.txt'), 'the project')
  const transports = [], cwds = []
  const claude = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.328', versionStatus: 'untested', auth: { status: 'signedIn', method: 'claudeai', account: 'a@example.com', label: 'Claude' } }),
    env: {}, claudeHome: home, defaultCwd: root, resolveExecutable: () => '/fake/claude',
    createTransport: options => {
      const transport = {
        options, sent: [], closed: false, inited: false,
        async start() {}, info: () => ({ init: { billsApiKey: false } }), async interrupt() {}, respondControl: () => true,
        async close() { if (!this.closed) { this.closed = true; options.onExit?.() } },
        sendUserMessage(content) {
          this.sent.push(JSON.parse(JSON.stringify(content)))
          const sid = options.sessionId || options.resume
          // the CLI keeps a session file for the thread, under the project folder of its working directory
          const folder = path.join(configDir, 'projects', '-some-project'); fs.writeFileSync(path.join(folder, `${sid}.jsonl`), '{"x":1}\n'); fs.mkdirSync(path.join(folder, sid), { recursive: true }); fs.writeFileSync(path.join(folder, sid, 'tool-results.txt'), 'x')
          cwds.push({ cwd: options.cwd, entries: fs.readdirSync(options.cwd) })
          setImmediate(() => {
            if (silent) return
            options.onMessage({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-test', cwd: options.cwd, claude_code_version: '2.1.328', apiKeySource: 'none' })
            for (const m of answer(reply)) options.onMessage({ session_id: sid, ...m })
          })
        },
      }
      transports.push(transport); return transport
    },
  })
  const turns = createInternalTurns()
  const unsubscribe = claude.subscribe({ notification: (_, m) => { turns.feed(m) }, serverRequest: (_, m) => { turns.declines(m) }, connection: () => {} })
  claude.syncStatus()
  t.after(async () => { unsubscribe(); await claude.dispose() })
  const codexCalls = []
  const codex = { id: 'codex', capabilities: () => new Set(['threadFork']), forkThread: async () => { codexCalls.push('fork'); return { thread: { id: 'x' } } }, startThread: async () => { codexCalls.push('start'); return { thread: { id: 'x' } } }, startTurn: async () => { codexCalls.push('turn') }, releaseThread: async () => ({ status: 'unsubscribed' }) }
  const engine = engineId === 'claude' ? (failDelete ? Object.assign(Object.create(claude), { deleteEphemeralThread: async () => { throw Object.assign(new Error('nope'), { code: 'BOOM' }) } }) : claude) : codex
  const runtime = Object.assign(Object.create(CodexChatRuntime.prototype), {
    internalTurns: turns, membrainTempRoot: base, now: () => 1,
    runEngine: () => engineId, engineOf: () => engine, threadOperationSlot: () => null,
    internalFresh: () => ({ preamble: '', overrides: async () => ({ model: 'claude-test', cwd: root }), model: 'claude-test', effort: null, source: null }),
    internalText: async (...args) => { codexCalls.push(['internalText', args[1], args[2]]); return 'codex text' },
  })
  const sessionFiles = () => { const folder = path.join(configDir, 'projects', '-some-project'); return fs.readdirSync(folder) }
  return { runtime, claude, transports, cwds, sessionFiles, root, base, codexCalls, run: { conversationId: 'conv-1', runId: 'r1', answerId: 'a1' } }
}

test('Claude conversation: a one-off Claude turn in a new empty temporary folder writes the text; its CLI session files and the folder are gone afterwards; the project is untouched', async t => {
  const w = world(t)
  const text = await w.runtime.membrainText(w.run, '새 문장을 써 주세요', { timeoutMs: 5000 })
  assert.equal(text, '서버는 서버 랙으로 옮겼습니다.')
  assert.equal(w.transports.length, 1)
  const options = w.transports[0].options
  assert.deepEqual(options.tools, [], 'no built-in tool at all')
  assert.equal(options.mcpConfig ?? null, null, 'no EG-Desk tool')
  assert.notEqual(options.cwd, w.root, 'not the project folder')
  assert.match(path.basename(options.cwd), /^egdesk-membrain-/)
  assert.deepEqual(w.cwds[0].entries, [], 'the folder was empty when the turn started')
  assert.equal(fs.existsSync(options.cwd), false, 'the temporary folder is removed')
  assert.deepEqual(w.sessionFiles(), [], 'the session file and its folder were deleted')
  assert.equal(fs.readFileSync(path.join(w.root, 'keep.txt'), 'utf8'), 'the project')
  assert.match(JSON.stringify(w.transports[0].sent[0]), /새 문장을 써 주세요/)
  assert.equal(w.runtime.membrainCleanup, undefined, 'nothing to record when the delete worked')
})

test('Claude conversation with EG-Desk\'s own engine folder (own tools on): the one-off turn runs there, the folder stays, no new temporary folder; the session file is still deleted', async t => {
  const w = world(t)
  const neutral = path.join(w.base, 'engine-folders', 'empty'); fs.mkdirSync(neutral, { recursive: true })
  w.runtime.ownNeutralFolder = () => neutral
  const text = await w.runtime.membrainText(w.run, '새 문장을 써 주세요', { timeoutMs: 5000 })
  assert.equal(text, '서버는 서버 랙으로 옮겼습니다.')
  const options = w.transports[0].options
  assert.equal(options.cwd, neutral, 'the engine folder EG-Desk\'s Claude turns already use')
  assert.deepEqual(options.tools, [], 'no built-in tool at all')
  assert.equal(fs.existsSync(neutral), true, 'the engine folder is never removed')
  assert.deepEqual(fs.readdirSync(w.base).filter(name => name.startsWith('egdesk-membrain-')), [], 'no temporary folder was made')
  assert.deepEqual(w.sessionFiles(), [], 'the session file and its folder were deleted')
})

test('Claude conversation: the delete switch of the person (EGDESK_CLAUDE_DELETE_SESSION) is off by default and does not matter for this one-off turn; other session files stay', async t => {
  const w = world(t)
  const other = '11111111-2222-4333-8444-555555555555'
  const folder = path.join(w.base, 'home', '.claude', 'projects', '-some-project'); fs.writeFileSync(path.join(folder, `${other}.jsonl`), 'someone else')
  assert.equal(w.claude.threadDeleteSupported(), false)
  assert.ok(await w.runtime.membrainText(w.run, 'x', { timeoutMs: 5000 }))
  assert.deepEqual(w.sessionFiles(), [`${other}.jsonl`])
  await assert.rejects(() => w.claude.deleteThread(other, null, { recorded: true }), /not enabled/, 'the ordinary delete is still behind its switch')
  assert.deepEqual(await w.claude.deleteEphemeralThread(other, null), { state: 'remains', files: 0, reason: 'unknown_thread' }, 'an id this adapter did not start is never deleted this way')
  assert.deepEqual(w.sessionFiles(), [`${other}.jsonl`])
})

test('Claude conversation: a turn that never answers is cut at the deadline, returns null, and still leaves no session file or folder', async t => {
  const w = world(t, { silent: true })
  const text = await w.runtime.membrainText(w.run, 'x', { timeoutMs: 80 })
  assert.equal(text, null)
  assert.deepEqual(w.sessionFiles(), [])
  assert.equal(fs.existsSync(w.transports[0].options.cwd), false)
})

test('Claude conversation: a failed delete is not a failed job; the text is returned and the failure is recorded', async t => {
  const w = world(t, { failDelete: true })
  assert.equal(await w.runtime.membrainText(w.run, 'x', { timeoutMs: 5000 }), '서버는 서버 랙으로 옮겼습니다.')
  assert.deepEqual(w.runtime.membrainCleanup, [{ at: 1, ok: false, reason: 'BOOM' }])
  assert.equal(fs.existsSync(w.transports[0].options.cwd), false, 'the folder is removed regardless')
})

test('Claude conversation: a delete that reports "remains" is recorded, the text still returned', async t => {
  const w = world(t)
  const real = w.claude.deleteEphemeralThread
  const engine = Object.assign(Object.create(w.claude), { deleteEphemeralThread: async (...a) => { await real(...a); return { state: 'remains', files: 1, reason: 'failed' } } })
  w.runtime.engineOf = () => engine
  assert.ok(await w.runtime.membrainText(w.run, 'x', { timeoutMs: 5000 }))
  assert.deepEqual(w.runtime.membrainCleanup, [{ at: 1, ok: false, reason: 'failed' }])
})

test('an engine that is not Claude: exactly internalText with the same arguments as before; no Claude thread, no temporary folder', async t => {
  const w = world(t, { engineId: 'codex' })
  const before = fs.readdirSync(w.base)
  assert.equal(await w.runtime.membrainText(w.run, 'prompt', { timeoutMs: 80_000, signal: null }), 'codex text')
  assert.deepEqual(w.codexCalls, [['internalText', 'prompt', { timeoutMs: 80_000, signal: null, preamble: false }]])
  assert.deepEqual(fs.readdirSync(w.base), before)
  assert.equal(w.transports.length, 0)
})

test('the bridge sends MemBrain\'s write through membrainText (and nowhere else)', () => {
  const bridge = fs.readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /writeText: async \(\{ prompt, turn, signal \}\) => \{\s*const run = chat\.runFor\(turn \?\? \{\}\)\s*return run \? chat\.membrainText\(run, prompt, \{ timeoutMs: 80_000, signal \}\) : null/)
})
