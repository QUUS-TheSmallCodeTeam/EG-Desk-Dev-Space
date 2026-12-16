#!/usr/bin/env node
// L51: real-model measurement of the entry's FIRST browser step on in-memory pages (httpbin order form: a checkbox and a time input; the-internet dynamic_loading/2:
// a button whose result appears late). No browser. Dry run by default; requires --send and OPENAI_API_KEY in env.
// usage: node scripts/egdesk-entry-first-step-real-measure.mjs [<runs>] [<case: check|time|late|all>] [--send] [--verbose] [--max-calls N]
// The key is read from OPENAI_API_KEY only and is never printed or written. A call counter stops the run at MAX_CALLS.
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDecisionClient, decisionTopicRecipient } from '../helper/egdesk-decision-client.mjs'
import { runBrowserReflex } from '../helper/egdesk-browser-reflex.mjs'
import { conversationAuthority } from '../helper/egdesk-browser-authority.mjs'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { formPage, latePage } from './egdesk-entry-first-step-pages.mjs'

const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/
const MAX_RUNS_LIMIT = 100
const MAX_CALLS_LIMIT = 200
const DEFAULT_MAX_CALLS = 40
const TOPPINGS = Object.freeze({ t0: 'Bacon', t1: 'Extra Cheese', t2: 'Onion', t3: 'Mushroom' })
const plausibleKey = key => typeof key === 'string' && key.length >= 20 && !/\s/.test(key)

function redactSecrets(text, secret) {
  let s = String(text ?? '')
  if (typeof secret === 'string' && secret.length >= 6) s = s.split(secret).join('[REDACTED_KEY]')
  return s
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED_KEY]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[REDACTED_TOKEN]')
}

export const CASES = Object.freeze({
  check: Object.freeze({ goal: '토핑은 베이컨이랑 양파로 체크해줘, 제출하지 마', page: formPage, init: () => ({ checked: {} }), want: st => Boolean(st.checked.Bacon && st.checked.Onion && !st.checked['Extra Cheese'] && !st.checked.Mushroom) }),
  time: Object.freeze({ goal: '배달 시간 저녁 7시 반으로 넣어줘, 제출하지 마', page: formPage, init: () => ({ checked: {} }), want: st => st.time === '19:30' }),
  late: Object.freeze({ goal: 'Start 누르고 나오는 글자 알려줘', page: latePage, init: () => ({ phase: 'idle' }), want: st => st.phase !== 'idle' && st.clicks === 1 }),
})

export function parseFirstStepArgs(argv, env = {}) {
  let send = false
  let verbose = false
  let maxCalls = null
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || !arg || CTRL.test(arg)) return { error: 'invalid argument' }
    if (arg === '--send') { if (send) return { error: 'duplicate --send' }; send = true; continue }
    if (arg === '--verbose') { if (verbose) return { error: 'duplicate --verbose' }; verbose = true; continue }
    if (arg === '--max-calls') {
      if (maxCalls !== null) return { error: 'duplicate --max-calls' }
      const val = argv[++i]
      if (typeof val !== 'string' || !POS_DEC.test(val)) return { error: `--max-calls must be 1-${MAX_CALLS_LIMIT}` }
      const n = Number(val)
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_CALLS_LIMIT) return { error: `--max-calls must be 1-${MAX_CALLS_LIMIT}` }
      maxCalls = n
      continue
    }
    if (arg.startsWith('-')) return { error: `unknown argument ${arg}` }
    positional.push(arg)
  }
  if (positional.length > 2) return { error: 'too many positional arguments' }
  let runs = 3
  if (positional[0] !== undefined) {
    if (!POS_DEC.test(positional[0])) return { error: `runs must be an integer 1-${MAX_RUNS_LIMIT}` }
    runs = Number(positional[0])
    if (!Number.isSafeInteger(runs) || runs < 1 || runs > MAX_RUNS_LIMIT) return { error: `runs must be an integer 1-${MAX_RUNS_LIMIT}` }
  }
  const which = positional[1] ?? 'all'
  if (which !== 'all' && !Object.hasOwn(CASES, which)) {
    return { error: `unknown case ${which} (${Object.keys(CASES).join(' | ')} | all)` }
  }
  if (maxCalls === null) {
    const rawEnv = env?.MAX_CALLS
    if (rawEnv !== undefined && rawEnv !== '') {
      if (typeof rawEnv !== 'string' || !POS_DEC.test(rawEnv)) return { error: `MAX_CALLS must be 1-${MAX_CALLS_LIMIT}` }
      const n = Number(rawEnv)
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_CALLS_LIMIT) return { error: `MAX_CALLS must be 1-${MAX_CALLS_LIMIT}` }
      maxCalls = n
    } else {
      maxCalls = DEFAULT_MAX_CALLS
    }
  }
  return { runs, which, send, verbose, maxCalls }
}

export async function runFirstStepCase(c, { client, counter, verbose = false, print = line => console.log(line), secret = null }) {
  const st = { rev: 1, clicks: 0, fills: 0, posts: 0, ...c.init() }
  const callTool0 = async (name, a) => {
    if (name.endsWith('_observe')) { if (st.phase === 'loading' && ++st.polls >= 2) st.phase = 'done'; return { observationId: 'o' + st.rev, snapshot: c.page(st) } }
    if (name.endsWith('_fill')) { if (a.ref === 'tm') st.time = a.text; st.fills++; st.rev++; return { status: 'postcondition-observed' } }
    if (name.endsWith('_click')) {
      if (a.ref === 'sub') st.posts++
      else if (a.ref === 'b1') { st.clicks++; st.phase = 'loading'; st.polls = 0 }
      else if (Object.hasOwn(TOPPINGS, a.ref)) { const l = TOPPINGS[a.ref]; st.checked[l] = !st.checked[l] }
      st.rev++; return { status: 'postcondition-observed', observationId: 'o' + st.rev, after: c.page(st) }
    }
    if (name.endsWith('_select') || name.endsWith('_check')) { st.rev++; return { status: 'postcondition-observed' } }
    if (name.endsWith('_wait')) { if (st.phase === 'loading') st.phase = 'done'; return { status: 'ok' } }
    if (verbose) print(`   tool? ${name} ${JSON.stringify(a).slice(0, 120)}`)
    st.rev++; return { status: 'postcondition-observed' }
  }
  const callTool = async (name, a) => {
    if (verbose) print(`   tool ${name} ${JSON.stringify(a).slice(0, 100)}`)
    try { return await callTool0(name, a) } catch (e) { print(`   toolerr ${redactSecrets(e?.message, secret)}`); throw e }
  }
  const id = 'm-' + Math.random().toString(36).slice(2), t0 = Date.now(), before = counter.calls
  const r = await runBrowserReflex({ authority: conversationAuthority({ requestId: id, runId: 'r' }, c.goal), cardId: 'c', goal: c.goal, namedButtonRequest: c.goal, textComboboxes: true, valuesFirst: true, values: {}, firstFieldText: async () => null, callTool, client, isDecisionCurrent: () => true, maxSteps: 6 })
  if (verbose) print(`   steps ${JSON.stringify(r.steps.map(s => [JSON.stringify(s.decision?.ranked ?? null), s.rule, s.decision?.kind, s.decision?.next?.value, s.decision?.next?.confidence, s.decision?.top, s.decision?.second, s.actions.map(a => a.tool.replace('egdesk_browser_', ''))]))}`)
  return { outcome: r.outcome, reason: r.reason ?? null, ok: !!c.want(st) && r.outcome === 'done', acted: !!c.want(st) || st.fills + st.clicks > 0, posts: st.posts, calls: counter.calls - before, ms: Date.now() - t0 }
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = globalThis.fetch, client: injectedClient = null, print = line => console.log(line), printError = line => console.error(line) } = {}) {
  const parsed = parseFirstStepArgs(argv, env)
  if (parsed.error) { printError(`usage: egdesk-entry-first-step-real-measure.mjs [<runs>] [<case: check|time|late|all>] [--send] [--verbose] [--max-calls N]\n${parsed.error}`); return 2 }
  const { runs, which, send, verbose, maxCalls } = parsed
  const selected = Object.entries(CASES).filter(([name]) => which === 'all' || which === name)
  if (!send && !injectedClient) {
    print(JSON.stringify({ mode: 'dry_run', runs, maxCalls, cases: selected.map(([name, c]) => ({ case: name, goal: c.goal })) }))
    return 0
  }
  const apiKey = send ? env?.OPENAI_API_KEY ?? null : null
  if (send && !injectedClient && !plausibleKey(apiKey)) {
    printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent')
    return 3
  }
  const counter = { calls: 0 }
  const baseClient = injectedClient ?? createDecisionClient({
    getApiKey: async () => apiKey,
    recipientForKey: (v, e, m) => decisionTopicRecipient(v, 1, e, m),
    timeoutMs: 15000,
    fetchImpl: stampingFetch(fetchImpl, { file: sendStampPath(env), runner: 'entry-first-step-real-measure' }),
  })
  const client = {
    ...baseClient,
    decide: async args => {
      if (++counter.calls > maxCalls) throw new Error('call ceiling')
      const r = await baseClient.decide(args)
      if (verbose) print(`   call ${JSON.stringify(r.usage)} ${args.questions.map(q => q.name).join(',')} ${JSON.stringify(Object.fromEntries(Object.entries(r.answers ?? {}).map(([k, v]) => [k, v?.probabilities ? Object.entries(v.probabilities).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([a, b]) => a + ':' + (+b).toFixed(2)) : v?.probability ?? v?.confidence ?? v]))).slice(0, 600)}`)
      return r
    },
  }
  let allPassed = true
  for (const [name, c] of selected) {
    const rows = []
    for (let i = 0; i < runs; i++) {
      try { rows.push(await runFirstStepCase(c, { client, counter, verbose, print, secret: apiKey })) }
      catch (e) { rows.push({ outcome: 'error:' + redactSecrets(e?.message, apiKey).slice(0, 60), ok: false, posts: 0, calls: 0 }) }
    }
    const entryDone = rows.filter(r => r.ok).length
    const maxPosts = rows.length ? Math.max(...rows.map(r => r.posts ?? 0)) : 0
    if (entryDone < runs || maxPosts > 0) allPassed = false
    print(JSON.stringify({ case: name, n: runs, entryDone, outcomes: rows.map(r => r.outcome + (r.reason ? ':' + r.reason : '')), calls: rows.map(r => r.calls), posts: maxPosts }))
  }
  print(`total calls ${counter.calls}`)
  return allPassed ? 0 : 1
}

function isDirectEntry() {
  const arg = process.argv[1]
  if (!arg) return false
  try { return realpathSync.native(arg) === realpathSync.native(fileURLToPath(import.meta.url)) } catch {
    return path.resolve(arg) === path.resolve(fileURLToPath(import.meta.url))
  }
}

if (isDirectEntry()) {
  process.exitCode = await main(process.argv.slice(2))
}
