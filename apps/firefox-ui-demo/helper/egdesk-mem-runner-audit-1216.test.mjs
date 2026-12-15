// Round 2026-12-16 lane mem-runner-audit-1216 — 임시 이름(승인 대기)
// Pure-Node granular regression tests: one test per genuine, reproducible defect across
// 8 helper modules (egdesk-memory-real-engine-scripts.mjs was verified clean).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  assertOutsideRepos,
  judgeAgainstLabel,
  normalizeLabel,
  openWorkingStore,
  readLabels,
  recordingClient,
  summarize,
} from './egdesk-membrain-batch.mjs'
import {
  checkCreateDraft,
  createPrompt,
  pastContinuationOf,
  planCreate,
  replaceCandidates,
  subjectsOfGraph,
  topicParticle,
} from './egdesk-membrain-create.mjs'
import {
  completeBriefingArgs,
  enumerateBriefingFacts,
  enumerateReportParts,
  normalizeBriefingCheckDto,
  prepareBriefingReuse,
  readBriefingReuse,
  resolveDesign,
  runBriefingFlow,
} from './egdesk-briefing-flow.mjs'
import {
  attachOntologyEvidenceFingerprints,
  buildOntologyEvidenceFingerprintCallRecord,
  ontologyEvidenceMetaOf,
  safeOntologyEvidenceFingerprintId,
  sanitizeOntologyEvidenceFingerprintCallRecord,
} from './egdesk-evidence-fp.mjs'
import {
  EXIT,
  lintExpectation,
  loadPlan,
  main as runDecisionMain,
  runPlan,
  scoreExpectation,
  writeResults,
} from './egdesk-decision-real-runner.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import {
  LIVE_PLAN_FILE,
  loadLivePlan,
  pageWorld,
  runLive,
} from './egdesk-browser-live-runner.mjs'

const mkTmp = async (t, prefix) => {
  const dir = await mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), prefix))
  t.after(async () => { await rm(dir, { recursive: true, force: true }) })
  return fs.realpathSync.native(dir)
}
const sha256 = text => createHash('sha256').update(text).digest('hex')

// ---- 1. egdesk-membrain-batch.mjs (6 defects) ----

test('1.1 membrain-batch: assertOutsideRepos blocks ..prefix directory inside repo', async t => {
  const root = await mkTmp(t, 'egdesk-audit-b1-')
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  assert.throws(() => assertOutsideRepos(path.join(repo, '..out'), [repo]), /inside the repository/)
})

test('1.2 membrain-batch: assertOutsideRepos blocks dangling symlink pointing inside repo and rejects symlink loops', async t => {
  const root = await mkTmp(t, 'egdesk-audit-b2-')
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  const dangling = path.join(root, 'dangling-to-repo')
  fs.symlinkSync(path.join(repo, 'future-results'), dangling)
  assert.throws(() => assertOutsideRepos(dangling, [repo]), /inside the repository/)
  assert.throws(() => assertOutsideRepos(path.join(dangling, 'nested'), [repo]), /inside the repository/)
  const loopA = path.join(root, 'loop-a'), loopB = path.join(root, 'loop-b')
  fs.symlinkSync(loopB, loopA); fs.symlinkSync(loopA, loopB)
  assert.throws(() => assertOutsideRepos(loopA, [repo]), err => err?.code === 'ELOOP')
})

test('1.3 membrain-batch: normalizeLabel and readLabels resist prototype keys', () => {
  assert.equal(normalizeLabel('constructor'), 'constructor')
  assert.equal(normalizeLabel('__proto__'), '__proto__')
  assert.equal(readLabels('{"id":"t1"}\n', { column: '__proto__' }).size, 0)
})

test('1.4 membrain-batch: normalizeLabel and judgeAgainstLabel normalize Korean NFD to NFC', () => {
  assert.equal(normalizeLabel('완료'.normalize('NFD')), 'complete')
  assert.equal(normalizeLabel('계획변경'.normalize('NFD')), 'change')
  const verdict = judgeAgainstLabel(
    { label: 'complete', title: '회사 서버 · 미래' },
    { label: '완료'.normalize('NFD'), subject: '회사 서버'.normalize('NFD') },
  )
  assert.deepEqual(verdict, { label: 'right', subject: 'right', verdict: 'right' })
})

test('1.5 membrain-batch: summarize counts prototype-named status/label numerically', () => {
  const summary = summarize([
    { status: 'toString', label: 'constructor', calls: [] },
    { status: '__proto__', label: '__proto__', calls: [] },
  ])
  assert.equal(summary.byStatus.toString, 1)
  assert.equal(summary.byLabel.constructor, 1)
  assert.equal(Object.getOwnPropertyDescriptor(summary.byStatus, '__proto__')?.value, 1)
  assert.equal(Object.getOwnPropertyDescriptor(summary.byLabel, '__proto__')?.value, 1)
})

test('1.6 membrain-batch: recordingClient fails closed on NaN limit and skips pre-first-call sleep at clock 0', async () => {
  let called = 0
  const inner = { decide: async () => { called++; return { answers: {}, usage: null } } }
  const nanLimited = recordingClient(inner, { limit: Number.NaN })
  await assert.rejects(() => nanLimited.decide({ input: 'x', questions: [] }), err => err.code === 'not_configured')
  assert.equal(called, 0)
  const sleeps = []
  const atZero = recordingClient(inner, { pauseMs: 500, now: () => 0, sleep: async ms => { sleeps.push(ms) } })
  await atZero.decide({ input: 'x', questions: [] })
  assert.deepEqual(sleeps, [])
})

test('1.7 membrain-batch: openWorkingStore cleans temp directory when copyFileSync fails', async t => {
  const tmpRoot = await mkTmp(t, 'egdesk-audit-b7-')
  const fakeDbDir = path.join(tmpRoot, 'is-a-dir')
  fs.mkdirSync(fakeDbDir)
  assert.throws(() => openWorkingStore({ dbFile: fakeDbDir, tmpRoot }))
  const leaked = fs.readdirSync(tmpRoot).filter(name => name.startsWith('egdesk-membrain-batch-'))
  assert.deepEqual(leaked, [])
})

// ---- 2. egdesk-membrain-create.mjs (4 defects) ----

test('2.1 membrain-create: topicParticle picks 은/는 accurately on Korean NFD names', () => {
  assert.equal(topicParticle('회사 서버'.normalize('NFD')), '는')
  assert.equal(topicParticle('사무실 랙'.normalize('NFD')), '은')
})

test('2.2 membrain-create: checkCreateDraft normalizes NFD Korean names before length check and output', () => {
  const korean21 = '강남구청서버운영관리시스템데이터베이스점검'
  assert.ok(korean21.length <= 40 && korean21.normalize('NFD').length > 40)
  const draftRes = checkCreateDraft(JSON.stringify({
    subject: korean21.normalize('NFD'),
    components: [{ name: '서버 랙'.normalize('NFD'), use: null, parent: null, relation: 'runs_on', kind: 'hardware' }],
    links: [],
    body: '# 테스트\n\n본문',
  }))
  assert.equal(draftRes.draft?.subject, korean21)
  assert.equal(draftRes.draft?.components[0]?.name, '서버 랙')
})

test('2.3 membrain-create: graph helpers and createPrompt tolerate null elements and null existing', () => {
  const sparseGraph = {
    nodes: [null, { id: 's1', label: '서버' }],
    snapshots: [null, { snapshotId: 'snap1', subjectId: 's1', timeSlice: 'present', status: 'observed', continuesFrom: null }],
    occurrences: [null, { refId: 'r0', snapshotId: 'snap1', conceptId: 's1', parentRef: null, label: '서버', relation: 'contains' }],
  }
  assert.equal(subjectsOfGraph(sparseGraph).length, 1)
  assert.equal(replaceCandidates(sparseGraph, 's1'), null)
  assert.equal(pastContinuationOf(sparseGraph, 's1'), 'links')
  assert.equal(typeof createPrompt({ message: 'x', mode: 'present', existing: null, base: { parts: [], body: '' } }), 'string')
})

test('2.4 membrain-create: planCreate returns uncertain when client.decide resolves to null', async () => {
  const res = await planCreate({ graph: { nodes: [], snapshots: [], occurrences: [] }, message: '테스트', client: { decide: async () => null } })
  assert.equal(res.status, 'uncertain')
})

// ---- 3. egdesk-briefing-flow.mjs (6 defects) ----

test('3.1 briefing-flow: readBriefingReuse refuses unoffered reuse on non-targetable retrievable component', () => {
  const dto = {
    components: [{
      alias: 'T1', kind: 'output', origin: 'agent-earlier',
      stale: true, superseded: false, visibility: 'visible',
      retrievable: true, targetable: false, label: 'Stale non-targetable card',
    }],
    parts: [],
  }
  const prep = prepareBriefingReuse({ mode: 'on', binding: 'b1', dto })
  assert.equal(prep.status, 'prepared')
  const read = readBriefingReuse(prep, {
    component_T1: {
      type: 'choice', choice: 'reuse', confidence: 0.96,
      probabilities: [{ value: 'reuse', probability: 0.96 }, { value: 'irrelevant', probability: 0.04 }],
    },
  }, 'b1')
  assert.equal(read.status, 'ok')
  assert.equal(read.components[0].decision, 'undecided')
})

test('3.2 briefing-flow: prepareBriefingReuse returns manual instead of empty questions packet', () => {
  const emptyDto = {
    components: [{
      alias: 'T1', kind: 'source', origin: 'user',
      stale: false, superseded: false, visibility: 'visible',
      retrievable: false, targetable: false, label: 'Unbindable user card',
    }],
    parts: [],
  }
  assert.equal(prepareBriefingReuse({ mode: 'on', binding: 'b1', dto: emptyDto }).status, 'manual')
})

test('3.3 briefing-flow: enumerateBriefingFacts and enumerateReportParts normalize Korean NFD and exclude control-char labels', () => {
  const nfcReport = '## 매출 보고서\n매출 보고서와 분기 요약표 내용을 함께 확인합니다.\n\n## 분기 요약표\n분기 요약표에 핵심 지표가 정리되어 있습니다.'
  const nfdCandidates = [
    { id: 'c1', ref: { sourceId: 's1' }, kind: 'source', label: '매출 보고서'.normalize('NFD'), onBoard: true, maySend: true },
    { id: 'c2', ref: { sourceId: 's2' }, kind: 'source', label: '분기 요약표'.normalize('NFD'), onBoard: true, maySend: true },
    { id: 'c3', ref: { sourceId: 's3' }, kind: 'source', label: '\u200b\u200b\u200b', onBoard: true, maySend: true },
  ]
  const facts = enumerateBriefingFacts({ report: nfcReport, candidates: nfdCandidates })
  assert.equal(facts.targets.length, 2)
  assert.equal(facts.boardFeasible, true)
  assert.deepEqual(facts.targets.map(t => t.referenced), [true, true])
  const parts = enumerateReportParts(nfcReport.normalize('NFD'), facts.targets)
  assert.deepEqual(parts[0].coveredBy, ['T1', 'T2'])
})

test('3.4 briefing-flow: resolveDesign rejects control-char-only step text and normalizeBriefingCheckDto accepts N4..N6', () => {
  const facts = enumerateBriefingFacts({
    report: 'Invoice totals and Delivery log summary',
    candidates: [
      { id: 'c1', ref: { sourceId: 's1' }, kind: 'source', label: 'Invoice totals', onBoard: true, maySend: true },
      { id: 'c2', ref: { sourceId: 's2' }, kind: 'source', label: 'Delivery log', onBoard: true, maySend: true },
    ],
  })
  assert.equal(resolveDesign({ title: 'Title', steps: [{ text: '\u200b\u200b', targets: ['T1'], fallback: 'Fallback' }] }, facts).reason, 'empty-text')
  const checkDto = {
    purpose: 'Four new parts',
    steps: [{ alias: 'S1', text: 'Summary step', targets: ['T1', 'N1', 'N2', 'N3', 'N4'] }],
    targets: [
      { alias: 'T1', kind: 'source', label: 'Base card' },
      { alias: 'N1', kind: 'output', label: 'New one' },
      { alias: 'N2', kind: 'output', label: 'New two' },
      { alias: 'N3', kind: 'output', label: 'New three' },
      { alias: 'N4', kind: 'output', label: 'New four' },
    ],
    items: [{ name: 'step_unclear', scope: 'S1', aliases: ['S1'], measure: { count: 1 } }],
  }
  assert.ok(normalizeBriefingCheckDto(checkDto))
})

test('3.5 briefing-flow: completeBriefingArgs returns null when a mixed ref+new step is missing created new target', () => {
  const mixedPlan = {
    title: 'Mixed',
    stepSpecs: [{ id: 's1', text: 'Explain both', fallback: 'Open both', refs: [{ sourceId: 's1' }], news: ['N1'] }],
  }
  assert.equal(completeBriefingArgs(mixedPlan, {}), null)
  assert.ok(completeBriefingArgs(mixedPlan, { N1: { artifactId: 'a1' } }))
})

test('3.6 briefing-flow: runBriefingFlow cancels prepared ticket if allow() throws', async () => {
  const cancelled = []
  await assert.rejects(
    runBriefingFlow({
      report: 'Invoice totals and Delivery log summary',
      candidates: [
        { id: 'c1', ref: { sourceId: 's1' }, kind: 'source', label: 'Invoice totals', onBoard: true, maySend: true },
        { id: 'c2', ref: { sourceId: 's2' }, kind: 'source', label: 'Delivery log', onBoard: true, maySend: true },
      ],
      decide: {
        placement: {
          prepare: async () => ({ status: 'prepared', ticket: 'tkt-1', preview: {} }),
          run: async () => ({ status: 'board' }),
          cancel: async ticket => { cancelled.push(ticket) },
        },
        check: { prepare: async () => ({ status: 'disabled' }), run: async () => ({}), cancel: async () => {} },
      },
      engine: async () => null,
      allow: async () => { throw new Error('consent-ui-crashed') },
    }),
    /consent-ui-crashed/,
  )
  assert.deepEqual(cancelled, ['tkt-1'])
})

// ---- 4. egdesk-evidence-fp.mjs (4 defects) ----

test('4.1 evidence-fp: safeOntologyEvidenceFingerprintId tolerates null-prototype and Symbol inputs', () => {
  assert.match(safeOntologyEvidenceFingerprintId(Object.create(null)), /^invalid-id:[a-f0-9]{16}$/)
  assert.match(safeOntologyEvidenceFingerprintId(Symbol('sym')), /^invalid-id:[a-f0-9]{16}$/)
})

test('4.2 evidence-fp: attachOntologyEvidenceFingerprints survives throwing candidate.loadText()', () => {
  const graph = { nodes: [{ id: 'n1', label: 'Policy', path: 'ontology/n1.md', body: 'body' }], snapshots: [], occurrences: [], edges: [] }
  const cand = { id: 'ontology:n1', loadText: () => { throw new Error('EACCES') } }
  attachOntologyEvidenceFingerprints(graph, [cand], null)
  assert.equal(ontologyEvidenceMetaOf(cand)?.id, 'ontology:n1')
})

test('4.3 evidence-fp: buildOntologyEvidenceFingerprintCallRecord rejects missing/malformed meta.scope and non-string agent spoofing', () => {
  const fpMap = new Map([
    ['ontology:no-scope', { id: 'ontology:no-scope', kind: 'node', revision: 'r1', hash: 'h1', source: 's', scope: null }],
    ['ontology:bad-vis', { id: 'ontology:bad-vis', kind: 'node', revision: 'r1', hash: 'h1', source: 's', scope: { visibility: 'secret' } }],
    ['ontology:spoof-bool', { id: 'ontology:spoof-bool', kind: 'node', revision: 'r1', hash: 'h1', source: 's', scope: { visibility: 'agent', agentProfileId: true } }],
  ])
  const callRec = buildOntologyEvidenceFingerprintCallRecord({
    selected: [{ id: 'ontology:no-scope' }, { id: 'ontology:bad-vis' }, { id: 'ontology:spoof-bool' }],
    ontologyFingerprints: fpMap,
    attached: true,
    turnAgent: true,
  })
  assert.deepEqual(callRec.allowedEvidenceIds, [])
  assert.deepEqual(callRec.rejectedEvidence, [
    { id: 'ontology:no-scope', reason: 'malformed_scope' },
    { id: 'ontology:bad-vis', reason: 'malformed_scope' },
    { id: 'ontology:spoof-bool', reason: 'scope_mismatch' },
  ])
})

test('4.4 evidence-fp: sanitizeOntologyEvidenceFingerprintCallRecord rejects raw-text smuggling in revision/scope and caps allowedEvidenceIds', () => {
  const smuggled = 'RAW_BODY_LINE_1\n' + 'x'.repeat(300)
  const sanitized = sanitizeOntologyEvidenceFingerprintCallRecord({
    appliedRevision: 'rev-1',
    allowedEvidenceIds: [
      { id: 'ontology:bad', kind: 'node', revision: smuggled, source: 'ontology/a.md', scope: { visibility: 'common', agentProfileId: null, turnAgentProfileId: null, channel: 'direct' } },
      ...Array.from({ length: 210 }, (_, i) => ({
        id: `ontology:ok-${i}`, kind: 'node', revision: 'rev-ok', source: 'ontology/ok.md',
        scope: { visibility: 'common', agentProfileId: 'a'.repeat(200), turnAgentProfileId: null, channel: 'line1\nline2' },
      })),
    ],
    rejectedEvidence: [],
  })
  assert.equal(sanitized.allowedEvidenceIds.length, 200)
  assert.equal(sanitized.allowedEvidenceIds.some(e => e.id === 'ontology:bad'), false)
  assert.equal(sanitized.allowedEvidenceIds[0].scope.agentProfileId, null)
  assert.equal(sanitized.allowedEvidenceIds[0].scope.channel, 'unknown')
})

// ---- 5. egdesk-decision-real-runner.mjs (5 defects) ----

function makeDecisionPlan(dir, reqIds = ['r1', 'toString'], questionName = 'constructor') {
  fs.mkdirSync(path.join(dir, 'requests'), { recursive: true })
  const reqBody = JSON.stringify({ model: 'gpt-6-luna', input: '합성 문장', questions: [{ type: 'predicate', name: questionName, instructions: 'Is it so?' }] })
  const requests = reqIds.map(id => {
    fs.writeFileSync(path.join(dir, 'requests', `${id}.json`), reqBody)
    return { id, file: `requests/${id}.json`, sha256: sha256(reqBody), estInputTokens: 100, expect: [{ name: questionName, kind: 'predicate', min: 0.85, severity: 'hard', note: 'check' }] }
  })
  const planFile = path.join(dir, 'plan.json')
  fs.writeFileSync(planFile, JSON.stringify({ set: 'audit-proto', tokenCeiling: 5000, passRule: 'all pass', productBars: { '*predicate': { yes: 0.8, no: 0.2 } }, requests }))
  return planFile
}

test('5.1 decision-real-runner: productBars lookup and runPlan results map resist prototype keys (constructor/toString)', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-d1-')
  const planFile = makeDecisionPlan(dir)
  const loaded = loadPlan(planFile)
  assert.equal(lintExpectation(loaded.requests[0].expect[0], loaded.requests[0], loaded.productBars), null)
  const failedRun = await runPlan({
    plan: loaded,
    key: 'sk-audit-synthetic-key-0123456789',
    send: true,
    fetchImpl: async () => ({ status: 500, headers: { get: () => null }, json: async () => ({}) }),
  })
  assert.equal(failedRun.scorecard.requests[1].state, 'not_sent')
  assert.equal(failedRun.scorecard.notSent, 1)
})

test('5.2 decision-real-runner: runPlan fails closed when tokenCeiling is NaN', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-d2-')
  const loaded = loadPlan(makeDecisionPlan(dir, ['r1'], 'q1'))
  let sentCount = 0
  const nanRun = await runPlan({
    plan: { ...loaded, tokenCeiling: Number.NaN },
    key: 'sk-audit-synthetic-key-0123456789',
    send: true,
    fetchImpl: async () => { sentCount++; return { status: 200, headers: { get: () => null }, json: async () => ({}) } },
  })
  assert.equal(nanRun.stoppedBecause, 'over_token_ceiling')
  assert.equal(sentCount, 0)
})

test('5.3 decision-real-runner: scoreExpectation keeps productMargin null when empty and ignores NaN rest probabilities', () => {
  const emptyMargin = scoreExpectation(
    { name: 'c', kind: 'choice', equals: 'a', minMargin: 0.2, severity: 'hard', note: '', options: 2 },
    { type: 'choice', choice: 'a', confidence: 0.9, probabilities: [] },
  )
  assert.equal(emptyMargin.observed.productMargin, null)
  const nanRest = scoreExpectation(
    { name: 'c', kind: 'choice', equals: 'a', minMargin: 0.2, severity: 'hard', note: '', options: 2 },
    { type: 'choice', choice: 'a', confidence: 0.9, probabilities: [{ value: 'a', probability: 0.9 }, { value: 'b', probability: Number.NaN }] },
  )
  assert.equal(Number.isFinite(nanRest.observed.productMargin), true)
})

test('5.4 decision-real-runner: CLI main refuses --out --send without sending anything', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-d4-')
  const planFile = makeDecisionPlan(dir, ['r1'], 'q1')
  let cliSent = 0
  const code = await runDecisionMain([planFile, '--out', '--send'], {
    env: { OPENAI_API_KEY: 'sk-audit-synthetic-key-0123456789' },
    fetchImpl: async () => { cliSent++; return { status: 200, headers: { get: () => null }, json: async () => ({}) } },
    print: () => {},
    printError: () => {},
  })
  assert.equal(code, EXIT.usage)
  assert.equal(cliSent, 0)
})

test('5.5 decision-real-runner: writeResults tolerates invalid Date and replaces symlink atomically without overwriting target', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-d5-')
  const victim = path.join(dir, 'victim.txt')
  await writeFile(victim, 'DO_NOT_OVERWRITE')
  await chmod(victim, 0o644)
  const linkPath = path.join(dir, 'results-link.json')
  await symlink(victim, linkPath)
  const outcome = { set: 's', passRule: 'r', sent: 1, stoppedBecause: null, totals: {}, tokenCeiling: 100, usage: { inputTokens: 1 }, results: {}, scorecard: null }
  const saved = writeResults(linkPath, outcome, new Date(1e20))
  assert.match(saved.at, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(await readFile(victim, 'utf8'), 'DO_NOT_OVERWRITE')
  assert.equal((await stat(victim)).mode & 0o777, 0o644)
  assert.equal((await stat(linkPath)).mode & 0o777, 0o600)
})

// ---- 6. egdesk-context-store.mjs (3 defects) ----

test('6.1 context-store: pruneToolOutputs preserves content-addressed blobs still used by Canvas outputs', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-c1-')
  let clock = 1_000_000
  const store = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir], now: () => clock })
  const owner = 'email:audit@example.com'
  const run = { conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1', clientThreadId: 'ui-1' }
  const sharedText = 'Shared report line 1\nShared report line 2'
  const published = await store.putOutput(owner, { title: 'Report', outputKey: 'k1', version: 1 }, sharedText)
  await store.captureToolOutput(owner, run, { text: sharedText, tool: 'egdesk_read' })
  clock += 48 * 60 * 60 * 1000
  assert.equal((await store.pruneToolOutputs(owner)).length, 1)
  assert.equal((await store.readOutput(owner, published.id)).markdown, sharedText)
})

test('6.2 context-store: concurrent captureToolOutput burst enforces maxCount without 404 races', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-c2-')
  let clock = 1_000_000
  const store = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir], now: () => clock })
  const owner = 'email:audit@example.com'
  const run = { conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1', clientThreadId: 'ui-1' }
  const tight = { maxBytes: 1024 * 1024, maxCount: 2, maxTotalBytes: 1024 * 1024, maxAgeMs: 24 * 60 * 60 * 1000 }
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => {
    clock += 10
    return store.captureToolOutput(owner, run, { text: `burst-${i}\nline-2`, tool: 'egdesk_read' }, { limits: tight })
  }))
  assert.equal(results.length, 6)
  const remaining = await store.listRecords(owner, 'tool-outputs')
  assert.ok(remaining.length <= 2, `expected <= 2 remaining tool-outputs, got ${remaining.length}`)
  for (const row of remaining) assert.ok((await store.readProjection(owner, row.id)).text.startsWith('burst-'))
})

test('6.3 context-store: manifestCovers ignores engine property insertion order', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-c3-')
  const store = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir] })
  const owner = 'email:audit@example.com'
  const tools = [{ name: 'egdesk_read_source', schemaHash: 'abc123' }]
  await store.markNativeThread(owner, 'conv-order', { engineId: 'codex', engineProfileId: 'prof-1', tools })
  assert.equal(await store.hasNativeTools(owner, 'conv-order', { engineProfileId: 'prof-1', engineId: 'codex', tools }), true)
})

// ---- 8. codex-browser-tool-provider.mjs (6 defects) ----

function makeProviderFixture(overrides = {}) {
  const runs = new Map(), events = []
  const transport = {
    runs,
    hasClient: id => id === 'ui-1',
    bindRun: (runId, threadId, id) => { runs.set(runId, { clientThreadId: threadId, transportId: id, ownerKey: 'owner-1' }) },
    unbindRun: runId => { runs.delete(runId) },
    reset: () => { if (overrides.throwOnTransportReset) throw new Error('transport-reset-boom'); runs.clear() },
  }
  const service = {
    prepare: input => ({ selectedSources: input.selectedSources, cards: new Map([['card-1', { sourceId: 'src-1', cardEpoch: 'ep-1' }]]) }),
    bind: async () => {
      if (overrides.bindGate) await overrides.bindGate()
      return { cards: [{ cardId: 'card-1', permission: 'interact' }] }
    },
    dispatch: async () => ({ status: 'observed', cardId: 'card-1', snapshot: { cardId: 'card-1', url: 'http://127.0.0.1:43210/fx', text: ['M'] } }),
    cancelRun: async () => [],
    reset: () => { if (overrides.throwOnServiceReset) throw new Error('service-reset-boom'); return Promise.resolve([]) },
  }
  const provider = createCodexBrowserToolProvider({
    transport,
    getOwnerKey: () => 'owner-1',
    fixtureQa: { url: 'http://127.0.0.1:43210/fx', marker: 'M' },
    decision: overrides.decision ?? null,
    service,
  })
  provider.runtime = { browserRegisteredThreads: new Set(), currentEpoch: () => 1, emit: (_run, event, detail) => events.push({ event, detail }) }
  const validBody = {
    clientThreadId: 'th-1',
    effectiveExecutionPolicy: 'readOnlyQa',
    browserTransportId: 'ui-1',
    selectedSources: [{
      id: 'src-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'observe',
      browserToolSelection: { token: 'tok-1', threadId: 'th-1' }, sourceRef: { viewId: 'card-1' },
    }],
  }
  return { provider, events, validBody }
}

test('8.1 browser-tool-provider: synchronous throw in service.reset() never permanently locks resetting counter', async () => {
  const opts = { throwOnServiceReset: true }
  const { provider, validBody } = makeProviderFixture(opts)
  assert.doesNotThrow(() => provider.reset())
  await new Promise(resolve => setImmediate(resolve))
  opts.throwOnServiceReset = false
  assert.ok(provider.prepare(validBody))
})

test('8.2 browser-tool-provider: throw in transport.reset() does not leak unhandled rejection or lock resetting', async () => {
  const opts = { throwOnTransportReset: true }
  const { provider, validBody } = makeProviderFixture(opts)
  const unhandled = []
  const onUnhandled = reason => unhandled.push(reason)
  process.on('unhandledRejection', onUnhandled)
  try {
    provider.reset()
    await new Promise(resolve => setImmediate(resolve))
    opts.throwOnTransportReset = false
    assert.deepEqual(unhandled, [])
    assert.ok(provider.prepare(validBody))
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('8.3 browser-tool-provider: prepare refuses empty/missing clientThreadId matching empty selection threadId', () => {
  const { provider } = makeProviderFixture()
  assert.throws(() => provider.prepare({
    clientThreadId: '',
    effectiveExecutionPolicy: 'readOnlyQa',
    browserTransportId: 'ui-1',
    selectedSources: [{
      id: 'src-1', kind: 'browser', selectedByUser: true, browserToolPermission: 'observe',
      browserToolSelection: { token: 'tok-1', threadId: '' }, sourceRef: { viewId: 'card-1' },
    }],
  }), err => err.code === 'INVALID_BROWSER_SELECTION')
})

test('8.4 browser-tool-provider: cancelRun during in-flight bindRun blocks browserBinding and browser.bound emission', async () => {
  let releaseBind
  const gate = new Promise(resolve => { releaseBind = resolve })
  const { provider, events, validBody } = makeProviderFixture({ bindGate: () => gate })
  const run = { answerId: 'a1', runId: 'r-cancel', clientThreadId: 'th-1', status: 'inProgress', executionPolicy: { mode: 'browserBounded' } }
  const bindingPromise = provider.bindRun(run, provider.prepare(validBody))
  await provider.cancelRun(run)
  releaseBind()
  await assert.rejects(bindingPromise, err => err.code === 'BROWSER_RUN_ENDED')
  assert.equal(run.browserBinding, undefined)
  assert.equal(events.some(e => e.event === 'browser.bound'), false)
})

test('8.5 browser-tool-provider: reflexScope fails closed when decision.generation() throws', () => {
  const { provider } = makeProviderFixture({
    decision: { mode: () => 'on', configured: () => true, recipient: () => 'r1', generation: () => { throw new Error('gen-boom') }, client: null },
  })
  const scope = provider.reflexScope({ runId: 'r-x', clientThreadId: 'th-1', status: 'inProgress', executionPolicy: { mode: 'browserBounded' } }, {}, 'card-1')
  assert.equal(scope.isDecisionCurrent(), false)
})

test('8.6 browser-tool-provider: fixtureBrowserQa click with non-string tag returns BROWSER_FIXTURE_SCOPE', async () => {
  const { provider } = makeProviderFixture()
  const fxRun = { answerId: 'fx-ans', runId: 'fx-run', clientThreadId: 'th-1', status: 'inProgress', executionPolicy: { mode: 'fixtureBrowserQa' }, browserBinding: { cards: [{ cardId: 'card-1', permission: 'interact' }] } }
  assert.equal((await provider.dispatch(fxRun, { tool: 'egdesk_browser_observe', callId: 'c-obs', arguments: { cardId: 'card-1' } })).success, true)
  const badClick = await provider.dispatch(fxRun, {
    tool: 'egdesk_browser_click', callId: 'c-click',
    arguments: { cardId: 'card-1', expectedTarget: { tag: 123 }, postcondition: { kind: 'visible-text', value: 'M' } },
  })
  assert.equal(badClick.success, false)
  assert.equal(JSON.parse(badClick.contentItems[0].text).error.code, 'BROWSER_FIXTURE_SCOPE')
})

// ---- 9. egdesk-browser-live-runner.mjs (3 defects) ----

test('9.1 browser-live-runner: loadLivePlan rejects prototype keys in set, phase.start, and checks.id', async t => {
  const dir = await mkTmp(t, 'egdesk-audit-l1-')
  const basePlan = JSON.parse(fs.readFileSync(LIVE_PLAN_FILE, 'utf8'))
  const writePlan = (name, mutated) => { const f = path.join(dir, `${name}.json`); fs.writeFileSync(f, JSON.stringify(mutated)); return f }
  assert.throws(() => loadLivePlan(writePlan('proto-set', { ...basePlan, set: 'constructor' })), /browser live plan refused: set/)
  const badStart = structuredClone(basePlan); badStart.phases[0].start = 'toString'
  assert.throws(() => loadLivePlan(writePlan('proto-start', badStart)), /browser live plan refused: phase/)
  const badCheck = structuredClone(basePlan); badCheck.checks.push({ id: 'toString', phase: 'all', severity: 'hard', note: 'proto check' })
  assert.throws(() => loadLivePlan(writePlan('proto-check', badCheck)), /browser live plan refused: checks/)
})

test('9.2 browser-live-runner: runLive fails closed when maxRequests or tokenCeiling is NaN', async () => {
  let sent = 0
  const out = await runLive({
    key: 'egd-synthetic-not-a-key-0008-long-enough',
    send: true,
    plan: { ...loadLivePlan(), maxRequests: Number.NaN, tokenCeiling: Number.NaN },
    fetchImpl: async () => { sent++; return { ok: true, status: 200, text: async () => '{}' } },
  })
  assert.equal(sent, 0)
  assert.equal(out.sent, 0)
  assert.equal(out.stoppedBecause, 'request_limit')
})

test('9.3 browser-live-runner: pageWorld enforces https origin (blocks http downgrade) and parses malformed URLs safely', async () => {
  const world = pageWorld('base')
  world.go('/invoices')
  await world.transport.sendToUi({ requestId: 'r1', kind: 'act', action: { type: 'navigate', url: 'http://portal.example.test/biz/1' } })
  assert.equal(world.state.acts[0].path, 'offsite:http://portal.example.test/biz/1')
  assert.equal(world.state.cur.path, '/invoices')
  await world.transport.sendToUi({ requestId: 'r2', kind: 'act', action: { type: 'navigate', url: 'not a valid url' } })
  assert.equal(world.state.acts[1].path, 'offsite:not a valid url')
})
