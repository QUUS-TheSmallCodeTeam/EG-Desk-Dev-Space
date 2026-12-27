import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  DEFAULT_REPORT_JSON_PATH,
  isOption1EdgeBarMode,
  resolveWave41Config,
  selectFinalCheckpointKey,
  evaluateLegacyChromeSweepStep,
  evaluateOption1TargetBarSnapshot,
  evaluatePattern1FrameVisibility,
} from './egdesk-wave41-bar-check.support.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const WAVE41_TEST_PATH = path.join(HERE, 'egdesk-live-wave41-50round-interleaved-chaos-endurance-e2e.test.mjs')

function makeHealthyOption1Snap(overrides = {}) {
  return {
    rootAttrs: {
      worldFixed: '1',
      edgeBar: '1',
      chromeLayer: '1',
      designVirtual: true,
    },
    viewport: { width: 1440, height: 900 },
    zoom: 1,
    card: {
      id: 'egd-widget-card-2',
      connected: true,
      hidden: false,
      selected: true,
      active: true,
      outlineStyle: 'solid',
      outlineWidthPx: 2,
      rect: { top: 356, left: 495, width: 470, height: 214 },
    },
    cardTitle: {
      exists: true,
      text: 'R3 카오스 흐름도 · 초기본',
      display: 'block',
      visibility: 'visible',
      rect: { top: 368, left: 608, width: 132, height: 16 },
      hitMatch: true,
      hitChain: ['strong.egd-widget-card-title'],
    },
    ecb: {
      exists: true,
      parentTag: 'html',
      parentId: 'main-window',
      hidden: false,
      openAttr: '1',
      mode: 'single',
      cardIdAttr: 'egd-widget-card-2',
      display: 'flex',
      visibility: 'visible',
      opacity: 1,
      rect: { top: 60, left: 532, width: 376, height: 36 },
      titleText: 'R3 카오스 흐름도 · 초기본',
      focusBtnExists: true,
      focusBtnDisabled: false,
      focusBtnText: '최대화',
      focusBtnLabel: '집중/최대화',
      focusBtnRect: { top: 66, left: 700, width: 52, height: 24 },
      focusHitMatch: true,
      focusHitChain: ['button.egd-ecb-btn-focus'],
    },
    ...overrides,
  }
}

test('wave41 support: mode detection separates legacy and Option 1', () => {
  assert.equal(isOption1EdgeBarMode({ edgeBar: '1' }), true)
  assert.equal(isOption1EdgeBarMode({ edgeBar: 'true' }), true)
  assert.equal(isOption1EdgeBarMode({ edgeBar: '0' }), false)
  assert.equal(isOption1EdgeBarMode({ edgeBar: null }), false)
  assert.equal(isOption1EdgeBarMode({}), false)
})

test('wave41 support: resolveWave41Config preserves 50-round and original report defaults', () => {
  const def = resolveWave41Config({})
  assert.equal(def.totalRounds, 50)
  assert.equal(def.partialRun, false)
  assert.equal(def.reportJsonPath, DEFAULT_REPORT_JSON_PATH)
  assert.deepEqual(def.requiredCheckpoints, ['baseline', 'R1', 'R10', 'R20', 'R30', 'R40', 'R50'])

  const custom = resolveWave41Config({
    EGDESK_WAVE41_ROUNDS: '12',
    EGDESK_WAVE41_REPORT_PATH: '/tmp/wave41/out.json',
  })
  assert.equal(custom.totalRounds, 12)
  assert.equal(custom.partialRun, true)
  assert.equal(custom.reportJsonPath, '/tmp/wave41/out.json')
  assert.deepEqual(custom.requiredCheckpoints, ['baseline', 'R1', 'R10'])

  assert.throws(() => resolveWave41Config({ EGDESK_WAVE41_ROUNDS: '0' }), /EGDESK_WAVE41_ROUNDS/)
  assert.throws(() => resolveWave41Config({ EGDESK_WAVE41_ROUNDS: '51' }), /EGDESK_WAVE41_ROUNDS/)
  assert.throws(() => resolveWave41Config({ EGDESK_WAVE41_ROUNDS: 'abc' }), /EGDESK_WAVE41_ROUNDS/)
})

test('wave41 support: legacy 4px chrome bar rule is strictly preserved', () => {
  const okStep = evaluateLegacyChromeSweepStep({
    targetZoom: 1,
    actualZoom: 1,
    chromeItems: 1,
    barDisplay: 'flex',
    barRect: { top: 324, bottom: 356, width: 470, height: 32 },
    cardRect: { top: 356, left: 495, width: 470, height: 214 },
    gapY: 0,
  })
  assert.equal(okStep.ok, true)
  assert.equal(okStep.mode, 'legacy')
  assert.deepEqual(okStep.failures, [])

  const exact4 = evaluateLegacyChromeSweepStep({
    targetZoom: 1,
    actualZoom: 1.02,
    chromeItems: 1,
    barDisplay: 'flex',
    barRect: { top: 320, bottom: 352, width: 470, height: 32 },
    cardRect: { top: 356, left: 495, width: 470, height: 214 },
    gapY: 4,
  })
  assert.equal(exact4.ok, true)

  const drift5 = evaluateLegacyChromeSweepStep({
    targetZoom: 1,
    actualZoom: 1,
    chromeItems: 1,
    barDisplay: 'flex',
    barRect: { top: 319, bottom: 351, width: 470, height: 32 },
    cardRect: { top: 356, left: 495, width: 470, height: 214 },
    gapY: 5,
  })
  assert.equal(drift5.ok, false)
  assert.ok(drift5.failures.some(f => f.code === 'legacy_chrome_bar_drift'))

  const missingBar = evaluateLegacyChromeSweepStep({
    targetZoom: 1,
    actualZoom: 1,
    chromeItems: 1,
    barDisplay: 'none',
    barRect: { top: 0, bottom: 0, width: 0, height: 0 },
    cardRect: { top: 356, left: 495, width: 470, height: 214 },
    gapY: 356,
  })
  assert.equal(missingBar.ok, false)
  assert.ok(missingBar.failures.some(f => f.code === 'legacy_chrome_bar_hidden'))

  const badCount = evaluateLegacyChromeSweepStep({
    targetZoom: 1,
    actualZoom: 1,
    chromeItems: 2,
    barDisplay: 'flex',
    barRect: { top: 324, bottom: 356, width: 470, height: 32 },
    cardRect: { top: 356, left: 495, width: 470, height: 214 },
    gapY: 0,
  })
  assert.equal(badCount.ok, false)
  assert.ok(badCount.failures.some(f => f.code === 'legacy_chrome_item_count'))
})

test('wave41 support: Option 1 check passes healthy target bar and rejects product defects', () => {
  const healthy = makeHealthyOption1Snap()
  const pass = evaluateOption1TargetBarSnapshot(healthy, {
    expectedCardId: 'egd-widget-card-2',
    expectedTitle: 'R3 카오스 흐름도 · 초기본',
    expectedZoom: 1,
    requireSelected: true,
    requireFocusButtonText: '최대화',
  })
  assert.equal(pass.ok, true)
  assert.deepEqual(pass.failures, [])

  // Zoom proportionality check (0.55x)
  const scaled = makeHealthyOption1Snap({
    zoom: 0.55,
    card: { ...healthy.card, rect: { top: 196, left: 272, width: 259, height: 118 } },
    cardTitle: { ...healthy.cardTitle, rect: { top: 202.6, left: 334, width: 73, height: 8.8 } },
  })
  const passScaled = evaluateOption1TargetBarSnapshot(scaled, {
    expectedCardId: 'egd-widget-card-2',
    expectedTitle: 'R3 카오스 흐름도 · 초기본',
    expectedZoom: 0.55,
    baselineTitleRelTop: 12,
    baselineZoom: 1,
    requireSelected: true,
  })
  assert.equal(passScaled.ok, true)

  // Sabotage 1: hidden card title
  const hiddenTitle = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ cardTitle: { ...healthy.cardTitle, display: 'none', rect: { top: 0, left: 0, width: 0, height: 0 }, hitMatch: false } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(hiddenTitle.ok, false)
  assert.ok(hiddenTitle.failures.some(f => f.code === 'card_title_not_visible'))

  // Sabotage 2: bar occluded by another layer (real 12/20 Gecko finding)
  const occluded = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ ecb: { ...healthy.ecb, focusHitMatch: false, focusHitChain: ['span.egd-first-entry-text', 'div#egd-first-entry-notice'] } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(occluded.ok, false)
  assert.ok(occluded.failures.some(f => f.code === 'edge_bar_focus_occluded'))

  // Sabotage 3: raw cardId shown instead of real widget title (real 12/20 Gecko finding)
  const rawIdTitle = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ ecb: { ...healthy.ecb, titleText: 'egd-widget-card-2' } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(rawIdTitle.ok, false)
  assert.ok(rawIdTitle.failures.some(f => f.code === 'edge_bar_title_raw_id_fallback'))

  // Sabotage 4: wrong cardId target
  const wrongTarget = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ ecb: { ...healthy.ecb, cardIdAttr: 'egd-widget-card-999' } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(wrongTarget.ok, false)
  assert.ok(wrongTarget.failures.some(f => f.code === 'edge_bar_wrong_target'))

  // Sabotage 5: missing selection ring
  const noSelection = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ card: { ...healthy.card, selected: false, active: false, outlineStyle: 'none', outlineWidthPx: 0 } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', requireSelected: true },
  )
  assert.equal(noSelection.ok, false)
  assert.ok(noSelection.failures.some(f => f.code === 'card_not_selected'))
  assert.ok(noSelection.failures.some(f => f.code === 'card_selection_outline_missing'))

  // Sabotage 6: focus button stale label inside focus view
  const staleLabel = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ ecb: { ...healthy.ecb, focusBtnText: '최대화' } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', requireFocusButtonText: '복원' },
  )
  assert.equal(staleLabel.ok, false)
  assert.ok(staleLabel.failures.some(f => f.code === 'edge_bar_focus_label_mismatch'))

  // Sabotage 7: title vertical offset drifted out of proportion with zoom
  const badRatio = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({
      zoom: 0.55,
      card: { ...healthy.card, rect: { top: 196, left: 272, width: 259, height: 118 } },
      cardTitle: { ...healthy.cardTitle, rect: { top: 240, left: 334, width: 73, height: 9 } },
    }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', expectedZoom: 0.55, baselineTitleRelTop: 12, baselineZoom: 1 },
  )
  assert.equal(badRatio.ok, false)
  assert.ok(badRatio.failures.some(f => f.code === 'card_title_zoom_ratio_drift'))

  // Sabotage 8: bar not mounted / hidden
  const missingEcb = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ ecb: { exists: false } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(missingEcb.ok, false)
  assert.ok(missingEcb.failures.some(f => f.code === 'edge_bar_missing'))
})

test('wave41 support: Pattern 1 frame visibility distinguishes legacy chrome items and Option 1 cards', () => {
  const legacyCollapseOk = evaluatePattern1FrameVisibility({
    mode: 'legacy',
    phase: 'collapse',
    visibleChromeItems: 0,
    cards: [{ id: 'a', hidden: true }, { id: 'b', hidden: true }],
  })
  assert.equal(legacyCollapseOk.ok, true)

  const legacyExpandFail = evaluatePattern1FrameVisibility({
    mode: 'legacy',
    phase: 'expand',
    visibleChromeItems: 1,
    cards: [{ id: 'a', hidden: false, titleVisible: true }, { id: 'b', hidden: false, titleVisible: true }],
  })
  assert.equal(legacyExpandFail.ok, false)

  const opt1ExpandOk = evaluatePattern1FrameVisibility({
    mode: 'option1',
    phase: 'expand',
    visibleChromeItems: 2,
    cards: [
      { id: 'a', connected: true, hidden: false, titleVisible: true, rectOk: true },
      { id: 'b', connected: true, hidden: false, titleVisible: true, rectOk: true },
    ],
  })
  assert.equal(opt1ExpandOk.ok, true)

  const opt1ExpandHiddenTitle = evaluatePattern1FrameVisibility({
    mode: 'option1',
    phase: 'expand',
    visibleChromeItems: 2,
    cards: [
      { id: 'a', connected: true, hidden: false, titleVisible: false, rectOk: true },
      { id: 'b', connected: true, hidden: false, titleVisible: true, rectOk: true },
    ],
  })
  assert.equal(opt1ExpandHiddenTitle.ok, false)
  assert.ok(opt1ExpandHiddenTitle.failures.some(f => f.code === 'option1_card_title_not_visible'))
})

test('wave41 E2E test wires mode-separated verification and preserves legacy 4px assertion', () => {
  const src = fs.readFileSync(WAVE41_TEST_PATH, 'utf8')
  assert.match(src, /egdesk-wave41-bar-check\.support\.mjs/)
  assert.match(src, /evaluateLegacyChromeSweepStep/)
  assert.match(src, /evaluateOption1TargetBarSnapshot/)
  assert.match(src, /evaluatePattern1FrameVisibility/)
  assert.match(src, /selectFinalCheckpointKey/)
  assert.match(src, /gapY <= 4/)
  assert.match(src, /egd-edge-context-bar/)
  assert.match(src, /egd-ecb-focus/)
  assert.match(src, /edgeBarOpen/)
  assert.match(src, /initialSnap\.card\.active/)
  assert.match(src, /cleanState\.ecbHidden/)
})

test('wave41 review regression: fail-closed on omitted fields, opacity:0, stale active, unscaled zoom, escaped title, negative gapY', () => {
  const healthy = makeHealthyOption1Snap()

  // 1) Omitted hitMatch / focusBtnExists / focusBtnRect / focusHitMatch must fail closed
  const omitted = makeHealthyOption1Snap({
    cardTitle: { exists: true, text: 'R3 카오스 흐름도 · 초기본', display: 'block', visibility: 'visible', rect: { top: 368, left: 608, width: 132, height: 16 } },
    ecb: {
      exists: true,
      hidden: false,
      openAttr: '1',
      mode: 'single',
      cardIdAttr: 'egd-widget-card-2',
      display: 'flex',
      visibility: 'visible',
      opacity: 1,
      rect: { top: 60, left: 532, width: 376, height: 36 },
      titleText: 'R3 카오스 흐름도 · 초기본',
    },
  })
  const omittedRes = evaluateOption1TargetBarSnapshot(omitted, {
    expectedCardId: 'egd-widget-card-2',
    expectedTitle: 'R3 카오스 흐름도 · 초기본',
  })
  assert.equal(omittedRes.ok, false)
  assert.ok(omittedRes.failures.some(f => f.code === 'card_title_occluded'))
  assert.ok(omittedRes.failures.some(f => f.code === 'edge_bar_focus_button_missing'))

  const omittedFocusFields = makeHealthyOption1Snap({
    ecb: { ...healthy.ecb, focusBtnRect: undefined, focusHitMatch: undefined },
  })
  const omittedFocusRes = evaluateOption1TargetBarSnapshot(omittedFocusFields, {
    expectedCardId: 'egd-widget-card-2',
    expectedTitle: 'R3 카오스 흐름도 · 초기본',
  })
  assert.equal(omittedFocusRes.ok, false)
  assert.ok(omittedFocusRes.failures.some(f => f.code === 'edge_bar_focus_button_zero_rect'))
  assert.ok(omittedFocusRes.failures.some(f => f.code === 'edge_bar_focus_occluded'))

  // 2) opacity: 0 on card or title must fail (even when hitMatch is true in Gecko)
  const op0Card = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ card: { ...healthy.card, opacity: 0 } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(op0Card.ok, false)
  assert.ok(op0Card.failures.some(f => f.code === 'card_not_visible'))

  const op0Title = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ cardTitle: { ...healthy.cardTitle, opacity: 0, hitMatch: true } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(op0Title.ok, false)
  assert.ok(op0Title.failures.some(f => f.code === 'card_title_not_visible'))

  // 3) Unscaled title at 0.55x (12px fixed instead of 6.6px) AND 1.25x (12px fixed instead of 15px) must fail
  const unscaled055 = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({
      zoom: 0.55,
      card: { ...healthy.card, rect: { top: 196, left: 272, width: 259, height: 118 } },
      cardTitle: { ...healthy.cardTitle, rect: { top: 208, left: 334, width: 73, height: 9 } },
    }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', expectedZoom: 0.55, baselineTitleRelTop: 12, baselineZoom: 1 },
  )
  assert.equal(unscaled055.ok, false)
  assert.ok(unscaled055.failures.some(f => f.code === 'card_title_zoom_ratio_drift'))

  const unscaled125 = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({
      zoom: 1.25,
      card: { ...healthy.card, rect: { top: 445, left: 619, width: 588, height: 268 } },
      cardTitle: { ...healthy.cardTitle, rect: { top: 457, left: 759, width: 165, height: 20 } },
    }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', expectedZoom: 1.25, baselineTitleRelTop: 12, baselineZoom: 1 },
  )
  assert.equal(unscaled125.ok, false)
  assert.ok(unscaled125.failures.some(f => f.code === 'card_title_zoom_ratio_drift'))

  // Real Gecko rounded offsets at 0.55x (relTop=6), 1.0x (relTop=11), 1.25x (relTop=14) must pass
  for (const [z, top, tTop, w, h, tw, th] of [
    [1, 356, 367, 470, 214, 132, 16],
    [0.55, 196, 202, 259, 118, 73, 9],
    [1.25, 445, 459, 588, 268, 165, 20],
  ]) {
    const okReal = evaluateOption1TargetBarSnapshot(
      makeHealthyOption1Snap({
        zoom: z,
        card: { ...healthy.card, rect: { top, left: 200, width: w, height: h } },
        cardTitle: { ...healthy.cardTitle, rect: { top: tTop, left: 260, width: tw, height: th } },
      }),
      { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', expectedZoom: z, baselineTitleRelTop: 12, baselineZoom: 1 },
    )
    assert.equal(okReal.ok, true, `real Gecko geometry at zoom=${z} must pass: ${JSON.stringify(okReal.failures)}`)
  }

  // 4) Title escaped outside card rect horizontally must fail
  const escapedX = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({
      cardTitle: { ...healthy.cardTitle, rect: { top: 368, left: 980, width: 132, height: 16 } },
    }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본' },
  )
  assert.equal(escapedX.ok, false)
  assert.ok(escapedX.failures.some(f => f.code === 'card_title_outside_card'))

  // 5) Stale active=true with selected=false must fail requireSelected
  const staleActive = evaluateOption1TargetBarSnapshot(
    makeHealthyOption1Snap({ card: { ...healthy.card, selected: false, active: true } }),
    { expectedCardId: 'egd-widget-card-2', expectedTitle: 'R3 카오스 흐름도 · 초기본', requireSelected: true },
  )
  assert.equal(staleActive.ok, false)
  assert.ok(staleActive.failures.some(f => f.code === 'card_not_selected'))

  // 6) Legacy negative gapY must fail
  const negGap = evaluateLegacyChromeSweepStep({
    targetZoom: 1,
    actualZoom: 1,
    chromeItems: 1,
    barDisplay: 'flex',
    barRect: { top: 324, bottom: 356, width: 470, height: 32 },
    cardRect: { top: 356, left: 495, width: 470, height: 214 },
    gapY: -50,
  })
  assert.equal(negGap.ok, false)
  assert.ok(negGap.failures.some(f => f.code === 'legacy_chrome_bar_drift'))

  // 7) Pattern 1 Option 1: empty cards, omitted fields, collapse still rendered / chrome nonzero / edgeBarOpen must fail
  assert.equal(evaluatePattern1FrameVisibility({ mode: 'option1', phase: 'expand', cards: [] }).ok, false)
  assert.equal(evaluatePattern1FrameVisibility({ mode: 'option1', phase: 'expand', cards: [{ id: 'a', hidden: false }] }).ok, false)
  const badCollapse = evaluatePattern1FrameVisibility({
    mode: 'option1',
    phase: 'collapse',
    visibleChromeItems: 1,
    edgeBarOpen: true,
    cards: [{ id: 'a', hidden: true, rectOk: true, titleVisible: true }],
  })
  assert.equal(badCollapse.ok, false)
  assert.ok(badCollapse.failures.some(f => f.code === 'option1_collapse_card_still_rendered'))
  assert.ok(badCollapse.failures.some(f => f.code === 'option1_collapse_title_still_visible'))
  assert.ok(badCollapse.failures.some(f => f.code === 'legacy_collapse_chrome_items_nonzero'))
  assert.ok(badCollapse.failures.some(f => f.code === 'option1_collapse_edge_bar_still_open'))

  // Clean Option 1 collapse passes
  const goodCollapse = evaluatePattern1FrameVisibility({
    mode: 'option1',
    phase: 'collapse',
    visibleChromeItems: 0,
    edgeBarOpen: false,
    cards: [
      { id: 'a', hidden: true, rectOk: false, titleVisible: false },
      { id: 'b', hidden: true, rectOk: false, titleVisible: false },
    ],
  })
  assert.equal(goodCollapse.ok, true)

  // Omitted edgeBarOpen on Option 1 collapse must fail closed
  const omittedEdgeBarCollapse = evaluatePattern1FrameVisibility({
    mode: 'option1',
    phase: 'collapse',
    visibleChromeItems: 0,
    cards: [{ id: 'a', hidden: true, rectOk: false, titleVisible: false }],
  })
  assert.equal(omittedEdgeBarCollapse.ok, false)
  assert.ok(omittedEdgeBarCollapse.failures.some(f => f.code === 'option1_collapse_edge_bar_state_missing'))

  // 8) Partial-run final checkpoint selection picks highest present checkpoint (R50..R1)
  assert.equal(selectFinalCheckpointKey({ R1: {}, R5: {} }), 'R5')
  assert.equal(selectFinalCheckpointKey({ R1: {}, R5: {}, R10: {}, R20: {} }), 'R20')
  assert.equal(selectFinalCheckpointKey({ R1: {}, R5: {}, R10: {}, R20: {}, R30: {}, R40: {} }), 'R40')
  assert.equal(selectFinalCheckpointKey({ R1: {}, R10: {}, R50: {} }), 'R50')
  assert.equal(selectFinalCheckpointKey({}), 'R1')
})
