// 사람이 대화를 되감으면 그 뒤에 붙은 글도 AI에게서 사라진다. 다시 물으면 그 글이 다시 붙고, 되감지 않은 자리의 글은 또 붙지 않는지 본다.
// 기록의 모양은 T3 Code와 Claude Code, Codex가 실제로 남기는 것을 본떴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { runHook } from '../src/hooks.mjs'
import { rootKeyOf } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { fixtureRepo, t3Record } from './helpers.mjs'

// 글쓰기 안내의 요지 한 줄도 늘 붙는 쪽과 함께 오가고, 함께 사라지고, 함께 다시 온다.
const WRITING = '사람이 읽을 글을 쓸 때: '
const ALWAYS = ['rule/active-path', 'rule/anti-slop-briefing', 'rule/desk-experience', 'rule/doc-precedence', 'rule/hygiene-tests', WRITING]
const GRAPH = '온톨로지에서 물리층과 가상층의 관계를 확인해 줘', BRIEF = '책상 브리핑은 어떤 카드로 보여 주는지 확인해 줘'
// 같은 쪽을 고르지만 앞의 두 말을 고쳐 보낸 것은 아닌 말
const ON_GRAPH = '그럼 가상층에 둔 것은 온톨로지 어디에 적혀? 물리층도 짚어 봐', ON_BRIEF = '책상 브리핑 카드에 무엇을 적는지 더 알려 줘'
const pages = text => [...text.matchAll(/^## [^\n]*\[([a-z]+\/[a-z0-9-]+), \d+판\]/gm)].map(match => match[1])
const given = text => ALWAYS.filter(id => (id === WRITING ? text.includes(id) : pages(text).includes(id)))
/** 화면 스타일 파일을 셸로 읽기 직전에 받는 글. */
const readStyle = talk => talk.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'cat apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css' } })
/** 걸린 글이 없는 셸 도구 직전에 받는 글. */
const list = (talk, by) => talk.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, ...by })

/** 본 대화 하나. 시계를 함께 옮기려고 훅을 이 프로세스에서 돌린다. t3가 아니면 터미널에서 연 대화라 엔진의 기록만 있다. */
function conversation(t, engine, { t3 = true } = {}) {
  let now = Date.parse('2026-12-29T08:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now })
  const pass = ms => { now += ms; t.mock.timers.tick(ms) }
  const iso = () => new Date(now).toISOString()
  const { env, root } = fixtureRepo()
  const claude = engine === 'claude', session_id = randomUUID()
  const folder = path.join(env.HOME, ...(claude ? ['.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-')] : ['.codex', 'sessions']))
  fs.mkdirSync(folder, { recursive: true })
  let file = path.join(folder, claude ? `${session_id}.jsonl` : `rollout-2026-12-29T17-00-00-${session_id}.jsonl`)
  fs.writeFileSync(file, '')
  const db = t3 && t3Record(t, env.HOME, claude ? 'claudeAgent' : 'codex', { native: session_id })
  if (t3) Object.assign(env, db.env)
  let leaf = null, ordinal = 0, turn = 0, queued
  const line = row => fs.appendFileSync(file, JSON.stringify(row) + '\n')
  const put = (row, parent = leaf) => {
    if (!claude) return line({ timestamp: iso(), ordinal: ordinal++, ...row })
    const uuid = randomUUID()
    line({ parentUuid: parent, isSidechain: false, ...row, uuid, timestamp: row.timestamp ?? iso(), sessionId: session_id, cwd: root })
    if (!row.isSidechain) leaf = uuid
    return uuid
  }
  const hook = async (event, input) => {
    const out = await runHook(event, JSON.stringify({ session_id, transcript_path: file, cwd: root, hook_event_name: event, ...input }), { env: { ...env, ...(claude && { CLAUDE_PROJECT_DIR: root }) } })
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
  }
  const attached = (event, text) => text && put(claude ? { type: 'attachment', attachment: { type: 'hook_additional_context', content: [text], hookEvent: event } }
    : { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] } })
  if (!claude) put({ type: 'session_meta', payload: { id: session_id } })
  const marks = []
  const mark = () => { marks[turn] = { leaf, ordinal, size: fs.statSync(file).size } }
  mark()
  const run = (sql, ...values) => db.db.prepare(sql).run(...values)
  return {
    env, root, pass, put, hook,
    async start(source = 'startup') {
      const text = await hook('SessionStart', { source })
      pass(50)
      attached('SessionStart', text)
      return text
    },
    /** 사람의 말 하나와 그 답. Claude는 말을 보낸 때를 달아, 훅이 끝난 뒤에 말의 줄을 적는다. */
    async ask(prompt, during = () => {}, opening = () => {}, row = {}) {
      turn += 1
      const said = iso(), turn_id = randomUUID()
      if (t3) run("INSERT INTO orchestration_v2_projection_runs VALUES (?, 'thread-one', ?, 'provider-thread-one', 'running', ?, '{}', NULL)", 'run-' + randomUUID(), turn, queued ?? iso())
      queued = undefined
      if (!claude) put({ type: 'event_msg', payload: { type: 'task_started', turn_id } })
      pass(400)
      await opening()
      const text = await hook('UserPromptSubmit', { prompt, ...(!claude && { turn_id }) })
      pass(100)
      put(claude ? { type: 'user', message: { role: 'user', content: prompt }, timestamp: said, ...row }
        : { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } })
      attached('UserPromptSubmit', text)
      await during()
      pass(20_000)
      put(claude ? { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: '확인했어요.' }], stop_reason: 'end_turn' } }
        : { type: 'event_msg', payload: { type: 'task_complete', turn_id } })
      if (t3) run("UPDATE orchestration_v2_projection_runs SET status = 'completed', completed_at = ? WHERE status = 'running'", iso())
      mark()
      pass(60_000)
      return text
    },
    /** 도는 차례 뒤에 다음 말이 줄을 선다. 그 말은 앞 차례가 끝난 뒤에 시작한다. */
    queue() { queued = iso() },
    /** 앞의 차례 몇 개만 남긴다. */
    rewind(kept) {
      if (t3) run("UPDATE orchestration_v2_projection_runs SET status = 'rolled_back', completed_at = ? WHERE ordinal > ? AND status <> 'rolled_back'", iso(), kept)
      const to = marks[kept]
      if (claude) leaf = to.leaf
      else {
        file = file.replace(/(?:_[0-9a-f-]+)?\.jsonl$/, `_${randomUUID()}.jsonl`)
        ordinal = to.ordinal
        put({ type: 'session_meta', payload: { id: session_id, history_base: { thread_id: session_id, end_ordinal_exclusive: to.ordinal, end_byte_offset: to.size } } })
      }
      pass(5000)
    },
  }
}

// Codex는 되감은 뒤 여는 훅이 오지 않아도 되어야 한다.
for (const [engine, t3, opens] of [['claude', true, true], ['codex', true, true], ['codex', true, false], ['codex', false, false]]) {
  test(`되감은 뒤 다시 물으면 사라진 글이 다시 붙고, 남아 있는 글은 또 붙지 않는다: ${engine}${t3 ? ' (T3)' : ''}${opens ? ', 다시 엶' : ''}`, async t => {
    const talk = conversation(t, engine, { t3 })
    assert.deepEqual(given(await talk.start()), ALWAYS)
    assert.ok(pages(await talk.ask(BRIEF)).includes('protocol/briefing'))
    assert.ok(pages(await talk.ask(GRAPH)).includes('concept/ontology'))
    assert.deepEqual(pages(await talk.ask(GRAPH)), [], '되감지 않았으면 한 번만')
    for (const round of ['첫째', '둘째']) {
      talk.rewind(1)
      if (opens) assert.deepEqual(pages(await talk.start('resume')), [], round + ': 남아 있는 늘 붙는 글은 또 붙지 않는다')
      assert.ok(pages(await talk.ask(GRAPH)).includes('concept/ontology'), round)
      assert.deepEqual(pages(await talk.ask(GRAPH)), [], round + ': 되감은 뒤에도 한 번만')
      assert.deepEqual(pages(await talk.ask(BRIEF)), [], round + ': 되감은 자리 앞에서 받은 글은 남아 있다')
    }
  })
}

test('터미널에서 연 Claude 대화도 되감고 같은 말을 다시 보내면 그 말과 그 차례의 도구에 사라진 글이 다시 붙는다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  // 도구 여럿을 함께 부르고 작업자를 쓴 차례도 줄이 갈라지지만 되감은 것이 아니다.
  const held = []
  const tools = async () => {
    const calls = ['one', 'two'].map(id => talk.put({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: {} }] } }))
    talk.pass(500)
    held.push(pages(await readStyle(talk)))
    talk.pass(500)
    for (const [i, id] of ['one', 'two'].entries()) talk.put({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '…' }] } }, calls[i])
    talk.put({ type: 'user', isSidechain: true, message: { role: 'user', content: '맡긴 일' } })
  }
  assert.ok(pages(await talk.ask(BRIEF)).includes('protocol/briefing'))
  assert.ok(pages(await talk.ask(GRAPH, tools)).includes('concept/ontology'))
  assert.deepEqual([pages(await talk.ask(ON_BRIEF, tools)), pages(await talk.ask(ON_GRAPH, tools))], [[], []], '되감지 않았으면 한 번만')
  assert.ok(held[0].length && held.slice(1).every(later => !later.some(id => held[0].includes(id))), '파일에 걸린 글도 한 번만')
  for (const round of ['첫째', '둘째']) {
    talk.rewind(1)
    held.length = 0
    const again = await talk.ask(GRAPH, tools)
    assert.ok(pages(again).includes('concept/ontology'), round)
    assert.deepEqual(given(again), [], round + ': 되감은 자리 앞에서 받은 늘 붙는 글은 남아 있다')
    assert.ok(held[0].length, round + ': 그 차례에 연 파일의 글도 다시 붙는다')
    assert.deepEqual([pages(await talk.ask(ON_BRIEF)), pages(await talk.ask(ON_GRAPH, tools))], [[], []], round + ': 되감은 뒤에도 한 번만')
    assert.ok(!held[1].some(id => held[0].includes(id)), round)
  }
})

test('터미널에서 연 Claude 대화에서 되감고 말을 조금 고쳐 보내도 그 말에 사라진 글이 다시 붙는다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  await talk.ask(BRIEF)
  assert.ok(pages(await talk.ask(GRAPH)).includes('concept/ontology'))
  for (const [how, again] of Object.entries({
    '끝에 보탬': GRAPH + '. 표로 정리해 주면 더 좋아', '앞에 보탬': '아 그리고 하나만 더. ' + GRAPH, '낱말 고침': GRAPH.replace('관계를', '차이를'), 조사: GRAPH.replace('에서', '의').replace('층의', '층'),
    '끝을 줄임': '온톨로지에서 물리층과 가상층의 관계', '가운데를 줄임': GRAPH.replace('과 가상층의', ''), '낱말만 남김': '온톨로지 물리층 가상층 관계 확인', 물음표: GRAPH + '?', 빈칸: GRAPH.replaceAll(' ', '  '), 마침표: GRAPH + '.',
  })) {
    talk.rewind(1)
    await talk.ask(GRAPH)
    talk.rewind(1)
    assert.ok(pages(await talk.ask(again)).includes('concept/ontology'), how)
    assert.deepEqual(pages(await talk.ask(ON_GRAPH)), [], how + ': 한 번만')
  }
  // 되감기 전에 같은 말을 두 번 했어도 나중 것으로 돌아간 것으로 본다.
  talk.rewind(1)
  await talk.ask(GRAPH)
  await talk.ask(GRAPH)
  talk.rewind(2)
  assert.ok(pages(await talk.ask(GRAPH)).includes('concept/ontology'), '두 번 한 말')
})

test('터미널에서 연 Claude 대화에서 긴 차례를 되감고 다른 말을 하면 새 가지가 기록에 남은 다음 말부터 다시 붙는다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  await talk.ask(BRIEF)
  const long = async () => { talk.put({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'long', content: '가'.repeat(700_000) }] } }) }
  assert.ok(pages(await talk.ask(GRAPH, long)).includes('concept/ontology'))
  talk.rewind(1)
  await talk.ask('이 줄부터 새 가지다')
  assert.ok(pages(await talk.ask(GRAPH)).includes('concept/ontology'))
  assert.deepEqual(pages(await talk.ask(ON_GRAPH)), [], '한 번만')
})

test('터미널에서 연 Claude 대화를 되감고 아주 다른 말이나 짧은 말로 새로 시키면 그 차례의 첫 도구 앞에서 사라진 글이 다시 붙는다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  await talk.ask(BRIEF)
  const styled = []
  assert.ok(pages(await talk.ask(GRAPH, async () => styled.push(...pages(await readStyle(talk))))).includes('concept/ontology'))
  assert.ok(styled.length, '파일에 걸린 글을 받는다')
  for (const said of [ON_GRAPH, '온톨로지 물리층은?']) {
    talk.rewind(1)
    const tools = []
    const again = await talk.ask(said, async () => {
      // 작업자가 먼저 도구를 써도 본 대화의 몫은 남아 있다.
      tools.push(await list(talk, { agent_id: 'worker-one' }), await list(talk), await list(talk), await readStyle(talk), await readStyle(talk))
    })
    assert.deepEqual(pages(again), [], said + ': 말을 보낼 때는 아직 모른다')
    const [worker, first, second, file, twice] = tools.map(pages)
    assert.deepEqual([worker.includes('concept/ontology'), first.includes('concept/ontology')], [false, true], said)
    assert.ok(tools[1].length <= 6200 && /이 질문과 이어지는 글이에요/.test(tools[1]), tools[1].length + '자')
    assert.deepEqual(given(tools[1]), [], said + ': 되감은 자리 앞에서 받은 늘 붙는 글은 남아 있다')
    assert.ok(!second.some(id => first.includes(id)), said + ': 한 번만')
    assert.deepEqual([file, twice], [styled, []], said + ': 그 차례에 연 파일의 글도 다시 붙는다')
    const later = []
    assert.deepEqual([pages(await talk.ask(GRAPH, async () => later.push(...pages(await list(talk)), ...pages(await readStyle(talk))))), later], [[], []], said + ': 다음 말에도 한 번만')
  }
})

test('되감고 새로 시킨 차례의 첫 도구가 파일을 열면 그 파일의 글과 사라진 글이 함께 오고, 자리가 모자라 남은 글은 다음 도구 앞에서 온다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  await talk.ask(BRIEF)
  const wanted = pages(await talk.ask(GRAPH)), styled = []
  talk.rewind(1)
  await talk.ask(GRAPH, async () => styled.push(...pages(await readStyle(talk))))
  talk.rewind(1)
  const tools = []
  assert.deepEqual(pages(await talk.ask(ON_GRAPH, async () => { for (const tool of [readStyle, list, list, list]) tools.push(await tool(talk)) })), [])
  assert.ok(styled.length && styled.every(id => pages(tools[0]).includes(id)), '파일의 글이 먼저다')
  const got = tools.flatMap(pages)
  assert.ok(wanted.length && got.includes('concept/ontology'), got.join())
  assert.equal(new Set(got).size, got.length, '한 번씩만')
  assert.ok(tools.every(text => text.length <= 6200), tools.map(text => text.length).join())
})

test('터미널에서 연 Claude 대화를 되감지 않으면 도구 앞에서 글이 다시 붙지 않는다: 다른 말, 요약한 뒤, 닫았다 다시 연 뒤, 알림이 온 뒤', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  const later = []
  const tools = async () => { for (const tool of [list, readStyle, list]) later.push(...pages(await tool(talk))) }
  await talk.ask(BRIEF, tools)
  await talk.ask(GRAPH, tools)
  assert.ok(later.length, '파일에 걸린 글은 처음 한 번 온다')
  later.length = 0
  for (const said of [ON_GRAPH, ON_BRIEF, '온톨로지 물리층은?']) assert.deepEqual([pages(await talk.ask(said, tools)), later], [[], []], said)
  await talk.start('resume')
  assert.deepEqual([pages(await talk.ask(ON_GRAPH, tools)), later], [[], []], '닫았다 다시 연 뒤')
  // 끝난 일 알림의 줄에도 앞 말의 번호가 적힌다.
  await talk.ask(ON_BRIEF, async () => {
    talk.put({ type: 'user', message: { role: 'user', content: '맡긴 일이 끝났다' }, origin: { kind: 'task-notification' }, turnPosition: { promptIndex: 1 } })
    await tools()
  })
  assert.deepEqual(later, [], '알림이 온 뒤')
  talk.pass(20 * 60_000)
  talk.put({ type: 'system', subtype: 'compact_boundary' }, null)
  talk.pass(1000)
  const kept = pages(await talk.start('compact'))
  const again = pages(await talk.ask(ON_GRAPH, tools))
  const all = [...kept, ...again, ...later]
  assert.equal(new Set(all).size, all.length, '요약한 뒤에도 한 번씩만: ' + all.join())
})

test('맨 앞 말로 되감아 늘 붙는 글까지 사라졌으면 그 차례의 도구 앞에서 늘 붙는 글부터 다시 붙는다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  const human = { origin: { kind: 'human' } }
  // 여는 글의 줄이 첫 말 앞에 없으면, 맨 앞 말로 되감을 때 이을 줄이 없다.
  assert.deepEqual(given(await talk.hook('SessionStart', { source: 'startup' })), ALWAYS)
  assert.ok(pages(await talk.ask(GRAPH, undefined, undefined, { ...human, turnPosition: { promptIndex: 1 } })).includes('concept/ontology'))
  await talk.ask(BRIEF, undefined, undefined, { ...human, turnPosition: { promptIndex: 2 } })
  // Claude는 버린 가지의 끝을 부모로 적고 말의 번호만 1로 되돌린다.
  const tools = []
  await talk.ask(ON_GRAPH, async () => { for (const tool of [list, list, list, list]) tools.push(await tool(talk)) }, undefined, { ...human, turnPosition: { promptIndex: 1 } })
  assert.deepEqual(given(tools[0]), ALWAYS)
  const got = tools.flatMap(pages)
  assert.ok(got.includes('concept/ontology') && !got.includes('protocol/briefing'), got.join())
  assert.equal(new Set(got).size, got.length, '한 번씩만')
  assert.deepEqual([given(await talk.ask(BRIEF)), pages(await talk.ask(GRAPH))], [[], []], '다음 말에는 붙지 않는다')
  // 하나뿐인 도구에 그 파일의 글이 붙어 자리가 없었으면 늘 붙는 글은 다음 말에 온다.
  let styled = ''
  await talk.ask(ON_BRIEF, async () => { styled = await readStyle(talk) }, undefined, { ...human, turnPosition: { promptIndex: 1 } })
  assert.ok(pages(styled).length && !given(styled).length, given(styled).join())
  assert.deepEqual([given(await talk.ask('이어서 해 줘')), given(await talk.ask('계속해'))], [ALWAYS, []])
})

test('T3와 Codex 대화는 되감은 뒤 처음 한 말에 바로 다시 붙고, 도구 앞에서는 붙지 않는다', async t => {
  for (const [engine, t3] of [['claude', true], ['codex', true], ['codex', false]]) {
    await t.test(engine + (t3 ? ' (T3)' : ''), async t => {
      const talk = conversation(t, engine, { t3 })
      await talk.start()
      await talk.ask(BRIEF)
      await talk.ask(GRAPH)
      talk.rewind(1)
      const tools = []
      const again = pages(await talk.ask(ON_GRAPH, async () => { for (const tool of [list, list]) tools.push(...pages(await tool(talk))) }))
      assert.ok(again.includes('concept/ontology'))
      assert.deepEqual(tools, [])
    })
  }
})

test('터미널에서 연 Claude 대화에서 되감지 않고 같은 말을 되풀이하면 글은 두 번 더까지만 붙고, 짧은 말과 요약 앞에 한 말에는 붙지 않는다', async t => {
  const talk = conversation(t, 'claude', { t3: false })
  await talk.start()
  const heard = []
  for (let i = 0; i < 5; i++) heard.push(pages(await talk.ask(GRAPH)).includes('concept/ontology'))
  assert.deepEqual(heard, [true, true, true, false, false])
  // 짧은 말은 몇 글자만 달라도 다른 말이다. 비슷한 말로 일을 이어 시킬 때마다 붙으면 안 된다.
  for (const short of ['계속해', '온톨로지 확인', '계속해', '온톨로지 확인', '온톨로지 확인', '온톨로지 물리층도 고쳐 줘', '온톨로지 가상층도 고쳐 줘', '온톨로지 의미층도 고쳐 줘']) assert.deepEqual(pages(await talk.ask(short)), [], short)
  assert.ok(pages(await talk.ask(BRIEF)).includes('protocol/briefing'))
  talk.pass(20 * 60_000)
  talk.put({ type: 'system', subtype: 'compact_boundary' }, null)
  talk.pass(1000)
  assert.deepEqual(given(await talk.start('compact')), ALWAYS)
  assert.deepEqual(given(await talk.ask(BRIEF)), [], '요약 앞에 한 말로는 되감을 수 없다')
})

test('맨 앞으로 되감았는데 여는 훅이 오지 않으면 다음 말이 늘 붙는 글까지 한 번 낸다', async t => {
  const talk = conversation(t, 'codex')
  await talk.ask(BRIEF, undefined, async () => assert.deepEqual(given(await talk.start()), ALWAYS))
  talk.rewind(0)
  const again = await talk.ask(GRAPH)
  assert.deepEqual(given(again), ALWAYS)
  assert.ok(pages(again).includes('concept/ontology') && again.length <= 8000, again.length + '자')
  assert.match(again, /이 저장소에 늘 적용되는 글이에요/)
  assert.doesNotMatch(again, /그 사이 바뀌었거나/)
  assert.deepEqual(pages(await talk.ask(GRAPH)), [])
})

test('되감은 Codex 대화도 요약 직후의 훅이 끊기면 다음 차례가 늘 붙는 글을 낸다', async t => {
  const talk = conversation(t, 'codex')
  await talk.start()
  await talk.ask(BRIEF)
  await talk.ask(GRAPH)
  talk.rewind(1)
  talk.pass(20 * 60_000)
  talk.put({ type: 'compacted', payload: {} })
  talk.pass(5000)
  assert.deepEqual(given(await talk.ask(GRAPH)), ALWAYS)
})

test('앞 차례가 도는 동안 줄 서 있던 말을 되감아도 앞 차례가 받은 글은 또 붙이지 않는다', async t => {
  const talk = conversation(t, 'codex')
  await talk.start()
  let held = []
  await talk.ask(BRIEF, async () => {
    talk.queue()
    talk.pass(1000)
    held = pages(await readStyle(talk))
  })
  assert.ok(held.length, '파일에 걸린 글을 받는다')
  await talk.ask(GRAPH)
  talk.rewind(1)
  await talk.ask(GRAPH)
  assert.deepEqual(pages(await readStyle(talk)).filter(id => held.includes(id)), [])
})

test('되감은 뒤 이어 하라고 하면 사라진 주제가 아니라 남은 주제를 잇는다', async t => {
  const talk = conversation(t, 'claude')
  await talk.start()
  await talk.ask(BRIEF)
  await talk.ask(GRAPH)
  talk.rewind(1)
  await talk.start('resume')
  const onward = await talk.ask('아까 말한 대로 마저 진행해 줘')
  assert.ok(!onward.includes('concept/ontology'), onward)
  assert.doesNotMatch(onward + await talk.ask(GRAPH), /돌아왔습니다|다시 적용합니다/)
})

test('지시를 거두었다는 알림까지 되감았으면 다음 말에 다시 알린다', async t => {
  const talk = conversation(t, 'codex')
  await talk.start()
  const store = openDevWikiStore({ env: talk.env })
  t.after(() => store.close())
  store.rootKey = rootKeyOf(talk.root)
  const say = (note, previousId, action = previousId ? 'replace' : 'set') => {
    const userMessage = `서식 검토 기준을 이렇게 해 줘. ${note}`
    talk.pass(1000)
    return store.recordCorrection({
      area: 'css', kind: 'rule', targetId: 'rule/surface-css', title: '서식 검토 기준', readWhen: 'CSS를 고칠 때', note, why: '사람이 새로 정했다',
      userMessage, evidence: { kind: 'said', quote: userMessage }, saidAt: new Date().toISOString(),
      directive: { source: 'user', issuer: 'owner', authority: 'project', scope: 'format', purpose: 'css-review', subject: 'format', constraint: 'reviewers', action, previousId },
    }).id
  }
  const first = say('서식 검토자는 최대 두 명이다.')
  await talk.ask(BRIEF, async () => assert.match(await readStyle(talk), /최대 두 명/))
  const second = say('서식 검토자는 최소 세 명이다.', first)
  assert.match(await talk.ask(GRAPH), /교체.*효력이 끝.*\n서식 검토자는 최소 세 명/)
  talk.rewind(1)
  assert.match(await talk.ask(GRAPH), /교체.*효력이 끝.*\n서식 검토자는 최소 세 명/)
  say('서식 검토자 수는 정하지 않는다.', second, 'withdraw')
  assert.match(await talk.ask(BRIEF), /철회.*효력이 끝/)
  for (const kept of [2, 1]) {
    talk.rewind(kept)
    assert.match(await talk.ask(BRIEF), /철회.*효력이 끝/, `${kept}차례만 남기고 되감은 뒤`)
    assert.doesNotMatch(await talk.ask(BRIEF), /효력이 끝/, '한 번만')
  }
})
