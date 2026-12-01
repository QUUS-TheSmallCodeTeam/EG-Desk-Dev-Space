// Round m (L184, pref egdesk.design.virtual, boolean, default off): the 'virtual' look of the Desk. On puts one class on the window
// root; every rule of the look lives under that class at the end of eg-desk-surface.uc.css (docs/design/VIRTUAL_DESIGN.md). Off leaves
// the root and every existing rule untouched. Pure: takes a prefs-like object and a root element; no DOM lookups, no timers, no words.
export const DESIGN_VIRTUAL_PREF = 'egdesk.design.virtual';
export const DESIGN_VIRTUAL_CLASS = 'egd-design-virtual';

/** true only for an explicit boolean true; unset, unreadable or any other type is off. */
export function readDesignVirtual(prefs) {
  try { return prefs?.getBoolPref?.(DESIGN_VIRTUAL_PREF, false) === true; } catch { return false; }
}

/** Puts or removes the one class. Returns whether the look is on. Never touches anything else on the root. */
export function applyDesignVirtual(rootEl, on) {
  const next = on === true;
  try {
    if (next) rootEl?.classList?.add(DESIGN_VIRTUAL_CLASS);
    else if (rootEl?.classList?.contains(DESIGN_VIRTUAL_CLASS)) rootEl.classList.remove(DESIGN_VIRTUAL_CLASS);
  } catch {}
  return next;
}

/**
 * Applies the pref now and follows later changes. Returns stop(), which removes the observer (the class stays as it is).
 * prefs without addObserver still get the start value. onUnload(fn) lets the host register stop for window unload.
 */
export function watchDesignVirtual({ prefs, rootEl, onUnload } = {}) {
  const sync = () => applyDesignVirtual(rootEl, readDesignVirtual(prefs));
  sync();
  if (typeof prefs?.addObserver !== 'function' || typeof prefs?.removeObserver !== 'function') return () => {};
  const observer = { observe(_subject, topic, name) { if (topic === 'nsPref:changed' && name === DESIGN_VIRTUAL_PREF) sync(); } };
  let attached = false;
  try { prefs.addObserver(DESIGN_VIRTUAL_PREF, observer); attached = true; } catch {}
  const stop = () => { if (!attached) return; attached = false; try { prefs.removeObserver(DESIGN_VIRTUAL_PREF, observer); } catch {} };
  if (attached) { try { onUnload?.(stop); } catch {} }
  return stop;
}
