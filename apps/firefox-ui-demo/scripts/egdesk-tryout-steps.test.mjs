import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readPlace, readShortcut, stepTables, typeThrough } from './egdesk-tryout-steps.mjs'

const inChrome = (fn, names, ...args) => vm.runInNewContext('(' + String(fn) + ')', names)(...args)

test('화면에 적혀 있지 않은 단축키만 골라낸다. 글을 치고 고치는 키와 자리를 옮기는 키는 단축키가 아니다', () => {
  // 메뉴에는 되돌리기의 단축키가 적혀 있고, 다른 카드에 가린 줄의 것은 보이지 않는다.
  const texts = [['배치 되돌리기', true], ['⌘Z', true], ['⇧⌘ D', true], ['⌘B', false], ['Esc로 닫기', true]]
  const all = texts.map(([data, visible], i) => ({ value: undefined, childNodes: [{ nodeType: 3, data }], checkVisibility: () => true, visible, contains: node => node === all[i], getBoundingClientRect: () => ({ left: 0, top: i * 20, width: 60, height: 20 }) }))
  all.push({ value: '', placeholder: '찾기 (⌘K)', childNodes: [], checkVisibility: () => true, visible: true, contains: node => node === all[5], getBoundingClientRect: () => ({ left: 0, top: 100, width: 60, height: 20 }) })
  const read = (name, writing = false) => { const got = inChrome(readShortcut, { document: { querySelectorAll: () => all, activeElement: { matches: () => writing }, elementFromPoint: (_, y) => { const el = all[Math.floor(y / 20)]; return el.visible ? el : { contains: () => false } } } }, name); return got && [got.keys, got.shown] }
  assert.deepEqual(['Cmd+z', 'Cmd+Shift+d', 'Cmd+k', 'Escape'].map(name => read(name)), [['Cmd+z', true], ['Cmd+Shift+d', true], ['Cmd+k', true], ['Escape', true]])
  assert.deepEqual(['Cmd+Shift+z', 'Cmd+b', 'Cmd+a', 'Delete', 'n'].map(name => read(name)[1]), [false, false, false, false, false])
  assert.deepEqual(['Backspace', 'Shift+Left', 'n', 'Tab'].map(name => read(name, true)), [null, null, null, null])
  assert.deepEqual(['Tab', 'Down', 'Enter'].map(name => read(name)), [null, null, null])
  assert.deepEqual(read('Cmd+a', true), ['Cmd+a', false])
  // 이미 글을 적은 칸의 안내 글은 보이지 않는다.
  all[5].value = '정산'
  assert.equal(read('Cmd+k')[1], false)
})

test('쓰던 칸, 커서, 보던 자리, 놓인 카드들의 자리를 읽고, 덮인 만큼을 안다', () => {
  const field = { id: '', value: '오늘 할 일', selectionStart: 5, scrollTop: 12, closest: selector => selector.startsWith('input') ? field : { id: 'memo-1' }, contains: node => node === field, getBoundingClientRect: () => ({ left: 0, top: 0, width: 60, height: 60 }) }
  const read = (activeElement, covered = 0) => JSON.parse(JSON.stringify(inChrome(readPlace, { window: { __egdesk: { state: { zoom: 1, pan: { x: 4, y: 8 } } } }, document: { activeElement, elementFromPoint: x => x < covered ? {} : field, querySelectorAll: () => [{ id: 'memo-1', offsetLeft: 10, offsetTop: 20, offsetWidth: 200, offsetHeight: 160 }] } })))
  const cards = { 'memo-1': [10, 20, 200, 160] }
  assert.deepEqual(read(field, 25), { field: 'memo-1', text: '오늘 할 일', caret: 5, view: { zoom: 1, x: 4, y: 8, scroll: 12 }, open: 6, cards })
  assert.deepEqual(read({ closest: () => null }), { field: null, text: null, caret: null, view: { zoom: 1, x: 4, y: 8, scroll: 0 }, open: 0, cards })
})

/** 메모 하나와 커서가 있는 화면. 끼어든 뒤 무엇이 달라지는지를 steal이 정한다. */
async function write(text, steal = () => {}) {
  const at = { field: 'memo-1', text: '오늘 할 일\n', caret: 7, view: { zoom: 1, x: 0, y: 0, scroll: 0 }, open: 9, cards: { 'memo-1': [10, 20, 200, 160], page: [300, 20, 400, 300] } }, calls = []
  const type = async part => { calls.push(part); if (at.field === 'memo-1') { at.text = at.text.slice(0, at.caret) + part + at.text.slice(at.caret); at.caret += [...part].length } }
  const row = await typeThrough(text, { by: 'AI가 표를 놓음', run: async () => { calls.push('끼어듦'); steal(at) } }, { type, place: async () => structuredClone(at), wait: async () => {} })
  return { row, calls, text: at.text }
}

test('문장을 반쯤 쳤을 때 끼어들고, 그대로면 이어 친 글까지 남은 것으로 적는다', async () => {
  const { row, calls, text } = await write('앞치마 빌리기', at => { at.cards.table = [300, 400, 380, 220] })
  assert.deepEqual(calls, ['앞치마', '끼어듦', ' 빌리기'])
  assert.equal(text, '오늘 할 일\n앞치마 빌리기')
  assert.deepEqual(row, { kind: 'interrupt', by: 'AI가 표를 놓음', kept: ['쓰던 칸', '쓰던 글', '커서 자리', '보던 자리', '놓여 있던 카드', '이어 친 글'], lost: [], covered: false })
})

test('끼어든 것이 커서를 가져가거나 화면이나 카드를 옮기거나 쓰던 칸을 덮으면 그것을 적는다', async () => {
  const taken = await write('앞치마 빌리기', at => { at.field = 'chat'; at.text = ''; at.caret = 0 })
  assert.deepEqual([taken.row.kept, taken.row.lost], [['보던 자리', '놓여 있던 카드'], ['쓰던 칸', '쓰던 글', '커서 자리', '이어 친 글']])
  const moved = await write('앞치마 빌리기', at => { at.view = { zoom: 1, x: -300, y: 0, scroll: 0 }; at.open = 4 })
  assert.deepEqual([moved.row.lost, moved.row.covered], [['보던 자리'], true])
  for (const change of [cards => { cards.page[0] += 40 }, cards => { delete cards.page }]) assert.deepEqual((await write('앞치마 빌리기', at => change(at.cards))).row.lost, ['놓여 있던 카드'])
})

test('표 셋은 합계에 묻힌 걸음을 내고, 이 칸이 없던 기록의 단축키는 못 잼이다', () => {
  const step = (seq, more) => ({ seq, kind: 'click', target: '메모 닫기', match: 'same', missed: null, back: null, shot: '00' + seq + '.png', ...more })
  const key = (seq, shortcut, more) => step(seq, { kind: 'key', target: '메모 본문', shortcut, ...more })
  const runs = {
    a: [step(1, { stuck: '지우는 것인지 접는 것인지 모르겠다' }), key(2, { keys: 'Cmd+z', shown: false }, { expect: '방금 쓴 글이 사라진다', stuck: '되돌리는 단추가 없다' }), key(3, { keys: 'Cmd+k', shown: true }), key(4, null), key(5, undefined, { input: 'webdriver-text' })],
    b: [step(1, { stuck: '닫으면 | 사라지나' }), step(2, { target: null, stuck: '빈 곳을 눌러도 되나', match: 'different' }), { seq: 3, kind: 'interrupt', by: 'AI가 표를 놓고 승인을 물음', kept: ['쓰던 글'], lost: [], covered: false, shot: '003.png' }, { seq: 4, kind: 'interrupt', lost: ['커서'], returnSteps: 2, shot: '004.png' }],
    old: [key(1, undefined)],
  }
  const text = stepTables([{ name: '첫째', run: 'a' }, { name: '둘째', run: 'b' }, { name: '옛것', run: 'old' }, { name: '못 연 것', run: null }], run => runs[run].map(row => JSON.stringify(row)).join('\n'))
  const rows = text.split('\n').filter(row => row.startsWith('| ') && !row.startsWith('| ---'))
  assert.deepEqual(rows, [
    '| 회차 | 걸음 | 누른 키 | 하려던 것 | 화면에서 못 찾은 것 | 누르기 전 그림 |',
    '| 첫째 | 2 | Cmd+z | 방금 쓴 글이 사라진다 | 되돌리는 단추가 없다 | 002.png |',
    '| 옛것 |  | 못 잼 |  |  |  |',
    '| 누른 것 | 회차 수 | 걸음은 | 처음 온 사람이 막힐 만한 점 |',
    '| 메모 닫기 | 2 | 기대대로 2 | 지우는 것인지 접는 것인지 모르겠다 (첫째, 001.png) / 닫으면 / 사라지나 (둘째, 001.png) |',
    '| 메모 본문 | 1 | 기대대로 1 | 되돌리는 단추가 없다 (첫째, 002.png) |',
    '| 상자가 없는 곳 | 1 | 어긋남 1 | 빈 곳을 눌러도 되나 (둘째, 002.png) |',
    '| 회차 | 끼어든 것 | 그대로인 것 | 사라진 것 | 돌아온 동작 수 | 쓰던 칸이 가려짐 | 그림 |',
    '| 둘째 | AI가 표를 놓고 승인을 물음 | 쓰던 글 | 없음 | 못 잼 | 아니오 | 003.png |',
    '| 둘째 | 스스로 다른 일을 하고 옴 | 못 잼 | 커서 | 2 | 못 잼 | 004.png |',
  ])
  assert.equal(stepTables([{ name: '조용한 회차', run: 'q' }], () => JSON.stringify(step(1)) + '\n'), '화면에 적혀 있지 않은 단축키로 간 걸음: 없음\n\n멈칫한 곳: 없음\n\n끼어든 뒤: 없음')
})
