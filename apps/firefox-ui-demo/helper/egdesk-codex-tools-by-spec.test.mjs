// 2026-12-24: every Codex update took EG-Desk's tools away until its version was written into a list. EGDESK_CODEX_TOOLS_BY_SPEC=on lets the new build's own spec decide.
// Off by default: whether to turn it on is the owner's decision. No Codex is started here; the specs are the cut-down fixtures of 0.180.0.
import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CODEX_TOOLS_BY_SPEC_FLAG, capabilitiesOf, createNativeCapabilityCache, inspectNativeCapabilities, inspectNativeCapabilitiesAsync } from './egdesk-native-capabilities.mjs'
import { verifyNativeSchemaDirectory, verifyNativeSchemaDirectoryAsync } from './codex-native-schema-probe.mjs'

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'real-engine', 'fixtures', 'native-schema-0.180.0')
const ON = { [CODEX_TOOLS_BY_SPEC_FLAG]: 'on' }, NEXT = '0.181.0'
/** The 0.180.0 spec, with one file changed when asked. */
async function proofOf(t, file = null, change = null) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-by-spec-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await cp(FIXTURE, dir, { recursive: true })
  if (file) { const at = path.join(dir, file), json = JSON.parse(await readFile(at, 'utf8')); change(json); await writeFile(at, JSON.stringify(json)) }
  const proof = verifyNativeSchemaDirectory(dir)
  assert.deepEqual(await verifyNativeSchemaDirectoryAsync(dir), proof, 'both readers say the same')
  return proof
}
const options = (version, env, proof, extra = {}) => ({ executable: '/selected/native', env, cwd: '/', run: () => ({ status: 0, stdout: `codex-cli ${version}\n` }),
  probe: () => proof, fingerprint: () => 'b'.repeat(64), deleteProbe: () => null, steerProbe: () => null, ...extra })
async function both(version, env, proof, extra) {
  const one = inspectNativeCapabilities(options(version, env, proof, extra)), two = await inspectNativeCapabilitiesAsync(options(version, env, proof, extra))
  assert.deepEqual(two, one, 'both ways of asking say the same')
  return one
}

test('off (unset, or anything but on): a build that is not on the list gets no tools and its full spec is not read', async t => {
  const proof = await proofOf(t)
  for (const env of [{}, { [CODEX_TOOLS_BY_SPEC_FLAG]: '' }, { [CODEX_TOOLS_BY_SPEC_FLAG]: '1' }, { [CODEX_TOOLS_BY_SPEC_FLAG]: 'ON' }, { [CODEX_TOOLS_BY_SPEC_FLAG]: 'off' }]) {
    const native = await both(NEXT, env, proof, { probe: () => assert.fail('the full spec is not read') })
    assert.deepEqual([native.version, native.schemaMatch, native.dynamicTools, native.qaReadOnly, native.contractFingerprint], [NEXT, false, false, false, null])
  }
})

test('on: a new build whose spec passes everything gets the tools; a web card on Codex still waits for the measured list', async t => {
  const proof = await proofOf(t)
  assert.deepEqual([proof.contextContract, proof.qaContract, proof.asksNothingNew], [true, true, true])
  for (const version of [NEXT, '0.181.0-alpha.2', '0.179.0-alpha.5.2', '1.0.0']) {
    const native = await both(version, ON, proof)
    assert.deepEqual([native.schemaMatch, native.dynamicTools, native.readerReadOnly, native.qaReadOnly, native.boardPeerContract], [true, true, true, false, null], version)
    assert.match(native.contractFingerprint, /^[a-f0-9]{64}$/)
    assert.deepEqual([capabilitiesOf(native).dynamicTools, capabilitiesOf(native).qaReadOnly], [true, false])
  }
})

test('on: a spec that misses one thing opens nothing', async t => {
  const drop = (key, at = json => json.properties) => json => { delete at(json)[key] }
  const ask = (key, at = json => json) => json => { const schema = at(json); schema.required = [...(schema.required ?? []), key] }
  const tool = json => json.definitions.DynamicToolSpec.oneOf.find(item => item.title === 'FunctionDynamicToolSpec')
  const words = json => json.definitions.UserInput.oneOf.find(item => item.title === 'TextUserInput')
  const rename = (from, to) => json => { json.definitions[to] = json.definitions[from]; delete json.definitions[from] }
  for (const [why, file, change] of [
    ['no dynamicTools', 'v2/ThreadStartParams.json', drop('dynamicTools')],
    ['no call id', 'DynamicToolCallParams.json', drop('callId')],
    ['no read-only mode', 'v2/ThreadStartParams.json', json => { json.definitions.SandboxMode.enum = json.definitions.SandboxMode.enum.filter(mode => mode !== 'read-only') }],
    ['starting asks for one more', 'v2/ThreadStartParams.json', ask('projectId')],
    ['resuming asks for one more', 'v2/ThreadResumeParams.json', ask('projectId')],
    ['a turn asks for one more', 'v2/TurnStartParams.json', ask('projectId')],
    ['a tool asks for one more', 'v2/ThreadStartParams.json', ask('outputSchema', tool)],
    ['reading the settings asks for one more', 'v2/ConfigReadParams.json', ask('profile')],
    ['the words of a turn ask for one more', 'v2/TurnStartParams.json', ask('locale', words)],
    ['what is read beside the words asks for one more', 'v2/TurnStartParams.json', ask('source', json => json.definitions.AdditionalContextEntry)],
    // Under another name, what it asks for is not known: that is not the same as asking for nothing.
    ['the words of a turn have another name', 'v2/TurnStartParams.json', json => { words(json).title = 'PlainTextUserInput' }],
    ['the inputs of a turn have another name', 'v2/TurnStartParams.json', rename('UserInput', 'TurnInput')],
    ['what is read beside the words has another name', 'v2/TurnStartParams.json', rename('AdditionalContextEntry', 'ContextEntry')],
  ]) assert.deepEqual([why, (await both(NEXT, ON, await proofOf(t, file, change))).schemaMatch], [why, false])
  const whole = await proofOf(t)
  assert.equal((await both(NEXT, ON, null)).schemaMatch, false, 'no spec at all')
  assert.equal((await both(NEXT, ON, whole, { fingerprint: () => 'bad' })).schemaMatch, false, 'the file itself could not be named')
  for (const version of ['0.156.0', '0.130.0', '0.157.0-alpha.1']) assert.equal((await both(version, ON, whole)).schemaMatch, false, `${version} is below what Chat supports`)
  assert.equal((await both('unknown', ON, whole)).schemaMatch, false)
})

test('on: the builds on the list answer as before, also with a spec that asks for more', async t => {
  const proof = await proofOf(t, 'v2/ThreadStartParams.json', json => { json.required = ['projectId'] })
  assert.equal(proof.asksNothingNew, false)
  for (const version of ['0.180.0', '0.174.0-alpha.17']) assert.deepEqual(await both(version, ON, proof), await both(version, {}, proof), version)
})

test("on: an added account's own Codex follows the same rule", async t => {
  const proof = await proofOf(t), stat = () => ({ size: 1, mtimeMs: 1 })
  const cache = env => createNativeCapabilityCache({ env, stat, inspect: ({ executable, env: given, cwd }) => inspectNativeCapabilities({ ...options(NEXT, given, proof), executable, cwd }) })
  assert.deepEqual([cache({})('/profile/codex').dynamicTools, cache(ON)('/profile/codex').dynamicTools, cache(ON)('/profile/codex').qaReadOnly], [false, true, false])
})
