// 완료와 합계만 보면 묻히는 걸음 셋을 따로 낸다. 화면에 적혀 있지 않은 단축키로 간 걸음, 멈칫한 곳과 그 까닭, 글을 쓰는 중에 AI가 끼어든 뒤의 자리다.
// 왜 재는지는 docs/design/EGDESK_FIRST_USE_TRYOUT.md 5절에 있다. 못 잰 값은 null이고 표에는 "못 잼"이다.
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { compareFacts } from './egdesk-agent-uiux-metrics.mjs'

/**
 * 누르려는 키가 단축키인지, 그 단축키가 지금 화면에 적혀 있는지. 글을 치고 고치는 키와 자리를 옮기는 키는 단축키가 아니라 null이다.
 * callChrome에 넘기므로 바깥 이름을 쓰지 않는다.
 */
export function readShortcut(name) {
  const SIGN = { Cmd: '⌘', Meta: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' }
  const keys = name.split('+'), last = keys.pop(), signs = keys.map(key => SIGN[key]).filter(Boolean).sort().join('')
  const writing = document.activeElement?.matches('input, textarea, [contenteditable]')
  const moves = /^(?:Tab|Enter|Space|Left|Right|Up|Down|PageUp|PageDown|Home|End)$/.test(last)
  if (last !== 'Escape' && !signs.replace('⇧', '') && (writing || moves)) return null
  const word = { Escape: 'Esc|⎋', Backspace: '⌫', Delete: 'Delete|⌫|⌦', Enter: 'Enter|↵|⏎' }[last] ?? last.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  const written = new RegExp(`(?<![a-z0-9])([⌘⌃⌥⇧]*)\\s*(?:${word})(?![a-z0-9])`, 'gi')
  const says = text => [...(text ?? '').matchAll(written)].some(([, before]) => [...before].sort().join('') === signs)
  // 다른 것에 가렸거나 올려 둬야 나오는 설명은 적혀 있는 것이 아니다.
  const seen = el => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return !!at && (el.contains(at) || at.contains(el))
  }
  return { keys: name, shown: [...document.querySelectorAll('*')].some(el => (!el.value && says(el.placeholder) || [...el.childNodes].some(node => node.nodeType === 3 && says(node.data))) && seen(el)) }
}

/** 글을 쓰던 자리와 책상에 놓인 카드들의 자리. 글 자체는 앞뒤를 견주는 데만 쓰고 기록에는 남기지 않는다. callChrome에 넘기므로 바깥 이름을 쓰지 않는다. */
export function readPlace() {
  const field = document.activeElement?.closest('input, textarea, [contenteditable]') ?? null, { zoom, pan } = window.__egdesk.state
  const r = field?.getBoundingClientRect()
  let open = 0
  if (r) for (const i of [1, 3, 5]) for (const j of [1, 3, 5]) {
    const at = document.elementFromPoint(r.left + r.width * i / 6, r.top + r.height * j / 6)
    if (at && field.contains(at)) open++
  }
  return { field: field && (field.closest('.egd-canvas-card')?.id || field.id || field.getAttribute('aria-label') || field.localName), text: field && (field.value ?? field.textContent),
    caret: field?.selectionStart ?? null, view: { zoom, x: pan.x, y: pan.y, scroll: field?.scrollTop ?? 0 }, open,
    cards: Object.fromEntries([...document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')].map(card => [card.id, [card.offsetLeft, card.offsetTop, card.offsetWidth, card.offsetHeight]])) }
}

/** 문장을 반쯤 쳤을 때 끼어들고, 나머지를 마저 친 뒤 무엇이 남고 사라졌는지 견준다. 써 보는 쪽에는 알리지 않는다. */
export async function typeThrough(text, { by, run }, { type, place, wait = sleep }) {
  const letters = [...text], half = letters.length >> 1, rest = letters.slice(half).join('')
  await type(letters.slice(0, half).join(''))
  const was = await place()
  await run()
  // 새로 놓인 것이 다 나타날 때까지 본다. 늦게 자리를 가져가는 것도 있다.
  await wait(900)
  const now = await place()
  await type(rest)
  const end = await place()
  // 새로 놓인 카드는 세지 않는다. 있던 카드가 밀렸거나 닫혔는지만 본다.
  const facts = ({ field, text: written, caret, view, cards }) => ({ '쓰던 칸': field, '쓰던 글': written, '커서 자리': caret, '보던 자리': view,
    '놓여 있던 카드': Object.keys(was.cards).map(id => cards[id] ?? null) })
  const whole = was.text == null || was.caret == null ? null : was.text.slice(0, was.caret) + rest + was.text.slice(was.caret)
  const { same, changed } = compareFacts({ ...facts(was), '이어 친 글': whole }, { ...facts(now), '이어 친 글': end.field === was.field ? end.text : '' })
  return { kind: 'interrupt', by, kept: same, lost: changed, covered: now.open < was.open }
}

const line = cells => '| ' + cells.join(' | ') + ' |'
const table = (title, head, rows) => rows.length ? [title, line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n') : title + ': 없음'
const plain = text => String(text ?? '').replace(/\s+/gu, ' ').replaceAll('|', '/').trim()
const KIND = { click: '상자가 없는 곳', drag: '상자가 없는 곳', key: '자판', scroll: '굴리기', pan: '굴리기', zoom: '굴리기' }
const smooth = step => step.match === 'same' && !step.missed && !step.back
const facts = names => names == null ? '못 잼' : names.length ? names.map(plain).join(', ') : '없음'

/** 회차를 나란히 놓은 숫자 표 아래에 붙는 표 셋. sheet는 compareRuns와 같다. 책상을 열지 못한 회차(run이 null)는 뺀다. */
export function stepTables(sheet, read = run => fs.readFileSync(path.join(run, 'observations', 'actions.jsonl'), 'utf8')) {
  const runs = sheet.filter(({ run }) => run).map(({ name, run }) => ({ name, steps: read(run).split('\n').filter(Boolean).map(text => JSON.parse(text)) }))
  const all = runs.flatMap(({ name, steps }) => steps.map(step => ({ ...step, name })))
  const pressed = step => step.kind === 'key' && step.input !== 'webdriver-text'
  const keys = runs.flatMap(({ name, steps }) => steps.some(step => pressed(step) && step.shortcut === undefined) ? [[name, '', '못 잼', '', '', '']]
    : steps.filter(step => step.shortcut && !step.shortcut.shown).map(step => [name, step.seq, step.shortcut.keys, plain(step.expect), plain(step.stuck) || '적지 않음', step.shot]))
  // 걸음이 기대대로 됐으면 숫자에도, 화면을 아는 사람의 눈에도 걸리지 않는다. 여러 회차가 멈칫한 것부터 적는다.
  const stuck = [...Map.groupBy(all.filter(step => step.stuck), step => step.target ?? KIND[step.kind])].map(([target, steps]) => {
    const names = new Set(steps.map(step => step.name)), fine = steps.filter(smooth).length
    return { runs: names.size, fine, cells: [plain(target), names.size, [fine && `기대대로 ${fine}`, steps.length - fine && `어긋남 ${steps.length - fine}`].filter(Boolean).join(', '),
      steps.map(step => `${plain(step.stuck)} (${step.name}, ${step.shot})`).join(' / ')] }
  }).sort((a, b) => b.runs - a.runs || b.fine - a.fine)
  const cut = all.filter(step => step.kind === 'interrupt').map(step => [step.name, step.by ?? '스스로 다른 일을 하고 옴', facts(step.kept), facts(step.lost), step.returnSteps ?? '못 잼', step.covered == null ? '못 잼' : step.covered ? '예' : '아니오', step.shot])
  return [
    table('화면에 적혀 있지 않은 단축키로 간 걸음', ['회차', '걸음', '누른 키', '하려던 것', '화면에서 못 찾은 것', '누르기 전 그림'], keys),
    table('멈칫한 곳', ['누른 것', '회차 수', '걸음은', '처음 온 사람이 막힐 만한 점'], stuck.map(({ cells }) => cells)),
    table('끼어든 뒤', ['회차', '끼어든 것', '그대로인 것', '사라진 것', '돌아온 동작 수', '쓰던 칸이 가려짐', '그림'], cut),
  ].join('\n\n')
}
