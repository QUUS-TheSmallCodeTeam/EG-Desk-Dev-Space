#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MAX_MCP_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_MCP_STDERR_BYTES = 64 * 1024;
const RESERVED_LIVE_PORTS = new Set([2828, 6000, 39218, 39219]);
const DEFAULT_SCREENSHOT_PATH = '/tmp/egdesk-agenda-switcher-verify.png';

const jsSourcePath = fileURLToPath(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url));
const cssSourcePath = fileURLToPath(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url));
const jsSourceUrl = pathToFileURL(jsSourcePath).href;

export function validateConfig(argv = [], env = process.env) {
  const mcpPackage = String(env?.EGDESK_FIREFOX_MCP_PACKAGE || '@mozilla/firefox-devtools-mcp-moz@latest');
  if (!mcpPackage || mcpPackage.startsWith('-') || /[\u0000-\u001f\u007f]/.test(mcpPackage)) {
    throw new Error('Invalid EGDESK_FIREFOX_MCP_PACKAGE');
  }
  const marionettePort = String(env?.EGDESK_MARIONETTE_PORT || '2829');
  if (!/^[1-9][0-9]{0,4}$/.test(marionettePort)) {
    throw new Error(`Invalid EGDESK_MARIONETTE_PORT: ${marionettePort}`);
  }
  const portNum = Number(marionettePort);
  if (portNum < 1024 || portNum > 65535 || RESERVED_LIVE_PORTS.has(portNum)) {
    throw new Error(`Refused reserved or out-of-range EGDESK_MARIONETTE_PORT: ${marionettePort}`);
  }
  const screenshotPath = argv[0] || DEFAULT_SCREENSHOT_PATH;
  if (typeof screenshotPath !== 'string' || !path.isAbsolute(screenshotPath)
      || /[\u0000-\u001f\u007f]/.test(screenshotPath) || screenshotPath.split(/[\\/]/).includes('..')) {
    throw new Error('Screenshot path must be an absolute canonical path without traversal or control bytes');
  }
  return { mcpPackage, marionettePort, screenshotPath };
}

export function createBoundedStdoutConsumer(pendingMap, onOverflow, maxBytes = MAX_MCP_STDOUT_BYTES) {
  let stdoutBuffer = '';
  let overflowed = false;
  return (chunk) => {
    if (overflowed) return;
    stdoutBuffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (Buffer.byteLength(stdoutBuffer, 'utf8') > maxBytes) {
      overflowed = true;
      stdoutBuffer = '';
      onOverflow(new Error(`MCP stdout exceeded maximum buffer size (${maxBytes} bytes)`));
      return;
    }
    let index;
    while ((index = stdoutBuffer.indexOf('\n')) >= 0) {
      const line = stdoutBuffer.slice(0, index).trim();
      stdoutBuffer = stdoutBuffer.slice(index + 1);
      if (!line.startsWith('{')) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message?.id != null && pendingMap.has(message.id)) {
        const { resolve, reject } = pendingMap.get(message.id);
        pendingMap.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      }
    }
  };
}

export function stopMcpChild(child, timeoutMs = 500) {
  try { child?.stdin?.end(); } catch {}
  if (!child || child.pid == null || child.exitCode !== null || child.signalCode !== null) return null;
  const delay = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 500;
  const timer = setTimeout(() => {
    if (child.pid != null && child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGTERM'); } catch {}
    }
  }, delay);
  timer.unref?.();
  return timer;
}

export function evaluateAgendaSwitcherFailures({ setupCheck, switchCheck, guardCheck, discardSwitchCheck, visualCheck, cleanup } = {}) {
  const failures = [];
  if (setupCheck?.switcherOpen !== true || !Array.isArray(setupCheck?.rows) || setupCheck.rows.length < 2) {
    failures.push('switcher rows');
  }
  if (!Array.isArray(setupCheck?.storeAgendaIds) || !setupCheck.storeAgendaIds.includes('agenda-alpha')
      || setupCheck.storeAgendaIds.length < 2) {
    failures.push('store agenda ids');
  }
  if (switchCheck?.activeId !== 'agenda-alpha' || switchCheck?.uri !== 'https://example.com/egdesk-agenda-alpha'
      || switchCheck?.dirty !== false || switchCheck?.cardCount !== 1 || switchCheck?.switcherOpen !== false) {
    failures.push('switch to alpha');
  }
  if (guardCheck?.guardOpen !== true || guardCheck?.stillAlpha !== true
      || guardCheck?.dirty !== true || guardCheck?.guardAfterContinue !== false) {
    failures.push('dirty switch guard continue');
  }
  if (discardSwitchCheck?.activeTitle !== 'Beta Agenda'
      || discardSwitchCheck?.uri !== 'https://example.com/egdesk-agenda-beta'
      || discardSwitchCheck?.dirty !== false || discardSwitchCheck?.guardOpen !== false) {
    failures.push('dirty switch discard');
  }
  if (visualCheck?.switcherOpen !== true || !Number.isSafeInteger(visualCheck?.rowCount) || visualCheck.rowCount < 2) {
    failures.push('visual switcher state');
  }
  if (cleanup?.dirty !== false || cleanup?.hasSavedState !== false || cleanup?.cardCount !== 0) {
    failures.push('cleanup');
  }
  return failures;
}

let proc = null;
let nextId = 1;
let stderrBuffer = '';
const pending = new Map();

function rejectPending(error) {
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
}

function request(method, params = {}, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    if (!proc || proc.exitCode !== null || proc.signalCode !== null || !proc.stdin?.writable) {
      reject(new Error(`MCP transport unavailable for ${method}`));
      return;
    }
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method}`));
    }, Math.max(0, timeoutMs));

    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    try {
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });
}

function notify(method, params = {}) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null || !proc.stdin?.writable) return;
  try {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  } catch {}
}

function resultText(result) {
  return (result?.content || []).map((item) => item?.text || '').join('\n');
}

export function parseToolJson(text) {
  const trimmed = String(text || '').trim();
  if (trimmed.startsWith('Error:')) throw new Error(trimmed);
  // firefox-devtools-mcp >= 0.7: result JSON is wrapped in a ```json fence
  const fenced = trimmed.match(/```json\s*\n([\s\S]*?)\n```/);
  if (fenced) return JSON.parse(fenced[1]);
  const jsonText = trimmed.startsWith('Result:')
    ? trimmed.slice('Result:'.length).trim()
    : trimmed;
  return JSON.parse(jsonText);
}

async function callTool(name, args = {}, timeoutMs = 45000) {
  let toolArgs = args;
  // firefox-devtools-mcp >= 0.7: evaluate_privileged_script takes `function`
  // (callable string) instead of `expression`. Wrap legacy IIFE expressions.
  if (name === 'evaluate_privileged_script' && typeof toolArgs.expression === 'string') {
    toolArgs = { function: `() => (\n${toolArgs.expression}\n)` };
  }
  const result = await request('tools/call', { name, arguments: toolArgs }, timeoutMs);
  const text = resultText(result).trim();
  if (result?.isError || /^Error:/m.test(text)) {
    throw new Error(`${name}: ${text}`);
  }
  return result;
}

function remountExpression(styleId) {
  return `(async () => {
    const cleanupEntity = (node) => {
      try { if (typeof node._cleanup === 'function') node._cleanup(); } catch {}
      node.remove();
    };
    document.querySelectorAll('.egd-canvas-card, .egd-canvas-shape').forEach(cleanupEntity);
    [
      '#egd-desk-rail',
      '#egd-dock',
      '#egd-preset-bag',
      '#egd-hud',
      '#egd-canvas-viewport',
      '#egd-selection-marquee',
      '#egd-zoom-indicator',
      '#egd-input-helper-status',
      '#egd-desk-minimap',
      '#egd-agenda-close-guard',
      '#egd-agenda-switcher',
    ].forEach((selector) => document.querySelectorAll(selector).forEach((node) => node.remove()));

    let style = document.getElementById(${JSON.stringify(styleId)});
    if (!style) {
      style = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
      style.id = ${JSON.stringify(styleId)};
      document.documentElement.appendChild(style);
    }
    // firefox-devtools-mcp >= 0.7: 함수 문자열 16KB 상한 — CSS는 privileged
    // context에서 직접 로드 (IOUtils — sync XHR은 file://에 NetworkError)
    style.textContent = await IOUtils.readUTF8(${JSON.stringify(cssSourcePath)});

    window.__egdesk = undefined;
    const ServicesRef = globalThis.Services || ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
    ServicesRef.scriptloader.loadSubScript(${JSON.stringify(jsSourceUrl)}, window, 'UTF-8');

    return {
      hasApi: !!window.__egdesk?.agenda,
      hasRail: !!document.getElementById('egd-desk-rail'),
      hasSwitcherButton: !!document.querySelector('.egd-rail-switcher'),
    };
  })()`;
}

async function main(config) {
  const { mcpPackage, marionettePort, screenshotPath } = config;
  stderrBuffer = '';
  proc = spawn('npx', [
    '-y',
    mcpPackage,
    '--connectExisting',
    '--marionettePort',
    marionettePort,
    '--enablePrivilegedContext',
    '--enableScript',
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stdin.on('error', () => {});
  proc.stdout.on('data', createBoundedStdoutConsumer(pending, (error) => {
    rejectPending(error);
    try { proc?.stdout?.destroy(); } catch {}
    stopMcpChild(proc, 0);
  }));
  proc.stderr.on('data', (chunk) => {
    stderrBuffer = (stderrBuffer + chunk.toString('utf8')).slice(-MAX_MCP_STDERR_BYTES);
  });
  proc.on('error', (error) => {
    rejectPending(new Error(`MCP server spawn error: ${error.message}`));
  });
  proc.on('exit', (code, signal) => {
    rejectPending(new Error(`MCP server exited code=${code} signal=${signal}`));
  });

  await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'egdesk-firefox-mcp-agenda-switcher-verify', version: '0.1.0' },
  });
  notify('notifications/initialized');

  const contexts = await callTool('list_privileged_contexts');
  const contextText = resultText(contexts);
  const contextMatch = contextText.match(/\s([0-9a-f-]{36}): chrome:\/\/browser\/content\/browser\.xhtml/);
  if (!contextMatch) throw new Error(`Firefox chrome context not found.\n${contextText}`);
  await callTool('select_privileged_context', { contextId: contextMatch[1] });

  const remount = parseToolJson(resultText(await callTool('evaluate_privileged_script', {
    expression: remountExpression('egd-agenda-switcher-live-style'),
  }, 30000)));
  if (!remount.hasApi || !remount.hasRail || !remount.hasSwitcherButton) {
    throw new Error(`Remount failed: ${JSON.stringify(remount, null, 2)}`);
  }

  let cleanupRan = false;
  const runCleanup = async () => {
    cleanupRan = true;
    return parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const api = window.__egdesk;
        api.agenda.clearSavedState();
        api.agenda.close({ force: true });
        return {
          dirty: !!api.state.agenda.dirty,
          hasSavedState: !!api.state.agenda.hasSavedState,
          cardCount: document.querySelectorAll('.egd-canvas-card').length,
        };
      })()`,
    }, 30000)));
  };

  try {
    const setupCheck = parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const api = window.__egdesk;
        api.agenda.clearSavedState();
        api.agenda.clearView();

        api.state.agenda.activeAgendaId = 'agenda-alpha';
        api.state.agenda.activeTitle = 'Alpha Agenda';
        const alpha = api.cardRuntime.openBrowserCard('https://example.com/egdesk-agenda-alpha', { openMode: 'new' });
        alpha.style.left = '220px';
        alpha.style.top = '180px';
        api.agenda.markDirty('alpha-setup', alpha);
        api.agenda.save();

        api.agenda.create({ force: true });
        api.state.agenda.activeTitle = 'Beta Agenda';
        const beta = api.cardRuntime.openBrowserCard('https://example.com/egdesk-agenda-beta', { openMode: 'new' });
        beta.style.left = '320px';
        beta.style.top = '240px';
        api.agenda.markDirty('beta-setup', beta);
        api.agenda.save();

        api.agenda.toggleSwitcher();
        const rows = Array.from(document.querySelectorAll('.egd-agenda-switch-row')).map((row) => ({
          id: row.dataset.agendaId,
          text: row.textContent,
          current: row.classList.contains('egd-agenda-switch-row-current'),
        }));
        return {
          activeTitle: api.state.agenda.activeTitle,
          activeId: api.state.agenda.activeAgendaId,
          switcherOpen: !!document.getElementById('egd-agenda-switcher'),
          rows,
          storeAgendaIds: Object.keys(api.agenda.readStore().agendas || {}),
        };
      })()`,
    }, 30000)));

    const switchCheck = parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const api = window.__egdesk;
        document.querySelector('[data-agenda-id="agenda-alpha"]')?.click();
        const card = document.querySelector('.egd-browser-card');
        return {
          activeTitle: api.state.agenda.activeTitle,
          activeId: api.state.agenda.activeAgendaId,
          dirty: api.state.agenda.dirty,
          cardCount: document.querySelectorAll('.egd-canvas-card').length,
          uri: card?.querySelector('.egd-card-url')?.value || null,
          switcherOpen: !!document.getElementById('egd-agenda-switcher'),
        };
      })()`,
    }, 30000)));

    const guardCheck = parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const api = window.__egdesk;
        const card = document.querySelector('.egd-browser-card');
        api.agenda.markDirty('alpha-dirty-before-switch', card);
        api.agenda.toggleSwitcher();
        const betaId = api.agenda.list().find((entry) => entry.title === 'Beta Agenda')?.id;
        if (!betaId) throw new Error('missing Beta Agenda id');
        document.querySelector('[data-agenda-id="' + CSS.escape(betaId) + '"]')?.click();
        const guardOpen = !!document.getElementById('egd-agenda-close-guard');
        document.querySelector('[data-action="continue"]')?.click();
        return {
          betaId,
          guardOpen,
          stillAlpha: api.state.agenda.activeId === 'agenda-alpha' || api.state.agenda.activeAgendaId === 'agenda-alpha',
          dirty: api.state.agenda.dirty,
          guardAfterContinue: !!document.getElementById('egd-agenda-close-guard'),
        };
      })()`,
    }, 30000)));

    const discardSwitchCheck = parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const api = window.__egdesk;
        api.agenda.toggleSwitcher();
        const betaId = api.agenda.list().find((entry) => entry.title === 'Beta Agenda')?.id;
        if (!betaId) throw new Error('missing Beta Agenda id');
        document.querySelector('[data-agenda-id="' + CSS.escape(betaId) + '"]')?.click();
        document.querySelector('[data-action="discard"]')?.click();
        const card = document.querySelector('.egd-browser-card');
        return {
          activeTitle: api.state.agenda.activeTitle,
          activeId: api.state.agenda.activeAgendaId,
          dirty: api.state.agenda.dirty,
          uri: card?.querySelector('.egd-card-url')?.value || null,
          guardOpen: !!document.getElementById('egd-agenda-close-guard'),
        };
      })()`,
    }, 30000)));

    const visualCheck = parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const api = window.__egdesk;
        if (!document.getElementById('egd-agenda-switcher')) api.agenda.toggleSwitcher();
        return {
          switcherOpen: !!document.getElementById('egd-agenda-switcher'),
          rowCount: document.querySelectorAll('.egd-agenda-switch-row').length,
        };
      })()`,
    }, 30000)));

    const screenshot = resultText(await callTool('screenshot_page', { saveTo: screenshotPath }, 30000));
    const cleanup = await runCleanup();

    const failures = evaluateAgendaSwitcherFailures({
      setupCheck,
      switchCheck,
      guardCheck,
      discardSwitchCheck,
      visualCheck,
      cleanup,
    });
    if (failures.length) {
      throw new Error(`Agenda switcher verification failed (${failures.join(', ')}): ${JSON.stringify({
        setupCheck,
        switchCheck,
        guardCheck,
        discardSwitchCheck,
        visualCheck,
        cleanup,
      }, null, 2)}`);
    }

    console.log(JSON.stringify({
      ok: true,
      contextId: contextMatch[1],
      screenshot: screenshotPath,
      remount,
      setupCheck,
      switchCheck,
      guardCheck,
      discardSwitchCheck,
      visualCheck,
      cleanup,
      screenshotResult: screenshot,
    }, null, 2));
  } finally {
    if (!cleanupRan) {
      try { await runCleanup(); } catch {}
    }
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync.native(path.resolve(process.argv[1])) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isDirectExecution()) {
  Promise.resolve()
    .then(() => main(validateConfig(process.argv.slice(2), process.env)))
    .catch((error) => {
      console.error(error?.stack || error?.message || String(error));
      if (stderrBuffer.trim()) {
        console.error('\n[MCP stderr]');
        console.error(stderrBuffer.trim());
      }
      process.exitCode = 1;
    })
    .finally(() => {
      stopMcpChild(proc, 500);
    });
}
