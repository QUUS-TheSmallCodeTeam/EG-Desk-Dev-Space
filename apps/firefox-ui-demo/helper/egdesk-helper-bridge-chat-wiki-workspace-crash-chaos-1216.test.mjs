// 임시 이름(승인 대기): Cycle Z pure-Node multi-process SQLite/JSONL crash-recovery,
// SIGKILL truncation, Korean NFC<->NFD & symlink-ancestor / secret-masking, and
// ephemeral loopback bridge/brief HTTP+SSE+MCP chaos regression suite.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { openChatStore } from './egdesk-chat-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from './egdesk-brief-http.mjs'
import { createBriefMcpServer } from './egdesk-brief-mcp-core.mjs'
import { startBriefStdioMcp } from './egdesk-brief-mcp-stdio.mjs'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import { containsTechnicalSecret, createAgentWikiHttpHandler, createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { openTaskStore } from './egdesk-task-store.mjs'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'
import { openPrivateJsonStore } from './egdesk-private-json-store.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'
import { createJointStore } from './egdesk-joint-board-store.mjs'
import { closeLeftoverTimelines } from './egdesk-recording-timeline.mjs'
import { maskSecrets, secretsIn } from './egdesk-secret-mask.mjs'
import { publicText } from './codex-chat-values.mjs'
import { createChatHttpHandler, guardBridgeRequest, guardBridgeRoute, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { BoundedSseClient } from './codex-bridge-sse.mjs'

const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
const modUrl = name => pathToFileURL(path.join(HELPER_DIR, name)).href

function makeTempDir(t, prefix = 'egd-cycle-z-') {
  const base = fs.existsSync('/private/tmp') ? '/private/tmp' : path.resolve(process.env.TMPDIR || '/tmp')
  const dir = fs.mkdtempSync(path.join(base, prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  return dir
}

function walSizeBytes(dbPath) {
  try { return fs.statSync(`${dbPath}-wal`).size } catch (err) {
    if (err?.code === 'ENOENT') return 0
    throw err
  }
}

function runChildModule(scriptCode, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', scriptCode], {
      env: { ...process.env, EGDESK_FIREFOX_BIN: '/nonexistent', TMPDIR: '/private/tmp' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      reject(new Error(`child timeout (${timeoutMs}ms): ${stderr.slice(-300)}`))
    }, timeoutMs)
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', err => { clearTimeout(timer); reject(err) })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr })
    })
  })
}

test('Z-01: Visual Brief store preserves all 20 briefs across 4 concurrent OS cold-open writers (zero EEXIST drop, zero lost updates)', async t => {
  const dir = makeTempDir(t, 'egd-z01-brief-')
  const startAt = Date.now() + 160
  const workerCode = wid => `
    import { createVisualBriefStore } from ${JSON.stringify(modUrl('egdesk-brief-store.mjs'))};
    const wait = ${startAt} - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const store = createVisualBriefStore({ dataDir: ${JSON.stringify(dir)}, maxBriefs: 40 });
    for (let i = 0; i < 5; i++) {
      const res = store.present({
        id: 'brief-w${wid}-' + i,
        title: '한국어 브리프 w${wid} #' + i,
        blocks: [{ id: 'b1', type: 'callout', tone: 'info', title: '요약', body: '보드 격리 내용 w${wid}-' + i }],
      });
      if (!res.ok) throw new Error('present failed: ' + JSON.stringify(res));
    }
  `
  const runs = await Promise.all([0, 1, 2, 3].map(w => runChildModule(workerCode(w))))
  assert.deepEqual(runs.filter(r => r.code !== 0).map(r => r.stderr), [])
  const verify = createVisualBriefStore({ dataDir: dir, maxBriefs: 40 })
  const listed = verify.list({ limit: 40 })
  assert.equal(listed.length, 20, `expected 20 briefs across 4 OS writers, got ${listed.length}`)
})

test('Z-02: Agent Wiki runtime cold-open EEXIST, concurrent org ownership registration, and adapter WAL sidecar storm with 0KB WAL close', async t => {
  const root = makeTempDir(t, 'egd-z02-wiki-')
  // 2a. Fresh cold-open across 4 OS writers + 1 reader (guards against mkdirSync(rootDir, {recursive:false}) EEXIST)
  const coldDir = path.join(root, 'cold')
  fs.mkdirSync(coldDir, { mode: 0o700 })
  const startAt = Date.now() + 160
  const boards = ['board-alpha', 'board-beta', 'board-gamma']
  const coldWorker = wid => `
    import { createAgentWikiRuntime } from ${JSON.stringify(modUrl('agent-wiki-runtime.mjs'))};
    const wait = ${startAt} - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const boards = ${JSON.stringify(boards)};
    for (let i = 0; i < 4; i++) {
      const b = boards[(${wid} + i) % boards.length];
      const rt = createAgentWikiRuntime({ dataDir: ${JSON.stringify(coldDir)}, defaultAgentId: 'agent-shared' });
      try {
        rt.putPage({
          agentId: 'agent-shared',
          id: 'p-w${wid}-' + i,
          title: '위키 ' + b + ' w${wid}-' + i,
          body: '본문 ' + b,
          boardId: b,
          provenance: { kind: 'agent_note', by: 'test' },
        });
      } finally { rt.close(); }
    }
  `
  const coldRuns = await Promise.all([0, 1, 2, 3].map(w => runChildModule(coldWorker(w))))
  assert.deepEqual(coldRuns.filter(r => r.code !== 0).map(r => r.stderr), [])
  const verifyRt = createAgentWikiRuntime({ dataDir: coldDir, defaultAgentId: 'agent-shared' })
  const idx = verifyRt.listIndex({ agentId: 'agent-shared', limit: 100 })
  const dbPath = verifyRt.getStore('agent-shared').dbPath
  verifyRt.close()
  assert.equal(idx.count, 16)
  assert.equal(walSizeBytes(dbPath), 0)

  // 2b. 4 OS processes concurrently registering distinct org-owned agents must not overwrite agent-ownership.json
  const ownDir = path.join(root, 'ownership')
  fs.mkdirSync(path.join(ownDir, 'agent-wiki'), { recursive: true, mode: 0o700 })
  const ownStart = Date.now() + 160
  const ownWorker = wid => `
    import { createAgentWikiRuntime } from ${JSON.stringify(modUrl('agent-wiki-runtime.mjs'))};
    const wait = ${ownStart} - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const rt = createAgentWikiRuntime({ dataDir: ${JSON.stringify(ownDir)}, defaultAgentId: 'team-agent-${wid}' });
    try {
      rt.putPage({
        agentId: 'team-agent-${wid}',
        ownership: 'org',
        id: 'p-own-${wid}',
        title: '조직 위키 ${wid}',
        body: '조직 내용 ${wid}',
        provenance: { kind: 'agent_note', by: 'test' },
      });
    } finally { rt.close(); }
  `
  const ownRuns = await Promise.all([0, 1, 2, 3].map(w => runChildModule(ownWorker(w))))
  assert.deepEqual(ownRuns.filter(r => r.code !== 0).map(r => r.stderr), [])
  const ownCheck = createAgentWikiRuntime({ dataDir: ownDir })
  try {
    for (let w = 0; w < 4; w++) {
      const res = ownCheck.listIndex({ agentId: `team-agent-${w}` })
      assert.equal(res.ownership, 'org')
      assert.equal(res.count, 1)
    }
  } finally {
    ownCheck.close()
  }
})

test('Z-03: 4-process SQLite writer storm + 5th reader across Chat, Desk, Project, Drafts & Task stores with 0 cross-board bleed and 0KB WAL close', async t => {
  const dir = makeTempDir(t, 'egd-z03-storm-')
  const projRoot = path.join(dir, 'proj-roots')
  fs.mkdirSync(projRoot, { mode: 0o700 })
  const boards = ['board-alpha', 'board-beta', 'board-gamma']
  const folders = boards.map(b => {
    const p = path.join(projRoot, b)
    fs.mkdirSync(p, { mode: 0o700 })
    const st = fs.statSync(p)
    return { boardId: b, workspaceRoot: p, identity: { dev: String(st.dev), ino: String(st.ino) } }
  })
  const startAt = Date.now() + 160
  const workerCode = wid => `
    import { openChatStore } from ${JSON.stringify(modUrl('egdesk-chat-store.mjs'))};
    import { openDeskStore } from ${JSON.stringify(modUrl('egdesk-desk-store.mjs'))};
    import { openEGDeskProjectStore } from ${JSON.stringify(modUrl('egdesk-project-store.mjs'))};
    import { openEGDeskManagedDraftStore } from ${JSON.stringify(modUrl('egdesk-managed-drafts.mjs'))};
    import { openTaskStore } from ${JSON.stringify(modUrl('egdesk-task-store.mjs'))};
    const wait = ${startAt} - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const folders = ${JSON.stringify(folders)};
    const chat = openChatStore({ dataDir: ${JSON.stringify(dir)}, ownerScope: 'z-owner' });
    const desk = openDeskStore({ dataDir: ${JSON.stringify(dir)}, ownerScope: 'z-owner' });
    const proj = await openEGDeskProjectStore({ directory: ${JSON.stringify(dir)}, ownerScope: 'z-owner' });
    const draft = await openEGDeskManagedDraftStore({ directory: ${JSON.stringify(dir)}, ownerScope: 'z-owner' });
    const task = await openTaskStore(${JSON.stringify(dir)});
    try {
      for (let i = 0; i < 3; i++) {
        const f = folders[(${wid} + i) % folders.length];
        const bid = f.boardId;
        const tid = 'thr-' + bid + '-w${wid}';
        chat.createConversation({ clientThreadId: tid, title: '채팅 ' + bid });
        chat.appendMessage({
          clientThreadId: tid, eventKey: 'e-w${wid}-' + i, localMessageId: 'm-w${wid}-' + i, ts: Date.now() + i,
          message: { role: 'user', text: '한글 메시지 ' + bid + ' w${wid}', status: 'complete' }, boardRefs: [bid],
        });
        const dbid = bid + '-w${wid}-' + i;
        desk.saveBoard(dbid, {
          title: '보드 ' + dbid, expectedRevision: null,
          body: { agenda: { id: dbid, title: '보드 ' + dbid }, cards: [], memos: [{ id: 'm1', text: '검색어_' + dbid }] },
        });
        proj.attachToBoard({ boardId: dbid, workspaceRoot: f.workspaceRoot, identity: f.identity, title: '프로젝트 ' + bid });
        await draft.create({ id: 'd-w${wid}-' + i, head: 'h1', boardId: bid });
        await draft.compareAndSwap('d-w${wid}-' + i, 'h1', { id: 'd-w${wid}-' + i, head: 'h2', boardId: bid });
        for (let r = 0; r < 40; r++) {
          const evs = await task.load();
          try {
            await task.save([...evs, { seq: evs.length + 1, at: new Date().toISOString(), type: 'task.add', boardId: bid }]);
            break;
          } catch (err) {
            if (err?.code === 'E_TASK_STORE_CONFLICT' && r < 39) {
              await new Promise(res => setTimeout(res, 5 + Math.floor(Math.random() * 15)));
              continue;
            }
            throw err;
          }
        }
      }
    } finally {
      chat.close(); desk.close(); proj.close(); draft.close(); task.close();
    }
  `
  const readerCode = `
    import { openChatStore } from ${JSON.stringify(modUrl('egdesk-chat-store.mjs'))};
    import { openDeskStore } from ${JSON.stringify(modUrl('egdesk-desk-store.mjs'))};
    const wait = ${startAt} - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    for (let k = 0; k < 10; k++) {
      const chat = openChatStore({ dataDir: ${JSON.stringify(dir)}, ownerScope: 'z-owner' });
      const desk = openDeskStore({ dataDir: ${JSON.stringify(dir)}, ownerScope: 'z-owner' });
      try {
        chat.listConversations({ limit: 50 });
        desk.searchBoards({ query: '검색어' });
      } finally { chat.close(); desk.close(); }
      await new Promise(r => setTimeout(r, 15));
    }
  `
  const runs = await Promise.all([0, 1, 2, 3].map(w => runChildModule(workerCode(w))).concat(runChildModule(readerCode)))
  assert.deepEqual(runs.filter(r => r.code !== 0).map(r => r.stderr), [])

  const chat = openChatStore({ dataDir: dir, ownerScope: 'z-owner' })
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'z-owner' })
  const proj = await openEGDeskProjectStore({ directory: dir, ownerScope: 'z-owner' })
  const draft = await openEGDeskManagedDraftStore({ directory: dir, ownerScope: 'z-owner' })
  const task = await openTaskStore(dir)
  try {
    let msgCount = 0
    for (const b of boards) {
      for (let w = 0; w < 4; w++) {
        const msgs = chat.listMessages(`thr-${b}-w${w}`, { limit: 50 }).messages
        assert.ok(msgs.every(m => m.text.includes(b)), `cross-board leak in thr-${b}-w${w}`)
        msgCount += msgs.length
      }
    }
    assert.equal(msgCount, 12)
    assert.equal(desk.searchBoards({ query: '검색어' }).boards.length, 12)
    assert.equal(proj.list().length, 3)
    const drafts = await draft.list({ limit: 100 })
    assert.equal(drafts.length, 12)
    assert.ok(drafts.every(d => d.head === 'h2'))
    assert.equal((await task.load()).length, 12)
  } finally {
    chat.close(); desk.close(); proj.close(); draft.close(); task.close()
  }
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.sqlite'))) {
    assert.equal(walSizeBytes(path.join(dir, name)), 0, `WAL not 0KB after close: ${name}`)
  }
})

test('Z-04: Abrupt OS SIGKILL mid-transaction recovery across SQLite stores and truncated-tail JSONL timeline', async t => {
  const dir = makeTempDir(t, 'egd-z04-sigkill-')
  const killerCode = `
    import { openChatStore } from ${JSON.stringify(modUrl('egdesk-chat-store.mjs'))};
    import { openDeskStore } from ${JSON.stringify(modUrl('egdesk-desk-store.mjs'))};
    import { createAgentWikiRuntime } from ${JSON.stringify(modUrl('agent-wiki-runtime.mjs'))};
    import { openEGDeskManagedDraftStore } from ${JSON.stringify(modUrl('egdesk-managed-drafts.mjs'))};
    import { openTaskStore } from ${JSON.stringify(modUrl('egdesk-task-store.mjs'))};
    const dir = ${JSON.stringify(dir)};
    const chat = openChatStore({ dataDir: dir, ownerScope: 'kill' });
    const desk = openDeskStore({ dataDir: dir, ownerScope: 'kill' });
    const wiki = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'agent-kill' });
    const draft = await openEGDeskManagedDraftStore({ directory: dir, ownerScope: 'kill' });
    const task = await openTaskStore(dir);
    chat.createConversation({ clientThreadId: 'thr-k', title: '킬' });
    chat.appendMessage({ clientThreadId: 'thr-k', eventKey: 'base', localMessageId: 'm-base', ts: 1000, message: { role: 'user', text: '기준 커밋', status: 'complete' } });
    desk.saveBoard('b-k', { title: '기준 보드', expectedRevision: null, body: { agenda: { id: 'b-k', title: '기준 보드' }, cards: [] } });
    wiki.putPage({ agentId: 'agent-kill', id: 'p-base', title: '기준 위키', body: '기준 내용', provenance: { kind: 'agent_note', by: 'test' } });
    await draft.create({ id: 'd-base', head: 'h1', text: '기준 초안' });
    const evs = await task.load();
    await task.save([...evs, { seq: 1, at: new Date().toISOString(), type: 'base.ok' }]);
    process.stdout.write('READY\\n');
    let seq = 2;
    for (let i = 0; i < 4000; i++) {
      chat.appendMessage({ clientThreadId: 'thr-k', eventKey: 'k-' + i, localMessageId: 'mk-' + i, ts: 2000 + i, message: { role: 'user', text: '폭주 ' + i, status: 'complete' } });
      wiki.putPage({ agentId: 'agent-kill', id: 'pk-' + i, title: '폭주 ' + i, body: '내용 ' + i, provenance: { kind: 'agent_note', by: 'test' } });
      const cur = await task.load();
      await task.save([...cur, { seq: seq++, at: new Date().toISOString(), type: 'burst.' + i }]);
    }
  `
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', killerCode], {
      env: { ...process.env, EGDESK_FIREFOX_BIN: '/nonexistent', TMPDIR: '/private/tmp' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let killed = false
    let stderr = ''
    child.stderr.on('data', d => { stderr += d.toString('utf8') })
    child.stdout.on('data', d => {
      if (!killed && d.toString('utf8').includes('READY')) {
        killed = true
        setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 35)
      }
    })
    child.on('exit', () => {
      if (!killed) reject(new Error(`exited before READY: ${stderr}`))
      else resolve()
    })
  })
  const chat = openChatStore({ dataDir: dir, ownerScope: 'kill' })
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'kill' })
  const wiki = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'agent-kill' })
  const draft = await openEGDeskManagedDraftStore({ directory: dir, ownerScope: 'kill' })
  const task = await openTaskStore(dir)
  try {
    assert.equal(chat.getMessage('thr-k', 'm-base')?.text, '기준 커밋')
    assert.equal(desk.boardRevision('b-k', 1)?.body?.agenda?.title, '기준 보드')
    assert.equal(wiki.inspectEntry({ agentId: 'agent-kill', itemType: 'page', id: 'p-base' })?.entry?.title, '기준 위키')
    assert.equal((await draft.get('d-base'))?.text, '기준 초안')
    assert.equal((await task.load())[0]?.type, 'base.ok')
  } finally {
    chat.close(); desk.close(); wiki.close(); draft.close(); task.close()
  }

  // Truncated JSONL tail recovery
  const tlDir = path.join(dir, 'timeline')
  fs.mkdirSync(tlDir, { mode: 0o700 })
  const recId = 'rec-20261216010203-abcdef'
  fs.writeFileSync(path.join(tlDir, `${recId}.json`), JSON.stringify({
    schema: 'egdesk-screen-recording/1', id: recId, state: 'recording', runtime: { bridgePid: 999999 },
  }), { mode: 0o600 })
  const tlFile = path.join(tlDir, `${recId}.timeline.jsonl`)
  fs.writeFileSync(tlFile, [
    JSON.stringify({ tMs: 0, wallMs: 1700000000000, source: 'desk', cardId: null, kind: 'recording.start', data: { recordingId: recId, startedAtMs: 1700000000000 } }),
    JSON.stringify({ tMs: 120, wallMs: 1700000000120, source: 'browser', cardId: 'c1', kind: 'page.click', data: { label: '확인' } }),
    '{"tMs":240,"wallMs":1700000000240,"truncated_by_sigkill',
  ].join('\n'), { mode: 0o600 })
  assert.deepEqual(closeLeftoverTimelines({ dir: tlDir, isAlive: () => false }), [recId])
  const lines = fs.readFileSync(tlFile, 'utf8').trim().split('\n')
  assert.equal(JSON.parse(lines.at(-1)).kind, 'recording.stop')
})

test('Z-05: Concurrent 6-process PrivateJsonStore corrupt recovery stays writable; BriefStore recovers 0-byte/truncated/bad-UTF-8; corrupt SQLite fails closed', async t => {
  const dir = makeTempDir(t, 'egd-z05-corrupt-')
  // 5a. Concurrent 6-process corrupt recovery on openPrivateJsonStore
  const pjDir = path.join(dir, 'pj')
  fs.mkdirSync(pjDir, { mode: 0o700 })
  fs.writeFileSync(path.join(pjDir, 'settings.json'), '{"version":1,"cut":', { mode: 0o600 })
  const startAt = Date.now() + 180
  const raceWorker = wid => `
    import { openPrivateJsonStore } from ${JSON.stringify(modUrl('egdesk-private-json-store.mjs'))};
    const wait = ${startAt} - Date.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    const st = openPrivateJsonStore({
      dataDir: ${JSON.stringify(pjDir)}, file: 'settings.json', version: 1, maxBytes: 4096,
      empty: () => ({ v: 0 }), normalize: d => ({ v: Number(d?.v) || 0 }), log: () => {},
    });
    console.log(JSON.stringify({ status: st.status, saved: st.save({ v: ${wid} + 1 }) }));
  `
  const raceRuns = await Promise.all([0, 1, 2, 3, 4, 5].map(w => runChildModule(raceWorker(w))))
  assert.ok(raceRuns.every(r => r.code === 0))
  const outcomes = raceRuns.map(r => JSON.parse(r.stdout.trim()))
  assert.ok(outcomes.every(o => o.saved === true), `some peers ended unwritable: ${JSON.stringify(outcomes)}`)

  // 5b. Brief store 0-byte / truncated / invalid UTF-8 / stray .tmp recovery
  const bDir = path.join(dir, 'brief')
  fs.mkdirSync(path.join(bDir, 'briefs'), { recursive: true, mode: 0o700 })
  const bFile = path.join(bDir, 'briefs', 'visual-briefs.json')
  fs.writeFileSync(path.join(bDir, 'briefs', 'visual-briefs.json.99999.deadbeef.tmp'), '{"partial":1', { mode: 0o600 })
  for (const [label, buf] of [
    ['0-byte', Buffer.alloc(0)],
    ['truncated', Buffer.from('{"version":2,"seq":1,"briefs":[{"id":"cut')],
    ['bad-utf8', Buffer.from([0x7b, 0xff, 0xfe, 0x00, 0x80])],
  ]) {
    fs.writeFileSync(bFile, buf, { mode: 0o600 })
    const st = createVisualBriefStore({ dataDir: bDir })
    assert.equal(st.present({ title: `복구-${label}`, blocks: [{ id: 'c1', type: 'callout', title: 't', body: 'ok' }] }).ok, true)
    assert.equal(createVisualBriefStore({ dataDir: bDir }).latest()?.title, `복구-${label}`)
  }

  // 5c. Corrupt SQLite files fail closed without resetting
  const sqDir = path.join(dir, 'sq')
  fs.mkdirSync(sqDir, { mode: 0o700 })
  const garbage = Buffer.from('CORRUPT-SQLITE-HEADER-TRUNCATED-BYTES')
  const h = createHash('sha256').update('bad').digest('hex')
  const targets = [
    [path.join(sqDir, `chat-${h}.sqlite`), () => openChatStore({ dataDir: sqDir, ownerScope: 'bad' })],
    [path.join(sqDir, `projects-${h}.sqlite`), () => openEGDeskProjectStore({ directory: sqDir, ownerScope: 'bad' })],
    [path.join(sqDir, `${h}.sqlite`), () => openEGDeskManagedDraftStore({ directory: sqDir, ownerScope: 'bad' })],
    [path.join(sqDir, 'workflow.sqlite'), () => openWorkflowStore({ directory: sqDir })],
    [path.join(sqDir, 'wiki.sqlite'), () => openAgentWikiStore({ dbPath: path.join(sqDir, 'wiki.sqlite'), agentId: 'a1' })],
  ]
  for (const [file, opener] of targets) {
    fs.writeFileSync(file, garbage, { mode: 0o600 })
    await assert.rejects(async () => { await opener() })
    assert.ok(fs.readFileSync(file).equals(garbage), `corrupt DB was altered: ${file}`)
  }
})

test('Z-06: Lone UTF-16 surrogates are sanitized to well-formed strings across BriefStore, ChatStore and Agent Wiki', t => {
  const dir = makeTempDir(t, 'egd-z06-surr-')
  const lone = '한글\uD800고립서로게이트\uDC00끝'

  const bStore = createVisualBriefStore({ dataDir: dir })
  const bRes = bStore.present({ id: 'b-surr', title: lone, blocks: [{ id: 'b1', type: 'callout', title: lone, body: lone }] })
  assert.equal(bRes.ok, true)
  assert.equal(bRes.brief.title.isWellFormed(), true)
  assert.equal(createVisualBriefStore({ dataDir: dir }).get('b-surr')?.title?.isWellFormed(), true)

  const cStore = openChatStore({ dataDir: dir, ownerScope: 'surr' })
  try {
    cStore.createConversation({ clientThreadId: 't-surr', title: lone })
    cStore.appendMessage({ clientThreadId: 't-surr', eventKey: 'e1', localMessageId: 'm1', ts: 100, message: { role: 'user', text: lone, status: 'complete' } })
    assert.equal(cStore.getConversation('t-surr')?.title?.isWellFormed(), true)
    assert.equal(cStore.getMessage('t-surr', 'm1')?.text?.isWellFormed(), true)
  } finally {
    cStore.close()
  }

  const rt = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'a-surr' })
  try {
    rt.putPage({ agentId: 'a-surr', id: 'p-surr', title: lone, body: lone, provenance: { kind: 'agent_note', by: 'test' } })
    const entry = rt.inspectEntry({ agentId: 'a-surr', itemType: 'page', id: 'p-surr' })?.entry
    assert.equal(entry?.title?.isWellFormed(), true)
    assert.equal(entry?.body?.isWellFormed(), true)
  } finally {
    rt.close()
  }
})

test('Z-07: Korean NFC<->NFD canonicalization & multi-board isolation across Desk, Wiki, ACL and Project stores', async t => {
  const dir = makeTempDir(t, 'egd-z07-nfc-')
  const nfc = '프로젝트_개발보드'
  const nfd = nfc.normalize('NFD')
  assert.notEqual(nfc, nfd)

  const desk = openDeskStore({ dataDir: dir, ownerScope: 'nfc' })
  try {
    const b1 = desk.saveBoard('board-nfc', { title: nfc, expectedRevision: null, body: { agenda: { id: 'board-nfc', title: nfc }, cards: [], memos: [{ id: 'm1', text: '알파전용메모' }] } })
    const b2 = desk.saveBoard('board-nfd', { title: nfd, expectedRevision: null, body: { agenda: { id: 'board-nfd', title: nfd }, cards: [], memos: [{ id: 'm2', text: '베타전용메모'.normalize('NFD') }] } })
    assert.equal(b1.board.title, nfc)
    assert.equal(b2.board.title, nfc)
    assert.deepEqual(desk.searchBoards({ query: '베타전용메모' }).boards.map(b => b.boardId), ['board-nfd'])
    assert.deepEqual(desk.searchBoards({ query: '알파전용메모'.normalize('NFD') }).boards.map(b => b.boardId), ['board-nfc'])
  } finally { desk.close() }

  const rt = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'a-nfc' })
  try {
    const nfcRef = `file:///문서/${nfc}/설계서.md`
    const nfdRef = nfcRef.normalize('NFD')
    const st = rt.getStore('a-nfc')
    st.registerEvent({ eventId: 'ev-nfd', title: `이벤트 ${nfd}`, summary: `요약 ${nfd}`, body: `본문 ${nfd}`, sourceRef: nfdRef, boardId: 'board-nfd', kind: 'file', provenance: { kind: 'agent_note', by: 'test' } })
    assert.equal(st.listEvents({ sourceRef: nfcRef }).length, 1)
    assert.equal(st.listEvents({ sourceRef: nfdRef }).length, 1)
    rt.putPage({ agentId: 'a-nfc', id: 'p-nfd', title: `페이지 ${nfd}`, body: '본문', sourceRef: nfdRef, boardId: 'board-nfd', provenance: { kind: 'agent_note', by: 'test' } })
    rt.revokeSourceAcl({ sourcePattern: `file:///문서/${nfc}/*`, agentId: 'a-nfc' })
    assert.equal(rt.inspectEntry({ agentId: 'a-nfc', itemType: 'page', id: 'p-nfd' })?.quarantined, true)
  } finally { rt.close() }

  const pf = path.join(dir, 'folder')
  fs.mkdirSync(pf, { mode: 0o700 })
  const pst = fs.statSync(pf)
  const pStore = await openEGDeskProjectStore({ directory: dir, ownerScope: 'nfc' })
  try {
    const rec = pStore.attachToBoard({ boardId: 'board-nfd', workspaceRoot: pf, identity: { dev: String(pst.dev), ino: String(pst.ino) }, title: nfd })
    assert.equal(rec.title, nfc)
  } finally { pStore.close() }
})

test('Z-08: All 14 helper stores block symlink ancestors (symDir/., symDir/preexisting, symDir/nested-new) with 0 outside writes while permitting macOS /tmp', async t => {
  const base = makeTempDir(t, 'egd-z08-sym-')
  const outside = path.join(base, 'outside')
  const preExisting = path.join(outside, 'preexisting')
  const symDir = path.join(base, 'symDir')
  fs.mkdirSync(preExisting, { recursive: true, mode: 0o700 })
  fs.chmodSync(outside, 0o700)
  fs.symlinkSync(outside, symDir)

  for (const [tag, targetDir] of [
    ['symDir/.', `${symDir}/.`],
    ['symDir/preexisting', path.join(symDir, 'preexisting')],
    ['symDir/nested-new', path.join(symDir, 'nested-new')],
  ]) {
    const mustReject = async fn => {
      let handle = null
      try {
        await assert.rejects(async () => { handle = await fn() })
      } finally { try { handle?.close?.() } catch {} }
    }
    await mustReject(() => openChatStore({ dataDir: targetDir, ownerScope: 'sym' }))
    await mustReject(() => openDeskStore({ dataDir: targetDir, ownerScope: 'sym' }))
    await mustReject(() => openEGDeskProjectStore({ directory: targetDir, ownerScope: 'sym' }))
    await mustReject(() => openEGDeskManagedDraftStore({ directory: targetDir, ownerScope: 'sym' }))
    await mustReject(() => openWorkflowStore({ directory: targetDir }))
    await mustReject(() => openProfileStore({ dataDir: targetDir, ownerHash: 'sym' }))
    await mustReject(() => createAgentWikiRuntime({ dataDir: targetDir }))
    await mustReject(() => openAgentWikiStore({ dbPath: path.join(targetDir, 'w.sqlite'), agentId: 'a1' }))
    await mustReject(() => openMemoryFragmentLedger({ dbPath: path.join(targetDir, 'l.sqlite') }))
    if (tag !== 'symDir/nested-new') {
      await mustReject(() => createJointStore(path.join(targetDir, 'jb.sqlite')))
      await mustReject(() => openDiskActJournal({ filename: path.join(targetDir, 'j.sqlite') }))
    }
    const bStore = createVisualBriefStore({ dataDir: targetDir })
    assert.equal(bStore.filePath, null)
    bStore.present({ title: 'blocked', blocks: [{ id: 'x', type: 'callout', title: 't', body: 'b' }] })
    const pj = openPrivateJsonStore({ dataDir: targetDir, file: 'sym.json', version: 1, maxBytes: 4096, empty: () => ({ a: 1 }), normalize: d => ({ a: Number(d?.a) || 1 }), log: () => {} })
    assert.equal(pj.save({ a: 2 }), false)
    const ctx = new ImmutableContextStore({ dataDir: targetDir, allowedRoots: [base] })
    await mustReject(() => ctx.blob('sym-owner', Buffer.from('nope')))
  }

  // Zero files or directories created inside `outside`!
  const extras = []
  const walk = d => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name)
      if (full !== preExisting) extras.push(path.relative(outside, full))
      if (ent.isDirectory()) walk(full)
    }
  }
  walk(outside)
  assert.deepEqual(extras, [])

  // macOS /tmp system symlink must continue to work cleanly
  if (process.platform === 'darwin') {
    const sysTmpTarget = path.join('/tmp', path.basename(base), 'sys-ok')
    const chat = openChatStore({ dataDir: sysTmpTarget, ownerScope: 'sys-ok' })
    chat.close()
    const rt = createAgentWikiRuntime({ dataDir: sysTmpTarget })
    rt.close()
  }
})

test('Z-09: Secret masking blocks AIza*, ya29.*, sk-proj-*_, Bearer, Cookie, Set-Cookie & NFD 비밀번호 across stores & HTTP/MCP error paths', async t => {
  const dir = makeTempDir(t, 'egd-z09-sec-')
  const cases = [
    { label: 'AIza', raw: 'AI' + 'zaSyDummyKeyForChaosTest1234567890abcd', needle: 'AIzaSyDummyKey' },
    { label: 'ya29', raw: 'ya29.a0AfH6SMDummyTokenChaos1234567890', needle: 'ya29.a0AfH6SM' },
    { label: 'sk-proj', raw: '키 sk-proj-DummyOpenAIKeyChaos1234567890_ 끝', needle: 'sk-proj-Dummy' },
    { label: 'Bearer', raw: 'Authorization: Bearer dummy_opaque_token_chaos_987654321', needle: 'dummy_opaque_token_chaos' },
    { label: 'Cookie', raw: 'Cookie: session_id=chaos_secret_cookie_val_999; csrftoken=abc12345', needle: 'chaos_secret_cookie_val_999' },
    { label: 'Set-Cookie', raw: 'Set-Cookie: sid=chaos_setcookie_888; HttpOnly', needle: 'chaos_setcookie_888' },
    { label: 'NFD-비밀번호', raw: `${'비밀번호'.normalize('NFD')}: SuperSecretKoPass999!`, needle: 'SuperSecretKoPass999' },
  ]
  for (const c of cases) {
    assert.equal(maskSecrets(c.raw).includes(c.needle), false, `maskSecrets leaked ${c.label}`)
    assert.ok(secretsIn(c.raw).length > 0, `secretsIn missed ${c.label}`)
    assert.equal(publicText(c.raw).includes(c.needle), false, `publicText leaked ${c.label}`)
    assert.equal(containsTechnicalSecret(c.raw), true, `agent-wiki containsTechnicalSecret missed ${c.label}`)
  }

  let briefErr = null
  const briefHandler = createVisualBriefHttpHandler({
    store: createVisualBriefStore({ dataDir: dir }),
    port: 39218,
    readBody: async () => { throw new Error(`bad ${cases[0].raw} ${cases[4].raw} ${cases[6].raw}`) },
    send: (_res, status, data) => { briefErr = JSON.stringify({ status, data }) },
  })
  await briefHandler(
    { method: 'POST', url: '/v1/brief/present', headers: { host: '127.0.0.1:39218' }, socket: { remoteAddress: '127.0.0.1' } },
    { destroyed: false, writableEnded: false, headersSent: false },
    new URL('http://127.0.0.1:39218/v1/brief/present'),
  )
  for (const c of [cases[0], cases[4], cases[6]]) assert.equal(briefErr.includes(c.needle), false, `briefHttp leaked ${c.label}`)

  let wikiErr = null
  const wikiHandler = createAgentWikiHttpHandler({
    runtime: { putPage: () => { throw new Error(`fail ${cases[1].raw} ${cases[4].raw} ${cases[6].raw}`) } },
    port: 39218,
    readBody: async () => ({}),
    send: (_res, status, data) => { wikiErr = JSON.stringify({ status, data }) },
  })
  await wikiHandler(
    { method: 'POST', url: '/v1/agent-wiki/pages', headers: { host: '127.0.0.1:39218' }, socket: { remoteAddress: '127.0.0.1' } },
    { destroyed: false, writableEnded: false, headersSent: false },
    new URL('http://127.0.0.1:39218/v1/agent-wiki/pages'),
  )
  for (const c of [cases[1], cases[4], cases[6]]) assert.equal(wikiErr.includes(c.needle), false, `wikiHttp leaked ${c.label}`)

  const mcp = createBriefMcpServer({
    port: 39218,
    fetchImpl: async () => new Response(JSON.stringify({ ok: false, code: 'UPSTREAM', error: `err ${cases[1].raw} ${cases[4].raw} ${cases[6].raw}` }), { status: 500, headers: { 'Content-Type': 'application/json' } }),
  })
  const mcpStr = JSON.stringify(await mcp.callTool('egdesk_brief_list', {}))
  for (const c of [cases[1], cases[4], cases[6]]) assert.equal(mcpStr.includes(c.needle), false, `briefMcp leaked ${c.label}`)
})

test('Z-10: Ephemeral 127.0.0.1:0 SSE/HTTP disconnect, backpressure eviction, 413 keep-alive desync recovery & Brief MCP abort/stdio', async t => {
  const dir = makeTempDir(t, 'egd-z10-http-')
  const bStore = createVisualBriefStore({ dataDir: dir })
  const wikiRt = createAgentWikiRuntime({ dataDir: dir, defaultAgentId: 'a-http' })
  const sseClients = new Set()
  let sendCalls = 0
  let briefHandler
  let wikiHandler
  const chatHandler = createChatHttpHandler({
    snapshot: () => ({ ok: true, threads: [] }),
    send: async body => { sendCalls += 1; return { accepted: true, body } },
    listLocalThreads: () => ({ threads: [] }),
    getLocalHistory: () => ({ events: [] }),
  }, async () => {})

  let port = 0
  const server = http.createServer(async (req, res) => {
    if (!guardBridgeRequest(req, port)) { sendJson(res, 403, { code: 'LOOPBACK_REQUIRED' }); return }
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (req.method === 'GET' && url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      const client = new BoundedSseClient(res, { maxBufferedBytes: 8 * 1024, drainTimeoutMs: 500, onClose: () => sseClients.delete(client) })
      sseClients.add(client)
      client.send('event: ready\ndata: {"ok":true}\n\n')
      return
    }
    if (req.method === 'GET' && url.pathname === '/v1/brief/slow') {
      await new Promise(r => setTimeout(r, 3000))
      sendJson(res, 200, { ok: true })
      return
    }
    await guardBridgeRoute(res, async () => {
      if (await briefHandler(req, res, url)) return
      if (await wikiHandler(req, res, url)) return
      if (await chatHandler(req, res, url)) return
      sendJson(res, 404, { code: 'NOT_FOUND' })
    })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  port = server.address().port
  briefHandler = createVisualBriefHttpHandler({ store: bStore, port, clientCount: () => sseClients.size })
  wikiHandler = createAgentWikiHttpHandler({ runtime: wikiRt, port, send: sendJson, readBody: readJsonBody })
  t.after(async () => {
    wikiRt.close()
    server.closeAllConnections?.()
    await new Promise(r => server.close(r))
  })

  // SSE disconnect & stalled-reader backpressure eviction
  const sock = net.connect(port, '127.0.0.1')
  await new Promise((res, rej) => {
    sock.once('connect', () => sock.write(`GET /events HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`))
    sock.once('data', () => { sock.pause(); res() })
    sock.once('error', rej)
  })
  assert.equal(sseClients.size, 1)
  for (let i = 0; i < 64 && sseClients.size > 0; i++) {
    for (const c of [...sseClients]) c.send(`event: ping\ndata: ${'X'.repeat(4096)}\n\n`)
  }
  await new Promise(r => setTimeout(r, 80))
  sock.destroy()
  assert.equal(sseClients.size, 0)

  // Mid-body disconnect (Content-Length: 5000, 0 bytes) must not execute POST /chat/send
  for (const mode of ['destroy', 'fin']) {
    await new Promise(resolve => {
      const s = net.connect(port, '127.0.0.1', () => {
        s.write(`POST /chat/send HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 5000\r\n\r\n`)
        setTimeout(() => { if (mode === 'destroy') s.destroy(); else s.end(); resolve() }, 25)
      })
      s.on('error', () => resolve())
    })
  }
  await new Promise(r => setTimeout(r, 60))
  assert.equal(sendCalls, 0)

  // HTTP/1.1 keep-alive fetch() 413 -> immediate 200 recovery (zero 6s hang or ECONNRESET)
  const t0 = Date.now()
  for (let i = 0; i < 6; i++) {
    const r413 = await fetch(`http://127.0.0.1:${port}/v1/agent-wiki/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'huge', title: 'huge', body: 'A'.repeat(200_000) }),
    })
    assert.equal(r413.status, 413)
    await r413.text()
    const r200 = await fetch(`http://127.0.0.1:${port}/v1/brief/latest`)
    assert.equal(r200.status, 200)
    await r200.text()
  }
  assert.ok(Date.now() - t0 < 2000, 'keep-alive 413->200 recovery stalled')

  // Brief MCP abort cancellation & immediate recovery
  const mcp = createBriefMcpServer({ port, timeoutMs: 2000 })
  const ac = new AbortController()
  setTimeout(() => ac.abort(new Error('cancel')), 40)
  const aborted = await mcp.callTool('egdesk_brief_get', { id: 'slow' }, { signal: ac.signal })
  assert.equal(aborted.isError, true)
  const ok = await mcp.callTool('egdesk_present_brief', {
    id: 'z-recover', title: '복구 성공', blocks: [{ id: 'b1', type: 'callout', title: 'ok', body: 'ok' }],
  })
  assert.notEqual(ok.isError, true)

  // Brief MCP stdio oversized newline-free line recovery
  const inp = new PassThrough()
  const out = new PassThrough()
  const { bridge } = startBriefStdioMcp({ input: inp, output: out, port, maxLineBytes: 512 })
  inp.write('x'.repeat(1024) + '\n')
  inp.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')
  inp.end()
  await new Promise(r => setTimeout(r, 80))
  const stdioOut = out.read()?.toString('utf8') || ''
  bridge.close()
  assert.ok(stdioOut.includes('"id":1') && stdioOut.includes('"result":{}'))
})
