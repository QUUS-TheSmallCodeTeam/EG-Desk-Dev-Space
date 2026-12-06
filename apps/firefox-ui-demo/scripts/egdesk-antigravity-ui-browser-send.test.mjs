// Regression, reproduction, and off-path byte-identity tests for S10-ui-fix:
// Antigravity UI browser card attachment send (behind existing default-off flag
// EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE) and pre-call opaqueBlocked telemetry.
//
// Rule 1: compares fixed base commit B (aa7d942b7f90776c3d97b03a59cd1dc38688568c)
// against the pinned implementation commit SHA via `git show` (never HEAD or branch names).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  antigravityLiveBrowserCapable,
  claudeBrowserSendPlan,
} from '../overlay/resources/EGDeskClaudeBrowserSend.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs'
import { EngineRegistry } from '../helper/engine-registry.mjs'
import { createCodexEngineAdapter } from '../helper/codex-engine-adapter.mjs'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'
import { createAntigravityLiveBrowserObserver } from '../helper/antigravity-live-browser-observer.mjs'
import { createEgdeskReadOnlyCardReader } from '../helper/antigravity-card-mcp-server.mjs'
import { openDeskStore } from '../helper/egdesk-desk-store.mjs'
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

const BASE_COMMIT = 'aa7d942b7f90776c3d97b03a59cd1dc38688568c'
const CANDIDATE_COMMIT = process.env.EGDESK_S10_UI_FIX_COMMIT || '5a778c32b89f38f1400eda2bc76997927f334c29'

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

const browserCard = (permission = 'observe', id = 'b-1', over = {}) => ({
  id,
  kind: 'browser',
  selectedByUser: true,
  browserToolPermission: permission,
  sourceRef: { viewId: id, uri: 'https://example.test/page', title: 'Example' },
  browserToolSelection: { token: `tok-${id}`, threadId: 'room-agy-1' },
  ...over,
})
const fileInput = { id: 'f-1', kind: 'file' }

test('antigravityLiveBrowserCapable detects runtime.mcp.live.enabled === true on the antigravity engine row only', () => {
  assert.equal(ChatState.antigravityLiveBrowserCapable, antigravityLiveBrowserCapable)
  assert.equal(antigravityLiveBrowserCapable([
    { id: 'codex', status: 'ready' },
    { id: 'antigravity', status: 'ready', runtime: { mcp: { enabled: true, live: { enabled: true, observed: 0, opaqueBlocked: 0, failed: 0 } } } },
  ]), true)
  for (const engines of [
    undefined,
    null,
    [],
    [{ id: 'antigravity', status: 'ready' }],
    [{ id: 'antigravity', status: 'ready', runtime: { mcp: { enabled: true } } }],
    [{ id: 'antigravity', status: 'ready', runtime: { mcp: { enabled: true, live: { enabled: false } } } }],
    [{ id: 'antigravity', status: 'ready', runtime: { mcp: { enabled: true, live: { enabled: 'on' } } } }],
    [{ id: 'claude', status: 'ready', runtime: { mcp: { enabled: true, live: { enabled: true } } } }],
  ]) {
    assert.equal(antigravityLiveBrowserCapable(engines), false)
  }
})

test('claudeBrowserSendPlan for antigravity: flag off keeps captureInputs unchanged; flag on skips capture only for user-selected observe browser cards', () => {
  const obs1 = browserCard('observe', 'b-1')
  const obs2 = browserCard('observe', 'b-2')
  const act1 = browserCard('interact', 'b-3')
  const unselected = browserCard('observe', 'b-4', { selectedByUser: false })

  // Flag OFF: identical to base commit B (captureInputs keeps all inputs, live: false)
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: false, selectedInputs: [obs1], threadInputs: [obs1] }),
    { refuse: false, live: false, captureInputs: [obs1] },
  )
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'antigravity', selectedInputs: [obs1], threadInputs: [obs1] }),
    { refuse: false, live: false, captureInputs: [obs1] },
  )

  // Flag ON + observe-only user-selected browser cards: live: true, captureInputs: []
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, selectedInputs: [obs1], threadInputs: [obs1] }),
    { refuse: false, live: true, captureInputs: [] },
  )
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, selectedInputs: [obs1, obs2], threadInputs: [obs1, obs2] }),
    { refuse: false, live: true, captureInputs: [] },
  )

  // Flag ON + empty inputs: plain message send (live: false, captureInputs: [])
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, selectedInputs: [], threadInputs: [] }),
    { refuse: false, live: false, captureInputs: [] },
  )

  // Flag ON + non-observe / mixed / unselected / briefingInputs: never bypasses observe-only restriction
  for (const bad of [
    { selectedInputs: [act1], threadInputs: [act1] },
    { selectedInputs: [obs1, act1], threadInputs: [obs1, act1] },
    { selectedInputs: [obs1, fileInput], threadInputs: [obs1, fileInput] },
    { selectedInputs: [unselected], threadInputs: [unselected] },
    { selectedInputs: [obs1], threadInputs: [obs1], briefingInputs: 1 },
  ]) {
    const plan = claudeBrowserSendPlan({ engineId: 'antigravity', antigravityLive: true, ...bad })
    assert.deepEqual(plan, { refuse: false, live: false, captureInputs: bad.selectedInputs })
  }

  // Other engines ignore antigravityLive completely
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'codex', antigravityLive: true, selectedInputs: [obs1, act1] }),
    { refuse: false, live: false, captureInputs: [obs1] },
  )
  assert.deepEqual(
    claudeBrowserSendPlan({ engineId: 'other', antigravityLive: true, selectedInputs: [obs1] }),
    { refuse: false, live: false, captureInputs: [obs1] },
  )
})

test('S10 Blocker #1 repro & fix: antigravity live observe payload omits context fields and passes CodexChatRuntime.assertEngineContext', () => {
  const obs = browserCard('observe', 'egd-browser-card-6')
  const thread = {
    id: 'local-agy-1',
    clientThreadId: 'room-agy-1',
    engineId: 'antigravity',
    cwd: '/tmp/agy-test',
    profileEnabled: false,
  }

  // Simulate eg-desk-surface.uc.js sendMessage assembly when antigravityLiveSend === true
  const antigravityLiveSend = true
  const runtimeConfig = {
    engineId: 'antigravity',
    channelContext: true,
    contextCapabilities: antigravityLiveSend ? null : { read: true, reader: true, publishBriefing: true },
    contextResolution: antigravityLiveSend ? null : { resolutionId: 'res-1', chosen: ['egd-browser-card-6'] },
  }
  if (!antigravityLiveSend) runtimeConfig.contextSnapshotIds = []

  const chatRequest = ChatState.buildChatRequest(thread, 'Read the selected browser card', 'req-s10-1', runtimeConfig)
  chatRequest.selectedSources = [obs]
  chatRequest.browserTransportId = 'transport-1'
  if (!antigravityLiveSend) chatRequest.executionPolicy = { mode: 'browserBounded' }

  // Verify wire shape: selectedSources + browserTransportId present; context fields and executionPolicy absent
  assert.equal('contextSnapshotIds' in chatRequest, false)
  assert.equal('contextCapabilities' in chatRequest, false)
  assert.equal('contextResolution' in chatRequest, false)
  assert.equal('executionPolicy' in chatRequest, false)
  assert.deepEqual(chatRequest.selectedSources, [obs])
  assert.equal(chatRequest.browserTransportId, 'transport-1')

  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  const chat = new CodexChatRuntime({ engines: reg })

  // With MCP_LIVE OFF (no observer attached): assertEngineContext still rejects selectedSources
  assert.throws(
    () => chat.assertEngineContext(chatRequest, 'antigravity'),
    { code: 'ANTIGRAVITY_CONTEXT_UNSUPPORTED' },
  )

  // With MCP_LIVE ON (observer attached): assertEngineContext accepts the clean live request
  const observer = createAntigravityLiveBrowserObserver()
  chat.setAntigravityLiveBrowser(observer)
  assert.doesNotThrow(() => chat.assertEngineContext(chatRequest, 'antigravity'))

  // Repro guard: if contextSnapshotIds were non-empty, assertEngineContext would reject with 409
  assert.throws(
    () => chat.assertEngineContext({ ...chatRequest, contextSnapshotIds: ['snap-1'] }, 'antigravity'),
    { code: 'ANTIGRAVITY_CONTEXT_UNSUPPORTED' },
  )
})

test('S10 Minor #2: pre-call opaque deskStore guard increments runtime.mcp.live.opaqueBlocked for selected cards only, without invoking observeLiveCard', async t => {
  const deskDir = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-s10-opaque-'))
  t.after(() => fs.rmSync(deskDir, { recursive: true, force: true }))
  const deskStore = openDeskStore({ dataDir: deskDir, ownerScope: 's10-opaque' })
  t.after(() => deskStore.close())
  deskStore.saveCurrent({
    parentGeneration: null,
    reason: 'explicit',
    state: {
      cards: [
        { id: 'c-auth-selected', type: 'browser', title: 'Google Sign In', runtimeState: { uri: 'https://accounts.google.com/v3/signin/rejected', title: 'Google Sign In' } },
        { id: 'c-auth-unselected', type: 'browser', title: 'Other Auth', runtimeState: { uri: 'https://accounts.google.com/signin', title: 'Other Auth' } },
      ],
      memos: [],
      shapes: [],
    },
  })

  const events = []
  const observer = createAntigravityLiveBrowserObserver({
    getDeskStore: () => deskStore,
    onEvent: ev => events.push(ev),
  })
  t.after(() => observer.dispose())

  let observeCalled = 0
  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    listLiveCards: ctx => observer.listLiveCards(ctx),
    observeLiveCard: (cardId, ctx) => {
      observeCalled++
      return observer.observeLiveCard(cardId, ctx)
    },
    onOpaqueLiveCardBlocked: (cardId, ctx) => observer.recordOpaqueBlock(cardId, ctx),
  })

  const prepared = observer.prepareTurn({
    clientThreadId: 'room-opaque-1',
    browserTransportId: 'transport-1',
    selectedSources: [
      browserCard('observe', 'c-auth-selected', {
        sourceRef: { viewId: 'c-auth-selected', uri: 'https://accounts.google.com/v3/signin/rejected', title: 'Google Sign In' },
        browserToolSelection: { token: 'tok-auth', threadId: 'room-opaque-1' },
      }),
    ],
  })
  const binding = await observer.bindTurn(prepared, { threadId: 'thread-opaque-1' })
  t.after(() => binding.release())

  // Reading selected opaque card: refused before observeLiveCard, increments opaqueBlocked
  const resSelected = await reader.readCard('c-auth-selected', { threadId: 'thread-opaque-1', clientThreadId: 'room-opaque-1' })
  assert.equal(resSelected.isError, false)
  assert.equal(resSelected.body.status, 'refused')
  assert.equal(resSelected.body.code, 'BROWSER_CARD_OPAQUE')
  assert.equal(observeCalled, 0, 'pre-call guard must not invoke observeLiveCard')
  assert.equal(observer.stats().opaqueBlocked, 1)
  assert.equal(events.filter(e => e.kind === 'live_observe' && e.outcome === 'blocked' && e.reason === 'opaque_url').length, 1)

  // Reading unselected opaque card: refused before observeLiveCard, does NOT increment opaqueBlocked
  const resUnselected = await reader.readCard('c-auth-unselected', { threadId: 'thread-opaque-1', clientThreadId: 'room-opaque-1' })
  assert.equal(resUnselected.isError, false)
  assert.equal(resUnselected.body.status, 'refused')
  assert.equal(resUnselected.body.code, 'BROWSER_CARD_OPAQUE')
  assert.equal(observeCalled, 0)
  assert.equal(observer.stats().opaqueBlocked, 1)
})

test('surface wiring & rules: BRIDGE_COMPOSITION has EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE, V9 hook scope clean, onCodexChange first line preserved', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE'))
  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)
  // The live decision belongs to this draft's token, not the shared send assembly.
  assert.ok(surface.includes('if (!ChatState.antigravityLiveBrowserCapable(state.codex.engines)) return false;'))
  assert.ok(surface.includes("if (engineId === 'antigravity' && antigravityLiveDraft(selectedInputs, submittedDraft.briefingInputs.length)) token.antigravityLiveSend = true;"))
  assert.ok(surface.includes('if (token.antigravityLiveSend === true) return [];'))
  assert.ok(surface.includes('if (token.antigravityLiveSend === true) omitAntigravityLiveContext(chatRequest);'))
})

test('off-path byte-identity (git show aa7d942b vs pinned commit): with EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE off, behavior matches B byte-for-byte', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  // 1. Overlay CSS is byte-identical to B (aa7d942b)
  assert.equal(
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'),
  )

  // 2. Materialize both commits via git show into isolated temp folders
  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-s10-uifix-off-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const cwdDir = path.join(rootTmp, 'cwd')
  const deskDir = path.join(rootTmp, 'desk')
  fs.mkdirSync(cwdDir, { recursive: true })
  fs.mkdirSync(deskDir, { recursive: true, mode: 0o700 })

  const files = [
    'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs',
    'overlay/resources/EGDeskChatState.sys.mjs',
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
    browserSend: await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs'))),
    chatState: await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskChatState.sys.mjs'))),
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
    desk: await import(pathToFileURL(path.join(dir, 'helper/egdesk-desk-store.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)

  // 2a. Frontend plan & ChatState outputs with MCP_LIVE off match B byte-for-byte
  const sampleInputs = [browserCard('observe', 'b-1'), browserCard('interact', 'b-2'), fileInput]
  const sampleThread = { id: 't-agy', clientThreadId: 'c-agy', engineId: 'antigravity', cwd: cwdDir, profileEnabled: false }
  const exerciseFrontendOff = mod => ({
    antigravityObserve: mod.browserSend.claudeBrowserSendPlan({ engineId: 'antigravity', selectedInputs: [sampleInputs[0]], threadInputs: [sampleInputs[0]] }),
    antigravityMixed: mod.browserSend.claudeBrowserSendPlan({ engineId: 'antigravity', selectedInputs: sampleInputs, threadInputs: sampleInputs }),
    claudeOff: mod.browserSend.claudeBrowserSendPlan({ engineId: 'claude', capable: false, selectedInputs: sampleInputs, threadInputs: sampleInputs }),
    claudeOn: mod.browserSend.claudeBrowserSendPlan({ engineId: 'claude', capable: true, selectedInputs: [sampleInputs[0], sampleInputs[1]], threadInputs: [sampleInputs[0], sampleInputs[1]] }),
    codex: mod.browserSend.claudeBrowserSendPlan({ engineId: 'codex', selectedInputs: sampleInputs, threadInputs: sampleInputs }),
    keptLive: mod.browserSend.claudeKeptInputs(true, sampleInputs),
    keptOff: mod.browserSend.claudeKeptInputs(false, sampleInputs),
    chatReq: mod.chatState.buildChatRequest(sampleThread, 'Hello', 'req-off-1', {
      engineId: 'antigravity',
      contextSnapshotIds: [],
      contextCapabilities: mod.chatState.contextCapabilitiesForRequest(sampleThread, null, [], null),
      contextResolution: null,
    }),
  })
  assert.equal(
    JSON.stringify(exerciseFrontendOff(cand)),
    JSON.stringify(exerciseFrontendOff(base)),
    'frontend off-path behavior must match B (aa7d942b) byte-for-byte',
  )

  // 2b. Backend with EGDESK_ENGINE_ANTIGRAVITY off -> null wiring & identical ENGINE_IDS
  assert.deepEqual(cand.engineAdapter.ENGINE_IDS, base.engineAdapter.ENGINE_IDS)
  for (const env of [{}, { EGDESK_ENGINE_ANTIGRAVITY: 'off' }, { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }]) {
    const regB = new base.registry.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      cand.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {} }),
      base.bridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} }),
    )
  }

  // 2c. Backend with ANTIGRAVITY=on, MCP=on, MCP_LIVE OFF -> MCP list/read (normal + opaque), selectedSources rejection, publicEngines, stats match B byte-for-byte
  const snap = {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    checkedAt: 1700000000000,
  }
  const deskStore = base.desk.openDeskStore({ dataDir: deskDir, ownerScope: 's10-off-equiv' })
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

  async function exerciseBackendOff(mod) {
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

  const baseOut = await exerciseBackendOff(base)
  const candOut = await exerciseBackendOff(cand)
  assert.equal(JSON.stringify(candOut), JSON.stringify(baseOut), 'backend MCP_LIVE off behavior must match B (aa7d942b) byte-for-byte')
})
