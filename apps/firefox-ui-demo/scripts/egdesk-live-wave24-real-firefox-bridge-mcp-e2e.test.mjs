/**
 * egdesk-live-wave24-real-firefox-bridge-mcp-e2e.test.mjs
 *
 * Wave 24B (Lane D3-B) — TRUE REAL-PRODUCTION 2-PROCESS WIRE E2E:
 *   Real Headless Firefox (`eg-desk-surface.uc.js` + `eg-desk-surface.uc.css` +
 *   all `overlay/resources/*.sys.mjs` loaded in real chrome window `browser.xhtml`)
 *   <-- real SSE `GET /events?chatProtocol=2` + HTTP `/v1/desk/*` + `/v1/vpc/*` -->
 *   Real Isolated `codex-bridge-server.mjs`
 *   <-- real HTTP -->
 *   Real Unified Single-Tool MCP `egdesk` (`createEgdeskMcpServer`)
 *
 * Test 1 — Full 9-Step Real 2-Process E2E (1920x1080 Desk Canvas, 100% PASS):
 *   Step 1: `egdesk({})` live guidance + sessionToken + 7 desk_* tools + budget + negative controls
 *   Step 2: `desk_inspect` -> real Firefox `buildLiveDeskInspectSnapshot()` over SSE RPC
 *   Step 3: `desk_annotate` anchor widget #1 (`diagram:graph` Korean 7-node ontology graph)
 *   Step 4: `desk_annotate` widget #2 (`chart:bar` beside #1, 0px² overlap in real Firefox DOM gBCR)
 *   Step 5: `desk_annotate` re-report same topic + anchor -> in-place update (`updatedExisting: true`, count stays 2)
 *   Step 6: `desk_audit_visual` single-card Layer A only (`pass: true`, `layer_a_only`, `defectCount: 0`)
 *   Step 7: `desk_audit_visual` multi-card Layer A + P7 honest `decision_unavailable` (`pass: false`)
 *   Step 8: Real Firefox chrome-context `state.vpcHost` <-> live Bridge `/v1/vpc/*` (no mocks, active vs purged pill + P15 badge)
 *   Step 9: Negative control inside real Firefox DOM (injected overlap + "TODO" -> Layer A fail-fast, 0 decision calls)
 *
 * Test 2 — Real-Firefox 1440x900 Default-Boot Defect-Proof Regression Gates:
 *   2a (Defect #1): `collectLiveDeskTopographyState()` (`eg-desk-surface.uc.js:47537-47552`) must not
 *      double-subtract `DEFAULT_HUD_SAFE_INSETS` on top of `safeViewportRect()` (which also blinds
 *      `computeHudOverlapPx2` to `#egd-dock` and `#egd-canvas-design-bar`).
 *   2b (Defect #1b + #2): Auto-placing a tall 4-rank 7-node ontology graph + `explain-anchor` bar chart
 *      on a standard 1440x900 default-boot window must clear `#egd-dock` (`0` `hud_occlusion` defects).
 *   2c (Defect #3): Multi-card `audit_visual` merge (`eg-desk-surface.uc.js:48530-48539`) must not
 *      double-prefix card-level `elementId` (`cardId:cardId`) or prefix HUD/neighbor `otherElementId` (`cardId:egd-dock`).
 *
 * Strict Isolation Guardrails:
 *   - ZERO touches to live port :39218/:39219, live Marionette :2828, live Firefox,
 *     or ~/Library/Application Support/eg-desk/ or ~/Library/Application Support/Firefox/.
 *   - Dynamic free loopback ports for Bridge, AppServer, and Marionette (`port: 0`).
 *   - Profile created via `bootstrapQaProfile` + overlay rebased via `materializeQaFixtureIsolation`
 *     AND `user_pref("egdesk.bridge.port", bridgePort)` (double defense-in-depth).
 *   - External network blocked in Firefox user.js; all host AI keys stripped from Bridge env.
 *   - Clean teardown of BOTH Firefox & Bridge processes + ALL temp dirs verified in `finally`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
  createEgdeskMcpServer,
} from '../helper/egdesk-mcp-core.mjs'
import {
  OWNER_HOST_ID,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
} from '../helper/egdesk-vpc-session.mjs'

import { clickableRegion, compareFacts, contentSpace, hitMap, measureActions, targetSize, targetSpacing } from './egdesk-agent-uiux-metrics.mjs'
import { bootRealTwoProcessStack, createPrivateTmpDir, waitUntil } from './egdesk-real-firefox-bridge.support.mjs'

function parseMcpToolJson(mcpResult) {
  const text = mcpResult?.content?.[0]?.text
  assert.equal(typeof text, 'string', 'MCP tool call must return text content')
  return JSON.parse(text)
}

async function bridgeJsonRequest(baseUrl, method, pathname, body = undefined, extraHeaders = {}) {
  const headers = {
    Origin: baseUrl,
    'Sec-Fetch-Site': 'same-origin',
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...extraHeaders,
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch {}
  return { status: res.status, ok: res.ok, text, json }
}

function rectOverlapAreaPx2(a, b) {
  if (!a || !b) return 0
  const aRight = Number.isFinite(a.right) ? a.right : a.left + a.width
  const aBottom = Number.isFinite(a.bottom) ? a.bottom : a.top + a.height
  const bRight = Number.isFinite(b.right) ? b.right : b.left + b.width
  const bBottom = Number.isFinite(b.bottom) ? b.bottom : b.top + b.height
  const ow = Math.max(0, Math.min(aRight, bRight) - Math.max(a.left, b.left))
  const oh = Math.max(0, Math.min(aBottom, bBottom) - Math.max(a.top, b.top))
  return Math.round(ow * oh * 100) / 100
}

// ============================================================================
// 3. Test Fixtures (Korean 7-Node Ontology Graphs + Bar Chart Specs)
// ============================================================================

const ONTOLOGY_7NODE_GRAPH_3RANK_SPEC = Object.freeze({
  id: 'w24-ontology-graph-7n',
  widgetType: 'diagram',
  variant: 'graph',
  title: 'EG-Desk 온톨로지 핵심 구조',
  subtitle: '실제 헤드리스 Firefox SVG 렌더링 + 기하 감사 검증',
  nodes: [
    { id: 'n_hub', label: '온톨로지 허브', sublabel: '지식 중심', tone: 'primary' },
    { id: 'n_board', label: '보드 맥락', sublabel: '공간 배치', tone: 'neutral' },
    { id: 'n_doc', label: '문서 근거', sublabel: '파일 연결', tone: 'neutral' },
    { id: 'n_chat', label: '대화 기억', sublabel: '스레드 요약', tone: 'primary' },
    { id: 'n_flow', label: '작업 흐름', sublabel: '단계 추적', tone: 'warn' },
    { id: 'n_vpc', label: '가상 PC', sublabel: '논리 격리', tone: 'warn' },
    { id: 'n_audit', label: '검증 이력', sublabel: '감사 기록', tone: 'good' },
  ],
  edges: [
    { from: 'n_hub', to: 'n_board', label: '맥락 연결' },
    { from: 'n_hub', to: 'n_doc', label: '근거 수집' },
    { from: 'n_hub', to: 'n_chat', label: '대화 추출' },
    { from: 'n_board', to: 'n_flow', label: '흐름 반영' },
    { from: 'n_doc', to: 'n_vpc', label: '격리 제공' },
    { from: 'n_chat', to: 'n_audit', label: '이력 보존' },
  ],
})

const ONTOLOGY_7NODE_GRAPH_4RANK_SPEC = Object.freeze({
  id: 'w24-ontology-graph-4rank-7n',
  widgetType: 'diagram',
  variant: 'graph',
  title: 'EG-Desk 온톨로지 4계층 흐름',
  subtitle: '1440x900 기본 부팅 독(Dock) 회피 검증용 7노드 그래프',
  nodes: ONTOLOGY_7NODE_GRAPH_3RANK_SPEC.nodes,
  edges: [
    { from: 'n_board', to: 'n_hub', label: '맥락 반영' },
    { from: 'n_doc', to: 'n_hub', label: '근거 수집' },
    { from: 'n_chat', to: 'n_hub', label: '대화 추출' },
    { from: 'n_hub', to: 'n_flow', label: '계획 생성' },
    { from: 'n_hub', to: 'n_vpc', label: '격리 위임' },
    { from: 'n_flow', to: 'n_audit', label: '결과 기록' },
    { from: 'n_vpc', to: 'n_audit', label: '출처 보존' },
  ],
})

const RELEASE_VERIFY_BAR_V1_SPEC = Object.freeze({
  id: 'w24-release-verify-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 검증 1차 지표',
  subtitle: '초기 검증 항목별 통과율',
  unit: '%',
  max: 100,
  items: [
    { label: 'SSE 연결 안정성', value: 98, tone: 'good', caption: '실시간 이벤트 스트림 정상' },
    { label: '공간 배치 무충돌', value: 100, tone: 'good', caption: '카드 간 0px² 겹침 유지' },
    { label: '시각 기하 감사', value: 95, tone: 'primary', caption: 'Layer A 결함 0건 확인' },
    { label: '가상 PC 격리 점검', value: 90, tone: 'warn', caption: '세션 필터링 검증 대기' },
  ],
})

const RELEASE_VERIFY_BAR_V2_SPEC = Object.freeze({
  id: 'w24-release-verify-bar',
  widgetType: 'chart',
  variant: 'bar',
  title: '실반영 검증 최종 지표',
  subtitle: '동일 주제 제자리 갱신(in-place) 완료',
  unit: '%',
  max: 100,
  items: [
    { label: 'SSE 연결 안정성', value: 100, tone: 'good', caption: '실시간 왕복 RPC 통과' },
    { label: '공간 배치 무충돌', value: 100, tone: 'good', caption: '카드 간 0px² 겹침 유지' },
    { label: '시각 기하 감사', value: 100, tone: 'good', caption: 'Layer A 결함 0건 확정' },
    { label: '가상 PC 격리 점검', value: 100, tone: 'good', caption: '정리 세션 제외 및 P15 확인' },
  ],
})

// ============================================================================
// TEST 1: Full 9-Step Real Headless Firefox <-> Live Bridge <-> Unified MCP E2E
// ============================================================================

test(
  'Wave 24B Test 1: Full 9-Step Real Headless Firefox (eg-desk-surface.uc.js) <-> Live Isolated Bridge <-> Unified MCP egdesk 2-Process E2E',
  { timeout: 120000 },
  async (t) => {
    const t0 = Date.now()
    const stack = await bootRealTwoProcessStack({ width: 1920, height: 1080, resetCameraToUnity: true })
    const { bridge, firefox, bridgePort, bridgeBootMs, ffBootMs, bootState, modulesCheck } = stack

    try {
      // Phase 1 & 2 Assertions: Live Bridge + Real Headless Firefox Overlay + SSE + ChromeUtils Modules
      assert.equal(bridge.health.ok, true, 'Isolated Bridge /health must be ok')
      assert.equal(bridge.health.deskTools, true, 'Isolated Bridge must expose deskTools=true')
      assert.equal(bridge.health.deskApi, '/v1/desk')
      assert.deepEqual(bridge.health.vpc, { ready: true, api: '/v1/vpc' })
      assert.equal(bridge.health.ontology?.ready, true, 'Isolated Bridge ontology store must be ready')

      // Security negative controls: forged cross-site Origin MUST be rejected with HTTP 403
      for (const route of ['/v1/desk/inspect', '/v1/vpc/sessions']) {
        const forged = await bridgeJsonRequest(bridge.baseUrl, 'GET', route, undefined, {
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        })
        assert.equal(forged.status, 403, `Cross-site Origin on ${route} MUST be blocked with 403`)
      }

      assert.equal(bootState.loaderRan, true, 'Isolated boot.sys.mjs must load eg-desk-surface.uc.js')
      assert.equal(bootState.docUri, 'chrome://browser/content/browser.xhtml')
      assert.equal(bootState.hasCanvasLayer, true, 'Real #egd-canvas-layer must mount in browser.xhtml')
      assert.equal(bootState.sseReady.sourceReady, true, 'Real Firefox EventSource MUST be OPEN to isolated Bridge')
      assert.ok(
        typeof bootState.sseReady.browserTransportId === 'string' && bootState.sseReady.browserTransportId.length > 0,
        'Real Firefox SSE ready frame must hold a valid browserTransportId',
      )
      assert.equal(bootState.bridgePortPref, bridgePort, 'Firefox chrome pref egdesk.bridge.port must equal isolated bridgePort')
      assert.equal(bootState.designVirtualOn, true, 'Real Firefox must activate :root.egd-design-virtual')
      assert.equal(bootState.hasDeskTools, true, 'window.__egdesk.state.deskTools must be live')
      assert.equal(bootState.hasVpcHost, true, 'window.__egdesk.state.vpcHost must be live')

      assert.equal(modulesCheck.visualWidgetsLoaded, true, 'EGDeskVisualWidgets.sys.mjs must load via ChromeUtils.importESModule')
      assert.equal(modulesCheck.canvasLayoutLoaded, true, 'EGDeskCanvasLayout.sys.mjs must load via ChromeUtils.importESModule')
      assert.equal(modulesCheck.visualAuditLoaded, true, 'EGDeskVisualAudit.sys.mjs must load via ChromeUtils.importESModule')
      assert.equal(modulesCheck.explicitPort, bridgePort, 'EGDeskBridgePort must resolve isolated bridgePort (NOT 39218)')
      assert.equal(modulesCheck.initialBrowserFocus, false, 'Firefox must be in live Desk mode')
      assert.ok(modulesCheck.viewportRect && modulesCheck.viewportRect.width >= 1200 && modulesCheck.viewportRect.height >= 700)

      // Drive REAL Unified Single-Tool MCP `egdesk` over Live Bridge <-> Real Firefox Wire
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })

      const listRpc = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      assert.equal(listRpc.result.tools.length, 1)
      assert.equal(listRpc.result.tools[0].name, 'egdesk')

      // Negative control: action before initial `egdesk({})` guidance MUST fail
      const preGuideRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {} })
      assert.equal(preGuideRes.isError, true)
      assert.equal(parseMcpToolJson(preGuideRes).error.code, 'GUIDANCE_REQUIRED')

      // === STEP 1: `egdesk({})` live guidance ===
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true, `egdesk({}) failed: ${guideRes.content?.[0]?.text}`)
      const guidance = parseMcpToolJson(guideRes)
      assert.equal(guidance.ok, true)
      assert.equal(guidance.mode, 'guidance')
      assert.equal(typeof guidance.sessionToken, 'string')
      assert.ok(guidance.sessionToken.startsWith('egd-sess-'))
      assert.equal(guidance.context.reachable, true, 'Guidance must receive live board context from real Firefox')

      const deskActions = guidance.actions.filter(a => a.group === 'desk').map(a => a.action)
      assert.deepEqual(deskActions, [
        'desk_inspect',
        'desk_arrange',
        'desk_connect',
        'desk_annotate',
        'desk_choreograph',
        'desk_resource_posture',
        'desk_audit_visual',
      ])

      const rulesBytes = (guidance.rules?.sections || []).reduce(
        (sum, sec) => sum + Buffer.byteLength(sec.text || '', 'utf8'),
        0,
      )
      assert.ok(
        rulesBytes > 0 && rulesBytes <= EGDESK_GUIDANCE_RULES_BUDGET_BYTES,
        `Guidance rules (${rulesBytes}B) must stay within budget (${EGDESK_GUIDANCE_RULES_BUDGET_BYTES}B)`,
      )

      const sessionToken = guidance.sessionToken

      // Negative control: forged sessionToken rejected
      const forgedTokenRes = await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken: 'egd-sess-forged-invalid',
      })
      assert.equal(forgedTokenRes.isError, true)
      assert.equal(parseMcpToolJson(forgedTokenRes).error.code, 'INVALID_SESSION_TOKEN')

      // === STEP 2: `desk_inspect` -> hits REAL Firefox `buildLiveDeskInspectSnapshot()` ===
      const inspectRes = await mcp.callTool('egdesk', {
        action: 'desk_inspect',
        args: {},
        sessionToken,
      })
      assert.notEqual(inspectRes.isError, true, `desk_inspect failed: ${inspectRes.content?.[0]?.text}`)
      const inspected = parseMcpToolJson(inspectRes)
      assert.equal(inspected.ok, true)
      assert.equal(inspected.live, true, 'desk_inspect MUST be live from real Firefox over SSE RPC')
      assert.ok(inspected.topography, 'Real Firefox buildLiveDeskInspectSnapshot MUST return topography')
      assert.ok(['horizontal', 'vertical', 'balanced'].includes(inspected.topography.dominantAxis))
      assert.ok(Array.isArray(inspected.topography.clusters))
      assert.ok(
        inspected.topography.viewportWorldSafeRect
        && Number.isFinite(inspected.topography.viewportWorldSafeRect.width)
        && inspected.topography.viewportWorldSafeRect.width > 0
        && Number.isFinite(inspected.topography.viewportWorldSafeRect.height)
        && inspected.topography.viewportWorldSafeRect.height > 0,
        'topography.viewportWorldSafeRect must have real Firefox viewport dimensions',
      )
      assert.ok(
        Number.isFinite(inspected.suggestedFreeAnchor?.x) && Number.isFinite(inspected.suggestedFreeAnchor?.y),
        'desk_inspect must return finite contextual suggestedFreeAnchor',
      )

      // === STEP 3: `desk_annotate` anchor widget #1 (`diagram:graph` Korean 7-node ontology graph) ===
      const createCard1Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: ONTOLOGY_7NODE_GRAPH_3RANK_SPEC,
          placementIntent: {
            relation: 'auto',
            topic: '온톨로지 구조',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(createCard1Res.isError, true, `Step 3 desk_annotate failed: ${createCard1Res.content?.[0]?.text}`)
      const createdCard1 = parseMcpToolJson(createCard1Res)
      assert.equal(createdCard1.ok, true)
      const card1Id = createdCard1.createdId
      assert.ok(typeof card1Id === 'string' && card1Id.length > 0, 'Step 3 must return real spawned card1Id')
      assert.equal(createdCard1.placementDecision?.overlapPx2, 0, 'Anchor widget #1 must have 0px² overlap')

      const card1Dom = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        const layer = document.getElementById('egd-canvas-layer')
        if (!card || !layer) return null
        const rect = card.getBoundingClientRect()
        const svg = card.querySelector('svg')
        const svgRect = svg?.getBoundingClientRect?.() || null
        const nodes = card.querySelectorAll('.egd-widget-flow-node, [data-egd-va-role="diagram-node"]')
        return {
          inCanvasLayer: card.parentElement === layer,
          isWidgetCard: card.classList.contains('egd-widget-card'),
          widgetType: card.dataset.widgetType,
          widgetVariant: card.dataset.widgetVariant,
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
          hasSvg: Boolean(svg),
          svgSize: svgRect ? { width: Math.round(svgRect.width), height: Math.round(svgRect.height) } : null,
          nodeCount: nodes.length,
          widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
        }
      }, card1Id)

      assert.ok(card1Dom, 'Widget #1 DOM element must exist in real Firefox')
      assert.equal(card1Dom.inCanvasLayer, true, 'Widget #1 must be direct child of #egd-canvas-layer')
      assert.equal(card1Dom.isWidgetCard, true)
      assert.equal(card1Dom.widgetType, 'diagram')
      assert.equal(card1Dom.widgetVariant, 'graph')
      assert.equal(card1Dom.hasSvg, true, 'diagram:graph must render real <svg> in Firefox')
      assert.equal(card1Dom.nodeCount, 7, 'Korean 7-node ontology graph must render all 7 nodes in Firefox DOM')
      assert.ok(card1Dom.rect.width >= 320 && card1Dom.rect.height >= 150)
      assert.equal(card1Dom.widgetCardCount, 1)

      // === STEP 4: `desk_annotate` widget #2 (`chart:bar` beside card #1 via explain-anchor) ===
      const createCard2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: RELEASE_VERIFY_BAR_V1_SPEC,
          placementIntent: {
            anchorIds: [card1Id],
            relation: 'explain-anchor',
            topic: '실반영 검증',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(createCard2Res.isError, true, `Step 4 desk_annotate failed: ${createCard2Res.content?.[0]?.text}`)
      const createdCard2 = parseMcpToolJson(createCard2Res)
      assert.equal(createdCard2.ok, true)
      const card2Id = createdCard2.createdId
      assert.ok(typeof card2Id === 'string' && card2Id.length > 0 && card2Id !== card1Id, 'Step 4 must create distinct card2Id')
      assert.equal(createdCard2.placementDecision?.overlapPx2, 0, 'Widget #2 placementDecision must report 0px² overlap')
      assert.deepEqual(createdCard2.placementDecision?.anchorIdsResolved, [card1Id])

      const pairDom = await firefox.callChrome((id1, id2) => {
        const readRect = (el) => {
          const r = el.getBoundingClientRect()
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
        }
        const c1 = document.getElementById(id1)
        const c2 = document.getElementById(id2)
        if (!c1 || !c2) return null
        return {
          rect1: readRect(c1),
          rect2: readRect(c2),
          title2: c2.querySelector('.egd-widget-card-title')?.textContent || '',
          widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          placementMeta2: c2._placementMeta || null,
        }
      }, card1Id, card2Id)

      assert.ok(pairDom, 'Both widget #1 and widget #2 must exist in real Firefox DOM')
      assert.equal(pairDom.widgetCardCount, 2, 'Total widget card count in #egd-canvas-layer must be 2')
      const liveOverlapPx2 = rectOverlapAreaPx2(pairDom.rect1, pairDom.rect2)
      assert.equal(
        liveOverlapPx2,
        0,
        `Real Firefox DOM getBoundingClientRect overlap between card1 and card2 MUST be 0px² (got ${liveOverlapPx2}px²)`,
      )
      assert.equal(pairDom.title2, RELEASE_VERIFY_BAR_V1_SPEC.title)
      assert.equal(pairDom.placementMeta2?.topic, '실반영 검증')
      assert.deepEqual(pairDom.placementMeta2?.anchorIds, [card1Id])

      // === STEP 5: Re-report same topic '실반영 검증' + same anchor -> IN-PLACE UPDATE (zero duplication!) ===
      const updateCard2Res = await mcp.callTool('egdesk', {
        action: 'desk_annotate',
        args: {
          kind: 'widget',
          spec: RELEASE_VERIFY_BAR_V2_SPEC,
          placementIntent: {
            anchorIds: [card1Id],
            relation: 'explain-anchor',
            topic: '실반영 검증',
          },
          autoAvoidOverlap: true,
        },
        sessionToken,
      })
      assert.notEqual(updateCard2Res.isError, true, `Step 5 in-place desk_annotate failed: ${updateCard2Res.content?.[0]?.text}`)
      const updatedCard2 = parseMcpToolJson(updateCard2Res)
      assert.equal(updatedCard2.ok, true)
      assert.equal(updatedCard2.updatedExisting, true, 'Re-reporting same topic + anchor MUST update widget #2 in-place')
      assert.equal(updatedCard2.createdId, card2Id, 'In-place update MUST keep createdId === card2Id')
      assert.equal(updatedCard2.placementDecision?.action, 'update-existing')

      const afterUpdateDom = await firefox.callChrome((id1, id2) => {
        const c1 = document.getElementById(id1)
        const c2 = document.getElementById(id2)
        const r1 = c1.getBoundingClientRect()
        const r2 = c2.getBoundingClientRect()
        return {
          widgetCardCount: document.querySelectorAll('#egd-canvas-layer > .egd-widget-card').length,
          title2: c2.querySelector('.egd-widget-card-title')?.textContent || '',
          text2: c2.textContent || '',
          rect1: { left: r1.left, top: r1.top, right: r1.right, bottom: r1.bottom, width: r1.width, height: r1.height },
          rect2: { left: r2.left, top: r2.top, right: r2.right, bottom: r2.bottom, width: r2.width, height: r2.height },
        }
      }, card1Id, card2Id)

      assert.equal(afterUpdateDom.widgetCardCount, 2, 'Total widget card count MUST stay 2 (zero duplication)')
      assert.equal(afterUpdateDom.title2, RELEASE_VERIFY_BAR_V2_SPEC.title, 'Card #2 title must reflect in-place update')
      assert.ok(afterUpdateDom.text2.includes('동일 주제 제자리 갱신(in-place) 완료'), 'Card #2 body must reflect updated v2 content')
      assert.equal(rectOverlapAreaPx2(afterUpdateDom.rect1, afterUpdateDom.rect2), 0, 'Overlap must stay 0px² after in-place update')

      // === STEP 6: `desk_audit_visual` single-card Layer A only on real rendered 7-node SVG ontology graph ===
      const singleAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId: card1Id,
          goal: '온톨로지 구조 설명',
          runDecisionAudit: false,
        },
        sessionToken,
      })
      assert.notEqual(singleAuditRes.isError, true, `Step 6 desk_audit_visual failed: ${singleAuditRes.content?.[0]?.text}`)
      const singleAuditBody = parseMcpToolJson(singleAuditRes)
      assert.equal(singleAuditBody.ok, true)
      assert.deepEqual(singleAuditBody.auditedCardIds, [card1Id])
      assert.equal(
        singleAuditBody.audit.geometryAudit.ok,
        true,
        `Real Firefox Layer A geometryAudit on 7-node ontology graph must have 0 defects: ${JSON.stringify(singleAuditBody.audit.geometryAudit.defects)}`,
      )
      assert.equal(singleAuditBody.audit.pass, true)
      assert.equal(singleAuditBody.audit.status, 'layer_a_only')
      assert.equal(singleAuditBody.audit.decisionCalls, 0)
      assert.equal(singleAuditBody.audit.geometryAudit.defectCount, 0)
      assert.ok(
        singleAuditBody.audit.geometryAudit.summary.elementCount > 0,
        'Real Firefox EGDeskVisualAudit must extract real rendered DOM/SVG elements',
      )

      // === STEP 7: `desk_audit_visual` multi-card with Decision Audit (P7 honest decision_unavailable) ===
      const multiAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardIds: [card1Id, card2Id],
          goal: '실반영 설명',
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(multiAuditRes.isError, true, `Step 7 multi-card desk_audit_visual failed: ${multiAuditRes.content?.[0]?.text}`)
      const multiAuditBody = parseMcpToolJson(multiAuditRes)
      assert.equal(multiAuditBody.ok, true)
      assert.deepEqual(multiAuditBody.auditedCardIds, [card1Id, card2Id])
      assert.equal(
        multiAuditBody.audit.geometryAudit.ok,
        true,
        `Multi-card Layer A must have 0 defects: ${JSON.stringify(multiAuditBody.audit.geometryAudit.defects)}`,
      )
      assert.equal(multiAuditBody.audit.geometryAudit.defectCount, 0)
      assert.ok(
        multiAuditBody.audit.geometryAudit.summary.elementCount > 0
        && multiAuditBody.audit.geometryAudit.summary.elementCount <= 120,
        `Multi-card elementCount (${multiAuditBody.audit.geometryAudit.summary.elementCount}) must be in (0, 120]`,
      )
      assert.equal(
        multiAuditBody.audit.status,
        'decision_unavailable',
        'Without Gemini key, live Bridge MUST honestly report P7 status=decision_unavailable',
      )
      assert.equal(multiAuditBody.audit.pass, false, 'P7 MUST NEVER fake pass=true when decision layer is unavailable')
      assert.equal(multiAuditBody.audit.ok, false)

      // === STEP 8: Real Firefox Chrome-Context `state.vpcHost` <-> Live Bridge `/v1/vpc/*` Integration ===
      const vpcLiveCreate = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:firefox-live-e2e',
        label: 'Firefox Live E2E',
        agentProfileId: 'firefox-live-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: { allowTools: ['file_list'], allowBoardIds: ['board-w24'] },
      })
      assert.equal(vpcLiveCreate.status, 201, `Create vpc:firefox-live-e2e failed: ${vpcLiveCreate.text}`)

      const vpcPurgedCreate = await bridgeJsonRequest(bridge.baseUrl, 'POST', '/v1/vpc/sessions', {
        vpcId: 'vpc:firefox-purged',
        label: 'Firefox Purged Session',
        agentProfileId: 'firefox-purged-agent',
        computeAccount: { provider: 'local-qa', plan: 'isolated' },
        lease: { allowTools: ['file_list'], allowBoardIds: ['board-w24'] },
      })
      assert.equal(vpcPurgedCreate.status, 201, `Create vpc:firefox-purged failed: ${vpcPurgedCreate.text}`)

      const revokeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Afirefox-purged/revoke',
        { reason: 'wave24_e2e_revoke' },
      )
      assert.equal(revokeRes.status, 200, `Revoke vpc:firefox-purged failed: ${revokeRes.text}`)

      const purgeRes = await bridgeJsonRequest(
        bridge.baseUrl,
        'POST',
        '/v1/vpc/sessions/vpc%3Afirefox-purged/purge',
        { reason: 'wave24_e2e_purge' },
      )
      assert.equal(purgeRes.status, 200, `Purge vpc:firefox-purged failed: ${purgeRes.text}`)
      assert.equal(purgeRes.json.purged, true)
      assert.equal(purgeRes.json.notice, VPC_PURGED_SOURCE_NOTICE)

      // Execute REAL `state.vpcHost` inside real Firefox chrome context (NO mock fetch!)
      const vpcChromeProof = await firefox.callChrome(async () => {
        const vpcHost = window.__egdesk.state.vpcHost
        const fetched = await vpcHost.fetchSessions()

        const HTML_NS = 'http://www.w3.org/1999/xhtml'
        const hostBox = document.createElementNS(HTML_NS, 'div')
        hostBox.id = 'egd-wave24-vpc-test-host'
        document.documentElement.appendChild(hostBox)

        try {
          const pill = vpcHost.renderHostSwitchPill(hostBox, fetched.sessions)
          const buttons = pill
            ? Array.from(pill.querySelectorAll('.egd-vpc-host-pill-btn')).map(btn => ({
                hostId: btn.getAttribute('data-vpc-host-id'),
                label: btn.textContent,
                ariaPressed: btn.getAttribute('aria-pressed'),
              }))
            : []

          const liveBtn = pill?.querySelector?.('[data-vpc-host-id="vpc:firefox-live-e2e"]') || null
          liveBtn?.click?.()
          const afterSwitchHost = vpcHost.getActiveHost()
          const afterSwitchDataset = document.documentElement.dataset.egdVpcHost
          const afterSwitchPressed = liveBtn?.getAttribute('aria-pressed') || null

          vpcHost.setActiveHost(vpcHost.OWNER_HOST_ID)

          const badge = vpcHost.formatProvenanceBadge({ status: 'purged' })
          hostBox.appendChild(badge)
          const badgeInfo = {
            text: badge.textContent,
            className: badge.className,
            statusAttr: badge.getAttribute('data-vpc-provenance-status'),
            titleAttr: badge.getAttribute('title'),
            connected: badge.isConnected,
          }

          return {
            fetched,
            pillMounted: Boolean(pill && pill.isConnected),
            buttons,
            afterSwitchHost,
            afterSwitchDataset,
            afterSwitchPressed,
            restoredHost: vpcHost.getActiveHost(),
            badgeInfo,
          }
        } finally {
          hostBox.remove()
        }
      })

      assert.equal(vpcChromeProof.fetched.ok, true, `Firefox chrome state.vpcHost.fetchSessions() failed: ${JSON.stringify(vpcChromeProof.fetched)}`)
      assert.equal(vpcChromeProof.fetched.isolationNotice, VPC_ISOLATION_NOTICE)
      const fetchedById = new Map(vpcChromeProof.fetched.sessions.map(s => [s.vpcId, s]))
      assert.equal(fetchedById.get('vpc:firefox-live-e2e')?.status, 'active', 'Live session must normalize to active')
      assert.equal(fetchedById.get('vpc:firefox-purged')?.status, 'purged', 'Purged session must normalize to purged')

      assert.equal(vpcChromeProof.pillMounted, true, 'renderHostSwitchPill must mount in real Firefox DOM')
      assert.deepEqual(
        vpcChromeProof.buttons.map(b => b.hostId),
        [OWNER_HOST_ID, 'vpc:firefox-live-e2e'],
        'Host switch pill MUST mount ONLY pc:owner + vpc:firefox-live-e2e and strictly omit vpc:firefox-purged',
      )
      assert.equal(vpcChromeProof.buttons[0].label, '내 PC')
      assert.equal(vpcChromeProof.afterSwitchHost, 'vpc:firefox-live-e2e')
      assert.equal(vpcChromeProof.afterSwitchDataset, 'vpc:firefox-live-e2e')
      assert.equal(vpcChromeProof.afterSwitchPressed, 'true')
      assert.equal(vpcChromeProof.restoredHost, OWNER_HOST_ID)

      assert.equal(vpcChromeProof.badgeInfo.connected, true)
      assert.equal(vpcChromeProof.badgeInfo.text, '출처 가상 PC 기록이 정리됨')
      assert.equal(vpcChromeProof.badgeInfo.statusAttr, 'purged')
      assert.ok(vpcChromeProof.badgeInfo.className.includes('egd-vpc-purged-notice'))

      // === STEP 9: Negative Control inside Real Firefox Chrome Context ===
      const injected = await firefox.callChrome((cid) => {
        const card = document.getElementById(cid)
        if (!card) return null
        const body = card.querySelector('.egd-widget-card-body') || card
        const HTML_NS = 'http://www.w3.org/1999/xhtml'
        const target = body.querySelector('.egd-widget-bar-label, .egd-widget-bar-row, .egd-widget-subtitle') || body.firstElementChild
        const bodyRect = body.getBoundingClientRect()
        const targetRect = target ? target.getBoundingClientRect() : bodyRect

        body.style.position = 'relative'
        const intruder = document.createElementNS(HTML_NS, 'div')
        intruder.id = 'egd-wave24-injected-overlap-todo'
        intruder.setAttribute('data-egd-va-role', 'label')
        intruder.textContent = 'TODO'
        intruder.style.position = 'absolute'
        intruder.style.left = `${Math.max(4, Math.round(targetRect.left - bodyRect.left))}px`
        intruder.style.top = `${Math.max(4, Math.round(targetRect.top - bodyRect.top))}px`
        intruder.style.width = `${Math.max(90, Math.round(Math.min(180, targetRect.width || 120)))}px`
        intruder.style.height = `${Math.max(26, Math.round(Math.min(48, targetRect.height || 28)))}px`
        intruder.style.fontSize = '13px'
        intruder.style.zIndex = '99'
        body.appendChild(intruder)

        const r = intruder.getBoundingClientRect()
        return {
          injectedId: intruder.id,
          rect: { left: r.left, top: r.top, width: r.width, height: r.height },
          targetRect: { left: targetRect.left, top: targetRect.top, width: targetRect.width, height: targetRect.height },
        }
      }, card2Id)

      assert.ok(injected && injected.rect.width > 0 && injected.rect.height > 0, 'Injected negative-control node must have real rendered rect')

      const negAuditRes = await mcp.callTool('egdesk', {
        action: 'desk_audit_visual',
        args: {
          cardId: card2Id,
          goal: '실반영 결함 탐지 검증',
          runDecisionAudit: true,
        },
        sessionToken,
      })
      assert.notEqual(negAuditRes.isError, true, `Step 9 negative-control desk_audit_visual failed: ${negAuditRes.content?.[0]?.text}`)
      const negAuditBody = parseMcpToolJson(negAuditRes)
      assert.equal(negAuditBody.ok, true)
      assert.deepEqual(negAuditBody.auditedCardIds, [card2Id])
      assert.equal(negAuditBody.audit.stage, 'layer_a_geometry', 'Layer A MUST fail fast before Decision layer')
      assert.equal(negAuditBody.audit.status, 'geometry_failed')
      assert.equal(negAuditBody.audit.pass, false)
      assert.equal(negAuditBody.audit.ok, false)
      assert.equal(negAuditBody.audit.decisionCalls, 0, 'Layer A fail-fast MUST make 0 decision calls')
      assert.equal(negAuditBody.audit.geometryAudit.ok, false)
      assert.ok(negAuditBody.audit.geometryAudit.defectCount >= 2)

      const defectCodes = new Set(negAuditBody.audit.geometryAudit.defects.map(d => d.code))
      assert.ok(
        defectCodes.has('empty_placeholder'),
        `Layer A MUST catch empty_placeholder ("TODO"); got codes: ${JSON.stringify([...defectCodes])}`,
      )
      assert.ok(
        defectCodes.has('inner_element_overlap'),
        `Layer A MUST catch inner_element_overlap; got codes: ${JSON.stringify([...defectCodes])}`,
      )

      const totalMs = Date.now() - t0
      t.diagnostic(
        `[Wave 24B Test 1 PASS] total=${totalMs}ms bridgeBoot=${bridgeBootMs}ms firefoxBoot=${ffBootMs}ms `
        + `bridgePort=${bridgePort} marionettePort=${firefox.marionettePort} `
        + `card1=${card1Id} (elements=${singleAuditBody.audit.geometryAudit.summary.elementCount}, defects=0) `
        + `card2=${card2Id} (in-place updated, overlap=0px²) `
        + `multiCardElements=${multiAuditBody.audit.geometryAudit.summary.elementCount} `
        + `negDefects=${JSON.stringify([...defectCodes])}`,
      )
    } finally {
      await stack.teardown()
    }
  },
)

test('T3 위키 개념을 기억 지도 한 장에 열고 이웃 방향과 초점, 실행 취소를 실제 Firefox에서 확인한다', { timeout: 90000 }, async t => {
  const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
  const { firefox, bridge } = stack
  try {
    const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
    const { sessionToken, actions, context } = parseMcpToolJson(await mcp.callTool('egdesk', {}))
    assert.equal(context.ontologyMapReady, true)
    const call = async (action, args = {}) => parseMcpToolJson(await mcp.callTool('egdesk', { action, args, sessionToken }))
    const open = (subjectId, relatedId, opts = {}) => call('desk_arrange', { openCards: [{ kind: 'ontology', subjectId, relatedId }], ...opts })
    const subject = 'egdesk.card', peer = 'source.ref'
    const link = { source: subject, target: peer, relation: 'binds' }
    const request = { kind: 'ontology', subjectId: subject, relatedId: peer }
    const state = () => call('desk_inspect')
    const maps = snapshot => snapshot.cards.filter(card => card.kind === 'ontology')
    const initial = await state()
    assert.equal(initial.live, true)
    assert.equal(initial.capabilities.ontologyMap, 1)
    assert.equal(initial.ontologyMapVersion, undefined)
    assert.ok(JSON.stringify(actions).includes('relatedId'))
    assert.equal(maps(initial).length, 0)
    assert.equal((await open(subject, peer, { dryRun: true })).dryRun, true)
    for (const [a, b] of [['company-server', peer], [subject, 'unknown'], ['unknown', peer]]) {
      assert.equal((await open(a, b)).code, 'ONTOLOGY_UNAVAILABLE')
    }
    const scoped = await firefox.callChrome(item => window.__egdesk.state.deskTools.execute('arrange', {
      openCards: [item], vpcMode: true, vpcAllowedBoardIds: ['agenda-default'],
    }).ok, request)
    assert.equal(scoped, false)
    assert.deepEqual((await state()).cards, initial.cards)
    const result = await open(subject, peer)
    assert.equal(result.ok, true)
    assert.equal(result.ontologyInView, true)
    const [id] = result.createdCardIds
    const checkView = async (a, b) => {
      const snap = await state()
      assert.equal(maps(snap).length, 1)
      const card = maps(snap)[0]
      assert.equal(card.id, id)
      assert.deepEqual(card.ontology, { subjectId: a, relatedId: b, relations: [link] })
      assert.equal(card.ontologyInView, true)
      assert.deepEqual(snap.camera, initial.camera)
      return card.geometry
    }
    assert.deepEqual(result.ontology, { cardId: id, subjectId: subject, relatedId: peer, relations: [link], reused: false })
    const geometry = await checkView(subject, peer)
    const history = verb => firefox.callChrome(key => window.__egdesk.state[key](), verb + 'CanvasLayout')
    assert.equal(await history('undo'), true)
    assert.equal(maps(await state()).length, 0)
    assert.equal(await history('redo'), true)
    await waitUntil(() => firefox.callChrome(id => !!document.getElementById(id)?._ontologyProductFocus?.(), id),
      { label: 'Fresh profile binding on redo', timeoutMs: 6000 })
    assert.deepEqual(await checkView(subject, peer), geometry)
    const locked = on => firefox.callChrome((id, on) => { document.getElementById(id)._egdImeComposing = on }, id, on)
    await locked(true)
    try { assert.equal((await open(peer, subject)).ok, false) } finally { await locked(false) }
    assert.equal((await open(peer, 'not-linked')).ok, false)
    assert.deepEqual(await checkView(subject, peer), geometry)
    const reversed = await open(peer, subject)
    assert.equal(reversed.ontology.reused, true)
    assert.deepEqual(reversed.createdCardIds, [])
    assert.deepEqual(await checkView(peer, subject), geometry)
    assert.equal(await history('undo'), true)
    await checkView(subject, peer)
    assert.equal(await history('redo'), true)
    await checkView(peer, subject)
    assert.equal(await history('undo'), true)
    const dir = process.env.EGDESK_QA_CAPTURE_UIUX === '1' ? createPrivateTmpDir('desk-ontology-') : null
    const capture = async name => {
      if (!dir) return
      const shot = await firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false })
      fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(shot.value, 'base64'), { flag: 'wx', mode: 0o600 })
    }
    if (dir) t.diagnostic('QA ontology ' + dir)
    const trace = () => firefox.callChrome(id => {
      const card = document.getElementById(id)
      const q = selector => card.querySelector(selector)
      const path = q('.egd-ontology-graph-edge[data-relation-active]')
      const dot = q('.egd-ontology-graph-node[data-relation-active] .egd-ontology-graph-node-dot')
      const row = q('.egd-ontology-graph-relation[data-relation-active]')
      return { label: row?.getAttribute('aria-label'), peer: row?.dataset.peer, dot: dot?.parentElement?.dataset.nodeId,
        sameColor: !!path && !!dot && getComputedStyle(path).stroke === getComputedStyle(dot).fill,
        width: path && getComputedStyle(path).strokeWidth,
        title: q('[data-testid="ontology-graph-relation-heading"] h2')?.textContent,
        meaning: q('[data-testid="ontology-graph-relation-meaning"]:not([hidden])')?.textContent,
        center: q('[data-testid="ontology-visual-graph"]')?.dataset?.selectedNodeId }
    }, id)
    const first = await trace()
    assert.equal(first.label, '카드 → 원본 참조 · 원본 참조 연결')
    assert.equal(first.title, first.label)
    assert.equal(first.sameColor, true)
    assert.equal(first.width, '4px')
    const pointer = async (node, click = false, minSize = 24) => {
      const hit = clickableRegion(await firefox.callChrome(hitMap, node))
      const { x, y, w, h } = hit.box
      assert.ok(Math.min(w, h) >= minSize, 'visible target at unity zoom')
      const actions = [{ type: 'pointerMove', origin: 'viewport', x: Math.round(x + w / 2), y: Math.round(y + h / 2), duration: 40 }]
      if (click) actions.push({ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 })
      try {
        await firefox.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] })
      } finally { await firefox.send('WebDriver:ReleaseActions', {}) }
      return { w, h }
    }
    await capture('card')
    const deskBox = await pointer('.egd-ontology-graph-relation[data-relation="operates_inside"]')
    assert.deepEqual(await trace(), first, 'hover keeps the selected row, line and title')
    const sourceBox = await pointer('.egd-ontology-graph-relation[data-relation="binds"]', true)
    t.diagnostic(JSON.stringify({ deskBox, sourceBox }))
    const opened = await trace()
    assert.equal(opened.meaning, '카드를 원본 참조로 실제 자료에 연결합니다.')
    assert.equal(opened.center, subject)
    assert.equal(opened.title, first.title)
    await pointer('.egd-ontology-graph-node[data-node-id="source.ref"] .egd-ontology-graph-node-dot', true, 1)
    const next = await trace()
    assert.equal(next.center, peer)
    assert.equal(next.label, first.label)
    // The chrome clearance check runs after pointerup. A single synchronous
    // sample can miss a camera move that is about to begin.
    const placement = await firefox.callChrome(id => new Promise(resolve => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const { panTarget } = window.__egdesk.state
        const bottom = document.getElementById(id).getBoundingClientRect().bottom
        const dock = document.getElementById('egd-dock').getBoundingClientRect().top
        resolve({ panTarget: { x: panTarget.x, y: panTarget.y }, clear: bottom <= dock })
      }))
    }), id)
    assert.deepEqual(placement, { panTarget: initial.camera.pan, clear: true })
    assert.deepEqual(await checkView(peer, subject), geometry)
    await capture('source')
    const desk = 'egdesk.desk'
    const inside = { source: subject, target: desk, relation: 'operates_inside' }
    const contains = { source: desk, target: subject, relation: 'contains' }
    const paired = await open(subject, desk)
    assert.deepEqual(paired.ontology.relations, [inside, contains])
    assert.deepEqual(maps(await state())[0].ontology.relations, [inside, contains])
    await capture('desk')
    await pointer('.egd-ontology-graph-node[data-node-id="egdesk.desk"] .egd-ontology-graph-node-dot', true, 1)
    assert.deepEqual(maps(await state())[0].ontology, { subjectId: desk, relatedId: subject, relations: [contains, inside] })
    const same = await open('operation.layer', peer)
    assert.equal(same.ontology.relations.length, 2)
    assert.deepEqual(same.ontology.relations.map(e => e.relation).sort(), ['used_by', 'uses'])
    const visible = await firefox.callChrome(id => {
      const rows = document.getElementById(id).querySelectorAll('.egd-ontology-graph-relation[data-peer="source.ref"]')
      return [rows.length, rows[0]?.querySelectorAll('.egd-ontology-graph-facts > span').length]
    }, id)
    assert.deepEqual(visible, [1, 1])
    const index = 'egdesk.ontology.index'
    const resized = await call('desk_arrange', { placements: [{ cardId: id, x: 130, y: 140, width: 680, height: 660 }] })
    assert.equal(resized.ok, true)
    assert.equal((await open(index, subject)).ok, true)
    const layout = await firefox.callChrome(async id => {
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      const card = document.getElementById(id)
      const rows = [...card.querySelectorAll('.egd-ontology-graph-relation')]
      const rect = e => e.getBoundingClientRect()
      const detail = rect(card.querySelector('.egd-ontology-graph-node-card'))
      const overlap = e => {
        const box = rect(e)
        return Math.min(detail.right, box.right) > Math.max(detail.left, box.left) &&
          Math.min(detail.bottom, box.bottom) > Math.max(detail.top, box.top)
      }
      const graph = [...card.querySelectorAll('.egd-ontology-graph-node')]
      const rest = rows.find(row => !graph.some(n => n.dataset.nodeId === row.dataset.peer))
      const facts = {
        width: card.clientWidth, plotted: graph.length - 1, listed: new Set(rows.map(r => r.dataset.peer)).size,
        occluded: [...card.querySelectorAll('.egd-ontology-graph-node-dot, .egd-ontology-graph-label-bg, .egd-ontology-graph-meta')].filter(overlap).length,
        diameter: Math.min(...graph.map(node => rect(node.querySelector('.egd-ontology-graph-node-dot')).width)),
        peer: rest?.dataset.peer, title: rest?.getAttribute('aria-label'),
      }
      rest?.scrollIntoView({ block: 'center' })
      rest?.focus({ preventScroll: true })
      return facts
    }, id)
    assert.equal(layout.width, 680)
    assert.equal(layout.occluded, 0)
    assert.ok(layout.diameter >= 24 && layout.plotted > 1 && layout.listed > layout.plotted)
    assert.ok(layout.peer && layout.title)
    const offPlot = '.egd-ontology-graph-relation[data-peer="' + layout.peer + '"]'
    const priorTrace = await trace()
    await pointer(offPlot)
    assert.deepEqual(await trace(), priorTrace)
    await pointer(offPlot, true)
    const changed = maps(await state())[0].ontology
    assert.equal(changed.subjectId, index)
    assert.equal(changed.relatedId, layout.peer)
    assert.equal((await trace()).width, '4px')
    assert.ok(changed.relations.length)
    assert.deepEqual((await state()).camera, initial.camera)
  } finally {
    await stack.teardown()
  }
})

test('T3 위키 전용 책상은 첫 브라우저 뒤에 숨지 않고 Firefox 대화상자가 가리면 내용을 읽지 않고 알린다', { timeout: 90000 }, async () => {
  for (const entry of ['initial', 'project']) {
    const stack = await bootRealTwoProcessStack({ width: 1366, height: 768, entry })
    const { firefox, bridge } = stack
    try {
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
      const guide = async () => JSON.parse((await mcp.callTool('egdesk', {})).content[0].text)
      const { context, sessionToken } = await guide()
      const call = async (action, args = {}) => JSON.parse((await mcp.callTool('egdesk', { action, args, sessionToken })).content[0].text)
      const initial = await call('desk_inspect')
      if (entry === 'initial') {
        assert.equal(context.ontologyMapReady, false)
        assert.equal(context.ontologyMapObstruction, 'initial-browser')
        assert.deepEqual(context.visibleCards, [])
        assert.equal(context.visibleCardsRead, false)
        assert.equal(initial.ontologyMapObstruction, 'initial-browser')
        assert.equal(initial.cards[0].kind, 'browser')
        assert.equal((await call('desk_annotate', { kind: 'memo', text: '이 메모는 생기면 안 됩니다' })).code, 'DESK_BEHIND_BROWSER')
        assert.deepEqual((await call('desk_inspect')).cards, initial.cards)
        continue
      }
      assert.equal(context.ontologyMapReady, true)
      assert.equal(initial.cards.length, 0)
      const open = await call('desk_arrange', { openCards: [{ kind: 'ontology', subjectId: 'egdesk.card', relatedId: 'source.ref' }] })
      assert.equal(open.ontologyInView, true)
      await firefox.callChrome(() => {
        const dialog = document.createElementNS('http://www.w3.org/1999/xhtml', 'dialog')
        dialog.id = 'qa-test-window-modal'
        dialog.textContent = 'qa-only-dialog-label'
        document.documentElement.appendChild(dialog)
        dialog.showModal()
      })
      const covered = (await guide()).context
      assert.equal(covered.ontologyMapReady, false)
      assert.equal(covered.ontologyMapObstruction, 'window-dialog')
      assert.deepEqual(covered.screenEvidence, { source: 'obstructed', image: false })
      assert.equal(covered.visibleCardsRead, false)
      assert.deepEqual(covered.visibleCards, [])
      assert.doesNotMatch(JSON.stringify(covered), /qa-only-dialog-label/)
      assert.equal((await call('desk_inspect')).cards[0].ontologyInView, false)
      const blocked = await call('desk_annotate', { kind: 'memo', text: '이 메모는 생기면 안 됩니다' })
      assert.equal(blocked.code, 'DESK_WINDOW_DIALOG')
      assert.match(blocked.error, /사용자가 창에서 선택/)
      assert.doesNotMatch(JSON.stringify(blocked), /qa-only-dialog-label/)
      assert.equal((await call('desk_inspect')).cards.length, 1)
      await firefox.callChrome(() => {
        const dialog = document.getElementById('qa-test-window-modal')
        dialog.close()
        dialog.remove()
      })
      const restored = await call('desk_inspect')
      assert.equal(restored.ontologyMapObstruction, undefined)
      assert.equal(restored.cards[0].ontologyInView, true)
      assert.deepEqual(restored.camera, initial.camera)
      const uncovered = (await guide()).context
      assert.equal(uncovered.ontologyMapReady, true)
      assert.equal(uncovered.screenEvidence.source, 'desk_inspect')
      assert.equal(uncovered.visibleCardsRead, true)
      assert.deepEqual(uncovered.visibleCards.map(card => card.cardId), [restored.cards[0].id])
    } finally {
      await stack.teardown()
    }
  }
})

test('T3 위키 지도를 축소한 책상 안에 열고 겹치거나 시야를 벗어난 두 끝을 구분한다', { timeout: 60000 }, async () => {
  const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true })
  const { firefox, bridge } = stack
  try {
    const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
    const { sessionToken } = parseMcpToolJson(await mcp.callTool('egdesk', {}))
    const call = async (action, args = {}) => parseMcpToolJson(await mcp.callTool('egdesk', { action, args, sessionToken }))
    const open = () => call('desk_arrange', { openCards: [{ kind: 'ontology', subjectId: 'egdesk.card', relatedId: 'source.ref' }] })
    const read = () => call('desk_inspect')
    const map = snapshot => snapshot.cards.find(c => c.kind === 'ontology')
    const pose = (x, y) => firefox.callChrome(async (x, y) => {
      window.__egdesk.state.setCanvasViewportTarget({ pan: { x, y }, zoom: 0.8 }, { immediate: true })
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, x, y)
    const fill = await call('desk_arrange', { openCards: Array.from({ length: 6 }, (_, i) => ({
      kind: 'memo', text: '근거 ' + (i + 1), geometry: { x: 120 + (i % 3) * 850, y: 80 + Math.floor(i / 3) * 730, width: 720, height: 570 },
    })) })
    assert.equal(fill.createdCardIds.length, 6)
    await pose(-510, -36)
    const before = await read()
    const first = await open()
    // A full Desk: the map lies on none of the person's cards and moves nothing. It waits out of sight until they go to it.
    assert.equal(first.ontologyInView, false)
    assert.match(first.next, /화면 밖.*보기/)
    const laid = await read()
    assert.deepEqual(laid.camera, before.camera)
    assert.deepEqual(laid.cards.filter(c => c.kind === 'memo'), before.cards)
    assert.equal(map(laid).covers, undefined)
    const { id, geometry } = map(laid)
    await firefox.callChrome(() => document.querySelector('[data-testid="agent-desk-show"]').click())
    await waitUntil(() => firefox.callChrome(id => {
      const rect = key => document.getElementById(key).getBoundingClientRect()
      const r = rect(id)
      return r.left >= 0 && r.right <= window.innerWidth && r.top >= rect('egd-desk-rail').bottom &&
        r.bottom < rect('egd-dock').top
    }, id), { label: 'the whole map stands between the rail and the dock after 보기' })
    assert.equal(map(await read()).ontologyInView, true)
    const cover = await call('desk_annotate', { kind: 'widget', geometry, spec: RELEASE_VERIFY_BAR_V1_SPEC })
    assert.ok(cover.createdId)
    await call('desk_arrange', { placements: [{ cardId: cover.createdId, ...geometry }] })
    assert.equal(map(await read()).ontologyInView, false)
    const uncovered = await open()
    assert.equal(uncovered.ontologyInView, true)
    assert.equal(uncovered.ontology.reused, true)
    assert.deepEqual(map(await read()).geometry, geometry)
    assert.equal(map(await read()).ontologyInView, true)
    const tied = await call('desk_arrange', { openCards: [{ kind: 'memo', geometry, text: '작업 중' }] })
    assert.equal(tied.createdCardIds.length, 1)
    assert.equal((await open()).ontologyInView, false)
    assert.equal(map(await read()).ontologyInView, false)
    await pose(3300, 1300)
    const away = await read()
    assert.equal(map(away).ontologyInView, false)
    const quiet = await open()
    assert.equal(quiet.ontologyInView, false)
    assert.equal(quiet.ontology.cardId, id)
    const last = await read()
    assert.deepEqual(last.camera, away.camera)
    assert.deepEqual(map(last).geometry, geometry)
    assert.equal(last.cards.length, before.cards.length + 3)
  } finally {
    await stack.teardown()
  }
})

test('연결 이름을 짚어 양쪽 메모와 종류를 확인하고 Esc로 취소해도 MCP와 화면의 관계가 일치한다', { timeout: 90000 }, async t => {
  const stack = await bootRealTwoProcessStack({ width: 1280, height: 800, resetCameraToUnity: true })
  const { firefox, bridge } = stack
  try {
    const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
    const { sessionToken } = parseMcpToolJson(await mcp.callTool('egdesk', {}))
    const call = async (action, args = {}) => {
      const result = await mcp.callTool('egdesk', { action, args, sessionToken })
      assert.notEqual(result.isError, true, action)
      return parseMcpToolJson(result)
    }
    const memo = async (x, text) => (await call('desk_annotate', { kind: 'memo', text,
      geometry: { x, y: 245, width: 320, height: 224 } })).createdId
    const from = await memo(230, '회의록 기준\n본문은 세 줄로 요약합니다.')
    const to = await memo(800, '회의록 초안\n결정\n담당\n기한')
    const { connector } = await call('desk_connect', { from, to, label: '분량 기준' })
    await call('desk_connect', { action: 'update', id: connector.id, kind: 'reference', state: 'done' })
    const before = await call('desk_inspect')
    assert.deepEqual(before.cards.map(c => c.title), ['회의록 기준', '회의록 초안'])
    assert.equal(before.connectors[0].kind, 'reference')
    const inspect = () => firefox.callChrome(() => {
      const button = document.querySelector('.egd-desk-connector-label-btn')
      const group = document.querySelector('.egd-desk-connector-group')
      if (!button || !group) return null
      const { x, y, width, height } = button.getBoundingClientRect()
      const editor = document.querySelector('.egd-conn-inline-edit .egd-conn-inline-input')
      const cx = Math.floor(x + width / 2), cy = Math.floor(y + height / 2)
      return { x: cx, y: cy, width, height, hit: document.elementFromPoint(cx, cy) === button,
        clipped: button.scrollWidth > button.clientWidth,
        title: button.title, aria: button.getAttribute('aria-label'), text: button.textContent,
        kind: group.getAttribute('data-connector-kind'), focused: document.activeElement === button,
        editing: !!editor && document.activeElement === editor, value: editor?.value || '' }
    })
    const input = async device => {
      try { await firefox.send('WebDriver:PerformActions', { actions: [device] }) }
      finally { await firefox.send('WebDriver:ReleaseActions', {}) }
    }
    const pointer = actions => input({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions })
    const until = (label, test) => waitUntil(async () => { const value = await inspect(); return value && test(value) && value },
      { label, timeoutMs: 4000 })
    const pill = await until('Visible reference link', state => state.kind === 'reference' && state.hit)
    const move = { type: 'pointerMove', origin: 'viewport', x: pill.x, y: pill.y, duration: 40 }
    await pointer([move])
    const hover = await until('Endpoint names on hover', state => state.aria?.includes('참조'))
    for (const field of [hover.title, hover.aria]) assert.match(field, /분량 기준.*참조.*회의록 기준 → 회의록 초안.*완료/u)
    const scale = await firefox.callChrome(() => ({
      zoom: window.__egdesk.state.zoom,
      browserZoom: window.browsingContext?.fullZoom ?? window.docShell?.browsingContext?.fullZoom ?? null,
    }))
    assert.deepEqual(scale, { zoom: 1, browserZoom: 1 })
    const boxes = []
    for (const selector of ['.egd-desk-connector-dot', '.egd-desk-connector-label-btn', '.egd-conn-remove-btn']) {
      const region = clickableRegion(await firefox.callChrome(hitMap, selector))
      assert.ok(region?.box, selector)
      boxes.push(region.box)
    }
    const measures = boxes.map((box, index) => {
      const spacing = targetSpacing(box, boxes.filter((_, other) => index !== other))
      return { ...box, ...spacing, ...targetSize({ ...box, ...scale, ...spacing }) }
    })
    t.diagnostic(JSON.stringify({ targets: measures }))
    assert.deepEqual([hover.x, hover.y], [pill.x, pill.y])
    assert.equal(pill.clipped || hover.clipped, false)
    assert.ok(measures.every(target => target.atLeast24OrSpaced))
    await pointer([move, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }])
    const edit = await until('Inline label input', state => state.editing)
    assert.equal(edit.value, '분량 기준')
    const dir = process.env.EGDESK_QA_CAPTURE_UIUX === '1' ? createPrivateTmpDir('desk-link-') : null
    const snap = async name => {
      if (!dir) return
      const shot = await firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false })
      fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(shot.value, 'base64'), { flag: 'wx', mode: 0o600 })
    }
    if (dir) t.diagnostic('QA connection ' + dir)
    await snap('edit')
    await input({ type: 'key', id: 'keyboard', actions: [
      { type: 'keyDown', value: '\uE00C' }, { type: 'keyUp', value: '\uE00C' },
    ] })
    const after = await until('Connector focus after Escape', state => !state.editing && state.focused)
    await snap('after')
    assert.equal(after.text, pill.text)
    assert.equal(after.aria, hover.aria)
    const readback = await call('desk_inspect')
    assert.deepEqual(readback.camera, before.camera)
    assert.deepEqual(readback.cards, before.cards)
    assert.deepEqual(readback.connectors, before.connectors)
    t.diagnostic(JSON.stringify({ click: { x: pill.x, y: pill.y, width: pill.width, height: pill.height }, focusRestored: after.focused }))
    const third = (await call('desk_annotate', { kind: 'memo', text: '검토 의견\n세 줄을 확인했습니다.',
      geometry: { x: 800, y: 542, width: 320, height: 156 } })).createdId
    await call('desk_connect', { from: to, to: third, label: '검토 요청', kind: 'deliverable' })
    const arranged = await call('desk_inspect')
    const trace = () => firefox.callChrome(() => {
      const ids = selector => Array.from(document.querySelectorAll(selector), el => el.id).sort()
      const cards = '.egd-canvas-card'
      const descriptions = Array.from(document.querySelectorAll(cards + '[aria-description]'),
        el => [el.id, el.getAttribute('aria-description')])
      return { peers: ids(cards + '[data-connector-related]'), descriptions,
        labels: Array.from(document.querySelectorAll('.egd-desk-connector-pill[data-connector-related] .egd-desk-connector-label-btn'),
          el => el.textContent).sort() }
    })
    const point = async id => {
      const pos = await firefox.callChrome(key => {
        const r = document.getElementById(key).getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      }, id)
      await pointer([{ ...move, ...pos }])
      return waitUntil(async () => {
        const state = await trace()
        return state.descriptions.some(([key]) => id === key) && state
      }, { label: 'Card relations for ' + id, timeoutMs: 2000 })
    }
    const first = await point(from)
    assert.deepEqual(first.peers, [to])
    assert.deepEqual(first.labels, ['분량 기준'])
    assert.doesNotMatch(JSON.stringify(first), /검토 의견/u)
    const middle = await point(to)
    assert.deepEqual(middle.peers, [from, third].sort())
    assert.deepEqual(middle.labels, ['검토 요청', '분량 기준'])
    assert.match(middle.descriptions[0][1], /참조.*회의록 기준 → 회의록 초안.*전달.*회의록 초안 → 검토 의견/u)
    await snap('relations')
    const markPrivate = hidden => firefox.callChrome((key, value) => {
      const card = document.getElementById(key)
      if (value) card.dataset.private = 'true'
      else delete card.dataset.private
      window.__egdesk.state.canvasConnectors.syncAll()
      return true
    }, third, hidden)
    await markPrivate(true)
    const masked = await trace()
    assert.deepEqual(masked.peers, [from])
    assert.deepEqual(masked.labels, ['분량 기준'])
    assert.doesNotMatch(JSON.stringify(masked), /검토 의견/u)
    await markPrivate(false)
    assert.deepEqual(await trace(), middle)
    await pointer([{ ...move, x: 600, y: 645 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }])
    assert.deepEqual(await trace(), { peers: [], labels: [], descriptions: [] })
    const left = await call('desk_inspect')
    assert.deepEqual(left.camera, arranged.camera)
    assert.deepEqual(left.cards, arranged.cards)
    assert.deepEqual(left.connectors, arranged.connectors)
  } finally { await stack.teardown() }
})

// 실제 보드 목록을 열고 돌아오는 동안 같은 물건의 값과 위치가 남는지 본다.
// 시험용 자료만 쓰며 화면과 동작 기록은 명시한 경우에만 격리된 임시 폴더에 남긴다.
test('비교표를 읽던 중 보드 목록을 열고 Esc로 돌아와 화면과 MCP에서 같은 값을 읽는다', { timeout: 90000 }, async t => {
  const stack = await bootRealTwoProcessStack({ width: 1280, height: 800, resetCameraToUnity: true })
  const { firefox, bridge } = stack
  const button = '[data-testid="rail-board-list"]'
  try {
    const dir = process.env.EGDESK_QA_CAPTURE_UIUX === '1' ? createPrivateTmpDir('desk-uiux-') : null
    if (dir) t.diagnostic('QA capture ' + dir)
    const snap = async name => {
      await firefox.callChrome(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
      if (dir) {
        const shot = await firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false })
        fs.writeFileSync(path.join(dir, name + '.png'), Buffer.from(shot.value, 'base64'), { flag: 'wx', mode: 0o600 })
      }
    }
    const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
    const guide = parseMcpToolJson(await mcp.callTool('egdesk', {}))
    assert.equal(guide.context.screenOpen, true)
    const call = async (action, args) => {
      const res = await mcp.callTool('egdesk', { action, args, sessionToken: guide.sessionToken })
      assert.notEqual(res.isError, true, res.content[0].text.slice(0, 240))
      return parseMcpToolJson(res)
    }
    const spec = {
      id: 'travel-table', widgetType: 'compare', variant: 'matrix', title: '이동 방법', columns: ['비용', '시간'],
      rows: [{ label: '기차', cells: ['3만 원', '한 시간'] }, { label: '버스', cells: ['2만 원', '두 시간'] }],
    }
    const { createdId } = await call('desk_annotate', { kind: 'widget', spec, placementIntent: { relation: 'auto', topic: spec.title } })
    assert.ok(createdId)
    const read = async () => {
      const card = await call('egdesk_read_card', { cardId: createdId })
      return card.status === 'read' ? card.visibleText : null
    }
    const capture = () => firefox.callChrome((id, selector) => {
      const el = document.getElementById(id)
      const state = window.__egdesk.state
      const box = ({ x, y, width: w, height: h }) => ({ x, y, w, h })
      const body = el.querySelector('.egd-widget-card-body')
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
      const visible = item => item.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      const lines = Array.from(body.querySelectorAll('table, button, svg')).filter(visible)
        .map(item => box(item.getBoundingClientRect())).filter(item => item.w && item.h)
      const rows = Array.from(el.querySelectorAll('tbody tr'), tr => Array.from(tr.cells, cell => cell.innerText.trim()))
      while (walker.nextNode()) {
        const parent = walker.currentNode.parentElement
        if (!walker.currentNode.textContent.trim() || parent.closest('table,button,svg') || !visible(parent)) continue
        const range = document.createRange()
        range.selectNodeContents(walker.currentNode)
        for (const r of range.getClientRects()) if (r.width && r.height) lines.push(box(r))
      }
      return { position: box(el.getBoundingClientRect()), view: box(body.getBoundingClientRect()), text: el.innerText,
        lines, pan: { x: state.pan.x, y: state.pan.y },
        zoom: state.zoom, browserZoom: window.browsingContext?.fullZoom ?? window.docShell?.browsingContext?.fullZoom ?? null,
        rows, vw: window.innerWidth, vh: window.innerHeight,
        focused: document.activeElement === document.querySelector(selector) }
    }, createdId, button)
    const beforeText = await waitUntil(read, { timeoutMs: 5000, label: 'MCP comparison card' })
    await snap('before')
    const before = await capture()
    const hit = clickableRegion(await firefox.callChrome(hitMap, button))
    assert.ok(hit?.box, '보드 목록을 실제로 누를 수 있어야 한다')
    const { zoom, browserZoom, vw, vh } = before
    assert.deepEqual([vw, vh, zoom, browserZoom], [1280, 800, 1, 1])
    const row = { screen: 'desk', task: 'return', agent: 'driver', run: 1, zoom, browserZoom, vw, vh }
    const actions = [{ ...row, seq: 1, kind: 'click', target: 'boards', ...hit.box, expect: 'open', shot: dir ? 'before.png' : null }]
    const perform = async input => {
      try { await firefox.send('WebDriver:PerformActions', { actions: [input] }) }
      finally { await firefox.send('WebDriver:ReleaseActions', {}) }
    }
    const click = ({ x, y, w, h }) => perform({ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
      { type: 'pointerMove', origin: 'viewport', x: Math.floor(x + w / 2), y: Math.floor(y + h / 2), duration: 0 },
      { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
    ] })
    const press = (...keys) => perform({ type: 'key', id: 'keyboard', actions: keys.flatMap(value => [
      { type: 'keyDown', value }, { type: 'keyUp', value },
    ]) })
    await click(hit.box)
    const panel = open => waitUntil(() => firefox.callChrome(expected => {
      const visible = !!document.getElementById('egd-agenda-switcher')?.getClientRects().length
      return visible === expected
    }, open), { timeoutMs: 3000, label: 'Board list visible ' + open })
    await panel(true)
    Object.assign(actions[0], { actual: 'open', match: 'same', missed: false })
    await snap('boards')
    actions.push({ ...row, seq: 2, kind: 'key', keys: 1, expect: 'close' })
    await press('\uE00C')
    await panel(false)
    Object.assign(actions[1], { actual: 'close', match: 'same' })
    await snap('after')
    const after = await capture()
    const afterText = await read()
    for (const [screen, api] of [[before, beforeText], [after, afterText]]) {
      const expected = spec.rows.map(item => [item.label, ...item.cells])
      assert.deepEqual(screen.rows, expected, '비교표 행의 항목과 값이 같은 순서로 보여야 한다')
      assert.deepEqual(api, [...spec.columns, ...expected.flat()], 'MCP도 같은 행을 같은 순서로 읽어야 한다')
    }
    const fact = ({ position, text, zoom, pan }, api) => ({ position, text, zoom, pan, api })
    const compared = compareFacts(fact(before, beforeText), fact(after, afterText))
    const restored = clickableRegion(await firefox.callChrome(hitMap, button))
    actions.push({ ...row, seq: 3, kind: 'interrupt', kept: compared.same, lost: compared.changed, returnSteps: 1, covered: !restored?.box })
    const metrics = measureActions(actions, { correctFirst: ['boards'], completed: compared.changed.length === 0 && after.focused })
    const space = contentSpace(before.view, before.lines)
    t.diagnostic(JSON.stringify({ vw, vh, zoom, browserZoom, fraction: hit.fraction, focused: after.focused, space, metrics }))
    if (dir) fs.writeFileSync(path.join(dir, 'actions.jsonl'), actions.map(e => JSON.stringify(e) + '\n').join(''), { flag: 'wx', mode: 0o600 })
    assert.deepEqual(compared.changed, [])
    assert.deepEqual(compared.unknown, [])
    assert.ok(after.focused, '보드 목록을 닫으면 그 단추로 초점이 돌아온다')
    assert.ok(restored?.box)
    assert.ok(space && space.horizontal > 0 && space.vertical > 0)

    // 고쳐 보기 회차의 일부러 틀린 입력은 앞 회차의 동작 수에 넣지 않는다.
    await snap('edit')
    const zoomButton = '[data-testid="canvas-zoom-value"]'
    const zoomHit = clickableRegion(await firefox.callChrome(hitMap, zoomButton))
    assert.ok(zoomHit?.box)
    const neighbors = []
    for (const label of ['캔버스 축소', '캔버스 확대', '열린 창 전체 보기']) {
      const neighbor = clickableRegion(await firefox.callChrome(hitMap, '#egd-zoom-indicator button[aria-label="' + label + '"]'))
      assert.ok(neighbor?.box)
      neighbors.push(neighbor.box)
    }
    const spacing = targetSpacing(zoomHit.box, neighbors)
    const size = targetSize({ ...zoomHit.box, zoom, browserZoom, ...spacing })
    await click(zoomHit.box)
    const wrong = ['5', '0', '0', '\uE007']
    await press(...wrong)
    const zoomField = () => firefox.callChrome(() => {
      const input = document.querySelector('[data-testid="canvas-zoom-input"]')
      return { open: !input.hidden, invalid: input.getAttribute('aria-invalid'), focused: input === document.activeElement,
        selected: input.value.slice(input.selectionStart, input.selectionEnd), zoom: window.__egdesk.state.zoom }
    })
    await snap('invalid')
    assert.deepEqual(await zoomField(), { open: true, invalid: 'true', focused: true, selected: '500', zoom: 1 })
    const fix = ['8', '0', '\uE007']
    await press(...fix)
    await waitUntil(() => firefox.callChrome(() => Math.abs(window.__egdesk.state.zoom - 0.8) < 0.001 &&
      document.querySelector('[data-testid="canvas-zoom-value"]').textContent === '80%'), { timeoutMs: 4000, label: 'Corrected zoom' })
    await snap('corrected')
    const corrected = await zoomField()
    assert.equal(corrected.open, false)
    assert.equal(corrected.invalid, null)
    assert.deepEqual(await read(), beforeText)
    const recovery = { ...row, task: 'correct' }
    if (dir) {
      const events = [
        { ...recovery, seq: 1, kind: 'click', target: 'zoom', ...zoomHit.box, ...spacing, shot: 'edit.png' },
        { ...recovery, seq: 2, kind: 'key', target: 'zoom', keys: wrong.length, deliberateMistake: true, actual: 'invalid', shot: 'invalid.png' },
        { ...recovery, seq: 3, kind: 'key', target: 'zoom', keys: fix.length, actual: 'corrected', shot: 'corrected.png' },
      ]
      fs.writeFileSync(path.join(dir, 'correct.jsonl'), events.map(e => JSON.stringify(e) + '\n').join(''), { flag: 'wx', mode: 0o600 })
    }
    t.diagnostic('배율 잘못 입력 뒤 복구 ' + JSON.stringify({ zoom: corrected.zoom, keys: fix.length, button: zoomHit.box, spacing, size }))
  } finally {
    await stack.teardown()
  }
})

// ============================================================================
// TEST 2: Real-Firefox 1440x900 Default-Boot Defect-Proof Regression Gates
//         (Exposes 3 genuine real-Firefox production defects for int-wt fix!)
// ============================================================================

test(
  'Wave 24B Test 2 (Defect Proofs #1/#2/#3): Real Firefox 1440x900 default-boot topography HUD-inset fidelity, dock-clearance, & multi-card defect IDs',
  { timeout: 120000 },
  async (t) => {
    const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: false })
    const { bridge, firefox } = stack

    try {
      const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl, timeoutMs: 10000 })
      const guideRes = await mcp.callTool('egdesk', {})
      assert.notEqual(guideRes.isError, true)
      const sessionToken = parseMcpToolJson(guideRes).sessionToken

      let card1Id = null
      let card2Id = null

      await t.test(
        'Defect Proof #1: collectLiveDeskTopographyState() (eg-desk-surface.uc.js:47537-47552) must not double-subtract DEFAULT_HUD_SAFE_INSETS',
        async () => {
          const inspectRes = await mcp.callTool('egdesk', { action: 'desk_inspect', args: {}, sessionToken })
          assert.notEqual(inspectRes.isError, true)
          const inspected = parseMcpToolJson(inspectRes)
          assert.equal(inspected.live, true)

          const zoom = inspected.camera?.zoom || 1
          const safe = inspected.viewport
          const safeWorld = inspected.topography?.viewportWorldSafeRect
          assert.ok(safe && safeWorld, 'Live inspect must return viewport and topography.viewportWorldSafeRect')

          const expectedSafeWorldW = safe.width / zoom
          const expectedSafeWorldH = safe.height / zoom
          const widthDelta = Math.abs(safeWorld.width - expectedSafeWorldW)
          const heightDelta = Math.abs(safeWorld.height - expectedSafeWorldH)

          assert.ok(
            widthDelta <= 8 && heightDelta <= 8,
            `Double HUD inset bug at eg-desk-surface.uc.js:47537-47552: `
            + `safeViewportRect() already measured HUD-cleared ${safe.width}x${safe.height} (expected world ${expectedSafeWorldW.toFixed(1)}x${expectedSafeWorldH.toFixed(1)} at zoom=${zoom}), `
            + `but computeBoardTopography() subtracted DEFAULT_HUD_SAFE_INSETS a second time yielding ${safeWorld.width}x${safeWorld.height} `
            + `(lost ${widthDelta.toFixed(1)}x${heightDelta.toFixed(1)} world px AND shifted viewportWorldRect above #egd-dock so computeHudOverlapPx2 returns 0 for dock collisions!)`,
          )
        },
      )

      await t.test(
        'Defect Proof #2: 1440x900 default-boot contextual placement of 4-rank 7-node ontology graph + explain-anchor bar chart must have 0 #egd-dock hud_occlusion',
        async () => {
          const c1Res = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: ONTOLOGY_7NODE_GRAPH_4RANK_SPEC,
              placementIntent: { relation: 'auto', topic: '온톨로지 4계층' },
              autoAvoidOverlap: true,
            },
            sessionToken,
          })
          assert.notEqual(c1Res.isError, true)
          card1Id = parseMcpToolJson(c1Res).createdId

          const c2Res = await mcp.callTool('egdesk', {
            action: 'desk_annotate',
            args: {
              kind: 'widget',
              spec: RELEASE_VERIFY_BAR_V1_SPEC,
              placementIntent: { anchorIds: [card1Id], relation: 'explain-anchor', topic: '실반영 검증' },
              autoAvoidOverlap: true,
            },
            sessionToken,
          })
          assert.notEqual(c2Res.isError, true)
          card2Id = parseMcpToolJson(c2Res).createdId

          const auditRes = await mcp.callTool('egdesk', {
            action: 'desk_audit_visual',
            args: { cardIds: [card1Id, card2Id], goal: '1440x900 HUD 회피 검증', runDecisionAudit: false },
            sessionToken,
          })
          assert.notEqual(auditRes.isError, true)
          const auditBody = parseMcpToolJson(auditRes)
          const hudDefects = (auditBody.audit.geometryAudit.defects || []).filter(d => d.code === 'hud_occlusion')

          assert.equal(
            hudDefects.length,
            0,
            `1440x900 default-boot placement must have 0 hud_occlusion defects (bugs at eg-desk-surface.uc.js:47546-47552, 47996-48009 & EGDeskCanvasLayout.sys.mjs:2194-2234); got: ${JSON.stringify(hudDefects)}`,
          )
          assert.equal(
            auditBody.audit.geometryAudit.ok,
            true,
            `1440x900 default-boot multi-card Layer A must pass with 0 defects; got: ${JSON.stringify(auditBody.audit.geometryAudit.defects)}`,
          )
        },
      )

      await t.test(
        'Defect Proof #3: multi-card audit_visual merge (eg-desk-surface.uc.js:48530-48539) must not double-prefix cardId or prefix HUD/neighbor IDs',
        async () => {
          assert.ok(card1Id && card2Id, 'Cards from subtest 2b must exist')
          // Deliberately move card2 onto #egd-dock inside real Firefox DOM to guarantee a card-level hud_occlusion defect
          await firefox.callChrome((cid) => {
            const card = document.getElementById(cid)
            const dock = document.getElementById('egd-dock')
            const layer = document.getElementById('egd-canvas-layer')
            if (!card || !dock || !layer) return
            const zoom = window.__egdesk.state.zoom || 1
            const panX = window.__egdesk.state.pan?.x || 0
            const panY = window.__egdesk.state.pan?.y || 0
            const dr = dock.getBoundingClientRect()
            const worldX = Math.round((dr.left - panX) / zoom)
            const worldY = Math.round((dr.top - panY) / zoom)
            card.style.left = `${worldX}px`
            card.style.top = `${worldY}px`
          }, card2Id)

          const auditRes = await mcp.callTool('egdesk', {
            action: 'desk_audit_visual',
            args: { cardIds: [card1Id, card2Id], goal: '다중 카드 결함 ID 검증', runDecisionAudit: false },
            sessionToken,
          })
          assert.notEqual(auditRes.isError, true)
          const auditBody = parseMcpToolJson(auditRes)
          const defects = auditBody.audit.geometryAudit.defects || []
          const hudDefects = defects.filter(d => d.code === 'hud_occlusion')
          assert.ok(hudDefects.length >= 1, 'Forced dock overlap negative control must emit at least 1 hud_occlusion defect')

          const badElementIds = defects
            .map(d => d.elementId)
            .filter(id => typeof id === 'string' && /^([^:]+):\1$/.test(id))
          const badHudOtherIds = hudDefects
            .map(d => d.otherElementId)
            .filter(id => typeof id === 'string' && id.includes(':'))

          assert.deepEqual(
            badElementIds,
            [],
            `Multi-card audit_visual merge (eg-desk-surface.uc.js:48531) MUST NOT double-prefix cardId as "cardId:cardId"; got: ${JSON.stringify(badElementIds)}`,
          )
          assert.deepEqual(
            badHudOtherIds,
            [],
            `Multi-card audit_visual merge (eg-desk-surface.uc.js:48532) MUST NOT prefix HUD otherElementId as "cardId:egd-dock"; got: ${JSON.stringify(badHudOtherIds)}`,
          )
        },
      )
    } finally {
      await stack.teardown()
    }
  },
)
