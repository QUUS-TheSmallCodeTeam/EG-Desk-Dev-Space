// Lane MEMOBYTALK (round p, flag EGDESK_MEMO_BY_TALK): the screen side, against the real surface source. The memo is made by the function the person's own 'new memo'
// uses, beside the Chat card, with no other card moved; the camera moves only when the new memo would be off screen; one quiet receipt line with a quiet link; undo closes it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as MemoByTalk from '../overlay/resources/EGDeskMemoByTalk.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const BEGIN = '  // EGD-DESIGN-V9-MEMOBYTALK-JS-BEGIN';
const END = '  // EGD-DESIGN-V9-MEMOBYTALK-JS-END';
const section = source.slice(source.indexOf(BEGIN), source.indexOf(END));
const decl = (name, text = section) => { const start = text.indexOf(`  function ${name}(`); assert.ok(start >= 0, `found: ${name}`); return text.slice(start, text.indexOf('\n  }', start) + 4); };
const BASE = '38dd025c';

function node(id, box) {
  const writes = [];
  const style = new Proxy({ left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, zIndex: '3' }, { set(t, k, v) { writes.push([String(k), v]); t[k] = v; return true; } });
  return { id, style, writes, isConnected: true };
}
function world({ look = true, chat = true, panModifier = false } = {}) {
  const calls = { spawn: [], reveal: [], closed: [], pans: [], rings: [], focus: 0 };
  const chatNode = node('egd-chat-card-3', { x: 100, y: 100, width: 400, height: 500 });
  const other = node('egd-card-7', { x: 600, y: 100, width: 200, height: 100 });
  const memos = [];
  const stateObj = { panTarget: Object.freeze({ x: 0, y: 0 }), zoomTarget: 1, panModifier, codex: { chatCardEntityId: 'egd-chat-card-3' }, setCanvasPanTarget: pan => calls.pans.push(pan), setCanvasViewportTarget: () => assert.fail('the zoom is never moved') };
  const deps = {
    SurfaceState, MemoByTalk, state: stateObj, TAG: 'x', BoardThread: { isBoardRoom: thread => thread?.board === true }, ChatState: { localClientThreadId: thread => thread?.room || null },
    MemoState: { MEMO_FRAME: { folded: { width: 220, height: 120 } } },
    recordChatCard: () => (chat ? chatNode : null), memoCards: () => memos,
    safeViewportWorldRect: () => ({ left: 0, top: 0, right: 1000, bottom: 700 }), safeViewportRect: () => ({ left: 0, top: 0, right: 1000, bottom: 700 }),
    persistentEntityGeometry: n => ({ x: parseInt(n.style.left, 10), y: parseInt(n.style.top, 10), width: parseInt(n.style.width, 10), height: parseInt(n.style.height, 10) }),
    document: { querySelectorAll: () => [chatNode, other, ...memos] },
    spawnMemoCard: options => { calls.spawn.push(options); const root = node('egd-memo-card-9', { x: options.point.x, y: options.point.y, width: 220, height: 120 }); root._memoRecord = { id: options.id }; memos.push(root); return root; },
    revealPlacedCanvasCard: (root, placement, options) => calls.reveal.push([root.id, placement, options]),
    focusCanvasCard: () => { calls.focus += 1; },
    closeCanvasCard: root => { calls.closed.push(root._memoRecord.id); const at = memos.indexOf(root); if (at >= 0) memos.splice(at, 1); },
    isCardFullscreen: () => false, designVirtualWatch: { isOn: () => look }, talkFxApplied: (kind, facts) => calls.rings.push([kind, facts.view.id]),
    recordCameraSettleMs: () => 420, window: { setTimeout: (fn, ms) => { calls.timer = ms; fn(); return 1; } },
    el: (tag, props, ...kids) => ({ tag, props, kids, classList: { add(c) { this.list = [...(this.list || []), c]; }, list: [] }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, style: {}, listeners: {}, addEventListener(k, fn) { this.listeners[k] = fn; } }),
    cardZ: 100,
  };
  const names = Object.keys(deps).filter(name => name !== 'cardZ');
  const api = new Function(...names, `let cardZ = 100;\nlet memoByTalkChat = null;\n${['memoByTalkRoot', 'memoByTalkSpawn', 'applyMemoByTalk', 'memoByTalkReveal', 'memoByTalkLine'].map(name => decl(name)).join('\n')}\nreturn { memoByTalkRoot, memoByTalkSpawn, applyMemoByTalk, memoByTalkReveal, memoByTalkLine, zOf: () => cardZ };`)(...names.map(name => deps[name]));
  return { api, calls, chatNode, other, memos, state: stateObj };
}

test('create: the memo comes from spawnMemoCard (the new-memo function) with the given id and text, free (not attached), at the spot beside the Chat card; nothing else moves', () => {
  const w = world();
  const before = [w.chatNode, w.other].map(n => ['left', 'top', 'width', 'height'].map(k => n.style[k]).join('|'));
  assert.equal(w.api.applyMemoByTalk({ action: 'create', memoId: 'memo-r1', text: '금요일까지 배포 체크' }), true);
  assert.equal(w.calls.spawn.length, 1);
  const options = w.calls.spawn[0];
  assert.deepEqual([options.id, options.text, options.target], ['memo-r1', '금요일까지 배포 체크', null]);
  assert.ok(options.point.x >= 100 + 400, 'right of the Chat card');
  assert.deepEqual([w.chatNode, w.other].map(n => ['left', 'top', 'width', 'height'].map(k => n.style[k]).join('|')), before);
  assert.deepEqual([w.chatNode.writes, w.other.writes], [[], []], 'no other card is written');
  assert.equal(w.calls.focus, 0, 'the person keeps typing in the Chat: no focus steal');
  assert.deepEqual(w.calls.pans, [], 'this section moves no camera for a placement: the existing reveal rule decides');
  assert.equal(w.calls.reveal.length, 1);
  assert.equal(w.calls.reveal[0][2].opener, w.chatNode, 'the reveal rule of a View opened from a Chat');
  assert.equal(w.calls.reveal[0][2].kind, 'memo');
  assert.equal(w.api.applyMemoByTalk({ action: 'create', memoId: 'memo-r1', text: 'x' }), false, 'the same memo is never made twice');
  assert.equal(w.calls.spawn.length, 1);
});

test('create without a Chat card on the Canvas (docked): an empty spot, no opener; a pan in progress makes nothing', () => {
  const w = world({ chat: false });
  assert.equal(w.api.applyMemoByTalk({ action: 'create', memoId: 'm2', text: 't' }), true);
  assert.equal('opener' in w.calls.reveal[0][2], false);
  const busy = world({ panModifier: true });
  assert.equal(busy.api.applyMemoByTalk({ action: 'create', memoId: 'm3', text: 't' }), false); assert.equal(busy.calls.spawn.length, 0);
  assert.equal(world().api.applyMemoByTalk(null), false);
});

test('undo: the memo closes through the memo\'s own delete path; a memo already gone or never made changes nothing', () => {
  const w = world();
  w.api.applyMemoByTalk({ action: 'create', memoId: 'memo-r1', text: 'x' });
  assert.equal(w.api.applyMemoByTalk({ action: 'undo', memoId: 'memo-r1' }), true);
  assert.deepEqual(w.calls.closed, ['memo-r1']); assert.equal(w.memos.length, 0);
  assert.equal(w.api.applyMemoByTalk({ action: 'undo', memoId: 'memo-r1' }), false);
  assert.equal(w.api.applyMemoByTalk({ action: 'undo', memoId: 'never' }), false);
  assert.deepEqual(w.calls.closed, ['memo-r1']);
});

test('the quiet link: a memo off screen is brought by the smallest pan (zoom unchanged), to the front, one ring after the camera settles; on screen: no pan', () => {
  const w = world();
  w.api.applyMemoByTalk({ action: 'create', memoId: 'm1', text: 't' });
  const memo = w.memos[0];
  memo.style.left = '1200px'; memo.style.top = '100px'; memo.writes.length = 0;
  const expected = SurfaceState.revealRectPan({ x: 1200, y: 100, width: 220, height: 120 }, { left: 0, top: 0, right: 1000, bottom: 700 }, { pan: { x: 0, y: 0 }, zoom: 1 });
  assert.equal(w.api.memoByTalkReveal('m1'), true);
  assert.deepEqual(w.calls.pans, [expected]); assert.equal(w.state.zoomTarget, 1);
  assert.deepEqual(memo.writes, [['zIndex', '102']]); assert.deepEqual(w.calls.rings, [['show', 'egd-memo-card-9']]); assert.equal(w.calls.timer, 420);
  const on = world(); on.api.applyMemoByTalk({ action: 'create', memoId: 'm1', text: 't' });
  assert.equal(on.api.memoByTalkReveal('m1'), true); assert.deepEqual(on.calls.pans, []);
  assert.equal(on.api.memoByTalkReveal('gone'), false);
  const off = world({ look: false }); off.api.applyMemoByTalk({ action: 'create', memoId: 'm1', text: 't' });
  off.api.memoByTalkReveal('m1'); assert.deepEqual(off.calls.rings, []); // look off: no ring
});

test('the receipt line: plain words under the answer; a created memo is a quiet link (link role, not a button); an undone one is plain', () => {
  const w = world();
  const made = w.api.memoByTalkLine('메모로 남겼어요', 'create', 'm1', { answerId: 'a1' });
  assert.equal(made.props.role, 'status'); assert.equal(made.props.data.testid, 'chat-memo-talk-receipt');
  const words = made.kids[0];
  assert.equal(words.attrs.role, 'link'); assert.equal(words.attrs.tabindex, '0'); assert.ok(words.classList.list.includes('egd-codex-receipt-link'));
  assert.equal(typeof words.listeners.click, 'function'); assert.equal(typeof words.listeners.keydown, 'function');
  const undone = w.api.memoByTalkLine('메모를 지웠어요', 'undo', 'm1', {});
  assert.equal(undone.kids[0].attrs.role, undefined);
  assert.equal(source.includes('class: \'egd-memo-talk'), false);
  assert.doesNotMatch(section, /<button|el\('button'/, 'a link, not a button');
});

test('turn gate and flag off in the draw: with codex.memoTalkUi not true nothing is read or made; a turn seen running is asked once when finished', () => {
  const gate = decl('memoByTalkDraw');
  assert.match(gate, /if \(codex\?\.memoTalkUi !== true \|\| !MemoByTalk \|\| !run\?\.runId \|\| BoardThread\.isBoardRoom\(activeThread\)\) return;/);
  assert.match(gate, /if \(run\.status !== 'completed' && run\.localHistory !== true\) \{ chat\.watch\(key\); return; \}/);
  assert.match(gate, /if \(chat\.due\(key\) && !chat\.receiptFor\(room, run\.answerId\)\)/);
  assert.match(decl('memoByTalkPlace'), /if \(codex\?\.memoTalkUi !== true \|\| !MemoByTalk \|\| !memoByTalkChat/);
  const field = new Function('MemoByTalk', 'state', `${decl('bridgeMemoByTalkField')}\nreturn bridgeMemoByTalkField;`);
  const read = (cap, codex) => field(MemoByTalk, { codex })({ capabilities: cap });
  assert.deepEqual(read({}, {}), {});
  assert.deepEqual(read({ memoByTalk: true }, {}), { memoTalkUi: true });
  assert.deepEqual(read({}, { memoTalkUi: true }), { memoTalkUi: false });
  // run the draw with fakes: seen running, then finished: one ask
  let asks = 0; const keys = [];
  const chat = { loadReceipts: () => {}, watch: k => keys.push(['watch', k]), due: k => !keys.some(x => x[0] === 'ask' && x[1] === k) && keys.some(x => x[0] === 'watch' && x[1] === k), ensure: k => { keys.push(['ask', k]); asks += 1; return Promise.resolve(); }, skip: k => keys.push(['skip', k]), entry: () => null, receiptFor: () => null };
  const run = status => ({ status, runId: 'r1', answerId: 'a1', conversationId: 'c1' });
  const thread = { room: 'dm1', messages: [{ role: 'user', text: '메모해줘' }, { role: 'assistant', runId: 'r1', text: '답' }] };
  const draw = new Function('MemoByTalk', 'BoardThread', 'ChatState', 'memoCards', 'memoByTalkController', 'memoByTalkLine', 'talkFxEnter', `let memoByTalkRedraw = null;\n${decl('memoByTalkDraw')}\nreturn memoByTalkDraw;`)(MemoByTalk, { isBoardRoom: () => false }, { localClientThreadId: t => t.room }, () => [], () => chat, () => null, null);
  draw({ memoTalkUi: false }, run('completed'), thread, null); assert.deepEqual(keys, []); // flag off: nothing
  draw({ memoTalkUi: true }, run('completed'), thread, null); assert.equal(asks, 0); // never seen running: not asked
  draw({ memoTalkUi: true }, run('running'), thread, null);
  draw({ memoTalkUi: true }, run('completed'), thread, null); assert.equal(asks, 1);
  draw({ memoTalkUi: true }, run('completed'), thread, null); assert.equal(asks, 1);
});

test('wiring: capability reaches the screen only through a guarded hook; draw and place hooks are single guarded lines; the section writes no card place, size or Board; no new paint', () => {
  assert.equal((source.match(/\.\.\.\(typeof bridgeMemoByTalkField === 'function' \? bridgeMemoByTalkField\(bridgeState\) : \{\}\),/g) || []).length, 2);
  assert.equal((source.match(/^ *if \(typeof memoByTalkDraw === 'function'\) memoByTalkDraw\(codex, run, activeThread, conversation, .*$/gm) || []).length, 1);
  assert.equal((source.match(/^ *if \(typeof memoByTalkPlace === 'function'\) memoByTalkPlace\(.*$/gm) || []).length, 1);
  assert.doesNotMatch(section, /applyPersistentEntityGeometry\(|style\.(left|top|width|height|transform)\s*=|setCanvasViewportTarget|zoomTarget\s*=[^=]|panTarget\s*=[^=]|addViewToBoard|removeViewFromBoard|focusCanvasCard\(|setActiveEntity\(|boardNotice/);
  assert.equal((decl('memoByTalkReveal').match(/setCanvasPanTarget/g) || []).length, 1);
  assert.equal((section.match(/setCanvasPanTarget/g) || []).length, 1, 'the one camera call is the link the person pressed');
  assert.equal(css.includes('MEMOBYTALK'), false, 'no new paint: the link is the ONTOLINK look');
  assert.match(css, /egd-codex-receipt-link/);
  assert.match(decl('memoByTalkSpawn'), /spawnMemoCard\(\{ id: memoId, point, target: null, text: memoText, keepFocus: true \}\)/);
  assert.match(decl('memoByTalkSpawn'), /revealPlacedCanvasCard\(root, placement, \{ kind: 'memo', \.\.\.\(chatCard \? \{ opener: chatCard \} : \{\}\) \}\)/);
  assert.match(decl('applyMemoByTalk'), /closeCanvasCard\(root\)/);
});

test('off identity (lane d883a8a6): outside this lane\'s marked section and hook lines the surface is the base (one allowed edit: spawnMemoCard accepts an id)', t => {
  const git = commit => { try { return execFileSync('git', ['show', `${commit}:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const base = git(BASE);
  if (!base) return t.skip('base commit not in this checkout');
  // After the merge the working tree also carries other lanes, so this lane's own commit is compared with the base (git show, never the working tree).
  const lane = git('d883a8a6');
  if (!lane) return t.skip('lane commit not in this checkout');
  const laneSection = lane.slice(lane.indexOf(BEGIN), lane.indexOf(END) + END.length);
  const mine = (lane.slice(0, lane.indexOf(BEGIN)) + lane.slice(lane.indexOf(END) + END.length)).split('\n').filter(line => !/memoByTalk|MemoByTalk/.test(line) || /^ *id: options\.id \|\| `memo-/.test(line));
  const have = new Set(mine);
  const gone = base.split('\n').filter(line => !have.has(line));
  assert.deepEqual(gone, ["        id: `memo-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,"], 'only the id line of spawnMemoCard changed (an id given by the caller wins)');
  const baseSet = new Set(base.split('\n'));
  const added = mine.filter(line => !baseSet.has(line));
  assert.deepEqual(added, ["        id: options.id || `memo-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,"]);
  assert.doesNotMatch(laneSection, /\u2014|\/Users\/|@[a-z0-9-]+\.(com|io|cloud)/);
  assert.doesNotMatch(section, /\u2014|\/Users\/|@[a-z0-9-]+\.(com|io|cloud)/);
});

// Lane MEMOFIX: the memo made by talk takes neither keyboard focus nor selection; the person's own 'new memo' is as before.
test('MEMOFIX focus: the talk-made memo is spawned with keepFocus (no activation, no focus call), the Chat input keeps or gets back focus, and only the stacking changes', () => {
  const spawn = decl('memoByTalkSpawn');
  assert.match(spawn, /keepFocus: true/);
  assert.match(spawn, /root\.style\.zIndex = String\(\+\+cardZ\)/);
  assert.match(spawn, /MemoByTalk\.memoTalkFocusLost\(\{ before: had, after: document\.activeElement, body: document\.body \}\)\) had\.focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(section, /focusCanvasCard\(|setActiveEntity\(|\.select\(\)|removeAllRanges|addRange/);
  // spawnMemoCard: the shell is activated unless restoring or keepFocus; the person's own new memo (dock) passes neither
  const memoSpawn = source.slice(source.indexOf('  function spawnMemoCard(options = {}) {'), source.indexOf('  function spawnMemoFromDock()'));
  assert.match(memoSpawn, /activate: !options\.restore && options\.keepFocus !== true,/);
  assert.equal((source.match(/keepFocus/g) || []).length, (section.match(/keepFocus/g) || []).length + 1, 'keepFocus is read in one place outside the section');
  const dock = source.slice(source.indexOf('  function spawnMemoFromDock()'), source.indexOf('  // ============ Settings Canvas Card'));
  assert.match(dock, /const root = spawnMemoCard\(\{ point, target \}\);\n    focusCanvasCard\(root\);\n    revealPlacedCanvasCard\(root, placement, \{ kind: 'memo' \}\);\n    root\.querySelector\('\.egd-memo-text'\)\?\.focus\(\);/, 'the hand-made memo still takes focus and selection');
  // the restore rule is pure
  const input = { isConnected: true, focus() {} };
  const body = { isConnected: true, focus() {} };
  assert.equal(MemoByTalk.memoTalkFocusLost({ before: input, after: body, body }), true);
  assert.equal(MemoByTalk.memoTalkFocusLost({ before: input, after: input, body }), false, 'still focused: nothing to do');
  assert.equal(MemoByTalk.memoTalkFocusLost({ before: body, after: body, body }), false, 'nothing had focus before');
  assert.equal(MemoByTalk.memoTalkFocusLost({ before: { ...input, isConnected: false }, after: body, body }), false, 'a removed element is not focused again');
  assert.equal(MemoByTalk.memoTalkFocusLost({ before: null, after: body, body }), false);
  assert.equal(MemoByTalk.memoTalkFocusLost({ before: { isConnected: true }, after: body, body }), false);
});

test('MEMOFIX focus, run through the real function: focus restored when lost; the memo comes to the front', () => {
  const w = world();
  const input = { isConnected: true, focused: 0, focus(o) { this.focused += 1; this.opts = o; } };
  const body = { isConnected: true };
  const doc = { activeElement: input, body, querySelectorAll: () => [w.chatNode, w.other, ...w.memos] };
  const run = (after) => {
    const names = ['SurfaceState', 'MemoByTalk', 'recordChatCard', 'MemoState', 'safeViewportWorldRect', 'persistentEntityGeometry', 'memoCards', 'revealPlacedCanvasCard', 'document', 'spawnMemoCard'];
    const deps = { SurfaceState, MemoByTalk, recordChatCard: () => w.chatNode, MemoState: { MEMO_FRAME: { folded: { width: 220, height: 120 } } }, safeViewportWorldRect: () => ({ left: 0, top: 0, right: 1000, bottom: 700 }),
      persistentEntityGeometry: n => ({ x: parseInt(n.style.left, 10), y: parseInt(n.style.top, 10), width: parseInt(n.style.width, 10), height: parseInt(n.style.height, 10) }), memoCards: () => w.memos,
      revealPlacedCanvasCard: () => {}, document: doc, spawnMemoCard: o => { w.calls.spawn.push(o); doc.activeElement = after; const r = node('egd-memo-card-9', { x: o.point.x, y: o.point.y, width: 220, height: 120 }); return r; } };
    const fn = new Function(...names, `let cardZ = 100;\n${decl('memoByTalkSpawn')}\nreturn memoByTalkSpawn;`)(...names.map(n => deps[n]));
    return fn('memo-r1', 'text');
  };
  const root = run(body);
  assert.equal(input.focused, 1); assert.deepEqual(input.opts, { preventScroll: true });
  assert.equal(root.style.zIndex, '101'); assert.equal(w.calls.spawn[0].keepFocus, true);
  const kept = run(input); assert.equal(input.focused, 1, 'focus kept: not touched again'); assert.ok(kept);
});

test('MEMOFIX off identity: lane commit vs base outside this lane\'s marked section and its hook lines (allowed: the id line and the activate line of spawnMemoCard)', t => {
  const lane = '2f2e8e60';
  const git = commit => { try { return execFileSync('git', ['show', `${commit}:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const base = git('23538942');
  if (!base) return t.skip('base commit not in this checkout');
  const laneSource = git(lane);
  if (!laneSource || !laneSource.includes('keepFocus: true')) return t.skip('lane commit not in this checkout');
  const strip = text => text.slice(0, text.indexOf(BEGIN)) + text.slice(text.indexOf(END) + END.length);
  const baseLines = strip(base).split('\n'), laneLines = strip(laneSource).split('\n');
  const laneSet = new Set(laneLines), baseSet = new Set(baseLines);
  assert.deepEqual(baseLines.filter(l => !laneSet.has(l)), ['      minWidth: frame.width, minHeight: frame.height, activate: !options.restore,']);
  assert.deepEqual(laneLines.filter(l => !baseSet.has(l)), ['      minWidth: frame.width, minHeight: frame.height, activate: !options.restore && options.keepFocus !== true,']);
});
