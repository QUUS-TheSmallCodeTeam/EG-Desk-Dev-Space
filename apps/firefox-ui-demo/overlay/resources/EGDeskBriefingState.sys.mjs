// Presentation state only. No provider requests, inferred steps or automatic
// transitions; callers invoke navigation only in response to a user action.
//
// briefingStagePath adapts the rounded cutout path of driver.js
// (MIT License, Copyright (c) Kamran Ahmed — packages/driver/src/stage.ts
// generateStageSvgPathString) from one cutout to several. Unlike driver.js,
// the dim layer drawn from it must never take pointer input.
import { usableArtifact } from './EGDeskChatState.sys.mjs';
import { inputEvidenceKey } from './EGDeskInputContext.sys.mjs';
const copy = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const nullDict = () => Object.create(null);
const ownProp = (obj, key) => !!obj && typeof obj === 'object' && Object.hasOwn(obj, key);

export const BRIEFING_MAX_TARGETS = 6;
export const BRIEFING_COMMENT_MAX = 2000;
export const BRIEFING_EMPHASIS = Object.freeze(['spotlight', 'outline']);

const isTarget = target => !!target && typeof target === 'object' && !Array.isArray(target);
const finiteRect = rect => !!rect && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key])) && rect.width > 0 && rect.height > 0;
const round = value => Math.round(value * 100) / 100;

// A step published with egdesk_publish_briefing_multi has targets[] (1–6, the
// first is also kept as target); an older step has a single target.
export function briefingStepTargets(step) {
  if (Array.isArray(step?.targets) && step.targets.length) return step.targets.filter(isTarget).slice(0, BRIEFING_MAX_TARGETS);
  return isTarget(step?.target) ? [step.target] : [];
}
export const briefingEmphasis = step => step?.emphasis === 'outline' ? 'outline' : 'spotlight';

// CNV-07 target kinds. 'canvasRect' is a Canvas area (egdesk_publish_briefing_
// regions); 'annotationSet' is a CNV-05 annotation set by its stable id,
// resolved through the screen's annotation layer (annotationTarget).
// The same bounded id format as the helper's annotation tool tokens.
export const BRIEFING_ANNOTATION_SET_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export const briefingAnnotationSetIdValid = id => typeof id === 'string' && BRIEFING_ANNOTATION_SET_ID.test(id);
export const BRIEFING_TARGET_KINDS = Object.freeze(['source', 'artifact', 'canvasRect', 'annotationSet']);
export function briefingTargetKind(target) {
  if (!isTarget(target)) return null;
  if (Object.hasOwn(target, 'annotationSetId')) return 'annotationSet';
  if (Object.hasOwn(target, 'canvasRect')) return 'canvasRect';
  if (target.sourceId) return 'source';
  if (target.artifactId) return 'artifact';
  return null;
}
// The Canvas place a resolved target occupies: its open window, or its area.
export const briefingTargetGeometry = item => item?.view?.geometry ?? item?.region ?? null;
// An annotation set names itself by the set's summary when the screen knows it.
export function briefingAnnotationLabel(target, resolved = null, index = 0) {
  const summary = typeof resolved?.annotation?.summary === 'string' ? resolved.annotation.summary.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
  return { name: summary || `표식 묶음 ${index + 1}`, rangeText: '표식 묶음' };
}
export function briefingRegionLabel(target, index = 0) {
  const label = typeof target?.label === 'string' && target.label.trim() ? target.label.trim() : `캔버스 영역 ${index + 1}`;
  return { name: label, rangeText: '캔버스 영역' };
}

function validStepTargets(step) {
  if (step.targets !== undefined) {
    return Array.isArray(step.targets) && step.targets.length > 0 && step.targets.length <= BRIEFING_MAX_TARGETS && step.targets.every(isTarget);
  }
  return isTarget(step.target);
}

export function validBriefing(briefing) {
  if (typeof briefing?.id !== 'string' || !briefing.id || (briefing.title !== undefined && typeof briefing.title !== 'string')
      || !Array.isArray(briefing.steps) || briefing.steps.length === 0) return false;
  const seen = new Set();
  for (const step of briefing.steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return false;
    if (typeof step.id !== 'string' || !step.id || seen.has(step.id)) return false;
    seen.add(step.id);
    if (typeof step.text !== 'string' || !validStepTargets(step)) return false;
    if (step.fallback !== undefined && typeof step.fallback !== 'string') return false;
    if (step.emphasis !== undefined && !BRIEFING_EMPHASIS.includes(step.emphasis)) return false;
  }
  return true;
}

// CHAT-05 '브리핑 요청': an answer without a briefing offers to ask its Agent
// for one. Only a draft is written (fixed wording naming the answer); nothing
// is sent. Offered for a finished Codex answer in a conversation whose context
// tools are registered (the publish tool exists there); never for Claude rooms.
export const BRIEFING_REQUEST_LABEL = '브리핑 요청';
const BRIEFING_REQUEST_EXCERPT = 40;
function stripInlineMarkdown(input) {
  const len = input.length;
  let out = '';
  let cachedBracket = -1;
  let noMoreBrackets = false;
  let cachedParen = -1;
  let noMoreParens = false;
  let i = 0;
  while (i < len) {
    const ch = input[i];
    if (ch === '*' || ch === '_' || ch === '`' || ch === '~') { i++; continue; }
    if (ch === '[' && !noMoreBrackets) {
      if (cachedBracket < i + 1) {
        cachedBracket = input.indexOf(']', i + 1);
        if (cachedBracket === -1) noMoreBrackets = true;
      }
      if (!noMoreBrackets && cachedBracket + 1 < len && input[cachedBracket + 1] === '(' && !noMoreParens) {
        if (cachedParen < cachedBracket + 2) {
          cachedParen = input.indexOf(')', cachedBracket + 2);
          if (cachedParen === -1) noMoreParens = true;
        }
        if (!noMoreParens) {
          out += input.slice(i + 1, cachedBracket);
          i = cachedParen + 1;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}
function answerExcerpt(text) {
  let fenced = false;
  for (const raw of String(text || '').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const line = stripInlineMarkdown(raw.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')).trim();
    if (line) return line.length > BRIEFING_REQUEST_EXCERPT ? `${line.slice(0, BRIEFING_REQUEST_EXCERPT).trimEnd()}…` : line;
  }
  return '';
}
export function briefingRequestOffer(thread, message, { claudePublish = false } = {}) {
  if (!thread || (thread.engineId === 'claude' && claudePublish !== true) || thread.contextToolsAvailable !== true || message?.role !== 'assistant'
      || ['streaming', 'error', 'failed'].includes(message.status) || validBriefing(message.briefing)) return null;
  const excerpt = answerExcerpt(message.content);
  if (!excerpt) return null;
  return {
    label: BRIEFING_REQUEST_LABEL, title: '이 답변을 단계별로 따라볼 브리핑을 Agent에게 요청하는 초안을 입력칸에 넣습니다 (전송하지 않음)',
    text: `[브리핑 요청] 이 답변("${excerpt}")을 캔버스에서 단계별로 따라볼 수 있게 답변 브리핑으로 게시해 주세요. 단계마다 근거 자료나 캔버스 영역을 대상으로 지정해 주세요.`,
  };
}

export function beginBriefing(briefing, viewport) {
  if (!validBriefing(briefing)) throw new Error('검증 가능한 브리핑 단계가 없습니다.');
  return { briefing: copy(briefing), index: 0, previousView: copy(viewport) };
}
export function selectBriefingStep(session, index) {
  if (!Number.isInteger(index) || index < 0 || index >= session.briefing.steps.length) return session;
  return { ...session, index };
}
export const currentBriefingStep = session => session?.briefing.steps[session.index] || null;

// CNV-07: while a briefing is open the screen switches to its own chrome mode
// (smaller Dock and rail, step numbers on the minimap).
export const briefingChromeMode = session => session?.briefing ? 'briefing' : null;

// CNV-07: what the screen shows for the step being read — the open windows it
// points at keep full contrast, the rest recede for a spotlight step. resolved
// is resolveBriefingTargets(current step), or of every step for the overview.
// No open target means no emphasis at all: the Canvas is never dimmed whole.
// A Canvas area keeps the open windows it overlaps (cards: [{id, geometry}])
// at full contrast and is outlined itself (regions). An area over empty
// Canvas is only outlined: nothing is dimmed for it.
export function briefingStepFocus(session, resolved = [], { overview = false, cards = [] } = {}) {
  const chromeMode = briefingChromeMode(session);
  if (!chromeMode) return { chromeMode: null, emphasis: null, targetIds: [], dimOthers: false, regions: [], annotationSetIds: [] };
  const available = (Array.isArray(resolved) ? resolved : []).filter(item => item?.status === 'available');
  // An annotation set on a card is shown by its window's emphasis and its own
  // marks; only a free Canvas set also gets the area outline.
  const regions = available.filter(item => finiteRect(item.region) && !item.annotation?.cardId).map(item => {
    const label = typeof item.target?.label === 'string' && item.target.label.trim() ? item.target.label.trim()
      : item.annotation ? briefingAnnotationLabel(item.target, item).name : '';
    return { ...item.region, ...(label ? { label } : {}) };
  });
  const annotationSetIds = [...new Set(available.filter(item => item.annotation && typeof item.target?.annotationSetId === 'string')
    .map(item => item.target.annotationSetId))];
  const targetIds = [...new Set([
    ...available.filter(item => typeof item.view?.id === 'string' && item.view.id).map(item => item.view.id),
    ...available.filter(item => typeof item.annotation?.cardId === 'string' && item.annotation.cardId).map(item => item.annotation.cardId),
    ...(Array.isArray(cards) ? cards : []).filter(card => typeof card?.id === 'string' && card.id && finiteRect(card.geometry)
      && regions.some(region => overlaps(region, card.geometry))).map(card => card.id),
  ])];
  const emphasis = targetIds.length ? overview ? 'spotlight' : briefingEmphasis(currentBriefingStep(session)) : regions.length ? 'outline' : null;
  return { chromeMode, emphasis, targetIds, dimOthers: emphasis === 'spotlight', regions, annotationSetIds };
}

// CHAT-05/CNV-07 re-entry: the step last read, per answer, kept by the caller
// in this window's memory only (a Map it owns). A briefing left at its first
// or last step reopens from the start without asking.
export const BRIEFING_RESUME_MAX = 40;
const resumeKey = briefing => JSON.stringify([briefing?.conversationId ?? null, briefing?.runId ?? null, briefing?.answerId ?? null, briefing?.id ?? null]);
// The caller's Map is made in the window, another global than this shared
// module, where `instanceof Map` is false (as in EGDeskViewportExtras). The
// intrinsic size getter checks the internal slot instead: a Map from any
// realm passes, a look-alike object or a Set does not.
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
const isMap = value => {
  if (!value || typeof value !== 'object') return false;
  try { mapSize.call(value); return true; } catch { return false; }
};
export function rememberBriefingStep(memory, session) {
  if (!isMap(memory) || !session?.briefing || !Number.isInteger(session.index)) return;
  // An unanswered "이어보기 / 처음부터" choice is not a new reading position.
  if (session.resumeOffer) return;
  const key = resumeKey(session.briefing), steps = session.briefing.steps;
  memory.delete(key);
  if (session.index <= 0 || session.index >= steps.length - 1) return;
  memory.set(key, { index: session.index, stepIds: steps.map(step => step.id) });
  while (memory.size > BRIEFING_RESUME_MAX) memory.delete(memory.keys().next().value);
}
export function forgetBriefingStep(memory, briefing) {
  if (isMap(memory)) memory.delete(resumeKey(briefing));
}
export function briefingResumeOffer(memory, briefing) {
  if (!isMap(memory) || !validBriefing(briefing)) return null;
  const kept = memory.get(resumeKey(briefing)), steps = briefing.steps;
  if (!kept || !Number.isInteger(kept.index) || kept.index <= 0 || kept.index >= steps.length - 1
      || kept.stepIds?.length !== steps.length || kept.stepIds.some((id, index) => id !== steps[index].id)) return null;
  return { index: kept.index, number: kept.index + 1, stepId: steps[kept.index].id, total: steps.length };
}

// CHAT-05: one saved comment as a card — number, what it is about, and its
// open/resolved state, with the changes the helper keeps for it: resolve /
// reopen, rewrite (by revision), delete, and taking it back out of the Chat
// draft it was put in.
export function briefingCommentRow(comment, { targetText = '' } = {}) {
  const resolved = comment?.resolved === true, title = `의견 #${comment?.seq}`;
  return {
    number: `#${comment?.seq}`, title, target: targetText || '이 단계의 설명',
    state: resolved ? 'resolved' : 'open', stateLabel: resolved ? '해결됨' : '',
    resolveLabel: resolved ? '다시 열기' : '해결됨으로 표시',
    resolveTitle: resolved ? `${title}을 다시 열기` : `${title}을 해결됨으로 표시`,
    collapsed: resolved,
    edited: Number.isSafeInteger(comment?.revision) && comment.revision > 1, editedLabel: '수정됨',
    editLabel: '편집', editTitle: `${title} 편집`, deleteLabel: '삭제', deleteTitle: `${title} 삭제`,
    excludeLabel: '초안에서 빼기', excludeTitle: `${title}을 대화 초안에서 빼기`,
  };
}
export const commentRevision = comment => Number.isSafeInteger(comment?.revision) && comment.revision > 0 ? comment.revision : 1;

// annotations: the screen's annotation layer API (annotationTarget(setId) →
// { setId, rect, summary, … } | null). Without it an annotation set target
// stays unsupported (helper-side or test readers that have no Canvas).
export function resolveBriefingTargets(step, { references = [], artifacts = [], views = [], identity = {}, annotations = null } = {}) {
  return briefingStepTargets(step).map(target => {
    const kind = briefingTargetKind(target);
    if (kind === 'annotationSet') {
      if (!briefingAnnotationSetIdValid(target.annotationSetId) || Object.keys(target).some(key => key !== 'annotationSetId')) {
        return { target, status: 'unsupported', reason: '표식 묶음을 확인할 수 없습니다.' };
      }
      if (typeof annotations?.annotationTarget !== 'function') return { target, status: 'unsupported', reason: '표식 묶음 대상은 이 화면에서 지원하지 않습니다.' };
      let found = null;
      try { found = annotations.annotationTarget(target.annotationSetId); } catch { found = null; }
      if (!found || found.setId !== target.annotationSetId) {
        return { target, status: 'missing', annotationMissing: true, reason: '표식 묶음을 찾을 수 없습니다. 지워졌거나 대상 카드가 닫혔습니다.' };
      }
      const rect = found.rect;
      if (!finiteRect(rect)) return { target, annotation: found, status: 'missing', annotationMissing: true, reason: '표식 묶음의 위치를 찾을 수 없습니다.' };
      return { target, annotation: found, status: 'available', region: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    }
    if (kind === 'canvasRect') {
      const rect = target.canvasRect;
      if (!finiteRect(rect) || ['sourceId', 'artifactId', 'viewId', 'range'].some(key => Object.hasOwn(target, key))) {
        return { target, status: 'unsupported', reason: '캔버스 영역을 확인할 수 없습니다.' };
      }
      return { target, status: 'available', region: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    }
    if (target.sourceId) {
      const reference = references.find(item => item.sourceId === target.sourceId);
      if (!reference) return { target, status: 'missing', reason: '이 답변에 연결된 입력을 확인할 수 없습니다.' };
      if (target.hash && target.hash !== reference.hash) return { target, reference, status: 'stale', reason: '브리핑이 지정한 고정 원문 hash와 일치하지 않습니다.' };
      let evidenceKey;
      try { evidenceKey = inputEvidenceKey({ ...reference, presentationRange: target.range }); }
      catch (error) { return { target, reference, status: 'unsupported', reason: error.message }; }
      // Canvas evidence views bind the immutable sourceId/hash. The original
      // browser viewId is only a Live-link hint, never a substitute for evidence.
      const view = views.find(item => item.evidenceKey === evidenceKey && item.sourceId === reference.sourceId && item.hash === reference.hash);
      if (!view) return { target, reference, status: 'missing', reason: '당시 입력을 기록에서 확인하거나 캔버스 근거로 열 수 있습니다.' };
      if (!view.sourceMatches || !view.revisionMatches) return { target, reference, status: 'stale', reason: '현재 보기와 당시 입력의 일치를 확인할 수 없습니다.' };
      return { target, reference, view, status: 'available' };
    }
    if (target.artifactId) {
      const artifact = artifacts.find(item => item.id === target.artifactId && usableArtifact(item)
        && item.answerId === identity.answerId && item.runId === identity.runId && item.conversationId === identity.conversationId);
      const view = artifact && views.find(item => item.artifactId === artifact.id && item.sourceMatches && item.revisionMatches);
      return artifact && view ? { target, artifact, view, status: 'available' }
        : { target, artifact, status: 'missing', reason: '검증된 산출물의 현재 보기를 확인할 수 없습니다.' };
    }
    return { target, status: 'unsupported', reason: '지원되는 명시적 대상 참조가 없습니다.' };
  });
}

export function briefingBounds(resolved) {
  const rects = (resolved || []).filter(item => item.status === 'available').map(briefingTargetGeometry).filter(finiteRect);
  if (!rects.length) return null;
  const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
  return { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x,
    height: Math.max(...rects.map(rect => rect.y + rect.height)) - y };
}

// Canvas geometry → viewport pixels for the camera the layer is drawn with
// (translate(pan) scale(zoom), origin 0 0). Only available targets count.
export function briefingScreenRects(resolved, camera) {
  const zoom = camera?.zoom, pan = camera?.pan;
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(pan?.x) || !Number.isFinite(pan?.y)) return [];
  return (resolved || []).filter(item => item.status === 'available' && finiteRect(briefingTargetGeometry(item))).map(item => {
    const rect = briefingTargetGeometry(item);
    return { x: rect.x * zoom + pan.x, y: rect.y * zoom + pan.y, width: rect.width * zoom, height: rect.height * zoom };
  });
}

function clipToViewport(rect, view) {
  const x = Math.max(rect.x, view.x), y = Math.max(rect.y, view.y);
  const right = Math.min(rect.x + rect.width, view.x + view.width), bottom = Math.min(rect.y + rect.height, view.y + view.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const union = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
const viewportRect = viewport => ({ x: viewport?.x ?? 0, y: viewport?.y ?? 0, width: viewport?.width, height: viewport?.height });

// The cutouts of the dim layer for one step, in viewport pixels: padded,
// clipped to the viewport, and merged where they overlap, because two
// overlapping cutouts would cancel each other under the evenodd fill rule.
export function briefingStageHoles(rects, viewport, { padding = 8 } = {}) {
  const view = viewportRect(viewport);
  if (!finiteRect(view)) return [];
  const pad = Number.isFinite(padding) && padding > 0 ? padding : 0;
  const holes = (rects || []).filter(finiteRect)
    .map(rect => clipToViewport({ x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }, view))
    .filter(Boolean);
  for (let merged = true; merged;) {
    merged = false;
    for (let i = 0; i < holes.length && !merged; i++) for (let j = i + 1; j < holes.length; j++) {
      if (!overlaps(holes[i], holes[j])) continue;
      holes[i] = union(holes[i], holes[j]);
      holes.splice(j, 1);
      merged = true;
      break;
    }
  }
  return holes.sort((a, b) => a.y - b.y || a.x - b.x);
}

// One SVG path (fill-rule evenodd): the whole viewport with a rounded cutout
// per merged target. null when nothing is visible, so the screen never dims
// everything. Draw it with pointer-events: none — it only shows, never blocks.
export function briefingStagePath(rects, viewport, { padding = 8, radius = 8 } = {}) {
  const holes = briefingStageHoles(rects, viewport, { padding });
  if (!holes.length) return null;
  const view = viewportRect(viewport);
  let path = `M${round(view.x + view.width)},${round(view.y)}L${round(view.x)},${round(view.y)}L${round(view.x)},${round(view.y + view.height)}L${round(view.x + view.width)},${round(view.y + view.height)}Z`;
  for (const hole of holes) {
    const r = Math.floor(Math.max(Math.min(Number.isFinite(radius) ? radius : 0, hole.width / 2, hole.height / 2), 0));
    const width = round(hole.width - r * 2), height = round(hole.height - r * 2);
    path += r
      ? `M${round(hole.x + r)},${round(hole.y)}h${width}a${r},${r} 0 0 1 ${r},${r}v${height}a${r},${r} 0 0 1 -${r},${r}h-${width}a${r},${r} 0 0 1 -${r},-${r}v-${height}a${r},${r} 0 0 1 ${r},-${r}z`
      : `M${round(hole.x)},${round(hole.y)}h${width}v${height}h-${width}z`;
  }
  return path;
}

// One list for both the main view and the minimap (step number, where, and
// whether its evidence is on the Canvas). resolvedSteps[i] is
// resolveBriefingTargets(steps[i]); bounds are Canvas coordinates.
export function briefingStepMarks(session, resolvedSteps = []) {
  return (session?.briefing?.steps || []).map((step, index) => {
    const resolved = Array.isArray(resolvedSteps[index]) ? resolvedSteps[index] : [];
    const targetCount = briefingStepTargets(step).length;
    const availableCount = resolved.filter(item => item.status === 'available').length;
    return {
      stepId: step.id, number: index + 1, current: index === session.index, emphasis: briefingEmphasis(step),
      targetCount, availableCount, bounds: briefingBounds(resolved),
      status: targetCount && availableCount >= targetCount ? 'available' : availableCount ? 'partial' : 'missing',
    };
  });
}

// A minimap marker describes an actual, prepared input-evidence card, not the
// center of a step's union bounds. The caller must supply freshly resolved
// targets and filter each one through the current room/actor/presentation's
// successful evidence-read authorization before invoking this function.
// Recheck that authorization when an item is activated, too: this is display
// data, not an authorization receipt or permission to navigate.
export function briefingMinimapEvidence(session, resolvedSteps = [], context = {}) {
  const empty = () => ({ markers: [], items: [] });
  const id = value => typeof value === 'string' && value.trim().length > 0;
  const identityKeys = ['conversationId', 'runId', 'answerId'];
  if (!Array.isArray(session?.briefing?.steps)
      || !session.briefing.steps.every(step => step && typeof step === 'object' && !Array.isArray(step))
      || !validBriefing(session.briefing) || !Number.isInteger(session.index) || session.index < 0
      || session.index >= session.briefing.steps.length || !Array.isArray(session.references)
      || !Array.isArray(resolvedSteps) || context?.authorized !== true || context?.preparationCurrent !== true
      || !id(session.threadId) || context.activeThreadId !== session.threadId
      || !id(session.presentationId) || context.presentationId !== session.presentationId
      || context.briefingId !== session.briefing.id
      || identityKeys.some(key => !id(session.identity?.[key]) || context.identity?.[key] !== session.identity[key]
        || session.briefing[key] !== session.identity[key])) return empty();

  const candidates = [];
  for (let index = Math.max(0, session.index - 1); index <= Math.min(session.briefing.steps.length - 1, session.index + 1); index++) {
    const step = session.briefing.steps[index];
    const resolved = Array.isArray(resolvedSteps[index]) ? resolvedSteps[index] : [];
    for (const target of briefingStepTargets(step)) {
      // The production resolver retains the presented target object. Requiring
      // it prevents a result from another step or replaced briefing object
      // being substituted even when their source and range happen to match.
      const matches = resolved.filter(entry => entry?.target === target);
      if (matches.length !== 1) continue;
      const item = matches[0];
      if (item?.status !== 'available' || !id(target.sourceId)) continue;
      const reference = session.references.find(ref => ref?.sourceId === target.sourceId);
      if (!reference || !id(reference.hash) || (target.hash !== undefined && target.hash !== reference.hash)
          || item.reference?.sourceId !== reference.sourceId || item.reference?.hash !== reference.hash) continue;
      const range = target.range;
      if (range !== undefined && (!range || typeof range !== 'object' || Array.isArray(range)
          || range.startLine === null || range.endLine === null)) continue;
      let evidenceKey;
      try { evidenceKey = inputEvidenceKey({ ...reference, presentationRange: range }); }
      catch { continue; }
      const view = item.view, rect = view?.geometry;
      if (!id(view?.id) || view.sourceId !== reference.sourceId || view.hash !== reference.hash
          || view.evidenceKey !== evidenceKey || view.sourceMatches !== true || view.revisionMatches !== true
          || !finiteRect(rect) || !Number.isFinite(rect.x + rect.width) || !Number.isFinite(rect.y + rect.height)) continue;
      const geometry = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      candidates.push({ viewId: view.id, x, y, geometry, evidenceKey, stepId: step.id, stepNumber: index + 1,
        relativeStep: index - session.index, current: index === session.index, target, reference });
    }
  }

  // A single DOM card cannot simultaneously have different bindings or
  // geometries. If an inconsistent snapshot claims otherwise, omit it rather
  // than choosing a possibly stale location. Actual overlapping cards with
  // distinct IDs remain separate and can be grouped after screen projection.
  const byId = new Map();
  for (const candidate of candidates) {
    const prior = byId.get(candidate.viewId);
    if (!prior) byId.set(candidate.viewId, { first: candidate, conflict: false });
    else if (prior.first.evidenceKey !== candidate.evidenceKey
        || ['x', 'y', 'width', 'height'].some(key => prior.first.geometry[key] !== candidate.geometry[key])) prior.conflict = true;
  }
  const markers = [], items = [], markerById = new Map(), evidenceNumbers = new Map();
  for (const candidate of candidates) {
    if (byId.get(candidate.viewId).conflict) continue;
    const evidenceNumber = (evidenceNumbers.get(candidate.stepId) || 0) + 1;
    evidenceNumbers.set(candidate.stepId, evidenceNumber);
    const entry = { viewId: candidate.viewId, stepId: candidate.stepId, stepNumber: candidate.stepNumber,
      relativeStep: candidate.relativeStep, evidenceNumber, current: candidate.current,
      target: candidate.target, reference: candidate.reference };
    items.push(entry);
    let marker = markerById.get(candidate.viewId);
    if (!marker) {
      marker = { viewId: candidate.viewId, x: candidate.x, y: candidate.y, geometry: candidate.geometry, entries: [] };
      markerById.set(candidate.viewId, marker);
      markers.push(marker);
    }
    marker.entries.push(entry);
  }
  return { markers, items };
}

// CNV-07: is a Canvas rectangle ({x, y, width, height}) outside the visible
// part of the Canvas (viewport in Canvas coordinates: {left, top, right,
// bottom})? Returns null when any part is visible, else the way to it.
export function briefingOffscreenDirection(rect, viewport) {
  if (!finiteRect(rect) || !['left', 'top', 'right', 'bottom'].every(key => Number.isFinite(viewport?.[key]))
      || viewport.right <= viewport.left || viewport.bottom <= viewport.top) return null;
  const horizontal = rect.x + rect.width <= viewport.left ? 'left' : rect.x >= viewport.right ? 'right' : '';
  const vertical = rect.y + rect.height <= viewport.top ? 'up' : rect.y >= viewport.bottom ? 'down' : '';
  if (!horizontal && !vertical) return null;
  return [vertical, horizontal].filter(Boolean).join('-');
}
export const BRIEFING_OFFSCREEN_TEXT = Object.freeze({ left: '왼쪽', right: '오른쪽', up: '위쪽', down: '아래쪽',
  'up-left': '왼쪽 위', 'up-right': '오른쪽 위', 'down-left': '왼쪽 아래', 'down-right': '오른쪽 아래' });

// CNV-07: the Canvas areas of the previous, current and next step for the
// minimap (resolvedSteps[i] = resolveBriefingTargets(steps[i])). An area is
// the briefing's own Canvas place, not source evidence, so it needs no
// evidence-read receipt; the caller still checks that this presentation is
// the one on screen. viewport (optional) marks areas outside the screen.
export function briefingMinimapRegions(session, resolvedSteps = [], { viewport = null } = {}) {
  if (!validBriefing(session?.briefing) || !Number.isInteger(session.index) || session.index < 0
      || session.index >= session.briefing.steps.length || !Array.isArray(resolvedSteps)) return [];
  const regions = [];
  for (let index = Math.max(0, session.index - 1); index <= Math.min(session.briefing.steps.length - 1, session.index + 1); index++) {
    const step = session.briefing.steps[index], resolved = Array.isArray(resolvedSteps[index]) ? resolvedSteps[index] : [];
    let areaNumber = 0;
    for (const target of briefingStepTargets(step)) {
      const kind = briefingTargetKind(target);
      if (kind !== 'canvasRect' && kind !== 'annotationSet') continue;
      areaNumber++;
      const item = resolved.find(entry => entry?.target === target);
      if (item?.status !== 'available' || !finiteRect(item.region)) continue;
      const rect = { x: item.region.x, y: item.region.y, width: item.region.width, height: item.region.height };
      const offscreen = viewport ? briefingOffscreenDirection(rect, viewport) : null;
      regions.push({ stepId: step.id, stepNumber: index + 1, relativeStep: index - session.index, current: index === session.index,
        areaNumber, rect, label: (kind === 'annotationSet' ? briefingAnnotationLabel(target, item, areaNumber - 1) : briefingRegionLabel(target, areaNumber - 1)).name,
        ...(kind === 'annotationSet' ? { kind, annotationSetId: target.annotationSetId } : {}), offscreen });
    }
  }
  return regions;
}

// CHAT-05: the comment itself is saved first (POST /context/briefings/:id/comments
// with this body); the helper attaches the step's own evidence.
export function briefingCommentRequest(session, comment, clientRequestId) {
  const step = currentBriefingStep(session);
  const text = String(comment ?? '').trim();
  if (!step || !text) throw new Error('단계 의견을 입력해 주세요.');
  if (text.length > BRIEFING_COMMENT_MAX) throw new Error(`단계 의견은 ${BRIEFING_COMMENT_MAX}자까지 남길 수 있습니다.`);
  if (!commentUuid(clientRequestId)) throw new Error('의견 저장 요청 ID를 확인하지 못했습니다.');
  return { briefingId: session.briefing.id, body: { stepId: step.id, text, clientRequestId } };
}

const savedCommentFor = (saved, session, step) => saved && typeof saved.id === 'string' && !!saved.id
  && saved.briefingId === session.briefing.id && saved.stepId === step.id
  && Number.isSafeInteger(saved.seq) && saved.seq > 0 && typeof saved.text === 'string';

// With a saved comment the draft points at that record by number instead of
// copying the step text; without one it keeps the older inline form.
export function briefingCommentDraft(session, comment, resolved, saved = null) {
  const step = currentBriefingStep(session);
  const cleaned = String(comment ?? '').trim();
  if (!step || !cleaned) throw new Error('단계 의견을 입력해 주세요.');
  const title = session.briefing.title || '답변 브리핑';
  const contextSnapshotIds = [...new Set((resolved || []).filter(item => item.reference).map(item => item.reference.sourceId))];
  if (saved) {
    if (!savedCommentFor(saved, session, step)) throw new Error('저장된 단계 의견을 확인할 수 없습니다.');
    return {
      briefingId: session.briefing.id, stepId: step.id, commentId: saved.id, commentSeq: saved.seq,
      text: `[${title} · ${session.index + 1}단계 · 의견 #${saved.seq}]\n의견: ${saved.text}`,
      contextSnapshotIds,
    };
  }
  return {
    briefingId: session.briefing.id, stepId: step.id,
    text: `[${title} · ${session.index + 1}단계 · ${session.briefing.id}/${step.id}]\n${step.text}\n\n의견: ${cleaned}`,
    contextSnapshotIds,
  };
}

// A draft refers to each saved comment once, however often it is attached.
export function addBriefingCommentRef(refs = [], draft) {
  const list = (Array.isArray(refs) ? refs : []).map(copy);
  if (typeof draft?.commentId !== 'string' || list.some(ref => ref.commentId === draft.commentId)) return list;
  return [...list, { commentId: draft.commentId, commentSeq: draft.commentSeq, briefingId: draft.briefingId, stepId: draft.stepId }];
}

// CHAT-05: the reverse of attaching — one inserted block leaves the draft
// (with the blank line that joined it), the rest of the draft stays as typed.
// Text the person changed no longer matches and is left alone.
export function briefingDraftWithout(draft, inserted) {
  const text = typeof draft === 'string' ? draft : '';
  if (typeof inserted !== 'string' || !inserted || !text.includes(inserted)) return text;
  for (const block of [`\n\n${inserted}`, `${inserted}\n\n`, inserted]) {
    const at = text.indexOf(block);
    if (at >= 0) return text.slice(0, at) + text.slice(at + block.length);
  }
  return text;
}
export function removeBriefingCommentRef(refs = [], commentId) {
  return (Array.isArray(refs) ? refs : []).filter(ref => ref?.commentId !== commentId).map(copy);
}
// Pinned evidence stays in the draft only while a remaining comment's step
// points at it (the send path requires every pinned input to have one).
export function briefingInputsForRefs(inputs = [], refs = [], messages = []) {
  const needed = new Set();
  for (const ref of Array.isArray(refs) ? refs : []) {
    const answer = (Array.isArray(messages) ? messages : []).find(item => item?.role === 'assistant' && item.briefing?.id === ref?.briefingId);
    const step = answer?.briefing?.steps?.find(item => item?.id === ref.stepId);
    for (const target of briefingStepTargets(step)) if (target.sourceId) needed.add(target.sourceId);
  }
  return (Array.isArray(inputs) ? inputs : []).filter(reference => needed.has(reference?.sourceId)).map(copy);
}

// GET /context/briefings/:id/comments → comments of this briefing in number order.
export function normalizeBriefingComments(value, briefingId) {
  const list = Array.isArray(value?.comments) ? value.comments : Array.isArray(value) ? value : [];
  const seen = new Set();
  return list.filter(item => item && typeof item.id === 'string' && !seen.has(item.id) && item.briefingId === briefingId
      && typeof item.stepId === 'string' && Number.isSafeInteger(item.seq) && item.seq > 0
      && typeof item.text === 'string' && typeof item.resolved === 'boolean' && seen.add(item.id))
    .map(copy).sort((a, b) => a.seq - b.seq);
}

// Badges per step (open / resolved counts) as a list, never keyed by a step ID.
export function briefingCommentSummary(session, comments = []) {
  return (session?.briefing?.steps || []).map((step, index) => {
    const own = (comments || []).filter(item => item.stepId === step.id);
    return {
      stepId: step.id, number: index + 1,
      open: own.filter(item => !item.resolved).length, resolved: own.filter(item => item.resolved).length,
      latestSeq: own.length ? Math.max(...own.map(item => item.seq)) : null,
    };
  });
}

const commentUuid = value => typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
const commentSources = step => [...new Set(briefingStepTargets(step).map(target => target.sourceId).filter(Boolean))];
const sameSources = (a, b) => a.length === b.length && a.every(id => b.includes(id));
const commentFailure = () => new Error('저장된 의견의 원래 단계·대화 연결을 확인하지 못했습니다.');

// HTTP receipts are stricter than the legacy presentation-only normalizer.
// In particular an unavailable/malformed GET is never an empty comment list.
export function verifiedBriefingComment(value, session, request = null) {
  const briefing = session?.briefing;
  const index = briefing?.steps?.findIndex(step => step.id === value?.stepId);
  const step = index >= 0 ? briefing.steps[index] : null;
  if (!step || !commentUuid(value.id) || value.briefingId !== briefing.id || value.stepIndex !== index
      || !Number.isSafeInteger(value.seq) || value.seq < 1 || typeof value.text !== 'string' || !value.text.trim()
      || value.text.length > BRIEFING_COMMENT_MAX || typeof value.resolved !== 'boolean'
      || ['conversationId', 'runId', 'answerId'].some(key => !briefing[key] || value[key] !== briefing[key])
      || !Array.isArray(value.sourceIds) || new Set(value.sourceIds).size !== value.sourceIds.length
      || value.sourceIds.some(id => typeof id !== 'string' || !commentSources(step).includes(id))
      || value.clientRequestId !== undefined && !commentUuid(value.clientRequestId)
      || value.revision !== undefined && (!Number.isSafeInteger(value.revision) || value.revision < 1)) throw commentFailure();
  if (request && (value.clientRequestId !== request.clientRequestId || value.stepId !== request.stepId
      || !sameSources(value.sourceIds, request.sourceIds || commentSources(step)))) throw commentFailure();
  return copy(value);
}

export function verifiedBriefingComments(value, session) {
  if (value?.briefingId !== session?.briefing?.id || !Array.isArray(value.comments)) throw commentFailure();
  const ids = new Set(), numbers = new Set(), requests = new Set();
  return value.comments.map(item => {
    const row = verifiedBriefingComment(item, session);
    if (ids.has(row.id) || numbers.has(row.seq) || row.clientRequestId && requests.has(row.clientRequestId)) throw commentFailure();
    ids.add(row.id); numbers.add(row.seq); if (row.clientRequestId) requests.add(row.clientRequestId);
    return row;
  }).sort((a, b) => a.seq - b.seq);
}

// One record is retained by the bridge for this owner/conversation/step across
// presentation close/reopen. Late callbacks never edit it; a new GET reconciles
// the original request UUID. No text-based save recovery and no automatic POST retry.
export function createBriefingComments({ session, record, request, current, include, included, exclude = null, makeId, changed = () => {} }) {
  const origin = { briefing: copy(session.briefing), index: session.index }, step = currentBriefingStep(origin);
  const anchor = JSON.stringify([origin.briefing.id, origin.briefing.conversationId, origin.briefing.runId, origin.briefing.answerId, origin.index, step]);
  const unknownMessage = '이전 의견의 저장 여부를 확인하지 못했습니다. 같은 의견으로 저장을 다시 시도할 수 있습니다.';
  let disposed = false, reading = null, listState = 'idle', phase = record.attempt?.phase || 'idle';
  let message = phase === 'unknown' ? record.attempt.anchor === anchor ? unknownMessage : '이전 의견의 원래 단계·근거 연결을 확인하지 못해 다시 저장할 수 없습니다.'
    : phase === 'saved' ? `의견 #${record.attempt.receipt.seq}이 저장되어 있습니다.`
    : phase === 'failed' ? '이전 의견을 저장하지 못했습니다. 입력과 연결을 확인해 주세요.' : '';
  const live = () => !disposed && current();
  const notify = () => { if (live()) changed(view()); };
  // A higher revision is a rewrite of the same comment (same number, step,
  // request and evidence); a lower one is an older read and never wins. A list
  // read never drops a comment this window knows: one deleted elsewhere leaves
  // when the helper says so for it (BRIEFING_COMMENT_DELETED), or on reopen.
  const merge = rows => {
    const deleted = record.deletedIds ||= [];
    const combined = new Map((record.comments || []).map(row => [row.id, row]));
    for (const row of rows) {
      if (deleted.includes(row.id)) continue;
      const prior = combined.get(row.id);
      if (prior && (['seq', 'stepId', 'clientRequestId'].some(key => prior[key] !== row[key])
          || !sameSources(prior.sourceIds, row.sourceIds)
          || commentRevision(prior) === commentRevision(row) && prior.text !== row.text)) throw commentFailure();
      if (prior && commentRevision(prior) > commentRevision(row)) continue;
      combined.set(row.id, row);
    }
    record.comments = verifiedBriefingComments({ briefingId: origin.briefing.id, comments: [...combined.values()] }, origin);
  };
  const view = () => ({ phase, message, listState, clientRequestId: record.attempt?.body.clientRequestId || '', pending: record.attempt?.phase === 'saving',
    unconfirmed: record.attempt?.phase === 'unknown', text: record.text || '',
    originalText: record.attempt?.recoveryVisible && !record.attempt.receipt ? record.attempt.body.text : null,
    canRetry: record.attempt?.phase === 'unknown' && !record.attempt.retryBlocked && record.attempt.anchor === anchor,
    comments: (record.comments || []).filter(row => row.stepId === step.id).map(row => ({ ...copy(row),
      included: included(row), draftError: ownProp(record.draftErrors, row.id) ? record.draftErrors[row.id] : null,
      ...(ownProp(record.resolving, row.id) && record.resolving[row.id] ? { stateBusy: true } : {}),
      ...(ownProp(record.changing, row.id) && record.changing[row.id] ? { changeBusy: record.changing[row.id] } : {}),
      ...(ownProp(record.stateErrors, row.id) && record.stateErrors[row.id] ? { stateError: record.stateErrors[row.id] } : {}) })),
    canDiscard: record.attempt?.phase !== 'saving' && (!!String(record.text || '').trim() || ['unknown', 'failed'].includes(record.attempt?.phase)) });
  // Only the resolved state of a saved comment may change (the helper keeps
  // its text and anchor). The row changes after the helper's own receipt for
  // this same comment, never optimistically.
  const setResolved = async (id, resolved) => {
    if (!live() || typeof resolved !== 'boolean') return false;
    const row = record.comments?.find(item => item.id === id && item.stepId === step.id);
    if (!row || (ownProp(record.resolving, id) && record.resolving[id]) || (ownProp(record.changing, id) && record.changing[id])) return false;
    (record.resolving ||= nullDict())[id] = true;
    if (record.stateErrors) delete record.stateErrors[id];
    notify();
    try {
      const response = await request('POST', { resolved }, id);
      if (!live()) return false;
      const saved = verifiedBriefingComment(response?.comment, origin);
      if (saved.id !== id || saved.resolved !== resolved) throw commentFailure();
      merge([saved]);
      return true;
    } catch (error) {
      if (!live()) return false;
      if (error?.code === 'BRIEFING_COMMENT_DELETED') { forget(id); phase = 'idle'; message = `의견 #${row.seq}은 이미 삭제되었습니다.`; return false; }
      (record.stateErrors ||= nullDict())[id] = resolved ? '해결됨으로 바꾸지 못했습니다. 다시 시도해 주세요.' : '다시 열지 못했습니다. 다시 시도해 주세요.';
      return false;
    } finally { if (record.resolving) delete record.resolving[id]; notify(); }
  };
  const attach = id => {
    if (!live()) return false;
    const row = record.comments?.find(item => item.id === id && item.stepId === step.id);
    if (!row) return false;
    try {
      verifiedBriefingComment(row, origin);
      if (!included(row)) include(row, origin);
      record.draftErrors ||= nullDict(); delete record.draftErrors[id];
      phase = record.attempt?.phase === 'unknown' ? 'unknown' : 'included';
      message = `의견 #${row.seq}을 대화 초안에 포함했습니다. 아직 전송하지 않았습니다.`
        + (phase === 'unknown' ? ' 별도 저장 요청의 저장 여부는 아직 미확정입니다.' : '');
      notify(); return true;
    } catch (error) {
      if (!live()) return false;
      record.draftErrors ||= nullDict(); record.draftErrors[id] = `#${row.seq} 저장됐지만 초안에 넣지 못함`;
      phase = record.attempt?.phase === 'unknown' ? 'unknown' : 'saved';
      message = `${record.draftErrors[id]}. ${error?.message || ''}` + (phase === 'unknown' ? ' 별도 저장 요청의 저장 여부는 아직 미확정입니다.' : '');
      notify(); return false;
    }
  };
  const refresh = () => {
    if (!live()) return Promise.resolve(false);
    if (reading) return reading;
    listState = 'loading'; notify();
    reading = (async () => {
      try {
        const response = await request('GET');
        if (!live()) return false;
        const rows = verifiedBriefingComments(response, origin);
        const attempt = record.attempt;
        const saved = attempt && rows.find(row => row.clientRequestId === attempt.body.clientRequestId);
        if (saved) verifiedBriefingComment(saved, origin, attempt.body);
        merge(rows); listState = 'ready';
        if (saved && attempt.phase === 'unknown') {
          attempt.phase = 'saved'; attempt.receipt = saved; attempt.recovered = true;
          phase = 'saved'; message = `의견 #${saved.seq} 저장을 확인했습니다. 아래에서 대화 초안에 포함할 수 있습니다.`;
        } else if (attempt?.phase === 'unknown') {
          phase = 'unknown'; message = unknownMessage;
        }
        notify(); return true;
      } catch (error) {
        if (!live()) return false;
        listState = 'failed'; notify(); return false;
      } finally { reading = null; }
    })();
    return reading;
  };
  const postAttempt = async (attempt, recoveryOnly) => {
    // Replay the captured wire body, including absence of optional sourceIds.
    // Never rebuild it from the edited input, current target, or a new UUID.
    const body = copy(attempt.body);
    attempt.phase = 'saving'; phase = 'saving';
    message = recoveryOnly ? '이전 의견의 저장을 다시 시도하고 있습니다.' : '의견을 저장하고 있습니다.'; notify();
    try {
      const response = await request('POST', body);
      if (!live()) return false;
      const saved = verifiedBriefingComment(response?.comment, origin, body);
      merge([saved]); attempt.receipt = saved; attempt.phase = 'saved';
      if (recoveryOnly) {
        attempt.recovered = true; phase = 'saved';
        message = `의견 #${saved.seq} 저장을 확인했습니다. 아래 의견 행에서 대화 초안에 포함할 수 있습니다.`;
        notify(); return true;
      }
      return attach(saved.id);
    } catch (error) {
      if (!live()) return false;
      // A rejected validation/authority request did not save; a lost response,
      // timeout, 5xx or invalid success receipt may have committed already.
      const rejected = [400, 401, 404, 405, 413].includes(error?.status)
        || ['INVALID_BRIEFING_COMMENT', 'BRIEFING_STEP_UNKNOWN', 'BRIEFING_COMMENT_LIMIT', 'BRIEFING_COMMENT_CONFLICT', 'BRIEFING_COMMENT_DELETED',
          'CONTEXT_THREAD_REQUIRED', 'CONTEXT_THREAD_MISMATCH', 'CONTEXT_TOOL_UNSUPPORTED', 'NATIVE_BINDING_MISMATCH', 'NATIVE_ACCOUNT_MISMATCH',
          'NATIVE_ACCOUNT_UNVERIFIED', 'ENGINE_PROFILE_MISMATCH', 'IDENTITY_REQUIRED'].includes(error?.code);
      attempt.phase = rejected ? 'failed' : 'unknown'; phase = attempt.phase;
      if (!rejected) attempt.recoveryVisible = true;
      // A conflicting/unauthorized original operation cannot be retried under
      // a fresh key by this action, nor silently reinterpreted as a new save.
      attempt.retryBlocked = rejected;
      message = rejected ? `의견 저장 요청이 거절되었습니다. ${error?.message || ''}` : unknownMessage;
      notify();
      if (!rejected) await refresh();
      return false;
    }
  };
  const retry = async () => {
    if (!live()) return false;
    const attempt = record.attempt;
    if (!attempt || attempt.phase !== 'unknown' || attempt.retryBlocked) return false;
    if (attempt.anchor !== anchor) {
      phase = 'unknown'; message = '이전 의견의 원래 단계·근거 연결을 확인하지 못해 다시 저장하지 않았습니다.'; notify(); return false;
    }
    return postAttempt(attempt, true);
  };
  const submit = async text => {
    if (!live()) return false;
    if (record.attempt?.phase === 'saving') return false;
    if (record.attempt?.phase === 'unknown') { await refresh(); return false; }
    let body;
    const prior = record.attempt;
    const cleaned = String(text ?? '').trim();
    const sameAttempt = prior?.body.text === cleaned && prior.editRevision === (record.editRevision || 0);
    if (sameAttempt && (prior.recovered || prior.retryBlocked)) {
      phase = prior.phase;
      message = prior.receipt ? `의견 #${prior.receipt.seq}은 저장되어 있습니다. 아래 의견 행에서 대화 초안에 포함해 주세요.`
        : '이전 저장 요청은 거절되었습니다. 입력과 원래 대화 연결을 확인해 주세요.';
      notify(); return false;
    }
    try { body = briefingCommentRequest(origin, text, sameAttempt ? prior.body.clientRequestId : cleaned && cleaned.length <= BRIEFING_COMMENT_MAX ? makeId() : null).body; }
    catch (error) { phase = 'failed'; message = error.message; notify(); return false; }
    if (sameAttempt && prior.receipt) return attach(prior.receipt.id);
    const attempt = record.attempt = { body: copy(body), anchor, editRevision: record.editRevision || 0, phase: 'saving' };
    return postAttempt(attempt, false);
  };
  // Rewrite / delete one saved comment of this step. Like resolve, the row
  // changes only after the helper's own receipt for this comment. A comment
  // already put in the Chat draft is taken back out first (its old text would
  // otherwise be sent); nothing is sent or re-added automatically.
  const change = async (id, kind, payload) => {
    if (!live()) return false;
    const row = record.comments?.find(item => item.id === id && item.stepId === step.id);
    if (!row || (ownProp(record.resolving, id) && record.resolving[id]) || (ownProp(record.changing, id) && record.changing[id])) return false;
    (record.changing ||= nullDict())[id] = kind;
    if (record.stateErrors) delete record.stateErrors[id];
    notify();
    let refreshAfter = false;
    try {
      const response = await request('POST', { ...payload, revision: commentRevision(row) }, id, kind);
      if (!live()) return false;
      const wasIncluded = (() => { try { return included(row); } catch { return false; } })();
      if (kind === 'edit') {
        const saved = verifiedBriefingComment(response?.comment, origin);
        if (saved.id !== id || commentRevision(saved) < commentRevision(row)) throw commentFailure();
        merge([saved]);
      } else {
        const receipt = response?.deleted;
        if (receipt?.id !== id || receipt.deleted !== true || receipt.briefingId !== origin.briefing.id || receipt.seq !== row.seq) throw commentFailure();
        forget(id);
      }
      let excluded = false;
      if (wasIncluded && typeof exclude === 'function') { try { excluded = exclude(row, origin) !== false; } catch {} }
      phase = 'idle';
      message = kind === 'edit'
        ? `의견 #${row.seq}을 고쳤습니다.` + (wasIncluded ? excluded ? ' 대화 초안의 수정 전 의견은 뺐습니다. 다시 포함할 수 있습니다.' : ' 대화 초안에는 수정 전 의견이 남아 있습니다.' : '')
        : `의견 #${row.seq}을 삭제했습니다.` + (wasIncluded ? excluded ? ' 대화 초안에서도 뺐습니다.' : ' 대화 초안에는 아직 남아 있습니다.' : '');
      return true;
    } catch (error) {
      if (!live()) return false;
      // Deleted elsewhere: the row leaves (a delete has nothing left to do).
      if (error?.code === 'BRIEFING_COMMENT_DELETED') { forget(id); phase = 'idle'; message = `의견 #${row.seq}은 이미 삭제되었습니다.`; return kind === 'delete'; }
      refreshAfter = error?.code === 'BRIEFING_COMMENT_CONFLICT';
      (record.stateErrors ||= nullDict())[id] = error?.code === 'BRIEFING_COMMENT_CONFLICT'
        ? '다른 곳에서 먼저 바뀌었습니다. 저장된 의견을 다시 확인해 주세요.'
        : kind === 'edit' ? '의견을 고치지 못했습니다. 다시 시도해 주세요.' : '의견을 삭제하지 못했습니다. 다시 시도해 주세요.';
      return false;
    } finally {
      if (record.changing) delete record.changing[id];
      notify();
      if (refreshAfter && live()) void refresh();
    }
  };
  const forget = id => {
    record.comments = (record.comments || []).filter(row => row.id !== id);
    (record.deletedIds ||= []).push(id);
    if (record.draftErrors) delete record.draftErrors[id];
  };
  const editComment = (id, text) => {
    const row = record.comments?.find(item => item.id === id && item.stepId === step.id);
    if (!row) return Promise.resolve(false);
    const cleaned = String(text ?? '').trim();
    if (!cleaned || cleaned.length > BRIEFING_COMMENT_MAX) {
      if (live()) { (record.stateErrors ||= nullDict())[id] = !cleaned ? '고친 의견을 입력해 주세요.' : `단계 의견은 ${BRIEFING_COMMENT_MAX}자까지 남길 수 있습니다.`; notify(); }
      return Promise.resolve(false);
    }
    if (row.text === cleaned) return Promise.resolve(true);
    return change(id, 'edit', { text: cleaned });
  };
  // Take a comment already put in the Chat draft back out (draft only; the
  // saved comment stays).
  const excludeRow = id => {
    if (!live() || typeof exclude !== 'function') return false;
    const row = record.comments?.find(item => item.id === id && item.stepId === step.id);
    if (!row || !included(row)) return false;
    let done = false;
    try { done = exclude(row, origin) !== false; } catch {}
    phase = 'idle';
    message = done ? `의견 #${row.seq}을 대화 초안에서 뺐습니다. 저장된 의견은 그대로입니다.` : `의견 #${row.seq}을 대화 초안에서 빼지 못했습니다. 초안을 직접 확인해 주세요.`;
    notify(); return done;
  };
  // Throw away the comment being written (and an unconfirmed or refused save
  // attempt). Never while a save is in flight; never touches saved comments.
  const discardDraft = () => {
    if (!live() || record.attempt?.phase === 'saving') return false;
    const unconfirmed = record.attempt?.phase === 'unknown';
    if (!String(record.text || '').trim() && !['unknown', 'failed'].includes(record.attempt?.phase)) return false;
    record.text = ''; record.editRevision = (record.editRevision || 0) + 1;
    if (['unknown', 'failed'].includes(record.attempt?.phase)) record.attempt = null;
    phase = 'idle';
    message = unconfirmed ? '저장 여부를 확인하지 못한 의견을 버렸습니다. 이미 저장되었다면 저장된 의견 목록에 다시 나타납니다.' : '쓰던 의견을 버렸습니다.';
    notify(); return true;
  };
  return { view, refresh, submit, retry, include: attach, setResolved, notify,
    editComment, deleteComment: id => change(id, 'delete', {}), discardDraft, exclude: excludeRow,
    edit(text) { if (live() && record.text !== String(text)) { record.text = String(text); record.editRevision = (record.editRevision || 0) + 1; } },
    dispose() { if (disposed) return; disposed = true; if (record.attempt?.phase === 'saving') { record.attempt.phase = 'unknown'; record.attempt.recoveryVisible = true; } },
  };
}
