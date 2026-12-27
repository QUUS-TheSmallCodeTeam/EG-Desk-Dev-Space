import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs'
import { candidatesFromOntologyGraph } from './egdesk-context-setup.mjs'
import { collectDecisionCandidates } from './egdesk-decision-candidates.mjs'
import { conflictReadView, CONFLICT_READ_FORMER_NOTE, CONFLICT_READ_NOTE } from './egdesk-membrain-conflict-read.mjs'

// Round o, lane CONFLICTREAD (flag EGDESK_MEMBRAIN_CONFLICT, default off). Made-up graph, no model.
const thing = { id: 'srv', label: 'Server', type: 'thing', layer: 'virtual', summary: 'the server', body: 'A server.' }
const fact = (id, value, extra = {}) => ({ id, label: id, type: 'fact', layer: 'virtual', summary: value, body: `# ${id}\n\n${value}`, about: 'srv', value, ...extra })
const row = (changeId, nodeId, at, provenance) => ({ changeId, at, kind: 'fact_note', provenance, added: [{ collection: 'nodes', key: nodeId, record: {} }] })
const AUTO = { auto: true }
function graph({ nodes = [], edges = [], log = [] } = {}) {
  return { nodes: [thing, ...nodes], edges, snapshots: [], occurrences: [], referenceEdges: [], membrainLog: log }
}
const edge = (source, target, relation) => ({ id: `${source}:${relation}:${target}`, source, target, relation, kind: relation })
const ids = list => list.map(item => item.id)
const text = c => c.loadText?.() ?? ''

test('superseded fact is left out, the replacing one stays', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2', supersededAt: 't2' }), fact('f2', 'memory 64GB')],
    edges: [edge('f2', 'f1', 'supersedes')], log: [row('c1', 'f1', '2026-01-01T00:00:00Z', AUTO), row('c2', 'f2', '2026-02-01T00:00:00Z', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.ok(!ids(on).includes('ontology:f1')); assert.ok(ids(on).includes('ontology:f2'))
  assert.ok(!on.some(c => text(c).includes('32GB')))
})

// The ontology store marks the graph while EGDESK_MEMBRAIN_CORRECTED_VALUES is on.
const marked = parts => ({ ...graph(parts), correctedValues: { on: true } })
test('the current value says what it was before: the replaced value is only there as "전에는", with its dates, never as an item of its own', () => {
  const g = marked({ nodes: [fact('f1', '설치비는 52만 원이야', { supersededBy: 'f2', supersededAt: '2026-12-24T06:00:00Z' }), fact('f2', '설치비는 48만 원이야')],
    edges: [edge('f2', 'f1', 'supersedes')], log: [row('c1', 'f1', '2026-12-18T01:00:00Z', AUTO), row('c2', 'f2', '2026-12-24T06:00:00Z', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.ok(!ids(on).includes('ontology:f1'))
  const now = on.find(c => c.id === 'ontology:f2')
  assert.ok(text(now).startsWith('# f2\n\n설치비는 48만 원이야\n\n'), 'the current value comes first, unchanged')
  assert.ok(text(now).includes(CONFLICT_READ_FORMER_NOTE))
  assert.ok(text(now).endsWith('전에는: 설치비는 52만 원이야 (recorded 2026-12-18T01:00:00Z, replaced 2026-12-24T06:00:00Z)'))
  assert.equal(now.summary, '설치비는 48만 원이야 | 전에는: 설치비는 52만 원이야')
  assert.ok(!JSON.stringify(candidatesFromOntologyGraph({ ...g, correctedValues: undefined }, { conflictRead: true }).map(c => [c, text(c)])).includes('52만'), 'without the mark the old value is only left out')
  for (const c of on.filter(c => c !== now)) assert.ok(!`${c.title}${c.summary ?? ''}${text(c)}`.includes('52만'), `${c.id} does not carry the old value`)
})

test('a value corrected more than once tells the latest earlier values, newest first, three at most; the same words are not told as earlier', () => {
  const chain = ['60', '58', '55', '52', '48', '48'].map((n, i, all) => fact(`f${i}`, `설치비는 ${n}만 원`, i < all.length - 1 ? { supersededBy: `f${i + 1}`, supersededAt: `t${i + 1}` } : {}))
  const g = marked({ nodes: chain, log: chain.map((n, i) => row(`c${i}`, n.id, `t${i}`, AUTO)) })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.deepEqual(ids(on).filter(id => id !== 'ontology:srv'), ['ontology:f5'])
  assert.deepEqual([...text(on.at(-1)).matchAll(/^전에는: (.*?) \(/gm)].map(m => m[1]), ['설치비는 52만 원', '설치비는 55만 원', '설치비는 58만 원'])
  assert.equal(on.at(-1).summary, '설치비는 48만 원 | 전에는: 설치비는 52만 원')
  // a fact that holds no page text still says its current value first
  const bare = marked({ nodes: [fact('f1', '설치비는 52만 원', { supersededBy: 'f2' }), { ...fact('f2', '설치비는 48만 원'), body: undefined }], log: [row('c1', 'f1', 't1', AUTO)] })
  assert.ok(text(candidatesFromOntologyGraph(bare, { conflictRead: true }).find(c => c.id === 'ontology:f2')).startsWith('설치비는 48만 원\n\n'))
  // a broken chain that points at itself does not hang and tells nothing
  const loop = marked({ nodes: [fact('a', 'x', { supersededBy: 'b' }), fact('b', 'y', { supersededBy: 'a' })], log: [row('c1', 'a', 't', AUTO), row('c2', 'b', 't', AUTO)] })
  assert.equal(conflictReadView(loop).former.size, 0)
})

test('taking the correction back brings the old value back as the value, with no "전에는"; a forgotten value is not told', () => {
  const back = marked({ nodes: [fact('f1', '설치비는 52만 원이야')], log: [row('c1', 'f1', 't1', AUTO), { ...row('c2', 'f2', 't2', AUTO), revertedAt: 't3' }] })
  const on = candidatesFromOntologyGraph(back, { conflictRead: true }).find(c => c.id === 'ontology:f1')
  assert.equal(text(on), '# f1\n\n설치비는 52만 원이야'); assert.equal(on.summary, '설치비는 52만 원이야')
  const forgotten = marked({ nodes: [fact('f1', '비밀 값', { supersededBy: 'f2', prohibited: true }), fact('f2', '새 값')], log: [row('c1', 'f1', 't1', AUTO), row('c2', 'f2', 't2', AUTO)] })
  assert.ok(!JSON.stringify(candidatesFromOntologyGraph(forgotten, { conflictRead: true }).map(c => [c, text(c)])).includes('비밀 값'))
})

test('scoped replace hides only the superseded fact while an unrelated sibling fact on the same thing stays visible', () => {
  const g = graph({
    nodes: [
      fact('mb1', 'backup Sunday 03:00', { supersededBy: 'mb3', supersededAt: 't3' }),
      fact('mb2', 'owner platform infra team'),
      fact('mb3', 'backup daily 04:00'),
    ],
    edges: [edge('mb3', 'mb1', 'supersedes')],
    log: [row('c1', 'mb1', 't1', AUTO), row('c2', 'mb2', 't2', AUTO), row('c3', 'mb3', 't3', AUTO)],
  })
  const view = conflictReadView(g)
  assert.equal(view.hidden.has('mb1'), true)
  assert.equal(view.hidden.has('mb2'), false)
  assert.equal(view.hidden.has('mb3'), false)
  assert.equal(view.notes.size, 0)
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.equal(ids(on).includes('ontology:mb1'), false)
  assert.equal(ids(on).includes('ontology:mb2'), true)
  assert.equal(ids(on).includes('ontology:mb3'), true)
})

test('person-confirmed fact is never hidden, even when it carries supersededBy', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2' }), fact('f2', 'memory 64GB')],
    log: [row('c1', 'f1', '2026-01-01T00:00:00Z', { confirmationId: 'x' }), row('c2', 'f2', '2026-02-01T00:00:00Z', AUTO)] })
  assert.ok(ids(candidatesFromOntologyGraph(g, { conflictRead: true })).includes('ontology:f1'))
  const noLog = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2' }), fact('f2', 'x')] })
  assert.equal(ids(candidatesFromOntologyGraph(noLog, { conflictRead: true })).includes('ontology:f1'), false, 'after the 200-row log rolls over, a replaced fact stays hidden')
  const protectedNoLog = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2', humanDecision: true }), fact('f2', 'x')] })
  assert.ok(ids(candidatesFromOntologyGraph(protectedNoLog, { conflictRead: true })).includes('ontology:f1'), 'person-protected fact stays visible without its log row')
})

test('contradicting facts are given together with as-of time and source, marked for the engine', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB'), fact('f2', 'memory 64GB')], edges: [edge('f2', 'f1', 'contradicts')],
    log: [row('c1', 'f1', '2026-01-01T00:00:00Z', { confirmationId: 'x' }), row('c2', 'f2', '2026-02-01T00:00:00Z', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  const one = on.find(c => c.id === 'ontology:f1'), two = on.find(c => c.id === 'ontology:f2')
  for (const c of [one, two]) {
    const t = text(c)
    assert.ok(t.includes(CONFLICT_READ_NOTE)); assert.match(t, /32GB/); assert.match(t, /64GB/)
    assert.match(t, /2026-01-01T00:00:00Z/); assert.match(t, /2026-02-01T00:00:00Z/)
    assert.match(t, /confirmed by the person/); assert.match(t, /recorded automatically/)
    assert.match(c.summary, /Disagreement/)
  }
  assert.ok(!on.find(c => c.id === 'ontology:srv').summary.includes('Disagreement'), 'other nodes untouched')
})

test('a contradiction whose other side is superseded later is no disagreement any more', () => {
  const g = graph({ nodes: [fact('f1', 'a'), fact('f2', 'b', { supersededBy: 'f3' }), fact('f3', 'c')], edges: [edge('f2', 'f1', 'contradicts')],
    log: [row('c1', 'f1', 't1', AUTO), row('c2', 'f2', 't2', AUTO), row('c3', 'f3', 't3', AUTO)] })
  const on = candidatesFromOntologyGraph(g, { conflictRead: true })
  assert.ok(!text(on.find(c => c.id === 'ontology:f1')).includes(CONFLICT_READ_NOTE))
  assert.equal(conflictReadView(g).notes.size, 0)
})

test('flag off: the candidates are identical (superseded and contradicting facts as before)', () => {
  const g = graph({ nodes: [fact('f1', 'memory 32GB', { supersededBy: 'f2' }), fact('f2', 'memory 64GB'), fact('f3', 'x'), fact('f4', 'y')],
    edges: [edge('f2', 'f1', 'supersedes'), edge('f4', 'f3', 'contradicts')], log: [row('c1', 'f1', 't', AUTO)] })
  const strip = list => JSON.stringify(list.map(c => ({ ...c, text: c.loadText?.() ?? null, loadText: undefined })))
  const off = candidatesFromOntologyGraph(g), explicit = candidatesFromOntologyGraph(g, { conflictRead: false })
  assert.equal(strip(off), strip(explicit)); assert.ok(ids(off).includes('ontology:f1'))
  assert.ok(!off.some(c => text(c).includes(CONFLICT_READ_NOTE) || `${c.summary}${text(c)}`.includes('전에는')))
  // a graph with no such mark: the same candidates with the flag on
  const plain = graph({ nodes: [fact('f1', 'a')], log: [row('c1', 'f1', 't', AUTO)] })
  assert.equal(strip(candidatesFromOntologyGraph(plain, { conflictRead: true })), strip(candidatesFromOntologyGraph(plain)))
})

test('collectDecisionCandidates passes the option only when asked; the bridge reads the same flag', async () => {
  const g = graph({ nodes: [fact('f1', 'old', { supersededBy: 'f2' }), fact('f2', 'new')], log: [row('c1', 'f1', 't', AUTO)] })
  const store = { readGraph: async () => g }
  const off = await collectDecisionCandidates({ ontologyStore: store })
  const on = await collectDecisionCandidates({ ontologyStore: store, ontologyConflictRead: true })
  assert.ok(off.candidates.some(c => c.id === 'ontology:f1')); assert.ok(!on.candidates.some(c => c.id === 'ontology:f1'))
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /ontologyConflictRead: process\.env\.EGDESK_MEMBRAIN_CONFLICT === 'on'/)
})

// Lines the r1223 defect fixes added to egdesk-context-setup.mjs, exactly as written; any other line still fails below.
const R1223_FIX_LINES = new Set([
  "// The first time field that holds a usable time; an empty or malformed one does not hide the next.",
  "  // Names on disk may hold decomposed Hangul (NFD); typed text is composed. They are the same name.",
  "  const haystack = String(message || '').normalize('NFC').toLowerCase()",
  "    const needle = String(term || '').normalize('NFC').trim().toLowerCase()",
  "// The first max UTF-16 units, one fewer when the cut would split a surrogate pair.",
  "function cutText(text, max) {",
  "  const cut = text.slice(0, max)",
  "  return cut.length < text.length && /[\\ud800-\\udbff]$/.test(cut) && /^[\\udc00-\\udfff]/.test(text.slice(cut.length, cut.length + 1)) ? cut.slice(0, -1) : cut",
  "  // With no text of its own the title is all the item says; without it the engine would get a bare id.",
  "  text = String(text || '').trim() || candidate.title",
  "  if (text.length > itemChars) { text = `${cutText(text, itemChars).trimEnd()}\\n[…truncated]`; source = `${source}-truncated` }",
  "    let { text, source } = loaded",
  "      // Only the text is cut, and the row says so. With no room for any text nothing was attached.",
  "      const room = maxChars - (block.length - text.length)",
  "      text = room > 0 ? cutText(text, room) : ''",
  "      if (!text) break",
  "      if (!source.endsWith('-truncated')) source = `${source}-truncated`",
  "      block = `${itemHeader(row.candidate)}\\n${text}`",
  "      input: `Message:\\n${cutText(String(message || ''), 4000)}\\n\\nAnswer:\\n${cutText(String(answerText || ''), 12000)}`,",
  // memory step 3 (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, default off): the lines it added to the setup, word for word
  "import { topicShift } from './egdesk-context-topic-shift.mjs'",
  "import { ontologyWhenToRead, whenFieldsOf, whenLines } from './egdesk-context-when-to-read.mjs'",
  "    ...whenFieldsOf(raw), // shown in the list only with topicTwoPass",
  "function catalogLine(candidate, index, prefix = '#', when = '') {",
  "  return `${prefix}${index} | ${candidate.kind} | time=${candidate.timeSlice}${candidate.status ? `/${candidate.status}` : ''} | ${candidate.title}${when}${candidate.summary ? ` | ${candidate.summary}` : ''}`",
  "  const whens = topicTwoPass ? whenLines(list) : null",
  "  const catalog = list.map((candidate, index) => catalogLine(candidate, index, '#', whens?.get(candidate))).join('\\n')",
  "  const batchCurrent = !discardJudgments && topicQuestions.length > 0 && privateBatchCurrent()",
  "  const topicRoute = cold || (batchCurrent ? liveTopic.plan.resolve(result.answers) : null)",
  "  // topicTwoPass: a batch that is still authorized but names no topic is not a withdrawn one, so only the topic is left out. The result keeps the guards of a private batch.",
  "  const topicUnresolved = Boolean(topicTwoPass && batchCurrent && !topicRoute)",
  "  if (topicQuestions.length && !topicRoute && !topicUnresolved) { result = emptyJudgments; discardJudgments = true }",
  "  const { rule: topicRule, held, rows: wanted } = topicTwoPass && !discardJudgments",
  "    ? await topicShift(topicTwoPass, { route: topicRoute, rows: eligible, keyOf: item => contextDeliveryKey(item, { itemChars }) }) : { rule: '', held: 0, rows: eligible }",
  "  const chosen = wanted.slice(0, Math.max(1, maxItems))",
  "  const localRow = row => independentFile(row) || locallyForced(row)",
  "  // An item left out because the engine holds it goes back in here: this packet carries no word about the topic, so the engine may have been told to set that copy aside.",
  "  const fileItems = held ? await assemble(eligible.filter(localRow).slice(0, Math.max(1, maxItems)), { maxChars, itemChars }) : items.filter(localRow)",
  "      ...(topicUnresolved ? { topicUnresolved: true } : {}), ...(held ? { pruned: { held } } : {}), // a count only, never ids",
  "  // What a second choice starts from (egdesk-context-two-pass.mjs); process-local like the map above, and absent without the switch.",
  "  if (topicTwoPass) Object.defineProperty(ready, 'firstPass', { value: { rows: scored.slice(0, list.length), result, questions: questions.map(question => question.name).join(), rules: rulesFor(ruleSet),",
  "    previousReply: previousReplyInput(previousReply), authorizeDispatch: topicQuestions.length ? recipient => privateBatchCurrent() && liveTopic.authorizeDispatch(recipient) : null } })",
  "  const whenOf = whenToRead === true ? ontologyWhenToRead(graph) : () => ({}) // switch EGDESK_CONTEXT_TOPIC_TWO_PASS (default off)",
  "      ...(partsText ? { loadText: () => partsText } : {}), ...whenOf(snapshot) })",
  "      ...(body ? { loadText: () => body } : {}), ...whenOf(node) })",
  // memory step 4 (switch EGDESK_WIKI_AGENT_READ, default off): the line it added to collectDecisionCandidates, word for word
  "  const remembered = agentMemory ? await take('agentMemory', agentMemory) : []",
])
test('off identity against the base commit: only flag lines were added to the candidate collector and to the setup mapper', t => {
  const dir = new URL('.', import.meta.url)
  const show = file => { try { return execGitSyncCached(['show', `bd306cdd:apps/firefox-ui-demo/helper/${file}`], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null } }
  const files = ['egdesk-decision-candidates.mjs', 'egdesk-context-setup.mjs']
  const bases = files.map(show)
  if (bases.some(b => b === null)) return t.skip('base commit not in this checkout')
  files.forEach((file, i) => {
    const added = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8').split('\n').filter(l => !bases[i].split('\n').includes(l))
    assert.ok(added.every(l => R1223_FIX_LINES.has(l) || /onflict|CONFLICT|orrection|orrected|CORRECTION|disagreement|Disagreement|mbiguit|AMBIGUITY|quotedEvent|QuotedEvent|QUOTED_EVENT|EvidenceFingerprint|FINGERPRINT|ontologySnapshotParts = false|snapshotParts: true|candidatesFromOntologyGraph\(|const known|^\s*$|^ \* /.test(l)), `${file}: unexpected added lines: ${added.join(' || ')}`)
  })
})
