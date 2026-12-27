// Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off; bridge capabilities browserProcedures and browserProcedureAuto): a saved procedure
// keeps itself in shape. Pure view logic: how a procedure is doing, whether it is worn out, the shorter path it is offered, and the
// recorded demonstrations a draft can be made from. Nothing here asks the bridge or draws; every value comes in as an argument.
// All visible words are PROPOSALS (the owner confirms them) and live in AUTO_COPY below, in one place.

import { browserStepsProcedure, PROCEDURE_RUN_LABEL, savedNameText, seconds } from './EGDeskBrowserStepsView.sys.mjs';
import { SIGNIN_HOSTS } from './EGDeskSurfaceState.sys.mjs';
import { SENSITIVE_HOST_RE } from './EGDeskTextSanitizer.sys.mjs';

export const AUTO_COPY = Object.freeze({
  runningSavedBadge: PROCEDURE_RUN_LABEL,
  staleBadge: '낡음',
  staleHint: '같은 단계가 2번 연속 실패해 자동 추천에서 제외되었습니다. 수동으로 실행하거나 다시 활성화할 수 있습니다.',
  staleClearBtn: '다시 활성화',
  statsRuns: (n) => `${n}회 실행`,
  statsRate: (pct) => `성공률 ${pct}%`,
  statsMedian: (secText) => `중앙 ${secText}`,
  statsNone: '실행 기록 없음',
  suggestionTitle: '더 짧은 경로 제안',
  suggestionTitleNew: '새 경로 제안',
  suggestionFewer: (from, to) => `${from}단계 -> ${to}단계로 줄인 경로가 검증되었습니다.`,
  suggestionFaster: (fromSec, toSec) => `소요 시간을 ${fromSec}에서 ${toSec}로 줄인 경로가 검증되었습니다.`,
  suggestionNew: '지금 화면에서 끝까지 진행되는 경로가 검증되었습니다.',
  suggestionAccept: '제안 적용',
  suggestionDismiss: '무시',
  suggestionAccepted: '새 버전으로 적용했습니다.',
  suggestionFailed: '제안을 적용하지 못했습니다.',
  recordingsTitle: '시연에서 절차 만들기',
  recordingsEmpty: '변환할 수 있는 브라우저 시연 녹화가 없습니다.',
  recordingCreateBtn: '절차 초안 만들기',
  recordingConverting: '시연 녹화에서 단계를 정리하는 중…',
  recordingConvertFailed: '시연 녹화에서 절차를 만들지 못했습니다.',
  recordingSensitiveNote: (n) => `비밀번호 등 민감 단계 ${n}개는 실행 때 직접 입력으로 표시했습니다.`,
  recordingOpaqueNote: (n) => `로그인/인증 화면 기록 ${n}건은 안전을 위해 제외했습니다.`,
  recordingOriginNote: '시작 주소를 녹화된 사이트 주소 기준으로 채웠습니다. 저장 전 확인해 주세요.',
  // The next three are the words the procedure list already uses (COPY in EGDeskProcedureView, which reads this module).
  siteUnknown: '사이트 미상',
  stepCount: (n) => `${n}단계`,
  today: '오늘',
});

const SUGGESTION_ID_RE = /^sug-[0-9a-f]{12,32}$/;
const RECORDING_ID_RE = /^rec-\d{14}-[0-9a-f]{6}$/;
const CARD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const SITE_RE = /^([a-z0-9._-]{1,253})(?::(\d{1,5}))?$/;
const SITE_PART_RE = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
const STEP_KEY_RE = /^(?:s\d{1,6}|_start)$/;
const CODE_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const DURATION_MAX_MS = 86_400_000; // a day; a longer 'time a run took' is a broken number
const TIME_MAX_MS = 8.64e15; // the last moment a Date can hold

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const countOf = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const matching = (value, re) => (typeof value === 'string' && re.test(value) ? value : '');
const timeOf = (value) => (Number.isFinite(value) && value > 0 && value <= TIME_MAX_MS ? value : 0); // 0: not known

/** On only when the bridge offers both; takes the bridge state or its capabilities. */
export function procedureAutoEnabled(source) {
  try {
    const capabilities = source?.capabilities ?? source;
    return capabilities?.browserProcedures === true && capabilities?.browserProcedureAuto === true;
  } catch { return false; }
}

/** 1400 -> '1.4초', 12600 -> '13초' (the same words as a step line's time); '' for a value that is no duration. */
export const formatDurationShort = (ms) => (ms > DURATION_MAX_MS ? '' : seconds(ms));

/** How a saved procedure is doing: '12회 실행 · 성공률 92% · 중앙 1.4초'; text is '' before its first counted run. */
export function formatProcedureStats(auto) {
  const runCount = countOf(auto?.runCount);
  if (!runCount) return { text: '', runCount: 0, successRate: null, medianText: '' };
  const rate = auto.successRate;
  const successRate = Number.isFinite(rate) && rate >= 0 && rate <= 100 ? Math.round(rate) : null;
  const medianText = formatDurationShort(auto.medianMs);
  const text = [AUTO_COPY.statsRuns(runCount), successRate === null ? '' : AUTO_COPY.statsRate(successRate), medianText && AUTO_COPY.statsMedian(medianText)].filter(Boolean).join(' · ');
  return { text, runCount, successRate, medianText };
}

/** The mark of a worn-out procedure, or null. reason and steps are codes for the caller, not words to show. */
export function procedureStaleView(auto) {
  if (auto?.stale !== true) return null;
  return {
    badge: AUTO_COPY.staleBadge,
    reason: matching(auto.staleReason, CODE_RE),
    steps: (Array.isArray(auto.staleSteps) ? auto.staleSteps : []).filter((key) => matching(key, STEP_KEY_RE)),
    hint: AUTO_COPY.staleHint,
    clearLabel: AUTO_COPY.staleClearBtn,
  };
}

/** The path offered in place of the saved one while it waits for an answer, or null. Takes the list summary (suggestionPreview) or the
 * full record (suggestion). The sentence follows the numbers: a worn-out procedure can be offered a path with as many steps. */
export function procedureSuggestionView(auto) {
  const offer = auto?.hasPendingSuggestion === true ? auto.suggestionPreview : auto?.suggestion?.status === 'pending' ? auto.suggestion : null;
  const id = matching(offer?.id, SUGGESTION_ID_RE);
  const from = countOf(offer?.baseStepsCount), to = countOf(offer?.candidateStepsCount);
  if (!id || !from || !to) return null;
  const fromTime = formatDurationShort(offer.baseMedianMs), toTime = formatDurationShort(offer.candidateMs);
  const fewer = to < from ? AUTO_COPY.suggestionFewer(from, to) : '';
  // Less time as the person reads it: '10초' to '10.0초' is no gain, and a path that took no time was not measured.
  const faster = fromTime && toTime && offer.candidateMs > 0 && Number.parseFloat(toTime) < Number.parseFloat(fromTime) ? AUTO_COPY.suggestionFaster(fromTime, toTime) : '';
  const shorter = offer.reason === 'faster_verified' ? faster || fewer : fewer || faster;
  return {
    id,
    title: shorter ? AUTO_COPY.suggestionTitle : AUTO_COPY.suggestionTitleNew,
    summary: shorter || AUTO_COPY.suggestionNew,
    acceptLabel: AUTO_COPY.suggestionAccept,
    dismissLabel: AUTO_COPY.suggestionDismiss,
    baseStepsCount: from,
    candidateStepsCount: to,
  };
}

// The same form as the recent runs' time in EGDeskProcedureView; a test holds the two together.
function whenText(ms, now) {
  if (!timeOf(ms)) return '';
  const d = new Date(ms), n = new Date(timeOf(now) || Date.now());
  const clock = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return d.toDateString() === n.toDateString() ? `${AUTO_COPY.today} ${clock}` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${clock}`;
}

// A host is shown as it came or not at all: a broken one is never trimmed into another site's name, and a sign-in host is not named.
function siteText(host) {
  const [, name, port] = matching(host, SITE_RE).match(SITE_RE) ?? [];
  if (!name || !name.split('.').every((part) => SITE_PART_RE.test(part)) || (port !== undefined && !(Number(port) >= 1 && Number(port) <= 65535))) return AUTO_COPY.siteUnknown;
  if (SENSITIVE_HOST_RE.test(name) || SIGNIN_HOSTS.some((signin) => name === signin || name.endsWith(`.${signin}`))) return AUTO_COPY.siteUnknown;
  try { if (new URL(`https://${name}/`).hostname !== name) return AUTO_COPY.siteUnknown; } catch { return AUTO_COPY.siteUnknown; }
  return savedNameText(host, 260) === host ? host : AUTO_COPY.siteUnknown;
}

/** Recorded demonstrations a draft can be made from, newest first. A draft comes from one card, so a recording gives one row for each
 * card a person worked in (one row, should the same card come twice); without a usable card the row has cardId '' and the bridge
 * picks the card. */
export function recordingListRows(recordings, options) {
  const now = isRecord(options) ? options.now : undefined, seen = new Set();
  return (Array.isArray(recordings) ? recordings : [])
    .filter((recording) => isRecord(recording) && matching(recording.recordingId, RECORDING_ID_RE))
    .sort((a, b) => timeOf(b.startedAt) - timeOf(a.startedAt))
    .flatMap((recording) => {
      const label = savedNameText(recording.label);
      const cards = (Array.isArray(recording.cards) ? recording.cards : []).filter((card) => matching(card?.cardId, CARD_ID_RE) && countOf(card.stepCount));
      const places = cards.length ? cards : [{ cardId: '', host: Array.isArray(recording.hosts) ? recording.hosts[0] : '', stepCount: recording.humanStepCount }];
      return places.filter((place) => {
        const key = `${recording.recordingId} ${place.cardId}`;
        return countOf(place.stepCount) > 0 && !seen.has(key) && seen.add(key);
      }).map((place) => {
        const site = siteText(place.host);
        return {
          recordingId: recording.recordingId,
          title: label || site,
          site,
          cardId: place.cardId,
          stepsText: AUTO_COPY.stepCount(place.stepCount),
          timeText: whenText(recording.startedAt, now),
          hasSensitiveSteps: recording.hasSensitiveSteps === true,
        };
      });
    });
}

/** What the person should know before saving a draft made from a recording (the stats of that conversion); [] when nothing. */
export function recordingDraftNotices(stats) {
  const person = countOf(stats?.personSteps), opaque = countOf(stats?.skippedOpaqueEvents);
  return [
    person ? AUTO_COPY.recordingSensitiveNote(person) : '',
    opaque ? AUTO_COPY.recordingOpaqueNote(opaque) : '',
    stats?.startUrlInferredFromOrigin === true ? AUTO_COPY.recordingOriginNote : '',
  ].filter(Boolean);
}

/** The badge of a step block in Chat that ran a saved procedure: { label, procedureName }, or null for any other block. */
export const procedureStepBadge = (block) => browserStepsProcedure(block?.steps);
