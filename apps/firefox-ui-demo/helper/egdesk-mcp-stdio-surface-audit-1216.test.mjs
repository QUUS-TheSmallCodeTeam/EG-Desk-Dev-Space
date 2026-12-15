// 임시 이름(승인 대기): Round 20261216 Lane mcp-stdio-surface-audit-1216 regression suite.
// Pure-Node (zero Firefox launches) deterministic regression tests with negative-control proof
// against unpatched base commit 81fa8669 across MCP stdio framing/EPIPE/lifecycle, graceful exit,
// real-engine-check, overlay/resources/surface/*.mjs, and scripts/install-egdesk-node.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'

import {
  attachStdioMcpBridge,
  createHttpMcpForwarder,
  isLoopbackMcpUrl,
} from './antigravity-card-mcp-stdio.mjs'
import { endStdioProcessGracefully } from './egdesk-graceful-exit.mjs'
import { createGroupKiller, preflight, runConversation } from './egdesk-real-engine-check.mjs'
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs'
import * as SurfaceAttention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs'
import * as SurfaceMemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs'
import { createAnnotationZone } from '../overlay/resources/surface/EGDeskSurfaceAnnotation.mjs'
import { createTerminalZone } from '../overlay/resources/surface/EGDeskSurfaceTerminal.mjs'
import * as AnnotationState from '../overlay/resources/EGDeskAnnotationState.sys.mjs'
import { normalizeAnnotationArguments } from './egdesk-annotation-tool-provider.mjs'
import { installPinnedNode, nodeDistribution } from '../scripts/install-egdesk-node.mjs'
import { pinnedNodeExecutable } from './egdesk-node-runtime.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

function parseNdjson(chunks) {
  return chunks.join('').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

test('1. MCP stdio: split CRLF at exact maxLineBytes succeeds, literal CR & oversize enforce byteCap, split Korean UTF-8 & falsy IDs work', async t => {
  const input = new PassThrough()
  const output = new PassThrough()
  const outChunks = []
  output.on('data', chunk => outChunks.push(chunk.toString('utf8')))

  const payload = JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'ping', params: { k: '가' } })
  const exactCap = Buffer.byteLength(payload, 'utf8')
  const seen = []
  const bridge = attachStdioMcpBridge({
    input,
    output,
    maxLineBytes: exactCap,
    forward: async message => {
      seen.push(message)
      return { jsonrpc: '2.0', id: message.id, result: { ok: true, k: message.params?.k ?? null } }
    },
  })
  t.after(() => bridge.close())

  // Single-chunk CRLF at exact byteCap
  input.write(payload + '\r\n')
  // Split CRLF: payload + '\r' in chunk 1, '\n' in chunk 2
  input.write(payload + '\r')
  input.write('\n')
  // 3-chunk split CRLF: payload, '\r', '\n'
  input.write(payload)
  input.write('\r')
  input.write('\n')
  // True oversize: payload + '\r' + 'x' + '\n' (CR is NOT before LF -> must reject as -32600)
  input.write(payload)
  input.write('\r')
  input.write('x\n')
  // Split multi-byte Korean UTF-8 + falsy empty-string id across 2-byte chunks
  const koreanMsg = Buffer.from(
    JSON.stringify({ jsonrpc: '2.0', id: '', method: 'ping', params: { k: '한글' } }) + '\r\n',
    'utf8',
  )
  assert.ok(koreanMsg.length - 2 <= exactCap + 10)
  // Use a second bridge with higher cap for split Korean + 4-byte emoji
  await bridge.drained()

  const replies = parseNdjson(outChunks)
  assert.equal(replies.length, 4)
  assert.deepEqual(replies[0], { jsonrpc: '2.0', id: 0, result: { ok: true, k: '가' } })
  assert.deepEqual(replies[1], { jsonrpc: '2.0', id: 0, result: { ok: true, k: '가' } }, 'payload+CR | LF split must not trip byteCap')
  assert.deepEqual(replies[2], { jsonrpc: '2.0', id: 0, result: { ok: true, k: '가' } }, 'payload | CR | LF split must not trip byteCap')
  assert.equal(replies[3].error.code, -32600, 'literal CR followed by extra byte over byteCap must still return -32600')
  assert.equal(seen.length, 3)

  // Multi-byte UTF-8 split mid-codepoint (Hangul 3-byte + emoji 4-byte) + id: ""
  const in2 = new PassThrough()
  const out2 = new PassThrough()
  const outChunks2 = []
  out2.on('data', chunk => outChunks2.push(chunk.toString('utf8')))
  const bridge2 = attachStdioMcpBridge({
    input: in2,
    output: out2,
    forward: async message => ({ jsonrpc: '2.0', id: message.id, result: { text: message.params.text } }),
  })
  t.after(() => bridge2.close())
  const splitPayload = Buffer.from(
    JSON.stringify({ jsonrpc: '2.0', id: '', method: 'echo', params: { text: '안녕하세요🚀테스트' } }) + '\n',
    'utf8',
  )
  for (let i = 0; i < splitPayload.length; i += 2) {
    in2.write(splitPayload.subarray(i, i + 2))
  }
  await bridge2.drained()
  const replies2 = parseNdjson(outChunks2)
  assert.deepEqual(replies2, [{ jsonrpc: '2.0', id: '', result: { text: '안녕하세요🚀테스트' } }])
})

test('2. MCP stdio: invalid UTF-8 bytes under maxLineBytes return -32700 Parse error (not -32600) and keep bridge alive', async t => {
  const input = new PassThrough()
  const output = new PassThrough()
  const outChunks = []
  output.on('data', chunk => outChunks.push(chunk.toString('utf8')))

  const bridge = attachStdioMcpBridge({
    input,
    output,
    maxLineBytes: 64,
    forward: async message => ({ jsonrpc: '2.0', id: message.id, result: { ok: true } }),
  })
  t.after(() => bridge.close())

  // 30 raw 0xFF bytes (< 64) expand to 90 UTF-8 bytes of U+FFFD when decoded
  input.write(Buffer.concat([Buffer.alloc(30, 0xff), Buffer.from('\n')]))
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n')
  await bridge.drained()

  const replies = parseNdjson(outChunks)
  assert.equal(replies.length, 2)
  assert.equal(replies[0].error.code, -32700, 'invalid UTF-8 under byteCap must be -32700 Parse error, not -32600 oversize')
  assert.deepEqual(replies[1], { jsonrpc: '2.0', id: 2, result: { ok: true } })
})

test('3. MCP stdio: late or second async EPIPE after bridge.close() does not crash with unhandled error, while non-pipe errors surface', async () => {
  // 3a. Two queued writes both failing asynchronously with EPIPE
  const in1 = new PassThrough()
  const out1 = new EventEmitter()
  out1.writableEnded = false
  out1.destroyed = false
  let writes = 0
  out1.write = () => {
    const n = ++writes
    setTimeout(() => out1.emit('error', Object.assign(new Error(`EPIPE #${n}`), { code: 'EPIPE' })), n * 5)
    return false
  }
  const b1 = attachStdioMcpBridge({
    input: in1,
    output: out1,
    forward: async m => ({ jsonrpc: '2.0', id: m.id, result: {} }),
  })
  in1.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n')
  in1.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n')
  await b1.drained()
  assert.equal(writes, 2)
  await new Promise(resolve => setTimeout(resolve, 25))
  // Emitting 'close' removes the late-pipe guard cleanly
  out1.emit('close')
  assert.equal(out1.listenerCount('error'), 0)

  // 3b. Delayed EPIPE arriving after explicit bridge.close()
  const in2 = new PassThrough()
  const out2 = new EventEmitter()
  out2.writableEnded = false
  out2.destroyed = false
  out2.write = () => {
    setTimeout(() => out2.emit('error', Object.assign(new Error('late EPIPE'), { code: 'EPIPE' })), 5)
    return false
  }
  const b2 = attachStdioMcpBridge({
    input: in2,
    output: out2,
    forward: async m => ({ jsonrpc: '2.0', id: m.id, result: {} }),
  })
  in2.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n')
  await b2.drained()
  b2.close()
  await new Promise(resolve => setTimeout(resolve, 20))
  // Non-pipe errors are still surfaced (not swallowed)
  assert.throws(() => out2.emit('error', new Error('unexpected non-pipe error')), /unexpected non-pipe error/)
})

test('4. MCP stdio subprocesses (egdesk, desk, brief): broken stdout EPIPE with stdin still open exits 0 instead of hanging as zombie', async () => {
  for (const script of ['egdesk-mcp-stdio.mjs', 'egdesk-desk-mcp-stdio.mjs', 'egdesk-brief-mcp-stdio.mjs']) {
    const child = spawn(process.execPath, [path.join(HERE, script)], {
      env: { PATH: process.env.PATH || '/usr/bin:/bin', EGDESK_BRIDGE_PORT: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', c => { stderr += c })
    const firstReply = new Promise(resolve => child.stdout.once('data', resolve))
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n')
    await firstReply

    // Break stdout while keeping stdin open, then send another request to trigger EPIPE on reply
    child.stdout.destroy()
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n')

    let timeoutId = null
    const exited = await Promise.race([
      new Promise(resolve => child.once('exit', (code, signal) => resolve({ exited: true, code, signal }))),
      new Promise(resolve => { timeoutId = setTimeout(() => resolve({ exited: false }), 2500) }),
    ])
    clearTimeout(timeoutId)
    try { child.stdin.destroy() } catch {}
    if (!exited.exited) {
      try { child.kill('SIGKILL') } catch {}
    }
    assert.equal(exited.exited, true, `${script} must exit promptly on broken stdout EPIPE instead of hanging as zombie`)
    assert.deepEqual([exited.code, exited.signal], [0, null], `${script} stderr=${stderr}`)
  }
})

test('5. MCP stdio HTTP forwarder: isLoopbackMcpUrl blocks userinfo/query/hash and forwarder sets redirect:error, cancels 202 body, trims whitespace 200', async () => {
  assert.equal(isLoopbackMcpUrl('http://127.0.0.1:39218/mcp'), true)
  assert.equal(isLoopbackMcpUrl('http://user:pass@127.0.0.1:39218/mcp'), false)
  assert.equal(isLoopbackMcpUrl('http://127.0.0.1:39218/mcp?x=1'), false)
  assert.equal(isLoopbackMcpUrl('http://127.0.0.1:39218/mcp#frag'), false)

  let seenRedirect = null
  let cancelled202 = false
  let step = 0
  const forward = createHttpMcpForwarder({
    url: 'http://127.0.0.1:41235/mcp',
    nonce: 'nonce-abc',
    fetchImpl: async (_url, init) => {
      seenRedirect = init.redirect
      step++
      if (step === 1) {
        return {
          status: 202,
          ok: true,
          body: { cancel: async () => { cancelled202 = true } },
          text: async () => '',
        }
      }
      return { status: 200, ok: true, text: async () => '   \n\t  ' }
    },
  })

  const r1 = await forward({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(r1, null)
  assert.equal(seenRedirect, 'error', 'forwarder must forbid HTTP redirects to protect nonce')
  assert.equal(cancelled202, true, '202 response body must be cancelled to avoid socket leak')

  const r2 = await forward({ jsonrpc: '2.0', id: 1, method: 'ping' })
  assert.equal(r2, null, 'whitespace-only 200 body must return null instead of SyntaxError')
})

test('6. Graceful exit: double-call re-entrancy is idempotent per proc and invalid watchdogMs falls back to 2000ms', () => {
  const armed = []
  const exits = []
  const proc = {
    exitCode: undefined,
    exit: code => exits.push(code),
    getActiveResourcesInfo: () => ['PipeWrap'],
  }
  const input = { pause() {}, unref() {} }
  const setTimer = (fn, ms) => {
    const t = { id: armed.length + 1, unref() {} }
    armed.push({ fn, ms, t })
    return t
  }

  const t1 = endStdioProcessGracefully({ input, code: 0, watchdogMs: 1500, proc, setTimer })
  const t2 = endStdioProcessGracefully({ input, code: 0, watchdogMs: 1500, proc, setTimer })
  assert.equal(t2, t1, 'second graceful-exit call on same proc returns existing timer')
  assert.equal(armed.length, 1, 'must not arm duplicate watchdog timers on double signal')
  assert.equal(proc.exitCode, 0)

  // Firing the watchdog clears the entry and invokes proc.exit once
  armed[0].fn()
  assert.deepEqual(exits, [0])

  // Invalid watchdogMs (NaN, -5, Infinity) must fall back to 2000ms rather than firing at 1ms
  for (const bad of [NaN, -5, Infinity]) {
    const p = { exitCode: undefined, exit() {}, getActiveResourcesInfo: () => [] }
    let capturedMs = null
    endStdioProcessGracefully({
      input,
      code: 0,
      watchdogMs: bad,
      proc: p,
      setTimer: (_fn, ms) => { capturedMs = ms; return { unref() {} } },
    })
    assert.equal(capturedMs, 2000, `watchdogMs=${String(bad)} must normalize to 2000`)
  }
})

test('7. Real-engine check: preflight enforces persisted-with-cleanup for agentProfile and deleted.engineGone even with --decisions', () => {
  const scripts = [{
    script: {
      set: 'real-engine-audit-v1',
      conversations: [{
        id: 'conv-1',
        agentProfile: { name: 'Auditor', instructions: 'Check' },
        turns: [{ say: 'hello', expect: { deleted: { engineGone: true } } }],
      }],
    },
  }]
  const problems = preflight(
    { engine: 'codex', codexBin: '/bin/sh', home: { kind: 'person' }, decisions: true, persisted: false },
    scripts,
    { env: { EGDESK_REAL_CHECK_DECISION_KEY: 'test-key' }, exists: () => true },
  )
  assert.ok(problems.some(p => /agentProfile/.test(p) && /--persisted-with-cleanup/.test(p)), `missing agentProfile check: ${problems}`)
  assert.ok(problems.some(p => /deleted\.engineGone/.test(p) && /--persisted-with-cleanup/.test(p)), `missing engineGone check: ${problems}`)

  const ok = preflight(
    { engine: 'codex', codexBin: '/bin/sh', home: { kind: 'person' }, decisions: true, persisted: true },
    scripts,
    { env: { EGDESK_REAL_CHECK_DECISION_KEY: 'test-key' }, exists: () => true },
  )
  assert.deepEqual(ok, [])
})

test('8. Real-engine check: createGroupKiller never signals pid <= 0, clears timers, and runConversation handles stdin EPIPE + prototype notification method', async t => {
  const killedPids = []
  const childKills = []
  const killer = createGroupKiller({
    kill: (pid, sig) => killedPids.push([pid, sig]),
    grace: 20,
  })
  for (const badPid of [0, -1, undefined, NaN]) {
    const child = {
      pid: badPid,
      exitCode: null,
      signalCode: null,
      once(_ev, cb) { setTimeout(cb, 2) },
      kill(sig) { childKills.push([badPid, sig]) },
    }
    const res = await killer(child)
    assert.equal(res.signal, 'SIGTERM')
  }
  assert.deepEqual(killedPids, [], 'must never call process.kill(-0) or invalid process-group pid')
  assert.equal(childKills.length, 4, 'falls back to child.kill() when pid is invalid')

  // Verify runConversation attaches stdin error handler and handles prototype notification method safely
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-rec-audit-'))
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }))
  let fakeChild = null
  const fakeSpawn = () => {
    const ee = new EventEmitter()
    const stdin = new EventEmitter()
    const stdout = new EventEmitter()
    const stderr = new EventEmitter()
    let turnNum = 0
    stdin.write = line => {
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        queueMicrotask(() => {
          stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'codex-cli 0.171.0', codexHome: outDir } }) + '\n')
        })
      } else if (msg.method === 'thread/start') {
        queueMicrotask(() => {
          stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: 'th-1', ephemeral: true } } }) + '\n')
        })
      } else if (msg.method === 'turn/start') {
        turnNum++
        const tid = `turn-${turnNum}`
        if (turnNum === 1) {
          queueMicrotask(() => {
            stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { turn: { id: tid } } }) + '\n')
            // Send prototype-named notification method ('toString') to verify numeric count (not string concatenation!)
            stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'toString', params: {} }) + '\n')
            stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId: 'th-1', turn: { id: tid, status: 'completed' } } }) + '\n')
          })
        } else {
          queueMicrotask(() => {
            // Emit EPIPE on child.stdin to verify unhandled error does not crash runner
            stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
            ee.exitCode = 1
            ee.emit('close', 1, null)
          })
        }
      } else if (msg.id != null) {
        queueMicrotask(() => {
          stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        })
      }
      return true
    }
    Object.assign(ee, { pid: 999999, exitCode: null, signalCode: null, stdin, stdout, stderr, kill() {} })
    fakeChild = ee
    return ee
  }
  const rec = await runConversation({
    options: {
      engine: 'codex',
      codexBin: '/bin/sh',
      home: { kind: 'person', dir: null },
      out: outDir,
      decisions: false,
      persisted: false,
      appServerConfig: [],
      turnTimeoutMs: 2000,
    },
    set: 'real-engine-audit-v1',
    conversation: { id: 'epipe-proto', turns: [{ say: 'turn 1' }, { say: 'turn 2' }] },
    deps: {
      spawn: fakeSpawn,
      buildLaunch: () => ({ args: ['app-server'] }),
      killGroup: async () => ({ signal: null }),
    },
  })
  assert.ok(fakeChild.stdin.listenerCount('error') >= 1, 'child.stdin must have an error listener')
  assert.equal(rec.turns[0]?.subTurns?.[0]?.engineMessages?.toString, 1, 'prototype-named notification must count numerically as 1, not string-concat function toString')
  assert.equal(rec.ok, false)
})

test('9. EGDeskSurfaceKeys: rejects prototype keys in rovingNextIndex/windowHeaderKeyAction and non-finite/non-positive grid or dx/dy in windowKeyMove', () => {
  for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
    assert.equal(SurfaceKeys.rovingNextIndex(protoKey, { count: 3, current: 0 }), null, `rovingNextIndex(${protoKey})`)
    assert.equal(SurfaceKeys.windowHeaderKeyAction({ key: protoKey }), null, `windowHeaderKeyAction(${protoKey})`)
  }
  assert.equal(SurfaceKeys.rovingNextIndex('ArrowRight', { count: 3, current: 0 }), 1)
  assert.deepEqual(SurfaceKeys.windowHeaderKeyAction({ key: 'ArrowLeft' }), { type: 'move', dx: -1, dy: 0, shift: false, free: false })

  const moveRight = { type: 'move', dx: 1, dy: 0, shift: false, free: false }
  assert.equal(SurfaceKeys.windowKeyMove({ x: 10, y: 20 }, moveRight, { grid: 0 }), null, 'grid=0 must return null, not NaN')
  assert.equal(SurfaceKeys.windowKeyMove({ x: 10, y: 20 }, moveRight, { grid: -24 }), null, 'negative grid must return null')
  assert.equal(SurfaceKeys.windowKeyMove({ x: 10, y: 20 }, moveRight, { grid: NaN }), null, 'NaN grid must return null')
  assert.equal(SurfaceKeys.windowKeyMove({ x: 10, y: 20 }, { type: 'move', dx: NaN, dy: 0, shift: false, free: true }), null, 'NaN dx must return null')
  assert.deepEqual(SurfaceKeys.windowKeyMove({ x: 10, y: 20 }, moveRight, { grid: 24 }), { x: 24, y: 20 })
})

test('10. EGDeskSurfaceAttention: rejects prototype reason keys, handles null context, and guards NaN gap in attentionNoticeTop', () => {
  for (const protoReason of ['toString', 'constructor', 'valueOf']) {
    const notice = SurfaceAttention.attentionNotice({ items: [{ runId: 'r1', reason: protoReason, agentName: 'Agent' }] })
    assert.equal(notice.line, '작업을 마쳤습니다.', `prototype reason '${protoReason}' must fall back to finished line, not function`)
    assert.doesNotMatch(notice.label, /function|native code/)
  }
  assert.equal(SurfaceAttention.attentionReason({ event: 'run.completed', runId: 'r1' }, null), 'finished')
  const model = SurfaceAttention.noteChatEvent(SurfaceAttention.emptyAttention(), { event: 'approval.required', runId: 'r1' }, null)
  assert.equal(SurfaceAttention.attentionNotice(model).agentName, 'Agent')
  assert.equal(SurfaceAttention.attentionNoticeTop({ bottom: 40 }, NaN), 48)
  assert.equal(SurfaceAttention.attentionNoticeTop({ bottom: 40 }, Infinity), 48)
})

test('11. EGDeskSurfaceAnnotation: clears previous emphasis timer on rapid revealAnnotationSet calls and guards prototype item.type', t => {
  // Minimal DOM + fake timer harness
  const nodes = new Map()
  const makeNode = (tag, props = {}, ...children) => {
    const node = {
      tagName: tag.toUpperCase(),
      id: props.id || '',
      className: props.class || '',
      dataset: { ...(props.data || {}) },
      style: { ...(props.style || {}) },
      children: [],
      parentNode: null,
      attributes: new Map(),
      listeners: new Map(),
      text: '',
      isConnected: true,
      classList: {
        add(c) { node.className = `${node.className} ${c}`.trim() },
        contains(c) { return node.className.split(/\s+/).includes(c) },
      },
      setAttribute(k, v) { node.attributes.set(k, String(v)) },
      appendChild(c) {
        if (typeof c === 'string') { node.text += c; return c }
        c.parentNode = node
        node.children.push(c)
        if (c.id) nodes.set(c.id, c)
        return c
      },
      append(...cs) { cs.forEach(c => node.appendChild(c)) },
      remove() { node.isConnected = false; if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(x => x !== node) },
      replaceWith(next) {
        const p = node.parentNode
        if (!p) return
        const idx = p.children.indexOf(node)
        if (idx >= 0) p.children[idx] = next
        next.parentNode = p
        if (next.id) nodes.set(next.id, next)
      },
      querySelector() { return null },
      querySelectorAll() { return [] },
    }
    for (const c of children) if (c != null) node.appendChild(c)
    if (node.id) nodes.set(node.id, node)
    return node
  }
  const canvasLayer = makeNode('div', { id: 'egd-canvas-layer' })
  const priorDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const priorSet = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout')
  const priorClear = Object.getOwnPropertyDescriptor(globalThis, 'clearTimeout')
  let nextTimerId = 1
  const timers = new Map()
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { getElementById: id => nodes.get(id) || null, querySelectorAll: () => [] },
  })
  Object.defineProperty(globalThis, 'setTimeout', {
    configurable: true,
    value: (fn, ms) => { const id = nextTimerId++; timers.set(id, { fn, ms }); return id },
  })
  Object.defineProperty(globalThis, 'clearTimeout', {
    configurable: true,
    value: id => { timers.delete(id) },
  })
  t.after(() => {
    if (priorDoc) Object.defineProperty(globalThis, 'document', priorDoc); else delete globalThis.document
    if (priorSet) Object.defineProperty(globalThis, 'setTimeout', priorSet); else delete globalThis.setTimeout
    if (priorClear) Object.defineProperty(globalThis, 'clearTimeout', priorClear); else delete globalThis.clearTimeout
  })

  const zone = createAnnotationZone({
    AnnotationState,
    el: makeNode,
    svgEl: makeNode,
    focusCanvasCard: () => {},
    markAgendaDirty: () => {},
    revealOpenCanvasCard: () => {},
    scheduleDeskSessionSave: () => {},
  })
  const set = normalizeAnnotationArguments(
    { summary: '타이머 테스트', items: [{ type: 'box', rect: { x: 10, y: 10, w: 50, h: 50 } }] },
    { now: 1, newId: () => 'ann-timer-test' },
  )
  zone.receivePublishedAnnotation({ answerId: 'a1' }, { annotation: set })

  assert.equal(zone.revealAnnotationSet('ann-timer-test'), true)
  const firstId = [...timers.keys()][0]
  assert.ok(firstId != null)
  // Rapid second reveal MUST cancel the first timer so emphasis is not turned off early
  assert.equal(zone.revealAnnotationSet('ann-timer-test'), true)
  assert.equal(timers.has(firstId), false, 'prior emphasis timer must be cleared on repeated revealAnnotationSet')
  assert.equal(timers.size, 1)
  assert.equal(nodes.get('egd-annotation-ann-timer-test').dataset.emphasis, 'true')
  // Firing the remaining timer clears emphasis
  ;[...timers.values()][0].fn()
  assert.equal(nodes.get('egd-annotation-ann-timer-test').dataset.emphasis, undefined)
  // Verify item-type fallback in EGDeskSurfaceAnnotation uses Object.hasOwn (no prototype key leak)
  const annSrc = fs.readFileSync(path.join(HERE, '../overlay/resources/surface/EGDeskSurfaceAnnotation.mjs'), 'utf8')
  assert.match(annSrc, /Object\.hasOwn\(typeNames,\s*item\.type\)/)
  void canvasLayer
})

test('12. EGDeskSurfaceMemoLink & EGDeskSurfaceTerminal: memoRelinkCandidates guards NaN limit and Terminal guards prototype reentryMessages code', async () => {
  const cards = [{ id: 'c1', label: 'Browser', rect: { x: 0, y: 0, width: 100, height: 100 } }]
  const relinked = SurfaceMemoLink.memoRelinkCandidates({ id: 'm1' }, cards, { limit: NaN })
  assert.equal(relinked.length, 1, 'NaN limit must fall back to default 30 instead of returning empty list')

  // Verify EGDeskSurfaceTerminal uses Object.hasOwn on reentryMessages (no prototype function leaked into heldStatus)
  const src = fs.readFileSync(path.join(HERE, '../overlay/resources/surface/EGDeskSurfaceTerminal.mjs'), 'utf8')
  assert.match(src, /Object\.hasOwn\(reentryMessages,\s*result\.code\)/)
  assert.equal(typeof createTerminalZone, 'function')
})

test('13. install-egdesk-node: rejects dangling symlink at destination before download and always releases lock in finally', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-node-symlink-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const executable = pinnedNodeExecutable({ appRoot: root })
  const destination = process.platform === 'win32' ? path.dirname(executable) : path.dirname(path.dirname(executable))
  fs.mkdirSync(path.dirname(destination), { recursive: true })
  fs.symlinkSync(path.join(root, 'missing-target'), destination)

  let downloadCalled = false
  await assert.rejects(
    installPinnedNode({
      appRoot: root,
      download: async () => {
        downloadCalled = true
        throw new Error('should not download')
      },
    }),
    /Unsafe existing runtime directory/,
  )
  assert.equal(downloadCalled, false, 'dangling symlink must be rejected via lstatSync before downloading')
  const artifact = nodeDistribution()
  const lockPath = path.join(root, '.tmp', 'node-runtime', `.install-${artifact.name}.lock`)
  assert.equal(fs.existsSync(lockPath), false, 'lock directory must be released in finally')

  // Also verify safeDirectory protection remains intact (rejects symlink cache dir)
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-node-safedir-'))
  t.after(() => fs.rmSync(root2, { recursive: true, force: true }))
  fs.mkdirSync(path.join(root2, '.tmp'))
  fs.symlinkSync(os.tmpdir(), path.join(root2, '.tmp', 'node-runtime'))
  await assert.rejects(installPinnedNode({ appRoot: root2 }), /Unsafe runtime cache directory/)
})
