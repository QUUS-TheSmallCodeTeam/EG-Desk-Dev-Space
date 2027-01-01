import test from 'node:test';
import assert from 'node:assert/strict';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const app = new URL('../', import.meta.url);
const css = 'overlay/CSS/eg-desk-surface.uc.css';
const js = 'overlay/JS/eg-desk-surface.uc.js';
const base = 'b4a3997a', implementation = '7bb64f8d';
const git = args => execGitSyncCached(args, { cwd: app, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const show = (revision, file) => git(['show', `${revision}:apps/firefox-ui-demo/${file}`]);
function section(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, `${start} to ${end}`);
  return source.slice(from, to);
}

test('fixed implementation vs base: no runtime changes outside S11', t => {
  let changed;
  try { changed = git(['diff', '--name-only', base, implementation, '--', 'overlay', 'helper']); }
  catch (error) {
    if (error.code === 'EGUARD') return t.skip('gate guard blocks git');
    throw error;
  }
  assert.deepEqual(changed.trim().split('\n'),
    [css, js].map(file => `apps/firefox-ui-demo/${file}`));
  for (const [file, start, end] of [
    [css, '/* EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE', '/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE'],
    [js, '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN', '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END'],
  ]) {
    const outside = revision => {
      const source = show(revision, file);
      return source.replace(section(source, start, end), '').replace(/^.*\/\/ EGDESK_PROGRESSIVE_DISCLOSURE \(default off\).*\n/gm, '');
    };
    assert.ok(outside(base) === outside(implementation), `${file}: identical unflagged bytes`);
  }
});

// Run the production dock builder, S11 surface hooks, keyboard handlers and full
// stylesheet in an isolated renderer. No running EG-Desk or bridge is contacted.
function probe(route, chosen) {
  // '닫기' (trash) stands beside the dock only while several are chosen.
  for (let i = 0; i < chosen; i += 1) {
    const mark = document.createElement('div'); mark.className = 'egd-entity-selected'; mark.style.display = 'none';
    document.body.append(mark);
  }
  const dock = buildDock();
  document.body.append(dock);
  syncRovingGroupsWithin(dock);
  const nodes = [...dock.querySelectorAll('.egd-dock-btn')];
  const visible = () => nodes.filter(node => node.checkVisibility({ visibilityProperty: true })).map(node => node.dataset.id);
  const boxes = () => [dock, ...nodes].map(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return [x, y, width, height];
  });
  const off = { capabilities: {} }, on = { capabilities: { progressiveDisclosure: true } };
  const observe = new MutationObserver(() => {});
  observe.observe(dock, { attributes: true, childList: true, subtree: true, characterData: true });
  const initial = boxes();
  bridgeProgressiveDisclosureField(off);
  progressiveDisclosureOnSignal('desk_entered');
  progressiveDisclosureOnSignal('card_created', { kind: 'memo' });
  progressiveDisclosureOnSignal('toggle_expanded');
  const offChanges = observe.takeRecords().length;
  observe.disconnect();
  const offIds = visible();
  const samples = [], beside = dock.querySelector('.egd-dock-right');
  const sample = () => samples.push({ ids: visible(), boxes: boxes(), beside: beside.getBoundingClientRect().width });
  bridgeProgressiveDisclosureField(on);
  sample();
  const item = id => dock.querySelector(`[data-id="${id}"]`);
  const key = (id, value) => {
    item(id).focus();
    item(id).dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
    return document.activeElement.dataset.id;
  };
  window.addEventListener('keydown', handleArrowRowKeydown);
  const wrapped = key('browser', 'ArrowRight');
  const tabStops = () => nodes.filter(node => node.tabIndex === 0 && visible().includes(node.dataset.id)).map(node => node.dataset.id);
  const earlyStops = tabStops();
  item('create').click();
  const escape = document.querySelector('[data-testid="progressive-disclosure-toggle"]');
  escape.click(); sample();
  escape.click(); sample();
  closeDockMenu();
  progressiveDisclosureOnSignal('desk_entered'); sample();
  item('memo').click(); sample();
  const toolOrder = [key('select', 'ArrowRight'), key('hand', 'ArrowRight'), key('create', 'ArrowRight'), key('select', 'ArrowLeft')];
  if (route === 'cards') item('browser').click();
  else progressiveDisclosureOnSignal('chat_turn');
  sample();
  const openOrder = [key('chat', 'ArrowRight'), key('memo', 'ArrowRight'), key('browser', 'ArrowRight'), key('chat', 'ArrowLeft')];
  const lateStops = tabStops();
  bridgeProgressiveDisclosureField(off); sample();
  return { offIds, offChanges, initial, samples, wrapped, earlyStops, toolOrder, openOrder, lateStops };
}

function fixture(route, chosen) {
  const source = readFileSync(new URL(js, app), 'utf8');
  const module = (name, file) => `import * as ${name} from ${JSON.stringify(new URL(`overlay/resources/${file}.mjs`, app).href)};`;
  return [module('DockLayout', 'EGDeskDockLayout.sys'), module('PD', 'EGDeskProgressiveDisclosure.sys'),
    module('SurfaceKeys', 'surface/EGDeskSurfaceKeys'), module('ArrowRowNavigation', 'EGDeskFocusNavigation.sys'),
    `const state = { surface: { initialBrowserFocus: true }, activeTool: 'select', codex: { threads: [] } };
     const servicesRef = () => null, designVirtualWatch = { isOn: () => true };
     const spawnMemoFromDock = () => {}, spawnBrowserCard = () => {};
     const ChromeUtils = { importESModule: () => PD }, deskIcon = () => document.createElement('i');`,
    section(source, '  function el(tag', '  function svgEl('),
    section(source, '  function svgEl(', '\n  }\n') + '\n  }',
    section(source, '  function memoDockAnchor(', '  // Dock [메모]:'),
    section(source, '  const DOCK_LEFT = ', '  // ============ Left: Desk rail'),
    section(source, '  const PROGRESSIVE_DISCLOSURE_ROOT_CLASS', '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END'),
    section(source, '  const ARROW_ROW_ROOTS', '  // DSN-04: the control'),
    `try { document.querySelector('output').textContent = JSON.stringify((${probe})(${JSON.stringify(route)}, ${chosen})); }
     catch (error) { document.querySelector('output').textContent = JSON.stringify({ error: String(error.stack) }); }`,
  ].join('\n');
}

// Pinned slot layout table (칸 위치 고정 표; R2-M5). [x, y, width, height] of [dock, chat, memo, browser, select, hand, create, trash] as this Gecko
// draws them, with both ends of the Dock equally far from the middle of the window.
// Select and pan are there from the start (1cc531e2a), and the terminal waits in the menu, so nothing is slipped in between two buttons later. What
// still comes and goes is '닫기', which stands beside the Dock: folded it takes no room, and no other button moves for it in any state.
// The three that open something say what beside their pictures, so each is as wide as this Gecko draws its words. The table keeps them square; what
// the words add goes to the dock and to that button, and moves what stands before and after it by half each.
const SLOT_BOXES = {
  1080: [[412.5, 742, 255, 46], [422.5, 749, 32, 32], [460.5, 749, 32, 32], [498.5, 749, 32, 32], [549.5, 749, 32, 32], [587.5, 749, 32, 32], [625.5, 749, 32, 32], [678.5, 749, 32, 32]],
  600: [[195.5, 742, 209, 46], [202.5, 750, 29, 30], [233.5, 750, 29, 30], [264.5, 750, 29, 30], [306.5, 750, 29, 30], [337.5, 750, 29, 30], [368.5, 750, 29, 30], [415.5, 750, 29, 30]],
};

const sum = values => values.reduce((all, value) => all + value, 0);
const withWords = (boxes, words) => boxes.map(([x, y, w, h], index) => [x - sum(words) / 2 + sum(words.slice(0, Math.max(0, index - 1))), y,
  w + (index ? words[index - 1] || 0 : sum(words)), h]);
const assertBoxes = (actual, expected, message) => assert.ok(actual.length === expected.length && actual.every((box, i) => box.every((value, j) => Math.abs(value - expected[i][j]) < 0.05)),
  `${message}: ${JSON.stringify(actual)}, not ${JSON.stringify(expected)}`);

for (const [width, route] of [[1080, 'cards'], [600, 'chat']]) for (const chosen of [0, 2]) test(`rendered dock at ${width}px: ${route}, ${chosen ? 'two chosen' : 'nothing chosen'}, escape, arrow order, pinned collapsed-slot boxes and cold-off mutations`, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'dock-'));
  try {
    writeFileSync(join(temp, 'probe.mjs'), fixture(route, chosen));
    const html = join(temp, 'probe.html');
    writeFileSync(html, `<!doctype html><html class="egd-design-virtual"><meta charset="utf-8"><link rel="stylesheet" href="${new URL(css, app).href}"><body><output></output><script type="module" src="probe.mjs"></script>`);
    const output = await withHeadlessGecko(
      session => session.loadFileOutput(html, { width, height: 800 }),
      { prefix: 'dock-gecko-' },
    );
    const result = JSON.parse(output || '{}');
    assert.ifError(result.error && new Error(result.error));
    const all = ['chat', 'memo', 'browser', 'select', 'hand', 'create', 'trash'];
    const core = all.filter(id => id !== 'trash');
    const seen = chosen ? all : core;
    assert.deepEqual(result.offIds, seen);
    assert.equal(result.offChanges, 0);
    assert.deepEqual(result.samples.map(row => row.ids), [core, seen, core, core, seen, seen, seen]);
    const words = [1, 2, 3].map(index => result.initial[index][2] - SLOT_BOXES[width][index][2]);
    assert.ok(words.every(extra => extra > 14 && extra < 80), `each button that opens something has room for its words: ${words}`);
    const slots = withWords(SLOT_BOXES[width], words), folded = [0, 0, 0, 0];
    assert.ok(slots.every(([x, , w]) => x >= 0 && x + w <= width), `every button is drawn inside the window: ${JSON.stringify(slots)}`);
    assert.ok(Math.abs(slots[0][0] * 2 + slots[0][2] - width) < 0.05, 'the dock stands in the middle');
    for (const { ids, boxes, beside } of [{ ids: seen, boxes: result.initial }, ...result.samples]) {
      const label = `at ${width}px with ${ids.join(',')}`;
      if (beside != null) assert.equal(beside > 0, ids.includes('trash'), `no empty piece beside the dock without its button, ${label}`);
      assertBoxes(boxes, slots.map((box, index) => (!index || ids.includes(all[index - 1]) ? box : folded)), `every button in its place, a folded one out of the layout, ${label}`);
    }
    assert.equal(result.wrapped, 'chat');
    assert.deepEqual(result.openOrder, ['memo', 'browser', 'chat', 'browser'], 'the arrows go round what opens something');
    assert.deepEqual(result.toolOrder, ['hand', 'create', 'select', 'create'], 'and round the tools and the menu');
    assert.deepEqual(result.earlyStops, ['chat', 'select'], 'Tab stops once in each, and not at what is folded away');
    assert.deepEqual(result.lateStops, ['browser', 'create', ...(chosen ? ['trash'] : [])], 'and come back to the button last stood on');
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
