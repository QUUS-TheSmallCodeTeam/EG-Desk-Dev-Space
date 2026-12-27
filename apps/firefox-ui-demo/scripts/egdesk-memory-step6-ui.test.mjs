import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { UPKEEP_LOG_KINDS, windowLogRevert } from '../helper/egdesk-ontology-window-log.mjs'
import { HOUR, memoryWindow, replace, settle, world } from './egdesk-memory-step6.support.mjs'

// 기억·위키 6걸음, 화면 쪽. 진짜 창 코드를 가짜 문서와 가짜 브리지로 돌린다. 떠 있는 앱, 모델, 창에는 닿지 않는다.
const read = rel => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const zoneSource = read('overlay/resources/surface/EGDeskSurfaceOntology.mjs')
const block = zoneSource.split('// window-log:begin')[1].split('// window-log:end')[0]
const L = new Function(`${block}\nreturn { ONTOLOGY_WINDOW_LOG_TEXT, windowLogRows, windowLogSlotOf }`)()
const NOW = Date.UTC(2026, 11, 26, 3, 0), MIN = 60_000
const ago = ms => new Date(NOW - ms).toISOString()

// ---- 1. 창 로그 3칸과 상태 표식 ----
const fact = (id, value, extra = {}) => ({ id, label: '메모', type: 'fact', layer: 'virtual', about: 'daehan', value, summary: value, ...extra })
const upkeep = (kind, extra = {}) => ({ kind, provenance: { source: 'memory-upkeep', auto: true, ...extra.provenance }, changes: [], ...extra, ...(extra.provenance ? { provenance: { source: 'memory-upkeep', auto: true, ...extra.provenance } } : {}) })
const putAway = (id, kind, at, more = {}) => upkeep(kind, { changeId: `up-${id}`, at, changes: [{ collection: 'nodes', key: id, before: {}, after: { status: kind === 'expire_overdue' ? 'expired' : 'shelved' } }], ...more })
const added = node => [{ collection: 'nodes', key: node.id, record: node }, { collection: 'edges', key: `${node.id}:about:daehan`, record: { source: node.id, target: 'daehan', relation: 'about' } }]
const note = (node, changeId, at, provenance = {}) => ({ changeId, at, kind: 'fact_note', aboutConceptId: 'daehan', provenance: { roomName: '거래처 방', ...provenance }, changes: [], added: added(node) })
const about = node => ({ id: `${node.id}:about:daehan`, source: node.id, target: 'daehan', relation: 'about' })
function graphOf(facts, membrainLog, extra = {}) {
  return { schemaVersion: 3, windowLog: true, nodes: [{ id: 'daehan', label: '대한물산', type: 'concept_handle', layer: 'virtual' }, ...facts], edges: facts.map(about), snapshots: [], occurrences: [], referenceEdges: [], membrainLog, ...extra }
}
const slotRows = [
  { kind: 'place_topics' }, { kind: 'place_sync', provenance: { source: 'memory-upkeep', auto: true } }, ...[...UPKEEP_LOG_KINDS].map(kind => ({ kind })),
  { kind: 'fact_note' }, { kind: 'fact_note', provenance: { source: 'memory-upkeep', auto: true } }, { kind: 'fact_note', provenance: { source: 'memory-upkeep', auto: false } }, { kind: 'fact_note', provenance: { source: 'memory-upkeep' } },
  { kind: 'memory_restore', provenance: { source: 'memory-upkeep', auto: false } }, { kind: 'person_edit', provenance: { auto: true } }, { kind: 'fact_note', provenance: null }, {},
]
/** The slot of a row as the bridge sees it, asked through what it does: the row can be taken back beside a newest row of each other slot. */
function bridgeSlot(row) {
  const others = { place: { changeId: 'place', kind: 'place_sync' }, upkeep: { changeId: 'upkeep', kind: 'memory_shelve' }, own: { changeId: 'own', kind: 'person_edit' } }
  return Object.keys(others).find(slot => windowLogRevert({ store: { changeLog: () => [{ changeId: 'row', ...row }, others[slot]], revertChange: () => ({}) }, changeId: 'row' }).reason === 'not_latest')
}

test('창 로그의 칸은 브리지와 화면 두 곳이 모두 같게 나눈다: 장소, 뒤에서 한 정리, 그 밖', () => {
  for (const row of slotRows) {
    const slot = bridgeSlot(row)
    assert.ok(slot, JSON.stringify(row))
    assert.equal(L.windowLogSlotOf(row), slot, `기억 기록: ${JSON.stringify(row)}`)
    assert.equal(MapV2.ontologyLogSlotOf(row), slot, `기억 지도: ${JSON.stringify(row)}`)
  }
  assert.deepEqual([...MapV2.UPKEEP_LOG_KINDS].sort(), [...UPKEEP_LOG_KINDS].sort())
})

test('뒤에서 정리해도 대표님이 방금 고친 것의 되돌리기는 남아 있고, 정리한 것과 장소도 저마다 하나씩 되돌릴 수 있다', () => {
  const mine = fact('f-mine', '담당자는 세 명이에요'), older = fact('f-old', '결제 조건은 30일이에요', { supersededBy: 'f-new', supersededSource: 'memory-upkeep' }), next = fact('f-new', '결제 조건은 45일이에요'), gone = fact('f-gone', '할인은 1월 1일까지예요', { status: 'expired', expiredAt: ago(9 * MIN) })
  const graph = graphOf([mine, older, next, gone], [
    note(mine, 'mine', ago(20 * MIN)), { changeId: 'place', at: ago(15 * MIN), kind: 'place_topics', subjectId: 'daehan', provenance: { source: 'place_topics' }, changes: [] },
    putAway('f-gone', 'expire_overdue', ago(9 * MIN)), note(next, 'swap', ago(5 * MIN), { source: 'memory-upkeep', auto: true, conflict: 'replace' }),
  ])
  const world = MapV2.buildOntologyWorldModel(graph, { now: NOW })
  assert.deepEqual(world.logs.filter(row => row.canRevert).map(row => row.changeId), ['swap', 'place', 'mine'])
  assert.deepEqual(L.windowLogRows(graph, NOW).filter(row => row.canRevert).map(row => row.changeId), ['swap', 'place', 'mine'])
  const off = { ...graph, windowLog: undefined }
  assert.equal([...MapV2.buildOntologyWorldModel(off, { now: NOW }).logs, ...L.windowLogRows(off, NOW)].some(row => row.canRevert), false)
})

test('뒤에서 한 정리가 많아도 기억 기록의 여덟 줄 밖으로 대표님의 되돌리기가 밀려나지 않는다', () => {
  const mine = fact('f-mine', '담당자는 세 명이에요'), many = Array.from({ length: 12 }, (_, i) => fact(`f-${i}`, `중복 ${i}`, { status: 'shelved', shelvedAt: ago(MIN) }))
  const graph = graphOf([mine, ...many], [note(mine, 'mine', ago(60 * MIN)), ...many.map((node, i) => putAway(node.id, 'memory_shelve', ago((20 - i) * MIN)))])
  const rows = L.windowLogRows(graph, NOW)
  assert.equal(rows.length, 8)
  assert.equal(rows.at(-1).changeId, 'mine')
  assert.deepEqual(rows.filter(row => row.canRevert).map(row => row.changeId), ['up-f-11', 'mine'])
})

test('정리한 기록은 무엇을 왜 했는지 우리말로 읽히고, 안쪽에서 쓰는 낱말은 나오지 않는다', () => {
  const gone = fact('f-gone', '할인은 1월 1일까지예요', { status: 'expired', expiredAt: ago(MIN) }), twin = fact('f-twin', '담당자는 세 명이에요', { status: 'shelved', shelvedAt: ago(MIN) }), back = fact('f-back', '부산에 있어요'), other = fact('f-other', '서울에 있어요')
  const graph = graphOf([gone, twin, back, other], [
    putAway('f-gone', 'expire_overdue', ago(9 * MIN)), putAway('f-twin', 'memory_shelve', ago(8 * MIN), { reason: 'duplicate' }),
    putAway('f-back', 'memory_restore', ago(7 * MIN), { reason: 'expiry_taken_back' }),
    upkeep('memory_disagreement', { changeId: 'up-pair', at: ago(6 * MIN), aboutConceptId: 'daehan', added: [{ collection: 'edges', key: 'pair', record: { id: 'pair', source: 'f-back', target: 'f-other', relation: 'contradicts' } }] }),
  ])
  const labels = { 'up-f-gone': '기한 지남 정리', 'up-f-twin': '자동 치움', 'up-f-back': '되살림', 'up-pair': '서로 다른 내용 표시' }
  const rows = L.windowLogRows(graph, NOW)
  assert.deepEqual(Object.fromEntries(rows.map(row => [row.changeId, row.kindLabel])), labels)
  assert.deepEqual(Object.fromEntries(MapV2.buildOntologyWorldModel(graph, { now: NOW }).logs.map(row => [row.changeId, row.kindLabel])), labels)
  assert.deepEqual(rows.map(row => [row.target, row.detail, row.source]), [['대한물산', '서울에 있어요', '자동 정리'], ['대한물산', '부산에 있어요', '자동 정리'], ['대한물산', '담당자는 세 명이에요', '자동 정리'], ['대한물산', '할인은 1월 1일까지예요', '자동 정리']])
  const recent = MapV2.buildOntologyHumanModel(graph, { now: NOW }).recentChanges
  assert.deepEqual(recent.map(row => [row.kindLabel, row.summary]), [['서로 다른 내용 표시', '대한물산 · 서울에 있어요'], ['되살림', '대한물산 · 부산에 있어요'], ['자동 치움', '대한물산 · 담당자는 세 명이에요'], ['기한 지남 정리', '대한물산 · 할인은 1월 1일까지예요']])
  assert.doesNotMatch(JSON.stringify([rows, recent].map(list => list.map(({ kind, ...row }) => row))), /expiry_taken_back|memory_|upkeep"|duplicate/)
})

const entriesOf = model => Object.fromEntries((model.focusedTopic?.slices ?? []).flatMap(slice => slice.entries).map(entry => [entry.factId, entry]))
test('치워진 기억은 조용한 표식을 달고 활성 기억에서 빠지며, 서로 다르다는 표시도 더는 남기지 않는다', () => {
  const stays = fact('f-stays', '결제 조건은 30일이에요'), gone = fact('f-gone', '할인은 1월 1일까지예요', { status: 'expired', expiredAt: ago(MIN) }), twin = fact('f-twin', '결제 조건은 60일이에요', { status: 'shelved', shelvedAt: ago(MIN) })
  const graph = graphOf([gone, twin, stays], [], {})
  graph.edges.push({ id: 'pair', source: 'f-twin', target: 'f-stays', relation: 'contradicts' })
  for (const build of [MapV2.buildOntologyHumanModel, MapV2.buildOntologyWorldLoopModel]) {
    const model = build(graph, { now: NOW, subjectId: 'daehan' }), entries = entriesOf(model)
    assert.deepEqual([entries['f-gone'].statusCue, entries['f-twin'].statusCue, entries['f-stays'].statusCue], ['기한 지남', '자동 치움', undefined], build.name)
    assert.deepEqual([entries['f-gone'].superseded, entries['f-twin'].superseded, entries['f-stays'].superseded], [true, true, false], build.name)
    assert.deepEqual([entries['f-gone'].putAway, entries['f-twin'].putAway, 'putAway' in entries['f-stays']], ['expired', 'shelved', false])
    assert.match(entries['f-gone'].note, /기한 지남/)
    assert.equal(entries['f-stays'].contradicts, false, '치워진 기억은 답에 쓰이지 않으니 겨루지 않는다')
    assert.deepEqual((model.focusedTopic.slices.flatMap(slice => slice.entries)).map(entry => entry.factId)[0], 'f-stays', '남은 기억이 먼저다')
    assert.equal(model.itemsByKey.get('fact:f-gone').putAway, 'expired', '눌러 보는 쪽도 안다')
  }
  const hidden = entriesOf(MapV2.buildOntologyHumanModel(graph, { now: NOW, subjectId: 'daehan', hideSuperseded: true }))
  assert.deepEqual(Object.keys(hidden), ['f-stays'])
})

test('정리한 적이 없는 그래프는 예전과 같다: 다른 곳에서 쓴 status 는 치워진 것으로 보지 않는다', () => {
  const plain = fact('f-1', '결제 조건은 30일이에요', { status: 'expired' }), other = fact('f-2', '담당자는 세 명이에요', { status: 'shelved' })
  const entries = entriesOf(MapV2.buildOntologyHumanModel(graphOf([plain, other], []), { now: NOW, subjectId: 'daehan' }))
  for (const entry of Object.values(entries)) {
    assert.equal(entry.superseded, false)
    assert.equal('statusCue' in entry || 'putAway' in entry, false)
  }
  const mine = [fact('f-a', '하나'), fact('f-b', '둘')], log = [note(mine[0], 'a', ago(9 * MIN)), { changeId: 'place', at: ago(8 * MIN), kind: 'place_sync', provenance: {}, changes: [] }, note(mine[1], 'b', ago(MIN))]
  assert.deepEqual(L.windowLogRows(graphOf(mine, log), NOW).filter(row => row.canRevert).map(row => row.changeId), ['b', 'place'])
  assert.deepEqual(MapV2.buildOntologyWorldModel(graphOf(mine, log), { now: NOW }).logs.filter(row => row.canRevert).map(row => row.changeId), ['b', 'place'])
})

// ---- 2. '기억' 탭: 활성 기억 | 자동 정리 ----
const past = w => ({ expiresAt: new Date(w.now - HOUR).toISOString() })
const undoIn = (view, text) => { const card = view.one('ontology-upkeep-item', text); return card && [...card.walk()].find(node => node.dataset.testid === 'ontology-upkeep-undo') }
/** An upkeep that says what it is told to, for what the real one needs many turns to say. */
function told({ notices = [], changes = [], pages = [] } = {}) {
  const held = { notices: [...notices], dismissed: [] }
  return Object.assign(held, { upkeep: { on: () => true, status: () => ({}), notices: () => held.notices, history: () => ({ changes, pages }), restore: () => ({ status: 'unknown' }),
    dismiss(id) { const known = held.notices.some(item => item.id === id); held.notices = held.notices.filter(item => item.id !== id); held.dismissed.push(id); return known } } })
}
const change = (id, item, extra = {}) => ({ changeId: `c-${id}`, at: ago(MIN), kind: 'memory_shelve', items: [{ id, reason: null, label: `기억 ${id}`, aboutLabel: '대한물산', currentStatus: 'shelved', actionKind: 'restore_fact', canUndo: true, ...item }], ...extra })

test('자동 정리가 꺼진 브리지에서는 물어보지도 않고, 탭은 예전 그대로다', async t => {
  const w = world(t)
  w.wiki.putPage({ id: 'rule', title: '견적 규칙', body: '부가세는 따로' })
  const off = await memoryWindow(t, w, { upkeep: null })
  assert.deepEqual(off.upkeepCalls(), [])
  assert.ok(off.one('ontology-agent-wiki-row', '견적 규칙'))
  assert.equal([...off.root.walk()].some(node => /upkeep|wiki-agent-/.test(node.dataset.testid ?? '') || /upkeep/.test(node.class ?? '')), false)
  assert.doesNotMatch(off.root.textContent, /자동 정리|활성 기억/)
})

test('기억 탭을 열 때만 물어본다. 목록과 그래프를 볼 때는 묻지 않는다', async t => {
  const w = world(t), view = await memoryWindow(t, w, { tab: false })
  assert.deepEqual(view.upkeepCalls(), [])
  await view.press('ontology-view-tab-wiki')
  assert.deepEqual(view.upkeepCalls().sort(), ['GET /ontology/upkeep/history', 'GET /ontology/upkeep/notices'])
  assert.equal(view.one('ontology-upkeep-view-active').textContent, '활성 기억')
  assert.equal(view.one('ontology-upkeep-view-active')['aria-pressed'], 'true')
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리', '되돌릴 것이 없으면 숫자를 붙이지 않는다')
  await view.press('ontology-upkeep-view-tidied')
  assert.match(view.one('ontology-upkeep-empty').textContent, /자동으로 정리한 기억이 없어요/)
  assert.equal(view.upkeepCalls().length, 2, '보기만 바꾸면 다시 묻지 않는다')
  await view.press('ontology-agent-wiki-refresh')
  assert.equal(view.upkeepCalls().length, 4)
})

test('기한이 지나 치워진 기억: 무엇을 왜 언제 치웠는지 보이고, 한 번 눌러 되살린다', async t => {
  const w = world(t), over = w.note('대한물산 할인은 1월 1일까지예요', past(w))
  await w.sweep()
  const view = await memoryWindow(t, w)
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리 1')
  assert.equal(view.all('ontology-upkeep-item').length, 0, '활성 기억에는 섞이지 않는다')
  await view.press('ontology-upkeep-view-tidied')
  const card = view.one('ontology-upkeep-item')
  assert.match(card.textContent, /기한 지남/)
  assert.match(card.textContent, /대한물산/)
  assert.match(card.textContent, /할인은 1월 1일까지예요/)
  assert.ok([...card.walk()].find(node => node.tagName === 'TIME').textContent)
  assert.equal([...card.walk()].filter(node => node.tagName === 'BUTTON').length, 1)
  view.calls.length = 0
  await view.press(undoIn(view, '할인은'))
  assert.ok(!w.node(over).status)
  assert.equal(w.node(over).keptByPerson, true)
  assert.equal(view.calls[0], 'POST /ontology/upkeep/restore')
  assert.ok(view.calls.includes('GET /ontology/graph') && view.calls.includes('GET /ontology/upkeep/history'), '그래프와 이력을 다시 읽는다')
  const after = view.one('ontology-upkeep-item', '할인은')
  assert.match(after.textContent, /되살렸어요\. 다음부터 자동으로 치우지 않아요\./)
  assert.match(after.textContent, /되돌림 완료/)
  assert.equal(undoIn(view, '할인은'), undefined)
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리')
  assert.equal(view.all('ontology-upkeep-item').length, 1, '직접 되살린 일은 자동으로 정리한 것이 아니다')
  assert.ok(view.doc.activeElement === after || after.contains(view.doc.activeElement), '누른 자리에 그대로 있다')
})

test('원본 파일이 없어져 치워진 위키 쪽: 누구 것인지 보이고, 되살리면 활성 기억에 돌아온다', async t => {
  const w = world(t, { names: { 'p-jian': '지안' } }), file = path.join(w.root, 'price.md')
  writeFileSync(file, '# 단가표\n')
  w.wiki.putPage({ agentId: 'agent-main', id: 'price', title: '단가표 정리', body: 'A상품은 1,200원', sourceRef: 'file://root-1/price.md' })
  w.wiki.putPage({ agentId: 'p-jian', id: 'price-2', title: '지안의 단가', body: 'B상품은 900원', sourceRef: 'file://root-1/price.md' })
  rmSync(file)
  await w.sweep()
  await w.fire()
  const view = await memoryWindow(t, w)
  assert.equal(view.one('ontology-agent-wiki-row', '단가표 정리'), undefined)
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리 2')
  await view.press('ontology-upkeep-view-tidied')
  assert.match(view.one('ontology-upkeep-item', '단가표 정리').textContent, /원본 파일 없음.*공통/)
  assert.match(view.one('ontology-upkeep-item', '지안의 단가').textContent, /원본 파일 없음.*지안/)
  view.calls.length = 0
  await view.press(undoIn(view, '단가표 정리'))
  const card = view.one('ontology-upkeep-item', '단가표 정리')
  assert.match(card.textContent, /되살렸어요\./)
  assert.doesNotMatch(card.textContent, /다음부터/)
  assert.match(card.textContent, /되돌림 완료/)
  assert.ok(view.calls.includes('GET /v1/agent-wiki/index') && view.calls.includes('GET /ontology/upkeep/history'))
  await view.press('ontology-upkeep-view-active')
  assert.ok(view.one('ontology-agent-wiki-row', '단가표 정리'))
})

test('고쳐진 기억: 이전 값이 함께 보이고 되돌린다. 그 뒤에 바뀐 것이 있으면 직접 고치라고 안내한다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '이제 45일로 바뀌었어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 이제 45일로 바뀌었어')
  const view = await memoryWindow(t, w)
  await view.press('ontology-upkeep-view-tidied')
  assert.equal(view.all('ontology-upkeep-item').length, 1, '한 번 바뀐 것은 한 장이다')
  assert.match(view.one('ontology-upkeep-item').textContent, /바뀐 내용 반영.*45일이에요.*이전: 대한물산 결제 조건은 30일이에요/)
  // 그 사이에 다른 기억이 뒤에서 치워졌다.
  const over = w.note('대한물산 할인은 1월 1일까지예요', past(w))
  w.store.expireOverdueFacts?.({ nowMs: w.now })
  await w.sweep()
  assert.equal(w.node(over).status, 'expired')
  await view.press(undoIn(view, '45일이에요'))
  assert.ok(view.calls.includes('POST /ontology/log/revert'))
  assert.match(view.one('ontology-upkeep-item', '45일이에요').textContent, /그 뒤에 바뀐 내용이 있어 바로 되돌릴 수 없어요\. 목록에서 직접 고쳐 주세요\./)
  assert.ok(w.node(old).supersededBy)
  windowLogRevert({ store: w.store, changeId: w.history().changes[0].changeId })
  await view.press(undoIn(view, '45일이에요'))
  assert.match(view.one('ontology-upkeep-item', '45일이에요').textContent, /이전 내용으로 되돌렸어요\./)
  assert.match(view.one('ontology-upkeep-item', '45일이에요').textContent, /되돌림 완료/)
  assert.equal(w.node(old).supersededBy, undefined)
})

test('이유는 사람이 읽는 말로 붙고, 볼 수 없거나 되돌릴 것이 아닌 줄은 나오지 않는다', async t => {
  const swap = { actionKind: 'revert_change', currentStatus: 'active' }
  const { upkeep } = told({ changes: [
    change('late', { currentStatus: 'expired' }, { kind: 'expire_overdue' }), change('twin', { reason: 'duplicate' }), change('lost', { reason: 'source_missing' }), change('said', { reason: 'said_outdated' }),
    change('swap', { ...swap, reason: 'source_changed', mode: 'replace', oldValue: '옛 값' }, { kind: 'fact_note' }), change('pair', { ...swap, mode: 'conflict', otherValue: '다른 값' }, { kind: 'memory_disagreement' }),
    change('later', { ...swap, mode: 'replace', oldValue: '더 옛 값', currentStatus: 'superseded', canUndo: false }, { kind: 'fact_note' }), change('odd', { reason: 'some_new_reason' }),
    change('back', { actionKind: 'none', canUndo: false, currentStatus: 'active' }, { kind: 'memory_restore' }), change('hidden', { label: undefined, canUndo: false }), change('gone', { currentStatus: 'active', canUndo: false }),
  ], pages: [{ agentId: 'p-1', pageId: 'untitled', reason: 'source_missing', at: ago(MIN), canUndo: false }] })
  const view = await memoryWindow(t, world(t), { upkeep })
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리 7')
  await view.press('ontology-upkeep-view-tidied')
  const shown = Object.fromEntries(view.all('ontology-upkeep-item').map(card => [[...card.walk()].find(node => node.class?.includes('egd-ontology-upkeep-title')).textContent, card.textContent]))
  const badges = { late: '기한 지남', twin: '중복 정리', lost: '원본 파일 없음', said: '대화로 바뀜', swap: '바뀐 내용 반영', pair: '서로 다른 내용 표시', later: '바뀐 내용 반영', odd: '자동 정리', gone: '자동 정리' }
  assert.deepEqual(Object.keys(shown).sort(), Object.keys(badges).map(id => `기억 ${id}`).sort())
  for (const [id, badge] of Object.entries(badges)) assert.ok(shown[`기억 ${id}`].startsWith(badge), `${id}: ${shown[`기억 ${id}`]}`)
  assert.match(shown['기억 pair'], /다른 내용: 다른 값/)
  assert.equal(undoIn(view, '기억 later'), undefined)
  assert.doesNotMatch(shown['기억 later'], /되돌림 완료/, '더 새 값이 있을 뿐 되돌린 것은 아니다')
  assert.match(shown['기억 gone'], /되돌림 완료/)
  assert.doesNotMatch(view.root.textContent, /some_new_reason|source_missing|undefined/)
})

test('미확인 알림은 세 건까지 한 줄씩 보이고, 확인함을 누르면 다음 것이 올라온다', async t => {
  const held = told({ notices: Array.from({ length: 5 }, (_, i) => ({ id: `n-${i}`, text: `기억 정리를 세 번 시도했지만 반영하지 못했습니다 (거래처 ${i}).` })) })
  const view = await memoryWindow(t, world(t), { upkeep: held.upkeep })
  const lines = () => view.all('ontology-upkeep-notice').map(node => /거래처 \d/.exec(node.textContent)[0])
  assert.deepEqual(lines(), ['거래처 0', '거래처 1', '거래처 2'])
  assert.equal(view.one('ontology-upkeep-notice-more').textContent, '외 2건 더 있어요')
  const confirm = text => [...view.one('ontology-upkeep-notice', text).walk()].find(node => node.dataset.testid === 'ontology-upkeep-notice-dismiss')
  assert.equal(confirm('거래처 1').textContent, '확인함')
  await view.press(confirm('거래처 1'))
  assert.deepEqual(held.dismissed, ['n-1'])
  assert.deepEqual(lines(), ['거래처 0', '거래처 2', '거래처 3'])
  assert.equal(view.one('ontology-upkeep-notice-more').textContent, '외 1건 더 있어요')
  held.notices.shift() // 다른 창에서 이미 확인했다
  await view.press(confirm('거래처 0'))
  assert.deepEqual(lines(), ['거래처 2', '거래처 3', '거래처 4'])
  assert.equal(view.one('ontology-upkeep-notice-more'), undefined)
  view.hooks.before = method => (method === 'POST' ? [500, {}] : undefined)
  await view.press(confirm('거래처 2'))
  assert.deepEqual(lines(), ['거래처 2', '거래처 3', '거래처 4'], '저장되지 않았으면 남아 있다')
  assert.match(view.one('ontology-upkeep-notice', '거래처 2').textContent, /확인한 것으로 남기지 못했어요/)
})

test('진짜로 세 번 실패한 정리는 기억 탭에 남아 있다가 확인하면 사라진다', async t => {
  const wrong = { changes: [{ id: 'F9', op: 'replace', value: '없는 기억', quote: '45일' }] }
  const w = world(t, { answers: [wrong, wrong, wrong] })
  w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 45일로 바뀌었어')
  for (let i = 0; i < 4 && !w.upkeep.notices().length; i += 1) await w.fire()
  assert.equal(w.upkeep.notices().length, 1)
  const view = await memoryWindow(t, w)
  assert.ok(view.one('ontology-upkeep-notice').textContent.startsWith(w.upkeep.notices()[0].text))
  await view.press('ontology-upkeep-notice-dismiss')
  assert.deepEqual(w.upkeep.notices(), [])
  assert.equal(view.one('ontology-upkeep-notice'), undefined)
  assert.equal(view.doc.activeElement, view.one('ontology-view-tab-wiki'), '누른 단추가 없어져도 키보드는 이 탭에 남는다')
})

test('이력을 읽지 못하면 그렇다고 말하고, 되돌리지 못하면 단추가 남는다', async t => {
  const w = world(t), over = w.note('대한물산 할인은 1월 1일까지예요', past(w))
  await w.sweep()
  const view = await memoryWindow(t, w, { tab: false })
  view.hooks.before = (method, route) => (route.endsWith('/history') ? [503, {}] : undefined)
  await view.press('ontology-view-tab-wiki')
  await view.press('ontology-upkeep-view-tidied')
  assert.match(view.one('ontology-upkeep-failed').textContent, /불러오지 못했어요/)
  view.hooks.before = method => (method === 'POST' ? [503, {}] : undefined)
  await view.press('ontology-agent-wiki-refresh')
  assert.equal(view.one('ontology-upkeep-view-tidied')['aria-pressed'], 'true', '새로고침해도 보던 자리에 있다')
  await view.press(undoIn(view, '할인은'))
  assert.match(view.one('ontology-upkeep-item').textContent, /되돌리지 못했습니다\. 다시 시도해 주세요\./)
  assert.equal(w.node(over).status, 'expired')
  view.hooks.before = undefined
  await view.press(undoIn(view, '할인은'))
  assert.equal(w.node(over).keptByPerson, true)
})

test('되돌리는 동안 다시 눌러도 한 번만 보내고, 그 사이 탭을 떠나면 늦은 답이 화면을 바꾸지 않는다', async t => {
  const w = world(t), over = w.note('대한물산 할인은 1월 1일까지예요', past(w))
  await w.sweep()
  const view = await memoryWindow(t, w), gate = Promise.withResolvers()
  await view.press('ontology-upkeep-view-tidied')
  view.hooks.before = method => (method === 'POST' ? gate.promise : undefined)
  await view.press(undoIn(view, '할인은'))
  await view.press(undoIn(view, '할인은'))
  assert.equal(undoIn(view, '할인은')['aria-disabled'], 'true')
  assert.equal(view.calls.filter(call => call.startsWith('POST')).length, 1)
  await view.press('ontology-view-tab-list')
  gate.resolve(undefined)
  await settle()
  assert.equal(w.node(over).keptByPerson, true)
  assert.equal(view.all('ontology-upkeep-item').length, 0)
  assert.equal(view.one('ontology-view-tab-list')['aria-pressed'], 'true')
  await view.press('ontology-view-tab-wiki')
  assert.equal(view.one('ontology-upkeep-view-active')['aria-pressed'], 'true', '다시 열면 활성 기억부터다')
})

test('되돌리는 동안 알림의 기억 탭에서 보기를 눌러도 단추가 멈춘 채 남지 않는다', async t => {
  const w = world(t), over = w.note('대한물산 할인은 1월 1일까지예요', past(w))
  await w.sweep()
  const view = await memoryWindow(t, w), gate = Promise.withResolvers()
  await view.press('ontology-upkeep-view-tidied')
  view.hooks.before = method => (method === 'POST' ? gate.promise : undefined)
  await view.press(undoIn(view, '할인은'))
  view.spawn({ viewMode: 'wiki' })
  await settle()
  gate.resolve(undefined)
  await settle()
  assert.equal(w.node(over).keptByPerson, true)
  await view.press('ontology-upkeep-view-tidied')
  assert.match(view.one('ontology-upkeep-item', '할인은').textContent, /되돌림 완료/)
  assert.ok(!view.state().upkeepBusy)
})

test('되돌린 뒤 이력을 다시 읽는 동안에는 다른 되돌리기도 잠겨 있고, 다 읽으면 풀린다. 되돌린 줄은 그 사이에도 되돌림 완료로 남는다', async t => {
  const w = world(t), file = path.join(w.root, 'price.md')
  for (const [text, about] of [['할인은 1월 1일까지예요'], ['행사는 1월 2일까지예요']]) w.note(`대한물산 ${text}`, past(w))
  writeFileSync(file, '# 단가표\n')
  for (const id of ['price', 'price-2']) w.wiki.putPage({ agentId: 'agent-main', id, title: `단가표 ${id}`, body: 'A상품은 1,200원', sourceRef: 'file://root-1/price.md' })
  rmSync(file)
  await w.sweep()
  await w.fire()
  const view = await memoryWindow(t, w), posts = () => view.calls.filter(call => call.startsWith('POST')).length
  await view.press('ontology-upkeep-view-tidied')
  assert.equal(view.all('ontology-upkeep-undo').length, 4)
  // 기억은 그래프와 이력을, 위키 쪽은 이력을 다시 읽는다. 어느 읽기가 늦어도 같다.
  for (const [first, second, slow] of [['할인은', '행사는', '/ontology/graph'], ['단가표 price', '행사는', '/ontology/upkeep/history']]) {
    const gate = Promise.withResolvers(), sent = posts()
    view.hooks.before = (method, route) => (method === 'GET' && route === slow ? gate.promise : undefined)
    await view.press(undoIn(view, first))
    assert.equal(posts(), sent + 1)
    assert.match(view.one('ontology-upkeep-item', first).textContent, /되돌림 완료/)
    assert.equal(undoIn(view, second)['aria-disabled'], 'true', `${slow} 를 읽는 동안`)
    await view.press(undoIn(view, second))
    assert.equal(posts(), sent + 1, '아직 보내지 않는다')
    assert.match(view.one('ontology-upkeep-item', first).textContent, /되돌림 완료/)
    view.hooks.before = undefined
    gate.resolve(undefined)
    await settle()
    assert.match(view.one('ontology-upkeep-item', first).textContent, /되돌림 완료/)
    assert.equal(undoIn(view, second)['aria-disabled'], null)
  }
  await view.press(undoIn(view, '행사는'))
  assert.equal(posts(), 3)
  assert.ok(!view.state().upkeepBusy)
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리 1')
})

test('되돌린 뒤 다시 읽지 못해도 단추는 풀리고, 검색 글자를 만드는 중에는 화면을 다시 그리지 않는다', async t => {
  const w = world(t)
  for (const text of ['할인은 1월 1일까지예요', '행사는 1월 2일까지예요', '견적은 1월 3일까지예요']) w.note(`대한물산 ${text}`, past(w))
  await w.sweep()
  const view = await memoryWindow(t, w)
  await view.press('ontology-upkeep-view-tidied')
  view.hooks.before = method => (method === 'GET' ? [503, {}] : undefined)
  await view.press(undoIn(view, '할인은'))
  assert.match(view.one('ontology-upkeep-item', '할인은').textContent, /되돌림 완료/)
  assert.ok(!view.state().upkeepBusy)
  assert.equal(undoIn(view, '행사는')['aria-disabled'], null)
  const gate = Promise.withResolvers()
  view.hooks.before = (method, route) => (route === '/ontology/upkeep/history' ? gate.promise : undefined)
  await view.press(undoIn(view, '행사는'))
  const input = view.one('ontology-human-search')
  view.state().searchComposing = true
  gate.resolve(undefined)
  await settle()
  assert.equal(view.one('ontology-human-search'), input, '쓰던 자리가 바뀌지 않는다')
  assert.ok(!view.state().upkeepBusy)
  view.state().searchComposing = false
  view.hooks.before = undefined
  await view.press(undoIn(view, '견적은'))
  assert.match(view.one('ontology-upkeep-item', '견적은').textContent, /되돌림 완료/)
})

test('다시 읽는 동안 탭을 떠났다 돌아오면 새로 읽은 것을 보고, 늦게 끝난 앞의 일이 새 되돌리기를 풀지 않는다', async t => {
  const w = world(t)
  for (const text of ['할인은 1월 1일까지예요', '행사는 1월 2일까지예요']) w.note(`대한물산 ${text}`, past(w))
  await w.sweep()
  const view = await memoryWindow(t, w), graph = Promise.withResolvers(), post = Promise.withResolvers()
  await view.press('ontology-upkeep-view-tidied')
  view.hooks.before = (method, route) => (route === '/ontology/graph' ? graph.promise : undefined)
  await view.press(undoIn(view, '할인은'))
  await view.press('ontology-view-tab-list')
  await view.press('ontology-view-tab-wiki')
  await view.press('ontology-upkeep-view-tidied')
  assert.equal(undoIn(view, '행사는')['aria-disabled'], null)
  view.hooks.before = (method, route) => (method === 'POST' ? post.promise : undefined)
  await view.press(undoIn(view, '행사는'))
  graph.resolve(undefined)
  await settle()
  assert.ok(view.state().upkeepBusy, '새로 누른 것은 아직 진행 중이다')
  post.resolve(undefined)
  await settle()
  assert.ok(!view.state().upkeepBusy)
  assert.equal(view.all('ontology-upkeep-undone').length, 2)
})

test('더 새 정리가 있어 되돌릴 수 없는 줄에는 단추도 숫자도 없고, 되돌린 것처럼 보이지도 않는다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '이제 45일로 바뀌었어')] })
  w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 이제 45일로 바뀌었어')
  w.note('대한물산 할인은 1월 1일까지예요', past(w))
  await w.sweep()
  const view = await memoryWindow(t, w)
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리 1')
  await view.press('ontology-upkeep-view-tidied')
  assert.equal(undoIn(view, '45일이에요'), undefined)
  assert.match(view.one('ontology-upkeep-item', '45일이에요').textContent, /이전: 대한물산 결제 조건은 30일이에요/)
  assert.doesNotMatch(view.one('ontology-upkeep-item', '45일이에요').textContent, /되돌림 완료/)
  await view.press(undoIn(view, '할인은'))
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리', '눌러도 안 되는 것은 세지 않는다')
  assert.equal(view.all('ontology-upkeep-undo').length, 0)
})

test('확인함을 빠르게 두 번 눌러도 한 번만 보내고, 다른 알림은 함께 확인할 수 있으며, 저장되지 않았으면 다시 누를 수 있다', async t => {
  const held = told({ notices: ['N-Upper-1', 'n-2'].map((id, i) => ({ id, text: `기억 정리를 세 번 시도했지만 반영하지 못했습니다 (거래처 ${i}).` })) })
  const view = await memoryWindow(t, world(t), { upkeep: held.upkeep }), posts = () => view.calls.filter(call => call.startsWith('POST'))
  const confirm = text => [...view.one('ontology-upkeep-notice', text).walk()].find(node => node.dataset.testid === 'ontology-upkeep-notice-dismiss')
  view.hooks.before = method => (method === 'POST' ? [500, {}] : undefined)
  await view.press(confirm('거래처 0'))
  assert.deepEqual(posts(), ['POST /ontology/upkeep/notices/N-Upper-1/dismiss'], '브리지가 받는 id는 화면도 보낸다')
  const gate = Promise.withResolvers()
  view.hooks.before = method => (method === 'POST' ? gate.promise : undefined)
  view.calls.length = 0
  for (const text of ['거래처 0', '거래처 0', '거래처 1', '거래처 1']) await view.press(confirm(text))
  assert.deepEqual(posts(), ['POST /ontology/upkeep/notices/N-Upper-1/dismiss', 'POST /ontology/upkeep/notices/n-2/dismiss'])
  gate.resolve(undefined)
  await settle()
  assert.deepEqual(held.dismissed, ['N-Upper-1', 'n-2'])
  assert.equal(view.all('ontology-upkeep-notice').length, 0)
})

test('기억 탭에서 시간축으로 갔다가 주제를 고르면 빈 기억 탭에 남지 않고 그 주제의 그래프로 간다', async t => {
  const w = world(t)
  w.wiki.putPage({ id: 'rule', title: '견적 규칙', body: '부가세는 따로' })
  for (const upkeep of [w.upkeep, null]) {
    for (const [open, way] of [[{ viewMode: 'wiki' }, '알림에서 온 길'], [{ viewMode: 'list' }, '탭을 누른 길']]) {
      const view = await memoryWindow(t, w, { upkeep, open, tab: open.viewMode !== 'wiki' }), timeline = 'ontology-human-resource-timeline-toggle'
      assert.ok(view.one('ontology-agent-wiki-row', '견적 규칙'), way)
      await view.press(timeline)
      await view.press('ontology-human-topic', '대한물산')
      assert.equal(view.one('ontology-view-tab-graph')['aria-pressed'], 'true', way)
      assert.equal(view.state().humanSubjectId, view.one('ontology-human-topic', '대한물산').dataset.subjectId, way)
      await view.press('ontology-view-tab-wiki')
      assert.ok(view.one('ontology-agent-wiki-row', '견적 규칙'), `${way}: 기억 탭은 그대로 다시 열린다`)
      await view.press(timeline)
      await view.press(timeline)
      assert.ok(view.one('ontology-agent-wiki-row', '견적 규칙'), `${way}: 시간축만 껐을 때는 보던 기억 탭으로 돌아온다`)
      await view.press('ontology-view-tab-list')
      await view.press(timeline)
      await view.press('ontology-human-topic', '대한물산')
      assert.equal(view.one('ontology-view-tab-list')['aria-pressed'], 'true', `${way}: 목록에서 온 길은 예전처럼 목록으로 돌아간다`)
    }
  }
})

test('검색은 자동 정리 목록에도 듣는다', async t => {
  const { upkeep } = told({ changes: [change('a', { label: '결제 조건은 30일' }), change('b', { label: '담당자는 세 명', aboutLabel: '한빛상사' })] })
  const view = await memoryWindow(t, world(t), { upkeep })
  await view.press('ontology-upkeep-view-tidied')
  const search = async value => { const input = view.one('ontology-human-search'); input.value = value; input.oninput({ target: input }); await new Promise(resolve => setTimeout(resolve, 200)); await settle() }
  await search('한빛')
  assert.deepEqual(view.all('ontology-upkeep-item').map(card => /담당자|결제/.exec(card.textContent)[0]), ['담당자'])
  assert.equal(view.one('ontology-upkeep-view-tidied').textContent, '자동 정리 2')
  await search('없는 말')
  assert.match(view.one('ontology-upkeep-empty').textContent, /없는 말/)
  assert.equal(view.upkeepCalls().length, 2, '글자마다 다시 묻지 않는다')
})

test('여러 Agent의 기억이 함께 있으면 누구 것인지 붙고 한 Agent만 골라 볼 수 있다. 한 Agent뿐이면 아무것도 붙지 않는다', async t => {
  const w = world(t)
  w.wiki.putPage({ agentId: 'agent-main', id: 'page-main', title: '공통 규칙', body: '공통' })
  const alone = await memoryWindow(t, w, { everyAgent: true, upkeep: null })
  assert.equal(alone.all('ontology-agent-wiki-agent').length, 0)
  assert.deepEqual([...alone.one('ontology-agent-wiki-row').walk()].filter(node => node.class?.includes('owner-badge')).map(node => node.textContent), ['기록'])
  w.wiki.putPage({ agentId: 'p-jian', id: 'page-jian', title: '견적 규칙', body: '부가세는 따로' })
  w.wiki.putPage({ agentId: 'p-gone', id: 'page-gone', title: '옛 규칙', body: '이름을 모르는 Agent' })
  await alone.press('ontology-agent-wiki-refresh')
  const view = await memoryWindow(t, w, { everyAgent: true, upkeep: null, agentNames: { 'p-jian': '지안' } })
  assert.deepEqual(view.all('ontology-agent-wiki-agent').map(node => node.textContent).sort(), ['공통', '이름 없는 Agent', '전체', '지안'])
  assert.deepEqual(view.all('ontology-agent-wiki-agent').slice(0, 2).map(node => node.textContent), ['전체', '공통'])
  assert.match(view.one('ontology-agent-wiki-row', '견적 규칙').textContent, /지안/)
  await view.press('ontology-agent-wiki-agent', '지안')
  assert.equal(view.one('ontology-agent-wiki-agent', '지안')['aria-pressed'], 'true')
  assert.deepEqual(view.all('ontology-agent-wiki-row').map(node => node.dataset.entryId), ['page-jian'])
  assert.match(view.one('ontology-agent-wiki-status').textContent, /기록 1건/)
  await view.press('ontology-agent-wiki-agent', '전체')
  assert.equal(view.all('ontology-agent-wiki-row').length, 3)
  await view.press('ontology-agent-wiki-agent', '지안')
  w.wiki.forgetEntry({ agentId: 'p-jian', itemType: 'page', id: 'page-jian' })
  await view.press('ontology-agent-wiki-refresh')
  assert.equal(view.all('ontology-agent-wiki-row').length, 2, '고른 Agent의 기억이 다 없어지면 전체로 돌아간다')
})

test("알림에서 온 길: 창은 '기억' 탭으로 바로 열리고, 다른 보기나 상세 보기로 열려 있던 창도 그 탭으로 바뀐다", async t => {
  const w = world(t)
  w.wiki.putPage({ id: 'rule', title: '견적 규칙', body: '부가세는 따로' })
  const view = await memoryWindow(t, w, { open: { viewMode: 'wiki' }, tab: false })
  const inTab = () => view.one('ontology-view-tab-wiki')?.['aria-pressed'] === 'true' && !!view.one('ontology-agent-wiki-row', '견적 규칙') && !!view.one('ontology-upkeep-view-active')
  assert.ok(inTab(), view.root.textContent)
  for (const leave of [() => view.press('ontology-view-tab-list'), () => view.press('ontology-view-tab-graph'), async () => { view.state().debugMode = true; view.card._ontologyRender(); await settle() }]) {
    await leave()
    assert.equal(inTab(), false)
    const card = view.spawn({ viewMode: 'wiki' })
    await settle()
    assert.equal(card, view.card)
    assert.ok(inTab())
  }
})

// ---- 3. 바로 오는 한 줄 알림 ----
const surface = read('overlay/JS/eg-desk-surface.uc.js')
function deskNotice({ capability = true } = {}) {
  const section = surface.split('  // EGD-DESIGN-V9-MEMUPKEEP-JS-BEGIN')[1].split('  // EGD-DESIGN-V9-MEMUPKEEP-JS-END')[0]
  const said = [], opened = [], dismissed = [], state = { codex: {} }
  const el = (tag, props, ...children) => ({ tag, ...props, children })
  const boardNotice = text => {
    const shown = { firstChild: text, children: [text, 'close'], gone: false, replaceChildren(...items) { this.children = items }, remove() { this.gone = true } }
    said.push(shown)
    return shown
  }
  const spawnOntologyMapCard = options => { opened.push(options); return { id: 'card' } }
  const run = new Function('state', 'el', 'boardNotice', 'spawnOntologyMapCard', 'surfaceZones', 'openOntologyCardSnapshot', 'revealOpenOntologyCard', `${section.slice(section.indexOf('\n'))}\nreturn { bridgeMemoryUpkeepField, memoryUpkeepNotice }`)(
    state, el, boardNotice, spawnOntologyMapCard, { ontology: { spawnOntologyMapCard: { dismissUpkeepNotice: async id => { dismissed.push(id); throw new Error('offline') } } } }, () => new Set(), card => opened.push(card.id))
  Object.assign(state.codex, run.bridgeMemoryUpkeepField({ capabilities: capability ? { memoryUpkeep: true } : {} }))
  return { ...run, state, said, opened, dismissed }
}
const NOTICE = { id: '3f0c5a52-0000-4000-8000-000000000000', text: '기억 정리를 세 번 시도했지만 반영하지 못했습니다 (대한물산). 기억 탭에서 확인해 주세요.' }

test('세 번 실패했다는 알림은 책상 위 한 줄로 오고, 기억 탭에서 보기와 닫기가 있다', async () => {
  const desk = deskNotice()
  desk.memoryUpkeepNotice(NOTICE)
  const [line] = desk.said, [words, open, close] = line.children
  assert.equal(words, NOTICE.text)
  assert.deepEqual([open, close].map(button => button.children[0]), ['기억 탭에서 보기', '닫기'])
  open.onclick()
  assert.deepEqual(desk.opened, [{ viewMode: 'wiki' }, 'card'])
  assert.equal(line.gone, true)
  assert.deepEqual(desk.dismissed, [], '보러 간 것은 확인한 것이 아니다. 탭의 확인함이 그 일을 한다')
  desk.memoryUpkeepNotice(NOTICE)
  desk.said[1].children[2].onclick()
  assert.equal(desk.said[1].gone, true)
  assert.deepEqual(desk.dismissed, [NOTICE.id])
  await settle()
})

test('능력값이 없는 브리지의 알림과 모양이 틀린 알림은 아무것도 하지 않고, 상태에 새 칸도 생기지 않는다', () => {
  const off = deskNotice({ capability: false })
  assert.deepEqual(off.state.codex, {})
  off.memoryUpkeepNotice(NOTICE)
  assert.equal(off.said.length, 0)
  const on = deskNotice()
  for (const bad of [undefined, null, {}, { id: 'n' }, { text: '글' }, { id: 'n', text: { a: 1 } }, { id: 'n', text: ' ' }]) on.memoryUpkeepNotice(bad)
  assert.equal(on.said.length, 0)
  assert.deepEqual(on.bridgeMemoryUpkeepField({ capabilities: {} }), { memoryUpkeepUi: false }, '켜졌다 꺼지면 꺼졌다고 남는다')
})

test('알림은 책상 알림 줄에만 가고 대화의 영수증 길에는 닿지 않는다', () => {
  assert.equal((surface.match(/case 'memory\.upkeep\.notice':\s*\n\s*memoryUpkeepNotice\(event\.notice\);\s*\n\s*return;/g) ?? []).length, 1)
  assert.equal((surface.match(/bridgeMemoryUpkeepField\(bridgeState\)/g) ?? []).length, 3, '정의 하나와 상태를 읽는 두 곳')
  const section = surface.split('  // EGD-DESIGN-V9-MEMUPKEEP-JS-BEGIN')[1].split('  // EGD-DESIGN-V9-MEMUPKEEP-JS-END')[0]
  assert.doesNotMatch(section, /receipt|threads|messages|membrain/i)
  assert.match(surface, /agentName: id => /)
})

test('새 모양은 정해진 자리에만 있고, 색과 글자 크기는 이 화면의 토큰을 쓴다', () => {
  const css = read('overlay/CSS/eg-desk-surface.uc.css'), end = css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */')
  const own = css.slice(css.indexOf('/* ---- what the memory put right by itself (EGDESK_MEMORY_UPKEEP) ----'), end)
  assert.ok(own.length > 200 && own.length < 6000)
  assert.equal(css.split('egd-ontology-upkeep').length, own.split('egd-ontology-upkeep').length, '다른 곳에는 없다')
  assert.doesNotMatch(own, /:has\(|!important|backdrop-filter|\u2014|\u2013|#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\(/i)
  for (const line of own.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(row => row.includes('{') && !row.trim().startsWith('@'))) assert.ok(line.trim().startsWith(':root.egd-design-virtual'), line)
  const used = new Set([...zoneSource.matchAll(/egd-ontology-upkeep-[a-z-]+/g)].map(([name]) => name)), styled = new Set([...own.matchAll(/egd-ontology-upkeep-[a-z-]+/g)].map(([name]) => name))
  for (const name of styled) assert.ok(used.has(name), `${name} 은 쓰는 곳이 없다`)
})
