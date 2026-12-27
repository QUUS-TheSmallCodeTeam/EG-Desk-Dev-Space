// T3 Code와 EG-Desk를 잇는 격리 연결 시험.
// 실제인 것: 저장소의 브리지(codex-bridge-server.mjs), t3-mcp-config --with-desk가 낸 설정 그대로 띄운 두 MCP(egdesk-dev-wiki, egdesk), 앱의 위키 런타임, 앱의 겹침 검사 함수.
// 대신한 것: 결정 모델 서버, 책상 창, T3 Code의 에이전트(이 시험이 도구를 부른다). 그림이 실제로 어떻게 보이는지는 여기서 보지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { loadCatalog } from '../src/indexer.mjs'
import { HELPER_DIR, bytesContain, installed, mcpClient, optionFor } from './helpers.mjs'
import { fakeGemini, openDesk, realBridge, saveDecisionKey, sealNetwork } from './isolated-desk.mjs'

const KEY = ['AI', 'za', 'isolatedDeskKey0123456789abcdef'].join('')
const titleOf = id => loadCatalog().pages.find(page => page.id === id).title
/** 낱말로는 semantic zoom이 맞는 말에, 모델은 온톨로지를 고른다. 누가 골랐는지 결과로 드러난다. */
const TOPIC = 'semantic zoom 문턱값과 미니맵'
const weights = body => {
  const name = body.questions.ask_0 ? 'ask_0' : body.questions.pick_0 ? 'pick_0' : null
  return name ? { [name]: { [optionFor(body, titleOf('concept/ontology'))]: 0.9 } } : {}
}

/** 책상 MCP를 에이전트처럼 부른다. 첫 부름에서 받은 세션 토큰을 그 뒤에 붙인다. */
function deskAgent(mcp) {
  let sessionToken
  return {
    raw: args => mcp.call('egdesk', args),
    async begin() { const reply = await mcp.call('egdesk'); sessionToken = reply.data.sessionToken; return reply },
    async run(action, args = {}) {
      const reply = await mcp.call('egdesk', { action, args, sessionToken })
      assert.equal(reply.isError, false, `${action}: ${reply.text.slice(0, 600)}`)
      return reply.data
    },
    refuse: (action, args = {}) => mcp.call('egdesk', { action, args, sessionToken }),
  }
}

test('T3 Code의 두 MCP가 EG-Desk 브리지에 붙어, 위키를 고르고 바로잡고 책상에 브리핑을 올린다', async t => {
  const { dir, env: base, root, plugin } = installed({ withDesk: true })
  const dataDir = base.EGDESK_DATA_DIR
  const gemini = await fakeGemini(t, weights)
  const sealed = sealNetwork(dir, gemini.port)
  saveDecisionKey(dataDir, KEY)
  const bridgeEnv = { ...base, ...sealed.env }
  const bridge = await realBridge(t, { ...bridgeEnv, EGDESK_DECISION_RELAY: 'on' })
  const desk = await openDesk(t, bridge)

  // T3 Code 쪽: 앱에 열쇠가 저장된 뒤에 낸 설정이고, 어디에도 열쇠가 없다
  const printed = execFileSync(path.join(plugin, 'bin/egdesk-dev-wiki'), ['t3-mcp-config', '--with-desk'], { cwd: root, env: { ...base, EGDESK_BRIDGE_URL: bridge.url }, encoding: 'utf8' })
  const { EGDESK_NODE, ...outside } = base
  const t3Env = { ...outside, ...sealed.env, EGDESK_DEV_WIKI_DECISION: 'on' }
  assert.equal([printed, ...Object.values(t3Env)].some(text => text.includes(KEY)), false)
  assert.equal(Object.keys(t3Env).some(name => /KEY|TOKEN|SECRET/i.test(name)), false)
  const [wiki, card] = JSON.parse(printed).map(({ server }) => mcpClient(t, { cwd: root, env: { ...t3Env, ...server.env }, command: server.command, args: server.args }))
  const agent = deskAgent(card)
  const setMode = mode => bridge.ask('/decision/mode', { mode })

  await t.test('두 서버가 함께 뜨고 도구 이름이 겹치지 않는다', async () => {
    const servers = [wiki, card]
    assert.deepEqual((await Promise.all(servers.map(mcp => mcp.request('initialize', { protocolVersion: '2025-06-18' })))).map(({ result }) => result.serverInfo.name), ['egdesk-dev-wiki', 'egdesk'])
    const names = (await Promise.all(servers.map(mcp => mcp.request('tools/list')))).map(({ result }) => result.tools.map(tool => tool.name))
    assert.deepEqual([names[0].every(name => name.startsWith('wiki_')), names[1]], [true, ['egdesk']])
  })

  await t.test('사람이 앱에서 동의하기 전에는 아무것도 나가지 않고, 동의하면 앱의 열쇠로 고른다', async () => {
    const before = (await wiki.call('wiki_bootstrap', { topic: TOPIC })).data
    assert.deepEqual([before.selectedBy, gemini.asked.length], ['fallback', 0])
    assert.ok(before.included.includes('protocol/semantic-zoom') && !before.included.includes('concept/ontology'))
    assert.equal((await setMode('on')).data.mode, 'on')
    const { data } = await wiki.call('wiki_bootstrap', { topic: TOPIC, includeBridge: true })
    assert.equal(data.selectedBy, 'decide')
    assert.ok(data.included.includes('concept/ontology') && !data.included.includes('protocol/semantic-zoom'), data.included.join())
    assert.equal(data.bridge.reachable, true)
    assert.equal(gemini.asked.length, 2, '목차에서 한 번, 본문에서 한 번')
    assert.ok(gemini.asked.every(({ key, url, body }) => key === KEY && url === '/v1beta/decisions' && body.model === 'gemini-decision-2'))
    const { decision } = (await wiki.call('wiki_sync')).data
    assert.deepEqual([decision.enabled, decision.inputTokens, decision.costUsd], [true, 2000, 0.0002])
  })

  await t.test('사람이 한 말을 대조한 바로잡음이 앱의 위키에 새 판으로 들어가고, 앱의 점검이 건강하다', async () => {
    const message = '아니요, 표식 아래에만 새로 쓰는 게 맞아요. 위는 건드리지 말고요'
    const target = (await wiki.call('wiki_get', { ids: ['rule/surface-css'] })).data.pages[0]
    const fix = {
      targetId: target.id, baseRev: target.rev, area: 'css', kind: 'rule', title: '새 스타일 자리', readWhen: '새 스타일을 쓸 때', note: '새 구역은 가상 구간 뒤에 연다.', why: '앞 구간이 시험으로 고정돼 있다',
      evidence: { kind: 'said', quote: '표식 아래에만 새로' }, userMessage: message,
    }
    const made = await wiki.call('wiki_record_correction', { ...fix, evidence: { kind: 'said', quote: '위에도 새로 쓰자' } })
    assert.deepEqual([made.isError, made.data.code], [true, 'QUOTE_NOT_IN_OWN'], '하지 않은 말은 근거가 되지 않는다')
    const saved = (await wiki.call('wiki_record_correction', fix)).data
    assert.equal(saved.status, 'pending')
    assert.ok((await wiki.call('wiki_for_files', { paths: ['apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'] })).data.text.includes(fix.note), '적용하기 전에도 곧바로 보인다')
    const body = '새 구역은 가상 구간 뒤에 연다. 앞 구간은 시험으로 고정돼 있어 고치지 않는다.'
    const done = await wiki.call('wiki_apply_correction', { targetId: target.id, baseRev: target.rev, applies: [saved.id], keep: [], note: '새 구역의 자리를 적었다', body, why: '사람이 자리를 정했다' })
    assert.deepEqual([done.isError, done.data.status, done.data.closed], [false, 'applied', [saved.id]], done.text)

    const { createAgentWikiRuntime } = await import(path.join(HELPER_DIR, 'agent-wiki-runtime.mjs'))
    const runtime = createAgentWikiRuntime({ dataDir })
    try {
      assert.equal(runtime.storeAgentIds?.().some(id => id.includes('t3-index')) ?? false, false, '보조 파일은 에이전트가 아니다')
      const store = runtime.getStore('egdesk-dev-wiki')
      const page = store.getPage(target.id)
      assert.deepEqual([page.revision, page.correctedBy], [target.rev + 1, 'user'])
      assert.ok(JSON.stringify(page).includes(body))
      assert.equal(store.auditWikiHealth().healthy, true)
    } finally { runtime.close?.() }
    for (const text of [message, fix.evidence.quote]) assert.equal(bytesContain(dataDir, text), false, '말은 저장하지 않는다')
  })

  let cards
  await t.test('지침과 세션 토큰 없이는 책상에 손대지 못하고, 긴 글은 카드로 올리지 못한다', async () => {
    assert.equal((await agent.raw({ action: 'desk_inspect', args: {} })).data.error.code, 'GUIDANCE_REQUIRED')
    const { data } = await agent.begin()
    assert.deepEqual([data.mode, data.context.reachable], ['guidance', true])
    assert.match(data.sessionToken, /^egd-sess-[0-9a-f]{32}$/)
    assert.equal((await agent.raw({ action: 'desk_inspect', args: {} })).data.error.code, 'SESSION_TOKEN_REQUIRED')
    assert.equal((await agent.raw({ action: 'desk_inspect', args: {}, sessionToken: `egd-sess-${'0'.repeat(32)}` })).data.error.code, 'INVALID_SESSION_TOKEN')
    const wall = await agent.refuse('desk_annotate', { kind: 'memo', text: '브리핑 대신 길게 적은 보고서예요. '.repeat(30) })
    assert.ok(wall.isError && wall.text.includes('anti-text-dump'))
    assert.equal(desk.board.cards.length, 0)
  })

  await t.test('책상을 읽고, 카드 둘을 만들어 이름표로 잇고 한 묶음으로 모은다', async () => {
    const seen = await agent.run('desk_inspect')
    assert.deepEqual([seen.live, seen.cards.length], [true, 0])
    const undoGroupId = 'answer-brief'
    const make = (title, anchorIds, left, right) => agent.run('desk_annotate', {
      kind: 'widget', undoGroupId, autoAvoidOverlap: true, placementIntent: { ...(anchorIds ? { anchorIds, relation: 'explain-anchor' } : { relation: 'auto' }), topic: title },
      spec: { widgetType: 'compare', title, left, right },
    })
    const first = await make('열쇠가 있는 곳', null, { heading: 'EG-Desk', points: ['결정 모델 API 열쇠'] }, { heading: 'T3 Code', points: ['구독제 로그인'] })
    const second = await make('맡는 일', [first.createdId], { heading: 'EG-Desk', points: ['위키 쪽 고르기'] }, { heading: 'T3 Code', points: ['글 쓰기와 구현'] })
    cards = [first.createdId, second.createdId]
    assert.equal(new Set(cards).size, 2)
    const plain = await agent.refuse('desk_connect', { from: cards[0], to: cards[1], label: '' })
    assert.ok(plain.isError && plain.text.includes('decorative-arrow-blocked'), '이름표 없는 화살표는 막는다')
    await agent.run('desk_connect', { from: cards[0], to: cards[1], label: '역할 분리', undoGroupId })
    const framed = await agent.run('desk_arrange', { undoGroupId, frames: [{ action: 'create', subjectId: 'answer-brief', label: 'T3 Code 연결', cardIds: cards }] })
    assert.equal(framed.frameIds.length, 1)
    const after = await agent.run('desk_inspect')
    assert.deepEqual([after.cards.map(item => item.id), after.connectors.length, after.frames[0].cardIds], [cards, 1, cards])
  })

  await t.test('줄이 어긋난 카드는 strictAlignment로만 걸리고, 검사가 준 고침을 그대로 부르면 통과한다', async () => {
    const check = async extra => (await agent.run('desk_audit_visual', { cardIds: cards, goal: '열쇠와 맡는 일을 나눈 그림', runDecisionAudit: false, ...extra })).audit
    const sent = gemini.asked.length
    assert.deepEqual([(await check({})).status, (await check({ strictAlignment: true })).geometryAudit.defectCount], ['layer_a_only', 0])
    const { x, y } = desk.board.cards[1]
    await agent.run('desk_arrange', { placements: [{ cardId: cards[1], x, y: y + 14 }] })
    assert.equal((await check({})).geometryAudit.defectCount, 0)
    const crooked = await check({ strictAlignment: true })
    assert.deepEqual([crooked.pass, crooked.geometryAudit.defects.map(item => item.code)], [false, ['card_misalignment']])
    const repair = crooked.repairSuggestions[0]
    await agent.run(repair.tool, repair.args)
    assert.equal(desk.board.cards[1].y, y)
    assert.deepEqual([(await check({ strictAlignment: true })).geometryAudit.defectCount, gemini.asked.length], [0, sent], '이 검사는 바깥에 묻지 않는다')
  })

  await t.test('마지막 검수는 앱의 같은 열쇠로 결정 모델에 묻는다', async () => {
    const sent = gemini.asked.length
    const { audit } = await agent.run('desk_audit_visual', { cardIds: cards, goal: '열쇠와 맡는 일을 나눈 그림', evidenceItems: ['API 열쇠는 앱에만 있다'], strictAlignment: true })
    assert.deepEqual([audit.status, audit.pass, audit.decisionCalls, gemini.asked.length - sent], ['pass', true, 1, 1], JSON.stringify(audit).slice(0, 800))
    assert.equal(gemini.asked.at(-1).key, KEY)
  })

  await t.test('동의를 거두면 두 MCP 모두 바깥에 묻지 않고, 다른 사이트의 부름은 막힌다', async () => {
    const sent = gemini.asked.length
    await setMode('off')
    const local = (await wiki.call('wiki_bootstrap', { topic: TOPIC })).data
    assert.equal(local.selectedBy, 'fallback')
    assert.ok(local.included.includes('protocol/semantic-zoom'))
    const { audit } = await agent.run('desk_audit_visual', { cardIds: cards })
    assert.deepEqual([audit.pass, audit.decisionError.code], [false, 'decision_mode_off'])
    await setMode('on')
    const work = { v: 1, stage: 'delegate', pages: [{ id: 'a', text: 'a - b' }], work: '일' }
    const site = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }
    assert.deepEqual([(await bridge.ask('/v1/decision/select', work, site)).status, (await bridge.ask('/v1/desk/inspect', undefined, site)).status], [403, 403])
    assert.equal(gemini.asked.length, sent)
  })

  await t.test('책상 창이 닫히면 만들었다고 하지 않고, 브리지가 꺼지면 위키는 이 컴퓨터 안에서 고른다', async () => {
    await desk.close()
    const closed = await agent.refuse('desk_annotate', { kind: 'memo', text: '창이 없을 때' })
    assert.ok(closed.isError && closed.text.includes('DESK_SURFACE_OFFLINE'), closed.text)
    await bridge.stop()
    const local = await wiki.call('wiki_bootstrap', { topic: TOPIC, includeBridge: true })
    assert.deepEqual([local.isError, local.data.selectedBy, local.data.bridge.reachable], [false, 'fallback', false])
    assert.ok(local.data.included.includes('protocol/semantic-zoom'))
    assert.equal((await agent.refuse('desk_inspect')).isError, true)
  })

  await t.test('중계 스위치를 켜지 않은 브리지에는 그 길이 없다', async t => {
    const sent = gemini.asked.length
    const plain = await realBridge(t, bridgeEnv)
    assert.equal((await plain.ask('/decision/status')).data.mode, 'on', '동의와 열쇠는 그대로 저장돼 있다')
    assert.equal((await plain.ask('/v1/decision/select', { v: 1, stage: 'delegate', pages: [{ id: 'a', text: 'a - b' }], work: '일' })).status, 404)
    assert.equal(gemini.asked.length, sent)
    assert.equal(plain.log.includes(KEY), false)
  })

  await t.test('열쇠는 앱의 설정 파일에만 있고, 이 컴퓨터 밖이나 사람이 쓰는 앱으로 가려는 연결은 없었다', async () => {
    for (const mcp of [wiki, card]) assert.deepEqual([await mcp.close(), mcp.stderr, mcp.lines.some(line => line.includes(KEY))], [0, '', false])
    assert.equal(bridge.log.includes(KEY), false)
    const holding = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && fs.readFileSync(path.join(entry.parentPath, entry.name)).includes(KEY)).map(entry => entry.name)
    assert.deepEqual(holding, ['gemini-decision-key.txt'])
    assert.equal(sealed.blocked(), '')
    execFileSync(process.execPath, ['-e', "fetch('http://example.test').catch(() => {})"], { env: { ...base, ...sealed.env } })
    assert.equal(sealed.blocked(), 'example.test:80\n', '막는 장치가 실제로 돈다')
  })
})

test('중계는 앱에 저장된 열쇠로만 묻는다: 환경변수에만 있는 열쇠는 앱의 결정 모델이 무엇이든 쓰지 않는다', async t => {
  const { dir, env: base } = installed()
  const gemini = await fakeGemini(t, () => ({}))
  const sealed = sealNetwork(dir, gemini.port)
  const ask = { v: 1, stage: 'delegate', pages: [{ id: 'a', text: 'a - b' }], work: '일' }
  const outside = ['AI', 'za', 'onlyInTheEnvironment0123456789'].join('')
  for (const provider of ['openai', 'gemini']) {
    const dataDir = path.join(dir, provider)
    fs.mkdirSync(dataDir, { mode: 0o700 })
    const bridge = await realBridge(t, { ...base, ...sealed.env, EGDESK_DATA_DIR: dataDir, EGDESK_DECISION_RELAY: 'on', EGDESK_DECISION_PROVIDER: provider, GEMINI_API_KEY: outside })
    assert.equal((await bridge.ask('/decision/mode', { mode: 'on' })).data.mode, 'on')
    const bare = await bridge.ask('/v1/decision/select', ask)
    assert.deepEqual([bare.status, bare.data, gemini.asked.length], [409, { ok: false, code: 'not_configured', dispatched: false }, 0], provider)
    await bridge.stop()
    saveDecisionKey(dataDir, KEY)
    const saved = await realBridge(t, { ...base, ...sealed.env, EGDESK_DATA_DIR: dataDir, EGDESK_DECISION_RELAY: 'on', EGDESK_DECISION_PROVIDER: provider, GEMINI_API_KEY: outside })
    assert.equal((await saved.ask('/v1/decision/select', ask)).status, 200, provider)
    assert.deepEqual(gemini.asked.splice(0).map(({ key }) => key), [KEY], provider)
    await saved.stop()
  }
  assert.equal(sealed.blocked(), '')
})
