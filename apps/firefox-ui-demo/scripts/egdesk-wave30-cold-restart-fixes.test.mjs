/**
 * egdesk-wave30-cold-restart-fixes.test.mjs
 *
 * Focused behavioral + negative-control unit regression suite for the 4 real defects
 * caught & fixed during Wave 30 (Full 2-Process Real-Firefox + Real-Bridge Cold-Restart E2E):
 *   - #W30-1 (P1): EGDeskVisualAudit.sys.mjs sub-pixel CSS-transform app-unit flush-seam guard at rectScale < 1
 *                  (plus unrounded pre-scale normalization) with negative control proving real >=0.2px overlaps fail.
 *   - #W30-2 (P1): eg-desk-surface.uc.js state.vpcHost.syncFromBridge() + SSE ready auto-sync + HTTP error propagation
 *                  (Calm Owner Default preserved on 0 sessions; active VPC auto-mounted; revoked/purged excluded).
 *   - #W30-3 (P2): eg-desk-surface.uc.js spawnVisualWidgetCard({ restore: true }) preserves persisted updatedAt
 *                  (while fresh create / in-place update stamps fresh updatedAt).
 *   - #W30-4 (P1): EGDeskCanvasLayout.sys.mjs resolveContextualPlacement never intrudes into unrelated open Entity
 *                  Frames during finalPool tier selection (while still allowing anchor's own frame / collapsed frame obstacles).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs'
import * as VisualAudit from '../overlay/resources/EGDeskVisualAudit.sys.mjs'
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')

function extractBalancedBlock(src, startMarker) {
  const start = src.indexOf(startMarker)
  assert.ok(start >= 0, `start marker not found: ${startMarker}`)
  let scan = src.indexOf('(', start)
  if (scan >= 0) {
    let pDepth = 0
    for (; scan < src.length; scan += 1) {
      if (src[scan] === '(') pDepth += 1
      else if (src[scan] === ')') {
        pDepth -= 1
        if (pDepth === 0) {
          scan += 1
          break
        }
      }
    }
  } else {
    scan = start
  }
  let idx = src.indexOf('{', scan)
  assert.ok(idx >= 0, `opening brace not found for: ${startMarker}`)
  let depth = 0
  let inStr = null
  let inLineComment = false
  let inBlockComment = false
  for (; idx < src.length; idx += 1) {
    const ch = src[idx]
    const next = src[idx + 1]
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; idx += 1 } continue }
    if (inStr) { if (ch === '\\') { idx += 1; continue } if (ch === inStr) inStr = null; continue }
    if (ch === '/' && next === '/') { inLineComment = true; idx += 1; continue }
    if (ch === '/' && next === '*') { inBlockComment = true; idx += 1; continue }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return src.slice(start, idx + 1)
    }
  }
  throw new Error(`unbalanced block for: ${startMarker}`)
}

function makeMockEl(tag, { className = '', attrs = {}, rect = null, text = '', fontSizePx = 13 } = {}, children = []) {
  const attrMap = new Map(Object.entries(attrs))
  const classList = new Set(String(className || '').split(/\s+/).filter(Boolean))
  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    className,
    classList: {
      contains: c => classList.has(c),
      [Symbol.iterator]: () => classList.values(),
    },
    textContent: text,
    children,
    scrollWidth: 0,
    clientWidth: 0,
    scrollHeight: 0,
    clientHeight: 0,
    getAttribute: k => (attrMap.has(k) ? String(attrMap.get(k)) : null),
    getBoundingClientRect: () => rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
    computedStyle: { display: 'block', visibility: 'visible', opacity: '1', fontSize: `${fontSizePx}px` },
  }
  return el
}

// ============================================================================
// #W30-1: Sub-pixel CSS-transform app-unit flush-seam guard at rectScale < 1
// ============================================================================

test('#W30-1: EGDeskVisualAudit filters 1-app-unit Gecko flush timeline seams at 0.53x zoom while catching genuine overlaps', () => {
  // Exact real-Gecko measurements observed at zoom = 0.5304212168486739:
  // item0.bottom = 619.3500061035156 (37161/60), item1.top = 619.3333129882812 (37160/60) -> 1/60px screen seam!
  const zoom = 0.5304212168486739
  const flushTimelineCard = makeMockEl(
    'div',
    { attrs: { 'data-card-id': 'w30-timeline-flush' }, rect: { left: 100, top: 560, right: 340, bottom: 720, width: 240, height: 160 } },
    [
      makeMockEl(
        'li',
        {
          className: 'egd-widget-timeline-item',
          attrs: { 'data-egd-va-role': 'diagram-timeline-item', 'data-egd-va-id': 't1' },
          rect: { left: 110, top: 587.5166625976562, right: 326.4166564941406, bottom: 619.3500061035156, width: 216.41665649414062, height: 31.833343505859375 },
        },
        [
          makeMockEl('span', {
            className: 'egd-widget-timeline-time',
            rect: { left: 120, top: 587.5166625976562, right: 132.8333282470703, bottom: 594.9499969482422, width: 12.833328247070312, height: 7.4333343505859375 },
            text: '1단계',
            fontSizePx: 11,
          }),
        ],
      ),
      makeMockEl(
        'li',
        {
          className: 'egd-widget-timeline-item',
          attrs: { 'data-egd-va-role': 'diagram-timeline-item', 'data-egd-va-id': 't2' },
          rect: { left: 110, top: 619.3333129882812, right: 326.4166564941406, bottom: 651.1666564941406, width: 216.41665649414062, height: 31.833343505859375 },
        },
        [
          makeMockEl('span', {
            className: 'egd-widget-timeline-time',
            rect: { left: 120, top: 619.3333129882812, right: 133.64999389648438, bottom: 626.7666473388672, width: 13.649993896484375, height: 7.4333343505859375 },
            text: '2단계',
            fontSizePx: 11,
          }),
        ],
      ),
    ],
  )

  const invFlush = VisualAudit.extractVisualElementInventory(flushTimelineCard, {
    cardId: 'w30-timeline-flush',
    cardRect: { left: 100, top: 528, right: 340, bottom: 720, width: 240, height: 192 },
    zoom: 1,
    rectScale: zoom,
    getComputedStyle: el => el.computedStyle,
  })
  const auditFlush = VisualAudit.auditVisualRegionGeometry(invFlush)
  assert.equal(
    auditFlush.ok,
    true,
    `1-app-unit Gecko flush timeline seam at 0.53x MUST NOT trigger false positive: ${JSON.stringify(auditFlush.defects)}`,
  )
  assert.equal(auditFlush.defectCount, 0)

  // Negative control at exact same 0.53x zoom: a REAL 2px world overlap (1.06px screen overlap) MUST STILL BE CAUGHT!
  const realOverlapCard = makeMockEl(
    'div',
    { attrs: { 'data-card-id': 'w30-timeline-real-overlap' }, rect: { left: 100, top: 560, right: 340, bottom: 720, width: 240, height: 160 } },
    [
      makeMockEl('li', {
        className: 'egd-widget-timeline-item',
        attrs: { 'data-egd-va-role': 'diagram-timeline-item', 'data-egd-va-id': 't1' },
        rect: { left: 110, top: 587.5, right: 326.4, bottom: 620.4, width: 216.4, height: 32.9 },
        text: '1단계 작업',
        fontSizePx: 12,
      }),
      makeMockEl('li', {
        className: 'egd-widget-timeline-item',
        attrs: { 'data-egd-va-role': 'diagram-timeline-item', 'data-egd-va-id': 't2' },
        rect: { left: 110, top: 619.3, right: 326.4, bottom: 651.2, width: 216.4, height: 31.9 },
        text: '2단계 작업',
        fontSizePx: 12,
      }),
    ],
  )
  const invReal = VisualAudit.extractVisualElementInventory(realOverlapCard, {
    cardId: 'w30-timeline-real-overlap',
    cardRect: { left: 100, top: 528, right: 340, bottom: 720, width: 240, height: 192 },
    zoom: 1,
    rectScale: zoom,
    getComputedStyle: el => el.computedStyle,
  })
  const auditReal = VisualAudit.auditVisualRegionGeometry(invReal)
  assert.equal(auditReal.ok, false, 'Real ~2px world overlap at 0.53x zoom MUST be caught')
  assert.ok(auditReal.defects.some(d => d.code === 'inner_element_overlap'))
})

// ============================================================================
// #W30-2: state.vpcHost.syncFromBridge() + SSE ready auto-sync + HTTP error check
// ============================================================================

test('#W30-2: state.vpcHost.syncFromBridge auto-mounts active VPCs, preserves Calm Owner Default on 0 sessions, and rejects HTTP error envelopes', async () => {
  // Verify SSE ready handler invokes state.vpcHost.syncFromBridge()
  assert.match(
    SURFACE_JS,
    /syncVisualBriefFromBridge[\s\S]{0,200}state\.vpcHost\?\.syncFromBridge/,
    'SSE ready handler MUST invoke state.vpcHost.syncFromBridge() on boot/reconnect',
  )

  const vpcStart = SURFACE_JS.indexOf('// Calm Virtual PC host state & P15 provenance helper')
  const vpcEnd = SURFACE_JS.indexOf('async function syncVisualBriefFromBridge', vpcStart)
  assert.ok(vpcStart >= 0 && vpcEnd > vpcStart, 'state.vpcHost IIFE markers must exist')
  const vpcBlock = SURFACE_JS.slice(vpcStart, vpcEnd)
  assert.ok(vpcBlock.includes('syncFromBridge'))

  // Minimal DOM container for #egd-desk-rail .egd-rail-left
  const makeNode = (tag) => {
    const attrs = new Map()
    const children = []
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      children,
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)) },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null },
      appendChild(ch) { ch.parentNode = node; children.push(ch); return ch },
      remove() {
        if (!node.parentNode) return
        const i = node.parentNode.children.indexOf(node)
        if (i >= 0) node.parentNode.children.splice(i, 1)
        node.parentNode = null
      },
      replaceWith(next) {
        if (!node.parentNode) return
        const p = node.parentNode
        const i = p.children.indexOf(node)
        p.children.splice(i, 1, next)
        next.parentNode = p
        node.parentNode = null
      },
      addEventListener() {},
      querySelector(sel) {
        if (sel === '.egd-vpc-host-pill') return children.find(c => c.className === 'egd-vpc-host-pill') || null
        return null
      },
      querySelectorAll(sel) {
        const out = []
        const walk = (n) => {
          for (const c of n.children || []) {
            if (sel === '.egd-vpc-host-pill-btn' && c.className === 'egd-vpc-host-pill-btn') out.push(c)
            walk(c)
          }
        }
        walk(node)
        return out
      },
    }
    return node
  }

  const railLeft = makeNode('div')
  const state = {}
  const ctx = {
    state,
    document: {
      documentElement: { dataset: {} },
      createElement: makeNode,
      querySelector: sel => (sel === '#egd-desk-rail .egd-rail-left' ? railLeft : null),
      querySelectorAll: sel => railLeft.querySelectorAll(sel),
    },
    window: { dispatchEvent() {} },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
    sanitizeInspectText: s => String(s || '').trim(),
    briefFetchJson: async () => ({ ok: false, status: 503 }),
  }

  vm.runInNewContext(vpcBlock, ctx)
  assert.equal(typeof state.vpcHost?.syncFromBridge, 'function')

  // 1) Negative control: HTTP error envelope `{ ok: false, status: 503 }` MUST return ok=false and NOT touch rail
  const errRes = await state.vpcHost.syncFromBridge()
  assert.equal(errRes.ok, false, 'HTTP error envelope must return ok=false (not silently ok=true)')
  assert.equal(railLeft.children.length, 0)

  // 2) Calm Owner Default: 0 sessions -> returns ok=true, mounted=false, 0 rail children
  const emptyRes = await state.vpcHost.syncFromBridge(async () => ({ ok: true, sessions: [] }))
  assert.equal(emptyRes.ok, true)
  assert.equal(emptyRes.mounted, false)
  assert.equal(railLeft.children.length, 0)

  // 3) Active + purged persisted sessions -> auto-mounts ONLY pc:owner + active VPC
  const syncRes = await state.vpcHost.syncFromBridge(async () => ({
    ok: true,
    sessions: [
      { vpcId: 'vpc:persist-active', label: '영속 활성 가상 PC', status: 'active', revokedAt: null, transcriptsPurgedAt: null },
      { vpcId: 'vpc:persist-purged', label: '영속 정리 가상 PC', status: 'purged', revokedAt: 1700000000000, transcriptsPurgedAt: 1700000000001 },
    ],
  }))
  assert.equal(syncRes.ok, true)
  assert.equal(syncRes.mounted, true)
  const renderedIds = railLeft.querySelectorAll('.egd-vpc-host-pill-btn').map(b => b.getAttribute('data-vpc-host-id'))
  assert.deepEqual(renderedIds, ['pc:owner', 'vpc:persist-active'])

  // 4) #W32-6: Fetch-like custom fetchImpl returning { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
  //    MUST return ok=false (not ok=true with empty sessions!) and preserve the mounted VPC switcher pill & activeHost!
  state.vpcHost.setActiveHost('vpc:persist-active')
  const fetchErrRes = await state.vpcHost.syncFromBridge(async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'unavailable' }),
  }))
  assert.equal(fetchErrRes.ok, false)
  assert.equal(fetchErrRes.error, 'http-503')
  assert.equal(state.vpcHost.getActiveHost(), 'vpc:persist-active', 'transient 503 must preserve active VPC host')
  assert.deepEqual(
    railLeft.querySelectorAll('.egd-vpc-host-pill-btn').map(b => b.getAttribute('data-vpc-host-id')),
    ['pc:owner', 'vpc:persist-active'],
    'transient 503 must preserve rendered VPC switcher pill',
  )
})

// ============================================================================
// #W30-3: spawnVisualWidgetCard({ restore: true }) preserves persisted updatedAt
// ============================================================================

test('#W30-3: VisualWidgets validateVisualWidgetSpec + spawnVisualWidgetCard restore preserves saved updatedAt without clobbering', () => {
  const savedTs = 1797449000123
  const spec = {
    id: 'w30-ts-test',
    widgetType: 'chart',
    variant: 'bar',
    title: '타임스탬프 보존 테스트',
    items: [{ label: '항목 A', value: 95, valueText: '95%' }],
    updatedAt: savedTs,
  }
  const restored = VisualWidgets.validateVisualWidgetSpec(spec, { now: spec.updatedAt })
  assert.equal(restored.ok, true)
  assert.equal(restored.widget.updatedAt, savedTs)

  // Verify spawnVisualWidgetCard passes { now: rawSpec.updatedAt } on restore and preserveUpdatedAt to renderIntoShell
  const spawnSrc = extractBalancedBlock(SURFACE_JS, 'function spawnVisualWidgetCard(options = {})')
  assert.match(spawnSrc, /options\.restore\s*&&\s*Number\.isFinite\(rawSpec\?\.updatedAt\)/)
  assert.match(spawnSrc, /renderIntoShell\(widget,\s*\{\s*preserveUpdatedAt:\s*true\s*\}\)/)
})

// ============================================================================
// #W30-4: resolveContextualPlacement never intrudes into unrelated open Entity Frames
// ============================================================================

test('#W30-4: resolveContextualPlacement prefers frame-clean pockets over unrelated open Entity Frame interiors in finalPool tiers', () => {
  // Reproduce the exact Wave 30 post-restart topography:
  //   - Open Entity Frame wrapping W1 (tall) + W2 (shorter), leaving an empty internal pocket under W2!
  //   - W3 & W4 outside to the right of the Entity Frame.
  //   - Spawning W5 anchored to W3 (which is NOT in the Entity Frame!) MUST have 0px² overlap with the Entity Frame!
  const frameRect = { x: 136, y: 54, width: 1128, height: 673 }
  const topo = CanvasLayout.computeBoardTopography({
    cards: [
      { id: 'w1', kind: 'widget', title: '아키텍처', rect: { x: 160, y: 150, width: 460, height: 545 } },
      { id: 'w2', kind: 'widget', title: '핵심 지표', rect: { x: 760, y: 150, width: 480, height: 280 } },
      { id: 'w3', kind: 'widget', title: '우선순위 2x2', rect: { x: 1312, y: 150, width: 460, height: 340 } },
      { id: 'w4', kind: 'widget', title: '복구 타임라인', rect: { x: 1312, y: 560, width: 460, height: 350 } },
    ],
    frames: [
      { id: 'w30-frame-core', label: '영속 핵심 검증 묶음', cardIds: ['w1', 'w2'], rect: frameRect, collapsed: false },
    ],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 40, y: 20 }, zoom: 0.69 },
  })

  const decision = CanvasLayout.resolveContextualPlacement(topo, {
    anchorIds: ['w3'],
    relation: 'explain-anchor',
    topic: '재기동 후 신규 맥락 위젯',
    size: { width: 475, height: 310 },
  })

  assert.equal(decision.action, 'place')
  assert.equal(decision.overlapPx2, 0)

  // Compute footprint at zoom=0.69 (chromeTop = ceil(32/0.69) = 47)
  const g = decision.geometry
  const chromeTop = Math.ceil(32 / 0.69)
  const fp = { x: g.x, y: g.y - chromeTop, width: g.width, height: g.height + chromeTop }

  const overlapWithUnrelatedFrame = (() => {
    const ow = Math.max(0, Math.min(fp.x + fp.width, frameRect.x + frameRect.width) - Math.max(fp.x, frameRect.x))
    const oh = Math.max(0, Math.min(fp.y + fp.height, frameRect.y + frameRect.height) - Math.max(fp.y, frameRect.y))
    return ow * oh
  })()
  assert.equal(
    overlapWithUnrelatedFrame,
    0,
    `W5 anchored to W3 MUST have 0px² overlap with unrelated Entity Frame (placed=${JSON.stringify(fp)}, frame=${JSON.stringify(frameRect)})`,
  )

  // Verify 0px² overlap against all 4 existing cards too
  for (const card of topo.cards) {
    const ow = Math.max(0, Math.min(fp.x + fp.width, card.footprint.x + card.footprint.width) - Math.max(fp.x, card.footprint.x))
    const oh = Math.max(0, Math.min(fp.y + fp.height, card.footprint.y + card.footprint.height) - Math.max(fp.y, card.footprint.y))
    assert.equal(ow * oh, 0, `W5 must have 0px² overlap with ${card.id}`)
  }
})
