import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as DisplaySettings from '../overlay/resources/EGDeskDisplaySettings.sys.mjs';
import * as InputKeycast from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import {
  mountKeycastHud,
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

for (const [attr, hint] of [['aria-label', 'API key'], ['placeholder', 'API 키'], ['placeholder', '토큰']]) {
  test(`Keycast wipes on focus and stays empty for ${attr}=${hint} without an auth ancestor`, () => {
    const events = new Map();
    const win = {
      addEventListener: (name, fn) => events.set(name, fn), removeEventListener: name => events.delete(name),
      setTimeout: () => 1, clearTimeout() {},
    };
    const doc = { ...win, createElement: () => ({ setAttribute() {}, appendChild() {}, replaceChildren() {} }) };
    const hud = mountKeycastHud({ doc, win });
    const target = { tagName: 'INPUT', getAttribute: name => name === attr ? hint : null };
    events.get('keydown')({ key: 'a', metaKey: true, target: { tagName: 'TEXTAREA' } });
    assert.equal(hud.element.hidden, false);
    events.get('focusin')({ target });
    assert.equal(hud.element.hidden, true);
    assert.equal(classifyKeycastTarget(target), 'sensitive');
    for (const event of [{ key: 'Control', ctrlKey: true }, { key: 'a', metaKey: true }, { key: 'Escape' }]) {
      events.get('keydown')({ ...event, target });
      assert.deepEqual(hud.stateMachine.snapshot(), []);
    }
    hud.dispose();
    assert.equal(events.size, 0);
  });
}

function keycastEventFixture() {
  const events = new Map(), timers = new Set();
  const win = {
    addEventListener: (type, fn) => events.set(type, fn), removeEventListener: type => events.delete(type),
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
  };
  const doc = { ...win, createElement: () => ({ children: [], setAttribute() {}, appendChild(node) { this.children.push(node); },
    replaceChildren(...nodes) { this.children = nodes; }, remove() {} }) };
  const hud = mountKeycastHud({ doc, win });
  const send = (type, fields) => events.get(type)(Object.assign(fields, { preventDefault: assert.fail, stopPropagation: assert.fail }));
  const empty = () => {
    assert.deepEqual(hud.stateMachine.snapshot(), []);
    assert.equal(hud.element.hidden, true);
    assert.equal(hud.element.children.length, 0);
    assert.equal(timers.size, 0);
  };
  return { doc, hud, send, empty };
}

function roleTarget(role, hints) {
  const attrs = { role, tabindex: '0', ...hints };
  return { tagName: 'DIV', nodeType: 1, getAttribute: name => attrs[name] ?? null };
}

for (const role of ['textbox', 'searchbox', 'combobox']) {
  test(`Keycast clears prior feedback and suppresses shortcuts on a sensitive ${role}`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    const toolbar = { tagName: 'BUTTON' };
    for (const hints of [{ 'aria-label': 'API 키' }, { name: 'token' }, { placeholder: '토큰 사용량 검색', name: 'api_key' }]) {
      const field = roleTarget(role, hints);
      doc.activeElement = toolbar;
      send('keydown', { target: toolbar, key: 'q', ctrlKey: true });
      assert.equal(hud.stateMachine.snapshot()[0]?.signature, '⌃+Q');
      doc.activeElement = field;
      send('focusin', { target: field }); empty();
      send('keydown', { target: field, key: 'Q', code: 'KeyQ', shiftKey: true }); empty();
      for (const mod of [{ metaKey: true }, { ctrlKey: true }]) {
        send('keydown', { target: field, key: 'k', code: 'KeyK', ...mod }); empty();
      }
      assert.equal(classifyKeycastTarget(field), 'sensitive');
    }
    hud.dispose();
  });

  test(`Keycast keeps ordinary ${role} commands but not typing or IME`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    for (const label of ['파일 검색', '토큰 사용량 검색', 'Search']) {
      const target = roleTarget(role, { 'aria-label': label });
      doc.activeElement = target;
      assert.equal(classifyKeycastTarget(target), 'editable');
      send('keydown', { target, key: 'Q', code: 'KeyQ', shiftKey: true }); empty();
      send('keydown', { target, key: 'ㅏ', code: 'KeyK', which: 229, ctrlKey: true }); empty();
      send('keydown', { target, key: 'Process', code: 'KeyK', metaKey: true }); empty();
      send('keydown', { target, key: 'k', code: 'KeyK', metaKey: true });
      assert.equal(hud.stateMachine.snapshot()[0]?.signature, '⌘+K');
      send('blur', {}); empty();
    }
    hud.dispose();
  });
}

test('Keycast does not infer an editor from a focusable non-input role or its label', () => {
  for (const role of ['button', 'tab', 'menuitem', 'option', 'search']) {
    const target = roleTarget(role, { 'aria-label': 'API 키' });
    assert.equal(classifyKeycastTarget(target), 'none');
    const sm = createKeycastStateMachine();
    assert.equal(sm.onKeyDown({ target, key: 'Q', shiftKey: true }).chips[0]?.signature, '⇧+Q');
  }
});

for (const route of ['ancestor', 'shadow']) {
  test(`Keycast checks deep ${route} focus even when the dispatch path belongs to the previous pane`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    const toolbar = { tagName: 'BUTTON' };
    const event = { target: toolbar, originalTarget: toolbar, composedPath: () => [toolbar] };
    for (const depth of [63, 64, 65, 256]) {
      const marker = { tagName: 'DIV', dataset: {} };
      let active = marker;
      for (let i = 0; i < depth; i++) {
        if (route === 'ancestor') active = { tagName: 'DIV', parentElement: active };
        else {
          const host = { tagName: 'DIV' };
          active.parentNode = host.shadowRoot = { nodeType: 11, host, activeElement: active };
          active = host;
        }
      }
      (route === 'ancestor' ? active : marker).tagName = 'INPUT';
      doc.activeElement = active;
      send('keydown', { ...event, key: 'Q', code: 'KeyQ', shiftKey: true }); empty();
      send('keydown', { ...event, key: 'ㅏ', code: 'KeyK', metaKey: true });
      assert.equal(hud.stateMachine.snapshot()[0]?.signature, '⌘+K');
      if (route === 'ancestor') marker.dataset.codexRole = 'auth';
      else marker.placeholder = '비밀번호';
      send('focusin', { target: active }); empty();
      send('keydown', { ...event, key: '2', code: 'Digit2', altKey: true }); empty();
      send('wheel', { ...event, ctrlKey: true }); empty();
      if (route === 'ancestor') assert.equal(classifyKeycastTarget(active), 'sensitive');
    }
    hud.dispose();
  });
}

for (const ime of [{ which: 229, keyCode: 0 }, { key: 'Process' }]) {
  test(`Keycast suppresses physical Korean IME feedback without consuming input: ${ime.key || 'which=229'}`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    const target = doc.activeElement = { tagName: 'TEXTAREA' };
    for (const fields of [{ key: 'ㅏ', code: 'KeyK', metaKey: true }, { key: 'Enter', code: 'Enter' }]) {
      send('keydown', { target, ...fields, ...ime }); empty();
      assert.equal(normalizeKeyToken({ ...fields, ...ime }), null);
    }
    send('keydown', { target, key: 'Control', code: 'ControlLeft', ctrlKey: true });
    send('keyup', { target, key: 'Process', code: 'ControlLeft', ...ime });
    assert.equal(hud.stateMachine.snapshot()[0].held, false);
    send('blur', {}); empty();
    send('keydown', { target, key: 'ㅏ', code: 'KeyK', which: 75, metaKey: true });
    assert.equal(hud.stateMachine.snapshot()[0]?.signature, '⌘+K');
    hud.dispose();
  });
}

test('Keycast checks a shared suffix once per call without trusting caller-provided visits', () => {
  let reads = 0;
  const host = { tagName: 'DIV', getAttribute(k) { if (k === 'data-codex-role') reads++; return null; } };
  const editor = { tagName: 'TEXTAREA', parentElement: host };
  const slot = { tagName: 'SLOT', parentNode: { nodeType: 11, host } };
  const targets = [editor, slot, slot, host];
  const forged = new Map([[host, editor], [slot, host]]);
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(targets, forged), false);
  assert.equal(reads, 1);
  slot.dataset = { codexRole: 'auth' };
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(targets, forged), true, 'a later branch must still veto');
  delete slot.dataset;
  host.dataset = { egdSensitiveInput: 'true' };
  assert.equal(classifyKeycastTarget(slot, forged), 'sensitive');
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(targets, { visited: forged }), true);
  delete host.dataset;
  assert.equal(classifyKeycastTarget(editor), 'editable');
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(targets), false, 'nothing survives the call');
});

test('Keycast keeps the same cycle and node budget across branches and repeated inputs', () => {
  const shared = {};
  const targets = Array.from({ length: 1023 }, () => ({ parentNode: shared }));
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(targets), false);
  assert.equal(InputKeycast.hasSensitiveKeycastTarget([...targets, {}]), true, '1025 unique nodes');
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(Array(1024).fill(shared)), false);
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(Array(1025).fill(shared)), true);
  const cycle = { parentNode: {} };
  cycle.parentNode.parentNode = cycle;
  assert.equal(InputKeycast.hasSensitiveKeycastTarget([shared, cycle]), true);
  const unreadable = [shared, cycle];
  Object.defineProperty(unreadable, 0, { get() { throw Error('unavailable'); } });
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(unreadable), true);
  assert.equal(InputKeycast.hasSensitiveKeycastTarget(new Map()), true);
});

test('Keycast withholds feedback on cycles or unfinished walks, but shared ancestors and repeated hosts are safe', () => {
  const { doc, hud, send, empty } = keycastEventFixture();
  const host = { tagName: 'DIV' }, button = { tagName: 'BUTTON', parentElement: host };
  const key = { key: 'k', code: 'KeyK', metaKey: true, target: button, originalTarget: button };
  doc.activeElement = host;
  send('keydown', { ...key, composedPath: () => [button, ...Array(256).fill(host)] });
  assert.equal(hud.stateMachine.snapshot()[0]?.signature, '⌘+K');
  host.parentElement = button;
  assert.equal(classifyKeycastTarget(button), 'sensitive');
  send('keydown', key); empty();
  delete host.parentElement;
  host.shadowRoot = { activeElement: host };
  send('keydown', key); empty();
  delete host.shadowRoot;
  let reads = 0;
  const chain = () => ({ tagName: 'DIV', get parentNode() { return ++reads < 4096 ? chain() : null; } });
  doc.activeElement = chain();
  send('keydown', key); empty();
  assert.ok(reads < 4096);
  let shadows = 0;
  const nested = () => ({ tagName: 'DIV', shadowRoot: { get activeElement() { return ++shadows < 4096 ? nested() : null; } } });
  doc.activeElement = nested();
  send('keydown', key); empty();
  assert.ok(shadows < 4096);
  doc.activeElement = button;
  const repeated = Array(256).fill(host);
  send('keydown', { ...key, composedPath: () => [...repeated, { tagName: 'INPUT', placeholder: 'API 키' }] }); empty();
  send('keydown', { ...key, composedPath: () => Array(4096).fill(button) }); empty();
  send('keydown', key);
  assert.equal(hud.stateMachine.snapshot()[0]?.signature, '⌘+K');
  hud.dispose();
});

for (const route of ['composed', 'shadow', 'nested', 'explicit', 'target', 'focus', 'text ancestor', 'frame']) {
  test(`Keycast keydown honors exposed editing behind a plain original host: ${route}`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    const host = { tagName: 'DIV' }, edit = { tagName: 'INPUT', type: 'text' };
    const path = [host];
    const event = { target: host, originalTarget: host, composedPath: () => path };
    doc.activeElement = host;
    if (route === 'composed') path.unshift(edit);
    if (route === 'shadow') host.shadowRoot = { activeElement: edit };
    if (route === 'nested') host.shadowRoot = { activeElement: { tagName: 'DIV', shadowRoot: { activeElement: edit } } };
    if (route === 'explicit') event.explicitOriginalTarget = edit;
    if (route === 'target') event.target = edit;
    if (route === 'focus') doc.activeElement = edit;
    if (route === 'text ancestor') path.unshift({ nodeType: 3, parentNode: { tagName: 'SPAN', parentElement: { isContentEditable: true } } });
    if (route === 'frame') path.unshift({ tagName: 'BROWSER' });
    for (const [key, code] of [['Q', 'KeyQ'], ['&', 'Digit7'], ['Shift', 'ShiftLeft']]) {
      send('keydown', { ...event, key, code, shiftKey: true }); empty();
      send('keyup', { ...event, key, code, shiftKey: false }); empty();
    }
    for (const [fields, expected] of [[{ key: 'q', ctrlKey: true }, '⌃+Q'], [{ key: 'Escape' }, 'Esc'], [{ key: 'Enter' }, 'Enter']]) {
      send('keydown', { ...event, ...fields });
      assert.equal(hud.stateMachine.snapshot().at(-1)?.signature, expected);
      send('blur', {}); empty();
    }
    // Finding an editor must not terminate the scan before a sensitive node.
    path.push({ tagName: 'INPUT', type: 'password' });
    send('keydown', { ...event, key: 'q', ctrlKey: true }); empty();
    hud.dispose();
  });
}

test('Keycast keeps toolbar shifted keys and pointer targets distinct from editing evidence', () => {
  const { doc, hud, send, empty } = keycastEventFixture();
  const toolbar = { tagName: 'BUTTON' }, edit = { tagName: 'TEXTAREA' };
  doc.activeElement = toolbar;
  for (const [key, code, signature] of [['Q', 'KeyQ', '⇧+Q'], ['&', 'Digit7', '⇧+7']]) {
    send('keydown', { target: toolbar, key, code, shiftKey: true });
    assert.equal(hud.stateMachine.snapshot().at(-1)?.signature, signature);
    send('blur', {}); empty();
  }
  send('keydown', { target: toolbar, key: ' ', code: 'Space' });
  doc.activeElement = edit;
  send('pointerdown', { target: toolbar, button: 0 });
  send('pointermove', { target: toolbar, clientX: 12 });
  assert.equal(hud.stateMachine.snapshot().at(-1)?.signature, 'Space+드래그');
  send('pointerup', { target: toolbar });
  send('blur', {}); empty();
  hud.dispose();
});

for (const target of [{ tagName: 'INPUT', type: 'password' }, { tagName: 'INPUT', name: 'api_key' },
  { tagName: 'TEXTAREA', parentElement: { dataset: { codexRole: 'auth' } } },
  { tagName: 'BUTTON', parentElement: { dataset: { egdSensitiveInput: 'true' } } }]) {
  test(`Keycast split focus beats the original target: ${target.type || target.name || target.tagName}`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    const edit = { tagName: 'TEXTAREA' }, toolbar = { tagName: 'BUTTON' };
    doc.activeElement = edit;
    send('keydown', { target: edit, key: 'Alt', code: 'AltLeft', altKey: true });
    assert.equal(hud.element.hidden, false);
    // A split shortcut ran earlier in this same dispatch. Its original event
    // path still points to the editor after the password field received focus.
    doc.activeElement = target;
    send('focusin', { target }); empty();
    send('keydown', { target: edit, originalTarget: edit, composedPath: () => [edit], key: '™', code: 'Digit2', altKey: true }); empty();
    for (const key of ['Alt', 'Control', 'Meta', 'Shift', 'Enter', 'Escape']) {
      send('keydown', { target: toolbar, key }); empty();
    }
    send('keydown', { target: toolbar, key: '한', code: 'KeyG', metaKey: true }); empty();
    send('wheel', { target: toolbar, ctrlKey: true }); empty();
    send('pointerdown', { target: toolbar, button: 2 }); empty();
    send('pointerdown', { target: toolbar, button: 0, shiftKey: true }); empty();
    send('pointermove', { target: toolbar, clientX: 18, clientY: 10, shiftKey: true }); empty();
    doc.activeElement = edit;
    send('keydown', { target: edit, key: 'q', ctrlKey: true });
    assert.deepEqual(hud.stateMachine.snapshot().map(c => c.signature), ['⌃+Q']);
    hud.dispose();
  });
}

for (const path of ['explicit', 'target', 'composed', 'shadow', 'nested shadow', 'previous shadow', 'throwing original']) {
  test(`Keycast sensitive evidence wins over a plain host: ${path}`, () => {
    const { doc, hud, send, empty } = keycastEventFixture();
    const host = { tagName: 'DIV' }, pwd = { tagName: 'INPUT', type: 'password' };
    doc.activeElement = host;
    send('keydown', { target: host, key: 'k', metaKey: true });
    assert.equal(hud.element.hidden, false);
    const event = { target: host, originalTarget: host, explicitOriginalTarget: host };
    if (path === 'explicit') event.explicitOriginalTarget = pwd;
    if (path === 'target') event.target = pwd;
    if (path === 'composed') event.composedPath = () => [host, { nodeType: 3, parentElement: pwd }];
    if (path === 'shadow') host.shadowRoot = { activeElement: pwd };
    if (path === 'nested shadow') host.shadowRoot = { activeElement: { tagName: 'DIV', shadowRoot: { activeElement: pwd } } };
    if (path === 'previous shadow') {
      // A shortcut already focused search, but the original host still exposes
      // the sensitive inner focus in this synthetic dispatch.
      doc.activeElement = { tagName: 'INPUT', type: 'search' };
      host.shadowRoot = { activeElement: pwd };
    }
    if (path === 'throwing original') {
      event.composedPath = () => [pwd, host];
      Object.defineProperty(event, 'originalTarget', { get() { throw new Error('opaque origin'); } });
    }
    send('focusin', event); empty();
    send('keydown', Object.assign(event, { key: 'q', code: 'KeyQ', ctrlKey: true })); empty();
    send('wheel', event); empty();
    hud.dispose();
  });
}

test('Keycast sensitive focus on release clears previous display without a new shortcut', () => {
  const { doc, hud, send, empty } = keycastEventFixture();
  const toolbar = { tagName: 'BUTTON' };
  doc.activeElement = toolbar;
  send('keydown', { target: toolbar, key: 'Control', ctrlKey: true });
  assert.equal(hud.element.hidden, false);
  doc.activeElement = { tagName: 'INPUT', type: 'password' };
  send('keyup', { target: toolbar, key: 'Process', code: 'ControlLeft', keyCode: 229 }); empty();
  hud.dispose();
});

test('Keycast compresses three complete ⌘A presses, not just repeats with ⌘ held', () => {
  let t = 0;
  const sm = createKeycastStateMachine({ now: () => t });
  for (let count = 1; count <= 3; count++) {
    sm.onKeyDown({ key: 'Meta', metaKey: true });
    sm.onKeyDown({ key: 'a', code: 'KeyA', metaKey: true });
    sm.onKeyUp({ key: 'a', metaKey: true });
    sm.onKeyUp({ key: 'Meta' });
    assert.deepEqual(sm.snapshot().map(c => [c.signature, c.count, c.held]), [['⌘+A', count, false]]);
    t += 200;
  }
  assert.equal(sm.snapshot(1599)[0].count, 3);
  assert.deepEqual(sm.snapshot(1600), []);
});

for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
  test(`Keycast releases held keys during IME (${Object.keys(ime)[0]}) without echo`, () => {
    const sm = createKeycastStateMachine({ now: () => 0 });
    sm.onKeyDown({ key: 'Control', ctrlKey: true });
    assert.equal(sm.snapshot()[0].held, true);
    assert.equal(sm.onKeyDown({ key: 'Process', code: 'KeyA', ctrlKey: true, ...ime }).suppressed, true);
    sm.onKeyUp({ key: 'Control', ...ime });
    assert.deepEqual(sm.snapshot(2000), []);
    sm.onKeyDown({ key: ' ', code: 'Space' });
    sm.onKeyUp({ key: 'Process', code: 'Space', ...ime });
    assert.equal(sm.onPointerAction('drag', {}).suppressed, true);
  });
}

// Execute the actual display-tab renderer with a disposable content area. A redraw
// detaches the original radio, so focusing its stale node cannot satisfy the test.
function keycastSettings() {
  const js = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const source = js.slice(js.indexOf('    const renderDisplayTab = '), js.indexOf('    const renderDataTab = '));
  let mode = 'off', focused = null, group;
  const el = (tag, props, ...children) => ({ tag, props, children, focus() { focused = this; } });
  const contentArea = {
    replaceChildren(...sections) {
      focused = null;
      group = sections.find(s => s?.props?.['aria-label'] === '키 입력 표시').children.find(c => c.props.role === 'radiogroup');
    },
    querySelector: selector => group.children.find(r => selector === `[data-testid="${r.props.data.testid}"]`),
  };
  const env = { el, contentArea, DisplaySettings, activeTab: 'display', readDisplaySettings: () => DisplaySettings.DISPLAY_DEFAULTS,
    displayChoiceGroup: () => null, contextSuggestSettingsSection: () => null, keycastSaveWarning: () => '',
    displayFeedback: {}, readKeycastMode: () => mode, saveKeycastMode: id => { mode = id; } };
  new Function(...Object.keys(env), `${source}\nrenderDisplayTab();`)(...Object.values(env));
  return { get group() { return group; }, get focused() { return focused; }, get mode() { return mode; } };
}

test('Keycast settings use the motion segments with one checked tab stop after clicking', () => {
  const ui = keycastSettings();
  const check = index => {
    assert.match(ui.group.props.class, /\begd-settings-segmented\b/);
    assert.deepEqual(ui.group.children.map(r => r.children[0]), ['끔 (기본)', '단축키·콤보 표시']);
    ui.group.children.forEach(({ props }, i) => {
      assert.equal(props.role, 'radio');
      assert.equal(props.tabindex, index === i ? '0' : '-1');
      assert.equal(props['aria-checked'], String(index === i));
      assert.equal(props.class.split(' ').includes('egd-settings-segment-active'), index === i);
    });
  };
  check(0);
  assert.match(ui.group.props.class, /\begd-settings-keycast\b/);
  const css = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const block = css.slice(css.indexOf('/* EGD-DESIGN-V9-KEYCAST-BEGIN */'), css.indexOf('/* EGD-DESIGN-V9-KEYCAST-END */'));
  const selected = block.match(/@media \(forced-colors: none\) and \(prefers-contrast: no-preference\)\s*\{\s*:root\.egd-design-virtual \.egd-settings-keycast > \[aria-checked="true"\]:not\(:focus-visible\)\s*\{([^}]*)\}/)?.[1] || '';
  assert.equal(selected.trim(), 'box-shadow: inset 0 0 0 1px var(--egd-on-surface-variant);');
  assert.match(css, /--egd-on-surface-variant:\s*#[\da-f]{6};/i);
  ui.group.children[1].props.onclick();
  check(1);
  assert.equal(ui.mode, 'shortcuts');
  assert.equal(ui.focused, ui.group.children[1]);
});

test('Keycast restores focus to the current radio after the native Space click', () => {
  const ui = keycastSettings();
  const active = ui.group.children[1];
  active.focus();
  active.props.onkeydown?.({ key: ' ', preventDefault: () => assert.fail('native Space must still click') });
  active.props.onclick();
  assert.equal(ui.mode, 'shortcuts');
  assert.equal(ui.focused, ui.group.children[1]);
});

test('Keycast settings wrap on arrows, support Home/End, and leave Tab/Escape alone', () => {
  const ui = keycastSettings();
  for (const [key, index] of [['ArrowRight', 1], ['ArrowDown', 0], ['ArrowLeft', 1], ['ArrowUp', 0], ['End', 1], ['Home', 0], ['Tab', null], ['Escape', null]]) {
    const radio = ui.focused || ui.group.children[0];
    let prevented = false, stopped = false;
    radio.props.onkeydown?.({ key, preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
    assert.equal(prevented, index !== null, key);
    assert.equal(stopped, index !== null, key);
    if (index === null) assert.equal(ui.focused, radio);
    else {
      assert.equal(ui.mode, index ? 'shortcuts' : 'off');
      assert.equal(ui.focused, ui.group.children[index]);
      assert.equal(ui.focused.props['aria-checked'], 'true');
      assert.equal(ui.focused.props.tabindex, '0');
    }
  }
});

for (const [route, ime] of [['composing', { isComposing: true }], ['229', { keyCode: 229 }],
  ['both', { isComposing: true, keyCode: 229 }], ['Process', { key: 'Process' }]]) {
  test(`Keycast settings leave both opt-in states and focus unchanged under IME: ${route}`, () => {
    for (const enabled of [false, true]) {
      const ui = keycastSettings();
      if (enabled) ui.group.children[1].props.onclick();
      const radio = ui.group.children[Number(enabled)];
      radio.focus();
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', enabled ? 'Home' : 'End']) {
        radio.props.onkeydown({ key, code: key, ...ime, preventDefault: assert.fail, stopPropagation: assert.fail });
        assert.equal(ui.mode, enabled ? 'shortcuts' : 'off');
        assert.equal(ui.focused, radio);
        assert.equal(ui.group.children[Number(enabled)], radio);
      }
    }
  });
}

test('Keycast IME keyup with a physical modifier code releases only that modifier', () => {
  const sm = createKeycastStateMachine({ now: () => 0 });
  sm.onKeyDown({ key: 'Control', ctrlKey: true });
  sm.onKeyDown({ key: 'Shift', ctrlKey: true, shiftKey: true });
  sm.onKeyUp({ key: 'Process', code: 'ShiftRight', isComposing: true, ctrlKey: true });
  assert.deepEqual(sm.snapshot().map(c => [c.signature, c.held]), [['⌃', true]]);
  sm.onKeyUp({ key: 'Process', code: 'ControlLeft', keyCode: 229 });
  assert.deepEqual(sm.snapshot(600), []);
});

test('Keycast honors logical modifier remapping before falling back to physical code', () => {
  const sm = createKeycastStateMachine({ now: () => 0 });
  sm.onKeyDown({ key: 'Meta', code: 'ControlLeft', metaKey: true });
  sm.onKeyUp({ key: 'Meta', code: 'ControlLeft' });
  assert.deepEqual(sm.snapshot(600), []);
});

test('Keycast recovers lost keyups from explicit flags, including remapped keys under IME', () => {
  for (const [press, release, next] of [
    [{ key: 'Meta', code: 'ControlLeft', metaKey: true }, { key: 'Process', code: 'ControlLeft', keyCode: 229, metaKey: false }],
    [{ key: 'Control', ctrlKey: true }, { key: 'Process', keyCode: 229, ctrlKey: false }],
    [{ key: 'Control', ctrlKey: true }, null, { key: '한', isComposing: true, ctrlKey: false }],
    [{ key: 'Alt', altKey: true }, null, { key: 'a', altKey: false }],
  ]) {
    const sm = createKeycastStateMachine({ now: () => 0 });
    sm.onKeyDown(press);
    assert.equal(sm.snapshot()[0].held, true);
    if (release) sm.onKeyUp(release);
    if (next) assert.equal(sm.onKeyDown(next).suppressed, true);
    assert.deepEqual(sm.snapshot(601), [], press.key);
  }
});

test('Keycast keeps a second physical Shift, then a different modifier, until explicit release or blur', () => {
  const sm = createKeycastStateMachine({ now: () => 0 });
  for (const code of ['ShiftLeft', 'ShiftRight']) sm.onKeyDown({ key: 'Shift', code, shiftKey: true });
  sm.onKeyUp({ key: 'Shift', code: 'ShiftLeft', shiftKey: true });
  assert.deepEqual(sm.snapshot(800).map(c => [c.signature, c.held]), [['⇧', true]]);
  sm.onKeyDown({ key: 'Control', shiftKey: true, ctrlKey: true });
  sm.onKeyDown({ key: 'Process', shiftKey: false, ctrlKey: true, isComposing: true });
  assert.deepEqual(sm.snapshot().map(c => [c.signature, c.held]), [['⌃', true]]);
  sm.onBlur();
  assert.deepEqual(sm.snapshot(), []);
});

test('Keycast distinguishes usage search from secret fields without overriding stronger markers', () => {
  const search = { tagName: 'INPUT', placeholder: '토큰 사용량 검색' };
  assert.equal(classifyKeycastTarget(search), 'editable');
  for (const marker of [{ name: 'api_token' }, { type: 'password' }, { ariaLabel: '인증 토큰' },
    { placeholder: '액세스 토큰 사용량 검색' }, { dataset: { egdSensitiveInput: 'true' } }]) {
    assert.equal(classifyKeycastTarget({ ...search, ...marker }), 'sensitive');
  }
});

// Exercise the real controller + tab renderers together, without a profile or window.
function keycastLifecycle() {
  const js = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const section = (from, to) => {
    const start = js.indexOf(from), end = js.indexOf(to, start);
    assert.ok(start > 0 && end > start);
    return js.slice(start, end);
  };
  const listeners = new Map();
  const win = {
    addEventListener(name, fn) { if (name !== 'unload') listeners.set(name, fn); },
    removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
  };
  const doc = { ...win, createElement: () => ({ setAttribute() {}, remove() {} }) };
  const el = (tag, props, ...children) => ({ tag, props, children: children.filter(Boolean),
    appendChild(c) { this.children.push(c); }, focus() { doc.activeElement = this; },
    setAttribute(key, value) { this.props[key] = value; }, getAttribute(key) { return this.props[key]; },
    removeAttribute(key) { delete this.props[key]; }, set textContent(value) { this.children = [value]; },
    replaceChildren(...children) { this.children = children; },
  });
  const contentArea = { children: [],
    replaceChildren(...children) { doc.activeElement = null; this.children = children.filter(Boolean); },
    querySelector(selector) {
      const find = list => {
        for (const item of list) {
          if (typeof item !== 'object') continue;
          if (`[data-testid="${item.props?.data?.testid}"]` === selector) return item;
          const found = find(item.children);
          if (found) return found;
        }
      };
      return find(this.children);
    },
  };
  const store = new Map();
  const prefs = {
    prefHasUserValue: key => store.has(key), getStringPref: key => store.get(key),
    setStringPref(key, value) { store.set(key, value); }, clearUserPref(key) { store.delete(key); },
  };
  const { promise, resolve } = Promise.withResolvers();
  const state = { codexBridge: { async loadContextSuggestSettings() {
    state.contextSuggestSettings = { status: 'loading' };
    await promise;
    state.contextSuggestSettings = { status: 'ready' };
  } } };
  const ContextSuggestSettings = { renderContextSuggestSettings: ({ view }) =>
    el('section', { data: { testid: 'settings-context-suggest' } }, view.status) };
  let display = DisplaySettings.DISPLAY_DEFAULTS;
  const env = { document: doc, window: win, state, servicesRef: () => ({ prefs }), InputKeycast, DisplaySettings,
    el, contentArea, ContextSuggestSettings, AccountSettingsView: {},
    readDisplaySettings: () => display, saveDisplaySettings: value => { display = value; } };
  const code = section('  let keycastHudInstance = null;', '  function toggleSideDockFromUserAction()')
    + "let activeTab = 'display';" + section('    const displayFeedback = { theme:', "    const tabs = el('div', { class: 'egd-settings-tabs'")
    + "renderDisplayTab(); return tab => { activeTab = tab; if (tab === 'data') renderDataTab(); else renderDisplayTab(); };";
  const show = new Function(...Object.keys(env), code)(...Object.values(env));
  const node = id => contentArea.querySelector(`[data-testid="settings-${id}"]`);
  return { node, click: id => node(`display-${id}`).props.onclick(), show, prefs, store, doc, listeners,
    controller: state.keycast, finish: async () => { resolve(); await new Promise(r => setImmediate(r)); } };
}

for (const failure of ['throws', 'ignored']) {
  test(`Keycast cannot mount on an unconfirmed opt-in (${failure})`, () => {
    const u = keycastLifecycle();
    u.click('theme-dark');
    u.prefs.setStringPref = () => { if (failure === 'throws') throw Error('read only'); };
    u.click('keycast-shortcuts');
    assert.equal(u.listeners.size, 0);
    assert.equal(u.controller.isEnabled(), false);
    assert.equal(u.controller.getMode(), 'off');
    assert.equal(u.doc.activeElement, u.node('display-keycast-off'));
    assert.equal(u.node('display-theme-dark').props['aria-checked'], 'true');
    assert.match(u.node('display-keycast-status').children[0], /저장하지 못/, 'the reason stands under the choice that did not hold');
    assert.equal(u.node('display-keycast-status').props.hidden, null);
  });
}

test('Keycast stops on failed clear, shows no false success, and can retry from either tab', () => {
  const u = keycastLifecycle();
  u.click('keycast-shortcuts');
  assert.equal(u.listeners.size, 10);
  const note = () => u.node('display-reset-note').children[0];
  assert.equal(u.node('display-reset'), undefined, 'the reset lives on 데이터와 초기화 only');
  assert.equal(u.node('display-keycast-status').props.hidden, 'true');
  const clear = u.prefs.clearUserPref;
  u.prefs.clearUserPref = () => { throw Error('read only'); };
  u.show('data');
  assert.match(note(), /키 입력 표시.*끔/);
  u.click('reset');
  assert.equal(u.listeners.size, 0);
  assert.equal(u.controller.getMode(), 'off');
  assert.equal(u.store.get(InputKeycast.KEYCAST_PREF_KEY), 'shortcuts');
  assert.match(note(), /저장하지 못/);
  assert.equal(u.node('display-reset').props.disabled, null);
  u.show('display');
  assert.equal(u.node('display-keycast-off').props['aria-checked'], 'true');
  assert.match(u.node('display-keycast-status').children[0], /다시 시작/);
  u.prefs.clearUserPref = clear;
  u.click('keycast-off');
  assert.equal(u.store.size, 0, 'pressing 끔 again retries on 화면·입력');
  assert.equal(u.node('display-keycast-status').props.hidden, 'true');
  u.click('keycast-shortcuts');
  u.prefs.clearUserPref = () => { throw Error('read only'); };
  u.show('data');
  u.click('reset');
  assert.match(note(), /저장하지 못/);
  u.prefs.clearUserPref = clear;
  u.click('reset');
  assert.equal(u.store.size, 0);
  assert.equal(u.node('display-reset').props.disabled, 'true');
  assert.equal(u.node('display-reset-note').props.data.state, 'done');
});

for (const action of ['keycast-shortcuts', 'motion-reduce', 'keycast-off', 'data']) {
  test(`Late suggestion response preserves current focus after ${action}`, async () => {
    const u = keycastLifecycle();
    u.click('keycast-shortcuts');
    if (action === 'data') u.show('data');
    if (action !== 'keycast-shortcuts') u.click(action === 'data' ? 'reset' : action);
    const current = u.doc.activeElement;
    assert.ok(current);
    await u.finish();
    assert.equal(u.doc.activeElement, current);
    if (action !== 'data') assert.equal(u.node('context-suggest').children[0], 'ready');
    else assert.equal(u.node('context-suggest'), undefined);
  });
}

test('Keycast undoes an unconfirmed opt-in even if the pref setter changed storage before throwing', () => {
  const u = keycastLifecycle();
  const set = u.prefs.setStringPref;
  u.prefs.setStringPref = (k, v) => { set(k, v); throw Error('unconfirmed'); };
  u.click('keycast-shortcuts');
  assert.equal(u.controller.getMode(), 'off');
  assert.equal(u.store.has(InputKeycast.KEYCAST_PREF_KEY), false);
  assert.equal(u.listeners.size, 0);
});

test('Keycast runtime mode changes update mounted settings without taking sibling focus', () => {
  const u = keycastLifecycle();
  u.click('motion-reduce');
  const current = u.doc.activeElement;
  assert.equal(u.controller.setMode('shortcuts'), 'shortcuts');
  assert.equal(u.node('display-keycast-shortcuts').props['aria-checked'], 'true');
  assert.equal(u.node('display-keycast-shortcuts').props.tabindex, '0');
  assert.equal(u.doc.activeElement, current);
  u.show('data');
  assert.match(u.node('display-reset-note').children[0], /키 입력 표시/);
  assert.equal(u.controller.setMode('off'), 'off');
  assert.doesNotMatch(u.node('display-reset-note').children[0], /키 입력 표시/);
});

test('Keycast does not leave an explicit off preference enabled after a failed readback', () => {
  const u = keycastLifecycle();
  u.store.set(InputKeycast.KEYCAST_PREF_KEY, 'off');
  const get = u.prefs.getStringPref;
  u.prefs.getStringPref = key => {
    if (get(key) === 'shortcuts') throw Error('unreadable');
    return get(key);
  };
  u.click('keycast-shortcuts');
  assert.equal(u.listeners.size, 0);
  assert.equal(normalizeKeycastMode(u.store.get(InputKeycast.KEYCAST_PREF_KEY)), 'off');
  assert.match(u.node('display-keycast-status').children[0], /꺼짐으로 유지/);
  assert.doesNotMatch(u.node('display-keycast-status').children[0], /다시 시작/);
});

test('Selecting the active preference twice preserves it, but an ignored clear always stops capture', () => {
  const u = keycastLifecycle();
  u.click('keycast-shortcuts');
  u.prefs.setStringPref = () => { throw Error('read only'); };
  u.click('keycast-shortcuts');
  assert.equal(u.listeners.size, 10);
  assert.equal(u.node('display-keycast-shortcuts').props['aria-checked'], 'true');
  u.prefs.clearUserPref = () => {};
  u.click('keycast-off');
  assert.equal(u.listeners.size, 0);
  assert.equal(u.doc.activeElement, u.node('display-keycast-off'));
  assert.match(u.node('display-keycast-status').children[0], /다시 시작/);
  u.show('data');
  assert.match(u.node('display-reset-note').children[0], /다시 시작/);
  assert.equal(u.node('display-reset').props.disabled, null);
});
