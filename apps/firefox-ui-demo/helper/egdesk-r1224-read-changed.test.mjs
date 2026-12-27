// 긴 파일을 나누어 읽는 사이에 앞부분이 바뀌면, 예전 앞부분과 새 뒷부분을 이어 붙여 답하던 일.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FILE_TOOL_NAMES, createFileToolsProvider } from './egdesk-file-tools.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const T = FILE_TOOL_NAMES
const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `거래 ${from + i}`)
function setup(t) {
  const root = fs.realpathSync(createPrivateQaTempDirectory('egdesk-read-changed-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const provider = createFileToolsProvider({ mode: () => 'on', ledger: { check: async () => ({ decision: 'allow' }) }, workspaceOf: () => root, limits: { lines: 4 } })
  let n = 0
  const as = conversationId => async (tool, args) => JSON.parse((await provider.dispatch({ conversationId, runId: 'T', answerId: `${conversationId}/T` }, { callId: `r${++n}`, tool, arguments: args })).contentItems[0].text)
  return { call: as('c'), other: as('d'), put: lines => fs.writeFileSync(path.join(root, '정산.md'), `${lines.join('\n')}\n`) }
}
const read = (call, offset) => call(T.read, { path: '정산.md', ...(offset ? { offset } : {}) })

test('나누어 읽는 사이 앞부분이 바뀌면 바뀌었다고 말하고 처음부터 읽게 한다', async t => {
  const h = setup(t)
  h.put(rows(1, 12))
  const first = await read(h.call)
  assert.equal(first.next, 5)
  h.put(['새로 들어온 거래', ...rows(1, 12)])
  const second = await read(h.call, first.next)
  assert.deepEqual([second.status, second.code, second.next, second.content], ['stale', 'FILE_CHANGED_SINCE_READ', 1, undefined])
  assert.match(second.note, /from line 1/)
  assert.equal((await read(h.other, 5)).status, 'read', '앞을 읽지 않은 다른 대화에는 말할 것이 없다')
  assert.match((await read(h.call)).content, /새로 들어온 거래/)
  assert.deepEqual([(await read(h.call, 5)).status, (await read(h.call, 9)).status], ['read', 'read'], '다시 읽으면 끝까지 읽힌다')
})

test('한 번 말한 뒤 그대로 이어 읽겠다면 읽힌다', async t => {
  const h = setup(t)
  h.put(rows(1, 12)); await read(h.call)
  h.put(['바뀜', ...rows(2, 12)])
  assert.equal((await read(h.call, 5)).status, 'stale')
  assert.equal((await read(h.call, 5)).status, 'read')
})

test('뒤에 덧붙기만 하는 기록 파일과 Agent가 스스로 고친 파일은 이어 읽는다', async t => {
  const h = setup(t)
  h.put(rows(1, 8)); await read(h.call)
  h.put(rows(1, 20))
  assert.equal((await read(h.call, 5)).status, 'read')
  h.put(rows(1, 3)); await read(h.call)
  h.put(rows(1, 9))
  assert.equal((await read(h.call, 5)).status, 'read', '끝까지 읽은 뒤에 덧붙어도 앞부분은 그대로다')
  await read(h.call)
  assert.equal((await h.call(T.edit, { path: '정산.md', mode: 'replace', oldString: '거래 2\n', newString: '거래 둘\n' })).status, 'edited')
  assert.equal((await read(h.call, 5)).status, 'read')
  await read(h.call)
  assert.equal((await h.call(T.undo, {})).status, 'undone')
  assert.equal((await read(h.call, 5)).status, 'read')
})
