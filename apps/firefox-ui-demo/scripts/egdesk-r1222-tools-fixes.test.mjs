import { syncBuiltinESMExports } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createEGDeskFileService } from '../helper/egdesk-file-service.mjs'

const source = await fs.readFile(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
function section(from, to) {
  const first = source.indexOf(from), end = source.indexOf(to, first + 1)
  if (first < 0 || end < 0) throw Error(from)
  return source.slice(first, end)
}
function run(code, scope) {
  return new Function(...Object.keys(scope), code)(...Object.values(scope))
}

test('remote title notifications coalesce, skip duplicates and preserve an edited card name', () => {
  const events = new Map(), pending = new Set(), paints = []
  const card = { isConnected: true, _egdPrevPageTitle: 'first' }
  const pageTitle = { textContent: 'first' }, browserState = { title: 'first' }
  const xulBrowser = { contentTitle: 'first', addEventListener: (name, fn) => events.set(name, fn) }
  const paint = () => { paints.push(browserState.title); pageTitle.textContent = card._egdPrevPageTitle = browserState.title }
  run(section('    const onBrowserTitle = ', '    // Top-level location changes between loads') +
    section('    card._syncBrowserTitleFromDom = ', '    card._restoreInitialTitle = '), {
    card, browserState, pageTitle, xulBrowser, syncBrowserChrome: paint, readBrowserTitle: () => xulBrowser.contentTitle,
    onBrowserLoadStart() {}, onBrowserLoadDone() {}, window: { setTimeout(fn) { pending.add(fn); return pending.size } },
  })
  const fire = name => { xulBrowser.contentTitle = name; events.get('pagetitlechanged')?.({target: xulBrowser}) }
  const flush = () => { for (const fn of pending) fn(); pending.clear() }
  for (let i = 1; i <= 50; i++) fire('page ' + i)
  flush(); assert.deepEqual(paints, ['page 50'])
  fire('page 50'); flush(); assert.equal(paints.length, 1)
  pageTitle.textContent = 'my name'; fire('changed'); flush(); assert.equal(pageTitle.textContent, 'my name')
  pageTitle.textContent = 'page 50'; fire('late'); card.isConnected = false; flush(); assert.equal(paints.length, 1)
})

test('only top-level navigation owns the loading indicator, including overlapping requests', () => {
  const calls = []
  const listener = run(section('    const browserLocationListener = {', '    card._browserLocationListener = ') + 'return browserLocationListener;', {
    card: {isConnected: true}, ChromeUtils: {generateQI() {}}, Ci: {nsIWebProgressListener: {STATE_START: 1, STATE_STOP: 16, STATE_IS_WINDOW: 8}},
    reportBrowserLoaded() {}, refreshBrowserProjections() {}, syncBrowserStateFromBrowser() {}, setBrowserLoading(value) {calls.push(value)},
  })
  const state = (loading, flag, top = true) => listener.onStateChange({isTopLevel: top, isLoadingDocument: loading}, {}, flag | 8)
  state(true, 1, false); state(true, 1); assert.deepEqual(calls, [true])
  state(true, 16); assert.deepEqual(calls, [true])
  state(false, 16); assert.deepEqual(calls, [true, false])
})

test('an address refused before any request opens does not keep saying it is loading', () => {
  const calls = []
  const listener = run(section('    const browserLocationListener = {', '    card._browserLocationListener = ') + 'return browserLocationListener;', {
    card: {isConnected: true}, ChromeUtils: {generateQI() {}}, Ci: {nsIWebProgressListener: {LOCATION_CHANGE_ERROR_PAGE: 2}},
    reportBrowserLocation() {}, enforceAgentNavigationGuard() {}, syncBrowserStateFromBrowser() {}, signinGuardOn: () => false, setBrowserLoading(value) {calls.push(value)},
  })
  listener.onLocationChange({isTopLevel: true}, null, {spec: 'http://127.0.0.1/'}, 0); assert.deepEqual(calls, [])
  listener.onLocationChange({isTopLevel: false}, null, {spec: 'http://127.0.0.1:9/'}, 2); assert.deepEqual(calls, [])
  listener.onLocationChange({isTopLevel: true}, null, {spec: 'http://127.0.0.1:9/'}, 2); assert.deepEqual(calls, [false])
})

test('back or forward inside one page (an address the page itself set, a #part) stops saying it is loading', () => {
  const calls = []
  const listener = run(section('    const browserLocationListener = {', '    card._browserLocationListener = ') + 'return browserLocationListener;', {
    card: {isConnected: true}, ChromeUtils: {generateQI() {}}, Ci: {nsIWebProgressListener: {LOCATION_CHANGE_SAME_DOCUMENT: 1, LOCATION_CHANGE_ERROR_PAGE: 2}},
    reportBrowserLocation() {}, enforceAgentNavigationGuard() {}, syncBrowserStateFromBrowser() {}, signinGuardOn: () => false, setBrowserLoading(value) {calls.push(value)},
  })
  const moved = (flags, loading = false, top = true) => listener.onLocationChange({isTopLevel: top, isLoadingDocument: loading}, null, {spec: 'http://127.0.0.1/list'}, flags)
  moved(0); assert.deepEqual(calls, [], 'another page has its own end')
  moved(1, true); assert.deepEqual(calls, [], 'the page is still loading')
  moved(1, false, false); assert.deepEqual(calls, [], 'a frame inside')
  moved(1); assert.deepEqual(calls, [false])
})

test('the eight-second fallback distinguishes a pending navigation from a missing end event', () => {
  const card = {isConnected: true}, browserState = {loading: true}
  const progress = { isLoadingDocument: true }
  card.querySelector = () => ({webProgress: progress})
  const hold = run(section('  function browserWaitHold(', '  function browserWaitEnd(') + 'return browserWaitHold;', {
    longWaitOn: false, designVirtualWatch: {isOn: () => true}, browserWaitEnd() {},
  })
  assert.equal(hold(card, browserState), true)
  progress.isLoadingDocument = false
  assert.equal(hold(card, browserState), false)
})

test('denied reads and vanished files stay distinct without exposing filesystem paths', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'file-check-')))
  t.after(() => fs.rm(root, {recursive: true, force: true}))
  const name = 'restricted.txt', full = path.join(root, name)
  await fs.writeFile(full, 'content')
  const service = createEGDeskFileService({draftStore: {create() {}, get() {}, compareAndSwap() {}}})
  const { directoryId } = await service.registerRoot(root)
  const fileId = (await service.listDirectory({directoryId})).entries.find(e => e.name === name).id
  const open = fs.open
  for (const code of ['EACCES', 'EPERM']) {
    const mock = t.mock.method(fs, 'open', async (target, ...rest) => {
      if (target === full) throw Object.assign(Error(full), { code, path: full })
      return open(target, ...rest)
    })
    syncBuiltinESMExports()
    try {
      await assert.rejects(service.readFile({fileId}), error => {
        assert.equal(error.code, code)
        assert.equal(error.httpStatus, 403)
        assert.ok(![error.message, JSON.stringify(error)].some(s => s.includes(name) || s.includes(root)))
        return true
      })
    } finally { mock.mock.restore(); syncBuiltinESMExports() }
  }
  await fs.unlink(full)
  await assert.rejects(service.readFile({fileId}), {code: 'RESOURCE_UNAVAILABLE'})
})

const methods = async (file, begin, end) => {
  const body = await fs.readFile(new URL(file, import.meta.url), 'utf8')
  return body.slice(body.indexOf(begin), body.indexOf(end, body.indexOf(begin)))
}
for (const code of ['EACCES', 'EPERM']) {
  const readFile = async () => { throw Object.assign(Error('denied'), {code}) }
  test(`${code}: source status remains readable`, async () => {
    const status = run(await methods('../helper/egdesk-file-service.mjs', '  async function sourceStatus(', '  async function reconnectDraft(') + 'return sourceStatus', {
      readFile, asObj: value => value, requireDraft: async () => ({fileId: 'file'}),
    })
    assert.deepEqual(await status({draftId: 'draft'}), {status: 'unavailable', reason: code})
  })
  test(`${code}: unavailable package.json means no suggestions`, async () => {
    const body = await methods('../helper/egdesk-file-http.mjs', '    // suggestProjectScripts:', '  async function dispatch(')
    const suggest = run('return async function () {\n' + body, {
      body: {projectId: 'folder'}, store: {get: async id => ({id})}, projects: {}, connectProject: async () => ({status: 'connected', root: {}}),
      service: {resolvePath: async () => ({kind: 'file'}), readFile},
    })
    assert.deepEqual(await suggest(), {projectId: 'folder', suggestions: []})
  })
  test(`${code}: review falls back to the stored baseline and leaves the copy editable`, async () => {
    const body = await methods('../overlay/resources/EGDeskFileView.sys.mjs', '  async function review() {', '    const diffView = (live')
    const edit = []
    const review = run('let sourceDisconnected = false;\n' + body + 'return sourceDisconnected } return review', {
      draft: {id: 'draft'}, operation: 1, activeFileId: 'file', originalNow: null, service: {readFile}, present: () => true,
      flush: async () => {}, setEditable: value => edit.push(value),
    })
    assert.equal(await review(), true)
    assert.deepEqual(edit, [true])
  })
}

test('DOM readiness and the final remote stop both refresh projections', () => {
  const calls = [], webProgress = {isLoadingDocument: true, isTopLevel: true}
  const api = run(section('    const onBrowserLoadStart = () => {', '    const onBrowserPageZoom = ') +
    section('    const browserLocationListener = {', '    card._browserLocationListener = ') + 'return {onBrowserLoadDone, browserLocationListener}', {
    xulBrowser: {webProgress}, card: {isConnected: true}, ChromeUtils: {generateQI() {}},
    Ci: {nsIWebProgressListener: {STATE_START: 1, STATE_STOP: 16, STATE_IS_WINDOW: 8}},
    agentProjection: {invalidate: () => calls.push('agent')}, presentation: {invalidate: () => calls.push('page')},
    state: {refreshSemanticProjections: () => calls.push('semantic')}, reportBrowserLoaded() {},
    syncBrowserStateFromBrowser() {}, setBrowserLoading: value => calls.push(value),
  })
  api.onBrowserLoadDone({type: 'DOMContentLoaded'})
  assert.deepEqual(calls.splice(0), ['agent', 'page', 'semantic'])
  webProgress.isLoadingDocument = false
  api.browserLocationListener.onStateChange(webProgress, {}, 24)
  assert.deepEqual(calls.sort(), [false, 'agent', 'page', 'semantic'].sort())
})
