import assert from 'node:assert/strict'
import { test } from 'node:test'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

function makeFixture() {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc = { title: 'Guard dispatch fixture', readyState: 'complete' }
  let clicks = 0
  const scrollCalls = []
  const button = {
    ownerDocument: doc, isConnected: true, tagName: 'BUTTON', innerText: 'Submit', disabled: false, value: 'btn-orig',
    getAttribute() { return null },
    getBoundingClientRect() { return { left: 20, top: 30, width: 100, height: 32 } },
    dispatchEvent() { return true },
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    click() { clicks++ },
    contains(node) { return node === this },
  }
  const readOnlyInput = {
    ownerDocument: doc, isConnected: true, tagName: 'INPUT', type: 'text', value: 'locked', readOnly: true, disabled: false,
    getAttribute(name) { return name === 'type' ? 'text' : name === 'aria-label' ? 'Locked field' : null },
    getBoundingClientRect() { return { left: 20, top: 80, width: 160, height: 30 } },
    dispatchEvent() { return true },
    addEventListener() {},
    removeEventListener() {},
    scrollIntoView() {},
    click() {},
    contains(node) { return node === this },
  }
  doc.body = { getBoundingClientRect() { return { width: 720, height: 480 } } }
  doc.documentElement = { getBoundingClientRect() { return { width: 720, height: 480 } } }
  doc.activeElement = doc.body
  doc.querySelectorAll = () => [button, readOnlyInput]
  doc.elementFromPoint = (x, y) => (y < 70 ? button : readOnlyInput)
  doc.createTreeWalker = () => ({ nextNode: () => null })
  const win = {
    location: { href: 'https://shop.example.test/checkout' },
    innerWidth: 720,
    innerHeight: 480,
    devicePixelRatio: 1,
    scrollX: 0,
    scrollY: 0,
    scrollMaxY: 1000,
    scrollBy(arg) { scrollCalls.push(['by', arg]) },
    scrollTo(arg) { scrollCalls.push(['to', arg]) },
    getComputedStyle() { return { display: 'block', visibility: 'visible', opacity: '1' } },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    Event: class { constructor(name) { this.name = name } },
    setTimeout,
  }
  actor.document = doc
  actor.contentWindow = win
  let authCalls = 0
  actor.sendQuery = async () => { authCalls++; return { authorized: true } }
  return { actor, button, readOnlyInput, win, scrollCalls, get clicks() { return clicks }, get authCalls() { return authCalls } }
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

function guardedOptions(guard) {
  return {
    guard,
    lease: { leaseId: 'lease-1', requestId: 'req-1', deadlineMs: Date.now() + 10000 },
    settleMs: 0,
    settle: { maxMs: 0 },
  }
}

test('guarded act rejects action.action fallback so navigate cannot bypass same-site guard', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const button = snap.interactiveElements.find(el => el.tag === 'button')
  const res = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { action: 'navigate', url: 'https://evil.other.test/phish', ref: button.ref },
      options: guardedOptions(guardFor(snap, button)),
    },
  })
  assert.equal(res.ok, false)
  assert.equal(res.refused, true)
  assert.equal(res.dispatchPhase, 'not-dispatched')
  assert.equal(f.win.location.href, 'https://shop.example.test/checkout')
  assert.equal(f.actor.actorPerformCalls, 0)
  assert.equal(f.authCalls, 0)
})

test('guarded act rejects legacy type action so read-only fields cannot be mutated', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const locked = snap.interactiveElements.find(el => el.tag === 'input')
  const res = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { type: 'type', ref: locked.ref, text: 'pwned' },
      options: guardedOptions(guardFor(snap, locked)),
    },
  })
  assert.equal(res.ok, false)
  assert.equal(res.refused, true)
  assert.equal(res.dispatchPhase, 'not-dispatched')
  assert.equal(f.readOnlyInput.value, 'locked')
  assert.equal(f.actor.actorPerformCalls, 0)
  assert.equal(f.authCalls, 0)
})

test('guarded act rejects action.action scroll bypass without scroll guard', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const button = snap.interactiveElements.find(el => el.tag === 'button')
  const res = await f.actor.receiveMessage({
    name: 'act',
    data: {
      action: { action: 'scroll', direction: 'down', amount: 'page', ref: button.ref },
      options: guardedOptions(guardFor(snap, button)),
    },
  })
  assert.equal(res.ok, false)
  assert.equal(res.dispatchPhase, 'not-dispatched')
  assert.deepEqual(f.scrollCalls, [])
  assert.equal(f.actor.actorPerformCalls, 0)
})

test('guarded navigate rejects credentialed or control-char URLs before authorizeAct and perform', async () => {
  for (const badUrl of [
    'https://user:pass\x40shop.example.test/next',
    'https://shop.example.test/next\n',
    'https://shop.example.test/' + 'a'.repeat(2100),
  ]) {
    const f = makeFixture()
    const snap = f.actor.snapshot()
    const res = await f.actor.receiveMessage({
      name: 'act',
      data: {
        action: { type: 'navigate', url: badUrl },
        options: guardedOptions(guardFor(snap)),
      },
    })
    assert.equal(res.ok, false, badUrl)
    assert.equal(res.refused, true, badUrl)
    assert.equal(res.dispatchPhase, 'not-dispatched', badUrl)
    assert.equal(f.actor.actorPerformCalls, 0, badUrl)
    assert.equal(f.authCalls, 0, badUrl)
    assert.equal(f.win.location.href, 'https://shop.example.test/checkout', badUrl)
  }
})

test('guarded act rejects unknown or missing action.type before perform with not-dispatched', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  const button = snap.interactiveElements.find(el => el.tag === 'button')
  for (const badAction of [
    { type: 'snapshot', ref: button.ref },
    { type: 'unknown-op', ref: button.ref },
    { ref: button.ref },
    'click',
  ]) {
    const res = await f.actor.receiveMessage({
      name: 'act',
      data: { action: badAction, options: guardedOptions(guardFor(snap, button)) },
    })
    assert.equal(res.ok, false)
    assert.equal(res.dispatchPhase, 'not-dispatched')
    assert.equal(f.actor.actorPerformCalls, 0)
    assert.equal(f.authCalls, 0)
  }
})

test('receiveMessage and direct act handle null or malformed envelopes cleanly', async () => {
  const f = makeFixture()
  const snap = f.actor.snapshot()
  await assert.rejects(f.actor.receiveMessage(null), /Unsupported browser agent actor message/)
  await assert.rejects(f.actor.receiveMessage(undefined), /Unsupported browser agent actor message/)
  await assert.rejects(
    f.actor.act(null, guardedOptions(guardFor(snap))),
    err => err.dispatchPhase === 'not-dispatched' && /Unsupported browser agent action/.test(err.message),
  )
  assert.equal(f.actor.actorPerformCalls, 0)
})
