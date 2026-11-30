// Timers for modules read with ChromeUtils.importESModule. Firefox's system scope (no { global: 'current' }) has no setTimeout or
// clearTimeout; round j found two features failing on that (EGDeskMembrainOntology's job poll, EGDeskCardSleep's wake frame) while the
// node tests passed, because node has them. Node and windows have them on globalThis; the system scope gets them from Timer.sys.mjs.
// With neither, setSystemTimeout throws, so a caller's own fallback runs.
export function systemTimers(scope = globalThis) {
  if (typeof scope?.setTimeout === 'function' && typeof scope?.clearTimeout === 'function') {
    return { setTimeout: scope.setTimeout.bind(scope), clearTimeout: scope.clearTimeout.bind(scope) };
  }
  try {
    const timer = scope?.ChromeUtils?.importESModule?.('resource://gre/modules/Timer.sys.mjs');
    if (typeof timer?.setTimeout === 'function' && typeof timer?.clearTimeout === 'function') return { setTimeout: timer.setTimeout, clearTimeout: timer.clearTimeout };
  } catch { /* no timer here */ }
  return null;
}
export function setSystemTimeout(fn, ms) {
  const timers = systemTimers();
  if (!timers) throw new Error('no timer in this scope');
  return timers.setTimeout(fn, ms);
}
export function clearSystemTimeout(id) {
  const timers = systemTimers();
  if (timers) timers.clearTimeout(id);
}
