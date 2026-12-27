import fs from 'node:fs'
import path from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { isAuthOpaqueOrInvalidUrl, isAuthOpaqueUrl, isExplicitlyPublicCanvasUrl } from './egdesk-auth-opaque.mjs'
import { draftIsUnsafe } from './egdesk-browser-procedure-auto-store.mjs'
import { PROCEDURE_COPY, PROCEDURE_LIMITS, confirmKindOf, normalizeProcedure } from './egdesk-browser-procedure.mjs'
import { isSensitiveLabel } from './egdesk-browser-reflex.mjs'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'
import { RECORDING_ID } from './egdesk-screen-recording.mjs'
import { looksSecret } from './egdesk-secret-text.mjs'
import { isSensitiveElementInfo, parseFiniteInt, tokenizeFieldIdentifier } from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs'

// What a person showed in a Browser Card while the screen was recorded, read back from that recording's step log (<id>.timeline.jsonl, egdesk-recording-timeline.mjs) as the draft of a
// procedure. Flag EGDESK_BROWSER_PROCEDURE_AUTO (the routes in egdesk-browser-procedure-http.mjs ask it). Read only, and nothing is saved here: the person looks at the draft first.
//   Whose: only steps the log gives to a person. An Agent's press reaches the page as a real one, so the log can call it a person's: what happened while an Agent was at work on the Card is left out.
//   What: never a value. A field becomes a value to fill in; a sensitive one, and a sign-in control, becomes a step the person does. Sending, paying and deleting wait for the person's yes.
//   Which: only a log that is whole and over. A line that was lost or cut may be the one that said an Agent was at work, or that the page was a sign-in page: then there is no draft at all.
//   Where: only plain web pages. From a sign-in page of an AI service, a file of this computer or any other address on, everything goes until the next page that is one.
export const MAX_TIMELINE_READ_BYTES = 16 * 1024 * 1024
export const MAX_TIMELINE_LINES = 50_000
export const RECORDING_LIST = Object.freeze({ limit: 20, max: 50, looked: 100 }) // looked: the newest files opened to find that many
const REDIRECT_MS = 3000 // a page this soon after another, with nothing done between, is where the first one sent the person
const SAME_PRESS_MS = 1000 // a click with no press of its own this soon after a click or a key is the page's answer to it (Enter in a form, the words beside a box)
const SAME_SEND_MS = 1500 // a form sent this soon after a step was sent by it
const AGENT_MARGIN_MS = 300
const AGENT_OPEN_MS = 30_000 // an Agent's act whose end the log does not have
const DATA_BYTES = 1024 * 1024

// Proposed copy (one place): names for what has none, or none that may be kept.
export const RECORDING_COPY = Object.freeze({ password: '비밀번호', sensitive: '민감 입력', button: '버튼', link: '링크', field: '입력칸', list: '선택 목록', send: '제출' })

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g
const words = (value, max = PROCEDURE_LIMITS.label) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').replace(INVISIBLE, '').trim().slice(0, max) : '')
const hidden = value => looksSecret(value) || looksSecret(value.normalize('NFKC')) || value.includes('[REDACTED')
// Looked at whole, then cut: a key that the limit would cut in two is still seen.
const shownWords = (value, max = PROCEDURE_LIMITS.label) => { const own = words(value, 4096); return hidden(own) ? '' : own.slice(0, max).trim() }
const LOGIN = /로그인|sign[\s-]?in|log[\s-]?in/i // the runner's own words for a control only the person presses

/** The public part of a web address, or null: no name, password, query or fragment, and cut before the first part that was hidden or looks like a key. Asked whatever EGDESK_TERMINAL_OPEN_URL says. */
export function safeProcedureUrl(raw) {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw) || isAuthOpaqueOrInvalidUrl(raw) || !isExplicitlyPublicCanvasUrl(raw)) return null
  let url
  try { url = new URL(raw) } catch { return null }
  const kept = []
  for (const part of url.pathname.split('/')) {
    let plain = part
    try { plain = decodeURIComponent(part) } catch { /* as it is */ }
    if (hidden(plain) || plain.includes('…')) break
    kept.push(part)
  }
  const safe = `${url.origin}${kept.join('/') || '/'}`
  return hidden(safe) || isAuthOpaqueOrInvalidUrl(safe) ? null : safe
}

const NAMES = ['label', 'name', 'id', 'ariaLabel', 'aria-label', 'placeholder', 'autocomplete']
const UNSEEN = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu
const bare = value => (typeof value === 'string' ? value.replace(/\s+/g, ' ').normalize('NFKC').replace(UNSEEN, '').trim().slice(0, 4096) : '')
// The short everyday names of a password or an account number, which the recorder's rule does not know. Asked of what takes text or a choice only: a link '계좌 조회' is no secret.
const PRIVATE_KO = /비번(?!호)|계좌|통장\s*번호|보안\s*카드/ // 장비번호 is the number of a machine
const PRIVATE_ID = /\b(?:[a-z]*pw|pw ?(?:chk|check|confirm|new|old|re|input)|iban|bank ?(?:account|acct)(?: ?(?:no|num|number))?|(?:account|acct) ?(?:no|num|number)|routing ?(?:no|num|number))\b/
const isPrivateName = text => PRIVATE_KO.test(text) || PRIVATE_ID.test(tokenizeFieldIdentifier(text).join(' '))

/**
 * True when any of five signs says an element is sensitive: the recorder's mark, the recorder's rule asked again of the names without the letters nobody sees, a sensitive name, a field under
 * the short name of a password or an account, or words that are a secret (or were hidden as one).
 */
export function isSensitiveTimelineElement(data) {
  if (!record(data)) return true
  const named = NAMES.map(key => [key, bare(data[key])]).filter(([, value]) => value), texts = named.map(([, value]) => value)
  return data.sensitiveField === true || isSensitiveElementInfo({ ...data, ...Object.fromEntries(named) }) || texts.some(isSensitiveLabel) || (!isPressed(data) && texts.some(isPrivateName)) || [...texts, words(data.key)].some(hidden)
}

const NO_TEXT_INPUTS = new Set(['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'range', 'color', 'hidden'])
const TEXT_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton'])
const CONTROL_TAGS = new Set(['button', 'a', 'input', 'summary', 'select', 'textarea'])
const CONTROL_ROLES = new Set(['button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'checkbox', 'radio', 'switch'])
/** Something to press, not to fill in. */
const isPressed = ({ tag, role, inputType }) => {
  const is = words(tag, 32).toLowerCase()
  return is === 'input' ? NO_TEXT_INPUTS.has(words(inputType, 32).toLowerCase()) : ['button', 'a', 'summary'].includes(is) || (!['select', 'textarea'].includes(is) && CONTROL_ROLES.has(words(role, 40).toLowerCase()))
}
/** What the log says of a touched element, in a procedure's words. key: the same element again; named: false when it has no words and is no control (a click on nothing in particular). */
function elementOf(data) {
  const tag = words(data.tag, 32).toLowerCase(), role = words(data.role, 40).toLowerCase(), type = words(data.inputType, 32).toLowerCase()
  const kind = tag === 'select' ? 'select' : (tag === 'input' ? !NO_TEXT_INPUTS.has(type) : tag === 'textarea' || (tag !== 'button' && tag !== 'a' && TEXT_ROLES.has(role))) ? 'text'
    : CONTROL_TAGS.has(tag) || CONTROL_ROLES.has(role) ? 'control' : 'other'
  const sensitive = isSensitiveTimelineElement(data), name = sensitive ? '' : shownWords(data.name), own = shownWords(data.label) || (sensitive ? '' : name || shownWords(data.id))
  const generic = sensitive ? (type === 'password' ? RECORDING_COPY.password : RECORDING_COPY.sensitive)
    : kind === 'select' ? RECORDING_COPY.list : kind === 'text' ? RECORDING_COPY.field : tag === 'a' || role === 'link' ? RECORDING_COPY.link : RECORDING_COPY.button
  return { tag, type, kind, sensitive, named: Boolean(own) || kind !== 'other' || sensitive, hasWords: Boolean(own), key: [data.selectorHint, data.label, data.name, type].map(value => words(value, 4096)).join('|'),
    target: { label: own || generic, ...(/^[a-z]{2,40}$/.test(role) ? { role } : {}), ...(/^[a-z][a-z0-9-]{0,31}$/.test(tag) ? { tag } : {}), ...(name ? { name } : {}) } }
}

// A call that may have been at work on a Card the log does not name: a Browser or a page tool, and any call of which the log has only the kind (a log written before the recorder read the names,
// and a name it did not take).
const ON_ANY_CARD = /browser|(?:^|_)card_|^(?:dynamicToolCall|mcpToolCall|egdesk|tool)$/i
// The tools that are known to touch no page: files, commands, what was attached, results, plans and memory, and an engine's own reading and searching. Every other name of a 'dynamicToolCall'
// counts for every Card, one for the computer or one made later too; so does a tool of a connected server, which the log only ever calls 'mcpToolCall'.
const OFF_EVERY_CARD = new Set([
  'egdesk_read_file', 'egdesk_search_files', 'egdesk_edit_file', 'egdesk_undo_edit', 'egdesk_run_command',
  'egdesk_list_context', 'egdesk_read_source', 'egdesk_capture_output', 'egdesk_publish_output', 'egdesk_publish_briefing', 'egdesk_publish_briefing_multi', 'egdesk_publish_briefing_regions',
  'egdesk_publish_annotation', 'egdesk_propose_plan', 'egdesk_read_turn_ontology',
  'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch',
])
const mayTouchAnyCard = ({ op, tool, activityKind }) => op !== undefined || ON_ANY_CARD.test(String(tool ?? '')) || (activityKind === 'dynamicToolCall' && !OFF_EVERY_CARD.has(tool))
/** When an Agent was at work, by Card ('*': on one the log does not name), and the steps the log gives to Agents. */
function agentWork(entries) {
  const steps = new Set(), spans = [], open = new Map()
  for (const { source, kind, stepId, cardId, wallMs, data } of entries) {
    if ((source === 'agent' || data.actor === 'agent') && stepId) steps.add(stepId)
    if (source !== 'agent') continue
    const card = cardId ?? (mayTouchAnyCard(data) ? '*' : null)
    if (kind === 'agent.tool.call' && data.op !== undefined) spans.push({ card, from: wallMs - Math.max(0, parseFiniteInt(data.ms) ?? 0) - AGENT_MARGIN_MS, to: wallMs + AGENT_MARGIN_MS }) // told when the act was over
    else if (kind === 'agent.tool.call') {
      const span = { card, from: wallMs - AGENT_MARGIN_MS, to: wallMs + AGENT_OPEN_MS }
      spans.push(span)
      if (stepId) open.set(stepId, span)
    } else if (kind === 'agent.tool.result' && open.has(stepId)) {
      const span = open.get(stepId)
      span.to = wallMs + AGENT_MARGIN_MS
      span.card ??= cardId
    }
  }
  return { steps, at: (cardId, wallMs) => spans.some(span => (span.card === cardId || span.card === '*') && wallMs >= span.from && wallMs <= span.to) }
}

const EDITING_KEYS = new Set(['Enter', 'Tab', 'Escape', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'])
const LEAVING_KEYS = new Set(['Enter', 'Tab', 'Escape']) // the only ones that are a step in a field: the others edit its text
const isValue = step => step?.op === 'fill' || step?.op === 'select'

/** One Card's page and steps, line by line. page: 'unknown' (open before the recording: no address seen yet), 'safe', or 'opaque' (nothing is taken). */
function createCard(cardId) {
  const card = { cardId, steps: [], start: null, hosts: new Set(), guesses: { page: null, asked: new Map() }, skippedOpaque: 0 }
  let page = 'unknown', url = null, pageNo = 0, startAt = 0, pending = null, previous = null
  let stepOf = new Map() // the log's step -> ours. The numbers begin again in each new page, so the newest use of one counts.
  const last = () => card.steps.at(-1)
  const add = (step, el, at) => { const made = { ...step, field: el?.key ?? null, at, pageNo }; card.steps.push(made); return made }
  const close = () => { page = 'opaque'; pending = null; previous = null }
  const pressOf = el => {
    const person = el.sensitive || LOGIN.test(el.target.label) || LOGIN.test(el.target.name ?? '') || el.type === 'file', confirm = confirmKindOf(el.target)
    return { op: 'click', target: el.target, expect: { kind: 'changed' }, ...(confirm ? { confirm } : {}), ...(person ? { person: true } : {}) }
  }
  const press = (el, at) => add(pressOf(el), el, at)
  // a pointer that went down and never clicked: a press only on a control
  const settle = () => {
    if (pending?.el.kind === 'control' && pending.el.named) stepOf.set(pending.stepId, press(pending.el, pending.at))
    pending = null
  }
  // The text of a field, or the choice in a list. What the field already has goes on; the click that only put the cursor in it is no step.
  function value(op, el, at, ended) {
    for (let i = card.steps.length - 1; i >= 0; i--) {
      const step = card.steps[i]
      if (step.pageNo !== pageNo) break
      if (isValue(step) && step.field === el.key) {
        if (el.tag === 'textarea' && !ended) card.steps.length = i + 1 // a new line, and more text
        step.at = at
        if (el.sensitive) { step.person = true; step.target = el.target }
        return step
      }
      if (!isValue(step) && !(step.op === 'press' && step.field === el.key && (ended || el.tag === 'textarea'))) break
    }
    if (last()?.op === 'click' && last().field === el.key && last().pageNo === pageNo) card.steps.pop()
    return add({ op, target: el.target, value: true, ...(op === 'fill' ? { expect: { kind: 'target-value' } } : {}), ...(el.sensitive ? { person: true } : {}) }, el, at)
  }
  function click(el, at) {
    const down = pending
    pending = null
    if (!down && previous?.step && ['click', 'key'].includes(previous.type) && at - previous.at <= SAME_PRESS_MS) {
      const cause = previous.step
      if (cause.op === 'press' ? ['Enter', 'Space'].includes(cause.key) && el.kind === 'control' : el.tag === 'input') {
        if (cause.op === 'press') { delete cause.key; delete cause.confirm } // they were the field's; what a first click asked about stays
        Object.assign(cause, pressOf(el), { field: el.key, at })
      }
      return cause
    }
    const shown = !el.hasWords && down?.el.hasWords ? down.el : el
    return shown.named && shown.kind !== 'other' || shown.hasWords ? press(shown, at) : null
  }
  function key(el, name, at) {
    if (!EDITING_KEYS.has(name) || el.sensitive || !el.named || (el.kind === 'text' && !LEAVING_KEYS.has(name))) return null
    if (name === 'Tab' && isValue(last()) && last().field === el.key) return null
    const confirm = name === 'Enter' ? confirmKindOf(el.target) : null
    return add({ op: 'press', target: el.target, key: name, ...(confirm ? { confirm } : {}) }, el, at)
  }
  // A form was sent: always behind the person's yes, on the step that sent it.
  function send(el, at) {
    const by = previous?.step && at - previous.at <= SAME_SEND_MS ? previous.step : last()?.person && isValue(last()) && last().pageNo === pageNo ? last() : null
    const step = by ?? press({ ...el, kind: 'control', target: { ...el.target, label: el.hasWords ? el.target.label : el.sensitive ? RECORDING_COPY.sensitive : RECORDING_COPY.send } }, at)
    if (!(step.person && isValue(step))) step.confirm ??= confirmKindOf(el.sensitive ? null : el.target) ?? 'submit'
    return step
  }

  card.input = ({ stepId, wallMs: at, data }) => {
    if (page === 'opaque') { card.skippedOpaque += 1; return }
    const el = elementOf(data), type = data.eventType
    if (type !== 'click' && type !== 'change' && type !== 'submit') settle()
    if (type === 'pointerdown') { pending = { el, at, stepId }; return }
    let step = null
    if (type === 'click') step = click(el, at)
    else if (type === 'submit') { settle(); step = send(el, at) }
    else if (type === 'keydown') step = key(el, words(data.key), at)
    else if (type === 'typing' || type === 'sensitive-input' || type === 'change') {
      const ended = type === 'change'
      if (el.kind === 'select') { if (ended || el.sensitive) step = value('select', el, at, ended) }
      else if (el.kind === 'text' || (el.kind === 'other' && type === 'sensitive-input')) step = value('fill', el, at, ended)
      else if (ended && previous?.type === 'click') step = previous.step // the box that was just ticked
      if (ended && previous && ['click', 'key'].includes(previous.type) && at - previous.at <= SAME_PRESS_MS) { if (step) stepOf.set(stepId, step); return } // Enter ends the field, then sends the form
    } else return
    previous = { type: type === 'keydown' ? 'key' : type, at, step }
    if (step) stepOf.set(stepId, step)
  }
  card.begins = stepId => { stepOf.delete(stepId) }
  // The Card moved to another page.
  card.page = ({ stepId, wallMs: at, data }, byAgent) => {
    settle()
    const next = safeProcedureUrl(data.url)
    if (!next) { close(); card.skippedOpaque += 1; return }
    const before = page, sentBy = stepOf.get(stepId), same = url === next, quick = at - startAt <= REDIRECT_MS && !previous
    const exact = data.queryRedacted !== true && data.url === next && !same // the same address again says nothing of whether the press worked
    page = 'safe'; url = next; pageNo += 1; startAt = at
    card.hosts.add(new URL(next).host)
    card.guesses.next ??= next
    if (byAgent) { if (!card.steps.length) card.start = next }
    else if (!card.steps.length) { if (!(card.start && before === 'safe' && quick)) card.start = next }
    else if (sentBy && card.steps.includes(sentBy)) { if (exact ? ['click', 'press'].includes(sentBy.op) : sentBy.op === 'click') sentBy.expect = exact ? { kind: 'url', value: next } : { kind: 'changed' } }
    else if (String(data.method ?? 'GET').toUpperCase() === 'GET') {
      const step = last()
      if (step.op !== 'navigate' || previous) { if (!(same && step.op === 'navigate')) add({ op: 'navigate', url: next, expect: { kind: 'url', value: next } }, null, at) }
      else if (!quick) Object.assign(step, { url: next, expect: { kind: 'url', value: next }, at })
    }
    previous = null
  }
  // Anything else the page asked for. A request to or from a sign-in service, or a file of this computer, says what the page is, also when its own address was never seen.
  card.asked = ({ kind, data }, plain) => {
    const places = [data.url, data.origin, data.filename, data.attribution?.topFrame?.filename, ...(Array.isArray(data.stack) ? data.stack.map(frame => frame?.filename) : [])].filter(value => typeof value === 'string')
    if ((page === 'unknown' && places.some(value => value.startsWith('[local-file'))) || places.some(isAuthOpaqueUrl)) {
      if (page === 'unknown') { card.skippedOpaque += card.steps.length; card.steps = []; stepOf = new Map(); card.guesses = { page: null, asked: new Map() } }
      close()
    }
    if (page !== 'unknown' || !kind.startsWith('network.')) return
    if (kind === 'network.response' && !plain && /^text\/html\b/i.test(String(data.contentType ?? ''))) card.guesses.page ??= safeProcedureUrl(data.url)
    if (data.resourceType === 'fetch' || data.resourceType === 'xhr') {
      const origin = safeProcedureUrl(data.origin)
      if (origin) card.guesses.asked.set(origin, (card.guesses.asked.get(origin) ?? 0) + 1)
    }
  }
  card.end = () => { settle(); return card }
  return card
}

const isLine = entry => record(entry) && record(entry.data) && typeof entry.kind === 'string' && typeof entry.source === 'string' && Number.isFinite(entry.wallMs)
/** Every Card of a log, read line by line. A log with a line that is none, or with more than are read, has no Card. */
function readCards(entries) {
  const lines = Array.isArray(entries) && entries.length <= MAX_TIMELINE_LINES && entries.every(isLine) ? entries : []
  const agents = agentWork(lines), persons = new Set(), cards = new Map(), plain = new Set()
  for (const entry of lines) {
    const { source, kind, stepId, cardId, data } = entry
    if ((source !== 'browser' && source !== 'desk') || typeof cardId !== 'string' || !cardId) continue
    if (!cards.has(cardId)) cards.set(cardId, Object.assign(createCard(cardId), { skippedAgent: 0 }))
    const card = cards.get(cardId), byAgent = () => agents.steps.has(stepId) || agents.at(cardId, entry.wallMs)
    if (source === 'desk') {
      if (agents.steps.has(stepId)) card.skippedAgent += 1
      else if (kind === 'step.start' && data.actor === 'human' && stepId) { persons.add(stepId); card.begins(stepId) }
      continue
    }
    if (kind === 'network.request' || kind === 'network.response') {
      if (data.isTopDocument === true || data.resourceType === 'document') { const own = byAgent(); if (own) card.skippedAgent += 1; card.page(entry, own); continue }
      if (kind === 'network.request') plain.add(data.channelId)
      card.asked(entry, plain.has(data.channelId))
    } else if (kind === 'input.element') {
      if (byAgent()) card.skippedAgent += 1
      else if (persons.has(stepId)) card.input(entry)
    } else card.asked(entry, true)
  }
  return { totalEvents: lines.length, cards: [...cards.values()].map(card => card.end()) }
}

const startOf = card => {
  if (card.start) return { url: card.start, inferred: false }
  const asked = [...card.guesses.asked].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  const url = card.guesses.page ?? (card.guesses.next ? safeProcedureUrl(new URL(card.guesses.next).origin) : null) ?? asked
  return url ? { url, inferred: true } : null
}

/** The draft of one Card's steps, or null. The last look (no secret, no hidden part, no sign-in address in any text of it) drops a step that does not pass. */
function draftOf(card, { name, label, now }) {
  const start = startOf(card)
  if (!start) return null
  const taken = new Set(), host = new URL(start.url).host
  const paramName = base => {
    let made = words(base, PROCEDURE_LIMITS.param), n = 2
    while (taken.has(made)) made = `${words(base, PROCEDURE_LIMITS.param - 1 - String(n).length)} ${n++}`
    taken.add(made)
    return made
  }
  const params = [], steps = card.steps.slice(0, PROCEDURE_LIMITS.steps).map(({ field, at, pageNo, value, ...step }) => {
    if (!value) return step
    const param = paramName(step.target.label)
    params.push({ name: param, default: null, sensitive: step.person === true })
    return { ...step, value: { param } }
  })
  const first = steps.find(step => step.target && !step.person)?.target.label ?? ''
  const title = [name, label, `${host} ${first}`, host].map(value => shownWords(value, PROCEDURE_LIMITS.name)).find(value => value && !value.includes('://')) ?? PROCEDURE_COPY.fallbackName
  const parse = kept => {
    const used = new Set(kept.map(step => step.value?.param))
    const parsed = normalizeProcedure({ version: 1, name: title, start: { url: start.url }, params: params.filter(param => used.has(param.name)), steps: kept.map((step, index) => ({ id: `s${index + 1}`, ...step })) }, { now })
    return parsed.ok && !draftIsUnsafe(parsed.procedure) ? parsed.procedure : null
  }
  return parse(steps) ?? (kept => (kept.length ? parse(kept) : null))(steps.filter(step => parse([step])))
}

/**
 * draftFromTimeline(entries, { recordingId, cardId, name, label, now }) -> { draft, reason, stats }
 * entries: the parsed lines of one recording's step log, in order. cardId: without it, the Card with the most steps. draft: checked by normalizeProcedure, without an id;
 * null with reason 'no-safe-steps' or 'no-safe-start-url'. stats: what was taken and what was left out (counts only).
 */
export function draftFromTimeline(entries, { recordingId = null, cardId = null, name = null, label = null, now = Date.now() } = {}) {
  const { totalEvents, cards } = readCards(entries)
  const card = cardId ? cards.find(own => own.cardId === cardId) : [...cards].sort((a, b) => b.steps.length - a.steps.length)[0]
  const draft = card?.steps.length ? draftOf(card, { name, label, now }) : null, steps = draft?.steps ?? []
  return { draft, reason: draft ? null : card?.steps.length && !startOf(card) ? 'no-safe-start-url' : 'no-safe-steps',
    stats: { recordingId, cardId: card?.cardId ?? cardId ?? null, totalEvents, convertedSteps: steps.length, personSteps: steps.filter(step => step.person).length, confirmSteps: steps.filter(step => step.confirm).length,
      skippedSensitiveValues: steps.filter(step => step.person && isValue(step)).length, skippedOpaqueEvents: card?.skippedOpaque ?? 0, skippedAgentEvents: card?.skippedAgent ?? 0, startUrlInferredFromOrigin: Boolean(draft && startOf(card).inferred) } }
}

// ---- The files -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------
/** The folder itself, or null: an absolute path to a real directory with no link on the way. */
function plainFolder(dir) {
  try {
    if (typeof dir !== 'string' || !dir || dir.includes('\0') || !path.isAbsolute(dir)) return null
    const clean = path.resolve(dir), info = fs.lstatSync(clean)
    return info.isDirectory() && !hasSymlinkAncestorSync(clean) ? clean : null
  } catch { return null }
}
const utf8 = new TextDecoder('utf-8', { fatal: true })
/** The text of a file that is a plain one with this one name. { text } | { tooLarge: true } | { broken: true } (not all of it could be read as text) | null */
function plainFile(file, maxBytes) {
  let fd = null
  try {
    const named = fs.lstatSync(file)
    if (!named.isFile()) return null
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.ino !== named.ino || info.dev !== named.dev) return null
    if (info.size > maxBytes) return { tooLarge: true }
    const bytes = Buffer.alloc(info.size)
    let size = 0
    for (let read = 1; read > 0 && size < bytes.length; size += read) read = fs.readSync(fd, bytes, size, bytes.length - size, size)
    if (size !== bytes.length) return { broken: true }
    try { return { text: utf8.decode(bytes) } } catch { return { broken: true } }
  } catch { return null } finally { if (fd !== null) { try { fs.closeSync(fd) } catch { /* read already */ } } }
}
const parsed = text => { try { const value = JSON.parse(text); return record(value) ? value : null } catch { return null } }

/**
 * createRecordingDrafts({ recordingsDir, activeRecordingId, now }) -> { list, draft }
 *   recordingsDir(): the recordings' folder      activeRecordingId(): the id (or ids) being recorded now
 *   list({ limit }) -> [{ recordingId, label, startedAt, endedAt, hosts, cards: [{ cardId, host, stepCount }], humanStepCount, hasSensitiveSteps }] newest first; only those draft() can read
 *   draft({ recordingId, cardId?, name? }) -> { ok: true, draft, stats } | { ok: false, reason: 'invalid' | 'recording-active' | 'not-found' | 'too-large' | 'corrupt' } | { ok: false, reason: 'no-safe-steps' | 'no-safe-start-url', stats }
 */
export function createRecordingDrafts({ recordingsDir, activeRecordingId = () => null, now = Date.now } = {}) {
  const activeIds = () => [activeRecordingId()].flat().filter(Boolean)
  function open(id) {
    if (typeof id !== 'string' || !RECORDING_ID.test(id)) return { reason: 'invalid' }
    if (activeIds().includes(id)) return { reason: 'recording-active' }
    const dir = plainFolder(recordingsDir())
    const log = dir && plainFile(path.join(dir, `${id}.timeline.jsonl`), MAX_TIMELINE_READ_BYTES)
    if (!log) return { reason: 'not-found' }
    if (log.tooLarge) return { reason: 'too-large' }
    if (log.broken) return { reason: 'corrupt' }
    const lines = log.text.split('\n', MAX_TIMELINE_LINES + 2) // the last one ends with a line break: one more part, an empty one
    if (lines.length > MAX_TIMELINE_LINES + 1) return { reason: 'too-large' }
    const entries = lines.filter(line => line !== '').map(parsed), [first] = entries, end = entries.at(-1)
    const isOwn = (entry, kind) => entry?.source === 'desk' && entry.kind === kind && entry.data?.recordingId === id
    if (!isOwn(first, 'recording.start')) return { reason: 'not-found' }
    // Without the recorder's own last line it is not over. One that a stopped bridge left open gets that line when EG-Desk starts again (closeLeftoverTimelines).
    if (!isOwn(end, 'recording.stop')) return { reason: 'recording-active' }
    if (!entries.every(isLine) || (Number.isInteger(end.data.lines) && end.data.lines !== entries.length)) return { reason: 'corrupt' } // the last line says how many there were
    const own = parsed(plainFile(path.join(dir, `${id}.json`), DATA_BYTES)?.text ?? ''), sidecar = own?.schema === 'egdesk-screen-recording/1' && own.id === id ? own : null
    return { entries, label: shownWords(sidecar?.label, PROCEDURE_LIMITS.name), startedAt: parseFiniteInt(first.data.startedAtMs) ?? parseFiniteInt(first.wallMs) ?? 0, endedAt: parseFiniteInt(end.wallMs) }
  }
  return {
    async list({ limit = RECORDING_LIST.limit } = {}) {
      const dir = plainFolder(recordingsDir()), found = []
      if (!dir) return found
      let ids = []
      try { ids = fs.readdirSync(dir).filter(name => name.endsWith('.timeline.jsonl')).map(name => name.slice(0, -'.timeline.jsonl'.length)).filter(id => RECORDING_ID.test(id)).sort().reverse() } catch { return found }
      for (const id of ids.slice(0, RECORDING_LIST.looked)) {
        if (found.length >= Math.min(limit, RECORDING_LIST.max)) break
        await nextTurn() // a long log takes a while: other requests go between
        const log = open(id)
        if (log.reason) continue
        const shown = readCards(log.entries).cards.map(card => ({ card, draft: card.steps.length ? draftOf(card, { name: null, label: null, now: now() }) : null })).filter(({ draft }) => draft)
        if (!shown.length) continue
        found.push({ recordingId: id, label: log.label, startedAt: log.startedAt, endedAt: log.endedAt, hosts: [...new Set(shown.flatMap(({ card, draft }) => [draft.start.host, ...card.hosts]))],
          cards: shown.map(({ card, draft }) => ({ cardId: card.cardId, host: draft.start.host, stepCount: draft.steps.length })), humanStepCount: shown.reduce((sum, { draft }) => sum + draft.steps.length, 0),
          hasSensitiveSteps: shown.some(({ draft }) => draft.steps.some(step => step.person === true)) })
      }
      return found
    },
    draft({ recordingId, cardId = null, name = null } = {}) {
      const log = open(recordingId)
      if (log.reason) return { ok: false, reason: log.reason }
      const { draft, reason, stats } = draftFromTimeline(log.entries, { recordingId, cardId, name, label: log.label, now: now() })
      return draft ? { ok: true, draft, stats } : { ok: false, reason, stats }
    },
  }
}
