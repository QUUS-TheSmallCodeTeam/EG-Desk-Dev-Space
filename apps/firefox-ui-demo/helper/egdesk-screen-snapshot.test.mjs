import test from 'node:test'
import assert from 'node:assert/strict'
import { clampScreenSnapshot, createScreenSnapshotStore, createScreenSnapshotHttp, screenMapEnabled, SCREEN_SNAPSHOT_LIMITS as L } from './egdesk-screen-snapshot.mjs'

const sample = { reason: 'turn', capturedAt: 5, viewport: { width: 1200, height: 800 }, activeBoard: 'A', windows: [{ id: 'w1', kind: 'chat', title: 'T', rect: { x: 1, y: 2, width: 3, height: 4 }, z: 7, selected: true }], panels: ['chat'], testids: [{ testid: 'a', label: 'b' }] }
const mkRes = () => ({ status: null, body: null })
const send = (res, status, body) => { res.status = status; res.body = body }
const mk = (on, extra = {}) => {
  const store = createScreenSnapshotStore({ enabled: () => on, now: () => 99 })
  const events = []
  const handle = createScreenSnapshotHttp({ store, send, readBody: async req => req.body, broadcast: e => events.push(e), ...extra })
  return { store, handle, events }
}
const call = async (h, method, path, body) => { const res = mkRes(); const handled = await h.handle({ method, body }, res, new URL(path, 'http://x')); return { handled, res } }

test('flag parsing: only "on"', () => {
  assert.equal(screenMapEnabled({ EGDESK_SCREEN_MAP: 'on' }), true)
  assert.equal(screenMapEnabled({ EGDESK_SCREEN_MAP: '1' }), false)
  assert.equal(screenMapEnabled({}), false)
})
test('off: 404 for GET and POST, nothing kept', async () => {
  const h = mk(false)
  assert.equal((await call(h, 'POST', '/v1/screen/snapshot', sample)).res.status, 404)
  assert.equal((await call(h, 'GET', '/v1/screen/snapshot')).res.status, 404)
  assert.equal(h.store.get(), null)
})
test('other paths are not handled', async () => assert.equal((await call(mk(true), 'GET', '/v1/state')).handled, false))
test('on: no snapshot yet 404, then latest only', async () => {
  const h = mk(true)
  assert.equal((await call(h, 'GET', '/v1/screen/snapshot')).res.status, 404)
  assert.equal((await call(h, 'POST', '/v1/screen/snapshot', sample)).res.status, 200)
  await call(h, 'POST', '/v1/screen/snapshot', { ...sample, activeBoard: 'B' })
  const got = (await call(h, 'GET', '/v1/screen/snapshot')).res
  assert.equal(got.status, 200)
  assert.equal(got.body.snapshot.activeBoard, 'B')
  assert.equal(got.body.snapshot.receivedAt, 99)
  assert.equal(got.body.snapshot.windows[0].selected, true)
})
test('bad body 400; wrong method 405', async () => {
  const h = mk(true)
  assert.equal((await call(h, 'POST', '/v1/screen/snapshot', 'x')).res.status, 400)
  assert.equal((await call(h, 'POST', '/v1/screen/snapshot', [1])).res.status, 400)
  assert.equal((await call(h, 'PUT', '/v1/screen/snapshot', sample)).res.status, 405)
})
test('limits: counts and text are clamped, control chars removed', () => {
  const big = { windows: Array.from({ length: 500 }, (_, i) => ({ id: 'w' + i, title: 'x'.repeat(1000) + '\n' })), panels: Array.from({ length: 99 }, (_, i) => 'p' + i),
    testids: Array.from({ length: 999 }, (_, i) => ({ testid: 't' + i, label: 'l'.repeat(999) })), viewport: { width: 1, height: 2 } }
  const c = clampScreenSnapshot(big)
  assert.equal(c.windows.length, L.windows); assert.equal(c.panels.length, L.panels); assert.equal(c.testids.length, L.testids)
  assert.equal(c.windows[0].title.length, L.text); assert.equal(c.testids[0].label.length, L.text)
  assert.equal(c.truncated, true)
  assert.ok(JSON.stringify(c).length < L.bodyBytes)
})
test('refresh=1 asks the overlay and returns the fresh one; times out to the latest', async () => {
  const h = mk(true)
  await call(h, 'POST', '/v1/screen/snapshot', { ...sample, activeBoard: 'old' })
  const pending = call(h, 'GET', '/v1/screen/snapshot?refresh=1')
  await new Promise(r => setImmediate(r))
  assert.deepEqual(h.events.map(e => e.type), ['screen.snapshot.request'])
  h.store.put({ ...sample, activeBoard: 'new' })
  assert.equal((await pending).res.body.snapshot.activeBoard, 'new')
  const slow = mk(true, { waitMs: 5 })
  await call(slow, 'POST', '/v1/screen/snapshot', { ...sample, activeBoard: 'kept' })
  assert.equal((await call(slow, 'GET', '/v1/screen/snapshot?refresh=1')).res.body.snapshot.activeBoard, 'kept')
})
