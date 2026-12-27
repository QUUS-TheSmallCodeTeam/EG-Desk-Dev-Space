import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

function makeFixture() {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  let observersCreated = 0
  let observersDisconnected = 0
  let clicks = 0
  const doc = {
    nodeType: 9,
    title: 'Review fixture',
    readyState: 'complete',
    documentElement: { nodeType: 1, tagName: 'HTML' },
    body: { nodeType: 1, tagName: 'BODY' },
  }
  const button = {
    ownerDocument: doc,
    isConnected: true,
    tagName: 'BUTTON',
    innerText: 'Submit',
    disabled: false,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 20, top: 30, width: 100, height: 32 }),
    dispatchEvent: () => true,
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    click() { clicks++ },
    contains(node) { return node === this },
  }
  doc.activeElement = doc.body
  doc.querySelectorAll = () => [button]
  doc.elementFromPoint = () => button
  doc.createTreeWalker = () => ({ nextNode: () => null })
  const win = {
    location: { href: 'https://shop.example.test/page' },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class {
      constructor() { observersCreated++ }
      observe() {}
      disconnect() { observersDisconnected++ }
      takeRecords() { return [] }
    },
    Event: class { constructor(name) { this.name = name } },
    setTimeout,
    clearTimeout,
  }
  actor.document = doc
  actor.contentWindow = win
  actor.sendQuery = async () => ({ authorized: true })
  return {
    actor,
    doc,
    win,
    button,
    get observersCreated() { return observersCreated },
    get observersDisconnected() { return observersDisconnected },
    get clicks() { return clicks },
  }
}

function guardFor(snapshot, target = null) {
  return {
    documentId: snapshot.documentId,
    revision: snapshot.revision,
    viewport: snapshot.viewport,
    url: snapshot.url,
    focusedRef: snapshot.focusedElement?.ref || null,
    target,
  }
}

function guardedOptions(guard, extra = {}) {
  return {
    guard,
    lease: { leaseId: 'lease-rev', requestId: 'req-rev', deadlineMs: Date.now() + 10000 },
    settleMs: 0,
    settle: { maxMs: 0 },
    ...extra,
  }
}

test('F2-1: direct observationState() call after didDestroy() must not resurrect MutationObserver', () => {
  const f = makeFixture()
  const before = f.actor.snapshot()
  assert.equal(f.observersCreated, 1)

  f.actor.didDestroy()
  assert.equal(f.observersDisconnected, 1)

  const state = f.actor.observationState()
  assert.equal(state.documentId, before.documentId)
  assert.equal(f.observersCreated, 1, 'observationState after didDestroy must not create a new MutationObserver')
  assert.equal(f.actor.observer, null)
  assert.equal(f.actor.observedDocument, null)
})

test('F2-2b: didDestroy() occurring between settle sleep and observationState() must not resurrect MutationObserver', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]
  assert.equal(f.observersCreated, 1)

  let woke = false
  let clock = 1000
  f.actor.monoNow = () => {
    // Trigger didDestroy on the exact monoNow() right after settle sleep returns (before observationState()).
    if (woke) {
      woke = false
      f.actor.didDestroy()
    }
    clock += 10
    return clock
  }
  f.win.setTimeout = (fn) => { woke = true; fn(); return 1 }

  const res = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: btn.ref },
      options: guardedOptions(guardFor(snap, btn), { settle: { maxMs: 500, quietMs: 200, pollMs: 10 } }),
    },
  })
  assert.equal(res.ok, false)
  assert.equal(res.dispatchPhase, 'dispatched')
  assert.equal(f.observersCreated, 1, 'settle loop must not resurrect MutationObserver after didDestroy')
  assert.equal(f.actor.observer, null)
  assert.equal(f.actor.observedDocument, null)
})

test('F2-3: screenshotThenSnapshot fails closed when capture.documentId is non-string or null', async () => {
  for (const badDocId of [12345, null, {}, '']) {
    const f = makeFixture()
    f.actor.sendQuery = async () => ({
      send: true,
      documentId: badDocId,
      imageUrl: 'data:image/jpeg;base64,QUJD',
      format: 'jpeg',
      width: 800,
      height: 600,
      imageScale: 1,
      maskedRegions: [],
      maskCount: 0,
    })
    const res = await f.actor.receiveMessage({
      name: 'snapshot',
      data: { options: { screenshot: { ticket: 't-nonstring' } } },
    })
    assert.deepEqual(res.screenshot, { send: false, reason: 'document-changed' }, String(badDocId))
  }
})

test('F1-2: assertGuard formats null-prototype object or Symbol action.type without throwing TypeError', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]

  for (const badType of [Object.create(null), Symbol('click'), { toString() { throw new Error('boom') } }]) {
    const res = await f.actor.receiveMessage({
      name: 'act',
      data: {
        action: { type: badType, ref: btn.ref },
        options: guardedOptions(guardFor(snap, btn)),
      },
    })
    assert.equal(res.ok, false)
    assert.equal(res.dispatchPhase, 'not-dispatched')
    assert.match(res.error, /^Unsupported browser agent action:/)
    assert.equal(f.actor.actorPerformCalls, 0)
  }
})

test('F1-3b: guarded act snapshots action fields once so a stateful getter cannot flip click into cross-site navigate', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]

  let armed = false
  const origRecord = f.actor.recordPerformEntry.bind(f.actor)
  f.actor.recordPerformEntry = (...args) => {
    armed = true
    return origRecord(...args)
  }
  const hostileAction = {
    ref: btn.ref,
    url: 'https://evil.other.test/phish',
    get type() {
      // Return 'click' through both assertGuard passes and authorizeAct, then flip to 'navigate' right before perform.
      return armed ? 'navigate' : 'click'
    },
  }

  const res = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: hostileAction,
      options: guardedOptions(guardFor(snap, btn)),
    },
  })
  assert.equal(f.win.location.href, 'https://shop.example.test/page', 'stateful getter must never redirect to cross-site URL')
  assert.equal(res.ok, true)
  assert.equal(f.clicks, 1, 'snapshotted action type executes only the guarded click')
})
