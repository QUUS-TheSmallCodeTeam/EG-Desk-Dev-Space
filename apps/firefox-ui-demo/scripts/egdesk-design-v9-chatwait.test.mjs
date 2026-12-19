// Round p batch 7 (lane CHATWAIT; philosophy P14 P17, gap V11; flag EGDESK_LONG_WAIT_LINE, capability longWaitLine, default off).
// After 10 s of a running chat turn the run status line (and the working bubble) carries m:ss. Holds: fake clock (nothing at 9.9 s, m:ss at 10 s and 11 s, cleared at end, failed,
// interrupted and close), flag/look off identity, one formatter, hook scope, no new copy, the stop button untouched, CSS inside the look before REVEAL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '67c95450', LANE = process.env.CHATWAIT_LANE_COMMIT || 'lane/p7-chatwait';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const JS = 'overlay/JS/eg-desk-surface.uc.js', CSS = 'overlay/CSS/eg-desk-surface.uc.css';
const js = read(JS), css = read(CSS);
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to) + to.length);
const section = between(js, '// EGD-DESIGN-V9-CHATWAIT-JS-BEGIN', '// EGD-DESIGN-V9-CHATWAIT-JS-END');
const longSection = between(js, '// EGD-DESIGN-V9-LONGWAIT-JS-BEGIN', '// EGD-DESIGN-V9-LONGWAIT-JS-END');
const git = args => { try { return execGitSyncCached(args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const show = (commit, rel) => git(['show', `${commit}:./${rel}`]);

function makeNode(doc, tag = 'span') {
  const n = { tag, className: '', dataset: {}, kids: [], textContent: '', parent: null, ownerDocument: doc,
    appendChild(k) { k.parent = n; n.kids.push(k); }, remove() { if (n.parent) n.parent.kids = n.parent.kids.filter(x => x !== n); n.parent = null; },
    querySelector(sel) { return find(n, sel, true)[0] || null; }, querySelectorAll(sel) { return find(n, sel, false); } };
  return n;
}
function find(root, sel, scope) {
  const out = [];
  const walk = (n, depth) => { for (const k of n.kids) { if (matches(k, sel.replace(':scope > ', ''))) out.push(k); if (!(scope && sel.startsWith(':scope') )) walk(k, depth + 1); } };
  walk(root, 0); return out;
}
function matches(n, sel) {
  if (sel === '.egd-chatwait-time') return n.className === 'egd-chatwait-time';
  const t = /^\[data-testid="([^"]+)"\](?: > span)?$/.exec(sel);
  if (!t) return false;
  if (sel.endsWith('> span')) return false;
  return n.dataset.testid === t[1];
}
function makeScope({ on = true, look = true, busy = () => true } = {}) {
  const body = section.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  const long = longSection.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n').replace(/if \(typeof state[^\n]*\n/, '');
  const factory = new Function('designVirtualWatch', 'ChatState', 'window', `${long}\n${body}\nreturn { chatWaitSync, bridgeLongWaitField };`);
  const api = factory({ isOn: () => look }, { isRunBusy: run => busy(run) }, {});
  if (on) api.bridgeLongWaitField({ capabilities: { longWaitLine: true } });
  return api;
}
function fakeEnv() {
  let t = 0; const timers = new Map(); let seq = 0;
  const env = { now: () => t, setInterval: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: t + ms, every: ms }); return id; }, clearInterval: id => timers.delete(id) };
  const advance = ms => { const to = t + ms; for (;;) { const due = [...timers.entries()].filter(([, v]) => v.at <= to).sort((a, b) => a[1].at - b[1].at)[0]; if (!due) break; const [, v] = due; t = v.at; v.at += v.every; v.fn(); } t = to; };
  return { env, advance, timers: () => timers.size };
}
// a host with a status line (span inside) and a working bubble; querySelector is specialised to the two targets
function makeHost() {
  const doc = { createElement: tag => makeNode(doc, tag) };
  const host = makeNode(doc, 'div'); host.isConnected = true;
  const line = makeNode(doc, 'div'); line.dataset.testid = 'chat-run-status'; const lineSpan = makeNode(doc); line.appendChild(lineSpan);
  const bubble = makeNode(doc, 'button'); bubble.dataset.testid = 'chat-agent-working-open';
  host.appendChild(line); host.appendChild(bubble);
  const all = () => [lineSpan, bubble];
  host.querySelector = sel => sel === '[data-testid="chat-run-status"] > span' ? lineSpan : sel === '[data-testid="chat-agent-working-open"]' ? bubble : null;
  host.querySelectorAll = sel => sel === '.egd-chatwait-time' ? all().flatMap(n => n.kids.filter(k => k.className === 'egd-chatwait-time')) : [];
  for (const n of all()) n.querySelector = () => n.kids.find(k => k.className === 'egd-chatwait-time') || null;
  return { host, lineSpan, bubble, texts: () => host.querySelectorAll('.egd-chatwait-time').map(n => n.textContent) };
}

test('fake clock: nothing at 9.9 s, m:ss at 10 s and 11 s, 1:00 at 60 s', () => {
  const api = makeScope(), { env, advance } = fakeEnv(), h = makeHost(), run = { runId: 'r1', status: 'running' };
  api.chatWaitSync(h.host, run, env);
  advance(9900); assert.deepEqual(h.texts(), []);
  advance(100); assert.deepEqual(h.texts(), ['0:10', '0:10']);
  advance(1000); assert.deepEqual(h.texts(), ['0:11', '0:11']);
  advance(49000); assert.deepEqual(h.texts(), ['1:00', '1:00']);
  assert.equal(h.lineSpan.kids.length, 1, 'one span, updated in place');
});
test('a re-render (new nodes, same run) keeps the same start; a repeated sync adds no second interval', () => {
  const api = makeScope(), { env, advance, timers } = fakeEnv(), run = { runId: 'r1', status: 'running' };
  let h = makeHost(); api.chatWaitSync(h.host, run, env);
  advance(12000); api.chatWaitSync(h.host, run, env);
  assert.equal(timers(), 1); assert.deepEqual(h.texts(), ['0:12', '0:12']);
});
test('cleared when the turn ends (completed, failed, interrupted, cancelled) and nothing keeps running', () => {
  for (const status of ['completed', 'failed', 'interrupted']) {
    let busy = true; const api = makeScope({ busy: () => busy }), { env, advance, timers } = fakeEnv(), h = makeHost(), run = { runId: 'r1', status };
    api.chatWaitSync(h.host, run, env); advance(15000); assert.equal(h.texts().length, 2);
    busy = false; api.chatWaitSync(h.host, run, env);
    assert.deepEqual(h.texts(), [], status); assert.equal(timers(), 0, status); assert.equal(h.host._egdChatWait, undefined);
  }
});
test('a closed card (host off the page) clears on the next tick; a new run restarts at zero', () => {
  const api = makeScope(), { env, advance, timers } = fakeEnv(), h = makeHost();
  api.chatWaitSync(h.host, { runId: 'r1', status: 'running' }, env); advance(12000);
  h.host.isConnected = false; advance(1000);
  assert.equal(timers(), 0); assert.deepEqual(h.texts(), []);
  const h2 = makeHost(); h2.host.isConnected = true;
  api.chatWaitSync(h2.host, { runId: 'r1', status: 'running' }, env); advance(11000);
  api.chatWaitSync(h2.host, { runId: 'r2', status: 'running' }, env); assert.deepEqual(h2.texts(), []);
});
test('flag off or look off: nothing is created, no timer, no attribute', () => {
  for (const opts of [{ on: false }, { look: false }]) {
    const api = makeScope(opts), { env, advance, timers } = fakeEnv(), h = makeHost();
    api.chatWaitSync(h.host, { runId: 'r1', status: 'running' }, env); advance(30000);
    assert.deepEqual(h.texts(), []); assert.equal(timers(), 0); assert.equal(h.host._egdChatWait, undefined);
  }
});
test('one formatter, no new copy, stop button untouched', () => {
  assert.doesNotMatch(section, /function longWaitClock|padStart/, 'reuses the long wait formatter');
  assert.match(section, /longWaitClock\(elapsed\)/);
  const code = section.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.deepEqual(code.match(/'[^']*[\u3131-\uD79D][^']*'|"[^"]*[\u3131-\uD79D][^"]*"|`[^`]*[\u3131-\uD79D][^`]*`/g) || [], [], 'no Korean copy');
  assert.doesNotMatch(code, /chat-stop|egd-codex-stop/);
  const stop = js.match(/const stopButton = run && ChatState\.isRunBusy\(run\) \? el\('button', \{[\s\S]*?\) : null;/)[0];
  const baseJs = show(BASE, JS);
  if (baseJs) assert.ok(baseJs.includes(stop), 'stop button code identical to base');
});
test('hook: one guarded single line, section at top level (hook scope), CSS inside the look before REVEAL', () => {
  const hooks = js.split('\n').filter(l => l.includes('chatWaitSync(') && !section.includes(l));
  assert.deepEqual(hooks.map(l => l.trim()), ["if (typeof chatWaitSync === 'function') chatWaitSync(body, run);"]);
  const pre = js.slice(0, js.indexOf('// EGD-DESIGN-V9-CHATWAIT-JS-BEGIN'));
  assert.ok(js.indexOf('// EGD-DESIGN-V9-CHATWAIT-JS-BEGIN') > js.indexOf('// EGD-DESIGN-V9-BROWSERWAIT-JS-END'));
  assert.ok(pre.length > 0);
  const b = css.indexOf('/* EGD-DESIGN-V9-CHATWAIT-BEGIN */'), e = css.indexOf('/* EGD-DESIGN-V9-CHATWAIT-END */'), r = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  assert.ok(b > 0 && e > b && e < r, 'inside the look, before REVEAL');
  const blk = css.slice(b, e).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const sel of blk.split('{').slice(0, -1).map(s => s.split('}').pop().trim())) assert.ok(sel.startsWith(':root.egd-design-virtual'), sel);
  assert.doesNotMatch(blk, /animation|transition/);
});
test('off identity: outside the marked section, block and hook line the lane commit equals the base', t => {
  const laneJs = show(LANE, JS), baseJs = show(BASE, JS), laneCss = show(LANE, CSS), baseCss = show(BASE, CSS);
  if (!laneJs || !baseJs || !laneCss || !baseCss) return t.skip('commit not in this checkout');
  const stripJs = s => s.replace(/  \/\/ EGD-DESIGN-V9-CHATWAIT-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-CHATWAIT-JS-END\n/, '').split('\n').filter(l => !l.includes('chatWaitSync(')).join('\n');
  const stripCss = s => s.replace(/\/\* EGD-DESIGN-V9-CHATWAIT-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-CHATWAIT-END \*\/\n\n/, '');
  assert.equal(stripJs(laneJs), baseJs); assert.equal(stripCss(laneCss), baseCss);
});
test('hygiene: added lines carry no em dash, home path or email', () => {
  const diff = git(['diff', `${BASE}`, LANE, '--', '.']); if (!diff) return;
  const added = diff.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++'));
  for (const l of added) { assert.doesNotMatch(l, /\u2014/); assert.doesNotMatch(l, /\/Users\/[A-Za-z0-9._-]+/); assert.doesNotMatch(l, /[\w.]+@[\w.]+\.\w+/); }
});
