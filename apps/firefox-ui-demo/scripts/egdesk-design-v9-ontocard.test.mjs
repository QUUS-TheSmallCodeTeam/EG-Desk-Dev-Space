// Round n design ninth pass (lane ONTOCARD; philosophy P1, P2, P5, P7). Holds: (1) the V9-ONTOCARD CSS block is one marked block,
// after TITLEDUP and right before the end of the look, every selector under the root class and the ontology window; (2) what
// rests is opacity only and facts are never faded; motion only without 'reduce motion'; (3) the machine words that are said in a
// person's words, and the names that are left alone; (4) the open marks are written once per opening; (5) look off: no read, no
// write, and outside the marked ranges the lane's commit equals the base commit (the ontology window's own module is untouched).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as O from '../overlay/resources/EGDeskOntoCard.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'ab57e879', LANE_COMMIT = '3beea35f';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const ZONE_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs', MOD_REL = 'overlay/resources/EGDeskOntoCard.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL), zone = read(ZONE_REL), mod = read(MOD_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-ONTOCARD-BEGIN */', END = '/* EGD-DESIGN-V9-ONTOCARD-END */';
const PREV_END = '/* EGD-DESIGN-V9-TITLEDUP-END */';
const JS_BEGIN = '  // EGD-DESIGN-V9-ONTOCARD-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-ONTOCARD-JS-END\n';
const CALL = "\n    // V9-ONTOCARD: with the look on, the ontology window that is being drawn is gone over once it is drawn. Look off: a read, no write.\n    if (typeof syncOntoCards === 'function') syncOntoCards();";
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
// Style rules of the block (the two keyframes' inner 'from' steps are not selectors).
const flat = bare.replace(/@keyframes [\w-]+ \{ from \{[^{}]*\} \}/g, '').replace(/@media [^{]+\{/g, '');
const rules = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim() }));
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;

// A node as the rule sees it, with a log of every write.
function node(over = {}) {
  const n = { attrs: new Map(Object.entries(over.attrs ?? {})), writes: [], dataset: over.dataset ?? {}, style: {}, found: over.found ?? {}, _text: over.text ?? '' };
  Object.defineProperty(n, 'textContent', { get: () => n._text, set: v => { n.writes.push('text'); n._text = String(v); } });
  n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null);
  n.setAttribute = (k, v) => { n.writes.push(`set ${k}`); n.attrs.set(k, String(v)); };
  n.querySelectorAll = s => n.found[s] ?? [];
  n.querySelector = s => (n.found[s] ?? [])[0] ?? null;
  return n;
}
const GRAPH = () => ({
  nodes: [{ id: 'server', label: '회사 서버' }, { id: 'nas-box' }, { id: 'place:b1', label: '서버 구매 Board' }, { id: 'place:b2' }, { id: 'memo', label: 'memo' }],
  snapshots: [{ id: 'doc-1', snapshotId: 'company-server@present', rootRef: 'present.server' }],
  occurrences: [{ refId: 'present.server', conceptId: 'server' }, { refId: 'present.nas', conceptId: 'nas-box' }, { refId: 'present.rack', conceptId: 'rack', label: '랙' }],
  edges: [{ source: 'server', target: 'place:b2', relation: 'discussed_at' }],
  membrainLog: [{ kind: 'change', subjectId: 'server', changes: [{ collection: 'occurrences', before: { conceptId: 'nas-box' }, after: { conceptId: 'server' } }] }],
});
function windowCard({ selectedRef = 'present.server', logOpen = false, graph = GRAPH() } = {}) {
  const box = (text, dataset) => node({ dataset, found: { '.egd-ontology-v2-label': [node({ text })] } });
  const boxes = [box('회사 서버', { conceptId: 'server', refId: 'present.server' }), box('Nas Box', { conceptId: 'nas-box', refId: 'present.nas' }), box('랙', { conceptId: 'rack', refId: 'present.rack' })];
  const rowTexts = ['nas-box → 회사 서버', '2건 · place:b2', '새로: nas-box, 랙'].map(text => node({ text }));
  const map = node(), rows = logOpen ? [node()] : [];
  const empty = node({ text: O.ONTO_CARD_TEXT.emptyPhase }), emptyGroup = node({ attrs: { 'aria-label': '미래 시점에는 기록이 없습니다' } });
  const mini = node({ attrs: { 'aria-label': '현재 개념 분포 미니맵' } });
  const miniTitle = node({ text: 'Nas Box 주변', attrs: { title: 'Nas Box 주변' } });
  const stage = node({ attrs: { 'aria-label': O.ONTO_CARD_TEXT.mapLabel }, found: {
    '.egd-ontology-empty, .egd-ontology-v2-empty-state-title': [empty], '.egd-ontology-v2-empty-state, .egd-ontology-minimap': [emptyGroup, mini],
    '.egd-ontology-v2-box': boxes, '.egd-ontology-v2-breadcrumb': [node({ dataset: { refId: 'present.nas' }, found: { '.egd-ontology-v2-breadcrumb-label': [node({ text: '← Nas Box' })] } })],
    '.egd-ontology-minimap-context-title': [miniTitle],
    '.egd-ontology-window-log-row > span, .egd-ontology-window-log-place, .egd-ontology-agent-record > span:last-child': rowTexts,
    '.egd-ontology-svg': [map], '.egd-ontology-window-log-list': rows,
  } });
  const card = node({ found: { '.egd-ontology-stage': [stage] } });
  card._ontologyState = { selectedRefId: selectedRef, selectedConceptId: 'nas-box' }; card._ontologyGraph = graph;
  return { card, stage, boxes, rowTexts, map, rows, empty, emptyGroup, mini, miniTitle };
}
const everyNode = w => [w.card, w.stage, w.map, w.empty, w.emptyGroup, w.mini, w.miniTitle, ...w.rows, ...w.rowTexts, ...w.boxes, ...w.boxes.map(b => b.found['.egd-ontology-v2-label'][0])];

test('v9 ontocard is one marked block, after TITLEDUP and right before the end of the look', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-ONTOCARD').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(PREV_END));
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(V9, '').trim(), '', 'only v9 blocks between TITLEDUP and this one');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(css.indexOf(LOOK_END), css.lastIndexOf(LOOK_END));
});

test('rule scope: every selector is under the root class and inside the ontology window', () => {
  assert.ok(rules.length >= 15); assert.ok(readCssRules(block).length >= 1);
  for (const { selector } of rules) {
    assert.match(selector, /^:root\.egd-design-virtual(?::not\(\[data-egd-motion="reduce"\]\))? \.egd-ontology-card[ :]/, selector);
    assert.equal(selector.split(':root').length - 1, 1, selector);
    assert.doesNotMatch(selector, /,\s*(?![^()]*\))/, `one selector, lists only inside :is(): ${selector}`);
    assert.doesNotMatch(selector, /egd-chat|egd-codex|egd-memo|egd-file|egd-terminal|egd-card-header|egd-desk-window|egd-ontology-v2-(?!$)/, `only the window's panels and tools: ${selector}`);
  }
  // No colour literal, no token of another lane declared, nothing forced, no layout box of the map changed.
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|!important|prefers-color-scheme|data-egd-theme|--egdv?-[\w-]+\s*:/i);
  assert.doesNotMatch(bare, /display\s*:\s*none|visibility|pointer-events|position\s*:|z-index|(?<![-\w])(?:width|height)\s*:|inset|margin|padding/);
  // Both marks are read here and nowhere else in the stylesheet.
  for (const attr of [O.ONTO_OPEN_ATTR, O.ONTO_LOG_OPEN_ATTR]) assert.equal(css.split(`[${attr}]`).length - 1, 1, attr);
});

test('rest is opacity only, on chrome only; facts are never faded; a scope that hides something is never faded', () => {
  const faded = rules.filter(rule => /opacity:/.test(rule.body));
  assert.equal(faded.length, 3);
  for (const rule of faded) assert.match(rule.body, /^opacity: (?:0|0\.4|0\.6);$/, rule.selector);
  const fadedText = faded.map(rule => rule.selector).join('\n');
  assert.doesNotMatch(fadedText, /window-log-(?:fact|facts|place|discussed|plantime|row-reverted|note|list|toggle)\b|agent-record|egd-ontology-svg|minimap-context|egd-ontology-error|egd-ontology-empty/, 'facts stay painted');
  assert.match(fadedText, /\.egd-ontology-card:not\(:is\(\.egd-entity-active, :hover, :focus-within\)\) :is\(\.egd-ontology-stage-hint, \.egd-ontology-minimap-legend\)/);
  assert.match(fadedText, /\.egd-ontology-window-log-scope:not\(:has\(> \[aria-pressed="true"\]:not\(\[data-scope="all"\]\)\)\)/);
  assert.match(fadedText, /\.egd-ontology-window-log-row:not\(:is\(:hover, :focus-within\)\) > \.egd-ontology-window-log-revert:enabled/);
  // The fades sit under 'no more contrast asked'; the 'take back' press is never fully unpainted.
  const contrast = bare.slice(bare.indexOf('@media (prefers-contrast: no-preference) {'), bare.indexOf('@media (prefers-reduced-motion: no-preference) {'));
  assert.equal(contrast.split('opacity:').length - 1, 3);
  assert.equal(bare.split('opacity:').length - 1, 3 + 2, 'three rests and the two keyframe starts');
  // Keyboard focus is shown with the canonical outline.
  assert.match(bare, /:focus-visible \{ outline: var\(--egd-focus-outline\); outline-offset: var\(--egd-focus-outline-offset\); \}/);
});

test('motion: short, opacity and transform only, and only without reduce motion (system or Settings)', () => {
  const from = bare.indexOf('@media (prefers-reduced-motion: no-preference) {');
  assert.ok(from > 0);
  const motion = bare.slice(from), before = bare.slice(0, from);
  assert.doesNotMatch(before, /transition|animation|@keyframes|transform/);
  const moving = [...motion.matchAll(/\n  (:root[^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), body: m[2].trim() }));
  assert.equal(moving.length, 3);
  for (const rule of moving) assert.match(rule.selector, /^:root\.egd-design-virtual:not\(\[data-egd-motion="reduce"\]\) \.egd-ontology-card /, rule.selector);
  assert.match(motion, /transition: opacity 120ms ease;/); assert.doesNotMatch(motion, /transition: all/);
  assert.match(motion, /\.egd-ontology-svg\[data-egd-onto-open\] \{ animation-name: egdv-onto-open; animation-duration: var\(--egdv-dur-fast\); animation-timing-function: var\(--egdv-ease\); \}/);
  assert.match(motion, /\.egd-ontology-window-log-list\[data-egd-onto-log-open\] \{ animation-name: egdv-onto-log; animation-duration: var\(--egdv-dur-fast\); animation-timing-function: var\(--egdv-ease\); \}/);
  assert.match(motion, /@keyframes egdv-onto-open \{ from \{ opacity: 0\.5; transform: scale\(0\.965\); \} \}/);
  assert.match(motion, /@keyframes egdv-onto-log \{ from \{ opacity: 0; transform: translateY\(6px\); \} \}/);
  assert.doesNotMatch(motion, /infinite|animation-iteration-count|animation-fill-mode/);
  // The map itself carries no transform of its own, so the short scale does not fight the camera (the camera is a group inside).
  assert.match(css, /\n\.egd-ontology-svg \{\n  width: 100%;\n  height: 100%;\n  display: block;\n  transform-origin: 50% 50%;\n\}/);
  assert.doesNotMatch(zone, /svg\.style\.transform/);
});

test('machine words: source strings in EGDeskSurfaceOntology.mjs are already plain Korean (D4-7 Option A) and runtime string substitution is removed', () => {
  assert.deepEqual(O.ONTO_CARD_MACHINE_TEXT, []);
  for (const expected of ['기억 기록', '시간별 기억과 관계를 살펴보는 기억 지도', '표시할 내용이 없습니다.', '이 시점에는 기록이 없습니다', '개념 분포 미니맵', '온톨로지 지도']) {
    assert.ok(zone.includes(expected), `missing D4-7 Korean source copy: ${expected}`);
  }
  for (const banned of ['MemBrain 기록', 'composite snapshot', '시점에는 snapshot이 없습니다', 'pane 개념 분포 미니맵', 'EG-Desk ontology interaction canvas']) {
    assert.equal(zone.includes(banned), false, `banned machine text remains in source: ${banned}`);
  }
  for (const kept of ['회사 서버', '상단 시간축에서 다른 시점을 선택할 수 있습니다', '', 'snapshot 백업 정책', O.ONTO_CARD_TEXT.emptyGraph, O.ONTO_CARD_TEXT.emptyPhase]) {
    assert.equal(O.humanText(kept), kept);
  }
  assert.equal(O.humanText(null), null); assert.equal(O.humanText(12), 12);
  for (const value of Object.values(O.ONTO_CARD_TEXT)) { assert.doesNotMatch(value, /[A-Za-z_{}[\]:@]|\u2014/, value); }
  assert.deepEqual(Object.keys(O.ONTO_CARD_TEXT), ['unnamed', 'emptyGraph', 'emptyPhase', 'mapLabel']);
  // Every word of the lane is in the one constant: no other Korean in the module's code.
  const code = mod.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const outside = code.replace(/export const ONTO_CARD_TEXT = Object\.freeze\(\{[\s\S]*?\}\);/, '').replace(/export const ONTO_CARD_MACHINE_TEXT = Object\.freeze\(\[[\s\S]*?\]\);/, '');
  assert.deepEqual([...new Set(outside.match(/[가-힣]+/g) ?? [])].sort(), ['새로', '주변'].sort(), 'only the two words it must recognise in the window\'s own lines');
  assert.doesNotMatch(code, /setTimeout|clearTimeout|fetch\(|\bwindow\.|\bdocument\.|innerHTML|classList|className|removeAttribute|remove\(\)|appendChild|hidden/);
});

test('machine words: a name that is only an id reads as unnamed; a given name is never touched', () => {
  const index = O.machineIndex(GRAPH());
  assert.equal(O.machineIndex(null), null);
  assert.equal(O.isMachineWord(index, 'nas-box'), true); assert.equal(O.isMachineWord(index, 'place:b2'), true);
  assert.equal(O.isMachineWord(index, 'company-server@present'), true);
  assert.equal(O.isMachineWord(index, 'memo'), false, 'an id that is also the name a person gave');
  assert.equal(O.isMachineWord(index, '회사 서버'), false); assert.equal(O.isMachineWord(index, '모르는 말'), false);
  const U = O.ONTO_CARD_TEXT.unnamed;
  assert.equal(O.humanRow(index, 'nas-box → 회사 서버'), `${U} → 회사 서버`);
  assert.equal(O.humanRow(index, '새로: nas-box, 랙'), `새로: ${U}, 랙`);
  assert.equal(O.humanRow(index, 'place:b2 · 2회 · 방금'), `${U} · 2회 · 방금`);
  assert.equal(O.humanRow(index, '서버 구매 Board · 2회 · 방금'), '서버 구매 Board · 2회 · 방금');
  assert.equal(O.humanRow(index, 'RAM 64GB · 3분 전 · 공통'), 'RAM 64GB · 3분 전 · 공통', 'a fact is the person\'s words');
  assert.equal(O.humanRow(null, 'nas-box'), 'nas-box'); assert.equal(O.humanRow(index, ''), '');
  assert.equal(O.titleCaseId('nas-box'), 'Nas Box'); assert.equal(O.titleCaseId('present.server_a'), 'Present Server A');
  assert.match(zone, /function ontologyTitleCase\(value\) \{\n    return String\(value \|\| ''\)\n      \.split\(\/\[\._-\]\+\/\)\n      \.filter\(Boolean\)\n      \.map\(\(part\) => part\.charAt\(0\)\.toUpperCase\(\) \+ part\.slice\(1\)\)\n      \.join\(' '\);/, 'the window\'s fallback this mirrors');
  assert.equal(O.humanLabel(index, { text: 'Nas Box', conceptId: 'nas-box', refId: 'present.nas' }), U);
  assert.equal(O.humanLabel(index, { text: '← Nas Box', refId: 'present.nas', before: '← ' }), `← ${U}`);
  assert.equal(O.humanLabel(index, { text: '← 회사 서버', refId: 'present.server', before: '← ' }), '← 회사 서버');
  assert.equal(O.humanLabel(index, { text: 'Nas Box 주변', conceptId: 'nas-box', after: ' 주변' }), `${U} 주변`);
  assert.equal(O.humanLabel(index, { text: '회사 서버', conceptId: 'server', refId: 'present.server' }), '회사 서버');
  assert.equal(O.humanLabel(index, { text: '랙', conceptId: 'rack', refId: 'present.rack' }), '랙', 'named on the occurrence');
  assert.equal(O.humanLabel(index, { text: 'Server', conceptId: 'server', refId: 'present.server' }), 'Server', 'the concept has a name of its own');
  assert.equal(O.humanLabel(index, { text: 'Something Else', conceptId: 'nas-box' }), 'Something Else');
  assert.equal(O.humanLabel(null, { text: 'Nas Box', conceptId: 'nas-box' }), 'Nas Box');
});

test('look on: words are rewritten once, the open mark is put once per opening, the list mark once per opening', () => {
  const w = windowCard();
  const first = O.applyOntoCard(w.card, true);
  assert.deepEqual(first, { words: 6, open: true, log: false });
  assert.equal(w.empty.textContent, O.ONTO_CARD_TEXT.emptyPhase);
  assert.equal(w.emptyGroup.getAttribute('aria-label'), '미래 시점에는 기록이 없습니다');
  assert.equal(w.mini.getAttribute('aria-label'), '현재 개념 분포 미니맵');
  assert.equal(w.stage.getAttribute('aria-label'), O.ONTO_CARD_TEXT.mapLabel);
  assert.deepEqual(w.boxes.map(b => b.found['.egd-ontology-v2-label'][0].textContent), ['회사 서버', O.ONTO_CARD_TEXT.unnamed, '랙']);
  assert.equal(w.miniTitle.textContent, `${O.ONTO_CARD_TEXT.unnamed} 주변`); assert.equal(w.miniTitle.getAttribute('title'), `${O.ONTO_CARD_TEXT.unnamed} 주변`);
  assert.deepEqual(w.rowTexts.map(r => r.textContent), [`${O.ONTO_CARD_TEXT.unnamed} → 회사 서버`, `2건 · ${O.ONTO_CARD_TEXT.unnamed}`, `새로: ${O.ONTO_CARD_TEXT.unnamed}, 랙`]);
  assert.equal(w.map.getAttribute(O.ONTO_OPEN_ATTR), 'center', 'no press known: from the middle');
  assert.deepEqual(w.boxes[0].writes, [], 'a box is never written, only its label when it is an id');
  assert.deepEqual(w.boxes[0].found['.egd-ontology-v2-label'][0].writes, []);
  // Drawn again with the same concept (a pan, a zoom): a fresh map, no mark, and already human words are not written again.
  const again = windowCard(); again.card = w.card; w.card.found['.egd-ontology-stage'] = [again.stage];
  for (const n of [again.empty, ...again.rowTexts]) n.writes.length = 0;
  assert.deepEqual(O.applyOntoCard(w.card, true), { words: 6, open: false, log: false });
  assert.equal(again.map.getAttribute(O.ONTO_OPEN_ATTR), null);
  assert.deepEqual(O.applyOntoCard(w.card, true), { words: 0, open: false, log: false }, 'the same drawing gone over twice: nothing to write');
  // Another concept after a press on its box: the mark says where from.
  const next = windowCard({ selectedRef: 'present.nas', logOpen: true }); w.card.found['.egd-ontology-stage'] = [next.stage]; w.card._ontologyState.selectedRefId = 'present.nas';
  assert.equal(O.noteOntoPress(w.card, true, { x: 150, y: 80 }, { left: 100, top: 40, width: 200, height: 160 }), true);
  assert.deepEqual(O.applyOntoCard(w.card, true), { words: 6, open: true, log: true });
  assert.equal(next.map.getAttribute(O.ONTO_OPEN_ATTR), 'press'); assert.equal(next.map.style.transformOrigin, '25.0% 25.0%');
  assert.equal(next.rows[0].getAttribute(O.ONTO_LOG_OPEN_ATTR), 'true');
  // The list stays open over the next drawing: no second mark; the press is used once.
  const later = windowCard({ selectedRef: 'present.nas', logOpen: true }); w.card.found['.egd-ontology-stage'] = [later.stage];
  assert.deepEqual(O.applyOntoCard(w.card, true), { words: 6, open: false, log: false });
  assert.equal(later.rows[0].getAttribute(O.ONTO_LOG_OPEN_ATTR), null); assert.equal(later.map.style.transformOrigin, undefined);
  assert.equal(O.originPercent({ x: 0, y: 999 }, { left: 100, top: 40, width: 200, height: 160 }), '0.0% 100.0%');
  assert.equal(O.originPercent({ x: 1, y: 1 }, { left: 0, top: 0, width: 0, height: 10 }), null); assert.equal(O.originPercent(null, null), null);
  assert.equal(O.openWanted({ designOn: true, shownRef: undefined, selectedRef: 'a' }), true);
  assert.equal(O.openWanted({ designOn: true, shownRef: 'a', selectedRef: 'a' }), false);
  assert.equal(O.openWanted({ designOn: true, shownRef: 'a', selectedRef: null }), false);
});

test('look off: nothing is read and nothing is written; a failing window never throws', () => {
  for (const designOn of [false, undefined, null, 'true', 1]) {
    const w = windowCard({ logOpen: true });
    let reads = 0; const ask = w.card.querySelector; w.card.querySelector = s => { reads += 1; return ask(s); };
    assert.equal(O.applyOntoCard(w.card, designOn), false);
    assert.equal(O.noteOntoPress(w.card, designOn, { x: 1, y: 1 }, { left: 0, top: 0, width: 10, height: 10 }), false);
    assert.equal(reads, 0);
    for (const n of everyNode(w)) { assert.deepEqual(n.writes, []); assert.deepEqual(n.style, {}); }
    assert.equal(w.empty.textContent, O.ONTO_CARD_TEXT.emptyPhase);
    for (const designOn2 of [false, 1]) assert.equal(O.openWanted({ designOn: designOn2, selectedRef: 'a' }), false);
  }
  assert.equal(O.applyOntoCard(null, true), false); assert.equal(O.applyOntoCard({}, true), false);
  const bad = windowCard(); bad.map.setAttribute = () => { throw new Error('x'); }; assert.equal(O.applyOntoCard(bad.card, true), false);
  // A window without a graph yet (still loading): no names are judged and source strings are already localized.
  const loading = windowCard({ graph: null }); assert.deepEqual(O.applyOntoCard(loading.card, true), { words: 0, open: true, log: false });
  assert.equal(loading.boxes[1].found['.egd-ontology-v2-label'][0].textContent, 'Nas Box');
});

test('surface wiring: isOn() decides before anything is scheduled; the window\'s own drawing code is the base commit\'s', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from); const part = js.slice(from, to);
  const prevJsEnd = js.indexOf('  // EGD-DESIGN-V9-TITLEDUP-JS-END\n') + '  // EGD-DESIGN-V9-TITLEDUP-JS-END\n'.length;
  assert.ok(prevJsEnd <= from && js.slice(prevJsEnd, from).replace(/  \/\/ EGD-DESIGN-V9-([A-Z0-9-]+)-JS-BEGIN[\s\S]*?  \/\/ EGD-DESIGN-V9-\1-JS-END\n/g, '') === '', 'right after the TITLEDUP script block, or with only marked v9 script blocks between');
  assert.match(part, /const lookOn = \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true;\n      if \(!lookOn\(\)\) return false;\n/);
  assert.ok(part.indexOf('if (!lookOn()) return false;') < part.indexOf('Promise.resolve()'), 'look off: nothing is scheduled');
  assert.ok(part.indexOf('if (!lookOn()) return;') > part.indexOf('Promise.resolve()'), 'asked again when the turn ends');
  assert.match(part, /if \(!lookOn\(\) \|\| !\(ev\.target instanceof Element\) \|\| !ev\.target\.closest\('\.egd-ontology-v2-box, \.egd-ontology-v2-breadcrumb'\)\) return;/);
  assert.match(part, /OntoCard\.applyOntoCard\(card, true\);/); assert.match(part, /OntoCard\.noteOntoPress\(card, true, \{ x: ev\.clientX, y: ev\.clientY \}, stage\.getBoundingClientRect\(\)\);/);
  assert.doesNotMatch(part, /setAttribute|removeAttribute|classList|textContent|\.title =|hidden|\.style|setTimeout|setInterval|MutationObserver|preventDefault|stopPropagation/);
  assert.ok(js.indexOf('let designVirtualWatch = null;') < from, 'the watch is declared before the rule reads it');
  assert.equal(js.split('syncOntoCards(').length - 1, 2, 'one definition and one call');
  assert.ok(js.includes(`  function syncOntologyPresentationState() {\n    document.documentElement.classList.remove('egd-ontology-focus-active', 'egd-ontology-object-focus-active');\n    syncViewportAgendaRail();${CALL}\n  }`), 'the window\'s own call at the start of each drawing, then the look');
  // The classes and data the rule and the stylesheet read are the ones the window draws.
  for (const name of ['egd-ontology-stage', 'egd-ontology-svg', 'egd-ontology-empty', 'egd-ontology-v2-empty-state-title', 'egd-ontology-v2-empty-state', 'egd-ontology-minimap', 'egd-ontology-v2-box', 'egd-ontology-v2-label',
    'egd-ontology-v2-breadcrumb', 'egd-ontology-v2-breadcrumb-label', 'egd-ontology-minimap-context-title', 'egd-ontology-window-log-row', 'egd-ontology-window-log-place', 'egd-ontology-agent-record', 'egd-ontology-window-log-list',
    'egd-ontology-stage-hint', 'egd-ontology-minimap-legend', 'egd-ontology-window-log-scope', 'egd-ontology-window-log-scope-option', 'egd-ontology-window-log-toggle', 'egd-ontology-window-log-revert', 'egd-ontology-window-log-facts',
    'egd-ontology-window-log-discussed', 'egd-ontology-window-log-plantime', 'egd-ontology-window-log-row-reverted', 'egd-ontology-agent-records', 'egd-ontology-agent-record-tag']) assert.ok(zone.includes(name), name);
  assert.match(zone, /refId: occurrence\.refId,\n        conceptId: occurrence\.conceptId,/); assert.match(zone, /data: \{ scope: option\.value \}, 'aria-pressed': view === option\.value \? 'true' : 'false',/);
  assert.match(zone, /syncOntologyPresentationState\(\);\n    if \(!ONTOLOGY_TIME_PANE_ORDER\.includes\(localState\.activePane\)\)/, 'called when a drawing starts');
  assert.match(zone, /card\._ontologyState = localState;/); assert.match(zone, /card\._ontologyGraph = graph;/);
  // Facts and the way back stay: the revert press, the reverted word, the error line and its retry are the window's own, unchanged.
  for (const kept of ["data: { testid: 'ontology-log-revert' }", "if (row.reverted) line.appendChild(el('em', {}, ` ${T.reverted}`));", "class: 'egd-ontology-error', role: 'alert',", "'다시 시도'"]) assert.ok(zone.includes(kept), kept);
});

test('with the look off nothing applies: outside the marked ranges the lane commit equals the base commit', t => {
  const baseCss = gitFile(BASE_COMMIT, CSS_REL), baseJs = gitFile(BASE_COMMIT, JS_REL), baseZone = gitFile(BASE_COMMIT, ZONE_REL);
  const laneCss = gitFile(LANE_COMMIT, CSS_REL), laneJs = gitFile(LANE_COMMIT, JS_REL), laneZone = gitFile(LANE_COMMIT, ZONE_REL);
  if (!baseCss || !baseJs || !baseZone || !laneCss || !laneJs || !laneZone) return t.skip('base or lane commit not in this checkout');
  assert.equal(baseCss.includes('ONTOCARD'), false); assert.equal(baseJs.includes('ONTOCARD'), false);
  assert.equal(baseCss.includes('data-egd-onto'), false); assert.equal(baseJs.includes('syncOntoCards'), false);
  // The ontology window's own module: byte for byte the base (today too), so with the look off it draws what it drew.
  // MERGE5: lane ONTOLINK (merged before this one) adds its links to the window's module, so the working copy is no longer the base; the lane commit is compared with the base commit instead.
  assert.ok(laneZone === baseZone);
  // CSS: taking the marked block out gives the base back, and the block sits inside the look range.
  const cssFrom = laneCss.indexOf(BEGIN), cssTo = laneCss.indexOf(END) + END.length + 2;
  assert.ok(cssFrom > laneCss.indexOf(LOOK_BEGIN) && cssTo <= laneCss.indexOf(LOOK_END));
  assert.ok(laneCss.slice(0, cssFrom) + laneCss.slice(cssTo) === baseCss, 'stylesheet outside the marked block equals the base');
  // JS: taking the marked block and the one call (with its note) out gives the base back.
  const jsFrom = laneJs.indexOf(JS_BEGIN), jsTo = laneJs.indexOf(JS_END) + JS_END.length;
  assert.ok(jsFrom > 0 && jsTo > jsFrom); assert.equal(laneJs.split(CALL).length - 1, 1);
  const whole = (laneJs.slice(0, jsFrom) + laneJs.slice(jsTo)).replace(CALL, '');
  assert.equal(whole.length, baseJs.length); assert.ok(whole === baseJs, 'script outside the lane lines equals the base');
  const part = laneJs.slice(jsFrom, jsTo);
  assert.match(part, /try \{ OntoCard = ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskOntoCard\.sys\.mjs'\); \} catch \(error\) \{ console\.warn\(TAG, 'design\.ontoCard', error\); \}/);
  assert.equal(gitFile(BASE_COMMIT, MOD_REL), null, 'the module is new');
  // Every selector of the block needs the root class the look writes; without it no rule of the block can match.
  for (const { selector } of rules) assert.ok(selector.startsWith(':root.egd-design-virtual'), selector);
});
