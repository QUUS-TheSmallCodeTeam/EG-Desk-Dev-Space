// Round p batch 3 (lane BROWSERWAIT; philosophy P7 P14 P17, gap V11; flag EGDESK_LONG_WAIT_LINE, capability longWaitLine, default off).
// The Browser card forced its loading state off 8 seconds after a load began. Under the flag the loading state ends only on the real end events
// (a 120 s safety bound remains), and after 10 s of continuous loading the card shows the long wait line (host and m:ss). Flag off: the 8 s timer line is the base text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'd22e5323';
const REL = { css: 'overlay/CSS/eg-desk-surface.uc.css', js: 'overlay/JS/eg-desk-surface.uc.js' };
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(REL.css), js = read(REL.js);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-BROWSERWAIT-BEGIN */', END = '/* EGD-DESIGN-V9-BROWSERWAIT-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '// EGD-DESIGN-V9-BROWSERWAIT-JS-BEGIN', JS_END = '// EGD-DESIGN-V9-BROWSERWAIT-JS-END';
const ROOT = ':root.egd-design-virtual';
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to) + to.length);
const block = between(css, BEGIN, END);
const section = between(js, JS_BEGIN, JS_END);
const longSection = between(js, '// EGD-DESIGN-V9-LONGWAIT-JS-BEGIN', '// EGD-DESIGN-V9-LONGWAIT-JS-END');
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
const git = args => { try { return execFileSync('git', args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const show = (commit, rel) => git(['show', `${commit}:./${rel}`]);

function makeScope({ on = true, look = true } = {}) {
  const code = [longSection, section].join('\n').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  const state = {};
  const factory = new Function('state', 'designVirtualWatch', 'window', 'browserDisplayHost', `${code}\nreturn { bridgeLongWaitField, longWaitBegin, browserWaitHold, browserWaitSync, browserWaitEnd, };`);
  const api = factory(state, { isOn: () => look }, {}, url => { try { return new URL(url).host; } catch { return ''; } });
  if (on) api.bridgeLongWaitField({ capabilities: { longWaitLine: true } });
  return api;
}
function fakeEnv() {
  let t = 0; const timers = new Map(); let seq = 0;
  const env = { now: () => t,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms, every: 0 }); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms, every: ms }); return id; },
    clearInterval: id => timers.delete(id) };
  const advance = ms => { const to = t + ms; for (;;) { const due = [...timers.entries()].filter(([, v]) => v.at <= to).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; const [id, v] = due; t = v.at; if (v.every) v.at += v.every; else timers.delete(id); v.fn(); } t = to; };
  return { env, advance, timers: () => timers.size };
}
function fakeCard() {
  const children = []; let connected = true; const attrs = {};
  const makeEl = () => { const e = { className: '', dataset: {}, attrs: {}, textContent: '', removed: false, setAttribute(k, v) { e.attrs[k] = v; }, remove() { e.removed = true; const i = children.indexOf(e); if (i >= 0) children.splice(i, 1); } }; return e; };
  return { ownerDocument: { createElement: () => makeEl() }, appendChild: e => { children.push(e); }, get isConnected() { return connected; }, close() { connected = false; }, children, attrs,
    setAttribute(k, v) { attrs[k] = v; }, removeAttribute(k) { delete attrs[k]; } };
}
const lineOf = card => card.children.find(e => e.className === 'egd-longwait-line');

test('flag off or look off: the hold answers false (the old 8 s timer ends loading) and the sync creates nothing', () => {
  for (const opts of [{ on: false }, { look: false }]) {
    const api = makeScope(opts), card = fakeCard(), clock = fakeEnv();
    api.browserWaitSync(card, { loading: true, uri: 'https://slow.example/' }, clock.env);
    assert.equal(api.browserWaitHold(card, () => { throw new Error('never'); }, clock.env), false);
    assert.equal(clock.timers(), 0); assert.equal(card.children.length, 0); assert.deepEqual(card.attrs, {}); assert.equal(card._egdBrowserWait, undefined);
  }
});

test('flag on: at 8 s the hold keeps loading; the safety end comes at 120 s from the load start and clears everything; a normal end clears the safety', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv(), st = { loading: true, uri: 'https://slow.example/' };
  let ended = 0; const endNow = () => { ended += 1; st.loading = false; api.browserWaitSync(card, st, clock.env); };
  api.browserWaitSync(card, st, clock.env);
  clock.advance(8000); assert.equal(api.browserWaitHold(card, endNow, clock.env), true); assert.equal(st.loading, true);
  api.browserWaitHold(card, endNow, clock.env); // a re-armed old timer fires again: still one safety end
  clock.advance(60000); assert.equal(ended, 0, 'still loading at 68 s');
  clock.advance(51999); assert.equal(ended, 0, 'still loading just before 120 s');
  clock.advance(1); assert.equal(ended, 1, 'ended at 120 s');
  assert.equal(card.children.length, 0); assert.deepEqual(card.attrs, {}); assert.equal(clock.timers(), 0);
  const st2 = { loading: true, uri: 'https://slow.example/' }, card2 = fakeCard(), clock2 = fakeEnv();
  api.browserWaitSync(card2, st2, clock2.env); clock2.advance(8000); api.browserWaitHold(card2, () => { throw new Error('never'); }, clock2.env);
  clock2.advance(30000); st2.loading = false; api.browserWaitSync(card2, st2, clock2.env);
  assert.equal(clock2.timers(), 0, 'the end event cleared the safety'); clock2.advance(200000);
});

test('flag on: the line shows at 10 s with host and m:ss and counts up', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv(), st = { loading: true, uri: 'https://slow.example/path' };
  api.browserWaitSync(card, st, clock.env);
  assert.equal(card.attrs['data-egd-browserwait'], 'loading');
  clock.advance(5000); assert.equal(lineOf(card), undefined, 'nothing at 5 s');
  clock.advance(4000); assert.equal(lineOf(card), undefined, 'nothing at 9 s');
  api.browserWaitSync(card, st, clock.env); // a repeated load start keeps the same wait
  clock.advance(1000); assert.equal(lineOf(card).textContent, 'slow.example \u00b7 0:10');
  clock.advance(20000); assert.equal(lineOf(card).textContent, 'slow.example \u00b7 0:30', 'the same wait, not a restart');
});

test('line and mark clear at the end event, and a later load begins a new wait', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv(), st = { loading: true, uri: 'https://slow.example/' };
  api.browserWaitSync(card, st, clock.env); clock.advance(12000); const line = lineOf(card); assert.ok(line);
  st.loading = false; api.browserWaitSync(card, st, clock.env);
  assert.equal(line.removed, true); assert.deepEqual(card.attrs, {}); assert.equal(clock.timers(), 0); assert.equal(card._egdBrowserWait, undefined);
  st.loading = true; api.browserWaitSync(card, st, clock.env); clock.advance(10000); assert.equal(lineOf(card).textContent, 'slow.example \u00b7 0:10');
});

test('a load that ends before 10 s never shows a line and leaves no timer', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv(), st = { loading: true, uri: 'https://a.example/' };
  api.browserWaitSync(card, st, clock.env); clock.advance(9000); st.loading = false; api.browserWaitSync(card, st, clock.env);
  assert.equal(clock.timers(), 0); clock.advance(30000); assert.equal(card.children.length, 0);
});

test('card close clears the line, the mark and the timers', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv();
  api.browserWaitSync(card, { loading: true, uri: 'https://slow.example/' }, clock.env); clock.advance(15000); assert.ok(lineOf(card));
  api.browserWaitEnd(card);
  assert.equal(card.children.length, 0); assert.deepEqual(card.attrs, {}); assert.equal(clock.timers(), 0); assert.equal(card._egdBrowserWait, undefined);
  api.browserWaitEnd(card);
});

test('hooks: one chrome sync line, one guarded hold in the 8 s timer, one close line; all guarded; the timer stays 8000 without the function', () => {
  assert.equal(js.split("if (typeof browserWaitSync === 'function') browserWaitSync(card, browserState);").length - 1, 1);
  assert.equal(js.split("if (typeof browserWaitHold === 'function' && browserWaitHold(card, () => { browserState.loading = false; syncBrowserStateFromBrowser({ markDirtyOnLocationChange: false }); })) return;").length - 1, 1);
  assert.match(js, /browserLoadTimer = window\.setTimeout\(\(\) => \{\n {10}browserLoadTimer = 0;\n {10}if \(typeof browserWaitHold[^\n]*\n {10}browserState\.loading = false;\n {10}syncBrowserStateFromBrowser\(\{ markDirtyOnLocationChange: false \}\);\n {8}\}, 8000\);/, 'the 8 s timer stays, with one guarded early return');
  assert.equal(js.split("if (typeof browserWaitEnd === 'function') browserWaitEnd(card);").length - 1, 1);
    const tail = js.slice(js.indexOf('const reloadAction = browserState.loading'), js.indexOf('const setBrowserLoading'));
  assert.match(tail, /reloadButton\.replaceChildren\(deskIcon\(reloadAction\)\)/, 'the reload button is the stop button while loading');
  assert.match(js, /browserCardControl\(card, browserState\.loading \? 'stop' : 'reload'\)/);
  assert.match(js, /const stopBrowser = \(\) => \{[\s\S]*?xulBrowser\.stop\(\)[\s\S]*?setBrowserLoading\(false\);/, 'stop is the real stop and ends loading');
  assert.match(js, /STATE_STOP\) && \(stateFlags & flags\.STATE_IS_WINDOW\)\) \{ try \{ setBrowserLoading\(false\)/, 'the real stop event ends loading');
  assert.match(js, /\['DOMContentLoaded', 'load', 'pageshow'\][\s\S]{0,80}onBrowserLoadDone/, 'the load events end loading');
});

test('section: no new word, no element of its own, no timer of its own, reuses the long wait helpers', () => {
  const body = section.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(body, /createElement|textContent|innerHTML|[\u3131-\uD79D]/);
  assert.match(body, /longWaitBegin\(card, browserDisplayHost\(/);
  assert.match(section, /120 seconds/); assert.match(body, /const BROWSER_WAIT_SAFETY_MS = 120000;/);
  assert.equal(js.split('EGD-DESIGN-V9-BROWSERWAIT-JS-BEGIN').length - 1, 1);
});

test('stop button reachable: the rest rule that dims nav buttons is answered while loading, nothing hides or disables it', () => {
  const rest = /\.egd-browser-card:not\(:hover[^)]*\) :is\(\.egd-card-nav-btn, \.egd-card-menu\)/;
  assert.match(css, rest, 'the audit: nav buttons do dim at rest');
  assert.doesNotMatch(strip(css), /\.egd-card-reload[^{]*\{[^}]*(display: none|visibility: hidden|pointer-events: none)/);
  const rules = [...strip(block).matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  assert.equal(rules.length, 1);
  const [, selector, body] = rules[0];
  assert.equal(selector.trim(), `${ROOT} .egd-browser-card[data-egd-browserwait="loading"] .egd-card-nav-btn.egd-card-reload[aria-busy="true"]`);
  assert.match(body, /opacity: 1;/); assert.match(body, /color: var\(--egd-on-surface-variant\)/);
  assert.doesNotMatch(selector, /:hover/, 'it does not wake with the pointer: it shows always, so it owes the keyboard nothing');
  assert.doesNotMatch(body, /visibility|display|pointer-events/);
});

test('the V9-BROWSERWAIT block: one block inside the look, before REVEAL, root class, existing tokens, no motion of its own', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  assert.equal(css.split('BROWSERWAIT').length - 1, 2, 'the name appears only in the two markers');
  for (const [, selector] of strip(block).matchAll(/([^{}]+)\{[^{}]*\}/g)) for (const part of selector.split(',')) assert.ok(part.trim().startsWith(ROOT), part);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\u2014|\/Users\/|!important|@media|@keyframes|transition|animation|transform|position/i);
  const known = new Set([...css.replace(block, '').matchAll(/(--egdv?-[\w-]+)\s*:/g)].map(m => m[1]));
  for (const [, token] of block.matchAll(/var\((--egdv?-[\w-]+)/g)) assert.ok(known.has(token), token);
});

test('static off-identity: the lane commit minus its own block, section and hook lines is the base text', t => {
  const lane = git(['log', '--format=%H', '--', 'scripts/egdesk-design-v9-browserwait.test.mjs'])?.trim().split('\n').filter(Boolean)[0];
  if (!lane || !show(BASE, REL.css) || !show(lane, REL.css)) return t.skip('base or lane commit not in this checkout');
  const L = { css: show(lane, REL.css), js: show(lane, REL.js) }, B = { css: show(BASE, REL.css), js: show(BASE, REL.js) };
  assert.equal(L.css.replace(`${between(L.css, BEGIN, END)}\n\n`, ''), B.css);
  const sec = L.js.slice(L.js.indexOf(`    ${JS_BEGIN}`), L.js.indexOf(JS_END) + JS_END.length + 1);
  const hookSync = "      if (typeof browserWaitSync === 'function') browserWaitSync(card, browserState); // EGDESK_LONG_WAIT_LINE (default off): reads only\n";
  const hookHold = "          if (typeof browserWaitHold === 'function' && browserWaitHold(card, () => { browserState.loading = false; syncBrowserStateFromBrowser({ markDirtyOnLocationChange: false }); })) return; // EGDESK_LONG_WAIT_LINE (default off): keeps loading, safety bound\n";
  const hookClose = "      if (typeof browserWaitEnd === 'function') browserWaitEnd(card);\n";
  const out = L.js.replace(sec, '').replace(hookSync, '').replace(hookClose, '').replace(hookHold, '');
  assert.equal(out, B.js);
  assert.equal(B.js.includes('BROWSERWAIT'), false);
});

test('hygiene of the lane: no secret, no home path, no em dash in the added section and block', () => {
  for (const text of [section, block]) assert.doesNotMatch(text, /\u2014|\/Users\/|@[a-z0-9-]+\.(?:com|net|org)/i);
});
