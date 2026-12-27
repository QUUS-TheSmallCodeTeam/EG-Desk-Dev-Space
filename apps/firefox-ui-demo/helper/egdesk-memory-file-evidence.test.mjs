import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readEvidenceFile, verifyFileEvidence } from './egdesk-memory-file-evidence.mjs'
import { isPersonConfirmedNode } from './egdesk-membrain-conflict-read.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { duplicateFacts, isRuleFact, mayPutAway } from './egdesk-memory-tidy.mjs'
import { compileDream } from './egdesk-membrain-dream-schema.mjs'
import { windowLogRevert } from './egdesk-ontology-window-log.mjs'
import { createAgentWikiHttpHandler, createAgentWikiRuntime } from './agent-wiki-runtime.mjs'

// Memory upkeep, part 2 (flag EGDESK_MEMORY_UPKEEP): what a file says is checked by the host against the saved file; what the person confirmed is never changed by itself.
const seedGraph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const clone = value => JSON.parse(JSON.stringify(value))
function conceptsOnly() {
  const g = clone(seedGraph)
  const docs = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !docs.has(n.id))
  const ids = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(e => ids.has(e.source) && ids.has(e.target) && (e.declaredBy == null || ids.has(e.declaredBy)))
  g.snapshots = []; g.occurrences = []; g.referenceEdges = []
  g.nodeCount = g.nodes.length; g.edgeCount = g.edges.length
  return g
}
function tempDir(t, name) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), name)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function fixture(t) {
  const dir = tempDir(t, 'egdesk-tidy-')
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') })
  store.importGraph(conceptsOnly())
  t.after(() => store.close())
  const about = store.readGraph().nodes.find(n => n.type !== 'fact' && n.snapshotId == null && n.scope == null && n.label).id
  let n = 0
  const note = (text, { provenance = {}, ...extra } = {}) => store.applyFactNote({ aboutConceptId: about, label: '메모', text, provenance: { confirmationId: `t-${++n}`, auto: true, turn: { conversationId: 'c1', runId: `r${n}`, answerId: `a${n}` }, ...provenance }, ...extra }).nodeId
  return { store, about, note, node: id => store.readGraph().nodes.find(item => item.id === id) }
}
function files(t) {
  const root = tempDir(t, 'egdesk-evidence-')
  const outside = tempDir(t, 'egdesk-outside-')
  mkdirSync(path.join(root, 'docs'))
  const text = '# 견적\n품목은 의자입니다.\n단가는 12,500원입니다.\n납기는 3일입니다.\n'
  writeFileSync(path.join(root, 'docs', '견적서.md'), text)
  writeFileSync(path.join(outside, 'secret.md'), '바깥 글\n')
  return { root, outside, text, rel: 'docs/견적서.md' }
}
const LATER = Date.now() + 3 * 86_400_000

test('file evidence: only words that are in the named lines pass, and the host counts the hash and the time itself', t => {
  const { root, rel, text } = files(t)
  const ok = verifyFileEvidence({ rootPath: root, relativePath: rel, startLine: 3, endLine: 3, quote: '단가는 12,500원입니다.' })
  assert.equal(ok.ok, true)
  assert.deepEqual({ relativePath: ok.relativePath, startLine: ok.startLine, endLine: ok.endLine, quote: ok.quote }, { relativePath: rel, startLine: 3, endLine: 3, quote: '단가는 12,500원입니다.' })
  assert.equal(ok.fileSha256, createHash('sha256').update(text).digest('hex'))
  assert.equal(ok.mtimeMs, statSync(path.join(root, rel)).mtimeMs)
  assert.equal(JSON.stringify(ok).includes(root), false, 'the absolute path is not part of the evidence')
  const reason = extra => verifyFileEvidence({ rootPath: root, relativePath: rel, startLine: 3, endLine: 3, quote: '단가는 12,500원입니다.', ...extra }).reason
  assert.equal(reason({ quote: '단가는 12,900원입니다.' }), 'unquoted_file_evidence')
  assert.equal(reason({ quote: '2,500원' }), 'unquoted_file_evidence', 'a number cut in its middle')
  assert.equal(reason({ startLine: 1, endLine: 2 }), 'unquoted_file_evidence', 'the right words in the wrong lines')
  assert.equal(reason({ quote: '' }), 'unquoted_file_evidence')
  for (const range of [{ startLine: 0 }, { startLine: 4, endLine: 3 }, { endLine: 99 }, { startLine: 1.5 }, { startLine: '3' }]) assert.equal(reason(range), 'bad_line_range', JSON.stringify(range))
  writeFileSync(path.join(root, 'long.md'), Array.from({ length: 400 }, (_, i) => `줄 ${i + 1}`).join('\n'))
  assert.equal(verifyFileEvidence({ rootPath: root, relativePath: 'long.md', startLine: 1, endLine: 201, quote: '줄 7' }).reason, 'bad_line_range')
})

test('file evidence: a way out of the folder, a link and an unreadable file are refused', t => {
  const { root, outside, rel } = files(t)
  const reason = (relativePath, extra = {}) => verifyFileEvidence({ rootPath: root, relativePath, startLine: 1, endLine: 1, quote: '바깥 글', ...extra }).reason
  for (const bad of ['../secret.md', 'docs/../../secret.md', '/etc/hosts', 'docs//견적서.md', './docs/견적서.md', 'docs\\견적서.md', 'docs/a\0.md', '', null]) assert.equal(reason(bad), 'invalid_file_path', String(bad))
  assert.equal(reason(rel, { rootPath: 'docs' }), 'invalid_file_path')
  assert.equal(reason(rel, { rootPath: null }), 'invalid_file_path')
  symlinkSync(path.join(outside, 'secret.md'), path.join(root, 'link.md'))
  symlinkSync(outside, path.join(root, 'linked'))
  assert.equal(reason('link.md'), 'invalid_file_path')
  assert.equal(reason('linked/secret.md'), 'invalid_file_path')
  assert.equal(reason('docs'), 'file_unreadable')
  assert.equal(reason('gone.md'), 'file_unreadable')
  writeFileSync(path.join(root, 'bin.dat'), Buffer.from([65, 0, 66]))
  writeFileSync(path.join(root, 'cp949.txt'), Buffer.from([0xb0, 0xa1, 0xb3, 0xaa]))
  assert.equal(reason('bin.dat'), 'file_unreadable')
  assert.equal(reason('cp949.txt'), 'file_unreadable', 'not guessed at')
  assert.equal(reason(rel, { maxBytes: 10 }), 'file_unreadable')
})

test('file evidence: the right to read is asked again at the time of reading, and a secret is never evidence', t => {
  const { root, rel } = files(t)
  const args = { rootPath: root, relativePath: rel, startLine: 3, endLine: 3, quote: '단가는 12,500원입니다.' }
  const asked = []
  assert.equal(verifyFileEvidence({ ...args, checkAcl: at => { asked.push(at.relativePath); return { allowed: true } } }).ok, true)
  assert.deepEqual(asked, [rel])
  assert.equal(verifyFileEvidence({ ...args, checkAcl: () => ({ allowed: false }) }).reason, 'file_acl_denied')
  assert.equal(verifyFileEvidence({ ...args, checkAcl: () => false }).reason, 'file_acl_denied')
  assert.equal(verifyFileEvidence({ ...args, checkAcl: () => { throw new Error('x') } }).reason, 'file_acl_denied')
  const key = `sk-proj-${'a1B2c3D4'.repeat(5)}`
  writeFileSync(path.join(root, 'env.txt'), `key ${key}\n`)
  assert.equal(verifyFileEvidence({ rootPath: root, relativePath: 'env.txt', startLine: 1, endLine: 1, quote: key }).reason, 'secret_in_evidence')
})

test('file evidence: gone is told apart from not reachable', t => {
  const { root } = files(t)
  assert.deepEqual(readEvidenceFile({ rootPath: root, relativePath: 'docs/none.md' }), { ok: false, reason: 'file_unreadable', missing: true })
  assert.deepEqual(readEvidenceFile({ rootPath: root, relativePath: 'nofolder/none.md' }), { ok: false, reason: 'file_unreadable', missing: true })
  assert.deepEqual(readEvidenceFile({ rootPath: path.join(root, 'unplugged'), relativePath: 'a.md' }), { ok: false, reason: 'root_unreachable' }, 'a folder that is not there says nothing about its files')
  assert.deepEqual(readEvidenceFile({ rootPath: root, relativePath: 'docs' }), { ok: false, reason: 'file_unreadable' })
})

test('protection: what the person confirmed, decided or wrote is told apart from an automatic record', t => {
  const fx = fixture(t)
  const auto = fx.note('저절로 적은 값')
  const confirmed = fx.note('확인한 값', { provenance: { auto: false } })
  const both = fx.note('저절로 적고 확인한 값', { provenance: { confirmedByPerson: true } })
  const said = fx.store.recordPersonFact({ subjectId: fx.about, factText: '사람이 적은 값' }).factId
  const guide = fx.note('답은 하루 안에 한다', { provenance: { judged: { kind: 'guide', thing: 'listed' } } })
  const graph = fx.store.readGraph()
  const by = id => isPersonConfirmedNode(graph, graph.nodes.find(n => n.id === id))
  assert.deepEqual([auto, confirmed, both, said].map(by), [false, true, true, true])
  for (const mark of [{ humanDecision: true }, { protectedByHuman: true }, { decisionOwner: ' Person ' }]) assert.equal(isPersonConfirmedNode({}, { id: 'x', ...mark }), true)
  for (const node of [null, {}, { id: 'x', decisionOwner: 'agent' }]) assert.equal(isPersonConfirmedNode(graph, node), false)
  const may = id => mayPutAway(graph, graph.nodes.find(n => n.id === id))
  assert.deepEqual([auto, confirmed, both, said, guide].map(may), [true, false, false, false, false])
  assert.equal(may(fx.about), false)
  assert.equal(isRuleFact(graph, graph.nodes.find(n => n.id === guide)), true)
  assert.equal(isRuleFact(graph, { id: 'x', type: 'working_rule' }), true)
  assert.equal(isRuleFact(graph, { id: 'x', type: 'person_state' }), true)
  const old = clone(graph); old.membrainLog = []
  assert.equal(mayPutAway(old, old.nodes.find(n => n.id === auto)), false, 'nobody can tell who wrote it any more')
})

test('duplicates: only the same words about the same thing in the same hands, never a young or a confirmed one', t => {
  const fx = fixture(t)
  const first = fx.note('정문은 여덟 시에 연다')
  const second = fx.note('정문은  여덟 시에 연다')
  const other = fx.note('정문은 아홉 시에 연다')
  const mine = fx.note('정문은 여덟 시에 연다', { scope: { agentProfileId: 'agent-a', agentLabel: 'A' } })
  const dated = fx.note('정문은 여덟 시에 연다', { expiresAt: '2030-01-01T00:00:00.000Z' })
  assert.deepEqual(duplicateFacts(fx.store.readGraph(), { nowMs: Date.now() }), [], 'a new record can still be taken back under its answer')
  assert.deepEqual(duplicateFacts(fx.store.readGraph(), { nowMs: LATER }), [{ id: second, keptBy: first }])
  for (const id of [other, mine, dated]) assert.ok(id)
  const upper = fx.note('코드는 AB 이다'), lower = fx.note('코드는 ab 이다')
  assert.ok(upper && lower)
  assert.equal(duplicateFacts(fx.store.readGraph(), { nowMs: LATER }).length, 1, 'capital letters are other words')
  const saidLast = fx.note('창고는 뒤에 있다'), kept = fx.store.applyFactNote({ aboutConceptId: fx.about, label: '메모', text: '창고는 뒤에 있다', provenance: { confirmationId: 'p-1' } }).nodeId
  assert.deepEqual(duplicateFacts(fx.store.readGraph(), { nowMs: LATER }).find(d => d.id === saidLast), { id: saidLast, keptBy: kept }, 'the confirmed one stays, though it is newer')
})

test('putting away: status and reason are written, words stay, and it can be taken back or brought back', t => {
  const fx = fixture(t)
  const first = fx.note('정문은 여덟 시에 연다'), second = fx.note('정문은 여덟 시에 연다'), confirmed = fx.note('확인한 값', { provenance: { auto: false } })
  const guide = fx.note('답은 하루 안에 한다', { provenance: { judged: { kind: 'guide', thing: 'listed' } } })
  const before = JSON.stringify(fx.store.readGraph().nodes), rows = fx.store.changeLog().length
  const refused = fx.store.shelveFacts({ items: [{ id: confirmed, reason: 'source_missing' }, { id: guide, reason: 'source_missing' }, { id: 'none', reason: 'duplicate' }] })
  assert.equal(refused.status, 'noop')
  assert.deepEqual(refused.skipped, [{ id: confirmed, reason: 'protected_by_person' }, { id: guide, reason: 'rule_requires_user_speech' }, { id: 'none', reason: 'unknown_fact' }])
  assert.equal(fx.store.changeLog().length, rows, 'nothing written')
  assert.throws(() => fx.store.shelveFacts({ items: [{ id: second, reason: 'because' }] }), e => e?.code === 'INVALID_ONTOLOGY_CHANGE')
  const done = fx.store.shelveFacts({ items: [{ id: second, reason: 'duplicate', keptBy: first }] })
  assert.deepEqual(done.shelvedIds, [second])
  assert.equal(fx.store.changeLog().at(-1).kind, 'memory_shelve')
  const node = fx.node(second)
  assert.deepEqual([node.status, node.shelvedReason, node.shelvedKeptBy, node.value], ['shelved', 'duplicate', first, '정문은 여덟 시에 연다'])
  assert.equal(fx.store.shelveFacts({ items: [{ id: second, reason: 'duplicate', keptBy: first }] }).status, 'noop')
  fx.store.revertChange(done.changeId)
  assert.equal(JSON.stringify(fx.store.readGraph().nodes), before)
  const again = fx.store.shelveFacts({ items: [{ id: second, reason: 'duplicate', keptBy: first }] })
  assert.deepEqual([again.shelvedIds, again.skipped], [[], [{ id: second, reason: 'taken_back' }]], 'what was taken back stays')
  assert.equal(fx.store.shelveFacts({ items: [{ id: first, reason: 'source_missing' }] }).shelvedIds.length, 1)
  assert.equal(fx.store.restoreFact({ factId: first }).status, 'restored')
  assert.equal(fx.node(first).status, null)
  assert.equal(fx.store.restoreFact({ factId: first }).status, 'noop')
  assert.deepEqual(fx.store.shelveFacts({ items: [{ id: first, reason: 'source_missing' }] }).skipped, [{ id: first, reason: 'taken_back' }], 'and so does what was brought back')
})

test('undo: a change the upkeep made in the background does not stand before the person\'s own newest one', t => {
  const fx = fixture(t)
  const a = fx.note('첫 값')
  const own = fx.store.recordPersonFact({ subjectId: fx.about, factText: '사람이 방금 적은 값' })
  const shelved = fx.store.shelveFacts({ items: [{ id: a, reason: 'source_missing' }] })
  assert.equal(windowLogRevert({ store: fx.store, changeId: own.changeId }).status, 'reverted')
  assert.equal(windowLogRevert({ store: fx.store, changeId: shelved.changeId }).status, 'reverted')
  assert.equal('status' in fx.node(a), false)
})

test('the Agent wiki: a page is put away and brought back with its words, and not for a page of the organization', t => {
  const rt = createAgentWikiRuntime({ dataDir: tempDir(t, 'egdesk-wiki-tidy-'), defaultAgentId: 'agent-a' })
  t.after(() => rt.close())
  rt.putPage({ agentId: 'agent-a', id: 'page/a', title: '견적', body: '단가', sourceRef: 'file://root-1/docs/a.md', expiresAt: '2020-01-01T00:00:00.000Z' })
  const epoch = rt.getStateEpoch().stateEpoch
  assert.deepEqual(rt.archivePage({ agentId: 'agent-a', pageId: 'none' }).status, 'noop')
  assert.equal(rt.getStateEpoch().stateEpoch, epoch)
  assert.equal(rt.archivePage({ agentId: 'agent-a', pageId: 'page/a' }).status, 'archived')
  assert.notEqual(rt.getStateEpoch().stateEpoch, epoch)
  assert.equal(rt.getStore('agent-a').getPage('page/a').state, 'archived')
  assert.equal(rt.restorePage({ agentId: 'agent-a', pageId: 'page/a', clearExpiry: true }).status, 'restored')
  const page = rt.getStore('agent-a').getPage('page/a')
  assert.deepEqual([page.state, page.body, page.expiresAt], ['active', '단가', null])
  assert.equal(rt.restorePage({ agentId: 'agent-a', pageId: 'page/a' }).status, 'noop')
  rt.putPage({ agentId: 'org-1', id: 'page/o', title: '회사', body: '규정', sourceRef: 'file://root-1/docs/a.md' })
  assert.equal(rt.archivePage({ agentId: 'org-1', pageId: 'page/o' }).status, 'refused')
  assert.equal(rt.getStore('org-1').getPage('page/o').state, 'active')
})

test('DREAM: with the upkeep on, a replacement stops at what the person marked; without it nothing changes', t => {
  const fx = fixture(t)
  const text = '회의는 금요일 오후 두 시입니다.'
  const turns = [{ id: 't1', text, answerId: 'a1' }]
  const write = (extra = {}, more = {}) => fx.store.applyDream({ op: { kind: 'schedule', subjectId: fx.about, label: '회의', time: '금요일 오후 두 시', evidence: [{ turnId: 't1', quote: text, mood: 'statement' }], ...extra },
    turns, freshIds: ['t1'], conversationId: 'c1', allowed: { nodes: fx.store.readGraph().nodes, snapshots: [], occurrences: [] }, ...more })
  const last = () => fx.store.readGraph().nodes.filter(n => n.type === 'schedule').at(-1).id
  assert.ok(write().changeId)
  const plain = last()
  const graph = fx.store.readGraph()
  const compile = (node, more) => { const g = clone(graph); Object.assign(g.nodes.find(n => n.id === plain), node); return compileDream({ graph: g, op: { kind: 'schedule', subjectId: fx.about, label: '회의', time: '금요일 오후 두 시', priorId: plain, evidence: [{ turnId: 't1', quote: text, mood: 'statement' }] },
    turns, freshIds: ['t1'], conversationId: 'c2', allowed: { nodes: g.nodes, snapshots: [], occurrences: [] }, at: new Date().toISOString(), ...more }) }
  assert.ok(compile({}, { protectPerson: true }).entry, 'an unmarked record can still be replaced')
  for (const mark of [{ humanDecision: true }, { protectedByHuman: true }, { decisionOwner: 'person' }]) {
    assert.ok(compile(mark).entry, 'the switch off: as before')
    assert.throws(() => compile(mark, { protectPerson: true }), /^Error: protected_by_person$|protected_by_person/)
  }
})

test('a fact read from a file keeps what the host verified, and nothing else is taken as such', t => {
  const fx = fixture(t)
  const { root, rel } = files(t)
  const { ok, ...seen } = verifyFileEvidence({ rootPath: root, relativePath: rel, startLine: 3, endLine: 3, quote: '단가는 12,500원입니다.' })
  assert.equal(ok, true)
  const node = fx.node(fx.note('단가는 12,500원', { fileEvidence: { rootId: 'root-1', ...seen } }))
  assert.equal(node.sourceRef, `file://root-1/${rel}`)
  assert.deepEqual(node.fileEvidence, { rootId: 'root-1', ...seen })
  assert.equal('fileEvidence' in fx.node(fx.note('근거 없는 값')), false)
  for (const bad of [{}, { rootId: 'root-1', ...seen, fileSha256: 'x' }, { rootId: 'root-1', ...seen, relativePath: '../a.md' }, { rootId: '/etc', ...seen }]) assert.throws(() => fx.note('나쁜 근거', { fileEvidence: bad }), e => e?.code === 'INVALID_ONTOLOGY_CHANGE')
})

test('undo: a value the upkeep replaced in the background does not stand before the person\'s own newest change either', t => {
  const fx = fixture(t)
  const auto = fx.note('단가는 900원')
  const mine = fx.store.recordPersonFact({ subjectId: fx.about, factText: '직접 적은 메모' })
  const upkeep = fx.store.applyFactNote({ aboutConceptId: fx.about, label: '메모', text: '단가는 1,000원', conflict: { mode: 'replace', priors: [{ id: auto, source: null }] }, provenance: { confirmationId: 'u-1', auto: true, source: 'memory-upkeep' } })
  const refused = windowLogRevert({ store: fx.store, changeId: fx.store.changeLog().find(row => row.kind === 'fact_note').changeId })
  assert.deepEqual([refused.status, refused.reason], ['refused', 'not_latest'], 'an older one of the person still waits for the newer one')
  assert.equal(windowLogRevert({ store: fx.store, changeId: mine.changeId }).status, 'reverted')
  assert.equal(windowLogRevert({ store: fx.store, changeId: upkeep.changeId }).status, 'reverted')
  assert.equal(fx.node(auto).supersededBy, undefined)
})

test('DREAM: with the upkeep on, a record the person confirmed is safe too, and one whose own row has left the change log', t => {
  const fx = fixture(t)
  const text = '회의는 금요일 오후 두 시입니다.', evidence = [{ turnId: 't1', quote: text, mood: 'statement' }], turns = [{ id: 't1', text, answerId: 'a1' }]
  const op = { kind: 'schedule', subjectId: fx.about, label: '회의', time: '금요일 오후 두 시', evidence }
  const { changeId } = fx.store.applyDream({ op, turns, freshIds: ['t1'], conversationId: 'c1', allowed: { nodes: fx.store.readGraph().nodes, snapshots: [], occurrences: [] } })
  const graph = fx.store.readGraph(), old = graph.nodes.filter(n => n.type === 'schedule').at(-1).id
  const compile = (change, protectPerson = true) => { const g = clone(graph); change(g.nodes.find(n => n.id === old), g.membrainLog.find(row => row.changeId === changeId), g)
    return compileDream({ graph: g, op: { ...op, priorId: old }, turns, freshIds: ['t1'], conversationId: 'c2', allowed: { nodes: g.nodes, snapshots: [], occurrences: [] }, at: new Date().toISOString(), protectPerson }) }
  const confirmed = (_node, row) => { row.kind = 'fact_note'; row.provenance = { confirmationId: 'c-1', source: 'membrain' } }
  const rolled = (node, _row, g) => { node.path = 'ontology/facts/f.md'; g.membrainLog = [] }
  for (const change of [confirmed, rolled]) {
    assert.throws(() => compile(change), /protected_by_person/)
    assert.ok(compile(change, false).entry, 'the switch off: as before')
  }
  assert.ok(compile((_node, row) => { row.kind = 'fact_note'; row.provenance = { confirmationId: 'c-1', source: 'membrain', auto: true } }).entry, 'an automatic one can still be replaced')
  assert.ok(compile((_node, _row, g) => { g.membrainLog = [] }).entry, 'and so can one the DREAM made, however old')
})

test('the Agent wiki: asking for a page of an Agent that has none makes no file', t => {
  const dataDir = tempDir(t, 'egdesk-wiki-ghost-')
  const rt = createAgentWikiRuntime({ dataDir })
  t.after(() => rt.close())
  const files = () => readdirSync(rt.rootDir, { recursive: true }).filter(name => String(name).includes('ghost'))
  assert.deepEqual(rt.restorePage({ agentId: 'ghost-1', pageId: 'p1' }), { status: 'noop' })
  assert.deepEqual(rt.archivePage({ agentId: 'ghost-1', pageId: 'p1' }), { status: 'noop' })
  assert.deepEqual(files(), [])
  assert.equal(rt.listOpenAgentIds().includes('ghost-1'), false)
  rt.putPage({ agentId: 'real-1', id: 'page/a', title: '쪽', body: '글' })
  assert.equal(rt.archivePage({ agentId: 'real-1', pageId: 'page/a' }).status, 'archived')
  rt.close()
  const again = createAgentWikiRuntime({ dataDir })
  t.after(() => again.close())
  assert.equal(again.restorePage({ agentId: 'real-1', pageId: 'page/a' }).status, 'restored', 'one that is only not open yet is opened')
})

test('the Agent wiki: with the upkeep off again, a page it put away is still found and brought back over the ordinary addresses', async t => {
  const dataDir = tempDir(t, 'egdesk-wiki-back-')
  const on = createAgentWikiRuntime({ dataDir })
  const page = { agentId: 'real-1', id: 'page/a', title: '행사 일정', body: '행사는 금요일이다' }
  on.putPage({ ...page, expiresAt: new Date(Date.now() + 1000).toISOString() })
  assert.deepEqual(on.expireOverdueOpenStores({ now: Date.now() + 5000 }).agents.map(row => row.archivedPageIds), [['page/a']])
  on.close()
  const off = createAgentWikiRuntime({ dataDir })
  t.after(() => off.close())
  const handle = createAgentWikiHttpHandler({ runtime: off, send: (res, status, body) => Object.assign(res, { status, body }), readBody: async req => req.body })
  const ask = async (method, address, body) => { const res = {}; await handle({ method, headers: {}, body }, res, new URL(address, 'http://127.0.0.1:1')); return res }
  const titles = async more => (await ask('GET', `/v1/agent-wiki/index?agentId=real-1${more}`)).body
  assert.equal(JSON.stringify(await titles('')).includes('행사 일정'), false, 'put away: not among what is current, whatever the switch says')
  assert.equal(JSON.stringify(await titles('&includeArchived=1')).includes('행사 일정'), true)
  assert.equal((await ask('POST', '/v1/agent-wiki/pages', page)).status, 201)
  assert.equal(JSON.stringify(await titles('')).includes('행사 일정'), true)
  assert.deepEqual(off.expireOverdue({ agentId: 'real-1', now: Date.now() + 86_400_000 }).archivedPageIds, [], 'and it does not go away again')
})
