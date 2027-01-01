// 사람이 대화를 되감으면 그 뒤의 말과 답, 거기 붙은 글이 함께 사라진다. 장부에는 붙인 것으로 남아 있어, 사라진 때를 찾아 빼지 않으면 같은 것을 다시 물어도 AI는 위키 글 없이 답한다.
// T3 대화면 T3가 적어 둔 차례로, 아니면 엔진의 대화 기록으로 찾는다. Antigravity는 되감으면 새 대화를 열어 장부도 새로 시작한다.
import fs from 'node:fs'
import path from 'node:path'
import { readTail } from './conversation.mjs'
import { spoken as ownWords } from './selector.mjs'
import { t3Rewinds } from './t3-talk.mjs'

const rowOf = line => { try { return JSON.parse(line) } catch { return null } }
const rowAt = (file, at) => rowOf(readTail(file, at).text.split('\n', 1)[0])

/** 되감아 사라진 구간들(spans). from 뒤부터 until까지(밀리초)에 붙은 글은 이제 대화에 없다. transcript는 T3 대화가 아닐 때만 부른다. prompt는 지금 막 한 말이다.
 * end는 T3 밖의 Claude 기록이 지금 끝난 자리다. 이번 말이 되감은 뒤의 첫 말인지는 그 뒤에 적힌 줄로 rewoundSince가 가린다. */
export function rewoundSpans(env, session, channel, transcript, prompt) {
  const spans = t3Rewinds(env, session, channel)
  if (spans) return { spans }
  try {
    const file = channel === 'antigravity' ? undefined : transcript()
    return !file ? { spans: [] } : channel === 'claude' ? claudeRewinds(file, prompt) : { spans: codexRewind(file) }
  } catch { return { spans: [] } } // 기록을 읽지 못하면 되감지 않은 것으로 본다.
}

/** 말을 보낸 뒤 그 차례의 도구 앞이나 답이 끝날 때. 이번 말의 줄이 앞의 끝(end)에 이어져 있으면 되감지 않은 것이라 뒤에 적힌 줄만 읽고 끝낸다. 말이 아직 적히지 않았으면 null이다. */
export function rewoundSince(file, { size, leaf }) {
  const rows = rowsIn(readTail(file, size, REACH).text), fresh = new Set(rows.map(row => row.uuid))
  if (!rows.length) return null
  return rows.every(row => (fresh.has(row.parentUuid) || row.parentUuid === leaf) && nth(row) !== 1) ? [] : claudeRewinds(file).spans
}

/** Codex는 되감으면 이름 끝에 새 번호를 단 기록을 열고, 앞 기록의 어디까지 이어받는지를 첫 줄에 적는다. 이어받지 않은 첫 줄부터 새 기록을 연 때까지가 사라졌다. */
function codexRewind(file) {
  if (!/_[0-9a-f-]{36}\.jsonl$/.test(file)) return []
  const { timestamp, payload } = rowAt(file, 0) ?? {}
  const { thread_id: thread, end_ordinal_exclusive: cut, end_byte_offset: at } = payload?.history_base ?? {}
  if (typeof thread !== 'string' || !Number.isSafeInteger(at)) return []
  // 앞 기록은 새 기록과 같은 날의 폴더나 대화를 처음 연 날의 폴더에 있다. 대화 번호의 앞 열두 자리가 연 때다.
  const opened = new Date(parseInt(thread.replaceAll('-', '').slice(0, 12), 16)), here = path.dirname(file)
  const born = Number.isNaN(opened.getTime()) ? here : path.join(here, '..', '..', '..',
    String(opened.getFullYear()), ...[opened.getMonth() + 1, opened.getDate()].map(part => String(part).padStart(2, '0')))
  for (const folder of new Set([here, born])) {
    for (const name of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
      if (!name.startsWith('rollout-') || !name.includes('-' + thread) || !name.endsWith('.jsonl')) continue
      const row = rowAt(path.join(folder, name), at)
      if (row?.ordinal === cut) return [{ from: Date.parse(row.timestamp) - 1, until: Date.parse(timestamp) }]
    }
  }
  return []
}

const spoken = row => row.type === 'user' && !row.isMeta && !row.isCompactSummary
  && !(Array.isArray(row.message?.content) && row.message.content.some(part => part?.type === 'tool_result'))

/** 도구를 오래 쓴 차례 하나가 몇 MB다. 되감은 차례의 앞까지 닿아야 갈라진 자리가 보인다. */
const REACH = 16 * 1024 * 1024

const rowsIn = text => text.split('\n').filter(line => line.startsWith('{"parentUuid":')).map(rowOf).filter(row => row?.uuid && !row.isSidechain && Date.parse(row.timestamp))

/** 사람의 말이 지금 대화의 몇 번째인지. 끝난 일 알림의 줄에도 앞 말의 번호가 적히므로 사람의 말만 센다. */
const nth = row => spoken(row) && row.origin?.kind === 'human' ? row.turnPosition?.promptIndex : undefined

/** Claude는 되감으면 같은 기록의 앞자리에서 새 가지를 낸다. 새 가지보다 먼저 적힌 사람의 말이 그 자리에서 갈라져 있으면 되감은 것이다. 도구 여럿을 함께 부를 때도 줄은 갈라지지만 사람의 말은 없다. */
function claudeRewinds(file, prompt) {
  const size = fs.statSync(file).size
  const rows = rowsIn(readTail(file, undefined, REACH).text)
  const byId = new Map(rows.map((row, index) => [row.uuid, { row, index }]))
  const next = new Map() // 지금 가지의 줄마다 바로 다음 줄
  for (let one = byId.get(rows.at(-1)?.uuid), after = Infinity; one && !next.has(one.row.uuid); one = byId.get(one.row.parentUuid)) {
    next.set(one.row.uuid, after)
    after = one.index
  }
  const left = new Map(), spans = new Map()
  for (const [index, row] of rows.entries()) {
    if (next.has(row.uuid)) continue
    const fork = next.has(row.parentUuid) ? row.parentUuid : left.get(row.parentUuid)
    if (!fork) continue
    left.set(row.uuid, fork)
    const span = spans.get(fork) ?? { from: Date.parse(byId.get(fork).row.timestamp), until: 0 }
    span.until = Math.max(span.until, Date.parse(row.timestamp))
    span.said ||= spoken(row) && index < next.get(fork)
    spans.set(fork, span)
  }
  // 맨 앞으로 되감으면 이을 줄이 없어, 버린 가지의 끝을 부모로 적고 말의 번호만 1로 되돌린다. 그 앞은 모두 사라졌다.
  const branch = [...next.keys()].map(id => byId.get(id).row), first = branch.findIndex(row => nth(row) === 1)
  const emptied = first >= 0 && branch.slice(first + 1).some(nth) ? [{ from: 0, until: Date.parse(branch[first + 1].timestamp) }] : []
  return { spans: [...[...spans.values()].filter(span => span.said), ...emptied, ...saidAgain(emptied.length ? branch.slice(0, first + 1) : branch, prompt)], end: { size, leaf: rows.at(-1)?.uuid } }
}

const wordsOf = ({ message }) => Array.isArray(message?.content) ? message.content.map(part => part?.text ?? '').join('\n') : String(message?.content ?? '')
/** 사람이 한 말의 글자와 숫자만 남긴다. 띄어쓰기, 물음표, 마침표만 다르면 같은 말이다. */
const letters = text => ownWords(text).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const pairs = text => { const all = new Set(); for (let i = 1; i < text.length; i++) all.add(text.slice(i - 1, i + 1)); return all }

/** 한 말이 다른 말을 거의 그대로 담았는지: 앞뒤에 보탰거나, 줄였거나, 낱말을 고쳤다. 비슷한 말로 일을 이어 시키는 "다음 카드도 고쳐 줘" 같은 짧은 말은 글자가 다르면 다른 말이다.
 * 이어진 두 글자가 열에 여섯 넘게 겹치면 고친 말로 본다. 앱이 겉봉을 씌운 긴 글은 겉봉이 같아 늘 겹치므로 통째로 든 때만 본다. */
function resaid(one, other) {
  const [short, long] = one.length < other.length ? [one, other] : [other, one]
  if (short.length < 10) return false
  if (long.includes(short)) return true
  if (long.length < 15 || long.length > Math.min(1000, short.length * 3)) return false
  const own = pairs(short), held = pairs(long)
  return [...own].filter(pair => held.has(pair)).length >= own.size * 0.6
}

/** Claude는 되감은 뒤 처음 한 말을 훅이 끝난 뒤에 적어, 그 말에서는 새 가지가 아직 없다. 되감으면 그 말이 입력란에 돌아오므로, 지금 가지에서 한 말을 거의 그대로 담은 말이면 그 자리로 되감은 것으로 본다. 두 번 한 말이면 나중 것이다.
 * 되감지 않고 한 말이어도 글이 한 번 더 붙을 뿐이다. 세 번 넘게 되풀이한 말은 버릇이나 정해 둔 부탁이라 되감은 것으로 보지 않는다. */
function saidAgain(branch, prompt) {
  const words = letters(prompt)
  if (words.length < 10) return []
  const same = branch.filter(row => spoken(row) && resaid(words, letters(wordsOf(row))))
  return same.length && same.length < 3 ? [{ from: Date.parse(same[0].timestamp) - 1, until: Date.now() }] : []
}
