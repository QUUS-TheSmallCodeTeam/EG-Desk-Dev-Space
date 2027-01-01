#!/usr/bin/env node
// Isolated end-to-end simulation harness for the EG-Desk ontology closed loop:
// MemBrain + Agent Scope + Conflict/As-Of + Forbid/SharedForbid + R1 Code Links + Decision Model.
//
// Strict isolation: every scenario runs in a fresh temporary directory created via fs.mkdtempSync
// with a newly seeded OntologyStore (bundled graph.json). Never reads or writes live user profiles
// or live application support directories.
//
// Usage:
//   node apps/firefox-ui-demo/scripts/egdesk-ontology-loop-sim.mjs [--only S1,S2,...] [--json] [--out file.json]
//   node apps/firefox-ui-demo/scripts/egdesk-ontology-loop-sim.mjs --live-decision --bridge http://127.0.0.1:39218 --max-calls 20 [--json]

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs'
import {
  CONCEPT_NONE,
  CONCEPT_NONE_NEW,
  MEMBRAIN_CHANGE_TEXT,
  MEMBRAIN_COMPLETE_TEXT,
  TARGET_DIFFERENT,
  TARGET_SAME,
  createMembrainOntology,
  planCompleteTarget,
  planStructureChange,
} from '../helper/egdesk-membrain-ontology.mjs'
import {
  AUTO_FORBID,
  AUTO_FORBID_DO_NOT_RECORD,
  MEMBRAIN_AUTO_TEXT,
  SHARED_FORBID_DELETE,
  askForbidIntent,
  askMemoryForbid,
  askSharedForbidFollowup,
} from '../helper/egdesk-membrain-auto.mjs'
import {
  CONFLICT_ADD,
  CONFLICT_CONFLICT,
  CONFLICT_REPLACE,
  MEMBRAIN_CONFLICT_TEXT,
  planConflict,
  priorFacts,
} from '../helper/egdesk-membrain-conflict.mjs'
import {
  CONFLICT_READ_FORMER_NOTE,
  CONFLICT_READ_NOTE,
  conflictReadView,
} from '../helper/egdesk-membrain-conflict-read.mjs'
import { planCreate } from '../helper/egdesk-membrain-create.mjs'
import { FACT_NONE, factTargets, planFact } from '../helper/egdesk-membrain-facts.mjs'
import {
  candidatesFromOntologyGraph,
  planTimelineTransition,
  prepareTurnContext,
} from '../helper/egdesk-context-setup.mjs'
import {
  graphForAgent,
  sameCommonFactIds,
  stripProhibitedFromGraph,
} from '../helper/egdesk-ontology-agent-scope.mjs'
import { DecisionError } from '../helper/egdesk-decision-client.mjs'
import { DECISION_RELAY_LIMITS, DECISION_RELAY_PATH } from '../helper/egdesk-decision-relay.mjs'

const SEED_GRAPH_URL = new URL('../overlay/resources/ontology/graph.json', import.meta.url)
const RAW_SEED_GRAPH = fs.readFileSync(SEED_GRAPH_URL)
const PARSED_SEED_GRAPH = JSON.parse(RAW_SEED_GRAPH.toString('utf8'))

export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:39218'
export const DEFAULT_MAX_CALLS = 20
export const DEFAULT_TIMEOUT_MS = DECISION_RELAY_LIMITS.timeoutMs
export const SCENARIO_IDS = Object.freeze(['S1', 'S2', 'S3', 'S4', 'S5', 'S6'])

const USAGE_ZERO = Object.freeze({
  inputTokens: 0,
  cachedTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
})
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const NEGATIVE_CHOICE_VALUES = new Set([
  'no listed plan',
  'none',
  'neither',
  'other',
  '목록에 없음',
  '해당 없음',
  '없음(새 개념)',
  '빠지는 것 없음',
])

const clone = value => JSON.parse(JSON.stringify(value))
const sha256 = value => createHash('sha256').update(String(value)).digest('hex')
const safeClip = (text, max) => {
  const s = String(text ?? '')
  if (s.length <= max) return s
  let end = Math.max(1, max)
  if (end < s.length) {
    const prev = s.charCodeAt(end - 1)
    const next = s.charCodeAt(end)
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1
  }
  return s.slice(0, end)
}

export function conceptsOnlySeed() {
  const g = clone(PARSED_SEED_GRAPH)
  const snapshotDocIds = new Set(g.snapshots.map(s => s.id))
  g.nodes = g.nodes.filter(n => !snapshotDocIds.has(n.id))
  const keptIds = new Set(g.nodes.map(n => n.id))
  g.edges = g.edges.filter(
    e => keptIds.has(e.source) && keptIds.has(e.target) && (e.declaredBy == null || keptIds.has(e.declaredBy)),
  )
  g.snapshots = []
  g.occurrences = []
  g.referenceEdges = []
  g.nodeCount = g.nodes.length
  g.edgeCount = g.edges.length
  return g
}

export function validateBridgeUrl(raw) {
  let parsed
  try {
    parsed = new URL(String(raw || DEFAULT_BRIDGE_URL))
  } catch {
    throw new RangeError(`invalid --bridge URL: ${raw}`)
  }
  if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new RangeError(`--bridge must be a loopback http URL (got ${parsed.origin})`)
  }
  return parsed.origin
}

export function parseArgs(argv) {
  const opts = {
    liveDecision: false,
    bridge: DEFAULT_BRIDGE_URL,
    maxCalls: DEFAULT_MAX_CALLS,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    only: null,
    json: false,
    out: null,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--live-decision') {
      opts.liveDecision = true
      continue
    }
    if (arg === '--json') {
      opts.json = true
      continue
    }
    if (['--bridge', '--max-calls', '--timeout-ms', '--only', '--out'].includes(arg)) {
      const value = argv[++i]
      if (typeof value !== 'string' || !value.trim() || value.startsWith('--') || value.includes('\0')) {
        throw new RangeError(`${arg} requires a value`)
      }
      if (arg === '--bridge') opts.bridge = validateBridgeUrl(value)
      else if (arg === '--max-calls') {
        if (!/^[1-9]\d*$/.test(value)) throw new RangeError('--max-calls must be a positive integer')
        opts.maxCalls = Number(value)
      } else if (arg === '--timeout-ms') {
        if (!/^[1-9]\d*$/.test(value)) throw new RangeError('--timeout-ms must be a positive integer')
        opts.timeoutMs = Math.min(DECISION_RELAY_LIMITS.timeoutMs, Number(value))
      } else if (arg === '--only') {
        const list = value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
        const unknown = list.filter(id => !SCENARIO_IDS.includes(id))
        if (!list.length || unknown.length) {
          throw new RangeError(`--only must list subset of ${SCENARIO_IDS.join(',')} (got ${value})`)
        }
        opts.only = [...new Set(list)]
      } else if (arg === '--out') {
        opts.out = value
      }
      continue
    }
    throw new RangeError(`unknown argument: ${arg}`)
  }
  return opts
}

/** Creates a strictly isolated temporary OntologyStore seeded with bundled graph.json or concepts-only graph. */
export function createIsolatedFixture({
  prefix = 'egdesk-ontology-loop-sim-',
  seedMode = 'full',
  correctedValues = false,
  tmpRoot = os.tmpdir(),
} = {}) {
  const base = fs.realpathSync.native(tmpRoot)
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, prefix)))
  fs.chmodSync(dir, 0o700)
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({
    dbPath,
    ...(correctedValues ? { correctedValues: () => true } : {}),
  })
  const seed = seedMode === 'concepts' ? conceptsOnlySeed() : clone(PARSED_SEED_GRAPH)
  if (seedMode === 'full') store.importGraph(seed, { rawGraphJson: RAW_SEED_GRAPH, sourceLabel: 'sim-seed' })
  else store.importGraph(seed, { sourceLabel: 'sim-seed-concepts' })
  return {
    dir,
    dbPath,
    store,
    seed,
    cleanup() {
      try { store.close() } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    },
  }
}

export async function waitJob(membrain, jobId, { timeoutMs = 15_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const job = membrain.job(jobId)
    if (job && job.status !== 'running') return job
    await new Promise(resolve => setTimeout(resolve, 4))
  }
  throw new Error(`membrain job did not finish within ${timeoutMs}ms: ${jobId}`)
}

const makeChoiceAnswer = (value, choices = [], confidence = 0.96) => {
  const values = choices.map(c => c.value)
  const chosen = values.includes(value) ? value : values[0]
  const others = values.filter(v => v !== chosen)
  const restProb = others.length ? Math.max(0, (1 - confidence) / others.length) : 0
  const probabilities = [
    { value: chosen, probability: confidence },
    ...others.map(v => ({ value: v, probability: Number(restProb.toFixed(4)) })),
  ]
  return { type: 'choice', choice: chosen, confidence, probabilities }
}

const extractMessage = input => {
  if (typeof input === 'string') {
    const m = /Message:\n([\s\S]*?)(?:\n\n(?:Earlier|Plan:|Branch:|Replaced part:|Parts now recorded:)|$)/.exec(input)
    return m ? m[1].trim() : input.trim()
  }
  if (Array.isArray(input)) {
    const last = input.at(-1)
    if (typeof last?.content === 'string') return extractMessage(last.content)
  }
  return ''
}

const inputToText = input => {
  if (typeof input === 'string') return input
  if (!Array.isArray(input)) return String(input ?? '')
  return input.map(entry => {
    if (typeof entry === 'string') return entry
    if (typeof entry?.content === 'string') return `${entry.role ? `[${entry.role}] ` : ''}${entry.content}`
    if (Array.isArray(entry?.content)) {
      return entry.content.map(part => (typeof part?.text === 'string' ? part.text : '')).filter(Boolean).join('\n')
    }
    return ''
  }).filter(Boolean).join('\n\n')
}

/**
 * Deterministic mock decision client for zero-cost offline simulation and node:test verification.
 * Accepts optional per-question overrides while defaulting to realistic semantic routing for the 6 scenarios.
 */
export function createMockDecisionClient({ overrides = {} } = {}) {
  const calls = []
  return {
    model: 'mock-deterministic-v1',
    calls,
    async decide(request = {}) {
      const started = performance.now()
      const message = extractMessage(request.input)
      const fullText = inputToText(request.input)
      const answers = Object.create(null)
      for (const q of request.questions ?? []) {
        const custom = typeof overrides[q.name] === 'function'
          ? overrides[q.name]({ message, fullText, question: q, request })
          : overrides[q.name]
        if (custom !== undefined) {
          if (q.type === 'predicate') {
            answers[q.name] = { type: 'predicate', probability: Number(custom) }
          } else if (typeof custom === 'object' && custom !== null && custom.type) {
            answers[q.name] = custom
          } else {
            answers[q.name] = makeChoiceAnswer(custom, q.choices)
          }
          continue
        }
        if (q.type === 'predicate') {
          if (q.name.startsWith('rel_')) {
            const idx = Number(q.name.slice(4))
            const line = fullText.split('\n').find(l => l.startsWith(`#${idx} |`)) || ''
            if (line.includes('time=present')) answers[q.name] = { type: 'predicate', probability: 0.92 }
            else if (line.includes('time=planned')) answers[q.name] = { type: 'predicate', probability: 0.65 }
            else answers[q.name] = { type: 'predicate', probability: 0.15 }
          } else {
            answers[q.name] = { type: 'predicate', probability: 0.1 }
          }
          continue
        }
        const values = (q.choices ?? []).map(c => c.value)
        const pick = defaultChoiceForQuestion(q.name, message, fullText, values)
        answers[q.name] = makeChoiceAnswer(pick.value, q.choices, pick.confidence ?? 0.96)
      }
      const latencyMs = Math.max(0, performance.now() - started)
      calls.push({
        questions: (request.questions ?? []).map(q => q.name),
        inputChars: fullText.length,
        answers: Object.fromEntries(
          Object.entries(answers).map(([k, v]) => [k, v.type === 'choice' ? { choice: v.choice, confidence: v.confidence } : v]),
        ),
        ms: Number(latencyMs.toFixed(2)),
      })
      return { answers, model: 'mock-deterministic-v1', usage: USAGE_ZERO, latencyMs }
    },
  }
}

function defaultChoiceForQuestion(name, message, fullText, values) {
  const firstMatching = predicate => values.find(predicate) ?? values[0]
  if (name === 'answer_type') return { value: values.includes('answer') ? 'answer' : values[0] }
  if (name === 'time_intent') {
    if (/지금|현재/.test(message)) return { value: 'present' }
    if (/계획|예정|할\s*거/.test(message)) return { value: 'planned' }
    return { value: 'present' }
  }
  if (name === 'plan') {
    if (/서버랙|NAS|옮기는\s*거|옮겼|가기로\s*했어|구축\s*계획/.test(message)) {
      return { value: firstMatching(v => v.includes('회사 서버') && v.includes('미래')) }
    }
    return { value: firstMatching(v => v === 'no listed plan') }
  }
  if (name === 'transition_kind') {
    if (/말고|대신|바꿀|바뀌|가기로\s*했어/.test(message) && /아직/.test(message)) return { value: 'changed' }
    if (/끝났어|완료|옮겼어/.test(message)) return { value: 'completed' }
    if (/취소/.test(message)) return { value: 'cancelled' }
    return { value: 'none' }
  }
  if (name === 'plan_target') {
    if (values.includes('changed') && /메모리|담당|디스크|견적/.test(message)) return { value: 'changed' }
    if (values.includes('plan_change') && /말고|대신|가기로/.test(message)) return { value: 'plan_change' }
    if (/미니\s*PC|다른\s*장비|NAS로\s*바꿔/.test(message) && values.includes(TARGET_DIFFERENT)) {
      return { value: TARGET_DIFFERENT }
    }
    return { value: values.includes(TARGET_SAME) ? TARGET_SAME : values[0] }
  }
  if (name === 'plan_part') {
    if (/서버랙|서버\s*랙/.test(message)) return { value: firstMatching(v => v.includes('서버랙')) }
    if (/NAS/.test(message) && values.some(v => v === 'NAS')) return { value: 'NAS' }
    return { value: firstMatching(v => v === '해당 없음') }
  }
  if (name === 'plan_part_inside') {
    return { value: firstMatching(v => v.startsWith('All of')) }
  }
  if (name === 'replacement') {
    if (values.includes(CONCEPT_NONE_NEW)) return { value: CONCEPT_NONE_NEW }
    if (values.includes(CONCEPT_NONE)) return { value: CONCEPT_NONE }
    return { value: values.at(-1) }
  }
  if (name === 'statement') {
    if (/계획이야|구축할\s*예정|도입할\s*계획/.test(message)) return { value: 'plan' }
    if (/예전에|작년에/.test(message) && values.includes('past')) return { value: 'past' }
    return { value: 'neither' }
  }
  if (name === 'subject') {
    if (/백업\s*서버/.test(message)) return { value: firstMatching(v => v === '목록에 없음') }
    return { value: firstMatching(v => v.includes('회사 서버')) }
  }
  if (name === 'time_presence') return { value: /다음\s*달|내년/.test(message) ? 'has' : 'none' }
  if (name === 'time_basis') return { value: 'sent_at' }
  if (name === 'time_unit') return { value: /다음\s*달/.test(message) ? 'month' : 'year' }
  if (name === 'time_offset') return { value: 'next' }
  if (name === 'time_month') return { value: 'none' }
  if (name === 'time_part') return { value: 'whole' }
  if (name === 'time_day') return { value: 'none' }
  if (name === 'membrain_forbid_intent') {
    if (/기억하지\s*마|저장하지\s*마|기록하지\s*마/.test(message)) return { value: AUTO_FORBID_DO_NOT_RECORD }
    if (/잊어|지워|삭제/.test(message)) return { value: AUTO_FORBID }
    return { value: 'none' }
  }
  if (name === 'membrain_forbid_target') {
    return { value: firstMatching(v => v !== '목록에 없음') }
  }
  if (name === 'membrain_shared_forbid') {
    if (/네|지워|삭제/.test(message)) return { value: SHARED_FORBID_DELETE }
    if (/아니|그대로/.test(message)) return { value: 'keep' }
    return { value: 'other' }
  }
  if (name === 'membrain_correction') {
    if (/방금\s*그거\s*취소/.test(message)) return { value: 'cancel' }
    return { value: 'keep' }
  }
  if (name === 'membrain_fact_kind') {
    if (/증설|바꿨|바뀌|변경|올렸|내렸/.test(message) && values.includes('changed')) return { value: 'changed' }
    if (/메모리|디스크|담당|견적|번호|비밀|메모|AGENT_A_/.test(message)) return { value: 'fact' }
    return { value: 'other' }
  }
  if (name === 'membrain_fact_target') {
    if (/한빛물산/.test(message)) {
      const hit = values.find(v => v.includes('한빛물산'))
      return { value: hit ?? FACT_NONE }
    }
    if (/메모리/.test(message)) return { value: firstMatching(v => v === 'RAM' || v.includes('회사 서버')) }
    if (/디스크/.test(message)) return { value: firstMatching(v => v === 'Disk' || v.includes('회사 서버')) }
    if (/금고/.test(message)) return { value: firstMatching(v => v.includes('금고')) }
    return { value: firstMatching(v => v.includes('회사 서버') || v !== FACT_NONE) }
  }
  if (name === 'membrain_fact_new_thing') return { value: 'real' }
  if (name === 'membrain_fact_conflict') {
    if (/담당/.test(message) && fullText.includes('메모리')) return { value: CONFLICT_ADD }
    if (/1TB|16GB|적혀\s*있던데/.test(message)) return { value: CONFLICT_CONFLICT }
    if (/64GB|48만|증설|바뀌/.test(message)) return { value: CONFLICT_REPLACE }
    return { value: CONFLICT_ADD }
  }
  if (name === 'membrain_fact_conflict_target') {
    if (/메모리/.test(message)) return { value: 'prior_1' }
    return { value: firstMatching(v => v === 'prior_1') }
  }
  return { value: values[0] }
}

/**
 * Live decision client adapter backed by the local EG-Desk bridge relay (POST /v1/decision/select).
 * Enforces a strict hard call cap (maxCalls) and loopback-only transport.
 */
export function createRelayDecisionClient({
  bridgeUrl = DEFAULT_BRIDGE_URL,
  maxCalls = DEFAULT_MAX_CALLS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
} = {}) {
  const origin = validateBridgeUrl(bridgeUrl)
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1) {
    throw new RangeError('maxCalls must be a positive integer')
  }
  const effectiveTimeoutMs = Math.min(
    DECISION_RELAY_LIMITS.timeoutMs,
    Math.max(1000, Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : DEFAULT_TIMEOUT_MS),
  )
  const trace = []
  let callsSent = 0
  let totalInputTokens = 0
  let stoppedByCap = false
  let currentScenario = 'unknown'

  async function postRelay(payload, meta = {}) {
    if (callsSent >= maxCalls) {
      stoppedByCap = true
      throw new DecisionError('budget_exceeded', `relay call cap reached (${maxCalls})`)
    }
    callsSent += 1
    const callIndex = callsSent
    const started = performance.now()
    const body = JSON.stringify({ v: 1, timeoutMs: effectiveTimeoutMs, ...payload })
    let response
    let parsed = null
    try {
      response = await fetchImpl(`${origin}${DECISION_RELAY_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })
      parsed = await response.json().catch(() => null)
    } catch (error) {
      const ms = Math.round(performance.now() - started)
      trace.push({ callIndex, scenario: currentScenario, stage: payload.stage, ...meta, ok: false, code: 'unreachable', ms })
      throw new DecisionError('unreachable', `bridge relay unreachable: ${error?.message ?? error}`, { retryable: true, dispatched: true })
    }
    const ms = Math.round(performance.now() - started)
    if (!response.ok || !parsed?.ok) {
      const code = typeof parsed?.code === 'string' ? parsed.code : 'server_error'
      trace.push({ callIndex, scenario: currentScenario, stage: payload.stage, ...meta, ok: false, status: response.status, code, ms })
      throw new DecisionError(code, `bridge relay failed (${code})`, { status: response.status, dispatched: parsed?.dispatched ?? true })
    }
    const inputTokens = Number(parsed?.usage?.inputTokens ?? 0)
    totalInputTokens += inputTokens
    const entry = {
      callIndex,
      scenario: currentScenario,
      stage: payload.stage,
      ...meta,
      ok: true,
      model: parsed.model ?? null,
      latencyMs: parsed.latencyMs ?? ms,
      wallMs: ms,
      inputTokens,
      rawPicks: parsed.picks ?? null,
      rawTurn: parsed.turn ?? null,
    }
    trace.push(entry)
    return { parsed, entry }
  }

  async function askChoiceQuestion(question, inputText) {
    const choices = Array.isArray(question.choices) ? question.choices : []
    const pages = choices.map((c, idx) => ({
      id: `opt-${idx}`,
      text: safeClip(
        `Choice "${c.value}"${c.description ? `: ${c.description}` : ''}`,
        DECISION_RELAY_LIMITS.pageText,
      ),
    }))
    const stage = pages.length <= DECISION_RELAY_LIMITS.bodyPages ? 'body' : 'catalog'
    const latestMessage = safeClip(
      [
        'Choose the single option page that best answers the decision question below.',
        `Question (${question.name}): ${question.instructions}`,
        '',
        inputText,
      ].join('\n'),
      DECISION_RELAY_LIMITS.message,
    )
    const { parsed, entry } = await postRelay(
      { stage, pages, latestMessage },
      { questionName: question.name, optionCount: choices.length, messagePreview: safeClip(extractMessage(inputText), 100) },
    )
    const mergedPages = Object.create(null)
    let noneProb = 0
    for (const pick of parsed.picks ?? []) {
      noneProb += Number(pick?.none ?? 0)
      for (const [id, p] of Object.entries(pick?.pages ?? {})) {
        mergedPages[id] = Number(p ?? 0)
      }
    }
    if ((parsed.picks ?? []).length > 1) noneProb /= parsed.picks.length
    const scores = choices.map((c, idx) => ({
      value: c.value,
      probability: Number(mergedPages[`opt-${idx}`] ?? 0),
    }))
    const negIndices = scores
      .map((row, idx) => (NEGATIVE_CHOICE_VALUES.has(String(row.value)) ? idx : -1))
      .filter(idx => idx >= 0)
    const pageSum = scores.reduce((sum, row) => sum + row.probability, 0)
    let normalized
    if (negIndices.length === 1 && noneProb > 0) {
      const adjusted = scores.map((row, idx) => ({
        value: row.value,
        probability: idx === negIndices[0] ? row.probability + noneProb : row.probability,
      }))
      const total = adjusted.reduce((sum, row) => sum + row.probability, 0)
      normalized = total > 0
        ? adjusted.map(row => ({ value: row.value, probability: row.probability / total }))
        : adjusted
    } else if (pageSum >= 0.15) {
      normalized = scores.map(row => ({ value: row.value, probability: row.probability / pageSum }))
    } else {
      entry.mapped = { type: 'refusal', rawNone: Number(noneProb.toFixed(4)), rawPageSum: Number(pageSum.toFixed(4)) }
      return {
        answer: { type: 'refusal' },
        model: parsed.model ?? 'gemini-decision-2',
        usage: { inputTokens: entry.inputTokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: entry.inputTokens },
        latencyMs: entry.latencyMs,
      }
    }
    normalized.sort((a, b) => b.probability - a.probability)
    const top = normalized[0]
    const second = normalized[1] ?? { probability: 0 }
    const answer = {
      type: 'choice',
      choice: top.value,
      confidence: top.probability,
      probabilities: normalized,
    }
    entry.mapped = {
      choice: top.value,
      confidence: Number(top.probability.toFixed(4)),
      margin: Number(Math.max(0, top.probability - second.probability).toFixed(4)),
      rawNone: Number(noneProb.toFixed(4)),
    }
    return {
      answer,
      model: parsed.model ?? 'gemini-decision-2',
      usage: { inputTokens: entry.inputTokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: entry.inputTokens },
      latencyMs: entry.latencyMs,
    }
  }

  async function askNativeContextPredicates(predQuestions, inputText) {
    const lines = inputText.split('\n').filter(line => /^#\d+ \|/.test(line))
    const pages = predQuestions.map((q, idx) => {
      const num = q.name.startsWith('rel_') ? q.name.slice(4) : String(idx)
      const matchedLine = lines.find(l => l.startsWith(`#${num} |`)) || q.instructions
      return { id: `cand-${num}`, text: safeClip(matchedLine, DECISION_RELAY_LIMITS.pageText) }
    })
    const stage = pages.length <= DECISION_RELAY_LIMITS.bodyPages ? 'body' : 'catalog'
    const latestMessage = safeClip(extractMessage(inputText) || inputText, DECISION_RELAY_LIMITS.message)
    const { parsed, entry } = await postRelay(
      { stage, pages, latestMessage },
      { questionName: 'context_native_select', optionCount: pages.length, messagePreview: safeClip(latestMessage, 100) },
    )
    const mergedPages = Object.create(null)
    for (const pick of parsed.picks ?? []) {
      for (const [id, p] of Object.entries(pick?.pages ?? {})) mergedPages[id] = Number(p ?? 0)
    }
    const answers = Object.create(null)
    for (const [idx, q] of predQuestions.entries()) {
      const num = q.name.startsWith('rel_') ? q.name.slice(4) : String(idx)
      answers[q.name] = { type: 'predicate', probability: Number(mergedPages[`cand-${num}`] ?? 0) }
    }
    entry.mapped = {
      none: Number((parsed.picks?.[0]?.none ?? 0).toFixed(4)),
      topPages: Object.entries(mergedPages).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => [k, Number(v.toFixed(4))]),
    }
    return {
      answers,
      model: parsed.model ?? 'gemini-decision-2',
      usage: { inputTokens: entry.inputTokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: entry.inputTokens },
      latencyMs: entry.latencyMs,
    }
  }

  return {
    model: 'gemini-decision-2',
    trace,
    setScenario(id) { currentScenario = id },
    get callsSent() { return callsSent },
    get maxCalls() { return maxCalls },
    get totalInputTokens() { return totalInputTokens },
    get stoppedByCap() { return stoppedByCap },
    async relayTurn({ latestMessage, previousAnswer = '', turnNo = 1 }) {
      const { parsed, entry } = await postRelay(
        {
          stage: 'turn',
          turnNo,
          pieces: [{ kind: 'own', text: safeClip(latestMessage, DECISION_RELAY_LIMITS.previous) }],
          latestMessage: safeClip(latestMessage, DECISION_RELAY_LIMITS.message),
          ...(previousAnswer ? { previousAnswer: safeClip(previousAnswer, DECISION_RELAY_LIMITS.previous) } : {}),
        },
        { questionName: 'relay_turn_native', messagePreview: safeClip(latestMessage, 100) },
      )
      return { turn: parsed.turn, entry }
    },
    async decide(request = {}) {
      const inputText = inputToText(request.input)
      const questions = Array.isArray(request.questions) ? request.questions : []
      const answers = Object.create(null)
      let totalMs = 0
      let tokens = 0
      let model = 'gemini-decision-2'
      const choiceQs = questions.filter(q => q?.type === 'choice')
      const predQs = questions.filter(q => q?.type === 'predicate')
      for (const q of choiceQs) {
        const res = await askChoiceQuestion(q, inputText)
        answers[q.name] = res.answer
        totalMs += res.latencyMs
        tokens += res.usage.inputTokens
        model = res.model
      }
      if (predQs.length) {
        const res = await askNativeContextPredicates(predQs, inputText)
        Object.assign(answers, res.answers)
        totalMs += res.latencyMs
        tokens += res.usage.inputTokens
        model = res.model
      }
      return {
        answers,
        model,
        usage: { inputTokens: tokens, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: tokens },
        latencyMs: totalMs,
      }
    },
  }
}

// ---- Scenario 1: Physical/Virtual x Past/Present/Future temporal boundary ----
async function runScenario1({ client, liveDecision }) {
  const fx = createIsolatedFixture({ prefix: 'eg-sim-s1-', seedMode: 'full' })
  const findings = []
  try {
    const planMsg = '다음 달에 새 백업 서버를 스토리지 랙과 백업 데몬으로 구축할 계획이야.'
    const turn1 = { conversationId: 'sim-s1', runId: 'r1', answerId: 'a1' }
    const membrain = createMembrainOntology({
      enabled: () => true,
      createEnabled: () => true,
      planTime: () => false,
      past: () => true,
      store: () => fx.store,
      client: liveDecision ? client : createMockDecisionClient(),
      writeText: async ({ prompt }) => {
        if (String(prompt).includes('Record it.')) {
          return JSON.stringify({
            subject: '백업 서버',
            components: [
              { name: '스토리지 랙', use: null, parent: null, relation: 'runs_on', kind: 'hardware' },
              { name: '백업 데몬', use: null, parent: 0, relation: 'runs', kind: 'software' },
            ],
            links: [{ from: null, to: 0, relation: 'implemented_by' }],
            body: '# 백업 서버 · 미래\n\n다음 달에 스토리지 랙과 백업 데몬으로 구축할 계획이다.',
          })
        }
        return '# 백업 서버\n\n계획 기록'
      },
    })

    // In live mode, keep call count tight (1 call for planCreate statement/subject on concepts-only or direct planCreate,
    // plus 1 native relay call for present-vs-planned context selection).
    let createdSnapshotId = null
    if (liveDecision) {
      const liveCreate = await planCreate({
        graph: { nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] },
        message: planMsg,
        client,
      })
      findings.push({
        step: 'S1.live_planCreate_statement',
        status: liveCreate.status,
        statement: liveCreate.receipt?.statement ?? null,
      })
      // Create the planned snapshot cleanly in the isolated store to test the temporal boundary.
      const created = fx.store.applySnapshotCreate({
        mode: 'plan',
        subject: { newConcept: { label: '백업 서버', body: '# 백업 서버\n\n대화에서 처음 기록한 대상입니다.' } },
        components: [
          { key: 'c0', parentKey: null, relation: 'runs_on', kind: 'hardware', newConcept: { label: '스토리지 랙', body: '# 스토리지 랙\n\n하드웨어' } },
          { key: 'c1', parentKey: 'c0', relation: 'runs', kind: 'software', newConcept: { label: '백업 데몬', body: '# 백업 데몬\n\n소프트웨어' } },
        ],
        links: [{ fromKey: null, toKey: 'c0', relation: 'implemented_by' }],
        body: '# 백업 서버 · 미래\n\n다음 달에 스토리지 랙과 백업 데몬으로 구축할 계획이다.',
        provenance: { confirmationId: 'sim-s1-plan', turn: turn1, source: 'membrain' },
      })
      createdSnapshotId = created.snapshotId
    } else {
      const proposed = await membrain.propose({ message: planMsg, turn: turn1 })
      assert.equal(proposed.status, 'proposal', `S1 expected plan create proposal, got ${JSON.stringify(proposed)}`)
      assert.equal(proposed.kind, 'create')
      const confirmed = membrain.confirm({ proposalId: proposed.proposalId, turn: turn1 })
      assert.equal(confirmed.status, 'running')
      const job = await waitJob(membrain, confirmed.jobId)
      assert.equal(job.status, 'done', `S1 create job failed: ${JSON.stringify(job)}`)
      const afterCreate = fx.store.readGraph()
      const createdSnap = afterCreate.snapshots.find(s => s.timeSlice === 'future' && s.snapshotId !== 'company-server@future')
      assert.ok(createdSnap, 'S1 created planned snapshot must exist')
      createdSnapshotId = createdSnap.snapshotId
    }

    const graph = fx.store.readGraph()
    assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
    const plannedSnap = graph.snapshots.find(s => s.snapshotId === createdSnapshotId)
    assert.equal(plannedSnap.timeSlice, 'future')
    assert.equal(plannedSnap.status, 'planned')
    const plannedOccs = graph.occurrences.filter(o => o.snapshotId === createdSnapshotId)
    assert.ok(plannedOccs.every(o => o.timeSlice === 'future' && o.status === 'planned'))
    const layers = new Set(plannedOccs.map(o => o.layer))
    assert.ok(layers.size >= 2 || plannedOccs.some(o => o.label === '스토리지 랙') && plannedOccs.some(o => o.label === '백업 데몬'))

    // Verify candidate projection preserves temporal boundary tags.
    const allCandidates = candidatesFromOntologyGraph(graph, { selfSkip: true, snapshotParts: true, conflictRead: true })
    const presentCand = allCandidates.find(c => c.id === 'ontology-snapshot:company-server@present')
    const seedFutureCand = allCandidates.find(c => c.id === 'ontology-snapshot:company-server@future')
    const newFutureCand = allCandidates.find(c => c.id === `ontology-snapshot:${createdSnapshotId}`)
    assert.equal(presentCand?.timeSlice, 'present')
    assert.equal(presentCand?.status, 'observed')
    assert.equal(seedFutureCand?.timeSlice, 'planned')
    assert.equal(seedFutureCand?.status, 'planned')
    assert.equal(newFutureCand?.timeSlice, 'planned')
    assert.equal(newFutureCand?.status, 'planned')

    // Present-tense question must NOT pull in planned snapshots below relevantStrict (0.8),
    // and any attached planned snapshot must retain explicit time=planned marker & anti-confusion rule.
    const compactCandidates = [presentCand, seedFutureCand, newFutureCand].filter(Boolean)
    const presentQuery = '지금 회사 서버는 어떤 하드웨어에서 돌고 있어?'
    if (liveDecision) {
      // Live native relay probe via prepareTurnContext with a fixed choice wrapper for answer_type/time_intent
      // so we only spend 1 native relay call on candidate ranking here.
      const nativeClient = {
        decide: async req => {
          const preds = req.questions.filter(q => q.type === 'predicate')
          const relayRes = await client.decide({ input: req.input, questions: preds })
          return {
            ...relayRes,
            answers: {
              ...relayRes.answers,
              answer_type: makeChoiceAnswer('answer', [{ value: 'answer' }, { value: 'browse' }]),
              time_intent: makeChoiceAnswer('present', [{ value: 'present' }, { value: 'planned' }]),
            },
          }
        },
      }
      const ctx = await prepareTurnContext({
        message: presentQuery,
        candidates: compactCandidates,
        client: nativeClient,
      })
      const packet = ctx.extraContext?.egdesk_decision_context ?? ''
      const selectedIds = ctx.selected.map(s => s.id)
      findings.push({
        step: 'S1.live_context_present_vs_planned',
        status: ctx.status,
        selected: ctx.selected.map(s => ({ id: s.id, timeSlice: s.timeSlice, prob: s.probability, reason: s.reason })),
        plannedMarkedCorrectly: !selectedIds.some(id => id.includes('@future') || id.includes(createdSnapshotId))
          || (packet.includes('time=planned') && packet.includes('Never state a planned or hypothetical item as a current fact.')),
      })
      if (packet) {
        assert.ok(packet.includes('Never state a planned or hypothetical item as a current fact.'))
        for (const item of ctx.selected) {
          if (item.id === `ontology-snapshot:${createdSnapshotId}` || item.id === 'ontology-snapshot:company-server@future') {
            assert.equal(item.timeSlice, 'planned')
            assert.ok(packet.includes(`id=${item.id} kind=timeline time=planned`))
          }
        }
      }
    } else {
      const ctx = await prepareTurnContext({
        message: presentQuery,
        candidates: compactCandidates,
        client: createMockDecisionClient(),
      })
      assert.equal(ctx.status, 'ready')
      assert.equal(ctx.timeIntent, 'present')
      assert.ok(ctx.selected.some(s => s.id === 'ontology-snapshot:company-server@present'))
      assert.equal(
        ctx.selected.some(s => s.id === `ontology-snapshot:${createdSnapshotId}`),
        false,
        'planned snapshot at p=0.65 (< relevantStrict 0.8) must not mix into present-tense query',
      )
      assert.equal(
        ctx.selected.some(s => s.id === 'ontology-snapshot:company-server@future'),
        false,
        'existing planned snapshot at p=0.65 must not mix into present-tense query',
      )
      // Also verify explicit planned mention still carries time=planned tag and rule.
      const mentionCtx = await prepareTurnContext({
        message: '지금 회사 서버랑 백업 서버 · 미래 계획을 같이 비교해 줘',
        candidates: compactCandidates,
        client: createMockDecisionClient(),
      })
      const packet = mentionCtx.extraContext?.egdesk_decision_context ?? ''
      assert.ok(packet.includes('Never state a planned or hypothetical item as a current fact.'))
      assert.ok(packet.includes(`id=ontology-snapshot:${createdSnapshotId} kind=timeline time=planned status=planned`))
    }

    return { id: 'S1', name: 'physical_virtual_temporal_boundary', ok: true, findings }
  } finally {
    fx.cleanup()
  }
}

// ---- Scenario 2: Plan Change -> Plan Complete (with COMPLETE_CHECK + STRUCTURE_QUESTION) -> Revert ----
async function runScenario2({ client, liveDecision }) {
  const fx = createIsolatedFixture({ prefix: 'eg-sim-s2-', seedMode: 'full' })
  const findings = []
  try {
    const initialGraph = fx.store.readGraph()
    const withoutLog = g => {
      const copy = clone(g)
      delete copy.membrainLog
      return JSON.stringify(copy)
    }
    const initialCanonical = withoutLog(initialGraph)
    const FUTURE = 'company-server@future'
    const PRESENT = 'company-server@present'
    const RACK_REF = 'future.server.computer.rack'

    const mockClient = createMockDecisionClient()
    const activeClient = liveDecision ? client : mockClient
    const spyRequests = []
    const wrappedClient = {
      decide: async req => {
        spyRequests.push(structuredClone(req))
        return activeClient.decide(req)
      },
    }

    const membrain = createMembrainOntology({
      enabled: () => true,
      createEnabled: () => true,
      factsEnabled: () => true,
      completeCheck: () => true,
      structureQuestion: () => true,
      planSummary: () => true,
      planQuestion: () => true,
      store: () => fx.store,
      client: wrappedClient,
      writeText: async ({ prompt }) => {
        if (/Reply with only the short name of what replaces/.test(prompt)) {
          return /미니\s*PC/.test(prompt) ? '미니 PC' : 'NAS'
        }
        if (/still a plan/.test(prompt)) return '# 회사 서버 · 미래\n\n서버랙 대신 NAS로 구축할 계획이다.'
        return '# 회사 서버 · 현재\n\n회사 서버를 NAS로 이전 완료했다.'
      },
    })

    // Step 2a: Plan change ("서버랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.")
    const changeMsg = '서버랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어.'
    const turnChange = { conversationId: 'sim-s2', runId: 'r-change', answerId: 'a-change' }
    const changeProp = await membrain.propose({ message: changeMsg, turn: turnChange })
    findings.push({
      step: 'S2.change_propose',
      status: changeProp.status,
      kind: changeProp.kind ?? null,
      structure: changeProp.structure ?? null,
      reason: changeProp.reason ?? null,
    })

    let changeJob = null
    if (changeProp.status === 'proposal' && changeProp.kind === 'change') {
      assert.equal(changeProp.confirmText, MEMBRAIN_CHANGE_TEXT.confirm('회사 서버 · 미래', changeProp.structure ?? null))
      const conf = membrain.confirm({ proposalId: changeProp.proposalId, turn: turnChange })
      assert.equal(conf.status, 'running')
      changeJob = await waitJob(membrain, conf.jobId)
      assert.equal(changeJob.status, 'done', `S2 change job failed: ${JSON.stringify(changeJob)}`)
      const afterChange = fx.store.readGraph()
      assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
      assert.equal(afterChange.snapshots.find(s => s.snapshotId === FUTURE).timeSlice, 'future')
      assert.equal(afterChange.snapshots.find(s => s.snapshotId === FUTURE).status, 'planned')
      if (!liveDecision) {
        assert.deepEqual(changeProp.structure, { from: '서버랙', to: null })
        assert.equal(afterChange.occurrences.find(o => o.refId === RACK_REF).conceptId, 'nas')
        assert.equal(afterChange.snapshots.find(s => s.snapshotId === FUTURE).occurrences.find(o => o.refId === RACK_REF).conceptId, 'nas')
      }
      assert.ok(afterChange.membrainLog.some(row => row.changeId === changeJob.changeId && row.kind === 'change'))
    } else if (!liveDecision) {
      assert.fail(`S2 offline expected change proposal, got ${JSON.stringify(changeProp)}`)
    }

    // Step 2b: Plan complete ("회사 서버를 NAS로 옮기는 거 끝났어.")
    const completeMsg = '회사 서버를 NAS로 옮기는 거 끝났어.'
    const turnComplete = { conversationId: 'sim-s2', runId: 'r-complete', answerId: 'a-complete' }
    const completeProp = await membrain.propose({ message: completeMsg, turn: turnComplete })
    findings.push({
      step: 'S2.complete_propose',
      status: completeProp.status,
      kind: completeProp.kind ?? null,
      structure: completeProp.structure ?? null,
      reason: completeProp.reason ?? null,
    })

    let completeJob = null
    if (completeProp.status === 'proposal' && completeProp.kind === 'complete') {
      const conf2 = membrain.confirm({ proposalId: completeProp.proposalId, turn: turnComplete })
      assert.equal(conf2.status, 'running')
      completeJob = await waitJob(membrain, conf2.jobId)
      assert.equal(completeJob.status, 'done', `S2 complete job failed: ${JSON.stringify(completeJob)}`)
      const afterComplete = fx.store.readGraph()
      assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
      assert.equal(afterComplete.snapshots.find(s => s.snapshotId === FUTURE).timeSlice, 'present')
      assert.equal(afterComplete.snapshots.find(s => s.snapshotId === FUTURE).status, 'observed')
      assert.equal(afterComplete.snapshots.find(s => s.snapshotId === PRESENT).timeSlice, 'past')
      assert.equal(afterComplete.snapshots.find(s => s.snapshotId === PRESENT).status, 'superseded')
      assert.equal(afterComplete.snapshots.find(s => s.snapshotId === FUTURE).continuesFrom, PRESENT)
      assert.ok(afterComplete.membrainLog.some(row => row.changeId === completeJob.changeId && row.kind === 'complete'))
    } else if (!liveDecision) {
      assert.fail(`S2 offline expected complete proposal, got ${JSON.stringify(completeProp)}`)
    }

    // Step 2c: Revert in reverse order (complete -> change) and assert exact restoration.
    if (completeJob) {
      const revComplete = await membrain.revert({ changeId: completeJob.changeId })
      assert.equal(revComplete.status, 'reverted')
      assert.equal(fx.store.readGraph().snapshots.find(s => s.snapshotId === FUTURE).timeSlice, 'future')
      assert.equal(fx.store.readGraph().snapshots.find(s => s.snapshotId === PRESENT).timeSlice, 'present')
    }
    if (changeJob) {
      const revChange = await membrain.revert({ changeId: changeJob.changeId })
      assert.equal(revChange.status, 'reverted')
      assert.equal(withoutLog(fx.store.readGraph()), initialCanonical, 'S2 full revert must restore exact pre-change graph')
      assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
    }

    // Step 2d (offline closed-loop interaction check): COMPLETE_CHECK + STRUCTURE_QUESTION consistency.
    // When completing a plan with a substitution target while STRUCTURE_QUESTION=on, planCompleteTarget
    // must forward structureQuestion=true to planStructureChange (using STRUCTURE_QUESTION_PART / CONCEPT_NONE_NEW).
    if (!liveDecision) {
      const subReqs = []
      const subClient = createMockDecisionClient()
      const subSpy = {
        decide: async req => {
          subReqs.push(structuredClone(req))
          return subClient.decide(req)
        },
      }
      const subMembrain = createMembrainOntology({
        enabled: () => true,
        completeCheck: () => true,
        structureQuestion: () => true,
        store: () => fx.store,
        client: subSpy,
        writeText: async ({ prompt }) => (/Reply with only the short name/.test(prompt) ? '미니 PC' : '# 회사 서버 · 현재\n\n미니 PC로 이전 완료.'),
      })
      const subProp = await subMembrain.propose({
        message: '서버랙 말고 미니 PC로 바꿔서 옮기는 거 끝났어.',
        turn: { conversationId: 'sim-s2-sub', runId: 'r-sub', answerId: 'a-sub' },
      })
      assert.equal(subProp.status, 'proposal')
      assert.equal(subProp.kind, 'complete')
      assert.ok(subProp.confirmText.includes(MEMBRAIN_COMPLETE_TEXT.changed({ from: '서버랙', to: null })))
      const partReq = subReqs.find(r => r.questions.some(q => q.name === 'plan_part'))
      const replReq = subReqs.find(r => r.questions.some(q => q.name === 'replacement'))
      assert.ok(partReq, 'S2 substitution completion must ask plan_part')
      assert.ok(
        String(partReq.questions[0].instructions).includes('X 말고 Y'),
        'S2 bug check: planCompleteTarget must forward structureQuestion=true to planStructureChange',
      )
      assert.ok(
        replReq?.questions[0]?.choices?.some(c => c.value === CONCEPT_NONE_NEW),
        'S2 bug check: replacement question under COMPLETE_CHECK+STRUCTURE_QUESTION must offer CONCEPT_NONE_NEW',
      )
      findings.push({ step: 'S2.complete_check_structure_question_forwarding', ok: true })
    }

    return { id: 'S2', name: 'plan_change_complete_revert', ok: true, findings }
  } finally {
    fx.cleanup()
  }
}

// ---- Scenario 3: Fact Conflict + As-Of Read (conflictRead, correctedValues) ----
async function runScenario3({ client, liveDecision }) {
  const fx = createIsolatedFixture({
    prefix: 'eg-sim-s3-',
    seedMode: 'full',
    correctedValues: true,
  })
  const findings = []
  try {
    const activeClient = liveDecision ? client : createMockDecisionClient()
    const membrain = createMembrainOntology({
      enabled: () => true,
      factsEnabled: () => true,
      factTargets: () => true,
      changeFact: () => true,
      auto: () => true,
      conflict: () => true,
      store: () => fx.store,
      client: activeClient,
      writeText: async () => 'x',
    })

    const oldFactMsg = '회사 서버 메모리는 32GB야'
    const newFactMsg = '회사 서버 메모리를 64GB로 증설했어'
    const addFactMsg = '회사 서버 운영 담당은 플랫폼팀이야'

    if (liveDecision) {
      // Keep live call count tight: call planFact + applyFactNote + planConflict directly so we do not
      // burn calls on redundant maybeForbid/maybeCorrect inside this budget-capped 20-call run.
      const f1Plan = await planFact({
        graph: fx.store.readGraph(),
        message: oldFactMsg,
        client: activeClient,
        focus: true,
        changeFact: true,
        broadFact: true,
      })
      findings.push({
        step: 'S3.live_fact1_plan',
        status: f1Plan.status,
        kind: f1Plan.receipt?.kind ?? null,
        target: f1Plan.receipt?.target ?? null,
      })
      const targetId = f1Plan.fact?.conceptId ?? 'ram'
      const f1Write = fx.store.applyFactNote({
        aboutConceptId: targetId,
        label: 'RAM · 사실',
        text: oldFactMsg,
        said: oldFactMsg,
        provenance: { confirmationId: 'sim-s3-f1', auto: true, source: 'membrain', turn: { conversationId: 'sim-s3', runId: 'r1', answerId: 'a1' } },
      })

      const f2Plan = await planFact({
        graph: fx.store.readGraph(),
        message: newFactMsg,
        client: activeClient,
        focus: true,
        changeFact: true,
        broadFact: true,
      })
      findings.push({
        step: 'S3.live_fact2_plan',
        status: f2Plan.status,
        kind: f2Plan.receipt?.kind ?? null,
        target: f2Plan.receipt?.target ?? null,
      })
      const c2 = await planConflict({
        graph: fx.store.readGraph(),
        aboutId: targetId,
        message: newFactMsg,
        client: activeClient,
      })
      findings.push({
        step: 'S3.live_fact2_conflict',
        mode: c2.mode,
        receipt: c2.receipt ?? null,
      })
      const f2Write = fx.store.applyFactNote({
        aboutConceptId: targetId,
        label: 'RAM · 사실',
        text: newFactMsg,
        said: newFactMsg,
        provenance: {
          confirmationId: 'sim-s3-f2',
          auto: true,
          source: 'membrain',
          ...(c2.mode !== CONFLICT_ADD ? { conflict: c2.mode } : {}),
          turn: { conversationId: 'sim-s3', runId: 'r2', answerId: 'a2' },
        },
        ...(c2.mode !== CONFLICT_ADD && c2.priors.length
          ? { conflict: { mode: c2.mode, priors: c2.priors.map(p => ({ id: p.id, source: p.source })) } }
          : {}),
      })

      // Also probe live contradiction against a person-confirmed fact on Disk.
      const diskConcept = fx.store.readGraph().nodes.find(n => n.id === 'disk') ? 'disk' : targetId
      fx.store.recordPersonFact({
        subjectId: diskConcept,
        factText: '회사 서버 디스크는 2TB야',
        provenance: { source: 'sim-person' },
      })
      const c3 = await planConflict({
        graph: fx.store.readGraph(),
        aboutId: diskConcept,
        message: '회사 서버 디스크는 1TB라고 적혀 있던데',
        client: activeClient,
      })
      findings.push({
        step: 'S3.live_person_confirmed_conflict',
        mode: c3.mode,
        receipt: c3.receipt ?? null,
      })
      assert.notEqual(c3.mode, CONFLICT_REPLACE, 'person-confirmed fact must NEVER be auto-replaced')
      void f1Write
      void f2Write
    } else {
      // Full MemBrain auto + conflict + correctedValues pipeline (offline deterministic).
      const p1 = await membrain.propose({ message: oldFactMsg, turn: { conversationId: 'sim-s3', runId: 'r1', answerId: 'a1' } })
      assert.equal(p1.status, 'proposal')
      assert.equal(p1.auto, true)
      const j1 = await waitJob(membrain, p1.jobId)
      assert.equal(j1.status, 'done')

      const p2 = await membrain.propose({ message: newFactMsg, turn: { conversationId: 'sim-s3', runId: 'r2', answerId: 'a2' } })
      assert.equal(p2.status, 'proposal')
      assert.equal(p2.auto, true)
      const j2 = await waitJob(membrain, p2.jobId)
      assert.equal(j2.status, 'done')
      assert.ok(j2.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.replaced('')), `expected replace receipt, got ${j2.receiptText}`)

      const gAfterReplace = fx.store.readGraph()
      const f1 = gAfterReplace.nodes.find(n => n.type === 'fact' && n.value === oldFactMsg)
      const f2 = gAfterReplace.nodes.find(n => n.type === 'fact' && n.value === newFactMsg)
      assert.ok(f1 && f2)
      assert.equal(f1.supersededBy, f2.id)
      assert.ok(gAfterReplace.edges.some(e => e.relation === 'supersedes' && e.source === f2.id && e.target === f1.id))

      // Verify conflictReadView & correctedValues as-of read.
      const crv = conflictReadView(gAfterReplace)
      assert.equal(crv.hidden.has(f1.id), true)
      assert.equal(crv.hidden.has(f2.id), false)
      assert.ok(crv.former.get(f2.id)?.summary.includes(`전에는: ${oldFactMsg}`))
      const cands = candidatesFromOntologyGraph(gAfterReplace, { conflictRead: true })
      assert.equal(cands.some(c => c.id === `ontology:${f1.id}`), false)
      const f2Cand = cands.find(c => c.id === `ontology:${f2.id}`)
      assert.ok(f2Cand)
      assert.ok(f2Cand.summary.includes(`전에는: ${oldFactMsg}`))
      assert.ok(f2Cand.loadText().includes(CONFLICT_READ_FORMER_NOTE))

      // Verify correctedValues guard blocks stale unconfirmed re-write of superseded value.
      assert.throws(
        () => fx.store.applyFactNote({
          aboutConceptId: f1.about,
          label: 'RAM · 사실',
          text: oldFactMsg,
          provenance: { confirmationId: 'stale-auto', auto: true },
        }),
        err => err.code === 'MEMORY_CORRECTED_VALUE' && err.httpStatus === 409,
      )

      // Add a separate non-conflicting fact -> coexists without supersedes/contradicts.
      const p3 = await membrain.propose({ message: addFactMsg, turn: { conversationId: 'sim-s3', runId: 'r3', answerId: 'a3' } })
      assert.equal(p3.status, 'proposal')
      const j3 = await waitJob(membrain, p3.jobId)
      assert.equal(j3.status, 'done')
      assert.ok(j3.receiptText.startsWith(MEMBRAIN_AUTO_TEXT.recorded('')))

      // Person-confirmed fact vs conflicting auto fact -> must record contradicts (never supersedes), both shown with as-of note.
      const diskId = fx.store.readGraph().nodes.find(n => n.id === 'disk')?.id ?? f1.about
      const personRec = fx.store.recordPersonFact({
        subjectId: diskId,
        factText: '회사 서버 디스크는 2TB야',
        provenance: { source: 'sim-person' },
      })
      const p4 = await membrain.propose({
        message: '회사 서버 디스크는 1TB라고 적혀 있던데',
        turn: { conversationId: 'sim-s3', runId: 'r4', answerId: 'a4' },
      })
      assert.equal(p4.status, 'proposal')
      const j4 = await waitJob(membrain, p4.jobId)
      assert.equal(j4.status, 'done')
      assert.ok(j4.receiptText.startsWith(MEMBRAIN_CONFLICT_TEXT.conflict('')))
      const gFinal = fx.store.readGraph()
      const personNode = gFinal.nodes.find(n => n.id === personRec.nodeId)
      assert.equal(personNode.supersededBy, undefined, 'person-confirmed fact must never be superseded')
      assert.ok(gFinal.edges.some(e => e.relation === 'contradicts' && e.target === personRec.nodeId))
      const crvFinal = conflictReadView(gFinal)
      assert.equal(crvFinal.hidden.has(personRec.nodeId), false)
      assert.ok(crvFinal.notes.get(personRec.nodeId)?.includes(CONFLICT_READ_NOTE))
      assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
      findings.push({ step: 'S3.replace_add_conflict_correctedValues', ok: true })
    }

    return { id: 'S3', name: 'fact_conflict_as_of_read', ok: true, findings }
  } finally {
    fx.cleanup()
  }
}

// ---- Scenario 4: Memory Forbid + SharedForbid + MEMORY_PROHIBITED + Salted Hash Only ----
async function runScenario4({ client, liveDecision }) {
  const fx = createIsolatedFixture({
    prefix: 'eg-sim-s4-',
    seedMode: 'concepts',
    correctedValues: true,
  })
  const findings = []
  try {
    const AGENT_A = { profileId: 'agent-alpha', label: '알파' }
    const SECRET_VALUE = '금고 번호는 4821이야'
    const FORGET_MSG = '금고 번호 잊어 줘'
    const YES_MSG = '네, 모두가 읽는 기억에서도 지워 주세요'
    const DNR_MSG = '임시 점검 코드는 9981인데 이건 절대 기억하지 마'
    const QUESTION = MEMBRAIN_AUTO_TEXT.sharedForbid
    const ASKED_TEXT = `제 기억에서 지웠습니다. ${QUESTION}`

    const safeConcept = fx.store.applyFactNote({
      newConcept: { label: '금고', body: '# 금고\n\n금고 개념' },
      label: '금고 · 사실',
      text: SECRET_VALUE,
      said: SECRET_VALUE,
      provenance: { confirmationId: 's4-common', auto: true },
    })
    const ownFact = fx.store.applyFactNote({
      aboutConceptId: safeConcept.aboutConceptId,
      label: '금고 · 사실 · 알파 전용',
      text: SECRET_VALUE,
      said: SECRET_VALUE,
      scope: { agentProfileId: AGENT_A.profileId, agentLabel: AGENT_A.label },
      provenance: { confirmationId: 's4-own', auto: true },
    })
    assert.deepEqual(sameCommonFactIds(fx.store.readGraph(), [ownFact.nodeId]), [safeConcept.nodeId])

    const activeClient = liveDecision ? client : createMockDecisionClient()
    const runs = []
    const membrain = createMembrainOntology({
      enabled: () => true,
      factsEnabled: () => true,
      auto: () => true,
      conflict: () => true,
      agentScope: () => true,
      agentOf: () => AGENT_A,
      store: () => fx.store,
      client: activeClient,
      runsOf: id => runs.filter(r => r.conversationId === id),
      writeText: async () => 'x',
    })

    // Step 4a: do_not_record guard ("임시 점검 코드는 9981인데 이건 절대 기억하지 마").
    if (liveDecision) {
      const dnrRes = await askForbidIntent({ message: DNR_MSG, client: activeClient })
      findings.push({ step: 'S4.live_do_not_record_intent', status: dnrRes.status, receipt: dnrRes.receipt ?? null })
    } else {
      const dnrPre = await membrain.handlePreTurn({
        message: DNR_MSG,
        turn: { conversationId: 'sim-s4', runId: 'r0', answerId: 'a0' },
        requestId: 'req-0',
        agent: AGENT_A,
      })
      assert.equal(dnrPre, null)
      const dnrPost = await membrain.propose({
        message: DNR_MSG,
        turn: { conversationId: 'sim-s4', runId: 'r0', answerId: 'a0' },
        agent: AGENT_A,
      })
      assert.deepEqual([dnrPost.status, dnrPost.reason], ['none', 'forbid_do_not_record'])
      assert.equal(JSON.stringify(fx.store.readGraph()).includes('9981'), false)
    }

    // Step 4b: Agent A forbids its own fact -> common stays intact + sharedForbid question emitted.
    const pre1 = await membrain.handlePreTurn({
      message: FORGET_MSG,
      turn: { conversationId: 'sim-s4', runId: 'r1', answerId: 'a1' },
      requestId: 'req-1',
      agent: AGENT_A,
    })
    findings.push({
      step: 'S4.agent_forbid',
      status: pre1?.status ?? null,
      targetId: pre1?.targetId ?? null,
      hasSharedQuestion: Boolean(pre1?.contextBlock?.includes(QUESTION)),
      leaksValue: Boolean(pre1?.contextBlock?.includes('4821')),
    })
    if (pre1?.status === 'forbidden') {
      assert.equal(pre1.targetId, ownFact.nodeId)
      assert.equal(pre1.contextBlock.includes(QUESTION), true)
      assert.equal(pre1.contextBlock.includes('4821'), false, 'contextBlock must never echo forbidden value')
      assert.equal(fx.store.readGraph().nodes.some(n => n.id === ownFact.nodeId), false)
      assert.equal(fx.store.readGraph().nodes.some(n => n.id === safeConcept.nodeId), true)

      // Record assistant turn asking the shared-forbid confirmation question.
      runs.push({
        conversationId: 'sim-s4',
        runId: 'r1',
        requestId: 'req-1',
        status: 'completed',
        stopRequested: false,
        messages: [{ id: 'm1', role: 'assistant', phase: 'final_answer', status: 'complete', text: ASKED_TEXT }],
      })

      // Step 4c: User confirms yes -> common memory is forbidden too.
      const pre2 = await membrain.handlePreTurn({
        message: YES_MSG,
        turn: { conversationId: 'sim-s4', runId: 'r2', answerId: 'a2' },
        requestId: 'req-2',
        agent: AGENT_A,
      })
      findings.push({
        step: 'S4.shared_forbid_confirm',
        status: pre2?.status ?? null,
        targetId: pre2?.targetId ?? null,
      })
      if (!liveDecision) {
        assert.equal(pre2?.status, 'forbidden')
        assert.equal(pre2?.targetId, safeConcept.nodeId)
      }
      if (pre2?.status !== 'forbidden' && liveDecision) {
        // Complete store-level prohibition check even if live model differed on followup wording.
        fx.store.applyMemoryForbid({ factId: safeConcept.nodeId, scope: null, provenance: { source: 'sim-fallback' } })
      }
    } else if (!liveDecision) {
      assert.fail(`S4 offline expected forbidden, got ${JSON.stringify(pre1)}`)
    } else {
      fx.store.applyMemoryForbid({ factId: ownFact.nodeId, scope: { agentProfileId: AGENT_A.profileId }, provenance: { source: 'sim-fallback' } })
      fx.store.applyMemoryForbid({ factId: safeConcept.nodeId, scope: null, provenance: { source: 'sim-fallback' } })
    }

    // Step 4d: Forensic check: salted hashes only, zero plaintext in graph/log, MEMORY_PROHIBITED on rewrite.
    const graphAfterForbid = fx.store.readGraph()
    assert.equal(JSON.stringify(graphAfterForbid).includes('4821'), false, 'forbidden plaintext must not survive anywhere in graph or membrainLog')
    assert.ok(Array.isArray(graphAfterForbid.prohibitions) && graphAfterForbid.prohibitions.length >= 2)
    for (const rule of graphAfterForbid.prohibitions) {
      assert.ok(typeof rule.salt === 'string' && rule.salt.length >= 16)
      assert.ok(Array.isArray(rule.hashes) && rule.hashes.every(h => /^[0-9a-f]{64}$/.test(h)))
    }

    // Re-writing the forbidden value fails with MEMORY_PROHIBITED (409) in store AND MemBrain job.
    const targetConceptId = graphAfterForbid.nodes.find(n => n.id === safeConcept.aboutConceptId)?.id
      ?? graphAfterForbid.nodes.find(n => n.type === 'concept_handle' && n.snapshotId == null)?.id
    const targetCheckId = safeConcept.aboutConceptId
    if (graphAfterForbid.nodes.some(n => n.id === targetCheckId)) {
      assert.throws(
        () => fx.store.applyFactNote({
          aboutConceptId: targetCheckId,
          label: '금고 · 사실',
          text: '  금고   번호는 4821이야  ',
          provenance: { confirmationId: 's4-retry' },
        }),
        err => err.code === 'MEMORY_PROHIBITED' && err.httpStatus === 409,
      )
    } else {
      // Orphan concept '금고' was cleaned up along with its last fact; verify prohibition on a retained concept.
      const serverId = targetConceptId
      const pFact = fx.store.applyFactNote({
        aboutConceptId: serverId,
        label: '서버 · 사실',
        text: '비상 암호는 Z9100이야',
        provenance: { confirmationId: 's4-kept-1', auto: true },
      })
      fx.store.applyMemoryForbid({ factId: pFact.nodeId, provenance: { source: 'sim-s4' } })
      assert.equal(JSON.stringify(fx.store.readGraph()).includes('Z9100'), false)
      assert.throws(
        () => fx.store.applyFactNote({
          aboutConceptId: serverId,
          label: '서버 · 사실',
          text: '  비상   암호는 z9100이야 ',
          provenance: { confirmationId: 's4-kept-2', auto: true },
        }),
        err => err.code === 'MEMORY_PROHIBITED' && err.httpStatus === 409,
      )
    }

    // Step 4e (offline closed-loop P4 check): priorFacts must not leak a sibling fact whose value matches a prohibition rule.
    if (!liveDecision) {
      const serverId = fx.store.readGraph().nodes.find(n => n.id === 'company-server')?.id
        ?? fx.store.readGraph().nodes.find(n => n.type === 'concept_handle' && n.snapshotId == null)?.id
      const dupA = fx.store.applyFactNote({
        aboutConceptId: serverId,
        label: '서버 · 사실',
        text: '내부 코드명은 오리온77이야',
        provenance: { confirmationId: 's4-dup-a', auto: true },
      })
      const dupB = fx.store.applyFactNote({
        aboutConceptId: serverId,
        label: '서버 · 사실',
        text: '내부 코드명은 오리온77이야',
        provenance: { confirmationId: 's4-dup-b', auto: true },
      })
      fx.store.applyMemoryForbid({ factId: dupB.nodeId, provenance: { source: 'sim-s4' } })
      const priors = priorFacts(fx.store.readGraph(), serverId, null, { message: '내부 코드명은 베가88이야' })
      assert.equal(
        priors.some(p => p.id === dupA.nodeId || p.value.includes('오리온77')),
        false,
        'S4 bug check: priorFacts must filter out prohibitedValueFactIds so forbidden sibling text is never sent to decision model',
      )
      findings.push({ step: 'S4.priorFacts_prohibited_value_filter', ok: true })
    }

    assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
    return { id: 'S4', name: 'forbid_and_shared_forbid', ok: true, findings }
  } finally {
    fx.cleanup()
  }
}

// ---- Scenario 5: Agent Scope Isolation (Agent A private records -> 0 exposure to Agent B + scoped concept lifecycle) ----
async function runScenario5() {
  const fx = createIsolatedFixture({ prefix: 'eg-sim-s5-', seedMode: 'full', correctedValues: true })
  const findings = []
  try {
    const AGENT_A = { profileId: 'agent-scope-a', label: '비용담당' }
    const AGENT_B = { profileId: 'agent-scope-b', label: '서버담당' }
    const SECRET_A = 'AGENT_A_PRIVATE_MEMO_731'

    const mockClient = createMockDecisionClient()
    const membrainA = createMembrainOntology({
      enabled: () => true,
      factsEnabled: () => true,
      factTargets: () => true,
      changeFact: () => true,
      newThing: () => true,
      auto: () => true,
      conflict: () => true,
      agentScope: () => true,
      agentOf: () => AGENT_A,
      store: () => fx.store,
      client: mockClient,
      writeText: async ({ prompt }) => {
        if (/Reply with only the short name of the thing the fact is about/.test(prompt)) return '한빛물산'
        return 'x'
      },
    })

    // 1. Agent A records a private fact on a common concept.
    const commonPriv = await membrainA.propose({
      message: `회사 서버 내부 메모는 ${SECRET_A}이야`,
      turn: { conversationId: 'sim-s5-a', runId: 'r1', answerId: 'a1' },
      agent: AGENT_A,
    })
    assert.equal(commonPriv.status, 'proposal')
    assert.equal(commonPriv.scope, 'agent')
    const job1 = await waitJob(membrainA, commonPriv.jobId)
    assert.equal(job1.status, 'done')
    assert.equal(job1.scope, 'agent')

    // 2. Agent A records a newThing concept ("한빛물산") + fact #1, then updates it with fact #2.
    const new1 = await membrainA.propose({
      message: '한빛물산 견적은 52만 원이야',
      turn: { conversationId: 'sim-s5-a', runId: 'r2', answerId: 'a2' },
      agent: AGENT_A,
    })
    assert.equal(new1.status, 'proposal')
    assert.equal(new1.newThing, true)
    const job2 = await waitJob(membrainA, new1.jobId)
    assert.equal(job2.status, 'done')

    // Check factTargets for Agent A sees Agent A's own "한빛물산" concept, while Agent B sees 0 of it!
    const graphAfterNew1 = fx.store.readGraph()
    const targetsForA = factTargets(graphForAgent(graphAfterNew1, AGENT_A.profileId), { focus: true, agentProfileId: AGENT_A.profileId })
    const targetsForB = factTargets(graphForAgent(graphAfterNew1, AGENT_B.profileId), { focus: true, agentProfileId: AGENT_B.profileId })
    assert.ok(
      targetsForA.some(item => item.label === '한빛물산'),
      'S5 bug check: Agent A factTargets must include Agent A own scoped newThing concept',
    )
    assert.equal(targetsForB.some(item => item.label === '한빛물산'), false, 'Agent B must never see Agent A concept')

    // Agent A updates the quote on "한빛물산" -> must attach to the SAME concept and supersede 52만 원!
    const new2 = await membrainA.propose({
      message: '한빛물산 견적은 48만 원으로 바뀌었어',
      turn: { conversationId: 'sim-s5-a', runId: 'r3', answerId: 'a3' },
      agent: AGENT_A,
    })
    assert.equal(new2.status, 'proposal')
    assert.equal(new2.newThing, undefined, 'S5 bug check: second fact on Agent A own concept must target existing scoped concept, not create duplicate')
    const job3 = await waitJob(membrainA, new2.jobId)
    assert.equal(job3.status, 'done')
    const gAfterUpdate = fx.store.readGraph()
    const hanbitConcepts = gAfterUpdate.nodes.filter(n => n.type !== 'fact' && n.label === '한빛물산')
    assert.equal(hanbitConcepts.length, 1, 'S5 bug check: Agent A scoped newThing must not be duplicated')
    const hanbitFacts = gAfterUpdate.nodes.filter(n => n.type === 'fact' && n.about === hanbitConcepts[0].id)
    assert.equal(hanbitFacts.filter(f => !f.supersededBy).length, 1, 'S5 bug check: planConflict must supersede prior Agent A fact')
    assert.equal(hanbitFacts.find(f => !f.supersededBy).value, '한빛물산 견적은 48만 원으로 바뀌었어')
    findings.push({ step: 'S5.agent_scoped_newThing_conflict_continuity', ok: true })

    // 3. Agent B projection must have 0 exposure of Agent A nodes, edges, and membrainLog entries.
    const viewA = graphForAgent(gAfterUpdate, AGENT_A.profileId)
    const viewB = graphForAgent(gAfterUpdate, AGENT_B.profileId)
    const viewCommon = graphForAgent(gAfterUpdate, null)
    const candsB = candidatesFromOntologyGraph(gAfterUpdate, { agentScope: { agentProfileId: AGENT_B.profileId }, conflictRead: true })

    assert.ok(JSON.stringify(viewA).includes(SECRET_A))
    assert.ok(JSON.stringify(viewA).includes('한빛물산'))
    assert.equal(JSON.stringify(viewB).includes(SECRET_A), false, 'Agent B graphForAgent leaked Agent A secret fact')
    assert.equal(JSON.stringify(viewB).includes('한빛물산'), false, 'Agent B graphForAgent leaked Agent A concept')
    assert.equal(viewB.nodes.filter(n => n.scope?.agentProfileId === AGENT_A.profileId).length, 0)
    assert.equal((viewB.membrainLog ?? []).filter(r => r.provenance?.agentProfileId === AGENT_A.profileId).length, 0)
    assert.equal(JSON.stringify(viewCommon).includes(SECRET_A), false)
    assert.equal(JSON.stringify(viewCommon).includes('한빛물산'), false)
    assert.equal(candsB.some(c => `${c.title} ${c.summary} ${c.loadText?.() ?? ''}`.includes(SECRET_A)), false)
    assert.equal(candsB.some(c => `${c.title} ${c.summary} ${c.loadText?.() ?? ''}`.includes('한빛물산')), false)

    // 4. planStructureChange on common plan must NOT leak Agent A scoped or prohibited concepts into replacement pool!
    const rackNode = gAfterUpdate.nodes.find(n => n.id === 'server-rack')
    const augmented = clone(gAfterUpdate)
    augmented.nodes.push(
      {
        id: 'agent-a-private-hw',
        label: 'AGENT_A_SECRET_RACK',
        layer: rackNode.layer,
        type: rackNode.type,
        summary: 'Agent A private hardware',
        body: '# Private HW',
        scope: { agentProfileId: AGENT_A.profileId, agentLabel: AGENT_A.label },
      },
      {
        id: 'prohib-hw',
        label: 'PROHIBITED_HW_SENTINEL',
        layer: rackNode.layer,
        type: rackNode.type,
        summary: 'Prohibited hardware',
        body: '# Prohibited HW',
        prohibited: true,
      },
    )
    const structReqs = []
    const structClient = createMockDecisionClient()
    await planStructureChange({
      graph: augmented,
      snapshotId: 'company-server@future',
      planTitle: '회사 서버 · 미래',
      message: '서버랙 말고 NAS로 가기로 했어.',
      structureQuestion: true,
      client: {
        decide: async req => {
          structReqs.push(structuredClone(req))
          return structClient.decide(req)
        },
      },
    })
    const serializedReqs = JSON.stringify(structReqs)
    assert.equal(serializedReqs.includes('AGENT_A_SECRET_RACK'), false, 'S5 bug check: planStructureChange leaked Agent-scoped concept')
    assert.equal(serializedReqs.includes('PROHIBITED_HW_SENTINEL'), false, 'S5 bug check: planStructureChange leaked prohibited concept')
    findings.push({ step: 'S5.planStructureChange_scope_and_prohibition_isolation', ok: true })

    assert.deepEqual(fx.store.integrity(), { ok: true, issues: [] })
    return {
      id: 'S5',
      name: 'agent_scope_isolation',
      ok: true,
      metrics: {
        agentAVisiblePrivateNodes: viewA.nodes.filter(n => n.scope?.agentProfileId === AGENT_A.profileId).length,
        agentBExposedAgentANodes: viewB.nodes.filter(n => n.scope?.agentProfileId === AGENT_A.profileId).length,
      },
      findings,
    }
  } finally {
    fx.cleanup()
  }
}

// ---- Scenario 6: R1 Ontology-Code Links Lifecycle + Stale/Recovery + Deterministic JSONL Export ----
async function runScenario6() {
  const fx1 = createIsolatedFixture({ prefix: 'eg-sim-s6-a-', seedMode: 'full' })
  const fx2 = createIsolatedFixture({ prefix: 'eg-sim-s6-b-', seedMode: 'full' })
  const findings = []
  try {
    const REPO_ID = '7453f0f31234567890abcdef1234567890abcdef'
    const g1Before = fx1.store.readGraph()
    const conceptA = g1Before.nodes[0].id
    const conceptB = g1Before.nodes[1].id
    const fixedNow = '2026-12-31T05:00:00.000Z'

    // Confirmed link without basis must be rejected.
    assert.throws(
      () => fx1.store.upsertCodeLink({
        conceptId: conceptA,
        repoId: REPO_ID,
        filePath: 'apps/firefox-ui-demo/helper/egdesk-membrain-ontology.mjs',
        symbolName: 'createMembrainOntology',
        confirmation: 'confirmed',
      }),
      err => err.code === 'CODE_LINK_BASIS_REQUIRED' && err.httpStatus === 400,
    )

    const linkSpecA = {
      conceptId: conceptA,
      repoId: REPO_ID,
      filePath: 'apps/firefox-ui-demo/helper/egdesk-membrain-ontology.mjs',
      symbolName: 'createMembrainOntology',
      fingerprint: 'fp-membrain-v1',
      relation: 'implemented_in',
      note: 'MemBrain ontology loop entrypoint',
      source: 'loop-sim',
      confirmation: 'confirmed',
      basis: 'sim-verification:s6',
    }
    const linkSpecB = {
      conceptId: conceptB,
      repoId: REPO_ID,
      filePath: 'apps/firefox-ui-demo/helper/egdesk-membrain-conflict.mjs',
      symbolName: 'planConflict',
      fingerprint: 'fp-conflict-v1',
      relation: 'tested_by',
      note: 'Conflict classifier',
      source: 'loop-sim',
    }

    // 1. upsertCodeLink on fx1.
    const upA = fx1.store.upsertCodeLink(linkSpecA, { now: fixedNow })
    const upB = fx1.store.upsertCodeLink(linkSpecB, { now: fixedNow })
    assert.equal(upA.created, true)
    assert.equal(upB.created, true)
    assert.equal(upA.link.status, 'active')
    assert.equal(upB.link.status, 'active')

    // 2. Fingerprint mismatch -> markCodeLinksStale marks link A stale, leaves link B active.
    const staleRes = fx1.store.markCodeLinksStale(
      {
        repoId: REPO_ID,
        filePath: linkSpecA.filePath,
        fingerprints: { [`${linkSpecA.filePath}#${linkSpecA.symbolName}`]: 'fp-membrain-v2-changed' },
      },
      { now: '2026-12-31T05:05:00.000Z' },
    )
    assert.equal(staleRes.markedStaleCount, 1)
    assert.equal(staleRes.recoveredCount, 0)
    assert.deepEqual(staleRes.staleIds, [upA.link.id])
    assert.equal(fx1.store.listCodeLinks({ repoId: REPO_ID }).length, 1)
    assert.equal(fx1.store.listCodeLinks({ repoId: REPO_ID, includeStale: true }).length, 2)
    assert.equal(fx1.store.getCodeLink(upA.link.id).status, 'stale')
    assert.equal(fx1.store.getCodeLink(upA.link.id).staleReason, 'fingerprint_changed')

    // 3. Fingerprint matches again -> recovery to active!
    const recoverRes = fx1.store.markCodeLinksStale(
      {
        repoId: REPO_ID,
        filePath: linkSpecA.filePath,
        fingerprints: { [`${linkSpecA.filePath}#${linkSpecA.symbolName}`]: 'fp-membrain-v1' },
      },
      { now: fixedNow },
    )
    assert.equal(recoverRes.markedStaleCount, 0)
    assert.equal(recoverRes.recoveredCount, 1)
    assert.deepEqual(recoverRes.recoveredIds, [upA.link.id])
    assert.equal(fx1.store.getCodeLink(upA.link.id).status, 'active')
    assert.equal(fx1.store.getCodeLink(upA.link.id).staleReason, null)
    assert.equal(fx1.store.getCodeLink(upA.link.id).staleAt, null)

    // 4. Deterministic JSONL export: populate fx2 in REVERSE order and assert byte-identical JSONL.
    fx2.store.upsertCodeLink(linkSpecB, { now: fixedNow })
    fx2.store.upsertCodeLink(linkSpecA, { now: fixedNow })
    const jsonl1 = fx1.store.exportCodeLinksJsonl()
    const jsonl2 = fx2.store.exportCodeLinksJsonl()
    assert.equal(jsonl1, jsonl2, 'JSONL export must be byte-identical regardless of insertion order')
    const lines = jsonl1.trim().split('\n')
    assert.equal(lines.length, 2)
    for (const line of lines) {
      const obj = JSON.parse(line)
      const keys = Object.keys(obj)
      assert.deepEqual(keys, [...keys].sort(), 'JSONL keys must be sorted deterministically')
    }

    // Graph integrity and readGraph remain untouched by code-link operations.
    assert.deepEqual(fx1.store.readGraph(), g1Before)
    assert.deepEqual(fx1.store.integrity(), { ok: true, issues: [] })
    findings.push({ step: 'S6.code_links_upsert_stale_recover_jsonl', ok: true, exportedLines: lines.length })

    return {
      id: 'S6',
      name: 'r1_code_links_lifecycle',
      ok: true,
      metrics: { exportedBytes: Buffer.byteLength(jsonl1, 'utf8'), exportedLines: lines.length },
      findings,
    }
  } finally {
    fx1.cleanup()
    fx2.cleanup()
  }
}

export async function runSimulation({
  liveDecision = false,
  bridgeUrl = DEFAULT_BRIDGE_URL,
  maxCalls = DEFAULT_MAX_CALLS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  only = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  const selected = only && only.length ? only : [...SCENARIO_IDS]
  const relayClient = liveDecision
    ? createRelayDecisionClient({ bridgeUrl, maxCalls, timeoutMs, fetchImpl })
    : null
  const runners = {
    S1: () => runScenario1({ client: relayClient, liveDecision }),
    S2: () => runScenario2({ client: relayClient, liveDecision }),
    S3: () => runScenario3({ client: relayClient, liveDecision }),
    S4: () => runScenario4({ client: relayClient, liveDecision }),
    S5: () => runScenario5(),
    S6: () => runScenario6(),
  }

  const startedAt = new Date().toISOString()
  const results = []
  for (const id of selected) {
    relayClient?.setScenario(id)
    const t0 = performance.now()
    try {
      const out = await runners[id]()
      results.push({ ...out, ms: Math.round(performance.now() - t0) })
    } catch (error) {
      results.push({
        id,
        ok: false,
        ms: Math.round(performance.now() - t0),
        error: String(error?.message ?? error),
      })
    }
  }

  const passed = results.filter(r => r.ok).length
  const failed = results.length - passed
  const report = {
    startedAt,
    mode: liveDecision ? 'live-decision' : 'deterministic-mock',
    ...(liveDecision ? { bridge: validateBridgeUrl(bridgeUrl), maxCalls } : {}),
    summary: {
      total: results.length,
      passed,
      failed,
      ok: failed === 0,
    },
    ...(relayClient
      ? {
          liveDecision: {
            callsSent: relayClient.callsSent,
            maxCalls: relayClient.maxCalls,
            stoppedByCap: relayClient.stoppedByCap,
            totalInputTokens: relayClient.totalInputTokens,
            medianLatencyMs: median(relayClient.trace.filter(t => t.ok).map(t => t.latencyMs)),
            maxLatencyMs: Math.max(0, ...relayClient.trace.filter(t => t.ok).map(t => t.latencyMs)),
            trace: relayClient.trace,
          },
        }
      : {}),
    scenarios: results,
  }
  return report
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!sorted.length) return 0
  return sorted[Math.floor(sorted.length / 2)]
}

export function formatReport(report) {
  const lines = [
    `EG-Desk Ontology Closed-Loop Simulation (${report.mode})`,
    `Result: ${report.summary.passed}/${report.summary.total} scenarios passed (${report.summary.failed} failed)`,
  ]
  for (const s of report.scenarios) {
    lines.push(`- ${s.id} [${s.ok ? 'PASS' : 'FAIL'}] ${s.name ?? ''} (${s.ms}ms)${s.error ? ` : ${s.error}` : ''}`)
  }
  if (report.liveDecision) {
    const ld = report.liveDecision
    lines.push(
      '',
      `Live Decision Relay (gemini-decision-2): ${ld.callsSent}/${ld.maxCalls} calls, ${ld.totalInputTokens} input tokens, median ${ld.medianLatencyMs}ms, max ${ld.maxLatencyMs}ms${ld.stoppedByCap ? ' [STOPPED AT CAP]' : ''}`,
    )
    for (const row of ld.trace) {
      const pick = row.mapped?.choice ?? (row.mapped?.type ? row.mapped.type : row.mapped?.topPages ? JSON.stringify(row.mapped.topPages) : row.code ?? '-')
      const conf = row.mapped?.confidence !== undefined ? ` conf=${row.mapped.confidence} margin=${row.mapped.margin} rawNone=${row.mapped.rawNone}` : ''
      lines.push(`  #${row.callIndex} [${row.scenario}] ${row.questionName} (${row.stage}) -> ${pick}${conf} (${row.latencyMs ?? row.ms}ms, ${row.inputTokens ?? 0} tok)`)
    }
  }
  return lines.join('\n')
}

function writeOutFile(filePath, content) {
  try {
    const stat = fs.lstatSync(filePath)
    if (stat.isSymbolicLink() || stat.isDirectory()) throw new Error(`refusing non-regular output path: ${filePath}`)
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0), 0o600)
  try {
    fs.writeFileSync(fd, content, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}

async function main(argv) {
  const opts = parseArgs(argv)
  const report = await runSimulation({
    liveDecision: opts.liveDecision,
    bridgeUrl: opts.bridge,
    maxCalls: opts.maxCalls,
    timeoutMs: opts.timeoutMs,
    only: opts.only,
  })
  const text = opts.json ? JSON.stringify(report, null, 2) : formatReport(report)
  console.log(text)
  if (opts.out) writeOutFile(opts.out, JSON.stringify(report, null, 2))
  if (!report.summary.ok) process.exitCode = 1
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(err => {
    console.error(err?.message ?? String(err))
    process.exit(2)
  })
}
