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

// The window starts the bridge itself when nobody listens on its port: after the icon opened it on a freshly started computer, or
// when the bridge is gone. The launcher leaves what is needed in this profile; without that file nothing is started.
export const BRIDGE_START_RECORD = 'egdesk-bridge-start.json';
const absolute = value => typeof value === 'string' && value.startsWith('/') && !/[\0\n]/.test(value) && !value.split('/').includes('..');
// The same two rules as the writer (helper/egdesk-bridge-build.mjs): a changed file must not hand the bridge other settings.
const START_ENV = /^(?:PATH|LANG|LC_[A-Z]+|CODEX_HOME|CLAUDE_CONFIG_DIR|EGDESK_[A-Z0-9_]+)$/
const START_ENV_NOT = /^EGDESK_(?:FIREFOX|QA)_|^EGDESK_ALLOW_FIREFOX_AUTO_UPDATE$|(?:KEY|TOKEN|SECRET|PASSWORD|NONCE|SESSION|CREDENTIALS?)$/
export function readBridgeStartRecord(record, { profile, port } = {}) {
  if (!record || record.version !== 1 || !absolute(record.profile) || !absolute(record.root) || !absolute(record.node) || !/^[a-f0-9]{64}$/.test(record.buildHash || '')) return null;
  // A copied profile, or a window on another port, must never start the bridge of the first one.
  if (record.profile !== profile || record.port !== port) return null;
  const env = Object.fromEntries(Object.entries(record.env && typeof record.env === 'object' ? record.env : {}).filter(([name, value]) => START_ENV.test(name) && !START_ENV_NOT.test(name) && typeof value === 'string' && !value.includes('\0')));
  return { root: record.root, node: record.node, buildHash: record.buildHash, env: { ...env, EGDESK_FIREFOX_PROFILE: record.profile } };
}

// Starts at most `maxStarts` times, `settleMs` apart; a connection that held for `stableMs`, or the person pressing the retry, clears
// the count. attempt() is true while a started bridge may still be on its way. One instance serves every window.
export function createBridgeStarter({ record, listening, start, now = Date.now, maxStarts = 5, settleMs = 10000, stableMs = 60000 }) {
  let starts = 0, startedAt = null, connectedAt = null, running = null;
  const attempt = async () => {
    if (startedAt !== null && now() - startedAt < settleMs) return true;
    if (starts >= maxStarts) return false;
    const found = await record();
    if (!found || await listening() !== false) return false; // only when it is certain that nobody listens
    starts++;
    startedAt = now();
    if (await start(found)) return true;
    startedAt = null;
    starts = maxStarts; // it cannot be started from here: the screen says so instead of waiting
    return false;
  };
  return {
    attempt: () => (running ||= attempt().catch(() => false).finally(() => { running = null; })),
    connected() { connectedAt = now(); startedAt = null; },
    lost() { if (connectedAt !== null && now() - connectedAt >= stableMs) starts = 0; connectedAt = null; },
    retry() { if (startedAt === null || now() - startedAt >= settleMs) starts = 0; },
  };
}

// The code in the folder must still be the build this window was installed with: other code would open the person's data before it
// was backed up. The bridge gets its own process group and log, so it outlives the window as it does after the launcher.
const SAME_BUILD = `have="$("$1" "$2/helper/egdesk-bridge-build.mjs" 2>/dev/null)" && [ "$have" = "$3" ] && [ -x "$2/scripts/run-codex-bridge.sh" ] || exit 3`;
export const BRIDGE_START_COMMAND = `${SAME_BUILD}
log="$(mktemp "\${TMPDIR:-/tmp}/egdesk-codex-bridge.log.XXXXXX")" || log=/dev/null
set -m
nohup "$2/scripts/run-codex-bridge.sh" </dev/null >>"$log" 2>&1 &
exit 0`;
// T3 may have started a bridge on this port before the window was open. That one knows no Firefox profile, so the memory map stays
// closed on it. A window that can start its own asks for the port once, as the launcher does; refused, it stays where it is.
export const BRIDGE_CLAIM_COMMAND = `${SAME_BUILD}
exec "$1" "$2/helper/egdesk-managed-bridge.mjs" yield`;
const KEPT_ENV = ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'SSH_AUTH_SOCK', 'CFFIXED_USER_HOME'];

let sharedStarter = null;
export function bridgeStarter({ port }) {
  if (sharedStarter) return sharedStarter;
  const record = async () => {
    if (Services.startup.shuttingDown || Services.appinfo.OS === 'WINNT') return null;
    const profile = PathUtils.profileDir, file = PathUtils.join(profile, 'chrome', 'resources', BRIDGE_START_RECORD);
    const info = await IOUtils.stat(file).catch(() => null);
    if (info?.type !== 'regular' || info.permissions & 0o022) return null; // nobody else may say what to start
    return readBridgeStartRecord(await IOUtils.readJSON(file), { profile, port });
  };
  const run = async (command, title, found, env) => {
    const { Subprocess } = ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
    const kept = Object.fromEntries(KEPT_ENV.filter(name => Services.env.exists(name)).map(name => [name, Services.env.get(name)]));
    const child = await Subprocess.call({ command: '/bin/bash', arguments: ['-c', command, title, found.node, found.root, found.buildHash],
      environment: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...kept, ...found.env, ...env }, environmentAppend: false, stderr: 'ignore' });
    return (await child.wait()).exitCode === 0;
  };
  sharedStarter = createBridgeStarter({
    record,
    // false: refused, nobody is there. true or null: someone answered, or it is not known.
    listening: () => new Promise(resolve => {
      const transport = Cc['@mozilla.org/network/socket-transport-service;1'].getService(Ci.nsISocketTransportService).createTransport([], '127.0.0.1', port, null, null);
      let done = false;
      const finish = value => { if (done) return; done = true; try { transport.close(Cr.NS_OK); } catch {} resolve(value); };
      const thread = Services.tm.currentThread;
      transport.setTimeout(Ci.nsISocketTransport.TIMEOUT_CONNECT, 3);
      transport.setEventSink({ onTransportStatus(_transport, status) { if (status === Ci.nsISocketTransport.STATUS_CONNECTED_TO) finish(true); } }, thread);
      const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
      transport.openOutputStream(0, 0, 0);
      input.asyncWait({ onInputStreamReady(stream) {
        try { stream.available(); finish(true); } catch (error) { finish(error.result === Cr.NS_ERROR_CONNECTION_REFUSED ? false : null); }
      } }, 0, 0, thread);
    }),
    // As with the launcher, it waits a moment for a bridge that is still giving its data up.
    start: found => run(BRIDGE_START_COMMAND, 'egdesk-bridge-start', found, { EGDESK_BRIDGE_APP_PRIORITY: 'on' }),
  });
  void (async () => {
    if (!await IOUtils.exists(PathUtils.join(Services.env.get('HOME'), '.local', 'share', 'egdesk-dev-wiki', 'bridge', 'worker.json'))) return;
    const found = await record();
    if (found) await run(BRIDGE_CLAIM_COMMAND, 'egdesk-bridge-claim', found, { EGDESK_BRIDGE_PORT: String(port) });
  })().catch(() => {});
  return sharedStarter;
}
