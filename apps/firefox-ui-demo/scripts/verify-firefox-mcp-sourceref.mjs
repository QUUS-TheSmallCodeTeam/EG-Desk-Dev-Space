#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MAX_MCP_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_MCP_STDERR_BYTES = 64 * 1024;
const RESERVED_LIVE_PORTS = new Set([2828, 6000, 39218, 39219]);
const DEFAULT_SCREENSHOT_PATH = '/tmp/egdesk-sourceref-verify.png';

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

const isNonEmptyString = (value) => typeof value === 'string' && value.length > 0;

export function evaluateSourceRefFailures(check) {
  const failures = [];
  if (check?.focusReusedBrowser !== true
      || !isNonEmptyString(check?.firstBrowserId) || check.firstBrowserId !== check?.secondBrowserId) {
    failures.push('focus-existing browser');
  }
  if (check?.explicitNewCreatedBrowser !== true
      || !isNonEmptyString(check?.thirdBrowserId) || check.firstBrowserId === check.thirdBrowserId
      || check?.browserSameSourceCount !== 2) {
    failures.push('explicit new browser');
  }
  if (check?.settingsSingleton !== true || check?.settingsSameSourceCount !== 1) failures.push('settings singleton');
  if (check?.terminalsDistinct !== true || check?.terminalCount !== 2) failures.push('terminal sessions');
  if (check?.dirty !== true || check?.dirtyBadgeVisible !== true
      || !Number.isSafeInteger(check?.dirtyRevision) || check.dirtyRevision < 1) {
    failures.push('agenda dirty');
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

function request(method, params = {}, timeoutMs = 15000) {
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

async function callTool(name, args = {}, timeoutMs = 15000) {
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
    clientInfo: { name: 'egdesk-firefox-mcp-sourceref-verify', version: '0.1.0' },
  });
  notify('notifications/initialized');

  const contexts = await callTool('list_privileged_contexts');
  const contextText = resultText(contexts);
  const contextMatch = contextText.match(/\s([0-9a-f-]{36}): chrome:\/\/browser\/content\/browser\.xhtml/);
  if (!contextMatch) {
    throw new Error(`Firefox chrome context not found.\n${contextText}`);
  }

  await callTool('select_privileged_context', { contextId: contextMatch[1] });

  const remountText = resultText(await callTool('evaluate_privileged_script', {
    expression: `(async () => {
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
      ].forEach((selector) => document.querySelectorAll(selector).forEach((node) => node.remove()));

      let style = document.getElementById('egd-sourceref-live-style');
      if (!style) {
        style = document.createElementNS('http://www.w3.org/1999/xhtml', 'style');
        style.id = 'egd-sourceref-live-style';
        document.documentElement.appendChild(style);
      }
      // firefox-devtools-mcp >= 0.7: 함수 문자열 16KB 상한 — CSS는 privileged
    // context에서 직접 로드 (IOUtils — sync XHR은 file://에 NetworkError)
    style.textContent = await IOUtils.readUTF8(${JSON.stringify(cssSourcePath)});

      window.__egdesk = undefined;
      const ServicesRef = globalThis.Services || ChromeUtils.importESModule('resource://gre/modules/Services.sys.mjs').Services;
      ServicesRef.scriptloader.loadSubScript(${JSON.stringify(jsSourceUrl)}, window, 'UTF-8');

      return {
        hasApi: !!window.__egdesk?.sourceRefs,
        hasRail: !!document.getElementById('egd-desk-rail'),
      };
    })()`,
  }, 30000));

  const remount = parseToolJson(remountText);
  if (!remount.hasApi || !remount.hasRail) {
    throw new Error(`Overlay remount failed: ${JSON.stringify(remount, null, 2)}`);
  }

  let cleanupRan = false;
  const runCleanup = async () => {
    cleanupRan = true;
    return parseToolJson(resultText(await callTool('evaluate_privileged_script', {
      expression: `(async () => {
        const api = window.__egdesk;
        const cards = Array.from(document.querySelectorAll('.egd-canvas-card'));
        for (const node of cards) {
          try {
            const tApi = node.querySelector('iframe')?.contentWindow?.terminalAPI;
            if (tApi?.isConnected?.()) await tApi.kill();
          } catch {}
          try { if (typeof node._cleanup === 'function') node._cleanup(); } catch {}
          node.remove();
        }
        document.querySelectorAll('.egd-canvas-shape').forEach((node) => {
          try { if (typeof node._cleanup === 'function') node._cleanup(); } catch {}
          node.remove();
        });
        if (api?.state) {
          api.state.sourceRefs.cardsByKey = Object.create(null);
          api.state.activeEntityId = null;
          api.state.agenda.dirty = false;
          api.state.agenda.dirtyReasons = [];
          api.state.agenda.dirtyRevision = 0;
        }
        return {
          cardCount: document.querySelectorAll('.egd-canvas-card').length,
          dirty: !!api?.state?.agenda?.dirty,
        };
      })()`,
    }, 30000)));
  };

  try {
    const checkText = resultText(await callTool('evaluate_privileged_script', {
      expression: `(() => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        return wait(150).then(() => {
          const api = window.__egdesk;
          const testUrl = 'https://example.com/egdesk-source-ref?case=focus';
          const first = api.cardRuntime.openUrl(testUrl, { openMode: 'focus-existing' });
          const second = api.cardRuntime.openUrl(testUrl, { openMode: 'focus-existing' });
          const third = api.cardRuntime.openBrowserCard(testUrl, { openMode: 'new' });
          const settingsFirst = api.cardRuntime.openSettingsCard();
          const settingsSecond = api.cardRuntime.openSettingsCard();
          const terminalFirst = api.cardRuntime.openTerminalCard();
          const terminalSecond = api.cardRuntime.openTerminalCard();
          return wait(500).then(() => {
            const cards = api.sourceRefs.listOpenCards();
            const browserKey = first.dataset.sourceKey;
            const settingsKey = settingsFirst.dataset.sourceKey;
            const terminalKeys = [terminalFirst.dataset.sourceKey, terminalSecond.dataset.sourceKey];
            return {
              firstBrowserId: first.id,
              secondBrowserId: second.id,
              thirdBrowserId: third.id,
              focusReusedBrowser: first.id === second.id,
              explicitNewCreatedBrowser: first.id !== third.id,
              browserSameSourceCount: cards.filter((card) => card.sourceKey === browserKey).length,
              settingsSingleton: settingsFirst.id === settingsSecond.id,
              settingsSameSourceCount: cards.filter((card) => card.sourceKey === settingsKey).length,
              terminalsDistinct: terminalFirst.id !== terminalSecond.id && terminalKeys[0] !== terminalKeys[1],
              terminalCount: cards.filter((card) => card.sourceRef?.kind === 'terminal-session').length,
              dirty: api.state.agenda.dirty,
              dirtyRevision: api.state.agenda.dirtyRevision,
              dirtyBadgeVisible: !document.querySelector('.egd-rail-dirty-badge')?.hidden,
              sourceKinds: cards.map((card) => card.sourceRef?.kind || ''),
              cards,
            };
          });
        });
      })()`,
    }, 30000));

    const check = parseToolJson(checkText);
    const failures = evaluateSourceRefFailures(check);
    if (failures.length) {
      throw new Error(`SourceRef verification failed (${failures.join(', ')}): ${JSON.stringify(check, null, 2)}`);
    }

    const screenshot = resultText(await callTool('screenshot_page', { saveTo: screenshotPath }, 30000));
    const cleanup = await runCleanup();

    console.log(JSON.stringify({
      ok: true,
      contextId: contextMatch[1],
      screenshot: screenshotPath,
      remount,
      check,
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
