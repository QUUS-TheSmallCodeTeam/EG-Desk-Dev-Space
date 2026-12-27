// '자세히' opened at the end of a conversation: what it says comes into view instead of growing below the log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const from = source.indexOf("          msgEl.addEventListener('click', (ev) => {\n            const fold = ");
const body = source.slice(from, source.indexOf('\n          });\n', from) + '\n          });'.length);

// A 400 px log at y 100 on a Desk at `zoom`; the fold's line is at `top` of the log and is `height` tall once open.
const press = ({ top, height, zoom = 1, open = false, opens = true, redrawn = false, onSummary = true }) => {
  let listener = null;
  const frames = [];
  const fold = { open, isConnected: true, getBoundingClientRect: () => ({ top: 100 + top * zoom, bottom: 100 + (top + height) * zoom }) };
  const msgEl = { scrollTop: 50, offsetHeight: 400, contains: () => true, addEventListener: (type, fn) => { assert.equal(type, 'click'); listener = fn; },
    getBoundingClientRect: () => ({ top: 100, bottom: 100 + 400 * zoom, height: 400 * zoom }) };
  new Function('msgEl', 'requestAnimationFrame', body)(msgEl, fn => frames.push(fn));
  listener({ target: { closest: selector => { assert.equal(selector, 'summary'); return onSummary ? { parentElement: fold } : null; } } });
  if (opens) fold.open = !fold.open;
  if (redrawn) fold.isConnected = false;
  for (const frame of frames) frame();
  return msgEl.scrollTop - 50;
};

test('a fold opened at the end of the log is brought into view, at any distance', () => {
  assert.ok(from > 0);
  assert.equal(press({ top: 370, height: 90 }), 72);
  assert.equal(press({ top: 370, height: 90, zoom: 0.5 }), 72);
});

test('a long fold never pushes its own line out of the log', () => {
  assert.equal(press({ top: 370, height: 900 }), 370);
});

test('nothing moves when the words are already in view, when the fold closes, or for any other press', () => {
  assert.equal(press({ top: 100, height: 90 }), 0);
  assert.equal(press({ top: 370, height: 90, open: true }), 0);
  assert.equal(press({ top: 370, height: 90, opens: false }), 0);
  assert.equal(press({ top: 370, height: 90, redrawn: true }), 0);
  assert.equal(press({ top: 370, height: 90, onSummary: false }), 0);
});
