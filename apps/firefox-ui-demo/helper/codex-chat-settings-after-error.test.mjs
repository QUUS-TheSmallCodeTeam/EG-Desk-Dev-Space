// 답이 한도 같은 오류로 끝난 바로 뒤에 Agent 설정을 바꾸고 보내면, 몇 번을 보내도 502(PROFILE_CEILING_UNVERIFIED)로 거절되던 일.
// 가짜 Codex는 공개 소스(openai/codex app-server: resume_running_thread, UnloadingState)대로 움직인다. 들고 있는 대화가 오류로 끝난 상태(systemError)면
// 다시 열 때 함께 보낸 설정을 말없이 버리고 예전 설정으로 답하고, 듣는 이가 없어지고 thread_unload_delay_secs(말하지 않으면 60초)가 지나야 그 대화를 내려놓는다.
// 다시 열면 그 시간은 처음부터다. 내려놓는 동안(CLOSE_MS) 다시 열면 "is closing; retry"로 거절한다. 그 값을 모르는 예전 Codex는 knows: false다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const UNLOAD_SECONDS = 5, CLOSE_MS = 800
const FEATURES = ['shell_tool', 'browser_use', 'browser_use_external', 'computer_use']
const body = (extra = {}) => ({ name: '리서치', avatar: { kind: 'initial', value: 'R' }, role: '자료 조사 담당', personality: { tone: 'concise' }, expertise: ['웹 자료 조사'], instructions: '출처를 붙인다.', ...extra })

function desk(t, { unloads = true, knows = true, onTick = null, ownTools = false } = {}) {
  const dataDir = createPrivateQaTempDirectory('egdesk-after-error-')
  const profiles = openProfileStore({ dataDir, ownerHash: 'local-desktop-test' })
  t.after(async () => { profiles.close(); await rm(dataDir, { recursive: true, force: true }) })
  const id = profiles.createDraft(body()).id
  profiles.activate(id, 1, null)
  let revision = 1, clock = 0, n = 0
  const native = new Map(), calls = [], turns = [] // native: 대화마다 지금 실제로 걸린 설정
  const box = { unloads, closing: 0 } // closing: 다음 몇 번의 다시 열기가 마침 내려놓는 중에 걸린다
  const delay = thread => ((knows && thread.settings.config?.thread_unload_delay_secs) || 60) * 1000
  const quiet = thread => thread.loaded && !thread.heard && thread.status !== 'active' ? clock - thread.quietSince - delay(thread) : -1
  const settle = thread => { if (box.unloads && quiet(thread) >= CLOSE_MS) thread.loaded = false }
  const closing = thread => box.closing > 0 ? box.closing-- > 0 : box.unloads && quiet(thread) >= 0
  const shown = thread => ({ thread: { id: thread.id, turns: [], status: { type: thread.loaded ? thread.status : 'notLoaded' } }, cwd: '/work', approvalPolicy: thread.settings.approvalPolicy || 'on-request',
    sandbox: thread.settings.sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', networkAccess: thread.settings.config?.sandbox_workspace_write?.network_access !== false } })
  const request = async (method, params) => {
    calls.push({ method, params, at: clock })
    const thread = params?.threadId ? native.get(params.threadId) : null
    if (thread) settle(thread)
    if (method === 'thread/start') {
      const made = { id: `thread-${++n}`, settings: params, status: 'idle', loaded: true, heard: true, quietSince: 0 }
      native.set(made.id, made)
      return shown(made)
    }
    if (method === 'thread/resume') {
      if (closing(thread)) throw Object.assign(new Error(`thread ${thread.id} is closing; retry thread/resume after the thread is closed`), { code: -32600 })
      if (!thread.loaded || (!thread.heard && thread.status === 'idle')) Object.assign(thread, { settings: params, status: 'idle', loaded: true })
      thread.heard = true
      return shown(thread)
    }
    if (method === 'thread/unsubscribe') { if (!thread.loaded) return { status: 'notLoaded' }; Object.assign(thread, { heard: false, quietSince: clock }); return { status: 'unsubscribed' } }
    if (method === 'thread/read') return shown(thread)
    if (method === 'turn/start') { thread.status = 'active'; turns.push({ sandbox: shown(thread).sandbox.type, instructions: thread.settings.developerInstructions ?? null }); return { turn: { id: `turn-${++n}`, status: 'inProgress', items: [] } } }
    if (method === 'config/read') return { config: { sandbox_mode: 'workspace-write' }, layers: [{ name: { type: 'user' }, config: {} }] }
    if (method === 'experimentalFeature/list') return { data: FEATURES.map(name => ({ name, enabled: thread?.settings.config?.features?.[name] ?? true, stage: 'stable' })), nextCursor: null }
    if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
    throw new Error(`Unexpected method: ${method}`)
  }
  const chat = new CodexChatRuntime({ engines: [createCodexEngineAdapter({ request, respond: () => {}, threadUnloadSeconds: UNLOAD_SECONDS })], emit: () => {}, verifyFile: async () => null, profiles, ...(ownTools ? { ownTools: { mode: () => 'on', neutralFolder: () => '/egdesk-own-tools-empty-folder' } } : {}), monotonicNow: () => clock,
    setTimer: (fn, ms) => { const timer = setImmediate(() => { clock += ms; onTick?.(chat, clock); fn() }); return timer }, clearTimer: timer => clearImmediate(timer) })
  chat.setConnection(true)
  let cid = null
  const say = async (extra = { profileId: id }) => {
    const from = clock
    const run = await chat.send({ message: '안녕', ...(cid ? { conversationId: cid } : {}), ...extra })
    cid = run.conversationId
    return { run, waited: clock - from, used: turns.at(-1) }
  }
  const end = async (run, status) => {
    native.get(run.conversationId).status = status === 'failed' ? 'systemError' : 'idle'
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status, items: [],
      ...(status === 'failed' ? { error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } } : {}) } } })
  }
  const open = () => chat.resume({ conversationId: cid }) // what the screen does when the person comes back to the talk
  return { chat, box, calls, turns, say, end, open, pass: ms => { clock += ms }, change: extra => { const draft = profiles.saveDraft(id, body(extra), revision); profiles.activate(id, draft.revision, revision); revision = draft.revision } }
}

for (const when of ['첫 답', '이어진 답']) test(`${when}이 오류로 끝난 뒤 읽기만 하는 Agent로 바꿔도 다음 말이 나가고, 정말 읽기만 한다`, async t => {
  const d = desk(t)
  if (when === '이어진 답') await d.end((await d.say()).run, 'completed')
  await d.end((await d.say()).run, 'failed')
  d.change({ toolCeiling: { files: 'read', network: 'off' } })
  const next = await d.say()
  assert.equal(next.used.sandbox, 'readOnly', '넓은 권한으로 답하지 않는다')
  assert.ok(next.waited >= UNLOAD_SECONDS * 1000 && next.waited <= 6500, `Codex가 예전 대화를 내려놓을 때까지만 기다린다: ${next.waited}`)
  await d.end(next.run, 'completed')
  assert.equal((await d.say()).waited, 0, '그다음부터는 기다리지 않는다')
})

test('답이 오류로 끝난 뒤 지침만 바꿔도 다음 답은 새 지침을 따른다', async t => {
  const d = desk(t)
  await d.end((await d.say()).run, 'failed')
  d.change({ instructions: '다른 지침: 짧게 답한다.' })
  assert.match((await d.say()).used.instructions, /다른 지침/)
})

for (const ownTools of [false, true]) for (const [who, extra] of [['Agent', undefined], ['보통 대화', { profileEnabled: false }]]) test(`${who}${ownTools ? '(앱의 도구)' : ''}: 설정이 그대로면 오류 뒤에도 기다리지 않고 바로 나간다`, async t => {
  const d = desk(t, { ownTools })
  await d.end((await d.say(extra)).run, 'failed')
  for (const nth of ['첫 답이 오류로 끝난 뒤', '또 오류로 끝난 뒤']) {
    const next = await d.say(extra)
    assert.equal(next.waited, 0, nth)
    await d.end(next.run, 'failed')
  }
})

for (const knows of [true, false]) for (const [who, extra] of [['Agent', undefined], ['보통 대화', { profileEnabled: false }]]) test(`${who}: 오류 뒤 화면이 대화를 다시 열어 보였어도, 설정이 그대로면 기다리지 않고 바로 나간다${knows ? '' : ' (예전 Codex)'}`, async t => {
  const d = desk(t, { knows })
  await d.end((await d.say(extra)).run, 'failed')
  await d.open()
  await d.open()
  const next = await d.say(extra)
  assert.equal(next.waited, 0)
  await d.end(next.run, 'failed')
  await d.open()
  if (extra || !knows) return
  d.change({ toolCeiling: { files: 'read', network: 'off' } })
  const changed = await d.say()
  assert.equal(changed.used.sandbox, 'readOnly', '바꾼 설정은 그대로 기다려서 건다')
  assert.ok(changed.waited >= UNLOAD_SECONDS * 1000 && changed.waited <= 6500, String(changed.waited))
})

test('답이 잘 끝난 뒤 화면이 대화를 다시 열어 보였어도 다음 답은 Agent의 지침과 권한을 따른다', async t => {
  const d = desk(t)
  d.change({ toolCeiling: { files: 'read', network: 'off' }, instructions: '다른 지침: 짧게 답한다.' })
  await d.end((await d.say()).run, 'completed')
  await d.open()
  const next = await d.say()
  assert.equal(next.used.sandbox, 'readOnly')
  assert.match(next.used.instructions, /다른 지침/)
})

for (const [what, extra] of [['읽기만 하게 바꾼 것', { toolCeiling: { files: 'read', network: 'off' } }], ['지침만 바꾼 것', { instructions: '다른 지침: 짧게 답한다.' }]]) test(`Codex가 20초 안에 내려놓지 않으면 옛 설정으로 답하지 않고 까닭을 말하고, 내려놓은 뒤에는 나간다: ${what}`, async t => {
  const d = desk(t, { unloads: false })
  await d.end((await d.say()).run, 'failed')
  d.change(extra)
  const from = d.calls.at(-1).at
  await assert.rejects(d.say(), error => error.code === 'THREAD_STILL_HELD' && error.dispatchStatus === 'rejected' && /바꾼 설정을 Codex가 아직 받지 못해 보내지 않았습니다/.test(error.message))
  assert.equal(d.turns.length, 1, '답을 시작하지 않았다')
  assert.ok(d.calls.at(-1).at - from <= 21_000, '끝없이 기다리지 않는다')
  d.box.unloads = true
  const { used } = await d.say()
  if (extra.instructions) assert.match(used.instructions, /다른 지침/)
  else assert.equal(used.sandbox, 'readOnly')
})

test('이 시간을 모르는 예전 Codex(60초)도 옛 설정으로 답하지 않고, 1분쯤 뒤에 다시 보내면 나간다', async t => {
  const d = desk(t, { knows: false })
  await d.end((await d.say()).run, 'failed')
  d.change({ instructions: '다른 지침: 짧게 답한다.' })
  await assert.rejects(d.say(), { code: 'THREAD_STILL_HELD' })
  assert.equal(d.turns.length, 1)
  d.pass(60_000)
  const next = await d.say()
  assert.match(next.used.instructions, /다른 지침/)
  assert.ok(next.waited < 2000, `다시 기다리지 않는다: ${next.waited}`)
})

test('Codex가 마침 대화를 내려놓는 중이면 조금 뒤 다시 열어 보내고, 끝나지 않으면 까닭을 말한다', async t => {
  const d = desk(t)
  await d.end((await d.say()).run, 'completed')
  d.box.closing = 2
  const next = await d.say()
  assert.equal(next.waited, 1000)
  assert.equal(d.turns.length, 2)
  await d.end(next.run, 'completed')
  d.box.closing = Infinity
  const from = d.calls.at(-1).at
  await assert.rejects(d.say(), error => error.code === 'THREAD_STILL_HELD' && /Codex가 이 대화를 아직 정리하고 있어/.test(error.message))
  assert.ok(d.calls.at(-1).at - from <= 21_000)
  assert.equal(d.turns.length, 2)
})

test('기다리는 사이 Codex 연결이 끊기면 그 자리에서 그만둔다', async t => {
  let cut = false
  const d = desk(t, { onTick: (chat, clock) => { if (!cut && clock >= 2000) { cut = true; chat.setConnection(false) } } })
  await d.end((await d.say()).run, 'failed')
  d.change({ toolCeiling: { files: 'read', network: 'off' } })
  await assert.rejects(d.say())
  assert.equal(cut, true)
  assert.ok(d.calls.at(-1).at < 4000)
  assert.equal(d.turns.length, 1)
})
