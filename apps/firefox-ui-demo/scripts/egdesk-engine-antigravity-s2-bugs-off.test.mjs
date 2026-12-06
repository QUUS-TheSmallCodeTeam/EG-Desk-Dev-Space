// Off-path identity and rules check for the 5 Antigravity S2 bug fixes
// behind existing default-off flags (EGDESK_ENGINE_ANTIGRAVITY,
// EGDESK_ENGINE_ANTIGRAVITY_MCP, EGDESK_ENGINE_ANTIGRAVITY_RESUME).
//
// Rule 1: compares fixed base commit B (fb7e691576d99d90a3034a4bce28f8911b927d7d)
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
import { ANTIGRAVITY_USER_MESSAGES } from '../helper/antigravity-acp-translate.mjs'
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

const BASE_COMMIT = 'fb7e691576d99d90a3034a4bce28f8911b927d7d'
const CANDIDATE_COMMIT = process.env.EGDESK_ENGINE_ANTIGRAVITY_S2_BUGS_COMMIT || '0a68385e4df8add3ba2d14750287b805ace15b98'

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

test('rules check: BRIDGE_COMPOSITION keeps Antigravity flags, V9 hook scope clean, single user-copy constant, overlay JS/CSS untouched relative to B (fb7e6915)', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_RESUME'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP'))

  assert.ok(Object.isFrozen(ANTIGRAVITY_USER_MESSAGES))
  assert.equal(typeof ANTIGRAVITY_USER_MESSAGES.permissionDeclined, 'string')
  assert.equal(typeof ANTIGRAVITY_USER_MESSAGES.permissionAutoDenied, 'string')
  assert.equal(typeof ANTIGRAVITY_USER_MESSAGES.interrupted, 'string')

  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)

  if (!gitSkip && commitExists(BASE_COMMIT) && commitExists(CANDIDATE_COMMIT)) {
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      'overlay JS must be byte-identical to B (fb7e6915)',
    )
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      'overlay CSS must be byte-identical to B (fb7e6915)',
    )
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs'),
      gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'),
      'codex-bridge-server.mjs must be byte-identical to B (fb7e6915)',
    )
  }
})

test('off-path identity (git show fb7e6915 vs pinned commit): flags off match B byte-for-byte on registry, bridge wiring, Codex runtime interrupt, and surface attention', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  // 1. Overlay JS, CSS, and bridge server byte-identical to B
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'))
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'))
  assert.equal(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs'), gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'))

  // 2. Materialize both commits into isolated temp folders via git show
  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-s2-off-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/codex-engine-adapter.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'overlay/resources/surface/EGDeskSurfaceAttention.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, files)
  materialize(CANDIDATE_COMMIT, candDir, files)

  const prev = {
    agy: process.env.EGDESK_ENGINE_ANTIGRAVITY,
    res: process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME,
    mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP,
  }
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP
  t.after(() => {
    if (prev.agy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prev.agy
    if (prev.res === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME; else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prev.res
    if (prev.mcp === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP; else process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = prev.mcp
  })

  const load = async dir => ({
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
    attention: await import(pathToFileURL(path.join(dir, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  // 2a. Antigravity bridge wiring stays null when flags are off (and produces zero logs)
  assert.deepEqual(cand.engineAdapter.ENGINE_IDS, base.engineAdapter.ENGINE_IDS)
  const logs = []
  for (const env of [
    {},
    { EGDESK_ENGINE_ANTIGRAVITY: 'off' },
    { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on' },
  ]) {
    const regB = new base.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      cand.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {}, log: l => logs.push(l) }),
      base.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} }),
    )
  }
  assert.deepEqual(logs, [])

  // 2b. /v1/state publicEngines() (Codex + Claude) is byte-identical to B
  const makePublic = mod => {
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({
      request: async () => ({}), respond: () => {}, isReady: () => true,
      describe: () => mod.codex.describeCodexEngine({ ready: true, version: '0.162.1', auth: { isLoggedIn: true, authMode: 'chatgpt' } }),
    }))
    reg.describe(mod.registry.describeClaudeEngine({ installed: true, version: '2.1.332', versionStatus: 'supported', auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max' } }))
    return reg.publicEngines()
  }
  assert.equal(JSON.stringify(makePublic(cand)), JSON.stringify(makePublic(base)))

  // 2c. CodexChatRuntime Codex interrupt + approval lifecycle is byte-identical to B
  async function runCodexFlow(mod) {
    const legacy = []
    const events = []
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({
      request: async method => {
        if (method === 'thread/start') return { thread: { id: 'codex-off-t1' }, cwd: rootTmp, model: 'gpt-5' }
        if (method === 'turn/start') return { turn: { id: 'codex-off-turn1', status: 'inProgress', items: [] } }
        return {}
      },
      respond: () => {},
      isReady: () => true,
    }))
    const chat = new mod.runtime.CodexChatRuntime({
      engines: reg,
      now: () => 1700000000000,
      emit: ev => events.push({ event: ev.event, engineId: ev.engineId, details: ev.details }),
      emitLegacy: ev => legacy.push(ev),
    })
    chat.setConnection('codex', true)
    const sent = await chat.send({ message: 'Interrupt me', requestId: 'req-off', clientThreadId: 'room-off', cwd: rootTmp })
    await chat.handleNotification({ method: 'turn/started', params: { threadId: sent.conversationId, turn: { id: sent.runId, status: 'inProgress', items: [] } } })
    await chat.handleNotification({ method: 'turn/completed', params: { threadId: sent.conversationId, turn: { id: sent.runId, status: 'interrupted', items: [] } } })
    return { events, legacy }
  }
  const baseCodex = await runCodexFlow(base)
  const candCodex = await runCodexFlow(cand)
  assert.equal(JSON.stringify(candCodex), JSON.stringify(baseCodex))
  assert.equal(candCodex.legacy.find(e => e.type === 'assistant-error')?.error, 'Codex response was interrupted.')

  // 2d. EGDeskSurfaceAttention off-path (Codex / Claude / generic) is byte-identical to B
  function exerciseAttention(mod) {
    const steps = []
    let model = mod.emptyAttention()
    const seq = [
      [{ v: 2, engineId: 'codex', event: 'approval.required', runId: 'r1', details: {} }, { chatVisible: true, agentName: 'Codex' }],
      [{ v: 2, engineId: 'codex', event: 'run.completed', runId: 'r1', details: { status: 'completed' } }, { chatVisible: true, agentName: 'Codex' }],
      [{ v: 2, engineId: 'codex', event: 'approval.resolved', runId: 'r1', details: {} }, { chatVisible: true, agentName: 'Codex' }],
      [{ v: 2, engineId: 'claude', event: 'approval.required', runId: 'r2', details: {} }, { chatVisible: false, agentName: 'Claude' }],
      [{ v: 2, engineId: 'claude', event: 'run.completed', runId: 'r2', details: { status: 'completed' } }, { chatVisible: false, agentName: 'Claude' }],
    ]
    for (const [ev, ctx] of seq) {
      model = mod.noteChatEvent(model, ev, ctx)
      steps.push(mod.attentionNotice(model))
    }
    return steps
  }
  assert.equal(JSON.stringify(exerciseAttention(cand.attention)), JSON.stringify(exerciseAttention(base.attention)))
})
