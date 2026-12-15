#!/usr/bin/env node
// Attach-only geometry and existing native-drag acceptance for Main's
// unmaximized QA Firefox window. No remount, CSS injection, npx or provider.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertQaFixtureManifest } from './egdesk-chat-qa-profile.mjs';
import { qaBridgeConfig } from './egdesk-qa-fixture-isolation.mjs';
import { isOwnedAndPrivate } from './egdesk-qa-platform.mjs';
import { chrome, runUiFlow, visible } from './egdesk-qa-ui-flow.mjs';

export const CHECKPOINT_KIND = 'egdesk-flush-topbar-native-drag-qa-v1';
const PROFILE_CSS = 'CSS/eg-desk-surface.uc.css';
const RESERVED_LIVE_PORTS = new Set([2828, 6000, 39218, 39219]);
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function readArgValue(argv, name, fallback = null) {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
  return value;
}

function assertSafePort(name, raw) {
  const value = String(raw);
  if (!/^[1-9][0-9]{0,4}$/.test(value)) throw new Error(`Invalid ${name}: ${value}`);
  const port = Number(value);
  if (port < 1024 || port > 65535 || RESERVED_LIVE_PORTS.has(port)) {
    throw new Error(`Refused reserved or out-of-range ${name}: ${value}`);
  }
  return port;
}

export function validateViewportLayoutConfig(argv = process.argv.slice(2), env = process.env) {
  const phase = readArgValue(argv, '--phase', 'before-drag');
  if (!['before-drag', 'after-drag'].includes(phase)) {
    throw new Error('--phase must be before-drag or after-drag');
  }
  const profile = readArgValue(argv, '--profile', env?.EGDESK_FIREFOX_PROFILE || null);
  if (profile != null) {
    if (typeof profile !== 'string' || !path.isAbsolute(profile)
        || /[\u0000-\u001f\u007f]/.test(profile) || profile.split(/[\\/]/).includes('..')) {
      throw new Error('--profile must be an absolute canonical path without traversal or control bytes');
    }
  }
  if (env?.EGDESK_MARIONETTE_PORT != null && env.EGDESK_MARIONETTE_PORT !== '') {
    assertSafePort('EGDESK_MARIONETTE_PORT', env.EGDESK_MARIONETTE_PORT);
  }
  if (env?.EGDESK_QA_FIXTURE_TRANSPORT === '1') {
    const bridge = qaBridgeConfig(env);
    assertSafePort('EGDESK_QA_FIXTURE_PORT', bridge.port);
  }
  return { phase, profile };
}

function assertCleanJsonValue(value, depth = 0) {
  if (!value || typeof value !== 'object') return;
  if (depth > 32) throw new Error('Topbar QA checkpoint JSON exceeds maximum nesting depth');
  if (Array.isArray(value)) {
    for (const item of value) assertCleanJsonValue(item, depth + 1);
    return;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) throw new Error(`Topbar QA checkpoint contains forbidden key: ${key}`);
    assertCleanJsonValue(value[key], depth + 1);
  }
}

export function authoredDragRules(profile) {
  const file = path.join(profile, 'chrome', PROFILE_CSS);
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || !isOwnedAndPrivate(file, info) ||
      fs.realpathSync.native(file) !== file) {
    throw new Error('Topbar QA requires the canonical guarded-profile CSS file');
  }
  const css = fs.readFileSync(file, 'utf8');
  const selectors = ['#egd-desk-rail', '#egd-window-controls', '.egd-rail-switcher',
    '.egd-rail-search', '.egd-rail-icon', '.egd-rail-avatar'];
  return Object.fromEntries(selectors.map(selector => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const block = css.match(new RegExp(`^${escaped}\\s*\\{([^}]+)\\}`, 'm'))?.[1] || '';
    const value = block.match(/(?:^|;)\s*-moz-window-dragging\s*:\s*(drag|no-drag)\s*(?:;|$)/)?.[1] || null;
    return [selector, value];
  }));
}

export function readTopbarCheckpoint(file, expectedRoot = null) {
  if (expectedRoot != null) {
    const canonicalRoot = fs.realpathSync.native(path.resolve(expectedRoot));
    const resolved = path.resolve(file);
    if (!resolved.startsWith(canonicalRoot + path.sep)) {
      throw new Error('Topbar QA checkpoint escaped QA root');
    }
  }
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || !isOwnedAndPrivate(file, info) ||
      fs.realpathSync.native(file) !== file) {
    throw new Error('Topbar QA checkpoint must be a canonical user-owned regular file');
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assertCleanJsonValue(parsed);
  return parsed;
}

const isPositiveFinite = (value) => Number.isFinite(value) && value > 0;

export function isFlushTopbar(initial) {
  const rect = initial?.rect;
  const viewport = initial?.viewport;
  return initial?.mode === 'desk'
    && isPositiveFinite(rect?.height)
    && isPositiveFinite(viewport?.width) && isPositiveFinite(viewport?.height)
    && Number.isFinite(rect?.top) && Number.isFinite(rect?.left) && Number.isFinite(rect?.right)
    && Math.abs(rect.top) <= 1 && Math.abs(rect.left) <= 1
    && Math.abs(rect.right - viewport.width) <= 1
    && initial?.radius?.topLeft === '0px' && initial?.radius?.topRight === '0px';
}

export function hasSafeDragPoint(observed) {
  const blank = observed?.blank;
  return Boolean(blank)
    && Number.isFinite(blank.x) && Number.isFinite(blank.y)
    && Number.isFinite(blank.clearance) && blank.clearance >= 18;
}

export function isSearchFocusStable(initial, focused) {
  return focused?.searchFocused === true
    && Number.isFinite(focused?.pan?.x) && Number.isFinite(initial?.pan?.x) && focused.pan.x === initial.pan.x
    && Number.isFinite(focused?.pan?.y) && Number.isFinite(initial?.pan?.y) && focused.pan.y === initial.pan.y
    && isPositiveFinite(focused?.zoom) && isPositiveFinite(initial?.zoom) && Math.abs(focused.zoom - initial.zoom) < 0.001
    && Number.isFinite(focused?.windowPosition?.x) && Number.isFinite(initial?.windowPosition?.x)
    && Number.isFinite(focused?.windowPosition?.y) && Number.isFinite(initial?.windowPosition?.y)
    && Math.hypot(focused.windowPosition.x - initial.windowPosition.x,
      focused.windowPosition.y - initial.windowPosition.y) < 1
    && hasSafeDragPoint(focused);
}

export function isAfterDragValid(before, initial, { expectedProfile, expectedCssSha } = {}) {
  const identityOk = before?.kind === CHECKPOINT_KIND
    && typeof expectedProfile === 'string' && expectedProfile.length > 0
    && before.profile === expectedProfile
    && initial?.normalWindow === true
    && typeof expectedCssSha === 'string' && expectedCssSha.length > 0
    && before.profileCssSha256 === expectedCssSha;
  const movementOk = Number.isFinite(initial?.windowPosition?.x) && Number.isFinite(before?.windowPosition?.x)
    && Number.isFinite(initial?.windowPosition?.y) && Number.isFinite(before?.windowPosition?.y)
    && Math.hypot(initial.windowPosition.x - before.windowPosition.x,
      initial.windowPosition.y - before.windowPosition.y) >= 10
    && Number.isFinite(initial?.pan?.x) && Number.isFinite(before?.pan?.x)
    && Math.abs(initial.pan.x - before.pan.x) < 0.5
    && Number.isFinite(initial?.pan?.y) && Number.isFinite(before?.pan?.y)
    && Math.abs(initial.pan.y - before.pan.y) < 0.5
    && isPositiveFinite(initial?.zoom) && isPositiveFinite(before?.zoom)
    && Math.abs(initial.zoom - before.zoom) < 0.001;
  return { identityOk, movementOk };
}

async function observe(harness) {
  return chrome(harness, () => {
    const rail = document.getElementById('egd-desk-rail');
    const search = rail?.querySelector('.egd-rail-search');
    const input = rail?.querySelector('.egd-rail-search-input');
    const controls = [...(rail?.querySelectorAll('button, input') || [])];
    const rect = rail?.getBoundingClientRect();
    const style = rail && getComputedStyle(rail);
    // Gecko's chrome-only property can apply while being absent from CSSOM.
    // Record both access forms for diagnostics, never as the drag verdict.
    const dragCssom = node => {
      if (!node) return null;
      const computed = getComputedStyle(node);
      return { property: computed.getPropertyValue('-moz-window-dragging').trim(),
        alias: typeof computed.MozWindowDragging === 'string' ? computed.MozWindowDragging.trim() : null };
    };
    const blockerSelector = '#egd-window-controls, .egd-rail-switcher, .egd-rail-search, .egd-rail-icon, .egd-rail-avatar, button, input, textarea, select, a, [role="button"], [contenteditable="true"]';
    const blockers = [...(rail?.querySelectorAll(blockerSelector) || [])]
      .map(node => node.getBoundingClientRect()).filter(box => box.width > 0 && box.height > 0);
    let blank = null;
    if (rect) {
      const y = rect.top + rect.height / 2;
      let bestScore = -Infinity;
      for (let x = rect.left + Math.max(48, rect.width * 0.32); x < rect.right - 24; x += 8) {
        const hit = document.elementFromPoint(x, y);
        if (!hit || hit.closest('#egd-desk-rail') !== rail || hit.closest(blockerSelector)) continue;
        const clearance = Math.min(rect.width, ...blockers.map(box => Math.hypot(
          Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom))));
        if (clearance < 18) continue;
        const score = Math.min(clearance, 80) - Math.abs(x - (rect.left + rect.width * 0.72)) * 0.03;
        if (score <= bestScore) continue;
        bestScore = score;
        blank = { x: Math.round(x), y: Math.round(y), tag: hit.localName,
          clearance: Math.round(clearance) };
      }
    }
    const pan = window.__egdesk?.state?.panTarget;
    return { mode: window.__egdesk?.surface?.snapshot?.().mode || null,
      rect: rect && { left: rect.left, top: rect.top, right: rect.right,
        bottom: rect.bottom, width: rect.width, height: rect.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      radius: style && { topLeft: style.borderTopLeftRadius, topRight: style.borderTopRightRadius },
      dragCssom: { rail: dragCssom(rail), search: dragCssom(search), input: dragCssom(input) },
      controlCount: controls.length,
      searchExists: !!input, searchFocused: document.activeElement === input,
      blank, windowPosition: { x: window.screenX, y: window.screenY },
      normalWindow: window.windowState === window.STATE_NORMAL && !window.fullScreen,
      pan: pan ? { x: pan.x, y: pan.y } : null,
      zoom: window.__egdesk?.state?.zoomTarget ?? null };
  });
}

export async function runViewportLayoutFlow({ argv = process.argv.slice(2), env = process.env, run = runUiFlow } = {}) {
  const { phase } = validateViewportLayoutConfig(argv, env);
  return run(`viewport-topbar-${phase}`, async ({ harness, check, capture, result }) => {
    result.providerTurn = 'not-run';
    const manifest = assertQaFixtureManifest(harness.profile);
    const file = path.join(manifest.root, 'topbar-native-drag-checkpoint.json');
    await visible(harness, '#egd-desk-rail');
    const initial = await observe(harness);
    check('main EG-Desk rail belongs to the live Desk, not Browser Card chrome',
      initial.mode === 'desk' && isPositiveFinite(initial.rect?.height) && initial.searchExists === true);
    check('main rail is flush with the top and both side edges, not a floating pill',
      isFlushTopbar(initial),
      { rect: initial.rect, viewport: initial.viewport, radius: initial.radius });
    const declarations = authoredDragRules(harness.profile);
    check('guarded profile CSS declares a draggable rail and non-draggable controls',
      declarations['#egd-desk-rail'] === 'drag'
        && Object.entries(declarations).every(([selector, value]) =>
          selector === '#egd-desk-rail' || value === 'no-drag'),
      { declarations, cssomDiagnostic: initial.dragCssom });
    check('a safely separated noninteractive drag point exists in the center/right rail',
      hasSafeDragPoint(initial),
      { blank: initial.blank, controlCount: initial.controlCount });
    if (phase === 'before-drag') {
      check('native drag acceptance starts with an unmaximized Firefox window', initial.normalWindow === true);
      let existingEntry = null;
      try { existingEntry = fs.lstatSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (existingEntry) throw new Error('Topbar QA checkpoint already exists; do not overwrite prior evidence');
      await harness.click('.egd-rail-search-input');
      const focused = await observe(harness);
      check('search input remains focusable without panning Canvas or obscuring the drag point',
        isSearchFocusStable(initial, focused));
      fs.writeFileSync(file, JSON.stringify({ kind: CHECKPOINT_KIND, profile: harness.profile,
        windowPosition: focused.windowPosition, pan: focused.pan, zoom: focused.zoom,
        profileCssSha256: result.profileSources[PROFILE_CSS], blank: focused.blank }), { flag: 'wx', mode: 0o600 });
      result.nativeActionForMain = `Drag the noninteractive main topbar background near (${focused.blank.x}, ${focused.blank.y}) in this unmaximized window; do not drag Canvas or a control. Then run --phase after-drag.`;
      await capture('flush-topbar-before-native-drag');
      return;
    }
    const before = readTopbarCheckpoint(file, manifest.root);
    const verdict = isAfterDragValid(before, initial, {
      expectedProfile: harness.profile,
      expectedCssSha: result.profileSources[PROFILE_CSS],
    });
    check('after-drag evidence belongs to the same QA window/profile', verdict.identityOk);
    check('existing native topbar drag moved the OS window without panning or zooming Canvas',
      verdict.movementOk,
      { before: before.windowPosition, after: initial.windowPosition,
        canvasPanBefore: before.pan, canvasPanAfter: initial.pan });
    await capture('flush-topbar-after-native-drag');
    result.nativeWindowMoved = true;
  });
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
  await runViewportLayoutFlow();
}
