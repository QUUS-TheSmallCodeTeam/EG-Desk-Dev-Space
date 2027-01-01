// T3의 사용자 표지를 확인한다. 대화 글은 이 읽기 연결 밖에 저장하지 않는다.
import path from 'node:path'
import os from 'node:os'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { forModel, isDirectText, unwrapT3Prompt } from './conversation.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'

export const messageHash = text => createHash('sha256').update(text).digest('hex')
export const t3HistoryPath = env => env.EGDESK_DEV_WIKI_T3_STATE
  || path.join(env.HOME || os.homedir(), '.t3', 'userdata', 'statev2.sqlite')
export const historyExists = env => path.isAbsolute(t3HistoryPath(env)) && existsSync(t3HistoryPath(env))

const topLevel = `t.deleted_at IS NULL
  AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
  AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NULL
  AND json_extract(t.payload_json, '$.lineage.sideChat') IS NULL
  AND json_extract(t.payload_json, '$.lineage.workflowStep') IS NULL
  AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL
  AND json_extract(t.payload_json, '$.handoff.state') IS NOT 'departed'`
const projectScope = `(p.workspace_root = ? OR p.workspace_root = ?) AND p.deleted_at IS NULL`
/** 되감거나 거둔 말과 아직 줄 서 있는 말은 T3 화면의 대화에도 없다. r은 그 말의 차례다. */
export const SHOWN = "coalesce(r.status, '') NOT IN ('rolled_back', 'cancelled', 'queued')"
const directRow = `m.role = 'user' AND m.streaming = 0 AND ${SHOWN}
  AND json_extract(m.payload_json, '$.createdBy') = 'user'
  AND json_extract(m.payload_json, '$.creationSource') = 'web'
  AND json_extract(m.payload_json, '$.senderThreadId') IS NULL
  AND json_extract(m.payload_json, '$.notification') IS NULL
  AND json_extract(m.payload_json, '$.workflowScript') IS NULL
  AND json_extract(m.payload_json, '$.delegatedCompletion') IS NULL
  AND json_extract(m.payload_json, '$.idleCompaction') IS NULL
  AND json_extract(m.payload_json, '$.scheduledTaskId') IS NULL
  AND json_extract(m.payload_json, '$.assistantCitations') IS NULL
  AND json_extract(r.payload_json, '$.delegatedTaskId') IS NULL
  AND coalesce(json_array_length(m.payload_json, '$.attachments'), 0) = 0`
const messageColumns = `m.message_id AS id, m.thread_id AS thread, m.created_at AS at,
  json_extract(m.payload_json, '$.text') AS text, pt.driver AS driver,
  json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS native`
const joins = `JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id AND r.thread_id = m.thread_id
  LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id = r.provider_thread_id`

function directMessage(row, now) {
  if (!row || typeof row.text !== 'string' || row.text.length > 8000) return null
  const text = unwrapT3Prompt(row.text)
  const at = Date.parse(row.at)
  if (!Number.isFinite(at) || at > now || !text.trim() || /^\s*\//u.test(text) || !isDirectText(text)
      || containsSecret(text) || scrubPersonal(text) !== text) return null
  // 카드의 질문이 답과 함께 별도 표지 없이 들어오는 경우도 있다.
  // 여러 줄에서 질문과 이어진 답이 있으면 첫 문장을 사람의 말로 채택하지 않는다.
  if (/^.*[?？]\s*\n[\s\S]*\S/mu.test(text)) return null
  return { ...row, text, at: new Date(at).toISOString(), digest: messageHash(text) }
}

/** 사람이 친 글인데 앱의 표가 섞여 사람의 말만 가려낼 수 없는 것. */
function tangledMessage(row, now) {
  if (typeof row.text !== 'string' || row.text.length > 8000 || !(Date.parse(row.at) <= now)) return null
  const text = unwrapT3Prompt(row.text)
  return splitSpeechPieces(text).classification === 'mixed_marker' && !containsSecret(text) ? { ...row, text, at: new Date(row.at).toISOString() } : null
}

export function openT3DecisionHistory(env, repo, now = Date.now()) {
  if (!historyExists(env)) return null
  const roots = [repo.root, repo.commonDir ? path.dirname(repo.commonDir) : repo.root]
  const db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50;')
    const threads = db.prepare(`
      SELECT t.thread_id FROM projection_projects p
      JOIN orchestration_v2_projection_threads t ON t.project_id = p.project_id
      WHERE ${projectScope} AND ${topLevel} AND t.updated_at >= ?
      ORDER BY t.updated_at DESC LIMIT 64`)
    const messages = db.prepare(`
      SELECT ${messageColumns} FROM orchestration_v2_projection_messages m ${joins}
      WHERE m.thread_id = ? AND m.created_at >= ? AND ${directRow}
      ORDER BY m.created_at DESC, m.message_id DESC LIMIT 400`)
    const message = db.prepare(`
      SELECT ${messageColumns} FROM orchestration_v2_projection_messages m ${joins}
      JOIN orchestration_v2_projection_threads t ON t.thread_id = m.thread_id
      JOIN projection_projects p ON t.project_id = p.project_id
      WHERE m.message_id = ? AND ${projectScope} AND ${topLevel} AND ${directRow}`)
    const card = db.prepare(`
      SELECT json_extract(payload_json, '$.questions') AS questions,
        json_extract(payload_json, '$.questionAnswer.questionTextById') AS texts
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ? AND type = 'user_input_request' AND updated_at BETWEEN ? AND ?
      ORDER BY updated_at DESC LIMIT 8`)
    function clearOfCards(row) {
      if (!row) return null
      const at = Date.parse(row.at)
      const nearby = card.all(row.thread, new Date(at - 600_000).toISOString(), new Date(at + 600_000).toISOString())
      for (const item of nearby) {
        const questions = JSON.parse(item.questions ?? '[]')
        const texts = Object.values(JSON.parse(item.texts ?? '{}'))
        const heads = [...questions.flatMap(question => [question.header, question.question]), ...texts]
          .filter(text => typeof text === 'string' && text.trim())
        if (heads.some(title => row.text.split('\n').some(line => line.trim() === title.trim()))) return null
      }
      return row
    }
    const previous = db.prepare(`
      SELECT role, streaming, json_extract(payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND created_at < ? ORDER BY created_at DESC, message_id DESC LIMIT 1`)
    const lastAnswer = db.prepare(`
      SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND created_at < ? AND role = 'assistant' AND streaming = 0
      ORDER BY created_at DESC, message_id DESC LIMIT 1`)
    const typed = since => threads.all(...roots, since).flatMap(({ thread_id }) => messages.all(thread_id, since))
    return {
      close: () => db.close(),
      scan(since) {
        return typed(since).map(row => clearOfCards(directMessage(row, now))).filter(Boolean)
          .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
      },
      tangled: since => typed(since).map(row => tangledMessage(row, now)).filter(Boolean),
      get(id) { return clearOfCards(directMessage(message.get(id, ...roots), now)) },
      prior(row) {
        const answer = previous.get(row.thread, row.at)
        return answer?.role === 'assistant' && !answer.streaming && typeof answer.text === 'string'
          && answer.text.length <= 2000 && !containsSecret(answer.text) && scrubPersonal(answer.text) === answer.text
          ? answer.text : undefined
      },
      /** 사람이 무엇을 두고 한 말인지 읽을 때만 쓰는 바로 앞의 AI 답. 사람의 말이나 동의의 근거로 쓰지 않는다. */
      context(row) {
        const { text } = lastAnswer.get(row.thread, row.at) ?? {}
        return typeof text === 'string' && text.trim() && !containsSecret(text) ? forModel(text, 1500) : undefined
      },
    }
  } catch (error) {
    db.close()
    throw error
  }
}
