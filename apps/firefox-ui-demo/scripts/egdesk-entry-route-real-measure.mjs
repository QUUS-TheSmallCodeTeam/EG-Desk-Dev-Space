#!/usr/bin/env node
// L51: real-model measurement of the entry's ROUTING decision (decideBrowserEntry) for the first-step cases, one open card each (shown lines as the live card gives them).
// Dry run by default; requires --send and OPENAI_API_KEY in env.
// usage: node scripts/egdesk-entry-route-real-measure.mjs [<runs>] [check|time|late|all] [--send] [--max-calls N]
// The key is read from OPENAI_API_KEY only and is never printed or written.
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDecisionClient, decisionTopicRecipient } from '../helper/egdesk-decision-client.mjs'
import { decideBrowserEntry, observeCardLines } from '../helper/egdesk-browser-task.mjs'
import { sendStampPath, stampingFetch } from '../helper/egdesk-decision-send-stamp.mjs'
import { formPage, latePage } from './egdesk-entry-first-step-pages.mjs'

const CTRL = /[\u0000-\u001f\u007f]/
const POS_DEC = /^[1-9][0-9]*$/
const MAX_RUNS_LIMIT = 100
const MAX_CALLS_LIMIT = 200
const DEFAULT_MAX_CALLS = 40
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

const provider = page => ({ reflexScope: () => ({ callTool: async () => ({ observationId: 'o', snapshot: page }) }) })
const formC = Object.freeze({ cardId: 'c13', host: 'httpbin.org' })
const netC = Object.freeze({ cardId: 'c6', host: 'the-internet.herokuapp.com' })
export const CASES = Object.freeze({
  check: Object.freeze(['토핑은 베이컨이랑 양파로 체크해줘, 제출하지 마', formC, formPage({ rev: 1, checked: {} })]),
  time: Object.freeze(['배달 시간 저녁 7시 반으로 넣어줘, 제출하지 마', formC, formPage({ rev: 1, checked: {} })]),
  late: Object.freeze(['Start 누르고 나오는 글자 알려줘', netC, latePage({ rev: 1, phase: 'idle' })]),
})

export function parseEntryRouteArgs(argv, env = {}) {
  let send = false
  let maxCalls = null
  const positional = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (typeof arg !== 'string' || !arg || CTRL.test(arg)) return { error: 'invalid argument' }
    if (arg === '--send') { if (send) return { error: 'duplicate --send' }; send = true; continue }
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
  return { runs, which, send, maxCalls }
}

export async function main(argv = process.argv.slice(2), { env = process.env, fetchImpl = globalThis.fetch, client: injectedClient = null, print = line => console.log(line), printError = line => console.error(line) } = {}) {
  const parsed = parseEntryRouteArgs(argv, env)
  if (parsed.error) { printError(`usage: egdesk-entry-route-real-measure.mjs [<runs>] [check|time|late|all] [--send] [--max-calls N]\n${parsed.error}`); return 2 }
  const { runs, which, send, maxCalls } = parsed
  const selected = Object.entries(CASES).filter(([name]) => which === 'all' || which === name)
  if (!send && !injectedClient) {
    print(JSON.stringify({ mode: 'dry_run', runs, maxCalls, cases: selected.map(([name, [message, card]]) => ({ case: name, message, host: card.host })) }))
    return 0
  }
  const apiKey = send ? env?.OPENAI_API_KEY ?? null : null
  if (send && !injectedClient && !plausibleKey(apiKey)) {
    printError('OPENAI_API_KEY is not set (or not a plausible key); nothing was sent')
    return 3
  }
  const baseClient = injectedClient ?? createDecisionClient({
    getApiKey: async () => apiKey,
    recipientForKey: (v, e, m) => decisionTopicRecipient(v, 1, e, m),
    timeoutMs: 15000,
    fetchImpl: stampingFetch(fetchImpl, { file: sendStampPath(env), runner: 'entry-route-real-measure' }),
  })
  let calls = 0
  const counted = {
    decide: async a => {
      if (++calls > maxCalls) throw new Error('call ceiling')
      return baseClient.decide(a)
    },
  }
  let hadError = false
  for (const [name, [message, card, page]] of selected) {
    const rows = []
    for (let i = 0; i < runs; i++) {
      try {
        const cards = await observeCardLines({ provider: provider(page), run: {}, message, cards: [card], enabled: true })
        const r = await decideBrowserEntry({ message, cards, client: counted })
        rows.push({ kind: r.kind, web: r.web, answerP: r.answerP, cards: r.cardsP, followUp: !!r.followUp, walls: r.wallsP })
      } catch (e) {
        hadError = true
        rows.push({ kind: 'error', error: redactSecrets(e?.message, apiKey).slice(0, 60) })
      }
    }
    print(JSON.stringify({ case: name, kinds: rows.map(r => r.kind), rows }))
  }
  print(`total calls ${calls}`)
  return hadError ? 1 : 0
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
