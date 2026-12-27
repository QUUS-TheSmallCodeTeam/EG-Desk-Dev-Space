import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildReflexCandidates,
  mapValuesToFields,
  runBrowserReflex,
} from '../helper/egdesk-browser-reflex.mjs'
import { decisionThresholds } from '../helper/egdesk-decision-questions.mjs'
import { pageStateAnswers } from '../helper/egdesk-browser-page-state.fixture.mjs'

function choice(value, prob = 0.99) {
  return { type: 'choice', choice: value, confidence: prob, probabilities: [{ value, probability: prob }] }
}

test('RX-03a: aborting during observe rejection returns aborted instead of escalated observe_failed', async () => {
  const controller = new AbortController()
  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Open page',
    signal: controller.signal,
    client: { decide: async () => { throw new Error('must not decide') } },
    callTool: async tool => {
      if (tool === 'egdesk_browser_observe') {
        controller.abort()
        throw Object.assign(new Error('run ended'), { code: 'BROWSER_RUN_ENDED' })
      }
      throw new Error(`unexpected ${tool}`)
    },
  })
  assert.equal(result.outcome, 'aborted')
})

test('RX-03b: aborting during navigate rejection does not invoke post-abort wait/observe landed calls and returns aborted', async () => {
  const controller = new AbortController()
  const toolsCalled = []
  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') answers[q.name] = choice('none', 0.99)
        else if (q.name === 'next_step') answers[q.name] = choice('[L1] Docs', 0.99)
        else if (!answers[q.name]) answers[q.name] = { type: 'predicate', probability: 0.01 }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Open Docs',
    signal: controller.signal,
    maxSteps: 2,
    client,
    callTool: async tool => {
      toolsCalled.push(tool)
      if (tool === 'egdesk_browser_observe') {
        return {
          observationId: 'obs-1',
          snapshot: {
            url: 'https://example.test/',
            documentId: 'doc-1',
            revision: 1,
            readyState: 'complete',
            text: ['Home'],
            interactiveElements: [{ ref: 'l1', role: 'link', tag: 'a', label: 'Docs', href: 'https://example.test/docs', value: '', disabled: false }],
          },
        }
      }
      if (tool === 'egdesk_browser_navigate') {
        controller.abort()
        throw Object.assign(new Error('run cancelled'), { code: 'BROWSER_RUN_ENDED' })
      }
      throw new Error(`post-abort tool called: ${tool}`)
    },
  })

  assert.equal(result.outcome, 'aborted')
  assert.deepEqual(toolsCalled, ['egdesk_browser_observe', 'egdesk_browser_navigate'], 'must not call wait or observe after abort')
})

test('RX-03c: aborting during fill rejection returns aborted instead of escalated tool_failed', async () => {
  const controller = new AbortController()
  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') answers[q.name] = choice('none', 0.99)
        else if (q.name.startsWith('field_')) answers[q.name] = choice('[F1] Name', 0.99)
        else if (!answers[q.name]) answers[q.name] = { type: 'predicate', probability: 0.01 }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Fill Name',
    values: { name: 'Alice' },
    valuesFirst: true,
    signal: controller.signal,
    maxSteps: 2,
    client,
    callTool: async tool => {
      if (tool === 'egdesk_browser_observe') {
        return {
          observationId: 'obs-1',
          snapshot: {
            url: 'https://example.test/',
            documentId: 'doc-1',
            revision: 1,
            readyState: 'complete',
            text: ['Form'],
            interactiveElements: [{ ref: 'f1', role: 'textbox', tag: 'input', label: 'Name', href: '', value: '', disabled: false }],
          },
        }
      }
      if (tool === 'egdesk_browser_fill') {
        controller.abort()
        throw Object.assign(new Error('cancelled'), { code: 'BROWSER_RUN_ENDED' })
      }
      throw new Error(`unexpected ${tool}`)
    },
  })

  assert.equal(result.outcome, 'aborted')
})

test('RX-03d: buildReflexCandidates tolerates null entries in select element.options and fails closed on non-array choice.regionLabels', () => {
  const validRegionSnap = {
    url: 'https://example.test/order',
    documentId: 'doc-1',
    revision: 1,
    readyState: 'complete',
    text: ['Options'],
    interactiveElements: [
      {
        ref: 's1',
        role: 'combobox',
        tag: 'select',
        label: 'Size',
        value: 'sm',
        selectedLabel: 'Small',
        disabled: false,
        choice: { inForm: true, multiple: false, truncated: false, regionLabels: [] },
        options: [null, { label: 'Small', value: 'sm', disabled: false }, { label: 'Large', value: 'lg', disabled: false }],
      },
    ],
  }
  const built = buildReflexCandidates(validRegionSnap)
  assert.equal(built.options.length, 1)
  assert.equal(built.options[0].item.desired, 'lg')

  const badRegionSnap = {
    ...validRegionSnap,
    interactiveElements: [{
      ...validRegionSnap.interactiveElements[0],
      choice: { inForm: true, multiple: false, truncated: false, regionLabels: 'not-an-array' },
    }],
  }
  const gated = buildReflexCandidates(badRegionSnap)
  assert.equal(gated.options.length, 0)
  assert.equal(gated.excluded.gated, 1)
})

test('RX-03e: mapValuesToFields tolerates missing answers or non-array probabilities without crashing', async () => {
  const snapshot = { url: 'https://example.test/', text: ['Form'] }
  const fieldOptions = [{ value: '[F1] Name', item: { kind: 'fill', element: { ref: 'f1', label: 'Name' } } }]

  const missingAnswers = await mapValuesToFields({
    keys: ['name'],
    fieldOptions,
    snapshot,
    client: { decide: async () => ({ answers: null, usage: null }) },
    thresholds: decisionThresholds(),
  })
  assert.equal(missingAnswers.assigned.size, 0)
  assert.deepEqual(missingAnswers.unmatched, ['name'])

  const badProbs = await mapValuesToFields({
    keys: ['name'],
    fieldOptions,
    snapshot,
    client: { decide: async () => ({ answers: { field_0: { type: 'choice', probabilities: null } }, usage: null }) },
    thresholds: decisionThresholds(),
  })
  assert.equal(badProbs.assigned.size, 0)
  assert.deepEqual(badProbs.unmatched, ['name'])
})
