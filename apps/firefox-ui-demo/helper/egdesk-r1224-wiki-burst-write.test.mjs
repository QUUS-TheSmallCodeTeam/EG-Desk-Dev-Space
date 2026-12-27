import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'

const owner = 'egdesk-local'
const change = name => ({ topic: 'file.changed', owner, payload: { rootId: 'r1', relativePath: name, change: 'change' } })
function setup(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wiki-burst-'))
  const wiki = createAgentWikiRuntime({ dataDir }), bus = createWorkflowEventBus()
  t.after(() => { bus.close(); wiki.close(); fs.rmSync(dataDir, { recursive: true, force: true }) })
  wiki.attachWorkflowEventBus(bus, { owner })
  return { dataDir, wiki, bus, epochFile: path.join(wiki.rootDir, 'state-epoch.json') }
}
// Each publication of state-epoch.json is one wait for the disk.
function onPublish(t, file, hook = () => {}) {
  const rename = fs.renameSync, seen = []
  fs.renameSync = (from, to) => { if (to === file) { seen.push(to); hook(seen.length) } return rename(from, to) }
  t.after(() => { fs.renameSync = rename })
  return seen
}

test('events that arrive together are written together, each with its own epoch and in order', async t => {
  const { wiki, bus, epochFile } = setup(t), writes = onPublish(t, epochFile), before = wiki.getStateEpoch().stateEpoch
  // One per callback, as the folder watch reports them.
  await Promise.all(Array.from({ length: 20 }, (_, i) => new Promise(resolve => setTimeout(() => { bus.publish(change(`f${i}.md`)); resolve() }, 0))))
  await bus.flush()
  assert.ok(writes.length <= 3, `${writes.length} writes for 20 events`)
  const events = wiki.getStore().listEvents({ limit: 100 }), byName = new Map(events.map(event => [event.title, event]))
  assert.equal(events.length, 20)
  assert.deepEqual(Array.from({ length: 20 }, (_, i) => byName.get(`파일 변경: f${i}.md`)?.provenance.observedEpoch), Array.from({ length: 20 }, (_, i) => before + 1 + i))
  assert.equal(wiki.getStateEpoch().stateEpoch, before + 20)
  const saved = JSON.parse(fs.readFileSync(epochFile, 'utf8'))
  assert.equal(saved.stateEpoch, before + 20)
  assert.equal(Object.keys(saved.entryEpochs).length, 20)
})

test('other work gets its turn between two writes of a long queue', async t => {
  const { bus, epochFile } = setup(t), order = []
  onPublish(t, epochFile, () => { order.push('write'); setImmediate(() => order.push('other')) })
  for (let i = 0; i < 80; i++) bus.publish(change(`f${i}.md`))
  await bus.flush()
  assert.deepEqual(order.slice(0, 5), ['write', 'other', 'write', 'other', 'write'])
})

test('one event that cannot be stored does not take the others with it', async t => {
  const { wiki, bus, epochFile } = setup(t)
  // The write for all of them fails, then the one for the second event.
  onPublish(t, epochFile, n => { if (n === 1 || n === 3) throw Object.assign(new Error('full'), { code: 'ENOSPC' }) })
  for (const name of ['a.md', 'b.md', 'c.md']) bus.publish(change(name))
  await bus.flush()
  assert.deepEqual(wiki.getStore().listEvents({ limit: 10 }).map(event => event.title).sort(), ['파일 변경: a.md', '파일 변경: c.md'])
  assert.equal(JSON.parse(fs.readFileSync(epochFile, 'utf8')).stateEpoch, wiki.getStateEpoch().stateEpoch)
})

test('what the bus reported as handled is still there after the program is killed', t => {
  const { dataDir, wiki } = setup(t)
  wiki.close()
  const at = name => JSON.stringify(new URL(name, import.meta.url).href)
  const run = spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { createWorkflowEventBus } from ${at('./egdesk-event-bus.mjs')}
    import { createAgentWikiRuntime } from ${at('./agent-wiki-runtime.mjs')}
    const wiki = createAgentWikiRuntime({ dataDir: ${JSON.stringify(dataDir)} }), bus = createWorkflowEventBus()
    wiki.attachWorkflowEventBus(bus)
    for (let i = 0; i < 40; i++) bus.publish({ topic: 'file.changed', owner: 'egdesk-local', payload: { rootId: 'r1', relativePath: 'k' + i, change: 'change' } })
    await bus.flush()
    process.kill(process.pid, 'SIGKILL')`], { encoding: 'utf8', timeout: 20_000 })
  assert.equal(run.signal, 'SIGKILL', run.stderr)
  const next = createAgentWikiRuntime({ dataDir })
  try {
    assert.equal(next.getStore().countEvents(), 40)
    assert.equal(next.getStateEpoch().stateEpoch, 41)
  } finally { next.close() }
})
