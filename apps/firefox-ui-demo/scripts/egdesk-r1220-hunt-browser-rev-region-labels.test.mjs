import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildReflexCandidates,
  controlLines,
  decideReflexStep,
  readOnlyPress,
} from '../helper/egdesk-browser-reflex.mjs'
import { decisionThresholds } from '../helper/egdesk-decision-questions.mjs'
import { pageStateAnswers } from '../helper/egdesk-browser-page-state.fixture.mjs'

function makePage(interactiveElements, url = 'https://example.test/form') {
  return { url, documentId: 'doc-rev-1', revision: 1, readyState: 'complete', text: ['Form'], interactiveElements }
}

test('REV-01a: non-array choice.regionLabels (string, null, object, number, mixed array) fail closed on checkbox and select', () => {
  const badValues = ['Payment details', '결제 정보', 'not-an-array', null, 123, { 0: 'Payment' }, ['Safe', 123], [null]]
  for (const bad of badValues) {
    const checkbox = {
      ref: 'cb1',
      role: 'checkbox',
      tag: 'input',
      label: 'Newsletter',
      value: 'unchecked',
      checked: false,
      disabled: false,
      choice: { inForm: true, immediate: false, sensitiveRegion: false, regionLabels: bad },
    }
    const select = {
      ref: 'sel1',
      role: 'combobox',
      tag: 'select',
      label: 'Size',
      value: 'sm',
      selectedLabel: 'Small',
      disabled: false,
      choice: { inForm: true, multiple: false, truncated: false, regionLabels: bad },
      options: [{ label: 'Small', value: 'sm', disabled: false }, { label: 'Large', value: 'lg', disabled: false }],
    }
    const snap = makePage([checkbox, select])
    const built = buildReflexCandidates(snap)
    assert.equal(built.options.length, 0, `malformed choice.regionLabels=${JSON.stringify(bad)} must fail closed`)
    assert.equal(controlLines(snap).some(line => line.includes('Newsletter') || line.includes('Size')), false, `malformed choice.regionLabels=${JSON.stringify(bad)} must not expose choice in controlLines`)
  }
})

test('REV-01b: non-array nav.regionLabels and non-string nav.regionLabel fail closed in readOnlyPress, POST submit, and named button', () => {
  const badValues = ['Payment details', '결제 정보', null, 123, { a: 1 }, ['Summary', 123]]
  for (const bad of badValues) {
    const getBtn = {
      ref: 'b_get',
      role: 'button',
      tag: 'button',
      label: 'Search',
      value: '',
      href: '',
      disabled: false,
      nav: {
        type: 'submit',
        sensitiveRegion: false,
        regionLabel: '',
        regionLabels: bad,
        form: { method: 'get', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/search?q=1' },
      },
    }
    const postBtn = {
      ref: 'b_post',
      role: 'button',
      tag: 'button',
      label: 'Send request',
      value: '',
      href: '',
      disabled: false,
      nav: {
        type: 'submit',
        sensitiveRegion: false,
        regionLabel: '',
        regionLabels: bad,
        form: { method: 'post', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/form/submit' },
      },
    }
    const namedBtn = {
      ref: 'b_named',
      role: 'button',
      tag: 'button',
      label: 'Start',
      value: '',
      href: '',
      disabled: false,
      nav: {
        standalone: true,
        sensitiveRegion: false,
        regionLabel: '',
        regionLabels: bad,
        form: null,
      },
    }
    const snap = makePage([getBtn, postBtn, namedBtn])
    assert.equal(readOnlyPress(getBtn, snap), null, `readOnlyPress must fail closed on nav.regionLabels=${JSON.stringify(bad)}`)
    const built = buildReflexCandidates(snap, { askSite: true, authority: { layer: 'conversation' }, namedButtonRequest: 'Start 눌러줘' })
    assert.equal(built.options.some(o => o.item.postUrl), false, `POST submit must fail closed on nav.regionLabels=${JSON.stringify(bad)}`)
    assert.equal(built.options.some(o => o.item.named), false, `named button must fail closed on nav.regionLabels=${JSON.stringify(bad)}`)
  }
})

test('REV-01c: decideReflexStep box question never slices a non-array regionLabels string into its last character', async () => {
  const capturedQuestions = []
  const option = {
    value: '[C1] check Newsletter',
    description: 'reversible selection; now: unchecked',
    item: {
      kind: 'choice',
      desired: 'checked',
      element: {
        ref: 'cb1',
        role: 'checkbox',
        tag: 'input',
        label: 'Newsletter',
        value: 'unchecked',
        checked: false,
        choice: { inForm: true, regionLabels: 'Billing' },
      },
    },
  }
  const client = {
    async decide(req) {
      capturedQuestions.push(...req.questions)
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'next_step') answers[q.name] = { type: 'choice', choice: 'goal_met', confidence: 0.99, probabilities: [{ value: 'goal_met', probability: 0.99 }] }
        else if (!answers[q.name]) answers[q.name] = { type: 'predicate', probability: 0.01 }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  await decideReflexStep({
    goal: 'Check newsletter',
    snapshot: makePage([option.item.element]),
    options: [option],
    motion: null,
    client,
    thresholds: decisionThresholds(),
  })

  const boxQ = capturedQuestions.find(q => q.name === 'box_0')
  assert.ok(boxQ, 'box_0 question must be asked')
  assert.doesNotMatch(boxQ.instructions, /\(in the group "g"\)/, 'must not slice string regionLabels with .at(-1)')
})
