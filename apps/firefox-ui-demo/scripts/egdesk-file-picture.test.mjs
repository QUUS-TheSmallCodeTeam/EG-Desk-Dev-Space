// A picture file in the File card, in a real Firefox: which process opens its bytes, and how it stands in the card.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs'

const RESOURCES = fileURLToPath(new URL('../overlay/resources/', import.meta.url))
const CSS = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').split('\n').filter(line => /^(:root\.egd-design-virtual \.egd-file-card )?\.egdesk-file-(viewer|image).*}$/.test(line)).join('\n')

// One colour, or see-through on its right half.
function png(width, height, { seeThrough = false } = {}) {
  const row = Buffer.alloc(1 + width * 4)
  for (let x = 0; x < width; x++) row.set([200, 80, 40, seeThrough && x >= width / 2 ? 0 : 255], 1 + x * 4)
  row[1] = 10 // not the same everywhere
  const chunk = (kind, data) => { const body = Buffer.concat([Buffer.from(kind), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4); return out }
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(height).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}

test('a picture file is opened by a separate process and stands whole in the card', { timeout: 90_000 }, async t => {
  let session
  try { session = await launchHeadlessGecko({ prefix: 'egdesk-picture-', timeoutMs: 60_000 }) }
  catch (error) { const reason = geckoSkipReason(error); if (reason) { t.skip(reason); return } throw error }
  let paused = null
  try {
    await session.send('Marionette:SetContext', { value: 'chrome' })
    const call = async (fn, ...args) => {
      const { value } = await session.send('WebDriver:ExecuteAsyncScript', { sandbox: null, args: [JSON.stringify(args)], script: `const done = arguments[arguments.length - 1]
        Promise.resolve().then(() => (${fn})(...JSON.parse(arguments[0]))).then(value => done({ json: JSON.stringify(value ?? null) }), error => done({ error: String(error) + error?.stack }))` })
      if (value.error) throw new Error(value.error)
      return JSON.parse(value.json)
    }
    await call((folder, css) => {
      const file = Cc['@mozilla.org/file/local;1'].createInstance(Ci.nsIFile); file.initWithPath(folder)
      Services.io.getProtocolHandler('resource').QueryInterface(Ci.nsISubstitutingProtocolHandler).setSubstitution('egdpicture', Services.io.newFileURI(file))
      const { createEGDeskFilePicture } = ChromeUtils.importESModule('resource://egdpicture/EGDeskFilePicture.sys.mjs')
      const make = tag => document.createElementNS('http://www.w3.org/1999/xhtml', tag), style = make('style'), viewer = make('div'), card = make('div')
      style.textContent = css; viewer.className = 'egdesk-file-viewer'; viewer.tabIndex = 0
      viewer.style.cssText = 'position: fixed; z-index: 9999; left: 20px; top: 20px; width: 400px; height: 300px; box-sizing: border-box;'
      document.documentElement.classList.add('egd-design-virtual')
      card.className = 'egd-file-card'; card.append(viewer); document.documentElement.append(style, card)
      window.egdPicture = { viewer, view: createEGDeskFilePicture({ document, viewer, timers: window }) }
    }, RESOURCES, CSS)
    const show = (bytes, wait = 5000, follows = false) => call(async (bytesBase64, wait, follows) => {
      const { viewer, view } = window.egdPicture
      const shown = await Promise.race([view.show({ name: 'a.png', bytesBase64 }, { follows }), new Promise(resolve => setTimeout(() => resolve('waiting'), wait))])
      const img = viewer.querySelector('img')
      return { shown, text: viewer.textContent, seeThrough: viewer.dataset.seeThrough || null, size: img && [img.offsetWidth, img.offsetHeight], own: img && [img.naturalWidth, img.naturalHeight], press: img?.dataset.press || null, picture: viewer.dataset.picture || null, scrolls: viewer.scrollHeight > viewer.clientHeight }
    }, bytes.toString('base64'), wait, follows)
    const press = () => call(async () => {
      const { viewer } = window.egdPicture, box = viewer.querySelector('img').getBoundingClientRect(), was = viewer.dataset.picture
      let put = 0; const watch = new MutationObserver(() => { put++ }); watch.observe(viewer, { childList: true })
      viewer.querySelector('img').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.bottom - 1 }))
      for (let turn = 0; turn < 100 && viewer.dataset.picture === was; turn++) await new Promise(resolve => setTimeout(resolve, 20))
      const img = viewer.querySelector('img'); await new Promise(resolve => setTimeout(resolve)); watch.disconnect()
      return { rail: put > 0, picture: viewer.dataset.picture, size: [img.offsetWidth, img.offsetHeight], atBottom: viewer.scrollTop + viewer.clientHeight >= viewer.scrollHeight - 12, press: img.dataset.press || null }
    })

    const wide = await show(png(1600, 1000))
    assert.deepEqual([wide.shown, wide.own, wide.seeThrough, wide.press, wide.scrolls], [true, [1600, 1000], null, 'full', false])
    assert.ok(wide.size[0] <= 400 && wide.size[1] <= 280 && Math.abs(wide.size[0] / wide.size[1] - 1.6) < 0.02, `whole and in shape: ${wide.size}`)
    assert.deepEqual(await press(), { rail: true, picture: 'full', size: [1600, 1000], atBottom: true, press: 'fit' }, 'its own size, at the pressed spot, and the scroll rail hears of it')
    // The same file changed on the disk keeps the size it is looked at; another file starts whole.
    assert.equal((await show(png(1700, 1000), 5000, true)).picture, 'full')
    assert.equal((await show(png(1600, 1000))).picture, 'fit')
    await press(); const back = await press(); assert.deepEqual([back.picture, back.rail], ['fit', true])
    // A small one is not blown up, and has no other size to go to.
    const small = await show(png(32, 32, { seeThrough: true }))
    assert.deepEqual([small.size, small.press, small.seeThrough], [[32, 32], null, 'true'])
    // A very long one comes shrunk, and whole when asked.
    const long = await show(png(40, 9000)); assert.equal(long.own[1], 3000); assert.ok(long.size[1] <= 280)
    assert.deepEqual((await press()).size, [40, 9000])
    // Cut in the middle: nothing of it could be read, or some of it.
    assert.equal((await show(png(600, 400).subarray(0, 60))).text, '파일이 깨져 있어 그림을 볼 수 없습니다.')

    // The process that opens it is not the app's: while that one is paused no picture comes, and the app goes on.
    const [pid] = await call(async () => (await ChromeUtils.requestProcInfo()).children.filter(child => child.type === 'extension').map(child => child.pid))
    assert.ok(pid && pid !== session.pid)
    process.kill(pid, 'SIGSTOP'); paused = pid
    const held = await show(png(1600, 1000), 1500); assert.deepEqual([held.shown, held.size], ['waiting', null])
    // Were it to fall over, the card says so or shows the next one; the app stays.
    process.kill(pid, 'SIGKILL'); paused = null
    await call(async () => { for (let turn = 0; turn < 100 && !window.egdPicture.viewer.textContent.includes('깨져'); turn++) await new Promise(resolve => setTimeout(resolve, 50)) })
    assert.equal((await show(png(1600, 1000))).shown, true)
  } finally {
    if (paused) try { process.kill(paused, 'SIGKILL') } catch {}
    await session.close()
  }
})
