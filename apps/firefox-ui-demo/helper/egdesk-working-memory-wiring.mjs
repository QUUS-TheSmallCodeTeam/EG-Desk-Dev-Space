import { CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, claudeToolResultBound } from './egdesk-claude-limits.mjs'
import { callToolResultFromResponse } from './egdesk-claude-mcp.mjs'
import { WM_KINDS, WM_LIMITS, enumerateBlockOptions, gateToolOutput, gateToolResponse, ruleAction, toolResponseText } from './egdesk-working-memory-gate.mjs'

// Working-memory gate at the EG-Desk tool-result boundary (codex-chat-runtime dispatchToolProvider).
//
// What passes here: the result an EG-Desk tool provider RETURNS for a model's tool call, before it is handed to the engine.
// What never passes here, by construction:
//   - context reads (egdesk_read_source / egdesk_list_context): the context runtime answers those itself with receipt-hashed
//     packets and returns nothing to this boundary; this module also refuses that provider explicitly;
//   - anything engine-native (the engine's own shell, MCP, sub-agents, history): it never reaches EG-Desk code.
// A provider opts a tool in by declaring what its result is:  provider.workingMemory = { tool_name: { kind, jsonTextArray? } }
// (kind is a WM_KINDS word; jsonTextArray is the one array of strings inside a JSON result that is free text). An undeclared
// tool is untouched, except for the Claude over-limit case below.
//
// Flag (decisionContext.workingMemory.mode, default absent = off; with it off this module is never called):
//   advisory  the result is unchanged; one content-free record says what the code rules would have done
//   on        the CODE RULES act (no Decision call decides anything): anchors stay verbatim, repetitive blocks become fixed lines,
//             with a re-read pointer when this run can really re-read (context binding with read), otherwise only process output collapses
// In both modes the Decision judge is advisory only, never awaited, and asked only about non-repetitive text the rules left in
// place (>= WM_JUDGE_MIN_TOKENS), and only when the Decision mode is advisory/on, a key is saved and the run's own model
// permissions allow that kind of text (shared egress gate).
// Claude over-limit: a result whose MCP bound exceeds the Claude tool-output limit would become an error downstream. With the flag
// on it is gated regardless of size first; if it is still over the limit it is returned unchanged and today's error applies.

export const WM_JUDGE_MIN_TOKENS = 2750

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_JSON_PATH_DEPTH = 16
const MAX_SPILLS_PER_RUN_MAP = 64

/** The declared consumer of a tool result, or null. Own properties only; an unknown kind is ignored. */
export function toolResultConsumer({ provider, tool, namespace = null, contexts = null } = {}) {
  if (!provider || provider === contexts || namespace || typeof tool !== 'string') return null
  const table = provider.workingMemory
  const entry = table && typeof table === 'object' && Object.hasOwn(table, tool) ? table[tool] : null
  if (!entry || typeof entry !== 'object' || typeof entry.kind !== 'string' || !Object.hasOwn(WM_KINDS, entry.kind)) return null
  const path = Array.isArray(entry.jsonTextArray) && entry.jsonTextArray.length && entry.jsonTextArray.length <= MAX_JSON_PATH_DEPTH
    && entry.jsonTextArray.every(key => typeof key === 'string' && key.length > 0 && !PROTO_KEYS.has(key))
    ? [...entry.jsonTextArray] : null
  return { kind: entry.kind, jsonTextArray: path }
}

export function claudeOverLimit(response, engineId, limitTokens = CLAUDE_MCP_OUTPUT_LIMIT_TOKENS) {
  const limit = Number.isFinite(limitTokens) && limitTokens > 0 ? limitTokens : CLAUDE_MCP_OUTPUT_LIMIT_TOKENS
  return engineId === 'claude' && claudeToolResultBound(callToolResultFromResponse(response)) > limit
}

/**
 * gateRuntimeToolResult({ response, flag, provider, tool, namespace, engineId, run, contexts, goal?, paths?, egress?, decision?, calibrationLog?, limits? })
 *  → { response, touched, reason?, report?, judge? }
 * `response` is returned as the same object whenever nothing is applied. `judge` is the not-awaited advisory promise (tests only).
 */
export async function gateRuntimeToolResult({ response, flag, provider, tool, namespace = null, engineId = 'codex', run = null, contexts = null, goal = '', paths = [],
  egress = null, decision = null, calibrationLog = null, limits = WM_LIMITS, claudeLimitTokens = CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, rereads = null } = {}) {
  const same = reason => ({ response, touched: false, reason })
  if (flag !== 'advisory' && flag !== 'on') return same('flag_off')
  if (provider === contexts) return same('receipt_hashed')
  const declared = toolResultConsumer({ provider, tool, namespace, contexts })
  const overLimit = claudeOverLimit(response, engineId, claudeLimitTokens)
  const consumer = declared || (overLimit ? { kind: 'tool', jsonTextArray: null } : null)
  if (!consumer) return same('undeclared')
  const target = toolResponseText(response, consumer.jsonTextArray)
  if (target.reason) return same(target.reason)
  let canSpill = false
  try { canSpill = contexts?.canSpill?.(run) === true } catch { canSpill = false }
  const spill = canSpill ? { put: text => contexts.spillToolOutput(run, { text, tool }) } : null
  const useLimits = overLimit ? { ...limits, minTokens: 0, minGain: 0 } : limits
  const options = { jsonTextArray: consumer.jsonTextArray, kind: consumer.kind, goal, paths, rules: true, client: null, spill, limits: useLimits }
  let gated = await gateToolResponse(response, { ...options, mode: 'on', enabled: flag === 'on' })
  // The over-limit case exists to avoid an error. A result that is still too large is handed on unchanged (today's error).
  if (gated.touched && overLimit && claudeOverLimit(gated.response, engineId, claudeLimitTokens)) gated = { ...gated, touched: false, reason: 'still_over_limit', response }
  const plan = gated.plan || gated.shadow?.plan || []
  const tokensAfter = gated.touched ? gated.tokensAfter : gated.shadow?.tokensAfter ?? gated.tokensBefore
  const report = { kind: consumer.kind, by: plan.some(row => row.action !== 'inject_full') ? 'rules' : 'none', blocks: plan.length, omittedBlocks: plan.filter(row => row.action !== 'inject_full').length,
    linesBefore: target.text.split('\n').length, tokensBefore: gated.tokensBefore, tokensAfter, spill: canSpill, ...(overLimit ? { overLimit: true } : {}),
    ...(gated.touched ? omissionCounts(toolResponseText(gated.response, consumer.jsonTextArray).text) : {}) }
  if (gated.reason !== 'below_threshold') {
    try { calibrationLog?.record?.({ feature: 'working_memory', mode: flag, judgments: [], attached: gated.touched === true, candidates: plan.length, wm: report }) } catch { /* recording never changes a result */ }
  }
  const judge = adviseOnProse({ text: target.text, consumer, goal, paths, egress, decision, calibrationLog, limits })
  // A real spill (flag 'on'): remember which line ranges the code rules took out, and what the advisory judge said about the same ranges.
  if (gated.touched && gated.spillId && rereads?.note) { try { rereads.note({ run, spillId: gated.spillId, plan, judge, mode: flag }) } catch { /* counting never changes a result */ } }
  return { response: gated.touched ? gated.response : response, touched: gated.touched === true, reason: gated.reason ?? null, report, ...(gated.spillId ? { spillId: gated.spillId } : {}), ...(judge ? { judge } : {}) }
}

/**
 * The spilled-block re-read counter (cycle 11). Content-free: line ranges and counts, never text, ids or tool names in the record.
 * note() is called when the code rules really spilled a tool result (flag 'on'); read() when the model reads that spill back with
 * egdesk_read_source. A spilled block the model reads again is direct evidence it was needed. Each re-read block is also matched with
 * what the advisory judge said about the same line range, so the record says how often a judge "not needed" would have hidden a
 * block the model went back for (judgedNotNeeded), against judgedNeeded and unjudged.
 */
export function createSpillRereadCounter({ calibrationLog = null } = {}) {
  // Keyed by the run's request id (the chat runtime and the context runtime may hold different objects for one run); bounded.
  const byRun = new Map(), MAX_RUNS = 64
  const keyOf = run => (run && typeof run === 'object' ? (typeof run.requestId === 'string' && run.requestId ? `r:${run.requestId}` : run) : null)
  return {
    note({ run, spillId, plan, judge = null, mode = 'on' } = {}) {
      const k = keyOf(run); if (!k || typeof spillId !== 'string' || !spillId) return
      const rows = Array.isArray(plan) ? plan : []
      const spilled = rows.filter(row => row && typeof row === 'object' && row.action === 'spill_scratch' && Number.isInteger(row.start) && Number.isInteger(row.end)).map(row => ({ start: row.start, end: row.end }))
      if (!spilled.length) return
      let perRun = byRun.get(k)
      if (!perRun) {
        perRun = new Map()
        byRun.set(k, perRun)
        while (byRun.size > MAX_RUNS) byRun.delete(byRun.keys().next().value)
      }
      const entry = { spilled, judged: null, mode, reads: 0 }
      if (perRun.has(spillId)) perRun.delete(spillId)
      perRun.set(spillId, entry)
      while (perRun.size > MAX_SPILLS_PER_RUN_MAP) perRun.delete(perRun.keys().next().value)
      if (judge && typeof judge.then === 'function') {
        judge.then(result => {
          const judgedPlan = result?.shadow?.plan
          entry.judged = Array.isArray(judgedPlan) ? judgedPlan : null
        }, () => {})
      }
    },
    read({ run, sourceId, range = null } = {}) {
      if (typeof sourceId !== 'string' || !sourceId) return null
      const entry = byRun.get(keyOf(run))?.get(sourceId)
      if (!entry) return null
      const lo = Number.isInteger(range?.startLine) ? range.startLine : 1, hi = Number.isInteger(range?.endLine) ? range.endLine : Number.MAX_SAFE_INTEGER
      const hit = lo <= hi ? entry.spilled.filter(b => b.start <= hi && b.end >= lo) : []
      const judged = Array.isArray(entry.judged) ? entry.judged : []
      const verdict = b => { const j = judged.find(row => row && typeof row === 'object' && row.start === b.start && row.end === b.end && row.by === 'decision'); return !j ? 'unjudged' : j.action === 'inject_full' ? 'needed' : 'notNeeded' }
      entry.reads++
      const counts = { rereadBlocks: hit.length, rereadJudgedNotNeeded: hit.filter(b => verdict(b) === 'notNeeded').length, rereadJudgedNeeded: hit.filter(b => verdict(b) === 'needed').length,
        rereadUnjudged: hit.filter(b => verdict(b) === 'unjudged').length, spilledBlocks: entry.spilled.length, rereadWholeSpill: !range }
      try { calibrationLog?.record?.({ feature: 'working_memory', mode: entry.mode, judgments: [], attached: true, wm: { reread: counts } }) } catch { /* recording never changes a result */ }
      return counts
    },
  }
}

/** Counts read back from the fixed lines of a gated text: how many lines were left out, in how many collapsed and spilled runs. Numbers only. */
export function omissionCounts(text) {
  let linesOmitted = 0, collapsedRuns = 0, spilledRuns = 0
  if (typeof text !== 'string') return { linesOmitted, collapsedRuns, spilledRuns }
  for (const line of text.split('\n')) {
    const match = /^\[System: (\d+) lines of [a-z -]+ (omitted|spilled) \(lines \d+-\d+\)\./.exec(line)
    if (!match) continue
    const count = Number(match[1])
    if (!Number.isSafeInteger(count)) continue
    linesOmitted = Math.min(Number.MAX_SAFE_INTEGER, linesOmitted + count)
    if (match[2] === 'spilled') spilledRuns++; else collapsedRuns++
  }
  return { linesOmitted, collapsedRuns, spilledRuns }
}

/**
 * workingMemoryActivity({ answerId, tally }) → one activity row for the run's record: counts only, no tool name, no text.
 * tally: { results, linesOmitted, spilledResults }. Korean copy is a PROPOSAL pending the owner's approval.
 */
export function workingMemoryActivity({ answerId = '', tally = null } = {}) {
  const n = value => (Number.isSafeInteger(value) && value >= 0 ? value : 0)
  const results = n(tally?.results), lines = n(tally?.linesOmitted), spilled = n(tally?.spilledResults)
  const id = typeof answerId === 'string' ? answerId.slice(0, 80) : ''
  return { id: `working-memory:${id}`, kind: 'decisionContext', status: 'completed',
    title: `도구 결과 정리 · ${results}건 · ${lines.toLocaleString('en-US')}줄 생략${spilled ? ` · 다시 읽기 가능 ${spilled}건` : ''}`,
    detail: { workingMemory: { results, linesOmitted: lines, spilledResults: spilled } }, sourceRefs: [] }
}

/**
 * commandOutputHandoff({ output, exitCode?, goal?, paths?, spill?, limits? }) → { text, touched, tokensBefore, tokensAfter, spillId? }
 * The text a subjective model would receive when the system hands it a failed command's output to repair. No such hand-off is
 * wired today (the engine-command and Terminal-card judges only RECORD that they would repair); this is what one should use
 * instead of raw picked blocks: anchors verbatim (the command line, error lines with context, edited paths, the summary), every
 * omission stated as a fixed line with its line range, and a re-read pointer when `spill` can really store the output.
 * Code rules only; no Decision call. A small output is returned unchanged.
 */
export async function commandOutputHandoff({ output, exitCode = null, goal = '', paths = [], spill = null, limits = WM_LIMITS } = {}) {
  const gated = await gateToolOutput({ text: output, kind: 'terminal', exitCode, goal, paths, mode: 'on', enabled: true, rules: true, client: null, spill, limits })
  return { text: gated.text, touched: gated.touched, tokensBefore: gated.tokensBefore, tokensAfter: gated.tokensAfter, ...(gated.spillId ? { spillId: gated.spillId } : {}) }
}

// The advisory Decision judge. Never awaited by the tool result; it only writes a calibration record.
function adviseOnProse({ text, consumer, goal, paths, egress, decision, calibrationLog, limits }) {
  try {
    const mode = decision?.mode?.()
    if ((mode !== 'advisory' && mode !== 'on') || decision.configured?.() !== true || !decision.client?.decide) return null
    const kindEgress = WM_KINDS[consumer.kind].egress
    if (!kindEgress || egress?.allows?.(kindEgress) !== true) return null
    const { blocks } = enumerateBlockOptions(text, { kind: consumer.kind, paths, goal, canSpill: true, limits })
    const leftByRules = blocks.filter(block => block.options.length > 1 && ruleAction(block, consumer.kind) === 'inject_full').reduce((sum, block) => sum + block.tokens, 0)
    if (leftByRules < WM_JUDGE_MIN_TOKENS) return null
    const calibration = calibrationLog?.record ? { record: raw => calibrationLog.record({ ...raw, mode: 'advisory', attached: false }) } : null
    // mode 'advisory' in the gate: ask, record, change nothing, write nothing. The spill object only makes the option visible.
    // decision.judgeDesign: 'predicates' (default since cycle 11: content-quoting yes/no per block) or 'choice'; either way advisory only.
    return gateToolOutput({ text, kind: consumer.kind, goal, paths, mode: 'advisory', client: decision.client, egress, calibration, spill: { put: () => null }, limits, design: decision.judgeDesign === 'choice' ? 'choice' : 'predicates' })
      .then(result => ({ requests: result.requests, shadow: result.shadow ?? null, fallback: result.fallback ?? null }), () => null)
  } catch { return null }
}
