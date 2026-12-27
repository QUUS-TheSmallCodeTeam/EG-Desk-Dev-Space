import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { PROCEDURE_HTTP, createProcedureHttp } from './egdesk-browser-procedure-http.mjs'
import { createProcedureTools, PROCEDURE_TOOL_NAMES } from './egdesk-browser-procedure-tools.mjs'
import { normalizeProcedure } from './egdesk-browser-procedure.mjs'
import { EGRESS_SITES } from './egdesk-decision-egress.mjs'
import { EDIT_QUESTION, PROCEDURE_TALK_JUDGMENTS, PROCEDURE_TALK_TEXT, PROCEDURE_TALK_TOOL_NOTE, STEP_QUESTION, askProcedureEdit, createProcedureTalk, planProcedureEdit, procedureTalkInput, procedureTalkOn } from './egdesk-procedure-talk.mjs'
import { TALK_COPY, createProcedureTalkController, procedureTalkRequest } from '../overlay/resources/EGDeskProcedureView.sys.mjs'

// Flag EGDESK_PROCEDURE_BY_TALK. Fake decision client, in-memory record store, made-up sentences and values. No real model, no real data.
const SECRET = '서울시 가짜구 비밀로 12'
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
// script: message -> { kind, step, confidence? }
const fake = (script, calls = []) => ({ calls, decide: async req => {
  calls.push(JSON.parse(JSON.stringify(req)))
  const message = String(req.input).split('Message:\n')[1]
  const plan = script[message] ?? { kind: 'none' }
  return { answers: { procedure_edit_confirm: choice(plan.kind, plan.confidence), procedure_edit_step: choice(plan.step ? `step_${plan.step}` : 'none', plan.stepConfidence) } }
} })
function memoryStore() {
  const rows = []
  return { records: { list: () => rows.map(r => ({ ...r })), count: () => rows.length, insert: (kind, key, json) => { rows.push({ key, json }) },
    replace: (kind, key, json) => { rows.find(r => r.key === key).json = json }, remove: (kind, key) => { const i = rows.findIndex(r => r.key === key); if (i < 0) return false; rows.splice(i, 1); return true } } }
}
function chatStoreFake() {
  const rows = []
  return { rows, recordProcedureTalk: input => { if (!rows.some(r => r.runId === input.runId)) rows.push({ ...input }) }, listProcedureTalk: id => rows.filter(r => r.conversationId === id) }
}
const RAW = () => ({ name: '배송 신청', start: { url: 'https://shop.example/order' }, source: { clientThreadId: 't1', cardId: 'card1' },
  params: [{ name: '받는 분', default: '이하늘', sensitive: false }, { name: '주소', default: SECRET, sensitive: false }],
  steps: [
    { id: 's1', op: 'fill', target: { label: '받는 분' }, value: { param: '받는 분' } },
    { id: 's2', op: 'fill', target: { label: '주소' }, value: { param: '주소' } },
    { id: 's3', op: 'click', target: { label: '쿠폰 적용' } },
    { id: 's4', op: 'click', target: { label: '주문하기' }, confirm: 'submit' },
  ] })
function setup(script, { on = true, auto = false } = {}) {
  let clock = 1000
  const now = () => (clock += 10)
  let n = 0
  const store = memoryStore()
  if (auto) store.procedureAuto = { get: () => null }
  const service = createProcedureService({ store, auto: () => auto, journal: null, now, newId: () => `proc-${String(++n).padStart(12, '0')}` })
  const saved = service.save(RAW()); assert.equal(saved.ok, true)
  const client = fake(script), chat = chatStoreFake()
  let p = 0
  const talk = createProcedureTalk({ enabled: () => on, procedures: () => service, client, store: () => chat, now, newId: () => `pending${++p}` })
  let r = 0
  const say = (message, clientThreadId = 't1') => talk.intent({ message, clientThreadId, turn: { conversationId: 'c1', runId: `r${++r}`, answerId: `a${r}` } })
  return { service, id: saved.procedure.id, client, chat, talk, say, turn: () => ({ conversationId: 'c1', runId: `r${r}`, answerId: `a${r}` }) }
}

test('flag: on only together with the procedures flag; every new word sits in one object', () => {
  assert.equal(procedureTalkOn({}), false)
  assert.equal(procedureTalkOn({ EGDESK_PROCEDURE_BY_TALK: 'on' }), false)
  assert.equal(procedureTalkOn({ EGDESK_PROCEDURE_BY_TALK: 'on', EGDESK_BROWSER_PROCEDURES: 'on' }), true)
  assert.equal(PROCEDURE_TALK_TEXT, TALK_COPY)
  for (const text of [TALK_COPY.receiptRemoved('P', 2, 3), TALK_COPY.receiptConfirmOn('P', 2, 3), TALK_COPY.receiptConfirmOff('P', 2, 3), TALK_COPY.receiptUndone('P', 3), TALK_COPY.askRemove('P', 4, 'submit'), TALK_COPY.askConfirmOff('P', 4, 'payment'), TALK_COPY.askYes, TALK_COPY.askNo, TALK_COPY.advanced, TALK_COPY.advancedTitle]) assert.doesNotMatch(text, /\u2014/)
  assert.equal(TALK_COPY.receiptRemoved('P', 2, 3), '절차 P v2: 3단계 삭제')
})

test('egress: the request carries the message and closed step facts only (no label, no name, no value); the site is declared', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } })
  await s.say('3단계 빼줘')
  assert.equal(s.client.calls.length, 1)
  const req = s.client.calls[0]
  assert.deepEqual(req.questions.map(q => q.name), ['procedure_edit_confirm', 'procedure_edit_step'])
  assert.equal(req.input, 'Procedure (4 steps):\n1. fill\n2. fill\n3. click\n4. click [the person is asked before this step: submit]\n\nMessage:\n3단계 빼줘')
  const sent = JSON.stringify(req)
  for (const leak of [SECRET, '이하늘', '받는 분', '쿠폰', '주문하기', '배송 신청', 'shop.example']) assert.equal(sent.includes(leak), false, leak)
  assert.ok(Array.isArray(EGRESS_SITES['egdesk-procedure-talk.mjs']) && EGRESS_SITES['egdesk-procedure-talk.mjs'][0].startsWith('run_text'))
  assert.equal(procedureTalkInput({ message: 'x', procedure: s.service.get(s.id), lastStepIndex: 1, undoable: 'removed', pending: { kind: 'remove', index: 2 } }).includes('The last run in this conversation reached step 2.'), true)
})

test('remove: a plain step is removed as the next version with a buttonless receipt that carries no value', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } })
  const out = await s.say('3단계 빼줘')
  assert.deepEqual(out, { status: 'changed', receiptText: '절차 배송 신청 v2: 3단계 삭제', revision: 2, procedureId: s.id })
  const p = s.service.get(s.id)
  assert.deepEqual(p.steps.map(step => step.id), ['s1', 's2', 's4']); assert.equal(p.revision, 2); assert.equal(p.version, 1)
  assert.equal(s.chat.rows.length, 1); assert.equal(s.chat.rows[0].text, out.receiptText); assert.equal(s.chat.rows[0].answerId, 'a1')
  assert.equal(JSON.stringify(s.chat.rows).includes(SECRET), false)
  assert.deepEqual(s.talk.receipts('c1'), [{ runId: 'r1', answerId: 'a1', text: out.receiptText }])
  // the same turn again (a redraw): the same answer, no second request, no second edit
  const again = await s.talk.intent({ message: '3단계 빼줘', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  assert.equal(again.receiptText, out.receiptText); assert.equal(s.client.calls.length, 1); assert.equal(s.service.get(s.id).steps.length, 3)
})

test('ask before a step: confirm is switched on; "here" uses the step the last run reached (a fact told by the tools)', async () => {
  const s = setup({ '여기서 한 번 물어봐줘': { kind: 'ask_before_step', step: 3 } })
  s.talk.note({ clientThreadId: 't1', procedureId: s.id, lastStepIndex: 2 })
  const out = await s.say('여기서 한 번 물어봐줘')
  assert.equal(out.receiptText, '절차 배송 신청 v2: 3단계 앞에서 한 번 묻기')
  assert.match(s.client.calls[0].input, /The last run in this conversation reached step 3\./)
  assert.equal(s.service.get(s.id).steps[2].confirm, 'submit'); assert.equal(s.service.get(s.id).revision, 2)
  // a step that already asks: nothing changes
  const t = setup({ '4단계에서 물어봐줘': { kind: 'ask_before_step', step: 4 } })
  assert.deepEqual(await t.say('4단계에서 물어봐줘'), { status: 'none' }); assert.equal(t.service.get(t.id).revision, undefined)
})

test('not an edit, unsure, no step, model down: nothing changes and no receipt', async () => {
  const s = setup({ '이 절차 실행해줘': { kind: 'none' }, '음 3단계는': { kind: 'remove_step', step: 3, confidence: 0.4 }, '하나 빼줘': { kind: 'remove_step' }, '2단계 빼': { kind: 'remove_step', step: 2, stepConfidence: 0.3 } })
  for (const message of ['이 절차 실행해줘', '음 3단계는', '하나 빼줘', '2단계 빼']) assert.deepEqual(await s.say(message), { status: 'none' })
  const before = JSON.stringify(s.service.get(s.id))
  const down = createProcedureTalk({ enabled: () => true, procedures: () => s.service, client: { decide: async () => { throw new Error('down') } } })
  assert.deepEqual(await down.intent({ message: '3단계 빼줘', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'x1' } }), { status: 'none' })
  assert.equal((await askProcedureEdit({ message: '3단계 빼줘', procedure: s.service.get(s.id), client: null })).status, 'fallback')
  assert.equal(JSON.stringify(s.service.get(s.id)), before); assert.equal(s.chat.rows.length, 0)
})

test('a conversation without a procedure asks no model at all', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } })
  assert.deepEqual(await s.say('3단계 빼줘', 'other-thread'), { status: 'none' })
  assert.equal(s.client.calls.length, 0)
})

test('undo by talk within 3 turns restores the earlier content as one more version; after 3 turns it is not offered', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 }, '아까 그거 되돌려줘': { kind: 'undo_last_change' }, '고마워': { kind: 'none' } })
  const before = s.service.get(s.id)
  await s.say('3단계 빼줘'); await s.say('고마워'); await s.say('고마워')
  assert.ok(JSON.stringify(s.client.calls[1].questions[0]).includes('undo_last_change'))
  const out = await s.say('아까 그거 되돌려줘') // the 3rd turn after the change
  assert.equal(out.receiptText, '절차 배송 신청 v3: 이전 내용으로 되돌림'); assert.equal(out.revision, 3)
  const now = s.service.get(s.id)
  assert.deepEqual(now.steps, before.steps); assert.deepEqual(now.params, before.params); assert.equal(now.revision, 3)
  // an undo is not undone again
  assert.equal(JSON.stringify(s.client.calls.at(-1).questions[0]).includes('undo_last_change'), true)
  await s.say('고마워'); assert.equal(JSON.stringify(s.client.calls.at(-1).questions[0]).includes('undo_last_change'), false)
  // too late: 4 turns after the change the option is gone and a model that still answers undo changes nothing
  const t = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 }, '되돌려줘': { kind: 'undo_last_change' }, '고마워': { kind: 'none' } })
  await t.say('3단계 빼줘'); await t.say('고마워'); await t.say('고마워'); await t.say('고마워')
  assert.deepEqual(await t.say('되돌려줘'), { status: 'none' })
  assert.equal(JSON.stringify(t.client.calls.at(-1).questions[0]).includes('undo_last_change'), false)
  assert.equal(t.service.get(t.id).steps.length, 3); assert.equal(t.service.get(t.id).revision, 2)
})

test('with auto on, a rename while the model decides prevents a stale edit and its receipt', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } }, { auto: true })
  const decide = s.client.decide
  const before = s.service.get(s.id)
  s.client.decide = async request => {
    s.service.update(s.id, { ...before, name: '새 이름' })
    return decide(request)
  }
  assert.deepEqual(await s.say('3단계 빼줘'), { status: 'none' })
  const current = s.service.get(s.id)
  assert.equal(current.name, '새 이름')
  assert.deepEqual(current.steps, before.steps)
  assert.deepEqual(s.talk.receipts('c1'), [])
  s.client.decide = decide
  assert.equal((await s.say('3단계 빼줘')).revision, 2)
  assert.equal(s.service.get(s.id).name, '새 이름')
  assert.equal(s.talk.receipts('c1').length, 1)
})

test('undo is refused when the procedure was changed elsewhere in between (the editor)', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 }, '되돌려줘': { kind: 'undo_last_change' } })
  await s.say('3단계 빼줘')
  const edited = s.service.get(s.id); edited.name = '다른 이름'; assert.equal(s.service.update(s.id, edited).ok, true)
  assert.deepEqual(await s.say('되돌려줘'), { status: 'none' })
  assert.equal(s.service.get(s.id).name, '다른 이름'); assert.equal(s.service.get(s.id).revision, 2)
})

test('P3: removing a confirmed step is never applied from one message: it asks once; yes by button applies, no keeps', async () => {
  const s = setup({ '4단계 빼줘': { kind: 'remove_step', step: 4 } })
  const asked = await s.say('4단계 빼줘')
  assert.deepEqual(asked, { status: 'ask', pendingId: 'pending1', yes: TALK_COPY.askYes, no: TALK_COPY.askNo, text: '절차 배송 신청의 4단계는 실행할 때 확인받는 단계(제출)입니다. 정말 뺄까요?' })
  assert.equal(s.service.get(s.id).steps.length, 4); assert.equal(s.chat.rows.length, 0)
  const no = await s.talk.answer({ pendingId: 'pending1', answer: 'no', turn: s.turn() })
  assert.deepEqual(no, { status: 'none' }); assert.equal(s.service.get(s.id).steps.length, 4)
  assert.deepEqual(await s.talk.answer({ pendingId: 'pending1', answer: 'yes', turn: s.turn() }), { status: 'none' }) // the question is gone
  const t = setup({ '4단계 빼줘': { kind: 'remove_step', step: 4 } })
  await t.say('4단계 빼줘')
  const yes = await t.talk.answer({ pendingId: 'pending1', answer: 'yes', turn: t.turn() })
  assert.equal(yes.receiptText, '절차 배송 신청 v2: 4단계 삭제')
  assert.deepEqual(t.service.get(t.id).steps.map(step => step.id), ['s1', 's2', 's3'])
  assert.equal(planProcedureEdit(RAW(), { kind: 'remove_step', stepId: 's4' }).action, 'ask')
  assert.equal(planProcedureEdit(RAW(), { kind: 'stop_asking_before_step', stepId: 's4' }).action, 'ask')
  assert.equal(planProcedureEdit(RAW(), { kind: 'remove_step', stepId: 's3' }).action, 'apply')
})

test('P3: switching a confirmation off asks once; yes by talk in the next turn applies; a yes without a waiting question does nothing', async () => {
  const s = setup({ '4단계는 이제 묻지 마': { kind: 'stop_asking_before_step', step: 4 }, '응 그렇게 해': { kind: 'yes_to_pending_question' } })
  assert.deepEqual(await s.say('응 그렇게 해'), { status: 'none' }) // nothing waits: the option is not offered and the answer is ignored
  assert.equal(JSON.stringify(s.client.calls[0].questions[0]).includes('yes_to_pending_question'), false)
  const asked = await s.say('4단계는 이제 묻지 마')
  assert.equal(asked.status, 'ask'); assert.equal(asked.text, '절차 배송 신청의 4단계(제출)를 앞으로 묻지 않고 진행할까요?')
  assert.equal(s.service.get(s.id).steps[3].confirm, 'submit')
  const yes = await s.say('응 그렇게 해')
  assert.match(s.client.calls.at(-1).input, /A question is waiting for the person's yes or no: stop asking before step 4\?/)
  assert.equal(yes.receiptText, '절차 배송 신청 v2: 4단계 앞에서 묻지 않기')
  assert.equal(s.service.get(s.id).steps[3].confirm, undefined); assert.equal(s.service.get(s.id).revision, 2)
  // "no" by talk keeps it
  const t = setup({ '4단계 빼줘': { kind: 'remove_step', step: 4 }, '아니 그냥 둬': { kind: 'no_to_pending_question' }, '응': { kind: 'yes_to_pending_question' } })
  await t.say('4단계 빼줘'); assert.deepEqual(await t.say('아니 그냥 둬'), { status: 'none' }); assert.deepEqual(await t.say('응'), { status: 'none' })
  assert.equal(t.service.get(t.id).steps.length, 4)
})

test('versions grow by one per change; a procedure talk never touched has no revision field (bytes as before)', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 }, '1단계에서 물어봐줘': { kind: 'ask_before_step', step: 1 } })
  assert.equal('revision' in s.service.get(s.id), false)
  assert.equal((await s.say('3단계 빼줘')).revision, 2); assert.equal((await s.say('1단계에서 물어봐줘')).revision, 3)
  const plain = normalizeProcedure({ ...RAW(), id: 'proc-000000000001', createdAt: 5, updatedAt: 5 }, { now: 5 })
  assert.equal(JSON.stringify(plain.procedure).includes('revision'), false)
  assert.equal(normalizeProcedure({ ...RAW(), revision: 1 }, { now: 5 }).procedure.revision, undefined)
  assert.equal(normalizeProcedure({ ...RAW(), revision: 'x' }, { now: 5 }).procedure.revision, undefined)
})

test('off: no request, no change, no receipt, no note', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } }, { on: false })
  const before = JSON.stringify(s.service.get(s.id))
  assert.deepEqual(await s.say('3단계 빼줘'), { status: 'none', reason: 'off' })
  assert.deepEqual(await s.talk.answer({ pendingId: 'x', answer: 'yes', turn: { conversationId: 'c1', runId: 'r1' } }), { status: 'none', reason: 'off' })
  assert.deepEqual(s.talk.receipts('c1'), []); s.talk.note({ clientThreadId: 't1', procedureId: s.id })
  assert.equal(s.client.calls.length, 0); assert.equal(JSON.stringify(s.service.get(s.id)), before); assert.equal(s.chat.rows.length, 0)
})

// ---- PROCFIX: the question as the decision model reads it, and the judgment log ----
test('question shape: kind values say what they do and each carries a description with Korean examples; "앞으로" is explained as time; the step options carry closed facts', async () => {
  const s = setup({ '방금 그 절차에서 2단계는 앞으로 빼줘': { kind: 'remove_step', step: 2 } })
  s.talk.note({ clientThreadId: 't1', procedureId: s.id, lastStepIndex: 2 })
  const out = await s.say('방금 그 절차에서 2단계는 앞으로 빼줘')
  assert.equal(out.receiptText, '절차 배송 신청 v2: 2단계 삭제')
  const [kind, step] = s.client.calls[0].questions
  assert.equal(kind.instructions, EDIT_QUESTION); assert.equal(step.instructions, STEP_QUESTION)
  assert.deepEqual(kind.choices.map(c => c.value), ['remove_step', 'ask_before_step', 'stop_asking_before_step', 'none'])
  for (const c of kind.choices) assert.ok(typeof c.description === 'string' && c.description.length > 40, c.value)
  for (const value of ['remove_step', 'ask_before_step', 'stop_asking_before_step']) assert.match(kind.choices.find(c => c.value === value).description, /Korean examples: "[^"]*[가-힣]/)
  // the two points the real model got wrong are written out: "앞으로" is time, and leaving a step out is not "stop asking" (also for a confirmed step)
  assert.match(EDIT_QUESTION, /"앞으로"[^\n]*mean "from now on"[^\n]*never mean a position/)
  assert.match(EDIT_QUESTION, /"빼줘"[^\n]*remove_step[^\n]*also the answer when that step is one the person is asked before/)
  assert.match(EDIT_QUESTION, /stop_asking_before_step is only for a Message about the asking or confirming itself/)
  assert.match(EDIT_QUESTION, /also when the step is unclear/); assert.match(STEP_QUESTION, /whatever kind of change is asked/)
  assert.match(STEP_QUESTION, /"앞으로"[^\n]*say nothing about which step/)
  assert.deepEqual(step.choices, [
    { value: 'step_1', description: 'Step 1 of 4: fill.' },
    { value: 'step_2', description: 'Step 2 of 4: fill.' },
    { value: 'step_3', description: 'Step 3 of 4: click, the step the last run reached.' },
    { value: 'step_4', description: 'Step 4 of 4: click, the person is asked before it (submit), the last step.' },
    { value: 'none', description: 'No single step can be told.' },
  ])
  // the input still lists the steps (number, operation, confirm kind, the step the last run reached) and nothing else of the procedure
  assert.equal(s.client.calls[0].input, 'Procedure (4 steps):\n1. fill\n2. fill\n3. click\n4. click [the person is asked before this step: submit]\nThe last run in this conversation reached step 3.\n\nMessage:\n방금 그 절차에서 2단계는 앞으로 빼줘')
  const sent = JSON.stringify(s.client.calls[0])
  for (const leak of [SECRET, '이하늘', '받는 분', '쿠폰', '주문하기', '배송 신청', 'shop.example']) assert.equal(sent.includes(leak), false, leak)
  // the extra options appear with their descriptions only when their fact holds
  const t = setup({ '4단계 빼줘': { kind: 'remove_step', step: 4 }, '음': { kind: 'none' } })
  await t.say('4단계 빼줘'); await t.say('음')
  const extra = t.client.calls[1].questions[0].choices
  assert.deepEqual(extra.map(c => c.value), ['remove_step', 'ask_before_step', 'stop_asking_before_step', 'yes_to_pending_question', 'no_to_pending_question', 'none'])
  for (const c of extra) assert.ok(c.description.length > 20, c.value)
})

test('the measured sentences: a model that now answers remove_step removes step 2, and for the confirmed step 4 the person is asked first (code, not judgment)', async () => {
  const s = setup({ '방금 그 절차에서 2단계는 앞으로 빼줘': { kind: 'remove_step', step: 2 }, '마지막 4단계, 제출 누르는 단계는 앞으로 빼줘': { kind: 'remove_step', step: 3 }, '방금 바꾼 거 되돌려줘': { kind: 'none', confidence: 0.92 } })
  assert.deepEqual(await s.say('방금 바꾼 거 되돌려줘'), { status: 'none' }) // nothing was changed yet
  assert.equal((await s.say('방금 그 절차에서 2단계는 앞으로 빼줘')).status, 'changed')
  assert.deepEqual(s.service.get(s.id).steps.map(step => step.id), ['s1', 's3', 's4'])
  const asked = await s.say('마지막 4단계, 제출 누르는 단계는 앞으로 빼줘') // after the removal the submit step is step 3 of 3
  assert.equal(asked.status, 'ask'); assert.equal(s.service.get(s.id).steps.length, 3)
})

test('judgments: the last judgments are kept in memory as values, confidences, states and a time; never the message; none without a request; none when off', async () => {
  const MESSAGE = '2단계 빼줘 비밀문장'
  const s = setup({ [MESSAGE]: { kind: 'remove_step', step: 2 }, '음 3단계는': { kind: 'stop_asking_before_step', step: 3, confidence: 0.5 }, '4단계 빼줘': { kind: 'remove_step', step: 4 }, '이거 실행해': { kind: 'none', confidence: 0.92 } })
  assert.deepEqual(s.talk.judgments(), [])
  await s.say('3단계 빼줘', 'other-thread') // no procedure: no request, no judgment
  assert.deepEqual(s.talk.judgments(), [])
  await s.say(MESSAGE); await s.say('음 3단계는'); await s.say('4단계 빼줘'); await s.say('이거 실행해')
  const list = s.talk.judgments()
  assert.deepEqual(list.map(j => [j.value, j.confidence, j.state, j.step, j.stepState, j.status, j.result]), [
    ['remove_step', 0.95, 'accepted', 'step_2', 'accepted', 'edit', 'changed'],
    ['stop_asking_before_step', 0.5, 'uncertain', 'step_3', 'accepted', 'uncertain', 'none'],
    ['remove_step', 0.95, 'accepted', 'step_4', 'accepted', 'none', 'none'], // after the removal there are 3 steps: step_4 is not offered and names no step
    ['none', 0.92, 'accepted', 'none', 'accepted', 'none', 'none'],
  ])
  for (const j of list) { assert.deepEqual(Object.keys(j), ['at', 'value', 'confidence', 'state', 'step', 'stepConfidence', 'stepState', 'status', 'result']); assert.ok(Number.isInteger(j.at)) }
  const text = JSON.stringify(list)
  for (const leak of [MESSAGE, '비밀문장', '빼줘', SECRET, '배송 신청', s.id, 't1', 'c1']) assert.equal(text.includes(leak), false, leak)
  list[0].value = 'x'; assert.equal(s.talk.judgments()[0].value, 'remove_step') // a copy
  // only the last PROCEDURE_TALK_JUDGMENTS are kept
  for (let i = 0; i < PROCEDURE_TALK_JUDGMENTS + 5; i++) await s.say('이거 실행해')
  assert.equal(s.talk.judgments().length, PROCEDURE_TALK_JUDGMENTS)
  // a caller's own log still gets the receipt, and a model that is down leaves no judgment
  const got = []
  const logged = createProcedureTalk({ enabled: () => true, procedures: () => s.service, client: fake({ '음': { kind: 'none' } }), log: r => got.push(r) })
  await logged.intent({ message: '음', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'z1' } })
  assert.equal(got.length, 1); assert.equal(got[0].value, 'none'); assert.equal(got[0].step, 'none'); assert.equal(JSON.stringify(got).includes('음'), false)
  const down = createProcedureTalk({ enabled: () => true, procedures: () => s.service, client: { decide: async () => { throw new Error('down') } } })
  await down.intent({ message: '음', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'z2' } }); assert.deepEqual(down.judgments(), [])
  const off = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } }, { on: false })
  await off.say('3단계 빼줘'); assert.deepEqual(off.talk.judgments(), [])
})

// ---- HTTP ----
function httpCall(http, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:39218', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: '127.0.0.1' } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(code, h) { this.status = code; Object.assign(this.headers, h) }, end(x) { this.body = x ? JSON.parse(x) : null; this.writableEnded = true } }
  return http.handle(req, res, new URL(url, 'http://127.0.0.1:39218')).then(() => ({ status: res.status, body: res.body }))
}
test('http: without the talk flow /v1/procedures/talk* answers exactly as an unknown id did before; with it the three routes answer', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } })
  const plain = createProcedureHttp({ service: () => s.service, enabled: () => true })
  const base = await httpCall(plain, 'POST', '/v1/procedures/zzz', { message: 'x' })
  for (const path of ['/v1/procedures/talk', '/v1/procedures/talk/answer']) assert.deepEqual(await httpCall(plain, 'POST', path, { message: 'x' }), base)
  assert.deepEqual(await httpCall(plain, 'GET', '/v1/procedures/talk/receipts?conversationId=c1'), await httpCall(plain, 'GET', '/v1/procedures/zzz'))
  assert.equal(base.status, 404)
  const withTalk = createProcedureHttp({ service: () => s.service, enabled: () => true, talk: () => s.talk })
  const out = await httpCall(withTalk, 'POST', '/v1/procedures/talk', { message: '3단계 빼줘', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'h1', answerId: 'ha1' } })
  assert.equal(out.status, 200); assert.equal(out.body.receiptText, '절차 배송 신청 v2: 3단계 삭제')
  const list = await httpCall(withTalk, 'GET', '/v1/procedures/talk/receipts?conversationId=c1')
  assert.deepEqual(list.body.receipts, [{ runId: 'h1', answerId: 'ha1', text: '절차 배송 신청 v2: 3단계 삭제' }])
})

test('http: GET /v1/procedures/talk/judgments exists only with the talk flow (404 exactly as an unknown id without it) and carries no message text', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } })
  const plain = createProcedureHttp({ service: () => s.service, enabled: () => true })
  assert.deepEqual(await httpCall(plain, 'GET', '/v1/procedures/talk/judgments'), await httpCall(plain, 'GET', '/v1/procedures/zzz'))
  assert.deepEqual(await httpCall(createProcedureHttp({ service: () => s.service, enabled: () => true, talk: () => null }), 'GET', '/v1/procedures/talk/judgments'), await httpCall(plain, 'GET', '/v1/procedures/zzz'))
  const withTalk = createProcedureHttp({ service: () => s.service, enabled: () => true, talk: () => s.talk })
  assert.deepEqual((await httpCall(withTalk, 'GET', '/v1/procedures/talk/judgments')).body, { status: 'ok', judgments: [] })
  await httpCall(withTalk, 'POST', '/v1/procedures/talk', { message: '3단계 빼줘', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'h1', answerId: 'ha1' } })
  const out = await httpCall(withTalk, 'GET', '/v1/procedures/talk/judgments')
  assert.equal(out.status, 200); assert.equal(out.body.judgments.length, 1)
  const { at, ...rest } = out.body.judgments[0]
  assert.deepEqual(rest, { value: 'remove_step', confidence: 0.95, state: 'accepted', step: 'step_3', stepConfidence: 0.95, stepState: 'accepted', status: 'edit', result: 'changed' })
  assert.equal(JSON.stringify(out.body).includes('빼줘'), false)
  assert.equal((await httpCall(withTalk, 'POST', '/v1/procedures/talk/judgments', {})).status, 405)
})

// ---- the engine's update tool ----
test('tools: with talk on, step removal and confirm changes are left to EG-Desk (never changed twice); renames still work; without talk the tool is as before', async () => {
  const s = setup({})
  const notes = []
  const env = { EGDESK_BROWSER_PROCEDURES: 'on' }
  const browser = { reflexScope: () => ({}) }
  const run = { clientThreadId: 't9', browserBinding: { cards: [] } }
  const parse = out => JSON.parse(out.contentItems[0].text)
  const withTalk = createProcedureTools({ procedures: s.service, browser, env, talk: { on: () => true, note: n => notes.push(n), toolNote: PROCEDURE_TALK_TOOL_NOTE } })
  const left = parse(await withTalk.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, removeSteps: ['s4'] } }))
  assert.equal(left.status, 'left_to_eg_desk'); assert.equal(left.note, PROCEDURE_TALK_TOOL_NOTE); assert.equal(s.service.get(s.id).steps.length, 4)
  assert.equal(parse(await withTalk.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, setConfirm: { s4: null } } })).status, 'left_to_eg_desk')
  assert.equal(s.service.get(s.id).steps[3].confirm, 'submit')
  assert.equal(parse(await withTalk.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, name: '새 이름' } })).status, 'updated')
  assert.deepEqual(notes[0], { clientThreadId: 't9', procedureId: s.id })
  const off = createProcedureTools({ procedures: s.service, browser, env, talk: { on: () => false, note: n => notes.push('x'), toolNote: 'x' } })
  const plain = createProcedureTools({ procedures: s.service, browser, env })
  const count = notes.length
  assert.equal(parse(await off.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, removeSteps: ['s3'] } })).status, 'updated')
  assert.equal(parse(await plain.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, setConfirm: { s4: null } } })).status, 'updated')
  assert.equal(notes.length, count); assert.deepEqual(s.service.get(s.id).steps.map(step => step.id), ['s1', 's2', 's4']); assert.equal(s.service.get(s.id).steps[2].confirm, undefined)
})

// ---- the screen's controller (pure) ----
test('screen controller: one request per finished turn, a receipt entry, a question entry whose buttons answer, persisted receipts by answer', async () => {
  assert.equal(procedureTalkRequest({ run: { status: 'running', conversationId: 'c1', runId: 'r1' }, messages: [{ role: 'user', text: 'x' }], clientThreadId: 't1' }), null)
  assert.equal(procedureTalkRequest({ run: { status: 'completed', conversationId: 'c1', runId: 'r1' }, messages: [{ role: 'user', text: 'x' }] }), null)
  const body = procedureTalkRequest({ run: { status: 'completed', conversationId: 'c1', runId: 'r1', answerId: 'a1' }, messages: [{ role: 'user', text: ' 4단계 빼줘 ' }, { role: 'assistant', text: 'y' }], clientThreadId: 't1' })
  assert.deepEqual(body, { message: '4단계 빼줘', clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'r1', answerId: 'a1' } })
  const calls = []; let draws = 0
  const answers = { '/v1/procedures/talk': { status: 'ask', text: '정말 뺄까요?', yes: '그렇게 하기', no: '그대로 두기', pendingId: 'p1' }, '/v1/procedures/talk/answer': { status: 'changed', receiptText: '절차 P v2: 4단계 삭제' },
    '/v1/procedures/talk/receipts?conversationId=c1': { receipts: [{ runId: 'r0', answerId: 'a0', text: '절차 P v2: 3단계 삭제' }] } }
  const c = createProcedureTalkController({ request: async (path, init) => { calls.push([path, init.method, init.body ? JSON.parse(init.body) : null]); return answers[path] }, invalidate: () => { draws += 1 } })
  c.watch('k') // a turn seen running in this window
  await c.ensure('k', body); await c.ensure('k', body)
  assert.equal(calls.length, 1); assert.equal(c.entry('k').status, 'ask'); assert.equal(c.entry('k').text, '정말 뺄까요?')
  await c.answer('k', 'yes')
  assert.deepEqual(calls[1], ['/v1/procedures/talk/answer', 'POST', { pendingId: 'p1', answer: 'yes', turn: body.turn }])
  assert.deepEqual(c.entry('k'), { status: 'receipt', text: '절차 P v2: 4단계 삭제' }); assert.ok(draws >= 2)
  assert.equal(c.receiptFor('c1', 'a0'), null); await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0))
  assert.deepEqual(c.receiptFor('c1', 'a0'), { text: '절차 P v2: 3단계 삭제' })
  const failing = createProcedureTalkController({ request: async () => { throw new Error('down') } })
  failing.watch('k'); await failing.ensure('k', body); assert.deepEqual(failing.entry('k'), { status: 'none' })
})

test('http (round o FIXP2-2): the talk routes take at most 64 KB; a bigger body is refused before the talk is asked, other routes keep their larger limit', async () => {
  const s = setup({ '3단계 빼줘': { kind: 'remove_step', step: 3 } })
  const asked = []
  const talk = { intent: async d => { asked.push(['intent', d]); return { status: 'none' } }, answer: async d => { asked.push(['answer', d]); return { status: 'none' } }, receipts: () => [] }
  const http = createProcedureHttp({ service: () => s.service, enabled: () => true, talk: () => talk })
  assert.equal(PROCEDURE_HTTP.talkBodyBytes, 64 * 1024)
  const small = { message: 'x'.repeat(4000), clientThreadId: 't1', turn: { conversationId: 'c1', runId: 'h1' } }
  assert.equal((await httpCall(http, 'POST', '/v1/procedures/talk', small)).status, 200)
  assert.equal(asked.length, 1)
  const big = { ...small, pad: 'y'.repeat(70 * 1024) }
  for (const path of ['/v1/procedures/talk', '/v1/procedures/talk/answer']) {
    const out = await httpCall(http, 'POST', path, big)
    assert.deepEqual([out.status, out.body], [413, { status: 'invalid' }])
  }
  assert.equal(asked.length, 1, 'the talk was never asked for an oversized body')
  // the generic limit stays for the other routes: the same body is not refused for size there
  assert.notEqual((await httpCall(http, 'POST', '/v1/procedures/capture', { clientThreadId: 't1', cardId: 'c', pad: 'y'.repeat(70 * 1024) })).status, 413)
})

test('round o FIXREADY: while the Decision model is not usable (talk host reports on() false) the update tool does not refuse; step removal and confirm changes are applied by the tool', async () => {
  const s = setup({})
  const env = { EGDESK_BROWSER_PROCEDURES: 'on' }
  const browser = { reflexScope: () => ({}) }
  const run = { clientThreadId: 't9', browserBinding: { cards: [] } }
  const parse = out => JSON.parse(out.contentItems[0].text)
  let usable = false
  const notes = []
  const tools = createProcedureTools({ procedures: s.service, browser, env, talk: { on: () => usable, note: n => notes.push(n), toolNote: PROCEDURE_TALK_TOOL_NOTE } })
  assert.equal(parse(await tools.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, setConfirm: { s4: null } } })).status, 'updated')
  assert.equal(s.service.get(s.id).steps[3].confirm ?? null, null); assert.equal(notes.length, 0)
  usable = true
  assert.equal(parse(await tools.handle(run, { tool: PROCEDURE_TOOL_NAMES.update, arguments: { procedureId: s.id, removeSteps: ['s4'] } })).status, 'left_to_eg_desk')
  assert.equal(s.service.get(s.id).steps.length, 4)
})
