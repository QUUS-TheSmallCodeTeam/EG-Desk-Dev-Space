// Projects given to an Agent (flag EGDESK_AGENT_PROJECTS; docs/design/EGDESK_SIDE_AGENT_CHAT.md 3.2, 6.2, 6.3).
// Throwaway stores and folders only: no engine, picker window or person's data.
import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { localModuleReferences } from './egdesk-bridge-build.mjs'
import { agentProjectsOn, createEGDeskFileHttpAdapter, EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { createEGDeskFileMount } from './egdesk-file-mount.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { createAgentProjects } from '../overlay/resources/EGDeskAgentProjects.sys.mjs'

const helperDir = path.dirname(fileURLToPath(import.meta.url))
const folder = (name, ino) => ({ workspaceRoot: `/work/${name}`, identity: { dev: '1', ino: String(ino) } })
const temporary = async (t, name) => {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `egdesk-agent-projects-${name}-`)))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return directory
}
const databaseIn = async directory => path.join(directory, (await fs.readdir(directory)).find(name => /^projects-[a-f0-9]{64}\.sqlite$/.test(name)))
const look = async (directory, read) => {
  const db = new DatabaseSync(await databaseIn(directory), { readOnly: true })
  try { return read(db) } finally { db.close() }
}
const tables = db => db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => ({ ...row }))
const names = rows => rows.map(row => [row.projectId, row.title])

// ---- the EG-Desk in use today and this one, by turns on the same file ----

const OLD = '9c81e91ab' // the store of the EG-Desk that is in use while this is written
async function oldStore(t) {
  const git = (...args) => execFileSync('git', args, { cwd: helperDir, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'ignore'] })
  try { git('cat-file', '-e', `${OLD}^{commit}`) }
  catch { t.skip(`옛 판(${OLD})이 이 사본의 git 이력에 없어 번갈아 열어 보지 못합니다. 이력이 얕은 사본이면 그 커밋까지 받은 뒤 다시 돌립니다.`); return null }
  const directory = await temporary(t, 'old'), waiting = ['egdesk-project-store.mjs'], taken = new Set()
  while (waiting.length) {
    const name = waiting.pop()
    if (taken.has(name)) continue
    taken.add(name)
    const source = git('show', `${OLD}:./${name}`)
    await fs.writeFile(path.join(directory, name), source)
    waiting.push(...localModuleReferences(source).map(reference => path.posix.normalize(reference)))
  }
  assert.ok(taken.size > 1, 'the old store came with the files it leans on')
  return (await import(pathToFileURL(path.join(directory, 'egdesk-project-store.mjs')))).openEGDeskProjectStore
}

test('the EG-Desk in use today and this one take turns on one file: Boards keep their folders and names, and what an Agent was given is still there', async t => {
  const openOld = await oldStore(t)
  if (!openOld) return
  const directory = await temporary(t, 'turns')
  let clock = 1000, serial = 0
  const at = { directory, ownerScope: 'owner', now: () => clock++, makeId: () => `p${++serial}` }

  // Today: two Boards with a folder, one with commands, and a room with its own.
  let old = await openOld(at)
  const panel = old.attachToBoard({ boardId: 'b-panel', ...folder('panel', 10), title: '하늘테크 제어반' })
  old.setScripts({ projectId: panel.id, scripts: [{ name: '확인', command: 'npm test' }] })
  const wiring = old.attachToBoard({ boardId: 'b-wiring', ...folder('wiring', 20), title: '바다산업 배선' })
  old.attachToRoom({ roomId: 'r-own', ...folder('own', 30) })
  const today = { panel: old.forBoard('b-panel'), wiring: old.forBoard('b-wiring'), room: old.forRoom('r-own') }
  old.close()
  const oldTables = await look(directory, tables)

  // The new one: a Board's project, a new folder and a name without a folder.
  let now = await openEGDeskProjectStore({ ...at, agentProjects: true })
  now.entrust({ agentId: 'jian', projectId: panel.id })
  now.entrust({ agentId: 'jian', projectId: wiring.id })
  const parts = now.entrust({ agentId: 'jian', folder: folder('parts', 40), title: '부품 발주' })
  const closing = now.entrust({ agentId: 'seoyeon', title: '12월 마감' })
  const given = { jian: now.forAgent('jian'), seoyeon: now.forAgent('seoyeon') }
  assert.deepEqual(names(given.jian), [[panel.id, '하늘테크 제어반'], [wiring.id, '바다산업 배선'], [parts.projectId, '부품 발주']])
  now.close()
  await look(directory, db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1, 'the number the old one checks is the same')
    const after = tables(db)
    assert.deepEqual(after.filter(table => table.name !== 'agent_projects'), oldTables, 'its three tables are as they were')
    assert.equal(after.length, oldTables.length + 1, 'one table more')
  })

  // The old one opens the file, reads the Boards as before and writes.
  old = await openOld(at)
  assert.deepEqual({ panel: old.forBoard('b-panel'), wiring: old.forBoard('b-wiring'), room: old.forRoom('r-own') }, today)
  assert.deepEqual(old.effective({ boardId: 'b-panel', roomId: 'r-any' }), { project: today.panel, source: 'board' })
  assert.ok(old.list().every(project => project.workspaceRoot && project.identity), 'nothing it cannot read: a name without a folder is not among its projects')
  old.attachToBoard({ boardId: 'b-new', ...folder('new', 50), title: '새 현장' })
  old.setScripts({ projectId: wiring.id, scripts: [{ name: '확인', command: 'npm run check' }] })
  old.close()

  now = await openEGDeskProjectStore({ ...at, agentProjects: true })
  assert.deepEqual({ jian: now.forAgent('jian'), seoyeon: now.forAgent('seoyeon') }, given, 'what was given is still there')
  assert.equal(now.forBoard('b-new').title, '새 현장')
  assert.equal(now.forBoard('b-wiring').scripts.length, 1)
  now.close()

  // The old one lets a project go when no Board or room uses it.
  old = await openOld(at)
  assert.equal(old.detachBoard({ boardId: 'b-panel' }), true)
  assert.equal(old.get(panel.id), null, 'gone from the projects')
  // The same happens to a folder an Agent alone had, once a Board took it and gave it up.
  assert.equal(old.attachToBoard({ boardId: 'b-parts', ...folder('parts', 40) }).id, parts.projectId)
  old.detachBoard({ boardId: 'b-parts' })
  assert.equal(old.get(parts.projectId), null)
  // And a Board gave its folder up and took it again: the folder is there, under another project.
  old.detachBoard({ boardId: 'b-wiring' })
  const again = old.attachToBoard({ boardId: 'b-wiring', ...folder('wiring', 20), title: '바다산업 배선 2차' })
  assert.notEqual(again.id, wiring.id)
  old.close()

  now = await openEGDeskProjectStore({ ...at, agentProjects: true })
  const back = now.get(panel.id)
  assert.deepEqual([back.title, back.workspaceRoot, back.identity], ['하늘테크 제어반', '/work/panel', { dev: '1', ino: '10' }], 'put back by the name and folder its own row kept')
  assert.deepEqual([now.get(parts.projectId).title, now.get(parts.projectId).workspaceRoot], ['부품 발주', '/work/parts'])
  assert.deepEqual(names(now.forAgent('jian')), [[panel.id, '하늘테크 제어반'], [again.id, '바다산업 배선 2차'], [parts.projectId, '부품 발주']],
    'one folder is one project: the Agent has the one the Board has now, under its name now')
  assert.deepEqual(names(now.forAgent('seoyeon')), [[closing.projectId, '12월 마감']])
  assert.equal(now.forBoard('b-panel'), null, 'the Board that gave its folder up does not get it back')
  now.close()

  // Nothing above made the file one the old EG-Desk refuses.
  old = await openOld(at)
  assert.deepEqual(old.forBoard('b-wiring'), again)
  assert.equal(old.get(panel.id).workspaceRoot, '/work/panel')
  old.close()

  // Why a name without a folder is kept out of its projects: one such row, and it can attach no folder to any Board.
  const db = new DatabaseSync(await databaseIn(directory))
  db.prepare('INSERT INTO projects (id, payload) VALUES (?, ?)').run('name-only', JSON.stringify({ id: 'name-only', title: '12월 마감', workspaceRoot: null, identity: null, scripts: [], createdAt: 1, updatedAt: 1 }))
  db.close()
  old = await openOld(at)
  assert.throws(() => old.attachToBoard({ boardId: 'b-last', ...folder('last', 60) }), { code: 'INVALID_PROJECT_RECORD' })
  old.close()
})

test('with the switch off no table is made, and a table made while it was on is left alone', async t => {
  const directory = await temporary(t, 'off')
  let store = await openEGDeskProjectStore({ directory, ownerScope: 'owner' })
  const panel = store.attachToBoard({ boardId: 'b', ...folder('panel', 10) })
  for (const name of ['entrust', 'withdraw', 'rename', 'forAgent', 'everyProject']) assert.equal(store[name], undefined, name)
  store.close()
  assert.deepEqual((await look(directory, tables)).map(table => table.name), ['bindings', 'projects', 'room_project_inheritance'])

  store = await openEGDeskProjectStore({ directory, ownerScope: 'owner', agentProjects: true })
  store.entrust({ agentId: 'jian', projectId: panel.id })
  store.close()
  const kept = await look(directory, db => db.prepare('SELECT * FROM agent_projects').all().map(row => ({ ...row })))

  store = await openEGDeskProjectStore({ directory, ownerScope: 'owner' })
  assert.equal(store.detachBoard({ boardId: 'b' }), true)
  assert.equal(store.get(panel.id), null, 'off is what it was: a project no Board or room uses is let go')
  store.close()
  assert.deepEqual(await look(directory, db => db.prepare('SELECT * FROM agent_projects').all().map(row => ({ ...row }))), kept)

  store = await openEGDeskProjectStore({ directory, ownerScope: 'owner', agentProjects: true })
  assert.deepEqual([store.get(panel.id).workspaceRoot, names(store.forAgent('jian'))], ['/work/panel', [[panel.id, 'panel']]], 'on again, it is back')
  store.close()
})

// ---- giving, taking back, naming ----

async function opened(t, name) {
  const directory = await temporary(t, name)
  let clock = 1000, serial = 0
  const open = () => openEGDeskProjectStore({ directory, ownerScope: 'owner', now: () => clock++, makeId: () => `p${++serial}`, agentProjects: true })
  let store = await open()
  t.after(() => store.close())
  return { get store() { return store }, async restart() { store.close(); store = await open(); return store } }
}
const facts = (store, projectId) => {
  const { boardIds, roomIds, agents, withdrawn } = store.everyProject().find(project => project.projectId === projectId)
  return { boardIds, roomIds, agents: agents.map(row => row.agentId), withdrawn: withdrawn.map(row => row.agentId) }
}

test('an Agent is given a project there is, a new folder or a name alone; the same again is still one, and each side can be read', async t => {
  const { store } = await opened(t, 'give')
  const panel = store.attachToBoard({ boardId: 'b-panel', ...folder('panel', 10), title: '하늘테크 제어반' })
  assert.deepEqual(store.forAgent('jian'), [])
  const first = store.entrust({ agentId: 'jian', projectId: panel.id })
  assert.deepEqual(first, { agentId: 'jian', projectId: panel.id, title: '하늘테크 제어반', workspaceRoot: '/work/panel', identity: { dev: '1', ino: '10' }, entrustedAt: first.entrustedAt, withdrawnAt: null })
  assert.deepEqual(store.entrust({ agentId: 'jian', projectId: panel.id }), first)
  assert.deepEqual(store.entrust({ agentId: 'jian', folder: folder('panel', 10), title: 'panel' }), first, 'picking the Board folder is the same project under the name it has')

  const wiring = store.entrust({ agentId: 'jian', folder: folder('wiring', 20) })
  assert.equal(wiring.title, 'wiring', 'without a name it has the name of its folder')
  assert.deepEqual(store.entrust({ agentId: 'jian', folder: folder('wiring', 20), title: '바다산업 배선' }), wiring)
  const closing = store.entrust({ agentId: 'seoyeon', title: ' 12월 마감 ' })
  assert.deepEqual([closing.title, closing.workspaceRoot, closing.identity], ['12월 마감', null, null])
  assert.deepEqual(store.entrust({ agentId: 'seoyeon', title: '12월 마감' }), closing)
  assert.equal(store.entrust({ agentId: 'doyun', title: '12월 마감' }).projectId, closing.projectId, 'a name without a folder is that name, whoever has it')
  assert.equal(store.get(closing.projectId), null, 'and it is no folder project')
  // A name typed alone never brings the folder of a project that is called the same.
  assert.equal(store.entrust({ agentId: 'doyun', title: '하늘테크 제어반' }).workspaceRoot, null)

  store.entrust({ agentId: 'doyun', projectId: panel.id })
  assert.deepEqual(facts(store, panel.id), { boardIds: ['b-panel'], roomIds: [], agents: ['jian', 'doyun'], withdrawn: [] })
  assert.deepEqual(facts(store, wiring.projectId), { boardIds: [], roomIds: [], agents: ['jian'], withdrawn: [] })
  assert.deepEqual(names(store.forAgent('jian')), [[panel.id, '하늘테크 제어반'], [wiring.projectId, 'wiring']])

  for (const [input, code] of [[{ agentId: 'jian' }, 'INVALID_PROJECT_REQUEST'], [{ projectId: panel.id }, 'INVALID_PROJECT_REQUEST'], [{ agentId: 'jian', title: ' ' }, 'INVALID_PROJECT_REQUEST'], [{ agentId: 'jian', title: '두\n줄' }, 'INVALID_PROJECT_REQUEST'],
    [{ agentId: 'jian', projectId: panel.id, title: '새 이름' }, 'INVALID_PROJECT_REQUEST'], [{ agentId: 'jian', projectId: 'none' }, 'UNKNOWN_PROJECT'], [{ agentId: 'jian', folder: { workspaceRoot: 'work', identity: { dev: '1', ino: '1' } } }, 'INVALID_PROJECT_REQUEST'],
    [{ agentId: 'jian', folder: { workspaceRoot: '/work/x', identity: null } }, 'INVALID_PROJECT_REQUEST']]) assert.throws(() => store.entrust(input), { code }, JSON.stringify(input))
  assert.equal(store.forAgent('jian').length, 2)
})

test('a project an Agent has is not let go when no Board or room uses it any more; once taken back it is, and giving it again goes on with the same one', async t => {
  const h = await opened(t, 'keep')
  let { store } = h
  const panel = store.attachToBoard({ boardId: 'b', ...folder('panel', 10), title: '하늘테크 제어반' })
  store.setScripts({ projectId: panel.id, scripts: [{ name: '확인', command: 'npm test' }] })
  for (const agentId of ['jian', 'doyun']) store.entrust({ agentId, projectId: panel.id })
  store.attachToRoom({ roomId: 'r', ...folder('panel', 10) })
  store.inheritRoom({ roomId: 'r' })
  // The Board takes another folder: the Agents keep the one they have.
  const other = store.attachToBoard({ boardId: 'b', ...folder('other', 11) })
  assert.deepEqual([store.get(panel.id).scripts.length, store.placed(panel.id), store.placed(other.id)], [1, false, true])
  assert.deepEqual(store.forAgent('jian').map(row => row.workspaceRoot), ['/work/panel'])
  store = await h.restart()
  assert.deepEqual(store.list().map(project => project.id).sort(), [panel.id, other.id].sort())

  assert.equal(store.withdraw({ agentId: 'jian', projectId: panel.id }), true)
  assert.equal(store.withdraw({ agentId: 'jian', projectId: panel.id }), false, 'once')
  assert.ok(store.get(panel.id), 'the other Agent still has it')
  assert.deepEqual(facts(store, panel.id), { boardIds: [], roomIds: [], agents: ['doyun'], withdrawn: ['jian'] })
  store.withdraw({ agentId: 'doyun', projectId: panel.id })
  assert.equal(store.get(panel.id), null, 'nobody uses it now')
  store = await h.restart()
  assert.equal(store.get(panel.id), null, 'and nothing brings back what was taken back')
  assert.deepEqual(facts(store, panel.id), { boardIds: [], roomIds: [], agents: [], withdrawn: ['jian', 'doyun'] }, 'it can still be found to give again')
  assert.deepEqual(names([store.entrust({ agentId: 'jian', projectId: panel.id })]), [[panel.id, '하늘테크 제어반']])
  assert.equal(store.get(panel.id).workspaceRoot, '/work/panel')
  store.withdraw({ agentId: 'jian', projectId: panel.id })
  assert.equal(store.entrust({ agentId: 'jian', folder: folder('panel', 10) }).projectId, panel.id, 'picking its folder is the same project too')

  const closing = store.entrust({ agentId: 'seoyeon', title: '12월 마감' })
  store.withdraw({ agentId: 'seoyeon', projectId: closing.projectId })
  store = await h.restart()
  assert.deepEqual(store.forAgent('seoyeon'), [])
  assert.equal(store.entrust({ agentId: 'seoyeon', title: '12월 마감' }).projectId, closing.projectId)
  // The Board of a taken back project's folder: one folder, one project, still.
  store.withdraw({ agentId: 'jian', projectId: panel.id })
  const board = store.attachToBoard({ boardId: 'b2', ...folder('panel', 10) })
  assert.equal(store.everyProject().filter(project => project.workspaceRoot === '/work/panel').length, 1)
  assert.equal(store.entrust({ agentId: 'jian', projectId: board.id }).projectId, board.id)
})

test('one name for the Board and every Agent; a Board that picks its folder again does not take the name away', async t => {
  const { store } = await opened(t, 'name')
  const panel = store.attachToBoard({ boardId: 'b', ...folder('panel', 10) })
  assert.throws(() => store.rename({ projectId: panel.id, title: '하늘테크 제어반' }), { code: 'UNKNOWN_PROJECT' }, 'only a project an Agent has is named here')
  for (const agentId of ['jian', 'doyun']) store.entrust({ agentId, projectId: panel.id })
  assert.deepEqual(store.rename({ projectId: panel.id, title: ' 하늘테크 제어반 ' }), { projectId: panel.id, title: '하늘테크 제어반' })
  assert.deepEqual([store.forBoard('b').title, ...['jian', 'doyun'].map(agentId => store.forAgent(agentId)[0].title)], Array(3).fill('하늘테크 제어반'))
  assert.equal(store.attachToBoard({ boardId: 'b', ...folder('panel', 99) }).title, '하늘테크 제어반')
  assert.deepEqual([store.forAgent('jian')[0].title, store.forAgent('jian')[0].identity.ino], ['하늘테크 제어반', '99'], 'the Agent has the folder as it was picked now')
  assert.equal(store.attachToBoard({ boardId: 'b', ...folder('panel', 99), title: '하늘테크' }).title, '하늘테크')
  assert.equal(store.forAgent('doyun')[0].title, '하늘테크')
  const closing = store.entrust({ agentId: 'seoyeon', title: '12월 마감' })
  store.rename({ projectId: closing.projectId, title: '1월 마감' })
  assert.deepEqual([store.forAgent('seoyeon')[0].title, store.forAgent('seoyeon')[0].workspaceRoot], ['1월 마감', null])
  for (const title of ['', '두\n줄', 'x'.repeat(121), null]) assert.throws(() => store.rename({ projectId: closing.projectId, title }), { code: 'INVALID_PROJECT_REQUEST' })
})

test('a folder comes later to a name, or again to a project whose folder moved; a Board that has the project keeps its own', async t => {
  const h = await opened(t, 'folder')
  let { store } = h
  const closing = store.entrust({ agentId: 'seoyeon', title: '12월 마감' })
  store.entrust({ agentId: 'doyun', projectId: closing.projectId })
  assert.deepEqual(names([store.entrust({ agentId: 'seoyeon', projectId: closing.projectId, folder: folder('closing', 30) })]), [[closing.projectId, '12월 마감']])
  assert.deepEqual([store.get(closing.projectId).workspaceRoot, store.forAgent('doyun')[0].workspaceRoot], ['/work/closing', '/work/closing'], 'a project has one folder')
  // The folder was moved, and only Agents have it: the same project there.
  store.entrust({ agentId: 'doyun', projectId: closing.projectId, folder: folder('closing-2', 31) })
  assert.deepEqual([store.get(closing.projectId).workspaceRoot, store.list().length], ['/work/closing-2', 1])
  assert.throws(() => store.entrust({ agentId: 'jian', projectId: closing.projectId, folder: folder('x', 1) }), { code: 'UNKNOWN_PROJECT' }, 'an Agent without it cannot move it')

  // A Board has it too: the Board stays where it was, the Agent has the new place.
  const panel = store.attachToBoard({ boardId: 'b', ...folder('panel', 10), title: '하늘테크 제어반' })
  store.entrust({ agentId: 'jian', projectId: panel.id })
  const moved = store.entrust({ agentId: 'jian', projectId: panel.id, folder: folder('panel-2', 12) })
  assert.deepEqual([store.forBoard('b').id, store.forBoard('b').workspaceRoot, moved.title, moved.workspaceRoot], [panel.id, '/work/panel', '하늘테크 제어반', '/work/panel-2'])
  assert.notEqual(moved.projectId, panel.id)
  assert.equal(store.forAgent('jian').length, 1)
  // The same place, another folder there now: picked once, it is that project again for all of them.
  store.entrust({ agentId: 'jian', projectId: panel.id })
  const again = store.entrust({ agentId: 'jian', folder: folder('panel', 77) })
  assert.deepEqual([again.projectId, store.forBoard('b').identity.ino], [panel.id, '77'])

  // A name gets the folder of a project there is: they are one project from then on.
  const name = store.entrust({ agentId: 'jian', title: '제어반' })
  assert.equal(store.entrust({ agentId: 'jian', projectId: name.projectId, folder: folder('panel', 77) }).projectId, panel.id)
  store.withdraw({ agentId: 'jian', projectId: moved.projectId })
  store = await h.restart()
  assert.deepEqual(names(store.forAgent('jian')), [[panel.id, '하늘테크 제어반']])
  assert.equal(store.everyProject().some(project => project.projectId === name.projectId), false)
})

// ---- the way the screen asks ----

async function asked(t, options = {}) {
  const temp = await temporary(t, 'http'), registered = []
  const folders = Object.fromEntries(['panel', 'wiring'].map(name => [name, path.join(temp, name)]))
  for (const place of Object.values(folders)) { await fs.mkdir(place); await fs.writeFile(path.join(place, 'package.json'), '{"scripts":{"test":"node --test"}}') }
  const picks = { ...folders }
  const make = () => createEGDeskFileHttpAdapter({ draftDirectory: path.join(temp, 'drafts'), localOwnerScope: 'owner', agentProjects: true, onRootRegistered: root => { registered.push(root.absolutePath) },
    resolveRootSelection: async ({ selectionId }) => selectionId === 'cancel' ? null : picks[selectionId], ...options })
  let adapter = make()
  t.after(() => adapter.close())
  const call = async (operation, body = {}) => adapter.dispatch({ method: 'POST', pathname: EGDESK_FILE_ENDPOINTS[operation], body, ownerScope: 'owner' })
  const ok = async (operation, body) => { const { status, body: reply } = await call(operation, body); assert.equal(status, 200, JSON.stringify(reply)); return reply.result }
  return { temp, folders, picks, registered, call, ok, adapter: () => adapter, restart: async () => { await adapter.close(); adapter = make() } }
}

test('the screen gives, reads, names and takes back; a folder goes through the picker and the same look as a Board folder', async t => {
  const h = await asked(t)
  const board = await h.ok('attachProject', { boardId: 'b-panel', selectionId: 'panel', title: '하늘테크 제어반' })
  const panel = await h.ok('entrustProject', { agentId: 'jian', projectId: board.projectId })
  assert.deepEqual(panel, { projectId: board.projectId, title: '하늘테크 제어반', entrustedAt: panel.entrustedAt, name: 'panel', displayPath: h.folders.panel, status: 'connected' })
  const wiring = await h.ok('entrustProject', { agentId: 'jian', selectionId: 'wiring', title: '바다산업 배선' })
  assert.deepEqual([wiring.title, wiring.displayPath, wiring.status], ['바다산업 배선', h.folders.wiring, 'connected'])
  const closing = await h.ok('entrustProject', { agentId: 'seoyeon', title: '12월 마감' })
  assert.deepEqual(closing, { projectId: closing.projectId, title: '12월 마감', entrustedAt: closing.entrustedAt, status: 'no-folder' })
  assert.deepEqual(await h.ok('entrustProject', { agentId: 'jian', selectionId: 'cancel' }), { cancelled: true })
  assert.deepEqual(await h.ok('listAgentProjects', { agentId: 'jian' }), { agentId: 'jian', projects: [panel, wiring] })
  assert.deepEqual(await h.ok('listAgentProjects', { agentId: 'doyun' }), { agentId: 'doyun', projects: [] })
  const all = async () => Object.fromEntries((await h.ok('listProjects')).projects.map(project => [project.title, project]))
  assert.deepEqual(await all(), {
    '하늘테크 제어반': { projectId: panel.projectId, title: '하늘테크 제어반', boardIds: ['b-panel'], roomIds: [], agents: [{ agentId: 'jian', entrustedAt: panel.entrustedAt }], withdrawn: [], name: 'panel', displayPath: h.folders.panel },
    '바다산업 배선': { projectId: wiring.projectId, title: '바다산업 배선', boardIds: [], roomIds: [], agents: [{ agentId: 'jian', entrustedAt: wiring.entrustedAt }], withdrawn: [], name: 'wiring', displayPath: h.folders.wiring },
    '12월 마감': { projectId: closing.projectId, title: '12월 마감', boardIds: [], roomIds: [], agents: [{ agentId: 'seoyeon', entrustedAt: closing.entrustedAt }], withdrawn: [] },
  })
  assert.deepEqual(await h.ok('renameProject', { projectId: panel.projectId, title: '하늘테크' }), { projectId: panel.projectId, title: '하늘테크' })
  assert.equal((await h.ok('openProject', { boardId: 'b-panel' })).project.title, '하늘테크')
  assert.deepEqual(await h.ok('withdrawProject', { agentId: 'jian', projectId: wiring.projectId }), { agentId: 'jian', projectId: wiring.projectId, withdrawn: true })
  assert.equal((await h.ok('withdrawProject', { agentId: 'jian', projectId: wiring.projectId })).withdrawn, false)
  await h.restart()
  assert.deepEqual((await h.ok('listAgentProjects', { agentId: 'jian' })).projects.map(project => project.title), ['하늘테크'])
  assert.deepEqual((await all())['바다산업 배선'].withdrawn.map(row => row.agentId), ['jian'])

  for (const [operation, body, status, code] of [
    ['entrustProject', { projectId: panel.projectId }, 400, 'INVALID_PROJECT_REQUEST'], ['entrustProject', { agentId: 'jian' }, 400, 'INVALID_PROJECT_REQUEST'], ['entrustProject', { agentId: 'jian', projectId: 'none' }, 404, 'UNKNOWN_PROJECT'],
    ['entrustProject', { agentId: 'jian', absolutePath: h.folders.panel }, 400, 'UNEXPECTED_FIELD'], ['entrustProject', { agentId: 'jian', title: 'x', permission: 'open' }, 400, 'UNEXPECTED_FIELD'], ['entrustProject', { agentId: '', title: 'x' }, 400, 'INVALID_ID'],
    ['withdrawProject', { agentId: 'jian' }, 400, 'INVALID_PROJECT_REQUEST'], ['renameProject', { projectId: 'none', title: 'x' }, 404, 'UNKNOWN_PROJECT'], ['listAgentProjects', {}, 400, 'INVALID_PROJECT_REQUEST']]) {
    const reply = await h.call(operation, body)
    assert.deepEqual([reply.status, reply.body.code], [status, code], `${operation} ${JSON.stringify(body)}`)
  }
})

test('a Korean folder made on this machine is entrusted under its own name, and nothing says it was there under another', async t => {
  // The Mac's folder window hands a Korean name over taken apart; what is written down as a title is put together. The steps of the screen on the real store.
  const h = await asked(t), name = '바다산업 배선', at = path.join(h.temp, name.normalize('NFD'))
  await fs.mkdir(at)
  h.picks.korean = at
  const service = Object.fromEntries(['listProjects', 'listAgentProjects', 'entrustProject'].map(operation => [operation, body => h.ok(operation, body)]))
  const projects = createAgentProjects({ service: () => service, prepareFolder: async agentId => ({ displayPath: at, consume: fields => h.ok('entrustProject', { ...fields, agentId, selectionId: 'korean' }), cancel() {} }) })
  projects.begin('jian')
  await projects.pick()
  await projects.entrustNew()
  const { entrusted: [row] } = projects.view('jian')
  assert.deepEqual([projects.form().said, projects.form().error, row.title, row.folder], [`맡겼습니다: ${name}`, '', name, ''])
  assert.equal((await fs.stat(row.path)).ino, (await fs.stat(at)).ino)
})

test('a folder that is missing, cannot be reached or is a link is refused as it is for a Board, and nothing is written down', { skip: process.platform === 'win32' }, async t => {
  const h = await asked(t)
  await fs.symlink(h.folders.panel, path.join(h.temp, 'link'))
  await fs.writeFile(path.join(h.temp, 'file'), '')
  const closed = path.join(h.temp, 'closed')
  await fs.mkdir(path.join(closed, 'inside'), { recursive: true })
  await fs.chmod(closed, 0o000)
  Object.assign(h.picks, { missing: path.join(h.temp, 'missing'), link: path.join(h.temp, 'link'), 'link-slash': `${path.join(h.temp, 'link')}/`, file: path.join(h.temp, 'file'), closed: path.join(closed, 'inside'), relative: 'panel' })
  const refusals = {}
  for (const selectionId of ['missing', 'link', 'link-slash', 'file', 'closed', 'relative']) {
    const forBoard = await h.call('attachProject', { boardId: 'b', selectionId }), forAgent = await h.call('entrustProject', { agentId: 'jian', selectionId })
    assert.deepEqual(forAgent, forBoard, selectionId)
    refusals[selectionId] = forAgent.body.code
  }
  await fs.chmod(closed, 0o700)
  assert.deepEqual(refusals, { missing: 'ROOT_UNAVAILABLE', link: 'INVALID_ROOT', 'link-slash': 'INVALID_ROOT', file: 'INVALID_ROOT', closed: 'ROOT_UNAVAILABLE', relative: 'INVALID_ROOT' })
  assert.deepEqual(await h.ok('listProjects'), { projects: [] })

  // Given, then the folder is replaced or goes away: only that line says so.
  const [panel, wiring] = [await h.ok('entrustProject', { agentId: 'jian', selectionId: 'panel' }), await h.ok('entrustProject', { agentId: 'jian', selectionId: 'wiring' })]
  const states = async () => (await h.ok('listAgentProjects', { agentId: 'jian' })).projects.map(project => [project.projectId, project.status, project.reason])
  await fs.rename(h.folders.panel, `${h.folders.panel}-old`)
  assert.deepEqual(await states(), [[panel.projectId, 'reconnect-required', 'missing'], [wiring.projectId, 'connected', undefined]])
  await fs.symlink(h.folders.wiring, h.folders.panel)
  assert.equal((await states())[0][2], 'not-a-directory')
  await fs.rm(h.folders.panel); await fs.mkdir(h.folders.panel)
  assert.equal((await states())[0][2], 'identity-changed')
  assert.deepEqual((await h.ok('entrustProject', { agentId: 'jian', projectId: panel.projectId, selectionId: 'panel' })).status, 'connected', 'picked again, it is the same project')
  assert.deepEqual((await states()).map(row => row[1]), ['connected', 'connected'])
})

test('a disk that does not answer holds up only the lines on it, and asking again leaves no more reads waiting on it', async t => {
  const { lstat } = fsPromises
  let silent = null, waiting = 0
  t.mock.method(fsPromises, 'lstat', async (place, ...rest) => {
    if (silent?.includes(place)) { waiting += 1; return new Promise(() => {}) }
    const answer = await lstat.call(fsPromises, place, ...rest)
    if (path.basename(place) === 'wiring' && typeof answer.dev === 'bigint') answer.dev = 7n // another disk
    return answer
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  const h = await asked(t, { diskPatienceMs: 60 })
  h.picks.parts = path.join(h.temp, 'parts'); await fs.mkdir(h.picks.parts)
  for (const selectionId of ['panel', 'wiring', 'parts']) await h.ok('entrustProject', { agentId: 'jian', selectionId })
  const states = async () => (await h.ok('listAgentProjects', { agentId: 'jian' })).projects.map(project => [project.title, project.status, project.reason])
  assert.deepEqual(await states(), [['panel', 'connected', undefined], ['wiring', 'connected', undefined], ['parts', 'connected', undefined]])
  silent = [h.folders.panel, h.picks.parts]
  for (let time = 0; time < 3; time++) assert.deepEqual(await states(), [['panel', 'unknown', 'disk-not-answering'], ['wiring', 'connected', undefined], ['parts', 'unknown', 'disk-not-answering']])
  assert.equal(waiting, 1)
  assert.equal((await h.ok('listProjects')).projects.length, 3, 'the names of the whole list ask no disk')
})

test('the switch: the routes and the capability are there only with the list by Agent and this one on', async t => {
  assert.deepEqual([{}, { EGDESK_AGENT_PROJECTS: 'on' }, { EGDESK_AGENT_CHAT_LIST: 'on' }, { EGDESK_AGENT_CHAT_LIST: 'on', EGDESK_AGENT_PROJECTS: '1' }, { EGDESK_AGENT_CHAT_LIST: 'on', EGDESK_AGENT_PROJECTS: 'on' }].map(agentProjectsOn), [false, false, false, false, true])
  const h = await asked(t, { agentProjects: undefined })
  await h.ok('attachProject', { boardId: 'b', selectionId: 'panel' })
  const unknown = await h.adapter().dispatch({ method: 'POST', pathname: '/v1/files/projects/no-such', body: {}, ownerScope: 'owner' })
  for (const operation of ['entrustProject', 'withdrawProject', 'renameProject', 'listAgentProjects', 'listProjects']) assert.deepEqual(await h.call(operation, { agentId: 'jian', title: 'x' }), unknown, operation)
  assert.deepEqual((await look(path.join(h.temp, 'drafts'), tables)).map(table => table.name), ['bindings', 'projects', 'room_project_inheritance'])
  const given = []
  const mount = on => {
    for (const name of ['EGDESK_AGENT_CHAT_LIST', 'EGDESK_AGENT_PROJECTS']) if (on) process.env[name] = 'on'; else delete process.env[name]
    createEGDeskFileMount({ dataDir: '/unused', createNativeAdapter: () => ({ capability: 'unavailable' }), createHttpAdapter: options => { given.push(options.agentProjects); return {} } })
  }
  const before = { ...process.env }
  t.after(() => { for (const name of ['EGDESK_AGENT_CHAT_LIST', 'EGDESK_AGENT_PROJECTS']) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name] })
  mount(false); mount(true)
  assert.deepEqual(given, [undefined, true])
  assert.match(await fs.readFile(path.join(helperDir, 'codex-bridge-server.mjs'), 'utf8'), /\.\.\.\(agentProjectsOn\(\) \? \{ agentProjects: true \} : \{\}\),/)
  assert.match(await fs.readFile(path.join(helperDir, 'egdesk-real-engine-check.mjs'), 'utf8'), /'EGDESK_AGENT_PROJECTS',/)
})

// ---- being given a project is no permission ----

test('giving a project opens nothing: no root handle, no folder for any run, and the Board that gives its folder up lets it go', async t => {
  const released = [], h = await asked(t, { onRootReleased: root => released.push(root.absolutePath) })
  const wiring = await h.ok('entrustProject', { agentId: 'jian', selectionId: 'wiring' })
  const replies = [wiring, await h.ok('listAgentProjects', { agentId: 'jian' }), await h.ok('listProjects')]
  assert.deepEqual(h.registered, [], 'no folder was connected')
  assert.doesNotMatch(JSON.stringify(replies), /rootId|directoryId|identity|"ino"/)
  const workspace = scope => h.adapter().resolveProjectWorkspace({ ownerScope: 'owner', ...scope })
  for (const scope of [{}, { roomId: 'room-of-jian' }, { boardId: 'b' }, { boardId: 'b', roomId: 'room-of-jian' }]) assert.equal(await workspace(scope), null)
  // Neither the project's number nor its Agent's stands in for a Board or a room.
  for (const id of [wiring.projectId, 'jian']) for (const key of ['boardId', 'roomId']) {
    assert.equal(await workspace({ [key]: id }), null)
    assert.deepEqual(await h.ok('openProject', { [key]: id }), { project: null, source: null })
  }
  await assert.rejects(workspace({ projectTarget: { boardId: 'b', projectId: wiring.projectId, rootId: 'any' } }), { code: 'PROJECT_TARGET_CHANGED' })
  for (const [operation, body, code] of [['suggestProjectScripts', { projectId: wiring.projectId }, 'UNKNOWN_PROJECT'], ['listDirectory', { directoryId: wiring.projectId }, 'UNKNOWN_RESOURCE'], ['resolvePath', { rootId: wiring.projectId, path: 'package.json' }, 'UNKNOWN_ROOT']]) assert.equal((await h.call(operation, body)).body.code, code, operation)
  assert.deepEqual(h.registered, [])

  // A Board's folder, given to an Agent as well: when the Board gives it up nothing holds it open, though the Agent still has the project.
  const panel = await h.ok('attachProject', { boardId: 'b', selectionId: 'panel' })
  await h.ok('entrustProject', { agentId: 'jian', projectId: panel.projectId })
  const run = await workspace({ boardId: 'b', roomId: 'room-of-jian' })
  assert.deepEqual([run.absolutePath, run.source], [h.folders.panel, 'board'], 'a Board room works in its Board folder as before')
  const origin = { project: { fileOwnerScope: 'owner', projectId: run.projectId, source: 'board', boardId: 'b', roomId: 'room-of-jian', startCwd: run.absolutePath, fsIdentity: run.identity } }
  const past = () => h.adapter().resolveRunProjectOrigin({ ownerScope: 'owner', origin })
  assert.equal((await past()).verified, true)
  await h.ok('detachProject', { boardId: 'b' })
  assert.deepEqual(released, [h.folders.panel])
  assert.deepEqual([await workspace({ boardId: 'b', roomId: 'room-of-jian' }), (await past()).verified], [null, false])
  assert.deepEqual((await h.ok('listAgentProjects', { agentId: 'jian' })).projects.map(project => project.status), ['connected', 'connected'])
})

test('an Agent with a narrow limit is sent to the engine word for word as before it was given projects', async t => {
  const h = await asked(t)
  const profileDir = createPrivateQaTempDirectory('egdesk-agent-projects-profile-')
  const profiles = openProfileStore({ dataDir: profileDir, ownerHash: 'local-desktop-test' })
  t.after(async () => { profiles.close(); await fs.rm(profileDir, { recursive: true, force: true }) })
  const draft = profiles.createDraft({ name: '지안', avatar: { kind: 'initial', value: '지' }, role: '견적·발주', personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.',
    toolCeiling: { browser: 'observe', files: 'read', terminal: 'none', network: 'on', mcp: 'inherited' } })
  profiles.activate(draft.id, 1, null)
  await h.ok('attachProject', { boardId: 'b', selectionId: 'panel' })
  // The same words from a room of the Agent alone and from one on a Board, to a fake engine.
  const sent = async () => {
    const calls = [], replies = []
    let serial = 0
    const chat = new CodexChatRuntime({ profiles, verifyFile: async () => null, respond: (...args) => replies.push(args), resolveProjectWorkspace: scope => h.adapter().resolveProjectWorkspace({ ...scope, ownerScope: 'owner' }),
      request: async (method, { clientUserMessageId, ...params }) => {
        calls.push([method, params]) // all but a number made anew for each message
        if (method === 'thread/start') return { thread: { id: `thread-${++serial}` }, cwd: params.cwd || '/work', sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: params.approvalPolicy || 'on-request' }
        if (method === 'turn/start') return { turn: { id: `turn-${++serial}`, status: 'inProgress', items: [] } }
        if (method === 'config/read') return { config: { sandbox_mode: 'workspace-write' }, layers: [] }
        if (method === 'experimentalFeature/list') return { data: ['shell_tool', 'browser_use', 'browser_use_external', 'computer_use'].map(name => ({ name, enabled: params.threadId ? false : true, stage: 'stable' })), nextCursor: null }
        if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
        throw new Error(`Unexpected method: ${method}`)
      } })
    chat.setConnection(true)
    for (const scope of [{ clientThreadId: 'room-of-jian' }, { clientThreadId: 'room-on-board', boardId: 'b' }]) {
      const run = await chat.send({ ...scope, message: '바다산업 견적에 설치비도 들어 있어?', profileId: draft.id })
      for (const [id, method] of [['command', 'item/commandExecution/requestApproval'], ['file', 'item/fileChange/requestApproval']]) await chat.handleServerRequest({ id: `${scope.clientThreadId}-${id}`, method,
        params: { threadId: run.conversationId, turnId: run.runId, itemId: id, availableDecisions: ['accept', 'decline', 'cancel'], ...(id === 'command' ? { command: 'ls' } : {}) } })
    }
    return { calls, replies }
  }
  const before = await sent()
  assert.ok(before.calls.filter(([method]) => method === 'turn/start').length === 2 && before.replies.length > 0)
  const limits = profiles.runProfile(draft.id).toolCeiling
  await h.ok('entrustProject', { agentId: draft.id, selectionId: 'panel' })
  await h.ok('entrustProject', { agentId: draft.id, selectionId: 'wiring', title: '바다산업 배선' })
  await h.ok('entrustProject', { agentId: draft.id, title: '12월 마감' })
  assert.deepEqual(await sent(), before)
  assert.deepEqual(profiles.runProfile(draft.id).toolCeiling, limits)
  assert.equal(JSON.stringify(before.calls).includes(h.folders.wiring), false)
})
