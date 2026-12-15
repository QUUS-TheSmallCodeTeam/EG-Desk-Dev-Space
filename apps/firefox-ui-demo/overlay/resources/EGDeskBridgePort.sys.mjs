// The bridge port this Firefox window talks to. Pref egdesk.bridge.port (integer 1024-65535) moves it so an
// isolated copy can run beside the person's app; unset or invalid keeps 39218. Pure: takes a prefs-like object.
export const DEFAULT_BRIDGE_PORT = 39218;
export const BRIDGE_PORT_PREF = 'egdesk.bridge.port';

export function parseBridgePort(value) {
  const text = String(value ?? '').trim();
  const port = /^[0-9]{1,5}$/.test(text) ? Number(text) : NaN;
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

export function readBridgePort(prefs) {
  try {
    const value = prefs?.getIntPref?.(BRIDGE_PORT_PREF, 0);
    return parseBridgePort(value) ?? DEFAULT_BRIDGE_PORT;
  } catch { return DEFAULT_BRIDGE_PORT; }
}

export const bridgeOrigin = (port = DEFAULT_BRIDGE_PORT) => `http://127.0.0.1:${parseBridgePort(port) ?? DEFAULT_BRIDGE_PORT}`;

// Only an explicit pref moves this window; unset (or invalid) is null so every built-in address, including the one a QA copy
// rewrites, stays exactly as written.
export function explicitBridgePort(prefs) {
  try {
    if (prefs?.prefHasUserValue && !prefs.prefHasUserValue(BRIDGE_PORT_PREF)) return null;
    return parseBridgePort(prefs?.getIntPref?.(BRIDGE_PORT_PREF, 0));
  } catch { return null; }
}

// Same address on the explicit port; with no explicit port the address is returned untouched.
export function rebaseBridgeUrl(url, port) {
  if (port === null || port === undefined) return url;
  const validPort = parseBridgePort(port);
  if (validPort === null) return url;
  return String(url).replace(/^http:\/\/127\.0\.0\.1:\d+(?=[/?#]|$)/, bridgeOrigin(validPort));
}
