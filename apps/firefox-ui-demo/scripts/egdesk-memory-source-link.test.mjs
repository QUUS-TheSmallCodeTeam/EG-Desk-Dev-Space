// Round p2 lane MEMSOURCE2 (philosophy P15, gap V13; flag EGDESK_MEMORY_SOURCE_LINK, capability memorySourceLink, default off). Holds: (1) the join of a
// '기억 근거' row to the one answer that received it uses only stored facts (turn_inputs run key, saved runs) and needs exactly one turn and exactly one
// saved run; ambiguous or missing gives no source; (2) flag off: the route output has no source key and no saved run is read; (3) the panel row gets one
// quiet link (class egd-codex-receipt-link, role=link, Enter/Space) that closes the panel and calls the opener; (4) the surface section adds no key and no
// opener without the capability; (5) static: hooks, CSS before the REVEAL block, off-identity against the base commit, hygiene. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ImmutableContextStore } from '../helper/egdesk-context-store.mjs';
import { MemoryEvidenceStore } from '../helper/egdesk-memory-evidence.mjs';
import { createMemoryEvidenceHttpHandler, memorySourceFor } from '../helper/egdesk-memory-http.mjs';
import * as Evidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '23538942';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const css = read(CSS_REL), js = read(JS_REL), bridge = read(BRIDGE_REL);
const JS_BEGIN = '  // EGD-DESIGN-V9-MEMSOURCE-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-MEMSOURCE-JS-END\n';
const section = text => text.slice(text.indexOf(JS_BEGIN), text.indexOf(JS_END) + JS_END.length);
const FIELD_HOOK = "          ...(typeof bridgeMemorySourceField === 'function' ? bridgeMemorySourceField(bridgeState) : {}), // EGDESK_MEMORY_SOURCE_LINK (default off): no key without the capability\n";
const OPEN_HOOK = "          ...(typeof memSourceOpen === 'function' ? { openSource: memSourceOpen() } : {}), // EGDESK_MEMORY_SOURCE_LINK (default off): a row's link back to its answer\n";
const CAP_LINE = "        ...(isDefaultOnFlag(process.env.EGDESK_MEMORY_SOURCE_LINK) ? { memorySourceLink: true } : {}),\n";
const LANE_CAP_LINE = "        ...(process.env.EGDESK_MEMORY_SOURCE_LINK === 'on' ? { memorySourceLink: true } : {}),\n";
const wait = () => new Promise(resolve => setImmediate(resolve));

// ---- a real evidence store and the real route handler, no server ----
const PORT = 41931, ROUTE = { clientThreadId: 'dm-src', conversationId: 'conv-src', expectedProfileId: 'agent-src' };
const SCOPE = { ownerKey: 'fixture-owner-src', clientThreadId: ROUTE.clientThreadId, agentId: ROUTE.expectedProfileId };
async function world(t, { flag = true, runs = [] } = {}) {
  const dir = await mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'memory-src-')), captures = new ImmutableContextStore({ dataDir: dir, allowedRoots: [dir] });
  const store = new MemoryEvidenceStore({ dataDir: dir, captures }); t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const w = { store, calls: { runs: 0 }, runs, flag };
  const cap = async (text, name) => captures.capture(SCOPE.ownerKey, SCOPE.clientThreadId, { id: 'ui-src', label: name, kind: 'browser', sourceRef: { url: 'https://fixture.invalid/x', viewId: 'v' }, content: { text, truncated: false } });
  w.bindRow = async label => {
    const a = await cap('ledger\nrow 7\nend', '장부'), b = await cap('src\nposted 7\nend', '원본');
    const pin = (m, x, y = x) => ({ sourceId: m.sourceId, revision: m.revision, startLine: x, endLine: y });
    void label; return store.bind(SCOPE, { ledger: pin(a, 2), sources: [{ relation: 'posted', ...pin(b, 2) }] });
  };
  w.handler = createMemoryEvidenceHttpHandler({ port: PORT, captures, getEvidence: () => store, getMode: () => 'on', sourceLink: () => w.flag,
    ensureAuth: async () => true,
    resolveDm: async () => ({ scope: SCOPE, assertCurrent() {}, answerRuns: () => { w.calls.runs += 1; const value = w.runs; return value; } }) });
  w.state = async () => {
    const raw = JSON.stringify(ROUTE), req = Readable.from([Buffer.from(raw)]);
    req.method = 'POST'; req.url = '/memory-evidence/state'; req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = { host: `127.0.0.1:${PORT}`, 'content-type': 'application/json; charset=utf-8' };
    const res = { writeHead(status) { this.status = status; }, end(body) { this.body = JSON.parse(body); } };
    await w.handler(req, res, new URL(req.url, `http://localhost:${PORT}`)); return res;
  };
  return w;
}
const run = (n, extra = {}) => ({ localRunId: `local-run-${n}`, conversationId: ROUTE.conversationId, runId: `run-${n}`, answerId: `${ROUTE.conversationId}/run-${n}`, ...extra });

test('the join: exactly one recorded turn and exactly one saved run give the answer; ambiguous or missing give none', async t => {
  const w = await world(t), id = await w.bindRow('3월 정산');
  const rows = [run(1), run(2), run(3)];
  // Not recorded for any turn: no source.
  assert.equal(memorySourceFor(w.store, SCOPE, id, rows, ROUTE.conversationId), null);
  // One turn: the answer of the one saved run that hashes to it.
  assert.equal(w.store.rememberTurn(SCOPE, 'local-run-2', id), true);
  assert.deepEqual(memorySourceFor(w.store, SCOPE, id, rows, ROUTE.conversationId), { conversationId: ROUTE.conversationId, answerId: `${ROUTE.conversationId}/run-2` });
  // The saved run is gone (or belongs to another conversation): the fact exists but no answer can be named. No guess.
  assert.equal(memorySourceFor(w.store, SCOPE, id, [run(1), run(3)], ROUTE.conversationId), null);
  assert.equal(memorySourceFor(w.store, SCOPE, id, [run(2, { conversationId: 'other' })], ROUTE.conversationId), null);
  // Two saved runs with the same local id: a clash, no source.
  assert.equal(memorySourceFor(w.store, SCOPE, id, [run(2), run(2, { runId: 'run-9', answerId: 'x/run-9' })], ROUTE.conversationId), null);
  // A run row without an answerId falls back to the stored conversation/run pair the runtime itself uses.
  assert.deepEqual(memorySourceFor(w.store, SCOPE, id, [run(2, { answerId: '' })], ROUTE.conversationId), { conversationId: ROUTE.conversationId, answerId: `${ROUTE.conversationId}/run-2` });
  // A second turn for the same row: several answers, no source (a use link, never a chosen one).
  assert.equal(w.store.rememberTurn(SCOPE, 'local-run-3', id), true);
  assert.equal(memorySourceFor(w.store, SCOPE, id, rows, ROUTE.conversationId), null);
  // Another owner or DM reads nothing; broken input reads nothing.
  assert.equal(memorySourceFor(w.store, { ...SCOPE, clientThreadId: 'other-dm' }, id, rows, ROUTE.conversationId), null);
  assert.equal(memorySourceFor(w.store, SCOPE, id, null, ROUTE.conversationId), null); assert.equal(memorySourceFor(w.store, SCOPE, id, rows, ''), null);
  assert.equal(memorySourceFor({}, SCOPE, id, rows, ROUTE.conversationId), null);
  assert.equal(w.store.onlyUsedRun(SCOPE, 'bad', ['local-run-2']), null);
});

test('route: flag on adds source only to rows with exactly one answer; flag off is the old output and reads no saved run', async t => {
  const on = await world(t, { runs: [run(1), run(2)] }), one = await on.bindRow('하나'), many = await on.bindRow('여럿'), none = await on.bindRow('없음');
  on.store.rememberTurn(SCOPE, 'local-run-1', one); on.store.rememberTurn(SCOPE, 'local-run-1', many); on.store.rememberTurn(SCOPE, 'local-run-2', many);
  const shown = (await on.state()).body.rows; const by = id => shown.find(row => row.id === id);
  assert.deepEqual(by(one).source, { conversationId: ROUTE.conversationId, answerId: `${ROUTE.conversationId}/run-1` });
  assert.equal('source' in by(many), false); assert.equal('source' in by(none), false);
  assert.deepEqual(Object.keys(by(none)).sort(), ['automatic', 'id', 'label']);
  // Off: the same stored facts, the same rows without any source key, and answerRuns is never called.
  const offState = await world(t, { flag: false, runs: [run(1)] }), id = await offState.bindRow('끔'); offState.store.rememberTurn(SCOPE, 'local-run-1', id);
  const res = await offState.state(); assert.equal(res.status, 200);
  assert.deepEqual(res.body.rows.map(row => [row.id, 'source' in row]), [[id, false]]); assert.deepEqual(Object.keys(res.body.rows[0]).sort(), ['automatic', 'id', 'label']); assert.equal(offState.calls.runs, 0);
  // A failing saved-run read leaves the panel rows intact, with no source.
  const failing = await world(t, { runs: null }); const fid = await failing.bindRow('오류'); failing.store.rememberTurn(SCOPE, 'local-run-1', fid);
  Object.defineProperty(failing, 'runs', { get() { throw new Error('store closed'); } });
  const failed = await failing.state(); assert.equal(failed.status, 200); assert.deepEqual(failed.body.rows.map(row => 'source' in row), [false]);
});

// ---- the panel ----
function fakeEl(tag, props = {}, ...children) {
  const node = { tag, props, children: [], listeners: {}, isConnected: true, dataset: {}, classList: { add() {} },
    addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); }, appendChild(c) { this.children.push(c); return c; }, append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; }, remove() { this.isConnected = false; }, focus() {}, setAttribute() {},
    get textContent() { return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }, set textContent(v) { this.children = [v]; } };
  for (const c of children.flat()) if (c != null && c !== false) node.children.push(c);
  return node;
}
const findAll = (node, test, out = []) => { if (node && typeof node === 'object') { if (test(node)) out.push(node); for (const c of node.children || []) findAll(c, test, out); } return out; };
async function mount({ rows, openSource }) {
  const calls = { opened: [], closed: [] };
  const request = async action => action === 'state' ? { captures: [], rows, decisionMode: 'on' } : {};
  const host = fakeEl('div');
  host.appendChild = c => { host.children.push(c); return c; };
  const panel = Evidence.mountEvidencePanel({ el: fakeEl, host, request, current: () => true, close: v => calls.closed.push(v), agentName: '하나', openSource: openSource ? s => calls.opened.push(s) : undefined });
  panel.isConnected = true;
  await wait(); await wait();
  return { panel, calls };
}
const rowNodes = panel => findAll(panel, n => n.props?.['data-eg-memory'] === undefined && n.props?.data?.egMemory === 'read');

test('panel: a row with a source gets one quiet link; no source or no opener leaves the row as it was', async () => {
  const src = { conversationId: 'c1', answerId: 'c1/r1' };
  const { panel, calls } = await mount({ rows: [{ id: 'memrow:a', label: '장부 3행', automatic: true, source: src }, { id: 'memrow:b', label: '다른 행', automatic: false }], openSource: true });
  const links = findAll(panel, n => n.props?.role === 'link');
  assert.equal(links.length, 1, 'only the row with a source');
  const [link] = links;
  assert.match(link.props.class, /\begd-codex-receipt-link\b/); assert.equal(link.props.tabindex, '0'); assert.equal(link.props.title, Evidence.MEMORY_SOURCE_LINK_TEXT);
  assert.equal(link.props['aria-label'], Evidence.MEMORY_SOURCE_LINK_TEXT); assert.equal(link.textContent, Evidence.MEMORY_SOURCE_LINK_GLYPH);
  assert.equal(findAll(panel, n => n.tag === 'button' && n.props?.data?.egMemory === 'read').length, 2, 'both rows keep their own read button');
  // Click, Enter and Space each close the panel first and then open the answer; other keys do nothing.
  let stopped = 0; const ev = key => ({ key, stopPropagation() { stopped += 1; }, preventDefault() {} });
  link.listeners.click[0](ev('x')); assert.deepEqual(calls.opened, [src]); assert.deepEqual(calls.closed, [false]);
  link.listeners.keydown[0](ev('Enter')); link.listeners.keydown[0](ev(' ')); link.listeners.keydown[0](ev('a'));
  assert.equal(calls.opened.length, 3); assert.equal(stopped, 3);
  // No opener (flag off on the screen): the rows are drawn without any link, whatever the data says.
  const off = await mount({ rows: [{ id: 'memrow:a', label: '장부 3행', automatic: true, source: src }], openSource: false });
  assert.equal(findAll(off.panel, n => n.props?.role === 'link').length, 0);
  assert.equal(findAll(off.panel, n => n.props?.class === 'egd-memory-source-row').length, 0);
  // A malformed source is no source.
  for (const bad of [{ conversationId: '', answerId: 'x' }, { conversationId: 'x' }, { conversationId: 1, answerId: 'x' }, 'c1/r1', null]) assert.equal(Evidence.rowSource({ source: bad }), null);
  assert.deepEqual(Evidence.rowSource({ source: { ...src, extra: 1 } }), src);
});

// ---- the surface section ----
function harness({ capability }) {
  const state = { codex: {} }, revealed = [];
  const fns = new Function('state', 'revealChatAnswer', `${section(js)}\nreturn { bridgeMemorySourceField, memSourceOpen };`)(state, source => { revealed.push(source); return true; });
  Object.assign(state.codex, fns.bridgeMemorySourceField({ capabilities: capability ? { memorySourceLink: true } : {} }));
  return { state, fns, revealed };
}
test('surface section: no key and no opener without the capability; with it the opener calls revealChatAnswer with the two ids', () => {
  const off = harness({ capability: false });
  assert.equal('memorySourceUi' in off.state.codex, false); assert.equal(off.fns.memSourceOpen(), undefined);
  const on = harness({ capability: true });
  assert.equal(on.state.codex.memorySourceUi, true);
  on.fns.memSourceOpen()({ conversationId: 'c1', answerId: 'c1/r1' }); assert.deepEqual(on.revealed, [{ conversationId: 'c1', answerId: 'c1/r1' }]);
  Object.assign(on.state.codex, on.fns.bridgeMemorySourceField({ capabilities: { memorySourceLink: 'on' } })); assert.equal(on.state.codex.memorySourceUi, false, 'only the exact capability turns it on');
  assert.equal(on.fns.memSourceOpen(), undefined);
});

test('static: hooks, the capability line, the CSS block inside the look before REVEAL, the section only reads', () => {
  assert.equal(js.split(FIELD_HOOK).length - 1, 2); assert.equal(js.split(OPEN_HOOK).length - 1, 1);
  assert.equal(bridge.split(CAP_LINE).length - 1, 1); assert.equal(bridge.split('EGDESK_MEMORY_SOURCE_LINK').length - 1, 3, 'a comment, the route option and the capability');
  assert.equal(bridge.split("sourceLink: () => isDefaultOnFlag(process.env.EGDESK_MEMORY_SOURCE_LINK)").length - 1, 1);
  const begin = css.indexOf('/* EGD-DESIGN-V9-MEMSOURCE-BEGIN */'), end = css.indexOf('/* EGD-DESIGN-V9-MEMSOURCE-END */'), reveal = css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */');
  assert.ok(begin > 0 && end > begin && reveal > end, 'inside the look, before REVEAL');
  const block = css.slice(begin, end);
  const selectors = block.replace(/\/\*[\s\S]*?\*\//g, '').split('{').slice(0, -1).map(part => part.split('}').pop().trim());
  assert.ok(selectors.length > 0 && selectors.every(sel => sel.trim().startsWith(':root.egd-design-virtual')), 'every selector starts with the look');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b|\brgba?\(/, 'no colour literals');
  const body = section(js); assert.doesNotMatch(body, /classList|setAttribute|setTimeout|setInterval|appendChild|createElement|fetch\(/);
});

test('off identity: outside the marked ranges and hook lines the files equal the base commit', t => {
  const strip = (text, ranges) => { let out = text; for (const [b, e] of ranges) { const i = out.indexOf(b); if (i < 0) continue; const j = out.indexOf(e, i); out = out.slice(0, i) + out.slice(j + e.length); } return out; };
  const baseJs = gitFile(BASE_COMMIT, JS_REL), baseCss = gitFile(BASE_COMMIT, CSS_REL), baseBridge = gitFile(BASE_COMMIT, BRIDGE_REL);
  if (baseJs === null || baseCss === null || baseBridge === null) return t.skip('base commit not in this checkout');
  // After the merge the working tree also carries other lanes: this lane's own commit is compared with the base (git show, never the working tree).
  const LANE_COMMIT = '209a455f';
  const js = gitFile(LANE_COMMIT, JS_REL), css = gitFile(LANE_COMMIT, CSS_REL), bridge = gitFile(LANE_COMMIT, BRIDGE_REL);
  if (js === null || css === null || bridge === null) return t.skip('lane commit not in this checkout');
  assert.equal(strip(js, [[JS_BEGIN, JS_END]]).split(FIELD_HOOK).join('').replace(OPEN_HOOK, ''), baseJs);
  assert.equal(css.replace(/\/\* EGD-DESIGN-V9-MEMSOURCE-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-MEMSOURCE-END \*\/\n/, ''), baseCss);
  const stripped = bridge.replace(LANE_CAP_LINE, '').replace("        // Flag EGDESK_MEMORY_SOURCE_LINK (default off): a '기억 근거' row that was delivered to exactly one saved answer links back to that answer.\n", '')
    .replace(", sourceLink: () => process.env.EGDESK_MEMORY_SOURCE_LINK === 'on' })", ' })');
  assert.equal(stripped, baseBridge);
  // The route, the store and the panel module: the new names are the only difference (the base has none of them).
  for (const rel of ['helper/egdesk-memory-http.mjs', 'helper/egdesk-memory-evidence.mjs', 'overlay/resources/EGDeskMemoryEvidence.sys.mjs', 'helper/codex-chat-runtime.mjs']) {
    const base = gitFile(BASE_COMMIT, rel); assert.ok(base !== null);
    assert.doesNotMatch(base, /MEMSOURCE2|memorySourceFor|onlyUsedRun|rowSource/);
  }
  const baseHttp = gitFile(BASE_COMMIT, 'helper/egdesk-memory-http.mjs'), http = read('helper/egdesk-memory-http.mjs');
  assert.ok(http.includes(baseHttp.split('export function createMemoryEvidenceHttpHandler')[0].trimEnd().split('\n').slice(0, 3).join('\n')));
});

test('hygiene: added lines have no em dash, no home path, no email', t => {
  const files = [CSS_REL, JS_REL, BRIDGE_REL, 'helper/egdesk-memory-http.mjs', 'helper/egdesk-memory-evidence.mjs', 'helper/codex-chat-runtime.mjs', 'overlay/resources/EGDeskMemoryEvidence.sys.mjs'];
  if (gitFile(BASE_COMMIT, JS_REL) === null) return t.skip('base commit not in this checkout');
  for (const rel of files) {
    const baseLines = new Set(gitFile(BASE_COMMIT, rel).split('\n'));
    const added = read(rel).split('\n').filter(line => !baseLines.has(line));
    for (const line of added) {
      assert.doesNotMatch(line, /\u2014/, `${rel}: em dash`); assert.doesNotMatch(line, /\/Users\/|\/home\//, `${rel}: path`);
      assert.doesNotMatch(line, /[\w.+-]+@[\w-]+\.[\w.]+/, `${rel}: email`);
    }
  }
});
