// A picture file in the File card's viewer.
//
// The file may come from anyone, so its bytes are never decoded in the app's own process: Firefox's
// moz-remote-image: address hands them to a separate sandboxed process (the one it uses for tab icons) and
// gives back plain pixels. If a broken file takes that process down, the app and the card stay.
// It answers with the first frame only, so a moving picture stands still.
//
// What comes back is held in the app itself, so every request names the largest size it may have. A header can say
// less than the picture really is; without that limit a small file could come back as gigabytes of pixels.

// The longest side asked for while the picture is shrunk into the card; the rest is read when it is wanted.
const FIT_SIDE = 3000
const IMAGE_MAX_SIDE = 20_000, IMAGE_MAX_PIXELS = 50_000_000

// What the bytes are, never what the name says, and their size as the header gives it. SVG is not one of
// them: it is a document that can hold scripts and links, and it opens as text.
export function fileImageInfo(bytesBase64) {
  if (typeof bytesBase64 !== 'string' || bytesBase64.length < 32) return null
  let bytes
  try { bytes = atob(bytesBase64) } catch { return null }
  const at = index => bytes.charCodeAt(index)
  const big = index => at(index) * 256 + at(index + 1), little = index => at(index) + at(index + 1) * 256
  const long = index => big(index) * 65536 + big(index + 2)
  // broken: the file ends before the picture does. moving: it has more than the one frame that is shown.
  const info = (type, width, height, { broken = false, moving = false } = {}) => (width > 0 && height > 0
    ? { type, width, height, broken, moving, tooLarge: width > IMAGE_MAX_SIDE || height > IMAGE_MAX_SIDE || width * height > IMAGE_MAX_PIXELS } : null)
  if (bytes.startsWith('\x89PNG\r\n\x1a\n') && bytes.slice(12, 16) === 'IHDR') {
    let index = 8, moving = false, ended = false
    while (!ended && index + 12 <= bytes.length) {
      const kind = bytes.slice(index + 4, index + 8)
      if (kind === 'acTL') moving = true
      ended = kind === 'IEND'
      index += 12 + long(index)
    }
    return info('image/png', long(16), long(20), { broken: !ended, moving })
  }
  if (/^GIF8[79]a/.test(bytes)) return info('image/gif', ...gifSize(bytes, at, little), { broken: !/;\0*$/.test(bytes.slice(-64)), moving: (bytes.match(/\0!\xf9\x04[^]{4}\0[,!]/g) || []).length > 1 })
  if (bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP') {
    const kind = bytes.slice(12, 16), broken = little(4) + little(6) * 65536 + 8 > bytes.length
    if (kind === 'VP8X') return info('image/webp', little(24) + at(26) * 65536 + 1, little(27) + at(29) * 65536 + 1, { broken, moving: !!(at(20) & 2) })
    if (kind === 'VP8L' && at(20) === 0x2f) return info('image/webp', (little(21) & 0x3fff) + 1, ((little(22) >> 6) | ((at(24) & 0x0f) << 10)) + 1, { broken })
    if (kind === 'VP8 ' && bytes.slice(23, 26) === '\x9d\x01\x2a') return info('image/webp', little(26) & 0x3fff, little(28) & 0x3fff, { broken })
    return null
  }
  if (!bytes.startsWith('\xff\xd8\xff')) return null
  // Every size part up to the end counts and the largest one is the picture's. Whole parts are stepped over, so the small preview a
  // photo carries inside its own information is never taken for the photo.
  let size = null, index = 2, ended = false
  while (index + 1 < bytes.length) {
    if (at(index) !== 0xff) {
      if (!size) return null
      index = bytes.indexOf('\xff', index) // through the drawn part, to the next marker
      if (index < 0) break
      continue
    }
    const marker = at(index + 1)
    if (marker === 0xff) { index += 1; continue }
    if (marker < 0x02 || marker >= 0xd0 && marker <= 0xd7) { index += 2; continue } // these stand alone, with no length after them
    if (marker === 0xd9) { ended = true; break }
    if (marker === 0xda && !size || index + 3 >= bytes.length || big(index + 2) < 2) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && index + 8 < bytes.length) {
      size = [Math.max(size?.[0] || 0, big(index + 7)), Math.max(size?.[1] || 0, big(index + 5))]
    }
    index += 2 + big(index + 2)
  }
  return size && info('image/jpeg', ...size, { broken: !ended })
}

// The first picture in it takes the place of the stated size when it is larger, as Firefox draws it.
function gifSize(bytes, at, little) {
  const stated = [little(6), little(8)]
  let index = 13 + (at(10) & 0x80 ? 3 * 2 ** ((at(10) & 7) + 1) : 0)
  while (at(index) === 0x21) {
    index += 2
    while (at(index) > 0) index += at(index) + 1
    index += 1
  }
  if (at(index) !== 0x2c || index + 9 > bytes.length) return stated
  const first = [little(index + 5), little(index + 7)]
  return first[0] > stated[0] || first[1] > stated[1] ? first : stated
}

// A picture nobody looks at any more. Its address is never asked for again, but Firefox would keep the pixels for minutes: hundreds of megabytes for a large one.
export function releasePicture(document, img) {
  if (!img) return
  try {
    const address = img.currentURI
    img.removeAttribute('src')
    if (address) Cc['@mozilla.org/image/tools;1'].getService(Ci.imgITools).getImgCacheForDocument(document).removeEntry(address, document)
  } catch {} // already gone
}

// Reads a picture through the separate process: (blob, info, { whole, side }) → the image, or null when it cannot be read or is not what the file says.
// Shrunk to side; whole: in its own size.
export function createPictureReader(document) {
  const win = document.defaultView?.URL?.createObjectURL ? document.defaultView : globalThis
  // width, height: the largest it may come back; a smaller picture keeps its own size. The address lives only while it is read.
  const load = (blob, [width, height]) => new Promise(resolve => {
    const url = win.URL.createObjectURL(blob), img = document.createElement('img')
    const done = found => { win.URL.revokeObjectURL(url); resolve(found) }
    img.addEventListener('load', () => done(img), { once: true })
    img.addEventListener('error', () => done(null), { once: true })
    img.setAttribute('src', `moz-remote-image://?${new URLSearchParams({ url, stretch: 'false', width, height })}`)
  })
  // Whether what came back is the picture the file spoke of, shrunk to fit or not. turned: a photo taken on its side has them swapped.
  function agrees(img, { width, height }, side) {
    const scale = Math.min(1, side / Math.max(width, height)), near = (got, said) => Math.abs(got - said * scale) < 2
    if (near(img.naturalWidth, width) && near(img.naturalHeight, height)) return { turned: false }
    return near(img.naturalWidth, height) && near(img.naturalHeight, width) ? { turned: true } : null
  }
  // First shrunk, whatever is wanted: only a picture whose shape agrees is asked for in its own size, and never larger than it said.
  return async (blob, info, { whole = false, side = FIT_SIDE } = {}) => {
    const own = Math.max(info.width, info.height), fit = Math.min(own, side)
    const img = await load(blob, [fit, fit]), found = img && agrees(img, info, fit)
    if (!found || !whole || own <= fit) return found ? img : null
    releasePicture(document, img)
    const full = await load(blob, found.turned ? [info.height, info.width] : [info.width, info.height])
    return full && agrees(full, info, own) ? full : null
  }
}

export function createEGDeskFilePicture({ document, viewer, timers = globalThis }) {
  const win = document.defaultView?.URL?.createObjectURL ? document.defaultView : globalThis
  const readPicture = createPictureReader(document), longest = info => Math.max(info.width, info.height)
  let shown = null // { blob, info, name, img, line, whole }
  let turn = 0

  function say(text) {
    turn++
    releasePicture(document, shown?.img)
    shown = null
    delete viewer.dataset.picture; delete viewer.dataset.seeThrough
    viewer.textContent = text
  }

  // Whether the desk shows through it, and whether there is anything on it at all.
  function look(img) {
    try {
      const canvas = document.createElement('canvas'), scale = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight))
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
      const pen = canvas.getContext('2d', { willReadFrequently: true })
      pen.drawImage(img, 0, 0, canvas.width, canvas.height)
      const data = new Uint32Array(pen.getImageData(0, 0, canvas.width, canvas.height).data.buffer)
      return { seeThrough: data.some(pixel => pixel >>> 24 < 255), empty: data.every(pixel => pixel === data[0]) }
    } catch { return { seeThrough: false, empty: false } }
  }

  // Shrunk into the card now, so that its own size is something else to see.
  const shrunk = () => !!shown && longest(shown.info) > Math.max(shown.img.offsetWidth || 0, shown.img.offsetHeight || 0) + 1
  function explain() {
    if (!shown) return
    const full = viewer.dataset.picture === 'full', can = full || shrunk()
    if (can) { shown.img.dataset.press = full ? 'fit' : 'full'; shown.img.title = full ? '두 번 누르면 카드에 맞춰 보입니다.' : '두 번 누르면 원래 크기로 보입니다.' }
    else { delete shown.img.dataset.press; shown.img.title = '' }
  }
  function put(img) {
    img.className = 'egdesk-file-image'
    img.draggable = false
    img.setAttribute('alt', shown.name)
    img.addEventListener('mouseenter', explain)
    if (shown.img !== img) releasePicture(document, shown.img)
    shown.img = img
    viewer.replaceChildren(img, ...(shown.line ? [shown.line] : []))
  }

  // Double-click, or Enter on the viewer: the picture's own size, with the pressed spot staying under the pointer, and back.
  async function toggle(event = null) {
    if (!shown || viewer.dataset.picture !== 'full' && !shrunk()) return false
    if (viewer.dataset.picture === 'full') { viewer.dataset.picture = 'fit'; put(shown.img); explain(); return true }
    let own = shown.img
    const mine = turn, box = shown.img.getBoundingClientRect(), frame = viewer.getBoundingClientRect()
    const zoom = box.width / shown.img.offsetWidth || 1
    const x = event ? event.clientX : frame.left + frame.width / 2, y = event ? event.clientY : frame.top + frame.height / 2
    const across = Math.min(1, Math.max(0, (x - box.left) / box.width)), down = Math.min(1, Math.max(0, (y - box.top) / box.height))
    if (longest(shown.info) > FIT_SIDE && !shown.whole) {
      const img = await readPicture(shown.blob, shown.info, { whole: true })
      if (mine !== turn || !img) return false
      shown.whole = true
      own = img
    }
    viewer.dataset.picture = 'full'
    // Put in again, not only restyled: that is what the card's scroll rail watches for.
    put(own)
    viewer.scrollLeft = shown.img.offsetLeft + across * shown.img.offsetWidth - (x - frame.left) / zoom
    viewer.scrollTop = shown.img.offsetTop + down * shown.img.offsetHeight - (y - frame.top) / zoom
    explain()
    return true
  }
  viewer.addEventListener('dblclick', event => { if (shown && event.target === shown.img) { event.preventDefault(); void toggle(event) } })
  viewer.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing || event.target !== viewer || !shown) return
    event.preventDefault(); void toggle()
  })

  // A file that is not text. The bytes are the ones already read, so nothing is asked of any address outside.
  // follows: the same file, changed on the disk. The old picture and its size stay until the new one is there.
  async function show(read, { follows = false } = {}) {
    const info = fileImageInfo(read.bytesBase64)
    if (!info) { say('이 형식은 편집할 수 없습니다.'); return false }
    if (info.tooLarge) { say(`그림이 너무 커서 열지 않습니다. 가로 ${info.width}, 세로 ${info.height}픽셀입니다.`); return false }
    const full = follows && viewer.dataset.picture === 'full'
    if (!follows) say('')
    const mine = ++turn, waiting = timers.setTimeout(() => { if (mine === turn && !shown) viewer.textContent = '여는 중…' }, 400)
    const blob = new win.Blob([Uint8Array.from(atob(read.bytesBase64), letter => letter.charCodeAt(0))], { type: info.type })
    const img = await readPicture(blob, info, { whole: full })
    timers.clearTimeout(waiting)
    if (mine !== turn) return false
    const seen = img ? look(img) : null
    if (!img || info.broken && seen.empty) { say('파일이 깨져 있어 그림을 볼 수 없습니다.'); return false }
    const note = info.broken ? '파일이 깨져 있어 읽힌 데까지만 보입니다.' : info.moving ? '움직이는 그림의 첫 장면입니다.' : ''
    const line = note ? document.createElement('p') : null
    if (line) { line.className = 'egdesk-file-image-note'; line.textContent = note }
    releasePicture(document, shown?.img)
    shown = { blob, info, name: read.name || '', img: null, line, whole: full }
    put(img)
    viewer.dataset.picture = full ? 'full' : 'fit'
    if (seen.seeThrough) viewer.dataset.seeThrough = 'true'; else delete viewer.dataset.seeThrough
    explain()
    return true
  }

  /** The picture on the card now, as it was read from the file; null when there is none. */
  const current = () => shown && { name: shown.name, blob: shown.blob }

  return { show, say, toggle, current }
}
