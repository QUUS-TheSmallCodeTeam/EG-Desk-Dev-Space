import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const surfaceSrc = fs.readFileSync(path.join(ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractSlice(startMarker, endMarker) {
  const start = surfaceSrc.indexOf(startMarker);
  assert.ok(start >= 0, `start marker not found: ${startMarker}`);
  const end = surfaceSrc.indexOf(endMarker, start);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return surfaceSrc.slice(start, end);
}

function makeHeader() {
  const attrs = new Map();
  return {
    attrs,
    hasAttribute: (k) => attrs.has(k),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
  };
}

function runPrepare({ chromeLayer = '1', edgeBar = null, nestedChat = false } = {}) {
  const snippet = extractSlice('  function prepareWindowKeyboard(card) {', '  function installArrowRowKeys() {');
  const header = makeHeader();
  const rootAttrs = new Map();
  if (chromeLayer !== null) rootAttrs.set('data-egd-card-chrome-layer', chromeLayer);
  if (edgeBar !== null) rootAttrs.set('data-egd-edge-context-bar', edgeBar);
  const doc = {
    documentElement: {
      getAttribute: (k) => (rootAttrs.has(k) ? rootAttrs.get(k) : null),
      classList: { contains: () => false },
    },
  };
  const card = {
    parentElement: { id: 'egd-canvas-layer' },
    classList: { contains: () => false },
    querySelector: (sel) => {
      if (nestedChat) {
        return sel.includes('.egd-chat-card-head > .egd-chat-card-header') ? header : null;
      }
      return sel.includes('.egd-card-header') ? header : null;
    },
    querySelectorAll: () => [],
  };
  const fn = vm.runInNewContext(`(function(document, cardChromeLayerOn, SurfaceKeys, syncRovingGroup){ ${snippet}; return prepareWindowKeyboard; })`)(
    doc,
    () => chromeLayer === '1',
    { WINDOW_HEADER_KEY_HINT: 'hint' },
    () => {},
  );
  fn(card);
  return header;
}

test('r1220 title-keyboard: visible legacy header keeps tabindex="0" in Option 1 and -1 in Layer-2 mode', () => {
  const hLegacyLayer2 = runPrepare({ chromeLayer: '1', edgeBar: null });
  assert.equal(hLegacyLayer2.getAttribute('tabindex'), '-1', 'non-Option-1 chrome layer must keep legacy header at tabindex=-1');

  const hOption1 = runPrepare({ chromeLayer: '1', edgeBar: '1' });
  assert.equal(hOption1.getAttribute('tabindex'), '0', 'Option 1 visible legacy header must be keyboard-focusable (tabindex=0)');

  const hOption1Chat = runPrepare({ chromeLayer: '1', edgeBar: '1', nestedChat: true });
  assert.equal(hOption1Chat.getAttribute('tabindex'), '0', 'Option 1 nested chat header must be found and get tabindex=0');
});

test('r1220 title-keyboard: chromeAttrObserver watches data-egd-edge-context-bar', () => {
  const observerBlock = extractSlice('      if (rootEl) {\n        const chromeAttrObserver =', '      }\n    }\n    window.__egdeskArrowRowKeysCleanup');
  assert.match(observerBlock, /data-egd-edge-context-bar/, 'chromeAttrObserver must observe data-egd-edge-context-bar');
});
