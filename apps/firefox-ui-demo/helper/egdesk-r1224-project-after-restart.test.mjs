// r1224: 프로젝트를 골라 일하던 대화를 앱을 다시 켠 뒤 이어 가면, 폴더를 저절로 되살리지는 않는다(화면은 '지정된 실행 프로젝트가 없습니다'라고 한다).
// 대신 AI의 파일·명령 도구가 답하는 까닭에 어느 프로젝트에서 일했는지와 다시 고르면 된다는 것이 있다.
// 가짜 Codex, 진짜 저장소와 진짜 도구. 명령은 돌리지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createOwnToolsWiring } from './egdesk-own-tools-wiring.mjs'
import { NO_FOLDER_MESSAGE } from './egdesk-no-folder.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

function desk(t) {
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-after-restart-'))
  const folder = name => { const dir = path.join(base, name); if (!fs.existsSync(dir)) { fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'README.md'), `${name}입니다\n`) } return dir }
  const d = { owner: 'account-a', rooms: {}, spawned: 0 }
  let threads = 0, turns = 0
  const open = () => {
    d.store = openChatStore({ dataDir: path.join(base, 'data'), ownerScope: 'after-restart' })
    d.wiring = createOwnToolsWiring({ env: { EGDESK_OWN_TOOLS: 'on', HOME: base }, dataDir: path.join(base, 'data'), spawn: () => { d.spawned++; throw new Error('no command runs in this test') }, getChat: () => d.chat })
    d.chat = new CodexChatRuntime({
      request: async (method, params) => {
        if (method === 'thread/start') return { thread: { id: `thread-${++threads}` }, cwd: params.cwd }
        if (method === 'thread/resume') return { thread: { id: params.threadId, turns: [] }, cwd: params.cwd }
        if (method === 'thread/fork') return { thread: { id: `thread-${++threads}`, forkedFromId: params.threadId }, cwd: params.cwd }
        if (method === 'turn/start') return { turn: { id: `turn-${++turns}`, status: 'inProgress', items: [] } }
        return {}
      },
      respond: () => {}, emit: () => {}, emitLegacy: () => {}, verifyFile: async () => null, store: d.store, getOwnerKey: () => d.owner, toolProviders: d.wiring.toolProviders, ownTools: d.wiring.ownTools,
      resolveProjectWorkspace: async ({ projectTarget }) => projectTarget ? { status: 'connected', projectId: projectTarget.projectId, rootId: projectTarget.rootId, source: 'request', absolutePath: folder(projectTarget.projectId),
        fileOwnerScope: 'egdesk-local', identity: { dev: '1', ino: String(100 + projectTarget.projectId.length) } } : null,
    })
    d.chat.setConnection(true)
  }
  open()
  t.after(() => { d.store.close(); fs.rmSync(base, { recursive: true, force: true }) })
  d.restart = () => { d.store.close(); open() }
  /** 말 하나를 보내고 끝낸다. project를 주면 그 말에 그 프로젝트를 고른 것이다. */
  d.say = async (room, project = null) => {
    const sent = await d.chat.send({ clientThreadId: room, ...(d.rooms[room] ? { conversationId: d.rooms[room] } : {}), message: '이어서 해 줘', ...(project ? { projectTarget: { boardId: 'board-1', projectId: project, rootId: `root-${project}` } } : {}) })
    d.rooms[room] = sent.conversationId
    await d.chat.handleNotification({ method: 'turn/completed', params: { threadId: sent.conversationId, turn: { id: sent.runId, status: 'completed', items: [] } } }); await d.chat.queue
    d.run = d.chat.runs.get(`${sent.conversationId}/${sent.runId}`)
    return sent
  }
  let calls = 0
  const ask = async (provider, tool, args) => JSON.parse((await provider.dispatch(d.run, { tool, callId: `call-${++calls}`, arguments: args })).contentItems[0].text)
  /** AI가 방금 그 말에서 README를 읽고 명령을 돌리려 할 때 받는 답 */
  d.reads = () => ask(d.wiring.files, 'egdesk_read_file', { path: 'README.md' })
  d.runs = () => ask(d.wiring.executor, 'egdesk_run_command', { command: 'ls' })
  return d
}
const REFUSED = message => ({ file: { status: 'no_folder', code: 'FILE_NO_FOLDER', message, hint: { needs: 'project_folder' } }, command: { status: 'no_folder', code: 'COMMAND_NO_FOLDER', message, hint: { needs: 'project_folder' } } })
const both = async d => ({ file: await d.reads(), command: await d.runs() })
const again = "대화의 ··· 메뉴 ‘실행 프로젝트’에서 그 프로젝트를 다시 고르고 보내면 그 폴더에서 이어집니다."

test('앱을 다시 켠 뒤 이어 보내면: 예전 폴더에서 일하지 않고, 어느 프로젝트였는지와 다시 고르면 된다는 것을 AI가 받는다. 다시 고르면 이어진다', async t => {
  const d = desk(t)
  await d.say('room-1', 'ledger')
  await d.say('room-1', 'logistics-app')
  await d.say('room-1')
  assert.match((await d.reads()).text ?? JSON.stringify(await d.reads()), /logistics-app입니다/, '켜 둔 동안에는 고른 폴더에서 이어진다')
  d.restart()
  await d.say('room-1')
  assert.equal(d.run.ownFolder, null, '저절로 되살리지 않는다')
  assert.deepEqual(await both(d), REFUSED(`${NO_FOLDER_MESSAGE} 이 대화는 전에 'logistics-app' 프로젝트 폴더에서 일했지만 지금은 그 폴더에 연결되어 있지 않습니다. ${again}`))
  await d.say('room-1')
  assert.match((await d.reads()).message, /'logistics-app'/, '둘째 말에서도 같다')
  await d.say('room-1', 'logistics-app')
  assert.match(JSON.stringify(await d.reads()), /logistics-app입니다/)
  assert.equal(d.spawned, 0)
})

test('갈라져 나온 대화는 원래 대화의 프로젝트를 원래 대화의 것이라고 말한다', async t => {
  const d = desk(t)
  const first = await d.say('room-1', 'ledger')
  d.restart()
  await d.say('room-1')
  const fork = await d.chat.fork({ conversationId: first.conversationId, clientThreadId: 'room-2' })
  d.rooms['room-2'] = fork.conversationId
  await d.say('room-2')
  assert.deepEqual(await both(d), REFUSED(`${NO_FOLDER_MESSAGE} 이 대화가 갈라져 나온 대화는 'ledger' 프로젝트 폴더에서 일했지만 이 대화는 그 폴더에 연결되어 있지 않습니다. ${again}`))
})

test('프로젝트를 고른 적이 없거나, 다른 계정으로 일했거나, 기록을 읽지 못하면 있는 그대로 폴더가 없다고만 한다', async t => {
  const d = desk(t)
  await d.say('never')
  assert.deepEqual(await both(d), REFUSED(NO_FOLDER_MESSAGE))
  await d.say('room-1', 'ledger')
  d.restart()
  d.store.getLastRunProjectOrigin = () => { throw new Error('unreadable') }
  await d.say('room-1')
  assert.deepEqual(await both(d), REFUSED(NO_FOLDER_MESSAGE))
  d.restart()
  assert.equal(d.store.getLastRunProjectOrigin({ clientThreadId: 'room-1', conversationId: d.rooms['room-1'], accountOwnerHash: 'another account', engineId: 'codex', engineProfileId: 'codex-default' }), null)
})
