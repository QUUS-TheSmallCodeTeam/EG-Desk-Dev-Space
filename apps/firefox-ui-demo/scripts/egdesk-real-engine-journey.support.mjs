// L2 c21: a world to run the journey's real-engine scripts (scripts/real-engine/scripts/real-engine-journey-*-v1.json) against the FAKE app-server, with
// the journey's own scripted Decision answers (scripts/egdesk-all-on.support.mjs scriptedDecisions) as the Decision provider. Nothing here starts a Codex,
// runs a command or sends anything: the app-server child, the command runner and the Decision provider are fakes living in this process.
// What it validates: that the scripts are well formed and drive the product's runtime as intended, and that every expectation is judged by code on a record
// the check wrote. It does NOT say how the real model behaves; the expectations on the real engine are Main's run. The fake "model" here answers what the
// script's expectations name, so a pass means the mechanics work, and the negative tests in egdesk-real-engine-journey.test.mjs show each expectation can fail.
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runFakeAppServer } from './real-engine/fake-app-server.mjs'
import { DECISION_KEY_ENV, runConversation } from '../helper/egdesk-real-engine-check.mjs'
import { independentEstimate } from '../helper/egdesk-decision-real-runner.mjs'
import { createPrivateQaTempDirectory } from './egdesk-qa-platform.mjs'
import { useVirtualClock } from './egdesk-test-scaled-clock.support.mjs'
import { scriptedDecisions } from './egdesk-all-on.support.mjs'
import { SAYS } from './egdesk-all-on-live-measure.mjs'

/** A script copy with every whileRunning afterMs shortened (the validation runs in real time, in seconds not tens of seconds). */
export function fastScript(script, { afterMs = 1200 } = {}) {
  if (typeof afterMs !== 'number' || !Number.isFinite(afterMs) || afterMs <= 0) {
    throw new RangeError('fastScript afterMs must be a positive finite number')
  }
  if (!script || !Array.isArray(script.conversations)) {
    throw new TypeError('fastScript requires a script with conversations')
  }
  const copy = structuredClone(script)
  for (const conversation of copy.conversations) for (const turn of conversation.turns) if (turn.whileRunning) turn.whileRunning.afterMs = afterMs
  return copy
}

// the fake model's answers to the memory conversation (what a model that read the attached pages would say)
export const MEMORY_FAKE = Object.freeze({ turns: [
  { match: SAYS.quote, final: 'A사 견적은 11월 6일에 단가 12,800원으로 견적서 v1을 보냈고, A사 회신을 기다리는 중입니다.' },
  { match: SAYS.tidy, final: '정리하면, A사에는 11월 6일에 12,800원으로 견적서 v1을 보냈고 회신 대기 중입니다.' },
  { match: SAYS.recall, final: 'PostgreSQL 전환 설계는 스키마 변환, 데이터 이관, 롤백 순서를 정해 두었습니다.' },
  { match: SAYS.deployed, final: '배포가 끝났다고 알려 주셔서 확인했습니다.' },
] })
const writerNotes = Array.from({ length: 8 }, () => ({ steps: [], final: '명령이 아직 실행 중이에요. 끝나는 대로 알려 드릴게요.' }))

/** The fake model's turns for one long-command conversation: it runs the command through EG-Desk's tool, then answers with what the command printed. */
export function commandFake({ command, final, steerFinal = undefined, delayMs = 0, then = [] }) {
  // then: the finals of later scripted turns (c27: the question after a stop)
  return { turns: [{ steps: [...(delayMs ? [{ delayMs }] : []), { toolCall: { tool: 'egdesk_run_command', arguments: { command } } }], final, ...(steerFinal !== undefined ? { steerFinal } : {}) }, ...then.map(text => ({ steps: [], final: text }))], forkTurns: writerNotes }
}

const sleepMs = command => { const m = /sleep (\d+)/.exec(command); return m ? Number(m[1]) : 0 }

/**
 * journeyWorld(t, fakeScript, { decisions = true, commandMs: (seconds) => ms }) → { options, deps, wire(), decisions, commands }
 * commandMs maps the "sleep N" of a scripted command to how long the fake command takes (real time); the fake command ends early when it is killed (an interrupt).
 */
export function journeyWorld(t, fakeScript, { decisions = true, commandMs = seconds => (seconds >= 40 ? 8000 : 3500), steerContract = true, persisted = false, judge = null, virtualClock = true } = {}) {
  if (virtualClock) useVirtualClock(t)
  const tempRoot = fs.realpathSync.native(os.tmpdir())
  const base = fs.realpathSync.native(createPrivateQaTempDirectory('egdesk-journey-'))
  const activeTimers = new Set()
  t.after(() => {
    for (const timer of activeTimers) clearTimeout(timer)
    activeTimers.clear()
    try {
      const info = fs.lstatSync(base)
      if (!info.isSymbolicLink() && info.isDirectory() && path.dirname(base) === tempRoot
          && path.basename(base).startsWith('egdesk-journey-')) {
        fs.rmSync(base, { recursive: true, force: true })
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
  })
  const out = path.join(base, 'out'), stderrLines = [], spawns = [], commands = [], decisionRows = []
  const scripted = judge ?? scriptedDecisions() // c26: a judge of the caller's own (ruleJudge) for the rewrite scripts
  const spawn = (bin, argv, options) => {
    const stdin = new PassThrough(), stdout = new PassThrough(), stderr = new PassThrough(), child = new EventEmitter()
    Object.assign(child, { pid: 4242 + spawns.length, stdin, stdout, stderr, exitCode: null, signalCode: null, kill: () => true })
    spawns.push({ bin, argv })
    runFakeAppServer({ script: fakeScript, log: path.join(base, `fake-app-server-${spawns.length}.log`), input: stdin, output: stdout, stderr: { write: line => { stderrLines.push(line); stderr.write(line) } }, env: options.env,
      exit: code => { child.exitCode = code; child.emit('close', code, null) } })
    return child
  }
  const killGroup = async child => {
    child.stdin.end()
    await new Promise(resolve => {
      if (child.exitCode != null) return resolve()
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        activeTimers.delete(timer)
        child.off('close', finish)
        resolve()
      }
      const timer = setTimeout(finish, 500)
      activeTimers.add(timer)
      child.once('close', finish)
    })
    return { signal: 'SIGTERM' }
  }
  // the command runner: the command "runs" for commandMs(sleep N) and prints what the model will report; kill() ends it at once (what an interrupt does)
  const runnerSpawn = (file, args) => {
    const command = String(args.at(-1)), child = new EventEmitter(), began = performance.now()
    const duration = commandMs(sleepMs(command))
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) {
      throw new RangeError('commandMs must return a finite non-negative number')
    }
    const entry = { command, killedAfterMs: null }
    commands.push(entry)
    let ended = false
    const end = (code, signal) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      activeTimers.delete(timer)
      child.stdout.end()
      child.stderr.end()
      child.emit('close', code, signal)
    }
    const timer = setTimeout(() => { child.stdout.write(`${/echo (\S+)/.exec(command)?.[1] ?? 'done'}\n`); end(0, null) }, duration)
    activeTimers.add(timer)
    Object.assign(child, { pid: 9000 + commands.length - 1, stdout: new PassThrough(), stderr: new PassThrough(), kill: signal => {
      if (!ended && entry.killedAfterMs === null) entry.killedAfterMs = Math.round(performance.now() - began)
      end(null, signal ?? 'SIGTERM')
      return true
    } })
    return child
  }
  // the Decision provider: the journey's scripted answers; every request is counted with its estimated input tokens (what the real run would be charged about)
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body), choices = body.questions.filter(q => q.type === 'choice').length, predicates = body.questions.length - choices
    const answers = await scripted.answer(body), est = independentEstimate(choices, predicates, Buffer.byteLength(init.body))
    decisionRows.push({ names: body.questions.map(q => q.name), est })
    return Response.json({ answers, usage: { input_tokens: est } })
  }
  const options = { mode: 'run', codexBin: '/fake/codex', home: { kind: 'person', dir: null }, scripts: [], out, decisions, model: null, effort: null, appServerConfig: [], turnTimeoutMs: 20_000, json: false, ...(persisted ? { persisted: true } : {}) }
  const deps = { spawn, runnerSpawn, fetchImpl, killGroup, killGroupRunner: (child, signal) => { try { child.kill(signal) } catch { /* gone */ } }, // the product's kill of a command's process group: here, the fake command ends gitStatus: async () => null,
    inspectNative: () => ({ version: '0.171.0-alpha.13', schemaMatch: steerContract, boardPeerContract: steerContract ? 'c'.repeat(64) : null, ...(persisted ? { threadDelete: true } : {}) }),
    env: { PATH: '/usr/bin:/bin', HOME: path.join(base, 'home'), [DECISION_KEY_ENV]: 'egd-synthetic-not-a-key-0021', OPENAI_API_KEY: 'sk-synthetic-must-not-reach-the-child' } }
  const wire = () => spawns.flatMap((_, i) => {
    const logPath = path.join(base, `fake-app-server-${i + 1}.log`)
    try {
      const stat = fs.lstatSync(logPath)
      if (stat.isSymbolicLink() || !stat.isFile()) return []
      return fs.readFileSync(logPath, 'utf8').split('\n').map(l => l.trim()).filter(Boolean).map(line => JSON.parse(line))
    } catch { return [] }
  })
  return { base, out, options, deps, spawns, commands, decisionRows, stderrLines, wire }
}

/** Run one conversation of a script in a world; returns the check's own conversation record. */
export const runJourneyConversation = (w, script, conversationId) => {
  const conversation = script?.conversations?.find(c => c.id === conversationId)
  if (!conversation) throw new Error(`Unknown journey conversation: ${conversationId}`)
  return runConversation({ options: w.options, set: script.set, conversation, deps: w.deps })
}

/** What a run cost on the Decisions side and on the engine side: requests and estimated input tokens, main turns, writer forks, steers, interrupts. */
export function costOf(w, record) {
  const wire = w.wire(), inbound = name => wire.filter(m => m.dir === 'in' && m.method === name)
  // The conversation's own thread is the one of its first turn/start. Every other turn/start is the product's internal writing turn: on a fork of it, or (since L5 c24's
  // fallback for an ephemeral parent) on a fresh ephemeral thread of its own.
  const turnStarts = inbound('turn/start'), mainThread = turnStarts[0]?.params?.threadId ?? null, forkTurns = turnStarts.filter(m => m.params?.threadId !== mainThread)
  const counts = Object.create(null)
  for (const r of w.decisionRows) {
    const k = r.names[0]?.replace(/_?\d+$/, '') ?? '?'
    counts[k] = (counts[k] ?? 0) + 1
  }
  const byFamily = {}
  for (const [k, v] of Object.entries(counts)) {
    Object.defineProperty(byFamily, k, { value: v, enumerable: true, writable: true, configurable: true })
  }
  return { decisionRequests: w.decisionRows.length, decisionEstTokens: w.decisionRows.reduce((n, r) => n + r.est, 0), engineTurns: turnStarts.length - forkTurns.length, writerForkTurns: forkTurns.length,
    steers: inbound('turn/steer').length, interrupts: inbound('turn/interrupt').length, scriptedTurns: record.turns.length, byFamily }
}

/**
 * ruleJudge(rule) → a Decision provider like scriptedDecisions() whose draft-check answers follow a rule of the caller's: rule(sentence, { reading }) → null (the scripted answer) or
 * { support?: p, tense?: p }. The sentence is quoted from the request's "Sentence S<n>" block; reading counts the draft-check requests so far (1 = the draft, 2 = the rewrite).
 * It stands in for the real judge in the fake validation of the rewrite scripts: it shows the mechanics work, not how the real judge reads anything.
 */
export function ruleJudge(rule) {
  if (typeof rule !== 'function') throw new TypeError('ruleJudge requires a function')
  const base = scriptedDecisions(), flat = content => (typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => (typeof part?.text === 'string' ? part.text : '')).join('\n') : '')
  let reading = 0
  return { answer: async wire => {
    const answers = await base.answer(wire)
    if (!Array.isArray(wire?.questions) || !wire.questions.some(q => /^sup_\d+$/.test(q?.name))) return answers
    reading += 1
    const text = (Array.isArray(wire.input) ? wire.input.map(m => flat(m?.content)) : wire.input == null ? [] : [String(wire.input)]).join('\n')
    const sentences = new Map([...text.matchAll(/Sentence S(\d+):\n"""\n([\s\S]*?)\n"""/g)].map(m => [Number(m[1]) - 1, m[2]]))
    return answers.map(a => {
      const m = /^(sup|tense)_(\d+)$/.exec(a.name)
      if (!m) return a
      const verdict = rule(sentences.get(Number(m[2])) ?? '', { reading }) ?? {}
      const p = m[1] === 'sup' ? verdict.support : verdict.tense
      return Number.isFinite(p) ? { ...a, probability: p } : a
    })
  } }
}
