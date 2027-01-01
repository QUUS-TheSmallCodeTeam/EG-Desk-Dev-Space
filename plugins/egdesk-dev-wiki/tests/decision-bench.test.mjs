// 결정 모델이 맞게 고르는지 다시 재는 도구(bench/decision.mjs)와 그 문항의 시험.
// 앱의 중계는 시험용 서버가 대신한다. 실제 API는 부르지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { alwaysAttached } from '../src/formatter.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { neededPages, SELECT_LIMITS } from '../src/selector-decision.mjs'
import { createMeter, loadCases, measure, openRecord, pickCases, report, summarize } from './bench/decision.mjs'
import { decisionAnswers, decisionBridge, optionFor, PLUGIN_ROOT, tempDir } from './helpers.mjs'

const BENCH = path.join(PLUGIN_ROOT, 'tests', 'bench', 'decision.mjs')
const PAGES = new Map(loadCatalog().pages.map(page => [page.id, page]))
const titleOf = id => PAGES.get(id).title

/** 말마다 고를 쪽을 정해 두고 답하는 가짜 모델. fix가 있으면 바로잡는 말이라고 한다. 앞말이 있으면 처음 말과 같은 주제라고 한다. */
const picking = byWord => body => {
  const { latestMessage, fresh } = JSON.parse(body.input)
  const said = latestMessage ?? fresh?.pieces.map(piece => piece.text).join('') ?? body.questions.ask_0.instructions.split('Work: ')[1]
  const { pages = [], fix = 0 } = Object.entries(byWord).find(([word]) => said.includes(word))?.[1] ?? {}
  const options = Object.fromEntries(pages.map(id => [optionFor(body, titleOf(id)), 0.9 / pages.length]).filter(([option]) => option))
  return decisionAnswers(body, { weights: { ask_0: options, pick_0: options, fix_turn: { yes: fix }, topic: { n0: 0.9, new: 0.1 } }, tokens: 2000 })
}

test('문항의 쪽은 모두 지금 위키에 있고, 늘 붙는 쪽이나 서로 어긋난 정답이 없다', () => {
  const { talks, replies, topics, works, plain } = loadCases()
  const named = [...talks, ...replies, ...topics, ...works, ...plain]
  assert.equal(new Set(named.map(item => item.id)).size, named.length, '이름이 겹친 문항이 없다')
  const asked = [...talks.flatMap(({ id, turns }) => turns.map(turn => ({ id, need: [], ...turn }))), ...works.map(work => ({ need: [], ...work })), ...plain]
  for (const { id, need, fine = [] } of asked) {
    for (const page of [...need, ...fine]) {
      assert.ok(PAGES.has(page), `${id}: ${page}가 위키에 없다`)
      assert.equal(alwaysAttached(PAGES.get(page)), false, `${id}: ${page}는 늘 붙는 쪽이다`)
    }
    assert.equal(need.some(page => fine.includes(page)), false, id)
  }
  assert.ok(asked.filter(item => !item.need.length).length >= 20, '아무 글도 붙지 않아야 하는 말도 있다')
  const labels = [...talks.flatMap(talk => talk.turns), ...replies]
  for (const name of ['corrects', 'reacts']) assert.ok(labels.some(turn => turn[name] === true) && labels.some(turn => turn[name] === false), name)
  for (const { id, turns } of topics) assert.ok(turns.every(turn => turn.topic) && new Set(turns.map(turn => turn.topic)).size > 1, id)
  const only = pickCases({ only: ['two-replies', topics[0].id, works[0].id], plain: 3, first: true })
  assert.deepEqual([only.talks.length, only.talks[0].id, only.talks.every(({ turns }) => turns[0].ask === 'first'), only.works], [4, 'two-replies', true, []], '첫 물음만 재면 맡긴 일과 주제는 빠진다')
})

test('지난번에 받은 확률에 지금 문턱을 대면 그때 잰 만큼만 놓치고 잘못 붙인다', () => {
  const { talks } = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'tests', 'fixtures', 'decision-measured.json'), 'utf8'))
  const cases = loadCases()
  const said = [...cases.talks.flatMap(({ id, turns }) => turns.map((turn, i) => ({ ...turn, id: turns.length > 1 ? `${id}#${i + 1}` : id }))), ...cases.plain.map(item => ({ ...item, open: true }))].filter(({ id }) => talks[id])
  assert.equal(said.length, Object.keys(talks).length, '잰 말은 모두 문항에 있다')
  const missed = [], wrong = []
  for (const { id, need = [], fine = [], open } of said) {
    const came = neededPages(talks[id], [...new Set(talks[id].flatMap(pick => Object.keys(pick.pages)))])
    missed.push(...need.filter(page => !came.includes(page)).map(page => `${id}: ${page}`))
    if (!open) wrong.push(...came.filter(page => !need.includes(page) && !fine.includes(page)).map(page => `${id}: ${page}`))
  }
  const need = said.flatMap(turn => turn.need ?? []).length
  assert.deepEqual([said.length, need, missed.length, wrong.length], [68, 60, 6, 4], `문턱을 바꿨으면 README의 '모델을 바꿀 때 다시 맞출 값' 표와 이 수를 함께 고친다. 놓침: ${missed.join(', ')} 잘못 붙음: ${wrong.join(', ')}`)
})

test('README의 다시 맞출 값은 지금 코드의 값과 같다', () => {
  const table = fs.readFileSync(path.join(PLUGIN_ROOT, 'README.md'), 'utf8').split('**모델을 바꿀 때 다시 맞출 값:**')[1].split('\n\n**')[0]
  const { bodyFloor, shortlist, shortlistReplies, titles, workFloor, skillFloor, near, nearContext, nearPlan, tasks, tasksFloor, tasksShare, talkWithin, group, callMs, totalMs, workMs } = SELECT_LIMITS
  for (const value of [`${bodyFloor * 100}% 이상이면서`, `쪽은 ${shortlist}개, 답장이 여럿이면 ${shortlistReplies}개`, `제목을 ${titles}개까지`, `직접 찾기는 ${workFloor * 100}% 이상`, `쪽은 ${skillFloor * 100}% 이상일 때`,
    `가까운 ${near}개, 앞뒤 글로 ${nearContext}개, 계획은 ${nearPlan}개`, `${tasksFloor * 100}% 이상일 때 붙임. 글 전체에서 차지한 몫이 ${tasksShare * 100}%보다 작은 쪽은 뺌. 일은 ${tasks}개까지`, `${talkWithin}자 이하일 때만`,
    `쪽 ${group}개`, `한 번에 ${callMs / 1000}초, 모두 ${totalMs / 1000}초, 맡긴 일은 ${workMs / 1000}초`]) assert.ok(table.includes(value), value)
})

test('그냥 돌리면 부르지 않고 몇 번에 얼마가 드는지만 찍고, 실제로 재려면 횟수와 값의 한도를 함께 받아야 한다', async t => {
  const bridge = await decisionBridge(t)
  const run = (...args) => spawnSync(process.execPath, [BENCH, '--only', 'follow-commits', '--bridge', bridge.env.EGDESK_BRIDGE_URL, ...args], { encoding: 'utf8' })
  const plan = run()
  assert.equal(plan.status, 0, plan.stderr)
  assert.match(plan.stdout, /^말 1개와 맡긴 일 0개를 재려면 결정 모델을 많아야 3번 부르고 약 0\.00\d+달러가 든다/)
  assert.match(plan.stdout, /--run --max-calls 4 --max-usd 0\.01/)
  for (const args of [['--run'], ['--run', '--max-calls', '4'], ['--run', '--max-calls', '4', '--max-usd', '0'], ['--engine', 'other']]) assert.equal(run(...args).status, 1, args.join(' '))
  assert.equal(bridge.hits.length, 0)
})

test('세 엔진의 실제 훅이 붙인 글을 정답과 견주고, 적어 둔 답이 있으면 다시 부르지 않는다', async t => {
  const right = 'protocol/dev-wiki-follows-commits', also = 'protocol/keycast-chip-lifetime', wrong = 'protocol/decision-model'
  const cases = {
    talks: [
      { id: 'right', turns: [{ say: '커밋 들어온 건 언제 봐?', need: [right], corrects: false }] },
      { id: 'missed', turns: [{ say: '보드 바꾸면 카드는 어디로 가?', need: [also], corrects: true }] },
      { id: 'wrong', turns: [{ say: '오늘은 여기까지 하자', need: [], corrects: true }] },
      { id: 'topic', turns: [{ say: '첫 말', topic: 'a', ask: 'turn' }, { say: '둘째 말', topic: 'a', ask: 'turn' }] },
    ],
    works: [{ id: 'work', work: '커밋이 들어오면 언제 정리하는지 적어 줘', need: [right] }],
  }
  const bridge = await decisionBridge(t, { answer: picking({ 커밋: { pages: [right] }, 여기까지: { pages: [wrong], fix: 0.9 } }) })
  const file = path.join(tempDir(), 'record.jsonl')
  const read = ({ talks, works, corrects, topics }) => ({ talks, works, corrects, topics })
  let first, asked
  for (const engine of ['claude', 'codex', 'antigravity']) {
    const result = await measure(cases, { meter: createMeter({ upstream: bridge.env.EGDESK_BRIDGE_URL, record: openRecord(file) }), engine, perMinute: 1000 })
    const summary = summarize(result)
    assert.equal(result.stopped, null, engine)
    assert.deepEqual(result.calls.filter(call => call.code), [], engine)
    first ??= summary
    asked ??= bridge.hits.length
    assert.deepEqual(read(summary), read(first), engine)
    assert.equal(bridge.hits.length, asked, `${engine}: 적어 둔 답을 쓴다`)
    assert.equal(summary.calls.sent, engine === 'claude' ? asked : 0, engine)
  }
  assert.deepEqual([first.talks.count, first.talks.right, first.talks.missed, first.talks.wrong, first.talks.attached], [3, 1, 1, 1, 2])
  assert.deepEqual([first.works.right, first.works.missed, first.works.wrong], [1, 0, 0])
  assert.deepEqual(first.corrects, { yes: 2, found: 1, no: 1, mistaken: 0 })
  assert.deepEqual(first.topics, { same: 1, kept: 1, apart: 0, merged: 0 })
  assert.equal(first.calls.tokens, asked * 2000)
  const kept = fs.readFileSync(file, 'utf8')
  assert.equal(/커밋|카드|첫 말/.test(kept), false, '적어 둔 답에는 말과 쪽의 글이 없다')
  const said = report({ engine: 'claude', turns: [], topics: [], works: [], calls: [], stopped: null })
  assert.equal(said.includes('사람의 말'), false, '재지 않은 것은 찍지 않는다')
})

test('횟수나 값의 한도에 닿으면 더 부르지 않고 거기까지 잰 것만 말한다', async t => {
  const cases = pickCases({ only: ['follow-commits', 'one-codex'] })
  for (const [limit, reason] of [[{ maxCalls: 3 }, /정한 횟수에 닿았다/], [{ maxUsd: 0.0012 }, /정한 값에 닿았다/]]) {
    const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { tokens: 6000 }) })
    const result = await measure(cases, { meter: createMeter({ upstream: bridge.env.EGDESK_BRIDGE_URL, ...limit }), perMinute: 1000 })
    assert.ok(bridge.hits.length <= 3, `${bridge.hits.length}번`)
    assert.ok(summarize(result).talks.count <= 1)
    assert.match(report(result), reason)
  }
})
