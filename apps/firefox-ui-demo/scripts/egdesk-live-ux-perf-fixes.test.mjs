import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const css = fs.readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
const surfaceJs = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

test('1. egdv-connector-pulse avoids 120Hz SVG stroke-dashoffset CPU repaint storm and uses opacity', () => {
  const kfMatch = css.match(/@keyframes\s+egdv-connector-pulse\s*\{([^}]*\{[^}]*\}[^}]*)\}/);
  assert.ok(kfMatch, 'egdv-connector-pulse keyframes present');
  assert.doesNotMatch(kfMatch[1], /stroke-dashoffset/i, 'must not animate stroke-dashoffset');
  assert.match(kfMatch[1], /opacity\s*:/i, 'uses compositor-friendly opacity');
});

test('2. Topbar empty-space dblclick invokes fit-to-screen maximize/restore without entering macOS fullscreen', () => {
  const railIdx = surfaceJs.indexOf("    rail.addEventListener('dblclick', (ev) => {");
  assert.ok(railIdx > 0, 'rail dblclick listener present');
  const railSlice = surfaceJs.slice(railIdx, railIdx + 360);
  assert.match(railSlice, /handleWindowControl\('fit'\)/, 'rail dblclick calls fit instead of zoom/fullscreen');

  const fnStart = surfaceJs.indexOf('  function handleWindowControl(action) {');
  const fnEnd = surfaceJs.indexOf('\n  function buildWindowControls()', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'handleWindowControl extracted');
  const fnSrc = surfaceJs.slice(fnStart, fnEnd);

  const calls = [];
  const win = {
    fullScreen: false,
    windowState: 3,
    STATE_MAXIMIZED: 1,
    screenX: 120,
    screenY: 80,
    outerWidth: 1100,
    outerHeight: 740,
    screen: { availLeft: 0, availTop: 25, availWidth: 1512, availHeight: 957 },
    maximize() {
      calls.push('maximize');
      this.windowState = 1;
      this.screenX = 0;
      this.screenY = 25;
      this.outerWidth = 1512;
      this.outerHeight = 957;
    },
    restore() {
      calls.push('restore');
      this.windowState = 3;
    },
    moveTo(x, y) { calls.push(['moveTo', x, y]); this.screenX = x; this.screenY = y; },
    resizeTo(w, h) { calls.push(['resizeTo', w, h]); this.outerWidth = w; this.outerHeight = h; },
    close() { calls.push('close'); },
    minimize() { calls.push('minimize'); },
  };
  const state = {};
  const handleWindowControl = new Function('window', 'state', `${fnSrc}\nreturn handleWindowControl;`)(win, state);

  // First dblclick: maximizes to screen bounds, NEVER enters fullScreen
  handleWindowControl('fit');
  assert.equal(win.fullScreen, false, 'fit must not enter fullscreen');
  assert.equal(win.windowState, 1, 'window maximized to fit screen');
  assert.deepEqual(state._egdFitRestoreBounds, { x: 120, y: 80, w: 1100, h: 740 });

  // Second dblclick: restores previous bounds cleanly
  handleWindowControl('fit');
  assert.equal(win.fullScreen, false, 'restore keeps fullscreen false');
  assert.equal(win.windowState, 3, 'window restored');
  assert.equal(win.outerWidth, 1100);
  assert.equal(win.outerHeight, 740);

  // If already in fullscreen, fit exits fullscreen cleanly
  win.fullScreen = true;
  handleWindowControl('fit');
  assert.equal(win.fullScreen, false, 'fit exits fullscreen if active');

  // Explicit zoom (green button without Option) still toggles fullscreen
  handleWindowControl('zoom');
  assert.equal(win.fullScreen, true, 'green button normal click toggles fullscreen');
});

test('3. macOS traffic-light CSS removes heavy 1.5px ring and adds 12px proportions, hover glyphs, and inactive state', () => {
  const visStart = css.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visEnd = css.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const vis = css.slice(visStart, visEnd);
  assert.doesNotMatch(vis, /#egd-window-controls\s+\.egd-window-control\s*\{\s*box-shadow:\s*inset 0 0 0 1\.5px/, 'thick 1.5px dark ring removed');
  assert.match(vis, /:root\.egd-design-virtual #egd-window-controls \.egd-window-control\s*\{[^}]*width:\s*12px;[^}]*height:\s*12px;/, '12px macOS diameter');
  assert.match(vis, /:root\.egd-design-virtual #egd-window-controls:is\(:hover, :focus-within\) \.egd-window-control-close::before/, 'group-hover close glyph');
  assert.match(vis, /:root\.egd-design-virtual:-moz-window-inactive #egd-window-controls:not\(:hover\) \.egd-window-control/, 'inactive window dimming');
});
