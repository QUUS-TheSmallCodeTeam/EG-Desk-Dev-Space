// 2026-12-24: the two Codex builds on the person's Mac (the ChatGPT app's 0.179.0-alpha.5.1, the command line's 0.180.0) were not on the list of
// builds that get EG-Desk's tools, so no Codex conversation had one. Only their generated spec was compared; no message went to a real engine.
// The fixtures are that spec cut down to what the check reads (names verbatim, descriptions and unread definitions dropped); the 0.179 folder holds
// the one file that differs from 0.180.0. The read-only policy list is about measured isolation and does not name these builds.
import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { capabilitiesOf, inspectNativeCapabilities, inspectNativeCapabilitiesAsync } from './egdesk-native-capabilities.mjs'
import { verifyNativeSchemaDirectory } from './codex-native-schema-probe.mjs'

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'real-engine', 'fixtures')
const INSTALLED = { '0.180.0': [], '0.179.0-alpha.5.1': ['native-schema-0.179.0-alpha.5.1'] }
async function spec(t, version) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-schema-0180-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const name of ['native-schema-0.180.0', ...INSTALLED[version] ?? []]) await cp(path.join(FIXTURES, name), dir, { recursive: true, force: true })
  return dir
}
const options = (version, proof, extra = {}) => ({ executable: '/selected/native', env: {}, cwd: '/', run: () => ({ status: 0, stdout: `codex-cli ${version}\n` }),
  probe: () => proof, fingerprint: () => 'b'.repeat(64), deleteProbe: () => null, steerProbe: () => null, ...extra })

for (const version of Object.keys(INSTALLED)) test(`Codex ${version}: its own spec passes the check, so its conversations get EG-Desk's tools; the read-only policy stays shut`, async t => {
  const dir = await spec(t, version), proof = verifyNativeSchemaDirectory(dir)
  assert.equal(proof?.contextContract, true)
  for (const native of [inspectNativeCapabilities(options(version, proof)), await inspectNativeCapabilitiesAsync(options(version, proof))]) {
    assert.deepEqual([native.version, native.schemaMatch, native.dynamicTools, native.readerReadOnly, native.qaReadOnly, native.boardPeerContract], [version, true, true, true, false, null])
    assert.deepEqual([capabilitiesOf(native).dynamicTools, capabilitiesOf(native).ephemeral, capabilitiesOf(native).qaReadOnly], [true, true, false])
  }
  // The name alone opens nothing: the spec and the fingerprint of the selected file decide.
  assert.equal(inspectNativeCapabilities(options(version, null)).schemaMatch, false)
  assert.equal(inspectNativeCapabilities(options(version, proof, { fingerprint: () => 'bad' })).schemaMatch, false)
  const call = path.join(dir, 'DynamicToolCallParams.json'), damaged = JSON.parse(await readFile(call, 'utf8'))
  delete damaged.properties.callId
  await writeFile(call, JSON.stringify(damaged))
  assert.equal(inspectNativeCapabilities(options(version, verifyNativeSchemaDirectory(dir))).schemaMatch, false)
})

test('builds next to them stay shut', async t => {
  const proof = verifyNativeSchemaDirectory(await spec(t, '0.180.0'))
  for (const version of ['0.179.0-alpha.5', '0.179.0-alpha.5.2', '0.179.0', '0.180.0-alpha.1', '0.180.1', '0.181.0']) assert.equal(inspectNativeCapabilities(options(version, proof)).schemaMatch, false, version)
})
