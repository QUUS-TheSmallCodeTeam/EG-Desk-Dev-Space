// Regression and reproduction tests for R1-fix-engine (H4, H5, H6, H7, H8)
// behind existing default-off flags (no new flags).
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import {
  probeAntigravityEngine,
  runBoundedAgy,
} from './antigravity-engine-auth.mjs'
import {
  ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS,
  createAntigravityEngineAdapter,
  prepareAntigravityNeutralFolder,
} from './antigravity-engine-adapter.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import { createAcpClient } from './antigravity-acp-client.mjs'
import { classifyAntigravityError } from './antigravity-acp-translate.mjs'
import { ANTIGRAVITY_CARD_MCP_HEADER, createAntigravityCardMcpServer } from './antigravity-card-mcp-server.mjs'
import { EngineRegistry } from './engine-registry.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'

globalThis.JSWindowActorChild ||= class {}
const maskPolicy = await import('../overlay/resources/EGDeskScreenshotMask.sys.mjs')
const { EGDeskBrowserAgentRuntimeChild } = await import('../overlay/resources/EGDeskBrowserAgentRuntimeChild.sys.mjs')

const TMP_ROOT = process.env.TMPDIR || os.tmpdir()
const makeTempDir = prefix => fs.mkdtempSync(path.join(TMP_ROOT, prefix))

function readySnapshot() {
  return {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [
      { id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null },
    ],
    checkedAt: 1000,
  }
}

async function waitFor(predicate, timeoutMs = 4000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const value = predicate()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Timed out waiting for condition')
}

function createFakeAcpSpawn({
  initDelayMs = 0,
  newSessionDelayMs = 0,
  loadSessionDelayMs = 0,
  supportsLoad = true,
  failLoadCrash = false,
  onPrompt = null,
  onSpawn = null,
  onKill = null,
  syncCloseOnStdinEnd = false,
  ignoreKill = false,
  emitErrorOnly = null,
} = {}) {
  let seq = 0
  const children = []
  const spawnImpl = (file, args, opts = {}) => {
    const idx = ++seq
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.closed = false
    child.killedWith = []
    child.cwd = opts.cwd
    child.env = opts.env
    const timers = new Set()
    const schedule = (fn, ms) => {
      if (ms <= 0) {
        queueMicrotask(() => { if (!child.closed) fn() })
        return
      }
      const id = setTimeout(() => {
        timers.delete(id)
        if (!child.closed) fn()
      }, ms)
      id.unref?.()
      timers.add(id)
    }
    const emitClose = (code = 0, signal = null) => {
      if (child.closed) return
      child.closed = true
      for (const id of timers) clearTimeout(id)
      timers.clear()
      child.emit('close', code, signal)
    }
    child.kill = signal => {
      child.killedWith.push(signal || 'SIGTERM')
      onKill?.(child, signal)
      if (!ignoreKill) emitClose(null, signal || 'SIGTERM')
      return true
    }
    child.sendJson = obj => {
      if (!child.closed) child.stdout.write(`${JSON.stringify(obj)}\n`)
    }
    child.emitClose = emitClose
    children.push(child)
    onSpawn?.(child, { file, args, opts, idx })

    if (emitErrorOnly) {
      queueMicrotask(() => child.emit('error', emitErrorOnly))
      return child
    }

    child.stdin.on('end', () => {
      if (syncCloseOnStdinEnd) emitClose(0, null)
    })

    let buf = ''
    child.stdin.setEncoding('utf8')
    child.stdin.on('data', chunk => {
      buf += chunk
      let nl
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          schedule(() => child.sendJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: 'fake-agy', version: '1.5.24' },
              agentCapabilities: { loadSession: supportsLoad },
            },
          }), initDelayMs)
        } else if (msg.method === 'session/new') {
          schedule(() => child.sendJson({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              sessionId: `agy-fake-${idx}`,
              models: { currentModelId: 'gemini-4-neon-high', availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }] },
            },
          }), newSessionDelayMs)
        } else if (msg.method === 'session/load') {
          if (failLoadCrash) {
            schedule(() => {
              child.stderr.write('load failed crash\n')
              emitClose(1, null)
            }, loadSessionDelayMs)
          } else {
            schedule(() => child.sendJson({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                sessionId: msg.params.sessionId,
                models: { currentModelId: 'gemini-4-neon-high' },
              },
            }), loadSessionDelayMs)
          }
        } else if (msg.method === 'session/prompt') {
          if (onPrompt) {
            onPrompt(child, msg)
          } else {
            schedule(() => {
              child.sendJson({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: msg.params.sessionId,
                  update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } },
                },
              })
              child.sendJson({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
            }, 0)
          }
        }
      }
    })
    return child
  }
  spawnImpl.children = children
  return spawnImpl
}

// ============================================================================
// H4: antigravity-empty isolation, env allowlist on probes, symlink/.. checks,
//     concurrent session folder isolation, and resume recordedCwd revalidation
// ============================================================================

test('H4: runBoundedAgy and probeAntigravityEngine filter env via buildAcpChildEnv and use a dedicated empty folder', async t => {
  const root = makeTempDir('agy-h4-probe-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const customTmp = path.join(root, 'probe-tmp')
  fs.mkdirSync(customTmp, { recursive: true })

  const dirtyEnv = {
    PATH: process.env.PATH,
    HOME: root,
    TMPDIR: customTmp,
    LANG: 'en_US.UTF-8',
    EGDESK_AGY_BIN: '/opt/fake/agy',
    OPENAI_API_KEY: 'secret-openai-token-value',
    ANTHROPIC_API_KEY: 'secret-anthropic-token-value',
    EGDESK_BRIDGE_TOKEN: 'secret-bridge-token-value',
  }

  // 1. Direct runBoundedAgy filters env and creates + cleans up its own empty dir
  let boundedSeen = null
  const boundedRes = await runBoundedAgy('/opt/fake/agy', ['--version'], {
    env: dirtyEnv,
    spawnImpl: (file, args, opts) => {
      boundedSeen = {
        file,
        args,
        env: { ...opts.env },
        cwd: opts.cwd,
        cwdExistsDuringRun: fs.existsSync(opts.cwd),
        cwdEntriesDuringRun: fs.readdirSync(opts.cwd),
      }
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stderr = new PassThrough()
      child.kill = () => true
      queueMicrotask(() => {
        child.stdout.end('1.5.24\n')
        child.stderr.end('')
        child.emit('close', 0)
      })
      return child
    },
  })
  assert.equal(boundedRes.status, 0)
  assert.equal(boundedSeen.env.OPENAI_API_KEY, undefined)
  assert.equal(boundedSeen.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(boundedSeen.env.EGDESK_BRIDGE_TOKEN, undefined)
  assert.equal(boundedSeen.env.EGDESK_AGY_BIN, undefined)
  assert.equal(boundedSeen.env.HOME, root)
  assert.equal(boundedSeen.env.LANG, 'en_US.UTF-8')
  assert.equal(boundedSeen.cwdExistsDuringRun, true)
  assert.deepEqual(boundedSeen.cwdEntriesDuringRun, [])
  assert.notEqual(boundedSeen.cwd, os.tmpdir())
  assert.notEqual(boundedSeen.cwd, customTmp)
  assert.notEqual(boundedSeen.cwd, process.cwd())
  assert.equal(path.dirname(boundedSeen.cwd), customTmp)
  assert.equal(fs.existsSync(boundedSeen.cwd), false, 'ephemeral probe dir is cleaned up after runBoundedAgy')

  // 2. probeAntigravityEngine resolves EGDESK_AGY_BIN from raw env, passes filtered env + dedicated empty cwd to run
  const probeCalls = []
  const probed = await probeAntigravityEngine({
    env: dirtyEnv,
    resolve: envArg => envArg.EGDESK_AGY_BIN,
    run: async (file, args, opts) => {
      probeCalls.push({
        file,
        args,
        env: { ...opts.env },
        cwd: opts.cwd,
        cwdEmpty: fs.readdirSync(opts.cwd).length === 0,
      })
      if (args[0] === '--version') return { status: 0, stdout: '1.5.24\n', stderr: '' }
      return { status: 0, stdout: 'gemini-4-neon-high\tGemini 4 Neon (High)\n', stderr: '' }
    },
  })
  assert.equal(probed.installed, true)
  assert.equal(probed.version, '1.5.24')
  assert.equal(probed.auth.status, 'signedIn')
  assert.equal(probeCalls.length, 2)
  for (const call of probeCalls) {
    assert.equal(call.file, '/opt/fake/agy')
    assert.equal(call.env.OPENAI_API_KEY, undefined)
    assert.equal(call.env.EGDESK_BRIDGE_TOKEN, undefined)
    assert.equal(call.env.EGDESK_AGY_BIN, undefined)
    assert.equal(call.env.HOME, root)
    assert.equal(call.cwdEmpty, true)
    assert.notEqual(call.cwd, os.tmpdir())
    assert.notEqual(call.cwd, customTmp)
    assert.equal(path.dirname(call.cwd), customTmp)
  }
  assert.equal(fs.existsSync(probeCalls[0].cwd), false, 'ephemeral probe dir is cleaned up after probeAntigravityEngine')

  // 3. Invalid TMPDIR pointing to process.cwd() or traversal fails closed
  const badTmpRes = await runBoundedAgy('/opt/fake/agy', ['--version'], {
    env: { PATH: process.env.PATH, TMPDIR: process.cwd() },
    spawnImpl: () => { throw new Error('must not spawn with process.cwd() as TMPDIR') },
  })
  assert.equal(badTmpRes.status, null)
})

test('H4: prepareAntigravityNeutralFolder rejects .., upper symlink, leaf symlink, and unsafe TMPDIR', t => {
  const root = makeTempDir('agy-h4-prep-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const outsideTarget = path.join(root, 'outside')
  fs.mkdirSync(outsideTarget, { recursive: true })

  // 1. Rejects '..' segments in dataDir and env.TMPDIR (raw un-normalized paths)
  assert.equal(prepareAntigravityNeutralFolder({ dataDir: `${root}/a/../b` }), null)
  assert.equal(prepareAntigravityNeutralFolder({ env: { TMPDIR: `${root}/a/../b` } }), null)

  // 2. Rejects symlinked dataDir
  const symDataDir = path.join(root, 'sym-data')
  fs.symlinkSync(outsideTarget, symDataDir)
  assert.equal(prepareAntigravityNeutralFolder({ dataDir: symDataDir }), null)

  // 3. Rejects symlinked upper segment (engine-folders)
  const dataWithSymParent = path.join(root, 'data-sym-parent')
  fs.mkdirSync(dataWithSymParent, { recursive: true })
  fs.symlinkSync(outsideTarget, path.join(dataWithSymParent, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0]))
  assert.equal(prepareAntigravityNeutralFolder({ dataDir: dataWithSymParent }), null)

  // 4. Rejects symlinked leaf segment (antigravity-empty)
  const dataWithSymLeaf = path.join(root, 'data-sym-leaf')
  fs.mkdirSync(path.join(dataWithSymLeaf, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0]), { recursive: true })
  fs.symlinkSync(outsideTarget, path.join(dataWithSymLeaf, ...ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS))
  assert.equal(prepareAntigravityNeutralFolder({ dataDir: dataWithSymLeaf }), null)

  // 5. Rejects TMPDIR pointing to process.cwd(), inside process.cwd(), os.homedir(), or symlink
  assert.equal(prepareAntigravityNeutralFolder({ env: { TMPDIR: process.cwd() } }), null)
  assert.equal(prepareAntigravityNeutralFolder({ env: { TMPDIR: path.join(process.cwd(), 'apps') } }), null)
  assert.equal(prepareAntigravityNeutralFolder({ env: { TMPDIR: os.homedir() } }), null)
  const symTmp = path.join(root, 'sym-tmp')
  fs.symlinkSync(outsideTarget, symTmp)
  assert.equal(prepareAntigravityNeutralFolder({ env: { TMPDIR: symTmp } }), null)
})

test('H4: concurrent Antigravity sessions get distinct isolated neutral folders and resume revalidates recordedCwd', async t => {
  const root = makeTempDir('agy-h4-concurrent-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'data')
  const projectDir = path.join(root, 'user-project')
  fs.mkdirSync(projectDir, { recursive: true })
  fs.writeFileSync(path.join(projectDir, 'README.md'), 'project\n')

  const prevFlag = process.env.EGDESK_ENGINE_ANTIGRAVITY
  process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on'
  t.after(() => { if (prevFlag === undefined) delete process.env.EGDESK_ENGINE_ANTIGRAVITY; else process.env.EGDESK_ENGINE_ANTIGRAVITY = prevFlag })

  // A. Two concurrent startThread({}) sessions never share the same antigravity-empty directory
  const spawnConcurrent = createFakeAcpSpawn({ initDelayMs: 25 })
  const adapter = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    dataDir,
    residentLimit: 2,
    resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: spawnConcurrent },
  })
  t.after(() => adapter.dispose())

  const [s1, s2] = await Promise.all([adapter.startThread({}), adapter.startThread({})])
  assert.notEqual(s1.cwd, s2.cwd, 'concurrent sessions must have isolated empty working folders')
  assert.deepEqual(fs.readdirSync(s1.cwd), [])
  assert.deepEqual(fs.readdirSync(s2.cwd), [])
  assert.equal(path.dirname(s1.cwd), path.join(dataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0]))
  assert.equal(path.dirname(s2.cwd), path.join(dataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0]))
  await adapter.dispose()
  assert.equal(fs.existsSync(s2.cwd), false, 'ephemeral sibling neutral folder cleaned on dispose')

  // B. CodexChatRuntime concurrent sends isolate folders AND resume revalidates tampered/invalid recordedCwd
  const store = openChatStore({ dataDir: path.join(dataDir, 'chat-store'), ownerScope: 'agy-h4-test' })
  t.after(() => store.close())

  const spawnCwds = []
  const spawnRt = createFakeAcpSpawn({
    initDelayMs: 15,
    onSpawn: child => spawnCwds.push(child.cwd),
  })
  const reg = new EngineRegistry({ defaultEngineId: 'codex' })
  reg.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    dataDir,
    probe: async () => readySnapshot(),
    getChatStore: () => store,
    adapterOptions: {
      resolveExecutable: () => process.execPath,
      clientOptions: { spawnImpl: spawnRt },
    },
  })
  t.after(() => wiring.dispose())
  await wiring.refresh({ force: true })

  const chat = new CodexChatRuntime({ engines: reg, store, requireStore: true })
  wiring.attachChat(chat)
  chat.setConnection('antigravity', true)

  const [r1, r2] = await Promise.all([
    chat.send({ message: 'Concurrent DM 1', engineId: 'antigravity', clientThreadId: 'dm-c1', requestId: 'req-c1' }),
    chat.send({ message: 'Concurrent DM 2', engineId: 'antigravity', clientThreadId: 'dm-c2', requestId: 'req-c2' }),
  ])
  await waitFor(() => chat.snapshot(r1.conversationId).runs.find(r => r.runId === r1.runId)?.status === 'completed')
  await waitFor(() => chat.snapshot(r2.conversationId).runs.find(r => r.runId === r2.runId)?.status === 'completed')
  assert.equal(spawnCwds.length, 2)
  assert.notEqual(spawnCwds[0], spawnCwds[1], 'concurrent CodexChatRuntime Antigravity DMs must not share a folder')

  // Tamper recorded cwd for dm-c1 to process.cwd() and simulate restart -> must re-isolate to empty neutral folder
  await wiring.dispose()
  const spawnResume = createFakeAcpSpawn()
  const reg2 = new EngineRegistry({ defaultEngineId: 'codex' })
  reg2.register(createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }))
  const wiring2 = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
    engineRegistry: reg2,
    publicEngines: () => reg2.publicEngines(),
    sendJson: () => {},
    dataDir,
    probe: async () => readySnapshot(),
    getChatStore: () => store,
    adapterOptions: {
      resolveExecutable: () => process.execPath,
      clientOptions: { spawnImpl: spawnResume },
    },
  })
  t.after(() => wiring2.dispose())
  await wiring2.refresh({ force: true })
  const chat2 = new CodexChatRuntime({ engines: reg2, store, requireStore: true })
  wiring2.attachChat(chat2)
  chat2.setConnection('antigravity', true)

  // Force unsafe recordedCwd (process.cwd()) before resuming r1
  chat2.threadResumeCwds.set(r1.conversationId, process.cwd())
  const resumed = await chat2.send({
    message: 'Resume after unsafe recordedCwd',
    conversationId: r1.conversationId,
    engineId: 'antigravity',
    clientThreadId: 'dm-c1',
    requestId: 'req-c1-resume',
  })
  await waitFor(() => chat2.snapshot(r1.conversationId).runs.find(r => r.runId === resumed.runId)?.status === 'completed')
  assert.equal(spawnResume.children.length, 1)
  assert.notEqual(spawnResume.children[0].cwd, process.cwd(), 'unsafe recordedCwd (process.cwd()) must be replaced on resume')
  assert.equal(path.dirname(spawnResume.children[0].cwd), path.join(dataDir, ANTIGRAVITY_NEUTRAL_FOLDER_SEGMENTS[0]))
})

// ============================================================================
// H5: EGDeskBrowserAgentRuntimeChild [data-private]/[data-sensitive] & TEXT_EXCLUDED_PARENTS
// ============================================================================

test('H5: BrowserAgentRuntimeChild blocks [data-private]/[data-sensitive] ancestors in text, controls, frames, and screenshotMask, and excludes TEXT_EXCLUDED_PARENTS', () => {
  const actor = new EGDeskBrowserAgentRuntimeChild()
  const doc = { title: 'Account', readyState: 'complete', nodeType: 9, location: { href: 'https://bank.example/account' } }
  const makeEl = (tagName, attrs = {}, extra = {}) => ({
    ownerDocument: doc,
    isConnected: true,
    nodeType: 1,
    tagName,
    parentElement: null,
    getAttribute: name => (Object.hasOwn(attrs, name) ? attrs[name] : null),
    getBoundingClientRect: () => extra.rect || { left: 10, top: 20, width: 200, height: 30 },
    ...extra,
  })
  const makeText = (value, parent) => ({
    nodeType: 3,
    nodeValue: value,
    parentElement: parent?.nodeType === 1 ? parent : null,
    parentNode: parent,
  })

  const body = makeEl('BODY', {}, { rect: { left: 0, top: 0, width: 720, height: 480 } })
  const publicDiv = makeEl('DIV', {}, { parentElement: body })
  const publicText = makeText('Public summary line', publicDiv)

  const privateDiv = makeEl('DIV', { 'data-private': '' }, { parentElement: body, rect: { left: 10, top: 60, width: 300, height: 40 } })
  const privateSpan = makeEl('SPAN', {}, { parentElement: privateDiv })
  const privateText = makeText('RECOVERY-KEY-ALPHA-9999', privateSpan)

  const sensitiveSec = makeEl('SECTION', { 'data-sensitive': 'true' }, { parentElement: body, rect: { left: 10, top: 110, width: 300, height: 40 } })
  const sensitiveText = makeText('PRIVATE-ACCOUNT-NUMBER', sensitiveSec)

  const shadowHost = makeEl('DIV', { 'data-private': 'yes' }, { parentElement: body, rect: { left: 10, top: 160, width: 300, height: 40 } })
  const shadowRoot = { host: shadowHost }
  const shadowSpan = makeEl('SPAN', {}, { parentElement: null, parentNode: shadowRoot, getRootNode: () => shadowRoot })
  const shadowText = makeText('SHADOW-SECRET-TEXT', shadowSpan)

  const privateFalseDiv = makeEl('DIV', { 'data-private': 'false' }, { parentElement: body })
  const privateFalseText = makeText('Explicitly non-private text', privateFalseDiv)

  const privateForm = makeEl('FORM', { 'data-private': '' }, { parentElement: body, rect: { left: 10, top: 210, width: 300, height: 60 } })
  const formInput = makeEl('INPUT', { type: 'text', placeholder: 'Note' }, { parentElement: privateForm, type: 'text', value: 'secret-form-value', rect: { left: 15, top: 220, width: 180, height: 28 } })

  const scriptEl = makeEl('SCRIPT', {}, { parentElement: body })
  const scriptText = makeText('window.__INTERNAL_TOKEN = "leak";', scriptEl)
  const styleEl = makeEl('STYLE', {}, { parentElement: body })
  const styleText = makeText('.secret-class { display: block; }', styleEl)

  const privateFrameWrap = makeEl('DIV', { 'data-private': 'true' }, { parentElement: body, rect: { left: 340, top: 60, width: 200, height: 100 } })
  const sameOriginDoc = { nodeType: 9, location: { href: 'https://bank.example/inner' } }
  const nestedIframe = makeEl('IFRAME', {}, { parentElement: privateFrameWrap, contentDocument: sameOriginDoc, rect: { left: 345, top: 65, width: 190, height: 90 } })

  const allTextNodes = [publicText, privateText, sensitiveText, shadowText, privateFalseText, scriptText, styleText]
  const allElements = [publicDiv, privateDiv, privateSpan, sensitiveSec, shadowHost, privateFalseDiv, privateForm, formInput, nestedIframe]

  doc.body = body
  doc.documentElement = makeEl('HTML', {}, { rect: { left: 0, top: 0, width: 720, height: 480 } })
  doc.activeElement = body
  doc.querySelectorAll = selector => {
    if (selector.includes('[data-private]:not([data-private="false"])')) {
      return [privateDiv, sensitiveSec, shadowHost, privateForm, formInput, privateFrameWrap, nestedIframe]
    }
    return allElements
  }
  doc.createTreeWalker = (_root, _what, filter) => {
    let i = 0
    return {
      nextNode() {
        while (i < allTextNodes.length) {
          const candidate = allTextNodes[i++]
          if (filter.acceptNode(candidate) === 1) return candidate
        }
        return null
      },
    }
  }

  actor.document = doc
  actor.contentWindow = {
    location: doc.location,
    innerWidth: 720,
    innerHeight: 480,
    devicePixelRatio: 1,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', transform: 'none' }),
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return [] } },
    setTimeout,
  }
  actor.manager = { innerWindowId: 101 }
  actor.browsingContext = { id: 9 }

  // 1. textSegments hides [data-private], [data-sensitive], shadow-hosted [data-private], and SCRIPT/STYLE
  const segments = actor.textSegments(doc, 80, { roots: [doc], candidates: [], inaccessibleFrames: [], truncated: false })
  assert.deepEqual(segments, ['Public summary line', 'Explicitly non-private text'])

  // 2. isSensitiveControl covers form controls inside [data-private] ancestor
  assert.equal(actor.isSensitiveControl(formInput), true)
  assert.equal(actor.valueFor(formInput), '')
  assert.equal(actor.labelFor(formInput), 'Sensitive field')

  // 3. screenshotMask covers [data-private]/[data-sensitive] elements and private-wrapped iframe, and passes policy
  const maskReport = actor.screenshotMask()
  assert.equal(maskReport.complete, true)
  assert.equal(maskPolicy.normalizeMaskReport(maskReport).ok, true)
  const fieldReasons = maskReport.regions.filter(r => r.kind === 'sensitive-field')
  assert.ok(fieldReasons.length >= 5, 'private containers and form input are all covered')
  const frameRegions = maskReport.regions.filter(r => r.kind === 'frame')
  assert.equal(frameRegions.length, 1)
  assert.equal(frameRegions[0].reason, 'private')
  const decision = maskPolicy.screenshotDecision({ before: maskReport, after: actor.screenshotMask(), image: { width: 720, height: 480 } })
  assert.equal(decision.send, true)
})

// ============================================================================
// H6: Word-boundary HTTP status regexes + onProcessExit auth lock
// ============================================================================

test('H6: numeric codes require HTTP status context (no false positives on pid/port/ms) and onProcessExit marks auth required on real auth crash', async t => {
  const root = makeTempDir('agy-h6-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 1. Non-HTTP numbers must NOT false-trigger auth, quota, or permission
  for (const text of [
    'worker exited pid=14012 on port :44010 after 1401ms',
    'parse error at line 401 column 12',
    'processed 429 items in pid=14290 (4291ms)',
    'saved 403 bytes from pid=14032 (4035ms)',
  ]) {
    const classified = classifyAntigravityError({ message: 'RPC failed', stderrTail: text })
    assert.equal(classified.kind, 'unknown', `must not misclassify: ${text}`)
  }

  // 2. Real HTTP status contexts and numeric codes DO classify accurately
  assert.equal(classifyAntigravityError({ message: 'HTTP/1.1 401 from backend' }).kind, 'auth')
  assert.equal(classifyAntigravityError({ message: 'request failed status: 401' }).kind, 'auth')
  assert.equal(classifyAntigravityError({ message: '401 Unauthorized' }).kind, 'auth')
  assert.equal(classifyAntigravityError({ code: 401, message: 'denied' }).kind, 'auth')
  assert.equal(classifyAntigravityError({ message: 'HTTP 429 Too Many Requests' }).kind, 'quota')
  assert.equal(classifyAntigravityError({ message: 'status_code=429' }).kind, 'quota')
  assert.equal(classifyAntigravityError({ code: 429, message: 'slow down' }).kind, 'quota')
  assert.equal(classifyAntigravityError({ message: 'HTTP 403 Forbidden' }).kind, 'permission')
  assert.equal(classifyAntigravityError({ message: 'statusCode=403' }).kind, 'permission')
  assert.equal(classifyAntigravityError({ code: 403, message: 'blocked' }).kind, 'permission')

  // 3. probeAntigravityEngine does not mark signedOut on pid=14012 stderr
  const probeNoFalseAuth = await probeAntigravityEngine({
    env: { PATH: process.env.PATH, TMPDIR: root },
    resolve: () => '/opt/fake/agy',
    run: async (_file, args) => args[0] === '--version'
      ? { status: 0, stdout: '1.5.24\n', stderr: '' }
      : { status: 1, stdout: '', stderr: 'transient crash pid=14012 port=:44010' },
  })
  assert.equal(probeNoFalseAuth.auth.status, 'unknown')

  const probeReal401 = await probeAntigravityEngine({
    env: { PATH: process.env.PATH, TMPDIR: root },
    resolve: () => '/opt/fake/agy',
    run: async (_file, args) => args[0] === '--version'
      ? { status: 0, stdout: '1.5.24\n', stderr: '' }
      : { status: 1, stdout: '', stderr: 'HTTP/1.1 401 Unauthorized' },
  })
  assert.equal(probeReal401.auth.status, 'signedOut')

  // 4. Adapter: stderr with pid=14012 on turn failure does NOT lock engine or kill sibling session
  const spawnFake = createFakeAcpSpawn({
    onPrompt: (child, msg) => {
      const text = msg.params.prompt?.[0]?.text || ''
      if (text === 'FALSE_401') {
        child.stderr.write('internal error pid=14012 latency=1401ms\n')
        child.sendJson({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'generic failure pid=14012' } })
        return
      }
      if (text === 'CRASH_REAL_AUTH') {
        child.stderr.write('HTTP/1.1 401 Unauthorized: token expired\n')
        child.emitClose(1, null)
        return
      }
      child.sendJson({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
    },
  })
  const agy = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: root,
    residentLimit: 2,
    resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: spawnFake },
  })
  t.after(() => agy.dispose())

  const t1 = await agy.startThread({ cwd: root })
  const t2 = await agy.startThread({ cwd: root })
  const events = []
  agy.subscribe({ notification: (_id, msg) => events.push(msg) })

  await agy.startTurn({ threadId: t1.thread.id, input: [{ type: 'text', text: 'FALSE_401' }] })
  const falseFail = await waitFor(() => events.find(e => e.method === 'turn/completed' && e.params.threadId === t1.thread.id))
  assert.equal(falseFail.params.turn.status, 'failed')
  assert.equal(falseFail.params.turn.error.kind, 'unknown')
  assert.equal(agy.describe().status, 'ready', 'pid=14012 must not lock engine to loginRequired')
  assert.equal(agy.stats().residentProcesses, 2, 'sibling live session must stay alive')

  // 5. Real auth crash mid-turn triggers onProcessExit -> markAuthRequired() -> loginRequired & closes sibling
  events.length = 0
  await agy.startTurn({ threadId: t1.thread.id, input: [{ type: 'text', text: 'CRASH_REAL_AUTH' }] })
  const authCrash = await waitFor(() => events.find(e => e.method === 'turn/completed' && e.params.threadId === t1.thread.id))
  assert.equal(authCrash.params.turn.status, 'failed')
  assert.equal(authCrash.params.turn.error.kind, 'auth')
  assert.equal(agy.describe().status, 'loginRequired', 'onProcessExit auth error must call markAuthRequired()')
  await waitFor(() => agy.stats().residentProcesses === 0)
})

// ============================================================================
// H7: inFlightProcs tracking, residentLimit under concurrency, serialized
//     resumeThread, dispose mid-await cleanup, prepareMcpServers failure cleanup
// ============================================================================

test('H7: concurrent startThread enforces residentLimit, resumeThread serializes per threadId, dispose mid-await leaves zero orphans, and fallback MCP failure closes proc', async t => {
  const root = makeTempDir('agy-h7-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 1. 4 concurrent startThread calls with residentLimit=2 -> at most 2 spawns, 2 succeed, 2 ENGINE_BUSY
  const spawnLimit = createFakeAcpSpawn({ initDelayMs: 40 })
  const agyLimit = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: root,
    residentLimit: 2,
    resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: spawnLimit },
  })
  t.after(() => agyLimit.dispose())

  const results = await Promise.allSettled([
    agyLimit.startThread({ cwd: root }),
    agyLimit.startThread({ cwd: root }),
    agyLimit.startThread({ cwd: root }),
    agyLimit.startThread({ cwd: root }),
  ])
  const fulfilled = results.filter(r => r.status === 'fulfilled')
  const rejected = results.filter(r => r.status === 'rejected')
  assert.equal(fulfilled.length, 2)
  assert.equal(rejected.length, 2)
  assert.ok(rejected.every(r => r.reason?.code === 'ENGINE_BUSY'))
  assert.equal(spawnLimit.children.length, 2, 'must never spawn more than residentLimit processes')
  assert.equal(agyLimit.stats().residentProcesses, 2)
  await agyLimit.dispose()

  // 2. Concurrent resumeThread for same threadId serializes -> 1 spawn, 1 MCP nonce
  const mcpServer = createAntigravityCardMcpServer()
  t.after(() => mcpServer.close())
  const spawnResume = createFakeAcpSpawn({ initDelayMs: 30, loadSessionDelayMs: 30 })
  const agyResume = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: root,
    residentLimit: 2,
    mcpServer,
    resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: spawnResume },
  })
  t.after(() => agyResume.dispose())

  const [resA, resB] = await Promise.all([
    agyResume.resumeThread({ threadId: 'shared-thread-1', cwd: root }),
    agyResume.resumeThread({ threadId: 'shared-thread-1', cwd: root }),
  ])
  assert.equal(resA.thread.id, 'shared-thread-1')
  assert.equal(resB.thread.id, 'shared-thread-1')
  assert.equal(spawnResume.children.length, 1, 'concurrent resumeThread for same threadId must spawn once')
  assert.equal(mcpServer.activeSessions(), 1, 'no leaked MCP nonce from concurrent resumeThread')
  await agyResume.dispose()
  assert.equal(mcpServer.activeSessions(), 0)

  // 3. dispose() called while startThread is mid-initialize -> rejects and kills spawned child
  const mcpDispose = createAntigravityCardMcpServer()
  t.after(() => mcpDispose.close())
  const spawnDispose = createFakeAcpSpawn({ initDelayMs: 120 })
  const agyDispose = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: root,
    mcpServer: mcpDispose,
    resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: spawnDispose },
  })
  const pendingStart = agyDispose.startThread({ cwd: root })
  await waitFor(() => spawnDispose.children.length === 1)
  assert.equal(agyDispose.stats().residentProcesses, 1, 'inFlightProcs reflected in liveCount')
  await agyDispose.dispose()
  await assert.rejects(() => pendingStart, { code: 'ENGINE_UNAVAILABLE' })
  assert.equal(spawnDispose.children[0].closed, true, 'in-flight child must be closed on dispose')
  assert.equal(agyDispose.stats().residentProcesses, 0)
  assert.equal(mcpDispose.activeSessions(), 0)

  // 4. Fallback prepareMcpServers failure closes freshly spawned fallback proc
  let mcpStartCount = 0
  const flakyMcp = {
    async ensureStarted() {
      mcpStartCount++
      if (mcpStartCount >= 2) throw new Error('simulated fallback MCP failure')
      return { host: '127.0.0.1', port: 12345, url: 'http://127.0.0.1:12345/mcp' }
    },
    registerSession: () => `nonce-${mcpStartCount}`,
    unregisterSession: () => {},
    bindSessionThread: () => {},
    acpServerSpec: () => ({ type: 'http', name: 'egdesk-cards', url: 'http://127.0.0.1:12345/mcp', headers: [] }),
    stats: () => ({}),
  }
  const spawnFallback = createFakeAcpSpawn({ supportsLoad: true, failLoadCrash: true })
  const agyFallback = createAntigravityEngineAdapter({
    snapshot: () => readySnapshot(),
    defaultCwd: root,
    resumeFallbackEnabled: true,
    mcpServer: flakyMcp,
    resolveExecutable: () => process.execPath,
    clientOptions: { spawnImpl: spawnFallback },
  })
  t.after(() => agyFallback.dispose())

  await assert.rejects(
    () => agyFallback.resumeThread({ threadId: 'crash-then-mcp-fail', cwd: root }),
    { code: 'ENGINE_UNAVAILABLE' },
  )
  assert.equal(spawnFallback.children.length, 2)
  assert.equal(spawnFallback.children[1].closed, true, 'fallback proc must be closed when prepareMcpServers fails')
  assert.equal(agyFallback.stats().residentProcesses, 0)
})

// ============================================================================
// H8: ACP client close hangs/timers, oversized stdout frame, MCP server close
//     with keep-alive/mid-listen, and readRequestBody abort handling
// ============================================================================

test('H8: ACP client resolves close on spawn error, sync close, and stuck SIGKILL; oversized stdout frame fails with ACP_FRAME_TOO_LARGE', async t => {
  const root = makeTempDir('agy-h8-acp-')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 1. spawn emits 'error' (ENOENT) without 'close' -> close() must not hang
  const errSpawn = createFakeAcpSpawn({ emitErrorOnly: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) })
  const errClient = createAcpClient({
    executablePath: '/nonexistent/agy',
    cwd: root,
    spawnImpl: errSpawn,
    timeouts: { closeGraceMs: 50, closeTermMs: 50, closeKillFallbackMs: 50 },
  })
  const startPromise = errClient.start().catch(err => err)
  const closeResult = await Promise.race([
    errClient.close({ graceMs: 10 }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('close() hung after spawn error')), 1000)),
  ])
  const startErr = await startPromise
  assert.equal(startErr.code, 'ENOENT')
  assert.equal(errClient.state(), 'exited')
  assert.ok(closeResult && typeof closeResult === 'object')

  // 2. Synchronous 'close' during stdin.end() resolves cleanly
  const syncSpawn = createFakeAcpSpawn({ syncCloseOnStdinEnd: true })
  const syncClient = createAcpClient({
    executablePath: process.execPath,
    cwd: root,
    spawnImpl: syncSpawn,
  })
  await syncClient.start()
  await syncClient.close({ graceMs: 1000 })
  assert.equal(syncClient.state(), 'exited')

  // 3. Stuck child ignoring SIGTERM/SIGKILL resolves via closeKillFallbackMs
  const stuckSpawn = createFakeAcpSpawn({ ignoreKill: true })
  const stuckClient = createAcpClient({
    executablePath: process.execPath,
    cwd: root,
    spawnImpl: stuckSpawn,
    timeouts: { closeGraceMs: 10, closeTermMs: 15, closeKillFallbackMs: 25 },
  })
  await stuckClient.start()
  const stuckStart = Date.now()
  await stuckClient.close({ graceMs: 10 })
  assert.equal(stuckClient.state(), 'exited')
  assert.ok(Date.now() - stuckStart < 1500, 'close() must settle via SIGKILL fallback timer')
  assert.deepEqual(stuckSpawn.children[0].killedWith, ['SIGTERM', 'SIGKILL'])

  // 4. Oversized stdout frame (> maxLineChars): processes preceding valid line, then rejects prompt with ACP_FRAME_TOO_LARGE
  const receivedNotifs = []
  const bigSpawn = createFakeAcpSpawn({
    onPrompt: (child, msg) => {
      const validLine = JSON.stringify({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before-big' } } },
      })
      const hugeLine = `{"jsonrpc":"2.0","id":${msg.id},"result":{"blob":"${'x'.repeat(2048)}"}}`
      child.stdout.write(`${validLine}\n${hugeLine}\n`)
    },
  })
  const bigClient = createAcpClient({
    executablePath: process.execPath,
    cwd: root,
    spawnImpl: bigSpawn,
    limits: { maxLineChars: 1024 },
    onNotification: msg => receivedNotifs.push(msg),
  })
  await bigClient.start()
  const sess = await bigClient.newSession({ cwd: root })
  await assert.rejects(
    () => bigClient.prompt({ sessionId: sess.sessionId, prompt: [{ type: 'text', text: 'go' }] }),
    { code: 'ACP_FRAME_TOO_LARGE' },
  )
  assert.equal(receivedNotifs.length, 1, 'valid preceding line before oversized line must still be processed')
  assert.equal(bigClient.state(), 'exited')
  assert.ok(bigSpawn.children[0].killedWith.includes('SIGKILL'))
})

test('H8: MCP server close() drops keep-alive sockets promptly, handles close during listen, and rejects aborted request bodies', async () => {
  // 1. Keep-alive fetch followed immediately by close() must resolve quickly
  const srv1 = createAntigravityCardMcpServer()
  const started1 = await srv1.ensureStarted()
  const nonce1 = srv1.registerSession({ threadId: 't1', clientThreadId: 'c1' })
  const res = await fetch(started1.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [ANTIGRAVITY_CARD_MCP_HEADER]: nonce1,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })
  assert.equal(res.status, 200)
  await res.json()

  const closeStart = Date.now()
  await srv1.close()
  assert.ok(Date.now() - closeStart < 1000, 'close() must close keep-alive connections without waiting for idle timeout')

  // 2. close() called while ensureStarted() listen is in progress leaves no bound server
  const srv2 = createAntigravityCardMcpServer()
  const start2 = srv2.ensureStarted()
  const close2 = srv2.close()
  await close2
  const outcome2 = await start2.then(info => ({ ok: true, info }), err => ({ ok: false, err }))
  assert.equal(srv2.url(), null)
  if (outcome2.ok) {
    // If listen finished synchronously before close(), port must no longer accept connections
    await assert.rejects(() => fetch(outcome2.info.url, { method: 'POST' }))
  } else {
    assert.match(outcome2.err.message, /closed/i)
  }

  // 3. Aborted mid-body HTTP request rejects cleanly and server remains healthy + closable
  const srv3 = createAntigravityCardMcpServer()
  const started3 = await srv3.ensureStarted()
  const nonce3 = srv3.registerSession({ threadId: 't3', clientThreadId: 'c3' })
  await new Promise((resolve, reject) => {
    const sock = net.connect(started3.port, started3.host, () => {
      sock.write(
        `POST /mcp HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${started3.port}\r\n` +
        `Content-Type: application/json\r\n` +
        `${ANTIGRAVITY_CARD_MCP_HEADER}: ${nonce3}\r\n` +
        `Content-Length: 500\r\n\r\n` +
        `{"jsonrpc":"2.0"`,
      )
      setTimeout(() => {
        sock.destroy()
        resolve()
      }, 30)
    })
    sock.on('error', reject)
  })
  // Follow-up normal request still works and close() settles immediately
  const okRes = await fetch(started3.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonce3 },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
  })
  assert.equal(okRes.status, 200)
  await okRes.json()
  await srv3.close()
})
