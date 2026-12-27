import { createPictureReader, fileImageInfo, releasePicture } from './EGDeskFilePicture.sys.mjs'

// A picture put on a message: dropped from a file card, pasted, or picked as a file. All three come through prepare().
// The helper (egdesk-chat-picture.mjs) refuses protected names, takes off the place, the camera and the time, and says when a
// picture has to be drawn again. That is done here through Firefox's separate process, never by the app's own decoder.
export const CHAT_PICTURE_LIMIT = 5 // the same as the helper's
const SIDE = 2000, BYTES = 2 * 1024 * 1024
const FILE_BYTES = 8 * 1024 * 1024 // the largest file a file card opens
const THUMB_SIDE = 320, THUMBS = 60

const said = text => Object.assign(new Error(text), { said: true })
const longest = info => Math.max(info.width, info.height)

export function base64Of(bytes) {
  let text = ''
  for (let index = 0; index < bytes.length; index += 32768) text += String.fromCharCode(...bytes.subarray(index, index + 32768))
  return btoa(text)
}
const bytesOf = base64 => Uint8Array.from(atob(base64), letter => letter.charCodeAt(0))
/** By the first bytes, not by the name. */
export const startsLikePicture = bytes => /^(?:\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF[^]{4}WEBP)/.test(String.fromCharCode(...bytes.subarray(0, 16)))

/** request(path, options): one call to the helper, answering its JSON or throwing an error with .status. */
export function createEGDeskChatPictures({ document, request }) {
  const win = document.defaultView?.URL?.createObjectURL ? document.defaultView : globalThis
  const readPicture = createPictureReader(document)
  const thumbs = new Map() // pictureId -> a small picture of our own making, or '' when the picture is not kept

  const canvasOf = (img, side) => {
    const canvas = document.createElement('canvas'), scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight))
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas
  }
  const seeThrough = img => {
    const canvas = canvasOf(img, 256)
    return new Uint32Array(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.buffer).some(pixel => pixel >>> 24 < 255)
  }

  async function drawAgain(blob, info) {
    const img = await readPicture(blob, info, { side: SIDE })
    if (!img) throw said('파일이 깨져 있어 그림을 붙이지 않았습니다.')
    try { return await smallEnough(img, info) } finally { releasePicture(document, img) }
  }
  async function smallEnough(img, info) {
    const small = seeThrough(img) ? 'image/webp' : 'image/jpeg'
    for (const [side, type] of [...(info.type === 'image/jpeg' ? [] : [[SIDE, 'image/png']]), [SIDE, small], [1400, small], [900, small]]) {
      const canvas = canvasOf(img, side), made = await new Promise(resolve => canvas.toBlob(resolve, type, 0.9))
      if (made?.type === type && made.size <= BYTES) return { bytes: new Uint8Array(await made.arrayBuffer()), side: Math.max(canvas.width, canvas.height) }
    }
    throw said('그림을 보낼 수 있는 크기로 줄이지 못해 붙이지 않았습니다.')
  }

  /** { name, path?, relativePath?, blob: Blob or () => Blob } → { row, note }: the picture as it will be sent. A refusal says why (error.said). */
  async function prepare({ name, path, relativePath, blob }) {
    if (typeof blob === 'function') blob = await blob()
    if (blob.size > FILE_BYTES) throw said('그림 파일이 8MB를 넘어 붙이지 않았습니다.')
    const source = new Uint8Array(await blob.arrayBuffer()), base64 = base64Of(source), info = fileImageInfo(base64)
    if (!info) throw said('그림으로 보낼 수 없는 파일이라 붙이지 않았습니다.')
    if (info.tooLarge) throw said(`그림이 너무 커서 붙이지 않았습니다. 가로 ${info.width}, 세로 ${info.height}픽셀입니다.`)
    if (info.broken) throw said('파일이 깨져 있어 그림을 붙이지 않았습니다.')
    const put = imageBase64 => request('/chat/pictures', { method: 'POST', body: JSON.stringify({ name, ...(path ? { path } : {}), ...(relativePath ? { relativePath } : {}), imageBase64 }) })
    let row = null, side = longest(info)
    if (info.type !== 'image/gif' && !info.moving && side <= SIDE && source.length <= BYTES) {
      // What came back has to be the picture the file spoke of, also when nothing is drawn again.
      const seen = await readPicture(blob, info, { side: THUMB_SIDE })
      if (!seen) throw said('파일이 깨져 있어 그림을 붙이지 않았습니다.')
      releasePicture(document, seen)
      try { row = await put(base64) } catch (error) { if (error?.code !== 'CHAT_PICTURE_REDRAW') throw error }
    }
    if (!row) {
      const again = await drawAgain(blob, info)
      side = again.side
      row = await put(base64Of(again.bytes))
    }
    thumbs.delete(row.pictureId)
    return { row, note: [side < longest(info) && `크기를 줄여 보냅니다. 가로 ${row.width}, 세로 ${row.height}픽셀입니다.`, info.moving && '움직이는 그림의 첫 장면만 보냅니다.'].filter(Boolean).join(' ') }
  }

  async function small(pictureId, clientThreadId) {
    let kept
    try { kept = await request(`/chat/pictures/${pictureId}${clientThreadId ? `?clientThreadId=${encodeURIComponent(clientThreadId)}` : ''}`) }
    catch (error) { if (error?.status === 404) return ''; throw error }
    const info = fileImageInfo(kept.imageBase64), img = info && await readPicture(new win.Blob([bytesOf(kept.imageBase64)], { type: info.type }), info, { side: THUMB_SIDE })
    const src = img ? canvasOf(img, THUMB_SIDE).toDataURL('image/webp', 0.85) : ''
    releasePicture(document, img)
    return src
  }
  /** The small picture with its name. A picture that is no longer kept leaves its name and says so. */
  function thumbnail(row, clientThreadId, gone = '그림은 남아 있지 않습니다.') {
    const holder = document.createElement('span')
    holder.className = 'egd-chat-picture-thumb'
    const show = src => {
      if (!src) { holder.dataset.gone = 'true'; holder.textContent = gone; return }
      const img = document.createElement('img')
      img.setAttribute('src', src); img.setAttribute('alt', ''); img.draggable = false
      holder.replaceChildren(img)
    }
    const known = thumbs.get(row.pictureId)
    if (typeof known === 'string') { show(known); return holder }
    const reading = known || small(row.pictureId, clientThreadId)
    if (!known) {
      thumbs.set(row.pictureId, reading)
      while (thumbs.size > THUMBS) thumbs.delete(thumbs.keys().next().value)
      reading.then(src => { if (thumbs.get(row.pictureId) === reading) thumbs.set(row.pictureId, src) }, () => { if (thumbs.get(row.pictureId) === reading) thumbs.delete(row.pictureId) })
    }
    reading.then(show, () => {}) // the helper did not answer: asked again at the next redraw
    return holder
  }

  return { prepare, thumbnail }
}

const PICTURE_NAME = /\.(?:png|jpe?g|gif|webp)$/i
/** What Cmd+V would put on a message: [{ name, path?, blob }], or null when the clipboard holds words or anything else. */
export function clipboardPictures({ Cc, Ci, Services, File, Blob }) {
  const board = Services.clipboard, has = flavor => board.hasDataMatchingFlavors([flavor], Ci.nsIClipboard.kGlobalClipboard)
  const take = (flavor, kind) => {
    const transfer = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable), data = {}
    transfer.init(null)
    transfer.addDataFlavor(flavor)
    board.getData(transfer, Ci.nsIClipboard.kGlobalClipboard)
    transfer.getTransferData(flavor, data)
    return data.value.QueryInterface(kind)
  }
  try {
    if (has('application/x-moz-file')) {
      const file = take('application/x-moz-file', Ci.nsIFile)
      if (!PICTURE_NAME.test(file.leafName)) return null
      // Of several copied files Firefox on macOS hands over the first one only (nsClipboard.mm), beside the names of all of them, one to a line.
      const names = has('text/plain') ? take('text/plain', Ci.nsISupportsString).data.split(/\r\n|\r|\n/).filter(Boolean) : []
      return [{ name: file.leafName, path: file.path, blob: () => File.createFromNsIFile(file), ...(names.length > 1 ? { copied: names.length } : {}) }]
    }
    if (has('text/plain') || !has('image/png')) return null
    const stream = take('image/png', Ci.nsIInputStream), reader = Cc['@mozilla.org/binaryinputstream;1'].createInstance(Ci.nsIBinaryInputStream)
    reader.setInputStream(stream)
    const parts = []
    for (let left = stream.available(); left; left = stream.available()) parts.push(new Uint8Array(reader.readByteArray(left)))
    return parts.length ? [{ name: '붙여 넣은 그림', blob: () => new Blob(parts, { type: 'image/png' }) }] : null
  } catch { return null }
}
