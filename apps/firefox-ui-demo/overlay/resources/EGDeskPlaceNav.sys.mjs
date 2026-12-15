// Round j (L69): moving the screen to a place from the conversation. Flag EGDESK_PLACE_CONTEXT (the same flag as the place layer;
// the screen learns it as capabilities.placeContext / placeContextUi). Pure rules only (no DOM, no storage): the screen calls these.
//
// The decision model already chose what to attach to the turn. The run record keeps that list (the 'decisionContext' activity row,
// detail.items: [{ id, time, title, source }]); a Board that was attached has the id `place:<boardId>`. This module only READS that
// list. It never picks a Board itself: no Board that the model did not attach ever gets a chip.

export const PLACE_ID_PREFIX = 'place:';

// Words people see (not approved yet). The wording follows the left rail's 'Board X로 이동' with the particle matched to the last sound.
export const PLACE_NAV_TEXT = Object.freeze({
  goPrefix: '보드 ',
  goSuffix: ' 이동',
});

const HANGUL_START = 0xAC00, HANGUL_END = 0xD7A3;
const TRAILING_SKIPPED = /[\s)\]}>'"’”.,!?·…]+$/u;
// Digits read in Korean: 영(0) 삼(3) 육(6) end in a final other than ㄹ → 으로; 일 이 사 오 칠 팔 구 end in ㄹ or no final → 로.
const DIGIT_RO = new Set(['1', '2', '4', '5', '7', '8', '9']);
// Latin letters read by name: 엘(L) 알(R) end in ㄹ; 엠(M) 엔(N) end in another final; every other letter name has no final.
const LETTER_EU = new Set(['M', 'N']);

/** true when the particle after `word` is '으로' (the last sound has a final other than ㄹ), false for '로'. */
export function takesEuro(word) {
  const text = String(word ?? '').normalize('NFC').replace(TRAILING_SKIPPED, '');
  const last = [...text].at(-1);
  if (!last) return false;
  const code = last.codePointAt(0);
  if (code >= HANGUL_START && code <= HANGUL_END) {
    const final = (code - HANGUL_START) % 28;
    return final !== 0 && final !== 8; // 0: none, 8: ㄹ
  }
  if (/[0-9]/.test(last)) return !DIGIT_RO.has(last);
  if (/[A-Za-z]/.test(last)) return LETTER_EU.has(last.toUpperCase());
  return false;
}

/** The word with its direction particle: 전산 → '전산으로', A사 → 'A사로', 서울 → '서울로'. */
export function withRo(word) {
  const text = String(word ?? '').trim();
  return text + (takesEuro(text) ? '으로' : '로');
}

/** 'Board 전산으로 이동' (the rail's wording, particle matched). */
export function boardGoLabel(title) {
  const name = typeof title === 'string' ? title.trim() : '';
  if (!name) return `${withRo(PLACE_NAV_TEXT.goPrefix.trim())}${PLACE_NAV_TEXT.goSuffix}`;
  return `${PLACE_NAV_TEXT.goPrefix}${withRo(name)}${PLACE_NAV_TEXT.goSuffix}`;
}

/** The last step of a path title ('A사 › 전산' → '전산'). */
export function leafTitle(title) {
  const parts = String(title ?? '').split('›').map(part => part.trim()).filter(Boolean);
  return parts.at(-1) || '';
}

/** The Boards the decision model attached to a run: [{ boardId, title }] in the order attached, once each. Reads only the run record. */
export function attachedPlaces(run) {
  const seen = new Set(), out = [];
  for (const row of Array.isArray(run?.activities) ? run.activities : []) {
    if (row?.kind !== 'decisionContext' || !Array.isArray(row.detail?.items)) continue;
    for (const item of row.detail.items) {
      const id = typeof item?.id === 'string' ? item.id : '';
      if (!id.startsWith(PLACE_ID_PREFIX)) continue;
      const boardId = id.slice(PLACE_ID_PREFIX.length);
      if (!boardId || seen.has(boardId)) continue;
      seen.add(boardId);
      out.push({ boardId, title: typeof item.title === 'string' ? item.title : '' });
    }
  }
  return out;
}

/**
 * Chips under an answer.
 *   on            — the place layer is on for this screen (capabilities.placeContextUi); off gives none
 *   run           — the run the answer belongs to
 *   lastOfRun     — this answer is the run's last one (the chip sits once per run, under that answer)
 *   activeBoardId — the Board the person is looking at now; its chip is not shown
 *   boardTitles   — { [boardId]: title } of Boards that can be opened (saved, not in the trash); an unknown Board gets no chip
 */
export function placeNavChips({ on = false, run = null, lastOfRun = true, activeBoardId = null, boardTitles = {} } = {}) {
  if (on !== true || lastOfRun !== true) return [];
  const titles = boardTitles && typeof boardTitles === 'object' && !Array.isArray(boardTitles) ? boardTitles : {};
  return attachedPlaces(run)
    .filter(place => place.boardId !== activeBoardId && Object.hasOwn(titles, place.boardId))
    .map(place => {
      const name = (typeof titles[place.boardId] === 'string' && titles[place.boardId].trim()) || leafTitle(place.title) || 'Board';
      const label = boardGoLabel(name);
      return { boardId: place.boardId, name, label, ariaLabel: label, title: label };
    });
}
