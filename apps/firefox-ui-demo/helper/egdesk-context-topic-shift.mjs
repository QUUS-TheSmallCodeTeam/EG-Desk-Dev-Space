// What was attached for an earlier topic, once the person moves to another one or comes back (switch EGDESK_CONTEXT_TOPIC_TWO_PASS,
// provisional name, default off: the host passes no topicTwoPass and egdesk-context-setup.mjs calls nothing here).
// Two things follow from the topic of a message: one line that tells the engine which attached items still apply, and which items
// it already holds for this topic, so that they are not sent again.

const record = value => value && typeof value === 'object' && !Array.isArray(value)

// Read from the resolved route alone (egdesk-session-topic.mjs includeRouteMeta), never from the words: 'shift' = a new topic,
// 'return' = an earlier topic that is not the last one, 'stay' = the topic of the turn before, 'none' = nothing is known, so nothing is said.
export function topicTransitionOf(route) {
  if (!record(route) || typeof route.topic !== 'string' || typeof route.previousTopic !== 'string') return 'none'
  if (route.topic === route.previousTopic) return 'stay'
  return route.routeKind === 'continue' ? 'return' : route.routeKind === 'separate' || route.routeKind === 'split' ? 'shift' : 'none'
}

// English notes to the engine (not person-facing copy). They speak of the items of the packet only: pages of turn memory have receipts
// of their own and are not sent again because the topic moved.
export const TOPIC_SHIFT_RULE = 'Topic shift: this message moves to a different topic from the preceding turn. The items EG-Desk attached for the previous topic no longer apply unless they are attached again here. Memory pages are not affected.'
export const TOPIC_RETURN_RULE = 'Topic return: this message returns to an earlier topic of this conversation. Set aside the items EG-Desk attached only for the topic in between; the items attached earlier for this topic apply again. Those that have not changed are not repeated here. Memory pages are not affected.'
const RULES = Object.freeze({ shift: `\n\n${TOPIC_SHIFT_RULE}`, return: `\n\n${TOPIC_RETURN_RULE}` })

// rows: the selected rows in priority order. heldFor({ transition, topic }) → Map(item id → delivery key of what was sent) | null (the
// host's receipts). unsettled: a move to another topic was sent with a turn that did not complete. The topic record still has the topic before it, but the engine may
// have been told to set that one aside, so a message that stays is told as a return. Never left out: a guarded row (it has receipts of its own), a pinned one, a corrected one and a quoted event.
export async function topicShift({ heldFor = null, unsettled = false } = {}, { route, rows, keyOf }) {
  const told = topicTransitionOf(route), transition = unsettled && told === 'stay' ? 'return' : told
  const sent = heldFor?.({ transition, topic: route?.topic ?? null })
  const held = new Set()
  if (sent instanceof Map && sent.size) for (const row of rows) {
    const { candidate } = row
    if (candidate.mayRead || candidate.mandatory || row.reason === 'corrected' || row.quotedEventRecord || !sent.has(candidate.id)) continue
    if (sent.get(candidate.id) === await keyOf(candidate)) held.add(row)
  }
  return { rule: RULES[transition] ?? '', held: held.size, rows: held.size ? rows.filter(row => !held.has(row)) : rows }
}
