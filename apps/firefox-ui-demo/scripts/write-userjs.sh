#!/usr/bin/env bash
set -euo pipefail

PROFILE="${EGDESK_FIREFOX_PROFILE:-$HOME/Library/Application Support/Firefox/Profiles/egtc3irr.egdesk.default-release}"
LAUNCH_MODE="${EGDESK_FIREFOX_MODE:-automation}"

case "$LAUNCH_MODE" in
  normal|automation) ;;
  *) echo "[ERROR] EGDESK_FIREFOX_MODE must be normal or automation" >&2; exit 1 ;;
esac

if [[ ! -d "$PROFILE" ]]; then
  echo "[ERROR] Firefox profile not found: $PROFILE" >&2
  exit 1
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROFILE="$(node "$SCRIPT_DIR/validate-firefox-profile.mjs" "$PROFILE")"

# Preserve unrelated preferences; explicit false values also override prefs.js
# settings left over from an earlier automation session on the next startup.
node - "$PROFILE" "$LAUNCH_MODE" <<'NODE'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const [profile, mode] = process.argv.slice(2);
const port = (name, fallback) => {
  const value = process.env[name] ?? String(fallback);
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535) {
    throw new Error(`${name} must be an integer from 1 to 65535`);
  }
  return Number(value);
};
const marionettePort = port('EGDESK_FIREFOX_MARIONETTE_PORT', 2828);
const remoteAgentPort = port('EGDESK_FIREFOX_REMOTE_AGENT_PORT', 6000);
if (marionettePort === remoteAgentPort) {
  throw new Error('Firefox automation ports must differ');
}
// EGDESK_BRIDGE_PORT moves the bridge; the overlay reads it from pref egdesk.bridge.port. Unset or invalid: no pref line, so
// the window uses 39218 (a line from an earlier isolated launch is removed below).
const bridgeRaw = process.env.EGDESK_BRIDGE_PORT;
let bridgePort = null;
if (bridgeRaw !== undefined && bridgeRaw !== '') {
  if (/^[0-9]{1,5}$/.test(bridgeRaw.trim()) && Number(bridgeRaw) >= 1024 && Number(bridgeRaw) <= 65535) bridgePort = Number(bridgeRaw);
  else console.error(`[warn] EGDESK_BRIDGE_PORT must be an integer from 1024 to 65535; the window keeps 39218`);
}
const target = path.join(profile, 'user.js');
let targetStat = null;
try {
  targetStat = fs.lstatSync(target);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
if (targetStat) {
  if (targetStat.isSymbolicLink()) {
    throw new Error('Refusing to replace a symlinked user.js');
  }
  if (!targetStat.isFile()) {
    throw new Error('Refusing to replace a non-regular user.js');
  }
}
const automation = mode === 'automation';
const managed = new Map([
  ['devtools.debugger.remote-enabled', automation],
  ['devtools.debugger.remote-port', remoteAgentPort],
  ['devtools.debugger.prompt-connection', !automation],
  ['devtools.chrome.enabled', true],
  ['devtools.debugger.remote-host', '127.0.0.1'],
  ['marionette.enabled', automation],
  ['marionette.port', marionettePort],
  // EG-Desk is an app built on Firefox, not the person's web browser: never ask to become the default browser. Set on every
  // start (user.js wins over prefs.js), so the answer cannot come back after an automation session or an unsaved quit (owner, 2026-11-26).
  ['browser.shell.checkDefaultBrowser', false],
  ['browser.shell.skipDefaultBrowserCheckOnFirstRun', true],
  ['browser.startup.upgradeDialog.enabled', false],
  // EG-Desk manages its own runtime/release lifecycle: disable Firefox auto-update
  // checks, background updater scheduling, and software-update doorhanger popups.
  ['app.update.auto', false],
  ['app.update.enabled', false],
  ['app.update.doorhanger', false],
  ['app.update.silent', true],
  ['app.update.checkInstallTime', false],
  ['app.update.background.scheduling.enabled', false],
  ['app.update.notifyDuringDownload', false],
  ['app.update.auto.migrated', true],
  ['app.update.badgeWaitTime', 2147483647],
  ['app.update.promptWaitTime', 2147483647],
  ['app.update.elevate.version', ''],
  ['app.update.elevate.never', '999.0'],
  ['app.update.url', ''],
  ['app.update.url.manual', ''],
]);
const bridgePortPref = 'egdesk.bridge.port';
const strip = new Set([...managed.keys(), bridgePortPref]);
if (bridgePort !== null) managed.set(bridgePortPref, bridgePort);
const marker = '// EG-Desk remote automation (managed by write-userjs.sh).';
const original = targetStat ? fs.readFileSync(target, 'utf8') : '';
const retained = original.split(/\r?\n/).filter(line => {
  if (line === marker) return false;
  const match = line.match(/^\s*user_pref\(\s*["']([^"']+)["']\s*,.*\);\s*(?:\/\/.*)?$/);
  return !match || !strip.has(match[1]);
}).join('\n').replace(/\n*$/, '');
const settings = [...managed].map(([key, value]) =>
  `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join('\n');
const content = `${retained ? retained + '\n\n' : ''}${marker}\n${settings}\n`;
const temporary = `${target}.egdesk-${process.pid}-${crypto.randomBytes(12).toString('hex')}.tmp`;
const fileMode = targetStat ? (targetStat.mode & 0o644) : 0o600;
let created = false;
try {
  fs.writeFileSync(temporary, content, { flag: 'wx', mode: fileMode });
  created = true;
  fs.chmodSync(temporary, fileMode);
  fs.renameSync(temporary, target);
  created = false;
} finally {
  if (created) {
    try { fs.unlinkSync(temporary); } catch {}
  }
}
console.log(`[info] Firefox preferences updated (${mode}): ${target}`);
NODE
