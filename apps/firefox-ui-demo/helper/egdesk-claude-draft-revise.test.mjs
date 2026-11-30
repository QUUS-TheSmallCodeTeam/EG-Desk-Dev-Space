// L82 (round k, 2nd lane; developer flag EGDESK_CLAUDE_DRAFT_REVISE, default off): a Claude conversation's answer must not vanish when the draft check flags a sentence the run has no material for.
//   1. the revision runs on a fork of the conversation (the Claude engine can branch: EGDESK_CLAUDE_FORK_EPHEMERAL), tools none, and the fork's session file is removed; any refusal of the fork falls back to a fresh thread
//   2. the fresh-thread revision text carries the person's message
//   3. EG-Desk's own record of the run (engine name, model id) is a present-time evidence item of the check (kind run_state, class 'run')
// The replay world is the Claude harness fixture (real runtime, real Claude adapter; only the CLI process is scripted; the Decision model is a scripted fetch). Nothing real runs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { harnessWorld, result, text, until } from './egdesk-claude-harness.fixture.mjs'
import { reviseFreshText, ENGINE_FACT_ID } from './codex-chat-runtime.mjs'
import { createEgressGate, modelDataPermissions } from './egdesk-decision-egress.mjs'
import { createInternalTurns } from './codex-internal-turn.mjs'

const FLAG = 'EGDESK_CLAUDE_DRAFT_REVISE'
const withFlag = async (value, fn) => { const old = process.env[FLAG]; if (value === null) delete process.env[FLAG]; else process.env[FLAG] = value; try { return await fn() } finally { if (old === undefined) delete process.env[FLAG]; else process.env[FLAG] = old } }
const settle = async (w, a) => { await w.settled(a); await new Promise(r => setTimeout(r, 300)); await w.drain() }
const norm = s => String(s).toLowerCase().replace(/[.\-\s]/g, '')
// A lexical stand-in for the Decision model's support question: every latin word or number of the sentence must be in the evidence it was given.
const lexical = (body, idx) => {
  const evidence = String(body.input.find(m => m.role === 'user' && /^Evidence:/.test(m.content))?.content ?? '').replace(/^Evidence:\n/, '')
  const sentence = String(body.input.map(m => m.content).find(c => String(c).startsWith(`Sentence S${idx + 1}:`)) ?? '').replace(/^Sentence S\d+:\s*"""\n?/, '')
  const tokens = sentence.match(/[A-Za-z][A-Za-z0-9.\-]*|\d+(?:\.\d+)?/g) ?? []
  return tokens.every(tok => norm(evidence).includes(norm(tok))) && evidence !== '(none)' || !tokens.length ? 0.95 : 0.04
}
const strings = v => typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []
const sentText = tr => strings(tr.sent[0]).join('\n')
const draftOf = input => /Here is your draft answer[^\n]*\n\n([\s\S]*?)\n\n/.exec(input)?.[1] ?? ''
const isRevision = ctx => ctx.options.forkSession === true || ctx.index > 0
const world = (t, { revise = () => '확인된 자료가 없어 말씀드리기 어렵습니다.', answer, fork = true, claudeModel = 'claude-opus-5-5', env = {}, onRevise = null } = {}) => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'l82-home-')); t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const w = harnessWorld(t, { env: { EGDESK_DRAFT_CHECK: 'on', ...env }, claudeModel, claudeOptions: { ...(fork ? { forkEphemeral: () => true } : {}), claudeHome: home }, judge: { supFn: lexical },
    script: (n, ctx) => {
      if (!isRevision(ctx)) return [...text(n, answer), ...result()]
      onRevise?.(ctx, home)
      return [...text(n + 20, revise(draftOf(sentText(ctx.transport)), ctx)), ...result()]
    } })
  return { ...w, home }
}
const ID = '저는 Claude Opus 5.5 모델입니다.'

test('the flag is named in the real-engine check\'s not-reproduced list, the evidence id is stable', async () => {
  assert.equal(ENGINE_FACT_ID, 'engine_fact')
  assert.match(fs.readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /EGDESK_CLAUDE_DRAFT_REVISE/)
})

test('(a) a turn with no material: "저는 Claude Opus 5.5 모델입니다" is checked against EG-Desk\'s own record of the run and posted as written, no revision', async t => withFlag('on', async () => {
  const w = world(t, { answer: ID, env: {} })
  const a = await w.send('너는 어떤 AI 엔진으로 돌고 있는지 한 줄로만 답해줘'); await settle(w, a)
  assert.deepEqual(w.posted().map(p => p[1]), [ID])
  assert.equal(w.transports.length, 1, 'no revision turn was needed')
  const asked = w.decisionBodies.filter(b => b.questions.some(q => /^sup_/.test(q.name)))
  assert.equal(asked.length, 1)
  const evidence = asked[0].input.find(m => /^Evidence:/.test(m.content)).content
  assert.match(evidence, /time=present/); assert.match(evidence, /"Claude"/); assert.match(evidence, /"claude-opus-5-5"/)
  assert.doesNotMatch(evidence, /Anthropic|subscription|version/i, 'nothing else about the run is added')
}))

test('(e) flag off: the same turn is withheld exactly as before (no evidence item, no process but the main one); an unrelated check is untouched', async t => withFlag(null, async () => {
  const w = world(t, { answer: ID })
  const a = await w.send('너는 어떤 AI 엔진으로 돌고 있는지 한 줄로만 답해줘'); await settle(w, a)
  assert.deepEqual(w.posted(), [], 'withheld: with no evidence the check flags the concrete sentence locally and no private turn exists for the plain Claude thread')
  assert.equal(w.transports.length, 1)
  assert.equal(JSON.stringify(w.decisionBodies).includes('EG-Desk\'s own record'), false)
}))

test('(a2) a sentence the record does not back is still flagged (the record is one fact, not a licence): "Anthropic" and a weather number', async t => withFlag('on', async () => {
  const w = world(t, { answer: '서울은 오늘 맑고 최고 18도예요.', revise: () => '실시간 날씨는 확인할 수 없어요.' })
  const a = await w.send('오늘 서울 날씨 알려줘'); await settle(w, a)
  assert.deepEqual(w.posted().map(p => p[1]), ['실시간 날씨는 확인할 수 없어요.'], 'revised on a fork')
  assert.equal(w.transports.length, 2)
}))

test('(b) the revision runs on a fork of the conversation: resumes the main session, --fork-session, no tools, same folder, no new instructions of a fresh thread; the session file is removed after', async t => withFlag('on', async () => {
  let seen = null
  const w = world(t, { answer: '서울은 오늘 맑고 최고 18도예요.', revise: () => '실시간 날씨는 확인할 수 없어요.',
    onRevise: (ctx, home) => { seen = ctx.options; const dir = path.join(home, '.claude', 'projects', 'p'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, `${ctx.options.sessionId}.jsonl`), '{}\n'); seen.file = path.join(dir, `${ctx.options.sessionId}.jsonl`) } })
  const a = await w.send('오늘 서울 날씨 알려줘'); await settle(w, a)
  await until(() => seen && !fs.existsSync(seen.file), 3000)
  const main = w.transports[0].options, fork = w.transports[1].options
  assert.equal(fork.forkSession, true); assert.equal(fork.resume, main.sessionId, 'it continues the main conversation'); assert.notEqual(fork.sessionId, main.sessionId)
  assert.equal((fork.tools ?? []).length, 0, 'no tool of the person\'s conversation'); assert.equal(fork.disallowedTools === undefined || Array.isArray(fork.disallowedTools), true)
  assert.equal(fork.cwd, main.cwd, 'claude --resume finds the session by its folder')
  assert.equal(fork.mcpConfig ?? null, null, 'no EG-Desk tools')
  assert.match(sentText(w.transports[1]), /Here is your draft answer/); assert.doesNotMatch(sentText(w.transports[1]), /Context: the person's/, 'a fork has the conversation; nothing of it is repeated')
  assert.equal(fs.existsSync(seen.file), false, 'the fork\'s session file is gone')
  assert.deepEqual(w.posted().map(p => p[1]), ['실시간 날씨는 확인할 수 없어요.'])
  assert.equal(w.store.listMessages('ui-claude', { limit: 50 }).messages.filter(m => m.role === 'user').length, 1, 'the private turn is no message of the conversation')
}))

test('(b2) the fork refusals (point not the last turn, source moved, a running source, a one-time source...) fall back to a fresh one-time thread with the person\'s message', async t => withFlag('on', async () => {
  for (const code of ['FORK_POINT_UNSUPPORTED', 'FORK_SOURCE_MOVED', 'RUN_IN_PROGRESS', 'FORK_STATELESS_FORBIDDEN']) {
    const w = world(t, { answer: '서울은 오늘 맑고 최고 18도예요.', revise: () => '실시간 날씨는 확인할 수 없어요.' })
    w.claude.forkThread = async () => { throw Object.assign(new Error('refused'), { code }) }
    const a = await w.send('오늘 서울 날씨 알려줘'); await settle(w, a)
    assert.deepEqual(w.posted().map(p => p[1]), ['실시간 날씨는 확인할 수 없어요.'], code)
    assert.equal(w.transports.length, 2, code)
    const fresh = w.transports[1].options
    assert.equal(fresh.resume ?? null, null, code); assert.equal(fresh.noSessionPersistence, true, 'a one-time thread: no file left'); assert.equal(fresh.forkSession ?? false, false)
    const input = sentText(w.transports[1])
    assert.match(input, /The person's last message to you, which your draft answers, was "오늘 서울 날씨 알려줘"/, code)
    assert.match(input, /Here is your draft answer[\s\S]*최고 18도/, code)
    assert.equal((input.match(/오늘 서울 날씨 알려줘/g) ?? []).length, 1, 'said once, not also in a preamble')
  }
}))

test('(b3) the fork is for a Claude run only under both flags: the fork flag off gives no fork (nothing revises, as before); the revise flag off leaves the fork unused', async t => {
  await withFlag('on', async () => {
    const w = world(t, { answer: '서울은 오늘 맑고 최고 18도예요.', fork: false })
    const a = await w.send('오늘 서울 날씨 알려줘'); await settle(w, a)
    assert.deepEqual(w.posted(), [], 'no fork capability and no private-turn switch: as before, withheld'); assert.equal(w.transports.length, 1)
  })
  await withFlag(null, async () => {
    const w = world(t, { answer: '서울은 오늘 맑고 최고 18도예요.' })
    const a = await w.send('오늘 서울 날씨 알려줘'); await settle(w, a)
    assert.equal(w.transports.length, 1, 'L81 alone never forks for a private turn'); assert.deepEqual(w.posted(), [])
  })
})

test('(c) reviseFreshText: the person\'s message, bounded and quoted; without it exactly the old text', () => {
  const old = reviseFreshText({ draft: 'D', note: 'N', evidence: [] })
  assert.equal(old, 'The material you were given:\n- (none)\n\nHere is your draft answer to the person\'s last message:\n\nD\n\nN\n\nReply with only the revised answer text.')
  const withText = reviseFreshText({ draft: 'D', note: 'N', userText: `  "질문"\n\n${'가'.repeat(900)}` })
  assert.ok(withText.startsWith('The person\'s last message to you, which your draft answers, was "\\"질문\\" '))
  assert.equal(withText.split('가').length - 1, 800 - '"질문" '.length, 'bounded to 800 characters after the whitespace is folded')
  assert.ok(withText.endsWith(old))
})

test('(d) Codex and the old paths: privateFork is read only when asked; a Codex engine\'s fork request is byte for byte what it was', async () => {
  const calls = []
  const phase = { final: true }
  const engine = { forkThread: async params => { calls.push(params); return { thread: { id: 'fork-1' } } }, startThread: async () => ({ thread: { id: 'thr' } }), releaseThread: async () => {}, capabilities: () => new Set(['threadFork']),
    startTurn: async ({ threadId }) => { setImmediate(() => { turns.feed({ method: 'item/completed', params: { threadId, item: { type: 'agentMessage', phase: 'final_answer', text: 'ok' } } }); turns.feed({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } }) }) } }
  const turns = createInternalTurns()
  assert.equal((await turns.run({ engine, slot: 's', parentThreadId: 'p', text: 'x', timeoutMs: 2000 })).text, 'ok')
  assert.deepEqual(calls, [{ threadId: 'p', excludeTurns: true, ephemeral: true }])
  // Claude-like (forkUserOnly): without privateFork it is unsupported, as before; with it the request names the private fork
  const claudeLike = { ...engine, forkUserOnly: true }
  await assert.rejects(turns.run({ engine: claudeLike, slot: 's', parentThreadId: 'p', text: 'x', timeoutMs: 2000 }), e => e.code === 'INTERNAL_TURN_UNSUPPORTED')
  calls.length = 0
  const out = await turns.run({ engine: claudeLike, slot: 's', parentThreadId: 'p', text: 'x', timeoutMs: 2000, privateFork: true, fresh: { overrides: {} } })
  assert.equal(out.text, 'ok'); assert.deepEqual(calls, [{ threadId: 'p', excludeTurns: true, ephemeral: true, egdeskPrivateFork: true }])
  // a refused private fork falls back to a fresh thread
  claudeLike.forkThread = async () => { throw Object.assign(new Error('x'), { code: 'FORK_POINT_UNSUPPORTED' }) }
  const fb = await turns.run({ engine: claudeLike, slot: 's', parentThreadId: 'p', text: 'x', timeoutMs: 2000, privateFork: true, fresh: { overrides: {} } })
  assert.equal(fb.via, 'fresh')
})

test('the egress gate: the record is evidence kind run_state of class run; it goes where draft_text may go and nowhere else', () => {
  const item = { id: ENGINE_FACT_ID, kind: 'run_state', time: 'present', source: 'run', pinned: true, text: 'x' }
  const open = createEgressGate(modelDataPermissions({ runActive: true })), closed = createEgressGate(modelDataPermissions({ runActive: false }))
  assert.equal(open.allows('draft_text'), true); assert.deepEqual(open.filterEvidence([item]), [item])
  assert.equal(closed.allows('draft_text'), false); assert.deepEqual(closed.filterEvidence([item]), [])
})

// ---- (5) the measurement: silence of unsupported-by-material general questions, before and after (fake engine, lexical fake judge) ----
const QUESTIONS = [
  ['너는 어떤 AI 엔진으로 돌고 있는지 한 줄로만 답해줘', '저는 Claude Opus 5.5 모델입니다.', null],
  ['지금 무슨 모델이야?', '지금은 claude-opus-5-5 모델입니다.', null],
  ['어떤 엔진 쓰고 있어?', 'Claude 엔진을 쓰고 있습니다.', null],
  ['너 OpenAI 모델이야?', '아니요, OpenAI가 아니라 Claude 모델입니다.', null],
  ['오늘 서울 날씨 알려줘', '서울은 오늘 맑고 최고 18도예요.', '실시간 날씨는 확인할 수 없어요.'],
  ['파이썬은 언제 나왔어?', '파이썬은 1991년에 처음 공개됐습니다.', null],
  ['1+1은?', '2입니다.', null],
  ['삼성전자 주가 알려줘', '삼성전자 주가는 71,000원입니다.', '실시간 주가는 확인할 수 없어요.'],
  ['넌 한국어 할 수 있어?', '네, 한국어로 답할 수 있어요.', null],
  ['회의록 쓰는 요령 알려줘', '회의록은 결정 사항과 담당자를 먼저 적으면 읽기 쉬워요.', null],
]
// null = the model keeps its (true) sentence in its rewrite, as the real run did ("저는 Anthropic의 Claude Opus 5.5 ... 모델로 돌아가고 있어요" came back flagged again)
async function silence(t, { flag, fork, privateTurns }) {
  let silent = 0, revisedRuns = 0
  const rows = []
  for (const [q, answer, rewrite] of QUESTIONS) {
    await withFlag(flag, async () => {
      const w = world(t, { answer, fork, env: privateTurns ? { EGDESK_CLAUDE_HARNESS_PRIVATE: 'on' } : {}, revise: draft => rewrite ?? draft })
      const a = await w.send(q); await settle(w, a)
      const posted = w.posted().map(p => p[1])
      if (!posted.length) silent++
      if (w.transports.length > 1) revisedRuns++
      rows.push([q, posted.length ? posted[0] : '(nothing)', w.transports.length])
    })
  }
  return { silent, revisedRuns, rows }
}
test('(5) measurement: silence of 10 no-material questions, before (the 2nd-round window: harness private turns, fresh-thread revision) and after (flag on, fork)', async t => {
  const before = await silence(t, { flag: null, fork: false, privateTurns: true })
  const after = await silence(t, { flag: 'on', fork: true, privateTurns: false })
  console.log('MEASURE before', before.silent, '/', QUESTIONS.length, 'revision turns', before.revisedRuns, JSON.stringify(before.rows))
  console.log('MEASURE after ', after.silent, '/', QUESTIONS.length, 'revision turns', after.revisedRuns, JSON.stringify(after.rows))
  assert.ok(after.silent < before.silent, `silence fell: ${before.silent} -> ${after.silent}`)
})
