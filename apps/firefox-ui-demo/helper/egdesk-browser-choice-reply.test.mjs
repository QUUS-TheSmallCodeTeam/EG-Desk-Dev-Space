// Round z+ (Z-DM-2): browser choice replies are resolved by the Decision model (`browser_choice_reply`), with zero regex parsing.
// Fake provider, fake Decision model: nothing real.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as choiceReplyMod from './egdesk-browser-choice-reply.mjs'
import { CHOICE_REPLY_QUESTION, askChoiceReply, choiceContextLine, choiceListLine, resolveChoiceContextLine } from './egdesk-browser-choice-reply.mjs'
import { createBrowserTaskStore, createDirectBrowserEntry } from './egdesk-browser-task.mjs'

const TWO = ['[L1] 사업자 123-45-67890', '[L2] 사업자 987-65-43210']
const THREE = [...TWO, '[L3] 사업자 555-55-55555']

const fakeDecisionClient = (answerFn) => {
  const requests = []
  return {
    requests,
    async decide(request) {
      requests.push(request)
      return await answerFn(request)
    },
  }
}

const choiceAnswer = (value, confidence = 0.96, runnerUp = null) => ({
  answers: {
    browser_choice_reply: {
      type: 'choice',
      choice: value,
      confidence,
      probabilities: runnerUp
        ? [{ value, probability: confidence }, { value: runnerUp.value, probability: runnerUp.probability }]
        : [{ value, probability: confidence }],
    },
  },
  usage: { inputTokens: 42 },
})

test('regression guard: egdesk-browser-choice-reply.mjs has zero Korean ordinal/particle/ending regexes and does not export resolveChoiceReply', () => {
  const source = readFileSync(new URL('./egdesk-browser-choice-reply.mjs', import.meta.url), 'utf8')
  assert.equal('resolveChoiceReply' in choiceReplyMod, false, 'regex-based resolveChoiceReply must be removed')
  assert.doesNotMatch(source, /[가-힣]/, 'no Korean natural-language literals or regexes in choice-reply code')
  assert.doesNotMatch(source, /\b(LEADS|NOUN|PARTICLE|ENDING|REST|resolveChoiceReply)\b/, 'legacy regex constants and function must not remain')
})

test('askChoiceReply: sends browser_choice_reply with none first, numbered cleaned options, and resolves ordinal, position, negation/correction, and label replies via the Decision model', async () => {
  for (const [message, list, pick, wantIndex, wantLabel] of [
    ['두번째', TWO, 'option_2', 1, '사업자 987-65-43210'],
    ['아래 거', TWO, 'option_2', 1, '사업자 987-65-43210'],
    ['첫번째 말고 마지막 거', THREE, 'option_3', 2, '사업자 555-55-55555'],
    ['987-65-43210 사업자로 해줘', TWO, 'option_2', 1, '사업자 987-65-43210'],
    ['처음 걸로', THREE, 'option_1', 0, '사업자 123-45-67890'],
  ]) {
    const client = fakeDecisionClient(() => choiceAnswer(pick, 0.95, { value: 'none', probability: 0.03 }))
    const hit = await askChoiceReply({ message, candidates: list, client })
    assert.equal(client.requests.length, 1, message)
    const req = client.requests[0]
    assert.equal(req.questions.length, 1)
    const q = req.questions[0]
    assert.equal(q.type, 'choice')
    assert.equal(q.name, 'browser_choice_reply')
    assert.equal(q.instructions, CHOICE_REPLY_QUESTION)
    assert.equal(q.choices[0].value, 'none', 'none must be the first safe default option')
    assert.deepEqual(q.choices.map(c => c.value), ['none', ...list.map((_, i) => `option_${i + 1}`)])
    const userContent = req.input[1].content
    assert.ok(userContent.includes('1. 사업자 123-45-67890'), 'cleaned labels without [L1] prefix')
    assert.ok(!userContent.includes('[L1]'), 'loop option prefix stripped from prompt')
    assert.ok(userContent.includes(message), 'person reply included')
    assert.deepEqual(hit, {
      index: wantIndex,
      label: wantLabel,
      how: 'decision_model',
      receipt: { useCase: 'browser.choice_reply', usage: { inputTokens: 42 }, value: pick, confidence: 0.95, state: 'accepted' },
    })
  }
})

test('askChoiceReply and resolveChoiceContextLine: unconfigured, none, uncertain, out-of-range, refusal, or error safely fall back to choiceListLine with zero guessing', async () => {
  const expectedList = choiceListLine('두번째', TWO)
  assert.equal(expectedList, '두번째\n(The person had been asked to choose between, in this order: 1. 사업자 123-45-67890 / 2. 사업자 987-65-43210)')

  // Unconfigured (!client)
  assert.equal(await askChoiceReply({ message: '두번째', candidates: TWO, client: null }), null)
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: TWO, client: null }), expectedList)

  // Model chooses none
  const noneClient = fakeDecisionClient(() => choiceAnswer('none', 0.94))
  assert.equal(await askChoiceReply({ message: '2번 말고', candidates: TWO, client: noneClient }), null)
  assert.equal(await resolveChoiceContextLine({ message: '2번 말고', candidates: TWO, client: noneClient }), choiceListLine('2번 말고', TWO))

  // Uncertain: below confidence threshold (0.60 < 0.75)
  const lowConfClient = fakeDecisionClient(() => choiceAnswer('option_2', 0.60, { value: 'none', probability: 0.35 }))
  assert.equal(await askChoiceReply({ message: '두번째', candidates: TWO, client: lowConfClient }), null)
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: TWO, client: lowConfClient }), expectedList)

  // Uncertain: narrow margin (0.80 - 0.70 = 0.10 < 0.20)
  const narrowMarginClient = fakeDecisionClient(() => choiceAnswer('option_2', 0.80, { value: 'option_1', probability: 0.70 }))
  assert.equal(await askChoiceReply({ message: '두번째', candidates: TWO, client: narrowMarginClient }), null)
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: TWO, client: narrowMarginClient }), expectedList)

  // Refusal / unknown answer shape
  const refusalClient = fakeDecisionClient(() => ({ answers: { browser_choice_reply: { type: 'refusal' } } }))
  assert.equal(await askChoiceReply({ message: '두번째', candidates: TWO, client: refusalClient }), null)
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: TWO, client: refusalClient }), expectedList)

  // Out-of-range option value
  const badOptionClient = fakeDecisionClient(() => choiceAnswer('option_9', 0.99))
  assert.equal(await askChoiceReply({ message: '두번째', candidates: TWO, client: badOptionClient }), null)

  // Client throws (network/timeout/egress refusal)
  const failingClient = fakeDecisionClient(async () => { throw new Error('decision unreachable') })
  assert.equal(await askChoiceReply({ message: '두번째', candidates: TWO, client: failingClient }), null)
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: TWO, client: failingClient }), expectedList)

  // Insufficient candidates or empty/invalid message: zero requests
  const neverCalled = fakeDecisionClient(() => { throw new Error('should not be called') })
  assert.equal(await askChoiceReply({ message: '두번째', candidates: ['[L1] 하나'], client: neverCalled }), null)
  assert.equal(await askChoiceReply({ message: '두번째', candidates: [], client: neverCalled }), null)
  assert.equal(await askChoiceReply({ message: '   ', candidates: TWO, client: neverCalled }), null)
  assert.equal(await askChoiceReply({ message: undefined, candidates: TWO, client: neverCalled }), null)
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: ['[L1] 하나'], client: neverCalled }), '두번째')
  assert.equal(await resolveChoiceContextLine({ message: '두번째', candidates: undefined, client: neverCalled }), '두번째')
  assert.equal(neverCalled.requests.length, 0)
})

test('resolveChoiceContextLine formats resolved choice identically; sync choiceContextLine returns choiceListLine with no regex guessing', async () => {
  const client = fakeDecisionClient(() => choiceAnswer('option_2', 0.96, { value: 'none', probability: 0.02 }))
  assert.equal(
    await resolveChoiceContextLine({ message: '두번째', candidates: TWO, client }),
    'Chose "사업자 987-65-43210" (option 2 of the options the person was asked to choose between, in this order: 1. 사업자 123-45-67890 / 2. 사업자 987-65-43210); the person said: 두번째',
  )
  assert.equal(choiceContextLine('두번째', TWO), choiceListLine('두번째', TWO))
  assert.equal(choiceContextLine('아래 거', TWO), choiceListLine('아래 거', TWO))
  assert.equal(choiceContextLine('2번 말고', TWO), choiceListLine('2번 말고', TWO))
  assert.equal(choiceContextLine('두번째', ['[L1] 하나']), '두번째')
  assert.equal(choiceContextLine('두번째', undefined), '두번째')
})

function world({ results, onChoiceReply = () => ({ type: 'choice', choice: 'option_2', confidence: 0.96, probabilities: [{ value: 'option_2', probability: 0.96 }] }) }) {
  const store = createBrowserTaskStore({ now: () => Date.parse('2026-11-25T10:00:00Z') })
  const calls = []
  const choiceRequests = []
  const client = {
    decide: async request => {
      if (request.questions.some(q => q.name === 'browser_choice_reply')) {
        choiceRequests.push(request)
        const ans = await onChoiceReply(request)
        return { answers: { browser_choice_reply: ans }, usage: { inputTokens: 30 } }
      }
      return {
        answers: Object.fromEntries(request.questions.map(q => [q.name, q.type === 'choice'
          ? { type: 'choice', choice: 'resume_task', confidence: 0.97, probabilities: [{ value: 'resume_task', probability: 0.97 }] }
          : { type: 'predicate', probability: 0.02 }])),
      }
    },
  }
  const provider = {
    directEntryEnabled: () => true,
    reflexScope: () => ({ client, isDecisionCurrent: () => true, callTool: async () => ({ snapshot: { text: [] } }) }),
    runDirectTask: async (_run, args) => { calls.push({ userContext: [...args.userContext], goal: args.goal }); return results.shift() },
  }
  const entry = createDirectBrowserEntry({ provider, store, now: () => Date.parse('2026-11-25T10:00:00Z') })
  const run = { runId: 'r1', browserBinding: { cards: [{ cardId: 'card', permission: 'interact' }] } }
  const handle = (message, extra = {}) => entry.handle({ run, conversationKey: 'dm', message, hosts: { card: 'portal.example.test' }, titles: { card: '포털' }, ...extra })
  return { store, calls, choiceRequests, handle }
}

const entryAnswers = { browser_entry: { type: 'predicate', probability: 0.97 }, browser_entry_answer: { type: 'predicate', probability: 0 }, browser_entry_card_0: { type: 'predicate', probability: 0.95 } }
const ASKS = { outcome: 'needs_user_context', candidates: TWO, steps: [], state: { n: 1 } }
const DONE = { outcome: 'done', steps: [], text: ['사업자 987-65-43210', '세금계산서 다운로드 완료'], state: { n: 2 } }

test('the entry: the pause keeps the asked candidates in order; Decision model resolves "두번째" and "아래 거" to the chosen business by name; the list is cleared once used', async () => {
  for (const reply of ['두번째', '아래 거', '첫번째 말고 마지막 거']) {
    const w = world({ results: [ASKS, DONE] })
    const first = await w.handle('포털 세금계산서 이번 달 거 받아줘', { entryAnswers })
    assert.deepEqual(JSON.parse(first.note).egdesk_browser_task.candidates, ['사업자 123-45-67890', '사업자 987-65-43210'])
    const task = w.store.paused('dm')
    assert.deepEqual(task.askedCandidates, ['사업자 123-45-67890', '사업자 987-65-43210'])
    const out = await w.handle(reply)
    assert.equal(out.status, 'done')
    assert.equal(w.choiceRequests.length, 1, reply)
    assert.deepEqual(w.calls[1].userContext, [`Chose "사업자 987-65-43210" (option 2 of the options the person was asked to choose between, in this order: 1. 사업자 123-45-67890 / 2. 사업자 987-65-43210); the person said: ${reply}`])
    assert.deepEqual(task.askedCandidates, [])
  }
})

test('the entry: when Decision model returns none, is uncertain, or fails on browser_choice_reply, it safely falls back to choiceListLine; other pauses and confirmations are untouched', async () => {
  // Model returns none
  const noneWorld = world({ results: [ASKS, DONE], onChoiceReply: () => ({ type: 'choice', choice: 'none', confidence: 0.93, probabilities: [{ value: 'none', probability: 0.93 }] }) })
  await noneWorld.handle('포털 세금계산서 이번 달 거 받아줘', { entryAnswers })
  await noneWorld.handle('2번 말고')
  assert.equal(noneWorld.choiceRequests.length, 1)
  assert.deepEqual(noneWorld.calls[1].userContext, ['2번 말고\n(The person had been asked to choose between, in this order: 1. 사업자 123-45-67890 / 2. 사업자 987-65-43210)'])

  // Model is uncertain
  const uncertainWorld = world({ results: [ASKS, DONE], onChoiceReply: () => ({ type: 'choice', choice: 'option_2', confidence: 0.55, probabilities: [{ value: 'option_2', probability: 0.55 }, { value: 'option_1', probability: 0.40 }] }) })
  await uncertainWorld.handle('포털 세금계산서 이번 달 거 받아줘', { entryAnswers })
  await uncertainWorld.handle('아래 거')
  assert.deepEqual(uncertainWorld.calls[1].userContext, ['아래 거\n(The person had been asked to choose between, in this order: 1. 사업자 123-45-67890 / 2. 사업자 987-65-43210)'])

  // Model throws error -> safe fallback, resume still runs
  const errWorld = world({ results: [ASKS, DONE], onChoiceReply: () => { throw new Error('timeout') } })
  await errWorld.handle('포털 세금계산서 이번 달 거 받아줘', { entryAnswers })
  const out = await errWorld.handle('두번째')
  assert.equal(out.status, 'done')
  assert.deepEqual(errWorld.calls[1].userContext, ['두번째\n(The person had been asked to choose between, in this order: 1. 사업자 123-45-67890 / 2. 사업자 987-65-43210)'])

  // Free text pause: zero browser_choice_reply calls, reply kept as-is
  const free = world({ results: [{ outcome: 'needs_free_text', steps: [], state: {} }, DONE] })
  await free.handle('포털 세금계산서 이번 달 거 받아줘', { entryAnswers })
  await free.handle('두번째')
  assert.equal(free.choiceRequests.length, 0)
  assert.deepEqual(free.calls[1].userContext, ['두번째'], 'no asked list: no choice-reply call')

  // Single candidate confirmation: zero browser_choice_reply calls, existing wording preserved
  const one = world({ results: [{ outcome: 'needs_user_context', candidates: ['[L1] 사업자 123-45-67890'], steps: [], state: {} }, DONE] })
  await one.handle('포털 세금계산서 이번 달 거 받아줘', { entryAnswers })
  await one.handle('응')
  assert.equal(one.choiceRequests.length, 0)
  assert.deepEqual(one.calls[1].userContext, ['Asked to confirm "사업자 123-45-67890", the user answered: 응'])
})
