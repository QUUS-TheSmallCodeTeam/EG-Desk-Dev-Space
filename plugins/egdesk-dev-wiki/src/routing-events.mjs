import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { isNoise } from './selector.mjs'
import { readTail } from './conversation.mjs'
import { bodyOf, hasContextAuthority, renderPage } from './formatter.mjs'
import { assembleTopicFlow, normalizeTopicTree, parseTopicRouteChoice, recordTurnFinal, rewindTopicTree, stripTopicTreeText, topicTreePromptCandidates } from './topic-tree.mjs'

export { assembleTopicFlow, normalizeTopicTree, parseTopicRouteChoice, recordTurnFinal, rewindTopicTree, stripTopicTreeText, topicTreePromptCandidates }

export const PLAN_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'update_plan', 'todo_write']
export function planItems(tool, input) {
  const tasks = input.todos ?? input.plan ?? input.Todos
  if (Array.isArray(tasks)) return tasks.filter(item => item && !['completed', 'deleted', 'done', 'cancelled'].includes(item.status))
    .map(item => item.content ?? item.step ?? item.Content).filter(text => typeof text === 'string' && !isNoise(text)).slice(0, 16)
  if (tool === 'TaskCreate' || tool === 'TaskUpdate') {
    const work = [input.subject, input.description].filter(piece => typeof piece === 'string').join('\n')
    if (!isNoise(work) && !['completed', 'deleted'].includes(input.status)) return [work]
  }
  return []
}

export const routingDigest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const TOPIC_LIMIT = 20
/** 한 주제가 요약 뒤에 다시 부를 쪽의 수. 한 주제로 오래 이어진 대화에서 옛 글이 이번 말의 글보다 먼저 쏟아지지 않게 한다. */
const TOPIC_PAGES = 12
export const messageKey = value => routingDigest(value.slice(0, 600))

/** A correction shares the scope of the page it corrects. Direct decisions and
 * repository rules stay in effect across topics. */
export function topicPages(pages, catalogue) {
  const byId = new Map(catalogue.map(page => [page.id, page]))
  return pages.filter(page => page.corrects
    ? !hasContextAuthority(byId.get(page.corrects) ?? {}) && !page.provenance?.directive
    : !hasContextAuthority(page))
}

// 이어 하라는 말뿐인 문장으로 끝나는 말. 무엇을 이어 할지 든 말은 그 주제로 읽는다.
const ONWARD = /(?:^|[.!?。？！\n])\s*(?:(?:아니|그래|응|네|좋아|그럼|그냥|일단|다시|빨리|얼른|좀)[,\s]*)*(?:계속(?:해서)?|이어서|마저)\s*(?:작업|진행)?\s*(?:해|하자|하세요|해\s*줘요?|해\s*주세요)?[.!~…\s]*$/u

export function topicFrame(previous, text, earlier, linked, pageIds, cue = pageIds[0], options = {}) {
  const key = messageKey(text)
  const prior = previous?.history ?? []
  const topics = previous?.topics ?? (previous ? [{ topic: previous.topic, pages: previous.selected, pending: previous.pending ?? [], active: previous.selected }] : [])
  const found = /^n(0|[1-9]\d?)$/.exec(linked ?? '')
  const reference = found && earlier[Number(found[1])]
  const id = reference && messageKey(reference)
  const known = id && prior.findLast(([hash]) => hash === id)?.[1]
  const exact = prior.findLast(([hash]) => hash === key)?.[1]
  // When no decision link is available, use the leading relevant page.
  // A lower-ranked page shared by two questions does not make them one topic.
  const nearest = cue && topics.find(entry => (entry.cue ?? entry.pages[0]) === cue)
  // 걸린 쪽이 없는 맞장구와 이어 하라는 말은 하던 이야기를 잇는다. 같은 말을 전에 했던 주제로 돌아간 것이 아니다.
  const onward = (!cue || ONWARD.test(text.slice(-200))) && previous?.topic
  const parsedRoute = options.topicRoute ? parseTopicRouteChoice(options.topicRoute, previous?.topic ?? null) : null
  // 새 주제는 모델이 새 이야기라고 한 때만 연다. 모델이 답하지 않은 차례에 걸린 쪽이 앞과 다르다는 것만으로는 이어서 한 말인지 알 수 없다.
  let topic = linked === 'new' ? key : known || id || onward || exact || nearest?.topic || previous?.topic || key
  let parent = null
  let tree = previous?.tree ? normalizeTopicTree(previous.tree) : null
  let requiredFlow = null

  if (parsedRoute && parsedRoute.kind !== 'abstain') {
    const flow = assembleTopicFlow(tree, {
      n: options.turnNo,
      key,
      user: '',
      choice: parsedRoute,
      required: options.topicNeed ?? [],
      snapshotId: options.snapshotId ?? null,
      pageIds,
      cue,
    })
    if (flow.state === 'ready') {
      tree = stripTopicTreeText(flow.tree)
      topic = flow.assigned
      parent = flow.parent
      const childTurns = flow.selected.filter(row => row.topic !== flow.assigned && row.n !== flow.selected.at(-1)?.n).map(row => row.n)
      requiredFlow = { assigned: flow.assigned, parent: flow.parent, turns: flow.selected.map(row => row.n), childDecisionTurns: childTurns, snapshotIds: flow.snapshotIds, edges: flow.edges }
    }
  } else if (options.trackTree || tree) {
    const fallbackChoice = !tree?.topics || !Object.keys(tree.topics).length
      ? { kind: 'separate' }
      : (tree.topics[topic] ? { kind: 'existing', topic } : linked === 'new' ? { kind: 'separate' } : tree.activeTopic ? { kind: 'existing', topic: tree.activeTopic } : { kind: 'separate' })
    const flow = assembleTopicFlow(tree, {
      n: options.turnNo,
      key,
      user: '',
      choice: fallbackChoice,
      topicId: fallbackChoice.kind === 'separate' ? topic : null,
      required: options.topicNeed ?? [],
      snapshotId: options.snapshotId ?? null,
      pageIds,
      cue,
    })
    if (flow.state === 'ready') {
      tree = stripTopicTreeText(flow.tree)
      parent = flow.parent
      const childTurns = flow.selected.filter(row => row.topic !== flow.assigned && row.n !== flow.selected.at(-1)?.n).map(row => row.n)
      requiredFlow = { assigned: flow.assigned, parent: flow.parent, turns: flow.selected.map(row => row.n), childDecisionTurns: childTurns, snapshotIds: flow.snapshotIds, edges: flow.edges }
    }
  }

  return {
    topic,
    ...(parent !== null && { parent }),
    cue,
    selected: pageIds,
    topics,
    history: [...prior, [key, topic, Date.now()]].slice(-TOPIC_LIMIT),
    ...(tree && { tree }),
    ...(requiredFlow && { requiredFlow }),
  }
}

/** 잘못 나뉜 주제(from)를 앞선 주제(into)로 합친다. 앞선 쪽의 이름과 첫 쪽이 남고, 두 주제에 걸린 쪽은 함께 간다. */
export function joinTopics(frame, from, into) {
  const [left, kept] = [from, into].map(topic => frame.topics?.find(entry => entry.topic === topic))
  if (!left || !kept || from === into) return frame
  const both = name => [...new Set([...kept[name], ...left[name]])]
  const entry = { topic: into, cue: kept.cue ?? left.cue, pages: both('pages').slice(0, TOPIC_PAGES), pending: both('pending'), active: both('active') }
  return { ...frame, ...(frame.topic === from && { topic: into, cue: entry.cue, selected: entry.pages, pending: entry.pending }),
    topics: [entry, ...frame.topics.filter(item => item !== left && item !== kept)],
    history: frame.history.map(([key, topic, ...rest]) => [key, topic === from ? into : topic, ...rest]) }
}

/** 되감아 사라진 말에서 고른 주제와 쪽을 거두고, 남은 마지막 말의 주제로 돌아간다. gone은 그때 한 말이 사라졌는지, delivered는 아직 남아 있는 쪽이다. */
export function rewoundTopic(frame, gone, delivered) {
  const history = frame.history.filter(([, , at]) => !gone(at))
  if (history.length === frame.history.length) return frame
  const left = new Set(history.map(([, topic]) => topic)), readable = new Set(delivered)
  const touched = new Set(frame.history.filter(([, , at]) => gone(at)).map(([, topic]) => topic))
  const topics = (frame.topics ?? []).filter(entry => left.has(entry.topic) || !touched.has(entry.topic)).map(entry => {
    const active = entry.active.filter(id => readable.has(id))
    if (!touched.has(entry.topic)) return { ...entry, active }
    // 이어지는 주제에 사라진 말이 보탠 쪽은, 이어 하라는 말에 다시 붙지 않는다.
    const pages = entry.pages.filter(id => readable.has(id))
    return { ...entry, cue: pages.includes(entry.cue) ? entry.cue : pages[0], pages, pending: [], active }
  })
  const now = topics.find(entry => entry.topic === history.at(-1)?.[1])
  const tree = frame.tree ? rewindTopicTree(frame.tree, at => gone(at)) : undefined
  return now ? { topic: now.topic, cue: now.cue, selected: now.pages, pending: now.pending, topics: [now, ...topics.filter(entry => entry !== now)], history, ...(tree && { tree }) } : null
}

/** selected는 이번 말에 고른 쪽, delivered는 이 구간에 이미 준 판이다. 이미 준 전문은 다시 싣지 않으므로 제목을 적는다.
 * 적지 않으면 앞 주제와 함께 끝난 글로 읽힌다. 주제를 옮기지 않아도, 끝났다고 알린 글이 다시 걸리면 알린다. */
export function topicNotice(previous, frame, catalogue, selected = [], delivered = []) {
  if (!previous) return ''
  const scoped = new Set(topicPages(catalogue, catalogue).map(page => page.id)), given = new Set(delivered.map(row => row.key + '@' + row.rev))
  const activeIn = topic => (frame.topics.find(entry => entry.topic === topic)?.active ?? []).filter(id => scoped.has(id))
  const moved = previous.topic !== frame.topic, here = activeIn(frame.topic)
  const elsewhere = new Set(frame.topics.flatMap(entry => entry.topic === frame.topic ? [] : entry.active))
  const still = selected.filter(page => scoped.has(page.id) && given.has(page.id + '@' + page.rev) && (moved || (elsewhere.has(page.id) && !here.includes(page.id))))
  const names = still.slice(0, 6).map(page => `${page.title} [${page.id}]`).join(', ') + (still.length > 6 ? ` 등 ${still.length}쪽` : '')
  const back = moved && here.length > 0
  const childTurns = frame.requiredFlow?.childDecisionTurns ?? []
  return [
    moved && activeIn(previous.topic).some(id => !still.some(page => page.id === id)) && '앞 주제에만 걸렸던 위키 글은 여기서 적용을 마칩니다. 적용 기준과 사람이 정한 것은 계속 효력이 있습니다.',
    back && `앞서 다루던 주제로 돌아왔습니다. ${names ? `앞에서 받은 글을 다시 적용합니다: ${names}` : '그 주제에 걸린 위키 글을 다시 적용합니다.'}`,
    !back && names && `앞에서 받은 글 가운데 이번 말에도 적용되는 것: ${names}`,
    moved && childTurns.length > 0 && `하위 토픽에서 확정된 선행 결정 흐름(턴 ${childTurns.join(', ')})을 함께 이어받습니다.`,
  ].filter(Boolean).join('\n')
}

/** 이번 말에 실제로 맞는다고 볼 쪽. 결정 모델이 고른 것은 모두이고, 낱말로만 고른 것은 첫째뿐이다. 둘째부터는 낱말만 겹친 쪽이 더 많다. */
export const matchedPages = (pages, by) => (by === 'decide' ? pages : pages.slice(0, pages.findIndex(page => !page.corrects) + 1)).map(page => page.id)

/** matched에 없는 쪽은 받은 것으로만 적는다. 이 주제를 잇는 다음 말에 새 판이나 못 실은 글로 다시 부르지 않는다. */
export function rememberTopic(frame, resumed, pending, delivered, matched = frame.selected) {
  const readable = new Set(delivered), found = new Set(resumed)
  const before = frame.topics.find(item => item.topic === frame.topic)
  const ours = new Set([...matched, ...(before?.pages ?? []), ...(before?.pending ?? [])])
  // 이번 말에 걸린 쪽이 앞에 선다.
  const all = [...new Set([...frame.selected.filter(id => found.has(id)), ...resumed])]
  const pages = all.filter(id => ours.has(id)).slice(0, TOPIC_PAGES), left = pending.filter(id => ours.has(id))
  const entry = { topic: frame.topic, cue: frame.cue ?? before?.cue, pages, pending: left, active: [...new Set([...all, ...(before?.active ?? [])])].filter(id => readable.has(id)) }
  return { ...frame, ...(frame.tree && { tree: stripTopicTreeText(frame.tree) }), selected: pages, pending: left, topics: [entry,
    ...frame.topics.filter(item => item.topic !== frame.topic)].slice(0, TOPIC_LIMIT) }
}

/** Only the provider's surviving context can carry a delivered edition across compaction. */
export function compactedEditions(file, provider, pages) {
  const rows = readTail(file).text.split('\n').flatMap(line => {
    try { return [JSON.parse(line)] } catch { return [] }
  })
  const boundary = rows.findLastIndex(row => provider === 'claude'
    ? row?.type === 'system' && row.subtype === 'compact_boundary'
    : row?.type === 'compacted')
  if (boundary < 0) return []
  // Claude는 이번 요약의 경계 줄을 이 훅이 끝난 뒤에 적는다. 경계 뒤에 답이 있으면 지난 요약의 것이고,
  // 그 뒤에 받은 글은 이번 요약으로 사라진다.
  if (provider === 'claude' && rows.slice(boundary + 1).some(row => row?.type === 'assistant')) return []
  const parts = rows.slice(boundary + 1).flatMap(row => {
    if (provider === 'claude') {
      const attachment = row?.attachment
      return row?.type === 'attachment' && attachment?.type === 'hook_additional_context' && Array.isArray(attachment.content)
        ? attachment.content : []
    }
    return row?.type === 'response_item' ? [row.payload] : []
  })
  if (provider !== 'claude') parts.unshift(...(Array.isArray(rows[boundary].payload?.replacement_history)
    ? rows[boundary].payload.replacement_history : []))
  const context = parts.flatMap(part => provider === 'claude' ? (typeof part === 'string' ? [part] : [])
    : part?.type === 'message' && part.role === 'developer' && Array.isArray(part.content)
      ? part.content.filter(item => item?.type === 'input_text' && typeof item.text === 'string').map(item => item.text) : [])
  return pages.filter(page => !page.provenance?.directive && context.some(text => {
    const edition = renderPage(page, { noteLimit: 900, tests: false })
    const fullBody = edition.split('\n', 1)[0] + '\n' + bodyOf(page)
    return text.includes(edition) || text.includes(fullBody)
  }))
}

export function promptReceipt(file, text, pages) {
  if (!file || !text || !pages?.length) return null
  try {
    const info = statSync(file)
    return { identity: `${info.dev}:${info.ino}`, at: info.size, digest: routingDigest(text),
      pages: pages.map(({ id, rev }) => [id, rev]) }
  } catch { return null }
}

const replied = (provider, row) => provider === 'claude' ? row.type === 'assistant' : provider === 'antigravity' ? row.type === 'PLANNER_RESPONSE'
  : row.type === 'response_item' && (row.payload?.role === 'assistant' || /_call$/.test(row.payload?.type))

export function receiptOutcome(file, provider, receipt) {
  if (!receipt) return null
  const { text, identity, offset } = readTail(file)
  if (receipt.identity !== identity) return null
  // Only check closed native records added after the snapshot; a partial final line may still be written.
  const closed = value => value.split('\n').slice(0, -1)
  // 도구를 많이 쓴 차례는 붙은 글이 끝부분보다 앞에 있다. 적어 둔 자리부터 읽되, 답이 시작된 데까지 보였을 때만 없다고 본다.
  const early = receipt.at < offset ? closed(readTail(file, receipt.at).text) : null
  const rows = early ? [...early, ...closed(text)] : closed(Buffer.from(text).subarray(receipt.at - offset).toString('utf8'))
  let completed = false, seen = !early
  for (const [i, line] of rows.entries()) {
    let row
    try { row = JSON.parse(line) } catch { continue }
    seen ||= i < early.length && replied(provider, row)
    if (provider === 'claude') {
      const a = row.attachment
      if (row.type === 'attachment' && a?.type === 'hook_additional_context' && a.hookEvent === 'UserPromptSubmit' &&
          Array.isArray(a.content) && a.content.some(value => typeof value === 'string' && routingDigest(value) === receipt.digest)) return 'received'
      completed ||= row.type === 'assistant' && row.message?.stop_reason === 'end_turn'
    } else if (provider === 'antigravity') {
      if (row.type === 'SYSTEM_MESSAGE' && ['SYSTEM', 'SYSTEM_SDK'].includes(row.source) && typeof row.content === 'string') {
        const text = /<SYSTEM_MESSAGE>\r?\n(?:The following system message was injected by a PreInvocation hook:\r?\n)?([\s\S]*?)\r?\n<\/SYSTEM_MESSAGE>$/.exec(row.content)?.[1]
        if (text && routingDigest(text) === receipt.digest) return 'received'
      }
      completed ||= row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && row.status === 'DONE' && !row.tool_calls?.length
    } else {
      const msg = row.payload
      if (row.type === 'response_item' && msg?.type === 'message' && msg.role === 'developer' && Array.isArray(msg.content) &&
          msg.content.some(item => item?.type === 'input_text' && typeof item.text === 'string' && routingDigest(item.text) === receipt.digest)) return 'received'
      completed ||= row.type === 'event_msg' && msg?.type === 'task_complete'
    }
  }
  return completed && seen ? 'missing' : null
}
