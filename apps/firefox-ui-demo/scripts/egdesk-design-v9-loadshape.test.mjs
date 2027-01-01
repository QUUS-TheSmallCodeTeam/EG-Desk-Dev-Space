// Round n design ninth pass (lane LOADSHAPE; philosophy P17, gaps V9 and V10). Holds: (1) the V9-LOADSHAPE CSS block is one marked
// block inside the look, before REVEAL, every selector under the root class; (2) only lines that explain (being read, nothing here)
// go to no size and get a shape, never out of the document, so the words stay the accessible name; a failure keeps its words and
// has one look in every place; (3) the dots move only when motion is allowed; (4) the '기억 근거' status line is marked only while
// a request it waits on is in flight; (5) look off: no write, and outside the marked ranges the files equal the base commit in
// the narrowed places this lane depends on. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as L from '../overlay/resources/EGDeskLoadShape.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2ccedf6e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-LOADSHAPE-BEGIN */', END = '/* EGD-DESIGN-V9-LOADSHAPE-END */';
const REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const JS_BEGIN = '  // EGD-DESIGN-V9-LOADSHAPE-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-LOADSHAPE-JS-END\n';
const REQ = "        const request = MemoryEvidence.scopedEvidenceRequest({ fetchJson, route, signal: token.signal, current: session.current });\n";
const HOOK = "        const loadShapedRequest = typeof loadShapeRequest === 'function' ? loadShapeRequest(request) : request; // V9-LOADSHAPE: the panel's status line is marked while it waits. Look off: passes through.\n";
const MOUNT = "        try { session.panel = MemoryEvidence.mountEvidencePanel({ el, host: document.documentElement, request, current: session.current,\n";
const MOUNT_NOW = MOUNT.replace('request, current', 'request: loadShapedRequest, current');
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const MEDIA = '@media (prefers-reduced-motion: no-preference) {';
const mediaAt = bare.indexOf(MEDIA), mediaEnd = bare.indexOf('\n}\n}', mediaAt) + 4;
const outside = bare.slice(0, mediaAt) + bare.slice(mediaEnd), inside = bare.slice(mediaAt + MEDIA.length, mediaEnd - 2);
const parse = text => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selectors: m[1].trim().split(/,\n/).map(s => s.trim()), body: m[2].trim().replace(/\s+/g, ' ') }));
const rules = parse(outside).filter(r => !r.selectors[0].startsWith('@keyframes') && !/^\d/.test(r.selectors[0]));
const moving = parse(inside);
const ROOT = ':root.egd-design-virtual ';
const of = kind => L.LOAD_TARGETS.filter(t => t.kind === kind);
const sel = (kind, suffix = '') => of(kind).map(t => `${ROOT}${t.selector}${suffix}`);
const ruleFor = selector => rules.filter(r => r.selectors.includes(selector));
const gitFile = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const node = (attrs = {}) => {
  const n = { attrs: new Map(Object.entries(attrs)), writes: [], isConnected: true };
  n.getAttribute = k => n.attrs.has(k) ? n.attrs.get(k) : null;
  n.setAttribute = (k, v) => { n.writes.push(`set ${k}=${v}`); n.attrs.set(k, String(v)); };
  n.removeAttribute = k => { n.writes.push(`remove ${k}`); n.attrs.delete(k); };
  return n;
};
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('v9 loadshape is one marked block inside the look, before REVEAL', () => {
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end > begin && end < css.indexOf(LOOK_END));
  assert.equal(css.split(BEGIN).length - 1, 1); assert.equal(css.split(END).length - 1, 1);
  assert.ok(end < css.indexOf(REVEAL), 'before REVEAL');
  assert.equal(css.split('EGD-DESIGN-V9-LOADSHAPE').length - 1, 2, 'the name appears only in the two markers');
  assert.equal((css.slice(0, begin) + css.slice(end)).includes('egdv-loadshape'), false);
  assert.equal((css.slice(0, begin) + css.slice(end)).includes('data-egd-load'), false);
});

test('every selector sits under the root class and is one of the listed targets', () => {
  assert.ok(readCssRules(block).length >= 5);
  const all = [...rules, ...moving].flatMap(r => r.selectors);
  for (const s of all) assert.ok(s.startsWith(':root.egd-design-virtual') && !s.slice(5).includes(':root'), s);
  const known = new Set([...L.LOAD_TARGETS.flatMap(t => [`${ROOT}${t.selector}`, `${ROOT}${t.selector}::before`]),
    ...of('loading').map(t => `:root.egd-design-virtual[data-egd-motion="reduce"] ${t.selector}::before`)]);
  for (const s of all) assert.ok(known.has(s), `unlisted selector: ${s}`);
  // Colours and times come from tokens; no word is drawn; nothing leaves the document or the accessible tree.
  for (const m of bare.matchAll(/content: ([^;]+);/g)) assert.equal(m[1], '""', 'a shape, not a word');
  assert.doesNotMatch(bare.replace(/display: block;/g, ''), /display|visibility|pointer-events|position:|!important|clip|aria-|\[hidden\]|#[0-9a-f]{3,8}\b|rgb\(/);
  for (const m of bare.matchAll(/(?:color|border-top|background-image): ([^;]+);/g)) assert.match(m[1], /var\(--egdv?-[a-z-]+\)/, m[0]);
  assert.match(bare, /animation-duration: calc\(var\(--egdv-dur\) \* 4\);/);
  assert.ok(css.indexOf('--egdv-dur:') > css.indexOf(LOOK_BEGIN) && css.indexOf('--egdv-edge:') > 0 && css.indexOf('--egd-danger-ink:') > 0 && css.indexOf('--egd-on-surface-variant:') > 0);
});

test('only explaining lines lose their size; each gets exactly one shape', () => {
  const quiet = rules.find(r => r.body === 'font-size: 0; line-height: 0;');
  assert.deepEqual(quiet.selectors, [...sel('loading'), ...sel('empty')]);
  assert.equal(rules.filter(r => /font-size: 0/.test(r.body)).length, 1);
  const dots = rules.find(r => /radial-gradient/.test(r.body)), stroke = rules.find(r => /dashed/.test(r.body));
  assert.deepEqual(dots.selectors, sel('loading', '::before')); assert.deepEqual(stroke.selectors, sel('empty', '::before'));
  assert.match(dots.body, /^content: ""; display: block; width: 36px; height: 6px; margin-block: 6px; background-image: radial-gradient\(circle, var\(--egd-on-surface-variant\) 0 2\.5px, transparent 3px\); background-size: 12px 6px; background-repeat: repeat-x;$/);
  assert.equal(stroke.body, 'content: ""; display: block; width: 24px; border-top: 1.5px dashed var(--egdv-edge);');
  // A selector for an explaining line never reaches a failure or another fact of the same place.
  for (const t of [...of('loading'), ...of('empty')]) assert.doesNotMatch(t.selector, /error|failed|unavailable|missing|stale/, t.id);
  for (const t of of('loading').filter(t => t.place === 'chat')) assert.match(t.selector, /\[data-state="loading"\]/, t.id);
  assert.match(of('loading').find(t => t.mark).selector, /\[data-eg-memory="status"\]\[data-egd-load="loading"\]$/);
  // All four places are covered, and the kinds are the three the lane names.
  assert.deepEqual([...new Set(L.LOAD_TARGETS.map(t => t.place))].sort(), ['chat', 'memo', 'memory', 'ontology']);
  assert.deepEqual([...new Set(L.LOAD_TARGETS.map(t => t.kind))].sort(), ['empty', 'failed', 'loading']);
  assert.equal(new Set(L.LOAD_TARGETS.map(t => t.selector)).size, L.LOAD_TARGETS.length);
});

test('a failure keeps its words and has one look in every place', () => {
  const failed = rules.filter(r => r.selectors.some(s => sel('failed').includes(s)));
  assert.equal(failed.length, 1, 'one rule for all failure lines');
  assert.deepEqual(failed[0].selectors, sel('failed'));
  assert.equal(failed[0].body, 'margin: 0; padding-block: 2px; color: var(--egd-danger-ink); font-size: 12px; font-weight: 500; line-height: 1.45;');
  for (const s of sel('failed')) assert.equal(rules.some(r => r.selectors.includes(`${s}::before`)), false, 'no shape on a failure');
  assert.deepEqual([...new Set(of('failed').map(t => t.place))].sort(), ['chat', 'memory', 'ontology']);
});

test('the dots move only when motion is allowed; reduced motion leaves them still and drawn', () => {
  assert.equal(moving.length, 1); assert.deepEqual(moving[0].selectors, sel('loading', '::before'));
  assert.equal(moving[0].body, 'animation-name: egdv-loadshape-breathe; animation-duration: calc(var(--egdv-dur) * 4); animation-timing-function: ease-in-out; animation-iteration-count: infinite; animation-direction: alternate;');
  assert.doesNotMatch(outside.replace(/@keyframes[\s\S]*?\n\}\n/, '').replace(/animation-name: none;/, ''), /animation|transition/, 'outside the media query nothing animates');
  const still = rules.find(r => r.body === 'animation-name: none;');
  assert.deepEqual(still.selectors, of('loading').map(t => `:root.egd-design-virtual[data-egd-motion="reduce"] ${t.selector}::before`));
  assert.match(bare, /@keyframes egdv-loadshape-breathe \{\s*0% \{ opacity: \.3; \}\s*100% \{ opacity: 1; \}\s*\}/, 'only opacity moves: no size, no position');
  assert.equal(css.split('egdv-loadshape-breathe').length - 1, 2);
});

test('the places still write the words and the states the selectors read (the sentence stays in the document)', () => {
  const onto = read('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  assert.match(onto, /loadingGraph: '기억 지도를 불러오는 중…',/);
  assert.match(onto, /el\('div', \{ class: 'egd-ontology-loading' \}, ONTOLOGY_SURFACE_COPY\.loadingGraph\)/);
  assert.match(onto, /emptyGraph: '표시할 내용이 없습니다\.',/);
  assert.match(onto, /stage\.appendChild\(el\('div', \{ class: 'egd-ontology-empty' \}, ONTOLOGY_SURFACE_COPY\.emptyGraph\)\)/);
  assert.match(onto, /class: 'egd-ontology-error', role: 'alert',/); assert.match(onto, /\}, el\('span', \{\}, message\), el\('button'/);
  assert.equal(onto.split("'egd-ontology-loading'").length - 1, 1); assert.equal(onto.split("'egd-ontology-empty'").length - 1, 1);
  // 처음 읽을 때도, 권한이 끊긴 뒤 다시 읽을 때도 같은 줄을 무대 안에 둔다. 무대 밖에서는 점이 아니라 글자로 보인다.
  assert.match(onto, /const loadingLine = \(\) => el\('div', \{ class: 'egd-ontology-loading' \}, ONTOLOGY_SURFACE_COPY\.loadingGraph\);/);
  assert.equal(onto.split('loadingLine()').length - 1, 2);
  assert.match(onto, /const createStage = \(\) => el\('div', \{\n\s*class: 'egd-ontology-stage',[^}]*\}, loadingLine\(\)\);/);
  assert.match(onto, /notice = el\('div', \{ class: 'egd-ontology-stage', role: 'status' \}, loadingLine\(\)\);\n\s*body\.appendChild\(notice\);/);
  assert.match(js, /el\('div', \{ class: 'egd-plan-step-instructions', data: \{ testid: 'chat-plan-instructions', state: step\.instructions\.state \} \},\n\s*el\('p', \{\}, step\.instructions\.text\),/);
  const chat = read('overlay/resources/EGDeskChatState.sys.mjs');
  assert.match(chat, /\{ state: 'error', text: '지침을 불러오지 못했습니다\.' \}\s*: \{ state: 'loading', text: '지침을 불러오는 중…' \}/);
  const run = read('overlay/resources/EGDeskChatRunResult.sys.mjs');
  assert.match(run, /element\.setAttribute\('data-testid', 'chat-command-result'\)/);
  assert.match(run, /notice\.className = 'egd-codex-activity-note'\n\s*notice\.setAttribute\('role', 'status'\)/);
  assert.match(run, /const show = \(state, text\) => \{\n\s*element\.setAttribute\('data-state', state\)\n\s*notice\.textContent = text\n/);
  assert.equal(run.split("show('loading',").length - 1, 1); assert.match(run, /show\('loading', '보관된 명령 출력을 불러오는 중입니다\.'\)/);
  const review = read('overlay/resources/EGDeskChatChangeReview.sys.mjs');
  assert.match(review, /const showState = value => \{ node\.setAttribute\('data-state', value\); content\.replaceChildren\(note\(value\)\) \}/);
  assert.match(review, /const note = state => el\('p', 'egdesk-chat-change-note', NOTES\[state\]\)/);
  assert.match(review, /loading: '변경 내용을 불러오는 중입니다\.',/);
  assert.match(js, /\[el\('p', \{ class: 'egd-memo-thread-empty' \}, '아직 답글이 없습니다\.'\)\]/);
  // The memo's list of windows to link uses the same class for a fact ("이을 수 있는 창이 없습니다."): it is not a child of the thread.
  assert.match(js, /list\.replaceChildren\(\.\.\.\(buttons\.length \? buttons : \[el\('p', \{ class: 'egd-memo-thread-empty' \}, '이을 수 있는 창이 없습니다\.'\)\]\)\);/);
  // The '기억 근거' panel sets its waiting sentence right before each watched request.
  const mem = read('overlay/resources/EGDeskMemoryEvidence.sys.mjs');
  assert.match(mem, /const status = el\('p', \{ \.\.\.marker\('status'\), role: 'status' \}\);/);
  assert.match(mem, /status\.textContent = '이 대화에 허용된 자료를 확인하는 중…';\n\s*try \{\n\s*const state = await request\('state'\);/);
  assert.match(mem, /status\.textContent = '허용 상태와 고정된 줄을 확인하는 중…';\n\s*try \{\n\s*const \{ trace: t \} = await request\('read', \{ id: row\.id \}\);/);
  assert.match(mem, /status\.textContent = '선택한 줄을 등록하는 중…';\n\s*try \{\n\s*if \(!text\(\(await request\('bind', fields\)\)\?\.id\)\) throw new Error\('not registered'\);/);
  assert.deepEqual([...L.MEMORY_WAIT_ACTIONS], ['state', 'read', 'bind']);
  for (const action of L.MEMORY_WAIT_ACTIONS) assert.equal(mem.split(`request('${action}'`).length - 1, 1, `${action} is asked in one place`);
  assert.equal(mem.includes('data-egd-load'), false, 'the panel module is not changed');
});

test('the status line is marked only while a watched request is in flight, and a failure is marked as words', async () => {
  const status = node(); let on = true; const calls = [];
  let next = null;
  const request = (action, fields) => { calls.push([action, fields]); return next.promise; };
  const watched = L.watchRequest(request, { designOn: () => on, statusNode: () => status });
  next = deferred(); const first = watched('state');
  assert.equal(status.getAttribute(L.LOAD_ATTR), 'loading'); assert.deepEqual(calls, [['state', undefined]]);
  next.resolve({ rows: [] }); assert.deepEqual(await first, { rows: [] });
  assert.equal(status.getAttribute(L.LOAD_ATTR), null);
  // An action the status line does not wait on never marks it (a fact may be standing there).
  for (const action of ['preview', 'revoke', 'speech-enable', 'speech-disable', 'topic-enable', 'topic-disable']) {
    next = deferred(); const flight = watched(action, { a: 1 }); assert.equal(status.getAttribute(L.LOAD_ATTR), null, action); next.resolve(1); await flight;
  }
  assert.deepEqual(status.writes, ['set data-egd-load=loading', 'remove data-egd-load']);
  // A failed request: the same error reaches the panel, and the line is marked as a failure (words stay).
  next = deferred(); const failing = watched('bind', { label: 'x' }); const boom = new Error('boom'); next.reject(boom);
  await assert.rejects(failing, error => error === boom); assert.equal(status.getAttribute(L.LOAD_ATTR), 'failed');
  // The next watched request takes the failure mark over; overlapping requests keep the shape until the last one ends.
  const a = deferred(), b = deferred(); next = a; const one = watched('read', { id: '1' }); next = b; const two = watched('read', { id: '2' });
  assert.equal(status.getAttribute(L.LOAD_ATTR), 'loading'); a.resolve(1); await one; assert.equal(status.getAttribute(L.LOAD_ATTR), 'loading');
  b.resolve(2); await two; assert.equal(status.getAttribute(L.LOAD_ATTR), null);
  // A panel that left the document is not marked as failed.
  next = deferred(); const gone = watched('state'); status.isConnected = false; next.reject(new Error('closed')); await assert.rejects(gone);
  assert.equal(status.getAttribute(L.LOAD_ATTR), null);
});

test('with the look off the request passes through and nothing is written', async () => {
  const status = node(); const request = async (action, fields) => ({ action, fields });
  const watched = L.watchRequest(request, { designOn: () => false, statusNode: () => status });
  assert.deepEqual(await watched('state'), { action: 'state', fields: undefined });
  assert.deepEqual(await watched('bind', { a: 1 }), { action: 'bind', fields: { a: 1 } });
  await assert.rejects(L.watchRequest(async () => { throw new Error('x'); }, { designOn: () => false, statusNode: () => status })('read'));
  assert.deepEqual(status.writes, []);
  // The look turned off while a mark stood: the wrapper takes its own mark off, and writes nothing else.
  let on = true; const flip = node(); const next = deferred();
  const w = L.watchRequest(() => next.promise, { designOn: () => on, statusNode: () => flip });
  const flight = w('state'); on = false; next.reject(new Error('x')); await assert.rejects(flight);
  assert.deepEqual(flip.writes, ['set data-egd-load=loading', 'remove data-egd-load']);
  // No status line, a throwing reader, a missing request: nothing breaks, nothing is written.
  assert.deepEqual(await L.watchRequest(request, { designOn: () => true, statusNode: () => null })('state'), { action: 'state', fields: undefined });
  assert.deepEqual(await L.watchRequest(request, { designOn: () => { throw new Error('x'); }, statusNode: () => status })('state'), { action: 'state', fields: undefined });
  assert.equal(L.watchRequest(null), null); assert.equal(L.applyLoad(null, 'loading'), ''); assert.equal(L.applyLoad(node(), 'other'), '');
  assert.deepEqual(status.writes, []);
});

test('the surface section reads the look and wraps the panel request in one guarded line', () => {
  const from = js.indexOf(JS_BEGIN), to = js.indexOf(JS_END);
  assert.ok(from > 0 && to > from); const part = js.slice(from, to);
  assert.equal(js.split(JS_BEGIN).length - 1, 1);
  assert.match(part, /try \{ LoadShape = ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskLoadShape\.sys\.mjs'\); \} catch \(error\) \{ console\.warn\(TAG, 'design\.loadShape', error\); \}/);
  assert.match(part, /designOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true,/);
  assert.match(part, /statusNode: \(\) => document\.querySelector\('#egd-memory-evidence \[data-eg-memory="status"\]'\),/);
  assert.doesNotMatch(part.replace(/^\s*\/\/.*$/gm, ''), /setAttribute|classList|setTimeout|setInterval|requestAnimationFrame|dataset|addEventListener|MutationObserver/, 'the section itself writes nothing and starts no timer');
  assert.ok(js.indexOf('let designVirtualWatch = null;') < from);
  assert.equal(js.split('loadShapeRequest(').length - 1, 2, 'one definition and one guarded call');
  assert.equal(js.split(REQ + HOOK + MOUNT_NOW).length - 1, 1); assert.equal(js.split('loadShapedRequest').length - 1, 2);
  const rest = js.slice(0, from) + js.slice(to + JS_END.length).replace(HOOK, '');
  assert.equal(/LoadShape|loadShape|LOADSHAPE|data-egd-load/.test(rest.replace('request: loadShapedRequest, current', 'request, current')), false, 'nothing of the lane outside its section and its hook');
  // The module: pure, no words of its own, no DOM lookup, no timer.
  const mod = read('overlay/resources/EGDeskLoadShape.sys.mjs').replace(/^\s*(\/\/|\/?\*).*$/gm, '');
  assert.doesNotMatch(mod, /document|querySelector|setTimeout|setInterval|requestAnimationFrame|classList|[가-힣]/);
});

test('with the look off nothing applies: outside the marked ranges the narrowed places equal the base commit', t => {
  // Round n (Main, after merging): the lane's own commit against its base, not the merged tree (other lanes change these files too)
  const laneFile = rel => { try { return execGitSyncCached(['show', `f417312b:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
  const css = laneFile(CSS_REL), js = laneFile(JS_REL);
  if (!css || !js) return t.skip('lane commit not in this checkout');
  const begin = css.indexOf(BEGIN), end = css.indexOf(END), block = css.slice(begin, end + END.length);
  const baseCss = gitFile(CSS_REL), baseJs = gitFile(JS_REL);
  if (!baseCss || !baseJs) return t.skip('base commit not in this checkout');
  assert.equal(baseCss.includes('LOADSHAPE'), false); assert.equal(baseJs.includes('LOADSHAPE'), false);
  assert.equal(baseCss.includes('data-egd-load'), false); assert.equal(baseJs.includes('loadShape'), false);
  assert.equal(gitFile('overlay/resources/EGDeskLoadShape.sys.mjs'), null, 'the module is new');
  // Stylesheet: the text right around the insertion point is the base's (other lanes may add their own blocks before REVEAL).
  const baseReveal = baseCss.slice(baseCss.indexOf(REVEAL), baseCss.indexOf(LOOK_END) + LOOK_END.length);
  const nowReveal = css.slice(css.indexOf(REVEAL), css.indexOf(LOOK_END) + LOOK_END.length);
  assert.ok(baseReveal.length > 100 && nowReveal === baseReveal, 'REVEAL to the end of the look is the base text');
  assert.equal(css.slice(end + END.length, end + END.length + 2), '\n\n');
  const without = css.slice(0, begin) + css.slice(end + END.length + 2);
  assert.equal(without.length, css.length - block.length - 2);
  // The base rules of the lines this lane styles are untouched (they are what paints with the look off).
  for (const text of ['.egd-ontology-loading,\n.egd-ontology-error,\n.egd-ontology-empty {\n  position: absolute;\n  inset: 0;\n  display: grid;\n  place-items: center;\n  padding: 24px;\n  color: var(--egd-on-surface-variant);\n  font: 600 12px var(--egd-font);\n  text-align: center;\n}',
    '.egd-ontology-error {\n  color: var(--egd-danger-ink);\n}', '.egd-codex-activity-note { margin: 0; font-size: 12px; color: var(--egd-on-surface-variant); }',
    '.egdesk-chat-change-note { margin: 0; color: var(--egd-on-surface-variant); overflow-wrap: anywhere; }', '.egd-plan-step-instructions[data-state="error"] > p { color: var(--egd-danger-ink); }',
    '.egd-memo-thread-empty { margin: 0; color: var(--egd-on-surface-variant); font-size: 11.5px; }', '#egd-memory-evidence :is(pre, p):empty { display: none; }']) {
    assert.equal(baseCss.split(text).length - 1, 1, text); assert.equal(without.split(text).length - 1, 1, text);
    assert.ok(without.indexOf(text) < without.indexOf(LOOK_BEGIN), 'outside the look');
  }
  // Script: the hook lines are the base's two lines plus one, and the section sits where the base had nothing.
  assert.equal(baseJs.split(REQ + MOUNT).length - 1, 1);
  const jsFrom = js.indexOf(JS_BEGIN), jsTo = js.indexOf(JS_END) + JS_END.length;
  const whole = (js.slice(0, jsFrom) + js.slice(jsTo)).replace(REQ + HOOK + MOUNT_NOW, REQ + MOUNT);
  const at = whole.indexOf(REQ + MOUNT), baseAt = baseJs.indexOf(REQ + MOUNT);
  assert.equal(whole.slice(at - 2000, at + 2000), baseJs.slice(baseAt - 2000, baseAt + 2000), 'around the hook the script is the base text');
  const anchor = '  // EGD-DESIGN-V9-SHOWNOTTELL-JS-END\n', wAt = whole.indexOf(anchor), bAt = baseJs.indexOf(anchor);
  assert.equal(js.slice(jsFrom - anchor.length, jsFrom), anchor, 'the section follows the SHOWNOTTELL section');
  assert.equal(whole.slice(wAt - 1500, wAt + anchor.length + 400), baseJs.slice(bAt - 1500, bAt + anchor.length + 400), 'around the section the script is the base text');
  // The modules that own the four places are read, not changed, by this lane's files.
  for (const rel of ['overlay/resources/EGDeskMemoryEvidence.sys.mjs', 'overlay/resources/EGDeskChatRunResult.sys.mjs', 'overlay/resources/EGDeskChatChangeReview.sys.mjs']) {
    assert.equal(/LoadShape|data-egd-load|LOADSHAPE/.test(read(rel)), false, rel);
  }
});
