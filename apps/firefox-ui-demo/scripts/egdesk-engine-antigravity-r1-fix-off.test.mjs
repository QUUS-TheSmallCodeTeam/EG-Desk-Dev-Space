// Off-path identity and rules check for R1-fix-engine (H4, H5, H6, H7, H8)
// behind existing default-off flags (no new flags).
//
// Rule 1: compares fixed base commit B (6e37b3651570420b3e2e21370a7c853f906faf78)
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

const BASE_COMMIT = '6e37b3651570420b3e2e21370a7c853f906faf78'
const CANDIDATE_COMMIT = process.env.EGDESK_ENGINE_ANTIGRAVITY_R1_FIX_COMMIT || '09956eeb0fd594823915c30cc813720ba81a379a'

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

test('rules check: BRIDGE_COMPOSITION unchanged (no new flags), V9 hook scope clean, copy constant frozen, overlay JS/CSS and bridge server untouched relative to B (6e37b365)', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_RESUME'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE'))

  assert.ok(Object.isFrozen(ANTIGRAVITY_USER_MESSAGES))

  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)

  if (!gitSkip && commitExists(BASE_COMMIT) && commitExists(CANDIDATE_COMMIT)) {
    for (const rel of [
      'overlay/JS/eg-desk-surface.uc.js',
      'overlay/CSS/eg-desk-surface.uc.css',
      'helper/codex-bridge-server.mjs',
      'helper/engine-registry.mjs',
      'helper/engine-adapter.mjs',
      'helper/egdesk-real-engine-check.mjs',
    ]) {
      assert.equal(
        gitShow(CANDIDATE_COMMIT, rel),
        gitShow(BASE_COMMIT, rel),
        `${rel} must be byte-identical to B (6e37b365)`,
      )
    }
  }
})

test('off-path identity (git show 6e37b365 vs pinned commit): flags off match B byte-for-byte on overlay, registry, bridge wiring, Codex runtime, and non-private browser observation', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  for (const rel of [
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/engine-registry.mjs',
    'helper/engine-adapter.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, rel), gitShow(BASE_COMMIT, rel), `${rel} byte-identical to B`)
  }

  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-r1-fix-off-'))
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
    'helper/antigravity-engine-bridge.mjs',
    'overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, files)
  materialize(CANDIDATE_COMMIT, candDir, files)

  const prev = {
    agy: process.env.EGDESK_ENGINE_ANTIGRAVITY,
    res: process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME,
    mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP,
    live: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE,
  }
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE
  t.after(() => {
    if (prev.agy === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prev.agy
    if (prev.res === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME; else process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME = prev.res
    if (prev.mcp === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP; else process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = prev.mcp
    if (prev.live === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE; else process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE = prev.live
  })

  globalThis.JSWindowActorChild ||= class {}
  const load = async dir => ({
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
    childActor: await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  // 1. Bridge wiring returns null with zero logs and zero folders created when flags are off
  assert.deepEqual(cand.engineAdapter.ENGINE_IDS, base.engineAdapter.ENGINE_IDS)
  const logs = []
  for (const env of [
    {},
    { EGDESK_ENGINE_ANTIGRAVITY: 'off' },
    { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_RESUME: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' },
  ]) {
    const regB = new base.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      cand.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {}, dataDir: dataOffCand, log: l => logs.push(l) }),
      base.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {}, dataDir: dataOffBase }),
    )
    assert.equal(regC.has('antigravity'), false)
  }
  assert.deepEqual(logs, [])
  assert.deepEqual(fs.readdirSync(dataOffCand), [])
  assert.deepEqual(fs.readdirSync(dataOffCand), fs.readdirSync(dataOffBase))

  // 2. publicEngines() (Codex + Claude) byte-identical to B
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

  // 3. CodexChatRuntime off-path Codex flow is byte-identical to B
  async function runCodexFlow(mod) {
    const calls = []
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({
      request: async (method, params) => {
        calls.push({ method, params })
        if (method === 'thread/start') return { thread: { id: 'codex-r1-off-t1' }, cwd: rootTmp, model: 'gpt-5' }
        if (method === 'turn/start') return { turn: { id: 'codex-r1-off-turn1', status: 'inProgress', items: [] } }
        return {}
      },
      respond: () => {},
      isReady: () => true,
    }))
    const chat = new mod.runtime.CodexChatRuntime({ engines: reg, now: () => 1700000000000 })
    chat.setConnection('codex', true)
    const sent = await chat.send({ message: 'Off-path parity check', requestId: 'req-r1-off-1', clientThreadId: 'room-r1-off-1' })
    return { conversationId: sent.conversationId, engineId: sent.engineId, calls }
  }
  assert.equal(JSON.stringify(await runCodexFlow(cand)), JSON.stringify(await runCodexFlow(base)))

  // 4. Non-private DOM observation & screenshotMask output byte-identical to B
  function runPublicDomCheck(mod) {
    const actor = new mod.childActor.EGDeskBrowserAgentRuntimeChild()
    const doc = { title: 'Public', readyState: 'complete', nodeType: 9, location: { href: 'https://docs.example/page' } }
    const makeEl = (tagName, attrs = {}, extra = {}) => ({
      ownerDocument: doc, isConnected: true, nodeType: 1, tagName, parentElement: null,
      getAttribute: name => (Object.hasOwn(attrs, name) ? attrs[name] : null),
      getBoundingClientRect: () => extra.rect || { left: 10, top: 20, width: 120, height: 24 },
      ...extra,
    })
    const body = makeEl('BODY', {}, { rect: { left: 0, top: 0, width: 720, height: 480 } })
    const p = makeEl('P', {}, { parentElement: body })
    const pwd = makeEl('INPUT', { type: 'password' }, { parentElement: body, type: 'password', rect: { left: 20, top: 80, width: 160, height: 30 } })
    const note = makeEl('INPUT', { type: 'text', placeholder: 'Note' }, { parentElement: body, type: 'text', rect: { left: 20, top: 130, width: 160, height: 30 } })
    const textNode = { nodeType: 3, nodeValue: 'Normal paragraph text', parentElement: p, parentNode: p }
    doc.body = body
    doc.documentElement = makeEl('HTML', {}, { rect: { left: 0, top: 0, width: 720, height: 480 } })
    doc.activeElement = body
    doc.querySelectorAll = () => [pwd, note]
    doc.createTreeWalker = (_r, _w, filter) => {
      let done = false
      return { nextNode: () => { if (done) return null; done = true; return filter.acceptNode(textNode) === 1 ? textNode : null } }
    }
    actor.document = doc
    actor.contentWindow = {
      location: doc.location, innerWidth: 720, innerHeight: 480, devicePixelRatio: 1,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none' }),
      NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
      MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
      setTimeout,
    }
    actor.manager = { innerWindowId: 77 }
    actor.browsingContext = { id: 5 }
    const mask = actor.screenshotMask()
    return {
      text: actor.textSegments(doc, 80, { roots: [doc], candidates: [], inaccessibleFrames: [], truncated: false }),
      regions: mask.regions,
      complete: mask.complete,
    }
  }
  assert.equal(JSON.stringify(runPublicDomCheck(cand)), JSON.stringify(runPublicDomCheck(base)))
})
