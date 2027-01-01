// 잘못 적힌 글을 모든 판에서 지울 때 남기는 것. 글은 남기지 않고 지문만 정본에 둔다. 보조 색인을 새로 만들어도 같은 글이 되돌아오지 않아야 하기 때문이다.
import { createHash } from 'node:crypto'

export const HIDDEN_KEY = 'dev-wiki:hidden'
const sha256 = text => createHash('sha256').update(text).digest('hex')

/** 띄어쓰기, 문장 부호, 대소문자만 다른 글은 같은 글로 본다. 짧은 글은 우연히 같을 수 있어 지문을 만들지 않는다. */
export function printOf(text) {
  const letters = String(text ?? '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  return [...letters].length < 8 ? null : sha256(letters)
}

/** 한 판의 글에서 다시 적히면 안 되는 덩어리. 첫 문단은 요지이고, 끝의 까닭과 근거는 쪽마다 비슷해 뺀다. */
export function printsOf({ summary, body = '' }) {
  const end = body.lastIndexOf('\n까닭: ')
  const text = (end < 0 ? body : body.slice(0, end)).replace(/^지시 범위: [^\n]*\n/, '').trim(), first = text.indexOf('\n\n')
  return [summary, text, ...(first < 0 ? [] : [text.slice(0, first), text.slice(first)])].map(printOf).filter(Boolean)
}

/** 가린 쪽의 번호와 때, 글의 지문, 근거가 된 말의 지문. */
export function readHidden(json) {
  let saved
  try { saved = JSON.parse(json ?? '{}') } catch { saved = {} }
  return { ids: saved?.ids ?? {}, prints: saved?.prints ?? [], said: saved?.said ?? [] }
}

/** 보여 준 그대로일 때만 지우게 하는 값. 그 사이 한 쪽이라도 고쳐지면 달라진다. */
export const confirmOf = rows => sha256(JSON.stringify(rows.map(row => [row.id, row.revision]))).slice(0, 8)
