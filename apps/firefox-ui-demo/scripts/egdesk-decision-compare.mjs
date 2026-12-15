#!/usr/bin/env node
// Round l (L107): decision-model comparison, CLI. A development tool; the app does not use it. Logic: helper/egdesk-decision-compare.mjs.
//   node scripts/egdesk-decision-compare.mjs --dry [--out r.json]                      # builds the requests, sends nothing, needs no key
//   node scripts/egdesk-decision-compare.mjs --providers openai,gemini --max-calls 200 --out r.json     # REAL calls (Main, with keys)
// Options: --providers a,b (default openai,gemini; one without a key is skipped and named)  --variants orig,rev,rot (>= 2, option orders)
//   --max-calls N (default 200)  --only S2,S5a (scenario ids)  --scenarios file.json (replaces the scenario list/answer table)
//   --thresholds file.json ({ "gemini": { "transition": 0.7 } }; per-provider overrides of the thresholds). Without it each built-in provider uses
//     its own table from egdesk-decision-provider-fallback.mjs (PROVIDER_SETTINGS; L110); with it the file's entries replace that table for the named provider
//   --threshold <provider>=<v>[,<v>...] (L150: e.g. openai=0.9,0.8,0.7; one column per value named openai@0.80 whose every probability bar is that value, margin unchanged; columns share the model answers, so extra columns add few calls; a value may be a provider name: openai=gemini,openai,0.8 gives openai@gemini (Gemini's whole table, margin included), openai@openai (the app's own table), openai@0.80 (L155); a summary line per column follows the table: answered, right of answered, wrong suggestions)
//   --timeout-ms N (default 10000, no retries)  --pause-ms N (wait between calls of a rate-limited free key)  --graph file.json (default: the shipped seed)
//   --rpm N (L175: at most N real sends per provider in any 60 s, retries included; without it no limit, as before). Every real call of the frame (all tasks and --live-screen) waits out rate_limited / 429 / RESOURCE_EXHAUSTED (5 s, 15 s, 45 s; Retry-After wins) and is sent again; a case still failing after that is 'not_judged': counted apart, left out of the right-answer / recall denominators, and shown in the table and summary line
//   --live-partial (L148: the three sentences P1 P2 P3 on --graph (the work seed graph); P1 memory 64GB and P3 rack-only must propose no completion, P2 must; --combos q,q-ps,q-sq-ps compares without / with EGDESK_MEMBRAIN_PARTIAL_STEP)
//   --live-change (L149: the four sentences M1..M4 asked as planFact on --graph (the work seed graph); M1 memory 64GB must be a fact about RAM, M2 disk 2TB about Disk, M3/M4 no fact; --combos facts,facts-change compares without / with EGDESK_MEMBRAIN_CHANGE_FACT)
//   --live (L130: the eight measured sentences L1..L8, L5..L8 are guards instead of S1..S6; use with --graph <the graph a conversation made>; --scenarios still replaces the list)
//   --live-facts (L138: the five fact-memo sentences F1..F5 asked as planFact on --graph; F3 'server rack 120만' must be a fact, F4/F5 guards; combine with --live for both lists;
//     --combos facts,facts-targets compares the target candidate list without / with EGDESK_MEMBRAIN_FACT_TARGETS)
//   --live-create (L143: the five create-judgment sentences C1..C5 asked as planCreate (statement + subject questions) on --graph (the work seed graph); the table shows statement and subject value and confidence;
//     --combos default,subject-detail,ctx-subject-detail compares the subject options without / with EGDESK_MEMBRAIN_SUBJECT_DETAIL (ctx = earlier messages as context); combine with --live / --live-facts for more lists)
//   --recent file.json (an array of the person's earlier messages, sent as context by the ctx combinations; with --live and none given: the two measured ones)
//   --combos all|all-q|default,rich,ctx,rich-ctx,q,rich-q,ctx-q,rich-ctx-q (L134: q = EGDESK_MEMBRAIN_PLAN_QUESTION; all = the four L130 ones, all-q = all eight; L130: every provider asked once per flag combination, each a column named <provider>[-rich][-ctx]:
//     rich = EGDESK_MEMBRAIN_PLAN_SUMMARY, ctx = EGDESK_MEMBRAIN_RECENT_CONTEXT; the estimate and the cap count all columns)
//   (L144: --live-dropped = the dropped-question sentences R1 R2 of a present state (asked on --graph, subject company-server); combos replace, q-sq-replace = EGDESK_MEMBRAIN_REPLACE (branch options + inside question; default = the flat list); the judgment table also shows each part/dropped question top 3 options with probabilities (선택지 줄)
//   (L142: sq = EGDESK_MEMBRAIN_STRUCTURE_QUESTION, the part/replacement questions of a plan change; --combos q,q-sq compares them; combos sq, q-sq, rich-q-sq, ctx-q-sq, rich-ctx-q-sq are not part of all/all-q;
//     the sentence table then also shows a '<id>/<order> 구조' line with the part the model picked and its confidence)
//   --live-screen --screen-eval <jsonl> --screen-map <json> [--snapshot <json>] [--db <json>] (L171: the screen -> code -> data walk of planScreenContext on an evaluation set: one JSON per line {id, text, area, elements[], code[{file,symbol}], data[{endpoint,module,table}], needsRuntime};
//     --screen-map = the file of scripts/egdesk-screen-map.mjs --out; --snapshot = a GET /v1/screen/snapshot body or its .snapshot; --db = a GET /v1/introspect/db body; the table shows area hit, element/file/table recall and precision, steps and time; --only picks case ids; --dry sends nothing)
//   --screen-code-area (L219, with --live-screen: the code step also offers the picked area's files that several elements point at; with no element picked it still runs; no more requests than before)
//   --screen-two-step (L217, with --live-screen: the walk's first step picks a source file, a second step the screen area inside it; one more request per case, worst case 4)
//   --provider-module file.mjs (repeatable; exports createCompareProvider({ env, readKey, fetchImpl }) → { name, client, thresholds? } | null)
// Keys (values are never printed or written): env OPENAI_API_KEY / GEMINI_API_KEY (or GOOGLE_API_KEY); --key-file <provider>=<path> (a JSON with apiKey,
//   or a line NAME=value); --data-dir <EG-Desk data dir> (reads its egdesk-decision-credential[-gemini].json, read only).
// Exit: 0 done, 2 usage, 3 no provider usable (nothing sent), 4 the call cap stopped some groups.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createDecisionClient, DECISION_PROVIDERS } from '../helper/egdesk-decision-client.mjs'
import { DECISION_CREDENTIAL_FILE, GEMINI_DECISION_CREDENTIAL_FILE, validDecisionApiKey } from '../helper/egdesk-decision-credential.mjs'
import { PROVIDER_SETTINGS, providerThresholds } from '../helper/egdesk-decision-provider-fallback.mjs'
import { COMPARE_SCENARIOS, LIVE_CREATE_SCENARIOS, LIVE_DROPPED_SCENARIOS, LIVE_CHANGE_CONV_SCENARIOS, LIVE_CHANGE_SCENARIOS, LIVE_FACT_SCENARIOS, LIVE_PARTIAL_SCENARIOS, LIVE_RECENT, LIVE_SCENARIOS } from '../helper/egdesk-decision-compare-scenarios.mjs'
import { DEFAULT_COMPARE_TIMEOUT_MS, DEFAULT_MAX_CALLS, assertCompareProvider, assertNoSecrets, computeMetrics, dryRun, dryScreenEval, estimateCalls, expandCombos, expandThresholds, formatMetricsTable, formatScenarioTable, formatScreenTable, metricsScreen, parseCombos, parseThresholdOption, parseVariants, runComparison, runScreenEval } from '../helper/egdesk-decision-compare.mjs'

const KEY_ENV = Object.freeze({ openai: ['OPENAI_API_KEY'], gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] })
const CREDENTIAL_FILES = Object.freeze({ openai: DECISION_CREDENTIAL_FILE, gemini: GEMINI_DECISION_CREDENTIAL_FILE })
const SEED_GRAPH = new URL('../overlay/resources/ontology/graph.json', import.meta.url)
const FLAGS = new Set(['--dry', '--json', '--live', '--live-facts', '--live-create', '--live-dropped', '--live-partial', '--live-change', '--live-change-conv', '--live-screen', '--screen-two-step', '--screen-code-area'])
const VALUE_OPTIONS = new Set(['--providers', '--variants', '--max-calls', '--only', '--scenarios', '--thresholds', '--threshold', '--timeout-ms', '--pause-ms', '--rpm', '--graph', '--provider-module', '--recent', '--combos', '--key-file', '--data-dir', '--out', '--screen-eval', '--screen-map', '--snapshot', '--db'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SECRET_ENV_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)$/i

class Usage extends Error {}

function hasForbiddenKey(value, depth = 0) {
  if (!value || typeof value !== 'object') return false
  if (depth > 32) return true
  if (Array.isArray(value)) return value.some(item => hasForbiddenKey(item, depth + 1))
  return Object.keys(value).some(key => FORBIDDEN_KEYS.has(key) || hasForbiddenKey(value[key], depth + 1))
}

function assertCleanJson(value, label) {
  if (hasForbiddenKey(value)) throw new Error(`${label} contains a forbidden prototype key`)
  return value
}

function readRegularNoFollowText(file) {
  if (typeof file !== 'string' || !file || file.includes('\0')) throw new Error('invalid file path')
  const stat = fs.lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`refusing symlink or non-regular file: ${file}`)
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
  try {
    const fstat = fs.fstatSync(fd)
    if (!fstat.isFile()) throw new Error(`refusing non-regular file: ${file}`)
    return fs.readFileSync(fd, 'utf8')
  } finally { fs.closeSync(fd) }
}

function writeRegularNoFollowText(file, text) {
  if (typeof file !== 'string' || !file || file.includes('\0')) throw new Error('invalid output path')
  try {
    const stat = fs.lstatSync(file)
    if (stat.isSymbolicLink() || stat.isDirectory()) throw new Error(`refusing to overwrite symlink or directory: ${file}`)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0)
  const fd = fs.openSync(file, flags, 0o600)
  try {
    const fstat = fs.fstatSync(fd)
    if (!fstat.isFile()) throw new Error(`refusing non-regular output target: ${file}`)
    fs.writeFileSync(fd, text, 'utf8')
  } finally { fs.closeSync(fd) }
}

function collectEnvSecrets(env) {
  const found = new Set()
  if (!env || typeof env !== 'object') return []
  for (const vars of Object.values(KEY_ENV)) {
    for (const key of vars) {
      const val = typeof env[key] === 'string' ? env[key].trim() : ''
      if (val.length >= 8) found.add(val)
    }
  }
  for (const [key, raw] of Object.entries(env)) {
    if (!SECRET_ENV_NAME.test(key) || typeof raw !== 'string') continue
    const val = raw.trim()
    if (val.length >= 8) found.add(val)
  }
  return [...found]
}

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function parseArgs(argv) {
  const opts = { dry: false, json: false, keyFiles: {}, providerModules: [], thresholdTexts: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (FLAGS.has(a)) { opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true; continue }
    if (!VALUE_OPTIONS.has(a)) throw new Usage(`unknown option ${a}`)
    const v = argv[++i]
    if (typeof v !== 'string' || !v.trim() || v.startsWith('--') || v.includes('\0')) throw new Usage(`${a} needs a value`)
    if (a === '--key-file') {
      const m = /^([a-z][a-z0-9_-]*)=(.+)$/.exec(v)
      if (!m || FORBIDDEN_KEYS.has(m[1]) || !m[2].trim()) throw new Usage('--key-file needs <provider>=<path>')
      opts.keyFiles[m[1]] = m[2]
    }
    else if (a === '--threshold') opts.thresholdTexts.push(v)
    else if (a === '--provider-module') opts.providerModules.push(v)
    else opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v
  }
  const int = (name, fallback, min) => {
    if (opts[name] === undefined) return fallback
    const raw = String(opts[name])
    if (!/^(?:0|[1-9]\d*)$/.test(raw)) throw new Usage(`--${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)} must be an integer >= ${min}`)
    const n = Number(raw)
    if (!Number.isSafeInteger(n) || n < min) throw new Usage(`--${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)} must be an integer >= ${min}`)
    return n
  }
  opts.maxCalls = int('maxCalls', DEFAULT_MAX_CALLS, 1)
  opts.timeoutMs = int('timeoutMs', DEFAULT_COMPARE_TIMEOUT_MS, 1)
  opts.pauseMs = int('pauseMs', 0, 0)
  opts.rpm = int('rpm', undefined, 1)
  try { opts.variantList = parseVariants(opts.variants) } catch (e) { throw new Usage(e.message) }
  try { opts.comboList = opts.combos === undefined ? null : parseCombos(opts.combos) } catch (e) { throw new Usage(e.message) }
  try { opts.thresholdMap = opts.thresholdTexts.length ? parseThresholdOption(opts.thresholdTexts) : null } catch (e) { throw new Usage(e.message) }
  opts.providerNames = String(opts.providers ?? 'openai,gemini').split(',').map(s => s.trim()).filter(Boolean)
  if (opts.providerNames.some(name => FORBIDDEN_KEYS.has(name))) throw new Usage('forbidden provider name')
  opts.onlyList = opts.only !== undefined ? opts.only.split(',').map(s => s.trim()).filter(Boolean) : null
  if (opts.only !== undefined && !opts.onlyList.length) throw new Usage('--only needs at least one scenario id')
  return opts
}

/** The key of a provider and where it came from (a word, never the value): env, key file, or the data dir's credential file. */
export function readProviderKey(name, { env = process.env, keyFiles = {}, dataDir = null, readFile } = {}) {
  if (typeof name !== 'string' || !name || FORBIDDEN_KEYS.has(name)) return null
  const reader = typeof readFile === 'function' ? readFile : readRegularNoFollowText
  const envVars = Object.hasOwn(KEY_ENV, name) ? KEY_ENV[name] : []
  for (const variable of envVars) { const v = String(env?.[variable] ?? '').trim(); if (validDecisionApiKey(v)) return { key: v, source: `env ${variable}` } }
  const fromText = text => {
    try { const j = JSON.parse(text); if (j && typeof j === 'object' && !Array.isArray(j) && Object.hasOwn(j, 'apiKey') && validDecisionApiKey(j.apiKey)) return j.apiKey } catch {}
    const m = /^\s*(?:export\s+)?[A-Z][A-Z0-9_]*(?:KEY|TOKEN)=['"]?(\S+?)['"]?\s*$/m.exec(text)
    return m && validDecisionApiKey(m[1]) ? m[1] : null
  }
  const tryFile = (file, label) => { try { const k = fromText(reader(file)); return k ? { key: k, source: label } : null } catch { return null } }
  if (keyFiles && typeof keyFiles === 'object' && Object.hasOwn(keyFiles, name) && typeof keyFiles[name] === 'string' && keyFiles[name]) {
    const hit = tryFile(path.resolve(keyFiles[name]), 'key file')
    if (hit) return hit
  }
  if (typeof dataDir === 'string' && dataDir && !dataDir.includes('\0') && Object.hasOwn(CREDENTIAL_FILES, name)) {
    const resolvedDir = path.resolve(dataDir)
    if (typeof readFile !== 'function') {
      try {
        const dirStat = fs.lstatSync(resolvedDir)
        if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null
      } catch { return null }
    }
    const hit = tryFile(path.join(resolvedDir, CREDENTIAL_FILES[name]), 'data dir credential file')
    if (hit) return hit
  }
  return null
}

export async function buildProviders(opts, { env = process.env, fetchImpl = globalThis.fetch, readFile, importModule } = {}) {
  const reader = typeof readFile === 'function' ? readFile : readRegularNoFollowText
  const loader = typeof importModule === 'function' ? importModule : file => {
    const resolved = path.resolve(file)
    const stat = fs.lstatSync(resolved)
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`refusing symlink or non-regular provider module: ${file}`)
    return import(pathToFileURL(resolved).href)
  }
  const thresholds = opts.thresholds
    ? assertCleanJson(JSON.parse(reader(path.resolve(opts.thresholds))), '--thresholds')
    : Object.fromEntries(Object.keys(PROVIDER_SETTINGS).map(name => [name, providerThresholds(name)]))
  if (!thresholds || typeof thresholds !== 'object' || Array.isArray(thresholds)) {
    throw new Error('--thresholds must hold a JSON object')
  }
  const providers = [], skipped = [], secrets = collectEnvSecrets(env)
  const addSecret = value => { if (typeof value === 'string' && value.length >= 8 && !secrets.includes(value)) secrets.push(value) }
  const readKey = name => { const found = readProviderKey(name, { env, keyFiles: opts.keyFiles, dataDir: opts.dataDir, readFile }); if (found) addSecret(found.key); return found }
  for (const name of opts.providerNames) {
    if (!Object.hasOwn(DECISION_PROVIDERS, name)) { skipped.push({ name, reason: 'not a built-in provider (use --provider-module)' }); continue }
    const found = readKey(name)
    if (!found) { skipped.push({ name, reason: 'no key found' }); continue }
    providers.push(assertCompareProvider({ name, keySource: found.source, thresholds: Object.hasOwn(thresholds, name) ? thresholds[name] : undefined,
      client: createDecisionClient({ getApiKey: () => found.key, provider: name, fetchImpl, timeoutMs: opts.timeoutMs }) }))
  }
  for (const file of opts.providerModules) {
    const mod = await loader(file)
    const made = typeof mod.createCompareProvider === 'function' ? await mod.createCompareProvider({ env, readKey: n => readKey(n)?.key ?? null, fetchImpl }) : null
    if (!made) { skipped.push({ name: path.basename(file), reason: 'module made no provider (key or address missing)' }); continue }
    if (FORBIDDEN_KEYS.has(made.name)) throw new Error('provider module returned forbidden provider name')
    providers.push(assertCompareProvider({ ...made, thresholds: made.thresholds ?? (Object.hasOwn(thresholds, made.name) ? thresholds[made.name] : undefined) }))
  }
  return { providers, skipped, secrets }
}

/** The inputs of --live-screen: cases (jsonl, --only filters ids), the static map, an optional snapshot (a body or its .snapshot) and database description. Throws a plain Error naming the file. */
export function loadScreenInputs(opts, { read = readRegularNoFollowText } = {}) {
  const json = (file, what) => {
    try { return assertCleanJson(JSON.parse(read(path.resolve(file))), what) }
    catch { throw new Error(`${what} is not readable JSON (${file})`) }
  }
  let cases
  try { cases = read(path.resolve(opts.screenEval)).split('\n').filter(l => l.trim()).map(l => assertCleanJson(JSON.parse(l), '--screen-eval')) }
  catch { throw new Error(`--screen-eval is not readable JSON lines (${opts.screenEval})`) }
  cases = cases.filter(c => c && typeof c === 'object' && !Array.isArray(c) && typeof c.id === 'string' && typeof c.text === 'string' && (!opts.onlyList || opts.onlyList.includes(c.id)))
  if (!cases.length) throw new Error('no usable case (each line needs id and text)')
  const map = json(opts.screenMap, '--screen-map')
  if (!map || typeof map !== 'object' || Array.isArray(map) || !Array.isArray(map.elements)) throw new Error('--screen-map has no elements (use scripts/egdesk-screen-map.mjs --out)')
  const snap = opts.snapshot ? json(opts.snapshot, '--snapshot') : null
  const db = opts.db ? json(opts.db, '--db') : null
  return { cases, map, snapshot: snap?.snapshot ?? snap, db }
}

export async function runScreenTask({ opts, screen, env, fetchImpl, readFile, importModule, print, printError }) {
  const envSecrets = collectEnvSecrets(env)
  const emit = (value, secrets) => { const text = assertNoSecrets(JSON.stringify(value, null, 2), secrets); if (opts.out) writeRegularNoFollowText(path.resolve(opts.out), `${text}\n`); return text }
  if (opts.dry) {
    const result = await dryScreenEval({ ...screen, ...(opts.screenTwoStep ? { twoStep: true } : {}), ...(opts.screenCodeArea ? { areaCode: true } : {}) })
    const text = emit(result, envSecrets)
    if (opts.json) print(text)
    else { print(assertNoSecrets(`dry: nothing was sent. ${result.cases} cases, ${result.requests} requests built (one per step); expected ${result.estimate.expected} calls per provider, worst case ${result.estimate.max}; cap ${opts.maxCalls}`, envSecrets))
      for (const c of result.byCase) print(assertNoSecrets(`  ${c.case}: ${c.status}; choices offered per step: area ${c.options.area ?? '-'}, element ${c.options.element ?? '-'}, code/data ${c.options.code_data ?? '-'}`, envSecrets)) }
    return 0
  }
  const built = await buildProviders(opts, { env, fetchImpl, readFile, importModule })
  for (const s of built.skipped) printError(assertNoSecrets(`skipped ${s.name}: ${s.reason}`, built.secrets))
  if (!built.providers.length) { printError('no usable provider: nothing was sent'); return 3 }
  printError(assertNoSecrets(`sending: ${built.providers.map(p => p.name).join(', ')}; ${screen.cases.length} cases, worst case ${screen.cases.length * (opts.screenTwoStep ? 4 : 3) * built.providers.length} calls, cap ${opts.maxCalls}`, built.secrets))
  const run = await runScreenEval({ providers: built.providers, cases: screen.cases, map: screen.map, snapshot: screen.snapshot, db: screen.db, maxCalls: opts.maxCalls, timeoutMs: opts.timeoutMs, ...(opts.screenTwoStep ? { twoStep: true } : {}), ...(opts.screenCodeArea ? { areaCode: true } : {}), ...(opts.rpm ? { rpm: opts.rpm } : {}) })
  const metrics = metricsScreen(run)
  const text = emit({ metrics, skipped: built.skipped, run }, built.secrets)
  if (opts.json) print(text)
  else for (const line of assertNoSecrets(formatScreenTable(metrics).join('\n'), built.secrets).split('\n')) print(line)
  return run.capped ? 4 : 0
}

export async function main(argv, { env = process.env, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), readFile, importModule } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) {
    if (!(error instanceof Usage)) throw error
    printError(`${error.message}\nusage: egdesk-decision-compare.mjs [--dry] [--providers openai,gemini] [--max-calls 200] [--variants orig,rev,rot] [--only ids] [--out file] (see the header of this file)`)
    return 2
  }
  const reader = typeof readFile === 'function' ? readFile : readRegularNoFollowText
  let screen = null
  if (opts.liveScreen) {
    if (!opts.screenEval || !opts.screenMap) { printError('--live-screen needs --screen-eval <jsonl> and --screen-map <json>'); return 2 }
    try { screen = loadScreenInputs(opts, { read: reader }) } catch (error) { printError(`--live-screen: ${error.message}`); return 2 }
  }
  const graph = opts.graph
    ? assertCleanJson(JSON.parse(reader(path.resolve(opts.graph))), '--graph')
    : JSON.parse(fs.readFileSync(SEED_GRAPH, 'utf8'))
  const scenarios = opts.scenarios ? assertCleanJson(JSON.parse(reader(path.resolve(opts.scenarios))), '--scenarios') : opts.live || opts.liveFacts || opts.liveCreate || opts.liveDropped || opts.livePartial || opts.liveChange || opts.liveChangeConv ? [...(opts.live ? LIVE_SCENARIOS : []), ...(opts.liveFacts ? LIVE_FACT_SCENARIOS : []), ...(opts.liveCreate ? LIVE_CREATE_SCENARIOS : []), ...(opts.liveDropped ? LIVE_DROPPED_SCENARIOS : []), ...(opts.livePartial ? LIVE_PARTIAL_SCENARIOS : []), ...(opts.liveChange ? LIVE_CHANGE_SCENARIOS : []), ...(opts.liveChangeConv ? LIVE_CHANGE_CONV_SCENARIOS : [])] : COMPARE_SCENARIOS
  if (!Array.isArray(scenarios)) { printError('--scenarios file must hold a JSON array'); return 2 }
  const recent = opts.recent ? assertCleanJson(JSON.parse(reader(path.resolve(opts.recent))), '--recent') : (opts.live || opts.liveCreate || opts.livePartial) && opts.comboList ? [...LIVE_RECENT] : []
  if (!Array.isArray(recent)) { printError('--recent file must hold a JSON array of strings'); return 2 }
  if (screen) return runScreenTask({ opts, screen, env, fetchImpl, readFile, importModule, print, printError })
  const common = { graph, scenarios, variants: opts.variantList, only: opts.onlyList }
  const envSecrets = collectEnvSecrets(env)
  const emit = (value, secrets) => {
    const text = assertNoSecrets(JSON.stringify(value, null, 2), secrets)
    if (opts.out) writeRegularNoFollowText(path.resolve(opts.out), `${text}\n`)
    return text
  }
  if (opts.dry) {
    const result = await dryRun({ ...common, providerNames: opts.providerNames, combos: opts.comboList, recent, thresholdColumns: Math.max(1, ...[...(opts.thresholdMap?.values() ?? [])].map(v => v.length)) })
    const text = emit(result, envSecrets)
    const e = result.estimate
    if (opts.json) print(text)
    else {
      print(`dry: nothing was sent. ${result.byGroup.length} (sentence, question kind, order) groups; requests built per provider: ${result.requestsBuiltPerProvider}`)
      print(`estimate for ${opts.providerNames.length} provider(s): expected ${e.total.expected} calls, worst case ${e.total.max}; cap ${opts.maxCalls}${e.total.max > opts.maxCalls ? ' (worst case passes the cap: a group is skipped rather than sent over it)' : ''}`)
      // L147: the create subject question as sent, once per combination (first create group of each): the option list and descriptions
      const seen = new Set()
      for (const g of result.byGroup) if (g.subjectQuestion?.length && !seen.has(g.combo ?? '')) { seen.add(g.combo ?? ''); for (const q of g.subjectQuestion) { print(assertNoSecrets(`[${g.combo ?? 'default'}] subject question: ${q.question}`, envSecrets)); for (const o of q.options) print(assertNoSecrets(`  - ${o.value}: ${o.description ?? ''}`, envSecrets)) } }
    }
    return 0
  }
  const built = await buildProviders(opts, { env, fetchImpl, readFile, importModule })
  const { skipped, secrets } = built
  const barProviders = expandThresholds(built.providers, opts.thresholdMap)
  const providers = opts.comboList ? expandCombos(barProviders, { combos: opts.comboList, recent })
    : recent.length ? barProviders.map(p => ({ ...p, recent })) : barProviders // --recent alone: every provider sends the earlier messages
  for (const s of skipped) printError(assertNoSecrets(`skipped ${s.name}: ${s.reason}`, secrets))
  if (!providers.length) { printError('no usable provider: nothing was sent'); return 3 }
  if (providers.length < 2 && !opts.comboList) printError('only one provider: agreement between providers cannot be computed')
  // columns that differ only by bar share answers: expected counts the providers without the bar columns; the worst case counts every column
  const baseCount = opts.thresholdMap ? new Set(providers.map(p => p.name.replace(new RegExp(`@(\\d\\.\\d\\d|${Object.keys(PROVIDER_SETTINGS).map(escapeRegex).join('|')})`), ''))).size : providers.length
  const estimate = estimateCalls({ scenarios, variants: opts.variantList, providers: baseCount, columns: providers.length, only: opts.onlyList })
  printError(assertNoSecrets(`sending: ${providers.map(p => p.name).join(', ')}; expected ${estimate.total.expected} calls, worst case ${estimate.total.max}, cap ${opts.maxCalls}`, secrets))
  const run = await runComparison({ providers, graph, scenarios, variants: opts.variantList, only: opts.onlyList, maxCalls: opts.maxCalls, timeoutMs: opts.timeoutMs, pauseMs: opts.pauseMs, ...(opts.rpm ? { rpm: opts.rpm } : {}) })
  const metrics = computeMetrics(run)
  const keySources = Object.fromEntries(providers.map(p => [p.name, p.keySource ?? 'provider module']))
  const text = emit({ metrics, estimate, keySources, skipped, run }, secrets)
  if (opts.json) print(text)
  else {
    for (const line of assertNoSecrets(formatMetricsTable(metrics).join('\n'), secrets).split('\n')) print(line)
    if (opts.live || opts.liveFacts || opts.liveCreate || opts.liveDropped || opts.livePartial || opts.liveChange || opts.liveChangeConv || opts.comboList) { print(''); for (const line of assertNoSecrets(formatScenarioTable(run).join('\n'), secrets).split('\n')) print(line) }
  }
  return run.capped ? 4 : 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exitCode = await main(process.argv.slice(2))
