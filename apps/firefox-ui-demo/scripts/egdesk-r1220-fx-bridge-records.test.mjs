import test from 'node:test'
import assert from 'node:assert/strict'
import { clampScreenSnapshot } from '../helper/egdesk-screen-snapshot.mjs'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

const privateMarks = [
  { opaque: new Boolean(true) }, { opaque: [true] }, { meta: [{ opaque: true }] },
  { metadata: { privateBrowsing: true } }, { auth_opaque: new String('true') },
  { visibility: 'owner-private-dm' }, { opaque: true }, { meta: { opaque: true } },
]
for (const key of ['cards', 'windows', 'visibleCards', 'selectedCards', 'frames', 'connections', 'connectors']) {
  test(`record opacity is independent of ${key} presence and length`, () => {
    for (const marker of privateMarks) {
      const item = { id: 'p', description: 'HIDE', ...marker }
      for (const list of [undefined, [], [{ id: 'ok', title: 'PUBLIC' }]]) {
        const payload = list ? { ...item, [key]: list } : item
        for (const roomScoped of [true, false]) {
          const out = redactLegacyToolPayload(payload, { roomScoped })
          assert.doesNotMatch(JSON.stringify(out), /HIDE/)
          assert.equal(out.opaque, true)
          if (list?.length) assert.equal(out[key][0].title, 'PUBLIC')
        }
      }
    }
  })
}

test('full URLs inside free text remain checked, labels are not URL fields', () => {
  for (const key of ['title', 'summary', 'description', 'label', 'text', 'body', 'visibleText']) {
    const make = value => ({ id: 'x', kind: 'note', [key]: key === 'visibleText' ? [value] : value })
    for (const text of ['HTTP: 요청 결과', 'Note: 회의록', 'Documentation: https://docs.example.test/guide', 'task://graph/1 https://docs.example.test/guide', '참고(https://docs.example.test/guide)']) {
      assert.equal(clampScreenSnapshot({ windows: [make(text)] }).windows.length, 1, key)
    }
    for (const text of ['https://claude.ai/login', 'Open https://claude.ai/login now', 'Known: https://docs.example.test/ and https://claude.ai/login', 'about:config', 'view-source:https://claude.ai/login',
      'task://graph/1 https://claude.ai/login', '주소(https://claude.ai/login)', '링크:https://claude.ai/login', 'Blob: https%3A%2F%2Fclaude.ai%2Flogin']) {
      assert.equal(clampScreenSnapshot({ windows: [make(text)] }).windows.length, 0, `${key}: ${text}`)
      assert.equal(redactLegacyToolPayload({ cards: [make(text)] }).cards[0].opaque, true)
    }
  }
  for (const key of ['url', 'uri', 'href', 'redirect_uri', 'lastObservedUrl']) {
    assert.equal(clampScreenSnapshot({ windows: [{ id: 'x', [key]: 'HTTP: 요청 결과' }] }).windows.length, 0)
  }
})
