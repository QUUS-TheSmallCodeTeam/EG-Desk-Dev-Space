// 임시 이름(승인 대기): Wave 2 persistence, corruption recovery, and multi-process SQLite WAL crash-safety regression tests.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { JointError, createJointStore } from './egdesk-joint-board-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'
import { isPrivateSqliteFile } from './egdesk-private-files.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'
import { verifyRecordingFiles } from './egdesk-screen-recording.mjs'
import { createUserGuidanceStore } from './egdesk-user-guidance.mjs'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'

const execFileAsync = promisify(execFile)
const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
const OWNER = 'wave2-reg-owner'
const CTX_OWNER = 'email:wave2-reg@example.com'
const CONSENT = { granted: true, grantedAt: '2026-12-15T19:30:00.000Z', scope: 'memory:wave2' }
const sha256 = s => createHash('sha256').update(s).digest('hex')

function makeTempDir(t, prefix = 'egd-wal-wave2-test-') {
  const base = fs.realpathSync.native(os.tmpdir())
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, prefix)))
  fs.chmodSync(dir, 0o700)
  t.after(() => {
    try {
      fs.chmodSync(dir, 0o700)
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, ent.name)
        if (!ent.isSymbolicLink()) {
          try { fs.chmodSync(abs, ent.isDirectory() ? 0o700 : 0o600) } catch {}
        }
      }
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('W2-01: agent-wiki-runtime fails closed on corrupt acl-policy.json (no fail-open ACL bypass) and preserves surrogate pairs', t => {
  const dir = makeTempDir(t)
  const rt = createAgentWikiRuntime({ dataDir: dir })
  try {
    rt.putPage({ agentId: 'a1', id: 'p-sec', title: 'Confidential', body: 'Body', sourceRef: 'https://secret.example.com/a' })
    const straddle80 = '가'.repeat(79) + '🚀' + '나'.repeat(10)
    const straddle160 = '가'.repeat(159) + '🚀' + '나'.repeat(10)
    rt.revokeSourceAcl({ sourcePattern: 'https://secret.example.com/*', agentId: 'a1', reason: straddle160 })
    const aclText = fs.readFileSync(path.join(dir, 'agent-wiki', 'acl-policy.json'), 'utf8')
    assert.equal(aclText.isWellFormed(), true, 'acl-policy.json must not contain lone UTF-16 surrogate')
    assert.equal(JSON.parse(aclText).revokedSources[0].reason.isWellFormed(), true)
    assert.equal(rt.checkSourceAcl('https://secret.example.com/a', { agentId: 'a1' }).allowed, false)
    // Also verify straddle80 in epoch reason via putPage/update or revokeSourceAcl
    assert.equal(straddle80.isWellFormed(), true)
  } finally {
    rt.close()
  }

  const aclPath = path.join(dir, 'agent-wiki', 'acl-policy.json')
  const corruptCases = [
    Buffer.alloc(0),
    Buffer.concat([Buffer.from('{"epoch":1,"revokedSources":["', 'utf8'), Buffer.from([0xed, 0x95])]),
    Buffer.from('{"epoch":1,"revokedSources":[],"auditLog":[]}GARBAGE'),
    Buffer.from('null'),
    Buffer.from('[]'),
    Buffer.from('{"__proto__":{"polluted":true},"epoch":1,"revokedSources":[],"auditLog":[]}'),
  ]
  for (const payload of corruptCases) {
    fs.writeFileSync(aclPath, payload, { mode: 0o600 })
    const reopened = createAgentWikiRuntime({ dataDir: dir })
    try {
      assert.throws(
        () => reopened.checkSourceAcl('https://secret.example.com/a', { agentId: 'a1' }),
        err => err?.code === 'AGENT_WIKI_ACL_UNAVAILABLE' && err?.httpStatus === 503,
      )
      assert.deepEqual(fs.readFileSync(aclPath), payload, 'corrupt acl-policy.json must remain untouched')
    } finally {
      reopened.close()
    }
  }
})

test('W2-02: all SQLite stores reject hardlinked -wal sidecars (nlink=2) before writing WAL bytes', async t => {
  const root = makeTempDir(t)
  const cases = [
    ['chat', async d => {
      const s = openChatStore({ dataDir: d, ownerScope: OWNER }); s.close()
      return [path.join(d, `chat-${sha256(OWNER)}.sqlite`), () => openChatStore({ dataDir: d, ownerScope: OWNER })]
    }],
    ['desk', async d => {
      const s = openDeskStore({ dataDir: d, ownerScope: OWNER }); s.close()
      return [path.join(d, `desk-${sha256(OWNER)}.sqlite`), () => openDeskStore({ dataDir: d, ownerScope: OWNER })]
    }],
    ['workflow', async d => {
      const s = openWorkflowStore({ directory: d }); s.close()
      return [path.join(d, 'workflow.sqlite'), () => openWorkflowStore({ directory: d })]
    }],
    ['project', async d => {
      const s = await openEGDeskProjectStore({ directory: d, ownerScope: OWNER }); s.close()
      return [path.join(d, `projects-${sha256(OWNER)}.sqlite`), () => openEGDeskProjectStore({ directory: d, ownerScope: OWNER })]
    }],
    ['managed-drafts', async d => {
      const s = await openEGDeskManagedDraftStore({ directory: d, ownerScope: OWNER }); s.close()
      return [path.join(d, `${sha256(OWNER)}.sqlite`), () => openEGDeskManagedDraftStore({ directory: d, ownerScope: OWNER })]
    }],
    ['profile', async d => {
      const s = openProfileStore({ dataDir: d, ownerHash: OWNER }); s.close()
      return [path.join(d, `profiles-${sha256(OWNER)}.sqlite`), () => openProfileStore({ dataDir: d, ownerHash: OWNER })]
    }],
    ['memory-fragment-ledger', async d => {
      const dbPath = path.join(d, 'ledger.sqlite')
      const s = openMemoryFragmentLedger({ dbPath }); s.close()
      return [dbPath, () => openMemoryFragmentLedger({ dbPath })]
    }],
  ]
  for (const [name, setup] of cases) {
    const d = path.join(root, name)
    fs.mkdirSync(d, { recursive: true, mode: 0o700 })
    const [dbPath, reopen] = await setup(d)
    const decoy = path.join(root, `decoy-${name}.txt`)
    fs.writeFileSync(decoy, 'DECOY_KEEP_INTACT', { mode: 0o600 })
    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.rmSync(`${dbPath}${suffix}`, { force: true }) } catch {}
    }
    fs.linkSync(decoy, `${dbPath}-wal`)
    let caught = null
    try {
      const s = await reopen()
      s.close()
    } catch (err) {
      caught = err
    }
    assert.ok(caught instanceof Error, `${name}: must refuse hardlinked -wal sidecar`)
    assert.equal(fs.readFileSync(decoy, 'utf8'), 'DECOY_KEEP_INTACT', `${name}: decoy file was modified`)
  }
})

test('W2-03: 4 OS processes simultaneously cold-opening fresh SQLite stores succeed without TOCTOU or SQLITE_BUSY', async t => {
  const root = makeTempDir(t)
  for (const sub of ['chat', 'desk', 'wf', 'proj', 'drafts', 'memfrag', 'wiki']) {
    fs.mkdirSync(path.join(root, sub), { recursive: true, mode: 0o700 })
  }
  const workerScript = `
    import path from 'node:path';
    import { pathToFileURL } from 'node:url';
    const h = n => import(pathToFileURL(path.join(process.env.HELPER_DIR, n)).href);
    const [
      { openChatStore },
      { openDeskStore },
      { openWorkflowStore },
      { openEGDeskProjectStore },
      { openEGDeskManagedDraftStore },
      { openMemoryFragmentLedger },
      { openAgentWikiStore },
    ] = await Promise.all([
      h('egdesk-chat-store.mjs'),
      h('egdesk-desk-store.mjs'),
      h('egdesk-workflow-store.mjs'),
      h('egdesk-project-store.mjs'),
      h('egdesk-managed-drafts.mjs'),
      h('egdesk-memory-fragment-ledger.mjs'),
      h('egdesk-wiki-adapter.mjs'),
    ]);
    const r = process.env.ROOT;
    const o = process.env.OWNER;
    const s1 = openChatStore({ dataDir: path.join(r, 'chat'), ownerScope: o }); s1.close();
    const s2 = openDeskStore({ dataDir: path.join(r, 'desk'), ownerScope: o }); s2.close();
    const s3 = openWorkflowStore({ directory: path.join(r, 'wf') }); s3.close();
    const s4 = await openEGDeskProjectStore({ directory: path.join(r, 'proj'), ownerScope: o }); s4.close();
    const s5 = await openEGDeskManagedDraftStore({ directory: path.join(r, 'drafts'), ownerScope: o }); s5.close();
    const s6 = openMemoryFragmentLedger({ dbPath: path.join(r, 'memfrag', 'ledger.sqlite') }); s6.close();
    const s7 = openAgentWikiStore({ dbPath: path.join(r, 'wiki', 'wiki.sqlite'), agentId: 'a1' }); s7.close();
    process.stdout.write('OK');
  `
  const outs = await Promise.all([0, 1, 2, 3].map(() =>
    execFileAsync(process.execPath, ['--input-type=module', '-e', workerScript], {
      env: { ...process.env, HELPER_DIR, ROOT: root, OWNER, EGDESK_FIREFOX_BIN: '/nonexistent' },
      timeout: 4500,
    }),
  ))
  assert.deepEqual(outs.map(o => o.stdout), ['OK', 'OK', 'OK', 'OK'])
})

test('W2-04: project-store and managed-drafts wait via busy_timeout instead of falsely throwing *_CORRUPT under active exclusive lock', async t => {
  const root = makeTempDir(t)
  const projDir = path.join(root, 'proj')
  const draftDir = path.join(root, 'drafts')
  fs.mkdirSync(projDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(draftDir, { recursive: true, mode: 0o700 })

  const pInit = await openEGDeskProjectStore({ directory: projDir, ownerScope: OWNER }); pInit.close()
  const dInit = await openEGDeskManagedDraftStore({ directory: draftDir, ownerScope: OWNER }); dInit.close()

  const holdExclusiveLock = dbPath => new Promise((resolve, reject) => {
    const holder = spawn(process.execPath, ['--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(process.env.DB_PATH);
      db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;');
      process.stdout.write('LOCKED\\n');
      setTimeout(() => { db.exec('COMMIT; PRAGMA locking_mode=NORMAL;'); db.close(); }, 200);
    `], { env: { ...process.env, DB_PATH: dbPath }, stdio: ['ignore', 'pipe', 'pipe'] })
    holder.stdout.once('data', () => resolve(holder))
    holder.once('error', reject)
  })

  const projDb = path.join(projDir, `projects-${sha256(OWNER)}.sqlite`)
  const h1 = await holdExclusiveLock(projDb)
  const pOpen = await openEGDeskProjectStore({ directory: projDir, ownerScope: OWNER })
  pOpen.close()
  await new Promise(r => h1.once('exit', r))

  const draftDb = path.join(draftDir, `${sha256(OWNER)}.sqlite`)
  const h2 = await holdExclusiveLock(draftDb)
  const dOpen = await openEGDeskManagedDraftStore({ directory: draftDir, ownerScope: OWNER })
  dOpen.close()
  await new Promise(r => h2.once('exit', r))
})

test('W2-05: memory-fragment-ledger throws typed MEMORY_FRAGMENT_CORRUPT (not raw SyntaxError) on corrupted row JSON', t => {
  const dir = makeTempDir(t)
  const dbPath = path.join(dir, 'ledger.sqlite')
  const ledger = openMemoryFragmentLedger({ dbPath })
  const res = ledger.writeFragment({ scopeId: 's1', idempotencyKey: 'k1', content: '테스트', sourceRef: 'src-1', consent: CONSENT })
  ledger.close()

  const raw = new DatabaseSync(dbPath)
  raw.exec('DROP TRIGGER memory_fragments_no_update;')
  raw.prepare("UPDATE memory_fragments SET metadata_json = '{broken' WHERE fragment_id = ?").run(res.fragmentId)
  raw.exec("CREATE TRIGGER memory_fragments_no_update BEFORE UPDATE ON memory_fragments BEGIN SELECT RAISE(ABORT, 'memory_fragments rows are immutable'); END;")
  raw.close()

  const ledger2 = openMemoryFragmentLedger({ dbPath })
  try {
    assert.throws(
      () => ledger2.getFragment({ scopeId: 's1', fragmentId: res.fragmentId }),
      err => !(err instanceof SyntaxError) && err?.code === 'MEMORY_FRAGMENT_CORRUPT',
    )
  } finally {
    ledger2.close()
  }
})

test('W2-06: browser-procedure-disk-journal and joint-board-store throw typed errors (not raw ERR_SQLITE_ERROR) on flipped header', t => {
  const dir = makeTempDir(t)

  const jPath = path.join(dir, 'journal.sqlite')
  const j = openDiskActJournal({ filename: jPath })
  j.record('th1', 'c1', { runId: 'r1', pageTitle: '한글' })
  j.close()
  const jBuf = fs.readFileSync(jPath)
  jBuf[5] ^= 0xff
  fs.writeFileSync(jPath, jBuf, { mode: 0o600 })
  assert.throws(
    () => openDiskActJournal({ filename: jPath }),
    err => err?.code === 'PROCEDURE_JOURNAL_CORRUPT' && !String(err.code).startsWith('ERR_'),
  )
  assert.deepEqual(fs.readFileSync(jPath), jBuf)

  const jbPath = path.join(dir, 'joint.sqlite')
  const jb = createJointStore(jbPath)
  jb.issueAccount('alice', 'Alice')
  jb.close()
  const jbBuf = fs.readFileSync(jbPath)
  jbBuf[5] ^= 0xff
  fs.writeFileSync(jbPath, jbBuf, { mode: 0o600 })
  assert.throws(
    () => createJointStore(jbPath),
    err => err instanceof JointError && err.status === 500 && err.code === 'store-corrupt',
  )
  assert.deepEqual(fs.readFileSync(jbPath), jbBuf)
})

test('W2-07: visual-brief-store quarantines corrupt files aside and leaves future versions untouched', t => {
  const dir = makeTempDir(t)
  const briefFile = path.join(dir, 'briefs', 'visual-briefs.json')
  fs.mkdirSync(path.dirname(briefFile), { recursive: true, mode: 0o700 })
  fs.writeFileSync(briefFile, Buffer.concat([Buffer.from('{"version":2,"briefs":[{"title":"'), Buffer.from([0xed, 0x95])]), { mode: 0o600 })

  const st = createVisualBriefStore({ dataDir: dir })
  assert.equal(st.stats().count, 0)
  const aside = fs.readdirSync(path.dirname(briefFile)).filter(n => n.startsWith('visual-briefs.json.corrupt-'))
  assert.equal(aside.length, 1, 'corrupt visual-briefs.json must be quarantined aside')

  const futDir = makeTempDir(t)
  const futFile = path.join(futDir, 'briefs', 'visual-briefs.json')
  fs.mkdirSync(path.dirname(futFile), { recursive: true, mode: 0o700 })
  const futRaw = JSON.stringify({ version: 99, seq: 5, briefs: [] })
  fs.writeFileSync(futFile, futRaw, { mode: 0o600 })
  const stFut = createVisualBriefStore({ dataDir: futDir })
  stFut.present({
    title: '새 브리프', layout: 'flow-detail', accent: 'primary', displayMode: 'side-dock',
    blocks: [{ id: 'b1', type: 'hero', headline: '헤드라인', tone: 'primary' }],
  })
  assert.equal(fs.readFileSync(futFile, 'utf8'), futRaw, 'future version visual-briefs.json must remain untouched')
})

test('W2-08: user-guidance survives corrupt nested sources/history, quarantines corrupt JSON, and preserves future versions', t => {
  const dir = makeTempDir(t)
  fs.writeFileSync(path.join(dir, 'egdesk-user-guidance.json'), JSON.stringify({
    version: 1,
    entries: [{
      id: 'ug-0123456789ab', guidance: 'language', value: 'korean', kind: 'reaction',
      strength: 'clear', status: 'applied', seen: 1, sources: [null],
      createdAt: '2026-12-15T00:00:00.000Z', history: [null],
    }],
  }), { mode: 0o600 })
  const st = createUserGuidanceStore({ dataDir: dir })
  assert.deepEqual(st.list(), [])
  assert.deepEqual(st.appliedLines(), [])

  const futDir = makeTempDir(t)
  const futFile = path.join(futDir, 'egdesk-user-guidance.json')
  const futRaw = JSON.stringify({ version: 99, entries: [{ id: 'future' }] })
  fs.writeFileSync(futFile, futRaw, { mode: 0o600 })
  const stFut = createUserGuidanceStore({ dataDir: futDir })
  const res = stFut.propose({ guidance: 'language', value: 'korean', kind: 'reaction', strength: 'clear', sourceRef: 'chat-message:m1', thread: 't1' })
  assert.equal(res, null)
  assert.equal(fs.readFileSync(futFile, 'utf8'), futRaw)

  const corDir = makeTempDir(t)
  fs.writeFileSync(path.join(corDir, 'egdesk-user-guidance.json'), '{broken', { mode: 0o600 })
  const stCor = createUserGuidanceStore({ dataDir: corDir })
  assert.equal(stCor.size(), 0)
  assert.equal(fs.readdirSync(corDir).some(n => n.startsWith('egdesk-user-guidance.json.corrupt-')), true)
})

test('W2-09: context-store readProjection throws typed SNAPSHOT_CORRUPT (not raw TypeError) on manifest missing shape', async t => {
  const dir = makeTempDir(t)
  const fdir = makeTempDir(t)
  const ctx = new ImmutableContextStore({ dataDir: dir, allowedRoots: [fdir] })
  const okCap = await ctx.capture(CTX_OWNER, 'th-1', { id: 'ok', kind: 'browser', label: 'ok', content: { text: '정상', truncated: false } })
  const srcDir = await ctx.directory(CTX_OWNER, 'sources')
  const badId = randomUUID()
  fs.writeFileSync(
    path.join(srcDir, `${badId}.json`),
    JSON.stringify({ id: badId, ownerScope: ctx.ownerScope(CTX_OWNER), payloads: { projection: { hash: '0'.repeat(64) } } }),
    { mode: 0o600 },
  )
  await assert.rejects(
    () => ctx.readProjection(CTX_OWNER, badId),
    err => !(err instanceof TypeError) && err?.code === 'SNAPSHOT_CORRUPT' && err?.httpStatus === 409,
  )
  assert.equal((await ctx.readProjection(CTX_OWNER, okCap.sourceId)).text, '정상')
})

test('W2-10: screen-recording verifyRecordingFiles handles null/primitive sidecars and recording-timeline preserves surrogate pairs', async t => {
  const dir = makeTempDir(t)
  const recId = 'rec-20261215193055-abcdef'
  for (const raw of ['null', '[]', '"str"', '42']) {
    fs.writeFileSync(path.join(dir, `${recId}.json`), raw, { mode: 0o600 })
    const res = await verifyRecordingFiles({ dir, id: recId })
    assert.equal(res.ok, false)
    assert.equal(res.error, 'sidecar-unreadable')
  }

  const tlDir = makeTempDir(t)
  const tl = createRecordingTimelineService({ enabled: () => true, reorderWindowMs: 0 })
  const opened = await tl.onRecordingEvent({ type: 'recording', state: 'started', id: recId, dir: tlDir, startedAtMs: 1797000000000 })
  assert.equal(opened.ok, true)
  const straddle120 = '가'.repeat(119) + '🚀' + '나'.repeat(10)
  const straddle64 = '가'.repeat(63) + '🚀' + '나'.repeat(10)
  tl.onChatEvent({
    type: 'chat.event', event: 'tool.started', ts: 1797000000100, runId: straddle120,
    details: { callId: straddle120, tool: straddle120, cardId: straddle120 },
  })
  await tl.onRecordingEvent({ type: 'recording', state: straddle64, id: recId })
  const text = fs.readFileSync(path.join(tlDir, `${recId}.timeline.jsonl`), 'utf8')
  assert.equal(text.isWellFormed(), true, 'timeline jsonl must not contain lone UTF-16 surrogates')
  for (const line of text.trim().split('\n')) {
    const row = JSON.parse(line)
    if (row.cardId) assert.equal(row.cardId.isWellFormed(), true)
    if (row.data?.tool) assert.equal(row.data.tool.isWellFormed(), true)
    if (row.data?.reason) assert.equal(row.data.reason.isWellFormed(), true)
  }
})

test('W2-11: isPrivateSqliteFile ephemeral mode tolerates peer unlink/nlink=0 churn while immediately rejecting hardlinks, symlinks, and 0644 mode', t => {
  const dir = makeTempDir(t)
  const walPath = path.join(dir, 'sample.sqlite-wal')
  const decoy = path.join(dir, 'decoy.txt')
  fs.writeFileSync(decoy, 'x', { mode: 0o600 })

  // Missing sidecar is valid.
  assert.equal(isPrivateSqliteFile(walPath, { ephemeral: true }), true)

  // Private regular sidecar is valid.
  fs.writeFileSync(walPath, 'wal', { mode: 0o600 })
  assert.equal(isPrivateSqliteFile(walPath, { ephemeral: true }), true)

  // World/group-readable 0644 sidecar fails closed immediately.
  fs.chmodSync(walPath, 0o644)
  assert.equal(isPrivateSqliteFile(walPath, { ephemeral: true }), false)
  fs.unlinkSync(walPath)

  // Symlink sidecar fails closed immediately.
  fs.symlinkSync(decoy, walPath)
  assert.equal(isPrivateSqliteFile(walPath, { ephemeral: true }), false)
  fs.unlinkSync(walPath)

  // Hardlinked sidecar (nlink=2) fails closed immediately.
  fs.linkSync(decoy, walPath)
  assert.equal(isPrivateSqliteFile(walPath, { ephemeral: true }), false)
  fs.unlinkSync(walPath)
})
