// DECISION_MODEL_CONTEXT_SETUP.md §토픽 배정 · topic_need_i의 T3 런타임 구현.
// egdesk-session-context-tree.acceptance.test.mjs의 계약을 그대로 만족하면서,
// 기존 평면 routing-events.mjs와 하위 호환되고 온톨로지 스냅샷 전이를 토픽 트리에 잇는다.

const MAX_TOPICS = 24
const MAX_TURNS = 80
const MAX_PAGES_PER_TOPIC = 12

export function createEmptyTopicTree() {
  return {
    activeTopic: null,
    nextTurn: 1,
    topics: {},   // id -> { id, parent, startTurn, cue, pages, pending, active, snapshotIds }
    turns: {},    // n  -> { n, key, topic, user, final, requires, snapshotId, at }
  }
}

/**
 * 저장된 트리 상태를 안전하게 복원한다.
 */
export function normalizeTopicTree(raw) {
  if (!raw || typeof raw !== 'object') return createEmptyTopicTree()
  return {
    activeTopic: typeof raw.activeTopic === 'string' ? raw.activeTopic : null,
    nextTurn: Number.isInteger(raw.nextTurn) && raw.nextTurn >= 1 ? raw.nextTurn : 1,
    topics: raw.topics && typeof raw.topics === 'object' ? structuredClone(raw.topics) : {},
    turns: raw.turns && typeof raw.turns === 'object' ? structuredClone(raw.turns) : {},
  }
}

/**
 * 문자열 라우팅 선택값을 구조화된 choice 객체로 해석한다.
 * 예: 'existing:t1', 'split:t1', 'separate', 'abstain', 'new'
 */
export function parseTopicRouteChoice(value, fallbackTopic = null) {
  if (value && typeof value === 'object' && typeof value.kind === 'string') return value
  if (typeof value !== 'string' || !value.trim()) {
    return fallbackTopic ? { kind: 'existing', topic: fallbackTopic } : { kind: 'separate' }
  }
  const text = value.trim()
  if (text === 'abstain') return { kind: 'abstain' }
  if (text === 'separate' || text === 'new') return { kind: 'separate' }
  const existing = /^existing:(.+)$/.exec(text)
  if (existing) return { kind: 'existing', topic: existing[1] }
  const split = /^split:(.+)$/.exec(text)
  if (split) return { kind: 'split', topic: split[1] }
  return { kind: 'existing', topic: text }
}

/**
 * 현재 턴 n을 토픽 트리에 배정하고, topic_need_i(required)의 전이 폐포(transitive closure)를 계산한다.
 * - 기존 이력(turns)은 변경하지 않는다.
 * - 순환·미래 턴 참조·미허용 턴·존재하지 않는 부모 토픽이 있으면 state='unresolved'로 보류한다.
 * - 부모 토픽으로 복귀할 때 확인된 하위 결정 체인만 되살리고, 무관한 형제 토픽은 제외한다.
 */
export function assembleTopicFlow(stateInput, { n, key = '', user = '', choice, required = [], allowed = null, scope = 'main', topicId = null, snapshotId = null, pageIds = [], cue = null, at = Date.now() }) {
  const gap = () => ({ state: 'unresolved', assigned: null, parent: null, selected: [], topics: [], edges: [], snapshotIds: [], tree: normalizeTopicTree(stateInput) })
  if (!choice || choice.kind === 'abstain') return gap()
  if (!['existing', 'split', 'separate'].includes(choice.kind)) return gap()

  const tree = normalizeTopicTree(stateInput)
  const turnNo = Number.isInteger(n) && n >= 1 ? n : tree.nextTurn
  if (tree.turns[turnNo]) return gap()
  if (choice.kind !== 'separate' && !tree.topics[choice.topic]) return gap()

  const assignedId = choice.kind === 'existing' ? choice.topic : (topicId || `topic:${scope}:${turnNo}`)
  const parentId = choice.kind === 'split' ? choice.topic : (choice.kind === 'existing' ? tree.topics[choice.topic].parent : null)

  if (choice.kind !== 'existing') {
    if (tree.topics[assignedId]) return gap()
    tree.topics[assignedId] = {
      id: assignedId,
      parent: parentId,
      startTurn: turnNo,
      cue: cue ?? pageIds[0] ?? null,
      pages: pageIds.slice(0, MAX_PAGES_PER_TOPIC),
      pending: [],
      active: pageIds.slice(0, MAX_PAGES_PER_TOPIC),
      snapshotIds: snapshotId ? [snapshotId] : [],
    }
  } else {
    const t = tree.topics[assignedId]
    if (snapshotId && !t.snapshotIds.includes(snapshotId)) t.snapshotIds = [...t.snapshotIds, snapshotId].slice(-8)
    if (pageIds.length) {
      t.pages = [...new Set([...pageIds, ...t.pages])].slice(0, MAX_PAGES_PER_TOPIC)
      t.active = [...new Set([...pageIds, ...t.active])].slice(0, MAX_PAGES_PER_TOPIC)
    }
  }

  const reqNums = [...new Set((required ?? []).filter(num => Number.isInteger(num)))]
  tree.turns[turnNo] = { n: turnNo, key, topic: assignedId, user, requires: reqNums, snapshotId, at }
  tree.activeTopic = assignedId
  tree.nextTurn = Math.max(tree.nextTurn, turnNo + 1)

  const selected = new Set()
  const visiting = new Set()
  const usedTopics = new Set()
  const edges = new Set()
  const snapshots = new Set()

  function visit(id) {
    if (allowed && !allowed.has(id)) return false
    if (visiting.has(id)) return false // 순환 차단
    if (selected.has(id)) return true
    const row = tree.turns[id]
    const topic = row && tree.topics[row.topic]
    if (!row || !topic) return false
    const origin = tree.turns[topic.startTurn]
    if (!origin || origin.topic !== topic.id) return false
    const parent = topic.parent === null ? null : tree.topics[topic.parent]
    if (topic.parent !== null && (!parent || !(parent.startTurn < topic.startTurn))) return false

    visiting.add(id)
    const deps = new Set(row.requires ?? [])
    if (id !== topic.startTurn) deps.add(topic.startTurn)
    else if (parent) deps.add(parent.startTurn)

    for (const dep of deps) {
      if (!(dep < id) || !visit(dep)) {
        visiting.delete(id)
        return false
      }
      edges.add(`${id}:${dep}`)
    }
    visiting.delete(id)
    usedTopics.add(topic.id)
    selected.add(id)
    if (row.snapshotId) snapshots.add(row.snapshotId)
    return true
  }

  if (!visit(turnNo)) return gap()

  // 오래된 턴/토픽 정리 (현재 활성 흐름에 든 항목은 보존)
  const turnIds = Object.keys(tree.turns).map(Number).sort((a, b) => a - b)
  if (turnIds.length > MAX_TURNS) {
    for (const old of turnIds.slice(0, turnIds.length - MAX_TURNS)) {
      if (!selected.has(old) && !Object.values(tree.topics).some(t => t.startTurn === old)) delete tree.turns[old]
    }
  }
  const topicIds = Object.keys(tree.topics)
  if (topicIds.length > MAX_TOPICS) {
    const removable = topicIds
      .filter(id => !usedTopics.has(id) && !Object.values(tree.topics).some(t => t.parent === id))
      .sort((a, b) => (tree.topics[a].startTurn ?? 0) - (tree.topics[b].startTurn ?? 0))
    for (const id of removable.slice(0, topicIds.length - MAX_TOPICS)) delete tree.topics[id]
  }

  const ordered = [...selected].sort((a, b) => a - b).map(id => tree.turns[id])
  return {
    state: 'ready',
    assigned: assignedId,
    parent: parentId,
    selected: ordered.map(({ n: num, topic, user: u, final: f, snapshotId: s }) => ({
      n: num, topic, user: u, ...(f !== undefined && { final: f }), ...(s && { snapshotId: s }),
    })),
    topics: [...usedTopics].map(id => tree.topics[id]).sort((a, b) => a.startTurn - b.startTurn).map(t => ({
      id: t.id, parent: t.parent, startTurn: t.startTurn, members: ordered.filter(row => row.topic === t.id).map(row => row.n),
    })),
    edges: [...edges].sort(),
    snapshotIds: [...snapshots],
    tree,
  }
}

/**
 * 영속 저장소(SQLite)에 쓰기 전 사용자·어시스턴트 원문(user, final)을 제거해
 * 구조적 토픽 트리 메타데이터(n, key, topic, requires, snapshotId, hasFinal)만 남긴다.
 */
export function stripTopicTreeText(stateInput) {
  const tree = normalizeTopicTree(stateInput)
  const cleanTurns = {}
  for (const [id, row] of Object.entries(tree.turns)) {
    if (!row || typeof row !== 'object') continue
    cleanTurns[id] = {
      n: row.n,
      key: row.key ?? '',
      topic: row.topic,
      requires: Array.isArray(row.requires) ? [...row.requires] : [],
      ...(row.snapshotId ? { snapshotId: row.snapshotId } : {}),
      ...(row.at !== undefined ? { at: row.at } : {}),
      ...(row.hasFinal || row.final ? { hasFinal: true } : {}),
    }
  }
  return { ...tree, turns: cleanTurns }
}

/**
 * 턴이 끝난 뒤 최종 답변 확정 사실을 턴 노드에 기록한다.
 * SQLite 영속 저장 시 keepText: false로 원문 저장을 막는다.
 */
export function recordTurnFinal(stateInput, turnNo, finalText, { keepText = true } = {}) {
  const tree = normalizeTopicTree(stateInput)
  if (tree.turns[turnNo] && typeof finalText === 'string' && finalText.trim()) {
    tree.turns[turnNo] = {
      ...tree.turns[turnNo],
      hasFinal: true,
      ...(keepText ? { final: finalText.trim().slice(0, 400) } : {}),
    }
  }
  return tree
}

/**
 * 되감기로 사라진 턴과 그 턴에서 시작된 자식 토픽을 트리에서 제거한다.
 */
export function rewindTopicTree(stateInput, isGone) {
  const tree = normalizeTopicTree(stateInput)
  const removed = new Set()
  for (const [id, row] of Object.entries(tree.turns)) {
    if (isGone(row.at, Number(id))) {
      removed.add(Number(id))
      delete tree.turns[id]
    }
  }
  if (!removed.size) return tree
  for (const [tid, topic] of Object.entries(tree.topics)) {
    if (removed.has(topic.startTurn)) delete tree.topics[tid]
  }
  // 부모가 지워진 고아 토픽은 루트로 승격
  for (const topic of Object.values(tree.topics)) {
    if (topic.parent && !tree.topics[topic.parent]) topic.parent = null
  }
  const remaining = Object.values(tree.turns).sort((a, b) => a.n - b.n)
  tree.activeTopic = remaining.length && tree.topics[remaining.at(-1).topic] ? remaining.at(-1).topic : null
  return tree
}

/**
 * 결정 모델(stage: turn)에 넘길 트리 후보 목록과 선행 턴 쌍을 조립한다.
 * 원문이 SQLite에 없을 때는 호출 시점의 대화 기록(textByKey / textByTurn)에서만 복원한다.
 */
export function topicTreePromptCandidates(stateInput, { maxTopics = 8, maxPairs = 8, textByKey = null, textByTurn = null } = {}) {
  const tree = normalizeTopicTree(stateInput)
  const textOf = row => {
    if (!row) return ''
    if (typeof row.user === 'string' && row.user) return row.user
    if (textByKey && row.key && textByKey.has(row.key)) return String(textByKey.get(row.key) ?? '')
    if (textByTurn && textByTurn.has(row.n)) return String(textByTurn.get(row.n) ?? '')
    return ''
  }

  const topics = Object.values(tree.topics)
    .sort((a, b) => b.startTurn - a.startTurn)
    .slice(0, maxTopics)
    .map(t => ({
      id: t.id,
      parent: t.parent,
      summary: textOf(tree.turns[t.startTurn]).slice(0, 140),
    }))
    .filter(t => t.summary)

  const allTurns = Object.values(tree.turns).sort((a, b) => a.n - b.n)
  const originSet = new Set(Object.values(tree.topics).map(t => t.startTurn))
  const recent = allTurns.slice(-Math.max(1, maxPairs))
  const picked = new Map()
  for (const row of allTurns) {
    if (originSet.has(row.n) && picked.size < maxPairs) picked.set(row.n, row)
  }
  for (const row of [...recent].reverse()) {
    if (picked.size < maxPairs) picked.set(row.n, row)
  }
  const pairs = [...picked.values()]
    .sort((a, b) => a.n - b.n)
    .map(row => ({
      n: row.n,
      topic: row.topic,
      user: textOf(row).slice(0, 180),
      ...(row.final ? { final: row.final.slice(0, 180) } : {}),
    }))
    .filter(item => item.user)

  return { topics, pairs }
}
