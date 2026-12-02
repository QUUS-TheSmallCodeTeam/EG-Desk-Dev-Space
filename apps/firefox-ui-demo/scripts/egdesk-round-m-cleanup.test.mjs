import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

test('round-m exit removes its archive only, not TMPDIR, its parent or a sibling fixture', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'm-cleanup-proof.'))
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  const tmp = path.join(parent, 'tmp'); fs.mkdirSync(tmp)
  fs.writeFileSync(path.join(parent, 'sentinel'), 'parent'); fs.mkdirSync(path.join(tmp, 'sibling'))
  fs.writeFileSync(path.join(tmp, 'sibling', 'sentinel'), 'sibling')
  const source = fileURLToPath(new URL('./egdesk-round-m-off-path.test.mjs', import.meta.url))
  const env = { ...process.env, TMPDIR: tmp }; delete env.NODE_TEST_CONTEXT
  let report
  try { report = execFileSync(process.execPath, ['--test', '--test-name-pattern=every capability key added', source], { encoding:'utf8', env }) } catch (error) {
    if (error.code === 'EGUARD') return t.skip('Node subprocess prohibited by the process-free gate')
    throw error
  }
  assert.match(report, /pass 1\b/); assert.match(report, /skipped 0\b/)
  assert.equal(fs.readFileSync(path.join(parent,'sentinel'),'utf8'),'parent'); assert.equal(fs.readFileSync(path.join(tmp,'sibling','sentinel'),'utf8'),'sibling')
  assert.deepEqual(fs.readdirSync(tmp),['sibling'])
})
