import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createEGDeskFileHttpAdapter } from './egdesk-file-http.mjs'
import { openWorkflowRuntime } from './egdesk-workflow-runtime.mjs'
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs'
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs'

// The real File service, project store and watcher; only the operating system's watch is counted instead of started.
async function setup(t) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'egdesk-folder-release-')))
  const open = new Map(), log = [], used = new Set()
  const watch = (folder, _options, tell) => {
    const name = path.basename(folder)
    log.push(`+${name}`); open.set(name, tell)
    return { on() {}, close() { log.push(`-${name}`); open.delete(name) } }
  }
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, verifyFile: async () => null, emit() {} })
  const workflow = await openWorkflowRuntime({ dataDir: path.join(base, 'data'), chat, ensureAuth: async () => {}, getOwnerKey: () => 'id:a', watch, rootInUse: id => used.has(id) })
  const adapter = createEGDeskFileHttpAdapter({ draftDirectory: path.join(base, 'drafts'), projectDirectory: path.join(base, 'projects'),
    resolveRootSelection: ({ selectionId }) => path.join(base, selectionId),
    onRootRegistered: root => workflow.watchRoot(root), onRootReleased: root => workflow.releaseRoot(root) })
  t.after(async () => { await adapter.close(); await workflow.close(); await rm(base, { recursive: true, force: true }) })
  const ask = async (route, body) => (await adapter.dispatch({ method: 'POST', pathname: `/v1/files/${route}`, body })).body.result
  const folder = async name => { await mkdir(path.join(base, name), { recursive: true }); return name }
  const show = root => ask('list', { directoryId: root.directoryId })
  const connect = async name => { const root = await ask('roots', { selectionId: await folder(name) }); await show(root); return root }
  const leave = root => ask('roots/release', { rootId: root.rootId })
  const attach = async (boardId, name) => ask('projects/attach', { boardId, selectionId: await folder(name) })
  const events = []
  workflow.bus.subscribe({ owner: 'egdesk-local', topics: ['file.changed'] }, event => { events.push(event.payload) })
  return { base, open, log, used, workflow, ask, connect, show, leave, attach, events }
}

test('nine folders opened and left one after another: the ninth is still watched', async t => {
  const desk = await setup(t)
  for (let i = 1; i <= 8; i++) await desk.leave(await desk.connect(`f${i}`))
  const ninth = await desk.connect('f9')
  assert.deepEqual([...desk.open.keys()], ['f9'])
  desk.open.get('f9')('rename', 'new.txt')
  await new Promise(resolve => setTimeout(resolve, 300))
  await desk.workflow.bus.flush()
  assert.deepEqual(desk.events, [{ rootId: ninth.rootId, relativePath: 'new.txt', change: 'rename' }])
})

test('a folder refused because every place was taken is watched when one comes free, in the order they came', async t => {
  const desk = await setup(t), roots = []
  for (let i = 1; i <= 11; i++) roots.push(await desk.connect(`f${i}`))
  const names = () => [...desk.open.keys()]
  assert.deepEqual(names(), ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'])
  await desk.leave(roots[8]) // f9 is closed while it waits
  await desk.leave(roots[0])
  assert.deepEqual(names().slice(-2), ['f8', 'f10'])
  await desk.show(roots[10]); assert.equal(desk.open.has('f11'), false, 'still no place')
  await desk.leave(roots[1])
  assert.deepEqual([names().length, names().at(-1), desk.open.has('f9')], [8, 'f11', false])
  const before = desk.log.length
  for (const root of roots.slice(2, 8)) await desk.show(root)
  await desk.show(roots[10])
  assert.equal(desk.log.length, before, 'each is watched once')
  await desk.show(roots[8]); await desk.leave(roots[9])
  assert.equal(names().at(-1), 'f9', 'shown again, it waits again')
})

test('a folder whose watch was refused is asked for again when it is shown', async t => {
  let place = false
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'egdesk-folder-refused-'))), asked = []
  const adapter = createEGDeskFileHttpAdapter({ draftDirectory: path.join(base, 'drafts'), resolveRootSelection: () => base, onRootRegistered: root => { asked.push(root.rootId); return place } })
  t.after(async () => { await adapter.close(); await rm(base, { recursive: true, force: true }) })
  const ask = async (route, body) => (await adapter.dispatch({ method: 'POST', pathname: `/v1/files/${route}`, body })).body.result
  const root = await ask('roots', { selectionId: 'x' }), show = () => ask('list', { directoryId: root.directoryId })
  await show(); assert.equal(asked.length, 2)
  place = true; await show(); await show()
  assert.equal(asked.length, 3)
})

test('a folder shown again is watched before it is read, and what was seen before leaving is still told', async t => {
  const desk = await setup(t), root = await desk.connect('a')
  desk.open.get('a')('change', 'late.txt')
  await desk.leave(root)
  await desk.workflow.bus.flush()
  assert.deepEqual(desk.events.map(event => event.relativePath), ['late.txt'])
  assert.equal(desk.open.size, 0)
  await writeFile(path.join(desk.base, 'a', 'meanwhile.txt'), 'x')
  assert.deepEqual((await desk.show(root)).entries.map(entry => entry.name), ['meanwhile.txt'])
  assert.deepEqual(desk.log, ['+a', '-a', '+a'])
  await desk.show(root)
  assert.equal(desk.log.length, 3, 'reading a watched folder starts nothing')
})

test('a folder a project still names stays watched until the last Board or room gives it up', async t => {
  const desk = await setup(t), first = await desk.attach('b1', 'p')
  await desk.attach('b2', 'p')
  assert.deepEqual(await desk.leave(first), { released: false }, 'the second Board brought a newer handle, and the older one went then')
  assert.equal(desk.open.size, 1)
  const { project } = await desk.ask('projects/open', { boardId: 'b1' })
  await desk.show(project)
  assert.deepEqual(await desk.leave(project), { released: false })
  await desk.ask('projects/detach', { boardId: 'b1' })
  assert.equal(desk.open.size, 1)
  await desk.ask('projects/detach', { boardId: 'b2' })
  assert.deepEqual(desk.log, ['+p', '-p'])
})

test('a change seen just before the bridge closes reaches who listens, and closing does not wait for the timer', async t => {
  const desk = await setup(t), root = await desk.connect('a')
  desk.open.get('a')('change', 'last.txt')
  const started = performance.now()
  await desk.workflow.close()
  const took = performance.now() - started
  assert.deepEqual(desk.events, [{ rootId: root.rootId, relativePath: 'last.txt', change: 'change' }])
  assert.equal(desk.open.size, 0); assert.ok(took < 200, `${took} ms`)
})

test('a Board that takes another folder lets go of the old one, but not under a card that shows it', async t => {
  const desk = await setup(t), old = await desk.attach('b1', 'old')
  await desk.show(old)
  await desk.attach('b1', 'new')
  assert.deepEqual([...desk.open.keys()], ['old', 'new'])
  await desk.leave(old)
  assert.deepEqual([...desk.open.keys()], ['new'])
})

test('a folder a task or a conversation waits for stays watched, and goes with the next change of folders', async t => {
  const desk = await setup(t), talk = await desk.connect('talk'), task = await desk.connect('task')
  desk.used.add(talk.rootId)
  const gates = t.mock.method(desk.workflow.graph, 'openGates', () => [{ gate: { gateId: 'g', kind: 'file', root: task.rootId, relativeGlob: '*' } }])
  await desk.leave(talk); await desk.leave(task)
  assert.deepEqual([...desk.open.keys()], ['talk', 'task'])
  desk.used.clear(); gates.mock.restore()
  await desk.connect('next')
  assert.deepEqual([...desk.open.keys()], ['next'])
})

test('a task that starts to wait for a folder already left has it watched while it waits', async t => {
  const desk = await setup(t), root = await desk.connect('a')
  await desk.leave(root)
  const { graph } = desk.workflow
  const scope = { graphId: 'g', requestId: 'q', runId: 'r', parentTaskId: null, requestedBy: 'local-user' }
  await graph.submitGraph({ ...scope, tasks: [{ taskId: 't', ownerId: 'o', sourceRef: 's', dependsOn: [], approvalRequired: false,
    gates: [{ gateId: 'file', kind: 'file', root: root.rootId, relativeGlob: '*.pdf' }] }] })
  assert.deepEqual([...desk.open.keys()], ['a'])
  await graph.cancelGraph(scope)
  assert.equal(desk.open.size, 0)
})

// A screen just large enough for the File card; the File view is a stand-in that shows one folder.
function screen(t) {
  class Node {
    constructor(tag) { Object.assign(this, { tag, children: [], dataset: {}, style: {}, className: '', hidden: false, textContent: '', parent: null }) }
    get isConnected() { return this === body || !!this.parent?.isConnected }
    append(...nodes) { for (const node of nodes) if (node instanceof Node) { node.parent = this; this.children.push(node) } }
    appendChild(node) { this.append(node); return node }
    prepend(...nodes) { this.append(...nodes) }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes) }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); this.parent = null }
    setAttribute() {} removeAttribute() {} getAttribute() { return null } addEventListener() {} contains() { return false } focus() {}
    querySelector() { return null }
    querySelectorAll() { return [] }
    getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 400, right: 600, bottom: 400 } }
    get classList() { return { contains: () => false, add() {}, remove() {}, toggle() {} } }
  }
  const body = new Node('body'), document = { body, hidden: false, addEventListener() {}, createElement: tag => new Node(tag), querySelector: () => null, querySelectorAll: () => [] }
  const el = (tag, props = {}, ...children) => { const node = new Node(tag); node.className = props?.class || ''; node.append(...children); return node }
  const released = [], cleanups = new Map()
  const module = { createEGDeskFileServiceCallbacks: () => ({ releaseRoot: async ({ rootId }) => { released.push(rootId) } }), createEGDeskNativeFilePickers: () => ({}),
    createEGDeskFileView: ({ onState }) => {
      let rootId = null
      const snapshot = () => ({ rootId, sourceConnection: 'connected' })
      return { element: new Node('div'), snapshot, openRoot: async root => { rootId = root.rootId; onState(snapshot()); return true }, close: async () => true, destroySync: () => true }
    } }
  const globals = { document, window: { AbortController, setTimeout, clearTimeout, innerWidth: 1200, innerHeight: 800, addEventListener() {} },
    ResizeObserver: class { observe() {} disconnect() {} }, ChromeUtils: { importESModule: () => module } }
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
    t.after(() => { if (saved) Object.defineProperty(globalThis, key, saved); else delete globalThis[key] })
  }
  const zone = createFileCardZone({ FileCardState, allocCardSeq: () => 1, boardNotice() {}, chatBindingNonce: () => 'n', chatInputSourceForView() {}, cloneJson: structuredClone, el,
    focusCanvasCard() {}, getCodexThreadById() {}, getProjectTarget: () => null, markAgendaDirty() {}, openChatInputPanel() {},
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 600, height: 400 }), revealPlacedCanvasCard() {}, spawnTerminalCard() {},
    spawnDeskWindowShell: () => {
      const card = el('article'), slots = { identity: el('header'), actions: el('nav'), content: el('main') }
      card.append(...Object.values(slots)); body.append(card)
      return { root: card, slots, registerCleanup: run => cleanups.set(card, run) }
    }, state: { codex: {} } })
  const spawn = async rootId => {
    const card = zone.spawnFileCard({ openMode: 'new', record: { root: { rootId, directoryId: `d-${rootId}`, name: rootId } } })
    await card._fileReady
    return card
  }
  return { spawn, released, cleanups, settle: () => new Promise(resolve => setTimeout(resolve, 5)) }
}

test('a File card lets go of its folder when it takes another or closes, unless another card shows it', async t => {
  const { spawn, released, cleanups, settle } = screen(t)
  const one = await spawn('r1'), two = await spawn('r1')
  await one._fileView.openRoot({ rootId: 'r2', directoryId: 'd2' })
  await settle()
  assert.deepEqual(released, [], 'the other card still shows it')
  await two._beforeClose()
  await settle()
  assert.deepEqual(released, ['r1'])
  cleanups.get(two)(); cleanups.get(one)()
  await settle()
  assert.deepEqual(released, ['r1', 'r2'], 'once each')
})
