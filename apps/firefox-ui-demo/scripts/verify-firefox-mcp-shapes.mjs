#!/usr/bin/env node

import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_MCP_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_MCP_STDERR_BYTES = 64 * 1024;
const RESERVED_LIVE_PORTS = new Set([2828, 6000, 39218, 39219]);
const DEFAULT_SCREENSHOT_PATH = '/tmp/egdesk-shape-drawing-final.png';
export const EXPECTED_SHAPE_TYPES = Object.freeze(['rect', 'ellipse', 'line', 'arrow', 'path', 'highlight', 'label']);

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

export function evaluateShapesResult(parsed) {
  const types = Array.isArray(parsed?.types) ? parsed.types : [];
  const shapes = Array.isArray(parsed?.shapes) ? parsed.shapes : [];
  const typeSet = new Set(types);
  const missing = EXPECTED_SHAPE_TYPES.filter((type) => !typeSet.has(type));
  const invalidSize = shapes.filter((shape) => !Number.isFinite(shape?.width) || !Number.isFinite(shape?.height)
    || shape.width < 12 || shape.height < 12);
  const roundTripOk = parsed?.roundTrip?.count === 4 && parsed.roundTrip.same === true
    && Number.isSafeInteger(parsed.roundTrip.pathPoints) && parsed.roundTrip.pathPoints >= 2
    && parsed.roundTrip.labelText === '로그인 버튼'
    && parsed.roundTrip.restoredLabelText === '로그인 버튼';
  const labelEditOk = parsed?.labelEdit?.createdText === '로그인' && parsed.labelEdit.editedText === '로그인 버튼';
  const ok = parsed?.shapeCount === EXPECTED_SHAPE_TYPES.length
    && shapes.length === EXPECTED_SHAPE_TYPES.length
    && missing.length === 0
    && invalidSize.length === 0
    && parsed?.dragMoved === true
    && parsed?.deleteSelectedWorked === true
    && roundTripOk
    && labelEditOk
    && parsed?.activeTool === 'select'
    && parsed?.rootTool === 'select';
  return { ok, missing, invalidSize, roundTripOk, labelEditOk };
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

let privilegedContext = null;

async function callTool(name, args = {}) {
  let toolArgs = args;
  // firefox-devtools-mcp >= 0.7: evaluate_privileged_script takes `function`
  // (callable string) instead of `expression`. Wrap legacy IIFE expressions.
  if (name === 'evaluate_privileged_script' && typeof toolArgs.expression === 'string') {
    toolArgs = { context: privilegedContext, function: `() => (
${toolArgs.expression}
)` };
  }
  const result = await request('tools/call', { name, arguments: toolArgs });
  const text = resultText(result).trim();
  if (result?.isError || /^Error:/m.test(text)) {
    throw new Error(`${name}: ${text}`);
  }
  return result;
}

function prepareShapeDesk(api, root) {
  // A fresh profile starts in the focused Browser. Synthetic events still
  // reach hidden shapes, but hidden label text isn't readable as rendered text.
  const startedInBrowser = !!api.state.surface.initialBrowserFocus;
  api.surface.enterDesk();
  if (api.state.surface.initialBrowserFocus || api.state.cardFullscreen
    || root.classList.contains('egd-card-fullscreen-active') || root.dataset.egdAnnotationsHidden === 'true') {
    throw new Error('Shape verification requires a visible Desk canvas');
  }
  return { startedInBrowser };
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
    clientInfo: { name: 'egdesk-firefox-mcp-shape-verify', version: '0.1.0' },
  });
  notify('notifications/initialized');

  const contexts = await callTool('list_privileged_contexts');
  const contextText = resultText(contexts);
  const contextMatch = contextText.match(/\s([0-9a-f-]{36}): chrome:\/\/browser\/content\/browser\.xhtml/);
  if (!contextMatch) {
    throw new Error(`Firefox chrome context not found.\n${contextText}`);
  }

  privilegedContext = contextMatch[1];
  await callTool('select_privileged_context', { contextId: contextMatch[1] });

  const result = resultText(await callTool('evaluate_privileged_script', {
    expression: `(() => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const mouse = (target, type, x, y) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: type === 'mouseup' ? 0 : 1,
          view: window,
        });
        target.dispatchEvent(event);
      };
      const clickTool = (id) => {
        // Drawing tools live in the Dock's 새 카드 menu; 선택 and 이동 stay on the Dock.
        const find = () => Array.from(document.querySelectorAll('#egd-dock .egd-dock-btn:not(.egd-dock-current-tool), #egd-dock-menu .egd-dock-menu-tool'))
          .find((node) => node.dataset.id === id);
        let button = find();
        if (!button) {
          document.querySelector('#egd-dock .egd-dock-btn[data-id="create"]')?.click();
          button = find();
        }
        if (!button) throw new Error('missing dock tool: ' + id);
        button.click();
      };
      const draw = (tool, startX, startY, endX, endY) => {
        const viewport = document.getElementById('egd-canvas-viewport');
        if (!viewport) throw new Error('missing canvas viewport');
        clickTool(tool);
        mouse(viewport, 'mousedown', startX, startY);
        mouse(window, 'mousemove', endX, endY);
        mouse(window, 'mouseup', endX, endY);
      };
      const dragShape = (shape, dx, dy) => {
        const rect = shape.getBoundingClientRect();
        const x = Math.round(rect.left + rect.width / 2);
        const y = Math.round(rect.top + rect.height / 2);
        mouse(shape, 'mousedown', x, y);
        mouse(window, 'mousemove', x + dx, y + dy);
        mouse(window, 'mouseup', x + dx, y + dy);
      };

      const pen = (points) => {
        const viewport = document.getElementById('egd-canvas-viewport');
        clickTool('pencil');
        mouse(viewport, 'mousedown', points[0][0], points[0][1]);
        for (const [x, y] of points.slice(1)) mouse(window, 'mousemove', x, y);
        const last = points[points.length - 1];
        mouse(window, 'mouseup', last[0], last[1]);
      };
      const commitLabel = (shape, value) => {
        const editor = shape?.querySelector('.egd-canvas-shape-label-text');
        if (!editor || shape.dataset.editing !== 'true' || getComputedStyle(editor).visibility !== 'visible') {
          throw new Error('Label did not open a visible text editor');
        }
        editor.textContent = value;
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        if (!shape.isConnected || shape.dataset.editing === 'true' || editor.textContent !== value
          || window.__egdesk.shapes.serialize(shape)?.runtimeState.text !== value) {
          throw new Error('Label did not commit the expected text: ' + value);
        }
        return editor.textContent;
      };
      const label = (x, y) => {
        const viewport = document.getElementById('egd-canvas-viewport');
        clickTool('label');
        mouse(viewport, 'mousedown', x, y);
        const shape = document.querySelector('.egd-canvas-shape-label[data-editing="true"]');
        const createdText = commitLabel(shape, '로그인');
        clickTool('select');
        shape.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, view: window }));
        return { createdText, editedText: commitLabel(shape, '로그인 버튼') };
      };

      let dragMoved = false;
      let deleteSelectedWorked = false;
      let roundTrip = null;
      let deskSetup = null;
      let labelEdit = null;

      return wait(200).then(() => {
        const api = window.__egdesk;
        deskSetup = (${prepareShapeDesk})(api, document.documentElement);
        document.querySelectorAll('.egd-canvas-shape').forEach((shape) => {
          if (typeof shape._cleanup === 'function') shape._cleanup();
          shape.remove();
        });
        draw('square', 620, 260, 790, 380);
        draw('ellipse', 830, 260, 960, 390);
        draw('line', 680, 430, 960, 520);
        const rectShape = document.querySelector('.egd-canvas-shape-rect');
        const rectBefore = rectShape ? {
          left: parseFloat(rectShape.style.left) || 0,
          top: parseFloat(rectShape.style.top) || 0,
        } : null;
        if (rectShape) dragShape(rectShape, 24, 16);
        const rectAfter = rectShape ? {
          left: parseFloat(rectShape.style.left) || 0,
          top: parseFloat(rectShape.style.top) || 0,
        } : null;
        dragMoved = !!rectBefore && !!rectAfter
          && rectAfter.left > rectBefore.left
          && rectAfter.top > rectBefore.top;
        const lineBeforeDelete = document.querySelector('.egd-canvas-shape-line');
        if (lineBeforeDelete) {
          lineBeforeDelete.dispatchEvent(new MouseEvent('mousedown', {
            bubbles: true,
            cancelable: true,
            clientX: Math.round(lineBeforeDelete.getBoundingClientRect().left + 8),
            clientY: Math.round(lineBeforeDelete.getBoundingClientRect().top + 8),
            button: 0,
            buttons: 1,
            view: window,
          }));
          mouse(window, 'mouseup', Math.round(lineBeforeDelete.getBoundingClientRect().left + 8), Math.round(lineBeforeDelete.getBoundingClientRect().top + 8));
        }
        clickTool('trash');
        deleteSelectedWorked = document.querySelectorAll('.egd-canvas-shape').length === 2
          && !document.querySelector('.egd-canvas-shape-line');
        draw('line', 680, 430, 960, 520);
        draw('arrow', 620, 560, 820, 610);
        pen([[860, 560], [880, 575], [905, 585], [930, 580], [955, 565], [975, 590]]);
        draw('highlight', 620, 640, 820, 680);
        labelEdit = label(860, 650);
        // Shape records: serialize, remove and restore the four new marks.
        const fresh = ['arrow', 'path', 'highlight', 'label']
          .map((type) => document.querySelector('.egd-canvas-shape-' + type)).filter(Boolean);
        const before = fresh.map((shape) => api.shapes.serialize(shape));
        for (const shape of fresh) { shape._cleanup?.(); shape.remove(); }
        const restored = before.map((record) => api.shapes.restore(record));
        const after = restored.map((shape) => api.shapes.serialize(shape));
        const comparable = (record) => record && JSON.stringify({ type: record.type, x: record.geometry.x, y: record.geometry.y,
          runtimeState: record.runtimeState });
        roundTrip = { count: fresh.length, same: before.length > 0 && before.every((record, index) => Boolean(comparable(record)) && comparable(record) === comparable(after[index])),
          pathPoints: before.find((record) => record?.type === 'path')?.runtimeState.points.length || 0,
          labelText: before.find((record) => record?.type === 'label')?.runtimeState.text || null,
          restoredLabelText: restored.find((shape) => shape?.dataset.shapeType === 'label')
            ?.querySelector('.egd-canvas-shape-label-text')?.innerText || null };
        return wait(100);
      }).then(() => {
        const shapes = Array.from(document.querySelectorAll('.egd-canvas-shape')).map((shape) => {
          const rect = shape.getBoundingClientRect();
          return {
            id: shape.id,
            type: shape.dataset.shapeType,
            className: shape.className,
            left: Math.round(rect.left),
            top: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            selected: shape.classList.contains('egd-entity-selected'),
            active: shape.classList.contains('egd-entity-active'),
          };
        });
        return {
          activeTool: window.__egdesk?.state?.activeTool,
          rootTool: document.documentElement.dataset.egdActiveTool,
          shapeCount: shapes.length,
          dragMoved,
          deleteSelectedWorked,
          deskSetup,
          labelEdit,
          roundTrip,
          types: shapes.map((shape) => shape.type),
          shapes,
        };
      });
    })()`,
  }));

  const parsed = parseToolJson(result);
  const verdict = evaluateShapesResult(parsed);
  if (!verdict.ok) {
    throw new Error(`Shape verification failed: ${JSON.stringify({ parsed, missing: verdict.missing, invalidSize: verdict.invalidSize }, null, 2)}`);
  }

  const screenshot = resultText(await callTool('screenshot_page', { saveTo: screenshotPath }));

  console.log(JSON.stringify({
    ok: true,
    screenshot: screenshotPath,
    result: parsed,
    screenshotResult: screenshot,
  }, null, 2));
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
