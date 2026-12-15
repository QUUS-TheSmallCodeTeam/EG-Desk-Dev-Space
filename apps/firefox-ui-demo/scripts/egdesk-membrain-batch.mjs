#!/usr/bin/env node
// Round m (L158): run MemBrain's proposal flow (transition → fact → create; the same createMembrainOntology the bridge builds) on real sentences, without the bridge,
// and keep "sentence → what the app did". A development tool; the app does not use it. Logic: helper/egdesk-membrain-batch.mjs.
//
//   node scripts/egdesk-membrain-batch.mjs --turns <jsonl> --seed system|full | --graph <graph.json> | --ontology-db <ontology.sqlite> --out <folder> [options]
//
// Input   --turns <jsonl>   real-case turns ({ id, user: { text }, prev: { text }, at, source: { file } }) or { id, text }
// Start   --seed system     the shipped seed without the work subjects (EGDESK_ONTOLOGY_SEED_SCOPE=system's graph)
//         --seed full       the shipped seed as it is (with the work subjects)
//         --graph <json>    a graph.json        --ontology-db <sqlite>   a database; it is COPIED into a temp folder, the original is never opened or written
// Flags   --flags A=on,B=on   short names (CREATE, FACTS, ...) or full names; --flags-file <env file> (only the flags this tool knows are read; keys in it are ignored)
//         MemBrain itself is on unless ONTOLOGY=off. EGDESK_DECISION_FALLBACK=on builds the fallback client when both providers have a key.
// Mode    --mode single (default: every turn on the unchanged start graph)
//         --mode replay --apply all|none|labels:<jsonl>   in order; a proposal is confirmed through the app's own confirm path into the temp copy
//             (labels: confirm when the expected label equals what the app proposed, or the row says apply:true/false); the graph change is recorded per turn
//         --writer stub (default) | <module.mjs> (exports createWriter() → async ({ prompt, turn }) => text)   the page text the app asks of the conversation's engine; the default is an
//             offline placeholder, so replay shows STRUCTURE changes, not prose
// Client  --key-file gemini=<env file> [--key-file openai=<file>]   --data-dir <EG-Desk data dir> (OpenAI credential file, read only; for the fallback)
//         --provider gemini|openai (default: gemini when it has a key, else openai)   --bars app|gemini|openai (default app: the bridge passes no bars)
//         --stub-names numbered (default) | message   (stub writer only) message = new names are taken from the message by a fixed rule (@domain, quoted text, Latin capitalised words, in order; none found = '새 대상 N'),
//             so the graph does not fill with meaningless '새 대상 1' names; numbered = the earlier behaviour, output unchanged. summary.md says so when message is on.
//         --user-words   (off by default; off = output bytes unchanged) turns' text becomes what a person would type into the EG-Desk chat: tool wrappers cut out, only what follows "## My request ..." kept;
//             a turn left empty is not judged (status wrapper_only); summary.md says how many turns changed / were skipped. Same strip on prev text and the earlier-turn context.
//         --timeout-ms N (default 10000; the app's own default is shorter)   --pause-ms N   --limit N (turns)   --max-calls N   --only id,id   --dry (build and check the requests, send nothing)
// Limits  --rpm N (default 20): at most N real sends in any 60 s, retries included. A rate_limited / 429 / RESOURCE_EXHAUSTED call is sent again after 5 s, 15 s, 45 s (the provider's retryAfterMs wins);
//         still failing = the turn is status 'not_judged' (listed first in summary.md, left out of the right/wrong counts, never counted as 'no proposal').
//         --rerun <earlier results.jsonl> (single mode): only its not_judged / fallback / error turns are asked again; the other turns are carried over unchanged into the new results.jsonl and summary.md.
// Output  --out <folder> (refused inside any git repository)   results.jsonl, summary.md (+ requests.jsonl with --dry)
//         --mode replay also ends summary.md with a '쌓인 온톨로지' section and writes final-graph.json (people's records only), both made before the temp DB is deleted. --no-final-summary leaves them out.
//         --labels <jsonl> [--label-column A|B]   expected labels ({ id, label, subject } or columns A/B) → right/wrong counts
// Keys are never printed or written. Exit: 0 done, 2 usage, 3 no usable decision client (nothing sent).
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createDecisionClient, DECISION_PROVIDERS } from '../helper/egdesk-decision-client.mjs'
import { createFallbackDecisionClient, providerThresholds } from '../helper/egdesk-decision-provider-fallback.mjs'
import { assertNoSecrets } from '../helper/egdesk-decision-compare.mjs'
import { applyUserWords, assertOutsideRepos, humanGraph, judgeRows, ontologySummary, membrainOptionsFromFlags, MEMBRAIN_FLAGS_NOT_MODELED, mergeRerun, needsRerun, openWorkingStore, parseFlagFile, parseFlagWords, readLabels, readTurns, recordingClient, runBatch, stubTextWriter, STUB_NAME_MODES, summarize } from '../helper/egdesk-membrain-batch.mjs'
import { readProviderKey } from './egdesk-decision-compare.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SEED_GRAPH = path.join(HERE, '../overlay/resources/ontology/graph.json')
const VALUE_OPTIONS = new Set(['--turns', '--graph', '--ontology-db', '--seed', '--flags', '--flags-file', '--mode', '--apply', '--writer', '--key-file', '--data-dir', '--provider', '--bars', '--timeout-ms', '--pause-ms', '--limit', '--max-calls', '--only', '--out', '--labels', '--label-column', '--rpm', '--rerun', '--stub-names'])
const MAX_INPUT_BYTES = 50 * 1024 * 1024
const NUMERIC_BOUNDS = Object.freeze({
  timeoutMs: [1, 600_000],
  pauseMs: [0, 300_000],
  limit: [1, 100_000],
  maxCalls: [1, 100_000],
  rpm: [1, 6000],
})
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
class Usage extends Error {}

function safeJsonParse(text) {
  return JSON.parse(text, (key, value) => (FORBIDDEN_KEYS.has(key) ? undefined : value))
}

function assertSafeRegularFile(filePath, label) {
  const resolved = path.resolve(filePath)
  const stat = fs.lstatSync(resolved)
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${label} must be a regular non-symlink file: ${filePath}`)
  if (stat.size > MAX_INPUT_BYTES) throw new Error(`${label} exceeds ${MAX_INPUT_BYTES} byte limit: ${filePath}`)
  return resolved
}

function readSafeText(filePath, label) {
  return fs.readFileSync(assertSafeRegularFile(filePath, label), 'utf8')
}

function writePrivateAtomic(filePath, content) {
  let existing = null
  try { existing = fs.lstatSync(filePath) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
    throw new Error(`refusing symlinked or non-regular output file: ${filePath}`)
  }
  const tmp = path.join(path.dirname(filePath), `.egdesk-batch-${process.pid}-${randomBytes(12).toString('hex')}.tmp`)
  let created = false
  try {
    fs.writeFileSync(tmp, content, { flag: 'wx', mode: 0o600 })
    created = true
    fs.renameSync(tmp, filePath)
    created = false
  } finally {
    if (created) { try { fs.unlinkSync(tmp) } catch {} }
  }
}

export function parseArgs(argv) {
  const opts = { dry: false, finalSummary: true, keyFiles: Object.create(null), mode: 'single', apply: 'none', writer: 'stub', bars: 'app', labelColumn: 'A' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry') { opts.dry = true; continue }
    if (a === '--user-words') { opts.userWords = true; continue }
    if (a === '--no-final-summary') { opts.finalSummary = false; continue }
    if (!VALUE_OPTIONS.has(a)) throw new Usage(`unknown option ${a}`)
    const v = argv[++i]
    if (v === undefined || v.startsWith('--')) throw new Usage(`${a} needs a value`)
    if (a === '--key-file') {
      const m = /^([a-z][a-z0-9_-]*)=(.+)$/.exec(v)
      if (!m) throw new Usage('--key-file needs <provider>=<path>')
      if (!Object.hasOwn(DECISION_PROVIDERS, m[1])) throw new Usage(`--key-file provider must be openai or gemini: ${m[1]}`)
      opts.keyFiles[m[1]] = m[2]
    }
    else opts[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v
  }
  if (!opts.turns) throw new Usage('--turns is required')
  if (!opts.out) throw new Usage('--out is required')
  if (!['single', 'replay'].includes(opts.mode)) throw new Usage('--mode must be single or replay')
  if (!/^(all|none|labels:.+)$/.test(opts.apply)) throw new Usage('--apply must be all, none or labels:<jsonl>')
  if (opts.apply !== 'none' && opts.mode !== 'replay') throw new Usage('--apply needs --mode replay')
  if (!['app', 'gemini', 'openai'].includes(opts.bars)) throw new Usage('--bars must be app, gemini or openai')
  if (opts.provider && !['gemini', 'openai'].includes(opts.provider)) throw new Usage('--provider must be gemini or openai')
  if (!['A', 'B'].includes(opts.labelColumn)) throw new Usage('--label-column must be A or B')
  if (opts.stubNames && !STUB_NAME_MODES.includes(opts.stubNames)) throw new Usage('--stub-names must be numbered or message')
  if (opts.stubNames && opts.writer !== 'stub') throw new Usage('--stub-names needs the stub writer')
  if (opts.seed && !['system', 'full'].includes(opts.seed)) throw new Usage('--seed must be system or full')
  if ([opts.seed, opts.graph, opts.ontologyDb].filter(Boolean).length !== 1) throw new Usage('give exactly one of --seed, --graph, --ontology-db')
  if (opts.rerun && opts.mode !== 'single') throw new Usage('--rerun needs --mode single (a replay depends on the order of the turns)')
  for (const [name, [min, max]] of Object.entries(NUMERIC_BOUNDS)) {
    if (opts[name] === undefined) continue
    const flagName = `--${name.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`
    if (!/^\d+$/.test(String(opts[name]))) throw new Usage(`${flagName} must be a positive integer`)
    const n = Number(opts[name])
    if (!Number.isSafeInteger(n) || n < min) throw new Usage(`${flagName} must be a positive integer`)
    if (n > max) throw new Usage(`${flagName} must be <= ${max}`)
    opts[name] = n
  }
  opts.timeoutMs ??= 10000
  opts.pauseMs ??= 0
  opts.rpm ??= 20
  return opts
}

const cell = text => String(text ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
const first = (text, n) => { const chars = [...cell(text)]; return chars.length > n ? `${chars.slice(0, n).join('')}…` : chars.join('') }

/** What the judgments said, short: each call's answers ("question:value 0.95"), or the reason nothing was asked. */
export function judgmentSummary(row) {
  const answers = (row.calls ?? []).flatMap(call => call.answers ?? (call.error ? [`(${call.error})`] : []))
  const retried = row.retries ? ` [재시도 ${row.retries}]` : ''
  if (!answers.length) return (row.reason ? `(${row.reason})` : '(질문 없음)') + retried
  return answers.join('; ') + retried
}
const didWhat = row => (row.status === 'not_judged' ? `판정 못함(호출 실패: ${row.reason})` : row.status === 'proposal' ? row.confirmText : row.status === 'applied' ? '이미 기록됨(제안 없음)' : row.status === 'error' ? `오류: ${row.reason}` : '제안 없음')

/** The words of the '쌓인 온톨로지' section, in one place. */
export const ONTOLOGY_TEXT = Object.freeze({
  title: '## 쌓인 온톨로지',
  intro: '확인을 누른 제안이 끝난 그래프에 남긴 것입니다(시스템 설명층 제외).',
  stubNames: '대용 이름은 메시지에서 딴 것입니다(@도메인, 따옴표 안 글, 라틴 대문자 낱말 묶음 순. 못 찾으면 새 대상 N).',
  stub: '주의: 글쓰기가 오프라인 대용 글이라 새 대상 이름, 구성 이름, 페이지 본문은 대용 글입니다. 사실 글은 사용자가 한 말 그대로입니다.',
  subjects: '### 새로 생긴 대상', facts: '### 사실', snapshots: '### 스냅숏', reverted: '### 되돌린 것',
  none: '(없음)',
  subjectHead: ['대상', '처음 기록한 턴', '붙은 사실 수'], factHead: ['대상 · 사실 이름', '사실 글(앞 120자)', '출처 턴'], snapshotHead: ['대상', '시점/상태', '구성', '출처 턴'], revertedHead: ['변경', '종류', '출처 턴', '대상'],
  newMark: '(새 스냅숏)', stubMark: ' (대용)',
})

const shortFactName = f => { const head = `${f.aboutLabel} · `; return f.aboutLabel && String(f.name).startsWith(head) ? String(f.name).slice(head.length) : f.name }
/** summary.md's last section from ontologySummary(); stub = the offline writer was used. */
export function renderOntologySection(found, { stub = false, stubNames = false } = {}) {
  const T = ONTOLOGY_TEXT, table = (head, body) => body.length ? [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...body.map(r => `| ${r.map(cell).join(' | ')} |`), ''] : [T.none, '']
  const mark = stub ? T.stubMark : ''
  return [T.title, '', T.intro, ...(stub ? ['', `- ${T.stub}`, ...(stubNames ? [`- ${T.stubNames}`] : [])] : []), '', T.subjects, '',
    ...table(T.subjectHead, found.subjects.map(s => [`${s.label}${mark}`, s.turn ?? '', s.factCount])), T.facts, '',
    ...table(T.factHead, found.facts.map(f => [`${f.aboutLabel ?? ''}${stub && found.subjects.some(s => s.id === f.about) ? mark : ''} · ${shortFactName(f)}`, first(f.text, 120), f.turn ?? ''])), T.snapshots, '',
    ...table(T.snapshotHead, found.snapshots.map(s => [`${s.subjectLabel}${s.isNew ? mark : ''}${s.isNew ? ` ${T.newMark}` : ''}`, s.state, `${s.components.join(', ')}${s.components.length && stub && s.isNew ? mark : ''}`, s.turns.join(', ')])),
    ...(found.reverted.length ? [T.reverted, '', ...table(T.revertedHead, found.reverted.map(r => [r.changeId, r.kind, r.turn ?? '', r.title ?? '']))] : [])].join('\n')
}

export function renderSummary({ rows, summary, meta }) {
  const lines = [`# MemBrain 일괄 실행 결과`, '',
    `- 판정 못함 ${summary.notJudged}턴 / 전체 ${summary.turns}턴 (결정 호출이 재시도 후에도 실패한 턴. 종류별 수와 맞음/틀림 집계에서 뺌)${summary.retries ? `; 재시도 ${summary.retries}회` : ''}`,
    ...(meta.userWords ? [`- --user-words 사용: 도구가 사람 말에 붙인 포장(Files mentioned, IDE 맥락, Diff comments, Response annotations, Selected text, 요청 절 머리)을 지우고 사람이 친 글만 남김. 글이 바뀐 턴 ${meta.userWords.changed}개`, `- --user-words로 포장만 있어 판정하지 않은 턴 ${meta.userWords.skipped}개 (status wrapper_only, 판정 못함과 다름, 종류별 집계에서 뺌)`] : []),
    ...(meta.rerun ? [`- 재실행: ${meta.rerun.again}턴을 다시 돌렸고 ${meta.rerun.kept}턴은 이전 결과를 그대로 가져옴`] : []),
    `- 시작: ${meta.start} / 모드: ${meta.mode}${meta.mode === 'replay' ? ` (적용: ${meta.apply})` : ''} / 결정 client: ${meta.provider}${meta.fallback ? ` + 대체 ${meta.fallback}` : ''} / 글쓰기: ${meta.writer}`,
    `- 켠 플래그: ${meta.flags.length ? meta.flags.join(', ') : '(없음)'}${meta.notModeled.length ? ` (이 도구가 흉내 내지 않음: ${meta.notModeled.join(', ')})` : ''}`,
    `- 턴 ${summary.turns}개, 결정 호출 ${summary.calls}회. 종류별: ${Object.entries(summary.byLabel).map(([k, v]) => `${k} ${v}`).join(', ')}. 상태별: ${Object.entries(summary.byStatus).map(([k, v]) => `${k} ${v}`).join(', ')}`]
  if (meta.mode === 'replay' && String(meta.writer ?? '').startsWith('stub')) lines.push('- 주의: 본문 글쓰기는 오프라인 대용 글이라 그래프 구조 변화만 의미가 있습니다.')
  if (meta.mode === 'replay' && meta.stubNames === 'message') lines.push('- 대용 이름은 메시지에서 딴 것입니다(--stub-names message).')
  if (meta.dry) lines.push('- dry: 요청만 만들고 보내지 않았습니다(턴마다 첫 질문까지만 만들어짐).')
  if (summary.judged) lines.push(`- 기대 라벨 ${summary.judged}개(판정한 턴만) 중 맞음 ${summary.right}, 틀림 ${summary.wrong} (종류 틀림 ${summary.labelOnlyWrong}, 대상 틀림 ${summary.subjectWrong})`)
  lines.push('')
  const head = ['id', '문장(앞 60자)', '앱이 한 일', '판정 요약', ...(meta.mode === 'replay' ? ['그래프 변화'] : []), ...(summary.judged ? ['기대 라벨', '맞음/틀림'] : [])]
  lines.push(`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`)
  for (const row of rows) {
    const change = row.graphChange ? (row.confirmed ? (row.job?.status === 'done' ? `적용(${(row.graphChange.snapshots.map(s => `${s.label}: ${s.from ?? '새로'}→${s.to}`).join('; ') || row.graphChange.log.map(l => l.kind).join(', ') || '구조 변화')})` : `적용 실패(${row.job?.reason ?? row.job?.status})`) : '확인 안 누름') : ''
    const exp = row.expected ? [`${row.expected.label ?? 'none'}${row.expected.subject ? ` / ${row.expected.subject}` : ''}`, row.expected.verdict === 'right' ? '맞음' : `틀림${row.expected.label === 'wrong' ? '(종류)' : '(대상)'}`] : (summary.judged ? ['', ''] : [])
    lines.push(`| ${[row.id, first(row.text, 60), cell(didWhat(row)), first(judgmentSummary(row), 160), ...(meta.mode === 'replay' ? [first(change, 120)] : []), ...exp].join(' | ')} |`)
  }
  return `${lines.join('\n')}\n`
}

/** The decision client the bridge would build: the main provider's client, with the other provider as the fallback when EGDESK_DECISION_FALLBACK=on and both have a key. */
export function buildClient(opts, flags, { env = process.env, fetchImpl = globalThis.fetch, readFile } = {}) {
  const secrets = []
  const read = name => { const found = readProviderKey(name, { env, keyFiles: opts.keyFiles, dataDir: opts.dataDir, readFile }); if (found) secrets.push(found.key); return found }
  const keys = { gemini: read('gemini'), openai: read('openai') }
  const main = opts.provider ?? (keys.gemini ? 'gemini' : 'openai')
  if (!keys[main]) return { error: `no ${main} key found (--key-file ${main}=<file>${main === 'openai' ? ' or --data-dir' : ''})`, secrets }
  const make = name => createDecisionClient({ getApiKey: () => keys[name].key, provider: name, fetchImpl, timeoutMs: opts.timeoutMs })
  const mainClient = make(main)
  const other = main === 'gemini' ? 'openai' : 'gemini'
  const fallbackOn = flags.EGDESK_DECISION_FALLBACK === 'on' && keys[other]
  const client = fallbackOn ? createFallbackDecisionClient({ main: { provider: main, client: mainClient, hasKey: () => true }, other: { provider: other, client: make(other), hasKey: () => true } }) : mainClient
  return { client, provider: main, fallback: fallbackOn ? other : null, fallbackActive: fallbackOn ? () => client.fallback.degraded() : null, secrets, keySources: Object.fromEntries(Object.entries(keys).filter(([, v]) => v).map(([k, v]) => [k, v.source])) }
}

export async function main(argv, { env = process.env, fetchImpl = globalThis.fetch, print = line => console.log(line), printError = line => console.error(line), clientOverride = null, cwd = process.cwd() } = {}) {
  let opts
  try { opts = parseArgs(argv) } catch (error) {
    if (!(error instanceof Usage)) throw error
    printError(`${error.message}\nusage: egdesk-membrain-batch.mjs --turns <jsonl> (--seed system|full | --graph <json> | --ontology-db <sqlite>) --out <folder> [--flags ...] [--mode single|replay] [--dry] (see the header of this file)`)
    return 2
  }
  let outDir
  try {
    outDir = assertOutsideRepos(opts.out, [HERE, cwd])
    let outStat = null
    try { outStat = fs.lstatSync(outDir) } catch (error) { if (error.code !== 'ENOENT') throw error }
    if (outStat && (outStat.isSymbolicLink() || !outStat.isDirectory())) {
      throw new Error(`--out must be a real directory, not a symlink or file: ${opts.out}`)
    }
  } catch (error) { printError(error.message); return 2 }
  let flags = {}, turns, labels = null, applyLabels = null, previousRows = null
  try {
    if (opts.rerun) {
      previousRows = readSafeText(opts.rerun, '--rerun').split(/\r?\n/).filter(line => line.trim()).map((line, idx) => {
        const row = safeJsonParse(line)
        if (!row || typeof row !== 'object' || Array.isArray(row) || (typeof row.id !== 'string' && typeof row.id !== 'number')) {
          throw new Error(`--rerun line ${idx + 1} must be a JSON object with string/number id`)
        }
        return row
      })
    }
    if (opts.flagsFile) flags = { ...flags, ...parseFlagFile(readSafeText(opts.flagsFile, '--flags-file')) }
    if (opts.flags) flags = { ...flags, ...parseFlagWords(opts.flags) }
    turns = readTurns(readSafeText(opts.turns, '--turns'))
    if (opts.labels) labels = readLabels(readSafeText(opts.labels, '--labels'), { column: opts.labelColumn })
    if (opts.apply.startsWith('labels:')) applyLabels = readLabels(readSafeText(opts.apply.slice(7), '--apply labels'), { column: opts.labelColumn })
  } catch (error) { printError(String(error.message ?? error)); return 2 }
  if (opts.only) { const ids = new Set(opts.only.split(',').map(s => s.trim())); turns = turns.filter(t => ids.has(t.id)) }
  if (opts.limit) turns = turns.slice(0, opts.limit)
  let userWords = null
  if (opts.userWords) { const applied = applyUserWords(turns); turns = applied.turns; userWords = { changed: applied.changed, skipped: applied.skipped } }
  const maxCalls = opts.maxCalls ?? Infinity
  const allTurns = turns
  if (previousRows) { const redo = new Set(previousRows.filter(needsRerun).map(row => String(row.id))); const have = new Set(previousRows.map(row => String(row.id))); turns = turns.filter(turn => redo.has(turn.id) || !have.has(turn.id)) }
  // client: dry builds nothing that sends; otherwise keys are needed
  let built = { secrets: [], provider: 'dry', fallback: null, fallbackActive: null }
  if (!opts.dry) {
    built = clientOverride ? { client: clientOverride, provider: 'override', fallback: null, fallbackActive: null, secrets: [] } : buildClient(opts, flags, { env, fetchImpl })
    if (built.error) { printError(built.error); return 3 }
  }
  let writeText = stubTextWriter({ names: opts.stubNames ?? 'numbered' }), writerName = 'stub(오프라인 대용 글)'
  if (opts.writer !== 'stub') {
    try {
      const writerPath = assertSafeRegularFile(opts.writer, '--writer')
      const mod = await import(pathToFileURL(writerPath).href)
      if (typeof mod.createWriter !== 'function') { printError('--writer module must export createWriter()'); return 2 }
      writeText = await mod.createWriter()
      if (typeof writeText !== 'function') { printError('--writer createWriter() must return a function'); return 2 }
      writerName = `module ${path.basename(writerPath)}`
    } catch (error) { printError(`--writer failed: ${error.message ?? error}`); return 2 }
  }
  let seedGraph = null
  try { seedGraph = JSON.parse(fs.readFileSync(SEED_GRAPH, 'utf8')) } catch { /* only --seed needs it */ }
  let working
  try {
    if (opts.ontologyDb) assertSafeRegularFile(opts.ontologyDb, '--ontology-db')
    const graphInput = opts.graph ? safeJsonParse(readSafeText(opts.graph, '--graph')) : null
    working = openWorkingStore({ ...(opts.seed ? { seed: opts.seed, seedGraph } : opts.graph ? { graph: graphInput } : { dbFile: opts.ontologyDb }) })
  } catch (error) { printError(String(error.message ?? error)); return 2 }
  try {
    let done = 0
    const recorder = recordingClient(built.client ?? { decide: async () => { throw new Error('no client') } }, { pauseMs: opts.pauseMs, limit: maxCalls, dry: opts.dry, rpm: opts.rpm })
    const thresholds = opts.bars === 'app' ? undefined : providerThresholds(opts.bars)
    printError(`${opts.dry ? 'dry: ' : ''}${turns.length} turns, start ${working.label}, mode ${opts.mode}${opts.dry ? '' : `, client ${built.provider}${built.fallback ? `+${built.fallback}` : ''}`}`)
    const startGraph = opts.mode === 'replay' && opts.finalSummary && !opts.dry ? working.store.readGraph() : null
    const ran = await runBatch({ turns, store: working.store, client: recorder, writeText, flags, mode: opts.mode, apply: opts.apply.startsWith('labels:') ? 'labels' : opts.apply, labels, applyLabels, fallbackActive: built.fallbackActive, thresholds, timeoutMs: opts.timeoutMs,
      onRow: () => { done++; if (turns.length > 20 && done % 20 === 0) printError(`... ${done}/${turns.length}`) } })
    let rows = ran.rows, summary = ran.summary
    if (previousRows) { rows = mergeRerun(allTurns, previousRows, ran.rows); judgeRows(rows, labels); summary = summarize(rows) }
    const meta = { userWords, rerun: previousRows ? { again: ran.rows.length, kept: rows.length - ran.rows.length } : null, start: working.label, mode: opts.mode, apply: opts.apply.startsWith('labels:') ? 'labels' : opts.apply, provider: built.provider, fallback: built.fallback, stubNames: opts.stubNames === 'message' && opts.writer === 'stub' ? 'message' : null, writer: opts.mode === 'replay' ? writerName : '(single: 쓰지 않음)', dry: opts.dry,
      flags: Object.entries({ EGDESK_MEMBRAIN_ONTOLOGY: 'on', ...flags }).filter(([, v]) => v === 'on').map(([k]) => k.replace(/^EGDESK_/, '')), notModeled: Object.keys(flags).filter(k => MEMBRAIN_FLAGS_NOT_MODELED.includes(k) && flags[k] === 'on') }
    const jsonl = rows.map(row => { const { calls, ...rest } = row; return JSON.stringify({ ...rest, calls: (calls ?? []).map(({ request, ...call }) => call) }) }).join('\n')
    let summaryText = renderSummary({ rows, summary, meta }), finalGraph = null
    if (startGraph) { const endGraph = working.store.readGraph(); summaryText = `${summaryText}\n${renderOntologySection(ontologySummary(startGraph, endGraph), { stub: writerName.startsWith('stub'), stubNames: meta.stubNames === 'message' })}\n`; finalGraph = humanGraph(startGraph, endGraph) }
    try {
      fs.mkdirSync(outDir, { recursive: true })
      writePrivateAtomic(path.join(outDir, 'results.jsonl'), assertNoSecrets(`${jsonl}\n`, built.secrets))
      writePrivateAtomic(path.join(outDir, 'summary.md'), assertNoSecrets(summaryText, built.secrets))
      if (finalGraph) writePrivateAtomic(path.join(outDir, 'final-graph.json'), assertNoSecrets(`${JSON.stringify(finalGraph, null, 2)}\n`, built.secrets))
      if (opts.dry) writePrivateAtomic(path.join(outDir, 'requests.jsonl'), assertNoSecrets(rows.flatMap(row => (row.calls ?? []).map(call => JSON.stringify({ id: row.id, ...call }))).join('\n') + '\n', built.secrets))
    } catch (error) { printError(String(error.message ?? error)); return 2 }
    print(`done: ${rows.length} turns → ${path.join(outDir, 'summary.md')}`)
    print(`종류별: ${Object.entries(summary.byLabel).map(([k, v]) => `${k} ${v}`).join(', ')}${summary.judged ? ` / 기대 라벨 ${summary.judged}개 중 맞음 ${summary.right}, 틀림 ${summary.wrong}` : ''}`)
    return 0
  } finally { working.cleanup() }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exitCode = await main(process.argv.slice(2))
