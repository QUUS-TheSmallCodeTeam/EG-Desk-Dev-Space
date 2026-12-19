/**
 * egdesk-wave72a-audit16-wal-recovery-widgets-and-registry.test.mjs
 *
 * Wave 72A — 16th Independent Blind Deep Audit Verification Suite:
 *   1. #A16-1 [P1] (`helper/egdesk-vpc-http.mjs`):
 *      - Isolated VPC SQLite WAL crash recovery works on ARCHIVED read-only VPCs
 *        even after a real SIGKILL leaving an uncheckpointed `-wal` (and missing `-shm`)
 *        for BOTH `GET /v1/vpc/sessions/:id/threads` (`readVpcThreadsReadOnly`)
 *        and `GET /v1/vpc/sessions/:id/threads/:threadId/history` (`readVpcThreadHistoryReadOnly`).
 *      - `appendVpcChatMessagesBatch` checkpoints WAL cleanly (`PRAGMA wal_checkpoint(PASSIVE)`)
 *        before closing so clean writes never leave orphaned WAL frames.
 *      - Owner chat DB remains 0B untouched and symlinked `-wal`/`-shm` sidecars are still
 *        rejected fail-closed with HTTP 403 `INVALID_STORE_SCOPE`.
 *   2. #A16-8 [P2] (`helper/egdesk-vpc-session.mjs`):
 *      - `atomicWritePrivateJsonSync` uses a full write loop (`offset < payload.length`)
 *        and atomic `0600` round-trip persistence.
 *      - `readStateUnlocked` verifies post-open `fstatSync` (rejecting symlinks, hardlinks,
 *        and loose `0644` permissions with `INVALID_STORE_SCOPE` 403) and strips unsafe
 *        prototype-pollution keys (`__proto__`, `constructor`, `prototype`, case-insensitive).
 *   3. #A16-4 [P2] (`overlay/resources/EGDeskRecoveryState.sys.mjs`):
 *      - `deskLayoutKey(state)` includes `entityFrames` and `canvasConnectors` so
 *        Bridge autosave never skips EntityFrame-only (`layerDescription`/collapse)
 *        or connector-only changes, while still skipping camera-pan-only saves.
 *   4. #A16-5 [P2] (`overlay/resources/EGDeskVisualWidgets.sys.mjs`):
 *      - `chart:kpi` (`variant: 'metrics'`) 65-character `caption` without `delta`
 *        survives double-validation reload round-trip with 0 characters truncated.
 *   5. #A16-6 [P2] (`overlay/resources/EGDeskVisualWidgets.sys.mjs`):
 *      - `approval` spec with `{ status: 'rejected', decisionReason: '보안 검증 대기' }`
 *        stays settled (`status: 'cancelled'`, `rejectMode: true`, `reason: '보안 검증 대기'`)
 *        across validation/reload/render and NEVER reverts to `'pending'`.
 *   6. #A16-7 [P2] (`overlay/resources/EGDeskDragSnap.sys.mjs` &
 *      `overlay/resources/EGDeskAgentCameraFollow.sys.mjs`):
 *      - Default mount-root fallback prefers `doc.documentElement` over `doc.body`
 *        to avoid Gecko `<html:body>` `contain: paint` occlusion.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs'
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs'
import { guardBridgeRequest, readJsonBody, sendJson } from '../helper/codex-bridge-http.mjs'
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs'
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs'
import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs'
import * as AgentCameraFollow from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')

function makePrivateTmpDir(t, prefix = 'egdesk-w72a-') {
  const baseRoot = process.env.TMPDIR && fs.existsSync(process.env.TMPDIR) ? process.env.TMPDIR : os.tmpdir()
  const raw = fs.mkdtempSync(path.join(baseRoot, prefix))
  const canonical = fs.realpathSync.native(raw)
  fs.chmodSync(canonical, 0o700)
  t.after(() => {
    try {
      const real = fs.existsSync(canonical) ? fs.realpathSync.native(canonical) : canonical
      assert.ok(path.basename(real).startsWith(prefix))
      fs.rmSync(real, { recursive: true, force: true })
    } catch {}
  })
  return canonical
}

async function startVpcServer(t, handlerOpts) {
  let port = 0
  const handler = createVpcHttpHandler({
    enabled: () => true,
    port: () => port,
    guard: (req) => guardBridgeRequest(req, port),
    send: sendJson,
    readBody: readJsonBody,
    ...handlerOpts,
  })
  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    Promise.resolve(handler(req, res, url)).then((handled) => {
      if (!handled && !res.headersSent) {
        sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Not found' })
      }
    }).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, code: 'UNHANDLED', error: String(err?.message || err) })
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  port = server.address().port
  t.after(() => new Promise((resolve) => server.close(() => resolve())))

  async function request(method, pathname, body) {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const json = await res.json()
    return { status: res.status, json }
  }
  return { port, request }
}

/**
 * Spawns a real child Node process that opens the isolated VPC SQLite DB in WAL mode
 * with `PRAGMA wal_autocheckpoint=0`, commits a thread/message into the WAL, and
 * immediately kills itself with SIGKILL — leaving a real uncheckpointed `-wal` on disk.
 */
function simulateSigkillWalWrite({ dbPath, localConversationId, clientThreadId, title, messageId, seq, text, deleteShm = true }) {
  const childScript = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(${JSON.stringify(dbPath)});
    db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
    const now = Date.now();
    const existing = db.prepare('SELECT local_conversation_id, last_seq FROM threads WHERE local_conversation_id = ?').get(${JSON.stringify(localConversationId)});
    if (!existing) {
      db.prepare(\`
        INSERT INTO threads (
          local_conversation_id, client_thread_id, conversation_id, title,
          created_at, updated_at, last_seq, coverage_json
        ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
      \`).run(
        ${JSON.stringify(localConversationId)},
        ${JSON.stringify(clientThreadId)},
        ${JSON.stringify(title)},
        now,
        now,
        ${Number(seq)},
        JSON.stringify({ scope: 'egdesk-local', status: 'complete', reasons: [], nativeHistoryComplete: null })
      );
    } else {
      db.prepare('UPDATE threads SET last_seq = MAX(last_seq, ?), updated_at = ? WHERE local_conversation_id = ?')
        .run(${Number(seq)}, now, ${JSON.stringify(localConversationId)});
    }
    const pub = JSON.stringify({
      localMessageId: ${JSON.stringify(messageId)},
      messageId: ${JSON.stringify(messageId)},
      role: 'assistant',
      text: ${JSON.stringify(text)},
      status: 'complete',
      seq: ${Number(seq)},
      ts: now,
    });
    db.prepare(\`
      INSERT INTO messages (
        local_conversation_id, local_message_id, local_run_id, request_id,
        message_id, first_seq, last_seq, public_json
      ) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)
    \`).run(
      ${JSON.stringify(localConversationId)},
      ${JSON.stringify(messageId)},
      ${JSON.stringify(messageId)},
      ${Number(seq)},
      ${Number(seq)},
      pub
    );
    process.kill(process.pid, 'SIGKILL');
  `
  const res = spawnSync(process.execPath, ['-e', childScript], { stdio: 'pipe' })
  assert.equal(res.signal, 'SIGKILL', `child must terminate via SIGKILL (stderr: ${res.stderr?.toString('utf8')})`)
  if (deleteShm) {
    try { fs.rmSync(`${dbPath}-shm`, { force: true }) } catch {}
  }
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`
    if (fs.existsSync(p)) {
      fs.chmodSync(p, 0o600)
    }
  }
  assert.ok(fs.existsSync(`${dbPath}-wal`), 'uncheckpointed -wal file must exist after SIGKILL')
  assert.ok(fs.statSync(`${dbPath}-wal`).size > 0, 'uncheckpointed -wal file must be non-empty')
}

function createDistinctMockDoc() {
  const byId = new Map()
  function makeClassList() {
    const set = new Set()
    return {
      add(...names) { for (const n of names) if (n) set.add(n) },
      remove(...names) { for (const n of names) set.delete(n) },
      contains(name) { return set.has(name) },
      toArray() { return Array.from(set) },
    }
  }
  function createElement(tag) {
    const attrs = new Map()
    const listeners = new Map()
    const children = []
    const classList = makeClassList()
    let idVal = ''
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {
        setProperty(k, v) { this[k] = String(v) },
        removeProperty(k) { delete this[k] },
      },
      dataset: {},
      hidden: false,
      disabled: false,
      type: '',
      value: '',
      textContent: '',
      parentNode: null,
      isConnected: true,
      children,
      childNodes: children,
      classList,
      get id() { return idVal },
      set id(val) {
        if (idVal && byId.get(idVal) === el) byId.delete(idVal)
        idVal = String(val || '')
        if (idVal) byId.set(idVal, el)
      },
      get className() { return classList.toArray().join(' ') },
      set className(val) {
        for (const existing of classList.toArray()) classList.remove(existing)
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) classList.add(part)
      },
      setAttribute(name, value) {
        const key = String(name)
        const str = String(value)
        attrs.set(key, str)
        if (key === 'id') el.id = str
        if (key === 'class') el.className = str
        if (key === 'hidden') el.hidden = true
        if (key === 'disabled') el.disabled = true
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          el.dataset[camel] = str
        }
      },
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      removeAttribute(name) {
        const key = String(name)
        attrs.delete(key)
        if (key === 'hidden') el.hidden = false
        if (key === 'disabled') el.disabled = false
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
          delete el.dataset[camel]
        }
      },
      appendChild(child) {
        if (!child) return child
        if (child.parentNode && child.parentNode !== el) {
          child.parentNode.removeChild(child)
        }
        if (!children.includes(child)) children.push(child)
        child.parentNode = el
        child.isConnected = true
        return child
      },
      removeChild(child) {
        const idx = children.indexOf(child)
        if (idx >= 0) children.splice(idx, 1)
        if (child) {
          child.parentNode = null
          child.isConnected = false
        }
        return child
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el)
        if (idVal && byId.get(idVal) === el) byId.delete(idVal)
        el.isConnected = false
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type)
        if (!list) return
        const idx = list.indexOf(fn)
        if (idx >= 0) list.splice(idx, 1)
      },
      click() {
        const list = listeners.get('click') || []
        for (const fn of list) fn({ stopPropagation() {}, preventDefault() {} })
      },
      matches(selector) {
        const sel = String(selector || '').trim()
        if (sel.startsWith('#')) return el.id === sel.slice(1)
        if (sel.startsWith('.')) return el.classList.contains(sel.slice(1))
        const attrMatch = /^\[([^=\]]+)="([^"]*)"\]$/.exec(sel)
        if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2]
        return el.tagName.toLowerCase() === sel.toLowerCase()
      },
      querySelector(selector) {
        const parts = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean)
        const queue = [...children]
        while (queue.length) {
          const cur = queue.shift()
          if (parts.some((p) => cur.matches(p))) return cur
          queue.push(...cur.children)
        }
        return null
      },
      querySelectorAll(selector) {
        const parts = String(selector || '').split(',').map((s) => s.trim()).filter(Boolean)
        const out = []
        const queue = [...children]
        while (queue.length) {
          const cur = queue.shift()
          if (parts.some((p) => cur.matches(p))) out.push(cur)
          queue.push(...cur.children)
        }
        return out
      },
    }
    return el
  }

  const documentElement = createElement('html')
  const body = createElement('body')
  documentElement.appendChild(body)
  const doc = {
    documentElement,
    body,
    defaultView: {
      matchMedia: () => ({ matches: false }),
      setTimeout,
      clearTimeout,
    },
    createElement,
    createElementNS(_ns, tag) { return createElement(tag) },
    getElementById(id) { return byId.get(id) || null },
    querySelector(sel) { return documentElement.querySelector(sel) },
    querySelectorAll(sel) { return documentElement.querySelectorAll(sel) },
  }
  return { doc, documentElement, body, createElement }
}

// ============================================================================
// 1. #A16-1 [P1] — Isolated VPC SQLite WAL Crash Recovery on Archived VPCs
// ============================================================================

test('#A16-1 [P1]: archived read-only VPC recovers real SIGKILL uncheckpointed -wal in BOTH /threads and /history, clean writes checkpoint WAL, Owner DB stays 0B, and symlinked sidecars fail closed', async (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w72a-wal-')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  // Sentinel Owner chat DB that MUST remain 0 bytes untouched
  const ownerDbPath = path.join(root, 'owner-chat.sqlite')
  fs.writeFileSync(ownerDbPath, Buffer.alloc(0), { mode: 0o600 })

  const registry = openVpcSessionRegistry({ dataDir })
  const vpcId = 'vpc:w72a-wal-archive'
  registry.createSession({
    vpcId,
    label: 'WAL Crash Recovery Lab',
    agentProfileId: 'agent-qa',
    computeAccount: 'acct-wal-test',
    lease: { allowTools: ['file_read'], maxBytes: 4096 },
  })

  const { request } = await startVpcServer(t, {
    registry,
    getOwnerChatDbPath: () => ownerDbPath,
  })

  // Step 1: Clean write via HTTP POST /chat/messages -> verify WAL is cleanly checkpointed on close!
  const postRes = await request('POST', `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/chat/messages`, {
    title: 'Initial Clean Thread',
    role: 'user',
    text: '첫 번째 정상 메시지',
  })
  assert.equal(postRes.status, 201, `clean POST failed: ${JSON.stringify(postRes.json)}`)
  const dbPath = registry.resolveTranscriptPath(vpcId)
  assert.ok(fs.existsSync(dbPath), 'isolated VPC SQLite DB must exist after clean write')
  const walAfterCleanWrite = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0
  assert.equal(walAfterCleanWrite, 0, 'clean appendVpcChatMessagesBatch must checkpoint WAL before close (0B residual WAL)')

  // Step 2: Archive the VPC so it is strictly read-only (no write routes allowed anymore)
  const archRes = await request('POST', `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/archive`, {
    reason: 'freeze before WAL crash-recovery check',
  })
  assert.equal(archRes.status, 200)
  assert.equal(archRes.json.session?.status, 'archived')

  // Step 3: Simulate REAL SIGKILL uncheckpointed WAL (wal_autocheckpoint=0 + deleted -shm)
  const crashedThreadId = 'vpc-wal-crash-thread-1'
  const crashedLocalConvId = 'lconv-wal-crash-1'
  simulateSigkillWalWrite({
    dbPath,
    localConversationId: crashedLocalConvId,
    clientThreadId: crashedThreadId,
    title: 'SIGKILL 직전 커밋 스레드',
    messageId: 'msg-wal-crash-1',
    seq: 1,
    text: 'SIGKILL 직전에 WAL에만 기록된 커밋 메시지 #1',
    deleteShm: true,
  })

  // Read /threads on the ARCHIVED VPC -> must recover WAL and return HTTP 200 with the committed thread!
  const listRes = await request('GET', `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/threads?limit=50`)
  assert.equal(listRes.status, 200, `GET /threads on crashed WAL archived VPC failed: ${JSON.stringify(listRes.json)}`)
  assert.equal(listRes.json.ok, true)
  assert.equal(listRes.json.status, 'archived')
  assert.equal(listRes.json.readOnly, true)
  const recoveredThread = listRes.json.threads.find((th) => th.clientThreadId === crashedThreadId)
  assert.ok(recoveredThread, 'archived GET /threads must return committed WAL thread after SIGKILL recovery')
  assert.equal(recoveredThread.title, 'SIGKILL 직전 커밋 스레드')
  assert.equal(recoveredThread.messageCount, 1)
  const walAfterThreadsRecovery = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0
  assert.equal(walAfterThreadsRecovery, 0, 'recovery checkpoint(TRUNCATE) must leave 0B uncheckpointed WAL')

  // Step 4: Simulate a SECOND real SIGKILL uncheckpointed WAL on the SAME archived VPC,
  // and this time hit /threads/:threadId/history FIRST!
  simulateSigkillWalWrite({
    dbPath,
    localConversationId: crashedLocalConvId,
    clientThreadId: crashedThreadId,
    title: 'SIGKILL 직전 커밋 스레드',
    messageId: 'msg-wal-crash-2',
    seq: 2,
    text: 'SIGKILL 직전에 WAL에만 기록된 후속 메시지 #2',
    deleteShm: true,
  })

  const histRes = await request(
    'GET',
    `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/threads/${encodeURIComponent(crashedThreadId)}/history?limit=50`,
  )
  assert.equal(histRes.status, 200, `GET /history on crashed WAL archived VPC failed: ${JSON.stringify(histRes.json)}`)
  assert.equal(histRes.json.ok, true)
  assert.equal(histRes.json.status, 'archived')
  assert.equal(histRes.json.readOnly, true)
  assert.equal(histRes.json.total, 2)
  assert.ok(
    histRes.json.messages.some((m) => m.text.includes('후속 메시지 #2')),
    'archived GET /history must recover and return committed WAL message #2',
  )
  const walAfterHistRecovery = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0
  assert.equal(walAfterHistRecovery, 0, 'history recovery must leave 0B uncheckpointed WAL')

  // Step 5: Security checks MUST NOT be relaxed — symlinked -wal sidecar fails closed with 403 INVALID_STORE_SCOPE
  const decoyTarget = path.join(root, 'decoy.txt')
  fs.writeFileSync(decoyTarget, 'decoy', { mode: 0o600 })
  fs.rmSync(`${dbPath}-wal`, { force: true })
  fs.symlinkSync(decoyTarget, `${dbPath}-wal`)
  try {
    const symThreads = await request('GET', `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/threads`)
    assert.equal(symThreads.status, 403)
    assert.equal(symThreads.json.code, 'INVALID_STORE_SCOPE')

    const symHist = await request(
      'GET',
      `/v1/vpc/sessions/${encodeURIComponent(vpcId)}/threads/${encodeURIComponent(crashedThreadId)}/history`,
    )
    assert.equal(symHist.status, 403)
    assert.equal(symHist.json.code, 'INVALID_STORE_SCOPE')
  } finally {
    fs.unlinkSync(`${dbPath}-wal`)
  }

  // Step 6: Owner DB must remain 0B completely untouched
  assert.equal(fs.statSync(ownerDbPath).size, 0, 'Owner chat SQLite DB must stay 0B untouched')
})

// ============================================================================
// 2. #A16-8 [P2] — vpc/registry.json Full-Write Loop, Post-Open fstatSync & Prototype Reviver
// ============================================================================

test('#A16-8 [P2]: vpc/registry.json enforces full-write loop, post-open fstatSync (symlink/hardlink/0644 refusal), and strips prototype pollution keys', (t) => {
  const root = makePrivateTmpDir(t, 'egdesk-w72a-reg-')
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  // Verify source-level contract for full-write loop + post-open fstatSync + ELOOP mapping
  const sessionSrc = fs.readFileSync(path.join(APP_DIR, 'helper', 'egdesk-vpc-session.mjs'), 'utf8')
  assert.match(sessionSrc, /while\s*\(\s*offset\s*<\s*payload\.length\s*\)/, 'atomicWritePrivateJsonSync must use full write loop')
  assert.match(sessionSrc, /fs\.fstatSync\(fd\)/, 'readStateUnlocked must verify fstatSync after O_NOFOLLOW open')
  assert.match(sessionSrc, /err\?\.code\s*===\s*'ELOOP'/, 'readStateUnlocked must map ELOOP to INVALID_STORE_SCOPE')

  // Round-trip atomic write with multiple sessions
  const registry = openVpcSessionRegistry({ dataDir })
  for (let i = 1; i <= 5; i += 1) {
    registry.createSession({
      vpcId: `vpc:w72a-reg-${i}`,
      label: `Registry RoundTrip ${i}`,
      agentProfileId: `agent-${i}`,
      computeAccount: { provider: 'openai', tier: `tier-${i}`, note: 'A'.repeat(256) },
      lease: { allowTools: ['file_read'], maxBytes: 8192 },
    })
  }
  const st = fs.lstatSync(registry.registryPath)
  assert.equal(st.mode & 0o077, 0, 'registry.json must be strictly 0600')
  assert.equal(st.nlink, 1)

  const reopened = openVpcSessionRegistry({ dataDir })
  assert.equal(reopened.listSessions().length, 5, 'all 5 sessions must round-trip cleanly')

  // Prototype pollution injection directly into registry.json (0600)
  const diskRaw = fs.readFileSync(registry.registryPath, 'utf8')
  const poisoned = diskRaw.replace(
    '"sessions": {',
    '"__proto__": {"w72aPolluted": true}, "constructor": {"prototype": {"w72aCtor": true}}, "PROTOTYPE": {"w72aUpper": true}, "sessions": { "__proto__": {"w72aSess": true}, "constructor": {"x": 1}, "prototype": {"y": 2}, ',
  ).replace(
    '"label": "Registry RoundTrip 1"',
    '"label": "Registry RoundTrip 1", "__proto__": {"nestedPolluted": true}, "Constructor": {"bad": 1}',
  )
  fs.writeFileSync(registry.registryPath, poisoned, { mode: 0o600 })

  const sessionsAfterPoison = reopened.listSessions()
  assert.equal(sessionsAfterPoison.length, 5, 'unsafe prototype keys must never appear as sessions')
  const s1 = reopened.getSession('vpc:w72a-reg-1')
  assert.ok(s1)
  assert.equal(Object.hasOwn(s1, '__proto__'), false, '__proto__ must be stripped on read')
  assert.equal(Object.hasOwn(s1, 'constructor'), false, 'constructor must be stripped on read')
  assert.equal(Object.hasOwn(s1, 'Constructor'), false, 'case-insensitive Constructor must be stripped on read')
  assert.equal(Object.hasOwn(s1, 'prototype'), false, 'prototype must be stripped on read')
  assert.equal(({}).w72aPolluted, undefined, 'Object.prototype must never be polluted')
  assert.equal(({}).w72aCtor, undefined, 'Object.prototype must never be polluted via constructor')
  assert.equal(({}).nestedPolluted, undefined, 'Object.prototype must never be polluted via nested object')

  // Hardlink (nlink === 2) rejected fail-closed with INVALID_STORE_SCOPE (403)
  const hardlinkPath = path.join(registry.vpcDir, 'registry-hardlink.json')
  fs.linkSync(registry.registryPath, hardlinkPath)
  try {
    assert.throws(
      () => reopened.listSessions(),
      (err) => err?.code === 'INVALID_STORE_SCOPE' && err?.httpStatus === 403,
      'hardlinked registry.json (nlink === 2) must be rejected fail-closed',
    )
  } finally {
    fs.unlinkSync(hardlinkPath)
  }

  // Loose permissions (0644) rejected fail-closed with INVALID_STORE_SCOPE (403)
  fs.chmodSync(registry.registryPath, 0o644)
  try {
    assert.throws(
      () => reopened.listSessions(),
      (err) => err?.code === 'INVALID_STORE_SCOPE' && err?.httpStatus === 403,
      'loose 0644 registry.json must be rejected fail-closed',
    )
  } finally {
    fs.chmodSync(registry.registryPath, 0o600)
  }

  // Symlinked registry.json rejected fail-closed with INVALID_STORE_SCOPE (403)
  const backupPath = path.join(root, 'registry-backup.json')
  fs.copyFileSync(registry.registryPath, backupPath)
  fs.chmodSync(backupPath, 0o600)
  fs.unlinkSync(registry.registryPath)
  fs.symlinkSync(backupPath, registry.registryPath)
  try {
    assert.throws(
      () => reopened.listSessions(),
      (err) => err?.code === 'INVALID_STORE_SCOPE' && err?.httpStatus === 403,
      'symlinked registry.json must be rejected fail-closed',
    )
  } finally {
    fs.unlinkSync(registry.registryPath)
    fs.copyFileSync(backupPath, registry.registryPath)
    fs.chmodSync(registry.registryPath, 0o600)
  }
})

// ============================================================================
// 3. #A16-4 [P2] — deskLayoutKey includes entityFrames & canvasConnectors
// ============================================================================

test('#A16-4 [P2]: deskLayoutKey detects entityFrames-only and canvasConnectors-only changes so Bridge autosave never skips them', async () => {
  const baseState = {
    camera: { x: 0, y: 0, zoom: 1 },
    cards: [{ id: 'card-1', kind: 'memo', x: 100, y: 120, width: 320, height: 220 }],
    shapes: [],
    boardProjections: { projections: {} },
    entityFrames: [
      { id: 'frame-1', label: '설계 영역', layerDescription: '초기 레이어 설명', collapsed: false, memberIds: ['card-1'] },
    ],
    canvasConnectors: [
      { id: 'conn-1', from: { kind: 'card', id: 'card-1' }, to: { kind: 'card', id: 'card-2' }, label: '근거' },
    ],
  }

  const baseKey = RecoveryState.deskLayoutKey(baseState)

  // Panning-only change MUST still produce the identical layout key
  const pannedState = { ...baseState, camera: { x: 450, y: -220, zoom: 0.75 } }
  assert.equal(RecoveryState.deskLayoutKey(pannedState), baseKey, 'camera pan alone must keep deskLayoutKey unchanged')

  // EntityFrame-only layerDescription change MUST change deskLayoutKey
  const frameDescChanged = {
    ...baseState,
    entityFrames: [
      { ...baseState.entityFrames[0], layerDescription: '업데이트된 레이어 설명 (감사 반영)' },
    ],
  }
  assert.notEqual(
    RecoveryState.deskLayoutKey(frameDescChanged),
    baseKey,
    'changing ONLY entityFrames[0].layerDescription must change deskLayoutKey',
  )

  // EntityFrame-only collapse toggle MUST change deskLayoutKey
  const frameCollapsedChanged = {
    ...baseState,
    entityFrames: [
      { ...baseState.entityFrames[0], collapsed: true },
    ],
  }
  assert.notEqual(
    RecoveryState.deskLayoutKey(frameCollapsedChanged),
    baseKey,
    'changing ONLY entityFrames[0].collapsed must change deskLayoutKey',
  )

  // CanvasConnector-only change MUST change deskLayoutKey
  const connectorChanged = {
    ...baseState,
    canvasConnectors: [
      ...baseState.canvasConnectors,
      { id: 'conn-2', from: { kind: 'card', id: 'card-2' }, to: { kind: 'card', id: 'card-3' }, label: '후속 단계' },
    ],
  }
  assert.notEqual(
    RecoveryState.deskLayoutKey(connectorChanged),
    baseKey,
    'changing ONLY canvasConnectors must change deskLayoutKey',
  )

  // End-to-end verification through createDeskStoreSync autosave path
  let generation = 1
  const putPayloads = []
  const sync = RecoveryState.createDeskStoreSync({
    request: async (method, urlPath, body) => {
      if (method === 'GET' && urlPath === '/v1/desk/current') {
        return { ok: true, status: 200, body: { generation, state: baseState } }
      }
      if (method === 'GET' && urlPath === '/v1/boards') {
        return { ok: true, status: 200, body: { boards: [] } }
      }
      if (method === 'PUT' && urlPath === '/v1/desk/current') {
        generation += 1
        putPayloads.push(body)
        return { ok: true, status: 200, body: { generation, unchanged: false } }
      }
      return { ok: true, status: 200, body: {} }
    },
  })

  await sync.observeBridge({ capabilities: { desk: ['local-store'] } })
  const r1 = await sync.saveDesk(baseState, { reason: 'autosave' })
  assert.equal(r1.stored, 'both')
  assert.equal(putPayloads.length, 1)

  // Camera pan alone -> skipped as same-layout
  const rPan = await sync.saveDesk(pannedState, { reason: 'autosave' })
  assert.equal(rPan.skipped, 'same-layout')
  assert.equal(putPayloads.length, 1)

  // EntityFrame layerDescription change alone -> MUST autosave!
  const rFrame = await sync.saveDesk(frameDescChanged, { reason: 'autosave' })
  assert.equal(rFrame.stored, 'both')
  assert.equal(putPayloads.length, 2)

  // CanvasConnector change alone -> MUST autosave!
  const rConn = await sync.saveDesk(connectorChanged, { reason: 'autosave' })
  assert.equal(rConn.stored, 'both')
  assert.equal(putPayloads.length, 3)
})

// ============================================================================
// 4. #A16-5 [P2] — chart:kpi 65-char caption survives double-validation intact
// ============================================================================

test('#A16-5 [P2]: chart:kpi 65-char caption without delta survives double-validation round-trip with 0 characters truncated', () => {
  const caption65 = '지난 30일간 자동 복구된 가상 PC 세션 비율이 목표치 대비 안정적으로 유지되며 모든 검증 단계를 정상 통과함 OK'
  assert.equal(caption65.length, 65, 'test fixture caption must be exactly 65 characters')

  const pass1 = VisualWidgets.validateVisualWidgetSpec({
    widgetType: 'chart',
    variant: 'kpi',
    title: '핵심 안정성 지표',
    items: [
      { label: '복구 성공률', value: '99.8%', caption: caption65, tone: 'good' },
      { label: '응답 지연', value: '142ms', delta: '-18ms', caption: caption65, tone: 'primary' },
    ],
  })
  assert.equal(pass1.ok, true)
  assert.equal(pass1.widget.items[0].delta, caption65, 'pass 1 must keep full 65-char caption without truncation')
  assert.equal(pass1.widget.items[0].delta.length, 65)
  assert.equal(pass1.widget.items[0].caption, '')

  // Simulate cold-restart JSON persistence + second validation pass
  const reloadedRaw = JSON.parse(JSON.stringify(pass1.widget))
  const pass2 = VisualWidgets.validateVisualWidgetSpec(reloadedRaw)
  assert.equal(pass2.ok, true)
  assert.equal(pass2.widget.items[0].delta, caption65, 'pass 2 reload must preserve all 65 chars (0 truncated)')
  assert.equal(pass2.widget.items[0].delta.length, 65)
  assert.equal(pass2.widget.items[0].caption, '')

  // When both delta and caption are present, both survive intact across reload
  assert.equal(pass2.widget.items[1].delta, '-18ms')
  assert.equal(pass2.widget.items[1].caption, caption65)

  // Rendered DOM preserves single-field fallback into .egd-widget-metric-delta without truncation
  const { doc } = createDistinctMockDoc()
  const rendered = VisualWidgets.renderVisualWidget(doc, pass2.widget)
  assert.equal(rendered.ok, true)
  const tiles = rendered.element.querySelectorAll('.egd-widget-metric-tile')
  assert.equal(tiles[0].querySelector('.egd-widget-metric-delta').textContent, caption65)
  assert.equal(tiles[0].querySelector('.egd-widget-metric-caption'), null)
  assert.equal(tiles[1].querySelector('.egd-widget-metric-delta').textContent, '-18ms')
  assert.equal(tiles[1].querySelector('.egd-widget-metric-caption').textContent, caption65)
})

// ============================================================================
// 5. #A16-6 [P2] — approval status: 'rejected' & decisionReason round-trip
// ============================================================================

test('#A16-6 [P2]: approval widget with status "rejected" and decisionReason stays settled (never reverts to pending) across reload and render', () => {
  const pass1 = VisualWidgets.validateVisualWidgetSpec({
    widgetType: 'approval',
    actionType: 'send-email',
    headline: '외부 파트너 공지 메일 발송',
    targetLabel: 'ops@partner.invalid',
    status: 'rejected',
    decisionReason: '보안 검증 대기',
    decidedAt: 1766000000000,
  })
  assert.equal(pass1.ok, true)
  assert.equal(pass1.widget.status, 'cancelled', 'status "rejected" must normalize to settled "cancelled", never "pending"')
  assert.equal(pass1.widget.rejectMode, true, 'status "rejected" must enable rejectMode')
  assert.equal(pass1.widget.allowRejectReason, true)
  assert.equal(pass1.widget.cancelLabel, '반려')
  assert.equal(pass1.widget.reason, '보안 검증 대기', 'decisionReason must normalize into reason')

  // Cold-restart round-trip validation
  const pass2 = VisualWidgets.validateVisualWidgetSpec(JSON.parse(JSON.stringify(pass1.widget)))
  assert.equal(pass2.ok, true)
  assert.equal(pass2.widget.status, 'cancelled')
  assert.equal(pass2.widget.rejectMode, true)
  assert.equal(pass2.widget.reason, '보안 검증 대기')

  // Rendered DOM shows settled rejected receipt with reason
  const { doc } = createDistinctMockDoc()
  const rendered = VisualWidgets.renderVisualWidget(doc, pass2.widget)
  assert.equal(rendered.ok, true)
  const receipt = rendered.element.querySelector('[data-testid="wgt-approval-receipt"]')
  assert.equal(receipt.getAttribute('data-status'), 'cancelled')
  assert.equal(rendered.element.querySelector('[data-testid="wgt-approval-status"]').textContent, '반려됨')
  const cancelBtn = rendered.element.querySelector('[data-testid="wgt-approval-cancel"]')
  const approveBtn = rendered.element.querySelector('[data-testid="wgt-approval-approve"]')
  assert.equal(cancelBtn.textContent, '✕ 반려됨')
  assert.equal(cancelBtn.getAttribute('data-chosen'), 'true')
  assert.equal(approveBtn.hidden, true)
  const consequenceText = rendered.element.querySelector('[data-testid="wgt-approval-consequence"]').textContent
  assert.ok(consequenceText.includes('반려되었습니다'), 'settled rejected copy must use 반려되었습니다')
  assert.ok(consequenceText.includes('보안 검증 대기'), 'settled rejected consequence must display decisionReason')

  // Over-long decisionReason clamps cleanly to <= 160 chars
  const longReasonRes = VisualWidgets.validateVisualWidgetSpec({
    widgetType: 'approval',
    headline: '긴 사유 클램프 검증',
    status: 'rejected',
    decisionReason: '사'.repeat(200),
  })
  assert.equal(longReasonRes.ok, true)
  assert.ok(longReasonRes.widget.reason.length <= 160, 'decisionReason must clamp to <= 160 chars')
})

// ============================================================================
// 6. #A16-7 [P2] — DragSnap & AgentCameraFollow default mountRoot prefers documentElement
// ============================================================================

test('#A16-7 [P2]: EGDeskDragSnap and EGDeskAgentCameraFollow default mountRoot prefers doc.documentElement over doc.body', () => {
  // 6a. EGDeskDragSnap default mountRoot
  {
    const { doc, documentElement, body } = createDistinctMockDoc()
    assert.notEqual(documentElement, body)
    const preview = DragSnap.createDragSnapPreview(doc)
    const shown = preview.show({
      zone: 'left',
      side: 'left',
      previewRect: { left: 10, top: 10, width: 400, height: 600 },
    })
    assert.equal(shown, true)
    const rootEl = doc.getElementById(DragSnap.DRAG_SNAP_PREVIEW_ID)
    assert.ok(rootEl, 'drag snap preview element must be mounted')
    assert.equal(rootEl.parentNode, documentElement, 'DragSnap default mountRoot must prefer doc.documentElement over doc.body')
    assert.notEqual(rootEl.parentNode, body)
    preview.destroy()

    // Fallback to doc.body if doc.documentElement is absent
    const docNoHtml = { ...doc, documentElement: null }
    const previewFallback = DragSnap.createDragSnapPreview(docNoHtml)
    previewFallback.show({
      zone: 'right',
      side: 'right',
      previewRect: { left: 400, top: 10, width: 400, height: 600 },
    })
    const fallbackEl = doc.getElementById(DragSnap.DRAG_SNAP_PREVIEW_ID)
    assert.equal(fallbackEl.parentNode, body, 'DragSnap must still fall back to doc.body when documentElement is null')
    previewFallback.destroy()
  }

  // 6b. EGDeskAgentCameraFollow default mountRoot
  {
    const { doc, documentElement, body } = createDistinctMockDoc()
    assert.notEqual(documentElement, body)
    const controller = AgentCameraFollow.createAgentCameraFollowController({
      document: doc,
      getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
      setCameraTarget: () => {},
      resolveCardRect: () => ({ x: 100, y: 100, width: 400, height: 300 }),
    })
    controller.startFollowing({ runId: 'run-w72a', label: '에이전트 작업' })
    const pillEl = doc.getElementById(AgentCameraFollow.AGENT_FOLLOW_PILL_ID)
    assert.ok(pillEl, 'agent camera follow pill must be mounted')
    assert.equal(pillEl.parentNode, documentElement, 'AgentCameraFollow default mountRoot must prefer doc.documentElement over doc.body')
    assert.notEqual(pillEl.parentNode, body)
    controller.destroy()

    // Fallback to doc.body if doc.documentElement is absent
    const docNoHtml = { ...doc, documentElement: null }
    const controllerFallback = AgentCameraFollow.createAgentCameraFollowController({
      document: docNoHtml,
      getViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
      setCameraTarget: () => {},
      resolveCardRect: () => ({ x: 100, y: 100, width: 400, height: 300 }),
    })
    controllerFallback.startFollowing({ runId: 'run-w72a-fb', label: '폴백' })
    const pillFallbackEl = doc.getElementById(AgentCameraFollow.AGENT_FOLLOW_PILL_ID)
    assert.equal(pillFallbackEl.parentNode, body, 'AgentCameraFollow must still fall back to doc.body when documentElement is null')
    controllerFallback.destroy()
  }
})
