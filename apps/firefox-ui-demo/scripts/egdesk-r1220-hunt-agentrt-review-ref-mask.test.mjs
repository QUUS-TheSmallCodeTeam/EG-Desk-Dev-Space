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
    setTimeout,
    clearTimeout,
  }
}

test('F5-1: top -> frame -> top round-trip adoption retires previous refs permanently', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const topDoc = makeDoc('https://shop.example.test/top')
  const frameDoc = makeDoc('https://shop.example.test/frame')
  const btn = makeNode(topDoc, 'BUTTON', { innerText: 'Bounce' })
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
  const ref1 = s1.interactiveElements.find(el => el.label === 'Bounce').ref
  assert.match(ref1, /^el_\d+$/)

  // Adopt into iframe
  btn.ownerDocument = frameDoc
  topDoc.elements = [iframe]
  frameDoc.elements = [btn]
  const s2 = actor.snapshot()
  const ref2 = s2.interactiveElements.find(el => el.label === 'Bounce').ref
  assert.match(ref2, /^f\d+\/el_\d+$/)
  assert.equal(actor.nodeByRef.has(ref1), false, 'superseded ref1 must be evicted from nodeByRef')
  assert.equal(actor.liveRefs.has(ref1), false, 'superseded ref1 must be evicted from liveRefs')

  // Adopt back into topDoc
  btn.ownerDocument = topDoc
  frameDoc.elements = []
  topDoc.elements = [btn, iframe]
  const s3 = actor.snapshot()
  const ref3 = s3.interactiveElements.find(el => el.label === 'Bounce').ref
  assert.match(ref3, /^el_\d+$/)
  assert.notEqual(ref3, ref1)

  assert.equal(actor.nodeForRef(ref1), null, 'retired top ref1 must never revive after round-trip adoption')
  assert.equal(actor.nodeForRef(ref2), null, 'retired frame ref2 must never resolve in top document')
  assert.equal(actor.nodeForRef(ref3), btn)
})

test('F5-1b: iframe1 -> iframe2 -> iframe1 round-trip adoption retires previous frame refs permanently', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const topDoc = makeDoc('https://shop.example.test/top')
  const frameDoc1 = makeDoc('https://shop.example.test/f1')
  const frameDoc2 = makeDoc('https://shop.example.test/f2')
  const btn = makeNode(frameDoc1, 'BUTTON', { innerText: 'Hop' })
  const iframe1 = makeNode(topDoc, 'IFRAME', {
    _interactive: false,
    contentDocument: frameDoc1,
    clientLeft: 0,
    clientTop: 0,
    attrs: { title: 'F1' },
    rect: { left: 10, top: 10, width: 200, height: 150 },
  })
  const iframe2 = makeNode(topDoc, 'IFRAME', {
    _interactive: false,
    contentDocument: frameDoc2,
    clientLeft: 0,
    clientTop: 0,
    attrs: { title: 'F2' },
    rect: { left: 240, top: 10, width: 200, height: 150 },
  })
  topDoc.elements = [iframe1, iframe2]
  frameDoc1.elements = [btn]
  frameDoc2.elements = []
  actor.document = topDoc
  actor.contentWindow = makeWin('https://shop.example.test/top')

  const s1 = actor.snapshot()
  const ref1 = s1.interactiveElements.find(el => el.label === 'Hop').ref

  // Move to iframe2
  btn.ownerDocument = frameDoc2
  frameDoc1.elements = []
  frameDoc2.elements = [btn]
  const s2 = actor.snapshot()
  const ref2 = s2.interactiveElements.find(el => el.label === 'Hop').ref
  assert.notEqual(ref2, ref1)
  assert.equal(actor.nodeByRef.has(ref1), false)

  // Move back to iframe1
  btn.ownerDocument = frameDoc1
  frameDoc2.elements = []
  frameDoc1.elements = [btn]
  const s3 = actor.snapshot()
  const ref3 = s3.interactiveElements.find(el => el.label === 'Hop').ref
  assert.notEqual(ref3, ref1)
  assert.notEqual(ref3, ref2)

  assert.equal(actor.nodeForRef(ref1), null, 'retired frame ref1 must never revive after f1 -> f2 -> f1 round-trip')
  assert.equal(actor.nodeForRef(ref2), null)
  assert.equal(actor.nodeForRef(ref3), btn)
})

test('F5-5: screenshotMask fails closed with scan-failed when a hostile node throws on tagName', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc = makeDoc('https://shop.example.test/hostile')
  const hostile = {
    nodeType: 1,
    ownerDocument: doc,
    isConnected: true,
    get tagName() { throw new Error('hostile-tagName-getter') },
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 30 }),
  }
  doc.elements = [hostile]
  actor.document = doc
  actor.contentWindow = makeWin('https://shop.example.test/hostile')

  const mask = actor.screenshotMask()
  assert.equal(mask.complete, false)
  assert.equal(mask.incompleteReason, 'scan-failed')
})
