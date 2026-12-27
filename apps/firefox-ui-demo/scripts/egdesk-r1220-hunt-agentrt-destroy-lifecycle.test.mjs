import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

function makeLifecycleFixture() {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  let observersCreated = 0
  let observersDisconnected = 0
  let clicks = 0
  let nextTimerId = 1
  const activeTimers = new Map()
  const clearedTimers = []

  const doc = {
    nodeType: 9,
    title: 'Lifecycle fixture',
    URL: 'about:blank',
    documentURI: 'about:blank',
    readyState: 'complete',
    documentElement: { nodeType: 1, tagName: 'HTML', style: {}, openOrClosedShadowRoot: null, getAttribute: () => null },
    body: { nodeType: 1, tagName: 'BODY', style: {}, childNodes: [], openOrClosedShadowRoot: null, getAttribute: () => null },
  }
  const button = {
    ownerDocument: doc,
    isConnected: true,
    tagName: 'BUTTON',
    innerText: 'Run',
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
    setTimeout(fn, ms) {
      const id = nextTimerId++
      const handle = globalThis.setTimeout(() => {
        activeTimers.delete(id)
        fn()
      }, ms)
      activeTimers.set(id, { fn, handle })
      return id
    },
    clearTimeout(id) {
      const entry = activeTimers.get(id)
      if (entry) {
        globalThis.clearTimeout(entry.handle)
        activeTimers.delete(id)
        clearedTimers.push(id)
      }
    },
  }
  actor.document = doc
  actor.contentWindow = win
  actor.sendQuery = async () => ({ authorized: true })
  return {
    actor,
    doc,
    win,
    button,
    activeTimers,
    clearedTimers,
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
    lease: { leaseId: 'lease-life', requestId: 'req-life', deadlineMs: Date.now() + 10000 },
    settleMs: 0,
    settle: { maxMs: 0 },
    ...extra,
  }
}

test('didDestroy while authorizeAct is pending refuses late approval without resurrecting MutationObserver', async () => {
  const f = makeLifecycleFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]
  assert.equal(f.observersCreated, 1)

  let releaseAuth
  f.actor.sendQuery = () => new Promise(resolve => { releaseAuth = resolve })

  const pending = f.actor.receiveMessage({
    name: 'act',
    data: { action: { type: 'click', ref: btn.ref }, options: guardedOptions(guardFor(snap, btn)) },
  })
  await Promise.resolve()
  assert.equal(typeof releaseAuth, 'function')

  f.actor.didDestroy()
  assert.equal(f.observersDisconnected, 1)

  releaseAuth({ authorized: true })
  const res = await pending
  assert.equal(res.ok, false)
  assert.equal(res.refused, true)
  assert.equal(res.dispatchPhase, 'not-dispatched')
  assert.equal(f.clicks, 0)
  assert.equal(f.actor.actorPerformCalls, 0)
  assert.equal(f.observersCreated, 1, 'late authorizeAct must not resurrect MutationObserver')
  assert.equal(f.actor.observer, null)
  assert.equal(f.actor.observedDocument, null)
})

test('didDestroy during settleAfterPerform cancels sleep timers, does not resurrect observer, and reports dispatched refusal', async () => {
  const f = makeLifecycleFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]
  assert.equal(f.observersCreated, 1)

  const pending = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: btn.ref },
      options: guardedOptions(guardFor(snap, btn), { settle: { maxMs: 1500, quietMs: 500, pollMs: 200 } }),
    },
  })
  // Wait for authorizeAct microtask + perform + entry into settleAfterPerform sleep
  await new Promise(resolve => globalThis.setTimeout(resolve, 15))
  assert.equal(f.clicks, 1)
  assert.ok(f.activeTimers.size >= 1, 'settle poll timer should be active')

  f.actor.didDestroy()
  assert.equal(f.activeTimers.size, 0, 'didDestroy must clear pending sleep timers')
  assert.ok(f.clearedTimers.length >= 1)

  const res = await pending
  assert.equal(res.ok, false)
  assert.equal(res.refused, true)
  assert.equal(res.dispatchPhase, 'dispatched')
  assert.equal(f.observersCreated, 1, 'didDestroy during settle must not resurrect MutationObserver')
  assert.equal(f.actor.observer, null)
  assert.equal(f.actor.liveRefs.size, 0)
})

test('didDestroy during waitThenSnapshot cancels pending sleep and rejects without resurrecting observer', async () => {
  const f = makeLifecycleFixture()
  f.actor.waitPollMs = 500
  f.doc.readyState = 'loading'
  f.actor.snapshot()
  assert.equal(f.observersCreated, 1)

  const waiting = f.actor.receiveMessage({
    name: 'snapshot',
    data: { options: { wait: { for: 'load', timeoutMs: 5000 } } },
  })
  await new Promise(resolve => globalThis.setTimeout(resolve, 15))
  assert.ok(f.activeTimers.size >= 1)

  // Even if readyState flips to complete before destroy wakes the wait,
  // a destroyed actor must reject as unknown rather than returning outcome: met.
  f.doc.readyState = 'complete'
  f.actor.didDestroy()
  assert.equal(f.activeTimers.size, 0, 'wait poll timer must be cleared on didDestroy')

  await assert.rejects(waiting, /destroyed|unknown/i)
  assert.equal(f.observersCreated, 1, 'wait wake after didDestroy must not resurrect MutationObserver')
  assert.equal(f.actor.observer, null)
  assert.equal(f.actor.liveRefs.size, 0)
})

test('screenshotThenSnapshot withholds late capture when actor is destroyed or document changes mid-capture', async () => {
  // Case 1: didDestroy mid-capture
  const f1 = makeLifecycleFixture()
  let releaseShot1
  f1.actor.sendQuery = () => new Promise(resolve => { releaseShot1 = resolve })
  const shot1 = f1.actor.receiveMessage({
    name: 'snapshot',
    data: { options: { screenshot: { ticket: 't-1' } } },
  })
  await Promise.resolve()
  f1.actor.didDestroy()
  releaseShot1({ send: true, imageUrl: 'data:image/jpeg;base64,QUJD', format: 'jpeg', width: 800, height: 600, imageScale: 1, maskedRegions: [], maskCount: 0 })
  const res1 = await shot1
  assert.deepEqual(res1.screenshot, { send: false, reason: 'document-changed' })

  // Case 2: document replaced mid-capture
  const f2 = makeLifecycleFixture()
  let releaseShot2
  f2.actor.sendQuery = () => new Promise(resolve => { releaseShot2 = resolve })
  const shot2 = f2.actor.receiveMessage({
    name: 'snapshot',
    data: { options: { screenshot: { ticket: 't-2' } } },
  })
  await Promise.resolve()
  f2.actor.document = { ...f2.doc }
  releaseShot2({ send: true, imageUrl: 'data:image/jpeg;base64,QUJD', format: 'jpeg', width: 800, height: 600, imageScale: 1, maskedRegions: [], maskCount: 0 })
  const res2 = await shot2
  assert.deepEqual(res2.screenshot, { send: false, reason: 'document-changed' })

  // Case 3: capture documentId mismatches snapshot documentId
  const f3 = makeLifecycleFixture()
  f3.actor.sendQuery = async () => ({
    send: true,
    documentId: 'other-doc-id',
    imageUrl: 'data:image/jpeg;base64,QUJD',
    format: 'jpeg',
    width: 800,
    height: 600,
    imageScale: 1,
    maskedRegions: [],
    maskCount: 0,
  })
  const res3 = await f3.actor.receiveMessage({
    name: 'snapshot',
    data: { options: { screenshot: { ticket: 't-3' } } },
  })
  assert.deepEqual(res3.screenshot, { send: false, reason: 'document-changed' })
})

test('post-destroy messages fail closed without resurrecting observer, refs, or mutating DOM', async () => {
  const f = makeLifecycleFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]
  assert.equal(f.observersCreated, 1)

  f.actor.didDestroy()
  assert.equal(f.observersDisconnected, 1)

  await assert.rejects(f.actor.receiveMessage({ name: 'snapshot', data: {} }), /destroyed/i)
  const mask = await f.actor.receiveMessage({ name: 'screenshotMask', data: {} })
  assert.equal(mask.complete, false)
  assert.equal(mask.incompleteReason, 'document-changed')
  const metrics = await f.actor.receiveMessage({ name: 'presentationMetrics' })
  assert.equal(metrics.complete, false)
  assert.equal(metrics.fontPx, null)
  const themed = await f.actor.receiveMessage({ name: 'syncBlankTheme', data: { background: '#000', colorScheme: 'dark' } })
  assert.equal(themed, false)
  assert.equal(f.doc.documentElement.style.backgroundColor, undefined)

  const unguardedRes = f.actor.receiveMessage({ name: 'act', data: { action: { type: 'click', ref: btn.ref }, options: {} } })
  await assert.rejects(unguardedRes, /destroyed/i)
  const guardedRes = await f.actor.receiveMessage({
    name: 'act',
    data: { action: { type: 'click', ref: btn.ref }, options: guardedOptions(guardFor(snap, btn)) },
  })
  assert.equal(guardedRes.ok, false)
  assert.equal(guardedRes.dispatchPhase, 'not-dispatched')

  const rec = await f.actor.receiveMessage({ name: 'reconcile', data: { callId: 'late-c1', documentId: snap.documentId } })
  assert.equal(rec.entered, 'unknown')
  assert.equal(rec.reason, 'other-document')

  assert.equal(f.clicks, 0)
  assert.equal(f.observersCreated, 1, 'no post-destroy message may resurrect MutationObserver')
  assert.equal(f.actor.observer, null)
  assert.equal(f.actor.liveRefs.size, 0)
  assert.equal(f.actor.nodeByRef.size, 0)
})
