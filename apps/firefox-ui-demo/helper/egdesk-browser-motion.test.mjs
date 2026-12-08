import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runBrowserReflex } from './egdesk-browser-reflex.mjs'
import { codeEntryCard, readBrowserEntry } from './egdesk-browser-task.mjs'
import { BROWSER_MOTION_OPTIONS, BROWSER_MOTION_QUESTION, askRequestedMotion } from './egdesk-browser-motion.mjs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { pageStateAnswers } from './egdesk-browser-page-state.fixture.mjs'

const base = 'https://example.com/'
const motionChoice = (value, confidence = 0.99, runnerUp = 0.01) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [
    { value, probability: confidence },
    { value: value === 'none' ? 'down' : 'none', probability: runnerUp },
  ],
})

async function exercise(goal, { motion, read, target = base, state = 'content' }) {
  const calls = [], requests = []
  let i = 0
  const out = await runBrowserReflex({
    goal,
    cardId: 'card',
    client: {
      async decide(r) {
        requests.push(r)
        if (r.questions.some(q => q.name === 'browser_requested_motion')) {
          assert.equal(r.questions.length, 1)
          assert.equal(r.questions[0].choices[0].value, 'none')
          return { latencyMs: 1, answers: { browser_requested_motion: motionChoice(motion ?? 'none') } }
        }
        const v = 'move_' + motion
        assert.ok(r.questions.find(q => q.name === 'next_step').choices.some(o => o.value === v))
        return {
          latencyMs: 1,
          answers: {
            ...pageStateAnswers(state, 0.99),
            goal_met: { type: 'predicate', probability: 1 },
            next_step: { type: 'choice', choice: v, confidence: 0.99, probabilities: [{ value: v, probability: 0.99 }, { value: 'blocked', probability: 0.01 }] },
          },
        }
      },
    },
    callTool: async (tool, args) => {
      calls.push({ tool, args })
      if (tool === 'egdesk_browser_history') return { status: 'history-dispatched', dispatchReceipt: { targetUrl: target } }
      if (tool === 'egdesk_browser_observe') {
        const snapshot = { url: base, revision: i + 1, documentId: 'doc', interactiveElements: [], ...read(i++) }
        return { observationId: 'obs' + i, snapshot }
      }
      assert.equal(tool, 'egdesk_browser_scroll')
      return { status: 'postcondition-observed' }
    },
  })
  return { out, calls, requests }
}

test('zero natural-language motion/scroll regexes in motion and task entry modules; safe none default first', async () => {
  const motionSrc = await readFile(new URL('./egdesk-browser-motion.mjs', import.meta.url), 'utf8')
  const taskSrc = await readFile(new URL('./egdesk-browser-task.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(motionSrc, /\brequestedMotion\b/)
  assert.doesNotMatch(motionSrc, /\/[^/\n]*(?:뒤로|앞으로|맨아래|맨위|내려|올려|go back|go forward|scroll)[^/\n]*\//i)
  assert.doesNotMatch(motionSrc, /new\s+RegExp/)
  assert.doesNotMatch(taskSrc, /\brequestedMotion\b/)
  assert.equal(typeof BROWSER_MOTION_QUESTION, 'string')
  assert.ok(BROWSER_MOTION_QUESTION.length > 20)
  assert.deepEqual(BROWSER_MOTION_OPTIONS.map(o => o.value), ['none', 'back', 'forward', 'top', 'bottom', 'up', 'down'])
})

test('askRequestedMotion uses browser_requested_motion choice question and safely returns null on none, unconfigured, uncertain, or rejected', async () => {
  for (const dir of ['back', 'forward', 'top', 'bottom', 'up', 'down']) {
    const seen = []
    const client = {
      async decide(req) {
        seen.push(req)
        return { answers: { browser_requested_motion: motionChoice(dir, 0.92, 0.05) } }
      },
    }
    assert.equal(await askRequestedMotion({ goal: 'standalone ' + dir, client }), dir)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].questions[0].name, 'browser_requested_motion')
    assert.equal(seen[0].questions[0].choices[0].value, 'none')
  }
  // Accepted none (quoted examples, negations, multi-step tasks) -> null
  for (const g of ['뒤로 가지 말아줘', '뒤로 가줘 영어로 어떻게 말해?', '맨 아래까지 내려줘 그리고 링크 열어줘']) {
    const client = { async decide() { return { answers: { browser_requested_motion: motionChoice('none', 0.96, 0.02) } } } }
    assert.equal(await askRequestedMotion({ goal: g, client }), null)
  }
  // Unconfigured client, empty goal, aborted signal -> null without calling decide
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: null }), null)
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: undefined }), null)
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: {} }), null)
  let called = 0
  const spy = { async decide() { called++; return { answers: { browser_requested_motion: motionChoice('back') } } } }
  assert.equal(await askRequestedMotion({ goal: '   ', client: spy }), null)
  const ac = new AbortController(); ac.abort()
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: spy, signal: ac.signal }), null)
  assert.equal(called, 0)
  // Uncertain (low confidence, thin margin, tie, invalid value, missing answer) -> null
  for (const ans of [
    motionChoice('back', 0.6, 0.1),
    motionChoice('back', 0.8, 0.7),
    { type: 'choice', choice: 'back', confidence: 0.5, probabilities: [{ value: 'back', probability: 0.5 }, { value: 'none', probability: 0.5 }] },
    motionChoice('sideways', 0.99, 0.01),
    null,
  ]) {
    const client = { async decide() { return { answers: ans ? { browser_requested_motion: ans } : {} } } }
    assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client }), null)
  }
  // Rejected / throwing decision client -> safe null fallback
  for (const err of [new DecisionError('no_credit', 'no credit'), new Error('network down')]) {
    const client = { async decide() { throw err } }
    assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client }), null)
  }
})

test('Z-DM-1 hardening: prompt clarifies pure negations vs contrastive single motion, polite indirect requests, and excludes in-page button/pagination clicks within 5b1e08ab byte budget', () => {
  assert.match(BROWSER_MOTION_QUESTION, /polite indirect/i)
  assert.match(BROWSER_MOTION_QUESTION, /contrastive replacement/i)
  assert.match(BROWSER_MOTION_QUESTION, /pure negation without replacement/i)
  assert.match(BROWSER_MOTION_QUESTION, /in-page "Back"\/"Next"\/"Top" button\/pagination click/i)
  assert.match(BROWSER_MOTION_QUESTION, /quote, wording\/meta, multi-step task, form, search, read/i)
  const byValue = Object.fromEntries(BROWSER_MOTION_OPTIONS.map(o => [o.value, o.description]))
  assert.match(byValue.none, /pure negation/i)
  assert.match(byValue.none, /in-page button\/pagination/i)
  assert.match(byValue.none, /quote, meta, task, form, search, read/i)
  assert.match(byValue.back, /not in-page Back/i)
  assert.match(byValue.forward, /not in-page Next\/Forward/i)
  assert.match(byValue.up, /partway \(not top\)/i)
  assert.match(byValue.down, /partway \(not bottom\)/i)
  const promptBytes = Buffer.byteLength(BROWSER_MOTION_QUESTION + BROWSER_MOTION_OPTIONS.map(o => o.description).join(''), 'utf8')
  assert.ok(promptBytes <= 572, `motion prompt bytes ${promptBytes} must stay <= 5b1e08ab baseline (572)`)
})

test('Z-DM-1 hardening: askRequestedMotion forwards authorizeDispatch/timeoutMs, enforces threshold boundaries, compacts >500-char goal, and handles non-string goal, refusal, and in-flight abort', async () => {
  // Non-string goals -> null without calling decide
  let calls = 0
  const spy = { async decide() { calls++; return { answers: { browser_requested_motion: motionChoice('back') } } } }
  for (const badGoal of [null, undefined, 123, {}, ['뒤로']]) {
    assert.equal(await askRequestedMotion({ goal: badGoal, client: spy }), null)
  }
  assert.equal(calls, 0)

  // authorizeDispatch + timeoutMs forwarding and >500-char goal truncation
  const seen = []
  const authFn = () => true
  const okClient = {
    async decide(req) {
      seen.push(req)
      return { answers: { browser_requested_motion: motionChoice('down', 0.9, 0.05) } }
    },
  }
  const longGoal = '조금 내려줘 ' + '가'.repeat(600)
  assert.equal(await askRequestedMotion({ goal: longGoal, client: okClient, timeoutMs: 2500, authorizeDispatch: authFn }), 'down')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].timeoutMs, 2500)
  assert.equal(seen[0].authorizeDispatch, authFn)
  const sentGoal = seen[0].input[1].content.slice('Request: '.length)
  assert.equal(sentGoal.length, 500)
  assert.ok(sentGoal.endsWith('…'))

  // authorizeDispatch denied -> DecisionError('evidence_unavailable') caught -> null
  const deniedClient = {
    async decide(req) {
      assert.equal(req.authorizeDispatch, authFn)
      throw new DecisionError('evidence_unavailable', 'denied')
    },
  }
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: deniedClient, authorizeDispatch: authFn }), null)

  // Refusal answer -> null
  const refusalClient = { async decide() { return { answers: { browser_requested_motion: { type: 'refusal' } } } } }
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: refusalClient }), null)

  // Threshold boundaries: default confidence 0.75 / margin 0.20 and custom override
  const withAns = (conf, runnerUp) => ({ async decide() { return { answers: { browser_requested_motion: motionChoice('top', conf, runnerUp) } } } })
  assert.equal(await askRequestedMotion({ goal: '맨 위로', client: withAns(0.75, 0.25) }), 'top')
  assert.equal(await askRequestedMotion({ goal: '맨 위로', client: withAns(0.749, 0.25) }), null)
  assert.equal(await askRequestedMotion({ goal: '맨 위로', client: withAns(0.80, 0.60) }), 'top')
  assert.equal(await askRequestedMotion({ goal: '맨 위로', client: withAns(0.80, 0.601) }), null)
  assert.equal(await askRequestedMotion({ goal: '맨 위로', client: withAns(0.70, 0.20), thresholds: { choice: 0.70, margin: 0.15 } }), 'top')

  // In-flight signal abort rejects -> safely returns null
  const ac = new AbortController()
  const abortClient = {
    async decide({ signal }) {
      ac.abort()
      if (signal?.aborted) throw new DecisionError('aborted', 'cancelled')
      return { answers: { browser_requested_motion: motionChoice('back') } }
    },
  }
  assert.equal(await askRequestedMotion({ goal: '뒤로 가줘', client: abortClient, signal: ac.signal }), null)
})

test('single granted card entry relies on decision model predicates, not regex codeEntryCard shortcut', () => {
  const cards = [{ cardId: 'card', host: 'example.com' }]
  assert.equal(codeEntryCard('뒤로 가줘', cards), null)
  assert.equal(codeEntryCard('뒤로 가줘', [...cards, ...cards]), null)
  assert.equal(readBrowserEntry({ browser_entry: { type: 'predicate', probability: 0.99 }, browser_entry_answer: { type: 'predicate', probability: 0.01 }, browser_entry_card_0: { type: 'predicate', probability: 0.5 } }, cards).cardId, 'card')
  assert.equal(readBrowserEntry({ browser_entry: { type: 'predicate', probability: 0.99 }, browser_entry_answer: { type: 'predicate', probability: 0.01 }, browser_entry_card_0: { type: 'predicate', probability: 0.5 }, browser_entry_card_1: { type: 'predicate', probability: 0.5 } }, [...cards, { cardId: 'card2', host: 'other.com' }]).kind, 'ask_user')
})

for (const [goal, dir] of [['뒤로 가줘', 'back'], ['앞으로 가줘', 'forward']]) test(goal + ' verifies expected card history URL', async () => {
  const { out, calls, requests } = await exercise(goal, { motion: dir, read: i => ({ url: i ? base : base + 'checkboxes' }) })
  assert.equal(out.outcome, 'done')
  assert.equal(out.observationId, 'obs2')
  assert.equal(out.url, base)
  assert.equal(requests.filter(r => r.questions.some(q => q.name === 'browser_requested_motion')).length, 1)
  assert.deepEqual(calls.map(c => c.tool), ['egdesk_browser_observe', 'egdesk_browser_history', 'egdesk_browser_observe'])
  assert.equal(calls[1].args.action, dir)
})

test('a changed but wrong history URL never proves the move', async () => {
  const { out, calls } = await exercise('뒤로 가줘', { motion: 'back', read: i => ({ url: base + (i ? 'unexpected' : 'checkboxes') }) })
  assert.equal(out.code, 'BROWSER_ACTION_UNVERIFIED')
  assert.equal(calls.filter(c => c.tool.endsWith('history')).length, 1)
})

for (const [goal, dir, before, after] of [['이 문서 맨 아래까지 내려줘', 'bottom', 0, 12900], ['맨 위로 올려줘', 'top', 12900, 0], ['조금 내려줘', 'down', 20, 740], ['한 화면 올려줘', 'up', 880, 160]]) test(goal + ' one guarded motion and fresh coordinates', async () => {
  const { out, calls, requests } = await exercise(goal, { motion: dir, read: i => ({ scroll: { y: i ? after : before, maxY: 12900 } }) })
  assert.equal(out.outcome, 'done')
  assert.equal(out.observationId, 'obs2')
  assert.equal(requests.length, 2)
  assert.equal(requests[0].questions[0].name, 'browser_requested_motion')
  assert.equal(requests[1].questions[0].name, 'next_step')
  assert.deepEqual(calls[1].args, { cardId: 'card', observationId: 'obs1', expectedRevision: 1, direction: dir, amount: 'page' })
  assert.equal(calls.length, 3)
})

test('bottom already reached: no dispatched action; no more model steps', async () => {
  const { out, calls } = await exercise('끝까지 내려줘', { motion: 'bottom', read: () => ({ scroll: { y: 12900, maxY: 12900 } }) })
  assert.equal(out.outcome, 'done')
  assert.equal(calls.length, 1)
})

test('append-on-scroll gives up with a closed reason after three fresh guarded moves', async () => {
  const { out, calls, requests } = await exercise('끝까지 내려줘', { motion: 'bottom', read: i => ({ scroll: { y: i * 1000, maxY: (i + 1) * 1000 } }) })
  assert.equal(out.reason, 'step_limit')
  assert.deepEqual(calls.filter(c => c.tool.endsWith('scroll')).map(c => c.args.observationId), ['obs1', 'obs2', 'obs3'])
  assert.equal(requests.filter(r => r.questions.some(q => q.name === 'browser_requested_motion')).length, 1)
})

test('no coordinates or a replacement document cannot satisfy a scroll goal', async () => {
  for (const read of [() => ({}), i => ({ documentId: 'doc' + i, scroll: { y: i * 100, maxY: 100 } })]) {
    const { out } = await exercise('끝까지 내려줘', { motion: 'bottom', read })
    assert.equal(out.code, 'BROWSER_ACTION_UNVERIFIED')
  }
})

test('sensitive page state wins over a motion choice and even a high goal_met', async () => {
  const { out, calls } = await exercise('뒤로 가줘', { motion: 'back', state: 'two_factor_required', read: () => ({}) })
  assert.equal(out.outcome, 'handoff')
  assert.equal(calls.length, 1)
})

test('when motion classification is none, uncertain, or fails, runBrowserReflex falls back to normal loop and asks motion only once across multi-step turn', async () => {
  for (const mode of ['none', 'uncertain', 'throw']) {
    let obs = 0
    const motionCalls = [], stepCalls = []
    const out = await runBrowserReflex({
      goal: '보고서 열어줘',
      cardId: 'card',
      client: {
        async decide(r) {
          if (r.questions.some(q => q.name === 'browser_requested_motion')) {
            motionCalls.push(r)
            if (mode === 'throw') throw new DecisionError('unreachable', 'down')
            return { latencyMs: 1, answers: { browser_requested_motion: mode === 'none' ? motionChoice('none') : motionChoice('down', 0.5, 0.45) } }
          }
          stepCalls.push(r)
          const choices = r.questions.find(q => q.name === 'next_step').choices.map(c => c.value)
          assert.ok(!choices.some(v => v.startsWith('move_')), 'normal reflex choices on fallback')
          const onNext = stepCalls.length >= 2
          const pick = onNext ? 'goal_met' : '[L1] 보고서'
          return {
            latencyMs: 1,
            answers: {
              ...pageStateAnswers('content', 0.99),
              goal_met: { type: 'predicate', probability: onNext ? 0.99 : 0.01 },
              next_step: { type: 'choice', choice: pick, confidence: 0.99, probabilities: [{ value: pick, probability: 0.99 }, { value: 'blocked', probability: 0.01 }] },
            },
          }
        },
      },
      callTool: async tool => {
        if (tool === 'egdesk_browser_observe') {
          obs++
          const next = obs >= 2
          return {
            observationId: 'obs' + obs,
            snapshot: {
              url: next ? base + 'report' : base,
              revision: obs,
              documentId: next ? 'doc2' : 'doc1',
              interactiveElements: next ? [] : [{ ref: 'l1', role: 'link', tag: 'a', label: '보고서', href: base + 'report', disabled: false }],
            },
          }
        }
        return { status: 'dispatched' }
      },
    })
    assert.equal(out.outcome, 'done', mode)
    assert.equal(motionCalls.length, 1, mode + ': motion asked once per turn')
    assert.equal(stepCalls.length, 2, mode + ': normal multi-step reflex proceeded')
  }
})

test('resumeState caches resolved motion for the same goal and re-queries when goal changes', async () => {
  const motionGoals = []
  let obs = 0
  const client = {
    async decide(r) {
      if (r.questions.some(q => q.name === 'browser_requested_motion')) {
        const text = r.input[1].content
        motionGoals.push(text)
        return { latencyMs: 1, answers: { browser_requested_motion: motionChoice(text.includes('맨 위로') ? 'top' : 'none') } }
      }
      const nextQ = r.questions.find(q => q.name === 'next_step')
      const pick = nextQ.choices.some(c => c.value === 'move_top') ? 'move_top' : 'needs_user_context'
      return {
        latencyMs: 1,
        answers: {
          ...pageStateAnswers('content', 0.99),
          goal_met: { type: 'predicate', probability: 0.01 },
          next_step: { type: 'choice', choice: pick, confidence: 0.99, probabilities: [{ value: pick, probability: 0.99 }, { value: 'blocked', probability: 0.01 }] },
        },
      }
    },
  }
  const callTool = async tool => {
    if (tool === 'egdesk_browser_observe') {
      obs++
      return {
        observationId: 'obs' + obs,
        snapshot: {
          url: base,
          revision: obs,
          documentId: 'doc1',
          scroll: { y: 0, maxY: 1000 },
          interactiveElements: [{ ref: 'l1', role: 'link', tag: 'a', label: '보고서', href: base + 'report', disabled: false }],
        },
      }
    }
    return { status: 'postcondition-observed' }
  }
  const first = await runBrowserReflex({ goal: '보고서 열어줘', cardId: 'card', client, callTool })
  assert.equal(first.outcome, 'needs_user_context')
  assert.deepEqual(first.state.motion, { goal: '보고서 열어줘', value: null })
  assert.equal(motionGoals.length, 1)

  // Resuming the same goal reuses cached motion without an extra browser_requested_motion call
  const resumed = await runBrowserReflex({ goal: '보고서 열어줘', cardId: 'card', client, callTool, resumeState: first.state })
  assert.equal(resumed.outcome, 'needs_user_context')
  assert.equal(motionGoals.length, 1)

  // Changing the goal re-queries askRequestedMotion for the new goal
  const changed = await runBrowserReflex({ goal: '맨 위로', cardId: 'card', client, callTool, resumeState: first.state })
  assert.equal(changed.outcome, 'done')
  assert.equal(motionGoals.length, 2)
  assert.match(motionGoals[1], /맨 위로/)
})

// Exercise the chrome handler with its own closure dependencies, without starting Firefox.
test('chrome checks the card history target before dispatch, retains the redirect guard, and receipts only the permitted target', async () => {
  const js = await readFile(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const fn = js.split('const browserToolHistory = ')[1].split('\n    };')[0] + '\n    }'
  const log = []
  const targetUrl = 'https://other.test/private'
  const ctx = { assertBrowserToolBinding() {}, assertGuardedDocumentCurrent() {}, browserState: { history: [targetUrl, base], historyIndex: 1 }, showAgentActivity() {}, goBrowserBack() { log.push('back'); return true }, setAgentNavigationGuard() { log.push('guard') } }
  const handler = Function(...Object.keys(ctx), 'return ' + fn)(...Object.values(ctx))
  for (const permitted of [false, true]) {
    const run = handler({}, 'back', { url: base }, { allowed: (to, from) => { assert.equal(to, targetUrl); assert.equal(from, base); return { allowed: permitted } } })
    if (permitted) { assert.equal((await run).dispatchReceipt.targetUrl, targetUrl); assert.deepEqual(log, ['back', 'guard']) }
    else { await assert.rejects(run); assert.deepEqual(log, []) }
  }
})
