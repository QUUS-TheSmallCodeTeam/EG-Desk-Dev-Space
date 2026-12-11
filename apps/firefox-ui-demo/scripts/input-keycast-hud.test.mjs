import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  KEYCAST_MODES,
  normalizeKeycastMode,
  classifyKeycastTarget,
  normalizeKeyToken,
  createKeycastStateMachine,
} from '../overlay/resources/EGDeskInputKeycast.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Keycast defaults to OFF and normalizes opt-in shortcuts mode', () => {
  assert.equal(normalizeKeycastMode(undefined), KEYCAST_MODES.OFF);
  assert.equal(normalizeKeycastMode('off'), KEYCAST_MODES.OFF);
  assert.equal(normalizeKeycastMode(false), KEYCAST_MODES.OFF);
  assert.equal(normalizeKeycastMode('shortcuts'), KEYCAST_MODES.SHORTCUTS);
  assert.equal(normalizeKeycastMode('on'), KEYCAST_MODES.SHORTCUTS);
  assert.equal(normalizeKeycastMode(true), KEYCAST_MODES.SHORTCUTS);
});

test('Privacy-first zero echo: password, API key, auth cards, and sensitive inputs immediately clear HUD and block all keys', () => {
  let t = 1000;
  const sm = createKeycastStateMachine({ now: () => t });

  // First show a shortcut on canvas
  sm.onKeyDown({ key: 'k', code: 'KeyK', metaKey: true }, { target: { tagName: 'DIV' }, nowMs: t });
  assert.equal(sm.snapshot(t).length, 1);
  assert.deepEqual(sm.snapshot(t)[0].tokens, ['⌘', 'K']);

  // Focus moves into password input -> instant wipe & zero echo even for Cmd+V / Esc
  const pwInput = { tagName: 'INPUT', type: 'password' };
  assert.equal(classifyKeycastTarget(pwInput), 'sensitive');
  const r1 = sm.onKeyDown({ key: 'v', code: 'KeyV', metaKey: true }, { target: pwInput, nowMs: t + 50 });
  assert.equal(r1.suppressed, true);
  assert.equal(r1.reason, 'sensitive');
  assert.equal(sm.snapshot(t + 50).length, 0);

  // API key field inside auth card -> blocked
  const authContainer = { tagName: 'SECTION', dataset: { codexRole: 'auth' } };
  const apiField = { tagName: 'INPUT', type: 'text', name: 'openai_api_key', parentElement: authContainer };
  assert.equal(classifyKeycastTarget(apiField), 'sensitive');
  const r2 = sm.onKeyDown({ key: 'Escape', code: 'Escape' }, { target: apiField, nowMs: t + 100 });
  assert.equal(r2.suppressed, true);
  assert.equal(sm.snapshot(t + 100).length, 0);

  // Custom [data-egd-sensitive-input="true"] -> blocked
  const customSensitive = { tagName: 'TEXTAREA', dataset: { egdSensitiveInput: 'true' } };
  assert.equal(classifyKeycastTarget(customSensitive), 'sensitive');
  assert.equal(sm.onKeyDown({ key: 'Enter', code: 'Enter' }, { target: customSensitive, nowMs: t + 120 }).suppressed, true);
});

test('Editable fields never echo normal typing or Korean IME, but allow command shortcuts and Esc/Enter', () => {
  let t = 2000;
  const sm = createKeycastStateMachine({ now: () => t });
  const textarea = { tagName: 'TEXTAREA' };
  assert.equal(classifyKeycastTarget(textarea), 'editable');

  // Plain typing & IME suppressed
  assert.equal(sm.onKeyDown({ key: 'a', code: 'KeyA' }, { target: textarea, nowMs: t }).suppressed, true);
  assert.equal(sm.onKeyDown({ key: 'Process', keyCode: 229, isComposing: true }, { target: textarea, nowMs: t + 10 }).suppressed, true);
  assert.equal(sm.onKeyDown({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }, { target: textarea, nowMs: t + 20 }).suppressed, true);
  assert.equal(sm.snapshot(t + 20).length, 0);

  // Command shortcut & Esc/Enter allowed
  const cmdK = sm.onKeyDown({ key: 'k', code: 'KeyK', metaKey: true }, { target: textarea, nowMs: t + 30 });
  assert.equal(cmdK.suppressed, false);
  assert.deepEqual(cmdK.chips[0].tokens, ['⌘', 'K']);

  const esc = sm.onKeyDown({ key: 'Escape', code: 'Escape' }, { target: textarea, nowMs: t + 40 });
  assert.equal(esc.suppressed, false);
  assert.deepEqual(esc.chips[1].tokens, ['Esc']);
});

test('Shortcuts, repeat compression (x2/x3), Shift+drag hold/release, max 2 chips, and blur reset', () => {
  let t = 5000;
  const sm = createKeycastStateMachine({ now: () => t });
  const canvas = { tagName: 'DIV' };

  // Repeated Esc compresses into x2, x3 instead of stacking duplicate chips
  sm.onKeyDown({ key: 'Escape', code: 'Escape' }, { target: canvas, nowMs: t });
  sm.onKeyDown({ key: 'Escape', code: 'Escape' }, { target: canvas, nowMs: t + 150 });
  sm.onKeyDown({ key: 'Escape', code: 'Escape' }, { target: canvas, nowMs: t + 300 });
  let snap = sm.snapshot(t + 300);
  assert.equal(snap.length, 1);
  assert.deepEqual(snap[0].tokens, ['Esc']);
  assert.equal(snap[0].count, 3);

  // Shift + Drag holds while dragging, then expires 800ms after release
  sm.onKeyDown({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }, { target: canvas, nowMs: t + 400 });
  sm.onPointerAction('drag', { shiftKey: true }, { target: canvas, nowMs: t + 450 });
  snap = sm.snapshot(t + 450);
  assert.equal(snap.length, 2);
  assert.deepEqual(snap[1].tokens, ['⇧', '드래그']);
  assert.equal(snap[1].held, true);

  sm.onPointerEnd({ nowMs: t + 900 });
  snap = sm.snapshot(t + 900);
  assert.equal(snap[1].held, false);
  assert.equal(sm.snapshot(t + 1750).length, 0, 'All chips expire cleanly after linger');

  // Window blur clears stuck held modifiers immediately
  sm.onKeyDown({ key: 'Meta', code: 'MetaLeft', metaKey: true }, { target: canvas, nowMs: t + 2000 });
  assert.equal(sm.snapshot(t + 2000).length, 1);
  assert.equal(sm.snapshot(t + 2000)[0].held, true);
  sm.onBlur();
  assert.equal(sm.snapshot(t + 2000).length, 0);

  // Physical key normalization handles macOS Option+1 safely
  assert.equal(normalizeKeyToken({ key: '¡', code: 'Digit1', altKey: true }), '1');
});

test('Keycast HUD CSS lives in EGD-DESIGN-VIRTUAL before REVEAL with pointer-events none, Side-Dock clearance, and zero hex/important', () => {
  const css = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const bStart = css.indexOf('/* EGD-DESIGN-V9-KEYCAST-BEGIN */');
  const bEnd = css.indexOf('/* EGD-DESIGN-V9-KEYCAST-END */');
  const rStart = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  assert.ok(bStart > 0 && bEnd > bStart && rStart > bEnd, 'KEYCAST block must sit inside EGD-DESIGN-VIRTUAL before REVEAL');
  const slice = css.slice(bStart, bEnd);
  assert.match(slice, /pointer-events:\s*none;/);
  assert.match(slice, /user-select:\s*none;/);
  assert.match(slice, /--egd-side-dock-right-offset/);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(slice), false, 'token-only colors');
  assert.equal(/!important/.test(slice), false, 'zero !important');
  assert.equal(/backdrop-filter/.test(slice), false, 'zero backdrop-filter');
});

test('Surface JS wires lazy default-OFF Keycast HUD, state.keycast runtime API, and Settings display toggle', () => {
  const js = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(js, /EGDeskInputKeycast\.sys\.mjs/);
  assert.match(js, /function applyKeycastMode\(/);
  assert.match(js, /state\.keycast\s*=\s*\{/);
  assert.match(js, /settings-display-keycast-/);
});
