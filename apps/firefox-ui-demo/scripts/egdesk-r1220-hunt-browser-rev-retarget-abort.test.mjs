import test from 'node:test'
import assert from 'node:assert/strict'
import { runBrowserReflex } from '../helper/egdesk-browser-reflex.mjs'
import { pageStateAnswers } from '../helper/egdesk-browser-page-state.fixture.mjs'

function choice(value, prob = 0.99) {
  return { type: 'choice', choice: value, confidence: prob, probabilities: [{ value, probability: prob }] }
}

test('REV-02a (F1e): aborting during landed() wait must not invoke post-abort observe and must return aborted', async () => {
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
          observationId: `obs-${toolsCalled.length}`,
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
        throw Object.assign(new Error('redirect'), { code: 'BROWSER_ACTION_UNVERIFIED' })
      }
      if (tool === 'egdesk_browser_wait') {
        controller.abort()
        return { status: 'wait-condition-met' }
      }
      throw new Error(`unexpected ${tool}`)
    },
  })

  assert.equal(result.outcome, 'aborted')
  assert.deepEqual(
    toolsCalled,
    ['egdesk_browser_observe', 'egdesk_browser_navigate', 'egdesk_browser_wait'],
    'must not call egdesk_browser_observe after abort during landed() wait'
  )
})

test('REV-02b (F2e): actThroughChange retargeted href refreshes popupLoaded watcher before navigate and ignores stale old-URL popup', async () => {
  let navAttempt = 0
  let updated = false
  const watchedUrls = []
  let oldPopupFired = true
  let newPopupFired = false

  const client = {
    async decide(req) {
      const answers = { ...pageStateAnswers('content', 0.99) }
      for (const q of req.questions) {
        if (q.name === 'browser_requested_motion') answers[q.name] = choice('none', 0.99)
        else if (q.name === 'next_step') {
          const link = q.choices.find(c => c.value.includes('Article'))
          answers[q.name] = choice(link ? link.value : 'goal_met', 0.99)
        } else if (q.name === 'open_only') {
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
      assert.equal(args.url, 'https://example.test/new-article')
      // Simulate a popup event firing during the retargeted navigation for the NEW URL only when not suppressed
      return { status: 'postcondition-observed' }
    }
    if (tool === 'egdesk_browser_wait') {
      return { status: 'wait-condition-met' }
    }
    throw new Error(`unexpected ${tool}`)
  }

  // Case 1: old URL popup fired, new URL popup did NOT fire -> must NOT finish as popup_loaded
  const res1 = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Open Article',
    maxSteps: 1,
    callTool,
    client,
    isDecisionCurrent: () => true,
    watchPopupLoad: (_cardId, url) => {
      watchedUrls.push(url)
      return () => (url === 'https://example.test/old-article' ? oldPopupFired : newPopupFired)
    },
  })
  assert.deepEqual(
    watchedUrls,
    ['https://example.test/old-article', 'https://example.test/new-article'],
    'must register popup watcher for updated URL before retargeted navigate'
  )
  assert.notEqual(res1.steps[0].rule, 'popup_loaded', 'stale old-URL popup must not complete retargeted navigation')

  // Case 2: new URL popup fires during retargeted navigate -> must finish as popup_loaded
  navAttempt = 0
  updated = false
  oldPopupFired = false
  newPopupFired = false
  const watched2 = []
  const res2 = await runBrowserReflex({
    cardId: 'card-1',
    goal: 'Open Article',
    maxSteps: 1,
    callTool: async (tool, args) => {
      if (tool === 'egdesk_browser_navigate' && navAttempt === 1) {
        newPopupFired = true
      }
      return callTool(tool, args)
    },
    client,
    isDecisionCurrent: () => true,
    watchPopupLoad: (_cardId, url) => {
      watched2.push(url)
      return () => (url === 'https://example.test/new-article' ? newPopupFired : false)
    },
  })
  assert.deepEqual(watched2, ['https://example.test/old-article', 'https://example.test/new-article'])
  assert.equal(res2.outcome, 'done')
  assert.equal(res2.steps[0].rule, 'popup_loaded')
})
