import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { RECORDING_TIMELINE_INGEST_PATH, buildTimelineEntry, describeTouchedElement, formatTimelineJsonlLine, sanitizeUrl } from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs'
import { ANNOTATION_TOOL_NAME } from './egdesk-annotation-tool-provider.mjs'
import { normalizeProcedure } from './egdesk-browser-procedure.mjs'
import { PROCEDURE_TOOL_NAME_LIST } from './egdesk-browser-procedure-tools.mjs'
import { BROWSER_REFLEX_TOOL_NAME } from './egdesk-browser-reflex.mjs'
import { BROWSER_TASK_TOOL_NAME } from './egdesk-browser-task-tool.mjs'
import { BROWSER_TOOL_SPECS } from './egdesk-browser-tool-runtime.mjs'
import { COMMAND_TOOL_NAME } from './egdesk-command-executor.mjs'
import { COMPUTER_OBSERVE_SPECS } from './egdesk-computer-observe.mjs'
import { CONTEXT_TOOL_SPECS } from './egdesk-context-runtime.mjs'
import { FILE_TOOL_NAMES } from './egdesk-file-tools.mjs'
import { TURN_READ_TOOL } from './egdesk-ontology-turn-read.mjs'
import { PAGE_TOOL_NAMES } from './egdesk-page-tools.mjs'
import { PLAN_TOOL_NAME } from './egdesk-plan-tool-provider.mjs'
import { createRecordingTimelineService } from './egdesk-recording-timeline.mjs'
import { MAX_TIMELINE_LINES, MAX_TIMELINE_READ_BYTES, createRecordingDrafts, draftFromTimeline, isSensitiveTimelineElement, safeProcedureUrl } from './egdesk-recording-to-procedure.mjs'

const T0 = 1_790_000_000_000
const ID = 'rec-20261226101500-a1b2c3'
// made up, and put together here: no whole one stands in the file, so a scanner has nothing to find
const KEY = ['sk', 'ant', 'abcdefgh12345678'].join('-'), CLOUD_KEY = ['AI', 'za', 'SyA1234567890abcdefghijklmnopqrs'].join('')
const ORDERS = 'https://erp.example/orders'

/** Lines as the recorder itself writes them: its own element description, its own address rule, its own line builder. */
function recorder({ id = ID, card = 'card-b1', startedAtMs = T0 } = {}) {
  const entries = []
  let at = startedAtMs, channel = 0
  const add = raw => { entries.push(buildTimelineEntry({ startedAtMs, wallMs: at, cardId: card, ...raw })); return tape }
  const step = (stepId, trigger) => add({ source: 'desk', stepId, kind: 'step.start', data: { actor: 'human', trigger } })
  const tape = {
    entries,
    wait(ms) { at += ms; return tape },
    add,
    doc(url, { stepId, method = 'GET', ...more } = {}) {
      const { url: kept, origin, path: where, queryRedacted } = sanitizeUrl(url)
      return add({ source: 'browser', stepId, kind: 'network.request', data: { channelId: String(++channel), method, url: kept, origin, path: where, queryRedacted, resourceType: 'document', isTopDocument: true, ...more } })
    },
    ask(url, resourceType = 'fetch') {
      const { url: kept, origin, path: where, queryRedacted } = sanitizeUrl(url)
      return add({ source: 'browser', kind: 'network.request', data: { channelId: String(++channel), method: 'GET', url: kept, origin, path: where, queryRedacted, resourceType, isTopDocument: false } })
    },
    // one thing the person did: its step line, then its input line. again: the same step goes on (pointerdown, then click)
    touch(stepId, type, element, { again = false } = {}) {
      if (!again) step(stepId, type)
      return add({ source: 'browser', stepId, kind: 'input.element', data: describeTouchedElement(element, type) })
    },
    press(stepId, element) { tape.touch(stepId, 'pointerdown', element).wait(80); return tape.touch(stepId, 'click', element, { again: true }) },
    save(dir, { closed = true, sidecar = {} } = {}) {
      const start = buildTimelineEntry({ startedAtMs, wallMs: startedAtMs, source: 'desk', kind: 'recording.start', data: { recordingId: id, startedAtMs } })
      const stop = buildTimelineEntry({ startedAtMs, wallMs: at + 10, source: 'desk', kind: 'recording.stop', data: { recordingId: id, reason: 'stopped', lines: entries.length + 2 } })
      fs.writeFileSync(path.join(dir, `${id}.timeline.jsonl`), [start, ...entries, ...(closed ? [stop] : [])].map(formatTimelineJsonlLine).join(''), { mode: 0o600 })
      if (sidecar) fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ schema: 'egdesk-screen-recording/1', id, state: closed ? 'finished' : 'recording', ...sidecar }), { mode: 0o600 })
      return tape
    },
  }
  return tape
}
const FIELD = { tag: 'input', inputType: 'text', name: 'q', label: '주문번호' }
const STATE = { tag: 'select', name: 'state', label: '배송 상태' }
const SEARCH = { tag: 'button', label: '조회' }
const opsOf = draft => draft.steps.map(step => [step.op, step.target?.label ?? step.url, ...(step.key ? [step.key] : [])])
const recordingsDir = t => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'egd-rec-')), 'recordings')
  fs.mkdirSync(dir, { mode: 0o700 })
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }))
  return dir
}

// ---- What the person showed becomes a draft ------------------------------------------------------------------------------------------------------------------------------------------------

test('a demonstration becomes a short draft: one step per thing done, the start page, a value to fill in for each field', () => {
  const tape = recorder().doc(ORDERS).wait(900)
    .press('step-b1-1', FIELD).wait(700).touch('step-b1-2', 'typing', FIELD).wait(2400).touch('step-b1-3', 'typing', FIELD).wait(600).touch('step-b1-4', 'change', FIELD).wait(500)
    .press('step-b1-5', STATE).wait(9000).touch('step-b1-6', 'change', STATE).wait(600)
    .press('step-b1-7', SEARCH).wait(400)
  const { draft, reason, stats } = draftFromTimeline(tape.entries, { recordingId: ID, now: T0 })
  assert.equal(reason, null)
  assert.deepEqual(draft, {
    version: 1, name: 'erp.example 주문번호', createdAt: T0, updatedAt: T0, start: { url: ORDERS, host: 'erp.example' },
    params: [{ name: '주문번호', default: null, sensitive: false }, { name: '배송 상태', default: null, sensitive: false }],
    steps: [
      { id: 's1', op: 'fill', target: { label: '주문번호', tag: 'input', name: 'q' }, value: { param: '주문번호' }, expect: { kind: 'target-value' } },
      { id: 's2', op: 'select', target: { label: '배송 상태', tag: 'select', name: 'state' }, value: { param: '배송 상태' } },
      { id: 's3', op: 'click', target: { label: '조회', tag: 'button' }, expect: { kind: 'changed' } },
    ],
  })
  assert.deepEqual(normalizeProcedure(draft, { now: T0 }), { ok: true, procedure: draft })
  assert.deepEqual(stats, { recordingId: ID, cardId: 'card-b1', totalEvents: tape.entries.length, convertedSteps: 3, personSteps: 0, confirmSteps: 0, skippedSensitiveValues: 0, skippedOpaqueEvents: 0, skippedAgentEvents: 0, startUrlInferredFromOrigin: false })
})

test('words typed through an input method leave only the change at the end, between the press and the click that ended it: still the field first, then one press', () => {
  const tape = recorder().doc(ORDERS).press('step-b1-1', FIELD).wait(21_000)
    .touch('step-b1-2', 'pointerdown', SEARCH).wait(5).touch('step-b1-3', 'change', FIELD).wait(90).touch('step-b1-4', 'click', SEARCH)
  assert.deepEqual(opsOf(draftFromTimeline(tape.entries).draft), [['fill', '주문번호'], ['click', '조회']])
})

test('Enter in a field: the change, the click the page makes of it, and the sending of the form are all that one press, kept behind the person\'s yes', () => {
  const withButton = recorder().doc(ORDERS).touch('step-b1-1', 'typing', FIELD).wait(900)
    .touch('step-b1-2', 'keydown', { ...FIELD, key: 'Enter' }).wait(2).touch('step-b1-3', 'change', FIELD).wait(2).touch('step-b1-4', 'click', SEARCH).wait(2).touch('step-b1-5', 'submit', { tag: 'form' }).wait(30)
    .doc('https://erp.example/orders/result', { stepId: 'step-b1-5' })
  const shown = draftFromTimeline(withButton.entries).draft
  assert.deepEqual(opsOf(shown), [['fill', '주문번호'], ['click', '조회']])
  assert.deepEqual({ confirm: shown.steps[1].confirm, expect: shown.steps[1].expect }, { confirm: 'submit', expect: { kind: 'url', value: 'https://erp.example/orders/result' } })
  const without = recorder().doc(ORDERS).touch('step-b1-1', 'typing', FIELD).wait(900).touch('step-b1-2', 'keydown', { ...FIELD, key: 'Enter' }).wait(2).touch('step-b1-3', 'change', FIELD).wait(2).touch('step-b1-4', 'submit', { tag: 'form' })
  const pressed = draftFromTimeline(without.entries).draft
  assert.deepEqual(opsOf(pressed), [['fill', '주문번호'], ['press', '주문번호', 'Enter']])
  assert.ok(pressed.steps[1].confirm)
})

test('keys: only the closed ones become a step; leaving a field with Tab, and editing keys in it, are part of typing', () => {
  const keys = key => ({ ...FIELD, key })
  const tape = recorder().doc(ORDERS).touch('step-b1-1', 'typing', FIELD).wait(300).touch('step-b1-2', 'keydown', keys('Backspace')).touch('step-b1-3', 'keydown', keys('v')).touch('step-b1-4', 'keydown', keys('Tab')).wait(5)
    .touch('step-b1-5', 'change', FIELD).wait(500).touch('step-b1-6', 'keydown', keys('Escape')).wait(300).touch('step-b1-7', 'typing', { tag: 'body', key: 'PageDown' })
  assert.equal(tape.entries.some(entry => entry.data.key === '[key]'), true)
  assert.deepEqual(opsOf(draftFromTimeline(tape.entries).draft), [['fill', '주문번호'], ['press', '주문번호', 'Escape']])
  const lines = { tag: 'textarea', name: 'memo', label: '메모' }
  const memo = recorder().doc(ORDERS).touch('step-b1-1', 'typing', lines).touch('step-b1-2', 'keydown', { ...lines, key: 'Enter' }).wait(200).touch('step-b1-3', 'typing', lines).wait(200).touch('step-b1-4', 'change', lines)
  assert.deepEqual(opsOf(draftFromTimeline(memo.entries).draft), [['fill', '메모']])
})

test('a second search in the same field is another value; a press on a label that ticks its box is one press', () => {
  const twice = recorder().doc(ORDERS).touch('step-b1-1', 'typing', FIELD).wait(300).press('step-b1-2', SEARCH).wait(3000).touch('step-b1-3', 'typing', FIELD).wait(300).press('step-b1-4', SEARCH)
  const draft = draftFromTimeline(twice.entries).draft
  assert.deepEqual(draft.steps.map(step => step.value?.param ?? step.target.label), ['주문번호', '조회', '주문번호 2', '조회'])
  const box = { tag: 'input', inputType: 'checkbox', name: 'urgent', label: '긴급만' }
  const ticked = recorder().doc(ORDERS).press('step-b1-1', { tag: 'label', label: '긴급만 보기' }).wait(1).touch('step-b1-2', 'click', box).touch('step-b1-3', 'change', box)
  assert.deepEqual(opsOf(draftFromTimeline(ticked.entries).draft), [['click', '긴급만']])
  const agreed = recorder().doc(ORDERS).press('step-b1-1', { tag: 'label', label: '주문 결제에 동의' }).wait(1).touch('step-b1-2', 'click', { ...box, label: '동의' })
  assert.deepEqual(draftFromTimeline(agreed.entries).draft.steps.map(step => [step.target.label, step.confirm]), [['동의', 'payment']], 'what the words asked about stays')
  const apart = recorder().doc(ORDERS).press('step-b1-1', SEARCH).wait(400).press('step-b1-2', { tag: 'label' }).wait(1).touch('step-b1-3', 'click', box)
  assert.deepEqual(opsOf(draftFromTimeline(apart.entries).draft), [['click', '조회'], ['click', '긴급만']], 'the box does not swallow the press before it')
})

test('choosing a file of the computer stays with the person', () => {
  const attach = { tag: 'input', inputType: 'file', name: 'attach', label: '첨부' }
  const tape = recorder().doc(ORDERS).press('step-b1-1', attach).wait(9000).touch('step-b1-2', 'change', attach)
  assert.deepEqual(draftFromTimeline(tape.entries).draft.steps.map(step => [step.op, step.target.label, step.person]), [['click', '첨부', true]])
})

test('a control with no words of its own keeps the name the page gave it; a click on nothing in particular is no step', () => {
  const tape = recorder().doc(ORDERS).press('step-b1-1', { tag: 'div' }).press('step-b1-2', { tag: 'body' }).touch('step-b1-3', 'typing', { tag: 'input', inputType: 'text', name: 'orderNo' }).press('step-b1-4', { tag: 'button', id: 'btnFind' }).press('step-b1-5', { tag: 'button' })
  assert.deepEqual(opsOf(draftFromTimeline(tape.entries).draft), [['fill', 'orderNo'], ['click', 'btnFind'], ['click', '버튼']])
})

test('pages: the page a press leads to is what it waits for, an address the person typed is a step, a redirect is neither', () => {
  const link = { tag: 'a', label: '상세' }
  const tape = recorder().doc('https://erp.example/').wait(200).doc(ORDERS).wait(900)
    .press('step-b1-1', link).wait(30).doc('https://erp.example/orders/detail', { stepId: 'step-b1-1' }).wait(6000)
    .doc('https://erp.example/stock').wait(300).doc('https://erp.example/stock/list').wait(900)
    .press('step-b1-1', link).wait(30).doc('https://erp.example/stock/item?id=7', { stepId: 'step-b1-1' })
  const { draft } = draftFromTimeline(tape.entries)
  assert.equal(draft.start.url, 'https://erp.example/')
  assert.deepEqual(draft.steps.map(step => [step.op, step.url ?? step.target.label, step.expect]), [
    ['click', '상세', { kind: 'url', value: 'https://erp.example/orders/detail' }],
    ['navigate', 'https://erp.example/stock', { kind: 'url', value: 'https://erp.example/stock' }],
    ['click', '상세', { kind: 'changed' }], // the address had a query, which is never kept: its page cannot be named exactly. The step's number began again in the new page.
  ])
  const again = recorder().doc(ORDERS).press('step-b1-1', link).wait(30).doc(ORDERS, { stepId: 'step-b1-1' })
  assert.deepEqual(draftFromTimeline(again.entries).draft.steps.map(step => step.expect), [{ kind: 'changed' }], 'the same address says nothing of whether the press worked')
  const both = recorder().doc(ORDERS).touch('step-b1-1', 'change', FIELD).wait(9000).doc('https://erp.example/stock', { method: 'POST' }).touch('step-b1-1', 'change', FIELD)
  assert.deepEqual(draftFromTimeline(both.entries).draft.steps.map(step => step.value.param), ['주문번호', '주문번호 2'], 'a field of the same name in the next page is another field')
  const posted = recorder().doc(ORDERS).press('step-b1-1', link).wait(9000).doc('https://erp.example/saved', { method: 'POST' })
  assert.deepEqual(opsOf(draftFromTimeline(posted.entries).draft), [['click', '상세']])
})

test('a recording that began on an open page: the start is guessed from where the page asked, and says so; with nothing to go by there is no draft', () => {
  const tape = recorder().ask('https://cdn.example/a.js', 'script').ask('https://erp.example/api/list').ask('https://erp.example/api/me').ask('https://stats.example/hit').press('step-b1-1', SEARCH)
  const guessed = draftFromTimeline(tape.entries)
  assert.equal(guessed.draft.start.url, 'https://erp.example/')
  assert.equal(guessed.stats.startUrlInferredFromOrigin, true)
  const blind = draftFromTimeline(recorder().press('step-b1-1', SEARCH).entries)
  assert.deepEqual([blind.draft, blind.reason], [null, 'no-safe-start-url'])
  const localPage = recorder().add({ source: 'browser', kind: 'js.error', data: { level: 'error', filename: 'file:///home/someone/page.html' } }).ask('https://cdn.example/x', 'fetch').press('step-b1-1', SEARCH)
  assert.deepEqual([draftFromTimeline(localPage.entries).draft, draftFromTimeline(localPage.entries).reason], [null, 'no-safe-steps'])
})

test('two Cards: the one named, or the one with more steps', () => {
  const one = recorder().doc(ORDERS).press('step-b1-1', SEARCH), two = recorder({ card: 'card-b2' }).doc('https://shop.example/').press('step-b2-1', SEARCH).press('step-b2-2', { tag: 'a', label: '장바구니' })
  const entries = [...one.entries, ...two.entries]
  assert.equal(draftFromTimeline(entries).stats.cardId, 'card-b2')
  assert.equal(draftFromTimeline(entries, { cardId: 'card-b1' }).draft.start.url, ORDERS)
  assert.deepEqual([draftFromTimeline(entries, { cardId: 'card-b9' }).draft, draftFromTimeline(entries, { cardId: 'card-b9' }).reason], [null, 'no-safe-steps'])
})

// ---- Only the person's own acts ------------------------------------------------------------------------------------------------------------------------------------------------------------

test('what an Agent did is no step, also when the page saw its press as a person\'s', () => {
  const agent = (tape, stepId, tool) => tape.add({ source: 'desk', stepId, kind: 'step.start', data: { actor: 'agent', trigger: 'agent-tool', tool } })
  const tape = recorder().doc(ORDERS).wait(500)
  agent(tape, 'step-a-1', 'egdesk_browser_click').add({ source: 'agent', stepId: 'step-a-1', kind: 'agent.tool.call', data: { tool: 'egdesk_browser_click' } }).wait(400)
    .press('step-b1-1', { tag: 'button', label: 'AI가 누른 단추' }).wait(20).doc('https://erp.example/by-agent', { stepId: 'step-a-1' }).wait(400)
    .add({ source: 'agent', stepId: 'step-a-1', kind: 'agent.tool.result', data: { tool: 'egdesk_browser_click', ok: true } }).wait(2000)
    .press('step-b1-2', SEARCH).wait(3000)
    .press('step-b1-3', { tag: 'button', label: 'AI가 누른 단추 2' }).wait(50)
  agent(tape, 'step-a-2', 'browser.press').add({ source: 'agent', stepId: 'step-a-2', kind: 'agent.tool.call', data: { op: 'press', ms: 300 } })
  tape.add({ source: 'browser', stepId: 'step-a-2', kind: 'input.element', data: describeTouchedElement({ tag: 'button', label: 'AI가 누른 단추 3' }, 'click') })
  const { draft, stats } = draftFromTimeline(tape.entries)
  assert.deepEqual(opsOf(draft), [['click', '조회']])
  assert.equal(draft.start.url, 'https://erp.example/by-agent')
  assert.ok(stats.skippedAgentEvents >= 6)
})

test('an Agent\'s call that names no Card counts for every Card: a page tool by its name, and a call of which the log says only the kind', () => {
  const during = tool => {
    const tape = recorder().doc(ORDERS).wait(500)
    tape.add({ source: 'agent', cardId: null, stepId: 'step-a-1', kind: 'agent.tool.call', data: { tool } }).wait(200).press('step-b1-1', { tag: 'button', label: '그 사이에 눌린 단추' }).wait(200)
      .add({ source: 'agent', cardId: null, stepId: 'step-a-1', kind: 'agent.tool.result', data: { tool, ok: true } }).wait(2000).press('step-b1-2', SEARCH)
    return opsOf(draftFromTimeline(tape.entries).draft).map(([, label]) => label)
  }
  for (const tool of ['egdesk_card_press', 'egdesk_card_type', 'egdesk_card_navigate', 'mcp__desk__card_press', 'egdesk_browser_click', 'browser.press', 'dynamicToolCall', 'mcpToolCall', 'tool']) assert.deepEqual(during(tool), ['조회'], tool)
  for (const tool of ['commandExecution', 'fileChange', 'summary']) assert.deepEqual(during(tool), ['그 사이에 눌린 단추', '조회'], tool)
})

test('a log the recorder itself wrote, with the call as the chat runtime tells it: the Agent\'s press is left out, the person\'s own stays', async t => {
  const dir = recordingsDir(t)
  let at = T0
  const timeline = createRecordingTimelineService({ enabled: () => true, now: () => at, reorderWindowMs: 0 })
  const start = await timeline.onRecordingEvent({ type: 'recording', state: 'started', id: ID, dir, startedAtMs: T0 })
  assert.equal(start.ok, true)
  const events = recorder()
  const send = async (from = events.entries.length) => {
    const body = JSON.stringify({ id: ID, events: events.entries.slice(from).map(({ tMs, ...event }) => event) })
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method: 'POST', url: RECORDING_TIMELINE_INGEST_PATH, headers: { host: '127.0.0.1:39218', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' } })
    const res = { setHeader() {}, writeHead(status) { this.status = status }, end() { this.writableEnded = true } }
    await timeline.handleHttp(req, res, new URL(RECORDING_TIMELINE_INGEST_PATH, 'http://127.0.0.1:39218'))
    assert.equal(res.status, 200)
  }
  const call = (event, status) => timeline.onChatEvent({ type: 'chat.event', event, runId: 'run-1', itemId: 'item-1', ts: at, details: { id: 'item-1', kind: 'dynamicToolCall', status, title: 'egdesk_card_press', detail: { tool: 'egdesk_card_press', executedBy: 'egdesk' }, sourceRefs: [] } })
  const later = ms => { at += ms; events.wait(ms) }
  events.doc(ORDERS); await send(0); later(1000)
  call('activity.started', 'inProgress'); later(200)
  let from = events.entries.length
  events.press('step-b1-1', { tag: 'button', label: 'AI가 누른 단추' }); at += 80; await send(from); later(200)
  call('activity.completed', 'completed'); later(3000)
  from = events.entries.length
  events.press('step-b1-2', SEARCH); at += 80; await send(from); later(100)
  assert.equal((await timeline.onRecordingEvent({ type: 'recording', state: 'finished', id: ID })).ok, true)
  const made = createRecordingDrafts({ recordingsDir: () => dir }).draft({ recordingId: ID })
  assert.equal(made.ok, true, made.reason)
  assert.deepEqual(opsOf(made.draft), [['click', '조회']])
})

test('while an Agent reads a file or writes a result, what the person does on a page is still the person\'s; a tool for pages, for the computer or with a name nobody knows still counts for every Card', async t => {
  const dir = recordingsDir(t)
  let at = T0 + 1000, n = 0
  /** The log the recorder writes of one call, beside what the person pressed during and after it. */
  const during = async (kind, detail) => {
    const id = `rec-20261226101500-${String(n += 1).padStart(6, '0')}`
    const timeline = createRecordingTimelineService({ enabled: () => true, now: () => at, reorderWindowMs: 0 })
    await timeline.onRecordingEvent({ type: 'recording', state: 'started', id, dir, startedAtMs: T0 })
    const call = (event, status, ts) => { at = ts; timeline.onChatEvent({ type: 'chat.event', event, runId: 'run-1', itemId: 'item-1', ts, details: { id: 'item-1', kind, status, title: 'x', detail, sourceRefs: [] } }) }
    call('activity.started', 'inProgress', T0 + 1000)
    call('activity.completed', 'completed', T0 + 1600)
    await timeline.onRecordingEvent({ type: 'recording', state: 'finished', id })
    const agent = fs.readFileSync(path.join(dir, `${id}.timeline.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(entry => entry.source === 'agent')
    assert.equal(agent.length, 2)
    const tape = recorder().doc(ORDERS).wait(1200).press('step-b1-1', { tag: 'button', label: '그 사이에 누른 단추' }).wait(3000).press('step-b1-2', SEARCH)
    return opsOf(draftFromTimeline([...tape.entries, ...agent]).draft).map(([, label]) => label)
  }
  const own = Object.values
  for (const tool of [...own(FILE_TOOL_NAMES), COMMAND_TOOL_NAME, ...CONTEXT_TOOL_SPECS.map(spec => spec.name), ANNOTATION_TOOL_NAME, PLAN_TOOL_NAME, TURN_READ_TOOL, 'Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch']) {
    assert.deepEqual(await during('dynamicToolCall', { tool, executedBy: 'egdesk' }), ['그 사이에 누른 단추', '조회'], tool)
  }
  for (const tool of [...BROWSER_TOOL_SPECS.map(spec => spec.name), ...own(PAGE_TOOL_NAMES), ...PROCEDURE_TOOL_NAME_LIST, BROWSER_REFLEX_TOOL_NAME, BROWSER_TASK_TOOL_NAME, ...COMPUTER_OBSERVE_SPECS.map(spec => spec.name),
    'egdesk', 'egdesk_computer_click', 'unknownTool', 'click', 'Skill', 'read', 'egdesk_read_file_and_click', 'Read the page and press the button', '', undefined]) {
    assert.deepEqual(await during('dynamicToolCall', { tool, executedBy: 'egdesk' }), ['조회'], String(tool))
  }
  assert.deepEqual(await during('dynamicToolCall', undefined), ['조회'])
  for (const tool of ['click', 'Read', 'egdesk_read_file']) assert.deepEqual(await during('mcpToolCall', { server: 'some-server', tool }), ['조회'], `a connected server's ${tool}`)
})

test('a page tool at work at the same time as a file tool still counts', () => {
  const tape = recorder().doc(ORDERS).wait(500)
  const line = (stepId, kind, tool) => tape.add({ source: 'agent', cardId: null, stepId, kind, data: { tool, ...(kind === 'agent.tool.call' ? { activityKind: 'dynamicToolCall' } : {}) } })
  line('step-a-1', 'agent.tool.call', 'egdesk_read_file').wait(100)
  line('step-a-2', 'agent.tool.call', 'egdesk_card_press').wait(100).press('step-b1-1', { tag: 'button', label: '그 사이에 눌린 단추' }).wait(100)
  line('step-a-2', 'agent.tool.result', 'egdesk_card_press').wait(1000).press('step-b1-2', SEARCH).wait(100)
  line('step-a-1', 'agent.tool.result', 'egdesk_read_file')
  assert.deepEqual(opsOf(draftFromTimeline(tape.entries).draft), [['click', '조회']])
})

test('nothing outside the page counts: console, errors, terminal, files, the Card\'s own frame, and a line with no step of a person', () => {
  const tape = recorder().doc(ORDERS).press('step-b1-1', SEARCH)
    .add({ source: 'browser', kind: 'console', data: { level: 'log' } }).add({ source: 'terminal', kind: 'terminal.output', data: { bytes: 3, lines: 1 } }).add({ source: 'file', kind: 'file.open', data: { name: 'x' } })
    .add({ source: 'desk', stepId: 'step-d-1', kind: 'step.start', data: { actor: 'human', trigger: 'pointer', cardKind: 'browser', element: describeTouchedElement({ tag: 'button', label: '카드 닫기' }, 'pointerdown') } })
    .wait(5000).add({ source: 'browser', stepId: 'step-x-1', kind: 'input.element', data: describeTouchedElement({ tag: 'button', label: '주인 없는 클릭' }, 'click') })
  assert.deepEqual(opsOf(draftFromTimeline(tape.entries).draft), [['click', '조회']])
  for (const broken of [[], null, [null, 1, 'x', {}, { source: 'browser', kind: 'input.element' }]]) assert.deepEqual([draftFromTimeline(broken).draft, draftFromTimeline(broken).reason], [null, 'no-safe-steps'])
})

// ---- What is never kept ----------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('passwords, codes, card and resident numbers and keys: the person\'s own step, and not one byte of them', () => {
  const secrets = ['900101-1234567', '4111 1111 1111 1111', KEY, CLOUD_KEY]
  const raw = (stepId, data) => tape => tape.add({ source: 'desk', stepId, kind: 'step.start', data: { actor: 'human' } }).entries.push({ tMs: 0, wallMs: T0 + 5000, source: 'browser', cardId: 'card-b1', stepId, kind: 'input.element', data })
  const tape = recorder().doc(ORDERS).press('step-b1-1', { tag: 'input', inputType: 'password', name: 'pw' }).wait(100).touch('step-b1-2', 'sensitive-input', { tag: 'input', inputType: 'password', name: 'pw' }).touch('step-b1-3', 'change', { tag: 'input', inputType: 'password', name: 'pw' })
    .touch('step-b1-4', 'sensitive-input', { tag: 'input', inputType: 'text', name: 'otp', label: '인증번호' })
  // lines a broken or older recorder could have written: the words themselves are the secret, or the text typed is there
  secrets.forEach((secret, i) => raw(`step-b1-${10 + i}`, { eventType: 'change', tag: 'input', inputType: 'text', name: `f${i}`, label: secret, value: secret, text: secret, sensitiveField: false, selectorHint: `input#${secret}` })(tape))
  raw('step-b1-20', { eventType: 'click', tag: 'button', id: secrets[2], name: secrets[3], label: '확인', typedText: secrets[0], sensitiveField: false, selectorHint: 'button' })(tape)
  raw('step-b1-21', { eventType: 'keydown', tag: 'input', key: '[REDACTED]', name: 'q', sensitiveField: false, selectorHint: 'input' })(tape)
  raw('step-b1-22', { eventType: 'change', tag: 'input', label: '김[REDACTED]', name: 'who', sensitiveField: false, selectorHint: 'input' })(tape)
  tape.wait(6000).press('step-b1-30', { tag: 'button', label: '로그인' }).press('step-b1-31', SEARCH)
  const { draft, stats } = draftFromTimeline(tape.entries, { name: `주문 ${secrets[2]}`, label: secrets[0] })
  const text = JSON.stringify({ draft, stats })
  for (const secret of [...secrets, '[REDACTED', '김[']) assert.equal(text.includes(secret), false, secret)
  assert.deepEqual(draft.steps.map(step => [step.op, step.target.label, step.person === true]), [['fill', '비밀번호', true], ['fill', '민감 입력', true], ...secrets.map(() => ['fill', '민감 입력', true]), ['click', '확인', true], ['fill', '민감 입력', true], ['click', '로그인', true], ['click', '조회', false]])
  assert.ok(draft.params.every(param => param.sensitive === true && param.default === null))
  assert.equal(new Set(draft.params.map(param => param.name)).size, draft.params.length)
  assert.equal(stats.personSteps, 9)
  assert.equal(stats.skippedSensitiveValues, 7)
})

test('a secret that a length limit would cut in two is still seen whole; a name that is an address is not taken', () => {
  const key = KEY, long = `${'가'.repeat(112)} ${key}`
  const line = data => ({ tMs: 0, wallMs: T0 + 100, source: 'browser', cardId: 'card-b1', stepId: 'step-b1-1', kind: 'input.element', data: { sensitiveField: false, selectorHint: 'x', ...data } })
  const tape = recorder().doc(ORDERS).press('step-b1-1', SEARCH).wait(200)
  tape.entries.push(line({ eventType: 'change', tag: 'input', label: long }))
  const { draft } = draftFromTimeline(tape.entries, { name: `${'가'.repeat(72)} ${key}`, label: 'https://claude.ai/chat' })
  assert.equal(JSON.stringify(draft).includes('sk-'), false)
  assert.deepEqual([draft.name, draft.steps[1].target.label], ['erp.example 조회', '민감 입력'])
})

test('each of the four signs alone marks an element as sensitive', () => {
  for (const data of [{ sensitiveField: true }, { inputType: 'password' }, { name: 'otp' }, { label: '계좌 번호' }, { label: '주민 등록' }, { id: 'api_key' }, { label: '900101-1234567' }, { id: KEY }, { key: '[REDACTED]' }, { label: '홍[REDACTED]' }]) assert.equal(isSensitiveTimelineElement({ sensitiveField: false, tag: 'input', ...data }), true, JSON.stringify(data))
  assert.equal(isSensitiveTimelineElement({ sensitiveField: false, tag: 'input', inputType: 'text', name: 'q', id: 'q', label: '주문번호', key: 'Enter' }), false)
  assert.equal(isSensitiveTimelineElement(null), true)
})

test('fields for a password or an account under their everyday short names, also with letters nobody sees in them, are the person\'s own', () => {
  const field = data => ({ sensitiveField: false, tag: 'input', inputType: 'text', ...data })
  const zw = '\u200b', filler = '\u3164'
  for (const data of [{ name: 'pw' }, { id: 'user_pw' }, { name: 'userPw' }, { name: 'mb_pw2' }, { id: 'loginpw' }, { name: 'pwCheck' }, { label: '비번' }, { label: 'PW 확인' }, { label: '새 비번 확인' }, { label: `비${zw}번` }, { label: `비${filler}번` }, { label: 'ＰＷ' }, { label: '비번'.normalize('NFD') },
    { label: '출금계좌' }, { label: '환불 계좌' }, { label: `계${zw}좌` }, { label: '통장 번호' }, { label: '보안카드' }, { name: 'bank_account' }, { name: 'bankAccountNo' }, { name: 'account_number' }, { id: 'acct-no' }, { name: 'accountnumber' }, { name: 'iban' }, { id: 'routing_number' },
    { ariaLabel: `비${zw}밀번호` }, { 'aria-label': `카${zw}드 번호` }, { placeholder: `O${zw}TP 입력` }, { autocomplete: `current-${zw}password` }, { name: `pass${zw}word` }, { name: `ju${zw}min` }]) assert.equal(isSensitiveTimelineElement(field(data)), true, JSON.stringify(data))
  assert.equal(isSensitiveTimelineElement({ tag: 'select', name: 'account', label: '출금 계좌' }), true)
  // a machine number, an account manager, and a press that only names the thing are none
  for (const data of [{ label: '장비번호' }, { label: '설비번호 조회' }, { name: 'account' }, { label: '거래처' }, { name: 'orderNo' }, { label: '번호' }, { name: 'spwn' }, { label: '비고' }]) assert.equal(isSensitiveTimelineElement(field(data)), false, JSON.stringify(data))
  for (const data of [{ tag: 'a', label: '계좌 조회' }, { tag: 'button', label: '계좌 관리' }, { tag: 'input', inputType: 'radio', label: '계좌이체' }, { tag: 'div', role: 'tab', label: '계좌' }]) assert.equal(isSensitiveTimelineElement({ sensitiveField: false, ...data }), false, JSON.stringify(data))
  const tape = recorder().doc(ORDERS).touch('step-b1-1', 'change', { tag: 'input', inputType: 'text', name: 'user_pw' }).wait(2000).touch('step-b1-2', 'change', { tag: 'input', inputType: 'text', name: 'bank', label: '출금계좌' }).wait(2000).press('step-b1-3', SEARCH)
  const { draft, stats } = draftFromTimeline(tape.entries)
  assert.deepEqual(draft.steps.map(step => [step.op, step.target.label, step.person === true]), [['fill', '민감 입력', true], ['fill', '출금계좌', true], ['click', '조회', false]])
  assert.deepEqual(draft.params, [{ name: '민감 입력', default: null, sensitive: true }, { name: '출금계좌', default: null, sensitive: true }])
  assert.equal(JSON.stringify(draft).includes('user_pw'), false)
  assert.equal(stats.skippedSensitiveValues, 2)
})

test('sign-in pages, files of the computer and other addresses that are no web page: everything done there goes, until the next page that is one', () => {
  assert.equal(process.env.EGDESK_TERMINAL_OPEN_URL, undefined)
  for (const url of ['https://claude.ai/login', 'https://auth.openai.com/u/login', 'https://chatgpt.com/', 'view-source:https://anthropic.com/x', 'file:///home/someone/a.html', 'data:text/html,hello']) {
    const all = draftFromTimeline(recorder().doc(url).press('step-b1-1', { tag: 'button', label: '계속하기' }).touch('step-b1-2', 'typing', { tag: 'input', label: '이메일' }).entries)
    assert.deepEqual([all.draft, all.reason, all.stats.convertedSteps, all.stats.skippedOpaqueEvents], [null, 'no-safe-steps', 0, 4], url)
    const between = recorder().doc(ORDERS).press('step-b1-1', { tag: 'a', label: '외부 로그인으로' }).wait(20).doc(url, { stepId: 'step-b1-1' }).wait(500).press('step-b1-1', { tag: 'button', label: '계속하기' }).wait(20)
      .doc('https://erp.example/home', { stepId: 'step-b1-1' }).wait(500).press('step-b1-1', SEARCH)
    const { draft } = draftFromTimeline(between.entries)
    assert.equal(JSON.stringify(draft).includes('계속하기'), false, url)
    assert.deepEqual(draft.steps.map(step => step.url ?? step.target.label), ['외부 로그인으로', 'https://erp.example/home', '조회'], url)
  }
  // the page was already open, or came back without being asked for again: what it asks of the sign-in service gives it away
  const open = recorder().ask('https://erp.example/api').press('step-b1-1', { tag: 'button', label: '새 대화' }).ask('https://claude.ai/api/me').press('step-b1-2', { tag: 'button', label: '계속하기' })
  assert.deepEqual([draftFromTimeline(open.entries).draft, draftFromTimeline(open.entries).reason], [null, 'no-safe-steps'])
})

test('a page that was already open: who asked gives a sign-in service away too, also when what it asked for is elsewhere', () => {
  const button = { tag: 'button', label: '계속하기' }
  for (const data of [{ origin: 'https://claude.ai' }, { origin: 'https://auth.openai.com' }, { attribution: { topFrame: { filename: 'https://claude.ai/app.js' } } }, { stack: [{ filename: 'https://chatgpt.com/a.js' }] }]) {
    const tape = recorder().press('step-b1-1', button)
    tape.entries.push({ tMs: 0, wallMs: T0 + 200, source: 'browser', cardId: 'card-b1', kind: 'network.request', data: { channelId: '9', url: 'https://cdn.example/app.js', resourceType: 'fetch', isTopDocument: false, ...data } })
    tape.wait(400).ask('https://cdn.example/b.js').press('step-b1-2', button)
    const { draft, reason, stats } = draftFromTimeline(tape.entries)
    assert.deepEqual([draft, reason, stats.skippedOpaqueEvents > 0], [null, 'no-safe-steps', true], JSON.stringify(data))
  }
})

test('addresses: only the public part, cut before anything that was hidden or looks like a key', () => {
  assert.equal(safeProcedureUrl('https://erp.example/orders/[REDACTED]/edit'), 'https://erp.example/orders')
  assert.equal(safeProcedureUrl('https://erp.example/orders/%5BREDACTED%5D/edit'), 'https://erp.example/orders')
  assert.equal(safeProcedureUrl('https://erp.example/[REDACTED]'), 'https://erp.example/')
  assert.equal(safeProcedureUrl('https://user:pass\x40erp.example/a/b?token=1#x'), 'https://erp.example/a/b')
  assert.equal(safeProcedureUrl(`https://erp.example/keys/${KEY}/x`), 'https://erp.example/keys')
  assert.equal(safeProcedureUrl('https://erp.example/a/very-long…'), 'https://erp.example/a')
  for (const no of ['', null, 7, 'about:blank', 'file:///etc/hosts', '[local-file:.html]', 'data:text/html,x', 'javascript:alert(1)', 'blob:https://erp.example/1', 'view-source:https://erp.example/', 'https://claude.ai/login', 'https://chatgpt.com/', 'ftp://erp.example/', 'nonsense']) assert.equal(safeProcedureUrl(no), null, String(no))
  const tape = recorder().doc('https://erp.example/orders/123456789/edit').press('step-b1-1', SEARCH).wait(9000).doc('https://erp.example/users/123456789').press('step-b1-1', SEARCH)
  assert.ok(JSON.stringify(tape.entries).includes('[REDACTED]'))
  const { draft } = draftFromTimeline(tape.entries)
  assert.deepEqual([draft.start.url, draft.steps[1].url], [ORDERS, 'https://erp.example/users'])
  assert.equal(JSON.stringify(draft).includes('REDACTED'), false)
})

test('sending, paying and deleting wait for the person\'s yes', () => {
  const tape = recorder().doc(ORDERS)
    .press('step-b1-1', { tag: 'button', label: '결제하기' }).wait(2000).press('step-b1-2', { tag: 'button', label: '선택 삭제' }).wait(2000)
    .press('step-b1-3', { tag: 'button', label: '저장' }).wait(3).touch('step-b1-4', 'submit', { tag: 'form' }).wait(9000)
    .touch('step-b1-5', 'change', STATE).wait(3).touch('step-b1-6', 'submit', { tag: 'form' }).wait(9000)
    .touch('step-b1-7', 'submit', { tag: 'form', name: 'paymentForm' })
  const { draft, stats } = draftFromTimeline(tape.entries)
  assert.deepEqual(draft.steps.map(step => [step.op, step.confirm]), [['click', 'payment'], ['click', 'delete'], ['click', 'submit'], ['select', 'submit'], ['click', 'payment']])
  assert.equal(stats.confirmSteps, 5)
})

// ---- The files -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('the list: closed recordings with something shown in a Browser Card, newest first', async t => {
  const dir = recordingsDir(t)
  recorder({ id: 'rec-20261226090000-000001' }).doc(ORDERS).press('step-b1-1', SEARCH).save(dir, { sidecar: { label: '주문 조회 시연' } })
  recorder({ id: 'rec-20261226100000-000002', startedAtMs: T0 + 3_600_000 }).doc('https://shop.example/').touch('step-b1-1', 'sensitive-input', { tag: 'input', inputType: 'password' }).press('step-b1-2', SEARCH).save(dir, { sidecar: { label: KEY } })
  recorder({ id: 'rec-20261226110000-000003' }).add({ source: 'terminal', kind: 'terminal.output', data: { bytes: 1, lines: 1 } }).save(dir)
  recorder({ id: 'rec-20261226120000-000004' }).doc('https://claude.ai/new').press('step-b1-1', SEARCH).save(dir)
  recorder({ id: 'rec-20261226130000-000005' }).doc(ORDERS).press('step-b1-1', SEARCH).save(dir, { closed: false, sidecar: null })
  recorder({ id: 'rec-20261226140000-000006' }).doc(ORDERS).press('step-b1-1', SEARCH).save(dir, { closed: false, sidecar: { runtime: { bridgePid: 4242 } } })
  fs.writeFileSync(path.join(dir, 'notes.timeline.jsonl'), 'x')
  const drafts = createRecordingDrafts({ recordingsDir: () => dir, activeRecordingId: () => 'rec-20261226130000-000005' })
  const listed = await drafts.list({ limit: 20 })
  assert.deepEqual(listed, [
    { recordingId: 'rec-20261226100000-000002', label: '', startedAt: T0 + 3_600_000, endedAt: T0 + 3_600_090, hosts: ['shop.example'], cards: [{ cardId: 'card-b1', host: 'shop.example', stepCount: 2 }], humanStepCount: 2, hasSensitiveSteps: true },
    { recordingId: 'rec-20261226090000-000001', label: '주문 조회 시연', startedAt: T0, endedAt: T0 + 90, hosts: ['erp.example'], cards: [{ cardId: 'card-b1', host: 'erp.example', stepCount: 1 }], humanStepCount: 1, hasSensitiveSteps: false },
  ])
  assert.equal((await drafts.list({ limit: 1 })).length, 1)
  assert.deepEqual(drafts.draft({ recordingId: 'rec-20261226130000-000005' }), { ok: false, reason: 'recording-active' })
  assert.deepEqual(drafts.draft({ recordingId: 'rec-20261226140000-000006' }), { ok: false, reason: 'recording-active' }, 'another EG-Desk is still recording it')
  assert.equal(drafts.draft({ recordingId: 'rec-20261226090000-000001' }).draft.name, '주문 조회 시연')
  assert.equal(drafts.draft({ recordingId: 'rec-20261226090000-000001', name: '내 절차' }).draft.name, '내 절차')
  assert.deepEqual(drafts.draft({ recordingId: 'rec-20261226110000-000003' }).reason, 'no-safe-steps')
  assert.deepEqual(await createRecordingDrafts({ recordingsDir: () => path.join(dir, 'none') }).list({}), [])
})

test('files that are not plainly the recorder\'s own are refused: links, a second name, a path in the id, a too large one, another recording\'s lines', async t => {
  const dir = recordingsDir(t), outside = path.join(path.dirname(dir), 'outside.jsonl')
  recorder().doc(ORDERS).press('step-b1-1', SEARCH).save(dir)
  const file = path.join(dir, `${ID}.timeline.jsonl`), drafts = createRecordingDrafts({ recordingsDir: () => dir })
  const refused = async reason => { assert.deepEqual(drafts.draft({ recordingId: ID }), { ok: false, reason }); assert.deepEqual(await drafts.list({}), []) }
  assert.equal(drafts.draft({ recordingId: ID }).ok, true)
  for (const id of ['../x', `../recordings/${ID}`, `${ID}/..`, 'rec-1', '', null, 5, `${ID}\0`, `${ID}\n`]) assert.deepEqual(drafts.draft({ recordingId: id }), { ok: false, reason: 'invalid' }, String(id))
  assert.deepEqual(drafts.draft({ recordingId: 'rec-20200101000000-ffffff' }), { ok: false, reason: 'not-found' })

  fs.linkSync(file, outside)
  await refused('not-found')
  fs.unlinkSync(file)
  fs.symlinkSync(outside, file)
  await refused('not-found')
  fs.unlinkSync(file)
  fs.writeFileSync(file, fs.readFileSync(outside, 'utf8').replaceAll(ID, 'rec-20261226101500-ffffff'))
  await refused('not-found')
  fs.copyFileSync(outside, file)
  assert.equal(drafts.draft({ recordingId: ID }).ok, true)
  fs.truncateSync(file, MAX_TIMELINE_READ_BYTES + 1)
  await refused('too-large')
  fs.copyFileSync(outside, file)

  const linked = path.join(path.dirname(dir), 'linked')
  fs.symlinkSync(dir, linked)
  for (const place of [linked, 'recordings', '', null, `${dir}\0`, file]) {
    const other = createRecordingDrafts({ recordingsDir: () => place })
    assert.deepEqual(other.draft({ recordingId: ID }), { ok: false, reason: 'not-found' }, String(place))
    assert.deepEqual(await other.list({}), [])
  }
})

test('a log with a line lost, cut or not in its form is refused whole: what the line said may be what kept a step out', async t => {
  const dir = recordingsDir(t), file = path.join(dir, `${ID}.timeline.jsonl`), drafts = createRecordingDrafts({ recordingsDir: () => dir })
  const button = { tag: 'button', label: '구글로 계속하기' }
  recorder().doc(ORDERS).press('step-b1-1', SEARCH).wait(500).doc('https://claude.ai/login').wait(500).press('step-b1-1', button).save(dir)
  const whole = fs.readFileSync(file, 'utf8'), lines = whole.split('\n').slice(0, -1), at = lines.findIndex(line => line.includes('claude.ai'))
  assert.deepEqual(opsOf(drafts.draft({ recordingId: ID }).draft), [['click', '조회']])
  const refused = async (text, reason, about) => {
    fs.writeFileSync(file, text)
    assert.deepEqual(drafts.draft({ recordingId: ID }), { ok: false, reason }, about)
    assert.deepEqual(await drafts.list({}), [], about)
  }
  const changed = line => [...lines.slice(0, at), line, ...lines.slice(at + 1)].join('\n') + '\n', { data, wallMs, ...rest } = JSON.parse(lines[at])
  for (const line of [lines[at].slice(0, 60), 'null', '[]', '7', ' ', JSON.stringify({ ...rest, wallMs }), JSON.stringify({ ...rest, data }), JSON.stringify({ ...rest, data, wallMs: 'x' }), JSON.stringify({ ...rest, data, wallMs, kind: 5 }), JSON.stringify({ ...rest, data, wallMs, source: null })]) await refused(changed(line), 'corrupt', line)
  await refused([...lines.slice(0, at), ...lines.slice(at + 1)].join('\n') + '\n', 'corrupt', 'the last line says how many there were')
  const letter = Buffer.from(whole).indexOf('claude.ai') + 2, bytes = Buffer.from(whole)
  bytes[letter] = 0xff
  await refused(bytes, 'corrupt', 'a letter that is no text any more')
  fs.writeFileSync(file, whole.replace('\n', '\n\n'))
  assert.equal(drafts.draft({ recordingId: ID }).ok, true, 'an empty line says nothing')
  for (const broken of [{ ...JSON.parse(lines[at]), data: null }, null, { kind: 'x' }]) assert.equal(draftFromTimeline([...lines.slice(0, at).map(line => JSON.parse(line)), broken, ...lines.slice(at + 1).map(line => JSON.parse(line))]).draft, null)
})

test('a log of more lines than are read is refused, not cut', async t => {
  const dir = recordingsDir(t), file = path.join(dir, `${ID}.timeline.jsonl`), drafts = createRecordingDrafts({ recordingsDir: () => dir })
  recorder().doc(ORDERS).press('step-b1-1', SEARCH).save(dir)
  const lines = fs.readFileSync(file, 'utf8').split('\n').slice(0, -1), stop = JSON.parse(lines.at(-1))
  const fill = count => {
    const more = JSON.stringify({ tMs: 1, wallMs: T0 + 1, source: 'terminal', cardId: null, kind: 'terminal.output', data: { bytes: 1, lines: 1 } })
    fs.writeFileSync(file, [...lines.slice(0, -1), ...Array(count - lines.length).fill(more), JSON.stringify({ ...stop, data: { ...stop.data, lines: count } })].join('\n') + '\n')
    assert.ok(fs.statSync(file).size < MAX_TIMELINE_READ_BYTES)
  }
  fill(MAX_TIMELINE_LINES)
  assert.equal(drafts.draft({ recordingId: ID }).ok, true)
  fill(MAX_TIMELINE_LINES + 1)
  assert.deepEqual(drafts.draft({ recordingId: ID }), { ok: false, reason: 'too-large' })
  assert.deepEqual(await drafts.list({}), [])
  const entries = Array(MAX_TIMELINE_LINES + 1).fill(JSON.parse(lines[1]))
  assert.deepEqual([draftFromTimeline(entries).draft, draftFromTimeline(entries).stats.totalEvents], [null, 0])
})

test('without the recorder\'s own last line a recording is not over, whatever the file beside it says', async t => {
  const dir = recordingsDir(t), drafts = createRecordingDrafts({ recordingsDir: () => dir }), side = path.join(dir, `${ID}.json`), file = path.join(dir, `${ID}.timeline.jsonl`)
  const open = async about => { assert.deepEqual(drafts.draft({ recordingId: ID }), { ok: false, reason: 'recording-active' }, about); assert.deepEqual(await drafts.list({}), [], about) }
  const tape = recorder().doc(ORDERS).press('step-b1-1', SEARCH)
  tape.save(dir, { closed: false, sidecar: null })
  await open('no file beside it')
  fs.writeFileSync(side, '{"schema":')
  await open('a broken one')
  for (const sidecar of [{ runtime: { bridgePid: process.pid } }, { runtime: { bridgePid: 999_999_999 } }, { state: 'finished' }, { state: 'failed' }]) { tape.save(dir, { closed: false, sidecar }); await open(JSON.stringify(sidecar)) }
  tape.save(dir)
  const whole = fs.readFileSync(file, 'utf8'), lines = whole.split('\n').slice(0, -1), stop = JSON.parse(lines.at(-1))
  for (const other of [{ ...stop, source: 'browser' }, { ...stop, data: { ...stop.data, recordingId: 'rec-20261226101500-ffffff' } }, { ...stop, data: {} }]) { fs.writeFileSync(file, [...lines.slice(0, -1), JSON.stringify(other)].join('\n') + '\n'); await open(JSON.stringify(other)) }
  fs.writeFileSync(file, whole + lines[1] + '\n')
  await open('something after the last line')
  fs.writeFileSync(file, whole.slice(0, -20))
  await open('a last line that was cut')
  fs.writeFileSync(file, whole)
  fs.unlinkSync(side)
  assert.equal(drafts.draft({ recordingId: ID }).ok, true, 'the last line alone is enough')
})
