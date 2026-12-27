// Round n design ninth pass (lane GLIDE; philosophy V12, the desk is physical objects). Holds: (1) the V9-GLIDE CSS block is one marked
// block inside the look, before REVEAL, every selector under the root class and the class the surface writes; only left/top are added to
// what a card already eases, on the look's own time and curve; (2) the surface helper: on -> the class on the moving cards for that one
// move, taken off when the move ends, by the fallback timer, or on the next pointer press; reduced motion or look off -> no write at all;
// (3) only the explicit arranging actions call it, right before they write coordinates: a drag, a key nudge, opening or restoring a Desk
// or Board, a window resize, a new card and the camera do not; (4) outside the marked section and the three call lines the touched
// functions equal the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2ccedf6e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-GLIDE-BEGIN */', END = '/* EGD-DESIGN-V9-GLIDE-END */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */', REVEAL_END = '/* EGD-DESIGN-V9-REVEAL-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-GLIDE-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-GLIDE-JS-END\n';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const media = [...bare.matchAll(/@media\s*([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ query: m[1].trim(), body: m[2] }));
const plain = bare.replace(/@media\s*[^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
const rulesOf = text => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim().replace(/\s+/g, ' ') }));
const rules = rulesOf(plain), mediaRules = media.flatMap(m => rulesOf(m.body));
const jsFrom = js.indexOf(JS_BEGIN), jsTo = js.indexOf(JS_END);
const section = js.slice(jsFrom, jsTo + JS_END.length);
const outside = js.slice(0, jsFrom) + js.slice(jsTo + JS_END.length);
const cutOf = (text, start, endMark) => {
  const from = text.indexOf(start);
  assert.ok(from > 0, `found: ${start}`);
  const to = text.indexOf(endMark, from + start.length);
  assert.ok(to > from, `found end of: ${start}`);
  return text.slice(from, to);
};
const HOOKS = {
  arrange: "      if (typeof glideBegin === 'function') glideBegin(result.placements.map(item => document.getElementById(item.id)));\n",
  move: "        if (move && typeof glideBegin === 'function') glideBegin(items.map(item => document.getElementById(item.id)));\n",
  history: "      if (typeof glideBegin === 'function') glideBegin(result.rects.map(item => document.getElementById(item.id)).filter(node => node && !isCardFullscreen(node)));\n",
};
// The three places an explicit move is applied, by the text that starts and ends each one.
const SITES = {
  arrange: ['    const arrangeSelection = () => {', '    // --- [그룹으로 묶기]'],
  move: ['    const openPlacementDialog = ', '    registerEscapeLayer({ id: \'placement-menu\''],
  history: ['    const applyHistoryStep = (result, verb) => {', '    const readLiveRect = '],
};

// A card as the helper sees it: a class list, listeners, and a log of every write.
function card(name = 'egd-canvas-card', connected = true) {
  const n = { isConnected: connected, classes: new Set([name]), writes: [], listeners: new Map() };
  n.classList = { add: c => { n.writes.push(`add ${c}`); n.classes.add(c); }, remove: c => { n.writes.push(`remove ${c}`); n.classes.delete(c); }, contains: c => n.classes.has(c) };
  n.addEventListener = (type, fn) => { n.writes.push(`listen ${type}`); n.listeners.set(type, fn); };
  n.removeEventListener = (type, fn) => { if (n.listeners.get(type) === fn) n.listeners.delete(type); };
  n.fire = (type, propertyName, target = n) => n.listeners.get(type)?.({ type, propertyName, target, currentTarget: n });
  return n;
}
// A window with timers the test moves by hand, and the surface's own section text run inside it.
function world({ on = true, reduce = false, watch = true } = {}) {
  const w = { t: 0, on, reduce, timers: new Map(), next: 1, calls: [], listeners: new Map() };
  const window = {
    setTimeout: (fn, ms) => { const id = w.next++; w.calls.push(`timer ${ms}`); w.timers.set(id, { fn, at: w.t + ms }); return id; },
    clearTimeout: id => { w.timers.delete(id); },
    addEventListener: (type, fn, capture) => { w.calls.push(`listen ${type} ${capture}`); w.listeners.set(type, fn); },
    removeEventListener: (type, fn) => { if (w.listeners.get(type) === fn) w.listeners.delete(type); },
  };
  const make = new Function('window', 'designVirtualWatch', 'prefersReducedMotion', `${section}\n return { glideBegin, glideEnd, GLIDE_CLASS, GLIDE_HOLD_MS };`);
  Object.assign(w, make(window, watch ? { isOn: () => w.on } : null, () => w.reduce));
  w.pass = ms => { w.t += ms; for (const [id, timer] of [...w.timers]) if (timer.at <= w.t) { w.timers.delete(id); timer.fn(); } };
  return w;
}

test('v9 glide is one marked block inside the look, before REVEAL', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin && end < css.indexOf(LOOK_END));
  assert.equal(css.split(BEGIN).length, 2);
  assert.equal(css.split(END).length, 2);
  assert.ok(end < css.indexOf(REVEAL_BEGIN), 'before REVEAL');
  // The moving camera may keep left/top while suppressing paint transitions.
  const normal = css.replace(/\/\* EGD-FLAG-BEGIN EGDESK_PERF_ZOOM_COMPOSITE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_PERF_ZOOM_COMPOSITE \*\//g, '');
  assert.equal(normal.split('egd-glide').length - 1, block.split('egd-glide').length - 1, 'the class is styled nowhere else');
  assert.equal(normal.split('--egdv-glide-dur').length - 1, block.split('--egdv-glide-dur').length - 1);
});

test('every rule is under the look and the class the surface writes; only left/top are added, on the look\'s time and curve', () => {
  assert.equal(rules.length, 2);
  assert.equal(mediaRules.length, 0);
  for (const rule of [...rules, ...mediaRules]) {
    assert.ok(rule.selector.startsWith(':root.egd-design-virtual'), rule.selector);
    assert.ok(rule.selector.endsWith('.egd-canvas-card.egd-glide'), rule.selector);
  }
  const main = rules[0];
  assert.equal(main.selector, ':root.egd-design-virtual .egd-canvas-card.egd-glide');
  assert.match(main.body, /--egdv-glide-dur: calc\(var\(--egdv-dur\) \* 1\.25\);/);
  assert.match(css, /^\s*--egdv-dur: 190ms;$/m, 'the token it stretches: 190ms * 1.25 is about 240ms');
  assert.match(css, /^\s*--egdv-ease: cubic-bezier\(\.2, \.8, \.2, 1\);$/m, 'an ease-out curve');
  const props = main.body.match(/transition: ([^;]+);/)[1].split(',').map(part => part.trim());
  assert.deepEqual(props, ['left var(--egdv-glide-dur) var(--egdv-ease)', 'top var(--egdv-glide-dur) var(--egdv-ease)',
    'border-color var(--egdv-dur) var(--egdv-ease)', 'box-shadow var(--egdv-dur) var(--egdv-ease)', 'outline-color var(--egdv-dur) var(--egdv-ease)', 'transform 0.14s ease']);
  // What a card eases at rest in the look is kept as it is during the move.
  const rest = css.match(/:where\(:root\.egd-design-virtual\) \.egd-canvas-card \{[^}]*transition: ([^;]+);/)[1].split(',').map(part => part.trim());
  assert.deepEqual(props.slice(2), rest);
  assert.doesNotMatch(bare, /width|height|transform:|#[0-9a-f]{3,8}\b|rgb|\d+ms/i, 'no size, no camera, no raw colour or time');
  assert.doesNotMatch(bare, /egd-canvas-layer|egd-board-region|egd-canvas-viewport/, 'the canvas, the camera and Board regions are not eased');
});

test('reduced motion: the Desk setting and the system setting both hold the card still', () => {
  assert.deepEqual(rules[1], { selector: ':root.egd-design-virtual[data-egd-motion="reduce"] .egd-canvas-card.egd-glide', body: 'transition: none !important;' });
  // The system setting: the look keeps its one rule, which stops every transition of an egd- class; this block adds no second one.
  assert.equal(media.length, 0);
  const look = css.slice(css.indexOf(LOOK_BEGIN), css.indexOf(LOOK_END));
  assert.equal(look.split('@media (prefers-reduced-motion: reduce)').length - 1, 1);
  assert.match(look, /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/);
  const w = world({ reduce: true });
  const a = card();
  assert.equal(w.glideBegin([a]), false);
  assert.deepEqual(a.writes, []);
  assert.deepEqual(w.calls, []);
  assert.match(section, /if \(prefersReducedMotion\(\)\) return false;/);
  assert.match(js, /function prefersReducedMotion\(\) \{\n\s+try \{\n\s+return window\.document\?\.documentElement\?\.getAttribute\('data-egd-motion'\) === 'reduce'\n\s+\|\| window\.matchMedia\?\.\('\(prefers-reduced-motion: reduce\)'\)\?\.matches === true;/);
});

test('look off: no class, no timer, no listener', () => {
  for (const w of [world({ on: false }), world({ watch: false })]) {
    const a = card(), b = card();
    assert.equal(w.glideBegin([a, b]), false);
    assert.deepEqual([...a.writes, ...b.writes], []);
    assert.deepEqual(w.calls, []);
    assert.equal(w.timers.size, 0);
    assert.equal(w.listeners.size, 0);
  }
  const first = section.slice(section.indexOf('function glideBegin(nodes) {'));
  assert.match(first, /^function glideBegin\(nodes\) \{\n\s+try \{\n\s+if \(typeof designVirtualWatch === 'undefined' \|\| designVirtualWatch\?\.isOn\?\.\(\) !== true\) return false;\n\s+if \(prefersReducedMotion\(\)\) return false;/, 'the two checks come before anything else');
});

test('look on: the moving cards carry the class for that one move and lose it when the move ends', () => {
  const w = world();
  const a = card(), b = card(), region = card('egd-board-region'), gone = card('egd-canvas-card', false);
  assert.equal(w.glideBegin([a, b, region, gone, null, undefined]), true);
  assert.ok(a.classes.has('egd-glide') && b.classes.has('egd-glide'));
  assert.deepEqual(region.writes, [], 'only cards');
  assert.deepEqual(gone.writes, [], 'only cards in the page');
  assert.deepEqual(w.calls, [`timer ${w.GLIDE_HOLD_MS}`, 'listen pointerdown true']);
  assert.ok(w.GLIDE_HOLD_MS >= 300 && w.GLIDE_HOLD_MS <= 600, 'the fallback outlasts the 240ms move and is still short');
  // A paint transition of the card itself, or a move of something inside it, does not end the glide.
  a.fire('transitionend', 'box-shadow');
  a.fire('transitionend', 'left', {});
  assert.ok(a.classes.has('egd-glide'));
  a.fire('transitionend', 'left');
  assert.equal(a.classes.has('egd-glide'), false);
  assert.equal(a.listeners.size, 0);
  assert.ok(b.classes.has('egd-glide'), 'the other card is still on its way');
  assert.equal(w.timers.size, 1);
  b.fire('transitionend', 'top');
  assert.equal(b.classes.has('egd-glide'), false);
  assert.equal(w.timers.size, 0, 'the last card to arrive clears the timer');
  assert.equal(w.listeners.size, 0, 'and the pointer listener');
});

test('the fallback timer and the next pointer press both end it; a second action restarts one timer', () => {
  const w = world();
  const a = card(), b = card();
  w.glideBegin([a]);
  w.pass(100);
  w.glideBegin([a, b]);
  assert.equal(w.timers.size, 1, 'one timer');
  assert.equal(a.writes.filter(x => x === 'add egd-glide').length, 1);
  w.pass(w.GLIDE_HOLD_MS - 1);
  assert.ok(a.classes.has('egd-glide') && b.classes.has('egd-glide'));
  w.pass(1);
  assert.equal(a.classes.has('egd-glide') || b.classes.has('egd-glide'), false);
  assert.equal(w.timers.size + w.listeners.size + a.listeners.size + b.listeners.size, 0);
  // A drag that starts while cards are still on their way: the press takes the class off before any coordinate of the drag is written.
  w.glideBegin([a, b]);
  w.listeners.get('pointerdown')({ type: 'pointerdown' });
  assert.equal(a.classes.has('egd-glide') || b.classes.has('egd-glide'), false);
  assert.equal(w.timers.size + w.listeners.size, 0);
  // A card with nothing to travel (same place) gets no transitionend: the timer takes its class off.
  const still = card();
  w.glideBegin([still]);
  w.pass(w.GLIDE_HOLD_MS);
  assert.equal(still.classes.has('egd-glide'), false);
  // Nothing to move: nothing is started.
  const calls = w.calls.length;
  assert.equal(w.glideBegin([]), false);
  assert.equal(w.glideBegin(null), false);
  assert.equal(w.calls.length, calls);
});

test('only the explicit arranging actions call it, each right before it writes the coordinates', () => {
  assert.ok(jsFrom > 0 && jsTo > jsFrom);
  assert.equal(js.split(JS_BEGIN).length, 2);
  const lines = outside.split('\n').filter(line => /glideBegin|glideEnd|glideDone|glideRelease|egd-glide|GLIDE_/.test(line));
  assert.deepEqual(lines.map(line => line + '\n').sort(), Object.values(HOOKS).sort(), 'three call lines, nothing else outside the section');
  assert.equal(outside.includes('egd-glide'), false, 'nobody else writes the class');
  for (const [name, [start, endMark]] of Object.entries(SITES)) {
    const body = cutOf(js, start, endMark);
    assert.equal(body.split(HOOKS[name]).length, 2, `${name}: one call`);
    const rest = body.slice(body.indexOf(HOOKS[name]) + HOOKS[name].length);
    assert.match(rest, /^\s+for \(const item of (items|result\.placements|result\.rects)\) \{\n\s+const node = document\.getElementById\(item\.id\);\n[^\n]*\n\s+applyPersistentEntityGeometry\(node, /, `${name}: the write follows the call`);
  }
  // '겹침 없이 정리' in the placement menu is that action; '그룹으로 묶기' and '그룹 해제' change no coordinate, so nothing moves and nothing is marked.
  assert.match(js, /'placement-arrange', arrangeSelection\) : null,/);
  const groups = cutOf(js, '    const saveGroupEdit = (before, result, label) => {', '    const openGroupEditor = ');
  assert.doesNotMatch(groups, /applyPersistentEntityGeometry|glide/);
  // The size dialog changes width/height: only the move mode glides.
  assert.match(HOOKS.move, /^\s+if \(move && /);
});

test('a drag, a key nudge, a restored Desk or Board, a window resize, a new card and the camera never glide', () => {
  const quiet = {
    'the drag gesture': ['    const applyGestureSnap = () => {', '    // --- undo / redo'],
    'opening a saved Board': ['  function openBoardSnapshot(snapshot, options = {}) {', '\n  function '],
    'a new card': ['  function resolveCanvasCardPlacement(kind, options = {}) {', '  // Cycle 12 (EGDeskWorkPlacement.sys.mjs).'],
    'a card beside its opener': ['  function resolveBesideOpenerPlacement(kind, opener, options = {}) {', '  function resolveCanvasCardPlacement('],
    'the one writer of coordinates': ['  function applyPersistentEntityGeometry(entity, geometry = {}) {', '\n  function '],
  };
  for (const [name, [start, endMark]] of Object.entries(quiet)) assert.doesNotMatch(cutOf(js, start, endMark), /glide/i, name);
  // Every other line that writes a card's place (restore, load, resize, layout passes) is outside the three sites, and no line outside them names the helper.
  const calls = outside.split('\n').filter(line => line.includes('glideBegin('));
  assert.equal(calls.length, 3);
  for (const line of outside.split('\n')) if (/addEventListener\('resize'|\bonresize\b|restoreDesk|loadDesk|setCanvasViewportTarget\(/.test(line)) assert.doesNotMatch(line, /glide/i);
  // The section itself reads no coordinate, moves nothing and never touches the camera or the saved state.
  const code = section.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /style\.|applyPersistentEntityGeometry|state\.|setCanvasViewportTarget|markAgendaDirty|schedule|arrangeGap|ArrangeGap|localStorage|fetch\(/);
  assert.match(code, /window\.setTimeout\(glideEnd, GLIDE_HOLD_MS\)/);
  assert.equal(code.split('setTimeout').length, 2, 'one timer, the window\'s own');
  // The CSS eases left/top only on a card that carries the class: without it a card's place has no transition in the look.
  const rest = css.match(/:where\(:root\.egd-design-virtual\) \.egd-canvas-card \{[^}]*\}/)[0];
  assert.doesNotMatch(rest, /\b(left|top|all)\b/);
});

test('off-identity: without the section and the three call lines the touched functions equal the base commit', t => {
  const baseJs = gitFile(BASE_COMMIT, JS_REL), baseCss = gitFile(BASE_COMMIT, CSS_REL);
  if (baseJs == null || baseCss == null) return t.skip('the base commit is not in this checkout');
  assert.equal(baseJs.includes('glideBegin') || baseCss.includes('egd-glide'), false, 'the base has none of it');
  // Physics queues relation painting after group frames on arrange, history and keyboard moves.
  const physics = "      if (typeof deskPhysicsScheduleRelations === 'function') deskPhysicsScheduleRelations(); // EGDESK_DESK_OBJECT_PHYSICS (default off)\n";
  const withoutPhysics = body => {
    assert.ok(body.includes('      scheduleGroupFrames();\n' + physics));
    return body.replace(physics, '');
  };
  for (const [name, [start, endMark]] of Object.entries(SITES)) {
    // bc1148374: a notice that only says nothing had to move leaves by itself. That one call is put back to the base call (asserted present).
    const DONE = "boardDoneNotice('선택한 창은 이미 겹침 없이 놓여 있습니다.');", raw = cutOf(js, start, endMark).replace(HOOKS[name], '');
    assert.equal(raw.includes(DONE), name === 'arrange', name);
    const body = raw.replace(DONE, DONE.replace('boardDoneNotice', 'boardNotice'));
    const normalized = name === 'move'
      ? body.replace(
        "move ? '캔버스 px. 입력한 값 그대로 놓고, 그룹이면 함께 움직입니다.' : '캔버스 px. 카드의 최소 크기보다 작게는 줄지 않습니다.');",
        "move ? 'Canvas px. 입력한 값 그대로 놓고, 그룹이면 함께 움직입니다.' : 'Canvas px. 창의 최소 크기보다 작게는 줄지 않습니다.');",
      )
      : withoutPhysics(body);
    assert.equal(normalized, cutOf(baseJs, start, endMark), name);
  }
  // applyPersistentEntityGeometry is not this lane's, but its z-index write was changed on purpose after the base commit: 05a13bdb ("prevent
  // z-index:0 overwrite on restored memos"; the `zIndex > 0` guard is also pinned by egdesk-canvas-hardening-ime-multiboard.test.mjs) writes only
  // a positive z-index, and de4c659a ("preserve positive zIndex round-trip") then writes the saved number as it is, without a floor.
  // The function is still compared with the base byte for byte: that one block is put back to the base block first (asserted present),
  // the same way as the physics line above. Any other change to the function still fails here.
  const ZINDEX_GUARDED = "    if (Number.isFinite(geometry.zIndex) && geometry.zIndex > 0) {\n      const z = Math.round(geometry.zIndex);\n      entity.style.zIndex = String(z);\n      cardZ = Math.max(cardZ, z);\n    }\n";
  const ZINDEX_BASE = "    if (Number.isFinite(geometry.zIndex)) {\n      entity.style.zIndex = String(Math.round(geometry.zIndex));\n      cardZ = Math.max(cardZ, Math.round(geometry.zIndex));\n    }\n";
  const withBaseZIndex = body => {
    assert.ok(body.includes(ZINDEX_GUARDED), 'the z-index write is the guarded one (05a13bdb, de4c659a)');
    return body.replace(ZINDEX_GUARDED, ZINDEX_BASE);
  };
  // applyGestureSnap's range also carries two edits of this round's P3 marquee lane (52a0a9a9, merged as 3dcbbdb8; its brief: cards picked by the
  // marquee carry on into a real multi-selection, moved as a group): the seeds of a move are the selected cards (moveSeeds), and a pending
  // observer record is applied once before the gesture ends. Both are put back to the base text by their exact text (asserted present); the
  // rest of the range stays the base's, byte for byte.
  const GESTURE_SEEDS = "      const moveSeeds = mode === 'move'\n        ? (canvasMarquee?.resolveMoveSeedIds\n          ? canvasMarquee.resolveMoveSeedIds(card, selectedCards().map(node => node.id))\n          : (card.classList?.contains?.('egd-entity-selected') ? Array.from(new Set([card.id, ...selectedCards().map(node => node.id)])) : [card.id]))\n        : [card.id];\n      const memberIds = mode === 'move' ? CanvasLayout.expandCanvasGroupSelection(state.canvasGroups, moveSeeds) : [card.id];\n";
  const GESTURE_SEEDS_BASE = "      const memberIds = mode === 'move' ? CanvasLayout.expandCanvasGroupSelection(state.canvasGroups, [card.id]) : [card.id];\n";
  const GESTURE_FLUSH = "      if (gestureObserver.takeRecords?.().length) applyGestureSnap();\n";
  const withBaseGesture = body => {
    assert.ok(body.includes(GESTURE_SEEDS) && body.includes(GESTURE_FLUSH), 'the marquee lane edits of the gesture are there (52a0a9a9)');
    return body.replace(GESTURE_SEEDS, GESTURE_SEEDS_BASE).replace(GESTURE_FLUSH, '');
  };
  // applyGestureSnap's range also carries this round's P1 card chrome layer lane (merged as e69f850b; on by default, =off keeps the base path):
  // a press on the chrome layer's drag handle or resize grip starts the gesture for that card, and while the layer is on the in-card header
  // no longer starts a move. Both edits are put back to the base text by their exact text (asserted present); the rest stays the base's, byte for byte.
  const CHROME_PICK = "      const chromeHit = typeof cardChromeLayerOn === 'function' && cardChromeLayerOn()\n        ? (typeof cardChromeLayerModule !== 'undefined' ? cardChromeLayerModule : null)?.resolveCardFromChromeTarget?.(ev.target, document)\n        : null;\n      const card = chromeHit?.card || cardOf(ev.target);\n      if (!card?.id || isCardFullscreen(card)) return;\n      if (chromeHit) {\n        if (chromeHit.isResize) {\n          if (state.panModifier) return;\n          let edges = null;\n          try { edges = JSON.parse(chromeHit.resizeHit?.dataset?.edges || 'null'); } catch {}\n          if (edges && typeof edges === 'object') beginGesture(card, 'resize', { edges, free: ev.altKey });\n          return;\n        }\n        if (chromeHit.isDragHandle) {\n          if (shiftSelect) {\n            shiftPick = { card, pointerId: ev.pointerId, ids: selectedCards().map(node => node.id),\n              activeId: state.activeEntityId || null, pressed: CanvasLayout.expandCanvasGroupSelection(state.canvasGroups, [card.id]),\n              x: ev.clientX, y: ev.clientY };\n            ev.preventDefault();\n            return;\n          }\n          if (!state.panModifier) beginGesture(card, 'move', { free: ev.altKey });\n        }\n        return;\n      }\n";
  const CHROME_PICK_BASE = "      const card = cardOf(ev.target);\n      if (!card?.id || isCardFullscreen(card)) return;\n";
  const CHROME_HEADER = "        if (typeof cardChromeLayerOn === 'function' && cardChromeLayerOn()) return; // Lane P1 (임시 이름): move starts only on Layer 2 chrome handle\n";
  // This round's P1F-a lane (6907fab0) then hands the press event to the chrome layer's lookup, so the drag handle is judged by where the
  // press lands as well as by its target. That one statement is put back to the P1 text by its exact text (asserted present once, and the
  // P1 text absent) before the P1 edits above are checked and put back; the rest stays the base's, byte for byte.
  const CHROME_HIT_P1FA = "      const chromeHit = typeof cardChromeLayerOn === 'function' && cardChromeLayerOn()\n        ? (typeof cardChromeLayerModule !== 'undefined' ? cardChromeLayerModule : null)?.resolveCardFromChromeTarget?.(ev.target, document, ev)\n        : null;\n"; // 임시 이름
  const CHROME_HIT_P1 = "      const chromeHit = typeof cardChromeLayerOn === 'function' && cardChromeLayerOn()\n        ? (typeof cardChromeLayerModule !== 'undefined' ? cardChromeLayerModule : null)?.resolveCardFromChromeTarget?.(ev.target, document)\n        : null;\n"; // 임시 이름
  const withP1ChromeHit = body => { // 임시 이름
    assert.ok(body.split(CHROME_HIT_P1FA).length === 2 && !body.includes(CHROME_HIT_P1), 'the P1F-a edit of the chrome pick is there, once (6907fab0)');
    return body.replace(CHROME_HIT_P1FA, CHROME_HIT_P1);
  };
  const withBaseChrome = body => {
    assert.ok(body.split(CHROME_PICK).length === 2 && body.split(CHROME_HEADER).length === 2, 'the chrome layer lane edits of the gesture are there, once each (e69f850b)');
    return body.replace(CHROME_PICK, CHROME_PICK_BASE).replace(CHROME_HEADER, '');
  };
  // applyGestureSnap's range also carries this round's A11Y lane (임시 이름): the window-header key guard takes the Layer 2 move grip as well
  // (MOVE_KEY_TARGET_SELECTOR is the header selector plus the grip). Put back to the base text by its exact text (asserted present, once);
  // the rest of the range stays the base's, byte for byte.
  const A11Y_KEY_TARGET = "      if (ev.defaultPrevented || !header?.matches?.(MOVE_KEY_TARGET_SELECTOR)) return;\n";
  const A11Y_KEY_TARGET_BASE = "      if (ev.defaultPrevented || !header?.matches?.(HEADER_SELECTOR)) return;\n";
  const withBaseA11y = body => {
    assert.ok(body.split(A11Y_KEY_TARGET).length === 2, 'the A11Y lane edit of the key guard is there, once');
    return body.replace(A11Y_KEY_TARGET, A11Y_KEY_TARGET_BASE);
  };
  // applyGestureSnap's range also carries this round's KBRESIZE lane (임시 이름, default off): a single flag-gated hook before the
  // window-header move action. Put back to the base text by its exact text (asserted present, once); the rest stays the base's, byte for byte.
  const KBRESIZE_KEY_HOOK = "      if (typeof handleCardChromeKbResizeKey === 'function' && handleCardChromeKbResizeKey(ev, header, card, keyStatus) === true) return; // 임시 이름 (Lane KBRESIZE, default off)\n"; // 임시 이름
  const withBaseKbResize = body => { // 임시 이름
    assert.ok(body.split(KBRESIZE_KEY_HOOK).length === 2, 'the KBRESIZE lane edit of the key guard is there, once');
    return body.replace(KBRESIZE_KEY_HOOK, '');
  };
  // applyGestureSnap's range also carries round 20261220 lane/bar edits (5395c78b8, 3706401b3): Option 1 visible title handoff,
  // press-only z-index snap guard (hasMoved), pointercancel cancel path, and dragSnap willInterceptDrop pre-commit cancel.
  // Each exact string is asserted present once (and replaced base text absent where swapped); the rest stays byte-identical.
  const BAR_HAS_MOVED_GUARD = "      // 임시 이름: 누르기 직후 포커스 z-index 변경만으로 스냅·Undo 가 발생하지 않게 실제 좌표/크기 변화를 먼저 확인한다.\n"
    + "      if (g.mode === 'move' && !g.hasMoved) {\n"
    + "        const moved = Math.abs(raw.x - g.start.x) > 0.01\n"
    + "          || Math.abs(raw.y - g.start.y) > 0.01\n"
    + "          || Math.abs(raw.width - g.start.width) > 0.01\n"
    + "          || Math.abs(raw.height - g.start.height) > 0.01;\n"
    + "        if (!moved) {\n"
    + "          gestureObserver.takeRecords();\n"
    + "          return;\n"
    + "        }\n"
    + "        g.hasMoved = true;\n"
    + "      }\n";
  const BAR_HAS_MOVED_FIELD = "        card, mode, edges, free, start, members, applying: false, hasMoved: false, minSize: minCardSize(card),\n";
  const BAR_HAS_MOVED_FIELD_BASE = "        card, mode, edges, free, start, members, applying: false, minSize: minCardSize(card),\n";
  const BAR_END_CANCEL_INTERCEPT = "      const cancelled = ev?.type === 'pointercancel';\n"
    + "      if (cancelled || (g.mode === 'move' && ev && ev.type !== 'blur' && state.dragSnap?.willInterceptDrop?.(ev))) {\n"
    + "        gestureObserver.takeRecords?.();\n"
    + "        gesture = null;\n"
    + "        gestureObserver.disconnect();\n"
    + "        if (cancelled) {\n"
    + "          try { g.card?._egdCancelDrag?.(); } catch {}\n"
    + "        }\n"
    + "        for (const { node, start } of [{ node: g.card, start: g.start }, ...g.members, ...(g.shapeRide?.shapes || [])]) {\n"
    + "          if (!node?.isConnected || !start) continue;\n"
    + "          const { x, y, width, height } = start;\n"
    + "          applyPersistentEntityGeometry(node, g.mode === 'resize' ? { x, y, width, height } : { x, y });\n"
    + "        }\n"
    + "        g.step.cancel();\n"
    + "        fadeGuides();\n"
    + "        scheduleGroupFrames();\n"
    + "        return;\n"
    + "      }\n";
  const BAR_OPT1_HEADER = "        const chromeOn = typeof cardChromeLayerOn === 'function' && cardChromeLayerOn();\n"
    + "        const opt1Title = chromeOn && Boolean((typeof cardChromeLayerModule !== 'undefined' ? cardChromeLayerModule : null)?.isOption1VisibleTitleTarget?.(ev.target, document));\n"
    + "        if (chromeOn && !opt1Title) return; // Lane P1 (임시 이름): move starts only on Layer 2 chrome handle (or Option 1 visible title)\n";
  const BAR_ALT_GUARD = "      if (gesture.mode === 'move' && !gesture.hasMoved) return;\n";
  const BAR_POINTERCANCEL_REG = "    const onPointerCancelGesture = ev => endGesture(ev);\n"
    + "    for (const type of ['pointerup', 'mouseup']) window.addEventListener(type, endGesture, true);\n"
    + "    window.addEventListener('pointercancel', onPointerCancelGesture, true);\n";
  const BAR_POINTERCANCEL_REG_BASE = "    for (const type of ['pointerup', 'pointercancel', 'mouseup']) window.addEventListener(type, endGesture, true);\n";
  const withBaseBar = body => {
    // Removing a permitted block must not mask moving it across a state transition.
    assert.ok(body.includes("      const raw = rectOf(g.card);\n      if (!raw) return;\n" + BAR_HAS_MOVED_GUARD));
    assert.ok(body.includes("      gesture = {\n" + BAR_HAS_MOVED_FIELD));
    assert.ok(body.includes("    const endGesture = ev => {\n      const g = gesture;\n      if (!g) return;\n" + BAR_END_CANCEL_INTERCEPT));
    assert.ok(body.includes("      if (header && card.contains(header)) {\n" + BAR_OPT1_HEADER));
    assert.ok(body.includes("      gesture.free = ev.type === 'keydown';\n" + BAR_ALT_GUARD));
    assert.ok(body.includes("    window.addEventListener('keyup', onAltKey, true);\n" + BAR_POINTERCANCEL_REG));
    assert.ok(body.split(BAR_HAS_MOVED_GUARD).length === 2, 'the bar hasMoved snap guard is there, once (3706401b3)');
    assert.ok(body.split(BAR_HAS_MOVED_FIELD).length === 2 && !body.includes(BAR_HAS_MOVED_FIELD_BASE), 'the bar hasMoved field is there, once (3706401b3)');
    assert.ok(body.split(BAR_END_CANCEL_INTERCEPT).length === 2, 'the bar pointercancel/willInterceptDrop guard is there, once (3706401b3)');
    assert.ok(body.split(BAR_OPT1_HEADER).length === 2 && !body.includes(CHROME_HEADER), 'the bar Option 1 visible title guard is there, once (5395c78b8)');
    assert.ok(body.split(BAR_ALT_GUARD).length === 2, 'the bar Alt hasMoved guard is there, once (3706401b3)');
    assert.ok(body.split(BAR_POINTERCANCEL_REG).length === 2 && !body.includes(BAR_POINTERCANCEL_REG_BASE), 'the bar pointercancel listener split is there, once (3706401b3)');
    return body
      .replace(BAR_HAS_MOVED_GUARD, '')
      .replace(BAR_HAS_MOVED_FIELD, BAR_HAS_MOVED_FIELD_BASE)
      .replace(BAR_END_CANCEL_INTERCEPT, '')
      .replace(BAR_OPT1_HEADER, CHROME_HEADER)
      .replace(BAR_ALT_GUARD, '')
      .replace(BAR_POINTERCANCEL_REG, BAR_POINTERCANCEL_REG_BASE);
  };
  // applyGestureSnap's range also carries round 20261223 (ba9eaf2b6): a card moved with the mouse takes the focus without the ring of the keys.
  // Put back to the base text by its exact text (asserted present, once); the rest stays the base's, byte for byte.
  const MOUSE_FOCUS = "      if (recorded && ev && ev.type !== 'blur') focusViewBar(g.card, { focusVisible: false });\n";
  const MOUSE_FOCUS_BASE = "      if (recorded && ev && ev.type !== 'blur') focusViewBar(g.card);\n";
  const withBaseMouseFocus = body => {
    assert.ok(body.split(MOUSE_FOCUS).length === 2 && !body.includes(MOUSE_FOCUS_BASE), 'the focus without a ring after a mouse move is there, once (ba9eaf2b6)');
    return body.replace(MOUSE_FOCUS, MOUSE_FOCUS_BASE);
  };
  // applyGestureSnap's range also carries round 20261224 (f77638ede): Shift+F10 or the menu key opens the menu of the chosen card's bar, the
  // keyboard way to '대화에 첨부'. Taken out by its exact text at its exact place (asserted present, once); the rest stays the base's, byte for byte.
  const MENU_KEY = "      // The menu of a card's bar from the keyboard, as a right click opens it: for the bar in focus, or for the chosen card while nothing else is.\n"
    + "      if (!ev.defaultPrevented && (ev.key === 'ContextMenu' || (ev.key === 'F10' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey))) {\n"
    + "        const chosen = header?.matches?.(MOVE_KEY_TARGET_SELECTOR) ? cardOf(header)\n"
    + "          : header === document.documentElement || header === document.body ? document.getElementById(state.activeEntityId || '') : null;\n"
    + "        if (chosen?.classList.contains('egd-canvas-card') && chosen.parentNode === layer && !isCardFullscreen(chosen)) {\n"
    + "          ev.preventDefault(); ev.stopPropagation();\n"
    + "          const box = chosen.getBoundingClientRect();\n"
    + "          openPlacementMenu(box.left + 24, box.top + 32, chosen);\n"
    + "          return;\n"
    + "        }\n"
    + "      }\n";
  const withBaseMenuKey = body => {
    assert.ok(body.split(MENU_KEY).length === 2 && body.includes('      const header = ev.target;\n' + MENU_KEY + A11Y_KEY_TARGET), 'the menu key of a card bar is there, once (f77638ede)');
    return body.replace(MENU_KEY, '');
  };
  // applyGestureSnap's range also carries round 20261224 (93a9c1b7e): cards picked with Shift+Space are told to the ⌫ key as picked.
  // Taken out by its exact text at its exact place (asserted present, once); the rest stays the base's, byte for byte.
  const PICKED_BY_KEY = "        pickedByKey([...document.querySelectorAll('.egd-entity-selected')]);\n";
  const withBasePickedByKey = body => {
    assert.ok(body.split(PICKED_BY_KEY).length === 2 && body.includes("document.getElementById(next.activeId));\n" + PICKED_BY_KEY + "        const picked = "), 'the picked cards are told to the delete key, once (93a9c1b7e)');
    return body.replace(PICKED_BY_KEY, '');
  };
  for (const [start, endMark] of [['  function applyPersistentEntityGeometry(entity, geometry = {}) {', '\n  function '], ['  function prefersReducedMotion() {', '\n  function '],
    ['    const applyGestureSnap = () => {', '    // --- undo / redo']]) {
    const body = cutOf(js, start, endMark);
    const normalized = start.includes('applyGestureSnap') ? withBaseKbResize(withBaseA11y(withBaseChrome(withP1ChromeHit(withBaseGesture(withoutPhysics(withBaseBar(withBaseMouseFocus(withBaseMenuKey(withBasePickedByKey(body)))))))))) : start.includes('applyPersistentEntityGeometry') ? withBaseZIndex(body) : body;
    assert.equal(normalized, cutOf(baseJs, start, endMark), start);
  }
  // The section stands alone on its own lines: taking it out leaves the lines around it as they were.
  assert.ok(js.slice(0, jsFrom).endsWith('\n'));
  assert.ok(baseJs.includes(js.slice(jsTo + JS_END.length, jsTo + JS_END.length + 200)), 'the text after the section is the base text');
  // CSS: the REVEAL block and the card's rest rule are the base's.
  const reveal = text => text.slice(text.indexOf(REVEAL_BEGIN), text.indexOf(REVEAL_END));
  assert.equal(reveal(css), reveal(baseCss));
  assert.ok(css.slice(end + END.length).startsWith('\n\n' + REVEAL_BEGIN) || css.indexOf(REVEAL_BEGIN) > end);
  const restRule = /:where\(:root\.egd-design-virtual\) \.egd-canvas-card \{[^}]*\}/;
  assert.equal(css.match(restRule)[0], baseCss.match(restRule)[0]);
});

test('added lines: no em dash, no home path', () => {
  for (const text of [block, section, ...Object.values(HOOKS)]) {
    assert.doesNotMatch(text, /\u2014/);
    assert.doesNotMatch(text, /\/Users\//);
  }
});
