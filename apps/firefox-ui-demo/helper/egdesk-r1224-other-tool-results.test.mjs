// 카드 읽기처럼 파일도 명령도 아닌 도구의 큰 결과가 Claude에서 통째로 오류가 되던 일. 앞부분이 오고, 어디를 얼마나 줄였는지 말해야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { desk } from './egdesk-r1224-tool-results.fixture.mjs'
import { createPageToolsProvider } from './egdesk-page-tools.mjs'
import { fitToolResultText, toolResultSize } from './egdesk-tool-result-size.mjs'

const row = i => `${i}번째 거래: 12월 "배차" 정산 확인 바랍니다. 거래처 이름과 금액, 상차지와 하차지를 함께 맞춰 봅니다.`
const PAGE = { url: 'https://site.example/settle?id=7', title: '배차 정산 안내', documentId: 'doc-1', text: Array.from({ length: 118 }, (_, i) => row(i + 1).repeat(2)),
  interactiveElements: Array.from({ length: 80 }, (_, i) => ({ ref: `button-${i + 1}`, role: 'button', tag: 'button', label: `${i + 1}번째 거래 자세히 보기`, href: '', value: '' })) }
const browser = { dispatch: async () => ({ success: true, contentItems: [{ type: 'inputText', text: JSON.stringify({ observationId: 'obs-1', snapshot: PAGE }) }] }) }
// 카드 도구는 카드를 맡긴 말에만 실린다. 여기서는 맡기는 절차 대신, 실제 카드 읽기가 만든 결과를 같은 길로 보낸다.
const page = createPageToolsProvider({ mode: () => 'on', browser })
const cards = { providerId: 'test-cards', specs: () => page.specs().filter(spec => spec.name === 'egdesk_card_read').map(spec => ({ ...spec, name: 'test_card_read' })),
  dispatch: (run, event) => page.dispatch({ ...run, browserBinding: { cards: [{ cardId: 'card-1', permission: 'observe' }] } }, { ...event, tool: 'egdesk_card_read' }) }
const fits = (answer, what) => assert.ok(answer.size <= answer.limit, `${what}: ${answer.size} / ${answer.limit}`)

test('Claude: 글이 긴 카드를 읽으면 앞부분이 오고, 몇 줄 가운데 몇 줄인지 말한다', async t => {
  const d = desk(t, { providers: [cards] })
  for (const said of ['첫 말', '이어서 보낸 말']) {
    await d.say(said)
    const read = await d.act('test_card_read', { cardId: 'card-1' })
    assert.equal(read.isError, false, `${said}: ${read.text.slice(0, 300)}`)
    assert.deepEqual([read.body.status, read.body.cardId, read.body.host, read.body.title, read.body.truncated], ['read', 'card-1', 'site.example', '배차 정산 안내', true])
    assert.ok(read.body.lines.length > 20, `앞의 줄이 넉넉히 온다: ${read.body.lines.length}`)
    assert.deepEqual(read.body.lines, PAGE.text.slice(0, read.body.lines.length), '온 줄은 한 글자도 다르지 않다')
    const cut = read.body.shortened.find(place => place.at === 'lines')
    assert.equal(cut.shown, read.body.lines.length)
    assert.ok(cut.of > cut.shown)
    assert.match(read.body.note, /did not see/, '못 본 부분이 있으면 말하게 한다')
    fits(read, '카드 읽기')

    const controls = await d.act('test_card_read', { cardId: 'card-1', mode: 'structure' })
    assert.equal(controls.isError, false, controls.text.slice(0, 300))
    assert.ok(controls.body.lines.length > 5 && controls.body.elements.length > 5, '글과 단추가 모두 온다')
    for (const [i, element] of controls.body.elements.entries()) assert.deepEqual([element.ref, element.label], [`button-${i + 1}`, `${i + 1}번째 거래 자세히 보기`], '단추 번호와 이름은 잘리지 않는다')
    assert.match(controls.body.forYouOnly, /Not for the person/)
    fits(controls, '단추까지 읽기')
    await d.finish()
  }
})

const claude = toolResultSize('claude')
const fitted = value => { const text = fitToolResultText(JSON.stringify(value), 'claude', null, { anyField: true }); return text === null ? null : { text, body: JSON.parse(text), size: claude.measure(text) } }

test('안쪽에 든 긴 글도 줄이고, 번호와 주소는 반만 보내지 않는다', () => {
  const address = `https://site.example/${'a1b2'.repeat(900)}`
  const out = fitted({ status: 'observed', observationId: 'obs-77', snapshot: { url: 'https://site.example/a', address, text: Array.from({ length: 300 }, (_, i) => row(i)).join('\n'), count: 300 }, note: '먼저 있던 말' })
  assert.ok(out.size <= claude.limit, `${out.size}`)
  assert.deepEqual([out.body.status, out.body.observationId, out.body.snapshot.url, out.body.snapshot.count, out.body.truncated], ['observed', 'obs-77', 'https://site.example/a', 300, true])
  assert.ok([address, ''].includes(out.body.snapshot.address), '주소는 통째로 오거나 아예 오지 않는다')
  assert.ok(out.body.snapshot.text.startsWith(row(0)))
  const places = Object.fromEntries(out.body.shortened.map(place => [place.at, place]))
  assert.equal(places['snapshot.text'].shown, out.body.snapshot.text.length)
  assert.match(out.body.note, /^먼저 있던 말/)
})

test('긴 항목이 든 목록은 항목마다 앞부분이 오고, 짧은 항목은 그대로다', () => {
  const out = fitted({ items: [{ id: 'n1', text: '짧은 글' }, { id: 'n2', text: row(1).repeat(80) }, { id: 'n3', text: row(2).repeat(80) }, { id: 'n4', text: '끝의 짧은 글' }] })
  assert.ok(out.size <= claude.limit)
  assert.deepEqual(out.body.items.map(item => item.id), ['n1', 'n2', 'n3', 'n4'])
  assert.deepEqual([out.body.items[0].text, out.body.items[3].text], ['짧은 글', '끝의 짧은 글'])
  assert.ok(out.body.items[1].text.length > 300 && out.body.items[2].text.length > 300)
  assert.deepEqual(out.body.shortened.map(place => place.at), ['items[1].text', 'items[2].text'])
})

test('한도 안의 결과는 글자 하나 바뀌지 않고, 줄일 수 없는 것은 전처럼 오류로 남는다', () => {
  const small = JSON.stringify({ status: 'read', lines: ['하나'] })
  assert.equal(fitToolResultText(small, 'claude', null, { anyField: true }), small)
  assert.equal(fitted(Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`field_${i}`, `value ${i}`]))), null, '작은 칸만으로 넘치면 줄이지 않는다')
  assert.equal(fitToolResultText('글'.repeat(9000), 'claude', null, { anyField: true }), null, '글로만 된 결과는 건드리지 않는다')
  assert.equal(fitToolResultText(JSON.stringify({ text: row(1).repeat(200) }), 'claude'), null, '따로 말하지 않으면 파일과 명령의 결과만 줄인다')
})

test('큰 결과를 여러 모양으로 넣어도 늘 한도 안이고 옳은 JSON이다', () => {
  let seed = 11
  const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
  const make = depth => {
    const kind = random(depth > 3 ? 3 : 5)
    if (kind === 0) return row(random(99)).repeat(random(12))
    if (kind === 1) return '🙂"\\'.repeat(random(300))
    if (kind === 2) return random(1000)
    if (kind === 3) return Array.from({ length: random(14) }, () => make(depth + 1))
    return Object.fromEntries(Array.from({ length: 1 + random(6) }, (_, i) => [`k${i}`, make(depth + 1)]))
  }
  let shortened = 0
  for (let i = 0; i < 300; i++) {
    const value = { id: `result-${i}`, a: make(0), b: make(0), c: make(0) }
    const out = fitted(value)
    if (out === null) continue
    assert.ok(out.size <= claude.limit, `${i}: ${out.size}`)
    assert.equal(out.body.id, `result-${i}`)
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(out.text), false, '그림 글자가 반으로 잘리지 않는다')
    if (out.body.shortened) shortened++
  }
  assert.ok(shortened > 20, `${shortened}`)
})
