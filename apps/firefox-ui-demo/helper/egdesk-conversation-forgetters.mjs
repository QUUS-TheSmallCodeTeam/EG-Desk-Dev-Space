// c28: the per-conversation state that other modules drop when the person deletes a conversation (POST /chat/conversation/forget → chat.forgetConversation → these). The bridge
// (codex-bridge-server.mjs) and the real-engine check register the SAME functions from here, so the check proves the product's own deletion, not a copy of it.
// Each part is optional: a composition that has no briefing bindings (the check) registers the rest. Owner decisions: L2 c17 (a pending reading heard in the deleted
// conversation is withdrawn, it is not memory yet) and L2 c18 (memory in the conversation-temporary scope goes with the conversation; other scopes stay).
// Round g2: the browser act journal on disk (procedures flag) keeps a conversation's acts for 14 days; deleting the conversation drops them now.
import { boardMemberThreadId } from './codex-chat-runtime.mjs'

export const FORGETTER_NAMES = Object.freeze(['briefing_bindings', 'run_requesters', 'work_placement', 'pending_readings', 'conversation_memory', 'procedure_journal'])

// The Agents called in a room of several have conversations of their own under names made from the room's. The room's history says which; a name it
// does not own (another room's, an ordinary conversation's) is not taken from there.
function* roomAgentThreads(store, clientThreadId) {
  if (!store?.getConversation(clientThreadId)) return
  const seen = new Set()
  for (let afterSeq = 0; afterSeq !== null;) {
    const page = store.listEvents(clientThreadId, { afterSeq, limit: 500 })
    for (const { event, details } of page.events) for (const recipient of (event === 'board.routed' && Array.isArray(details?.recipients) ? details.recipients : [])) {
      const id = recipient?.clientThreadId
      if (typeof recipient?.profileId !== 'string' || id !== boardMemberThreadId(clientThreadId, recipient.profileId) || seen.has(id)) continue
      seen.add(id)
      yield id
    }
    afterSeq = page.nextCursor
  }
}

export function registerConversationForgetters(chat, { briefingBindings = null, runRequesters = null, workPlacement = null, turnMemoryConfig = null, procedureJournal = null, boardPresentation = null, chatPictures = null, corrections = null, memoryUpkeep = null, wikiAgentMemory = null, agentReminders = null, procedureAuto = null, boardCollab = null } = {}) {
  if (briefingBindings) chat.onForgetConversation('briefing_bindings', ({ conversationIds }) => conversationIds.reduce((n, id) => n + briefingBindings.forgetConversation(id), 0))
  if (runRequesters) chat.onForgetConversation('run_requesters', ({ clientThreadId, conversationIds }) => (runRequesters.set([clientThreadId, ...conversationIds], null) === 'cleared' ? 1 : 0))
  if (workPlacement) chat.onForgetConversation('work_placement', ({ clientThreadId, conversationIds }) => workPlacement.forget([clientThreadId, ...conversationIds]))
  if (turnMemoryConfig) {
    // Owner decision (L2 c17): a reading heard in the deleted conversation and still pending is withdrawn (it is not memory yet).
    chat.onForgetConversation('pending_readings', ({ clientThreadId }) => turnMemoryConfig.getAdapter().withdrawPendingFrom([clientThreadId]))
    // Owner decision (L2 c18): memory in the conversation-temporary scope goes with the conversation; other scopes stay (deleted under [기억]).
    chat.onForgetConversation('conversation_memory', ({ clientThreadId, messageRefs }) => { const n = turnMemoryConfig.getAdapter().forgetConversation({ clientThreadId, messageRefs }); return n.pages + n.readings + n.pointers })
  }
  if (procedureJournal) chat.onForgetConversation('procedure_journal', ({ clientThreadId }) => procedureJournal.forgetThread(clientThreadId))
  // flag EGDESK_BROWSER_PROCEDURE_AUTO: a shorter way seen in it, or by an Agent called in it, and still waiting for the person's word
  if (procedureAuto) chat.onForgetConversation('procedure_auto', ({ clientThreadId }) => [clientThreadId, ...roomAgentThreads(chat.store, clientThreadId)].reduce((n, id) => n + procedureAuto.forgetThread(id), 0))
  if (boardPresentation?.forgetConversation) chat.onForgetConversation('briefing_prefill', ({ conversationIds }) => conversationIds.reduce((n, id) => n + boardPresentation.forgetConversation(id), 0))
  if (corrections) chat.onForgetConversation('membrain_corrections', ({ conversationIds }) => { conversationIds.forEach(id => corrections.forgetConversation(id)); return 0 }) // words waiting for their memory record, in this process only: nothing stored to count
  if (memoryUpkeep) chat.onForgetConversation('memory_upkeep', ({ clientThreadId, conversationIds }) => memoryUpkeep.forgetConversation({ clientThreadId, conversationIds })) // flag EGDESK_MEMORY_UPKEEP: work still waiting for its turns
  if (wikiAgentMemory) chat.onForgetConversation('wiki_agent_runs', ({ clientThreadId }) => wikiAgentMemory.forgetConversation(clientThreadId)) // flag EGDESK_WIKI_AGENT_READ: in-flight runs tracked for Agent memory attribution
  if (agentReminders) chat.onForgetConversation('agent_reminders', ({ clientThreadId, conversationIds }) => agentReminders.cancelByConversation({ clientThreadId, conversationIds }))
  if (boardCollab) chat.onForgetConversation('board_collab', ({ clientThreadId }) => boardCollab.forgetConversation(clientThreadId)) // flag EGDESK_BOARD_MULTI_COLLAB: what a Board room's members were given, kept in this process for its later messages
  // The pictures sent in it, and those its Agents were given there. This runs before the room's history is deleted; one that cannot be read still loses the room's own.
  if (chatPictures) chat.onForgetConversation('chat_pictures', ({ clientThreadId, boardThreads = [] }) => {
    let count = chatPictures.forgetConversation(clientThreadId)
    for (const id of new Set([...roomAgentThreads(chat.store, clientThreadId), ...boardThreads])) if (id !== clientThreadId) count += chatPictures.forgetConversation(id)
    return count
  })
}
