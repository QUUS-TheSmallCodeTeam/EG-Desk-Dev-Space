// V3F (2026-12-15): two windows forget the same room and the first window's ACK clears the shared id while the second window's
// follow-up forget is still waiting for the room's last writes. The follow-up must be in the shared pref before its request leaves,
// so a restarted window picks it up if the second window dies before the reply. (File name is a temporary name.)
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import * as FQ from '../overlay/resources/EGDeskForgetQueue.sys.mjs'

const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const settle = () => new Promise(r => setImmediate(r))

// One shared pref; each window's send can be gated like the surface's wait for the room's last writes.
function windows() {
  let disk = []
  const writes = [], requests = []
  const open = (label, { gate = null, reply = () => Promise.resolve() } = {}) => FQ.createForgetQueue({
    load: () => [...disk],
    save: ids => { disk = [...ids]; writes.push([label, [...ids]]) },
    send: async (id, beforeRequest) => {
      if (gate) await gate.promise
      beforeRequest?.()
      requests.push([label, id, [...disk]])
      return reply(id)
    },
    setTimer: () => 1, clearTimer() {},
  })
  return { open, writes, requests, read: () => [...disk] }
}

for (const crash of [false, true]) {
  test(`a follow-up covered by a peer's id is saved before its request after the peer's ACK clears it${crash ? '; a restart resumes it' : ''}`, async () => {
    const w = windows()
    const aReply = Promise.withResolvers(), bGate = Promise.withResolvers(), bReply = Promise.withResolvers()
    const A = w.open('A', { reply: () => aReply.promise })
    const B = w.open('B', { gate: bGate, reply: () => bReply.promise })
    A.enqueue('a'); await settle()
    assert.deepEqual(w.read(), ['a']); assert.deepEqual(w.requests, [['A', 'a', ['a']]])
    // B deletes the same room while A's id is in the pref: B queues it locally (8ea114c3: only local pending suppresses).
    assert.equal(B.enqueue('a'), true); await settle()
    assert.deepEqual(B.pending(), ['a'])
    // A's ACK arrives first and clears the shared id.
    aReply.resolve(); await settle()
    assert.deepEqual(w.read(), []); assert.deepEqual(A.pending(), [])
    // B's last writes finish: its follow-up is written to the pref before the request leaves.
    bGate.resolve(); await settle()
    assert.deepEqual(w.requests.at(-1), ['B', 'a', ['a']])
    assert.deepEqual(w.read(), ['a'])
    if (crash) {
      B.stop() // B dies with its request unanswered
      const R = w.open('R')
      await R.resume(); await settle()
      assert.deepEqual(w.requests.at(-1), ['R', 'a', ['a']])
      assert.deepEqual(w.read(), []); assert.deepEqual(R.pending(), [])
    } else {
      bReply.resolve(); await settle()
      assert.deepEqual(B.pending(), []); assert.deepEqual(w.read(), [])
      assert.deepEqual(w.writes.at(-1), ['B', []])
      assert.deepEqual(w.requests.map(([label, id]) => label + ':' + id), ['A:a', 'B:a'])
    }
  })
}

test('the re-save before a request is a no-op for a saved head, after stop, and for a stale caller', async () => {
  const w = windows(), gate = Promise.withResolvers()
  let hold
  const q = FQ.createForgetQueue({
    load: () => w.read(), save: ids => { w.writes.push(['Q', [...ids]]) },
    send: (id, beforeRequest) => { hold = beforeRequest; return gate.promise },
    setTimer: () => 1, clearTimer() {},
  })
  q.enqueue('x'); await settle()
  const before = w.writes.length
  hold() // head not covered by a peer: it was saved by enqueue's own write (or its in-memory copy is kept), nothing to redo
  q.stop(); hold()
  assert.equal(w.writes.length, before)
})

test('surface: the forget request leaves only after the room\'s last writes and the re-save, in that order', async () => {
  const start = js.indexOf('    let forgetQueueModule = null, forgetQueueInstance = null;')
  const end = js.indexOf('\n    };', start)
  assert.ok(start >= 0 && end > start)
  const order = [], waits = new Map(), wait = Promise.withResolvers()
  let hooks
  const prefs = { getStringPref: () => '[]', setStringPref() {}, prefHasUserValue: () => false, clearUserPref() {} }
  const module = { ...FQ, createForgetQueue(options) { hooks = options; return FQ.createForgetQueue(options) } }
  const get = compileFunction(js.slice(start, end + 7) + '\nreturn ForgetQueue',
    ['ChromeUtils', 'servicesRef', 'boardForgetWaits', 'fetchJson', 'window'])(
    { importESModule: () => module }, () => ({ prefs }), waits,
    async (path, options) => { order.push('request:' + JSON.parse(options.body).clientThreadId) },
    { setTimeout() { throw Error('unexpected timer') }, clearTimeout() {} })
  get()
  waits.set('room', wait.promise.then(() => order.push('last write')))
  const sent = hooks.send('room', () => order.push('re-save'))
  await settle(); assert.deepEqual(order, [])
  wait.resolve(); await sent
  assert.deepEqual(order, ['last write', 're-save', 'request:room'])
})
