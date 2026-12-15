// Round m (L162, flag EGDESK_SCREEN_MAP, default off): a bounded summary of what the screen shows right now (windows and cards, open panels,
// the data-testid / aria-label of what is visible), sent to the bridge so it knows the runtime state. Read only: no DOM writes, no timers,
// no fetch (the surface sends it). Pure rules plus a reader that walks a DOM-like root; nothing here is shown to people.

export const SCREEN_MAP_FLAG = 'EGDESK_SCREEN_MAP';
export function screenMapEnabled(bridgeState) { return bridgeState?.capabilities?.screenMap === true; }
export const SCREEN_MAP_LIMITS = Object.freeze({ windows: 60, panels: 16, testids: 120, controls: 80, text: 120, id: 160, perWindowControls: 30 });
// L174: controls a person can press or type in, named by aria-label or title (they often have no testid).
const CONTROL_SELECTOR = 'button, a[href], input, select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="switch"], [role="option"]';

const WINDOW_SELECTOR = '.egd-desk-window, .egd-chat-card';
// Panels: a testid that names an open panel or dialog. Matches the surface's own names (chat-*-panel, settings-*, *-dialog, procedure-panel, ...).
const PANEL_RE = /(?:^|-)(?:panel|dialog|drawer|ontology)(?:-|$)|^settings-account$|^chat-membrain-ontology$/;
const MAX_DATE_MS = 8_640_000_000_000_000;
const clip = (value, max) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const px = value => { const n = typeof value === 'number' ? value : parseFloat(value); return Number.isFinite(n) ? n : 0; };

export function panelNameOf(testid) { return typeof testid === 'string' && PANEL_RE.test(testid) ? testid : null; }

/**
 * Pure: raw readings -> the capped summary. Input windows are in DOM order; z comes from style.zIndex, and the output lists them from the
 * back to the front (order = overlap order, the last one is on top).
 * raw = { reason, now, viewport:{width,height}, activeBoard, windows:[{id,kind,title,board,rect,z,selected,focused}], testids:[{testid,label}], controls:[{label,kind,windowId,rect}] }
 */
export function buildScreenSummary(raw, limits = SCREEN_MAP_LIMITS) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const all = (Array.isArray(input.windows) ? input.windows : []).map((w, index) => ({ w, index }));
  all.sort((a, b) => (px(a.w?.z) - px(b.w?.z)) || (a.index - b.index));
  const winCap = Number.isFinite(limits?.windows) && limits.windows >= 0 ? Math.floor(limits.windows) : SCREEN_MAP_LIMITS.windows;
  const windows = (winCap > 0 ? all.slice(-winCap) : []).map(({ w }, order) => ({
    id: clip(w?.id, limits.id), kind: clip(w?.kind, 40), title: clip(w?.title, limits.text), board: clip(w?.board, limits.text),
    rect: { x: Math.round(px(w?.rect?.x)), y: Math.round(px(w?.rect?.y)), width: Math.round(px(w?.rect?.width)), height: Math.round(px(w?.rect?.height)) },
    z: Math.round(px(w?.z)), order, selected: w?.selected === true, focused: w?.focused === true,
  }));
  const seenTestids = new Set();
  const panels = [];
  const testids = [];
  let truncated = all.length > winCap;
  for (const t of Array.isArray(input.testids) ? input.testids : []) {
    const testid = clip(t?.testid, limits.id);
    if (!testid) continue;
    const label = clip(t?.label, limits.text);
    const key = `${testid}\u0000${label}`;
    if (seenTestids.has(key)) continue;
    seenTestids.add(key);
    const panel = panelNameOf(testid);
    if (panel && !panels.includes(panel) && panels.length < limits.panels) panels.push(panel);
    if (testids.length < limits.testids) testids.push({ testid, label }); else truncated = true;
  }
  // L178: pick controls by what a person is looking at: (1) focused/selected windows, (2) other visible windows (front first), (3) outside any
  // window (toolbar, rail, top bar). Each bucket is in screen order (y, then x). A window keeps at most perWindowControls in the first pass so one
  // window cannot take all of the cap; leftover room is then filled from what was skipped, in the same priority order.
  const cands = [];
  const seenControls = new Set();
  for (const c of Array.isArray(input.controls) ? input.controls : []) {
    const label = clip(c?.label, limits.text);
    if (!label) continue;
    const rect = { x: Math.round(px(c?.rect?.x)), y: Math.round(px(c?.rect?.y)), width: Math.round(px(c?.rect?.width)), height: Math.round(px(c?.rect?.height)) };
    const windowId = clip(c?.windowId, limits.id);
    const key = `${label}\u0000${windowId}\u0000${rect.x},${rect.y}`;
    if (seenControls.has(key)) continue;
    seenControls.add(key);
    cands.push({ label, kind: clip(c?.kind, 20), windowId, rect });
  }
  const rank = new Map();
  windows.forEach((w, i) => { if (w.id && !rank.has(w.id)) rank.set(w.id, { tier: (w.focused || w.selected) ? 0 : 1, focused: w.focused ? 0 : 1, front: -i }); });
  // a control inside a window that is not in the window list (not read, or past the window cap) still belongs to a window: after the listed
  // windows (whose front is -i <= 0), before the controls outside any window
  const bucketOf = c => { const r = rank.get(c.windowId); return r ? [r.tier, r.focused, r.front] : c.windowId ? [1, 1, 1] : [2, 0, 0]; };
  const ordered = cands.map((c, i) => ({ c, i, b: bucketOf(c) })).sort((x, y) => (x.b[0] - y.b[0]) || (x.b[1] - y.b[1]) || (x.b[2] - y.b[2]) || (x.c.rect.y - y.c.rect.y) || (x.c.rect.x - y.c.rect.x) || (x.i - y.i));
  const perWindow = limits.perWindowControls > 0 ? limits.perWindowControls : limits.controls;
  const taken = new Map();
  const picked = new Set();
  for (const e of ordered) {
    if (picked.size >= limits.controls) break;
    const bucketKey = e.b[0] === 2 ? '' : e.c.windowId;
    if (e.b[0] !== 2 && (taken.get(bucketKey) || 0) >= perWindow) continue;
    taken.set(bucketKey, (taken.get(bucketKey) || 0) + 1);
    picked.add(e);
  }
  for (const e of ordered) { if (picked.size >= limits.controls) break; picked.add(e); }
  const controls = ordered.filter(e => picked.has(e)).map(e => e.c);
  if (cands.length > controls.length) truncated = true;
  return {
    reason: clip(input.reason, 24),
    capturedAt: typeof input.now === 'number' && Number.isFinite(input.now) && Math.abs(input.now) <= MAX_DATE_MS ? new Date(input.now).toISOString() : null,
    viewport: { width: Math.round(px(input.viewport?.width)), height: Math.round(px(input.viewport?.height)) },
    activeBoard: clip(input.activeBoard, limits.text), windows, panels, testids, controls, truncated,
  };
}

const visible = (node, view) => {
  if (!node || node.hidden === true) return false;
  let style = null;
  try { style = view?.getComputedStyle?.(node); } catch { return false; }
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  let r = null;
  try { r = node.getBoundingClientRect?.(); } catch { return false; }
  return !r || (r.width > 0 && r.height > 0);
};
const onScreen = (node, viewport) => {
  let r = null;
  try { r = node.getBoundingClientRect?.(); } catch { return false; }
  if (!r || !viewport.width || !viewport.height) return true;
  return r.right > 0 && r.bottom > 0 && r.left < viewport.width && r.top < viewport.height;
};

/**
 * Reads a DOM-like root. ctx = { view (window), reason, now, boardOf(element) -> title|'' , titleOf(element) -> text|'', activeBoard, selectedIds:Set|array, focusedId }.
 * Bounded: at most 4x the testid limit of elements are looked at.
 */
export function readScreenSummary(root, ctx = {}, limits = SCREEN_MAP_LIMITS) {
  const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
  const view = safeCtx.view || null;
  const viewport = { width: view?.innerWidth || 0, height: view?.innerHeight || 0 };
  if (!root || typeof root.querySelectorAll !== 'function') {
    return buildScreenSummary({ reason: safeCtx.reason, now: safeCtx.now, viewport, activeBoard: safeCtx.activeBoard, windows: [], testids: [], controls: [] }, limits);
  }
  const selected = new Set(safeCtx.selectedIds || []);
  const windows = [];
  for (const node of Array.from(root.querySelectorAll(WINDOW_SELECTOR))) {
    if (windows.length >= limits.windows * 2) break;
    if (!visible(node, view) || !onScreen(node, viewport)) continue;
    if (windows.some(w => w.id === node.id && node.id)) continue;
    const r = node.getBoundingClientRect?.() || {};
    windows.push({
      id: node.id || '', kind: node.dataset?.deskWindowKind || (node.classList?.contains('egd-chat-card') ? 'chat' : ''),
      title: safeCtx.titleOf?.(node) || node.getAttribute?.('aria-label') || '', board: safeCtx.boardOf?.(node) || '',
      rect: { x: r.left, y: r.top, width: r.width, height: r.height }, z: node.style?.zIndex,
      selected: selected.has(node.id) || node.getAttribute?.('aria-selected') === 'true',
      focused: (!!safeCtx.focusedId && safeCtx.focusedId === node.id) || (typeof node.contains === 'function' && !!view?.document?.activeElement && node.contains(view.document.activeElement)),
    });
  }
  const testids = [];
  let looked = 0;
  for (const node of Array.from(root.querySelectorAll('[data-testid], [aria-label]'))) {
    if (++looked > limits.testids * 4) break;
    const testid = node.dataset?.testid || node.getAttribute?.('data-testid') || '';
    const label = node.getAttribute?.('aria-label') || '';
    if (!testid && !label) continue;
    if (!visible(node, view) || !onScreen(node, viewport)) continue;
    // aria-label without a testid is listed under an empty testid only through its label, so the testid field is the stable key.
    if (testid) testids.push({ testid, label });
  }
  const controls = [];
  let lookedControls = 0;
  for (const node of Array.from(root.querySelectorAll(CONTROL_SELECTOR))) {
    if (++lookedControls > limits.controls * 10) break;
    if (controls.length >= limits.controls * 5) break;
    const label = node.getAttribute?.('aria-label') || node.getAttribute?.('title') || '';
    if (!clip(label, 1)) continue;
    if (!visible(node, view) || !onScreen(node, viewport)) continue;
    const r = node.getBoundingClientRect?.() || {};
    const owner = typeof node.closest === 'function' ? node.closest(WINDOW_SELECTOR) : null;
    controls.push({ label, kind: node.getAttribute?.('role') || String(node.tagName || '').toLowerCase(), windowId: owner?.id || '', rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
  }
  return buildScreenSummary({ reason: safeCtx.reason, now: safeCtx.now, viewport, activeBoard: safeCtx.activeBoard, windows, testids, controls }, limits);
}
