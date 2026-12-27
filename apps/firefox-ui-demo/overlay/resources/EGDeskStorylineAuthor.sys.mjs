/**
 * EGDeskStorylineAuthor.sys.mjs
 *
 * Storylines a person makes, kept with their Board (EGDESK_DESK_AUTHORING_PLUS):
 *   1. drafts: add, remove, reorder and describe steps
 *   2. a store of up to 8 storylines for each Board, written into and read from the Desk snapshot
 *   3. Board snapshots, where cards and Entity Frames are named by the ids of the Board and not of one opening of it
 *   4. a word about one step, as a line for the chat draft (never sent from here)
 *
 * Pure: no DOM, no browser globals. Maps and Sets handed in may come from the browser window, so they are read by what they can do,
 * not by `instanceof`.
 */

import { STORYLINE_MAX_FEEDBACK_LEN, STORYLINE_MAX_STEPS, STORYLINE_ZOOM_MODES, cleanStorylineText, normalizeStoryline } from './EGDeskSpatialTour.sys.mjs';

export { STORYLINE_MAX_FEEDBACK_LEN };
export const STORYLINE_SNAPSHOT_VERSION = 1;
export const MAX_STORYLINES_PER_BOARD = 8;

const DEFAULT_TITLE = '책상 흐름 보기';
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AUTHORS = ['human', 'agent'];
const TARGET_KINDS = ['card', 'frame', 'auto'];

const isId = value => typeof value === 'string' && value.trim() !== '' && !UNSAFE_KEYS.has(value.trim());
const refusal = (reason, error) => ({ ok: false, reason, error });
const timeOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

function plainCopy(value) {
  try { return JSON.parse(JSON.stringify(value)) ?? null; } catch { return null; }
}

function lookUp(source, key) {
  if (typeof source?.get === 'function') return source.get(key);
  return source && typeof source === 'object' && Object.hasOwn(source, key) ? source[key] : undefined;
}

function idSet(source) {
  return new Set(typeof source !== 'string' && typeof source?.[Symbol.iterator] === 'function' ? source : []);
}

// An id the player would cut or clean names nothing on the Desk, so such a step is left out.
function readSteps(rawSteps, placeStep = step => step) {
  const kept = [];
  for (const raw of Array.isArray(rawSteps) ? rawSteps : []) {
    if (kept.length >= STORYLINE_MAX_STEPS) break;
    const step = normalizeStoryline({ steps: [raw] }).storyline?.steps[0];
    if (!step || !isId(step.targetId) || step.targetId !== String(raw.targetId || raw.id).trim()) continue;
    const placed = placeStep(step);
    if (placed) kept.push({ ...placed, index: kept.length });
  }
  return kept;
}

let storylineSeq = 0;
const newStorylineId = now => `story-${Math.trunc(now).toString(36)}-${(storylineSeq += 1).toString(36)}`;

function readRecord(raw, { now = Date.now(), placeStep } = {}) {
  const steps = readSteps(raw?.steps, placeStep);
  if (!steps.length) return null;
  const id = cleanStorylineText(raw.id, 64), createdAt = timeOr(raw.createdAt, now);
  return {
    id: isId(id) ? id : newStorylineId(now),
    title: cleanStorylineText(raw.title, 72) || DEFAULT_TITLE,
    author: AUTHORS.includes(raw.author) ? raw.author : 'human',
    steps,
    createdAt,
    updatedAt: timeOr(raw.updatedAt, createdAt),
  };
}

function freeId(id, taken) {
  let free = id;
  for (let n = 2; taken.some(other => other.id === free); n += 1) free = `${id.slice(0, 58)}-${n}`;
  return free;
}

function readRecords(raw, placeStep) {
  const kept = [];
  for (const item of plainCopy(Array.isArray(raw) ? raw : null) || []) {
    if (kept.length >= MAX_STORYLINES_PER_BOARD) break;
    const record = readRecord(item, { placeStep });
    if (record) kept.push({ ...record, id: freeId(record.id, kept) });
  }
  return kept;
}

// ---- 1. drafts ----

/** A storyline being written. It may have no step yet; finalizeStorylineDraft makes the one that is kept. */
export function createStorylineDraft({ title = '', author = 'human', steps = [], now = Date.now() } = {}) {
  return {
    id: newStorylineId(now),
    title: cleanStorylineText(title, 72) || DEFAULT_TITLE,
    author: AUTHORS.includes(author) ? author : 'human',
    steps: readSteps(steps),
    createdAt: now,
    updatedAt: now,
  };
}

const noSuchStep = () => refusal('invalid-step', '그 단계를 찾을 수 없습니다.');
const hasStep = (draft, index) => Number.isInteger(index) && index >= 0 && index < (draft?.steps?.length || 0);

export function addStorylineStep(draft, { targetId, targetKind = 'auto', zoom = 'micro', caption = '' } = {}) {
  const steps = draft?.steps || [];
  if (steps.length >= STORYLINE_MAX_STEPS) return refusal('max-steps', `단계는 ${STORYLINE_MAX_STEPS}개까지 넣을 수 있습니다.`);
  const [added] = readSteps([{ targetId, targetKind, zoom, caption }]);
  return added ? { ...draft, steps: [...steps, { ...added, index: steps.length }] } : refusal('invalid-target', '카드나 묶음을 골라 주세요.');
}

export function removeStorylineStep(draft, stepIndex) {
  return hasStep(draft, stepIndex) ? { ...draft, steps: readSteps(draft.steps.toSpliced(stepIndex, 1)) } : noSuchStep();
}

export function reorderStorylineStep(draft, fromIndex, toIndex) {
  if (!hasStep(draft, fromIndex) || !hasStep(draft, toIndex)) return noSuchStep();
  return { ...draft, steps: readSteps(draft.steps.toSpliced(fromIndex, 1).toSpliced(toIndex, 0, draft.steps[fromIndex])) };
}

/** `patch` may hold caption, zoom and targetKind; a zoom or kind that does not exist leaves the step as it is. */
export function updateStorylineStep(draft, stepIndex, patch) {
  if (!hasStep(draft, stepIndex)) return noSuchStep();
  const step = { ...draft.steps[stepIndex] };
  if (typeof patch?.caption === 'string') step.caption = patch.caption;
  if (STORYLINE_ZOOM_MODES.includes(patch?.zoom)) step.zoom = patch.zoom;
  if (TARGET_KINDS.includes(patch?.targetKind)) step.targetKind = patch.targetKind;
  return { ...draft, steps: readSteps(draft.steps.with(stepIndex, step)) };
}

// Replacing a missing target also works at the step limit. Keep the person's caption and zoom.
export function replaceStorylineStepTarget(draft, stepIndex, { targetId, targetKind } = {}) {
  if (!hasStep(draft, stepIndex)) return noSuchStep();
  const [step] = readSteps([{ ...draft.steps[stepIndex], targetId, targetKind }]);
  if (!step || !['card', 'frame'].includes(targetKind)) return refusal('invalid-target', '카드나 묶음을 골라 주세요.');
  return { ...draft, steps: draft.steps.with(stepIndex, { ...step, index: stepIndex }) };
}

export function renameStorylineDraft(draft, title) {
  return { ...draft, title: cleanStorylineText(title, 72) || DEFAULT_TITLE };
}

/** The storyline to keep and play: { ok, storyline }, or { ok: false, reason, error } while it has no step. */
export function finalizeStorylineDraft(draft, { now = Date.now() } = {}) {
  const record = readRecord(plainCopy(draft), { now });
  return record ? { ok: true, storyline: { ...record, updatedAt: now } } : refusal('empty-steps', '단계를 하나 이상 넣어 주세요.');
}

// ---- 2. the store of each Board ----

const sealed = record => Object.freeze({ ...record, steps: Object.freeze(record.steps.map(step => Object.freeze({ ...step }))) });
const latest = storylines => storylines.reduce((best, each) => (!best || each.updatedAt > best.updatedAt ? each : best), null);
const remapCard = idMap => step => {
  const next = step.targetKind === 'frame' ? null : lookUp(idMap, step.targetId);
  return isId(next) ? { ...step, targetId: next } : step;
};

/** Up to 8 storylines for each Board, one of them active. What it hands out is frozen. */
export function createBoardStorylineStore() {
  const boards = new Map(); // boardId -> { storylines, activeId }
  const held = boardId => boards.get(boardId) || { storylines: [], activeId: null };
  const put = (boardId, storylines, activeId) => {
    if (storylines.length) boards.set(boardId, { storylines: storylines.map(sealed), activeId });
    else boards.delete(boardId);
  };

  return {
    list: boardId => [...held(boardId).storylines],
    getActive: boardId => held(boardId).storylines.find(each => each.id === held(boardId).activeId) || null,

    /** `now` marks the change. A full Board lets its oldest agent-made storyline go (`evictedId`), never one a person made. */
    upsert(boardId, rawStoryline, { author, setActive = true, now = Date.now() } = {}) {
      if (!isId(boardId)) return refusal('invalid-board', '보드를 찾을 수 없습니다.');
      const raw = plainCopy(rawStoryline), record = readRecord(raw, { now });
      if (!record) return refusal('invalid-storyline', '단계가 있는 스토리라인이 필요합니다.');
      let { storylines, activeId } = held(boardId);
      const before = storylines.find(each => each.id === record.id);
      record.author = [author, raw.author, before?.author].find(each => AUTHORS.includes(each)) || 'human';
      record.updatedAt = now;
      let evictedId;
      if (before && !(before.author === 'human' && record.author === 'agent')) {
        record.createdAt = before.createdAt;
        storylines = storylines.map(each => (each === before ? record : each));
      } else {
        record.id = freeId(record.id, storylines);
        if (storylines.length >= MAX_STORYLINES_PER_BOARD) {
          const oldest = storylines.filter(each => each.author === 'agent').sort((a, b) => a.updatedAt - b.updatedAt)[0];
          if (!oldest) return refusal('max-storylines', `한 보드에는 스토리라인을 ${MAX_STORYLINES_PER_BOARD}개까지 둘 수 있습니다. 쓰지 않는 것을 지워 주세요.`);
          evictedId = oldest.id;
          storylines = storylines.filter(each => each !== oldest);
        }
        storylines = [...storylines, record];
      }
      put(boardId, storylines, setActive ? record.id : (activeId === evictedId ? null : activeId));
      return { ok: true, storyline: held(boardId).storylines.find(each => each.id === record.id), ...(evictedId ? { evictedId } : {}) };
    },

    /** When the active one goes, the one worked on last takes its place. */
    remove(boardId, storylineId) {
      const { storylines, activeId } = held(boardId), rest = storylines.filter(each => each.id !== storylineId);
      if (rest.length === storylines.length) return false;
      put(boardId, rest, activeId === storylineId ? latest(rest)?.id ?? null : activeId);
      return true;
    },

    /** `null` leaves the Board without an active storyline. */
    setActive(boardId, storylineId) {
      const { storylines } = held(boardId);
      if (!storylines.length || (storylineId !== null && !storylines.some(each => each.id === storylineId))) return false;
      put(boardId, storylines, storylineId);
      return true;
    },

    clearBoard: boardId => boards.delete(boardId),

    /** The storylines of a Board that was just opened, as they were saved. Their times stay, so opening is not a change. Returns how many. */
    loadBoard(boardId, savedStorylines) {
      if (!isId(boardId)) return 0;
      const storylines = readRecords(savedStorylines), { activeId } = held(boardId);
      put(boardId, storylines, storylines.some(each => each.id === activeId) ? activeId : latest(storylines)?.id ?? null);
      return storylines.length;
    },

    /** For the Desk snapshot; null when there is nothing to write. */
    serializeDesk() {
      if (!boards.size) return null;
      const entries = [...boards];
      return plainCopy({
        version: STORYLINE_SNAPSHOT_VERSION,
        byBoard: Object.fromEntries(entries.map(([boardId, { storylines }]) => [boardId, storylines])),
        activeByBoard: Object.fromEntries(entries.filter(([, { activeId }]) => activeId).map(([boardId, { activeId }]) => [boardId, activeId])),
      });
    },

    /** Replaces everything with what the snapshot holds; a Desk saved before storylines holds nothing. `cardIdMap`: saved card id -> id now. */
    hydrateDesk(rawSnapshot, { cardIdMap } = {}) {
      boards.clear();
      const saved = plainCopy(rawSnapshot);
      for (const [boardId, list] of Object.entries(saved?.byBoard || {})) {
        if (!isId(boardId)) continue;
        const storylines = readRecords(list, remapCard(cardIdMap)), activeId = lookUp(saved.activeByBoard, boardId);
        put(boardId, storylines, storylines.some(each => each.id === activeId) ? activeId : null);
      }
    },

    remapCardIds(idMap) {
      for (const [boardId, { storylines, activeId }] of [...boards]) {
        put(boardId, storylines.map(each => ({ ...each, steps: each.steps.map(remapCard(idMap)) })), activeId);
      }
    },

    /** Every storyline with the steps whose card or frame is not on the Desk marked `missing`. Nothing is removed from the store. */
    pruneMissingTargets(boardId, { cardIds, frameIds } = {}) {
      const cards = idSet(cardIds), frames = idSet(frameIds);
      return held(boardId).storylines.map(each => {
        const steps = each.steps.map(step => ({
          ...step, missing: !((step.targetKind !== 'frame' && cards.has(step.targetId)) || (step.targetKind !== 'card' && frames.has(step.targetId))),
        }));
        const missingCount = steps.filter(step => step.missing).length;
        return { ...each, steps, missingCount, playable: missingCount < steps.length };
      });
    },
  };
}

// ---- 3. Board snapshots ----

/** The name of a frame on its Board, whichever opening it was seen in (the rule of restoreBoardEntityFrames). */
export function canonicalizeFrameIdForBoard(frameId) {
  return String(frameId ?? '').replace(/(?:-egd-board-\d+)+$/g, '');
}

// A step goes where its card or frame goes, and is left out when neither has a place.
const placedBy = (cardOf, frameOf) => step => {
  const card = step.targetKind === 'frame' ? null : cardOf(step.targetId);
  if (isId(card)) return { ...step, targetId: card, targetKind: 'card' };
  const frame = step.targetKind === 'card' ? null : frameOf(step.targetId);
  return isId(frame) ? { ...step, targetId: frame, targetKind: 'frame' } : null;
};
const baseFrameSet = ids => new Set([...idSet(ids)].map(canonicalizeFrameIdForBoard));

/** Live ids -> ids of the Board. Without an `allowed...` list, whatever the maps name is allowed. Leave the snapshot key out when this is empty. */
export function serializeBoardStorylines(storylines, { memberViewToSource, frameLiveToBase, allowedSourceIds, allowedBaseFrameIds } = {}) {
  const sources = allowedSourceIds && idSet(allowedSourceIds), bases = allowedBaseFrameIds && baseFrameSet(allowedBaseFrameIds);
  return readRecords(storylines, placedBy(
    id => { const source = lookUp(memberViewToSource, id); return !sources || sources.has(source) ? source : null; },
    id => { const base = canonicalizeFrameIdForBoard(lookUp(frameLiveToBase, id)); return !bases || bases.has(base) ? base : null; },
  ));
}

/** What a saved Board may hold: known fields, 8 storylines of 12 steps, and only cards and frames of that Board. */
export function sanitizeBoardStorylinesForLocalSnapshot(rawStorylines, { allowedCardIds, allowedBaseFrameIds } = {}) {
  const cards = idSet(allowedCardIds), bases = baseFrameSet(allowedBaseFrameIds);
  return readRecords(rawStorylines, placedBy(
    id => (cards.has(id) ? id : null),
    id => { const base = canonicalizeFrameIdForBoard(id); return bases.has(base) ? base : null; },
  ));
}

/** Ids of the Board -> ids of this opening. A frame is reopened as `<base>-<projectionId>`, or stays as it was when it never left the Desk. */
export function restoreBoardStorylines(savedStorylines, { sourceToView, projectionId, liveFrameIds } = {}) {
  const live = idSet(liveFrameIds);
  return readRecords(savedStorylines, placedBy(
    id => lookUp(sourceToView, id),
    id => { const base = canonicalizeFrameIdForBoard(id); return [...(isId(projectionId) ? [`${base}-${projectionId}`] : []), base].find(each => live.has(each)); },
  ));
}

// ---- 4. a word about a step, for the chat draft ----

const WEB_ADDRESS_RE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.|(?:[a-z0-9-]+\.)+[a-z]{2,})\S*/gi;
const UUID_RE = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
// The folders in front of a file name.
const LOCAL_FOLDERS_RE = /(?:file:\/\/)?(?:(?:\b[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/\s]+|\b[A-Za-z]:(?=\\)|~(?=[\\/])|(?<![^\s(])\/(?:Volumes|private|tmp|var)(?=\/))(?:[\\/](?:[^\\/\s]+[\\/])*)?/g;
const LOCAL_PATH_RE = new RegExp(`${LOCAL_FOLDERS_RE.source}[^\\\\/\\s]*`, 'g'); // and the file name too
const headerWords = (raw, max) => cleanStorylineText(cleanStorylineText(raw, 400).replace(LOCAL_FOLDERS_RE, '').replace(UUID_RE, ''), max);
// The same name however it is typed: capital letters, spaces, and the split Korean letters of a Mac file name.
const sameName = raw => cleanStorylineText(raw, 400).normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** What may be told beside a private card: nothing that names it, and no address. */
function wordsBesidePrivate(raw, max, targetTitle) {
  const cardName = Array.from(sameName(targetTitle)).slice(0, 24).join(''); // enough to know it by, also where the end was cut
  const namesCard = text => cardName !== '' && sameName(text).includes(cardName);
  if (namesCard(raw)) return '';
  const rest = headerWords(cleanStorylineText(raw, 400).replace(WEB_ADDRESS_RE, '').replace(LOCAL_PATH_RE, ''), 400);
  return namesCard(rest) ? '' : cleanStorylineText(rest, max);
}

/**
 * One line for the chat composer, added after what is written there already. The caller puts it in the draft; nothing is sent.
 * `targetPrivate` (any truthy value) keeps the title and address of the card out of the line, also where the caption or the storyline names them.
 */
export function buildStorylineStepFeedbackDraft({
  storyline, step, stepIndex, targetTitle = '', targetKind = 'card', targetPrivate = false, feedbackText = '', existingDraft = '',
} = {}) {
  const steps = Array.isArray(storyline?.steps) ? storyline.steps : [];
  const current = Number.isInteger(stepIndex) ? steps[stepIndex] && (step || steps[stepIndex]) : null;
  if (!current) return noSuchStep();
  const feedback = cleanStorylineText(feedbackText, STORYLINE_MAX_FEEDBACK_LEN);
  if (!feedback) return refusal('empty-feedback', '남길 의견을 입력해 주세요.');

  const hidden = Boolean(targetPrivate);
  const besideCard = (raw, max) => (hidden ? wordsBesidePrivate(raw, max, targetTitle) : headerWords(raw, max));
  const shownTitle = hidden ? '비공개 카드' : headerWords(targetTitle, 72) || (targetKind === 'frame' ? '제목 없는 묶음' : '제목 없는 카드');
  const caption = besideCard(current.caption, 120), title = besideCard(storyline.title, 72) || DEFAULT_TITLE;
  const text = `[스토리라인: ${title} · ${stepIndex + 1}/${steps.length}단계 · ${shownTitle}${caption ? ` (${caption})` : ''}] ${feedback}`;
  const existing = typeof existingDraft === 'string' ? existingDraft : '', written = existing.trimEnd();
  const duplicated = written.split(/\r?\n/).includes(text);
  return {
    ok: true,
    text,
    mergedDraft: duplicated ? existing : (written ? `${written}\n\n${text}` : text),
    duplicated,
    quoteContext: {
      storylineId: String(storyline.id || ''), storylineTitle: title, stepIndex, stepNumber: stepIndex + 1, totalSteps: steps.length,
      targetId: String(current.targetId || ''), targetKind, targetTitle: shownTitle, targetPrivate: hidden,
    },
  };
}
