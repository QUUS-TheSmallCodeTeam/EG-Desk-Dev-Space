// L42 (round d, temporary name; flag egdesk.perf.sleepHiddenCards, default on).
// A Browser card whose page is off the screen or shown very small is put to sleep: Firefox treats an inactive
// <browser> like a background tab (timers throttled, requestAnimationFrame and painting stopped). Nothing here
// draws UI or text. The decision is pure so it can be tested without Firefox.

export const SLEEP_BELOW = Object.freeze({ width: 560, height: 350 }); // visible part on screen, in CSS px
export const WAKE_AT = Object.freeze({ width: 640, height: 400 });     // larger than SLEEP_BELOW: hysteresis
// L48: size alone trapped a card that dominates the screen (1070x398 stayed asleep: 2 px under WAKE_AT.height).
// Dominance is the visible area as a fraction of the viewport; wake limit > sleep limit keeps hysteresis.
export const SLEEP_AREA_BELOW = 0.2;   // small AND under 20% of the viewport -> sleep
export const WAKE_AREA_AT = 0.25;      // 25% of the viewport or more -> wake, whatever the aspect ratio
// `scale` is the CANVAS zoom (state.zoom), not the browser element's own ratio: the page is scaled again inside the card
// (about 0.53x), so element width / offsetWidth reads ~0.2 at canvas zoom 0.376 and ~0.53 at 1.0. Below 0.5 the page is
// unreadable, so the card sleeps with its last frame shown; wake needs 0.58 (a wide band, zoom animates through it).
export const SLEEP_SCALE_BELOW = 0.5;
export const WAKE_SCALE_AT = 0.58;
export const CAPTURE_GRACE_MS = 6000;   // a card whose first snapshot keeps failing (not painted yet) stays awake this long, then sleeps blank
export const SLEEP_DELAY_MS = 2000;
export const WAKE_DELAY_MS = 300;
export const TICK_MS = 500;
export const TOOL_GRACE_MS = 10000;
export const FRAME_MAX_PIXELS = 1500000;   // snapshot budget per sleeping card
export const FRAME_REMOVE_DELAY_MS = 150;  // keep the frame until the live page has repainted

const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CONTROL_BIDI_STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const KO_SECRET_LABELS = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키'];
const KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const KO_SECRET_RE = new RegExp(
  `(?<![0-9](?:[kKmM]|${KO_COUNT_UNIT})?)(?:${[...new Set(KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:token|key|url|redacted|REDACTED)\\])\\S+`,
  'g',
);
const SECRET_PATTERNS = [
  ['[key]', /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY[A-Z ]{0,20}-----|$)/g],
  ['[key]', /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi],
  ['[key]', /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g],
  ['[key]', /\bxox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g],
  ['[key]', /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9_])/g],
  ['[key]', /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi],
  ['[url]', /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,24}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{0,256}@[^\s)"'`,]*/gi],
  ['[token]', /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi],
  ['[token]', /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g],
  ['[token]', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}={0,2}(?![A-Za-z0-9_=-])/g],
  ['[token]', /\b(?:set-)?cookie[ \t]*:[ \t]*(?:[A-Za-z0-9_.-]+=[^\s;"']*(?:;[ \t]*[A-Za-z0-9_.-]+=[^\s;"']*)*|[^\s;"'\r\n]+)/gi],
  ['[token]', /\bBearer[ \t]{1,8}[A-Za-z0-9._~+/=-]{8,}/gi],
  ['[token]', /\b(?:bearer|token|password|passwd|secret|api[_-]?key|cookie)[ \t]{0,4}[:=][ \t]{0,4}\S+/gi],
  ['[token]', KO_SECRET_RE],
];
const safeProp = (obj, key) => {
  if (!obj || typeof obj !== 'object') return undefined;
  try { return obj[key]; } catch { return undefined; }
};
const safeStr = value => {
  if (typeof value === 'string') return value;
  if (value == null || typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
};
const redactErrMsg = value => {
  let out = safeStr(value)
    .replace(/\b(Bearer|Basic)[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gi, '$1 ')
    .replace(CONTROL_BIDI_STRIP_RE, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  for (const [mark, re] of SECRET_PATTERNS) out = out.replace(re, mark);
  const cleaned = out.replace(/[\r\n\t]+/g, ' ').trim();
  if (cleaned.length <= 120) return cleaned;
  let cut = 120;
  if (cut > 0) {
    const last = cleaned.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  }
  return cleaned.slice(0, cut);
};

export function visibleSize(rect, viewport) {
  try {
    if (!rect || !viewport || typeof rect !== 'object' || typeof viewport !== 'object') return { width: 0, height: 0 };
    const { left, right, top, bottom } = rect;
    const { width: vw, height: vh } = viewport;
    if (![left, right, top, bottom, vw, vh].every(v => typeof v === 'number' && Number.isFinite(v)) || vw <= 0 || vh <= 0) {
      return { width: 0, height: 0 };
    }
    const width = Math.min(right, vw) - Math.max(left, 0);
    const height = Math.min(bottom, vh) - Math.max(top, 0);
    if (!Number.isFinite(width) || !Number.isFinite(height)) return { width: 0, height: 0 };
    return { width: Math.max(0, width), height: Math.max(0, height) };
  } catch {
    return { width: 0, height: 0 };
  }
}

// scale: canvas zoom, or null/undefined when unknown (then ignored).
// sleptScale: canvas zoom when the card went to sleep, or null/undefined when unknown.
// A card put to sleep for unreadable zoom (< SLEEP_SCALE_BELOW) wakes once zoom is readable again
// (>= WAKE_SCALE_AT) whenever it would stay awake at that zoom (not small, or area >= SLEEP_AREA_BELOW),
// avoiding a low-resolution snapshot trap after a 100% -> 20% -> 100% round-trip while keeping
// fixed-zoom panning hysteresis intact.
export function sleepVerdict(opts = {}) {
  if (!opts || typeof opts !== 'object') return 'keep';
  const rect = safeProp(opts, 'rect');
  const viewport = safeProp(opts, 'viewport');
  const asleep = safeProp(opts, 'asleep') === true;
  const scale = safeProp(opts, 'scale') ?? null;
  const sleptScale = safeProp(opts, 'sleptScale') ?? null;
  const v = visibleSize(rect, viewport);
  const vw = safeProp(viewport, 'width');
  const vh = safeProp(viewport, 'height');
  const rawArea = typeof vw === 'number' && typeof vh === 'number' && Number.isFinite(vw) && Number.isFinite(vh) && vw > 0 && vh > 0
    ? (v.width * v.height) / (vw * vh) : 0;
  const area = Number.isFinite(rawArea) ? rawArea : 0;
  const known = typeof scale === 'number' && Number.isFinite(scale) && scale > 0;
  const small = v.width < SLEEP_BELOW.width || v.height < SLEEP_BELOW.height;
  if (asleep) {
    const readable = !known || scale >= WAKE_SCALE_AT;
    const sleptLowScale = typeof sleptScale === 'number' && Number.isFinite(sleptScale) && sleptScale > 0 && sleptScale < SLEEP_SCALE_BELOW;
    const zoomedBack = known && scale >= WAKE_SCALE_AT && sleptLowScale;
    const big = (v.width >= WAKE_AT.width && v.height >= WAKE_AT.height) || area >= WAKE_AREA_AT
      || (zoomedBack && (!small || area >= SLEEP_AREA_BELOW));
    return readable && big ? 'wake' : 'keep';
  }
  if (known && scale < SLEEP_SCALE_BELOW) return 'sleep';
  return small && area < SLEEP_AREA_BELOW ? 'sleep' : 'keep';
}

// Firefox switches: docShellIsActive (BrowsingContext.isActive: timers/rAF/visibility) and renderLayers (painting).
export function setBrowserAwake(browser, awake) {
  if (!browser || typeof browser !== 'object') return false;
  try {
    if (typeof browser.docShellIsActive !== 'boolean') return false;
    if (awake) { browser.renderLayers = true; browser.docShellIsActive = true; }
    else { browser.docShellIsActive = false; browser.renderLayers = false; }
    return true;
  } catch { return false; }
}

// ---- last-frame snapshot shown while a card sleeps (no text, no UI). All browser/DOM access is injected or duck-typed, so it is testable. ----
// Returns { bitmap, width, height } or { error: string } (then the card sleeps blank after CAPTURE_GRACE_MS of retries).
// rect null = the currently visible viewport of the top document, in CSS px times scale (Gecko WindowGlobalParent.drawSnapshot(DOMRect? ...)).
// DOMRect is an interface, not a dictionary: a plain {x,y,w,h} throws TypeError, so no rect is passed.
export async function captureSleepFrame(browser, opts = {}) {
  try {
    const safeOpts = opts && typeof opts === 'object' ? opts : {};
    const rawDpr = safeProp(safeOpts, 'dpr');
    const rawMaxPixels = safeProp(safeOpts, 'maxPixels');
    const rawBackground = safeProp(safeOpts, 'background');
    const dpr = typeof rawDpr === 'number' && Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(rawDpr, 16) : 1;
    const maxPixels = typeof rawMaxPixels === 'number' && Number.isFinite(rawMaxPixels) && rawMaxPixels > 0 ? rawMaxPixels : FRAME_MAX_PIXELS;
    const background = rawBackground === undefined ? 'white' : rawBackground;

    const wgp = browser?.browsingContext?.currentWindowGlobal;
    const cw = browser?.clientWidth, ch = browser?.clientHeight; // layout px of the page area
    if (!wgp || typeof wgp.drawSnapshot !== 'function') return { error: 'no-window-global' };
    if (typeof cw !== 'number' || typeof ch !== 'number' || !Number.isFinite(cw) || !Number.isFinite(ch) || !(cw > 0) || !(ch > 0)) return { error: 'no-size' };
    if (browser.webProgress?.isLoadingDocument === true) return { error: 'loading' };
    const onScreen = browser.getBoundingClientRect();
    const screenW = onScreen?.width;
    if (typeof screenW !== 'number' || !Number.isFinite(screenW) || !(screenW > 0)) return { error: 'scale-too-small' };
    let scale = Math.min(1, (screenW * dpr) / cw);
    scale = Math.min(scale, Math.sqrt(maxPixels / (cw * ch)));
    if (!Number.isFinite(scale) || !(scale > 0.02)) return { error: 'scale-too-small' };
    const bg = typeof background === 'string' && background.trim() ? background.trim() : 'white';
    const bitmap = await wgp.drawSnapshot(null, scale, bg);
    if (!bitmap) return { error: 'empty-bitmap' };
    if (!Number.isFinite(bitmap.width) || !Number.isFinite(bitmap.height) || !(bitmap.width > 0) || !(bitmap.height > 0)) {
      try { bitmap.close?.(); } catch {}
      return { error: 'empty-bitmap' };
    }
    return { bitmap, width: bitmap.width, height: bitmap.height };
  } catch (error) {
    const errName = redactErrMsg(safeProp(error, 'name')) || 'Error';
    const errMsg = redactErrMsg(safeProp(error, 'message') ?? error) || 'unknown';
    return { error: `${errName}: ${errMsg}` };
  }
}

export function showSleepFrame(browser, frame) {
  let canvas = null;
  try {
    if (!browser || typeof browser !== 'object' || !frame || typeof frame !== 'object') return false;
    if (!Number.isFinite(frame.width) || !Number.isFinite(frame.height) || frame.width <= 0 || frame.height <= 0 || !frame.bitmap) return false;
    const doc = browser.ownerDocument;
    if (!doc || typeof doc.createElementNS !== 'function' || !browser.parentNode?.appendChild) return false;
    removeSleepFrame(browser);
    canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
    canvas.width = frame.width; canvas.height = frame.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no-2d-context');
    ctx.drawImage(frame.bitmap, 0, 0);
    try { frame.bitmap.close?.(); } catch {}
    canvas.setAttribute('data-egd-sleep-frame', '');
    const ol = Number.isFinite(browser.offsetLeft) ? browser.offsetLeft : 0;
    const ot = Number.isFinite(browser.offsetTop) ? browser.offsetTop : 0;
    const ow = Number.isFinite(browser.offsetWidth) && browser.offsetWidth >= 0 ? browser.offsetWidth : 0;
    const oh = Number.isFinite(browser.offsetHeight) && browser.offsetHeight >= 0 ? browser.offsetHeight : 0;
    canvas.style.cssText = 'position:absolute;pointer-events:none;z-index:2;'
      + 'left:' + ol + 'px;top:' + ot + 'px;width:' + ow + 'px;height:' + oh + 'px;';
    browser.parentNode.appendChild(canvas);
    browser._egdSleepFrame = canvas;
    return true;
  } catch (error) {
    try { safeProp(frame, 'bitmap')?.close?.(); } catch {}
    if (canvas) { try { canvas.width = 0; canvas.height = 0; canvas.remove?.(); } catch {} }
    if (browser && typeof browser === 'object') {
      try { browser._egdSleepError = 'show: ' + (redactErrMsg(safeProp(error, 'message') ?? error) || 'unknown'); } catch {}
    }
    return false;
  }
}

export function removeSleepFrame(browser) {
  try {
    const canvas = browser?._egdSleepFrame;
    if (!canvas) return false;
    browser._egdSleepFrame = null;
    try { canvas.width = 0; canvas.height = 0; canvas.remove(); } catch {} // width 0 frees the backing store at once
    return true;
  } catch {
    return false;
  }
}

// Sleep = capture, show the frame, then deactivate. Wake = activate, then drop the frame after the page repainted.
export async function sleepBrowserWithFrame(browser, opts = {}) {
  const frame = await captureSleepFrame(browser, opts);
  if (frame.bitmap) {
    if (showSleepFrame(browser, frame)) {
      if (browser && typeof browser === 'object') { try { browser._egdSleepError = ''; } catch {} }
      return { framed: true };
    }
    const err = safeProp(browser, '_egdSleepError') || 'show-failed';
    return { framed: false, error: err };
  }
  const err = frame.error || 'unknown';
  if (browser && typeof browser === 'object') { try { browser._egdSleepError = err; } catch {} }
  return { framed: false, error: err };
}
/**
 * systemTimer(scope?) → setTimeout-like function or null. A .sys.mjs loaded by ChromeUtils.importESModule has no window, and a bare setTimeout
 * is undefined in Firefox's system scope (round j audit, Marionette: the wake frame was dropped at once, the repaint wait never ran).
 * Node and windows have scope.setTimeout; the system scope gets it from Timer.sys.mjs.
 */
export function systemTimer(scope = globalThis) {
  if (typeof scope?.setTimeout === 'function') return scope.setTimeout.bind(scope);
  try { return scope?.ChromeUtils?.importESModule?.('resource://gre/modules/Timer.sys.mjs')?.setTimeout ?? null; } catch { return null; }
}
const defaultSetTimer = (fn, ms) => { const timer = systemTimer(); if (!timer) throw new Error('no timer'); return timer(fn, ms); };
export function wakeBrowserWithFrame(browser, opts = {}) {
  const { setTimer = defaultSetTimer, delay = FRAME_REMOVE_DELAY_MS } = opts && typeof opts === 'object' ? opts : {};
  const canvas = safeProp(browser, '_egdSleepFrame');
  if (!canvas) return;
  const safeDelay = typeof delay === 'number' && Number.isFinite(delay) && delay >= 0 && delay <= 60_000 ? delay : FRAME_REMOVE_DELAY_MS;
  try { setTimer(() => { if (safeProp(browser, '_egdSleepFrame') === canvas) removeSleepFrame(browser); }, safeDelay); } catch { removeSleepFrame(browser); }
}

// cards(): [{ id, rect, scale?(), excluded(): boolean, setAwake(boolean), prepareSleep?(): Promise }]
// prepareSleep runs before the card is deactivated (snapshot); failure or a changed mind (woken/removed meanwhile) is handled here.
// onForget(id): a card that vanished while asleep (closed) -> release what was kept for it.
export function createCardSleeper(opts = {}) {
  const { cards = () => [], viewport = () => null, now = () => Date.now(), onForget = null } = opts && typeof opts === 'object' ? opts : {};
  const known = new Map(); // id -> { asleep, since, verdict, sleptScale }
  const safeNow = () => {
    try { const t = typeof now === 'function' ? now() : Date.now(); return typeof t === 'number' && Number.isFinite(t) ? t : NaN; }
    catch { return NaN; }
  };
  const wake = (id, entry, card) => { entry.token = (entry.token || 0) + 1; entry.preparing = false; entry.failedAt = 0; entry.sleptScale = null; if (entry.asleep) { entry.asleep = false; try { card.setAwake(true); } catch {} } entry.since = 0; entry.verdict = 'keep'; };
  return {
    tick() {
      let list = [], vp = null;
      try { list = typeof cards === 'function' ? (cards() || []) : []; } catch { list = []; }
      if (!Array.isArray(list)) list = [];
      const t = safeNow();
      try { vp = typeof viewport === 'function' ? viewport() : null; } catch { vp = null; }
      const live = new Set();
      for (const card of list) {
        if (!card || typeof card !== 'object') continue;
        const cardId = safeProp(card, 'id');
        if (cardId == null || (typeof cardId === 'string' && (!cardId || PROTO_KEYS.has(cardId)))) continue;
        live.add(cardId);
        const entry = known.get(cardId) || { asleep: false, since: 0, verdict: 'keep', sleptScale: null };
        known.set(cardId, entry);
        try {
          if (typeof card.excluded === 'function' && card.excluded()) { wake(cardId, entry, card); continue; }
          const scale = typeof card.scale === 'function' ? card.scale() : null;
          const rect = typeof card.rect === 'function' ? card.rect() : null;
          const verdict = sleepVerdict({ rect, viewport: vp, asleep: entry.asleep, scale, sleptScale: entry.sleptScale });
          if (entry.preparing) {
            if (verdict !== 'sleep') {
              entry.token = (entry.token || 0) + 1; entry.preparing = false; entry.failedAt = 0; entry.since = 0; entry.verdict = 'keep';
            }
            continue;
          }
          if (verdict === 'keep') { entry.since = 0; entry.verdict = 'keep'; entry.failedAt = 0; continue; }
          if (!Number.isFinite(t)) continue;
          if (entry.verdict !== verdict || (entry.since !== -Infinity && t < entry.since)) { entry.verdict = verdict; entry.since = t; }
          const need = verdict === 'sleep' ? SLEEP_DELAY_MS : WAKE_DELAY_MS;
          if (entry.since !== -Infinity && t - entry.since < need) continue;
          if (verdict === 'sleep') {
            const sleepScale = typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : null;
            const doSleep = () => { entry.asleep = true; entry.sleptScale = sleepScale; try { card.setAwake(false); } catch {} };
            if (typeof card.prepareSleep === 'function') {
              const token = entry.token = (entry.token || 0) + 1; entry.preparing = true;
              const finish = (r) => {
                if (entry.token !== token || known.get(cardId) !== entry) {
                  if (r && r.framed === true && known.get(cardId) === entry && !entry.asleep) {
                    try { card.setAwake(true); } catch {}
                  }
                  return;
                }
                entry.preparing = false;
                if (r && r.framed === false) { // not painted yet or capture failed: stay awake and retry on the next tick, up to CAPTURE_GRACE_MS
                  const cur = safeNow();
                  if (!Number.isFinite(cur)) { entry.verdict = 'sleep'; entry.since = -Infinity; return; }
                  entry.failedAt = entry.failedAt || cur;
                  if (cur < entry.failedAt) entry.failedAt = cur;
                  if (cur - entry.failedAt < CAPTURE_GRACE_MS) { entry.verdict = 'sleep'; entry.since = -Infinity; return; }
                }
                entry.failedAt = 0; doSleep();
              };
              let p; try { p = Promise.resolve(card.prepareSleep()); } catch { p = Promise.resolve(); }
              p.then(finish, finish);
            } else doSleep();
          }
          else wake(cardId, entry, card);
          entry.since = 0; entry.verdict = 'keep';
        } catch {}
      }
      for (const id of [...known.keys()]) if (!live.has(id)) { known.delete(id); if (onForget) { try { onForget(id); } catch {} } }
    },
    wakeNow(card) {
      const cardId = safeProp(card, 'id');
      if (cardId == null) return;
      const entry = known.get(cardId);
      if (entry) wake(cardId, entry, card);
    },
    isAsleep: (id) => known.get(id)?.asleep === true,
    states: () => [...known.entries()].map(([id, e]) => ({ id, asleep: e.asleep === true, preparing: e.preparing === true })),
  };
}
