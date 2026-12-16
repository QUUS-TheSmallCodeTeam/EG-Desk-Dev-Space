// AGENT-05: what the Chat and the Canvas show about *which* Agent is speaking,
// working, or acting on a Card — the author face beside an answer, one
// '[···] Agent 작업 중' bubble per busy run, and the Agent chip on a Card
// header. Pure display models: no DOM, no fetch. eg-desk-surface.uc.js draws
// what these return.
import { agentWorkingView, displayRunKey, displayProfileAvatar, isRunBusy, profileAvatarView } from './EGDeskChatState.sys.mjs';
import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs';

export const AVATAR_ASSET_ID = /^img-[0-9a-f]{64}$/;
// D-A3: the profile store keeps PNG, JPEG and WebP photos of 512KB at most.
export const AVATAR_IMAGE_MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
export const AVATAR_IMAGE_MAX_BYTES = 512 * 1024;
const AVATAR_IMAGE_MAX_BASE64_LEN = Math.ceil(AVATAR_IMAGE_MAX_BYTES / 3) * 4;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const UNSAFE_PATH_CHARS = /[\u0000-\u001f\u007f\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function sanitizeDisplayName(value) {
  if (typeof value !== 'string') return '';
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value[i] + value[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += value[i];
  }
  return out.replace(UNSAFE_NAME_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

export const isAvatarAssetId = value => typeof value === 'string' && AVATAR_ASSET_ID.test(value);

/** The face for an author: the saved emoji/initial/photo-initial on its tone; `assetId` names the photo to read. */
export function agentAvatarView(avatar, name = '') {
  const view = profileAvatarView(avatar, name);
  return { kind: view.kind, text: view.text, tone: view.tone, saved: view.saved, assetId: isAvatarAssetId(view.assetId) ? view.assetId : null };
}

/** A data: URL for one GET /profiles/avatar-images/:id reply, or null when it is not the photo asked for. */
export function agentAvatarImageSource(payload, assetId) {
  if (!payload || typeof payload !== 'object' || !isAvatarAssetId(assetId)) return null;
  let payloadAssetId, rawMediaType, rawBase64;
  try {
    payloadAssetId = payload.assetId;
    rawMediaType = payload.mediaType;
    rawBase64 = payload.imageBase64;
  } catch { return null; }
  if (payloadAssetId !== assetId) return null;
  const mediaType = typeof rawMediaType === 'string' ? rawMediaType.trim().toLowerCase() : '';
  if (!AVATAR_IMAGE_MEDIA_TYPES.includes(mediaType)) return null;
  const base64 = typeof rawBase64 === 'string' ? rawBase64.replace(/\s+/g, '') : '';
  if (!base64 || base64.length > AVATAR_IMAGE_MAX_BASE64_LEN || base64.length % 4 !== 0 || !BASE64.test(base64)) return null;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  const bytes = base64.length / 4 * 3 - padding;
  if (bytes <= 0 || bytes > AVATAR_IMAGE_MAX_BYTES) return null;
  return `data:${mediaType};base64,${base64}`;
}

// AGENT-05: a photo that could not be read (the bridge was not up yet, a
// dropped connection) is asked for again after these waits, then left alone.
export const AVATAR_RETRY_DELAYS_MS = Object.freeze([2000, 8000, 30000]);

/**
 * Agent photos by asset id for one session. `get` answers the data: URL once
 * the photo has been read and null until then (the letter face stands in).
 * `load(assetId)` resolves the GET /profiles/avatar-images/:id reply; a read
 * that fails or is not the photo asked for is tried again after each wait in
 * `retryDelays`, and `onChange` runs when a photo arrives.
 */
export function createAvatarImageCache(opts = {}) {
  const { load, onChange, setTimer, clearTimer, retryDelays = AVATAR_RETRY_DELAYS_MS } = opts && typeof opts === 'object' ? opts : {};
  const schedule = typeof setTimer === 'function' ? setTimer : (setTimer === undefined ? setSystemTimeout : null);
  const cancel = typeof clearTimer === 'function' ? clearTimer : (setTimer === undefined && clearTimer === undefined ? clearSystemTimeout : null);
  const delays = Array.isArray(retryDelays) ? retryDelays : AVATAR_RETRY_DELAYS_MS;
  const sources = new Map();
  const failures = new Map();
  const timers = new Map();
  let disposed = false;
  const safeDelay = (idx) => {
    const raw = delays[idx];
    const fallback = AVATAR_RETRY_DELAYS_MS[Math.min(idx, AVATAR_RETRY_DELAYS_MS.length - 1)];
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : fallback;
  };
  const read = (assetId) => {
    if (disposed) return;
    Promise.resolve().then(() => load(assetId)).then((payload) => {
      if (disposed) return;
      const source = agentAvatarImageSource(payload, assetId);
      if (!source) throw new Error('The photo could not be read');
      sources.set(assetId, source);
      failures.delete(assetId);
      timers.delete(assetId);
      try { onChange?.(); } catch { /* isolate UI redraw error from photo-load retry */ }
    }).catch(() => {
      if (disposed) return;
      const failed = failures.get(assetId) || 0;
      if (failed >= delays.length || typeof schedule !== 'function') return;
      failures.set(assetId, failed + 1);
      try {
        let fired = false;
        const timerId = schedule(() => {
          fired = true;
          timers.delete(assetId);
          if (!disposed && !sources.get(assetId)) read(assetId);
        }, safeDelay(failed));
        if (!fired && !disposed && timerId !== undefined && timerId !== null) timers.set(assetId, timerId);
      } catch { /* timer unavailable in current scope */ }
    });
  };
  return {
    get(assetId) {
      if (disposed || !isAvatarAssetId(assetId)) return null;
      if (sources.has(assetId)) return sources.get(assetId);
      sources.set(assetId, null);
      read(assetId);
      return null;
    },
    dispose() {
      disposed = true;
      if (typeof cancel === 'function') {
        for (const timerId of timers.values()) {
          try { cancel(timerId); } catch { /* already cleared */ }
        }
      }
      timers.clear();
      sources.clear();
      failures.clear();
    },
  };
}

/** The avatar an answer shows: the one captured at send; older answers borrow the room Agent's while the name still matches. */
export function messageAuthorAvatar(message, author, roomProfile = null) {
  if (message?.role !== 'assistant') return null;
  const captured = displayProfileAvatar(message.authorAvatar);
  if (captured) return captured;
  return roomProfile?.avatar && typeof author === 'string' && author.trim() !== '' && typeof roomProfile.name === 'string' && roomProfile.name === author
    ? displayProfileAvatar(roomProfile.avatar) : null;
}

const authorName = (run, fallback) => {
  try {
    const clean = sanitizeDisplayName(run?.authorName);
    if (clean) return clean;
  } catch {}
  return sanitizeDisplayName(fallback) || 'Codex';
};

/**
 * One '[···] Agent 작업 중' row per busy run, in run order, each as the Agent
 * that run speaks as (captured at send), else the room Agent. Nothing while
 * 대표님 holds the native binding or the bridge cannot say. When several
 * Agents are at work in one room (or the room is a Board Thread), each row
 * also names its Agent above the bubble.
 */
export function agentWorkingRows(runs, opts = {}) {
  const { connected = true, held = false, roomName = 'Codex', roomAvatar = null, group = false } = opts && typeof opts === 'object' ? opts : {};
  if (held || !Array.isArray(runs)) return [];
  const rows = [];
  const seen = new Set();
  for (const run of runs) {
    try {
      if (!isRunBusy(run)) continue;
      const working = agentWorkingView(run, { connected });
      const runId = typeof run.runId === 'string' ? run.runId : '';
      const key = displayRunKey(run);
      if (!working || (key && seen.has(key))) continue;
      if (key) seen.add(key);
      rows.push({ runId, conversationId: run.conversationId || null, name: authorName(run, roomName), avatar: displayProfileAvatar(run.authorAvatar) || displayProfileAvatar(roomAvatar),
        state: working.state, text: working.text });
    } catch {}
  }
  const showName = group || new Set(rows.map(row => row.name)).size > 1;
  return rows.map(row => ({ ...row, showName }));
}

/**
 * The Agent to name on a Card header, from the BRW-13 run bindings that hold
 * the Card: a run allowed to act wins over one only reading; the run's own
 * author (captured at send) wins over the room Agent. Null when no live run
 * holds the Card or its Chat cannot be found.
 */
export function resolveCardAgentIdentity(entries, opts = {}) {
  const { threadFor, runsFor, roomProfileFor } = opts && typeof opts === 'object' ? opts : {};
  const ranked = (Array.isArray(entries) ? entries : []).filter(entry => {
    try { return Boolean(entry && typeof entry.clientThreadId === 'string' && entry.clientThreadId); } catch { return false; }
  }).sort((a, b) => Number(b.permission === 'interact') - Number(a.permission === 'interact'));
  for (const entry of ranked) {
    try {
      const thread = threadFor?.(entry.clientThreadId) || null;
      if (!thread) continue;
      const entryRunId = typeof entry.runId === 'string' && entry.runId ? entry.runId : '';
      const runs = runsFor?.(thread);
      const run = entryRunId && Array.isArray(runs) ? (runs.find(candidate => candidate?.runId === entryRunId) || null) : null;
      const room = roomProfileFor?.(thread) || null;
      return { name: authorName(run, sanitizeDisplayName(room?.name) || 'Codex'),
        avatar: displayProfileAvatar(run?.authorAvatar) || displayProfileAvatar(room?.avatar),
        runId: typeof entry.runId === 'string' ? entry.runId : '', threadId: typeof thread.id === 'string' ? thread.id : '',
        permission: entry.permission === 'interact' ? 'interact' : 'observe' };
    } catch { continue; }
  }
  return null;
}

/**
 * The chip beside the BRW-13 badge: the Agent's face and name while it works
 * on the Card, kept through '최근 … 활동 N건', gone when 대표님 holds the Card
 * or the badge is hidden. `remembered` is the identity shown while operating;
 * `remember` is what to keep for the next refresh.
 */
export function cardAgentIdentityView(badge, identity = null, remembered = null) {
  const mode = badge?.mode;
  if (mode !== 'operating' && mode !== 'recent') return { shown: false, name: '', avatar: null, remember: null };
  const current = identity || (mode === 'recent' ? remembered : null);
  if (!current || typeof current !== 'object') return { shown: false, name: '', avatar: null, remember: mode === 'recent' ? remembered : null };
  const name = sanitizeDisplayName(current.name);
  return { shown: true, name, avatar: current.avatar || null, remember: current };
}

// ── AGENT-05: the Agent badge on a File card ──
// A run's file changes name absolute paths; a File card connected to a
// verified project knows its root's absolute path. A card shows the Agent of
// a run only when that run ran in the same project (projectId and rootId) and
// one of its paths lies inside the card's root. A card opened on a picked
// folder, another project, or a root that needs reconnecting shows nothing:
// the badge never tells a run about cards outside its own project.
const MAX_TOUCHED_PATHS = 200;
const absolutePath = value => {
  if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('/') || UNSAFE_PATH_CHARS.test(value) || hasLoneSurrogate(value)) return null;
  const parts = value.split('/').slice(1);
  if (value.endsWith('/') && value !== '/') parts.pop();
  if (parts.some(part => !part || part === '.' || part === '..')) return null;
  return `/${parts.join('/')}`.normalize('NFC');
};
const idText = value => typeof value === 'string' && value.length > 0 && value.length <= 512 && !value.includes('\0');

/** Absolute paths a run's file changes name: fileChange activity details and verified file refs, deduplicated. */
export function runTouchedPaths(run) {
  const paths = [];
  const add = value => { const path = absolutePath(value); if (path && !paths.includes(path) && paths.length < MAX_TOUCHED_PATHS) paths.push(path); };
  let activities = [];
  try { activities = Array.isArray(run?.activities) ? run.activities : []; } catch { return paths; }
  for (const activity of activities) {
    try {
      if (activity?.kind !== 'fileChange') continue;
      for (const change of Array.isArray(activity.detail?.changes) ? activity.detail.changes : []) add(change?.path);
      for (const ref of Array.isArray(activity.sourceRefs) ? activity.sourceRefs : []) if (ref?.type === 'file') add(ref.target?.path);
    } catch {}
  }
  return paths;
}

/** The path below `root`, or null when it is not inside it (segment-wise; the root itself is not a file inside). */
export function pathInsideRoot(root, path) {
  const base = absolutePath(root), target = absolutePath(path);
  if (!base || !target) return null;
  const prefix = base === '/' ? '/' : `${base}/`;
  return target.startsWith(prefix) && target.length > prefix.length ? target.slice(prefix.length) : null;
}

/**
 * One badge per File card. runs: [{ runId, name, avatar, busy, project: { projectId, rootId } | null, paths }]
 * (paths from runTouchedPaths); cards: [{ cardId, scope: { projectId, rootId, rootPath } | null }].
 * A busy run wins over a finished one, then the run listed first. `files`
 * names up to three touched files below the root; `count` counts them all.
 */
export function fileCardAgentBadges(runs, cards) {
  const badges = [];
  for (const card of Array.isArray(cards) ? cards : []) {
    try {
      const scope = card?.scope;
      if (!idText(card?.cardId) || !idText(scope?.projectId) || !idText(scope?.rootId) || !absolutePath(scope?.rootPath)) continue;
      let best = null;
      for (const run of Array.isArray(runs) ? runs : []) {
        try {
          if (!run || run.project?.projectId !== scope.projectId || run.project?.rootId !== scope.rootId) continue;
          const inside = [...new Set((Array.isArray(run.paths) ? run.paths : []).map(path => pathInsideRoot(scope.rootPath, path)).filter(Boolean))];
          if (!inside.length) continue;
          const candidate = { run, inside, busy: run.busy === true };
          if (!best || (candidate.busy && !best.busy)) best = candidate;
        } catch {}
      }
      if (!best) continue;
      const name = sanitizeDisplayName(best.run.name) || 'Codex';
      badges.push({ cardId: card.cardId, runId: typeof best.run.runId === 'string' ? best.run.runId : '', name,
        avatar: displayProfileAvatar(best.run.avatar), busy: best.busy, count: best.inside.length, files: best.inside.slice(0, 3),
        text: `${name} · 파일 ${best.inside.length}개 ${best.busy ? '작업 중' : '작업함'}` });
    } catch {}
  }
  return badges;
}
