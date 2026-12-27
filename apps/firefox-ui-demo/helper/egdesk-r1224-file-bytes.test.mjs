// 고친 곳 밖의 바이트는 그대로인지. 엑셀에서 저장한 옛 한글 CSV를 한 곳만 고쳐도 파일 전체의 한글이 깨지고, 되돌리기로도 돌아오지 않던 일.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { FILE_TOOL_NAMES, createFileToolsProvider } from './egdesk-file-tools.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const T = FILE_TOOL_NAMES
const sha = data => createHash('sha256').update(data).digest('hex')
// "거래처,금액\r\n대한상사,1000\r\n서울물류,2000\r\n"을 엑셀이 CP949로 저장한 바이트
const CP949 = Buffer.from('b0c5b7a1c3b32cb1ddbed70d0ab4ebc7d1bbf3bbe72c313030300d0abcadbfefb9b0b7f92c323030300d0a', 'hex')
// 어느 쪽으로도 옳게 읽히지 않는 바이트(라틴 글자 é, ü가 낱바이트로 든 것)
const LATIN = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x31, 0x0a, 0x67, 0x72, 0xfc, 0x0a, 0x31, 0x30, 0x30, 0x30, 0x0a])

function setup(t) {
  const root = fs.realpathSync(createPrivateQaTempDirectory('egdesk-file-bytes-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const provider = createFileToolsProvider({ mode: () => 'on', ledger: { check: async () => ({ decision: 'allow' }) }, workspaceOf: () => root })
  const run = { conversationId: 'c', runId: 'T', answerId: 'c/T' }
  let n = 0
  const file = name => path.join(root, name)
  return { root, file, put: (name, bytes) => fs.writeFileSync(file(name), bytes), bytes: name => fs.readFileSync(file(name)),
    call: async (tool, args) => JSON.parse((await provider.dispatch(run, { callId: `b${++n}`, tool, arguments: args })).contentItems[0].text) }
}
const same = (actual, expected, what) => assert.equal(actual.toString('hex'), expected.toString('hex'), what)

test('되돌리기는 지우기, 통째로 바꾸기, 고치기 전의 바이트를 그대로 돌려놓는다', async t => {
  const h = setup(t)
  for (const [name, bytes] of [['정산.csv', CP949], ['cafe.txt', LATIN], ['bom.csv', Buffer.from('\uFEFF거래처,금액\r\n대한상사,1000\r\n')]]) {
    for (const change of [{ mode: 'delete' }, { mode: 'write', content: '새 내용\n' }]) {
      h.put(name, bytes)
      const done = await h.call(T.edit, { path: name, ...change })
      assert.equal(done.status, 'edited', `${name} ${change.mode}`)
      assert.equal(fs.existsSync(h.file(name)), change.mode !== 'delete')
      assert.equal((await h.call(T.undo, { editId: done.editId })).status, 'undone')
      same(h.bytes(name), bytes, `${name} ${change.mode} 되돌리기`)
    }
  }
  h.put('bom.csv', Buffer.from('\uFEFF거래처,금액\r\n대한상사,1000\r\n'))
  const edited = await h.call(T.edit, { path: 'bom.csv', mode: 'replace', oldString: '1000', newString: '3000' })
  same(h.bytes('bom.csv'), Buffer.from('\uFEFF거래처,금액\r\n대한상사,3000\r\n'), '고친 곳 밖은 그대로')
  await h.call(T.undo, { editId: edited.editId })
  same(h.bytes('bom.csv'), Buffer.from('\uFEFF거래처,금액\r\n대한상사,1000\r\n'), '고치기 되돌리기')
})

test('옳게 읽히지 않는 파일은 한 곳만 고치기 전에 멈추고, 파일은 그대로 두고, 까닭을 말한다', async t => {
  const h = setup(t)
  h.put('cafe.txt', LATIN)
  for (const change of [{ mode: 'replace', oldString: '1000', newString: '3000' }, { mode: 'replace', oldString: 'café', newString: 'cafe' }, { mode: 'diff', diff: '--- a/cafe.txt\n+++ b/cafe.txt\n@@ -3,1 +3,1 @@\n-1000\n+3000\n' }]) for (const dryRun of [true, false]) {
    const refused = await h.call(T.edit, { path: 'cafe.txt', ...change, dryRun })
    assert.deepEqual([refused.status, refused.code, refused.written, refused.path], ['refused', 'FILE_ENCODING_UNKNOWN', false, 'cafe.txt'], change.mode)
    assert.match(refused.note, /nothing was changed/i)
    same(h.bytes('cafe.txt'), LATIN, change.mode)
  }
  assert.equal((await h.call(T.undo, {})).status, 'nothing_to_undo', '하지 않은 고침은 되돌릴 것도 없다')
  // 지우기만 든 diff는 고치기가 아니라 지우기다
  const gone = await h.call(T.edit, { path: 'cafe.txt', mode: 'diff', diff: '--- a/cafe.txt\n+++ /dev/null\n' })
  assert.deepEqual([gone.status, gone.kind], ['edited', 'delete'])
  await h.call(T.undo, {})
  assert.equal(sha(h.bytes('cafe.txt')), sha(LATIN))
})

test('엑셀에서 저장한 옛 한글 CSV는 읽기와 찾기에서 한글이 보이고, 고치면 같은 방식으로 저장되고 고친 곳 밖은 그대로다', async t => {
  const h = setup(t)
  h.put('정산.csv', CP949)
  const read = await h.call(T.read, { path: '정산.csv' })
  assert.equal(read.content, '1: 거래처,금액\r\n2: 대한상사,1000\r\n3: 서울물류,2000\r\n4: ')
  assert.deepEqual([read.encoding, read.sha256], ['cp949', sha(CP949)])
  const found = await h.call(T.search, { pattern: '서울물류' })
  assert.deepEqual(found.matches.map(m => [m.path, m.line, m.text]), [['정산.csv', 3, '서울물류,2000\r']])

  const edited = await h.call(T.edit, { path: '정산.csv', mode: 'replace', oldString: '대한상사,1000', newString: '대한무역,3000', expectedSha256: sha(CP949) })
  const after = Buffer.from('b0c5b7a1c3b32cb1ddbed70d0ab4ebc7d1b9abbfaa2c333030300d0abcadbfefb9b0b7f92c323030300d0a', 'hex')
  same(h.bytes('정산.csv'), after, '고친 뒤')
  assert.deepEqual([edited.status, edited.encoding, edited.sha256], ['edited', 'cp949', sha(after)])
  assert.match(edited.diff, /-대한상사,1000[^]*\+대한무역,3000/)
  assert.equal((await h.call(T.undo, {})).status, 'undone')
  same(h.bytes('정산.csv'), CP949, '되돌린 뒤')

  const byDiff = await h.call(T.edit, { path: '정산.csv', mode: 'diff', diff: '--- a\n+++ b\n@@ -2,1 +2,1 @@\n-대한상사,1000\n+대한무역,3000\n' })
  assert.equal(byDiff.status, 'edited')
  same(h.bytes('정산.csv'), after, 'diff로 고친 뒤')
  // 통째로 바꿔도 엑셀에서 열리던 방식 그대로 저장한다
  assert.deepEqual((({ status, encoding }) => [status, encoding])(await h.call(T.edit, { path: '정산.csv', mode: 'write', content: '합계\r\n' })), ['edited', 'cp949'])
  same(h.bytes('정산.csv'), Buffer.from('c7d5b0e80d0a', 'hex'), '통째로 바꾼 뒤')
})

test('그 방식으로 적을 수 없는 글자가 들어오면 고치지 않고 어느 글자인지 말한다', async t => {
  const h = setup(t)
  h.put('정산.csv', CP949)
  for (const change of [{ mode: 'replace', oldString: '1000', newString: '1000 ✅' }, { mode: 'write', content: '합계 ✅' }]) for (const dryRun of [true, false]) {
    const refused = await h.call(T.edit, { path: '정산.csv', ...change, dryRun })
    assert.deepEqual([refused.status, refused.code, refused.character, refused.written], ['refused', 'EDIT_CHARACTER_NOT_IN_ENCODING', '✅', false])
    assert.match(refused.note, /nothing was changed/i)
    same(h.bytes('정산.csv'), CP949, change.mode)
  }
})

test('UTF-8 파일의 BOM과 섞인 줄바꿈은 고친 곳 밖에서 그대로고, 새 파일은 UTF-8이다', async t => {
  const h = setup(t)
  const mixed = Buffer.from('\uFEFF이름,값\r\n가,1\n나,2\r\n다,3')
  h.put('섞임.csv', mixed)
  assert.equal((await h.call(T.read, { path: '섞임.csv' })).encoding, undefined, 'UTF-8은 따로 말하지 않는다')
  await h.call(T.edit, { path: '섞임.csv', mode: 'replace', oldString: '나,2', newString: '나,20' })
  same(h.bytes('섞임.csv'), Buffer.from('\uFEFF이름,값\r\n가,1\n나,20\r\n다,3'))
  await h.call(T.undo, {})
  same(h.bytes('섞임.csv'), mixed)
  await h.call(T.edit, { path: '새.csv', mode: 'write', content: '합계\r\n' })
  same(h.bytes('새.csv'), Buffer.from('합계\r\n'))
})

test('어느 쪽으로도 읽히지 않는 파일은 읽을 때부터 글자가 깨져 보인다고 말한다', async t => {
  const h = setup(t)
  h.put('cafe.txt', LATIN)
  const read = await h.call(T.read, { path: 'cafe.txt' })
  assert.equal(read.encoding, 'unknown')
  assert.match(read.note, /could not be read/)
})
