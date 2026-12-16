// Timers for modules read with ChromeUtils.importESModule. Firefox's system scope (no { global: 'current' }) has no setTimeout or
// clearTimeout; round j found two features failing on that (EGDeskMembrainOntology's job poll, EGDeskCardSleep's wake frame) while the
// node tests passed, because node has them. Node and windows have them on globalThis; the system scope gets them from Timer.sys.mjs.
// With neither, setSystemTimeout throws, so a caller's own fallback runs.
const MAX_SYSTEM_TIMEOUT_MS = 2147483647;
export function systemTimers(scope = globalThis) {
  try {
    if (typeof scope?.setTimeout === 'function' && typeof scope?.clearTimeout === 'function') {
      return { setTimeout: scope.setTimeout.bind(scope), clearTimeout: scope.clearTimeout.bind(scope) };
    }
  } catch { /* unreadable scope */ }
  try {
    const timer = scope?.ChromeUtils?.importESModule?.('resource://gre/modules/Timer.sys.mjs');
    if (typeof timer?.setTimeout === 'function' && typeof timer?.clearTimeout === 'function') return { setTimeout: timer.setTimeout, clearTimeout: timer.clearTimeout };
  } catch { /* no timer here */ }
  return null;
}
export function setSystemTimeout(fn, ms) {
  if (typeof fn !== 'function') throw new TypeError('setSystemTimeout requires a function');
  const timers = systemTimers();
  if (!timers) throw new Error('no timer in this scope');
  const delay = Number.isFinite(ms) ? Math.max(0, Math.min(MAX_SYSTEM_TIMEOUT_MS, Math.trunc(ms))) : 0;
  return timers.setTimeout(fn, delay);
}
export function clearSystemTimeout(id) {
  const timers = systemTimers();
  if (timers) timers.clearTimeout(id);
}
