import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

function makeReconcileFixture() {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  let clicks = 0
  const doc = { nodeType: 9, title: 'Reconcile fixture', readyState: 'complete' }
  const button = {
    ownerDocument: doc,
    isConnected: true,
    tagName: 'BUTTON',
    innerText: 'Transfer',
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
  doc.body = { getBoundingClientRect: () => ({ width: 800, height: 600 }) }
  doc.documentElement = { getBoundingClientRect: () => ({ width: 800, height: 600 }) }
  doc.activeElement = doc.body
  doc.querySelectorAll = () => [button]
  doc.elementFromPoint = () => button
  doc.createTreeWalker = () => ({ nextNode: () => null })
  const win = {
    location: { href: 'https://shop.example.test/pay' },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    Event: class { constructor(name) { this.name = name } },
    setTimeout,
    clearTimeout,
  }
  actor.document = doc
  actor.contentWindow = win
  return { actor, doc, win, button, get clicks() { return clicks } }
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

test('reconcile never evicts an already-promised fence when fence capacity is reached', async () => {
  const f = makeReconcileFixture()
  const snap = f.actor.snapshot()
  const btn = snap.interactiveElements[0]

  let releaseEarly
  f.actor.sendQuery = () => new Promise(resolve => { releaseEarly = resolve })

  const pendingEarly = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: btn.ref },
      options: {
        guard: guardFor(snap, btn),
        callId: 'call-early',
        lease: { leaseId: 'lease-e', requestId: 'req-early', deadlineMs: Date.now() + 10000 },
        settleMs: 0,
        settle: { maxMs: 0 },
      },
    },
  })
  await Promise.resolve()

  // Reconcile promises call-early never entered and is fenced.
  const firstFence = f.actor.reconcile({ callId: 'call-early', requestId: 'req-early', documentId: snap.documentId })
  assert.deepEqual(firstFence, {
    version: 1,
    callId: 'call-early',
    requestId: 'req-early',
    documentId: snap.documentId,
    entered: false,
    fenced: true,
  })

  // Flood reconcile with 300 distinct callIds past MAX_FENCES (256).
  let unknownCount = 0
  for (let i = 0; i < 300; i++) {
    const ans = f.actor.reconcile({ callId: `pad-${i}`, documentId: snap.documentId })
    if (ans.entered === 'unknown') {
      assert.equal(ans.reason, 'record-evicted')
      unknownCount++
    }
  }
  assert.ok(unknownCount > 0, 'overflowing MAX_FENCES must fail closed with unknown/record-evicted')

  // Idempotent retry on already-fenced key still answers entered: false, fenced: true.
  const retryFence = f.actor.reconcile({ callId: 'call-early', documentId: snap.documentId })
  assert.equal(retryFence.entered, false)
  assert.equal(retryFence.fenced, true)

  // Late approval for call-early MUST still be blocked by its original fence.
  releaseEarly({ authorized: true })
  const res = await pendingEarly
  assert.equal(res.ok, false)
  assert.equal(res.refused, true)
  assert.equal(res.dispatchPhase, 'not-dispatched')
  assert.match(res.error, /reconciled as never sent/)
  assert.equal(f.clicks, 0, 'a previously fenced action must never enter perform after fence cap overflow')
  assert.equal(f.actor.actorPerformCalls, 0)
})

test('reconcile detects document replacement before the next snapshot without mutating fences', () => {
  const f = makeReconcileFixture()
  const snap = f.actor.snapshot()

  // Document swaps before any new snapshot runs (this.documentId still holds old id).
  f.actor.document = { ...f.doc, title: 'Next page' }

  const ans = f.actor.reconcile({ callId: 'call-old-doc', documentId: snap.documentId })
  assert.equal(ans.entered, 'unknown')
  assert.equal(ans.reason, 'other-document')
  assert.equal(f.actor.fences.has('call:call-old-doc'), false)
})

test('reconcile handles null or non-object payload with structured validation error', () => {
  const f = makeReconcileFixture()
  assert.throws(() => f.actor.reconcile(null), /call or request ID/)
  assert.throws(() => f.actor.reconcile('call-1'), /call or request ID/)
})
