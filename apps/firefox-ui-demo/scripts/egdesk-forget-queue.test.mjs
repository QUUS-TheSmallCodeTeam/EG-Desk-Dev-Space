import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import * as FQ from '../overlay/resources/EGDeskForgetQueue.sys.mjs'

const js = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const rig = (send, initial = []) => {
  const timers = []; const saved = []
  const q = FQ.createForgetQueue({ send, load: () => initial, save: l => saved.push(l),
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t }, clearTimer: t => { t.live = false } })
  const fire = async () => { const t = timers.find(x => x.live); t.live = false; await t.fn() }
  return { q, timers, saved, fire }
}
const settle = () => new Promise(r => setImmediate(r))

function surfaceQueue(raw) {
  const start = js.indexOf('    let forgetQueueModule = null, forgetQueueInstance = null;')
  const end = js.indexOf('\n    };', start)
  assert.ok(start >= 0 && end > start)
  const f = { raw, reads: 0, creates: 0, sent: [], writes: [] }
  const prefs = {
    getStringPref(key, fallback) {
      assert.equal(key, FQ.FORGET_QUEUE_PREF); f.reads++
      if (f.unreadable) throw Error('pref unavailable')
      return f.raw === undefined ? fallback : f.raw
    },
    setStringPref(key, value) { f.writes.push(value); f.raw = value },
    prefHasUserValue: () => f.raw !== undefined,
    clearUserPref() { f.writes.push(null); f.raw = undefined },
  }
  const module = { ...FQ, createForgetQueue(options) {
    f.creates++; f.hooks = options
    if (f.failCreate) throw Error('constructor unavailable')
    return FQ.createForgetQueue(options)
  } }
  f.get = compileFunction(js.slice(start, end + 7) + '\nreturn ForgetQueue',
    ['ChromeUtils', 'servicesRef', 'boardForgetWaits', 'fetchJson', 'window'])(
    { importESModule: () => module }, () => ({ prefs }), new Map(),
    async (path, options) => { assert.equal(path, '/chat/conversation/forget'); f.sent.push(JSON.parse(options.body).clientThreadId) },
    { setTimeout() { throw Error('unexpected timer') }, clearTimeout() {} })
  return f
}

test('surface: failed initial reads cannot seed, write, or send from a cached empty queue; retry reads the latest pref', async () => {
  const f = surfaceQueue('["old"]'); f.unreadable = true
  assert.throws(() => f.get().enqueue('new'), /pref unavailable/)
  assert.throws(() => f.get().resume(), /pref unavailable/)
  assert.equal(f.creates, 0); assert.deepEqual(f.sent, []); assert.deepEqual(f.writes, [])
  f.unreadable = false; f.raw = '["latest","next"]'
  const q = f.get(); assert.equal(f.reads, 3); assert.equal(f.get(), q); assert.equal(f.creates, 1)
  assert.deepEqual(q.pending(), ['latest', 'next']); assert.deepEqual(f.sent, [])
  await q.resume(); assert.deepEqual(f.sent, ['latest', 'next']); assert.deepEqual(q.pending(), [])
})

test('surface: only an absent pref or a real empty list permits an empty start; failed construction is retried', async () => {
  for (const raw of ['broken', '{}', 'null', '[null,3,""]', null, []]) {
    const f = surfaceQueue(raw)
    assert.throws(() => f.get().enqueue('new')); assert.equal(f.creates, 0)
    assert.deepEqual(f.sent, []); assert.deepEqual(f.writes, [])
  }
  for (const raw of [undefined, '[]', ' [  ] ']) {
    const f = surfaceQueue(raw); f.failCreate = true
    assert.throws(() => f.get(), /constructor unavailable/); f.failCreate = false
    const q = f.get(); assert.equal(f.creates, 2); assert.equal(f.get(), q); assert.deepEqual(q.pending(), [])
    assert.equal(q.enqueue('new'), true); await settle()
    assert.deepEqual(f.sent, ['new']); assert.deepEqual(f.writes, ['["new"]', null])
  }
})

test('surface: an unreadable refresh is not an empty pref, and no new send starts before a good read', async () => {
  const f = surfaceQueue('["a","b"]'), q = f.get()
  f.unreadable = true; assert.throws(() => f.hooks.load(), /pref unavailable/)
  assert.throws(() => f.hooks.save([])); assert.throws(() => f.hooks.save(['new']))
  await assert.rejects(f.hooks.send('new')); assert.deepEqual(f.sent, []); assert.deepEqual(f.writes, [])
  assert.equal(f.get(), q); assert.deepEqual(q.pending(), ['a', 'b'])
  f.unreadable = false; f.raw = '["a","b","c"]'; assert.deepEqual(f.hooks.load(), ['a', 'b', 'c'])
  f.raw = '[]'; assert.deepEqual(f.hooks.load(), []); assert.equal(f.creates, 1)
  await f.hooks.send('new'); assert.deepEqual(f.sent, ['new'])
})

test('forgets go one at a time, in order, each awaited', async () => {
  const log = []; let inflight = 0, max = 0
  const { q, saved } = rig(async id => { inflight++; max = Math.max(max, inflight); log.push(id); await settle(); inflight--; })
  for (const id of ['a', 'b', 'c']) q.enqueue(id)
  q.enqueue('a') // duplicate ignored
  while (!q.idle()) await settle()
  assert.deepEqual(log, ['a', 'b', 'c']); assert.equal(max, 1)
  assert.deepEqual(q.pending(), []); assert.deepEqual(saved.at(-1), [])
})

test('network and 5xx errors retry with growing backoff; the head blocks the rest', async () => {
  const log = []; let fails = 3
  const { q, timers, fire } = rig(async id => { log.push(id); if (id === 'a' && fails-- > 0) throw Object.assign(new Error('x'), fails === 2 ? {} : { status: 503 }) })
  q.enqueue('a'); q.enqueue('b')
  await settle()
  assert.deepEqual(log, ['a']); assert.equal(timers[0].ms, 1000)
  await fire(); await settle(); assert.equal(timers[1].ms, 2000)
  await fire(); await settle(); assert.equal(timers[2].ms, 4000)
  await fire(); await settle()
  assert.deepEqual(log, ['a', 'a', 'a', 'a', 'b']); assert.deepEqual(q.pending(), [])
})

test('a non-retryable 4xx drops the id and moves on', async () => {
  const log = []
  const { q } = rig(async id => { log.push(id); if (id === 'a') throw Object.assign(new Error('bad'), { status: 400 }) })
  q.enqueue('a'); q.enqueue('b'); while (!q.idle()) await settle()
  assert.deepEqual(log, ['a', 'b']); assert.deepEqual(q.pending(), [])
})

test('pending ids are persisted and a new queue resumes them', async () => {
  const a = rig(async () => { throw new Error('down') })
  a.q.enqueue('x'); a.q.enqueue('y'); await settle()
  assert.deepEqual(a.saved.at(-1), ['x', 'y'])
  const log = []
  const b = rig(async id => { log.push(id) }, a.saved.at(-1))
  assert.deepEqual(b.q.pending(), ['x', 'y']); assert.deepEqual(log, [])
  await b.q.resume()
  assert.deepEqual(log, ['x', 'y']); assert.deepEqual(b.saved.at(-1), [])
})

test('resume brings a waiting retry forward; garbage persisted state is ignored', async () => {
  let down = true; const log = []
  const { q, timers } = rig(async id => { if (down) throw new Error('down'); log.push(id) })
  q.enqueue('a'); await settle(); down = false
  await q.resume(); assert.deepEqual(log, ['a']); assert.equal(timers[0].live, false)
  assert.deepEqual(FQ.parsePending('not json'), []); assert.deepEqual(FQ.parsePending('{"a":1}'), [])
  assert.deepEqual(FQ.parsePending('["a","a",3,""]'), ['a'])
})

test('the surface routes deleteThread through the queue', () => {
  assert.match(js, /EGDeskForgetQueue\.sys\.mjs/)
  assert.doesNotMatch(js, /void fetchJson\('\/chat\/conversation\/forget'/)
  assert.match(js, /ForgetQueue\(\)\.enqueue\(ChatState\.clientThreadBinding\(thread\)\)/)
})

test('status 0 or none (no response) is retryable; a 4xx is not', () => {
  assert.equal(FQ.retryable({ status: 0 }), true); assert.equal(FQ.retryable(new Error('x')), true)
  assert.equal(FQ.retryable({ status: 502 }), true); assert.equal(FQ.retryable({ status: 404 }), false)
})

// Each window owns its sends, but all windows persist to the same v1 list.
function sharedPref(initial = []) {
  let stored = [...initial]
  const requests = [], writes = [], timers = new Set()
  function open(send, canWrite = () => true) {
    return FQ.createForgetQueue({
      load: () => [...stored], save: ids => { if (!canWrite()) throw Error('unavailable'); writes.push([...ids]); stored = [...ids] },
      send: id => { requests.push(id); return send(id) },
      setTimer: (fn, ms) => { const t = { fn, ms }; timers.add(t); return t }, clearTimer: t => timers.delete(t),
    })
  }
  return { open, requests, writes, timers, read: () => [...stored] }
}

test('a full queue keeps both the in-flight head and every unsent successor until a slot opens', async () => {
  const ids = Array.from({ length: FQ.FORGET_QUEUE_MAX }, (_, i) => `p${i}`)
  const pref = sharedPref(ids), first = Promise.withResolvers(), second = Promise.withResolvers()
  const q = pref.open(id => id === 'p0' ? first.promise : second.promise)
  const running = q.resume()
  const accepted = q.enqueue('tail')
  assert.equal(q.enqueue('p0'), true)
  first.resolve(); await settle()
  assert.deepEqual(pref.requests, ['p0', 'p1'])
  assert.equal(accepted, false)
  assert.deepEqual(pref.read(), ids.slice(1))
  assert.equal(q.enqueue('tail'), true)
  const rest = [...ids.slice(1), 'tail']
  assert.deepEqual(q.pending(), rest); assert.deepEqual(pref.read(), rest)
  assert.ok(pref.writes.every(list => list.length <= FQ.FORGET_QUEUE_MAX))
  q.stop(); second.resolve(); await running
  assert.equal(pref.timers.size, 0); assert.deepEqual(pref.read(), rest.slice(1))
})

for (const status of [200, 404]) {
  test(`late ${status} settles only its own id; a sibling window's retry survives restart`, async () => {
    const pref = sharedPref(), gate = Promise.withResolvers()
    const a = pref.open(() => gate.promise), b = pref.open(async () => { throw { status: 503 } })
    a.enqueue('a'); b.enqueue('b'); await settle()
    const before = pref.read()
    if (status === 200) gate.resolve(); else gate.reject({ status })
    await settle()
    assert.deepEqual(pref.read(), ['b']); assert.deepEqual(before, ['a', 'b'])
    assert.deepEqual(pref.requests, ['a', 'b']); assert.equal(pref.timers.size, 1)
    assert.deepEqual(a.pending(), []); assert.deepEqual(b.pending(), ['b'])
    a.stop(); b.stop(); assert.equal(pref.timers.size, 0)
    await pref.open(async () => {}).resume()
    assert.deepEqual(pref.requests, ['a', 'b', 'b']); assert.deepEqual(pref.read(), [])
  })
}

test('a stale window does not replay an acknowledged head or resurrect it on a later enqueue', async () => {
  const pref = sharedPref(['a', 'b']), gate = Promise.withResolvers()
  const a = pref.open(id => id === 'a' ? gate.promise : Promise.resolve()), b = pref.open(async () => {})
  const late = a.resume(); await b.resume()
  assert.deepEqual(pref.read(), [])
  const later = Promise.withResolvers(), c = pref.open(() => later.promise)
  c.enqueue('c'); gate.resolve(); await late
  assert.deepEqual(pref.requests, ['a', 'a', 'b', 'c'])
  assert.deepEqual(pref.read(), ['c'])
  a.enqueue('d'); await settle(); assert.deepEqual(pref.read(), ['c'])
  later.resolve(); await settle(); assert.deepEqual(pref.read(), [])
  assert.deepEqual(pref.requests, ['a', 'a', 'b', 'c', 'd'])
})

test('an in-memory-only request cannot settle an independently persisted id after a save failure', async () => {
  const pref = sharedPref(), gate = Promise.withResolvers()
  let writable = false
  const a = pref.open(() => gate.promise, () => writable)
  const b = pref.open(async () => { throw { status: 503 } })
  a.enqueue('a'); assert.deepEqual(pref.read(), [])
  writable = true
  b.enqueue('a'); await settle(); assert.deepEqual(pref.read(), ['a'])
  gate.resolve(); await settle()
  assert.deepEqual(pref.read(), ['a']); assert.deepEqual(b.pending(), ['a'])
  assert.deepEqual(pref.requests, ['a', 'a'])
  b.stop()
})

for (const status of [200, 404]) {
  for (const fault of ['save', 'load', 'afterCommit', 'ack', 'reenter', 'peerResume']) {
    test(`forget keeps the remaining FIFO across ${fault} and a ${status} head response`, async () => {
      let ids = [], broken = true, nested = false
      const gate = Promise.withResolvers(), sent = []
      const hooks = { load() {
        if (fault === 'load' && broken) throw Error('unreadable')
        return [...ids]
      }, setTimer: () => 1, clearTimer() {} }
      const peer = FQ.createForgetQueue({ ...hooks, save: list => { ids = [...list] },
        send: async id => { sent.push(`peer:${id}`); throw { status: 503 } } })
      const q = FQ.createForgetQueue({ ...hooks, save(list) {
        if (fault === 'save' && broken) throw Error('not saved')
        if (fault === 'ack' && !broken && list.length === 1) { broken = true; throw Error('no ACK write') }
        ids = [...list]
        if (fault === 'afterCommit' && broken) throw Error('already saved')
        if (!nested && (fault === 'reenter' || fault === 'peerResume')) {
          nested = true
          if (fault === 'reenter') q.enqueue('b')
          else { peer.enqueue('b'); void q.resume() }
        }
      }, send: async id => {
        sent.push(id)
        if (id === 'a') return gate.promise
        if (fault !== 'ack') throw { status: 503 }
      } })
      q.enqueue('a')
      if (!nested) q.enqueue('b')
      if (fault === 'save' || fault === 'load') q.enqueue('c')
      broken = false
      if (status === 200) gate.resolve(); else gate.reject({ status })
      await settle()
      const rest = fault === 'ack' ? [] : fault === 'save' || fault === 'load' ? ['b', 'c'] : ['b']
      assert.deepEqual(ids, rest)
      assert.deepEqual(sent, fault === 'peerResume' ? ['peer:b', 'a'] : ['a', 'b'])
      assert.deepEqual(q.pending(), fault === 'peerResume' ? [] : rest)
      q.stop(); peer.stop()
      const restarted = []
      await FQ.createForgetQueue({ ...hooks, save: list => { ids = list }, send: async id => restarted.push(id) }).resume()
      assert.deepEqual(restarted, rest); assert.deepEqual(ids, [])
    })
  }
}

test('a recovered pref can flush outstanding work on 503 or explicit resume without resending an ACK', async () => {
  for (const retry of [false, true]) {
    let ids = [], writable = true
    const gate = Promise.withResolvers(), sent = []
    const q = FQ.createForgetQueue({ load: () => [...ids],
      save(list) { if (!writable) throw Error('unavailable'); ids = [...list] },
      send(id) { sent.push(id); return gate.promise }, setTimer: () => 1, clearTimer() {} })
    writable = !retry
    q.enqueue('a')
    writable = retry
    if (retry) gate.reject({ status: 503 }); else gate.resolve()
    await settle()
    if (!retry) {
      assert.deepEqual(ids, ['a'])
      ids.push('peer'); writable = true
      await q.resume()
    }
    assert.deepEqual(ids, retry ? ['a'] : ['peer'])
    assert.deepEqual(sent, ['a'])
    q.stop()
  }
})

test('a failed cleanup of an old id cannot consume a newly admitted retry of that id', async () => {
  for (const status of [200, 404]) for (const retry of [503, 429]) {
    const pref = sharedPref(), first = Promise.withResolvers(), next = Promise.withResolvers()
    let writable = true
    const q = pref.open(() => pref.requests.length === 1 ? first.promise : next.promise, () => writable)
    assert.equal(q.enqueue('a'), true)
    writable = false
    if (status === 200) first.resolve(); else first.reject({ status })
    await settle()
    assert.deepEqual(q.pending(), []); assert.deepEqual(pref.read(), ['a'])
    assert.equal(q.enqueue('a'), true)
    writable = true
    next.reject({ status: retry }); await settle()
    assert.deepEqual(q.pending(), ['a']); assert.deepEqual(pref.read(), ['a'])
    const [timer] = pref.timers
    assert.equal(timer.ms, 1000)
    pref.timers.delete(timer); timer.fn(); await settle()
    assert.deepEqual(pref.requests, ['a', 'a', 'a'])
    assert.deepEqual([...pref.timers].map(t => t.ms), [2000])
    assert.ok(pref.writes.every(list => list.includes('a')))
    q.stop()
    await pref.open(async () => {}).resume()
    assert.deepEqual(pref.requests, ['a', 'a', 'a', 'a']); assert.deepEqual(pref.read(), [])
  }
})

test('a late ACK after a peer settled the head saves local successors before their first reply', async () => {
  for (const status of [200, 404]) for (const foreign of [false, true]) {
    const pref = sharedPref(['x']), first = Promise.withResolvers(), waiting = Promise.withResolvers()
    let writable = false
    const atSend = []
    const a = pref.open(id => {
      if (id === 'x') return first.promise
      atSend.push(pref.read())
      return waiting.promise
    }, () => writable)
    const b = pref.open(id => id === 'x' ? Promise.resolve() : waiting.promise)
    const running = a.resume(), peer = b.resume()
    a.enqueue('b'); a.enqueue('c')
    assert.deepEqual(pref.read(), ['x']); assert.deepEqual(a.pending(), ['x', 'b', 'c'])
    writable = true
    await peer
    if (foreign) b.enqueue('d')
    if (status === 200) first.resolve(); else first.reject({ status })
    await settle()
    const rest = foreign ? ['d', 'b', 'c'] : ['b', 'c']
    const sent = foreign ? ['x', 'x', 'd', 'b'] : ['x', 'x', 'b']
    assert.deepEqual(pref.requests, sent); assert.deepEqual(a.pending(), ['b', 'c'])
    assert.deepEqual(pref.read(), rest)
    assert.deepEqual(atSend, [rest])
    a.stop(); b.stop()
    await pref.open(async () => {}).resume()
    assert.deepEqual(pref.requests, [...sent, ...rest]); assert.deepEqual(pref.read(), [])
    waiting.resolve(); await running
    assert.deepEqual(pref.read(), [])
  }
})

for (const tail of [['b'], ['b', 'c']]) {
  test(`an observer throwing after saving a replacement and ${tail.join(',')} cannot reverse FIFO on restart`, async () => {
    for (const ack of [200, 404]) for (const retry of [503, 429, null]) for (const unavailable of [false, true]) {
      const first = Promise.withResolvers(), next = Promise.withResolvers(), sent = [], timers = []
      let disk = [], fault = '', unreadable = false
      const store = {
        load() {
          if (unreadable) throw Error('unreadable')
          return [...disk]
        },
        save(ids) {
          if (fault === 'before') throw Error('not written')
          disk = [...ids]
          if (fault === 'after') { unreadable = unavailable; throw Error('observer failed') }
        },
      }
      const q = FQ.createForgetQueue({ ...store, setTimer(fn, ms) { timers.push(ms); return 1 }, clearTimer() {},
        send(id) { sent.push(id); return sent.length === 1 ? first.promise : next.promise } })
      assert.ok(q.enqueue('a'))
      fault = 'before'
      if (ack === 200) first.resolve(); else first.reject({ status: ack })
      await settle()
      assert.deepEqual(q.pending(), []); assert.deepEqual(disk, ['a'])
      assert.ok(q.enqueue('a'))
      fault = 'after'
      for (const id of tail) { assert.ok(q.enqueue(id)); unreadable = false }
      const expected = ['a', ...tail]
      assert.deepEqual(disk, expected)
      fault = ''
      if (retry === null) {
        next.resolve(); await settle()
        assert.deepEqual(sent, ['a', ...expected]); assert.deepEqual(timers, [])
        assert.deepEqual(q.pending(), [])
        // Without readback the tail is indistinguishable from an independent peer write.
        assert.deepEqual(disk, unavailable ? tail : [])
        q.stop(); continue
      }
      next.reject({ status: retry }); await settle()
      assert.deepEqual(sent, ['a', 'a']); assert.deepEqual(timers, [1000])
      assert.deepEqual(q.pending(), expected); assert.deepEqual(disk, expected)
      q.stop()
      const restarted = []
      await FQ.createForgetQueue({ ...store, send: async id => restarted.push(id) }).resume()
      assert.deepEqual(restarted, expected); assert.deepEqual(disk, [])
    }
  })
}

test('unreadable replacement save cannot claim an independently persisted successor', async () => {
  let disk = [], offline = false, unreadable = false, blockRead = false
  const first = Promise.withResolvers(), next = Promise.withResolvers(), sent = []
  const load = () => { if (unreadable) throw Error('read'); return [...disk] }
  const q = FQ.createForgetQueue({ load,
    save(ids) {
      if (offline) { unreadable = blockRead; throw Error('offline') }
      disk = [...ids]
    },
    send(id) { sent.push(id); return sent.length === 1 ? first.promise : next.promise },
  })
  const peer = FQ.createForgetQueue({ load, save: ids => { disk = [...ids] },
    send: async () => { throw { status: 503 } }, setTimer: () => 1, clearTimer() {} })
  q.enqueue('a'); offline = true; first.resolve(); await settle()
  q.enqueue('a'); blockRead = true; q.enqueue('b'); unreadable = false
  peer.enqueue('b'); await settle()
  offline = false; next.resolve(); await settle()
  assert.deepEqual(sent, ['a', 'a', 'b']); assert.deepEqual(q.pending(), [])
  assert.deepEqual(peer.pending(), ['b']); assert.deepEqual(disk, ['b'])
  q.stop(); peer.stop()
})

test('a sibling window still sends and retains a fresh delete after another window failed to clear its stale ACK', async () => {
  let disk = [], aWriteFails = false
  const load = () => [...disk]
  const sentA = [], sentB = []
  const qA = FQ.createForgetQueue({
    load,
    save(ids) { if (aWriteFails) throw Error('disk busy'); disk = [...ids] },
    send: async id => { sentA.push(id) },
    setTimer: () => 1,
    clearTimer() {},
  })
  const bReply = Promise.withResolvers()
  const qB = FQ.createForgetQueue({
    load,
    save(ids) { disk = [...ids] },
    send: id => { sentB.push(id); return bReply.promise },
    setTimer: () => 2,
    clearTimer() {},
  })
  // Window A deletes 'a', gets 200, but clearing 'a' from shared pref fails (stale 'a' remains on disk).
  qA.enqueue('a')
  aWriteFails = true
  await settle()
  assert.deepEqual(sentA, ['a'])
  assert.deepEqual(disk, ['a'])
  // Window B creates and deletes a fresh 'a'; stale pref entry must NOT suppress B's local send.
  assert.equal(qB.enqueue('a'), true)
  await settle()
  assert.deepEqual(sentB, ['a'])
  assert.deepEqual(qB.pending(), ['a'])
  // Window A later recovers and clears its stale ACK; B still owns and finishes its delete.
  aWriteFails = false
  await qA.resume()
  assert.deepEqual(sentA, ['a'])
  assert.deepEqual(qB.pending(), ['a'])
  bReply.resolve()
  await settle()
  assert.deepEqual(qB.pending(), [])
  qA.stop(); qB.stop()
})
