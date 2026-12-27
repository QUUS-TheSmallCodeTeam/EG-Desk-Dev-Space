import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

function makeConcurrencyFixture() {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const pendingMutations = []
  let buttonClicks = 0
  let secondButtonClicks = 0
  const statusNode = { nodeValue: 'Ready' }
  const doc = { nodeType: 9, title: 'Concurrency fixture', readyState: 'complete' }
  const input = {
    ownerDocument: doc,
    isConnected: true,
    tagName: 'INPUT',
    type: 'text',
    value: '',
    disabled: false,
    getAttribute: name => (name === 'type' ? 'text' : name === 'placeholder' ? 'Name' : null),
    getBoundingClientRect: () => ({ left: 20, top: 20, width: 160, height: 30 }),
    dispatchEvent: () => true,
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    click() {},
    contains(node) { return node === this },
  }
  const button = {
    ownerDocument: doc,
    isConnected: true,
    tagName: 'BUTTON',
    innerText: 'Submit',
    disabled: false,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 20, top: 70, width: 100, height: 32 }),
    dispatchEvent: () => true,
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    click() {
      buttonClicks++
      statusNode.nodeValue = `Submitted ${buttonClicks}`
      pendingMutations.push({})
    },
    contains(node) { return node === this },
  }
  const secondButton = {
    ownerDocument: doc,
    isConnected: true,
    tagName: 'BUTTON',
    innerText: 'Secondary',
    disabled: false,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 140, top: 70, width: 100, height: 32 }),
    dispatchEvent: () => true,
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    click() {
      secondButtonClicks++
    },
    contains(node) { return node === this },
  }
  statusNode.parentElement = button
  doc.body = { getBoundingClientRect: () => ({ width: 800, height: 600 }) }
  doc.documentElement = { getBoundingClientRect: () => ({ width: 800, height: 600 }) }
  doc.activeElement = doc.body
  doc.querySelectorAll = () => [input, button, secondButton]
  doc.elementFromPoint = (x, y) => {
    if (y < 60) return input
    return x >= 140 ? secondButton : button
  }
  doc.createTreeWalker = (_root, _what, filter) => {
    let done = false
    return {
      nextNode() {
        if (done) return null
        done = true
        return filter.acceptNode(statusNode) === 1 ? statusNode : null
      },
    }
  }
  const win = {
    location: { href: 'https://shop.example.test/form' },
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() { return pendingMutations.splice(0) }
    },
    Event: class { constructor(name) { this.name = name } },
    setTimeout,
    clearTimeout,
  }
  actor.document = doc
  actor.contentWindow = win
  return {
    actor,
    doc,
    win,
    input,
    button,
    secondButton,
    pendingMutations,
    get buttonClicks() { return buttonClicks },
    get secondButtonClicks() { return secondButtonClicks },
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

function guardedOptions(guard, callId, requestId, extra = {}) {
  return {
    guard,
    callId,
    lease: { leaseId: 'lease-c', requestId, deadlineMs: Date.now() + 10000 },
    settleMs: 0,
    settle: { maxMs: 0 },
    ...extra,
  }
}

test('concurrent guarded acts from the same observation cannot both enter perform when first does not mutate DOM', async () => {
  const f = makeConcurrencyFixture()
  const snap = f.actor.snapshot()
  const inputItem = snap.interactiveElements.find(el => el.tag === 'input')
  const buttonItem = snap.interactiveElements.find(el => el.label === 'Submit')

  const authQueue = []
  f.actor.sendQuery = () => new Promise(resolve => { authQueue.push(resolve) })

  const p1 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'fill', ref: inputItem.ref, text: 'Alice' },
      options: guardedOptions(guardFor(snap, inputItem), 'call-fill', 'req-fill', { settle: { maxMs: 120, quietMs: 60, pollMs: 20 } }),
    },
  })
  const p2 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: buttonItem.ref },
      options: guardedOptions(guardFor(snap, buttonItem), 'call-click', 'req-click'),
    },
  })
  await Promise.resolve()
  assert.equal(authQueue.length, 2)

  // Approve fill first: it runs perform (property-only value change, no DOM mutation) and enters settle.
  authQueue[0]({ authorized: true })
  await new Promise(resolve => globalThis.setTimeout(resolve, 10))
  assert.equal(f.input.value, 'Alice')

  // Now approve the racing click while fill is settling.
  authQueue[1]({ authorized: true })
  const [r1, r2] = await Promise.all([p1, p2])

  assert.equal(r1.ok, true)
  assert.equal(r1.timing.performCallsBefore, 0)
  assert.equal(r1.timing.performCallsAfter, 1)
  assert.equal(r2.ok, false)
  assert.equal(r2.refused, true)
  assert.equal(f.buttonClicks, 0, 'second racing guarded act must never enter perform')
  assert.equal(f.actor.actorPerformCalls, 1)
})

test('concurrent guarded act approved after first finishes still refuses because actorPerformCalls moved', async () => {
  const f = makeConcurrencyFixture()
  const snap = f.actor.snapshot()
  const inputItem = snap.interactiveElements.find(el => el.tag === 'input')
  const buttonItem = snap.interactiveElements.find(el => el.label === 'Submit')

  const authQueue = []
  f.actor.sendQuery = () => new Promise(resolve => { authQueue.push(resolve) })

  const p1 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'fill', ref: inputItem.ref, text: 'Bob' },
      options: guardedOptions(guardFor(snap, inputItem), 'call-1', 'req-1'),
    },
  })
  const p2 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: buttonItem.ref },
      options: guardedOptions(guardFor(snap, buttonItem), 'call-2', 'req-2'),
    },
  })
  await Promise.resolve()
  authQueue[0]({ authorized: true })
  const r1 = await p1
  assert.equal(r1.ok, true)

  authQueue[1]({ authorized: true })
  const r2 = await p2
  assert.equal(r2.ok, false)
  assert.equal(r2.refused, true)
  assert.equal(f.buttonClicks, 0, 'stale concurrent act must not execute after first consumed observation')
  assert.equal(f.actor.actorPerformCalls, 1)
})

test('reentrant guarded act during perform (simulated dialog nested event loop) is refused without clobbering performTiming', async () => {
  const f = makeConcurrencyFixture()
  f.actor.sendQuery = async () => ({ authorized: true })
  const snap = f.actor.snapshot()
  const btn1 = snap.interactiveElements.find(el => el.label === 'Submit')

  let reentrantPromise = null
  let unguardedPromise = null
  let timingAfterInner = null
  let reconcileDuringClick = null
  // Simulate a click handler that opens a dialog (no DOM mutation yet) and triggers reentrant messages.
  f.button.click = () => {
    reconcileDuringClick = f.actor.reconcile({ callId: 'call-outer', documentId: snap.documentId })
    const innerSnap = f.actor.snapshot()
    const btn2 = innerSnap.interactiveElements.find(el => el.label === 'Secondary')
    // Synchronous unguarded act enters perform synchronously on the same stack.
    unguardedPromise = f.actor.act({ type: 'snapshot' }, { settleMs: 0 })
    timingAfterInner = f.actor.performTiming
    reentrantPromise = f.actor.receiveMessage({
      name: 'act',
      data: {
        action: { type: 'click', ref: btn2.ref },
        options: guardedOptions(guardFor(innerSnap, btn2), 'call-inner', 'req-inner'),
      },
    })
  }

  const outerRes = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: btn1.ref },
      options: guardedOptions(guardFor(snap, btn1), 'call-outer', 'req-outer'),
    },
  })
  const [innerRes] = await Promise.all([reentrantPromise, unguardedPromise])

  assert.equal(outerRes.ok, true)
  assert.ok(timingAfterInner !== null, 'reentrant unguarded act must not clobber outer performTiming')
  assert.equal(reconcileDuringClick.entered, true)
  assert.equal(reconcileDuringClick.performing, true)
  assert.equal(innerRes.ok, false)
  assert.equal(innerRes.refused, true)
  assert.equal(innerRes.dispatchPhase, 'not-dispatched')
  assert.equal(f.secondButtonClicks, 0, 'reentrant guarded act must not enter perform')
})

test('guarded act arriving during another guarded act settle phase is refused cleanly as not-dispatched', async () => {
  const f = makeConcurrencyFixture()
  f.actor.sendQuery = async () => ({ authorized: true })
  const snap = f.actor.snapshot()
  const inputItem = snap.interactiveElements.find(el => el.tag === 'input')

  const p1 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'fill', ref: inputItem.ref, text: 'Settling' },
      options: guardedOptions(guardFor(snap, inputItem), 'call-settle-1', 'req-settle-1', { settle: { maxMs: 120, quietMs: 60, pollMs: 20 } }),
    },
  })
  await new Promise(resolve => globalThis.setTimeout(resolve, 15))
  assert.equal(f.input.value, 'Settling')

  // Fresh snapshot during settle + new guarded click
  const midSnap = f.actor.snapshot()
  const btnItem = midSnap.interactiveElements.find(el => el.label === 'Submit')
  const r2 = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: btnItem.ref },
      options: guardedOptions(guardFor(midSnap, btnItem), 'call-settle-2', 'req-settle-2'),
    },
  })
  const r1 = await p1

  assert.equal(r1.ok, true)
  assert.equal(r1.timing.performCallsAfter, 1)
  assert.equal(r2.ok, false)
  assert.equal(r2.dispatchPhase, 'not-dispatched')
  assert.equal(f.buttonClicks, 0)
  assert.equal(f.actor.actorPerformCalls, 1)
})

test('denied in-flight authorizeAct does not block a concurrent approved guarded act', async () => {
  const f = makeConcurrencyFixture()
  const snap = f.actor.snapshot()
  const inputItem = snap.interactiveElements.find(el => el.tag === 'input')
  const buttonItem = snap.interactiveElements.find(el => el.label === 'Submit')

  const authQueue = []
  f.actor.sendQuery = () => new Promise(resolve => { authQueue.push(resolve) })

  const p1 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'fill', ref: inputItem.ref, text: 'Cancelled' },
      options: guardedOptions(guardFor(snap, inputItem), 'call-denied', 'req-denied'),
    },
  })
  const p2 = f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'click', ref: buttonItem.ref },
      options: guardedOptions(guardFor(snap, buttonItem), 'call-approved', 'req-approved'),
    },
  })
  await Promise.resolve()
  authQueue[0]({ authorized: false, reason: 'ui-denied' })
  authQueue[1]({ authorized: true })
  const [r1, r2] = await Promise.all([p1, p2])

  assert.equal(r1.ok, false)
  assert.equal(r2.ok, true)
  assert.equal(f.buttonClicks, 1)
  assert.equal(f.input.value, '')
})
