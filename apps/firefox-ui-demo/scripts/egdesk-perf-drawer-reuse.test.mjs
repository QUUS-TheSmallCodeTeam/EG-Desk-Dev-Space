import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const base = 'a09d6ce6', candidate = 'd533e77d';
const surface = 'overlay/JS/eg-desk-surface.uc.js';
const app = new URL('../', import.meta.url);
const current = readFileSync(new URL(surface, app), 'utf8');
const gitShow = (rev, file) => execFileSync('git', ['show', `${rev}:apps/firefox-ui-demo/${file}`], { cwd: app, encoding: 'utf8', maxBuffer: 8 << 20 });
const choice = "(typeof drawerReuseOn === 'function' && drawerReuseOn() ? drawerClassObserver(MO) : MO)";
function off(source) {
  return source.replace(/^  \/\/ DRAWER-REUSE-BEGIN\n[\s\S]*?^  \/\/ DRAWER-REUSE-END\n/gm, '')
    .replace(/^.* \/\/ DRAWER-REUSE\n/gm, '').replaceAll(choice, 'MO')
    .replace("(typeof drawerReuseOn === 'function' && drawerReuseOn() && closeAgendaSwitcher.cache) || el(", 'el(')
    .replace(/^.*EGDESK_PERF_DRAWER_REUSE.*\n/gm, '');
}
test('fixed git revisions: disabling the optional hooks yields byte-identical production paths', () => {
  for (const file of [surface, 'helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs', 'overlay/CSS/eg-desk-surface.uc.css']) {
    assert.ok(off(gitShow(candidate, file)) === gitShow(base, file), file);
  }
});
const fitSource = current.slice(current.indexOf('  let drawerReuseEnabled ='), current.indexOf('  function trimLinkMatch'));
function measureFit(on, width, offset) {
  const tasks = []; let dirty = true, flushes = 0, reads = 0;
  const style = new Proxy({}, { set(o, k, v) { dirty ||= (o[k] ?? '') !== v; o[k] = v; return true; } });
  const measure = () => { if (dirty) { flushes++; dirty = false; } };
  const w = Math.min(396, width - 20);
  const left = () => style.left ? parseFloat(style.left) : width - w - (parseFloat(style.right) || 10);
  const hud = { style, classList: { contains: () => false }, getBoundingClientRect() {
    reads++; measure(); return { left: left() + offset, right: left() + offset + w, width: w };
  } };
  runInNewContext(fitSource + `\ndrawerReuseField({ capabilities: { perfDrawerReuse: on } }); syncHudViewportFit();`, {
    on, document: { getElementById: () => hud }, getComputedStyle() { measure(); return { left: left() + 'px', transform: 'none' }; },
    window: { innerWidth: width, requestAnimationFrame: cb => tasks.push(cb), setTimeout: cb => tasks.push(cb) },
  });
  tasks.forEach(cb => cb());
  return { flushes, reads, left: left() + offset };
}
test('layout dirty/read barrier and CSS box read counts across open, animation frame and settled timer', t => {
  for (const width of [1280, 320]) {
    const off = measureFit(false, width, -4), on = measureFit(true, width, -4);
    assert.equal(on.left, off.left); assert.equal(on.reads, 1); assert.equal(off.reads, 9);
    assert.ok(on.flushes < off.flushes); t.diagnostic(`${width}px off/on flushes ${off.flushes}/${on.flushes}, box reads ${off.reads}/${on.reads}`);
  }
});
test('one root-class mutation: identical target/options share one native delivery and retain every listener', t => {
  const setups = [...current.matchAll(/\w+LookObserver = new (\([^\n]*drawerClassObserver\(MO\)[^\n]*?\))\(\(\) => \{[^]*?\w+LookObserver\.observe\(document\.documentElement, (\{ attributes: true, attributeFilter: \['class'\] \})\)/g)];
  assert.ok(setups.length > 1);
  const counts = [false, true].map(on => {
    const native = new Set(); let callbackCount = 0;
    class MO { constructor(fn) { this.fn = fn; } observe() { native.add(this); } disconnect() { native.delete(this); } }
    const hooks = runInNewContext(fitSource + `\ndrawerReuseField({ capabilities: { perfDrawerReuse: on } });\n[` + setups.map(([,ctor,opts]) => `(() => { const sub = new ${ctor}(notify); sub.observe(root, ${opts}); return sub; })()`).join(',') + ']', { MO, root: {}, on, notify() { callbackCount++; } });
    let deliveries = 0; for (const obs of native) { deliveries++; obs.fn([{ attributeName: 'class' }]); }
    assert.equal(callbackCount, setups.length); hooks.forEach(h => h.disconnect()); assert.equal(native.size, 0); return deliveries;
  });
  t.diagnostic('native root callbacks per class action off/on: ' + counts.join('/')); assert.deepEqual(counts, [setups.length, 1]);
});

function hudSequence(source, enable) {
  const toggle = source.slice(source.indexOf('  function toggleHUD('), source.indexOf('  function detachCodexChatFromHud('));
  const mount = source.slice(source.indexOf('  function mountCodexHUD('), source.indexOf('  function installNativeGestureHelperBridge('));
  const begin = mount.indexOf("    if (typeof drawerReuseOn === 'function' && drawerReuseOn() && mode === 'hud')");
  const lifecycle = begin < 0 ? '' : mount.slice(begin, mount.indexOf('    unsubscribe = codexBridge.subscribe(render)', begin));
  const guard = mount.split('\n').find(line => line.includes('drawerDirty = true; return;')) || '';
  const title = {}, body = {}, hud = { dataset: {}, querySelector: () => title, classList: { add() {}, remove() {} } };
  const state = { codex: { hudView: 'list' }, codexBridge: { openHudHome() { state.codex.hudView = 'list'; emit?.(state.codex); } } };
  let mounts = 0, draws = 0, disconnects = 0, emit;
  const context = { state, document: { getElementById: id => id === 'egd-hud' ? hud : body }, drawerReuseOn: () => enable,
    revealPresentationHiddenHud: () => false, syncHudViewportFit() {}, syncMaximizeHudAfterToggle() {}, getCodexThreadById: () => null,
    mountCodexHUD(body, codexBridge) {
      mounts++;
      const local = { body, codexBridge, state, drawerReuseOn: () => enable, mode: 'hud', choice: { dispose() {} },
        composerObserver: { disconnect() { disconnects++; }, observe() {} }, noteDraw: () => { draws++; } };
      body.querySelector = () => null;
      emit = runInNewContext(`let drawerPaused = false, drawerDirty = false, compositionInProgress = false, deferredCodex, pendingMessageScroll;
        const render = () => { ${guard}\n noteDraw(); };\n${lifecycle}\nrender(); render`, local);
      body._codexCleanup = () => { emit = null; };
    } };
  const action = runInNewContext(toggle + '\ntoggleHUD', context);
  action('chat', 'Chat'); action(null); action('chat', 'Chat');
  const warm = { mounts, draws };
  action(null); emit?.(); emit?.(); const hiddenDraws = draws - warm.draws;
  action('chat', 'Chat'); return { warm, hiddenDraws, draws, disconnects, visible: state.hudOpen };
}
test('HUD reopens unchanged without remount; two hidden notifications cause one refresh on reveal', () => {
  const legacy = hudSequence(gitShow(base, surface), false), off = hudSequence(gitShow(candidate, surface), false);
  assert.deepEqual(off, legacy); assert.deepEqual(off.warm, { mounts: 2, draws: 2 });
  const on = hudSequence(current, true);
  assert.deepEqual(on.warm, { mounts: 1, draws: 1 }); assert.equal(on.hiddenDraws, 0);
  assert.equal(on.draws, 2); assert.equal(on.disconnects, 2); assert.equal(on.visible, true);
});

test('rail search keeps unchanged rows, routes the click to the current result, and repaints a changed title', () => {
  const start = current.indexOf('  function renderRailSearchPanel('), end = current.indexOf('  function openRailSearchPanel()', start);
  let nodes = 0, title = 'First', row, clicked;
  const panel = { contains: () => false, replaceChildren() {} };
  const types = { normalizeScope: () => 'all', RAIL_SEARCH_SCOPES: [], emptyState: () => null };
  const context = { panel, state: { railSearch: { activeIndex: 0, moreCount: 0 } }, drawerReuseOn: () => true,
    document: { activeElement: null }, RailSearchView: types, updateRailSearchPanelPlacement() {}, updateRailSearchActiveRow() {},
    buildRailSearchResults: () => [{ key: 'one', section: 'test', type: 'board', typeLabel: 'Board', title, subtitle: 'Detail' }],
    executeRailSearchResult: value => { clicked = value; },
    el(tag, props) { nodes++; const node = { tag, props }; if (props.data?.key === 'one') row = node; return node; },
  };
  const render = runInNewContext(current.slice(start, end) + '\nrenderRailSearchPanel', context);
  render(panel); const count = nodes, first = row; render(panel); assert.equal(nodes, count); assert.equal(row, first);
  row.props.onclick({ preventDefault() {}, stopPropagation() {} }); assert.equal(clicked, 'one');
  title = 'Updated'; render(panel); assert.notEqual(row, first); assert.ok(nodes > count);
});
