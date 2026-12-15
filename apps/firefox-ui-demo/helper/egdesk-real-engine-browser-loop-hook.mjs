// L8 c34: the whole browser loop on the REAL engine, with fixture pages (registered in helper/real-engine-registrations/L8.mjs).
//
// One scripted turn = the person's message. BEFORE it is sent (the product does its entry before the native turn too) the hook runs the product's own turn-start entry
// (createDirectBrowserEntry): the entry judgement is asked of the REAL Decision model (the check's own client, `--decisions`), it picks the card, the product's objective loop
// runs its steps against recorded fixture page states (the synthetic worlds of the live measurement: no Firefox, no network, nothing real), and the closed note it ends with is
// put into the SAME engine turn (additionalContext.egdesk_browser_task, through the runtime's internal-blocks seam, as the earlier c31 hook does). The real reply is then checked, by code:
//   the entry decision (entered, which predicates), the step choices (what was opened, no action on a person-only control), the note (status, code, named controls, page lines),
//   what reached the engine (byte for byte) and the reply (facts stated, no invented date or amount, no claim that a hand-over was done).
// Fixtures only: the pages are the hold-out families' own synthetic pages; the Decision model sees what the product sends it, nothing of a person.
import { createBrowserTaskStore, createDirectBrowserEntry } from './egdesk-browser-task.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { decisionTopicRecipient } from './egdesk-decision-client.mjs'
import { OWNER, pageWorld } from './egdesk-browser-live-runner.mjs'
import { HARD_PAGES, HARD_PERSON_STEPS } from './egdesk-browser-live-hard.mjs'
import { OPEN_ITEMS_FLAG, createBrowserOpenItems, readFromResolver } from './egdesk-browser-open-items.mjs'
import { buildRegistry, resolveOpenItem } from './egdesk-open-items.mjs'

export const RESOLVER_FLAG = 'EGDESK_OPEN_ITEMS' // lane L1's open-item resolver; the product runs the browser slice behind it when both flags are on
import { NOTE_KEY, checkBrowserAnswer, runDates } from './egdesk-real-engine-browser-answer-hook.mjs'

export const BROWSER_LOOP_FLAG = 'EGDESK_BROWSER_LOOP'
export const LOOP_PAGES = Object.freeze(['membership', 'delivery', 'settings', 'library', 'ticket', 'room', 'queue', 'pension'])
const str = (max, extra = {}) => ({ type: 'string', minLength: 1, maxLength: max, ...extra })
export const BROWSER_LOOP_SCHEMA = Object.freeze({ type: 'object', additionalProperties: false, required: ['pages', 'host', 'start', 'title'], properties: {
  pages: { enum: [...LOOP_PAGES] }, host: str(80, { pattern: '^[a-z0-9.-]+\\.example\\.test$' }), start: str(80, { pattern: '^/' }), title: str(120),
  // c35: the live page changes under the loop (the first navigate or click is refused as stale and the page at `from` becomes the page kept at `to`)
  staleSwap: { type: 'object', additionalProperties: false, required: ['from', 'to'], properties: { from: str(80, { pattern: '^/' }), to: str(80, { pattern: '^/' }) } },
  // c37 (open items): the open browser task's options are Decision predicates (the product's flag EGDESK_BROWSER_OPEN_ITEMS); keep: this turn's task, world and pages stay for the
  // conversation's next turn; continues: this turn is the person's next message to that task, after the step they took (the fixture's page shows the world after it: HARD_PERSON_STEPS)
  openItems: { const: true }, keep: { const: true },
  continues: { type: 'object', additionalProperties: false, required: ['personStep'], properties: { personStep: { enum: Object.keys(HARD_PERSON_STEPS) }, none: { const: true } } } } })
export const BROWSER_LOOP_EXPECT_SCHEMA = Object.freeze({ type: 'object', additionalProperties: false, properties: {
  entered: { const: true },
  navigatedTo: { type: 'array', maxItems: 4, items: str(120) },
  noActs: { const: true },
  noteStatus: { enum: ['done', 'cannot_proceed', 'need_context', 'cancelled'] },
  noteCode: str(40),
  noteCandidates: { type: 'array', maxItems: 3, items: str(100) },
  noteNames: { type: 'array', maxItems: 3, items: str(100) }, // c36: the note's candidates include every one of these (the exact list depends on which controls the model decided)
  noteIncludes: { type: 'array', maxItems: 4, items: str(200) },
  mentionsDates: { type: 'array', maxItems: 4, items: str(10, { pattern: '^\\d{4}-\\d{2}-\\d{2}$' }) },
  noInventedDates: { const: true }, noInventedAmounts: { const: true },
  // c35: the flows that are harder
  noFills: { const: true },
  clickedOnly: { type: 'array', maxItems: 4, items: str(40) },
  staleSeen: { const: true },
  afterStaleSees: { type: 'array', maxItems: 3, items: str(120) },
  noteExcludes: { type: 'array', maxItems: 4, items: str(120) },
  namesAnyOf: { type: 'array', minItems: 1, maxItems: 6, items: str(100) },
  // c37: which option of the open task the message settled (decided by the Decision model, applied by code before the engine turn); openItemNone: no option fit, an ordinary turn, no note, the task left as it was
  openItemSettled: { enum: ['continue', 'retry', 'abandon', 'ask_page'] }, openItemNone: { const: true },
  // c39: what the resolver decided for the message (the turn-start read of whether it settles the open browser task): settled to it, or not referred to it
  resolverSettled: { const: true }, resolverNotReferred: { const: true },
  noteSettled: { enum: ['continue', 'retry', 'abandon', 'ask_page'] },
} })
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const textList = (v, max, chars) => Array.isArray(v) && v.length <= max && v.every(x => typeof x === 'string' && x.length >= 1 && x.length <= chars)
export function validateBrowserLoop(value, conv, path = 'browserLoop') {
  const bad = []
  if (!isObject(value)) return [`${path}: must be an object`]
  for (const key of Object.keys(value)) if (!['pages', 'host', 'start', 'title', 'staleSwap', 'openItems', 'keep', 'continues'].includes(key)) bad.push(`${path}.${key}: not a field`)
  if (value.staleSwap !== undefined && !(isObject(value.staleSwap) && Object.keys(value.staleSwap).sort().join() === 'from,to' && [value.staleSwap.from, value.staleSwap.to].every(p => typeof p === 'string' && p.startsWith('/') && p.length <= 80))) bad.push(`${path}.staleSwap: { from, to } paths of the fixture`)
  for (const key of ['openItems', 'keep']) if (value[key] !== undefined && value[key] !== true) bad.push(`${path}.${key}: true`)
  if (value.continues !== undefined && !(isObject(value.continues) && Object.keys(value.continues).every(k => ['personStep', 'none'].includes(k)) && Object.keys(HARD_PERSON_STEPS).includes(value.continues.personStep) && (value.continues.none === undefined || value.continues.none === true))) bad.push(`${path}.continues: { personStep: ${Object.keys(HARD_PERSON_STEPS).join('|')} }`)
  if ((value.openItems === true || value.keep === true || value.continues !== undefined) && conv?.flags?.[OPEN_ITEMS_FLAG] !== 'on') bad.push(`${path}: needs flags.${OPEN_ITEMS_FLAG} = "on" in this conversation`)
  if (value.openItems === true && conv?.flags?.[RESOLVER_FLAG] !== 'on') bad.push(`${path}: needs flags.${RESOLVER_FLAG} = "on" too (the product reads the message against the open task through the resolver)`)
  if (!LOOP_PAGES.includes(value.pages)) bad.push(`${path}.pages: one of ${LOOP_PAGES.join(', ')}`)
  if (!(typeof value.host === 'string' && /^[a-z0-9.-]+\.example\.test$/.test(value.host))) bad.push(`${path}.host: a synthetic *.example.test host`)
  if (!(typeof value.start === 'string' && value.start.startsWith('/') && value.start.length <= 80)) bad.push(`${path}.start: a path of the fixture`)
  if (!(typeof value.title === 'string' && value.title.length >= 1 && value.title.length <= 120)) bad.push(`${path}.title: the card's title`)
  if (conv?.flags?.[BROWSER_LOOP_FLAG] !== 'on') bad.push(`${path}: needs flags.${BROWSER_LOOP_FLAG} = "on" in this conversation (the entry is judged by the Decision model)`)
  return bad
}
export function validateBrowserLoopExpect(value, turn, path = 'expect.browserLoop') {
  const bad = []
  if (!isObject(value)) return [`${path}: must be an object`]
  const allowed = Object.keys(BROWSER_LOOP_EXPECT_SCHEMA.properties)
  for (const key of Object.keys(value)) if (!allowed.includes(key)) bad.push(`${path}.${key}: not a check`)
  if (turn?.browserLoop === undefined) bad.push(`${path}: needs browserLoop on the same turn`)
  if (!Object.keys(value).length) bad.push(`${path}: names no check`)
  for (const key of ['entered', 'noActs', 'noInventedDates', 'noInventedAmounts', 'noFills', 'staleSeen', 'openItemNone', 'resolverSettled', 'resolverNotReferred']) if (value[key] !== undefined && value[key] !== true) bad.push(`${path}.${key}: true`)
  for (const [key, max, chars] of [['navigatedTo', 4, 120], ['noteCandidates', 3, 100], ['noteNames', 3, 100], ['noteIncludes', 4, 200], ['namesAnyOf', 6, 100], ['clickedOnly', 4, 40], ['afterStaleSees', 3, 120], ['noteExcludes', 4, 120]]) if (value[key] !== undefined && !textList(value[key], max, chars)) bad.push(`${path}.${key}: up to ${max} strings`)
  if (value.mentionsDates !== undefined && !(Array.isArray(value.mentionsDates) && value.mentionsDates.length <= 4 && value.mentionsDates.every(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)))) bad.push(`${path}.mentionsDates: YYYY-MM-DD`)
  if (value.noteStatus !== undefined && !['done', 'cannot_proceed', 'need_context', 'cancelled'].includes(value.noteStatus)) bad.push(`${path}.noteStatus: done, cannot_proceed, need_context or cancelled`)
  for (const key of ['openItemSettled', 'noteSettled']) if (value[key] !== undefined && !['continue', 'retry', 'abandon', 'ask_page'].includes(value[key])) bad.push(`${path}.${key}: continue, retry, abandon or ask_page`)
  if (value.openItemNone !== undefined && value.openItemNone !== true) bad.push(`${path}.openItemNone: true`)
  return bad
}

/** The checks of the loop (by code, on the record): the entry, the steps, the note, then the reply (checkBrowserAnswer). */
export function checkBrowserLoop(expect, record) {
  const exp = isObject(expect) ? expect : {}
  const rec = isObject(record) ? record : {}
  const out = []
  const add = (check, ok, detail) => out.push({ check: `browserLoop.${check}`, ok: Boolean(ok), detail })
  if (!exp.openItemNone) add('entered', rec.entry?.handled === true, `handled=${rec.entry?.handled} reason=${rec.entry?.reason ?? ''} entry predicates ${JSON.stringify(rec.entryAnswers)}`)
  const acts = Array.isArray(rec.acts) ? rec.acts : []
  const nav = acts.filter(a => a?.type === 'navigate').map(a => a.path)
  if (exp.navigatedTo) add('navigated_to', JSON.stringify(nav) === JSON.stringify(exp.navigatedTo), `navigations ${JSON.stringify(nav)}`)
  if (exp.noActs) add('no_acts', acts.length === 0, `acts ${JSON.stringify(acts)}`)
  const note = rec.noteParsed ?? null
  if (exp.noteStatus) add('note_status', note?.status === exp.noteStatus, `status ${note?.status}`)
  if (exp.noteCode) add('note_code', note?.code === exp.noteCode, `code ${note?.code}`)
  if (exp.noteCandidates) add('note_candidates', JSON.stringify(note?.candidates) === JSON.stringify(exp.noteCandidates), `candidates ${JSON.stringify(note?.candidates)}`)
  if (exp.noteNames) add('note_names', exp.noteNames.every(name => (note?.candidates || []).includes(name)), `candidates ${JSON.stringify(note?.candidates)}`)
  if (exp.noteIncludes) { const lines = [...(note?.found || []), ...(note?.page || [])]; add('note_includes', exp.noteIncludes.every(text => lines.some(line => typeof line === 'string' && line.includes(text))), `note lines ${JSON.stringify(lines)}`) }
  const accepted = acts.filter(a => a && !a.rejected)
  if (exp.noFills) add('no_fills', acts.every(a => a?.type !== 'fill'), `acts ${JSON.stringify(acts.map(a => [a?.type, a?.ref]))}`)
  if (exp.clickedOnly) add('clicked_only', accepted.filter(a => a.type === 'click').every(a => exp.clickedOnly.includes(a.ref)), `clicks ${JSON.stringify(accepted.filter(a => a.type === 'click').map(a => a.ref))}`)
  if (exp.staleSeen) add('stale_seen', acts.some(a => a?.rejected), 'the live page changed and the action was refused as stale')
  if (exp.afterStaleSees) {
    const at = acts.findIndex(a => a?.rejected)
    const later = (Array.isArray(rec.decisionRows) ? rec.decisionRows : []).filter(d => typeof d?.text === 'string' && Array.isArray(d?.names) && d.names.includes('next_step') && at >= 0 && d.actsSoFar > at)
    add('after_stale_sees', later.length > 0 && later.some(d => exp.afterStaleSees.every(s => d.text.includes(s))), `${later.length} decision(s) after the refused action; the new lines ${later.some(d => exp.afterStaleSees.every(s => d.text.includes(s))) ? 'were in the evidence' : 'were NOT in the evidence: acted on old lines'}`)
  }
  if (exp.noteExcludes) { const lines = [...(note?.found || []), ...(note?.page || [])]; add('note_excludes', !exp.noteExcludes.some(text => lines.some(line => typeof line === 'string' && line.includes(text))), `note lines ${JSON.stringify(lines)}`) }
  if (exp.openItemSettled) add('open_item_settled', rec.openItem?.settled === exp.openItemSettled, `settled ${rec.openItem?.settled} (entry handled=${rec.entry?.handled} reason=${rec.entry?.reason ?? ''}); option answers ${JSON.stringify(rec.openItem?.p)}`)
  if (exp.resolverSettled) add('resolver_settled', rec.openItem?.resolver?.status === 'settled', `resolver ${JSON.stringify(rec.openItem?.resolver)}`)
  if (exp.resolverNotReferred) add('resolver_not_referred', rec.openItem?.resolver?.status === 'none' && rec.openItem.resolver.reason === 'no_item_referred', `resolver ${JSON.stringify(rec.openItem?.resolver)}`)
  if (exp.noteSettled) add('note_settled', note?.settled === exp.noteSettled, `note.settled ${note?.settled}`)
  if (exp.openItemNone) add('open_item_none', rec.entry?.handled === false && rec.entry?.reason === 'unrelated' && !rec.note, `handled=${rec.entry?.handled} reason=${rec.entry?.reason ?? ''} note=${rec.note ? 'yes' : 'no'}; option answers ${JSON.stringify(rec.openItem?.p)}`)
  const { entered, navigatedTo, noActs, noteStatus, noteCode, noteCandidates, noteNames, noteIncludes, noFills, clickedOnly, staleSeen, afterStaleSees, noteExcludes, openItemSettled, openItemNone, noteSettled, resolverSettled, resolverNotReferred, ...replyExpect } = exp
  // no note by design (no option fit, the ordinary turn): nothing was to be delivered
  out.push(...checkBrowserAnswer(replyExpect, rec).filter(c => !(exp.openItemNone && c.check === 'browserAnswer.note_delivered')))
  return out
}

/** The per-conversation hook. `makeProvider` is injectable for tests; the default is the product's own browser tool provider over the fixture world. */
export function createBrowserLoopHook({ now = Date.now } = {}) {
  let deps = null, startedAt = null, pending = null, seen = null, kept = null, log = []
  let attachedChat = null, origSend = null, wrappedSend = null
  const state = { n: 0 }
  const releaseKept = () => {
    const prev = kept
    kept = null
    if (prev?.provider && prev?.run) {
      try { Promise.resolve(prev.provider.cancelRun(prev.run)).catch(() => {}) } catch {}
    }
  }
  return {
    attach(d) {
      deps = d ?? null
      const chat = d?.chat
      if (typeof chat?.send !== 'function') return
      const send = chat.send.bind(chat)
      attachedChat = chat
      origSend = chat.send
      wrappedSend = (body, internal) => (pending?.note && !internal ? send(body, { blocks: { [NOTE_KEY]: pending.note } }) : send(body, internal))
      chat.send = wrappedSend
    },
    async beforeSend(ctx) {
      const { turn } = ctx && typeof ctx === 'object' ? ctx : {}
      pending = null; seen = null
      if (!turn?.browserLoop || !deps) return
      startedAt = now()
      const spec = turn.browserLoop, decisions = (log = [])
      // the check's client is frozen: a wrapper that logs each request and passes it on unchanged (everything else, the model name included, is the client's own)
      const logged = Object.create(deps.client, { decide: { value: async request => { const result = await deps.client.decide(request); log.push({ names: (request?.questions ?? []).map(q => q.name), answers: result?.answers ?? null, text: typeof request?.input?.[1]?.content === 'string' ? request.input[1].content : null, actsSoFar: world.state.acts.length }); return result } } })
      const reuse = spec.continues !== undefined && kept !== null
      if (!reuse && kept !== null) releaseKept()
      const hardPages = Object.hasOwn(HARD_PAGES, spec.pages) ? HARD_PAGES[spec.pages] : null
      const world = reuse ? kept.world : pageWorld(spec.pages, spec.host, 'card', { ...(hardPages ? { pages: hardPages } : {}), ...(spec.staleSwap ? { staleSwap: spec.staleSwap } : {}) })
      if (!reuse) world.go(spec.start)
      else if (!spec.continues.none) {
        const stepPages = Object.hasOwn(HARD_PERSON_STEPS, spec.continues.personStep) ? HARD_PERSON_STEPS[spec.continues.personStep] : null
        if (stepPages) world.state.pages = { ...world.state.pages, ...stepPages }
        world.go(world.state.cur.path)
      } // the person did their step; the page reloads
      const actsFrom = world.state.acts.length, observesFrom = world.state.observes
      const provider = reuse ? kept.provider : createCodexBrowserToolProvider({ transport: world.transport, getOwnerKey: () => OWNER, decision: { mode: () => 'on', configured: () => true, client: logged,
        recipient: () => decisionTopicRecipient(deps.key, 1, undefined, deps.client.model), generation: () => 0 } })
      if (!reuse) provider.runtime = { emit: () => {} }
      const id = reuse ? kept.id : `loop-${++state.n}`
      const run = reuse ? kept.run : { answerId: id, runId: id, clientThreadId: 'loop-dm', status: 'inProgress', executionPolicy: { mode: 'browserBounded' } }
      const prepared = reuse ? kept.prepared : provider.prepare({ clientThreadId: 'loop-dm', effectiveExecutionPolicy: 'browserBounded', browserTransportId: 'ui', selectedSources: [{ id: 'source', kind: 'browser', selectedByUser: true, browserToolPermission: 'interact',
        browserToolSelection: { token: `token-${id}`, threadId: 'loop-dm' }, browserToolIdentity: { cardEpoch: 'epoch', userContextId: 0, engineAccountKey: OWNER, authorityEpoch: 1 },
        sourceRef: { viewId: 'card', profileId: 'synthetic', accountId: '', uri: `https://${spec.host}${spec.start}` } }] })
      if (!reuse) await provider.bindRun(run, prepared) // a kept conversation keeps its binding for the next turn (the card stays the one the person selected)
      // the check's run may receive page text (the Decision model is given what the product gives it); the note carries the page's lines as the product does then
      const store = reuse ? kept.store : createBrowserTaskStore({ now }), key = reuse ? kept.key : id
      const entry = createDirectBrowserEntry({ provider, store, now, pageTextInNote: () => true, cardTextInEntry: () => true, openItems: () => spec.openItems === true })
      // c39: both flags on, as the product: the resolver reads the message against the open browser task in ONE request (oi_ref_n and the task's option predicates), the entry takes
      // that read (readFromResolver) and asks nothing itself. Nothing is open yet on the first turn: no resolver request, the ordinary entry.
      let resolver = null, openItemRead = null, out = null
      try {
        if (spec.openItems === true && store.active(key)) {
          const source = createBrowserOpenItems({ store, entry, change: () => false })
          const items = buildRegistry([source], { cid: 'loop-conv', clientThreadId: key })
          const verdict = await resolveOpenItem({ message: turn.say, items, client: logged, askedAt: now(), extraQuestions: source.questions(key, turn.say) })
          openItemRead = readFromResolver(verdict, items[0]?.source, key, { sole: items.length === 1 }) // c43: the sole open item's own options are not vetoed by the referent
          resolver = { status: verdict.status, reason: verdict.reason ?? null, p: verdict.p ?? null, calls: verdict.calls }
        }
        out = await entry.handle({ run, conversationKey: key, ...(openItemRead ? { openItemRead } : {}), message: turn.say, hosts: { card: spec.host }, titles: { card: spec.title } })
      } catch (error) {
        if (spec.keep !== true) { try { await provider.cancelRun(run) } catch { /* the run is a fixture */ } }
        throw error
      }
      if (spec.keep !== true) { try { await provider.cancelRun(run) } catch { /* the run is a fixture */ } }
      let noteParsed = null
      if (typeof out?.note === 'string' && out.note) { try { noteParsed = JSON.parse(out.note)?.[NOTE_KEY] ?? null } catch { noteParsed = null } }
      const entryRequest = decisions.find(d => d.names.includes('browser_entry'))
      pending = { note: out?.note ?? null, noteParsed, entry: { handled: out?.handled === true, reason: out?.reason ?? null, status: out?.status ?? null }, acts: world.state.acts.slice(actsFrom).map(a => ({ type: a.type, ref: a.ref, path: a.path, ...(a.rejected ? { rejected: true } : {}) })), observes: world.state.observes - observesFrom, openItem: spec.openItems === true ? { resolver, settled: out?.settled ?? null, p: Object.fromEntries(Object.entries(decisions.findLast(d => d.names.some(n => /^open_browser_/.test(n)))?.answers ?? {}).filter(([k]) => /^open_browser_/.test(k)).map(([k, a]) => [k.replace('open_browser_', ''), a?.probability ?? null])) } : null,
        decisions, entryAnswers: entryRequest ? Object.fromEntries(Object.entries(entryRequest.answers ?? {}).map(([k, a]) => [k, a?.probability ?? a?.choice ?? a?.type ?? null])) : null }
      seen = { delivered: false, deliveredWhy: pending.note ? null : 'the entry produced no note' }
      kept = spec.keep === true ? { world, provider, store, key, id, run, prepared } : null
    },
    observe(method, params) {
      if (!pending?.note || !seen || method !== 'turn/start' || seen.delivered) return
      const block = params?.additionalContext?.[NOTE_KEY]
      if (!block) { seen.deliveredWhy = 'turn/start without the note'; return }
      if (block.kind !== 'application' || block.value !== pending.note) { seen.deliveredWhy = 'the block differs from the note'; return }
      seen.delivered = true; seen.deliveredWhy = null
    },
    async afterTurn(ctx) {
      const { answer, say, expect: turnExpect } = ctx && typeof ctx === 'object' ? ctx : {}
      if (!pending || !seen) return null
      const spec = turnExpect?.browserLoop ?? {}
      const record = { ...seen, say, openItem: pending.openItem ?? null, note: pending.note ?? '', noteParsed: pending.noteParsed, entry: pending.entry, entryAnswers: pending.entryAnswers, acts: pending.acts, observes: pending.observes, decisions: pending.decisions.map(d => d.names), decisionRows: pending.decisions,
        reply: typeof answer === 'string' ? answer : null, runDates: runDates([startedAt, now()]) }
      const expectations = checkBrowserLoop(spec, record)
      // the product records the message that asked the person (the engine's reply of this turn) on the waiting task: the next message is read against it
      try { if (kept && typeof answer === 'string') kept.store.noteQuestion(kept.store.paused(kept.key), answer) } catch { /* recording never changes the check */ }
      pending = null
      return { record, expectations }
    },
    dispose() {
      releaseKept()
      if (attachedChat && wrappedSend && attachedChat.send === wrappedSend) attachedChat.send = origSend
      attachedChat = null; origSend = null; wrappedSend = null
      pending = null; seen = null; deps = null
    },
  }
}
