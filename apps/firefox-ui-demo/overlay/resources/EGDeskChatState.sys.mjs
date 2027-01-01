// u4 (U19): the send plan for Browser Cards on a Claude conversation lives in its own lane module; re-exported here because the surface reaches the chat modules through ChatState
export { ANTIGRAVITY_LIVE_OWNER_KEY, antigravityLiveBrowserCapable, antigravityLiveRoomAccountKey, browserOperateBlockText, browserOperateEndedText, browserOperateNoPageText, claudeBrowserCapable, claudeBrowserMixedCapable, claudeBrowserSendPlan, claudeKeptInputs, isKnownAntigravityLiveAccountKey, liveCardsForSend, liveCardsLeftText } from './EGDeskClaudeBrowserSend.sys.mjs'
import { claudeBrowserCapable } from './EGDeskClaudeBrowserSend.sys.mjs'
// a1 (L1): a run keeps the steps of its Browser tasks (who did what); the surface draws them (EGDeskBrowserStepsView.sys.mjs)
import { addBrowserStep, BROWSER_STEP_CHAT_EVENT } from './EGDeskBrowserStepsView.sys.mjs'
import { inputSourceKey } from './EGDeskInputContext.sys.mjs'
// Pure reducer for the additive Codex chat protocol v2.
export const COMMON_STATUS_COPY = Object.freeze({
  unknown: '확인 안 됨',
  loginRequired: '로그인 필요',
  retry: '다시 시도',
  recheck: '다시 확인',
  loading: '불러오는 중…',
});
export const BRIDGE_PROGRAM_NAME = 'EG-Desk 연결 프로그램';
export const LOGIN_CREDENTIAL_PRIVACY_NOTE = 'EG-Desk는 로그인 정보를 읽거나 보관하지 않습니다.';
export const USAGE_STALE_NOTE_TEXT = '확인한 지 오래되어 실제와 다를 수 있습니다.';
export const CHAT_REPLY_DELIVERY_COPY = Object.freeze({
  unconfirmed: '답변 전달 여부를 확인하지 못했습니다. 현재 상태를 다시 확인해 주세요.',
  failed: '답변 전달 여부를 확인하지 못했습니다.',
  techDetailSummary: '기술 정보',
  claudeActionError: 'Claude 상태를 바꾸지 못했습니다.',
});
export const CONTEXT_SUGGEST_UI_COPY = Object.freeze({
  reattachUnavailable: '이 자료는 지금 다시 붙일 수 없습니다. 카드가 열려 있는지 확인해 주세요.',
  failed: '자료 추천을 지금 불러오지 못했습니다. 필요한 자료는 ＋ 첨부로 붙여 주세요.',
});
const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
// Provider commentary is a public work note, not a statement to the people in a chat.
// Classify by typed metadata only. Never inspect the words to infer a phase or expose raw reasoning.
export const isChatWorkNote = row => row?.role === 'assistant' && row.phase === 'commentary';
export function chatSpeechOnly(rows) {
  return Array.isArray(rows) && rows.some(isChatWorkNote) ? rows.filter(row => !isChatWorkNote(row)) : rows;
}
export function chatWorkNoteActivity(message) {
  const itemId = message.providerItemId || message.messageId || message.id;
  if (typeof itemId !== 'string' || !itemId) return null;
  const done = ['complete', 'completed'].includes(message.status);
  return { id: 'work-note:' + itemId, kind: 'workNote', title: '작업 메모', status: done ? 'completed' : 'inProgress',
    detail: done ? { text: String(message.text ?? message.content ?? '').slice(0, 4000) } : {}, sourceRefs: [] };
}
// Also accept history from helpers that originally saved commentary as chat messages.
export function separateChatWork(run) {
  const messages = chatSpeechOnly(run?.messages);
  if (!run || messages === run.messages) return run;
  const activities = Array.isArray(run.activities) ? run.activities.filter(row => row && typeof row === 'object') : [];
  for (const note of run.messages.filter(isChatWorkNote)) {
    const a = chatWorkNoteActivity(note);
    if (a && !activities.some(row => row.id === a.id && row.kind === a.kind)) activities.push(a);
  }
  return { ...run, messages, activities };
}
// An early question the working run asked (bridge events reply.opened / reply.closed): while it is open, one message sent
// in that DM goes into the same run. Never open on a stored, finished, stopping or blocked run, or while a reply is on its way.
export const runReplyOpen = run => isRunBusy(run) && !!run.replyOpen && run.replyPending !== true && !run.stopRequested && !run.stopPending
  && run.status !== 'stopping' && !(run.pendingApprovals?.length) && !(run.pendingUserInputs?.length);
export const isRunBusy = run => !!run && run.localHistory !== true && !['completed', 'interrupted', 'failed', 'cancelled', 'unavailable'].includes(run.status);
export const runKey = (conversationId, runId) => `${conversationId}/${runId}`;
// A Board displays several native conversations. Never use the turn ID alone
// to join answers, working bubbles or activity rows. This key is display-only.
export function displayRunKey(record, requireConversation = false) {
  if (typeof record?.runId !== 'string' || !record.runId) return null;
  const conversation = typeof record.conversationId === 'string' && record.conversationId || null;
  if (requireConversation && !conversation) return null;
  return JSON.stringify([conversation, record.runId]);
}
const ownGet = (map, key) => (map && (typeof key === 'string' || typeof key === 'number') && Object.hasOwn(map, key) ? map[key] : undefined);
const ownSet = (map, key, value) => {
  if (key === '__proto__') Object.defineProperty(map, key, { value, enumerable: true, writable: true, configurable: true });
  else map[key] = value;
  return value;
};
const CHAT_FORBIDDEN_DRAFT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CHAT_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const CHAT_UNSAFE_CTRL_TEST_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const CHAT_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const CHAT_LONE_SURROGATE_TEST_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const CHAT_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const CHAT_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const CHAT_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const CHAT_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const CHAT_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const CHAT_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const CHAT_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const CHAT_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

const isValidChatDateMs = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 8.64e15;

function sliceChatUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || !(max > 0)) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function redactChatSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !CHAT_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(CHAT_SECRET_PEM_RE, placeholder)
    .replace(CHAT_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(CHAT_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(CHAT_SECRET_JWT_RE, placeholder)
    .replace(CHAT_SECRET_TOKEN_RE, placeholder)
    .replace(CHAT_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(CHAT_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(CHAT_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function ownDraftGet(drafts, key) {
  if (!drafts || typeof drafts !== 'object' || typeof key !== 'string' || !key) return '';
  const exact = ownGet(drafts, key);
  if (typeof exact === 'string') return exact;
  if (CHAT_FORBIDDEN_DRAFT_KEYS.has(key)) return '';
  const targetNfc = key.normalize('NFC');
  for (const candidateKey of Object.keys(drafts)) {
    if (CHAT_FORBIDDEN_DRAFT_KEYS.has(candidateKey)) continue;
    if (candidateKey.normalize('NFC') === targetNfc && typeof drafts[candidateKey] === 'string') {
      return drafts[candidateKey];
    }
  }
  return '';
}
export function createChatProtocolState() {
  return { requests: {}, runs: {}, streams: {}, histories: {}, streamGeneration: 0, connection: 'offline', unobservedPreviousRun: false };
}
export function resetChatProtocol(state) {
  const unobserved = state.unobservedPreviousRun || Object.values(state.runs).some(run => isRunBusy(run) || run.error?.code === 'RUNTIME_LOST')
    || Object.values(state.requests).some(request => ['submitting', 'unconfirmed'].includes(request.status));
  for (const key of Object.keys(state)) delete state[key];
  Object.assign(state, createChatProtocolState(), { unobservedPreviousRun: !!unobserved });
}
export function canAdmitChatEvent(state, threads, event) {
  const list = Array.isArray(threads) ? threads.filter(thread => thread && typeof thread === 'object') : [];
  const request = event?.requestId && ownGet(state?.requests, event.requestId);
  if (request && event.clientThreadId && request.clientThreadId !== event.clientThreadId) return false;
  const post = firstAgentPosts.get(request);
  if (post && !list.some(thread => thread.id === request.localThreadId && clientThreadBinding(thread) === request.clientThreadId
      && thread.engineProfileId === post.slot && (thread.conversationId ? thread.conversationId === event.conversationId
        : thread.persistentPick === post.agent.marker))) return false;
  return !!request
    || list.some(thread => thread.conversationId && thread.conversationId === event?.conversationId);
}
export const clientThreadBinding = thread => thread?.clientBindingId || thread?.id || null;
export const freshClientThreadBinding = (thread, nonce) => `${thread.id}-binding-${nonce}`;
export const requestBelongsToThread = (request, thread) => {
  if (!request || !thread || typeof thread !== 'object') return false;
  const threadId = typeof thread.id === 'string' && thread.id ? thread.id : null;
  const binding = clientThreadBinding(thread);
  return !!((threadId && request.localThreadId === threadId) || (binding && request.clientThreadId === binding));
};

// The conversation that is open on the screen, as the bridge names it (clientThreadId), for the live-session close signal
// (POST /chat/session/close). Chat shown with a conversation: that room. Chat shown with the room list: none. Chat not shown
// (hidden or minimised): unchanged, because hiding the chat is not leaving the conversation.
// openConversationChange(previous, { chatOpen, hudView, thread }) -> { open, left }
//   previous: the value this returned as `open` last time (null at start); thread: the active room.
//   left: the conversation that was closed or left since then (the caller sends the close once), or null.
export function openConversationChange(previous, { chatOpen = false, hudView = 'conversation', thread = null } = {}) {
  const before = typeof previous === 'string' && previous ? previous : null;
  if (chatOpen !== true) return { open: before, left: null };
  const open = hudView === 'conversation' ? clientThreadBinding(thread) || null : null;
  return { open, left: before && before !== open ? before : null };
}

// The durable local key is the UI room ID. Native client bindings may rotate on
// restore or account change, and must never become the history lookup key.
export const localClientThreadId = thread => typeof thread?.id === 'string' && thread.id.trim() ? thread.id : null;

// A room continued on one account after another leaves messages under each binding it used. The latest pair is kept back in
// retainedNativeBinding; the ones before it stay here, so their messages are still read into this room and deleted with it.
// Only this room's own bindings with a known conversation, and never as something to send or resume with.
const earlierBindingsOf = thread => (Array.isArray(thread?.earlierNativeBindings) ? thread.earlierNativeBindings : [])
  .filter(pair => typeof pair?.clientThreadId === 'string' && pair.clientThreadId.startsWith(`${thread.id}-binding-`)
    && typeof pair.conversationId === 'string' && pair.conversationId.trim());
function keepEarlierBindings(thread, keyInUse) {
  const pairs = new Map(earlierBindingsOf({ id: thread?.id, earlierNativeBindings: [...earlierBindingsOf(thread), thread?.retainedNativeBinding] })
    .filter(pair => pair.clientThreadId !== keyInUse)
    .map(({ clientThreadId, conversationId }) => [clientThreadId, { clientThreadId, conversationId }]));
  return pairs.size || thread?.earlierNativeBindings ? { earlierNativeBindings: [...pairs.values()] } : {};
}

// The keys, besides the binding in use, that the store holds this room's messages under: the pairs kept back when its account
// changed, and the room's own ID once its history was read from there. Deleting the room must delete those too, or the next
// start lists them as another room. A key that is not this room's, or that another listed room shows, is left alone.
export function roomEarlierKeys(thread, threads = []) {
  if (!thread?.id) return [];
  const kept = thread.retainedNativeBinding, key = kept?.clientThreadId, keys = [];
  if (typeof key === 'string' && typeof kept.conversationId === 'string' && kept.conversationId.trim()
      && (key === thread.id || key.startsWith(`${thread.id}-binding-`))) keys.push(key);
  if (thread.localConversationId) keys.push(thread.id);
  keys.push(...earlierBindingsOf(thread).map(pair => pair.clientThreadId));
  return [...new Set(keys)].filter(own => own !== clientThreadBinding(thread) && !threads.some(other => other && other.id !== thread.id
    && [other.id, other.clientBindingId, other.retainedNativeBinding?.clientThreadId, ...earlierBindingsOf(other).map(pair => pair.clientThreadId)].includes(own)));
}

// Extract the old Desk-pref shape without deleting it or inferring any native
// ownership from the account currently signed in. The HTTP adapter can map
// these records to its import payload once the runtime response is fixed.
export function extractLegacyChatRecords(deskSnapshot) {
  const chat = deskSnapshot?.chat;
  if (!Array.isArray(chat?.threads)) return [];
  const seen = new Set();
  const records = [];
  for (const thread of chat.threads) {
    const clientThreadId = localClientThreadId(thread);
    if (!clientThreadId || seen.has(clientThreadId)) continue;
    seen.add(clientThreadId);
    records.push({
      clientThreadId,
      importId: `firefox-pref:egdesk.deskSession.v1:${clientThreadId}`,
      threadSnapshot: copy(thread),
      draft: ownDraftGet(chat.threadDrafts, clientThreadId),
      savedAccountKey: chat.codexAccountKey || null,
      savedAt: deskSnapshot.savedAt ?? null,
    });
  }
  return records;
}

const legacyLocalId = (kind, ...parts) => `legacy-${kind}:${parts.map(value => {
  const part = String(value ?? '');
  return `${part.length}:${part}`;
}).join('')}`;

// Every saved item gets a deterministic local identity. Native IDs are copied
// only when the old record actually had them; local-only/optimistic items are
// still importable, but cannot acquire native resume authority from this data.
export function legacyPublicChatSnapshot(record) {
  const thread = record?.threadSnapshot;
  const clientThreadId = record?.clientThreadId;
  if (!clientThreadId || !Array.isArray(thread?.messages) || !thread.messages.length) return null;
  const threadConversationId = thread.conversationId || thread.retainedNativeBinding?.conversationId || null;
  const provenance = { scope: 'egdesk-local', source: 'firefox-pref', version: 1, importId: record.importId || null };
  const runs = new Map();
  const seenMessages = new Set();
  for (const [index, message] of thread.messages.entries()) {
    if (!['user', 'assistant'].includes(message?.role)) continue;
    const legacyMessageId = typeof message.id === 'string' && message.id ? message.id : `ordinal-${index}`;
    const localMessageId = legacyLocalId('message', clientThreadId, legacyMessageId);
    if (seenMessages.has(localMessageId)) continue;
    seenMessages.add(localMessageId);
    const runId = typeof message.runId === 'string' && message.runId ? message.runId : null;
    const conversationId = typeof message.conversationId === 'string' && message.conversationId
      ? message.conversationId : runId ? threadConversationId : null;
    const messageId = typeof message.providerItemId === 'string' && message.providerItemId
      ? message.providerItemId : typeof message.messageId === 'string' && message.messageId ? message.messageId : null;
    const runSource = runId ? ['native', conversationId, runId]
      : message.requestId ? ['request', message.requestId]
        : message.answerId ? ['answer', message.answerId] : ['message', legacyMessageId];
    const localRunId = legacyLocalId('run', clientThreadId, ...runSource);
    const answerId = message.answerId || (conversationId && runId ? runKey(conversationId, runId) : null);
    const run = runs.get(localRunId) || { localRunId, conversationId, runId, answerId,
      requestId: message.requestId || null, status: 'unavailable', messages: [], activities: [], artifacts: [],
      pendingApprovals: [], historyComplete: false, truncated: true, provenance: copy(provenance) };
    if (!run.requestId && message.requestId) run.requestId = message.requestId;
    if (!run.answerId && answerId) run.answerId = answerId;
    const item = { id: messageId, messageId, localMessageId, localRunId,
      conversationId, runId, answerId, requestId: message.requestId || null,
      role: message.role, text: message.content ?? message.text ?? '',
      status: message.status === 'completed' ? 'complete' : message.status || 'partial',
      createdAt: message.createdAt || null, provenance: copy(provenance) };
    if (message.phase) item.phase = message.phase;
    if (isChatWorkNote(item)) {
      const a = chatWorkNoteActivity({ ...item, id: item.id || localMessageId });
      if (a) run.activities.push(a);
      runs.set(localRunId, run);
      continue;
    }
    if (message.inputReferences?.length) item.inputReferences = copy(message.inputReferences);
    // An empty list says there was nothing to attach; kept only when this copy leaves nothing else of the request out.
    else if (message.role === 'user' && resendCarried(message).wordsOnly) item.inputReferences = [];
    if (message.readBy?.length) item.readBy = copy(message.readBy);
    if (message.briefing) item.briefing = copy(message.briefing);
    if (message.outputs?.length) item.outputs = publishedOutputs(message.outputs);
    if (message.contextCaptures?.length) item.contextCaptures = copy(message.contextCaptures);
    if (message.contextEvents?.length) item.contextEvents = copy(message.contextEvents);
    if (message.contextPackets?.length) item.contextPackets = copy(message.contextPackets);
    if (message.artifacts?.length) item.artifacts = message.artifacts.filter(usableArtifact).map(copy);
    run.messages.push(item);
    if (message.role === 'assistant') {
      if (message.authorName) run.authorName = message.authorName;
      if (message.artifacts?.length) run.artifacts = message.artifacts.filter(usableArtifact).map(copy);
      if (message.briefing) run.briefing = copy(message.briefing);
      if (message.outputs?.length) run.outputs = publishedOutputs(message.outputs);
      if (message.contextCaptures?.length) run.contextCaptures = copy(message.contextCaptures);
      if (message.contextEvents?.length) run.contextEvents = copy(message.contextEvents);
      if (message.contextPackets?.length) run.contextPackets = copy(message.contextPackets);
    }
    runs.set(localRunId, run);
  }
  if (!runs.size) return null;
  for (const run of runs.values()) {
    if (run.contextCaptures || run.contextPackets || run.briefing || run.outputs) run.context = {
      captures: copy(run.contextCaptures || []), packets: copy(run.contextPackets || []),
      briefings: run.briefing ? [copy(run.briefing)] : [],
      outputs: copy(run.outputs || []),
    };
    if (typeof thread.cwd === 'string') run.cwdPublic = thread.cwd;
  }
  const nativeConversationIds = new Set([...runs.values()].map(run => run.conversationId));
  const conversationId = nativeConversationIds.size === 1 && !nativeConversationIds.has(null)
    ? [...nativeConversationIds][0] : null;
  return { protocolVersion: 2, conversationId, streamId: null, seq: 0,
    truncated: true, historyComplete: false, provenance,
    coverage: { scope: 'egdesk-local', status: 'partial', reasons: ['legacy-pref-import'], nativeHistoryComplete: false },
    runs: [...runs.values()] };
}

// A legacy import into a new store allocates a new local conversation ID.
// The room ID alone is not proof: require the original pref snapshot plus
// the store's immutable import receipt and every exact imported checkpoint.
// Missing/paged-out proof leaves the normal identity guard in force.
// Imports made before the empty attachment list was kept lack it; that alone is no difference.
const importedText = value => JSON.stringify(value, (key, item) => key === 'inputReferences' && Array.isArray(item) && !item.length ? undefined : item);
export function reconcileImportedLocalHistoryThread(current, page, record) {
  const clientThreadId = localClientThreadId(current);
  const localConversationId = page?.thread?.localConversationId;
  if (!clientThreadId || typeof current.localConversationId !== 'string' || !current.localConversationId
      || typeof localConversationId !== 'string' || !localConversationId || current.localConversationId === localConversationId
      || page?.protocolVersion !== 1 || page.thread.clientThreadId !== clientThreadId
      || record?.clientThreadId !== clientThreadId || record.importId !== `firefox-pref:egdesk.deskSession.v1:${clientThreadId}`
      || record.threadSnapshot?.id !== clientThreadId || record.threadSnapshot.localConversationId !== current.localConversationId
      || current.localRuns != null && (!Array.isArray(current.localRuns) || current.localRuns.length)) return current;
  const expected = legacyPublicChatSnapshot(record);
  if (!expected || page.thread.conversationId !== expected.conversationId
      || importedText(legacyPublicChatSnapshot({ ...record, threadSnapshot: current })) !== importedText(expected)) return current;
  const events = Array.isArray(page.events) ? page.events.filter(event => event && typeof event === 'object') : [];
  const receipts = events.filter(event => event.event === 'history.imported');
  const receipt = receipts[0];
  if (receipts.length !== 1 || receipt.seq !== 1 || receipt.details?.importId !== record.importId
      || receipt.details.runCount !== expected.runs.length || receipt.details.truncated !== expected.truncated
      || receipt.details.historyComplete !== expected.historyComplete) return current;
  const imported = events.filter(event => event.event === 'run.imported');
  if (imported.length !== expected.runs.length || imported.some((event, index) =>
    !Number.isSafeInteger(event.seq) || event.seq <= (index ? imported[index - 1].seq : receipt.seq)
    || event.localRunId !== expected.runs[index].localRunId || event.runId !== expected.runs[index].runId
    || importedText(event.details?.run) !== importedText(expected.runs[index]))) return current;
  const importedMessages = new Map(expected.runs.flatMap(run => run.messages).map(message => [message.localMessageId, message]));
  return {
    ...current, localConversationId,
    messages: current.messages.map((message, index) => {
      const imported = importedMessages.get(legacyLocalId('message', clientThreadId,
        typeof message?.id === 'string' && message.id ? message.id : `ordinal-${index}`));
      if (!imported || imported.role !== message?.role) return message;
      // Keep the UI/native identity and content; only the proven local-store
      // identities change. Old-store sequences must not order the new store.
      const { localSeq, ...saved } = message;
      return { ...saved, localMessageId: imported.localMessageId, localRunId: imported.localRunId };
    }),
  };
}

function sameLocalMessage(a, b, sameStore = false) {
  if (!a || !b || (a.role || 'assistant') !== (b.role || 'assistant')) return false;
  for (const field of ['conversationId', 'runId']) {
    if (a[field] && b[field] && a[field] !== b[field]) return false;
  }
  if (a.localMessageId && b.localMessageId) {
    if (a.localMessageId === b.localMessageId) return true;
    // Within a store these are different items, even if a provider reused its ID.
    // A screen row can carry a synthesized legacy ID AND localHistory after a
    // merge, so that flag alone does not prove that its ID is from this store.
    if (sameStore) return false;
  }
  if (a.localRunId && b.localRunId && a.localRunId !== b.localRunId) return false;
  if (a.id && b.id && a.id === b.id) return true;
  const nativeA = a.providerItemId || a.messageId;
  const nativeB = b.providerItemId || b.messageId;
  if (nativeA && nativeB && nativeA === nativeB) return true;
  return a.role === 'user' && !!a.requestId && a.requestId === b.requestId;
}

const NOT_THROUGH = new Set(['submitting', 'unconfirmed', 'failed']);
// Where a store put a message: its sequence and the key that counted it (null: the room's own ID). Sequences of two keys never compare.
const storePlace = message => Number.isSafeInteger(message.localSeq) ? { key: null, seq: message.localSeq }
  : Number.isSafeInteger(message.boundSeq?.seq) ? message.boundSeq : null;
function storeSeqDifference(a, b) {
  const placeA = storePlace(a), placeB = storePlace(b);
  return placeA && placeB && placeA.key === placeB.key ? placeA.seq - placeB.seq : 0;
}

// Messages one key counted stay in its order; between keys time decides. A key's times are read as never going back, and a message
// without one takes the time of the message before it (the first ones: the next known). Messages no store counted come after all
// the room's own ID counted, by time; but one a group room's member conversation stored, and one that never got through (no store
// will ever count it), has its known place, so its time decides. One being sent that no
// store has shown yet is the last thing said, whatever the clocks say.
function orderLocalMessages(messages) {
  const groups = new Map(), rows = messages.map((message, index) => {
    const place = storePlace(message), row = { message, index, seq: place?.seq, rank: !place ? 1 : place.key === null ? 0 : 2,
      time: [message.createdAt, message.boundSeq?.at].find(Number.isFinite) };
    const key = place ? place.key : undefined;
    if (groups.has(key)) groups.get(key).push(row); else groups.set(key, [row]);
    return row;
  });
  const uncounted = (groups.get(undefined) || []).sort((a, b) => (a.time ?? Infinity) < (b.time ?? Infinity) ? -1
    : (a.time ?? Infinity) > (b.time ?? Infinity) ? 1 : a.index - b.index);
  groups.delete(undefined);
  let rank = 2;
  for (const [key, group] of groups) {
    group.sort((a, b) => a.seq - b.seq || a.index - b.index);
    let time = group.find(row => row.time !== undefined)?.time ?? (key === null ? -Infinity : Infinity);
    group.forEach((row, index) => { time = Math.max(time, row.time ?? time); Object.assign(row, { time, index, rank: key === null ? 0 : rank }); });
    if (key !== null) rank++;
  }
  const last = groups.get(null)?.at(-1).time ?? -Infinity;
  const byTime = message => !!message.boardMemberProfileId || message.boardMembersOnly === true || message.role === 'user' && NOT_THROUGH.has(message.status);
  uncounted.forEach((row, index) => Object.assign(row, { time: Math.max(row.time ?? Infinity, byTime(row.message) ? -Infinity : last), index }));
  const sending = ({ message }) => message.role === 'user' && message.status === 'submitting' && !storePlace(message)
    && !(message.localMessageId && !message.localMessageId.startsWith('legacy-'));
  return rows.sort((a, b) => sending(a) - sending(b) || (a.time < b.time ? -1 : a.time > b.time ? 1 : a.rank - b.rank || a.index - b.index)).map(row => row.message);
}

function mergeOrderedLocalMessage(previous, incoming) {
  const prevHasSeq = !!storePlace(previous);
  const incHasSeq = !!storePlace(incoming);
  const difference = storeSeqDifference(previous, incoming);
  const prevDone = ['complete', 'completed'].includes(previous.status);
  const incDone = ['complete', 'completed'].includes(incoming.status);
  const previousNewer = difference ? difference > 0
    : (prevDone && !incDone) || (prevHasSeq && !incHasSeq && incDone === prevDone);
  const prev = copy(previous);
  const inc = copy(incoming);
  const merged = previousNewer ? { ...inc, ...prev } : { ...prev, ...inc };
  if (isChatWorkNote(previous) || isChatWorkNote(incoming)) merged.phase = 'commentary';
  return merged;
}

// DB pages may arrive after a newer live event or optimistic send. Prefer the
// current UI copy of a correlated message, and never match merely by text.
export function mergeLocalChatMessages(current = [], persisted = [], { liveFenceRevision = 0, sameStore = false } = {}) {
  const messages = [];
  for (const stored of Array.isArray(persisted) ? persisted : []) {
    if (!stored || typeof stored !== 'object') continue;
    const index = messages.findIndex(message => sameLocalMessage(message, stored, true));
    if (index < 0) messages.push(copy(stored));
    else messages[index] = mergeOrderedLocalMessage(messages[index], stored);
  }
  for (const live of Array.isArray(current) ? current : []) {
    if (!live || typeof live !== 'object') continue;
    const index = messages.findIndex(message => sameLocalMessage(message, live, sameStore));
    if (index < 0) messages.push(copy(live));
    else {
      const stored = messages[index];
      const liveChangedDuringRead = Number.isSafeInteger(live.liveRevision) && live.liveRevision > liveFenceRevision;
      const difference = storeSeqDifference(stored, live);
      const storedNewer = difference ? difference > 0
        : ['complete', 'completed'].includes(stored.status) && !['complete', 'completed'].includes(live.status);
      const liveNewer = difference ? difference < 0
        : ['complete', 'completed'].includes(live.status) && !['complete', 'completed'].includes(stored.status);
      const preferLive = liveChangedDuringRead || liveNewer || !storedNewer;
      const merged = preferLive ? { ...stored, ...copy(live) } : { ...copy(live), ...stored };
      if (isChatWorkNote(stored) || isChatWorkNote(live)) merged.phase = 'commentary';
      merged.id = live.id || stored.id;
      if (live.createdAt) merged.createdAt = live.createdAt;
      messages[index] = merged;
    }
  }
  return orderLocalMessages(chatSpeechOnly(messages));
}

// CHAT-01: the Agent the chat store recorded for a room (thread.agent from
// /chat/history/threads and /chat/history: null, or {profileId, revision,
// setAt}), checked. Anything that is not an Agent profile ID is no Agent.
export function roomAgentRecord(agent) {
  if (!agent || typeof agent !== 'object' || !isProfileId(agent.profileId)) return null;
  return { profileId: agent.profileId,
    revision: Number.isSafeInteger(agent.revision) && agent.revision > 0 ? agent.revision : null,
    setAt: Number.isSafeInteger(agent.setAt) ? agent.setAt : null };
}

// CHAT-01: which Agent a restored room answers as. The Desk pref — the
// screen's own saved thread (serializeDeskSnapshot) — wins while it is alive:
// a room whose current fields already pick an Agent (profileEnabled true)
// keeps that pick. Only a room that picks none — fresh from the store listing,
// or a pref that says nothing — takes the Agent the store recorded for it
// (recordRoomAgent after a send, setRoomAgent from the ⋯ menu). The pick is
// restored by ID alone: a missing, archived or stopped Agent stays itself, so
// the existing '찾을 수 없는 Agent' placeholder and send block show rather than
// another Agent answering. revision and setAt are carried on thread.agent for
// the request and peek layers and are not applied here (the room follows the
// catalog's active revision). thread.agent is the store's record, so it is
// always taken from the snapshot — the copy a pref kept is replaced — and a
// snapshot from an older bridge without the field leaves the room's own.
export function restoredRoomAgentFields(current, saved) {
  if (!saved || typeof saved !== 'object' || !Object.hasOwn(saved, 'agent')) return {};
  const agent = roomAgentRecord(saved.agent);
  return current?.profileEnabled === true || !agent ? { agent } : { agent, profileEnabled: true, agentProfileId: agent.profileId };
}

// `history` is the single normalized adapter boundary for local DB responses:
// { clientThreadId, localConversationId, threadSnapshot?, messages? }.
// The caller supplies a detached/restored current room; a read never promotes
// a persisted native conversation or replaces a live composer/attachment set.
// The store writes a question down before the engine takes it; a refusal follows as that request's outcome, maybe on a later page.
// Without it a question that never went reads as sent. `refused` stays on the message because later pages say 'accepted' again.
export const questionOutcomes = events => new Map((Array.isArray(events) ? events : []).filter(event => event?.event === 'request.outcome' && event.requestId)
  .map(({ requestId, details }) => [requestId, details?.accepted === true ? 'taken' : details?.accepted === false && details.dispatchStatus === 'rejected' ? 'refused' : 'unsure']));
// A question still marked as on its way (the reply was lost, or the Desk closed first) that the store saw taken did get through.
export const onItsWay = message => message?.role === 'user' && ['submitting', 'unconfirmed'].includes(message.status);
// Restored rows this window is not sending (`requests`): the Desk closed before the reply, so nobody is sending them any more.
export const settleLeftSends = (messages, requests) => {
  const left = message => message?.role === 'user' && message.status === 'submitting' && !(message.requestId && Object.hasOwn(requests || {}, message.requestId));
  return Array.isArray(messages) && messages.some(left) ? messages.map(message => left(message) ? { ...message, status: 'unconfirmed' } : message) : messages;
};
export function settleRefusedQuestions(messages, events) {
  const outcomes = questionOutcomes(events);
  return messages.map(message => {
    if (message?.role !== 'user') return message;
    const known = outcomes.get(message.requestId);
    if (known ? known === 'refused' : message.refused) return { ...message, refused: true, status: 'failed' };
    if (!known || !message.refused && !(known === 'taken' && onItsWay(message))) return message;
    const { refused: _refused, ...sent } = message;
    return { ...sent, status: 'accepted' };
  });
}

// The store keeps which run gave an answer, not the name the room showed. The run's own start says who it was: the Agent called in a
// Board room, the room's Agent profile, or the engine itself. History comes in pages, so the start is kept on the run for the page
// with its answer. Without a start the answer stays unnamed rather than guessed.
function runsWithStart(runs, events) {
  const starts = new Map((Array.isArray(events) ? events : []).filter(event => event?.event === 'run.started' && event.localRunId)
    .map(({ localRunId, details }) => [localRunId, { profileId: details?.board?.profileId || details?.profileBinding?.profileId || null, ...(details?.board ? { board: true, label: details.board.label || null } : {}) }]));
  return starts.size ? runs.map(run => (starts.has(run.localRunId) ? { ...run, startedBy: starts.get(run.localRunId) } : run)) : runs;
}
function nameStoredAnswers(messages, runs, profiles) {
  const engines = { codex: 'Codex', claude: 'Claude', antigravity: ANTIGRAVITY_UI_TEXT.label };
  return messages.map(message => {
    if (message.role !== 'assistant' || message.authorName || !message.localRunId) return message;
    const run = runs.find(entry => entry.localRunId === message.localRunId && entry.startedBy), by = run?.startedBy;
    if (!by) return message;
    const profile = by.profileId ? profiles.find(row => row?.id === by.profileId) : null;
    const authorName = by.profileId ? by.label || profile?.name : Object.hasOwn(engines, run.engine?.id) ? engines[run.engine.id] : null;
    if (!authorName) return message;
    const authorAvatar = displayProfileAvatar(profile?.avatar);
    return { ...message, authorName, ...(authorAvatar ? { authorAvatar } : {}), ...(by.board && by.profileId ? { boardMemberProfileId: by.profileId } : {}) };
  });
}

// Who answered has read what was written before (live: markUserMessagesReadBy). The store does not keep readers, so they come from the answers.
export function readByAnswerers(messages, selfName = '나') {
  const readers = new Set();
  return [...messages].reverse().map(message => {
    if (message?.role === 'assistant' && message.authorName) readers.add(message.authorName);
    if (message?.role !== 'user' || !readers.size) return message;
    const readBy = Array.isArray(message.readBy) ? message.readBy : [selfName], more = [...readers].filter(name => !readBy.includes(name));
    return more.length ? { ...message, readBy: [...readBy, ...more] } : message;
  }).reverse();
}

export function hydrateLocalChatThread(current, history, options = {}) {
  const clientThreadId = localClientThreadId(current);
  if (!clientThreadId || history?.clientThreadId !== clientThreadId) return current;
  if (history.threadSnapshot?.id && history.threadSnapshot.id !== clientThreadId) return current;
  if (current.localConversationId && history.localConversationId && current.localConversationId !== history.localConversationId) return current;
  const saved = history.threadSnapshot || {};
  const persistedMessages = Array.isArray(history.messages) ? history.messages : saved.messages;
  const currentMessages = (Array.isArray(current.messages) ? current.messages : [])
    .filter(message => message && typeof message === 'object')
    .map((message, index) =>
      message.localMessageId || message.localHistory === true || Number.isSafeInteger(message.liveRevision)
        ? message : { ...message, localMessageId: legacyLocalId('message', clientThreadId,
          typeof message.id === 'string' && message.id ? message.id : `ordinal-${index}`) });
  const localRuns = runsWithStart(mergeLocalChatRuns(current.localRuns, history.runs), history.events);
  const messages = nameStoredAnswers(projectLocalRunRelations(settleRefusedQuestions(mergeLocalChatMessages(currentMessages, persistedMessages, options), history.events), localRuns), localRuns, options.profiles || []);
  return {
    ...copy(saved), ...current,
    ...restoredRoomAgentFields(current, saved),
    id: clientThreadId,
    localConversationId: history.localConversationId || current.localConversationId || saved.localConversationId || null,
    conversationId: current.conversationId || null,
    clientBindingId: current.clientBindingId || null,
    bindingAccountKey: current.bindingAccountKey || null,
    bindingState: current.bindingState || 'fresh',
    retainedNativeBinding: current.retainedNativeBinding || null,
    messages: options.profiles ? readByAnswerers(messages) : messages,
    localRuns,
    localHistoryCoverage: history.coverage || current.localHistoryCoverage || null,
  };
}

// A stored conversation keyed by a direct room's own isolation binding is that room's conversation.
const heldByOwnBinding = (room, key, cid) => typeof key === 'string' && !!cid && !!room?.id && room.type !== 'group'
  && key.startsWith(`${room.id}-binding-`) && ([room.clientBindingId, room.retainedNativeBinding?.clientThreadId].includes(key)
    && (room.conversationId || room.retainedNativeBinding?.conversationId) === cid
    || [room.retainedNativeBinding, ...earlierBindingsOf(room)].some(pair => pair?.clientThreadId === key && pair.conversationId === cid));
/** The store list already names this room's conversation, so importing the Desk copy would store it a second time. */
export const roomStoredByItsBinding = (thread, summaries) => (Array.isArray(summaries) ? summaries : [])
  .some(summary => heldByOwnBinding(thread, summary?.clientThreadId, summary?.conversationId));
// Its messages and runs are read into the room instead of a second room. The room keeps whatever store identity it had: none
// (the Desk record goes on keeping its messages) or its own ID's, whose messages came first. Each store key counts its own
// sequence, so these messages carry theirs apart (boundSeq). Null when the pair differs or that key already has a room of its own.
export function hydrateRoomFromItsBinding(threads, history, options = {}) {
  const saved = history?.threadSnapshot, key = history?.clientThreadId, rows = Array.isArray(threads) ? threads : [];
  const room = rows.some(thread => thread?.id === key) ? null : rows.find(thread => heldByOwnBinding(thread, key, saved?.conversationId));
  if (!room) return null;
  const at = new Map();
  for (const event of history.events || []) {
    const id = event.details?.message?.localMessageId || event.localMessageId;
    if (id && Number.isFinite(event.ts) && !at.has(id)) at.set(id, event.ts);
  }
  return hydrateLocalChatThread(room, { ...history, clientThreadId: room.id, localConversationId: null,
    threadSnapshot: { ...saved, id: room.id, localConversationId: null },
    messages: (history.messages || []).map(({ localSeq, ...message }) => Number.isSafeInteger(localSeq)
      ? { ...message, boundSeq: { key, seq: localSeq, at: at.get(message.localMessageId) } } : message),
    runs: (history.runs || []).map(run => ({ ...run, localThreadId: room.id })) }, options);
}

// Historical run projections can carry a published Briefing (and CHAT-08
// published results) even when the bounded message projection does not. Bind
// by run identity, never by the visible/local message ID (Answer ID is the
// native conversation/run pair).
export function projectLocalRunRelations(messages, runs) {
  const projected = (Array.isArray(messages) ? messages : []).filter(m => m && typeof m === 'object').map(copy);
  for (const run of Array.isArray(runs) ? runs : []) {
    if (!run || typeof run !== 'object') continue;
    const briefing = run.briefing || (Array.isArray(run.context?.briefings) ? run.context.briefings.at(-1) : undefined);
    const runOutputs = publishedOutputs(run.outputs);
    const outputs = runOutputs.length ? runOutputs : publishedOutputs(run.context?.outputs);
    if (!briefing && !outputs.length) continue;
    const anchor = briefing || outputs[0];
    const identity = {
      conversationId: run.conversationId || anchor.conversationId || null,
      runId: run.runId || anchor.runId || null,
      answerId: run.answerId || anchor.answerId || null,
    };
    if (['conversationId', 'runId', 'answerId'].some(key => run[key] && anchor[key] && run[key] !== anchor[key])) continue;
    const candidates = projected.map((message, index) => ({ message, index })).filter(({ message }) => {
      if (message.role !== 'assistant') return false;
      const localMatch = !!run.localRunId && message.localRunId === run.localRunId;
      const nativeMatch = !!run.conversationId && !!run.runId
        && message.conversationId === run.conversationId && message.runId === run.runId;
      if (!localMatch && !nativeMatch) return false;
      return ['conversationId', 'runId', 'answerId'].every(key => !message[key] || !identity[key] || message[key] === identity[key]);
    });
    const target = candidates.findLast(({ message }) => message.phase === 'final_answer') || candidates.at(-1);
    if (!target) continue;
    const next = { ...target.message };
    for (const key of ['conversationId', 'runId', 'answerId']) if (!next[key] && identity[key]) next[key] = identity[key];
    if (briefing) next.briefing = copy(briefing);
    if (outputs.length && !(Array.isArray(next.outputs) && next.outputs.length)) next.outputs = outputs;
    for (const [key, fallback] of [
      ['contextCaptures', run.context?.captures], ['contextPackets', run.context?.packets],
      ['artifacts', run.artifacts],
    ]) {
      const value = run[key] || fallback;
      if ((!Array.isArray(next[key]) || !next[key].length) && Array.isArray(value) && value.length) next[key] = copy(value);
    }
    projected[target.index] = next;
  }
  return projected;
}

function sameLocalRun(a, b) {
  if (['localConversationId', 'clientThreadId', 'conversationId', 'runId'].some(key => a[key] && b[key] && a[key] !== b[key])) return false;
  return !!(a.localRunId && a.localRunId === b.localRunId || a.conversationId && a.runId && a.conversationId === b.conversationId && a.runId === b.runId);
}
const LOCAL_RUN_TERMINAL_STATUSES = ['completed', 'failed', 'interrupted', 'cancelled', 'unavailable'];
function mergeRunPair(previous, incoming) {
  const prevHasSeq = Number.isSafeInteger(previous.localSeq);
  const incHasSeq = Number.isSafeInteger(incoming.localSeq);
  const ordered = prevHasSeq && incHasSeq && previous.localSeq !== incoming.localSeq;
  const prevDone = LOCAL_RUN_TERMINAL_STATUSES.includes(previous.status);
  const incDone = LOCAL_RUN_TERMINAL_STATUSES.includes(incoming.status);
  const previousNewer = ordered ? previous.localSeq > incoming.localSeq
    : (prevDone && !incDone) || (prevHasSeq && !incHasSeq && incDone === prevDone);
  return previousNewer ? { ...copy(incoming), ...copy(previous) } : { ...copy(previous), ...copy(incoming) };
}
export function mergeLocalChatRuns(current = [], persisted = []) {
  const runs = [];
  for (const existing of Array.isArray(current) ? current : []) {
    if (!existing || typeof existing !== 'object') continue;
    const index = runs.findIndex(run => sameLocalRun(run, existing));
    if (index < 0) runs.push(copy(existing));
    else runs[index] = mergeRunPair(runs[index], existing);
  }
  for (const incoming of Array.isArray(persisted) ? persisted : []) {
    if (!incoming || typeof incoming !== 'object') continue;
    if (!incoming.localRunId && !(incoming.conversationId && incoming.runId)) continue;
    const index = runs.findIndex(run => sameLocalRun(run, incoming));
    if (index < 0) runs.push(copy(incoming));
    else runs[index] = mergeRunPair(runs[index], incoming);
  }
  return runs.map(separateChatWork);
}

// A stored answer names its LOCAL run; the public native IDs live on that
// run's checkpoint/events. Only copy these three display identifiers, never
// execution context, outputs, account data, or the latest run in the room.
const HISTORY_ANSWER_IDS = ['conversationId', 'runId', 'answerId'];
function compatibleAnswerIds(current, evidence) {
  const ids = {};
  for (const key of HISTORY_ANSWER_IDS) {
    const id = evidence[key];
    if (typeof id !== 'string' || !id) continue;
    if (current[key] && current[key] !== id) return null;
    ids[key] = id;
  }
  return ids;
}
export function fillHistoryAnswerIds(message, evidence) {
  if (message.role !== 'assistant' || typeof evidence?.runId !== 'string' || !evidence.runId) return message;
  const ids = compatibleAnswerIds(message, evidence);
  return ids ? { ...message, ...ids } : message;
}
const inHistoryScope = (row, thread) => row && (!row.clientThreadId || row.clientThreadId === thread.clientThreadId)
  && (!row.localConversationId || row.localConversationId === thread.localConversationId);
function historyRunOrigins(page) {
  const origins = new Map();
  const add = (localRunId, row) => {
    if (typeof localRunId !== 'string' || !localRunId || !inHistoryScope(row, page.thread)) return;
    const previous = origins.get(localRunId);
    if (previous === null) return; // contradictory evidence stays unresolved
    const ids = compatibleAnswerIds(previous || {}, row);
    origins.set(localRunId, ids && { ...previous, ...ids });
  };
  for (const run of Array.isArray(page.runs) ? page.runs : []) add(run?.localRunId, run);
  for (const event of Array.isArray(page.events) ? page.events : []) {
    if (!inHistoryScope(event, page.thread) || !event.localRunId) continue;
    add(event.localRunId, { runId: event.runId });
    const run = event.details?.run;
    if (run && (!run.localRunId || run.localRunId === event.localRunId)) add(event.localRunId, run);
  }
  return origins;
}

// This is the only v1 HTTP-to-UI adapter. Historical events are retained as
// data, never dispatched through reduceChatEvent (which would replay effects).
export function normalizeLocalHistoryPage(page, clientThreadId) {
  if (page?.protocolVersion !== 1 || !page.thread || page.thread.clientThreadId !== clientThreadId) return null;
  const localConversationId = page.thread.localConversationId;
  if (typeof localConversationId !== 'string' || !localConversationId) return null;
  const origins = historyRunOrigins(page);
  const asMessage = (message, event = {}) => fillHistoryAnswerIds({
    ...copy(message),
    localMessageId: message.localMessageId || event.localMessageId || undefined,
    localRunId: message.localRunId || event.localRunId || undefined,
    messageId: message.messageId || event.messageId || undefined,
    id: message.localMessageId || event.localMessageId || message.id || message.messageId || event.messageId,
    providerItemId: message.providerItemId || message.messageId || event.messageId || undefined,
    content: message.content ?? message.text ?? '',
    localSeq: event.seq ?? message.localSeq,
    localHistory: true,
  }, inHistoryScope(message, page.thread) && inHistoryScope(event, page.thread)
    && (!event.localRunId || !message.localRunId || event.localRunId === message.localRunId)
    ? origins.get(message.localRunId || event.localRunId) : null);
  const asRun = (run, event = {}) => ({
    ...copy(run), ...localComputerFields(run, event), ...localRateLimitFields(run, event, page.thread),
    localRunId: run.localRunId || event.localRunId || undefined,
    runId: run.runId || event.runId || undefined,
    localSeq: event.seq ?? run.localSeq,
    localHistory: true, localThreadId: clientThreadId, localConversationId,
    pendingApprovals: (Array.isArray(run.pendingApprovals) ? run.pendingApprovals : [])
      .filter(approval => approval && typeof approval === 'object')
      .map(approval => ({ ...approval, stale: true })),
    pendingUserInputs: (Array.isArray(run.pendingUserInputs) ? run.pendingUserInputs : []).map(publicUserInput).filter(Boolean).map(input => ({ ...input, stale: true })),
    subAgents: (Array.isArray(run.subAgents) ? run.subAgents : []).map(publicSubAgent).filter(Boolean).slice(0, MAX_SUB_AGENTS),
  });
  const events = copy((Array.isArray(page.events) ? page.events : []).filter(event => event && typeof event === 'object'));
  const eventMessages = [];
  const eventRuns = [];
  for (const event of events) {
    const storedRun = event.details?.run && typeof event.details.run === 'object' ? event.details.run : null;
    if (storedRun) Object.assign(storedRun, localRateLimitFields(storedRun, event, page.thread));
    if (event.event === 'run.rateLimit') {
      const projectedRun = (Array.isArray(page.runs) ? page.runs : []).find(run => run && (
        event.localRunId && run.localRunId === event.localRunId || event.runId && run.runId === event.runId));
      const rateLimit = publicRunRateLimit(event.details?.rateLimit, event, storedRun, projectedRun, page.thread);
      event.details = { ...(storedRun ? { run: storedRun } : {}), rateLimit,
        error: quotaErrorForRateLimit(rateLimit, event.details?.error) };
    }
    if (event.details?.message && typeof event.details.message === 'object') {
      const item = asMessage(event.details.message, event);
      const index = eventMessages.findIndex(previous => sameLocalMessage(previous, item, true));
      if (index < 0) eventMessages.push(item);
      else eventMessages[index] = mergeOrderedLocalMessage(eventMessages[index], item);
    }
    if (storedRun) eventRuns.push(asRun(storedRun, event));
  }
  const messages = mergeLocalChatMessages(eventMessages,
    (Array.isArray(page.messages) ? page.messages : []).filter(message => message && typeof message === 'object').map(message => asMessage(message)).filter(message => !!message.id), { sameStore: true });
  const runs = mergeLocalChatRuns((Array.isArray(page.runs) ? page.runs : []).filter(run => run && typeof run === 'object').map(run => asRun(run)), eventRuns);
  const coverage = copy(page.coverage || null);
  const missingCheckpoint = page.projectionTruncated === true && events.some(event => !event.details?.message && !event.details?.run);
  return {
    clientThreadId, localConversationId, threadSnapshot: { ...copy(page.thread), id: clientThreadId },
    messages, runs, events,
    coverage, nextCursor: page.nextCursor ?? null,
    ...(page.liftedLimit !== undefined && { liftedLimit: typeof page.liftedLimit === 'string' && page.liftedLimit || null }),
    hasMore: page.hasMore === true, projectionTruncated: page.projectionTruncated === true,
    knownGap: missingCheckpoint || page.projectionTruncated === true && events.length === 0,
  };
}
export function createChatEpochScope({ makeController = () => new AbortController() } = {}) {
  let epoch = 0;
  const active = new Set();
  const generations = new Map();
  const generation = scope => generations.get(scope) || 0;
  const profileKey = (scope, profile) => JSON.stringify([scope, profile]);
  return {
    current: () => epoch,
    begin: (scope = 'codex', profile = null) => { const controller = makeController();
      const token = { epoch, scope, profile, generation: generation(scope),
        profileGeneration: generation(profileKey(scope, profile)), controller, signal: controller.signal };
      active.add(token); return token; },
    valid: token => typeof token === 'number' ? token === epoch
      : !!token && typeof token === 'object' && token.epoch === epoch && token.generation === generation(token.scope)
        && token.profileGeneration === generation(profileKey(token.scope, token.profile)),
    finish: token => active.delete(token),
    reset: (scope, profile = null) => {
      if (scope === undefined) { epoch++; generations.clear(); }
      else {
        const key = profile === null ? scope : profileKey(scope, profile); generations.set(key, generation(key) + 1);
        // Legacy run callbacks have no recorded slot: they cannot outlive an
        // account change of that engine, but known other slots stay valid.
        if (profile !== null) generations.set(profileKey(scope, null), generation(profileKey(scope, null)) + 1);
      }
      for (const token of active) if (scope === undefined || token.scope === scope && (profile === null || token.profile === null || token.profile === profile)) {
        token.controller.abort(); active.delete(token);
      }
    },
  };
}
const identityText = value => typeof value === 'string' ? value.trim() : '';
const markerText = value => identityText(value).toLowerCase().replace(/[\s_-]+/g, '');
function isProviderIdentity(value, ...providerNames) {
  const markers = new Set(['chatgpt', 'apikey', 'api', 'codex', 'openai', 'oauth', 'oauth2', 'unknown', 'none', 'null', 'undefined', ...providerNames.map(markerText)]);
  const candidate = markerText(value);
  return !candidate || markers.has(candidate);
}
export function codexAccountKey(status) {
  if (!status?.isLoggedIn || status.identityStatus === 'unknown') return null;
  const id = identityText(status.accountId);
  const email = identityText(status.accountEmail).toLowerCase();
  const identity = id && !isProviderIdentity(id, status.provider, status.authMode)
    ? id : /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
  return identity ? `codex:${identityText(status.authMode)}:${identity}` : null;
}
export function codexAccountChanged(previousKey, status) {
  const nextKey = codexAccountKey(status);
  if (!nextKey || typeof previousKey !== 'string' || !previousKey.startsWith('codex:')) return false;
  const [, mode, ...identity] = previousKey.split(':');
  // An old cached provider-only key never proved which account owned the session.
  if (isProviderIdentity(identity.join(':'), mode)) return false;
  return nextKey !== previousKey;
}
// U11 (L1 c18): profile, subscription account, folder and screen combine independently. A room that runs on a non-default Codex engine
// profile is bound to THAT profile's account, never to this window's default Codex sign-in (Contract §14.1: a Run keeps its
// engineProfileId; changing the default does not move it). The key is a UI fence like codexAccountKey, never an ownership grant: the
// helper still checks the profile's owner on every resume. Built from the profile row the bridge reports (signed in, its account email).
const CODEX_DEFAULT_PROFILE = 'codex-default';
const codexSlotId = id => (typeof id === 'string' && id.trim() && id !== CODEX_DEFAULT_PROFILE ? id : null);
// The non-default Codex profile row the bridge lists for this id (every added profile is listed), else null: a profile this window does
// not know keeps today's default-account check.
function codexSlotProfile(engineProfileId, context = {}) {
  const slot = codexSlotId(engineProfileId);
  if (!slot) return null;
  const row = engineRows(context.engines).find(entry => entry.id === 'codex');
  return (Array.isArray(row?.profiles) ? row.profiles : []).find(entry => entry?.id === slot) ?? null;
}
export function codexSlotAccountKey(engineProfileId, context = {}) {
  const profile = codexSlotProfile(engineProfileId, context), slot = profile ? engineProfileId : null;
  if (!slot) return null;
  const email = identityText(profile?.auth?.account).toLowerCase();
  return profile?.auth?.status === 'signedIn' && /^[^\s@]+@[^\s@]+$/.test(email) ? `codex:slot:${slot}:${email}` : null;
}
/** The account a Codex room is checked against: its own engine profile's (a non-default profile), else the default sign-in. */
export function codexRoomAccountKey(thread, authStatus, context = {}) {
  return codexSlotProfile(thread?.engineProfileId, context) ? codexSlotAccountKey(thread.engineProfileId, context) : codexAccountKey(authStatus);
}
// L1 c19 (Contract §14.1: a Run keeps its engineProfileId). A Codex room on another engine profile this window knows: its account is
// that profile's, so the DEFAULT sign-in changing or signing out leaves the room, its requests, runs and binding alone.
// All new UI copy for the Google Antigravity engine (flag EGDESK_ENGINE_ANTIGRAVITY)
// gathered in one constant. Never rendered while the bridge does not advertise
// an `antigravity` row in /v1/state engines[].
export const ANTIGRAVITY_UI_TEXT = Object.freeze({
  label: 'Antigravity',
  sectionTitle: 'Antigravity',
  disconnectedTitle: '연결 안 됨',
  disconnectedSub: `${BRIDGE_PROGRAM_NAME}에 닿지 않아 Antigravity 상태를 확인할 수 없습니다.`,
  notInstalledTitle: 'Antigravity 도구 설치 필요',
  notInstalledSub: '이 컴퓨터에 공식 Antigravity 도구(1.5.24 이상)를 설치한 뒤 다시 확인해 주세요.',
  versionUnsupportedTitle: 'Antigravity를 사용할 수 없습니다',
  versionBelowMinimum: '지금 버전으로는 대화를 시작할 수 없습니다. Antigravity 도구를 1.5.24 이상으로 업데이트한 뒤 다시 확인해 주세요.',
  versionUnknown: 'Antigravity 도구 버전을 읽을 수 없어 대화를 시작할 수 없습니다. 설치 상태를 확인한 뒤 다시 확인해 주세요.',
  versionUnsupportedOther: '지금 설치된 Antigravity 도구로는 대화를 시작할 수 없습니다. Antigravity 도구를 업데이트한 뒤 다시 확인해 주세요.',
  versionBadgeUnknown: '설치 확인 필요',
  versionBadgeUpdate: '업데이트 필요',
  disabledReason: 'Antigravity 연결이 중지됐습니다. 연결 프로그램을 다시 켠 뒤 확인해 주세요.',
  signedInSub: '로그인됨',
  signedInMethodLabel: 'Google 로그인',
  signedOutTitle: '로그인되어 있지 않습니다',
  signedOutSub: 'Antigravity에 로그인하면 대화를 시작할 수 있습니다.',
  signedOutHint: `로그인을 눌러 터미널에서 공식 로그인을 마친 뒤 다시 확인해 주세요. ${LOGIN_CREDENTIAL_PRIVACY_NOTE}`,
  loginCommand: 'agy acp --login',
  loginCommandLabel: '로그인 명령',
  unknownTitle: '로그인 상태 확인 안 됨',
  unknownSub: 'Antigravity 상태를 다시 확인해 주세요.',
  loginButton: '로그인',
  loginOpening: '터미널 여는 중…',
  loginButtonTitle: '터미널에서 공식 Antigravity 로그인을 시작합니다',
  loginStarted: `터미널에서 Google Antigravity 공식 로그인을 마친 뒤 다시 확인을 눌러 주세요. ${LOGIN_CREDENTIAL_PRIVACY_NOTE}`,
  refreshButton: COMMON_STATUS_COPY.recheck,
  refreshChecking: '확인 중…',
  actionErrorPrefix: 'Antigravity 상태를 바꾸지 못했습니다: ',
  actionErrorText: 'Antigravity 상태를 바꾸지 못했습니다.',
  bridgeErrorFallback: '연결 프로그램 오류',
  techSummary: '기술 정보',
  readinessLoginRequired: 'Antigravity 로그인이 필요합니다',
  readinessCheckConnection: 'Antigravity 연결을 확인해 주세요',
  contextUnsupported: '현재 Antigravity 연결에서는 선택한 자료를 사용할 수 없어 보내지 않았습니다. 자료를 제외한 뒤 다시 보내 주세요.',
});

export function codexRoomOnOtherProfile(thread, context = {}) {
  return !!thread && (!thread.engineId || thread.engineId === 'codex') && !!codexSlotProfile(thread.engineProfileId, context);
}
/** The rooms a default sign-in change keeps (ids): every Codex room on another known engine profile. */
export function codexDefaultSwitchKeeps(threads, context = {}) {
  return new Set((Array.isArray(threads) ? threads : []).filter(thread => codexRoomOnOtherProfile(thread, context)).map(thread => thread.id));
}
/** A room's account fence: its account key while it is current (the default room also needs the window's cached default to name it), else null. */
export function codexRoomAccountCurrent(thread, authStatus, cachedDefaultKey, context = {}) {
  const key = codexRoomAccountKey(thread, authStatus, context);
  return key && (codexRoomOnOtherProfile(thread, context) || cachedDefaultKey === key) ? key : null;
}
// L1 c21, owner decision (2): the same room continues on another account of its engine. Its messages, draft and selections stay (they
// are kept elsewhere by room id); the engine thread does not: no native conversation until the next send, a fresh binding for the new
// account, the same local room binding (the bridge's store keys the room by it).
export function continueRoomOnAccount(thread, engineProfileId) {
  if (!thread || typeof engineProfileId !== 'string' || !engineProfileId) return thread;
  invalidatePersistentPick(thread);
  const next = { ...thread, engineProfileId, conversationId: null, bindingAccountKey: null, bindingState: 'fresh', retainedNativeBinding: null,
    resuming: false, sendError: null, clientBindingId: clientThreadBinding(thread), ...keepEarlierBindings(thread, clientThreadBinding(thread)) };
  if (thread.type === 'dm' && thread.profileEnabled !== true && codexSlotId(engineProfileId)) {
    switchedRooms.set(next, { slot: engineProfileId, room: next.id, client: next.clientBindingId,
      previous: thread.conversationId || thread.retainedNativeBinding?.conversationId });
  }
  return next;
}
// The window-only account switch has no protocol request. Keep its original
// room and observed slot identity local to that transition, never on disk.
const switchedRooms = new WeakMap();
function switchedRoomOwner(thread, run, context) {
  const pick = switchedRooms.get(thread);
  if (!pick || context.chatProtocol || thread.profileEnabled || thread.conversationId || thread.retainedNativeBinding
      || thread.id !== pick.room || clientThreadBinding(thread) !== pick.client || thread.engineProfileId !== pick.slot
      || !identityText(run.conversationId) || run.conversationId === pick.previous || run.accepted === false
      || run.boardMember || run.pinnedProfile || run.profileBinding || run.accountIdentity && run.accountIdentity.status !== 'verified'
      || run.localThreadId != null && run.localThreadId !== pick.room || run.clientThreadId != null && run.clientThreadId !== pick.client
      || !runEngineMatches(run, 'codex') || run.engine?.engineId != null && run.engine.engineId !== 'codex'
      || (run.engineProfileId ?? run.engine?.engineProfileId) !== pick.slot
      || run.engine?.engineProfileId != null && run.engine.engineProfileId !== pick.slot
      || context.threads?.some(other => other.id !== pick.room && (other.conversationId === run.conversationId
        || other.retainedNativeBinding?.conversationId === run.conversationId))) return null;
  const rows = engineRows(context.engines).filter(row => row.id === 'codex');
  const profiles = rows.length === 1 && Array.isArray(rows[0].profiles) ? rows[0].profiles.filter(p => p?.id === pick.slot) : [];
  if (profiles.length !== 1 || profiles[0].owned === false || profiles[0].status && profiles[0].status !== 'available') return null;
  const owner = codexSlotAccountKey(pick.slot, context);
  if (!knownCodexAccountKey(owner) || !knownCodexAccountKey(run.accountKey) || run.accountKey !== roomAccountScope(thread, context).accountKey) return null;
  pick.owner ??= owner;
  return pick.owner === owner ? owner : null;
}
// L1 c21, owner decision (3): with the pref "on" a default-account change keeps the task list (each task's own account is checked when it
// resumes, by the bridge); returns what to put back after the reset, or null (pref off: as before).
export function keptTasksOnDefaultSwitch(codex, pref) {
  if (pref !== 'on' || !codex) return null;
  return { taskBoard: codex.taskBoard, taskContinue: codex.taskContinue ?? null, taskApproval: codex.taskApproval ?? null,
    taskResume: codex.taskResume ?? null, planProposals: codex.planProposals };
}
// ---- L1 c24 (U11, owner decision: a room's checks use the ROOM's account). Behind the room-account flag: codex.roomAccountMode === 'on' (the window
// mirrors pref egdesk.roomAccount; a plain object without it is "off"), default off, and then every function below answers exactly as the default
// sign-in did before. A room on another Codex engine profile that the window knows is keyed to THAT profile's account.
export const roomAccountModeOn = codex => codex?.roomAccountMode === 'on';
const roomOnSlot = (thread, codex) => roomAccountModeOn(codex) && codexRoomOnOtherProfile(thread, codex);
/**
 * roomAccountScope(thread, codex) -> { accountKey, cachedAccountKey, access, slot }
 *   accountKey        the key the room's input/receipt/evidence checks compare against (null: not signed in on that room's account)
 *   cachedAccountKey  what the window cached for that account (the default's cache, or the profile's own key: it has no separate cache)
 *   access            the default account's access state, or null for a profile room (the default's quota state is not its own)
 */
export function roomAccountScope(thread, codex) {
  if (roomOnSlot(thread, codex)) {
    const key = codexSlotAccountKey(thread.engineProfileId, codex);
    return Object.freeze({ accountKey: key, cachedAccountKey: key, access: null, slot: true });
  }
  return Object.freeze({ accountKey: codexAccountKey(codex?.authStatus), cachedAccountKey: codex?.codexAccountKey ?? null, access: codex?.authStatus?.access?.state, slot: false });
}
/** The account part of a change signature: the default sign-in's parts, or (a profile room) that profile's own key and sign-in state. */
export function roomAccountParts(thread, codex, defaultParts) {
  if (!roomOnSlot(thread, codex)) return defaultParts;
  const profile = codexSlotProfile(thread.engineProfileId, codex);
  return ['room-slot', thread.engineProfileId, codexSlotAccountKey(thread.engineProfileId, codex), profile?.auth?.status ?? null];
}
export function knownCodexAccountKey(key) {
  if (typeof key !== 'string' || !key.startsWith('codex:')) return false;
  const [, mode, ...identity] = key.split(':');
  return !isProviderIdentity(identity.join(':'), mode);
}
// A Board room where only Agents were called by name (or where nothing went through) has no engine conversation of its own to protect:
// each called Agent's conversation is its own record, and the helper checks that record's account on every call. The room itself
// is let go only for the account that was signed in when it was left.
const saysOnlyToMembers = thread => (thread?.messages || []).every(message => message?.role === 'user'
  ? message.boardMembersOnly === true || message.status === 'failed' : message?.role !== 'assistant' || !!message.boardMemberProfileId);
// The Desk record leaves out messages the store holds, so a reopened room can come back empty: the account noted at the send tells it was used.
const neverOpenedItsOwn = thread => saysOnlyToMembers(thread) && (!!thread?.messages?.length || knownCodexAccountKey(thread?.bindingAccountKey));
export function detachNativeThread(thread, savedAccountKey, nonce) {
  // Non-Codex engines' durable bindings are checked by /chat/resume, not a Codex
  // account key from Desk preferences. Keep the original local/native routing pair.
  if (thread.engineId === 'claude' || thread.engineId === 'antigravity') return {
    ...thread, conversationId: thread.conversationId || thread.retainedNativeBinding?.conversationId || null,
    clientBindingId: thread.retainedNativeBinding?.clientThreadId || thread.clientBindingId || null,
    bindingAccountKey: null, bindingState: 'server-check-required', retainedNativeBinding: null,
    resuming: false, preparingInput: false, sendError: null,
  };
  const prior = thread.retainedNativeBinding;
  const activeId = thread.conversationId;
  const conversationId = activeId || prior?.conversationId || null;
  const membersOnly = !conversationId && (prior ? prior.boardMembersOnly === true : neverOpenedItsOwn(thread));
  const accountKey = activeId || !prior
    ? (Object.hasOwn(thread, 'bindingAccountKey') && (thread.bindingAccountKey || !membersOnly) ? thread.bindingAccountKey : savedAccountKey)
    : prior?.accountKey ?? null;
  // An old reducer could restore the CID while leaving the isolation nonce
  // active. Do not overwrite its intact original pair on another detach.
  const sameRetainedPair = prior?.conversationId === conversationId && prior?.accountKey === accountKey
    && typeof prior?.clientThreadId === 'string' && !!prior.clientThreadId.trim();
  const retained = conversationId || prior || thread.messages?.length || membersOnly ? {
    conversationId,
    clientThreadId: sameRetainedPair ? prior.clientThreadId : activeId || !prior ? clientThreadBinding(thread) : prior.clientThreadId,
    accountKey: accountKey || null,
    reason: conversationId && knownCodexAccountKey(accountKey) ? 'awaiting-identity' : 'ownership-unverified',
    ...(membersOnly && { boardMembersOnly: true, ...(prior?.usedInStore && { usedInStore: true }) }),
  } : null;
  return {
    // Nothing was sent from an unused room, so there is nothing to isolate. Its first send must be stored under the room ID,
    // or the next restart imports the room a second time against its own conversation.
    ...thread, conversationId: null, clientBindingId: retained ? freshClientThreadBinding(thread, nonce) : null,
    bindingAccountKey: null, retainedNativeBinding: retained, ...keepEarlierBindings(thread, retained?.clientThreadId),
    bindingState: retained ? retained.reason === 'awaiting-identity' ? 'awaiting-identity' : 'quarantined' : 'fresh',
    resuming: false, preparingInput: false, sendError: null,
  };
}
// The Desk closed after the bridge accepted a first send but before the Desk record learned of it: the room looks unused,
// yet the store ties its ID to a native conversation. Without the owner's proof that conversation is not resumed here,
// so the room gets the isolation binding any used room gets. `busy`: a send from this room is still being answered.
// A room still held for its sign-in only notes it: its ID is chosen when it is let go.
export function isolateRoomUsedInStore(thread, history, nonce, { busy = false } = {}) {
  const held = thread?.retainedNativeBinding;
  if (!busy && held?.boardMembersOnly === true && !held.usedInStore && !thread.conversationId && history?.threadSnapshot?.conversationId
      && history.clientThreadId === held.clientThreadId) return { ...thread, retainedNativeBinding: { ...held, usedInStore: true } };
  if (busy || !thread || thread.conversationId || thread.clientBindingId || thread.retainedNativeBinding || thread.messages?.length && !neverOpenedItsOwn(thread)
      || !history?.threadSnapshot?.conversationId || history.clientThreadId !== thread.id) return thread;
  return { ...thread, clientBindingId: freshClientThreadBinding(thread, nonce) };
}
export function reconcileNativeThread(thread, authStatus, context = {}) {
  const switched = switchedRooms.get(thread);
  if (switched && !context.chatProtocol) switched.owner ??= codexSlotAccountKey(switched.slot, context);
  // A lost account/catalog invalidates this selection even if it later returns.
  if (thread?.persistentPick) chatModelView(thread, { ...context, auth: authStatus, engineId: chatThreadEngineId(thread, context) });
  if (thread.engineId === 'claude' || thread.engineId === 'antigravity') return thread.retainedNativeBinding?.conversationId
    ? detachNativeThread(thread, null, null) : thread;
  // Restore only the checked CID, never the spent effort, when its exact
  // account and catalog become observable again after the receipt.
  if (firstAgentMarkers.get(thread.persistentPick)?.deferred && context.chatProtocol) {
    thread = reconcileAgentReceipt(thread, context);
  }
  const key = codexRoomAccountKey(thread, authStatus, context); // L1 c18: the room's own engine profile's account
  const retained = thread.retainedNativeBinding;
  if (!key || !retained || thread.conversationId) return thread;
  if (typeof retained.conversationId === 'string' && retained.conversationId.trim()
      && typeof retained.clientThreadId === 'string' && retained.clientThreadId.trim()
      && knownCodexAccountKey(retained.accountKey) && retained.accountKey === key) {
    // Matching local identity only permits the helper's ownership check. Its
    // durable resume contract requires the original client/native pair.
    if (thread.type === 'dm') rememberContinuation(context, retained.conversationId, retained.clientThreadId, thread.engineProfileId);
    return { ...thread, conversationId: retained.conversationId, clientBindingId: retained.clientThreadId,
      bindingAccountKey: retained.accountKey, bindingState: 'verified' };
  }
  if (retained.boardMembersOnly === true && !retained.conversationId && typeof retained.clientThreadId === 'string' && retained.clientThreadId.trim()
      && knownCodexAccountKey(retained.accountKey) && retained.accountKey === key && saysOnlyToMembers(thread)) {
    // Nothing to resume: the room goes on under its own ID, which also names the called Agents' conversations. When the store ties
    // that ID to a conversation this room does not know, it keeps the unused binding it was held under instead.
    return { ...thread, clientBindingId: retained.usedInStore ? clientThreadBinding(thread) : retained.clientThreadId === thread.id ? null : retained.clientThreadId,
      bindingAccountKey: retained.accountKey, bindingState: 'fresh', retainedNativeBinding: null };
  }
  return { ...thread, bindingState: 'quarantined', retainedNativeBinding: { ...retained,
    reason: knownCodexAccountKey(retained.accountKey) && retained.accountKey !== key ? 'identity-mismatch' : 'ownership-unverified' } };
}
export const nativeBindingHeld = thread => !!thread?.retainedNativeBinding && !thread.conversationId;
export function nativeBindingHoldText(thread) {
  if (!nativeBindingHeld(thread)) return null;
  const reason = thread.retainedNativeBinding.reason;
  const why = reason === 'identity-mismatch' ? '이 방을 시작한 계정과 현재 계정이 달라 이어서 보낼 수 없습니다.'
    : '이 방을 시작한 계정을 확인하지 못해 이어서 보낼 수 없습니다.';
  return why + ' 기존 기록은 이 방에 남고, 새 방에는 대화나 초안을 가져가지 않습니다.';
}
export function canResumeNativeThread(thread, authStatus, context = {}) {
  // This permits the server check, never grants native ownership locally.
  if (thread?.engineId === 'claude' || thread?.engineId === 'antigravity') return !!thread.conversationId && chatThreadReadiness(thread, context).ready;
  // A vanished explicit slot must not make a cached window key usable.
  if (thread?.type === 'dm' && codexSlotId(thread.engineProfileId) && !codexSlotProfile(thread.engineProfileId, context)) return false;
  return !!thread?.conversationId && thread.bindingState === 'verified'
    && knownCodexAccountKey(thread.bindingAccountKey)
    && thread.bindingAccountKey === codexRoomAccountKey(thread, authStatus, context); // L1 c18: the room's own profile's account
}
export function nativeBindingForRun(thread, run, context = {}) {
  if (thread.engineId === 'claude' || thread.engineId === 'antigravity') return { bindingAccountKey: null,
    bindingState: run.accountIdentity?.status === 'verified' ? 'server-verified' : 'server-check-required' };
  const established = !!thread.conversationId && thread.conversationId === run.conversationId
    && thread.bindingState === 'verified' && knownCodexAccountKey(thread.bindingAccountKey);
  // Preserve proof for the same native conversation, never borrow it for a new CID.
  // L1 c18: a run on a non-default Codex engine profile binds the room to that profile's account (run.accountKey is the window's
  // default sign-in, which did not run it); unknown profile account -> unverified, never the default's.
  // The first saved-Agent persistent receipt need not echo the slot. Only
  // observePersistentBinding's checked run can carry its pre-dispatch proof.
  // Unlike persistent, an ordinary send does not enforce the requested
  // slot. Neither the failed POST nor the window owner proves this run's
  // route. Wait for the helper's actual run slot (e.g. a state snapshot).
  const request = context.chatProtocol?.requests?.[run.requestId];
  const ordinary = ordinaryAgentPosts.get(request);
  if (ordinary) {
    const { confirmed, owners, actor, id, revision, client, room } = ordinary;
    const slot = confirmed?.slot, key = owners.get(slot);
    const matches = confirmed?.run === run && slot === run.engineProfileId && knownCodexAccountKey(key) && knownCodexAccountKey(actor)
      && request.status === 'accepted' && request.requestId === ordinary.requestId && run.requestId === ordinary.requestId
      && context.chatProtocol.runs[runKey(run.conversationId, run.runId)] === run
      && request.accountKey === actor && run.accountKey === actor && run.submissionOwnerCaptured && !run.boardMember
      && request.conversationId === run.conversationId && request.runId === run.runId && request.answerId === run.answerId
      && thread.id === room && run.localThreadId === room && run.clientThreadId === client && clientThreadBinding(thread) === client
      && (!thread.conversationId || thread.conversationId === run.conversationId) && (!thread.engineProfileId || thread.engineProfileId === slot)
      && (ordinary.directSlot ? thread.profileEnabled !== true && thread.engineProfileId === slot && !run.pinnedProfile
        : thread.profileEnabled === true && thread.agentProfileId === id && run.pinnedProfile?.id === id && run.pinnedProfile.revision === revision)
      && context.threads?.some(other => other.id !== room && other.conversationId === run.conversationId) === false;
    if (matches && (established ? thread.bindingAccountKey === key : ordinaryAgentOwners(context).get(slot) === key
        && (ordinary.directSlot || storedAgentRevisions.get(context.profileEngines)?.get(id) === revision))) {
      // After a conflicting HTTP receipt the ordinary choice remains spent.
      // Its own verified snapshot permits a new explicit pick on this CID.
      if (thread.persistentPick === ordinary.marker) refusedAgentResets.delete(ordinary.marker);
      const pending = pendingDirectSlots.get(context.chatProtocol.requests);
      if (pending?.get(client) === request) pending.delete(client);
      rememberContinuation(context, run.conversationId, client, slot);
      return { bindingAccountKey: key, bindingState: 'verified' };
    }
    // Losing the account at snapshot time requires a fresh snapshot, not
    // merely an SSE delivery after the former account reappears.
    if (!established) {
      if (ordinary.directSlot && confirmed) ordinary.awaitSnapshot = true;
      ordinary.confirmed = null;
    }
    return { bindingAccountKey: null, bindingState: 'live-unverified' };
  }
  const retry = ordinaryAgentRuns.get(run);
  if (retry) {
    const slot = run.engineProfileId || run.engine?.engineProfileId;
    const verified = slot === retry.slot && thread.engineProfileId === slot
      && run.pinnedProfile?.id === retry.agent.id && run.pinnedProfile.revision === retry.agent.revision
      && clientThreadBinding(thread) === run.clientThreadId && thread.id === run.localThreadId
      && retry.agent.key === codexRoomAccountKey(thread, context.authStatus, context);
    return verified ? { bindingAccountKey: retry.agent.key, bindingState: 'verified' }
      : { bindingAccountKey: null, bindingState: 'live-unverified' };
  }
  const post = firstAgentPosts.get(request);
  if (post && post.slot !== CODEX_DEFAULT_PROFILE) {
    if (post.firstRun === run && thread.engineProfileId === post.slot && clientThreadBinding(thread) === post.request.clientThreadId
        && (established ? thread.bindingAccountKey === post.agent.key : post.agent.key === codexSlotAccountKey(post.slot, context))) {
      rememberContinuation(context, run.conversationId, run.clientThreadId, post.slot);
      return { bindingAccountKey: post.agent.key, bindingState: 'verified' };
    }
    return { bindingAccountKey: null, bindingState: 'live-unverified' };
  }
  // The send error path passes only a CID and the request owner, without
  // the protocol or catalog. Neither this nor a copied request proves the
  // execution slot. Only the same verified CID can retain its binding.
  if (!post && !established && thread.type === 'dm' && (thread.profileEnabled === true
      ? (!run.requestId && !run.runId) || run.pinnedProfile || storedAgentRevisions.get(context.profileEngines)?.has(thread.agentProfileId)
      : codexSlotId(thread.engineProfileId))) {
    const owner = switchedRoomOwner(thread, run, context);
    if (owner) return { bindingAccountKey: owner, bindingState: 'verified' };
    return { bindingAccountKey: null, bindingState: 'live-unverified' };
  }
  const id = run.engineProfileId || run.engine?.engineProfileId;
  const slot = codexSlotProfile(id, context) ? id : null;
  if (post && thread.type === 'dm' && post.firstRun === run) rememberContinuation(context, run.conversationId, run.clientThreadId, post.slot);
  // Current login controls resume eligibility, not historical ownership.
  const accountKey = established ? thread.bindingAccountKey : slot ? codexSlotAccountKey(slot, context) : run.accountKey ?? null;
  return { bindingAccountKey: accountKey, bindingState: knownCodexAccountKey(accountKey) ? 'verified' : 'live-unverified' };
}
export function submissionFailureStatus(error) {
  // Durable replay carries the dispatch outcome even when the original
  // HTTP-only resume flag was not stored. Unknown is not a refusal.
  if (error?.resumeRequired === true || error?.dispatchStatus === 'unknown') return 'unconfirmed';
  if (error?.accepted === false) return 'failed';
  if (error?.status >= 400 && error.status < 500 && error.status !== 408) return 'failed';
  return 'unconfirmed';
}
export function settleReconciledRequests(state, clientThreadId, snapshot) {
  if (!state?.requests || typeof state.requests !== 'object' || typeof clientThreadId !== 'string' || !clientThreadId || snapshot?.historyComplete !== true || snapshot.truncated === true) return 0;
  let count = 0;
  for (const request of Object.values(state.requests)) {
    if (request && typeof request === 'object' && (request.localThreadId === clientThreadId || request.clientThreadId === clientThreadId) && request.status === 'unconfirmed') {
      request.status = 'reconciled';
      count++;
    }
  }
  return count;
}
function ensureStream(state, id) {
  return ownGet(state.streams, id) ?? ownSet(state.streams, id, { seen: {}, checkpoints: {}, seq: -1, generation: ++state.streamGeneration });
}
export function registerChatRequest(state, request, authStatus, engineId = 'codex', accountKey) {
  // L1 c24: accountKey (when given) is the room's own account key (roomAccountScope); without it, the default sign-in's, as before
  const nonCodex = engineId === 'claude' || engineId === 'antigravity';
  const authorName = engineId === 'antigravity' && (!request.authorName || request.authorName === 'Codex')
    ? ANTIGRAVITY_UI_TEXT.label : request.authorName;
  const entry = ownSet(state.requests, request.requestId, { ...request, ...(authorName !== undefined ? { authorName } : {}), ...(nonCodex ? { engineId } : {}),
    accountKey: nonCodex ? null : accountKey !== undefined ? accountKey : codexAccountKey(authStatus), status: 'submitting' });
  if (!nonCodex && request.conversationId) submittedConversations.set(entry, request.conversationId);
}
const REQUEST_PROJECT_TARGET_IDS = ['boardId', 'projectId', 'rootId'];
const REQUEST_PROJECT_TARGET_PRESENTATION = ['title', 'displayPath'];
const REQUEST_PROJECT_TARGET_FIELDS = new Set([...REQUEST_PROJECT_TARGET_IDS, ...REQUEST_PROJECT_TARGET_PRESENTATION]);
const REQUEST_PROJECT_TARGET_DISPLAY_LIMITS = { title: 120, displayPath: 1000 };

// An explicit selection for this request draft, not room ownership or authority.
// Copy only data fields; extra path/permission fields and accessors are refused.
// The bridge alone resolves these opaque IDs and checks their actual binding.
export function normalizeRequestProjectTarget(target) {
  if (target == null) return null;
  const invalid = () => new TypeError('Invalid request project target');
  if (typeof target !== 'object' || Array.isArray(target)) throw invalid();
  // Firefox windows and shared ES modules have different Object.prototype
  // identities. Check record structure without reading constructor/toString
  // (or Symbol.toStringTag), which could invoke an input object's accessors.
  const prototype = Object.getPrototypeOf(target);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null) throw invalid();
  const fields = Object.getOwnPropertyDescriptors(target);
  for (const key of Reflect.ownKeys(fields)) {
    if (!REQUEST_PROJECT_TARGET_FIELDS.has(key) || !Object.hasOwn(fields[key], 'value')) throw invalid();
  }
  const normalized = {};
  for (const key of REQUEST_PROJECT_TARGET_IDS) {
    const value = Object.hasOwn(fields, key) ? fields[key].value : undefined;
    // Match the bridge's projectTarget contract without interpreting ID syntax.
    if (typeof value !== 'string' || !value.trim() || value.length > 512 || value.includes('\0')) throw invalid();
    normalized[key] = value;
  }
  for (const key of REQUEST_PROJECT_TARGET_PRESENTATION) {
    if (!Object.hasOwn(fields, key)) continue;
    if (typeof fields[key].value !== 'string') throw invalid();
    normalized[key] = taskLine(fields[key].value, REQUEST_PROJECT_TARGET_DISPLAY_LIMITS[key]);
  }
  return normalized;
}

// Keep the submitted choice detached and immutable across asynchronous reads.
// Use normalizeRequestProjectTarget for a separate, mutable editor value.
export function snapshotRequestProjectTarget(target) {
  const snapshot = normalizeRequestProjectTarget(target);
  return snapshot ? Object.freeze(snapshot) : null;
}

export function requestProjectTargetsMatch(left, right) {
  try {
    return JSON.stringify(normalizeRequestProjectTarget(left)) === JSON.stringify(normalizeRequestProjectTarget(right));
  } catch {
    // A malformed current or submitted choice must never clear the composer.
    return false;
  }
}

// Applying/removing only returns draft state. Cancel discards the editor value
// without calling this helper; neither operation submits or grants execution.
export function applyRequestProjectTarget(thread, target) {
  const normalized = normalizeRequestProjectTarget(target);
  const next = { ...thread };
  if (normalized) next.requestProjectTarget = normalized;
  else delete next.requestProjectTarget;
  return next;
}

export function snapshotChatDraft(thread, text, revision = 0) {
  return { text, revision, inputSources: copy(thread?.inputSources || []), briefingInputs: copy(thread?.briefingInputs || []),
    requestProjectTarget: snapshotRequestProjectTarget(thread?.requestProjectTarget) };
}
/** Drafts as the Desk record keeps them: words typed while a send is still being prepared follow the draft it carries, as when that send is refused. */
export function draftsForRecord(codex) {
  const drafts = { ...codex?.threadDrafts };
  for (const [threadId, { typed }] of Object.entries(codex?.sendingDrafts || {})) if (typed) drafts[threadId] = drafts[threadId] ? `${drafts[threadId]}\n${typed}` : typed;
  return drafts;
}
/** Rooms whose draft is still the very one a send in flight carried, with that send's id: words or attachments touched since are the person's own. */
export function draftsInFlight(codex) {
  return Object.fromEntries(Object.entries(codex?.draftsBeingSent || {}).filter(([threadId, { requestId, draft }]) => {
    const status = codex.chatProtocol?.requests?.[requestId]?.status, thread = codex.threads.find(row => row.id === threadId);
    return status && !['unconfirmed', 'failed'].includes(status) && thread
      && (codex.sendingDrafts?.[threadId] ? codex.threadDrafts?.[threadId] === draft.text
        : chatDraftMatches(thread, codex.threadDrafts?.[threadId] || '', codex.threadDraftRevisions?.[threadId] || 0, draft));
  }).map(([threadId, { requestId }]) => [threadId, requestId]));
}
/**
 * apart: the words are already drawn as sent. What is attached since is the next message's; what they carry has to be there as it was.
 */
export function chatDraftMatches(thread, text, revision, submitted, apart = false) {
  const inputs = thread?.inputSources || [], briefings = thread?.briefingInputs || [];
  const stands = apart ? submitted.inputSources.every(sent => inputs.some(now => JSON.stringify(now) === JSON.stringify(sent)))
    && submitted.briefingInputs.every(sent => briefings.some(now => JSON.stringify(now) === JSON.stringify(sent)))
    : JSON.stringify(inputs) === JSON.stringify(submitted.inputSources) && JSON.stringify(briefings) === JSON.stringify(submitted.briefingInputs);
  return text === submitted.text && revision === submitted.revision && stands
    && requestProjectTargetsMatch(thread?.requestProjectTarget, submitted.requestProjectTarget);
}
/**
 * The same file attached once more while a send that carries it waits for its answer: one chip stands for both, and the send notes the second one (its own ID, its own pick).
 * Once the send took its own, that one is left for the next message. A page is not noted: attaching it again already replaces its chip.
 */
export function attachedAgain(submitted, sources) {
  const carried = new Set(submitted.inputSources.map(inputSourceKey));
  const again = new Map((submitted.again || []).map(source => [inputSourceKey(source), source]));
  for (const source of sources) if (source?.id && source.kind !== 'browser' && carried.has(inputSourceKey(source))) again.set(inputSourceKey(source), copy(source));
  submitted.again = [...again.values()];
}
/** Its chip was taken out again: the next message does not carry it either. */
export function takenOutAgain(submitted, source) {
  submitted.again = (submitted.again || []).filter(item => inputSourceKey(item) !== inputSourceKey(source));
}
/** The room once its draft went: without what that send carried, except what kept(inputs) keeps. What was attached or chosen since stays. */
export function withoutSentInputs(thread, submitted, kept) {
  const inputs = new Set(submitted.inputSources.map(input => input.id)), briefings = new Set(submitted.briefingInputs.map(input => input.snapshotId));
  const left = (thread.inputSources || []).filter(input => !inputs.has(input.id) || kept([input]).length > 0), here = new Set(left.map(inputSourceKey));
  const next = { ...thread, inputSources: [...left, ...(submitted.again || []).filter(source => !here.has(inputSourceKey(source)))],
    briefingInputs: (thread.briefingInputs || []).filter(input => !briefings.has(input.snapshotId)) };
  if (requestProjectTargetsMatch(thread.requestProjectTarget, submitted.requestProjectTarget)) delete next.requestProjectTarget;
  return next;
}
/** Round i (L67): the Board a chat card sits on, or null. Only a chat on the Desk (canvas dock) counts; the right panel and a card on no Board send none. */
export function placeBoardIdForChat({ on = false, dockMode = null, view = null, projections = null } = {}) {
  if (on !== true || dockMode !== 'canvas' || !view || view.isConnected === false) return null;
  const projectionId = view.dataset?.projectionId;
  const boardId = projectionId && projections ? projections[projectionId]?.boardId : null;
  return typeof boardId === 'string' && boardId ? boardId : null;
}

export function buildChatRequest(thread, message, requestId, runtime = {}) {
  // The caller passes submittedDraft.requestProjectTarget, never a live Board
  // or the current thread draft after an await. Absence keeps the old wire shape.
  if (runtime.effort === 'persistent' && (runtime.engineId !== 'codex' || runtime.model !== ASTRA
      || persistentPicks.get(thread?.persistentPick)?.phase !== 'selected')) {
    throw Object.assign(new Error(PERSISTENT_RESELECT), { accepted: false, code: 'PERSISTENT_RESELECT' });
  }
  const projectTarget = snapshotRequestProjectTarget(runtime.projectTarget);
  const body = { message, requestId, clientThreadId: clientThreadBinding(thread), profileEnabled: thread.profileEnabled === true };
  if (thread.conversationId) body.conversationId = thread.conversationId;
  const cwd = runtime.cwd !== undefined ? runtime.cwd : thread.cwd;
  if (cwd !== undefined) body.cwd = cwd;
  if (projectTarget) body.projectTarget = {
    boardId: projectTarget.boardId, projectId: projectTarget.projectId, rootId: projectTarget.rootId,
  };
  for (const field of ['model', 'effort']) if (runtime[field]) body[field] = runtime[field];
  if (typeof runtime.placeBoardId === 'string' && runtime.placeBoardId) body.placeBoardId = runtime.placeBoardId; // Round i (L67, flag EGDESK_PLACE_CONTEXT): where this chat card sits
  // The bridge binds a conversation to this engine and refuses a different one later.
  if (isEngineId(runtime.engineId)) body.engineId = runtime.engineId;
  if (typeof runtime.engineProfileId === 'string' && runtime.engineProfileId) body.engineProfileId = runtime.engineProfileId;
  // CHAT-09: '기록 없이 시작' applies to the first send of a new conversation only.
  if (runtime.stateless === true && !thread.conversationId) body.stateless = true;
  if (Array.isArray(runtime.contextSnapshotIds)) body.contextSnapshotIds = [...new Set(runtime.contextSnapshotIds)];
  if (runtime.engineId === 'claude' && runtime.expectedContextScope) body.expectedContextScope = runtime.expectedContextScope;
  if (runtime.contextCapabilities && runtime.engineId !== 'antigravity') body.contextCapabilities = runtime.engineId === 'claude'
    ? { read: true, reader: runtime.contextCapabilities.reader === true, publishBriefing: runtime.contextCapabilities.publishBriefing === true } : { read: true, reader: true, publishBriefing: true };
  // CTX-03: which suggestion list this turn answered, and the refs taken from it.
  if (runtime.engineId !== 'antigravity' && typeof runtime.contextResolution?.resolutionId === 'string' && Array.isArray(runtime.contextResolution.chosen)) {
    body.contextResolution = { resolutionId: runtime.contextResolution.resolutionId, chosen: [...runtime.contextResolution.chosen] };
  }
  if (thread.profileEnabled === true) {
    body.profileEnabled = true;
    // A stored Agent Profile is composed by the bridge from its saved revision;
    // the legacy systemPrompt envelope is only for bridges without profiles.
    if (isProfileId(runtime.profileId)) {
      body.profileId = runtime.profileId;
      // An explicit direct *reply destination*, not an assertion of exclusive visibility.
      // HUD/canvas location is deliberately absent; moving the view does not change the addressee.
      if (thread.type === 'dm' && runtime.channelContext === true) body.replyDestination = 'direct';
      if (Number.isSafeInteger(runtime.profileRevision) && runtime.profileRevision > 0) body.profileRevision = runtime.profileRevision;
    } else for (const field of ['agentProfile', 'systemPrompt', 'toolMode']) if (runtime[field]) body[field] = runtime[field];
  }
  // The runtime object is local to this dispatch. Carry the request identity
  // to the last pre-POST check without changing the wire or the room marker.
  const directSlot = !body.profileEnabled && !!codexSlotId(body.engineProfileId);
  if (thread.type === 'dm' && !body.conversationId && body.engineId === 'codex' && (directSlot || body.profileId && body.effort !== 'persistent')) {
    ordinaryAgentDrafts.set(runtime, { requestId, client: body.clientThreadId, room: thread.id, directSlot,
      id: body.profileId, revision: body.profileRevision, slot: body.engineProfileId });
  }
  return body;
}
function nativeContextToolsAvailable(codex) {
  if (!codex || typeof codex !== 'object') return true;
  if (codex.nativeSchemaMatch === false || codex.schemaMatch === false || codex.native?.schemaMatch === false) return false;
  const contextCaps = Array.isArray(codex.contextCapabilities)
    ? codex.contextCapabilities
    : Array.isArray(codex.capabilities?.context) ? codex.capabilities.context : null;
  if (contextCaps && !contextCaps.includes('native-dynamic-tools')) return false;
  const codexEngine = Array.isArray(codex.engines) ? codex.engines.find(row => row?.id === DEFAULT_CHAT_ENGINE_ID) : null;
  // null: this Codex is not known now (its version could not be read), whatever was known of the one before.
  if (codexEngine?.versionSupported === false || codexEngine?.versionSupported === null) return false;
  return true;
}
export function contextCapabilitiesForRequest(thread, auth, sourceIds = [], codex = null) {
  if (thread?.engineId === 'antigravity') return null;
  // Plain legacy conversations must not require tools never registered on that
  // native thread. An explicit context request never silently replaces it.
  // SUB-13: when native dynamic tools are unavailable (schemaMatch === false or
  // capabilities.context omits 'native-dynamic-tools'), ordinary Codex chat must
  // omit contextCapabilities so plain conversations still run across CLI updates.
  // L1 c24: with the room-account flag the sign-in that counts is the room's own (codex given), else the default's as before
  const signedIn = codex ? roomAccountScope(thread, codex).accountKey : codexAccountKey(auth);
  return sourceIds.length || (signedIn && nativeContextToolsAvailable(codex) && (!thread.conversationId || thread.contextToolsAvailable === true))
    ? { read: true, reader: true, publishBriefing: true } : null;
}

// Known only once an answer of its own is whole (the mark of a healthy conversation comes a moment after its number), and said only where a new one would ask for the tools.
const beganWithoutCardTools = (thread, codex) => !!thread.conversationId && thread.contextToolsAvailable !== true && !thread.forkedFrom &&
  (thread.messages || []).some(message => message?.role === 'assistant' && message.status === 'complete' && message.runId && !message.boardMemberProfileId) &&
  !!contextCapabilitiesForRequest({ ...thread, conversationId: null }, codex.authStatus, [], codex);
const claudeReady = codex => engineRows(codex?.engines).some(row => row.id === 'claude' && row.status === 'ready');
/**
 * A Codex build EG-Desk does not know gets none of its tools, and its conversations go on without them: one line says what cannot be done and what
 * works instead, or null. Only the bridge's own answer about the installed build counts (an unread version says nothing). A room on an added account
 * runs that account's own Codex, of which only the version is known: the answer counts there only while that is the very same version.
 * A check that did not finish, also when asked again (`versionCheck`), is not the fault of the installed build and is not said as one.
 * Codex takes its tools only when a conversation starts: one that began while they were closed goes on without them after they open, and says so.
 */
export function codexCardToolsNotice(thread, codex) {
  if (!thread || codex?.connected !== true || chatThreadEngineId(thread, codex) !== DEFAULT_CHAT_ENGINE_ID) return null;
  const row = engineRows(codex.engines).find(item => item.id === DEFAULT_CHAT_ENGINE_ID);
  const unfinished = row?.versionCheck === 'unfinished' && row.status === 'ready' && !codexSlotId(thread.engineProfileId);
  if (unfinished) return 'Codex를 확인하지 못해 지금은 카드를 읽거나 만들 수 없습니다. 계속 그러면 EG-Desk를 껐다 켜 주세요.';
  if (typeof row?.versionSupported !== 'boolean') return null;
  if (codexSlotId(thread.engineProfileId) ? !row.version || codexSlotProfile(thread.engineProfileId, codex)?.version !== row.version : row.status !== 'ready') return null;
  if (row.versionSupported) return beganWithoutCardTools(thread, codex) ? '이 대화는 카드를 읽거나 만드는 도구 없이 시작되었습니다. 카드로 할 일은 새 대화에서 보내 주세요.' : null;
  return ['지금 설치된 Codex로는 카드를 읽거나 만들 수 없습니다.', claudeReady(codex) ? '카드로 할 일은 새 대화에서 Claude로 보내 주세요.'
    : row.versionStatus === 'unsupported' ? 'Codex를 업데이트한 뒤 다시 확인해 주세요.' : null].filter(Boolean).join(' ');
}

// CTX-03 '이것도 붙일까요?': the helper only suggests (policy suggest-only).
// Relevance (reasons, score) and permission (requiresConsent, excludedBy) stay
// separate; card names come from the screen's own cards, never from the helper.
export const CONTEXT_REASON_TEXT = Object.freeze({
  explicit: '직접 고른 자료', focused: '지금 보고 있는 카드', activeBoardMember: '지금 보드에 있는 카드',
  sameCluster: '보고 있는 카드 옆에 모여 있음', visibleLarge: '화면에 크게 보이는 카드', recentlyUsed: '최근 30분 안에 쓴 자료',
});
export const CONTEXT_BOARD_MATCH_TEXT = Object.freeze({ active: '지금 보드', focused: '보고 있는 카드의 보드', visibleArea: '화면에 가장 많이 보이는 보드' });
export const CONTEXT_RESOLVER_RECORD_TITLE = '이번에 Agent가 볼 자료 · 고른 이유';
// The helper keeps a resolution for 15 minutes; an unchosen one is sent only while clearly fresh.
export const CONTEXT_RESOLUTION_FRESH_MS = 14 * 60 * 1000;
const CONTEXT_REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,191}$/;
const CONTEXT_KINDS = new Set(['browser', 'file', 'board-element']);
const contextRef = value => typeof value === 'string' && CONTEXT_REF.test(value);

export function normalizeContextResolution(payload) {
  if (!payload || typeof payload !== 'object' || payload.policy !== 'suggest-only') return null;
  if (typeof payload.resolutionId !== 'string' || !/^[\da-f-]{36}$/i.test(payload.resolutionId)) return null;
  const candidates = [];
  for (const item of Array.isArray(payload.candidates) ? payload.candidates.slice(0, 12) : []) {
    if (!item || !contextRef(item.ref) || !CONTEXT_KINDS.has(item.kind) || candidates.some(entry => entry.ref === item.ref)) continue;
    const candidate = { ref: item.ref, kind: item.kind, score: Number.isFinite(item.score) ? item.score : 0,
      reasons: Array.isArray(item.reasons) ? item.reasons.filter(reason => Object.hasOwn(CONTEXT_REASON_TEXT, reason)) : [],
      // Unknown consent means consent: nothing is attached without a person's own check.
      requiresConsent: item.requiresConsent !== false };
    if (item.excludedBy !== undefined && item.excludedBy !== null) candidate.excludedBy = String(item.excludedBy);
    candidates.push(candidate);
  }
  const board = payload.board && contextRef(payload.board.boardId) && ownGet(CONTEXT_BOARD_MATCH_TEXT, payload.board.matchedBy)
    ? { boardId: payload.board.boardId, matchedBy: payload.board.matchedBy } : null;
  return { resolutionId: payload.resolutionId, policy: 'suggest-only',
    resolvedAt: Number.isSafeInteger(payload.resolvedAt) ? payload.resolvedAt : null, board, candidates };
}

export function contextReasonText(reasons = []) {
  return (Array.isArray(reasons) ? reasons : []).map(reason => ownGet(CONTEXT_REASON_TEXT, reason)).filter(Boolean).join(' · ');
}

export function contextBoardText(board, boardTitleFor = () => null) {
  const match = board && ownGet(CONTEXT_BOARD_MATCH_TEXT, board.matchedBy);
  if (!match) return null;
  const title = boardTitleFor(board.boardId);
  return title ? `${match} · ${title}` : match;
}

// The refs a person attached from the suggestion area (marked resolverRef on
// the attached source) and still sends now. Nothing chosen sends chosen: [].
export function contextResolutionForSend(entry, sources = [], { now = Date.now(), accountKey = null } = {}) {
  const resolution = entry?.resolution;
  if (!resolution?.resolutionId || (entry.accountKey ?? null) !== (accountKey ?? null)) return null;
  const candidates = new Map((resolution.candidates || []).map(candidate => [candidate.ref, candidate]));
  const chosen = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    const ref = source?.resolverRef;
    if (!ref || source.sourceRef?.viewId !== ref || chosen.includes(ref)) continue;
    const candidate = candidates.get(ref);
    if (candidate && !candidate.excludedBy) chosen.push(ref);
  }
  const age = now - entry.receivedAt;
  if (!chosen.length && !(Number.isFinite(age) && age >= 0 && age < CONTEXT_RESOLUTION_FRESH_MS)) return null;
  return { resolutionId: resolution.resolutionId, chosen: chosen.slice(0, 16) };
}

export const CONTEXT_RESOLVER_ERROR_COPY = Object.freeze({
  RESOLUTION_EXPIRED: '화면에 보이는 자료를 다시 살폈습니다. 다시 보내 주세요.',
  RESOLVER_CHOICE_FORBIDDEN: '고른 자료 중 다른 계정의 자료나 읽을 권한이 없는 자료가 있어 보내지 않았습니다. 그 자료를 빼고 다시 보내 주세요.',
  RESOLVER_CHOICE_UNKNOWN: '고른 자료가 추천 목록에 없어 보내지 않았습니다. 추천을 다시 확인해 주세요.',
  RESOLVER_CHOICE_UNCAPTURED: '고른 자료를 첨부하지 못해 보내지 않았습니다. 자료를 다시 붙여 주세요.',
  INVALID_RESOLVER_CHOICE: '고른 자료 정보를 확인하지 못해 보내지 않았습니다. 추천을 다시 불러온 뒤 보내 주세요.',
  INVALID_RESOLVER_SIGNAL: '화면 정보를 읽지 못해 자료 추천을 보여 드리지 못했습니다. 필요한 자료는 ＋ 첨부로 붙여 주세요.',
  CONTEXT_LOOPBACK_REQUIRED: '이 컴퓨터의 EG-Desk 화면에서만 자료 추천을 받을 수 있습니다.',
});

// A resend carries words alone. Name what else the request had, so it is never dropped unsaid; a stored row that does not say is not words only.
export function resendCarried(message) {
  const captured = Array.isArray(message?.inputReferences) ? message.inputReferences : null;
  const inputIds = [...(captured || []).map(reference => reference?.id), ...(Array.isArray(message?.inputSourceIds) ? message.inputSourceIds : [])];
  const projectTarget = message?.requestProjectTarget ?? null;
  return { inputIds, projectTarget, wordsOnly: !!captured && !inputIds.length && !projectTarget };
}

// ---- pictures on a message (EGDeskChatPicture.sys.mjs) ----
// They stand in the composer beside the other attachments, but go with the message itself: nothing is captured or read for them.
const isPicture = input => input?.kind === 'picture' && typeof input.picture?.pictureId === 'string';
export const withoutPictures = inputs => (Array.isArray(inputs) ? inputs : []).filter(input => input?.kind !== 'picture');
export const picturesOf = inputs => (Array.isArray(inputs) ? inputs : []).filter(isPicture).map(input => copy(input.picture));
export const pictureInput = (picture, { id = `input-${picture.pictureId}`, viewId = null, note = '' } = {}) => ({ id, kind: 'picture', label: picture.name,
  sourceRef: { ...(viewId ? { viewId } : {}), fileId: picture.pictureId }, picture: copy(picture), ...(note ? { note } : {}) });
const pictureIds = pictures => (Array.isArray(pictures) ? pictures : []).map(picture => picture?.pictureId).sort().join(' ');
/** Whether the composer holds nothing but the pictures this message had (or nothing at all, when it had none). */
export const composerHoldsPicturesOf = (message, thread) => !withoutPictures(thread?.inputSources).length && !thread?.briefingInputs?.length
  && (!thread?.inputSources?.length || pictureIds(picturesOf(thread.inputSources)) === pictureIds(message?.pictures));
// EGDESK_MULTIMODAL_DOCS (default off): the bridge then says so here, and Antigravity takes pictures too.
export const multimodalDocsOn = capabilities => Array.isArray(capabilities) && capabilities.includes('multimodal-docs');
const PICTURE_ENGINES_MULTIMODAL_TEXT = '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex, Claude, Antigravity 대화에서 보낼 수 있습니다.';
const ANTIGRAVITY_WITHOUT_PICTURES_TEXT = '지금 연결된 Antigravity는 그림을 받지 못해 보내지 않았습니다. Antigravity를 업데이트하거나 그림을 빼고 다시 보내 주세요.';
/** Why this conversation cannot take a picture, or null. Before the first connection it is not known yet: starting EG-Desk again would not help, waiting does. */
export function pictureSendBlock(engineId, capabilities, connected = true) {
  const multimodal = multimodalDocsOn(capabilities);
  if (!['codex', 'claude', ...(multimodal ? ['antigravity'] : [])].includes(engineId)) return multimodal ? PICTURE_ENGINES_MULTIMODAL_TEXT : '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex나 Claude 대화에서 보낼 수 있습니다.';
  if (!connected && !Array.isArray(capabilities)) return '아직 연결되지 않았습니다. 잠시 뒤 다시 붙여 주세요.';
  return Array.isArray(capabilities) && capabilities.includes('pictures') ? null : '지금은 그림을 보낼 수 없습니다. EG-Desk를 다시 켠 뒤 보내 주세요.';
}

// A thing attached again gets a new id, so it is also known by what it is and where it lives.
function inputNames(input) {
  const source = input?.localSource || input, ref = source?.sourceRef;
  return [input?.id, ref && ['viewId', 'path', 'uri', 'fileId', 'draftId'].some(key => ref[key]) ? inputSourceKey(source) : null].filter(Boolean);
}

const composerInputs = thread => [...(thread?.inputSources || []), ...(thread?.briefingInputs || [])];

// Whether the request had something the composer does not hold.
export function resendLacksInput(message, thread) {
  const held = new Set(composerInputs(thread).flatMap(inputNames));
  const had = [...(Array.isArray(message?.inputReferences) ? message.inputReferences : []), ...(Array.isArray(message?.inputSourceIds) ? message.inputSourceIds : []).map(id => ({ id }))];
  return had.some(input => !inputNames(input).some(name => held.has(name)));
}

// Whether the composer holds exactly what this request had, no more and no less. A row that does not say what it had never does.
export function composerHoldsRequest(message, thread) {
  return Array.isArray(message?.inputReferences) && withoutPictures(composerInputs(thread)).length === resendCarried(message).inputIds.length
    && pictureIds(picturesOf(thread?.inputSources)) === pictureIds(message.pictures) && !resendLacksInput(message, thread) && requestProjectTargetsMatch(message.requestProjectTarget ?? null, thread?.requestProjectTarget ?? null);
}

export function contextResolverErrorText(code) {
  return ownGet(CONTEXT_RESOLVER_ERROR_COPY, code) || null;
}

export const CLAUDE_CONTEXT_SEND_ERROR_COPY = Object.freeze({
  CLAUDE_CONTEXT_UNSUPPORTED: '현재 Claude 연결에서는 선택한 자료를 사용할 수 없어 보내지 않았습니다. 자료를 제외한 뒤 다시 보내 주세요.',
  CONTEXT_SCOPE_CHANGED: 'Claude 연결이 바뀌어 자료를 보내지 않았습니다. 현재 연결 계정을 확인한 뒤 다시 보내 주세요. 초안과 선택 자료는 유지됩니다.',
  CLAUDE_CONTEXT_READER_UNSUPPORTED: '현재 Claude 연결에서는 이 자료의 자동 부분 읽기를 지원하지 않아 보내지 않았습니다. 더 작은 완전한 자료를 선택하거나 Codex 대화에서 다시 시도해 주세요. 초안과 선택 자료는 유지됩니다.',
  CONTEXT_CAPTURE_INCOMPLETE: '선택한 자료가 일부만 캡처되어 보내지 않았습니다. 초안과 선택 자료는 유지됩니다.',
  UNSUPPORTED_SOURCE_FORMAT: '현재 연결에서 읽을 수 없는 자료 형식이라 보내지 않았습니다. 초안과 선택 자료는 유지됩니다.',
  CONTEXT_THREAD_MISMATCH: '선택한 고정 캡처가 이 대화에 속하지 않아 보내지 않았습니다. 원래 대화에서 확인해 주세요. 초안과 선택 자료는 유지됩니다.',
  CONTEXT_TOOLS_UNAVAILABLE: '이 대화에서는 지금의 자료 읽기 도구를 쓸 수 없어 보내지 않았습니다. 새 대화에서 자료를 붙여 보내 주세요. 초안과 선택 자료는 유지됩니다.',
});

export function claudeContextSendErrorText(code, engineId = 'claude') {
  const text = ownGet(CLAUDE_CONTEXT_SEND_ERROR_COPY, code);
  if (typeof text === 'string') return text;
  const readError = engineId === 'claude' ? claudeContextReadErrorText(code) : null;
  return readError ? `${readError} 전송하지 않았으며 초안과 선택 자료는 유지됩니다.` : null;
}

// Used by the activity record after a run has started as well as pre-dispatch
// refusals. Reading, main delivery and send acceptance are distinct outcomes.
export function claudeContextReadErrorText(code) {
  const text = ({
    ENGINE_CAPACITY_UNKNOWN: '모델의 자료 읽기 용량을 확인하지 못했습니다. 연결 상태를 확인해 주세요.',
    CONTEXT_CAPACITY_REQUIRED: '현재 대화에 자료를 전달할 여유가 부족합니다. 첨부 범위를 줄이거나 새 대화에서 다시 시도해 주세요.',
    ENGINE_CONTEXT_CONFIGURATION_ERROR: '자료 읽기 설정을 확인하지 못했습니다. 연결 상태를 확인해 주세요.',
    PACKET_ADMISSION_REQUIRED: '읽은 자료를 현재 대화에 전달할 수 있는 범위를 초과했습니다. 첨부 범위를 줄이거나 새 대화에서 다시 시도해 주세요.',
    READER_UNAVAILABLE: '자료 읽기 준비 상태를 확인하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.',
    READER_ISOLATION_UNAVAILABLE: '독립된 자료 읽기 환경을 확인하지 못했습니다. 연결 설정을 확인해 주세요.',
    READER_FAILED: '자료 읽기 처리에 실패했습니다. 상태를 확인한 뒤 다시 시도해 주세요.',
    READER_RECEIPT_INVALID: '자료 읽기 결과의 근거를 확인하지 못했습니다. 입력 기록과 연결 상태를 확인해 주세요.',
    ABORTED: '요청한 자료 읽기가 중단되었습니다.',
    READ_CANCELLED: '요청한 자료 읽기가 중단되었습니다.',
  })[code];
  if (typeof text === 'string') return text;
  if (['READER_CONFIGURATION_REQUIRED','READER_CONFIGURATION_MISMATCH'].includes(code))
    return '자료 읽기의 모델·설정을 확인하지 못했습니다. 연결 설정을 확인해 주세요.';
  if (['READER_BUSY','READER_SESSION_LIMIT','READER_STOP_PENDING'].includes(code))
    return '이전 자료 읽기의 종료를 확인한 뒤 다시 시도해 주세요. 자동으로 다시 시도하지 않습니다.';
  if (['READER_OFFLINE','READER_TIMEOUT'].includes(code))
    return '자료 읽기의 완료를 확인하지 못했습니다. 연결과 입력 기록을 확인해 주세요.';
  if (['READER_INPUT_INVALID','READER_SESSION_MISMATCH','READER_SCOPE_VIOLATION','READER_PROTOCOL_ERROR',
    'READER_INVALID_PACKET','READER_INVALID_CITATION','READER_EVENT_LIMIT','READER_OUTPUT_LIMIT'].includes(code))
    return '자료 읽기 범위나 결과를 검증하지 못했습니다. 입력 기록과 연결 설정을 확인해 주세요.';
  return null;
}

// CTX-04 '왜 이것이 붙었나': names from the screen (or the capture label), and
// reasons in words only. No captured text, and no score: a person cannot tell by it.
export function contextResolverRecordView(resolver, { labelFor = () => null, captures = [], boardTitleFor = () => null } = {}) {
  if (!resolver || typeof resolver !== 'object' || !Array.isArray(resolver.candidates)) return null;
  const captureList = Array.isArray(captures) ? captures.filter(Boolean) : [];
  const rows = [];
  const covered = new Set();
  // What the card is called on the Desk now, or else in the record, unless that says no more than "카드".
  const named = (ref, kind, capture, otherwise) => (ref && labelFor(ref, kind)) || (typeof capture?.label === 'string' && capture.label !== '카드' && capture.label) || otherwise;
  let suggested = 0;
  let chosen = 0;
  for (const candidate of resolver.candidates) {
    if (!candidate || !contextRef(candidate.ref)) continue;
    const explicit = Array.isArray(candidate.reasons) && candidate.reasons.includes('explicit');
    if (candidate.chosen === true) chosen++;
    if (!candidate.excludedBy && (!explicit || candidate.chosen === true)) suggested++;
    if (candidate.chosen !== true && !explicit) continue;
    const capture = captureList.find(item => (candidate.sourceId && item.sourceId === candidate.sourceId) || item.sourceRef?.viewId === candidate.ref);
    if (capture?.sourceId) covered.add(capture.sourceId);
    rows.push({ ref: candidate.ref, chosen: candidate.chosen === true,
      label: named(candidate.ref, candidate.kind, capture, '지금은 없는 카드'),
      reasonText: contextReasonText(candidate.reasons) });
  }
  for (const capture of captureList) {
    if (!capture.sourceId || covered.has(capture.sourceId)) continue;
    const ref = contextRef(capture.sourceRef?.viewId) ? capture.sourceRef.viewId : null;
    rows.push({ ref, chosen: false, label: named(ref, capture.kind, capture, ref ? '지금은 없는 카드' : '자료'), reasonText: CONTEXT_REASON_TEXT.explicit });
  }
  return { title: CONTEXT_RESOLVER_RECORD_TITLE, boardText: contextBoardText(resolver.board, boardTitleFor), rows,
    summary: suggested ? `추천 ${suggested}개 중 ${chosen}개를 골라 붙였습니다` : '추천 없이 직접 고른 자료만 붙였습니다' };
}
// Display provenance only; native ownership and account proof stay on the server.
function runEngineMatches(value, engineId) {
  return [value?.engineId, value?.engine?.id].every(id => id === undefined || id === engineId);
}
function ensureRun(state, identity) {
  const request = ownGet(state.requests, identity.requestId);
  const conversationId = identity.conversationId || request?.conversationId;
  const runId = identity.runId || request?.runId;
  if (!conversationId || !runId) return null;
  const key = runKey(conversationId, runId);
  const engineId = identity.engineId ?? identity.engine?.id;
  const engineProfileId = identity.engine?.engineProfileId ?? identity.engineProfileId;
  const existingRun = ownGet(state.runs, key);
  if (engineId !== undefined && (!isEngineId(engineId) || !runEngineMatches(identity, engineId)
    || !runEngineMatches(existingRun, engineId))) return null;
  if (engineProfileId !== undefined && (typeof engineProfileId !== 'string' || !engineProfileId.trim()
      || existingRun?.engineProfileId && existingRun.engineProfileId !== engineProfileId)) return null;
  const run = existingRun ?? ownSet(state.runs, key, {
    conversationId, runId, answerId: key, status: 'running', stopRequested: false,
    messages: [], activities: [], artifacts: [], pendingApprovals: [], pendingUserInputs: [], subAgents: [], error: null, summary: '',
  });
  if (engineId !== undefined) run.engineId = engineId;
  if (engineProfileId !== undefined) run.engineProfileId = engineProfileId;
  for (const field of ['requestId', 'clientThreadId', 'localThreadId', 'localMessageId', 'answerId', 'authorName', 'authorAvatar']) {
    if (identity[field] || request?.[field]) run[field] = identity[field] || request[field];
  }
  const post = ordinaryAgentPosts.get(request);
  if (post) {
    const pin = identity.event === 'run.started' ? identity.details?.profileBinding : identity.profileBinding;
    if (pin) post.hash ??= pin.hash;
    // Do not infer the executor from a carried-forward run slot. A direct
    // room needs an explicit matching receipt or the checked snapshot below.
    if (post.directSlot && !post.awaitSnapshot && engineProfileId === post.slot
        && (identity.accepted === true || identity.event === 'run.started')) post.confirmed = { run, slot: post.slot };
  }
  if (request && !run.submissionOwnerCaptured) {
    run.accountKey = request.accountKey;
    run.submissionOwnerCaptured = true;
  }
  if (request) Object.assign(request, { conversationId, runId, answerId: run.answerId, status: 'accepted' });
  return run;
}
// AGENT-04: the ceiling a run was started under (send response, run.started,
// /v1/state runs[]). Only a well-formed ceiling is kept; it is never cleared by
// a later record that omits it.
function recordRunToolCeiling(run, value) {
  const ceiling = run ? publicToolCeiling(value) : null;
  if (ceiling) run.toolCeiling = ceiling;
}
// CU-01: the computer control policy an ordinary Codex run started under
// (run.started details.computerControl); never cleared by a later record.
function recordRunComputerControl(run, value) {
  if (run && COMPUTER_CONTROL_POLICIES.includes(value?.policy)) run.computerControl = { policy: value.policy };
}
// Per-run evidence only: a request override is not a provider-observed value,
// and the thread default does not prove which settings a specific turn used.
function recordRunSettings(run, { configuration, profileBinding } = {}) {
  if (!run) return;
  const value = (field) => {
    const text = configuration?.[field];
    return configuration?.[field + 'Source'] === 'native-turn' && typeof text === 'string' && text.trim()
      ? text.trim().slice(0, 120) : null;
  };
  for (const field of ['model', 'effort']) {
    const observed = value(field);
    if (observed) (run.observedTurnSettings ||= {})[field] ??= observed;
  }
  if (isProfileId(profileBinding?.profileId) && Number.isSafeInteger(profileBinding.revision) && profileBinding.revision > 0
      && typeof profileBinding.hash === 'string' && profileBinding.hash) {
    run.pinnedProfile ??= { id: profileBinding.profileId, revision: profileBinding.revision };
  }
}
export function chatRunningSettingsView(run) {
  if (!isRunBusy(run)) return null;
  const unknown = '확인할 수 없음';
  const profile = run.pinnedProfile;
  const ceiling = run.toolCeiling ? toolCeilingSummary(run.toolCeiling) : null;
  const policy = run.computerControl?.policy;
  return [
    ['엔진', run.engineId === 'codex' ? 'Codex' : run.engineId === 'claude' ? 'Claude' : run.engineId === 'antigravity' ? ANTIGRAVITY_UI_TEXT.label : unknown],
    ['모델', run.observedTurnSettings?.model || unknown],
    run.observedTurnSettings?.effort === 'persistent' ? ['지속모드', '적용'] : ['추론 강도', EFFORT_LABELS.find(([id]) => id === run.observedTurnSettings?.effort)?.[1] || run.observedTurnSettings?.effort || unknown],
    ['Agent 버전', profile ? `${profile.id} · 버전 ${profile.revision}` : unknown],
    ['도구 제한', ceiling || unknown],
    ...(run.engineId === 'codex' ? [['컴퓨터 조작 정책', policy === 'off' ? '끔' : policy === 'inherit' ? 'Codex 설정 따름' : unknown]] : []),
  ];
}
// SSE computer.used: the bridge's count and time; server names come from snapshots only.
function computerUseWithEvent(current, details) {
  const before = publicComputerUse(current) || { calls: 0, lastAt: null, servers: [], active: false };
  const next = publicComputerUse(details) || before;
  return { calls: Math.max(before.calls, next.calls), lastAt: next.lastAt ?? before.lastAt, servers: before.servers, active: next.active };
}
function endComputerUse(run) {
  if (run.computerUse?.active) run.computerUse = { ...run.computerUse, active: false };
}
// A stored run keeps computerUse; its policy is read from its run.started event.
function localComputerFields(run, event) {
  const fields = {};
  if (run && 'computerUse' in run) fields.computerUse = publicComputerUse(run.computerUse);
  const policy = event.event === 'run.started' ? event.details?.computerControl?.policy : run?.computerControl?.policy;
  if (COMPUTER_CONTROL_POLICIES.includes(policy)) fields.computerControl = { policy };
  return fields;
}
function localRateLimitFields(run, event, thread) {
  if (!run || !Object.hasOwn(run, 'rateLimit')) return {};
  const rateLimit = publicRunRateLimit(run.rateLimit, run, event, thread);
  const error = quotaErrorForRateLimit(rateLimit, run.error);
  return { rateLimit, ...(error || run.error?.kind === 'quota' ? { error } : {}) };
}
export function acceptChatRequest(state, response, requestId) {
  if (!response?.accepted) return null;
  // Returning null here would forward the foreign CID into the send error
  // path. Keep the original pair intact for a matching event or refresh.
  const cid = submittedConversations.get(ownGet(state.requests, requestId));
  if (cid && response.conversationId && response.conversationId !== cid && continuationSlots.get(state.requests)?.has(cid)) {
    throw Object.assign(new Error('요청한 대화와 다른 연결 응답입니다. 기존 기록은 유지됩니다.'), { dispatchStatus: 'unknown' });
  }
  if (!matchesPersistentReceipt(state, requestId, response)) return null;
  const run = ensureRun(state, { ...response, requestId: response.requestId || requestId });
  const pending = persistentPost(ownGet(state.requests, requestId));
  if (pending && response.accepted === true && run) pending.receiptRun ??= run;
  recordRunToolCeiling(run, response.toolCeiling);
  recordRunSettings(run, { profileBinding: response.profileBinding });
  return run;
}
function upsert(items, item, key = 'id') {
  const index = items.findIndex(old => old[key] === item[key]);
  if (index < 0) items.push(item);
  else items[index] = { ...items[index], ...item };
}
export function usableArtifact(artifact) {
  return artifact?.type === 'file' && artifact.status === 'available' && artifact.id
    && typeof artifact.target?.path === 'string' && artifact.target.path.startsWith('/')
    && artifact.relation === 'referenced' && artifact.verifiedAt != null;
}
const isLiveReadCapture = item => item?.origin === 'live-read' && typeof item.receiptId === 'string' && item.receiptId.length > 0;
const isLiveReadPacket = item => item?.origin === 'live-read';
function isValidServerDeliveryPacket(item) {
  return Boolean(item && item.origin !== 'live-read'
    && typeof item.sourceId === 'string' && item.sourceId
    && typeof item.packetId === 'string' && item.packetId
    && typeof item.receiptId === 'string' && item.receiptId
    && typeof item.hash === 'string' && item.hash
    && ['direct', 'reader'].includes(item.mode)
    && item.coverage && typeof item.coverage === 'object'
    && item.deliveryStatus === 'sent-to-app-server');
}
function pruneOrphanLiveReadPackets(run) {
  if (!Array.isArray(run?.contextPackets) || !run.contextPackets.some(isLiveReadPacket)) return;
  const liveCaptureIds = new Set((run.contextCaptures || []).filter(isLiveReadCapture).map(item => item.receiptId));
  const serverSourceIds = new Set(run.contextPackets.filter(isValidServerDeliveryPacket).map(item => item.sourceId));
  run.contextPackets = run.contextPackets.filter(item => !isLiveReadPacket(item)
    || (typeof item.receiptId === 'string' && liveCaptureIds.has(item.receiptId) && !serverSourceIds.has(item.sourceId)));
}

export function reduceChatEvent(state, event, engineIds = [DEFAULT_CHAT_ENGINE_ID], options = null) {
  // An engine the bridge has not listed is ignored, never shown as Codex.
  const engineId = chatEventEngineId(event);
  if (event?.type !== 'chat.event' || event.v !== 2 || !engineIds.includes(engineId)) return null;
  if (!event.streamId || !Number.isSafeInteger(event.seq)) return null;
  if (!matchesPersistentReceipt(state, event.requestId, event)) return null;
  const previous = ownGet(state.runs, runKey(event.conversationId, event.runId));
  if (!runEngineMatches(event, engineId) || !runEngineMatches(previous, engineId)) return null;
  const details = event.details || {};
  const rateLimit = event.event === 'run.rateLimit' ? publicRunRateLimit(details.rateLimit, event, previous) : null;
  if (event.event === 'run.rateLimit' && (!rateLimit || engineId !== 'claude'
    || previous?.streamId === event.streamId && previous.seq >= event.seq)) return null;
  if (event.event === 'run.engineWait' && previous?.streamId === event.streamId && previous.seq >= event.seq) return null;
  const existingStream = ownGet(state.streams, event.streamId);
  if (event.seq <= (ownGet(existingStream?.checkpoints, event.conversationId) ?? -1) || ownGet(existingStream?.seen, event.seq)) return null;
  const run = ensureRun(state, { ...event, engineId });
  if (!run) return null;
  const stream = existingStream ?? ensureStream(state, event.streamId);
  ownSet(stream.seen, event.seq, true);
  stream.seq = Math.max(stream.seq, event.seq);
  if (run.streamId && ownGet(state.streams, run.streamId)?.generation > stream.generation) return null;
  run.seq = run.streamId === event.streamId ? Math.max(run.seq ?? -1, event.seq) : event.seq;
  run.streamId = event.streamId;
  if (event.event === 'run.started') {
    const pending = persistentPost(ownGet(state.requests, event.requestId));
    if (pending) pending.receiptRun ??= run;
    recordRunToolCeiling(run, details.toolCeiling);
    recordRunComputerControl(run, details.computerControl);
    recordRunSettings(run, { profileBinding: details.profileBinding });
  }
  if (event.event === 'run.engineWait') { if (details.wait) run.engineWait = copy(details.wait); else delete run.engineWait; }
  if (event.event === 'run.configuration') recordRunSettings(run, { configuration: details.configuration });
  if (event.event.startsWith('message.')) {
    const id = details.messageId || event.itemId;
    if (!id) return run;
    let message = run.messages.find(item => item.id === id);
    // An older helper may still send a work note across message.*. Do not normalize it
    // into speech, including its later untyped deltas in the same native item.
    const knownNote = run.activities.find(a => a.kind === 'workNote' && a.id === 'work-note:' + id);
    if (details.phase === 'commentary' || knownNote) {
      if (message) run.messages = run.messages.filter(row => row !== message);
      const note = chatWorkNoteActivity({ id, text: details.text, status: event.event === 'message.completed' ? 'complete' : 'streaming' });
      if (note && (!knownNote || event.event === 'message.completed')) upsert(run.activities, note);
      return run;
    }
    // The person's reply to an early question arrives as a completed user message of the same run; everything else is the Agent's.
    const userRow = details.role === 'user' && event.event === 'message.completed';
    if (!message) { message = { id, role: userRow ? 'user' : 'assistant', content: '', status: 'streaming', createdAt: event.ts }; run.messages.push(message); }
    if (userRow) {
      if (typeof details.clientId === 'string' && details.clientId) message.clientId = details.clientId;
      if (typeof details.localMessageId === 'string' && details.localMessageId) message.localMessageId = details.localMessageId;
    }
    // CHAT-03: the store's name for this bubble rides on the event, so a live answer can be moved without a reload.
    if (typeof event.localMessageId === 'string' && event.localMessageId && !message.localMessageId) message.localMessageId = event.localMessageId;
    if (event.event === 'message.started' && !message.content && typeof details.text === 'string') {
      message.content = details.text;
      // A message first seen already complete (a held answer, an intermediate message, a late-classified item) arrives whole in
      // this event; the delta that follows repeats the same text and must not be added to it. It is never shown as streaming.
      if (details.status === 'complete') { message.status = 'complete'; message.arrivedWhole = true; }
    }
    if (details.phase) message.phase = details.phase;
    if (details.presentation === 'notice') message.presentation = 'notice';
    // (A hydrated 'complete' status alone is no proof of completion: only this start-as-complete marker skips the repeat.)
    if (event.event === 'message.delta' && message.completionConfirmed !== true && message.arrivedWhole !== true) {
      message.content += details.delta || '';
      message.status = 'streaming';
    }
    if (event.event === 'message.completed') {
      if (typeof details.text === 'string') message.content = details.text;
      message.status = 'complete';
      message.completionConfirmed = true;
    }
    message.answerId = run.answerId;
    message.runId = run.runId;
  } else if (event.event.startsWith('activity.')) {
    const activity = details.activity || details;
    const id = activity.id || event.itemId;
    if (id) upsert(run.activities, { ...activity, id });
  } else if (event.event === BROWSER_STEP_CHAT_EVENT) {
    // a1 (L1): one step of a Browser task on this run, placed by the event's time; display only
    run.browserSteps = addBrowserStep(run.browserSteps, details, { ts: event.ts, clientThreadId: event.clientThreadId });
  } else if (event.event === 'plan.updated') {
    run.plan = copy(details.plan || details);
  } else if (event.event === 'summary.delta') {
    run.summary = typeof details.text === 'string' ? details.text : run.summary + (details.delta || '');
  } else if (event.event === 'artifact.available') {
    const artifacts = Array.isArray(details.artifacts) ? details.artifacts : [details.artifact || details];
    for (const artifact of artifacts) if (usableArtifact(artifact)) upsert(run.artifacts, copy(artifact));
  } else if (event.event === 'context.bound') {
    const keepLive = options?.preserveLiveReadReceipts !== undefined ? options.preserveLiveReadReceipts === true : state?.preserveLiveReadReceipts === true;
    const liveCaptures = keepLive ? (run.contextCaptures || []).filter(isLiveReadCapture) : [];
    run.contextCaptures = copy(details.captures || []);
    for (const item of liveCaptures) {
      if (!run.contextCaptures.some(x => x?.receiptId === item.receiptId)) run.contextCaptures.push(item);
    }
    pruneOrphanLiveReadPackets(run);
    run.contextResolver = copy(details.resolver || null);
  } else if (/^(context\.read|reader)\.(started|completed|failed)$/.test(event.event)) {
    run.contextEvents ||= [];
    run.contextEvents.push({ id: `${event.streamId}:${event.seq}`, event: event.event, ts: event.ts, details: copy(details) });
  } else if (event.event === 'briefing.published') {
    run.briefing = copy(details.briefing);
  } else if (event.event === 'output.published') {
    // CHAT-08 / D-K4: one chip per outputKey; a revision is the next version
    // of the same chip. The event carries metadata only — the body is read
    // from the bridge when the chip is pressed.
    run.outputs = upsertPublishedOutput(run.outputs, details.output);
  } else if (event.event === 'approval.required') {
    const approval = details.approval || details;
    const id = approval.id || approval.approvalId || event.itemId;
    if (id) upsert(run.pendingApprovals, { ...approval, id });
  } else if (event.event === 'approval.resolved') {
    const id = details.id || details.approvalId || event.itemId;
    run.pendingApprovals = run.pendingApprovals.filter(item => item.id !== id);
  } else if (event.event === 'userInput.required') {
    // A malformed or late question is dropped; it never becomes answerable.
    const input = publicUserInput(details.userInput || details);
    if (input && isRunBusy(run)) upsert(run.pendingUserInputs ||= [], input, 'userInputId');
  } else if (event.event === 'reply.opened' || event.event === 'reply.closed') {
    const messageId = typeof details.messageId === 'string' && details.messageId ? details.messageId : null;
    run.replyOpen = event.event === 'reply.opened' && messageId && isRunBusy(run) ? { messageId } : null;
    if (!run.replyOpen) run.replyPending = false;
  } else if (event.event === 'userInput.resolved') {
    run.pendingUserInputs = (run.pendingUserInputs || []).filter(item => item.userInputId !== details.userInputId);
  } else if (event.event === 'subagent.updated') {
    const row = publicSubAgent(details.subAgent);
    const rows = run.subAgents ||= [];
    const index = row ? rows.findIndex(item => item.threadId === row.threadId) : -1;
    if (index >= 0) rows[index] = { ...rows[index], ...row };
    else if (row && rows.length < MAX_SUB_AGENTS) rows.push(row);
  } else if (event.event === 'computer.used') {
    run.computerUse = computerUseWithEvent(run.computerUse, details);
  } else if (event.event === 'heldAsk.changed') {
    run.heldAsk = copy(details.heldAsk) || null;
  } else if (event.event === 'run.rateLimit') {
    run.rateLimit = rateLimit;
    const error = quotaErrorForRateLimit(rateLimit, details.error);
    if (error || details.error === null) run.error = error;
  } else if (event.event === 'run.stop_requested') {
    run.stopRequested = true;
    if (isRunBusy(run)) run.status = 'stopping';
  } else if (event.event === 'run.completed') {
    run.status = details.status || 'completed';
    run.error = quotaErrorForRateLimit(publicRunRateLimit(run.rateLimit, run), details.error) || details.error || null;
    endComputerUse(run);
    run.pendingApprovals = [];
    run.pendingUserInputs = [];
    run.replyOpen = null;
    for (const message of run.messages) {
      if (message.status === 'streaming') message.status = run.status === 'completed' ? 'complete' : 'partial';
    }
  } else if (event.event === 'run.unavailable') {
    run.error = details.error || { code: 'RUNTIME_LOST', message: '실행 연결이 끊어졌습니다.' };
    if (run.error.code === 'RUNTIME_LOST') {
      state.connection = 'offline';
      run.status = 'failed';
      endComputerUse(run);
      run.pendingApprovals = [];
      run.pendingUserInputs = [];
      for (const message of run.messages) if (message.status === 'streaming') message.status = 'partial';
    } else {
      run.status = details.status || run.status;
    }
  } else if (event.event === 'run.started' && isRunBusy(run)) {
    run.status = run.stopRequested ? 'stopping' : 'running';
    state.connection = 'ready';
  }
  return run;
}

function mergeItems(existing, incoming, preferExisting) {
  const result = copy((Array.isArray(existing) ? existing : []).filter(item => item && typeof item === 'object'));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!item || typeof item !== 'object') continue;
    const id = item.id || item.messageId;
    if (!id) continue;
    const previous = result.find(value => value.id === id);
    upsert(result, preferExisting && previous ? { ...item, ...previous } : { ...item, id });
  }
  return result;
}
export function mergeChatSnapshot(state, snapshot, clientThreadId, options = null) {
  if (!snapshot?.conversationId) return [];
  if (snapshot.streamId && !Number.isSafeInteger(snapshot.seq)) return [];
  // A refused envelope must not advance the checkpoint and swallow valid SSE.
  const incomingRuns = (Array.isArray(snapshot.runs) ? snapshot.runs : []).filter(row => row && typeof row === 'object');
  let firstTurns;
  for (const incoming of incomingRuns) {
    // A first snapshot must identify exactly one native turn per direct
    // request. Validate the complete batch before ensureRun writes any IDs.
    const request = ownGet(state.requests, incoming.requestId);
    if (request && !request.runId && ordinaryAgentPosts.get(request)?.directSlot) {
      firstTurns ??= new Map();
      if (incoming.answerId !== runKey(snapshot.conversationId, incoming.runId)
          || firstTurns.has(request) && firstTurns.get(request) !== incoming.runId) return [];
      firstTurns.set(request, incoming.runId);
    }
    const previous = ownGet(state.runs, runKey(snapshot.conversationId, incoming.runId));
    if (!matchesContinuation(state, incoming.requestId, incoming, snapshot, clientThreadId)) return [];
    if (!ordinaryAgentReceipt(state, incoming.requestId, incoming, previous, snapshot, clientThreadId)) return [];
    const engineId = incoming.engineId ?? incoming.engine?.id ?? snapshot.engineId;
    if (engineId !== undefined && (!isEngineId(engineId) || !runEngineMatches(incoming, engineId)
      || !runEngineMatches(snapshot, engineId) || !runEngineMatches(previous, engineId))) return [];
    if (incoming.rateLimit != null && !publicRunRateLimit(incoming.rateLimit, incoming, snapshot, previous)) return [];
  }
  const stream = snapshot.streamId ? ensureStream(state, snapshot.streamId) : null;
  if (!stream || stream.generation === state.streamGeneration) state.connection = snapshot.connection || 'offline';
  const stale = stream && stream.seq > snapshot.seq;
  const previousHistory = ownGet(state.histories, snapshot.conversationId);
  const historyCurrent = !previousHistory || !stream || (stream.generation > (ownGet(state.streams, previousHistory.streamId)?.generation || 0))
    || (previousHistory.streamId === snapshot.streamId && snapshot.seq >= previousHistory.seq);
  if (historyCurrent) ownSet(state.histories, snapshot.conversationId, {
    streamId: snapshot.streamId, seq: snapshot.seq,
    truncated: snapshot.truncated === true, historyComplete: snapshot.historyComplete === true,
  });
  const changed = [];
  for (const incoming of incomingRuns) {
    const previous = ownGet(state.runs, runKey(snapshot.conversationId, incoming.runId));
    const rateLimit = publicRunRateLimit(incoming.rateLimit, incoming, snapshot, previous);
    const run = ensureRun(state, { ...incoming, ...(snapshot.engineId !== undefined ? { engineId: snapshot.engineId } : {}),
      conversationId: snapshot.conversationId, clientThreadId });
    if (!run) continue;
    const preserve = (stale && run.streamId === snapshot.streamId && run.seq > snapshot.seq)
      || (stream && run.streamId && ownGet(state.streams, run.streamId)?.generation > stream.generation);
    for (const key of ['messages', 'activities', 'artifacts']) {
      const values = key === 'artifacts' ? (Array.isArray(incoming[key]) ? incoming[key] : []).filter(usableArtifact)
        : key === 'messages' ? (Array.isArray(incoming[key]) ? incoming[key] : []).filter(message => message && typeof message === 'object').map(message => ({
          ...message, content: message.text ?? message.content ?? '',
          completionConfirmed: message.completionConfirmed === true || run.messages.some(previous => previous.id === (message.id || message.messageId) && previous.completionConfirmed === true),
        })) : incoming[key];
      run[key] = key === 'artifacts' && !preserve && !snapshot.truncated && !incoming.truncated
        ? copy(values) : mergeItems(run[key], values, preserve);
    }
    run.messages = run.messages.map(message => ({ ...message, content: message.content ?? message.text ?? '', status: message.status === 'completed' ? 'complete' : message.status, role: message.role || 'assistant', runId: run.runId, answerId: run.answerId }));
    recordRunToolCeiling(run, incoming.toolCeiling);
    recordRunComputerControl(run, incoming.computerControl);
    recordRunSettings(run, { configuration: incoming.parentTurnConfiguration, profileBinding: incoming.profileBinding });
    if (!preserve) {
      const post = ordinaryAgentPosts.get(ownGet(state.requests, incoming.requestId));
      if (post && historyCurrent) post.confirmed = { run, slot: incoming.engine.engineProfileId };
      const keepLive = options?.preserveLiveReadReceipts !== undefined ? options.preserveLiveReadReceipts === true : state?.preserveLiveReadReceipts === true;
      const liveCaptures = keepLive ? (run.contextCaptures || []).filter(isLiveReadCapture) : [];
      const livePackets = keepLive ? (run.contextPackets || []).filter(isLiveReadPacket) : []; // W10 live-read receipts are local; a re-received run keeps them when enabled
      const localInputs = run.pendingUserInputs || [];
      for (const key of ['status', 'stopRequested', 'error', 'summary', 'plan', 'pendingApprovals', 'pendingUserInputs', 'subAgents', 'truncated', 'historyComplete', 'contextCaptures', 'contextEvents', 'briefing', 'replyOpen']) if (key in incoming) run[key] = copy(incoming[key]);
      if (incoming.engineWait) run.engineWait = copy(incoming.engineWait); else delete run.engineWait;
      // A bridge that does not know the question any more does not wait for its answer.
      if (incoming.heldAsk) run.heldAsk = copy(incoming.heldAsk); else if (run.heldAsk?.state === 'waiting') run.heldAsk = { ...run.heldAsk, state: 'closed' };
      if ('rateLimit' in incoming && (stream || !run.streamId)) run.rateLimit = rateLimit;
      const quotaError = quotaErrorForRateLimit(publicRunRateLimit(run.rateLimit, run), run.error);
      if (quotaError) run.error = quotaError;
      run.pendingApprovals = (Array.isArray(run.pendingApprovals) ? run.pendingApprovals : []).filter(approval => approval && typeof approval === 'object').map(approval => ({ ...approval, id: approval.id || approval.approvalId }));
      // A snapshot never rewinds a local in-flight/sent/stale reply on the same question.
      run.pendingUserInputs = (Array.isArray(run.pendingUserInputs) ? run.pendingUserInputs : []).map(publicUserInput).filter(Boolean).map(input => {
        const local = localInputs.find(item => item.userInputId === input.userInputId);
        if (!local) return input;
        const merged = { ...input, status: local.status === 'replySent' ? 'replySent' : input.status };
        for (const flag of ['replyPending', 'stale', 'error']) if (local[flag]) merged[flag] = local[flag];
        return merged;
      });
      run.subAgents = (Array.isArray(run.subAgents) ? run.subAgents : []).map(publicSubAgent).filter(Boolean).slice(0, MAX_SUB_AGENTS);
      // CU-01: the bridge's count replaces this screen's; a run that never drove the Mac has none.
      if ('computerUse' in incoming) run.computerUse = publicComputerUse(incoming.computerUse);
      if (Array.isArray(incoming.outputs)) run.outputs = publishedOutputs(incoming.outputs);
      if (incoming.context) {
        run.contextCaptures = Array.isArray(incoming.context.captures) ? copy(incoming.context.captures) : [];
        run.contextPackets = Array.isArray(incoming.context.packets) ? copy(incoming.context.packets) : [];
        if (incoming.context.resolver) run.contextResolver = copy(incoming.context.resolver);
        if (Array.isArray(incoming.context.briefings) && incoming.context.briefings.length) {
          const lastBriefing = incoming.context.briefings.filter(item => item && typeof item === 'object').at(-1);
          if (lastBriefing) run.briefing = copy(lastBriefing);
        }
        // CHAT-08: the bridge lists every stored version; the screen keeps one entry per outputKey.
        const contextOutputs = publishedOutputs(incoming.context.outputs);
        if (contextOutputs.length) run.outputs = contextOutputs;
      }
      if (liveCaptures.length) {
        run.contextCaptures = Array.isArray(run.contextCaptures) ? run.contextCaptures : [];
        for (const item of liveCaptures) if (!run.contextCaptures.some(x => x?.receiptId === item.receiptId)) run.contextCaptures.push(item);
      }
      if (livePackets.length) {
        run.contextPackets = Array.isArray(run.contextPackets) ? run.contextPackets : [];
        for (const item of livePackets) if (!run.contextPackets.some(x => x?.receiptId === item.receiptId)) run.contextPackets.push(item);
      }
      pruneOrphanLiveReadPackets(run);
      if (stream) { run.streamId = snapshot.streamId; run.seq = snapshot.seq; }
    }
    changed.push(run);
  }
  if (stream && Number.isSafeInteger(snapshot.seq)) {
    ownSet(stream.checkpoints, snapshot.conversationId, Math.max(ownGet(stream.checkpoints, snapshot.conversationId) ?? -1, snapshot.seq));
    stream.seq = Math.max(stream.seq, snapshot.seq);
  }
  return changed;
}

export function runsForThread(state, thread) {
  if (!thread || typeof thread !== 'object') return [];
  const threadId = typeof thread.id === 'string' && thread.id ? thread.id : null;
  const binding = clientThreadBinding(thread);
  const runs = state?.runs && typeof state.runs === 'object' ? Object.values(state.runs) : [];
  const live = runs.filter(run => run && typeof run === 'object' && (
    (threadId && run.localThreadId === threadId)
    || (binding && run.clientThreadId === binding)
    || (thread.conversationId && run.conversationId === thread.conversationId)
  ));
  const stored = (Array.isArray(thread.localRuns) ? thread.localRuns : [])
    .filter(run => run && typeof run === 'object' && !live.some(current => sameLocalRun(current, run)));
  return [...stored, ...live];
}

// A bridge that starts marks the runs it finds unfinished in the store (RUNTIME_RESTARTED): the process that ran them is gone and
// no event about them will ever come. For each one still shown as working here: the event a living bridge would have sent.
export function eventsForRunsLostWithBridge(state, storedRuns) {
  const events = [];
  for (const stored of Array.isArray(storedRuns) ? storedRuns : []) {
    if (stored?.status !== 'unknown' || stored.error?.code !== 'RUNTIME_RESTARTED') continue;
    const run = ownGet(state?.runs, runKey(stored.conversationId, stored.runId));
    const stream = run?.streamId ? ownGet(state.streams, run.streamId) : null;
    if (!stream || !isRunBusy(run) || !sameLocalRun(run, stored)) continue;
    events.push({ type: 'chat.event', v: 2, event: 'run.unavailable', engineId: run.engineId || DEFAULT_CHAT_ENGINE_ID, streamId: run.streamId, seq: stream.seq + 1 + events.length,
      requestId: run.requestId, clientThreadId: run.clientThreadId, conversationId: run.conversationId, runId: run.runId, ts: Date.now(), details: {} });
  }
  return events;
}

// D1: the one busy state a message can still be sent into. This DM's only working run asked an early question and nothing
// else is on its way (no resume, no attachment capture, no request still being submitted). The reply goes into that same run.
export function replyRunForThread(state, thread) {
  if (!state || !thread || thread.type !== 'dm' || thread.resuming || thread.preparingInput) return null;
  if (Object.values(state.requests || {}).some(request => requestBelongsToThread(request, thread) && ['submitting', 'unconfirmed'].includes(request.status))) return null;
  const busy = runsForThread(state, thread).filter(isRunBusy);
  return busy.length === 1 && runReplyOpen(busy[0]) ? busy[0] : null;
}

// The bridge's developer flag EGDESK_INRUN_MESSAGES=on (capability 'in-run-messages'): a text message typed while the DM's one run works goes
// into that run (the bridge stores it, tells the session heartbeat, and keeps it for the next turn if the run ends without acting on it).
// An open early question takes precedence (replyRunForThread). Without the capability: null, the composer waits for the turn as before.
export const IN_RUN_MESSAGES_CAPABILITY = 'in-run-messages';
export function inRunMessageRunForThread(state, thread, capabilities) {
  if (!Array.isArray(capabilities) || !capabilities.includes(IN_RUN_MESSAGES_CAPABILITY)) return null;
  if (!state || !thread || thread.type !== 'dm' || thread.resuming || thread.preparingInput) return null;
  if (Object.values(state.requests || {}).some(request => requestBelongsToThread(request, thread) && ['submitting', 'unconfirmed'].includes(request.status))) return null;
  const busy = runsForThread(state, thread).filter(isRunBusy);
  const run = busy.length === 1 ? busy[0] : null;
  return run && run.status !== 'stopping' && !run.stopRequested && !run.stopPending && !runReplyOpen(run) ? run : null;
}

// A command, a whole-file change or a press on a page that EG-Desk's own tools stopped (helper contract: run.heldAsk, egdesk-held-ask.mjs). The Agent asks about
// it in its own words; this is what a yes lets through. It waits only while the bridge that told of it is the one connected now: what is read back from
// storage, or was told by a bridge that has restarted since, waits for nothing.
export function heldAskView(state, run) {
  const held = run?.heldAsk;
  if (!held || typeof held.askId !== 'string' || typeof held.text !== 'string') return null;
  const live = run.localHistory !== true && !!run.streamId && ownGet(state?.streams, run.streamId)?.generation === state.streamGeneration;
  const waiting = held.state === 'waiting' && live;
  return { askId: held.askId, kind: ['command', 'delete', 'overwrite', 'press'].includes(held.kind) ? held.kind : 'command', text: held.text, detail: typeof held.detail === 'string' ? held.detail : '',
    place: typeof held.place === 'string' ? held.place : '', cwd: typeof held.cwd === 'string' ? held.cwd : '', whole: held.whole === true, masked: held.masked === true, waiting, ...(waiting && held.byButton === true ? { byButton: true } : {}),
    outcome: waiting ? 'waiting' : held.state === 'approved' && !live ? 'unknown' : ['approved', 'declined', 'done', 'stopped', 'unused', 'unknown'].includes(held.state) ? held.state : 'closed' };
}
// Words that say only yes or no. Anything more is a message of its own.
const YES_OR_NO = new Set(('네 네네 넵 넹 예 응 어 그래 그래요 ㅇㅇ ㅇㅋ 좋아 좋아요 좋습니다 오케이 ok okay yes y go 고고 ㄱㄱ 이번만 허용 허용해 허용해줘 허용해주세요 허용합니다 허용할게요 승인 승인해 승인합니다 '
  + '실행 실행해 실행해줘 실행해주세요 실행하세요 진행 진행해 진행해줘 진행해주세요 진행하세요 계속해 계속해줘 계속해주세요 해 해줘 해주세요 하세요 줘 주세요 지워 지워줘 지워주세요 지우세요 바꿔 바꿔줘 바꿔주세요 바꾸세요 '
  + '그렇게 그대로 맞아 맞아요 맞습니다 부탁해 부탁해요 부탁합니다 부탁드려요 부탁드립니다 '
  + '거절 거절해 거절합니다 거절할게요 아니 아니요 아니오 아뇨 ㄴㄴ no n 안 안돼 안돼요 돼 돼요 하지 하지마 하지마세요 마 마세요 취소 취소해 취소해줘 그만').split(' '));
/** The run whose allowed command EG-Desk is running itself now, before the Agent's turn begins: no run is at work, yet there is something to stop. */
export function heldCommandRun(state, thread) {
  return runsForThread(state, thread).findLast(run => run.heldAsk?.running === true && heldAskView(state, run)?.outcome === 'approved') || null;
}
/** Whether these words are a bare yes or no while a command or a file (not a press on a web page) waits for one. views(): heldAskView of the room's runs. */
export function writtenToHeldCommand(text, views) {
  const words = typeof text === 'string' ? text.normalize('NFC').toLowerCase().replace(/\[[^\]]*\]\(agent:\/\/[^)]*\)|@\S+/g, ' ').split(/[\s,.!~]+/).filter(Boolean) : [];
  if (!words.length || !words.every(word => YES_OR_NO.has(word))) return false;
  const kinds = views().filter(view => view?.waiting).map(view => view.kind);
  return kinds.length > 0 && !kinds.includes('press');
}
export const HELD_ASK_COPY = Object.freeze({
  waiting: Object.freeze({ command: '실행해도 되는지 묻고 있습니다', delete: '이 파일을 지워도 되는지 묻고 있습니다', overwrite: '이 파일을 통째로 바꿔도 되는지 묻고 있습니다', press: '웹 페이지에서 이것을 눌러도 되는지 묻고 있습니다' }),
  past: Object.freeze({ command: '실행하려던 명령', delete: '지우려던 파일', overwrite: '통째로 바꾸려던 파일', press: '웹 페이지에서 누르려던 것' }),
  outcome: Object.freeze({ approved: '이번만 허용함', declined: '거절함', closed: '더는 기다리지 않음' }),
  // What came of a thing that was allowed stands after '이번만 허용함': a yes the person gave is never taken off the screen.
  came: Object.freeze({
    done: Object.freeze({ command: '실행됨', delete: '지워짐', overwrite: '바뀜', press: '눌림' }),
    stopped: Object.freeze({ command: '실행하다 멈춤', delete: '지우다 멈춤', overwrite: '바꾸다 멈춤', press: '누르다 멈춤' }),
    unused: Object.freeze({ command: '실행되지 않음', delete: '지워지지 않음', overwrite: '바뀌지 않음', press: '눌리지 않음' }),
    unknown: Object.freeze({ command: '실행됐는지 알 수 없음', delete: '지워졌는지 알 수 없음', overwrite: '바뀌었는지 알 수 없음', press: '눌렸는지 알 수 없음' }),
  }),
  byButton: "답하시려면 '이번만 허용'이나 '거절'을 눌러 주세요.", // the words written were not plainly a yes or a no (egdesk-held-answer-words.mjs)
  notWhole: '너무 길어 끝까지 보여 드릴 수 없어서 여기서는 허용할 수 없습니다.',
  divide: Object.freeze({ command: '거절하고 나누어 실행해 달라고 해 주세요.', overwrite: '거절하고 나누어 바꿔 달라고 해 주세요.' }),
  reading: '[REDACTED]로 가려진 원래 글을 불러오고 있습니다. 다 보인 뒤에 허용할 수 있습니다.',
  unread: '[REDACTED]로 가려진 원래 글을 불러오지 못해 허용할 수 없습니다.',
});

export function approvalRequestFor(run, approvalId, decision) {
  if (run?.localHistory === true || !['accept', 'acceptForSession', 'decline', 'cancel'].includes(decision)) return null;
  const approval = run?.pendingApprovals?.find(item => (item.approvalId || item.id) === approvalId);
  if (!approval || approval.status !== 'pending' || approval.replyPending || approval.stale
    || !Array.isArray(approval.choices) || !approval.choices.includes(decision)) return null;
  if (['accept', 'acceptForSession'].includes(decision) && !approvalScopeKnown(approval)) return null;
  return { approvalId, conversationId: run.conversationId, runId: run.runId, decision };
}

// The original words of a request that was partly masked, or of a question under the Agent's words (heldAskView's own parts), as the bridge hands them
// out (GET /chat/approval-text): only the parts that masking changed.
// false when the answer is about another request or cannot be read.
export function approvalTextParts(packet, approvalId) {
  if (packet?.approvalId !== approvalId) return false;
  const text = value => typeof value === 'string' && !!value, parts = {}, { changes } = packet;
  for (const key of ['command', 'cwd', 'text', 'detail', 'place']) if (packet[key] !== undefined) { if (!text(packet[key])) return false; parts[key] = packet[key]; }
  if (packet.extraFacts !== undefined) { if (!Array.isArray(packet.extraFacts) || !packet.extraFacts.every(text)) return false; parts.extraFacts = packet.extraFacts; }
  if (changes !== undefined) { if (!Array.isArray(changes) || !changes.every(change => text(change?.path) && (change.movePath === undefined || text(change.movePath)))) return false; parts.changes = changes; }
  return Object.keys(parts).length ? parts : false;
}

// A computer permission card ('computerElicitation': Codex Computer Use's question, or EG-Desk's own first look at an app) is a one-off
// question about one request (scope 'request'; the helper never offers a session or permanent choice). It can be allowed from the screen when
// every field it asks is already answered the way the helper would send it without the person's input (a boolean always has a value; a
// required choice needs a preselected, listed option), because this screen sends no answers. Anything else stays refuse-only.
function computerCardScopeKnown(approval) {
  if (approval.scope !== 'request' || approval.acceptDisabledReason || !Array.isArray(approval.fields) || approval.fields.length > 16) return false;
  return approval.fields.every(field => {
    if (!field || typeof field !== 'object') return false;
    if (field.type === 'boolean') return typeof field.value === 'boolean';
    if (field.type !== 'enum' || !Array.isArray(field.options)) return false;
    const chosen = Number.isInteger(field.choice) && field.choice >= 0 && field.choice < field.options.length;
    return field.choice == null ? field.required !== true : chosen;
  });
}

// What a yes on such a card would answer: this screen sends no answers of its own, so the ones chosen beforehand go as they are.
export function computerCardAnswers(approval) {
  if (approval?.kind !== 'computerElicitation' || !Array.isArray(approval.fields)) return [];
  return approval.fields.filter(field => field && typeof field === 'object').map((field, index) => {
    const asked = [field.title, field.description].filter(text => typeof text === 'string' && text.trim()).join(' · ') || `물음 ${index + 1}`;
    const answer = field.type === 'boolean' ? (field.value === true ? '예' : field.value === false ? '아니요' : null) : field.options?.[field.choice]?.label;
    return `${asked}: ${answer || '고르지 않음'}`;
  });
}

/** Why the Agent asks. The bridge ends it with the words that say why it cannot be allowed; those are said once, where they are drawn. */
export function approvalReasonText(approval) {
  const reason = typeof approval?.reason === 'string' ? approval.reason : '', held = approval?.acceptDisabledReason;
  return typeof held === 'string' && held && !approvalScopeKnown(approval) && reason.endsWith(held) ? reason.slice(0, -held.length).trimEnd() : reason;
}

export function approvalScopeKnown(approval) {
  if (approval?.kind === 'computerElicitation') return computerCardScopeKnown(approval);
  if (!['commandExecution', 'fileChange'].includes(approval?.kind)) return false;
  if (approval.acceptDisabledReason) return false;
  if (approval.networkApprovalContext != null) {
    const context = approval.networkApprovalContext;
    return !!context && typeof context.host === 'string' && !!context.host.trim()
      && typeof context.protocol === 'string' && !!context.protocol.trim();
  }
  return true;
}

// What happens to each file of a request to change files, in the words the change itself is shown with (EGDeskDiffView). A move names both places.
const APPROVAL_FILE_WORDS = { add: '새 파일', update: '수정', delete: '삭제', move: '이름 바꿈' };
export function approvalFileLines(approval) {
  if (!Array.isArray(approval?.changes)) return (Array.isArray(approval?.paths) ? approval.paths : []).map(path => String(path));
  return approval.changes.map(change => change.movePath ? `이름 바꿈 · ${change.path} → ${change.movePath}` : `${APPROVAL_FILE_WORDS[change.kind] || '수정'} · ${change.path}`);
}

// The same files as a person would tell them in the talk: the folder they share once, whole, then each file from there. A path keeps its full length when
// the short one could mislead: no folder in common (or only the home folder), a path with '.', '..' or an empty part, a move that leaves the folder.
const plainPath = path => typeof path === 'string' && path.startsWith('/') && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..');
export function approvalFilesInTalk(approval, home = null) {
  const lines = approvalFileLines(approval), kinds = Array.isArray(approval?.changes);
  if (lines.length < 2) return { head: '', lines };
  const rows = kinds ? approval.changes : lines.map(path => ({ path })), whole = { head: `파일 ${rows.length}개`, lines };
  if (!rows.every(row => plainPath(row.path))) return whole;
  const parts = rows.map(row => row.path.split('/').slice(1, -1)).reduce((shared, next) => shared.slice(0, shared.findIndex((part, at) => part !== next[at]) >>> 0));
  const folder = `/${parts.join('/')}`;
  if (!parts.length || /^\/(?:(?:Users|home)(?:\/[^/]+)?|root|(?:private\/)?var\/root)$/.test(folder) || home && `${home}/`.startsWith(`${folder}/`)) return whole;
  const inside = path => plainPath(path) && path.startsWith(`${folder}/`), name = path => path.slice(folder.length + 1);
  const told = rows.map(row => !row.movePath ? { ...row, path: name(row.path) } : inside(row.movePath) ? { ...row, path: name(row.path), movePath: name(row.movePath) } : row);
  return { head: `${folder} 안의 파일 ${rows.length}개`, lines: approvalFileLines(kinds ? { changes: told } : { paths: told.map(row => row.path) }) };
}

// The facts of a request in the words of the talk; the record keeps them under their names. once: the yes beside them already says it is for this time.
// A request that cannot be allowed runs nowhere: its place keeps the name the refusal calls it by.
const MORE_ALLOWED = '이 명령에 더 허용하는 것', ENVIRONMENT = '실행할 환경: ';
export function approvalFactsInTalk(approval, once = false) {
  const runs = approval.kind === 'commandExecution' && !approval.acceptDisabledReason, network = approval.networkApprovalContext, lines = [];
  if (approval.cwd) lines.push(`${runs ? `${approval.cwd} 폴더에서 실행합니다` : `작업 위치: ${approval.cwd}`}${approval.cwdMoves ? ' (앞에서 다른 폴더로 옮겼다면 그 폴더)' : ''}`);
  const facts = (approval.extraFacts || []).map(String), more = facts.filter(fact => fact.startsWith(`${MORE_ALLOWED} · `));
  for (const fact of facts) {
    if (more.length > 1 && more.includes(fact)) {
      if (!lines.includes(MORE_ALLOWED)) lines.push(MORE_ALLOWED);
      lines.push(fact.slice(MORE_ALLOWED.length + 1));
    } else lines.push(runs && fact.startsWith(ENVIRONMENT) ? `${fact.slice(ENVIRONMENT.length)} 환경에서 실행합니다` : fact);
  }
  if (network != null) lines.push(once && runs && approvalScopeKnown(approval) ? `${network.host}에 연결합니다 (${network.protocol})`
    : `네트워크 대상: ${network.protocol || '프로토콜 미확인'} · ${network.host || '호스트 미확인'} · 이번 요청`);
  return lines;
}

export function acknowledgeApprovalReply(run, reply) {
  if (reply?.accepted !== true || reply.status !== 'replySent' || reply.conversationId !== run?.conversationId || reply.runId !== run?.runId) return false;
  const approval = run.pendingApprovals.find(item => (item.approvalId || item.id) === reply.approvalId);
  if (approval) { approval.status = 'replySent'; approval.replyPending = false; }
  return true;
}

// Agent questions (helper contract: run.pendingUserInputs). Model text is
// bounded display text only; IDs stay opaque and are never parsed here.
const MAX_SUB_AGENTS = 32;
const MAX_USER_INPUT_ANSWER = 4000;
const nonEmptyId = value => typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : null;
const shownText = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
function publicUserInput(value) {
  const userInputId = nonEmptyId(value?.userInputId);
  if (!userInputId || !['pending', 'replySent'].includes(value.status)) return null;
  const source = Array.isArray(value.questions) ? value.questions : [];
  if (source.length < 1 || source.length > 8) return null;
  const questions = source.map(question => {
    const questionId = nonEmptyId(question?.questionId);
    const text = shownText(question?.question, 2000);
    if (!questionId || !text.trim()) return null;
    const rawOptions = question.options == null || (Array.isArray(question.options) && !question.options.length) ? null : question.options;
    if (rawOptions && (!Array.isArray(rawOptions) || rawOptions.length > 12)) return null;
    const options = rawOptions && rawOptions.map(option => typeof option?.label === 'string' && option.label.trim()
      ? { label: shownText(option.label, 200), description: shownText(option.description, 1000) } : null);
    if (options?.includes(null)) return null;
    return { questionId, header: shownText(question.header, 200), question: text, options,
      allowsOther: !!options && question.allowsOther === true, isSecret: question.isSecret === true,
      ...(question.multiSelect === true ? { multiSelect: true } : {}) };
  });
  if (questions.includes(null) || new Set(questions.map(question => question.questionId)).size !== questions.length) return null;
  return { userInputId, kind: 'userInput', status: value.status, itemId: nonEmptyId(value.itemId), isBlocking: value.isBlocking === true, questions };
}

export const pendingUserInputCount = run => run?.localHistory === true ? 0
  : (run?.pendingUserInputs || []).filter(input => input.status === 'pending' && !input.stale).length;

const answerText = value => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text && text.length <= MAX_USER_INPUT_ANSWER && !text.includes('\u0000') ? text : null;
};

// The single gate for the card buttons and the bridge. `draft` is the UI-only
// [{ questionId, choice: optionIndex | 'other' | null, text }] list, with
// optionIndices only for multi-select. Other clears the selected indices.
export function userInputRequestFor(run, userInputId, draft, action = 'submit') {
  if (run?.localHistory === true || !isRunBusy(run) || !['submit', 'skip'].includes(action)) return null;
  const input = (run.pendingUserInputs || []).find(item => item.userInputId === userInputId);
  if (!input || input.status !== 'pending' || input.replyPending || input.stale) return null;
  const identity = { userInputId, conversationId: run.conversationId, runId: run.runId, action };
  if (action === 'skip') return identity;
  const entries = Array.isArray(draft) ? draft : [];
  if (entries.some(entry => !input.questions.some(question => question.questionId === entry?.questionId))) return null;
  const answers = [];
  for (const question of input.questions) {
    const matches = entries.filter(entry => entry.questionId === question.questionId);
    if (matches.length !== 1) return null;
    const { choice, text, optionIndices } = matches[0];
    const freeText = question.options ? choice === 'other' && question.allowsOther : choice == null;
    const hasIndices = Object.hasOwn(matches[0], 'optionIndices');
    if (question.multiSelect === true) {
      if (hasIndices && !Array.isArray(optionIndices)) return null;
      if (freeText) {
        if (optionIndices?.length || !answerText(text)) return null;
        answers.push({ questionId: question.questionId, text: answerText(text) });
      } else {
        if (!question.options || choice != null || !hasIndices || !optionIndices.length || optionIndices.length > question.options.length
          || new Set(optionIndices).size !== optionIndices.length
          || [...optionIndices].some(index => !Number.isSafeInteger(index) || index < 0 || index >= question.options.length)
          || text != null && (typeof text !== 'string' || text.trim())) return null;
        answers.push({ questionId: question.questionId, optionIndices: [...optionIndices] });
      }
      continue;
    }
    if (hasIndices) return null;
    if (question.options && Number.isSafeInteger(choice) && choice >= 0 && choice < question.options.length) answers.push({ questionId: question.questionId, optionIndex: choice });
    else if (freeText && answerText(text)) answers.push({ questionId: question.questionId, text: answerText(text) });
    else return null;
  }
  return { ...identity, answers };
}

/** The person's own words for the answers just sent, by question. A secret answer is never among them. */
export function userInputSaid(input, answers) {
  const said = {};
  for (const answer of Array.isArray(answers) ? answers : []) {
    const question = (input?.questions || []).find(item => item.questionId === answer?.questionId);
    if (!question || question.isSecret) continue;
    const chosen = Array.isArray(answer.optionIndices) ? answer.optionIndices : Number.isSafeInteger(answer.optionIndex) ? [answer.optionIndex] : null;
    said[question.questionId] = chosen ? chosen.map(index => question.options?.[index]?.label).filter(Boolean).join(', ') : answer.text || '';
  }
  return said;
}

export function acknowledgeUserInputReply(run, reply) {
  if (reply?.accepted !== true || reply.status !== 'replySent' || typeof reply.userInputId !== 'string'
    || reply.conversationId !== run?.conversationId || reply.runId !== run?.runId) return false;
  const input = (run.pendingUserInputs || []).find(item => item.userInputId === reply.userInputId);
  if (input) { input.status = 'replySent'; input.replyPending = false; input.error = null; }
  return true;
}

// Sub-agent rows (helper contract: run.subAgents). Display only; no authority.
const SUB_AGENT_STATE_LABELS = { starting: '준비 중', running: '진행 중', completed: '완료', closed: '종료',
  errored: '오류', notFound: '찾을 수 없음', interrupted: '중단됨', unknown: '상태 확인 필요' };
const SUB_AGENT_BLOCKED_LABELS = { approvalRequested: '승인 요청으로 멈춤', errored: '오류로 멈춤', notFound: '찾을 수 없음' };
function publicSubAgent(value) {
  const threadId = nonEmptyId(value?.threadId);
  if (!threadId) return null;
  const optional = (text, limit) => typeof text === 'string' && text.trim() ? text.slice(0, limit) : null;
  const reason = value.blocked?.reason;
  return { threadId, label: optional(value.label, 120), taskPreview: optional(value.taskPreview, 160),
    model: optional(value.model, 120), state: Object.hasOwn(SUB_AGENT_STATE_LABELS, value.state) ? value.state : 'unknown',
    message: optional(value.message, 500), lastTool: optional(value.lastTool, 40),
    blocked: Object.hasOwn(SUB_AGENT_BLOCKED_LABELS, reason) ? { reason } : null,
    updatedAt: value.updatedAt ?? null, parentEnded: value.parentEnded === true };
}

export function subAgentDisplay(row, run) {
  // Once the parent run is no longer observed, a "running" child is unconfirmed.
  const observed = !!run && run.localHistory !== true && isRunBusy(run) && row.parentEnded !== true;
  let state = Object.hasOwn(SUB_AGENT_STATE_LABELS, row.state) ? row.state : 'unknown';
  if (!observed && ['starting', 'running'].includes(state)) state = 'unknown';
  const reason = Object.hasOwn(SUB_AGENT_BLOCKED_LABELS, row.blocked?.reason) ? row.blocked.reason
    : ['errored', 'notFound'].includes(state) ? state : null;
  const status = reason ? 'blocked' : ['starting', 'running'].includes(state) ? 'active'
    : ['completed', 'closed'].includes(state) ? 'done' : 'stopped';
  const stateLabel = SUB_AGENT_STATE_LABELS[state];
  const blockedLabel = reason && SUB_AGENT_BLOCKED_LABELS[reason] !== stateLabel ? SUB_AGENT_BLOCKED_LABELS[reason] : null;
  return { status, state, stateLabel, blockedLabel, name: row.label || `하위 Agent ${row.threadId.slice(0, 8)}` };
}

export function subAgentSummary(run) {
  const rows = (Array.isArray(run?.subAgents) ? run.subAgents : []).map(publicSubAgent).filter(Boolean)
    .slice(0, MAX_SUB_AGENTS).map(row => ({ row, display: subAgentDisplay(row, run) }));
  return { total: rows.length, blocked: rows.filter(({ display }) => display.status === 'blocked').length, rows };
}

// Correlate native items with the submitted request/turn, then preserve role order.
// Matching by text alone would merge repeated prompts or messages in other turns.
export function projectRunMessages(existing, run, now = Date.now()) {
  const priorAnswer = existing.findLast(message => message.role === 'assistant'
    && message.runId === run.runId && message.conversationId === run.conversationId);
  const notes = new Set((run.activities || []).filter(a => a.kind === 'workNote').map(a => a.id));
  const messages = chatSpeechOnly(existing).filter(m => !(notes.size && m.role === 'assistant' && m.conversationId === run.conversationId
    && m.runId === run.runId && notes.has('work-note:' + (m.providerItemId || m.messageId || m.id)))).map(message => run.requestId && message.requestId === run.requestId && message.role === 'user'
    ? { ...message, status: 'complete', conversationId: run.conversationId, runId: run.runId, answerId: run.answerId,
      // run.localMessageId may belong to a later assistant message event.
      // Only the separately checked live acceptance can name this user row.
      ...(run.acceptedInputMessageId && !message.localMessageId ? { localMessageId: run.acceptedInputMessageId } : {}) }
    : { ...message });
  const ordinal = { user: 0, assistant: 0 };
  for (const incoming of chatSpeechOnly(run.messages) || []) {
    if (!incoming || typeof incoming !== 'object') continue;
    const role = incoming.role || 'assistant';
    if (role === 'assistant' && notes.has('work-note:' + (incoming.providerItemId || incoming.messageId || incoming.id))) continue;
    const order = ordinal[role] || 0;
    ordinal[role] = order + 1;
    const sameTurn = message => message.runId === run.runId && (!message.conversationId || message.conversationId === run.conversationId);
    let index = messages.findIndex(message => sameTurn(message) && (message.providerItemId === incoming.id || message.id === incoming.id));
    // A reply sent into the working run names its own request: it joins the bubble the person already sees, never the first prompt.
    if (index < 0 && role === 'user' && incoming.clientId) index = messages.findIndex(message => message.role === 'user' && message.requestId === incoming.clientId);
    if (index < 0 && role === 'user' && !(incoming.clientId && incoming.clientId !== run.requestId)) {
      const candidates = messages.map((message, i) => ({ message, i })).filter(({ message }) => sameTurn(message) && message.role === 'user');
      const candidate = candidates[order];
      if (candidate && !candidate.message.providerItemId) index = candidate.i;
    }
    const previous = index >= 0 ? messages[index] : null;
    const projected = {
      ...previous, ...incoming, role, id: previous?.id || incoming.id,
      ...(role === 'user' && previous?.localMessageId ? { localMessageId: previous.localMessageId } : {}),
      providerItemId: incoming.id, content: incoming.content ?? incoming.text ?? '',
      authorName: role === 'assistant' ? previous?.authorName || run.authorName || run.board?.label || undefined : previous?.authorName,
      ...(role === 'assistant' && isProfileId(run.board?.profileId) ? { boardMemberProfileId: run.board.profileId } : {}),
      ...(role === 'assistant' ? { authorAvatar: displayProfileAvatar(previous?.authorAvatar || run.authorAvatar) } : {}),
      createdAt: previous?.createdAt || incoming.createdAt || now,
      conversationId: run.conversationId, runId: run.runId, answerId: run.answerId, artifacts: [], briefing: null, outputs: [], contextCaptures: [], contextEvents: [], contextPackets: [],
    };
    if (index < 0) messages.push(projected);
    else messages[index] = projected;
  }
  const last = messages.findLast(message => message.role === 'assistant' && message.runId === run.runId && message.conversationId === run.conversationId);
  if (last) {
    last.artifacts = (run.artifacts || []).filter(usableArtifact);
    last.briefing = copy(run.briefing !== undefined ? run.briefing : priorAnswer?.briefing || null);
    last.outputs = copy(run.outputs !== undefined ? run.outputs : priorAnswer?.outputs || []);
    last.contextCaptures = copy(run.contextCaptures !== undefined ? run.contextCaptures : priorAnswer?.contextCaptures || []);
    last.contextEvents = copy(run.contextEvents !== undefined ? run.contextEvents : priorAnswer?.contextEvents || []);
    last.contextPackets = copy(run.contextPackets !== undefined ? run.contextPackets : priorAnswer?.contextPackets || []);
  }
  return chatSpeechOnly(messages);
}

// Agent Profiles (helper contract: /profiles). Screen-side mirror of the store
// rules so the form can answer in Korean before a request; the bridge stays
// the authority and rejects anything this misses.
export const PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const isProfileId = value => typeof value === 'string' && PROFILE_ID_PATTERN.test(value);
// Six swatches from docs/egdesk-approved-desktop-style.html :root tokens
// (same order as helper AVATAR_PALETTE; the index picks the CSS tone class).
export const PROFILE_AVATAR_PALETTE = ['#49634f', '#a9c5a9', '#958879', '#7b8079', '#252a26', '#f5f0df'];
/** Room-list avatar tone: one of the palette indexes, stable for a room id. */
export function roomAvatarTone(roomId) {
  if (typeof roomId !== 'string') return 0;
  let sum = 0;
  for (let index = 0; index < roomId.length; index++) sum += roomId.charCodeAt(index);
  return sum % PROFILE_AVATAR_PALETTE.length;
}
export const PROFILE_TONE_OPTIONS = [
  { value: 'plain', label: '담백' }, { value: 'warm', label: '따뜻' }, { value: 'concise', label: '간결' },
  { value: 'formal', label: '격식' }, { value: 'playful', label: '유쾌' },
];
export const PROFILE_FORM_LIMITS = { name: 40, role: 80, traits: 6, traitLength: 40, speechNotes: 500,
  examples: 3, exampleUser: 100, exampleReply: 280, avoid: 8, avoidItem: 80,
  expertise: 8, expertiseLength: 80, instructions: 8000, toolPreferences: 20, toolLength: 64 };
// Round i (L65): Agent owner, one line (kept apart from PROFILE_FORM_LIMITS so those established limits stay exactly as they were).
export const PROFILE_OWNER_LIMIT = 40;
export const PROFILE_CONFLICT_TEXT = '다른 곳에서 바뀌었습니다. 최신 내용을 불러왔습니다.';
const PROFILE_LIFECYCLE_LABELS = [['active', '사용 중'], ['draft', '초안'], ['disabled', '사용 중지'], ['archived', '보관됨'], ['deleted', '삭제됨']];
const PROFILE_ORIGINS = ['user', 'template'];
const SINGLE_LINE_BAD = /[\u0000-\u001f\u007f\u2028\u2029]/;
const MULTI_LINE_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const TOOL_NAME = /^[A-Za-z0-9_.:-]+$/;
const textLength = value => Array.from(value).length;
const lookup = (pairs, value) => pairs.find(([key]) => key === value)?.[1] ?? null;
function graphemesOf(text) {
  if (typeof Intl?.Segmenter === 'function') return [...new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)].map(part => part.segment);
  return Array.from(text);
}
const isOneEmoji = text => text.length > 0 && text.length <= 32 && graphemesOf(text).length === 1
  && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text);
const isInitial = text => /^[\p{L}\p{N}]{1,2}$/u.test(text);

export function publicProfileAvatar(value) {
  if (!value || typeof value !== 'object' || !['emoji', 'initial'].includes(value.kind) || typeof value.value !== 'string') return null;
  const text = value.value.normalize('NFC').trim();
  if (value.kind === 'emoji' ? !isOneEmoji(text) : !isInitial(text)) return null;
  const color = typeof value.color === 'string' ? value.color.toLowerCase() : PROFILE_AVATAR_PALETTE[0];
  return { kind: value.kind, value: text, color: PROFILE_AVATAR_PALETTE.includes(color) ? color : PROFILE_AVATAR_PALETTE[0] };
}

// AGENT-05 / D-A3: the avatar as the Chat draws it — a public emoji/initial, or
// a saved photo reference (its initial stands in until the bytes arrive).
export const displayProfileAvatar = value => publicProfileAvatar(value) || profileImageReference(value);

/** Avatar to draw: the saved emoji/initial, else the name's first letter; tone indexes the palette. A photo adds `assetId`. */
export function profileAvatarView(avatar, name = '') {
  const saved = displayProfileAvatar(avatar);
  const first = graphemesOf(typeof name === 'string' ? name.trim() : '')[0] || '?';
  return { kind: saved?.kind || 'initial', text: saved?.value || first.toUpperCase(), tone: saved ? PROFILE_AVATAR_PALETTE.indexOf(saved.color) : 0, saved: !!saved,
    ...(saved?.kind === 'image' ? { assetId: saved.assetId } : {}) };
}

/** Catalog rows from GET /profiles; malformed rows are dropped, never repaired into another identity. */
export function normalizeProfileCatalog(payload) {
  const rows = Array.isArray(payload?.profiles) ? payload.profiles.slice(0, 1000) : [];
  const seen = new Set();
  const revision = value => Number.isSafeInteger(value) && value > 0 ? value : null;
  return rows.flatMap(row => {
    if (!row || !isProfileId(row.id) || seen.has(row.id) || !lookup(PROFILE_LIFECYCLE_LABELS, row.lifecycle) || revision(row.headRevision) === null) return [];
    if (typeof row.name !== 'string' || !row.name.trim()) return [];
    seen.add(row.id);
    return [{ id: row.id, lifecycle: row.lifecycle, origin: PROFILE_ORIGINS.includes(row.origin) ? row.origin : 'user',
      activeRevision: revision(row.activeRevision), headRevision: revision(row.headRevision), hasDraft: row.hasDraft === true,
      name: row.name.trim().slice(0, 40), role: typeof row.role === 'string' ? row.role.trim().slice(0, 80) : '',
      avatar: displayProfileAvatar(row.avatar), updatedAt: Number.isFinite(row.updatedAt) ? row.updatedAt : null,
      // AGENT-08: the engine the Agent saved (null: the room's or recent engine).
      engine: isEngineId(row.engine) ? row.engine : null }];
  });
}
// Keep the public engine map shape unchanged. A profile revision is not a slot.
const storedAgentRevisions = new WeakMap();
/** AGENT-08: catalog profile id → saved engine, for chatThreadEngineId. */
export function profileEngineMap(profiles) {
  const map = {};
  for (const profile of Array.isArray(profiles) ? profiles : []) if (isProfileId(profile?.id) && isEngineId(profile.engine)) map[profile.id] = profile.engine;
  storedAgentRevisions.set(map, new Map((Array.isArray(profiles) ? profiles : [])
    .filter(profile => profile?.lifecycle === 'active' && Number.isSafeInteger(profile.activeRevision))
    .map(profile => [profile.id, profile.activeRevision])));
  return map;
}
/** The engine saved by the room's selected stored Agent, or null. */
export function chatThreadAgentEngineId(thread, profileEngines) {
  if (thread?.profileEnabled !== true || !isProfileId(thread.agentProfileId) || !profileEngines || typeof profileEngines !== 'object') return null;
  const engine = Object.hasOwn(profileEngines, thread.agentProfileId) ? profileEngines[thread.agentProfileId] : null;
  return isEngineId(engine) ? engine : null;
}
export const profileRunnable = profile => !!profile && profile.lifecycle === 'active' && Number.isSafeInteger(profile.activeRevision);

export function profileStatusView(profile) {
  const lifecycle = profile?.lifecycle;
  const label = lookup(PROFILE_LIFECYCLE_LABELS, lifecycle) || '상태 확인 필요';
  const detail = lifecycle === 'active'
    ? (profile.hasDraft ? `버전 ${profile.activeRevision} · 아직 쓰지 않은 초안 있음` : '') // the number only says something once a newer draft differs from it
    : lifecycle === 'draft' ? '초안 저장됨 · 아직 사용할 수 없음'
      : lifecycle === 'disabled' ? '새 대화에서 고를 수 없음'
        : lifecycle === 'archived' ? '보관함에 있음' : lifecycle === 'deleted' ? '삭제됨' : '';
  return { label, detail, lifecycle: lifecycle || 'unknown', usable: profileRunnable(profile), example: profile?.origin === 'template' };
}

// AGENT-04 tool ceiling (helper body.toolCeiling): the most an Agent may do per
// tool kind, five axes in the store's order, narrowest value first. null keeps
// today's behavior on every axis; `open` is that behavior for one axis. A
// `limit` phrase exists only for values that narrow something. Terminal
// 'allow' still runs as 'ask' (no automatic approval yet), so it is pending.
export const PROFILE_TOOL_CEILING_AXES = Object.freeze([
  { axis: 'browser', label: '브라우저', open: 'interact', options: [
    { value: 'none', label: '쓰지 않음', limit: '브라우저 쓰지 않음' }, { value: 'observe', label: '보기만', limit: '브라우저 보기만' },
    { value: 'interact', label: '보기와 조작' }] },
  { axis: 'files', label: '파일', open: 'write', options: [
    { value: 'read', label: '읽기만', limit: '파일 읽기만' }, { value: 'write', label: '읽기와 쓰기' }] },
  { axis: 'terminal', label: '터미널 명령', open: 'ask', options: [
    { value: 'none', label: '실행 안 함', limit: '터미널 실행 안 함' }, { value: 'ask', label: '실행 전에 묻기' },
    { value: 'allow', label: '묻지 않고 실행', pending: true }] },
  { axis: 'network', label: '인터넷', open: 'on', options: [
    { value: 'off', label: '연결 안 함', limit: '인터넷 연결 안 함' }, { value: 'on', label: '연결 허용' }] },
  { axis: 'mcp', label: '연결된 외부 도구', open: 'inherited', options: [
    { value: 'none', label: '쓰지 않음', limit: '외부 도구 쓰지 않음' }, { value: 'inherited', label: '내 설정 그대로' }] },
].map(axis => Object.freeze({ ...axis, options: Object.freeze(axis.options.map(option => Object.freeze(option))) })));
export const PROFILE_TOOL_CEILING_PRESETS = Object.freeze([
  Object.freeze({ id: 'research', label: '리서치 Agent', ceiling: Object.freeze({ browser: 'observe', files: 'read', terminal: 'none', network: 'on', mcp: 'inherited' }) }),
]);
export const TOOL_CEILING_OFF_TEXT = '제한 없음';
export const TOOL_CEILING_EXTERNAL_BROWSER_NOTE = '직접 연결한 브라우저 도구(예: firefox-devtools)는 계속 쓸 수 있습니다';
const ceilingAxis = axis => PROFILE_TOOL_CEILING_AXES.find(item => item.axis === axis) || null;
const ceilingOption = (axis, value) => ceilingAxis(axis)?.options.find(option => option.value === value) || null;
/** Every axis at today's behavior (the switch turned on before any pick). */
export const openToolCeiling = () => Object.fromEntries(PROFILE_TOOL_CEILING_AXES.map(({ axis, open }) => [axis, open]));
/** Five known keys in store order, a missing axis filled with its open value; anything else is null. */
export function publicToolCeiling(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.keys(value).some(key => !ceilingAxis(key))) return null;
  const ceiling = {};
  for (const { axis, open } of PROFILE_TOOL_CEILING_AXES) {
    const chosen = value[axis] === undefined || value[axis] === null ? open : value[axis];
    if (!ceilingOption(axis, chosen)) return null;
    ceiling[axis] = chosen;
  }
  return ceiling;
}
/** Korean phrases for the axes a ceiling narrows, in axis order. */
export function toolCeilingLimits(value) {
  const ceiling = publicToolCeiling(value);
  return ceiling ? PROFILE_TOOL_CEILING_AXES.flatMap(({ axis }) => ceilingOption(axis, ceiling[axis])?.limit || []) : [];
}
/** One line: the narrowed axes, or '제한 없음' when nothing is narrowed. */
export function toolCeilingSummary(value) {
  const limits = toolCeilingLimits(value);
  return limits.length ? limits.join(' · ') : '제한 없음';
}
/** The run's recorded ceiling as '도구 제한: …', or null when it narrows nothing. */
export function toolCeilingRunLine(run) {
  const limits = toolCeilingLimits(run?.toolCeiling);
  return limits.length ? `도구 제한: ${limits.join(' · ')}` : null;
}
/** Notes under the form's ceiling picks. */
export function toolCeilingNotes(value) {
  const ceiling = publicToolCeiling(value);
  if (!ceiling) return [];
  const notes = [];
  if (ceiling.browser !== 'interact' && ceiling.mcp === 'inherited') notes.push(TOOL_CEILING_EXTERNAL_BROWSER_NOTE);
  if (ceiling.terminal === 'allow') notes.push('자동 승인은 제공하지 않으며 현재 승인 설정을 따릅니다.');
  return notes;
}
/** The preset this ceiling matches exactly, or null. */
export function toolCeilingPresetId(value) {
  const ceiling = publicToolCeiling(value);
  if (!ceiling) return null;
  return PROFILE_TOOL_CEILING_PRESETS.find(preset => PROFILE_TOOL_CEILING_AXES.every(({ axis }) => preset.ceiling[axis] === ceiling[axis]))?.id || null;
}
/** Every axis spelled out (diffs compare whole ceilings). */
function toolCeilingFullText(value) {
  const ceiling = publicToolCeiling(value);
  if (!ceiling) return TOOL_CEILING_OFF_TEXT;
  return PROFILE_TOOL_CEILING_AXES.map(({ axis, label }) => `${label} ${ceilingOption(axis, ceiling[axis]).label}`).join(' · ');
}
/** A toolCeiling activity row: its status word, the refused command, and notes from the detail keys. */
export function toolCeilingActivityView(activity) {
  if (activity?.kind !== 'toolCeiling') return null;
  const detail = activity.detail && typeof activity.detail === 'object' && !Array.isArray(activity.detail) ? activity.detail : {};
  const notes = [];
  if (detail.externalBrowserToolsStillInherited === true) notes.push('직접 연결한 브라우저 도구는 이 Agent에서도 쓸 수 있습니다');
  if (detail.nativeFeatureCheck === 'unavailable') notes.push('Codex 버전이 확인을 지원하지 않아 일부 제한을 확인하지 못했습니다');
  return { statusLabel: activity.status === 'declined' ? '도구 제한으로 막음' : '안내', notes,
    command: typeof detail.command === 'string' && detail.command.trim() ? detail.command : null };
}

function formLine(value) { return typeof value === 'string' ? value.normalize('NFC').trim() : ''; }
function formBlock(value) { return typeof value === 'string' ? value.normalize('NFC').replace(/\r\n?/g, '\n').trim() : ''; }
function formList(value) {
  const items = (Array.isArray(value) ? value : []).map(formLine).filter(Boolean);
  return [...new Set(items)];
}

// Unlike JSON round-tripping, this retains invalid rows/extra undefined keys
// for validation. Do not silently repair a saved/input field while copying it.
function copyProfileFormField(value, seen = new Map()) {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  const result = Array.isArray(value) ? new Array(value.length) : Object.create(Object.getPrototypeOf(value));
  seen.set(value, result);
  for (const key of Object.keys(value)) Object.defineProperty(result, key, {
    value: copyProfileFormField(value[key], seen), enumerable: true, writable: true, configurable: true,
  });
  return result;
}
function profileRecordShape(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  // Saved JSON and editor objects can come from another JS realm. Recognize
  // that realm's Object.prototype, not just this module's reference; a class
  // or invented prototype must not pass, and constructor getters never run.
  if (prototype !== null) {
    const constructor = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value;
    if (Object.getPrototypeOf(prototype) !== null || typeof constructor !== 'function'
      || constructor.prototype !== prototype
      || Function.prototype.toString.call(constructor) !== Function.prototype.toString.call(Object)) return false;
  }
  return Object.keys(value).every(key => keys.includes(key));
}
function profileExampleShape(value) { return profileRecordShape(value, ['user', 'reply']); }
// Match the store's existing image-reference rules; image bytes are never
// accepted here, and the store still checks that the asset actually exists.
function profileImageReference(value) {
  if (!profileRecordShape(value, ['kind', 'value', 'color', 'assetId']) || value.kind !== 'image'
    || typeof value.value !== 'string' || typeof value.assetId !== 'string' || !/^img-[0-9a-f]{64}$/.test(value.assetId)) return null;
  const text = formLine(value.value);
  const color = value.color === undefined ? PROFILE_AVATAR_PALETTE[0] : typeof value.color === 'string' ? value.color.toLowerCase() : null;
  if (!isInitial(text) || !PROFILE_AVATAR_PALETTE.includes(color)) return null;
  return { kind: 'image', value: text, color, assetId: value.assetId };
}
function formPersonalityText(value, field, label, max, multiline, add) {
  if (typeof value !== 'string') { add(field, `${label}은 글자로 입력해 주세요.`); return null; }
  const text = multiline ? formBlock(value) : formLine(value);
  if (!text) { add(field, `${label}을 입력해 주세요.`); return null; }
  if ((multiline ? MULTI_LINE_BAD : SINGLE_LINE_BAD).test(text)) {
    add(field, multiline ? `${label}에 사용할 수 없는 제어 문자가 있습니다.` : `${label}은 한 줄로 입력해 주세요.`);
    return null;
  }
  if (textLength(text) > max) { add(field, `${label}은 ${max}자 이하로 입력해 주세요.`); return null; }
  return text;
}
function formPersonalityExamples(value, limits, add) {
  const field = 'personalityExamples';
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) { add(field, '말투 예시는 질문과 답변을 짝지은 목록으로 입력해 주세요.'); return []; }
  if (value.length > limits.examples) {
    add(field, `말투 예시는 ${limits.examples}쌍까지 넣을 수 있습니다. ${limits.examples + 1}행부터는 삭제해 주세요.`);
    return [];
  }
  const pairs = new Map();
  for (let index = 0; index < value.length; index++) {
    const item = value[index], label = `말투 예시 ${index + 1}행`;
    if (!profileExampleShape(item)) { add(field, `${label}에는 질문과 답변만 넣어 주세요.`); return []; }
    const user = formPersonalityText(item.user, field, `${label}의 질문`, limits.exampleUser, false, add);
    const reply = formPersonalityText(item.reply, field, `${label}의 답변`, limits.exampleReply, true, add);
    if (user === null || reply === null) return [];
    const pair = { user, reply }, key = JSON.stringify(pair);
    if (!pairs.has(key)) pairs.set(key, pair);
  }
  return [...pairs.values()];
}
function formPersonalityAvoid(value, limits, add) {
  const field = 'personalityAvoid';
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) { add(field, '피할 표현은 문구 목록으로 입력해 주세요.'); return []; }
  if (value.length > limits.avoid) {
    add(field, `피할 표현은 ${limits.avoid}개까지 넣을 수 있습니다. ${limits.avoid + 1}행부터는 삭제해 주세요.`);
    return [];
  }
  const items = new Set();
  for (let index = 0; index < value.length; index++) {
    const text = formPersonalityText(value[index], field, `피할 표현 ${index + 1}행`, limits.avoidItem, false, add);
    if (text === null) return [];
    items.add(text);
  }
  return [...items];
}

/** Editable form fields from a saved body (or an empty new Agent). */
export function profileFormFromBody(body = null) {
  // The editor can select initials or emoji but not photos. Keep the original
  // image reference separately so unrelated edits cannot replace it.
  const image = body?.avatar?.kind === 'image' ? copyProfileFormField(body.avatar) : null;
  const avatar = image ? null : publicProfileAvatar(body?.avatar);
  const tone = PROFILE_TONE_OPTIONS.some(option => option.value === body?.personality?.tone) ? body.personality.tone : 'plain';
  return {
    name: typeof body?.name === 'string' ? body.name : '',
    avatarKind: image ? 'image' : avatar?.kind || 'initial',
    avatarValue: image ? (typeof image.value === 'string' ? image.value : '') : avatar?.value || '',
    avatarColor: image ? (image.color === undefined ? PROFILE_AVATAR_PALETTE[0] : image.color) : avatar?.color || PROFILE_AVATAR_PALETTE[0],
    ...(image ? { avatarImage: image } : {}),
    role: typeof body?.role === 'string' ? body.role : '', tone,
    traits: Array.isArray(body?.personality?.traits) ? body.personality.traits.filter(item => typeof item === 'string') : [],
    speechNotes: typeof body?.personality?.speechNotes === 'string' ? body.personality.speechNotes : '',
    // Preserve the established form keys, absence and every row for validation.
    ...(Object.hasOwn(body?.personality ?? {}, 'examples') ? { personalityExamples: copyProfileFormField(body.personality.examples) } : {}),
    ...(Object.hasOwn(body?.personality ?? {}, 'avoid') ? { personalityAvoid: copyProfileFormField(body.personality.avoid) } : {}),
    expertise: Array.isArray(body?.expertise) ? body.expertise.filter(item => typeof item === 'string') : [],
    instructions: typeof body?.instructions === 'string' ? body.instructions : '',
    toolPreferences: Array.isArray(body?.toolPreferences) ? body.toolPreferences.filter(item => typeof item === 'string') : [],
    model: body?.model && typeof body.model === 'object' ? copy(body.model) : null,
    // A revision saved before AGENT-04 has no toolCeiling key: the switch starts off.
    // The picks stay when the switch is turned off and on again.
    toolCeilingOn: !!publicToolCeiling(body?.toolCeiling),
    toolCeiling: publicToolCeiling(body?.toolCeiling) || openToolCeiling(),
    // Round i (L65): an Agent that already has an owner keeps it through every edit; a body without one adds no key.
    ...(typeof body?.owner === 'string' && body.owner ? { owner: body.owner } : {}),
  };
}

/**
 * AGENT-02 [예시로 채우기]: a starting draft for the three blanks a new Agent
 * needs first. Only blanks are filled, so typed text is never replaced, and
 * nothing is saved or activated: `patch` is for the caller to put on the form.
 */
export function profileExampleFill(form = {}) {
  const label = '예시로 채우기';
  const patch = {}, filled = [];
  if (!formLine(form?.name)) { patch.name = '자료 정리 담당'; filled.push('담당자 이름'); }
  if (!formList(form?.expertise).length) { patch.expertise = ['회의 자료 요점 정리', '주간 보고 초안 쓰기']; filled.push('맡길 일'); }
  if (!formBlock(form?.speechNotes)) { patch.speechNotes = '결론을 먼저 말하고 근거는 짧게 덧붙입니다.'; filled.push('말투 메모'); }
  if (!filled.length) return { label, disabled: true, patch, filled, notice: null, note: '담당자 이름·맡길 일·말투 메모가 이미 채워져 있습니다.' };
  return { label, disabled: false, patch, filled,
    note: '빈칸에만 본보기를 넣습니다. [초안 저장]을 누르기 전에는 저장되지 않습니다.',
    notice: `예시를 채웠습니다: ${filled.join(' · ')}. 고친 뒤 [초안 저장]을 눌러야 저장됩니다.` };
}

/** Korean field errors as {field, message} records, plus the request body when valid. */
export function validateProfileForm(form = {}) {
  const limits = PROFILE_FORM_LIMITS;
  const errors = [];
  const add = (field, message) => { if (!errors.some(error => error.field === field)) errors.push({ field, message }); };
  const name = formLine(form.name);
  if (!name) add('name', '담당자 이름을 입력해 주세요.');
  else if (SINGLE_LINE_BAD.test(name)) add('name', '담당자 이름은 한 줄로 입력해 주세요.');
  else if (textLength(name) > limits.name) add('name', `담당자 이름은 ${limits.name}자 이하로 입력해 주세요.`);
  const image = form.avatarKind === 'image' ? profileImageReference(form.avatarImage) : null;
  if (form.avatarKind === 'image' && !image) add('avatar', '저장된 아바타 사진을 확인할 수 없습니다. 다시 선택해 주세요.');
  if (form.avatarKind === 'image' && typeof form.avatarValue !== 'string') add('avatar', '이니셜은 글자나 숫자 1~2자로 넣어 주세요.');
  // Editing the photo's fallback initial or color does not replace the photo.
  // Only an explicit selection of the initial or emoji kind does so.
  const kind = form.avatarKind === 'emoji' ? 'emoji' : form.avatarKind === 'image' ? 'image' : 'initial';
  let avatarValue = formLine(form.avatarValue);
  if (!avatarValue && (kind === 'initial' || kind === 'image') && name) {
    const first = graphemesOf(name)[0] || '';
    avatarValue = isInitial(first) ? first.toUpperCase() : '';
  }
  if (avatarValue && kind === 'emoji' && !isOneEmoji(avatarValue)) add('avatar', '아바타 이모지는 하나만 넣어 주세요.');
  if ((kind === 'image' || (kind === 'initial' && avatarValue)) && !isInitial(avatarValue)) add('avatar', '이니셜은 글자나 숫자 1~2자로 넣어 주세요.');
  const color = typeof form.avatarColor === 'string' ? form.avatarColor.toLowerCase() : '';
  if (!PROFILE_AVATAR_PALETTE.includes(color)) add('avatarColor', '아바타 색은 준비된 6가지 중에서 골라 주세요.');
  const role = formLine(form.role);
  if (SINGLE_LINE_BAD.test(role) || textLength(role) > limits.role) add('role', `역할은 한 줄, ${limits.role}자 이하로 적어 주세요.`);
  const tone = PROFILE_TONE_OPTIONS.some(option => option.value === form.tone) ? form.tone : null;
  if (!tone) add('tone', '말투를 다시 골라 주세요.');
  const traits = formList(form.traits);
  if (traits.length > limits.traits) add('traits', `성격 특징은 ${limits.traits}개까지 넣을 수 있습니다.`);
  else if (traits.some(item => SINGLE_LINE_BAD.test(item) || textLength(item) > limits.traitLength)) add('traits', `성격 특징 하나는 한 줄, ${limits.traitLength}자 이하로 적어 주세요.`);
  const speechNotes = formBlock(form.speechNotes);
  if (MULTI_LINE_BAD.test(speechNotes) || textLength(speechNotes) > limits.speechNotes) add('speechNotes', `말투 메모는 ${limits.speechNotes}자 이하로 적어 주세요.`);
  const examples = formPersonalityExamples(Object.hasOwn(form, 'personalityExamples') ? form.personalityExamples : undefined, limits, add);
  const avoid = formPersonalityAvoid(Object.hasOwn(form, 'personalityAvoid') ? form.personalityAvoid : undefined, limits, add);
  const expertise = formList(form.expertise);
  if (expertise.length > limits.expertise) add('expertise', `맡길 일은 ${limits.expertise}개까지 넣을 수 있습니다.`);
  else if (expertise.some(item => SINGLE_LINE_BAD.test(item) || textLength(item) > limits.expertiseLength)) add('expertise', `맡길 일 하나는 한 줄, ${limits.expertiseLength}자 이하로 적어 주세요.`);
  const instructions = formBlock(form.instructions);
  if (MULTI_LINE_BAD.test(instructions) || textLength(instructions) > limits.instructions) add('instructions', `지침은 ${limits.instructions}자 이하로 적어 주세요.`);
  const toolPreferences = formList(form.toolPreferences);
  if (toolPreferences.length > limits.toolPreferences) add('toolPreferences', `선호 도구는 ${limits.toolPreferences}개까지 넣을 수 있습니다.`);
  else if (toolPreferences.some(item => !TOOL_NAME.test(item) || item.length > limits.toolLength)) add('toolPreferences', '선호 도구 이름은 영문·숫자와 _ . : - 만 쓸 수 있습니다.');
  // Switch off sends null (no ceiling, today's behavior); on sends all five keys.
  const toolCeiling = form.toolCeilingOn === true ? publicToolCeiling(form.toolCeiling) : null;
  if (form.toolCeilingOn === true && !toolCeiling) add('toolCeiling', '쓸 수 있는 도구를 다시 골라 주세요.');
  // Round i (L65): one-line owner. Absent or empty adds no key, so a body without an owner is unchanged.
  const owner = formLine(form.owner);
  if (owner && (SINGLE_LINE_BAD.test(owner) || textLength(owner) > PROFILE_OWNER_LIMIT)) add('owner', `소유는 한 줄, ${PROFILE_OWNER_LIMIT}자 이하로 적어 주세요.`);
  if (errors.length) return { ok: false, errors, body: null };
  return { ok: true, errors, body: {
    name, avatar: avatarValue ? { kind, value: avatarValue, color, ...(kind === 'image' ? { assetId: image.assetId } : {}) } : null, role,
    personality: { tone, traits, speechNotes,
      ...(examples.length ? { examples } : {}),
      ...(avoid.length ? { avoid } : {}),
    }, expertise, instructions, toolPreferences,
    model: form.model && typeof form.model === 'object' ? copy(form.model) : null,
    toolCeiling,
    ...(owner ? { owner } : {}),
  } };
}

/**
 * AGENT-08 (D-S1·D-A4): which subscription engine answers for this Agent.
 * '정하지 않음' saves model null (the room's pick or the recent engine). A
 * new engine drops the old engine's model, so the engine's own default runs;
 * the same engine keeps the saved model and effort.
 */
export const PROFILE_ENGINE_OPTIONS = Object.freeze([
  { value: 'none', label: '정하지 않음' }, { value: 'codex', label: 'Codex' }, { value: 'claude', label: 'Claude' },
]);
// EGDESK_BOARD_MULTI_COLLAB (default off): an Agent may also answer with Antigravity, always with its one shared login (no account to pick) and without an effort.
// The helpers below know it only when their caller passes boardMultiCollab: true.
const PROFILE_ENGINE_OPTIONS_COLLAB = Object.freeze([...PROFILE_ENGINE_OPTIONS, Object.freeze({ value: 'antigravity', label: ANTIGRAVITY_UI_TEXT.label })]);
export function profileEngineOptions({ boardMultiCollab = false, antigravityAvailable = false } = {}) {
  return boardMultiCollab === true && antigravityAvailable === true ? PROFILE_ENGINE_OPTIONS_COLLAB : PROFILE_ENGINE_OPTIONS;
}
const PROFILE_ENGINE_LABELS = [['codex', 'Codex'], ['claude', 'Claude'], ['antigravity', ANTIGRAVITY_UI_TEXT.label]];
const profileEngineKnown = (engine, boardMultiCollab) => engine === 'codex' || engine === 'claude' || (boardMultiCollab === true && engine === 'antigravity');
export function profileFormEngine(form, { boardMultiCollab = false } = {}) {
  const engine = form?.model?.engine;
  return profileEngineKnown(engine, boardMultiCollab) ? engine : 'none';
}
export function applyProfileFormEngine(form, engine, { boardMultiCollab = false } = {}) {
  if (!profileEngineKnown(engine, boardMultiCollab)) return { ...form, model: null };
  if (profileFormEngine(form, { boardMultiCollab }) === engine) return { ...form, model: copy(form.model) };
  return { ...form, model: { engine, modelId: null, effort: null } };
}
/** Agent editor projection only. Catalog refreshes never write a draft. */
export function profileModelFormView(form, { engines = null, connected = false, boardMultiCollab = false } = {}) {
  const engine = profileFormEngine(form, { boardMultiCollab });
  if (engine === 'none') return null;
  const model = form.model;
  const accountFixed = engine === 'antigravity';
  const profileId = accountFixed ? null : model.engineProfileId || null;
  const row = connected ? engineRows(engines).find(entry => entry.id === engine) : null;
  const seen = new Set();
  const profiles = (Array.isArray(row?.profiles) ? row.profiles : []).filter(profile =>
    typeof profile?.id === 'string' && /^(codex|claude)-[a-z0-9]{1,40}$/.test(profile.id)
    && profile.id.startsWith(`${engine}-`) && !seen.has(profile.id) && seen.add(profile.id));
  const selected = profiles.find(profile => profile.id === profileId);
  const active = profiles.filter(profile => profile.active === true);
  const slot = profileId ? selected : active.length === 1 ? active[0] : null;
  // The engine-level list belongs to the active account, never another slot.
  const activeCatalog = !profileId || active.length === 1 && selected === active[0] ? row?.models : null;
  const catalog = slot?.status === 'notYet' ? null : Array.isArray(slot?.models) ? slot.models
    : profileId && slot?.owned && Object.hasOwn(slot, 'models') ? null : activeCatalog;
  const models = chatModelCatalog([{ id: engine, models: catalog }], engine);
  const modelId = model.modelId || null;
  const chosenModel = models?.find(item => item.id === modelId);
  // Agent bodies require an explicit model for effort, and support only the schema's tokens.
  const efforts = (chosenModel?.supportedEfforts || []).filter(value => lookup(EFFORT_LABELS, value));
  return {
    engine, profileId, accountAuth: selected?.auth?.status || null,
    accountState: !profileId ? 'inherit' : selected?.status === 'notYet' ? 'unavailable' : selected ? 'selected'
      : profiles.length ? 'missing' : connected ? 'loading' : 'offline',
    accounts: profiles.filter(profile => profile.status !== 'notYet').map(profile => ({ value: profile.id,
      label: `${modelName(profile.label, profile.id)} · ${profile.owned === true ? 'EG-Desk 전용' : '공유 로그인'}` })),
    accountListReady: profiles.length > 0,
    modelId, models: (models || []).map(item => ({ value: item.id, label: item.displayName })),
    modelState: !modelId ? 'default' : chosenModel ? 'selected' : Array.isArray(catalog) ? 'unavailable' : 'unknown',
    effort: accountFixed ? null : model.effort || null,
    efforts: accountFixed ? [] : efforts.map(value => ({ value, label: chatEffortLabel(value, efforts) })),
    ...(accountFixed && { accountFixed }),
  };
}

/** Apply an offered pick. null explicitly inherits/resets; undefined is not a pick. */
export function applyProfileModelFormPick(form, field, value, context) {
  const view = profileModelFormView(form, context);
  if (!view || (view.accountFixed && field !== 'modelId')) return form;
  const model = { ...form.model };
  if (field === 'engineProfileId' && (value === null || view.accounts.some(option => option.value === value))) {
    if (value === null) delete model.engineProfileId;
    else model.engineProfileId = value;
    // Keep model/effort on account changes; mark them if the new list cannot verify them.
  } else if (field === 'modelId' && (value === null || view.models.some(option => option.value === value))) {
    if (view.modelId === value) return form;
    model.modelId = value;
    if (!profileModelFormView({ model }, context).efforts.some(option => option.value === model.effort)) model.effort = null;
  } else if (field === 'effort' && (value === null || view.efforts.some(option => option.value === value))) {
    model.effort = value;
  } else return form;
  return { ...form, model };
}
/** The note under the engine choice: the engine's last reported readiness, from the bridge's engines[] (Settings projection). */
export function profileEngineNote(form, { engines = null, auth = null, connected = true, boardMultiCollab = false } = {}) {
  const engine = profileFormEngine(form, { boardMultiCollab });
  if (engine === 'none') return { engine, ready: null, text: '방에서 고른 엔진이나 최근에 쓴 엔진으로 답합니다.', modelText: null };
  const modelId = typeof form?.model?.modelId === 'string' && form.model.modelId ? form.model.modelId : null;
  const modelText = modelId ? `모델: ${modelId}` : `모델: ${lookup(PROFILE_ENGINE_LABELS, engine)} 기본 모델`;
  const lead = '새 대화는 이 엔진으로 답하고, 이미 시작한 대화는 원래 엔진을 유지합니다.';
  if (connected !== true) return { engine, ready: null, modelText, text: `${lead} EG-Desk에 연결되지 않아 엔진 상태는 확인할 수 없습니다.` };
  if (engine === 'antigravity') {
    const row = chatEngineChoices(engines, auth).find(entry => entry.id === engine), view = antigravitySettingsView(engines, { connected: true });
    const ready = !!row?.selectable && view?.engineStatus === 'ready' && view.authStatus !== 'signedOut';
    return { engine, ready, modelText, text: ready ? `${lead} Antigravity: 사용 가능`
      : `${lead} Antigravity: ${[row?.note || '연결 안 됨', view?.authText].filter(Boolean).join(' · ')}. 준비되기 전에는 이 Agent의 새 대화가 시작 전에 멈춥니다.` };
  }
  if (form.model.engineProfileId) {
    const { accountState, accountAuth } = profileModelFormView(form, { engines, connected });
    const ready = accountState === 'missing' || accountState === 'unavailable' || accountAuth === 'signedOut' ? false
      : accountAuth === 'signedIn' ? true : null;
    return { engine, ready, modelText, text: `${lead} ${ready === true ? '지정 계정: 로그인됨.'
      : accountAuth === 'signedOut' ? '지정 계정: 계정 설정에서 공식 로그인을 마쳐 주세요.' : ''}`.trim() };
  }
  const choice = chatEngineChoices(engines, auth).find(row => row.id === engine) || null;
  if (engine === 'codex') return { engine, ready: !!auth?.isLoggedIn, modelText, text: `${lead} Codex: ${choice?.note || COMMON_STATUS_COPY.loginRequired}` };
  const claude = claudeSettingsView(engines, { connected: true });
  const ready = !!choice?.selectable && claude.engineStatus === 'ready' && claude.authStatus === 'signedIn';
  return { engine, ready, modelText, text: ready ? `${lead} Claude: 사용 가능` :
    `${lead} Claude: ${choice?.note || '연결 안 됨'} · ${claude.authText}. 준비되기 전에는 이 Agent의 새 대화가 시작 전에 멈춥니다.` };
}

/**
 * AGENT-02 사용 준비: what a saved body still leaves empty. It never blocks
 * 사용 시작; the list names the gaps and the missing count goes beside it.
 */
export function profileReadinessView(body) {
  const saved = body && typeof body === 'object' ? body : {};
  const items = [
    { key: 'name', label: '담당자 이름', done: !!formLine(saved.name), missingText: '비어 있음' },
    { key: 'avatar', label: '아바타', done: !!publicProfileAvatar(saved.avatar), missingText: '정하지 않음' },
    { key: 'role', label: '역할 한 줄', done: !!formLine(saved.role), missingText: '비어 있음' },
    { key: 'expertise', label: '맡길 일', done: formList(saved.expertise).length > 0, missingText: '비어 있음' },
    { key: 'instructions', label: '지침', done: !!formBlock(saved.instructions), missingText: '비어 있음' },
  ].map(({ missingText, ...item }) => ({ ...item, state: item.done ? '채움' : missingText }));
  const missing = items.filter(item => !item.done).length;
  const ceiling = publicToolCeiling(saved.toolCeiling);
  return { items, missing, ready: missing === 0,
    title: missing ? `사용 준비 · 빠진 항목 ${missing}개` : '사용할 준비가 됐습니다',
    countText: missing ? `빠진 항목 ${missing}개` : null,
    tools: ceiling ? toolCeilingSummary(ceiling) : TOOL_CEILING_OFF_TEXT };
}

/**
 * AGENT-05: the '[···] Agent 작업 중' bubble at the end of the conversation.
 * Shown only while the run is busy and the bridge can say so; it carries no
 * thought text. A run held on 대표님 names what it waits for instead.
 */
export function agentWorkingView(run, { connected = true } = {}) {
  if (!isRunBusy(run) || (!connected && run?.engine !== 'antigravity' && run?.engineId !== 'antigravity') || run.stopUnconfirmed) return null;
  if (run.pendingApprovals?.some(item => !item.stale)) return { state: 'approval', text: '승인을 기다리는 중' };
  if (pendingUserInputCount(run)) return { state: 'question', text: '답변을 기다리는 중' };
  if (run.stopPending || run.stopRequested || run.status === 'stopping') return { state: 'stopping', text: '중지하는 중' };
  // CU-01: while a computer-control call is in progress the bubble says so.
  if (publicComputerUse(run.computerUse)?.active) return { state: 'computer', text: COMPUTER_USE_ACTIVE_TEXT };
  return { state: 'working', text: 'Agent 작업 중' };
}

// Provider item IDs are turn-local. Two members can use the same ID and even the same words.
export const answerPeekKey = message => JSON.stringify([message.id, message.conversationId || null, message.runId || null, message.boardMemberProfileId || null]);
export function answerForPeek(messages, peek) {
  const matches = messages.filter(row => row.role === 'assistant' && row.id === peek.messageId && (!peek.answerKey || answerPeekKey(row) === peek.answerKey));
  return matches.length === 1 ? matches[0] : null;
}

/**
 * CHAT-07: what the profile peek shows for an answer's author. `profile` is
 * the matching DM Agent; `detail` is its opt-in profile read. Board peeks
 * use only the recorded author and that ID's public catalog role, not the Lead's settings.
 */
export function agentPeekView({ author = 'Agent', authorAvatar = null, profile = null, detail = null, detailStatus = 'idle',
  modelText = '', boardTitle = '', threadType = 'dm', recordedOnly = false, boardMemberProfileId = null, memberSummary = null } = {}) {
  const board = `${boardTitle || 'EG-Desk'}${threadType === 'group' ? ' · 보드 스레드' : ' · 지금 열린 보드'}`;
  const base = { model: modelText || COMMON_STATUS_COPY.unknown, board, profileId: null, loading: false, note: null, expertiseEmpty: '정하지 않음' };
  if (threadType === 'group' || recordedOnly) {
    // A Board answer identifies its author, not the room's current Lead/settings. Profile details are opt-in.
    const profileId = isProfileId(boardMemberProfileId) ? boardMemberProfileId : null;
    return { compact: true, name: author || 'Agent', avatar: displayProfileAvatar(authorAvatar), profileId,
      role: profileId && memberSummary?.id === profileId ? formLine(memberSummary.role) || '이 답변의 작성자' : '이 답변의 작성자', loading: false };
  }
  if (!profile) {
    return { ...base, name: author || 'Agent', avatar: displayProfileAvatar(authorAvatar), role: ['Claude', 'Codex'].includes(author) ? `기본 ${author} 대화 · 따로 정한 Agent 없음` : '이 답변의 작성자',
      tone: '정하지 않음', expertise: [], tools: '제한 없음' };
  }
  const name = profile.name || author || 'Agent';
  const note = author && author !== name ? `이 답변을 보낸 당시 이름: ${author}` : null;
  if (profile.server !== true) {
    return { ...base, name, avatar: displayProfileAvatar(profile.avatar) || displayProfileAvatar(authorAvatar), role: profile.summary || profile.role || '역할 미설정',
      tone: '정하지 않음', expertise: [], tools: '제한 없음', note };
  }
  const body = detail?.active?.body || null;
  const pending = !body && detailStatus === 'loading' ? COMMON_STATUS_COPY.loading : !body ? '확인하지 못했습니다' : null;
  const tone = body ? PROFILE_TONE_OPTIONS.find(option => option.value === body.personality?.tone)?.label || '담백' : null;
  const traits = body ? formList(body.personality?.traits).slice(0, 3) : [];
  return { ...base, name, avatar: displayProfileAvatar(body?.avatar) || displayProfileAvatar(profile.avatar) || displayProfileAvatar(authorAvatar),
    role: formLine(body?.role) || profile.role || '역할 미설정', profileId: profile.id, loading: !!pending && detailStatus === 'loading', note,
    tone: pending || [tone, traits.join(', ')].filter(Boolean).join(' · '),
    expertise: body ? formList(body.expertise) : [],
    expertiseEmpty: pending || '정하지 않음',
    tools: pending || toolCeilingSummary(body.toolCeiling) };
}

/** Saved Agent model values, independent of live account availability. */
export function profileModelSummary(model, { includeInheritedAccount = true, boardMultiCollab = false } = {}) {
  if (model == null) return '방 설정 따르기';
  if (!profileEngineKnown(model.engine, boardMultiCollab)) return COMMON_STATUS_COPY.unknown;
  const engine = lookup(PROFILE_ENGINE_LABELS, model.engine);
  if (model.engine === 'antigravity') {
    return [typeof model.modelId === 'string' ? (includeInheritedAccount ? `${engine} · ${model.modelId}` : model.modelId) : `${engine} 기본 모델`, includeInheritedAccount ? '기본 계정' : null].filter(Boolean).join(' · ');
  }
  return [typeof model.modelId === 'string' ? (includeInheritedAccount ? `${engine} · ${model.modelId}` : model.modelId) : `${engine} 기본 모델`,
    typeof model.engineProfileId === 'string' ? `지정 계정: ${model.engineProfileId}` : includeInheritedAccount ? '기본 계정 따르기' : null,
    typeof model.effort === 'string' ? `추론 강도: ${chatEffortLabel(model.effort)}` : null].filter(Boolean).join(' · ');
}

const PROFILE_DIFF_LABELS = [['name', '담당자 이름'], ['avatar', '아바타'], ['role', '역할'], ['personality.tone', '말투'],
  ['personality.traits', '성격 특징'], ['personality.speechNotes', '말투 메모'],
  ['personality.examples', '말투 예시'], ['personality.avoid', '피할 표현'], ['expertise', '맡길 일'],
  ['instructions', '지침'], ['toolPreferences', '선호 도구'], ['model', '실행 모델'], ['toolCeiling', '쓸 수 있는 도구'], ['owner', '소유']];
function diffValueText(field, value, boardMultiCollab = false) {
  if (field === 'toolCeiling') return toolCeilingFullText(value);
  if (value === null || value === undefined) return '없음';
  if (field === 'personality.examples') {
    if (!Array.isArray(value)) return COMMON_STATUS_COPY.unknown;
    return value.length ? Array.from(value, (pair, index) => profileExampleShape(pair) && typeof pair.user === 'string' && typeof pair.reply === 'string'
      ? `${index + 1}. 질문: ${pair.user}\n답변: ${pair.reply}` : `${index + 1}. ${COMMON_STATUS_COPY.unknown}`).join('\n\n') : '없음';
  }
  if (field === 'personality.avoid') {
    if (!Array.isArray(value)) return COMMON_STATUS_COPY.unknown;
    return value.length ? Array.from(value, item => typeof item === 'string' ? item : COMMON_STATUS_COPY.unknown).join(', ') : '없음';
  }
  if (field === 'personality.tone') return PROFILE_TONE_OPTIONS.find(option => option.value === value)?.label || COMMON_STATUS_COPY.unknown;
  if (field === 'avatar') return value?.kind === 'emoji' ? `이모지 ${value.value}` : `이니셜 ${value?.value ?? ''}`;
  if (field === 'model') return profileModelSummary(value, { includeInheritedAccount: false, boardMultiCollab });
  if (Array.isArray(value)) return value.length ? value.join(', ') : '없음';
  const text = String(value);
  return text ? (text.length > 300 ? `${text.slice(0, 300)}…` : text) : '비어 있음';
}
/** Rows for GET /profiles/:id/diff changes; unknown fields are skipped. */
export function profileDiffRows(changes, { boardMultiCollab = false } = {}) {
  return (Array.isArray(changes) ? changes : []).flatMap(change => {
    const label = lookup(PROFILE_DIFF_LABELS, change?.field);
    return label ? [{ field: change.field, label, before: diffValueText(change.field, change.before, boardMultiCollab), after: diffValueText(change.field, change.after, boardMultiCollab) }] : [];
  });
}

/** Korean text for a failed /profiles request; server messages stay internal. */
export function profileRequestErrorText(error) {
  const code = error?.code;
  if (code === 'PROFILE_REVISION_CONFLICT') return PROFILE_CONFLICT_TEXT;
  if (code === 'PROFILE_LIFECYCLE_CONFLICT') return '지금 상태에서는 할 수 없는 작업입니다. 최신 상태를 불러왔습니다.';
  if (code === 'PROFILE_LIMIT') return 'Agent를 더 만들 수 없습니다. 쓰지 않는 Agent를 삭제한 뒤 다시 시도해 주세요.';
  if (code === 'PROFILE_REVISION_LIMIT') return '이 Agent는 버전을 더 저장할 수 없습니다.';
  if (code === 'INVALID_PROFILE' || code === 'PROFILE_HTTP_INPUT') return '입력 내용을 저장할 수 없습니다. 항목을 확인해 주세요.';
  if (code === 'PROFILE_NOT_FOUND' || code === 'PROFILE_REVISION_NOT_FOUND') return '이 Agent 또는 버전을 찾을 수 없습니다. 목록을 다시 불러왔습니다.';
  if (code === 'PROFILE_STORE_UNAVAILABLE' || code === 'PROFILE_ROUTE_NOT_FOUND' || code === 'PROFILE_LOOPBACK_REQUIRED' || !error?.status || error.status === 404 || error.status === 503) {
    return 'Agent 저장소에 연결하지 못했습니다. Codex 연결을 확인한 뒤 다시 시도해 주세요.';
  }
  return '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
}
// Round k 2nd lane (L83): the bridge's PROFILE_CEILING_UNSUPPORTED reached the screen in English (a proposal awaiting approval).
export const PROFILE_CEILING_UNSUPPORTED_TEXT = '이 AI 엔진은 이 Agent의 도구 한도를 걸 수 없어 보내지 않았습니다. Agent의 도구 한도를 바꾸거나 Codex 엔진으로 보내 주세요.';
// EGDESK_AGENT_PROJECTS: a conversation without a folder only reads, and Antigravity cannot be held to that yet. The bridge answers this code only then, never for the limits of the Agent itself.
export const AGENT_PROJECT_FOLDERLESS_ENGINE_TEXT = '폴더가 없는 대화는 아직 Antigravity로 보낼 수 없습니다. 폴더를 잇거나 Codex·Claude로 보내 주세요.';
/** Korean text for /chat/send profile failures (runtime runProfile codes). */
export function profileSendErrorText(code) {
  if (code === 'PROFILE_CEILING_UNSUPPORTED') return PROFILE_CEILING_UNSUPPORTED_TEXT;
  if (code === 'AGENT_PROJECT_FOLDERLESS_ENGINE_UNSUPPORTED') return AGENT_PROJECT_FOLDERLESS_ENGINE_TEXT;
  if (code === 'PROFILE_NOT_RUNNABLE') return '이 대화방의 Agent는 지금 사용 중이 아닙니다. 설정에서 사용을 시작하거나 다른 Agent를 골라 주세요.';
  if (code === 'PROFILE_NOT_FOUND') return '이 대화방의 Agent를 찾을 수 없습니다. 다른 Agent를 골라 주세요.';
  if (code === 'PROFILE_REVISION_NOT_FOUND') return '이 Agent의 해당 버전을 찾을 수 없습니다. 설정을 다시 불러온 뒤 보내 주세요.';
  if (code === 'INVALID_PROFILE') return 'Agent 설정을 확인하지 못해 보내지 않았습니다. 잠시 뒤 다시 보내거나 다른 Agent를 골라 주세요.';
  if (code === 'PROFILE_STORE_UNAVAILABLE') return 'Agent 저장소를 열 수 없어 보내지 않았습니다. 잠시 뒤 다시 보내거나 기본 Codex로 바꿔 주세요.';
  return null;
}

// ChatGPT plan and usage (helper contract: auth.planType, auth.rateLimits, auth.usage).
const PLAN_LABELS = [['free', '무료'], ['go', 'Go'], ['plus', 'Plus'], ['pro', 'Pro'], ['prolite', 'Pro Lite'], ['promax', 'Pro Max'],
  ['team', 'Team'], ['self_serve_business_prolite', 'Business'], ['self_serve_business_usage_based', 'Business 사용량제'],
  ['business', 'Business'], ['ent26', 'Enterprise'], ['enterprise_cbp_automation', 'Enterprise'],
  ['enterprise_cbp_usage_based', 'Enterprise 사용량제'], ['enterprise', 'Enterprise'], ['edu', 'Edu'], ['edu_plus', 'Edu Plus'], ['edu_pro', 'Edu Pro']];
export const codexPlanLabel = planType => typeof planType === 'string' ? lookup(PLAN_LABELS, planType) : null;

// AI engines (helper contract: /v1/state engines[] {id, label, status, version, capabilities};
// chat.event carries engineId, and older bridges only provider:'codex').
export const DEFAULT_CHAT_ENGINE_ID = 'codex';
const isEngineId = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
const engineRows = engines => (Array.isArray(engines) ? engines : []).filter(row => isEngineId(row?.id));
const ENGINE_STATUS_TEXT = [['ready', '사용 가능'], ['starting', '준비 중'], ['offline', '연결 끊김'], ['notInstalled', '설치 안 됨'],
  ['versionUnsupported', '지원하지 않는 버전'], ['loginRequired', COMMON_STATUS_COPY.loginRequired], ['decisionPending', '연결 방식 결정 대기'], ['disabled', '사용 중지됨']];
const RUNNABLE_ENGINE_STATUSES = ['ready', 'starting', 'offline', 'loginRequired'];
// The dot sits beside the current account or engine. A connected bridge alone cannot send a message.
export function chatConnectionIndicator(connection, engine, accountTone, error) {
  if (connection === 'reconnecting') return 'idle';
  if (connection !== 'online' || error) return 'error';
  if (accountTone === 'idle') return 'idle';
  return engine?.ready && accountTone === 'ok' ? 'ok' : 'error';
}

// Signed out, and the Codex program is missing or its process is down: signing in fixes neither, so nothing asks for a login.
const codexDownStatus = row => row?.installed === false || row?.status === 'notInstalled' ? 'notInstalled' : row?.status === 'offline' ? 'offline' : null;
export function codexDownView(engines, auth = null) {
  const down = auth?.isLoggedIn ? null : codexDownStatus(engineRows(engines).find(row => row.id === DEFAULT_CHAT_ENGINE_ID));
  return down === 'notInstalled' ? { text: 'Codex 설치 필요', sub: '이 컴퓨터에 Codex를 설치한 뒤 다시 확인해 주세요.' }
    : down ? { text: 'Codex 연결을 확인해 주세요', sub: null } : null;
}

/**
 * Settings is a passive projection of the bridge's public engines[] snapshot.
 * Authentication, engine availability and bridge connectivity are separate:
 * no status implies a subscription, quota, successful chat or Reader readiness.
 * Public rows do not contain a check time, so even a connected snapshot is
 * described as the last report, not as a freshly verified current account.
 */
const ENGINE_SETTINGS_STATUS_LABELS = {
  ready: '준비됨', starting: '준비 중', offline: '사용 상태 확인 안 됨',
  notInstalled: '설치되지 않음', versionUnsupported: '사용할 수 없음',
  loginRequired: '사용 전 인증 확인 필요', decisionPending: '연결 방식 확인 필요', disabled: '사용 중지됨',
};

function engineSettingsView(engines, engineId, { connected = false, nullWhenMissing = false } = {}) {
  const rows = engineRows(engines).filter(row => row.id === engineId);
  const row = rows.length === 1 ? rows[0] : null;
  if (nullWhenMissing && !row) return null;
  const profiles = (Array.isArray(row?.profiles) ? row.profiles : []).filter(profile => profile?.active === true);
  const reportedAuth = row?.installed === false || row?.status === 'notInstalled' || profiles.length !== 1
    ? null : profiles[0]?.auth?.status;
  const authStatus = reportedAuth === 'signedIn' || reportedAuth === 'signedOut' ? reportedAuth : 'unknown';
  // The existing first line introduces the source for the whole status block.
  const source = row ? '연결 프로그램의 마지막 보고 기준' : '연결 프로그램의 보고 확인 안 됨';
  const authLabel = authStatus === 'signedIn' ? '인증됨' : authStatus === 'signedOut' ? '인증 안 됨' : COMMON_STATUS_COPY.unknown;
  const authText = `${source} · 인증: ${authLabel}`;
  let engineStatus = row?.installed === false ? 'notInstalled'
    : Object.hasOwn(ENGINE_SETTINGS_STATUS_LABELS, row?.status) ? row.status : 'unknown';
  if (engineStatus === 'ready' && row?.statusReason) engineStatus = 'attention';
  const engineLabel = engineStatus === 'attention' ? '사용 전 확인 필요' : ENGINE_SETTINGS_STATUS_LABELS[engineStatus];
  const engineText = `엔진: ${engineLabel || COMMON_STATUS_COPY.unknown}`;
  const connectionText = connected === true ? null : 'EG-Desk에 연결되지 않아 현재 상태는 확인할 수 없습니다.';
  const version = row?.installed !== false && row?.status !== 'notInstalled' && typeof row?.version === 'string'
    && /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][0-9A-Za-z.-]{1,40})?$/.test(row.version) ? row.version : null;
  return { authStatus, authText, engineStatus, engineText, connectionText,
    versionText: version ? `버전 ${version}` : null };
}

export function claudeSettingsView(engines, { connected = false } = {}) {
  return engineSettingsView(engines, 'claude', { connected, nullWhenMissing: false });
}

export function antigravitySettingsView(engines, { connected = false } = {}) {
  return engineSettingsView(engines, 'antigravity', { connected, nullWhenMissing: true });
}

/** Engines whose chat events this screen admits: the bridge's engines[] and always Codex. */
export function knownChatEngineIds(engines) {
  return [...new Set([DEFAULT_CHAT_ENGINE_ID, ...engineRows(engines).map(row => row.id)])];
}
/** An envelope's engine: engineId, else the older provider field. */
export function chatEventEngineId(event) {
  if (event?.engineId !== undefined) return isEngineId(event.engineId) ? event.engineId : null;
  return isEngineId(event?.provider) ? event.provider : null;
}

/** What EG-Desk refused by itself while this answer was made, in one line; null when it refused nothing. */
export function refusedWorkText(run) {
  const notice = (Array.isArray(run?.activities) ? run.activities : []).find(row => row?.kind === 'hostNotice' && row.id === 'host:engine-refused');
  return notice?.title ? [notice.title, notice.detail?.text].filter(Boolean).join(': ') : null;
}

/** What an Antigravity conversation can do with the cards of the Desk. Only what the bridge reports as given (engines[].runtime.mcp) counts; it never has a tool that acts on a card. */
const antigravityDeskReach = row => row?.runtime?.mcp?.enabled !== true ? '책상의 카드를 읽거나 조작할 수 없습니다'
  : `책상의 카드를 읽을 수 있지만 조작할 수는 없습니다. ${row.runtime.mcp.live?.enabled === true ? '웹 카드의 글은 함께 보낸 카드만 읽습니다' : '웹 카드는 제목과 주소만 읽습니다'}`;

/**
 * Engine picker rows. Codex is always choosable and reads the live login, not
 * the engines[] snapshot; another engine is choosable only while it can run
 * turns, so Claude stays disabled with '연결 방식 결정 대기'.
 */
export function chatEngineChoices(engines, auth = null) {
  const rows = engineRows(engines);
  if (!rows.some(row => row.id === DEFAULT_CHAT_ENGINE_ID)) rows.unshift({ id: DEFAULT_CHAT_ENGINE_ID, label: 'Codex' });
  return [...new Map(rows.map(row => [row.id, row])).values()].map(row => {
    const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim().slice(0, 40) : row.id;
    const capabilities = Array.isArray(row.capabilities) ? row.capabilities.filter(name => typeof name === 'string') : [];
    if (row.id === DEFAULT_CHAT_ENGINE_ID) {
      const plan = auth?.isLoggedIn ? codexPlanLabel(auth.planType) : null;
      return { id: row.id, label, selectable: true, capabilities,
        account: auth?.isLoggedIn ? `ChatGPT${plan ? ` ${plan}` : ''}` : null,
        note: auth?.isLoggedIn ? '사용 가능' : lookup(ENGINE_STATUS_TEXT, codexDownStatus(row)) || COMMON_STATUS_COPY.loginRequired };
    }
    const status = lookup(ENGINE_STATUS_TEXT, row.status) ? row.status : 'offline';
    const text = lookup(ENGINE_STATUS_TEXT, status);
    return { id: row.id, label, selectable: RUNNABLE_ENGINE_STATUSES.includes(status), capabilities, account: null,
      note: text, ...(row.id === 'antigravity' && RUNNABLE_ENGINE_STATUSES.includes(status) ? { deskReach: antigravityDeskReach(row) } : {}) };
  });
}

/** A room is tied to its engine once it has a conversation, a held record, or any message (D3). */
export const chatThreadEngineLocked = thread => !!thread && (!!thread.conversationId || !!thread.retainedNativeBinding
  || (Array.isArray(thread.messages) && thread.messages.length > 0));
// The first words, drawn before their request exists: no engine has them yet, so they do not make this an older (Codex) room.
const firstWordsOnTheirWay = thread => !thread.conversationId && !thread.retainedNativeBinding
  && thread.messages.every(message => message?.role === 'user' && message.status === 'submitting' && !message.requestId);
/** Bridge-declared default engine when selectable, else Codex. */
export function defaultChatEngineId(engines) {
  const choices = chatEngineChoices(engines);
  const declared = engineRows(engines).find(row => row.isDefault === true)?.id;
  if (declared && choices.some(choice => choice.id === declared && choice.selectable)) return declared;
  return DEFAULT_CHAT_ENGINE_ID;
}

/**
 * The room's engine: its locked one (older rooms are Codex), else its pick,
 * else the engine its selected Agent saved (AGENT-08), else the app-wide
 * recent engine (D4), else the bridge's default engine. profileEngines maps a catalog profile id to its engine.
 */
export function chatThreadEngineId(thread, { recentEngineId = null, engines = null, profileEngines = null } = {}) {
  // An unavailable explicit choice still expresses intent; the server refuses it.
  if (isEngineId(thread?.engineId)) return thread.engineId;
  if (chatThreadEngineLocked(thread)) {
    if (!firstWordsOnTheirWay(thread)) return DEFAULT_CHAT_ENGINE_ID;
    if (isEngineId(thread.messages[0].engineId)) return thread.messages[0].engineId;
  }
  // The Agent's saved engine is intent too: an offline one is refused by the
  // server rather than answered by another engine; the room can still pick.
  const agentEngine = chatThreadAgentEngineId(thread, profileEngines);
  if (agentEngine) return agentEngine;
  const choices = chatEngineChoices(engines);
  return [thread?.engineId, recentEngineId, defaultChatEngineId(engines)].find(id => choices.some(choice => choice.id === id && choice.selectable)) || DEFAULT_CHAT_ENGINE_ID;
}

// Routing hints, never an owner grant. A recorded slot wins over today's active
// slot; source-site account/profile ids are intentionally not consulted here.
export function chatThreadEngineProfileId(thread, context = {}) {
  if (typeof thread?.engineProfileId === 'string' && thread.engineProfileId.trim()) return thread.engineProfileId;
  const engineId = chatThreadEngineId(thread, context);
  const profiles = engineRows(context.engines).find(row => row.id === engineId)?.profiles;
  const active = (Array.isArray(profiles) ? profiles : []).filter(profile => profile?.active === true && typeof profile.id === 'string' && profile.id !== 'unknown');
  return active.length === 1 ? active[0].id : engineId === 'codex' ? 'codex-default' : null;
}
export function chatContextRequestScope(thread, context = {}) {
  const scope = { engineId: chatThreadEngineId(thread, context), engineProfileId: chatThreadEngineProfileId(thread, context),
    clientThreadId: clientThreadBinding(thread), ...(thread?.conversationId ? { conversationId: thread.conversationId } : {}) };
  if (!scope.engineProfileId || !scope.clientThreadId) throw new Error('자료를 사용할 대화 연결을 확인하지 못했습니다. 초안은 유지됩니다.');
  return scope;
}
// Round k (L84, bridge EGDESK_CLAUDE_PUBLISH=on lists 'claude-publish'): a Claude room publishes results and briefings like a Codex room; off, none of it shows.
export const CLAUDE_PUBLISH_TOOLS = Object.freeze(['egdesk_publish_output', 'egdesk_publish_briefing', 'egdesk_publish_briefing_multi', 'egdesk_publish_briefing_regions']);
export function claudePublishAvailable(codex) { return Array.isArray(codex?.chatCapabilities) && codex.chatCapabilities.includes('claude-publish'); }
export function briefingCommentsSupported(engineId, codex) { return engineId === 'codex' || (engineId === 'claude' && claudePublishAvailable(codex)); }
// A Claude send with no attached source still asks for the publication grant, as a Codex send does (never on a legacy room whose tools predate it).
export function claudePublishSendWanted(thread, codex) { return claudePublishAvailable(codex) && (!thread?.conversationId || thread.contextToolsAvailable === true); }
export function supportsClaudeContext(descriptor, scope) {
  return descriptor?.contract === 'egdesk-context-b2' && descriptor.engineId === 'claude'
    && typeof descriptor.expectedContextScope === 'string' && descriptor.expectedContextScope.trim().length > 0 && descriptor.expectedContextScope.length <= 512
    && (!descriptor.engineProfileId || descriptor.engineProfileId === scope.engineProfileId)
    && descriptor.selectedAttachments === true && descriptor.immutableRead === true
    && (descriptor.nativeReader === false || descriptor.nativeReader === true && descriptor.largeReader === true
      && descriptor.reader?.ready === true && descriptor.reader.engineId === 'claude' && descriptor.reader.code === null)
    && Array.isArray(descriptor.tools)
    && (descriptor.tools.length === 2 || (descriptor.claudePublish === true && descriptor.tools.length === 2 + CLAUDE_PUBLISH_TOOLS.length && CLAUDE_PUBLISH_TOOLS.every(tool => descriptor.tools.includes(tool))))
    && ['egdesk_list_context', 'egdesk_read_source'].every(tool => descriptor.tools.includes(tool));
}
// Public identity is sufficient to invalidate local async work, not to confer
// ownership. Same slot + changed account is a change; billing/usage is not.
export function changedClaudeEngineProfiles(previous, next) {
  const rows = value => {
    const row = engineRows(value).find(item => item.id === 'claude');
    return new Map((Array.isArray(row?.profiles) ? row.profiles : []).map(profile => [profile.id,
      JSON.stringify([profile.active === true, row.status === 'ready' && !row.statusReason,
        profile.auth?.status, profile.auth?.method, identityText(profile.auth?.account).toLowerCase()])]));
  };
  const before = rows(previous), after = rows(next);
  return [...before.keys()].filter(id => before.get(id) !== after.get(id));
}

/** UI eligibility only. The helper remains authoritative for engine/account binding. */
export function chatThreadReadiness(thread, context = {}) {
  const engineId = chatThreadEngineId(thread, context);
  const auth = context.authStatus || context.auth;
  // L1 c18: a room on a non-default Codex engine profile is ready when that profile is signed in (the default sign-in is another account)
  const slotProfile = engineId === 'codex' ? codexSlotProfile(thread?.engineProfileId, context) : null;
  if (slotProfile) { const signedIn = slotProfile.auth?.status === 'signedIn';
    return { engineId, ready: signedIn && context.connected === true, reason: !signedIn ? 'Codex 연결 후 전송할 수 있습니다' : !context.connected ? 'Codex 연결을 확인해 주세요' : null }; }
  const down = engineId === 'codex' ? codexDownView(context.engines, auth) : null;
  if (down) return { engineId, ready: false, reason: down.text, down };
  if (engineId === 'codex') return { engineId, ready: !!auth?.isLoggedIn && context.connected === true,
    reason: !auth?.isLoggedIn ? 'Codex 연결 후 전송할 수 있습니다' : !context.connected ? 'Codex 연결을 확인해 주세요' : null };
  const row = engineRows(context.engines).find(entry => entry.id === engineId);
  const profiles = (Array.isArray(row?.profiles) ? row.profiles : []).filter(profile => profile?.active === true);
  const signedIn = profiles.length === 1 && typeof profiles[0].id === 'string' && profiles[0].id !== 'unknown'
    && profiles[0].auth?.status === 'signedIn'
    && (!thread?.engineProfileId || thread.engineProfileId === profiles[0].id);
  if (engineId === 'antigravity') {
    const ready = row?.status === 'ready' && signedIn && !row.statusReason;
    return { engineId, ready, reason: ready ? null : row?.status === 'loginRequired' || profiles[0]?.auth?.status === 'signedOut'
      ? ANTIGRAVITY_UI_TEXT.readinessLoginRequired : ANTIGRAVITY_UI_TEXT.readinessCheckConnection };
  }
  const ready = engineId === 'claude' && row?.status === 'ready' && signedIn && !row.statusReason;
  return { engineId, ready, reason: ready ? null : row?.status === 'loginRequired' || profiles[0]?.auth?.status === 'signedOut'
    ? 'Claude 로그인이 필요합니다' : row?.statusReason === 'CLAUDE_API_KEY_DETECTED'
      ? 'Claude 연결 설정을 확인해 주세요' : 'Claude 연결을 확인해 주세요' };
}

// A local receipt may be reused only while the same identifiable Claude CLI
// account occupies the same selected slot. This is a UI fence, not a grant:
// the Context service still verifies the durable account and room binding.
export function claudeInputReceiptOwner(thread, context = {}) {
  if (chatThreadEngineId(thread, context) !== 'claude' || !chatThreadReadiness(thread, context).ready) return null;
  const profileId = chatThreadEngineProfileId(thread, context);
  const row = engineRows(context.engines).find(entry => entry.id === 'claude');
  const profiles = (Array.isArray(row?.profiles) ? row.profiles : []).filter(profile => profile?.active === true && profile.id === profileId);
  const auth = profiles.length === 1 ? profiles[0].auth : null;
  const account = identityText(auth?.account).toLowerCase(), method = identityText(auth?.method);
  return account && method ? JSON.stringify([profileId, method, account]) : null;
}

// ReasoningEffort is a model-advertised string (SDK type: minimal|low|medium|high|xhigh).
// Without a model list the picker offers the common three; '기본' sends nothing so the model default applies.
export const CHAT_EFFORT_CHOICES = Object.freeze([
  Object.freeze({ value: null, label: '기본' }), Object.freeze({ value: 'low', label: '낮음' }),
  Object.freeze({ value: 'medium', label: '보통' }), Object.freeze({ value: 'high', label: '높음' })]);
export const chatEffortValue = value => CHAT_EFFORT_CHOICES.some(choice => choice.value && choice.value === value) ? value : null;
/** Effort choices only when the engine reports per-turn effort selection. */
export const chatEffortChoices = choice => choice?.capabilities?.includes('effortSelect.perTurn') ? CHAT_EFFORT_CHOICES : [];
/** Model line without a model list: only the default (with its verified name when reported). */
export function chatModelLabel(engineConfiguration) {
  const model = typeof engineConfiguration?.effectiveModel === 'string' ? engineConfiguration.effectiveModel.trim().slice(0, 80) : '';
  return model ? `기본 모델 · ${model}` : '기본 모델';
}

// The account's models (helper contract: engines[] row models: null | [{ id, displayName,
// isDefault, supportedEfforts, defaultEffort }], in /v1/state and SSE engine.status).
// null is unknown (signed out, not read yet, account just changed): the panel then
// shows '기본 모델' alone. An effort shows as a Korean word; a value this screen does
// not know reads '기타 강도 N', never the raw token.
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const EFFORT_TOKEN = /^[a-z][a-z0-9_-]{0,31}$/;
const MODEL_LIST_LIMIT = 50;
const EFFORT_LABELS = [['none', '없음'], ['minimal', '최소'], ['low', '낮음'], ['medium', '보통'], ['high', '높음'],
  ['xhigh', '매우 높음'], ['max', '최대'], ['ultra', '초고']];
const modelName = (value, id) => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim().slice(0, 80) : '') || id;

/** The engine's listed models in bridge order (unique ids, at most one default), or null when unknown. */
export function chatModelCatalog(engines, engineId = DEFAULT_CHAT_ENGINE_ID) {
  const row = engineRows(engines).find(entry => entry.id === engineId);
  if (!Array.isArray(row?.models)) return null;
  const models = [];
  for (const raw of row.models) {
    const id = typeof raw?.id === 'string' && MODEL_ID.test(raw.id) ? raw.id : null;
    if (!id || models.some(model => model.id === id)) continue;
    const supportedEfforts = [...new Set((Array.isArray(raw.supportedEfforts) ? raw.supportedEfforts : [])
      .filter(value => typeof value === 'string' && EFFORT_TOKEN.test(value)))].slice(0, 16);
    models.push({ id, displayName: modelName(raw.displayName, id), isDefault: raw.isDefault === true && !models.some(model => model.isDefault),
      supportedEfforts, defaultEffort: supportedEfforts.includes(raw.defaultEffort) ? raw.defaultEffort : null });
    if (models.length === MODEL_LIST_LIMIT) break;
  }
  return models.length ? models : null;
}

/** Korean word for an effort; an unknown value is numbered among the unknown ones of its model. */
export function chatEffortLabel(value, efforts = []) {
  if (value === 'persistent') return '지속모드';
  const known = lookup(EFFORT_LABELS, value);
  if (known) return known;
  const unknown = (Array.isArray(efforts) ? efforts : []).filter(effort => effort !== 'persistent' && !lookup(EFFORT_LABELS, effort));
  const index = unknown.indexOf(value);
  return `기타 강도 ${index >= 0 ? index + 1 : unknown.length + 1}`;
}

const ASTRA = 'gpt-6.3-astra';
export const PERSISTENT_RESELECT = '지속모드 또는 추론 강도를 다시 선택해 주세요. 확인 전에는 보내지 않습니다.';
// Only an opaque marker survives a Desk snapshot. Neither an account identity nor
// a live selection can be restored, copied to a branch, or inferred from effort.
const persistentPicks = new WeakMap();
const persistentOffers = new WeakMap();
// Debouncing login affects the display only. Bind the raw event to this window's
// protocol and catalog, not a process-wide slot id shared by other windows.
const catalogSignals = new WeakMap();
export function observePersistentCatalog(context, engines) {
  if (!context.chatProtocol) return;
  const pending = pendingDirectSlots.get(context.chatProtocol.requests);
  if (pending?.size) {
    const owners = ordinaryAgentOwners({ engines, authStatus: context.authStatus });
    for (const request of pending.values()) {
      const post = ordinaryAgentPosts.get(request);
      if (post && owners.get(post.slot) !== post.owners.get(post.slot)) post.awaitSnapshot = true;
    }
  }
  const held = chatEngineStatusHeld(context.engines, engines);
  catalogSignals.set(context.chatProtocol, {
    heldRow: held ? engineRows(context.engines).find(row => row.id === 'codex') : null,
    incoming: held ? engines : null,
  });
}
// run.started can accept the request before its HTTP response settles. Keep
// that interval separate from both the protocol status and the user's pick.
const pendingPersistentPosts = new WeakMap();
// The transport lock ends with HTTP. These weak associations survive both
// that cleanup and a revoked UI choice, without granting another send.
const firstAgentPosts = new WeakMap();
const firstAgentMarkers = new WeakMap();
const refusedAgentResets = new WeakMap();
const ordinaryAgentRuns = new WeakMap();
const ordinaryAgentDrafts = new WeakMap();
const ordinaryAgentPosts = new WeakMap();
// Until a direct room has evidence, a foreign snapshot/event must not
// occupy its first run key and prevent the real receipt from recovering.
const pendingDirectSlots = new WeakMap();
// The request owner may be the window, not the executor. Keep only unique,
// signed-in slot owners observable at dispatch, including for an Agent whose
// saved slot is not exposed in the profile catalog.
function ordinaryAgentOwners(context) {
  const rows = engineRows(context.engines).filter(row => row.id === 'codex');
  const owners = new Map();
  if (rows.length !== 1 || !Array.isArray(rows[0].profiles)) return owners;
  const profiles = rows[0].profiles;
  const signal = catalogSignals.get(context.chatProtocol);
  const held = signal?.heldRow === rows[0];
  const incoming = held ? engineRows(signal.incoming).filter(row => row.id === 'codex') : null;
  for (const profile of profiles) {
    const slot = profile?.id;
    if (!slot || profiles.filter(row => row?.id === slot).length !== 1 || profile.status !== 'available'
        || profile.auth?.status !== 'signedIn' || profile.auth.method !== 'chatgpt') continue;
    if (held) {
      const actual = Array.isArray(incoming[0]?.profiles) ? incoming[0].profiles.filter(row => row?.id === slot) : [];
      if (slot === CODEX_DEFAULT_PROFILE || incoming.length !== 1 || actual.length !== 1
          || JSON.stringify(actual[0]) !== JSON.stringify(profile)) continue;
    }
    if (slot === CODEX_DEFAULT_PROFILE) {
      if (profile.active === true && profiles.filter(row => row?.active).length === 1
          && identityText(profile.auth.account) && identityText(profile.auth.account).toLowerCase() === identityText(context.authStatus?.accountEmail).toLowerCase()) {
        owners.set(slot, codexAccountKey(context.authStatus));
      }
    } else if (profile.owned === true) owners.set(slot, codexSlotAccountKey(slot, context));
  }
  return owners;
}
// Validate the raw envelope, before ensureRun can fill missing IDs or retain
// a prior slot/pin. A different request cannot rewrite an already known run.
function ordinaryAgentReceipt(state, requestId, data, previous, snapshot = null, client = null) {
  const request = ownGet(state.requests, requestId);
  const post = ordinaryAgentPosts.get(request);
  const waiting = pendingDirectSlots.get(state.requests);
  const localClient = client || request?.clientThreadId;
  if (waiting?.size) for (const other of waiting.values()) {
    if (other === request || localClient && other.clientThreadId !== localClient) continue;
    if (other.conversationId && other.conversationId === (snapshot?.conversationId || data.conversationId)) return false;
  }
  const prior = ordinaryAgentPosts.get(ownGet(state.requests, previous?.requestId));
  if (prior && prior !== post) return false;
  if (!post) return true;
  const pin = data.event === 'run.started' ? data.details?.profileBinding : data.profileBinding;
  const slot = data.engine?.engineProfileId ?? data.engineProfileId;
  // A refusal is never a receipt. Only a fresh snapshot proving an actual
  // run for that same request and returned CID can supersede it.
  if (request.status === 'failed' && !(post.directSlot && snapshot && request.conversationId === snapshot.conversationId)) return false;
  if (post.directSlot && (pin || data.accountIdentity != null && data.accountIdentity.status !== 'verified'
      || data.localThreadId != null && data.localThreadId !== post.room
      || [snapshot?.engineProfileId, snapshot?.engine?.engineProfileId].some(id => id != null && id !== post.slot))) return false;
  if (request.requestId !== post.requestId || data.requestId !== post.requestId
      || request.localThreadId !== post.room || request.clientThreadId !== post.client || data.clientThreadId !== post.client
      || request.accountKey !== post.actor || ![data.conversationId, data.runId, data.answerId].every(id => typeof id === 'string' && id.trim())
      || request.conversationId && request.conversationId !== data.conversationId || request.runId && request.runId !== data.runId
      || request.answerId && request.answerId !== data.answerId || previous && previous.requestId !== requestId
      || !runEngineMatches(data, 'codex') || data.engine?.engineId != null && data.engine.engineId !== 'codex'
      || slot && post.slot && slot !== post.slot
      || data.engineProfileId && data.engineProfileId !== slot
      || pin && (pin.profileId !== post.id || pin.revision !== post.revision || typeof pin.hash !== 'string' || !pin.hash.trim()
        || post.hash && post.hash !== pin.hash)) return false;
  if (snapshot) return snapshot.conversationId === data.conversationId && client === post.client
    && data.engine?.id === 'codex' && !!data.engine.engineProfileId && (post.directSlot || !!pin)
    && (data.accountIdentity == null || data.accountIdentity.status === 'verified');
  return true;
}
// A verified conversation can be resumed under a different window login.
// Its slot, unlike the current catalog owner, is immutable. Scope the route
// to this protocol generation; resetChatProtocol replaces requests.
const continuationSlots = new WeakMap();
const submittedConversations = new WeakMap();
function rememberContinuation(context, cid, client, slot) {
  const requests = context.chatProtocol?.requests;
  if (!requests || !cid || !client || !slot) return;
  if (!continuationSlots.has(requests)) continuationSlots.set(requests, new Map());
  continuationSlots.get(requests).set(cid, { client, slot });
}
function matchesContinuation(state, requestId, data, snapshot = null, client = null) {
  const request = ownGet(state.requests, requestId);
  const cid = submittedConversations.get(request) || snapshot?.conversationId || data.conversationId;
  const route = continuationSlots.get(state.requests)?.get(cid);
  if (!route) return true;
  return [data.conversationId, snapshot?.conversationId].every(id => id == null || id === cid)
    && [data.clientThreadId, client].every(id => id == null || id === route.client)
    && [data.engineId, data.engine?.id, data.engine?.engineId].every(id => id == null || id === 'codex')
    && [data.engineProfileId, data.engine?.engineProfileId, snapshot?.engineProfileId, snapshot?.engine?.engineProfileId]
      .every(id => id == null || id === route.slot);
}
const persistentPost = request => pendingPersistentPosts.get(request) || firstAgentPosts.get(request);
// Do not let ensureRun's legacy fallback supply missing identity evidence for
// a pending one-shot send. Other requests keep their existing admission rules.
function matchesPersistentReceipt(state, requestId, data) {
  const request = ownGet(state.requests, requestId);
  const pending = persistentPost(request);
  const existing = ownGet(state.runs, runKey(data.conversationId, data.runId));
  const prior = firstAgentPosts.get(ownGet(state.requests, existing?.requestId));
  if (prior && prior !== pending) return false;
  if (!pending?.agent && !matchesContinuation(state, requestId, data)) return false;
  if (!pending) return ordinaryAgentReceipt(state, requestId, data, existing);
  if (ordinaryAgentPosts.get(request)?.directSlot && !ordinaryAgentReceipt(state, requestId, data, existing)) return false;
  if (pending.agent && (pending.agent.refused || pending.agent.rejected || !pending.receiptRun && data.event && data.event !== 'run.started')) return false;
  const matches = (data.accepted === undefined || data.accepted === true) && data.requestId === pending.requestId && data.clientThreadId === request.clientThreadId
    && (data.model == null || data.model === ASTRA)
    && typeof data.conversationId === 'string' && !!data.conversationId.trim() && typeof data.runId === 'string' && !!data.runId.trim()
    && (!request.conversationId || request.conversationId === data.conversationId) && (!request.runId || request.runId === data.runId)
    && (!existing || existing.requestId === requestId && existing.clientThreadId === request.clientThreadId)
    && [data.engineId, data.engine?.id, data.engine?.engineId].every(id => id == null || id === 'codex')
    && [data.engineProfileId, data.engine?.engineProfileId].every(id => id == null || id === pending.slot);
  // The reducer retains the first pin. A contradictory HTTP receipt after
  // run.started is not a transport loss: keep the CID but require a new pick.
  if (pending.agent && (data.accepted !== undefined || data.event === 'run.started')) {
    const pin = data.event === 'run.started' ? data.details?.profileBinding : data.profileBinding;
    if (!matches || pin?.profileId !== pending.agent.id || pin.revision !== pending.agent.revision
        || typeof pin.hash !== 'string' || !pin.hash.trim() || pending.agent.hash && pin.hash !== pending.agent.hash) {
      // The HTTP-first case has already spent the POST and restored the
      // old effort. Only a fresh, contradictory receipt for that same run
      // may revoke it. A foreign event or stream replay has no such power.
      const stream = ownGet(state.streams, data.streamId);
      const contradiction = !matches || pin?.profileId != null && pin.profileId !== pending.agent.id
        || pin?.revision != null && pin.revision !== pending.agent.revision
        || !!pin?.hash && pin.hash !== pending.agent.hash;
      if (contradiction && data.event === 'run.started' && pending.firstRun && pending.firstRun === existing
          && data.requestId === pending.requestId && data.clientThreadId === request.clientThreadId
          && data.conversationId === request.conversationId && data.runId === request.runId
          && data.answerId === request.answerId && !ownGet(stream?.seen, data.seq)
          && data.seq > (ownGet(stream?.checkpoints, data.conversationId) ?? -1)
          && (!existing.streamId || !stream || ownGet(state.streams, existing.streamId)?.generation <= stream.generation)) {
        persistentPicks.delete(pending.agent.marker);
      }
      pending.agent.conflict = true;
      return false;
    }
    pending.agent.hash ??= pin.hash;
  }
  return matches;
}
const persistentSubmitting = (thread, context) => !!thread?.preparingInput || Object.values(context.chatProtocol?.requests || {})
  .some(request => requestBelongsToThread(request, thread) && (pendingPersistentPosts.has(request) || ['submitting', 'unconfirmed'].includes(request.status)));
const unknownAgentSlot = thread => thread?.profileEnabled === true && !identityText(thread.engineProfileId);
export function invalidatePersistentPick(thread) {
  persistentPicks.delete(thread?.persistentPick);
}
const hasPersistentPick = thread => !!thread?.persistentPick || thread?.effort === 'persistent';
function persistentScope(thread, context, model, ordinaryReset = false) {
  const { engines, engineId, connected } = context;
  if (connected !== true || engineId !== 'codex' || thread?.type !== 'dm' || !localClientThreadId(thread)
      || nativeBindingHeld(thread) || !model || thread.model && thread.model !== model.id || unknownAgentSlot(thread)) return null;
  const revision = thread.profileEnabled === true ? storedAgentRevisions.get(context.profileEngines)?.get(thread.agentProfileId) : null;
  if (thread.profileEnabled === true && (!revision || chatThreadAgentEngineId(thread, context.profileEngines) !== engineId)) return null;
  // Do not offer a one-shot mode without a verified way to leave it.
  if (!ordinaryReset && (model.id !== ASTRA || !model.supportedEfforts.includes('persistent')
      || !lookup(EFFORT_LABELS, model.defaultEffort)
      || thread.effort && thread.effort !== 'persistent' && (!lookup(EFFORT_LABELS, thread.effort) || !model.supportedEfforts.includes(thread.effort)))) return null;
  const rows = engineRows(engines).filter(row => row.id === 'codex');
  const row = rows[0];
  if (rows.length !== 1 || !Array.isArray(row.profiles)) return null;
  const id = thread.engineProfileId || CODEX_DEFAULT_PROFILE;
  const matching = row.profiles.filter(item => item?.id === id);
  const profile = matching[0];
  if (matching.length !== 1 || profile.status !== 'available' || profile.auth?.status !== 'signedIn' || profile.auth.method !== 'chatgpt') return null;
  const shared = id === CODEX_DEFAULT_PROFILE;
  const source = shared ? row : profile;
  const signal = catalogSignals.get(context.chatProtocol);
  if (signal?.heldRow === row) {
    // Never borrow yesterday's display data during the 1.5 s hold. An owned
    // slot is independent only if its current evidence is still identical.
    if (shared) return null;
    const incoming = engineRows(signal.incoming).filter(entry => entry.id === 'codex');
    const slots = incoming[0]?.profiles;
    const matches = Array.isArray(slots) ? slots.filter(entry => entry?.id === id) : [];
    if (incoming.length !== 1 || matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(profile)) return null;
  }
  const version = source.version;
  if (typeof version !== 'string' || !/^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/.test(version)
      || (!ordinaryReset && version.startsWith('0.') && Number(version.split('.')[1]) < 177)
      || !Array.isArray(source.models) || source.models.filter(entry => entry?.id === model.id).length !== 1) return null;
  const auth = context.authStatus || context.auth;
  const account = identityText(profile.auth.account).toLowerCase();
  if (shared && (row.status !== 'ready' || profile.active !== true || row.profiles.filter(entry => entry?.active).length !== 1
      || !['chatgpt', 'chatgptAuthTokens'].includes(auth?.authMode) || !account || account !== identityText(auth?.accountEmail).toLowerCase())) return null;
  if (!shared && profile.owned !== true) return null;
  const key = codexRoomAccountKey(thread, auth, context);
  if (!key || thread.bindingAccountKey && thread.bindingAccountKey !== key) return null;
  return JSON.stringify([thread.id, clientThreadBinding(thread), thread.conversationId || null, id, key, account, version, model.id,
    model.defaultEffort, revision ? thread.agentProfileId : null, revision]);
}
const modelViewContext = (thread, context = {}) => ({ ...context, engineId: chatThreadEngineId(thread, context) });
/**
 * The room's model and effort as the panel shows them and /chat/send carries them.
 * With a list: the room's model when it is listed, else the default one, which is
 * what Codex runs when no model is named (the verified launch model when listed,
 * else the bridge's isDefault); the room's effort when that model lists it, else
 * the model's default effort. Without a list: '기본 모델' and the common effort
 * picks, as before the list existed.
 */
export function chatModelView(thread, context = {}) {
  const { engineId = chatThreadEngineId(thread, context), engines = null, auth = null, engineConfiguration = null } = context;
  const choice = chatEngineChoices(engines, auth).find(row => row.id === engineId) || null;
  const slotId = engineId === 'codex' && codexSlotId(thread?.engineProfileId);
  // The Agent summary identifies an engine, not its saved answer account.
  // Do not advertise a shared catalog or send its default effort on that basis.
  const unknownSlot = engineId === 'codex' && unknownAgentSlot(thread);
  const models = unknownSlot ? null : slotId ? chatModelCatalog([{ id: engineId, models: codexSlotProfile(slotId, context)?.models }], engineId)
    : chatModelCatalog(engines, engineId);
  const launched = engineId === 'codex' && !slotId && typeof engineConfiguration?.effectiveModel === 'string' ? engineConfiguration.effectiveModel.trim() : '';
  const defaultModel = models?.find(row => row.id === launched) || models?.find(row => row.isDefault) || null;
  const model = models?.find(row => row.id === thread?.model) || defaultModel;
  const efforts = (model?.supportedEfforts || []).filter(value => value !== 'persistent');
  const effortChoices = !models ? chatEffortChoices(choice)
    : efforts.map(value => ({ value, label: chatEffortLabel(value, efforts), isDefault: value === model.defaultEffort }));
  const ordinary = !models ? (effortChoices.length ? chatEffortValue(thread?.effort) : null)
    : efforts.includes(thread?.effort) ? thread.effort : efforts.includes(model?.defaultEffort) ? model.defaultEffort : null;
  const effective = { ...context, engineId };
  const scope = persistentScope(thread, effective, model);
  const pick = persistentPicks.get(thread?.persistentPick);
  const expected = pick?.explicitReset ? persistentScope(thread, effective, model, true)
    : pick?.phase === 'submitting' && !pick.conversationId && (!thread.conversationId || thread.conversationId === pick.firstRun?.conversationId)
      ? persistentScope({ ...thread, conversationId: null }, effective, model) : scope;
  if (pick && (!expected || pick.scope !== expected || pick.effort !== ordinary)) invalidatePersistentPick(thread);
  const valid = persistentPicks.get(thread?.persistentPick);
  const persistent = valid?.phase === 'selected';
  const restore = valid?.phase === 'restore' && !!ordinary;
  const blocked = hasPersistentPick(thread) ? !persistent && !restore : !ordinary && model?.defaultEffort === 'persistent';
  const effortUnavailable = !unknownSlot && hasPersistentPick(thread) && (!persistentScope(thread, effective, model, true)
    || !efforts.some(value => lookup(EFFORT_LABELS, value)));
  const view = {
    listed: !!models, models, model, defaultModel,
    ...(effortUnavailable ? { effortUnavailable: true } : {}),
    ...(!models && (slotId || unknownSlot) ? { accountModelUnknown: true } : {}),
    ...(scope && persistentSubmitting(thread, context) ? { submitting: true } : {}),
    modelChoices: !models ? [] : [
      ...(defaultModel ? [] : [{ value: null, id: null, label: '기본 모델', note: '계정 기본값', selected: !model }]),
      ...models.map(row => ({ value: row === defaultModel ? null : row.id, id: row.id, label: row.displayName,
        note: row === defaultModel ? '기본' : null, selected: row === model })),
    ],
    effortChoices: hasPersistentPick(thread) && models ? effortChoices.filter(item => lookup(EFFORT_LABELS, item.value)) : effortChoices,
    // Show the explicit next effort while keeping dispatch blocked until receipt.
    effort: persistent || (blocked && !valid?.nextEffort) ? null : ordinary,
    ...(scope ? { persistentAvailable: true } : engineId === 'codex' && thread?.type === 'dm' && model?.id === ASTRA
      ? { persistentUnavailable: true } : {}), ...(persistent ? { persistent } : {}),
    ...(restore ? { restore } : {}), ...(blocked ? { blocked } : {}),
  };
  // An old panel must not apply its choice to a different signed-in account.
  if (scope && !view.submitting) persistentOffers.set(view, { scope, thread, signal: catalogSignals.get(context.chatProtocol),
    phase: valid?.phase, effort: ordinary });
  return view;
}
export function selectPersistent(thread, context, offer = null) {
  const current = modelViewContext(thread, context);
  if (firstAgentMarkers.get(thread.persistentPick)?.deferred) return thread;
  const shown = persistentOffers.get(offer);
  if (persistentSubmitting(thread, context) || (offer && (!shown || shown.thread !== thread
      || shown.signal !== catalogSignals.get(context.chatProtocol) || shown.phase !== persistentPicks.get(thread.persistentPick)?.phase))) return thread;
  if (offer) persistentOffers.delete(offer);
  invalidatePersistentPick(thread);
  const { persistentPick, ...base } = thread;
  if (base.effort === 'persistent') base.effort = null;
  const view = chatModelView(base, current);
  const scope = persistentScope(base, current, view.model);
  if (!scope || (offer && (shown.scope !== scope || shown.effort !== view.effort))) return { ...thread, persistentPick: {}, sendError: PERSISTENT_RESELECT };
  const marker = {};
  persistentPicks.set(marker, { scope, phase: 'selected', effort: view.effort });
  return { ...base, persistentPick: marker, sendError: null };
}
function persistentAgentOwner(thread, context, key) {
  const owner = roomAccountScope(thread, context);
  return knownCodexAccountKey(key) && owner.accountKey === key && owner.cachedAccountKey === key;
}
// The selection is spent synchronously before dispatch. Restore the previous
// ordinary effort only on confirmed acceptance in the same account and room.
export function consumePersistent(thread, context, request) {
  const current = modelViewContext(thread, context);
  if (!chatModelView(thread, current).persistent) return null;
  const pick = persistentPicks.get(thread.persistentPick);
  const pending = { ...pick, phase: 'submitting', conversationId: thread.conversationId,
    request, requestId: request?.requestId, accountKey: request?.accountKey, slot: thread.engineProfileId || CODEX_DEFAULT_PROFILE };
  if (!thread.conversationId && thread.profileEnabled === true) {
    // A persistent POST is refused by the helper unless its named slot is
    // the actual execution slot. Capture it separately from the request
    // owner (the default sign-in when roomAccountMode is off).
    if (!persistentAgentOwner(thread, context, request?.accountKey)) {
      invalidatePersistentPick(thread);
      return null;
    }
    pending.agent = { id: thread.agentProfileId, revision: storedAgentRevisions.get(context.profileEngines)?.get(thread.agentProfileId),
      key: codexRoomAccountKey(thread, context.authStatus, context), marker: thread.persistentPick,
      // setThreadEffort spreads the context, dropping the window's non-enumerable
      // mode getter. Re-read its live value; do not cache an old mode as consent.
      readMode: Object.getOwnPropertyDescriptor(context, 'roomAccountMode')?.get };
    firstAgentPosts.set(request, pending);
    firstAgentMarkers.set(thread.persistentPick, pending);
  }
  persistentPicks.set(thread.persistentPick, pending);
  if (request) pendingPersistentPosts.set(request, pending);
  return accepted => {
    if (!accepted || accepted.persistentPick !== thread.persistentPick || !pick.effort || persistentPicks.get(thread.persistentPick) !== pending) return;
    if (!pending.conversationId && (!pending.firstRun || pending.firstRun.conversationId !== accepted.conversationId
        || pending.agent && (pending.agent.conflict || !persistentAgentOwner(accepted, context, pending.accountKey))
        || !canResumeNativeThread(accepted, context.authStatus, context))) {
      invalidatePersistentPick(accepted);
      return;
    }
    const next = modelViewContext(accepted, context);
    const view = chatModelView(accepted, next);
    const scope = persistentScope(accepted, next, view.model);
    if (scope && persistentPicks.get(thread.persistentPick) === pending
        && persistentScope({ ...accepted, conversationId: thread.conversationId }, next, view.model) === pick.scope) {
      persistentPicks.set(accepted.persistentPick, { ...pick, scope, phase: 'restore', effort: pending.effort,
        ...(pending.nextEffort ? { explicitReset: true } : {}) });
    }
  };
}
// Only the registered first run may introduce a CID. Check the *previous*
// binding before syncProtocolRun replaces it, including SSE-before-HTTP.
export function observePersistentBinding(thread, run, context) {
  return checkFirstBinding(thread, run, context, false);
}
function reconcileAgentReceipt(thread, context, ordinary = false) {
  const run = firstAgentMarkers.get(thread.persistentPick)?.deferred;
  if (!run || thread.conversationId || nativeBindingHeld(thread)
      || checkFirstBinding(thread, run, context, ordinary) !== true) return thread;
  return { ...thread, conversationId: run.conversationId, ...nativeBindingForRun(thread, run, context) };
}
function checkFirstBinding(thread, run, context, ordinary) {
  const protocol = context.chatProtocol;
  const issued = firstAgentMarkers.get(thread?.persistentPick);
  const post = firstAgentPosts.get(protocol?.requests?.[run.requestId]);
  if (post && issued !== post) return post.firstRun === run && thread.conversationId === run.conversationId
    && thread.bindingAccountKey === post.agent.key && thread.engineProfileId === post.slot && clientThreadBinding(thread) === run.clientThreadId;
  if (issued && !issued.firstRun && run.requestId !== issued.requestId) return false;
  const pending = issued && run.requestId === issued.requestId ? issued : persistentPicks.get(thread?.persistentPick);
  const retry = refusedAgentResets.get(thread.persistentPick);
  if (retry && !thread.conversationId && !ordinaryAgentPosts.has(protocol?.requests?.[run.requestId])) {
    const next = protocol?.requests?.[run.requestId];
    if (!next || next === retry.request || next.status !== 'accepted' || next.accountKey !== retry.accountKey
        || next.requestId !== run.requestId || next.clientThreadId !== run.clientThreadId || next.localThreadId !== thread.id
        || protocol.runs[runKey(run.conversationId, run.runId)] !== run || run.engineId && run.engineId !== 'codex'
        || run.accountKey !== next.accountKey || !run.submissionOwnerCaptured || run.boardMember
        || run.clientThreadId !== clientThreadBinding(thread) || run.localThreadId !== thread.id
        || run.conversationId !== next.conversationId || run.runId !== next.runId || run.answerId !== next.answerId
        || run.engineProfileId && run.engineProfileId !== retry.slot || thread.engineProfileId !== retry.slot
        || run.pinnedProfile?.id !== retry.agent.id || run.pinnedProfile.revision !== retry.agent.revision
        || context.threads.some(room => room.id !== thread.id && room.conversationId === run.conversationId)) return false;
    ordinaryAgentRuns.set(run, retry);
    return true;
  }
  if (pending?.phase !== 'submitting' || pending.conversationId) return;
  const { request, requestId, accountKey, firstRun, agent } = pending;
  const slot = thread.engineProfileId || CODEX_DEFAULT_PROFILE;
  const absent = agent && slot !== CODEX_DEFAULT_PROFILE && !codexSlotProfile(slot, context);
  const matches = pending.receiptRun === run && (agent ? post : pendingPersistentPosts.get(request)) === pending && protocol?.requests[requestId] === request
    && slot === pending.slot && !nativeBindingHeld(thread) && !thread.retainedNativeBinding
    && (!thread.bindingAccountKey || (absent && firstRun
      ? thread.bindingState === 'verified' && thread.bindingAccountKey === agent.key
      : thread.bindingAccountKey === codexRoomAccountKey(thread, context.authStatus, context)))
    && request.status === 'accepted' && request.requestId === requestId && run.requestId === requestId
    && request.localThreadId === thread.id && run.localThreadId === thread.id && request.clientThreadId === clientThreadBinding(thread)
    && run.clientThreadId === request.clientThreadId && run.submissionOwnerCaptured === true
    && request.accountKey === accountKey && run.accountKey === accountKey && !run.boardMember
    && (!run.engineId || run.engineId === 'codex') && (!run.engineProfileId || run.engineProfileId === slot)
    && (!agent ? !run.pinnedProfile && thread.profileEnabled !== true
      : !agent.rejected && thread.profileEnabled === true && thread.agentProfileId === agent.id && thread.engineProfileId === slot
      && run.pinnedProfile?.id === agent.id && run.pinnedProfile.revision === agent.revision
      && agent.revision === storedAgentRevisions.get(context.profileEngines)?.get(agent.id)
      && (absent && roomAccountModeOn(context) ? agent.key === accountKey : persistentAgentOwner(thread, context, accountKey))
      && (absent || agent.key === codexRoomAccountKey(thread, context.authStatus, context)))
    && run.conversationId && run.conversationId === request.conversationId && run.runId && request.runId === run.runId
    && request.answerId === run.answerId && protocol.runs[runKey(run.conversationId, run.runId)] === run
    && (firstRun ? firstRun === run && thread.conversationId === run.conversationId : !thread.conversationId)
    && !context.threads.some(other => other.id !== thread.id && other.conversationId === run.conversationId);
  if (!matches) {
    if (agent && !firstRun) {
      pending.deferred = null;
      agent.rejected = true;
    }
    invalidatePersistentPick(thread);
    // A contradictory first receipt is not permission to replace an existing
    // binding or submit again. Leave the original CID and draft handling alone.
    // An independently verified first CID stays accepted. A later event
    // under the wrong window owner cannot authorize a reset or undo history.
    const confirmed = agent && firstRun === run && thread.conversationId === run.conversationId
      && thread.bindingState === 'verified' && thread.bindingAccountKey === agent.key && thread.engineProfileId === pending.slot
      && request.clientThreadId === clientThreadBinding(thread) && run.clientThreadId === request.clientThreadId;
    if (!confirmed && run.requestId === requestId && protocol?.requests[requestId] === request) request.status = 'unconfirmed';
    return false;
  }
  if (agent && !firstRun) {
    const current = modelViewContext(thread, context);
    const view = chatModelView(thread, current);
    if (absent || persistentScope(thread, current, view.model, ordinary) !== pending.scope) {
      // The receipt proves acceptance, not present-day availability. Never
      // substitute the window owner, or re-arm consent on catalog recovery.
      invalidatePersistentPick(thread);
      pending.deferred = run;
      return false;
    }
    pending.deferred = null;
  }
  pending.firstRun = run;
  return true;
}
export function finishPersistentPost(request) {
  const post = pendingPersistentPosts.get(request);
  // Only a definite pre-admission failure can release this marker for
  // an explicit ordinary choice. Keep the failed request fenced from SSE.
  if (post?.agent && request.status === 'failed' && !request.runId && !request.conversationId && !request.answerId
      && !post.receiptRun && !post.firstRun && !post.deferred && !post.agent.conflict && !post.agent.rejected) {
    post.agent.refused = true;
  }
  pendingPersistentPosts.delete(request);
}
// A late transport failure cannot revoke an independently correlated SSE receipt.
export function persistentEventAccepted(protocol, request, thread) {
  const run = request.runId && protocol.runs[runKey(request.conversationId, request.runId)];
  return pendingPersistentPosts.get(request)?.receiptRun === run && request.status === 'accepted'
    && run?.submissionOwnerCaptured === true && run.engineId === 'codex'
    && run.requestId === request.requestId && run.localThreadId === thread.id && run.clientThreadId === clientThreadBinding(thread)
    && run.conversationId === request.conversationId && run.runId === request.runId && run.answerId === request.answerId
    && (!run.engineProfileId || run.engineProfileId === (thread.engineProfileId || CODEX_DEFAULT_PROFILE));
}
// A cancelled or already spent selection is ordinary. When switching to an
// Agent whose slot is not yet known, use that Agent's regular send path, not
// the old account's reset contract. Live and unconfirmed picks still block.
export function persistentAgentChange(thread, profileId) {
  if (!thread.persistentPick || thread.agentProfileId === profileId) return {};
  const ordinary = persistentPicks.get(thread.persistentPick)?.phase === 'restore';
  invalidatePersistentPick(thread);
  return ordinary && profileId && !thread.engineProfileId ? { persistentPick: null } : {};
}
export function persistentRuntimeMatches(thread, runtime, context) {
  if (thread?.type === 'dm' && thread.bindingState === 'verified' && knownCodexAccountKey(thread.bindingAccountKey) && runtime.engineId === 'codex') {
    rememberContinuation(context, thread.conversationId, clientThreadBinding(thread), thread.engineProfileId);
  }
  const draft = ordinaryAgentDrafts.get(runtime);
  if (draft) {
    ordinaryAgentDrafts.delete(runtime);
    const request = context.chatProtocol?.requests?.[draft.requestId];
    if (request && request.status === 'submitting' && !request.conversationId) {
      const valid = thread?.id === draft.room && clientThreadBinding(thread) === draft.client && !thread.conversationId
        && !thread.retainedNativeBinding && (thread.engineProfileId || null) === (draft.slot || null)
        && (draft.directSlot ? thread.profileEnabled !== true && request.accountKey === roomAccountScope(thread, context).accountKey
          : thread.profileEnabled === true && thread.agentProfileId === draft.id && !!draft.revision
            && storedAgentRevisions.get(context.profileEngines)?.get(draft.id) === draft.revision);
      if (draft.directSlot) {
        const requests = context.chatProtocol.requests;
        if (!pendingDirectSlots.has(requests)) pendingDirectSlots.set(requests, new Map());
        pendingDirectSlots.get(requests).set(draft.client, request);
      }
      ordinaryAgentPosts.set(request, { ...draft, actor: request.accountKey, marker: thread.persistentPick,
        owners: valid ? ordinaryAgentOwners(context) : new Map() });
    }
  }
  if (!thread?.persistentPick) return true;
  const revision = storedAgentRevisions.get(context.profileEngines)?.get(thread.agentProfileId);
  return (runtime.engineProfileId || null) === (thread.engineProfileId || null)
    && (thread.profileEnabled === true ? !!revision && runtime.profileId === thread.agentProfileId && runtime.profileRevision === revision : !runtime.profileId);
}
export function chatAfterEffortPick(thread, value, context) {
  if (value === 'persistent') return thread; // never a Talk, Agent or ordinary effort choice
  const effort = chatEffortPick(thread, value, context);
  const issued = firstAgentMarkers.get(thread.persistentPick);
  const refused = issued?.agent.refused ? issued : refusedAgentResets.get(thread.persistentPick);
  const source = refused || issued;
  const current = source?.agent.readMode && !Object.hasOwn(context, 'roomAccountMode')
    ? { ...context, roomAccountMode: source.agent.readMode() } : context;
  if (source && (!persistentAgentOwner(thread, current, source.accountKey)
      || source.agent.key !== codexRoomAccountKey(thread, context.authStatus, context)
      || thread.engineProfileId !== source.slot || source.agent.id !== thread.agentProfileId
      || source.agent.revision !== storedAgentRevisions.get(context.profileEngines)?.get(source.agent.id)
      || source.firstRun && (thread.conversationId !== source.firstRun.conversationId
        || thread.bindingAccountKey !== source.agent.key || !canResumeNativeThread(thread, context.authStatus, context)))) {
    invalidatePersistentPick(thread);
    return { ...thread, sendError: PERSISTENT_RESELECT };
  }
  if (refused) {
    const { request, requestId } = refused;
    if (!effort || thread.conversationId || thread.retainedNativeBinding || !thread.engineProfileId
        || context.chatProtocol?.requests[requestId] !== request || request.status !== 'failed'
        || request.accountKey !== refused.accountKey || request.requestId !== requestId
        || request.localThreadId !== thread.id || request.clientThreadId !== clientThreadBinding(thread)) {
      return { ...thread, sendError: PERSISTENT_RESELECT };
    }
  } else if (issued && !thread.conversationId && !issued.firstRun) {
    // A fresh marker must not send an unbound ordinary turn around a
    // deferred receipt. Only the original account may reclaim that CID.
    if (issued.deferred && effort) thread = reconcileAgentReceipt(thread, current, true);
    if (!thread.conversationId && (issued.deferred || issued.agent.rejected || !persistentPicks.has(thread.persistentPick))) {
      return { ...thread, sendError: PERSISTENT_RESELECT };
    }
  }
  if (!hasPersistentPick(thread)) return { ...thread, effort };
  if (unknownAgentSlot(thread) && (effort || value === null)) {
    invalidatePersistentPick(thread);
    return { ...thread, persistentPick: null, effort, sendError: null };
  }
  const view = chatModelView(thread, modelViewContext(thread, context));
  const scope = persistentScope(thread, modelViewContext(thread, context), view.model, true);
  if (!scope || !lookup(EFFORT_LABELS, effort) || refused && refused.scope !== scope) {
    invalidatePersistentPick(thread);
    return { ...thread, sendError: PERSISTENT_RESELECT };
  }
  const pending = persistentPicks.get(thread.persistentPick);
  if (pending?.phase === 'submitting' && (pending.conversationId || null) === (thread.conversationId || null)
      && pendingPersistentPosts.has(pending.request) && pending.scope === scope) {
    // Do not mint a separate, unbound reset. The original request owns the
    // transition to its first verified CID, or invalidates it on refusal.
    pending.effort = effort;
    pending.nextEffort = true;
    return { ...thread, effort, sendError: null };
  }
  invalidatePersistentPick(thread);
  const marker = {};
  if (refused) refusedAgentResets.set(marker, refused);
  persistentPicks.set(marker, { scope, phase: 'restore', effort, explicitReset: true });
  return { ...thread, persistentPick: marker, effort, nameModelNext: true, sendError: null };
}
/** A model pick from the panel: null for the default model, the id for another listed one, undefined when not offered. */
export function chatModelPick(thread, value, context = {}) {
  const option = chatModelView(thread, modelViewContext(thread, context)).modelChoices.find(row => row.value === value);
  return option ? option.value : undefined;
}
/** An effort pick from the panel: kept only when the room's model offers it, else null (its default). */
export function chatEffortPick(thread, value, context = {}) {
  return chatModelView(thread, modelViewContext(thread, context)).effortChoices.some(row => row.value && row.value === value) ? value : null;
}

/**
 * /chat/send model and effort. With a list the effort goes with the model; the
 * default model is left out, except when this conversation last ran another
 * model (Codex keeps a turn's model for later turns, so going back names it) or
 * after a refusal (nameModelNext), so the effort is checked against that model.
 */
export function chatModelSendFields(thread, view) {
  const phase = persistentPicks.get(thread?.persistentPick)?.phase;
  if (view?.blocked || view?.effort === 'persistent' || (view?.persistent && phase !== 'selected')
      || (view?.restore && phase !== 'restore') || (hasPersistentPick(thread) && !(view?.persistent || view?.restore))) {
    throw Object.assign(new Error(PERSISTENT_RESELECT), { accepted: false, code: 'PERSISTENT_RESELECT' });
  }
  if (view?.persistent) return { model: ASTRA, effort: 'persistent' };
  if (view?.restore) return { model: view.model.id, effort: view.effort };
  if (!view?.listed) return view?.effort ? { effort: view.effort } : {};
  const fields = {};
  const sentOther = !!thread?.conversationId && typeof thread.sentModel === 'string' && thread.sentModel !== view.model?.id;
  if (view.model && (view.model !== view.defaultModel || sentOther || thread?.nameModelNext === true)) fields.model = view.model.id;
  if (view.effort) fields.effort = view.effort;
  return fields;
}

/** Korean text for a refused model or effort; the choice then returns to the default. */
export function chatModelSendErrorText(code) {
  if (code === 'MODEL_UNAVAILABLE') return '선택한 모델을 지금 계정에서 쓸 수 없어 보내지 않았습니다. 기본 모델로 되돌렸으니 다시 보내 주세요.';
  if (code === 'EFFORT_UNSUPPORTED') return '선택한 모델이 이 추론 강도를 지원하지 않아 보내지 않았습니다. 기본 강도로 되돌렸으니 다시 보내 주세요.';
  return null;
}
/**
 * The room fields a refusal resets: both for a model, the effort alone for an
 * effort. The next send names the model, so a conversation that runs another
 * model than the one shown cannot be refused the same way again.
 */
export function chatModelRejectionReset(code) {
  if (code === 'MODEL_UNAVAILABLE') return { model: null, effort: null, nameModelNext: true };
  if (code === 'EFFORT_UNSUPPORTED') return { effort: null, nameModelNext: true };
  return null;
}

// SSE engine.status sends the engines[] rows whenever one changes. Right after
// connecting, Codex reports '로그인 필요' for a moment before it signs in; a change
// into that status is held this long and dropped when a newer row arrives first.
export const ENGINE_LOGIN_FLICKER_MS = 1500;
const codexRowStatus = engines => engineRows(engines).find(row => row.id === DEFAULT_CHAT_ENGINE_ID)?.status ?? null;
export function chatEngineStatusHeld(current, next) {
  return codexRowStatus(next) === 'loginRequired' && codexRowStatus(current) !== 'loginRequired';
}
export function createEngineStatusDebouncer({ current, apply, delayMs = ENGINE_LOGIN_FLICKER_MS,
  setTimer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout } = {}) {
  let timer = null;
  let pending = null;
  const stop = () => { if (timer !== null) clearTimer(timer); timer = null; pending = null; };
  return {
    push(engines) {
      const rows = Array.isArray(engines) ? engines : null;
      if (chatEngineStatusHeld(current(), rows)) {
        pending = rows;
        if (timer === null) timer = setTimer(() => { const held = pending; timer = null; pending = null; apply(held); }, delayMs);
        return false;
      }
      stop();
      apply(rows);
      return true;
    },
    cancel: stop,
  };
}

const shortModelName = name => { const chars = Array.from(name); return chars.length > 14 ? `${chars.slice(0, 13).join('')}…` : name; };
/** Header chip and room badge: the engine name, the model (short) when listed, plus the effort when one is chosen. */
export function chatEngineChipView(thread, context = {}) {
  const { engines = null, auth = null, engineConfiguration = null } = context;
  const engineId = chatThreadEngineId(thread, context);
  const choice = chatEngineChoices(engines, auth).find(row => row.id === engineId) || { id: engineId, label: engineId, account: null, capabilities: [] };
  const locked = chatThreadEngineLocked(thread);
  const view = chatModelView(thread, { ...context, engineId });
  const effort = view.persistent ? { label: '지속모드' } : view.blocked ? null : view.effortChoices.find(row => row.value && row.value === thread?.effort) || null;
  const model = view.listed ? view.model : null;
  const effective = view.listed ? view.effortChoices.find(row => row.value === view.effort) || null : effort;
  return {
    engineId, label: choice.label, locked, ...(view.persistent ? { persistent: true } : {}),
    text: [choice.label, model ? shortModelName(model.displayName) : null, effort?.label].filter(Boolean).join(' · '),
    title: [`AI 엔진 ${choice.label}`, view.accountModelUnknown || codexSlotId(thread?.engineProfileId) ? null : choice.account, locked ? '이 대화에 고정' : '새 대화에 사용',
      view.accountModelUnknown ? '이 계정의 모델을 확인할 수 없습니다.' : !view.listed ? chatModelLabel(engineConfiguration) : model ? `모델 ${model.displayName}${model === view.defaultModel ? ' (기본)' : ''}` : '기본 모델',
      view.persistent ? '이번 요청만 지속모드' : view.blocked ? PERSISTENT_RESELECT : effective ? `추론 강도 ${effective.label}` : null].filter(Boolean).join(' · '),
  };
}

/** Local clock for a reset, e.g. '오후 3:20'; another day adds '10월 27일 '. */
export function formatResetClock(at, now = Date.now()) {
  if (!isValidChatDateMs(at) || at <= 0) return null;
  const safeNow = isValidChatDateMs(now) ? now : Date.now();
  const date = new Date(at), today = new Date(safeNow);
  if (!Number.isFinite(date.getTime()) || !Number.isFinite(today.getTime())) return null;
  const hours = date.getHours();
  const clock = `${hours < 12 ? '오전' : '오후'} ${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')}`;
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  const year = date.getFullYear() === today.getFullYear() ? '' : `${date.getFullYear()}년 `;
  return sameDay ? clock : `${year}${date.getMonth() + 1}월 ${date.getDate()}일 ${clock}`;
}

const usedPercentOf = window => Number.isFinite(window?.usedPercent) ? Math.min(100, Math.max(0, window.usedPercent)) : null;
/** Small usage ring: a reported value or grey '확인 안 됨' (never an invented 0%). Null when signed out. */
export function usageRingView(auth) {
  if (!auth?.isLoggedIn) return null;
  const usage = auth.usage && typeof auth.usage === 'object' ? auth.usage : null;
  const level = ['ok', 'warn', 'limit'].includes(usage?.level) ? usage.level : 'unknown';
  if (level === 'unknown') {
    return { level, percent: null, text: COMMON_STATUS_COPY.unknown, label: '사용 한도 확인 안 됨', title: '사용 한도 확인 안 됨 · 아직 보고된 사용량이 없습니다', stale: false, resetLabel: null };
  }
  const reported = [auth.rateLimits?.primary, auth.rateLimits?.secondary].map(usedPercentOf).filter(value => value !== null);
  const parsed = Number.parseInt(String(usage.percentLabel || '').match(/^(\d{1,3})%/)?.[1] ?? '', 10);
  const percent = level === 'limit' ? 100 : reported.length ? Math.floor(Math.max(...reported)) : Number.isFinite(parsed) ? Math.min(100, parsed) : null;
  const stale = usage.stale === true;
  const percentText = typeof usage.percentLabel === 'string' && usage.percentLabel ? usage.percentLabel : percent === null ? '사용량 확인 안 됨' : `${percent}% 사용`;
  const parts = [typeof usage.windowLabel === 'string' ? usage.windowLabel : null, percentText,
    typeof usage.resetLabel === 'string' ? usage.resetLabel : null, stale ? USAGE_STALE_NOTE_TEXT : null].filter(Boolean);
  return { level, percent, text: level === 'limit' ? '한도' : percent === null ? '?' : `${percent}%`,
    label: `사용 한도 ${parts.slice(0, 2).join(' ')}`.trim(), title: parts.join(' · '), stale, resetLabel: typeof usage.resetLabel === 'string' ? usage.resetLabel : null };
}

const ERROR_KIND_VALUES = ['auth', 'quota', 'permission', 'network', 'model', 'unknown'];
// Mirrors the runtime's public Claude allowlists and bounds. Incoming reset
// timestamps are already milliseconds; never parse provider strings here.
const RUN_RATE_LIMIT_STATUSES = ['allowed', 'allowed_warning', 'rejected'];
const RUN_RATE_LIMIT_WINDOWS = [
  ['fiveHour', '5시간 한도'], ['weekly', '주간 한도'], ['weeklyOpus', 'Opus 주간 한도'],
  ['weeklySonnet', 'Sonnet 주간 한도'], ['weeklyIncluded', '주간 포함 사용량 한도'], ['overage', '추가 사용량 한도'],
];
const rateLimitEpochMs = value => Number.isFinite(value) && value >= 946684800000 && value <= 253402300799999 ? Math.round(value) : null;
function publicRunRateLimit(value, ...envelopes) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.engineId !== 'claude'
    || !RUN_RATE_LIMIT_STATUSES.includes(value.status) || envelopes.some(envelope => !runEngineMatches(envelope, 'claude'))) return null;
  const fraction = (number, max) => Number.isFinite(number) ? Math.min(max, Math.max(0, number)) : null;
  return {
    engineId: 'claude', status: value.status,
    window: RUN_RATE_LIMIT_WINDOWS.some(([name]) => name === value.window) ? value.window : null,
    windowMinutes: Number.isSafeInteger(value.windowMinutes) && value.windowMinutes > 0 && value.windowMinutes <= 525600 ? value.windowMinutes : null,
    resetsAt: rateLimitEpochMs(value.resetsAt), utilization: fraction(value.utilization, 1), usedPercent: fraction(value.usedPercent, 100),
    overageStatus: RUN_RATE_LIMIT_STATUSES.includes(value.overageStatus) ? value.overageStatus : null,
    creditsRequired: value.creditsRequired === true, autoResume: false,
  };
}
function quotaErrorForRateLimit(rateLimit, error) {
  if (!rateLimit || rateLimit.status !== 'rejected' && !rateLimit.creditsRequired && error?.kind !== 'quota') return null;
  return { code: rateLimit.creditsRequired ? 'CLAUDE_CREDITS_REQUIRED' : 'CLAUDE_RATE_LIMIT', origin: 'claude', kind: 'quota',
    message: rateLimit.creditsRequired ? 'Claude 사용을 계속하려면 추가 사용량이 필요합니다.' : 'Claude 사용 한도에 도달했습니다.',
    retryAt: rateLimit.resetsAt };
}

// u1: the Claude CLI reports status "allowed_warning" early (recorded events: 42.5% of the 5-hour window, 44% of the week), long before a limit is near; "가까워졌습니다" at 44% was wrong. The warning
// level (and its wording) now needs the reported percent to reach this bar (the same 70 % the real-engine usage guard stops at); below it the same report reads as the plain "사용량을 확인했습니다" with the
// same window and percent. A warning with no reported percent stays a warning (nothing says it is far from the limit).
export const RATE_LIMIT_WARN_FROM_PERCENT = 70;
/** A reported quota observation, never availability proof or a resend action. */
export function runRateLimitNotice(run, now = Date.now()) {
  const rateLimit = publicRunRateLimit(run?.rateLimit, run);
  if (!rateLimit) return null;
  const level = rateLimit.status === 'rejected' || rateLimit.creditsRequired ? 'limit'
    : rateLimit.status === 'allowed_warning' && (rateLimit.usedPercent === null || rateLimit.usedPercent >= RATE_LIMIT_WARN_FROM_PERCENT) ? 'warn' : 'ok';
  const windowLabel = RUN_RATE_LIMIT_WINDOWS.find(([name]) => name === rateLimit.window)?.[1] || null;
  const at = Number.isFinite(now) && Number.isFinite(new Date(now).getTime()) ? now : Date.now();
  const clock = formatResetClock(rateLimit.resetsAt, at);
  const resetLabel = clock ? `${rateLimit.resetsAt > at ? '초기화 예정' : '보고된 초기화 시각'}: ${clock}` : null;
  const parts = [windowLabel, rateLimit.usedPercent === null ? null : `사용량 ${Math.round(rateLimit.usedPercent * 10) / 10}%`, resetLabel].filter(Boolean);
  const text = rateLimit.creditsRequired ? 'Claude 사용을 계속하려면 추가 사용량이 필요합니다.' : level === 'limit' ? 'Claude 사용 한도에 도달했습니다.'
    : level === 'warn' ? 'Claude 사용 한도에 가까워졌습니다.' : 'Claude 사용량을 확인했습니다.';
  return { kind: 'quota', level, text: `${text}${parts.length ? ` ${parts.join(' · ')}.` : ''}`,
    action: null, resetLabel, usedPercent: rateLimit.usedPercent };
}

// L91: Korean copy for bridge error codes that otherwise reached the screen as the bridge's English message
// (Claude conversations: resume, send, branch, one-time, Agent DM choices). One constant; owner approval pending.
export const BRIDGE_ERROR_TEXTS = Object.freeze({
  NATIVE_CWD_UNVERIFIED: '이 대화를 시작한 작업 폴더가 기록되지 않아 안전하게 이어갈 수 없습니다. 새 대화로 시작해 주세요.',
  CWD_CHANGE_UNSUPPORTED: 'Claude 대화는 시작한 폴더를 바꿀 수 없습니다. 다른 폴더에서는 새 대화로 시작해 주세요.',
  NATIVE_TOOL_MANIFEST_UNVERIFIED: '이 대화에 연결된 도구 목록을 확인하지 못해 이어가지 않았습니다. 새 대화로 시작해 주세요.',
  THREAD_NOT_FOUND: '이 대화는 이미 끝났거나 찾을 수 없습니다. 새 대화로 시작해 주세요.',
  ENGINE_BUSY: 'Claude가 이미 여러 대화를 처리하는 중입니다. 하나가 끝난 뒤 다시 시도해 주세요.',
  ENGINE_VERSION_UNSUPPORTED: '설치된 Claude 버전을 지원하지 않거나 확인하지 못했습니다. Claude를 업데이트한 뒤 다시 시도해 주세요.',
  ENGINE_UNAVAILABLE: 'AI 엔진에 연결되어 있지 않습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
  ENGINE_STALLED: '엔진이 요청을 받은 뒤 응답하지 않았습니다. 잠시 뒤 다시 시도해 주세요.',
  ENGINE_MISMATCH: '이 대화의 AI 엔진 정보가 서로 맞지 않아 보내지 않았습니다. 새 대화로 시작해 주세요.',
  NATIVE_ACCOUNT_UNVERIFIED: 'AI 엔진 계정을 확인하지 못했습니다. 기록은 읽을 수 있지만 계정을 확인한 뒤 다시 시도해 주세요.',
  NATIVE_ACCOUNT_MISMATCH: '이 대화는 지금 연결된 계정의 대화가 아닙니다. 원래 계정으로 연결한 뒤 이어가 주세요.',
  NATIVE_BINDING_MISMATCH: '이 대화의 연결 정보가 저장된 기록과 맞지 않아 이어가지 않았습니다. 새 대화로 시작해 주세요.',
  NATIVE_CONFIGURATION_MISMATCH: '이 대화의 설정이 바뀌어 이어가지 않았습니다. 설정을 확인하거나 새 대화로 시작해 주세요.',
  NATIVE_RUN_UNBOUND: '이 실행이 대화에 연결되어 있지 않아 이어가지 않았습니다. 새 대화로 시작해 주세요.',
  NATIVE_AUDIENCE_LOCKED: '이 대화는 대화 상대가 정해져 있어 이 방식으로 보낼 수 없습니다.',
  RESUME_REQUIRED: '대화를 먼저 다시 불러와야 합니다. 대화를 다시 열어 주세요.',
  CONVERSATION_NOT_FOUND: '이 컴퓨터에서 대화 기록을 찾지 못했습니다.',
  CHAT_CHOICE_SCOPE: '이 요청을 받을 수 있는, 쉬고 있는 확인된 Codex Agent 대화가 없습니다.',
  CHAT_CHOICE_INVALID: '선택지 형식이 올바르지 않습니다. 질문 1개와 공개 선택지 2~8개가 필요합니다.',
  CHAT_CHOICE_DUPLICATE: '이미 사용한 선택지 요청입니다. 새로 요청해 주세요.',
  MEMORY_DM_UNAVAILABLE: '이 요청을 받을 수 있는 확인된 Agent 대화가 없습니다.',
  RUN_IN_PROGRESS: '진행 중인 실행이 끝난 뒤 다시 시도해 주세요.',
  RUN_STARTING: '실행을 시작하는 중입니다. 잠시 뒤 다시 시도해 주세요.',
  RUNTIME_BUSY: '다른 작업을 처리하는 중입니다. 잠시 뒤 다시 시도해 주세요.',
  CONTEXT_HISTORY_UNVERIFIED: '저장된 자료 기록을 완전히 확인하지 못해 대화를 이어가지 않았습니다.',
  ACCOUNT_CHANGED: 'AI 엔진 계정이나 연결이 바뀌어 보내지 않았습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
  CONTEXT_CHANGED: 'AI 엔진 연결이나 계정이 바뀌었습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
  CHAT_STORE_UNAVAILABLE: '이 컴퓨터의 대화 기록 저장소를 사용할 수 없어 보내지 않았습니다.',
  CHAT_STORE_CORRUPT: '이 컴퓨터의 대화 기록에 문제가 있어 처리하지 못했습니다.',
  EMPTY_MESSAGE: '보낼 내용을 입력해 주세요.',
  CHAT_PICTURE_INPUT: '그림을 읽지 못했습니다. 그림을 빼고 다시 붙여 주세요.',
  CHAT_PICTURE_PROTECTED: '비밀번호나 로그인 정보가 들어 있을 수 있는 파일이라 붙이지 않았습니다.',
  CHAT_PICTURE_REDRAW: '이 그림은 보낼 수 있는 모양으로 바꾸지 못했습니다.',
  CHAT_PICTURE_LIMIT: '한 번에 그림은 5장까지 보낼 수 있습니다. 몇 장을 빼고 다시 보내 주세요.',
  CHAT_PICTURE_ENGINE: '이 대화의 AI 엔진에는 그림을 보낼 수 없습니다. 그림은 Codex나 Claude 대화에서 보낼 수 있습니다.',
  CHAT_PICTURE_MODEL: '고른 모델은 그림을 보지 못해 보내지 않았습니다. 모델을 바꾸거나 그림을 빼고 다시 보내 주세요.',
  CHAT_PICTURE_MISSING: '붙인 그림이 남아 있지 않아 보내지 않았습니다. 그림을 빼고 다시 붙여 주세요.',
  CHAT_PICTURE_ROOM_LIMIT: '이 대화에 보낸 그림이 많아 더 보낼 수 없습니다. 그림을 빼고 보내거나 새 대화에서 보내 주세요.',
  CHAT_PICTURE_STORE: '그림을 이 컴퓨터에 적어 두지 못해 보내지 않았습니다.',
  CHAT_PICTURE_NOT_NOW: '진행 중인 실행에는 그림을 보낼 수 없습니다. 답이 끝난 뒤 보내 주세요.',
  CHAT_PICTURE_FAILED: '그림을 처리하지 못했습니다. 다시 붙여 주세요.',
  HELD_ASK_GONE: '이 물음은 더는 기다리지 않아 답을 보내지 않았습니다.',
  APPROVAL_TEXT_UNREAD: '가려진 원래 글이 다 보이기 전이라 허용하지 않았습니다.',
  APPROVAL_NOT_WHOLE: '너무 길어 끝까지 보여 드릴 수 없어서 허용하지 않았습니다. 거절하고 나누어 해 달라고 해 주세요.',
  MESSAGE_TOO_LONG: '메시지가 너무 깁니다. 줄여서 다시 보내 주세요.',
  INRUN_MESSAGE_UNAVAILABLE: '진행 중인 실행은 지금 메시지를 받지 않습니다.',
  INRUN_REPLY_UNAVAILABLE: '진행 중인 실행이 답을 받지 못했습니다. 실행이 끝난 뒤 다시 시도해 주세요.',
  CLAUDE_START_FAILED: 'Claude를 시작하지 못했습니다. 연결 상태를 확인한 뒤 다시 시도해 주세요.',
  CLAUDE_SPAWN_FAILED: 'Claude를 실행하지 못했습니다. 설치와 연결 상태를 확인해 주세요.',
  CLAUDE_NOT_FOUND: 'Claude 실행 파일을 찾지 못했습니다. 설치를 확인해 주세요.',
  CLAUDE_TRANSPORT_BUSY: 'Claude가 다른 요청을 처리하는 중입니다. 끝난 뒤 다시 시도해 주세요.',
  CLAUDE_TRANSPORT_CLOSED: 'Claude와의 연결이 끊어졌습니다. 다시 시도해 주세요.',
  CLAUDE_WRITE_FAILED: 'Claude에 요청을 전달하지 못했습니다. 다시 시도해 주세요.',
  CLAUDE_WRITE_TOO_LARGE: '요청이 너무 커서 Claude에 전달하지 못했습니다. 내용을 줄여 주세요.',
  CLAUDE_CONTROL_TIMEOUT: 'Claude가 제때 응답하지 않았습니다. 잠시 뒤 다시 시도해 주세요.',
  CLAUDE_VERSION_UNSUPPORTED: '설치된 Claude 버전을 지원하지 않습니다. Claude를 업데이트해 주세요.',
  CLAUDE_VERSION_UNKNOWN: '설치된 Claude 버전을 확인하지 못했습니다. 설치를 확인해 주세요.',
  NATIVE_SCHEMA_MISMATCH: '지금 설치된 Codex로는 첨부를 함께 보낼 수 없습니다. 첨부를 빼고 보내 주세요.',
  // EGDESK_MULTIMODAL_DOCS (default off): only a bridge that takes documents answers these. What it says in Korean itself is shown as it came.
  ANTIGRAVITY_IMAGE_REJECTED: 'AI가 이 그림을 받지 않았습니다. 그림의 크기나 형식을 바꿔 다시 보내 주세요.',
  ANTIGRAVITY_INPUT_TOO_LARGE: '보낼 내용이 너무 커서 AI에 보내지 못했습니다. 글이나 첨부를 줄여 다시 보내 주세요.',
  ACP_WRITE_TOO_LARGE: '보낼 내용이 너무 커서 AI에 보내지 못했습니다. 글이나 첨부를 줄여 다시 보내 주세요.',
  INVALID_DOCUMENT_REFS: '첨부한 문서를 확인하지 못해 보내지 않았습니다. 첨부를 빼고 다시 첨부해 주세요.',
  DOCUMENT_REFS_ENGINE: '이 대화의 AI 엔진에는 문서를 이 방법으로 보낼 수 없습니다. 첨부를 빼고 다시 첨부해 주세요.',
  DOCUMENT_REFS_NOT_NOW: '진행 중인 실행에는 문서를 보낼 수 없습니다. 답이 끝난 뒤 보내 주세요.',
});
// Reasons the bridge gives in English, said as what happened and what to do. One code can carry several meanings, so an entry is known by the
// bridge's own words; `alone`: the code has one meaning and stands without them. `vague` names no cause: a Korean line already in front says more.
// The bridge's words stay under 자세히. One constant; owner approval pending.
export const BRIDGE_REASONS = Object.freeze([
  { code: 'CLAUDE_API_KEY_DETECTED', words: /An Anthropic API key is set in/, text: '이 컴퓨터에 Claude API 키가 설정되어 있습니다. 구독으로 실행할지 설정의 계정에서 확인해 주세요.' },
  { code: 'PROFILE_MODEL_UNAVAILABLE', words: /This Agent's model or reasoning effort is not offered to the signed-in account/, text: '이 Agent의 모델이나 추론 강도를 지금 계정에서 쓸 수 없습니다. 이 대화의 모델을 다시 골라 주세요.' },
  { code: 'UNSUPPORTED_INPUT', words: /accepts only inline PNG, JPEG, GIF or WebP images here/, text: '이 그림 형식은 보낼 수 없습니다. PNG, JPEG, GIF, WebP로 바꿔 주세요.' },
  { code: 'REQUEST_CONFLICT', words: /requestId was (?:already used for another request|reused with different content)/, text: '이미 보낸 요청입니다. 대화에서 확인해 주세요.' },
  { code: 'QA_POLICY_UNAVAILABLE', words: /Bounded execution requires a verified native policy contract/, text: '지금 설치된 Codex로는 웹 카드를 함께 보낼 수 없습니다. 붙인 웹 카드를 떼고 보내 주세요.' },
  { code: 'OWN_TOOLS_UNAVAILABLE', words: /EG-Desk tools are on but no engine folder is prepared/, text: 'EG-Desk 도구를 준비하지 못해 보내지 않았습니다. 앱을 다시 켜 주세요.' },
  { code: 'BRIDGE_INTERNAL_ERROR', words: /Bridge request could not be completed/, vague: true, text: '요청을 마치지 못했습니다. 다시 시도해 주세요. 계속되면 앱을 다시 켜 주세요.' },
  { code: 'CLAUDE_LINE_TOO_LONG', words: /Claude control response exceeded line limit/, text: 'Claude가 보낸 내용이 너무 길어 받지 못했습니다. 다시 시도해 주세요.' },
  { code: 'UNSUPPORTED_INTERACTION', words: /Codex requested an unsupported interaction; no permission was granted/, text: 'Codex가 물은 것을 EG-Desk에서 보여 드릴 수 없어 허락하지 않았습니다. 다른 방법으로 시켜 주세요.' },
  { code: 'UNSUPPORTED_APPROVAL_TARGET', words: /Approval target is unavailable; no permission was granted/, text: '무엇을 허락하는 요청인지 확인하지 못해 허락하지 않았습니다. 다시 시켜 주세요.' },
  { code: 'TOOL_PROVIDER_FAILED', words: /A tool provider failed; its raw diagnostic was withheld/, text: 'Agent가 쓸 도구를 준비하지 못했습니다. 다시 시켜 주세요.' },
  { code: 'BROWSER_WAIT_OUTCOME_UNKNOWN', words: /Browser action outcome is unknown; inspect the Card before retrying/, text: '웹 카드에서 한 일의 결과를 확인하지 못했습니다. 카드를 보고 다시 시켜 주세요.' },
  { code: 'COMMAND_RISK_SESSION_FORBIDDEN', words: /This command is high risk; it can be approved one time only/, alone: true, text: '위험한 명령이라 이번 한 번만 허용할 수 있습니다.' },
  { code: 'PROFILE_CEILING_FORBIDDEN', words: /This Agent profile does not allow that action/, alone: true, text: '이 Agent에게 막아 둔 일입니다. Agent 설정에서 바꿀 수 있습니다.' },
  { code: 'CAPTURE_LIMIT', words: /This source exceeds the local capture byte limit/, text: '파일이 너무 커서 붙이지 못했습니다. 필요한 부분만 붙여 주세요.' },
  { code: 'CAPTURE_LIMIT', words: /Captured content exceeds the byte limit/, text: '내용이 너무 길어 붙이지 못했습니다. 필요한 부분만 골라 붙여 주세요.' },
  { code: 'SOURCE_UNAVAILABLE', words: /Selected local file is protected/, text: '비밀번호나 로그인 정보가 들어 있을 수 있는 파일이라 붙이지 않았습니다. 첨부를 빼고 보내 주세요.' },
  { code: 'SOURCE_UNAVAILABLE', words: /Selected local file is missing or cannot be opened/, text: '파일을 찾을 수 없거나 열 수 없습니다. 첨부를 빼거나 파일을 다시 골라 주세요.' },
  { code: 'SOURCE_OUTSIDE_ROOT', words: /Selected file is outside configured context roots/, text: '연결한 폴더 밖의 파일입니다. 폴더를 연결하거나 파일을 다시 골라 주세요.' },
  { code: 'SOURCE_CHANGED', words: /The picked file was (?:changed|replaced); pick it again/, text: '고른 뒤 파일이 바뀌었습니다. 다시 골라 주세요.' },
  { code: 'SOURCE_CHANGED', words: /File changed during capture; retry capture/, text: '붙이는 동안 파일이 바뀌었습니다. 다시 보내 주세요.' },
  { code: 'CAPTURE_STALE', words: /The document changed; attach it again/, text: '붙인 뒤에 문서가 바뀌었습니다. 첨부를 빼고 다시 첨부해 주세요.' },
  { code: 'INVALID_CAPTURE_REF', words: /The chosen page or sheet is not in this document/, text: '고른 시트나 쪽이 이 문서에 없습니다. 첨부를 빼고 다시 첨부해 주세요.' },
  { code: 'INVALID_CAPTURE_REF', words: /This file is not read as a document/, text: '이 파일은 문서로 읽을 수 없습니다. 첨부를 빼고 보내 주세요.' },
  { code: 'CONTEXT_NOT_FOUND', words: /The immutable snapshot is missing; attach the source again explicitly/, text: '붙였던 자료의 사본이 없습니다. 다시 붙여 주세요.' },
  { code: 'CONTEXT_ENGINE_UNSUPPORTED', words: /Selected attachments are (?:unsupported|unavailable) for this engine|This bridge has no Claude context authority|Claude selected attachments are unavailable until/, alone: true,
    text: '이 AI는 첨부를 받지 못합니다. 첨부를 빼거나 다른 Agent에게 보내 주세요.' },
].map(Object.freeze));
const CODEX_UNREAD_TEXT = 'Codex를 아직 확인하지 못해 첨부를 함께 보낼 수 없습니다. 잠시 뒤 다시 보내거나, 첨부를 빼고 보내 주세요.';
// What the installed Codex refuses, Claude may take: it is named only where it can be used now, and for a web card only where this EG-Desk hands Claude web cards.
const orWithClaude = (code, text, codex) => (code === 'NATIVE_SCHEMA_MISMATCH' || code === 'QA_POLICY_UNAVAILABLE' && claudeBrowserCapable(codex?.chatCapabilities)) && claudeReady(codex)
  ? text.replace(/ 주세요\.$/, '거나, 새 대화에서 Claude로 보내 주세요.') : text;
const bridgeReason = (message, code = null) => {
  const words = typeof message === 'string' ? message : '';
  return BRIDGE_REASONS.find(row => row.words.test(words)) || (/[가-힣]/.test(words) ? null : BRIDGE_REASONS.find(row => row.alone && row.code === code)) || null;
};
/** The Korean reason for a bridge error whose cause is known by its words or its one-meaning code, or null. */
export const bridgeReasonText = error => bridgeReason(error?.message, error?.code)?.text ?? null;
// Codex names no code when it no longer has the conversation (for example after its record was removed); only its words say so.
const NATIVE_THREAD_GONE = /\b(?:no rollout found for thread id|thread not found)\b/i;
/** Korean text for a bridge error whose message is still the bridge's English text; null leaves the message as is. `codex`: the chat state, for a step that depends on what this computer has. */
export function bridgeErrorDisplayText(error, codex = null) {
  const code = NATIVE_THREAD_GONE.test(String(error?.message || '')) && !Object.hasOwn(BRIDGE_ERROR_TEXTS, error.code) ? 'THREAD_NOT_FOUND' : error?.code;
  if (typeof code !== 'string' || !Object.hasOwn(BRIDGE_ERROR_TEXTS, code)) return null;
  if (code === 'ENGINE_BUSY' && /one-time Claude conversations are open/.test(String(error?.message || ''))) return CLAUDE_FORK_EPHEMERAL_TEXTS.full; // claude-engine-adapter.mjs makeRoom
  if (/[가-힣]/.test(String(error?.message || ''))) return null;
  if (code === 'CHAT_PICTURE_ENGINE' && multimodalDocsOn(codex?.chatCapabilities)) {
    return /\bAntigravity\b/.test(String(error?.message || '')) ? ANTIGRAVITY_WITHOUT_PICTURES_TEXT : PICTURE_ENGINES_MULTIMODAL_TEXT; // antigravity-engine-adapter.mjs: a version that takes no pictures
  }
  const unread = code === 'NATIVE_SCHEMA_MISMATCH' && engineRows(codex?.engines).some(row => row.id === DEFAULT_CHAT_ENGINE_ID && row.versionSupported === null);
  return orWithClaude(code, unread ? CODEX_UNREAD_TEXT : BRIDGE_ERROR_TEXTS[code], codex);
}

// Why an engine stopped (helper contract: run.error.cause), said as what to do next. One constant; owner approval pending.
export const RUN_STOP_TEXTS = Object.freeze({
  'too-long': '대화가 너무 길어져 이어가지 못했습니다. 새 대화로 시작해 주세요.',
  budget: '정해 둔 사용량을 다 써서 멈췄습니다. 새 대화로 시작해 주세요.',
  'model-busy': '지금은 이 모델을 쓸 수 없습니다. 잠시 뒤 다시 보내 주세요.',
  'model-missing': '고른 모델을 찾지 못했습니다. 모델을 바꿔 다시 보내 주세요.',
  'answer-too-long': '답이 너무 길어 중간에 끊겼습니다. 나누어 요청해 주세요.',
  steps: '한 번에 할 수 있는 단계를 다 써서 멈췄습니다. 이어서 요청해 주세요.',
  refused: 'AI 엔진이 이 요청을 받아들이지 않았습니다. 내용을 바꿔 다시 보내 주세요.',
});
// The room itself is full or spent: the next step is another room. The same words sent again help only when the model was the trouble.
const RUN_STOP_NEW_ROOM = new Set(['too-long', 'budget']);
const RUN_STOP_RESEND = new Set(['model-busy', 'model-missing']);

/** Run error copy by kind (helper contract: run.error.kind, retryAt); a known cause is said in Korean with the engine's words as `detail`, any other keeps the reported text. */
export function runErrorNotice(error, usage = null, now = Date.now()) {
  if (!error) return null;
  if (typeof error === 'string') return { kind: 'unknown', text: redactChatSecrets(error), action: null };
  const kind = ERROR_KIND_VALUES.includes(error.kind) ? error.kind : 'unknown';
  const readError = error.code === 'ABORTED' && error.origin !== 'claude' ? null : claudeContextReadErrorText(error.code);
  if (readError) return { kind, text: readError, action: null };
  if (kind === 'auth') return { kind, text: '다시 로그인이 필요합니다.', action: 'login' };
  if (kind === 'quota') {
    if (error.origin === 'claude') {
      const notice = runRateLimitNotice({ rateLimit: { engineId: 'claude', status: 'rejected', resetsAt: error.retryAt,
        creditsRequired: error.code === 'CLAUDE_CREDITS_REQUIRED' } }, now);
      return { kind, text: notice.text, action: null };
    }
    const resetAt = Number.isFinite(error.retryAt) && error.retryAt > now ? error.retryAt
      : Number.isFinite(usage?.resetsAt) && usage.resetsAt > now ? usage.resetsAt : null;
    const clock = formatResetClock(resetAt, now);
    return { kind, text: clock ? `사용 한도에 도달했습니다. ${clock}에 다시 쓸 수 있습니다.` : '사용 한도에 도달했습니다. 다시 쓸 수 있는 시각은 아직 확인되지 않았습니다.', action: null };
  }
  const reason = bridgeReason(error.message);
  if (reason) return { kind, text: reason.text, action: null, detail: redactChatSecrets(error.message) };
  if (kind === 'permission') return { kind, text: '권한이 부족합니다.', action: null };
  if (kind === 'network') return { kind, text: '연결이 불안정합니다. 다시 시도해 주세요.', action: 'retry' };
  const computerControl = computerControlSendErrorText(error.code);
  if (computerControl) return { kind, text: computerControl, action: null };
  const safeMessage = typeof error.message === 'string' && error.message ? redactChatSecrets(error.message) : '';
  if (typeof error.cause === 'string' && Object.hasOwn(RUN_STOP_TEXTS, error.cause) && !/[가-힣]/.test(safeMessage)) {
    return { kind, text: RUN_STOP_TEXTS[error.cause], action: RUN_STOP_NEW_ROOM.has(error.cause) ? 'new-room' : null, detail: safeMessage || null,
      resend: RUN_STOP_RESEND.has(error.cause) };
  }
  return { kind, text: bridgeErrorDisplayText(error) || safeMessage || error.code || '실행 오류', action: null };
}

// What Firefox itself says when a request never got an answer. It names no cause a person can act on, so after a Korean line that already says what happened it is left out.
const BROWSER_REQUEST_ENGLISH = /[:\s]*(?:NetworkError when attempting to fetch resource|Failed to fetch|The operation was aborted|The operation timed out|The user aborted a request|signal is aborted without reason)[.\s]*$/;
export function withoutBrowserEnglish(value) {
  if (typeof value !== 'string' || !BROWSER_REQUEST_ENGLISH.test(value)) return value;
  const said = value.replace(BROWSER_REQUEST_ENGLISH, '');
  return !said || /[.!?]$/.test(said) ? said : `${said}.`;
}

// The app's own guidance is a Korean sentence, however long. An engine's words show as a run of English words, a structure or a path, and stay folded.
const appKoreanGuidance = text => text.length <= 200 && /[가-힣]/.test(text) && !/[\r\n{}<>\\]|:\/\//.test(text)
  && !/[A-Za-z][\w'’-]*(?:[\s,]+[A-Za-z][\w'’-]*){2}/.test(text) && /[.!?]$/.test(text);

// A line that says nobody knows whether the message went must keep saying so: a reason with "try again" in its place would send it twice.
const SEND_UNCONFIRMED = /^접수 여부를 확인하지 못했습니다/;

/** Compact conversation copy; the original remains available as detail/activity. */
// EG-Desk had already run the command of this message when the Agent's answer could not be begun (helper contract: ranCommand of the refusal). That stands
// first: "not sent" alone would read as if nothing had happened.
const COMMAND_RAN = /^명령(?:은 실행됐습니다\(종료 코드 -?\d+\)|은 실행하다 멈췄습니다|이 실행됐는지 알 수 없습니다)\.(?: Agent의 답은 시작하지 못했습니다\.)?/;
const NOTICE_UNSAID = '문제가 발생했습니다. 자세히를 확인해 주세요.';
export function sendFailureText(error, words) {
  const ran = error?.ranCommand;
  if (!ran || typeof ran !== 'object') return words;
  const came = ran.stopped === true ? '명령은 실행하다 멈췄습니다.' : Number.isInteger(ran.exitCode) ? `명령은 실행됐습니다(종료 코드 ${ran.exitCode}).` : '명령이 실행됐는지 알 수 없습니다.'; // cut off by time it may still end with a code; without a code it may never have started
  return [came, submissionFailureStatus(error) === 'unconfirmed' ? '' : 'Agent의 답은 시작하지 못했습니다.', words].filter(Boolean).join(' ');
}
export function chatOperationalNotice(value, { run = false, codex = null } = {}) {
  const raw = typeof value === 'string' ? redactChatSecrets(value) : '';
  if (!raw.trim()) return null;
  const ran = COMMAND_RAN.exec(raw)?.[0];
  if (ran) {
    const why = chatOperationalNotice(raw.slice(ran.length).trim(), { codex });
    return { text: why && why.text !== NOTICE_UNSAID ? `${ran} ${why.text}` : ran, detail: why?.detail ?? null };
  }
  const reason = bridgeReason(raw);
  if (reason) {
    const said = raw.slice(0, raw.search(reason.words)).replace(/[:\s]+$/, ''), korean = /[가-힣]/.test(said) && !/[A-Za-z]{3}/.test(said);
    return { text: korean && (reason.vague || SEND_UNCONFIRMED.test(said)) ? /[.!?]$/.test(said) ? said : `${said}.` : orWithClaude(reason.code, reason.text, codex), detail: raw };
  }
  const detail = withoutBrowserEnglish(raw) || raw;
  const conciseKorean = detail.length <= 90 && !/[\r\n]/.test(detail) && /[가-힣]/.test(detail);
  if (conciseKorean || appKoreanGuidance(detail)) return { text: detail, detail: null };
  return { text: run ? '실행을 마치지 못했습니다. 활동에서 확인해 주세요.' : NOTICE_UNSAID, detail };
}

// CHAT-09 one-time and branched conversations (helper contract: /chat/history
// threads[] and thread carry stateless and forkedFrom; /v1/state capabilities.chat
// lists 'stateless' and 'fork' when the bridge can do them).
const capabilityListed = (capabilities, name) => Array.isArray(capabilities) && capabilities.includes(name);
/** The room's session kind: 'stateless' (one-time), 'forked' (branched), or null for an ordinary room. */
export function chatSessionKind(thread) {
  if (thread?.stateless === true) return 'stateless';
  if (thread?.forkedFrom && typeof thread.forkedFrom === 'object' && typeof thread.forkedFrom.conversationId === 'string' && thread.forkedFrom.conversationId) return 'forked';
  return null;
}

// u1: a new DM room is named "Codex N" (peer "Codex") whatever engine will answer. Choosing another engine before the first send renames a room that still has that default name ("Claude N",
// peer "Claude"); a name the person changed is never touched. Returns { title, from, to } (the peer's old and new name) or null. `engineLabel` is the chosen engine's own label.
// u3 (D11): the number of a default room name ("Codex N", "Claude N") comes from one counter for every engine, but the counter is not saved: after a restart it starts again at 1 and a new room
// was named like an existing one ("Claude 1" twice), and a room renamed for another engine could take a name another room already had. The number is now one above the highest number any
// default-named room already has (never below the counter), so default names stay unique across engines and restarts. Names the person chose never count.
const DEFAULT_ROOM_NAME = /^(?:Codex|Claude|Antigravity|대화) (\d{1,6})$/;
export function nextDefaultRoomNumber(threads, counter = 0) {
  let highest = Number.isFinite(counter) ? Math.max(0, Math.floor(counter)) : 0;
  for (const thread of Array.isArray(threads) ? threads : []) {
    const match = DEFAULT_ROOM_NAME.exec(typeof thread?.title === 'string' ? thread.title : '');
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}
export function relabelDefaultRoom(thread, engineLabel, selfName = '나', { threads = null } = {}) {
  const label = typeof engineLabel === 'string' ? engineLabel.trim().slice(0, 40) : '';
  const match = /^(Codex|Claude|Antigravity)(?: (\d{1,6}))?$/.exec(typeof thread?.title === 'string' ? thread.title : '');
  if (!label || !match || thread.type !== 'dm' || chatThreadEngineLocked(thread)) return null;
  let title = match[2] ? `${label} ${match[2]}` : label;
  if (title === thread.title) return null;
  // u3: a name another room already has is not taken a second time
  if (match[2] && Array.isArray(threads) && threads.some(other => other && other.id !== thread.id && other.title === title)) title = `${label} ${nextDefaultRoomNumber(threads)}`;
  const peers = Array.isArray(thread.participants) ? thread.participants.filter(name => name !== selfName) : [];
  const from = peers.length === 1 && (peers[0] === match[1] || peers[0] === thread.title) ? peers[0] : null;
  return { title, from, to: from ? label : null };
}

/** The first line with words of what a person wrote, short enough for a name: no markdown signs, no @name in front, no https://, nothing secret. */
function firstLineAsName(content, limit = 40) {
  // Hidden before the lines are cut (a key block runs over many) and again without the markdown signs ("**비밀번호**: …").
  for (const line of redactChatSecrets(sliceChatUtf16Safe(content, 2000), '…').split(/\r?\n/)) {
    const plain = line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/(?:www\.)?/gi, '')
      .replace(/^\s*(?:(?:#{1,6}|>+|[-*+]|\d{1,3}[.)])\s+)+/, '').replace(/\*\*|__|~~|`/g, '').replace(/^\s*(?:@\S+\s+)+/, '');
    const words = redactChatSecrets(plain, '…').replace(/\s+/g, ' ').trim();
    if (/[\p{L}\p{N}]/u.test(words)) return words.length > limit ? `${sliceChatUtf16Safe(words, limit - 1).trimEnd()}…` : words;
  }
  return '';
}
/**
 * The name a room is shown by. A room nobody named is stored under its engine alone ("Codex", "Claude 3"), so a list of them reads the same on every row:
 * it goes by the first thing the person wrote in it. Only what is shown changes; the stored title stays, and a name the person gave always wins.
 */
export function roomShownName(thread) {
  const title = typeof thread?.title === 'string' ? thread.title : '';
  if (thread?.type !== 'dm' || !/^\s*(?:(?:Codex|Claude|Antigravity)(?: \d{1,6})?|새 대화)?\s*$/.test(title)) return title;
  for (const message of Array.isArray(thread.messages) ? thread.messages : []) {
    const name = message?.role === 'user' && typeof message.content === 'string' ? firstLineAsName(message.content) : '';
    if (name) return name;
  }
  return title;
}

/** L92 (EGDESK_REMEMBER_ENGINE): true when the bridge lists 'remember-engine'. */
export const rememberEngineListed = capabilities => Array.isArray(capabilities) && capabilities.includes('remember-engine');
/**
 * L92: the peer name ('Codex', 'Claude') of a room being created. Flag off (`remember` false): the recent engine's label, read as before for a room with no Agent.
 * Flag on: the room's own engine as chatThreadEngineId resolves it (a stored Agent's saved engine, else the remembered recent engine), so a new default room or Agent DM is
 * named for the engine that will answer it. Codex (or an unknown, unavailable engine) is always 'Codex'. Pure: `codex` is the window's codex state.
 */
export function newRoomPeerName(codex, { agentProfileId = null, profileEnabled = false, remember = false } = {}) {
  try {
    const thread = remember ? { agentProfileId, profileEnabled: profileEnabled === true } : {};
    const engineId = chatThreadEngineId(thread, codex || {});
    if (engineId === DEFAULT_CHAT_ENGINE_ID) return 'Codex';
    return chatEngineChoices(codex?.engines, codex?.authStatus).find(choice => choice.id === engineId)?.label || 'Codex';
  } catch { return 'Codex'; }
}

/** L79: the name a restored room without a stored title gets: its own engine's label ('Claude' for a Claude room), 'Codex' when the engine is unknown. Same words relabelDefaultRoom writes. */
export function defaultRoomEngineLabel(engineId, engines = null) {
  try {
    const id = isEngineId(engineId) ? engineId : DEFAULT_CHAT_ENGINE_ID;
    const row = chatEngineChoices(engines).find(choice => choice.id === id);
    const label = typeof row?.label === 'string' ? row.label.trim().slice(0, 40) : '';
    return label || (id === 'claude' ? 'Claude' : id === 'antigravity' ? ANTIGRAVITY_UI_TEXT.label : 'Codex');
  } catch { return 'Codex'; }
}

/** The '기록 없이 시작' switch on a new room: shown until the first send; on only when the bridge supports it. */
// u1: the switch is a Codex thing (its words name Codex) and an engine without the ephemeralThreads capability (Claude: the CLI keeps its own sessions) cannot start one: the send would be refused
// (STATELESS_UNSUPPORTED). With `codex` (the window's codex state) the room's engine is read from the engines list; an engine that lists capabilities without ephemeralThreads gets no switch
// (available/on false) and the note below, which is the first sentence of the existing STATELESS_UNSUPPORTED text (a proposal awaiting approval, see the report). Unknown engine or no
// capability list: as before.
export const STATELESS_ENGINE_UNSUPPORTED_NOTE = '이 AI 엔진은 기록 없이 시작을 지원하지 않습니다.';
// L81 (EGDESK_CLAUDE_FORK_EPHEMERAL), new texts awaiting approval; all new Claude-only wording lives in this one object.
export const CLAUDE_FORK_EPHEMERAL_TEXTS = Object.freeze({
  statelessOn: 'Claude에 대화 기록을 남기지 않습니다. 앱을 닫거나 모델·추론 강도를 바꾸면 이어서 대화하지 못하고, 분기할 수 없습니다. 이 화면의 대화 내용은 이 컴퓨터에 남습니다.',
  statelessOff: '켜면 일회성 대화로 시작합니다. Claude에 기록이 남지 않아 나중에 이어서 대화하지 못할 수 있습니다.',
  forkPoint: '이 AI 엔진은 마지막 응답에서만 분기할 수 있습니다.',
  forkMoved: '원본 대화가 먼저 이어져 이 지점에서 분기하지 못했습니다. 다시 분기해 주세요.',
  ended: '이 일회성 대화는 Claude 프로세스가 끝나 이어갈 수 없습니다. 앱을 닫거나 모델·추론 강도를 바꾸면 끝나고, Claude 로그인이 바뀌거나 연결이 끊겨도 끝납니다. 이 화면의 내용은 남아 있으니, 새 대화를 열어 이어서 질문해 주세요.',
  full: "'기록 없이 시작'한 Claude 대화가 너무 많이 열려 있습니다. 다 본 대화방을 삭제하면 새로 보낼 수 있습니다.",
});

/** L93: a Claude one-time (stateless) room whose process ended: THREAD_NOT_FOUND says why in Korean; any other room keeps its own text. */
export function chatStatelessEndedText(code, thread) {
  return code === 'THREAD_NOT_FOUND' && thread?.stateless === true ? CLAUDE_FORK_EPHEMERAL_TEXTS.ended : null;
}
export function chatStatelessStartView(thread, capabilities, codex = null) {
  let engineUnsupported = false;
  let claudeEngine = false;
  if (thread && codex && typeof codex === 'object') {
    try {
      const engineId = chatThreadEngineId(thread, codex);
      const choice = chatEngineChoices(codex.engines, codex.authStatus).find(row => row.id === engineId);
      engineUnsupported = !!choice && choice.capabilities.length > 0 && !choice.capabilities.includes('ephemeralThreads');
      claudeEngine = engineId === 'claude' && !engineUnsupported;
    } catch { engineUnsupported = false; }
  }
  const supported = capabilityListed(capabilities, 'stateless') && !engineUnsupported;
  const open = !!thread && !chatThreadEngineLocked(thread);
  const on = supported && open && thread.startStateless === true;
  const note = engineUnsupported ? STATELESS_ENGINE_UNSUPPORTED_NOTE : !Array.isArray(capabilities) ? 'Codex 연결을 확인한 뒤 고를 수 있습니다.'
    : !supported ? `지금 연결된 ${BRIDGE_PROGRAM_NAME}은 기록 없이 시작을 지원하지 않습니다.`
      : on ? (claudeEngine ? CLAUDE_FORK_EPHEMERAL_TEXTS.statelessOn : 'Codex에 대화 기록을 남기지 않습니다. 나중에 이어서 대화하지 못할 수 있고, 분기할 수 없습니다. 이 화면의 대화 내용은 이 컴퓨터에 남습니다.')
        : (claudeEngine ? CLAUDE_FORK_EPHEMERAL_TEXTS.statelessOff : '켜면 일회성 대화로 시작합니다. Codex에 기록이 남지 않아 나중에 이어서 대화하지 못할 수 있습니다.');
  return { available: supported && open, on, note };
}

/** Korean text for /chat/send one-time failures. */
export function chatStatelessErrorText(code) {
  if (code === 'STATELESS_REQUIRES_NEW') return '기록 없이 시작은 새 대화에서만 할 수 있습니다. 새 대화를 열어 다시 보내 주세요.';
  if (code === 'INVALID_STATELESS') return '기록 없이 시작 요청을 확인하지 못해 보내지 않았습니다.';
  if (code === 'STATELESS_UNSUPPORTED') return '이 AI 엔진은 기록 없이 시작을 지원하지 않습니다. 선택을 끄고 다시 보내 주세요.';
  if (code === 'STATELESS_SETTINGS_CHANGED') return '기록 없이 시작한 대화는 시작할 때의 Agent와 컴퓨터 조작 설정으로만 이어집니다. 되돌리거나 새 대화에서 보내 주세요.';
  if (code === 'STATELESS_UNVERIFIED') return 'Codex가 기록 없이 시작을 확인해 주지 않아 대화를 연결하지 않았습니다. 다시 보내거나 선택을 끄고 보내 주세요.';
  return null;
}

const BOUNDED_EXECUTION_MODES = ['readOnlyQa', 'browserBounded', 'fixtureBrowserQa'];
/** Did a message with a web card leave the conversation as it was? Its limit is its own (thisRunOnly). */
export const limitedToItsMessage = run => !run?.executionPolicy || run.executionPolicy.thisRunOnly === true;
/** A room whose whole conversation is bounded (QA, or a selected Browser in an earlier version): the bridge refuses to branch it. A limit that was one message's only does not count. */
export function chatThreadBounded(thread, runs = []) {
  if (thread?.executionBounded === true) return true;
  const lifted = thread?.liftedLimit && thread.liftedLimit === thread.conversationId ? thread.liftedLimit : null;
  return [...(Array.isArray(runs) ? runs : []), ...(Array.isArray(thread?.localRuns) ? thread.localRuns : [])].some(run => {
    if (limitedToItsMessage(run)) return false;
    const mode = run.executionPolicy.mode ?? run.executionPolicy;
    return BOUNDED_EXECUTION_MODES.includes(mode) && !(lifted && mode === 'browserBounded' && (run.conversationId ?? lifted) === lifted);
  });
}
/** An earlier version limited a whole conversation because its first message had a web card. The stored runs keep that mark; the bridge says with the history whether the limit still holds. */
export function withLiftedLimit(thread, history) {
  if (!thread || history?.liftedLimit === undefined) return thread;
  const { liftedLimit, ...room } = thread;
  if (!history.liftedLimit) return room;
  if ([room.conversationId, room.retainedNativeBinding?.conversationId].includes(history.liftedLimit)) delete room.executionBounded;
  return { ...room, liftedLimit: history.liftedLimit };
}

/** Where a message can branch from: its turn in this room's current conversation, else null. */
export function chatMessageForkPoint(thread, message) {
  if (!thread?.conversationId || !message || !['user', 'assistant'].includes(message.role)) return null;
  if (typeof message.runId !== 'string' || !message.runId) return null;
  if (message.conversationId && message.conversationId !== thread.conversationId) return null;
  return message.runId;
}

// L79: the one wording of "this room's engine cannot branch" (also the bridge's FORK_UNSUPPORTED text below).
export const FORK_ENGINE_UNSUPPORTED_NOTE = '이 AI 엔진은 대화 분기를 지원하지 않습니다.';
/** True only when the engine row of this room is listed WITH capabilities and threadFork is not among them (by capability, never by engine name; an unknown or empty row is not judged). */
function engineLacksFork(thread, engines) {
  if (!thread || !Array.isArray(engines)) return false;
  try {
    const choice = chatEngineChoices(engines, null).find(row => row.id === chatThreadEngineId(thread, { engines }));
    return !!choice && choice.capabilities.length > 0 && !choice.capabilities.includes('threadFork');
  } catch { return false; }
}

/**
 * Whether '대화 분기' / '이 지점에서 분기' can run now, and the reason shown
 * when it cannot. A one-time or bounded room never can; others wait for the
 * connection, the account and any running turn.
 */
export function chatForkAvailability(thread, { connected = false, auth = null, capabilities = null, busy = false, runs = [], fromTurnId = null, engines = null } = {}) {
  const no = reason => ({ available: false, reason });
  // L1 c19: a room on another engine profile is checked against that profile's sign-in and account, not the default sign-in
  const context = { engines };
  const signedIn = codexRoomOnOtherProfile(thread, context) ? !!codexSlotAccountKey(thread.engineProfileId, context) : !!auth?.isLoggedIn;
  if (!thread) return no('대화방을 찾지 못했습니다.');
  if (chatSessionKind(thread) === 'stateless') return no(`일회성 대화는 ${defaultRoomEngineLabel(chatThreadEngineId(thread, context), engines)}에 기록이 남지 않아 분기할 수 없습니다.`);
  if (chatThreadBounded(thread, runs)) return no('점검이나 브라우저 조작으로 제한해 실행한 대화는 분기할 수 없습니다.');
  if (!thread.conversationId) return no(nativeBindingHeld(thread) ? '이전 대화의 계정 소유를 확인한 뒤 분기할 수 있습니다.' : '아직 시작하지 않은 대화는 분기할 수 없습니다.');
  if (engineLacksFork(thread, engines)) return no(FORK_ENGINE_UNSUPPORTED_NOTE);
  if (!connected || !signedIn) return no('Codex에 연결해 로그인하면 분기할 수 있습니다.');
  if (!capabilityListed(capabilities, 'fork')) return no(`지금 연결된 ${BRIDGE_PROGRAM_NAME}은 대화 분기를 지원하지 않습니다.`);
  if (!canResumeNativeThread(thread, auth, context)) return no('지금 로그인한 계정의 대화인지 확인한 뒤 분기할 수 있습니다.');
  const from = fromTurnId ? (Array.isArray(runs) ? runs : []).find(run => run?.runId === fromTurnId && run.conversationId === thread.conversationId) : null;
  if (from && isRunBusy(from)) return no('이 응답이 끝난 뒤 이 지점에서 분기할 수 있습니다.');
  if (busy) return no('진행 중인 실행이 끝난 뒤 분기할 수 있습니다.');
  return { available: true, reason: null };
}

/** POST /chat/fork body: the source's native conversation, the new room's binding, and the turn to branch after. */
export function buildChatForkRequest(source, clientThreadId, fromTurnId = null, engineId = null) {
  const body = { conversationId: source.conversationId, clientThreadId };
  if (typeof fromTurnId === 'string' && fromTurnId) body.fromTurnId = fromTurnId;
  if (isEngineId(engineId)) body.engineId = engineId;
  return body;
}

/**
 * The new room after a 201/200 fork reply, or null when the reply does not
 * name a new conversation for this room. It keeps the source's verified
 * account so /chat/resume can load the branched history.
 */
export function forkedThreadFromResult(target, source, result) {
  const conversationId = typeof result?.conversationId === 'string' && result.conversationId ? result.conversationId : null;
  if (result?.accepted !== true || !conversationId || conversationId === source?.conversationId) return null;
  if (result.clientThreadId !== clientThreadBinding(target)) return null;
  const from = result.forkedFrom && typeof result.forkedFrom === 'object' ? result.forkedFrom : {};
  const text = value => typeof value === 'string' && value ? value : null;
  return {
    ...target,
    conversationId,
    localConversationId: text(result.localConversationId) || target.localConversationId || null,
    engineId: isEngineId(result.engineId) ? result.engineId : target.engineId,
    bindingAccountKey: source.bindingAccountKey || null,
    bindingState: knownCodexAccountKey(source.bindingAccountKey) ? 'verified' : 'live-unverified',
    retainedNativeBinding: null,
    stateless: false,
    startStateless: false,
    forkedFrom: {
      conversationId: text(from.conversationId) || source.conversationId,
      turnId: text(from.turnId),
      clientThreadId: text(from.clientThreadId) || clientThreadBinding(source),
    },
  };
}

/** The room a branch came from: same native conversation first, then its local binding. */
export function findForkSourceThread(threads, forkedFrom) {
  if (!forkedFrom || typeof forkedFrom !== 'object') return null;
  const rows = (Array.isArray(threads) ? threads : []).filter(thread => thread && typeof thread === 'object');
  const { conversationId, clientThreadId } = forkedFrom;
  const validClientId = typeof clientThreadId === 'string' && clientThreadId ? clientThreadId : null;
  return (typeof conversationId === 'string' && conversationId && rows.find(thread => thread.conversationId === conversationId || thread.retainedNativeBinding?.conversationId === conversationId))
    || (validClientId && rows.find(thread => thread.id === validClientId || thread.clientBindingId === validClientId
      || thread.retainedNativeBinding?.clientThreadId === validClientId
      || (typeof thread.id === 'string' && thread.id && validClientId.startsWith(`${thread.id}-binding-`))))
    || null;
}

/** Korean text for a failed /chat/fork; the bridge message stays internal. It names the AI of the room that was to be branched. */
export function chatForkErrorText(error, thread = null, engines = null) {
  const code = error?.code;
  const engineName = defaultRoomEngineLabel(chatThreadEngineId(thread, { engines }), engines);
  if (code === 'FORK_TARGET_EXISTS') return '분기할 새 대화방이 이미 쓰이고 있습니다. 다시 분기해 주세요.';
  if (code === 'FORK_BOUNDED_FORBIDDEN') return '점검이나 브라우저 조작으로 제한해 실행한 대화는 분기할 수 없습니다.';
  if (code === 'FORK_STATELESS_FORBIDDEN') return `일회성 대화는 ${engineName}에 기록이 남지 않아 분기할 수 없습니다.`;
  if (code === 'FORK_POINT_UNSUPPORTED') return CLAUDE_FORK_EPHEMERAL_TEXTS.forkPoint;
  if (code === 'FORK_SOURCE_MOVED') return CLAUDE_FORK_EPHEMERAL_TEXTS.forkMoved;
  if (code === 'FORK_UNSUPPORTED') return FORK_ENGINE_UNSUPPORTED_NOTE;
  if (code === 'RUN_IN_PROGRESS') return '진행 중인 실행이 끝난 뒤 분기할 수 있습니다.';
  if (code === 'CONVERSATION_NOT_FOUND') return '원본 대화의 기록을 이 컴퓨터에서 찾지 못해 분기하지 못했습니다.';
  if (code === 'NATIVE_ACCOUNT_MISMATCH') return '지금 로그인한 계정의 대화가 아니어서 분기할 수 없습니다.';
  if (code === 'LOGIN_REQUIRED') return '로그인한 뒤 분기할 수 있습니다.';
  if (code === 'CHAT_STORE_UNAVAILABLE') return '이 컴퓨터의 대화 기록 저장소를 열 수 없어 분기하지 못했습니다.';
  if (code === 'INVALID_THREAD_RESPONSE' || code === 'THREAD_MISMATCH') return `${engineName}의 분기 결과를 확인하지 못했습니다. 원본 대화는 그대로입니다.`;
  if (!error?.status) return `${BRIDGE_PROGRAM_NAME}에 연결하지 못해 분기하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.`;
  return '대화를 분기하지 못했습니다. 원본 대화는 그대로입니다. 잠시 뒤 다시 시도해 주세요.';
}

// CU-07 inherited external tools (helper contract: /v1/state.inheritedMcp is
// null when unknown, else [{ name, enabled, status, controlsExternal, kind }];
// SSE codex { type: 'mcp.inherited', inheritedMcp } replaces it).
const MCP_STATUS_TEXT = [['connected', '연결됨'], ['starting', '시작 중'], ['notStarted', '시작 전'], ['available', '사용 가능'],
  ['authenticationRequired', COMMON_STATUS_COPY.loginRequired], ['failed', '실패'], ['cancelled', '취소됨'], ['disabled', '꺼짐']];
const MCP_STATUS_TONE = { connected: 'ok', available: 'ok', starting: 'idle', notStarted: 'idle', authenticationRequired: 'warn', failed: 'warn', cancelled: 'off', disabled: 'off' };
const MCP_KIND_TEXT = [['browser', '브라우저 제어'], ['desktop', '컴퓨터 조작'], ['repl', '코드 실행'], ['other', '기타']];
/**
 * Settings rows for the inherited tools: Korean status and kind; 'unknown' when
 * the bridge cannot say. With computer control off (CU-01), a tool that can
 * drive this Mac reads 'EG-Desk 대화에서는 꺼짐' instead of its connection state.
 */
export function inheritedMcpView(value, { computerControl = null } = {}) {
  if (!Array.isArray(value)) return { status: 'unknown', rows: [] };
  const controlOff = normalizeComputerControl(computerControl)?.policy === 'off';
  const rows = value.filter(row => row && typeof row === 'object' && typeof row.name === 'string' && row.name.trim()).slice(0, 64).map(row => {
    const status = lookup(MCP_STATUS_TEXT, row.status) ? row.status : null;
    const kind = lookup(MCP_KIND_TEXT, row.kind) ? row.kind : 'other';
    const off = controlOff && kind === 'desktop';
    return {
      name: row.name.trim().slice(0, 80),
      statusLabel: off ? COMPUTER_CONTROL_OFF_ROW_TEXT : status ? lookup(MCP_STATUS_TEXT, status) : COMMON_STATUS_COPY.unknown,
      tone: off ? 'off' : status ? MCP_STATUS_TONE[status] : 'idle',
      kind, kindLabel: lookup(MCP_KIND_TEXT, kind),
      controlsExternal: row.controlsExternal === true,
      controlOff: off,
    };
  });
  return { status: rows.length ? 'listed' : 'empty', rows };
}

// CU-01 stage 1 computer control (helper contract: /v1/state.computerControl
// { policy: 'inherit'|'off', verified: true|false|null }; SSE codex
// { type: 'computer.control', computerControl } replaces it; POST
// /settings/computer-control { policy } -> 200 { policy, verified } |
// 400 INVALID_COMPUTER_CONTROL_POLICY | 403 SETTINGS_LOOPBACK_REQUIRED; a send the
// bridge could not confirm fails with COMPUTER_CONTROL_UNVERIFIED). The screen
// shows the bridge's value as it is (today 'inherit') and decides nothing.
export const COMPUTER_CONTROL_POLICIES = Object.freeze(['inherit', 'off']);
export const COMPUTER_CONTROL_APPLY_NOTE = '다음에 보내는 메시지부터 적용됩니다';
export const COMPUTER_CONTROL_OFF_ROW_TEXT = 'EG-Desk 대화에서는 꺼짐';
export const COMPUTER_CONTROL_UNVERIFIED_TEXT = '컴퓨터 조작이 꺼졌는지 확인하지 못해 보내지 않았습니다';
/** { policy, verified } as the bridge reports it, or null when it does not say. */
export function normalizeComputerControl(value) {
  if (!value || typeof value !== 'object' || !COMPUTER_CONTROL_POLICIES.includes(value.policy)) return null;
  // persisted (bridge with a settings store): false when the choice holds only until the bridge restarts.
  return { policy: value.policy, verified: typeof value.verified === 'boolean' ? value.verified : null,
    ...(typeof value.persisted === 'boolean' ? { persisted: value.persisted } : {}) };
}
export const COMPUTER_CONTROL_UNSAVED_TEXT = '이번 실행에서만 적용(저장 안 됨)';
export const COMPUTER_CONTROL_SAVED_TEXT = '설정을 저장했습니다. EG-Desk를 다시 시작해도 그대로입니다.';
export const COMPUTER_CONTROL_SAVE_FAILED_TEXT = '아직 저장하지 못했습니다. 이번 실행에서만 적용됩니다. 잠시 뒤 다시 저장해 주세요.';
// The bridge applied the choice but could not save it: it holds until the bridge restarts.
const computerControlUnsaved = current => current.persisted === false
  ? { label: COMPUTER_CONTROL_UNSAVED_TEXT, note: 'EG-Desk를 다시 시작하면 전에 저장된 설정으로 돌아갈 수 있습니다.', action: '다시 저장' } : null;
/** Everything the Settings '컴퓨터 조작' row draws. */
export function computerControlView(value) {
  const current = normalizeComputerControl(value);
  if (!current) {
    return { status: 'unknown', policy: null, on: false, available: false, statusLabel: '확인할 수 없음', check: null,
      note: 'Codex 연결이 준비되면 다시 확인합니다.' };
  }
  if (current.policy === 'inherit') {
    return { status: 'inherit', policy: 'inherit', on: true, available: true, statusLabel: '켜 둠 · 내 Codex 설정 그대로', check: null,
      note: '내 Codex 설정에서 켜 둔 컴퓨터 조작 도구를 EG-Desk 대화의 Agent도 쓸 수 있습니다. 쓸 때마다 대화에 횟수가 남습니다.',
      unsaved: computerControlUnsaved(current) };
  }
  const check = current.verified === true ? { label: '꺼진 것을 확인함', tone: 'ok' }
    : current.verified === false ? { label: '확인 실패', tone: 'warn' } : { label: '아직 확인 안 됨', tone: 'idle' };
  return { status: 'off', policy: 'off', on: false, available: true, statusLabel: COMPUTER_CONTROL_OFF_ROW_TEXT, check,
    note: '대화를 보낼 때마다 꺼졌는지 확인하고, 확인이 안 되면 보내지 않습니다. Codex 앱 설정은 바뀌지 않습니다.',
    unsaved: computerControlUnsaved(current) };
}
/**
 * POST /settings/computer-control for a real change, or null (unknown, or not a
 * policy). The same policy is sent again only while the bridge reports it
 * unsaved (persisted: false): the bridge then retries the save.
 */
export function buildComputerControlRequest(value, policy) {
  const current = normalizeComputerControl(value);
  if (!current || !COMPUTER_CONTROL_POLICIES.includes(policy)) return null;
  if (policy === current.policy && current.persisted !== false) return null;
  return { path: '/settings/computer-control', body: { policy } };
}
/** Korean text for a refused switch; the setting stays as it was. */
export function computerControlErrorText(error) {
  const code = error?.code;
  if (code === 'INVALID_COMPUTER_CONTROL_POLICY') return '바꿀 수 없는 값이라 설정을 그대로 두었습니다.';
  if (code === 'SETTINGS_LOOPBACK_REQUIRED' || error?.status === 403) return '이 컴퓨터의 EG-Desk에서만 바꿀 수 있습니다. 설정은 그대로입니다.';
  if (error?.status === 404 || error?.status === 405) return '지금 연결된 EG-Desk는 이 설정을 지원하지 않습니다.';
  if (!error?.status) return 'EG-Desk에 연결하지 못해 바꾸지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.';
  return '설정을 바꾸지 못했습니다. 잠시 뒤 다시 시도해 주세요.';
}
/** Korean text for /chat/send refused because computer control could not be confirmed off. */
export function computerControlSendErrorText(code) {
  if (code === 'COMPUTER_CONTROL_UNVERIFIED') return `${COMPUTER_CONTROL_UNVERIFIED_TEXT}. 잠시 뒤 다시 보내거나 설정의 컴퓨터 조작 상태를 확인해 주세요.`;
  return null;
}
// An activity row of an MCP tool call names what its server can drive (detail.controlKind).
const MCP_CONTROL_BADGES = [['computer', '컴퓨터 조작'], ['browser', '브라우저 제어'], ['repl', '코드 실행']];
/** The badge for an mcpToolCall row, or null; no argument text is ever read. */
export function mcpControlBadge(activity) {
  if (activity?.kind !== 'mcpToolCall' || !activity.detail || typeof activity.detail !== 'object') return null;
  const label = lookup(MCP_CONTROL_BADGES, activity.detail.controlKind);
  return label ? { kind: activity.detail.controlKind, label } : null;
}
/** The name of an activity row. The bridge writes a few of its own in English, also in records already saved; the person reads them in Korean. */
export function activityTitle(activity) {
  const title = typeof activity?.title === 'string' ? activity.title : '';
  if (activity?.kind === 'fileChange') return title.replace(/^File changes \((\d+)\)$/, '파일 변경 $1건');
  if (activity?.kind === 'commandExecution') return title === 'Command' ? '명령' : title;
  if (activity?.kind === 'summary') return title === 'Summary' ? '요약' : title;
  if (activity?.kind === 'plan') return title === 'Plan' ? '계획' : title;
  return title;
}
/**
 * The badge drawn beside an activity title: none when the title already names
 * it (the bridge titles computer-control rows '컴퓨터 조작 · {tool}'), so one
 * row says '컴퓨터 조작' once.
 */
export function activityControlBadge(activity) {
  const badge = mcpControlBadge(activity);
  return badge && !(typeof activity.title === 'string' && activity.title.startsWith(badge.label)) ? badge : null;
}

// CU-01 (Q1 (다)) how often an answer drove this Mac (helper contract 0387f73:
// run.computerUse { calls, lastAt: ms | null, servers: ≤8 names, active } on
// snapshots and stored runs, absent when the run never drove the Mac; SSE
// chat.event 'computer.used' details { runId, calls, lastAt, active } after a
// call starts or ends, with active false before run.completed and
// run.unavailable; run.started details.computerControl { policy } for an
// ordinary Codex run; mcpToolCall rows carry sizes only: argumentsBytes,
// resultImageCount, resultTextBytes). No call content ever reaches the screen.
export const COMPUTER_USE_ACTIVE_TEXT = '컴퓨터 조작 중';
const MAX_COMPUTER_SERVERS = 8;
/** { calls, lastAt, servers, active } as the bridge reports it, or null. */
export function publicComputerUse(value) {
  if (!value || typeof value !== 'object') return null;
  return {
    calls: Number.isSafeInteger(value.calls) && value.calls >= 0 ? value.calls : 0,
    lastAt: isValidChatDateMs(value.lastAt) && value.lastAt > 0 ? value.lastAt : null,
    servers: (Array.isArray(value.servers) ? value.servers : []).filter(name => typeof name === 'string' && name.trim())
      .map(name => name.trim().slice(0, 120)).slice(0, MAX_COMPUTER_SERVERS),
    active: value.active === true,
  };
}
const isComputerActivity = activity => mcpControlBadge(activity)?.kind === 'computer';
const clockText = at => {
  if (!isValidChatDateMs(at)) return '';
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
};
/**
 * The one line under an answer whose run drove this Mac: '이 답변에서 컴퓨터를
 * N번 조작했어요 · 마지막 HH:MM', or null when it never did. While a call is in
 * progress the working bubble says '컴퓨터 조작 중', so the line only counts
 * ('이 답변에서 컴퓨터 조작 N번 · …') and is tinted. activityId is the run's
 * latest computer-control row, where pressing the line goes.
 */
export function computerUseView(run, { formatTime = clockText } = {}) {
  const use = publicComputerUse(run?.computerUse);
  const active = !!use?.active && isRunBusy(run);
  if (!use || (use.calls <= 0 && !active)) return null;
  const time = use.lastAt ? formatTime(use.lastAt) : null;
  const head = active ? `이 답변에서 컴퓨터 조작 ${use.calls}번` : `이 답변에서 컴퓨터를 ${use.calls}번 조작했습니다`;
  const text = [head, time ? `마지막 ${time}` : null].filter(Boolean).join(' · ');
  const rows = (Array.isArray(run.activities) ? run.activities : []).filter(isComputerActivity);
  return { calls: use.calls, active, lastAt: use.lastAt, text, label: `${text}${active ? ' · 지금 조작 중' : ''} · 활동 기록에서 보기`, activityId: rows.at(-1)?.id || null };
}
/** The activity record's line under a run head: count and tools, or the policy it ran under; null when unknown. */
export function computerUseRunLine(run, { formatTime = clockText } = {}) {
  const use = publicComputerUse(run?.computerUse);
  if (use && use.calls > 0) {
    return [`컴퓨터 조작 ${use.calls}번`, use.lastAt ? `마지막 ${formatTime(use.lastAt)}` : null,
      use.active && isRunBusy(run) ? '지금 조작 중' : null, use.servers.length ? use.servers.join(', ') : null].filter(Boolean).join(' · ');
  }
  if (run?.computerControl?.policy === 'off') return '컴퓨터 조작 끈 채로 실행';
  if (run?.computerControl?.policy === 'inherit') return '컴퓨터 조작은 Codex 설정 따름 · 이 실행에 기록된 조작 없음';
  return null;
}
const byteText = bytes => bytes < 1024 ? `${bytes}바이트`
  : bytes < 1024 * 1024 ? `${Number((bytes / 1024).toFixed(1))}KB` : `${Number((bytes / 1024 / 1024).toFixed(1))}MB`;
const sizeOf = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
/**
 * The detail line of an MCP call row: '{server} · 인자 N바이트 · 화면 N장 ·
 * 글 N바이트 · N초', sizes and counts only; null for other rows.
 */
export function mcpCallDetailText(activity) {
  if (activity?.kind !== 'mcpToolCall' || !activity.detail || typeof activity.detail !== 'object') return null;
  const { server, argumentsBytes, resultImageCount, resultTextBytes, durationMs } = activity.detail;
  const parts = [typeof server === 'string' && server.trim() ? server.trim().slice(0, 120) : null];
  if (sizeOf(argumentsBytes) !== null) parts.push(`인자 ${byteText(argumentsBytes)}`);
  if (sizeOf(resultImageCount) !== null) parts.push(`화면 ${resultImageCount}장`);
  if (sizeOf(resultTextBytes)) parts.push(`글 ${byteText(resultTextBytes)}`);
  if (Number.isFinite(durationMs) && durationMs >= 0) parts.push(durationMs < 1000 ? `${Math.round(durationMs)}ms` : `${Number((durationMs / 1000).toFixed(1))}초`);
  const text = parts.filter(Boolean).join(' · ');
  return text || null;
}

// CHAT-06 Await task list (helper contract: GET /tasks/state?graphId= -> { graph,
// native: { boardId, scope }, board }; SSE codex { type: 'task.graph', graphId,
// change, graph } with graph as the state route shows it, { type: 'task.native' }
// as a hint to read the state again, { type: 'task.plan', plan } with step titles;
// POST /tasks/continue { boardId, scope, taskId, gateId } for one waiting or
// expired outside gate -> 200 state | 409 TASK_GATE_STALE; POST /tasks/approval
// { boardId, scope, taskId, approvalId, decision: 'approved'|'rejected' } with the
// approvalId from state.native.approvals; POST /tasks/resume { boardId, scope }
// after a bridge restart left the graph on recoveryHold). The screen keeps only
// the graphs it has seen, at most TASK_BOARD_LIMIT, first seen first, and shows
// only graphs that were started (an Agent's plan joins once approved). No task,
// gate, approval or source ID and no English status ever reaches the screen text.
export const TASK_BOARD_LIMIT = 12;
const TASK_REF = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const TASK_SCOPE_KEYS = ['graphId', 'requestId', 'runId', 'parentTaskId', 'requestedBy'];
const TASK_STATUS_TEXT = [['queued', '대기 중'], ['waiting-on-dependency', '대기 중'], ['approval-required', '대기 중'],
  ['ready', '준비됨'], ['running', '실행 중'], ['completed', '완료'], ['failed', '실패'], ['cancelled', '취소']];
const TASK_WAITING_STATUSES = ['queued', 'waiting-on-dependency', 'approval-required', 'ready'];
const TASK_DONE_STATUSES = ['completed', 'failed', 'cancelled'];
const TASK_GATE_KEYS = ['gateId', 'kind', 'status', 'taskId', 'origin', 'pathPrefix', 'root', 'relativeGlob', 'label',
  'satisfiedBy', 'satisfiedAt', 'expiresAt', 'expiredAt', 'requested', 'response'];
/** Outside conditions the user may continue by hand; an upstream task or an approval never. */
export const TASK_CONTINUE_GATE_KINDS = Object.freeze(['userAction', 'oauth', 'file', 'terminalExit']);
export const taskRef = value => typeof value === 'string' && TASK_REF.test(value);
const taskLine = (value, max) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const taskTime = value => {
  const at = typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};

/** Korean word for a task status; an unknown value never shows as the raw token. */
export const taskStatusText = status => lookup(TASK_STATUS_TEXT, status) || '상태 확인 중';

const TASK_QUEUE_TEXT = Object.freeze([['local-host-pressure', '대기 중 · 이 컴퓨터의 CPU 사용량이 높음'],
  ['task-concurrency-limit', '대기 중 · 동시 실행 한도']]);

// Only the fields the list shows are kept from a frame or state read.
function taskGraphShape(graph) {
  if (!graph || typeof graph !== 'object' || !taskRef(graph.graphId) || !Array.isArray(graph.tasks) || graph.tasks.length > 256) return null;
  const tasks = [];
  for (const raw of graph.tasks) {
    if (!raw || typeof raw !== 'object' || !taskRef(raw.taskId) || tasks.some(task => task.taskId === raw.taskId)) continue;
    const gates = (Array.isArray(raw.gates) ? raw.gates : []).slice(0, 272)
      .filter(gate => gate && typeof gate === 'object' && typeof gate.gateId === 'string' && typeof gate.kind === 'string')
      .map(gate => Object.fromEntries(TASK_GATE_KEYS.filter(key => gate[key] !== undefined)
        // Copy only the public question schema. Invalid descriptors keep an
        // explicit null sentinel; dropping them would turn a question into a
        // legacy no-answer gate. Never retain an answer or a private textRef.
        .map(key => [key, key === 'response' ? taskGateView(gate).response : gate[key]])));
    tasks.push({ taskId: raw.taskId, status: typeof raw.status === 'string' ? raw.status : null, approvalRequested: raw.approvalRequested === true, gates,
      ...(raw.status === 'ready' && lookup(TASK_QUEUE_TEXT, raw.queueReason) ? { queueReason: raw.queueReason } : {}) });
  }
  return {
    ...Object.fromEntries(TASK_SCOPE_KEYS.map(key => [key, graph[key] ?? null])),
    activated: graph.activated === true, cancelRequested: graph.cancelRequested === true, recoveryHold: graph.recoveryHold === true,
    tasks,
  };
}
function taskScopeShape(scope) {
  if (!scope || typeof scope !== 'object') return null;
  const ok = TASK_SCOPE_KEYS.every(key => key === 'parentTaskId' ? scope[key] === null || taskRef(scope[key]) : taskRef(scope[key]));
  return ok ? Object.fromEntries(TASK_SCOPE_KEYS.map(key => [key, scope[key]])) : null;
}
const taskGraphDone = graph => !!graph && graph.tasks.every(task => TASK_DONE_STATUSES.includes(task.status));

export const createTaskBoard = () => ({ graphs: [], seen: 0 });
export const taskBoardEntry = (board, graphId) => (board?.graphs || []).find(entry => entry.graphId === graphId) || null;

// One entry per graph. rev counts graph updates so an older state read cannot
// replace a newer SSE frame.
function upsertTaskEntry(board, graphId, change) {
  const current = board && Array.isArray(board.graphs) ? board : createTaskBoard();
  const existing = taskBoardEntry(current, graphId);
  const seen = (current.seen || 0) + (existing ? 0 : 1);
  const entry = { ...(existing || { graphId, graph: null, rev: 0, stateRev: 0, boardId: null, scope: null, titles: {}, planTitle: null, approvals: [], order: seen }), ...change(existing) };
  let graphs = existing ? current.graphs.map(row => row.graphId === graphId ? entry : row) : [...current.graphs, entry];
  // Over the limit: a finished graph leaves first, then one nobody started, then the oldest.
  while (graphs.length > TASK_BOARD_LIMIT) {
    const drop = graphs.find(row => row.graphId !== graphId && taskGraphDone(row.graph))
      || graphs.find(row => row.graphId !== graphId && row.graph && row.graph.activated !== true) || graphs.find(row => row.graphId !== graphId);
    graphs = graphs.filter(row => row !== drop);
  }
  return { graphs, seen };
}

/** A task.graph frame (or a state read's graph): the graph as shown now. */
export function taskBoardWithGraph(board, graph) {
  const shaped = taskGraphShape(graph);
  if (!shaped) return board || createTaskBoard();
  return upsertTaskEntry(board, shaped.graphId, existing => ({ graph: shaped, rev: (existing?.rev || 0) + 1 }));
}

/**
 * GET /tasks/state or a POST /tasks/* reply: the Board and exact scope the
 * continue request needs, the approval requests the graph has issued, and the
 * graph unless a newer frame arrived since the read began (ifRev = the entry's
 * rev when the read started).
 */
export function taskBoardWithState(board, payload, { ifRev } = {}) {
  const shaped = taskGraphShape(payload?.graph);
  if (!shaped) return board || createTaskBoard();
  const boardId = taskRef(payload?.native?.boardId) ? payload.native.boardId : null;
  const scope = taskScopeShape(payload?.native?.scope);
  const approvals = Array.isArray(payload?.native?.approvals) ? payload.native.approvals
    .filter(item => taskRef(item?.approvalId) && taskRef(item?.taskId) && typeof item.status === 'string').slice(-256)
    .map(item => ({ approvalId: item.approvalId, taskId: item.taskId, status: item.status })) : null;
  return upsertTaskEntry(board, shaped.graphId, existing => {
    const fresh = ifRev === undefined || (existing?.rev || 0) === ifRev;
    const nextRev = fresh ? (existing?.rev || 0) + 1 : (existing?.rev || 0);
    const approvalsFresh = ifRev === undefined || (Number.isSafeInteger(ifRev) && ifRev >= (existing?.stateRev || 0));
    const nextStateRev = ifRev === undefined ? nextRev : Math.max(existing?.stateRev || 0, Math.min(nextRev, ifRev + 1));
    return { ...(fresh ? { graph: shaped, rev: nextRev } : {}),
      ...(approvalsFresh && approvals ? { approvals, stateRev: nextStateRev } : {}),
      ...(boardId ? { boardId } : {}), ...(scope && scope.graphId === shaped.graphId ? { scope } : {}) };
  });
}

/** A task.plan frame: step titles (and the plan's Board) for that graph. */
export function taskBoardWithPlan(board, plan) {
  if (!plan || typeof plan !== 'object' || !taskRef(plan.graphId) || !Array.isArray(plan.tasks)) return board || createTaskBoard();
  const titles = Object.fromEntries(plan.tasks.filter(task => taskRef(task?.taskId) && taskLine(task.title, 200))
    .slice(0, 256).map(task => [task.taskId, taskLine(task.title, 200)]));
  const scope = taskScopeShape(plan.scope);
  return upsertTaskEntry(board, plan.graphId, () => ({ titles, planTitle: taskLine(plan.title, 200) || null,
    ...(taskRef(plan.boardId) ? { boardId: plan.boardId } : {}), ...(scope && scope.graphId === plan.graphId ? { scope } : {}) }));
}

export function taskBoardWithout(board, graphId) {
  const current = board && Array.isArray(board.graphs) ? board : createTaskBoard();
  return { ...current, graphs: current.graphs.filter(entry => entry.graphId !== graphId) };
}

/** Graphs still worth reading again (any task not finished). */
export const taskBoardOpenGraphIds = board => (board?.graphs || [])
  .filter(entry => !entry.graph || !taskGraphDone(entry.graph)).map(entry => entry.graphId);

// A graph nobody started yet (an Agent's plan before approval) is not a task to wait on.
const taskBoardShown = board => (board?.graphs || []).filter(entry => entry.graph?.activated === true);

/** '진행 N건 · 대기 M건' (running; not started yet), or what finished when nothing is left. */
export function taskBoardSummary(board) {
  const tasks = taskBoardShown(board).flatMap(entry => entry.graph.tasks);
  const count = statuses => tasks.filter(task => statuses.includes(task.status)).length;
  const running = count(['running']);
  const waiting = count(TASK_WAITING_STATUSES);
  const completed = count(['completed']), failed = count(['failed']), cancelled = count(['cancelled']);
  const text = running || waiting ? `진행 ${running}건 · 대기 ${waiting}건`
    : ['작업 끝남', completed ? `완료 ${completed}건` : '', failed ? `실패 ${failed}건` : '', cancelled ? `취소 ${cancelled}건` : ''].filter(Boolean).join(' · ');
  // B12: waits only 대표님 can clear (an answer, a sign-in, an approval already
  // asked for), apart from waits on earlier work. The keys only tell one wait from another.
  const mineKeys = taskBoardShown(board).filter(entry => entry.graph.cancelRequested !== true)
    .flatMap(entry => entry.graph.tasks.filter(task => TASK_WAITING_STATUSES.includes(task.status))
      .flatMap(task => task.gates.filter(gate => taskGateMine(entry, task, gate))
        .map(gate => `${entry.graphId}:${task.taskId}:${gate.gateId}`)));
  return { visible: tasks.length > 0, running, waiting, completed, failed, cancelled, text,
    mine: mineKeys.length, mineText: mineKeys.length ? `내 확인 ${mineKeys.length}건` : '', mineKeys };
}

/** A wait that needs 대표님's hand now: a question/confirmation, a sign-in, or an approval the task has asked for. */
export function taskGateMine(entry, task, gate) {
  if (gate?.status !== 'waiting') return false;
  if (gate.kind === 'approval') return !!taskApprovalId(entry, task?.taskId);
  return ['userAction', 'oauth'].includes(gate.kind);
}

/** The sign-in site a waiting login condition names (its exact http(s) origin), or null. */
export function taskGateOpenTarget(gate) {
  if (gate?.kind !== 'oauth' || gate.status !== 'waiting' || typeof gate.origin !== 'string') return null;
  try {
    const url = new URL(gate.origin);
    return ['http:', 'https:'].includes(url.protocol) && url.origin === gate.origin ? url.origin : null;
  } catch { return null; }
}

const originHost = origin => { try { return new URL(origin).host || null; } catch { return null; } };

/**
 * One condition line. waiting: what the task waits for; satisfied: what happened
 * with a check and the time; expired: the wait ran out (only a hand can open it).
 */
export function taskGateView(gate, { taskNames = {}, folderName = null, now = Date.now() } = {}) {
  const kind = gate?.kind;
  const status = ['waiting', 'satisfied', 'expired', 'rejected'].includes(gate?.status) ? gate.status : 'waiting';
  // Mirrors the helper's public response schema, without importing a Node
  // runtime module. Text answer length is Unicode code points, not textarea
  // maxLength's UTF-16 units. The server remains the authority for secrets.
  // Legacy gates omit these fields. A present but malformed response is not a
  // legacy gate: UI and request construction both fail closed.
  let question = {};
  if (gate?.response !== undefined) {
    const raw = gate.response;
    const shape = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
      && Object.keys(value).every(key => keys.includes(key));
    let response = null;
    if (kind === 'userAction' && shape(raw, ['kind', 'options']) && raw.kind === 'choice'
        && Array.isArray(raw.options) && raw.options.length >= 2 && raw.options.length <= 6
        && raw.options.every(option => shape(option, ['id', 'label'])
          && typeof option.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(option.id)
          && typeof option.label === 'string' && option.label.trim().length > 0 && option.label.length <= 120
          && !/[\u0000-\u001f\u007f]/.test(option.label))
        && new Set(raw.options.map(option => option.id)).size === raw.options.length) {
      response = { kind: 'choice', options: raw.options.map(option => ({ id: option.id, label: option.label })) };
    } else if (kind === 'userAction' && shape(raw, ['kind', 'maxLength']) && raw.kind === 'text'
        && (raw.maxLength === undefined || Number.isSafeInteger(raw.maxLength) && raw.maxLength >= 1 && raw.maxLength <= 500)) {
      response = { kind: 'text', maxLength: raw.maxLength ?? 500 };
    }
    // Equality key for the UI's account/room/graph/task/gate-scoped draft.
    // Stable across equal SSE/refresh copies; changes with the original question,
    // option order/labels/IDs or effective text limit. Never contains an answer
    // and is not an authority token or user-facing text.
    question = response ? { response, responseKey: JSON.stringify([kind, typeof gate.label === 'string' ? gate.label : null, response]) }
      : { response: null, responseKey: null, responseInvalid: true,
        responseError: '질문 내용을 확인하지 못했습니다. 목록을 다시 불러와 주세요.' };
  }
  let waitingText, doneText;
  if (kind === 'task') {
    const name = ownGet(taskNames, gate.taskId) || '앞 작업';
    waitingText = `${name} 완료 대기`; doneText = `${name} 완료`;
  } else if (kind === 'oauth') {
    const host = originHost(gate.origin);
    waitingText = host ? `로그인 완료 대기 · ${host}` : '로그인 완료 대기'; doneText = host ? `로그인 완료 · ${host}` : '로그인 완료';
  } else if (kind === 'file') {
    const folder = taskLine(typeof folderName === 'function' ? folderName(gate.root) : null, 80) || '연결된 폴더';
    const pattern = taskLine(gate.relativeGlob, 160);
    const where = pattern ? `${folder}/${pattern}` : folder;
    waitingText = `${where} 도착 대기`; doneText = `${where} 도착`;
  } else if (kind === 'terminalExit') {
    waitingText = '터미널 종료 대기'; doneText = '터미널 종료';
  } else if (kind === 'userAction') {
    const label = taskLine(gate.label, 200);
    waitingText = label ? `확인 대기 · ${label}` : '확인 대기'; doneText = label ? `확인됨 · ${label}` : '확인됨';
  } else if (kind === 'approval') {
    waitingText = '승인 대기'; doneText = '승인됨';
  } else {
    waitingText = '조건 대기'; doneText = '조건 충족';
  }
  const byHand = status === 'satisfied' && gate.satisfiedBy === 'user.action' && kind !== 'userAction';
  const clock = value => { const at = taskTime(value); return at === null ? null : formatResetClock(at, now); };
  if (status === 'satisfied') return { gateId: gate.gateId, kind, state: status, text: byHand ? `${doneText} · 직접 진행` : doneText, time: clock(gate.satisfiedAt), byHand, ...question };
  if (status === 'rejected') return { gateId: gate.gateId, kind, state: status, text: '승인 거절됨', time: null, byHand: false, ...question };
  if (status === 'expired') return { gateId: gate.gateId, kind, state: status, text: `${waitingText} · 시간 초과`, time: clock(gate.expiredAt), byHand: false, ...question };
  const until = clock(gate.expiresAt);
  return { gateId: gate.gateId, kind, state: status, text: waitingText, time: until ? `${until}까지` : null, byHand: false, ...question,
    // B12: a login wait offers its sign-in site.
    ...(taskGateOpenTarget(gate) ? { openLabel: '로그인 열기' } : {}) };
}

/** The '계속' fallback: an outside condition still waiting (or run out) in a started, not cancelled graph. */
export function taskGateContinuable(graph, task, gate) {
  return !!graph && graph.activated === true && graph.cancelRequested !== true
    && ['queued', 'waiting-on-dependency'].includes(task?.status)
    && TASK_CONTINUE_GATE_KINDS.includes(gate?.kind) && ['waiting', 'expired'].includes(gate?.status) && taskRef(gate?.gateId);
}

/**
 * POST /tasks/continue body, or null while the Board is unknown or the gate is
 * no longer continuable. Optional answer is exactly {choice: optionId} or
 * {text}; required only for a question. Invalid answers/descriptors throw a
 * path/input-free {code:'TASK_GATE_ANSWER', status:400}; use
 * taskContinueErrorText() for display. Legacy no-answer bodies are unchanged.
 * Text normalization/validation matches helper normalizeGateAnswer: NFC,
 * CRLF/CR -> LF, trim, then 1..maxLength Unicode code points (default 500),
 * allowing tab/LF but not the helper's other control characters. No clipping.
 * No answer is kept in Board state. The UI owns transient drafts scoped to
 * account/room/graph/task/gate/question; failures retain that same draft only.
 * Build/send only on explicit Continue, never selection, typing or Enter. The
 * host must compare the captured responseKey and binding with the current row
 * before sending, and lock duplicate submits until its result is known. A
 * satisfied question means answer accepted, not that its task resumed/finished.
 */
export function buildTaskContinueRequest(entry, taskId, gateId, answer) {
  const graph = entry?.graph;
  const task = graph?.tasks.find(row => row.taskId === taskId);
  const gate = task?.gates.find(row => row.gateId === gateId);
  if (!taskRef(entry?.boardId) || !taskGateContinuable(graph, task, gate)) return null;
  const scope = entry.scope || taskScopeShape(graph);
  if (!scope || scope.graphId !== graph.graphId) return null;
  const question = taskGateView(gate);
  const refuse = () => { throw Object.assign(new Error(taskContinueErrorText({ code: 'TASK_GATE_ANSWER' })),
    { code: 'TASK_GATE_ANSWER', status: 400 }); };
  let normalized;
  if (question.responseInvalid) refuse();
  if (!question.response) {
    if (answer !== undefined) refuse();
  } else {
    const response = question.response;
    if (answer === null || typeof answer !== 'object' || Array.isArray(answer)
        || Object.keys(answer).length !== 1 || !Object.hasOwn(answer, response.kind)) refuse();
    if (response.kind === 'choice') {
      if (typeof answer.choice !== 'string' || !response.options.some(option => option.id === answer.choice)) refuse();
      normalized = { choice: answer.choice };
    } else {
      const value = typeof answer.text === 'string' ? answer.text.normalize('NFC').replace(/\r\n?/g, '\n').trim() : '';
      if (!value.length || Array.from(value).length > response.maxLength || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) refuse();
      normalized = { text: value };
    }
  }
  return { boardId: entry.boardId, scope: { ...scope }, taskId, gateId,
    ...(normalized === undefined ? {} : { answer: normalized }) };
}

const TASK_CONFLICT_CODES = new Set(['TASK_SCOPE', 'E_TASK_SCOPE', 'TASK_RECONCILE_REQUIRED']);

function mapTaskActionError(error, copy) {
  const code = error?.code;
  if (copy.byCode && typeof code === 'string' && Object.hasOwn(copy.byCode, code)) return copy.byCode[code];
  if (code === 'TASK_FENCED') return `취소된 작업이라 ${copy.fencedVerb} 수 없습니다.`;
  if (code === 'TASK_NOT_FOUND') return '이 작업을 더 이상 찾을 수 없습니다.';
  if (code === 'TASK_ROUTE_NOT_FOUND') return `지금 연결된 EG-Desk는 ${copy.routeNoun} 지원하지 않습니다.`;
  if (code === 'LOGIN_REQUIRED') return `로그인한 뒤 ${copy.loginVerb} 수 있습니다.`;
  if (code === 'BRIDGE_OFFLINE') return `AI 엔진이 아직 준비되지 않아 ${copy.failedVerb} 못했습니다. 잠시 뒤 다시 시도해 주세요.`;
  if ((copy.matchConflictCodes !== false && TASK_CONFLICT_CODES.has(code)) || error?.status === 409)
    return copy.conflictText || `작업 상태가 바뀌어 ${copy.failedVerb} 못했습니다. 목록을 다시 확인한 뒤 시도해 주세요.`;
  if (!error?.status) return `EG-Desk에 연결하지 못해 ${copy.failedVerb} 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.`;
  return `${copy.failedVerb} 못했습니다. 잠시 뒤 다시 시도해 주세요.`;
}

/** Korean text for a refused continue; the bridge message stays internal. */
export function taskContinueErrorText(error) {
  return mapTaskActionError(error, {
    byCode: {
      TASK_GATE_ANSWER: '답변을 확인해 주세요. 제시된 항목 하나를 선택하거나 글자 수 제한에 맞는 내용을 입력해 주세요.',
      TASK_GATE_ANSWER_PRIVATE: '비밀번호·키·인증번호·개인정보처럼 보이는 내용은 보낼 수 없습니다. 해당 값을 빼고 다시 답해 주세요.',
      TASK_GATE_STALE: '이 조건은 이미 풀렸거나 더 이상 기다리지 않습니다. 목록을 다시 확인했습니다.',
    },
    fencedVerb: '진행할', routeNoun: '수동 진행을', loginVerb: '진행할', failedVerb: '진행하지',
  });
}

/** The approval a waiting task asked for (state.native.approvals), or null: never for an unstarted or cancelled graph. */
export function taskApprovalId(entry, taskId) {
  const graph = entry?.graph;
  const task = graph?.tasks.find(row => row.taskId === taskId);
  if (!graph || graph.activated !== true || graph.cancelRequested === true) return null;
  if (task?.status !== 'approval-required' || task.approvalRequested !== true) return null;
  const gate = task.gates.find(row => row.kind === 'approval');
  if (gate && gate.status !== 'waiting') return null;
  const pending = (entry.approvals || []).filter(row => row.taskId === taskId && row.status === 'pending');
  return pending.length ? pending.at(-1).approvalId : null;
}

/** POST /tasks/approval body for 대표님's own decision, or null while nothing is waiting for one. */
export function buildTaskApprovalRequest(entry, taskId, decision) {
  if (!['approved', 'rejected'].includes(decision) || !taskRef(entry?.boardId)) return null;
  const approvalId = taskApprovalId(entry, taskId);
  if (!approvalId) return null;
  const scope = entry.scope || taskScopeShape(entry.graph);
  if (!scope || scope.graphId !== entry.graph.graphId) return null;
  return { boardId: entry.boardId, scope: { ...scope }, taskId, approvalId, decision };
}

/** Korean text for a refused approval decision; the bridge message stays internal. */
export function taskApprovalErrorText(error) {
  return mapTaskActionError(error, {
    byCode: { TASK_APPROVAL_STALE: '이 승인 요청은 이미 처리되었거나 바뀌었습니다. 목록을 다시 확인했습니다.' },
    fencedVerb: '승인 여부를 정할', routeNoun: '작업 승인을', loginVerb: '승인할', failedVerb: '처리하지',
  });
}

/** Graphs a bridge restart left on hold: started, not cancelled, not finished. Only '이어서 진행' moves them on. */
export const taskBoardHeldEntries = board => (board?.graphs || []).filter(entry => {
  const graph = entry.graph;
  return !!graph && graph.recoveryHold === true && graph.activated === true && graph.cancelRequested !== true && !taskGraphDone(graph);
});

/** POST /tasks/resume body for one held graph, or null while its Board is unknown or it is not held. */
export function buildTaskResumeRequest(entry) {
  if (!taskRef(entry?.boardId) || !taskBoardHeldEntries({ graphs: [entry] }).length) return null;
  const scope = entry.scope || taskScopeShape(entry.graph);
  if (!scope || scope.graphId !== entry.graph.graphId) return null;
  return { boardId: entry.boardId, scope: { ...scope } };
}

/** Korean text for a refused resume. */
export function taskResumeErrorText(error) {
  return mapTaskActionError(error, {
    fencedVerb: '이어 갈', routeNoun: '이어 가기를', loginVerb: '이어 갈', failedVerb: '이어 가지',
    matchConflictCodes: false, conflictText: '작업 상태를 아직 확인하는 중이라 이어 가지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  });
}

/**
 * Everything the list draws: the hold notice, the summary, then each started
 * graph's tasks in order with their conditions. A step title names a task when a
 * plan gave one; otherwise '작업 N' in graph order.
 * continuing = { graphId, taskId, gateId, responseKey?, phase, error } ('계속');
 * For questions, capture responseKey with the transient draft/notice so an
 * older question's phase or error cannot appear on a changed descriptor.
 * approving = { graphId, taskId, decision, phase, error } (승인/거절);
 * resuming = { phase, error } ('이어서 진행').
 */
export function taskBoardView(board, { folderName = null, continuing = null, approving = null, resuming = null, now = Date.now() } = {}) {
  const summary = taskBoardSummary(board);
  if (!summary.visible) return { visible: false, summary: '', counts: summary, held: null, groups: [] };
  const heldCount = taskBoardHeldEntries(board).length;
  const held = heldCount ? { count: heldCount, text: `${BRIDGE_PROGRAM_NAME}이 다시 시작돼 작업이 멈춰 있습니다`,
    phase: resuming?.phase || null, error: resuming?.phase === 'error' ? resuming.error || null : null } : null;
  const entries = taskBoardShown(board).filter(entry => entry.graph.tasks.length);
  const groups = [...entries].sort((a, b) => b.order - a.order).map(entry => {
    const graph = entry.graph;
    const taskNames = {};
    graph.tasks.forEach((task, index) => {
      ownSet(taskNames, task.taskId, ownGet(entry.titles, task.taskId) || `작업 ${index + 1}`);
    });
    const tasks = graph.tasks.map(task => ({
      taskId: task.taskId, name: ownGet(taskNames, task.taskId), status: task.status, statusText: lookup(TASK_QUEUE_TEXT, task.queueReason) || taskStatusText(task.status),
      conditions: task.gates.map(gate => {
        const condition = taskGateView(gate, { taskNames, folderName, now });
        const here = continuing && continuing.graphId === entry.graphId && continuing.taskId === task.taskId && continuing.gateId === gate.gateId
          && (continuing.responseKey === undefined || continuing.responseKey === condition.responseKey);
        const deciding = gate.kind === 'approval' && approving && approving.graphId === entry.graphId && approving.taskId === task.taskId ? approving : null;
        return { ...condition, continuable: !condition.responseInvalid && taskGateContinuable(graph, task, gate),
          phase: here ? continuing.phase : null,
          approvable: gate.kind === 'approval' && !!taskApprovalId(entry, task.taskId),
          mine: TASK_WAITING_STATUSES.includes(task.status) && graph.cancelRequested !== true && taskGateMine(entry, task, gate),
          approvalPhase: deciding ? deciding.phase : null, approvalDecision: deciding ? deciding.decision : null,
          error: here && continuing.phase === 'error' ? continuing.error || null : deciding?.phase === 'error' ? deciding.error || null : condition.responseError || null };
      }),
    }));
    const title = entry.planTitle || (entries.length > 1 ? `작업 묶음 ${entries.indexOf(entry) + 1}` : null);
    return { graphId: entry.graphId, title, tasks };
  });
  return { visible: true, summary: summary.text, counts: summary, held, groups };
}

// CHAT-06 Await: plans an Agent proposed (helper contract: chat.event
// 'plan.proposed' on the proposing run, details { planId, graphId, boardId, title,
// status, callId, tasks: [{ taskId, title, resumeIn, dependsOn, gates: [{ gateId,
// kind }] }] }; SSE codex { type: 'task.plan', planId, change, plan } and GET
// /tasks/plans -> { plans } with plan = { planId, title, status, boardId, scope,
// graphId, origin: { conversationId, clientThreadId }, tasks: [{ taskId, title,
// resumeIn, status, dependsOn, gates }] }; GET /tasks/plans?planId= adds each
// step's instructions (this account's plans only); POST
// /tasks/plans/:planId/approve|reject with an empty body -> { plan, graph, native,
// board }). Nothing runs before 대표님 approves, and the screen never approves by
// itself: approving takes one confirm. The card sits under the Agent answer that
// proposed it. Plan, step, graph and gate IDs never reach the screen text.
export const PLAN_PROPOSAL_LIMIT = 24;
const PLAN_REF = /^plan-[A-Za-z0-9-]{1,80}$/;
const PLAN_STATUSES = ['proposed', 'approved', 'rejected', 'cancelled', 'completed'];
const PLAN_STATUS_TEXT = [['proposed', '승인 대기'], ['approved', '승인됨'], ['rejected', '거절됨'], ['cancelled', '취소됨'],
  ['completed', '완료'], ['missing', '찾을 수 없음']];
const PLAN_STATUS_NOTE = [['approved', '단계가 조건대로 저절로 진행됩니다. 진행 상황은 작업 목록에서 볼 수 있습니다.'],
  ['rejected', '거절한 계획은 실행되지 않습니다.'], ['cancelled', '취소되어 더 진행하지 않습니다.'], ['completed', '모든 단계가 끝났습니다.'],
  ['missing', '이 계획을 더 이상 찾을 수 없습니다.']];
const PLAN_STEP_LIMIT = 12;
const PLAN_GATE_KEYS = ['gateId', 'kind', 'origin', 'pathPrefix', 'root', 'relativeGlob', 'label', 'timeoutMs', 'expiresAt'];
export const planRef = value => typeof value === 'string' && PLAN_REF.test(value);
// Step instructions keep their lines; other control characters go.
const planInstructions = value => typeof value === 'string'
  ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, '').trim().slice(0, 4000) || null : null;
// A decided plan never goes back to waiting or rewinds a terminal state on a late frame.
const PLAN_TERMINAL_STATUSES = ['rejected', 'cancelled', 'completed'];
const planStatusAfter = (previous, incoming) => {
  if (!PLAN_STATUSES.includes(incoming)) return previous || 'proposed';
  if (PLAN_TERMINAL_STATUSES.includes(previous)) return previous;
  if (previous && previous !== 'proposed' && incoming === 'proposed') return previous;
  return incoming;
};

function planStepsShape(tasks) {
  if (!Array.isArray(tasks)) return null;
  const steps = [];
  for (const raw of tasks.slice(0, PLAN_STEP_LIMIT)) {
    if (!raw || typeof raw !== 'object' || !taskRef(raw.taskId) || steps.some(step => step.taskId === raw.taskId)) continue;
    steps.push({
      taskId: raw.taskId, title: taskLine(raw.title, 200), resumeIn: raw.resumeIn === 'newThread' ? 'newThread' : 'sameThread',
      dependsOn: (Array.isArray(raw.dependsOn) ? raw.dependsOn : []).filter(taskRef).slice(0, PLAN_STEP_LIMIT),
      // An upstream step is named through dependsOn; only outside waits are listed.
      gates: (Array.isArray(raw.gates) ? raw.gates : []).slice(0, 16)
        .filter(gate => gate && typeof gate === 'object' && typeof gate.gateId === 'string' && typeof gate.kind === 'string' && gate.kind !== 'task')
        .map(gate => Object.fromEntries(PLAN_GATE_KEYS.filter(key => gate[key] !== undefined).map(key => [key, gate[key]]))),
    });
  }
  return steps;
}

export const createPlanProposals = () => ({ plans: [], seen: 0 });
export const planProposalEntry = (store, planId) => (store?.plans || []).find(entry => entry.planId === planId) || null;

function upsertPlanEntry(store, planId, change) {
  const current = store && Array.isArray(store.plans) ? store : createPlanProposals();
  const existing = planProposalEntry(current, planId);
  const seen = (current.seen || 0) + (existing ? 0 : 1);
  const entry = { ...(existing || { planId, graphId: null, boardId: null, scope: null, title: '', status: 'proposed',
    conversationId: null, clientThreadId: null, runId: null, steps: [], instructions: null, detail: 'idle',
    openSteps: [], decision: null, order: seen }), ...change(existing) };
  let plans = existing ? current.plans.map(row => row.planId === planId ? entry : row) : [...current.plans, entry];
  while (plans.length > PLAN_PROPOSAL_LIMIT) {
    const drop = plans.find(row => row.planId !== planId && row.status !== 'proposed') || plans.find(row => row.planId !== planId);
    plans = plans.filter(row => row !== drop);
  }
  return { plans, seen };
}
const patchPlanEntry = (store, planId, change) => planProposalEntry(store, planId)
  ? upsertPlanEntry(store, planId, change) : store || createPlanProposals();

/** chat.event 'plan.proposed' on the run that proposed it: where the card goes. */
export function planProposalsWithEvent(store, run, details) {
  const steps = planStepsShape(details?.tasks);
  if (!planRef(details?.planId) || !steps || !nonEmptyId(run?.conversationId) || !nonEmptyId(run?.runId)) return store || createPlanProposals();
  return upsertPlanEntry(store, details.planId, existing => ({
    graphId: taskRef(details.graphId) ? details.graphId : existing?.graphId ?? null,
    boardId: taskRef(details.boardId) ? details.boardId : existing?.boardId ?? null,
    title: taskLine(details.title, 200) || existing?.title || '',
    status: planStatusAfter(existing?.status, details.status ?? 'proposed'),
    conversationId: run.conversationId, clientThreadId: nonEmptyId(run.clientThreadId) || existing?.clientThreadId || null, runId: run.runId,
    // The event names only each wait's kind; a plan frame's fuller steps stay.
    steps: existing?.steps?.length ? existing.steps : steps,
  }));
}

/** A task.plan frame, a GET /tasks/plans row or detail, or a decision reply's plan. */
export function planProposalsWithPlan(store, plan) {
  const steps = planStepsShape(plan?.tasks);
  if (!plan || typeof plan !== 'object' || !planRef(plan.planId) || !steps) return store || createPlanProposals();
  const scope = taskScopeShape(plan.scope);
  const detailed = plan.tasks.some(task => task && typeof task === 'object' && Object.hasOwn(task, 'instructions'));
  const instructions = detailed ? Object.fromEntries(plan.tasks.filter(task => taskRef(task?.taskId)).slice(0, PLAN_STEP_LIMIT)
    .map(task => [task.taskId, planInstructions(task.instructions)])) : null;
  return upsertPlanEntry(store, plan.planId, existing => ({
    graphId: taskRef(plan.graphId) ? plan.graphId : scope?.graphId ?? existing?.graphId ?? null,
    boardId: taskRef(plan.boardId) ? plan.boardId : existing?.boardId ?? null,
    scope: scope || existing?.scope || null,
    title: taskLine(plan.title, 200) || existing?.title || '',
    status: planStatusAfter(existing?.status, plan.status),
    conversationId: nonEmptyId(plan.origin?.conversationId) || existing?.conversationId || null,
    clientThreadId: nonEmptyId(plan.origin?.clientThreadId) || existing?.clientThreadId || null,
    // The proposing run: from the event, else the plan's own scope.
    runId: existing?.runId || scope?.runId || null,
    steps,
    ...(instructions ? { instructions, detail: 'loaded' } : {}),
  }));
}

/** 'loading' | 'error' while the step instructions are read. */
export const planProposalsWithDetail = (store, planId, detail) => patchPlanEntry(store, planId, () => ({ detail }));
/** Opens or folds one step's instructions. */
export const planProposalsWithStep = (store, planId, taskId) => patchPlanEntry(store, planId, existing => ({
  openSteps: existing.openSteps.includes(taskId) ? existing.openSteps.filter(id => id !== taskId) : [...existing.openSteps, taskId] }));
/** decision = { action: 'approve'|'reject', phase: 'confirm'|'sending'|'error', error } or null. */
export const planProposalsWithDecision = (store, planId, decision) => patchPlanEntry(store, planId, () => ({
  decision: decision ? { action: decision.action, phase: decision.phase, error: decision.error || null, ...(decision.singleApproval === true ? { singleApproval: true } : {}) } : null }));
/** The bridge no longer has this plan for this account. */
export const planProposalsWithMissing = (store, planId) => patchPlanEntry(store, planId, () => ({ status: 'missing' }));

/** Whether a plan's graph belongs in the task list: once approved, also after it finished or stopped. */
export const planOnTaskBoard = plan => !['proposed', 'rejected', 'missing'].includes(plan?.status);

/** The plans a conversation proposed, first proposed first. */
export function planProposalsForThread(store, thread) {
  if (!thread) return [];
  const binding = clientThreadBinding(thread);
  return (store?.plans || []).filter(entry => entry && typeof entry === 'object' && ((thread.conversationId && entry.conversationId === thread.conversationId)
    || (binding && entry.clientThreadId === binding))).sort((a, b) => a.order - b.order);
}

/**
 * Where each card goes: after the last shown Agent answer of the run that
 * proposed it. A plan still waiting whose answer is not shown goes after the
 * conversation; a decided one with no answer to sit under is not shown.
 */
export function planProposalPlacement(entries, messages) {
  const byMessageId = new Map();
  const trailing = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue;
    const anchor = entry.runId ? (Array.isArray(messages) ? messages : []).findLast(message => message && message.role === 'assistant' && message.runId === entry.runId
      && !(message.status === 'streaming' && !message.content)
      && (!entry.conversationId || !message.conversationId || message.conversationId === entry.conversationId)) : null;
    if (anchor) byMessageId.set(anchor.id, [...(byMessageId.get(anchor.id) || []), entry]);
    else if (entry.status === 'proposed') trailing.push(entry);
  }
  return { byMessageId, trailing };
}

function durationText(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (!rest && hours >= 24 && hours % 24 === 0) return `${hours / 24}일`;
  return rest ? `${hours}시간 ${rest}분` : `${hours}시간`;
}

/** One wait of a proposed step, in the task list's words, with how long it may wait. */
function planWaitText(gate, { folderName, now }) {
  const shown = taskGateView({ ...gate, status: 'waiting' }, { folderName, now });
  const limit = Number.isSafeInteger(gate.timeoutMs) && gate.timeoutMs > 0 ? `최대 ${durationText(gate.timeoutMs)}` : null;
  return [shown.text, shown.time, limit].filter(Boolean).join(' · ');
}

/** Everything one approval card draws. */
export function planProposalView(entry, { folderName = null, now = Date.now() } = {}) {
  if (!entry) return null;
  const titles = new Map(entry.steps.map((step, index) => [step.taskId, step.title || `${index + 1}단계`]));
  const numbers = new Map(entry.steps.map((step, index) => [step.taskId, index + 1]));
  const steps = entry.steps.map((step, index) => {
    const open = entry.openSteps.includes(step.taskId);
    const after = step.dependsOn.filter(id => titles.has(id) && id !== step.taskId).map(id => `${numbers.get(id)}. ${titles.get(id)}`);
    const text = entry.instructions ? entry.instructions[step.taskId] ?? null : null;
    const instructions = !open ? null
      : entry.instructions ? (text ? { state: 'loaded', text } : { state: 'empty', text: '이 단계의 지침을 볼 수 없습니다.' })
        : entry.detail === 'error' ? { state: 'error', text: '지침을 불러오지 못했습니다.' }
          : { state: 'loading', text: '지침을 불러오는 중…' };
    return {
      taskId: step.taskId, number: index + 1, title: step.title || `${index + 1}단계`,
      after: after.length ? `먼저 끝낼 단계 · ${after.join(', ')}` : null,
      waits: step.gates.map(gate => planWaitText(gate, { folderName, now })),
      where: step.resumeIn === 'newThread' ? '새 대화에서 진행' : null,
      open, instructions,
    };
  });
  const decision = entry.decision ? { action: entry.decision.action, phase: entry.decision.phase, error: entry.decision.error || null, ...(entry.decision.singleApproval === true ? { singleApproval: true } : {}) } : null;
  return {
    planId: entry.planId, title: entry.title || '제목 없는 계획', status: entry.status,
    statusText: lookup(PLAN_STATUS_TEXT, entry.status) || '상태 확인 중',
    note: lookup(PLAN_STATUS_NOTE, entry.status),
    decidable: entry.status === 'proposed', sending: decision?.phase === 'sending', decision,
    steps: entry.status === 'proposed' ? steps : [],
    stepCount: steps.length,
    showTaskList: ['approved', 'completed', 'cancelled'].includes(entry.status),
  };
}

/**
 * POST /tasks/plans/:planId/approve|reject with an empty body, or null: only a
 * plan still waiting, only one decision at a time, and approving only after its
 * confirm ('승인하면 단계가 조건대로 저절로 진행됩니다').
 */
export function buildPlanDecisionRequest(entry, action, options = null) {
  if (!['approve', 'reject'].includes(action) || !planRef(entry?.planId) || entry.status !== 'proposed') return null;
  if (entry.decision?.phase === 'sending') return null;
  const singleApproval = options?.singleApproval === true;
  if (action === 'approve' && !singleApproval && !(entry.decision?.action === 'approve' && entry.decision.phase === 'confirm')) return null;
  return { path: `/tasks/plans/${entry.planId}/${action}`, body: {} };
}

/** Korean text for a refused plan decision; the bridge message stays internal. */
export function planDecisionErrorText(error, action) {
  const verb = action === 'approve' ? '승인' : '거절';
  const code = error?.code;
  if (code === 'PLAN_NOT_FOUND') return '이 계획을 찾을 수 없습니다. 이미 정리되었거나 다른 계정의 계획입니다.';
  if (code === 'PLAN_STALE') return action === 'approve' ? '이미 거절된 계획이라 승인할 수 없습니다.' : '이미 승인된 계획이라 거절할 수 없습니다.';
  if (code === 'TASK_FENCED') return action === 'approve' ? '취소된 계획이라 승인할 수 없습니다.' : '이미 취소된 계획입니다.';
  if (code === 'TASK_ROUTE_NOT_FOUND') return '지금 연결된 EG-Desk는 계획 승인을 지원하지 않습니다.';
  if (code === 'LOGIN_REQUIRED' || code === 'TASK_AUTHORITY') return `로그인한 뒤 ${verb}할 수 있습니다.`;
  if (code === 'BRIDGE_OFFLINE') return `AI 엔진이 아직 준비되지 않아 ${verb}하지 못했습니다. 잠시 뒤 다시 시도해 주세요.`;
  if (error?.status === 409) return `계획 상태가 바뀌어 ${verb}하지 못했습니다. 다시 확인한 뒤 시도해 주세요.`;
  if (!error?.status) return `EG-Desk에 연결하지 못해 ${verb}하지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.`;
  return `${verb}하지 못했습니다. 잠시 뒤 다시 시도해 주세요.`;
}

// CHAT-06 Await: an approved same-thread step comes back into its conversation
// as a user turn that starts with <egdesk-await-resume> (helper
// egdesk-await-resume.mjs). It reads as one system line, never as 대표님's
// bubble and never as raw XML; only the step title and what was met are kept.
const AWAIT_RESUME_TAG = '<egdesk-await-resume>';
const AWAIT_CONDITION_TEXT = [['task', ['앞 단계 완료']], ['approval', ['계획 승인됨']], ['oauth', ['로그인 완료', '로그인 대기 건너뜀']],
  ['file', ['파일 도착', '파일 대기 건너뜀']], ['terminalExit', ['터미널 종료', '터미널 대기 건너뜀']], ['userAction', ['확인됨']]];
const xmlText = value => String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/**
 * A completed line the system wrote itself (message.presentation === 'notice'), drawn as one quiet system row instead of an
 * Agent bubble; null for every other message. The field is the only switch: without it the same text stays an Agent bubble.
 */
export function systemNoticeMessageView(message) {
  if (message?.role !== 'assistant' || message.presentation !== 'notice' || message.status === 'streaming') return null;
  const line = (typeof message.content === 'string' && message.content ? message.content : typeof message.text === 'string' ? message.text : '').trim();
  return line ? { line } : null;
}

/** The system line for a plan step resumed in place, or null for any other message. */
export function awaitResumeMessageView(message) {
  if (message?.role !== 'user') return null;
  const raw = typeof message.content === 'string' && message.content ? message.content : typeof message.text === 'string' ? message.text : '';
  if (!raw.trimStart().startsWith(AWAIT_RESUME_TAG)) return null;
  // Words 대표님 typed on this screen stay a bubble, whatever they start with.
  if ([message.requestId, message.clientId].some(id => typeof id === 'string' && id.startsWith('request-'))) return null;
  const pick = pattern => { const match = pattern.exec(raw); return match ? taskLine(xmlText(match[1]), 120) : ''; };
  const step = pick(/<next_task\b[^>]{0,400}>\s*<title>([\s\S]{0,1200}?)<\/title>/);
  const plan = pick(/<plan\b[^>]{0,400}>([\s\S]{0,1200}?)<\/plan>/);
  const met = [];
  for (const match of raw.matchAll(/<condition\b([^>]{0,400})>/g)) {
    const words = lookup(AWAIT_CONDITION_TEXT, /\bkind="([A-Za-z]+)"/.exec(match[1])?.[1]);
    const word = words ? (/\bby="user\.action"/.test(match[1]) && words[1]) || words[0] : '조건 충족';
    if (!met.includes(word)) met.push(word);
    if (met.length > 8) break;
  }
  const shown = met.length > 3 ? [...met.slice(0, 3), `외 ${met.length - 3}건`] : met;
  const summary = [step || plan, ...shown].filter(Boolean).join(' · ');
  const text = '대기 조건이 풀려 작업을 이어갑니다';
  return { text, summary, line: summary ? `${text} · ${summary}` : text };
}

// BRW-13: 대표님 took a Browser Card back while an Agent held it. A room whose
// run held that Card gets one quiet system line per hold; nothing is sent.
export const BROWSER_USER_CONTROL_LINE = '사용자가 브라우저를 직접 조작 중입니다';
export function addBrowserUserControlNotice(list, { clientThreadId, host = '', at = Date.now(), over = null } = {}, limit = 40) {
  const previous = Array.isArray(list) ? list : [];
  if (typeof clientThreadId !== 'string' || !clientThreadId || clientThreadId.length > 160) return previous;
  const seq = (previous.at(-1)?.seq || 0) + 1;
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 40;
  if (max === 0) return [];
  return [...previous, { id: `browser-user-control-${seq}`, seq, clientThreadId,
    host: typeof host === 'string' ? host.slice(0, 253) : '', at: Number.isFinite(at) ? at : Date.now(), ...(over ? { over: String(over).slice(0, 24) } : {}) }].slice(-max);
}
/** This room's lines, oldest first. */
export function browserUserControlNoticesFor(list, clientThreadId) {
  if (!Array.isArray(list) || typeof clientThreadId !== 'string' || !clientThreadId) return [];
  return list.filter(notice => notice?.clientThreadId === clientThreadId && Number.isFinite(notice.at))
    .sort((left, right) => left.at - right.at);
}
export function browserUserControlNoticeView(notice) {
  const refused = 'Agent의 조작 요청은 거절됩니다';
  // What the person allowed ended by itself: why, and where it is allowed again.
  if (notice?.over) return { line: '브라우저 조작 허용이 끝났습니다', detail: `${notice.host ? `${notice.host} · ` : ''}${notice.over === 'idle' ? '30분 동안 쓰지 않아' : '사이트나 계정이 바뀌어'} ${refused}. 카드의 ⋯에서 '대화 조작 허용'을 누르면 이어집니다` };
  return { line: BROWSER_USER_CONTROL_LINE, detail: notice?.host ? `${notice.host} · ${refused}` : refused };
}

// CHAT-04/08 result cards. Chat ends in conversation: a long result body is not
// pasted into Chat but reached through a chip to its Canvas result. An Agent
// answer becomes a result card only when 대표님 presses '카드로 보기' (or
// lays the answer on the desk by hand); nothing moves to the Canvas by itself. The
// card is a Board memo holding a copy of that answer (no file is written; files
// the answer pointed to open through the existing flow) and where it came from,
// so it leads back to the answer in Chat. A long answer keeps its whole text in
// the message; Chat only draws a folded preview of it.
// The copy is saved with the Desk and Boards, so a very long answer keeps its
// opening here and the rest stays in Chat (the card says so and links back).
export const RESULT_CARD_TEXT_LIMIT = 20000;
export const RESULT_CARD_ARTIFACT_LIMIT = 24;
const resultRef = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && !CHAT_UNSAFE_CTRL_TEST_RE.test(value) && !CHAT_LONE_SURROGATE_TEST_RE.test(value) ? value : null;
const resultLine = (value, max) => {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(CHAT_UNSAFE_CTRL_RE, ' ')
    .replace(CHAT_LONE_SURROGATE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return sliceChatUtf16Safe(cleaned, max);
};
const groupDigits = value => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// CHAT-08: Agent-published Canvas results. The bridge keeps the markdown
// (egdesk_publish_output, at most 20,000 characters) and sends metadata only;
// Chat shows one chip per outputKey and, per D-K4, a revision of the same
// result is the next version of that chip, never a second one. Nothing opens
// by itself. Mirrors helper/egdesk-context-runtime.mjs OUTPUT_KEY_PATTERN.
export const OUTPUT_KEY_PATTERN = /^[a-z0-9-]{1,64}$/;
const OUTPUT_ID_PATTERN = /^[\da-f-]{36}$/i;
const outputId = value => typeof value === 'string' && OUTPUT_ID_PATTERN.test(value) ? value : null;

/** One published result's metadata, checked (an event payload, a stored record or a chip entry), or null. */
export function publishedOutputRecord(value) {
  if (!value || typeof value !== 'object' || !outputId(value.id)) return null;
  if (typeof value.outputKey !== 'string' || !OUTPUT_KEY_PATTERN.test(value.outputKey)) return null;
  if (!Number.isSafeInteger(value.version) || value.version < 1) return null;
  const title = resultLine(value.title, 120);
  if (!title) return null;
  return {
    id: value.id, outputKey: value.outputKey, version: value.version, title,
    charCount: Number.isSafeInteger(value.charCount) && value.charCount >= 0 ? value.charCount : null,
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : null,
    previousId: outputId(value.previousId),
    conversationId: resultRef(value.conversationId), runId: resultRef(value.runId), answerId: resultRef(value.answerId),
  };
}

/** run.outputs with one more published result folded in: one entry per outputKey, showing its latest version and keeping the versions behind it. */
export function upsertPublishedOutput(list, value) {
  const entries = (Array.isArray(list) ? list : []).filter(entry => entry && typeof entry === 'object').map(copy);
  const output = publishedOutputRecord(value);
  if (!output) return entries;
  const index = entries.findIndex(entry => entry.outputKey === output.outputKey);
  const current = index >= 0 ? entries[index] : null;
  const rawVersions = Array.isArray(current?.versions)
    ? current.versions
      .map(item => (item && typeof item === 'object' ? publishedOutputRecord({ outputKey: current.outputKey, ...item }) : null))
      .filter(Boolean)
      .map(item => ({ id: item.id, version: item.version, title: item.title, charCount: item.charCount, createdAt: item.createdAt }))
    : [];
  const currentRecord = current ? publishedOutputRecord(current) : null;
  const existingVersions = rawVersions.length
    ? rawVersions
    : currentRecord ? [{ id: currentRecord.id, version: currentRecord.version, title: currentRecord.title, charCount: currentRecord.charCount, createdAt: currentRecord.createdAt }] : [];
  const versions = [...existingVersions.filter(item => item.id !== output.id),
    { id: output.id, version: output.version, title: output.title, charCount: output.charCount, createdAt: output.createdAt }]
    .sort((a, b) => a.version - b.version || (a.createdAt || 0) - (b.createdAt || 0));
  const latest = versions.at(-1);
  const latestRecord = latest.id === output.id || !current ? output
    : (currentRecord?.id === latest.id ? currentRecord : publishedOutputRecord({ ...current, ...latest }) || output);
  const { versions: _known, ...head } = latestRecord;
  const entry = { ...head, versions };
  if (index >= 0) entries[index] = entry; else entries.push(entry);
  return entries;
}

/** Chip entries from a list of published results (every stored version, or entries saved earlier). */
export function publishedOutputs(list) {
  let entries = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item || typeof item !== 'object') continue;
    const validVersions = Array.isArray(item.versions)
      ? item.versions.map(version => (version && typeof version === 'object' ? publishedOutputRecord({ ...item, ...version }) : null)).filter(Boolean)
      : [];
    if (validVersions.length) {
      for (const version of validVersions) entries = upsertPublishedOutput(entries, version);
    } else entries = upsertPublishedOutput(entries, item);
  }
  return entries;
}

/** Whether this answer can be kept as a result card now (a finished Agent answer with something in it). */
export function canKeepResultCard(thread, message) {
  if (!thread?.id || nativeBindingHeld(thread) || message?.role !== 'assistant') return false;
  if (message.status === 'streaming' || ['error', 'failed'].includes(message.status)) return false;
  if (!resultRef(message.id) && !resultRef(message.answerId)) return false;
  return (typeof message.content === 'string' && message.content.trim() !== '') || (Array.isArray(message.artifacts) && message.artifacts.some(usableArtifact));
}

// The first readable line, without markdown marks or code; else '<author>의 답변'.
function resultCardTitle(text, author) {
  let fenced = false;
  for (const raw of String(text || '').split('\n')) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) { fenced = !fenced; continue; }
    if (fenced || !trimmed) continue;
    const line = trimmed.replace(/^#{1,6}\s+/, '').replace(/^>\s*/, '').replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '')
      .replace(CHAT_UNSAFE_CTRL_RE, ' ').replace(CHAT_LONE_SURROGATE_RE, '').replace(/\s+/g, ' ').trim();
    if (line) return line.length > 60 ? `${sliceChatUtf16Safe(line, 59)}…` : line;
  }
  return `${author || 'Codex'}의 답변`;
}

/** A stored card record, checked and capped (also for one read back from the Desk or a Board), or null. */
// Canvas provenance (cycle 8): who made a canvas component and for which answer, recorded when the card is created, content-free (ids, kind words and times only),
// and kept with the card exactly like its position. The card is created by the user's own action (a chip, the keep-as-card button) from something an Agent
// wrote, so the creator is 'agent'. Anything that has none (older cards, user notes, browsers...) is 'unknown' to the briefing flow and is never retrievable.
// supersededBy is set when a newer version of the same outputKey arrives in the same room while this card still shows an older one.
export const PROVENANCE_CREATORS = Object.freeze(['agent', 'user', 'shared']);
const engineWord = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value) ? value : null;
export function resultProvenance(value) {
  if (!value || typeof value !== 'object' || value.version !== 1 || !PROVENANCE_CREATORS.includes(value.creator)) return null;
  const published = outputId(value.outputId) && typeof value.outputKey === 'string' && OUTPUT_KEY_PATTERN.test(value.outputKey)
    && Number.isSafeInteger(value.outputVersion) && value.outputVersion >= 1 ? { outputId: value.outputId, outputKey: value.outputKey, outputVersion: value.outputVersion } : {};
  const by = value.supersededBy && typeof value.supersededBy === 'object' && outputId(value.supersededBy.outputId) && Number.isSafeInteger(value.supersededBy.version) && value.supersededBy.version >= 1
    ? { outputId: value.supersededBy.outputId, version: value.supersededBy.version, at: Number.isFinite(value.supersededBy.at) ? value.supersededBy.at : null } : null;
  return { version: 1, creator: value.creator, agentId: resultRef(value.agentId), engineId: engineWord(value.engineId), runId: resultRef(value.runId), answerId: resultRef(value.answerId),
    ...published, createdAt: Number.isFinite(value.createdAt) ? value.createdAt : null, supersededBy: by };
}
/** The provenance a result card gets when it is created from one answer or one published output of this room's Agent. */
export function resultCardProvenance(thread, { runId = null, answerId = null, output = null, now = Date.now() } = {}) {
  const agentId = thread?.profileEnabled === true && isProfileId(thread.agentProfileId) ? thread.agentProfileId : roomAgentRecord(thread?.agent)?.profileId ?? null;
  return resultProvenance({ version: 1, creator: 'agent', agentId, engineId: thread?.engineId ?? null, runId, answerId,
    ...(output ? { outputId: output.id, outputKey: output.outputKey, outputVersion: output.version } : {}), createdAt: now, supersededBy: null });
}
/** supersedeResultRecord(record, newerOutput) -> the record with supersededBy set, or null when nothing changes (not the same output key and room, not older, already marked at least this new). */
export function supersedeResultRecord(record, value, { now = Date.now() } = {}) {
  const newer = publishedOutputRecord(value), p = record?.provenance;
  if (!newer || !p?.outputKey || p.outputKey !== newer.outputKey || newer.version <= p.outputVersion) return null;
  const room = record.source?.conversationId || record.source?.threadId;
  if (room && newer.conversationId && room !== newer.conversationId && room !== record.source?.threadId) return null;
  if (p.supersededBy && p.supersededBy.version >= newer.version) return null;
  return { ...record, provenance: { ...p, supersededBy: { outputId: newer.id, version: newer.version, at: now } } };
}

export function restoreResultCardRecord(value) {
  if (!value || typeof value !== 'object' || value.version !== 1) return null;
  const source = value.source && typeof value.source === 'object' ? value.source : {};
  const threadId = resultRef(source.threadId);
  const messageId = resultRef(source.messageId), answerId = resultRef(source.answerId);
  if (!threadId || (!messageId && !answerId)) return null;
  const text = typeof value.text === 'string'
    ? sliceChatUtf16Safe(value.text.replace(CHAT_LONE_SURROGATE_RE, ''), RESULT_CARD_TEXT_LIMIT)
    : '';
  const artifacts = (Array.isArray(value.artifacts) ? value.artifacts : []).filter(usableArtifact).slice(0, RESULT_CARD_ARTIFACT_LIMIT).map(copy);
  if (!text.trim() && !artifacts.length) return null;
  const totalChars = Number.isSafeInteger(value.totalChars) && value.totalChars >= text.length ? value.totalChars : text.length;
  const author = resultLine(source.author, 40) || 'Codex';
  // CHAT-08: a card opened from a published-result chip remembers which result
  // and version it shows; all three travel together or not at all.
  const published = outputId(source.outputId) && typeof source.outputKey === 'string' && OUTPUT_KEY_PATTERN.test(source.outputKey)
    && Number.isSafeInteger(source.outputVersion) && source.outputVersion >= 1
    ? { outputId: source.outputId, outputKey: source.outputKey, outputVersion: source.outputVersion } : {};
  return {
    version: 1, title: resultLine(value.title, 80) || resultCardTitle(text, author),
    text, totalChars, truncated: totalChars > text.length, artifacts,
    source: {
      threadId, threadTitle: resultLine(source.threadTitle, 80), conversationId: resultRef(source.conversationId),
      runId: resultRef(source.runId), answerId, messageId, author,
      answeredAt: Number.isFinite(source.answeredAt) ? source.answeredAt : null,
      ...published,
    },
    createdAt: Number.isFinite(value.createdAt) ? value.createdAt : null,
    ...(resultProvenance(value.provenance) ? { provenance: resultProvenance(value.provenance) } : {}),
  };
}

// D-K3 is still open (how a result card is saved). This card copies the body
// (at most RESULT_CARD_TEXT_LIMIT, the same cap as a published result) into
// the Desk/Board record, as the CHAT-04 card does, so a saved Board restores
// it without the bridge; the bridge's blob stays the version history. If
// D-K3 lands on 'reference only', drop `text` here and read on restore.
/** The card record for an Agent-published result the chip just read from the bridge, or null. */
export function publishedOutputCardRecord(thread, message, output, markdown, { author = 'Codex', now = Date.now() } = {}) {
  const published = publishedOutputRecord(output);
  if (!thread?.id || !published || typeof markdown !== 'string' || !markdown.trim()) return null;
  const name = resultLine(author, 40) || 'Codex';
  return restoreResultCardRecord({
    version: 1, title: published.title, text: sliceChatUtf16Safe(markdown.replace(CHAT_LONE_SURROGATE_RE, ''), RESULT_CARD_TEXT_LIMIT), totalChars: markdown.length, artifacts: [],
    source: {
      threadId: thread.id, threadTitle: thread.title, conversationId: published.conversationId || message?.conversationId || thread.conversationId || null,
      runId: published.runId || message?.runId || null, answerId: published.answerId || message?.answerId || null,
      messageId: message?.id || null, author: name, answeredAt: published.createdAt ?? message?.createdAt ?? null,
      outputId: published.id, outputKey: published.outputKey, outputVersion: published.version,
    },
    createdAt: now,
    provenance: resultCardProvenance(thread, { runId: published.runId || message?.runId || null, answerId: published.answerId || message?.answerId || null, output: published, now }),
  });
}

/** The card record for one answer, at the moment 대표님 asks for it, or null. */
export function resultCardRecord(thread, message, { author = 'Codex', now = Date.now() } = {}) {
  if (!canKeepResultCard(thread, message)) return null;
  const full = typeof message.content === 'string' ? message.content : '';
  const name = resultLine(author, 40) || 'Codex';
  return restoreResultCardRecord({
    version: 1, title: resultCardTitle(full, name), text: sliceChatUtf16Safe(full.replace(CHAT_LONE_SURROGATE_RE, ''), RESULT_CARD_TEXT_LIMIT), totalChars: full.length,
    artifacts: (message.artifacts || []).filter(usableArtifact),
    source: {
      threadId: thread.id, threadTitle: thread.title, conversationId: message.conversationId || thread.conversationId || null,
      runId: message.runId || null, answerId: message.answerId || null, messageId: message.id || null, author: name,
      answeredAt: message.createdAt,
    },
    createdAt: now,
    provenance: resultCardProvenance(thread, { runId: message.runId || null, answerId: message.answerId || null, now }),
  });
}

/** One open card per answer: the same answer asked for again focuses its card. A published result is one card per outputKey, whatever its version. */
export function resultCardKey(record) {
  const source = record?.source;
  const room = source?.conversationId || source?.threadId;
  if (room && source?.outputKey) return `${room}/output/${source.outputKey}`;
  const answer = source?.answerId || source?.messageId;
  return room && answer ? `${room}/${answer}` : null;
}

/** The card's '출처' line and the note for a copy cut at the limit. `threads`: this computer's rooms, for the name the room is shown by now. */
export function resultCardSourceView(record, { formatTime = null, threads = null } = {}) {
  const source = record?.source || {};
  const { room, when } = resultCardSource(source, formatTime, threads);
  return {
    line: `출처 · ${[room, `${source.author || 'Codex'}의 답변`, ...when].join(' · ')}`,
    truncatedNote: record?.truncated ? `답변이 길어 앞부분 ${groupDigits(record.text.length)}자만 담았습니다. 전체는 대화에서 볼 수 있습니다.` : null,
  };
}
function resultCardSource(source, formatTime, threads) {
  const found = threads ? findResultCardMessage(threads, source)?.thread : null, name = found ? roomShownName(found).trim() : '';
  const time = typeof formatTime === 'function' && Number.isFinite(source.answeredAt) ? formatTime(source.answeredAt) : '';
  // A room that goes by its Agent alone, or is gone from this computer, needs the word after it.
  return { room: name && name !== source.author ? name : `${name || source.threadTitle || '이름 없는'} 대화`,
    when: [source.outputVersion ? `게시한 결과 · 버전 ${source.outputVersion}` : null, time].filter(Boolean) };
}
/** The same in few words, for the foot of the card: the room (may be cut short on a narrow card), then who answered and when (never cut). `line` is all of it. */
export function resultCardSourceParts(record, options = {}) {
  const source = record?.source || {}, { room, when } = resultCardSource(source, options.formatTime, options.threads);
  return { room, rest: [source.author || 'Codex', ...when].join(' · '), line: resultCardSourceView(record, options).line };
}
/** Whether the card's name only says the first line of its own answer again. */
export function resultCardTitleRepeats(record) {
  const author = record?.source?.author;
  return !!record?.text?.trim() && record.title === resultCardTitle(record.text, author) && record.title !== `${author || 'Codex'}의 답변`;
}

/** The room and the answer a card came from, for '채팅에서 보기'; the message is null when the room no longer has it. */
export function findResultCardMessage(threads, source) {
  if (!source || typeof source !== 'object' || !Array.isArray(threads)) return null;
  const threadId = typeof source.threadId === 'string' && source.threadId ? source.threadId : null;
  const thread = (threadId && threads.find(item => item?.id === threadId))
    || (source.conversationId ? threads.find(item => item?.conversationId === source.conversationId) : null);
  if (!thread) return null;
  const messages = Array.isArray(thread.messages) ? thread.messages : [];
  const hasOutputId = (item, targetId) => Array.isArray(item?.outputs) && item.outputs.some(out =>
    out?.id === targetId || (Array.isArray(out?.versions) && out.versions.some(ver => ver?.id === targetId)));
  const message = (source.messageId && messages.find(item => item?.role === 'assistant' && item?.id === source.messageId
      && (!source.answerId || !item.answerId || item.answerId === source.answerId)
      && (!source.runId || !item.runId || item.runId === source.runId)))
    || (source.outputId && messages.find(item => item?.role === 'assistant' && hasOutputId(item, source.outputId)))
    || (source.answerId && messages.find(item => item?.role === 'assistant' && item.answerId === source.answerId
      && (!source.runId || !item.runId || item.runId === source.runId)))
    || (source.messageId && messages.find(item => item?.role === 'assistant' && item?.id === source.messageId)) || null;
  return { thread, message };
}

// A finished answer this long reads as a folded preview in Chat.
export const LONG_ANSWER_LIMITS = Object.freeze({ chars: 4000, lines: 80, codeBlocks: 3, codeChars: 1600, previewChars: 1200, previewLines: 16 });
/** Whether an answer folds, and the preview Chat draws (a cut code block is closed so it still reads as code). */
export function longAnswerView(text, limits = LONG_ANSWER_LIMITS) {
  const value = typeof text === 'string' ? text : '';
  const lines = value.split('\n');
  const codeBlocks = (value.match(/```[\w+-]*\n?[\s\S]*?```/g) || []).length;
  const folded = { long: false, preview: value, totalChars: value.length, lineCount: lines.length, codeBlocks, summary: '' };
  if (!(value.length > limits.chars || lines.length > limits.lines || (codeBlocks >= limits.codeBlocks && value.length > limits.codeChars))) return folded;
  const kept = [];
  let used = 0;
  for (const line of lines) {
    if (kept.length >= limits.previewLines || used >= limits.previewChars) break;
    const room = limits.previewChars - used;
    if (line.length > room) {
      const cut = sliceChatUtf16Safe(line, room);
      const space = cut.lastIndexOf(' ');
      kept.push(`${space > room * 0.6 ? cut.slice(0, space) : cut}…`);
      break;
    }
    kept.push(line);
    used += line.length + 1;
  }
  let preview = kept.join('\n').replace(/\s+$/, '');
  if ((preview.match(/```/g) || []).length % 2) preview += '\n```';
  if (preview.length >= value.length) return folded;
  const summary = ['긴 답변이라 앞부분만 보여 드립니다', `전체 ${groupDigits(value.length)}자`, codeBlocks ? `코드 ${codeBlocks}개` : null].filter(Boolean).join(' · ');
  return { ...folded, long: true, preview, summary };
}

// L38: the Desk record (Firefox pref, hard limit about 1 MB) keeps room identity and screen state, not the conversation text.
// A room the bridge's chat store already holds (localConversationId, history loaded) is saved without messages; the store is the
// original and loadLocalHistoryThread() merges it back on restore. A room the store does not hold keeps its messages. If the
// record is still over maxBytes, the largest room fields go first (messages, then other non-identity fields) so the Cards are always saved.
export const DESK_RECORD_MAX_BYTES = 256 * 1024;
const DESK_ROOM_IDENTITY_KEYS = new Set(['id', 'type', 'title', 'engineId', 'engineProfileId', 'localConversationId', 'conversationId', 'clientBindingId',
  'bindingAccountKey', 'bindingState', 'retainedNativeBinding', 'earlierNativeBindings', 'projectId', 'project', 'routing', 'createdAt', 'updatedAt', 'model', 'name', 'persistentPick']);
const safeRecordClone = (value, seen = new WeakSet()) => {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (seen.has(value)) return Array.isArray(value) ? [] : {};
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map(item => safeRecordClone(item, seen));
    const out = {};
    for (const key of Object.keys(value)) {
      let prop;
      try {
        prop = value[key];
      } catch {
        continue;
      }
      ownSet(out, key, safeRecordClone(prop, seen));
    }
    return out;
  } finally {
    seen.delete(value);
  }
};
const utf8Bytes = value => {
  try {
    const json = JSON.stringify(value);
    return json ? new TextEncoder().encode(json).length : 0;
  } catch {
    try {
      const json = JSON.stringify(safeRecordClone(value));
      return json ? new TextEncoder().encode(json).length : 0;
    } catch {
      return 0;
    }
  }
};
const ensureSerializableRow = row => {
  if (!row || typeof row !== 'object') return row;
  try {
    JSON.stringify(row);
    return row;
  } catch {
    return safeRecordClone(row);
  }
};
// The chat store calls every question 'accepted', also one nobody knows to have got through. The person's words that did not go, and that doubt, have no copy but this record.
export const messagesOutsideStore = thread => (Array.isArray(thread?.messages) ? thread.messages : [])
  .filter(message => message?.role === 'user' && NOT_THROUGH.has(message.status) && (onItsWay(message) || !storePlace(message)));
export function compactDeskChatForRecord(snapshot, { bridgeBacked = false, maxBytes = DESK_RECORD_MAX_BYTES } = {}) {
  const threads = snapshot?.chat?.threads;
  if (!Array.isArray(threads)) return snapshot;
  let rows = threads.map(rawThread => {
    const thread = ensureSerializableRow(rawThread);
    return bridgeBacked && thread?.localConversationId && Array.isArray(thread.messages) && thread.messages.length
      ? { ...thread, messages: messagesOutsideStore(thread) } : thread;
  });
  const rest = { ...snapshot, chat: { ...snapshot.chat, threads: [] } };
  const budget = Math.floor(maxBytes * 0.98) - utf8Bytes(rest);
  let total = rows.reduce((sum, row) => sum + utf8Bytes(row) + 1, 0);
  // Per-field sizes are measured once, then the largest go first until the record fits.
  const shrink = (pick) => {
    if (total <= budget) return;
    const fields = [];
    rows.forEach((row, index) => {
      if (!row || typeof row !== 'object') return;
      for (const key of Object.keys(row)) {
        if (!pick(key)) continue;
        let val;
        try { val = row[key]; } catch { continue; }
        fields.push({ index, key, gain: key === 'messages' ? utf8Bytes(val) - 2 : utf8Bytes(val) + key.length + 4 });
      }
    });
    fields.sort((a, b) => b.gain - a.gain);
    const next = rows.map(row => row && typeof row === 'object' ? { ...row } : row);
    for (const { index, key, gain } of fields) {
      if (total <= budget || gain <= 12) break;
      if (key === 'messages') next[index].messages = []; else delete next[index][key];
      total -= gain;
    }
    rows = next;
  };
  shrink(key => key === 'messages');
  shrink(key => !DESK_ROOM_IDENTITY_KEYS.has(key) && key !== 'messages');
  return { ...snapshot, chat: { ...snapshot.chat, threads: rows } };
}
