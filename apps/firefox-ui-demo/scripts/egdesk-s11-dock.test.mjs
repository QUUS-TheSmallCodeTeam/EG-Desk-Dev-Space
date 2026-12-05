import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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
function probe(route) {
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
  const samples = [];
  const sample = () => samples.push({ ids: visible(), boxes: boxes() });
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

function fixture(route) {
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
    `try { document.querySelector('output').textContent = JSON.stringify((${probe})(${JSON.stringify(route)})); }
     catch (error) { document.querySelector('output').textContent = JSON.stringify({ error: String(error.stack) }); }`,
  ].join('\n');
}

for (const [width, route] of [[1080, 'cards'], [600, 'chat']]) test(`rendered dock at ${width}px: ${route}, escape, arrow order, zero shift and cold-off mutations`, t => {
  const temp = mkdtempSync(join(tmpdir(), 'dock-'));
  try {
    writeFileSync(join(temp, 'probe.mjs'), fixture(route));
    const html = join(temp, 'probe.html');
    writeFileSync(html, `<!doctype html><html class="egd-design-virtual"><meta charset="utf-8"><link rel="stylesheet" href="${new URL(css, app).href}"><body><output></output><script type="module" src="probe.mjs"></script>`);
    const chrome = process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
    const dom = execFileSync(chrome, ['--headless', '--disable-gpu', '--disable-background-networking', '--disable-component-update',
      '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files',
      `--user-data-dir=${join(temp, 'profile')}`, `--window-size=${width},800`, '--dump-dom', pathToFileURL(html).href],
    { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    const result = JSON.parse(dom.match(/<output>(.*?)<\/output>/s)?.[1] || '{}');
    assert.ifError(result.error && new Error(result.error));
    const all = ['chat', 'memo', 'browser', 'terminal', 'select', 'hand', 'create', 'trash'];
    const core = ['chat', 'memo', 'browser', 'create'];
    assert.deepEqual(result.offIds, all);
    assert.equal(result.offChanges, 0);
    assert.deepEqual(result.samples.map(row => row.ids), [core, all, core, core, all.filter(id => id !== 'terminal'), all, all]);
    assert.ok(result.initial.every(([, , w, h]) => w > 0 && h > 0));
    for (const row of result.samples) assert.deepEqual(row.boxes, result.initial);
    assert.deepEqual(result.earlyStops, ['chat', 'create']);
    assert.deepEqual([result.wrapped, result.middleFocus, result.finalFocus], ['chat', 'hand', 'terminal']);
  } catch (error) {
    if (error.code === 'EGUARD' && error.message.startsWith('GUARD_BLOCKED child_process.execFileSync(')) return t.skip('gate guard blocks the renderer');
    throw error;
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
