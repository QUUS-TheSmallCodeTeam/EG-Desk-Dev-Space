import test from 'node:test'
import assert from 'node:assert/strict'
import { clampScreenSnapshot } from '../helper/egdesk-screen-snapshot.mjs'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

// Validate the entire original string. The label and punctuation are only removed for URL classification.
function checkText(value, opaque) {
  for (const field of ['title', 'summary', 'description', 'label', 'body', 'text', 'visibleText', 'meta']) {
    const content = field === 'visibleText' ? [value] : field === 'meta' ? { summary: value } : value
    const card = { id: 'item', boardId: 'B', title: '정상', kind: 'note', [field]: content }
    const cards = [card]
    const snapshot = clampScreenSnapshot({ windows: cards })
    const reason = `${field}: ${value}`
    assert.deepEqual(snapshot.windows.map(w => w.title), opaque ? [] : [card.title], reason)
    for (const roomScoped of [false, true]) {
      const result = redactLegacyToolPayload({ cards, board: { id: 'B' } }, { deskState: { cards }, roomScoped })
      assert.equal(result.cards.length, 1, reason)
      if (opaque) {
        assert.equal(result.cards[0].opaque, true, reason)
        assert.equal(JSON.stringify(result).includes('claude.ai'), false, reason)
      } else {
        assert.deepEqual(result.cards[0], card, reason)
      }
    }
  }
}

const doc = 'https://docs.example.test/report'
const auth = '//claude.ai/login'
for (const label of ['바로가기', '공개 문서', 'Docs', 'Help_2']) {
  for (const colon of [':', '：']) {
    for (const gap of ['', ' ']) {
      const prefix = label + colon + gap
      test(`public labeled URL: ${prefix}link`, () => {
        for (const link of [doc, `${doc} 참고`, `${doc},`, `${doc}.`, 'hTtPs://docs.example.test/report', 'HTTP://docs.example.test/report',
          `(${doc})`, `"${doc}"`, `'${doc}'`, `“${doc}”`, '(//docs.example.test/report)']) checkText(prefix + link, false)
      })
      test(`private labeled URL: ${prefix}link`, () => {
        for (const link of [`https:${auth}`, `hTtPs:${auth} 참고`, `"https:${auth}"`, `(https:${auth})`, `(${auth})`, `“${auth}”`]) checkText(prefix + link, true)
      })
    }
  }
}
for (const value of [auth, `(${auth})`, `“${auth}”`, `${auth} 자세히`, `보기 ${auth}`, `(${auth}) 참고`, `"${auth}" 참고`, `'${auth}' 참고`,
  `보기 ${auth},`, `보기 ${auth}.`, `${doc} ${auth}`, `문서: ${auth}`, `Docs： ${auth}`, `view-source:https:${auth}`]) {
  test(`private relative or wrapped URL: ${value}`, () => checkText(value, true))
}
test('relative public links and line comments remain public', () => {
  for (const value of ['//docs.example.test/report 자세히', '보기 (//docs.example.test/report)', '// comment', '문장 // 주석']) checkText(value, false)
})
test('labels must not change strict URL fields or turn a scheme into a label', () => {
  for (const key of ['url', 'uri', 'href', 'redirect_uri', 'lastObservedUrl']) {
    for (const value of [`바로가기:${doc}`, `Docs：${doc}`, `${auth} 자세히`]) {
      const card = { id: 'x', [key]: value }
      assert.equal(clampScreenSnapshot({ windows: [card] }).windows.length, 0)
      assert.equal(redactLegacyToolPayload({ cards: [card] }).cards[0].opaque, true)
    }
  }
  for (const text of ['HTTP:설정', 'HTTP:', `javascript:${doc}`, `data:${doc}`]) checkText(text, true)
})
