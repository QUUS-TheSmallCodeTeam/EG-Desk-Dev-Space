#!/usr/bin/env node
// 결정 모델이 말에 맞는 쪽을 고르는지 다시 잰다. 모델, 문턱값, 물음의 문장이나 싣는 재료를 바꾼 뒤에 돌린다.
//
//   node plugins/egdesk-dev-wiki/tests/bench/decision.mjs                                      몇 번 부르고 얼마가 드는지만 찍는다. 부르지 않는다.
//   node plugins/egdesk-dev-wiki/tests/bench/decision.mjs --run --max-calls 330 --max-usd 0.12  켜져 있는 이지데스크 앱의 중계로 실제로 잰다.
//
// 문항은 tests/fixtures/decision-cases.json의 지어낸 말이다. 말마다 임시 위키와 임시 T3 기록을 새로 만들어 실제 훅을 그대로 돌리고, 작업자에게 붙은 글을 정답과 견준다.
// 쓰던 위키와 대화 기록은 읽지도 쓰지도 않는다. 열쇠는 앱에만 있다.
//
//   --record 파일      받은 확률을 적어 두고, 같은 물음이면 다시 부르지 않고 그 답을 쓴다. 말과 쪽의 글은 적지 않는다. 문턱만 바꿨으면 부르는 값이 0이다.
//   --engine 이름      claude(기본), codex, antigravity
//   --only 이름,이름   그 문항만
//   --plain 수         쪽의 낱말을 피해 지은 물음에서 고르게 뽑아 더한다. 필요한 쪽이 붙는지만 본다.
//   --questions 수     tests/fixtures/page-questions의 짧은 물음에서 고르게 뽑아 더한다. 쪽의 낱말이 거의 그대로 들어 있어 쉬운 물음이다. 필요한 쪽이 붙는지만 본다.
//   --chatter 수       tests/fixtures/eval-corpus.json의 잡담에서 고르게 뽑아 더한다. 아무 쪽도 붙지 않아야 한다.
//   --first            첫 물음만 부른다. 필요한 쪽이 몇째에 서는지 보고 둘째 물음의 후보 수를 정한다.
//   --per-minute 수    1분에 부르는 수(기본 24). 앱의 중계는 켜져 있는 대화들과 1분에 60번을 나눠 쓴다.
//   --bridge 주소      앱의 주소(기본 http://127.0.0.1:39218)
//   --json 파일        말마다 붙은 쪽과 확률까지 적는다.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { askDecision } from '../../src/bridge-client.mjs'
import { PRICE_PER_1M_USD } from '../../src/decision-ledger.mjs'
import { REACTION_PCT } from '../../src/feedback-tracker.mjs'
import { alwaysAttached } from '../../src/formatter.mjs'
import { runAntigravityHook, runHook } from '../../src/hooks.mjs'
import { rootKeyOf } from '../../src/indexer.mjs'
import { findRepo } from '../../src/readers.mjs'
import { storagePaths } from '../../src/schema.mjs'
import { rankPicks, SELECT_LIMITS } from '../../src/selector-decision.mjs'
import { openDevWikiStore } from '../../src/store.mjs'
import { editorScope } from '../../src/wiki-editor-work.mjs'
import { isolatedEnv, NATIVE, PLUGIN_ROOT, REPO_ROOT, t3Record, tempDir } from '../helpers.mjs'

const FIXTURES = path.join(PLUGIN_ROOT, 'tests', 'fixtures')
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const DRIVERS = { codex: 'codex', claude: 'claudeAgent', antigravity: 'antigravity' }
const usdOf = tokens => (tokens * PRICE_PER_1M_USD) / 1e6
/** 목록에서 n개를 고르게 뽑는다. 늘 같은 것이 나온다. */
const evenly = (list, n) => Array.from({ length: Math.min(n, list.length) }, (_, i) => list[Math.floor((i * list.length) / Math.min(n, list.length))])

export const loadCases = () => readJson(path.join(FIXTURES, 'decision-cases.json'))

/** 문항마다 부를 물음. 적지 않으면 훅이 묻는 것을 모두 묻는다. */
const ASKS = { turn: ['turn'], pages: ['catalog', 'body'], first: ['catalog'] }

/**
 * 잴 문항. ask가 pages면 쪽 고르기만, first면 그 첫 물음만, turn이면 어떤 말인지만 묻는다.
 * 짧은 물음은 필요한 쪽만 알고 나머지는 이름표가 없으므로 잘못 붙은 것을 세지 않고(open), 잡담은 붙은 쪽이 모두 잘못이다.
 */
export function pickCases({ only, plain = 0, questions = 0, chatter = 0, first = false } = {}) {
  const { talks, replies, topics, works, plain: avoiding } = loadCases()
  const wanted = only && new Set(only)
  const folder = path.join(FIXTURES, 'page-questions')
  const asked = questions ? fs.readdirSync(folder).filter(file => file.endsWith('.json')).sort().flatMap(file => readJson(path.join(folder, file))) : []
  const idle = chatter ? readJson(path.join(FIXTURES, 'eval-corpus.json')).chatter : []
  const picked = {
    talks: [
      ...[...talks, ...replies.map(({ id, before, ...turn }) => ({ id, before, turns: [{ ...turn, ask: 'turn' }] })),
        ...topics.map(({ id, turns }) => ({ id, turns: turns.map(turn => ({ ...turn, ask: 'turn' })) }))].filter(({ id }) => !wanted || wanted.has(id)),
      ...evenly(avoiding, plain).map(({ id, say, need }) => ({ id, turns: [{ say, need, open: true, ask: 'pages' }] })),
      ...evenly(asked, questions).map(({ query, page }, i) => ({ id: `question-${i + 1}`, turns: [{ say: query, need: [page], open: true, ask: 'pages' }] })),
      ...evenly(idle, chatter).map((say, i) => ({ id: `chatter-${i + 1}`, turns: [{ say, ask: 'pages' }] })),
    ],
    works: works.filter(({ id }) => !wanted || wanted.has(id)),
  }
  if (!first) return picked
  return { talks: picked.talks.filter(talk => talk.turns.every(turn => turn.ask !== 'turn')).map(talk => ({ ...talk, turns: talk.turns.map(turn => ({ ...turn, ask: 'first' })) })), works: [] }
}

/** 적어 둔 답. 물음의 지문과 확률만 있다. */
export function openRecord(file) {
  const rows = new Map()
  if (file && fs.existsSync(file)) for (const line of fs.readFileSync(file, 'utf8').split('\n')) if (line) { const { key, answer } = JSON.parse(line); rows.set(key, answer) }
  return {
    size: () => rows.size,
    get: key => rows.get(key),
    set(key, answer) {
      rows.set(key, answer)
      if (file) fs.appendFileSync(file, `${JSON.stringify({ key, answer })}\n`, { mode: 0o600 })
    },
  }
}

/** 부르지 않고 크기만 잴 때의 답. 아무 쪽도 고르지 않는다. */
function quiet({ stage, pages = [], replies = [], works = [] }) {
  const pick = { none: 1, pages: Object.fromEntries(pages.map(page => [page.id, 0])) }
  return { ok: true, stage, model: 'gemini-decision-2', usage: { inputTokens: 0 }, ...(stage === 'turn'
    ? { turn: { fix: 0, miss1: 0, miss2: null, miss3: null, blame: null, kind: null, strength: null, topic: null } }
    : { picks: Array.from({ length: Math.max(1, replies.length, works.length) }, () => pick) }) }
}

/**
 * 훅과 앱의 중계 사이에 선다. 물음마다 수와 값을 세고, 적어 둔 답이 있으면 부르지 않고, 한도에 닿으면 더 부르지 않는다.
 * upstream이 없으면 아무것도 부르지 않고 몇 번에 얼마가 들지만 센다. 문항을 나란히 돌릴 때는 lane마다 주소가 달라 어느 문항의 물음인지 안다.
 */
export function createMeter({ upstream = null, record = openRecord(), maxCalls = Infinity, maxUsd = Infinity, now = Date.now } = {}) {
  const calls = [], sentAt = []
  let stopped = null, started = 0, held = 0
  const spent = () => calls.filter(call => call.sent).reduce((sum, call) => sum + call.tokens, 0)

  async function answerTo({ v: _, timeoutMs = 7000, ...body }, only, mine) {
    if (only && !only.includes(body.stage)) return quiet(body)
    const wire = JSON.stringify(body)
    const key = createHash('sha256').update(wire).digest('hex')
    const estimate = Math.ceil(Buffer.byteLength(wire) / BYTES_PER_TOKEN) + (body.stage === 'turn' ? TURN_TOKENS : 50)
    const call = { stage: body.stage, estimate, tokens: 0, ms: 0, sent: false, recorded: false, pages: body.pages?.map(page => page.id) }
    calls.push(call)
    mine.push(call)
    const kept = record.get(key)
    if (kept) {
      Object.assign(call, { recorded: true, tokens: kept.usage.inputTokens, answer: kept })
      return kept
    }
    if (!upstream) return quiet(body)
    if (started >= maxCalls || usdOf(spent() + held + estimate) > maxUsd) stopped ??= started >= maxCalls ? 'calls' : 'usd'
    if (stopped) return { ok: false, code: 'budget_exceeded', dispatched: false }
    started += 1
    held += estimate
    const from = now()
    let answer
    try {
      // 앱의 중계는 켜져 있는 대화들과 나눠 쓴다. 자리가 없다고 하면 조금 쉬었다가 남은 시간 안에서만 다시 묻는다.
      for (;;) {
        sentAt.push(now())
        answer = await askDecision({ EGDESK_BRIDGE_URL: upstream }, { v: 1, timeoutMs, ...body }, { timeoutMs })
        if (answer.code !== 'rate_limited' || now() - from > timeoutMs - 2500) break
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
    } finally { held -= estimate }
    // 보냈는데 쓴 양을 모르면 어림한 값을 쓴 것으로 센다.
    Object.assign(call, { ms: now() - from, sent: answer.ok || answer.dispatched !== false, tokens: answer.usage?.inputTokens ?? (answer.dispatched === false ? 0 : estimate), code: answer.ok ? null : answer.code })
    if (!call.sent) started -= 1
    if (answer.ok) { call.answer = answer; record.set(key, answer) }
    if (['budget_exceeded', 'decision_mode_off', 'invalid_key', 'no_credit', 'spend_limit_reached', 'relay_off', 'bridge_not_running'].includes(answer.code)) stopped ??= answer.code
    return answer
  }

  async function lane() {
    const mine = []
    let only = null
    const server = http.createServer((req, res) => {
      const chunks = []
      req.on('data', chunk => chunks.push(chunk)).on('end', async () => {
        const send = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
        if (req.method !== 'POST' || req.url !== '/v1/decision/select') return send(404, { error: 'Not found' })
        try {
          const answer = await answerTo(JSON.parse(Buffer.concat(chunks).toString('utf8')), only, mine)
          send(answer.ok ? 200 : 502, answer)
        } catch { send(502, { ok: false, code: 'unreachable', dispatched: true }) }
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    return {
      url: `http://127.0.0.1:${server.address().port}`, calls: mine,
      /** 이 차례에 잴 물음. 나머지는 부르지 않고 아무것도 고르지 않은 답을 준다. */
      ask(kind) { only = ASKS[kind] ?? null },
      close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }),
    }
  }

  return {
    calls, lane, live: Boolean(upstream),
    get stopped() { return stopped },
    /** 1분에 perMinute번을 넘지 않게, 앞으로 need번 부를 자리가 날 때까지 쉰다. 부르지 않고 셀 때는 쉬지 않는다. */
    async room(need, perMinute) {
      while (upstream && sentAt.filter(at => now() - at < 60_000).length + need > Math.max(need, perMinute)) await new Promise(resolve => setTimeout(resolve, 500))
    },
  }
}
/** 물음의 바이트와 토큰의 비, 그리고 앱이 이번 말을 물을 때 붙이는 문장의 몫. 2026-12에 잰 값이다. 어림에만 쓰고 쓴 값은 앱이 알려 준 토큰으로 센다. */
const BYTES_PER_TOKEN = 4, TURN_TOKENS = 1000

const ATTACHED = /^## .*\[([^\],\s]+), \d+판\]/gm
/** 엔진의 훅 하나를 그대로 돌리고 붙은 글을 준다. */
function hookOf(engine, env) {
  return async (event, fields) => {
    if (engine === 'antigravity') {
      const name = event === 'UserPromptSubmit' ? 'PreInvocation' : event
      const out = await runAntigravityHook(name, JSON.stringify({ cwd: REPO_ROOT, conversationId: NATIVE, hookEventName: name, invocationNum: 0, lastUserInput: fields.prompt ?? '', ...fields }), { env })
      return out ? JSON.parse(out).injectSteps?.[0]?.systemMessage?.systemMessage ?? '' : ''
    }
    const out = await runHook(event, JSON.stringify({ cwd: REPO_ROOT, session_id: NATIVE, hook_event_name: event, ...fields }), { env: { ...env, ...(engine === 'claude' && { CLAUDE_PROJECT_DIR: REPO_ROOT }) } })
    return out ? JSON.parse(out).hookSpecificOutput?.additionalContext ?? '' : ''
  }
}

const pairsOf = list => list.flatMap((one, i) => list.slice(i + 1).map(other => [one, other]))

/** 문항을 모두 돌린다. meter는 createMeter가 준 것이다. 실제로 부를 때는 시간도 재므로 하나씩, 부르지 않을 때는 나란히 돌린다. */
export async function measure({ talks, works }, { meter, engine = 'claude', perMinute = 24, lanes = meter.live ? 1 : 4, onStep = () => {} }) {
  const channel = engine === 'codex' ? 'common' : engine
  const repo = findRepo(REPO_ROOT), scopeOfEditor = editorScope(repo)
  // 색인을 한 번만 만들고 문항마다 베껴 쓴다. 앞 문항에서 남긴 것이 다음 문항에 섞이지 않는다.
  const template = isolatedEnv(tempDir('egdw-bench'))
  await runHook('SessionStart', JSON.stringify({ cwd: REPO_ROOT, session_id: 'warm-up', hook_event_name: 'SessionStart', source: 'startup' }), { env: template })
  const seed = openDevWikiStore({ env: template })
  const standing = new Set(seed.listPages().filter(alwaysAttached).map(page => page.id))
  try { seed.decisionRouting('on') } finally { seed.close() }

  /** 임시 위키와 임시 T3 기록을 새로 만들고 대화를 연 다음 work를 한다. */
  async function inTalk(lane, work) {
    const dir = tempDir('egdw-bench'), cleanups = []
    try {
      const env = isolatedEnv(dir)
      fs.cpSync(template.EGDESK_DATA_DIR, env.EGDESK_DATA_DIR, { recursive: true })
      const t3 = t3Record({ after: done => cleanups.push(done) }, dir, DRIVERS[engine])
      const full = { ...env, ...t3.env, EGDESK_BRIDGE_PORT: undefined, EGDESK_BRIDGE_URL: lane.url }
      const inWiki = read => { const store = openDevWikiStore({ env: full }); store.rootKey = rootKeyOf(repo.root); try { return read(store) } finally { store.close() } }
      inWiki(store => store.editorQueue.claim(scopeOfEditor, true)) // 정리 담당이 뒤에서 깨어나 임시 위키를 함께 만지지 않게 차례를 잡아 둔다.
      const run = hookOf(engine, full)
      await run('SessionStart', { source: 'startup' })
      return await work({ t3, env: full, run, inWiki })
    } finally {
      for (const done of cleanups) done()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  const judge = ({ need = [], fine = [], open = false }, had, came) => {
    const have = new Set([...had, ...came])
    return { missed: need.filter(id => !have.has(id)), wrong: open ? [] : came.filter(id => !need.includes(id) && !fine.includes(id)) }
  }
  const failed = list => list.find(call => call.code)?.code ?? null

  const sayAll = ({ id, before = [], turns: said }, lane) => inTalk(lane, async ({ t3, env, run, inWiki }) => {
    const turns = [], topics = []
    for (const [person, answer] of before) { t3.person(person); t3.answer(answer) }
    let had = new Set(), rows = 0
    for (const [at, turn] of said.entries()) {
      lane.ask(turn.ask)
      await meter.room(ASKS[turn.ask]?.length ?? 3, perMinute)
      const from = lane.calls.length, started = Date.now()
      t3.person(turn.say, { status: 'running' })
      const text = await run('UserPromptSubmit', { prompt: turn.say })
      const ms = Date.now() - started
      const calls = lane.calls.slice(from)
      if (meter.stopped) return { turns, topics }
      const state = inWiki(store => store.routingState(NATIVE, 'main', channel, 'prompt'))
      const came = [...new Set([...[...text.matchAll(ATTACHED)].map(match => match[1]), ...(state?.pending ?? [])])].filter(page => !standing.has(page) && !had.has(page))
      const heard = feedbackOf(env, rows)
      rows = heard.rows
      turns.push({ id: said.length > 1 ? `${id}#${at + 1}` : id, say: turn.say, ask: turn.ask ?? 'all', ...judge(turn, had, came), came, need: turn.need ?? [], open: turn.open === true,
        corrects: turn.corrects, reacts: turn.reacts, heard, ms, failed: failed(calls), ...asked(calls, turn.need), calls: calls.length })
      onStep(turns.at(-1))
      had = new Set([...had, ...came])
      if (turn.answer) t3.answer(turn.answer)
    }
    const history = inWiki(store => store.routingState(NATIVE, 'main', channel, 'prompt'))?.history ?? []
    if (said.every(turn => turn.topic) && history.length === said.length) {
      for (const [one, other] of pairsOf(said.map((turn, i) => ({ label: turn.topic, got: history[i][1], at: i + 1 })))) {
        topics.push({ id: `${id}#${one.at}-${other.at}`, same: one.label === other.label, got: one.got === other.got })
      }
    }
    return { turns, topics }
  })

  const handOver = (job, lane) => inTalk(lane, async ({ t3, run }) => {
    lane.ask()
    for (const say of job.said ?? []) { t3.person(say); t3.answer('알겠어요.') }
    await meter.room(1, perMinute)
    const from = lane.calls.length, started = Date.now()
    await run('PreToolUse', engine === 'antigravity' ? { toolCall: { name: 'invoke_subagent', args: { Prompt: job.work } } }
      : { tool_name: engine === 'claude' ? 'Agent' : 'spawn_agent', tool_input: { prompt: job.work } })
    const ms = Date.now() - started
    const calls = lane.calls.slice(from)
    if (meter.stopped) return {}
    const text = engine === 'antigravity' ? await run('SessionStart', { conversationId: 'worker', rootConversationId: NATIVE, source: 'startup' })
      : await run('SubagentStart', { agent_id: 'worker' })
    // 자리가 모자란 쪽은 번호만 온다. 고르기를 재는 것이므로 번호만 온 쪽도 고른 것으로 센다.
    const came = [...new Set([...text.matchAll(ATTACHED), ...text.matchAll(/^- ([a-z]+\/[^\s]+)$/gm)].map(match => match[1]))].filter(page => !standing.has(page))
    const done = { id: job.id, say: job.work, ...judge(job, [], came), came, need: job.need ?? [], ms, failed: failed(calls), ...asked(calls, job.need), calls: calls.length }
    onStep(done)
    return { works: [done] }
  })

  const queue = [...talks.map(talk => lane => sayAll(talk, lane)), ...works.map(job => lane => handOver(job, lane))].entries()
  const parts = []
  await Promise.all(Array.from({ length: lanes }, async () => {
    const lane = await meter.lane()
    try { for (const [i, run] of queue) { if (meter.stopped) break; parts[i] = await run(lane) } } finally { await lane.close() }
  }))
  fs.rmSync(path.dirname(template.HOME), { recursive: true, force: true })
  const all = name => parts.flatMap(part => part?.[name] ?? [])
  return { engine, turns: all('turns'), topics: all('topics'), works: all('works'), calls: meter.calls, stopped: meter.stopped }
}

/** 그 차례에 결정 모델이 준 확률과, 필요한 쪽이 첫 물음에서 몇째에 섰는지(목차에 없었으면 0). 문턱과 후보 수를 다시 정할 때 본다. */
function asked(calls, need = []) {
  const of = stage => calls.find(call => call.stage === stage && call.answer)?.answer
  const high = table => Object.fromEntries(Object.entries(table).filter(([, p]) => p >= 0.02).sort((a, b) => b[1] - a[1]))
  const second = of('body')?.picks.map(({ none, pages }) => ({ none, pages: high(pages) }))
  const work = (of('delegate') ?? of('plan'))?.picks.map(({ none, pages }) => ({ none, pages: high(pages) }))
  const list = calls.find(call => call.stage === 'body')?.pages
  const first = calls.find(call => call.stage === 'catalog' && call.answer)
  const order = first && rankPicks(first.answer.picks, first.pages.map(id => ({ id }))).map(item => item.page.id)
  return { ...(order && { places: Object.fromEntries(need.map(id => [id, order.indexOf(id) + 1])) }), ...(list && { shortlist: list }), ...(second && { second }), ...(work && { second: work }), ...(of('turn') && { turn: of('turn').turn }) }
}

/** 이번 말을 훅이 바로잡음이나 되묻는 말로 보았는지. before는 앞 차례까지 적힌 줄의 수다. */
function feedbackOf(env, before) {
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  try {
    const row = db.prepare('SELECT reaction_pct AS pct, flags_json AS flags FROM turn_feedback ORDER BY rowid DESC LIMIT 1').get()
    const rows = db.prepare('SELECT count(*) AS n FROM turn_feedback').get().n
    return rows > before ? { rows, corrects: Boolean(JSON.parse(row.flags).said), reacts: (row.pct ?? 0) >= REACTION_PCT, pct: row.pct } : { rows, corrects: false, reacts: false, pct: null }
  } finally { db.close() }
}

const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '잴 것 없음')
const middle = (list, at = 0.5) => { const sorted = [...list].sort((a, b) => a - b); return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))] : 0 }

/** 잰 것을 사람이 읽을 숫자로 줄인다. 답을 못 받은 차례는 고르기를 재지 못한 것이라 따로 센다. */
export function summarize({ turns, topics, works, calls }) {
  const score = list => {
    const read = list.filter(item => !item.failed)
    const need = read.reduce((sum, item) => sum + item.need.length, 0), missed = read.reduce((sum, item) => sum + item.missed.length, 0)
    const judged = read.filter(item => !item.open)
    return { count: read.length, unanswered: list.length - read.length, right: read.filter(item => !item.missed.length && !item.wrong.length).length, need, missed,
      wrong: judged.reduce((sum, item) => sum + item.wrong.length, 0), attached: judged.reduce((sum, item) => sum + item.came.length, 0), judged: judged.length }
  }
  const signal = name => {
    const read = turns.filter(turn => !turn.failed && turn[name] !== undefined)
    const yes = read.filter(turn => turn[name]), no = read.filter(turn => !turn[name])
    return { yes: yes.length, found: yes.filter(turn => turn.heard[name]).length, no: no.length, mistaken: no.filter(turn => turn.heard[name]).length }
  }
  const same = topics.filter(pair => pair.same), apart = topics.filter(pair => !pair.same)
  const sent = calls.filter(call => call.sent), tokens = sent.reduce((sum, call) => sum + call.tokens, 0)
  const live = turns.filter(turn => turn.ask === 'all' && !turn.failed)
  return {
    talks: score(turns.filter(turn => !['turn', 'first'].includes(turn.ask))), places: turns.filter(turn => !turn.failed).flatMap(turn => Object.values(turn.places ?? {})).sort((a, b) => a - b), works: score(works), corrects: signal('corrects'), reacts: signal('reacts'),
    topics: { same: same.length, kept: same.filter(pair => pair.got).length, apart: apart.length, merged: apart.filter(pair => pair.got).length },
    calls: { sent: sent.length, recorded: calls.filter(call => call.recorded).length, tokens, usd: usdOf(tokens), msMiddle: middle(sent.map(call => call.ms)), msLongest: Math.max(0, ...sent.map(call => call.ms)) },
    turnMs: { middle: middle(live.map(turn => turn.ms)), late: middle(live.map(turn => turn.ms), 0.95), longest: Math.max(0, ...live.map(turn => turn.ms)) },
  }
}

export function report(result) {
  const { talks, places, works, corrects, reacts, topics, calls, turnMs } = summarize(result)
  const within = (from, to) => places.filter(place => place >= from && place <= to).length
  const line = (name, { count, right, need, missed, wrong, attached, unanswered }) => `${name}: ${count}개 가운데 ${right}개를 맞게 골랐다 (${percent(right, count)}). 필요한 쪽 ${need}개 가운데 놓친 것 ${missed}개, 붙은 쪽 ${attached}개 가운데 잘못 붙은 것 ${wrong}개.${unanswered ? ` 답을 못 받아 재지 못한 것 ${unanswered}개.` : ''}`
  const detail = [...result.turns, ...result.works].filter(item => !item.failed && item.ask !== 'first' && (item.missed.length || item.wrong.length))
    .map(item => `- ${item.id}${item.missed.length ? ` · 놓침: ${item.missed.join(', ')}` : ''}${item.wrong.length ? ` · 잘못 붙음: ${item.wrong.join(', ')}` : ''}`)
  const heard = (name, { yes, found, no, mistaken }) => `${name}: ${yes}개 가운데 ${found}개를 알아보았고, 아닌 말 ${no}개 가운데 ${mistaken}개를 잘못 보았다.`
  return [
    `엔진 ${result.engine}`,
    talks.count + talks.unanswered > 0 && line('사람의 말', talks),
    places.length > 0 && `첫 물음에서 필요한 쪽 ${places.length}개의 자리: 1~3째 ${within(1, 3)}개, 둘째 물음의 후보가 되는 ${SELECT_LIMITS.shortlist}째까지 ${within(4, SELECT_LIMITS.shortlist)}개, 그 뒤 ${within(SELECT_LIMITS.shortlist + 1, Infinity)}개, 목차에 없던 것 ${within(0, 0)}개.`,
    works.count + works.unanswered > 0 && line('맡긴 일', works),
    corrects.yes + corrects.no > 0 && heard('바로잡거나 앞으로 지킬 것을 정한 말', corrects),
    reacts.yes + reacts.no > 0 && heard('앞 답을 되묻거나 못마땅해하는 말', reacts),
    topics.same + topics.apart > 0 && `주제: 이어야 할 짝 ${topics.same}개 가운데 ${topics.kept}개를 이었고, 나눠야 할 짝 ${topics.apart}개 가운데 ${topics.merged}개를 합쳤다.`,
    `부른 수 ${calls.sent}번(적어 둔 답을 쓴 것 ${calls.recorded}번), ${calls.tokens.toLocaleString('en-US')}토큰, ${calls.usd.toFixed(4)}달러.`,
    calls.sent > 0 && `시간: 부름 하나 가운데값 ${calls.msMiddle}ms, 가장 긴 것 ${calls.msLongest}ms.${turnMs.longest ? ` 말 하나 가운데값 ${turnMs.middle}ms, 스무 번에 한 번 ${turnMs.late}ms, 가장 긴 것 ${turnMs.longest}ms.` : ''}`,
    result.stopped && `도중에 멈췄다: ${{ calls: '정한 횟수에 닿았다', usd: '정한 값에 닿았다' }[result.stopped] ?? result.stopped}. 남은 문항은 재지 않았다.`,
    detail.length && `\n틀린 것\n${detail.join('\n')}`,
  ].filter(Boolean).join('\n')
}

async function main(argv) {
  const { values: opt } = parseArgs({ args: argv, options: { run: { type: 'boolean' }, 'max-calls': { type: 'string' }, 'max-usd': { type: 'string' }, record: { type: 'string' },
    engine: { type: 'string', default: 'claude' }, only: { type: 'string' }, plain: { type: 'string', default: '0' }, first: { type: 'boolean' }, questions: { type: 'string', default: '0' }, chatter: { type: 'string', default: '0' },
    'per-minute': { type: 'string', default: '24' }, bridge: { type: 'string', default: 'http://127.0.0.1:39218' }, json: { type: 'string' } } })
  const number = name => { const value = Number(opt[name]); if (opt[name] !== undefined && !(value >= 0)) throw new Error(`--${name}에는 0 이상의 수를 적어 주세요`); return value }
  if (!Object.hasOwn(DRIVERS, opt.engine)) throw new Error('--engine은 claude, codex, antigravity 가운데 하나예요')
  if (opt.run && !(number('max-calls') > 0 && number('max-usd') > 0)) throw new Error('--run에는 --max-calls와 --max-usd를 함께 적어 주세요. 먼저 --run 없이 돌리면 몇 번에 얼마가 드는지 나와요')
  const cases = pickCases({ only: opt.only?.split(','), plain: number('plain'), first: opt.first, questions: number('questions'), chatter: number('chatter') })
  const record = openRecord(opt.record)
  const count = `말 ${cases.talks.reduce((sum, talk) => sum + talk.turns.length, 0)}개와 맡긴 일 ${cases.works.length}개`

  // 먼저 부르지 않고 한 번 돌려, 몇 번 부르고 얼마가 드는지 센다. 모두 적어 둔 답이면 그것이 곧 결과다.
  const plan = createMeter({ record })
  const planned = await measure(cases, { meter: plan, engine: opt.engine })
  const fresh = plan.calls.filter(call => !call.recorded), tokens = fresh.reduce((sum, call) => sum + call.estimate, 0)
  console.log(`${count}를 재려면 결정 모델을 많아야 ${fresh.length}번 부르고 약 ${usdOf(tokens).toFixed(4)}달러가 든다(약 ${tokens.toLocaleString('en-US')}토큰, 100만 토큰에 ${PRICE_PER_1M_USD}달러). 적어 둔 답을 쓰는 것이 ${plan.calls.length - fresh.length}번이다.`)
  if (fresh.length && !opt.run) { console.log(`실제로 재려면 같은 명령에 --run --max-calls ${Math.ceil(fresh.length * 1.05)} --max-usd ${(Math.ceil(usdOf(tokens) * 120) / 100 || 0.01).toFixed(2)}를 더한다.`); return }

  const result = fresh.length ? await measure(cases, { meter: createMeter({ upstream: opt.bridge, record, maxCalls: number('max-calls'), maxUsd: number('max-usd') }), engine: opt.engine,
    perMinute: number('per-minute'), onStep: item => process.stderr.write(item.failed ? '?' : item.missed.length || item.wrong.length ? 'x' : '.') }) : planned
  if (fresh.length) process.stderr.write('\n')
  console.log(report(result))
  if (opt.json) fs.writeFileSync(opt.json, JSON.stringify({ at: new Date().toISOString(), summary: summarize(result), ...result, calls: result.calls.map(({ answer: _, pages: __, ...call }) => call) }, null, 1), { mode: 0o600 })
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(() => process.exit(0), error => { console.error(error.message); process.exit(1) })
}
