import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const app = new URL('../', import.meta.url);
const source = readFileSync(new URL('overlay/JS/eg-desk-surface.uc.js', app), 'utf8');
function section(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
function probe() {
  const dock = buildDock();
  document.body.append(dock);
  bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } });
  const trigger = document.getElementById('egd-unified-debug-drawer-open');
  trigger.click();
  const drawer = document.getElementById('egd-unified-debug-drawer');
  const samples = [0.35, 1].map(zoom => {
    document.documentElement.style.setProperty('--egd-camera-zoom', zoom);
    document.querySelector('#egd-canvas-layer').style.transform = `scale(${zoom})`;
    const gap = dock.getBoundingClientRect().top - drawer.getBoundingClientRect().bottom;
    const buttons = [...dock.querySelectorAll('.egd-dock-btn')];
    const hits = buttons.filter(btn => {
      const r = btn.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && btn.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }).length;
    return { gap, hits, count: buttons.length };
  });
  const panel = drawer.querySelector('[role="tabpanel"]');
  panel.focus();
  const focused = document.activeElement === panel;
  const escape = () => panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const modal = document.createElement('section');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.textContent = 'modal';
  document.body.append(modal);
  escape();
  const yielded = drawer.isConnected;
  modal.remove();
  escape();
  return { size: [innerWidth, innerHeight], samples, focused, yielded, closed: !drawer.isConnected, restored: document.activeElement === trigger };
}
function measure() {
  const temp = mkdtempSync(join(tmpdir(), 'drawer-'));
  try {
    const resource = name => JSON.stringify(new URL(`overlay/resources/${name}.sys.mjs`, app).href);
    const script = [`import * as Inspector from ${resource('EGDeskDebugInspector')};`, `import * as DockLayout from ${resource('EGDeskDockLayout')};`,
      `const ChromeUtils = { importESModule: () => Inspector }, designVirtualWatch = { isOn: () => true }, TAG = 'test';
       const state = { activeTool: 'select', codex: { threads: [] } }, deskIcon = () => document.createElement('i');`,
      section('  function el(tag', '  function svgEl('), section('  const DOCK_LEFT = ', '  // ============ Left: Desk rail'),
      section('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN', '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END'),
      `try { window.measured = (${probe})(); } catch (e) { window.measured = { error: String(e.stack) }; }`].join('\n');
    writeFileSync(join(temp, 'probe.mjs'), script);
    writeFileSync(join(temp, 'frame.html'), `<!doctype html><html class="egd-design-virtual"><link rel="stylesheet" href="${new URL('overlay/CSS/eg-desk-surface.uc.css', app).href}"><body><div id="egd-desk-rail"><div class="egd-rail-right"></div></div><div id="egd-canvas-layer"></div><section role="dialog"></section><div hidden><section role="dialog" aria-modal="true"></section></div><script type="module" src="probe.mjs"></script>`);
    const html = join(temp, 'main.html');
    writeFileSync(html, `<!doctype html><iframe width="1280" height="720" src="frame.html"></iframe><iframe width="1024" height="640" src="frame.html"></iframe><output></output><script>onload = () => document.querySelector('output').textContent = JSON.stringify(Array.from(frames, w => w.measured))</script>`);
    const chrome = process.env.CHROME_BIN || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
    const dom = execFileSync(chrome, ['--headless', '--disable-gpu', '--disable-background-networking', '--disable-component-update', '--disable-extensions', '--no-first-run', '--no-default-browser-check', '--allow-file-access-from-files', `--user-data-dir=${join(temp, 'profile')}`, '--dump-dom', pathToFileURL(html).href], { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(dom.match(/<output>(.*?)<\/output>/s)[1]);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
const rows = (() => {
  try { return measure(); } catch (err) {
    if (err.code !== 'EGUARD' || !err.message.startsWith('GUARD_BLOCKED child_process.execFileSync(')) throw err;
    return null;
  }
})();
const needsRenderer = { skip: rows === null && 'gate guard blocks the renderer' };
test('W11 dock: both viewport sizes and camera zooms leave all eight centers clickable', needsRenderer, t => {
  t.diagnostic(JSON.stringify(rows));
  assert.deepEqual(rows.map(row => row?.size), [[1280, 720], [1024, 640]], JSON.stringify(rows));
  for (const row of rows) for (const sample of row.samples) {
    assert.equal(sample.count, 8);
    assert.equal(sample.hits, 8, JSON.stringify(sample));
    assert.ok(sample.gap >= 1, JSON.stringify(sample));
  }
});
test('W11 Escape inside panel ignores dialogs under hidden ancestors and returns focus', needsRenderer, () => {
  for (const row of rows) assert.deepEqual([row?.focused, row?.yielded, row?.closed, row?.restored], [true, true, true, true], JSON.stringify(row));
});
