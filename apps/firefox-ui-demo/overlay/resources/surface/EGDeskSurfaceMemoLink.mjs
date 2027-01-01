// EG-Desk Canvas Memo links on screen (CNV-06). Pure: no DOM, no imports.
// The records and their rules stay in EGDeskMemoState.sys.mjs; this module
// decides what the screen draws and offers for them:
//  - one line per window a memo points at (its anchor window, then each extra
//    link), each with a stable key so the screen reuses the line node,
//  - the [연결 끊기] choices and what each one changes,
//  - the keyboard list for [다시 연결] (windows nearest the memo first),
//  - the [다시 묻기] row for a question whose answer failed.
// Loaded once with ChromeUtils.importESModule(url) (pure, so one shared copy).

const finiteRect = rect => !!rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
const centre = rect => ({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });

// Lines for one memo. rectOf(id) returns the window's world rect or null when
// it is not on the Canvas (closed, hidden). segment(memoRect, targetRect) is
// EGDeskMemoState.memoTetherSegment (null when they touch).
// anchorAttached: the memo's anchor window is on the Canvas (data-memo-anchor).
// Returns [{ key, kind: 'anchor'|'link', targetId, label, segment }].
export function memoLinkLines(memo, options = {}) {
  const { memoRect, rectOf, segment, anchorAttached = true } = options && typeof options === 'object' ? options : {};
  if (!memo || !finiteRect(memoRect) || typeof rectOf !== 'function' || typeof segment !== 'function') return [];
  const out = [];
  const seen = new Set();
  const add = (kind, targetId, label) => {
    if (typeof targetId !== 'string' || !targetId || targetId === memo.id || seen.has(targetId)) return;
    seen.add(targetId);
    const rect = rectOf(targetId);
    if (!finiteRect(rect)) return;
    const line = segment(memoRect, rect);
    if (line) out.push({ key: `${kind}:${targetId}`, kind, targetId, label: typeof label === 'string' ? label : '', segment: line });
  };
  if (memo.anchor?.kind === 'card' && anchorAttached) add('anchor', memo.anchor.cardId, memo.anchor.label);
  for (const link of Array.isArray(memo.links) ? memo.links : []) {
    if (link && typeof link === 'object') add('link', link.targetViewId, link.label);
  }
  return out;
}

// Navigation follows the ties even when the two windows touch and there is
// no line to draw. Only the live anchor counts (a restored Board can report
// it missing even when a card elsewhere has the saved id).
export function memoNavigationIds(memo, anchorAttached) {
  const ids = new Set();
  const add = id => { if (typeof id === 'string' && id && id !== memo?.id) ids.add(id); };
  if (anchorAttached && memo?.anchor?.kind === 'card') add(memo.anchor.cardId);
  for (const link of Array.isArray(memo?.links) ? memo.links : []) add(link?.targetViewId);
  return ids;
}

// What [연결 끊기] can undo on this memo, in menu order. The anchor window
// first (the memo stays where it is, now pinned to the Canvas), then every
// extra link. titleOf(id) names an open window; a closed one keeps its label.
export function memoUnlinkChoices(memo, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const titleOf = typeof opts.titleOf === 'function' ? opts.titleOf : () => '';
  const name = (id, fallback) => String(titleOf(id) || fallback || '창').replace(/\s+/g, ' ').trim() || '창';
  const out = [];
  if (memo?.anchor?.kind === 'card' && typeof memo.anchor.cardId === 'string' && memo.anchor.cardId) {
    const label = name(memo.anchor.cardId, memo.anchor.label);
    out.push({ kind: 'anchor', targetId: memo.anchor.cardId, label: `${label}에서 떼기`, title: `${label}에서 메모를 뗍니다. 메모는 지금 자리에 남습니다.` });
  }
  for (const link of Array.isArray(memo?.links) ? memo.links : []) {
    if (!link || typeof link !== 'object' || typeof link.targetViewId !== 'string' || !link.targetViewId) continue;
    const label = name(link.targetViewId, link.label);
    out.push({ kind: 'link', targetId: link.targetViewId, label: `${label} 연결 끊기`, title: `${label}에 이어진 선만 지웁니다.` });
  }
  return out;
}

// Windows offered by [다시 연결] from the keyboard: every window on the Canvas
// except memos, nearest to the memo first, then by name. cards: [{ id, label,
// rect }]. The current anchor window is marked so the list can say so.
export function memoRelinkCandidates(memo, cards = [], options = {}) {
  const { memoRect = null, limit = 30 } = options && typeof options === 'object' ? options : {};
  const from = finiteRect(memoRect) ? centre(memoRect) : null;
  const seenIds = new Set();
  const rows = (Array.isArray(cards) ? cards : [])
    .filter(card => {
      if (typeof card?.id !== 'string' || !card.id || card.id === memo?.id || seenIds.has(card.id) || !finiteRect(card.rect)) return false;
      seenIds.add(card.id);
      return true;
    })
    .map((card, index) => {
      const at = centre(card.rect);
      return { id: card.id, label: String(card.label || '창').replace(/\s+/g, ' ').trim() || '창', index,
        distance: from ? Math.hypot(at.x - from.x, at.y - from.y) : index,
        current: memo?.anchor?.kind === 'card' && memo.anchor.cardId === card.id };
    })
    .sort((a, b) => a.distance - b.distance || a.label.localeCompare(b.label, 'ko') || a.index - b.index);
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 30;
  return rows.slice(0, max).map(({ id, label, current }) => ({ id, label: current ? `${label} (지금 연결됨)` : label, current }));
}

// Rows for questions whose answer failed: the Agent's name and [다시 묻기]
// (ask the same Agent again with the memo as it is now) and [닫기].
// nameOf(agentId) gives the Agent's display name.
export function memoFailedAskRows(memo, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const nameOf = typeof opts.nameOf === 'function' ? opts.nameOf : () => '';
  return (Array.isArray(memo?.asks) ? memo.asks : [])
    .filter(ask => ask?.status === 'failed')
    .map(ask => {
      const name = String(nameOf(ask.agentId) || 'Agent').trim() || 'Agent';
      return { askId: ask.askId, agentId: ask.agentId, text: `${name} 답을 받지 못했습니다`,
        retry: '다시 묻기', retryTitle: `${name}에게 이 메모를 지금 내용으로 다시 보냅니다.`, dismiss: '닫기' };
    });
}

// How a finished run without an answer closes a pending question: stopped on
// purpose (cancelled) is just closed; a failure keeps a row with [다시 묻기].
export function memoAskEndStatus(runStatus) {
  if (runStatus === 'cancelled') return 'cancelled';
  if (['failed', 'interrupted', 'unavailable'].includes(runStatus)) return 'failed';
  return null;
}

// EGD-FLAG-BEGIN EGDESK_DESK_OBJECT_PHYSICS
// W3 (flag EGDESK_DESK_OBJECT_PHYSICS, capability deskObjectPhysics, default off):
// Pure desk object physics helpers: capability gate, root class toggle, free-placement
// default snap resolution, temporary Shift snap decision, and 1-subject direct card
// relationship calculation (no proximity lines, no multi-hop spiderweb).
export const DESK_OBJECT_PHYSICS_CLASS = 'egd-desk-object-physics';
export const DESK_CARD_DRAGGING_CLASS = 'egd-card-dragging';
export const DESK_CARD_SETTLING_CLASS = 'egd-card-settling';
export const DESK_DRAG_ACTIVE_CLASS = 'egd-card-drag-active';
export const DESK_SETTLE_MS = 150;
export const DESK_RELATION_IN_MS = 150;
export const DESK_RELATION_OUT_MS = 100;
export const DESK_OBJECT_PHYSICS_TEXT = Object.freeze({
  snapOffTitle: '격자·안내선 맞춤 끔 · 눌러서 켜기 (드래그 중 Shift로 임시 격자 가이드)',
  snapOnTitle: '격자·안내선 맞춤 켬 · 눌러서 끄기 (드래그 중 Option/Alt로 임시 해제)',
});

export function deskObjectPhysicsEnabled(bridgeState) {
  return bridgeState?.capabilities?.deskObjectPhysics === true;
}

export function applyDeskObjectPhysicsClass(rootEl, enabled) {
  const cl = rootEl?.classList;
  if (!cl) return false;
  const on = enabled === true;
  if (on) {
    if (!cl.contains(DESK_OBJECT_PHYSICS_CLASS)) cl.add(DESK_OBJECT_PHYSICS_CLASS);
    return true;
  }
  if (cl.contains(DESK_OBJECT_PHYSICS_CLASS)) cl.remove(DESK_OBJECT_PHYSICS_CLASS);
  return false;
}

export function resolveDeskPhysicsSnap(options = {}) {
  const { enabled = false, requested, persist = true, userExplicit = false } = options && typeof options === 'object' ? options : {};
  const next = requested !== false;
  if (enabled !== true) return { snap: next, userExplicit };
  if (persist) return { snap: next, userExplicit: true };
  if (!userExplicit) return { snap: false, userExplicit: false };
  return { snap: next, userExplicit: true };
}

export function shouldTempSnapDuringDrag(options = {}) {
  const { physicsOn = false, dragging = false, snapEnabled = false, shiftKey = false, altKey = false } = options && typeof options === 'object' ? options : {};
  return physicsOn === true && dragging === true && snapEnabled === false && shiftKey === true && altKey !== true;
}

function normRefText(value) {
  return typeof value === 'string' ? value.trim().normalize('NFC') : '';
}

function normUri(value) {
  const raw = normRefText(value);
  if (!raw) return '';
  const hashAt = raw.indexOf('#');
  let end = hashAt >= 0 ? hashAt : raw.length;
  while (end > 0 && raw.charCodeAt(end - 1) === 47) end--;
  return raw.slice(0, end);
}

// Compute direct 1-hop factual relationships for a single subject card.
// Proximity alone never creates a relation; only explicit memo anchors/links,
// result<->chat/file provenance, input-evidence<->source/chat provenance, and
// chat<->attached input source bindings are included.
export function directCardRelations(subjectId, cards = [], options = {}) {
  const { segment, includeMemo = true } = options && typeof options === 'object' ? options : {};
  if (typeof subjectId !== 'string' || !subjectId || !Array.isArray(cards) || !cards.length) return [];
  const byId = new Map();
  const byFilePath = new Map();
  const byBrowserUri = new Map();
  for (const card of cards) {
    if (typeof card?.id !== 'string' || !card.id || !finiteRect(card.rect)) continue;
    byId.set(card.id, card);
    const filePath = normRefText(card.filePath);
    if (filePath) {
      if (!byFilePath.has(filePath)) byFilePath.set(filePath, []);
      byFilePath.get(filePath).push(card.id);
    }
    const uri = normUri(card.browserUri);
    if (uri) {
      if (!byBrowserUri.has(uri)) byBrowserUri.set(uri, []);
      byBrowserUri.get(uri).push(card.id);
    }
  }
  const subject = byId.get(subjectId);
  if (!subject) return [];

  const peers = new Map(); // otherId -> { relation, memoManaged }
  const addPeer = (otherId, relation, memoManaged = false) => {
    if (!otherId || otherId === subjectId || !byId.has(otherId)) return;
    if (!peers.has(otherId)) peers.set(otherId, { relation, memoManaged });
    else if (memoManaged) peers.get(otherId).memoManaged = true;
  };
  const addEdge = (a, b, relation, memoManaged = false) => {
    if (!a || !b || a === b) return;
    if (a === subjectId) addPeer(b, relation, memoManaged);
    else if (b === subjectId) addPeer(a, relation, memoManaged);
  };

  for (const card of byId.values()) {
    // 1. Memo anchor and extra links
    if (card.memoAnchorCardId) addEdge(card.id, card.memoAnchorCardId, 'memo-anchor', true);
    if (Array.isArray(card.memoLinkIds)) {
      for (const targetId of card.memoLinkIds) addEdge(card.id, targetId, 'memo-link', true);
    }
    // 2. Result card -> source chat card & referenced file cards
    if (card.resultChatCardId) addEdge(card.id, card.resultChatCardId, 'result-chat', false);
    if (Array.isArray(card.resultFilePaths)) {
      for (const fp of card.resultFilePaths) {
        for (const fid of byFilePath.get(normRefText(fp)) || []) addEdge(card.id, fid, 'result-file', false);
      }
    }
    // 3. Input-evidence card -> origin view/file/browser & source chat card
    if (card.evidenceSourceViewId) addEdge(card.id, card.evidenceSourceViewId, 'source-card', false);
    if (card.evidenceSourcePath) {
      for (const fid of byFilePath.get(normRefText(card.evidenceSourcePath)) || []) addEdge(card.id, fid, 'source-card', false);
    }
    if (card.evidenceSourceUri) {
      for (const bid of byBrowserUri.get(normUri(card.evidenceSourceUri)) || []) addEdge(card.id, bid, 'source-card', false);
    }
    if (card.evidenceChatCardId) addEdge(card.id, card.evidenceChatCardId, 'source-chat', false);
    // 4. Chat card -> attached input source cards & referenced artifact files
    if (Array.isArray(card.chatAttachedViewIds)) {
      for (const vid of card.chatAttachedViewIds) addEdge(card.id, vid, 'chat-source', false);
    }
    if (Array.isArray(card.chatArtifactPaths)) {
      for (const fp of card.chatArtifactPaths) {
        for (const fid of byFilePath.get(normRefText(fp)) || []) addEdge(card.id, fid, 'chat-file', false);
      }
    }
  }

  const out = [];
  for (const [otherId, meta] of peers.entries()) {
    if (!includeMemo && meta.memoManaged) continue;
    const other = byId.get(otherId);
    const line = typeof segment === 'function' ? segment(subject.rect, other.rect) : null;
    if (typeof segment === 'function' && !line) continue;
    const pairKey = subjectId < otherId ? `${subjectId}::${otherId}` : `${otherId}::${subjectId}`;
    out.push({ key: pairKey, fromId: subjectId, toId: otherId, relation: meta.relation, memoManaged: meta.memoManaged, segment: line });
  }
  return out;
}

export function directCardRelationIds(subjectId, cards = []) {
  const rels = directCardRelations(subjectId, cards, { includeMemo: true });
  return new Set(rels.map(item => item.toId));
}
// EGD-FLAG-END EGDESK_DESK_OBJECT_PHYSICS

// EGD-FLAG-BEGIN EGDESK_PLACE_OBJECT_ONTOLOGY
// W8 (flag EGDESK_PLACE_OBJECT_ONTOLOGY, capability placeObjectOntology, default off):
// 1:N intent-based card-to-place reference lines (ontology-bridge.md section 1.4).
// Connects a single hovered/selected card to non-owning open Board regions that explicitly
// reference the same card/resource without creating copies or linking by proximity.
export function placeObjectOntologyEnabled(bridgeState) {
  return bridgeState?.capabilities?.placeObjectOntology === true;
}

export function directPlaceReferenceLines(subjectId, cards = [], regions = [], options = {}) {
  const { segment } = options && typeof options === 'object' ? options : {};
  if (typeof subjectId !== 'string' || !subjectId || !Array.isArray(cards) || !cards.length || !Array.isArray(regions) || !regions.length) return [];
  const byId = new Map();
  for (const card of cards) {
    if (typeof card?.id !== 'string' || !card.id || !finiteRect(card.rect)) continue;
    byId.set(card.id, card);
  }
  const subject = byId.get(subjectId);
  if (!subject) return [];

  const regionById = new Map();
  const regionByBoardId = new Map();
  for (const region of regions) {
    const rid = normRefText(region?.id);
    if (!rid || !finiteRect(region.rect)) continue;
    regionById.set(rid, region);
    const rbid = normRefText(region.boardId);
    if (rbid) regionByBoardId.set(rbid, region);
  }
  if (!regionById.size) return [];

  const ownerProjId = normRefText(subject.projectionId);
  const ownerBoardId = normRefText(subject.boardId);
  const subjectFile = normRefText(subject.filePath);
  const subjectUri = normUri(subject.browserUri);

  const matched = new Map(); // regionId -> { region, reason }
  const addRegion = (region, reason) => {
    const rid = normRefText(region?.id);
    if (!rid) return;
    if (ownerProjId && rid === ownerProjId) return;
    const rbid = normRefText(region?.boardId);
    if (ownerBoardId && rbid && rbid === ownerBoardId) return;
    if (!matched.has(rid)) matched.set(rid, { region, reason });
  };

  // 1. Explicit referencedBoardIds / referencedProjectionIds on subject
  for (const bid of Array.isArray(subject.referencedBoardIds) ? subject.referencedBoardIds : []) {
    const nbid = normRefText(bid);
    if (nbid) addRegion(regionByBoardId.get(nbid) || regionById.get(nbid), 'explicit-ref');
  }
  for (const pid of Array.isArray(subject.referencedProjectionIds) ? subject.referencedProjectionIds : []) {
    const npid = normRefText(pid);
    if (npid) addRegion(regionById.get(npid), 'explicit-ref');
  }

  // 2. Region context bindings matching subject card, filePath, or browserUri
  for (const region of regionById.values()) {
    for (const b of Array.isArray(region.bindings) ? region.bindings : []) {
      if (!b) continue;
      if (typeof b === 'string') {
        const nb = normRefText(b);
        if (b === subjectId || nb === subjectId || (subjectFile && nb === subjectFile) || (subjectUri && normUri(b) === subjectUri)) {
          addRegion(region, 'board-binding');
        }
        continue;
      }
      const bViewId = normRefText(b.viewId || b.cardId || b.sourceRef?.viewId);
      const bPath = normRefText(b.path || b.filePath || b.sourceRef?.path);
      const bUri = normUri(b.uri || b.browserUri || b.sourceRef?.uri);
      if (bViewId === subjectId || (subjectFile && bPath === subjectFile) || (subjectUri && bUri === subjectUri)) {
        addRegion(region, 'board-binding');
      }
    }
  }

  // 3. Explicit cross-board links from/to cards belonging to other open Boards
  const directPeers = directCardRelations(subjectId, cards, { includeMemo: true });
  for (const rel of directPeers) {
    const peer = byId.get(rel.toId);
    const peerProjId = normRefText(peer?.projectionId);
    if (peerProjId && regionById.has(peerProjId)) {
      addRegion(regionById.get(peerProjId), rel.relation);
    }
  }

  // 4. Shared filePath or browserUri in another open Board (1:N resource across places)
  if (subjectFile || subjectUri) {
    for (const other of byId.values()) {
      if (other.id === subjectId) continue;
      const otherProjId = normRefText(other.projectionId);
      if (!otherProjId || !regionById.has(otherProjId)) continue;
      if (subjectFile && normRefText(other.filePath) === subjectFile) {
        addRegion(regionById.get(otherProjId), 'shared-file');
      } else if (subjectUri && normUri(other.browserUri) === subjectUri) {
        addRegion(regionById.get(otherProjId), 'shared-uri');
      }
    }
  }

  const out = [];
  for (const { region, reason } of matched.values()) {
    const line = typeof segment === 'function' ? segment(subject.rect, region.rect) : null;
    if (typeof segment === 'function' && !line) continue;
    out.push({
      key: `place-ref:${subjectId}::${region.id}`,
      fromId: subjectId,
      toRegionId: region.id,
      boardId: region.boardId || null,
      boardTitle: normRefText(region.title) || 'Board',
      relation: 'place-ref',
      reason,
      segment: line,
    });
  }
  return out;
}

export function cardReferencedPlaceIds(subjectId, cards = [], regions = []) {
  return new Set(directPlaceReferenceLines(subjectId, cards, regions).map(item => item.toRegionId));
}
// EGD-FLAG-END EGDESK_PLACE_OBJECT_ONTOLOGY
