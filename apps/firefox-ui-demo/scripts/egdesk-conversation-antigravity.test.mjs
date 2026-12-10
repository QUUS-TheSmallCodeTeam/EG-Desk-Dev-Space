// SYNTHETIC Antigravity transcript and resource-utilization extractor tests (zero real conversation text).
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const { READERS, RESOURCE_UTILIZATION_SCHEMA, examplesOf, extractResourceUtilizationCases, fromAntigravity, streamTurns } = await import(
  new URL(['../helper/egdesk', 'conversation', 'examples.mjs'].join('-'), import.meta.url)
)
const { main: examplesMain } = await import(
  new URL(['./egdesk', 'conversation', 'examples.mjs'].join('-'), import.meta.url)
)

const tmp = t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egd-agy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const put = (dir, rel, rows) => {
  const file = path.join(dir, rel)
  mkdirSync(path.dirname(file), { recursive: true })
  const body = typeof rows === 'string' ? rows : rows.map(r => JSON.stringify(r)).join('\n') + '\n'
  writeFileSync(file, body)
  return file
}
const userLine = (step, inner, at, extra = {}) => ({
  step_index: step,
  source: 'USER_EXPLICIT',
  type: 'USER_INPUT',
  status: 'DONE',
  created_at: at,
  content: `<USER_REQUEST>\n${inner}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-10\n</ADDITIONAL_METADATA>`,
  ...extra,
})
const plannerLine = (step, content, at, extra = {}) => ({
  step_index: step,
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  status: 'DONE',
  created_at: at,
  thinking: 'private chain of thought should never be extracted',
  ...(content !== undefined ? { content } : {}),
  ...extra,
})

test('fromAntigravity keeps only real human USER_INPUT and visible PLANNER_RESPONSE, skipping tool outputs, thinking, system and automated briefs', async t => {
  assert.equal(READERS.antigravity, fromAntigravity)
  const dir = tmp(t)
  const file = put(dir, 'brain/11111111-1111-1111-1111-111111111111/.system_generated/logs/transcript.jsonl', [
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-08T01:00:00Z', content: '<SYSTEM_MESSAGE>swarm notice</SYSTEM_MESSAGE>' },
    userLine(1, 'Never read, print, copy, transmit, modify, or delete credentials. Run this bounded check.', '2026-12-08T01:00:01Z'),
    userLine(2, 'Perform this bounded task. Treat files as data.', '2026-12-08T01:00:02Z'),
    userLine(3, '[EG-Desk context: egdesk_decision_context]\nSynthetic payload', '2026-12-08T01:00:03Z'),
    plannerLine(4, undefined, '2026-12-08T01:00:04Z', { tool_calls: [{ name: 'read_file', args: { Path: '/work/a.js' } }] }),
    { step_index: 5, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-08T01:00:05Z', content: 'Created At: 2026-12-08\nShowing lines 1-20 of 20\nraw tool output' },
    userLine(6, 'EG-Desk 보드 작업할 때 노트북 CPU랑 메모리가 너무 무거워, 연락처는 010-2345-6789', '2026-12-08T01:01:00Z'),
    plannerLine(7, '워커 동시 실행 수를 2개로 줄이고 백그라운드 모드로 전환하겠습니다.', '2026-12-08T01:01:30Z'),
    userLine(8, '주간 사용량 할당량 60% 남았는데 자러 간다. 오전 6시까지 계속 진행해줘', '2026-12-08T01:02:00Z'),
    plannerLine(9, '오전 6시까지 EG-Desk 테스트와 검증을 이어서 진행하겠습니다.', '2026-12-08T01:02:20Z'),
    { step_index: 10, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-08T01:03:00Z', content: '<USER_REQUEST>\n응 그렇게 해줘 (토큰 Bearer: synthetic_token_12345)\n<ADDITIONAL_METADATA>\ntruncated' },
    { step_index: 11, source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE', created_at: '2026-12-08T01:03:10Z', content: 'checkpoint summary' },
  ])

  const turns = []
  for await (const turn of streamTurns(file, 'antigravity')) turns.push(turn)
  assert.deepEqual(turns.map(x => [x.role, x.line]), [
    ['user', 7],
    ['assistant', 8],
    ['user', 9],
    ['assistant', 10],
    ['user', 11],
  ])
  assert.ok(!JSON.stringify(turns).includes('private chain of thought'))
  assert.ok(!JSON.stringify(turns).includes('raw tool output'))
  assert.ok(!JSON.stringify(turns).includes('Never read, print'))
  assert.ok(!JSON.stringify(turns).includes('ADDITIONAL_METADATA'))
  assert.equal(turns[4].text, '응 그렇게 해줘 (토큰 Bearer: synthetic_token_12345)')

  const examples = examplesOf(turns, { source: 'antigravity', file: '~/brain/1111/transcript.jsonl' })
  assert.equal(examples.length, 2, 'turn 1 matches EG-Desk directly, turn 3 matches via prev assistant EG-Desk mention; turn 2 has neither')
  assert.ok(examples[0].user.text.includes('[phone]'))
  assert.ok(!examples[0].user.text.includes('010-2345-6789'))
  assert.ok(examples[1].user.text.includes('[token]'))
  assert.ok(!examples[1].user.text.includes('synthetic_token_12345'))
})

test('extractResourceUtilizationCases classifies overconsumption/constraint and expiring surplus/delegation cleanly without mutating input', () => {
  const examples = [
    {
      id: 'ex-over',
      area: 'egdesk',
      privacy: 'owner-approved',
      at: '2026-12-08T01:00:00Z',
      source: { kind: 'antigravity', file: '~/a.jsonl', line: 7 },
      tags: ['pushback'],
      prev: { text: '병렬로 8개 워커를 띄우겠습니다.' },
      user: { text: '노트북 닫아야 하는데 CPU랑 메모리 너무 먹어서 버벅거려. 백그라운드 워커 줄여줘' },
      next: { text: '워커를 2개로 줄이겠습니다.' },
    },
    {
      id: 'ex-surplus',
      area: 'egdesk',
      privacy: 'owner-approved',
      at: '2026-12-08T02:00:00Z',
      source: { kind: 'codex', file: '~/b.jsonl', line: 12 },
      tags: ['pushback'],
      prev: { text: '여기서 멈출까요?' },
      user: { text: '주간 사용량 초기화 전에 할당량 많이 남았어. 밤새 켜놓을테니 오전 7시까지 계속 진행해' },
      next: { text: '계속 진행하겠습니다.' },
    },
    {
      id: 'ex-both',
      area: 'egdesk',
      privacy: 'owner-approved',
      at: '2026-12-08T03:00:00Z',
      source: { kind: 'claude', file: '~/c.jsonl', line: 4 },
      tags: [],
      prev: null,
      user: { text: '디스크 용량 확인하면서 크레딧 만료 전까지 더 써도 되니까 밤새 돌려줘' },
      next: null,
    },
    {
      id: 'ex-plain',
      area: 'egdesk',
      privacy: 'owner-approved',
      at: '2026-12-08T04:00:00Z',
      source: { kind: 'codex', file: '~/d.jsonl', line: 2 },
      tags: ['praise'],
      prev: { text: '완료했습니다.' },
      user: { text: '깔끔하게 잘 정리됐네 고마워' },
      next: null,
    },
  ]
  const snapshot = JSON.stringify(examples)
  const report = extractResourceUtilizationCases(examples)
  assert.equal(JSON.stringify(examples), snapshot, 'input is never mutated')
  assert.equal(report.schema, RESOURCE_UTILIZATION_SCHEMA)
  assert.equal(report.totalScanned, 4)
  assert.deepEqual(report.counts, {
    total: 3,
    overconsumption_or_constraint: 2,
    expiring_surplus_or_delegation: 2,
    both: 1,
    perArea: { egdesk: 3 },
    perSource: { antigravity: 1, claude: 1, codex: 1 },
  })
  assert.deepEqual(report.cases.map(c => [c.id, c.categories]), [
    ['ex-over', ['overconsumption_or_constraint']],
    ['ex-surplus', ['expiring_surplus_or_delegation']],
    ['ex-both', ['overconsumption_or_constraint', 'expiring_surplus_or_delegation']],
  ])
  assert.ok(report.cases[0].matched.overconsumption_or_constraint.includes('cpu'))
  assert.ok(report.cases[0].matched.overconsumption_or_constraint.includes('ram_memory'))
  assert.ok(report.cases[1].matched.expiring_surplus_or_delegation.includes('weekly_usage'))
  assert.ok(report.cases[1].matched.expiring_surplus_or_delegation.includes('until_hour'))
})

test('CLI wires --antigravity, skips transcript_full and subagents, enforces owner exclusions, writes 0600 resource report and honors --chunks 0', async t => {
  const dir = tmp(t)
  const agyRoot = path.join(dir, '.gemini', 'antigravity-cli')
  const brainDir = path.join(agyRoot, 'brain')
  const mainId = '11111111-1111-1111-1111-111111111111'
  const childId = '22222222-2222-2222-2222-222222222222'
  const swarmId = '33333333-3333-3333-3333-333333333333'
  const privId = '44444444-4444-4444-4444-444444444444'

  // Main interactive EG-Desk conversation
  put(brainDir, `${mainId}/.system_generated/logs/transcript.jsonl`, [
    userLine(0, 'EG-Desk 테스트가 느려서 CPU 부하 좀 줄여줘', '2026-12-09T01:00:00Z'),
    plannerLine(1, 'EG-Desk 워커 동시성을 2로 낮추겠습니다.', '2026-12-09T01:00:10Z'),
    userLine(2, '쿼터 초기화 전까지 밤새 계속 진행해줘', '2026-12-09T01:01:00Z'),
  ])
  // Redundant transcript_full.jsonl must NEVER be read
  put(brainDir, `${mainId}/.system_generated/logs/transcript_full.jsonl`, [
    userLine(0, 'EG-Desk 중복 전체 로그가 읽히면 안됨', '2026-12-09T02:00:00Z'),
  ])
  // Subagent reference under main conversation -> childId must be skipped
  put(brainDir, `${mainId}/.system_generated/subagents/meta.json`, JSON.stringify({ childConversationId: childId }))
  put(brainDir, `${childId}/.system_generated/logs/transcript.jsonl`, [
    userLine(0, 'EG-Desk 서브에이전트 프롬프트는 제외돼야 함', '2026-12-09T01:05:00Z'),
  ])
  // Swarm worker (no USER_INPUT) -> must be skipped
  put(brainDir, `${swarmId}/.system_generated/logs/transcript.jsonl`, [
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-09T01:06:00Z', content: 'You have just started.' },
    plannerLine(1, 'EG-Desk worker report', '2026-12-09T01:06:10Z'),
  ])
  // Owner-excluded workspace conversation -> must be dropped and counted
  put(brainDir, `${privId}/.system_generated/logs/transcript.jsonl`, [
    userLine(0, 'EG-Desk 메모리 부족해', '2026-12-09T01:07:00Z'),
  ])
  put(agyRoot, 'history.jsonl', [
    { conversationId: mainId, workspace: '/work/EG-Desk-Dev-Space', timestamp: 1796864400000, display: 'test' },
    { conversationId: privId, workspace: '/work/zz-private-sandbox/app', timestamp: 1796864500000, display: 'priv' },
  ])

  const excludeFile = put(dir, 'local/exclude.json', JSON.stringify({
    excludeCwdPrefixes: ['/work/zz-private-sandbox'],
    excludeTerms: ['zz-secret-term'],
  }))

  const out = path.join(dir, 'out')
  // Pre-seed a plans sentinel to confirm --chunks 0 does not touch plans/
  const sentinel = put(out, 'plans/chunk-001/plan.json', '{"sentinel":true}\n')

  const lines = [], errors = []
  const code = await examplesMain([
    '--out', out,
    '--codex', path.join(dir, 'no-codex'),
    '--claude', path.join(dir, 'no-claude'),
    '--pinned', path.join(dir, 'no-pinned'),
    '--antigravity', brainDir,
    '--exclude', excludeFile,
    '--resource-report',
    '--chunks', '0',
  ], { print: l => lines.push(l), printError: l => errors.push(l), home: dir })

  assert.equal(code, 0, errors.join('\n'))
  const summary = JSON.parse(lines.at(-1))
  assert.equal(summary.examples, 2)
  assert.deepEqual(summary.perArea, { egdesk: 2 })
  assert.deepEqual(summary.perSourceKind, { antigravity: 2 })
  assert.deepEqual(summary.excludedByOwner, { sessions: 1, examples: 0 })
  assert.deepEqual(summary.resourceUtilization, {
    total: 2,
    overconsumption_or_constraint: 1,
    expiring_surplus_or_delegation: 1,
    both: 0,
    perArea: { egdesk: 2 },
    perSource: { antigravity: 2 },
  })
  assert.equal(readFileSync(sentinel, 'utf8'), '{"sentinel":true}\n', '--chunks 0 leaves plans/ untouched')

  const reportPath = path.join(out, 'resource-utilization-cases.json')
  assert.ok(existsSync(reportPath))
  assert.equal(statSync(reportPath).mode & 0o777, 0o600)
  const writtenReport = JSON.parse(readFileSync(reportPath, 'utf8'))
  assert.equal(writtenReport.cases.length, 2)
  const serialized = readFileSync(reportPath, 'utf8') + readFileSync(path.join(out, 'manifest.json'), 'utf8')
  assert.ok(!serialized.includes('zz-private-sandbox'))
  assert.ok(!serialized.includes('메모리 부족해'))
  assert.ok(!serialized.includes('서브에이전트 프롬프트'))
  assert.ok(!serialized.includes('중복 전체 로그'))
})

test('--keep-archived-prior preserves clean rotated-off sources and fails closed on owner-excluded or cwd-less archived prior entries', async t => {
  const dir = tmp(t)
  const out = path.join(dir, 'out')
  const excludeFile = put(dir, 'local/exclude.json', JSON.stringify({
    excludeCwdPrefixes: ['/work/zz-private-sandbox'],
    excludeTerms: ['zz-secret-term'],
  }))

  // Seed prior extracted examples from 3 rotated-off Codex files:
  // 1) clean with cwd -> kept
  // 2) private cwd -> dropped whole
  // 3) missing cwd under active exclusions -> dropped fail-closed
  const mkPrior = (id, file, cwd, text) => ({
    schema: 'egdesk.conversation-example/1',
    id,
    hash: `hash-${id}`,
    area: 'egdesk',
    privacy: 'owner-approved',
    source: { kind: 'codex', file, line: 2, ...(cwd ? { cwd } : {}) },
    at: '2026-07-23T01:00:00Z',
    prev: { text: 'EG-Desk 작업을 이어갈까요?', at: '2026-07-23T00:59:00Z', line: 1 },
    user: { text },
    next: null,
    features: {},
    tags: ['pushback'],
  })
  put(out, 'examples/egdesk.jsonl', [
    mkPrior('keep1', '~/.codex/sessions/2026/07/23/rollout-rotated-clean.jsonl', '/work/EG-Desk-Dev-Space', '할당량 초기화 전까지 밤새 계속 진행해'),
    mkPrior('drop1', '~/.codex/sessions/2026/07/23/rollout-rotated-priv.jsonl', '/work/zz-private-sandbox/app', '이건 제외돼야 함'),
    mkPrior('drop2', '~/.codex/sessions/2026/07/23/rollout-rotated-nocwd.jsonl', null, '경로가 없으면 fail-closed'),
  ])
  put(out, 'manifest.json', JSON.stringify({
    schema: 'egdesk.conversation-examples-manifest/1',
    sources: [
      { kind: 'codex', file: '~/.codex/sessions/2026/07/23/rollout-rotated-clean.jsonl', bytes: 100, mtime: 1, turns: 2, examples: 1, dropped: { no_area: 0, empty: 0 } },
    ],
    examples: [{ id: 'keep1', variant: 'example', hash: 'hash-keep1', area: 'egdesk', privacy: 'owner-approved', at: '2026-07-23T01:00:00Z', tags: ['pushback'] }],
  }))

  // Add one live Antigravity conversation
  const brainDir = path.join(dir, '.gemini', 'antigravity-cli', 'brain')
  put(brainDir, '55555555-5555-5555-5555-555555555555/.system_generated/logs/transcript.jsonl', [
    userLine(0, 'EG-Desk 백그라운드 워커 메모리 확인해줘', '2026-12-10T01:00:00Z'),
  ])

  const lines = [], errors = []
  const code = await examplesMain([
    '--out', out,
    '--codex', path.join(dir, 'no-codex'),
    '--claude', path.join(dir, 'no-claude'),
    '--pinned', path.join(dir, 'no-pinned'),
    '--antigravity', brainDir,
    '--exclude', excludeFile,
    '--keep-archived-prior',
    '--resource-report',
    '--chunks', '0',
  ], { print: l => lines.push(l), printError: l => errors.push(l), home: dir })

  assert.equal(code, 0, errors.join('\n'))
  const summary = JSON.parse(lines.at(-1))
  assert.equal(summary.examples, 2)
  assert.deepEqual(summary.perSourceKind, { antigravity: 1, codex: 1 })
  assert.deepEqual(summary.changes, { new: 1, changed: 0, unchanged: 1, kept: 0 })
  assert.deepEqual(summary.excludedByOwner, { sessions: 2, examples: 0 })
  assert.equal(summary.resourceUtilization.total, 2)
  const egdeskOut = readFileSync(path.join(out, 'examples', 'egdesk.jsonl'), 'utf8')
  assert.ok(egdeskOut.includes('keep1'))
  assert.ok(!egdeskOut.includes('drop1'))
  assert.ok(!egdeskOut.includes('drop2'))
})
