// Round n lane MEMUSED (philosophy gap V14; flag EGDESK_MEMORY_USED_MARK, capability memoryUsedMark, default off). Holds: (1) flag off:
// no key, no read, no element, and outside the marked ranges the narrowed places equal the base commit; (2) the mark exists only when
// the state names a row delivered to the last answer; (3) only the conversation's last finished answer carries it; (4) it shows the
// count; (5) it opens the '기억 근거' panel; (6) one state read per finished answer, through the panel's own request function, only
// while the panel's route is allowed. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';
import * as Evidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '37c9b657', LANE_COMMIT = 'c67e0f9c';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const gitBlob = (commit, rel) => { try { return execFileSync('git', ['rev-parse', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
const css = read(CSS_REL), js = read(JS_REL), bridge = read(BRIDGE_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-MEMUSED-BEGIN */', END = '/* EGD-DESIGN-V9-MEMUSED-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '  // EGD-DESIGN-V9-MEMUSED-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-MEMUSED-JS-END\n';
const FIELD_HOOK = "          ...(typeof bridgeMemoryUsedField === 'function' ? bridgeMemoryUsedField(bridgeState) : {}), // EGDESK_MEMORY_USED_MARK (default off): no key without the capability\n";
const DRAW_HOOK = "            if (typeof memUsedMark === 'function') memUsedMark(meta, message, activeThread, body); // EGDESK_MEMORY_USED_MARK (default off): the newest answer that received memory rows says so at the end of its time line\n";
const LIVE_DRAW_HOOK = "              if (typeof memUsedMark === 'function') memUsedMark(meta, message, thread, body); // EGDESK_MEMORY_USED_MARK (default off): the newest answer that received memory rows says so at the end of its time line\n";
// EGDESK_MEMORY_USED_FACTS adds two places: the line of a room of several stays under the words, and the older line about the memory steps aside while the new one is there.
const UNDER_HOOK = "              if (typeof memUsedUnder === 'function') memUsedUnder(messageStack, meta, thread); // EGDESK_MEMORY_USED_FACTS (default off): a read of the time line only\n";
const ASIDE_HOOK = " || state.codex?.memoryUsedFactsUi === true || !messageStack || message?.role !== 'assistant' || !message.answerId || !run) return receiptBlock; // EGDESK_MEMORY_USED_FACTS: the line in the time row says it\n";
const READ_HOOK = "      readMemoryUsed(threadId, answerId) { return typeof memUsedRead === 'function' ? memUsedRead(threadId, answerId, fetchJson, emit) : false; }, // EGDESK_MEMORY_USED_MARK (default off): one state read per finished answer\n";
const CAP_LINE = "        ...(isDefaultOnFlag(process.env.EGDESK_MEMORY_USED_MARK) ? { memoryUsedMark: true } : {}),\n";
const LANE_CAP_LINE = "        ...(process.env.EGDESK_MEMORY_USED_MARK === 'on' ? { memoryUsedMark: true } : {}),\n";
const section = text => text.slice(text.indexOf(JS_BEGIN), text.indexOf(JS_END) + JS_END.length);
const wait = () => new Promise(resolve => setImmediate(resolve));

// A small element: enough for the one button the section draws.
const el = (tag, props = {}, ...children) => ({ tag, props, children, isConnected: true, appendChild(node) { this.children.push(node); },
  get text() { return this.children.map(c => typeof c === 'string' ? c : c.text).join(''); } });
const answer = (n, extra = {}) => ({ id: `m${n}`, role: 'assistant', answerId: `a${n}`, status: 'complete', conversationId: 'conv', ...extra });
const person = n => ({ id: `u${n}`, role: 'user', status: 'complete' });

// The surface section itself, run with the few names it reads from the surface.
function harness({ capability = true, stateReply = () => ({ captures: [], rows: [{ id: 'r1', label: '장부 3행', automatic: true }], recentId: 'r1' }) } = {}) {
  const thread = { id: 'room', type: 'dm', conversationId: 'conv', messages: [person(1), answer(1)] };
  const state = { codex: { isSending: false, threads: [thread] } };
  const calls = { fetch: [], redraw: 0, opened: [] };
  const world = { routeAllowed: true };
  const MemoryEvidence = { ...Evidence, evidenceRoute: (t, codex) => (world.routeAllowed && t && codex === state.codex ? { clientThreadId: 'binding', conversationId: t.conversationId, expectedProfileId: 'hana' } : null) };
  const fetchJson = async (url, options) => { calls.fetch.push([url, JSON.parse(options.body)]); return stateReply(); };
  state.codexBridge = {
    canOpenMemoryEvidence: t => !!MemoryEvidence.evidenceRoute(t, state.codex),
    openMemoryEvidence: (threadId, body) => { calls.opened.push([threadId, body]); },
    readMemoryUsed: (threadId, answerId) => fns.memUsedRead(threadId, answerId, fetchJson, () => { calls.redraw += 1; }),
  };
  const ChromeUtils = { importESModule: () => M };
  const fns = new Function('ChromeUtils', 'TAG', 'state', 'MemoryEvidence', 'getCodexThreadById', 'el',
    `${section(js)}\nreturn { bridgeMemoryUsedField, memUsedRead, memUsedMark };`)(ChromeUtils, 'test', state, MemoryEvidence,
    (codex, id) => codex.threads.find(t => t.id === id) || null, el);
  Object.assign(state.codex, fns.bridgeMemoryUsedField({ capabilities: capability ? { memoryUsedMark: true } : {} }));
  const body = { name: 'body' };
  // One draw of the conversation: every message gets its time line, as the surface does.
  const draw = () => thread.messages.map(message => { const meta = el('div', { class: 'egd-codex-message-meta' }); fns.memUsedMark(meta, message, thread, body); return { message, meta }; });
  const marks = drawn => drawn.filter(row => row.meta.children.length).map(row => [row.message.id, row.meta.children[0]]);
  return { thread, state, calls, world, fns, draw, marks, body };
}

test('flag off: the bridge adds no key, the screen adds no state key, reads nothing and draws nothing', async () => {
  assert.equal(bridge.split(CAP_LINE).length - 1, 1); assert.equal(bridge.split('EGDESK_MEMORY_USED_MARK').length - 1, 2, 'one comment and one condition');
  assert.equal(bridge.split('memoryUsedMark').length - 1, 1);
  assert.equal(M.memoryUsedEnabled({ capabilities: {} }), false); assert.equal(M.memoryUsedEnabled(undefined), false);
  assert.equal(M.memoryUsedEnabled({ capabilities: { memoryUsedMark: 'on' } }), false); assert.equal(M.memoryUsedEnabled({ capabilities: { memoryUsedMark: true } }), true);
  const h = harness({ capability: false });
  assert.equal('memoryUsedUi' in h.state.codex, false, 'no key without the capability');
  assert.deepEqual(h.marks(h.draw()), []); await wait(); assert.deepEqual(h.marks(h.draw()), []);
  assert.deepEqual(h.calls, { fetch: [], redraw: 0, opened: [] });
  // Once it was on, a later off is written as false and stops everything.
  const on = harness(); assert.equal(on.state.codex.memoryUsedUi, true);
  Object.assign(on.state.codex, on.fns.bridgeMemoryUsedField({ capabilities: {} })); assert.equal(on.state.codex.memoryUsedUi, false);
  on.draw(); await wait(); assert.deepEqual(on.calls.fetch, []);
});

test('the mark appears only when the state names a row delivered to the last answer, and shows the count', async () => {
  const h = harness();
  assert.deepEqual(h.marks(h.draw()), [], 'nothing before the read answered');
  await wait(); assert.equal(h.calls.redraw, 1, 'the answered read asks for one redraw');
  const [[id, button]] = h.marks(h.draw()); assert.equal(id, 'm1');
  assert.equal(button.tag, 'button'); assert.equal(button.props.class, 'egd-codex-message-memused'); assert.equal(button.props.type, 'button');
  assert.equal(button.text, `${M.MEMORY_USED_GLYPH}1`); assert.equal(button.children[0].props['aria-hidden'], 'true'); assert.equal(button.children[1].text, '1');
  assert.equal(button.props['aria-label'], '직전 답에 전달된 근거 1'); assert.equal(button.props.title, '직전 답에 전달된 근거 1');
  assert.deepEqual(button.props.data, { testid: 'chat-answer-memory-used', answerId: 'a1' });
  // No recent row, a recent id that is not a permitted row, a row without a label, a broken reply, a failed read: no mark, no redraw.
  for (const stateReply of [() => ({ captures: [], rows: [{ id: 'r1', label: '장부', automatic: true }] }), () => ({ rows: [{ id: 'r1', label: '장부', automatic: false }], recentId: 'r2' }),
    () => ({ rows: [{ id: 'r1', label: ' ', automatic: false }], recentId: 'r1' }), () => null, () => ({ recentId: 'r1' }), () => { throw new Error('refused'); }]) {
    const none = harness({ stateReply }); none.draw(); await wait(); await wait();
    assert.deepEqual(none.marks(none.draw()), []); assert.equal(none.calls.redraw, 0); assert.equal(none.calls.fetch.length, 1);
  }
  assert.equal(M.recentRowCount({ rows: [{ id: 'a', label: 'x' }, { id: 'b', label: 'y' }], recentId: 'b' }), 1);
  assert.equal(M.recentRowCount({ rows: [{ id: 'a', label: 'x' }], recentId: '' }), 0); assert.equal(M.recentRowCount({ rows: 'x', recentId: 'a' }), 0);
});

test('only the conversation last finished answer carries it; an older answer never keeps it', async () => {
  const h = harness(); h.thread.messages = [person(1), answer(1), person(2), answer(2)];
  h.draw(); await wait();
  assert.deepEqual(h.marks(h.draw()).map(([id]) => id), ['m2']);
  // The person wrote again: the last message is not an answer, so nothing is marked (the bridge's fact is about the last answer only).
  h.thread.messages.push(person(3)); assert.deepEqual(h.marks(h.draw()), []);
  // A new answer still being written, or a send in flight: no mark and no read yet.
  h.thread.messages.push(answer(3, { status: 'streaming' })); assert.deepEqual(h.marks(h.draw()), []);
  h.thread.messages[h.thread.messages.length - 1].status = 'complete'; h.state.codex.isSending = true; assert.deepEqual(h.marks(h.draw()), []);
  await wait(); assert.equal(h.calls.fetch.length, 1);
  h.state.codex.isSending = false; h.draw(); await wait(); assert.equal(h.calls.fetch.length, 2);
  assert.deepEqual(h.marks(h.draw()).map(([id]) => id), ['m3']);
  // A reply that arrives after the conversation moved on is dropped: the older answer does not claim rows read for it late.
  const late = harness(); late.draw(); late.thread.messages.push(person(2)); await wait(); await wait();
  assert.equal(late.calls.redraw, 0); late.thread.messages.pop(); assert.deepEqual(late.marks(late.draw()), []); assert.equal(late.calls.fetch.length, 1);
  assert.equal(M.latestFinishedAnswer({ messages: [answer(1), person(2)] }), null); assert.equal(M.latestFinishedAnswer({ messages: [answer(1)] }, true), null);
  assert.equal(M.latestFinishedAnswer({ messages: [answer(1, { answerId: '' })] }), null); assert.equal(M.latestFinishedAnswer({ messages: [] }), null);
  assert.equal(M.latestFinishedAnswer({ messages: [person(1), answer(1)] }).id, 'm1');
});

test('activating the mark opens the existing panel and nothing else', async () => {
  const h = harness(); h.draw(); await wait();
  const [[, button]] = h.marks(h.draw()); let stopped = 0;
  button.props.onclick({ stopPropagation: () => { stopped += 1; }, currentTarget: button });
  assert.deepEqual(h.calls.opened, [['room', h.body]]); assert.equal(stopped, 1);
  button.props.onclick({ stopPropagation() {}, currentTarget: { isConnected: false } }); assert.equal(h.calls.opened.length, 1, 'a button that left the document opens nothing');
  assert.equal(h.calls.fetch.length, 1, 'opening reads nothing through the mark');
  assert.equal(button.props['aria-haspopup'], 'dialog');
});

test('one state read per finished answer, through the panel request, only while the panel route is allowed', async () => {
  const h = harness();
  for (let i = 0; i < 5; i++) h.draw(); await wait(); for (let i = 0; i < 5; i++) h.draw(); await wait();
  assert.deepEqual(h.calls.fetch, [['/memory-evidence/state', { clientThreadId: 'binding', conversationId: 'conv', expectedProfileId: 'hana' }]]);
  h.thread.messages.push(person(2), answer(2)); h.draw(); h.draw(); await wait(); h.draw();
  assert.equal(h.calls.fetch.length, 2, 'the next finished answer is read once');
  // No panel route (no '기억 근거' button): no read, no mark, also for an answer whose rows were already known.
  h.world.routeAllowed = false; assert.deepEqual(h.marks(h.draw()), []);
  h.thread.messages.push(person(3), answer(3)); h.draw(); await wait(); assert.equal(h.calls.fetch.length, 2);
  // A failed read is not repeated.
  const failing = harness({ stateReply: () => { throw new Error('offline'); } });
  failing.draw(); await wait(); failing.draw(); await wait(); failing.draw(); assert.equal(failing.calls.fetch.length, 1);
  // The fact store: one claim per answer, a newer answer replaces the older, a late settle of the older is refused.
  const store = M.createMemoryUsed({ max: 2 });
  assert.equal(store.claim('c', 'a1'), true); assert.equal(store.claim('c', 'a1'), false); assert.equal(store.count('c', 'a1'), 0);
  assert.equal(store.claim('c', 'a2'), true); assert.equal(store.settle('c', 'a1', 1), false); assert.equal(store.settle('c', 'a2', 1), true);
  assert.equal(store.settle('c', 'a2', 3), false); assert.equal(store.count('c', 'a2'), 1); assert.equal(store.count('c', 'a1'), 0);
  assert.equal(store.claim('', 'a'), false); assert.equal(store.claim('c', ''), false);
  store.claim('d', 'x'); store.claim('e', 'y'); assert.equal(store.count('c', 'a2'), 0, 'bounded');
});

test('the words are the panel own words; the section has no timer and no loop; hooks are single guarded lines', () => {
  const panel = read('overlay/resources/EGDeskMemoryEvidence.sys.mjs');
  assert.equal(panel.split(`button('read-latest', '${M.MEMORY_USED_LABEL}',`).length - 1, 1, 'the panel shows the same words for the same fact');
  assert.equal(M.memoryUsedName(2), '직전 답에 전달된 근거 2');
  const whole = read('overlay/resources/EGDeskMemoryUsed.sys.mjs'), mod = whole.slice(0, whole.indexOf('\n// Flag EGDESK_MEMORY_USED_FACTS')).replace(/^\s*\/\/.*$/gm, '');
  assert.deepEqual([...new Set(mod.match(/[가-힣]+(?: [가-힣]+)*/g))], ['직전 답에 전달된 근거'], 'no new words');
  assert.doesNotMatch(mod, /document|querySelector|setTimeout|setInterval|requestAnimationFrame|fetch|\u2014/);
  assert.equal(js.split(JS_BEGIN).length - 1, 1); const part = section(js), code = part.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /setTimeout|setInterval|requestAnimationFrame|MutationObserver|addEventListener\(|while \(|for \(|[가-힣]|\u2014/);
  assert.equal(code.split("request('state')").length - 1, 1); assert.match(code, /MemoryEvidence\.scopedEvidenceRequest\(\{ fetchJson, route, signal: gate\.signal, current \}\)/);
  assert.match(code, /codexBridge\.openMemoryEvidence\(thread\.id, body\)/);
  assert.equal(js.split(FIELD_HOOK).length - 1, 2); assert.equal(js.split(LIVE_DRAW_HOOK).length - 1, 1); assert.equal(js.split(READ_HOOK).length - 1, 1);
  assert.equal(js.split(UNDER_HOOK).length - 1, 1); assert.equal(js.split(ASIDE_HOOK).length - 1, 1);
  const rest = (js.slice(0, js.indexOf(JS_BEGIN)) + js.slice(js.indexOf(JS_END) + JS_END.length)).split(FIELD_HOOK).join('').replace(LIVE_DRAW_HOOK, '').replace(READ_HOOK, '').replace(UNDER_HOOK, '').replace(ASIDE_HOOK, '');
  assert.equal(/memUsed|MemoryUsed|MEMUSED|memoryUsed|MEMORY_USED/.test(rest), false, 'nothing of the lane outside its section and its hook lines');
});

test('the V9-MEMUSED block is one marked block inside the look, before REVEAL; every selector is under the look; tokens only', () => {
  const begin = css.indexOf(BEGIN), end = css.indexOf(END);
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  assert.ok(css.indexOf(LOOK_BEGIN) < begin && begin < end && end < css.indexOf(REVEAL) && css.indexOf(REVEAL) < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  const bare = css.slice(begin, end).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2] }));
  assert.equal(rules.length, 5);
  for (const rule of rules) {
    assert.ok(rule.selector.startsWith(':root.egd-design-virtual'), rule.selector);
    assert.ok(rule.selector.includes('.egd-codex-message-meta > button.egd-codex-message-memused'), rule.selector);
    assert.doesNotMatch(rule.body, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|\d+m?s\b/, 'colours and times from tokens');
    for (const token of rule.body.match(/var\(--[a-z0-9-]+/g) || []) assert.match(token, /^var\(--egdv?-/);
  }
  assert.ok(rules.some(rule => rule.selector.includes('[data-egd-motion="reduce"]') && /transition: none/.test(rule.body)));
  assert.equal(css.split('egd-codex-message-memused').length - 1, 5, 'no rule for the mark outside the block (look off: a plain button)');
  assert.doesNotMatch(css.slice(begin, end), /\u2014/);
});

test('flag off is the base: outside the marked ranges the narrowed places equal the base commit', t => {
  const laneJs = gitFile(LANE_COMMIT, JS_REL), laneCss = gitFile(LANE_COMMIT, CSS_REL), laneBridge = gitFile(LANE_COMMIT, BRIDGE_REL);
  const baseJs = gitFile(BASE_COMMIT, JS_REL), baseCss = gitFile(BASE_COMMIT, CSS_REL), baseBridge = gitFile(BASE_COMMIT, BRIDGE_REL);
  if (!laneJs || !laneCss || !laneBridge) return t.skip('lane commit not in this checkout');
  if (!baseJs || !baseCss || !baseBridge) return t.skip('base commit not in this checkout');
  assert.equal(/memUsed|MemoryUsed|MEMUSED|memoryUsed|MEMORY_USED/.test(baseJs + baseCss + baseBridge), false);
  assert.equal(gitFile(BASE_COMMIT, 'overlay/resources/EGDeskMemoryUsed.sys.mjs'), null, 'the module is new');
  // Script: without the section and the four hook lines the lane's file is the base file.
  const from = laneJs.indexOf(JS_BEGIN), to = laneJs.indexOf(JS_END) + JS_END.length;
  const plain = (laneJs.slice(0, from) + laneJs.slice(to)).split(FIELD_HOOK).join('').replace(DRAW_HOOK, '').replace(READ_HOOK, '');
  assert.equal(plain, baseJs);
  // Stylesheet: without the block (and its blank line) the lane's file is the base file.
  const begin = laneCss.indexOf(BEGIN), end = laneCss.indexOf(END) + END.length;
  assert.equal(laneCss.slice(end, end + 2), '\n\n'); assert.equal(laneCss.slice(0, begin) + laneCss.slice(end + 2), baseCss);
  // Bridge: one comment line and one condition.
  const at = laneBridge.indexOf(LANE_CAP_LINE), commentFrom = laneBridge.lastIndexOf('\n', at - 2) + 1;
  assert.match(laneBridge.slice(commentFrom, at), /^        \/\/ Flag EGDESK_MEMORY_USED_MARK \(default off\)/);
  assert.equal(laneBridge.slice(0, commentFrom) + laneBridge.slice(at + LANE_CAP_LINE.length), baseBridge);
  // The panel module and the memory route of the helper are read, not changed.
  for (const rel of ['overlay/resources/EGDeskMemoryEvidence.sys.mjs', 'helper/egdesk-memory-http.mjs', 'helper/egdesk-memory-evidence.mjs', 'helper/codex-chat-runtime.mjs', 'helper/egdesk-chat-store.mjs']) {
    const lane = gitBlob(LANE_COMMIT, rel), base = gitBlob(BASE_COMMIT, rel);
    assert.ok(lane && lane === base, rel);
  }
});
