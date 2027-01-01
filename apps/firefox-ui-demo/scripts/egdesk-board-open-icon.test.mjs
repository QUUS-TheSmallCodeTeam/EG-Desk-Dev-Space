import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { readFileSync } from 'node:fs';

const app = new URL('../', import.meta.url);
const surface = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(new URL(rel, app), 'utf8');
const js = read(surface);
const section = /^  \/\/ EGD-DESIGN-V9-BOARDOPENICON-JS-BEGIN\n[\s\S]*?^  \/\/ EGD-DESIGN-V9-BOARDOPENICON-JS-END\n/m;
function range(text, start, end) {
  const i = text.indexOf(start), j = text.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start);
  return text.slice(i, j);
}
function node(tag, attrs, ...children) {
  return { tag, attrs, children,
    addEventListener() {}, appendChild(c) { children.push(c); },
    replaceChild(c, old) { assert.equal(old, children[0]); children[0] = c; },
    get firstElementChild() { return children[0]; },
    querySelector(selector) {
      if (attrs.id === selector.slice(1) || attrs.class?.split(' ').includes(selector.slice(1))) return this;
      for (const child of children) { const hit = child?.querySelector?.(selector); if (hit) return hit; }
      return null;
    },
  };
}
function railWorld() {
  let rail = null, clicks = 0;
  const state = { codex: {}, agenda: { hasSavedState: true }, boards: { projections: {} }, railSearch: {} };
  const document = { querySelector: s => rail?.querySelector(s) };
  const noop = () => {};
  const deps = { state, el: node, svgEl: node, document, viewportBoardLabel: () => ({ text: '' }),
    buildWindowControls: noop, toggleAgendaSwitcher: noop, toggleDeskMinimap: noop, portableExportReady: noop,
    portableImportReady: noop, reviewHandoffReady: noop, buildResourceGadget: noop, queueMicrotask: noop,
    syncViewportAgendaRail: noop, syncDeskRecordStatus: noop, buildRailDeskRecord: noop, restoreSavedAgendaState: () => ++clicks };
  const api = new Function(...Object.keys(deps), [js.match(section)[0], range(js, '  const DESK_ICON_SHAPES', '  function normalizeSourcePart'),
    range(js, '  function buildDeskRail()', '\n  }\n') + '\n  }', 'return { buildDeskRail, bridgeBoardOpenIconField, deskIcon };'].join('\n'))(...Object.values(deps));
  return { build() { rail = api.buildDeskRail(); }, cap(value) { Object.assign(state.codex, api.bridgeBoardOpenIconField({ capabilities: { boardOpenIcon: value } })); },
    button: () => document.querySelector('.egd-rail-restore-btn'), history: () => document.querySelector('#egd-recovery-open'),
    state, icon: api.deskIcon, clicks: () => clicks };
}
const paths = icon => icon.children.map(({ tag, attrs }) => [tag, attrs]);
test('stored Board shape is not recovery, reopen or square fallback; SVG sizing, colour and stroke are unchanged', () => {
  const w = railWorld(), icon = w.icon('boardOpen');
  assert.deepEqual(icon.attrs, w.icon('recovery').attrs);
  for (const name of ['recovery', 'reopen', 'square']) assert.notDeepEqual(paths(icon), paths(w.icon(name)));
});
test('late capability swaps only the SVG and restores the exact original on withdrawal, with no look dependency', () => {
  const w = railWorld(); w.build();
  const button = w.button(), original = button.firstElementChild, history = w.history().firstElementChild;
  for (const off of [undefined, 'on', 1, false]) { w.cap(off); assert.deepEqual(w.state.codex, {}); assert.equal(button.firstElementChild, original); }
  assert.deepEqual(paths(original), paths(w.icon('recovery')));
  w.cap(true); const next = button.firstElementChild;
  assert.equal(w.state.codex.boardOpenIconUi, true); assert.deepEqual(paths(next), paths(w.icon('boardOpen')));
  w.cap(true); assert.equal(button.firstElementChild, next); assert.equal(w.button(), button);
  assert.equal(button.attrs.title, '저장된 보드 열기'); assert.equal(button.attrs['aria-label'], button.attrs.title);
  button.attrs.onclick({ stopPropagation() {} }); assert.equal(w.clicks(), 1);
  w.cap(undefined); assert.equal(w.state.codex.boardOpenIconUi, false); assert.equal(button.firstElementChild, original);
  assert.equal(w.history().firstElementChild, history);
});
test('capability received before rail creation is reflected on the first render', () => {
  const w = railWorld(); w.cap(true); w.build();
  assert.deepEqual(paths(w.button().firstElementChild), paths(w.icon('boardOpen')));
  assert.deepEqual(paths(w.history().firstElementChild), paths(w.icon('recovery')));
});
test('bridge defaults on with explicit opt-out; both observation hooks resolve the top-level helper and checker lists the screen flag', () => {
  const bridgeSrc = read('helper/codex-bridge-server.mjs');
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag helper must exist');
  const capLine = '...(isDefaultOnFlag(process.env.EGDESK_BOARD_OPEN_ICON) ? { boardOpenIcon: true } : {}),';
  assert.ok(bridgeSrc.includes(capLine), 'bridge must expose boardOpenIcon via isDefaultOnFlag');
  const evalCap = envVal => new Function('process', `${helperDecl}; return { ${capLine} };`)({
    env: envVal === undefined ? {} : { EGDESK_BOARD_OPEN_ICON: envVal },
  });
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap(onVal), { boardOpenIcon: true }, `ON value ${String(onVal)} enables boardOpenIcon`);
  }
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
    const caps = evalCap(offVal);
    assert.deepEqual(caps, {}, `opt-out value ${offVal} must omit boardOpenIcon`);
    assert.equal(Object.hasOwn(caps, 'boardOpenIcon'), false);
  }
  assert.match(read('helper/egdesk-real-engine-check.mjs'), /'EGDESK_BOARD_OPEN_ICON',/);
  assert.equal(js.match(/typeof bridgeBoardOpenIconField === 'function' \? bridgeBoardOpenIconField\(bridgeState\)/g)?.length, 2);
  assert.match(js, /\n  function bridgeBoardOpenIconField\(/); assert.match(js, /\n  function syncBoardOpenIcon\(/);
});
test('default-off identity at the implementation commit, limited to changed code neighbourhoods', t => {
  const base = '226dc030', lane = '31f73dcb53847f82b0b5cf0f017eb9d38e57d5a4';
  const git = args => execGitSyncCached(args, { cwd: app, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 25 });
  try { for (const rev of [base, lane]) git(['cat-file', '-e', `${rev}^{commit}`]); }
  catch { return t.skip('base or implementation commit unavailable'); }
  const from = (rev, rel) => git(['show', `${rev}:apps/firefox-ui-demo/${rel}`]);
  for (const [rel, anchors] of [[surface, ['  const DESK_ICON_SHAPES', '    folder: [[', '    rail.appendChild(right);', 'typeof bridgeReopenClosedField']],
    ['helper/codex-bridge-server.mjs', ['process.env.EGDESK_REOPEN_CLOSED']], ['helper/egdesk-real-engine-check.mjs', ["'EGDESK_REOPEN_CLOSED',"]]]) {
    const clean = from(lane, rel).replace(section, '').replace(/^.*EGDESK_BOARD_OPEN_ICON.*\n/gm, '');
    const windows = (s, anchor) => s.split('\n').flatMap((line, i, lines) => line.includes(anchor) ? [lines.slice(i-3, i+5).join('\n')] : []);
    for (const anchor of anchors) {
      const expected = windows(from(base, rel), anchor); assert.ok(expected.length);
      assert.deepEqual(windows(clean, anchor), expected, `${rel}:${anchor}`);
    }
  }
});
