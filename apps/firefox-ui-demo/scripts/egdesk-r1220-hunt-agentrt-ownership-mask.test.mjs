import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

function makeDoc(href = 'https://shop.example.test/page') {
  const doc = {
    nodeType: 9,
    title: 'Doc',
    URL: href,
    readyState: 'complete',
    location: { href },
    body: { nodeType: 1, tagName: 'BODY', getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) },
    documentElement: { nodeType: 1, tagName: 'HTML', getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) },
    elements: [],
    querySelectorAll(sel) { return sel === '*' ? this.elements : this.elements.filter(el => el._interactive !== false) },
    elementFromPoint() { return this.elements[0] || null },
    createTreeWalker() { return { nextNode: () => null } },
  }
  doc.activeElement = doc.body
  return doc
}

function makeNode(doc, tagName, extra = {}) {
  const attrs = extra.attrs || {}
  return {
    nodeType: 1,
    tagName,
    ownerDocument: doc,
    isConnected: true,
    disabled: false,
    hidden: false,
    parentElement: null,
    getAttribute(name) { return Object.hasOwn(attrs, name) ? attrs[name] : null },
    getRootNode() { return this.ownerDocument },
    getBoundingClientRect() { return extra.rect || { left: 20, top: 20, width: 120, height: 32 } },
    dispatchEvent() { return true },
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    contains(other) { return other === this },
    ...extra,
  }
}

function makeWin(href = 'https://shop.example.test/page') {
  return {
    location: { href },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getComputedStyle(node) {
      return { display: 'block', visibility: 'visible', opacity: '1', transform: 'none', ...(node?.style || {}) }
    },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    Event: class { constructor(name) { this.name = name } },
    KeyboardEvent: class { constructor(name, init) { this.name = name; Object.assign(this, init) } },
    setTimeout,
    clearTimeout,
  }
}

test('nodeForRef rejects top-document refs belonging to a replaced document or adopted into a frame', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc1 = makeDoc('https://shop.example.test/one')
  const btn = makeNode(doc1, 'BUTTON', { innerText: 'Pay' })
  doc1.elements = [btn]
  actor.document = doc1
  actor.contentWindow = makeWin('https://shop.example.test/one')

  const snap1 = actor.snapshot()
  const ref1 = snap1.interactiveElements[0].ref
  assert.equal(actor.nodeForRef(ref1), btn)

  // Replace top document without disconnecting btn from doc1.
  const doc2 = makeDoc('https://shop.example.test/two')
  actor.document = doc2
  assert.equal(actor.nodeForRef(ref1), null, 'top ref must not resolve a node from a replaced document')

  // Snapshot on doc2 must also clear old-document refs from nodeByRef and liveRefs.
  actor.snapshot()
  assert.equal(actor.nodeByRef.has(ref1), false)
  assert.equal(actor.liveRefs.has(ref1), false)
})

test('elementRef updates ref prefix when a node is adopted between top document and same-origin iframe', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const topDoc = makeDoc('https://shop.example.test/top')
  const frameDoc = makeDoc('https://shop.example.test/frame')
  const btn = makeNode(topDoc, 'BUTTON', { innerText: 'Adopt me' })
  const iframe = makeNode(topDoc, 'IFRAME', {
    _interactive: false,
    contentDocument: frameDoc,
    clientLeft: 0,
    clientTop: 0,
    attrs: { title: 'Sub' },
    rect: { left: 100, top: 100, width: 300, height: 200 },
  })
  topDoc.elements = [btn, iframe]
  frameDoc.elements = []
  actor.document = topDoc
  actor.contentWindow = makeWin('https://shop.example.test/top')

  const s1 = actor.snapshot()
  const topRef = s1.interactiveElements.find(el => el.label === 'Adopt me').ref
  assert.match(topRef, /^el_\d+$/)

  // Adopt btn into same-origin iframe.
  btn.ownerDocument = frameDoc
  topDoc.elements = [iframe]
  frameDoc.elements = [btn]
  assert.equal(actor.nodeForRef(topRef), null, 'old top ref must not resolve a node now inside an iframe')

  const s2 = actor.snapshot()
  const frameRef = s2.interactiveElements.find(el => el.label === 'Adopt me').ref
  assert.match(frameRef, /^f\d+\/el_\d+$/, 'adopted node inside frame must get a frame-prefixed ref')
  assert.equal(actor.nodeForRef(frameRef), btn)

  // Adopt btn back into top document.
  btn.ownerDocument = topDoc
  frameDoc.elements = []
  topDoc.elements = [btn, iframe]
  assert.equal(actor.nodeForRef(frameRef), null, 'old frame ref must not resolve a node now in top document')

  const s3 = actor.snapshot()
  const backRef = s3.interactiveElements.find(el => el.label === 'Adopt me').ref
  assert.match(backRef, /^el_\d+$/, 'node adopted back to top document must get a top-level ref')
  assert.equal(actor.nodeForRef(backRef), btn)
})

test('lastGuardedFill does not carry over across document replacement', async () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc1 = makeDoc('https://shop.example.test/one')
  const input = makeNode(doc1, 'INPUT', { type: 'text', value: '', attrs: { type: 'text', placeholder: 'Note' } })
  doc1.elements = [input]
  actor.document = doc1
  actor.contentWindow = makeWin('https://shop.example.test/one')
  actor.sendQuery = async () => ({ authorized: true })

  const s1 = actor.snapshot()
  const item1 = s1.interactiveElements[0]
  await actor.act(
    { type: 'fill', ref: item1.ref, text: 'hello' },
    {
      guard: { documentId: s1.documentId, revision: s1.revision, viewport: s1.viewport, url: s1.url, focusedRef: null, target: item1 },
      lease: { leaseId: 'l1', requestId: 'r1', deadlineMs: Date.now() + 10000 },
      settle: { maxMs: 0 },
    },
  )
  assert.ok(actor.lastGuardedFill !== null)

  // Replace document (even adopting the same input node into doc2).
  const doc2 = makeDoc('https://shop.example.test/two')
  input.ownerDocument = doc2
  doc2.elements = [input]
  actor.document = doc2
  const s2 = actor.snapshot()
  assert.equal(actor.lastGuardedFill, null, 'document replacement must clear lastGuardedFill')

  const item2 = s2.interactiveElements[0]
  const res = await actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'press', ref: item2.ref, key: 'Enter' },
      options: {
        guard: {
          documentId: s2.documentId,
          revision: s2.revision,
          viewport: s2.viewport,
          url: s2.url,
          focusedRef: null,
          target: item2,
          pressPolicy: 'after-fill',
        },
        lease: { leaseId: 'l2', requestId: 'r2', deadlineMs: Date.now() + 10000 },
        settle: { maxMs: 0 },
      },
    },
  })
  assert.equal(res.ok, false)
  assert.equal(res.dispatchPhase, 'not-dispatched')
})

test('waitThenSnapshot selector-visible fails immediately as stale when ref WeakRef was collected', async () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc = makeDoc()
  const btn = makeNode(doc, 'BUTTON', { innerText: 'Later' })
  doc.elements = [btn]
  actor.document = doc
  actor.contentWindow = makeWin()
  actor.waitPollMs = 50

  const snap = actor.snapshot()
  const ref = snap.interactiveElements[0].ref
  // Simulate WeakRef GC collection while key still exists in nodeByRef.
  actor.nodeByRef.set(ref, { deref: () => undefined })

  const started = Date.now()
  await assert.rejects(
    actor.receiveMessage({
      name: 'snapshot',
      data: { options: { wait: { for: 'selector-visible', ref, documentId: snap.documentId, timeoutMs: 2000 } } },
    }),
    /stale/,
  )
  assert.ok(Date.now() - started < 500, 'collected ref must fail stale immediately without polling until timeout')
})

test('screenshotMask terminates fail-closed on cyclic iframe parentElement and throwing sensitive control getters', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const topDoc = makeDoc('https://shop.example.test/top')
  const frameDoc = makeDoc('https://shop.example.test/frame')
  const pw = makeNode(frameDoc, 'INPUT', { type: 'password', attrs: { type: 'password' } })
  frameDoc.elements = [pw]
  const iframe = makeNode(topDoc, 'IFRAME', {
    _interactive: false,
    contentDocument: frameDoc,
    clientLeft: 0,
    clientTop: 0,
    attrs: { title: 'CyclicFrame' },
    rect: { left: 10, top: 10, width: 200, height: 100 },
  })
  iframe.parentElement = iframe

  const hostileInput = makeNode(topDoc, 'INPUT', {
    attrs: {},
    rect: { left: 20, top: 150, width: 120, height: 30 },
  })
  Object.defineProperty(hostileInput, 'type', { get() { throw new Error('hostile-type-getter') } })

  topDoc.elements = [iframe, hostileInput]
  actor.document = topDoc
  actor.contentWindow = makeWin('https://shop.example.test/top')

  // First test cyclic iframe alone: must fail closed without hanging.
  topDoc.elements = [iframe]
  const cyclicMask = actor.screenshotMask()
  assert.equal(cyclicMask.complete, false)
  assert.equal(cyclicMask.incompleteReason, 'frame-transform')

  // Next test hostile throwing input alone: must not throw, must cover as sensitive-field.
  topDoc.elements = [hostileInput]
  const hostileMask = actor.screenshotMask()
  assert.equal(hostileMask.complete, true)
  assert.equal(hostileMask.regions.length, 1)
  assert.equal(hostileMask.regions[0].kind, 'sensitive-field')
  assert.equal(hostileMask.regions[0].reason, 'sensitive-hint')
})

test('hiddenChoiceInput does not expose state or role of a sensitive or private hidden radio/checkbox', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc = makeDoc()
  const secretCheckbox = makeNode(doc, 'INPUT', {
    type: 'checkbox',
    checked: true,
    hidden: true,
    attrs: { type: 'checkbox', 'data-sensitive': 'true' },
    style: { display: 'none' },
  })
  const label = makeNode(doc, 'LABEL', {
    innerText: 'Secret toggle',
    _interactive: false,
    querySelector: () => secretCheckbox,
    matches: () => false,
  })
  secretCheckbox.parentElement = label
  doc.elements = [label, secretCheckbox]
  actor.document = doc
  actor.contentWindow = makeWin()

  const snap = actor.snapshot()
  const found = snap.interactiveElements.find(el => el.tag === 'label')
  assert.equal(found, undefined, 'label wrapping a hidden sensitive checkbox must not be exposed as a choice candidate')
  assert.equal(actor.hiddenChoiceInput(label), null)
  assert.equal(actor.valueFor(label), '')
  assert.notEqual(actor.roleFor(label), 'checkbox')
})
