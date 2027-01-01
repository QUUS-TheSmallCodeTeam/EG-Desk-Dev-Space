// The current Desk's save status in the Board list. Dates come only from completed writes.

export const RECORD_STATUS_INITIAL = Object.freeze({ savedAt: null, failed: false });

// ECMAScript Date TimeClip bound (±8,640,000,000,000,000 ms); values beyond it produce Invalid Date / NaN clocks.
const MAX_VALID_TIME_MS = 8_640_000_000_000_000;
const validTime = value => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_VALID_TIME_MS;

// One write result → the next status. A write that did not run changes nothing.
// `copy`: the recovery record has this Desk. With saved: false the settings, which the next start opens, do not.
export function nextRecordStatus(previous, { saved, at, copy = false } = {}) {
  const prior = previous && typeof previous === 'object' ? previous : RECORD_STATUS_INITIAL;
  if (saved === true) return validTime(at) ? { savedAt: at, failed: false, ...(copy ? { copy: true } : {}) } : prior;
  if (saved === false) return { savedAt: validTime(prior.savedAt) ? prior.savedAt : null, failed: true, ...(copy && validTime(at) ? { copyAt: at } : {}) };
  return prior;
}

// Local 24-hour clock text, "10:34" or "10:34:02".
export function recordClock(at, { seconds = false } = {}) {
  if (!validTime(at)) return '';
  const date = new Date(at);
  const two = value => String(value).padStart(2, '0');
  const clock = `${two(date.getHours())}:${two(date.getMinutes())}`;
  return seconds ? `${clock}:${two(date.getSeconds())}` : clock;
}

export function recordStatusView(status, { pending = false } = {}) {
  const savedAt = validTime(status?.savedAt) ? status.savedAt : null;
  if (pending) return { state: 'pending', text: '자동 저장 중…', title: '', retry: false };
  if (status?.failed === true) {
    const times = [['마지막 저장', savedAt], ['복구 기록에 저장됨', status.copyAt]].filter(([, time]) => validTime(time))
      .map(([label, time]) => `${label} ${recordClock(time, { seconds: true })}`);
    return { state: 'failed', text: '자동 저장 실패', retry: true, title: ['책상을 저장하지 못했습니다.', times.join(', ')].join(' ').trim() };
  }
  if (savedAt === null) return { state: 'none', text: '자동 저장 확인 전', title: '', retry: false };
  const label = status.copy ? '복구 기록에 저장됨' : '이 컴퓨터에 자동 저장됨';
  return {
    state: status.copy ? 'copy' : 'saved', text: `${label} ${recordClock(savedAt)}`,
    title: `${label} ${recordClock(savedAt, { seconds: true })}`, retry: false,
  };
}
