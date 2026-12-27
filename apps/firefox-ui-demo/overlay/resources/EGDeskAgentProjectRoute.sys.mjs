// Which entrusted project a message belongs to (flag EGDESK_AGENT_PROJECTS, design 3.3).
// Pure string matching and room selection only: no decision model, no DOM, no storage.

export const AGENT_PROJECT_ROUTE_TEXT = Object.freeze({
  sendingTo: title => `${title} 일로 보내요`,
  sendingToEach: titles => `${titles.join(', ')} 일로 각각 보내요`,
  sendingNone: '프로젝트 없이 보내요',
  change: '바꾸기',
  askTitle: '어느 프로젝트 일로 보낼까요?',
  withoutProject: '프로젝트 없이',
  withoutProjectNote: '폴더 없이 말만 나눠요',
  noFolder: '폴더 없음',
  busyProject: '그 프로젝트에서 답변을 작성 중입니다. 끝난 뒤 다시 보내 주세요.',
  withdrawnLine: title => `거둔 프로젝트입니다: ${title}`,
  withdrawnBlock: title => `거둔 프로젝트(${title})에는 새로 보낼 수 없습니다. 프로젝트 맡기기에서 다시 맡기거나 다른 프로젝트를 골라 주세요.`,
  eachEnd: '일로 각각 보내요',
  leaveOut: title => `${title}에는 보내지 않기`,
  putBack: '다시 넣기',
  stopTitle: '어느 일을 멈출까요?',
  stopOne: title => `${title} 멈추기`,
  stopBoth: '둘 다',
  stopAll: '모두 멈추기',
  stopNone: '닫기',
  stopIdle: titles => `지금 하고 있는 일이 없는 프로젝트입니다: ${titles.join(', ')}`,
});

const together = value => String(value ?? '').normalize('NFC');
const cleanTitle = value => together(value).replace(/\s+/g, ' ').trim();

// Words too general to stand alone as a partial match for a project title.
const GENERIC_TOKENS = new Set([
  '프로젝트', '폴더', '파일', '업무', '작업', '문서', '자료',
  'project', 'folder', 'file', 'work', 'task',
]);
const PURE_DATE_OR_NUMBER = /^\d+(?:년|월|일|차|호|기|분기|주|개|건)?$/;

// Korean particles, copulas, and common office compound suffixes allowed immediately after a Hangul project name.
const KO_RIGHT_SUFFIX = new RegExp(
  '^(?:'
  + '에서는|에서도|에서부터|에서까지|으로만|으로는|으로도|으로부터|에게는|에게도|한테는|한테도|'
  + '이랑은|이랑도|랑은|랑도|와는|와도|과는|과도|하고는|하고도|하고만|에는|에도|로는|로도|만은|만도|부터는|부터도|까지는|까지도|처럼은|보다는|밖에는|말고는|'
  + '쪽에서|쪽으로|쪽이야|쪽이에요|쪽입니다|쪽야|쪽요|쪽은|쪽이|쪽을|쪽의|'
  + '건에서|건으로|건이야|건이에요|건입니다|건인데|건인데요|건야|건요|건은|건이|건을|건의|'
  + '거에서|거로|거야|거예요|거입니다|거인데|거인데요|거는|거가|거를|'
  + '꺼야|꺼예요|꺼는|꺼가|꺼를|'
  + '일에서|일로|일이야|일이에요|일입니다|일은|일이|일을|일의|'
  + '인데|인데요|인지|인가|이야|이에요|예요|입니다|이지|이요|'
  + '으로|에서|에게|한테|이랑|하고|부터|까지|처럼|보다|마다|밖에|조차|마저|이나|'
  + '은|는|이|가|을|를|의|에|께|로|와|과|랑|도|만|나|야|요|지|쪽|건|거|꺼|'
  + '표|서|안|도|비|금|일|별|목록|내역|자료|문서|파일|폴더|일정|견적|발주|단가|계약|담당|업체|현장|작업|공사'
  + ')(?=$|[^가-힣a-z0-9])'
);

const isLatinOrDigit = ch => /[a-z0-9_]/.test(ch);
const isHangul = ch => /[가-힣]/.test(ch);
const isWordChar = ch => /[가-힣a-z0-9]/.test(ch);

function leftBoundaryOk(text, start, term) {
  if (start <= 0) return true;
  const prev = text[start - 1];
  if (isLatinOrDigit(term[0])) return !isLatinOrDigit(prev);
  return !isWordChar(prev);
}

function rightBoundaryOk(text, end, term) {
  if (end >= text.length) return true;
  const after = text.slice(end);
  const next = after[0];
  if (isLatinOrDigit(term[term.length - 1])) return !isLatinOrDigit(next);
  if (isHangul(term[term.length - 1])) {
    if (!isWordChar(next)) return true;
    return KO_RIGHT_SUFFIX.test(after);
  }
  return !isWordChar(next);
}

function termsForProject(project) {
  const title = cleanTitle(project?.title);
  if (!title) return [];
  const low = title.toLowerCase();
  const seen = new Set();
  const out = [];
  const add = (term, kind) => {
    if (!term || seen.has(term)) return;
    seen.add(term);
    out.push({ term, kind });
  };

  add(low, 'full');
  const compact = low.replace(/\s+/g, '');
  if (compact.length >= 2 && compact !== low) add(compact, 'full');

  const tokens = low.split(/[\s·•/|,:;()[\]{}]+/).filter(Boolean);
  // Consecutive multi-word subphrases (for 3+ word titles).
  for (let len = tokens.length - 1; len >= 2; len -= 1) {
    for (let i = 0; i + len <= tokens.length; i += 1) {
      const sub = tokens.slice(i, i + len).join(' ');
      if (sub.length >= 2) add(sub, 'phrase');
    }
  }
  // Distinctive single tokens.
  for (const tok of tokens) {
    if (tok.length < 2) continue;
    if (GENERIC_TOKENS.has(tok) || PURE_DATE_OR_NUMBER.test(tok)) continue;
    add(tok, 'token');
  }
  return out;
}

function findHitsInNormalized(norm, entrusted) {
  const hits = [];
  for (let index = 0; index < entrusted.length; index += 1) {
    const project = entrusted[index];
    for (const { term, kind } of termsForProject(project)) {
      let from = 0;
      while (from <= norm.length - term.length) {
        const at = norm.indexOf(term, from);
        if (at < 0) break;
        const end = at + term.length;
        if (leftBoundaryOk(norm, at, term) && rightBoundaryOk(norm, end, term)) {
          hits.push({ project, index, start: at, end, kind, term });
        }
        from = at + 1;
      }
    }
  }
  if (!hits.length) return [];

  // Remove any hit strictly covered by a longer hit (e.g. "하늘테크 제어반" subsumes "하늘테크").
  const kept = hits.filter(hit => !hits.some(other =>
    other.start <= hit.start && other.end >= hit.end && (other.end - other.start) > (hit.end - hit.start)
  ));
  return kept;
}

function clusterHits(hits) {
  if (!hits.length) return [];
  const sorted = [...hits].sort((a, b) => a.start - b.start || b.end - a.end || a.index - b.index);
  const clusters = [];
  for (const hit of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && hit.start < last.end) {
      if (hit.end > last.end) last.end = hit.end;
      last.hits.push(hit);
    } else {
      clusters.push({ start: hit.start, end: hit.end, hits: [hit] });
    }
  }
  for (const cluster of clusters) {
    const byId = new Map();
    for (const hit of cluster.hits) {
      if (!byId.has(hit.project.projectId)) byId.set(hit.project.projectId, hit);
    }
    cluster.projects = [...byId.values()].sort((a, b) => a.index - b.index).map(h => h.project);
  }
  return clusters;
}

/**
 * Pure string match of entrusted project names in user text.
 * Returns { kind: 'none' | 'one' | 'ambiguous' | 'multiple', projects, clusters }.
 * - 'ambiguous': a single shared word/span matched 2+ projects (e.g. "하늘테크" in "하늘테크 제어반", "하늘테크 배선").
 * - 'multiple': two or more distinct spans referenced different projects (e.g. "하늘테크랑 바다산업").
 */
export function matchProjectsInText(text, entrusted = []) {
  const list = Array.isArray(entrusted) ? entrusted.filter(Boolean) : [];
  const norm = together(text).toLowerCase();
  if (!norm.trim() || !list.length) return { kind: 'none', projects: [], clusters: [] };

  const hits = findHitsInNormalized(norm, list);
  if (!hits.length) return { kind: 'none', projects: [], clusters: [] };

  const clusters = clusterHits(hits);
  const byId = new Map();
  for (const cluster of clusters) {
    for (const hit of cluster.hits) {
      if (!byId.has(hit.project.projectId)) byId.set(hit.project.projectId, hit);
    }
  }
  const projects = [...byId.values()].sort((a, b) => a.index - b.index).map(h => h.project);
  if (projects.length === 1) return { kind: 'one', projects, clusters };

  const sig = arr => arr.map(p => p.projectId).join('\0');
  const firstSig = sig(clusters[0].projects);
  const allSameClusterSet = clusters[0].projects.length > 1 && clusters.every(c => sig(c.projects) === firstSig);
  return { kind: allSameClusterSet ? 'ambiguous' : 'multiple', projects, clusters };
}

// Verbal correction cues ("그거 말고 하늘테크", "이건 바다산업 건이야", "하늘테크로 다시 물어봐").
const CONTRAST_CUE = /^(?:그거\s*말고|그것\s*말고|그게\s*아니라|그거\s*아니고|그거\s*아니야|저거\s*말고|방금\s*(?:거|건|말|질문|것)\s*말고|앞에\s*(?:거|건|말)\s*말고|아니(?:요|야|라|고)?|말고)(?=$|[\s,.:;!?])/;
const POINTING_CUE = /^(?:이건|이거|이것은|이것이|이것|방금\s*(?:보낸\s*)?(?:건|거|것|말|질문)|아까\s*(?:건|거|것|말|질문)|바로\s*앞(?:에|의)?\s*(?:건|거|말|질문))(?=$|[\s,.:;!?])/;
const REASK_NONE_RE = /^(?:(?:그거\s*말고|그것\s*말고|그게\s*아니라|그거\s*아니고|그거\s*아니야|저거\s*말고|방금\s*(?:거|건|말|질문|것)\s*말고|앞에\s*(?:거|건|말)\s*말고|아니(?:요|야|라|고)?|말고|이건|이거|방금\s*(?:건|거|말)|아까\s*(?:건|거|말))\s*,?\s*)?프로젝트\s*없이(?:\s*(?:해\s*줘|해\s*주세요|해주세요|해줘|다시|다시\s*(?:해\s*줘|해\s*주세요|물어봐|물어봐\s*줘|보내\s*줘)|보내\s*줘|보내\s*주세요|보내|물어봐))?$/;
const EXPLICIT_CORRECTION_SUFFIX = /(?:건이야|건이에요|건입니다|거야|거예요|거입니다|꺼야|꺼예요|쪽이야|쪽이에요|쪽입니다|일이야|일이에요|일입니다|(?:으)?로\s*(?:다시|바꿔|물어봐)|에서\s*다시)/;
const ALLOWED_FILLER_TOKEN = /^(?:에서는|에서도|으로는|으로도|쪽에서|쪽으로|쪽이야|쪽이에요|쪽입니다|쪽야|쪽요|쪽은|쪽이|쪽을|쪽의|쪽|건에서|건으로|건이야|건이에요|건입니다|건야|건요|건은|건이|건을|건의|건|거에서|거로|거야|거예요|거입니다|거는|거가|거를|거|꺼야|꺼예요|꺼|일에서|일로|일이야|일이에요|일입니다|일은|일이|일을|일의|일|프로젝트|이야|이에요|예요|입니다|이요|야|요|으로|로|에서|에|은|는|이|가|을|를|의|도|만|다시|바꿔서|바꿔|물어봐주세요|물어봐줘|물어봐|보내주세요|보내줘|보내|확인해주세요|확인해줘|확인해|알려주세요|알려줘|알려|해주세요|해줘|해|줘|주세요|부탁해요|부탁해)$/;

/**
 * Detects a verbal project correction ("그거 말고 하늘테크", "이건 바다산업 건이야") when there is a previous user message.
 * Returns null if this is not a pure correction, or:
 * - { kind: 'reask', project, contrast, previousText, previousThreadId, previousMessageId }
 * - { kind: 'reask-none', contrast, previousText, previousThreadId, previousMessageId }
 * - { kind: 'reask-choose', candidates, contrast, previousText, previousThreadId, previousMessageId }
 */
export function detectProjectCorrection(text, entrusted = [], { lastUserMessage = null, previousProjectId = null } = {}) {
  const prevText = together(lastUserMessage?.text).trim();
  if (!prevText) return null;
  const raw = together(text).trim().replace(/[.?!~…]+$/g, '').trim();
  if (!raw) return null;

  const base = {
    previousText: prevText,
    previousThreadId: lastUserMessage.threadId ?? null,
    previousMessageId: lastUserMessage.messageId ?? null,
  };

  if (REASK_NONE_RE.test(raw)) {
    const prevPid = lastUserMessage.projectId ?? previousProjectId ?? null;
    if (prevPid === null) return null;
    const contrast = CONTRAST_CUE.test(raw);
    return { kind: 'reask-none', contrast, ...base };
  }

  const list = Array.isArray(entrusted) ? entrusted.filter(Boolean) : [];
  if (!list.length) return null;

  const norm = raw.toLowerCase();
  const contrastMatch = CONTRAST_CUE.exec(norm);
  const pointingMatch = contrastMatch ? null : POINTING_CUE.exec(norm);
  const cueLen = contrastMatch ? contrastMatch[0].length : pointingMatch ? pointingMatch[0].length : 0;
  const contrast = Boolean(contrastMatch);
  const pointing = Boolean(pointingMatch);

  const match = matchProjectsInText(raw, list);
  if (match.kind === 'none') return null;

  // Check if any cluster overlaps the cue prefix; only strip the portion before the first cluster.
  const firstStart = match.clusters[0].start;
  const effectiveCueLen = cueLen <= firstStart ? cueLen : 0;
  const hasCue = effectiveCueLen > 0;

  // Build remainder outside cue + matched spans.
  const pieces = [];
  let cursor = effectiveCueLen;
  for (const cluster of match.clusters) {
    if (cluster.start > cursor) pieces.push(norm.slice(cursor, cluster.start));
    cursor = Math.max(cursor, cluster.end);
  }
  if (cursor < norm.length) pieces.push(norm.slice(cursor));

  const joinedTail = pieces.join(' ');
  const hasExplicitSuffix = EXPLICIT_CORRECTION_SUFFIX.test(joinedTail);
  if (!hasCue && !hasExplicitSuffix) return null;

  const leftover = pieces
    .join(' ')
    .replace(/[,.:;!?~…'"()]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .filter(tok => !ALLOWED_FILLER_TOKEN.test(tok));

  if (leftover.length > 0) return null;

  const prevPid = lastUserMessage.projectId ?? previousProjectId ?? null;
  let candidates = match.projects;
  if (contrast && match.kind === 'ambiguous' && prevPid) {
    const narrowed = candidates.filter(p => p.projectId !== prevPid);
    if (narrowed.length) candidates = narrowed;
  }

  if (candidates.length === 1) {
    const target = candidates[0];
    if (prevPid && target.projectId === prevPid) return null;
    return { kind: 'reask', project: target, contrast, ...base };
  }
  return { kind: 'reask-choose', candidates, contrast, ...base };
}

function matchAttachedCards(attachedCards, entrusted) {
  if (!Array.isArray(attachedCards) || !attachedCards.length || !entrusted.length) return [];
  const matched = new Map();
  for (const card of attachedCards) {
    if (!card || typeof card !== 'object') continue;
    for (let index = 0; index < entrusted.length; index += 1) {
      const p = entrusted[index];
      const byProject = Boolean(card.projectId && p.projectId === card.projectId);
      const byBoard = Boolean(card.boardId && Array.isArray(p.boardIds) && p.boardIds.includes(card.boardId));
      if ((byProject || byBoard) && !matched.has(p.projectId)) matched.set(p.projectId, { project: p, index });
    }
  }
  return [...matched.values()].sort((a, b) => a.index - b.index).map(item => item.project);
}

function findWithdrawnInText(text, entrustedList, withdrawnList) {
  if (!withdrawnList.length) return [];
  const norm = together(text).toLowerCase();
  if (!norm.trim()) return [];
  const combined = [
    ...entrustedList.map(p => ({ ...p, _withdrawn: false })),
    ...withdrawnList.map(p => ({ ...p, _withdrawn: true })),
  ];
  const hits = findHitsInNormalized(norm, combined);
  if (!hits.length) return [];
  const clusters = clusterHits(hits);
  const found = new Map();
  for (const cluster of clusters) {
    if (cluster.hits.some(h => !h.project._withdrawn)) continue;
    for (const hit of cluster.hits) {
      if (hit.project._withdrawn && !found.has(hit.project.projectId)) {
        const clean = withdrawnList.find(w => w.projectId === hit.project.projectId);
        if (clean) found.set(clean.projectId, clean);
      }
    }
  }
  return [...found.values()];
}

// A name the person sets aside, or only points at, in the words themselves ("하늘테크 말고 바다산업", "하늘테크처럼 바다산업도"): what stands between it and the next name, shortly after the last one, or right before it.
const SET_ASIDE_AFTER = /말고|빼고|빼놓고|제외|아니라|아니고|아닌|대신|두고|그만(?!큼)|멈추|멈춰|중지|취소|보류|미루|미뤄|됐고|건너뛰|필요\s*없|안\s*해도|하지\s*(?:마|말)|나중에\s*(?:하|할|해|처리)|^처럼|참고/;
const LEFT_OUT = /말고|빼고|빼놓고|제외/; // these also from the far end of the sentence
const SET_ASIDE_BEFORE = /(?:^|[^a-z])(?:not|don['’]?t|never|except|excluding|exclude|without|skip|ignore|instead of|other than|rather than)(?:\s+(?:for|the|to|do|touch|send|use|change|with|about|anything)){0,3}\s+$/;
function setAsideInText(text, clusters) {
  const norm = together(text).toLowerCase();
  return clusters.some((cluster, i) => {
    const next = clusters[i + 1], after = norm.slice(cluster.end, next?.start).split(/[.!?;\n]/)[0];
    return SET_ASIDE_AFTER.test(next ? after : after.slice(0, 16)) || (next ? /처럼/ : LEFT_OUT).test(after) || SET_ASIDE_BEFORE.test(norm.slice(0, cluster.start));
  });
}

/**
 * The projects a message with several names goes to (flag EGDESK_AGENT_MULTI_SEARCH), or null when that has to be asked.
 * A word two projects share stands for the one also said in full, else for the one talked about before; the person sees the line and can take a project out before sending.
 */
function severalProjects({ projects, clusters }, text, previousProjectId) {
  if (setAsideInText(text, clusters)) return null;
  const named = clusters.map(cluster => cluster.projects.map(p => p.projectId));
  const chosen = new Set(named.filter(ids => ids.length === 1).flat());
  for (const ids of named) {
    if (ids.some(id => chosen.has(id))) continue;
    if (!ids.includes(previousProjectId)) return null;
    chosen.add(previousProjectId);
  }
  return projects.filter(p => chosen.has(p.projectId));
}

/**
 * Resolves which entrusted project a composer message targets (design 3.3, steps 1–6).
 * Banner (`showLine: true`) shows ONLY when resolved from manual choice (step 1), typed text (step 3), or an attached card (step 4),
 * or when typed text or the preceding conversation (`previousProjectId`) targets a project withdrawn from this Agent
 * (blocked so it never silently routes into another remaining project).
 * multiEnabled (flag EGDESK_AGENT_MULTI_SEARCH, design 3.6): several names in the text answer status 'multi' with `projects`, each of which gets the message in its own room; excludedProjectIds: the ones the person took out of
 * that line (`excludedProjects`). One that is left is an ordinary 'resolved'. Without it several names are a question ('choose'), as before.
 */
export function resolveAgentMessageProject({
  entrusted = [],
  withdrawn = [],
  manualChoice = null,
  replyProjectId = null,
  replyProjectTitle = '',
  text = '',
  attachedCards = [],
  previousProjectId = null,
  lastUserMessage = null,
  multiEnabled = false,
  excludedProjectIds = [],
} = {}) {
  const list = Array.isArray(entrusted)
    ? entrusted.filter(Boolean).map(p => ({ ...p, title: cleanTitle(p.title) }))
    : [];
  const entrustedIds = new Set(list.map(p => p.projectId));
  const withdrawnList = Array.isArray(withdrawn)
    ? withdrawn.filter(p => p && !entrustedIds.has(p.projectId)).map(p => ({ ...p, title: cleanTitle(p.title) }))
    : [];
  const byId = id => (id ? list.find(p => p.projectId === id) || null : null);
  const withdrawnById = id => (id ? withdrawnList.find(p => p.projectId === id) || null : null);
  const withdrawnResult = matched => {
    const primary = matched[0];
    return {
      status: 'withdrawn',
      project: primary,
      withdrawnProjects: matched,
      source: 'withdrawn',
      showLine: true,
      lineText: AGENT_PROJECT_ROUTE_TEXT.withdrawnLine(primary.title),
      blockText: AGENT_PROJECT_ROUTE_TEXT.withdrawnBlock(primary.title),
      candidates: list,
      reason: 'withdrawn',
      reask: null,
    };
  };

  if (!list.length && !withdrawnList.length) {
    return { status: 'none', project: null, source: 'no-entrusted', showLine: false, lineText: '', candidates: [], reason: null, reask: null };
  }

  const correction = detectProjectCorrection(text, list, { lastUserMessage, previousProjectId });
  const prevPid = lastUserMessage?.projectId ?? previousProjectId ?? null;
  const reaskFrom = targetId => {
    if (!correction) return null;
    if (targetId === null) {
      return prevPid !== null
        ? { previousText: correction.previousText, previousThreadId: correction.previousThreadId, previousMessageId: correction.previousMessageId, targetNone: true }
        : null;
    }
    return targetId !== prevPid
      ? { previousText: correction.previousText, previousThreadId: correction.previousThreadId, previousMessageId: correction.previousMessageId, targetNone: false }
      : null;
  };

  // Step 1: manual pick above the composer.
  if (manualChoice?.kind === 'none') {
    return {
      status: 'none', project: null, source: 'manual', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingNone,
      candidates: [], reason: null, reask: reaskFrom(null),
    };
  }
  if (manualChoice?.kind === 'project') {
    const picked = byId(manualChoice.projectId);
    if (picked) {
      return {
        status: 'resolved', project: picked, source: 'manual', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingTo(picked.title),
        candidates: [picked], reason: null, reask: reaskFrom(picked.projectId),
      };
    }
    const pickedWithdrawn = withdrawnById(manualChoice.projectId);
    if (pickedWithdrawn) return withdrawnResult([pickedWithdrawn]);
  }

  // Step 2: replying to an answer's approval / user-input / follow-up.
  if (replyProjectId) {
    const target = byId(replyProjectId) || { projectId: replyProjectId, title: cleanTitle(replyProjectTitle) };
    return {
      status: 'resolved', project: target, source: 'reply', showLine: false, lineText: '',
      candidates: [target], reason: null, reask: null,
    };
  }

  // Guard before Step 3+: if typed text explicitly names a project withdrawn from this Agent,
  // block immediately so it can NEVER silently fall through to a remaining entrusted project.
  const withdrawnHits = findWithdrawnInText(text, list, withdrawnList);
  if (withdrawnHits.length) return withdrawnResult(withdrawnHits);

  // Step 3: verbal correction or project name in typed text.
  if (correction?.kind === 'reask-none') {
    return {
      status: 'none', project: null, source: 'text', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingNone,
      candidates: [], reason: null,
      reask: { previousText: correction.previousText, previousThreadId: correction.previousThreadId, previousMessageId: correction.previousMessageId, targetNone: true },
    };
  }
  if (correction?.kind === 'reask') {
    return {
      status: 'resolved', project: correction.project, source: 'text', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingTo(correction.project.title),
      candidates: [correction.project], reason: null,
      reask: { previousText: correction.previousText, previousThreadId: correction.previousThreadId, previousMessageId: correction.previousMessageId, targetNone: false },
    };
  }
  if (correction?.kind === 'reask-choose') {
    return {
      status: 'choose', project: null, source: 'text', showLine: false, lineText: '',
      candidates: correction.candidates, reason: 'ambiguous',
      reask: { previousText: correction.previousText, previousThreadId: correction.previousThreadId, previousMessageId: correction.previousMessageId, targetNone: false },
    };
  }

  const textMatch = matchProjectsInText(text, list);
  if (textMatch.kind === 'one') {
    const p = textMatch.projects[0];
    return {
      status: 'resolved', project: p, source: 'text', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingTo(p.title),
      candidates: [p], reason: null, reask: null,
    };
  }
  if (textMatch.kind === 'ambiguous') {
    const prev = byId(previousProjectId);
    if (prev && textMatch.projects.some(p => p.projectId === prev.projectId)) {
      return {
        status: 'resolved', project: prev, source: 'previous-disambiguated', showLine: false, lineText: '',
        candidates: [prev], reason: null, reask: null,
      };
    }
    return {
      status: 'choose', project: null, source: 'text', showLine: false, lineText: '',
      candidates: textMatch.projects, reason: 'ambiguous', reask: null,
    };
  }
  if (textMatch.kind === 'multiple') {
    const excluded = new Set(multiEnabled === true && Array.isArray(excludedProjectIds) ? excludedProjectIds : []);
    // First which projects the words name, then which of them the person took out: taking one out never brings another one in.
    const named = multiEnabled === true ? severalProjects(textMatch, text, previousProjectId) : null;
    const projects = named?.filter(p => !excluded.has(p.projectId));
    if (projects?.length) {
      const excludedProjects = named.filter(p => excluded.has(p.projectId));
      return projects.length > 1 ? {
        status: 'multi', project: null, projects, excludedProjects, source: 'text', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingToEach(projects.map(p => p.title)),
        candidates: textMatch.projects, reason: 'multiple', reask: null,
      } : {
        status: 'resolved', project: projects[0], source: 'text', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingTo(projects[0].title),
        candidates: projects, reason: null, reask: null, excludedProjects,
      };
    }
    // Ask to choose one project when 2+ distinct names are matched.
    return {
      status: 'choose', project: null, source: 'text', showLine: false, lineText: '',
      candidates: textMatch.projects, reason: 'multiple', reask: null,
    };
  }

  // Step 4: attached card on an entrusted project's Board.
  const cardProjects = matchAttachedCards(attachedCards, list);
  if (cardProjects.length === 1) {
    const p = cardProjects[0];
    return {
      status: 'resolved', project: p, source: 'card', showLine: true, lineText: AGENT_PROJECT_ROUTE_TEXT.sendingTo(p.title),
      candidates: [p], reason: null, reask: null,
    };
  }
  if (cardProjects.length > 1) {
    return {
      status: 'choose', project: null, source: 'card', showLine: false, lineText: '',
      candidates: cardProjects, reason: 'multiple-cards', reask: null,
    };
  }

  // Step 5: immediately preceding project (continuing the conversation, quietly and without a banner).
  const prev = byId(previousProjectId);
  if (prev) {
    return {
      status: 'resolved', project: prev, source: 'previous', showLine: false, lineText: '',
      candidates: [prev], reason: null, reask: null,
    };
  }
  const prevWithdrawn = withdrawnById(previousProjectId);
  if (prevWithdrawn) return withdrawnResult([prevWithdrawn]);

  // Step 6: first message (no previous entrusted project).
  if (!list.length) {
    return { status: 'none', project: null, source: 'no-entrusted', showLine: false, lineText: '', candidates: [], reason: null, reask: null };
  }
  if (list.length === 1) {
    return {
      status: 'resolved', project: list[0], source: 'first', showLine: false, lineText: '',
      candidates: [list[0]], reason: null, reask: null,
    };
  }
  return {
    status: 'choose', project: null, source: 'first', showLine: false, lineText: '',
    candidates: list, reason: 'first-multiple', reask: null,
  };
}

// Words to stop a task (flag EGDESK_AGENT_MULTI_SEARCH, design 4.4). A sentence stops something only when the whole of it has the shape of a wish to stop: what is meant, the word to stop, and the small words that stand beside them, each in its place.
// Anything else is an ordinary message: one word more ("그만두고 새로 시작", "발주 취소해 줘", "멈추지 마"), something to do first or next ("이것만 하고 그만", "그만. 바다산업부터"), something told ("취소 됐어", "취소 건"). A stop that was missed can be said again; work that was stopped by mistake is gone.
const STOP_WORD = (() => {
  const end = '(?:요|라|봐|줘|줘요|주세요|주십시오|주시죠)?';
  return new RegExp(`^(?:그만(?:요|하고|하자|하세요|하십시오|하시죠|합시다|두자|두세요|두십시오|[해둬]${end})|멈(?:추고|추자|추세요|추십시오|추시죠|춥시다|춰${end})|`
    + `(?:멈춤|(?:일시)?정지|중지|중단|취소|스톱|스탑)(?:요|하고|하자|하세요|하십시오|하시죠|합시다|(?:해|시켜)${end}))$`);
})();
const THING_AT_WORK = /^([그이저요]?)(?:거|건|걸|것|일|작업|프로젝트|답변|대답|쪽)(?:은|는|이|가|을|를|도|만|(부터))?$/;
const NAMED = '\uE000'; // stands in the words where the name of a project was
// Each word is one letter, so that the shape of a sentence can be read at once. Besides these: N a name, S a full word to stop ("멈춰"), C one that goes on ("그만하고"), D a thing pointed at ("그거"), T a thing ("작업"), and ',' for whatever breaks the sentence.
const WORD_KIND = new Map(Object.entries({
  G: '그만', B: '멈춤 정지 일시정지 중지 중단 취소 스톱 스탑 stop cancel halt abort', // B: can also be the name of something: "취소 건"
  D: 'it this that work task',
  m: '그 이 저 방금 아까 지금 the all both', d: '하는 하던 있는 있던 돌고 돌아가는 시킨 부탁한 보낸', // before a thing
  p: '은 는 가 을 를 의 도 만 에서 랑 이랑 와 과', q: '부터',
  z: '좀', f: '이제 일단 잠깐 잠깐만 잠시 잠시만 빨리 얼른 당장 바로 그냥 제발 야 아 어 응 네 자 여기서 둘 셋 둘다 다 모두 전부 일시 just', u: '여기까지 여기까지만 거기까지 거기까지만', w: 'please now',
  v: '해 해요 해라 해줘 해주세요 하자 하세요 하십시오 시켜 시켜줘 둬 두자 두세요', g: '줘 줘요 주세요 주십시오', r: '부탁해 부탁해요 부탁합니다 부탁드려요 부탁드립니다', h: '하고',
  e: '아니 아냐 됐어 됐어요 됐고', x: '말고 빼고 빼놓고 제외 제외하고 아니고 아니라 두고 놔두고',
}).flatMap(([kind, words]) => words.split(' ').map(word => [word, kind])));
function wordKind(token) {
  if (token === NAMED) return 'N';
  if (!/[\p{L}\p{N}]/u.test(token)) return ',';
  if (STOP_WORD.test(token)) return /[하추]고$/.test(token) ? 'C' : 'S';
  const thing = THING_AT_WORK.exec(token);
  return thing ? `${thing[1] ? 'D' : 'T'}${thing[2] ? 'q' : ''}` : WORD_KIND.get(token) ?? '?';
}
const STOP_LENGTH = 300; // a wish to stop is short, also with several names in it; whatever is longer is not even looked at
// The word to stop with what belongs to it (each letter of a shape has one place only it can go to, or the time to read it doubles with every word): "멈춰 줘", "그만 좀 해", "취소 빨리 해 줘", and at the very end "그만 하고".
const STOPPING = '(?:Sg*|G(?:z?vg*)?|B(?:[zf]*[vg]+)?|[GB]z?h(?=$)|C(?=$))';
// "바다산업에서 하던 거 이제 멈춰 줘", also more than once. '하고' only as in "여기까지 하고"; '부터' only right before the word to stop.
const STOP_SHAPE = new RegExp(`^(?:(?:[efzwmdpxuNTD,]|(?<=u)h|(?<=N)h(?=N)|q(?=[zf]*[SGBC]))*${STOPPING})+(?:,*r+)?[fzwmu,]*$`);
// "그만해 그 작업", "stop 바다산업": what is meant comes last, right behind, and was not said before. "중단 시킨 작업", "취소 건" are things.
const STOP_BEHIND_SHAPE = new RegExp(`^(?:[efzwmu,]*${STOPPING})+(?:(?<![GB])|(?![dT])),*(?:N(?:p|[md]*[TDN]|,)*|[md]*[TD][pTD]*)w*$`);
const NO_STOP = /[SGBC].*[ex]|B[SGBC]/; // "취소 됐어", "취소 아냐", "중지 취소"
// What it is that should stop is not sure: something is set aside ("그거 말고 이거 멈춰", "바다산업은 됐고 구름상사 그만"), or a name can be the next thing to do ("바다산업, 그건 그만", "그건 그만, 바다산업도 그만"; behind: "그만. 바다산업").
const ASK_SHAPE = /x|[NTD][^SGBC]*e|Nh|N[^SGBC]*[f,][^SGBCN]*D|^[^NSGBC]*[TD][^NSGBC]*[SGBC].*N/;
const ASK_BEHIND_SHAPE = /GN|,[^SGBC]*$/;
const ASKED_KINDLY = /(?:(?:줄|주실)\s*수\s*있(?:어요?|나요?|을까요?|니|습니까)|줄래요?|주실래요?|주시겠어요?|주시겠습니까|주겠니)$/;
const LET_STOP = /(그만해|그만둬|멈춰|(?:정지|중지|중단|취소)해)도\s*(?:돼요?|됩니다|좋아요?|괜찮아요?)$/;

/** 'stop': nothing but a wish to stop; 'ask': one that leaves open what; null: anything else. `words`: lower case, NFC, NAMED for the names of projects. */
function stopWish(words) {
  let rest = words.replace(/[^\p{L}\p{N}\uE000]+$/u, '');
  if (/[?？]/.test(words) && !ASKED_KINDLY.test(rest)) return null; // "취소?" asks something, "멈춰 줄래?" does not
  rest = rest.replace(ASKED_KINDLY, '줘').replace(LET_STOP, '$1').replace(/(?<!\p{L})하고\s+(?=있[는던])/gu, '');
  const tokens = rest.match(/[\p{L}\p{N}]+|\uE000|\n|[^\p{L}\p{N}\uE000\s]+/gu) ?? [];
  const shape = tokens.map((token, at) => token === tokens[at - 1] && WORD_KIND.get(token) === 'B' ? '' : wordKind(token)).join(''); // "취소 취소" is one
  if (shape.includes('?') || NO_STOP.test(shape)) return null;
  if (STOP_SHAPE.test(shape)) return ASK_SHAPE.test(shape) ? 'ask' : 'stop';
  return !STOP_BEHIND_SHAPE.test(shape) ? null : ASK_BEHIND_SHAPE.test(shape) ? 'ask' : 'stop';
}

/** Where the Agent is spoken to by name. called: surely ("지안아", "지안 씨"); perhaps: the same word is one of a project ("지안 그만" beside '지안 제어반'). */
function agentCalls(said, agentName, clusters) {
  const called = [], perhaps = [], name = cleanTitle(agentName).toLowerCase();
  if (!name) return { called, perhaps };
  for (const hit of said.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?:\\s*(아|야|씨|님)|이)?(?![\\p{L}\\p{N}])`, 'gu'))) {
    const start = hit.index, end = start + hit[0].length, over = clusters.filter(cluster => cluster.start < end && cluster.end > start);
    if (over.some(cluster => cluster.start < start || cluster.end > end)) continue; // it stands in the longer name of a project
    (over.every(cluster => hit[1] && cluster.end <= start + name.length) ? called : perhaps).push({ start, end });
  }
  return { called, perhaps };
}

/**
 * Whether a composer message only wants a task at work to stop, and which ("그건 그만하고", "하늘테크 그만"; design 4.4). It stops nothing itself.
 * runningRooms: the talks of this Agent that are at work now ({ id, title, project: { projectId, title } | null }); entrusted: its projects, as they are called now; agentName: so that "지안아 그만" is understood.
 * - null: an ordinary message, or nothing is at work.
 * - { kind: 'target', threadId, projectId, title, roomTitle }: this one, and only this one.
 * - { kind: 'choose', candidates: [the same fields] }: several can be meant. Nothing is stopped until the person has picked (runningStopChooser).
 * - { kind: 'idle', projects }: the project named is not at work. What is at work was not meant.
 */
export function detectRunningStopIntent(text, runningRooms = [], entrusted = [], { agentName = '' } = {}) {
  if (typeof text !== 'string') return null;
  const known = Array.isArray(entrusted) ? entrusted.filter(project => project?.projectId) : [];
  const running = new Map();
  for (const room of Array.isArray(runningRooms) ? runningRooms : []) {
    if (!room?.id) continue;
    const projectId = room.project?.projectId ?? null;
    // A project that was taken back can still be finishing its work: it goes by its name too.
    if (projectId && !known.some(project => project.projectId === projectId)) known.push({ projectId, title: room.project.title });
    const title = projectId ? cleanTitle(known.find(project => project.projectId === projectId).title) : '';
    running.set(room.id, { threadId: room.id, projectId, title: title || AGENT_PROJECT_ROUTE_TEXT.withoutProject, roomTitle: cleanTitle(room.title) });
  }
  if (!running.size) return null;

  const rooms = [...running.values()], said = together(text).trim().toLowerCase();
  if (said.length > STOP_LENGTH) return null;
  const read = calls => {
    let words = said;
    for (const { start, end } of calls) words = `${words.slice(0, start)}${' '.repeat(end - start)}${words.slice(end)}`;
    const { projects, clusters } = matchProjectsInText(words, known);
    for (const { start, end } of clusters.toReversed()) words = `${words.slice(0, start)}${NAMED}${words.slice(end)}`;
    const wish = stopWish(words.replace(/(?<=\uE000)하고(?=\s+\uE000)/g, '랑')); // "바다산업하고 구름상사": both; "바다산업 하고 구름상사" can be the one first
    if (!wish) return null;
    const meant = wish === 'ask' || !projects.length ? rooms : rooms.filter(room => projects.some(project => project.projectId === room.projectId));
    if (!meant.length) return { kind: 'idle', projects };
    return meant.length === 1 && wish === 'stop' ? { kind: 'target', ...meant[0] } : { kind: 'choose', candidates: meant };
  };
  const { called, perhaps } = agentCalls(said, agentName, matchProjectsInText(said, known).clusters);
  const found = read([...called, ...perhaps]);
  // A word that is the Agent or its project is read both ways. Where that comes to two things, it is asked.
  return !perhaps.length || JSON.stringify(found) === JSON.stringify(read(called)) ? found : { kind: 'choose', candidates: rooms };
}

const isAgentOrdinaryRoom = (thread, agentId) => Boolean(
  thread && agentId && thread.type !== 'group' && thread.profileEnabled === true
  && thread.agentProfileId === agentId && !thread.stateless && !thread.startStateless && !thread.forkedFrom
);

const roomRecency = thread => {
  const last = (thread?.messages || []).findLast(m => Number.isFinite(m?.createdAt));
  return last?.createdAt ?? thread?.updatedAt ?? thread?.createdAt ?? 0;
};

/** Most recent ordinary 1:1 room for (agentId, projectId), or null. */
export function latestRoomForProject(threads = [], agentId, projectId) {
  if (!agentId || !projectId) return null;
  let best = null, bestAt = -Infinity;
  for (const thread of threads || []) {
    if (!isAgentOrdinaryRoom(thread, agentId)) continue;
    if (thread.project?.projectId !== projectId) continue;
    const at = roomRecency(thread);
    if (!best || at > bestAt) { best = thread; bestAt = at; }
  }
  return best;
}

/** Most recent ordinary 1:1 room for agentId with NO project and NO attached folder, or null. */
export function latestRoomWithoutProject(threads = [], agentId, { hasFolder = () => false } = {}) {
  if (!agentId) return null;
  let best = null, bestAt = -Infinity;
  for (const thread of threads || []) {
    if (!isAgentOrdinaryRoom(thread, agentId)) continue;
    if (thread.project?.projectId) continue;
    if (hasFolder(thread)) continue;
    const at = roomRecency(thread);
    if (!best || at > bestAt) { best = thread; bestAt = at; }
  }
  return best;
}

/** Most recent spoken user message across an Agent's ordinary 1:1 rooms (for verbal correction re-ask). */
export function lastUserMessageForAgent(threads = [], agentId, { activeThreadId = null, skipMessage = () => false } = {}) {
  if (!agentId) return null;
  let best = null;
  for (const thread of threads || []) {
    if (!isAgentOrdinaryRoom(thread, agentId)) continue;
    const msgs = Array.isArray(thread.messages) ? thread.messages : [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m || m.role !== 'user' || typeof m.content !== 'string' || !m.content.trim()) continue;
      if (m.status === 'failed' || skipMessage(m)) continue;
      const at = Number.isFinite(m.createdAt) ? m.createdAt : (Number.isFinite(thread.updatedAt) ? thread.updatedAt : 0);
      const prefer = !best || at > best.createdAt || (at === best.createdAt && thread.id === activeThreadId && best.threadId !== activeThreadId);
      if (prefer) {
        best = {
          text: m.content,
          projectId: thread.project?.projectId ?? null,
          threadId: thread.id,
          messageId: m.id ?? null,
          createdAt: at,
        };
      }
      break;
    }
  }
  return best;
}
