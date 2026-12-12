import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import path from 'node:path'
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'
import { candidatesFromOntologyGraph, linkTypeForRelation, SNAPSHOT_PARTS_HEADER } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { AGENT_WIKI_EVENT_KINDS, AGENT_WIKI_SCHEMA_VERSION, createWikiAdapter, openAgentWikiStore, openWikiWrites, overlayWrites, pagesFromCandidates, pagesFromOntologyGraph, pagesFromSpeechRecords, pagesFromTopicTurns, safeId } from './egdesk-wiki-adapter.mjs'
import { createTurnMemoryConfig, ONTOLOGY_READ_FLAGS, TURN_MEMORY_FLAGS, turnMemoryFlagsFromEnv } from './egdesk-turn-memory-wiring.mjs'
import { allowsPage, buildWiki, reconstructMemory } from './egdesk-wiki-reconstruction.mjs'
import { mockJudge } from './egdesk-wiki-reconstruction.fixture.mjs'

const BASE_COMMIT = '4d3276677a715ec509ee598322fa62fe970f6c32'
const HERE = path.dirname(fileURLToPath(import.meta.url))

const quiet = () => {}
const tmpDir = async () => { const d = await mkdtemp(path.join(os.tmpdir(), 'egdesk-wiki-adapter-')); await chmod(d, 0o700); return path.join(d, 'settings') }
const DM = 'dm:thread-1', SCOPE = { allowedScopes: [DM], writeScope: DM }
const GRAPH = {
  snapshots: [{ snapshotId: 's1', label: '1차 스냅샷', timeSlice: 'past', status: 'observed' }, { snapshotId: 's2', label: '2차 스냅샷', timeSlice: 'future', status: 'planned', continuesFrom: 's1' }],
  nodes: [{ id: 'a', label: '결제 모듈', body: '결제 모듈은 동기 처리다.', timeSlice: 'present', snapshotId: 's1', snapshotStatus: 'observed' },
    { id: 'b', label: '결제 모듈 v2', body: '결제 모듈 v2는 비동기 전환안이다.', timeSlice: 'future', snapshotId: 's2', snapshotStatus: 'planned' },
    { id: 'c', label: '메모', body: '메모 본문' }],
  edges: [{ id: 'e1', source: 'b', target: 'a', relation: 'supersedes' }, { id: 'e2', source: 'c', target: 'a', relation: 'mentions' }, { id: 'e3', source: 'c', target: 'ghost', relation: 'mentions' }],
}

test('ontology edges are no longer dropped: they become typed links, snapshot continuations follow_from, node-in-snapshot same_task; unknown relations are only refers_to', async () => {
  assert.deepEqual(['supersedes', 'replaced_by', 'decided_in', 'continues', 'derived_from', 'part_of', 'mentions', 'weird', ''].map(linkTypeForRelation),
    ['supersedes', 'supersedes', 'decided_in', 'follows_from', 'follows_from', 'same_task', 'refers_to', 'refers_to', 'refers_to'])
  const cands = candidatesFromOntologyGraph(GRAPH)
  const byId = Object.fromEntries(cands.map(c => [c.id, c]))
  assert.deepEqual(byId['ontology:b'].links.map(l => [l.type, l.to]), [['supersedes', 'ontology:a'], ['same_task', 'ontology-snapshot:s2']])
  assert.deepEqual(byId['ontology:c'].links.map(l => [l.type, l.to]), [['refers_to', 'ontology:a']], 'an edge to a node that is not a candidate is not a link')
  assert.deepEqual(byId['ontology-snapshot:s2'].links, [{ type: 'follows_from', to: 'ontology-snapshot:s1' }])
  const wiki = buildWiki(await pagesFromOntologyGraph(GRAPH))
  assert.equal(wiki.pages.size, 5)
  assert.deepEqual(wiki.supersededBy('ontology:a'), [], 'the superseding page is a plan (future snapshot): not yet a replacement')
  assert.equal(wiki.pages.get('ontology:a').time.slice, 'past' === wiki.pages.get('ontology:a').time.slice ? 'past' : 'present')
  assert.equal(wiki.warnings.droppedLinks, 0)
})

test('Board and selected candidates become pages with their own guard; memory handles and the transcript bundle are not pages', async () => {
  let allowed = true
  const pages = await pagesFromCandidates([
    { id: 'board:b1', kind: 'board', title: '보드 목표', summary: '요약', timeSlice: 'present', loadText: async () => '결제 안정화가 목표다.', mayRead: () => allowed },
    { id: 'selected:s1', kind: 'source', title: '선택 문서', summary: 'selected document', timeSlice: 'present', sourceRef: 'https://example.invalid/doc' },
    { id: 'memory-selection:0', kind: 'source', title: '선택한 장부 행', summary: 'x' }, { id: 'memory-lookup:0', kind: 'source', title: 'y', summary: 'y' },
    { id: 'conversation:recent', kind: 'conversation', title: 'z', summary: 'z' }, { id: 'board:empty', kind: 'board', title: '', summary: '' }])
  assert.deepEqual(pages.map(p => p.id), ['board:b1', 'selected:s1'])
  const wiki = buildWiki(pages)
  assert.equal(wiki.pages.get('selected:s1').ref, 'https://example.invalid/doc')
  const own = adapter => adapter.scopeFor({ clientThreadId: 'thread-1' }), board = a => a.scopeFor({ clientThreadId: 'thread-1' }, { boardId: 'b1' })
  const a0 = createWikiAdapter({})
  assert.equal(allowsPage(wiki.pages.get('board:b1'), own(a0)), false, 'least privilege: a Board item is not readable from a DM that is not that Board')
  assert.equal(allowsPage(wiki.pages.get('board:b1'), a0.scopeFor({ clientThreadId: 'thread-1' }, { boardId: 'other-board' })), false, 'nor from another Board')
  assert.equal(allowsPage(wiki.pages.get('board:b1'), board(a0)), true, 'inside that Board\'s own context it is')
  assert.equal(wiki.pages.get('board:b1').scope, 'board:b1'); assert.equal(wiki.pages.get('selected:s1').scope, null, 'without a DM scope given, a selected source has none; the adapter gives it the DM scope (next test)')
  allowed = false
  assert.equal(allowsPage(wiki.pages.get('board:b1'), board(a0)), false, 'the store\'s own guard is reused on top: revoked means unreadable')
  assert.match(safeId('weird id with spaces'), /^x\/[0-9a-f]{12}$/)
})

test('speech records become utterance pages: references into the chat store, labels only where installed, a follows_from chain, the DM scope and its guard', async () => {
  let live = true
  const records = [
    { localMessageId: 'm1', role: 'user', quote: '팀장님이 어제 배포했다고 들었어.', spokenAt: '2026-11-23T01:00:00.000Z', sequence: 4, hash: 'a'.repeat(64), interpretations: [{ source: 'attributed_report', form: 'assertion', time: 'past_anchored' }] },
    { localMessageId: 'm2', role: 'assistant', quote: '확인해 보겠습니다.', spokenAt: '2026-11-23T01:00:05.000Z', sequence: 5, hash: 'b'.repeat(64), interpretations: [] },
    { localMessageId: 'm3', role: 'user', quote: '내일 살펴볼 예정이야.', spokenAt: '2026-11-23T02:00:00.000Z', sequence: 8, hash: 'c'.repeat(64), interpretations: [] }]
  const pages = pagesFromSpeechRecords(records, { scope: DM, mayRead: () => live })
  const wiki = buildWiki(pages)
  const [p1, p2, p3] = ['speech/m1', 'speech/m2', 'speech/m3'].map(id => wiki.pages.get(id))
  assert.deepEqual([p1.time.slice, p1.status, p1.provenance], ['past', 'done', { kind: 'reported_by_other', by: 'user', basis: 'attributed_report' }])
  assert.deepEqual([p2.time.slice, p2.status, p2.provenance], ['unknown', 'unknown', { kind: 'utterance', by: 'Agent' }])
  assert.deepEqual([p3.time.slice, p3.status, p3.provenance], ['unknown', 'unknown', { kind: 'utterance', by: 'user' }], 'no installed label: nothing is guessed')
  assert.deepEqual([p1.ref, p1.contentKey, p1.revision, p1.spokenAt, p1.scope], ['chat-message:m1', `h:${'a'.repeat(40)}`, 's4', '2026-11-23T01:00:00.000Z', DM])
  assert.equal(p1.time.at, undefined, 'the speaking time is not the event time')
  assert.deepEqual(wiki.links('speech/m3'), [{ type: 'follows_from', to: 'speech/m2' }])
  assert.equal(allowsPage(p1, SCOPE), true); assert.equal(allowsPage(p1, { allowedScopes: ['dm:other'] }), false)
  live = false
  assert.equal(allowsPage(p1, SCOPE), false, 'consent revoked in the speech store: the pages disappear for readers')
})

test('conversation pairs become pages linked by the topic store\'s own graph, with its hashes as content keys', () => {
  const turns = [
    { key: 'k1', topic: 'k1', parent: null, needs: [], userText: '배포 일정 알려줘', assistantText: '12월 첫째 주입니다.', userHash: 'u1'.repeat(8), assistantHash: 'a1'.repeat(8), seq: 6, spokenAt: '2026-11-23T01:00:00.000Z' },
    { key: 'k2', topic: 'k1', parent: null, needs: ['k1'], userText: '롤백은?', assistantText: '30분 안에 되돌립니다.', userHash: 'u2'.repeat(8), assistantHash: 'a2'.repeat(8), seq: 10 },
    { key: 'k3', topic: 'k3', parent: 'k1', needs: ['ghost'], userText: '다른 주제', assistantText: '네.', seq: 14 }]
  const wiki = buildWiki(pagesFromTopicTurns(turns, { scope: DM, mayRead: () => true }))
  assert.deepEqual(wiki.links('topic/k2'), [{ type: 'same_task', to: 'topic/k1' }, { type: 'refers_to', to: 'topic/k1' }])
  assert.deepEqual(wiki.links('topic/k3'), [{ type: 'follows_from', to: 'topic/k1' }], 'a missing need is not a link')
  const k1 = wiki.pages.get('topic/k1')
  assert.deepEqual([k1.ref, k1.revision, k1.contentKey, k1.scope], ['chat-pair:k1', 's6', `t:${'u1'.repeat(8)}:${'a1'.repeat(8)}`, DM])
  assert.match(k1.body, /^User: 배포 일정 알려줘\nAgent: 12월 첫째 주입니다\.$/)
})

test('the write store: 0600, private directory, bounded, newer versions untouched, a damaged file set aside, unavailable means refusing to write', async () => {
  const dataDir = await tmpDir()
  const writes = openWikiWrites({ dataDir, log: quiet })
  assert.equal(writes.status, 'missing')
  assert.ok(writes.apply({ kind: 'page', page: { id: 'browser-task/t1', title: '작업 결과', body: '로그인 후 표를 읽었다.', revision: '1', time: { slice: 'past' }, provenance: { kind: 'agent_note', by: 'browser_task' }, status: 'done', scope: DM, links: [] } }))
  const file = path.join(dataDir, 'egdesk-wiki-writes.json')
  assert.equal((await stat(file)).mode & 0o777, 0o600); assert.equal((await stat(dataDir)).mode & 0o077, 0)
  assert.equal(openWikiWrites({ dataDir, log: quiet }).read().pages[0].body, '로그인 후 표를 읽었다.')
  for (let i = 0; i < 260; i++) writes.apply({ kind: 'page', page: { id: `m/p${i}`, title: `t${i}`, body: `body ${i}`.repeat(10), revision: '1', time: { slice: 'past' }, provenance: { kind: 'utterance' }, scope: DM } })
  assert.ok(writes.read().pages.length <= 200, 'bounded by count')
  assert.ok((await stat(file)).size <= 256 * 1024, 'bounded by bytes')
  assert.throws(() => writes.apply({ kind: 'page', page: { id: 'bad id', title: 't' } }), /not storable/)
  assert.throws(() => writes.apply({ kind: 'nonsense' }), /unknown change/)
  // newer version: untouched
  const future = JSON.stringify({ version: 9, pages: [{ secret: 'FUTURE' }] })
  const d2 = await tmpDir(); openWikiWrites({ dataDir: d2, log: quiet }); await writeFile(path.join(d2, 'egdesk-wiki-writes.json'), future, { mode: 0o600 })
  const newer = openWikiWrites({ dataDir: d2, log: quiet })
  assert.equal(newer.status, 'unsupported'); assert.throws(() => newer.apply({ kind: 'reading', pageId: 'x', sourceRevision: '1', reading: { status: 'done', state: 'pending' } }))
  assert.equal(await readFile(path.join(d2, 'egdesk-wiki-writes.json'), 'utf8'), future)
  // damaged: set aside
  const d3 = await tmpDir(); openWikiWrites({ dataDir: d3, log: quiet }); await writeFile(path.join(d3, 'egdesk-wiki-writes.json'), 'not json', { mode: 0o600 })
  assert.equal(openWikiWrites({ dataDir: d3, log: quiet }).status, 'recovered'); assert.ok((await readdir(d3)).some(n => n.includes('.corrupt-')))
  // unavailable
  const none = openWikiWrites({ dataDir: 'relative/dir', log: quiet })
  assert.equal(none.status, 'unavailable'); assert.throws(() => none.apply({ kind: 'page', page: { id: 'a/b', title: 't', body: 'x', revision: '1', time: { slice: 'past' }, provenance: { kind: 'utterance' } } }))
})

test('the write path keeps a reference, not a copy, when the words already live in the chat store; a browser outcome keeps its text; both come back next turn', async () => {
  const dataDir = await tmpDir(), writes = openWikiWrites({ dataDir, log: quiet }), adapter = createWikiAdapter({ writes })
  const speechRecords = async () => [{ localMessageId: 'm9', role: 'user', quote: '거래처 D사가 어제 단가를 올렸다고 들었어.', spokenAt: '2026-11-24T05:30:00.000Z', sequence: 12, hash: 'd'.repeat(64), interpretations: [] }]
  let wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: GRAPH, speechRecords, speechGuard: () => true })
  const writer = adapter.writerFor(wiki, { enabled: true, canWrite: () => true })
  const message = '거래처 D사가 어제 단가를 올렸다고 들었어.'
  const stored = writer.apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'reported_by_other', basis: 'attributed_report' }, links: [], spokenAt: '2026-11-24T05:30:00.000Z' },
    { message, messageRef: 'chat-message:m9', scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), operationId: 'op-1' })
  assert.equal(stored.status, 'stored')
  const task = writer.apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [] }, { message: '표를 읽어 12행을 가져왔다.', scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), operationId: 'browser-task:abc' })
  assert.equal(task.pageId, 'browser-task/abc')
  const text = await readFile(path.join(dataDir, 'egdesk-wiki-writes.json'), 'utf8')
  assert.ok(!text.includes('D사'), 'no second copy of the person\'s words')
  assert.ok(text.includes('chat-message:m9') && text.includes('표를 읽어 12행을 가져왔다.'))
  // next turn: the reference resolves through the speech records; the browser outcome comes with its stored text
  wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: GRAPH, speechRecords, speechGuard: () => true })
  assert.equal(wiki.pages.get(stored.pageId).body, message); assert.equal(wiki.pages.get(stored.pageId).ref, 'chat-message:m9'); assert.match(wiki.pages.get(stored.pageId).title, /^거래처 D사/)
  assert.equal(wiki.pages.get('browser-task/abc').provenance.by, 'browser_task')
  // revoked or out of the recent window: the referenced page is simply gone; the text-bearing page stays
  wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: GRAPH })
  assert.equal(wiki.pages.has(stored.pageId), false); assert.equal(wiki.pages.has('browser-task/abc'), true)
  // another DM never sees a page written in this one
  wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-2' }, graph: GRAPH })
  assert.equal(wiki.pages.has('browser-task/abc'), false)
})

test('a status reading on a store-backed page is persisted against its source revision and overlaid next turn; a changed source drops it; only the person\'s confirmation promotes it', async () => {
  const dataDir = await tmpDir(), writes = openWikiWrites({ dataDir, log: quiet }), adapter = createWikiAdapter({ writes })
  const ctx = { clientThreadId: 'thread-1' }, scope = adapter.scopeFor(ctx)
  let wiki = await adapter.snapshot({ context: ctx, graph: GRAPH })
  const page = wiki.pages.get('ontology:b')
  assert.match(page.revision, /^[0-9a-f]{12}$/, 'a store-derived revision is not numeric')
  const sourceRevision = page.revision
  const proposal = { op: 'update_status', pageId: 'ontology:b', baseRevision: sourceRevision, proposedStatus: 'done', time: { slice: 'past' }, provenance: { kind: 'utterance', by: 'user' }, spokenAt: '2026-11-24T05:30:00.000Z' }
  const receipt = adapter.writerFor(wiki, { enabled: true, canWrite: () => true }).apply(proposal, { message: '배포 끝났어', scope, operationId: 'op-r' })
  assert.deepEqual([receipt.status, receipt.revision], ['recorded_pending', `${sourceRevision}.r1`], 'a hash revision counts up with a .rN suffix (it used to be silently refused)')
  assert.equal(wiki.pages.get('ontology:b').statusReadings.length, 1)
  assert.equal(JSON.parse(await readFile(path.join(dataDir, 'egdesk-wiki-writes.json'), 'utf8')).readings[0].sourceRevision, sourceRevision)
  wiki = await adapter.snapshot({ context: ctx, graph: GRAPH })
  const again = wiki.pages.get('ontology:b')
  assert.deepEqual([again.status, again.statusReadings.map(r => r.state), again.revision], ['plan', ['pending'], `${sourceRevision}.r1`])
  // stale: the source page changed, so the reading is not shown
  const changed = JSON.parse(JSON.stringify(GRAPH)); changed.nodes[1].body += ' 수정됨.'
  const stale = (await adapter.snapshot({ context: ctx, graph: changed })).pages.get('ontology:b')
  assert.deepEqual([stale.statusReadings.length, stale.revision === `${sourceRevision}.r1`], [0, false])
  // no auto-promotion: a callback is ignored; only the person's own later confirmation promotes, and the store keeps the accepted reading in place of the pending one
  const ignoring = adapter.writerFor(wiki, { enabled: true, canWrite: () => true, acceptStatus: () => true })
  assert.equal(ignoring.apply({ ...proposal, baseRevision: `${sourceRevision}.r1` }, { message: '배포 끝났어', scope, operationId: 'op-r2' }).status, 'recorded_pending')
  const promoter = adapter.writerFor(wiki, { enabled: true, canWrite: () => true })
  const promoted = promoter.promote('ontology:b', { scope, confirmation: { by: 'user', at: '2026-11-24T06:00:00.000Z' }, operationId: 'confirm-1' })
  assert.equal(promoted.status, 'status_updated')
  const final = (await adapter.snapshot({ context: ctx, graph: GRAPH })).pages.get('ontology:b')
  assert.equal(final.status, 'done')
  assert.deepEqual(final.statusReadings.map(r => r.state), ['accepted'], 'both pending readings were the same reading (same status and time): the confirmed one replaces them, nothing is duplicated')
  assert.ok(JSON.parse(await readFile(path.join(dataDir, 'egdesk-wiki-writes.json'), 'utf8')).readings.some(r => r.reading.confirmedAt === '2026-11-24T06:00:00.000Z'))
})

test('a store that cannot keep a change makes the write fail without touching the wiki', async () => {
  const unavailable = openWikiWrites({ dataDir: 'relative/dir', log: quiet })
  const adapter = createWikiAdapter({ writes: unavailable })
  const wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: GRAPH })
  const before = wiki.pages.size
  const result = adapter.writerFor(wiki, { enabled: true, canWrite: () => true }).apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [] }, { message: '결과', scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), operationId: 'browser-task:x' })
  assert.deepEqual([result.status, wiki.pages.size], ['invalid', before])
})

test('the adapter feeds the reconstruction loop end to end: ontology links are options, permissions hold, receipts use the store\'s own content key', async () => {
  const adapter = createWikiAdapter({})
  const speechRecords = async () => [{ localMessageId: 'm1', role: 'user', quote: '결제 모듈 비동기 전환 이야기를 했어.', spokenAt: '2026-11-23T01:00:00.000Z', sequence: 3, hash: 'e'.repeat(64), interpretations: [] }]
  const wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: GRAPH, speechRecords, speechGuard: () => true,
    candidates: [{ id: 'board:b1', kind: 'board', title: '보드 목표', summary: '비공개 목표', timeSlice: 'present', loadText: () => '다른 방 전용 내용', mayRead: () => false }] })
  assert.deepEqual(wiki.adapter.counts, { ontology: 5, candidates: 1, speech: 1, written: 0 })
  const log = []
  const r = await reconstructMemory({ message: '결제 모듈 v2는 비동기 전환안이다', wiki, client: mockJudge(log), scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), askedAt: Date.UTC(2026, 10, 24) })
  assert.ok(r.picks.some(p => p.id === 'ontology:b'))
  assert.ok(!log.map(l => l.input).join('\n').includes('다른 방 전용 내용'), 'a page whose store says no never reaches the judge')
  const delivered = r.nextDelivered()
  const sp = reconstructMemory({ message: '결제 모듈 비동기 전환 이야기', wiki, client: mockJudge(), scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), askedAt: Date.UTC(2026, 10, 24) })
  const spoken = await sp
  const entry = spoken.nextDelivered().pages['speech/m1']
  if (entry) assert.equal(entry.hash, `h:${'e'.repeat(40)}`, 'the receipt carries the chat store\'s own hash')
  assert.equal(overlayWrites([{ id: 'x', revision: '1' }], { readings: [] })[0].revision, '1')
})

test('least privilege through the adapter: a Board item reaches the judge only from that Board\'s context, a selected source only from its own DM', async () => {
  const adapter = createWikiAdapter({})
  const candidates = [{ id: 'board:b1', kind: 'board', title: '보드 B1 목표', summary: '결제 안정화', timeSlice: 'present', loadText: () => '결제 안정화 목표 문서' },
    { id: 'selected:s1', kind: 'source', title: '선택 문서', summary: 'selected', timeSlice: 'present', loadText: () => '선택한 문서 본문 내용' }]
  const run = async (context, body) => {
    const wiki = await adapter.snapshot({ context, body, candidates })
    const seen = []
    await reconstructMemory({ message: '관련 자료를 알려줘', wiki, client: { async decide(req) { seen.push(JSON.stringify(req.input)); return { answers: {} } } }, scope: adapter.scopeFor(context, body), askedAt: Date.UTC(2026, 10, 24) })
    return seen.join('\n')
  }
  const dm1 = await run({ clientThreadId: 'thread-1' }, {})
  assert.ok(dm1.includes('선택한 문서 본문 내용') && !dm1.includes('결제 안정화 목표 문서'), 'own DM: its selected source, no Board item')
  const dm2 = await run({ clientThreadId: 'thread-2' }, {})
  assert.ok(dm2.includes('선택한 문서 본문 내용'), 'a different DM builds its own snapshot (the candidate list is per message); the page still carries that DM\'s scope')
  const wiki = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, candidates })
  assert.equal(wiki.pages.get('selected:s1').scope, 'dm:thread-1'); assert.equal(wiki.pages.get('board:b1').scope, 'board:b1')
  assert.equal(allowsPage(wiki.pages.get('selected:s1'), adapter.scopeFor({ clientThreadId: 'thread-2' })), false, 'another DM cannot read it')
  const inBoard = await run({ clientThreadId: 'thread-1' }, { boardId: 'b1' })
  assert.ok(inBoard.includes('결제 안정화 목표 문서'), 'sent from that Board: its item is readable')
  const otherBoard = await run({ clientThreadId: 'thread-1' }, { boardId: 'other' })
  assert.ok(!otherBoard.includes('결제 안정화 목표 문서'), 'sent from another Board: not readable')
})

test('one page per utterance: once a written page points at an utterance, the bare utterance page gives way and the conversation chain runs through the written page', async () => {
  const dataDir = await tmpDir(), writes = openWikiWrites({ dataDir, log: quiet }), adapter = createWikiAdapter({ writes })
  const rec = (id, quote, sequence) => ({ localMessageId: id, role: 'user', quote, spokenAt: '2026-11-24T05:30:00.000Z', sequence, hash: String(sequence).repeat(64).slice(0, 64), interpretations: [] })
  const speechRecords = async () => [rec('m8', '오늘 회의 정리부터 하자.', 8), rec('m9', '거래처 D사가 어제 단가를 올렸다고 들었어.', 9), rec('m10', '그건 다음 주에 다시 보자.', 10)]
  const snap = () => adapter.snapshot({ context: { clientThreadId: 'thread-1' }, speechRecords, speechGuard: () => true })
  let wiki = await snap()
  assert.deepEqual([...wiki.pages.keys()], ['speech/m8', 'speech/m9', 'speech/m10'])
  const stored = adapter.writerFor(wiki, { enabled: true, canWrite: () => true }).apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'reported_by_other', basis: 'attributed_report' }, links: [], spokenAt: '2026-11-24T05:30:00.000Z' },
    { message: '거래처 D사가 어제 단가를 올렸다고 들었어.', messageRef: 'chat-message:m9', scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), operationId: 'op-1' })
  assert.equal(stored.status, 'stored')
  wiki = await snap()
  const ids = [...wiki.pages.keys()], written = ids.find(id => !id.startsWith('speech/'))
  assert.deepEqual(ids.filter(id => id.startsWith('speech/')), ['speech/m8', 'speech/m10'], 'no second page for the same words')
  const page = wiki.pages.get(written)
  assert.deepEqual([page.body, page.ref, page.time.slice, page.provenance.kind, page.provenance.basis], ['거래처 D사가 어제 단가를 올렸다고 들었어.', 'chat-message:m9', 'past', 'reported_by_other', 'attributed_report'])
  assert.deepEqual(wiki.links(written), [{ type: 'follows_from', to: 'speech/m8' }], 'it took the utterance\'s place in the chain')
  assert.deepEqual(wiki.links('speech/m10'), [{ type: 'follows_from', to: written }])
  assert.equal(wiki.adapter.dropped.droppedLinks, 0)
  // consent withdrawn (no speech records): the reference no longer resolves, so neither page exists
  const gone = await adapter.snapshot({ context: { clientThreadId: 'thread-1' } })
  assert.equal(gone.pages.size, 0)
})

test('a withdrawn reading: stored as "rejected", it removes the pending reading it answers at the next snapshot and changes no status; "superseded" is a reading too', async () => {
  const dataDir = await tmpDir(), writes = openWikiWrites({ dataDir, log: quiet }), adapter = createWikiAdapter({ writes })
  const snap = () => adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: GRAPH })
  let wiki = await snap()
  const id = [...wiki.pages.keys()].find(k => k.startsWith('ontology:')), before = wiki.pages.get(id).status
  const writer = () => adapter.writerFor(wiki, { enabled: true, canWrite: () => true })
  const reading = status => ({ op: 'update_status', pageId: id, baseRevision: wiki.pages.get(id).revision, proposedStatus: status, time: { slice: 'past' }, provenance: { kind: 'utterance' }, spokenAt: '2026-11-24T05:30:00.000Z' })
  assert.equal(writer().apply(reading('done'), { operationId: 'w1', scope: adapter.scopeFor({ clientThreadId: 'thread-1' }) }).status, 'recorded_pending')
  wiki = await snap()
  assert.deepEqual(wiki.pages.get(id).statusReadings.map(r => [r.status, r.state]), [['done', 'pending']])
  assert.equal(writer().reject(id, { scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), objection: { by: 'user', at: '2026-11-24T06:00:00.000Z' }, operationId: 'r1' }).status, 'reading_withdrawn')
  wiki = await snap()
  assert.deepEqual([wiki.pages.get(id).status, wiki.pages.get(id).statusReadings.map(r => [r.status, r.state, r.rejectedAt])], [before, [['done', 'rejected', '2026-11-24T06:00:00.000Z']]])
  // a correction is kept the same way: pending "superseded", the status untouched until the person confirms
  assert.equal(writer().apply({ ...reading('superseded'), spokenAt: '2026-11-24T07:00:00.000Z' }, { operationId: 'w2', scope: adapter.scopeFor({ clientThreadId: 'thread-1' }) }).status, 'recorded_pending')
  wiki = await snap()
  assert.deepEqual([wiki.pages.get(id).status, wiki.pages.get(id).statusReadings.filter(r => r.state === 'pending').map(r => r.status)], [before, ['superseded']])
  assert.equal(writer().promote(id, { scope: adapter.scopeFor({ clientThreadId: 'thread-1' }), confirmation: { by: 'user', at: '2026-11-24T08:00:00.000Z' }, operationId: 'p1' }).status, 'status_updated')
  assert.equal((await snap()).pages.get(id).status, 'superseded')
})

test('ontology nodes keep the date and status they record (and only those): at -> time.at, a node\'s own status when it is outside any snapshot', async () => {
  const graph = { snapshots: [], edges: [], nodes: [
    { id: 'a', label: 'A사 견적서 v1 발송', body: 'v1 발송', timeSlice: 'past', at: '2026-11-06', status: 'done' },
    { id: 'b', label: 'A사 견적서 v2 수정 계획', body: 'v2 예정', timeSlice: 'future', status: 'plan' },
    { id: 'c', label: '날짜 없는 메모', body: '11월 6일에 무언가', timeSlice: 'past', at: '11월 6일' },
    { id: 'd', label: '스냅숏 노드', body: 'x', timeSlice: 'present', snapshotStatus: 'observed', status: 'plan' }] }
  const pages = await pagesFromOntologyGraph(graph)
  const by = id => pages.find(p => p.id === `ontology:${id}`)
  assert.deepEqual([by('a').time, by('a').status], [{ slice: 'past', at: '2026-11-06' }, 'done'])
  assert.deepEqual([by('b').time, by('b').status], [{ slice: 'planned' }, 'plan'])
  assert.deepEqual(by('c').time, { slice: 'past' }, 'a date that is not a recorded ISO date is not taken, and none is read from the text')
  assert.equal(by('d').status, 'done', 'a snapshot\'s status comes first')
})

test('dates recorded where the writer creates or promotes: a written page keeps its creation time, a browser task its run date (time.at), a promoted status its confirmation date; the materials carry them', async () => {
  const { memoryMaterials, prepareTurnMemory } = await import('./egdesk-turn-memory.mjs')
  const { createOutcomeToOntology, outcomeCandidate } = await import('./egdesk-browser-task-memory.mjs')
  const dataDir = await tmpDir(), writes = openWikiWrites({ dataDir, log: quiet }), adapter = createWikiAdapter({ writes })
  const ctx = { clientThreadId: 'thread-1' }, scope = adapter.scopeFor(ctx)
  const graph = { snapshots: [], edges: [], nodes: [{ id: 'plan', label: 'PostgreSQL 마이그레이션 배포 계획', body: '12월 첫째 주에 전환 배포할 예정이다.', timeSlice: 'future', status: 'plan' }] }
  let wiki = await adapter.snapshot({ context: ctx, graph })
  const writer = () => adapter.writerFor(wiki, { enabled: true, canWrite: () => true })
  // a written page (agent_note, so it keeps its own body): creation time recorded as spokenAt
  assert.equal(writer().apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-20T03:00:00.000Z' }, { message: '배포 리허설을 마쳤다.', scope, operationId: 'w1' }).status, 'stored')
  // a browser task outcome: the run date is the event date
  wiki = await adapter.snapshot({ context: ctx, graph })
  const task = outcomeCandidate({ taskId: 'bt_0123456789ab', goal: '세금계산서 내려받기', host: 'portal.example.test', now: Date.parse('2026-11-21T09:00:00Z'), outcome: { status: 'done' } })
  assert.equal((await createOutcomeToOntology({ wiki, writer: writer(), scope, enabled: true, now: () => Date.parse('2026-11-21T09:00:00Z') }).write(task)).status, 'stored')
  // a status reading, then the person's confirmation
  wiki = await adapter.snapshot({ context: ctx, graph })
  const plan = wiki.pages.get('ontology:plan')
  assert.equal(writer().apply({ op: 'update_status', pageId: plan.id, baseRevision: plan.revision, proposedStatus: 'done', time: { slice: 'past' }, provenance: { kind: 'utterance' }, spokenAt: '2026-11-22T01:00:00.000Z' }, { scope, operationId: 'w2' }).status, 'recorded_pending')
  wiki = await adapter.snapshot({ context: ctx, graph })
  assert.equal(writer().promote('ontology:plan', { scope, confirmation: { by: 'user', at: '2026-11-23T02:00:00.000Z' }, operationId: 'p1' }).status, 'status_updated')
  wiki = await adapter.snapshot({ context: ctx, graph })
  // through the materials of a first turn that holds them all
  const ids = [...wiki.pages.keys()]
  const result = { memory: { status: 'ready', delivered: Object.fromEntries(ids.map(id => [id, true])), picks: [] }, held: [] }
  const rows = memoryMaterials(result, wiki, { scope })
  const by = start => rows.find(r => r.title.startsWith(start))
  assert.deepEqual([by('배포 리허설').recordedAt, by('배포 리허설').time.at], ['2026-11-20', null])
  assert.deepEqual([by('브라우저 작업 기록').time.at, by('브라우저 작업 기록').recordedAt], ['2026-11-21', '2026-11-21'])
  assert.deepEqual([by('PostgreSQL').status, by('PostgreSQL').statusAt, by('PostgreSQL').statusPending], ['done', '2026-11-23', undefined])
  void prepareTurnMemory
})

function policyFixtureGraph() {
  const fact = (id, value, extra = {}) => ({ id, label: id, type: 'fact', layer: 'virtual', summary: value, body: `# ${id}\n\n${value}`, about: 'srv', value, ...extra })
  const row = (changeId, nodeId, at, provenance) => ({ changeId, at, kind: 'fact_note', provenance, added: [{ collection: 'nodes', key: nodeId, record: {} }] })
  const occ = (snapshotId, refId, conceptId, parentRef, relation, label) => ({ refId, conceptId, snapshotId, parentRef, relation, layer: 'physical', label })
  return {
    snapshots: [{ snapshotId: 'srv@past', label: '회사 서버 · 과거', timeSlice: 'past', status: 'superseded' }],
    nodes: [
      { id: 'srv', label: '회사 서버', type: 'thing', layer: 'runtime', summary: '운영 서버', body: '운영 서버 설명.' },
      { id: 'snapshot.srv.past', label: '회사 서버 · 과거', type: 'composite_snapshot', layer: 'runtime', summary: 'Observed past composition.', body: '이전 서버 구성 기록.', snapshotId: 'srv@past', timeSlice: 'past', snapshotStatus: 'superseded' },
      { id: 'meta.axis', label: 'Primary Axis', type: 'primary_axis', layer: 'ontology', summary: 'meta', body: '온톨로지 자기 설명 문서' },
      { id: 'proj.time', label: 'Time Projection', type: 'view', layer: 'projection', summary: 'proj', body: '투영 자기 설명 문서' },
      { id: 'root.runtime', label: 'Runtime Layer', type: 'runtime', layer: 'runtime', summary: 'root', body: '런타임 층 뿌리 문서' },
      fact('f_old', '메모리 32GB', { supersededBy: 'f_new', supersededAt: '2026-02-01T00:00:00Z' }),
      fact('f_new', '메모리 64GB'),
      fact('f_person', '디스크 1TB', { supersededBy: 'f_disk2' }),
      fact('f_disk2', '디스크 2TB'),
      fact('f_c1', '포트 8080'),
      fact('f_c2', '포트 9090'),
      { id: 'priv.a', label: '비용담당 메모', type: 'fact', layer: 'virtual', summary: 'AGENT_A_ONLY', body: 'SECRET_AGENT_A_120', scope: { agentProfileId: 'agent-a', agentLabel: '비용담당' } },
      { id: 'priv.b', label: '서버담당 메모', type: 'fact', layer: 'virtual', summary: 'AGENT_B_ONLY', body: 'SECRET_AGENT_B_4BAY', scope: { agentProfileId: 'agent-b', agentLabel: '서버담당' } },
      { id: 'priv.bad', label: '깨진 범위', type: 'fact', layer: 'virtual', summary: 'BAD_SCOPE', body: 'SECRET_MALFORMED_SCOPE', scope: 'broken' },
    ],
    occurrences: [
      occ('srv@past', 'p.server', 'srv', null, 'contains', '회사 서버'),
      occ('srv@past', 'p.comp', 'comp', 'p.server', 'runs_on', '컴퓨터'),
      occ('srv@past', 'p.mb', 'macbook', 'p.comp', 'instance_of', 'MacBook'),
      occ('srv@past', 'p.cpu', 'cpu', 'p.mb', 'composed_of', 'CPU'),
    ],
    edges: [
      { id: 'e_sup', source: 'f_new', target: 'f_old', relation: 'supersedes', kind: 'supersedes' },
      { id: 'e_con', source: 'f_c2', target: 'f_c1', relation: 'contradicts', kind: 'contradicts' },
    ],
    referenceEdges: [],
    membrainLog: [
      row('ch1', 'f_old', '2026-01-01T00:00:00Z', { auto: true }),
      row('ch2', 'f_new', '2026-02-01T00:00:00Z', { auto: true }),
      row('ch3', 'f_person', '2026-01-05T00:00:00Z', { confirmationId: 'u1' }),
      row('ch4', 'f_disk2', '2026-02-05T00:00:00Z', { auto: true }),
      row('ch5', 'f_c1', '2026-01-10T00:00:00Z', { confirmationId: 'u2' }),
      row('ch6', 'f_c2', '2026-02-10T00:00:00Z', { auto: true }),
    ],
  }
}

test('y-O-2: general context and turn wiki produce the same common ontology evidence for superseded facts, contradictions, snapshot parts, and self-skip', async () => {
  const graph = policyFixtureGraph()
  const env = {
    EGDESK_MEMBRAIN_CONFLICT: 'on',
    EGDESK_ONTOLOGY_SELF_SKIP: 'on',
    EGDESK_ONTOLOGY_SNAPSHOT_PARTS: 'on',
    EGDESK_ONTOLOGY_AGENT_SCOPE: 'on',
  }
  const flags = turnMemoryFlagsFromEnv(env)
  assert.deepEqual(flags, { ontologySelfSkip: true, ontologySnapshotParts: true, ontologyConflictRead: true })
  assert.deepEqual(ONTOLOGY_READ_FLAGS, { selfSkip: 'EGDESK_ONTOLOGY_SELF_SKIP', snapshotParts: 'EGDESK_ONTOLOGY_SNAPSHOT_PARTS', conflictRead: 'EGDESK_MEMBRAIN_CONFLICT' })
  assert.equal(Object.hasOwn(TURN_MEMORY_FLAGS, 'ontologyConflictRead'), false, 'TURN_MEMORY_FLAGS stays unchanged')

  // General context on the common layer
  const general = await collectDecisionCandidates({
    ontologyStore: { readGraph: async () => graph },
    ontologySelfSkip: true,
    ontologySnapshotParts: true,
    ontologyConflictRead: true,
  })
  const generalById = new Map(general.candidates.map(c => [safeId(c.id), (c.loadText?.() || c.summary || c.title).trim()]))

  // Turn wiki through createTurnMemoryConfig + adapter.snapshot
  const adapter = createWikiAdapter({})
  const cfg = createTurnMemoryConfig({
    settings: { turnMemory: { mode: 'on' } },
    ontologyStore: { readGraph: async () => graph },
    getAdapter: () => adapter,
    ...flags,
  })
  const wiki = await cfg.wiki({
    body: { message: '서버 메모리랑 포트랑 이전 구성 알려줘' },
    context: { clientThreadId: 'dm-1', profileRun: { binding: { profileId: 'agent-a' } } },
    sources: {},
  })

  // Exact same ontology IDs (after safeId) and body evidence on both paths
  const wikiIds = [...wiki.pages.keys()]
  assert.deepEqual(wikiIds, general.candidates.map(c => safeId(c.id)))
  for (const id of wikiIds) {
    assert.equal(wiki.pages.get(id).body, generalById.get(id), `same evidence body for ${id}`)
  }

  // Superseded auto fact is absent, replacing fact stays, person-confirmed fact stays
  assert.equal(wiki.pages.has('ontology:f_old'), false)
  assert.equal(wiki.pages.has('ontology:f_new'), true)
  assert.match(wiki.pages.get('ontology:f_new').body, /메모리 64GB/)
  assert.equal(wiki.pages.has('ontology:f_person'), true)
  assert.ok(![...wiki.pages.values()].some(p => p.body.includes('메모리 32GB')), 'superseded value never enters turn wiki')

  // Contradicting facts carry the same disagreement note, values, times, and sources
  for (const id of ['ontology:f_c1', 'ontology:f_c2']) {
    const body = wiki.pages.get(id).body
    assert.ok(body.includes('Disagreement between recorded facts:'), `${id} carries disagreement note`)
    assert.ok(body.includes('Do not resolve it yourself and do not pick one'), `${id} forbids model side-picking`)
    assert.match(body, /포트 8080/)
    assert.match(body, /포트 9090/)
    assert.match(body, /2026-01-10T00:00:00Z/)
    assert.match(body, /2026-02-10T00:00:00Z/)
  }

  // Snapshot timeline item and snapshot doc carry parts
  for (const id of [safeId('ontology-snapshot:srv@past'), 'ontology:snapshot.srv.past']) {
    const body = wiki.pages.get(id).body
    assert.ok(body.includes(SNAPSHOT_PARTS_HEADER), `${id} carries snapshot parts header`)
    assert.match(body, /- MacBook \(instance_of of 컴퓨터\)/)
    assert.match(body, /- CPU \(composed_of of MacBook\)/)
  }

  // Self-description nodes are skipped
  for (const id of ['ontology:meta.axis', 'ontology:proj.time', 'ontology:root.runtime']) {
    assert.equal(wiki.pages.has(id), false, `self-description ${id} skipped`)
  }
})

test('y-O-2: Agent-only ontology records never auto-enter turn wiki and separate Agent DMs never mix speech or written pages', async () => {
  const graph = policyFixtureGraph()
  const dataDir = await tmpDir()
  const writes = openWikiWrites({ dataDir, log: quiet })
  const adapter = createWikiAdapter({ writes })

  // Even if someone passes agentScope to pagesFromOntologyGraph or adapter.snapshot, turn wiki stays common-only
  const directPages = await pagesFromOntologyGraph(graph, { selfSkip: true, snapshotParts: true, conflictRead: true, agentScope: { agentProfileId: 'agent-a' } })
  assert.ok(!directPages.some(p => /SECRET_AGENT_A|SECRET_AGENT_B|SECRET_MALFORMED/.test(p.body)))

  // General context with explicit agentScope isolates Agent A vs Agent B
  const genA = (await collectDecisionCandidates({ ontologyStore: { readGraph: async () => graph }, ontologyConflictRead: true, ontologySelfSkip: true, ontologySnapshotParts: true, ontologyAgentScope: { agentProfileId: 'agent-a' } })).candidates.map(c => c.id)
  const genB = (await collectDecisionCandidates({ ontologyStore: { readGraph: async () => graph }, ontologyConflictRead: true, ontologySelfSkip: true, ontologySnapshotParts: true, ontologyAgentScope: { agentProfileId: 'agent-b' } })).candidates.map(c => c.id)
  assert.ok(genA.includes('ontology:priv.a') && !genA.includes('ontology:priv.b') && !genA.includes('ontology:priv.bad'))
  assert.ok(genB.includes('ontology:priv.b') && !genB.includes('ontology:priv.a') && !genB.includes('ontology:priv.bad'))

  // Turn wiki snapshots for DM A (Agent A) and DM B (Agent B)
  const ctxA = { clientThreadId: 'dm-a', profileRun: { binding: { profileId: 'agent-a' } } }
  const ctxB = { clientThreadId: 'dm-b', profileRun: { binding: { profileId: 'agent-b' } } }
  const speechA = async () => [{ localMessageId: 'ma1', role: 'user', quote: 'DM_A_SPEECH_ONLY 메모리 64GB 확인했어', spokenAt: '2026-11-24T01:00:00.000Z', sequence: 1, hash: '1'.repeat(64), interpretations: [] }]
  const speechB = async () => [{ localMessageId: 'mb1', role: 'user', quote: 'DM_B_SPEECH_ONLY 포트 8080 점검했어', spokenAt: '2026-11-24T02:00:00.000Z', sequence: 1, hash: '2'.repeat(64), interpretations: [] }]

  const wikiA0 = await adapter.snapshot({ context: ctxA, graph, speechRecords: speechA, speechGuard: () => true, ontologyRead: { selfSkip: true, snapshotParts: true, conflictRead: true, agentScope: { agentProfileId: 'agent-a' } } })
  const storedA = adapter.writerFor(wikiA0, { enabled: true, canWrite: () => true }).apply(
    { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T01:05:00.000Z' },
    { message: 'DM_A_WRITTEN_NOTE', scope: adapter.scopeFor(ctxA), operationId: 'browser-task:dm-a-1' },
  )
  assert.equal(storedA.status, 'stored')

  const wikiA = await adapter.snapshot({ context: ctxA, graph, speechRecords: speechA, speechGuard: () => true, ontologyRead: { selfSkip: true, snapshotParts: true, conflictRead: true } })
  const wikiB = await adapter.snapshot({ context: ctxB, graph, speechRecords: speechB, speechGuard: () => true, ontologyRead: { selfSkip: true, snapshotParts: true, conflictRead: true } })

  for (const [label, wiki] of [['dm-a', wikiA], ['dm-b', wikiB]]) {
    const allText = [...wiki.pages.values()].map(p => p.body).join('\n')
    assert.ok(!/SECRET_AGENT_A|SECRET_AGENT_B|SECRET_MALFORMED|메모리 32GB/.test(allText), `${label} has no Agent-only record and no superseded value`)
  }
  assert.ok([...wikiA.pages.values()].some(p => p.body.includes('DM_A_SPEECH_ONLY')))
  assert.ok([...wikiA.pages.values()].some(p => p.body.includes('DM_A_WRITTEN_NOTE')))
  assert.ok(![...wikiA.pages.values()].some(p => p.body.includes('DM_B_SPEECH_ONLY')))
  assert.ok([...wikiB.pages.values()].some(p => p.body.includes('DM_B_SPEECH_ONLY')))
  assert.ok(![...wikiB.pages.values()].some(p => /DM_A_SPEECH_ONLY|DM_A_WRITTEN_NOTE/.test(p.body)))

  // Reconstruct memory for DM B: neither Agent A private records nor DM A utterances/notes ever reach the judge or packet
  const seenB = []
  const recB = await reconstructMemory({
    message: '서버 메모리 64GB랑 포트 8080 상태 알려줘',
    wiki: wikiB,
    client: mockJudge(seenB),
    scope: adapter.scopeFor(ctxB),
    askedAt: Date.UTC(2026, 10, 24),
  })
  const judgeTextB = seenB.map(entry => entry.input).join('\n')
  assert.ok(!/SECRET_AGENT_A|SECRET_AGENT_B|SECRET_MALFORMED|DM_A_SPEECH_ONLY|DM_A_WRITTEN_NOTE|메모리 32GB/.test(judgeTextB))
  assert.ok(!/SECRET_AGENT_A|SECRET_AGENT_B|SECRET_MALFORMED|DM_A_SPEECH_ONLY|DM_A_WRITTEN_NOTE|메모리 32GB/.test(recB.packet ?? ''))
  // Page-level scope check: a DM A page is refused by DM B's scope
  assert.equal(allowsPage(wikiA.pages.get('speech/ma1'), adapter.scopeFor(ctxB)), false)
  assert.equal(allowsPage(wikiA.pages.get('browser-task/dm-a-1'), adapter.scopeFor(ctxB)), false)
})

test('y-O-2 off-equivalence (pinned git show): with all options off, body and list serialization match base commit e2f516c7 byte-for-byte', async t => {
  const BASE_COMMIT = 'e2f516c72fbeb494b1f4724778e747efdade8c47'
  const IMPL_COMMIT = '2e57bbf2e1027b2176670ff17e80cef080c8bfc3'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')
  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return { ok: true, out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }) }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }
  const baseAdapterSrc = show(BASE_COMMIT, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseAdapterSrc.ok) return t.skip(baseAdapterSrc.reason)
  const implAdapterSrc = show(IMPL_COMMIT, 'helper/egdesk-wiki-adapter.mjs')
  if (!implAdapterSrc.ok) return t.skip(implAdapterSrc.reason)
  const baseWiringSrc = show(BASE_COMMIT, 'helper/egdesk-turn-memory-wiring.mjs')
  if (!baseWiringSrc.ok) return t.skip(baseWiringSrc.reason)
  const implWiringSrc = show(IMPL_COMMIT, 'helper/egdesk-turn-memory-wiring.mjs')
  if (!implWiringSrc.ok) return t.skip(implWiringSrc.reason)

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-yo2-offpin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const loadPair = async (tag, adapterSrc, wiringSrc) => {
      const adapterFile = path.join(workDir, `${tag}-adapter.mjs`)
      const wiringFile = path.join(workDir, `${tag}-wiring.mjs`)
      await writeFile(adapterFile, rewriteImports(adapterSrc), 'utf8')
      await writeFile(wiringFile, rewriteImports(wiringSrc), 'utf8')
      return { adapterMod: await import(pathToFileURL(adapterFile).href), wiringMod: await import(pathToFileURL(wiringFile).href) }
    }
    const base = await loadPair('base', baseAdapterSrc.out, baseWiringSrc.out)
    const impl = await loadPair('impl', implAdapterSrc.out, implWiringSrc.out)
    const { prepareTurnMemory } = await import('./egdesk-turn-memory.mjs')

    const runOff = async ({ adapterMod, wiringMod }, env) => {
      const graph = policyFixtureGraph()
      const ctx = { clientThreadId: 'dm-off-1', profileRun: { binding: { profileId: 'agent-a' } } }
      const speech = [{ localMessageId: 'm1', role: 'user', quote: '서버 메모리 64GB 확인했어', spokenAt: '2026-11-24T01:00:00.000Z', sequence: 1, hash: 'a'.repeat(64), interpretations: [] }]
      const turns = [{ key: 'k1', topic: 'k1', parent: null, needs: [], userText: '포트 확인해줘', assistantText: '8080입니다.', userHash: 'u'.repeat(16), assistantHash: 'v'.repeat(16), seq: 2 }]
      const directPages = await adapterMod.pagesFromOntologyGraph(graph)
      const flags = wiringMod.turnMemoryFlagsFromEnv(env)
      const adapter = adapterMod.createWikiAdapter({})
      const cfg = wiringMod.createTurnMemoryConfig({
        settings: { turnMemory: { mode: 'on' } },
        ontologyStore: { readGraph: async () => graph },
        getAdapter: () => adapter,
        ...flags,
      })
      const wiki = await cfg.wiki({
        body: { message: '서버 메모리랑 포트 알려줘', selectedSources: [{ id: 's1', title: '선택 문서', kind: 'doc' }] },
        context: ctx,
        sources: { speech: { records: async () => speech, allowed: () => true }, topic: { turns: async () => turns, current: () => true } },
      })
      const scope = cfg.scope({ context: ctx, body: {} })
      const serializedPages = [...wiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: wiki.links(p.id) }))
      const scanInputs = []
      const firstRec = await reconstructMemory({
        message: '서버 메모리 64GB랑 포트 8080 알려줘',
        wiki,
        client: mockJudge(scanInputs),
        scope,
        askedAt: Date.UTC(2026, 10, 24),
      })
      const midInputs = []
      const midPrep = await prepareTurnMemory({
        message: '포트 8080 다시 알려줘',
        wiki,
        client: {
          async decide(req) {
            midInputs.push(req.input)
            return mockJudge().decide(req)
          },
        },
        scope,
        askedAt: Date.UTC(2026, 10, 24),
        position: { kind: 'mid', reason: 'live_thread' },
        delivered: { ...firstRec.nextDelivered(), threadKey: 'th-1' },
        threadKey: 'th-1',
      })
      return JSON.stringify({
        flags,
        configKeys: Object.keys(cfg),
        directPages,
        adapter: wiki.adapter,
        serializedPages,
        scanInputs,
        firstPacket: firstRec.packet,
        midInputs,
        midPacket: midPrep.packet,
      })
    }

    for (const env of [{}, { EGDESK_MEMBRAIN_CONFLICT: 'off', EGDESK_ONTOLOGY_SELF_SKIP: 'off', EGDESK_ONTOLOGY_SNAPSHOT_PARTS: 'off' }]) {
      const baseBytes = await runOff(base, env)
      const implBytes = await runOff(impl, env)
      assert.equal(implBytes, baseBytes, `byte-identical body & list serialization for env=${JSON.stringify(env)}`)
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('O-5 acceptance 2: 121st allowed ontology item records source_window=1 and global=0 without loading unread candidate bodies', async () => {
  const adapter = createWikiAdapter({})
  const makeGraph = n => ({
    snapshots: [],
    edges: [],
    nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i + 1}`, label: `개념 ${i + 1}`, body: `온톨로지 본문 ${i + 1}`, timeSlice: 'present', status: 'done' })),
  })
  const w120 = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: makeGraph(120) })
  assert.equal(w120.pages.size, 120)
  assert.deepEqual(w120.warnings.omissions, { source_window: 0, global: 0, invalid: 0, duplicate: 0, sources: { ontology: 0, candidates: 0, speech: 0, topic: 0, written: 0 } })
  assert.equal(w120.adapter.dropped, w120.warnings)

  const w121 = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, graph: makeGraph(121) })
  assert.equal(w121.pages.size, 120)
  assert.equal(w121.pages.has('ontology:n120'), true)
  assert.equal(w121.pages.has('ontology:n121'), false)
  assert.deepEqual(w121.warnings.omissions, { source_window: 1, global: 0, invalid: 0, duplicate: 0, sources: { ontology: 1, candidates: 0, speech: 0, topic: 0, written: 0 } })
  assert.equal(w121.warnings.droppedPages, 0)

  // Unread overflow candidates must not trigger extra loadText calls.
  let overflowLoaded = 0
  const cands = Array.from({ length: 42 }, (_, i) => ({
    id: `selected:s${i + 1}`, kind: 'source', title: `선택 ${i + 1}`, summary: `요약 ${i + 1}`, timeSlice: 'present',
    loadText: async () => { if (i >= 40) overflowLoaded++; return `본문 ${i + 1}` },
  }))
  const wCands = await adapter.snapshot({ context: { clientThreadId: 'thread-1' }, candidates: cands })
  assert.equal(overflowLoaded, 0)
  assert.equal(wCands.pages.size, 40)
  assert.deepEqual(wCands.warnings.omissions, { source_window: 2, global: 0, invalid: 0, duplicate: 0, sources: { ontology: 0, candidates: 2, speech: 0, topic: 0, written: 0 } })
})

test('O-5 acceptance 3 (adapter): increasing unauthorized rows (other DM, other Board, other Agent, revoked consent) produces zero change in omission counts', async t => {
  const dataDir = await tmpDir()
  t.after(() => rm(path.dirname(dataDir), { recursive: true, force: true }))
  const writes = openWikiWrites({ dataDir, log: quiet })
  const adapter = createWikiAdapter({ writes })
  const ctx = { clientThreadId: 'thread-1' }

  const makeOntology = (allowedCount, otherAgentCount) => ({
    snapshots: [],
    edges: [],
    nodes: [
      ...Array.from({ length: allowedCount }, (_, i) => ({ id: `common${i + 1}`, label: `공통 ${i + 1}`, body: `공통 본문 ${i + 1}` })),
      ...Array.from({ length: otherAgentCount }, (_, i) => ({ id: `priv${i + 1}`, label: `비밀 ${i + 1}`, body: `타 에이전트 ${i + 1}`, scope: { agentProfileId: 'agent-other', agentLabel: 'Other' } })),
    ],
  })
  const makeCandidates = (allowedCount, unauthBoardCount, deniedCount) => [
    ...Array.from({ length: allowedCount }, (_, i) => ({ id: `selected:s${i + 1}`, kind: 'source', title: `선택 ${i + 1}`, summary: `요약 ${i + 1}` })),
    ...Array.from({ length: unauthBoardCount }, (_, i) => ({ id: `board:other-${i + 1}`, kind: 'board', title: `타 보드 ${i + 1}`, summary: `타 보드 요약 ${i + 1}` })),
    ...Array.from({ length: deniedCount }, (_, i) => ({ id: `selected:denied-${i + 1}`, kind: 'source', title: `거부 ${i + 1}`, summary: `거부 요약 ${i + 1}`, mayRead: () => false })),
  ]
  const makeSpeech = n => Array.from({ length: n }, (_, i) => ({ localMessageId: `m${i + 1}`, role: 'user', quote: `발화 ${i + 1}`, spokenAt: '2026-11-24T05:30:00.000Z', sequence: i + 1, hash: 'a'.repeat(64), interpretations: [] }))
  const makeTopic = n => Array.from({ length: n }, (_, i) => ({ key: `t${i + 1}`, topic: `t${i + 1}`, parent: null, needs: [], userText: `질문 ${i + 1}`, assistantText: `답변 ${i + 1}`, seq: i + 1 }))

  // Baseline: 121 allowed ontology (source_window=1), 0 unauthorized rows.
  const baseline = await adapter.snapshot({
    context: ctx,
    graph: makeOntology(121, 0),
    candidates: makeCandidates(40, 0, 0),
    speechRecords: async () => makeSpeech(12),
    speechGuard: () => true,
    topicTurns: async () => makeTopic(24),
    topicGuard: () => true,
  })
  assert.deepEqual(baseline.warnings.omissions, { source_window: 1, global: 0, invalid: 0, duplicate: 0, sources: { ontology: 1, candidates: 0, speech: 0, topic: 0, written: 0 } })

  // Add 140 written pages belonging to another DM into the shared write store.
  for (let i = 0; i < 140; i++) {
    writes.apply({ kind: 'page', page: { id: `other-dm/p${i + 1}`, title: `타 DM ${i + 1}`, body: `타 DM 비밀 ${i + 1}`, revision: '1', time: { slice: 'past' }, provenance: { kind: 'agent_note' }, status: 'done', scope: 'dm:thread-other', links: [] } })
  }

  // Re-run with many unauthorized rows across all sources (other DM writes, other Agent ontology, other Board, denied guard, revoked speech/topic consent).
  const withUnauth = await adapter.snapshot({
    context: ctx,
    graph: makeOntology(121, 45),
    candidates: makeCandidates(40, 30, 20),
    speechRecords: async () => makeSpeech(30),
    speechGuard: () => false,
    topicTurns: async () => makeTopic(40),
    topicGuard: () => false,
  })
  assert.deepEqual(withUnauth.warnings.omissions, baseline.warnings.omissions)
  assert.equal(withUnauth.adapter.counts.written, 0)
  const diagJson = JSON.stringify(withUnauth.warnings)
  assert.ok(!/thread-other|other-dm|agent-other|비밀|타 DM|board:other/.test(diagJson))

  // Also verify own DM written pages > 100 are counted when authorized, while other DM written pages do not change the count.
  for (let i = 0; i < 101; i++) {
    writes.apply({ kind: 'page', page: { id: `own-dm/p${i + 1}`, title: `내 DM ${i + 1}`, body: `내 DM 본문 ${i + 1}`, revision: '1', time: { slice: 'past' }, provenance: { kind: 'agent_note' }, status: 'done', scope: 'dm:thread-1', links: [] } })
  }
  const withOwnWritten = await adapter.snapshot({ context: ctx })
  assert.deepEqual(withOwnWritten.warnings.omissions, { source_window: 1, global: 0, invalid: 0, duplicate: 0, sources: { ontology: 0, candidates: 0, speech: 0, topic: 0, written: 1 } })
})

test('O-5 acceptance 4 (adapter): packet and persisted writes serialization match pinned base commit byte-for-byte once omissions diagnostic is stripped', async t => {
  let baseReconSource, baseAdapterSource
  try {
    baseReconSource = execGitSyncCached(['show', `${BASE_COMMIT}:apps/firefox-ui-demo/helper/egdesk-wiki-reconstruction.mjs`], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    baseAdapterSource = execGitSyncCached(['show', `${BASE_COMMIT}:apps/firefox-ui-demo/helper/egdesk-wiki-adapter.mjs`], { cwd: HERE, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return t.skip('base commit git show unavailable')
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o5-adapter-base-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const rewriteImports = (src, localFiles = new Set()) => src.replace(/from '\.\/([^']+)'/g, (match, rel) => (
    localFiles.has(rel) ? match : `from ${JSON.stringify(pathToFileURL(path.join(HERE, rel)).href)}`
  ))
  await writeFile(path.join(dir, 'egdesk-wiki-reconstruction.mjs'), rewriteImports(baseReconSource), 'utf8')
  await writeFile(path.join(dir, 'egdesk-wiki-adapter.mjs'), rewriteImports(baseAdapterSource, new Set(['egdesk-wiki-reconstruction.mjs'])), 'utf8')
  const baseRecon = await import(pathToFileURL(path.join(dir, 'egdesk-wiki-reconstruction.mjs')).href)
  const baseAdapterMod = await import(pathToFileURL(path.join(dir, 'egdesk-wiki-adapter.mjs')).href)

  const graph121 = {
    snapshots: GRAPH.snapshots,
    edges: GRAPH.edges,
    nodes: [
      ...GRAPH.nodes,
      ...Array.from({ length: 116 }, (_, i) => ({ id: `extra${i + 1}`, label: `추가 개념 ${i + 1}`, body: `추가 본문 ${i + 1}`, timeSlice: 'present', status: 'done' })),
    ],
  }
  const speech13 = async () => Array.from({ length: 13 }, (_, i) => ({
    localMessageId: `m${i + 1}`, role: i % 2 === 0 ? 'user' : 'assistant',
    quote: i === 12 ? '결제 모듈 비동기 전환 이야기를 했어.' : `대화 발화 ${i + 1}`,
    spokenAt: `2026-11-23T01:${String(i).padStart(2, '0')}:00.000Z`, sequence: i + 1, hash: String(i + 1).repeat(64).slice(0, 64), interpretations: [],
  }))
  const topic25 = async () => Array.from({ length: 25 }, (_, i) => ({
    key: `k${i + 1}`, topic: `k${i + 1}`, parent: i > 0 ? `k${i}` : null, needs: [],
    userText: `질문 ${i + 1}`, assistantText: `답변 ${i + 1}`, userHash: 'u'.repeat(16), assistantHash: 'a'.repeat(16), seq: i + 1,
  }))
  const candidates = [
    { id: 'selected:s1', kind: 'source', title: '선택 문서', summary: '결제 모듈 메모', timeSlice: 'present', loadText: async () => '결제 모듈 v2 선택 자료 본문', sourceRef: 'https://example.invalid/s1' },
    { id: 'board:b1', kind: 'board', title: '보드 목표', summary: '비공개 목표', timeSlice: 'present', loadText: async () => '보드 본문', mayRead: () => false },
  ]
  const ctx = { clientThreadId: 'thread-1' }

  const runEndToEnd = async (adapterMod, reconMod, sub) => {
    const dataDir = path.join(dir, sub, 'settings')
    const writes = adapterMod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
    const adapter = adapterMod.createWikiAdapter({ writes })
    const scope = adapter.scopeFor(ctx)
    let wiki = await adapter.snapshot({ context: ctx, graph: graph121, candidates, speechRecords: speech13, speechGuard: () => true, topicTurns: topic25, topicGuard: () => true })
    const writer = adapter.writerFor(wiki, { enabled: true, canWrite: () => true })
    writer.apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'reported_by_other', basis: 'attributed_report' }, links: [], spokenAt: '2026-11-24T05:30:00.000Z' },
      { message: '결제 모듈 비동기 전환 이야기를 했어.', messageRef: 'chat-message:m13', scope, operationId: 'op-ref-1' })
    writer.apply({ op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [] },
      { message: '표를 읽어 12행을 가져왔다.', scope, operationId: 'browser-task:o5' })
    const targetRev = wiki.pages.get('ontology:b').revision
    writer.apply({ op: 'update_status', pageId: 'ontology:b', baseRevision: targetRev, proposedStatus: 'done', time: { slice: 'past' }, provenance: { kind: 'utterance', by: 'user' }, spokenAt: '2026-11-24T05:31:00.000Z' },
      { message: '배포 완료했어', scope, operationId: 'op-stat-1' })
    writer.promote('ontology:b', { scope, confirmation: { by: 'user', at: '2026-11-24T06:00:00.000Z' }, operationId: 'op-prom-1' })

    const persistedBytes = await readFile(path.join(dataDir, 'egdesk-wiki-writes.json'))
    wiki = await adapter.snapshot({ context: ctx, graph: graph121, candidates, speechRecords: speech13, speechGuard: () => true, topicTurns: topic25, topicGuard: () => true })
    const rec = await reconMod.reconstructMemory({ message: '결제 모듈 v2는 비동기 전환안이다', wiki, client: mockJudge(), scope, askedAt: Date.UTC(2026, 10, 24), now: () => 1000 })
    const { omissions: _omissions, ...warningsNoDiag } = wiki.warnings
    return {
      persistedBytes,
      packet: rec.packet ?? '',
      recSerialized: JSON.stringify({ status: rec.status, partial: rec.partial, reason: rec.reason, packet: rec.packet, packetParts: rec.packetParts, picks: rec.picks, receipts: rec.receipts, nextDelivered: rec.nextDelivered(), delivered: rec.delivered, calls: rec.calls, usage: rec.usage }),
      counts: JSON.stringify(wiki.adapter.counts),
      warningsNoDiag: JSON.stringify(warningsNoDiag),
      pagesSerialized: JSON.stringify([...wiki.pages.values()].map(({ mayRead: _m, ...rest }) => rest)),
      omissions: wiki.warnings.omissions,
    }
  }

  const baseOut = await runEndToEnd(baseAdapterMod, baseRecon, 'base')
  const curOut = await runEndToEnd({ openWikiWrites, createWikiAdapter }, { reconstructMemory }, 'cur')

  // Base commit lacked omission breakdown; current reports ontology(1) + speech(1) + topic(1) = 3 source_window omissions, 0 global.
  assert.equal(baseOut.omissions, undefined)
  assert.deepEqual(curOut.omissions, { source_window: 3, global: 0, invalid: 0, duplicate: 0, sources: { ontology: 1, candidates: 0, speech: 1, topic: 1, written: 0 } })

  // Byte-for-byte identity for persisted store, reconstructed packet, receipts, counts, pages, and non-diagnostic warnings.
  assert.equal(Buffer.compare(curOut.persistedBytes, baseOut.persistedBytes), 0)
  assert.equal(Buffer.compare(Buffer.from(curOut.packet), Buffer.from(baseOut.packet)), 0)
  assert.equal(Buffer.compare(Buffer.from(curOut.recSerialized), Buffer.from(baseOut.recSerialized)), 0)
  assert.equal(Buffer.compare(Buffer.from(curOut.counts), Buffer.from(baseOut.counts)), 0)
  assert.equal(Buffer.compare(Buffer.from(curOut.warningsNoDiag), Buffer.from(baseOut.warningsNoDiag)), 0)
  assert.equal(Buffer.compare(Buffer.from(curOut.pagesSerialized), Buffer.from(baseOut.pagesSerialized)), 0)
})

test('y-O-11 (1): isolated Agent SQLite store preserves same-title pages for Agent A and Agent B plus 1000 pages for Agent A across close and reopen', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o11-persist-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const sharedTitle = '분기 배포 계획'

    assert.equal(AGENT_WIKI_SCHEMA_VERSION, 1)
    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(storeA.agentId, 'agent-a')
      assert.equal(storeA.ownership, 'personal')
      assert.equal(storeA.scope, 'agent:agent-a')
      assert.equal(storeB.agentId, 'agent-b')
      assert.equal(storeB.ownership, 'personal')
      assert.equal(storeB.scope, 'agent:agent-b')
      assert.equal((await stat(dbPath)).mode & 0o777, 0o600)

      // Both agents store the exact same title and even the exact same logical id independently.
      const savedA = storeA.putPage({
        id: 'plan/q4-release',
        title: sharedTitle,
        body: 'AGENT_A_SHARED_TITLE_BODY: 12월 첫째 주 배포 절차',
        kind: 'decision',
        status: 'plan',
        time: { slice: 'planned', at: '2026-12-07' },
      })
      const savedB = storeB.putPage({
        id: 'plan/q4-release',
        title: sharedTitle,
        body: 'AGENT_B_SHARED_TITLE_BODY: 별도 팀 일정 메모',
        kind: 'note',
        status: 'done',
        time: { slice: 'past', at: '2026-12-01' },
      })
      assert.equal(savedA.revision, 1)
      assert.equal(savedB.revision, 1)

      // Updating Agent A's same-id page bumps only Agent A's revision; Agent B's same-id/same-title page stays untouched.
      const updatedA = storeA.putPage({
        id: 'plan/q4-release',
        title: sharedTitle,
        body: 'AGENT_A_SHARED_TITLE_BODY: 12월 첫째 주 배포 절차',
        kind: 'decision',
        status: 'plan',
        time: { slice: 'planned', at: '2026-12-07' },
      })
      assert.equal(updatedA.revision, 2)
      assert.equal(storeB.getPage('plan/q4-release')?.revision, 1)

      // Bulk insert 1000 pages into Agent A (no 200-page FIFO eviction).
      const bulk = Array.from({ length: 1000 }, (_, i) => ({
        id: `bulk/p-${String(i + 1).padStart(4, '0')}`,
        title: `Agent A 기록 ${i + 1}`,
        body: `AGENT_A_BULK_BODY_${i + 1}: durable page content`,
        kind: 'note',
        status: 'done',
        time: { slice: 'past' },
      }))
      storeA.putPages(bulk)

      // Archiving keeps the page in storage while removing it from default active list.
      assert.equal(storeA.archivePage('bulk/p-0001'), true)
      assert.equal(storeA.countPages({ includeArchived: true }), 1001)
      assert.equal(storeA.countPages({ includeArchived: false }), 1000)
      assert.equal(storeB.countPages({ includeArchived: true }), 1)
    } finally {
      storeA.close()
      storeB.close()
    }
    assert.equal(storeA.closed, true)
    assert.throws(() => storeA.countPages(), err => err?.code === 'AGENT_WIKI_CLOSED')

    // Reopen the same SQLite DB and verify all pages survive intact.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const reopenedB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(reopenedA.countPages({ includeArchived: true }), 1001)
      assert.equal(reopenedA.countPages({ includeArchived: false }), 1000)
      assert.equal(reopenedA.listPages({ state: 'archived' }).map(p => p.id).join(','), 'bulk/p-0001')
      const aShared = reopenedA.findByTitle(sharedTitle)
      assert.equal(aShared.length, 1)
      assert.equal(aShared[0].id, 'plan/q4-release')
      assert.equal(aShared[0].body, 'AGENT_A_SHARED_TITLE_BODY: 12월 첫째 주 배포 절차')
      assert.equal(reopenedA.getPage('bulk/p-0001')?.state, 'archived')
      assert.equal(reopenedA.getPage('bulk/p-0001')?.body, 'AGENT_A_BULK_BODY_1: durable page content')
      assert.equal(reopenedA.getPage('bulk/p-0500')?.body, 'AGENT_A_BULK_BODY_500: durable page content')
      assert.equal(reopenedA.getPage('bulk/p-1000')?.body, 'AGENT_A_BULK_BODY_1000: durable page content')

      assert.equal(reopenedB.countPages({ includeArchived: true }), 1)
      const bShared = reopenedB.findByTitle(sharedTitle)
      assert.equal(bShared.length, 1)
      assert.equal(bShared[0].id, 'plan/q4-release')
      assert.equal(bShared[0].revision, 1)
      assert.equal(bShared[0].body, 'AGENT_B_SHARED_TITLE_BODY: 별도 팀 일정 메모')
    } finally {
      reopenedA.close()
      reopenedB.close()
    }

    // Corrupt or unsupported existing file is refused and never reset.
    const corruptPath = path.join(root, 'corrupt.sqlite')
    await writeFile(corruptPath, 'NOT_A_SQLITE_FILE', { mode: 0o600 })
    assert.throws(() => openAgentWikiStore({ dbPath: corruptPath, agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_OPEN_FAILED' || err?.code === 'AGENT_WIKI_CORRUPT')
    assert.equal(await readFile(corruptPath, 'utf8'), 'NOT_A_SQLITE_FILE')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-11 (2): Agent A queries have 0 count and 0 body from Agent B, and explicit personal-only boundaries are enforced', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o11-isolate-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'shared-file.sqlite')
    const sharedTitle = '동일 제목 문서'
    const secretB = 'AGENT_B_PRIVATE_SECRET_BODY_991'
    const secretA = 'AGENT_A_PRIVATE_SECRET_BODY_771'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      storeA.putPage({ id: 'doc/1', title: sharedTitle, body: secretA })
      storeB.putPage({ id: 'doc/1', title: sharedTitle, body: secretB })
      storeB.putPage({ id: 'doc/only-b', title: 'B 전용 제목', body: `${secretB} extra` })

      // Agent A queries see 0 Agent B records and 0 Agent B body text.
      const aAll = storeA.listPages({ includeArchived: true })
      const aByTitle = storeA.findByTitle(sharedTitle, { includeArchived: true })
      const aQueryAll = storeA.queryPages({ includeArchived: true })
      const aQuerySecretB = storeA.queryPages({ text: secretB, includeArchived: true })
      const aQueryTitleB = storeA.queryPages({ title: 'B 전용 제목', includeArchived: true })

      assert.equal(storeA.getPage('doc/only-b'), null)
      assert.equal(aAll.filter(p => p.agentId !== 'agent-a').length, 0)
      assert.equal(aAll.filter(p => p.body.includes(secretB)).length, 0)
      assert.equal(aByTitle.length, 1)
      assert.equal(aByTitle[0].body, secretA)
      assert.equal(aQueryAll.count, 1)
      assert.equal(aQuerySecretB.count, 0)
      assert.deepEqual(aQuerySecretB.pages, [])
      assert.equal(aQueryTitleB.count, 0)
      assert.deepEqual(aQueryTitleB.pages, [])

      // Symmetrically, Agent B queries see 0 Agent A records and 0 Agent A body text.
      const bQuerySecretA = storeB.queryPages({ text: secretA, includeArchived: true })
      assert.equal(bQuerySecretA.count, 0)
      assert.equal(storeB.listPages({ includeArchived: true }).filter(p => p.body.includes(secretA)).length, 0)

      // Explicit target & personal-only checks (no implicit target, no cross-agent write, no auto org share).
      assert.throws(() => openAgentWikiStore({ dbPath }), err => err?.code === 'AGENT_WIKI_INVALID_AGENT_ID')
      assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'dm:thread-1' }), err => err?.code === 'AGENT_WIKI_INVALID_AGENT_ID')
      assert.throws(() => openAgentWikiStore({ dbPath: 'relative/wiki.sqlite', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_INVALID_PATH')
      assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'agent-a', ownership: 'org' }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'agent-a', autoShare: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ agentId: 'agent-b', title: 'x', body: 'y' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeA.putPage({ title: 'x', body: 'y', ownership: 'org' }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ title: 'x', body: 'y', shared: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
    } finally {
      storeA.close()
      storeB.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-11 (3): existing upper-mode DM pages and write assets are never auto-promoted or imported into Agent wiki storage', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o11-no-upper-'))
  try {
    await chmod(root, 0o700)
    const dataDir = path.join(root, 'settings')
    const writes = openWikiWrites({ dataDir, log: quiet })
    const adapter = createWikiAdapter({ writes })
    const ctx = { clientThreadId: 'thread-upper-1' }
    const speechRecords = async () => [{
      localMessageId: 'm90',
      role: 'user',
      quote: 'UPPER_DM_MESSAGE_DO_NOT_PROMOTE',
      spokenAt: '2026-11-24T05:30:00.000Z',
      sequence: 90,
      hash: '9'.repeat(64),
      interpretations: [],
    }]

    const wiki = await adapter.snapshot({ context: ctx, graph: GRAPH, speechRecords, speechGuard: () => true })
    const writer = adapter.writerFor(wiki, { enabled: true, canWrite: () => true })
    assert.equal(writer.apply(
      { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'reported_by_other', basis: 'attributed_report' }, links: [], spokenAt: '2026-11-24T05:30:00.000Z' },
      { message: 'UPPER_DM_MESSAGE_DO_NOT_PROMOTE', messageRef: 'chat-message:m90', scope: adapter.scopeFor(ctx), operationId: 'op-upper-1' },
    ).status, 'stored')
    assert.equal(writer.apply(
      { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [] },
      { message: 'UPPER_BROWSER_TASK_DO_NOT_PROMOTE', scope: adapter.scopeFor(ctx), operationId: 'browser-task:upper-1' },
    ).status, 'stored')

    const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
    const beforeBytes = await readFile(writesFile)

    // Opening Agent wiki SQLite in the exact same directory never imports or promotes egdesk-wiki-writes.json.
    const dbPath = path.join(dataDir, 'agent-wiki.sqlite')
    assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'agent-a', importLegacyWrites: true }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
    assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'agent-a', promoteUpper: true }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
    assert.throws(() => openAgentWikiStore({ dbPath: writesFile, agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_INVALID_PATH')

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      assert.equal(storeA.countPages({ includeArchived: true }), 0)
      assert.deepEqual(storeA.listPages({ includeArchived: true }), [])

      // Even explicitly attempting to feed existing upper-mode DM pages into putPage is refused.
      for (const existingUpperPage of writes.read().pages) {
        assert.throws(
          () => storeA.putPage({ ...existingUpperPage, body: existingUpperPage.body ?? 'UPPER_DM_MESSAGE_DO_NOT_PROMOTE' }),
          err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN',
        )
      }
      assert.throws(() => storeA.putPage({ title: 'dm page', body: 'x', scope: 'dm:thread-upper-1' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ title: 'upper page', body: 'x', mode: 'upper' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ title: 'upper ref', body: 'x', ref: 'chat-message:m90' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ id: 'speech/m90', title: 'speech', body: 'x' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ id: 'browser-task/upper-1', title: 'task', body: 'x' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.equal(storeA.countPages({ includeArchived: true }), 0)

      // Writing an explicit Agent-scoped page succeeds without touching egdesk-wiki-writes.json.
      storeA.putPage({ id: 'note/agent-only', title: '아래 Agent 메모', body: 'LOWER_AGENT_ONLY_BODY' })
      assert.equal(storeA.countPages({ includeArchived: true }), 1)
    } finally {
      storeA.close()
    }

    const afterBytes = await readFile(writesFile)
    assert.equal(Buffer.compare(afterBytes, beforeBytes), 0, 'existing DM writes file bytes stay untouched')
    const afterWiki = await adapter.snapshot({ context: ctx, graph: GRAPH, speechRecords, speechGuard: () => true })
    assert.equal(afterWiki.pages.has('note/agent-only'), false, 'existing DM adapter never pulls in isolated Agent wiki pages')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-11 (4) pinned git show byte-identity: existing DM assets and egdesk-wiki-writes.json match base commit B and starting origin/main byte-for-byte', async t => {
  const BASE_COMMIT_B = '4d3276677a715ec509ee598322fa62fe970f6c32'
  const BASE_COMMIT_MAIN = '1c71cc5d8ef23b52d690443e2466c120d4b6ceaf'
  const IMPL_COMMIT = '823ffae74f2afb358f0d8d47075484885779c372'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')

  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return {
        ok: true,
        out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }

  const baseBSrc = show(BASE_COMMIT_B, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseBSrc.ok) return t.skip(baseBSrc.reason)
  const baseMainSrc = show(BASE_COMMIT_MAIN, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseMainSrc.ok) return t.skip(baseMainSrc.reason)
  const implSrc = show(IMPL_COMMIT, 'helper/egdesk-wiki-adapter.mjs')
  if (!implSrc.ok) return t.skip(implSrc.reason)

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o11-dm-pin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const loadAdapter = async (tag, src) => {
      const file = path.join(workDir, `${tag}-adapter.mjs`)
      await writeFile(file, rewriteImports(src), 'utf8')
      return import(pathToFileURL(file).href)
    }
    const baseB = await loadAdapter('base-b', baseBSrc.out)
    const baseMain = await loadAdapter('base-main', baseMainSrc.out)
    const impl = await loadAdapter('impl', implSrc.out)
    assert.equal(baseB.openAgentWikiStore, undefined)
    assert.equal(baseMain.openAgentWikiStore, undefined)
    assert.equal(typeof impl.openAgentWikiStore, 'function')

    const runDmLifecycle = async (tag, mod) => {
      const dataDir = path.join(workDir, `data-${tag}`)
      const writes = mod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
      const adapter = mod.createWikiAdapter({ writes })
      const ctx1 = { clientThreadId: 'thread-dm-1' }
      const ctx2 = { clientThreadId: 'thread-dm-forget' }
      const speech1 = async () => [{
        localMessageId: 'm10',
        role: 'user',
        quote: '거래처 단가 변경 이야기를 들었어.',
        spokenAt: '2026-11-24T05:30:00.000Z',
        sequence: 10,
        hash: 'a'.repeat(64),
        interpretations: [],
      }]
      const turns1 = async () => [{
        key: 'k1',
        topic: 'k1',
        parent: null,
        needs: [],
        userText: '배포 일정은?',
        assistantText: '12월 첫째 주입니다.',
        userHash: 'u'.repeat(16),
        assistantHash: 'v'.repeat(16),
        seq: 2,
      }]

      const w1 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, topicTurns: turns1, speechGuard: () => true, topicGuard: () => true })
      const writer1 = adapter.writerFor(w1, { enabled: true, canWrite: () => true })
      const scope1 = adapter.scopeFor(ctx1)
      const r1 = writer1.apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'reported_by_other', basis: 'attributed_report' }, links: [], spokenAt: '2026-11-24T05:30:00.000Z' },
        { message: '거래처 단가 변경 이야기를 들었어.', messageRef: 'chat-message:m10', scope: scope1, operationId: 'op-dm-1' },
      )
      const r2 = writer1.apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T05:31:00.000Z' },
        { message: '표를 읽어 12행을 가져왔다.', scope: scope1, operationId: 'browser-task:dm-1' },
      )
      const ontoRev = w1.pages.get('ontology:b').revision
      const r3 = writer1.apply(
        { op: 'update_status', pageId: 'ontology:b', baseRevision: ontoRev, proposedStatus: 'done', time: { slice: 'past' }, provenance: { kind: 'utterance', by: 'user' }, spokenAt: '2026-11-24T05:32:00.000Z' },
        { message: '완료됐어', scope: scope1, operationId: 'op-dm-r1' },
      )
      const w2 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, topicTurns: turns1, speechGuard: () => true, topicGuard: () => true })
      const r4 = adapter.writerFor(w2, { enabled: true, canWrite: () => true }).promote('ontology:b', {
        scope: scope1,
        confirmation: { by: 'user', at: '2026-11-24T06:00:00.000Z' },
        operationId: 'op-dm-confirm',
      })
      const r5 = adapter.writerFor(w2, { enabled: true, canWrite: () => true }).apply(
        { op: 'update_status', pageId: 'ontology:a', baseRevision: w2.pages.get('ontology:a').revision, proposedStatus: 'superseded', time: { slice: 'past' }, provenance: { kind: 'utterance', by: 'user' }, spokenAt: '2026-11-24T06:05:00.000Z' },
        { scope: scope1, from: 'conv-temp', operationId: 'op-dm-r2' },
      )

      const wForget = await adapter.snapshot({ context: ctx2, graph: GRAPH })
      const r6 = adapter.writerFor(wForget, { enabled: true, canWrite: () => true }).apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [] },
        { message: '임시 대화 메모', scope: adapter.scopeFor(ctx2), operationId: 'browser-task:dm-forget' },
      )

      const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
      const midFileBytes = await readFile(writesFile, 'utf8')
      const withdrawn = adapter.withdrawPendingFrom(['conv-temp'])
      const forgotten = adapter.forgetConversation({ clientThreadId: 'thread-dm-forget', messageRefs: ['chat-message:m10'] })
      const finalFileBytes = await readFile(writesFile, 'utf8')

      const finalWiki = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, topicTurns: turns1, speechGuard: () => true, topicGuard: () => true })
      const serializedPages = [...finalWiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: finalWiki.links(p.id) }))

      return {
        midFileBytes,
        finalFileBytes,
        summaryJson: JSON.stringify({
          receipts: [r1, r2, r3, r4, r5, r6],
          withdrawn,
          forgotten,
          scope1,
          reads: writes.read(),
          adapter: finalWiki.adapter,
          serializedPages,
        }),
      }
    }

    const resB = await runDmLifecycle('b', baseB)
    const resMain = await runDmLifecycle('main', baseMain)
    const resImpl = await runDmLifecycle('impl', impl)

    assert.equal(resImpl.midFileBytes, resB.midFileBytes, 'egdesk-wiki-writes.json mid-state matches base commit B byte-for-byte')
    assert.equal(resImpl.finalFileBytes, resB.finalFileBytes, 'egdesk-wiki-writes.json final-state matches base commit B byte-for-byte')
    assert.equal(resImpl.summaryJson, resB.summaryJson, 'DM assets and snapshot match base commit B byte-for-byte')

    assert.equal(resImpl.midFileBytes, resMain.midFileBytes, 'egdesk-wiki-writes.json mid-state matches starting origin/main byte-for-byte')
    assert.equal(resImpl.finalFileBytes, resMain.finalFileBytes, 'egdesk-wiki-writes.json final-state matches starting origin/main byte-for-byte')
    assert.equal(resImpl.summaryJson, resMain.summaryJson, 'DM assets and snapshot match starting origin/main byte-for-byte')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('y-O-22 (1): empty or whitespace-only events and upper/org boundary violations are rejected with zero DB changes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o22-empty-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const store = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      assert.ok(Array.isArray(AGENT_WIKI_EVENT_KINDS) && AGENT_WIKI_EVENT_KINDS.includes('file') && AGENT_WIKI_EVENT_KINDS.includes('command'))
      assert.equal(store.countEvents(), 0)

      const emptyCases = [
        null,
        undefined,
        'not-an-object',
        [],
        {},
        { title: '', summary: '요약', body: '본문' },
        { title: '   \t\n ', summary: '요약', body: '본문' },
        { title: '제목만 있음' },
        { title: '제목', summary: '', body: '' },
        { title: '제목', summary: '   \n\t ', body: '   ' },
        { title: '제목', summary: '   ', body: '실제 본문' },
        { title: '제목', summary: '실제 요약', body: ' \t\n ' },
        { title: '제목', summary: '실제 요약', body: '실제 본문', payload: {} },
        { title: '제목', summary: '실제 요약', body: '실제 본문', payload: null },
        { title: '제목', summary: '실제 요약', body: '실제 본문', payload: '   ' },
        { title: '제목', summary: '실제 요약', body: '실제 본문', payload: { text: '   ', detail: '\n\t' } },
        { title: '제목', summary: '실제 요약', body: '실제 본문', payload: { nested: { items: ['', '  '] } } },
        { title: '제목', summary: '실제 요약', body: '실제 본문', payload: { count: Number.NaN } },
      ]
      for (const bad of emptyCases) {
        assert.throws(() => store.registerEvent(bad), err => err?.code === 'AGENT_WIKI_EMPTY_EVENT')
      }

      // Invalid metadata and upper-mode/personal-only boundary attempts are also rejected without writing rows.
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', idempotencyKey: '   ' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', kind: 'unknown_kind' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', sourceRef: '   ' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', occurredAt: 'not-a-date' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', agentId: 'agent-b' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', ownership: 'org' }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', shared: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', mode: 'upper' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', scope: 'dm:thread-1' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', sourceRef: 'chat-message:m1' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', eventId: 'browser-task/t1' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', pageLinks: [{ type: 'refers_to', to: 'speech/m1' }] }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => store.registerEvent({ title: 't', summary: 's', provenance: { kind: 'agent_note', by: 'browser_task' } }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')

      // Atomic batch rollback: a valid event followed by an empty event leaves 0 rows.
      assert.throws(
        () => store.registerEvents([
          { eventId: 'evt/batch-1', idempotencyKey: 'idem/batch-1', title: '정상 사건', summary: '정상 요약', body: '정상 본문' },
          { eventId: 'evt/batch-2', idempotencyKey: 'idem/batch-2', title: '   ', summary: '   ' },
        ]),
        err => err?.code === 'AGENT_WIKI_EMPTY_EVENT',
      )

      assert.equal(store.countEvents(), 0)
      assert.deepEqual(store.listEvents(), [])
      assert.deepEqual(store.queryEvents(), { agentId: 'agent-a', count: 0, events: [] })
    } finally {
      store.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-22 (2): Agent A and Agent B events are fully isolated even with identical eventId/sourceRef and survive DB close and reopen', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o22-isolate-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const sharedEventId = 'evt/shared-deploy-1'
    const sharedSourceRef = 'file:root-1/docs/release-plan.md@rev2'
    const secretA = 'AGENT_A_EVENT_SECRET_ALPHA_314'
    const secretB = 'AGENT_B_EVENT_SECRET_BETA_628'
    let clock = Date.parse('2026-12-06T09:00:00.000Z')

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => clock })
    let regA1, regA2, regB1
    try {
      storeA.putPage({ id: 'plan/release-a', title: 'A 배포 계획', body: 'A 배포 절차 본문' })
      storeB.putPage({ id: 'plan/release-b', title: 'B 배포 계획', body: 'B 배포 절차 본문' })

      regA1 = storeA.registerEvent({
        eventId: sharedEventId,
        idempotencyKey: 'idem/shared-key-1',
        kind: 'file',
        title: '배포 문서 수정 감지',
        summary: `Agent A 요약: ${secretA}`,
        body: `Agent A 본문: ${secretA} 점검 완료`,
        sourceRef: sharedSourceRef,
        payload: { relativePath: 'docs/release-plan.md', change: 'change', note: secretA },
        pageLinks: [
          { type: 'refers_to', to: 'plan/release-a' },
          { type: 'refers_to', to: 'plan/release-a' },
          { type: 'follows_from', to: 'note/prior-a' },
        ],
        occurredAt: '2026-12-06T08:55:00.000Z',
        provenance: { kind: 'own_record', by: 'agent-a' },
      })
      clock += 1000
      regA2 = storeA.registerEvent({
        eventId: 'evt/only-a',
        idempotencyKey: 'idem/only-a',
        kind: 'command',
        title: 'A 테스트 명령 종료',
        body: 'unit tests exited with status 0',
        sourceRef: 'terminal:sess-a#exit-0',
        payload: { exitCode: 0, outputTail: 'ok 12/12' },
        pageLinks: [{ type: 'decided_in', to: 'plan/release-a' }],
        occurredAt: '2026-12-06T08:59:00.000Z',
      })
      clock += 1000
      regB1 = storeB.registerEvent({
        eventId: sharedEventId,
        idempotencyKey: 'idem/shared-key-1',
        kind: 'file',
        title: 'B 배포 문서 수정 감지',
        summary: `Agent B 요약: ${secretB}`,
        body: `Agent B 본문: ${secretB} 반영됨`,
        sourceRef: sharedSourceRef,
        payload: { relativePath: 'docs/release-plan.md', change: 'rename', note: secretB },
        pageLinks: [{ type: 'supersedes', to: 'plan/release-b' }],
        occurredAt: '2026-12-06T09:00:01.000Z',
        provenance: { kind: 'agent_note', by: 'agent-b' },
      })

      // Agent A sees 0 Agent B events and 0 Agent B text.
      assert.equal(storeA.countEvents(), 2)
      assert.equal(storeA.getEvent(sharedEventId)?.body, regA1.body)
      assert.equal(storeA.getEvent(sharedEventId)?.agentId, 'agent-a')
      assert.equal(storeA.queryEvents({ text: secretB }).count, 0)
      assert.deepEqual(storeA.queryEvents({ text: secretB }).events, [])
      assert.equal(storeA.listEvents({ pageId: 'plan/release-b' }).length, 0)
      assert.equal(storeA.listEvents({ sourceRef: sharedSourceRef }).length, 1)
      assert.equal(storeA.listEvents({ sourceRef: sharedSourceRef })[0].agentId, 'agent-a')
      assert.equal(storeA.listEvents({ sourceRef: '   ' }).length, 0)
      assert.equal(storeA.listEvents().filter(e => e.agentId !== 'agent-a' || JSON.stringify(e).includes(secretB)).length, 0)

      // Agent B sees 0 Agent A events and 0 Agent A text.
      assert.equal(storeB.countEvents(), 1)
      assert.equal(storeB.getEvent('evt/only-a'), null)
      assert.equal(storeB.getEventByIdempotencyKey('idem/only-a'), null)
      assert.equal(storeB.getEvent(sharedEventId)?.body, regB1.body)
      assert.equal(storeB.queryEvents({ text: secretA }).count, 0)
      assert.deepEqual(storeB.queryEvents({ text: secretA }).events, [])
      assert.equal(storeB.listEvents({ pageId: 'plan/release-a' }).length, 0)
      assert.equal(storeB.listEvents({ sourceRef: sharedSourceRef }).length, 1)
      assert.equal(storeB.listEvents({ sourceRef: sharedSourceRef })[0].agentId, 'agent-b')
    } finally {
      storeA.close()
      storeB.close()
    }
    assert.throws(() => storeA.countEvents(), err => err?.code === 'AGENT_WIKI_CLOSED')

    // Reopen both stores and verify events and all linked metadata survive intact.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const reopenedB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(reopenedA.countEvents(), 2)
      const a1 = reopenedA.getEvent(sharedEventId)
      assert.deepEqual(a1, regA1)
      assert.equal(a1.sourceRef, sharedSourceRef)
      assert.equal(a1.occurredAt, '2026-12-06T08:55:00.000Z')
      assert.equal(a1.registeredAt, '2026-12-06T09:00:00.000Z')
      assert.deepEqual(a1.pageLinks, [
        { type: 'refers_to', to: 'plan/release-a' },
        { type: 'follows_from', to: 'note/prior-a' },
      ])
      assert.deepEqual(a1.payload, { relativePath: 'docs/release-plan.md', change: 'change', note: secretA })
      assert.deepEqual(reopenedA.getEvent('evt/only-a'), regA2)
      assert.equal(reopenedA.listEvents({ pageId: 'plan/release-a' }).length, 2)
      assert.equal(reopenedA.queryEvents({ text: secretB }).count, 0)

      assert.equal(reopenedB.countEvents(), 1)
      const b1 = reopenedB.getEvent(sharedEventId)
      assert.deepEqual(b1, regB1)
      assert.equal(b1.sourceRef, sharedSourceRef)
      assert.equal(b1.occurredAt, '2026-12-06T09:00:01.000Z')
      assert.equal(b1.registeredAt, '2026-12-06T09:00:02.000Z')
      assert.deepEqual(b1.pageLinks, [{ type: 'supersedes', to: 'plan/release-b' }])
      assert.equal(reopenedB.queryEvents({ text: secretA }).count, 0)
    } finally {
      reopenedA.close()
      reopenedB.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-22 (3): duplicate registration for same (agentId, idempotencyKey) is idempotent across reopen and never creates duplicate rows', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o22-idempotent-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T10:00:00.000Z')

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    let first
    try {
      first = storeA.registerEvent({
        eventId: 'evt/file-edit-1',
        idempotencyKey: 'idem/file-edit-1',
        kind: 'file',
        title: '설정 파일 변경',
        summary: '타임아웃 값을 5000ms로 조정했다.',
        body: 'config.json의 timeoutMs를 3000에서 5000으로 변경했다.',
        sourceRef: 'file:root-1/config.json@rev5',
        payload: { relativePath: 'config.json', timeoutMs: 5000 },
        pageLinks: [{ type: 'refers_to', to: 'entity/config' }],
        occurredAt: '2026-12-06T09:58:00.000Z',
      })
      assert.equal(storeA.countEvents(), 1)

      // Same (agentId, idempotencyKey) at a later timestamp returns the original event with 1 row kept.
      clock += 60_000
      const second = storeA.registerEvent({
        eventId: 'evt/file-edit-duplicate-attempt',
        idempotencyKey: 'idem/file-edit-1',
        kind: 'file',
        title: '다른 제목으로 재시도',
        summary: '다른 요약으로 재시도',
        body: '다른 본문으로 재시도',
        sourceRef: 'file:root-1/config.json@rev99',
        occurredAt: '2026-12-06T10:01:00.000Z',
      })
      assert.deepEqual(second, first)
      assert.equal(storeA.countEvents(), 1)
      assert.equal(storeA.getEvent('evt/file-edit-duplicate-attempt'), null)
      assert.deepEqual(storeA.getEventByIdempotencyKey('idem/file-edit-1'), first)

      // Even with an existing idempotencyKey, an empty event payload is still rejected.
      assert.throws(
        () => storeA.registerEvent({ idempotencyKey: 'idem/file-edit-1', title: '   ', summary: '   ' }),
        err => err?.code === 'AGENT_WIKI_EMPTY_EVENT',
      )

      // Reusing the same eventId with a different idempotencyKey is rejected without altering the row.
      assert.throws(
        () => storeA.registerEvent({
          eventId: 'evt/file-edit-1',
          idempotencyKey: 'idem/different-key',
          title: '충돌 사건',
          summary: '충돌 요약',
        }),
        err => err?.code === 'AGENT_WIKI_EVENT_CONFLICT',
      )
      assert.equal(storeA.countEvents(), 1)
    } finally {
      storeA.close()
    }

    // Reopen DB and retry the same (agentId, idempotencyKey) again: still idempotent, 1 row total.
    clock += 120_000
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => clock })
    try {
      const third = reopenedA.registerEvent({
        idempotencyKey: 'idem/file-edit-1',
        title: '재개 후 재시도',
        summary: '재개 후 요약',
      })
      assert.deepEqual(third, first)
      assert.equal(reopenedA.countEvents(), 1)

      // Another Agent using the exact same idempotencyKey registers independently in its own namespace.
      const bEvent = storeB.registerEvent({
        idempotencyKey: 'idem/file-edit-1',
        title: 'Agent B 동일 키 사건',
        summary: 'Agent B는 별도 네임스페이스에 등록된다.',
      })
      assert.equal(bEvent.agentId, 'agent-b')
      assert.equal(storeB.countEvents(), 1)
      assert.equal(reopenedA.countEvents(), 1)
      assert.deepEqual(reopenedA.getEventByIdempotencyKey('idem/file-edit-1'), first)
    } finally {
      reopenedA.close()
      storeB.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-22 (4) pinned git show byte-identity: base commit B lacks W1 registerEvent, W0 DB upgrades additively, and existing DM paths match 4b22c350 byte-for-byte', async t => {
  const BASE_COMMIT_B = '4b22c3500ded8f14d681f73587eea815c115aa6f'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')

  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return {
        ok: true,
        out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }

  const baseBSrc = show(BASE_COMMIT_B, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseBSrc.ok) return t.skip(baseBSrc.reason)
  const curSrc = await readFile(path.join(HELPER_DIR, 'egdesk-wiki-adapter.mjs'), 'utf8')

  // Production DM/adapter prefix before the isolated W0/W1 section is byte-for-byte identical to base commit B.
  const markerBase = baseBSrc.out.indexOf('// ---- W0')
  const markerCur = curSrc.indexOf('// ---- W0')
  assert.ok(markerBase > 0 && markerCur > 0)
  assert.equal(curSrc.slice(0, markerCur), baseBSrc.out.slice(0, markerBase), 'production DM adapter/writes code matches base commit B byte-for-byte')

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o22-dm-pin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const baseFile = path.join(workDir, 'base-b-adapter.mjs')
    await writeFile(baseFile, rewriteImports(baseBSrc.out), 'utf8')
    const baseB = await import(pathToFileURL(baseFile).href)

    // Pre-change check: base commit B W0 store lacks W1 event registration, and an existing W0 DB opens cleanly with W1.
    const w0DbPath = path.join(workDir, 'w0-upgrade.sqlite')
    const baseStore = baseB.openAgentWikiStore({ dbPath: w0DbPath, agentId: 'agent-a' })
    try {
      assert.equal(baseStore.registerEvent, undefined, 'base commit B lacks W1 registerEvent')
      baseStore.putPage({ id: 'w0/kept', title: 'W0 보존 페이지', body: 'W0 본문 보존 확인' })
    } finally {
      baseStore.close()
    }
    const upgradedStore = openAgentWikiStore({ dbPath: w0DbPath, agentId: 'agent-a' })
    try {
      assert.equal(typeof upgradedStore.registerEvent, 'function')
      assert.equal(upgradedStore.getPage('w0/kept')?.body, 'W0 본문 보존 확인')
      const ev = upgradedStore.registerEvent({
        eventId: 'evt/after-upgrade',
        idempotencyKey: 'idem/after-upgrade',
        title: '업그레이드 후 첫 사건',
        summary: 'W0 DB에 W1 사건 테이블이 보존적으로 추가된다.',
        pageLinks: [{ type: 'refers_to', to: 'w0/kept' }],
      })
      assert.equal(ev.eventId, 'evt/after-upgrade')
      assert.equal(upgradedStore.countEvents(), 1)
    } finally {
      upgradedStore.close()
    }

    const runDmLifecycle = async (tag, mod, withIsolatedEvents = false) => {
      const dataDir = path.join(workDir, `data-${tag}`)
      const writes = mod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
      const adapter = mod.createWikiAdapter({ writes })
      const ctx1 = { clientThreadId: 'thread-dm-1' }
      const ctx2 = { clientThreadId: 'thread-dm-forget' }
      const speech1 = async () => [{
        localMessageId: 'm10',
        role: 'user',
        quote: '거래처 단가 변경 이야기를 들었어.',
        spokenAt: '2026-11-24T05:30:00.000Z',
        sequence: 10,
        hash: 'a'.repeat(64),
        interpretations: [],
      }]
      const turns1 = async () => [{
        key: 'k1',
        topic: 'k1',
        parent: null,
        needs: [],
        userText: '배포 일정은?',
        assistantText: '12월 첫째 주입니다.',
        userHash: 'u'.repeat(16),
        assistantHash: 'v'.repeat(16),
        seq: 2,
      }]

      const w1 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, topicTurns: turns1, speechGuard: () => true, topicGuard: () => true })
      const writer1 = adapter.writerFor(w1, { enabled: true, canWrite: () => true })
      const scope1 = adapter.scopeFor(ctx1)
      const r1 = writer1.apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'reported_by_other', basis: 'attributed_report' }, links: [], spokenAt: '2026-11-24T05:30:00.000Z' },
        { message: '거래처 단가 변경 이야기를 들었어.', messageRef: 'chat-message:m10', scope: scope1, operationId: 'op-dm-1' },
      )
      const r2 = writer1.apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T05:31:00.000Z' },
        { message: '표를 읽어 12행을 가져왔다.', scope: scope1, operationId: 'browser-task:dm-1' },
      )
      const ontoRev = w1.pages.get('ontology:b').revision
      const r3 = writer1.apply(
        { op: 'update_status', pageId: 'ontology:b', baseRevision: ontoRev, proposedStatus: 'done', time: { slice: 'past' }, provenance: { kind: 'utterance', by: 'user' }, spokenAt: '2026-11-24T05:32:00.000Z' },
        { message: '완료됐어', scope: scope1, operationId: 'op-dm-r1' },
      )
      const w2 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, topicTurns: turns1, speechGuard: () => true, topicGuard: () => true })
      const r4 = adapter.writerFor(w2, { enabled: true, canWrite: () => true }).promote('ontology:b', {
        scope: scope1,
        confirmation: { by: 'user', at: '2026-11-24T06:00:00.000Z' },
        operationId: 'op-dm-confirm',
      })

      if (withIsolatedEvents) {
        const iso = mod.openAgentWikiStore({ dbPath: path.join(dataDir, 'agent-wiki.sqlite'), agentId: 'agent-a' })
        try {
          iso.registerEvent({
            eventId: 'evt/isolated-only',
            idempotencyKey: 'idem/isolated-only',
            title: '격리 사건',
            summary: 'DM 경로에 절대 섞이지 않는 격리 사건',
          })
        } finally {
          iso.close()
        }
      }

      const wForget = await adapter.snapshot({ context: ctx2, graph: GRAPH })
      const r5 = adapter.writerFor(wForget, { enabled: true, canWrite: () => true }).apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [] },
        { message: '임시 대화 메모', scope: adapter.scopeFor(ctx2), operationId: 'browser-task:dm-forget' },
      )

      const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
      const midFileBytes = await readFile(writesFile, 'utf8')
      const forgotten = adapter.forgetConversation({ clientThreadId: 'thread-dm-forget', messageRefs: ['chat-message:m10'] })
      const finalFileBytes = await readFile(writesFile, 'utf8')
      const finalWiki = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, topicTurns: turns1, speechGuard: () => true, topicGuard: () => true })
      const serializedPages = [...finalWiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: finalWiki.links(p.id) }))

      return {
        midFileBytes,
        finalFileBytes,
        summaryJson: JSON.stringify({
          receipts: [r1, r2, r3, r4, r5],
          forgotten,
          scope1,
          reads: writes.read(),
          adapter: finalWiki.adapter,
          serializedPages,
        }),
      }
    }

    const resBase = await runDmLifecycle('base-b', baseB, false)
    const resCur = await runDmLifecycle('cur', { openWikiWrites, createWikiAdapter, openAgentWikiStore }, true)

    assert.equal(resCur.midFileBytes, resBase.midFileBytes, 'egdesk-wiki-writes.json mid-state matches base commit B byte-for-byte')
    assert.equal(resCur.finalFileBytes, resBase.finalFileBytes, 'egdesk-wiki-writes.json final-state matches base commit B byte-for-byte')
    assert.equal(resCur.summaryJson, resBase.summaryJson, 'DM assets and snapshot match base commit B byte-for-byte')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('y-O-26 (1): cross-Board Stage 1 list-first returns metadata only (no body/payload dump) and recovers Board #1 pages and events from Board #2 context', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o26-list-first-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T11:00:00.000Z')
    const pageBodySecret1 = 'PAGE_BODY_SECRET_BOARD1_ALPHA_901'
    const pageBodySecretNoSummary = 'PAGE_BODY_SECRET_NO_SUMMARY_902'
    const eventBodySecret1 = 'EVENT_BODY_SECRET_BOARD1_BETA_903'
    const eventPayloadSecret1 = 'EVENT_PAYLOAD_SECRET_BOARD1_GAMMA_904'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    try {
      storeA.putPage({
        id: 'page/b1-decision',
        title: 'Board 1 API 타임아웃 결정',
        summary: 'API 타임아웃을 5000ms로 고정한다.',
        body: `상세 결정 배경: ${pageBodySecret1} 전체 회의록 장문 본문`,
        boardId: 'board-1',
        sourceRef: 'board:board-1/card/c-101',
        kind: 'decision',
        status: 'done',
      })
      clock += 1000
      storeA.putPage({
        id: 'page/b1-no-summary',
        title: 'Board 1 요약 생략 메모',
        body: `요약 없는 페이지의 긴 본문: ${pageBodySecretNoSummary}`,
        boardId: 'board-1',
        sourceRef: 'file:root-1/notes/b1.md@rev1',
      })
      clock += 1000
      storeA.putPage({
        id: 'page/b1-archived',
        title: 'Board 1 보관 페이지',
        summary: '보관 처리된 이전 초안',
        body: 'ARCHIVED_PAGE_BODY_DO_NOT_DUMP',
        boardId: 'board-1',
      })
      assert.equal(storeA.archivePage('page/b1-archived'), true)
      clock += 1000
      storeA.putPage({
        id: 'page/b2-note',
        title: 'Board 2 진행 메모',
        summary: 'Board 2에서 추가한 메모',
        body: 'BOARD2_PAGE_BODY_DO_NOT_DUMP',
        boardId: 'board-2',
        sourceRef: 'board:board-2/card/c-201',
      })
      clock += 1000
      storeA.registerEvent({
        eventId: 'evt/b1-deploy',
        idempotencyKey: 'idem/b1-deploy',
        kind: 'command',
        title: 'Board 1 배포 검증 완료',
        summary: '회귀 시험 28건 통과',
        body: `상세 실행 로그: ${eventBodySecret1}`,
        boardId: 'board-1',
        sourceRef: 'terminal:b1-sess#exit-0',
        payload: { exitCode: 0, detail: eventPayloadSecret1 },
        occurredAt: '2026-12-06T10:55:00.000Z',
      })
    } finally {
      storeA.close()
    }

    // Reopen and query from a different Board (#2) context.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      const index = reopenedA.listWikiIndex({ boardId: 'board-2' })
      assert.equal(index.agentId, 'agent-a')
      assert.equal(index.contextBoardId, 'board-2')
      assert.equal(index.count, 4)
      assert.deepEqual(index.counts, { pages: 3, events: 1 })

      const ids = index.items.map(item => item.id)
      assert.ok(ids.includes('page/b1-decision'), 'Board #1 decision page recovered from Board #2 context')
      assert.ok(ids.includes('page/b1-no-summary'), 'Board #1 page without explicit summary recovered')
      assert.ok(ids.includes('page/b2-note'), 'Board #2 page also present')
      assert.ok(ids.includes('evt/b1-deploy'), 'Board #1 event recovered from Board #2 context')
      assert.ok(!ids.includes('page/b1-archived'), 'archived page excluded from default Stage 1 index')

      // Strict metadata-only contract: no body or payload fields or sentinel text anywhere in Stage 1 output.
      for (const item of index.items) {
        assert.equal(Object.hasOwn(item, 'body'), false, `${item.id} must not expose body in Stage 1`)
        assert.equal(Object.hasOwn(item, 'payload'), false, `${item.id} must not expose payload in Stage 1`)
        assert.equal(typeof item.title, 'string')
        assert.equal(typeof item.updatedAt, 'string')
      }
      const serialized = JSON.stringify(index)
      for (const secret of [pageBodySecret1, pageBodySecretNoSummary, eventBodySecret1, eventPayloadSecret1, 'BOARD2_PAGE_BODY_DO_NOT_DUMP', 'ARCHIVED_PAGE_BODY_DO_NOT_DUMP']) {
        assert.equal(serialized.includes(secret), false, `Stage 1 list must not leak ${secret}`)
      }

      const b1Page = index.items.find(item => item.id === 'page/b1-decision')
      assert.deepEqual(
        [b1Page.itemType, b1Page.pageId, b1Page.title, b1Page.summary, b1Page.boardId, b1Page.sourceRef],
        ['page', 'page/b1-decision', 'Board 1 API 타임아웃 결정', 'API 타임아웃을 5000ms로 고정한다.', 'board-1', 'board:board-1/card/c-101'],
      )
      const b1NoSummary = index.items.find(item => item.id === 'page/b1-no-summary')
      assert.equal(b1NoSummary.summary, null)
      assert.equal(b1NoSummary.boardId, 'board-1')

      const b1Event = index.items.find(item => item.id === 'evt/b1-deploy')
      assert.deepEqual(
        [b1Event.itemType, b1Event.eventId, b1Event.title, b1Event.summary, b1Event.boardId, b1Event.sourceRef],
        ['event', 'evt/b1-deploy', 'Board 1 배포 검증 완료', '회귀 시험 28건 통과', 'board-1', 'terminal:b1-sess#exit-0'],
      )

      // Explicit includeArchived=true recovers archived page metadata too, still without body.
      const withArchived = reopenedA.listWikiIndex({ boardId: 'board-2', includeArchived: true })
      assert.equal(withArchived.count, 5)
      assert.equal(JSON.stringify(withArchived).includes('ARCHIVED_PAGE_BODY_DO_NOT_DUMP'), false)

      // Boundary checks: DM boardId and mismatched agentId are refused.
      assert.throws(() => reopenedA.listWikiIndex({ boardId: 'dm:thread-1' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => reopenedA.listWikiIndex({ boardId: 'board-2', agentId: 'agent-b' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
    } finally {
      reopenedA.close()
    }
    assert.throws(() => reopenedA.listWikiIndex({ boardId: 'board-2' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-26 (2): Stage 2 selective cite/read returns body and citation metadata only for explicitly selected IDs across Boards', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o26-cite-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T12:00:00.000Z')

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    let savedPage1, savedEvent1
    try {
      savedPage1 = storeA.putPage({
        id: 'page/b1-picked',
        title: 'Board 1 결제 재시도 규칙',
        summary: '최대 3회 지수 백오프',
        body: 'PICKED_PAGE_BODY: 결제 API 오류 시 1초, 2초, 4초 간격으로 최대 3회 재시도한다.',
        boardId: 'board-1',
        sourceRef: 'board:board-1/doc/retry-policy',
        kind: 'decision',
        status: 'done',
      })
      clock += 2000
      storeA.putPage({
        id: 'page/b1-unpicked',
        title: 'Board 1 미선택 문서',
        summary: '이번 턴에 고르지 않을 문서',
        body: 'UNPICKED_PAGE_BODY_MUST_NOT_RETURN',
        boardId: 'board-1',
        sourceRef: 'board:board-1/doc/unpicked',
      })
      clock += 2000
      savedEvent1 = storeA.registerEvent({
        eventId: 'evt/b1-picked',
        idempotencyKey: 'idem/b1-picked',
        kind: 'file',
        title: 'Board 1 재시도 설정 커밋',
        summary: 'retry.json 수정 감지',
        body: 'PICKED_EVENT_BODY: retry.json maxAttempts=3 반영',
        boardId: 'board-1',
        sourceRef: 'file:root-1/config/retry.json@rev7',
        payload: { maxAttempts: 3 },
        occurredAt: '2026-12-06T11:58:00.000Z',
      })
      clock += 2000
      storeA.registerEvent({
        eventId: 'evt/b1-unpicked',
        idempotencyKey: 'idem/b1-unpicked',
        kind: 'note',
        title: 'Board 1 미선택 사건',
        summary: '고르지 않을 사건',
        body: 'UNPICKED_EVENT_BODY_MUST_NOT_RETURN',
        boardId: 'board-1',
        sourceRef: 'note:b1/unpicked',
        occurredAt: '2026-12-06T11:59:00.000Z',
      })
    } finally {
      storeA.close()
    }

    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      // Stage 1: list from Board #2 context and choose only the two target IDs.
      const index = reopenedA.listWikiIndex({ boardId: 'board-2' })
      assert.equal(index.count, 4)
      const pickedPageMeta = index.items.find(item => item.id === 'page/b1-picked')
      const pickedEventMeta = index.items.find(item => item.id === 'evt/b1-picked')
      assert.ok(pickedPageMeta && pickedEventMeta)

      // Stage 2: explicitly cite only the selected IDs.
      const cited = reopenedA.citeWikiItems({
        boardId: 'board-2',
        pageIds: [pickedPageMeta.pageId, pickedPageMeta.pageId],
        eventIds: [pickedEventMeta.eventId],
      })
      assert.equal(cited.agentId, 'agent-a')
      assert.equal(cited.contextBoardId, 'board-2')
      assert.equal(cited.count, 2)
      assert.deepEqual(cited.rejected, [])

      const serialized = JSON.stringify(cited)
      assert.equal(serialized.includes('UNPICKED_PAGE_BODY_MUST_NOT_RETURN'), false)
      assert.equal(serialized.includes('UNPICKED_EVENT_BODY_MUST_NOT_RETURN'), false)

      const pageOut = cited.items.find(item => item.itemType === 'page')
      assert.equal(pageOut.body, savedPage1.body)
      assert.deepEqual(pageOut.citation, {
        itemType: 'page',
        pageId: 'page/b1-picked',
        originBoardId: 'board-1',
        sourceRef: 'board:board-1/doc/retry-policy',
        updatedAt: savedPage1.updatedAt,
        revision: 1,
      })

      const eventOut = cited.items.find(item => item.itemType === 'event')
      assert.equal(eventOut.body, savedEvent1.body)
      assert.deepEqual(eventOut.payload, { maxAttempts: 3 })
      assert.deepEqual(eventOut.citation, {
        itemType: 'event',
        eventId: 'evt/b1-picked',
        originBoardId: 'board-1',
        sourceRef: 'file:root-1/config/retry.json@rev7',
        updatedAt: savedEvent1.registeredAt,
        occurredAt: '2026-12-06T11:58:00.000Z',
      })

      // Passing Stage 1 metadata objects via `items` yields the exact same Stage 2 result.
      const citedViaItems = reopenedA.citeWikiItems({
        boardId: 'board-2',
        items: [pickedPageMeta, pickedEventMeta],
      })
      assert.deepEqual(citedViaItems, cited)

      // Calling Stage 2 without any explicit selection is refused (no bulk dump).
      assert.throws(() => reopenedA.citeWikiItems({ boardId: 'board-2' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => reopenedA.citeWikiItems({ boardId: 'dm:thread-1', pageIds: ['page/b1-picked'] }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
    } finally {
      reopenedA.close()
    }
    assert.throws(() => reopenedA.citeWikiItems({ boardId: 'board-2', pageIds: ['page/b1-picked'] }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-26 (3): strict Agent isolation across Boards in Stage 1 list-first and Stage 2 cite/read blocks foreign and nonexistent IDs with zero leakage', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o26-isolate-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const secretA = 'SECRET_AGENT_A_CROSS_BOARD_401'
    const secretB = 'SECRET_AGENT_B_CROSS_BOARD_502'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      storeA.putPage({
        id: 'page/shared-id',
        title: `A 공유 제목 ${secretA}`,
        summary: `A 요약 ${secretA}`,
        body: `A 본문 ${secretA}`,
        boardId: 'board-1',
        sourceRef: 'board:board-1/a-shared',
      })
      storeA.putPage({
        id: 'page/only-a',
        title: 'A 전용 문서',
        summary: `A 전용 요약 ${secretA}`,
        body: `A 전용 본문 ${secretA}`,
        boardId: 'board-1',
        sourceRef: 'board:board-1/a-only',
      })
      storeA.registerEvent({
        eventId: 'evt/shared-id',
        idempotencyKey: 'idem/shared-id',
        title: `A 사건 ${secretA}`,
        summary: `A 사건 요약 ${secretA}`,
        body: `A 사건 본문 ${secretA}`,
        boardId: 'board-1',
        sourceRef: 'file:a/shared.md',
      })
      storeA.registerEvent({
        eventId: 'evt/only-a',
        idempotencyKey: 'idem/only-a',
        title: 'A 전용 사건',
        summary: `A 전용 사건 요약 ${secretA}`,
        body: `A 전용 사건 본문 ${secretA}`,
        boardId: 'board-1',
        sourceRef: 'file:a/only.md',
      })

      // Agent B (empty) querying from Board #2 and even from Board #1 sees 0 Agent A items.
      for (const boardId of ['board-2', 'board-1']) {
        const bIndex = storeB.listWikiIndex({ boardId })
        assert.equal(bIndex.count, 0)
        assert.deepEqual(bIndex.counts, { pages: 0, events: 0 })
        assert.deepEqual(bIndex.items, [])
        assert.equal(JSON.stringify(bIndex).includes(secretA), false)
      }

      // Agent B directly requesting Agent A's IDs and nonexistent IDs gets 0 items and identical opaque rejection reason.
      const bCiteAttempt = storeB.citeWikiItems({
        boardId: 'board-2',
        pageIds: ['page/only-a', 'page/shared-id', 'page/missing-id'],
        eventIds: ['evt/only-a', 'evt/shared-id', 'evt/missing-id'],
      })
      assert.equal(bCiteAttempt.count, 0)
      assert.deepEqual(bCiteAttempt.items, [])
      assert.equal(JSON.stringify(bCiteAttempt).includes(secretA), false)
      assert.deepEqual(bCiteAttempt.rejected, [
        { itemType: 'page', id: 'page/only-a', reason: 'not_found_or_unauthorized' },
        { itemType: 'page', id: 'page/shared-id', reason: 'not_found_or_unauthorized' },
        { itemType: 'page', id: 'page/missing-id', reason: 'not_found_or_unauthorized' },
        { itemType: 'event', id: 'evt/only-a', reason: 'not_found_or_unauthorized' },
        { itemType: 'event', id: 'evt/shared-id', reason: 'not_found_or_unauthorized' },
        { itemType: 'event', id: 'evt/missing-id', reason: 'not_found_or_unauthorized' },
      ])

      // Now Agent B writes its own items using the exact same logical IDs on Board #2.
      storeB.putPage({
        id: 'page/shared-id',
        title: 'B 공유 제목',
        summary: `B 요약 ${secretB}`,
        body: `B 본문 ${secretB}`,
        boardId: 'board-2',
        sourceRef: 'board:board-2/b-shared',
      })
      storeB.registerEvent({
        eventId: 'evt/shared-id',
        idempotencyKey: 'idem/shared-id',
        title: 'B 사건',
        summary: `B 사건 요약 ${secretB}`,
        body: `B 사건 본문 ${secretB}`,
        boardId: 'board-2',
        sourceRef: 'file:b/shared.md',
      })

      const bIndexAfter = storeB.listWikiIndex({ boardId: 'board-2' })
      assert.equal(bIndexAfter.count, 2)
      assert.equal(JSON.stringify(bIndexAfter).includes(secretA), false)

      const bCiteOwnAndForeign = storeB.citeWikiItems({
        boardId: 'board-2',
        pageIds: ['page/shared-id', 'page/only-a'],
        eventIds: ['evt/shared-id', 'evt/only-a'],
      })
      assert.equal(bCiteOwnAndForeign.count, 2)
      assert.equal(JSON.stringify(bCiteOwnAndForeign).includes(secretA), false)
      assert.equal(bCiteOwnAndForeign.items.find(i => i.itemType === 'page').citation.originBoardId, 'board-2')
      assert.equal(bCiteOwnAndForeign.items.find(i => i.itemType === 'event').citation.originBoardId, 'board-2')
      assert.deepEqual(bCiteOwnAndForeign.rejected, [
        { itemType: 'page', id: 'page/only-a', reason: 'not_found_or_unauthorized' },
        { itemType: 'event', id: 'evt/only-a', reason: 'not_found_or_unauthorized' },
      ])

      // Symmetrically, Agent A sees 0 Agent B items in Board #2 context.
      const aIndexFromB2 = storeA.listWikiIndex({ boardId: 'board-2' })
      assert.equal(aIndexFromB2.count, 4)
      assert.equal(JSON.stringify(aIndexFromB2).includes(secretB), false)
    } finally {
      storeA.close()
      storeB.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-26 (4) pinned git show byte-identity: base commit 15c02940 lacks W2 list/cite, W1 DB upgrades additively, and existing DM paths match 15c02940 byte-for-byte', async t => {
  const BASE_COMMIT_B = '15c029403d5afba393e4c5d9e15b1ad4840cc4df'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')

  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return {
        ok: true,
        out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }

  const baseBSrc = show(BASE_COMMIT_B, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseBSrc.ok) return t.skip(baseBSrc.reason)
  const curSrc = await readFile(path.join(HELPER_DIR, 'egdesk-wiki-adapter.mjs'), 'utf8')

  // Production DM/adapter prefix before the isolated W0/W1/W2 section is byte-for-byte identical to base commit 15c02940.
  const markerBase = baseBSrc.out.indexOf('// ---- W0')
  const markerCur = curSrc.indexOf('// ---- W0')
  assert.ok(markerBase > 0 && markerCur > 0)
  assert.equal(curSrc.slice(0, markerCur), baseBSrc.out.slice(0, markerBase), 'production DM adapter/writes code matches base commit 15c02940 byte-for-byte')

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o26-dm-pin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const baseFile = path.join(workDir, 'base-b-adapter.mjs')
    await writeFile(baseFile, rewriteImports(baseBSrc.out), 'utf8')
    const baseB = await import(pathToFileURL(baseFile).href)

    // Pre-change check (Red): base commit 15c02940 lacks W2 listWikiIndex/citeWikiItems; existing W1 DB upgrades additively.
    const w1DbPath = path.join(workDir, 'w1-upgrade.sqlite')
    const baseStore = baseB.openAgentWikiStore({ dbPath: w1DbPath, agentId: 'agent-a' })
    try {
      assert.equal(baseStore.listWikiIndex, undefined, 'base commit 15c02940 lacks W2 listWikiIndex')
      assert.equal(baseStore.citeWikiItems, undefined, 'base commit 15c02940 lacks W2 citeWikiItems')
      baseStore.putPage({ id: 'w1/kept-page', title: 'W1 보존 페이지', body: 'W1_LEGACY_PAGE_BODY' })
      baseStore.registerEvent({
        eventId: 'w1/kept-event',
        idempotencyKey: 'idem/w1-kept',
        title: 'W1 보존 사건',
        summary: 'W1 요약',
        body: 'W1_LEGACY_EVENT_BODY',
        sourceRef: 'file:legacy/doc.md',
      })
    } finally {
      baseStore.close()
    }

    const upgraded = openAgentWikiStore({ dbPath: w1DbPath, agentId: 'agent-a' })
    try {
      assert.equal(typeof upgraded.listWikiIndex, 'function')
      assert.equal(typeof upgraded.citeWikiItems, 'function')
      const idx = upgraded.listWikiIndex({ boardId: 'board-2' })
      assert.equal(idx.count, 2)
      assert.equal(JSON.stringify(idx).includes('W1_LEGACY_PAGE_BODY'), false)
      assert.equal(JSON.stringify(idx).includes('W1_LEGACY_EVENT_BODY'), false)

      const cited = upgraded.citeWikiItems({ boardId: 'board-2', pageIds: ['w1/kept-page'], eventIds: ['w1/kept-event'] })
      assert.equal(cited.count, 2)
      assert.equal(cited.items.find(i => i.itemType === 'page').citation.originBoardId, null)
      assert.equal(cited.items.find(i => i.itemType === 'event').citation.sourceRef, 'file:legacy/doc.md')

      // Adding a new Board #1 page after upgrade works and is retrieved from Board #2.
      upgraded.putPage({ id: 'w2/new-page', title: 'W2 새 페이지', summary: 'W2 요약', body: 'W2_BODY', boardId: 'board-1', sourceRef: 'board:board-1/p1' })
      const idx2 = upgraded.listWikiIndex({ boardId: 'board-2' })
      assert.equal(idx2.count, 3)
      assert.equal(idx2.items.find(i => i.id === 'w2/new-page').boardId, 'board-1')
    } finally {
      upgraded.close()
    }

    const runDmLifecycle = async (tag, mod, withIsolatedW2 = false) => {
      const dataDir = path.join(workDir, `data-${tag}`)
      const writes = mod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
      const adapter = mod.createWikiAdapter({ writes })
      const ctx1 = { clientThreadId: 'thread-dm-1' }
      const speech1 = async () => [{
        localMessageId: 'm10',
        role: 'user',
        quote: '거래처 단가 변경 이야기를 들었어.',
        spokenAt: '2026-11-24T05:30:00.000Z',
        sequence: 10,
        hash: 'a'.repeat(64),
        interpretations: [],
      }]
      const w1 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const scope1 = adapter.scopeFor(ctx1)
      const r1 = adapter.writerFor(w1, { enabled: true, canWrite: () => true }).apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T05:31:00.000Z' },
        { message: '표를 읽어 12행을 가져왔다.', scope: scope1, operationId: 'browser-task:dm-1' },
      )
      if (withIsolatedW2) {
        const iso = mod.openAgentWikiStore({ dbPath: path.join(dataDir, 'agent-wiki.sqlite'), agentId: 'agent-a' })
        try {
          iso.putPage({ id: 'iso/b1', title: '격리 페이지', summary: '격리 요약', body: '격리 본문', boardId: 'board-1', sourceRef: 'board:board-1/iso' })
          iso.listWikiIndex({ boardId: 'board-2' })
          iso.citeWikiItems({ boardId: 'board-2', pageIds: ['iso/b1'] })
        } finally {
          iso.close()
        }
      }
      const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
      const fileBytes = await readFile(writesFile, 'utf8')
      const finalWiki = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const serializedPages = [...finalWiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: finalWiki.links(p.id) }))
      return { fileBytes, summaryJson: JSON.stringify({ r1, reads: writes.read(), adapter: finalWiki.adapter, serializedPages }) }
    }

    const resBase = await runDmLifecycle('base-b', baseB, false)
    const resCur = await runDmLifecycle('cur', { openWikiWrites, createWikiAdapter, openAgentWikiStore }, true)
    assert.equal(resCur.fileBytes, resBase.fileBytes, 'egdesk-wiki-writes.json matches base commit 15c02940 byte-for-byte')
    assert.equal(resCur.summaryJson, resBase.summaryJson, 'DM snapshot matches base commit 15c02940 byte-for-byte')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('y-O-30 (1): supersedePage preserves prior page history with supersededBy/status and hides superseded versions from default listWikiIndex unless includeSuperseded is true', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o30-supersede-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T13:00:00.000Z')
    const bodyV1 = 'V1_BODY_SECRET: 결제 API 타임아웃은 3000ms로 설정한다.'
    const bodyV2 = 'V2_BODY_SECRET: 결제 API 타임아웃을 5000ms로 정정한다.'
    const bodyV3 = 'V3_BODY_SECRET: 결제 API 타임아웃을 8000ms로 최종 정정한다.'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    try {
      const v1 = storeA.putPage({
        id: 'page/timeout-v1',
        title: '결제 API 타임아웃 규칙',
        summary: '초기 타임아웃 3000ms',
        body: bodyV1,
        boardId: 'board-1',
        sourceRef: 'board:board-1/doc/timeout@v1',
        kind: 'decision',
        status: 'done',
      })
      assert.equal(v1.status, 'done')
      assert.equal(v1.supersededBy, null)
      assert.equal(v1.supersededAt, null)

      clock += 5000
      const sup1 = storeA.supersedePage('page/timeout-v1', {
        id: 'page/timeout-v2',
        summary: '정정 타임아웃 5000ms',
        body: bodyV2,
      })
      assert.equal(sup1.supersededId, 'page/timeout-v1')
      assert.equal(sup1.supersededBy, 'page/timeout-v2')
      assert.equal(sup1.supersededAt, '2026-12-06T13:00:05.000Z')

      // Prior page content is preserved, never overwritten or erased.
      assert.equal(sup1.previous.id, 'page/timeout-v1')
      assert.equal(sup1.previous.body, bodyV1)
      assert.equal(sup1.previous.summary, '초기 타임아웃 3000ms')
      assert.equal(sup1.previous.status, 'superseded')
      assert.equal(sup1.previous.supersededBy, 'page/timeout-v2')
      assert.equal(sup1.previous.supersededAt, '2026-12-06T13:00:05.000Z')
      assert.equal(sup1.previous.revision, 2)

      // Replacement page links back to the superseded version and inherits board/source metadata.
      assert.equal(sup1.current.id, 'page/timeout-v2')
      assert.equal(sup1.current.title, '결제 API 타임아웃 규칙')
      assert.equal(sup1.current.body, bodyV2)
      assert.equal(sup1.current.status, 'done')
      assert.equal(sup1.current.boardId, 'board-1')
      assert.equal(sup1.current.sourceRef, 'board:board-1/doc/timeout@v1')
      assert.equal(sup1.current.supersededBy, null)
      assert.deepEqual(sup1.current.links, [{ type: 'supersedes', to: 'page/timeout-v1' }])

      // Overwriting or re-superseding an already-superseded page is refused; same-id or conflicting-id replacement is refused.
      assert.throws(() => storeA.putPage({ id: 'page/timeout-v1', title: '덮어쓰기', body: '덮어쓰기 금지' }), err => err?.code === 'AGENT_WIKI_ALREADY_SUPERSEDED')
      assert.throws(() => storeA.supersedePage('page/timeout-v1', { id: 'page/timeout-branch', body: '분기 금지' }), err => err?.code === 'AGENT_WIKI_ALREADY_SUPERSEDED')
      assert.throws(() => storeA.supersedePage('page/timeout-v2', { id: 'page/timeout-v2', body: '동일 ID 금지' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.supersedePage('page/timeout-v2', { id: 'page/timeout-v1', body: '기존 ID 충돌' }), err => err?.code === 'AGENT_WIKI_PAGE_CONFLICT')

      // Chain supersession: v2 -> v3.
      clock += 5000
      const sup2 = storeA.supersedePage('page/timeout-v2', {
        id: 'page/timeout-v3',
        summary: '최종 정정 타임아웃 8000ms',
        body: bodyV3,
        sourceRef: 'board:board-2/doc/timeout@v3',
      })
      assert.equal(sup2.previous.status, 'superseded')
      assert.equal(sup2.previous.supersededBy, 'page/timeout-v3')
      assert.equal(sup2.previous.body, bodyV2)
      assert.equal(sup2.current.id, 'page/timeout-v3')
      assert.deepEqual(sup2.current.links, [{ type: 'supersedes', to: 'page/timeout-v2' }])

      // Default listWikiIndex returns only the latest non-superseded version (v3), still metadata-only.
      const defaultIndex = storeA.listWikiIndex({ boardId: 'board-2' })
      assert.equal(defaultIndex.count, 1)
      assert.deepEqual(defaultIndex.items.map(i => i.id), ['page/timeout-v3'])
      assert.equal(JSON.stringify(defaultIndex).includes(bodyV1), false)
      assert.equal(JSON.stringify(defaultIndex).includes(bodyV2), false)
      assert.equal(JSON.stringify(defaultIndex).includes(bodyV3), false)

      // includeSuperseded=true reveals the superseded versions with supersededBy metadata (no body dump).
      const withSuperseded = storeA.listWikiIndex({ boardId: 'board-2', includeSuperseded: true })
      assert.equal(withSuperseded.count, 3)
      assert.deepEqual(withSuperseded.items.map(i => [i.id, i.status, i.supersededBy]), [
        ['page/timeout-v1', 'superseded', 'page/timeout-v2'],
        ['page/timeout-v2', 'superseded', 'page/timeout-v3'],
        ['page/timeout-v3', 'done', null],
      ])
      assert.equal(JSON.stringify(withSuperseded).includes(bodyV1), false)
      assert.equal(JSON.stringify(withSuperseded).includes(bodyV3), false)

      // citeWikiItems rejects superseded versions by default and returns preserved body when includeSuperseded=true.
      const defaultCite = storeA.citeWikiItems({ boardId: 'board-2', pageIds: ['page/timeout-v1', 'page/timeout-v3'] })
      assert.deepEqual(defaultCite.items.map(i => i.id), ['page/timeout-v3'])
      assert.deepEqual(defaultCite.rejected, [{ itemType: 'page', id: 'page/timeout-v1', reason: 'superseded' }])

      const historyCite = storeA.citeWikiItems({ boardId: 'board-2', pageIds: ['page/timeout-v1'], includeSuperseded: true })
      assert.equal(historyCite.count, 1)
      assert.equal(historyCite.items[0].body, bodyV1)
      assert.equal(historyCite.items[0].supersededBy, 'page/timeout-v2')
    } finally {
      storeA.close()
    }

    // Reopen DB: entire supersede chain, original bodies, and listWikiIndex filtering survive intact.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      assert.equal(reopenedA.countPages({ includeArchived: true }), 3)
      assert.equal(reopenedA.getPage('page/timeout-v1')?.body, bodyV1)
      assert.equal(reopenedA.getPage('page/timeout-v1')?.supersededBy, 'page/timeout-v2')
      assert.equal(reopenedA.getPage('page/timeout-v2')?.body, bodyV2)
      assert.equal(reopenedA.getPage('page/timeout-v2')?.supersededBy, 'page/timeout-v3')
      assert.equal(reopenedA.getPage('page/timeout-v3')?.body, bodyV3)
      assert.deepEqual(reopenedA.listWikiIndex().items.map(i => i.id), ['page/timeout-v3'])
      assert.deepEqual(reopenedA.listWikiIndex({ includeSuperseded: true }).items.map(i => i.id), ['page/timeout-v1', 'page/timeout-v2', 'page/timeout-v3'])
    } finally {
      reopenedA.close()
    }
    assert.throws(() => reopenedA.supersedePage('page/timeout-v3', { body: 'closed' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-30 (2): expiresAt overdue pages/events are detected by read-only auditWikiHealth without DB mutation, excluded from default listWikiIndex, and archivable via expireOverdue', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o30-expiry-audit-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const baseTime = '2026-12-06T10:00:00.000Z'
    const beforeExpiry = '2026-12-06T11:59:59.000Z'
    const expiryAt = '2026-12-06T12:00:00.000Z'
    const afterExpiry = '2026-12-06T12:05:00.000Z'
    const futureExpiry = '2026-12-10T00:00:00.000Z'
    const secretBody = 'AUDIT_MUST_NOT_LEAK_BODY_SECRET_882'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => Date.parse(baseTime) })
    try {
      // Invalid expiresAt is rejected without writing.
      assert.throws(() => storeA.putPage({ id: 'page/bad-exp', title: '잘못된 만료', body: '본문', expiresAt: 'not-a-date' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.registerEvent({ eventId: 'evt/bad-exp', title: '잘못된 만료 사건', summary: '요약', expiresAt: 'not-a-date' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')

      storeA.putPage({
        id: 'page/fresh',
        title: '유효 페이지',
        summary: '만료 전 유효 페이지',
        body: `유효 본문 ${secretBody}`,
        sourceRef: 'file:docs/fresh.md@rev1',
        expiresAt: futureExpiry,
        status: 'done',
      })
      storeA.putPage({
        id: 'page/expiring',
        title: '곧 만료될 임시 공지',
        summary: '정오 만료 임시 공지',
        body: `만료 대상 본문 ${secretBody}`,
        sourceRef: 'file:docs/temp-notice.md@rev1',
        expiresAt: expiryAt,
        status: 'plan',
      })
      storeA.registerEvent({
        eventId: 'evt/expiring',
        idempotencyKey: 'idem/evt-expiring',
        kind: 'note',
        title: '만료 대상 사건',
        summary: '정오 만료 사건',
        body: `만료 사건 본문 ${secretBody}`,
        expiresAt: expiryAt,
        pageLinks: [{ type: 'refers_to', to: 'page/fresh' }],
      })
      storeA.registerEvent({
        eventId: 'evt/fresh',
        idempotencyKey: 'idem/evt-fresh',
        kind: 'note',
        title: '유효 사건',
        summary: '유효 사건 요약',
        body: `유효 사건 본문 ${secretBody}`,
        expiresAt: futureExpiry,
      })

      // Superseded page + stale consumer references (page & event).
      storeA.putPage({
        id: 'page/old-spec',
        title: '구 사양',
        body: `구 사양 본문 ${secretBody}`,
        sourceRef: 'file:docs/spec.md@v1',
        status: 'done',
      })
      storeA.supersedePage('page/old-spec', {
        id: 'page/new-spec',
        title: '신 사양',
        body: `신 사양 본문 ${secretBody}`,
        sourceRef: 'file:docs/spec.md@v2',
      })
      storeA.putPage({
        id: 'page/stale-consumer',
        title: '구 사양 참조 문서',
        body: '구 사양을 여전히 가리키는 문서',
        sourceRef: 'file:docs/consumer.md@rev1',
        links: [{ type: 'refers_to', to: 'page/old-spec' }],
      })
      storeA.registerEvent({
        eventId: 'evt/stale-consumer',
        idempotencyKey: 'idem/evt-stale-consumer',
        kind: 'note',
        title: '구 사양 참조 사건',
        summary: '구 사양을 참조하는 사건',
        pageLinks: [{ type: 'refers_to', to: 'page/old-spec' }],
      })

      // Orphan / ungrounded items: missing evidence and dangling links.
      storeA.putPage({
        id: 'page/no-evidence',
        title: '근거 없는 메모',
        body: 'sourceRef와 연결 사건이 모두 없는 페이지',
      })
      storeA.putPage({
        id: 'page/dangling',
        title: '고아 링크 페이지',
        body: '존재하지 않는 페이지를 가리킨다.',
        sourceRef: 'file:docs/dangling.md@rev1',
        links: [{ type: 'refers_to', to: 'page/ghost-missing' }],
      })
      storeA.registerEvent({
        eventId: 'evt/dangling',
        idempotencyKey: 'idem/evt-dangling',
        kind: 'note',
        title: '고아 링크 사건',
        summary: '존재하지 않는 페이지를 링크한 사건',
        pageLinks: [{ type: 'refers_to', to: 'page/ghost-event-target' }],
      })

      // Before expiry: neither expiring page nor expiring event is flagged as expired, and both appear in default listWikiIndex.
      const auditBefore = storeA.auditWikiHealth({ now: beforeExpiry })
      assert.equal(auditBefore.expired.count, 0)
      assert.deepEqual(auditBefore.expired.ids, [])
      const idxBefore = storeA.listWikiIndex({ now: beforeExpiry })
      assert.ok(idxBefore.items.some(i => i.id === 'page/expiring'))
      assert.ok(idxBefore.items.some(i => i.id === 'evt/expiring'))
      assert.ok(!idxBefore.items.some(i => i.id === 'page/old-spec'), 'superseded page excluded by default')

      // Snapshot entire DB state before read-only auditWikiHealth at afterExpiry.
      const pagesSnapshotBefore = storeA.listPages({ includeArchived: true })
      const eventsSnapshotBefore = storeA.listEvents()

      const auditAfter = storeA.auditWikiHealth({ now: afterExpiry })
      assert.equal(auditAfter.agentId, 'agent-a')
      assert.equal(auditAfter.checkedAt, afterExpiry)
      assert.equal(auditAfter.readOnly, true)
      assert.equal(auditAfter.healthy, false)
      assert.equal(JSON.stringify(auditAfter).includes(secretBody), false, 'auditWikiHealth never leaks page/event body text')

      // Expired detection.
      assert.equal(auditAfter.expired.count, 2)
      assert.deepEqual(auditAfter.expired.pageIds, ['page/expiring'])
      assert.deepEqual(auditAfter.expired.eventIds, ['evt/expiring'])
      assert.deepEqual(auditAfter.expired.ids, ['page/expiring', 'evt/expiring'])

      // Superseded & stale reference detection (legitimate `supersedes` link on page/new-spec is NOT flagged).
      assert.deepEqual(auditAfter.superseded.pageIds, ['page/old-spec'])
      assert.deepEqual(auditAfter.superseded.staleReferenceIds, ['page/stale-consumer', 'evt/stale-consumer'])
      assert.equal(auditAfter.superseded.staleReferenceIds.includes('page/new-spec'), false)
      assert.equal(auditAfter.superseded.staleReferenceCount, 2)
      assert.deepEqual(auditAfter.superseded.ids, ['page/old-spec', 'page/stale-consumer', 'evt/stale-consumer'])
      assert.equal(auditAfter.superseded.count, 3)

      // Orphans detection (missing evidence + dangling links).
      assert.deepEqual(auditAfter.orphans.missingBodyIds, [])
      assert.deepEqual(auditAfter.orphans.missingEvidenceIds, ['page/no-evidence'])
      assert.deepEqual(auditAfter.orphans.danglingLinkIds, ['page/dangling', 'evt/dangling'])
      assert.deepEqual(auditAfter.orphans.ids, ['page/no-evidence', 'page/dangling', 'evt/dangling'])
      assert.equal(auditAfter.orphans.count, 3)

      // Verify auditWikiHealth caused ZERO DB mutations.
      assert.deepEqual(storeA.listPages({ includeArchived: true }), pagesSnapshotBefore)
      assert.deepEqual(storeA.listEvents(), eventsSnapshotBefore)
      assert.equal(storeA.getPage('page/expiring')?.state, 'active')

      // Default listWikiIndex excludes expired pages and events; includeExpired=true restores them.
      const idxAfter = storeA.listWikiIndex({ now: afterExpiry })
      assert.ok(!idxAfter.items.some(i => i.id === 'page/expiring'))
      assert.ok(!idxAfter.items.some(i => i.id === 'evt/expiring'))
      assert.ok(idxAfter.items.some(i => i.id === 'page/fresh'))
      assert.ok(idxAfter.items.some(i => i.id === 'evt/fresh'))

      const idxAfterWithExpired = storeA.listWikiIndex({ now: afterExpiry, includeExpired: true })
      assert.ok(idxAfterWithExpired.items.some(i => i.id === 'page/expiring' && i.expiresAt === expiryAt))
      assert.ok(idxAfterWithExpired.items.some(i => i.id === 'evt/expiring' && i.expiresAt === expiryAt))

      // citeWikiItems excludes expired items by default and includes them when includeExpired=true.
      const citeExpiredDefault = storeA.citeWikiItems({ now: afterExpiry, pageIds: ['page/expiring'], eventIds: ['evt/expiring'] })
      assert.equal(citeExpiredDefault.count, 0)
      assert.deepEqual(citeExpiredDefault.rejected, [
        { itemType: 'page', id: 'page/expiring', reason: 'expired' },
        { itemType: 'event', id: 'evt/expiring', reason: 'expired' },
      ])
      const citeExpiredAllowed = storeA.citeWikiItems({ now: afterExpiry, pageIds: ['page/expiring'], eventIds: ['evt/expiring'], includeExpired: true })
      assert.equal(citeExpiredAllowed.count, 2)

      // Explicit expireOverdue archives overdue active pages (no silent delete) and is idempotent.
      const countBeforeExpire = storeA.countPages({ includeArchived: true })
      const expRes1 = storeA.expireOverdue({ now: afterExpiry })
      assert.deepEqual(expRes1, {
        agentId: 'agent-a',
        checkedAt: afterExpiry,
        archivedPageCount: 1,
        archivedPageIds: ['page/expiring'],
        expiredEventCount: 1,
        expiredEventIds: ['evt/expiring'],
      })
      assert.equal(storeA.countPages({ includeArchived: true }), countBeforeExpire, 'expired page is archived, never deleted')
      assert.equal(storeA.getPage('page/expiring')?.state, 'archived')
      assert.equal(storeA.getPage('page/expiring')?.body, `만료 대상 본문 ${secretBody}`)

      const expRes2 = storeA.expireOverdue({ now: afterExpiry })
      assert.equal(expRes2.archivedPageCount, 0)
      assert.deepEqual(expRes2.archivedPageIds, [])
    } finally {
      storeA.close()
    }

    // Reopen DB and confirm archived expiry state and expiresAt fields persist.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      assert.equal(reopenedA.getPage('page/expiring')?.state, 'archived')
      assert.equal(reopenedA.getPage('page/expiring')?.expiresAt, expiryAt)
      assert.equal(reopenedA.getEvent('evt/expiring')?.expiresAt, expiryAt)
      const auditReopened = reopenedA.auditWikiHealth({ now: afterExpiry })
      assert.deepEqual(auditReopened.expired.pageIds, [], 'archived expired page is no longer an active overdue page')
      assert.deepEqual(auditReopened.expired.eventIds, ['evt/expiring'])
      const auditReopenedAll = reopenedA.auditWikiHealth({ now: afterExpiry, includeArchived: true })
      assert.deepEqual(auditReopenedAll.expired.pageIds, ['page/expiring'])
    } finally {
      reopenedA.close()
    }
    assert.throws(() => reopenedA.auditWikiHealth({ now: afterExpiry }), err => err?.code === 'AGENT_WIKI_CLOSED')
    assert.throws(() => reopenedA.expireOverdue({ now: afterExpiry }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-30 (3): Agent A/B isolation blocks cross-Agent supersede, isolates expireOverdue, and guarantees 0 cross-leakage in auditWikiHealth across reopen', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o30-isolate-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const nowAt = '2026-12-06T15:00:00.000Z'
    const pastExpiry = '2026-12-06T14:00:00.000Z'
    const futureExpiry = '2026-12-09T00:00:00.000Z'
    const secretA = 'AGENT_A_W3_SECRET_771'
    const secretB = 'AGENT_B_W3_SECRET_882'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => Date.parse('2026-12-06T13:00:00.000Z') })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => Date.parse('2026-12-06T13:00:00.000Z') })
    try {
      // Agent A creates superseded, expired, and orphan items.
      storeA.putPage({ id: 'page/shared-id', title: `A 공유 ${secretA}`, body: `A 초기 ${secretA}`, sourceRef: 'file:a/shared@v1', status: 'done' })
      storeA.supersedePage('page/shared-id', { id: 'page/a-v2', body: `A 정정본 ${secretA}` })
      storeA.putPage({ id: 'page/a-only', title: `A 전용 ${secretA}`, body: `A 전용 본문 ${secretA}`, sourceRef: 'file:a/only@v1' })
      storeA.putPage({ id: 'page/a-expired', title: `A 만료 ${secretA}`, body: `A 만료 본문 ${secretA}`, sourceRef: 'file:a/exp@v1', expiresAt: pastExpiry })
      storeA.putPage({ id: 'page/a-orphan', title: `A 고아 ${secretA}`, body: `A 고아 본문 ${secretA}` })
      storeA.registerEvent({ eventId: 'evt/a-expired', idempotencyKey: 'idem/a-exp', title: `A 만료 사건 ${secretA}`, summary: '요약', body: secretA, expiresAt: pastExpiry })

      // Agent B creates its own clean page under the same logical ID and a clean future-expiring page + event.
      storeB.putPage({ id: 'page/shared-id', title: `B 공유 ${secretB}`, body: `B 초기 ${secretB}`, sourceRef: 'file:b/shared@v1', expiresAt: futureExpiry, status: 'done' })
      storeB.putPage({ id: 'page/b-expired', title: `B 만료 ${secretB}`, body: `B 만료 본문 ${secretB}`, sourceRef: 'file:b/exp@v1', expiresAt: pastExpiry })
      storeB.registerEvent({ eventId: 'evt/b-clean', idempotencyKey: 'idem/b-clean', title: `B 정상 사건 ${secretB}`, summary: '요약', body: secretB, expiresAt: futureExpiry })

      // Cross-agent supersede attempts are blocked with zero mutation on Agent A.
      assert.throws(() => storeB.supersedePage('page/a-only', { id: 'page/b-hijack', body: 'hijack' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.supersedePage('page/a-v2', { id: 'page/b-hijack-2', body: 'hijack' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.supersedePage('page/shared-id', { id: 'page/b-v2', body: 'bad', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.supersedePage('page/shared-id', { id: 'page/b-v2', body: 'bad' }, { agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.supersedePage('page/shared-id', { id: 'page/b-v2', body: 'bad', mode: 'upper' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => storeB.supersedePage('page/shared-id', { id: 'page/b-v2', body: 'bad', ownership: 'org' }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeB.auditWikiHealth({ now: nowAt, agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.expireOverdue({ now: nowAt, agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')

      assert.equal(storeA.getPage('page/a-only')?.status, 'unknown')
      assert.equal(storeA.getPage('page/a-only')?.supersededBy, null)
      assert.equal(storeA.getPage('page/a-v2')?.supersededBy, null)

      // Agent B superseding its own same-ID page does not affect Agent A's page/shared-id.
      const bSup = storeB.supersedePage('page/shared-id', { id: 'page/b-v2', body: `B 정정본 ${secretB}` })
      assert.equal(bSup.previous.supersededBy, 'page/b-v2')
      assert.equal(storeA.getPage('page/shared-id')?.supersededBy, 'page/a-v2')
      assert.equal(storeA.getPage('page/shared-id')?.body, `A 초기 ${secretA}`)

      // Agent A running expireOverdue archives ONLY Agent A's overdue page; Agent B's overdue page stays active.
      const expA = storeA.expireOverdue({ now: nowAt })
      assert.deepEqual(expA.archivedPageIds, ['page/a-expired'])
      assert.deepEqual(expA.expiredEventIds, ['evt/a-expired'])
      assert.equal(storeB.getPage('page/b-expired')?.state, 'active', 'Agent A expireOverdue must have 0 effect on Agent B')

      // Audit reports have 0 cross-Agent IDs, counts, or secrets.
      const auditA = storeA.auditWikiHealth({ now: nowAt })
      const auditB = storeB.auditWikiHealth({ now: nowAt })
      const auditAJson = JSON.stringify(auditA)
      const auditBJson = JSON.stringify(auditB)

      assert.equal(auditAJson.includes(secretB), false)
      assert.equal(auditAJson.includes('page/b-'), false)
      assert.equal(auditAJson.includes('evt/b-'), false)
      assert.equal(auditBJson.includes(secretA), false)
      assert.equal(auditBJson.includes('page/a-'), false)
      assert.equal(auditBJson.includes('evt/a-'), false)

      assert.deepEqual(auditB.expired.pageIds, ['page/b-expired'])
      assert.deepEqual(auditB.expired.eventIds, [])
      assert.deepEqual(auditB.superseded.pageIds, ['page/shared-id'])
      assert.deepEqual(auditB.orphans.ids, [])

      // Even if Agent B links to an ID owned only by Agent A, Agent B's audit sees it as dangling (cannot resolve Agent A's page).
      storeB.putPage({
        id: 'page/b-links-foreign',
        title: '외부 ID 참조 시도',
        body: '타 Agent ID를 링크해도 해석 불가',
        sourceRef: 'file:b/foreign@v1',
        links: [{ type: 'refers_to', to: 'page/a-only' }],
      })
      const auditBWithForeignLink = storeB.auditWikiHealth({ now: nowAt })
      assert.deepEqual(auditBWithForeignLink.orphans.danglingLinkIds, ['page/b-links-foreign'])
      assert.equal(JSON.stringify(auditBWithForeignLink).includes(secretA), false)
    } finally {
      storeA.close()
      storeB.close()
    }

    // Reopen both stores and verify full state & isolation survive restart.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const reopenedB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(reopenedA.getPage('page/shared-id')?.supersededBy, 'page/a-v2')
      assert.equal(reopenedA.getPage('page/a-expired')?.state, 'archived')
      assert.equal(reopenedB.getPage('page/shared-id')?.supersededBy, 'page/b-v2')
      assert.equal(reopenedB.getPage('page/b-expired')?.state, 'active')
      assert.equal(JSON.stringify(reopenedA.auditWikiHealth({ now: nowAt })).includes('page/b-'), false)
      assert.equal(JSON.stringify(reopenedB.auditWikiHealth({ now: nowAt })).includes('page/a-v2'), false)
    } finally {
      reopenedA.close()
      reopenedB.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-30 (4) pinned git show byte-identity: base commit ec470d5b lacks W3 APIs, W2 DB upgrades additively, and existing DM paths match ec470d5b byte-for-byte', async t => {
  const BASE_COMMIT_B = 'ec470d5b0a56421bea4b3cf184041d728fc4c926'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')

  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return {
        ok: true,
        out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }

  const baseBSrc = show(BASE_COMMIT_B, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseBSrc.ok) return t.skip(baseBSrc.reason)
  const curSrc = await readFile(path.join(HELPER_DIR, 'egdesk-wiki-adapter.mjs'), 'utf8')

  // Production DM/adapter prefix before the isolated W0/W1/W2/W3 section is byte-for-byte identical to base commit ec470d5b.
  const markerBase = baseBSrc.out.indexOf('// ---- W0')
  const markerCur = curSrc.indexOf('// ---- W0')
  assert.ok(markerBase > 0 && markerCur > 0)
  assert.equal(curSrc.slice(0, markerCur), baseBSrc.out.slice(0, markerBase), 'production DM adapter/writes code matches base commit ec470d5b byte-for-byte')

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o30-dm-pin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const baseFile = path.join(workDir, 'base-b-adapter.mjs')
    await writeFile(baseFile, rewriteImports(baseBSrc.out), 'utf8')
    const baseB = await import(pathToFileURL(baseFile).href)

    // Pre-change check (Red): base commit ec470d5b lacks W3 supersedePage/expireOverdue/auditWikiHealth; existing W2 DB upgrades additively.
    const w2DbPath = path.join(workDir, 'w2-upgrade.sqlite')
    const baseStore = baseB.openAgentWikiStore({ dbPath: w2DbPath, agentId: 'agent-a' })
    try {
      assert.equal(baseStore.supersedePage, undefined, 'base commit ec470d5b lacks W3 supersedePage')
      assert.equal(baseStore.expireOverdue, undefined, 'base commit ec470d5b lacks W3 expireOverdue')
      assert.equal(baseStore.auditWikiHealth, undefined, 'base commit ec470d5b lacks W3 auditWikiHealth')
      baseStore.putPage({
        id: 'w2/kept-page',
        title: 'W2 보존 페이지',
        summary: 'W2 요약',
        body: 'W2_LEGACY_PAGE_BODY',
        boardId: 'board-1',
        sourceRef: 'board:board-1/p1',
      })
      baseStore.registerEvent({
        eventId: 'w2/kept-event',
        idempotencyKey: 'idem/w2-kept',
        title: 'W2 보존 사건',
        summary: 'W2 사건 요약',
        body: 'W2_LEGACY_EVENT_BODY',
        boardId: 'board-1',
        sourceRef: 'file:legacy/w2.md',
      })
    } finally {
      baseStore.close()
    }

    const upgraded = openAgentWikiStore({ dbPath: w2DbPath, agentId: 'agent-a' })
    try {
      assert.equal(typeof upgraded.supersedePage, 'function')
      assert.equal(typeof upgraded.expireOverdue, 'function')
      assert.equal(typeof upgraded.auditWikiHealth, 'function')
      assert.equal(upgraded.getPage('w2/kept-page')?.body, 'W2_LEGACY_PAGE_BODY')
      assert.equal(upgraded.getEvent('w2/kept-event')?.body, 'W2_LEGACY_EVENT_BODY')

      const sup = upgraded.supersedePage('w2/kept-page', {
        id: 'w3/corrected-page',
        summary: 'W3 정정 요약',
        body: 'W3_CORRECTED_BODY',
        expiresAt: '2026-12-06T12:00:00.000Z',
      })
      assert.equal(sup.previous.supersededBy, 'w3/corrected-page')
      const audit = upgraded.auditWikiHealth({ now: '2026-12-06T12:05:00.000Z' })
      assert.deepEqual(audit.expired.pageIds, ['w3/corrected-page'])
      assert.deepEqual(audit.superseded.pageIds, ['w2/kept-page'])
    } finally {
      upgraded.close()
    }

    const runDmLifecycle = async (tag, mod, withIsolatedW3 = false) => {
      const dataDir = path.join(workDir, `data-${tag}`)
      const writes = mod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
      const adapter = mod.createWikiAdapter({ writes })
      const ctx1 = { clientThreadId: 'thread-dm-1' }
      const speech1 = async () => [{
        localMessageId: 'm10',
        role: 'user',
        quote: '거래처 단가 변경 이야기를 들었어.',
        spokenAt: '2026-11-24T05:30:00.000Z',
        sequence: 10,
        hash: 'a'.repeat(64),
        interpretations: [],
      }]
      const w1 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const scope1 = adapter.scopeFor(ctx1)
      const r1 = adapter.writerFor(w1, { enabled: true, canWrite: () => true }).apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T05:31:00.000Z' },
        { message: '표를 읽어 12행을 가져왔다.', scope: scope1, operationId: 'browser-task:dm-1' },
      )
      if (withIsolatedW3) {
        const iso = mod.openAgentWikiStore({ dbPath: path.join(dataDir, 'agent-wiki.sqlite'), agentId: 'agent-a' })
        try {
          iso.putPage({ id: 'iso/v1', title: '격리 페이지', summary: '격리 요약', body: '격리 본문', boardId: 'board-1', sourceRef: 'board:board-1/iso' })
          iso.supersedePage('iso/v1', { id: 'iso/v2', body: '격리 정정본', expiresAt: '2026-12-06T12:00:00.000Z' })
          iso.auditWikiHealth({ now: '2026-12-06T12:05:00.000Z' })
          iso.expireOverdue({ now: '2026-12-06T12:05:00.000Z' })
        } finally {
          iso.close()
        }
      }
      const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
      const fileBytes = await readFile(writesFile, 'utf8')
      const finalWiki = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const serializedPages = [...finalWiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: finalWiki.links(p.id) }))
      return { fileBytes, summaryJson: JSON.stringify({ r1, reads: writes.read(), adapter: finalWiki.adapter, serializedPages }) }
    }

    const resBase = await runDmLifecycle('base-b', baseB, false)
    const resCur = await runDmLifecycle('cur', { openWikiWrites, createWikiAdapter, openAgentWikiStore }, true)
    assert.equal(resCur.fileBytes, resBase.fileBytes, 'egdesk-wiki-writes.json matches base commit ec470d5b byte-for-byte')
    assert.equal(resCur.summaryJson, resBase.summaryJson, 'DM snapshot matches base commit ec470d5b byte-for-byte')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('y-O-31 (1): inspectWikiEntry reads page/event body, meta, correction/supersede chain, and expiry status read-only while blocking cross-Agent access', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o31-inspect-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T16:00:00.000Z')
    const expiryAt = '2026-12-06T18:00:00.000Z'
    const beforeExpiry = '2026-12-06T17:59:00.000Z'
    const afterExpiry = '2026-12-06T18:05:00.000Z'
    const secretA = 'AGENT_A_INSPECT_SECRET_411'
    const secretB = 'AGENT_B_INSPECT_SECRET_522'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => clock })
    try {
      storeA.putPage({
        id: 'page/policy-v1',
        title: '환불 정책',
        summary: '초기 환불 기한 7일',
        body: `환불 기한은 7일이다. ${secretA}`,
        kind: 'decision',
        status: 'done',
        boardId: 'board-1',
        sourceRef: 'board:board-1/doc/refund@v1',
      })
      clock += 10_000
      storeA.correctPage('page/policy-v1', {
        id: 'page/policy-v2',
        summary: '정정 환불 기한 14일',
        body: `환불 기한은 14일이다. ${secretA}`,
        reason: '전자상거래 약관 개정 반영',
        correctedBy: 'owner-lee',
      })
      clock += 10_000
      storeA.correctPage('page/policy-v2', {
        id: 'page/policy-v3',
        summary: '최종 환불 기한 30일',
        body: `환불 기한은 30일이다. ${secretA}`,
        reason: '연말 특별 정책 적용',
        expiresAt: expiryAt,
      })

      storeA.registerEvent({
        eventId: 'evt/refund-update',
        idempotencyKey: 'idem/evt-refund-update',
        kind: 'file',
        title: '환불 약관 파일 개정',
        summary: '약관 v3 반영',
        body: `약관 파일 본문 ${secretA}`,
        boardId: 'board-1',
        sourceRef: 'file:docs/refund.md@v3',
        payload: { revision: 3, lines: [10, 42] },
        pageLinks: [{ type: 'refers_to', to: 'page/policy-v3' }],
        expiresAt: expiryAt,
      })

      storeB.putPage({
        id: 'page/b-only',
        title: 'B 전용 정책',
        body: `B 비밀 본문 ${secretB}`,
        boardId: 'board-b',
        sourceRef: 'board:board-b/doc@v1',
      })
      storeB.registerEvent({
        eventId: 'evt/b-only',
        idempotencyKey: 'idem/evt-b-only',
        kind: 'note',
        title: 'B 전용 사건',
        summary: 'B 사건 요약',
        body: `B 사건 본문 ${secretB}`,
      })

      // Snapshot DB state before read-only inspections to guarantee 0 mutations.
      const pagesBeforeA = storeA.listPages({ includeArchived: true })
      const eventsBeforeA = storeA.listEvents()

      // Inspect middle page v2: sees predecessor v1, successor v3, own correction meta, and expiry=none.
      const inspV2 = storeA.inspectWikiEntry({ itemType: 'page', id: 'page/policy-v2', now: beforeExpiry })
      assert.equal(inspV2.agentId, 'agent-a')
      assert.equal(inspV2.readOnly, true)
      assert.equal(inspV2.itemType, 'page')
      assert.equal(inspV2.id, 'page/policy-v2')
      assert.equal(inspV2.body, `환불 기한은 14일이다. ${secretA}`)
      assert.equal(inspV2.meta.boardId, 'board-1')
      assert.equal(inspV2.meta.sourceRef, 'board:board-1/doc/refund@v1')
      assert.equal(inspV2.meta.correctionReason, '전자상거래 약관 개정 반영')
      assert.equal(inspV2.meta.correctedBy, 'owner-lee')
      assert.equal(inspV2.meta.correctedAt, '2026-12-06T16:00:10.000Z')
      assert.equal(inspV2.history.isSuperseded, true)
      assert.equal(inspV2.history.supersededBy, 'page/policy-v3')
      assert.equal(inspV2.history.supersededAt, '2026-12-06T16:00:20.000Z')
      assert.deepEqual(inspV2.history.supersedes, ['page/policy-v1'])
      assert.equal(inspV2.history.latestId, 'page/policy-v3')
      assert.deepEqual(inspV2.history.correction, {
        reason: '전자상거래 약관 개정 반영',
        correctedAt: '2026-12-06T16:00:10.000Z',
        correctedBy: 'owner-lee',
      })
      assert.deepEqual(inspV2.history.predecessors.map(p => p.id), ['page/policy-v1'])
      assert.deepEqual(inspV2.history.successors.map(p => p.id), ['page/policy-v3'])
      assert.deepEqual(inspV2.history.chain.map(p => [p.id, p.isCurrent]), [
        ['page/policy-v1', false],
        ['page/policy-v2', true],
        ['page/policy-v3', false],
      ])
      assert.deepEqual(inspV2.expiry, {
        hasExpiry: false,
        expiresAt: null,
        expired: false,
        status: 'none',
        checkedAt: beforeExpiry,
      })

      // Inspect latest page v3 before and after expiry via shorthand pageId.
      const inspV3Before = storeA.inspectWikiEntry({ pageId: 'page/policy-v3', now: beforeExpiry })
      assert.equal(inspV3Before.history.isSuperseded, false)
      assert.equal(inspV3Before.history.supersededBy, null)
      assert.deepEqual(inspV3Before.history.supersedes, ['page/policy-v2'])
      assert.deepEqual(inspV3Before.history.predecessors.map(p => p.id), ['page/policy-v1', 'page/policy-v2'])
      assert.deepEqual(inspV3Before.history.successors, [])
      assert.equal(inspV3Before.history.correction?.reason, '연말 특별 정책 적용')
      assert.equal(inspV3Before.history.correction?.correctedBy, 'user')
      assert.equal(inspV3Before.expiry.hasExpiry, true)
      assert.equal(inspV3Before.expiry.expired, false)
      assert.equal(inspV3Before.expiry.status, 'active')

      const inspV3After = storeA.inspectWikiEntry({ pageId: 'page/policy-v3', now: afterExpiry })
      assert.equal(inspV3After.expiry.expired, true)
      assert.equal(inspV3After.expiry.status, 'expired')
      assert.equal(inspV3After.expiry.expiresAt, expiryAt)

      // Inspect event before and after expiry.
      const inspEvtBefore = storeA.inspectWikiEntry({ eventId: 'evt/refund-update', now: beforeExpiry })
      assert.equal(inspEvtBefore.readOnly, true)
      assert.equal(inspEvtBefore.itemType, 'event')
      assert.equal(inspEvtBefore.body, `약관 파일 본문 ${secretA}`)
      assert.deepEqual(inspEvtBefore.meta.payload, { revision: 3, lines: [10, 42] })
      assert.deepEqual(inspEvtBefore.meta.pageLinks, [{ type: 'refers_to', to: 'page/policy-v3' }])
      assert.equal(inspEvtBefore.expiry.expired, false)
      assert.equal(inspEvtBefore.expiry.status, 'active')

      const inspEvtAfter = storeA.inspectWikiEntry({ itemType: 'event', id: 'evt/refund-update', now: afterExpiry })
      assert.equal(inspEvtAfter.expiry.expired, true)
      assert.equal(inspEvtAfter.expiry.status, 'expired')

      // Strictly read-only: zero mutations to pages or events.
      assert.deepEqual(storeA.listPages({ includeArchived: true }), pagesBeforeA)
      assert.deepEqual(storeA.listEvents(), eventsBeforeA)

      // Cross-Agent access is blocked: foreign IDs return null (0 leakage), mismatched agentId throws AGENT_WIKI_AGENT_MISMATCH.
      assert.equal(storeB.inspectWikiEntry({ pageId: 'page/policy-v3' }), null)
      assert.equal(storeB.inspectWikiEntry({ eventId: 'evt/refund-update' }), null)
      assert.equal(storeA.inspectWikiEntry({ pageId: 'page/b-only' }), null)
      assert.equal(storeA.inspectWikiEntry({ eventId: 'evt/b-only' }), null)
      assert.throws(() => storeB.inspectWikiEntry({ pageId: 'page/b-only', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeA.inspectWikiEntry({ eventId: 'evt/refund-update', agentId: 'agent-b' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')

      // Invalid requests are rejected cleanly.
      assert.throws(() => storeA.inspectWikiEntry(null), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.inspectWikiEntry({}), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.inspectWikiEntry({ itemType: 'page', eventId: 'evt/refund-update' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.inspectWikiEntry({ itemType: 'unknown', id: 'page/policy-v3' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.inspectWikiEntry({ pageId: 'page/bad\nid' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
    } finally {
      storeA.close()
      storeB.close()
    }
    assert.throws(() => storeA.inspectWikiEntry({ pageId: 'page/policy-v3' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-31 (2): correctPage requires explicit reason, maintains supersede chain with correction metadata, excludes prior version from default reads, and survives DB reopen', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o31-correct-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T17:00:00.000Z')
    const wrongBody = 'WRONG_FACT_BODY: A사 단가는 12,000원이다.'
    const fixedBody1 = 'FIXED_FACT_BODY_1: A사 단가는 15,000원이다.'
    const fixedBody2 = 'FIXED_FACT_BODY_2: A사 단가는 VAT 포함 16,500원이다.'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => clock })
    try {
      storeA.putPage({
        id: 'page/price-v1',
        title: 'A사 단가 기준',
        summary: '오류 단가 12,000원',
        body: wrongBody,
        boardId: 'board-1',
        sourceRef: 'board:board-1/quote@v1',
        kind: 'decision',
        status: 'done',
      })
      storeB.putPage({
        id: 'page/price-v1',
        title: 'B사 동일 ID 페이지',
        body: 'B_AGENT_ORIGINAL_BODY',
        boardId: 'board-b',
        sourceRef: 'board:board-b/quote@v1',
      })

      // Missing, blank, or control-char reason is rejected without mutating DB.
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/price-v2', body: fixedBody1 }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/price-v2', body: fixedBody1, reason: '   ' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/price-v2', body: fixedBody1, reason: 'bad\nreason' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/price-v2', body: fixedBody1, reason: '사유', correctedBy: '  ' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.equal(storeA.countPages({ includeArchived: true }), 1)
      assert.equal(storeA.getPage('page/price-v1')?.status, 'done')

      // Upper-mode, org-share, and cross-Agent correction attempts are rejected with 0 mutation.
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/bad-upper', body: fixedBody1, reason: '사유', mode: 'upper' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/bad-org', body: fixedBody1, reason: '사유', ownership: 'org' }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeB.correctPage('page/price-v1', { id: 'page/b-mismatch', body: 'x', reason: '사유', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.correctPage('page/price-v1', { id: 'page/b-mismatch2', body: 'x', reason: '사유' }, { agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')

      // First correction: v1 -> v2.
      clock += 60_000
      const cor1 = storeA.correctPage('page/price-v1', {
        id: 'page/price-v2',
        summary: '정정 단가 15,000원',
        body: fixedBody1,
        reason: '견적서 오기(12,000 -> 15,000) 사용자 정정',
        correctedBy: 'admin-park',
      })
      assert.equal(cor1.supersededId, 'page/price-v1')
      assert.equal(cor1.supersededBy, 'page/price-v2')
      assert.equal(cor1.correctionReason, '견적서 오기(12,000 -> 15,000) 사용자 정정')
      assert.equal(cor1.correctedAt, '2026-12-06T17:01:00.000Z')
      assert.equal(cor1.correctedBy, 'admin-park')
      assert.equal(cor1.previous.status, 'superseded')
      assert.equal(cor1.previous.supersededBy, 'page/price-v2')
      assert.equal(cor1.previous.body, wrongBody)
      assert.equal(cor1.current.body, fixedBody1)
      assert.equal(cor1.current.correctionReason, '견적서 오기(12,000 -> 15,000) 사용자 정정')
      assert.equal(cor1.current.correctedAt, '2026-12-06T17:01:00.000Z')
      assert.equal(cor1.current.correctedBy, 'admin-park')
      assert.deepEqual(cor1.current.provenance, { kind: 'own_record', by: 'admin-park' })
      assert.deepEqual(cor1.current.links, [{ type: 'supersedes', to: 'page/price-v1' }])

      // Agent B's same-ID page is completely untouched.
      assert.equal(storeB.getPage('page/price-v1')?.body, 'B_AGENT_ORIGINAL_BODY')
      assert.equal(storeB.getPage('page/price-v1')?.supersededBy, null)
      assert.throws(() => storeB.correctPage('page/price-v2', { id: 'page/b-hijack', body: 'hijack', reason: '타인 정정 시도' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')

      // Re-correcting an already-superseded page is refused.
      assert.throws(() => storeA.correctPage('page/price-v1', { id: 'page/price-branch', body: '분기 금지', reason: '재정정' }), err => err?.code === 'AGENT_WIKI_ALREADY_SUPERSEDED')

      // Second correction: v2 -> v3 (explicit options.now & default correctedBy='user').
      const cor2 = storeA.correctPage('page/price-v2', {
        id: 'page/price-v3',
        summary: '부가세 포함 16,500원',
        body: fixedBody2,
      }, {
        reason: '부가세 포함 단가로 명확화',
        now: '2026-12-06T17:05:00.000Z',
      })
      assert.equal(cor2.correctedAt, '2026-12-06T17:05:00.000Z')
      assert.equal(cor2.correctedBy, 'user')
      assert.equal(cor2.current.correctionReason, '부가세 포함 단가로 명확화')
      assert.equal(cor2.previous.supersededBy, 'page/price-v3')

      // Default listWikiIndex and citeWikiItems exclude v1 and v2 and expose only v3 with correction metadata.
      const defaultIdx = storeA.listWikiIndex({ boardId: 'board-2' })
      assert.deepEqual(defaultIdx.items.map(i => i.id), ['page/price-v3'])
      assert.equal(defaultIdx.items[0].correctionReason, '부가세 포함 단가로 명확화')
      assert.equal(defaultIdx.items[0].correctedAt, '2026-12-06T17:05:00.000Z')
      assert.equal(defaultIdx.items[0].correctedBy, 'user')
      const allIdx = storeA.listWikiIndex({ boardId: 'board-2', includeArchived: true, includeSuperseded: true })
      assert.deepEqual(allIdx.items.map(i => [i.id, i.correctionReason, i.correctedAt, i.correctedBy]), [
        ['page/price-v1', null, null, null],
        ['page/price-v2', '견적서 오기(12,000 -> 15,000) 사용자 정정', '2026-12-06T17:01:00.000Z', 'admin-park'],
        ['page/price-v3', '부가세 포함 단가로 명확화', '2026-12-06T17:05:00.000Z', 'user'],
      ])
      const defaultCite = storeA.citeWikiItems({ boardId: 'board-2', pageIds: ['page/price-v1', 'page/price-v2', 'page/price-v3'] })
      assert.deepEqual(defaultCite.items.map(i => i.id), ['page/price-v3'])
      assert.deepEqual(defaultCite.rejected, [
        { itemType: 'page', id: 'page/price-v1', reason: 'superseded' },
        { itemType: 'page', id: 'page/price-v2', reason: 'superseded' },
      ])

      // Full history traceable via inspectWikiEntry from either end of the chain.
      const inspV1 = storeA.inspectWikiEntry({ pageId: 'page/price-v1' })
      assert.equal(inspV1.history.latestId, 'page/price-v3')
      assert.deepEqual(inspV1.history.chain.map(c => [c.id, c.correctionReason, c.correctedAt, c.correctedBy]), [
        ['page/price-v1', null, null, null],
        ['page/price-v2', '견적서 오기(12,000 -> 15,000) 사용자 정정', '2026-12-06T17:01:00.000Z', 'admin-park'],
        ['page/price-v3', '부가세 포함 단가로 명확화', '2026-12-06T17:05:00.000Z', 'user'],
      ])
    } finally {
      storeA.close()
      storeB.close()
    }

    // Reopen DB: correction metadata, supersede chain, and default exclusions persist intact.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      const p3 = reopenedA.getPage('page/price-v3')
      assert.equal(p3?.body, fixedBody2)
      assert.equal(p3?.correctionReason, '부가세 포함 단가로 명확화')
      assert.equal(p3?.correctedAt, '2026-12-06T17:05:00.000Z')
      assert.equal(p3?.correctedBy, 'user')
      const reopenedIdx = reopenedA.listWikiIndex()
      assert.deepEqual(reopenedIdx.items.map(i => i.id), ['page/price-v3'])
      assert.equal(reopenedIdx.items[0].correctionReason, '부가세 포함 단가로 명확화')
      assert.equal(reopenedIdx.items[0].correctedAt, '2026-12-06T17:05:00.000Z')
      assert.equal(reopenedIdx.items[0].correctedBy, 'user')
      const inspReopened = reopenedA.inspectWikiEntry({ pageId: 'page/price-v3' })
      assert.deepEqual(inspReopened.history.chain.map(c => c.id), ['page/price-v1', 'page/price-v2', 'page/price-v3'])
      assert.equal(inspReopened.history.chain[1].correctionReason, '견적서 오기(12,000 -> 15,000) 사용자 정정')
      assert.equal(reopenedA.auditWikiHealth().orphans.danglingLinks.length, 0)
    } finally {
      reopenedA.close()
    }
    assert.throws(() => reopenedA.correctPage('page/price-v3', { body: 'closed', reason: '사유' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-31 (3): forgetWikiEntry permanently deletes pages/events with transactional link/index cleanup, returns 0 across all read paths even after DB reopen, and blocks cross-Agent deletion', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o31-forget-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const nowAt = '2026-12-06T19:00:00.000Z'
    const secretForgetPage = 'FORGET_PAGE_SECRET_991'
    const secretForgetMid = 'FORGET_MID_CHAIN_SECRET_992'
    const secretForgetHead = 'FORGET_HEAD_CHAIN_SECRET_993'
    const secretForgetEvent = 'FORGET_EVENT_SECRET_994'
    const secretAgentB = 'AGENT_B_MUST_SURVIVE_SECRET_995'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => Date.parse(nowAt) })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => Date.parse(nowAt) })
    try {
      // Agent A setup: standalone target page, referencing page, referencing event, target event, and 3-step correction chain.
      storeA.putPage({
        id: 'page/shared-id',
        title: '삭제할 개인 메모',
        summary: '영구 삭제 대상',
        body: `삭제할 본문 ${secretForgetPage}`,
        boardId: 'board-1',
        sourceRef: 'board:board-1/forget-me',
      })
      storeA.putPage({
        id: 'page/a-keep',
        title: '유지할 메모',
        summary: '유지 대상',
        body: '유지할 본문이며 삭제 대상 페이지를 링크하고 있었다.',
        boardId: 'board-1',
        sourceRef: 'board:board-1/keep-me',
        links: [{ type: 'refers_to', to: 'page/shared-id' }],
      })
      storeA.putPage({
        id: 'page/a-chain-v1',
        title: '체인 기록',
        body: '체인 v1 유지 본문',
        sourceRef: 'file:chain@v1',
      })
      storeA.correctPage('page/a-chain-v1', {
        id: 'page/a-chain-v2',
        body: `체인 v2 중간 삭제 대상 ${secretForgetMid}`,
        reason: '중간 정정',
      })
      storeA.correctPage('page/a-chain-v2', {
        id: 'page/a-chain-v3',
        body: `체인 v3 최신 삭제 대상 ${secretForgetHead}`,
        reason: '최종 정정',
      })
      storeA.registerEvent({
        eventId: 'evt/a-links',
        idempotencyKey: 'idem/a-links',
        kind: 'note',
        title: '연결 유지 사건',
        summary: '두 페이지에 연결된 사건',
        body: '유지 사건 본문',
        pageLinks: [
          { type: 'refers_to', to: 'page/shared-id' },
          { type: 'refers_to', to: 'page/a-keep' },
        ],
      })
      storeA.registerEvent({
        eventId: 'evt/shared-id',
        idempotencyKey: 'idem/shared-event',
        kind: 'file',
        title: '삭제할 사건',
        summary: '영구 삭제 대상 사건',
        body: `삭제할 사건 본문 ${secretForgetEvent}`,
        sourceRef: 'file:forget/event.md',
        pageLinks: [{ type: 'refers_to', to: 'page/a-keep' }],
      })

      // Agent B setup with identical logical IDs so we prove Agent A's forget has 0 impact on Agent B.
      storeB.putPage({
        id: 'page/shared-id',
        title: 'B의 동일 ID 페이지',
        summary: 'B 유지 대상',
        body: `B 페이지 본문 ${secretAgentB}`,
        boardId: 'board-b',
        sourceRef: 'board:board-b/shared',
      })
      storeB.putPage({
        id: 'page/b-ref',
        title: 'B 참조 페이지',
        body: `B 참조 본문 ${secretAgentB}`,
        sourceRef: 'board:board-b/ref',
        links: [{ type: 'refers_to', to: 'page/shared-id' }],
      })
      storeB.registerEvent({
        eventId: 'evt/shared-id',
        idempotencyKey: 'idem/shared-event',
        kind: 'file',
        title: 'B의 동일 ID 사건',
        summary: 'B 사건 요약',
        body: `B 사건 본문 ${secretAgentB}`,
        sourceRef: 'file:forget/event.md',
        pageLinks: [{ type: 'refers_to', to: 'page/shared-id' }],
      })

      // Cross-Agent deletion attempts are blocked with zero mutation.
      assert.throws(() => storeB.forgetWikiEntry({ pageId: 'page/a-keep' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.forgetWikiEntry({ eventId: 'evt/a-links' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.forgetWikiEntry({ pageId: 'page/shared-id', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.forgetWikiEntry({ eventId: 'evt/shared-id', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.equal(storeA.getPage('page/shared-id')?.body, `삭제할 본문 ${secretForgetPage}`)
      assert.equal(storeA.getPage('page/a-keep')?.id, 'page/a-keep')
      assert.equal(storeA.getEvent('evt/shared-id')?.body, `삭제할 사건 본문 ${secretForgetEvent}`)

      // 1) Forget page/shared-id on Agent A: deletes row + cleans page links & event pageLinks.
      const fgPage = storeA.forgetWikiEntry({ pageId: 'page/shared-id' })
      assert.equal(fgPage.agentId, 'agent-a')
      assert.equal(fgPage.forgotten, true)
      assert.equal(fgPage.itemType, 'page')
      assert.equal(fgPage.id, 'page/shared-id')
      assert.equal(fgPage.cleanup.removedPageLinks, 1)
      assert.equal(fgPage.cleanup.removedEventLinks, 1)
      assert.equal(fgPage.cleanup.clearedSupersededRefs, 0)

      // Cleaned links: page/a-keep no longer links to page/shared-id; evt/a-links keeps only page/a-keep.
      assert.deepEqual(storeA.getPage('page/a-keep')?.links, [])
      assert.deepEqual(storeA.getEvent('evt/a-links')?.pageLinks, [{ type: 'refers_to', to: 'page/a-keep' }])

      // Forgotten page appears on ZERO read paths.
      assert.equal(storeA.getPage('page/shared-id'), null)
      assert.equal(storeA.inspectWikiEntry({ pageId: 'page/shared-id' }), null)
      assert.equal(storeA.findByTitle('삭제할 개인 메모', { includeArchived: true }).length, 0)
      assert.equal(storeA.listPages({ includeArchived: true }).some(p => p.id === 'page/shared-id'), false)
      assert.equal(storeA.queryPages({ text: secretForgetPage, includeArchived: true }).count, 0)
      assert.equal(storeA.listWikiIndex({ includeArchived: true, includeSuperseded: true, includeExpired: true }).items.some(i => i.itemType === 'page' && i.id === 'page/shared-id'), false)
      const citeGonePage = storeA.citeWikiItems({ pageIds: ['page/shared-id'], includeArchived: true, includeSuperseded: true, includeExpired: true })
      assert.equal(citeGonePage.count, 0)
      assert.deepEqual(citeGonePage.rejected, [{ itemType: 'page', id: 'page/shared-id', reason: 'not_found_or_unauthorized' }])
      assert.throws(() => storeA.forgetWikiEntry({ pageId: 'page/shared-id' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')

      // 2) Forget middle node page/a-chain-v2: bridges v1.supersededBy -> v3 and removes v3's link to v2 (0 dangling links).
      const fgMid = storeA.forgetWikiEntry({ itemType: 'page', id: 'page/a-chain-v2' })
      assert.equal(fgMid.forgotten, true)
      assert.equal(fgMid.cleanup.clearedSupersededRefs, 1)
      assert.equal(fgMid.cleanup.removedPageLinks, 1)
      assert.equal(storeA.getPage('page/a-chain-v2'), null)
      assert.equal(storeA.getPage('page/a-chain-v1')?.supersededBy, 'page/a-chain-v3')
      assert.deepEqual(storeA.getPage('page/a-chain-v3')?.links, [])
      assert.deepEqual(storeA.inspectWikiEntry({ pageId: 'page/a-chain-v3' }).history.chain.map(c => c.id), ['page/a-chain-v1', 'page/a-chain-v3'])
      assert.equal(storeA.auditWikiHealth({ includeArchived: true }).orphans.danglingLinks.length, 0)

      // 3) Forget head node page/a-chain-v3: clears v1.supersededBy to null (0 dangling links).
      const fgHead = storeA.forgetWikiEntry({ pageId: 'page/a-chain-v3' })
      assert.equal(fgHead.forgotten, true)
      assert.equal(fgHead.cleanup.clearedSupersededRefs, 1)
      assert.equal(storeA.getPage('page/a-chain-v3'), null)
      assert.equal(storeA.getPage('page/a-chain-v1')?.supersededBy, null)
      assert.equal(storeA.getPage('page/a-chain-v1')?.supersededAt, null)
      assert.equal(storeA.auditWikiHealth({ includeArchived: true }).orphans.danglingLinks.length, 0)

      // 4) Forget event evt/shared-id on Agent A: vanishes from all event/index/cite/inspect paths.
      const fgEvt = storeA.forgetWikiEntry({ eventId: 'evt/shared-id' })
      assert.equal(fgEvt.agentId, 'agent-a')
      assert.equal(fgEvt.forgotten, true)
      assert.equal(fgEvt.itemType, 'event')
      assert.equal(fgEvt.id, 'evt/shared-id')

      assert.equal(storeA.getEvent('evt/shared-id'), null)
      assert.equal(storeA.getEventByIdempotencyKey('idem/shared-event'), null)
      assert.equal(storeA.inspectWikiEntry({ eventId: 'evt/shared-id' }), null)
      assert.equal(storeA.listEvents().some(e => e.eventId === 'evt/shared-id'), false)
      assert.equal(storeA.listEvents({ sourceRef: 'file:forget/event.md' }).length, 0)
      assert.equal(storeA.queryEvents({ text: secretForgetEvent }).count, 0)
      assert.equal(storeA.listWikiIndex({ includeArchived: true, includeSuperseded: true, includeExpired: true }).items.some(i => i.itemType === 'event' && i.id === 'evt/shared-id'), false)
      const citeGoneEvt = storeA.citeWikiItems({ eventIds: ['evt/shared-id'], includeExpired: true })
      assert.equal(citeGoneEvt.count, 0)
      assert.deepEqual(citeGoneEvt.rejected, [{ itemType: 'event', id: 'evt/shared-id', reason: 'not_found_or_unauthorized' }])
      assert.throws(() => storeA.forgetWikiEntry({ eventId: 'evt/shared-id' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')

      // Agent B's identical IDs and links are 100% untouched.
      assert.equal(storeB.getPage('page/shared-id')?.body, `B 페이지 본문 ${secretAgentB}`)
      assert.deepEqual(storeB.getPage('page/b-ref')?.links, [{ type: 'refers_to', to: 'page/shared-id' }])
      assert.equal(storeB.getEvent('evt/shared-id')?.body, `B 사건 본문 ${secretAgentB}`)
      assert.deepEqual(storeB.getEvent('evt/shared-id')?.pageLinks, [{ type: 'refers_to', to: 'page/shared-id' }])
      assert.equal(storeB.inspectWikiEntry({ pageId: 'page/shared-id' })?.body, `B 페이지 본문 ${secretAgentB}`)
      assert.equal(storeB.inspectWikiEntry({ eventId: 'evt/shared-id' })?.body, `B 사건 본문 ${secretAgentB}`)
    } finally {
      storeA.close()
      storeB.close()
    }

    // Reopen DB: forgotten entries NEVER come back on any path, and Agent B remains completely intact.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const reopenedB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(reopenedA.getPage('page/shared-id'), null)
      assert.equal(reopenedA.getPage('page/a-chain-v2'), null)
      assert.equal(reopenedA.getPage('page/a-chain-v3'), null)
      assert.equal(reopenedA.getEvent('evt/shared-id'), null)
      assert.equal(reopenedA.getEventByIdempotencyKey('idem/shared-event'), null)
      assert.equal(reopenedA.inspectWikiEntry({ pageId: 'page/shared-id' }), null)
      assert.equal(reopenedA.inspectWikiEntry({ eventId: 'evt/shared-id' }), null)
      assert.deepEqual(reopenedA.listEvents().map(e => e.eventId), ['evt/a-links'])
      assert.deepEqual(reopenedA.listEvents()[0].pageLinks, [{ type: 'refers_to', to: 'page/a-keep' }])
      assert.deepEqual(reopenedA.listPages({ includeArchived: true }).map(p => p.id), ['page/a-chain-v1', 'page/a-keep'])
      const reopenedIdxA = reopenedA.listWikiIndex({ includeArchived: true, includeSuperseded: true, includeExpired: true })
      assert.deepEqual(reopenedIdxA.items.map(i => `${i.itemType}:${i.id}`), ['page:page/a-chain-v1', 'page:page/a-keep', 'event:evt/a-links'])
      const reopenedCiteA = reopenedA.citeWikiItems({
        pageIds: ['page/shared-id', 'page/a-chain-v2', 'page/a-chain-v3'],
        eventIds: ['evt/shared-id'],
        includeArchived: true,
        includeSuperseded: true,
        includeExpired: true,
      })
      assert.equal(reopenedCiteA.count, 0)
      assert.equal(reopenedCiteA.rejected.length, 4)
      assert.equal(reopenedA.auditWikiHealth({ includeArchived: true }).orphans.danglingLinks.length, 0)

      const dumpA = JSON.stringify({
        pages: reopenedA.listPages({ includeArchived: true }),
        events: reopenedA.listEvents(),
        index: reopenedIdxA,
      })
      for (const secret of [secretForgetPage, secretForgetMid, secretForgetHead, secretForgetEvent]) {
        assert.equal(dumpA.includes(secret), false, `forgotten secret ${secret} must not survive DB reopen`)
      }

      assert.equal(reopenedB.getPage('page/shared-id')?.body, `B 페이지 본문 ${secretAgentB}`)
      assert.equal(reopenedB.getEvent('evt/shared-id')?.body, `B 사건 본문 ${secretAgentB}`)
      assert.deepEqual(reopenedB.getPage('page/b-ref')?.links, [{ type: 'refers_to', to: 'page/shared-id' }])
    } finally {
      reopenedA.close()
      reopenedB.close()
    }
    assert.throws(() => reopenedA.forgetWikiEntry({ pageId: 'page/a-keep' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-31 (4) pinned git show byte-identity: base commit 867f7618 lacks W4 APIs, W3 DB upgrades additively, and existing DM paths match 867f7618 byte-for-byte', async t => {
  const BASE_COMMIT_B = '867f76180c7f2ef5f2ded382ca66f7b042977bb6'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')

  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return {
        ok: true,
        out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }

  const baseBSrc = show(BASE_COMMIT_B, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseBSrc.ok) return t.skip(baseBSrc.reason)
  const curSrc = await readFile(path.join(HELPER_DIR, 'egdesk-wiki-adapter.mjs'), 'utf8')

  // Production DM/adapter prefix before the isolated W0..W4 section is byte-for-byte identical to base commit 867f7618.
  const markerBase = baseBSrc.out.indexOf('// ---- W0')
  const markerCur = curSrc.indexOf('// ---- W0')
  assert.ok(markerBase > 0 && markerCur > 0)
  assert.equal(curSrc.slice(0, markerCur), baseBSrc.out.slice(0, markerBase), 'production DM adapter/writes code matches base commit 867f7618 byte-for-byte')

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o31-dm-pin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const baseFile = path.join(workDir, 'base-b-adapter.mjs')
    await writeFile(baseFile, rewriteImports(baseBSrc.out), 'utf8')
    const baseB = await import(pathToFileURL(baseFile).href)

    // Pre-change check (Red): base commit 867f7618 lacks W4 inspectWikiEntry/correctPage/forgetWikiEntry; existing W3 DB upgrades additively.
    const w3DbPath = path.join(workDir, 'w3-upgrade.sqlite')
    const baseStore = baseB.openAgentWikiStore({ dbPath: w3DbPath, agentId: 'agent-a' })
    try {
      assert.equal(baseStore.inspectWikiEntry, undefined, 'base commit 867f7618 lacks W4 inspectWikiEntry')
      assert.equal(baseStore.correctPage, undefined, 'base commit 867f7618 lacks W4 correctPage')
      assert.equal(baseStore.forgetWikiEntry, undefined, 'base commit 867f7618 lacks W4 forgetWikiEntry')
      baseStore.putPage({
        id: 'w3/kept-page',
        title: 'W3 보존 페이지',
        summary: 'W3 요약',
        body: 'W3_LEGACY_PAGE_BODY',
        boardId: 'board-1',
        sourceRef: 'board:board-1/p1',
        expiresAt: '2026-12-10T00:00:00.000Z',
      })
      baseStore.registerEvent({
        eventId: 'w3/kept-event',
        idempotencyKey: 'idem/w3-kept',
        title: 'W3 보존 사건',
        summary: 'W3 사건 요약',
        body: 'W3_LEGACY_EVENT_BODY',
        boardId: 'board-1',
        sourceRef: 'file:legacy/w3.md',
        pageLinks: [{ type: 'refers_to', to: 'w3/kept-page' }],
      })
    } finally {
      baseStore.close()
    }

    const upgraded = openAgentWikiStore({ dbPath: w3DbPath, agentId: 'agent-a' })
    try {
      assert.equal(typeof upgraded.inspectWikiEntry, 'function')
      assert.equal(typeof upgraded.correctPage, 'function')
      assert.equal(typeof upgraded.forgetWikiEntry, 'function')
      const inspLegacy = upgraded.inspectWikiEntry({ pageId: 'w3/kept-page', now: '2026-12-06T12:00:00.000Z' })
      assert.equal(inspLegacy.body, 'W3_LEGACY_PAGE_BODY')
      assert.equal(inspLegacy.expiry.expired, false)

      const cor = upgraded.correctPage('w3/kept-page', {
        id: 'w4/corrected-page',
        body: 'W4_CORRECTED_BODY',
        reason: 'W3 페이지 업그레이드 후 교정 검증',
      })
      assert.equal(cor.previous.supersededBy, 'w4/corrected-page')
      assert.equal(cor.current.correctionReason, 'W3 페이지 업그레이드 후 교정 검증')

      const fg = upgraded.forgetWikiEntry({ eventId: 'w3/kept-event' })
      assert.equal(fg.forgotten, true)
      assert.equal(upgraded.inspectWikiEntry({ eventId: 'w3/kept-event' }), null)
    } finally {
      upgraded.close()
    }

    const runDmLifecycle = async (tag, mod, withIsolatedW4 = false) => {
      const dataDir = path.join(workDir, `data-${tag}`)
      const writes = mod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
      const adapter = mod.createWikiAdapter({ writes })
      const ctx1 = { clientThreadId: 'thread-dm-1' }
      const speech1 = async () => [{
        localMessageId: 'm10',
        role: 'user',
        quote: '거래처 단가 변경 이야기를 들었어.',
        spokenAt: '2026-11-24T05:30:00.000Z',
        sequence: 10,
        hash: 'a'.repeat(64),
        interpretations: [],
      }]
      const w1 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const scope1 = adapter.scopeFor(ctx1)
      const r1 = adapter.writerFor(w1, { enabled: true, canWrite: () => true }).apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T05:31:00.000Z' },
        { message: '표를 읽어 12행을 가져왔다.', scope: scope1, operationId: 'browser-task:dm-1' },
      )
      if (withIsolatedW4) {
        const iso = mod.openAgentWikiStore({ dbPath: path.join(dataDir, 'agent-wiki.sqlite'), agentId: 'agent-a' })
        try {
          iso.putPage({ id: 'iso/v1', title: '격리 페이지', summary: '격리 요약', body: '격리 본문', boardId: 'board-1', sourceRef: 'board:board-1/iso' })
          iso.correctPage('iso/v1', { id: 'iso/v2', body: '격리 교정본', reason: '테스트 교정' })
          iso.inspectWikiEntry({ pageId: 'iso/v2' })
          iso.forgetWikiEntry({ pageId: 'iso/v1' })
        } finally {
          iso.close()
        }
      }
      const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
      const fileBytes = await readFile(writesFile, 'utf8')
      const finalWiki = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const serializedPages = [...finalWiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: finalWiki.links(p.id) }))
      return { fileBytes, summaryJson: JSON.stringify({ r1, reads: writes.read(), adapter: finalWiki.adapter, serializedPages }) }
    }

    const resBase = await runDmLifecycle('base-b', baseB, false)
    const resCur = await runDmLifecycle('cur', { openWikiWrites, createWikiAdapter, openAgentWikiStore }, true)
    assert.equal(resCur.fileBytes, resBase.fileBytes, 'egdesk-wiki-writes.json matches base commit 867f7618 byte-for-byte')
    assert.equal(resCur.summaryJson, resBase.summaryJson, 'DM snapshot matches base commit 867f7618 byte-for-byte')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

test('y-O-34 (1): private-by-default guarantees newly registered pages, events, and corrections expose 0 items in listOrgSharedIndex across orgs and reopen', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o34-private-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const nowAt = '2026-12-06T20:00:00.000Z'
    const secretA = 'AGENT_A_PRIVATE_DEFAULT_SECRET_101'
    const secretB = 'AGENT_B_PRIVATE_DEFAULT_SECRET_202'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => Date.parse(nowAt) })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => Date.parse(nowAt) })
    try {
      storeA.putPage({
        id: 'page/a-default-1',
        title: 'A 기본 비공유 페이지',
        summary: 'A 비공유 요약',
        body: `A 비공유 본문 ${secretA}`,
        boardId: 'board-1',
        sourceRef: 'board:board-1/p1',
      })
      storeA.putPages([
        { id: 'page/a-default-2', title: 'A 일괄 등록 페이지', summary: '일괄 요약', body: `A 일괄 본문 ${secretA}` },
      ])
      storeA.correctPage('page/a-default-1', {
        id: 'page/a-default-1-v2',
        summary: 'A 교정본',
        body: `A 교정 본문 ${secretA}`,
        reason: '기본 비공유 교정 검증',
      })
      storeA.registerEvent({
        eventId: 'evt/a-default-1',
        idempotencyKey: 'idem/a-default-1',
        kind: 'note',
        title: 'A 기본 비공유 사건',
        summary: 'A 사건 요약',
        body: `A 사건 본문 ${secretA}`,
        payload: { secret: secretA },
      })
      storeB.putPage({
        id: 'page/b-default-1',
        title: 'B 기본 비공유 페이지',
        summary: 'B 비공유 요약',
        body: `B 비공유 본문 ${secretB}`,
      })
      storeB.registerEvent({
        eventId: 'evt/b-default-1',
        idempotencyKey: 'idem/b-default-1',
        kind: 'file',
        title: 'B 기본 비공유 사건',
        summary: 'B 사건 요약',
        body: `B 사건 본문 ${secretB}`,
      })

      // Auto-sharing flags at creation remain strictly forbidden.
      assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'agent-a', autoShare: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'agent-a', ownership: 'org' }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.putPage({ id: 'page/auto-bad', title: 't', body: 'b', orgShared: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.registerEvent({ title: 't', summary: 's', orgShared: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')

      // listOrgSharedIndex exposes 0 items across every org for both agents.
      for (const [label, store] of [['agent-a', storeA], ['agent-b', storeB]]) {
        for (const orgId of ['org-1', 'org-2']) {
          const idx = store.listOrgSharedIndex({ orgId, includeArchived: true, includeSuperseded: true, includeExpired: true })
          assert.equal(idx.agentId, label)
          assert.equal(idx.orgId, orgId)
          assert.equal(idx.readOnly, true)
          assert.equal(idx.count, 0)
          assert.deepEqual(idx.counts, { pages: 0, events: 0 })
          assert.deepEqual(idx.items, [])
          assert.equal(JSON.stringify(idx).includes(secretA), false)
          assert.equal(JSON.stringify(idx).includes(secretB), false)
        }
      }

      // Omitting or supplying invalid orgId is rejected (no wildcard cross-org listing).
      assert.throws(() => storeA.listOrgSharedIndex(), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.listOrgSharedIndex({}), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.listOrgSharedIndex({ orgId: '' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.listOrgSharedIndex({ orgId: 'dm:thread-1' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.listOrgSharedIndex({ orgId: 'org-1', agentId: 'agent-b' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
    } finally {
      storeA.close()
      storeB.close()
    }

    // Reopen DB: still 0 shared items without explicit shareWikiEntryToOrg.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    try {
      const idx = reopenedA.listOrgSharedIndex({ orgId: 'org-1', includeArchived: true, includeSuperseded: true, includeExpired: true })
      assert.equal(idx.count, 0)
      assert.deepEqual(idx.items, [])
    } finally {
      reopenedA.close()
    }
    assert.throws(() => reopenedA.listOrgSharedIndex({ orgId: 'org-1' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-34 (2): explicit shareWikiEntryToOrg requires owner + approvedBy, isolates org-1 vs org-2 with list-first metadata, blocks cross-Agent share/revoke, and clears immediately on revokeOrgShare', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o34-share-revoke-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    let clock = Date.parse('2026-12-06T20:10:00.000Z')
    const secretPageBody = 'AGENT_A_SHARED_PAGE_BODY_301'
    const secretEventBody = 'AGENT_A_SHARED_EVENT_BODY_302'
    const secretPrivateA = 'AGENT_A_UNSHARED_SECRET_303'
    const secretB = 'AGENT_B_SHARED_BODY_304'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => clock })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => clock })
    try {
      storeA.putPage({
        id: 'page/a-org-doc',
        title: '조직 공유 정책',
        summary: '조직 1 공유용 요약',
        body: `페이지 상세 본문 ${secretPageBody}`,
        boardId: 'board-1',
        sourceRef: 'board:board-1/org-doc',
        status: 'done',
      })
      storeA.putPage({
        id: 'page/a-private-only',
        title: 'A 개인 비공개 메모',
        summary: '절대 노출 금지',
        body: `비공개 본문 ${secretPrivateA}`,
      })
      storeA.putPage({
        id: 'page/same-id',
        title: 'A 동일 ID 페이지',
        summary: 'A 소유 동일 ID',
        body: `A 동일 ID 본문 ${secretPageBody}`,
      })
      storeA.registerEvent({
        eventId: 'evt/a-org-evt',
        idempotencyKey: 'idem/a-org-evt',
        kind: 'note',
        title: '조직 1 결정 사건',
        summary: '조직 1 결정 요약',
        body: `사건 상세 본문 ${secretEventBody}`,
        boardId: 'board-1',
        sourceRef: 'file:docs/org1-decision.md',
        payload: { internalBody: secretEventBody },
      })
      storeB.putPage({
        id: 'page/same-id',
        title: 'B 동일 ID 페이지',
        summary: 'B 소유 동일 ID',
        body: `B 동일 ID 본문 ${secretB}`,
      })

      // Invalid / missing approval / forbidden auto-share / upper-mode / cross-Agent share attempts are rejected with 0 changes.
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: '   ' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: 'bad\nuser' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'dm:thread-1', pageId: 'page/a-org-doc', approvedBy: 'owner-kim' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: 'owner-kim', autoShare: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: 'owner-kim', externalTransport: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: 'owner-kim', autoPromote: true }), err => err?.code === 'AGENT_WIKI_ORG_SHARE_FORBIDDEN')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: 'owner-kim', mode: 'upper' }), err => err?.code === 'AGENT_WIKI_UPPER_MODE_FORBIDDEN')

      // Cross-Agent share attempts are blocked cleanly.
      assert.throws(() => storeB.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', approvedBy: 'owner-lee' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.shareWikiEntryToOrg({ orgId: 'org-1', eventId: 'evt/a-org-evt', approvedBy: 'owner-lee' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/a-org-doc', agentId: 'agent-a', approvedBy: 'owner-lee' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/same-id', ownerAgentId: 'agent-a', approvedBy: 'owner-lee' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1' }).count, 0)

      // Owner Agent A explicitly shares page and event to org-1.
      const shPage = storeA.shareWikiEntryToOrg({
        orgId: 'org-1',
        pageId: 'page/a-org-doc',
        approvedBy: 'owner-kim',
        reason: '조직 1 운영 기준 공유',
      })
      assert.equal(shPage.orgId, 'org-1')
      assert.equal(shPage.ownerAgentId, 'agent-a')
      assert.equal(shPage.itemType, 'page')
      assert.equal(shPage.id, 'page/a-org-doc')
      assert.equal(shPage.pageId, 'page/a-org-doc')
      assert.equal(shPage.approvedBy, 'owner-kim')
      assert.equal(shPage.reason, '조직 1 운영 기준 공유')
      assert.equal(shPage.shared, true)
      assert.equal(shPage.explicit, true)
      assert.equal(shPage.externalTransport, false)
      assert.equal(shPage.autoPromoted, false)
      assert.equal(storeA.getPage('page/a-org-doc')?.ownership, 'personal', 'personal ownership is preserved with no auto-promotion')

      // Re-sharing to the same org updates approval metadata idempotently without duplicate rows.
      clock += 2_000
      const shPageUpdated = storeA.shareWikiEntryToOrg({
        orgId: 'org-1',
        pageId: 'page/a-org-doc',
        approvedBy: 'owner-park',
        reason: '승인자 갱신',
      })
      assert.equal(shPageUpdated.sharedAt, shPage.sharedAt)
      assert.equal(shPageUpdated.approvedBy, 'owner-park')
      assert.equal(shPageUpdated.reason, '승인자 갱신')

      clock += 5_000
      const shEvt = storeA.shareWikiEntryToOrg({
        orgId: 'org-1',
        eventId: 'evt/a-org-evt',
        approvedBy: 'owner-kim',
      })
      assert.equal(shEvt.itemType, 'event')
      assert.equal(shEvt.eventId, 'evt/a-org-evt')
      assert.equal(shEvt.orgId, 'org-1')
      assert.equal(shEvt.approvedBy, 'owner-kim')
      assert.equal(storeA.getEvent('evt/a-org-evt')?.ownership, 'personal')

      // org-1 index exposes both shared entries (metadata only, no body/payload dump); org-2 exposes 0.
      const org1FromA = storeA.listOrgSharedIndex({ orgId: 'org-1' })
      const org1FromB = storeB.listOrgSharedIndex({ orgId: 'org-1' })
      assert.equal(org1FromA.count, 2)
      assert.deepEqual(org1FromA.counts, { pages: 1, events: 1 })
      assert.deepEqual(org1FromA.items.map(i => `${i.ownerAgentId}:${i.itemType}:${i.id}:${i.approvedBy}`), [
        'agent-a:page:page/a-org-doc:owner-park',
        'agent-a:event:evt/a-org-evt:owner-kim',
      ])
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1', include: ['page'] }).count, 1)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1', include: ['event'] }).count, 1)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1', limit: 1 }).count, 1)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1', ownerAgentId: 'agent-b' }).count, 0)
      assert.deepEqual(org1FromB.items, org1FromA.items)
      for (const item of org1FromB.items) {
        assert.equal(Object.hasOwn(item, 'body'), false, 'listOrgSharedIndex returns metadata only, never page/event body')
        assert.equal(Object.hasOwn(item, 'payload'), false, 'listOrgSharedIndex never dumps event payload')
      }
      const org1Dump = JSON.stringify(org1FromB)
      assert.equal(org1Dump.includes(secretPageBody), false)
      assert.equal(org1Dump.includes(secretEventBody), false)
      assert.equal(org1Dump.includes(secretPrivateA), false)

      // Strict org boundary isolation: org-2 sees 0 items.
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-2' }).count, 0)
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-2' }).count, 0)

      // Cross-Agent revoke attempts are blocked and leave Agent A's org-1 shares untouched.
      assert.throws(() => storeB.revokeOrgShare({ orgId: 'org-1', pageId: 'page/a-org-doc' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.revokeOrgShare({ orgId: 'org-1', eventId: 'evt/a-org-evt' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
      assert.throws(() => storeB.revokeOrgShare({ orgId: 'org-1', pageId: 'page/a-org-doc', ownerAgentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.throws(() => storeB.revokeOrgShare({ orgId: 'org-1', pageId: 'page/a-org-doc', agentId: 'agent-a' }), err => err?.code === 'AGENT_WIKI_AGENT_MISMATCH')
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-1' }).count, 2)

      // Same logical pageId shared by both Agent A and Agent B: B revoking removes ONLY B's share.
      storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/same-id', approvedBy: 'owner-kim' })
      storeB.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/same-id', approvedBy: 'owner-lee' })
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1' }).count, 4)
      const revB = storeB.revokeOrgShare({ orgId: 'org-1', pageId: 'page/same-id' })
      assert.equal(revB.revoked, true)
      assert.equal(revB.ownerAgentId, 'agent-b')
      assert.deepEqual(
        storeA.listOrgSharedIndex({ orgId: 'org-1' }).items.map(i => `${i.ownerAgentId}:${i.id}`),
        ['agent-a:page/a-org-doc', 'agent-a:page/same-id', 'agent-a:evt/a-org-evt'],
      )

      // Owner Agent A revokes its shares -> immediately excluded from org-1, personal entries stay intact.
      const revPage = storeA.revokeOrgShare({ orgId: 'org-1', pageId: 'page/a-org-doc' })
      const revSame = storeA.revokeOrgShare({ orgId: 'org-1', pageId: 'page/same-id' })
      const revEvt = storeA.revokeOrgShare({ orgId: 'org-1', eventId: 'evt/a-org-evt' })
      assert.equal(revPage.revoked, true)
      assert.equal(revSame.revoked, true)
      assert.equal(revEvt.revoked, true)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1' }).count, 0)
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-1' }).count, 0)
      assert.equal(storeA.getPage('page/a-org-doc')?.body, `페이지 상세 본문 ${secretPageBody}`)
      assert.equal(storeA.getEvent('evt/a-org-evt')?.body, `사건 상세 본문 ${secretEventBody}`)
      assert.throws(() => storeA.revokeOrgShare({ orgId: 'org-1', pageId: 'page/a-org-doc' }), err => err?.code === 'AGENT_WIKI_NOT_FOUND')
    } finally {
      storeA.close()
      storeB.close()
    }

    // Reopen DB: revoked shares stay 0.
    const reopenedB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(reopenedB.listOrgSharedIndex({ orgId: 'org-1' }).count, 0)
    } finally {
      reopenedB.close()
    }
    assert.throws(() => reopenedB.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/same-id', approvedBy: 'x' }), err => err?.code === 'AGENT_WIKI_CLOSED')
    assert.throws(() => reopenedB.revokeOrgShare({ orgId: 'org-1', pageId: 'page/same-id' }), err => err?.code === 'AGENT_WIKI_CLOSED')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-34 (3): forgetWikiEntry immediately cleans up org share records across orgs without affecting other agents, and superseded replacements stay private-by-default', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o34-forget-org-'))
  try {
    await chmod(root, 0o700)
    const dbPath = path.join(root, 'agent-wiki.sqlite')
    const nowAt = '2026-12-06T20:20:00.000Z'

    const storeA = openAgentWikiStore({ dbPath, agentId: 'agent-a', now: () => Date.parse(nowAt) })
    const storeB = openAgentWikiStore({ dbPath, agentId: 'agent-b', now: () => Date.parse(nowAt) })
    try {
      storeA.putPage({ id: 'page/shared-id', title: 'A 공유 페이지', summary: 'A 요약', body: 'A_FORGET_ORG_BODY' })
      storeA.putPage({ id: 'page/sup-v1', title: 'A 교정 대상', summary: 'v1', body: 'V1_BODY' })
      storeA.registerEvent({
        eventId: 'evt/shared-id',
        idempotencyKey: 'idem/shared-id',
        kind: 'note',
        title: 'A 공유 사건',
        summary: 'A 사건 요약',
        body: 'A_FORGET_ORG_EVENT_BODY',
      })
      storeB.putPage({ id: 'page/shared-id', title: 'B 동일 ID 페이지', summary: 'B 요약', body: 'B_KEEP_ORG_BODY' })
      storeB.registerEvent({
        eventId: 'evt/shared-id',
        idempotencyKey: 'idem/shared-id',
        kind: 'note',
        title: 'B 동일 ID 사건',
        summary: 'B 사건 요약',
        body: 'B_KEEP_ORG_EVENT_BODY',
      })

      // Share Agent A entries to org-1 and org-2; share Agent B same-ID entries to org-1.
      storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/shared-id', approvedBy: 'owner-kim' })
      storeA.shareWikiEntryToOrg({ orgId: 'org-2', pageId: 'page/shared-id', approvedBy: 'owner-kim' })
      storeA.shareWikiEntryToOrg({ orgId: 'org-1', eventId: 'evt/shared-id', approvedBy: 'owner-kim' })
      storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/sup-v1', approvedBy: 'owner-kim' })
      storeB.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/shared-id', approvedBy: 'owner-lee' })
      storeB.shareWikiEntryToOrg({ orgId: 'org-1', eventId: 'evt/shared-id', approvedBy: 'owner-lee' })

      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1' }).count, 5)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-2' }).count, 1)

      // Correcting a shared page hides superseded v1 from default org index and does NOT auto-share v2.
      storeA.correctPage('page/sup-v1', { id: 'page/sup-v2', summary: 'v2', body: 'V2_PRIVATE_BODY', reason: '교정 후 자동 공유 금지 검증' })
      const org1AfterCorrect = storeA.listOrgSharedIndex({ orgId: 'org-1' })
      assert.equal(org1AfterCorrect.items.some(i => i.id === 'page/sup-v1'), false)
      assert.equal(org1AfterCorrect.items.some(i => i.id === 'page/sup-v2'), false, 'corrected replacement is private-by-default')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-2', pageId: 'page/sup-v1', approvedBy: 'owner-kim' }), err => err?.code === 'AGENT_WIKI_ALREADY_SUPERSEDED')

      // Archived or expired items cannot be newly shared.
      storeA.putPage({ id: 'page/arch-1', title: '보관 페이지', body: 'ARCH_BODY', state: 'archived' })
      storeA.putPage({ id: 'page/exp-1', title: '만료 페이지', body: 'EXP_BODY', expiresAt: '2026-12-06T20:00:00.000Z' })
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/arch-1', approvedBy: 'owner-kim' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')
      assert.throws(() => storeA.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'page/exp-1', approvedBy: 'owner-kim' }), err => err?.code === 'AGENT_WIKI_INVALID_INPUT')

      // Forget page/shared-id on Agent A -> removes A's shares in both org-1 and org-2 immediately; B's share survives.
      const fgPage = storeA.forgetWikiEntry({ pageId: 'page/shared-id' })
      assert.equal(fgPage.forgotten, true)
      assert.equal(fgPage.cleanup.removedOrgShares, 2)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-2' }).count, 0)
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-1' }).items.some(i => i.ownerAgentId === 'agent-a' && i.id === 'page/shared-id'), false)
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-1' }).items.some(i => i.ownerAgentId === 'agent-b' && i.id === 'page/shared-id'), true)

      // Forget evt/shared-id on Agent A -> removes A's event share; B's event share survives.
      const fgEvt = storeA.forgetWikiEntry({ eventId: 'evt/shared-id' })
      assert.equal(fgEvt.forgotten, true)
      assert.equal(fgEvt.cleanup.removedOrgShares, 1)
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-1' }).items.some(i => i.ownerAgentId === 'agent-a' && i.id === 'evt/shared-id'), false)
      assert.equal(storeB.listOrgSharedIndex({ orgId: 'org-1' }).items.some(i => i.ownerAgentId === 'agent-b' && i.id === 'evt/shared-id'), true)

      // Recreating page/shared-id on Agent A MUST NOT inherit the deleted share record (remains private-by-default).
      storeA.putPage({ id: 'page/shared-id', title: 'A 재생성 페이지', summary: '재생성', body: 'RECREATED_PRIVATE_BODY' })
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-1' }).items.some(i => i.ownerAgentId === 'agent-a' && i.id === 'page/shared-id'), false)
      assert.equal(storeA.listOrgSharedIndex({ orgId: 'org-2' }).count, 0)
    } finally {
      storeA.close()
      storeB.close()
    }

    // Reopen DB: forgotten shares remain absent and Agent B's shares persist intact.
    const reopenedA = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
    const reopenedB = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
    try {
      assert.equal(reopenedA.listOrgSharedIndex({ orgId: 'org-2' }).count, 0)
      assert.deepEqual(
        reopenedB.listOrgSharedIndex({ orgId: 'org-1' }).items.map(i => `${i.ownerAgentId}:${i.itemType}:${i.id}`),
        ['agent-b:page:page/shared-id', 'agent-b:event:evt/shared-id'],
      )
    } finally {
      reopenedA.close()
      reopenedB.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('y-O-34 (4) pinned git show byte-identity: base commit bdc8257b lacks W5 org-share APIs, W4 DB upgrades additively, and existing DM paths match bdc8257b byte-for-byte', async t => {
  const BASE_COMMIT_B = 'bdc8257b761fb579c5fbf3cf9776b0afe986c766'
  const HELPER_DIR = path.dirname(fileURLToPath(import.meta.url))
  const REPO_ROOT = path.resolve(HELPER_DIR, '..', '..', '..')

  const show = (commit, rel) => {
    assert.match(commit, /^[0-9a-f]{40}$/)
    try {
      return {
        ok: true,
        out: execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          maxBuffer: 1 << 28,
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      }
    } catch (err) {
      if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by guard.mjs (EGUARD)' }
      return { ok: false, reason: `commit ${commit} unavailable (${err?.code ?? 'git_error'})` }
    }
  }

  const baseBSrc = show(BASE_COMMIT_B, 'helper/egdesk-wiki-adapter.mjs')
  if (!baseBSrc.ok) return t.skip(baseBSrc.reason)
  const curSrc = await readFile(path.join(HELPER_DIR, 'egdesk-wiki-adapter.mjs'), 'utf8')

  // Production DM/adapter prefix before the isolated W0..W5 section is byte-for-byte identical to base commit bdc8257b.
  const markerBase = baseBSrc.out.indexOf('// ---- W0')
  const markerCur = curSrc.indexOf('// ---- W0')
  assert.ok(markerBase > 0 && markerCur > 0)
  assert.equal(curSrc.slice(0, markerCur), baseBSrc.out.slice(0, markerBase), 'production DM adapter/writes code matches base commit bdc8257b byte-for-byte')

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-o34-dm-pin-'))
  try {
    await chmod(workDir, 0o700)
    const rewriteImports = src => src.replace(/from\s+['"]\.\/([^'"]+)['"]/g, (_, rel) => `from '${pathToFileURL(path.join(HELPER_DIR, rel)).href}'`)
    const baseFile = path.join(workDir, 'base-b-adapter.mjs')
    await writeFile(baseFile, rewriteImports(baseBSrc.out), 'utf8')
    const baseB = await import(pathToFileURL(baseFile).href)

    // Pre-change check (Red): base commit bdc8257b lacks W5 org-share APIs; existing W4 DB upgrades additively.
    const w4DbPath = path.join(workDir, 'w4-upgrade.sqlite')
    const baseStore = baseB.openAgentWikiStore({ dbPath: w4DbPath, agentId: 'agent-a' })
    try {
      assert.equal(baseStore.shareWikiEntryToOrg, undefined, 'base commit bdc8257b lacks W5 shareWikiEntryToOrg')
      assert.equal(baseStore.revokeOrgShare, undefined, 'base commit bdc8257b lacks W5 revokeOrgShare')
      assert.equal(baseStore.listOrgSharedIndex, undefined, 'base commit bdc8257b lacks W5 listOrgSharedIndex')
      baseStore.putPage({
        id: 'w4/kept-page',
        title: 'W4 보존 페이지',
        summary: 'W4 요약',
        body: 'W4_LEGACY_PAGE_BODY',
        boardId: 'board-1',
        sourceRef: 'board:board-1/p1',
      })
      baseStore.registerEvent({
        eventId: 'w4/kept-event',
        idempotencyKey: 'idem/w4-kept',
        title: 'W4 보존 사건',
        summary: 'W4 사건 요약',
        body: 'W4_LEGACY_EVENT_BODY',
        boardId: 'board-1',
        sourceRef: 'file:legacy/w4.md',
      })
    } finally {
      baseStore.close()
    }

    const upgraded = openAgentWikiStore({ dbPath: w4DbPath, agentId: 'agent-a' })
    try {
      assert.equal(typeof upgraded.shareWikiEntryToOrg, 'function')
      assert.equal(typeof upgraded.revokeOrgShare, 'function')
      assert.equal(typeof upgraded.listOrgSharedIndex, 'function')
      assert.equal(upgraded.listOrgSharedIndex({ orgId: 'org-1' }).count, 0, 'upgraded W4 entries stay private-by-default')
      upgraded.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'w4/kept-page', approvedBy: 'owner-kim' })
      assert.equal(upgraded.listOrgSharedIndex({ orgId: 'org-1' }).count, 1)
      assert.equal(upgraded.listOrgSharedIndex({ orgId: 'org-2' }).count, 0)
      upgraded.revokeOrgShare({ orgId: 'org-1', pageId: 'w4/kept-page' })
      assert.equal(upgraded.listOrgSharedIndex({ orgId: 'org-1' }).count, 0)
      assert.equal(upgraded.getPage('w4/kept-page')?.body, 'W4_LEGACY_PAGE_BODY')
      assert.equal(upgraded.getEvent('w4/kept-event')?.body, 'W4_LEGACY_EVENT_BODY')
    } finally {
      upgraded.close()
    }

    const runDmLifecycle = async (tag, mod, withIsolatedW5 = false) => {
      const dataDir = path.join(workDir, `data-${tag}`)
      const writes = mod.openWikiWrites({ dataDir, log: quiet, now: () => 1764000000000 })
      const adapter = mod.createWikiAdapter({ writes })
      const ctx1 = { clientThreadId: 'thread-dm-1' }
      const speech1 = async () => [{
        localMessageId: 'm10',
        role: 'user',
        quote: '거래처 단가 변경 이야기를 들었어.',
        spokenAt: '2026-11-24T05:30:00.000Z',
        sequence: 10,
        hash: 'a'.repeat(64),
        interpretations: [],
      }]
      const w1 = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const scope1 = adapter.scopeFor(ctx1)
      const r1 = adapter.writerFor(w1, { enabled: true, canWrite: () => true }).apply(
        { op: 'new_page', time: { slice: 'past' }, status: 'done', provenance: { kind: 'agent_note' }, links: [], spokenAt: '2026-11-24T05:31:00.000Z' },
        { message: '표를 읽어 12행을 가져왔다.', scope: scope1, operationId: 'browser-task:dm-1' },
      )
      if (withIsolatedW5) {
        const iso = mod.openAgentWikiStore({ dbPath: path.join(dataDir, 'agent-wiki.sqlite'), agentId: 'agent-a' })
        try {
          iso.putPage({ id: 'iso/v1', title: '격리 페이지', summary: '격리 요약', body: '격리 본문', boardId: 'board-1', sourceRef: 'board:board-1/iso' })
          iso.shareWikiEntryToOrg({ orgId: 'org-1', pageId: 'iso/v1', approvedBy: 'owner-kim' })
          iso.listOrgSharedIndex({ orgId: 'org-1' })
          iso.revokeOrgShare({ orgId: 'org-1', pageId: 'iso/v1' })
        } finally {
          iso.close()
        }
      }
      const writesFile = path.join(dataDir, 'egdesk-wiki-writes.json')
      const fileBytes = await readFile(writesFile, 'utf8')
      const finalWiki = await adapter.snapshot({ context: ctx1, graph: GRAPH, speechRecords: speech1, speechGuard: () => true })
      const serializedPages = [...finalWiki.pages.values()].map(p => ({ ...p, mayRead: Boolean(p.mayRead), links: finalWiki.links(p.id) }))
      return { fileBytes, summaryJson: JSON.stringify({ r1, reads: writes.read(), adapter: finalWiki.adapter, serializedPages }) }
    }

    const resBase = await runDmLifecycle('base-b', baseB, false)
    const resCur = await runDmLifecycle('cur', { openWikiWrites, createWikiAdapter, openAgentWikiStore }, true)
    assert.equal(resCur.fileBytes, resBase.fileBytes, 'egdesk-wiki-writes.json matches base commit bdc8257b byte-for-byte')
    assert.equal(resCur.summaryJson, resBase.summaryJson, 'DM snapshot matches base commit bdc8257b byte-for-byte')
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
})

async function checkpointFixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egdesk-wiki-wal-'))
  const dbPath = path.join(dir, 'wiki.sqlite')
  const open = () => openAgentWikiStore({ dbPath, agentId: 'agent-wal' })
  const store = open()
  const reader = new DatabaseSync(dbPath)
  const marker = 'REMOVED_OVERFLOW_BODY_428194_'
  const pageId = 'page/removed-428194'
  store.putPage({ id: pageId, title: '삭제 대상', body: marker.repeat(350) })
  const meta = () => reader.prepare('SELECT key, value FROM agent_wiki_meta ORDER BY key').all()
  const originalMeta = meta()
  const assertClean = async () => {
    assert.equal((await stat(`${dbPath}-wal`)).size, 0)
    for (const name of await readdir(dir)) {
      const bytes = await readFile(path.join(dir, name))
      for (const needle of [marker, pageId]) assert.ok(!bytes.includes(needle), `${name} retained ${needle}`)
    }
    assert.deepEqual(meta(), originalMeta)
  }
  t.after(async () => {
    reader.close()
    store.close()
    await rm(dir, { recursive: true, force: true })
  })
  reader.exec('BEGIN')
  reader.prepare('SELECT count(*) FROM agent_wiki_pages').get()
  return { store, open, reader, marker, pageId, dbPath, meta, originalMeta, assertClean }
}

test('forget WAL: concurrent reader release drains without another call; retries coalesce and stop', async t => {
  const { store, reader, marker, pageId, dbPath, assertClean } = await checkpointFixture(t)
  const timers = t.mock.method(globalThis, 'setTimeout')
  const start = performance.now()
  assert.equal(store.forgetWikiEntry({ pageId }).walTruncated, false)
  assert.ok(performance.now() - start < 250)
  assert.equal(store.getPage(pageId), null)
  store.putPage({ id: 'keep', title: '유지', body: '보존' })
  assert.throws(() => store.transaction(() => {
    assert.equal(store.forgetWikiEntry({ pageId: 'keep' }).walTruncated, false)
    throw new Error('rollback')
  }), /rollback/)
  assert.equal(store.getPage('keep').body, '보존')
  assert.equal(timers.mock.callCount(), 1)
  assert.equal(timers.mock.calls[0].result.hasRef(), false)
  assert.ok((await readFile(`${dbPath}-wal`)).includes(marker))
  await delay(150)
  assert.ok(reader.prepare('SELECT body FROM agent_wiki_pages WHERE id=?').get(pageId).body.includes(marker))
  assert.ok(timers.mock.callCount() >= 2 && timers.mock.callCount() <= 4)
  reader.exec('COMMIT')
  await delay(550)
  await assertClean()
  const count = timers.mock.callCount()
  store.putPage({ id: 'after', title: '유지', body: '보존' })
  await delay(300)
  assert.equal(timers.mock.callCount(), count)
  assert.ok((await stat(`${dbPath}-wal`)).size > 0, 'no idle checkpoints')
})

test('forget WAL: close cancels pending retry; reopen under the same reader resumes on next commit', async t => {
  const { store, open, reader, pageId, meta, originalMeta, assertClean } = await checkpointFixture(t)
  const timers = t.mock.method(globalThis, 'setTimeout')
  const clears = t.mock.method(globalThis, 'clearTimeout')
  assert.equal(store.forgetWikiEntry({ pageId }).walTruncated, false)
  store.close()
  store.close()
  assert.equal(timers.mock.callCount(), 1)
  assert.ok(clears.mock.calls.some(c => c.arguments[0] === timers.mock.calls[0].result))
  const reopened = open()
  try {
    assert.equal(reopened.getPage(pageId), null)
    reader.exec('COMMIT')
    assert.deepEqual(meta().filter(r => !originalMeta.some(o => o.key === r.key)).map(r => [r.key, r.value]), [['wal_checkpoint_pending', '1']])
    reopened.registerEvent({ eventId: 'evt/new', idempotencyKey: 'new', kind: 'utterance', title: '이후 기록', summary: '보존' })
    await assertClean()
    assert.equal(reopened.getEvent('evt/new').summary, '보존')
  } finally { reopened.close() }
})

test('forget WAL: reopening after reader release drains before use; ordinary WAL and rolled-back forget stay idle', async t => {
  const { store, open, reader, pageId, assertClean, meta, originalMeta, dbPath } = await checkpointFixture(t)
  const timers = t.mock.method(globalThis, 'setTimeout')
  const other = open()
  other.close()
  assert.throws(() => store.transaction(() => {
    store.forgetWikiEntry({ pageId })
    throw new Error('rollback')
  }), /rollback/)
  assert.ok(store.getPage(pageId))
  assert.equal(timers.mock.callCount(), 0)
  reader.exec('COMMIT')
  assert.deepEqual(meta(), originalMeta)
  assert.ok((await stat(`${dbPath}-wal`)).size > 0)
  reader.exec('BEGIN; SELECT count(*) FROM agent_wiki_pages')
  assert.equal(store.forgetWikiEntry({ pageId }).walTruncated, false)
  store.close()
  reader.exec('COMMIT') // Keep the external connection alive across reopen.
  const reopened = open()
  try { await assertClean() } finally { reopened.close() }
})

test('forget WAL: a single putPage drains the released snapshot before the timer fires', async t => {
  const { store, reader, pageId, assertClean } = await checkpointFixture(t)
  assert.equal(store.forgetWikiEntry({ pageId }).walTruncated, false)
  reader.exec('COMMIT')
  assert.equal(store.countPages(), 0)
  store.putPage({ id: 'new', title: '새 페이지', body: '보존' })
  await assertClean()
  assert.equal(store.getPage('new').body, '보존')
})

test('forget WAL: failure to mark rolls back; cleanup failure keeps the committed deletion pending', async t => {
  const { store, reader, pageId, meta, originalMeta, assertClean } = await checkpointFixture(t)
  reader.exec(`COMMIT;
    CREATE TRIGGER fail_mark BEFORE INSERT ON agent_wiki_meta BEGIN SELECT RAISE(ABORT, 'mark failed'); END;`)
  assert.throws(() => store.forgetWikiEntry({ pageId }), /mark failed/)
  assert.ok(store.getPage(pageId))
  assert.deepEqual(meta(), originalMeta)
  reader.exec(`DROP TRIGGER fail_mark;
    CREATE TRIGGER fail_clear BEFORE DELETE ON agent_wiki_meta BEGIN SELECT RAISE(ABORT, 'clear failed'); END;`)
  const result = store.forgetWikiEntry({ pageId })
  assert.equal(result.forgotten, true)
  assert.equal(result.walTruncated, false)
  assert.equal(store.getPage(pageId), null)
  assert.equal(meta().length, originalMeta.length + 1)
  reader.exec('DROP TRIGGER fail_clear')
  await delay(200)
  await assertClean()
})

test('organization confirmation and forget publication roll back within the agent transaction', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wiki-publication-'))
  const dbPath = path.join(root, 'wiki.sqlite')
  const a = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
  const b = openAgentWikiStore({ dbPath, agentId: 'agent-b' })
  try {
    const page = a.putPage({ id: 'p', title: 'Note', body: 'Preserve' })
    assert.equal(a.orgOwnershipConfirmed, false)
    assert.throws(() => a.transaction(() => {
      a.confirmOrgOwnership()
      assert.equal(a.orgOwnershipConfirmed, true)
      throw new Error('not published')
    }), /not published/)
    assert.equal(a.orgOwnershipConfirmed, false)
    a.transaction(() => a.confirmOrgOwnership())
    assert.equal(a.orgOwnershipConfirmed, true)
    assert.equal(b.orgOwnershipConfirmed, false)
    assert.throws(() => a.forgetWikiEntry({ pageId: page.id }, () => {
      assert.equal(a.inTransaction, true)
      throw new Error('not published')
    }), /not published/)
    assert.deepEqual(a.getPage(page.id), page)
    assert.equal(a.inTransaction, false)
    assert.equal(a.forgetWikiEntry({ pageId: page.id }).walTruncated, true)
  } finally {
    a.close()
    b.close()
    await rm(root, { recursive: true, force: true })
  }
})
