// w-174-qa (2026-12-06): the ChatGPT.app Codex CLI 0.174.0-alpha.17 joins the exact QA policy contract set after real-engine
// isolated verification (scripts/real-engine/codex-qa-isolation-check.mjs: read-only + offline refused writes inside/outside the
// folder and external/loopback network, controls succeeded, and bounded thread attestation + MCP/computer-feature isolation held).
// The version banner alone still opens nothing, neighbouring builds stay shut, and the board peer contract stays pinned to 0.162.1.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CODEX_CHAT_VERSION_POLICY, capabilitiesOf, engineVersionStatus, inspectNativeCapabilities } from './egdesk-native-capabilities.mjs'
import { verifyNativeSchemaDirectory } from './codex-native-schema-probe.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(here, '..', 'scripts', 'real-engine', 'fixtures')
const FIXTURE_0171_2 = path.join(FIXTURES, 'native-schema-0.171.0-alpha.13.2')
const FIXTURE_0174 = path.join(FIXTURES, 'native-schema-0.174.0-alpha.17')
// verifyNativeSchemaDirectory's digest of the 13 generated schema files from installed 0.174.0-alpha.17 (2026-12-06).
const SCHEMA_FP_0174 = '011fb83f30f1c4e99b988e499a93f6aeacd1c86c12e19a12306c3d166f3f4a1b'
const HEX = /^[a-f0-9]{64}$/
const FULL = { contextContract: true, qaContract: true, schemaFingerprint: 'a'.repeat(64), boardPeerSchemaFingerprint: 'e'.repeat(64), turnSteerSchemaFingerprint: 'f'.repeat(64), threadDeleteSchemaFingerprint: 'd'.repeat(64) }
const inspect = (version, extra = {}) => inspectNativeCapabilities({ executable: '/selected/native', env: {}, cwd: '/', run: () => ({ status: 0, stdout: `codex-cli ${version}\n` }),
  probe: () => FULL, fingerprint: () => 'b'.repeat(64), deleteProbe: () => null, steerProbe: () => null, ...extra })
const isGuardError = err => err?.code === 'EGUARD' || String(err?.message || '').includes('EGUARD')

test('the 0.174.0-alpha.17 schema fixture passes context and QA shape checks, and missing required or read-only fields close them', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-schema-0174-'))
  try {
    await cp(FIXTURE_0171_2, dir, { recursive: true })
    await cp(FIXTURE_0174, dir, { recursive: true })
    const proof = verifyNativeSchemaDirectory(dir)
    assert.deepEqual([proof?.contextContract, proof?.qaContract], [true, true])
    assert.match(proof?.schemaFingerprint || '', HEX)

    const callFile = path.join(dir, 'DynamicToolCallParams.json')
    const damagedCall = JSON.parse(await readFile(callFile, 'utf8'))
    delete damagedCall.properties.callId
    await writeFile(callFile, JSON.stringify(damagedCall))
    assert.deepEqual([verifyNativeSchemaDirectory(dir)?.contextContract, verifyNativeSchemaDirectory(dir)?.qaContract], [false, false])

    for (const rel of ['v2/ThreadStartResponse.json', 'v2/ThreadResumeResponse.json', 'v2/TurnStartParams.json']) {
      await cp(FIXTURE_0171_2, dir, { recursive: true, force: true })
      await cp(FIXTURE_0174, dir, { recursive: true, force: true })
      const target = path.join(dir, rel)
      const noReadOnly = JSON.parse(await readFile(target, 'utf8'))
      noReadOnly.definitions.SandboxPolicy.oneOf = noReadOnly.definitions.SandboxPolicy.oneOf.filter(item => item.title !== 'ReadOnlySandboxPolicy')
      await writeFile(target, JSON.stringify(noReadOnly))
      assert.deepEqual([verifyNativeSchemaDirectory(dir)?.contextContract, verifyNativeSchemaDirectory(dir)?.qaContract], [true, false], `no read-only policy in ${rel}: no QA`)
    }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('0.174.0-alpha.17 opens context and QA only with the probe and fingerprint of the selected executable; neighbours stay shut; the board peer stays pinned', () => {
  const native = inspect('0.174.0-alpha.17')
  assert.deepEqual([native.versionStatus, native.schemaMatch, native.dynamicTools, native.readerReadOnly, native.qaReadOnly], ['untested', true, true, true, true])
  assert.match(native.contractFingerprint, HEX)
  assert.equal(native.boardPeerContract, null, 'the board peer contract stays the source-checked 0.162.1 one')
  assert.match(native.steerContract, HEX, 'a pinned version reads steer from its one probe')
  assert.equal(native.threadDelete, true)
  const caps = capabilitiesOf(native)
  assert.deepEqual([caps.dynamicTools, caps.qaReadOnly, caps.ephemeral, caps.steer, caps.turnSteer, caps.threadDelete], [true, true, true, true, false, true])

  for (const version of ['0.174.0-alpha.16', '0.174.0-alpha.18', '0.174.0', '0.175.0', '0.174.0-alpha.17.1']) {
    const other = inspect(version)
    assert.deepEqual([other.schemaMatch, other.qaReadOnly], [false, false], version)
  }
  assert.deepEqual([inspect('0.174.0-alpha.17', { probe: () => null }).schemaMatch, inspect('0.174.0-alpha.17', { probe: () => null }).qaReadOnly], [false, false])
  assert.deepEqual([inspect('0.174.0-alpha.17', { fingerprint: () => 'bad' }).schemaMatch, inspect('0.174.0-alpha.17', { fingerprint: () => 'bad' }).qaReadOnly], [false, false])
  assert.deepEqual([inspect('0.174.0-alpha.17', { probe: () => ({ ...FULL, qaContract: false }) }).schemaMatch, inspect('0.174.0-alpha.17', { probe: () => ({ ...FULL, qaContract: false }) }).qaReadOnly], [true, false])
  assert.deepEqual([inspect('0.174.0-alpha.17', { probe: () => ({ ...FULL, contextContract: false }) }).schemaMatch, inspect('0.174.0-alpha.17', { probe: () => ({ ...FULL, contextContract: false }) }).qaReadOnly], [false, false])
  assert.equal(engineVersionStatus('0.174.0-alpha.17', CODEX_CHAT_VERSION_POLICY), 'untested')
})

test('installed 0.174.0-alpha.17 Codex CLI opens context and QA through live probe and executable fingerprint (EGUARD-safe)', async t => {
  const executable = process.env.EGDESK_CODEX_BIN || '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
  let present = false
  try { present = fs.existsSync(executable) } catch (err) {
    if (isGuardError(err)) { t.skip('fs access blocked by guard (EGUARD)'); return }
    throw err
  }
  if (!present) { t.skip('installed Codex CLI 0.174.0-alpha.17 not present'); return }
  const codexHome = await mkdtemp(path.join(os.tmpdir(), 'egdesk-live-0174-home-'))
  try {
    const env = { ...process.env, CODEX_HOME: codexHome }
    let ver
    try { ver = spawnSync(executable, ['--version'], { env, encoding: 'utf8', timeout: 5000 }) } catch (err) {
      if (isGuardError(err)) { t.skip('child_process blocked by guard (EGUARD)'); return }
      throw err
    }
    if (ver.error) {
      if (isGuardError(ver.error)) { t.skip('child_process blocked by guard (EGUARD)'); return }
      t.skip(`codex --version failed: ${ver.error.message}`)
      return
    }
    if (ver.status !== 0 || String(ver.stdout || '').trim() !== 'codex-cli 0.174.0-alpha.17') {
      t.skip(`installed codex is not 0.174.0-alpha.17 (${String(ver.stdout || '').trim()})`)
      return
    }
    let native
    try { native = inspectNativeCapabilities({ executable, env }) } catch (err) {
      if (isGuardError(err)) { t.skip('inspectNativeCapabilities blocked by guard (EGUARD)'); return }
      throw err
    }
    assert.equal(native.version, '0.174.0-alpha.17')
    assert.deepEqual([native.schemaMatch, native.dynamicTools, native.readerReadOnly, native.qaReadOnly, native.threadDelete], [true, true, true, true, true])
    assert.equal(native.boardPeerContract, null)
    assert.equal(native.schemaFingerprint, SCHEMA_FP_0174)
    assert.match(native.binaryFingerprint || '', HEX)
    assert.match(native.contractFingerprint || '', HEX)
    assert.match(native.steerContract || '', HEX)
  } finally { await rm(codexHome, { recursive: true, force: true }) }
})
