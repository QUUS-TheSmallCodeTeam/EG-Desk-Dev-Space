// Round l 6th pass (L144): branch options + inside question for the part question (EGDESK_MEMBRAIN_STRUCTURE_QUESTION) and the dropped question (EGDESK_MEMBRAIN_REPLACE); compare frame.
import test from 'node:test'
import assert from 'node:assert/strict'
import { planStructureChange } from './egdesk-membrain-ontology.mjs'
import { readReplaced } from './egdesk-membrain-create.mjs'
import { parseCombos, expandCombos, dryRun, runComparison, formatScenarioTable, oracleClient, dryAnswerClient } from './egdesk-decision-compare.mjs'
import { LIVE_DROPPED_SCENARIOS as LIVE_DROPPED } from './egdesk-decision-compare-scenarios.mjs'
const LIVE_DROPPED_SCENARIOS = LIVE_DROPPED.map(item => ({ ...item, subject: 'srv' }))
import { branchView } from './egdesk-membrain-branch.mjs'

const node = (id, label, extra = {}) => ({ id, label, layer: 'architecture', type: 'hw', summary: `${label} s`, aliases: [], ...extra })
const occ = (snapshotId, refId, parentRef, conceptId, label, relation = 'contains') => ({ snapshotId, refId, parentRef, conceptId, label, relation })
const graph = {
  nodes: [node('server', '회사 서버'), node('computer', '컴퓨터'), node('macbook', 'MacBook', { aliases: ['맥북'] }), node('rack', '서버랙'), node('cpu', 'CPU'), node('disk', 'Disk'), node('ram', 'RAM'), node('macos', 'macOS'), node('nas', 'NAS')],
  snapshots: [{ snapshotId: 'srv@future', subjectId: 'srv', timeSlice: 'future', status: 'planned', label: '회사 서버 · 미래' }, { snapshotId: 'srv@present', subjectId: 'srv', timeSlice: 'present', status: 'observed', label: '회사 서버 · 현재' }],
  occurrences: [
    occ('srv@future', 'f', null, 'server', '회사 서버'), occ('srv@future', 'f.c', 'f', 'computer', '컴퓨터'), occ('srv@future', 'f.c.r', 'f.c', 'rack', '서버랙'),
    occ('srv@future', 'f.c.r.cpu', 'f.c.r', 'cpu', 'CPU'), occ('srv@future', 'f.c.r.ram', 'f.c.r', 'ram', 'RAM'), occ('srv@future', 'f.c.r.disk', 'f.c.r', 'disk', 'Disk'),
    occ('srv@present', 'p', null, 'server', '회사 서버'), occ('srv@present', 'p.c', 'p', 'computer', '컴퓨터'), occ('srv@present', 'p.c.m', 'p.c', 'macbook', 'MacBook'),
    occ('srv@present', 'p.c.m.cpu', 'p.c.m', 'cpu', 'CPU'), occ('srv@present', 'p.c.m.ram', 'p.c.m', 'ram', 'RAM'), occ('srv@present', 'p.c.m.os', 'p.c.m', 'macos', 'macOS'),
  ],
}
const msg = '서버 랙 말고 NAS로 가기로 했어.'
const probs = (values, top) => [top, ...values.filter(v => v !== top)].map((v, i) => ({ value: v, probability: v === top ? 0.9 : 0.1 / Math.max(1, values.length - 1) }))
// a client answering each question by name from a table (value or a function of the choices); logs requests
const table = (answers, log = []) => ({ log, client: { async decide(request) {
  log.push(request)
  const out = Object.create(null)
  for (const q of request.questions) {
    const wanted = typeof answers[q.name] === 'function' ? answers[q.name](q) : answers[q.name]
    const values = q.choices.map(c => c.value)
    const top = values.includes(wanted) ? wanted : values[0]
    out[q.name] = { type: 'choice', choice: top, confidence: 0.9, probabilities: probs(values, top) }
  }
  return { answers: out, usage: {} }
} } })
const whole = q => q.choices.find(c => c.value.startsWith('All of "')).value
const planArgs = extra => ({ graph, snapshotId: 'srv@future', planTitle: '회사 서버 · 미래', message: msg, ...extra })

test('branchView: branches are the parts under the root and the parts with parts below; aliases and names below', () => {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]))
  const occs = graph.occurrences.filter(o => o.snapshotId === 'srv@present')
  const view = branchView(occs, nodes, o => o.label)
  assert.deepEqual(view.branches.map(b => b.occurrence.label), ['컴퓨터', 'MacBook'])
  assert.deepEqual(view.branches[1].below.map(o => o.label), ['CPU', 'RAM', 'macOS'])
  assert.deepEqual(view.aliasesOf(occs.find(o => o.label === 'MacBook')), ['맥북'])
})

test('part question on: options are the branches only (leaves named in the branch text, max 5, aliases)', async () => {
  const t = table({ plan_part: '서버랙', plan_part_inside: whole })
  await planStructureChange(planArgs({ client: t.client, structureQuestion: true }))
  const q = t.log[0].questions[0]
  assert.deepEqual(q.choices.map(c => c.value), ['해당 없음', '컴퓨터', '서버랙'])
  assert.match(q.choices[2].description, /Holds: CPU, RAM, Disk; they change with it\./)
  assert.match(q.choices[1].description, /Holds: 서버랙, CPU, RAM, Disk;/)
  const many = { ...graph, nodes: [...graph.nodes, ...['a', 'b', 'c', 'd'].map(x => node(x, `L${x}`))], occurrences: [...graph.occurrences, ...['a', 'b', 'c', 'd'].map(x => occ('srv@future', `f.c.r.${x}`, 'f.c.r', x, `L${x}`))] }
  const t2 = table({ plan_part: '서버랙', plan_part_inside: whole })
  await planStructureChange({ ...planArgs({ client: t2.client, structureQuestion: true }), graph: many })
  assert.match(t2.log[0].questions[0].choices[2].description, /Holds: CPU, RAM, Disk, La, Lb and 2 more;/)
})

test('part question on: a branch with parts below gets the inside question; whole branch = the branch is the part', async () => {
  const t = table({ plan_part: '서버랙', plan_part_inside: whole, replacement: '없음(새 개념)' })
  const out = await planStructureChange(planArgs({ client: t.client, structureQuestion: true }))
  assert.deepEqual(t.log.map(r => r.questions[0].name), ['plan_part', 'plan_part_inside', 'replacement'])
  const inside = t.log[1].questions[0]
  assert.deepEqual(inside.choices.map(c => c.value), ['All of "서버랙"', 'CPU', 'RAM', 'Disk'])
  assert.equal(out.status, 'structure'); assert.equal(out.structure.from, '서버랙'); assert.equal(out.structure.to, null)
  assert.equal(out.receipt.inside.state, 'accepted')
})

test('part question on: a part inside is taken when the inside answer names it; an unsure inside answer proposes nothing', async () => {
  const t = table({ plan_part: '서버랙', plan_part_inside: 'RAM', replacement: '없음(새 개념)' })
  const out = await planStructureChange(planArgs({ client: t.client, structureQuestion: true }))
  assert.equal(out.structure.from, 'RAM'); assert.equal(out.structure.refId, 'f.c.r.ram')
  const unsure = { log: [], client: { async decide(request) { unsure.log.push(request); const q = request.questions[0]; const values = q.choices.map(c => c.value); const unsureAnswer = q.name === 'plan_part_inside'
    return { answers: { [q.name]: { type: 'choice', choice: values[0], confidence: unsureAnswer ? 0.4 : 0.95, probabilities: values.map((v, i) => ({ value: v, probability: unsureAnswer ? 0.4 - i * 0.01 : (v === '서버랙' ? 0.95 : 0.01) })).sort((p, q) => q.probability - p.probability) } }, usage: {} } } } }
  unsure.client.decide = unsure.client.decide.bind(unsure.client)
  const out2 = await planStructureChange(planArgs({ client: { async decide(r) { const a = await unsure.client.decide(r); if (r.questions[0].name === 'plan_part') { const v = r.questions[0].choices.map(c => c.value); a.answers.plan_part = { type: 'choice', choice: '서버랙', confidence: 0.95, probabilities: v.map(x => ({ value: x, probability: x === '서버랙' ? 0.95 : 0.01 })).sort((p, q) => q.probability - p.probability) } } return a } }, structureQuestion: true }))
  assert.equal(out2.status, 'uncertain'); assert.equal(out2.receipt.inside.state, 'uncertain')
})

test('part question off: flat options and no inside question (bytes of the request list unchanged by the new code)', async () => {
  const t = table({ plan_part: '서버랙' })
  await planStructureChange(planArgs({ client: t.client }))
  assert.equal(t.log[0].questions[0].choices.length, 1 + 5)
  assert.ok(!t.log.some(r => r.questions[0].name === 'plan_part_inside'))
  const a = table({ plan_part: 'CPU' }), b = table({ plan_part: 'CPU' })
  await planStructureChange(planArgs({ client: a.client })); await planStructureChange(planArgs({ client: b.client, structureQuestion: false }))
  assert.equal(JSON.stringify(a.log), JSON.stringify(b.log))
})

const drop = extra => readReplaced({ graph, subjectId: 'srv', message: '우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가.', ...extra })

test('dropped question: branch options (aliases, names below) then inside; the MacBook branch is dropped with everything below', async () => {
  const t = table({ membrain_create_dropped: 'MacBook', membrain_create_dropped_inside: whole })
  const out = await drop({ client: t.client, branch: true })
  assert.deepEqual(t.log[0].questions[0].choices.map(c => c.value), ['빠지는 것 없음', '컴퓨터', 'MacBook'])
  assert.match(t.log[0].questions[0].choices[2].description, /Holds: CPU, RAM, macOS; they change with it\. Also called: 맥북\./)
  assert.deepEqual(t.log.map(r => r.questions[0].name), ['membrain_create_dropped', 'membrain_create_dropped_inside'])
  assert.deepEqual([out.drop.label, out.drop.below], ['MacBook', 3])
})

test('dropped question: none stays none (no second question); a part inside drops only it; unsure inside drops nothing', async () => {
  const none = table({})
  const a = await drop({ client: none.client, branch: true })
  assert.equal(a.drop, null); assert.equal(none.log.length, 1)
  const ram = table({ membrain_create_dropped: 'MacBook', membrain_create_dropped_inside: 'RAM' })
  const b = await drop({ client: ram.client, branch: true })
  assert.deepEqual([b.drop.label, b.drop.below], ['RAM', 0])
  const flat = { async decide(r) { const q = r.questions[0]; const v = q.choices.map(c => c.value); const low = q.name.endsWith('_inside'); return { answers: { [q.name]: { type: 'choice', choice: low ? v[0] : 'MacBook', confidence: low ? 0.3 : 0.95, probabilities: v.map((x, i) => ({ value: x, probability: low ? 0.3 - i * 0.01 : (x === 'MacBook' ? 0.95 : 0.01) })).sort((p, q) => q.probability - p.probability) } }, usage: {} } } }
  const c = await drop({ client: flat, branch: true })
  assert.equal(c.drop, null); assert.equal(c.receipt.inside.state, 'uncertain')
})

test('dropped question off (branch false): the flat list of L141 stays', async () => {
  const t = table({ membrain_create_dropped: 'MacBook' })
  const out = await drop({ client: t.client })
  assert.equal(t.log[0].questions[0].choices.length, 1 + 5)
  assert.equal(t.log.length, 1); assert.equal(out.drop.label, 'MacBook')
  const x = table({ membrain_create_dropped: 'CPU' }), y = table({ membrain_create_dropped: 'CPU' })
  await drop({ client: x.client }); await drop({ client: y.client, branch: false })
  assert.equal(JSON.stringify(x.log), JSON.stringify(y.log))
})

test('compare: replace combos parse; replace reaches the dropped task; the table shows the top 3 options', async () => {
  assert.deepEqual(parseCombos('default,replace,q-sq-replace'), ['default', 'replace', 'q-sq-replace'])
  const out = Object.fromEntries(expandCombos([{ name: 'g' }], { combos: ['replace', 'q-sq-replace', 'sq'] }).map(p => [p.combo, p]))
  assert.deepEqual([out.replace.replace, out.replace.structureQuestion, out.replace.planQuestion], [true, undefined, undefined])
  assert.deepEqual([out['q-sq-replace'].replace, out['q-sq-replace'].structureQuestion, out['q-sq-replace'].planQuestion], [true, true, true])
  assert.equal(out.sq.replace, undefined)
  const sent = []
  const watch = { async decide(r) { sent.push(r.questions[0].name); return oracleClient(LIVE_DROPPED_SCENARIOS).decide(r) } }
  const run = await runComparison({ providers: expandCombos([{ name: 'o', client: watch }], { combos: ['default', 'replace'] }), graph, scenarios: LIVE_DROPPED_SCENARIOS, variants: ['orig', 'rev'] })
  const recs = run.records.filter(r => r.task === 'dropped')
  assert.equal(recs.length, 8)
  assert.ok(recs.every(r => r.correct === true), JSON.stringify(recs.map(r => [r.scenario, r.provider, r.decision, r.correct])))
  assert.ok(sent.includes('membrain_create_dropped_inside'))
  const lines = formatScenarioTable(run)
  const row = lines.find(l => l.startsWith('R1/orig 선택지'))
  assert.ok(row && /membrain_create_dropped: MacBook 0\.99/.test(row), lines.join('\n'))
  assert.ok(lines.some(l => l.startsWith('R1/orig ') && /drop:MacBook/.test(l) && /O$/.test(l.trimEnd())), lines.join('\n'))
})

test('compare: S2 structure under sq-replace is right through the inside question; dry builds the dropped requests', async () => {
  const run = await runComparison({ providers: expandCombos([{ name: 'o', client: oracleClient([{ id: 'S2', graph: 'seed', message: msg, tasks: ['transition'], expect: { transition: { status: ['needs_reasoning'], itemId: 'ontology-snapshot:srv@future' }, structure: { from: '서버랙', to: null } } }]) }], { combos: ['q-sq'] }), graph,
    scenarios: [{ id: 'S2', graph: 'seed', message: msg, tasks: ['transition'], expect: { transition: { status: ['needs_reasoning'], itemId: 'ontology-snapshot:srv@future' }, structure: { from: '서버랙', to: null } } }], variants: ['orig'] })
  const st = run.records.find(r => r.task === 'structure')
  assert.ok(st && st.correct === true && st.inside, JSON.stringify(st))
  assert.ok(Object.keys(st.top).includes('plan_part_inside'))
  const dry = await dryRun({ graph, scenarios: LIVE_DROPPED_SCENARIOS, combos: ['default', 'replace'], variants: ['orig'] })
  const by = Object.fromEntries(dry.byGroup.filter(g => g.scenario === 'R1').map(g => [g.combo, g.requests]))
  assert.deepEqual(by, { default: 1, replace: 2 })
})

// L146: the real-window input (flat list, earlier messages given): the dropped call carries the Message and the parts only, as measured; planCreate is flat unless replaceBranch.
import { planCreate } from './egdesk-membrain-create.mjs'
test('L146 planCreate replace: flat dropped question without earlier lines; MacBook is proposed to drop, an add message drops nothing; replaceBranch opts into branches', async () => {
  const recent = ['회사 서버 NAS로 옮기는 거 끝났어. 맥북은 이제 안 써.']
  const run = async (message, dropped, extra = {}) => {
    const log = []
    const client = { async decide(request) {
      log.push(request)
      const out = Object.create(null)
      for (const q of request.questions) {
        const values = q.choices.map(c => c.value)
        const top = q.name === 'statement' ? 'present' : q.name === 'subject' ? values.find(v => v.includes('회사 서버')) : q.name === 'membrain_create_dropped' ? dropped : values[0]
        out[q.name] = { type: 'choice', choice: top, confidence: 0.9, probabilities: probs(values, top) }
      }
      return { answers: out, usage: {} } } }
    return { found: await planCreate({ graph, message, client, recent, replace: true, ...extra }), log }
  }
  const a = await run('우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가.', 'MacBook')
  assert.equal(a.found.status, 'create'); assert.equal(a.found.create.drop.label, 'MacBook'); assert.equal(a.found.create.drop.below, 3)
  const dq = a.log.find(r => r.questions[0].name === 'membrain_create_dropped')
  assert.equal(dq.questions[0].choices.length, 1 + 5); assert.doesNotMatch(dq.input, /Earlier messages/); assert.doesNotMatch(dq.questions[0].description ?? dq.questions[0].prompt ?? '', /earlier messages/)
  assert.match(a.log[0].input, /Earlier messages/, 'the statement and subject call keep the earlier lines')
  const b = await run('우리 회사 서버 메모리를 64GB로 늘렸어.', '빠지는 것 없음')
  assert.equal(b.found.status, 'create'); assert.equal(b.found.create.drop, undefined)
  const c = await run('우리 회사 서버는 이제 맥북 대신 NAS 한 대로 돌아가.', 'MacBook', { replaceBranch: true })
  assert.deepEqual(c.log.find(r => r.questions[0].name === 'membrain_create_dropped').questions[0].choices.map(x => x.value), ['빠지는 것 없음', '컴퓨터', 'MacBook'])
})
