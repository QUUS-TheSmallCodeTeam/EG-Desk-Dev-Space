import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { forgottenTalkOf, graphForAgent } from './egdesk-ontology-agent-scope.mjs'

// What of the talk in an Agent's other rooms must not be carried along: what was said before anything was last forgotten or undone, the runs that said a value corrected since,
// and everything asked while that value stood (spans: from when it was first said to just before it was corrected), whoever repeated it.
// Made-up sentences, a store in a temporary folder.
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'))
const THING = seed.nodes.find(node => node.type === 'concept_handle' && node.snapshotId == null && node.timeSlice == null).id
const A = 'a'.repeat(32), B = 'b'.repeat(32)
const OLD = '설치비는 52만 원이야', NOW = '설치비는 48만 원이야'
const NOTHING = { afterTs: 0, runIds: new Set(), spans: [] }
const nap = () => new Promise(resolve => setTimeout(resolve, 4))

function desk(t, { correctedValues = null } = {}) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-forgotten-talk-')))
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite'), ...(correctedValues ? { correctedValues } : {}) })
  store.importGraph(seed)
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const talk = [] // what was said in every room: { runId, ts, text }
  let n = 0
  return {
    store, talk,
    // said in a room, not kept in memory
    async say(text) { const runId = `run-${++n}`; talk.push({ runId, ts: Date.now(), text }); await nap(); return { conversationId: 'room', runId, answerId: '' } },
    // said in a room and kept in memory (agent: that Agent's own record)
    async keep(text, { agent = null, replaces = null } = {}) {
      const turn = await this.say(text)
      const done = store.applyFactNote({ aboutConceptId: THING, label: '설치비 · 사실', text, said: text, provenance: { confirmationId: `c-${turn.runId}`, source: 'membrain', turn },
        ...(agent ? { scope: { agentProfileId: agent, agentLabel: null } } : {}),
        ...(replaces ? { conflict: { mode: 'replace', priors: [{ id: replaces.nodeId, source: { changeId: replaces.changeId } }] } } : {}) })
      await nap()
      return { ...done, runId: turn.runId }
    },
    async forget(fact, { agent = null, turn = undefined } = {}) {
      const done = store.applyMemoryForbid({ factId: fact.nodeId, scope: agent ? { agentProfileId: agent } : null, provenance: { ...(turn ? { turn } : {}) } })
      await nap()
      return done
    },
    row: changeId => store.changeLog().find(item => item.changeId === changeId),
    of: agentId => forgottenTalkOf(store.readGraph(), agentId === undefined ? undefined : { agentId }),
    // as the runtime asks: with when each run was asked
    known(agentId) { return forgottenTalkOf(store.readGraph(), { agentId, spokenAt: ids => new Map(talk.filter(line => ids.has(line.runId)).map(line => [line.runId, { firstTs: line.ts, lastTs: line.ts }])) }) },
    when: text => talk.find(line => line.text === text).ts,
    // the words that would still go along to another room
    goes(agentId) { const gone = this.known(agentId); return talk.filter(line => line.ts > gone.afterTs && !gone.runIds.has(line.runId) && !gone.spans.some(span => line.ts >= span.fromTs && line.ts < span.toTs)).map(line => line.text) },
  }
}
const at = value => Date.parse(value)

for (const on of [false, true]) {
  const name = on ? '고친 값 기능을 켠 책상' : '고친 값 기능을 끈 책상'
  const open = t => desk(t, on ? { correctedValues: () => true } : {})

  test(`${name}: nothing forgotten, undone or corrected: all talk goes along`, async t => {
    const d = open(t)
    assert.deepEqual(d.of(), NOTHING)
    await d.keep(OLD); await d.say('도면은 금요일이야')
    assert.deepEqual(d.of(), NOTHING)
    assert.deepEqual(d.goes(), [OLD, '도면은 금요일이야'])
  })

  test(`${name}: forgotten in the same room, in another room or on the map: no word said before it goes along, later talk does`, async t => {
    for (const how of ['same room', 'other room', 'map']) {
      const d = open(t)
      const old = await d.keep(OLD)
      const turn = how === 'map' ? undefined : { ...await d.say('그 52만 원은 없던 일로'), ...(how === 'other room' ? { conversationId: 'other' } : {}) }
      const done = await d.forget(old, { turn })
      await d.say('도면은 금요일이야')
      const gone = d.of()
      assert.equal(gone.afterTs, at(d.row(done.changeId).at), how)
      assert.ok(gone.runIds instanceof Set && gone.runIds.has(old.runId), how)
      assert.deepEqual(d.goes(), ['도면은 금요일이야'], how)
    }
  })

  test(`${name}: a value corrected on the map and then forgotten: the old one and the forgotten one both stay behind`, async t => {
    const d = open(t)
    const old = await d.keep(OLD)
    const edited = d.store.editPersonFact({ factId: old.nodeId, newFactText: NOW }); await nap()
    await d.say('48만 원으로 견적 보내자')
    const done = await d.forget(edited)
    await d.say('도면은 금요일이야')
    assert.equal(d.row(edited.changeId).revertedAt, undefined, 'only the line of the forgetting has its time')
    assert.equal(d.of().afterTs, at(d.row(done.changeId).at))
    assert.deepEqual(d.goes(), ['도면은 금요일이야'])
  })

  test(`${name}: undone right after it was said: the time of the undoing counts, not when it was written`, async t => {
    const d = open(t)
    const old = await d.keep(OLD)
    await d.say('그러면 52만 원으로 견적 보내자')
    d.store.revertChange(old.changeId); await nap()
    await d.say('도면은 금요일이야')
    const row = d.row(old.changeId), gone = d.of()
    assert.ok(at(row.revertedAt) > at(row.at))
    assert.deepEqual(gone, { afterTs: at(row.revertedAt), runIds: new Set([old.runId]), spans: [] })
    assert.deepEqual(d.goes(), ['도면은 금요일이야'])
  })

  test(`${name}: corrected in another room or on the map: the run that said the old value is left out, and what repeated it until it was corrected; earlier talk, the correction and later talk go along`, async t => {
    for (const how of ['other room', 'map']) {
      const d = open(t)
      await d.say('도면은 금요일이야')
      const old = await d.keep(OLD)
      await d.say('그러면 52만 원으로 견적 보내자')
      const now = how === 'map' ? d.store.editPersonFact({ factId: old.nodeId, newFactText: NOW }) : await d.keep(NOW, { replaces: old })
      await nap(); await d.say('현장은 3층이야')
      const corrected = at(d.row(now.changeId).at)
      assert.deepEqual(d.known(), { afterTs: 0, runIds: new Set([old.runId]), spans: [{ fromTs: d.when(OLD), toTs: how === 'map' ? corrected : d.when(NOW) }] }, how)
      // nobody to ask when a run was asked: when the memory was written counts
      assert.deepEqual(d.of(), { afterTs: 0, runIds: new Set([old.runId]), spans: [{ fromTs: at(d.row(old.changeId).at), toTs: corrected }] }, how)
      assert.deepEqual(d.goes(), ['도면은 금요일이야', ...(how === 'map' ? [] : [NOW]), '현장은 3층이야'], how)
    }
  })

  test(`${name}: corrected twice, then put back: each old value has its own time, and one that stands again has none`, async t => {
    const d = open(t)
    const first = await d.keep('설치비는 50만 원이야'); await d.say('50만 원으로 보내자')
    const second = await d.keep(OLD, { replaces: first }); await d.say('52만 원으로 보내자')
    const third = await d.keep(NOW, { replaces: second })
    assert.deepEqual(d.known().spans, [{ fromTs: d.when('설치비는 50만 원이야'), toTs: d.when(OLD) }, { fromTs: d.when(OLD), toTs: d.when(NOW) }])
    assert.deepEqual(d.goes(), [NOW])
    d.store.revertChange(third.changeId); await nap(); await d.say('그럼 52만 원이네')
    const { afterTs, spans } = d.known()
    assert.equal(afterTs, at(d.row(third.changeId).revertedAt)); assert.deepEqual(spans, [], 'all of it is before the undoing already')
    assert.deepEqual(d.goes(), ['그럼 52만 원이네'])
  })

  test(`${name}: another Agent's own forgetting, undoing and correcting stay with that Agent; what was common counts for every Agent`, async t => {
    const d = open(t)
    const first = await d.keep('설치비는 50만 원이야', { agent: B }), second = await d.keep(OLD, { agent: B, replaces: first })
    assert.deepEqual(d.of(A), NOTHING); assert.deepEqual(d.known(A), NOTHING)
    assert.deepEqual(d.known(B), { afterTs: 0, runIds: new Set([first.runId]), spans: [{ fromTs: d.when('설치비는 50만 원이야'), toTs: d.when(OLD) }] })
    const undone = await d.keep('담당은 둘이야', { agent: B })
    d.store.revertChange(undone.changeId); await nap()
    assert.deepEqual(d.of(A), NOTHING)
    assert.deepEqual(d.of(B), { afterTs: at(d.row(undone.changeId).revertedAt), runIds: new Set([first.runId, undone.runId]), spans: [] })
    const forgot = d.row((await d.forget(second, { agent: B })).changeId)
    assert.deepEqual(d.of(A), NOTHING, 'the log line of the forgetting does not say whose it was: the line that wrote the value does')
    assert.equal(d.of(B).afterTs, at(forgot.at))
    // no Agent named: everything counts
    for (const agentId of [undefined, null, '', 7]) assert.deepEqual(d.of(agentId), d.of(B))
    assert.deepEqual(forgottenTalkOf(d.store.readGraph(), null), d.of(B))
    const common = await d.keep('현장은 3층이야')
    const later = d.row((await d.forget(common)).changeId)
    for (const agentId of [A, B, undefined]) {
      assert.equal(d.of(agentId).afterTs, at(later.at)); assert.ok(d.of(agentId).runIds.has(common.runId))
    }
    assert.deepEqual([...d.of(A).runIds], [common.runId])
  })
}

test('the log keeps 200 lines: a forgetting or an old value whose line is gone is counted up to the oldest line left', async t => {
  const d = desk(t)
  const forgotten = await d.keep(OLD), old = await d.keep('담당은 둘이야'), own = await d.keep('현장은 3층이야', { agent: B })
  await d.keep('담당은 셋이야', { replaces: old })
  await d.forget(forgotten)
  const forgetAt = d.of().afterTs
  await d.say('도면은 목요일이야')
  const fill = count => { for (let i = 0; i < count; i++) d.store.dreamAudit('empty', { conversationId: 'room', turnIds: [] }, 'no_change') }
  fill(200 - d.store.changeLog().length)
  assert.equal(d.of().afterTs, forgetAt, 'every line is still there')
  assert.ok(d.of().runIds.has(old.runId))
  fill(5)
  assert.equal(d.store.changeLog().some(row => row.kind === 'forbid'), false)
  const oldest = at(d.store.changeLog()[0].at)
  assert.ok(oldest > forgetAt)
  await d.say('도면은 금요일이야')
  for (const agentId of [undefined, A, B]) assert.deepEqual(d.of(agentId), { afterTs: oldest, runIds: new Set(), spans: [] }, 'whose it was is gone too: it counts for every Agent')
  assert.deepEqual(d.goes(), ['도면은 금요일이야'])

  // without the forgetting, the old value alone: its run is unknown now, and it was said before the oldest line
  const graph = d.store.readGraph(); graph.prohibitions = []
  assert.deepEqual(forgottenTalkOf(graph), { afterTs: oldest, runIds: new Set(), spans: [] })
  // an old value of another Agent whose line is gone stays with that Agent
  const mine = structuredClone(graph)
  for (const node of mine.nodes) if (node.id === old.nodeId) delete node.supersededBy
  mine.nodes.find(node => node.id === own.nodeId).supersededBy = 'fact-later'
  assert.deepEqual(forgottenTalkOf(mine, { agentId: A }), NOTHING)
  assert.deepEqual(forgottenTalkOf(mine, { agentId: B }), { afterTs: oldest, runIds: new Set(), spans: [] })
})

test('the line that wrote the old value is gone, the correction is still there: when it was first said is unknown, so everything up to just before the correction is left out', async t => {
  const d = desk(t)
  const old = await d.keep(OLD)
  for (let i = 0; i < 199; i++) d.store.dreamAudit('empty', { conversationId: 'room', turnIds: [] }, 'no_change')
  await nap(); await d.say('52만 원으로 보내자')
  await d.keep(NOW, { replaces: old })
  assert.equal(d.row(old.changeId), undefined)
  const { afterTs, spans } = d.known()
  assert.equal(afterTs, at(d.store.changeLog()[0].at)); assert.ok(afterTs < d.when('52만 원으로 보내자'))
  assert.deepEqual(spans, [{ fromTs: 0, toTs: d.when(NOW) }]); assert.deepEqual(d.goes(), [NOW])
})

test('when a value was first said or corrected cannot be told exactly: the earlier start and the later end count', () => {
  const T1 = '2026-12-20T01:00:00.000Z', T2 = '2026-12-20T02:00:00.000Z', T3 = '2026-12-20T03:00:00.000Z', EVER = 8.64e15
  const node = key => [{ collection: 'nodes', key }]
  const graph = ({ oldAt = T1, oldRuns = { turn: { runId: 'run-1' } }, newAt = T2, supersededAt = T2, newRuns = { turn: { runId: 'run-2' } }, more = [] } = {}) => ({
    nodes: [{ id: 'old', type: 'fact', supersededBy: 'new', ...(supersededAt ? { supersededAt } : {}) }, { id: 'new', type: 'fact' }],
    membrainLog: [{ kind: 'fact_note', at: oldAt, provenance: oldRuns, added: node('old') }, { kind: 'fact_note', at: newAt, provenance: newRuns, added: node('new'), changes: [{ collection: 'nodes', key: 'old', after: { supersededBy: 'new' } }] }, ...more],
  })
  const asked = times => ids => new Map(Object.entries(times).filter(([id]) => ids.has(id)).map(([id, [firstTs, lastTs = firstTs]]) => [id, { firstTs, lastTs }]))
  const spansOf = (shape, times) => forgottenTalkOf(graph(shape), { ...(times ? { spokenAt: asked(times) } : {}) }).spans
  assert.deepEqual(spansOf({}, { 'run-1': [at(T1) - 900], 'run-2': [at(T2) - 900] }), [{ fromTs: at(T1) - 900, toTs: at(T2) - 900 }])
  assert.deepEqual(spansOf({}, { 'run-2': [at(T2) - 900] }), [{ fromTs: 0, toTs: at(T2) - 900 }], 'the conversation it was said in is gone')
  assert.deepEqual(spansOf({}, { 'run-1': [at(T1) - 900] }), [{ fromTs: at(T1) - 900, toTs: at(T2) }], 'the conversation of the correction is gone')
  assert.deepEqual(spansOf({}, { 'run-1': [at(T1) - 900], 'run-2': [at(T1) - 5000, at(T2) - 100] }), [{ fromTs: at(T1) - 900, toTs: at(T2) - 100 }], 'corrected by words that went into a turn already working')
  assert.deepEqual(spansOf({}, { 'run-1': [at(T1) - 900], 'run-2': [at(T1) - 5000] }), [{ fromTs: at(T1) - 900, toTs: at(T2) }], 'a correction is never before what it corrects')
  assert.deepEqual(spansOf({ oldRuns: { turnIds: ['run-1', 'run-0'] } }, { 'run-0': [at(T1) - 5000], 'run-1': [at(T1) - 900], 'run-2': [at(T2) - 900] }), [{ fromTs: at(T1) - 5000, toTs: at(T2) - 900 }], 'written from several runs: the first of them')
  assert.deepEqual(spansOf({ oldRuns: { source: 'ontology-person-edit' }, newRuns: { source: 'ontology-person-edit' } }, {}), [{ fromTs: at(T1), toTs: at(T2) }], 'written on the memory map: said at that moment')
  assert.deepEqual(spansOf({ oldAt: '?', oldRuns: {} }), [{ fromTs: 0, toTs: at(T2) }])
  for (const oldRuns of [{ turn: { conversationId: 'c', runId: '', answerId: '' } }, { turn: {} }, { turnIds: [] }, { turnIds: [''] }]) for (const times of [undefined, {}, { 'run-2': [at(T2)] }]) {
    assert.deepEqual(spansOf({ oldRuns }, times), [{ fromTs: 0, toTs: at(T2) }], `said in a conversation, but in which run is not known: ${JSON.stringify(oldRuns)}`)
  }
  assert.deepEqual(spansOf({ oldRuns: { turnIds: ['run-1', ''] } }, { 'run-1': [at(T1) - 900] }), [{ fromTs: 0, toTs: at(T2) }], 'one of the runs it was written from is not known')
  assert.deepEqual(spansOf({ newRuns: { turn: { runId: '' } } }, { 'run-1': [at(T1) - 900] }), [{ fromTs: at(T1) - 900, toTs: at(T2) }], 'whose words corrected it is not known: the time of the change')
  assert.deepEqual(spansOf({ supersededAt: null }), [{ fromTs: at(T1), toTs: at(T2) }], 'the automatic arranging writes no time on the old value: the line of the change has it')
  assert.deepEqual(spansOf({ supersededAt: null, newAt: '?', more: [{ kind: 'dream_empty', at: T3 }] }), [{ fromTs: at(T1), toTs: at(T3) }])
  assert.deepEqual(spansOf({ supersededAt: null, newAt: '?' }), [{ fromTs: at(T1), toTs: EVER }])
  // chosen between two values on the map: the time of the choice, not of the record that stays
  const chosen = graph({ supersededAt: T3, more: [{ kind: 'conflict_resolve', at: T3, provenance: { source: 'ontology-conflict-resolve' }, changes: [{ collection: 'nodes', key: 'old', after: { supersededBy: 'new' } }] }] })
  assert.deepEqual(forgottenTalkOf(chosen, { spokenAt: asked({ 'run-1': [at(T1) - 900], 'run-2': [at(T2) - 900] }) }).spans, [{ fromTs: at(T1) - 900, toTs: at(T3) }])
})

test('a value the automatic arranging of a conversation wrote names several runs: each is left out once the value is replaced', () => {
  const graph = {
    nodes: [{ id: 'dream-1', type: 'person_state', supersededBy: 'dream-2' }, { id: 'dream-2', type: 'person_state' }, { id: 'back', type: 'fact', supersededBy: null }],
    membrainLog: [
      { kind: 'dream_person_state', at: '2026-12-20T01:00:00.000Z', provenance: { conversationId: 'room', turnIds: ['run-1', 'run-2'] }, added: [{ collection: 'nodes', key: 'dream-1' }] },
      { kind: 'dream_person_state', at: '2026-12-20T02:00:00.000Z', provenance: { conversationId: 'room', turnIds: ['run-3'] }, added: [{ collection: 'nodes', key: 'dream-2' }] },
      { kind: 'fact_note', at: '2026-12-20T03:00:00.000Z', provenance: { turn: { runId: 'run-4' } }, added: [{ collection: 'nodes', key: 'back' }] },
    ],
  }
  assert.deepEqual(forgottenTalkOf(graph), { afterTs: 0, runIds: new Set(['run-1', 'run-2']), spans: [{ fromTs: at('2026-12-20T01:00:00.000Z'), toTs: at('2026-12-20T02:00:00.000Z') }] }, 'a value that stands again (supersededBy null) is not an old one')
})

test('forgetting whose time cannot be read: a time beside it is used, else the next line that has one, else no earlier talk goes along until memory is written again', () => {
  const T1 = '2026-12-20T01:00:00.000Z', T2 = '2026-12-20T02:00:00.000Z', EVER = 8.64e15
  const rule = { factId: 'fact-1', salt: 's', hashes: ['h'] }
  assert.deepEqual(forgottenTalkOf({ nodes: [], prohibitions: [{ ...rule, at: T1 }], membrainLog: [{ kind: 'dream_empty', at: T2 }] }).afterTs, at(T1))
  assert.deepEqual(forgottenTalkOf({ nodes: [], prohibitions: [rule], membrainLog: [{ kind: 'dream_empty', at: T2 }] }).afterTs, at(T2))
  assert.deepEqual(forgottenTalkOf({ nodes: [], prohibitions: [], membrainLog: [{ kind: 'forbid', targetId: 'fact-1' }, { kind: 'dream_empty', at: T2 }] }).afterTs, at(T2))
  for (const graph of [{ prohibitions: [rule] }, { prohibitions: ['fact-1'], membrainLog: [] }, { membrainLog: [{ kind: 'forbid', targetId: 'fact-1', at: '?' }] }, { membrainLog: [{ kind: 'fact_note', at: T1, revertedAt: true }] }]) {
    const { afterTs } = forgottenTalkOf(graph)
    assert.equal(afterTs, EVER); assert.ok(Number.isSafeInteger(afterTs) && afterTs > Date.now()); assert.doesNotThrow(() => new Date(afterTs).toISOString())
  }
  // a replaced value of a graph that never had a change was not said in a conversation
  assert.deepEqual(forgottenTalkOf({ nodes: [{ id: 'fact-1', type: 'fact', supersededBy: 'fact-2' }], membrainLog: [] }), NOTHING)
  // a mark on the record itself counts as well
  assert.equal(forgottenTalkOf({ nodes: [{ id: 'fact-1', type: 'fact', revertedAt: T2 }], membrainLog: [{ kind: 'dream_empty', at: T1 }] }).afterTs, at(T2))
})

test('an empty or broken graph is read without an error and leaves nothing out', () => {
  for (const graph of [undefined, null, '', 'x', 7, [], {}, { nodes: null, membrainLog: 'x', prohibitions: {} }, { nodes: [null, 1, {}, { id: 7 }], membrainLog: [null, 'x', 3, [], {}, { added: 'x', provenance: 4 }, { added: [null, 1, { key: 2 }], provenance: { turn: 'x', turnIds: 'run-1' } }], prohibitions: [] }]) {
    assert.deepEqual(forgottenTalkOf(graph), NOTHING); assert.deepEqual(forgottenTalkOf(graph, { agentId: A }), NOTHING)
  }
})

test('it only reads: the graph and what an Agent reads from it stay as they were', async t => {
  const d = desk(t, { correctedValues: () => true })
  const old = await d.keep(OLD); await d.keep(NOW, { replaces: old }); await d.forget(await d.keep('현장은 3층이야', { agent: B }), { agent: B })
  const freeze = value => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) } return value }
  const graph = freeze(d.store.readGraph()), before = JSON.stringify(graph), read = JSON.stringify(graphForAgent(graph, A))
  forgottenTalkOf(graph); forgottenTalkOf(graph, { agentId: A })
  assert.equal(JSON.stringify(graph), before); assert.equal(JSON.stringify(graphForAgent(graph, A)), read)
})
