import { choiceQuestion, decisionThresholds, readChoice, tableOptions } from './egdesk-decision-questions.mjs'

// MemBrain records WHEN a plan is meant (round l, L112; flag EGDESK_MEMBRAIN_PLAN_TIME, default off; needs the create flag).
//
// Order (vision "시간 범위(설계)"): first the decision model reads what the person says about time: is there a time expression, what is it counted from (the moment the
// message was sent, another event in the message, or unknown), and how it is counted (unit, how many units on, named month, part). Only when the base is the sending
// moment and the counting is fully chosen does code do calendar arithmetic, in Asia/Seoul. Any other base ('after the Lunar New Year holiday') or any unsure answer
// records the person's words only and leaves the dates empty. Code never reads the words of the message to decide any of this.

// Person-facing words (round l, L112; not approved yet). The suffix is appended to the creation confirmation line.
export const PLAN_TIME_TEXT = Object.freeze({
  year: year => `(${year}년)`,
  quarter: (year, quarter) => `(${year}년 ${quarter}분기)`,
  month: (year, month) => `(${year}년 ${month}월)`,
  day: date => `(${date})`,
  range: (start, end) => `(${start} ~ ${end})`,
  undated: '(시점은 말한 그대로만 기록, 날짜는 비워 둠)',
})

export const PLAN_TIME_ZONE = 'Asia/Seoul'
export const TIME_PRESENCE = Object.freeze({
  has: 'The message says WHEN the plan is meant to happen (a year, a month, a week, a day, or an event to wait for).',
  none: 'The message does not say when the plan happens.',
})
export const TIME_BASES = Object.freeze({
  sent_at: 'The time is counted from the moment the message was sent (next year, next month, this December, tomorrow).',
  other_event: 'The time is counted from another event or date named in the message (after the holiday, two weeks after the launch).',
  unknown: 'It is not possible to tell what the time is counted from.',
})
export const TIME_UNITS = Object.freeze({
  year: 'A whole year.', quarter: 'A quarter of a year.', month: 'A month, or a part of a month.', week: 'A week.', day: 'One day.',
})
export const TIME_OFFSETS = Object.freeze({
  this: 'The period that contains the sending moment (this year, this month, this week, today).',
  next: 'The period right after it (next year, next month, next week, tomorrow).',
  after_next: 'Two periods on (the year after next, the month after next, the week after next).',
  named: 'The period is named in the words themselves (December, the 3rd quarter, the 25th), not counted from now.',
})
export const TIME_PARTS = Object.freeze({
  whole: 'The whole period.',
  early: 'The first third of a month (days 1 to 10).',
  mid: 'The middle third of a month (days 11 to 20).',
  late: 'The last part of a month, including "end of the month" (day 21 to the last day).',
  week_1: 'The first week of a named month (days 1 to 7).',
  week_2: 'The second week of a named month (days 8 to 14).',
  week_3: 'The third week of a named month (days 15 to 21).',
  week_4: 'The fourth week of a named month (days 22 to 28).',
  week_last: 'The last week of a named month (its last 7 days).',
  q1: 'The 1st quarter.', q2: 'The 2nd quarter.', q3: 'The 3rd quarter.', q4: 'The 4th quarter.',
})
const MONTH_NONE = 'none'
const MONTHS = Object.freeze([MONTH_NONE, ...Array.from({ length: 12 }, (_, index) => String(index + 1))])
const DAYS = Object.freeze([MONTH_NONE, ...Array.from({ length: 31 }, (_, index) => String(index + 1))])
const asOptions = (values, what) => values.map(value => ({ value, description: value === MONTH_NONE ? `No ${what} is named.` : `${what} ${value}` }))

export const PLAN_TIME_QUESTION_NAMES = Object.freeze(['time_presence', 'time_basis', 'time_unit', 'time_offset', 'time_month', 'time_part', 'time_day'])

export function planTimeQuestions() {
  return [
    choiceQuestion('time_presence', 'Does the message say when the plan is meant to happen?', tableOptions(TIME_PRESENCE)),
    choiceQuestion('time_basis', 'What is that time counted from? (Answer "unknown" if there is no time.)', tableOptions(TIME_BASES)),
    choiceQuestion('time_unit', 'In which unit is the time given? (Choose the most fitting one.)', tableOptions(TIME_UNITS)),
    choiceQuestion('time_offset', 'How is the period picked? (Choose "this" if unsure.)', tableOptions(TIME_OFFSETS)),
    choiceQuestion('time_month', 'Which month of the year does the person name? Choose "none" when no month is named.', asOptions(MONTHS, 'Month')),
    choiceQuestion('time_part', 'Which part of the period is meant?', tableOptions(TIME_PARTS)),
    choiceQuestion('time_day', 'Which day of the month does the person name? Choose "none" when no day is named.', asOptions(DAYS, 'Day')),
  ]
}

// ---- calendar arithmetic (code only; runs after the decision model chose base, unit and counting) ----
const pad = value => String(value).padStart(2, '0')
const iso = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate()
// the calendar date of an instant in Asia/Seoul (UTC+9 all year, no daylight saving)
export function seoulDate(instantMs) {
  const shifted = new Date(instantMs + 9 * 3600 * 1000)
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() }
}
const fromUtcMs = ms => { const d = new Date(ms); return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()) }
const dayMs = ({ year, month, day }) => Date.UTC(year, month - 1, day)
const OFFSET_COUNT = Object.freeze({ this: 0, next: 1, after_next: 2 })
// Round l (L117): the same arithmetic looking back, for a past state ('작년' = last year). A named month / quarter / day means its most recent occurrence not after the sending day.
const PAST_OFFSET_COUNT = Object.freeze({ this: 0, last: -1, before_last: -2 })
const mod = (value, size) => ((value % size) + size) % size

/**
 * planPeriod({ sentAt, unit, offset, month, part, day }) → { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } | null (when the choices do not fit together)
 * sentAt: epoch ms of the message. month/day: number | null. A named month before the sending month means that month of next year.
 */
export function planPeriod({ sentAt, unit, offset, month = null, part = 'whole', day = null, direction = 'future' } = {}) {
  const back = direction === 'past'
  if (direction !== 'future' && !back) return null
  if (!Number.isFinite(sentAt) || !Object.hasOwn(TIME_UNITS, unit)) return null
  if (month !== null && (!Number.isInteger(month) || month < 1 || month > 12)) return null
  if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) return null
  const today = seoulDate(sentAt)
  if (!Number.isFinite(today.year) || !Number.isFinite(today.month) || !Number.isFinite(today.day)) return null
  const counts = back ? PAST_OFFSET_COUNT : OFFSET_COUNT
  const count = Object.hasOwn(counts, offset) ? counts[offset] : null
  const named = offset === 'named'
  if (count === null && !named) return null
  const yearOfMonth = monthNumber => (back ? (monthNumber <= today.month ? today.year : today.year - 1) : (monthNumber >= today.month ? today.year : today.year + 1))
  if (unit === 'year') {
    if (count === null || part !== 'whole' || month !== null || day !== null) return null
    const year = today.year + count
    return { start: iso(year, 1, 1), end: iso(year, 12, 31) }
  }
  if (unit === 'quarter') {
    if (month !== null || day !== null) return null
    let year, quarter
    if (count !== null) {
      if (part !== 'whole') return null
      const index = Math.floor((today.month - 1) / 3) + count
      year = today.year + Math.floor(index / 4); quarter = mod(index, 4) + 1
    } else {
      if (!/^q[1-4]$/.test(part)) return null
      quarter = Number(part.slice(1))
      const current = Math.floor((today.month - 1) / 3) + 1
      year = back ? (quarter <= current ? today.year : today.year - 1) : (quarter >= current ? today.year : today.year + 1)
    }
    const first = (quarter - 1) * 3 + 1
    return { start: iso(year, first, 1), end: iso(year, first + 2, daysIn(year, first + 2)) }
  }
  if (unit === 'month') {
    if (day !== null) return null
    let year, monthNumber
    if (count !== null) {
      if (month !== null) return null
      const index = today.month - 1 + count
      year = today.year + Math.floor(index / 12); monthNumber = mod(index, 12) + 1
    } else {
      if (month === null) return null
      monthNumber = month; year = yearOfMonth(month)
    }
    const last = daysIn(year, monthNumber)
    const monthSpans = { whole: [1, last], early: [1, 10], mid: [11, 20], late: [21, last] }
    const span = typeof part === 'string' && Object.hasOwn(monthSpans, part) ? monthSpans[part] : null
    return span ? { start: iso(year, monthNumber, span[0]), end: iso(year, monthNumber, span[1]) } : null
  }
  if (unit === 'week') {
    if (day !== null) return null
    if (count !== null) {
      if (month !== null || part !== 'whole') return null
      const monday = dayMs(today) - ((new Date(dayMs(today)).getUTCDay() + 6) % 7) * 86400000 + count * 7 * 86400000
      return { start: fromUtcMs(monday), end: fromUtcMs(monday + 6 * 86400000) }
    }
    if (month === null) return null
    const year = yearOfMonth(month), last = daysIn(year, month)
    const weekSpans = { week_1: [1, 7], week_2: [8, 14], week_3: [15, 21], week_4: [22, 28], week_last: [last - 6, last] }
    const span = typeof part === 'string' && Object.hasOwn(weekSpans, part) ? weekSpans[part] : null
    return span ? { start: iso(year, month, span[0]), end: iso(year, month, span[1]) } : null
  }
  // day
  if (part !== 'whole') return null
  if (count !== null) {
    if (month !== null || day !== null) return null
    const date = fromUtcMs(dayMs(today) + count * 86400000)
    return { start: date, end: date }
  }
  if (day === null) return null
  let year = today.year, monthNumber = month
  if (month === null) {
    monthNumber = today.month
    if (back) { if (day > today.day) { monthNumber -= 1; if (monthNumber < 1) { monthNumber = 12; year -= 1 } } }
    else if (day < today.day) { monthNumber += 1; if (monthNumber > 12) { monthNumber = 1; year += 1 } }
  }
  else year = yearOfMonth(month)
  if (day > daysIn(year, monthNumber)) return null
  const date = iso(year, monthNumber, day)
  return { start: date, end: date }
}

/**
 * readPlanTime(answers, { sentAt, thresholds }) → null (no time said, or not sure there is one)
 *   | { basis, unit, start, end }  (start/end null unless the base is the sending moment and every counting answer is accepted)
 * The decision model's answers only; a failed or unsure counting answer leaves the dates empty and never blocks the plan.
 */
export function readPlanTime(answers, { sentAt, thresholds: overrides, direction = 'future' } = {}) {
  const thresholds = decisionThresholds(overrides)
  const read = name => readChoice(answers, name, { minConfidence: thresholds.choice, minMargin: thresholds.margin })
  const presence = read('time_presence')
  if (presence.state !== 'accepted' || presence.value !== 'has') return null
  const basis = read('time_basis')
  const base = basis.state === 'accepted' && Object.hasOwn(TIME_BASES, basis.value) ? basis.value : 'unknown'
  const unitAnswer = read('time_unit')
  const unit = unitAnswer.state === 'accepted' && Object.hasOwn(TIME_UNITS, unitAnswer.value) ? unitAnswer.value : null
  const result = { basis: base, unit: base === 'sent_at' ? unit : null, start: null, end: null }
  if (base !== 'sent_at' || !unit) return result
  const offset = read('time_offset'), month = read('time_month'), part = read('time_part'), day = read('time_day')
  if (![offset, month, part, day].every(answer => answer.state === 'accepted')) return result
  const period = planPeriod({ sentAt, unit, offset: offset.value, month: month.value === MONTH_NONE ? null : Number(month.value), part: part.value, day: day.value === MONTH_NONE ? null : Number(day.value), ...(direction === 'past' ? { direction } : {}) })
  return period ? { ...result, ...period } : result
}

/** The short text added to the confirmation line: '(2027년)', or a note that the date is left empty; '' when the message says no time. */
export function planTimeSuffix(plannedTime) {
  if (!plannedTime) return ''
  const { start, end } = plannedTime
  if (!start || !end) return PLAN_TIME_TEXT.undated
  const [sy, sm, sd] = start.split('-').map(Number), [ey, em, ed] = end.split('-').map(Number)
  if (start === end) return PLAN_TIME_TEXT.day(start)
  if (sy === ey && sm === 1 && sd === 1 && em === 12 && ed === 31) return PLAN_TIME_TEXT.year(sy)
  if (sy === ey && sd === 1 && em - sm === 2 && (sm - 1) % 3 === 0 && ed === daysIn(ey, em)) return PLAN_TIME_TEXT.quarter(sy, (sm - 1) / 3 + 1)
  if (sy === ey && sm === em && sd === 1 && ed === daysIn(ey, em)) return PLAN_TIME_TEXT.month(sy, sm)
  return PLAN_TIME_TEXT.range(start, end)
}

/** The engine's quoted words, verified against the message: the exact text or null. */
export function checkTimeExpression(value, message) {
  if (typeof value !== 'string') return null
  const text = value.normalize('NFC').trim()
  return text && text.length <= 80 && !/[\r\n\0]/.test(text) && String(message ?? '').normalize('NFC').includes(text) ? text : null
}

/** The stored value: { expression, basis, unit, start, end }. A non-sending base with no quoted words has nothing to record. */
export function plannedTimeRecord(readTime, expression) {
  if (!readTime) return null
  if (readTime.basis !== 'sent_at' && !expression) return null
  return { expression: expression ?? null, basis: readTime.basis, unit: readTime.unit ?? null, start: readTime.start ?? null, end: readTime.end ?? null }
}

// ---- Round l (L117): the time of a plan CHANGE, and of a past state (flag EGDESK_MEMBRAIN_PAST) ----
const PAST_TIME_PRESENCE = Object.freeze({
  has: 'The message says WHEN the past state was so (a year, a month, a season, or an event it lasted until).',
  none: 'The message does not say when the past state was so.',
})
const PAST_TIME_BASES = Object.freeze({
  sent_at: 'The time is counted back from the moment the message was sent (last year, two years ago, last month, in March).',
  other_event: 'The time is counted from another event or date named in the message (before the move, until the launch).',
  unknown: 'It is not possible to tell what the time is counted from.',
})
const PAST_TIME_OFFSETS = Object.freeze({
  this: 'The period that contains the sending moment (this year, this month).',
  last: 'The period right before it (last year, last month, last week, yesterday).',
  before_last: 'Two periods back (the year before last, two months ago).',
  named: 'The period is named in the words themselves (March, the 2nd quarter, the 5th), not counted from now.',
})
/** The same seven questions as planTimeQuestions (same names, so the same judgment kind and the same rest list), worded for the past. */
export function pastTimeQuestions() {
  return [
    choiceQuestion('time_presence', 'Does the message say when the past state was so?', tableOptions(PAST_TIME_PRESENCE)),
    choiceQuestion('time_basis', 'What is that time counted from? (Answer "unknown" if there is no time.)', tableOptions(PAST_TIME_BASES)),
    choiceQuestion('time_unit', 'In which unit is the time given? (Choose the most fitting one.)', tableOptions(TIME_UNITS)),
    choiceQuestion('time_offset', 'How is the period picked? (Choose "this" if unsure.)', tableOptions(PAST_TIME_OFFSETS)),
    choiceQuestion('time_month', 'Which month of the year does the person name? Choose "none" when no month is named.', asOptions(MONTHS, 'Month')),
    choiceQuestion('time_part', 'Which part of the period is meant?', tableOptions(TIME_PARTS)),
    choiceQuestion('time_day', 'Which day of the month does the person name? Choose "none" when no day is named.', asOptions(DAYS, 'Day')),
  ]
}
