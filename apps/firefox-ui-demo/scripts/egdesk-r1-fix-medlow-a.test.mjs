// Regression and git-show off-path byte-identity tests for R1-fix-medlow-a
// ([v-10a]): M2, M3, M4, M9, and L4 behind existing default-off flags (zero new flags).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  EngineRegistry,
  describeAntigravityEngine,
  describeClaudeEngine,
} from '../helper/engine-registry.mjs'
import { createAntigravityBridgeWiring } from '../helper/antigravity-engine-bridge.mjs'
import { createAntigravityEngineAdapter } from '../helper/antigravity-engine-adapter.mjs'
import { createAntigravityTranslator } from '../helper/antigravity-acp-translate.mjs'
import { createAntigravityLiveBrowserObserver } from '../helper/antigravity-live-browser-observer.mjs'
import {
  attachStdioMcpBridge,
  createHttpMcpForwarder,
} from '../helper/antigravity-card-mcp-stdio.mjs'
import {
  buildAntigravityResumeSummary,
  readPriorMessagesFromStore,
} from '../helper/antigravity-engine-resume.mjs'
import { BrowserToolTransport } from '../helper/codex-browser-tool-transport.mjs'
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs'
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs'
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs'

globalThis.JSWindowActorChild ||= class {}
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(APP_DIR, '..', '..')
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
const BASE_COMMIT = '64653080b6300c57be7c8506447d34c18f6751fa'
const CANDIDATE_COMMIT = process.env.R1_FIX_MEDLOW_A_COMMIT || '24fce07d9e217cca3e00201992194a47369ac13f'
const STDIO_SCRIPT = path.join(APP_DIR, 'helper/antigravity-card-mcp-stdio.mjs')

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(TMP_ROOT, prefix))
}

function fakeNode(id = '', kind = 'card') {
  const n = { id, kind, attrs: new Map(), children: [], writes: [], parent: null, classes: new Set(), payload: null, isConnected: true }
  n.classList = {
    contains: c => n.classes.has(c),
    add: c => { n.writes.push(`class+ ${c}`); n.classes.add(c) },
    remove: c => { n.writes.push(`class- ${c}`); n.classes.delete(c) },
  }
  n.setAttribute = (k, v) => { n.writes.push(`attr ${k}=${v}`); n.attrs.set(k, String(v)) }
  n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null)
  n.removeAttribute = k => { n.writes.push(`unattr ${k}`); n.attrs.delete(k) }
  n.appendChild = child => { n.writes.push('append'); child.parent = n; n.children.push(child); return child }
  n.remove = () => {
    if (n.parent) {
      n.parent.writes.push('remove')
      n.parent.children = n.parent.children.filter(c => c !== n)
      n.parent = null
    }
  }
  return n
}

// ---- M2: describeClaudeEngine() must not spread Antigravity telemetry ----

test('M2: describeClaudeEngine omits Antigravity resume/mcp telemetry while describeAntigravityEngine retains it', () => {
  const check = {
    installed: true,
    version: '2.1.300',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'claudeai', label: 'Claude', account: 'user@example.test', planType: 'max' },
  }
  const liveWithTelemetry = {
    minVersion: '2.1.205',
    capabilities: ['stream'],
    residentProcesses: 1,
    residentLimit: 2,
    idleTimeoutMs: 300000,
    resume: { enabled: true, lastMode: 'session_load', counts: { session_load: 2, summary_fallback: 0 } },
    mcp: { enabled: true, calls: 3, allowed: 3, rejected: 0 },
  }

  const claude = describeClaudeEngine(check, liveWithTelemetry)
  assert.deepEqual(claude.runtime, { residentProcesses: 1, residentLimit: 2, idleTimeoutMs: 300000 })
  assert.equal(Object.hasOwn(claude.runtime, 'resume'), false)
  assert.equal(Object.hasOwn(claude.runtime, 'mcp'), false)

  const agy = describeAntigravityEngine(
    { installed: true, version: '1.5.24', versionStatus: 'supported', auth: { status: 'signedIn', method: 'google', account: 'user@example.test' } },
    liveWithTelemetry,
  )
  assert.equal(agy.runtime.resume.enabled, true)
  assert.equal(agy.runtime.mcp.enabled, true)
  assert.equal(agy.runtime.mcp.calls, 3)
})

// ---- M3: sensitive URL heuristics, Shadow DOM depth fail-closed, individual CSS transforms, label/toggle password tracking ----

test('M3: isSensitivePreviewUrl blocks percent-encoded paths, extensions, SPA hash routes, AI/metadata hosts, about pages, and secret params', () => {
  const mustBlock = [
    'https://portal.example.test/%6cogin',
    'https://portal.example.test/%256cogin',
    'https://portal.example.test/%6cogin/%ZZ',
    'https://portal.example.test/%6cogin%2fhome',
    'https://portal.example.test/login.php',
    'https://portal.example.test/login.html',
    'https://portal.example.test/signin.aspx',
    'https://portal.example.test/oauth2callback',
    'https://portal.example.test/oauth-callback?from=app',
    'https://app.example.test/#/login',
    'https://app.example.test/#/login.html',
    'https://app.example.test/#/%6cogin',
    'https://app.example.test/#/oauth?access_token=sample_tok_1',
    'https://app.example.test/#/settings/tokens',
    'https://app.example.test/#!/checkout',
    'https://app.example.test/#/view?jwt=sample_jwt_1',
    'https://app.example.test/#/view?session_id=sample_sid_1',
    'https://app.example.test/#/view?client_secret=sample_cs_1',
    'https://portal.example.test/page?jwt=sample_jwt_2',
    'https://portal.example.test/page?session_id=sample_sid_2',
    'https://portal.example.test/page?client_secret=sample_cs_2',
    'https://anthropic.com/pricing',
    'https://docs.anthropic.com/en/docs',
    'https://chatgpt.com/c/abc',
    'https://claude.com/',
    'https://platform.openai.com/docs',
    'about:neterror?e=dnsNotFound',
    'about:privatebrowsing',
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.170.2/v2/credentials',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/',
    'http://metadata.google.internal/computeMetadata/v1/',
  ]
  for (const url of mustBlock) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(url), true, `expected sensitive: ${url}`)
  }

  for (const allowed of [
    'https://docs.example.test/manual?v=2&tab=guide#section-intro',
    'https://en.wikipedia.org/wiki/Spatial_memory',
    'http://127.0.0.1:8080/page',
  ]) {
    assert.equal(ScreenshotMask.isSensitivePreviewUrl(allowed), false, `expected non-sensitive: ${allowed}`)
  }
})

function makeChildEnv(styleResolver) {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc = { title: 'Test', readyState: 'complete', nodeType: 9, location: { href: 'https://app.example.test/page' } }
  const makeEl = (tagName, rect, attrs = {}, extra = {}) => ({
    ownerDocument: doc,
    isConnected: true,
    tagName,
    parentElement: null,
    nodeType: 1,
    getAttribute: name => (Object.hasOwn(attrs, name) ? attrs[name] : null),
    getBoundingClientRect: () => rect,
    ...extra,
  })
  doc.body = makeEl('BODY', { left: 0, top: 0, width: 800, height: 600 })
  doc.documentElement = makeEl('HTML', { left: 0, top: 0, width: 800, height: 600 })
  doc.activeElement = doc.body
  doc.createTreeWalker = () => ({ nextNode: () => null })
  const win = {
    location: doc.location,
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    getComputedStyle: node => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      transform: 'none',
      scale: 'none',
      rotate: 'none',
      translate: 'none',
      zoom: '1',
      ...(styleResolver ? styleResolver(node) : {}),
    }),
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    setTimeout,
  }
  actor.document = doc
  actor.contentWindow = win
  actor.manager = { innerWindowId: 11 }
  actor.browsingContext = { id: 22 }
  return { actor, doc, makeEl }
}

test('M3: Shadow DOM depth > 16 marks scan truncated (fail-closed) while depth <= 16 succeeds', () => {
  function buildNestedShadow(depth) {
    const { actor, doc, makeEl } = makeChildEnv()
    let currentRoot = doc
    for (let i = 0; i < depth; i++) {
      const host = makeEl('DIV', { left: 0, top: 0, width: 100, height: 40 })
      const shadow = { host, ownerDocument: doc, querySelectorAll: () => [] }
      host.openOrClosedShadowRoot = shadow
      currentRoot.querySelectorAll = () => [host]
      currentRoot = shadow
    }
    return actor
  }

  const okActor = buildNestedShadow(16)
  const okScan = okActor.scanRoots(okActor.document, { classify: false })
  assert.equal(okScan.truncated, false, 'depth 16 fits inside limit')
  assert.equal(okActor.screenshotMask().complete, true)

  const deepActor = buildNestedShadow(17)
  const deepScan = deepActor.scanRoots(deepActor.document, { classify: false })
  assert.equal(deepScan.truncated, true, 'depth > 16 must set truncated=true')
  const mask = deepActor.screenshotMask()
  assert.equal(mask.complete, false)
  assert.equal(mask.incompleteReason, 'scan-budget')
})

test('M3: coverRect rejects individual CSS scale, rotate, translate, and zoom on iframe or its ancestor', () => {
  for (const [label, frameStyle, wrapStyle] of [
    ['iframe scale', { scale: '1.25' }, null],
    ['iframe rotate', { rotate: '12deg' }, null],
    ['iframe translate', { translate: '20px 0px' }, null],
    ['iframe zoom numeric', { zoom: '1.5' }, null],
    ['iframe zoom percent', { zoom: '125%' }, null],
    ['wrapper scale', {}, { scale: '0.8' }],
    ['wrapper zoom', {}, { zoom: '0.9' }],
  ]) {
    const { actor, doc, makeEl } = makeChildEnv(node => node?._style || {})
    const wrapper = makeEl('DIV', { left: 0, top: 0, width: 500, height: 400 }, {}, { _style: wrapStyle || {} })
    const innerDoc = { nodeType: 9, location: { href: 'https://app.example.test/inner' }, querySelectorAll: () => [] }
    const pw = makeEl('INPUT', { left: 10, top: 10, width: 120, height: 28 }, { type: 'password' }, { ownerDocument: innerDoc, type: 'password' })
    innerDoc.querySelectorAll = () => [pw]
    const iframe = makeEl('IFRAME', { left: 20, top: 20, width: 300, height: 200 }, {}, {
      parentElement: wrapper,
      contentDocument: innerDoc,
      _style: frameStyle,
    })
    doc.querySelectorAll = () => [wrapper, iframe]

    const report = actor.screenshotMask()
    assert.equal(report.complete, false, `${label} must fail closed`)
    assert.equal(report.incompleteReason, 'frame-transform', `${label} must report frame-transform`)
  }

  // Identity styles (none / zoom 1 / 100%) still succeed
  const { actor, doc, makeEl } = makeChildEnv(node => node?._style || {})
  const innerDoc = { nodeType: 9, location: { href: 'https://app.example.test/inner' }, querySelectorAll: () => [] }
  const pw = makeEl('INPUT', { left: 10, top: 10, width: 120, height: 28 }, { type: 'password' }, { ownerDocument: innerDoc, type: 'password' })
  innerDoc.querySelectorAll = () => [pw]
  const iframe = makeEl('IFRAME', { left: 20, top: 20, width: 300, height: 200 }, {}, {
    contentDocument: innerDoc,
    _style: { transform: 'none', scale: 'none', rotate: 'none', translate: 'none', zoom: '100%' },
  })
  doc.querySelectorAll = () => [iframe]
  const clean = actor.screenshotMask()
  assert.equal(clean.complete, true)
  assert.equal(clean.regions.length, 1)
})

test('M3: password fields toggled to type=text and label-only sensitive inputs remain masked', () => {
  const { actor, doc, makeEl } = makeChildEnv()
  const toggled = makeEl('INPUT', { left: 10, top: 10, width: 140, height: 28 }, { type: 'password' }, { type: 'password' })
  const labelWrap = makeEl('LABEL', { left: 10, top: 50, width: 200, height: 30 }, {}, { textContent: 'Account Password' })
  const labelOnly = makeEl('INPUT', { left: 10, top: 50, width: 140, height: 28 }, { type: 'text' }, { type: 'text', parentElement: labelWrap })
  const plain = makeEl('INPUT', { left: 10, top: 90, width: 140, height: 28 }, { type: 'text', placeholder: 'Display name' }, { type: 'text' })
  doc.querySelectorAll = () => [toggled, labelWrap, labelOnly, plain]

  // First pass sees toggled as password
  assert.equal(actor.screenshotMask().regions.length, 2)

  // User clicks "Show password": input type becomes text
  toggled.type = 'text'
  toggled.getAttribute = name => (name === 'type' ? 'text' : null)

  assert.equal(actor.isSensitiveControl(toggled), true, 'previously seen password input stays sensitive after toggle')
  assert.equal(actor.screenshotSensitiveReason(toggled), 'password')
  assert.equal(actor.isSensitiveControl(labelOnly), true, 'input inside Password label stays sensitive')
  assert.equal(actor.isSensitiveControl(plain), false)

  const afterToggle = actor.screenshotMask()
  assert.equal(afterToggle.complete, true)
  assert.equal(afterToggle.regions.length, 2)
})

// ---- M4: W4 EGDeskAgentOn setEdgeTrace kind, renderMark sync, dropCard, disconnected pruning, dispose ----

function createOnsiteHarness(on = true) {
  const h = { t: 0, on, timers: new Map(), next: 1, cleared: [], made: [], updated: [], edgeChanges: 0 }
  h.ctrl = AgentOn.createOnsitePresence({
    isOn: () => h.on,
    setTimer: (fn, ms) => { const id = h.next++; h.timers.set(id, { fn, at: h.t + ms, ms }); return id },
    clearTimer: id => { h.cleared.push(id); h.timers.delete(id) },
    face: (_avatar, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
    make: payload => {
      const m = fakeNode('', 'mark')
      m.classes.add(AgentOn.AGENT_ONSITE_CLASS)
      m.payload = payload
      h.made.push(m)
      return m
    },
    update: (mark, payload) => {
      mark.payload = payload
      h.updated.push({ mark, payload })
    },
    onEdgeChange: () => { h.edgeChanges += 1 },
  })
  h.pass = ms => {
    h.t += ms
    for (const [id, timer] of [...h.timers]) {
      if (timer.at <= h.t) {
        h.timers.delete(id)
        timer.fn()
      }
    }
  }
  return h
}

test('M4: setEdgeTrace preserves browser/file kind through pulseArrival and handleEdgeDotClick', () => {
  const h = createOnsiteHarness(true)
  for (const [cardId, kind, fact] of [
    ['egd-browser-card-m4', 'browser', AgentOn.onsiteCardFact('browser', { badgeView: { mode: 'operating' }, identityView: { shown: true, name: 'Codex', profileId: 'codex' }, stepLine: 'Reading' })],
    ['egd-file-card-m4', 'file', AgentOn.onsiteCardFact('file', { badge: { busy: true, name: 'Sky', profileId: 'sky', files: ['src/app.js'] } })],
  ]) {
    const card = fakeNode(cardId, 'card')
    assert.equal(h.ctrl.sync(card, fact), true)
    assert.equal(h.ctrl.edgeInfo(cardId)?.kind, kind)
    assert.equal(h.ctrl.sync(card, null), true)
    assert.equal(h.ctrl.edgeInfo(cardId)?.kind, kind)
    assert.equal(h.ctrl.edgeInfo(cardId)?.state, 'done')

    h.pass(AgentOn.AGENT_ONSITE_DONE_MS)
    assert.equal(card.children.length, 0)
    assert.equal(h.ctrl.handleEdgeDotClick(card), true)
    assert.equal(card.children.length, 1)
    assert.equal(card.children[0].getAttribute(AgentOn.AGENT_ONSITE_KIND_ATTR), kind)
  }
})

test('M4: renderMark signature match syncs marks/cards (no TypeError), dropCard & disconnected pruning & dispose clean up', () => {
  // 1. Pre-existing DOM mark matching done signature must not throw TypeError and must register in marks/cards
  const h1 = createOnsiteHarness(true)
  const card1 = fakeNode('egd-browser-card-sig', 'card')
  const doneFact = { kind: 'browser', state: 'done', name: 'Codex', agentKey: 'codex', colorSlot: 0, statusText: AgentOn.AGENT_ONSITE_TEXT.done }
  const preExisting = fakeNode('', 'mark')
  preExisting.classes.add(AgentOn.AGENT_ONSITE_CLASS)
  const sig = ['browser', 'done', 'Codex', 0, AgentOn.AGENT_ONSITE_TEXT.done, 'C', ''].join('\u0000')
  preExisting.setAttribute(AgentOn.AGENT_ONSITE_SIG_ATTR, sig)
  card1.appendChild(preExisting)

  assert.equal(h1.ctrl.sync(card1, doneFact), true)
  assert.equal(h1.timers.size, 2, 'done card timer + edge timer registered without TypeError')
  h1.pass(AgentOn.AGENT_ONSITE_DONE_MS)
  assert.equal(card1.children.length, 0, 'pre-existing mark removed on done timer expiry')

  // 2. dropCard removes mark + timer + edge trace
  const h2 = createOnsiteHarness(true)
  const card2 = fakeNode('egd-browser-card-drop', 'card')
  h2.ctrl.sync(card2, { kind: 'browser', state: 'working', name: 'Codex', agentKey: 'codex', statusText: 'Working' })
  assert.deepEqual(h2.ctrl.activeEdgeIds(), ['egd-browser-card-drop'])
  assert.equal(h2.ctrl.dropCard(card2), true)
  assert.equal(card2.children.length, 0)
  assert.deepEqual(h2.ctrl.activeEdgeIds(), [])

  // 3. Disconnected card (isConnected === false) is pruned automatically
  const card3 = fakeNode('egd-file-card-closed', 'card')
  h2.ctrl.sync(card3, { kind: 'file', state: 'working', name: 'Codex', agentKey: 'codex', statusText: 'Editing' })
  assert.deepEqual(h2.ctrl.activeEdgeIds(), ['egd-file-card-closed'])
  card3.isConnected = false
  assert.deepEqual(h2.ctrl.activeEdgeIds(), [])
  assert.equal(h2.ctrl.edgeInfo('egd-file-card-closed'), null)
  assert.equal(card3.children.length, 0)

  // 4. dispose() clears everything and permanently disables the controller
  const card4 = fakeNode('egd-chat-card-dispose', 'card')
  h2.ctrl.sync(card4, { kind: 'chat', state: 'done', name: 'Codex', agentKey: 'codex', statusText: 'Done' })
  assert.ok(h2.timers.size > 0)
  h2.ctrl.dispose()
  assert.equal(h2.timers.size, 0)
  assert.equal(card4.children.length, 0)
  assert.deepEqual(h2.ctrl.activeEdgeIds(), [])
  assert.equal(h2.ctrl.sync(card4, { kind: 'chat', state: 'working', name: 'Codex', agentKey: 'codex' }), false)
  assert.equal(h2.timers.size, 0)
})

// ---- M9: Antigravity runtime/adapter error handling (5 items) ----

test('M9.1: bindTurn re-checks disposed after await browserToolService.bind and cleans up immediately', async () => {
  const ownerKey = 'owner-m9-1'
  const transport = new BrowserToolTransport({ getOwnerKey: () => ownerKey })
  const transportId = transport.registerClient({ chatProtocol: 2, send: () => true })
  let resolveBind
  let cancelledRuns = 0
  let unboundRuns = 0
  const origUnbind = transport.unbindRun.bind(transport)
  transport.unbindRun = runId => { unboundRuns++; return origUnbind(runId) }
  const fakeService = {
    prepare: () => ({ cards: [{ cardId: 'card-1' }] }),
    bind: () => new Promise(resolve => { resolveBind = resolve }),
    cancelRun: async () => { cancelledRuns++ },
  }
  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: transport,
    browserToolService: fakeService,
    getOwnerKey: () => ownerKey,
  })
  const prepared = observer.prepareTurn({
    clientThreadId: 'room-m9',
    browserTransportId: transportId,
    selectedSources: [{
      id: 'src-1',
      kind: 'browser',
      title: 'Docs',
      selectedByUser: true,
      browserToolPermission: 'observe',
      sourceRef: { viewId: 'card-1', profileId: 'p1', accountId: '', uri: 'https://docs.example.test/page' },
      browserToolIdentity: { cardEpoch: 'e1', engineAccountKey: ownerKey, authorityEpoch: 1, userContextId: 0, privateBrowsingId: 0 },
      browserToolSelection: { token: 'tok-1', threadId: 'room-m9' },
    }],
  })

  const bindPromise = observer.bindTurn(prepared, { threadId: 'thread-m9' })
  await observer.dispose()
  resolveBind({ cards: [{ cardId: 'card-1' }] })

  await assert.rejects(bindPromise, err => err?.code === 'BROWSER_UI_UNAVAILABLE')
  assert.equal(observer.activeBindings(), 0)
  assert.equal(cancelledRuns, 1, 'bound run must be cancelled when disposed mid-bind')
  assert.equal(unboundRuns, 1, 'transport binding must be unbound when disposed mid-bind')
})

test('M9.2: setModel failure restores scheduleIdle in startTurn/resumeThread and is not misclassified as load_session_failed', async t => {
  const tmpDir = makeTempDir('r1-m9-2-')
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

  let closedCount = 0
  let setModelBehavior = async () => { throw new Error('unknown model bad-model') }
  const fakeTimers = new Map()
  let nextTimerId = 1

  function makeFakeClient({ supportsLoadSession = true } = {}) {
    let state = 'ready'
    const listeners = { update: null, permission: null, exit: null }
    return {
      async start() { return { supportsLoadSession } },
      info: () => ({ supportsLoadSession }),
      state: () => state,
      onUpdate: fn => { listeners.update = fn },
      onPermission: fn => { listeners.permission = fn },
      onExit: fn => { listeners.exit = fn },
      async newSession() {
        return { sessionId: 'ses-m9-1', models: { currentModelId: 'gemini-3-flash', availableModels: [{ modelId: 'gemini-3-flash' }] } }
      },
      async loadSession() {
        return { models: { currentModelId: 'gemini-3-flash', availableModels: [{ modelId: 'gemini-3-flash' }] } }
      },
      async setModel(args) { return setModelBehavior(args) },
      async prompt() { return { stopReason: 'end_turn' } },
      async cancel() {},
      async close() {
        if (state !== 'closed') {
          state = 'closed'
          closedCount++
        }
      },
    }
  }

  const adapter = createAntigravityEngineAdapter({
    snapshot: () => ({
      installed: true,
      version: '1.5.24',
      versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'google', account: 'user@example.test' },
    }),
    dataDir: tmpDir,
    idleTimeoutMs: 5000,
    resumeFallbackEnabled: true,
    resolveExecutable: () => '/fake/agy',
    createClient: () => makeFakeClient({ supportsLoadSession: true }),
    setTimer: (fn, ms) => { const id = nextTimerId++; fakeTimers.set(id, { fn, ms }); return id },
    clearTimer: id => { fakeTimers.delete(id) },
    log: () => {},
  })
  t.after(() => adapter.dispose())

  // 1. startThread succeeds and schedules idle timer
  const started = await adapter.startThread({ cwd: tmpDir })
  assert.equal(started.thread.id, 'ses-m9-1')
  assert.equal(fakeTimers.size, 1)

  // 2. startTurn with invalid model fails with MODEL_UNAVAILABLE AND restores idle timer
  await assert.rejects(
    adapter.startTurn({ threadId: 'ses-m9-1', model: 'bad-model', input: [{ type: 'text', text: 'hi' }] }),
    err => err?.code === 'MODEL_UNAVAILABLE' && err?.httpStatus === 400,
  )
  assert.equal(fakeTimers.size, 1, 'idle timer must be rescheduled after setModel failure in startTurn')

  // 3. resumeThread on live process with invalid model fails cleanly and keeps idle timer
  await assert.rejects(
    adapter.resumeThread({ threadId: 'ses-m9-1', cwd: tmpDir, model: 'bad-model' }),
    err => err?.code === 'MODEL_UNAVAILABLE' && err?.httpStatus === 400,
  )
  assert.equal(fakeTimers.size, 1, 'idle timer must remain scheduled after setModel failure on live resumeThread')

  // Fire idle timer to close resident process
  const [timerEntry] = [...fakeTimers.values()]
  fakeTimers.clear()
  timerEntry.fn()
  await new Promise(r => setImmediate(r))
  assert.equal(closedCount, 1, 'resident process closed on restored idle timer')

  // 4. Cold resumeThread with supportsLoadSession=true where loadSession succeeds but setModel fails:
  //    MUST throw MODEL_UNAVAILABLE (400), NOT fall back to summary_fallback / load_session_failed!
  await assert.rejects(
    adapter.resumeThread({ threadId: 'ses-m9-1', cwd: tmpDir, model: 'bad-model' }),
    err => err?.code === 'MODEL_UNAVAILABLE' && err?.httpStatus === 400,
  )
  const desc = adapter.describe()
  assert.equal(desc.runtime.resume.counts.summary_fallback, 0, 'setModel failure must not trigger summary_fallback')
  assert.equal(desc.runtime.resume.lastFallbackReason, null, 'setModel failure must not record load_session_failed')
})

test('M9.3: finishTurn emits item/completed for unfinished inProgress tools before turn/completed', () => {
  for (const [turnStatus, expectedToolStatus] of [
    ['failed', 'failed'],
    ['interrupted', 'declined'],
    ['completed', 'completed'],
  ]) {
    const tr = createAntigravityTranslator({ threadId: 't-m9-3', cwd: '/tmp' })
    tr.beginTurn('turn-1')
    tr.translateUpdate({
      update: { sessionUpdate: 'tool_call', toolCallId: 'tc-open', kind: 'execute', status: 'in_progress', title: 'npm test', rawInput: { command: 'npm test' } },
    })
    tr.translateUpdate({
      update: { sessionUpdate: 'tool_call', toolCallId: 'tc-done', kind: 'read', status: 'completed', title: 'read_file' },
    })
    const finishEvents = tr.finishTurn({ status: turnStatus })
    const completedToolEvents = finishEvents.filter(e => e.method === 'item/completed' && e.params.item.type !== 'agentMessage')
    assert.equal(completedToolEvents.length, 1, `only unfinished tool emitted for ${turnStatus}`)
    assert.equal(completedToolEvents[0].params.item.id, 'tc-open')
    assert.equal(completedToolEvents[0].params.item.status, expectedToolStatus)
    assert.equal(finishEvents.at(-1).method, 'turn/completed')
  }
})

test('M9.4 + L4.1: stdio bridge caps pre-newline buffering, enforces fetch timeout, aborts on stdin EOF, and handles stdout error', async t => {
  // 1. L4.1: Pre-newline buffering cap prevents unbounded memory growth on newline-free oversized chunks
  const in1 = new PassThrough()
  const out1 = new PassThrough()
  const outLines1 = []
  out1.on('data', chunk => {
    for (const line of String(chunk).split('\n').filter(Boolean)) outLines1.push(JSON.parse(line))
  })
  const bridge1 = attachStdioMcpBridge({
    input: in1,
    output: out1,
    maxLineBytes: 64,
    forward: async msg => ({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }),
  })
  t.after(() => bridge1.close())

  // Stream 40 * 16 = 640 bytes with NO newline
  for (let i = 0; i < 40; i++) {
    in1.write('A'.repeat(16))
    assert.ok(bridge1.bufferedBytes() <= 64, `buffered bytes must stay <= 64, got ${bridge1.bufferedBytes()}`)
  }
  assert.equal(bridge1.bufferedBytes(), 0, 'oversized buffer is dropped immediately')
  // Terminate oversized line and send a valid next line
  in1.write('\n' + JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }) + '\n')
  await bridge1.drained()
  assert.equal(outLines1.length, 2)
  assert.equal(outLines1[0].error.code, -32600)
  assert.equal(outLines1[1].id, 7)
  assert.equal(outLines1[1].result.ok, true)

  // 2. M9.4a: createHttpMcpForwarder aborts via AbortSignal.timeout and via parent signal
  const slowForward = createHttpMcpForwarder({
    url: 'http://127.0.0.1:41234/mcp',
    nonce: 'nonce-1',
    timeoutMs: 40,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), { once: true })
    }),
  })
  await assert.rejects(slowForward({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), err => err?.name === 'TimeoutError' || /abort|timed out/i.test(String(err)))

  const eofCtrl = new AbortController()
  const eofForward = createHttpMcpForwarder({
    url: 'http://127.0.0.1:41234/mcp',
    nonce: 'nonce-1',
    timeoutMs: 10_000,
    signal: eofCtrl.signal,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason || new Error('aborted')), { once: true })
    }),
  })
  const p = eofForward({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  eofCtrl.abort(new Error('stdin closed'))
  await assert.rejects(p, /stdin closed/)

  // 3. M9.4b: stdout 'error' (EPIPE) listener prevents uncaught error and aborts in-flight forward
  const in2 = new PassThrough()
  const out2 = new EventEmitter()
  out2.writableEnded = false
  out2.destroyed = false
  out2.write = () => true
  let abortedByOutErr = false
  let outputErrorSeen = false
  const bridge2 = attachStdioMcpBridge({
    input: in2,
    output: out2,
    onOutputError: () => { outputErrorSeen = true },
    forward: (_msg, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { abortedByOutErr = true; reject(new Error('aborted')) }, { once: true })
    }),
  })
  in2.write(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }) + '\n')
  await new Promise(r => setImmediate(r))
  out2.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }))
  await bridge2.drained()
  assert.equal(outputErrorSeen, true)
  assert.equal(abortedByOutErr, true)

  // 4. M9.4c: spawned stdio CLI aborts hanging HTTP fetch on stdin EOF and exits 0 promptly
  const hangSockets = new Set()
  const server = http.createServer((_req, _res) => {
    // Intentionally never respond
  })
  server.on('connection', sock => {
    hangSockets.add(sock)
    sock.on('close', () => hangSockets.delete(sock))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const s of hangSockets) s.destroy()
    server.close()
  })
  const port = server.address().port
  let child = null
  try {
    child = spawn(process.execPath, [STDIO_SCRIPT], {
      env: {
        PATH: process.env.PATH || '',
        EGDESK_CARD_MCP_URL: `http://127.0.0.1:${port}/mcp`,
        EGDESK_CARD_MCP_NONCE: 'test-nonce-eof',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (err) {
    if (err?.code !== 'EGUARD') throw err
  }
  if (child) {
    const exited = new Promise(resolve => child.once('exit', code => resolve(code)))
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n')
    await new Promise(r => setTimeout(r, 40))
    child.stdin.end()
    const exitCode = await Promise.race([
      exited,
      new Promise((_, reject) => setTimeout(() => { child.kill('SIGKILL'); reject(new Error('stdio CLI hung after stdin EOF')) }, 2000)),
    ])
    assert.equal(exitCode, 0, 'stdio CLI must abort hanging fetch and exit 0 on stdin EOF')
  } else {
    const inEof = new PassThrough()
    const outEof = new PassThrough()
    const bridgeEof = attachStdioMcpBridge({
      input: inEof,
      output: outEof,
      abortOnEof: true,
      forward: createHttpMcpForwarder({ url: `http://127.0.0.1:${port}/mcp`, nonce: 'test-nonce-eof', timeoutMs: 5000 }),
    })
    inEof.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n')
    await new Promise(r => setTimeout(r, 40))
    inEof.end()
    await Promise.race([
      bridgeEof.drained(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('in-process stdio bridge hung after stdin EOF')), 2000)),
    ])
  }
})

test('M9.5: EngineRegistry.register accepts optional env so createAntigravityBridgeWiring works without mutating process.env', async t => {
  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'off'
  t.after(() => {
    if (prevFlag !== undefined) process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag
    else delete process.env.EGDESK_ENGINE_ANTIGRAVITY
  })

  const customEnv = { EGDESK_ENGINE_ANTIGRAVITY: 'on' }
  const registry = new EngineRegistry({ defaultEngineId: 'codex' })
  const wiring = createAntigravityBridgeWiring({
    env: customEnv,
    engineRegistry: registry,
    publicEngines: () => registry.publicEngines(),
    sendJson: () => {},
    probe: async () => ({ installed: true, version: '1.5.24', versionStatus: 'supported', auth: { status: 'signedIn', method: 'google', account: 'user@example.test' } }),
  })
  t.after(() => wiring?.dispose())
  assert.ok(wiring, 'bridge wiring initializes with custom env')
  assert.equal(registry.has('antigravity'), true)

  // Constructor-level env also forwards to register/describe
  const reg2 = new EngineRegistry({ defaultEngineId: 'codex', env: customEnv })
  reg2.register(wiring.engine)
  assert.equal(reg2.has('antigravity'), true)

  // When process.env opts out (=off) and no opts.env overrides it, antigravity registration is still refused
  const regOff = new EngineRegistry({ defaultEngineId: 'codex' })
  assert.throws(() => regOff.register(wiring.engine), { code: 'INVALID_ENGINE_ADAPTER' })
})

// ---- L4.2: antigravity-engine-resume limits.maxMessageChars & >5,000 messages tail summary ----

function makeMockMessageStore(totalMessages, { seqStep = 1, withTopicBoundary = false } = {}) {
  const rows = []
  for (let i = 1; i <= totalMessages; i++) {
    rows.push({
      seq: i * seqStep,
      localMessageId: `m-${i}`,
      role: i % 2 === 1 ? 'user' : 'assistant',
      text: `Message #${i} ` + 'x'.repeat(80),
      ts: 1000 + i,
    })
  }
  const store = {
    listMessages(_threadId, { afterSeq = 0, limit = 100 } = {}) {
      const matching = rows.filter(r => r.seq > afterSeq)
      const hasMore = matching.length > limit
      const slice = matching.slice(0, limit)
      return {
        messages: slice,
        nextCursor: hasMore ? slice.at(-1).seq : null,
        hasMore,
      }
    },
  }
  if (withTopicBoundary) {
    store.topicBoundary = () => totalMessages * seqStep + 5
  }
  return store
}

test('L4.2: readPriorMessagesFromStore honors limits.maxMessageChars and summarizes latest tail past 5,000 messages', () => {
  // 1. Custom limits.maxMessageChars clips messages in readPriorMessagesFromStore
  const smallStore = makeMockMessageStore(6)
  const clipped = readPriorMessagesFromStore(smallStore, 't-clip', { limits: { maxMessageChars: 25 } })
  assert.equal(clipped.messages.length, 6)
  for (const m of clipped.messages) {
    assert.ok(m.text.length <= 25, `expected length <= 25, got ${m.text.length}`)
  }

  // 2. > 5,000 messages (5,250) without topicBoundary returns latest tail (#5227..#5250)
  const bigStore = makeMockMessageStore(5250)
  const bigRes = readPriorMessagesFromStore(bigStore, 't-big')
  assert.equal(bigRes.truncated, true)
  assert.equal(bigRes.messages.length, 24)
  assert.match(bigRes.messages[0].text, /^Message #5227 /)
  assert.match(bigRes.messages.at(-1).text, /^Message #5250 /)
  const summary = buildAntigravityResumeSummary(bigRes)
  assert.ok(summary.includes('Message #5250'))
  assert.ok(summary.includes('(Earlier messages omitted:'))

  // 3. Just past 5,000 (5,005) seamlessly stitches previous window + tail (#4982..#5005)
  const edgeStore = makeMockMessageStore(5005)
  const edgeRes = readPriorMessagesFromStore(edgeStore, 't-edge')
  assert.equal(edgeRes.truncated, true)
  assert.equal(edgeRes.messages.length, 24)
  assert.match(edgeRes.messages[0].text, /^Message #4982 /)
  assert.match(edgeRes.messages.at(-1).text, /^Message #5005 /)

  // 4. Sparse seq numbers with topicBoundary (like real egdesk-chat-store) returns latest tail
  const sparseStore = makeMockMessageStore(5400, { seqStep: 3, withTopicBoundary: true })
  const sparseRes = readPriorMessagesFromStore(sparseStore, 't-sparse')
  assert.equal(sparseRes.truncated, true)
  assert.equal(sparseRes.messages.length, 24)
  assert.match(sparseRes.messages[0].text, /^Message #5377 /)
  assert.match(sparseRes.messages.at(-1).text, /^Message #5400 /)
})

// ---- Rules & git-show off-path byte-identity proof (64653080 vs pinned implementation commit) ----

function gitShow(ref, relPath) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`)
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${relPath}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n')
}

function commitExists(ref) {
  if (!/^[0-9a-f]{8,40}$/i.test(ref) || /^0+$/.test(ref)) return false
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
    fs.writeFileSync(dest, src, 'utf8')
    if (rel.endsWith('.mjs')) {
      for (const match of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])))
      }
    }
  }
  for (const rel of entryFiles) copy(rel)
}

test('rules check: V9 hook scope clean, onCodexChange first line intact, zero new flags', () => {
  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')
  const { problems } = scopeProblems(surface)
  assert.deepEqual(problems, [])
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)
})

test('off-path byte-identity (git show 64653080 vs pinned implementation commit): flags off match B byte-for-byte', async t => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit')
  if (!commitExists(BASE_COMMIT) || !commitExists(CANDIDATE_COMMIT)) {
    return t.skip(`commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`)
  }

  // 1. Unchanged files remain byte-identical to B (zero new flags, no CSS/start-page edits)
  for (const unchanged of [
    'helper/egdesk-real-engine-check.mjs',
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/egdesk-start.html',
  ]) {
    assert.equal(
      gitShow(CANDIDATE_COMMIT, unchanged),
      gitShow(BASE_COMMIT, unchanged),
      `${unchanged} must be byte-identical to B`,
    )
  }

  // 2. Structural byte-identity outside W4/W6 default-off blocks
  const stripW4Block = src => src.replace(/\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/, '')
  assert.equal(
    stripW4Block(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    stripW4Block(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    'EGDeskAgentOn outside W4 default-off block must be byte-identical to B',
  )
  const stripW6Block = src => src.replace(/\n\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-BEGIN[\s\S]*?\n\/\/ EGDESK_ZOOM_CONTENT_LANDMARKS-END/, '')
  assert.equal(
    stripW6Block(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')),
    stripW6Block(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')),
    'EGDeskScreenshotMask outside W6 default-off block must be byte-identical to B',
  )

  // 3. Runtime off-path byte-identity: Antigravity OFF, W4 OFF, W6 OFF match B byte-for-byte
  const rootTmp = makeTempDir('r1-medlow-a-off-')
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }))
  const baseDir = path.join(rootTmp, 'base')
  const candDir = path.join(rootTmp, 'cand')
  const files = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'overlay/resources/EGDeskScreenshotMask.sys.mjs',
    'overlay/resources/EGDeskAgentOn.sys.mjs',
  ]
  materialize(BASE_COMMIT, baseDir, files)
  materialize(CANDIDATE_COMMIT, candDir, files)

  const exerciseOff = async dir => {
    const registry = await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs')))
    const bridge = await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs')))
    const mask = await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskScreenshotMask.sys.mjs')))
    const agentOn = await import(pathToFileURL(path.join(dir, 'overlay/resources/EGDeskAgentOn.sys.mjs')))

    const reg = new registry.EngineRegistry({ defaultEngineId: 'codex' })
    const wiringOff = bridge.createAntigravityBridgeWiring({
      env: {},
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
    })
    const claudeDesc = registry.describeClaudeEngine(
      { installed: true, version: '2.1.300', versionStatus: 'supported', auth: { status: 'signedIn', method: 'claudeai', label: 'Claude', account: 'user@example.test', planType: 'max' } },
      { minVersion: '2.1.205', capabilities: ['stream'], residentProcesses: 1, residentLimit: 2, idleTimeoutMs: 300000 },
    )

    const card = fakeNode('egd-browser-off')
    const offOnsite = agentOn.createOnsitePresence({
      isOn: () => false,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: () => fakeNode('', 'mark'),
    })
    const offSync = offOnsite.sync(card, { kind: 'browser', state: 'working', name: 'Codex', agentKey: 'codex' })
    const legacyCtrl = agentOn.createAgentOn({
      isOn: () => true,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: spec => { const m = fakeNode('', 'mark'); m.classes.add(agentOn.AGENTON_CLASS); m.spec = spec; return m },
    })
    const legacyCard = fakeNode('egd-browser-legacy')
    const legacySync = legacyCtrl.sync(legacyCard, agentOn.browserFact({ mode: 'operating' }, { shown: true, name: 'Codex', avatar: null }))

    const rep = {
      complete: true,
      documentId: 'doc-off',
      revision: 1,
      innerWindowId: 10,
      browsingContextId: 2,
      viewport: { width: 960, height: 640 },
      regions: [{ kind: 'sensitive-field', reason: 'password', rect: { left: 10, top: 20, width: 120, height: 30 } }],
    }
    const decision = mask.screenshotDecision({ before: rep, after: rep, image: { width: 960, height: 640 } })
    const scaled = mask.scaleMasks(decision.masks, { width: 960, height: 640 }, { width: 480, height: 320 })

    return JSON.stringify({
      wiringOff,
      claudeDesc,
      offSync,
      offWrites: card.writes,
      offEdges: offOnsite.activeEdgeIds(),
      legacySync,
      legacyAttrs: [...(legacyCard.children[0]?.attrs || [])],
      decision,
      scaled,
    })
  }

  assert.equal(await exerciseOff(candDir), await exerciseOff(baseDir))
})
