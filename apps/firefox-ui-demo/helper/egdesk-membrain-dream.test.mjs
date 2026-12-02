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
      fn = async () => ops.map((o) => ({ evidence: [{ turnId: id, quote: text }], ...o }))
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
test('present machine disk and anaphoric RAM; exact prior only', async (t) => {
  const { send, db } = fixture(t)
  await send('회사 서버에는 2TB짜리 디스크가 두 개 있어', [
    {
      kind: 'fact',
      ...present,
      occurrenceId: present.occurrenceId.replace('ram', 'disk'),
      attribute: 'disk',
      value: '2TB짜리 디스크가 두 개',
    },
  ])
  const row = await send('그 서버 메모리는 지금 32GB야', [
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
  assert.equal(rec.snapshotId, undefined)
  assert.deepEqual(
    db.changeLog().map((r) => r.kind),
    ['dream_source_statement', 'dream_rejected'],
  )
  await send('회사 서버 RAM 32GB', [
    { kind: 'world_observation', topic: 'RAM', statement: 'RAM 32GB', timeSlice: 'present', layer: 'physical' },
  ])
  assert.equal(db.changeLog().at(-1).reason, 'use_scoped_fact')
  assert.equal(db.readGraph().nodes.filter((n) => n.type === 'fact' && n.value === '32GB').length, 0)
})

test('an explicit new setup gets its own subject and named parts; later facts reuse that subject without a snapshot', async (t) => {
  const { send, db } = fixture(t),
    base = { kind: 'world_observation', topic: 'bench', timeSlice: 'present', layer: 'physical' }
  await send('bench uses a meter and a clamp', [
    { ...base, parts: ['meter', 'clamp'], statement: 'uses a meter and a clamp' },
  ])
  await send('bench runs nightly', [{ ...base, statement: 'runs nightly' }])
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
