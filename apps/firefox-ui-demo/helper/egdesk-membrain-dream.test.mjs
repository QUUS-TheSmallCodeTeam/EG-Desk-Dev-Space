import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
import { createDreamCandidateSelector, createDreamGate } from './egdesk-membrain-dream-gate.mjs'
import { dreamCandidates, dreamSlice } from './egdesk-\
membrain-dream-schema.mjs'
import { createDecisionClient } from './egdesk-decision-client.mjs'
import { createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { modeGatedClient } from './egdesk-upper-bundle.mjs'
import { execGitSyncCached } from '../scripts/egdesk-git-show-cache.support.mjs'
const seed = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url)))
function fixture(t) {
  const db = openOntologyStore({ dbPath: ':memory:' })
  db.importGraph(seed)
  t.after(() => db.close())
  let n = 0,
    fn
  const d = createDream({
    store: () => db,
    engine: async (r, p) => JSON.stringify({ operations: await fn(r, p) }),
    waitMs: 10,
  })
  return {
    db,
    d,
    send: async (text, ops) => {
      const id = 't' + ++n
      fn = async () =>
        ops.map((o) => ({
          ...o,
          evidence: (o.evidence ?? [{ turnId: id, quote: text }]).map((e) => ({ mood: 'statement', ...e })),
        }))
      d.enqueue('c', { id, text, answerId: 'a' + n })
      await d.flush('c')
      return db.changeLog().at(-1)
    },
  }
}
const subjectId = 'company-server',
  present = {
    subjectId,
    snapshotId: subjectId + '@present',
    timeSlice: 'present',
    occurrenceId: 'present.server.computer.macbook.ram',
  },
  future = { subjectId, snapshotId: subjectId + '@future', timeSlice: 'future', occurrenceId: 'future.server' }
test('ambiguous RAM is a question; not a completed machine migration', async (t) => {
  const { send, db } = fixture(t)
  const text = '오늘 회사 서버 RAM을 32GB에서 64GB로 늘렸어'
  await send(text, [
    {
      kind: 'plan_progress',
      ...future,
      progress: 'complete',
      wholeQuote: text,
      destinationRef: 'future.server.computer.rack',
    },
    { kind: 'question', about: 'RAM', reason: 'machine unclear' },
  ])
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_rejected', 'dream_question'],
  )
  assert.equal(db.readGraph().snapshots[0].status, 'planned')
})
test('named machine disk and RAM; exact prior only', async (t) => {
  const { send, db } = fixture(t)
  await send('맥북 회사 서버에는 2TB짜리 디스크가 두 개 있어', [
    {
      kind: 'fact',
      ...present,
      occurrenceId: present.occurrenceId.replace('ram', 'disk'),
      attribute: 'disk',
      value: '2TB짜리 디스크가 두 개',
    },
  ])
  const row = await send('맥북 서버 메모리는 지금 32GB야', [
    { kind: 'fact', ...present, attribute: 'capacity', value: '32GB' },
  ])
  const priorId = row.added[0].key
  const op = { kind: 'value_change', ...present, priorId, priorValue: '32GB', attribute: 'capacity', value: '64GB' }
  await send('현재 회사 서버 맥북 RAM을 64GB로 올렸어', [{ ...op, attribute: 'clock' }, op])
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_fact', 'dream_fact', 'dream_rejected', 'dream_value_change'],
  )
  assert.ok(db.readGraph().nodes.find((n) => n.id === priorId).supersededBy)
})
test('one-time and recurring schedules coexist with planned composition, reschedule only exact prior event', async (t) => {
  const { send, db } = fixture(t)
  const base = { kind: 'schedule', subjectId, label: '점검' }
  const r = await send('오후 두 시에 서버 점검하자', [{ ...base, time: '오후 두 시' }])
  await send('매달 첫 금요일 확인', [{ ...base, time: '첫 금요일', recurrence: '매달' }])
  await send('두 시 말고 네 시로 미뤘어', [{ ...base, priorId: r.added[0].key, time: '네 시' }])
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule' && !n.supersededBy).length, 2)
  assert.equal(db.readGraph().snapshots[0].status, 'planned')
})
test('partless definition and distinct boundary senses', async (t) => {
  const { send, db } = fixture(t)
  for (const [boundary, definition] of [
    ['EG-Desk', '대화방에 배정하는 담당자'],
    ['LLM 업계', '도구를 쓰는 시스템'],
  ])
    await send(`${boundary}에서 에이전트는 ${definition}`, [
      { kind: 'term_sense', term: '에이전트', boundary, definition },
    ])
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'ConceptSense').length, 2)
  assert.equal(db.readGraph().edges.filter((e) => e.relation === 'in-boundary').length, 2)
})
test('article, follow-up claim and essay; carrier separate', async (t) => {
  const { send, db } = fixture(t)
  for (const [carrier, locator, claim] of [
    ['구름기록법', '7조', '열람 전에 동의를 받는다'],
    ['구름기록법', '7조', '기록 당사자의 동의'],
    ['수필', '2절', '기억은 변한다'],
  ])
    await send(`${carrier} ${locator}: ${claim}`, [{ kind: 'document_claim', carrier, locator, claim, concept: claim }])
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'DocumentCarrier').length, 2)
  assert.equal(db.readGraph().edges.filter((e) => e.relation === 'states').length, 3)
})
test('unquoted evidence, cross-snapshot part, missing ids and stale time rejected independently', async (t) => {
  const { send, db } = fixture(t)
  const op = { kind: 'fact', ...present, attribute: 'capacity', value: '32GB' }
  await send('회사 서버 RAM은 32GB', [
    { ...op, evidence: [{ turnId: 't1', quote: 'fabricated' }] },
    { ...op, occurrenceId: 'future.server' },
    { ...op, subjectId: 'bad' },
    { ...op, timeSlice: 'past' },
  ])
  assert.equal(db.changeLog().filter((r) => r.kind === 'dream_rejected').length, 4)
})
test('explicit whole-plan move can promote present', async (t) => {
  const { send, db } = fixture(t)
  const text = '회사 서버를 서버 랙으로 옮겼어'
  await send(text, [
    {
      kind: 'plan_progress',
      ...future,
      wholeQuote: text,
      destinationRef: 'future.server.computer.rack',
      progress: 'complete',
    },
  ])
  assert.equal(db.readGraph().snapshots.find((s) => s.snapshotId === future.snapshotId).timeSlice, 'present')
})
test('simultaneous reasoning, ordered writes, compaction timeout never cancels; unrelated room never waits', async (t) => {
  const { db } = fixture(t)
  const replies = []
  const d = createDream({ store: () => db, engine: () => new Promise((r) => replies.push(r)), waitMs: 5 })
  for (const id of ['a', 'b']) d.enqueue('c', { id, text: id })
  await Promise.resolve()
  assert.equal(replies.length, 2)
  assert.equal(d.afterCompact('c'), null)
  d.compacted('c')
  assert.equal(d.afterCompact('other'), null)
  const wait = d.afterCompact('c')
  replies[1]('{"operations":[]}')
  await wait
  assert.equal(db.changeLog()[0].kind, 'dream_timeout')
  assert.ok(d.pending('c'))
  replies[0]('{"operations":[]}')
  await d.flush('c')
  assert.deepEqual(
    db
      .changeLog()
      .slice(1)
      .map((r) => r.provenance.turnIds),
    [['a'], ['b']],
  )
  assert.equal(d.pending('c'), false)
})

test('source notes retain stated premise and speaker without inventing a machine fact or an executed plan', async (t) => {
  const { send, db } = fixture(t)
  const op = {
    kind: 'source_statement',
    claimBasis: 'explicit_attribution',
    topic: 'bench',
    statement: 'bench trial passed',
    mode: 'reported',
    source: 'Partner',
    layer: 'physical',
    timeSlice: 'past',
  }
  await send('Partner: bench trial passed. Which reference was used?', [op, { ...op, source: 'invented' }])
  const rec = db.readGraph().nodes.find((n) => n.type === 'source_statement')
  assert.equal(rec.source, 'Partner')
  assert.equal(rec.statedTimeSlice, 'past')
  assert.equal(rec.referencedTimeSlice, 'unknown')
  assert.equal(rec.snapshotId, undefined)
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_source_statement', 'dream_rejected'],
  )
  await send('회사 서버 RAM 32GB', [
    {
      kind: 'world_observation',
      temporalBasis: 'ongoing',
      topic: 'RAM',
      statement: 'RAM 32GB',
      timeSlice: 'present',
      layer: 'physical',
    },
  ])
  assert.equal(db.changeLog().at(-1).reason, 'use_scoped_fact')
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'fact' && n.value === '32GB').length, 0)
})

test('an explicit new setup gets its own subject and named parts; later facts reuse that subject without a snapshot', async (t) => {
  const { send, db } = fixture(t),
    base = {
      kind: 'world_observation',
      temporalBasis: 'ongoing',
      topic: 'bench',
      timeSlice: 'present',
      layer: 'physical',
    }
  await send('bench uses a meter and a clamp', [
    { ...base, parts: ['meter', 'clamp'], statement: 'uses a meter and a clamp' },
  ])
  await send('it runs nightly', [{ ...base, statement: 'runs nightly' }])
  const g = db.readGraph(),
    subjects = g.nodes.filter((n) => n.type === 'world_subject')
  assert.equal(subjects.length, 1)
  assert.equal(g.nodes.filter((n) => n.type === 'world_part').length, 2)
  assert.equal(
    g.nodes.filter((n) => n.type === 'fact' && n.subjectId === subjects[0].id && n.timeSlice === 'present').length,
    2,
  )
  assert.equal(g.edges.filter((e) => e.relation === 'includes-part').length, 2)
  await send('somebody says bench is red', [{ ...base, source: 'somebody', statement: 'bench is red' }])
  assert.equal(db.changeLog().at(-1).reason, 'invalid_statement')
})

test('punctuation/whitespace variants are stored as original source, including independent topic and speaker anchors', async (t) => {
  const { db, send } = fixture(t),
    text = 'Archive.  Listener: “left   gate”.'
  const quote = 'Listener: "left gate".'
  await send(text, [
    {
      kind: 'source_statement',
      topic: 'Archive',
      source: 'Listener',
      mode: 'reported',
      claimBasis: 'explicit_attribution',
      statement: '"left gate"',
      layer: 'virtual',
      timeSlice: 'past',
      evidence: [{ turnId: 't1', quote }],
    },
  ])
  const row = db.changeLog().at(-1)
  assert.equal(row.kind, 'dream_source_statement')
  const n = row.added.find((a) => a.record?.type === 'source_statement').record
  assert.equal(n.statement, '“left   gate”')
  assert.ok(row.provenance.evidence.some((e) => e.quote === 'Archive'))
  for (const e of row.provenance.evidence) assert.equal(text.slice(e.start, e.end), e.quote)
})
test('explicit offsets resolve only original user text; mismatched offsets, paraphrases and changed values fail independently', async (t) => {
  const { send, db } = fixture(t),
    text = 'A: output 1.5. B: read later.',
    base = {
      kind: 'world_observation',
      temporalBasis: 'completed',
      topic: 'A',
      statement: 'output 1.5',
      timeSlice: 'past',
      layer: 'physical',
    }
  await send(text, [
    { ...base, evidence: [{ turnId: 't1', start: 0, end: 14 }] },
    { ...base, evidence: [{ turnId: 't1', start: 0, end: 14, quote: 'output 1.5' }] },
    { ...base, statement: 'produced 1.5' },
    { ...base, statement: 'output 15' },
    { ...base, statement: 'output 1.6' },
    { ...base, evidence: [{ turnId: 't1', start: -1, end: 12 }] },
  ])
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_world_observation', ...Array(5).fill('dream_rejected')],
  )
  assert.equal(db.changeLog()[0].provenance.evidence[0].quote, text.slice(0, 14))
})
test('completed events cannot be stored as present, and assumed values have no source authority', async (t) => {
  const { db, send } = fixture(t),
    base = {
      kind: 'world_observation',
      topic: 'asset',
      statement: 'asset was created',
      temporalBasis: 'completed',
      timeSlice: 'past',
      layer: 'virtual',
    }
  await send('asset was created; is the quoted interface real?', [base, { ...base, timeSlice: 'present' }])
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_world_observation', 'dream_rejected'],
  )
  const claim = {
    kind: 'source_statement',
    topic: 'manual',
    source: 'manual',
    statement: 'if 9 units',
    mode: 'reported',
    timeSlice: 'unknown',
    layer: 'virtual',
  }
  await send('manual: what if 9 units?', [{ ...claim, claimBasis: 'hypothesis' }, claim])
  assert.deepEqual(
    db
      .changeLog()
      .slice(-2)
      .map((r) => r.reason),
    ['not_attributed', 'not_attributed'],
  )
})

test('shared part: a multi-value change cannot bypass exact supersession as a single new scalar even with cropped evidence', async (t) => {
  const { db, send } = fixture(t)
  await send('32GB or 64GB on the company server RAM', [
    { kind: 'fact', ...present, attribute: 'capacity', value: '64GB', evidence: [{ turnId: 't1', quote: '64GB' }] },
  ])
  assert.equal(db.changeLog().at(-1).kind, 'dream_hold')
  assert.equal(db.changeLog().at(-1).reason, 'shared_part_owner_unproven')
  assert.equal(
    db.readGraph().nodes.some((n) => n.type === 'fact' && n.value === '64GB'),
    false,
  )
})

test('a previous machine value, old turn or a second snapshot does not license an unnamed owner', async (t) => {
  const { send, db } = fixture(t),
    fact = { kind: 'fact', ...present, attribute: 'capacity', value: '4GB' }
  const prior = (await send('MacBook RAM 4GB', [fact])).added.find((a) => a.collection === 'nodes').key
  for (const kind of ['fact', 'value_change', 'correction']) {
    const r = await send('server RAM 4GB to 8GB', [{ ...fact, kind, value: '8GB', priorId: prior, priorValue: '4GB' }])
    assert.equal(r.kind, 'dream_hold')
  }
  assert.equal(db.readGraph().nodes.find((n) => n.id === prior).supersededBy, undefined)
})
test('explicit part purpose and capacity refer to the equipment occurrence; ongoing assembly is about equipment', async (t) => {
  const { send, db } = fixture(t),
    base = { kind: 'world_observation', layer: 'physical', temporalBasis: 'ongoing', timeSlice: 'present' }
  await send('Stand uses pump. Pump is a precise source. Pump handles 7A. Stand has two loops fixed in resin.', [
    { ...base, topic: 'Stand', statement: 'Stand uses pump', parts: ['pump'] },
    { ...base, topic: 'pump', ownerTopic: 'Stand', statement: 'Pump is a precise source' },
    { ...base, topic: 'pump', ownerTopic: 'Stand', statement: 'Pump handles 7A' },
    { ...base, topic: 'Stand', statement: 'Stand has two loops fixed in resin' },
  ])
  const g = db.readGraph(),
    edge = g.edges.find((e) => e.relation === 'includes-part')
  assert.ok(edge)
  assert.equal(g.nodes.filter((n) => n.type === 'fact' && n.about === edge.target).length, 2)
  assert.ok(
    g.nodes.some(
      (n) =>
        n.value?.includes('two loops') &&
        n.subjectId === g.nodes.find((n) => n.id === edge.source).subjectId &&
        n.timeSlice === 'present',
    ),
  )
})
test('time of a past statement is independent of the claimed value and of its unknown basis', async (t) => {
  const { send, db } = fixture(t)
  await send('Partner already said 7 units. Which basis?', [
    {
      kind: 'source_statement',
      source: 'Partner',
      topic: '7 units',
      statement: '7 units',
      claimBasis: 'explicit_attribution',
      mode: 'reported',
      layer: 'physical',
      timeSlice: 'unknown',
    },
  ])
  assert.equal(db.readGraph().nodes.find((n) => n.type === 'source_statement').statedTimeSlice, 'past')
})

test('reattributing an upgrade supersedes only the ambiguous same-room change; today is not the plan date', async (t) => {
  const { db, send } = fixture(t),
    f = { kind: 'fact', ...present, attribute: 'capacity', value: '4GB' }
  const old = (await send('MacBook RAM 4GB', [f])).added.find((a) => a.collection === 'nodes').key
  await send('MacBook RAM now 8GB', [{ ...f, kind: 'value_change', priorId: old, priorValue: '4GB', value: '8GB' }])
  const g = db.readGraph()
  // Model a historic ambiguous write. Its stored source and the matching old turn, not a model's target id, determine repair eligibility.
  const baseLog = g.membrainLog.at(-1),
    wrong = baseLog.added.find((a) => a.collection === 'nodes').key
  const { dreamSlice } = await import('./egdesk-membrain-dream-schema.mjs')
  const priorText = 'server RAM 4GB to 8GB',
    txt = 'MacBook unchanged. Today the machine actually upgraded to 8GB was the rack server.'
  for (const [room, oldText, shouldRepair] of [
    ['c', priorText, true],
    ['other', priorText, false],
    ['c', 'MacBook RAM now 8GB', false],
  ]) {
    const clone = structuredClone(g),
      r = clone.membrainLog.at(-1)
    r.provenance.evidence = [{ turnId: 't2', quote: oldText, start: 0, end: oldText.length }]
    const memory = openOntologyStore({ dbPath: ':memory:' })
    t.after(() => memory.close())
    memory.importGraph(clone)
    const turns = [
        { id: 't2', text: oldText },
        { id: 't3', text: txt, answerId: 'a3' },
      ],
      op = {
        ...f,
        ...future,
        occurrenceId: 'future.server.computer.rack.ram',
        value: '8GB',
        evidence: [{ turnId: 't3', quote: txt.split('. ')[1], mood: 'statement' }],
      }
    memory.applyDream({ op, turns, freshIds: ['t3'], conversationId: room, allowed: dreamSlice(clone, turns, null) })
    const end = memory.readGraph(),
      rack = end.nodes.find((n) => n.occurrenceId === op.occurrenceId && n.value === '8GB'),
      entry = end.membrainLog.at(-1)
    assert.equal(rack.timeSlice, 'present')
    assert.equal(end.snapshots.find((s) => s.snapshotId === future.snapshotId).status, 'planned')
    assert.equal(end.nodes.find((n) => n.id === wrong).supersededBy, shouldRepair ? rack.id : undefined)
    if (shouldRepair) {
      assert.ok(end.edges.some((e) => e.source === rack.id && e.target === wrong && e.relation === 'supersedes'))
      assert.equal(entry.provenance.answerId, 'a3')
      assert.ok(entry.provenance.evidence.some((e) => e.quote.includes('MacBook unchanged')))
    }
  }
})

test('an intended condition may refer to a quoted current assembly, not an invented part', async (t) => {
  const { db, send } = fixture(t),
    base = { kind: 'world_observation', layer: 'physical' }
  await send('Bench has a winding fixed in resin. Goal is 6 units.', [
    {
      ...base,
      topic: 'Bench',
      statement: 'Bench has a winding fixed in resin',
      timeSlice: 'present',
      temporalBasis: 'ongoing',
    },
    {
      ...base,
      topic: 'winding',
      ownerTopic: 'Bench',
      statement: 'Goal is 6 units',
      timeSlice: 'future',
      temporalBasis: 'intended',
    },
    {
      ...base,
      topic: 'resin',
      ownerTopic: 'Bench',
      statement: 'Goal is 6 units',
      timeSlice: 'present',
      temporalBasis: 'ongoing',
    },
  ])
  const g = db.readGraph(),
    owner = g.nodes.find((n) => n.type === 'world_subject' && n.label === 'Bench')
  assert.ok(g.nodes.some((n) => n.timeSlice === 'future' && n.value === 'Goal is 6 units' && n.about === owner.id))
  assert.equal(db.changeLog().at(-1).reason, 'unknown_world_part')
  assert.equal(g.nodes.filter((n) => n.type === 'world_part').length, 0)
})

test('intentions are typed virtual items about a subject, never facts or executable state', async (t) => {
  const { send, db } = fixture(t)
  for (const [kind, mood, timeSlice, clause] of [
    ['goal', 'request', 'future', 'make the board legible'],
    ['working_rule', 'request', 'future', 'if the board fails, inspect the reference'],
    ['open_question', 'question', 'possible', 'how do board models compare'],
    ['hypothesis', 'hypothesis', 'possible', 'suppose the board reorganizes itself'],
  ]) {
    const id = 't' + (db.changeLog().length + 1)
    await send(clause, [
      {
        kind,
        topic: 'board',
        statement: clause,
        layer: 'virtual',
        timeSlice,
        evidence: [{ turnId: id, quote: clause, mood }],
      },
    ])
    const g = db.readGraph(),
      n = g.nodes.find((n) => n.type === kind)
    assert.equal(n.timeSlice, timeSlice)
    assert.equal(n.layer, 'virtual')
    assert.ok(g.edges.some((e) => e.source === n.id && e.target === n.subjectId && e.relation === 'about'))
    assert.equal(db.changeLog().at(-1).provenance.evidence[0].mood, mood)
  }
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'fact' && n.id.startsWith('dream-')).length, 0)
})
test('question, request and conjecture spans cannot write concrete facts or replace a prior value', async (t) => {
  const { send, db } = fixture(t)
  let i = 0
  for (const mood of ['question', 'request', 'hypothesis', null]) {
    i++
    const text = 'MacBook capacity 7GB'
    await send(
      text,
      ['fact', 'value_change', 'world_observation'].map((kind) => ({
        kind,
        ...present,
        attribute: 'capacity',
        value: '7GB',
        topic: 'MacBook',
        statement: text,
        evidence: [{ turnId: 't' + i, quote: text, mood }],
      })),
    )
    assert.ok(
      db
        .changeLog()
        .slice(-3)
        .every((r) => r.reason === (mood ? 'not_statement_evidence' : 'invalid_evidence_mood')),
    )
  }
})
test('a matching current machine occurrence is aligned without hold or mutation; wrong counts are not aligned', async (t) => {
  const { send, db } = fixture(t),
    g = db.readGraph(),
    op = { kind: 'composition_match', ...present, occurrenceId: 'present.server.computer.macbook', count: 1 }
  await send('회사 서버 uses one MacBook', [op])
  assert.deepEqual(db.readGraph(), g)
  await send('회사 서버 uses two MacBook', [{ ...op, count: 2 }])
  assert.equal(db.changeLog().at(-1).reason, 'composition_mismatch')
})

test('a speaker can reverse a preference without erasing its history or personal associations', async (t) => {
  const { send, db } = fixture(t),
    topic = 'violet',
    op = { kind: 'person_state', topic, timeSlice: 'present', layer: 'virtual', facet: 'preference' }
  for (const [facet, statement] of [
    ['association', 'violet reminds me of dusk'],
    ['preference', 'violet is a contender'],
    ['preference', 'I dislike violet'],
  ])
    await send(statement, [{ ...op, facet, statement }])
  const records = db.readGraph().nodes.filter((n) => n.type === 'person_state'),
    latest = records.find((n) => n.value === 'I dislike violet'),
    old = records.find((n) => n.value === 'violet is a contender')
  assert.equal(old.supersededBy, latest.id)
  assert.equal(old.timeSlice, 'past')
  assert.equal(latest.timeSlice, 'present')
  assert.equal(latest.perspective, 'speaker')
  assert.equal(records.find((n) => n.facet === 'association').timeSlice, 'present')
  assert.equal(db.changeLog().at(-1).provenance.answerId, 'a3')
})
test('current purpose, corrected premise and future desired time remain distinct from a registration or unknown date', async (t) => {
  const { send, db } = fixture(t),
    base = { layer: 'virtual', topic: 'review', timeSlice: 'present' }
  await send('review is checking our understanding', [
    { ...base, kind: 'present_intent', statement: 'checking our understanding' },
  ])
  await send('review is not today', [{ ...base, kind: 'world_correction', statement: 'review is not today' }])
  await send('review should stop by dawn?', [
    {
      ...base,
      kind: 'goal',
      timeSlice: 'future',
      statement: 'stop by dawn',
      evidence: [{ turnId: 't3', quote: 'review should stop by dawn?', mood: 'question' }],
    },
    { kind: 'question', about: 'review', reason: 'Was the stop registered?' },
  ])
  const g = db.readGraph()
  assert.ok(g.nodes.some((n) => n.type === 'present_intent' && n.timeSlice === 'present'))
  assert.ok(g.nodes.some((n) => n.annotation === 'correction' && n.value === 'review is not today'))
  assert.ok(g.nodes.some((n) => n.type === 'goal' && n.timeSlice === 'future'))
  assert.ok(!g.nodes.some((n) => n.type === 'schedule' && n.id.startsWith('dream-')))
})

test('a rhetorical evaluation or named shortlist remains personal, not a fact or selection', async (t) => {
  const { send, db } = fixture(t)
  for (const [i, facet, statement, timeSlice] of [
    [1, 'evaluation', 'That batch wasted time, why?', 'past'],
    [2, 'shortlist', 'amber, slate, what else?', 'present'],
  ]) {
    const topic = i === 1 ? 'batch' : 'amber'
    await send(statement, [
      {
        kind: 'person_state',
        facet,
        topic,
        statement,
        timeSlice,
        layer: 'virtual',
        evidence: [{ turnId: 't' + i, quote: statement, mood: 'question' }],
      },
    ])
    assert.equal(db.changeLog().at(-1).kind, 'dream_person_state')
  }
  assert.ok(!db.readGraph().nodes.some((n) => n.id.startsWith('dream-') && n.type === 'fact'))
})

test('current method preference and undecided options stay separate and do not authorize action', async (t) => {
  const { send, db } = fixture(t)
  await send('I prefer guides. We might expand later.', [
    {
      kind: 'person_state',
      topic: 'guides',
      statement: 'I prefer guides',
      layer: 'virtual',
      timeSlice: 'present',
      facet: 'preference',
    },
    {
      kind: 'future_option',
      topic: 'expand',
      statement: 'We might expand later',
      layer: 'virtual',
      timeSlice: 'future',
    },
    {
      kind: 'future_option',
      topic: 'expand',
      statement: 'We might expand later',
      layer: 'virtual',
      timeSlice: 'present',
    },
  ])
  const g = db.readGraph()
  assert.ok(g.nodes.some((n) => n.type === 'future_option' && n.timeSlice === 'future' && n.status === 'possible'))
  assert.ok(g.nodes.some((n) => n.type === 'person_state' && n.timeSlice === 'present'))
  assert.equal(db.changeLog().at(-1).reason, 'invalid_intent_time')
})
test('a trailing claim inside reported speech cannot become a direct fact, even if proposed first; independent reports still write', async (t) => {
  const { db } = fixture(t),
    msg = 'Vendor said demand fell. They were worried. I saw the sign.',
    ev = (q) => ({ turnId: 'a', quote: q, mood: 'statement' }),
    op = (topic, statement) => ({
      kind: 'world_observation',
      timeSlice: 'present',
      temporalBasis: 'ongoing',
      topic,
      statement,
      layer: 'physical',
      evidence: [ev(statement)],
    })
  const d = createDream({
    store: () => db,
    engine: async () =>
      JSON.stringify({
        reportedScopes: [{ turnId: 'a', source: 'Vendor', quote: 'Vendor said demand fell. They were worried.' }],
        operations: [
          op('worried', 'They were worried'),
          {
            kind: 'source_statement',
            topic: 'worried',
            source: 'Vendor',
            statement: 'They were worried',
            mode: 'reported',
            claimBasis: 'explicit_attribution',
            timeSlice: 'past',
            layer: 'virtual',
            evidence: [ev('They were worried')],
          },
          op('sign', 'I saw the sign'),
        ],
      }),
  })
  d.enqueue('c', { id: 'a', text: msg })
  await d.flush('c')
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_rejected', 'dream_source_statement', 'dream_world_observation'],
  )
  assert.equal(db.changeLog()[0].reason, 'reported_scope_only')
})

test('different assessments of one subject remain current together', async (t) => {
  const { send, db } = fixture(t)
  for (const statement of ['Alpha is untested', 'Alpha looks costly'])
    await send(statement, [
      { kind: 'person_state', facet: 'evaluation', topic: 'Alpha', statement, layer: 'virtual', timeSlice: 'present' },
    ])
  assert.equal(
    db.readGraph().nodes.filter((n) => n.type === 'person_state' && n.timeSlice === 'present' && !n.supersededBy)
      .length,
    2,
  )
})

test('two adjacent witnessed sentences can support a literal observation, not uncited intervening words', async (t) => {
  const { send, db } = fixture(t)
  for (const [i, middle] of [
    [1, ' '],
    [2, ' except weekends. '],
  ]) {
    const msg = 'Unit runs.' + middle + 'Fans spin.'
    await send(msg, [
      {
        kind: 'world_observation',
        layer: 'physical',
        timeSlice: 'present',
        temporalBasis: 'ongoing',
        topic: 'Unit',
        statement: msg,
        evidence: ['Unit runs.', 'Fans spin.'].map((quote) => ({ turnId: 't' + i, quote, mood: 'statement' })),
      },
    ])
    assert.equal(db.changeLog().at(-1).kind, i === 1 ? 'dream_world_observation' : 'dream_rejected')
  }
})

test('a procedure asked as a question stays open rather than an endorsed hypothesis', async (t) => {
  const { send, db } = fixture(t)
  await send('Could the cycle run twice?', [
    {
      kind: 'hypothesis',
      topic: 'cycle',
      statement: 'Could the cycle run twice?',
      layer: 'virtual',
      timeSlice: 'possible',
      evidence: [{ turnId: 't1', quote: 'Could the cycle run twice?', mood: 'question' }],
    },
  ])
  assert.equal(db.changeLog().at(-1).kind, 'dream_open_question')
  assert.ok(!db.readGraph().nodes.some((n) => n.type === 'hypothesis'))
})

test('reported content has an independent time and never becomes a direct observation', async (t) => {
  const { send, db } = fixture(t)
  for (const [statement, cue, reference] of [
    ['현재 대기열이 짧다', '현재', 'present'],
    ['내일 추가한다', '내일', 'future'],
    ['어제 멈췄다', '어제', 'past'],
    ['열 개', undefined, 'unknown'],
  ]) {
    const op = {
      kind: 'source_statement',
      claimBasis: 'explicit_attribution',
      topic: '담당자',
      source: '담당자',
      mode: 'reported',
      layer: 'virtual',
      statement,
      statedTimeSlice: 'past',
      referencedTimeSlice: reference,
      referencedTimeQuote: cue,
    }
    await send('지난주 담당자가 말했다: ' + statement, [
      op,
      {
        kind: 'world_observation',
        topic: op.topic,
        statement,
        layer: 'physical',
        timeSlice: 'present',
        temporalBasis: 'ongoing',
      },
    ])
    const n = db.readGraph().nodes.find((n) => n.type === 'source_statement' && n.statement === statement)
    assert.deepEqual([n.source, n.statedTimeSlice, n.referencedTimeSlice], ['담당자', 'past', reference])
    assert.equal(n.timeSlice, undefined)
    assert.equal(db.changeLog().at(-1).reason, 'reported_scope_only')
  }
  assert.equal(db.readGraph().nodes.filter((n) => n.id.startsWith('dream-') && n.type === 'fact').length, 0)
})
test('reject invalid or conflicting reported times and content cues from outside the attributed clause', async (t) => {
  const { send, db } = fixture(t),
    op = {
      kind: 'source_statement',
      claimBasis: 'explicit_attribution',
      topic: 'queue',
      source: 'Partner',
      statement: 'queue currently short',
      mode: 'reported',
      layer: 'physical',
      statedTimeSlice: 'past',
      referencedTimeSlice: 'present',
      referencedTimeQuote: 'currently',
    }
  for (const fields of [
    { statedTimeSlice: 'never' },
    { referencedTimeSlice: 'never' },
    { timeSlice: 'present' },
    { referencedTimeQuote: 'yesterday' },
    { referencedTimeSlice: 'future' },
  ]) {
    await send('Partner said yesterday: queue currently short', [{ ...op, ...fields }])
    assert.equal(db.changeLog().at(-1).kind, 'dream_rejected')
  }
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'source_statement').length, 0)
})

// ---- Round y O-6: Dream synonym / indirect-reference decision candidate selection ----

const O6_BASE_COMMIT = 'e2f516c72fbeb494b1f4724778e747efdade8c47'
const O6_CANDIDATE_COMMIT =
  process.env.EGDESK_DREAM_CANDIDATE_TEST_COMMIT || '26ae0a3b1f348a35ab9fda8e935d84c34d0d0133'
const O6_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const O6_TMP_ROOT = process.env.TMPDIR || os.tmpdir()

function makeGeminiMockClient(responder, { mode = 'on', configured = true } = {}) {
  const requests = []
  const provider = createDecisionClient({
    provider: 'gemini',
    getApiKey: () => (configured ? 'fixture-key-never-sent' : null),
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body)
      requests.push(body)
      const parsedInput = JSON.parse(body.input)
      const answers = {}
      for (const [qName, spec] of Object.entries(body.questions)) {
        const res = responder({ qName, spec, input: parsedInput, body, requestIndex: requests.length - 1 })
        if (res === 'error') throw new Error('fixture decision transport failure')
        answers[qName] = res
      }
      return Response.json({ answers })
    },
  })
  return {
    requests,
    client: modeGatedClient(provider, { mode: () => mode, configured: () => configured }),
  }
}

function parseDreamPromptPayload(prompt) {
  const idx = prompt.lastIndexOf('\n{"freshIds":')
  assert.ok(idx >= 0, 'dream prompt must contain JSON payload')
  return JSON.parse(prompt.slice(idx + 1))
}

test('O-6 acceptance 1: zero-overlap synonym/indirect reference is missed when off, included only when decision model selects it, and never guessed when uncertain/unselected', async (t) => {
  // Zero lexical overlap with '회사 서버', 'company-server', 'MacBook', '서버랙', 'RAM', etc.
  const synonymText = '오후 세 시에 우리 주력 장비 정기 점검하자'
  const scheduleOp = {
    kind: 'schedule',
    subjectId,
    label: '정기 점검',
    time: '오후 세 시',
    evidence: [{ turnId: 't1', quote: synonymText, mood: 'statement' }],
  }

  // 1a. Switch off (default / false): missed by lexical match, 0 decision calls, schedule rejected.
  for (const flag of [undefined, false]) {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }))
    const prompts = []
    const selector = createDreamCandidateSelector({ client, gapMs: 0 })
    const d = createDream({
      store: () => db,
      candidateSelector: selector,
      ...(flag !== undefined ? { candidateSelection: flag } : {}),
      engine: async (_run, p) => {
        prompts.push(p)
        return JSON.stringify({ operations: [scheduleOp] })
      },
      waitMs: 10,
    })
    d.enqueue('room-off', { id: 't1', text: synonymText, answer: 'assistant reply must never leave', answerId: 'a1' })
    await d.flush('room-off')
    assert.equal(requests.length, 0, 'off path must make 0 external decision calls')
    const payload = parseDreamPromptPayload(prompts[0])
    assert.equal(payload.ontology.snapshots.length, 0, 'lexical slice misses zero-overlap synonym when off')
    assert.equal(payload.ontology.nodes.length, 0)
    assert.equal(db.changeLog().at(-1).kind, 'dream_rejected')
    assert.equal(db.changeLog().at(-1).reason, 'unknown_node')
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule').length, 0)
  }

  // 1b. Switch on + decision model selects '회사 서버': included in ontology slice, schedule commits,
  // and decision request carries ONLY short titles/structure (never raw bodies, IDs, or assistant replies).
  {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const { client, requests } = makeGeminiMockClient(({ qName, input }) => {
      const idx = Number(qName.replace('dream_cand_', '')) - 1
      const cand = input.candidates[idx]
      return { type: 'noul', noul: cand?.title === '회사 서버' ? 0.95 : 0.05 }
    })
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: createDreamCandidateSelector({ client, gapMs: 0 }),
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return JSON.stringify({ operations: [scheduleOp] })
      },
      waitMs: 10,
    })
    d.enqueue('room-on', { id: 't1', text: synonymText, answer: 'assistant secret reply', answerId: 'a1' })
    await d.flush('room-on')
    assert.equal(requests.length, 1, 'single batched decision call for candidate selection')
    const wireInput = requests[0].input
    assert.ok(!wireInput.includes('assistant secret reply'), 'assistant text must never cross decision boundary')
    assert.ok(!wireInput.includes('snapshot.company_server.present'), 'internal node IDs must not cross decision boundary')
    assert.ok(!wireInput.includes('Runtime actors are entities'), 'raw node bodies must not cross decision boundary')
    const parsedWire = JSON.parse(wireInput)
    assert.ok(parsedWire.candidates.some((c) => c.title === '회사 서버' && Array.isArray(c.parts) && c.parts.includes('MacBook')))
    const payload = parseDreamPromptPayload(prompts[0])
    assert.ok(payload.ontology.snapshots.some((s) => s.snapshotId === 'company-server@present'))
    assert.ok(payload.ontology.snapshots.some((s) => s.snapshotId === 'company-server@future'))
    assert.equal(db.changeLog().at(-1).kind, 'dream_schedule')
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule' && n.subjectId === subjectId).length, 1)
  }

  // 1c. Switch on + decision model does not select / uncertain / malformed / error -> 0 candidates added, 0 speculative commits.
  for (const [label, answer] of [
    ['explicit no', { type: 'noul', noul: 0.05 }],
    ['uncertain mid', { type: 'noul', noul: 0.55 }],
    ['below threshold', { type: 'noul', noul: 0.84 }],
    ['malformed response', { type: 'score', score: 1 }],
    ['transport error', 'error'],
  ]) {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const { client } = makeGeminiMockClient(() => answer)
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: createDreamCandidateSelector({ client, gapMs: 0 }),
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return JSON.stringify({ operations: [scheduleOp] })
      },
      waitMs: 10,
    })
    d.enqueue('room-uncertain', { id: 't1', text: synonymText, answerId: 'a1' })
    await d.flush('room-uncertain')
    const payload = parseDreamPromptPayload(prompts[0])
    assert.equal(payload.ontology.snapshots.length, 0, `${label}: must not include unselected/uncertain candidate`)
    assert.equal(payload.ontology.nodes.length, 0, `${label}: must not include unselected/uncertain nodes`)
    assert.equal(db.changeLog().at(-1).kind, 'dream_rejected', `${label}: speculative commit must be rejected`)
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule').length, 0, `${label}: 0 commits`)
  }

  // 1d. Non-snapshot world_subject with existing fact: synonym selection brings in subject + fact without sending fact value to decision model.
  {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const baseDream = createDream({
      store: () => db,
      engine: async () =>
        JSON.stringify({
          operations: [
            {
              kind: 'world_observation',
              temporalBasis: 'ongoing',
              topic: '네뷸라 단말',
              statement: '네뷸라 단말 전원은 220V 전용이야',
              timeSlice: 'present',
              layer: 'physical',
              evidence: [{ turnId: 'seed1', quote: '네뷸라 단말 전원은 220V 전용이야', mood: 'statement' }],
            },
          ],
        }),
      waitMs: 10,
    })
    baseDream.enqueue('room-ws', { id: 'seed1', text: '네뷸라 단말 전원은 220V 전용이야', answerId: 'sa1' })
    await baseDream.flush('room-ws')

    const indirectText = '그 기기는 어제 밤에 꺼졌어'
    const sliceOff = dreamSlice(db.readGraph(), [{ id: 't2', text: indirectText }], null)
    assert.equal(sliceOff.nodes.some((n) => n.label === '네뷸라 단말'), false)

    const { client, requests } = makeGeminiMockClient(({ qName, input }) => {
      const idx = Number(qName.replace('dream_cand_', '')) - 1
      const cand = input.candidates[idx]
      return { type: 'noul', noul: cand?.title === '네뷸라 단말' ? 0.94 : 0.02 }
    })
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: createDreamCandidateSelector({ client, gapMs: 0 }),
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return '{"operations":[]}'
      },
      waitMs: 10,
    })
    d.enqueue('room-ws', { id: 't2', text: indirectText, answerId: 'a2' })
    await d.flush('room-ws')
    assert.equal(requests.length, 1)
    assert.ok(!requests[0].input.includes('220V 전용'), 'fact values must never be sent to candidate selector')
    const payload = parseDreamPromptPayload(prompts[0])
    assert.ok(payload.ontology.nodes.some((n) => n.type === 'world_subject' && n.label === '네뷸라 단말'))
    assert.ok(payload.ontology.nodes.some((n) => n.type === 'fact' && n.value === '네뷸라 단말 전원은 220V 전용이야'))
  }
})

test('O-6 acceptance 2: permission and external-call boundaries block other Agents, unauthorized/malformed scopes, and disabled/disallowed providers with 0 calls and 0 leaks', async (t) => {
  const emptyGraph = {
    schemaVersion: 3,
    sourceRoot: 'ontology',
    sourceHash: 'synthetic-o6-empty',
    nodeCount: 2,
    edgeCount: 0,
    nodes: [
      {
        id: 'agent-b-private-subject',
        type: 'world_subject',
        label: '에이전트B-비공개-장비',
        body: 'B-비밀-본문',
        summary: 'B-비밀-요약',
        layer: 'virtual',
        path: 'ontology/dream/agent-b-private-subject.md',
        ontologyPath: 'dream/agent-b-private-subject.md',
        aliases: ['B전용별칭'],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
        scope: { agentProfileId: 'agent-b', agentLabel: 'Agent B' },
      },
      {
        id: 'malformed-scope-subject',
        type: 'world_subject',
        label: '무허가-깨진범위-대상',
        body: '무허가-비밀-본문',
        summary: '무허가-요약',
        layer: 'virtual',
        path: 'ontology/dream/malformed-scope-subject.md',
        ontologyPath: 'dream/malformed-scope-subject.md',
        aliases: [],
        relations: {},
        relationEdges: [],
        occurrences: [],
        referenceEdges: [],
        scope: { agentProfileId: '' },
      },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
  }

  // 2a. Graph has only Agent B private + malformed-scope nodes: Agent A and common see 0 candidates -> 0 external calls, 0 leaks.
  for (const profile of ['agent-a', null]) {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(emptyGraph)
    t.after(() => db.close())
    assert.deepEqual(dreamCandidates(db.readGraph(), profile), [])
    const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }))
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: createDreamCandidateSelector({ client, gapMs: 0 }),
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return '{"operations":[]}'
      },
      waitMs: 10,
    })
    d.enqueue('room-perm', { id: 't1', text: '그 비공개 장비 상태 알려줘', profile, answerId: 'a1' })
    await d.flush('room-perm')
    assert.equal(requests.length, 0, `profile=${profile}: 0 external decision calls when no permitted candidates`)
    assert.ok(!prompts[0].includes('에이전트B-비공개-장비'))
    assert.ok(!prompts[0].includes('무허가-깨진범위-대상'))
  }

  // 2b. Mixed graph (common + Agent A private + Agent B private): Agent A decision call never sees Agent B data.
  {
    const mixed = structuredClone(emptyGraph)
    mixed.nodes.push({
      id: 'agent-a-own-subject',
      type: 'world_subject',
      label: '오르빗-A-전용장비',
      body: 'A-본문-내용',
      summary: 'A-요약',
      layer: 'virtual',
      path: 'ontology/dream/agent-a-own-subject.md',
      ontologyPath: 'dream/agent-a-own-subject.md',
      aliases: [],
      relations: {},
      relationEdges: [],
      occurrences: [],
      referenceEdges: [],
      scope: { agentProfileId: 'agent-a', agentLabel: 'Agent A' },
    })
    mixed.nodeCount = mixed.nodes.length
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(mixed)
    t.after(() => db.close())
    const { client, requests } = makeGeminiMockClient(({ qName, input }) => {
      const idx = Number(qName.replace('dream_cand_', '')) - 1
      return { type: 'noul', noul: input.candidates[idx]?.title === '오르빗-A-전용장비' ? 0.95 : 0.01 }
    })
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: createDreamCandidateSelector({ client, gapMs: 0 }),
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return '{"operations":[]}'
      },
      waitMs: 10,
    })
    d.enqueue('room-a', { id: 't1', text: '내 전용 기기 점검했어', profile: 'agent-a', answerId: 'a1' })
    await d.flush('room-a')
    assert.equal(requests.length, 1)
    assert.ok(requests[0].input.includes('오르빗-A-전용장비'))
    assert.ok(!requests[0].input.includes('에이전트B-비공개-장비'), 'Agent B private title must never leak')
    assert.ok(!requests[0].input.includes('B전용별칭'), 'Agent B private alias must never leak')
    assert.ok(!requests[0].input.includes('무허가-깨진범위-대상'), 'malformed-scope title must never leak')
    assert.ok(!requests[0].input.includes('A-본문-내용'), 'raw body must never leak even for own Agent')
    const payload = parseDreamPromptPayload(prompts[0])
    assert.deepEqual(
      payload.ontology.nodes.map((n) => n.id),
      ['agent-a-own-subject'],
    )
  }

  // 2c. Provider off / unconfigured / null client / disallowed / egress denied / restricted secret input -> 0 external calls.
  const deniedCases = [
    {
      name: 'decision mode off',
      setup: () => {
        const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }), { mode: 'off' })
        return { selector: createDreamCandidateSelector({ client, gapMs: 0 }), requests }
      },
    },
    {
      name: 'decision key not configured',
      setup: () => {
        const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }), { configured: false })
        return { selector: createDreamCandidateSelector({ client, gapMs: 0 }), requests }
      },
    },
    {
      name: 'null client',
      setup: () => ({ selector: createDreamCandidateSelector({ client: null, gapMs: 0 }), requests: [] }),
    },
    {
      name: 'allowed() === false',
      setup: () => {
        const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }))
        return { selector: createDreamCandidateSelector({ client, gapMs: 0, allowed: () => false }), requests }
      },
    },
    {
      name: 'egress denies memory_page',
      setup: () => {
        const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }))
        const egress = createEgressGate(modelDataPermissions({ runActive: true }))
        return { selector: createDreamCandidateSelector({ client, gapMs: 0, egress }), requests }
      },
    },
    {
      name: 'restricted secret text',
      text: ['notify admin', 'example.invalid'].join('@'),
      setup: () => {
        const { client, requests } = makeGeminiMockClient(() => ({ type: 'noul', noul: 0.99 }))
        return { selector: createDreamCandidateSelector({ client, gapMs: 0 }), requests }
      },
    },
  ]
  for (const tc of deniedCases) {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const { selector, requests } = tc.setup()
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: selector,
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return '{"operations":[]}'
      },
      waitMs: 10,
    })
    d.enqueue('room-denied', { id: 't1', text: tc.text ?? '우리 주력 장비 점검하자', answerId: 'a1' })
    await d.flush('room-denied')
    assert.equal(requests.length, 0, `${tc.name}: must make 0 external calls`)
    const payload = parseDreamPromptPayload(prompts[0])
    assert.equal(payload.ontology.snapshots.length, 0, `${tc.name}: 0 candidates added`)
  }
})

test('O-6 acceptance 3: invalid IDs (out-of-permission or non-existent) and stale/expired sources produce 0 commits', async (t) => {
  const graphWithPrivate = structuredClone(seed)
  graphWithPrivate.nodes.push({
    id: 'agent-b-only-node',
    type: 'world_subject',
    label: 'B전용-대상',
    body: 'B전용-본문',
    summary: 'B전용-요약',
    layer: 'virtual',
    path: 'ontology/dream/agent-b-only-node.md',
    ontologyPath: 'dream/agent-b-only-node.md',
    aliases: [],
    relations: {},
    relationEdges: [],
    occurrences: [],
    referenceEdges: [],
    scope: { agentProfileId: 'agent-b' },
  })
  graphWithPrivate.nodeCount = graphWithPrivate.nodes.length

  // 3a. Selector returns out-of-permission Agent B ID + non-existent ID -> dropped by host, ops rejected, 0 commits.
  {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(graphWithPrivate)
    t.after(() => db.close())
    const directSlice = dreamSlice(db.readGraph(), [{ id: 't1', text: '주력 장비 점검하자' }], 'agent-a', {
      selectedIds: ['agent-b-only-node', 'nonexistent-subject-id'],
    })
    assert.equal(directSlice.nodes.length, 0, 'dreamSlice must drop out-of-permission and non-existent IDs')
    assert.equal(directSlice.snapshots.length, 0)

    const text = '오후 네 시에 주력 장비 점검하자'
    const prompts = []
    const d = createDream({
      store: () => db,
      candidateSelector: async ({ sourceHash }) => ({
        status: 'selected',
        selectedIds: ['agent-b-only-node', 'nonexistent-subject-id'],
        sourceHash,
      }),
      candidateSelection: true,
      engine: async (_run, p) => {
        prompts.push(p)
        return JSON.stringify({
          operations: [
            {
              kind: 'schedule',
              subjectId: 'agent-b-only-node',
              label: '점검',
              time: '오후 네 시',
              evidence: [{ turnId: 't1', quote: text, mood: 'statement' }],
            },
            {
              kind: 'schedule',
              subjectId: 'nonexistent-subject-id',
              label: '점검',
              time: '오후 네 시',
              evidence: [{ turnId: 't1', quote: text, mood: 'statement' }],
            },
          ],
        })
      },
      waitMs: 10,
    })
    d.enqueue('room-bad-id', { id: 't1', text, profile: 'agent-a', answerId: 'a1' })
    await d.flush('room-bad-id')
    const payload = parseDreamPromptPayload(prompts[0])
    assert.equal(payload.ontology.nodes.length, 0)
    assert.deepEqual(
      db.changeLog().map((r) => r.kind),
      ['dream_rejected', 'dream_rejected'],
    )
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule').length, 0)
  }

  // 3b. Selector returns expired/mismatched sourceHash -> stale_slice audit, engine never commits, 0 commits.
  {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const text = '오후 다섯 시에 주력 장비 점검하자'
    let engineCalls = 0
    const d = createDream({
      store: () => db,
      candidateSelector: async () => ({
        status: 'selected',
        selectedIds: ['snapshot.company_server.present'],
        sourceHash: '0'.repeat(64),
      }),
      candidateSelection: true,
      engine: async () => {
        engineCalls++
        return JSON.stringify({
          operations: [
            {
              kind: 'schedule',
              subjectId,
              label: '점검',
              time: '오후 다섯 시',
              evidence: [{ turnId: 't1', quote: text, mood: 'statement' }],
            },
          ],
        })
      },
      waitMs: 10,
    })
    d.enqueue('room-expired', { id: 't1', text, answerId: 'a1' })
    await d.flush('room-expired')
    assert.equal(engineCalls, 0, 'expired selector source must abort before running engine')
    assert.equal(db.changeLog().at(-1).kind, 'dream_failed')
    assert.equal(db.changeLog().at(-1).reason, 'stale_slice')
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule').length, 0)
  }

  // 3c. Source graph mutates while engine runs after candidate selection -> stale_slice on persistent drift, 0 commits.
  {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const text = '오후 여섯 시에 주력 장비 점검하자'
    let driftCount = 0
    const d = createDream({
      store: () => db,
      candidateSelector: async ({ sourceHash }) => ({
        status: 'selected',
        selectedIds: ['snapshot.company_server.present'],
        sourceHash,
      }),
      candidateSelection: true,
      engine: async () => {
        // Mutate the selected subject while engine is in flight so the snapshot slice expires before commit.
        driftCount++
        const driftText = `오후 ${driftCount}시에 회사 서버 백업`
        const turns = [{ id: 'drift-' + driftCount, text: driftText }]
        db.applyDream({
          op: {
            kind: 'schedule',
            subjectId,
            label: '백업-' + driftCount,
            time: `오후 ${driftCount}시`,
            evidence: [{ turnId: 'drift-' + driftCount, quote: driftText, mood: 'statement' }],
          },
          turns,
          freshIds: ['drift-' + driftCount],
          conversationId: 'other-room',
          profile: null,
          allowed: dreamSlice(db.readGraph(), turns, null),
        })
        return JSON.stringify({
          operations: [
            {
              kind: 'schedule',
              subjectId,
              label: '점검',
              time: '오후 여섯 시',
              evidence: [{ turnId: 't1', quote: text, mood: 'statement' }],
            },
          ],
        })
      },
      waitMs: 10,
    })
    d.enqueue('room-drift', { id: 't1', text, answerId: 'a1' })
    await d.flush('room-drift')
    assert.equal(driftCount, 2, 'retries once then stops on persistent stale slice')
    assert.equal(db.changeLog().at(-1).kind, 'dream_failed')
    assert.equal(db.changeLog().at(-1).reason, 'stale_slice')
    assert.equal(
      db.readGraph().nodes.filter((n) => n.type === 'schedule' && n.label === '점검').length,
      0,
      'stale turn must commit 0 records',
    )
  }

  // 3d. Source graph mutates while candidateSelector is awaiting -> stale_slice on persistent drift, engine never runs, 0 commits.
  {
    const db = openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    t.after(() => db.close())
    const text = '오후 일곱 시에 주력 장비 점검하자'
    let selectCalls = 0
    let engineCalls = 0
    const d = createDream({
      store: () => db,
      candidateSelector: async ({ sourceHash }) => {
        selectCalls++
        const driftText = `오후 ${selectCalls}시에 회사 서버 확인`
        const turns = [{ id: 'sel-drift-' + selectCalls, text: driftText }]
        db.applyDream({
          op: {
            kind: 'schedule',
            subjectId,
            label: '확인-' + selectCalls,
            time: `오후 ${selectCalls}시`,
            evidence: [{ turnId: 'sel-drift-' + selectCalls, quote: driftText, mood: 'statement' }],
          },
          turns,
          freshIds: ['sel-drift-' + selectCalls],
          conversationId: 'other-room',
          profile: null,
          allowed: dreamSlice(db.readGraph(), turns, null),
        })
        return {
          status: 'selected',
          selectedIds: ['snapshot.company_server.present'],
          sourceHash,
        }
      },
      candidateSelection: true,
      engine: async () => {
        engineCalls++
        return JSON.stringify({
          operations: [
            {
              kind: 'schedule',
              subjectId,
              label: '점검',
              time: '오후 일곱 시',
              evidence: [{ turnId: 't1', quote: text, mood: 'statement' }],
            },
          ],
        })
      },
      waitMs: 10,
    })
    d.enqueue('room-sel-drift', { id: 't1', text, answerId: 'a1' })
    await d.flush('room-sel-drift')
    assert.equal(selectCalls, 2)
    assert.equal(engineCalls, 0, 'in-flight graph drift during candidate selection must abort before engine')
    assert.equal(db.changeLog().at(-1).kind, 'dream_failed')
    assert.equal(db.changeLog().at(-1).reason, 'stale_slice')
    assert.equal(db.readGraph().nodes.filter((n) => n.type === 'schedule' && n.label === '점검').length, 0)
  }
})

test('O-6 acceptance 4: off-path byte identity (git show base commit B vs pinned candidate SHA) for Dream prompts and ledger', async (t) => {
  if (/^0+$/.test(O6_CANDIDATE_COMMIT)) return t.skip('O6_CANDIDATE_COMMIT is pinned in stage-2 commit')
  assert.match(O6_BASE_COMMIT, /^[0-9a-f]{40}$/)
  assert.match(O6_CANDIDATE_COMMIT, /^[0-9a-f]{40}$/)
  assert.notEqual(O6_CANDIDATE_COMMIT, O6_BASE_COMMIT)

  const gitShow = (ref, rel) =>
    execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
      cwd: O6_REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
    })

  try {
    gitShow(O6_BASE_COMMIT, 'helper/egdesk-membrain-dream.mjs')
    gitShow(O6_CANDIDATE_COMMIT, 'helper/egdesk-membrain-dream.mjs')
  } catch (error) {
    if (error?.code === 'EGUARD') return t.skip('Git subprocess prohibited by the process-free gate')
    throw error
  }

  const files = [
    'helper/egdesk-membrain-dream.mjs',
    'helper/egdesk-' + 'membrain-dream-schema.mjs',
    'helper/egdesk-membrain-dream-gate.mjs',
    'helper/egdesk-' + 'membrain-dream-evidence.mjs',
    'helper/egdesk-' + 'ontology-agent-scope.mjs',
    'helper/egdesk-ontology-store.mjs',
    'helper/egdesk-ontology-seed-plan.mjs',
    'helper/egdesk-ontology-seed-scope.mjs',
    'helper/egdesk-private-files.mjs',
    'helper/egdesk-sqlite-runtime.mjs',
    'helper/egdesk-secret-mask.mjs',
    'helper/egdesk-decision-client.mjs',
    'helper/egdesk-decision-gemini.mjs',
    'helper/egdesk-upper-bundle.mjs',
  ]

  const workDir = mkdtempSync(path.join(O6_TMP_ROOT, 'o6-dream-off-'))
  t.after(() => rmSync(workDir, { recursive: true, force: true }))

  function materialize(ref, label) {
    const dir = path.join(workDir, label)
    for (const rel of files) {
      const dest = path.join(dir, rel)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, gitShow(ref, rel), 'utf8')
    }
    return dir
  }

  async function runOffScenario(sideDir, extraOpts = {}) {
    const storeMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-ontology-store.mjs')))
    const dreamMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-membrain-dream.mjs')))
    const gateMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-membrain-dream-gate.mjs')))
    const decMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-decision-client.mjs')))
    const upMod = await import(pathToFileURL(path.join(sideDir, 'helper/egdesk-upper-bundle.mjs')))

    const db = storeMod.openOntologyStore({ dbPath: ':memory:' })
    db.importGraph(seed)
    try {
      const prompts = []
      const gateBodies = []
      const provider = decMod.createDecisionClient({
        provider: 'gemini',
        getApiKey: () => 'fixture-key-never-sent',
        fetchImpl: async (_url, init) => {
          gateBodies.push(init.body)
          const body = JSON.parse(init.body)
          const [qName] = Object.keys(body.questions)
          const noul = qName === 'dream_gate_report' ? 1 : 0
          return Response.json({ answers: { [qName]: { type: 'noul', noul } } })
        },
      })
      const client = upMod.modeGatedClient(provider, { mode: () => 'on', configured: () => true })
      const turnsPlan = [
        {
          id: 't1',
          text: '맥북 서버 메모리는 지금 32GB야',
          answerId: 'a1',
          ops: [
            {
              kind: 'fact',
              subjectId,
              snapshotId: 'company-server@present',
              timeSlice: 'present',
              occurrenceId: 'present.server.computer.macbook.ram',
              attribute: 'capacity',
              value: '32GB',
              evidence: [{ turnId: 't1', quote: '맥북 서버 메모리는 지금 32GB야', mood: 'statement' }],
            },
          ],
        },
        {
          id: 't2',
          text: '오후 세 시에 우리 주력 장비 정기 점검하자',
          answerId: 'a2',
          ops: [
            {
              kind: 'schedule',
              subjectId,
              label: '정기 점검',
              time: '오후 세 시',
              evidence: [{ turnId: 't2', quote: '오후 세 시에 우리 주력 장비 정기 점검하자', mood: 'statement' }],
            },
          ],
        },
        {
          id: 't3',
          text: '네뷸라 단말 전원은 220V야',
          answerId: 'a3',
          ops: [
            {
              kind: 'world_observation',
              temporalBasis: 'ongoing',
              topic: '네뷸라 단말',
              statement: '네뷸라 단말 전원은 220V야',
              timeSlice: 'present',
              layer: 'physical',
              evidence: [{ turnId: 't3', quote: '네뷸라 단말 전원은 220V야', mood: 'statement' }],
            },
          ],
        },
      ]
      let step = 0
      const dream = dreamMod.createDream({
        store: () => db,
        gate: gateMod.createDreamGate({ client, gapMs: 0 }),
        engine: async (_run, prompt) => {
          prompts.push(prompt)
          return JSON.stringify({ reportedScopes: [], operations: turnsPlan[step++].ops })
        },
        waitMs: 10,
        ...extraOpts,
      })
      for (const turn of turnsPlan) {
        dream.enqueue('c-off', { id: turn.id, text: turn.text, answerId: turn.answerId })
        await dream.flush('c-off')
      }
      const normalize = (v) =>
        JSON.stringify(v)
          .replace(/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z/g, 'TIME')
          .replace(/"changeId":"chg-[0-9a-f]{20}"/g, '"changeId":"chg-AUDIT"')
      return {
        prompts,
        gateBodies,
        changeLogJson: normalize(db.changeLog()),
        graphJson: normalize(db.readGraph()),
      }
    } finally {
      db.close()
    }
  }

  const baseDir = materialize(O6_BASE_COMMIT, 'base')
  const candDir = materialize(O6_CANDIDATE_COMMIT, 'cand')
  const baseOut = await runOffScenario(baseDir)
  const candDefaultOut = await runOffScenario(candDir)
  const candExplicitOffOut = await runOffScenario(candDir, { candidateSelection: false })

  assert.equal(baseOut.prompts.length, 3)
  for (const [label, candOut] of [
    ['default-omitted', candDefaultOut],
    ['explicit-false', candExplicitOffOut],
  ]) {
    assert.equal(candOut.prompts.length, baseOut.prompts.length, `${label}: prompt count`)
    for (let i = 0; i < baseOut.prompts.length; i++) {
      assert.equal(
        Buffer.compare(Buffer.from(candOut.prompts[i], 'utf8'), Buffer.from(baseOut.prompts[i], 'utf8')),
        0,
        `${label}: prompt #${i} must be byte-identical to base commit B`,
      )
    }
    assert.deepEqual(candOut.gateBodies, baseOut.gateBodies, `${label}: gate request bodies must be byte-identical`)
    assert.equal(
      Buffer.compare(Buffer.from(candOut.changeLogJson, 'utf8'), Buffer.from(baseOut.changeLogJson, 'utf8')),
      0,
      `${label}: ledger changeLog must be byte-identical to base commit B`,
    )
    assert.equal(
      Buffer.compare(Buffer.from(candOut.graphJson, 'utf8'), Buffer.from(baseOut.graphJson, 'utf8')),
      0,
      `${label}: ontology graph must be byte-identical to base commit B`,
    )
  }
})

test('P15 Dream: a later automatic fact cannot reintroduce a prohibited value with a different ID', async t => {
  const { send, db } = fixture(t), msg = '맥북 서버 메모리는 지금 32GB야', op = { kind: 'fact', ...present, attribute: 'capacity', value: '32GB' }
  const row = await send(msg, [op]); assert.equal(row.kind, 'dream_fact')
  const fact = row.added.find(a => a.record?.type === 'fact').record
  db.applyMemoryForbid({ factId: fact.id })
  const again = await send(msg, [op])
  assert.equal(again.kind, 'dream_rejected'); assert.equal(again.reason, 'prohibited')
  assert.ok(!JSON.stringify(again).includes('32GB')); assert.ok(!db.readGraph().nodes.some(n => n.type === 'fact' && n.value === '32GB'))
})
