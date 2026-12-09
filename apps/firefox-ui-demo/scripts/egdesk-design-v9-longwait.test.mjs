// Round p batch 2 (lane LONGWAIT; philosophy P14 P17, gap V11; flag EGDESK_LONG_WAIT_LINE, capability longWaitLine, default off).
// A File card read or a saved check, and the Terminal card running that check, show after 10 seconds one line: the fact the card knows plus elapsed m:ss.
// Holds: (1) the audit facts that can be read from the code; (2) flag off / look off: nothing is touched; (3) the 10 second threshold with a fake clock, the count-up,
// the clear at the end, on a closed card; (4) a stop control only where one exists (none of these waits has one); (5) no layout shift; (6) CSS block placement;
// (7) static off-identity against base 23538942 through git show.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '23538942';
const REL = { css: 'overlay/CSS/eg-desk-surface.uc.css', js: 'overlay/JS/eg-desk-surface.uc.js', view: 'overlay/resources/EGDeskFileView.sys.mjs',
  card: 'overlay/resources/surface/EGDeskSurfaceFileCard.mjs', term: 'overlay/resources/surface/EGDeskSurfaceTerminal.mjs', bridge: 'helper/codex-bridge-server.mjs',
  tinit: 'overlay/resources/egdesk-terminal-init.js', onto: 'overlay/resources/surface/EGDeskSurfaceOntology.mjs' };
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(REL.css), js = read(REL.js);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-LONGWAIT-BEGIN */', END = '/* EGD-DESIGN-V9-LONGWAIT-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const ROOT = ':root.egd-design-virtual';
const between = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to) + to.length);
const block = between(css, BEGIN, END);
const section = between(js, '// EGD-DESIGN-V9-LONGWAIT-JS-BEGIN', '// EGD-DESIGN-V9-LONGWAIT-JS-END');
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
const flat = text => text.replace(/\s+/g, ' ');
const git = args => { try { return execFileSync('git', args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const show = (commit, rel) => git(['show', `${commit}:./${rel}`]);

// ---- (1) audit facts readable from the code (line numbers in the report are at base 23538942)
test('audit: the facts each wait kind already has, and the stop paths that exist', () => {
  const term = read(REL.term), tinit = read(REL.tinit), card = read(REL.card), view = read(REL.view), onto = read(REL.onto);
  // Browser card: loading is forced off after 8 seconds, so the card state itself never reaches 10 seconds; the reload button turns into a real stop (xulBrowser.stop)
  assert.match(js, /browserLoadTimer = window\.setTimeout\(\(\) => \{[\s\S]{0,200}browserState\.loading = false;[\s\S]{0,200}\}, 8000\);/);
  assert.match(js, /const reloadAction = browserState\.loading \? 'stop' : 'reload';/);
  assert.match(js, /const stopBrowser = \(\) => \{[\s\S]{0,200}xulBrowser\.stop\(\)/);
  // Ontology window: the graph fetch aborts itself after 8 seconds and shows a fixed sentence while loading (no facts, no stop)
  assert.match(onto, /const timer = setTimeout\(\(\) => controller\.abort\(\), 8000\);/);
  assert.match(onto, /loadingGraph: '기억 지도를 불러오는 중…',/);
  assert.match(onto, /egd-ontology-loading' \}, ONTOLOGY_SURFACE_COPY\.loadingGraph/);
  // Terminal card: a typed command is the shell's own business, the card only knows the session state; a saved check knows its command text and has no cancel the card can reach
  assert.match(term, /sessionText = el\('span', \{ class: 'egd-terminal-session'/);
  assert.doesNotMatch(term, /runScript|cancelScript/, 'the Terminal card module never starts or cancels a command');
  assert.match(tinit, /function invalidateScriptRun\(\) \{[\s\S]{0,120}activeScript\.run\?\.cancel\(\);/, 'the only cancel stops collecting the receipt, it sends nothing to the process');
  assert.doesNotMatch(tinit, /cancelScript\s*[:(]/, 'terminalAPI exposes no cancel for a run');
  // File card: a read has no abort (the service call takes only the file id), a check has a cancel only before it starts
  assert.match(view, /read = await \(typeof onLongWait === 'function'/);
  assert.match(view, /const cancel = button\('취소', 'egdesk-file-check-cancel'/);
  assert.match(card, /const running = api\.runScript\(/);
  // Chat run: a real stop button exists
  assert.match(js, /data: \{ testid: 'chat-stop', runId: run\.runId, conversationId: run\.conversationId \}/);
});

// ---- (2)(3)(4) the section against a fake scope
function makeScope({ on = true, look = true } = {}) {
  const body = section.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  const state = {};
  const factory = new Function('state', 'designVirtualWatch', 'window', `${body}\nreturn { bridgeLongWaitField, longWaitBegin, longWaitWatch, longWaitClock, state };`);
  const api = factory(state, { isOn: () => look }, {});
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
  const children = []; let connected = true;
  const makeEl = () => { const e = { className: '', dataset: {}, attrs: {}, textContent: '', removed: false, setAttribute(k, v) { e.attrs[k] = v; }, remove() { e.removed = true; const i = children.indexOf(e); if (i >= 0) children.splice(i, 1); } }; return e; };
  return { ownerDocument: { createElement: () => makeEl() }, appendChild: e => { children.push(e); }, get isConnected() { return connected; }, close() { connected = false; }, children };
}
const lineOf = card => card.children.find(e => e.className === 'egd-longwait-line');

test('flag off or look off: begin returns null and nothing is created, no timer', () => {
  for (const opts of [{ on: false }, { look: false }]) {
    const api = makeScope(opts), card = fakeCard(), clock = fakeEnv();
    assert.equal(api.longWaitBegin(card, 'a.txt', clock.env), null);
    const p = Promise.resolve(1); assert.equal(api.longWaitWatch(card, 'a.txt', p, clock.env), p, 'the same promise comes back');
    assert.equal(clock.timers(), 0); assert.equal(card.children.length, 0); assert.equal(card._egdLongWait, undefined);
  }
  assert.deepEqual(makeScope({ on: false }).bridgeLongWaitField({ capabilities: {} }), {}, 'no key is written to the bridge state');
  assert.deepEqual(makeScope().bridgeLongWaitField({ capabilities: { longWaitLine: true } }), {});
});

test('10 second threshold: nothing at 5s, the line at 10s with the fact and m:ss, counting up each second, gone at the end', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv();
  const end = api.longWaitBegin(card, 'sleep 20', clock.env);
  assert.equal(typeof end, 'function'); assert.equal(lineOf(card), undefined, 'at 0s nothing is added');
  clock.advance(5000); assert.equal(lineOf(card), undefined, 'at 5s still nothing');
  clock.advance(4999); assert.equal(lineOf(card), undefined, 'just before 10s still nothing');
  clock.advance(1); const line = lineOf(card);
  assert.ok(line, 'at 10s the line is there'); assert.equal(line.textContent, 'sleep 20 \u00b7 0:10'); assert.equal(line.attrs.role, 'timer'); assert.equal(line.dataset.testid, 'card-long-wait');
  clock.advance(1000); assert.equal(line.textContent, 'sleep 20 \u00b7 0:11');
  clock.advance(9000); assert.equal(line.textContent, 'sleep 20 \u00b7 0:20');
  clock.advance(40000); assert.equal(line.textContent, 'sleep 20 \u00b7 1:00');
  end();
  assert.equal(line.removed, true, 'the line clears when the wait ends'); assert.equal(card.children.length, 0); assert.equal(clock.timers(), 0, 'no timer is left'); assert.equal(card._egdLongWait, undefined);
  end(); clock.advance(30000); assert.equal(card.children.length, 0, 'a second end does nothing and nothing comes back');
});

test('a wait that ends before 10 seconds never shows a line and leaves no timer', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv();
  const end = api.longWaitBegin(card, 'a.txt', clock.env); clock.advance(9000); end();
  assert.equal(clock.timers(), 0); clock.advance(20000); assert.equal(card.children.length, 0);
});

test('the watched promise: the line clears on resolve and on reject, the promise itself is returned untouched', async () => {
  for (const settle of ['resolve', 'reject']) {
    const api = makeScope(), card = fakeCard(), clock = fakeEnv();
    let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); p.catch(() => {});
    assert.equal(api.longWaitWatch(card, 'big.log', p, clock.env), p);
    clock.advance(12000); assert.equal(lineOf(card).textContent, 'big.log \u00b7 0:12');
    (settle === 'resolve' ? res : rej)(1); await new Promise(r => setTimeout(r, 0));
    assert.equal(card.children.length, 0, settle); assert.equal(clock.timers(), 0, settle);
  }
});

test('a card that closes during the wait: the next tick clears the line and every timer', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv();
  api.longWaitBegin(card, 'x', clock.env); clock.advance(10000); assert.ok(lineOf(card));
  card.close(); clock.advance(1000);
  assert.equal(card.children.length, 0); assert.equal(clock.timers(), 0); assert.equal(card._egdLongWait, undefined);
});

test('two waits on one card: one line (the oldest shown wait); the line stays until the last one ends; no fact still counts', () => {
  const api = makeScope(), card = fakeCard(), clock = fakeEnv();
  const a = api.longWaitBegin(card, 'one', clock.env); clock.advance(4000); const b = api.longWaitBegin(card, '', clock.env);
  clock.advance(6000); assert.equal(card.children.length, 1); assert.equal(lineOf(card).textContent, 'one \u00b7 0:10');
  clock.advance(4000); assert.equal(card.children.length, 1); assert.equal(lineOf(card).textContent, 'one \u00b7 0:14'); // b shows at its own 10s
  clock.advance(6000); assert.equal(lineOf(card).textContent, 'one \u00b7 0:20');
  a(); assert.equal(lineOf(card).textContent, '0:16', 'a fact-less wait shows elapsed time only');
  b(); assert.equal(card.children.length, 0); assert.equal(clock.timers(), 0);
});

test('the section never builds a stop control (none of these waits has one the backend honours) and owns no other element', () => {
  assert.doesNotMatch(section, /createElement\('(?:button|a|input)'\)|onclick|addEventListener|tabindex|\.focus\(/i);
  assert.equal((section.match(/createElement\(/g) || []).length, 1);
  assert.doesNotMatch(section, /\bkill\b|interrupt|stopBrowser|\.stop\(|runScript|\.cancel\(/, 'nothing claims to stop');
  const t = makeScope(), card = fakeCard(), clock = fakeEnv(); t.longWaitBegin(card, 'x', clock.env); clock.advance(10000);
  assert.equal(card.children.length, 1); assert.equal(lineOf(card).tabIndex, undefined);
});

// ---- hooks: single guarded lines, off = same promise / same value
test('hooks: two bridge-state lines, one option on the file view, one watched read, one watched check; all guarded', () => {
  const hook = "...(typeof bridgeLongWaitField === 'function' ? bridgeLongWaitField(bridgeState) : {}), // EGDESK_LONG_WAIT_LINE (default off): no key";
  assert.equal(js.split(hook).length - 1, 2);
  const card = read(REL.card), view = read(REL.view), bridge = read(REL.bridge);
  assert.equal(card.split("onLongWait: typeof state.longWait?.watch === 'function' ? (promise, row) => state.longWait.watch(card, String(row?.textContent || '').trim(), promise) : undefined,").length - 1, 1);
  assert.equal(card.split("if (typeof state.longWait?.watch === 'function') { state.longWait.watch(card, script.command, running); state.longWait.watch(terminalCard, script.command, running); }").length - 1, 1);
  assert.equal(view.split("typeof onLongWait === 'function' ? onLongWait(service.readFile({ fileId }), treeRow) : service.readFile({ fileId })").length - 1, 1);
  assert.match(bridge, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_LONG_WAIT_LINE\) \? \{ longWaitLine: true \} : \{\}\),/);
  assert.equal(bridge.split('EGDESK_LONG_WAIT_LINE').length - 1, 2, 'the flag is read once (plus its comment)');
});

// ---- (5)(6) CSS
test('the V9-LONGWAIT block: one marked block inside the look, before REVEAL, root class, existing tokens only', () => {
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  assert.equal(css.split('LONGWAIT').length - 1, block.split('LONGWAIT').length - 1, 'nothing of the lane outside its block');
  const bare = strip(block).replace(/@keyframes [\w-]+ \{[\s\S]*?\n\}\n/, '').replace(/@media [^{]+\{/g, '');
  for (const [, selector] of bare.matchAll(/([^{}]+)\{[^{}]*\}/g)) for (const part of selector.split(',')) assert.ok(part.trim().startsWith(ROOT), part);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|\u2014|\/Users\//i);
  const known = new Set([...css.replace(block, '').matchAll(/(--egdv?-[\w-]+)\s*:/g)].map(m => m[1]));
  for (const [, token] of block.matchAll(/var\((--egdv?-[\w-]+)/g)) assert.ok(known.has(token), `${token} is an existing token`);
  assert.doesNotMatch(strip(block), /\d+m?s\b(?!\))/, 'no literal time: it comes from tokens');
});

test('no layout shift: the line is an absolute overlay on the card edge; no size, margin, padding of anything else; no pointer events', () => {
  const rules = [...strip(block).replace(/@keyframes [\w-]+ \{[\s\S]*?\n\}\n/, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map(m => ({ selector: flat(m[1]).trim(), body: flat(m[2]).trim() }));
  const line = rules.find(r => /content|position/.test(r.body) && r.selector.endsWith('.egd-longwait-line'));
  assert.match(line.body, /position: absolute;/); assert.match(line.body, /pointer-events: none;/); assert.match(line.body, /inset-block-end: 1px;/);
  for (const r of rules) assert.match(r.selector, /\.egd-canvas-card > \.egd-longwait-line$/, 'only the line itself is styled');
  assert.doesNotMatch(block, /\.egd-card-body|\.egd-card-header|\.egd-file-card-mount|\.egd-terminal-body|transform|translate/, 'no card, body or head is named, nothing moves');
  // reduced motion: the Desk setting stills the only animation, the system setting never starts it
  const b = flat(strip(block));
  assert.match(b, /@media \(prefers-reduced-motion: no-preference\) \{ :root\.egd-design-virtual \.egd-canvas-card > \.egd-longwait-line \{ animation-name: egdv-longwait-in;/);
  assert.match(b, /:root\.egd-design-virtual\[data-egd-motion="reduce"\] \.egd-canvas-card > \.egd-longwait-line \{ animation-name: none; \}/);
});

// ---- (7) static off-identity through git show
test('static off-identity: the lane commit minus its own block, section and hook lines is the base text', t => {
  // Pin the LONGWAIT lane commit (e0fa1ba4) so later copy commits updating this test file do not shift the static off-identity baseline.
  const lane = 'e0fa1ba40d84199ea8027935fbd924614a0ad562';
  if (!lane || !show(BASE, REL.css) || !show(lane, REL.css)) return t.skip('base or lane commit not in this checkout');
  const strip1 = (text, from, to) => text.replace(text.slice(text.indexOf(from), text.indexOf(to) + to.length) + '\n', '');
  const L = Object.fromEntries(Object.entries(REL).map(([k, rel]) => [k, show(lane, rel)])), B = Object.fromEntries(Object.entries(REL).map(([k, rel]) => [k, show(BASE, rel)]));
  assert.equal(L.css.replace(`${between(L.css, BEGIN, END)}\n\n`, ''), B.css);
  const hook = "          ...(typeof bridgeLongWaitField === 'function' ? bridgeLongWaitField(bridgeState) : {}), // EGDESK_LONG_WAIT_LINE (default off): no key\n";
  assert.equal(strip1(L.js, '    // EGD-DESIGN-V9-LONGWAIT-JS-BEGIN', '// EGD-DESIGN-V9-LONGWAIT-JS-END').split(hook).join(''), B.js);
  assert.equal(L.bridge.replace(/        \/\/ Flag EGDESK_LONG_WAIT_LINE[^\n]*\n        \.\.\.\(process\.env\.EGDESK_LONG_WAIT_LINE[^\n]*\n/, ''), B.bridge);
  assert.equal(L.view.replace('runCheck, onLongWait, projectChecksOnly', 'runCheck, projectChecksOnly')
    .replace(/try \{ read = await \(typeof onLongWait[^\n]*\n/, 'try { read = await service.readFile({ fileId }) }\n'), B.view);
  assert.equal(L.card.replace(/          onLongWait: typeof state\.longWait[^\n]*\n/, '')
    .replace(/          const running = api\.runScript\(([^\n]*)\);\n[^\n]*\n          const result = await running;\n/, '          const result = await api.runScript($1);\n'), B.card);
  for (const k of ['term', 'tinit', 'onto']) assert.equal(L[k], B[k], `${k} is untouched`);
  assert.equal(B.css.includes('LONGWAIT') || B.js.includes('LONGWAIT') || B.bridge.includes('longWaitLine'), false);
});

test('hygiene of the lane: no secret, no home path, no em dash in the added section and block', () => {
  for (const text of [section, block]) assert.doesNotMatch(text, /\u2014|\/Users\/|@[a-z0-9-]+\.(?:com|net|org)/i);
});
