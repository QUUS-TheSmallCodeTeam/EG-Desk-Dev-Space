import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { createDream } from './egdesk-membrain-dream.mjs'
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
