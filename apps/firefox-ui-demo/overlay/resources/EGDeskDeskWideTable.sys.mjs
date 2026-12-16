// 임시 이름 (Lane D5C, 2026-12-15): flag EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP (default off), bridge capability designDeskWideTableClip,
// root class egd-desk-wide-table-clip, overflow marker attribute data-egd-desk-h-overflow.
// 이 이름들은 대표님 결정(결정 14번 넓은 표 C안) 전의 자리 표시이며 새 기능 이름이 아닙니다.
// What it does: when the flag is on, wide tables (and unwrapped wide blocks) inside Desk cards keep intact readable columns and
// clip horizontally instead of breaking character-by-character, mark overflowing wrappers and their owning Desk card / existing chrome
// focus button with data-egd-desk-h-overflow="1" (no new button, no new UI text), and let Focus view / Side-Dock scroll them horizontally.
// Off: the root class and overflow attributes are never written and no rule matches.
// Pure: takes DOM nodes as arguments; no window/document/timer/fetch globals.

export const DESK_WIDE_TABLE_CLIP_FLAG = 'EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP'; // 임시 이름 (Lane D5C)
export const DESK_WIDE_TABLE_CLIP_CAPABILITY = 'designDeskWideTableClip'; // 임시 이름 (Lane D5C)
export const DESK_WIDE_TABLE_CLIP_CLASS = 'egd-desk-wide-table-clip'; // 임시 이름 (Lane D5C)
export const DESK_WIDE_TABLE_FULLSCREEN_CLASS = 'egd-card-fullscreen-active';
export const DESK_WIDE_TABLE_OVERFLOW_ATTR = 'data-egd-desk-h-overflow'; // 임시 이름 (Lane D5C)
export const DESK_WIDE_TABLE_OVERFLOW_TOLERANCE_PX = 4;
export const DESK_WIDE_TABLE_BLOCK_SELECTOR = '.egd-codex-table-wrap, .egd-widget-matrix-wrap, .egd-vbrief-matrix-wrap, .egdesk-run-result-tail, .egdesk-diff-raw, .egdesk-file-viewer';

/** Only an explicit true turns it on (an older bridge, an unset flag, or any other value is off). */
export function deskWideTableClipOn(capability) {
  return capability === true;
}

/**
 * Puts or removes the one root class. Returns true when the class changed.
 * Off on a root that never had the class touches nothing.
 */
export function applyDeskWideTableClip(rootEl, capability) {
  const next = deskWideTableClipOn(capability);
  try {
    const has = rootEl?.classList?.contains(DESK_WIDE_TABLE_CLIP_CLASS) === true;
    if (next === has) return false;
    if (next) rootEl.classList.add(DESK_WIDE_TABLE_CLIP_CLASS);
    else rootEl.classList.remove(DESK_WIDE_TABLE_CLIP_CLASS);
    return true;
  } catch {
    return false;
  }
}

/** Signature of the two root states that decide whether Desk overflow indicators apply. */
export function deskWideTableSignature(rootEl) {
  try {
    const list = rootEl?.classList;
    return `${list?.contains(DESK_WIDE_TABLE_CLIP_CLASS) === true}|${list?.contains(DESK_WIDE_TABLE_FULLSCREEN_CLASS) === true}`;
  } catch {
    return 'false|false';
  }
}

/**
 * Normalized inline style declarations on #egd-canvas-layer excluding pure camera properties
 * (`transform` and `--egd-board-label-scale`), which never alter descendant card layout widths.
 */
export function canvasLayerNonCameraStyleSignature(canvasLayer) {
  try {
    const raw = typeof canvasLayer?.getAttribute === 'function'
      ? canvasLayer.getAttribute('style')
      : canvasLayer?.style?.cssText;
    if (typeof raw !== 'string' || !raw.trim()) return '';
    const kept = [];
    for (const part of raw.split(';')) {
      const idx = part.indexOf(':');
      if (idx < 0) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      if (!prop || prop === 'transform' || prop === '--egd-board-label-scale') continue;
      const val = part.slice(idx + 1).trim();
      if (val) kept.push(`${prop}:${val}`);
    }
    kept.sort();
    return kept.join(';');
  } catch {
    return '';
  }
}

function isSemanticOverlayNode(node) {
  try {
    if (!node) return false;
    if (node.classList?.contains?.('egd-semantic-proxy') || node.classList?.contains?.('egd-semantic-cluster')) {
      return true;
    }
    if (typeof node.closest === 'function') {
      return Boolean(node.closest('.egd-semantic-proxy, .egd-semantic-cluster'));
    }
    return false;
  } catch {
    return false;
  }
}

function isOnlySemanticClusterNodes(addedNodes, removedNodes) {
  try {
    const added = addedNodes ? Array.from(addedNodes) : [];
    const removed = removedNodes ? Array.from(removedNodes) : [];
    if (added.length + removed.length === 0) return false;
    for (const node of added) {
      if (node?.classList?.contains?.('egd-semantic-cluster') !== true) return false;
    }
    for (const node of removed) {
      if (node?.classList?.contains?.('egd-semantic-cluster') !== true) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Decides whether a batch of #egd-canvas-layer MutationRecords requires resyncing wide-table overflow.
 * Skips pure camera style mutations on #egd-canvas-layer (`transform` / `--egd-board-label-scale`)
 * and semantic-zoom proxy/cluster overlay updates; fails open (returns shouldSync: true) for any
 * card resize, content/DOM insertion, class/visibility toggle, non-camera canvas style change, or empty call.
 */
export function evaluateDeskWideTableCanvasMutations(records, canvasLayer, prevCanvasStyleSig = '') {
  let prevSig = '';
  try { prevSig = typeof prevCanvasStyleSig === 'string' ? prevCanvasStyleSig : (prevCanvasStyleSig && typeof prevCanvasStyleSig !== 'symbol' ? String(prevCanvasStyleSig) : ''); } catch { prevSig = ''; }
  try {
    const nextSig = canvasLayer ? canvasLayerNonCameraStyleSignature(canvasLayer) : prevSig;
    if (!Array.isArray(records) || records.length === 0) {
      return { shouldSync: true, canvasStyleSig: nextSig };
    }
    if (nextSig !== prevSig) {
      return { shouldSync: true, canvasStyleSig: nextSig };
    }
    for (const record of records) {
      if (!record) return { shouldSync: true, canvasStyleSig: nextSig };
      const target = record.target;
      if (record.type === 'attributes') {
        if (canvasLayer && target === canvasLayer && record.attributeName === 'style') {
          continue;
        }
        if (isSemanticOverlayNode(target)) {
          continue;
        }
        return { shouldSync: true, canvasStyleSig: nextSig };
      }
      if (record.type === 'childList') {
        if (isSemanticOverlayNode(target)) {
          continue;
        }
        if (canvasLayer && target === canvasLayer && isOnlySemanticClusterNodes(record.addedNodes, record.removedNodes)) {
          continue;
        }
        return { shouldSync: true, canvasStyleSig: nextSig };
      }
      return { shouldSync: true, canvasStyleSig: nextSig };
    }
    return { shouldSync: false, canvasStyleSig: nextSig };
  } catch {
    return { shouldSync: true, canvasStyleSig: prevSig };
  }
}

/** True only for a visible, non-fullscreen, non-side-dock Desk card while the flag class is active on root. */
export function isDeskModeWideTableCard(rootEl, cardEl) {
  try {
    if (!rootEl?.classList?.contains(DESK_WIDE_TABLE_CLIP_CLASS)) return false;
    if (rootEl.classList.contains(DESK_WIDE_TABLE_FULLSCREEN_CLASS)) return false;
    if (!cardEl || cardEl.hidden) return false;
    const cls = cardEl.classList;
    if (!cls) return false;
    if (cls.contains('egd-card-fullscreen') || cls.contains('egd-side-dock-card') || cls.contains('egd-card-collapsed')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** True when an element overflows horizontally past tolerancePx. */
export function hasHorizontalOverflow(el, tolerancePx = DESK_WIDE_TABLE_OVERFLOW_TOLERANCE_PX) {
  try {
    const clientWidth = Number(el?.clientWidth);
    const scrollWidth = Number(el?.scrollWidth);
    if (!Number.isFinite(clientWidth) || !Number.isFinite(scrollWidth)) return false;
    const validTol = tolerancePx !== null && tolerancePx !== undefined && typeof tolerancePx !== 'boolean' && typeof tolerancePx !== 'symbol'
      && !(typeof tolerancePx === 'string' && tolerancePx.trim() === '');
    const parsedTol = validTol ? Number(tolerancePx) : NaN;
    const tol = Number.isFinite(parsedTol) && parsedTol >= 0 ? parsedTol : DESK_WIDE_TABLE_OVERFLOW_TOLERANCE_PX;
    return clientWidth > 0 && (scrollWidth - clientWidth) > tol;
  } catch {
    return false;
  }
}

/** True when a matched candidate block should be evaluated for wide-table / unwrapped-block horizontal overflow. */
export function isWideTableOverflowCandidate(el) {
  try {
    if (!el) return false;
    if (el.classList?.contains('egdesk-file-viewer')) {
      return Boolean(el.querySelector?.('table, pre'));
    }
    return true;
  } catch {
    return false;
  }
}

function setAttrIfChanged(el, name, active) {
  if (!el) return false;
  try {
    const has = el.getAttribute?.(name) === '1';
    if (active === has) return false;
    if (active) el.setAttribute?.(name, '1');
    else el.removeAttribute?.(name);
    return true;
  } catch {
    return false;
  }
}

/**
 * Syncs data-egd-desk-h-overflow="1" onto horizontally overflowing table/block wrappers, their owning Desk card,
 * and the matching existing card chrome item so CSS can show the right-edge clip indicator and highlight the
 * existing Focus-view entry button without creating any new button or UI copy.
 * While the flag is off or Focus view is active, clears any existing markers and writes nothing if already clean.
 */
export function syncDeskWideTableOverflow(doc, opts = {}) {
  try {
    const tolerancePx = opts && typeof opts === 'object' && opts.tolerancePx !== undefined
      ? opts.tolerancePx
      : DESK_WIDE_TABLE_OVERFLOW_TOLERANCE_PX;
    const rootEl = doc?.documentElement;
    const active = rootEl?.classList?.contains(DESK_WIDE_TABLE_CLIP_CLASS) === true
      && rootEl?.classList?.contains(DESK_WIDE_TABLE_FULLSCREEN_CLASS) !== true;
    if (!active) {
      const marked = doc?.querySelectorAll?.(`[${DESK_WIDE_TABLE_OVERFLOW_ATTR}]`) || [];
      for (const node of marked) setAttrIfChanged(node, DESK_WIDE_TABLE_OVERFLOW_ATTR, false);
      return { overflowBlocks: 0, overflowCards: 0 };
    }

    const cards = doc?.querySelectorAll?.('#egd-canvas-layer > .egd-canvas-card') || [];
    const chromeItems = doc?.querySelectorAll?.('#egd-card-chrome-layer .egd-card-chrome-item[data-card-id]') || [];
    const chromeByCardId = new Map();
    for (const item of chromeItems) {
      try {
        const cid = item?.getAttribute?.('data-card-id');
        if (cid) chromeByCardId.set(cid, item);
      } catch {}
    }

    const activeOverflowCardIds = new Set();
    let overflowBlocks = 0;
    let overflowCards = 0;

    for (const card of cards) {
      try {
        const deskCard = isDeskModeWideTableCard(rootEl, card);
        const blocks = card?.querySelectorAll?.(DESK_WIDE_TABLE_BLOCK_SELECTOR) || [];
        let cardOverflow = false;
        for (const block of blocks) {
          const overflow = deskCard && isWideTableOverflowCandidate(block) && hasHorizontalOverflow(block, tolerancePx);
          setAttrIfChanged(block, DESK_WIDE_TABLE_OVERFLOW_ATTR, overflow);
          if (overflow) {
            cardOverflow = true;
            overflowBlocks += 1;
          }
        }
        setAttrIfChanged(card, DESK_WIDE_TABLE_OVERFLOW_ATTR, cardOverflow);
        if (cardOverflow) {
          overflowCards += 1;
          if (card.id) activeOverflowCardIds.add(card.id);
        }
      } catch {}
    }

    for (const [cid, item] of chromeByCardId.entries()) {
      setAttrIfChanged(item, DESK_WIDE_TABLE_OVERFLOW_ATTR, activeOverflowCardIds.has(cid));
    }

    return { overflowBlocks, overflowCards };
  } catch {
    return { overflowBlocks: 0, overflowCards: 0 };
  }
}
