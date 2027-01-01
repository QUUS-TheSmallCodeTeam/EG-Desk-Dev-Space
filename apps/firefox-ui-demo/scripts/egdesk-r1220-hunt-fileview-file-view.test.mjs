import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createEGDeskFileView,
  createEGDeskNativeFilePickers,
} from '../overlay/resources/EGDeskFileView.sys.mjs'

function matches(node, sel) {
  if (!node || !sel) return false
  const mAttr = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)
  if (mAttr) {
    let val = node.getAttribute?.(mAttr[1])
    if (val === null && mAttr[1].startsWith('data-')) {
      const key = mAttr[1].slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
      if (node.dataset && Object.hasOwn(node.dataset, key)) val = String(node.dataset[key])
    }
    return mAttr[2] === undefined ? val !== null : val === mAttr[2]
  }
  if (sel.startsWith('.')) return sel.slice(1).split('.').every(c => node.classList?.contains(c))
  const tagAttr = sel.match(/^([a-z0-9]+)\[([^=\]]+)="([^"]*)"\]$/i)
  if (tagAttr) return node.tagName === tagAttr[1].toUpperCase() && node.getAttribute(tagAttr[2]) === tagAttr[3]
  return node.tagName === sel.toUpperCase()
}

function makeFakeNode(tag, doc) {
  const attrs = new Map()
  const listeners = new Map()
  const children = []
  const classSet = new Set()
  const style = {}
  const dataset = {}
  let text = ''
  const node = {
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    nodeType: 1,
    ownerDocument: doc,
    parentNode: null,
    get parentElement() { return this.parentNode },
    children,
    childNodes: children,
    style,
    dataset,
    hidden: false,
    disabled: false,
    tabIndex: 0,
    type: '',
    value: '',
    scrollTop: 0,
    get isConnected() {
      let cur = node
      while (cur.parentNode) cur = cur.parentNode
      return cur === doc.root || cur.tagName === 'SECTION'
    },
    get className() { return [...classSet].join(' ') },
    set className(v) {
      classSet.clear()
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c)
    },
    classList: {
      add: (...cs) => cs.forEach(c => classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
      contains: c => classSet.has(c),
      toggle: (c, f) => {
        const on = f === undefined ? !classSet.has(c) : Boolean(f)
        if (on) classSet.add(c)
        else classSet.delete(c)
        return on
      },
    },
    get textContent() { return text + children.map(c => c.textContent || '').join('') },
    set textContent(v) { text = String(v ?? ''); children.length = 0 },
    setAttribute(k, v) {
      const s = String(v)
      attrs.set(k, s)
      if (k === 'id') node.id = s
      if (k === 'class') node.className = s
      if (k === 'tabindex') node.tabIndex = Number(s)
      if (k.startsWith('data-')) {
        dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = s
      }
    },
    getAttribute: k => attrs.has(k) ? attrs.get(k) : null,
    removeAttribute(k) {
      attrs.delete(k)
      if (k.startsWith('data-')) {
        delete dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())]
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    dispatchEvent(ev) {
      ev.target = ev.target || node
      for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev)
      return !ev.defaultPrevented
    },
    click() {
      this.dispatchEvent({
        type: 'click',
        target: node,
        stopPropagation() {},
        preventDefault() { this.defaultPrevented = true },
      })
    },
    focus() { doc.activeElement = node },
    append(...nodes) {
      for (const n of nodes) {
        if (n.parentNode) n.parentNode.removeChild(n)
        n.parentNode = node
        children.push(n)
      }
    },
    appendChild(n) { this.append(n); return n },
    removeChild(n) {
      const i = children.indexOf(n)
      if (i >= 0) { children.splice(i, 1); n.parentNode = null }
      return n
    },
    remove() { if (node.parentNode) node.parentNode.removeChild(node) },
    replaceChildren(...nodes) {
      for (const c of children) c.parentNode = null
      children.length = 0
      this.append(...nodes)
    },
    contains(other) {
      let cur = other
      while (cur) { if (cur === node) return true; cur = cur.parentNode }
      return false
    },
    closest(sel) {
      let cur = node
      while (cur) { if (matches(cur, sel)) return cur; cur = cur.parentNode }
      return null
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null },
    querySelectorAll(sel) {
      const out = []
      const parts = sel.split(',').map(s => s.trim())
      const walk = n => {
        for (const c of n.children || []) {
          if (parts.some(p => matches(c, p))) out.push(c)
          walk(c)
        }
      }
      walk(node)
      return out
    },
  }
  return node
}

function makeFakeDoc() {
  const doc = {
    activeElement: null,
    defaultView: globalThis,
    createElement: tag => makeFakeNode(tag, doc),
    createElementNS: (_ns, tag) => makeFakeNode(tag, doc),
    getElementById: () => null,
  }
  return doc
}

function baseService() {
  return {
    listDirectory: async () => ({ entries: [], nextCursor: null }),
    search: async () => ({ matches: [], truncated: false }),
    readFile: async ({ fileId }) => ({ fileId, name: `${fileId}.txt`, kind: 'text', text: 'hello', size: 5, sha256: 'abc', diskRevision: 'r1' }),
    createDraft: async ({ fileId }) => ({ id: `d-${fileId}`, fileId, rootId: 'root1', head: 1, text: 'hello', baseText: 'hello', bufferRevision: 1, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true }),
    readDraft: async ({ draftId }) => ({ id: draftId, fileId: draftId.slice(2), rootId: 'root1', head: 1, text: 'hello', baseText: 'hello', bufferRevision: 1, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true }),
    updateDraft: async ({ draftId, expectedHead, text }) => ({ id: draftId, fileId: draftId.slice(2), rootId: 'root1', head: expectedHead + 1, text, baseText: 'hello', bufferRevision: expectedHead + 1, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true }),
    saveDraft: async ({ draftId, expectedHead }) => ({ draft: { id: draftId, fileId: draftId.slice(2), rootId: 'root1', head: expectedHead, text: 'hello', baseText: 'hello', bufferRevision: expectedHead, savedRevision: expectedHead, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true } }),
    saveAs: async () => ({ resourceId: 'new-file', targetName: 'copy.txt' }),
    diffDraft: async () => ({ hunks: [] }),
  }
}

const nextTurn = (ms = 10) => new Promise(r => setTimeout(r, ms))

// Until 12/30 an open syllable was held back here. The last one of Korean is always open, so whole sentences were never written.
test('FV1: words typed while the copy is being saved are written once that is done, a syllable still open included', async () => {
  let resolveSave
  const sentUpdates = []
  const svc = baseService()
  svc.saveDraft = () => new Promise(r => { resolveSave = r })
  svc.updateDraft = async args => {
    sentUpdates.push(args.text)
    return { id: args.draftId, fileId: 'f1', rootId: 'root1', head: args.expectedHead + 1, text: args.text, baseText: 'hello', bufferRevision: args.expectedHead + 1, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  await view.openFile('f1')
  const editor = view.element.querySelector('.egdesk-file-editor')
  editor.value = 'edited'
  await view.flush()
  sentUpdates.length = 0
  view.element.querySelector('.egdesk-file-save-button').click()
  await Promise.resolve()
  const flushPromise = view.flush()
  editor.dispatchEvent({ type: 'compositionstart' })
  editor.value = 'helloㅎ'
  resolveSave({ draft: { id: 'd-f1', fileId: 'f1', rootId: 'root1', head: 1, text: 'hello', baseText: 'hello', bufferRevision: 1, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true } })
  assert.deepEqual(sentUpdates, [])
  await flushPromise
  assert.deepEqual(sentUpdates, ['helloㅎ'])
})

test('FV2: stale reconnectSource does not overwrite draftsByFile after switching files', async () => {
  let resolveReconnect
  const svc = baseService()
  svc.reconnectDraft = () => new Promise(r => { resolveReconnect = r })
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  await view.openFile('f1')
  await view.openFile('f2')
  await view.openFile('f1')
  const reconP = view.reconnectSource('f2')
  await Promise.resolve()
  await view.openFile('f2')
  resolveReconnect({
    draft: { id: 'd-f1', fileId: 'f2', rootId: 'root1', head: 9, text: 'stale-f1-draft', baseText: 'hello', bufferRevision: 9, savedRevision: 9, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true },
    source: { name: 'f2.txt', size: 5, sha256: 'abc', diskRevision: 'r1' },
  })
  await reconP
  await view.openFile('f3')
  await view.openFile('f2')
  assert.equal(view.snapshot().draftId, 'd-f2')
})

test('FV3: reconcileFolder breaks out of loop when nextCursor does not advance or entries are empty', async () => {
  let calls = 0
  const svc = baseService()
  svc.listDirectory = async ({ cursor }) => {
    calls++
    if (calls > 10) return { entries: [], nextCursor: null }
    if (calls === 1) {
      return {
        entries: Array.from({ length: 100 }, (_, i) => ({ id: `id-${i}`, name: `f${i}.txt`, kind: 'file' })),
        nextCursor: 100,
      }
    }
    return { entries: [], nextCursor: cursor }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null, fileChangeDelayMs: 1 })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  view.onFileChanged({ rootId: 'root1', relativePath: 'f0.txt', change: 'change' })
  await view.flushFileChanges()
  assert.equal(calls, 2)
})

test('FV4: saveAs does not apply latestText or clobber status when openFile returns early', async () => {
  let resolveSaveAs
  const svc = baseService()
  svc.saveAs = () => new Promise(r => { resolveSaveAs = r })
  const view = createEGDeskFileView({
    document: makeFakeDoc(),
    service: svc,
    chooseSaveAs: async () => ({ directoryId: 'dir1', fileName: 'copy.txt' }),
    loadCodeEditor: async () => null,
  })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  await view.openFile('f1')
  const editor = view.element.querySelector('.egdesk-file-editor')
  view.element.querySelector('.egdesk-file-save-as-button').click()
  await nextTurn()
  editor.value = 'hello-edited'
  editor.dispatchEvent({ type: 'compositionstart' })
  resolveSaveAs({ resourceId: 'new-file', targetName: 'copy.txt' })
  await nextTurn(20)
  assert.equal(view.snapshot().fileId, 'f1')
  assert.notEqual(view.element.querySelector('.egdesk-file-status').textContent, '새 파일 copy.txt 저장됨 · 새 변경 있음')
})

test('FV5: showScriptSettings double-clicking remove button does not delete another row', async () => {
  let savedScripts = null
  const svc = baseService()
  svc.setProjectScripts = async ({ projectId, scripts }) => { savedScripts = scripts; return { projectId, scripts } }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null })
  await view.openProject({
    projectId: 'p1', status: 'connected', rootId: 'root1', directoryId: 'dir1', title: 'Proj',
    scripts: [
      { id: 's1', name: 'First', command: 'echo 1' },
      { id: 's2', name: 'Second', command: 'echo 2' },
    ],
  })
  view.element.querySelector('.egdesk-file-script-settings-button').click()
  const removeBtns = view.element.querySelectorAll('.egdesk-file-script-remove')
  removeBtns[0].click()
  removeBtns[0].click()
  view.element.querySelector('.egdesk-file-script-save').click()
  await nextTurn()
  assert.equal(savedScripts.length, 1)
  assert.equal(savedScripts[0].id, 's2')
})

test('FV7: prepareProjectFolder validates picked string before calling completePicker', async () => {
  let sentComplete = null
  const svc = {
    openPickerChannel: async () => ({ token: 't1', expiresAt: Date.now() + 60000 }),
    beginPicker: async () => ({ requestId: 'req1', expiresAt: Date.now() + 60000 }),
    completePicker: async body => { sentComplete = body; return { selectionId: 'sel1', expiresAt: Date.now() + 60000 } },
    attachProject: async () => ({ projectId: 'p1' }),
  }
  const pickers = createEGDeskNativeFilePickers({ service: svc, pickDirectory: async () => ({ bad: true }) })
  await assert.rejects(() => pickers.prepareProjectFolder({ roomId: 'room1' }))
  assert.deepEqual(sentComplete, { requestId: 'req1', cancelled: true })
})

test('FV8: detached moreRow does not retry with stale cursor and append duplicates after reconcileFolder', async () => {
  let resolvePage2
  const svc = baseService()
  svc.listDirectory = async ({ directoryId, cursor }) => {
    if (directoryId === 'dir1' && cursor === 0) return { entries: [{ id: 'sub1', name: 'sub', kind: 'directory' }], nextCursor: null }
    if (directoryId === 'sub1' && cursor === 0) return { entries: [{ id: 'a1', name: 'a.txt', kind: 'file' }], nextCursor: 1 }
    if (directoryId === 'sub1' && cursor === 1) return new Promise(r => { resolvePage2 = r })
    return { entries: [], nextCursor: null }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null, fileChangeDelayMs: 1 })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  const subItem = view.element.querySelector('.egdesk-file-directory')
  subItem.click()
  await nextTurn()
  subItem.querySelector('.egdesk-file-tree-more').click()
  await nextTurn(5)
  svc.listDirectory = async ({ directoryId, cursor }) => {
    if (directoryId === 'dir1' && cursor === 0) return { entries: [{ id: 'sub2', name: 'sub', kind: 'directory' }], nextCursor: null }
    if (directoryId === 'sub2' && cursor === 0) return { entries: [{ id: 'a2', name: 'a.txt', kind: 'file' }, { id: 'b2', name: 'b.txt', kind: 'file' }], nextCursor: null }
    if (directoryId === 'sub2' && cursor === 1) return { entries: [{ id: 'b2', name: 'b.txt', kind: 'file' }], nextCursor: null }
    return { entries: [], nextCursor: null }
  }
  view.onFileChanged({ rootId: 'root1', relativePath: 'sub', change: 'rename' })
  await view.flushFileChanges()
  resolvePage2({ entries: [{ id: 'b1', name: 'b.txt', kind: 'file' }], nextCursor: null })
  await nextTurn(20)
  assert.deepEqual(
    subItem.querySelectorAll('.egdesk-file-file').map(n => n.dataset.name),
    ['a.txt', 'b.txt'],
  )
})

test('FV10: reconcileFolder keeps existing child.directoryId when directory entry omits id', async () => {
  let listCalls = 0
  const svc = baseService()
  svc.listDirectory = async ({ directoryId }) => {
    listCalls++
    if (listCalls === 1) return { entries: [{ id: 'sub1', name: 'sub', kind: 'directory' }], nextCursor: null }
    if (listCalls === 2) return { entries: [{ id: 'a1', name: 'a.txt', kind: 'file' }], nextCursor: null }
    if (directoryId === 'dir1') return { entries: [{ name: 'sub', kind: 'directory' }], nextCursor: null }
    return { entries: [{ id: 'a2', name: 'a.txt', kind: 'file' }], nextCursor: null }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null, fileChangeDelayMs: 1 })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  view.element.querySelector('.egdesk-file-directory').click()
  await nextTurn()
  const seenIds = []
  svc.listDirectory = async ({ directoryId }) => {
    seenIds.push(directoryId)
    if (directoryId === 'dir1') return { entries: [{ name: 'sub', kind: 'directory' }], nextCursor: null }
    return { entries: [{ id: 'a2', name: 'a.txt', kind: 'file' }], nextCursor: null }
  }
  view.onFileChanged({ rootId: 'root1', relativePath: 'sub', change: 'rename' })
  await view.flushFileChanges()
  assert.deepEqual(seenIds, ['dir1', 'sub1'])
})

test('FV11: legacyCheck prevents concurrent double execution', async () => {
  let active = 0
  let maxActive = 0
  const svc = baseService()
  const view = createEGDeskFileView({
    document: makeFakeDoc(),
    service: svc,
    loadCodeEditor: async () => null,
    runCheck: async () => {
      active++
      maxActive = Math.max(maxActive, active)
      await nextTurn(20)
      active--
      return { summary: 'ok' }
    },
  })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  await view.openFile('f1')
  await Promise.all([view.check(), view.check()])
  assert.equal(maxActive, 1)
})

test('FV12: openPickerChannel refreshes channel when expiresAt is missing or non-finite', async () => {
  let openCalls = 0
  const svc = {
    openPickerChannel: async () => { openCalls++; return { token: `t${openCalls}`, expiresAt: NaN } },
    beginPicker: async () => ({ requestId: 'r1', expiresAt: Date.now() + 60000 }),
    completePicker: async () => ({ selectionId: 's1', expiresAt: Date.now() + 60000 }),
    registerRoot: async () => ({ rootId: 'root1' }),
  }
  const pickers = createEGDeskNativeFilePickers({ service: svc, pickDirectory: async () => '/tmp/a' })
  await pickers.chooseRoot()
  await pickers.chooseRoot()
  assert.equal(openCalls, 2)
})

test('FV8a: root moreRow does not append duplicates when reconcileFolder finishes during first page-2 fetch', async () => {
  let resolvePage2
  const svc = baseService()
  svc.listDirectory = async ({ directoryId, cursor }) => {
    if (directoryId === 'dir1' && cursor === 0) return { entries: [{ id: 'a1', name: 'a.txt', kind: 'file' }], nextCursor: 1 }
    if (directoryId === 'dir1' && cursor === 1) return new Promise(r => { resolvePage2 = r })
    return { entries: [], nextCursor: null }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null, fileChangeDelayMs: 1 })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  view.element.querySelector('.egdesk-file-tree-more').click()
  await nextTurn(5)
  svc.listDirectory = async ({ directoryId, cursor }) => {
    if (directoryId === 'dir1' && cursor === 0) {
      return { entries: [{ id: 'a2', name: 'a.txt', kind: 'file' }, { id: 'b2', name: 'b.txt', kind: 'file' }], nextCursor: null }
    }
    return { entries: [], nextCursor: null }
  }
  view.onFileChanged({ rootId: 'root1', relativePath: 'b.txt', change: 'change' })
  await view.flushFileChanges()
  resolvePage2({ entries: [{ id: 'b1', name: 'b.txt', kind: 'file' }], nextCursor: null })
  await nextTurn(20)
  assert.deepEqual(
    view.element.querySelectorAll('.egdesk-file-file').map(n => n.dataset.name),
    ['a.txt', 'b.txt'],
  )
})

test('FV8b: subfolder moreRow does not append duplicates when reconcileFolder finishes during second retry fetch', async () => {
  let resolveRetryPage2
  let sub1Attempt = 0
  const svc = baseService()
  svc.listDirectory = async ({ directoryId, cursor }) => {
    if (directoryId === 'dir1' && cursor === 0) return { entries: [{ id: 'sub1', name: 'sub', kind: 'directory' }], nextCursor: null }
    if (directoryId === 'sub1' && cursor === 0) return { entries: [{ id: 'a1', name: 'a.txt', kind: 'file' }], nextCursor: 1 }
    if (directoryId === 'sub1' && cursor === 1) {
      sub1Attempt++
      return new Promise(r => {
        setTimeout(() => r({ entries: [{ id: 'b1', name: 'b.txt', kind: 'file' }], nextCursor: null }), 15)
      })
    }
    return { entries: [], nextCursor: null }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null, fileChangeDelayMs: 1 })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  const subItem = view.element.querySelector('.egdesk-file-directory')
  subItem.click()
  await nextTurn()
  subItem.querySelector('.egdesk-file-tree-more').click()
  await nextTurn(2)
  // Reconcile ONLY the parent so sub's handle is reissued to sub2 while holder stays live.
  svc.listDirectory = async ({ directoryId, cursor }) => {
    if (directoryId === 'dir1' && cursor === 0) return { entries: [{ id: 'sub2', name: 'sub', kind: 'directory' }], nextCursor: null }
    if (directoryId === 'sub2' && cursor === 1) return new Promise(r => { resolveRetryPage2 = r })
    if (directoryId === 'sub2' && cursor === 0) {
      return { entries: [{ id: 'a2', name: 'a.txt', kind: 'file' }, { id: 'b2', name: 'b.txt', kind: 'file' }], nextCursor: null }
    }
    return { entries: [], nextCursor: null }
  }
  view.onFileChanged({ rootId: 'root1', relativePath: 'sub', change: 'change' })
  await view.flushFileChanges()
  // Wait for first sub1 fetch to resolve as stale and trigger the 2nd retry fetch on sub2.
  await nextTurn(30)
  assert.equal(sub1Attempt, 1)
  assert.equal(typeof resolveRetryPage2, 'function')
  // Now reconcile sub itself while the 2nd retry fetch (sub2, cursor=1) is in flight.
  view.onFileChanged({ rootId: 'root1', relativePath: 'sub/b.txt', change: 'change' })
  await view.flushFileChanges()
  resolveRetryPage2({ entries: [{ id: 'b2-dup', name: 'b.txt', kind: 'file' }], nextCursor: null })
  await nextTurn(20)
  assert.deepEqual(
    subItem.querySelectorAll('.egdesk-file-file').map(n => n.dataset.name),
    ['a.txt', 'b.txt'],
  )
})

test('FV4c: saveAs does not overwrite status after view is destroyed during post-openFile flush', async () => {
  let resolvePostFlush
  const svc = baseService()
  svc.updateDraft = args => {
    if (args.draftId === 'd-new-file') return new Promise(r => { resolvePostFlush = r })
    return Promise.resolve({ id: args.draftId, fileId: 'f1', rootId: 'root1', head: args.expectedHead + 1, text: args.text, baseText: 'hello', bufferRevision: args.expectedHead + 1, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true })
  }
  const view = createEGDeskFileView({
    document: makeFakeDoc(),
    service: svc,
    chooseSaveAs: async () => ({ directoryId: 'dir1', fileName: 'copy.txt' }),
    loadCodeEditor: async () => null,
  })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  await view.openFile('f1')
  const editor = view.element.querySelector('.egdesk-file-editor')
  let resolveSaveAs
  svc.saveAs = () => new Promise(r => { resolveSaveAs = r })
  view.element.querySelector('.egdesk-file-save-as-button').click()
  await nextTurn(5)
  editor.value = 'hello-edited'
  resolveSaveAs({ resourceId: 'new-file', targetName: 'copy.txt' })
  await nextTurn(20)
  assert.equal(typeof resolvePostFlush, 'function')
  const statusBeforeDestroy = view.element.querySelector('.egdesk-file-status').textContent
  view.destroySync()
  resolvePostFlush({ id: 'd-new-file', fileId: 'new-file', rootId: 'root1', head: 2, text: 'hello-edited', baseText: 'hello', bufferRevision: 2, savedRevision: 1, sourceHash: 'abc', sourceRevision: 'r1', saveAsAvailable: true })
  await nextTurn(15)
  assert.equal(view.element.querySelector('.egdesk-file-status').textContent, statusBeforeDestroy)
})

test('FV4d: content search result click does not revealLine or overwrite status when openFile returns early', async () => {
  const svc = baseService()
  svc.searchContents = async () => ({
    matches: [{ fileId: 'f1', relativePath: 'f1.txt', lineNumber: 1, lineContent: 'hello', matchRanges: [{ start: 0, end: 5 }] }],
    truncated: false,
  })
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  await view.openFile('f1')
  view.element.querySelector('[data-mode="contents"]').click()
  view.element.querySelector('.egdesk-file-search-input').value = 'hello'
  view.element.querySelector('.egdesk-file-search').dispatchEvent({ type: 'submit', preventDefault() {} })
  await nextTurn(10)
  view.element.querySelector('.egdesk-file-editor').dispatchEvent({ type: 'compositionstart' })
  view.element.querySelector('.egdesk-file-content-result').click()
  await nextTurn(15)
  assert.notEqual(view.element.querySelector('.egdesk-file-status').textContent, '1행으로 이동했습니다.')
})

test('FV3a: reconcileFolder breaks on oscillating cursor cycle and appendDirectory skips self-loop moreRow', async () => {
  let calls = 0
  const svc = baseService()
  svc.listDirectory = async ({ cursor }) => {
    calls++
    if (calls === 1) {
      return {
        entries: Array.from({ length: 10 }, (_, i) => ({ id: `id-${i}`, name: `f${i}.txt`, kind: 'file' })),
        nextCursor: 0,
      }
    }
    const next = cursor === 0 ? 1 : 0
    return { entries: [{ id: `osc-${cursor}`, name: `osc-${cursor}.txt`, kind: 'file' }], nextCursor: next }
  }
  const view = createEGDeskFileView({ document: makeFakeDoc(), service: svc, loadCodeEditor: async () => null, fileChangeDelayMs: 1 })
  await view.openRoot({ rootId: 'root1', directoryId: 'dir1', name: 'Root' })
  assert.equal(Boolean(view.element.querySelector('.egdesk-file-tree-more')), false)
  view.onFileChanged({ rootId: 'root1', relativePath: 'f0.txt', change: 'change' })
  await view.flushFileChanges()
  assert.equal(calls, 3)
  assert.equal(view.element.querySelectorAll('.egdesk-file-file').length, 2)
})

test('FV7b: chooseRoot rejects non-string pickDirectory result before sending absolutePath to completePicker', async () => {
  let sentComplete = null
  const svc = {
    openPickerChannel: async () => ({ token: 't1', expiresAt: Date.now() + 60000 }),
    beginPicker: async () => ({ requestId: 'req1', expiresAt: Date.now() + 60000 }),
    completePicker: async body => { sentComplete = body; return { selectionId: 'sel1', expiresAt: Date.now() + 60000 } },
    registerRoot: async () => ({ rootId: 'root1' }),
  }
  const pickers = createEGDeskNativeFilePickers({ service: svc, pickDirectory: async () => ({ bad: true }) })
  await assert.rejects(() => pickers.chooseRoot())
  assert.deepEqual(sentComplete, { requestId: 'req1', cancelled: true })
})

test('FV12b: openPickerChannel does not cache channel when token is empty or non-string', async () => {
  let openCalls = 0
  const svc = {
    openPickerChannel: async () => { openCalls++; return { token: openCalls === 1 ? '' : 'valid-token', expiresAt: Date.now() + 60000 } },
    beginPicker: async () => ({ requestId: 'r1', expiresAt: Date.now() + 60000 }),
    completePicker: async () => ({ selectionId: 's1', expiresAt: Date.now() + 60000 }),
    registerRoot: async () => ({ rootId: 'root1' }),
  }
  const pickers = createEGDeskNativeFilePickers({ service: svc, pickDirectory: async () => '/tmp/a' })
  await pickers.chooseRoot()
  await pickers.chooseRoot()
  assert.equal(openCalls, 2)
})
