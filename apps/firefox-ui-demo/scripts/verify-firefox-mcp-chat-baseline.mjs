#!/usr/bin/env node
// Attach-only baseline for Main's already-running, disposable Firefox.
// Does not remount, click, submit, change prefs, or start/stop a runtime.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FirefoxMcpChatHarness, QA_MARIONETTE_PORT, resolveQaMarionettePort,
  waitUntil } from './firefox-mcp-chat-harness.mjs';

const RESERVED_LIVE_MARIONETTE_PORT = 2828;

export function parseBaselineOptions(argv = process.argv.slice(2), env = process.env) {
  let cliProfile = null;
  let help = false;
  for (let i = 0; i < argv.length; ) {
    if (argv[i] === '--help') {
      help = true;
      i += 1;
      continue;
    }
    if (argv[i] !== '--profile' || cliProfile !== null || !argv[i + 1] || argv[i + 1].startsWith('--')) {
      throw new Error('Usage: EGDESK_MARIONETTE_PORT=2829 node verify-firefox-mcp-chat-baseline.mjs --profile /canonical/egdesk-chat-test-*');
    }
    cliProfile = argv[i + 1];
    i += 2;
  }
  if (help) return { help: true };
  const profile = cliProfile || env.EGDESK_FIREFOX_PROFILE || null;
  if (!profile || !path.isAbsolute(profile) || path.resolve(profile) !== profile) {
    throw new Error('An explicit canonical absolute --profile path is required');
  }
  const marionettePort = resolveQaMarionettePort(env.EGDESK_MARIONETTE_PORT || QA_MARIONETTE_PORT);
  if (marionettePort === RESERVED_LIVE_MARIONETTE_PORT) {
    throw new Error('Refusing live Firefox Marionette port 2828; use an isolated QA port (e.g. 2829)');
  }
  return { help: false, profile, marionettePort };
}

export async function runChatBaseline(options, {
  createHarness = opts => new FirefoxMcpChatHarness(opts),
  stdout = line => process.stdout.write(line),
  stderr = line => console.error(line),
} = {}) {
  let harness;
  try {
    harness = createHarness({ profile: options.profile, marionettePort: options.marionettePort });
    await harness.connect();
    const [dock] = await waitUntil(() => harness.inspect('#egd-dock'),
      (nodes) => nodes.length === 1 && nodes[0].visible === true
        && Number.isFinite(nodes[0].rect?.width) && nodes[0].rect.width > 0
        && Number.isFinite(nodes[0].rect?.height) && nodes[0].rect.height > 0);
    const [rail] = await harness.inspect('#egd-desk-rail');
    const [viewport] = await harness.inspect('#egd-canvas-viewport');
    const cards = await harness.inspect('.egd-canvas-card');
    const bridgeObservation = await harness.evaluateChrome(`() => {
      const codex = window.__egdesk?.state?.codex;
      const visible = node => {
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      return { connected: typeof codex?.connected === 'boolean' ? codex.connected : null,
        chatSurfaceVisible: [...document.querySelectorAll('.egd-codex-chat-shell')].some(visible),
        visibleStatusText: [...document.querySelectorAll('#egd-hud [role="status"], .egd-chat-card [role="status"], .egd-codex-error')]
          .filter(visible).map(node => (node.textContent || '').trim().slice(0, 300)) };
    }`);
    const screenshot = await harness.screenshot('baseline-chrome-overlay');
    const report = {
      kind: 'rendered-ui-baseline', ok: true, profile: harness.profile,
      marionettePort: harness.marionettePort, screenshot,
      dock: { rect: dock.rect, visible: dock.visible },
      rail: rail ? { rect: rail.rect, visible: rail.visible } : null,
      viewport: viewport ? { rect: viewport.rect, visible: viewport.visible } : null,
      cards: cards.map((card) => ({ id: card.id, rect: card.rect, visible: card.visible })),
      bridgeObservation,
      evidenceClass: 'live-dom-and-captured-screenshot', visualReview: 'pending',
      chatEventHandling: 'not-tested', providerTurn: 'not-run',
      scope: 'Observed Firefox chrome DOM and screenshot only; no Chat request or product action was performed.',
    };
    stdout(`${JSON.stringify(report)}\n`);
    return report;
  } catch (error) {
    stderr(JSON.stringify({ kind: 'rendered-ui-baseline', ok: false,
      error: error.message, mcpStderrTail: harness?.stderrTail?.slice(-1500) || '' }));
    process.exitCode = 1;
    return null;
  } finally {
    try { await harness?.close(); }
    catch (closeError) {
      stderr(JSON.stringify({ kind: 'rendered-ui-baseline', ok: false, cleanupError: closeError.message }));
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseBaselineOptions(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
  if (options?.help) {
    console.error('Usage: EGDESK_MARIONETTE_PORT=2829 node verify-firefox-mcp-chat-baseline.mjs --profile /canonical/egdesk-chat-test-*');
    process.exitCode = 2;
  } else if (options) {
    await runChatBaseline(options);
  }
}
