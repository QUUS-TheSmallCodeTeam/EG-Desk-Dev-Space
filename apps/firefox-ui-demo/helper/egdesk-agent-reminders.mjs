// Flag EGDESK_AGENT_REMINDERS (default off): an Agent says again, at the time agreed, what the person asked it to. Only what the person asked for and confirmed is kept; nothing here speaks up unasked or asks twice.
// Said means written once into that conversation's own history as the Agent's words. No AI engine is called: it costs nothing, works offline and never starts a turn.
// One timer, set for the nearest reminder and only while one waits. A room where something is going on is left alone and looked at again later, sooner when its work ends.
// Exactly once: the message is stored under the reminder's own key before the reminder is closed, so a stop between the two leaves words that are found again, not said again.
import { proposeReminder, reminderClockText } from './egdesk-agent-reminder-parser.mjs'
import { workflowStoreError } from './egdesk-workflow-store.mjs'

/** Without the list of Agent conversations there is no place to say it in, so both switches are needed. */
export function agentRemindersOn(env = process.env) { return env.EGDESK_AGENT_CHAT_LIST === 'on' && env.EGDESK_AGENT_REMINDERS === 'on' }

export const REMINDER_BACKOFF_MS = Object.freeze([15_000, 30_000, 60_000, 120_000, 300_000])
export const REMINDER_MISSED_GRACE_MS = 5 * 60_000 // later than this it says that the time has passed
const MAX_TIMEOUT_MS = 2_147_000_000 // Node's timers count in 32 bits; what is further away takes several
const PER_TICK = 20
const AFTER_WORK_MS = 1000
const AFTER_FAILURE_MS = 60_000 // when not even the postponing could be written
const ROOM_FREED = new Set(['run.completed', 'run.unavailable', 'run.reconciled'])
const NOT_ACTIVE = { deleted: 'agent_deleted', archived: 'agent_archived' }
const refuse = (code, message, httpStatus = 409) => { throw workflowStoreError(code, message, httpStatus) }

/**
 * store: () => the reminders of the workflow store, or null. chat: the chat runtime. chatStore, profiles: () => the open store, or null.
 * projectState: ({ agentId, projectId }) => { status } (may be a promise), or null when Agents have no projects here. broadcast: one event to the screens.
 */
export function createAgentReminderService({ store, chat, chatStore, profiles, projectState = null, broadcast = () => {}, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
  missedGraceMs = REMINDER_MISSED_GRACE_MS, backoffMs = REMINDER_BACKOFF_MS, perTick = PER_TICK, log = line => console.error(`[egdesk-codex-bridge] ${line}`) }) {
  let started = false, closed = false, timer = null, ticking = null
  const postponed = new Set() // the rooms and native conversations something waits for because they were busy
  const records = () => (closed ? null : store()) ?? null
  const needRecords = () => records() ?? refuse('REMINDER_STORE_UNAVAILABLE', 'Reminders cannot be kept just now', 503)
  const problem = (what, error) => log(`${what}: ${error?.code ?? error?.name ?? 'error'}`) // never the words of a reminder
  const tell = (type, reminder, more = {}) => { try { broadcast({ type: `agent.reminder.${type}`, reminder, ...more }) } catch (error) { problem('a reminder could not be shown', error) } }

  function arm(notBefore = 0) {
    if (timer) { clearTimer(timer); timer = null }
    if (!started || closed || ticking) return // a tick sets the timer again when it ends
    let at = notBefore
    try { const next = records()?.next(); if (!next) return; at = Math.max(at, next.nextTryAt ?? next.dueAt) }
    catch (error) { problem('reminders could not be read', error); at = now() + AFTER_FAILURE_MS }
    timer = setTimer(run, Math.min(Math.max(0, at - now()), MAX_TIMEOUT_MS))
    timer?.unref?.()
  }
  function run() {
    timer = null
    if (closed) return Promise.resolve()
    if (ticking) return ticking
    let notBefore = 0
    ticking = Promise.resolve().then(tick).catch(error => { problem('reminders could not be looked at', error); return now() + AFTER_FAILURE_MS }).then(at => { notBefore = at })
      .finally(() => { ticking = null; arm(notBefore) })
    return ticking
  }
  /** What is due now, one after another; the answer is the earliest time to look again. */
  async function tick() {
    let notBefore = 0
    for (const reminder of records()?.due(now(), perTick) ?? []) {
      if (closed) break
      try { await say(reminder) }
      catch (error) {
        problem('a reminder was put off', error)
        try { putOff(reminder) } catch { notBefore = now() + AFTER_FAILURE_MS }
      }
    }
    return notBefore
  }
  function putOff(reminder) {
    const at = now()
    return records()?.defer(reminder.reminderId, { at: at + backoffMs[Math.min(reminder.attempts, backoffMs.length - 1)] }, at)
  }

  async function say({ reminderId, agentId, projectId }) {
    // The only thing here that takes time is asked first. All that follows is one piece: nobody can cancel, send or forget in the middle of it.
    const project = projectId !== null && projectState ? await projectState({ agentId, projectId }) : null
    const kept = records(), reminder = kept?.get(reminderId)
    if (reminder?.status !== 'pending') return
    const talk = chatStore(), agents = profiles()
    if (!talk || !agents) throw workflowStoreError('REMINDER_STORE_UNAVAILABLE', 'The conversation or the Agent cannot be read just now', 503)
    const { clientThreadId, deliveryKey: key } = reminder
    if (chat.deletedConversations.has(clientThreadId)) return void cancelByConversation({ clientThreadId })
    const conversation = talk.getConversation(clientThreadId)
    if (!conversation) return void cancelByConversation({ clientThreadId }, 'room_missing')
    const said = talk.getMessage(clientThreadId, key) // already there: whatever changed since, it was said and is only closed
    const lifecycle = agents.get(agentId)?.lifecycle ?? 'deleted'
    const reason = said ? null : lifecycle !== 'active' ? NOT_ACTIVE[lifecycle] ?? 'agent_disabled' : project && project.status !== 'entrusted' ? 'project_withdrawn'
      : conversation.agent?.profileId !== agentId || chat.isSavedBoardTarget(clientThreadId) ? 'room_agent_changed' : null // the room was given to another Agent, or to several
    if (reason) return void withdrawn([kept.cancel(reminderId, reason, now())])
    if (!said && chat.isRoomBusyForReminder(reminder)) {
      putOff(reminder)
      for (const id of [clientThreadId, reminder.conversationId]) if (id) postponed.add(id)
      return
    }
    const at = now(), missed = said ? said.missed === true : at - reminder.dueAt > missedGraceMs
    const text = said?.text ?? (missed ? `약속하신 시각(${reminderClockText(reminder.dueAt, reminder.tzOffsetMin)})이 지나 지금 말씀드려요. ${reminder.summary}` : `약속하신 시간이 되었어요. ${reminder.summary}`)
    if (!said) talk.appendMessage({ clientThreadId, eventKey: key, localMessageId: key, ts: at, message: { messageId: key, role: 'assistant', text, phase: 'reminder', status: 'complete', reminderId, agentId, agreedAt: reminder.createdAt, dueAt: reminder.dueAt, missed } })
    const done = kept.settle(reminderId, missed ? 'missed_delivered' : 'fired', at)
    if (done) tell('fired', done, { message: { clientThreadId, localMessageId: key, text, missed } })
  }

  /** Tells the screens which reminders were called off, and gives how many. */
  function withdrawn(rows) {
    const gone = rows.filter(Boolean)
    for (const reminder of gone) tell('cancelled', reminder)
    if (gone.length) arm()
    return gone.length
  }
  function cancelByConversation({ clientThreadId, conversationIds = [] }, reason) {
    return withdrawn((records()?.cancelByConversation({ clientThreadId, conversationIds }, now(), reason) ?? []).map(reminder => ({ ...reminder, summary: '', sourceMessageId: null }))) // its words are gone with it
  }

  /** The room as the server knows it: who speaks there and for which project. What the screen says about it is only compared. */
  function roomOf({ agentId, projectId = null, clientThreadId }) {
    const talk = chatStore(), agents = profiles()
    if (!talk || !agents) refuse('REMINDER_STORE_UNAVAILABLE', 'The conversation or the Agent cannot be read just now', 503)
    const conversation = chat.deletedConversations.has(clientThreadId) ? null : talk.getConversation(clientThreadId)
    if (!conversation) refuse('CONVERSATION_NOT_FOUND', 'Local conversation does not exist', 404)
    if (chat.isSavedBoardTarget(clientThreadId)) refuse('REMINDER_ROOM_UNSUPPORTED', 'A room of several cannot keep a reminder')
    if (conversation.agent?.profileId !== agentId) refuse('REMINDER_AGENT_MISMATCH', 'This conversation belongs to another Agent')
    if (agents.get(agentId)?.lifecycle !== 'active') refuse('REMINDER_AGENT_UNAVAILABLE', 'This Agent is not active')
    const own = projectState ? conversation.project?.projectId ?? null : null
    if (projectId !== null && projectId !== own) refuse('REMINDER_PROJECT_MISMATCH', 'This conversation is not of that project')
    return { projectId: own, conversationId: conversation.conversationId ?? null }
  }

  return {
    /** Reads the words and keeps nothing: { proposal, notice }. now: when they were said; without it, now. Whether the time still lies ahead is asked again of this computer's clock when it is kept. */
    propose({ text, now: saidAt = now(), tzOffsetMin = null }) { return proposeReminder({ text, now: saidAt, tzOffsetMin }) },
    /** What the person confirmed. created: false when the same confirmation was kept already. */
    async create(input) {
      needRecords()
      if (typeof input?.agentId !== 'string' || typeof input.clientThreadId !== 'string') refuse('INVALID_REMINDER', 'A reminder needs its Agent and its conversation', 400)
      const { projectId } = roomOf(input)
      if (projectId !== null && (await projectState({ agentId: input.agentId, projectId }))?.status !== 'entrusted') refuse('PROJECT_WITHDRAWN', 'This project was withdrawn from this Agent')
      const made = needRecords().create({ ...input, ...roomOf(input) }, now()) // asked again: the room may have gone or changed hands meanwhile
      if (made.created) { tell('created', made.reminder); arm() }
      return made
    },
    list(query) { return needRecords().list(query) },
    cancel(id) {
      const kept = needRecords(), cancelled = kept.cancel(id, 'user_cancelled', now())
      if (!cancelled) return kept.get(id) ? refuse('REMINDER_NOT_PENDING', 'This reminder no longer waits') : refuse('REMINDER_NOT_FOUND', 'Reminder does not exist', 404)
      withdrawn([cancelled])
      return cancelled
    },
    /** After the bridge listens: nothing works in any room yet, so what is overdue is said now. */
    async start() {
      if (started || closed) return
      started = true
      try { records()?.dropRetries(now()) } catch (error) { problem('reminders could not be read', error) }
      await run()
    },
    /** Work ended in a room something waits for. */
    onChatEvent(event) {
      if (event?.type !== 'chat.event' || !ROOM_FREED.has(event.event)) return
      const { clientThreadId = null, conversationId = null } = event
      if (![clientThreadId, conversationId].some(id => postponed.has(id))) return
      try {
        for (const id of [clientThreadId, conversationId]) postponed.delete(id)
        const at = now()
        if (records()?.hasten({ clientThreadId, conversationId }, { at: at + AFTER_WORK_MS }, at)) arm()
      } catch (error) { problem('a reminder could not be brought forward', error) }
    },
    // The three clean-ups. The look right before speaking stays for what happened while the switch was off.
    cancelByConversation: given => cancelByConversation(given),
    cancelByAgentProject({ agentId, projectId }) { return withdrawn(records()?.cancelByAgentProject({ agentId, projectId }, now()) ?? []) },
    onProfileLifecycle({ profileId, action }) {
      const reason = { delete: 'agent_deleted', archive: 'agent_archived' }[action]
      return reason ? withdrawn(records()?.cancelByAgent(profileId, reason, now()) ?? []) : 0
    },
    /** Before the stores close. What waits stays kept for the next start. */
    async close() {
      closed = true
      if (timer) { clearTimer(timer); timer = null }
      await ticking
    },
  }
}
