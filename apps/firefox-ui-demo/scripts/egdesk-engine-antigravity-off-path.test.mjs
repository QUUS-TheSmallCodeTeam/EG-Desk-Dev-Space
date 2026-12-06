// Off-path identity and UI integration test for EGDESK_ENGINE_ANTIGRAVITY.
//
// Rule 1: compares fixed base commit 7ad0339b and the pinned implementation
// commit SHA via `git show` (never HEAD or branch names).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs'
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

const BASE_COMMIT = '7ad0339b'
const CANDIDATE_COMMIT = process.env.EGDESK_ENGINE_ANTIGRAVITY_COMMIT || '175243e9ec9331a194ebe2dde2a6416ec748387f'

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

test('EGDESK_ENGINE_ANTIGRAVITY UI on-path: engine picker, model list, readiness, and Account settings card', () => {
  const agyRow = {
    id: 'antigravity',
    label: 'Antigravity',
    status: 'ready',
    version: '1.5.24',
    versionStatus: 'supported',
    installed: true,
    capabilities: ['stream', 'resume', 'interrupt', 'approvals.command', 'approvals.fileChange', 'modelSelect.perTurn'],
    profiles: [{
      id: 'antigravity-default',
      label: 'Google Antigravity',
      credentialStore: 'antigravity-cli',
      active: true,
      owned: false,
      status: 'available',
      auth: { status: 'signedIn', method: 'google', account: null, planType: null },
      usage: null,
    }],
    models: [
      { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null },
      { id: 'gemini-4-carbon-medium', displayName: 'Gemini 4 Carbon (Medium)', isDefault: false, supportedEfforts: [], defaultEffort: null },
    ],
  }
  const engines = [{ id: 'codex', label: 'Codex', status: 'ready' }, agyRow]
  const choices = ChatState.chatEngineChoices(engines, { isLoggedIn: true })
  const agyChoice = choices.find(c => c.id === 'antigravity')
  assert.ok(agyChoice && agyChoice.selectable && agyChoice.label === 'Antigravity')

  const thread = { id: 't1', type: 'dm', title: 'Codex 1', engineId: 'antigravity', messages: [] }
  const modelView = ChatState.chatModelView(thread, { engineId: 'antigravity', engines })
  assert.equal(modelView.listed, true)
  assert.deepEqual(modelView.models.map(m => m.id), ['gemini-4-neon-high', 'gemini-4-carbon-medium'])
  assert.equal(modelView.defaultModel.id, 'gemini-4-neon-high')

  const ready = ChatState.chatThreadReadiness(thread, { engines, connected: true })
  assert.deepEqual(ready, { engineId: 'antigravity', ready: true, reason: null })

  const signedOutRow = {
    ...agyRow,
    status: 'loginRequired',
    profiles: [{ ...agyRow.profiles[0], auth: { status: 'signedOut', method: null, account: null, planType: null } }],
  }
  const notReady = ChatState.chatThreadReadiness(thread, { engines: [signedOutRow], connected: true })
  assert.equal(notReady.ready, false)
  assert.equal(notReady.reason, ChatState.ANTIGRAVITY_UI_TEXT.readinessLoginRequired)

  const accountSignedIn = AccountSettingsView.antigravityAccountView(engines, { connected: true })
  assert.equal(accountSignedIn.status, 'signedIn')
  assert.equal(accountSignedIn.methodLabel, AccountSettingsView.ANTIGRAVITY_UI_TEXT.signedInMethodLabel)

  const accountSignedOut = AccountSettingsView.antigravityAccountView([signedOutRow], { connected: true })
  assert.equal(accountSignedOut.status, 'signedOut')
  assert.equal(accountSignedOut.login, true)

  const accountOff = AccountSettingsView.antigravityAccountView([{ id: 'codex', status: 'ready' }], { connected: true })
  assert.equal(accountOff, null, 'no Antigravity Settings card when bridge omits antigravity row')

  assert.deepEqual(ChatState.knownChatEngineIds(engines), ['codex', 'antigravity'])
  assert.equal(ChatState.relabelDefaultRoom(thread, 'Antigravity')?.title, 'Antigravity 1')
})

test('rules check: BRIDGE_COMPOSITION, V9 hook scope, pinned first line, no direct egd-design-virtual read, and copy constant', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY'))
  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)
  assert.ok(AccountSettingsView.ANTIGRAVITY_UI_TEXT && typeof AccountSettingsView.ANTIGRAVITY_UI_TEXT.label === 'string')
  // Confirm no direct `egd-design-virtual` class reads were introduced relative to BASE_COMMIT.
  if (!gitSkip) {
    const baseCount = (gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js').match(/egd-design-virtual/g) || []).length
    const curCount = (surface.match(/egd-design-virtual/g) || []).length
    assert.equal(curCount, baseCount, 'no new direct egd-design-virtual class reads')
  }
})

test('off-path identity (git show 7ad0339b vs pinned commit): flag off matches base byte-for-byte on CSS, registry, engine validation, and UI state', { skip: gitSkip }, async t => {
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    t.skip(`base (${BASE_COMMIT}) or pinned candidate (${CANDIDATE_COMMIT}) commit not available`)
    return
  }

  // 1. Stylesheet is byte-identical to 7ad0339b
  const baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
  const candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
  assert.equal(candCss, baseCss, 'CSS must be byte-identical to 7ad0339b')

  // 2. Materialize both commits into isolated temp folders and compare runtime off-path outputs
  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'agy-off-path-'))
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/codex-engine-adapter.mjs',
    'overlay/resources/EGDeskChatState.sys.mjs',
    'overlay/resources/EGDeskAccountSettingsView.sys.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, files)
  materialize(CANDIDATE_COMMIT, candDir, [...files, 'helper/antigravity-engine-bridge.mjs'])

  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY
  t.after(() => { if (prevFlag === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag })

  const load = async dir => ({
    adapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    chatState: await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskChatState.sys.mjs'))),
    accountView: await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskAccountSettingsView.sys.mjs'))),
  })
  const base = await load(baseDir)
  const cand = await load(candDir)
  const candBridge = await import(pathToFileURL(path.join(candDir, 'helper/antigravity-engine-bridge.mjs')))

  // 2a. ENGINE_IDS identical and non-'on' flag values stay completely off
  assert.deepEqual(cand.adapter.ENGINE_IDS, base.adapter.ENGINE_IDS)
  for (const val of [undefined, '', 'off', '1', 'true', 'ON']) {
    const env = val === undefined ? {} : { EGDESK_ENGINE_ANTIGRAVITY: val }
    const reg = new cand.registry.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(candBridge.createAntigravityBridgeWiring({ env, engineRegistry: reg, publicEngines: () => reg.publicEngines(), sendJson: () => {} }), null)
    assert.throws(() => cand.adapter.validateEngineAdapter({
      id: 'antigravity', describe: () => ({}), refresh: async () => ({}), capabilities: () => new Set(['stream']),
      ownerKey: () => null, isReady: () => false, startThread: () => {}, resumeThread: () => {}, releaseThread: () => {},
      startTurn: () => {}, interruptTurn: () => {}, respond: () => true, subscribe: () => () => {}, dispose: async () => {},
    }, { env }), { code: 'INVALID_ENGINE_ADAPTER' })
  }

  // 2b. EngineRegistry.publicEngines() identical when flag is off
  const makePublic = mod => {
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register(mod.codex.createCodexEngineAdapter({
      request: async () => ({}), respond: () => {}, isReady: () => true,
      describe: () => mod.codex.describeCodexEngine({ ready: true, version: '0.162.1', auth: { isLoggedIn: true, authMode: 'chatgpt' } }),
    }))
    reg.describe(mod.registry.describeClaudeEngine({ installed: true, version: '2.1.332', versionStatus: 'supported', auth: { status: 'signedIn', method: 'claudeai', label: 'Claude Max' } }))
    return reg.publicEngines()
  }
  const baseEngines = makePublic(base)
  const candEngines = makePublic(cand)
  assert.deepEqual(candEngines, baseEngines)

  // 2c. UI state helpers return byte-identical projections on off-path engines[]
  const auth = { isLoggedIn: true, authMode: 'chatgpt', planType: 'pro' }
  const codexThread = { id: 't-codex', type: 'dm', title: 'Codex 1', engineId: 'codex', messages: [] }
  const claudeThread = { id: 't-claude', type: 'dm', title: 'Claude 1', engineId: 'claude', messages: [] }
  assert.deepEqual(cand.chatState.chatEngineChoices(candEngines, auth), base.chatState.chatEngineChoices(baseEngines, auth))
  assert.deepEqual(cand.chatState.knownChatEngineIds(candEngines), base.chatState.knownChatEngineIds(baseEngines))
  assert.deepEqual(cand.chatState.chatThreadReadiness(codexThread, { engines: candEngines, authStatus: auth, connected: true }),
    base.chatState.chatThreadReadiness(codexThread, { engines: baseEngines, authStatus: auth, connected: true }))
  assert.deepEqual(cand.chatState.chatThreadReadiness(claudeThread, { engines: candEngines, authStatus: auth, connected: true }),
    base.chatState.chatThreadReadiness(claudeThread, { engines: baseEngines, authStatus: auth, connected: true }))
  assert.deepEqual(cand.accountView.claudeAccountView(candEngines, { connected: true }),
    base.accountView.claudeAccountView(baseEngines, { connected: true }))
  assert.equal(cand.accountView.antigravityAccountView(candEngines, { connected: true }), null)
})
