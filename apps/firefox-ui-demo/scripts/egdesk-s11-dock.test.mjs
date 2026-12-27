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
  const middleFocus = key('select', 'ArrowRight');
  if (route === 'cards') item('browser').click();
  else progressiveDisclosureOnSignal('chat_turn');
  sample();
  const finalFocus = key('browser', 'ArrowRight');
  bridgeProgressiveDisclosureField(off); sample();
  return { offIds, offChanges, initial, samples, wrapped, earlyStops, middleFocus, finalFocus };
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
    section(source, '  const DOCK_LEFT = ', '  // ============ Left: Desk rail'),
    section(source, '  const PROGRESSIVE_DISCLOSURE_ROOT_CLASS', '  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END'),
    section(source, '  const ARROW_ROW_ROOTS', '  // DSN-04: the control'),
    `try { document.querySelector('output').textContent = JSON.stringify((${probe})(${JSON.stringify(route)}, ${chosen})); }
     catch (error) { document.querySelector('output').textContent = JSON.stringify({ error: String(error.stack) }); }`,
  ].join('\n');
}

// Pinned collapsed-slot layout table (접힌 칸 위치 고정 표; R2-M5, contract updated in 7121677d for c4f91d46 / Flow 114 in 4e0c3541).
// The first version of this test checked zero-shift boxes across every state because a slot hidden by progressive disclosure stayed in the layout.
// c4f91d46 ("collapse progressive-disclosure hidden Bottom Dock slots with display:none instead of leaving a 42px blank gap") took hidden slots
// out of the layout on purpose. Now: with every slot shown the boxes match the initial state exactly; a hidden slot is [0, 0, 0, 0]; remaining
// slots keep their size and row while the dock narrows around them, still centred in the window. The collapsed layouts below are pinned by
// their boxes ([x, y, width, height] of [dock, chat, memo, browser, terminal, select, hand, create, trash]) as this Gecko draws them.
const COLLAPSED_BOXES = {
  1080: {
    'chat,memo,browser,create': [[457, 742, 166, 46], [467, 749, 32, 32], [505, 749, 32, 32], [543, 749, 32, 32], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [581, 749, 32, 32], [0, 0, 0, 0]],
    'chat,memo,browser,select,hand,create': [[412.5, 742, 255, 46], [422.5, 749, 32, 32], [460.5, 749, 32, 32], [498.5, 749, 32, 32], [0, 0, 0, 0], [549.5, 749, 32, 32], [587.5, 749, 32, 32], [625.5, 749, 32, 32], [0, 0, 0, 0]],
    'chat,memo,browser,select,hand,create,trash': [[412.5, 742, 255, 46], [422.5, 749, 32, 32], [460.5, 749, 32, 32], [498.5, 749, 32, 32], [0, 0, 0, 0], [549.5, 749, 32, 32], [587.5, 749, 32, 32], [625.5, 749, 32, 32], [678.5, 749, 32, 32]],
  },
  600: {
    'chat,memo,browser,create': [[231.5, 742, 137, 46], [238.5, 750, 29, 30], [269.5, 750, 29, 30], [300.5, 750, 29, 30], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [332.5, 750, 29, 30], [0, 0, 0, 0]],
    'chat,memo,browser,select,hand,create': [[195.5, 742, 209, 46], [202.5, 750, 29, 30], [233.5, 750, 29, 30], [264.5, 750, 29, 30], [0, 0, 0, 0], [306.5, 750, 29, 30], [337.5, 750, 29, 30], [368.5, 750, 29, 30], [0, 0, 0, 0]],
    'chat,memo,browser,select,hand,create,trash': [[195.5, 742, 209, 46], [202.5, 750, 29, 30], [233.5, 750, 29, 30], [264.5, 750, 29, 30], [0, 0, 0, 0], [306.5, 750, 29, 30], [337.5, 750, 29, 30], [368.5, 750, 29, 30], [415.5, 750, 29, 30]],
  },
};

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
    const all = ['chat', 'memo', 'browser', 'terminal', 'select', 'hand', 'create', 'trash'];
    const core = ['chat', 'memo', 'browser', 'create'];
    const seen = chosen ? all : all.filter(id => id !== 'trash');
    assert.deepEqual(result.offIds, seen);
    assert.equal(result.offChanges, 0);
    assert.deepEqual(result.samples.map(row => row.ids), [core, seen, core, core, seen.filter(id => id !== 'terminal'), seen, seen]);
    result.initial.slice(1).forEach(([x, , w, h], index) => {
      if (seen.includes(all[index])) assert.ok(w > 0 && h > 0 && x >= 0 && x + w <= width, `${all[index]} is drawn inside the window`);
      else assert.deepEqual([w, h], [0, 0], `${all[index]} takes no room`);
    });
    for (const row of result.samples) {
      assert.equal(row.beside > 0, row.ids.includes('trash'), `no empty piece beside the dock without its button, at ${width}px with ${row.ids.join(',')}`);
      const label = `at ${width}px with ${row.ids.join(',')}`;
      if (row.ids.length === seen.length) { assert.deepEqual(row.boxes, result.initial, `every slot shown: the first boxes exactly, ${label}`); continue; }
      const [dock, ...slots] = row.boxes, [dockFirst, ...slotsFirst] = result.initial;
      assert.deepEqual([dock[1], dock[3]], [dockFirst[1], dockFirst[3]], `the dock stays on its row and height, ${label}`);
      assert.equal(dock[0] * 2 + dock[2], width, `the dock stays centred, ${label}`);
      slots.forEach((box, index) => {
        if (row.ids.includes(all[index])) assert.deepEqual(box.slice(1), slotsFirst[index].slice(1), `${all[index]} keeps its row and size, ${label}`);
        else assert.deepEqual(box, [0, 0, 0, 0], `${all[index]} is out of the layout, ${label}`);
      });
      assert.deepEqual(row.boxes, COLLAPSED_BOXES[width][row.ids.join(',')], `the collapsed dock boxes, ${label}`);
    }
    assert.deepEqual(result.earlyStops, ['chat', 'create']);
    assert.deepEqual([result.wrapped, result.middleFocus, result.finalFocus], ['chat', 'hand', 'terminal']);
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
