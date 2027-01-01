import { collectWindowMaskBoxes } from './EGDeskRecordingMask.sys.mjs'
import { scaleBoxes } from './EGDeskScreenRecorder.sys.mjs'

const MAX_SIDE = 1600
const MAX_BASE64_CHARS = Math.floor(2_000_000 / 3) * 4

// Crop the current view without selecting a card, moving the camera or
// revealing the parts of a card that are outside the window.
export function projectLookRect(width, height, cardRect) {
  const left = Math.max(0, Math.floor(cardRect?.left ?? 0))
  const top = Math.max(0, Math.floor(cardRect?.top ?? 0))
  const right = Math.min(width, Math.ceil(cardRect?.right ?? width))
  const bottom = Math.min(height, Math.ceil(cardRect?.bottom ?? height))
  if (![left, top, right, bottom].every(Number.isFinite) || left >= right || top >= bottom) return null
  return { x: left, y: top, width: right - left, height: bottom - top }
}

// scaleBoxes has already clipped and rounded these rectangles to the image.
// Count their union without sampling the content or exposing mask positions.
// A field that stayed put during capture occurs in both sets of rectangles.
export function projectMaskedPixels(covers, height) {
  if (!covers.length) return 0
  const edges = []
  for (const { x, y, width, height } of covers) {
    edges.push({ x, y, height, delta: 1 }, { x: x + width, y, height, delta: -1 })
  }
  edges.sort((a, b) => a.x - b.x)
  const depth = new Int32Array(height)
  let previous = 0, covered = 0, pixels = 0
  for (const edge of edges) {
    pixels += (edge.x - previous) * covered
    previous = edge.x
    for (let y = edge.y; y < edge.y + edge.height; y++) {
      const wasCovered = depth[y] > 0
      depth[y] += edge.delta
      if (wasCovered !== (depth[y] > 0)) covered += edge.delta
    }
  }
  return pixels
}

export async function captureProjectLook({ window, document, rect, frames, chromeCovers }) {
  const scale = Math.min(1, MAX_SIDE / Math.max(rect.width, rect.height))
  const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas')
  canvas.width = Math.max(1, Math.floor(rect.width * scale))
  canvas.height = Math.max(1, Math.floor(rect.height * scale))
  const ctx = canvas.getContext('2d', { alpha: false })
  const mask = () => collectWindowMaskBoxes({ frames, chromeCovers })
  const before = await mask()
  const area = new window.DOMRect(rect.x, rect.y, rect.width, rect.height)
  const bitmap = await window.browsingContext.currentWindowGlobal.drawSnapshot(area, scale, 'white')
  try {
    const after = await mask()
    const boxes = [...before.boxes, ...after.boxes].map(box => ({ ...box, x: box.x - rect.x, y: box.y - rect.y }))
    const covers = scaleBoxes(boxes, canvas.width / rect.width, canvas.height / rect.height, canvas)
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    ctx.fillStyle = 'black'
    for (const box of covers) ctx.fillRect(box.x, box.y, box.width, box.height)
    for (const quality of [0.86, 0.65, 0.4]) {
      const url = canvas.toDataURL('image/jpeg', quality)
      const prefix = 'data:image/jpeg;base64,'
      if (!url.startsWith(prefix)) throw new Error('JPEG unavailable')
      const data = url.slice(prefix.length)
      if (data.length <= MAX_BASE64_CHARS) return { data, width: canvas.width, height: canvas.height,
        maskedPixels: projectMaskedPixels(covers, canvas.height) }
    }
    throw new Error('JPEG too large')
  } finally {
    bitmap.close()
  }
}
