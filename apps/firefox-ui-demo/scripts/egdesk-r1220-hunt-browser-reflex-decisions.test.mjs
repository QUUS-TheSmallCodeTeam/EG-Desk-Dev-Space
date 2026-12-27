import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildReflexCandidates,
  decideReflexStep,
  runBrowserReflex,
} from '../helper/egdesk-browser-reflex.mjs'
import { sameSiteNavigation } from '../helper/egdesk-browser-tool-runtime.mjs'
import { decisionThresholds } from '../helper/egdesk-decision-questions.mjs'
import { pageStateAnswers } from '../helper/egdesk-browser-page-state.fixture.mjs'

function choice(value, prob = 0.99) {
  return { type: 'choice', choice: value, confidence: prob, probabilities: [{ value, probability: prob }] }
}

test('RX-02a: crowded page (>20 options) where next_step=press_other, step_press=POST submit, and post_requested=yes must agree and act', async () => {
  const links = Array.from({ length: 19 }, (_, i) => ({
    ref: `l_${i + 1}`,
    role: 'link',
    tag: 'a',
    label: `Section ${i + 1}`,
    href: `https://example.test/s/${i + 1}`,
    value: '',
    disabled: false,
  }))
  const snapshot = {
    url: 'https://example.test/request',
    documentId: 'doc-crowded',
    revision: 1,
    readyState: 'complete',
    text: ['Request form'],
    interactiveElements: [
      ...links,
      { ref: 'b_help', role: 'button', tag: 'button', label: 'Show help', href: '', value: '', disabled: false },
      {
        ref: 'b_submit',
        role: 'button',
        tag: 'button',
        label: 'Send request',
        href: '',
        value: '',
        disabled: false,
        nav: {
          type: 'submit',
          sensitiveRegion: false,
          regionLabel: '',
          form: { method: 'post', sensitive: false, fields: ['text', 'submit'], submitUrl: 'https://example.test/request/submit' },
        },
      },
    ],
  }

  const built = buildReflexCandidates(snapshot, {
    askSite: true,
    authority: { layer: 'conversation' },
  })
  assert.ok(built.options.length > 20, 'must trigger crowdedStep fan-out')
  const submitOpt = built.options.find(o => o.item.postUrl)
  assert.ok(submitOpt, 'POST submit option must be built')

  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'next_step') answers[q.name] = choice('press_other', 0.95)
        else if (q.name === 'step_press') answers[q.name] = choice(submitOpt.value, 0.96)
        else if (q.name === 'step_link') answers[q.name] = choice(q.choices[0].value, 0.5)
        else if (q.name === 'post_requested') answers[q.name] = { type: 'predicate', probability: 0.97 }
        else if (q.name === 'goal_met') answers[q.name] = { type: 'predicate', probability: 0.01 }
        else if (!answers[q.name]) answers[q.name] = { type: 'predicate', probability: 0.01 }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const step = await decideReflexStep({
    goal: 'Send request now',
    snapshot,
    options: built.options,
    motion: null,
    client,
    thresholds: decisionThresholds(),
  })

  assert.equal(step.kind, 'act', 'unanimous press_other + step_press + post_requested must not falsely disagree')
  assert.equal(step.option.value, submitOpt.value)
})

test('RX-02b: askSite post-grant verification succeeds when dynamic isAllowedUrl reflects the newly allowed site', async () => {
  const allowedHosts = new Set()
  const isAllowedUrl = (href, snap) => {
    try {
      if (allowedHosts.has(new URL(href).host)) return true
    } catch { /* ignore */ }
    return sameSiteNavigation(snap?.url, href)
  }

  const targetHref = 'https://partner.test/docs'
  let currentUrl = 'https://example.test/results'
  let navCalls = 0

  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') answers[q.name] = choice('none', 0.99)
        else if (q.name === 'next_step') {
          const link = q.choices.find(c => c.value.includes('Partner Docs'))
          answers[q.name] = choice(link ? link.value : 'goal_met', 0.99)
        } else if (q.name === 'goal_met') {
          answers[q.name] = { type: 'predicate', probability: currentUrl === targetHref ? 0.99 : 0.01 }
        } else if (q.name === 'arrival_finishes') {
          answers[q.name] = { type: 'predicate', probability: 0.99 }
        } else if (!answers[q.name]) {
          answers[q.name] = { type: 'predicate', probability: 0.01 }
        }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const callTool = async (tool, args) => {
    if (tool === 'egdesk_browser_observe') {
      return {
        observationId: `obs-${navCalls}-${allowedHosts.size}`,
        snapshot: {
          url: currentUrl,
          documentId: currentUrl,
          revision: 1,
          readyState: 'complete',
          text: [currentUrl === targetHref ? 'Partner Docs Content' : 'Results'],
          interactiveElements: currentUrl === targetHref
            ? []
            : [{ ref: 'a1', role: 'link', tag: 'a', label: 'Partner Docs', href: targetHref, value: '', disabled: false }],
        },
      }
    }
    if (tool === 'egdesk_browser_request_site') {
      allowedHosts.add(args.site)
      return { status: 'site-allowed' }
    }
    if (tool === 'egdesk_browser_navigate') {
      navCalls++
      currentUrl = args.url
      return { status: 'postcondition-observed' }
    }
    if (tool === 'egdesk_browser_wait') return { status: 'wait-condition-met' }
    throw new Error(`unexpected tool ${tool}`)
  }

  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Open Partner Docs',
    textComboboxes: true,
    isAllowedUrl,
    maxSteps: 4,
    callTool,
    client,
  })

  assert.equal(result.outcome, 'done', 'newly granted site reflected in isAllowedUrl must not trigger false BROWSER_OBSERVATION_STALE')
  assert.equal(navCalls, 1)
})

test('RX-02c: actThroughChange uses updated href from fresh observation for landed fallback and arrival check', async () => {
  let navAttempt = 0
  let updated = false
  let landedUrl = 'https://example.test/start'

  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') answers[q.name] = choice('none', 0.99)
        else if (q.name === 'next_step') {
          const link = q.choices.find(c => c.value.includes('Article'))
          answers[q.name] = choice(link ? link.value : 'goal_met', 0.99)
        } else if (q.name === 'goal_met') {
          answers[q.name] = { type: 'predicate', probability: 0.01 }
        } else if (q.name === 'arrival_finishes') {
          answers[q.name] = { type: 'predicate', probability: 0.99 }
        } else if (!answers[q.name]) {
          answers[q.name] = { type: 'predicate', probability: 0.01 }
        }
      }
      return { answers, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, latencyMs: 5 }
    },
  }

  const callTool = async (tool, args) => {
    if (tool === 'egdesk_browser_observe') {
      if (landedUrl !== 'https://example.test/start') {
        return {
          observationId: 'obs-landed',
          snapshot: {
            url: landedUrl,
            documentId: 'doc-landed',
            revision: 1,
            readyState: 'complete',
            text: ['New Article'],
            interactiveElements: [],
          },
        }
      }
      return {
        observationId: `obs-${updated ? 2 : 1}`,
        snapshot: {
          url: 'https://example.test/start',
          documentId: 'doc-start',
          revision: updated ? 2 : 1,
          readyState: 'complete',
          text: ['Home'],
          interactiveElements: [
            {
              ref: 'a1',
              role: 'link',
              tag: 'a',
              label: 'Article',
              href: updated ? 'https://example.test/new-article' : 'https://example.test/old-article',
              value: '',
              disabled: false,
            },
          ],
        },
      }
    }
    if (tool === 'egdesk_browser_navigate') {
      navAttempt++
      if (navAttempt === 1) {
        updated = true
        throw Object.assign(new Error('revision moved'), { code: 'BROWSER_OBSERVATION_STALE', staleBy: 'revision' })
      }
      // Second attempt navigates to /new-article and lands cleanly at /new-article
      assert.equal(args.url, 'https://example.test/new-article')
      landedUrl = 'https://example.test/new-article'
      return { status: 'postcondition-observed' }
    }
    if (tool === 'egdesk_browser_wait') return { status: 'wait-condition-met' }
    throw new Error(`unexpected tool ${tool}`)
  }

  const result = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Open Article',
    valuesFirst: true,
    maxSteps: 3,
    callTool,
    client,
    isDecisionCurrent: () => true,
  })

  assert.equal(result.outcome, 'done', 'arrival check must match the updated URL navigated by actThroughChange, not the stale pre-change href')
  assert.equal(result.steps.at(-1).rule, 'link_arrived')
})
