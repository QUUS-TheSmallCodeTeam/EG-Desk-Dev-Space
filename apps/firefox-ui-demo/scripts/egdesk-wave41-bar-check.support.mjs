// egdesk-wave41-bar-check.support.mjs
// Pure mode-separated verification helpers for Wave 41 (legacy Layer-2 chrome bar vs Option 1 edge context bar).
// Preserves the legacy <= 4px chrome bar drift assertion verbatim and adds independent Option 1 checks:
// visible card title, selection ring, edge bar target match, real title display, and hit-testable action control.

export const DEFAULT_TOTAL_ROUNDS = 50
export const DEFAULT_REPORT_JSON_PATH = 'wave41-50round-endurance.json'
export const DEFAULT_REQUIRED_CHECKPOINTS = Object.freeze(['baseline', 'R1', 'R10', 'R20', 'R30', 'R40', 'R50'])
export const LEGACY_CHROME_GAP_LIMIT_PX = 4

function hasPositiveRect(r) {
  return Boolean(
    r
    && Number.isFinite(r.width) && r.width > 0
    && Number.isFinite(r.height) && r.height > 0,
  )
}

function isRectInsideViewport(r, vp, tolerancePx = 2) {
  if (!hasPositiveRect(r) || !vp || !Number.isFinite(vp.width) || !Number.isFinite(vp.height)) return false
  const left = Number.isFinite(r.left) ? r.left : r.x
  const top = Number.isFinite(r.top) ? r.top : r.y
  const right = Number.isFinite(r.right) ? r.right : left + r.width
  const bottom = Number.isFinite(r.bottom) ? r.bottom : top + r.height
  return left >= -tolerancePx && top >= -tolerancePx && right <= vp.width + tolerancePx && bottom <= vp.height + tolerancePx
}

export function isOption1EdgeBarMode(rootAttrs) {
  const attr = rootAttrs?.edgeBar
  return attr === '1' || attr === 'true'
}

// 임시 이름: EGDESK_WAVE41_ROUNDS, EGDESK_WAVE41_REPORT_PATH
export function resolveWave41Config(env = process.env) {
  const rawRounds = env?.EGDESK_WAVE41_ROUNDS
  let totalRounds = DEFAULT_TOTAL_ROUNDS
  if (rawRounds !== undefined && String(rawRounds).trim() !== '') {
    const trimmed = String(rawRounds).trim()
    if (!/^\d+$/.test(trimmed)) {
      throw new Error(`Invalid EGDESK_WAVE41_ROUNDS value: ${trimmed} (expected integer 1..50)`)
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > DEFAULT_TOTAL_ROUNDS) {
      throw new Error(`Invalid EGDESK_WAVE41_ROUNDS value: ${trimmed} (expected integer 1..50)`)
    }
    totalRounds = parsed
  }

  const rawReportPath = env?.EGDESK_WAVE41_REPORT_PATH
  const reportJsonPath = (typeof rawReportPath === 'string' && rawReportPath.trim())
    ? rawReportPath.trim()
    : DEFAULT_REPORT_JSON_PATH

  const requiredCheckpoints = DEFAULT_REQUIRED_CHECKPOINTS.filter((cp) => {
    if (cp === 'baseline') return true
    const num = Number.parseInt(cp.slice(1), 10)
    return Number.isInteger(num) && num <= totalRounds
  })

  return {
    totalRounds,
    partialRun: totalRounds !== DEFAULT_TOTAL_ROUNDS,
    reportJsonPath,
    requiredCheckpoints,
  }
}

export function selectFinalCheckpointKey(checkpoints = {}) {
  const ordered = ['R50', 'R40', 'R30', 'R20', 'R10', 'R5', 'R1']
  for (const key of ordered) {
    if (checkpoints && checkpoints[key]) return key
  }
  return 'R1'
}

export function evaluateLegacyChromeSweepStep(step) {
  const failures = []
  if (!step || typeof step !== 'object') {
    return { ok: false, mode: 'legacy', failures: [{ code: 'legacy_step_missing', message: 'Legacy zoom step snapshot is missing' }] }
  }

  if (!Number.isFinite(step.actualZoom) || !Number.isFinite(step.targetZoom) || Math.abs(step.actualZoom - step.targetZoom) > 0.02 + 1e-6) {
    failures.push({
      code: 'legacy_zoom_mismatch',
      message: `zoom mismatch target=${step.targetZoom} actual=${step.actualZoom}`,
    })
  }
  if (step.chromeItems !== 1) {
    failures.push({
      code: 'legacy_chrome_item_count',
      message: `expected exact 1 chrome item, got ${step.chromeItems}`,
    })
  }

  const hasCardRect = hasPositiveRect(step.cardRect)
  const hasBarRect = hasPositiveRect(step.barRect)
  const barHidden = step.barDisplay === 'none' || step.barVisibility === 'hidden'
  if (!hasCardRect) {
    failures.push({
      code: 'legacy_card_rect_missing',
      message: `card rect missing or zero at zoom ${step.targetZoom}`,
    })
  }
  if (barHidden || !hasBarRect) {
    failures.push({
      code: 'legacy_chrome_bar_hidden',
      message: `legacy .egd-card-chrome-bar is hidden or zero-sized (display=${step.barDisplay}, rect=${JSON.stringify(step.barRect)})`,
    })
  }

  const gapY = Number.isFinite(step.gapY)
    ? step.gapY
    : (hasCardRect && hasBarRect ? Math.abs(step.cardRect.top - step.barRect.bottom) : 999)
  if (!(gapY >= 0 && gapY <= LEGACY_CHROME_GAP_LIMIT_PX)) {
    failures.push({
      code: 'legacy_chrome_bar_drift',
      message: `chrome bar drifted at zoom ${step.targetZoom}: gapY=${gapY}px (limit=${LEGACY_CHROME_GAP_LIMIT_PX}px)`,
    })
  }

  return { ok: failures.length === 0, mode: 'legacy', gapY, failures }
}

export function evaluateOption1TargetBarSnapshot(snap, options = {}) {
  const {
    expectedCardId = null,
    expectedTitle = null,
    expectedZoom = null,
    baselineTitleRelTop = null,
    baselineZoom = 1,
    requireSelected = true,
    requireFocusButtonText = null,
  } = options

  const failures = []
  const add = (code, message) => failures.push({ code, message })

  if (!snap || typeof snap !== 'object') {
    add('snapshot_missing', 'Option 1 snapshot is missing')
    return { ok: false, mode: 'option1', failures }
  }

  const root = snap.rootAttrs || {}
  if (root.worldFixed !== '1' && root.worldFixed !== 'true') {
    add('root_world_fixed_missing', `data-egd-world-fixed-canvas expected "1", got ${JSON.stringify(root.worldFixed)}`)
  }
  if (!isOption1EdgeBarMode(root)) {
    add('root_edge_bar_missing', `data-egd-edge-context-bar expected "1", got ${JSON.stringify(root.edgeBar)}`)
  }

  if (expectedZoom !== null && Number.isFinite(expectedZoom)) {
    if (!Number.isFinite(snap.zoom) || Math.abs(snap.zoom - expectedZoom) > 0.02 + 1e-6) {
      add('option1_zoom_mismatch', `zoom mismatch expected=${expectedZoom} actual=${snap.zoom}`)
    }
  }

  const card = snap.card || {}
  if (!card.connected || card.hidden || !hasPositiveRect(card.rect) || (card.opacity !== undefined && !(Number(card.opacity) > 0))) {
    add('card_not_visible', `target card ${expectedCardId || card.id || ''} is missing, hidden, transparent, or zero-sized`)
  }

  if (requireSelected) {
    if (card.selected !== true) {
      add('card_not_selected', `target card ${expectedCardId || card.id || ''} is not selected (selected=${card.selected}, active=${card.active})`)
    }
    if (!card.outlineStyle || card.outlineStyle === 'none' || !(Number(card.outlineWidthPx) > 0)) {
      add('card_selection_outline_missing', `target card ${expectedCardId || card.id || ''} selection outline missing (${card.outlineStyle} ${card.outlineWidthPx}px)`)
    }
  }

  const ct = snap.cardTitle || {}
  const titleVisible = Boolean(
    ct.exists
    && ct.display !== 'none'
    && ct.visibility !== 'hidden'
    && (ct.opacity === undefined || Number(ct.opacity) > 0)
    && hasPositiveRect(ct.rect)
    && typeof ct.text === 'string'
    && ct.text.trim().length > 0,
  )
  if (!titleVisible) {
    add('card_title_not_visible', `card title .egd-widget-card-title not visible (exists=${ct.exists}, display=${ct.display}, visibility=${ct.visibility}, opacity=${ct.opacity}, text=${JSON.stringify(ct.text)})`)
  } else {
    if (expectedTitle && ct.text.trim() !== expectedTitle.trim()) {
      add('card_title_text_mismatch', `card title mismatch expected=${JSON.stringify(expectedTitle)} actual=${JSON.stringify(ct.text)}`)
    }
    if (ct.hitMatch !== true) {
      add('card_title_occluded', `card title hit-test occluded by ${JSON.stringify(ct.hitChain || ct.hitTag || null)}`)
    }
    if (hasPositiveRect(card.rect)) {
      const cRight = Number.isFinite(card.rect.right) ? card.rect.right : card.rect.left + card.rect.width
      const cBottom = Number.isFinite(card.rect.bottom) ? card.rect.bottom : card.rect.top + card.rect.height
      const tRight = Number.isFinite(ct.rect.right) ? ct.rect.right : ct.rect.left + ct.rect.width
      const tBottom = Number.isFinite(ct.rect.bottom) ? ct.rect.bottom : ct.rect.top + ct.rect.height
      if (ct.rect.left < card.rect.left - 2 || tRight > cRight + 2 || ct.rect.top < card.rect.top - 2 || tBottom > cBottom + 2) {
        add('card_title_outside_card', `card title rect ${JSON.stringify(ct.rect)} escaped card rect ${JSON.stringify(card.rect)}`)
      }
    }
    if (
      baselineTitleRelTop !== null
      && Number.isFinite(baselineTitleRelTop)
      && Number.isFinite(baselineZoom) && baselineZoom > 0
      && Number.isFinite(snap.zoom) && snap.zoom > 0
      && hasPositiveRect(card.rect)
    ) {
      const actualRelTop = ct.rect.top - card.rect.top
      const expectedRelTop = baselineTitleRelTop * (snap.zoom / baselineZoom)
      const tolPx = Math.max(2, Math.abs(expectedRelTop) * 0.15)
      if (Math.abs(actualRelTop - expectedRelTop) > tolPx) {
        add('card_title_zoom_ratio_drift', `card title relative offset drifted at zoom=${snap.zoom}: actualRelTop=${Math.round(actualRelTop * 10) / 10}px expected=${Math.round(expectedRelTop * 10) / 10}px (tol=${Math.round(tolPx * 10) / 10}px)`)
      }
    }
  }

  const ecb = snap.ecb || {}
  if (!ecb.exists) {
    add('edge_bar_missing', '#egd-edge-context-bar does not exist')
    return { ok: false, mode: 'option1', failures }
  }

  const ecbVisible = Boolean(
    !ecb.hidden
    && ecb.openAttr === '1'
    && ecb.display !== 'none'
    && ecb.visibility !== 'hidden'
    && (ecb.opacity === undefined || Number(ecb.opacity) > 0)
    && hasPositiveRect(ecb.rect),
  )
  if (!ecbVisible) {
    add('edge_bar_not_visible', `#egd-edge-context-bar is not visible (hidden=${ecb.hidden}, data-open=${ecb.openAttr}, display=${ecb.display}, visibility=${ecb.visibility}, opacity=${ecb.opacity}, rect=${JSON.stringify(ecb.rect)})`)
  } else if (snap.viewport && !isRectInsideViewport(ecb.rect, snap.viewport, 2)) {
    add('edge_bar_out_of_viewport', `#egd-edge-context-bar rect ${JSON.stringify(ecb.rect)} outside viewport ${JSON.stringify(snap.viewport)}`)
  }

  if (requireSelected) {
    if (ecb.mode !== 'single') {
      add('edge_bar_wrong_mode', `#egd-edge-context-bar expected mode="single", got ${JSON.stringify(ecb.mode)}`)
    }
    if (expectedCardId && ecb.cardIdAttr !== expectedCardId) {
      add('edge_bar_wrong_target', `#egd-edge-context-bar targets ${JSON.stringify(ecb.cardIdAttr)}, expected ${JSON.stringify(expectedCardId)}`)
    }
    if (expectedTitle && expectedTitle !== expectedCardId) {
      const barTitle = String(ecb.titleText || '').trim()
      if (!barTitle) {
        add('edge_bar_title_missing', '#egd-edge-context-bar title element text is empty')
      } else if (barTitle === expectedCardId) {
        add('edge_bar_title_raw_id_fallback', `#egd-edge-context-bar displays raw cardId "${barTitle}" instead of card title "${expectedTitle}"`)
      } else if (barTitle !== expectedTitle.trim()) {
        add('edge_bar_title_mismatch', `#egd-edge-context-bar title mismatch expected=${JSON.stringify(expectedTitle)} actual=${JSON.stringify(barTitle)}`)
      }
    }
  }

  if (ecb.focusBtnExists !== true) {
    add('edge_bar_focus_button_missing', '#egd-edge-context-bar [data-testid="egd-ecb-focus"] is missing')
  } else {
    if (ecb.focusBtnDisabled) {
      add('edge_bar_focus_button_disabled', '#egd-edge-context-bar focus button is disabled')
    }
    if (!hasPositiveRect(ecb.focusBtnRect)) {
      add('edge_bar_focus_button_zero_rect', '#egd-edge-context-bar focus button has zero bounding rect')
    }
    if (ecb.focusHitMatch !== true) {
      add('edge_bar_focus_occluded', `#egd-edge-context-bar focus button occluded at center by ${JSON.stringify(ecb.focusHitChain || ecb.focusHitTag || null)} (parent=${ecb.parentTag || ''}${ecb.parentId ? '#' + ecb.parentId : ''})`)
    }
    if (requireFocusButtonText !== null && String(ecb.focusBtnText || '').trim() !== requireFocusButtonText) {
      add('edge_bar_focus_label_mismatch', `#egd-edge-context-bar focus button text mismatch expected=${JSON.stringify(requireFocusButtonText)} actual=${JSON.stringify(ecb.focusBtnText)}`)
    }
  }

  return { ok: failures.length === 0, mode: 'option1', failures }
}

export function evaluatePattern1FrameVisibility({ mode = 'legacy', phase = 'collapse', visibleChromeItems = 0, cards = [], edgeBarOpen } = {}) {
  const failures = []
  const add = (code, message) => failures.push({ code, message })

  if (!Array.isArray(cards) || cards.length === 0) {
    add('frame_cards_empty', `Pattern 1 ${phase} requires non-empty member cards list`)
    return { ok: false, mode, phase, failures }
  }

  if (phase === 'collapse') {
    for (const c of cards) {
      if (c.hidden !== true) {
        add('frame_collapse_card_not_hidden', `card ${c.id} remained visible after frame collapse`)
      }
      if (mode === 'option1') {
        if (c.rectOk !== false) {
          add('option1_collapse_card_still_rendered', `card ${c.id} still has non-zero rect after frame collapse`)
        }
        if (c.titleVisible !== false) {
          add('option1_collapse_title_still_visible', `card ${c.id} title remained visible after frame collapse`)
        }
      }
    }
    if (visibleChromeItems !== 0) {
      add('legacy_collapse_chrome_items_nonzero', `collapsed frame expected 0 visible Layer-2 chrome items, got ${visibleChromeItems}`)
    }
    if (mode === 'option1') {
      if (typeof edgeBarOpen !== 'boolean') {
        add('option1_collapse_edge_bar_state_missing', 'collapsed frame requires explicit boolean edgeBarOpen state in Option 1')
      } else if (edgeBarOpen === true) {
        add('option1_collapse_edge_bar_still_open', 'collapsed frame left #egd-edge-context-bar open')
      }
    }
    return { ok: failures.length === 0, mode, phase, failures }
  }

  if (phase === 'expand') {
    for (const c of cards) {
      if (c.hidden === true) {
        add('frame_expand_card_hidden', `card ${c.id} remained hidden after frame expand`)
      }
      if (mode === 'option1') {
        if (c.connected !== true) {
          add('option1_card_disconnected', `card ${c.id} is disconnected after frame expand`)
        }
        if (c.rectOk !== true) {
          add('option1_card_zero_rect', `card ${c.id} has zero rect after frame expand`)
        }
        if (c.titleVisible !== true) {
          add('option1_card_title_not_visible', `card ${c.id} visible title is missing after frame expand`)
        }
      }
    }
    if (mode !== 'option1' && visibleChromeItems !== cards.length) {
      add('legacy_expand_chrome_items_mismatch', `expanded frame expected ${cards.length} visible Layer-2 chrome items, got ${visibleChromeItems}`)
    }
    return { ok: failures.length === 0, mode, phase, failures }
  }

  add('unknown_phase', `unknown Pattern 1 phase: ${phase}`)
  return { ok: false, mode, phase, failures }
}
