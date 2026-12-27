import test from 'node:test'
import assert from 'node:assert/strict'
import { runBrowserReflex } from '../helper/egdesk-browser-reflex.mjs'
import { pageStateAnswers } from '../helper/egdesk-browser-page-state.fixture.mjs'

function choice(value, prob = 0.99) {
  return { type: 'choice', choice: value, confidence: prob, probabilities: [{ value, probability: prob }] }
}

test('RX-01a: filling ref el_1 on doc-1 must not block filling ref el_1 on doc-2 in a multi-page flow', async () => {
  let page = 1
  const filled = []
  const pages = {
    1: () => ({
      url: 'https://example.test/step1',
      documentId: 'doc-1',
      revision: 1,
      readyState: 'complete',
      text: ['Step 1: enter name'],
      interactiveElements: [
        { ref: 'el_1', role: 'textbox', tag: 'input', label: 'Name', href: '', value: filled.find(f => f.doc === 'doc-1')?.text ?? '', disabled: false },
        { ref: 'el_2', role: 'link', tag: 'a', label: 'Next', href: 'https://example.test/step2', value: '', disabled: false },
      ],
    }),
    2: () => ({
      url: 'https://example.test/step2',
      documentId: 'doc-2',
      revision: 1,
      readyState: 'complete',
      text: ['Step 2: enter email'],
      interactiveElements: [
        { ref: 'el_1', role: 'textbox', tag: 'input', label: 'Email', href: '', value: filled.find(f => f.doc === 'doc-2')?.text ?? '', disabled: false },
      ],
    }),
  }

  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') {
          answers[q.name] = choice('none', 0.99)
          continue
        }
        if (q.name.startsWith('field_')) {
          const wantName = q.instructions.includes('"name"')
          const match = q.choices.find(c => (wantName ? c.value.includes('Name') : c.value.includes('Email')))
          answers[q.name] = choice(match ? match.value : 'no matching field', 0.99)
          continue
        }
        if (q.name === 'goal_met') {
          const done = page === 2 && filled.some(f => f.doc === 'doc-2')
          answers[q.name] = { type: 'predicate', probability: done ? 0.99 : 0.01 }
          continue
        }
        if (q.name === 'next_step') {
          const nextLink = q.choices.find(c => c.value.includes('Next'))
          answers[q.name] = choice(nextLink ? nextLink.value : 'goal_met', 0.99)
          continue
        }
        if (!answers[q.name]) answers[q.name] = { type: 'predicate', probability: 0.01 }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const callTool = async (tool, args) => {
    if (tool === 'egdesk_browser_observe') {
      const snap = pages[page]()
      return { observationId: `obs-${page}-${filled.length}`, snapshot: snap }
    }
    if (tool === 'egdesk_browser_fill') {
      filled.push({ doc: pages[page]().documentId, ref: args.ref, text: args.text })
      return { status: 'postcondition-observed' }
    }
    if (tool === 'egdesk_browser_navigate') {
      page = 2
      return { status: 'postcondition-observed' }
    }
    if (tool === 'egdesk_browser_wait') return { status: 'wait-condition-met' }
    throw new Error(`unexpected tool ${tool}`)
  }

  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Fill name on step 1 then go to step 2 and fill email',
    values: { name: 'Alice', email: 'alice\x40example.test' },
    valuesFirst: true,
    maxSteps: 6,
    callTool,
    client,
  })

  assert.equal(result.outcome, 'done')
  assert.deepEqual(
    filled,
    [
      { doc: 'doc-1', ref: 'el_1', text: 'Alice' },
      { doc: 'doc-2', ref: 'el_1', text: 'alice\x40example.test' },
    ],
    'el_1 on doc-2 must be filled even though el_1 was already filled on doc-1'
  )
})

test('RX-01b: ref refused before input and retargeted via actThroughChange is freed for a remaining value', async () => {
  let fillAttempts = 0
  let shifted = false
  const filled = []

  const snapshotNow = () => ({
    url: 'https://example.test/form',
    documentId: 'doc-shift',
    revision: shifted ? 2 : 1,
    readyState: 'complete',
    text: ['Form'],
    interactiveElements: shifted
      ? [
          { ref: 'el_1', role: 'textbox', tag: 'input', label: 'Last Name', href: '', value: filled.find(f => f.ref === 'el_1')?.text ?? '', disabled: false },
          { ref: 'el_2', role: 'textbox', tag: 'input', label: 'First Name', href: '', value: filled.find(f => f.ref === 'el_2')?.text ?? '', disabled: false },
        ]
      : [
          { ref: 'el_1', role: 'textbox', tag: 'input', label: 'First Name', href: '', value: '', disabled: false },
          { ref: 'el_2', role: 'textbox', tag: 'input', label: 'Last Name', href: '', value: '', disabled: false },
        ],
  })

  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') {
          answers[q.name] = choice('none', 0.99)
          continue
        }
        if (q.name.startsWith('field_')) {
          const wantFirst = q.instructions.includes('"first"')
          const match = q.choices.find(c => (wantFirst ? c.value.includes('First Name') : c.value.includes('Last Name')))
          answers[q.name] = choice(match ? match.value : 'no matching field', 0.99)
          continue
        }
        if (q.name === 'goal_met') {
          answers[q.name] = { type: 'predicate', probability: filled.length === 2 ? 0.99 : 0.01 }
          continue
        }
        if (q.name === 'next_step') {
          const firstField = q.choices.find(c => c.value.includes('First Name'))
          answers[q.name] = choice(filled.length === 0 && firstField ? firstField.value : 'goal_met', 0.99)
          continue
        }
        if (!answers[q.name]) answers[q.name] = { type: 'predicate', probability: 0.01 }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const callTool = async (tool, args) => {
    if (tool === 'egdesk_browser_observe') {
      const snap = snapshotNow()
      return { observationId: `obs-${snap.revision}-${fillAttempts}`, snapshot: snap }
    }
    if (tool === 'egdesk_browser_fill') {
      fillAttempts++
      if (fillAttempts === 1) {
        shifted = true
        throw Object.assign(new Error('target changed'), { code: 'BROWSER_OBSERVATION_STALE', staleBy: 'target', targetBy: 'label' })
      }
      filled.push({ ref: args.ref, text: args.text })
      return { status: 'postcondition-observed' }
    }
    throw new Error(`unexpected tool ${tool}`)
  }

  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Fill first and last name',
    values: { first: 'Min', last: 'Cha' },
    valuesFirst: true,
    maxSteps: 5,
    callTool,
    client,
    isDecisionCurrent: () => true,
  })

  assert.equal(result.outcome, 'done')
  assert.deepEqual(
    filled,
    [
      { ref: 'el_2', text: 'Min' },
      { ref: 'el_1', text: 'Cha' },
    ],
    'el_1 was never typed before retargeting to el_2, so last name must be allowed to fill el_1'
  )
})
