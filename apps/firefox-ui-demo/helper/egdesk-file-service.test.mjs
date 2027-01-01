import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createEGDeskFileService, DEFAULT_SEARCH_IGNORES, lineDiff } from './egdesk-file-service.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { createEGDeskGitReview } from './egdesk-git-review.mjs'
import { createEGDeskFileView, createEGDeskGitStateIndex, EGDESK_GIT_STATE_LABELS, loadEGDeskFileViewPart, normalizeFileChangedEvent, parentFolderOf, suggestEGDeskCopyName } from '../overlay/resources/EGDeskFileView.sys.mjs'
import { fileImageInfo } from '../overlay/resources/EGDeskFilePicture.sys.mjs'
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs'
import * as DiffView from '../overlay/resources/EGDeskDiffView.sys.mjs'
import * as RunResult from '../overlay/resources/EGDeskRunResult.sys.mjs'
import * as ChangeReview from '../overlay/resources/EGDeskChangeReview.mjs'
import * as TerminalState from '../overlay/resources/EGDeskTerminalState.sys.mjs'

function draftStore() {
  const records = new Map()
  return {
    records,
    async create(record) { assert.equal(records.has(record.id), false); records.set(record.id, structuredClone(record)) },
    async get(id) { return structuredClone(records.get(id) || null) },
    async compareAndSwap(id, expectedHead, next) {
      if (records.get(id)?.head !== expectedHead) throw Object.assign(new Error('conflict'), { code: 'DRAFT_CONFLICT' })
      records.set(id, structuredClone(next))
      return structuredClone(next)
    },
  }
}

// Test-only provider fixture. The native descriptor operation is supplied and
// verified by the platform integration; this fixture tests the service contract.
const createOnlyFixture = {
  capability: 'descriptor-relative-create-only',
  async createFile({ rootPath, relativeDirectory, fileName, bytes }) {
    const target = path.join(rootPath, relativeDirectory, fileName)
    const file = await fs.open(target, 'wx', 0o600)
    try { await file.writeFile(bytes); await file.sync(); const stat = await file.stat({ bigint: true }); return { created: true, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, dev: String(stat.dev), ino: String(stat.ino) } }
    finally { await file.close() }
  },
}

async function fixture(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-file-test-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const store = draftStore()
  const service = createEGDeskFileService({ draftStore: store, ...options })
  const rootHandle = await service.registerRoot(root)
  return { root, store, service, rootHandle }
}

async function fileId(service, directoryId, name) {
  const listed = await service.listDirectory({ directoryId })
  return listed.entries.find(entry => entry.name === name)?.id
}

test('opaque root handles, bounded listing/search, and symlinks never grant traversal', async t => {
  const { root, service, rootHandle } = await fixture(t)
  await fs.mkdir(path.join(root, 'folder'))
  await fs.writeFile(path.join(root, 'folder', 'needle.txt'), 'safe')
  await fs.writeFile(path.join(root, 'alpha.txt'), 'A')
  await fs.writeFile(path.join(root, 'beta.txt'), 'B')
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-outside-'))
  t.after(() => fs.rm(outside, { recursive: true, force: true }))
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret')
  await fs.symlink(outside, path.join(root, 'outside-link'))
  const listed = await service.listDirectory({ directoryId: rootHandle.directoryId, limit: 1 })
  assert.equal(listed.entries.length, 1)
  assert.equal(listed.nextCursor, 1)
  const full = await service.listDirectory({ directoryId: rootHandle.directoryId })
  assert.equal(full.entries.find(entry => entry.name === 'outside-link').kind, 'blocked')
  assert.equal(full.entries.find(entry => entry.name === 'outside-link').id, undefined)
  const found = await service.search({ rootId: rootHandle.rootId, query: 'needle', limit: 1 })
  assert.equal(found.matches[0].relativePath, path.join('folder', 'needle.txt'))
  assert.equal(found.scope, 'names')
  assert.equal((await service.search({ rootId: rootHandle.rootId, query: 'secret' })).matches.length, 0)
  await assert.rejects(service.readFile({ fileId: '../../secret.txt' }), { code: 'UNKNOWN_RESOURCE' })
  await assert.rejects(service.listDirectory({ directoryId: rootHandle.directoryId, limit: 201 }), { code: 'INVALID_LIMIT' })
  await assert.rejects(service.registerRoot(path.join(root, 'outside-link')), { code: 'INVALID_ROOT' })
})

test('read returns exact bytes and hash, while binary and invalid UTF-8 stay non-editable', async t => {
  const { root, service, rootHandle } = await fixture(t)
  const textBytes = Buffer.from('한글\r\nline two\n', 'utf8')
  await fs.writeFile(path.join(root, 'text.txt'), textBytes)
  await fs.writeFile(path.join(root, 'binary.bin'), Buffer.from([0, 1, 2, 3]))
  await fs.writeFile(path.join(root, 'invalid.txt'), Buffer.from([0xc3, 0x28]))
  const textId = await fileId(service, rootHandle.directoryId, 'text.txt')
  const read = await service.readFile({ fileId: textId })
  assert.deepEqual(Buffer.from(read.bytesBase64, 'base64'), textBytes)
  assert.equal(read.sha256, createHash('sha256').update(textBytes).digest('hex'))
  assert.equal(read.text, textBytes.toString('utf8'))
  assert.equal(read.kind, 'text')
  for (const name of ['binary.bin', 'invalid.txt']) {
    const id = await fileId(service, rootHandle.directoryId, name)
    const result = await service.readFile({ fileId: id })
    assert.equal(result.kind, 'binary-or-invalid-utf8')
    assert.equal(result.text, null)
    await assert.rejects(service.createDraft({ fileId: id }), { code: 'UNSUPPORTED_EDIT' })
  }
  const bom = Buffer.from('\ufeff한글\r\n', 'utf8')
  await fs.writeFile(path.join(root, 'bom.txt'), bom)
  const bomId = await fileId(service, rootHandle.directoryId, 'bom.txt')
  const bomDraft = await service.createDraft({ fileId: bomId })
  assert.deepEqual(Buffer.from(bomDraft.text, 'utf8'), bom)
  await assert.rejects(service.updateDraft({ draftId: bomDraft.id, expectedHead: bomDraft.head, text: '\ud800', operationId: 'invalid-unicode' }), { code: 'INVALID_TEXT' })
})

test('managed expected-head save and diff never overwrite the external original', async t => {
  const { root, service, rootHandle } = await fixture(t)
  const original = path.join(root, 'work.txt')
  await fs.writeFile(original, 'first\nsecond\nthird\n')
  const id = await fileId(service, rootHandle.directoryId, 'work.txt')
  const opened = await service.createDraft({ fileId: id })
  const changed = await service.updateDraft({ draftId: opened.id, expectedHead: opened.head, text: 'first\nchanged\nthird\n', operationId: 'edit-1' })
  assert.equal(changed.bufferRevision, 1)
  const diff = await service.diffDraft({ draftId: opened.id })
  assert.deepEqual(diff.hunks, [{ baseStartLine: 2, baseLines: ['second'], currentStartLine: 2, currentLines: ['changed'] }])
  await assert.rejects(service.saveDraft({ draftId: opened.id, expectedHead: opened.head, bufferRevision: 1, operationId: 'old-save' }), { code: 'DRAFT_CONFLICT' })
  await assert.rejects(service.saveDraft({ draftId: opened.id, expectedHead: changed.head, bufferRevision: 0, operationId: 'wrong-buffer' }), { code: 'BUFFER_CONFLICT' })
  const saved = await service.saveDraft({ draftId: opened.id, expectedHead: changed.head, bufferRevision: 1, operationId: 'save-1' })
  assert.equal(saved.receipt.mode, 'managed-working-copy')
  assert.equal(saved.receipt.originalUpdated, false)
  assert.equal(saved.draft.savedRevision, 1)
  assert.equal(await fs.readFile(original, 'utf8'), 'first\nsecond\nthird\n')
  await fs.writeFile(original, 'external write')
  assert.equal((await service.sourceStatus({ draftId: opened.id })).status, 'changed')
  assert.equal((await service.readDraft({ draftId: opened.id })).text, 'first\nchanged\nthird\n')
  await fs.rm(original)
  assert.equal((await service.sourceStatus({ draftId: opened.id })).status, 'unavailable')
  assert.equal((await service.readDraft({ draftId: opened.id })).text, 'first\nchanged\nthird\n')
})

test('capture source resolves exact edited working-copy bytes without reading the original', async t => {
  const { root, service, rootHandle } = await fixture(t)
  const original = path.join(root, 'data.json')
  await fs.writeFile(original, '{"version":1}\n')
  const id = await fileId(service, rootHandle.directoryId, 'data.json')
  const opened = await service.createDraft({ fileId: id })
  const edited = await service.updateDraft({ draftId: opened.id, expectedHead: opened.head, text: '{"version":2}\n', operationId: 'edit-v2' })
  const ref = { fileId: id, draftId: edited.id, head: edited.head, revision: edited.bufferRevision }
  const captured = await service.resolveCaptureSource(ref)
  assert.deepEqual(captured.bytes, Buffer.from('{"version":2}\n'))
  assert.equal(captured.mime, 'application/json')
  assert.equal(captured.name, 'data.json')
  assert.equal(captured.sha256, createHash('sha256').update(captured.bytes).digest('hex'))
  assert.deepEqual(captured.captureRef, ref)
  assert.deepEqual(captured.location, { rootId: rootHandle.rootId, relativePath: 'data.json' })
  assert.equal(await fs.readFile(original, 'utf8'), '{"version":1}\n')
  await fs.rm(original)
  assert.deepEqual((await service.resolveCaptureSource(ref)).bytes, captured.bytes)
  await assert.rejects(service.resolveCaptureSource({ ...ref, path: original }), { code: 'INVALID_CAPTURE_REF' })
  await assert.rejects(service.resolveCaptureSource({ ...ref, fileId: 'other-file' }), { code: 'CAPTURE_STALE' })
  await assert.rejects(service.resolveCaptureSource({ ...ref, revision: ref.revision - 1 }), { code: 'CAPTURE_STALE' })
  const next = await service.updateDraft({ draftId: edited.id, expectedHead: edited.head, text: '{"version":3}\n', operationId: 'edit-v3' })
  await assert.rejects(service.resolveCaptureSource(ref), { code: 'CAPTURE_STALE' })
  assert.deepEqual((await service.resolveCaptureSource({ ...ref, head: next.head, revision: next.bufferRevision })).bytes, Buffer.from('{"version":3}\n'))
})

test('capture source location follows the registered file resource and is absent for a disconnected working copy', async t => {
  const { root, store, service, rootHandle } = await fixture(t, { gitReview: null })
  await fs.mkdir(path.join(root, 'notes'))
  const original = path.join(root, 'notes', '한글.md')
  await fs.writeFile(original, 'immutable working copy')
  const found = await service.search({ rootId: rootHandle.rootId, query: '한글' })
  const opened = await service.createDraft({ fileId: found.matches[0].id })
  const ref = { fileId: opened.fileId, draftId: opened.id, head: opened.head, revision: opened.bufferRevision }
  // A draft's retained rootId is not a grant to invent a connected location.
  store.records.get(opened.id).rootId = 'stale-draft-root'
  const captured = await service.resolveCaptureSource(ref)
  assert.deepEqual(captured.location, { rootId: rootHandle.rootId, relativePath: 'notes/한글.md' })
  await fs.rm(original)
  assert.deepEqual((await service.resolveCaptureSource(ref)).location, captured.location)
  const reopened = createEGDeskFileService({ draftStore: store })
  const disconnected = await reopened.resolveCaptureSource(ref)
  assert.equal(disconnected.location, undefined)
  assert.deepEqual(disconnected.bytes, captured.bytes)
  assert.equal(disconnected.sha256, captured.sha256)
  assert.ok(!JSON.stringify(disconnected).includes(root))
})

test('Save As delegates to the native provider contract and a collision retains the draft', async t => {
  const { root, service, rootHandle } = await fixture(t, { createOnlyAdapter: createOnlyFixture })
  await fs.writeFile(path.join(root, 'work.txt'), 'original')
  await fs.writeFile(path.join(root, 'taken.txt'), 'keep me')
  const id = await fileId(service, rootHandle.directoryId, 'work.txt')
  const draft = await service.createDraft({ fileId: id })
  const updated = await service.updateDraft({ draftId: draft.id, expectedHead: draft.head, text: 'draft body', operationId: 'edit-1' })
  for (const fileName of ['../escape.txt', '/absolute.txt', 'sub/file.txt']) {
    await assert.rejects(service.saveAs({ draftId: draft.id, expectedHead: updated.head, directoryId: rootHandle.directoryId, fileName, operationId: 'bad-path' }), { code: 'INVALID_NAME' })
  }
  await assert.rejects(service.saveAs({ draftId: draft.id, expectedHead: updated.head, directoryId: rootHandle.directoryId, fileName: 'taken.txt', operationId: 'collision' }), { code: 'TARGET_EXISTS' })
  assert.equal(await fs.readFile(path.join(root, 'taken.txt'), 'utf8'), 'keep me')
  const receipt = await service.saveAs({ draftId: draft.id, expectedHead: updated.head, directoryId: rootHandle.directoryId, fileName: 'copy.txt', operationId: 'save-as' })
  assert.equal(receipt.originalUpdated, false)
  assert.equal(receipt.sha256, createHash('sha256').update('draft body').digest('hex'))
  assert.equal(await fs.readFile(path.join(root, 'copy.txt'), 'utf8'), 'draft body')
  assert.equal(await fs.readFile(path.join(root, 'work.txt'), 'utf8'), 'original')
  assert.equal((await service.readDraft({ draftId: draft.id })).text, 'draft body')
  await assert.rejects(service.saveAs({ draftId: draft.id, expectedHead: updated.head, directoryId: rootHandle.directoryId, fileName: 'copy.txt', operationId: 'repeat' }), { code: 'TARGET_EXISTS' })
})

test('Save As without descriptor capability performs no path-based write', async t => {
  const { root, service, rootHandle } = await fixture(t)
  await fs.writeFile(path.join(root, 'source.txt'), 'source')
  const id = await fileId(service, rootHandle.directoryId, 'source.txt')
  const draft = await service.createDraft({ fileId: id })
  assert.equal(draft.saveAsAvailable, false)
  await assert.rejects(service.saveAs({ draftId: draft.id, expectedHead: draft.head, directoryId: rootHandle.directoryId, fileName: 'must-not-exist.txt', operationId: 'blocked' }), { code: 'SAVE_AS_UNAVAILABLE' })
  assert.deepEqual(await fs.readdir(root), ['source.txt'])
})

test('resource replacement invalidates old handle and oversized files are rejected', async t => {
  const { root, service, rootHandle } = await fixture(t)
  const target = path.join(root, 'one.txt')
  await fs.writeFile(target, 'one')
  const id = await fileId(service, rootHandle.directoryId, 'one.txt')
  await fs.rename(target, path.join(root, 'moved.txt'))
  await fs.writeFile(target, 'replacement')
  await assert.rejects(service.readFile({ fileId: id }), { code: 'RESOURCE_CHANGED' })
  const big = path.join(root, 'big.txt')
  await fs.writeFile(big, Buffer.alloc(8 * 1024 * 1024 + 1, 65))
  const bigId = await fileId(service, rootHandle.directoryId, 'big.txt')
  await assert.rejects(service.readFile({ fileId: bigId }), { code: 'FILE_TOO_LARGE' })
})

// Small DOM stand-in for event bubbling, focus and close persistence. This is
// interaction regression coverage; native Firefox rendering is checked centrally.
class Element {
  constructor(document, tagName) { this.ownerDocument = document; this.tagName = tagName; this.children = []; this.attributes = {}; this.listeners = new Map(); this.dataset = {}; this.hidden = false; this.value = ''; this.scrollTop = 0; this.parentElement = null; this.className = '' }
  set textContent(value) { this.text = String(value); this.children = [] }
  get textContent() { return (this.text || '') + this.children.map(child => child.textContent).join('') }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child) } }
  replaceChildren(...children) { for (const child of this.children) child.parentElement = null; this.children = []; this.text = ''; this.append(...children) }
  remove() { if (this.parentElement) { this.parentElement.children = this.parentElement.children.filter(child => child !== this); this.parentElement = null } }
  setAttribute(name, value) { this.attributes[name] = String(value) }
  getAttribute(name) { return this.attributes[name] ?? null }
  addEventListener(name, listener) { if (!this.listeners.has(name)) this.listeners.set(name, []); this.listeners.get(name).push(listener) }
  matches(selector) {
    if (selector === '[hidden]') return this.hidden
    const role = /^\[role="([^"]+)"\]$/.exec(selector)
    if (role) return this.getAttribute('role') === role[1]
    if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1))
    return this.tagName === selector
  }
  closest(selector) { for (let item = this; item; item = item.parentElement) if (item.matches(selector)) return item; return null }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  contains(element) { for (let item = element; item; item = item.parentElement) if (item === this) return true; return false }
  focus() { this.ownerDocument.activeElement = this }
  fire(type, properties = {}) {
    const event = { type, target: this, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true }, ...properties }
    for (let item = this; item; item = item.parentElement) {
      for (const listener of item.listeners.get(type) || []) listener(event)
      if (event.stopped) break
    }
    return event
  }
  click() { this.fire('click') }
}
const fakeDocument = () => {
  const document = { activeElement: null, createElement(tag) { return new Element(document, tag) } }
  document.body = document.createElement('body')
  return document
}
const nextTurn = () => new Promise(resolve => setImmediate(resolve))
function uiFixture(overrides = {}, viewOptions = {}, { document = fakeDocument(), createView = createEGDeskFileView } = {}) {
  let current = { id: 'draft', fileId: 'file', name: 'source.txt', head: 'h0', text: 'start', baseText: 'start', bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 'source-0' }
  const writes = []
  const service = {
    listDirectory: async ({ directoryId }) => ({ entries: directoryId === 'root-dir' ? [{ id: 'sub-dir', name: 'folder', kind: 'directory' }] : [{ id: 'file', name: 'source.txt', kind: 'file' }], nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async () => ({ name: 'source.txt', size: 5, sha256: 'a'.repeat(64), diskRevision: 'source-0', kind: 'text', text: 'start' }),
    createDraft: async () => ({ ...current }), readDraft: async () => ({ ...current }),
    updateDraft: async ({ text }) => { writes.push(text); current = { ...current, text, head: `h${writes.length}`, bufferRevision: writes.length }; return { ...current } },
    saveDraft: async () => ({ draft: { ...current, savedRevision: current.bufferRevision }, receipt: { savedRevision: current.bufferRevision } }),
    saveAs: async () => ({}), diffDraft: async () => ({ bufferRevision: current.bufferRevision, hunks: [] }), ...overrides,
  }
  const view = createView({ document, service, ...viewOptions })
  document.body.append(view.element)
  return { view, document, writes }
}

test('FileView uses document timers without module-global timers, preserving debounce, IME, watcher, and close', async () => {
  // Privileged Firefox modules have no timer globals. Exercise the real view
  // and its listeners in that environment with a document-owned timer pair.
  const source = await fs.readFile(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url), 'utf8')
  const context = vm.createContext({})
  assert.equal(vm.runInContext('typeof setTimeout + "/" + typeof clearTimeout', context), 'undefined/undefined')
  // The view imports the CodeMirror adapter, shared error-text helper and picture viewer; inline them (no imports of their own) so the
  // view runs with its textarea fallback when no bundle loader is given, as in production.
  const adapter = await fs.readFile(new URL('../overlay/resources/EGDeskCodeEditor.sys.mjs', import.meta.url), 'utf8')
  const errorTextHelper = await fs.readFile(new URL('../overlay/resources/EGDeskErrorText.sys.mjs', import.meta.url), 'utf8')
  const pictureViewer = await fs.readFile(new URL('../overlay/resources/EGDeskFilePicture.sys.mjs', import.meta.url), 'utf8')
  const implementation = source
    .replace(/^import \{[^}]*\} from '\.\/EGDeskFilePicture\.sys\.mjs'\n/m, () => pictureViewer.replace(/^export /gm, '') + '\n')
    .replace(/^import \{[^}]*\} from '\.\/EGDeskCodeEditor\.sys\.mjs'\n/m, () => adapter.replace(/^export /gm, '') + '\n')
    .replace(/^import \{[^}]*\} from '\.\/EGDeskErrorText\.sys\.mjs'\n/m, () => errorTextHelper.replace(/^export /gm, '') + '\n')
    .replace(/^export /gm, '').replaceAll('import.meta.url', JSON.stringify('file:///EGDeskFileView.sys.mjs'))
  const createView = new vm.Script(`${implementation}\n;createEGDeskFileView`).runInContext(context)
  const pending = new Map(), cleared = []
  let nextId = 0
  const clock = {
    setTimeout(callback, delay) { assert.equal(this, clock); const id = ++nextId; pending.set(id, { callback, delay }); return id },
    clearTimeout(id) { assert.equal(this, clock); cleared.push(id); pending.delete(id) },
  }
  const fireTimer = () => { const [id, item] = pending.entries().next().value; pending.delete(id); item.callback() }
  const document = fakeDocument()
  document.defaultView = clock
  const { view, writes } = uiFixture({}, { fileChangeDelayMs: 73, parts: { runResult: RunResult } }, { document, createView })
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  await view.openFile('file')
  const editor = view.element.querySelector('textarea')
  editor.value = 'first'; editor.fire('input')
  editor.value = 'latest'; editor.fire('input')
  assert.deepEqual(cleared, [1])
  assert.equal(pending.size, 1); assert.equal([...pending.values()][0].delay, 250)
  fireTimer(); await nextTurn()
  assert.deepEqual(writes, ['latest'])
  assert.equal(view.snapshot().bufferRevision, 1)

  // Since 509aed609, open IME syllables also schedule the draft debounce so continuous Korean input is never lost.
  editor.fire('compositionstart'); editor.value = '한글 조합'; editor.fire('input')
  assert.equal(pending.size, 1); assert.equal([...pending.values()][0].delay, 250); assert.deepEqual(writes, ['latest'])
  editor.fire('compositionend')
  assert.equal(pending.size, 1); assert.equal([...pending.values()][0].delay, 250)
  fireTimer(); await nextTurn()
  assert.deepEqual(writes, ['latest', '한글 조합'])
  assert.equal(view.snapshot().bufferRevision, 2)

  assert.equal(view.onFileChanged({ rootId: 'root', relativePath: 'source.txt', change: 'change' }), true)
  assert.equal(view.onFileChanged({ rootId: 'root', relativePath: 'another.txt', change: 'change' }), true)
  assert.equal(pending.size, 1); assert.equal([...pending.values()][0].delay, 73)
  await view.flushFileChanges()
  assert.equal(pending.size, 0, 'watcher timer is cancelled on an explicit refresh')

  editor.value = 'last on close'; editor.fire('input')
  assert.equal(await view.close(), true)
  assert.equal(pending.size, 0, 'close cancels the pending debounce')
  assert.deepEqual(writes, ['latest', '한글 조합', 'last on close'])
})

test('nested FileView click opens file without toggling ancestor directory', async () => {
  const { view, document } = uiFixture()
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  const folder = view.element.querySelector('[role="treeitem"]')
  folder.click(); await nextTurn()
  assert.equal(folder.getAttribute('aria-expanded'), 'true')
  const file = folder.querySelector('[role="treeitem"]')
  file.click(); await nextTurn()
  assert.equal(folder.getAttribute('aria-expanded'), 'true')
  assert.equal(view.snapshot().fileId, 'file')
  assert.equal(document.activeElement, view.element.querySelector('textarea'))
  assert.equal(view.element.querySelector('.egdesk-file-meta').parentElement.tagName, 'details')
  await view.close()
})

test('passive draft restoration keeps focus and close persists pending text before removal', async () => {
  const { view, document, writes } = uiFixture()
  const previousFocus = document.createElement('button')
  document.body.append(previousFocus)
  previousFocus.focus()
  await view.restoreDraft({ fileId: 'file', draftId: 'draft' })
  assert.equal(document.activeElement, previousFocus)
  const editor = view.element.querySelector('textarea')
  editor.value = 'last characters before close'
  editor.fire('input')
  assert.equal(await view.close(), true)
  assert.deepEqual(writes, ['last characters before close'])
  assert.equal(view.element.parentElement, null)
})

test('failed close keeps the editor and newest local text available', async () => {
  let failWrite = true
  const { view } = uiFixture({ updateDraft: async ({ text }) => {
    if (failWrite) throw new Error('Temporary store failure')
    return { id: 'draft', fileId: 'file', head: 'h1', text, bufferRevision: 1, savedRevision: 0 }
  } })
  await view.openFile('file')
  const editor = view.element.querySelector('textarea')
  editor.value = 'keep the newest characters'; editor.fire('input')
  assert.equal(await view.close(), false)
  assert.notEqual(view.element.parentElement, null)
  assert.equal(editor.value, 'keep the newest characters')
  failWrite = false
  assert.equal(await view.close(), true)
})

test('FileView capture reference flushes latest unsaved text, but never captures active IME composition', async () => {
  const { view, writes } = uiFixture()
  await view.openFile('file')
  const editor = view.element.querySelector('textarea')
  editor.value = '최신 작업사본'; editor.fire('input')
  const ref = await view.captureRef()
  assert.deepEqual(ref, { fileId: 'file', draftId: 'draft', head: 'h1', revision: 1 })
  assert.deepEqual(writes, ['최신 작업사본'])
  assert.equal(view.snapshot().savedRevision, 0)
  editor.fire('compositionstart'); editor.value = '최신 작업사본 + 조합'; editor.fire('input')
  await assert.rejects(view.captureRef(), { code: 'CAPTURE_COMPOSING' })
  assert.deepEqual(writes, ['최신 작업사본'])
  assert.equal(editor.value, '최신 작업사본 + 조합')
  editor.fire('compositionend')
  assert.deepEqual(await view.captureRef(), { fileId: 'file', draftId: 'draft', head: 'h2', revision: 2 })
  await view.close()
})

test('FileView capture rejects intervening typing and a stale store head without discarding text', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let releaseWrite
  const writePending = new Promise(resolve => { releaseWrite = resolve })
  let writes = 0
  let record = { id: 'draft', fileId: 'file', head: 'h0', text: 'start', bufferRevision: 0, savedRevision: 0 }
  const { view } = uiFixture({
    createDraft: async () => ({ ...record }),
    readDraft: async () => ({ ...record }),
    updateDraft: async ({ text }) => {
      writes++
      if (writes === 1) await writePending
      record = { ...record, text, head: `h${writes}`, bufferRevision: writes }
      return { ...record }
    },
  })
  await view.openFile('file')
  const editor = view.element.querySelector('textarea')
  editor.value = 'typed first'; editor.fire('input')
  const capturing = view.captureRef()
  editor.value = 'typed latest'; editor.fire('input')
  releaseWrite()
  await assert.rejects(capturing, { code: 'CAPTURE_STALE' })
  assert.equal(editor.value, 'typed latest')
  assert.equal(record.text, 'typed latest')
  assert.deepEqual(await view.captureRef(), { fileId: 'file', draftId: 'draft', head: 'h2', revision: 2 })
  record = { ...record, head: 'external-head' }
  await assert.rejects(view.captureRef(), { code: 'CAPTURE_STALE' })
  assert.equal(editor.value, 'typed latest')
  await view.close()
})

test('reordered draft responses cannot redirect a B edit to A', async () => {
  let resolveA
  const edits = []
  const { view } = uiFixture({
    readFile: async ({ fileId }) => ({ name: `${fileId}.txt`, size: 1, sha256: 'a'.repeat(64), diskRevision: fileId, kind: 'text' }),
    createDraft: ({ fileId }) => fileId === 'A' ? new Promise(resolve => { resolveA = resolve }) : Promise.resolve({ id: 'draft-B', fileId: 'B', head: 'b0', text: 'B', bufferRevision: 0, savedRevision: 0 }),
    updateDraft: async ({ draftId, text }) => { edits.push({ draftId, text }); return { id: draftId, fileId: 'B', head: 'b1', text, bufferRevision: 1, savedRevision: 0 } },
  })
  const openingA = view.openFile('A')
  await nextTurn()
  await view.openFile('B')
  resolveA({ id: 'draft-A', fileId: 'A', head: 'a0', text: 'A', bufferRevision: 0, savedRevision: 0 })
  await openingA
  const editor = view.element.querySelector('textarea')
  assert.equal(editor.value, 'B')
  editor.value = 'B edit'; editor.fire('input')
  await view.flush()
  assert.deepEqual(edits, [{ draftId: 'draft-B', text: 'B edit' }])
  await view.close()
})

test('restored working copy stays editable with a stale handle and reconnect preserves its text', async () => {
  const retained = { id: 'draft', fileId: 'expired-file', name: 'source.txt', head: 'h0', text: 'retained edits', bufferRevision: 1, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 'old-source' }
  const { view, document } = uiFixture({
    readDraft: async () => ({ ...retained }),
    readFile: async () => { throw Object.assign(new Error('Unknown handle'), { code: 'UNKNOWN_RESOURCE' }) },
    reconnectDraft: async ({ fileId }) => ({ draft: { ...retained, fileId, head: 'h1' }, source: { fileId, name: 'source.txt', size: 5, sha256: retained.sourceHash, diskRevision: 'new-source' } }),
  })
  const focused = document.createElement('button'); focused.focus()
  await view.restoreDraft({ draftId: 'draft' })
  assert.equal(document.activeElement, focused)
  assert.equal(view.snapshot().sourceConnection, 'reconnect-required')
  assert.equal(view.element.querySelector('textarea').value, 'retained edits')
  assert.equal(view.element.querySelector('.egdesk-file-reconnect-button').hidden, false)
  await view.reconnectSource('new-file')
  assert.equal(view.snapshot().sourceConnection, 'connected')
  assert.equal(view.snapshot().fileId, 'new-file')
  assert.equal(view.element.querySelector('textarea').value, 'retained edits')
  await view.close()
})

test('late source reconnect cannot replace a newly active draft', async () => {
  let finishReconnect
  const { view } = uiFixture({
    readFile: async ({ fileId }) => ({ name: `${fileId}.txt`, size: 1, sha256: 'a'.repeat(64), diskRevision: fileId, kind: 'text' }),
    createDraft: async ({ fileId }) => ({ id: `draft-${fileId}`, fileId, head: 'h0', text: fileId, bufferRevision: 0, savedRevision: 0 }),
    reconnectDraft: () => new Promise(resolve => { finishReconnect = resolve }),
  })
  await view.openFile('A')
  const reconnecting = view.reconnectSource('new-A')
  await nextTurn()
  await view.openFile('B')
  finishReconnect({ draft: { id: 'draft-A', fileId: 'new-A', text: 'A', head: 'a1', bufferRevision: 0, savedRevision: 0 }, source: { fileId: 'new-A', name: 'A.txt', size: 1, sha256: 'a'.repeat(64) } })
  await reconnecting
  assert.equal(view.snapshot().draftId, 'draft-B')
  assert.equal(view.element.querySelector('textarea').value, 'B')
  await view.close()
})

test('opening a file does not cancel an independent directory expansion', async () => {
  let finishDirectory
  const { view } = uiFixture({ listDirectory: ({ directoryId }) => directoryId === 'root-dir'
    ? Promise.resolve({ entries: [{ id: 'sub-dir', name: 'folder', kind: 'directory' }], nextCursor: null })
    : new Promise(resolve => { finishDirectory = resolve }) })
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  const folder = view.element.querySelector('[role="treeitem"]')
  folder.click(); await nextTurn()
  await view.openFile('file')
  finishDirectory({ entries: [{ id: 'file', name: 'source.txt', kind: 'file' }], nextCursor: null })
  await nextTurn()
  assert.ok(folder.querySelector('[role="treeitem"]'))
  await view.close()
})

test('file transition preserves A edits during delayed B read, draft creation and final flush', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finishReadB, finishDraftB, finishFirstWrite
  const readB = new Promise(resolve => { finishReadB = resolve })
  const draftB = new Promise(resolve => { finishDraftB = resolve })
  const firstWrite = new Promise(resolve => { finishFirstWrite = resolve })
  const records = new Map(['A', 'B'].map(fileId => [`draft-${fileId}`, { id: `draft-${fileId}`, fileId, head: `${fileId}-0`, text: fileId, bufferRevision: 0, savedRevision: 0 }]))
  const writes = []
  const info = fileId => ({ name: `${fileId}.txt`, size: 1, sha256: 'a'.repeat(64), diskRevision: fileId, kind: 'text' })
  const { view } = uiFixture({
    readFile: ({ fileId }) => fileId === 'B' ? readB : Promise.resolve(info(fileId)),
    createDraft: ({ fileId }) => fileId === 'B' ? draftB : Promise.resolve({ ...records.get(`draft-${fileId}`) }),
    readDraft: async ({ draftId }) => ({ ...records.get(draftId) }),
    updateDraft: async ({ draftId, text }) => {
      writes.push({ draftId, text })
      if (writes.length === 1) await firstWrite
      const updated = { ...records.get(draftId), text, head: `${draftId}-${writes.length}`, bufferRevision: writes.length }
      records.set(draftId, updated)
      return { ...updated }
    },
  })
  await view.openFile('A')
  const editor = view.element.querySelector('textarea')
  const title = view.element.querySelector('.egdesk-file-title')
  const openingB = view.openFile('B')
  editor.value = 'A read-wait edits'; editor.fire('input')
  assert.equal(title.textContent, 'A.txt')
  assert.equal(view.snapshot().fileId, 'A')
  finishReadB(info('B')); await nextTurn()
  assert.equal(title.textContent, 'A.txt')
  assert.equal(editor.value, 'A read-wait edits')
  editor.value = 'A read/draft edits'; editor.fire('input')
  finishDraftB({ ...records.get('draft-B') }); await nextTurn()
  assert.deepEqual(writes, [{ draftId: 'draft-A', text: 'A read/draft edits' }])
  assert.equal(title.textContent, 'A.txt')
  assert.equal(view.snapshot().draftId, 'draft-A')
  editor.value = 'A read/draft/flush edits'; editor.fire('input')
  finishFirstWrite(); await openingB
  assert.deepEqual(writes, [
    { draftId: 'draft-A', text: 'A read/draft edits' },
    { draftId: 'draft-A', text: 'A read/draft/flush edits' },
  ])
  assert.equal(records.get('draft-A').text, 'A read/draft/flush edits')
  assert.equal(title.textContent, 'B.txt')
  assert.equal(editor.value, 'B')
  assert.equal(view.snapshot().draftId, 'draft-B')
  await view.openFile('A')
  assert.equal(editor.value, 'A read/draft/flush edits')
  await view.close()
})

test('failed transition flush leaves A title, identity and latest text intact', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finishB
  let failWrite = true
  const delayedB = new Promise(resolve => { finishB = resolve })
  const info = fileId => ({ name: `${fileId}.txt`, size: 1, sha256: 'a'.repeat(64), diskRevision: fileId, kind: 'text' })
  const { view } = uiFixture({
    readFile: ({ fileId }) => fileId === 'B' ? delayedB : Promise.resolve(info(fileId)),
    createDraft: async ({ fileId }) => ({ id: `draft-${fileId}`, fileId, head: 'h0', text: fileId, bufferRevision: 0, savedRevision: 0 }),
    updateDraft: async ({ draftId, text }) => {
      if (failWrite) throw new Error('Draft store unavailable')
      return { id: draftId, fileId: 'A', head: 'h1', text, bufferRevision: 1, savedRevision: 0 }
    },
  })
  await view.openFile('A')
  const openingB = view.openFile('B')
  const editor = view.element.querySelector('textarea')
  editor.value = 'A newest unsaved text'; editor.fire('input')
  finishB(info('B'))
  await assert.rejects(openingB, /Draft store unavailable/)
  assert.equal(view.element.querySelector('.egdesk-file-title').textContent, 'A.txt')
  assert.equal(view.snapshot().fileId, 'A')
  assert.equal(view.snapshot().draftId, 'draft-A')
  assert.equal(editor.value, 'A newest unsaved text')
  failWrite = false
  assert.equal(await view.close(), true)
})

test('file transition cannot discard an in-progress composition in A', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let finishB
  const delayedB = new Promise(resolve => { finishB = resolve })
  const { view } = uiFixture({
    readFile: ({ fileId }) => fileId === 'B' ? delayedB : Promise.resolve({ name: 'A.txt', kind: 'text', size: 1, sha256: 'a'.repeat(64) }),
    createDraft: async ({ fileId }) => ({ id: `draft-${fileId}`, fileId, head: 'h0', text: fileId, bufferRevision: 0, savedRevision: 0 }),
    updateDraft: async ({ draftId, text }) => ({ id: draftId, fileId: 'A', head: 'h1', text, bufferRevision: 1, savedRevision: 0 }),
  })
  await view.openFile('A')
  const openingB = view.openFile('B')
  const editor = view.element.querySelector('textarea')
  editor.fire('compositionstart'); editor.value = '한글 조합'; editor.fire('input')
  finishB({ name: 'B.txt', kind: 'text', size: 1, sha256: 'b'.repeat(64) })
  await openingB
  assert.equal(view.snapshot().fileId, 'A')
  assert.equal(view.element.querySelector('.egdesk-file-title').textContent, 'A.txt')
  assert.equal(editor.value, '한글 조합')
  editor.fire('compositionend')
  assert.equal(await view.close(), true)
})

test('Save As suggests a copy name with the original extension and retains create-only intent', async () => {
  assert.equal(suggestEGDeskCopyName('보고서.txt'), '보고서 사본.txt')
  assert.equal(suggestEGDeskCopyName('archive.tar.gz'), 'archive.tar 사본.gz')
  assert.equal(suggestEGDeskCopyName('README'), 'README 사본')
  assert.equal(suggestEGDeskCopyName('.env'), '.env 사본')
  let options
  const { view } = uiFixture({ createDraft: async () => ({ id: 'draft', fileId: 'file', head: 'h0', text: 'start', bufferRevision: 0, savedRevision: 0, saveAsAvailable: true }) }, {
    chooseSaveAs: async requested => { options = requested; return null },
  })
  await view.openFile('file')
  const saveAsButton = view.element.querySelector('.egdesk-file-save-as-button')
  assert.equal(saveAsButton.disabled, false)
  saveAsButton.click(); await nextTurn()
  assert.deepEqual(options, { defaultName: 'source 사본.txt', createOnly: true })
  assert.equal(view.snapshot().draftId, 'draft')
  await view.close()
})

test('A file whose text is past the 8 MB a copy may hold opens for reading only and says why; the next file can be edited again', async () => {
  const long = '가'.repeat(2_900_000) // about 5.5 MB as an old Korean program saves it, 8.3 MB as a copy
  const texts = { long, short: '가나다' }, writes = []
  const { view } = uiFixture({
    readFile: async ({ fileId }) => ({ name: `${fileId}.csv`, size: 5_800_000, sha256: 'a'.repeat(64), diskRevision: `source-${fileId}`, kind: 'text', text: texts[fileId], encoding: 'cp949' }),
    createDraft: async ({ fileId }) => ({ id: `draft-${fileId}`, fileId, head: 'h0', text: texts[fileId], baseText: texts[fileId], bufferRevision: 0, savedRevision: 0, sourceRevision: `source-${fileId}` }),
    updateDraft: async ({ draftId, text }) => { writes.push(text); return { id: draftId, fileId: 'short', head: 'h1', text, baseText: texts.short, bufferRevision: 1, savedRevision: 0 } },
  })
  const editor = view.element.querySelector('textarea'), why = '이 파일은 글로 풀면 8MB를 넘어, 여기서는 읽기만 할 수 있습니다.'
  // a text that cannot be written in when the cursor comes does not keep it
  const cursorCame = [], focus = editor.focus; editor.focus = function (...args) { cursorCame.push(editor.readOnly); return focus?.apply(this, args) }
  await view.openFile('long')
  assert.equal(editor.value, long, 'the whole text is there to read')
  assert.equal(editor.readOnly, true)
  assert.ok(view.element.textContent.includes(why))
  await view.openFile('short')
  assert.equal(editor.readOnly, false)
  assert.equal(view.element.textContent.includes(why), false)
  assert.deepEqual(cursorCame, [true, false], 'each file is read-only or not before the cursor goes into it')
  await view.close()
  assert.deepEqual(writes, [])
})

test('Save As says when a letter the old Korean encoding does not have made the new file UTF-8, and nothing of it otherwise', async () => {
  for (const encodingChanged of [{ from: 'cp949', to: 'utf-8', missing: '😀' }, undefined]) {
    const { view } = uiFixture({
      createDraft: async ({ fileId }) => ({ id: `draft-${fileId}`, fileId, head: 'h0', text: 'start', baseText: 'start', bufferRevision: 0, savedRevision: 0, saveAsAvailable: true }),
      saveAs: async () => ({ targetName: '정산 사본.csv', resourceId: 'new-file', ...(encodingChanged ? { encodingChanged } : {}) }),
    }, { chooseSaveAs: async () => ({ directoryId: 'directory', fileName: '정산 사본.csv' }) })
    await view.openFile('file')
    view.element.querySelector('.egdesk-file-save-as-button').click()
    for (let index = 0; index < 8; index++) await nextTurn()
    const said = view.element.textContent
    assert.match(said, /새 파일 정산 사본\.csv 저장됨/)
    assert.equal(said.includes("'😀' 글자는 원래 파일의 옛 한글 방식에 없어 UTF-8로 저장했습니다."), !!encodingChanged)
    await view.close()
  }
})

test('Save As partial or uncertain result warns about the target and keeps the draft without automatic retry', async () => {
  for (const created of [true, null]) {
    let calls = 0
    const { view } = uiFixture({
      createDraft: async () => ({ id: 'draft', fileId: 'file', head: 'h0', text: 'start', bufferRevision: 0, savedRevision: 0, saveAsAvailable: true }),
      saveAs: async () => {
        calls++
        throw Object.assign(new Error('raw secret /private/native/path'), { code: created ? 'SAVE_AS_INCOMPLETE' : 'SAVE_AS_UNCERTAIN', details: { targetName: 'partial 사본.txt', created, fileMayExist: true, recovery: 'inspect-target-before-retry' } })
      },
    }, { chooseSaveAs: async () => ({ directoryId: 'directory', fileName: 'partial 사본.txt' }) })
    await view.openFile('file')
    view.element.querySelector('.egdesk-file-save-as-button').click(); await nextTurn()
    const warning = view.element.querySelector('.egdesk-file-error').textContent
    assert.match(warning, /partial 사본\.txt/)
    assert.match(warning, created ? /확인한 뒤 다른 이름/ : /다시 저장하기 전에 파일을 확인/)
    assert.equal(warning.includes('raw secret'), false)
    assert.equal(warning.includes('/private/native/path'), false)
    assert.equal(calls, 1)
    assert.equal(view.snapshot().draftId, 'draft')
    assert.equal(view.element.querySelector('textarea').value, 'start')
    await view.close()
  }
})

// ---- 1-G: git review, content search and the File view '변경' tab ----

// Isolated git (own HOME, empty global config) inside a temp folder.
async function gitFixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-file-git-')))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const home = path.join(base, 'home')
  await fs.mkdir(home)
  await fs.writeFile(path.join(home, 'gitconfig'), '')
  const env = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: base }
  delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE
  const root = path.join(base, 'repo')
  await fs.mkdir(root)
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' })
  git('init', '-q', '-b', 'main'); git('config', 'user.email', 'file@example.invalid'); git('config', 'user.name', 'File Test'); git('config', 'commit.gpgsign', 'false')
  const service = createEGDeskFileService({ draftStore: draftStore(), gitReview: createEGDeskGitReview({ env }) })
  const put = async (relative, body) => { await fs.mkdir(path.dirname(path.join(root, relative)), { recursive: true }); await fs.writeFile(path.join(root, relative), body) }
  return { base, root, env, git, service, put }
}

test('service git routes: status for the tree, change list with opaque ids, per-file diffs in lineDiff shape', async t => {
  const { root, git, service, put } = await gitFixture(t)
  await put('a.txt', 'one\ntwo\n')
  await put('gone.txt', 'bye\n')
  await put('.gitignore', '*.log\n')
  git('add', '-A'); git('commit', '-qm', 'init')
  await put('a.txt', 'one\nTWO\n')
  await fs.unlink(path.join(root, 'gone.txt'))
  await put('new/fresh.txt', 'fresh\nlines\n')
  await put('new/big.txt', Buffer.alloc(1024 * 1024 + 1, 65))
  await put('debug.log', 'ignored\n')
  const rootHandle = await service.registerRoot(root)

  const status = await service.gitStatus({ rootId: rootHandle.rootId })
  assert.equal(status.available, true)
  assert.equal(status.isRepo, true)
  assert.deepEqual(status.entries.map(entry => [entry.relativePath, entry.state, entry.directory]).sort(), [['a.txt', 'modified', false], ['gone.txt', 'deleted', false], ['new', 'untracked', true]])

  const listed = await service.gitChanges({ rootId: rootHandle.rootId })
  assert.equal(listed.scope, 'uncommitted')
  assert.equal(listed.branch, 'main')
  assert.deepEqual(listed.files.map(file => [file.relativePath, file.status]).sort(), [['a.txt', 'modified'], ['gone.txt', 'deleted'], ['new/big.txt', 'untracked'], ['new/fresh.txt', 'untracked']])
  assert.deepEqual(listed.totals, { files: 4, additions: 1, deletions: 2 })
  assert.ok(listed.files.every(file => typeof file.changeId === 'string' && !('fileId' in file) && !file.changeId.includes('/')))
  const change = name => listed.files.find(file => file.relativePath === name).changeId

  const modified = await service.gitFileDiff({ changeId: change('a.txt') })
  assert.deepEqual(modified.hunks, [{ baseStartLine: 2, baseLines: ['two'], currentStartLine: 2, currentLines: ['TWO'] }])
  assert.equal((await service.readFile({ fileId: modified.fileId })).text, 'one\nTWO\n')
  const deleted = await service.gitFileDiff({ changeId: change('gone.txt') })
  assert.equal(deleted.fileId, null)
  assert.deepEqual(deleted.hunks, [{ baseStartLine: 1, baseLines: ['bye'], currentStartLine: 1, currentLines: [] }])
  const fresh = await service.gitFileDiff({ changeId: change('new/fresh.txt') })
  assert.match(fresh.patch, /^--- \/dev\/null$/m)
  assert.deepEqual(fresh.hunks, [{ baseStartLine: 1, baseLines: [], currentStartLine: 1, currentLines: ['fresh', 'lines'] }])
  const big = await service.gitFileDiff({ changeId: change('new/big.txt') })
  assert.deepEqual([big.tooLarge, big.truncated, big.hunks.length, big.patch], [true, true, 0, ''])

  // Two list generations stay valid; older change ids are refused.
  const second = await service.gitChanges({ rootId: rootHandle.rootId })
  assert.equal((await service.gitFileDiff({ changeId: change('a.txt') })).status, 'modified')
  await service.gitChanges({ rootId: rootHandle.rootId })
  await assert.rejects(service.gitFileDiff({ changeId: change('a.txt') }), { code: 'UNKNOWN_CHANGE' })
  assert.equal((await service.gitFileDiff({ changeId: second.files[0].changeId })).changeId, second.files[0].changeId)
  await assert.rejects(service.gitChanges({ rootId: rootHandle.rootId, scope: 'turn' }), { code: 'UNSUPPORTED_SCOPE' })
  await assert.rejects(service.gitStatus({ rootId: 'not-a-root' }), { code: 'UNKNOWN_ROOT' })
})

test('git review degrades to "not a repository" or "git unavailable" without failing the File view', async t => {
  const { base } = await gitFixture(t)
  const plain = path.join(base, 'plain')
  await fs.mkdir(plain)
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: base }
  const service = createEGDeskFileService({ draftStore: draftStore(), gitReview: createEGDeskGitReview({ env }) })
  const rootHandle = await service.registerRoot(plain)
  assert.deepEqual(await service.gitStatus({ rootId: rootHandle.rootId }), { rootId: rootHandle.rootId, available: true, isRepo: false, branch: null, truncated: false, entries: [] })
  assert.equal((await service.gitChanges({ rootId: rootHandle.rootId })).isRepo, false)
  const missingGit = createEGDeskFileService({ draftStore: draftStore(), gitReview: createEGDeskGitReview({ gitExecutable: path.join(base, 'no-git') }) })
  const missingRoot = await missingGit.registerRoot(plain)
  assert.equal((await missingGit.gitStatus({ rootId: missingRoot.rootId })).available, false)
  const unavailable = await missingGit.gitChanges({ rootId: missingRoot.rootId })
  assert.deepEqual([unavailable.available, unavailable.files, unavailable.totals.files], [false, [], 0])
})

test('content search preserves decomposed Hangul in Git queries, including the fallback from composed input', async t => {
  const { root, git, service, put } = await gitFixture(t)
  git('config', 'core.precomposeUnicode', 'true')
  const composed = '기억 지도'
  const decomposed = composed.normalize('NFD')
  const file = '메모/분리 문서.txt'
  const body = 'A ' + decomposed + '\n'
  await put(file.normalize('NFD'), body)
  const { rootId } = await service.registerRoot(root)
  const fallback = await service.searchContents({ rootId, query: composed })
  assert.equal(fallback.source, 'git-grep')
  assert.deepEqual(fallback.matches.map(m => m.relativePath.normalize('NFC')), [file])
  assert.deepEqual(fallback.matches[0].matchRanges, [{ start: 2, end: 2 + decomposed.length }])
  assert.equal((await service.readFile({ fileId: fallback.matches[0].fileId })).text, body)

  await put('notes/composed.txt', composed + '\n')
  const exact = await service.searchContents({ rootId, query: decomposed, caseSensitive: true })
  assert.deepEqual(exact.matches.map(m => m.relativePath.normalize('NFC')), [file])
  assert.equal(git('config', '--get', 'core.precomposeUnicode').trim(), 'true')
})

test('content search: git grep in a work tree, bounded walk elsewhere; results carry file handles and line numbers', async t => {
  const { root, git, service, put, base } = await gitFixture(t)
  await put('.gitignore', 'ignored.txt\n')
  await put('src/a.js', 'const Needle = 1\n\nneedle()\n')
  git('add', '-A'); git('commit', '-qm', 'init')
  await put('src/untracked.txt', 'untracked needle\n')
  await put('ignored.txt', 'needle should stay hidden\n')
  const rootHandle = await service.registerRoot(root)
  const found = await service.searchContents({ rootId: rootHandle.rootId, query: 'needle' })
  assert.equal(found.source, 'git-grep')
  assert.equal(found.scope, 'contents')
  assert.deepEqual(found.matches.map(match => `${match.relativePath}:${match.lineNumber}`).sort(), ['src/a.js:1', 'src/a.js:3', 'src/untracked.txt:1'])
  const first = found.matches.find(match => match.relativePath === 'src/a.js' && match.lineNumber === 1)
  assert.deepEqual(first.matchRanges, [{ start: 6, end: 12 }])
  assert.equal(first.column, 6)
  assert.match((await service.readFile({ fileId: first.fileId })).text, /Needle/)
  assert.deepEqual((await service.searchContents({ rootId: rootHandle.rootId, query: 'Needle', caseSensitive: true })).matches.map(match => match.lineNumber), [1])
  await assert.rejects(service.searchContents({ rootId: rootHandle.rootId, query: 'a\nb' }), { code: 'INVALID_QUERY' })
  await assert.rejects(service.searchContents({ rootId: rootHandle.rootId, query: 'x', caseSensitive: 'yes' }), { code: 'INVALID_OPTION' })

  // Outside git: skip DEFAULT_SEARCH_IGNORES, binary, oversized and symlinked files.
  const plain = path.join(base, 'plain')
  const outside = path.join(base, 'outside')
  await fs.mkdir(path.join(plain, 'node_modules', 'pkg'), { recursive: true })
  await fs.mkdir(path.join(plain, 'docs'), { recursive: true })
  await fs.mkdir(outside)
  await fs.writeFile(path.join(plain, 'docs', 'note.md'), '# Title\n찾을 문장 needle 입니다\n')
  await fs.writeFile(path.join(plain, 'node_modules', 'pkg', 'index.js'), 'needle in dependency\n')
  await fs.writeFile(path.join(plain, 'blob.bin'), Buffer.from([0, 110, 101, 101, 100, 108, 101]))
  await fs.writeFile(path.join(plain, 'huge.txt'), `needle${'x'.repeat(1024 * 1024)}`)
  await fs.writeFile(path.join(outside, 'secret.txt'), 'needle secret\n')
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(plain, 'linked.txt'))
  const walkService = createEGDeskFileService({ draftStore: draftStore(), gitReview: createEGDeskGitReview({ env: { ...process.env, GIT_CEILING_DIRECTORIES: base } }) })
  const plainHandle = await walkService.registerRoot(plain)
  const walked = await walkService.searchContents({ rootId: plainHandle.rootId, query: 'NEEDLE' })
  assert.equal(walked.source, 'walk')
  assert.deepEqual(walked.matches.map(match => [match.relativePath, match.lineNumber, match.lineContent]), [['docs/note.md', 2, '찾을 문장 needle 입니다']])
  assert.deepEqual(DEFAULT_SEARCH_IGNORES, ['.git', 'node_modules', 'target', 'dist', 'build'])
})

test('name search skips ignored folders by default, includes them on request, and follows .gitignore inside a work tree', async t => {
  const { root, git, service, put, base } = await gitFixture(t)
  await put('.gitignore', 'secret-note.txt\n')
  await put('src/note.txt', 'tracked\n')
  git('add', '-A'); git('commit', '-qm', 'init')
  await put('secret-note.txt', 'ignored\n')
  await put('draft-note.txt', 'untracked\n')
  const rootHandle = await service.registerRoot(root)
  const viaGit = await service.search({ rootId: rootHandle.rootId, query: 'note' })
  assert.equal(viaGit.source, 'git-index')
  assert.deepEqual(viaGit.matches.map(match => match.relativePath).sort(), ['draft-note.txt', path.join('src', 'note.txt')])
  assert.ok((await service.readFile({ fileId: viaGit.matches.find(match => match.name === 'note.txt').id })).text.startsWith('tracked'))
  const everything = await service.search({ rootId: rootHandle.rootId, query: 'note', includeIgnored: true })
  assert.equal(everything.source, 'walk')
  assert.ok(everything.matches.some(match => match.name === 'secret-note.txt'))

  const plain = path.join(base, 'plain')
  await fs.mkdir(path.join(plain, 'node_modules', 'lib'), { recursive: true })
  await fs.writeFile(path.join(plain, 'node_modules', 'lib', 'match-me.js'), '')
  await fs.writeFile(path.join(plain, 'match-me.txt'), '')
  const walkService = createEGDeskFileService({ draftStore: draftStore(), gitReview: createEGDeskGitReview({ env: { ...process.env, GIT_CEILING_DIRECTORIES: base } }) })
  const plainHandle = await walkService.registerRoot(plain)
  assert.deepEqual((await walkService.search({ rootId: plainHandle.rootId, query: 'match-me' })).matches.map(match => match.name), ['match-me.txt'])
  assert.deepEqual((await walkService.search({ rootId: plainHandle.rootId, query: 'match-me', includeIgnored: true })).matches.map(match => match.name).sort(), ['match-me.js', 'match-me.txt'])
  await assert.rejects(walkService.search({ rootId: plainHandle.rootId, query: 'x', includeIgnored: 'yes' }), { code: 'INVALID_OPTION' })
})

test('git state index: letters, folder markers, untracked folders and NFD names', () => {
  const index = createEGDeskGitStateIndex([
    { relativePath: 'src/app.js', state: 'modified' },
    { relativePath: 'new dir', state: 'untracked', directory: true },
    { relativePath: '문서/한글.txt', state: 'added' },
    { relativePath: 'bogus', state: 'unknown-state' },
  ])
  assert.equal(index.stateFor('src/app.js'), 'modified')
  assert.equal(index.stateFor('src'), 'contains')
  assert.equal(index.stateFor('new dir'), 'untracked')
  assert.equal(index.stateFor('new dir/inner/file.txt'), 'untracked')
  assert.equal(index.stateFor('문서/한글.txt'.normalize('NFD')), 'added')
  assert.equal(index.stateFor('문서'.normalize('NFD')), 'contains')
  assert.equal(index.stateFor('bogus'), null)
  assert.equal(index.stateFor('other.txt'), null)
  assert.equal(EGDESK_GIT_STATE_LABELS.modified.letter, 'M')
  assert.equal(parentFolderOf('a/b/c.txt'), 'a/b')
  assert.equal(parentFolderOf('top.txt'), '')
  assert.deepEqual(normalizeFileChangedEvent({ topic: 'file.changed', payload: { rootId: 'r', relativePath: 'a/b.txt', change: 'rename' } }), { rootId: 'r', relativePath: 'a/b.txt', change: 'rename' })
  for (const relativePath of ['/abs', 'a/../b', 'a//b', 'a\\b', '', 'x\u0000y']) assert.equal(normalizeFileChangedEvent({ rootId: 'r', relativePath }), null)
  assert.equal(normalizeFileChangedEvent({ relativePath: 'a.txt' }), null)
})

// Fake service with a mutable folder tree for File view git/watch tests.
function treeService(overrides = {}) {
  const folders = { 'root-dir': [{ id: 'dir-src', name: 'src', kind: 'directory' }, { id: 'file-readme', name: 'README.md', kind: 'file' }], 'dir-src': [{ id: 'file-app', name: 'app.js', kind: 'file' }] }
  const calls = []
  const service = {
    folders, calls,
    listDirectory: async ({ directoryId }) => { calls.push(['list', directoryId]); return { entries: (folders[directoryId] || []).map(entry => ({ ...entry })), nextCursor: null } },
    search: async () => ({ matches: [], truncated: false }),
    readFile: async ({ fileId }) => ({ name: fileId, size: 30, sha256: 'b'.repeat(64), diskRevision: `rev-${fileId}`, kind: 'text', text: 'line one\nline two\nline three\n' }),
    createDraft: async ({ fileId }) => ({ id: `draft-${fileId}`, fileId, name: fileId, head: 'h0', text: 'line one\nline two\nline three\n', bufferRevision: 0, savedRevision: 0 }),
    readDraft: async ({ draftId }) => ({ id: draftId, fileId: draftId.slice(6), head: 'h0', text: 'line one\nline two\nline three\n', bufferRevision: 0, savedRevision: 0 }),
    updateDraft: async ({ draftId, text }) => ({ id: draftId, fileId: draftId.slice(6), head: 'h1', text, bufferRevision: 1, savedRevision: 0 }),
    saveDraft: async () => ({ draft: {}, receipt: {} }), saveAs: async () => ({}), diffDraft: async () => ({ bufferRevision: 0, hunks: [] }),
    gitStatus: async () => { calls.push(['status']); return { available: true, isRepo: true, branch: 'main', truncated: false, entries: [{ relativePath: 'src/app.js', state: 'modified' }, { relativePath: 'README.md'.normalize('NFC'), state: 'added' }] } },
    gitChanges: async () => { calls.push(['changes']); return { available: true, isRepo: true, branch: 'main', truncated: false, countsAvailable: true, totals: { files: 2, additions: 3, deletions: 1 }, files: [
      { changeId: 'c-app', relativePath: 'src/app.js', previousPath: null, status: 'modified', additions: 2, deletions: 1, binary: false },
      { changeId: 'c-old', relativePath: 'old.txt', previousPath: null, status: 'deleted', additions: 0, deletions: 1, binary: false },
    ] } },
    gitFileDiff: async ({ changeId }) => { calls.push(['diff', changeId]); return changeId === 'c-app'
      ? { changeId, fileId: 'file-app', relativePath: 'src/app.js', previousPath: null, status: 'modified', binary: false, truncated: false, tooLarge: false, patch: '', hunks: [{ baseStartLine: 2, baseLines: ['two'], currentStartLine: 2, currentLines: ['TWO', 'extra'] }] }
      : { changeId, fileId: null, relativePath: 'old.txt', previousPath: null, status: 'deleted', binary: false, truncated: false, tooLarge: false, patch: '', hunks: [{ baseStartLine: 1, baseLines: ['bye'], currentStartLine: 1, currentLines: [] }] } },
    searchContents: async ({ query }) => { calls.push(['contents', query]); return { truncated: false, matches: [{ fileId: 'file-app', relativePath: 'src/app.js', lineNumber: 3, lineContent: 'call needle()', matchRanges: [{ start: 5, end: 11 }], column: 5 }] } },
    ...overrides,
  }
  return service
}
const settle = async (count = 4) => { for (let index = 0; index < count; index++) await nextTurn() }
const treeItemNamed = (container, name) => container.querySelectorAll('[role="treeitem"]').find(item => item.dataset.name === name)

test('File view tree shows git state letters, folder markers and spoken labels', async () => {
  const service = treeService()
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  await view.refreshGitStatus()
  const folder = treeItemNamed(view.element, 'src')
  const readme = treeItemNamed(view.element, 'README.md')
  assert.equal(folder.querySelector('.egdesk-file-tree-state').textContent, '•')
  assert.equal(folder.getAttribute('aria-label'), 'src, 안에 변경 있음')
  assert.equal(readme.dataset.gitState, 'added')
  assert.equal(readme.querySelector('.egdesk-file-tree-state').hidden, false)
  folder.click(); await settle()
  const app = treeItemNamed(view.element, 'app.js')
  assert.equal(app.querySelector('.egdesk-file-tree-state').textContent, 'M')
  assert.equal(app.getAttribute('aria-label'), 'app.js, 수정됨')
  app.click(); await settle()
  assert.equal(view.snapshot().fileId, 'file-app')
  await view.close()
})

test('File view 변경 tab lists uncommitted changes and opens a per-file diff with the existing hunk layout', async () => {
  const service = treeService()
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  const [filesTab, changesTab] = view.element.querySelectorAll('[role="tab"]')
  assert.equal(filesTab.getAttribute('aria-selected'), 'true')
  assert.equal(changesTab.disabled, false)
  filesTab.fire('keydown', { key: 'ArrowRight' }); await settle()
  assert.equal(document.activeElement, changesTab)
  assert.equal(changesTab.getAttribute('aria-selected'), 'true')
  assert.equal(view.element.querySelector('.egdesk-file-tree').hidden, true)
  assert.equal(view.element.querySelector('.egdesk-file-changes').hidden, false)
  const scopes = view.element.querySelector('.egdesk-file-change-scopes').querySelectorAll('[role="radio"]')
  assert.deepEqual(scopes.map(scope => [scope.textContent, scope.getAttribute('aria-checked'), scope.getAttribute('aria-disabled')]), [['커밋 안 한 변경', 'true', null], ['이번 회차', 'false', 'true']])
  assert.equal(view.element.querySelector('.egdesk-file-change-summary').textContent, 'main · 파일 2개 · +3 −1')
  const rows = view.element.querySelectorAll('.egdesk-file-change-row')
  assert.equal(rows.length, 2)
  assert.equal(rows[0].getAttribute('aria-label'), 'src/app.js, 수정됨, +2 −1')
  assert.equal(rows[0].querySelector('.egdesk-file-change-state').textContent, 'M')
  rows[0].click(); await settle()
  const panel = view.element.querySelector('.egdesk-file-change-diff')
  assert.equal(panel.hidden, false)
  assert.equal(panel.querySelector('.egdesk-file-change-diff-heading').textContent, 'src/app.js · 수정됨')
  assert.equal(panel.querySelector('.egdesk-file-hunk-title').textContent, '커밋 2번째 줄 (1줄) ↔ 지금 2~3번째 줄 (2줄)')
  assert.equal(panel.querySelector('.egdesk-file-hunk-after').textContent, 'TWO\nextra')
  panel.querySelector('.egdesk-file-change-open').click(); await settle()
  assert.equal(view.snapshot().fileId, 'file-app')
  assert.equal(panel.hidden, false)
  rows[1].click(); await settle()
  assert.equal(panel.querySelector('.egdesk-file-change-open'), null)
  assert.equal(panel.querySelector('.egdesk-file-hunk-title').textContent, '커밋 1번째 줄 (1줄) ↔ 지금 1번째 줄 (0줄)')
  assert.equal(panel.querySelector('.egdesk-file-hunk-before').textContent, 'bye')
  await view.close()
})

test('File view 변경 tab explains non-repositories and missing git; the tab stays off without git callbacks', async () => {
  for (const [result, message] of [[{ available: true, isRepo: false, files: [] }, '이 폴더는 git 저장소 안에 있지 않습니다.'], [{ available: false, isRepo: false, files: [] }, 'git을 찾을 수 없어 변경을 볼 수 없습니다.'], [{ available: true, isRepo: true, branch: 'dev', files: [], totals: { files: 0, additions: 0, deletions: 0 } }, 'dev · 커밋 안 한 변경이 없습니다.']]) {
    const document = fakeDocument()
    const view = createEGDeskFileView({ document, service: treeService({ gitChanges: async () => result }) })
    await view.openRoot({ rootId: 'root', directoryId: 'root-dir' })
    view.element.querySelectorAll('[role="tab"]')[1].click(); await settle()
    assert.equal(view.element.querySelector('.egdesk-file-change-summary').textContent, message)
    await view.close()
  }
  const { view } = uiFixture()
  const changesTab = view.element.querySelectorAll('[role="tab"]')[1]
  assert.equal(changesTab.disabled, true)
  changesTab.click(); await settle()
  assert.equal(view.element.querySelector('.egdesk-file-changes').hidden, true)
  const contentMode = view.element.querySelector('.egdesk-file-search-modes').querySelectorAll('[role="radio"]')[1]
  assert.equal(contentMode.disabled, true)
  contentMode.click()
  assert.equal(contentMode.getAttribute('aria-checked'), 'false')
  await view.close()
})

test('content search mode sends the untrimmed query, marks matches, and jumps to the line', async () => {
  const service = treeService()
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  const [nameMode, contentMode] = view.element.querySelector('.egdesk-file-search-modes').querySelectorAll('[role="radio"]')
  assert.equal(nameMode.getAttribute('aria-checked'), 'true')
  contentMode.click()
  assert.equal(contentMode.getAttribute('aria-checked'), 'true')
  assert.equal(view.element.querySelector('.egdesk-file-search-label-text').textContent, '파일 내용 검색')
  view.element.querySelector('.egdesk-file-search-input').value = ' needle'
  view.element.querySelector('.egdesk-file-search').fire('submit'); await settle()
  assert.deepEqual(service.calls.filter(call => call[0] === 'contents'), [['contents', ' needle']])
  const result = view.element.querySelector('.egdesk-file-content-result')
  assert.equal(result.querySelector('.egdesk-file-content-location').textContent, 'src/app.js:3')
  assert.equal(result.querySelector('.egdesk-file-content-match').textContent, 'needle')
  assert.equal(result.getAttribute('aria-label'), 'src/app.js 3행: call needle()')
  const editor = view.element.querySelector('textarea')
  let selection = null
  editor.setSelectionRange = (start, end) => { selection = [start, end] }
  result.click(); await settle()
  assert.equal(view.snapshot().fileId, 'file-app')
  assert.deepEqual(selection, [18, 28])
  assert.equal(document.activeElement, editor)
  // Past the end clamps to the last (empty) line after the final newline.
  assert.equal(view.revealLine(99), true)
  assert.deepEqual(selection, [29, 29])
  assert.equal(view.revealLine(0), false)
  nameMode.fire('keydown', { key: 'ArrowRight' })
  assert.equal(contentMode.getAttribute('aria-checked'), 'true')
  contentMode.fire('keydown', { key: 'ArrowLeft' })
  assert.equal(nameMode.getAttribute('aria-checked'), 'true')
  await view.close()
})

test('File tree watcher refresh reopens the exact managed draft after create-only Save As', async t => {
  const { root, rootHandle, service, store } = await fixture(t, { createOnlyAdapter: createOnlyFixture, gitReview: {} })
  const source = path.join(root, 'source.md')
  const exported = path.join(root, 'copy.md')
  const base = 'original\n'
  const edited = 'original\n검토 기록\n'
  await fs.writeFile(source, base)
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service, chooseSaveAs: async () => ({
    // The native save picker authorizes the destination parent separately.
    directoryId: (await service.registerRoot(root)).directoryId, fileName: 'copy.md',
  }) })
  document.body.append(view.element)
  t.after(() => view.close())
  const status = view.element.querySelector('.egdesk-file-status')
  const waitFor = async predicate => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(predicate(), status.textContent)
  }
  const editor = view.element.querySelector('textarea')
  const row = name => treeItemNamed(view.element, name)
  const refresh = async (name, selectedRoot = rootHandle) => {
    assert.equal(view.onFileChanged({ rootId: selectedRoot.rootId, relativePath: name, change: 'rename' }), true)
    await view.flushFileChanges()
  }

  await view.openRoot(rootHandle)
  const originalRow = row('source.md')
  originalRow.click(); await waitFor(() => editor.value === base)
  const original = view.snapshot()
  editor.value = edited; editor.fire('input')
  view.element.querySelector('.egdesk-file-save-button').click()
  await waitFor(() => view.snapshot().savedRevision === 1)
  view.element.querySelector('.egdesk-file-save-as-button').click()
  await waitFor(() => /새 파일 copy\.md 저장됨/.test(status.textContent))
  assert.notEqual(view.snapshot().draftId, original.draftId)
  assert.equal(await fs.readFile(exported, 'utf8'), edited)
  assert.equal(await fs.readFile(source, 'utf8'), base)

  await refresh('copy.md')
  assert.equal(row('source.md'), originalRow, 'same DOM row may carry a fresh opaque handle')
  assert.ok(row('copy.md'))
  originalRow.click(); await waitFor(() => /작업사본을 열었습니다/.test(status.textContent))
  assert.equal(view.snapshot().draftId, original.draftId)
  assert.equal(view.snapshot().fileId, original.fileId, 'draft authority was not rebound')
  assert.equal(view.snapshot().savedRevision, 1)
  assert.equal(editor.value, edited)
  assert.equal(store.records.size, 2, 'no duplicate draft for the original')

  // A folder connected anew gives the very same file back its draft, on the
  // handle just granted; the old handle is never used for it again.
  await view.openRoot(rootHandle)
  row('source.md').click(); await waitFor(() => view.snapshot().draftId && editor.value === edited)
  assert.equal(view.snapshot().draftId, original.draftId)
  assert.notEqual(view.snapshot().fileId, original.fileId)
  const renewed = view.snapshot()

  // Reauthorization of the same folder still issues a distinct root grant.
  const otherRoot = await service.registerRoot(root)
  await view.openRoot(otherRoot)
  row('source.md').click(); await waitFor(() => view.snapshot().draftId && editor.value === edited)
  assert.equal(view.snapshot().draftId, original.draftId)
  assert.notEqual(view.snapshot().fileId, renewed.fileId)
  assert.equal((await service.readDraft({ draftId: original.draftId })).rootId, otherRoot.rootId)
  await view.openRoot(rootHandle)
  row('source.md').click(); await waitFor(() => view.snapshot().draftId && editor.value === edited)

  // Keep the old inode alive so the same-bytes replacement cannot reuse it.
  await fs.rename(source, path.join(root, 'moved.md'))
  await fs.symlink('moved.md', source)
  await refresh('source.md')
  assert.equal(row('source.md').getAttribute('aria-disabled'), 'true')
  const beforeMoveOpen = view.snapshot().fileId
  row('moved.md').click(); await waitFor(() => view.snapshot().fileId !== beforeMoveOpen)
  assert.equal(editor.value, base)
  const moved = view.snapshot()
  await fs.unlink(source)
  await fs.writeFile(source, base)
  await view.openRoot(rootHandle)
  row('source.md').click(); await waitFor(() => view.snapshot().fileId && view.snapshot().fileId !== moved.fileId)
  assert.notEqual(view.snapshot().draftId, original.draftId)
  assert.equal(editor.value, base)
  await assert.rejects(service.readFile({ fileId: original.fileId }), { code: 'RESOURCE_CHANGED' })
  assert.equal((await service.readDraft({ draftId: original.draftId })).text, edited)
})

test('file read continuity is exact, opaque, and limited to one service/root grant', async t => {
  const { root, rootHandle, service, store } = await fixture(t, { gitReview: {} })
  const source = path.join(root, 'source.md')
  await fs.writeFile(source, 'base')
  const readTree = async (files, grant) => files.readFile({ fileId: await fileId(files, grant.directoryId, 'source.md') })
  const first = await readTree(service, rootHandle)
  const refreshed = await readTree(service, rootHandle)
  assert.notEqual(first.fileId, refreshed.fileId, 'listing still issues a new opaque handle')
  assert.match(first.sourceBinding, /^[a-f0-9]{64}$/)
  assert.equal(first.sourceBinding, refreshed.sourceBinding)
  await assert.rejects(service.readFile({ fileId: first.sourceBinding }), { code: 'UNKNOWN_RESOURCE' })
  const separateRoot = await readTree(service, await service.registerRoot(root))
  assert.notEqual(separateRoot.sourceBinding, first.sourceBinding)
  const relaunched = createEGDeskFileService({ draftStore: store, gitReview: {} })
  const independent = await readTree(relaunched, await relaunched.registerRoot(root))
  assert.notEqual(independent.sourceBinding, first.sourceBinding)
  await assert.rejects(relaunched.readFile({ fileId: first.fileId }), { code: 'UNKNOWN_RESOURCE' })
  await fs.writeFile(source, 'different disk revision')
  const changed = await readTree(service, rootHandle)
  assert.notEqual(changed.diskRevision, first.diskRevision)
  assert.notEqual(changed.sourceBinding, first.sourceBinding)
})

test('onFileChanged collects events, re-lists only loaded affected folders, keeps expanded folders, and refreshes git state once', async () => {
  const service = treeService()
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service, fileChangeDelayMs: 5 })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  const folder = treeItemNamed(view.element, 'src')
  folder.click(); await settle()
  assert.equal(folder.getAttribute('aria-expanded'), 'true')
  const app = treeItemNamed(view.element, 'app.js')
  await view.refreshGitStatus()
  service.calls.length = 0

  service.folders['root-dir'] = [{ id: 'dir-src-2', name: 'src', kind: 'directory' }, { id: 'file-new', name: 'NEW.txt', kind: 'file' }]
  service.folders['dir-src-2'] = service.folders['dir-src']
  treeItemNamed(view.element, 'README.md').focus()
  assert.equal(view.onFileChanged({ rootId: 'root', relativePath: 'NEW.txt', change: 'rename' }), true)
  assert.equal(view.onFileChanged({ payload: { rootId: 'root', relativePath: 'README.md', change: 'rename' } }), true)
  assert.equal(view.onFileChanged({ rootId: 'other-root', relativePath: 'x.txt' }), false)
  assert.equal(view.onFileChanged({ rootId: 'root', relativePath: '../escape' }), false)
  await new Promise(resolve => setTimeout(resolve, 20)); await settle()
  assert.deepEqual(service.calls, [['list', 'root-dir'], ['status']])
  assert.equal(treeItemNamed(view.element, 'README.md'), undefined)
  assert.ok(treeItemNamed(view.element, 'NEW.txt'))
  assert.equal(treeItemNamed(view.element, 'src'), folder)
  assert.equal(folder.getAttribute('aria-expanded'), 'true')
  assert.equal(treeItemNamed(view.element, 'app.js'), app)
  assert.equal(document.activeElement, folder, 'focus on a removed item moves to the first remaining item')

  // A content edit keeps the listing: same nodes, git state refreshed.
  service.calls.length = 0
  view.onFileChanged({ rootId: 'root', relativePath: 'src/app.js', change: 'change' })
  await view.flushFileChanges()
  assert.deepEqual(service.calls, [['list', 'dir-src-2'], ['status']])
  assert.equal(treeItemNamed(view.element, 'app.js'), app)

  // A change inside the expanded folder re-lists that folder with its new handle.
  service.folders['dir-src-2'] = [{ id: 'file-app', name: 'app.js', kind: 'file' }, { id: 'file-util', name: 'util.js', kind: 'file' }]
  service.calls.length = 0
  view.onFileChanged({ rootId: 'root', relativePath: 'src/util.js', change: 'rename' })
  await view.flushFileChanges()
  assert.deepEqual(service.calls, [['list', 'dir-src-2'], ['status']])
  assert.ok(treeItemNamed(folder, 'util.js'))
  treeItemNamed(folder, 'util.js').click(); await settle()
  assert.equal(view.snapshot().fileId, 'file-util')

  // A folder that disappears stops being tracked; later events for it only refresh git state.
  service.folders['root-dir'] = [{ id: 'file-new', name: 'NEW.txt', kind: 'file' }]
  view.onFileChanged({ rootId: 'root', relativePath: 'src', change: 'rename' })
  await view.flushFileChanges()
  assert.equal(treeItemNamed(view.element, 'src'), undefined)
  service.calls.length = 0
  view.onFileChanged({ rootId: 'root', relativePath: 'src/app.js', change: 'change' })
  await view.flushFileChanges()
  assert.deepEqual(service.calls, [['status']])
  assert.equal(await view.close(), true)
  assert.equal(view.onFileChanged({ rootId: 'root', relativePath: 'NEW.txt' }), false)
})

test('FileView ignores an old-root listing rejection after a same-named new-root expansion', { timeout: 6000 }, async () => {
  let releaseOld, enteredOld
  const started = new Promise(resolve => { enteredOld = resolve })
  const oldResponse = new Promise((_, reject) => { releaseOld = reject })
  let holdOld = false
  const newEntries = [{ id: 'b-old', name: 'old-b.js', kind: 'file' }]
  const service = treeService({ listDirectory: async ({ directoryId }) => {
    if (directoryId === 'src-a' && holdOld) { enteredOld(); return oldResponse }
    if (directoryId === 'dir-a' || directoryId === 'dir-b') {
      return { entries: [{ id: directoryId === 'dir-a' ? 'src-a' : 'src-b', name: 'src', kind: 'directory' }], nextCursor: null }
    }
    return { entries: directoryId === 'src-b' ? structuredClone(newEntries) : [], nextCursor: null }
  } })
  const document = fakeDocument(), view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root-a', directoryId: 'dir-a', name: 'A' })
  treeItemNamed(view.element, 'src').click(); await settle(); holdOld = true
  view.onFileChanged({ rootId: 'root-a', relativePath: 'src/old.txt', change: 'rename' })
  const old = view.flushFileChanges(); await started
  await view.openRoot({ rootId: 'root-b', directoryId: 'dir-b', name: 'B' })
  const current = treeItemNamed(view.element, 'src'); current.click(); await settle()
  releaseOld(new Error('old root listing failed')); await old
  newEntries.push({ id: 'b-new', name: 'new-b.js', kind: 'file' })
  view.onFileChanged({ rootId: 'root-b', relativePath: 'src/new-b.js', change: 'rename' })
  await view.flushFileChanges()
  assert.equal(current.getAttribute('aria-expanded'), 'true')
  assert.ok(treeItemNamed(current, 'new-b.js'), 'new B folder remains tracked after old A failure')
  await view.close()
})

test('FileView applies the newest concurrent same-folder listing and ignores an older failure', { timeout: 6000 }, async () => {
  const requests = []
  let hold = false
  const entries = [{ id: 'existing', name: 'existing.js', kind: 'file' }]
  const service = treeService({ listDirectory: async ({ directoryId }) => {
    if (directoryId === 'root-dir') return { entries: [{ id: 'src', name: 'src', kind: 'directory' }], nextCursor: null }
    if (directoryId === 'src' && hold) {
      let resolve, reject
      const promise = new Promise((yes, no) => { resolve = yes; reject = no })
      requests.push({ resolve, reject }); return promise
    }
    return { entries: structuredClone(entries), nextCursor: null }
  } })
  const document = fakeDocument(), view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Root' })
  const folder = treeItemNamed(view.element, 'src'); folder.click(); await settle(); hold = true
  const event = { rootId: 'root', relativePath: 'src/new.js', change: 'rename' }
  view.onFileChanged(event); const old = view.flushFileChanges(); await settle()
  view.onFileChanged(event); const latest = view.flushFileChanges(); await settle()
  assert.equal(requests.length, 2)
  entries.push({ id: 'new', name: 'new.js', kind: 'file' })
  requests[1].resolve({ entries: structuredClone(entries), nextCursor: null }); await latest
  requests[0].resolve({ entries: [{ id: 'existing', name: 'existing.js', kind: 'file' }], nextCursor: null }); await old
  assert.ok(treeItemNamed(folder, 'new.js'), 'an older success cannot overwrite a newer refresh')
  view.onFileChanged(event); const failing = view.flushFileChanges(); await settle()
  view.onFileChanged(event); const newest = view.flushFileChanges(); await settle()
  requests[3].resolve({ entries: structuredClone(entries), nextCursor: null }); await newest
  requests[2].reject(new Error('older listing failed')); await failing
  hold = false; entries.push({ id: 'after', name: 'after.js', kind: 'file' })
  view.onFileChanged({ ...event, relativePath: 'src/after.js' }); await view.flushFileChanges()
  assert.ok(treeItemNamed(folder, 'after.js'), 'an older failure cannot untrack the folder')
  assert.equal(folder.getAttribute('aria-expanded'), 'true')
  await view.close()
})

// ---- 2-X: original save (D-X1), review writes (D-X2), resolve, line diff ----

const sha = value => createHash('sha256').update(value).digest('hex')
const leftovers = async root => (await fs.readdir(root)).filter(name => name.startsWith('.egdesk-save-'))

test('lineDiff reports separate edits as separate hunks and falls back to one block past its budget', () => {
  assert.deepEqual(lineDiff('a\nb\nc\nd\ne\nf\ng', 'a\nB\nc\nd\ne\nF\ng'), [
    { baseStartLine: 2, baseLines: ['b'], currentStartLine: 2, currentLines: ['B'] },
    { baseStartLine: 6, baseLines: ['f'], currentStartLine: 6, currentLines: ['F'] },
  ])
  assert.deepEqual(lineDiff('x\na\nb', 'a\nb\ny'), [
    { baseStartLine: 1, baseLines: ['x'], currentStartLine: 1, currentLines: [] },
    { baseStartLine: 4, baseLines: [], currentStartLine: 3, currentLines: ['y'] },
  ])
  assert.deepEqual(lineDiff('same', 'same'), [])
  assert.deepEqual(lineDiff('a\nb\nc\nd', 'a\nB\nc\nD', { maxEdits: 1 }), [{ baseStartLine: 2, baseLines: ['b', 'c', 'd'], currentStartLine: 2, currentLines: ['B', 'c', 'D'] }])
})

test('original save fails closed without touching source or draft across external changes', async t => {
  for (const scenario of ['unchanged', 'external write', 'external rename', 'external delete', 'same bytes']) {
    const { root, service, rootHandle } = await fixture(t, { createOnlyAdapter: createOnlyFixture })
    const source = path.join(root, 'source.txt')
    await fs.writeFile(source, 'original\n')
    const id = await fileId(service, rootHandle.directoryId, 'source.txt')
    const opened = await service.createDraft({ fileId: id })
    const edited = await service.updateDraft({ draftId: opened.id, expectedHead: opened.head, text: '최신 작업\n', operationId: 'edit' })
    const input = { draftId: opened.id, expectedHead: edited.head, bufferRevision: edited.bufferRevision, operationId: 'blocked' }
    let protectedPath = source, protectedBytes = 'original\n'
    if (scenario === 'external write') { protectedBytes = 'external\n'; await fs.writeFile(source, protectedBytes) }
    if (scenario === 'same bytes') { protectedBytes = edited.text; await fs.writeFile(source, protectedBytes) }
    if (scenario === 'external rename') { protectedPath = path.join(root, 'moved.txt'); await fs.rename(source, protectedPath) }
    if (scenario === 'external delete') { protectedPath = null; await fs.unlink(source) }
    const before = protectedPath && await fs.stat(protectedPath)
    for (const override of [{}, { force: true, expectedSourceHash: sha(protectedBytes) }]) {
      await assert.rejects(service.saveOriginal({ ...input, ...override }), { code: 'SOURCE_MUTATION_UNAVAILABLE', details: { originalUpdated: false } }, scenario)
    }
    assert.deepEqual(await service.readDraft({ draftId: opened.id }), edited)
    if (protectedPath) {
      assert.equal(await fs.readFile(protectedPath, 'utf8'), protectedBytes)
      assert.equal((await fs.stat(protectedPath)).ino, before.ino)
    }
    if (protectedPath !== source) await assert.rejects(fs.stat(source), { code: 'ENOENT' })
    assert.deepEqual(await leftovers(root), [])
    const managed = await service.saveDraft(input)
    assert.equal(managed.receipt.originalUpdated, false)
    const receipt = await service.saveAs({ draftId: opened.id, expectedHead: managed.draft.head, directoryId: rootHandle.directoryId, fileName: 'new.txt', operationId: 'export' })
    assert.equal((await service.readFile({ fileId: receipt.resourceId })).text, edited.text)
  }
})

test('review revert, undo and delete refuse even the exact current source hash', async t => {
  const { root, service, rootHandle } = await fixture(t)
  const source = path.join(root, 'agent.txt')
  await fs.writeFile(source, 'agent text\n')
  const id = await fileId(service, rootHandle.directoryId, 'agent.txt')
  const before = await service.readFile({ fileId: id })
  for (const operationId of ['review-revert', 'review-undo']) {
    await assert.rejects(service.revertReviewed({ fileId: id, expectedSha256: before.sha256, text: 'replacement\n', operationId }), { code: 'SOURCE_MUTATION_UNAVAILABLE', details: { originalUpdated: false } })
  }
  await assert.rejects(service.deleteCreated({ fileId: id, expectedSha256: before.sha256, operationId: 'delete' }), { code: 'SOURCE_MUTATION_UNAVAILABLE', details: { originalUpdated: false, deleted: false } })
  assert.equal(await fs.readFile(source, 'utf8'), before.text)
  assert.deepEqual(await leftovers(root), [])
})

test('resolvePath maps printed paths inside the root to handles and refuses anything outside', async t => {
  const { root, service, rootHandle } = await fixture(t)
  await fs.mkdir(path.join(root, 'src'))
  await fs.writeFile(path.join(root, 'src', 'app.js'), 'app\n')
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-resolve-outside-'))
  t.after(() => fs.rm(outside, { recursive: true, force: true }))
  await fs.writeFile(path.join(outside, 'x.txt'), 'x')
  await fs.symlink(path.join(outside, 'x.txt'), path.join(root, 'link.txt'))
  const real = (await service.describeRoot(rootHandle.rootId)).absolutePath
  for (const printed of ['src/app.js', './src/app.js', path.join(real, 'src', 'app.js'), `file://${path.join(real, 'src', 'app.js')}`]) {
    const found = await service.resolvePath({ rootId: rootHandle.rootId, path: printed })
    assert.deepEqual([found.kind, found.relativePath, found.name], ['file', 'src/app.js', 'app.js'])
    assert.equal((await service.readFile({ fileId: found.id })).text, 'app\n')
  }
  for (const printed of ['../x.txt', 'src/../../x.txt', path.join(outside, 'x.txt'), real]) {
    await assert.rejects(service.resolvePath({ rootId: rootHandle.rootId, path: printed }), { code: 'NOT_IN_ROOT' })
  }
  await assert.rejects(service.resolvePath({ rootId: rootHandle.rootId, path: 'link.txt' }), { code: 'RESOURCE_UNAVAILABLE' })
  await assert.rejects(service.resolvePath({ rootId: rootHandle.rootId, path: 'missing.txt' }), { code: 'RESOURCE_UNAVAILABLE' })
  await assert.rejects(service.resolvePath({ rootId: rootHandle.rootId, path: '' }), { code: 'INVALID_PATH' })
  const described = await service.describeRoot(rootHandle.rootId)
  assert.match(described.identity.dev, /^\d+$/)
  assert.match(described.identity.ino, /^\d+$/)
})

// ---- 2-X: File view — original save, comparison, review, project '검사', openAt ----

function originalUiFixture(overrides = {}, viewOptions = {}) {
  const calls = []
  let current = { id: 'draft', fileId: 'file', name: 'source.txt', head: 'h0', text: 'start\n', baseText: 'start\n', bufferRevision: 0, savedRevision: 0, sourceHash: 'a'.repeat(64), sourceRevision: 'source-0', saveAsAvailable: true }
  let disk = { text: 'start\n', sha256: 'a'.repeat(64) }
  const service = {
    listDirectory: async () => ({ entries: [{ id: 'file', name: 'source.txt', kind: 'file' }], nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async ({ fileId }) => { calls.push(['read', fileId]); return { name: fileId === 'file' ? 'source.txt' : `${fileId}.js`, size: disk.text.length, sha256: disk.sha256, diskRevision: 'rev', kind: 'text', text: disk.text } },
    createDraft: async ({ fileId }) => ({ ...current, fileId }), readDraft: async () => ({ ...current }),
    updateDraft: async ({ text }) => { current = { ...current, text, head: `h${current.bufferRevision + 1}`, bufferRevision: current.bufferRevision + 1 }; return { ...current } },
    saveDraft: async () => ({ draft: { ...current }, receipt: {} }), saveAs: async () => ({}), diffDraft: async () => ({ bufferRevision: current.bufferRevision, hunks: [{ baseStartLine: 1, baseLines: ['start'], currentStartLine: 1, currentLines: [current.text.trim()] }] }),
    saveOriginal: async body => { calls.push(['saveOriginal', body]); assert.fail('view must not call original save') },
    resolvePath: async ({ path: printed }) => { calls.push(['resolve', printed]); return { id: `file-${printed.replace(/[^a-z]/g, '')}`, kind: 'file', name: printed, relativePath: printed } },
    ...overrides(() => current, value => { disk = value }, calls),
  }
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service, ...viewOptions })
  document.body.append(view.element)
  return { view, document, service, calls, setDisk: value => { disk = value } }
}

test('File view compares the changed source without offering overwrite; explicit new-file export remains available', async () => {
  const { view, calls, setDisk } = originalUiFixture((get, _setDisk, calls) => ({
    createDraft: async ({ fileId }) => ({ ...get(), id: fileId === 'copy' ? 'copy-draft' : 'draft', fileId, saveAsAvailable: true }),
    saveAs: async body => { calls.push(['saveAs', body, get().text]); return { targetName: 'copy.txt', resourceId: 'copy' } },
  }), { parts: { diffView: DiffView }, chooseSaveAs: async options => { assert.equal(options.createOnly, true); return { directoryId: 'dest', fileName: 'copy.txt' } } })
  await view.openFile('file')
  assert.equal(view.element.querySelector('.egdesk-file-save-original-button'), null)
  assert.match(view.element.querySelector('.egdesk-file-source-save-notice').textContent, /^원본 파일은 여기서 바뀌지 않습니다\. 고친 글은 '작업사본 저장'이나 '다른 이름으로 새 파일 저장'으로 남겨 주세요\.$/)
  const editor = view.element.querySelector('textarea')
  editor.value = 'mine\n'; editor.fire('input')
  setDisk({ text: 'theirs\n', sha256: 'd'.repeat(64) })
  assert.equal(await view.saveOriginal({ force: true, expectedSourceHash: 'd'.repeat(64) }), null)
  view.element.querySelector('.egdesk-file-review-button').click(); await settle(8)
  const panel = view.element.querySelector('.egdesk-file-review')
  assert.match(panel.querySelector('.egdesk-file-review-heading').textContent, /현재 디스크 원본 ↔ 작업사본/)
  assert.match(panel.querySelector('.egdesk-file-review-note').textContent, /원본이 열 때와 다릅니다/)
  assert.deepEqual(panel.querySelectorAll('del').map(node => node.textContent), ['theirs'])
  assert.deepEqual(panel.querySelectorAll('ins').map(node => node.textContent), ['mine'])
  assert.equal(panel.querySelector('.egdesk-file-source-conflict-overwrite'), null)
  const exportButton = view.element.querySelector('.egdesk-file-save-as-button')
  assert.equal(exportButton.disabled, false)
  exportButton.click(); await settle(8)
  assert.deepEqual(calls.filter(call => call[0] === 'saveOriginal'), [])
  const [, sent, bytes] = calls.find(call => call[0] === 'saveAs')
  assert.deepEqual([sent.fileName, bytes], ['copy.txt', 'mine\n'])
  assert.equal(view.snapshot().fileId, 'copy')
  assert.match(view.element.querySelector('.egdesk-file-status').textContent, /새 파일 copy.txt 저장됨/)
  await view.close()
})

test('File view review uses EGDeskDiffView when it loads and the plain hunk layout otherwise', async () => {
  for (const diffView of [DiffView, null]) {
    const { view } = originalUiFixture(() => ({}), { parts: { diffView } })
    await view.openFile('file')
    const editor = view.element.querySelector('textarea')
    editor.value = 'start\nmore\n'; editor.fire('input')
    view.element.querySelector('.egdesk-file-review-button').click(); await settle(8)
    const panel = view.element.querySelector('.egdesk-file-review')
    assert.equal(panel.hidden, false)
    if (diffView) assert.deepEqual(panel.querySelectorAll('ins').map(node => node.textContent), ['more'])
    else assert.ok(panel.querySelector('.egdesk-file-hunk-after'))
    await view.close()
  }
  assert.equal(typeof (await loadEGDeskFileViewPart('diffView'))?.renderDiffView, 'function')
  assert.equal(typeof (await loadEGDeskFileViewPart('changeReview'))?.createChangeReview, 'function')
  assert.equal(await loadEGDeskFileViewPart('unknown'), null)
})

test('project 검사 runs a typed command, shows the result card, and failure locations open the file at the line', async () => {
  const runs = []
  const runCheck = async request => { runs.push(request); return { command: request.script.command, exitCode: 1, durationMs: 1200, output: { head: '✖ adds numbers (1.2ms)\n  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n      at TestContext.<anonymous> (/proj/test/math.test.mjs:12:10)\nℹ tests 3\nℹ pass 2\nℹ fail 1\n', tail: '', omittedBytes: 0 } } }
  const { view, calls } = originalUiFixture(() => ({}), { runCheck, parts: { diffView: DiffView, runResult: RunResult } })
  assert.equal(await view.openProject({ projectId: 'p1', status: 'reconnect-required', title: 'Shop' }), false)
  await view.openProject({ projectId: 'p1', status: 'connected', rootId: 'root', directoryId: 'root-dir', title: 'Shop', displayPath: '/proj', scripts: [{ id: 'test', name: '테스트', command: 'npm test', kind: 'test' }, { id: 'lint', name: '검사', command: 'npm run lint', kind: 'lint' }] })
  assert.equal(view.snapshot().projectId, 'p1')
  const projectCheck = view.element.querySelector('.egdesk-file-project-check')
  assert.equal(projectCheck.hidden, false)
  projectCheck.click(); await settle()
  const choices = view.element.querySelectorAll('.egdesk-file-check-script')
  assert.deepEqual(choices.map(choice => choice.getAttribute('aria-label')), ['테스트: npm test', '검사: npm run lint'])
  assert.equal(runs.length, 0, 'nothing runs before the user picks a command')
  choices[0].click(); await settle(8)
  assert.deepEqual(runs, [{ projectId: 'p1', rootId: 'root', script: { id: 'test', name: '테스트', command: 'npm test', kind: 'test' } }])
  const panel = view.element.querySelector('.egdesk-file-check-result')
  assert.equal(panel.querySelector('.egdesk-run-result-headline').textContent, '2 통과 · 1 실패')
  panel.querySelector('.egdesk-run-result-location').click(); await settle(8)
  assert.deepEqual(calls.find(call => call[0] === 'resolve'), ['resolve', 'test/math.test.mjs'])
  assert.equal(view.snapshot().fileId, 'file-testmathtestmjs')

  // Unsaved working-copy text is reported first instead of tested silently.
  const editor = view.element.querySelector('textarea')
  editor.value = 'changed\n'; editor.fire('input')
  view.setProjectScripts([{ id: 'test', name: '테스트', command: 'npm test', kind: 'test' }])
  projectCheck.click(); await settle(8)
  assert.equal(runs.length, 1)
  assert.match(view.element.querySelector('.egdesk-file-status').textContent, /검사는 디스크 파일만 사용합니다/)
  await view.close()
})

test('openAt resolves a printed path inside the folder and moves to the line', async () => {
  const { view, calls } = originalUiFixture(() => ({}))
  assert.equal(await view.openAt({ path: 'src/a.js', line: 2 }), false)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  assert.equal(await view.openAt({ path: '/abs/src/a.js', relativePath: 'src/a.js', line: 2 }), true)
  assert.deepEqual(calls.filter(call => call[0] === 'resolve'), [['resolve', 'src/a.js']])
  assert.equal(view.snapshot().fileId, 'file-srcajs')
  assert.equal(view.element.querySelector('.egdesk-file-status').textContent, '2행으로 이동했습니다.')

  // Where the open file is on this computer, however it was opened: what else on the Desk names that file finds the card by it.
  assert.equal(view.openFilePath(), null, 'nobody said where this folder is')
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project', displayPath: '/work/공방/' })
  assert.equal(view.openFilePath(), null, 'no file is open in it yet')
  assert.equal(await view.openAt({ path: 'src/a.js' }), true)
  assert.equal(view.openFilePath(), '/work/공방/src/a.js')
  treeItemNamed(view.element, 'source.txt').click(); await settle(8)
  assert.equal(view.openFilePath(), '/work/공방/source.txt')
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project', displayPath: 'C:\\Work' })
  assert.equal(await view.openAt({ path: 'src/a.js' }), true)
  assert.equal(view.openFilePath(), 'C:\\Work\\src\\a.js')
  await view.close()
  assert.equal(view.openFilePath(), null)
})

// ---- 2-X: change review (D-X2) ----

test('review chunks keep exact line endings, revert chosen chunks only, and detect a file that moved on', () => {
  const before = 'one\r\ntwo\r\nthree\r\nfour\r\nfive'
  const current = 'one\r\nTWO\r\nthree\r\nfour\r\nFIVE\nsix'
  const review = ChangeReview.reviewChunks(before, current)
  assert.equal(review.status, 'ok')
  assert.deepEqual(review.chunks.map(chunk => [chunk.baseStartLine, chunk.currentStartLine, chunk.removed, chunk.added]), [[2, 2, 1, 1], [5, 5, 1, 2]])
  assert.equal(ChangeReview.revertChunks(current, review.chunks, [0]), 'one\r\ntwo\r\nthree\r\nfour\r\nFIVE\nsix')
  assert.equal(ChangeReview.revertChunks(current, review.chunks, [1]), 'one\r\nTWO\r\nthree\r\nfour\r\nfive')
  assert.equal(ChangeReview.revertChunks(current, review.chunks, [0, 1]), before)
  assert.throws(() => ChangeReview.revertChunks('one\r\nchanged again\r\n', review.chunks, [0]), { code: 'CHUNK_DRIFT' })
  assert.deepEqual(ChangeReview.reviewChunks('same', 'same'), { status: 'empty', chunks: [] })
  assert.equal(ChangeReview.reviewChunks('a\u0000', 'b').status, 'binary')
  assert.equal(ChangeReview.reviewChunks('x'.repeat(1024 * 1024 + 1), 'y').status, 'too-large')
})

test('review targets: update diffs are reversed against the file now, created files are removable only while unchanged', () => {
  const update = { path: '/p/a.txt', kind: { type: 'update', move_path: null }, diff: '@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n' }
  const target = ChangeReview.reviewTargetFromChange(update, 'a\nB\nc\n')
  assert.deepEqual(target, { path: '/p/a.txt', change: 'update', beforeText: 'a\nb\nc\n', agentText: 'a\nB\nc\n', status: 'ok' })
  const chunks = ChangeReview.reviewChunks(target.beforeText, 'a\nB\nc\n').chunks
  assert.deepEqual(ChangeReview.reviewActions(target, 'a\nB\nc\n', chunks), { revertChunks: true, deleteFile: false, restoreFile: false, reason: null })
  assert.equal(ChangeReview.reviewTargetFromChange(update, 'a\nedited by user\nc\n').status, 'drifted')
  assert.equal(ChangeReview.reviewTargetFromChange({ ...update, diff: `${update.diff}\nMoved to: /p/b.txt` }, 'a\nB\nc\n').change, 'rename')
  const created = ChangeReview.reviewTargetFromChange({ path: '/p/new.txt', kind: 'add', diff: 'fresh\n' }, 'fresh\n')
  assert.equal(ChangeReview.reviewActions(created, 'fresh\n').deleteFile, true)
  assert.deepEqual(ChangeReview.reviewActions(created, 'fresh\nuser\n'), { revertChunks: false, deleteFile: false, restoreFile: false, reason: 'edited-after-agent' })
  const deleted = ChangeReview.reviewTargetFromChange({ path: '/p/old.txt', kind: 'delete', diff: 'old\n' }, null)
  assert.equal(ChangeReview.reviewActions(deleted, null).reason, 'restore-not-available')
  const acp = ChangeReview.reviewTargetFromChange({ path: '/p/a.txt', oldText: 'x\n', newText: 'y\n' }, 'y\n')
  assert.deepEqual([acp.change, acp.beforeText], ['update', 'x\n'])
})

test('approval card body shows the change and one decision for all of it', () => {
  const document = fakeDocument()
  const decisions = []
  const box = ChangeReview.renderApprovalChanges({ document, item: { changes: [{ path: 'a.txt', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b\n' }] }, onDecision: value => decisions.push(value) })
  assert.match(box.querySelector('.egdesk-change-approval-summary').textContent, /파일 1개 · \+1 −1/)
  box.querySelector('.egdesk-change-approval-accept').click()
  box.querySelector('.egdesk-change-approval-decline').click()
  assert.deepEqual(decisions, ['accept', 'decline'])
})

test('File view hosts read-only change review without invoking legacy revert, undo or delete callbacks', async () => {
  const files = new Map([['src/a.txt', 'a\nB\nc\nD\n'], ['src/new.txt', 'fresh\n']])
  const writes = []
  const service = {
    ...treeService(),
    resolvePath: async ({ path: printed }) => {
      const key = printed.replace('/proj/', '')
      if (!files.has(key)) throw Object.assign(new Error('missing'), { code: 'RESOURCE_UNAVAILABLE' })
      return { id: `id:${key}`, kind: 'file', name: key, relativePath: key }
    },
    readFile: async ({ fileId }) => { const text = files.get(fileId.slice(3)); return { name: fileId, size: text.length, sha256: sha(text), diskRevision: 'r', kind: 'text', text } },
    revertReviewed: async body => {
      const key = body.fileId.slice(3)
      if (sha(files.get(key)) !== body.expectedSha256) throw Object.assign(new Error('changed'), { code: 'SOURCE_CHANGED' })
      writes.push(['revert', key, body.text]); files.set(key, body.text)
      return { written: true, sha256: sha(body.text) }
    },
    deleteCreated: async body => { const key = body.fileId.slice(3); writes.push(['delete', key, body.expectedSha256]); files.delete(key); return { deleted: true } },
  }
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service, parts: { changeReview: ChangeReview } })
  document.body.append(view.element)
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'Project' })
  const review = await view.showChangeReview([
    { path: '/proj/src/a.txt', kind: 'update', diff: '@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n-d\n+D\n' },
    { path: '/proj/src/new.txt', kind: 'add', diff: 'fresh\n' },
  ])
  const panel = view.element.querySelector('.egdesk-file-change-review-panel')
  assert.equal(panel.hidden, false)
  assert.equal(panel.querySelector('.egdesk-change-review-summary').textContent, '파일 2개 · 덩어리 2개')
  assert.match(panel.querySelector('.egdesk-change-review-read-only').textContent, /비교만 표시합니다/)
  assert.ok(panel.querySelector('.egdesk-diff-view'))
  for (const action of ['revert', 'delete', 'delete-yes']) assert.equal(panel.querySelector(`.egdesk-change-review-${action}`), null)
  assert.equal(panel.querySelector('.egdesk-change-review-undo').hidden, true)
  assert.equal(await review.revert(0, [1]), null)
  assert.equal(await review.undoLastRevert(), null)
  assert.equal(await review.deleteFile(1), null)
  assert.deepEqual(writes, [])
  await view.close()
})

// ---- 2-X: project command in the terminal (D-X6) ----

test('terminal project command: quoted folder, one-line commands only, marker-bounded output, unknown when no marker', async t => {
  const nonce = 'abcdefgh12345678'
  assert.equal(TerminalState.terminalScriptLine({ command: 'npm test', cwd: "/tmp/it's here", nonce }), `( cd -- '/tmp/it'\\''s here' && eval 'npm test' ); printf '\\n[egdesk-run:%s:exit=%d]\\n' ${nonce} "$?"\r`)
  const powershell = TerminalState.terminalScriptLine({ command: 'npm test', cwd: "C:\\it's", nonce, shell: 'powershell' })
  assert.match(powershell, /Set-Location -LiteralPath 'C:\\it''s' -ErrorAction Stop;/)
  assert.match(powershell, /\[scriptblock\]::Create\('npm test'\)/)
  assert.match(powershell, /finally \{ Set-Location -LiteralPath \$egdeskLocation.Path/)
  for (const command of ['npm test\nrm -rf /', 'a\rb', '', 'x'.repeat(1001)]) assert.throws(() => TerminalState.terminalScriptLine({ command, nonce }), { code: 'TERMINAL_RUN_COMMAND' })
  assert.throws(() => TerminalState.terminalScriptLine({ command: 'ls', nonce: 'short' }), { code: 'TERMINAL_RUN_NONCE' })
  assert.throws(() => TerminalState.terminalScriptLine({ command: 'ls', nonce, shell: 'cmd' }), { code: 'TERMINAL_RUN_SHELL' })

  const collector = TerminalState.createTerminalRunCollector({ nonce, headChars: 4, tailChars: 6 })
  const echoed = TerminalState.terminalScriptLine({ command: 'npm test', nonce }).replace('\r', '\r\n')
  assert.equal(collector.push(echoed.slice(0, 10)), null)
  assert.equal(collector.push(`${echoed.slice(10)}0123456789\nabc\n[egdesk-run:${nonce.slice(0, 5)}`), null)
  const done = collector.push(`${nonce.slice(5)}:exit=3]\n`)
  assert.equal(done.exitCode, 3)
  assert.deepEqual(done.output, { head: '0123', tail: '9\nabc\n', omittedBytes: 5 })

  const typed = []
  const run = TerminalState.createTerminalScriptRun({ write: async line => { typed.push(line); return { ok: true } }, command: 'npm test', cwd: '/proj', nonce, now: () => 1000 })
  const pending = run.start()
  run.onData(`ok\n[egdesk-run:${nonce}:exit=0]\n`)
  const result = await pending
  assert.deepEqual({ ...result }, { command: 'npm test', durationMs: 0, exitCode: 0, output: { head: 'ok\n', tail: '', omittedBytes: 0 }, status: 'completed' })
  assert.deepEqual(typed, [TerminalState.terminalScriptLine({ command: 'npm test', cwd: '/proj', nonce })])

  let fire = null
  const silent = TerminalState.createTerminalScriptRun({ write: async () => ({ ok: true }), command: 'sleep 1', nonce, schedule: fn => { fire = fn; return 1 }, cancel: () => {} })
  const waiting = silent.start()
  fire()
  assert.deepEqual([(await waiting).status, (await waiting).exitCode], ['unknown', null])
  const refused = TerminalState.createTerminalScriptRun({ write: async () => ({ ok: false, code: 'TERMINAL_INPUT_INACTIVE' }), command: 'ls', nonce, schedule: () => 1, cancel: () => {} })
  assert.deepEqual([(await refused.start()).status, (await refused.result).code], ['not-started', 'TERMINAL_INPUT_INACTIVE'])
})

test('text typed here survives a change made to the file outside, and the open file stays marked', async t => {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  const file = path.join(root, 'memo.md')
  const other = path.join(root, 'other.md')
  await fs.writeFile(file, 'first\n')
  await fs.writeFile(other, 'other\n')
  await fs.writeFile(path.join(root, 'big.txt'), Buffer.alloc(9 * 1024 * 1024, 'a'))
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  t.after(() => view.close())
  const status = view.element.querySelector('.egdesk-file-status')
  const editor = view.element.querySelector('textarea')
  const row = name => treeItemNamed(view.element, name)
  const waitFor = async predicate => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(predicate(), status.textContent)
  }
  const refresh = async name => {
    assert.equal(view.onFileChanged({ rootId: rootHandle.rootId, relativePath: name, change: 'rename' }), true)
    await view.flushFileChanges()
  }
  const openOther = async () => { row('other.md').click(); await waitFor(() => editor.value === 'other\n') }

  await view.openRoot(rootHandle)
  row('memo.md').click(); await waitFor(() => editor.value === 'first\n')
  editor.value = 'first\nmine\n'; editor.fire('input')
  view.element.querySelector('.egdesk-file-save-button').click()
  await waitFor(() => view.snapshot().savedRevision === 1)
  const mine = view.snapshot().draftId

  // Written in place, as many editors do.
  await fs.writeFile(file, 'outside\n')
  await refresh('memo.md')
  row('memo.md').click(); await waitFor(() => /작업사본을 열었습니다/.test(status.textContent))
  assert.equal(editor.value, 'first\nmine\n')
  assert.equal(view.snapshot().draftId, mine)
  assert.equal(status.textContent, '작업사본을 열었습니다. 원본이 열 때와 다릅니다.')
  assert.equal(row('memo.md').getAttribute('aria-selected'), 'true')
  assert.notEqual(row('other.md').getAttribute('aria-selected'), 'true')

  // Replaced by a new file, as other editors do.
  await openOther()
  assert.notEqual(row('memo.md').getAttribute('aria-selected'), 'true')
  await fs.writeFile(path.join(root, 'memo.tmp'), 'replaced\n')
  await fs.rename(path.join(root, 'memo.tmp'), file)
  await refresh('memo.md')
  row('memo.md').click(); await waitFor(() => /작업사본을 열었습니다/.test(status.textContent) && view.snapshot().draftId === mine)
  assert.equal(editor.value, 'first\nmine\n')
  assert.equal(await fs.readFile(file, 'utf8'), 'replaced\n')

  // The list was not read again, so the row still has its old handle.
  await openOther()
  await fs.writeFile(other, 'other later\n')
  row('other.md').click(); await waitFor(() => editor.value === 'other later\n')
  editor.value = 'other mine\n'; editor.fire('input')
  await view.flush()
  await fs.writeFile(other, 'other\n')
  row('memo.md').click(); await waitFor(() => view.snapshot().draftId === mine)
  row('other.md').click(); await waitFor(() => editor.value === 'other mine\n')
  assert.equal(status.textContent, '작업사본을 열었습니다. 원본이 열 때와 다릅니다.')
  await fs.writeFile(path.join(root, 'plain.md'), 'other\n')
  await refresh('plain.md')

  // Nothing typed: the file as it is now.
  row('plain.md').click(); await waitFor(() => editor.value === 'other\n')
  await fs.writeFile(path.join(root, 'plain.md'), 'plain now\n')
  await refresh('plain.md')
  row('plain.md').click(); await waitFor(() => editor.value === 'plain now\n')

  // A file over the limit says so in the user's language.
  row('big.txt').click()
  const error = view.element.querySelector('[role="alert"]')
  await waitFor(() => !error.hidden)
  assert.equal(error.textContent, '파일이 허용된 크기를 넘습니다.')
})

test('a file with Windows line ends is not changed by opening it, and an edit keeps them', async t => {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  await fs.writeFile(path.join(root, 'table.csv'), 'a,b\r\n1,2\r\n')
  await fs.writeFile(path.join(root, 'mixed.txt'), 'a\r\nb\nc')
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  t.after(() => view.close())
  const status = view.element.querySelector('.egdesk-file-status')
  const editor = view.element.querySelector('textarea')
  // A real textarea only ever gives back \n.
  let raw = ''
  Object.defineProperty(editor, 'value', { configurable: true, get: () => raw, set: text => { raw = String(text).replace(/\r\n?/g, '\n') } })
  const waitFor = async predicate => {
    for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(predicate(), status.textContent)
  }
  await view.openRoot(rootHandle)
  for (const name of ['mixed.txt', 'table.csv']) {
    treeItemNamed(view.element, name).click(); await waitFor(() => /작업사본을 열었습니다/.test(status.textContent) && raw.startsWith('a'))
    assert.equal(view.snapshot().dirty, false, name)
    assert.equal(await view.flush(), undefined)
  }
  await waitFor(() => raw === 'a,b\n1,2\n')
  const { draftId } = view.snapshot()
  assert.equal((await service.readDraft({ draftId })).text, 'a,b\r\n1,2\r\n')
  editor.value = 'a,b\n1,2\n3,4\n'; editor.fire('input')
  await view.flush()
  assert.equal((await service.readDraft({ draftId })).text, 'a,b\r\n1,2\r\n3,4\r\n')
  editor.value = ''; editor.fire('input'); await view.flush()
  editor.value = 'c\nd'; editor.fire('input'); await view.flush()
  assert.equal((await service.readDraft({ draftId })).text, 'c\r\nd')
})

test('text typed just before or while a changed file is opened again stays on screen', async t => {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  for (const [name, listed, during, replaced] of [
    ['typed just before, list read again', true, false, false],
    ['typed just before, file replaced', true, false, true],
    ['typed while the copy is made, same handle', false, true, false],
    ['typed while the copy is made, list read again', true, true, false],
    ['typed while the copy is made, file replaced', true, true, true],
  ]) {
    const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
    const file = path.join(root, 'memo.md')
    await fs.writeFile(file, 'first\n')
    await fs.writeFile(path.join(root, 'other.md'), 'other\n')
    let making = null, release = null
    const slow = { ...service, createDraft: async input => {
      const made = await service.createDraft(input)
      if (making) { making(); making = null; await new Promise(resolve => { release = resolve }) }
      return made
    } }
    const document = fakeDocument()
    const view = createEGDeskFileView({ document, service: slow })
    document.body.append(view.element)
    t.after(() => view.close())
    const status = view.element.querySelector('.egdesk-file-status')
    const editor = view.element.querySelector('textarea')
    const row = file => treeItemNamed(view.element, file)
    const waitFor = async predicate => {
      for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await pause(5)
      assert.ok(predicate(), name + ': ' + status.textContent + ' / ' + editor.value)
    }
    await view.openRoot(rootHandle)
    row('memo.md').click(); await waitFor(() => editor.value === 'first\n')
    const mine = view.snapshot().draftId
    const type = () => { editor.value = 'first\nmine\n'; editor.fire('input') }
    if (!during) type()
    if (replaced) { await fs.writeFile(file + '.tmp', 'outside\n'); await fs.rename(file + '.tmp', file) }
    else await fs.writeFile(file, 'outside\n')
    if (listed) {
      view.onFileChanged({ rootId: rootHandle.rootId, relativePath: 'memo.md', change: 'rename' })
      await view.flushFileChanges()
    }
    const started = during ? new Promise(resolve => { making = resolve }) : null
    row('memo.md').click()
    if (during) { await started; type(); release() }
    await waitFor(() => /작업사본을 열었습니다/.test(status.textContent) && status.textContent.includes('다릅니다'))
    assert.equal(editor.value, 'first\nmine\n', name)
    assert.equal(view.snapshot().draftId, mine, name)
    assert.equal(view.snapshot().sourceConnection, replaced ? 'reconnect-required' : 'connected', name)
    row('other.md').click(); await waitFor(() => editor.value === 'other\n')
    row('memo.md').click(); await waitFor(() => editor.value === 'first\nmine\n')
    assert.equal((await service.readDraft({ draftId: mine })).text, 'first\nmine\n', name)
    assert.equal(await fs.readFile(file, 'utf8'), 'outside\n', name)
  }
})

test('editing one line leaves the line ends of the others as they were', async t => {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  t.after(() => view.close())
  const editor = view.element.querySelector('textarea')
  let raw = ''
  Object.defineProperty(editor, 'value', { configurable: true, get: () => raw, set: text => { raw = String(text).replace(/\r\n?/g, '\n') } })
  const mixed = 'a\r\nb\nc\rd\r\n'
  const cases = {
    'mixed.txt': [mixed, [
      ['a\nb!\nc\nd\n', 'a\r\nb!\nc\rd\r\n'], // one line edited
      ['a\nb!\nnew\nc\nd\n', 'a\r\nb!\nnew\nc\rd\r\n'], // a line added
      ['a\nb!\nc\nd\n', 'a\r\nb!\nc\rd\r\n'], // and removed
      ['a\nb!c\nd\n', 'a\r\nb!c\rd\r\n'], // two lines joined
      ['top\na\nb!c\nd\n', 'top\r\na\r\nb!c\rd\r\n'], // added at the top
      ['top\na\nb!c\nd\nend\n', 'top\r\na\r\nb!c\rd\r\nend\r\n'], // and at the end
      ['a\nb\nc\nd\n', mixed], // put back by hand
    ]],
    'cr.txt': ['a\rb\r', [['a\nb!\n', 'a\rb!\r'], ['a\nb!\nc\n', 'a\rb!\rc\r'], ['', ''], ['x\ny', 'x\ry']]],
    'lf.txt': ['a\nb\n', [['a\nb!\n', 'a\nb!\n']]],
  }
  for (const [name, [text]] of Object.entries(cases)) await fs.writeFile(path.join(root, name), text)
  await view.openRoot(rootHandle)
  for (const [name, [text, edits]] of Object.entries(cases)) {
    const previous = view.snapshot().draftId
    treeItemNamed(view.element, name).click()
    for (let attempt = 0; attempt < 200 && view.snapshot().draftId === previous; attempt++) await new Promise(resolve => setTimeout(resolve, 5))
    assert.notEqual(view.snapshot().draftId, previous, name)
    assert.equal(view.snapshot().dirty, false, name)
    for (const [typed, wanted] of edits) {
      raw = typed; editor.fire('input'); await view.flush()
      assert.equal((await service.readDraft({ draftId: view.snapshot().draftId })).text, wanted, name + ' ' + JSON.stringify(typed))
      assert.equal(view.snapshot().originalDirty, wanted !== text, name)
    }
  }
})

test('text typed into a file is there again when a link, the list or a search opens the file', async t => {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  for (const outside of [false, true]) for (const looked of [false, true]) for (const first of ['link', 'row', 'search']) for (const again of ['link', 'row', 'search']) {
    const name = (looked ? 'looked at, ' : '') + first + ' then ' + again + (outside ? ', changed outside' : '')
    const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
    await fs.writeFile(path.join(root, 'memo.md'), 'first\n')
    await fs.writeFile(path.join(root, 'other.md'), 'other\n')
    const document = fakeDocument()
    const view = createEGDeskFileView({ document, service })
    document.body.append(view.element)
    t.after(() => view.close())
    const editor = view.element.querySelector('textarea')
    const waitFor = async predicate => {
      for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await pause(5)
      assert.ok(predicate(), name + ': ' + view.element.querySelector('.egdesk-file-status').textContent + ' / ' + editor.value)
    }
    const open = async way => {
      if (way === 'link') return assert.equal(await view.openAt({ path: 'memo.md', line: 1 }), true, name)
      if (way === 'row') return treeItemNamed(view.element, 'memo.md').click()
      view.element.querySelector('.egdesk-file-search-input').value = 'memo'
      view.element.querySelector('.egdesk-file-search').fire('submit')
      await waitFor(() => view.element.querySelector('.egdesk-file-search-result'))
      view.element.querySelector('.egdesk-file-search-result').click()
    }
    await view.openRoot(rootHandle)
    if (looked) for (const way of ['row', 'link']) {
      await open(way); await waitFor(() => editor.value === 'first\n')
      treeItemNamed(view.element, 'other.md').click(); await waitFor(() => editor.value === 'other\n')
    }
    await open(first); await waitFor(() => editor.value === 'first\n')
    const mine = view.snapshot().draftId
    assert.equal(view.hasEditedCopy({ rootId: rootHandle.rootId, relativePath: 'memo.md' }), false, name)
    editor.value = 'first\nmine\n'; editor.fire('input')
    assert.equal(view.hasEditedCopy({ rootId: rootHandle.rootId, relativePath: 'memo.md' }), true, name)
    treeItemNamed(view.element, 'other.md').click(); await waitFor(() => editor.value === 'other\n')
    if (outside) await fs.writeFile(path.join(root, 'memo.md'), 'outside\n')
    await open(again); await waitFor(() => editor.value !== 'other\n')
    assert.equal(editor.value, 'first\nmine\n', name)
    assert.equal(view.snapshot().draftId, mine, name)
    assert.equal(view.snapshot().originalDirty, true, name)
    assert.equal(view.element.querySelector('.egdesk-file-status').textContent.includes('다릅니다'), outside, name)
  }
})

test('text of a restored card is there again when a link, the list or a search opens the file', async t => {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  for (const outside of ['', 'written', 'replaced']) for (const way of ['link', 'row', 'search']) {
    const name = way + ' ' + outside
    const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
    const file = path.join(root, 'notes', 'memo.md')
    await fs.mkdir(path.dirname(file)); await fs.writeFile(file, 'first\n'); await fs.writeFile(path.join(root, 'other.md'), 'other\n')
    const start = async () => {
      const document = fakeDocument(), view = createEGDeskFileView({ document, service })
      document.body.append(view.element); t.after(() => view.close())
      await view.openRoot(rootHandle)
      return { view, editor: view.element.querySelector('textarea') }
    }
    const before = await start()
    await before.view.openAt({ path: 'notes/memo.md' })
    before.editor.value = 'first\nmine\n'; before.editor.fire('input'); await before.view.flush()
    const { draftId } = before.view.snapshot()
    await before.view.close()
    if (outside === 'written') await fs.writeFile(file, 'outside\n')
    if (outside === 'replaced') { await fs.writeFile(file + '.tmp', 'outside\n'); await fs.rename(file + '.tmp', file) }
    const { view, editor } = await start()
    const waitFor = async predicate => {
      for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await pause(5)
      assert.ok(predicate(), name + ': ' + view.element.querySelector('.egdesk-file-status').textContent + ' / ' + editor.value)
    }
    await view.restoreDraft({ draftId })
    assert.equal(editor.value, 'first\nmine\n', name)
    assert.equal(view.hasEditedCopy({ rootId: rootHandle.rootId, relativePath: 'notes/memo.md' }), true, name)
    treeItemNamed(view.element, 'other.md').click(); await waitFor(() => editor.value === 'other\n')
    if (way === 'link') await view.openAt({ path: 'notes/memo.md' })
    else if (way === 'row') {
      treeItemNamed(view.element, 'notes').click(); await waitFor(() => treeItemNamed(view.element, 'memo.md'))
      treeItemNamed(view.element, 'memo.md').click()
    } else {
      view.element.querySelector('.egdesk-file-search-input').value = 'memo'
      view.element.querySelector('.egdesk-file-search').fire('submit')
      await waitFor(() => view.element.querySelector('.egdesk-file-search-result'))
      view.element.querySelector('.egdesk-file-search-result').click()
    }
    await waitFor(() => editor.value !== 'other\n')
    assert.equal(editor.value, 'first\nmine\n', name)
    assert.equal(view.snapshot().draftId, draftId, name)
  }
})

test('after a restart, connecting the folder again brings back text typed into the same file only', async t => {
  for (const [name, change, takesBack] of [
    ['same file', async () => {}, true],
    ['changed outside', file => fs.writeFile(file, 'outside\n'), false],
    ['same words in a new file', async file => { await fs.rename(file, file + '.old'); await fs.writeFile(file, 'first\n') }, false],
    ['another folder with the same name and words', null, false],
  ]) {
    const { root, rootHandle, service, store } = await fixture(t, { gitReview: {} })
    const file = path.join(root, 'memo.md')
    await fs.writeFile(file, 'first\n'); await fs.writeFile(path.join(root, 'other.md'), 'other\n')
    const start = files => {
      const document = fakeDocument(), view = createEGDeskFileView({ document, service: files, chooseRoot: async () => null })
      document.body.append(view.element); t.after(() => view.close())
      return { view, editor: view.element.querySelector('textarea'), left: view.element.querySelector('.egdesk-file-left-copy-button') }
    }
    const before = start(service)
    await before.view.openRoot(rootHandle); await before.view.openAt({ path: 'memo.md' })
    before.editor.value = 'first\nmine\n'; before.editor.fire('input'); await before.view.flush()
    const { draftId } = before.view.snapshot()
    await before.view.close()

    const again = createEGDeskFileService({ draftStore: store, gitReview: {} }), { view, editor, left } = start(again)
    const waitFor = async predicate => {
      for (let attempt = 0; attempt < 200 && !predicate(); attempt++) await new Promise(resolve => setTimeout(resolve, 5))
      assert.ok(predicate(), name + ': ' + view.element.querySelector('.egdesk-file-status').textContent + ' / ' + editor.value)
    }
    await view.restoreDraft({ draftId })
    assert.equal(editor.value, 'first\nmine\n', name); assert.equal(left.hidden, true, name)
    let folder = root
    if (change) await change(file)
    else { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-file-other-')); t.after(() => fs.rm(folder, { recursive: true, force: true })); await fs.writeFile(path.join(folder, 'memo.md'), 'first\n'); await fs.writeFile(path.join(folder, 'other.md'), 'other\n') }
    await view.openRoot(await again.registerRoot(folder))
    assert.equal(left.hidden, false, name + ': the typed text is never out of reach')
    const words = await fs.readFile(path.join(folder, 'memo.md'), 'utf8')
    treeItemNamed(view.element, 'memo.md').click(); await waitFor(() => view.snapshot().draftId)
    if (takesBack) {
      assert.equal(editor.value, 'first\nmine\n', name)
      assert.equal(view.snapshot().draftId, draftId, name)
      assert.equal(view.snapshot().sourceConnection, 'connected', name)
      assert.equal(left.hidden, true, name)
    } else {
      assert.equal(editor.value, words, name)
      assert.notEqual(view.snapshot().draftId, draftId, name)
      assert.equal(left.hidden, false, name); assert.equal(left.title, 'memo.md', name)
      assert.equal((await again.readDraft({ draftId })).text, 'first\nmine\n', name)
      left.click(); await waitFor(() => view.snapshot().draftId === draftId)
      assert.equal(editor.value, 'first\nmine\n', name)
      assert.equal(left.hidden, true, name)
      treeItemNamed(view.element, 'memo.md').click(); await waitFor(() => editor.value === words)
    }
    treeItemNamed(view.element, 'other.md').click(); await waitFor(() => editor.value === 'other\n')
    assert.equal(left.hidden, true, name + ': an unrelated file says nothing')
    assert.equal(await fs.readFile(path.join(folder, 'memo.md'), 'utf8'), words, name)
  }
})

test('several words narrow a name search by the folders a file is in, and results come in reading order', async t => {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  for (const company of ['한빛전기', '하늘테크']) for (const month of ['12월', '2월', '10월']) {
    await fs.mkdir(path.join(root, company, month), { recursive: true })
    await fs.writeFile(path.join(root, company, month, '견적서.md'), '')
    await fs.writeFile(path.join(root, company, month, '사진.png'), '')
  }
  const names = async query => (await service.search({ rootId: rootHandle.rootId, query })).matches.map(match => match.relativePath)
  assert.deepEqual(await names('한빛전기 12월 견적서'), [path.join('한빛전기', '12월', '견적서.md')])
  assert.deepEqual(await names('한빛전기/12월'), [path.join('한빛전기', '12월')])
  assert.deepEqual(await names('한빛전기 견적서'), ['2월', '10월', '12월'].map(month => path.join('한빛전기', month, '견적서.md')))
  assert.deepEqual(await names('한빛전기 없는말'), [])
  assert.deepEqual(await names('한빛전기'), ['한빛전기'], 'one word still means the name itself')
})

test('several words narrow a name search inside a git work tree too', async t => {
  const { root, service, put } = await gitFixture(t)
  await put('한빛전기/12월/견적서.md', '')
  await put('하늘테크/12월/견적서.md', '')
  const rootHandle = await service.registerRoot(root)
  const found = await service.search({ rootId: rootHandle.rootId, query: '한빛전기 견적서' })
  assert.deepEqual([found.source, found.matches.map(match => match.relativePath)], ['git-index', [path.join('한빛전기', '12월', '견적서.md')]])
})

test('content search reaches a deep file past many others before it gives up', async t => {
  let clock = 0
  // Every look at the clock costs 20 ms: a busy disk, without waiting for one.
  const { root, rootHandle, service } = await fixture(t, { gitReview: {}, now: () => (clock += 20) })
  await fs.mkdir(path.join(root, '많이')); await fs.mkdir(path.join(root, '거래처', '12월', '통화'), { recursive: true })
  await Promise.all(Array.from({ length: 120 }, (_, index) => fs.writeFile(path.join(root, '많이', `${index}.md`), 'x\n')))
  await fs.writeFile(path.join(root, '거래처', '12월', '통화', '메모.txt'), '설치비 확인\n')
  const found = await service.searchContents({ rootId: rootHandle.rootId, query: '설치비' })
  assert.deepEqual([found.matches.map(match => match.relativePath), found.truncated], [['거래처/12월/통화/메모.txt'], false])
})

test('File view says a search is under way until its answer comes', async t => {
  let answer
  const service = { ...treeService(), search: () => new Promise(resolve => { answer = resolve }) }
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service })
  document.body.append(view.element)
  t.after(() => view.close())
  await view.openRoot({ rootId: 'root', directoryId: 'root-dir', name: 'root' })
  const status = view.element.querySelector('.egdesk-file-status')
  view.element.querySelector('.egdesk-file-search-input').value = '견적서'
  view.element.querySelector('.egdesk-file-search').fire('submit')
  assert.equal(status.textContent, '불러오는 중…')
  answer({ matches: [], truncated: false }); await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(status.textContent, '파일 이름 검색이 완료되었습니다.')
})

test('text typed while the open file is being followed stays on its own copy', async t => {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  await fs.writeFile(path.join(root, 'memo.md'), 'first\n')
  let hold = null
  const document = fakeDocument()
  const view = createEGDeskFileView({ document, service: { ...service, createDraft: async input => { const made = await service.createDraft(input); await hold?.(); return made } } })
  document.body.append(view.element)
  t.after(() => view.close())
  const editor = view.element.querySelector('textarea')
  await view.openRoot(rootHandle)
  await view.openFile(await fileId(service, rootHandle.directoryId, 'memo.md'))
  const mine = view.snapshot().draftId
  await fs.writeFile(path.join(root, 'memo.md'), 'outside\n')
  hold = async () => { editor.value = 'first\nmine\n'; editor.fire('input') }
  assert.equal(await view.recheckOpenFile(), false)
  assert.deepEqual([editor.value, view.snapshot().draftId], ['first\nmine\n', mine])
})

// The real SQLite store: its size on disk is the point.
async function followFixture(t, text = 'first\n') {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-follow-'))), root = path.join(base, 'files'), directory = path.join(base, 'drafts')
  await fs.mkdir(root); await fs.mkdir(directory, { mode: 0o700 })
  const file = path.join(root, 'server.log')
  await fs.writeFile(file, text)
  const open = async () => {
    const store = await openEGDeskManagedDraftStore({ directory, ownerScope: 'follow' })
    return { store, service: createEGDeskFileService({ draftStore: store, gitReview: {} }) }
  }
  const state = await open()
  t.after(async () => { state.store.close(); await fs.rm(base, { recursive: true, force: true }) })
  const show = async (service = state.service) => {
    const document = fakeDocument(), view = createEGDeskFileView({ document, service }), rootHandle = await service.registerRoot(root)
    document.body.append(view.element)
    t.after(() => view.close())
    await view.openRoot(rootHandle)
    return { document, view, editor: view.element.querySelector('textarea'), id: await fileId(service, rootHandle.directoryId, 'server.log') }
  }
  const bytes = async () => { let sum = 0; for (const name of await fs.readdir(directory)) sum += (await fs.stat(path.join(directory, name))).size; return sum }
  return { root, file, open, state, show, bytes }
}

test('a file that changes twenty times keeps one working copy and the store does not grow', async t => {
  const h = await followFixture(t, '한 줄 기록 abcdefghij\n'.repeat(20000))
  const { view, editor, id } = await h.show()
  await view.openFile(id)
  const copy = view.snapshot().draftId, change = async index => {
    // Every third change puts a new file in the old one's place, as many programs do.
    if (index % 3) await fs.appendFile(h.file, `새 줄 ${index}\n`)
    else { await fs.writeFile(`${h.file}.new`, `${await fs.readFile(h.file, 'utf8')}새 줄 ${index}\n`); await fs.rename(`${h.file}.new`, h.file) }
    assert.equal(await view.recheckOpenFile(), true, String(index))
  }
  // SQLite's write log fills once (4 MB) and is then written over.
  for (let index = 0; index < 8; index++) await change(index)
  const before = await h.bytes()
  for (let index = 8; index < 20; index++) await change(index)
  assert.deepEqual([(await h.state.store.list()).length, view.snapshot().draftId, view.snapshot().dirty], [1, copy, false])
  assert.ok(editor.value.endsWith('새 줄 19\n'))
  const after = await h.bytes()
  assert.ok(after - before < (await fs.stat(h.file)).size, `${before} -> ${after}`)
  editor.value += '내 글\n'; editor.fire('input'); await view.flush()
  assert.match((await h.state.store.get(copy)).text, /새 줄 19\n내 글\n$/)
})

test('two cards on the same copy both follow, and typing in one never costs its text', async t => {
  const h = await followFixture(t)
  const a = await h.show(), b = await h.show()
  await a.view.openFile(a.id)
  const copy = a.view.snapshot().draftId
  await b.view.restoreDraft({ fileId: a.id, draftId: copy })
  await fs.writeFile(h.file, 'second\n')
  assert.deepEqual([await a.view.recheckOpenFile(), await b.view.recheckOpenFile()], [true, true])
  assert.deepEqual([a.editor.value, b.editor.value, b.view.snapshot().draftId], ['second\n', 'second\n', copy])
  // The first card follows again; the second still shows the content before it when typing starts there.
  await fs.writeFile(h.file, 'third\n')
  assert.equal(await a.view.recheckOpenFile(), true)
  b.editor.value = 'second\nmine\n'; b.editor.fire('input'); await b.view.flush()
  const kept = await h.state.store.get(copy)
  assert.deepEqual([kept.text, kept.baseText, b.editor.value], ['second\nmine\n', 'second\n', 'second\nmine\n'])
  await fs.writeFile(h.file, 'fourth\n')
  assert.deepEqual([await a.view.recheckOpenFile(), await b.view.recheckOpenFile()], [false, false])
  assert.equal((await h.state.store.get(copy)).text, 'second\nmine\n')
})

for (const typed of ['before', 'after']) test(`a duplicated Board: what is typed in the second card of one copy is written too, on a copy of its own (duplicated ${typed} the first edit)`, async t => {
  const h = await followFixture(t), a = await h.show(), b = await h.show()
  const type = async (card, text) => { card.editor.value = text; card.editor.fire('input'); await card.view.flush() }
  await a.view.openFile(a.id)
  if (typed === 'before') await type(a, 'first\nboth\n')
  const copy = a.view.snapshot().draftId
  await b.view.restoreDraft({ draftId: copy })
  await type(a, 'first\nin the first card\n')
  await type(b, 'first\nin the second card\n')
  const own = b.view.snapshot().draftId, text = async id => (await h.state.store.get(id)).text
  assert.notEqual(own, copy)
  assert.deepEqual([await text(copy), await text(own), (await h.state.store.get(own)).baseText, b.view.element.querySelector('.egdesk-file-error').hidden],
    ['first\nin the first card\n', 'first\nin the second card\n', 'first\n', true])
  // Each goes on in its own, also when keys come in while the text is being written.
  b.editor.value = 'first\nin the second card, more\n'; b.editor.fire('input'); const writing = b.view.flush()
  b.editor.value += 'and more\n'; b.editor.fire('input'); await writing
  await type(a, 'first\nin the first card, more\n')
  assert.deepEqual([await text(copy), await text(own), (await h.state.store.list()).length], ['first\nin the first card, more\n', 'first\nin the second card, more\nand more\n', 2])
  assert.equal(await b.view.close(), true)
  // The next day both are there, though no file handle outlives the helper.
  h.state.store.close(); Object.assign(h.state, await h.open())
  const next = await h.show(), other = await h.show()
  await next.view.restoreDraft({ draftId: own }); await other.view.restoreDraft({ draftId: own })
  assert.equal(next.editor.value, 'first\nin the second card, more\nand more\n')
  await type(next, 'first\nnext day\n'); await type(other, 'first\nnext day in the other\n')
  assert.deepEqual([await text(own), await text(other.view.snapshot().draftId)], ['first\nnext day\n', 'first\nnext day in the other\n'])
})

for (const replaced of [false, true]) test(`the first key pressed while the copy takes a changed file is kept (${replaced ? 'new file in its place' : 'written in place'})`, async t => {
  const h = await followFixture(t)
  const service = { ...h.state.service }, { view, editor, id } = await h.show(service)
  await view.openFile(id)
  const copy = view.snapshot().draftId, create = service.createDraft
  if (replaced) { await fs.writeFile(`${h.file}.new`, 'outside\n'); await fs.rename(`${h.file}.new`, h.file) } else await fs.writeFile(h.file, 'outside\n')
  service.createDraft = async input => { const made = await create(input); editor.value = 'first\nmine\n'; editor.fire('input'); return made }
  assert.equal(await view.recheckOpenFile(), false)
  await view.flush()
  const kept = await h.state.store.get(copy)
  assert.deepEqual([kept.text, kept.baseText, kept.fileId, editor.value, view.snapshot().dirty], ['first\nmine\n', 'first\n', id, 'first\nmine\n', true])
  assert.equal((await h.state.store.list()).length, 1)
})

test('after the helper starts again a file is followed on one copy, and text typed before stays', async t => {
  const h = await followFixture(t)
  const first = await h.show()
  await first.view.openFile(first.id)
  const typed = first.view.snapshot().draftId
  first.editor.value = 'first\nmine\n'; first.editor.fire('input'); await first.view.flush()
  h.state.store.close(); Object.assign(h.state, await h.open())
  const again = await h.show()
  await again.view.openFile(again.id)
  for (let index = 0; index < 5; index++) { await fs.writeFile(h.file, `after ${index}\n`); assert.equal(await again.view.recheckOpenFile(), true) }
  assert.equal(again.editor.value, 'after 4\n')
  assert.deepEqual([(await h.state.store.list()).length, (await h.state.store.get(typed)).text], [2, 'first\nmine\n'])
  // The copy with typed text is never taken over.
  await assert.rejects(h.state.service.createDraft({ fileId: again.id, replaces: typed, expectedHead: (await h.state.store.get(typed)).head, operationId: 'x' }), { code: 'DRAFT_CONFLICT' })
})

test('the card says at once that the original of typed text changed, was deleted or renamed, and leaves the text alone', async t => {
  const h = await followFixture(t), { view, editor, id } = await h.show()
  const status = view.element.querySelector('.egdesk-file-status'), look = async () => { assert.equal(await view.recheckOpenFile(), false); return status.textContent }
  await view.openFile(id); editor.value = 'first\nmine\n'; editor.fire('input'); await view.flush()
  const copy = view.snapshot().draftId, before = status.textContent
  assert.equal(await look(), before, 'nothing is said while the original is as it was')
  await fs.utimes(h.file, new Date(), new Date()); assert.equal(await look(), before, 'nor when only its date changed')
  await fs.writeFile(h.file, 'outside\n'); assert.equal(await look(), '원본이 열 때와 다릅니다.')
  assert.doesNotMatch(status.className, /visually-hidden/)
  editor.value = 'first\nmine too\n'; editor.fire('input'); assert.match(status.textContent, /원본이 열 때와 다릅니다\.$/)
  await view.flush(); assert.match(await look(), /원본이 열 때와 다릅니다\.$/)
  await fs.writeFile(`${h.file}.new`, 'first\n'); await fs.rename(`${h.file}.new`, h.file); assert.doesNotMatch(await look(), /원본이 열 때와/, 'the original is what it was again')
  await fs.rename(h.file, `${h.file}.moved`); assert.equal(await look(), '파일을 찾을 수 없거나 열 수 없습니다.')
  await fs.writeFile(h.file, 'new one\n'); assert.equal(await look(), '원본이 열 때와 다릅니다.')
  assert.deepEqual([editor.value, view.snapshot().draftId, (await h.state.store.get(copy)).text], ['first\nmine too\n', copy, 'first\nmine too\n'])
})

test('the card says that an open file nobody typed in is gone, and follows it again when it is back', async t => {
  for (const how of ['deleted', 'renamed']) {
    const h = await followFixture(t), { view, editor, id } = await h.show(), status = view.element.querySelector('.egdesk-file-status')
    await view.openFile(id)
    if (how === 'deleted') await fs.unlink(h.file); else await fs.rename(h.file, `${h.file}.moved`)
    await view.recheckOpenFile(); assert.equal(status.textContent, '파일을 찾을 수 없거나 열 수 없습니다.', how)
    await fs.writeFile(h.file, 'back\n'); assert.equal(await view.recheckOpenFile(), true)
    assert.equal(editor.value, 'back\n'); assert.doesNotMatch(status.textContent, /찾을 수 없거나/)
    await fs.writeFile(h.file, Buffer.from([0, 1, 255])); await view.recheckOpenFile()
    assert.equal(status.textContent, '원본이 열 때와 다릅니다.', 'the text on screen is not the file any more')
  }
})

test('an original that changed under typed text is read once, not at every look', async t => {
  const h = await followFixture(t), service = { ...h.state.service }, { view, editor, id } = await h.show(service), answers = []
  await view.openFile(id); editor.value = 'mine\n'; editor.fire('input'); await view.flush()
  await fs.writeFile(h.file, 'outside\n')
  service.readFile = async input => { const read = await h.state.service.readFile(input); answers.push(read.unchanged === true); return read }
  await view.recheckOpenFile(); await view.recheckOpenFile(); await view.recheckOpenFile()
  assert.deepEqual(answers, [false, true, true])
})

test('an open file that did not change is not read again', async t => {
  const h = await followFixture(t)
  const service = { ...h.state.service }, { view, id } = await h.show(service), answers = []
  await view.openFile(id)
  service.readFile = async input => { const read = await h.state.service.readFile(input); answers.push(Object.keys(read)); return read }
  await view.recheckOpenFile(); await view.recheckOpenFile()
  assert.deepEqual(answers, [['fileId', 'unchanged'], ['fileId', 'unchanged']])
})

test('text typed in a file that is then deleted or renamed outside is still reached after another file is opened', async t => {
  for (const how of ['deleted', 'renamed', 'its folder renamed']) {
    const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
    await fs.mkdir(path.join(root, 'docs')); await fs.writeFile(path.join(root, 'docs', 'memo.md'), 'first\n'); await fs.writeFile(path.join(root, 'other.md'), 'other\n')
    const document = fakeDocument(), view = createEGDeskFileView({ document, service })
    document.body.append(view.element); t.after(() => view.close())
    const editor = view.element.querySelector('textarea'), left = view.element.querySelector('.egdesk-file-left-copy-button')
    const waitFor = async (predicate, what) => { for (let i = 0; i < 400 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(predicate(), how + ': ' + what) }
    await view.openRoot(rootHandle)
    treeItemNamed(view.element, 'docs').click(); await waitFor(() => treeItemNamed(view.element, 'memo.md'), 'listed')
    treeItemNamed(view.element, 'memo.md').click(); await waitFor(() => editor.value === 'first\n', 'opened')
    editor.value = 'first\nmine\n'; editor.fire('input')
    if (how === 'deleted') await fs.rm(path.join(root, 'docs', 'memo.md'))
    else if (how === 'renamed') await fs.rename(path.join(root, 'docs', 'memo.md'), path.join(root, 'docs', 'next.md'))
    else await fs.rename(path.join(root, 'docs'), path.join(root, 'papers'))
    view.onFileChanged({ rootId: rootHandle.rootId, relativePath: how === 'its folder renamed' ? 'docs' : 'docs/memo.md', change: 'rename' }); await view.flushFileChanges()
    treeItemNamed(view.element, 'other.md').click(); await waitFor(() => editor.value === 'other\n', 'another file')
    assert.equal(left.hidden, false, how)
    left.click(); await waitFor(() => editor.value === 'first\nmine\n', 'the typed text is back')
    treeItemNamed(view.element, 'other.md').click(); await waitFor(() => editor.value === 'other\n', 'away again')
    assert.equal(left.hidden, false, how + ': and once more')
    if (how !== 'deleted') continue
    await fs.writeFile(path.join(root, 'docs', 'memo.md'), 'first\n')
    view.onFileChanged({ rootId: rootHandle.rootId, relativePath: 'docs/memo.md', change: 'rename' }); await view.flushFileChanges()
    assert.equal(left.hidden, true, 'its row is back and leads to the text')
  }
})

test('after a restart the card still leads to text typed in a file that was not the open one', async t => {
  const h = await followFixture(t)
  await fs.writeFile(path.join(h.root, 'other.md'), 'other\n')
  const first = await h.show()
  await first.view.openFile(first.id)
  first.editor.value = 'first\nmine\n'; first.editor.fire('input'); await first.view.flush()
  const settled = async (screen, text) => { for (let i = 0; i < 400 && screen.editor.value !== text; i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(screen.editor.value, text) }
  treeItemNamed(first.view.element, 'other.md').click(); await settled(first, 'other\n')
  const record = JSON.parse(JSON.stringify(FileCardState.fileCardRecord({ rootId: 'gone-root', directoryId: 'gone-directory', name: 'files' }, first.view.snapshot())))
  assert.equal(JSON.stringify(record).includes('mine'), false, 'the text itself is not written into the Desk')
  h.state.store.close(); Object.assign(h.state, await h.open())
  const document = fakeDocument(), view = createEGDeskFileView({ document, service: h.state.service }), again = { view, editor: view.element.querySelector('textarea') }
  document.body.append(view.element); t.after(() => view.close())
  await FileCardState.restoreFileCard(view, record)
  const left = view.element.querySelector('.egdesk-file-left-copy-button')
  assert.deepEqual([again.editor.value, left.hidden, left.title], ['other\n', false, 'server.log'])
  assert.equal(left.textContent, 'server.log · 보관 사본 · 원본 재연결 필요', 'the button says which file it leads to')
  left.click(); await settled(again, 'first\nmine\n')
  // The folder connected again and the same file chosen: the text is taken back.
  await view.openRoot(await h.state.service.registerRoot(h.root))
  treeItemNamed(view.element, 'server.log').click(); await settled(again, 'first\nmine\n')
  assert.equal(view.snapshot().sourceConnection, 'connected')
})

test('a file just under 8 MiB: typing past the limit is refused in Korean and everything on screen is kept', async t => {
  const h = await followFixture(t, 'a'.repeat(8 * 1024 * 1024 - 8))
  const { view, editor, id } = await h.show(), error = view.element.querySelector('.egdesk-file-error')
  await view.openFile(id)
  const type = text => { editor.value += text; editor.fire('input') }
  type('한글'); assert.equal(editor.value.endsWith('a한글'), true)
  type('끝'); assert.equal(editor.value.endsWith('a한글'), true, 'three bytes too many')
  for (let i = 0; i < 400 && !error.textContent; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(error.textContent, '파일이 허용된 크기를 넘습니다.')
  await new Promise(resolve => setTimeout(resolve, 350))
  assert.equal(error.textContent, '파일이 허용된 크기를 넘습니다.', 'and it can be read')
  const { draftId, bufferRevision } = view.snapshot()
  assert.equal((await h.state.service.readDraft({ draftId })).text, editor.value, 'the copy holds what the screen shows')
  assert.ok(bufferRevision > 0)
  const { head } = await h.state.service.readDraft({ draftId })
  await assert.rejects(h.state.service.updateDraft({ draftId, expectedHead: head, text: 'a'.repeat(8 * 1024 * 1024 + 1), operationId: 'over' }), { code: 'FILE_TOO_LARGE' })
  assert.equal(await view.close(), true)
})

async function goneCopiesFixture(t, names) {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  for (const name of [...names, 'other.md', 'third.md']) await fs.writeFile(path.join(root, name), `${name}\n`)
  const document = fakeDocument(), view = createEGDeskFileView({ document, service })
  document.body.append(view.element); t.after(() => view.close())
  const editor = view.element.querySelector('textarea'), left = view.element.querySelector('.egdesk-file-left-copy-button')
  const shows = async text => { for (let i = 0; i < 400 && editor.value !== text; i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(editor.value, text) }
  const choose = async name => { treeItemNamed(view.element, name).click(); await shows(`${name}\n`) }
  await view.openRoot(rootHandle)
  for (const name of names) { await choose(name); editor.value = `typed in ${name}`; editor.fire('input'); await view.flush() }
  for (const name of names) { await fs.rm(path.join(root, name)); view.onFileChanged({ rootId: rootHandle.rootId, relativePath: name, change: 'rename' }) }
  await view.flushFileChanges()
  return { root, service, view, editor, left, shows, choose }
}

test('with three typed copies no row leads to, pressing the button reaches every one of them', async t => {
  const names = ['a.md', 'b.md', 'c.md'], h = await goneCopiesFixture(t, names), seen = []
  await h.choose('other.md')
  for (const _ of names) {
    assert.equal(h.left.hidden, false)
    assert.ok(h.left.textContent.startsWith(`${h.left.title} · `), 'the name changes with the copy')
    const text = `typed in ${h.left.title}`
    h.left.click(); await h.shows(text); seen.push(text)
  }
  assert.deepEqual(seen.sort(), names.map(name => `typed in ${name}`))
})

for (const onScreen of [false, true]) test(`a copy no row leads to is still offered after it was opened by the button and another file was chosen${onScreen ? ' (on screen when the folder was connected anew)' : ''}`, async t => {
  const h = await goneCopiesFixture(t, ['a.md'])
  if (!onScreen) await h.choose('third.md')
  // The folder is connected anew: the copy is now one from before this connection.
  await h.view.openRoot(await h.service.registerRoot(h.root))
  await h.choose('other.md'); assert.equal(h.left.hidden, false)
  h.left.click(); await h.shows('typed in a.md')
  for (const name of ['third.md', 'other.md']) { await h.choose(name); assert.equal(h.left.hidden, false, name) }
  h.left.click(); await h.shows('typed in a.md')
})

test('an opened folder with nothing in it says so, and the line goes and comes with its files', async t => {
  const { root, rootHandle, service } = await fixture(t, { gitReview: {} })
  await fs.mkdir(path.join(root, 'bare'))
  let listings = 0
  const document = fakeDocument(), view = createEGDeskFileView({ document, service: { ...service, listDirectory: input => { listings++; return service.listDirectory(input) } } })
  document.body.append(view.element); t.after(() => view.close())
  await view.openRoot(rootHandle)
  const folder = treeItemNamed(view.element, 'bare'), group = () => folder.querySelector('[role="group"]')
  const lines = () => [...group().children].map(node => node.dataset.name || node.textContent)
  folder.click(); for (let i = 0; i < 400 && !(group()?.children.length); i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(lines(), ['표시할 항목이 없습니다.'])
  assert.equal(group().querySelectorAll('[role="treeitem"]').length, 0, 'it is not a row to open')
  const [line] = group().children, before = listings
  await view.recheckFolders()
  assert.equal(listings, before + 2, 'an unchanged empty folder is not listed a second time')
  assert.equal(group().children[0], line)
  const changed = async change => { view.onFileChanged({ rootId: rootHandle.rootId, relativePath: 'bare/new.md', change }); await view.flushFileChanges() }
  await fs.writeFile(path.join(root, 'bare', 'new.md'), 'new\n'); await changed('rename')
  assert.deepEqual(lines(), ['new.md'])
  await fs.rm(path.join(root, 'bare', 'new.md')); await changed('rename')
  assert.deepEqual(lines(), ['표시할 항목이 없습니다.'])
})

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const pngOf = (width, height) => { const bytes = Buffer.from(PNG_1X1); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20); return bytes }
const imageHeaders = {
  gif: Buffer.concat([Buffer.from('GIF89a'), Buffer.from([3, 0, 2, 0, 0xf0, 0, 0]), Buffer.alloc(20, 0xff)]),
  jpeg: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 11, 8, 0, 40, 0, 60, 1, 1, 0x11, 0]), Buffer.alloc(20)]),
  webpLossy: Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 \0\0\0\0\0\0\0', 'latin1'), Buffer.from([0x9d, 1, 0x2a, 7, 0, 5, 0]), Buffer.alloc(8)]),
  webpLossless: Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8L\0\0\0\0', 'latin1'), Buffer.from([0x2f, 0x63, 0x40, 0x0c, 0]), Buffer.alloc(8)]),
  webpExtended: Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8X\0\0\0\0\0\0\0\0', 'latin1'), Buffer.from([9, 0, 0, 4, 0, 0]), Buffer.alloc(8)]),
}

test('a picture is known by its bytes, with its size from the header', () => {
  const look = bytes => { const found = fileImageInfo(bytes.toString('base64')); return found && [found.type, found.width, found.height, found.tooLarge] }
  assert.deepEqual(look(PNG_1X1), ['image/png', 1, 1, false])
  assert.deepEqual(look(imageHeaders.gif), ['image/gif', 3, 2, false])
  assert.deepEqual(look(imageHeaders.jpeg), ['image/jpeg', 60, 40, false])
  assert.deepEqual(look(imageHeaders.webpLossy), ['image/webp', 7, 5, false])
  assert.deepEqual(look(imageHeaders.webpLossless), ['image/webp', 100, 50, false])
  assert.deepEqual(look(imageHeaders.webpExtended), ['image/webp', 10, 5, false])
  assert.deepEqual(look(pngOf(60_000, 60_000)), ['image/png', 60_000, 60_000, true])
  assert.equal(look(pngOf(0, 5)), null)
  for (const bytes of [Buffer.alloc(64), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'), Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(60)])]) assert.equal(look(bytes), null)
  assert.equal(fileImageInfo(undefined), null)
})

test('a picture that states a smaller size than it has is read at its largest', () => {
  const look = (...parts) => { const found = fileImageInfo(Buffer.concat(parts.map(part => Buffer.from(part))).toString('base64')); return found && [found.width, found.height, found.broken, found.tooLarge] }
  const size = (width, height) => [0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]
  const scan = [0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 5, 0xff, 0, 7, 0xff, 0xd3, 9], start = [0xff, 0xd8], end = [0xff, 0xd9]
  assert.deepEqual(look(start, size(100, 100), size(20_000, 20_000), scan, end), [20_000, 20_000, false, true])
  assert.deepEqual(look(start, size(100, 100), scan, size(300, 50), scan, end), [300, 100, false, false], 'one behind the drawn part counts too')
  // A marker that stands alone has no length after it: read as one, it led past the real size to a false one inside a comment.
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0xff, 0xff]), Buffer.alloc(0xfffd)]); Buffer.from(size(100, 100)).copy(comment, 0xfffe - 4)
  assert.deepEqual(look([...start, 0xff, 0xd0], comment, size(20_000, 20_000), scan, end), [20_000, 20_000, false, true])
  // The small preview inside a photo's own information is not the photo, whichever of the two is larger.
  const preview = (width, height) => { const inside = [...start, ...size(width, height), ...scan, ...end]; return [0xff, 0xe1, 0, inside.length + 8, ...Buffer.from('Exif\0\0'), ...inside] }
  for (const [width, height] of [[160, 120], [30_000, 30_000]]) assert.deepEqual(look(start, preview(width, height), size(400, 300), scan, end), [400, 300, false, false])
  assert.deepEqual(look(start, size(400, 300), scan), [400, 300, true, false])
  const gif = (...frame) => [...Buffer.from('GIF89a'), 1, 0, 1, 0, 0x80, 0, 0, ...Buffer.alloc(6), 0x21, 0xf9, 4, 0, 5, 0, 0, 0, 0x2c, 0, 0, 0, 0, ...frame, 0, 2, 0, 0x3b]
  assert.deepEqual(look(gif(0x2c, 1, 0x2c, 1)), [300, 300, false, false]); assert.deepEqual(look(gif(1, 0, 1, 0)), [1, 1, false, false])
  assert.deepEqual(look(gif(0x60, 0xea, 0x60, 0xea)), [60_000, 60_000, false, true])
})

test('a picture says when it was cut short and when it moves', () => {
  const look = bytes => { const found = fileImageInfo(bytes.toString('base64')); return [found.broken, found.moving] }
  const png = (...chunks) => Buffer.concat([PNG_1X1.subarray(0, 33), ...chunks.map(kind => Buffer.concat([Buffer.alloc(4), Buffer.from(kind), Buffer.alloc(4)]))])
  assert.deepEqual(look(PNG_1X1), [false, false]); assert.deepEqual(look(PNG_1X1.subarray(0, 50)), [true, false])
  assert.deepEqual(look(png('acTL', 'IDAT', 'IEND')), [false, true])
  assert.deepEqual(look(imageHeaders.jpeg), [true, false]); assert.deepEqual(look(Buffer.concat([imageHeaders.jpeg, Buffer.from([0xff, 0xd9])])), [false, false])
  const frame = Buffer.from([0, 0x21, 0xf9, 4, 0, 5, 0, 0, 0, 0x2c]), gif = imageHeaders.gif
  assert.deepEqual(look(gif), [true, false]); assert.deepEqual(look(Buffer.concat([gif, frame, Buffer.from(';')])), [false, false])
  assert.deepEqual(look(Buffer.concat([gif, frame, Buffer.alloc(8, 7), frame, Buffer.from(';')])), [false, true])
  const webp = Buffer.from(imageHeaders.webpExtended); webp[20] = 2; assert.deepEqual(look(webp), [false, true])
  webp.writeUInt32LE(9999, 4); assert.deepEqual(look(webp), [true, true])
})

test('a picture file is drawn in the card through the separate process, and other files say what they said', async t => {
  const h = await followFixture(t), { view, document } = await h.show(), service = h.state.service, viewer = view.element.querySelector('.egdesk-file-viewer')
  const rootHandle = await service.registerRoot(h.root), made = []
  const createElement = document.createElement; document.createElement = tag => { const node = createElement.call(document, tag); if (tag === 'img') made.push(node); return node }
  const open = async (name, bytes) => { made.length = 0; await fs.writeFile(path.join(h.root, name), bytes); await view.openFile(await fileId(service, rootHandle.directoryId, name)); return made[0] || null }
  const settle = async (img, type = 'load', [naturalWidth, naturalHeight] = [1, 1]) => { Object.assign(img, { naturalWidth, naturalHeight }); img.fire(type); await new Promise(resolve => setImmediate(resolve)); return viewer.querySelector('img') }
  // The bytes never go to the app's own decoder: no data: or blob: address stands in the src by itself.
  const address = img => { const url = new URL(img.getAttribute('src')); assert.equal(url.protocol, 'moz-remote-image:'); assert.match(url.searchParams.get('url'), /^blob:/); return [url.searchParams.get('width'), url.searchParams.get('height'), url.searchParams.get('stretch')] }
  await view.openRoot(rootHandle)
  // The name does not matter, only what is inside.
  for (const name of ['photo.png', 'photo.txt']) {
    const picture = await settle(await open(name, PNG_1X1))
    assert.deepEqual(address(picture), ['1', '1', 'false'], 'the largest it may be is always said')
    assert.equal(picture.getAttribute('width') ?? null, null, 'a turned photo keeps its own shape')
    assert.equal(picture.getAttribute('alt'), name); assert.equal(viewer.hidden, false); assert.equal(view.snapshot().draftId ?? null, null)
  }
  // It follows its file like a text does.
  made.length = 0; await fs.writeFile(path.join(h.root, 'photo.txt'), Buffer.concat([imageHeaders.gif, Buffer.from(';')])); assert.equal(await view.recheckOpenFile(), true)
  const before = viewer.querySelector('img'), followed = await settle(made[0], 'load', [3, 2]); assert.notEqual(followed, before); assert.deepEqual(address(followed), ['3', '3', 'false'])
  // A large picture comes shrunk. In its own size it is asked for only after that, and again when its file changes.
  const small = await open('wide.png', pngOf(9000, 100))
  assert.deepEqual(address(small), ['3000', '3000', 'false']); assert.equal(await settle(small, 'load', [3000, 34]), small)
  const box = () => ({ left: 0, top: 0, width: 300, height: 4 }); viewer.getBoundingClientRect = box
  Object.assign(small, { offsetWidth: 300, offsetHeight: 4, getBoundingClientRect: box })
  viewer.fire('dblclick', { target: small, clientX: 0, clientY: 0 }); await settle(made[1], 'load', [3000, 34]); assert.deepEqual(address(made[2]), ['9000', '100', 'false'])
  assert.equal(await settle(made[2], 'load', [9000, 100]), made[2]); assert.equal(viewer.dataset.picture, 'full')
  made.length = 0; await fs.writeFile(path.join(h.root, 'wide.png'), pngOf(100, 8000)); assert.equal(await view.recheckOpenFile(), true)
  await settle(made[0], 'load', [3000, 38]); assert.deepEqual(address(made[1]), ['8000', '100', 'false'], 'a turned photo is asked for the way it is shown')
  assert.equal(await settle(made[1], 'load', [8000, 100]), made[1])
  // What comes back is not the picture the file spoke of.
  for (const size of [[40, 40], [40, 31], [2, 1]]) { assert.equal(await settle(await open('false.png', pngOf(40, 20)), 'load', size), null); assert.equal(viewer.textContent, '파일이 깨져 있어 그림을 볼 수 없습니다.') }
  assert.ok(await settle(await open('turned.png', pngOf(40, 20)), 'load', [20, 40]))
  // Another file is chosen before the picture arrives: the late one does not take its place.
  const late = await open('late.png', PNG_1X1)
  assert.equal(await open('data.png', Buffer.from([0, 1, 2, 255, ...Buffer.alloc(60)])), null); assert.equal(viewer.textContent, '이 형식은 편집할 수 없습니다.')
  assert.equal(await settle(late), null); assert.equal(viewer.textContent, '이 형식은 편집할 수 없습니다.')
  assert.equal(await open('huge.png', pngOf(60_000, 60_000)), null); assert.equal(viewer.textContent, '그림이 너무 커서 열지 않습니다. 가로 60000, 세로 60000픽셀입니다.')
  assert.equal(await settle(await open('broken.png', pngOf(4, 4)), 'error'), null); assert.equal(viewer.textContent, '파일이 깨져 있어 그림을 볼 수 없습니다.')
  // SVG stays text: it can hold scripts and links.
  assert.equal(await open('drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'), null); assert.equal(typeof view.snapshot().draftId, 'string')
})
