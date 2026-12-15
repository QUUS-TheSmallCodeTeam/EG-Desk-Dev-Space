#!/usr/bin/env node
// Attach-only, model-free check of the real Firefox iframe -> chrome message
// boundary. Main owns the isolated Firefox and loopback fixture lifecycles.
// No shell commands are sent. --retry clicks the existing reconnect UI;
// the caller's isolated fixture owns any session that this may reconnect.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FirefoxMcpChatHarness, waitUntil } from './firefox-mcp-chat-harness.mjs';
import { assertQaProfileBridge, qaBridgeConfig } from './egdesk-qa-fixture-isolation.mjs';
import { captureHeadlessScreenshot } from './verify-firefox-mcp-headless-ui-regression.mjs';

const RESERVED_LIVE_PORTS = new Set([2828, 6000, 39218, 39219]);
const VALID_EXPECT = new Set(['failed', 'connected', 'disconnected']);

function assertSafePort(name, raw) {
  const value = String(raw);
  assert.ok(/^[1-9][0-9]{0,4}$/.test(value), `Invalid ${name}: ${value}`);
  const port = Number(value);
  assert.ok(port >= 1024 && port <= 65535 && !RESERVED_LIVE_PORTS.has(port),
    `Refused reserved or out-of-range ${name}: ${value}`);
  return port;
}

export function parseTerminalStatusCli(argv = process.argv.slice(2)) {
  assert.equal(argv.length % 2, 0,
    'usage: --profile OWNED_QA_PROFILE --expect failed|connected|disconnected [--retry 1]');
  const args = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    assert.ok(['--profile', '--expect', '--retry'].includes(key) && value && !value.startsWith('--') && !args.has(key),
      'usage: --profile OWNED_QA_PROFILE --expect failed|connected|disconnected [--retry 1]');
    args.set(key, value);
  }
  const profile = args.get('--profile');
  const expected = args.get('--expect');
  assert.ok(typeof profile === 'string' && path.isAbsolute(profile)
    && !/[\u0000-\u001f\u007f]/.test(profile) && !profile.split(/[\\/]/).includes('..'),
    '--profile must be an absolute canonical path without traversal or control bytes');
  assert.ok(VALID_EXPECT.has(expected), 'expected must be failed, connected, or disconnected');
  assert.ok(!args.has('--retry') || args.get('--retry') === '1', '--retry only accepts 1');
  return { profile, expected, retry: args.has('--retry') };
}

export function assertTerminalStatusEnvironment(env = process.env) {
  assert.equal(env?.EGDESK_QA_REAL_TURN, '0', 'explicit model-free QA is required');
  if (env?.EGDESK_MARIONETTE_PORT != null && env.EGDESK_MARIONETTE_PORT !== '') {
    assertSafePort('EGDESK_MARIONETTE_PORT', env.EGDESK_MARIONETTE_PORT);
  }
  const bridge = qaBridgeConfig(env);
  assert.equal(bridge.fixture, true, 'never attach to the production helper');
  assertSafePort('EGDESK_QA_FIXTURE_PORT', bridge.port);
  return bridge;
}

export function matchesTerminalStatus(value, expected) {
  if (!value || value.count !== 1) return false;
  if (expected === 'connected') {
    return value.connected === true
      && typeof value.sessionLabel === 'string' && value.sessionLabel.length > 0
      && value.header === value.sessionLabel
      && typeof value.shell === 'string'
      && (value.shell === value.sessionLabel || value.shell.startsWith(`${value.sessionLabel} · `));
  }
  if (expected === 'failed') {
    return value.connected === false && value.header === '연결 실패' && value.shell === '연결 실패';
  }
  if (expected === 'disconnected') {
    return value.connected === false && value.header === '연결 끊김';
  }
  return false;
}

export function retryTerminalStatusObserved(value, { expected, retry }) {
  if (!retry) return true;
  const outcome = expected === 'connected' ? 'terminal-ready' : 'terminal-disconnected';
  return Array.isArray(value?.transitions) && value.transitions.includes('연결 중')
    && Array.isArray(value?.events) && value.events.some(event => event?.type === outcome
      && event.sourceIsNull === true && event.origin === 'chrome://userchrome' && event.keyMatches === true);
}

export async function runTerminalStatusCheck({ argv = process.argv.slice(2), env = process.env } = {}) {
  const { profile, expected, retry } = parseTerminalStatusCli(argv);
  assertTerminalStatusEnvironment(env);
  assertQaProfileBridge(profile, env);
  const harness = new FirefoxMcpChatHarness({ profile });
  const read = () => harness.evaluateChrome(`() => {
    const card = document.querySelector('.egd-terminal-card'), frame = card?.querySelector('iframe');
    const api = frame?.contentWindow?.terminalAPI;
    return { count: document.querySelectorAll('.egd-terminal-card').length,
      header: card?.querySelector('.egd-terminal-session')?.textContent,
      shell: frame?.contentDocument?.getElementById('terminal-shell-label')?.textContent,
      status: frame?.contentDocument?.getElementById('status-overlay')?.textContent,
      connected: api?.isConnected?.() === true,
      sessionLabel: api?.sessionInfo?.()?.shellLabel,
      randomUuidAvailable: typeof frame?.contentWindow?.crypto?.randomUUID === 'function',
      documentKeyVisible: typeof api?.hostEventKey === 'string' && !!api.hostEventKey,
      events: window.__egdeskTerminalStatusQa?.events || [],
      transitions: window.__egdeskTerminalStatusQa?.transitions || [] };
  }`);
  let installed = false;
  try {
    await harness.connect();
    assert.equal((await read()).count, 1, 'prepare exactly one Terminal in the owned profile first');
    await harness.snapshot('.egd-terminal-card');
    await harness.evaluateChrome(`() => {
      if (window.__egdeskTerminalStatusQa) throw new Error('Another status observer is active');
      const header = document.querySelector('.egd-terminal-session');
      const qa = { events: [], transitions: [header.textContent] };
      qa.onMessage = event => {
        if (typeof event.data?.type !== 'string' || !event.data.type.startsWith('terminal-')) return;
        const frame = document.querySelector('.egd-terminal-card iframe');
        qa.events.push({ type: event.data.type, sourceIsNull: event.source === null,
          origin: event.origin, keyMatches: !!event.data.hostEventKey
            && event.data.hostEventKey === frame?.contentWindow?.terminalAPI?.hostEventKey });
      };
      qa.observer = new MutationObserver(() => {
        if (qa.transitions.at(-1) !== header.textContent) qa.transitions.push(header.textContent);
      });
      qa.observer.observe(header, { childList: true, characterData: true, subtree: true });
      window.addEventListener('message', qa.onMessage);
      window.__egdeskTerminalStatusQa = qa;
      return { observing: true };
    }`);
    installed = true;
    if (retry) {
      // Native pointer input at the observed retry text, not a synthetic click or
      // a direct call into the terminal API. Account for Canvas scale on the frame.
      const point = await harness.evaluateChrome(`() => {
        const frame = document.querySelector('.egd-terminal-card iframe');
        const status = frame?.contentDocument?.getElementById('status-overlay');
        const text = status?.firstChild;
        if (!text || text.nodeType !== 3 || status.classList.contains('hidden')) throw new Error('No visible retry text');
        if (!(frame.clientWidth > 0 && frame.clientHeight > 0)) throw new Error('Terminal frame has zero layout size');
        const range = status.ownerDocument.createRange(); range.selectNodeContents(text);
        const rect = range.getBoundingClientRect(), outer = frame.getBoundingClientRect();
        const innerX = rect.x + rect.width / 2, innerY = rect.y + rect.height / 2;
        const hit = status.ownerDocument.elementFromPoint(innerX, innerY);
        if (!status.contains(hit) || hit.closest('details')) throw new Error('Retry text is obscured');
        const x = outer.x + innerX * outer.width / frame.clientWidth;
        const y = outer.y + innerY * outer.height / frame.clientHeight;
        if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Computed retry point is non-finite');
        if (document.elementFromPoint(x, y) !== frame) throw new Error('Terminal frame is obscured');
        return { x, y };
      }`);
      await harness.clickPoint(point);
    }
    // Failed/disconnected can already match before the native click's queued
    // messages run. Wait for this retry's authenticated outcome as well.
    const observed = await waitUntil(
      read,
      value => matchesTerminalStatus(value, expected) && retryTerminalStatusObserved(value, { expected, retry }),
      { timeoutMs: 15000, intervalMs: 100 },
    );
    assert.ok(observed.randomUuidAvailable === true && observed.documentKeyVisible === true,
      'the real privileged document must publish its readable per-document key');
    if (retry) {
      assert.ok(retryTerminalStatusObserved(observed, { expected, retry }),
        'observe a real null-source outcome from this terminal document');
    }
    await harness.snapshot('.egd-terminal-card');
    const screenshot = await captureHeadlessScreenshot(harness, `terminal-status-${expected}`, Date.now() + 30000);
    const result = { kind: 'egdesk-terminal-status-live-verification', expected,
      retried: retry, observed, screenshot, checkedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(harness.evidenceDir, 'result.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ ...result, evidenceDir: harness.evidenceDir }, null, 2));
    return result;
  } finally {
    if (installed) await harness.evaluateChrome(`() => {
      const qa = window.__egdeskTerminalStatusQa;
      if (qa) { window.removeEventListener('message', qa.onMessage); qa.observer.disconnect(); delete window.__egdeskTerminalStatusQa; }
      return { removed: true };
    }`).catch(() => {});
    await harness.close();
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync.native(path.resolve(process.argv[1])) === fs.realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  await runTerminalStatusCheck();
}
