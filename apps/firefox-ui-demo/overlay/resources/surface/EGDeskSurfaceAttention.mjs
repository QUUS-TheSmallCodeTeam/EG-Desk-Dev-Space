// EG-Desk attention notice model (UX-06 remainder).
// Pure: no DOM, no storage, no imports. The screen file passes chat events in
// and draws the one notice under the top bar; clicking it opens the Chat peek
// through state.peekChatForAttention.
//
// Which chat events need the person:
//  - approval.required / userInput.required: the Agent waits for an answer;
//  - run.completed with status 'blocked': the run stopped and needs the person;
//  - run.completed (any other end) while the Chat is not visible.
// One notice per run (repeats of the same run do not count twice); only one
// notice is shown at a time, with how many runs are waiting.

const LINES = Object.freeze({
  approval: '승인을 기다리고 있습니다.',
  input: '답변을 기다리고 있습니다.',
  blocked: '작업이 막혀 확인이 필요합니다.',
  finished: '작업을 마쳤습니다.',
  failed: '작업이 실패했습니다.',
});
// With what is asked at hand, the notice says that, in the words the list of conversations has for it.
const WAITS = Object.freeze({ approval: '승인 대기', input: '답변 대기' });

export function emptyAttention() {
  return Object.freeze({ items: Object.freeze([]) });
}

// event: a chat.event v2 ({ event, runId, details }); context: { chatVisible, asked: what the run asks, in one line, said: the whole line, for what
// has words of its own where it waits (a step in the list of steps) }.
// Returns the reason string or null.
export function attentionReason(event, context = {}) {
  const ctx = context && typeof context === 'object' ? context : {};
  const name = event?.event;
  if (name === 'approval.required') return 'approval';
  if (name === 'userInput.required') return 'input';
  if (name === 'heldAsk.changed' && event.details?.heldAsk?.state === 'waiting' && !ctx.chatVisible) return 'approval';
  if (name === 'run.completed') {
    const status = event.details?.status || 'completed';
    if (status === 'blocked') return 'blocked';
    if (ctx.chatVisible) return null;
    if (ctx.heldAsk === true) return 'approval'; // it ended with a question: a command waits for a yes or no
    if (status === 'completed') return ctx.onsitePresence === true ? null : 'finished'; // EGDESK_AGENT_ONSITE_PRESENCE (default off)
    if (status === 'failed') return 'failed';
  }
  return null;
}

const ATTENTION_MAX_ITEMS = 200;

function sanitizeAgentLabel(value) {
  if (typeof value !== 'string') return null;
  let clean = typeof value.toWellFormed === 'function' ? value.toWellFormed() : value;
  clean = clean.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean || null;
}

function validItems(model) {
  return Array.isArray(model?.items) ? model.items.filter(item => item && typeof item === 'object' && typeof item.runId === 'string' && item.runId) : [];
}

function trimAttentionItems(items) {
  if (items.length <= ATTENTION_MAX_ITEMS) return items;
  const out = [...items];
  while (out.length > ATTENTION_MAX_ITEMS) {
    const dropIdx = out.findIndex(item => !isHumanNeededReason(item.reason));
    out.splice(dropIdx >= 0 ? dropIdx : 0, 1);
  }
  return out;
}

function runKey(event) {
  const id = event?.runId || event?.details?.runId;
  return typeof id === 'string' && id ? id : null;
}

export function noteChatEvent(model, event, context = {}) {
  const current = validItems(model);
  const runId = runKey(event);
  if (!runId) return model || emptyAttention();
  const ctx = context && typeof context === 'object' ? context : {};
  const roomId = typeof ctx.roomId === 'string' && ctx.roomId ? ctx.roomId : null;
  const reason = attentionReason(event, ctx);
  if (!reason) {
    // The room moved on: how its earlier run ended is no longer news. A question that still waits stays.
    if (event.event === 'run.started' && roomId) {
      const kept = current.filter(item => item.roomId !== roomId || item.reason === 'approval' || item.reason === 'input');
      if (kept.length < current.length) return Object.freeze({ items: Object.freeze(kept) });
    }
    // The person answered here; that run no longer waits.
    const isResolved = ['approval.resolved', 'userInput.resolved'].includes(event.event)
      || event.event === 'heldAsk.changed' && event.details?.heldAsk?.state !== 'waiting';
    // A run that is over waits for nobody, whether or not its engine took the question back first.
    const isEnded = event.event === 'run.completed'
      || event.engineId === 'antigravity' && event.event === 'run.unavailable';
    if ((isResolved || isEnded)
      && current.some(item => item.runId === runId && (item.reason === 'approval' || item.reason === 'input'))) {
      return Object.freeze({ items: Object.freeze(current.filter(item => item.runId !== runId)) });
    }
    return model || emptyAttention();
  }
  const agentName = sanitizeAgentLabel(ctx.agentName) || 'Agent';
  const asked = Object.hasOwn(WAITS, reason) ? sanitizeAgentLabel(ctx.asked) : null;
  const said = Object.hasOwn(WAITS, reason) ? sanitizeAgentLabel(ctx.said) : null;
  const item = Object.freeze({ runId, reason, agentName, ...(roomId ? { roomId } : {}), ...(asked ? { asked } : {}), ...(said ? { said } : {}) });
  const rest = current.filter(entry => entry.runId !== runId);
  return Object.freeze({ items: Object.freeze(trimAttentionItems([...rest, item])) });
}

export function dismissAttention() {
  return emptyAttention();
}

// The one the notice speaks of, and what is left once it was gone to: { roomId, runId, asks, rest }, null where there is no talk to go to.
// `asks`: it stands in the talk with a question (approval or answer), not with how the run ended.
export function nextAttention(model) {
  const items = validItems(model), latest = items.at(-1);
  if (!latest?.roomId) return null;
  return Object.freeze({ roomId: latest.roomId, runId: latest.runId, asks: latest.reason === 'approval' || latest.reason === 'input', rest: Object.freeze({ items: Object.freeze(items.slice(0, -1)) }) });
}

// What the screen draws: null, or { agentName, line, count, label }.
export function attentionNotice(model) {
  const items = validItems(model);
  if (!items.length) return null;
  const latest = items[items.length - 1];
  const count = items.length;
  const reason = typeof latest?.reason === 'string' && Object.hasOwn(LINES, latest.reason) ? latest.reason : 'finished';
  const asked = Object.hasOwn(WAITS, reason) ? sanitizeAgentLabel(latest.asked) : null;
  const line = sanitizeAgentLabel(latest.said) || (asked ? `${WAITS[reason]}: ${asked}` : LINES[reason]);
  const agentName = sanitizeAgentLabel(latest.agentName) || 'Agent';
  const more = count > 1 ? ` 외 ${count - 1}건` : '';
  return Object.freeze({
    runId: latest.runId, reason: latest.reason, agentName, line, count,
    label: `${agentName}: ${line}${more} 대화 열기`,
  });
}

// Which Agent name the notice shows, from what the chat event's run carries:
// the run's own name, then the room's Board Thread member for the run's Agent
// profile, then the room's selected Agent profile. 'Agent' stays the fallback.
// sources: { run, members (Board Thread room members), roomProfile ({ name }) }.
export function attentionAgentName(sources = {}) {
  const { run = null, members = null, roomProfile = null } = sources && typeof sources === 'object' ? sources : {};
  const clean = sanitizeAgentLabel;
  const direct = clean(run?.agentName) || clean(run?.profileName);
  if (direct) return direct;
  const profileId = clean(run?.agentProfileId) || clean(run?.agentId);
  const agents = Array.isArray(members) ? members.filter(member => member?.kind === 'agent' && clean(member.label)) : [];
  const member = (profileId && agents.find(entry => entry.profileId === profileId)) || (agents.length === 1 ? agents[0] : null);
  return clean(member?.label) || clean(roomProfile?.name) || 'Agent';
}

// Where the notice sits: just under the top bar's bottom edge (its real rect),
// 52px when the bar is not there to measure.
export function attentionNoticeTop(topBarRect, gap = 8) {
  const bottom = Number(topBarRect?.bottom);
  const effectiveGap = Number.isFinite(gap) ? gap : 8;
  return Number.isFinite(bottom) && bottom > 0 ? Math.max(0, Math.round(bottom + effectiveGap)) : 52;
}

// EGDESK_AGENT_ONSITE_PRESENCE-BEGIN
// W4 (flag EGDESK_AGENT_ONSITE_PRESENCE, default off): keep P3 alerts that require
// a human response (approval, question, blocked, failed) while routing plain completion
// notices to on-site card and viewport-edge presence instead of the top-center toast.
const HUMAN_NEEDED_REASONS = new Set(['approval', 'input', 'blocked', 'failed']);

export function isHumanNeededReason(reason) {
  return typeof reason === 'string' && HUMAN_NEEDED_REASONS.has(reason);
}

export function filterOnsiteAttentionModel(model) {
  const items = validItems(model);
  if (!items.length) return model || emptyAttention();
  const kept = items.filter(item => isHumanNeededReason(item?.reason));
  if (kept.length === items.length) return model;
  return Object.freeze({ items: Object.freeze(kept) });
}

export function onsiteRunSignal(event) {
  const name = event?.event;
  const runId = runKey(event);
  if (!name || !runId) return null;
  if (name === 'run.started') return Object.freeze({ runId, state: 'working', kind: 'started' });
  if (name === 'run.unavailable') return Object.freeze({ runId, state: 'interrupted', kind: 'unavailable' });
  if (name === 'run.completed') {
    const raw = typeof event?.details?.status === 'string' && event.details.status ? event.details.status : 'completed';
    if (raw === 'completed') return Object.freeze({ runId, state: 'done', kind: 'completed' });
    if (raw === 'failed') return Object.freeze({ runId, state: 'failed', kind: 'failed' });
    if (raw === 'interrupted' || raw === 'cancelled') return Object.freeze({ runId, state: 'interrupted', kind: raw });
    if (raw === 'blocked') return Object.freeze({ runId, state: 'interrupted', kind: 'blocked' });
    return Object.freeze({ runId, state: 'done', kind: raw });
  }
  return null;
}
// EGDESK_AGENT_ONSITE_PRESENCE-END
