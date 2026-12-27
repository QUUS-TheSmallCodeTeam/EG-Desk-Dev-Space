import test from 'node:test'
import assert from 'node:assert/strict'
import { clampScreenSnapshot } from '../helper/egdesk-screen-snapshot.mjs'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

const doc = 'https://docs.example.test/한글?q=100%25'
const common = { boardId: 'B', threadId: 'T', clientThreadId: 'C', conversationId: 'D' }
const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f466}'
const face = '\u{1f600}'
const ordinary = {
  https: { url: doc, kind: 'browser' },
  file: { kind: 'file', sourceRef: { uri: 'file:///demo' } },
  task: { kind: 'task', uri: 'task://graph/1' },
  coord: { location: { x: 0, y: 3 } },
  origin: { origin: 'user' },
  browserOrigin: { origin: 'null', kind: 'browser' },
  reader: { url: 'about:reader?url=' + encodeURIComponent(doc), kind: 'browser' },
  wss: { url: 'wss://docs.example.test/p', kind: 'browser' },
  emoji: { url: 'https://docs.example.test/' + family },
  meta: { meta: { origin: 'user', status: 'done', location: 'section: intro' } },
  nested: { meta: { cards: [{ id: 'b', title: '공개' }] } },
  ko: { title: '공개 한글 ' + family },
  long119: { title: '가'.repeat(119) + face + '끝' },
  long120: { title: '가'.repeat(120) + '끝' },
  body: { visibleText: ['가'.repeat(16000) + face] },
  titleNote: { title: 'Note: 회의록' },
  titleTask: { title: 'Task: 회의록' },
  titleData: { title: 'Data: 매출 분석' },
  titleAbout: { title: 'About: 우리 팀' },
  source: { sourceRef: { uri: 'file:///demo', type: 'file' }, kind: 'file' },
  titleUrl: { title: 'https://docs.example.test/page' },
  percent: { title: '공정률 90%FF' },
  comment: { visibleText: ['// comment'] },
  idTask: { id: 'task:123', kind: 'task', uri: 'task://graph/1' },
  idFile: { id: 'file:123', kind: 'file', uri: 'file:///demo' },
  idNote: { id: 'note:123' },
  text: { visibleText: ['Task: 회의록'] },
  nestedCtx: { meta: { board: { id: 'B' }, thread: { id: 'T' } } },
}
const rows = Object.entries(ordinary).map(([name, data]) => [name, [{ id: 'x', kind: 'note', title: '공개', ...common, ...data }]])
rows.push(['shared', [{ id: 'p', opaque: true, ...common }, { id: 'x', title: '공개', ...common }]],
  ['sharedNested', [{ id: 'p', opaque: true, board: { id: 'B' } }, { id: 'x', title: '공개', board: { id: 'B' } }]])

for (const [name, cards] of rows) {
  test(`INT normal: ${name}`, () => {
    const card = cards.at(-1)
    const expected = { id: card.id, kind: card.kind || '', title: card.title.slice(0, 120), board: '',
      rect: null, z: null, selected: false, focused: false }
    assert.deepEqual(clampScreenSnapshot({ windows: cards }).windows, [expected])
    for (const roomScoped of [false, true]) {
      const out = redactLegacyToolPayload({ cards, board: { id: 'B' } }, { deskState: { cards }, roomScoped })
      assert.equal(out.cards.length, cards.length)
      if (cards.length === 2) assert.equal(out.cards[0].opaque, true)
      if (name === 'reader' || name === 'wss') {
        assert.equal(out.cards[0].opaque, true)
        assert.equal(out.cards[0].title, '')
        assert.equal(out.cards[0].url, null)
      } else {
        const expectedCard = { ...card }
        for (const key of ["title", "url"]) {
          if (expectedCard[key]) expectedCard[key] = expectedCard[key].replaceAll("\u200d", "")
        }
        assert.deepEqual(out.cards.at(-1), expectedCard)
      }
    }
  })
}

test('shared ownership IDs are not aliases; explicit nested card references still count', () => {
  for (const key of ['board', 'thread', 'clientThread', 'conversation', 'account', 'workspace', 'profile', 'session']) {
    const common = { [key]: { id: 'shared' } }
    const cards = [{ id: 'p', opaque: true, ...common }, { id: 'x', title: 'public', ...common },
      { id: 'other', [key]: { id: 'shared', viewId: 'p' }, title: 'private' }]
    assert.deepEqual(clampScreenSnapshot({ windows: cards }).windows.map(w => w.title), ['public'], key)
    assert.deepEqual(redactLegacyToolPayload({ cards }).cards.map(c => c.title), [undefined, 'public', ''], key)
  }
})

for (const size of [4091, 4092, 4093, 4096, 10000]) {
  test(`alias order: ${size}`, () => {
    const aux = Array(size).fill(0)
    for (const marker of [
      { opaque: true, aux, id: 'x', cardId: 'y' }, { opaque: true, id: 'x', aux, cardId: 'y' },
      { opaque: true, id: 'x', cardId: 'y', aux }, { opaque: true, nested: { viewId: 'y' }, aux, id: 'x' },
      { aux, id: 'x', nested: [{ frameId: 'card: y' }], opaque: true },
    ]) {
      const cards = [{ id: 'x', title: 'hidden' }, { id: 'y', title: 'hidden' }, { id: 'ok', title: 'public' }, marker]
      const controls = cards.slice(0, 3).map(c => ({ label: c.title, windowId: c.id }))
      const snap = clampScreenSnapshot({ windows: cards, controls })
      assert.deepEqual(snap.windows.map(w => w.title), ['public'])
      assert.deepEqual(snap.controls.map(c => c.label), ['public'])
      for (const roomScoped of [true, false]) {
        const out = redactLegacyToolPayload({ cards }, { roomScoped })
        assert.doesNotMatch(JSON.stringify(out), /hidden/)
        assert.equal(out.cards.find(c => c.id === 'ok')?.title, 'public')
      }
    }
  })
}

test('unresolved aliases cannot expose duplicates or controls', () => {
  const deep = Array.from({ length: 80 }).reduce(node => ({ child: node }), { viewId: 'x' })
  for (const aux of [deep, [...Array.from({ length: 20000 }, () => ({})), { viewId: 'x' }]]) {
    const cards = [{ id: 'x', title: 'hidden' }, { opaque: true, aux }]
    const snap = clampScreenSnapshot({ windows: cards, controls: [{ windowId: 'x', label: 'hidden' }] })
    assert.doesNotMatch(JSON.stringify(snap), /hidden/)
    assert.doesNotMatch(JSON.stringify(redactLegacyToolPayload({ cards })), /hidden/)
  }
})
