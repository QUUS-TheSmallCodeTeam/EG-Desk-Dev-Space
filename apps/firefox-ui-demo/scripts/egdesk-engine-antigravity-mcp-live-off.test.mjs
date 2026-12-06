// Off-path byte-identity and rules check for EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE.
//
// Rule 1: compares fixed base commit B (3d51642d41a2bd884847376035bc9f4c20b9e00c)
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

const BASE_COMMIT = '3d51642d41a2bd884847376035bc9f4c20b9e00c'
const CANDIDATE_COMMIT = process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE_COMMIT || 'baef509f9a0162ec5f0fb59a81b6e94d1a8e8c50'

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

test('rules check: BRIDGE_COMPOSITION registers EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE, V9 hook scope clean, single copy constant, overlay untouched relative to B (3d51642d)', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_RESUME'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE'))

  assert.ok(Object.isFrozen(ANTIGRAVITY_USER_MESSAGES))
  assert.equal(typeof ANTIGRAVITY_USER_MESSAGES.liveBrowserObserveOnly, 'string')

  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)

  if (!gitSkip && commitExists(BASE_COMMIT) && commitExists(CANDIDATE_COMMIT)) {
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'),
      'overlay JS must be byte-identical to B (3d51642d)',
    )
    assert.equal(
      gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
      'overlay CSS must be byte-identical to B (3d51642d)',
    )
  }
})

test('off-path identity (git show 3d51642d vs pinned commit): flags off match B byte-for-byte on overlay, registry, bridge wiring, Codex runtime, and MCP metadata_only', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  // 1. Overlay JS and CSS byte-identical to B (3d51642d)
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'))
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'))

  // 2. Materialize both commits into isolated temp folders via git show
  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-mcp-live-off-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const cwdDir = path.join(rootTmp, 'cwd')
  const deskDir = path.join(rootTmp, 'desk')
  fs.mkdirSync(cwdDir, { recursive: true })
  fs.mkdirSync(deskDir, { recursive: true, mode: 0o700 })

  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/codex-engine-adapter.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'helper/egdesk-desk-store.mjs',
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
    for (const [k, v] of [
      ['EGDESK_ENGINE_ANTIGRAVITY', prev.agy],
      ['EGDESK_ENGINE_ANTIGRAVITY_RESUME', prev.res],
      ['EGDESK_ENGINE_ANTIGRAVITY_MCP', prev.mcp],
      ['EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE', prev.live],
    ]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })

  const load = async dir => ({
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
    desk: await import(pathToFileURL(path.join(dir, 'helper/egdesk-desk-store.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  // 2a. When EGDESK_ENGINE_ANTIGRAVITY is off (even if _MCP_LIVE=on), bridge wiring is null & ENGINE_IDS identical
  assert.deepEqual(cand.engineAdapter.ENGINE_IDS, base.engineAdapter.ENGINE_IDS)
  for (const env of [
    {},
    { EGDESK_ENGINE_ANTIGRAVITY: 'off' },
    { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' },
  ]) {
    const regB = new base.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      cand.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {} }),
      base.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} }),
    )
  }

  // 2b. With EGDESK_ENGINE_ANTIGRAVITY=on, EGDESK_ENGINE_ANTIGRAVITY_MCP=on, and MCP_LIVE OFF:
  //     describe(), /v1/state publicEngines(), MCP list/read (metadata_only), and selectedSources rejection match B byte-for-byte
  const snap = {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    checkedAt: 1700000000000,
  }

  const deskStore = base.desk.openDeskStore({ dataDir: deskDir, ownerScope: 'off-equiv' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'b-1', type: 'browser', title: 'Example Tab', runtimeState: { uri: 'https://example.com/docs', title: 'Example Tab' } },
        { id: 'b-auth', type: 'browser', title: 'Google Sign In', runtimeState: { uri: 'https://accounts.google.com/signin', title: 'Google Sign In' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  async function exerciseMcpOff(mod) {
    process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
    process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP = 'on'
    delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
    const wiring = mod.bridge.createAntigravityBridgeWiring({
      env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on' },
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      defaultCwd: cwdDir,
      probe: async () => snap,
      getDeskStore: () => deskStore,
      log: () => {},
    })
    await wiring.refresh({ force: true })
    const chat = new mod.runtime.CodexChatRuntime({ engines: reg })
    wiring.attachChat(chat)
    chat.setConnection('antigravity', true)

    const listed = await wiring.mcpServer.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }, { threadId: 't-1', clientThreadId: 'c-1' })
    const readDoc = await wiring.mcpServer.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'b-1' } } }, { threadId: 't-1', clientThreadId: 'c-1' })
    const readAuth = await wiring.mcpServer.handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'b-auth' } } }, { threadId: 't-1', clientThreadId: 'c-1' })
    let selectErr = null
    try {
      await chat.send({
        clientThreadId: 'c-1',
        engineId: 'antigravity',
        cwd: cwdDir,
        selectedSources: [{ id: 's1', kind: 'browser', selectedByUser: true, browserToolPermission: 'observe' }],
        message: 'Read b-1',
      })
    } catch (err) {
      selectErr = { code: err?.code, status: err?.status }
    }
    const publicRows = reg.publicEngines()
    const stats = wiring.engine.stats()
    await wiring.dispose()
    return { listed, readDoc, readAuth, selectErr, publicRows, stats }
  }

  const baseOut = await exerciseMcpOff(base)
  const candOut = await exerciseMcpOff(cand)
  assert.equal(JSON.stringify(candOut), JSON.stringify(baseOut), 'MCP_LIVE off behavior must match B (3d51642d) byte-for-byte')
})
