// 임시 이름: 첫 호출 지침(`{}`) 규칙 절 예산 시험 (P5T).
// 문서를 크게 늘려도 지침이 도구 출력 한도 안에 들고, 잘렸을 때 표시와 전체 읽는 법이 있으며,
// 짧은 문서에서는 전과 같은 원문 전체가 실리는지 확인한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  EGDESK_GUIDANCE_ACTIONS_LEVELS,
  EGDESK_GUIDANCE_CARDS_BUDGET_BYTES,
  EGDESK_GUIDANCE_OUTPUT_MARGIN,
  EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
  EGDESK_GUIDANCE_RULES_COMFORT_BYTES,
  EGDESK_GUIDANCE_RUNS_MAX,
  buildGuidanceActionsNote,
  compactActionsForGuidance,
  createEgdeskMcpServer,
  fitEgdeskWorkingRulesToBudget,
  fitGuidanceContextToBudget,
  loadEgdeskWorkingRules,
  skeletonSchema,
  trimSchemaProse,
} from './egdesk-mcp-core.mjs'
import { BROWSER_TOOL_SPECS } from './egdesk-browser-tool-runtime.mjs'
import { createClaudeSingleToolMcp, createCodexSingleToolController } from './egdesk-engine-single-mcp.mjs'
import { CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, claudeToolResultBound } from './egdesk-claude-limits.mjs'

const unreachable = async () => { throw new Error('bridge down (test)') }
// 가짜 fetchImpl 만 쓰지만, 혹시 새어 나가도 라이브 브리지(39218)가 아니라 시험 전용 포트로 향하게 한다.
const TEST_PORT = 39681
const byteLength = text => Buffer.byteLength(text, 'utf8')

const THREAD_TOOLS = [
  {
    type: 'function',
    name: 'egdesk_list_context',
    description: 'List room-scoped context sources',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    type: 'function',
    name: 'egdesk_read_source',
    description: 'Read one room-scoped source',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['sourceId'],
      properties: { sourceId: { type: 'string' } },
    },
  },
]

// 가짜 문서(readFile 주입). spatialLines 로 "Figma-Style" 절 길이를 키운다.
function fakeDocs({ spatialLines = 6, spatialLine = n => `- Rule ${n}: keep the artboard color, id and size consistent. 규칙 ${n}번: 아트보드 색, id, 크기를 일관되게 유지한다.` } = {}) {
  const spatial = Array.from({ length: spatialLines }, (_, i) => spatialLine(i + 1)).join('\n')
  const files = {
    'egdesk-desk-briefing/SKILL.md': [
      '# Desk Briefing', '', 'Intro line.', '',
      '## 3-Question Self-Gate', '', '1. Who is asking?', '2. What is on the board?', '3. What changes?', '',
      '## Figma-Style Spatial Design Principles', '', spatial, '',
      '## Tail', '', 'not a rule section', '',
    ].join('\n'),
    'EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md': [
      '# Design', '', '### 브리핑 원리 5계명', '', '1. 하나', '2. 둘', '3. 셋', '4. 넷', '5. 다섯', '', '### 다음 절', '', '무관', '',
    ].join('\n'),
    'egdesk-visual-brief/SKILL.md': ['# Visual Brief', '', '> Sunset: this skill is being replaced.', '', 'body', ''].join('\n'),
  }
  return {
    files,
    readFile(absPath) {
      for (const [suffix, content] of Object.entries(files)) {
        if (String(absPath).endsWith(suffix)) return content
      }
      throw new Error(`unexpected read: ${absPath}`)
    },
    spatialText: `## Figma-Style Spatial Design Principles\n\n${spatial}`,
  }
}

// 실제 저장소 문서를 읽어 "모든 절의 본문을 factor 배로 늘린" 문서로 돌려준다(절 머리글은 그대로, 본문 줄을 되풀이).
// 문서가 커져도 지침이 한도를 넘지 않는지 보려는 시험용이며, 실제 문서 내용에 기대어 절 구조·행 범위를 그대로 쓴다.
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REAL_DOCS = Object.freeze({
  'egdesk-desk-briefing/SKILL.md': 'docs/skills/egdesk-desk-briefing/SKILL.md',
  'EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md': 'docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md',
  'egdesk-visual-brief/SKILL.md': 'docs/skills/egdesk-visual-brief/SKILL.md',
})
function growSections(markdown, factor) {
  const out = []
  let body = []
  const flush = () => {
    for (let i = 0; i < factor; i++) out.push(...body)
    body = []
  }
  for (const line of markdown.split('\n')) {
    if (/^#{1,6}\s/.test(line)) {
      flush()
      out.push(line)
    } else {
      body.push(line)
    }
  }
  flush()
  return out.join('\n')
}
function grownRealDocs(factor) {
  const files = Object.fromEntries(Object.entries(REAL_DOCS).map(([suffix, rel]) => [suffix, growSections(readFileSync(path.join(APP_ROOT, rel), 'utf8'), factor)]))
  return {
    files,
    readFile(absPath) {
      for (const [suffix, content] of Object.entries(files)) {
        if (String(absPath).endsWith(suffix)) return content
      }
      throw new Error(`unexpected read: ${absPath}`)
    },
  }
}

async function guidanceViaCore(readFile, options = {}) {
  const server = createEgdeskMcpServer({ port: TEST_PORT, fetchImpl: unreachable, readFile, ...options })
  const result = await server.callTool('egdesk', {})
  assert.notEqual(result.isError, true)
  return { result, body: JSON.parse(result.content[0].text) }
}

async function guidanceViaClaude(readFile) {
  const mcp = createClaudeSingleToolMcp({ threadId: 'thr-p5t', tools: THREAD_TOOLS, bridgePort: TEST_PORT, env: {}, fetchImpl: unreachable, readFile })
  const reply = await mcp.handle({
    type: 'control_request',
    request_id: 'req-guide',
    request: {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    },
  })
  const result = reply.write.response.response.mcp_response.result
  return { result, body: JSON.parse(result.content[0].text) }
}

test('P5T: current SKILL.md guidance on the Claude path stays inside the tool-output limit (not replaced by EGDESK_TOOL_OUTPUT_LIMIT)', async () => {
  const { result, body } = await guidanceViaClaude(undefined)
  assert.equal(result.isError, undefined)
  assert.equal(body.mode, 'guidance')
  assert.ok(claudeToolResultBound(result) <= Math.floor(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS * EGDESK_GUIDANCE_OUTPUT_MARGIN))
  assert.ok(body.rules.sections.length >= 5)
})

test('the Antigravity inline limit stays in one session and preserves a small live selection', async t => {
  let serverCode = null
  const visibleCards = [0.88, 0.55].map((seenPart, i) => ({
    cardId: 'visible-card-' + i, kind: 'widget', title: '견적서 확인할 항목과 오늘의 할 일'.repeat(2), inView: false, seenPart,
  }))
  const selectedCards = [{ cardId: 'panned-away', kind: 'browser', title: '열어 둔 파일', inView: false, side: '위쪽' }]
  const server = createEgdeskMcpServer({ port: TEST_PORT, fetchImpl: unreachable, getServerCode: () => serverCode, getGuidanceContext: async () => ({
    reachable: true, screenOpen: true, ontologyMapReady: true,
    board: { id: 'room', title: '작업판' }, boardRead: true, selectedCardsRead: true, visibleCardsRead: true,
    visibleCards, selectedCards, visibleCardsCount: visibleCards.length,
    screenEvidence: { source: 'desk_inspect', image: false, onCanvas: 17, inView: 0, partial: 2 },
    note: '현재 책상 17장 중 화면에 일부만 걸친 카드가 두 장 있습니다. 화면 이미지는 확인하지 않았습니다.',
    ongoingWorkRead: true, ongoingWork: { activeRuns: [] },
  }) })
  t.after(() => server.dispose())
  await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
    clientInfo: { name: 'antigravity-client', version: 'v1.0.0' },
  } }, { sessionId: 'agy' })
  const ask = async sessionId => (await server.callTool('egdesk', {}, { sessionId })).content[0].text
  const compact = await ask('agy')
  const a = JSON.parse(compact)
  assert.ok(byteLength(compact) < 10240)
  assert.deepEqual(a.context.visibleCards, visibleCards)
  assert.deepEqual(a.context.selectedCards, selectedCards)
  const full = JSON.parse(await ask('different-client'))
  assert.notEqual(a.sessionToken, full.sessionToken)
  assert.equal(full.actions.find(entry => entry.action === 'desk_arrange').argsSchema.type, 'object')
  assert.deepEqual(a.actions.map(entry => entry.action), full.actions.map(entry => entry.action))
  assert.equal(a.serverCode, undefined)
  serverCode = { status: 'changed', loaded: 'a'.repeat(40), commit: 'b'.repeat(40), reconnectRequired: true,
    note: '책상 연결이 이전 판입니다. 배치는 desk_inspect로 확인하고 하던 요청을 마친 뒤 T3 Code에서 이 MCP를 다시 연결하세요.' }
  const afterUpdate = await ask('agy')
  assert.ok(byteLength(afterUpdate) < 10240)
  const current = JSON.parse(afterUpdate)
  assert.deepEqual(current.serverCode, serverCode)
  assert.equal(current.sessionToken, a.sessionToken)
  assert.deepEqual(current.context.screenEvidence, a.context.screenEvidence)
  assert.deepEqual(current.context.visibleCards, visibleCards)
  assert.deepEqual(current.context.selectedCards, selectedCards)
  assert.deepEqual(current.actions.map(entry => entry.action), a.actions.map(entry => entry.action))
})

test('P5T: a short document keeps the same full original text with no truncation fields (core default path)', async () => {
  const docs = fakeDocs()
  const { body } = await guidanceViaCore(docs.readFile)
  const spatial = body.rules.sections.find(s => s.title === 'Figma-Style Spatial Design Principles')
  assert.equal(spatial.text, docs.spatialText.trim())
  for (const section of body.rules.sections) {
    assert.equal(section.truncated, undefined, section.title)
    assert.equal(section.readFull, undefined, section.title)
  }
  assert.equal(body.rules.truncated, undefined)
  assert.equal(body.rules.readFullHow, undefined)
  // fit 함수는 예산 이하이면 입력 객체를 그대로 돌려준다(전과 같은 출력).
  const loaded = loadEgdeskWorkingRules({ readFile: docs.readFile })
  assert.equal(fitEgdeskWorkingRulesToBudget(loaded), loaded)
  assert.deepEqual(body.rules, JSON.parse(JSON.stringify(loaded)))
})

test('P5T: a short document is also fully included on the Claude path under the limit', async () => {
  const docs = fakeDocs()
  const { result, body } = await guidanceViaClaude(docs.readFile)
  assert.equal(result.isError, undefined)
  assert.equal(body.rules.truncated, undefined)
  assert.equal(body.rules.sections.find(s => s.title === 'Figma-Style Spatial Design Principles').text, docs.spatialText.trim())
})

test('P5T: a hugely grown document on the Claude path still fits the limit, with truncation marks and how to read the full text', async () => {
  const docs = fakeDocs({ spatialLines: 4000 })
  assert.ok(byteLength(docs.files['egdesk-desk-briefing/SKILL.md']) > 400_000)
  const { result, body } = await guidanceViaClaude(docs.readFile)
  assert.equal(result.isError, undefined, 'must not be replaced by EGDESK_TOOL_OUTPUT_LIMIT')
  assert.equal(body.mode, 'guidance')
  const bound = claudeToolResultBound(result)
  assert.ok(bound <= Math.floor(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS * EGDESK_GUIDANCE_OUTPUT_MARGIN), `bound ${bound}`)

  const spatial = body.rules.sections.find(s => s.title === 'Figma-Style Spatial Design Principles')
  assert.equal(spatial.truncated, true)
  assert.equal(spatial.source, 'docs/skills/egdesk-desk-briefing/SKILL.md')
  assert.deepEqual(spatial.readFull.file, 'docs/skills/egdesk-desk-briefing/SKILL.md')
  assert.ok(Number.isSafeInteger(spatial.readFull.startLine) && spatial.readFull.endLine > spatial.readFull.startLine)
  assert.match(spatial.text, /\[잘림:[^\]]*SKILL\.md/)
  assert.equal(body.rules.truncated, true)
  assert.match(body.rules.readFullHow, /readFull\.file/)
  assert.match(body.rules.readFullHow, /egdesk_read_source/)

  // 실린 부분은 문서 원문의 앞부분 그대로(규칙을 새로 쓰지 않는다).
  const shown = spatial.text.slice(0, spatial.text.lastIndexOf('\n[잘림:'))
  assert.ok(docs.spatialText.startsWith(shown), 'shown text must be a verbatim prefix of the document section')

  // 잘림 표시 줄이 원문 크기(줄 수·바이트)와 실린 줄 수, 전체를 읽을 파일과 행 범위를 정확히 말한다.
  // (앞 작업자의 단언 `spatial.totalBytes > spatial.shownBytes`, `byteLength(shown) === spatial.shownBytes` 를 같은 사실을 더 직접 검증하는 것으로 바꿈:
  //  숫자를 JSON 필드로 한 번 더 싣던 것을 표시 줄 하나로 줄였고, 표시 줄의 숫자가 실제 문서와 같음을 확인한다.)
  const fullSection = docs.spatialText.trim()
  const mark = /\[잘림: 원문 (\d+)줄\((\d+)바이트\) 중 앞 (\d+)줄만 실음\. 전체: (\S+) (\d+)-(\d+)행\]$/.exec(spatial.text)
  assert.ok(mark, spatial.text.slice(-200))
  assert.equal(Number(mark[1]), fullSection.split('\n').length)
  assert.equal(Number(mark[2]), byteLength(fullSection))
  assert.ok(Number(mark[2]) > byteLength(shown), 'total bytes must exceed shown bytes')
  assert.equal(Number(mark[3]), shown.split('\n').length)
  assert.equal(mark[4], spatial.readFull.file)
  assert.equal(Number(mark[5]), spatial.readFull.startLine)
  assert.equal(Number(mark[6]), spatial.readFull.endLine)

  // 읽는 방법의 행 범위가 실제 문서의 그 절과 일치한다.
  const docLines = docs.files['egdesk-desk-briefing/SKILL.md'].split('\n')
  assert.equal(docLines[spatial.readFull.startLine - 1], '## Figma-Style Spatial Design Principles')
  assert.match(docLines[spatial.readFull.endLine - 1], /^- Rule 4000:/)

  // 작은 절은 온전히 남는다.
  const gate = body.rules.sections.find(s => s.title === '3-Question Self-Gate')
  assert.equal(gate.truncated, undefined)
  assert.match(gate.text, /3\. What changes\?/)
})

test('P5T: a hugely grown document on the core default path is bounded by the static rules budget with truncation marks', async () => {
  const docs = fakeDocs({ spatialLines: 4000 })
  const { body } = await guidanceViaCore(docs.readFile)
  const total = body.rules.sections.reduce((sum, s) => sum + byteLength(s.text), 0)
  assert.ok(total <= EGDESK_GUIDANCE_RULES_BUDGET_BYTES, `rules text ${total}`)
  const spatial = body.rules.sections.find(s => s.title === 'Figma-Style Spatial Design Principles')
  assert.equal(spatial.truncated, true)
  assert.ok(spatial.readFull.file)
  assert.equal(body.rules.truncated, true)
})

test('P5T: a single enormous line is cut on a code-point boundary and still carries the mark', () => {
  const longLine = '가'.repeat(20000)
  const rules = {
    sources: [],
    sections: [{ source: 'docs/x.md', title: 'Huge', text: longLine }, { source: 'docs/y.md', title: 'Small', text: 'small rule' }],
  }
  const fitted = fitEgdeskWorkingRulesToBudget(rules, { budgetBytes: 1000 })
  const huge = fitted.sections[0]
  assert.equal(huge.truncated, true)
  assert.ok(byteLength(huge.text) <= 1000, `bytes ${byteLength(huge.text)}`)
  assert.ok(!huge.text.includes('\uFFFD'))
  assert.match(huge.text, /\[잘림:/)
  assert.deepEqual(huge.readFull, { file: 'docs/x.md' })
  assert.equal(fitted.sections[1].text, 'small rule')
  assert.equal(fitted.sections[1].truncated, undefined)
})

test('P5T: when the rest of the guidance alone exceeds the limit the rules are not needlessly cut', async () => {
  const docs = fakeDocs({ spatialLines: 40 })
  const bigActions = Array.from({ length: 5 }, (_, i) => ({
    action: `big_action_${i}`,
    group: 'egdesk',
    description: 'x'.repeat(3000),
    argsSchema: { type: 'object', properties: {} },
    async execute() { return { content: [] } },
  }))
  const { body } = await guidanceViaCore(docs.readFile, { customActions: bigActions, guidanceOutputLimitTokens: CLAUDE_MCP_OUTPUT_LIMIT_TOKENS })
  assert.equal(body.rules.truncated, undefined)
  assert.ok(body.actions.every(item => item.argsSchema?.type === 'object'))
  assert.deepEqual(body.context.screenEvidence, { source: 'unavailable', image: false })
})

test('P5T: the real SKILL.md and design docs grown to 1x, 2x and 8x keep the Claude-path guidance inside the limit (no EGDESK_TOOL_OUTPUT_LIMIT)', async () => {
  const realSkillBytes = byteLength(readFileSync(path.join(APP_ROOT, REAL_DOCS['egdesk-desk-briefing/SKILL.md']), 'utf8'))
  const limitTarget = Math.floor(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS * EGDESK_GUIDANCE_OUTPUT_MARGIN)
  for (const factor of [1, 2, 8]) {
    const docs = grownRealDocs(factor)
    // 늘린 문서가 정말 그만큼 커졌는지(시험이 헛돌지 않게)
    assert.ok(byteLength(docs.files['egdesk-desk-briefing/SKILL.md']) >= realSkillBytes * factor * 0.85, `factor ${factor} must really grow the SKILL.md`)

    const { result, body } = await guidanceViaClaude(docs.readFile)
    assert.equal(result.isError, undefined, `factor ${factor}: must not be replaced by EGDESK_TOOL_OUTPUT_LIMIT`)
    assert.equal(body.mode, 'guidance')
    const bound = claudeToolResultBound(result)
    assert.ok(bound <= limitTarget, `factor ${factor}: bound ${bound} > ${limitTarget}`)
    assert.ok(bound <= CLAUDE_MCP_OUTPUT_LIMIT_TOKENS, `factor ${factor}: bound ${bound} over the hard limit`)
    // 규칙 절 5개(문서 4 + 경계 1)는 문서가 얼마나 커져도 모두 남고, 모두 원문 앞부분으로 시작한다.
    assert.ok(body.rules.sections.length >= 5, `factor ${factor}`)
    const figma = body.rules.sections.find(s => s.title === 'Figma-Style Spatial Design Principles')
    assert.ok(figma && figma.text.startsWith('## Figma-Style Spatial Design Principles'), `factor ${factor}`)
    if (factor >= 2) {
      // 2배 이상이면 잘린 절이 있고, 잘림 표시와 전체 읽는 법이 반드시 함께 있다.
      const truncated = body.rules.sections.filter(s => s.truncated === true)
      assert.ok(truncated.length >= 1, `factor ${factor}: something must be truncated`)
      for (const section of truncated) {
        assert.match(section.text, /\n\[잘림: 원문 \d+줄\(\d+바이트\) 중 .+ 전체: \S+ \d+-\d+행\]$/, section.title)
        assert.ok(section.readFull.file && section.readFull.startLine <= section.readFull.endLine, section.title)
      }
      assert.equal(body.rules.truncated, true)
      assert.ok(body.rules.readFullHow.length > 40)
    }

    // 한도가 없는 기본 경로는 정적 예산으로 묶인다(문서가 커져도 규칙 원문 합계가 예산 이하).
    const core = await guidanceViaCore(docs.readFile)
    const total = core.body.rules.sections.reduce((sum, section) => sum + byteLength(section.text), 0)
    assert.ok(total <= EGDESK_GUIDANCE_RULES_BUDGET_BYTES, `factor ${factor}: default path rules ${total} > ${EGDESK_GUIDANCE_RULES_BUDGET_BYTES}`)
  }
})

// ---- 카드 목록 예산(R2: 카드가 많아도 지침이 한도 안에 전달되어야 한다) ----

const jsonResponse = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

// 데스크 상태만 주는 가짜 브리지: 이 보드(board-a) 카드 count 장 + 다른 보드(board-b) 카드 1장. titleOf 로 제목 길이를 바꾼다.
function deskBridge({ count, titleOf = i => `카드 제목 ${i}`, selectedIndexes = [], extraState = {} }) {
  const cards = Array.from({ length: count }, (_, i) => ({ id: `card-${i}`, type: 'memo', boardId: 'board-a', title: titleOf(i) }))
  cards.push({ id: 'card-other', type: 'memo', boardId: 'board-b', title: '다른 보드 비밀 제목' })
  const state = {
    activeBoardId: 'board-a',
    desk: { selectedCardIds: selectedIndexes.map(i => `card-${i}`) },
    cards,
    ...extraState,
  }
  return async url => (new URL(url).pathname === '/v1/desk/current'
    ? jsonResponse({ generation: 1, state })
    : new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'Content-Type': 'application/json' } }))
}

async function claudeGuidanceWith(fetchImpl) {
  const mcp = createClaudeSingleToolMcp({ threadId: 'thr-cards', tools: THREAD_TOOLS, bridgePort: TEST_PORT, env: {}, fetchImpl })
  const reply = await mcp.handle({
    type: 'control_request',
    request_id: 'req-guide',
    request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } } },
  })
  const result = reply.write.response.response.mcp_response.result
  return { result, text: result.content[0].text, body: result.isError ? null : JSON.parse(result.content[0].text) }
}

test('P5T: fitGuidanceContextToBudget leaves a short context alone (same object) and cuts long lists with selected/focused cards first, in original order', () => {
  const small = { note: 'n', visibleCards: [{ cardId: 'a', kind: 'memo', title: 'A' }], visibleCardsCount: 1, selectedCards: [], ongoingWork: { activeRuns: [] } }
  assert.equal(fitGuidanceContextToBudget(small), small)

  const visibleCards = Array.from({ length: 60 }, (_, i) => ({ cardId: `c${i}`, kind: 'memo', title: `제목 ${i} ${'가'.repeat(20)}`, ...(i === 40 ? { selected: true } : {}), ...(i === 55 ? { focused: true } : {}) }))
  const selectedCards = [{ cardId: 'c40', kind: 'memo', title: visibleCards[40].title }]
  const context = { note: '원래 안내', visibleCards, visibleCardsCount: 60, selectedCards, ongoingWork: { activeRuns: Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, title: `작업 ${i}`, status: 'running' })) } }
  const fitted = fitGuidanceContextToBudget(context, { cardsBudgetBytes: 1200, listActionName: 'egdesk_list_context' })

  assert.notEqual(fitted, context)
  assert.ok(Buffer.byteLength(JSON.stringify([fitted.visibleCards, fitted.selectedCards])) <= 1200)
  const kept = fitted.visibleCards.map(card => card.cardId)
  assert.ok(kept.includes('c40') && kept.includes('c55'), 'selected and focused cards come first')
  assert.deepEqual(kept, [...kept].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))), 'original order is kept')
  assert.deepEqual(fitted.selectedCards.map(card => card.cardId), ['c40'])
  assert.equal(fitted.visibleCardsCount, 60, 'the count stays the number of cards read')
  assert.equal(fitted.visibleCardsTruncated, true)
  assert.equal(fitted.visibleCardsOmitted, 60 - kept.length)
  assert.match(fitted.note, /원래 안내/)
  assert.match(fitted.note, new RegExp(`60개 중 ${kept.length}개만 실었습니다`))
  assert.match(fitted.note, /egdesk_list_context action/)
  assert.equal(fitted.ongoingWork.activeRuns.length, EGDESK_GUIDANCE_RUNS_MAX)
  assert.equal(fitted.ongoingWork.activeRunsOmitted, 30 - EGDESK_GUIDANCE_RUNS_MAX)
  // 입력은 바뀌지 않는다.
  assert.equal(context.visibleCards.length, 60)
  assert.equal(context.ongoingWork.activeRuns.length, 30)
})

test('P5T: on the Claude path the guidance stays deliverable for any number of cards (0, 20, 60 and long titles), keeps the other room out, and keeps every rules section', async () => {
  const limitTarget = Math.floor(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS * EGDESK_GUIDANCE_OUTPUT_MARGIN)
  const longTitle = i => `긴 제목 ${i} ${'가나다라마바사'.repeat(20)}`
  for (const [label, options] of [
    ['0 cards', { count: 0 }],
    ['20 cards', { count: 20 }],
    ['60 cards', { count: 60 }],
    ['60 cards with 140-char titles', { count: 60, titleOf: longTitle }],
    ['60 cards, one selected far down the list', { count: 60, selectedIndexes: [55] }],
  ]) {
    const { result, text, body } = await claudeGuidanceWith(deskBridge(options))
    assert.equal(result.isError, undefined, `${label}: must be delivered, got ${text.slice(0, 160)}`)
    assert.ok(claudeToolResultBound(result) <= limitTarget, `${label}: bound ${claudeToolResultBound(result)} > ${limitTarget}`)
    assert.equal(body.mode, 'guidance')
    assert.equal(body.rules.sections.length >= 5, true, label)
    assert.equal(text.includes('다른 보드 비밀 제목'), false, label)
    assert.equal(text.includes('card-other'), false, label)
    assert.equal(body.context.visibleCardsCount, options.count, label)
    const cardBytes = Buffer.byteLength(JSON.stringify([body.context.visibleCards, body.context.selectedCards]))
    assert.ok(cardBytes <= EGDESK_GUIDANCE_CARDS_BUDGET_BYTES, `${label}: card lists ${cardBytes}`)
    if (options.count > body.context.visibleCards.length) {
      assert.equal(body.context.visibleCardsTruncated, true, label)
      assert.equal(body.context.visibleCardsOmitted, options.count - body.context.visibleCards.length, label)
      assert.match(body.context.note, /카드 목록이 길어/, label)
    } else {
      assert.equal(body.context.visibleCardsTruncated, undefined, label)
    }
    if (options.selectedIndexes) {
      assert.ok(body.context.selectedCards.some(card => card.cardId === 'card-55'), `${label}: selected card must stay`)
      assert.ok(body.context.visibleCards.some(card => card.cardId === 'card-55'), label)
    }
  }
})

test('P5T: the Codex controller also delivers the guidance for a board with many cards (no EGDESK_TOOL_OUTPUT_LIMIT)', async () => {
  const responses = []
  const controller = createCodexSingleToolController({
    respond: (id, result) => responses.push({ id, result }),
    bridgePort: TEST_PORT,
    env: {},
    fetchImpl: deskBridge({ count: 60 }),
  })
  try {
    assert.equal(controller.bindThread('thr-codex-cards', controller.wrapThreadParams({ dynamicTools: THREAD_TOOLS }).originalTools), true)
    controller.interceptServerRequest(
      { id: 'rpc-1', method: 'item/tool/call', params: { threadId: 'thr-codex-cards', turnId: 'turn-1', callId: 'call-1', tool: 'egdesk', arguments: {} } },
      undefined,
      () => assert.fail('guidance must not be delegated to the runtime'),
    )
    for (let i = 0; i < 300 && responses.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(responses.length, 1)
    assert.equal(responses[0].result.success, true, responses[0].result.contentItems[0].text.slice(0, 200))
    const body = JSON.parse(responses[0].result.contentItems[0].text)
    assert.equal(body.mode, 'guidance')
    assert.equal(body.context.visibleCardsCount, 60)
    assert.equal(body.context.visibleCardsTruncated, true)
    assert.equal(responses[0].result.contentItems[0].text.includes('다른 보드 비밀 제목'), false)
  } finally {
    controller.dispose()
  }
})

// ---- 도구 목록 자체가 길 때(action 목록 줄이기) ----
// 실제 브라우저 도구 사양 16개(전체 약 17.6KB)를 2개 기본 도구에 더한 Claude 스레드 도구 목록. 전체 목록만으로 한도 10,000토큰을 넘는다.
const BROWSER_THREAD_TOOLS = BROWSER_TOOL_SPECS.map(spec => ({ type: 'function', name: spec.name, description: spec.description, inputSchema: spec.inputSchema }))

async function claudeGuidanceWithTools(tools, fetchImpl = unreachable) {
  const mcp = createClaudeSingleToolMcp({ threadId: 'thr-p5t-tools', tools, bridgePort: TEST_PORT, env: {}, fetchImpl })
  const call = async args => {
    const reply = await mcp.handle({
      type: 'control_request',
      request_id: `req-${Math.random().toString(16).slice(2)}`,
      request: { subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: args } } },
    })
    const result = reply.write.response.response.mcp_response.result
    return { result, text: result.content[0].text, body: JSON.parse(result.content[0].text) }
  }
  return { call }
}

test('P5T: compactActionsForGuidance keeps full as the same list, shrinks trim > skeleton > names, and never touches the originals', () => {
  const list = BROWSER_THREAD_TOOLS.map(tool => ({ action: tool.name, group: 'egdesk', description: tool.description, argsSchema: tool.inputSchema }))
  const before = JSON.stringify(list)
  assert.deepEqual([...EGDESK_GUIDANCE_ACTIONS_LEVELS], ['full', 'trim', 'skeleton', 'names'])
  assert.equal(compactActionsForGuidance(list, 'full'), list)
  const sizes = EGDESK_GUIDANCE_ACTIONS_LEVELS.map(level => byteLength(JSON.stringify(compactActionsForGuidance(list, level))))
  for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i] < sizes[i - 1], `level ${EGDESK_GUIDANCE_ACTIONS_LEVELS[i]} must be smaller than the one before: ${sizes}`)
  assert.ok(sizes[0] > 16_000, `the full browser list is the oversized case this test stands for: ${sizes[0]}`)
  assert.equal(JSON.stringify(list), before, 'compaction must not mutate the catalog entries (execution validates against the full schema)')

  const trimmed = compactActionsForGuidance(list, 'trim')
  const skeleton = compactActionsForGuidance(list, 'skeleton')
  const names = compactActionsForGuidance(list, 'names')
  assert.deepEqual(trimmed.map(item => item.action), list.map(item => item.action))
  assert.deepEqual(skeleton.map(item => item.action), list.map(item => item.action))
  assert.deepEqual(names.map(item => item.action), list.map(item => item.action))
  for (const item of trimmed) assert.ok(Array.from(item.description).length <= 200)
  for (const item of skeleton) assert.ok(Array.from(item.description).length <= 100)
  for (const item of names) assert.ok(Array.from(item.description).length <= 80)

  // 필수 인자 이름은 어느 단계에서도 남는다(호출 형태를 알 수 있다).
  const navigate = list.find(item => item.action === 'egdesk_browser_navigate')
  const required = navigate.argsSchema.required
  assert.ok(required.length > 0)
  assert.deepEqual(trimmed.find(item => item.action === navigate.action).argsSchema.required, required)
  assert.deepEqual(skeleton.find(item => item.action === navigate.action).argsSchema.required, required)
  assert.deepEqual(names.find(item => item.action === navigate.action).required, required)
  assert.equal(Object.hasOwn(names[0], 'argsSchema'), false)
})

test('P5T: trimSchemaProse and skeletonSchema drop prose but keep a property that is merely named "description"', () => {
  const schema = {
    type: 'object',
    description: '객체 설명',
    required: ['description', 'mode'],
    additionalProperties: false,
    properties: {
      description: { type: 'string', description: '속성 이름이 description 인 것은 남아야 한다', default: 'x', minLength: 1 },
      title: { type: 'string', title: '제목' },
      mode: { type: 'string', enum: ['a', 'b'], description: '모드', examples: ['a'] },
      nested: { type: 'object', properties: { deep: { type: 'object', properties: { deeper: { type: 'integer', description: 'd' } } } }, required: ['deep'] },
      list: { type: 'array', items: { type: 'string', description: '항목' } },
    },
  }
  const original = JSON.stringify(schema)
  const trimmed = trimSchemaProse(schema)
  assert.equal(JSON.stringify(schema), original, 'input must not change')
  assert.equal(Object.hasOwn(trimmed, 'description'), false)
  assert.deepEqual(trimmed.properties.description, { type: 'string', minLength: 1 }, 'the property named description stays, only its prose goes; validation keywords stay')
  assert.deepEqual(trimmed.properties.title, { type: 'string' })
  assert.deepEqual(trimmed.properties.mode, { type: 'string', enum: ['a', 'b'] })
  assert.deepEqual(trimmed.required, ['description', 'mode'])
  assert.equal(trimmed.additionalProperties, false)
  assert.deepEqual(trimmed.properties.list, { type: 'array', items: { type: 'string' } })

  const skeleton = skeletonSchema(schema)
  assert.deepEqual(Object.keys(skeleton.properties), ['description', 'title', 'mode', 'nested', 'list'])
  assert.deepEqual(skeleton.properties.description, { type: 'string' })
  assert.deepEqual(skeleton.properties.mode, { type: 'string', enum: ['a', 'b'] })
  assert.deepEqual(skeleton.required, ['description', 'mode'])
  assert.deepEqual(skeleton.properties.list, { type: 'array', items: { type: 'string' } })
  assert.deepEqual(skeleton.properties.nested.required, ['deep'])
  assert.deepEqual(skeleton.properties.nested.properties.deep.properties.deeper, {}, 'below depth 2 only the name is kept')
})

test('P5T: buildGuidanceActionsNote is empty for the full list and names the INVALID_ARGS way back to the full schema otherwise', () => {
  assert.equal(buildGuidanceActionsNote('full'), null)
  for (const level of ['trim', 'skeleton', 'names']) {
    const note = buildGuidanceActionsNote(level)
    assert.match(note, /INVALID_ARGS/, level)
    assert.match(note, /전체 argsSchema/, level)
  }
  assert.match(buildGuidanceActionsNote('names'), /required: 필수, optional: 선택/)
  assert.match(buildGuidanceActionsNote('names'), /args 를 \{\} 로 호출하면 실행되지 않고/)
})

test('P5T: a normal two-tool thread keeps the full action list (no note, same entries) with the rules at or above the comfort share', async () => {
  const { call } = await claudeGuidanceWithTools(THREAD_TOOLS)
  const { result, body } = await call({})
  assert.equal(result.isError, undefined)
  assert.equal(body.actionsNote, undefined)
  assert.deepEqual(body.actions.map(item => item.action), THREAD_TOOLS.map(tool => tool.name))
  for (const [i, tool] of THREAD_TOOLS.entries()) {
    assert.equal(body.actions[i].description, tool.description)
    assert.deepEqual(body.actions[i].argsSchema, tool.inputSchema)
  }
  const rulesBytes = body.rules.sections.reduce((sum, section) => sum + byteLength(section.text), 0)
  assert.ok(rulesBytes >= EGDESK_GUIDANCE_RULES_COMFORT_BYTES - 400, `rules text ${rulesBytes}`)
})

test('P5T: a Claude thread with the 16 browser tools on top (full list alone is ~17.6KB) still gets the guidance, with a shortened action list and a way back to the full schema', async () => {
  const tools = [...THREAD_TOOLS, ...BROWSER_THREAD_TOOLS]
  const { call } = await claudeGuidanceWithTools(tools)
  const { result, text, body } = await call({})
  assert.equal(result.isError, undefined, `must not be replaced by EGDESK_TOOL_OUTPUT_LIMIT: ${text.slice(0, 160)}`)
  assert.equal(body.mode, 'guidance')
  assert.ok(claudeToolResultBound(result) <= Math.floor(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS * EGDESK_GUIDANCE_OUTPUT_MARGIN))
  assert.deepEqual(body.actions.map(item => item.action), tools.map(tool => tool.name), 'every action stays listed')
  assert.match(body.actionsNote, /INVALID_ARGS/)
  assert.ok(typeof body.sessionToken === 'string' && body.sessionToken.length > 10, 'the session token is delivered')
  assert.equal(body.rules.sections.length >= 5, true, 'every rules section keeps at least its floor')
  const navigate = body.actions.find(item => item.action === 'egdesk_browser_navigate')
  assert.ok(Array.isArray(navigate.required) && navigate.required.length > 0 || navigate.argsSchema?.required?.length > 0)

  // 실행 검증은 줄인 목록이 아니라 원래 전체 스키마를 쓴다: 틀린 args 는 실행되지 않고 전체 argsSchema 를 돌려준다.
  const wrong = await call({ action: 'egdesk_browser_navigate', args: {}, sessionToken: body.sessionToken })
  assert.equal(wrong.result.isError, true)
  assert.equal(wrong.body.error.code, 'INVALID_ARGS')
  const fullSchema = BROWSER_THREAD_TOOLS.find(tool => tool.name === 'egdesk_browser_navigate').inputSchema
  assert.deepEqual(wrong.body.error.details?.argsSchema ?? wrong.body.error.argsSchema ?? wrong.body.argsSchema, fullSchema, 'the error carries the complete original schema, descriptions included')
})

test('P5T: the number of tools the guidance can carry degrades gracefully (rules, cards, then action detail) and every size up to 18 tools is delivered', async () => {
  const limitTarget = Math.floor(CLAUDE_MCP_OUTPUT_LIMIT_TOKENS * EGDESK_GUIDANCE_OUTPUT_MARGIN)
  let previousRules = Infinity
  for (const extra of [0, 2, 4, 8, 12, 16]) {
    const tools = [...THREAD_TOOLS, ...BROWSER_THREAD_TOOLS.slice(0, extra)]
    const { call } = await claudeGuidanceWithTools(tools, deskBridge({ count: 30 }))
    const { result, text, body } = await call({})
    assert.equal(result.isError, undefined, `${tools.length} tools: ${text.slice(0, 160)}`)
    assert.ok(claudeToolResultBound(result) <= limitTarget, `${tools.length} tools`)
    assert.deepEqual(body.actions.map(item => item.action), tools.map(tool => tool.name), `${tools.length} tools`)
    assert.equal(body.rules.sections.length >= 5, true, `${tools.length} tools`)
    const rulesBytes = body.rules.sections.reduce((sum, section) => sum + byteLength(section.text), 0)
    assert.ok(rulesBytes <= previousRules + 600, `more tools never bring back more rules text: ${tools.length} tools ${rulesBytes} vs before ${previousRules}`)
    previousRules = rulesBytes
    if (extra === 0) assert.equal(body.actionsNote, undefined)
    else assert.ok(body.actionsNote === undefined || /INVALID_ARGS/.test(body.actionsNote))
  }
})

test('P5T: the Codex controller also delivers the guidance for a thread with the 16 browser tools on top', async () => {
  const responses = []
  const controller = createCodexSingleToolController({
    respond: (id, result) => responses.push({ id, result }),
    bridgePort: TEST_PORT,
    env: {},
    fetchImpl: unreachable,
  })
  try {
    const tools = [...THREAD_TOOLS, ...BROWSER_THREAD_TOOLS]
    assert.equal(controller.bindThread('thr-codex-tools', controller.wrapThreadParams({ dynamicTools: tools }).originalTools), true)
    controller.interceptServerRequest(
      { id: 'rpc-2', method: 'item/tool/call', params: { threadId: 'thr-codex-tools', turnId: 'turn-1', callId: 'call-2', tool: 'egdesk', arguments: {} } },
      undefined,
      () => assert.fail('guidance must not be delegated to the runtime'),
    )
    for (let i = 0; i < 300 && responses.length === 0; i++) await new Promise(r => setTimeout(r, 10))
    assert.equal(responses.length, 1)
    assert.equal(responses[0].result.success, true, responses[0].result.contentItems[0].text.slice(0, 200))
    const body = JSON.parse(responses[0].result.contentItems[0].text)
    assert.equal(body.mode, 'guidance')
    assert.deepEqual(body.actions.map(item => item.action), tools.map(tool => tool.name))
    assert.match(body.actionsNote, /INVALID_ARGS/)
  } finally {
    controller.dispose()
  }
})

test('첫 안내는 EG-Desk 화면이 열려 있는지 말하고, 닫혀 있으면 카드가 저장된 모습이라는 것과 할 일을 함께 알린다', async () => {
  const guidance = async health => {
    const server = createEgdeskMcpServer({
      baseUrl: 'http://127.0.0.1:41236',
      env: {},
      fetchImpl: async url => {
        const { pathname } = new URL(url)
        if (pathname === '/health') return health
        if (pathname === '/v1/desk/current') return Response.json({ state: { activeBoardId: 'b1', cards: [{ id: 'c1', type: 'memo', boardId: 'b1', title: '메모' }] } })
        return Response.json({ ok: false }, { status: 404 })
      },
    })
    const reply = await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } })
    return JSON.parse(reply.result.content[0].text).context
  }
  const closed = await guidance(Response.json({ ok: true, process: { screens: 0 } }))
  assert.equal(closed.screenOpen, false)
  assert.equal(closed.visibleCardsCount, 1)
  assert.match(closed.note, /화면이 열려 있지 않습니다.*마지막으로 저장된.*열어 달라고/)
  const open = await guidance(Response.json({ ok: true, process: { screens: 2 } }))
  assert.equal(open.screenOpen, true)
  assert.doesNotMatch(open.note, /열려 있지 않습니다/)
  // 화면 수를 알려 주지 않는 옛 서버나 읽지 못한 답이면 열렸다거나 닫혔다고 지어내지 않는다.
  for (const unknown of [Response.json({ ok: true }), Response.json({ ok: true, process: { screens: 'x' } }), Response.json({}, { status: 503 })]) {
    const context = await guidance(unknown)
    assert.equal('screenOpen' in context, false)
    assert.doesNotMatch(context.note, /열려 있지 않습니다/)
  }
})
