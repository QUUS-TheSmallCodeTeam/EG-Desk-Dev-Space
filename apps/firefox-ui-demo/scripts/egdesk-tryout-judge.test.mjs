import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { compareSightings, factTable, judgeTables, sheetTables } from './egdesk-tryout-judge.mjs'

const lines = text => text.split('\n')
const rowOf = (text, start) => lines(text).find(line => line.startsWith('| ' + start))
const item = (n, what, more = {}) => ({ n, what, where: '001.png', helps: true, timely: true, near: null, ...more })

test('네 물음은 두 화면에 함께 있는 것만 세어 견주고, 한쪽에만 있는 것은 따로 적는다', () => {
  const before = { name: '고치기 전', judge: { items: [item(1, '찾는 칸'), item(2, '저장 공간 알림', { timely: '일을 시작하기 전인데 먼저 나온다' }), item(3, '빈 막대', { helps: '아무 일도 하지 않는다' })] } }
  const after = { name: '고친 뒤', judge: { items: [item(1, '찾는  칸'), item(2, '저장 공간 알림'), item(4, '보드 그림', { near: true })] }, asked: [{ 1: true, 4: '무슨 그림인지 모르겠다' }, { 1: true, 4: true }] }
  const text = judgeTables([before, after])
  assert.equal(rowOf(text, '고치기 전'), '| 고치기 전 | 2 | 0/2 | 1/2 (2) | 못 잼 | 못 잼 | 1 | 3번 빈 막대(아님) |')
  // 써 본 두 사람 가운데 하나만 몰라도 남기고, 몇 명이었는지를 적는다.
  assert.equal(rowOf(text, '고친 뒤'), '| 고친 뒤 | 2 | 0/2 | 0/2 | 못 잼 | 0/1 | 0 | 4번 보드 그림(아님) |')
  assert.deepEqual(lines(text).filter(line => line.startsWith('- ')), ['- 고치기 전, 2번 저장 공간 알림: 때와 상태에 안 맞음. 일을 시작하기 전인데 먼저 나온다',
    '- 고치기 전, 3번 빈 막대: 일을 돕지 않음. 아무 일도 하지 않는다', '- 고친 뒤, 4번 보드 그림: 왜 있는지 모름. 2명 중 1명. 무슨 그림인지 모르겠다'])
})

test('번호가 겹치거나, 물은 적 없는 번호에 답했거나, 까닭 없이 아니라고 적은 판정은 받지 않는다', () => {
  const judged = (items, asked) => () => judgeTables([{ name: '새 화면', judge: { items }, asked }])
  assert.throws(judged([]), /목록이 비어/)
  assert.throws(judged([item(1, '가'), item(1, '나')]), /서로 다른 번호/)
  assert.throws(judged([item(1, '가')], [{ 7: true }]), /목록에 없는 번호.*7/)
  assert.throws(judged([item(1, '가', { helps: false })]), /1번 가.*까닭/)
})

test('가장 큰 글자와 가장 넓은 색을 한 번도 쓰지 않았으면 덜 중요한 것이 튀는 것이고, 읽고 답한 글은 쓴 것이다', () => {
  const items = [item(1, '책상 이름'), item(2, '초록 띠'), item(3, '표')], usage = [{ id: '메모 본문', seen: 4, used: 3 }, { id: '표', seen: 4, used: 0 }]
  const weight = (judge, use = usage) => rowOf(judgeTables([{ name: '화면', judge: { items, ...judge }, usage: use }]).split('무게\n')[1], '화면 | ' + '1번').split(' | ').slice(1)
  assert.deepEqual(weight({ biggestText: 1, widestColor: 2, uses: { 3: ['읽음'] } }), ['1번 책상 이름 (안 씀)', '2번 초록 띠 (안 씀)', '메모 본문 (3번)', '덜 중요한 것이 튄다 |'])
  assert.deepEqual(weight({ biggestText: 1, widestColor: 3, uses: { 1: ['메모 본문'], 3: ['읽음', '표'] } }), ['1번 책상 이름 (3번 씀)', '3번 표 (1번 씀)', '메모 본문 (3번)', ' |'])
  // 숫자를 아직 받지 않았으면 쓴 횟수를 0으로 적지 않는다.
  assert.deepEqual(weight({ biggestText: 1 }, null), ['1번 책상 이름 (쓴 횟수 못 잼)', '못 잼', '못 잼', ' |'])
})

test('화면끼리 같아도 먼저 셈해 둔 값과 다르면 모두 틀린 것으로 찾고, 셈할 자료가 없으면 못 잼으로 남긴다', () => {
  const expected = [{ id: '보드 수', expected: 6 }, { id: '기다리는 일', expected: 1 }, { id: '보드 이름', expected: '창고 이전 견적' }, { id: '한 곳', expected: 2 }, { id: '못 본 것', expected: 3 }, { id: '모르는 값', expected: null }]
  const see = (id, ...values) => values.map((value, i) => ({ id, where: ['왼쪽 줄', '목록', '첫 화면'][i], value, shot: `00${i + 1}.png` }))
  const seen = [...see('보드 수', '6개', 6), ...see('기다리는 일', 2, '2건'), ...see('보드 이름', '창고  이전 견적'.normalize('NFD'), '창고 이전'), ...see('한 곳', 3), ...see('모르는 값', '가', '가')]
  const found = compareSightings(expected, seen)
  assert.deepEqual(found.map(({ id, result }) => [id, result]), [['기다리는 일', 'all-wrong'], ['한 곳', 'wrong'], ['보드 이름', 'differs'], ['못 본 것', 'unmeasured'], ['모르는 값', 'agree-only'], ['보드 수', 'same']])
  const text = factTable({ name: '책상 3', expected, seen })
  assert.equal(rowOf(text, '기다리는 일'), '| 기다리는 일 | 1 | 2 (왼쪽 줄, 001.png, 틀림) / 2건 (목록, 002.png, 틀림) | 모든 화면이 똑같이 틀림 |')
  // 화면끼리 다르면 어느 쪽이 틀렸는지도 보인다.
  assert.equal(rowOf(text, '보드 이름'), '| 보드 이름 | 창고 이전 견적 | 창고 이전 견적 (왼쪽 줄, 001.png) / 창고 이전 (목록, 002.png, 틀림) | 화면끼리 다름 |')
  assert.equal(rowOf(text, '못 본 것'), '| 못 본 것 | 3 | 보지 못함 | 못 잼 |')
  // 기대값이 없는 것을 한 곳에서만 보았으면 견줄 것이 없다.
  assert.equal(compareSightings([], see('이름', '가'))[0].result, 'unmeasured')
})

test('이름이 여럿인 사실은 차례가 달라도 같고, 끝이 잘린 이름은 앞이 맞으면 같은 것으로 보되 잘렸다고 적는다', () => {
  const expected = [{ id: '보드의 이름', expected: ['공방 방문', '창고 이전 견적', '새로 시작할 일'] }]
  const see = (...values) => values.map((value, i) => ({ id: '보드의 이름', where: ['왼쪽 줄', '목록'][i], value }))
  const result = (...values) => compareSightings(expected, see(...values))[0].result
  assert.equal(result(['새로 시작…', '공방 방문', '창고 이전 ...'], ['공방 방문', '창고 이전 견적', '새로 시작할 일']), 'same')
  assert.match(factTable({ name: '책상 3', expected, seen: see(['공방 방문', '창고 이전 …', '새로 시작할 일']) }), /공방 방문, 창고 이전 …, 새로 시작할 일 \(왼쪽 줄, 잘림\) \| 맞음/)
  // 하나가 빠졌거나 두 번 보였으면 다른 값이고, 점만 남은 이름은 무엇과도 같지 않다.
  assert.deepEqual([result(['공방 방문', '창고 이전 견적']), result(['공방 방문', '공방 방문', '새로 시작할 일']), result(['…', '창고 이전 견적', '새로 시작할 일'])], ['wrong', 'wrong', 'wrong'])
})

test('판정 파일에 회차만 적으면 숫자 표가 나오고, 열지 못한 책상은 못 잼, 말로만 답한 회차는 동작 없음이다', t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'judge-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const put = (at, text) => { fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true }); fs.writeFileSync(path.join(root, at), typeof text === 'string' ? text : JSON.stringify(text)) }
  const press = { seq: 1, kind: 'click', target: '대화', x: 0, y: 0, w: 32, h: 32, zoom: 1, browserZoom: 1, visible: ['대화'], candidates: ['대화'], actual: '대화가 열렸다', match: 'same' }
  put('one/T9/run/observations/actions.jsonl', JSON.stringify(press) + '\n')
  put('one/T10/run/observations/actions.jsonl', '')
  put('one/T10/run/observations/run.json', { scene: 'linked', version: { commit: 'bbbbbbb', at: '2026-12-30T04:37:07+09:00', edited: 0 } })
  put('runs.json', [{ name: '지금 1회', run: 'one/T9/run', correctFirst: ['대화'], completed: true, reported: true }])
  const TOOL = fileURLToPath(new URL('./egdesk-agent-uiux-metrics.mjs', import.meta.url))
  const command = file => { const { status, stdout } = spawnSync(process.execPath, [TOOL, path.join(root, file)], { encoding: 'utf8' }); return [status, stdout] }
  const [status, text] = command('runs.json')
  assert.equal(status, 0)
  assert.match(text, /\| 지금 1회 \| 예 \| 예 \| 맞음 \| 0 \| 0 \| 0 \| 0 \|/)
  assert.match(text, /멈칫한 곳: 없음/)
  assert.match(text, /앱과 AI가 놓은 것의 빈자리/)
  assert.match(text, /^열어 본 화면\n- 지금 1회: 못 잼\n/)
  // 회차만 적을 때도 열지 못한 회차는 못 잼으로 남는다.
  put('unopened.json', [{ name: '지금 2회', run: null }])
  assert.match(command('unopened.json')[1], /\| 지금 2회 \| 못 잼 \| 못 잼 \| 못 잼 \|/)

  const tasks = ['T9', 'T10', 'T11'].map(name => path.join(root, 'one', name))
  put('look/fresh.json', { tasks })
  put('look/judge.json', { items: [item(1, '대화 단추')], biggestText: 1 })
  put('look/verdict.json', { runs: tasks.map((run, i) => ({ run, completed: [true, true, null][i], reported: i < 2 })), flaws: [{ grade: 'P2', what: '이름이 잘린다', where: '왼쪽 줄' }, { grade: 'P0', what: '열리지 않는다', where: '책상 5' }] })
  put('sheet.json', { screens: [{ name: '고친 뒤', judge: 'look' }] })
  const rows = lines(sheetTables(path.join(root, 'sheet.json')))
  assert.deepEqual(rows.slice(0, 2), ['열어 본 화면', '- 고친 뒤: 못 잼 1번, 12/30 04:37에 고친 화면(bbbbbbb) 1번. 한 묶음에 화면이 섞였다'])
  assert.ok(rows.some(row => row.startsWith('| 고친 뒤 one T9 | 예 | 예 | 맞음 |')))
  assert.ok(rows.some(row => row.startsWith('| 고친 뒤 one T10 | 예 | 예 | 동작 없음 |')))
  assert.ok(rows.some(row => row.startsWith('| 고친 뒤 one T11 | 못 잼 | 아니오 | 못 잼 |')))
  // 급한 결함부터 적는다.
  assert.deepEqual(rows.slice(-2), ['- P0 고친 뒤: 열리지 않는다 (책상 5)', '- P2 고친 뒤: 이름이 잘린다 (왼쪽 줄)'])
  put('broken.json', '{')
  assert.equal(command('broken.json')[0], 1)
})
