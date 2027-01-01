// 되묻기와 까닭 집계 시험. 말, 인용, 직전 답은 한 글자도 저장하지 않고 확률, 붙어 있던 쪽의 id, 까닭만 남는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { CAUSES, evaluateTurn, noteFor } from '../src/feedback-tracker.mjs'
import { runHook } from '../src/hooks.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { WRAPPER, bytesContain, decisionAnswers, decisionBridge, fixtureRepo, git, isolatedEnv, mcpClient, tempDir, transcript } from './helpers.mjs'

const turn = (over = {}) => ({ fix: 0, miss1: 0, miss2: 0, miss3: 0, kind: { none: 1 }, strength: { none: 1 }, blame: 0, ...over })

test('합산식: 되묻기 쪽 반응의 확률과 앞 답 탓의 확률을 반씩 더한다', () => {
  const kind = { praise: 0.1, correction: 0.25, complaint: 0.1, urging: 0, change: 0.05, unclear: 0.3, approval: 0.1, ambiguous: 0, none: 0.1 }
  assert.deepEqual([evaluateTurn(turn({ kind, blame: 0.45 })).reactionPct, evaluateTurn(turn({ kind, blame: 0.45 })).action], [55, 'count_only_reaction'])
  assert.deepEqual([evaluateTurn(turn({ kind, blame: 0.05 })).reactionPct, evaluateTurn(turn({ kind, blame: 0.05 })).action], [35, 'count_only_reaction'])
  assert.deepEqual([evaluateTurn(turn({ kind, blame: 0.03 })).reactionPct, evaluateTurn(turn({ kind, blame: 0.03 })).action], [34, 'none'])
  assert.deepEqual([0.3, 0.29].map(strong => evaluateTurn(turn({ strength: { strong, none: 1 - strong } })).strongly), [true, false])
  assert.equal(evaluateTurn(turn({ kind: null, strength: null, blame: null, miss2: null, miss3: null })).reactionPct, null, '직전 답이 없으면 재지 않는다')
})

test('판정 차례: 한 낱말 동의, 놓침, 바로잡음, 앞 답의 인정, 반응. 뒤의 둘은 세기만 한다', () => {
  const loud = { kind: { complaint: 1 }, blame: 1 }
  const see = (over, options) => { const { action, correction } = evaluateTurn(turn(over), options); return [action, correction] }
  assert.deepEqual(see({ fix: 1, miss1: 1, ...loud }, { approvedLine: '한 줄', asked: true }), ['write_approved_line', false])
  assert.deepEqual(see({ fix: 1, miss1: 0.6, ...loud }), ['miss_report', true])
  assert.deepEqual(see({ fix: 0.6, miss1: 0.59, miss2: 1 }), ['correction_flow', true])
  assert.deepEqual(see({ fix: 0.59, miss2: 0.9 }), ['count_only_confirm', false])
  assert.deepEqual(see({ miss3: 0.8, ...loud }), ['count_only_confirm', false])
  assert.deepEqual(see({ miss2: 0.89, miss3: 0.79, ...loud }), ['count_only_reaction', false])
  assert.deepEqual(see({}), ['none', false])
  // 직전 답이 위키에 적을지 물었으면 그 물음 자체가 놓침을 인정한 글처럼 읽힌다.
  assert.deepEqual(see({ miss1: 0.9, miss2: 1, miss3: 1 }, { asked: true }), ['none', false])
  assert.deepEqual(see({ miss1: 0.9, fix: 0.6 }, { asked: true }), ['miss_report', true])
})

test('지시 변경 추정은 문턱을 넘을 때 대조만 안내하고 반응 합계와 저장 표지를 바꾸지 않는다', () => {
  const baseline = evaluateTurn(turn())
  const result = evaluateTurn(turn({ kind: { change: 0.8, none: 0.2 } }))
  assert.deepEqual(result, { ...baseline, action: 'review_instruction_change' })
  const note = noteFor(result.action, 'unused-turn')
  assert.match(note, /같은 대상.*앞선 지시.*목적·권한·기한.*바뀐 조건만/)
  assert.match(note, /모호할 때만 실행 전에.*알리세요/)
  assert.match(note, /추정만으로.*기록·철회·실행하지 마세요/)
  assert.doesNotMatch(note, /wiki_record_|위키 기록 확인|unused-turn/)
  for (const kind of [{ change: 0.79, none: 0.21 }, { change: 0.5, approval: 0.5 }, { ambiguous: 1 }, { unclear: 0.6, change: 0.4 }, null]) {
    assert.equal(evaluateTurn(turn({ kind })).action, 'none')
  }
  assert.equal(evaluateTurn(turn({ kind: { unclear: 0.9, change: 0.1 } })).action, 'count_only_reaction', '앞 답을 탓하지 않아도 되묻는 말은 센다')
  assert.equal(evaluateTurn(turn({ kind: { change: 1 }, blame: null })).action, 'none')
})

test('지시 변경 확률이 높아도 동의·정정·확인·부정 반응을 덮지 않고 기록 확인에 대한 답은 제외한다', () => {
  const action = (over, options) => evaluateTurn(turn({ kind: { change: 1 }, ...over }), options).action
  assert.equal(action({}, { approvedLine: '확인한 줄', asked: true }), 'write_approved_line')
  assert.equal(action({}, { asked: true }), 'none')
  assert.equal(action({ miss1: 0.6 }), 'miss_report')
  assert.equal(action({ fix: 0.6 }), 'correction_flow')
  assert.equal(action({ miss2: 0.9 }), 'count_only_confirm')
  for (const name of ['complaint', 'unclear']) {
    const result = evaluateTurn(turn({ kind: { change: 0.8, [name]: 0.2 }, blame: 0.8 }))
    assert.deepEqual([result.action, result.reactionPct], ['count_only_reaction', 50])
    assert.equal(action({ kind: { change: 0.8, [name]: 0.2 }, blame: 0.7 }), 'review_instruction_change', '반응이 절반보다 낮으면 바뀐 지시부터 대조한다')
  }
})

const at = env => openDevWikiStore({ env })
/** 턴 하나를 적고 그 이름표를 준다. */
const add = (store, sessionId, over = {}, attached = ['rule/surface-css']) => store.feedback.recordTurn({ sessionId, result: evaluateTurn(turn({ kind: { complaint: 1 }, blame: 1, ...over })), attached })

test('까닭 여섯 가지를 세고, 지켜지지 않은 쪽은 두 번째나 거센 한 번에 제안한다. 제안한 뒤에는 처음부터 다시 센다', () => {
  const env = isolatedEnv()
  const store = at(env)
  const { feedback } = store
  const mark = (cause, pageId, over) => feedback.recordCause({ turn: add(store, 's', over), cause, pageId })
  assert.deepEqual(CAUSES, ['absent', 'unattached', 'outdated', 'unheeded', 'machinery', 'unrelated'])
  assert.equal(mark('unheeded', 'rule/surface-css').proposed, false)
  assert.deepEqual(feedback.summary().proposals, [])
  assert.equal(mark('unheeded', 'rule/surface-css').proposed, true, '두 번째')
  assert.equal(mark('unheeded', 'rule/surface-css').proposed, false, '다시 하나부터')
  assert.equal(mark('unheeded', 'rule/has-audit').proposed, false, '쪽마다 따로 센다')
  assert.equal(mark('unheeded', 'rule/surface-js', { strength: { strong: 0.3, none: 0.7 } }).proposed, true, '거센 반응은 한 번이면 된다')
  mark('machinery'); mark('unattached', 'concept/ontology'); mark('outdated', 'protocol/side-space'); mark('absent'); mark('unrelated')
  add(store, 's')
  const { byCause, measuredTurns, reactionTurns, reactionRatePct, strongTurns, unclassifiedReactionTurns, proposals } = feedback.summary()
  assert.deepEqual(byCause, { absent: 1, unattached: 1, outdated: 1, unheeded: 5, machinery: 1, unrelated: 1, unknown: 0 })
  assert.deepEqual([measuredTurns, reactionTurns, reactionRatePct, strongTurns, unclassifiedReactionTurns], [11, 11, 100, 1, 1])
  assert.deepEqual(proposals.map(item => [item.cause, item.pageId, item.count]).sort(), [
    ['absent', null, 1], ['machinery', null, 1], ['outdated', 'protocol/side-space', 1], ['unattached', 'concept/ontology', 1], ['unheeded', 'rule/surface-css', 2], ['unheeded', 'rule/surface-js', 1],
  ], '상관없는 반응은 세기만 한다')
  assert.ok(proposals.every(item => /자동으로 고치지 않/.test(item.action)))
  assert.deepEqual(proposals.map(item => item.priority), proposals.map(item => item.priority).toSorted((a, b) => a - b))
  store.close()
})

test('까닭은 닫힌 낱말과 있는 턴만 받고, 다시 적으면 바뀐다', () => {
  const env = isolatedEnv()
  const store = at(env)
  const id = add(store, 's')
  assert.match(id, /^[0-9a-f]{16}:1$/)
  assert.throws(() => store.feedback.recordCause({ turn: id, cause: '그냥' }), { code: 'INVALID_INPUT' })
  assert.throws(() => store.feedback.recordCause({ turn: id, cause: 'unheeded' }), { code: 'INVALID_INPUT' }, '어느 쪽인지 있어야 한다')
  assert.throws(() => store.feedback.recordCause({ turn: `${'0'.repeat(16)}:1`, cause: 'absent' }), { code: 'NOT_FOUND' })
  store.feedback.recordCause({ turn: id, cause: 'unheeded', pageId: 'rule/surface-css' })
  store.feedback.recordCause({ turn: id, cause: 'unrelated' })
  assert.deepEqual([store.feedback.summary().byCause.unheeded, store.feedback.summary().byCause.unrelated], [0, 1])
  // 같은 턴을 두 번 적어도 한 번으로 센다
  const again = add(store, 's')
  store.feedback.recordCause({ turn: again, cause: 'unheeded', pageId: 'rule/surface-css' })
  assert.equal(store.feedback.recordCause({ turn: again, cause: 'unheeded', pageId: 'rule/surface-css' }).proposed, false)
  store.close()
})

test('답이 어긴 기준은 쪽 번호로 세어 많은 것부터 보인다', () => {
  const store = at(isolatedEnv())
  for (const answerRules of [['rule/surface-js'], ['rule/surface-css', 'rule/surface-js'], []])
    store.feedback.recordTurn({ sessionId: 's', result: null, engine: 'claude', answerKinds: answerRules.length ? ['rule'] : [], answerRules })
  const { checked, byKind, byRule } = store.feedback.summary().answerChecks
  assert.deepEqual([checked, byKind.rule, Object.entries(byRule)], [3, 2, [['rule/surface-js', 2], ['rule/surface-css', 1]]])
  store.close()
})

const PROMPT = '아니 그게 아니라, 버튼 간격 스물네 픽셀이라고 아까도 말했잖아요'
const ANSWER = '버튼 사이를 여덟 픽셀로 맞췄어요. 끝났어요'
const angry = body => decisionAnswers(body, { noul: 0.9, weights: { fix_turn: { yes: 0.9 }, react_kind: { complaint: 0.5, correction: 0.5 }, react_strength: { strong: 0.7 } } })
const hookIn = (env, root) => async (event, input) => {
  const out = await runHook(event, JSON.stringify({ session_id: 'secret-session-name', cwd: root, hook_event_name: event, ...input }), { env })
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
}

test('훅: 반응이 있는 말에는 무엇을 할지와 턴 이름표를 한 줄로 알리고, 디스크에 말은 0바이트다', async t => {
  const bridge = await decisionBridge(t, { answer: angry })
  const { env: base, root, dir } = fixtureRepo()
  const env = { ...base, ...bridge.env }
  const hook = hookIn(env, root)
  await hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: path.join(root, 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css') } })
  const text = await hook('UserPromptSubmit', { prompt: PROMPT, transcript_path: transcript(tempDir(), [['user', '간격 맞춰 줘'], ['assistant', ANSWER]]) })
  assert.match(text, /wiki_record_correction/)
  const [id] = text.match(/[0-9a-f]{16}:\d+/)
  const store = at(env)
  t.after(() => store.close())
  const { measuredTurns, strongTurns } = store.feedback.summary()
  assert.deepEqual([measuredTurns, strongTurns], [1, 1])
  // 표 전체를 통째로 읽어도 확률, id, 표지뿐이다
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  const rows = db.prepare('SELECT * FROM turn_feedback').all().map(row => ({ ...row }))
  const columns = db.prepare('PRAGMA table_info(turn_feedback)').all().map(column => column.name)
  db.close()
  assert.deepEqual(columns, ['session_hash', 'turn_no', 'recorded_at', 'reaction_pct', 'strongly', 'flags_json', 'attached_pages_json', 'cause', 'cause_page', 'proposed_fix'])
  assert.deepEqual([rows.length, `${rows[0].session_hash}:${rows[0].turn_no}`, rows[0].reaction_pct, JSON.parse(rows[0].flags_json).fix], [1, id, 95, true])
  assert.ok(JSON.parse(rows[0].attached_pages_json).includes('rule/surface-css'))
  for (const part of [PROMPT, ANSWER, '스물네 픽셀', '여덟 픽셀', '간격 맞춰 줘']) assert.equal(bytesContain(env.EGDESK_DATA_DIR, part), false, part)
  assert.equal(JSON.stringify(rows).includes('secret-session-name'), false)
  assert.equal(git(root, env, 'status', '--porcelain'), '', `저장소의 파일은 바뀌지 않는다 ${dir}`)

  // MCP로 까닭을 남기면 wiki_sync와 doctor가 같은 요약을 준다
  const mcp = mcpClient(t, { env, cwd: root })
  const done = await mcp.call('wiki_record_feedback', { turn: id, cause: 'unheeded', pageId: 'rule/surface-css' })
  assert.deepEqual([done.isError, done.data.proposed], [false, true])
  const { data } = await mcp.call('wiki_sync', {})
  assert.deepEqual([data.feedback.byCause.unheeded, data.proposals[0].cause, data.proposals[0].pageId], [1, 'unheeded', 'rule/surface-css'])
  assert.deepEqual([data.decision.enabled, data.decision.provider, data.decision.monthlyCapUsd, data.decision.inputTokens > 0], [true, 'gemini', 5, true])
  const doctor = spawnSync(WRAPPER, ['doctor', '--json', '--days', '7'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(doctor.status, 0, doctor.stderr)
  const report = JSON.parse(doctor.stdout)
  assert.deepEqual([report.feedback.windowDays, report.feedback.byCause, report.proposals, report.decision], [7, data.feedback.byCause, data.proposals, data.decision])
  assert.equal(report.wiki.main, 'ok')
  const plain = spawnSync(WRAPPER, ['doctor'], { cwd: root, env, encoding: 'utf8' }).stdout
  assert.match(plain, /결정 모델/)
  assert.match(plain, /rule\/surface-css/)
  assert.match(plain, /^되묻거나 바로잡은 말의 까닭 \(14일\) 위키에 없음 0, .*지켜지지 않음 1, .*모름 0, 아직 살피지 않음 0$/m)
  for (const out of [doctor.stdout, plain]) assert.equal(out.includes(bridge.key) || out.includes(PROMPT), false)
})

test('훅: 결정 모델의 change는 대조 안내만 전달하고 원문을 남기거나 부정 반응으로 세지 않는다', async t => {
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { react_kind: { change: 0.95 } } }) })
  const { env: base, root } = fixtureRepo()
  const env = { ...base, ...bridge.env }
  const prompt = '두 번째 방안 쪽이 이제 더 맞겠어요'
  const text = await hookIn(env, root)('UserPromptSubmit', { prompt, transcript_path: transcript(tempDir(), [['user', '간격을 정해 봐요'], ['assistant', ANSWER]]) })
  assert.ok(text.includes(noteFor('review_instruction_change')))
  assert.doesNotMatch(text, /wiki_record_correction|wiki_record_feedback|위키 기록 확인/)
  const store = at(env)
  t.after(() => store.close())
  const { measuredTurns, reactionTurns, proposals } = store.feedback.summary()
  assert.deepEqual([measuredTurns, reactionTurns, proposals], [1, 0, []])
  for (const part of [prompt, ANSWER]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, part), false)
})

test('훅: 세기만 하는 반응에는 고치지 말라고 알리고, 한 낱말 동의에는 그 줄만 적으라고 알린다', async t => {
  const count = await decisionBridge(t, { answer: body => decisionAnswers(body, { noul: 0.9, weights: { react_kind: { unclear: 0.9 } } }) })
  const one = fixtureRepo()
  const talk = transcript(tempDir(), [['user', 'ㄱ'], ['assistant', ANSWER]])
  const text = await hookIn({ ...one.env, ...count.env }, one.root)('UserPromptSubmit', { prompt: '그게 무슨 말이에요?', transcript_path: talk })
  assert.match(text, /위키나 훅을 고치지 말/)
  assert.equal(text.includes('wiki_record_correction'), false)

  const admit = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { miss_2: { yes: 0.95 } } }) })
  const two = fixtureRepo()
  assert.match(await hookIn({ ...two.env, ...admit.env }, two.root)('UserPromptSubmit', { prompt: '그럼 그렇게 해 주세요', transcript_path: talk }), /\[위키 기록 확인\]/)

  const three = fixtureRepo()
  const asked = transcript(tempDir(), [['user', 'ㄱ'], ['assistant', '고쳤어요.\n\n[위키 기록 확인] 버튼 간격은 24px로 둔다']])
  assert.match(await hookIn({ ...three.env, ...count.env }, three.root)('UserPromptSubmit', { prompt: '네', transcript_path: asked }), /제안한 한 줄/)

  // 켜지 않으면 아무것도 적지 않고 알리지도 않는다
  const off = fixtureRepo()
  assert.equal(await hookIn(off.env, off.root)('UserPromptSubmit', { prompt: '네', transcript_path: asked }), '')
  const store = at(off.env)
  assert.equal(store.feedback.summary().measuredTurns, 0)
  store.close()
})

test('훅: 작업 조건을 정하거나 직접 나무란 말도 앞 답에 대한 반응인지 센다. 붙이는 글은 이 컴퓨터에서 고른 그대로다', async t => {
  const bridge = await decisionBridge(t, { answer: angry })
  const talk = transcript(tempDir(), [['user', '시험을 돌려 줘'], ['assistant', ANSWER]])
  const say = async (prompt, extra, file = talk) => {
    const { env: base, root } = fixtureRepo()
    const env = { ...base, ...extra }
    const from = bridge.asked.length
    const text = await hookIn(env, root)('UserPromptSubmit', { prompt, transcript_path: file })
    const store = at(env)
    try { const { measuredTurns, reactionTurns } = store.feedback.summary(); return { text, asked: bridge.asked.length - from, counted: [measuredTurns, reactionTurns] } } finally { store.close() }
  }
  for (const prompt of ['지금 그럼 뭐해? 작업자가 적어도 3명은 돌아야 하는 거 아니야?', '결과 아직도 기다리니?']) {
    const off = await say(prompt, { EGDESK_DEV_WIKI_DECISION: 'off' }), on = await say(prompt, bridge.env)
    assert.ok(off.text)
    assert.deepEqual([off.asked, off.counted], [0, [0, 0]])
    assert.deepEqual([on.asked, on.counted], [1, [1, 1]], prompt)
    assert.equal(on.text, off.text)
  }
  // 멈추라는 말과, 견줄 앞 답이 없는 말은 묻지 않는다.
  const first = transcript(tempDir(), [['user', '시험을 돌려 줘']])
  assert.deepEqual([(await say('작업을 잠시 중단해', bridge.env)).asked, (await say('작업자 최소 4명으로 해', bridge.env, first)).asked], [0, 0])
})

test('결정 모델이 고장 나면 장치 탓으로 바로 적고 제안한다. 꺼져 있거나 한도에 찬 것은 고장이 아니다', async t => {
  for (const [options, count] of [[{ status: 500 }, 1], [{ mode: 'off' }, 0], [{ key: '' }, 0]]) {
    const bridge = await decisionBridge(t, options)
    const { env: base, root } = fixtureRepo()
    const env = { ...base, ...bridge.env }
    await hookIn(env, root)('UserPromptSubmit', { prompt: 'semantic zoom 문턱값과 미니맵' })
    const store = at(env)
    const { byCause, proposals, measuredTurns } = store.feedback.summary()
    store.close()
    assert.deepEqual([byCause.machinery, proposals.length, measuredTurns], [count, count, 0], JSON.stringify(options))
  }
})
