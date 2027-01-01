import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { commandMemo, jobId, openJobs, saveCommandMemo } from './team-command-state.mjs'
import { commandObservedEnd, commandTranscript } from './team-command-evidence.mjs'
import { finishedWork } from './team-command-result.mjs'
import { teamRequest, teamSettings } from './team-service.mjs'
import { t3Thread } from './team-connection.mjs'
import { historyExists } from './t3-decision-source.mjs'

const entry = fileURLToPath(import.meta.url)
const LIFE = 16 * 60_000
export const sendCommand = (settings, request, timeout = 300) => teamRequest(settings, request, timeout)

// 다른 기기의 판이 앞 판이면 note와 quiet를 모른다.
async function tell(settings, request) {
  const reply = await sendCommand(settings, request)
  if (!settings.url || reply.code !== 'invalid_request') return reply
  const { note: _note, quiet: _quiet, ...known } = request
  return sendCommand(settings, known)
}

/** 끝난 명령의 차례를 돌려주고, 확실히 한 일이 있으면 다른 대화에 알린다. works는 명령에 적힌 일, output은 명령이 찍은 글이다. */
export async function closeCommand(settings, key, intents, successful, { works = [], at, output } = {}) {
  return Promise.all(intents.map(async ({ resource, kind, about }) => {
    const commandId = jobId(key, resource ?? kind)
    const note = successful ? finishedWork(works.filter(work => work.key === (resource ?? kind)), { at, output }) : ''
    const announce = () => tell(settings, { action: 'completed', commandId, kind, ...(about && { about }), note })
    const reply = resource ? await tell(settings, { action: 'end_command', commandId, resource, successful, ...(successful && (note ? { note } : { quiet: true })) })
      : note ? await announce() : { ok: true }
    // 남이 차례를 쥔 동안이나 시간이 지난 뒤에 끝난 일도 한 일은 알린다.
    if (resource && note && reply.code === 'stale_fence') await announce()
    if (reply.ok || reply.code === 'stale_fence') saveCommandMemo(settings.dir, 'closed:' + commandId, true, LIFE)
    return resource ? { ...reply, resource } : reply
  }))
}

export function watchCommand(env, settings, job) {
  if (!(t3Thread(env) && historyExists(env)) && !commandTranscript(env, job)) return
  if (!saveCommandMemo(settings.dir, 'observer:' + job.key + (job.began ? ':began' : ''), true, LIFE, true)) return
  const child = spawn(process.execPath, [entry], { env, detached: true, stdio: ['pipe', 'ignore', 'ignore'] })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  child.stdin.end(JSON.stringify(job))
  child.unref()
}

const endOf = (env, settings, job, shellBackground) => commandObservedEnd(env,
  { ...job, handle: commandMemo(settings.dir, 'handle:' + job.key), shellBackground, background: job.background || shellBackground })

/** 기록에서 끝난 것이 확인된 부분의 차례를 돌려준다. open은 아직 남은 부분이 있었는지, closed는 이번에 돌려준 것이 있는지이다. */
async function settle(env, settings, job, gone = false) {
  const pending = job.intents.filter(({ resource, kind }) =>
    !commandMemo(settings.dir, 'closed:' + jobId(job.key, resource ?? kind)))
  const replies = []
  for (const [shellBackground, intents] of Map.groupBy(pending, intent => Boolean(intent.shellBackground))) {
    const end = endOf(env, settings, job, shellBackground) ?? { done: gone, successful: false }
    if (end.done) replies.push(...await closeCommand(settings, job.key, intents, end.successful, { ...job, output: end.output }))
  }
  return { open: pending.length > 0, closed: replies.some(reply => reply.ok) }
}

export async function observeCommand(env, job, { wait = delay, now = Date.now } = {}) {
  const settings = teamSettings(env, { worker: job.worker })
  if (!settings) return
  const until = (job.began ?? job.at) + job.ttl * 1000 // 차례를 기다린 명령은 잡은 때(began)부터 센다.
  while (now() < until && fs.existsSync(settings.dir)) {
    if (!(await settle(env, settings, job)).open) return
    await wait(Math.min(1500, Math.max(0, until - now())))
  }
}

/**
 * T3는 대화를 다시 열 때 그 대화가 띄운 프로세스를 모두 끈다. 지켜보던 프로세스도 함께 꺼지면 다음에 차례를 보는 쪽이 같은
 * 기록으로 끝을 확인해 돌려준다. gone은 명령을 돌리던 엔진이 새로 떠서 그 명령이 더는 돌고 있지 않다는 뜻이다.
 */
export async function settleCommands(env, settings, wanted, gone = () => false) {
  let closed = false
  for (const job of openJobs(settings.dir).filter(wanted)) {
    try {
      const result = await settle({ ...env, T3CODE_THREAD_ID: job.thread }, { ...settings, session: job.owner }, job, gone(job))
      closed ||= result.closed
    } catch { /* 기록을 읽지 못한 명령의 차례는 만료 시각에 풀린다. */ }
  }
  return closed
}

/**
 * 비었다고 알릴 차례 가운데 정말 미룬 명령이 있는 것만 준다. 훅은 막지 않아 남이 쥔 동안에도 명령은 돈다. 그 명령이 아직 돌고 있거나
 * 이미 됐는데 비었으니 다시 돌리라고 하면 같은 배포나 병합을 두 번 하게 된다.
 */
export function postponed(env, settings, ready) {
  const own = ready.length ? openJobs(settings.dir).filter(job => job.owner === settings.session) : []
  return ready.filter(resource => !own.some(job => job.intents.some(intent => intent.resource === resource &&
    endOf(env, settings, job, Boolean(intent.shellBackground))?.successful !== false)))
}

/** 이 맥의 다른 대화가 쥔 차례를 볼 때 부른다. 이미 끝난 명령의 차례이면 돌려주고 true이다. */
export const settleHolder = async (env, settings, lease) => lease?.device === settings.device &&
  settleCommands(env, settings, job => job.owner === lease.session)

/**
 * 이 `team wait`가 든 명령. 셸은 자기가 어느 작업자의 것인지 모르므로, 훅이 적어 둔 이 대화의 끝나지 않은 명령 가운데 다른 기다림과
 * 짝짓지 않은 가장 새것을 고른다. 따로 돌린 기다림이나 한 줄에서 두 번째로 기다리는 것에는 없다.
 */
export async function waitingCommand(env, settings, resource) {
  const talk = t3Thread(env) ?? settings.session
  const here = job => (job.thread ?? job.owner) === talk && job.waits?.includes(resource) && job.intents.some(intent => intent.resource === resource)
  await settleCommands(env, settings, here)
  return openJobs(settings.dir).filter(here).toSorted((a, b) => b.at - a.at)
    .find(job => saveCommandMemo(settings.dir, 'waiting:' + jobId(job.key, resource), true, LIFE, true))
}

/**
 * 기다리던 명령의 몫으로 차례를 잡는다. 훅은 명령이 시작되기 전에 한 번만 불려, 기다린 뒤의 일은 여기서 잡지 않으면 함께 기다리던
 * 대화들이 한꺼번에 지나간다. 남이 먼저 잡았으면 false이다. 그 밖의 까닭으로 잡지 못했으면 명령을 막지 않는다.
 */
export async function takeTurn(env, settings, job, resource) {
  const own = { ...settings, session: job.owner }
  const { shellBackground: _, ...intent } = job.intents.find(row => row.resource === resource)
  const reply = await sendCommand(own, { action: 'begin_command', commandId: jobId(job.key, resource), ...intent, ttlSeconds: job.ttl }, 5000)
  if (reply.managed) {
    const begun = { ...job, began: Date.now() }
    saveCommandMemo(settings.dir, 'job:' + job.key, begun, LIFE)
    watchCommand(env, own, begun)
  }
  return reply.code !== 'busy'
}

if (process.argv[1] === entry) {
  try {
    let raw = ''
    for await (const part of process.stdin) {
      raw += part
      if (raw.length > 65536) throw new Error('Invalid team command observation')
    }
    await observeCommand(process.env, JSON.parse(raw))
  } catch { /* Expiry on the coordination server is the final fallback. */ }
}
