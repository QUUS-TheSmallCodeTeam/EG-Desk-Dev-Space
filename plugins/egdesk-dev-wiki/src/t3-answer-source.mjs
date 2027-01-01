import { DatabaseSync } from 'node:sqlite'
import { RESUMED, STOPPED, answersIn, isAppCommand, ownWords, unwrapT3Prompt, withoutAttachments } from './conversation.mjs'
import { sentCitations } from './speech-pieces.mjs'
import { heldBy, standingStop } from './stop-request.mjs'
import { SHOWN, historyExists, messageHash, t3HistoryPath } from './t3-decision-source.mjs'

const drivers = { common: 'codex', claude: 'claudeAgent', antigravity: 'antigravity' }
const nativeId = "CASE WHEN json_valid(pt.payload_json) THEN json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') END"
const LIVE = ['starting', 'running', 'waiting', 'completed']
// 사람이 T3에 직접 친 말이 오는 곳. 여기 없는 곳은 말의 모양을 몰라 읽지 못한 말로 둔다.
const TYPED = ['web', 'mobile', 'provider']
const SETTLE_MARGIN = 5000
// 말 없이 계속 단추를 누르면 T3가 대신 보내는 글. T3 기록에는 이 글이나 빈 글이 사람이 만든 알림으로 남는다.
const CONTINUE = 'Continue where you left off.'
/** T3가 엔진에 보낸 그대로의 글. 기록에는 인용이 링크로 남아 있다. */
const sent = text => withoutAttachments(unwrapT3Prompt(sentCitations(text ?? '')))

const RUNS = `
  SELECT r.run_id AS id, r.ordinal, r.status, r.requested_at AS requested, r.provider_thread_id AS engine,
    json_extract(r.payload_json, '$.userMessageId') AS input, json_extract(r.payload_json, '$.startedAt') AS started,
    json_extract(r.payload_json, '$.delegatedTaskId') AS delegated,
    json_extract(r.payload_json, '$.delegatedCompletion') IS NOT NULL AS completion,
    json_extract(r.payload_json, '$.delegatedCompletion.disposition') AS disposition,
    json_extract(r.payload_json, '$.delegatedCompletion.reopenedAfterStop') AS reopened,
    json_extract(r.payload_json, '$.restartCancelledBackgroundWork') IS NOT NULL AS restarted,
    json_extract(r.payload_json, '$.restartContinuationOfRunId') AS restartOf,
    json_extract(r.payload_json, '$.manualContinuationOfRunId') AS resumes,
    json_extract(r.payload_json, '$.usageLimitContinuationOfRunId') IS NOT NULL AS limitOver
  FROM orchestration_v2_projection_runs r WHERE r.thread_id = ? ORDER BY r.ordinal DESC LIMIT 400
`
const MESSAGES = `
  SELECT message_id AS id, created_at AS created, rowid AS sequence, json_extract(payload_json, '$.text') AS text,
    json_extract(payload_json, '$.runId') AS run,
    json_extract(payload_json, '$.createdBy') AS author, json_extract(payload_json, '$.creationSource') AS source,
    (json_extract(payload_json, '$.notification') IS NOT NULL OR
      json_extract(payload_json, '$.delegatedCompletion') IS NOT NULL OR
      json_extract(payload_json, '$.scheduledTaskId') IS NOT NULL) AS notice,
    (json_extract(payload_json, '$.senderThreadId') IS NOT NULL OR
      json_extract(payload_json, '$.assistantCitations') IS NOT NULL OR
      json_extract(payload_json, '$.workflowScript') IS NOT NULL OR
      json_extract(payload_json, '$.idleCompaction') IS NOT NULL) AS indirect
  FROM orchestration_v2_projection_messages
  WHERE thread_id = ? AND role = 'user' AND streaming = 0
`
const CARDS = `
  SELECT status, updated_at AS updated, run_id AS run, json_extract(payload_json, '$.startedAt') AS started,
    json_extract(payload_json, '$.requestId') AS request, json_extract(payload_json, '$.questions') AS questions,
    json_extract(payload_json, '$.responseMode') AS mode
  FROM orchestration_v2_projection_turn_items
  WHERE thread_id = ? AND type IN ('user_input_request', 'approval_request') ORDER BY updated_at DESC LIMIT 200
`

const THREADS = `
  SELECT DISTINCT t.thread_id AS thread, t.deleted_at AS deleted,
    json_extract(t.payload_json, '$.lineage.parentThreadId') AS parent,
    json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relationship,
    json_extract(t.payload_json, '$.lineage.sideChat') AS sideChat,
    json_extract(t.payload_json, '$.lineage.workflowStep') AS workflowStep,
    json_extract(t.payload_json, '$.delegatedFrom') IS NOT NULL AS delegated,
    json_extract(t.payload_json, '$.handoff.state') AS handoff,
    json_extract(t.payload_json, '$.archivedAt') AS archived, json_extract(t.payload_json, '$.settledAt') AS settled,
    json_extract(t.payload_json, '$.settledOverride') AS settling, json_extract(t.payload_json, '$.unsettledAt') AS unsettled
  FROM orchestration_v2_projection_provider_threads pt
  JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
  WHERE pt.driver = ? AND ${nativeId} = ? LIMIT 2
`

/** 이 엔진 대화가 적힌 T3 대화를 읽는다. 적혀 있지 않으면 undefined, 사람이 직접 말하는 대화가 아니면 outside다. */
function inThread(env, session, channel, outside, read) {
  const driver = drivers[channel]
  if (!driver || !historyExists(env)) return
  const db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50; BEGIN;')
    const matches = db.prepare(THREADS).all(driver, session)
    if (!matches.length) return
    const [match] = matches
    return matches.length !== 1 || match.deleted || match.parent || match.relationship || match.sideChat ||
      match.workflowStep || match.delegated || match.handoff === 'departed' ? outside : read(db, match, driver)
  } finally { db.close() }
}

/** 보낸 차례(runs)와 사람이 한 말(people)을 나중 것부터 준다. 보내기 전에 거둔 말은 시킨 적이 없는 말이다. */
function talkOf(db, thread) {
  const all = db.prepare(RUNS).all(thread)
  const unsent = all.filter(run => run.status === 'cancelled' && !run.started)
  const runs = all.filter(run => !unsent.includes(run))
  const opened = (message, list = runs) => list.find(one => one.id === message.run || one.input === message.id)
  const resumes = message => opened(message)?.resumes && (!message.text || message.text === CONTINUE)
  const people = db.prepare(MESSAGES + ` AND author = 'user' ORDER BY created_at DESC, rowid DESC LIMIT 24`).all(thread)
    .filter(message => (!message.notice || resumes(message)) && !opened(message, unsent))
  return { runs, people, opened, resumes }
}

/** 사람의 말과 일(conversation.mjs의 said)을 나중 것부터 준다. commands는 일을 시키지 않는 앱 명령의 번호다. */
function saidIn(db, thread, { runs, people, opened, resumes }) {
  const [run] = runs, [owner] = people
  const cards = readCards(db, thread)
  const said = [], commands = []
  const restarts = new Set(runs.map(one => one.restartOf))
  const stopped = runs.filter(one => ['interrupted', 'rolled_back'].includes(one.status) || one.disposition === 'stopped' || one.reopened ||
    (one.status === 'cancelled' && !one.restarted && !restarts.has(one.id))) // T3가 다시 켜지며 끊긴 차례는 사람이 멈춘 것이 아니다.
  // 카드를 답 없이 닫거나 승인을 거절했다. 카드가 떠 있을 때 말을 보내면 그 말이 답이고 카드는 곧 닫힌다.
  if (cards.some(card => card.run === run.id && card.status === 'cancelled' &&
    (card.started > owner.created || later(card.updated, owner.created)))) said.push(STOPPED)
  let before = Infinity
  for (const message of people) {
    const at = (opened(message) ?? runs.find(one => one.requested <= message.created))?.ordinal ?? 0
    if (stopped.some(one => one.ordinal >= at && one.ordinal < before)) said.push(STOPPED)
    before = Math.min(before, at)
    const words = resumes(message) ? RESUMED : wordsOf(message, cards)
    if (words !== undefined) said.push(words)
    else commands.push(message.id)
  }
  return { said, commands, cards }
}

/** 사람이 이 대화에서 한 말과 일을 나중 것부터 준다. T3에 없는 대화면 undefined, 사람이 직접 말하는 대화가 아니면 비어 있다. */
export const t3Said = (env, session, channel) => inThread(env, session, channel, [], (db, { thread }) => {
  const talk = talkOf(db, thread)
  return talk.runs.length && talk.people.length ? saidIn(db, thread, talk).said : []
})

/** 사람이 마지막 말을 할 때 읽고 있던 답. 되감아 사라진 답과, 번호로만 갈리는 AI의 생각 글은 뺀다. 없거나 T3에서 사람이 직접 말하는 대화가 아니면 비어 있다. */
export const t3AnswerAbove = (env, session, channel) => inThread(env, session, channel, '', (db, { thread }) => {
  const [owner] = talkOf(db, thread).people
  return owner && db.prepare(`
    SELECT json_extract(m.payload_json, '$.text') AS text FROM orchestration_v2_projection_messages m
    LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = json_extract(m.payload_json, '$.runId')
    WHERE m.thread_id = ? AND m.role = 'assistant' AND m.streaming = 0 AND ${SHOWN} AND (m.created_at, m.rowid) < (?, ?)
      AND instr(m.message_id, 'thinking') = 0 AND trim(json_extract(m.payload_json, '$.text')) <> '' ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1
  `).get(thread, owner.created, owner.sequence)?.text
}) ?? ''

/**
 * T3의 대화 목록에서 이 차례가 누가 시킨 일이고 사람이 마지막으로 무엇을 바랐는지. 앱이 대화, 말한 이, 차례를 정한다.
 * 엔진의 대화 기록에 있는 알림은 그것을 뒷받침할 뿐 새로 만들지 못한다.
 * 점검하지 않을 차례면 excluded에 그 까닭(answer-check.mjs의 SKIP_KINDS)이, 사람이 직접 말하는 대화가 아니면 'thread'가 온다.
 */
export const t3AnswerContext = (env, session, channel) => inThread(env, session, channel, { excluded: 'thread' }, (db, match, driver) => {
  const { thread } = match
  const talk = talkOf(db, thread)
  const { runs, people, opened } = talk
  const [run] = runs
  const engine = run && db.prepare(`SELECT pt.driver, ${nativeId} AS native
    FROM orchestration_v2_projection_provider_threads pt WHERE pt.provider_thread_id = ?`).get(run.engine)
  if (run?.status === 'queued') return { excluded: 'newer' }
  if (['interrupted', 'cancelled', 'rolled_back'].includes(run?.status)) return { excluded: 'stopped' }
  if (engine?.driver !== driver || engine.native !== session || !LIVE.includes(run.status)) return { excluded: 'unread' }
  if (run.delegated) return { excluded: 'notAsked' }

  const current = db.prepare(MESSAGES + ' AND message_id = ?').get(thread, run.input)
  const owner = people[0]
  if (!current || !owner) return { excluded: 'notAsked' }
  const newer = owner.created > current.created || (owner.created === current.created && owner.sequence > current.sequence)
  // 도는 차례에 보탠 말이면 그 차례의 말이다. 아직 어느 차례의 것도 아니면 곧 새 차례가 열린다.
  const joined = newer && opened(owner) === run
  if (newer && !joined) return { excluded: 'newer' }
  const indirect = Boolean(current.notice || run.completion || run.limitOver)
  if (!indirect && !joined && owner.id !== current.id) return { excluded: 'notAsked' }

  const { said, commands, cards } = saidIn(db, thread, talk)
  if (commands.includes(current.id)) return { excluded: 'notAsked' }
  if (said[0] === null) return { excluded: 'unread' }
  const texts = said.filter(one => one !== null).map(one => one.card ?? one)
  // 대화를 정리하거나 보관한 뒤에 온 알림은 그 대화를 다시 깨울 뿐 일을 다시 시킨 것이 아니다.
  const closed = match.archived || match.settled || match.settling === 'settled' ||
    (match.settling !== 'active' && later(match.unsettled, owner.created))
  const held = closed || !texts.length ? 'stopped' : heldBy(said)
  if (held) return { excluded: held }
  const standing = standingStop(said)
  const stopWords = standing?.card ?? standing
  const earlier = texts.slice(1, 7)
  // 결정 모델은 앞선 말을 여섯까지 본다. 그보다 앞에서 멈추거나 빼라고 한 말이 아직 살아 있으면 마지막 자리에 넣는다.
  if (stopWords && !texts.slice(0, 7).includes(stopWords)) earlier[5] = stopWords

  // 알림이나 덧붙인 말은 도는 차례에 합쳐진다. 대화 기록의 마지막 요청이 이 가운데 하나면 아직 이 차례다.
  const inputs = [sent(owner.text), run.resumes && CONTINUE, ...db.prepare(`
    SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
    WHERE thread_id = ? AND role = 'user' AND (message_id = ? OR json_extract(payload_json, '$.runId') IN (?, ?))
  `).all(thread, run.input, run.id, run.resumes).map(message => sent(message.text))].filter(Boolean)
  const active = db.prepare(`
    SELECT count(*) AS total FROM orchestration_v2_projection_subagents
    WHERE thread_id = ? AND origin = 'app_owned' AND status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
  `).get(thread).total
  const answered = cards.find(card => owner.id === `async-answer:${card.request}`)
  return { scope: messageHash(thread), anchor: messageHash(owner.id), run: messageHash(run.id),
    requested: Date.parse(run.requested), indirect, inputs, prompt: texts[0], earlier, partly: standing !== undefined, active,
    // 엔진이 받기 전에 답이 끝났을 수 있는 말. 바로 답하는 카드의 답은 엔진이 기다렸다 받는다.
    ...(joined && (!answered || answered.mode === 'message') && { joined: ownWords(sentCitations(owner.text)) ?? '' }) }
})

const later = (at, than) => Date.parse(at ?? '') - Date.parse(than) > SETTLE_MARGIN

function readCards(db, thread) {
  try { return db.prepare(CARDS).all(thread) } catch { return [] } // 카드를 적지 않는 판이다.
}

/** 사람이 한 말 하나나 카드의 답. 읽지 못하면 null, 일을 시키지 않는 앱의 명령이면 undefined. */
function wordsOf(message, cards) {
  const text = message.text?.trim() ?? ''
  if (isAppCommand(text)) return undefined
  if (message.indirect) return null
  const [, kind, request] = /^(async-answer|approval-feedback|import):([\s\S]*)$/.exec(message.id) ?? []
  if (kind === 'async-answer') {
    const questions = JSON.parse(cards.find(card => card.request === request)?.questions ?? '[]')
    const card = answersIn(text, questions.map(({ question }) => question))
    return card && ownWords(card) !== null ? { card } : null
  }
  if (!kind && !TYPED.includes(message.source)) return null
  return ownWords(sentCitations(text))
}
