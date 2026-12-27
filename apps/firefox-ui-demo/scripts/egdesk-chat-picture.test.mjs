// A picture on its way to a message: drawn again by Firefox's separate process when it has to be, checked and cleaned by the helper, and shown small.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createChatPictures } from '../helper/egdesk-chat-picture.mjs'
import { fileImageInfo } from '../overlay/resources/EGDeskFilePicture.sys.mjs'
import { base64Of, clipboardPictures, startsLikePicture } from '../overlay/resources/EGDeskChatPicture.sys.mjs'
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs'

const RESOURCES = fileURLToPath(new URL('../overlay/resources', import.meta.url))
const infoOf = row => [row.mediaType, row.width, row.height]

// The turn mark and a place, as a phone writes them.
function withExif(jpeg, orientation) {
  const entry = (tag, type, count, value) => { const out = Buffer.alloc(12); out.writeUInt16LE(tag, 0); out.writeUInt16LE(type, 2); out.writeUInt32LE(count, 4); out.writeUInt32LE(value, 8); return out }
  const head = Buffer.from('II*\0\x08\0\0\0', 'latin1'), count = n => Buffer.from([n, 0]), end = Buffer.alloc(4), gpsAt = 8 + 2 + 24 + 4
  const body = Buffer.concat([Buffer.from('Exif\0\0'), head, count(2), entry(0x112, 3, 1, orientation), entry(0x8825, 4, 1, gpsAt), end, count(1), entry(1, 2, 2, 0x4e), end, Buffer.from('SECRET-PLACE')])
  const size = Buffer.alloc(2); size.writeUInt16BE(body.length + 2)
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), size, body, jpeg.subarray(2)])
}

test('a dropped, pasted or picked picture becomes one the engines can take', { timeout: 120_000 }, async t => {
  let session
  try { session = await launchHeadlessGecko({ prefix: 'egdesk-chat-picture-', timeoutMs: 60_000 }) }
  catch (error) { const reason = geckoSkipReason(error); if (reason) { t.skip(reason); return } throw error }
  try {
    await session.send('Marionette:SetContext', { value: 'chrome' })
    const call = async (fn, ...args) => {
      const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: null, args: [JSON.stringify(args)], script: `const done = arguments[arguments.length - 1]
        Promise.resolve().then(() => (${fn})(...JSON.parse(arguments[0]))).then(value => done({ json: JSON.stringify(value ?? null) }), error => done({ error: String(error) + error?.stack }))` })
      if (value.error) throw new Error(value.error)
      return JSON.parse(value.json)
    }
    await call(folder => {
      const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(folder)
      Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsISubstitutingProtocolHandler).setSubstitution('egdchatpicture', Services.io.newFileURI(file))
      const Pictures = ChromeUtils.importESModule('resource://egdchatpicture/EGDeskChatPicture.sys.mjs')
      const doc = { defaultView: window, createElement: tag => document.createElementNS('http://www.w3.org/1999/xhtml', tag) }
      const box = window.egdChatPicture = { Pictures, asked: [], answers: [] }
      box.view = Pictures.createEGDeskChatPictures({ document: doc, request: async (path, options) => {
        box.asked.push({ path, body: options?.body ? JSON.parse(options.body) : null })
        const answer = box.answers.shift() || {}
        if (answer.code || answer.status) throw Object.assign(new Error(answer.code || 'gone'), answer)
        return answer
      } })
      box.draw = async (width, height, type, { clear = false, noise = false } = {}) => {
        const canvas = doc.createElement('canvas'); canvas.width = width; canvas.height = height
        const pen = canvas.getContext('2d')
        if (noise) { const data = pen.createImageData(width, height), words = new Uint32Array(data.data.buffer); let n = 7; for (let i = 0; i < words.length; i++) { n ^= n << 13; n ^= n >>> 17; n ^= n << 5; words[i] = n | 0xff000000 } pen.putImageData(data, 0, 0) }
        else { pen.fillStyle = 'rgb(200, 80, 40)'; pen.fillRect(0, 0, clear ? width / 2 : width, height); pen.fillStyle = 'rgb(40, 80, 200)'; pen.fillRect(0, 0, width / 4, height / 4) }
        const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.9))
        return Pictures.base64Of(new Uint8Array(await blob.arrayBuffer()))
      }
    }, RESOURCES)
    const draw = async (...args) => Buffer.from(await call((...rest) => window.egdChatPicture.draw(...rest), ...args), 'base64')
    // The helper's own rules answer each request, as the bridge would.
    const pictures = createChatPictures({})
    const put = async (bytes, name = '현장.jpg') => {
      const one = answers => call(async (bytesBase64, name, answers) => {
        const box = window.egdChatPicture; box.asked.length = 0; box.answers = answers
        try { const made = await box.view.prepare({ name, relativePath: `사진/${name}`, blob: new Blob([Uint8Array.from(atob(bytesBase64), letter => letter.charCodeAt(0))]) }); return { made, asked: box.asked } }
        catch (error) { return { said: error.said === true, message: error.message, code: error.code, asked: box.asked } }
      }, bytes.toString('base64'), name, answers)
      const answers = []
      for (let turn = 0; turn < 3; turn++) {
        const result = await one([...answers, { waiting: true }])
        const last = result.asked[answers.length]
        if (!last) return result
        try { answers.push(await pictures.add(last.body)); return { ...await one(answers), row: answers.at(-1), drawnAgain: answers.length > 1 || !Buffer.from(last.body.imageBase64, 'base64').equals(bytes) } }
        catch (error) { if (error.code !== 'CHAT_PICTURE_REDRAW') return { code: error.code }; answers.push({ code: error.code, status: error.httpStatus }) }
      }
      throw new Error('asked again and again')
    }
    const stored = row => Buffer.from(pictures.read(row.pictureId).imageBase64, 'base64')

    await t.test('a small one goes as it is, without what a photo carries besides the picture', async () => {
      const plain = await put(await draw(40, 20, 'image/png'))
      assert.deepEqual([infoOf(plain.row), plain.drawnAgain, plain.made.note], [['image/png', 40, 20], false, ''])
      const photo = await put(withExif(await draw(60, 40, 'image/jpeg'), 1))
      assert.deepEqual([infoOf(photo.row), photo.drawnAgain], [['image/jpeg', 60, 40], false])
      assert.equal(stored(photo.row).includes('SECRET-PLACE'), false)
    })
    await t.test('a photo taken on its side is drawn upright, and its place is gone', async () => {
      const turned = await put(withExif(await draw(60, 40, 'image/jpeg'), 6))
      assert.deepEqual([infoOf(turned.row), turned.drawnAgain, turned.made.note], [['image/jpeg', 40, 60], true, ''])
      assert.equal(stored(turned.row).includes('SECRET-PLACE'), false)
    })
    await t.test('one that is too large is shrunk, and says so', async () => {
      const wide = await put(await draw(4000, 1000, 'image/png'))
      assert.deepEqual(infoOf(wide.row), ['image/png', 2000, 500]); assert.equal(wide.made.note, '크기를 줄여 보냅니다. 가로 2000, 세로 500픽셀입니다.')
      const heavy = await put(await draw(1500, 1500, 'image/png', { noise: true }))
      assert.equal(heavy.row.mediaType, 'image/jpeg'); assert.ok(heavy.row.byteSize <= 2 * 1024 * 1024, String(heavy.row.byteSize))
      const clear = await put(await draw(3000, 2000, 'image/webp', { clear: true }))
      assert.notEqual(clear.row.mediaType, 'image/jpeg', 'what is seen through stays so'); assert.equal(clear.row.width, 2000)
    })
    await t.test('a GIF goes as its first picture', async () => {
      const gif = Buffer.from('R0lGODlhAgABAIABAP8AAAAA/yH5BAkKAAEALAAAAAACAAEAAAICRAoAIfkECQoAAQAsAAAAAAIAAQAAAgIMCgA7', 'base64')
      const first = await put(gif, '도는 그림.gif')
      assert.equal(first.row?.mediaType, 'image/png', JSON.stringify(first)); assert.deepEqual(infoOf(first.row), ['image/png', 2, 1])
      if (fileImageInfo(gif.toString('base64')).moving) assert.equal(first.made.note, '움직이는 그림의 첫 장면만 보냅니다.')
    })
    await t.test('what cannot go says why, and nothing is asked of the helper', async () => {
      const cut = (await draw(60, 40, 'image/jpeg')).subarray(0, 400)
      const small = await draw(60, 40, 'image/png'), huge = Buffer.from(small); huge.writeUInt32BE(30_000, 16)
      const lying = Buffer.from(small); lying.writeUInt32BE(40, 16); lying.writeUInt32BE(40, 20)
      for (const [bytes, why] of [[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), /그림으로 보낼 수 없는 파일/], [cut, /파일이 깨져 있어/], [lying, /파일이 깨져 있어/], [huge, /너무 커서 붙이지 않았습니다. 가로 30000/], [Buffer.alloc(8 * 1024 * 1024 + 1), /8MB를 넘어/]]) {
        const refused = await put(bytes)
        assert.deepEqual([refused.said, refused.asked], [true, []]); assert.match(refused.message, why)
      }
      assert.equal((await put(await draw(40, 20, 'image/png'), '.env')).code, 'CHAT_PICTURE_PROTECTED')
    })
    await t.test('the small picture is shown from what was kept; one that is gone says so', async () => {
      const { row } = await put(await draw(640, 320, 'image/png'))
      const shown = await call(async (row, kept) => {
        const box = window.egdChatPicture; box.asked.length = 0; box.answers = [kept, { status: 404 }]
        const holder = box.view.thumbnail(row, '방'); const missing = box.view.thumbnail({ ...row, pictureId: 'pic-0' }, '방')
        for (let turn = 0; turn < 200 && !(holder.firstElementChild && missing.textContent); turn++) await new Promise(resolve => setTimeout(resolve, 20))
        const img = holder.firstElementChild; await img?.decode()
        const again = box.view.thumbnail(row, '방')
        return { size: img && [img.naturalWidth, img.naturalHeight], own: img?.src.startsWith('data:image/webp'), missing: missing.textContent, asked: box.asked.length, path: box.asked[0].path, again: !!again.firstElementChild }
      }, row, pictures.read(row.pictureId))
      assert.deepEqual(shown, { size: [320, 160], own: true, missing: '그림은 남아 있지 않습니다.', asked: 2, path: `/chat/pictures/${row.pictureId}?clientThreadId=${encodeURIComponent('방')}`, again: true })
    })
  } finally { await session.close() }
})

test('Cmd+V: a copied picture or picture file is taken, words and other files are left to be pasted', async () => {
  const board = (flavors, file = null, words = '') => ({
    Ci: { nsIClipboard: { kGlobalClipboard: 1 } }, Services: { clipboard: { hasDataMatchingFlavors: ([flavor]) => flavors.includes(flavor), getData() {} } }, File: { createFromNsIFile: item => ({ from: item.path }) }, Blob,
    Cc: { '@mozilla.org/widget/transferable;1': { createInstance: () => ({ init() {}, addDataFlavor() {}, getTransferData(flavor, out) { out.value = { QueryInterface: () => (flavor === 'text/plain' ? { data: words } : flavor === 'image/png' ? { left: 3, available() { return this.left } } : file) } } }) },
      '@mozilla.org/binaryinputstream;1': { createInstance: () => ({ setInputStream(stream) { this.stream = stream }, readByteArray(count) { this.stream.left = 0; return [1, 2, 3].slice(0, count) } }) } },
  })
  assert.equal(clipboardPictures(board(['text/plain'])), null)
  assert.equal(clipboardPictures(board(['text/plain', 'image/png'])), null, 'cells and web text come with a picture of themselves')
  assert.equal(clipboardPictures(board([])), null)
  const [shot] = clipboardPictures(board(['image/png']))
  assert.equal(shot.name, '붙여 넣은 그림'); assert.deepEqual([...new Uint8Array(await shot.blob().arrayBuffer())], [1, 2, 3])
  const file = name => ({ leafName: name, path: `/tmp/${name}` })
  assert.equal(clipboardPictures(board(['application/x-moz-file', 'text/plain'], file('견적.pdf'))), null)
  const [photo] = clipboardPictures(board(['application/x-moz-file', 'text/plain'], file('현장.JPG')))
  assert.deepEqual([photo.name, photo.path, photo.blob(), 'copied' in photo], ['현장.JPG', '/tmp/현장.JPG', { from: '/tmp/현장.JPG' }, false])
  // Several files copied in Finder: only the first one is handed over, and how many there were is known from their names.
  const [first, ...rest] = clipboardPictures(board(['application/x-moz-file', 'text/plain'], file('1.png'), '1.png\n2.png\n3.png'))
  assert.deepEqual([first.name, first.copied, rest], ['1.png', 3, []])
})

test('a picked file is a picture by its first bytes, whatever its name', () => {
  const starts = text => startsLikePicture(Uint8Array.from(Buffer.from(text, 'latin1')))
  for (const text of ['\x89PNG\r\n\x1a\n....', '\xff\xd8\xff\xe0', 'GIF89a', 'RIFF1234WEBPVP8 ']) assert.equal(starts(text), true)
  for (const text of ['', '<svg xmlns=', '%PDF-1.7', 'RIFF1234WAVE', '# png']) assert.equal(starts(text), false)
  assert.equal(base64Of(new Uint8Array(100_000)), Buffer.alloc(100_000).toString('base64'))
})
