import { types } from 'node:util'
import { DecisionError } from './egdesk-decision-client.mjs'

// One rule for everything that leaves for the Decision model: it is a model like the others, so it follows the SAME
// data-sharing permissions as the subjective models of this run, and nothing more.
//   - There is no Decision-specific consent, switch or allow-list here. A permission exists only because the run's own
//     model permissions already say the subjective model may receive that class of data.
//   - A kind that is not allowed for the models is not sent to Decisions either: the guarded client refuses BEFORE any key
//     lookup or request (zero requests), with the closed code `evidence_unavailable`, and every feature already falls back
//     on a DecisionError exactly as it does for an outage.
//   - An unknown kind is refused.
// `mode` (off / advisory / on) and the saved key stay what they were: they decide whether Decisions is used at all.
export const EGRESS_KINDS = Object.freeze({
  terminal_output: Object.freeze({ data: 'terminal', governedBy: 'Agent tool ceiling: terminal (none = no terminal output reaches any model)' }),
  command_output: Object.freeze({ data: Object.freeze(['terminal', 'run']), governedBy: 'Output of commands this run\'s own engine executed, which the run\'s model already receives: Agent tool ceiling terminal (none = the Agent runs no commands) and a live run. A Terminal card\'s output is NOT this kind' }),
  terminal_command: Object.freeze({ data: 'terminal', governedBy: 'Agent tool ceiling: terminal (none = the Agent runs no commands, so none are scored)' }),
  page_text: Object.freeze({ data: 'browser', governedBy: 'Agent tool ceiling: browser (none = no page text) and this run\'s selected Browser Card grant' }),
  browser_task_record: Object.freeze({ data: 'browser', governedBy: 'Agent tool ceiling: browser and this run\'s selected Browser Card grant (records of the Browser task)' }),
  canvas_text: Object.freeze({ data: 'canvas', governedBy: 'Per-card maySend (host-computed: may this card go to a model) for step texts and card labels' }),
  run_facts: Object.freeze({ data: 'run', governedBy: 'This run\'s own state as numbers and closed labels only (heartbeat elapsed times, the current phase, step counts, whether the Agent asked a question); never text of the run, the person or a model' }),
  run_text: Object.freeze({ data: 'run', governedBy: 'This run\'s own conversation text, which its model already receives or wrote: the person\'s request, the Agent\'s notes to itself, the names of the tools it runs and the messages already posted in this run (bounded quotes for the heartbeat\'s message questions)' }),
  draft_text: Object.freeze({ data: 'run', governedBy: 'The run\'s own evidence: catalog items only by the kinds the model itself received; tool outputs stay content-free references' }),
  memory_page: Object.freeze({ data: 'memory', governedBy: 'Memory scope of this DM/Agent (allowsPage: the page\'s own guard plus the scope the answering model may read)' }),
  speech_history: Object.freeze({ data: 'speech', governedBy: 'Per-DM speech reuse consent (the same consent that lets the answering model see past utterances)' }),
  previous_reply: Object.freeze({ data: 'thread', governedBy: 'The assistant message right before this turn, which the answering model holds in its own native thread (same thread, completed turns, not compacted; Codex only, where compaction is reported). A bounded excerpt, quoted as data (L7 c22)' }),
  topic_history: Object.freeze({ data: 'topic', governedBy: 'Per-DM topic memory consent (the same consent that lets the answering model see past turns)' }),
  // L1 c20: the words the person typed into the Desk's search field, before anything was sent. No structure lets ANY model see them (the
  // field promises to search this device first), and Decisions gets no permission of its own, so this kind is refused by every gate: its
  // class is not a model data class. It opens only if the owner decides a permission that covers all models (owner decision pending).
  hud_text: Object.freeze({ data: 'hud', governedBy: 'No model permission covers typed search-field text yet: refused everywhere (owner decision pending)' }),
  // L7 c37 (prefetch): the relative paths, sizes and dates of the files of the folder the run's engine works in: the engine reads that folder itself, so the decision model may read its listing.
  // Never file text (that goes to the engine only; u5: the draft check may read the text of a prefetched file the ENGINE was given, as evidence kind 'file', class 'files', behind EGDESK_DRAFT_CHECK_FILES). Open only when the run has a bound working folder the engine may read (workspaceRead).
  workspace_names: Object.freeze({ data: 'files', governedBy: 'The run\'s own working folder, which its engine reads: only the listing (path, size, date), only for a run with a bound folder' }),
  // U1 B1 (EG-Desk's own computer tools): pixels of a Mac window and the labels read from it. They go to the run's engine model only; no model
  // permission covers the decision model, so this kind is refused by every gate (owner decision pending, same as hud_text).
  screen_capture: Object.freeze({ data: 'screen', governedBy: 'No model permission covers a screen image yet: the pixels of a window the Agent looked at go to the run\'s engine model only, never to the decision model (owner decision pending)' }),
  // u5 (observe first): the names of the open apps that EG-Desk's own list_apps returned (never an app the provider denies), asked of the decision model to pick the one the person means. The run's engine model
  // receives the same list as the result of its own list_apps call, so this is the run's own data (PROPOSAL until the owner confirms: window titles, elements and pixels are NOT covered, see screen_capture).
  app_names: Object.freeze({ data: 'run', governedBy: 'The names of the apps EG-Desk\'s own list_apps returned for this run (denied apps are never listed), which the run\'s engine model receives in the same tool result; never a window title, an element or a picture' }),
  board_excerpt: Object.freeze({ data: 'board', governedBy: 'This Board ask itself: the owner chose and confirmed a run that sends the approved public excerpts to the drafting model. An extract-only ask sends them to no model, so not to Decisions either' }),
})
// Requests that carry NO data of any class: one fixed body each, byte for byte (c18, the idle warm-up). They are not in EGRESS_KINDS because a
// kind is a class of the run's data that a model permission opens; these have nothing to open. The gate lets exactly this body through
// (guardContentFree) and refuses anything else under the name, so the name cannot be used to send data.
export const CONTENT_FREE_REQUESTS = Object.freeze({
  warmup: Object.freeze({
    input: 'EG-Desk warm-up',
    questions: Object.freeze([Object.freeze({ type: 'predicate', name: 'warmup_check', instructions: 'Is the input a warm-up message?' })]),
    governedBy: 'No data: a fixed message that names no person, run, page or text (the same shape as the key check). Sent only after a long idle, only when the Decisions mode is not off and a key is saved (egdesk-decision-warmup.mjs)',
  }),
})
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  !types.isProxy(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
const ownDataValue = (object, key) => {
  const desc = Object.getOwnPropertyDescriptor(object, key)
  return desc && 'value' in desc ? desc.value : undefined
}
const samePlainQuestion = (actual, expected) => {
  if (!isPlainObject(actual)) return false
  const expectedKeys = Object.keys(expected)
  if (Reflect.ownKeys(actual).length !== expectedKeys.length) return false
  return expectedKeys.every(key => {
    const desc = Object.getOwnPropertyDescriptor(actual, key)
    return Boolean(desc && 'value' in desc && desc.value === expected[key])
  })
}
function sanitizeContentFreeRequest(name, request) {
  if (typeof name !== 'string' || !Object.hasOwn(CONTENT_FREE_REQUESTS, name)) return null
  const fixed = CONTENT_FREE_REQUESTS[name]
  if (!isPlainObject(request)) return null
  const keys = Reflect.ownKeys(request)
  if (!keys.every(key => typeof key === 'string' && ['input', 'questions', 'timeoutMs', 'signal'].includes(key))) return null
  const input = ownDataValue(request, 'input')
  const questions = ownDataValue(request, 'questions')
  if (input !== fixed.input || !Array.isArray(questions) || types.isProxy(questions) ||
      Object.getPrototypeOf(questions) !== Array.prototype ||
      questions.length !== fixed.questions.length ||
      Reflect.ownKeys(questions).length !== fixed.questions.length + 1) return null
  for (let i = 0; i < fixed.questions.length; i++) {
    const desc = Object.getOwnPropertyDescriptor(questions, i)
    if (!desc || !('value' in desc) || !samePlainQuestion(desc.value, fixed.questions[i])) return null
  }
  const clean = { input: fixed.input, questions: fixed.questions }
  if (Object.hasOwn(request, 'timeoutMs')) {
    const timeoutMs = ownDataValue(request, 'timeoutMs')
    if (timeoutMs !== undefined) {
      if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return null
      clean.timeoutMs = timeoutMs
    }
  }
  if (Object.hasOwn(request, 'signal')) {
    const signal = ownDataValue(request, 'signal')
    if (signal !== undefined) {
      if (!(signal instanceof AbortSignal)) return null
      clean.signal = signal
    }
  }
  return clean
}
const DATA_CLASSES = Object.freeze(['terminal', 'browser', 'canvas', 'run', 'memory', 'speech', 'topic', 'board', 'thread', 'files'])
// Evidence kinds a draft-check catalog may carry, and the data class that already lets a model see them.
// Items of the decision context packet were already admitted for this run's answering model, so they count as the run's own data.
// run_state: what the run is doing now, from the runtime's own facts (the heartbeat's material a message was composed from).
const EVIDENCE_CLASS = Object.freeze({ source: 'run', document: 'run', conversation: 'run', timeline: 'run', board: 'run', run_state: 'run', memory: 'memory', terminal: 'terminal', browser: 'browser', file: 'files' })

/**
 * modelDataPermissions({ toolCeiling, browserGranted, canvasMaySend, memoryScope, speechConsent, topicConsent, runActive, boardExcerptsToModel })
 * Derived ONLY from the structures that already govern the subjective models:
 *   toolCeiling: the run's effective Agent tool ceiling (codex-chat-tool-ceiling.mjs) or null for none
 *   browserGranted: the run has a selected Browser Card grant (run.browserBinding.cards)
 *   canvasMaySend: at least one selected canvas card the host marked maySend
 *   memoryScope: the memory scope object the answering model's packet is built with, or null
 *   speechConsent / topicConsent: per-DM consent states for reusing past utterances / turns
 *   runActive: there is a run whose answer text and evidence the model owns
 *   boardExcerptsToModel: this Board ask sends the owner-approved excerpts to a model (the drafting model of a confirmed draft run)
 *   threadReply: the answering model holds the previous assistant message in its own live native thread (mid-session, not compacted)
 */
export function modelDataPermissions(options = {}) {
  const { toolCeiling = null, browserGranted = false, canvasMaySend = false, memoryScope = null, speechConsent = false, topicConsent = false, runActive = false, boardExcerptsToModel = false, workspaceRead = false, threadReply = false } =
    options && typeof options === 'object' && !Array.isArray(options) ? options : {}
  const ceiling = toolCeiling && typeof toolCeiling === 'object' && !Array.isArray(toolCeiling) ? toolCeiling : null
  const terminalAllowed = !ceiling || !Object.hasOwn(ceiling, 'terminal') || ceiling.terminal === undefined || ['ask', 'allow'].includes(ceiling.terminal)
  const browserCeilingAllowed = !ceiling || !Object.hasOwn(ceiling, 'browser') || ceiling.browser === undefined || ['observe', 'interact'].includes(ceiling.browser)
  return Object.freeze({
    terminal: terminalAllowed,
    browser: browserGranted === true && browserCeilingAllowed,
    canvas: canvasMaySend === true,
    run: runActive === true,
    memory: memoryScope !== null && typeof memoryScope === 'object' && !Array.isArray(memoryScope),
    speech: speechConsent === true,
    topic: topicConsent === true,
    board: boardExcerptsToModel === true,
    thread: threadReply === true,
    files: workspaceRead === true,
  })
}

/** The gate for one run's permissions. Anything not in the table, or whose class is false, is refused. */
export function createEgressGate(permissions) {
  const perms = Object.create(null)
  if (permissions && typeof permissions === 'object' && !Array.isArray(permissions)) {
    for (const name of DATA_CLASSES) {
      const desc = Object.getOwnPropertyDescriptor(permissions, name)
      perms[name] = Boolean(desc && 'value' in desc && desc.value === true)
    }
  }
  Object.freeze(perms)
  const allows = kind => {
    if (typeof kind !== 'string' || !Object.hasOwn(EGRESS_KINDS, kind)) return false
    const entry = EGRESS_KINDS[kind]
    // A kind may need more than one class (all of them).
    const classes = Array.isArray(entry.data) ? entry.data : [entry.data]
    return classes.length > 0 && classes.every(name => DATA_CLASSES.includes(name) && perms[name] === true)
  }
  const refuse = () => new DecisionError('evidence_unavailable', 'This kind of data is not allowed for models in this run, so it is not sent to the decision model either')
  return Object.freeze({
    allows,
    require(kind) { if (!allows(kind)) throw refuse() },
    /** A client whose decide() refuses before any key lookup or request when a declared kind is not allowed. */
    guardClient(client, kinds) {
      const list = Array.isArray(kinds) ? [...kinds] : [kinds]
      return Object.freeze({ ...(client && typeof client === 'object' ? client : {}),
        async decide(request) {
          if (list.length === 0) throw refuse()
          for (const kind of list) if (!allows(kind)) throw refuse()
          return client.decide(request)
        } })
    },
    /** A client whose decide() sends only the fixed content-free request registered under `name` (CONTENT_FREE_REQUESTS); anything else is refused before any key lookup. */
    guardContentFree(client, name) {
      return Object.freeze({ ...(client && typeof client === 'object' ? client : {}),
        async decide(request) {
          const clean = sanitizeContentFreeRequest(name, request)
          if (!clean) throw refuse()
          return client.decide(clean)
        } })
    },
    /** Evidence items for a draft-check catalog: keep an item only when the class its kind belongs to is allowed; opaque references stay. */
    filterEvidence(items) {
      return (Array.isArray(items) ? items : []).filter(item =>
        item !== null && typeof item === 'object' &&
        (item.opaque === true || (typeof item.kind === 'string' && Object.hasOwn(EVIDENCE_CLASS, item.kind) && perms[EVIDENCE_CLASS[item.kind]] === true)))
    },
    /** A memory scope that can only narrow: the original rule AND the memory class. */
    memoryScope(scope) {
      return {
        allows: page => {
          if (perms.memory !== true) return false
          try {
            return typeof scope?.allows === 'function' ? scope.allows(page) === true : Array.isArray(scope?.allowedScopes) && scope.allowedScopes.includes(page?.scope)
          } catch { return false }
        },
      }
    },
  })
}

/** Every file that sends a Decision request and the kinds it may declare. A new call site must be added here (a test scans the code). */
export const EGRESS_SITES = Object.freeze({
  'codex-chat-runtime.mjs': ['previous_reply', 'speech_history', 'topic_history', 'memory_page', 'draft_text', 'run_facts', 'page_text', 'browser_task_record', 'terminal_command'],
  'egdesk-board-presentation-http.mjs': ['canvas_text', 'board_arrangement: explicit owner confirm, coarse descriptors only',
    'briefing_judgments: /decision/briefing-placement (counts only), -reuse and -check (card labels, short summaries, step texts) are each asked of the gate with canvas_text by runBriefingFlow before they are sent',
    'briefing_skeleton: /decision/briefing-skeleton (the request of the run and, in the place request, the run\'s own answer as draft_text, the turn\'s memory materials as memory_page, card labels as canvas_text) asked of the gate by runSkeletonFlow before anything is sent; without draft_text nothing is asked, without memory_page there are no materials, without canvas_text no existing card is listed'],
  'egdesk-board-agent-context.mjs': ['board_excerpt'],
  'egdesk-observe-first.mjs': ['run_text: the person\'s own message (up to 600 characters) and the fixed description of the observe action', 'app_names: the names and bundle ids of the open apps EG-Desk\'s own list_apps returned (denied apps never), asked once to pick the one the person means; never a window title, an element or a picture'],
  'egdesk-decision-first-commands.mjs': ['run_text: the person\'s own message (up to 600 characters) and EG-Desk\'s fixed descriptions of the options built from the folder; never a script body or a command the person typed'],
  'egdesk-chat-choice.mjs': ['dm_chooser: the user\'s own typed question and options, confirmed in the panel'],
  'egdesk-browser-reflex.mjs': ['page_text'],
  'egdesk-browser-motion.mjs': ['page_text'], // scoped Browser client; only the user goal text for browser.requested_motion
  'egdesk-browser-authority.mjs': ['page_text'], // scoped Browser client; only the source quote and proposed task
  'egdesk-browser-task.mjs': ['page_text'],
  'egdesk-browser-choice-reply.mjs': ['page_text'], // browser.choice_reply: resolves which listed choice candidate the person picked, through the Browser scope's page_text gate
  'egdesk-browser-procedure-match.mjs': ['page_text'], // EGDESK_BROWSER_PROCEDURE_AUTO (default off): the person's words, the task, the Card's host and, of at most 8 saved procedures, the name, the kinds of steps and the names of the values; never a value, an address or page text. Through the Browser scope's page_text gate, like the loop's own steps
  'egdesk-browser-field-text.mjs': ['page_text'], // L8 a1: the field-text choice (the spans of the person's message and the goal, the field's label and the host), through the Browser scope's page_text gate, like the loop's own steps
  'egdesk-entry-placeless-measure.mjs': ['page_text'], // L8 c43: measurement only: the entry request (the message, the open card's title, host and first lines) exactly as the product sends it
  'egdesk-browser-open-item-combined.mjs': ['run_text', 'terminal_command', 'browser_task_record', 'page_text'], // L8 c42: measurement only: the resolver's request for a browser task and another open item, as the runtime sends it
  'egdesk-ordinal-step-measure.mjs': ['page_text', 'browser_task_record'], // L8 c44: measurement only: the objective step request (the goal, the person's reply with the asked list, the page's text) exactly as the product sends it
  'egdesk-browser-open-items.mjs': ['browser_task_record', 'page_text'], // L8 c37: the open task's goal and question, and the message, as yes/no predicates
  'egdesk-real-engine-browser-loop-hook.mjs': ['page_text'], // L8 c34: forwards the product's own browser-entry and step requests of a fixture turn (a logging wrapper; it declares nothing of its own)
  'egdesk-context-setup.mjs': ['speech_history', 'topic_history', 'memory_page', 'run_text: the person\'s message and, when EGDESK_MEMBRAIN_RECENT_CONTEXT is on, as context only up to 3 earlier human messages of the same conversation (500 characters each, never an Agent\'s words, never another conversation)'],
  // Memory step 3 (switch EGDESK_CONTEXT_TOPIC_TWO_PASS, provisional name, default off): the second choice of the same turn, under the same client, consent and budget as egdesk-context-setup.mjs above.
  'egdesk-context-two-pass.mjs': ['memory_page: the opening (at most 600 characters, secrets masked) of at most 6 ontology records whose title and summary the first request already showed; never a folder file, a place card, a Board, a selected source or past talk', 'previous_reply', 'run_text: the person\'s message'],
  // Round k (L76): MemBrain's structure judgment for a plan change: the person's message (run_text) and the plan's parts and same-type concept labels from the ontology (memory_page), the same
  // classes the plan-change proposal (planTimelineTransition, above) already sends for that proposal. Nothing is written by the call.
  // Round m (L171): the screen -> code -> data walk (EGDESK_SCREEN_CONTEXT, default off): the person's message (run_text, plus up to 3 earlier human messages as context only when passed) and LABELS of the static code map (screen areas, element testids, file#function names, endpoint paths, table names) and of the visible windows' kinds and titles from the screen snapshot. No database row value and no file text is ever sent; recent rows are read only afterwards to write the packet. Nothing is written by the call.
  'egdesk-screen-context.mjs': ['run_text: the person\'s message (and, as context only, up to 3 earlier human messages of the same conversation)', 'screen_labels: code and screen labels of the static map and the visible window kinds/titles; no row values (L217, EGDESK_SCREEN_TWO_STEP: the same labels in one more request, grouped by source file name with a few element labels of that file)'],
  // Round m follow-up (EGDESK_MEMBRAIN_AUTO): the question whether a person's next message cancels or corrects what MemBrain just recorded: run_text only: the person's message and the record's subject name and first 200 characters of the recorded text (the person's own earlier message or the clipped answer they asked to remember; never an Agent's words, never another conversation). Only up to 3 human messages after an automatic record.
  // Flag EGDESK_CHAT_SETTINGS_BY_TALK: whether the person's message asks to answer more carefully or faster: run_text only (the message; the engine's name, the current effort and the offered effort names are closed labels).
  // Flag EGDESK_PROCEDURE_BY_TALK (default off): whether the person's message corrects the conversation's saved procedure (procedure_edit_confirm) and which step it means (procedure_edit_step), one request:
  // run_text only (the message). Of the procedure only closed facts travel: each step's number, its operation name (fill, click, ...) and its confirm kind (submit, payment, delete), the number of the step the
  // conversation's last run reached, and whether a change or a question is open. No step label (it is page text: that would need this run's Browser grant, which a finished turn no longer proves), no procedure name, no value.
  'egdesk-procedure-talk.mjs': ['run_text: the person\'s message (EGDESK_PROCEDURE_BY_TALK, default off) and closed facts of the procedure: step numbers, operation names, confirm kinds; never a step label, a name or a value'],
  'egdesk-chat-settings-talk.mjs': ['run_text: the person\'s message (EGDESK_CHAT_SETTINGS_BY_TALK, default off) and the conversation\'s engine name, current effort and offered effort names'],
  // Flag EGDESK_BOARD_BIND_BY_TALK: whether the person's message asks to connect this Board Thread to a Board, disconnect it or take that back: the message (run_text) and
  // the names of the saved Boards with the connected one marked. Board names go to the decision model under round k decision 3 (a Board's name and path may, card names and memos never).
  'egdesk-board-bind-talk.mjs': ['run_text: the person\'s message (EGDESK_BOARD_BIND_BY_TALK, default off; Board Threads only)', 'board_names: the names of the saved Boards (at most 40, 80 characters each) and which one this Board Thread is connected to; never a card name, a memo or anything on a Board'],
  // Flag EGDESK_RUN_PROJECT_BY_TALK: whether the person's message asks to do this request in another project: the message (run_text) and NAMES only: the current project's
  // display name and, for at most 8 candidates, the Board's title and the project folder's display name (round k decision 3 already lets a Board's name go). Never a path, a root or an id.
  'egdesk-run-project-talk.mjs': ['run_text: the person\'s message (EGDESK_RUN_PROJECT_BY_TALK, default off) and, as names only, the current run project\'s display name and at most 8 candidates\' Board titles and project folder display names; no paths, no roots, no ids'],
  // Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK: whether the person's message asks to put a card into a Board, take it out or take that back (board_membership_intent with its card and Board parts, one request):
  // the message (run_text), the names of the open Boards (round k decision 3: a Board's name may, card names and memos never) and at most two cards as numbers with kind, focus and Board number.
  'egdesk-board-membership-talk.mjs': ['run_text: the person\'s message (EGDESK_BOARD_MEMBERSHIP_BY_TALK, default off; DM conversations only)', 'board_names: the names of the open Boards (at most 40, 80 characters each)', 'card_facts: at most two cards (the focused card and the conversation\'s own chat card) as numbers with their kind, whether focused, whether the conversation\'s own card, and their Board\'s number; never a card name, a memo or anything on a card or Board'],
  // Flag EGDESK_SHOW_BY_TALK: whether the person's message asks to be shown a card on the Desk (show_card_pick, one question): the message (run_text) and the open cards as numbers with kind, focus and own-chat-card only.
  'egdesk-show-by-talk.mjs': ['run_text: the person\'s message (EGDESK_SHOW_BY_TALK, default off; DM conversations only)', 'card_facts: at most 30 open cards as numbers with their kind, whether focused and whether the conversation\'s own chat card; never a card name, id, place, memo, Board name or anything on a card'],
  // Flag EGDESK_BOARD_OPEN_BY_TALK (round p, lane BOARDOPEN): whether the person's message asks to open or switch to a saved Board or to go back to the one before (board_open_pick, one question): the message (run_text) and the saved Boards' names with the one in view marked (the Board bind flow already sends the same; round k decision 3).
  'egdesk-board-open-talk.mjs': ['run_text: the person\'s message (EGDESK_BOARD_OPEN_BY_TALK, default off; DM conversations only)', 'board_names: the names of the saved Boards (at most 40, 80 characters each), which one is in view and, within 3 turns of a switch made this way, which one was in view before; never a card name, a memo or anything on a Board'],
  // Flag EGDESK_MEMORY_SHOW_BY_TALK (round p, lane MEMSHOW): whether the person's message asks to see what is remembered about one of the ontology concepts (memory_show_pick, one question): the message (run_text) and the concepts' names by number (the names the Ontology window shows itself).
  'egdesk-memory-flow-talk.mjs': ['run_text: the message', 'concept_names: numbered names only; no fact values, ids or sources'],
  'egdesk-memory-show-talk.mjs': ['run_text: the person\'s message (EGDESK_MEMORY_SHOW_BY_TALK, default off; DM conversations only)', 'concept_names: the names of at most 40 concepts of the ontology graph by number (80 characters each; the window\'s own names, Agent-only records included as the window lists them); never a fact\'s text, a memo, an id or a card name'],
  // Flag EGDESK_MEMO_BY_TALK: whether the person's message asks to keep something as a memo card or to take the last such memo back (memo_by_talk_intent, one question): the message (run_text) and two yes/no facts only.
  'egdesk-memo-by-talk.mjs': ['run_text: the person\'s message (EGDESK_MEMO_BY_TALK, default off; DM conversations only)', 'memo_facts: three yes/no facts (an answer to the message exists; an answer given before the message exists; a memo kept by talk in the last 3 messages is still open); never the answer\'s text, a memo\'s text, a card name or id'],
  // Flag EGDESK_TALK_UNDO_LAYOUT (round z+ Z-S4 / G2-10): whether the person's message asks to undo or redo recent manual card placement (talk_undo_layout_intent, one question): the message (run_text) and closed layout-history facts only.
  'egdesk-talk-undo-layout.mjs': ['run_text: the person\'s message (EGDESK_TALK_UNDO_LAYOUT, default off; DM conversations only)', 'layout_facts: two yes/no facts (canUndo, canRedo) and one closed step kind (move/resize/arrange/group/none); never card names, titles, URLs, coordinates, IDs, or memo text'],
  // Round z+ Z-DM-3 (memory_evidence.followup): whether a human message asks for the reason, basis, calculation method, or source of the immediately preceding assistant answer that had memory evidence.
  'egdesk-memory-evidence.mjs': ['run_text: the person\'s message only (memory_evidence.followup; called only when the immediately preceding public answer in this verified DM has active stored memory evidence; never any stored evidence text, handle, or prior answer text)'],
  'egdesk-membrain-dream-gate.mjs': ['run_text: current and earlier person messages from this conversation and profile, never assistant replies', 'memory_page: the scoped ontology slice for the exact and missing checks, and when the internal candidate-selection option is on, short titles and structure only of permission-filtered ontology candidates; masked or oversized inputs are not sent'],
  'egdesk-membrain-conflict.mjs': ['run_text: the person\'s message and up to 3 earlier recorded values (200 characters each, with their dates) of the same listed thing and the same scope (EGDESK_MEMBRAIN_CONFLICT, default off; only with EGDESK_MEMBRAIN_AUTO; one call only when such a value exists; never another conversation\'s or another Agent\'s record)', 'memory_page'],
  'egdesk-membrain-auto.mjs': ['run_text: the person\'s message and the just-recorded item\'s subject name and first 200 characters of the recorded text (EGDESK_MEMBRAIN_AUTO, default off; only within 3 human messages after an automatic record of the same conversation), plus membrain_forbid_intent (the person\'s message only) and membrain_forbid_target (only when forbid intent is accepted)', 'memory_page: active fact labels/summaries of the turn\'s own scope for membrain_forbid_target only when membrain_forbid_intent is accepted as forbid'],
  'egdesk-membrain-ontology.mjs': ['run_text: the person\'s message and, when EGDESK_MEMBRAIN_RECENT_CONTEXT is on, as context only up to 3 earlier human messages of the same conversation (500 characters each, never an Agent\'s words, never another conversation); the completion check (EGDESK_MEMBRAIN_COMPLETE_CHECK) sends the same message and the plan\'s part labels; with EGDESK_MEMBRAIN_SPLIT on (round m, L194) the same message is also judged piece by piece: up to 3 sentences of it, each one as the message with the whole message as context only (same data, more calls); with EGDESK_MEMBRAIN_SPLIT_BATCH also on (round m, L206) the first-stage questions of all pieces travel in one request: the pieces\' text (up to 3 sentences, plus the whole message as context for each) under numbered inputs, the same questions as before with the piece number in their names (same data, fewer calls); EGDESK_MEMBRAIN_UNSURE with AUTO: explicit keep replays the original message and turn through the same judgments, except the chosen statement is answered locally', 'memory_page'],
  // Round l (L101): MemBrain's creation judgment (is the message the present state or a plan of a real thing, and which listed subject): the person's message (run_text) and the subjects' names and parts from the ontology (memory_page), the same classes as the proposals above. Nothing is written by the call.
  'egdesk-membrain-create.mjs': ['run_text: the person\'s message and, as context only, up to 3 earlier human messages of the same conversation (500 characters each, never an Agent\'s words, never another conversation)', 'memory_page'],
  // Round l (L114): MemBrain's fact judgment (is the message a concrete fact about a listed thing, and which): the person's message (run_text) and the listed things' names and one-line summaries from the ontology (memory_page), the same classes as the creation judgment above. An Agent's turn lists the common layer and its own records only. Nothing is written by the call.
  'egdesk-membrain-split-batch.mjs': ['run_text: only with EGDESK_MEMBRAIN_SPLIT and EGDESK_MEMBRAIN_SPLIT_BATCH on (round m, L206): the pieces of the message (up to 3 sentences) and the whole message as context, under numbered inputs in one request; it hands requests to the decision client the other membrain files build and adds no data of its own', 'memory_page'],
  'egdesk-membrain-facts.mjs': ['run_text: the person\'s message and, as context only, up to 3 earlier human messages of the same conversation (500 characters each, never an Agent\'s words, never another conversation); only when EGDESK_MEMBRAIN_REMEMBER_PREV is on (round m, L169, not approved yet) also the assistant\'s previous answer of that conversation, secrets masked, at most 1500 characters (L193: the pointing question shows all of it, and when the message points at it the fact and statement judgments read the message and this answer together); with EGDESK_MEMBRAIN_GUIDE on (round m, L200/L208, not approved yet) the fact kind question is unchanged; with EGDESK_MEMBRAIN_RESEARCH on (round m, L215, not approved yet, needs the facts and new-thing flags) only the wording of the fact kind and new-thing question descriptions widens to what the person researched or was told for work about other companies or the market (no new content is sent); only when its answer is other (or under the threshold) one follow-up call asks whether the message leaves a guideline (the same message text, and the same listed thing names when things are listed), no new content is sent, and the engine-side naming prompt for a guideline carries the same message text already sent for new things', 'memory_page'],
  // Round l (L107): DEVELOPMENT TOOL, not the app (nothing in the app imports it): the decision-model comparison frame. It rebuilds the questions EG-Desk makes for the round-l scenario
  // sentences (planTimelineTransition, planStructureChange, prepareTurnContext) and sends them to the providers it is given, each with the options in other orders. What it sends is run_text (the
  // public synthetic scenario sentence) and memory_page (plan and concept labels/summaries of the public seed ontology), each asked of the shared gate (guardClient) before any request. No user data.
  'egdesk-decision-compare.mjs': ['run_text: development tool; the public synthetic scenario sentences', 'run_text: development tool; --live-screen sends the sentences of the evaluation set Main passes (owner-approved masked cases, kept outside the repository) with code and screen labels of the static map, never database row values', 'memory_page: development tool; labels and summaries of the public seed ontology only'],
  'egdesk-conversation-flow.mjs': ['run_facts'],
  // Work placement (L1 cycle 12): where a surface goes is a code rule; only content predicates are asked. "Same matter?" quotes the run's own
  // request (run_text) and a nearby card's label and excerpt, only for cards the host marked maySend (canvas_text); "does the result need the
  // owner?" quotes the run's own request and answer (run_text). Each is asked of the run's gate (chat runtime placementContextFor) before it is sent.
  'egdesk-work-placement.mjs': ['run_text', 'canvas_text'],
  // the real-engine check's collaboration hook records the work-placement runtime's own Decision requests on the way through (a pass-through under that runtime's gate: the kinds are the placement's)
  'egdesk-real-engine-collab-hook.mjs': ['run_text', 'canvas_text'],
  // L1 c20 Desk HUD routing: the typed text (hud_text: refused until a permission covering all models exists) and maySend card labels
  'egdesk-hud-routing.mjs': ['hud_text', 'canvas_text'],
  'egdesk-draft-check.mjs': ['draft_text'],
  // c32: the open-item resolver quotes the person's message and one open item each (a waiting command: terminal_command; a question or a run: run_text); the runtime passes them through the run's gate first.
  'egdesk-open-items.mjs': ['run_text', 'terminal_command'],
  // c18: the idle warm-up sends the one fixed content-free request (CONTENT_FREE_REQUESTS.warmup) through gate.guardContentFree; no data class.
  'egdesk-decision-call-log.mjs': ['pass-through (u4): recordDecisionCalls hands the request it is given to the client it wraps and notes only closed words and numbers about the call (kind, start and end times, input and cached token counts, outcome); it adds no data, reads no text and declares no kind (the callers\' gates do)'],
  'egdesk-decision-provider-fallback.mjs': ['pass-through (round l, L102): the fallback client hands the request it is given to the main provider\'s client and, when that provider cannot answer, to the other provider\'s client; it adds no data and declares no kind (the callers\' gates do). A request bound to the main provider\'s key fingerprint (authorizeDispatch) is refused by the client for the other recipient, so a scoped history grant never falls back'],
  'egdesk-upper-bundle.mjs': ['pass-through: modeGatedClient hands the request it is given to the client it wraps, after the person\'s Decision mode and saved key allowed it; it adds no data and declares no kind (the callers\' gates do)'], // u1
  'egdesk-qa-talk-log.mjs': ['pass-through (round p, TALKQA): qaTimedClient hands the request it is given to the client it wraps and adds only the call duration to the answer; it adds no data and declares no kind (the callers\' gates do). Developer flag EGDESK_TALK_JUDGMENT_LOG, default off'],
  'egdesk-decision-warmup.mjs': ['content-free: the fixed warm-up request only (CONTENT_FREE_REQUESTS.warmup), no data of any class'],
  'egdesk-heartbeat-judge.mjs': ['run_facts', 'run_text', 'terminal_command', 'plus any other kind a heartbeat question or a provider\'s context declares, each checked by the run\'s gate before it is sent'],
  // Plan builder for the real measurement: the product client with a recording fetch that refuses. Nothing is sent from this file.
  'egdesk-heartbeat-real-plan.mjs': ['run_facts: plan builder; a recording fetch that refuses, nothing is sent'],
  'egdesk-command-risk-plan.mjs': ['terminal_command: plan builder; a capturing fetch that answers locally, nothing is sent (controls are built with the gate\'s own request builder)'],
  'egdesk-terminal-command-gate.mjs': ['terminal_command'],
  // c13 prototype: the person's reply to a command the hook denied (their own message, as the run's model receives it) and that command.
  'egdesk-gate-hook-broker.mjs': ['run_text', 'terminal_command'],
  // c21: the auxiliary yes/no predicates of the condition arbiter on the output tail of a command EG-Desk ran for the run's engine.
  'egdesk-own-tools-wiring.mjs': ['command_output'],
  'egdesk-run-conditions-plan.mjs': ['command_output: plan builder; a capturing fetch that answers locally, nothing is sent'],
  'egdesk-terminal-judge.mjs': ['terminal_output', 'command_output'],
  'egdesk-memory-live-runner.mjs': ['memory_page: measurement tool; the public synthetic wiki only, through guardClient'],
  'egdesk-membrain-batch.mjs': ['run_text: development tool (round m, L158); the MemBrain proposal flow (transition, fact, create) run over the turns Main passes: the masked conversation examples (owner-approved 2026-11-24, kept outside the repository) or synthetic test turns; with EGDESK_MEMBRAIN_REMEMBER_PREV on, the masked assistant excerpt before the turn (the example\'s prev text, up to 1500 characters) as the remembered content'],
  'egdesk-conversation-scenarios.mjs': ['run_text: scenario tool (L3 c21); rebuilds the beat\'s in-run person questions as the wire body through a recording fetch that never sends; the masked conversation examples are owner-approved and guarded by helper/egdesk-scenario-seed-guard.mjs'],
  // Measurement tool: drives the real runtime, whose own gates ask every kind before each request; synthetic pages in a temporary directory only.
  'egdesk-memory-journey.mjs': ['memory_page', 'speech_history: measurement tool over the real runtime and its own gates; public synthetic data only'],
  'egdesk-turn-memory.mjs': ['memory_page', 'topic_history'],
  // The note (a memory page's title and reported status) and the previous reply of this DM (a past utterance): asked of the run's gate by the runtime before the call.
  'egdesk-record-confirmation.mjs': ['memory_page', 'speech_history'],
  // u1 (nunchi): the person's own turn and the assistant message right before it (bounded tail), the latter only where the run's gate allows the conversation's own messages (previous_reply, asked by the runtime through previousReplyFor).
  'egdesk-nunchi.mjs': ['previous_reply'],
  // c38 (write first): the (record, message) pair of the conflict question: one stored record the run's DM may read; asked of the run's gate by the runtime (the turn memory client) before the call.
  'egdesk-record-settled.mjs': ['memory_page'],
  // c41: a measurement tool that BUILDS the memory-first requests from the recorded turns with a capturing client and a scripted walk; nothing is sent from it (the runner sends, after approval).
  'egdesk-c41-replay.mjs': ['memory_page', 'speech_history: measurement tool; public synthetic records and messages only; builds request bodies, sends nothing'],
  'egdesk-wiki-reconstruction.mjs': ['memory_page'],
  // Block previews of an EG-Desk tool result the run's model is about to receive (by output kind), and older session blocks.
  // Called from egdesk-working-memory-wiring.mjs as an advisory judge only; that file sends nothing itself.
  'egdesk-working-memory-gate.mjs': ['terminal_output', 'page_text', 'topic_history'],
  // Round 2026-12-17: Two-Layer Visual & Decision-Model Self-Inspection Engine (Layer B blind element-by-element critique).
  // Runs only after Layer A deterministic DOM/SVG geometry passes; strips author self-excuses, PII, secrets, and local host paths before dispatch.
  // Flag EGDESK_DECISION_RELAY (default off): POST /v1/decision/select, asked by a local program outside EG-Desk (the dev-wiki plugin) with its own conversation's words and its own wiki's pages.
  'egdesk-decision-relay.mjs': ['run_text: the caller\'s own message or the work it hands on; for a question the caller\'s model is about to show, that question with what the user already said there and picked on the question cards of the same project (at most 500 characters each)', 'memory_page: titles and the first 500 characters of the pages of the shared dev wiki (agent:egdesk-dev-wiki) only', 'previous_reply: the end of the assistant message before it; every text is masked, and a message with a key or token in it is refused before any request'],
  'egdesk-visual-decision-audit.mjs': ['canvas_text: sanitized visual element inventory (E1..En), board topography summary, and caller-supplied goal/evidenceItems only; secrets, PII, local host paths, and author self-excuses stripped before dispatch'],
})
