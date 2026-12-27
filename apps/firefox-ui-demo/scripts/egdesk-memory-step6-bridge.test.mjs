import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pagesForPeople } from '../helper/egdesk-memory-upkeep-view.mjs'
import { windowLogRevert } from '../helper/egdesk-ontology-window-log.mjs'
import { openProfileStore } from '../helper/egdesk-profile-store.mjs'
import { wikiOfEveryAgent } from '../helper/egdesk-wiki-agent-read.mjs'
import { HOUR, ask, only, replace, world } from './egdesk-memory-step6.support.mjs'

// 기억·위키 6걸음, 브리지 쪽: 화면이 자동 정리가 켜졌는지 알고, 정리된 것을 사람이 읽는 말로 받고, 통합 위키의 항목이 누구 것인지 안다.
// 진짜 저장소와 가짜 엔진만 쓴다. 떠 있는 앱, 모델, 창에는 닿지 않는다.
const BASE_FIELDS = ['id', 'reason']
/** What the call returned before this step, taken out of the richer one. */
const asBefore = history => ({ changes: history.changes.map(row => ({ ...row, items: row.items.map(item => only(item, BASE_FIELDS)) })),
  pages: history.pages.map(({ title, agentLabel, canUndo, ...row }) => row) })

test('GET /ontology/graph 는 자동 정리가 켜져 있을 때만 upkeep: true 를 싣고, 없으면 글자 하나 달라지지 않는다', async t => {
  const w = world(t), store = w.store
  const [status, plain] = await ask({ store }, 'GET', '/ontology/graph')
  assert.equal(status, 200)
  assert.equal('upkeep' in plain, false)
  const before = JSON.stringify(plain)
  for (const upkeep of [undefined, null, () => null, {}, { on: () => false }, { on: () => 'on' }, { on: () => { throw new Error('closed') } }]) {
    const [code, body] = await ask({ store, ...(upkeep === undefined ? {} : { upkeep }) }, 'GET', '/ontology/graph')
    assert.equal(code, 200)
    assert.equal(JSON.stringify(body), before)
  }
  for (const upkeep of [w.upkeep, () => w.upkeep]) {
    const [, { upkeep: mark, ...rest }] = await ask({ store, upkeep }, 'GET', '/ontology/graph')
    assert.equal(mark, true)
    assert.equal(JSON.stringify(rest), before)
  }
  await w.upkeep.close()
  assert.equal('upkeep' in (await ask({ store, upkeep: w.upkeep }, 'GET', '/ontology/graph'))[1], false, '닫힌 뒤에는 되돌릴 곳이 없다')
})

test('기한이 지나 치워진 기억: 내용, 주제, 지금 상태와 되돌리는 방법이 붙고, 되살리면 되살린 것으로 보인다', async t => {
  const w = world(t)
  const over = w.note('대한물산 할인은\n1월 1일까지예요', { expiresAt: new Date(w.now - HOUR).toISOString() })
  await w.sweep()
  const [row] = w.history().changes
  assert.equal(row.kind, 'expire_overdue')
  assert.deepEqual(row.items, [{ id: over, reason: null, label: '대한물산 할인은 1월 1일까지예요', aboutLabel: '대한물산', currentStatus: 'expired', actionKind: 'restore_fact', canUndo: true }])
  assert.deepEqual(w.history(false).changes[0].items, row.items, '되살리기는 창 로그가 꺼져 있어도 된다')
  assert.deepEqual(asBefore(w.history()), w.upkeep.history())

  assert.equal(w.upkeep.restore({ factId: over }).status, 'restored')
  const [back, away] = w.history().changes
  assert.equal(back.kind, 'memory_restore')
  assert.deepEqual(only(back.items[0], ['id', 'currentStatus', 'actionKind', 'canUndo']), { id: over, currentStatus: 'active', actionKind: 'none', canUndo: false })
  assert.deepEqual(only(away.items[0], ['currentStatus', 'actionKind', 'canUndo']), { currentStatus: 'active', actionKind: 'restore_fact', canUndo: false })
  assert.deepEqual(asBefore(w.history()), w.upkeep.history())
})

test('같은 말이 두 번이라 치워진 기억: 이유가 그대로 오고, 창 로그에서 되돌린 것은 reverted 로 보인다', async t => {
  const w = world(t)
  w.note('대한물산 결제 조건은 30일이에요')
  const second = w.note('대한물산 결제 조건은  30일이에요')
  w.now += 25 * HOUR
  await w.sweep()
  const item = w.item(second)
  assert.deepEqual(only(item, ['reason', 'currentStatus', 'actionKind', 'canUndo']), { reason: 'duplicate', currentStatus: 'shelved', actionKind: 'restore_fact', canUndo: true })
  const [{ changeId }] = w.history().changes
  assert.equal(windowLogRevert({ store: w.store, changeId }).status, 'reverted')
  assert.deepEqual(only(w.item(second), ['currentStatus', 'canUndo']), { currentStatus: 'reverted', canUndo: false })
  assert.ok(w.history().changes[0].revertedAt)
})

test('바뀐 값: 새 내용과 이전 값이 함께 오고, 되돌리기는 창 로그가 켜져 있을 때만 된다. 되돌린 뒤에도 무엇이었는지 남는다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '이제 45일로 바뀌었어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 이제 45일로 바뀌었어')
  const next = w.node(old).supersededBy
  const [row] = w.history().changes
  assert.equal(row.kind, 'fact_note')
  assert.deepEqual(row.items.map(item => item.id), [old, next], '예전처럼 옛 기억과 새 기억 둘 다 있다')
  assert.deepEqual(row.items[1], { id: next, reason: 'said_new_value', mode: 'replace', label: '대한물산 결제 조건은 45일이에요', aboutLabel: '대한물산', oldValue: '대한물산 결제 조건은 30일이에요',
    currentStatus: 'active', actionKind: 'revert_change', canUndo: true })
  assert.deepEqual(only(row.items[0], ['actionKind', 'canUndo']), { actionKind: 'none', canUndo: false }, '되돌리기는 한 번이면 된다')
  assert.equal(w.item(next, false).canUndo, false, '창 로그가 꺼져 있으면 눌러도 갈 곳이 없다')
  assert.equal(w.item(next, false).actionKind, 'revert_change')
  assert.deepEqual(asBefore(w.history()), w.upkeep.history())

  assert.equal(windowLogRevert({ store: w.store, changeId: row.changeId }).status, 'reverted')
  assert.equal(w.node(next), undefined)
  assert.deepEqual(only(w.item(next), ['label', 'oldValue', 'currentStatus', 'actionKind', 'canUndo']),
    { label: '대한물산 결제 조건은 45일이에요', oldValue: '대한물산 결제 조건은 30일이에요', currentStatus: 'reverted', actionKind: 'revert_change', canUndo: false })
})

test('대표님이 확인한 기억과 다른 값: 고쳐진 것이 아니라 서로 다른 내용으로 온다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '45일로 바꿨어')] })
  const sure = w.note('대한물산 결제 조건은 30일이에요', { provenance: { auto: false, confirmedByPerson: true } })
  await w.say('대한물산 결제 조건 45일로 바꿨어')
  const [row] = w.history().changes
  assert.equal(row.items.length, 1)
  assert.deepEqual(only(row.items[0], ['mode', 'label', 'otherValue', 'currentStatus', 'actionKind', 'canUndo']),
    { mode: 'conflict', label: '대한물산 결제 조건은 45일이에요', otherValue: '대한물산 결제 조건은 30일이에요', currentStatus: 'active', actionKind: 'revert_change', canUndo: true })
  assert.equal('oldValue' in row.items[0], false)
  assert.equal(w.node(sure).supersededBy, undefined)

  // 새 값이 이미 있을 때는 어긋난다는 표시만 남는다.
  const twin = w.note('대한물산 담당자는 세 명이에요'), other = w.note('대한물산 담당자는 네 명이에요')
  w.store.noteDisagreement({ factId: twin, againstId: other, provenance: { conflict: 'conflict', reason: 'said_new_value' } })
  const [mark] = w.history().changes
  assert.equal(mark.kind, 'memory_disagreement')
  assert.deepEqual(only(mark.items[0], ['id', 'mode', 'label', 'otherValue', 'actionKind', 'canUndo']),
    { id: other, mode: 'conflict', label: '대한물산 담당자는 네 명이에요', otherValue: '대한물산 담당자는 세 명이에요', actionKind: 'revert_change', canUndo: true })
  assert.equal(windowLogRevert({ store: w.store, changeId: mark.changeId }).status, 'reverted')
  assert.deepEqual(only(w.history().changes[0].items[0], ['currentStatus', 'canUndo']), { currentStatus: 'reverted', canUndo: false })
  assert.deepEqual(asBefore(w.history()), w.upkeep.history())
})

test('바뀐 값이 그 뒤에 또 바뀌었으면 앞의 것은 되돌릴 수 있다고 하지 않는다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '45일로 바뀌었어'), replace('대한물산 결제 조건은 60일이에요', '60일로 바뀌었어')] })
  w.store.revertChange(w.store.changeLog().at(-1).changeId) // the seed fact would be asked about too
  w.about = w.store.applyFactNote({ newConcept: { label: '한빛상사', body: '거래처' }, label: '메모', text: '한빛상사 결제 조건은 30일이에요', provenance: { confirmationId: 'seed-2', auto: true, turn: { conversationId: 'c-old', runId: 'r-s', answerId: 'a-s' } } }).thingId
  await w.say('한빛상사 결제 조건은 45일로 바뀌었어')
  await w.say('한빛상사 결제 조건은 60일로 바뀌었어')
  const cards = w.history().changes.filter(row => row.kind === 'fact_note').map(row => row.items.at(-1))
  assert.deepEqual(cards.map(item => item.canUndo), [true, false])
  assert.equal(cards[1].currentStatus, 'superseded')
})

test('치워진 위키 쪽: 제목과 Agent 이름이 붙고, 되살리면 다시 되돌릴 수 있다고 하지 않는다', async t => {
  const w = world(t, { names: { 'p-jian': '지안' } }), file = path.join(w.root, 'price.md')
  writeFileSync(file, '# 단가표\n')
  for (const agentId of ['p-jian', 'agent-main', 'p-gone']) w.wiki.putPage({ agentId, id: `page-${agentId}`, title: `단가 ${agentId}`, body: 'A상품은 1,200원', sourceRef: 'file://root-1/price.md' })
  rmSync(file)
  await w.sweep()
  await w.fire()
  const pages = Object.fromEntries(w.history().pages.map(row => [row.agentId, row]))
  assert.deepEqual(only(pages['p-jian'], ['title', 'agentLabel', 'canUndo', 'reason']), { title: '단가 p-jian', agentLabel: '지안', canUndo: true, reason: 'source_missing' })
  assert.equal(pages['agent-main'].agentLabel, '공통')
  assert.equal('agentLabel' in pages['p-gone'], false, '이름을 모르면 지어내지 않는다')
  assert.deepEqual(asBefore(w.history()), w.upkeep.history())
  assert.equal(w.upkeep.restore({ agentId: 'p-jian', pageId: 'page-p-jian' }).status, 'restored')
  assert.equal(w.history().pages.find(row => row.agentId === 'p-jian').canUndo, false)
  w.wiki.forgetEntry({ agentId: 'p-gone', itemType: 'page', id: 'page-p-gone' })
  const gone = w.history().pages.find(row => row.agentId === 'p-gone')
  assert.deepEqual([gone.canUndo, 'title' in gone], [false, false], '지운 쪽의 제목은 다시 나오지 않는다')
})

/** The line of the bridge itself, over a real profile store: a copy of it here would prove nothing. */
const bridgeLabelOf = profileStore => {
  const line = /^    agentLabelOf: (.*),$/m.exec(readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8'))
  return new Function('profileStore', `return ${line[1]}`)(profileStore)
}

test('주인 이름을 알 수 없는 쪽이 섞여 있어도 치워진 쪽은 모두 보이고 되돌릴 수 있다. 삭제한 Agent의 이름은 나오지 않는다', async t => {
  let profiles = null
  const w = world(t, { agentLabelOf: id => bridgeLabelOf(profiles)(id) }), file = path.join(w.root, 'price.md')
  const opened = profiles = openProfileStore({ dataDir: path.join(w.dir, 'chat'), ownerHash: 'local-desktop-v1' })
  t.after(() => opened.close())
  const [kept, shelved, deleted] = ['지안', '하린', '도윤'].map(name => profiles.createDraft({ name }).id)
  profiles.archive(shelved)
  profiles.delete(deleted)
  assert.equal(profiles.get(deleted).lifecycle, 'deleted')
  for (const odd of ['agent_ops', 'team.sales', 'Sales-1']) assert.throws(() => profiles.get(odd), { code: 'INVALID_PROFILE_ID' }, '위키는 받지만 프로필 저장소는 받지 않는 id')
  const owners = ['agent-main', 'agent_ops', 'team.sales', 'Sales-1', kept, shelved, deleted]
  writeFileSync(file, '# 단가표\n')
  owners.forEach((agentId, i) => w.wiki.putPage({ agentId, id: `page-${i}`, title: `단가 ${i}`, body: 'A상품은 1,200원', sourceRef: 'file://root-1/price.md' }))
  rmSync(file)
  await w.sweep()
  await w.fire()
  const shownBy = () => Object.fromEntries(w.history().pages.map(row => [row.agentId, [row.title, row.canUndo, row.agentLabel]]))
  assert.deepEqual(shownBy(), Object.fromEntries(owners.map((agentId, i) => [agentId, [`단가 ${i}`, true, { 'agent-main': '공통', [kept]: '지안', [shelved]: '하린' }[agentId]]])))
  assert.doesNotMatch(JSON.stringify(w.history()), /도윤/)
  assert.deepEqual(['agent_ops', 'team.sales', 'Sales-1', 'prof-unknown', deleted, kept].map(bridgeLabelOf(profiles)), [null, null, null, null, null, '지안'], '브리지가 넘기는 것부터 던지지 않는다')
  assert.deepEqual(asBefore(w.history()), w.upkeep.history())
  profiles.close()
  assert.deepEqual(shownBy(), Object.fromEntries(owners.map((agentId, i) => [agentId, [`단가 ${i}`, true, agentId === 'agent-main' ? '공통' : undefined]])), '프로필 저장소가 닫혀도 이름만 빠진다')
  profiles = null
  assert.equal(Object.keys(shownBy()).length, owners.length, '프로필 저장소가 없어도 같다')
})

test('치워진 쪽 하나를 읽다 실패하면 그 쪽만 말없이 빠지고, 볼 수 있는지 모르는 제목은 내놓지 않는다', () => {
  const wiki = { aclPolicy: () => null, hasStore: () => true, checkSourceAcl: ref => { if (ref === 'odd') throw new Error('acl'); return { allowed: ref !== 'no' } },
    getStore: agentId => { if (agentId === 'broken') throw new Error('store'); return { getPage: id => ({ id, title: `제목 ${id}`, state: 'archived', sourceRef: id }) } } }
  const pages = [['broken', 'a'], ['p-1', 'odd'], ['p-1', 'no'], ['p-2', 'b'], ['p-3', 'c']].map(([agentId, pageId]) => ({ agentId, pageId, reason: 'source_missing' }))
  const shown = pagesForPeople({ wiki, pages, agentLabelOf: id => { if (id === 'p-2') throw new Error('name'); return `이름 ${id}` } })
  assert.deepEqual(shown.map(row => [row.pageId, row.title, row.agentLabel, row.canUndo]),
    [['a', undefined, '이름 broken', false], ['odd', undefined, '이름 p-1', false], ['no', undefined, '이름 p-1', false], ['b', '제목 b', undefined, true], ['c', '제목 c', '이름 p-3', true]])
})

/** Whether the window log would take each change back now, asked without doing it. */
const wouldRevert = (w, changeId) => windowLogRevert({ store: { changeLog: () => w.store.changeLog(), revertChange: () => ({}) }, changeId }).status === 'reverted'
const offered = w => Object.fromEntries(w.history().changes.flatMap(row => row.items.filter(item => item.actionKind === 'revert_change').map(item => [item.id, item.canUndo])))

test('고친 기억 뒤에 다른 정리나 되살림이 있으면 되돌릴 수 있다고 하지 않는다. 창 로그가 받아 주는 것만 내놓는다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '이제 45일로 바뀌었어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 이제 45일로 바뀌었어')
  const next = w.node(old).supersededBy, swap = w.history().changes[0].changeId
  const same = (canUndo, why) => { assert.deepEqual(offered(w), { [next]: canUndo }, why); assert.equal(wouldRevert(w, swap), canUndo, why) }
  same(true, '바로 뒤에는 된다')
  w.note('대한물산 담당자는 세 명이에요', { provenance: { auto: false, confirmedByPerson: true } })
  same(true, '대표님이 한 일은 다른 칸이라 막지 않는다')
  const over = w.note('대한물산 할인은 1월 1일까지예요', { expiresAt: new Date(w.now - HOUR).toISOString() })
  await w.sweep()
  assert.equal(w.node(over).status, 'expired')
  same(false, '뒤에 다른 기억이 치워졌다')
  assert.equal(w.item(over).canUndo, true, '치워진 기억은 차례와 상관없이 되살린다')
  assert.equal(w.upkeep.restore({ factId: over }).status, 'restored')
  same(false, '되살린 것도 한 번의 정리로 남는다')
  assert.deepEqual(only(w.item(next), ['currentStatus', 'actionKind']), { currentStatus: 'active', actionKind: 'revert_change' }, '되돌린 것이 아니라 지금 값이다')
  // 뒤의 것이 되돌려지면 차례가 돌아온다.
  for (const { changeId } of w.history().changes.filter(row => ['memory_restore', 'expire_overdue'].includes(row.kind))) assert.equal(windowLogRevert({ store: w.store, changeId }).status, 'reverted')
  same(true, '뒤의 것을 모두 되돌렸다')
})

test('서로 다르다는 표시도 뒤에 다른 정리가 있으면 되돌릴 수 있다고 하지 않는다', async t => {
  const w = world(t), twin = w.note('대한물산 담당자는 세 명이에요'), other = w.note('대한물산 담당자는 네 명이에요')
  w.store.noteDisagreement({ factId: twin, againstId: other, provenance: { source: 'memory-upkeep', auto: true, conflict: 'conflict', reason: 'said_new_value' } })
  assert.deepEqual(offered(w), { [other]: true })
  w.note('대한물산 할인은 1월 1일까지예요', { expiresAt: new Date(w.now - HOUR).toISOString() })
  await w.sweep()
  assert.deepEqual(offered(w), { [other]: false })
})

test('차례는 기록 전체로 따진다: 목록에 나오지 않는 기록이 그 칸의 가장 새것이어도 되돌릴 수 있다고 하지 않는다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '이제 45일로 바뀌었어')] })
  const old = w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 이제 45일로 바뀌었어')
  const [{ changeId }] = w.history().changes, whole = w.store.changeLog.bind(w.store)
  assert.deepEqual(Object.values(offered(w)), [true])
  t.mock.method(w.store, 'changeLog', () => [...whole(), { changeId: 'chg-other', at: new Date(w.now).toISOString(), kind: 'memory_restore', provenance: { source: 'another-writer' }, changes: [{ collection: 'nodes', key: old, before: {}, after: {} }] }])
  assert.equal(w.history().changes.length, 1)
  assert.deepEqual([Object.values(offered(w)), wouldRevert(w, changeId)], [[false], false])
})

test('비밀값과 기억하지 말라고 한 값은 사람용 글자로도 나오지 않고, 긴 글은 글자 사이에서 잘린다', async t => {
  const w = world(t), past = { expiresAt: new Date(w.now - HOUR).toISOString() }
  const sample = 'sk-' + 'dummy'.repeat(10)
  const long = w.note(`${'가'.repeat(158)}😀끝끝`, past)
  const secret = w.note(`대한물산 열쇠는 ${sample} 예요`, past)
  const gone = w.note('대한물산 비밀 할인은 70%예요', past)
  await w.sweep()
  assert.equal(w.item(long).label, `${'가'.repeat(158)}…`)
  assert.equal(JSON.stringify(w.history()).includes(sample), false)
  assert.doesNotMatch(JSON.stringify(w.history()), /dummydummy/)
  assert.ok(w.item(secret).label)
  w.store.applyMemoryForbid({ factId: gone, provenance: { confirmationId: 'forbid-1' } })
  assert.doesNotMatch(JSON.stringify(w.history()), /70%/)
  const hidden = w.item(gone)
  if (hidden) assert.deepEqual([hidden.canUndo, 'label' in hidden], [false, false])
})

test('GET /ontology/upkeep/history 는 창 로그 스위치를 함께 보고 사람용 필드를 준다', async t => {
  const w = world(t, { answers: [replace('대한물산 결제 조건은 45일이에요', '45일로 바뀌었어')] })
  w.note('대한물산 결제 조건은 30일이에요')
  await w.say('대한물산 결제 조건은 45일로 바뀌었어')
  for (const [windowLog, canUndo] of [[true, true], [() => true, true], [false, false], [null, false]]) {
    const [status, body] = await ask({ store: w.store, upkeep: () => w.upkeep, windowLog }, 'GET', '/ontology/upkeep/history')
    assert.equal(status, 200)
    assert.equal(body.status, 'ok')
    assert.equal(body.changes[0].items.at(-1).canUndo, canUndo)
    assert.deepEqual(asBefore(body), w.upkeep.history())
  }
})

test('통합 위키의 항목마다 어느 Agent의 기억인지 적혀 있고, 한 Agent를 정해 물은 답은 그대로다', t => {
  const w = world(t)
  w.wiki.putPage({ agentId: 'agent-main', id: 'page-main', title: '공통 규칙', body: '공통' })
  w.wiki.putPage({ agentId: 'p-jian', id: 'page-jian', title: '견적 규칙', body: '부가세는 따로' })
  const tab = wikiOfEveryAgent(w.wiki)
  assert.deepEqual(Object.fromEntries(tab.listIndex({}).items.map(item => [item.id, item.agentId])), { 'page-main': 'agent-main', 'page-jian': 'p-jian' })
  assert.deepEqual(tab.listIndex({ agentId: 'p-jian' }).items, w.wiki.listIndex({ agentId: 'p-jian' }).items)
  assert.deepEqual(tab.listIndex({}).items.map(({ agentId, ...item }) => item).sort((a, b) => a.id.localeCompare(b.id)),
    ['p-jian', 'agent-main'].flatMap(agentId => w.wiki.listIndex({ agentId, newestEvents: Infinity }).items.map(({ agentId: _, ...item }) => item)))
})
