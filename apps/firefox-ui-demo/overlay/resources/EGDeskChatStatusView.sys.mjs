/* EG-Desk Chat status view: what the conversation says about a run's state.
 *
 * Pure view model. The Chat stays quiet like a messenger while nothing is
 * going on, and says what an Agent is waiting on when it waits for 대표님.
 * Nothing here sends, approves, answers or moves anything.
 */

const oneLine = (value, limit = 120) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  const points = [...text];
  return points.length > limit ? `${points.slice(0, limit - 1).join('')}…` : text;
};

const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);

/**
 * The status line above the composer is hidden while nothing asks for
 * attention: no run yet, or a finished run whose result is whole. Anything in
 * progress, stopped, failed, unconfirmed or waiting on 대표님 keeps the line.
 */
export function statusRowQuiet({
  status = 'ready', bindingHeld = false, unobservedPreviousRun = false,
  approvals = 0, questions = 0, blocked = 0, scope = null,
} = {}) {
  if (status !== 'ready' && status !== 'completed') return false;
  if (bindingHeld || unobservedPreviousRun) return false;
  if (count(approvals) || count(questions) || count(blocked)) return false;
  return !scope || scope.completeness === 'full';
}

// Lane n-v9-status (canonical look only; look off: neither is used and the DOM stays as it was).
// New words on screen, one place, waiting for approval.
export const LOCAL_HISTORY_ONLY_TEXT = '이 컴퓨터에 있는 대화만 표시됩니다';

/**
 * With the look on, a finished run that waits on nothing (no approval, question or blocked work, result whole) no longer says
 * '응답 완료' above the composer even when no answer bubble carries the way into its record: the row rests ('done') and keeps only
 * the quiet way into the record. '' = the row is drawn as before. A row that is already quiet (hidden) is left alone.
 */
export function statusRowRest({ designOn = false, quiet = false, ...row } = {}) {
  if (designOn !== true || quiet === true) return '';
  return row.status === 'completed' && statusRowQuiet(row) ? 'done' : '';
}

/**
 * With the look on, the 'range not confirmed' fact of a local-only history reads as one short faint line; the full sentence stays
 * as the tooltip. Only that case: a partial history or a history with reasons (a failure) keeps its line. null = as before.
 */
export function localHistoryOnlyRest({ designOn = false, coverage = null } = {}) {
  if (designOn !== true || !coverage || coverage.status !== 'unknown') return null;
  if (Array.isArray(coverage.reasons) ? coverage.reasons.length : coverage.reasons) return null;
  return { rest: 'local-only', text: LOCAL_HISTORY_ONLY_TEXT };
}

/** The small '…' beside an answer's time: only the last answer of a run carries it. */
export function answerActivityShown(message, lastAnswerId) {
  return message?.role === 'assistant' && typeof message.runId === 'string' && message.runId.length > 0
    && typeof lastAnswerId === 'string' && !!lastAnswerId && lastAnswerId === message.id;
}

const liveApprovals = run => (Array.isArray(run?.pendingApprovals) ? run.pendingApprovals : [])
  .filter(approval => approval && approval.stale !== true && (approval.status === undefined || approval.status === 'pending'));
const liveQuestions = run => (Array.isArray(run?.pendingUserInputs) ? run.pendingUserInputs : [])
  .filter(input => input && input.status === 'pending' && input.stale !== true);

/** u5: how many requests (approvals and questions the person has not answered) the runs of a room are waiting on, counted the way waitingAsk reads them. */
export function waitingAskCount(runs) {
  let count = 0;
  for (const run of Array.isArray(runs) ? runs : []) if (run && run.localHistory !== true) count += liveApprovals(run).length + liveQuestions(run).length;
  return count;
}

/**
 * What a waiting run asks of 대표님, in one line, with the button that goes to
 * answer it. The decision itself stays in the activity record: this only says
 * what is asked and where to go. null while the run waits on nothing.
 */
export function waitingAsk(run) {
  if (!run || run.localHistory === true) return null;
  const approvals = liveApprovals(run);
  if (approvals.length) {
    const [first] = approvals;
    const command = oneLine(first.command, 96);
    const reason = oneLine(first.reason, 96);
    const detail = command ? `실행 요청 · ${command}` : reason || (first.kind === 'fileChange' ? '파일 변경을 적용해도 되는지 묻고 있습니다' : '실행해도 되는지 묻고 있습니다');
    return { kind: 'approval', detail, actionLabel: '확인하기', more: approvals.length - 1,
      activityId: typeof first.itemId === 'string' && first.itemId ? first.itemId : null };
  }
  const questions = liveQuestions(run);
  if (questions.length) {
    const [first] = questions;
    const question = Array.isArray(first.questions) ? first.questions[0] : null;
    const header = oneLine(question?.header, 40);
    const text = oneLine(question?.question, 96);
    const detail = [header, text].filter(Boolean).join(' · ') || '답변이 필요한 질문이 있습니다';
    const total = questions.reduce((sum, input) => sum + (Array.isArray(input.questions) ? input.questions.length : 1), 0);
    return { kind: 'question', detail, actionLabel: '답하기', more: Math.max(0, total - 1),
      activityId: typeof first.itemId === 'string' && first.itemId ? first.itemId : null };
  }
  return null;
}

/** '외 2건' for the asks the one line does not name. */
export const waitingMoreText = ask => (count(ask?.more) ? `외 ${ask.more}건` : '');

const SCOPE_NAMES = { full: '전체', partial: '부분', none: '없음' };

/**
 * Result scope of a finished run that split its work: how much of it actually
 * came back, apart from the run state itself. `statuses` are the sub-Agent
 * display states (done | blocked | stopped | active). null for a single answer
 * or a run still going — a partial result is not a run state.
 */
export function resultScope(run, statuses = []) {
  if (run?.status !== 'completed' || !Array.isArray(statuses) || !statuses.length) return null;
  const tally = name => statuses.filter(status => status === name).length;
  const done = tally('done'), failed = tally('blocked');
  // Stopped, closed early or no longer observed: not finished, cause not claimed.
  const unfinished = statuses.length - done - failed;
  const completeness = done === statuses.length ? 'full' : done === 0 ? 'none' : 'partial';
  const parts = [`완료 ${done}`, failed ? `실패 ${failed}` : '', unfinished ? `미완료 ${unfinished}` : ''].filter(Boolean);
  return { completeness, done, failed, unfinished, total: statuses.length,
    text: `${SCOPE_NAMES[completeness]} · ${parts.join(' / ')}` };
}

/** '03:12 확인' — when the connection state was last observed. null when never. */
export function checkedClockText(at) {
  if (!Number.isFinite(at) || at <= 0) return null;
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  const two = value => String(value).padStart(2, '0');
  return `${two(when.getHours())}:${two(when.getMinutes())} 확인`;
}

/** A state the screen cannot vouch for names when it was last checked. */
export function uncertainStatusText(text, checkedAt) {
  const label = typeof text === 'string' ? text : '';
  if (!/미확인|확인 필요|연결 끊김/.test(label)) return label;
  const checked = checkedClockText(checkedAt);
  return checked ? `${label} · ${checked}` : label;
}

/**
 * The connection state as one line: what is observed, when it was last
 * checked, and one retry. Everything else — a history read that failed while
 * the bridge was away, the raw transport error — folds under '자세히', so a
 * lost connection never stacks a second alert. null while the bridge answers.
 * `notice` is SurfaceState.bridgeConnectionNotice(); the cause is not claimed.
 */
export function connectionLine(notice, { localHistoryError = null, checkedAt = null } = {}) {
  if (!notice || typeof notice.state !== 'string' || notice.state === 'online') return null;
  const history = typeof localHistoryError === 'string' ? localHistoryError.trim() : '';
  const details = (Array.isArray(notice.details) ? notice.details : []).filter(line => typeof line === 'string' && line);
  return { state: notice.state, text: notice.text, action: notice.action || null,
    checked: checkedClockText(checkedAt), details: history ? [history, ...details] : details };
}

/**
 * Whether the task list opens by itself: once, when a wait that needs 대표님
 * (a question or an approval) appears that was not there before. Folding it
 * keeps it folded until a new one shows up.
 */
export function taskAttention({ keys = [], seen = [], open = false } = {}) {
  const current = [...new Set((Array.isArray(keys) ? keys : []).filter(key => typeof key === 'string' && key))];
  const known = new Set(Array.isArray(seen) ? seen : []);
  const fresh = current.some(key => !known.has(key));
  const changed = fresh || current.length !== known.size;
  return { open: open === true || fresh, opened: fresh && open !== true, seen: current, changed };
}

export const CALM_RUN_STATUS_LABELS = Object.freeze({
  '연결 끊김 · 실행 상태 확인 필요': '응답 확인 필요',
  '실행 상태 확인 필요': '응답 확인 필요',
  '이전 연결의 실행 상태 미확인': '이전 응답 확인 필요',
  '지난 실행 · 현재 상태 미확인': '이전 실행 확인 필요',
  '첨부 캡처 준비 중 · 아직 전송하지 않음': '첨부 준비 중',
  '로컬 기록 · 연결 확인 필요': '연결 확인 필요',
});

export const CALM_ACTIVITY_ACTION_LABEL = '활동 보기';

/**
 * Calm inline status-row copy for the canonical surface look: replaces verbose
 * runtime jargon with concise human copy while preserving any checked clock
 * suffix and returning the original full text for tooltip/title.
 */
export function calmRunStatusView(statusText, activityLabel = '') {
  const rawStatus = typeof statusText === 'string' ? statusText.trim() : '';
  const rawActivity = typeof activityLabel === 'string' ? activityLabel.trim() : '';
  let nextStatus = rawStatus;
  let changed = false;
  const clockMatch = rawStatus.match(/^(.*?)( · \d\d:\d\d 확인)$/);
  const base = clockMatch ? clockMatch[1] : rawStatus;
  const suffix = clockMatch ? clockMatch[2] : '';
  if (Object.hasOwn(CALM_RUN_STATUS_LABELS, base)) {
    nextStatus = `${CALM_RUN_STATUS_LABELS[base]}${suffix}`;
    changed = nextStatus !== rawStatus;
  }
  const nextActivity = rawActivity === '활동 기록' ? CALM_ACTIVITY_ACTION_LABEL : rawActivity;
  return {
    text: nextStatus,
    title: changed ? rawStatus : '',
    activityLabel: nextActivity,
    changed: changed || nextActivity !== rawActivity,
  };
}
