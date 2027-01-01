// wiki_team check의 peers에서 어느 대화가 이 대화를 맡겼고, 이 대화는 누구에게 맡겼는지. 제목만 보면 자기를 부른 대화를 짐작으로 골라야 한다.
// 누가 맡겼는지는 T3 기록에만 있다. 제목처럼 그때 읽어 보이고 공동 판에는 남기지 않는다.
import { t3Thread, teamSessionForThread } from './team-connection.mjs'
import { readT3Team } from './team-direct-input.mjs'

const PARENT = '이 대화를 맡긴 대화'
const CHILD = '이 대화가 맡긴 대화'

/** 맡긴 대화, 맡은 대화들, 나머지 차례로 세운다. 맡긴 대화가 최근 대화에 없으면 그 주소를 더한다. 읽지 못하면 받은 그대로다. */
export function withRelations(env, device, peers) {
  const thread = t3Thread(env)
  const found = thread && readT3Team(env, db => ({
    parent: db.prepare(`SELECT thread_id AS id FROM orchestration_v2_projection_subagents AS handed WHERE child_thread_id = ?
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = handed.thread_id AND deleted_at IS NULL)`).get(thread),
    children: db.prepare('SELECT child_thread_id AS id FROM orchestration_v2_projection_subagents WHERE thread_id = ? AND child_thread_id IS NOT NULL').all(thread),
  }))
  if (!found) return peers
  const relation = new Map(found.children.map(({ id }) => [teamSessionForThread(id), CHILD]))
  const parent = found.parent && teamSessionForThread(found.parent.id)
  if (parent) relation.set(parent, PARENT)
  const told = peers.map(peer => peer.device === device && relation.has(peer.session) ? { ...peer, relation: relation.get(peer.session) } : peer)
  if (parent && !told.some(peer => peer.relation === PARENT)) told.push({ device, session: parent, relation: PARENT })
  return [PARENT, CHILD, undefined].flatMap(kind => told.filter(peer => peer.relation === kind))
}
