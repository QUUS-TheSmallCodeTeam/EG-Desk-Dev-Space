// 엑셀에서 'CSV'로 저장한 옛 한글(CP949) 파일이 파일 카드에서 글로 보이고, 대화에 붙이면 Agent가 읽는지. 전에는 카드가 "이 형식은 편집할 수 없습니다."라고만
// 했고, 붙인 파일은 읽을 수 없는 형식으로 넘어갔다. 파일 자체는 어느 길에서도 바뀌지 않고, 새 파일로 저장하면 원래와 같은 방식으로 저장된다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createEGDeskFileService } from './egdesk-file-service.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const TEXT = '거래처,금액\r\n대한상사,1000\r\n서울물류,2000\r\n'
// 위 글을 엑셀이 CP949로 저장한 바이트
const CP949 = Buffer.from('b0c5b7a1c3b32cb1ddbed70d0ab4ebc7d1bbf3bbe72c313030300d0abcadbfefb9b0b7f92c323030300d0a', 'hex')
const EDITED = Buffer.from('b0c5b7a1c3b32cb1ddbed70d0ab4ebc7d1bbf3bbe72c333030300d0abcadbfefb9b0b7f92c323030300d0a', 'hex')

function folder(t) {
  const root = fs.realpathSync(createPrivateQaTempDirectory('egdesk-old-korean-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
async function desk(t) {
  const root = folder(t), draftStore = await openEGDeskManagedDraftStore({ directory: folder(t), ownerScope: 'old-korean' })
  t.after(() => draftStore.close())
  const service = createEGDeskFileService({
    draftStore,
    createOnlyAdapter: { capability: 'descriptor-relative-create-only', async createFile({ rootPath, relativeDirectory, fileName, bytes }) {
      const target = path.join(rootPath, relativeDirectory, fileName)
      fs.writeFileSync(target, bytes, { flag: 'wx' })
      const stat = fs.statSync(target, { bigint: true })
      return { created: true, sha256: sha(bytes), size: bytes.length, dev: String(stat.dev), ino: String(stat.ino) }
    } },
  })
  const { directoryId } = await service.registerRoot(root)
  const id = async name => (await service.listDirectory({ directoryId })).entries.find(entry => entry.name === name).id
  return { root, service, directoryId, id }
}

test('옛 한글 CSV가 파일 카드에서 글로 열리고, 고친 사본을 새 파일로 저장하면 같은 방식으로 저장된다', async t => {
  const h = await desk(t)
  fs.writeFileSync(path.join(h.root, '정산.csv'), CP949)
  const fileId = await h.id('정산.csv')
  const read = await h.service.readFile({ fileId })
  assert.deepEqual([read.kind, read.text, read.encoding, read.sha256], ['text', TEXT, 'cp949', sha(CP949)])
  assert.deepEqual(Buffer.from(read.bytesBase64, 'base64'), CP949)
  const draft = await h.service.createDraft({ fileId })
  assert.equal(draft.text, TEXT)
  assert.equal((await h.service.sourceStatus({ draftId: draft.id })).status, 'unchanged')
  const save = (from, fileName) => h.service.saveAs({ draftId: from.id, expectedHead: from.head, directoryId: h.directoryId, fileName, operationId: `save-${fileName}` })
  await save(draft, '그대로.csv')
  assert.deepEqual(fs.readFileSync(path.join(h.root, '그대로.csv')), CP949, '고치지 않은 사본은 한 바이트도 다르지 않다')
  await assert.rejects(h.service.updateDraft({ draftId: draft.id, expectedHead: draft.head, text: 'x', operationId: 'other',
    openedAs: { baseText: '다른 글', sourceHash: draft.sourceHash, sourceRevision: draft.sourceRevision, fileId } }), { code: 'INVALID_DRAFT' })
  const edited = await h.service.updateDraft({ draftId: draft.id, expectedHead: draft.head, text: TEXT.replace('1000', '3000'), operationId: 'edit',
    openedAs: { baseText: draft.baseText, sourceHash: draft.sourceHash, sourceRevision: draft.sourceRevision, fileId } })
  const receipt = await save(edited, '고침.csv')
  assert.deepEqual(fs.readFileSync(path.join(h.root, '고침.csv')), EDITED)
  assert.equal(receipt.encodingChanged, undefined)
  assert.deepEqual(fs.readFileSync(path.join(h.root, '정산.csv')), CP949, '원본은 그대로')
})

test('옛 한글 방식에 없는 글자를 적었으면 엑셀이 바로 읽는 UTF-8로 저장하고, 그랬다고 알린다', async t => {
  const h = await desk(t)
  fs.writeFileSync(path.join(h.root, '정산.csv'), CP949)
  const draft = await h.service.createDraft({ fileId: await h.id('정산.csv') })
  const text = TEXT.replace('대한상사', '대한상사 😀')
  const edited = await h.service.updateDraft({ draftId: draft.id, expectedHead: draft.head, text, operationId: 'edit' })
  const receipt = await h.service.saveAs({ draftId: edited.id, expectedHead: edited.head, directoryId: h.directoryId, fileName: '새.csv', operationId: 'save' })
  assert.deepEqual(fs.readFileSync(path.join(h.root, '새.csv')), Buffer.from(`\uFEFF${text}`), '글자를 하나도 잃지 않는다')
  assert.deepEqual(receipt.encodingChanged, { from: 'cp949', to: 'utf-8', missing: '😀' })
})

test('바깥에서 UTF-8로 다시 저장된 파일은 손대지 않은 사본도 그 방식을 따른다', async t => {
  const h = await desk(t)
  fs.writeFileSync(path.join(h.root, '정산.csv'), CP949)
  const draft = await h.service.createDraft({ fileId: await h.id('정산.csv') })
  fs.writeFileSync(path.join(h.root, '정산.csv'), `${TEXT}부산운송,3000\r\n`)
  const next = await h.service.createDraft({ fileId: await h.id('정산.csv'), replaces: draft.id, expectedHead: draft.head, operationId: 'swap' })
  await h.service.saveAs({ draftId: next.id, expectedHead: next.head, directoryId: h.directoryId, fileName: '사본.csv', operationId: 'save' })
  assert.equal(fs.readFileSync(path.join(h.root, '사본.csv'), 'utf8'), `${TEXT}부산운송,3000\r\n`)
})

test('대화에 붙인 옛 한글 CSV는 표로 읽히고, 보관한 원본 바이트는 그대로다', async t => {
  const root = folder(t), cwd = path.join(root, 'work'), owner = 'email:synthetic\x40example.invalid'
  fs.mkdirSync(cwd); fs.writeFileSync(path.join(cwd, '정산.csv'), CP949)
  const store = new ImmutableContextStore({ dataDir: path.join(root, 'state'), allowedRoots: [cwd] })
  const captured = await store.capture(owner, 'room', { id: 'a', kind: 'file', sourceRef: { path: path.join(cwd, '정산.csv') }, captureScope: { type: 'file' } })
  assert.deepEqual([captured.hash, captured.shape.format, captured.shape.readable], [sha(CP949), 'table', true])
  assert.deepEqual(captured.transformations, [{ type: 'text-encoding', from: 'cp949', fromHash: sha(CP949), toHash: sha(Buffer.from(TEXT)) }], '가린 것이 없으니 가렸다고 적지 않는다')
  assert.equal((await store.readProjection(owner, captured.sourceId)).text, TEXT)
  assert.equal((await store.inspect(owner, captured.sourceId)).source.text, TEXT)
  assert.deepEqual(await store.readBlob(owner, captured.hash), CP949)
})
