// Round m (L184, pref egdesk.design.virtual, boolean): the 'virtual' look of the Desk. On puts one class on the window
// root; every rule of the look lives under that class at the end of eg-desk-surface.uc.css (docs/design/VIRTUAL_DESIGN.md). Off leaves
// the root and every existing rule untouched.
// User decision 12-01 16:00: the look is the canonical default (on). Off only when the pref is explicitly false, or the bridge
// reports capabilities.designVirtual === false (EGDESK_DESIGN_VIRTUAL=off). An explicit pref true wins over a capability false. Pure: takes a prefs-like object and a root element; no DOM lookups, no timers, no words.
export const DESIGN_VIRTUAL_PREF = 'egdesk.design.virtual';
export const DESIGN_VIRTUAL_CLASS = 'egd-design-virtual';

// Firefox's own sheet for this page (global-shared.css) styles every button, input, textarea and heading by element name. It is a page sheet and
// the look is a user sheet, and a page rule beats a normal user rule whatever its weight, so our text sizes, weights, padding and quiet field
// edges were written but never shown. This page sheet hands exactly those values back (revert) inside Desk elements. It needs the look's class,
// so with the look off nothing in it matches; Firefox's own panels are outside Desk elements and keep their style.
const INSIDE_DESK = ':root.egd-design-virtual :is([class*="egd-"], [id*="egd-"], :is([class*="egd-"], [id*="egd-"]):not(:root) *):not(.cm-editor *, .xterm *)';
export const DESK_CONTROL_SHEET = [
  '@namespace url("http://www.w3.org/1999/xhtml");',
  `${INSIDE_DESK}:is(button, input, select, textarea, h1, h2, h3) { font: revert; }`,
  `${INSIDE_DESK}:is(input:not([type="radio"], [type="checkbox"], [type="range"]), textarea) { appearance: revert; margin: revert; padding: revert; border: revert; border-radius: revert; background-color: revert; color: revert; }`,
  // A field you choose from keeps Firefox's arrow and the room beside it; only its box is ours.
  `${INSIDE_DESK}:is(select:not([size], [multiple])) { margin: revert; border: revert; border-radius: revert; background-color: revert; color: revert; }`,
  `${INSIDE_DESK}:is(input, select, textarea) { outline: revert; outline-offset: revert; }`,
].join('\n');
const sheetLoaded = new WeakSet();
function loadDeskControlSheet(rootEl) {
  const view = rootEl?.ownerDocument?.defaultView, utils = view?.windowUtils;
  if (typeof utils?.loadSheetUsingURIString !== 'function' || sheetLoaded.has(view)) return;
  sheetLoaded.add(view);
  utils.loadSheetUsingURIString('data:text/css;charset=utf-8,' + encodeURIComponent(DESK_CONTROL_SHEET), utils.AUTHOR_SHEET);
}

/** The pref as a tri-state: true / false when explicitly set to that boolean, null when unset, unreadable, or another type. */
function prefState(prefs) {
  try {
    // Round n (Main): the real pref service turns a second argument into a boolean (an object reads as true), so an unset pref read with a
    // fallback looked explicitly on and EGDESK_DESIGN_VIRTUAL=off could never turn the look off. Where the service can say the type, ask it first.
    if (typeof prefs?.getPrefType === 'function' && prefs.getPrefType(DESIGN_VIRTUAL_PREF) !== (Number.isInteger(prefs.PREF_BOOL) ? prefs.PREF_BOOL : 128)) return null;
    const marker = {};
    const value = prefs?.getBoolPref?.(DESIGN_VIRTUAL_PREF, marker);
    return value === true ? true : value === false ? false : null;
  } catch { return null; }
}

/** On unless the pref is explicitly false (12-01 default on). Unset, unreadable or any other type reads as on. */
export function readDesignVirtual(prefs) {
  return prefState(prefs) !== false;
}

/** On by default. Off when the pref is explicitly false, or the capability is false (EGDESK_DESIGN_VIRTUAL=off) and the pref is not explicitly true. */
export function designVirtualOn(prefs, capability) {
  const pref = prefState(prefs);
  if (pref === true) return true;
  if (pref === false) return false;
  return capability !== false;
}

/** Puts or removes the one class. Returns whether the look is on. Never touches anything else on the root. */
export function applyDesignVirtual(rootEl, on) {
  const next = on === true;
  try {
    if (next) { loadDeskControlSheet(rootEl); rootEl?.classList?.add(DESIGN_VIRTUAL_CLASS); }
    else if (rootEl?.classList?.contains(DESIGN_VIRTUAL_CLASS)) rootEl.classList.remove(DESIGN_VIRTUAL_CLASS);
  } catch {}
  return next;
}

/**
 * Applies the pref now and follows later changes. Returns stop(), which removes the observer (the class stays as it is).
 * prefs without addObserver still get the start value. onUnload(fn) lets the host register stop for window unload.
 */
export function watchDesignVirtual({ prefs, rootEl, onUnload } = {}) {
  let capability = null; // null = not reported
  const listeners = new Set();
  const sync = () => {
    const before = isOn(), on = applyDesignVirtual(rootEl, designVirtualOn(prefs, capability));
    if (isOn() !== before) for (const listener of [...listeners]) { try { listener(); } catch {} }
    return on;
  };
  // The class changes only in sync(), so a part that must redraw is told from there; one more watcher on the root would wake on every other class.
  const onChange = listener => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  // Round m (L187): the bridge capability may arrive after the start; each report re-applies (the pref still counts). Returns whether the look is on.
  const setCapability = value => { capability = value === true ? true : value === false ? false : null; return sync(); };
  // Lane n-memo2: what the root shows now, for words that differ with the look (the memo question bubble). Reads only.
  const isOn = () => { try { return rootEl?.classList?.contains(DESIGN_VIRTUAL_CLASS) === true; } catch { return false; } };
  sync();
  if (typeof prefs?.addObserver !== 'function' || typeof prefs?.removeObserver !== 'function') return Object.assign(() => {}, { setCapability, isOn, onChange });
  const observer = { observe(_subject, topic, name) { if (topic === 'nsPref:changed' && name === DESIGN_VIRTUAL_PREF) sync(); } };
  let attached = false;
  try { prefs.addObserver(DESIGN_VIRTUAL_PREF, observer); attached = true; } catch {}
  const stop = () => { if (!attached) return; attached = false; try { prefs.removeObserver(DESIGN_VIRTUAL_PREF, observer); } catch {} };
  if (attached) { try { onUnload?.(stop); } catch {} }
  return Object.assign(stop, { setCapability, isOn, onChange });
}
