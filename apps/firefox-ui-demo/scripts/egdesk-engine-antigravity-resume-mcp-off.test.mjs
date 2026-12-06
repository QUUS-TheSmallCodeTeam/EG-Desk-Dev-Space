// Off-path identity and rules check for EGDESK_ENGINE_ANTIGRAVITY_RESUME and
// EGDESK_ENGINE_ANTIGRAVITY_MCP.
//
// Rule 1: compares fixed base commit B (d71a03d1) and the pinned implementation
// commit SHA via `git show` (never HEAD or branch names).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import readline from 'node:readline'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs'
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs'

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
let REPO_ROOT = null
let APP_REL = ''
let gitSkip = false
try {
  REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: APP_DIR, encoding: 'utf8' }).trim()
  APP_REL = path.relative(REPO_ROOT, APP_DIR)
} catch (error) {
  gitSkip = `git is unavailable here (${error?.code || error?.status || 'failed'}): git-show off-path identity check skipped`
}

const BASE_COMMIT = 'd71a03d18b78cd4005535e6e5694d0144e29bb0d'
const CANDIDATE_COMMIT = process.env.EGDESK_ENGINE_ANTIGRAVITY_NEXT_COMMIT || 'f9b8cb98b877ea6c47bb488fbb2bfd49caa9ecce'

function gitShow(ref, relPath) {
  return execGitSyncCached(['show', `${ref}:${path.posix.join(APP_REL, relPath)}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
}

function commitExists(ref) {
  if (!/^[0-9a-f]{7,40}$/i.test(ref) || /^0+$/.test(ref)) return false
  try { execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' }); return true }
  catch { return false }
}

function materialize(ref, dir, entryFiles) {
  const seen = new Set()
  function copy(rel) {
    if (seen.has(rel)) return
    seen.add(rel)
    const src = gitShow(ref, rel)
    const dest = path.join(dir, rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, src)
    if (rel.endsWith('.mjs')) {
      for (const match of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])))
      }
    }
  }
  for (const rel of entryFiles) copy(rel)
}

function makeStubSpawn(loadSupported = false, recorded = []) {
  return function stubSpawn() {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    let closed = false
    const finish = code => {
      if (closed) return
      closed = true
      rl.close()
      child.stdout.end()
      child.stderr.end()
      process.nextTick(() => child.emit('close', code, null))
    }
    child.kill = () => { finish(null); return true }
    const send = obj => { if (!closed) child.stdout.write(JSON.stringify(obj) + '\n') }
    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity })
    child.stdin.on('finish', () => finish(0))
    rl.on('line', line => {
      if (closed || !line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: loadSupported, mcpCapabilities: { http: true } }, agentInfo: { name: 'Stub', version: '1.5.24' }, authMethods: [] } })
      } else if (msg.method === 'session/new') {
        recorded.push({ method: 'session/new', mcpServers: msg.params?.mcpServers })
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'off-sess-1', models: { availableModels: [], currentModelId: 'gemini-4-neon-high' } } })
      } else if (msg.method === 'session/load') {
        recorded.push({ method: 'session/load', mcpServers: msg.params?.mcpServers })
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId, models: { availableModels: [], currentModelId: 'gemini-4-neon-high' } } })
      }
    })
    return child
  }
}

test('rules check: BRIDGE_COMPOSITION registers new flags, V9 hook scope clean, overlay untouched relative to B (d71a03d1)', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_RESUME'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP'))

  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)

  if (!gitSkip && commitExists(BASE_COMMIT) && commitExists(CANDIDATE_COMMIT)) {
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      'overlay JS byte-identical to B (d71a03d1)',
    )
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      'overlay CSS byte-identical to B (d71a03d1)',
    )
  }
})

test('off-path identity (git show d71a03d1 vs pinned commit): flags off match B byte-for-byte on CSS, JS, registry, adapter, and bridge wiring', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  // 1. Overlay CSS and JS byte-identical to B (d71a03d1)
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'))
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'))

  // 2. Materialize both commits into isolated temp folders
  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-next-off-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const cwdDir = path.join(rootTmp, 'cwd')
  fs.mkdirSync(cwdDir, { recursive: true })

  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/antigravity-engine-auth.mjs',
    'helper/antigravity-engine-adapter.mjs',
    'helper/antigravity-engine-bridge.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, files)
  materialize(CANDIDATE_COMMIT, candDir, files)

  const load = async dir => ({
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    auth: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-auth.mjs'))),
    adapter: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-adapter.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  // 2a. With EGDESK_ENGINE_ANTIGRAVITY off (even if sub-flags are set), bridge wiring returns null & ENGINE_IDS identical
  assert.deepEqual(cand.engineAdapter.ENGINE_IDS, base.engineAdapter.ENGINE_IDS)
  for (const env of [{}, { EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' }, { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }, { EGDESK_ENGINE_ANTIGRAVITY: 'off', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' }]) {
    const regB = new base.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(cand.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {} }),
      base.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} }))
  }

  // 2b. With EGDESK_ENGINE_ANTIGRAVITY=on and new flags OFF, adapter outputs match B byte-for-byte
  const prevAgy = process.env.EGDESK_ENGINE_ANTIGRAVITY
  const prevRes = process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
  const prevMcp = process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP
  t.after(() => {
    if (prevAgy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevAgy
    if (prevRes === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME; else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prevRes
    if (prevMcp === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP; else process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = prevMcp
  })

  const snap = {
    installed: true, version: '1.5.24', versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    checkedAt: 1700000000000,
  }

  async function exercise(mod, loadSupported) {
    const recorded = []
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const wiring = mod.bridge.createAntigravityBridgeWiring({
      env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      defaultCwd: cwdDir,
      probe: async () => snap,
      adapterOptions: {
        resolveExecutable: () => process.execPath,
        clientOptions: { spawnImpl: makeStubSpawn(loadSupported, recorded) },
      },
    })
    await wiring.refresh({ force: true })
    const described = wiring.engine.describe()
    const started = await wiring.engine.startThread({ cwd: cwdDir })
    await wiring.engine.releaseThread(started.thread.id)
    let resumeResult = null
    let resumeErrorCode = null
    try {
      resumeResult = await wiring.engine.resumeThread({ threadId: started.thread.id, cwd: cwdDir })
    } catch (err) {
      resumeErrorCode = err?.code || 'ERR'
    }
    const stats = wiring.engine.stats()
    await wiring.dispose()
    return { described, started, resumeResult, resumeErrorCode, recorded, stats }
  }

  const baseLoadOn = await exercise(base, true)
  const candLoadOn = await exercise(cand, true)
  assert.deepEqual(JSON.stringify(candLoadOn), JSON.stringify(baseLoadOn), 'flags-off behavior with loadSession=true must match B byte-for-byte')

  const baseLoadOff = await exercise(base, false)
  const candLoadOff = await exercise(cand, false)
  assert.deepEqual(JSON.stringify(candLoadOff), JSON.stringify(baseLoadOff), 'flags-off behavior with loadSession=false must match B byte-for-byte')
  assert.equal(candLoadOff.resumeErrorCode, 'THREAD_RESUME_UNAVAILABLE')
})
