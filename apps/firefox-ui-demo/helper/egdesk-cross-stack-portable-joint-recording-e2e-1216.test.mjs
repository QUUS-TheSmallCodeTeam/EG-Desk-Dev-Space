// 임시 이름(승인 대기): Cycle X Cross-Stack Portable / Joint / Recording E2E Stress Regression Suite
// Pure-Node cross-module adversarial E2E coverage across:
//   Stack 1: Portable Transfer (bundle -> extras -> providers -> review -> http -> service)
//   Stack 2: Joint Multi-Peer Board (server + store + presence + host-lease + miniapp-runner)
//   Stack 3: Screen Recording + Timeline + Confirmation + Settled + Real-Engine + Browser-Entry

import assert from 'node:assert/strict'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { loadEGDeskPortableDependencies, createEGDeskPortableBundle } from './egdesk-portable-bundle.mjs'
import { collectPortableExtras, EXTRA_KIND, parseExtraEntry } from './egdesk-portable-extras.mjs'
import { createPortableHttpHandler } from './egdesk-portable-http.mjs'
import { attachmentFileName, createContextAttachmentProvider, createManagedDraftProvider } from './egdesk-portable-providers.mjs'
import { createPortableReviewService } from './egdesk-portable-review.mjs'
import { createPortableService, createExportSink, ensureExportDirectory } from './egdesk-portable-service.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'

import { startJointServer } from './egdesk-joint-board-server.mjs'
import { createJointStore } from './egdesk-joint-board-store.mjs'
import { loadTeamApps } from './egdesk-joint-miniapp-runner.mjs'
import { createJointPresence } from './egdesk-joint-presence.mjs'
import { createDeviceLock, createHostLease, hostLaneKey, HOST_LEASE_CODES } from './egdesk-host-lease.mjs'

import { createScreenRecordingService, verifyRecordingFiles } from './egdesk-screen-recording.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'
import { judgeConfirmation, confirmationNote } from './egdesk-record-confirmation.mjs'
import { judgeRecordConflict, judgeContradictions, settledRecordText } from './egdesk-record-settled.mjs'
import { recordingFacts, checkRecording } from './egdesk-real-engine-recording.mjs'
import { closedEntryStep } from './egdesk-browser-entry-record.mjs'

const deps = await loadEGDeskPortableDependencies()
const T0 = new Date(2026, 11, 15, 10, 0, 0).getTime()
const sha = buf => createHash('sha256').update(buf).digest('hex')

async function mkSandbox(t, prefix) {
  const realTmp = await fsp.realpath(os.tmpdir())
  const dir = await fsp.mkdtemp(path.join(realTmp, prefix))
  await fsp.chmod(dir, 0o700)
  t.after(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

async function collect(stream) {
  const parts = []
  for await (const chunk of stream) parts.push(Buffer.from(chunk))
  return Buffer.concat(parts)
}

function rawHttpRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body)
    const req = http.request({
      host: '127.0.0.1', port, method, path: reqPath,
      headers: { ...(payload ? { 'Content-Length': payload.length } : {}), ...headers },
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function fakeRecorderProc() {
  const proc = new EventEmitter()
  proc.stdout = new PassThrough()
  proc.stderr = new PassThrough()
  proc.stdin = new PassThrough()
  proc.stdinLines = []
  proc.stdin.on('data', chunk => {
    const s = String(chunk)
    proc.stdinLines.push(s)
    if (s.includes('q') && proc.exitCode === null && proc.signalCode === null) {
      proc.exitCode = 0
      proc.emit('exit', 0, null)
    }
  })
  proc.exitCode = null
  proc.signalCode = null
  proc.kill = sig => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.signalCode = sig || 'SIGKILL'
      proc.emit('exit', null, proc.signalCode)
    }
  }
  return proc
}

// ============================================================================
// STACK 1: PORTABLE TRANSFER FULL PIPELINE CHAOS
// ============================================================================

test('S1-CX1: live portable HTTP export redacts embedded secrets across Desk/Boards/titles, blocks .env/.npmrc captures, normalizes NFD attachments & preserves short-ID child trees', async t => {
  const sandbox = await mkSandbox(t, 'egd-cx-s1-1-')
  const srcDir = path.join(sandbox, 'src')
  const dstDir = path.join(sandbox, 'dst')
  const exportDir = path.join(sandbox, 'exports')

  const deskA = openDeskStore({ dataDir: path.join(srcDir, 'desk'), ownerScope: 'cx-src', now: () => T0, utcOffsetMinutes: 0 })
  const chatA = openChatStore({ dataDir: path.join(srcDir, 'chat'), ownerScope: 'cx-src' })
  const profA = openProfileStore({ dataDir: path.join(srcDir, 'chat'), ownerHash: 'cx-src' })
  profA.seedTemplates()
  const ctxA = new ImmutableContextStore({ dataDir: path.join(srcDir, 'ctx'), allowedRoots: [srcDir] })
  const ownerKey = 'acct-cx-owner'
  const attA = createContextAttachmentProvider({ store: ctxA, ownerKey: () => ownerKey })
  const draftsA = createManagedDraftProvider({ directory: path.join(srcDir, 'drafts') })
  t.after(async () => { chatA.close(); profA.close(); await draftsA.close() })

  const SECRETS = {
    aiza: 'AIzaSyD99887766554433221100aabbccdd',
    ya29: 'ya29.a0AfH6SMB_secret_google_oauth_tok_99',
    skProj: 'sk-proj-LiveSecretKey9876543210abcdef',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1MSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    cookie: 'session_id=super_secret_cookie_val',
    koNfdSecret: 'myKoreaNfdSecret99',
    envVal: 'APP_INTERNAL_FLAG=super_env_secret_77',
    npmrcVal: 'registry=https://internal.corp.example',
  }
  const KO_NFD = '회의록'.normalize('NFD')

  deskA.saveBoard('b1', {
    expectedRevision: null,
    title: `상위 회의록 ${SECRETS.aiza}`,
    body: {
      version: 1, savedAt: T0,
      agenda: { id: 'b1', title: '상위 회의록', memberCardIds: ['c-memo', 'c-file'], contextBindings: [] },
      cards: [
        { id: 'c-memo', type: 'result', title: `카드 ${KO_NFD}`, runtimeState: { text: `키 ${SECRETS.aiza} / ${SECRETS.ya29} / ${SECRETS.skProj} / Bearer ${SECRETS.jwt} / Cookie: ${SECRETS.cookie} / ${'비밀번호'.normalize('NFD')}: ${SECRETS.koNfdSecret}` } },
        { id: 'c-file', type: 'file', runtimeState: { fileView: { draftId: 'draft-cx-0001' } } },
      ],
      memos: [{ id: 'm1', text: `메모 ${SECRETS.ya29} 🎉🚀` }],
      shapes: [],
    },
  })
  deskA.saveBoard('b2', {
    expectedRevision: null,
    title: `하위 ${KO_NFD}`,
    body: {
      version: 1, savedAt: T0,
      agenda: { id: 'b2', title: `하위 ${KO_NFD}`, parentBoardId: 'b1', memberCardIds: ['c-child-file'], contextBindings: [] },
      cards: [{ id: 'c-child-file', type: 'file', runtimeState: { fileView: { draftId: 'draft-cx-0001' } } }],
      shapes: [],
    },
  })
  deskA.saveBoard('b-arch', {
    expectedRevision: null, title: 'Archived',
    body: { version: 1, savedAt: T0, agenda: { id: 'b-arch', title: 'Archived' }, cards: [{ id: 'ca', type: 'result', runtimeState: { text: 'ARCHIVED_GHOST_999' } }], shapes: [] },
  })
  deskA.saveBoard('b-child-arch', {
    expectedRevision: null, title: 'Child Of Archived',
    body: { version: 1, savedAt: T0, agenda: { id: 'b-child-arch', title: 'Child Of Archived', parentBoardId: 'b-arch' }, cards: [], shapes: [] },
  })
  deskA.saveBoard('b-trash', {
    expectedRevision: null, title: 'Trashed',
    body: { version: 1, savedAt: T0, agenda: { id: 'b-trash', title: 'Trashed' }, cards: [{ id: 'ct', type: 'result', runtimeState: { text: 'TRASHED_GHOST_888' } }], shapes: [] },
  })
  deskA.boardAgentAskLifecycle('b-trash', 'trash', deskA.boardAgentAskLifecycle('b-trash', 'get').version)
  deskA.saveCurrent({
    parentGeneration: null, reason: 'explicit',
    state: {
      version: 1, savedAt: T0,
      desk: { activeAgendaId: 'b1' },
      cards: [{ id: 'desk-note', type: 'result', runtimeState: { text: `데스크 ${SECRETS.skProj} Cookie: ${SECRETS.cookie}` } }],
      shapes: [],
    },
  })
  deskA.close()
  const dbFile = path.join(srcDir, 'desk', (await fsp.readdir(path.join(srcDir, 'desk'))).find(f => f.startsWith('desk-') && f.endsWith('.sqlite')))
  { const raw = new DatabaseSync(dbFile); try { raw.prepare("UPDATE boards SET lifecycle='archived' WHERE board_id='b-arch'").run() } finally { raw.close() } }
  const deskA2 = openDeskStore({ dataDir: path.join(srcDir, 'desk'), ownerScope: 'cx-src', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => deskA2.close())

  const seedCap = async (label, text) => {
    const h = await ctxA.blob(ownerKey, Buffer.from(text))
    const id = randomUUID()
    await ctxA.putRecord(ownerKey, 'sources', {
      version: 1, sourceId: id, clientThreadId: 'th-1', hash: h, storedAt: T0, label,
      shape: { readable: true, format: 'text', mime: 'text/plain' },
      payloads: { source: { hash: h, byteLength: Buffer.byteLength(text) }, projection: { hash: h, byteLength: Buffer.byteLength(text) } },
    }, id)
  }
  await seedCap('.env', SECRETS.envVal)
  await seedCap('/Users/me/proj/.env.production', SECRETS.envVal)
  await seedCap('.npmrc', SECRETS.npmrcVal)
  await seedCap(`${KO_NFD}.txt`, '정상 한국어 첨부 🎉🚀')

  const rawDraft = await openEGDeskManagedDraftStore({ directory: path.join(srcDir, 'drafts'), ownerScope: 'egdesk-local' })
  await rawDraft.create({ id: 'draft-cx-0001', fileId: 'f1', rootId: 'r1', name: `${KO_NFD}.md`, head: 'h1', baseText: 'old', text: '정상 초안 🚀' })
  rawDraft.close()

  // Live ephemeral HTTP server
  let port = 0
  let handler = null
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (!(await handler(req, res, url)) && !res.writableEnded) { res.writeHead(404); res.end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  t.after(async () => { server.closeAllConnections?.(); await new Promise(r => server.close(r)) })
  handler = createPortableHttpHandler({
    desk: () => deskA2, chat: () => chatA, profiles: () => profA,
    attachments: attA, fileDrafts: draftsA, dependencies: deps, now: () => T0, home: sandbox,
    location: () => ({ directory: exportDir, folder: 'custom' }), port,
  })
  const post = (p, body, extra = {}) => rawHttpRequest({
    port, method: 'POST', path: p,
    headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', ...extra },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

  // Guard checks over live TCP: Origin: null, evil Origin, Sec-Fetch-Site, wrong Host, 405, 413
  for (const hdr of [{ Host: `127.0.0.1:${port}`, Origin: 'null' }, { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' }, { Host: `127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site' }, { Host: 'evil.example:39218' }]) {
    assert.equal((await rawHttpRequest({ port, method: 'GET', path: '/v1/portable/exports', headers: hdr })).status, 403)
  }
  assert.equal((await rawHttpRequest({ port, method: 'DELETE', path: '/v1/portable/export', headers: { Host: `127.0.0.1:${port}` } })).status, 405)
  assert.equal((await post('/v1/portable/export', JSON.stringify({ scope: 'desk', pad: 'x'.repeat(70_000) }))).status, 413)

  // Full Desk export via HTTP
  const expDesk = await post('/v1/portable/export', { scope: 'desk', include: { chats: false, profiles: true, attachments: true, fileDrafts: true } })
  assert.equal(expDesk.status, 201)
  assert.equal(expDesk.json.contents.boards, 3)
  assert.equal(expDesk.json.contents.attachments, 1)
  assert.equal(expDesk.json.omitted.attachments.length, 3)
  assert.ok(expDesk.json.omitted.attachments.every(o => o.reason === 'secret'))

  const deskBytes = await fsp.readFile(path.join(exportDir, expDesk.json.fileName))
  const parts = [expDesk.json.fileName]
  await deps.codec.read(deskBytes, async entry => {
    const b = await collect(entry.bytes())
    parts.push(b.toString('utf8'))
    try { const j = JSON.parse(b.toString('utf8')); if (typeof j?.data === 'string') parts.push(Buffer.from(j.data, 'base64').toString('utf8')) } catch {}
  })
  const joined = parts.join('\n')
  for (const [k, v] of Object.entries(SECRETS)) {
    assert.equal(joined.includes(v), false, `secret ${k} leaked into Desk export`)
  }
  assert.equal(joined.includes('ARCHIVED_GHOST_999'), false)
  assert.equal(joined.includes('TRASHED_GHOST_888'), false)

  // Standalone child board export + import onto fresh destination B
  const expChild = await post('/v1/portable/export', { scope: 'board', boardId: 'b2', include: { fileDrafts: true } })
  assert.equal(expChild.status, 201)
  const childBytes = await fsp.readFile(path.join(exportDir, expChild.json.fileName))

  const deskB = openDeskStore({ dataDir: path.join(dstDir, 'desk'), ownerScope: 'cx-dst', now: () => T0, utcOffsetMinutes: 0 })
  const profB = openProfileStore({ dataDir: path.join(dstDir, 'prof'), ownerHash: 'cx-dst' })
  const ctxB = new ImmutableContextStore({ dataDir: path.join(dstDir, 'ctx'), allowedRoots: [dstDir] })
  const attB = createContextAttachmentProvider({ store: ctxB, ownerKey: () => ownerKey })
  const draftsB = createManagedDraftProvider({ directory: path.join(dstDir, 'drafts') })
  t.after(async () => { deskB.close(); profB.close(); await draftsB.close() })

  const svcB = createPortableService({ desk: deskB, profiles: profB, attachments: attB, fileDrafts: draftsB, dependencies: deps, now: () => T0, home: sandbox, location: () => ({ directory: exportDir, folder: 'custom' }) })
  const impChild = await svcB.importBundle({ bundle: childBytes.toString('base64'), mode: 'asNew' })
  assert.equal(impChild.verified, true)
  assert.equal(impChild.boards.length, 1)

  // Import full Desk bundle onto destination B (contains b-child-arch whose archived parent was excluded)
  const impDesk1 = await svcB.importBundle({ bundle: deskBytes.toString('base64'), mode: 'asNew' })
  assert.equal(impDesk1.verified, true)
  assert.equal(impDesk1.boards.length, 3)

  // Re-import full Desk bundle onto destination B (short ID 'b1' collides -> remapped, 'b2' must still point to remapped 'b1'!)
  const impDesk2 = await svcB.importBundle({ bundle: deskBytes.toString('base64'), mode: 'asNew' })
  assert.equal(impDesk2.verified, true)
  const remappedB1 = impDesk2.boards.find(b => b.sourceBoardId === 'b1')
  const remappedB2 = impDesk2.boards.find(b => b.sourceBoardId === 'b2')
  assert.notEqual(remappedB1.boardId, 'b1')
  assert.equal(deskB.boardParent(remappedB2.boardId), remappedB1.boardId, 'short-ID parent-child tree link preserved on re-import')

  // Direct attachmentFileName + collectPortableExtras NFD check
  assert.equal(attachmentFileName('.env', 'text/plain', new Set()), '.env')
  const { entries: nfdEntries } = await collectPortableExtras({
    attachments: { exportList: async () => [{ name: `${KO_NFD}.txt`, mime: 'text/plain', bytes: Buffer.from('안녕 🚀') }] },
    include: { attachments: true, fileDrafts: false }, scope: 'desk', boardIds: new Set(),
  })
  assert.equal(nfdEntries.length, 1)
  assert.equal(nfdEntries[0].payload.name, '회의록.txt')
  assert.throws(() => parseExtraEntry({ kind: EXTRA_KIND.fileDraft, v: 2, name: 'a.txt', sourceId: null, bytes: 1, sha256: sha(Buffer.from('a')), text: 'a' }, r => { throw Object.assign(new Error(r), { code: 'PORTABLE_FILE_DAMAGED' }) }), { code: 'PORTABLE_FILE_DAMAGED' })
})

test('S1-CX2: portable symlink ancestors, oversized passphrase DoS, invalid UTF-8 manifest, __proto__ stripping, and atomic BOARD_PARENT_CYCLE rejection', async t => {
  const sandbox = await mkSandbox(t, 'egd-cx-s1-2-')
  const outside = path.join(sandbox, 'outside')
  await fsp.mkdir(outside, { recursive: true, mode: 0o700 })
  const symDir = path.join(sandbox, 'symDir')
  await fsp.symlink(outside, symDir)

  // Symlink & symlink-ancestor refusal (ensureExportDirectory, createExportSink, review service)
  for (const bad of [symDir, `${symDir}/`, `${symDir}/.`, path.join(symDir, 'nested-new')]) {
    await assert.rejects(ensureExportDirectory(bad), { code: 'PORTABLE_EXPORT_FOLDER_UNSAFE' })
  }
  assert.equal(fs.existsSync(path.join(outside, 'nested-new')), false)
  await fsp.mkdir(path.join(outside, 'existing-sub'), { recursive: true, mode: 0o700 })
  await assert.rejects(createExportSink(path.join(symDir, 'existing-sub'), 'x.egdesk'), { code: 'PORTABLE_EXPORT_FOLDER_UNSAFE' })
  const reviewSvc = createPortableReviewService({ dependencies: deps, home: sandbox, location: () => ({ directory: path.join(symDir, 'existing-sub'), folder: 'custom' }) })
  await assert.rejects(reviewSvc.exportReview({ review: { kind: 'request', recipient: 'A', question: 'Q', excerpt: 'E', expectedReply: 'R' } }), { code: 'PORTABLE_EXPORT_FOLDER_UNSAFE' })

  // Oversized passphrase rejected before Argon2id KDF
  const desk = openDeskStore({ dataDir: path.join(sandbox, 'desk'), ownerScope: 'cx-s1-2', now: () => T0, utcOffsetMinutes: 0 })
  t.after(() => desk.close())
  desk.saveBoard('keep-b1', { expectedRevision: null, title: 'Keep', body: { version: 1, agenda: { id: 'keep-b1', title: 'Keep' }, cards: [], shapes: [] } })
  const exportDir = path.join(sandbox, 'exports')
  const svc = createPortableService({ desk, dependencies: deps, now: () => T0, home: sandbox, location: () => ({ directory: exportDir, folder: 'custom' }) })
  const enc = await svc.exportBundle({ scope: 'board', boardId: 'keep-b1', passphrase: 'StrongPassword2026!' })
  await assert.rejects(svc.inspectBundle({ fileRef: enc.fileRef, passphrase: 'p'.repeat(20_000) }), { code: 'PORTABLE_HTTP_INPUT' })

  // Invalid UTF-8 bytes in manifest.json rejected by parseCanonicalJson
  const rawTitle = Buffer.concat([Buffer.from('T'), Buffer.from([0xff, 0xfe])])
  const objBytes = Buffer.from(JSON.stringify({ kind: 'egdesk.portable.root', v: 1 }))
  const objHash = sha(objBytes), emptyHash = sha(Buffer.alloc(0))
  const cPrefix = `{"format":"egdesk","version":{"major":1,"minor":0},"roots":["board"],"nodes":[{"id":"board","type":"board","scopeRootId":"board","title":"`
  const cSuffix = `","summary":"","rootAlias":null,"refs":[],"objects":[{"sha256":"${objHash}","role":"body"}]}],"objects":[{"sha256":"${objHash}","size":${objBytes.length}}],"eventsSha256":"${emptyHash}","transcriptSha256":"${emptyHash}","excludedCount":0}`
  const badContent = Buffer.concat([Buffer.from(cPrefix), rawTitle, Buffer.from(cSuffix)])
  const badHash = sha(Buffer.from(JSON.stringify(JSON.parse(badContent.toString('utf8')))))
  const badManifest = Buffer.concat([badContent.subarray(0, badContent.length - 1), Buffer.from(`,"contentSha256":"${badHash}"}`)])
  const badZip = await collect(deps.codec.encode([
    { name: 'manifest.json', size: badManifest.length, open: () => Readable.from([badManifest]) },
    { name: 'events.jsonl', size: 0, open: () => Readable.from([Buffer.alloc(0)]) },
    { name: 'transcript.md', size: 0, open: () => Readable.from([Buffer.alloc(0)]) },
    { name: `objects/${objHash}`, size: objBytes.length, open: () => Readable.from([objBytes]) },
  ]))
  const pb = createEGDeskPortableBundle({
    codec: deps.codec, envelope: deps.envelope,
    objectProvider: { openExportSnapshot: async () => null },
    importStore: {
      beginStage: async () => ({ encryptedStaging: true, putObject: async ({ stream }) => { for await (const _ of stream) {} }, commitCopy: async () => ({}), abort: async () => {} }),
      reopenRepresentative: async () => true,
    },
  })
  await assert.rejects(pb.inspectImport({ source: badZip }), { code: 'INVALID_JSON' })

  // Crafted bundle with __proto__ own key strips __proto__ cleanly; crafted BOARD_PARENT_CYCLE writes 0 drafts!
  const makeCrafted = async (rootPayload, childSpecs) => {
    const objects = new Map(), nodes = new Map()
    const put = rawJson => { const b = Buffer.from(rawJson); const h = sha(b); objects.set(h, b); return h }
    const refs = []
    for (const [id, type, title, rawJson] of childSpecs) {
      nodes.set(id, { id, type, scopeRootId: 'desk', title, refs: [], objects: [{ sha256: put(rawJson), role: 'body' }] })
      refs.push(id)
    }
    nodes.set('desk', { id: 'desk', type: 'board', scopeRootId: 'desk', title: 'Desk', refs, objects: [{ sha256: put(rootPayload), role: 'body' }] })
    const bdl = createEGDeskPortableBundle({
      codec: deps.codec, envelope: deps.envelope,
      objectProvider: { async openExportSnapshot() { return { getNode: async id => nodes.get(id) ?? null, listEvents: async () => [], getObjectMeta: async h => objects.has(h) ? { size: objects.get(h).length, portableApproved: true, scopeRootId: 'desk' } : null, openObject: async h => Readable.from([objects.get(h)]), close: async () => {} } } },
      importStore: { beginStage: async () => null, reopenRepresentative: async () => false },
    })
    const plan = await bdl.planExport({ rootIds: ['desk'] })
    const pt = new PassThrough(), chunks = []
    pt.on('data', c => chunks.push(c))
    await bdl.exportPlan({ planId: plan.planId, sink: { atomicPublish: true, stagingProtection: 'encrypted', writable: pt, publish: async () => ({}), abort: async () => {} } })
    return Buffer.concat(chunks).toString('base64')
  }

  const draftText = 'must never be orphaned'
  const draftHash = sha(Buffer.from(draftText))
  const cycleBundle = await makeCrafted(
    JSON.stringify({
      kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0,
      include: { chats: false, profiles: false, attachments: false, fileDrafts: true },
      extras: { attachments: null, fileDrafts: { included: [{ name: 'a.txt', bytes: Buffer.byteLength(draftText), sha256: draftHash }], omitted: [] } },
      desk: { state: null },
    }),
    [
      ['board-1', 'board', 'C1', '{"kind":"egdesk.portable.board","v":1,"boardId":"cyc-1","title":"C1","body":{"agenda":{"id":"cyc-1","title":"C1","parentBoardId":"cyc-2"},"cards":[],"shapes":[]}}'],
      ['board-2', 'board', 'C2', '{"kind":"egdesk.portable.board","v":1,"boardId":"cyc-2","title":"C2","body":{"agenda":{"id":"cyc-2","title":"C2","parentBoardId":"cyc-1"},"cards":[],"shapes":[]}}'],
      ['fileDraft-1', 'artifact', 'a.txt', JSON.stringify({ kind: EXTRA_KIND.fileDraft, v: 1, name: 'a.txt', sourceId: null, bytes: Buffer.byteLength(draftText), sha256: draftHash, text: draftText })],
    ],
  )
  const writtenDrafts = []
  const svcWithDrafts = createPortableService({
    desk, fileDrafts: { importDraft: async d => { writtenDrafts.push(d); return { draftId: 'd-1' } } },
    dependencies: deps, now: () => T0, home: sandbox, location: () => ({ directory: exportDir, folder: 'custom' }),
  })
  await assert.rejects(svcWithDrafts.importBundle({ bundle: cycleBundle, mode: 'asNew' }), { code: 'BOARD_PARENT_CYCLE' })
  assert.equal(writtenDrafts.length, 0, 'no drafts written before BOARD_PARENT_CYCLE rejection')
  assert.deepEqual([...desk.boardIds()], ['keep-b1'])

  // __proto__ own property stripped cleanly during import
  const protoBundle = await makeCrafted(
    JSON.stringify({ kind: 'egdesk.portable.root', v: 1, scope: 'desk', exportedAt: T0, include: { chats: false, profiles: false }, desk: { state: null } }),
    [['board-1', 'board', 'Proto', '{"kind":"egdesk.portable.board","v":1,"boardId":"b-proto-1","title":"Proto","body":{"__proto__":{"cxPolluted":true},"agenda":{"id":"b-proto-1","title":"Proto"},"cards":[],"shapes":[]}}']],
  )
  await svc.importBundle({ bundle: protoBundle, mode: 'asNew' })
  assert.equal(({}).cxPolluted, undefined)
  assert.equal(Object.hasOwn(desk.board('b-proto-1').head.body, '__proto__'), false)
})

// ============================================================================
// STACK 2: JOINT MULTI-PEER BOARD + PRESENCE + HOST-LEASE + MINIAPP RUNNER
// ============================================================================

test('S2-CX3: joint multi-peer live server enforces exact loopback port, rejects U+2028/lone surrogates, aborts revoked in-flight appStep, and closes presence focusCard & rejoin claim quota bugs', async t => {
  const sandbox = await mkSandbox(t, 'egd-cx-s2-1-')
  const appSecret = randomBytes(32)
  let stepGate = null
  const appServer = http.createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', async () => {
      const sig = req.headers['x-egdesk-signature']
      const mac = (...parts) => createHmac('sha256', appSecret).update(parts.join('\n')).digest('hex')
      if (req.method === 'GET' && req.url === '/v1/catalog') {
        const out = JSON.stringify({ catalog: ['shipment', 'inspection'] })
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(out), 'x-egdesk-signature': mac('egdesk-response-v1', sig, out) })
        return res.end(out)
      }
      if (req.method === 'POST' && req.url === '/v1/step') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (stepGate) await stepGate.promise
        const out = JSON.stringify({ type: body.type, state: body.to })
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(out), 'x-egdesk-signature': mac('egdesk-response-v1', sig, out) })
        return res.end(out)
      }
      res.writeHead(404); res.end()
    })
  })
  await new Promise(resolve => appServer.listen(0, '127.0.0.1', resolve))
  t.after(async () => { appServer.closeAllConnections?.(); await new Promise(r => appServer.close(r)) })

  const descDir = path.join(sandbox, 'desc')
  await fsp.mkdir(descDir, { mode: 0o700 })
  const descFile = path.join(descDir, 'runner.json')
  await fsp.writeFile(descFile, JSON.stringify({ origin: `http://127.0.0.1:${appServer.address().port}`, secret: appSecret.toString('hex') }), { mode: 0o600 })
  const teamApps = loadTeamApps(descFile)
  await teamApps.verify()

  // Symlinked ancestor directory rejected by loadTeamApps
  const realAnc = path.join(sandbox, 'real-anc')
  const realSub = path.join(realAnc, 'sub')
  await fsp.mkdir(realSub, { recursive: true, mode: 0o700 })
  await fsp.chmod(realAnc, 0o700)
  await fsp.writeFile(path.join(realSub, 'runner.json'), JSON.stringify({ origin: `http://127.0.0.1:${appServer.address().port}`, secret: appSecret.toString('hex') }), { mode: 0o600 })
  const symAnc = path.join(sandbox, 'sym-anc')
  await fsp.symlink(realAnc, symAnc)
  assert.throws(() => loadTeamApps(path.join(symAnc, 'sub', 'runner.json')), /owner-only/)

  const store = createJointStore(path.join(sandbox, 'joint.sqlite'), { teamApps })
  t.after(() => store.close())
  const aliceKey = store.issueAccount('alice', '앨리스')
  const bobKey = store.issueAccount('bob', '밥')
  const carolKey = store.issueAccount('carol', '캐롤')

  const server = await startJointServer(store, 0, { presence: true })
  t.after(async () => { server.closeAllConnections?.(); await new Promise(r => server.close(r)) })
  const port = server.address().port
  const jReq = (key, method, p, body = null, extra = {}) => rawHttpRequest({
    port, method, path: p,
    headers: { Host: `127.0.0.1:${port}`, ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(body !== null ? { 'Content-Type': 'application/json' } : {}), ...extra },
    body: body === null ? null : (typeof body === 'string' ? body : JSON.stringify(body)),
  })

  // Wrong loopback port in Host header -> 403
  assert.equal((await rawHttpRequest({ port, method: 'GET', path: '/v1/joint/view', headers: { Host: `127.0.0.1:${port === 47631 ? 47632 : 47631}`, Authorization: `Bearer ${aliceKey}` } })).status, 403)

  // Setup board with alice, bob (founders), carol (member)
  const form = (await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'propose', to: 'bob', title: '공유 보드', request: randomUUID() })).json.sent[0]
  const boardId = (await jReq(bobKey, 'POST', '/v1/joint/action', { action: 'accept', invite: form.id, request: randomUUID() })).json.boards[0].id
  await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'inviteBoard', board: boardId, to: 'carol', request: randomUUID() })
  await jReq(carolKey, 'POST', '/v1/joint/action', { action: 'accept', invite: (await jReq(carolKey, 'GET', '/v1/joint/view')).json.invites[0].id, request: randomUUID() })

  // U+2028 in title & lone surrogate in body rejected (400)
  assert.equal((await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'addCard', board: boardId, title: 'a\u2028b', body: 'ok', kind: 'note', request: randomUUID() })).status, 400)
  assert.equal((await jReq(aliceKey, 'POST', '/v1/joint/action', `{"action":"addCard","board":"${boardId}","title":"ok","body":"bad\\ud800text","kind":"note","request":"${randomUUID()}"}`)).status, 400)

  // Add task card + app card; share with bob and carol; grant carol appEdit
  await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'addCard', board: boardId, title: '카드A', body: '본문', kind: 'task', request: randomUUID() })
  await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'addApp', board: boardId, type: 'shipment', ref: 'SH-701', request: randomUUID() })
  const aView = (await jReq(aliceKey, 'GET', '/v1/joint/view')).json
  const cardId = aView.boards[0].cards.find(c => c.title === '카드A').id
  const appCardId = aView.boards[0].cards.find(c => c.app?.type === 'shipment').id
  await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'share', card: cardId, version: 1, to: 'bob', scope: 'board', request: randomUUID() })
  const shCarol = await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'share', card: appCardId, version: 1, to: 'carol', scope: 'board', request: randomUUID() })
  const carolAppGrant = shCarol.json.boards[0].cards.find(c => c.id === appCardId).grants.find(g => g.person === 'carol').id
  await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'appPermission', card: appCardId, grant: carolAppGrant, version: 1, allow: true, request: randomUUID() })

  // Mid-flight exclusion aborts carol's in-flight appStep & prevents commit
  const cApp = (await jReq(carolKey, 'GET', '/v1/joint/view')).json.boards[0].cards.find(c => c.id === appCardId)
  let releaseStep
  stepGate = { promise: new Promise(r => { releaseStep = r }) }
  const inFlight = jReq(carolKey, 'POST', '/v1/joint/action', {
    action: 'appStep', card: appCardId, access: cApp.access, editStamp: cApp.app.editStamp,
    version: cApp.version, appRev: cApp.app.rev, to: 'picked', request: randomUUID(),
  })
  await new Promise(r => setTimeout(r, 25))
  assert.equal((await jReq(aliceKey, 'POST', '/v1/joint/action', { action: 'exclude', board: boardId, to: 'carol', request: randomUUID() })).status, 200)
  releaseStep()
  stepGate = null
  assert.equal((await inFlight).status, 409)
  assert.equal((await jReq(aliceKey, 'GET', '/v1/joint/view')).json.boards[0].cards.find(c => c.id === appCardId).app.state, 'ready')

  // Presence: revoked card grant drops focusCard immediately & rejoined member clears stale-epoch claim quota
  let tNow = 500_000
  const pres = createJointPresence({ access: store.presenceAccess, now: () => tNow })
  pres.exchange('bob', { board: boardId, share: 'region', inputAgeMs: 0, viewport: { x: 0, y: 0, width: 400, height: 300 }, focusCard: cardId })
  const bobGrant = store.view('alice').boards[0].cards.find(c => c.id === cardId).grants.find(g => g.person === 'bob').id
  store.mutate('alice', { action: 'revoke', card: cardId, grant: bobGrant, request: randomUUID() })
  assert.equal(pres.exchange('alice', { board: boardId, share: 'active', inputAgeMs: 0 }).members[0].focusCard, null)

  // Re-invite carol, max out 16 claims in epoch 2, exclude, rejoin in epoch 3, verify new claim succeeds
  store.mutate('alice', { action: 'inviteBoard', board: boardId, to: 'carol', request: randomUUID() })
  store.mutate('carol', { action: 'accept', invite: store.view('carol').invites[0].id, request: randomUUID() })
  for (let b = 0; b < 4; b++) {
    tNow += 2000
    pres.exchange('carol', { board: boardId, share: 'active', inputAgeMs: 0, claim: Array.from({ length: 4 }, (_, i) => sha(Buffer.from(`q-${b}-${i}`))) })
  }
  store.mutate('alice', { action: 'exclude', board: boardId, to: 'carol', request: randomUUID() })
  store.mutate('alice', { action: 'inviteBoard', board: boardId, to: 'carol', request: randomUUID() })
  store.mutate('carol', { action: 'accept', invite: store.view('carol').invites[0].id, request: randomUUID() })
  tNow += 2000
  const freshTag = sha(Buffer.from('fresh-epoch-3'))
  pres.exchange('carol', { board: boardId, share: 'active', inputAgeMs: 0, claim: [freshTag] })
  tNow += 2000
  assert.equal(pres.exchange('alice', { board: boardId, share: 'active', inputAgeMs: 0, resolve: [freshTag] }).resolved.length, 1)
})

test('S2-CX4: host lease normalizes Korean NFD/NFC app lanes, re-checks device lock during hold window, and blocks symlinked lock parent dirs', async t => {
  const sandbox = await mkSandbox(t, 'egd-cx-s2-2-')
  const lease = createHostLease({ now: () => 1000 })
  lease.setInputMonitor(true)
  await lease.stopApp({ app: '메모' })
  assert.equal(hostLaneKey({ app: '메모'.normalize('NFD') }), hostLaneKey({ app: '메모'.normalize('NFC') }))
  assert.throws(() => lease.begin('click', { target: { app: '메모'.normalize('NFD') } }), { code: HOST_LEASE_CODES.STOPPED })

  // Hold-window device lock takeover must fail closed at begin()
  const lockPath = path.join(sandbox, 'device.lock')
  let clock = 10_000
  const lockA = createDeviceLock({ lockPath, now: () => clock, pid: 1001, isAlive: () => true, staleMs: 5000 })
  const lockB = createDeviceLock({ lockPath, now: () => clock, pid: 1002, isAlive: () => true, staleMs: 5000 })
  const leaseA = createHostLease({ now: () => clock, holdSeconds: 15, lock: lockA })
  leaseA.setInputMonitor(true)
  const tok = leaseA.begin('click', { target: { app: 'Notes' } })
  leaseA.end(tok)
  clock += 6000
  assert.equal(lockB.acquire(), true)
  assert.throws(() => leaseA.begin('click', { target: { app: 'Notes' } }), { code: HOST_LEASE_CODES.DEVICE_BUSY })

  // Symlinked parent directory for device lock refused
  const outside = path.join(sandbox, 'outside')
  await fsp.mkdir(outside, { recursive: true, mode: 0o700 })
  const symDir = path.join(sandbox, 'symLockDir')
  await fsp.symlink(outside, symDir)
  const symLock = createDeviceLock({ lockPath: path.join(symDir, 'host.lock'), now: () => clock, pid: 1003 })
  assert.equal(symLock.acquire(), false)
  assert.equal(fs.existsSync(path.join(outside, 'host.lock')), false)
})

// ============================================================================
// STACK 3: RECORDING + TIMELINE + CONFIRMATION + SETTLED + REAL-ENGINE
// ============================================================================

test('S3-CX5: screen recording closing()/stop() during starting cancel waiters with 0 timer leaks, mask fails closed, secret labels redact, and corrupt/symlink paths refuse', async t => {
  const sandbox = await mkSandbox(t, 'egd-cx-s3-1-')

  // 1) closing() while awaiting 'located' cancels waiter, prevents post-closing spawn, leaks 0 timers
  let spawned = 0, locateId = null, timers = 0
  const handles = new Set()
  const sT = (fn, ms) => { timers++; const h = setTimeout(() => { handles.delete(h); timers--; fn() }, ms); handles.add(h); return h }
  const cT = h => { if (handles.delete(h)) { timers--; clearTimeout(h) } }
  const svc1 = createScreenRecordingService({
    enabled: () => true, broadcast: ev => { if (ev?.command === 'locate') locateId = ev.id },
    dataDir: path.join(sandbox, 'r1'), exists: async () => true,
    spawn: () => { spawned++; return fakeRecorderProc() }, verify: async () => ({ by: 'bridge', ok: true }),
    startAckMs: 4000, setTimer: sT, clearTimer: cT,
  })
  const pStart1 = svc1.start({ label: 'before-close' })
  await new Promise(r => setImmediate(r))
  await svc1.closing({ capMs: 200 })
  await svc1.report({ id: locateId, state: 'located', pid: 44444 })
  await pStart1
  assert.equal(spawned, 0)
  assert.equal(timers, 0)

  // 2) window-source stop() while awaiting 'started' cancels started waiter with 0 timer leaks
  let winId = null
  const svc2 = createScreenRecordingService({
    enabled: () => true, broadcast: ev => { if (ev?.command === 'start') winId = ev.id },
    dataDir: path.join(sandbox, 'r2'), verify: async () => ({ by: 'bridge', ok: true }),
    startAckMs: 4000, stopAckMs: 500, setTimer: sT, clearTimer: cT,
  })
  const pStart2 = svc2.start({ source: 'window', label: 'win-race' })
  await new Promise(r => setImmediate(r))
  const pStop2 = svc2.stop()
  await new Promise(r => setImmediate(r))
  await svc2.report({ id: winId, state: 'stopped', info: { state: 'finished' } })
  await Promise.all([pStart2, pStop2])
  assert.equal(timers, 0)

  // 3) privacy mask fails closed on non-array boxes + secret label redacted in sidecar + timeline wired end-to-end
  let proc = null, recId = null, onSpawn = null
  const spawnReady = new Promise(r => { onSpawn = r })
  const tl = createRecordingTimelineService({ env: { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }, reorderWindowMs: 0 })
  const svc3 = createScreenRecordingService({
    enabled: () => true, broadcast: ev => { if (ev?.command === 'locate') recId = ev.id },
    emitSessionEvent: ev => { void tl.onRecordingEvent(ev) },
    dataDir: path.join(sandbox, 'r3'), exists: async () => true,
    spawn: () => { proc = fakeRecorderProc(); onSpawn(); return proc },
    verify: async () => ({ by: 'bridge', ok: true }),
  })
  const pStart3 = svc3.start({ label: '회의 AIzaSyD99887766554433221100aabbccdd sk-proj-SECRETKEY123456' })
  await new Promise(r => setImmediate(r))
  await svc3.report({ id: recId, state: 'located', pid: 55555, initialMask: { boxes: [{ x: 10, y: 10, width: 200, height: 100 }] } })
  await spawnReady
  proc.stdout.write(JSON.stringify({ event: 'started', display: { width: 1200, height: 800 }, windowIds: [1] }) + '\n')
  await pStart3

  const beforeLines = proc.stdinLines.length
  assert.equal(await svc3.report({ id: recId, state: 'mask', boxes: 'corrupt-non-array' }), false)
  assert.equal(proc.stdinLines.length, beforeLines)

  // Feed timeline secrets (ya29, Cookie, Korean NFD 비밀번호, AIza in cardId) + oversized ingest -> 413
  const YA29 = 'ya29.abc123456789012345'
  const KO_NFD_SEC = `${'비밀번호'.normalize('NFD')}: koNfdTlSecret88`
  tl.onChatEvent({ type: 'chat.event', event: 'tool.failed', ts: Date.now(), details: { cardId: `card-${YA29}`, tool: 'fetch', error: `err ${YA29} ${KO_NFD_SEC} Cookie: sid=tlCookie99` } })
  tl.onFileOperation({ operation: 'readFile', name: `노트 ${KO_NFD_SEC}`, cardId: 'card-AIzaSyD99887766554433221100aabbccdd' })
  const bigReq = Readable.from([Buffer.from(JSON.stringify({ id: recId, events: [{ source: 'browser', kind: 'x', data: { s: 'a'.repeat(300_000) } }] }))])
  bigReq.method = 'POST'; bigReq.url = '/v1/recording/timeline/events'; bigReq.headers = { host: '127.0.0.1:39218', 'content-type': 'application/json' }; bigReq.socket = { remoteAddress: '127.0.0.1' }
  const bigRes = { status: null, destroyed: false, writableEnded: false, headersSent: false, setHeader() {}, writeHead(c) { this.status = c; this.headersSent = true }, end() { this.writableEnded = true } }
  await tl.handleHttp(bigReq, bigRes, new URL('http://127.0.0.1:39218/v1/recording/timeline/events'))
  assert.equal(bigRes.status, 413)

  await svc3.stop()
  await tl.closing()

  const sidecar = await fsp.readFile(path.join(sandbox, 'r3', 'recordings', `${recId}.json`), 'utf8')
  assert.equal(sidecar.includes('AIzaSyD99887766554433221100aabbccdd'), false)
  assert.equal(sidecar.includes('sk-proj-SECRETKEY123456'), false)
  const jsonl = await fsp.readFile(path.join(sandbox, 'r3', 'recordings', `${recId}.timeline.jsonl`), 'utf8')
  for (const secret of [YA29, 'koNfdTlSecret88', 'tlCookie99', 'AIzaSyD99887766554433221100aabbccdd']) {
    assert.equal(jsonl.includes(secret), false, `timeline leaked ${secret}`)
  }

  // 4) Corrupted sidecar segments + symlink ancestor dirs refused for recording & timeline
  const badDir = path.join(sandbox, 'corrupt')
  await fsp.mkdir(badDir, { recursive: true })
  await fsp.writeFile(path.join(badDir, 'rec-bad.webm'), Buffer.from('abc'))
  await fsp.writeFile(path.join(badDir, 'rec-bad.json'), JSON.stringify({ file: 'rec-bad.webm', totalBytes: 3, segments: [null] }))
  assert.equal((await verifyRecordingFiles({ dir: badDir, id: 'rec-bad', ffprobe: '/nonexistent' })).ok, false)

  const outside = path.join(sandbox, 'out-sym')
  await fsp.mkdir(outside, { recursive: true, mode: 0o700 })
  const symDir = path.join(sandbox, 'sym-rec')
  await fsp.symlink(outside, symDir)
  let symId = null
  const svcSym = createScreenRecordingService({
    enabled: () => true, broadcast: ev => { if (ev?.command === 'locate') symId = ev.id },
    dataDir: symDir, exists: async () => true, spawn: () => fakeRecorderProc(), verify: async () => ({ by: 'bridge', ok: true }),
  })
  const pSym = svcSym.start({ label: 'sym' })
  await new Promise(r => setImmediate(r))
  await svcSym.report({ id: symId, state: 'located', pid: 55555 })
  assert.equal((await pSym).code, 500)
  assert.equal(fs.existsSync(path.join(outside, 'recordings')), false)

  const tlSym = createRecordingTimelineService({ env: { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' }, reorderWindowMs: 0 })
  assert.equal((await tlSym.onRecordingEvent({ type: 'recording', state: 'started', id: 'rec-20261215100000-aabbcc', startedAtMs: T0, dir: path.join(symDir, 'nested') })).ok, false)
  assert.equal(fs.existsSync(path.join(outside, 'nested')), false)
  await tlSym.closing()
})

test('S3-CX6: confirmation/settled/real-engine/browser-entry fail closed on aborted signals, null responses, bad pairs, invalid actions, surrogates, secrets & prototype keys', async () => {
  const ac = new AbortController()
  ac.abort()
  let abortedCalls = 0
  const abortClient = { decide: async () => { abortedCalls++; return { answers: {} } } }

  assert.equal((await judgeRecordConflict({ message: '완료', page: { title: 'T', body: 'B' }, client: abortClient, signal: ac.signal })).status, 'fallback')
  assert.equal((await judgeContradictions({ pairs: [{ a: { id: 'a', title: 'A', body: 'B1' }, b: { id: 'b', title: 'B', body: 'B2' } }], client: abortClient, signal: ac.signal })).status, 'fallback')
  assert.equal(abortedCalls, 0)

  assert.equal((await judgeRecordConflict({ message: '완료', page: { title: 'T', body: 'B' }, client: { decide: async () => null } })).status, 'fallback')
  assert.equal((await judgeContradictions({ pairs: [{ a: { id: 'a', title: 'A', body: 'B1' }, b: { id: 'b', title: 'B', body: 'B2' } }], client: { decide: async () => null } })).status, 'fallback')
  assert.equal((await judgeContradictions({ pairs: [null, { a: null, b: {} }], client: { decide: async () => ({ answers: {} }) } })).status, 'none')
  assert.equal(settledRecordText({ confirmations: [{ title: '배포 계획', action: 'keep', status: 'done' }] }), null)

  // Secret redaction & surrogate-safe slicing in judgeConfirmation / confirmationNote / judgeRecordConflict
  let seenConfirm = null
  await judgeConfirmation({
    message: `${'a'.repeat(3999)}🚀 AIzaSyD99887766554433221100aabbccdd`,
    previousAnswer: `${'b'.repeat(1499)}🚀 sk-proj-SECRETKEY123456`,
    records: [{ title: '일정 ya29.abc123456789012345', status: 'done' }],
    client: { decide: async req => { seenConfirm = req; return { answers: {} } } },
  })
  assert.ok(seenConfirm.input.every(m => m.content.isWellFormed()))
  const dump = JSON.stringify(seenConfirm) + '\n' + confirmationNote([{ title: '일정 ya29.abc123456789012345', status: 'done' }])
  assert.equal(dump.includes('AIzaSyD99887766554433221100aabbccdd'), false)
  assert.equal(dump.includes('sk-proj-SECRETKEY123456'), false)
  assert.equal(dump.includes('ya29.abc123456789012345'), false)

  // recordingFacts(null), checkRecording prototype key guard, closedEntryStep(event, null)
  assert.deepEqual(recordingFacts(null, { seededIds: ['p1'] }), { seeded: {}, written: [] })
  const protoCheck = checkRecording({ page: 'toString', reading: 'none' }, { seeded: {}, written: [] })
  assert.deepEqual([protoCheck[0].check, protoCheck[0].ok], ['recording.page', false])
  assert.equal(closedEntryStep({ op: 'open', by: 'decision', ok: true }, null), null)
})
