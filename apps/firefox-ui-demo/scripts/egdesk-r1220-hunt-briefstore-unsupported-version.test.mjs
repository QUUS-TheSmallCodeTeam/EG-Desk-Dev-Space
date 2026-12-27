import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-hunt-bs-ver-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('unsupportedVersion store fails closed on mutations instead of reporting ok: true', t => {
  const dir = makeTempDir(t)
  const briefsDir = path.join(dir, 'briefs')
  const filePath = path.join(briefsDir, 'visual-briefs.json')
  fs.mkdirSync(briefsDir, { recursive: true, mode: 0o700 })
  const futureRaw = JSON.stringify({ version: 99, seq: 5, briefs: [] })
  fs.writeFileSync(filePath, futureRaw, { mode: 0o600 })

  const store = createVisualBriefStore({ dataDir: dir })
  const res = store.present({
    id: 'brief-should-fail',
    title: 'Must not fake success',
    blocks: [{ id: 'c1', type: 'callout', body: 'hi' }],
  })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNSUPPORTED_VERSION')
  assert.equal(store.stats().count, 0)
  assert.equal(fs.readFileSync(filePath, 'utf8'), futureRaw)
})

test('store rejects mutations after disk file is upgraded to unsupported version mid-run', t => {
  const dir = makeTempDir(t)
  const store = createVisualBriefStore({ dataDir: dir })
  const seeded = store.present({
    id: 'brief-v2',
    title: 'Initial v2 brief',
    blocks: [{ id: 'c1', type: 'callout', body: 'hello' }],
  })
  assert.equal(seeded.ok, true)

  const futureRaw = JSON.stringify({ version: 99, seq: 9, briefs: [] })
  fs.writeFileSync(store.filePath, futureRaw, { mode: 0o600 })

  const res = store.updateBrief('brief-v2', { title: 'Should fail' })
  assert.equal(res.ok, false)
  assert.equal(res.code, 'UNSUPPORTED_VERSION')
  assert.equal(store.dismiss('brief-v2'), false)
  assert.equal(store.clear(), 0)
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), futureRaw)
})
