import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { crc32, deflateSync } from 'node:zlib'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { claudeTurnContent } from './claude-engine-adapter.mjs'
import { createCodexEngineAdapter } from './codex-engine-adapter.mjs'
import { modelTakesPictures, readCodexModelCatalog } from './codex-model-catalog.mjs'
import { CHAT_PICTURE_ENGINES, CHAT_PICTURE_LIMIT, MAX_CHAT_PICTURE_SIDE, MAX_ROOM_PICTURE_BYTES, createChatPictureHttpHandler, createChatPictures } from './egdesk-chat-picture.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { boardDeliveryIntent, boardHasScopedResources, boardSendPlan, boardTurnFields, foldBoardMemberAnswers } from '../overlay/resources/EGDeskBoardThread.sys.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

// Every picture here is a drawn pattern. No real engine is called: the engines
// below only write down the request they were given.
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}
function png({ width = 6, height = 4, seed = 0, extra = [], pixels = null } = {}) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0
  const rows = Buffer.alloc(height * (width + 1))
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rows[y * (width + 1) + 1 + x] = pixels ? pixels[y * width + x] : (x * 7 + y * 3 + seed) % 256
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), ...extra, chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
function jpeg({ orientation = 1 } = {}) {
  const segment = (marker, data) => { const head = Buffer.alloc(4); head.writeUInt16BE(0xff00 | marker, 0); head.writeUInt16BE(data.length + 2, 2); return Buffer.concat([head, data]) }
  const tiff = Buffer.alloc(60)
  tiff.write('MM', 0, 'latin1'); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4); tiff.writeUInt16BE(2, 8)
  tiff.writeUInt16BE(0x0112, 10); tiff.writeUInt16BE(3, 12); tiff.writeUInt32BE(1, 14); tiff.writeUInt16BE(orientation, 18)
  tiff.writeUInt16BE(0x8825, 22); tiff.writeUInt16BE(4, 24); tiff.writeUInt32BE(1, 26); tiff.writeUInt32BE(38, 30)
  tiff.write('37.5665N126.9780E', 40, 'latin1')
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])), segment(0xfe, Buffer.from('camera 1234')),
    segment(0xdb, Buffer.concat([Buffer.from([0]), Buffer.alloc(64, 1)])), segment(0xc0, Buffer.from([8, 0, 16, 0, 16, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1])),
    segment(0xc4, Buffer.alloc(17)), segment(0xda, Buffer.from([3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0])), Buffer.from([0x12, 0x34, 0x56, 0xff, 0xd9])])
}
const OWNER = 'email:owner\x40example.com'
const b64 = bytes => bytes.toString('base64')

function setup(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-chat-picture-')
  const open = []
  t.after(async () => { for (const store of open) { try { store.close() } catch {} } await rm(dataDir, { recursive: true, force: true }) })
  // A helper as it starts: the same folder, nothing in memory.
  const start = ({ failTurn = false, models = null, profiles = null } = {}) => {
    const calls = [], store = openChatStore({ dataDir: path.join(dataDir, 'chat'), ownerScope: 'local-desktop-test' }), pictures = createChatPictures({ dataDir })
    open.push(store)
    let count = open.length * 100
    const state = { failTurn }
    const answer = engine => async (method, params) => {
      calls.push({ engine, method, params: structuredClone(params) })
      if (method === 'thread/start') return { thread: { id: `${engine}-${++count}` }, cwd: '/work', model: `${engine}-model` }
      if (method === 'thread/resume') return { thread: { id: params.threadId, turns: state.turnsOf?.(params.threadId) || [] }, cwd: '/work' }
      if (method === 'config/read') return { config: { developer_instructions: null } }
      if (method === 'thread/unsubscribe') return { status: 'unsubscribed' }
      if (method === 'thread/fork') return { thread: { id: `${engine}-branch-${++count}`, forkedFromId: params.threadId }, cwd: '/work', model: `${engine}-model` }
      if (method === 'turn/start') {
        if (state.failTurn) throw state.failure?.() || Object.assign(new Error('refused'), { code: -32000, definite: true })
        return { turn: { id: `${engine}-turn-${++count}`, status: 'inProgress', items: [] } }
      }
      return {}
    }
    const codex = createCodexEngineAdapter({ request: answer('codex'), respond: () => true, ...(models ? { getModels: () => models } : {}) })
    const other = id => {
      const call = answer(id)
      return { id, describe: () => ({ id, status: 'ready', version: '1', profiles: [{ id: `${id}-default`, active: true }] }), refresh: async () => ({}),
        capabilities: () => new Set(['stream', 'resume', 'interrupt']), ownerKey: () => `${id}-account`, isReady: () => true,
        startThread: p => call('thread/start', p), resumeThread: p => call('thread/resume', p), releaseThread: p => call('thread/unsubscribe', p),
        startTurn: p => call('turn/start', p), interruptTurn: () => call('turn/interrupt', {}), respond: () => true, subscribe: () => () => {}, dispose: async () => {} }
    }
    const chat = new CodexChatRuntime({ engines: [codex, other('claude'), other('antigravity')], store, requireStore: true, getOwnerKey: () => OWNER, pictures, ...(profiles ? { profiles } : {}) })
    registerConversationForgetters(chat, { chatPictures: pictures })
    for (const id of ['codex', 'claude', 'antigravity']) chat.setConnection(id, true)
    const finish = run => chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn: { id: run.runId, status: 'completed', items: [] } } })
    return { calls, chat, store, pictures, state, finish, turns: () => calls.filter(call => call.method === 'turn/start') }
  }
  const files = () => { const root = path.join(dataDir, 'chat-pictures'); return existsSync(root) ? readdirSync(root).flatMap(name => readdirSync(path.join(root, name)).filter(file => file !== 'sent').map(file => path.join(root, name, file))) : [] }
  return { dataDir, start, files }
}
// The engine says the person's words back while it answers, without the picture.
const wordsBack = (h, run, requestId, text) => h.chat.handleNotification({ method: 'item/completed', params: { threadId: run.conversationId, turnId: run.runId, item: { type: 'userMessage', id: `said-${requestId}`, clientId: requestId, content: [{ type: 'text', text }] } } })
const noise = (seed, side) => { const out = Buffer.alloc(side * side); let n = seed; for (let at = 0; at < out.length; at++) { n ^= n << 13; n ^= n >>> 17; n ^= n << 5; out[at] = n } return png({ width: side, height: side, pixels: out }) }
const code = value => error => { assert.equal(error.code, value, error.message); return true }

test('a photo loses its place and camera before it is held, and only real pictures are taken', async () => {
  const pictures = createChatPictures()
  assert.ok(jpeg().includes('37.5665N'), 'the source names a place')
  const row = await pictures.add({ name: '/사진/여행.jpg', imageBase64: b64(jpeg()) })
  assert.deepEqual([row.name, row.mediaType, row.width, row.height], ['여행.jpg', 'image/jpeg', 16, 16])
  const sent = Buffer.from(pictures.read(row.pictureId).imageBase64, 'base64')
  for (const secret of ['37.5665N', '126.9780E', 'Exif', 'camera']) assert.equal(sent.includes(secret), false, secret)
  assert.equal(row.pictureId, `pic-${createHash('sha256').update(sent).digest('hex')}`)
  // The name does not decide the kind; the bytes do.
  assert.equal((await pictures.add({ name: 'a.jpg', imageBase64: b64(png()) })).mediaType, 'image/png')
  const cases = {
    svg: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), gif: Buffer.from('GIF89a0000000000'), words: Buffer.from('not a picture'), cut: png().subarray(0, 50),
    turned: jpeg({ orientation: 6 }), wide: png({ width: MAX_CHAT_PICTURE_SIDE + 1, height: 1 }), moving: png({ extra: [chunk('acTL', Buffer.alloc(8))] }),
  }
  for (const [name, bytes] of Object.entries(cases)) await assert.rejects(pictures.add({ name: `${name}.png`, imageBase64: b64(bytes) }), code('CHAT_PICTURE_REDRAW'), name)
  await assert.rejects(pictures.add({ name: 'a.png', imageBase64: 'data:image/png;base64,AAAA' }), code('CHAT_PICTURE_INPUT'))
  await assert.rejects(pictures.add({ name: 'a.png', imageBase64: b64(png()), url: 'https://example.com' }), code('CHAT_PICTURE_INPUT'))
})

test('a protected name is refused wherever it is written, even on a real picture', async t => {
  const { dataDir } = setup(t), pictures = createChatPictures()
  const folder = path.join(dataDir, '.ssh'); mkdirSync(folder); writeFileSync(path.join(folder, 'a.png'), png())
  const imageBase64 = b64(png())
  for (const input of [{ name: 'id_rsa' }, { name: '.env' }, { name: 'a.png', path: path.join(folder, 'a.png') }, { name: 'a.png', relativePath: '.ssh/a.png' }, { name: 'a.png', path: path.join(dataDir, 'gone.png') }]) {
    await assert.rejects(pictures.add({ ...input, imageBase64 }), code('CHAT_PICTURE_PROTECTED'), JSON.stringify(input))
  }
  const row = await pictures.add({ name: 'a.png', imageBase64 })
  assert.throws(() => pictures.forMessage([{ pictureId: row.pictureId, name: 'id_rsa' }], { engineId: 'codex', clientThreadId: 'ui' }), code('CHAT_PICTURE_PROTECTED'))
})

test('Codex gets the picture once with its words; asking twice or opening again does not send it again', async t => {
  const { start, files } = setup(t), h = start()
  const row = await h.pictures.add({ name: '표.png', imageBase64: b64(png()) })
  const body = { message: '이 표를 읽어 줘', clientThreadId: 'ui-1', requestId: 'req-1', engineId: 'codex', pictures: [{ pictureId: row.pictureId, name: '표.png' }] }
  const run = await h.chat.send(body)
  // codex 0.180.0 UserInput: {type:'image', url} beside {type:'text', text, text_elements}
  assert.deepEqual(h.turns()[0].params.input, [
    { type: 'image', url: `data:image/png;base64,${h.pictures.read(row.pictureId).imageBase64}` },
    { type: 'text', text: '이 표를 읽어 줘', text_elements: [] },
  ])
  assert.equal((await h.chat.send(body)).runId, run.runId)
  assert.equal(h.turns().length, 1)
  await assert.rejects(h.chat.send({ ...body, pictures: undefined }), code('REQUEST_CONFLICT'), 'the picture belongs to the request')
  assert.equal(files().length, 1)
  if (process.platform !== 'win32') assert.deepEqual([statSync(files()[0]).mode & 0o777, statSync(path.dirname(files()[0])).mode & 0o777], [0o600, 0o700])
  await h.finish(run)
  h.store.close()

  const again = start()
  assert.equal((await again.chat.send(body)).duplicate, true, 'the same request after a restart')
  const [message] = again.chat.getLocalHistory({ clientThreadId: 'ui-1', limit: 100 }).messages
  assert.deepEqual(message.pictures, [row], 'what went is still written there')
  assert.equal(JSON.stringify(message).includes('base64'), false)
  assert.equal(again.pictures.read(row.pictureId, 'ui-1-binding-7').byteSize, row.byteSize, 'the screen gives the conversation another name until its account is known')
  assert.equal(again.pictures.read(`pic-${'0'.repeat(64)}`, 'ui-1'), null)
  assert.equal(again.pictures.read(row.pictureId, 'ui-1').byteSize, row.byteSize)
  assert.equal(again.turns().length, 0)
  await again.chat.send({ message: '이어서', clientThreadId: 'ui-1', requestId: 'req-2', engineId: 'codex', conversationId: run.conversationId })
  assert.deepEqual(again.turns()[0].params.input.map(item => item.type), ['text'], 'the next words carry no picture of their own')
})

test('Claude takes the same picture as an inline block; an engine or model without pictures refuses before anything is saved', async t => {
  const { start, files } = setup(t), h = start({ models: [{ id: 'words-only', displayName: 'W', isDefault: true, supportedEfforts: [], defaultEffort: null }] })
  const row = await h.pictures.add({ name: '표.png', imageBase64: b64(png()) }), pictures = [{ pictureId: row.pictureId, name: '표.png' }]
  await h.chat.send({ message: '읽어 줘', clientThreadId: 'ui-c', requestId: 'r1', engineId: 'claude', pictures })
  const [call] = h.turns()
  assert.equal(call.engine, 'claude')
  assert.deepEqual(claudeTurnContent({ input: call.params.input }), [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: h.pictures.read(row.pictureId).imageBase64 } }, { type: 'text', text: '읽어 줘' },
  ])
  const kept = files().length
  await assert.rejects(h.chat.send({ message: '읽어 줘', clientThreadId: 'ui-a', requestId: 'r2', engineId: 'antigravity', pictures }), code('CHAT_PICTURE_ENGINE'))
  await readCodexModelCatalog(async () => ({ data: [{ id: 'words-only', model: 'words-only', displayName: 'W', isDefault: true, inputModalities: ['text'], supportedReasoningEfforts: [] }] }))
  assert.deepEqual([modelTakesPictures('words-only'), modelTakesPictures('never-listed')], [false, true])
  for (const model of ['words-only', undefined]) await assert.rejects(h.chat.send({ message: '읽어 줘', clientThreadId: 'ui-m', requestId: 'r3', engineId: 'codex', model, pictures }), code('CHAT_PICTURE_MODEL'))
  assert.deepEqual([h.store.getConversation('ui-a'), h.store.getConversation('ui-m'), files().length, h.turns().length], [null, null, kept, 1])
  await readCodexModelCatalog(async () => ({ data: [{ id: 'words-only', model: 'words-only', displayName: 'W', inputModalities: ['text', 'image'], supportedReasoningEfforts: [] }] }))
  assert.equal(modelTakesPictures('words-only'), true)
})

test('with antigravityPictures Antigravity is on the list too; the list everybody else reads stays Codex and Claude', async () => {
  const imageBase64 = b64(png()), plain = createChatPictures(), more = createChatPictures({ antigravityPictures: true })
  assert.deepEqual([...CHAT_PICTURE_ENGINES], ['codex', 'claude'])
  const row = await more.add({ name: '표.png', imageBase64 }), list = [{ pictureId: row.pictureId, name: '표.png' }]
  await plain.add({ name: '표.png', imageBase64 })
  assert.deepEqual(more.forMessage(list, { engineId: 'antigravity', clientThreadId: 'ui' }).parts, [{ type: 'image', url: `data:image/png;base64,${more.read(row.pictureId).imageBase64}` }])
  assert.throws(() => plain.forMessage(list, { engineId: 'antigravity', clientThreadId: 'ui' }), code('CHAT_PICTURE_ENGINE'))
  for (const antigravityPictures of ['on', 1, null]) assert.throws(() => createChatPictures({ antigravityPictures }).forMessage(list, { engineId: 'antigravity', clientThreadId: 'ui' }), code('CHAT_PICTURE_ENGINE'))
  assert.throws(() => more.forMessage(list, { engineId: 'other', clientThreadId: 'ui' }), code('CHAT_PICTURE_ENGINE'))
  assert.throws(() => more.forMessage([{ ...list[0], name: '.env' }], { engineId: 'antigravity', clientThreadId: 'ui' }), code('CHAT_PICTURE_PROTECTED'))
})

test('a message the engine refused keeps its picture for the next try, also after a restart', async t => {
  const { start } = setup(t), h = start({ failTurn: true })
  const row = await h.pictures.add({ name: '표.png', imageBase64: b64(png()) }), pictures = [{ pictureId: row.pictureId, name: '표.png' }]
  let conversationId = null
  await assert.rejects(h.chat.send({ message: '읽어 줘', clientThreadId: 'ui-1', requestId: 'r1', engineId: 'codex', pictures }), error => { conversationId = error.conversationId; return true })
  h.store.close()
  const again = start()
  await again.chat.send({ message: '읽어 줘', clientThreadId: 'ui-1', requestId: 'r2', engineId: 'codex', pictures, ...(conversationId ? { conversationId } : {}) })
  assert.deepEqual(again.turns()[0].params.input.map(item => item.type), ['image', 'text'])
})

test('pictures the engine surely refused are not counted as sent, so the same five go when it takes them again', async t => {
  const { start, files } = setup(t), h = start({ failTurn: true }), pictures = []
  for (let seed = 1; seed <= CHAT_PICTURE_LIMIT; seed++) { const row = await h.pictures.add({ name: `${seed}.png`, imageBase64: b64(noise(seed, 1300)) }); pictures.push({ pictureId: row.pictureId, name: row.name, size: row.byteSize }) }
  const bytes = pictures.reduce((sum, row) => sum + row.size, 0), list = pictures.map(({ pictureId, name }) => ({ pictureId, name }))
  assert.ok(bytes > MAX_ROOM_PICTURE_BYTES / 2 && bytes < MAX_ROOM_PICTURE_BYTES, 'twice does not fit')
  let conversationId = null
  const send = (helper, requestId) => helper.chat.send({ message: '봐 줘', clientThreadId: 'ui-1', requestId, engineId: 'codex', pictures: list, ...(conversationId ? { conversationId } : {}) })
  const refused = requestId => assert.rejects(send(h, requestId), error => { conversationId = error.conversationId || conversationId; assert.deepEqual([error.message, error.dispatchStatus], ['refused', 'rejected']); return true })
  for (const requestId of ['r1', 'r2', 'r3']) await refused(requestId)
  assert.equal(files().length, CHAT_PICTURE_LIMIT, 'they stay for the next try')
  h.store.close()
  const again = start(), run = await send(again, 'r4')
  assert.equal(again.turns()[0].params.input.filter(item => item.type === 'image').length, CHAT_PICTURE_LIMIT)
  await again.finish(run)
  await assert.rejects(send(again, 'r5'), code('CHAT_PICTURE_ROOM_LIMIT'), 'what went is counted')
})

test('pictures of which it is not known whether they went stay counted', async t => {
  const { start } = setup(t), h = start({ failTurn: true }), pictures = []
  h.state.failure = () => new Error('connection lost')
  for (let seed = 1; seed <= CHAT_PICTURE_LIMIT; seed++) { const row = await h.pictures.add({ name: `${seed}.png`, imageBase64: b64(noise(seed, 1300)) }); pictures.push({ pictureId: row.pictureId, name: row.name }) }
  const lost = clientThreadId => assert.rejects(h.chat.send({ message: '봐 줘', clientThreadId, requestId: `${clientThreadId}-1`, engineId: 'codex', pictures }), error => { assert.equal(error.message, 'connection lost'); return true })
  await lost('ui-1')
  assert.throws(() => h.pictures.forMessage(pictures, { engineId: 'codex', clientThreadId: 'ui-1' }), code('CHAT_PICTURE_ROOM_LIMIT'))
  // The connection was made anew while the answer was awaited: the runtime then tells the person it did not go, but it may have.
  h.state.failure = () => { h.chat.setConnection('codex', false); return new Error('connection lost') }
  await lost('ui-2')
  assert.throws(() => h.pictures.forMessage(pictures, { engineId: 'codex', clientThreadId: 'ui-2' }), code('CHAT_PICTURE_ROOM_LIMIT'))
})

test('a conversation without saved history leaves no picture on disk, and deleting one takes its pictures away', async t => {
  const { start, files } = setup(t), h = start()
  const one = await h.pictures.add({ name: 'a.png', imageBase64: b64(png()) }), two = await h.pictures.add({ name: 'b.png', imageBase64: b64(png({ seed: 9 })) })
  const run = await h.chat.send({ message: '첫 글', clientThreadId: 'once', requestId: 'r1', engineId: 'codex', stateless: true, pictures: [{ pictureId: one.pictureId, name: 'a.png' }] })
  await h.finish(run)
  await h.chat.send({ message: '다음 글', clientThreadId: 'once', requestId: 'r2', engineId: 'codex', conversationId: run.conversationId, pictures: [{ pictureId: two.pictureId, name: 'b.png' }] })
  assert.equal(h.turns().length, 2)
  assert.deepEqual(files(), [], 'neither the first message nor a later one')
  assert.ok(h.pictures.read(one.pictureId, 'once'), 'it can be looked at while EG-Desk is open')
  const kept = await h.chat.send({ message: '남는 글', clientThreadId: 'saved', requestId: 'r3', engineId: 'codex', pictures: [{ pictureId: one.pictureId, name: 'a.png' }] })
  await h.finish(kept)
  assert.equal(files().length, 1)
  await h.chat.forgetConversation({ clientThreadId: 'saved' })
  assert.deepEqual(files(), [])
  await h.chat.forgetConversation({ clientThreadId: 'once' })
  assert.equal(h.pictures.read(one.pictureId, 'once'), null)
})

test('too many pictures, a missing one and a full conversation are said before the message is saved', async t => {
  const { dataDir, start, files } = setup(t), h = start()
  const rows = []
  for (let seed = 0; seed <= CHAT_PICTURE_LIMIT; seed++) rows.push(await h.pictures.add({ name: `${seed}.png`, imageBase64: b64(png({ seed })) }))
  const all = rows.map(({ pictureId, name }) => ({ pictureId, name })), send = pictures => h.chat.send({ message: '봐 줘', clientThreadId: 'ui-1', requestId: 'r1', engineId: 'codex', pictures })
  await assert.rejects(send(all), code('CHAT_PICTURE_LIMIT'))
  await assert.rejects(send([all[0], all[0]]), code('CHAT_PICTURE_LIMIT'))
  await assert.rejects(send([{ pictureId: `pic-${'0'.repeat(64)}`, name: 'a.png' }]), code('CHAT_PICTURE_MISSING'))
  await assert.rejects(send([{ pictureId: '../../secret', name: 'a.png' }]), code('CHAT_PICTURE_INPUT'))
  assert.deepEqual([h.store.getConversation('ui-1'), files(), h.turns()], [null, [], []])
  await send(all.slice(0, CHAT_PICTURE_LIMIT))
  assert.equal(h.turns()[0].params.input.filter(item => item.type === 'image').length, CHAT_PICTURE_LIMIT)
  const room = path.dirname(files()[0]), number = path.join(room, 'sent'), sixth = pictures => () => pictures.forMessage([all[CHAT_PICTURE_LIMIT]], { engineId: 'codex', clientThreadId: 'ui-1' })
  writeFileSync(number, String(MAX_ROOM_PICTURE_BYTES))
  assert.throws(sixth(h.pictures), code('CHAT_PICTURE_ROOM_LIMIT'))
  // A lost or damaged number lets no more in than the pictures kept there.
  writeFileSync(path.join(room, `pic-${'a'.repeat(64)}.png`), Buffer.alloc(MAX_ROOM_PICTURE_BYTES))
  for (const damaged of [null, '', '-5', '12abc', '1e3']) {
    if (damaged === null) rmSync(number); else writeFileSync(number, damaged)
    const later = createChatPictures({ dataDir }); await later.add({ name: 'x.png', imageBase64: b64(png({ seed: CHAT_PICTURE_LIMIT })) })
    assert.throws(sixth(later), code('CHAT_PICTURE_ROOM_LIMIT'), String(damaged))
  }
  assert.equal(h.pictures.read(`pic-${'a'.repeat(64)}`, 'ui-1'), null, 'a file whose content is not the picture it names is not used')
})

test('a message that could not be saved takes its picture file back', async t => {
  const { dataDir, start, files } = setup(t), h = start()
  const row = await h.pictures.add({ name: 'a.png', imageBase64: b64(png()) })
  h.store.acceptRequest = () => { throw new Error('disk full') }
  await assert.rejects(h.chat.send({ message: '봐 줘', clientThreadId: 'ui-1', requestId: 'r1', engineId: 'codex', pictures: [{ pictureId: row.pictureId, name: 'a.png' }] }), code('CHAT_STORE_UNAVAILABLE'))
  assert.deepEqual([files(), h.turns()], [[], []])
  assert.deepEqual(readdirSync(path.join(dataDir, 'chat-pictures')).flatMap(room => readdirSync(path.join(dataDir, 'chat-pictures', room))), [], 'nothing was sent, so nothing is counted')
})

test('the same picture sent again counts again, in the conversation, after a restart and in a branch of it', async t => {
  const { start } = setup(t), h = start()
  const row = await h.pictures.add({ name: '큰 표.png', imageBase64: b64(noise(7, 1300)) }), pictures = [{ pictureId: row.pictureId, name: row.name }]
  const times = Math.floor(MAX_ROOM_PICTURE_BYTES / row.byteSize)
  assert.ok(row.byteSize > 1_500_000 && times >= 6, String(row.byteSize))
  const send = (helper, room, count, conversationId) => helper.chat.send({ message: `봐 줘 ${count}`, clientThreadId: room, requestId: `${room}-${count}`, engineId: 'codex', pictures, ...(conversationId ? { conversationId } : {}) })
  const first = await send(h, 'ui-1', 1); await h.finish(first)
  for (let count = 2; count < times; count++) await h.finish(await send(h, 'ui-1', count, first.conversationId))
  const branch = await h.chat.fork({ conversationId: first.conversationId, clientThreadId: 'ui-branch' })
  await h.finish(await send(h, 'ui-1', times, first.conversationId))
  await assert.rejects(send(h, 'ui-1', times + 1, first.conversationId), code('CHAT_PICTURE_ROOM_LIMIT'))
  h.store.close()

  const again = start()
  await assert.rejects(send(again, 'ui-1', times + 1, first.conversationId), code('CHAT_PICTURE_ROOM_LIMIT'), 'after a restart too')
  await again.finish(await send(again, 'ui-branch', 1, branch.conversationId))
  await assert.rejects(send(again, 'ui-branch', 2, branch.conversationId), code('CHAT_PICTURE_ROOM_LIMIT'), 'the branch holds what was sent before it')
  await again.finish(await send(again, 'ui-new', 1))
  assert.equal(again.turns().length, 2)
})

test('a branch shows the pictures sent before it, keeps them when the first conversation is deleted, and does not count those sent after the point', async t => {
  const { dataDir, start } = setup(t), h = start(), sent = []
  const say = async (text, requestId, conversationId, picture) => {
    const row = picture ? await h.pictures.add(picture) : null
    const run = await h.chat.send({ message: text, clientThreadId: 'ui-1', requestId, engineId: 'codex', ...(conversationId ? { conversationId } : {}), ...(row ? { pictures: [{ pictureId: row.pictureId, name: row.name }] } : {}) })
    await wordsBack(h, run, requestId, text)
    await h.chat.handleNotification({ method: 'item/completed', params: { threadId: run.conversationId, turnId: run.runId, item: { type: 'agentMessage', id: `answer-${requestId}`, text: `${text} 답`, phase: 'final_answer' } } })
    await h.finish(run)
    sent.push({ requestId, text, row, run })
    return run
  }
  const large = seed => ({ name: `큰 ${seed}.png`, imageBase64: b64(noise(seed, 1300)) })
  const { conversationId } = await say('첫 질문', 'q1')
  await say('작은 표', 'q2', conversationId, { name: '표.png', imageBase64: b64(png({ seed: 3 })) })
  for (let seed = 1; seed <= 9; seed++) await say(`큰 표 ${seed}`, `b${seed}`, conversationId, large(seed))
  const next = await h.pictures.add(large(20)), more = (room, cid) => h.chat.send({ message: '이것도', clientThreadId: room, requestId: `${room}-1`, engineId: 'codex', conversationId: cid, pictures: [{ pictureId: next.pictureId, name: next.name }] })
  await assert.rejects(more('ui-1', conversationId), code('CHAT_PICTURE_ROOM_LIMIT'))
  const kept = room => { const dir = path.join(dataDir, 'chat-pictures', createHash('sha256').update(room).digest('hex')); return existsSync(dir) ? readdirSync(dir).filter(name => name !== 'sent').map(name => name.split('.')[0]).sort() : [] }
  const [, small] = sent
  const early = await h.chat.fork({ conversationId, clientThreadId: 'ui-early', fromTurnId: small.run.runId }), whole = await h.chat.fork({ conversationId, clientThreadId: 'ui-whole' })
  assert.deepEqual([kept('ui-early'), kept('ui-whole').length], [[small.row.pictureId], 10])
  // Codex tells a branch the words said before it, without their pictures.
  h.state.turnsOf = cid => sent.slice(0, cid === early.conversationId ? 2 : sent.length).map(({ requestId, text, run }) => ({ id: `${cid}-${run.runId}`, status: 'completed', items: [{ type: 'userMessage', id: `said-${requestId}`, clientId: requestId, content: [{ type: 'text', text }] }] }))
  const shown = async (helper, room, branch) => { await helper.chat.resume({ conversationId: branch.conversationId, clientThreadId: room }); return helper.chat.snapshot(branch.conversationId).runs.flatMap(run => run.messages).filter(message => message.role === 'user').map(message => message.pictures?.map(row => row.name) || []) }
  assert.deepEqual(await shown(h, 'ui-early', early), [[], ['표.png']])
  assert.deepEqual(await shown(h, 'ui-whole', whole), sent.map(({ row }) => (row ? [row.name] : [])))
  await assert.rejects(more('ui-whole', whole.conversationId), code('CHAT_PICTURE_ROOM_LIMIT'))
  await h.finish(await more('ui-early', early.conversationId))
  await h.chat.forgetConversation({ clientThreadId: 'ui-1' })
  h.store.close()
  const again = start()
  assert.equal(again.pictures.read(small.row.pictureId, 'ui-early').byteSize, small.row.byteSize, 'the branch has a file of its own')
})

test('no shortcut answers a message with a picture, and in a room of several Agents it is part of the words and not material of that room', () => {
  const runtime = readFileSync(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')
  assert.match(runtime, /const dfLocal = ownTools && !bounded && !context\.pictureParts && /)
  assert.match(runtime, /!this\.engineStall \|\| context\.pictureParts\) return engine\.startTurn\(params, slot\)/)
  assert.equal(runtime.match(/'CHAT_PICTURE_NOT_NOW'/g).length, 2)
  const pictures = [{ pictureId: `pic-${'0'.repeat(64)}`, name: 'a.png' }]
  assert.deepEqual([boardHasScopedResources({ pictures }), boardHasScopedResources({ attachments: [{ kind: 'picture' }] }), boardHasScopedResources({ attachments: [{ kind: 'picture' }, { kind: 'file' }] }), boardTurnFields({ message: 'm', pictures }).pictures], [false, false, true, pictures])
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /handleChatPictureHttp\(req, res, url\)\) return\n  if \(await handleChatHttp/)
  assert.match(bridge, /registerConversationForgetters\(chat, \{ chatPictures \}\)/)
})

// Two Agents and plain Codex in one room, as the screen sends it: the plan of the screen, then the real runtime.
const agents = { runProfile: (profileId, revision) => ({ binding: { profileId, revision: revision ?? 1, hash: `hash-${profileId}` }, developerInstructions: `You are ${profileId}`, toolCeiling: null, model: null }) }
const groupRoom = (extra = {}) => ({ id: 'group', type: 'group', participants: ['나', '솔빛', '물결', 'Codex'], participantAgents: { 솔빛: { profileId: 'sol' }, 물결: { profileId: 'water' } }, messages: [], ...extra })

test('in a room of several Agents the picture goes with the words to each Agent they call, once', async t => {
  const { start } = setup(t), h = start({ profiles: agents }), row = await h.pictures.add({ name: '표.png', imageBase64: b64(png()) })
  const pictures = [{ pictureId: row.pictureId, name: '표.png' }], url = `data:image/png;base64,${h.pictures.read(row.pictureId).imageBase64}`
  const composer = { attachments: [{ kind: 'picture', label: '표.png' }], selectedResources: [{ kind: 'picture', label: '표.png' }] }
  const intent = message => boardDeliveryIntent(groupRoom(), message, { clientThreadId: 'group', engineId: 'codex', ...composer })
  const plan = (message, requestId, extra = {}, room = groupRoom()) => boardSendPlan(room, { message, requestId, clientThreadId: 'group', engineId: 'codex', pictures, ...extra })
  const got = () => h.turns().map(call => call.params.input)
  assert.deepEqual([intent('@솔빛 이 표 봐 줘').ok, intent('@솔빛 이 표 봐 줘').selectedResources.map(item => item.label)], [true, ['표.png']], 'before it goes, the room names the picture')
  // Two Agents called by name.
  const both = plan('@솔빛 @물결 이 표 봐 줘', 'g-1').body, outcome = await h.chat.sendBoard(both)
  assert.deepEqual(outcome.recipients.map(item => [item.profileId, item.status, item.code]), [['sol', 'started', undefined], ['water', 'started', undefined]])
  assert.deepEqual(got(), Array(2).fill([{ type: 'image', url }, { type: 'text', text: both.message, text_elements: [] }]))
  await h.chat.sendBoard(both)
  assert.equal(got().length, 2, 'the same request again sends nothing')
  // After a restart the question comes back from the Agents' own conversations, with its picture.
  const again = start({ profiles: agents }), kept = again.store.listMessages(outcome.recipients[0].clientThreadId).messages.map(message => ({ ...message, content: message.text }))
  const shown = foldBoardMemberAnswers(groupRoom(), kept, { profileId: 'sol', label: '솔빛' }).find(message => message.role === 'user')
  assert.deepEqual([shown.requestId, shown.pictures], ['g-1', [row]])
  assert.equal(again.pictures.read(row.pictureId, 'group').byteSize, row.byteSize)
  // Files and other material of the room are still not handed to another Agent, with a picture or without.
  assert.equal(plan('@솔빛 이 표 봐 줘', 'g-2', { contextSnapshotIds: ['snapshot'] }).error, 'BOARD_CONTEXT_SCOPE')
  await assert.rejects(h.chat.sendBoard({ ...both, requestId: 'g-3', contextSnapshotIds: ['snapshot'] }), code('BOARD_CONTEXT_SCOPE'))
  // One that cannot go says why, and nothing starts.
  const gone = await h.chat.sendBoard({ ...plan('@솔빛 이 표 봐 줘', 'g-4').body, pictures: [{ pictureId: `pic-${'0'.repeat(64)}`, name: 'a.png' }] })
  assert.deepEqual([gone.accepted, gone.recipients.map(item => [item.status, item.code]), got().length], [false, [['failed', 'CHAT_PICTURE_MISSING']], 2])
})

test('in a room of several Agents every question keeps its picture after a restart, also when the engine said the words back', async t => {
  const { start } = setup(t), h = start({ profiles: agents }), rows = []
  let member = null
  for (let seed = 1; seed <= 12; seed++) {
    const row = await h.pictures.add({ name: `${seed}.png`, imageBase64: b64(png({ seed })) }), requestId = `g-${seed}`; rows.push(row)
    const { body } = boardSendPlan(groupRoom(), { message: `@솔빛 ${seed}번 표 봐 줘`, requestId, clientThreadId: 'group', engineId: 'codex', pictures: [{ pictureId: row.pictureId, name: row.name }] })
    const [asked] = (await h.chat.sendBoard(body)).recipients
    assert.deepEqual([requestId, asked.status, asked.code], [requestId, 'started', undefined]); member = asked.clientThreadId
    await wordsBack(h, asked, h.turns().at(-1).params.clientUserMessageId, body.message)
    await h.finish(asked)
  }
  h.store.close()
  const again = start({ profiles: agents }), history = again.chat.getLocalHistory({ clientThreadId: member, limit: 100 })
  const kept = again.store.listMessages(member).messages.filter(message => message.role === 'user')
  assert.deepEqual(kept.map(message => message.pictures), rows.map(row => [row]))
  const shown = foldBoardMemberAnswers(groupRoom(), kept.map(message => ({ ...message, content: message.text })), { profileId: 'sol', label: '솔빛' }).filter(message => message.role === 'user')
  assert.deepEqual(shown.map(message => message.pictures), rows.map(row => [row]))
  assert.ok(history.messages.filter(message => message.role === 'user').every(message => message.pictures?.length === 1))
})

test('deleting a room of several Agents deletes the pictures its Agents were given, and only those', async t => {
  const { dataDir, start, files } = setup(t), h = start({ profiles: agents })
  const one = await h.pictures.add({ name: 'a.png', imageBase64: b64(png({ seed: 1 })) }), two = await h.pictures.add({ name: 'b.png', imageBase64: b64(png({ seed: 2 })) })
  const list = row => [{ pictureId: row.pictureId, name: row.name }]
  const ask = async (room, message, requestId, row) => {
    const { body } = boardSendPlan(groupRoom({ id: room }), { message, requestId, clientThreadId: room, engineId: 'codex', pictures: list(row) })
    const { recipients } = await h.chat.sendBoard(body)
    for (const asked of recipients) { assert.deepEqual([requestId, asked.status, asked.code], [requestId, 'started', undefined]); await h.finish(asked) }
    return recipients.map(asked => asked.clientThreadId)
  }
  const folder = id => { const dir = path.join(dataDir, 'chat-pictures', createHash('sha256').update(id).digest('hex')); return existsSync(dir) ? readdirSync(dir).filter(name => name !== 'sent').sort() : null }
  const fileOf = row => `${row.pictureId}.png`
  // The same Agents and the same picture in the room to delete, in another room and in a conversation of its own.
  const mine = await ask('group', '@솔빛 @물결 이 표 봐 줘', 'g-1', one)
  for (let n = 0; n < 130; n++) h.store.appendEvent({ clientThreadId: 'group', eventKey: `filler-${n}`, event: 'board.routed', ts: 1, details: { requestId: `old-${n}`, recipients: [] } }) // a long history: more than one page
  await ask('group', '@솔빛 이 표도 봐 줘', 'g-2', two)
  const theirs = await ask('other', '@솔빛 @물결 이 표 봐 줘', 'o-1', one)
  await h.finish(await h.chat.send({ message: '봐 줘', clientThreadId: 'alone', requestId: 'a-1', engineId: 'codex', pictures: list(one) }))
  await h.finish(await h.chat.send({ message: '이 방에도', clientThreadId: 'group', requestId: 'g-3', engineId: 'codex', pictures: list(one) }))
  // A line that names an Agent's conversation of another room deletes nothing there.
  h.store.appendEvent({ clientThreadId: 'group', eventKey: 'foreign', event: 'board.routed', ts: 2, details: { requestId: 'x', recipients: [{ profileId: 'sol', clientThreadId: theirs[0] }, { profileId: 'sol', clientThreadId: 'alone' }] } })
  assert.equal(files().length, 7)
  const out = await h.chat.forgetConversation({ clientThreadId: 'group' })
  assert.deepEqual([out.history.deleted, out.modules.chat_pictures], [true, 4])
  assert.deepEqual([...mine, 'group'].map(folder), [null, null, null])
  assert.deepEqual([...theirs, 'alone'].map(folder), Array(3).fill([fileOf(one)]), 'the other room and the other conversation keep theirs')
  for (const id of [...theirs, 'alone']) assert.equal(h.pictures.read(one.pictureId, id).byteSize, one.byteSize)
  assert.equal(h.pictures.read(two.pictureId, 'group'), null, 'nothing of it is left in memory either')
  // The other room goes too, after a restart.
  h.store.close()
  const again = start({ profiles: agents })
  await again.chat.forgetConversation({ clientThreadId: 'other' })
  assert.deepEqual([...theirs, 'alone'].map(folder), [null, null, [fileOf(one)]])
})

test('in a room of several Agents, words that call nobody take their picture to the one who answers there', async t => {
  const { start } = setup(t), h = start({ profiles: agents }), row = await h.pictures.add({ name: '표.png', imageBase64: b64(png()) })
  const pictures = [{ pictureId: row.pictureId, name: '표.png' }], wire = { message: '이 표 봐 줘', clientThreadId: 'group', engineId: 'codex', pictures }
  const kinds = () => h.turns().map(call => call.params.input.map(item => item.type))
  // Plain Codex answers: the ordinary send.
  assert.equal(boardSendPlan(groupRoom(), { ...wire, requestId: 'n-1' }), null)
  const { expectedBoardDelivery } = boardDeliveryIntent(groupRoom(), wire.message, { clientThreadId: 'group', engineId: 'codex', pictures })
  await h.chat.send({ ...wire, requestId: 'n-1', expectedBoardDelivery })
  assert.deepEqual(kinds(), [['image', 'text']])
  // The room's own Agent answers.
  const led = groupRoom({ id: 'led', profileEnabled: true, agentProfileId: 'sol' }), body = boardSendPlan(led, { ...wire, clientThreadId: 'led', requestId: 'n-2', profileEnabled: true, profileId: 'sol' }).body
  assert.deepEqual((await h.chat.sendBoard(body)).recipients.map(item => [item.clientThreadId, item.status]), [['led', 'started']])
  assert.deepEqual(kinds(), [['image', 'text'], ['image', 'text']])
})

test('in a Claude room of several Agents each Agent called gets the picture too', async t => {
  const flag = process.env.EGDESK_CLAUDE_BOARD
  process.env.EGDESK_CLAUDE_BOARD = 'on'
  t.after(() => { if (flag === undefined) delete process.env.EGDESK_CLAUDE_BOARD; else process.env.EGDESK_CLAUDE_BOARD = flag })
  const { start } = setup(t), h = start({ profiles: agents }), row = await h.pictures.add({ name: '표.png', imageBase64: b64(png()) })
  const room = groupRoom({ participants: ['나', '솔빛', '물결', 'Claude'], engineId: 'claude' })
  const { body } = boardSendPlan(room, { message: '@솔빛 @물결 이 표 봐 줘', requestId: 'c-1', clientThreadId: 'group', engineId: 'claude', pictures: [{ pictureId: row.pictureId, name: '표.png' }] }, { claudeBoard: true })
  assert.deepEqual((await h.chat.sendBoard(body)).recipients.map(item => [item.profileId, item.status, item.code]), [['sol', 'started', undefined], ['water', 'started', undefined]])
  assert.deepEqual(h.turns().map(call => [call.engine, ...call.params.input.map(item => item.type)]), Array(2).fill(['claude', 'image', 'text']))
})

test('the picture route answers this computer only and says why a picture was not taken', async () => {
  const handle = createChatPictureHttpHandler({ pictures: createChatPictures() })
  const call = async (method, url, body, headers = {}) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    Object.assign(req, { method, url, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json', ...headers }, socket: { remoteAddress: '127.0.0.1' } })
    const res = { writeHead(status) { this.status = status }, end(value) { this.body = JSON.parse(value) } }
    return await handle(req, res, new URL(`http://127.0.0.1${url}`)) ? res : null
  }
  const added = await call('POST', '/chat/pictures', { name: 'a.png', imageBase64: b64(png()) })
  assert.equal(added.status, 201)
  assert.equal((await call('GET', `/chat/pictures/${added.body.pictureId}`)).body.width, 6)
  assert.deepEqual([(await call('POST', '/chat/pictures', { name: '.env', imageBase64: b64(png()) })).body.code, (await call('GET', `/chat/pictures/pic-${'0'.repeat(64)}`)).status], ['CHAT_PICTURE_PROTECTED', 404])
  assert.equal((await call('POST', '/chat/pictures', { name: 'a.png', imageBase64: b64(png()) }, { origin: 'https://example.com' })).status, 403)
  assert.equal((await call('DELETE', '/chat/pictures')).status, 405)
  assert.equal(await call('GET', '/chat/picturesque'), null)
})
