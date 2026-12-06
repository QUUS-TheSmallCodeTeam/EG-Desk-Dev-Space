// Off-path identity and rules check for Antigravity default empty neutral folder isolation.
//
// Rule 1: compares fixed base commit B (665c8108db4681e6c4ae8da26f5212470f95e523)
// and the pinned implementation commit SHA via `git show` (never HEAD or branch names).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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

const BASE_COMMIT = '665c8108db4681e6c4ae8da26f5212470f95e523'
const CANDIDATE_COMMIT = process.env.EGDESK_ENGINE_ANTIGRAVITY_NEUTRAL_CWD_COMMIT || 'e7398d1a5d276f4bf2f001f509647baa641298b4'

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

test('rules check: BRIDGE_COMPOSITION keeps EGDESK_ENGINE_ANTIGRAVITY, V9 hook scope clean, overlay untouched relative to B (665c8108)', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'))

  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)

  if (!gitSkip && commitExists(BASE_COMMIT) && commitExists(CANDIDATE_COMMIT)) {
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      'overlay JS byte-identical to B (665c8108)',
    )
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      'overlay CSS byte-identical to B (665c8108)',
    )
  }
})

test('off-path identity (git show 665c8108 vs pinned commit): EGDESK_ENGINE_ANTIGRAVITY off matches B byte-for-byte with zero folder creation', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  // 1. Overlay JS and CSS byte-identical to B (665c8108)
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'))
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'))

  // 2. Bridge server wiring at CANDIDATE_COMMIT stays behind EGDESK_ENGINE_ANTIGRAVITY=on and passes dataDir instead of process.cwd()
  const candBridgeSrc = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
  const callMatch = candBridgeSrc.match(/process\.env\.EGDESK_ENGINE_ANTIGRAVITY === 'on'\s*\?\s*createAntigravityBridgeWiring\(\{[^}]+\}\)\s*:\s*null/)
  assert.ok(callMatch, 'createAntigravityBridgeWiring remains gated by EGDESK_ENGINE_ANTIGRAVITY === "on"')
  assert.equal(callMatch[0].includes('process.cwd()'), false)
  assert.match(callMatch[0], /\bdataDir\b/)

  // 3. Materialize both commits into isolated temp folders and compare runtime off-path outputs
  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-neutral-off-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const dataOffBase = path.join(rootTmp, 'data-off-base')
  const dataOffCand = path.join(rootTmp, 'data-off-cand')
  fs.mkdirSync(dataOffBase, { recursive: true })
  fs.mkdirSync(dataOffCand, { recursive: true })

  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/codex-engine-adapter.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/antigravity-engine-auth.mjs',
    'helper/antigravity-engine-adapter.mjs',
    'helper/antigravity-engine-bridge.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, files)
  materialize(CANDIDATE_COMMIT, candDir, files)

  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY
  t.after(() => { if (prevFlag === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag })

  const load = async dir => ({
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  // 3a. ENGINE_IDS identical; createAntigravityBridgeWiring returns null when flag is off and touches zero files under dataDir
  assert.deepEqual(cand.engineAdapter.ENGINE_IDS, base.engineAdapter.ENGINE_IDS)
  for (const val of [undefined, '', 'off', '1', 'true', 'ON']) {
    const env = val === undefined ? {} : { EGDESK_ENGINE_ANTIGRAVITY: val }
    const regB = new base.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      cand.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {}, dataDir: dataOffCand }),
      base.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {}, dataDir: dataOffBase }),
    )
    assert.equal(regC.has('antigravity'), false)
  }
  assert.deepEqual(fs.readdirSync(dataOffCand), [], 'flag off creates no folders under dataDir')
  assert.deepEqual(fs.readdirSync(dataOffCand), fs.readdirSync(dataOffBase))

  // 3b. CodexChatRuntime off-path Codex send produces byte-identical RPC payloads between B and candidate
  async function runCodexSend(mod) {
    const calls = []
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({
      request: async (method, params) => {
        calls.push({ method, params })
        if (method === 'thread/start') return { thread: { id: 'codex-t-1' }, cwd: params?.cwd ?? null, model: 'gpt-5' }
        if (method === 'turn/start') return { turn: { id: 'turn-1', status: 'inProgress', items: [] } }
        return {}
      },
      respond: () => {},
      isReady: () => true,
      describe: () => mod.codex.describeCodexEngine({ ready: true, version: '0.162.1', auth: { isLoggedIn: true, authMode: 'chatgpt' } }),
    }))
    const chat = new mod.runtime.CodexChatRuntime({ engines: reg })
    chat.setConnection('codex', true)
    const sent = await chat.send({ message: 'Off-path parity check', requestId: 'req-off-1', clientThreadId: 'room-off-1' })
    return {
      conversationId: sent.conversationId,
      engineId: sent.engineId,
      calls,
    }
  }
  const baseRun = await runCodexSend(base)
  const candRun = await runCodexSend(cand)
  assert.equal(JSON.stringify(candRun), JSON.stringify(baseRun), 'CodexChatRuntime off-path Codex send matches B byte-for-byte')
})
