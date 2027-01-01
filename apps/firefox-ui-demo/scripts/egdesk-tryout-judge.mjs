// 판정하는 쪽이 그림만 보고 답한 것과, 재는 쪽이 화면마다 옮겨 적은 값을 모아 표로 낸다.
// 네 물음과 무게는 EG-Desk PR #6 §3.3, 같은 사실은 같은 문서 §3의 ⑤를 따른다. 한 점수로 합치지 않고, 답이 없으면 "못 잼"이다.
import fs from 'node:fs'
import path from 'node:path'
import { compareRuns } from './egdesk-agent-uiux-metrics.mjs'
import { spaceTable } from './egdesk-tryout-space.mjs'
import { stepTables } from './egdesk-tryout-steps.mjs'
import { versionLines } from './egdesk-tryout-version.mjs'

const PREPARED = new URL('../docs/design/first-use-tryout/prepared.json', import.meta.url)
const row = cells => '| ' + cells.join(' | ') + ' |'
const table = (head, rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n')
const plain = value => String(value).normalize('NFC').replace(/\s+/gu, ' ').trim()

// ── 자리 맞음의 네 물음 ──

// 답은 true(그렇다), 아닌 까닭을 적은 글(아니다), null(물을 것이 아니다) 가운데 하나다.
const QUESTIONS = [
  ['helps', '일을 돕지 않음'], ['timely', '때와 상태에 안 맞음'], ['near', '관련된 것과 떨어짐'], ['clear', '왜 있는지 모름'],
]
const no = answer => typeof answer === 'string' && answer.trim() !== ''
const answered = answer => answer === true || no(answer)
const nameOf = item => `${item.n}번 ${item.what}`
const keyOf = item => item.n + ' ' + plain(item.what)

// 여러 사람에게 물었으면 한 사람이라도 모른 것을 남기고, 몇 명이 몰랐는지를 까닭 앞에 적는다.
function together(answers) {
  const lost = answers.filter(no)
  return !answers.length ? null : !lost.length ? true : (answers.length > 1 ? `${answers.length}명 중 ${lost.length}명. ` : '') + lost.map(plain).join(' / ')
}

function itemsOf({ name, judge, asked = [] }) {
  const { items } = judge
  if (!Array.isArray(items) || !items.length) throw new Error(name + ': 보이는 것의 번호 목록이 비어 있습니다.')
  if (items.some(item => !Number.isInteger(item?.n) || !item.what) || new Set(items.map(item => item.n)).size !== items.length) {
    throw new Error(name + ': 보이는 것마다 서로 다른 번호와 이름을 적어 주세요.')
  }
  // 넷째 물음은 써 본 쪽이 일을 마친 뒤 같은 번호로 답한 것이다. 판정하는 쪽이 짐작해 채우지 않는다.
  const strange = [...new Set(asked.flatMap(Object.keys))].filter(n => !items.some(item => String(item.n) === n))
  if (strange.length) throw new Error(`${name}: 써 본 쪽의 답에 목록에 없는 번호가 있습니다(${strange.join(', ')}).`)
  for (const item of items) for (const [key] of QUESTIONS.slice(0, 3)) {
    if (item[key] != null && !answered(item[key])) throw new Error(`${name}: ${nameOf(item)}의 답은 true, 아닌 까닭, null 가운데 하나로 적어 주세요.`)
  }
  return items.map(item => ({ ...item, clear: together(asked.map(answer => answer[item.n]).filter(answered)) }))
}

/**
 * 판정한 화면마다 한 줄. 모든 목록에 함께 있는 것만 세어 견주고, 한쪽에만 있는 것은 따로 적는다.
 * judged: [{ name, judge: { items: [{ n, what, where, helps, timely, near }], biggestText, widestColor, uses }, asked: [{ "번호": 답 }], usage }]
 */
export function judgeTables(judged) {
  const read = judged.map(one => ({ ...one, items: itemsOf(one) }))
  const common = read.map(({ items }) => new Set(items.map(keyOf))).reduce((a, b) => new Set([...a].filter(key => b.has(key))))
  const wrong = item => QUESTIONS.some(([key]) => no(item[key]))
  const count = (items, key) => {
    const replies = items.filter(item => answered(item[key])), bad = replies.filter(item => no(item[key]))
    return replies.length ? `${bad.length}/${replies.length}` + (bad.length ? ` (${bad.map(item => item.n).join(', ')})` : '') : '못 잼'
  }
  const places = table(['화면', '함께 있는 것', ...QUESTIONS.map(([, label]) => label), '하나라도 아님', '이 화면에만 있는 것'], read.map(({ name, items }) => {
    const shared = items.filter(item => common.has(keyOf(item))), own = items.filter(item => !common.has(keyOf(item)))
    return [name, shared.length, ...QUESTIONS.map(([key]) => count(shared, key)), shared.filter(wrong).length,
      own.map(item => nameOf(item) + (wrong(item) ? '(아님)' : '')).join(', ') || '없음']
  }))
  const reasons = read.flatMap(({ name, items }) => items.flatMap(item => QUESTIONS.filter(([key]) => no(item[key]))
    .map(([key, label]) => `- ${name}, ${nameOf(item)}: ${label}. ${plain(item[key])}`)))
  return ['자리 맞음 (아님/물은 것, 괄호는 번호)', places, ...reasons, '', '무게', weightTable(read)].join('\n')
}

// 가장 큰 글자와 가장 넓은 색은 그림에서 고르고, 쓴 횟수는 기록에서 온다. uses는 번호를 기록에 남은 이름에 이은 것이고, 읽고 답한 글은 "읽음"이다.
function weightTable(read) {
  return table(['화면', '가장 큰 글자', '가장 넓은 색', '가장 많이 쓴 것', '읽는 법'], read.map(({ name, judge: { uses, biggestText, widestColor }, items, usage }) => {
    const times = item => uses && usage ? (uses[item.n] ?? []).reduce((sum, id) => sum + (id === '읽음' ? 1 : usage.find(use => use.id === id)?.used ?? 0), 0) : null
    const loud = [biggestText, widestColor].map(n => items.find(item => item.n === n) ?? null)
    const cells = loud.map(item => {
      const used = item && times(item)
      return !item ? '못 잼' : nameOf(item) + (used === null ? ' (쓴 횟수 못 잼)' : used ? ` (${used}번 씀)` : ' (안 씀)')
    })
    const most = usage ? Math.max(0, ...usage.map(use => use.used)) : null
    const top = most === null ? '못 잼' : most ? usage.filter(use => use.used === most).map(use => use.id).join(', ') + ` (${most}번)` : '없음'
    // 눈에 가장 띄는 둘을 한 번도 쓰지 않았으면 덜 중요한 것이 튀는 것이다.
    return [name, ...cells, top, loud.every(item => item && times(item) === 0) ? '덜 중요한 것이 튄다' : '']
  }))
}

// ── 같은 사실 ──

const number = value => typeof value === 'number' ? value : Number(/-?\d[\d,]*(?:\.\d+)?/.exec(String(value))?.[0].replaceAll(',', '') ?? NaN)
const CUT = /(?:…|\.{3})$/u
// 끝이 잘려 보인 글은 앞부분이 맞으면 같은 것으로 본다. 잘렸다는 것은 표에 따로 적는다.
const sameText = (a, b) => a === b || [[a, b], [b, a]].some(([short, long]) => CUT.test(short) && short.replace(CUT, '').trim() && long.startsWith(short.replace(CUT, '').trimEnd()))
const list = value => [value].flat().map(plain)
// 기대값이 수면 "3개"와 3을 같은 값으로 보고, 여럿이면 차례와 상관없이 하나씩 짝을 짓는다.
function sameValue(want) {
  if (typeof want === 'number') return (a, b) => number(a) === number(b)
  return (a, b) => {
    const left = list(b)
    return list(a).every(one => { const at = left.findIndex(other => sameText(one, other)); return at >= 0 && left.splice(at, 1) }) && !left.length
  }
}
// 어긋남이 큰 것부터 적는다.
const RESULT = {
  'all-wrong': '모든 화면이 똑같이 틀림', wrong: '기대값과 다름', differs: '화면끼리 다름', unmeasured: '못 잼',
  'agree-only': '화면끼리는 같음, 기대값은 못 잼', same: '맞음',
}

/**
 * 준비하는 쪽이 화면을 보기 전에 셈한 값과, 화면마다 보인 값을 함께 견준다. 화면끼리만 견주면 모두 똑같이 틀린 것을 놓친다.
 * expected: [{ id, expected }], seen: [{ id, where, value, shot }]. 이름이 여럿인 사실은 배열로 적고, 셈할 원자료가 없으면 expected를 null로 둔다.
 */
export function compareSightings(expected, seen) {
  const order = Object.keys(RESULT)
  return [...new Set([...expected, ...seen].map(fact => fact.id))].map(id => {
    const want = expected.find(fact => fact.id === id)?.expected ?? null
    const places = seen.filter(sight => sight.id === id && sight.value != null), equal = sameValue(want)
    const off = want === null ? [] : places.filter(place => !equal(place.value, want))
    const result = !places.length ? 'unmeasured' : !places.every(place => equal(place.value, places[0].value)) ? 'differs'
      : want === null ? places.length > 1 ? 'agree-only' : 'unmeasured' : !off.length ? 'same' : places.length > 1 ? 'all-wrong' : 'wrong'
    return { id, expected: want, places, off, result }
  }).sort((a, b) => order.indexOf(a.result) - order.indexOf(b.result))
}

export function factTable({ name, expected = [], seen = [] }) {
  const cell = (place, off) => `${list(place.value).join(', ')} (${place.where}${place.shot ? ', ' + place.shot : ''}${off.includes(place) ? ', 틀림' : ''}${list(place.value).some(one => CUT.test(one)) ? ', 잘림' : ''})`
  return [`같은 사실: ${name}`, table(['사실', '기대값', '화면마다 보인 값', '결과'], compareSightings(expected, seen).map(({ id, expected: want, places, off, result }) =>
    [id, want === null ? '못 잼' : list(want).join(', '), places.map(place => cell(place, off)).join(' / ') || '보지 못함', RESULT[result]]))].join('\n')
}

// ── 폴더만 적으면 모든 표 ──

export const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
/** 준비하는 쪽이 적어 둔 맞는 첫 누름과 기대값. 써 보는 쪽에는 주지 않는다. */
export const readPrepared = () => readJson(PREPARED)
export const taskOf = at => /(?:^|\/)T(\d+)$/.exec(at)?.[1]
const deskFacts = (prepared, tasks) => [...new Set(tasks.map(at => prepared.tasks[taskOf(at)].desk))].flatMap(desk => prepared.facts[desk] ?? [])

// 여러 회차에서 같은 것을 보이고 쓴 횟수를 더한다. 누르지 않고 말하기만 한 회차는 보탤 것이 없고, 보인 단추를 적지 않은 회차가 하나라도 있으면 못 잼이다.
function usageOf(tasks) {
  const files = tasks.map(at => path.join(at, 'run', 'observations', 'metrics.json')).filter(file => fs.existsSync(file))
  const pressed = files.map(readJson).filter(read => read && read.motion.counts.click + read.motion.counts.drag)
  if (!files.length || pressed.some(read => !read.usage)) return null
  return [...Map.groupBy(pressed.flatMap(read => read.usage), use => use.id)].map(([id, uses]) => ({ id, seen: uses.reduce((n, use) => n + use.seen, 0), used: uses.reduce((n, use) => n + use.used, 0) }))
}

const runsOf = ({ name, tasks, verdict }, prepared) => tasks.map(at => {
  const { completed, reported } = verdict?.runs.find(run => run.run === at) ?? {}
  return { group: name, name: [name, path.basename(path.dirname(at)), path.basename(at)].join(' '), run: fs.existsSync(path.join(at, 'run')) ? path.join(at, 'run') : null, completed, reported, correctFirst: prepared.tasks[taskOf(at)].first }
})
const runTables = rows => [compareRuns(rows), stepTables(rows), '앱과 AI가 놓은 것의 빈자리\n' + spaceTable(rows)]

const CHANGES = { missing: '사라진 것', added: '새로 생긴 것', moved: '자리나 크기가 달라진 것', rewritten: '글이 달라진 것' }
/** 닫은 책상을 다시 켠 회차에서, 어제 놓여 있던 것이 화면에 그대로 있었는지. */
function againLine(at) {
  const file = path.join(at, 'run', 'observations', 'again.json')
  if (!fs.existsSync(file)) return []
  const found = readJson(file), odd = found && Object.entries(CHANGES).filter(([key]) => found[key].length).map(([key, say]) => `${say}: ${found[key].join(', ')}`)
  if (found?.view) {
    const { from, to } = found.view
    odd.push(`책상이 통째로 밀린 것: 가로 ${to.x - from.x}px, 세로 ${to.y - from.y}px${from.zoom === to.zoom ? '' : `, 배율 ${Math.round(from.zoom * 100)}%에서 ${Math.round(to.zoom * 100)}%로`}`)
  }
  return [`${path.basename(at)}에서 다시 켠 책상: ${!found ? '못 잼' : odd.length ? odd.join(' / ') : `어제 닫을 때 놓여 있던 ${found.cards}장이 그대로 있다`}${found?.apart?.length ? ` / 폴더를 다시 골라야 하는 파일 카드: ${found.apart.join(', ')}` : ''}`]
}

/** 판정하는 쪽이 그림을 다 본 뒤에 받는 숫자. */
export function numbersFor(tasks, seen, prepared = readPrepared()) {
  const usage = usageOf(tasks), named = (uses, key) => uses.map(use => `${use.id} ${use[key]}`).join(', ') || '없음'
  return [...runTables(runsOf({ name: '', tasks }, prepared).map(row => ({ ...row, name: row.name.trim() }))),
    usage ? `쓴 것과 쓴 횟수: ${named(usage.filter(use => use.used).sort((a, b) => b.used - a.used), 'used')}\n늘 보였지만 안 쓴 것과 보인 횟수: ${named(usage.filter(use => !use.used).sort((a, b) => b.seen - a.seen).slice(0, 15), 'seen')}` : '쓴 횟수: 못 잼',
    ...tasks.flatMap(againLine),
    ...seen.map(folder => factTable({ name: path.basename(folder), expected: deskFacts(prepared, readJson(path.join(folder, 'fresh.json')).tasks), seen: readJson(path.join(folder, 'seen.json')) }))].join('\n\n')
}

/**
 * 판정 파일. 화면마다 판정한 폴더와 옮겨 적은 폴더만 적으면, 써 본 회차와 답과 기대값은 그 폴더들에서 온다. 길은 판정 파일이 있는 곳에서부터 읽는다.
 * { "screens": [{ "name": "고치기 전", "judge": "judge-old", "seen": "seen-old" }, { "name": "고친 뒤", "judge": "judge-new", "seen": "seen-new" }] }
 * 회차만 견줄 때는 [{ "name", "run", "correctFirst", "completed", "reported" }]로 적는다.
 */
export function sheetTables(file, prepared = readPrepared()) {
  const from = at => path.resolve(path.dirname(file), at), sheet = readJson(file)
  if (Array.isArray(sheet)) {
    const rows = sheet.map(row => ({ ...row, run: row.run && from(row.run) }))
    return [versionLines(rows), ...runTables(rows)].join('\n\n')
  }
  const maybe = at => fs.existsSync(at) ? readJson(at) : null
  const screens = sheet.screens.map(({ name, judge, seen }) => {
    const { tasks } = readJson(path.join(from(judge), 'fresh.json'))
    return { name, tasks, judge: readJson(path.join(from(judge), 'judge.json')), verdict: maybe(path.join(from(judge), 'verdict.json')), seen: seen && from(seen),
      asked: [...new Set(tasks.map(at => path.dirname(at)))].map(folder => maybe(path.join(folder, 'asked.json'))).filter(Boolean), usage: usageOf(tasks) }
  })
  const flaws = screens.flatMap(({ name, verdict }) => (verdict?.flaws ?? []).map(flaw => ({ ...flaw, name }))).sort((a, b) => a.grade.localeCompare(b.grade))
  // 어느 때의 화면이었는지는 마지막 표에만 낸다. 앞의 화면인지 뒤의 화면인지는 판정하는 쪽이 받을 것이 아니다.
  const rows = screens.flatMap(screen => runsOf(screen, prepared))
  return [
    versionLines(rows), ...runTables(rows), judgeTables(screens),
    ...screens.filter(({ seen }) => seen).map(({ name, seen }) => factTable({ name, expected: deskFacts(prepared, readJson(path.join(seen, 'fresh.json')).tasks), seen: readJson(path.join(seen, 'seen.json')) })),
    ['결함', ...flaws.map(({ name, grade, what, where, times, shots = [] }) => `- ${grade} ${name}: ${plain(what)} (${[where, times, shots.join(' ')].filter(Boolean).join(', ')})`), ...(flaws.length ? [] : ['- 적힌 것 없음'])].join('\n'),
  ].join('\n\n')
}
