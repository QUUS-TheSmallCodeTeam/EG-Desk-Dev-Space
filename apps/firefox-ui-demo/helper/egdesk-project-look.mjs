// The visual read is available only through the isolated project launcher.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

export const DESK_LOOK_LIMIT = 2_000_000
export const DESK_LOOK_REPLY_LIMIT = Math.ceil(DESK_LOOK_LIMIT / 3) * 4 + 4096
export const DESK_LOOK_SIDE_LIMIT = 1600
export const DESK_LOOK_CARD_ID = /^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$/
export const DESK_LOOK_UNAVAILABLE = '평소 책상은 화면 그림을 제공하지 않습니다. desk_inspect로 책상 상태를, egdesk_read_card로 카드 내용을 읽으세요. 그림은 전용 책상(egdesk-project)에서 볼 수 있습니다.'
export const DESK_LOOK_TOOL = Object.freeze({
  action: 'desk_look',
  group: 'look',
  description: '전용 책상에서 지금 보이는 화면을 읽습니다. 카드나 카메라를 움직이지 않습니다. 카드 배치나 수정 뒤 화면을 확인할 때 쓰세요.',
  argsSchema: {
    type: 'object',
    additionalProperties: false,
    properties: { cardId: { type: 'string', minLength: 1, maxLength: 96, description: '한 카드만 볼 때 현재 보드의 카드 ID' } },
  },
})

export const DESK_LOOK_OBSTRUCTIONS = Object.freeze({
  'window-dialog': 'Firefox 대화상자가 책상을 가리고 있습니다. 약관이나 개인정보 선택은 사용자가 창에서 한 뒤 다시 확인하세요.',
  'initial-browser': '처음 열린 브라우저가 책상을 덮고 있습니다. 책상으로 들어간 뒤 다시 확인하세요.',
})

// Keep the warning ahead of large card lists, including on older bridges.
// Layout and selection remain useful even when visibility is unknown.
export function withInspectObstruction(data, reason) {
  if (typeof reason !== 'string' || !Object.hasOwn(DESK_LOOK_OBSTRUCTIONS, reason)) return data
  const {
    visibleCards, visibleCardsCount, visibleCardsRead, visibleCardsOmitted, visibleCardsTruncated,
    ontologyMapObstruction, screenEvidence, note, ...layout
  } = data
  return {
    ontologyMapObstruction: reason,
    visibleCardsRead: false,
    screenEvidence: { source: 'obstructed', image: false },
    note: DESK_LOOK_OBSTRUCTIONS[reason] + ' 지금 어떤 카드가 보이는지는 알 수 없습니다. inView와 seenPart는 카드 위치와 화면 범위만 비교한 값입니다.',
    ...layout,
  }
}

function jpegSize(bytes) {
  let at = 2
  while (at < bytes.length - 4 && bytes[at++] === 0xff) {
    while (bytes[at] === 0xff) at++
    const marker = bytes[at++]
    if (marker === 0xda || marker === 0xd9 || at + 2 > bytes.length) break
    const length = bytes.readUInt16BE(at)
    if (length < 2 || at + length > bytes.length) break
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
      return { height: bytes.readUInt16BE(at + 3), width: bytes.readUInt16BE(at + 5) }
    }
    at += length
  }
  return null
}

export function readDeskLookImage(value) {
  if (!value || !Number.isInteger(value.width) || !Number.isInteger(value.height) ||
      Math.min(value.width, value.height) < 1 || Math.max(value.width, value.height) > DESK_LOOK_SIDE_LIMIT ||
      typeof value.data !== 'string' || value.data.length > DESK_LOOK_REPLY_LIMIT ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) return null
  const bytes = Buffer.from(value.data, 'base64')
  if (bytes.length > DESK_LOOK_LIMIT || bytes.length < 4 ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9 ||
      bytes.toString('base64') !== value.data) return null
  const size = jpegSize(bytes)
  if (!size || size.width !== value.width || size.height !== value.height) return null
  if (value.maskedPixels != null && (!Number.isSafeInteger(value.maskedPixels) ||
      value.maskedPixels < 0 || value.maskedPixels > size.width * size.height)) return null
  if (value.obstruction != null && (typeof value.obstruction !== 'string' ||
      !Object.hasOwn(DESK_LOOK_OBSTRUCTIONS, value.obstruction))) return null
  return { width: value.width, height: value.height, data: value.data, bytes,
    maskedPixels: value.maskedPixels ?? null, obstruction: value.obstruction ?? null }
}

// A JPEG can be delivered while the Desk behind a dialog is entirely unseen.
// An older bridge cannot tell us how much of the capture it covered.
export function describeDeskLook({ width, height, maskedPixels, obstruction }) {
  const area = width * height
  const notes = []
  if (obstruction) notes.push(DESK_LOOK_OBSTRUCTIONS[obstruction], '가려진 책상과 카드 내용은 확인할 수 없습니다.')
  if (maskedPixels == null) notes.push('보호를 위해 가린 면적은 알 수 없습니다.')
  else if (maskedPixels === area) notes.push('그림 전체가 보호 처리되어 내용을 볼 수 없습니다.')
  else if (maskedPixels > 0) notes.push('보호를 위해 검게 가린 부분은 확인할 수 없습니다.')
  return {
    coverage: obstruction ? 'obstructed' : maskedPixels == null ? 'unknown' :
      maskedPixels === area ? 'masked' : maskedPixels ? 'partly-masked' : 'unmasked',
    ...(obstruction ? { obstruction } : {}),
    ...(maskedPixels == null ? {} : { maskedPixels }),
    ...(notes.length ? { note: notes.join(' ') } : {}),
  }
}

export function createDeskLookFiles() {
  let dir = null
  const paths = []
  const dispose = () => {
    if (dir) {
      for (const file of paths.splice(0)) fs.rmSync(file, { force: true })
      try { fs.rmdirSync(dir) } catch {}
      dir = null
    }
  }
  return {
    save(bytes) {
      dir ??= fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'egdesk-look-'))
      const file = path.join(dir, randomUUID() + '.jpg')
      fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
      paths.push(file)
      if (paths.length > 12) fs.rmSync(paths.shift(), { force: true })
      return file
    },
    dispose,
  }
}
