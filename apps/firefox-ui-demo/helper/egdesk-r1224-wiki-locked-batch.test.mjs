import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'

const owner = 'egdesk-local'
const change = name => ({ topic: 'file.changed', owner, payload: { rootId: 'r1', relativePath: name, change: 'change' } })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const findFiles = (dir, name) => fs.readdirSync(dir, { recursive: true }).map(String).filter(file => path.basename(file) === name).map(file => path.join(dir, file))
function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wiki-locked-'))
  const wiki = createAgentWikiRuntime({ dataDir }), bus = createWorkflowEventBus(), locks = []
  t.after(() => { for (const db of locks) try { db.close() } catch {} bus.close(); wiki.close(); fs.rmSync(dataDir, { recursive: true, force: true }) })
  wiki.attachWorkflowEventBus(bus, { owner })
  bus.publish(change('first.md'))
  // As another program would: its own connection keeps the write lock.
  const lock = file => { const db = new DatabaseSync(file); locks.push(db); db.exec('BEGIN IMMEDIATE'); return () => { db.exec('ROLLBACK'); db.close() } }
  const stored = () => wiki.getStore().listEvents({ limit: 100 }).length
  return { dataDir, wiki, bus, lock, stored }
}
const metaLock = dir => findFiles(dir, '.agent-wiki-meta.sqlite')[0]
const storeFile = dir => fs.readdirSync(dir, { recursive: true }).map(String).filter(file => /\.sqlite$|\.db$/.test(file) && !file.includes('meta')).map(file => path.join(dir, file))[0]

for (const [what, fileOf] of [['the shared lock file', metaLock], ['the store itself', storeFile]]) {
  test(`events wait together while another program holds ${what}, and are all stored afterwards`, async t => {
    const { dataDir, bus, lock, stored } = setup(t)
    await bus.flush()
    assert.equal(stored(), 1)
    const release = lock(fileOf(dataDir))
    for (let i = 0; i < 40; i++) bus.publish(change(`f${i}.md`))
    let answered = false
    const flushed = bus.flush().then(() => { answered = true })
    const from = performance.now()
    await bus.flush({ postponed: false })
    assert.ok(performance.now() - from < 2000, `the program was held for ${Math.round(performance.now() - from)} ms`)
    await wait(400)
    assert.equal(answered, false, 'nothing is reported as stored while the lock is held')
    assert.equal(stored(), 1)
    release()
    await flushed
    assert.equal(stored(), 41)
    assert.equal(bus.stats().dropped, 0)
  })
}

test('stopping while the lock is held stays within its limit and counts what was not stored', async t => {
  const { dataDir, bus, lock } = setup(t)
  await bus.flush()
  lock(metaLock(dataDir))
  for (let i = 0; i < 40; i++) bus.publish(change(`f${i}.md`))
  const from = performance.now(), left = await bus.close({ drain: true }), took = performance.now() - from
  assert.equal(left, 40)
  assert.ok(took < 6000, `${Math.round(took)} ms`)
})

test('a lock that is released during the stop loses nothing', async t => {
  const { dataDir, bus, lock, stored } = setup(t)
  await bus.flush()
  const release = lock(metaLock(dataDir))
  for (let i = 0; i < 40; i++) bus.publish(change(`f${i}.md`))
  setTimeout(release, 700)
  assert.equal(await bus.close({ drain: true }), 0)
  assert.equal(stored(), 41)
})

test('events kept for later never grow past the queue: the oldest go, counted', async t => {
  const bus = createWorkflowEventBus({ maxQueue: 4 }), got = []
  t.after(() => bus.close())
  let ready = false
  bus.subscribe({ owner, topics: ['file.changed'], batch: 4 }, events => { if (!ready) return false; got.push(...events.map(event => event.payload.relativePath)) })
  for (const name of ['a', 'b', 'c']) bus.publish(change(name))
  await bus.flush({ postponed: false })
  for (const name of ['d', 'e', 'f']) bus.publish(change(name))
  ready = true
  await bus.flush()
  assert.deepEqual(got, ['c', 'd', 'e', 'f'])
  assert.equal(bus.stats().dropped, 2)
})
