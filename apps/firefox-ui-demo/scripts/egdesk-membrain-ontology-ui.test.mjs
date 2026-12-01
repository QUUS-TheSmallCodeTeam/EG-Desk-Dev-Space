import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs';
import { objectParticle } from '../helper/egdesk-membrain-ontology.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
const marked = { id: 'decision-context-x', kind: 'decisionContext', detail: { timelineUpdate: true } };
const run = (extra = {}) => ({ status: 'completed', conversationId: 'c', runId: 'r', answerId: 'a', activities: [marked], ...extra });
const messages = [{ role: 'user', text: '회사 서버를 서버 랙으로 옮겼어' }, { role: 'assistant', text: '네' }];

test('the request exists only for a finished, marked run with the person\'s message (no word matching)', () => {
  assert.deepEqual(M.proposeRequest({ run: run(), messages }), { message: '회사 서버를 서버 랙으로 옮겼어', turn: { conversationId: 'c', runId: 'r', answerId: 'a' } });
  assert.equal(M.proposeRequest({ run: run({ activities: [{ kind: 'decisionContext', detail: {} }] }), messages }), null); // not marked by the decision model
  assert.equal(M.proposeRequest({ run: run({ status: 'running' }), messages }), null);
  assert.equal(M.proposeRequest({ run: run({ answerId: null }), messages }), null);
  assert.equal(M.proposeRequest({ run: run(), messages: [{ role: 'assistant', text: 'x' }] }), null);
  assert.equal(M.proposeRequest({ run: run({ activities: [{ kind: 'plan', detail: { timelineUpdate: true } }] }), messages }), null);
  assert.equal(M.membrainUiEnabled({ capabilities: {} }), false);
  assert.equal(M.membrainUiEnabled({ capabilities: { membrainOntology: true } }), true);
});

test('chip view: the bridge sentence, one confirm button, a close; running; done with undo; failure with the existing sentence', () => {
  const p = M.entryFromPropose({ status: 'proposal', proposalId: 'p', confirmText: '"회사 서버 · 미래"를 현재 상태로 올릴까요? …' });
  assert.deepEqual(M.chipView(p), { text: '"회사 서버 · 미래"를 현재 상태로 올릴까요? …', tone: 'ask', buttons: [{ id: 'confirm', label: '확인' }, { id: 'dismiss', label: '닫기' }] });
  assert.deepEqual(M.entryFromPropose({ status: 'none' }), { status: 'none' });
  assert.equal(M.chipView({ status: 'none' }), null); assert.equal(M.chipView({ status: 'proposing' }), null); assert.equal(M.chipView({ status: 'dismissed' }), null);
  assert.equal(M.chipView({ status: 'running' }).text, '반영 중…');
  assert.deepEqual(M.chipView({ status: 'done', changeId: 'c' }).buttons.map(b => b.label), ['되돌리기', '닫기']);
  assert.equal(M.chipView({ status: 'failed', reason: 'engine_failed' }).text, '저장하지 못했습니다. 다시 시도하세요.');
});

function bridge(script) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push([init.method || 'GET', url.replace('http://127.0.0.1:39218/ontology/transitions/', '').replace('chrome://userchrome/content/', ''), init.body ? JSON.parse(init.body) : null, init.headers || null]);
    const key = (init.method || 'GET') + ' ' + url.split('/').slice(-1)[0].replace(/job-.*/, 'job');
    const body = url.startsWith('chrome:') ? { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) } : script(key);
    return { ok: body !== null, json: async () => body };
  };
  return { fetch, calls };
}
test('controller: propose once, confirm, poll the job, refresh the open ontology window; no auth leaks into the entry', async () => {
  let redraws = 0, refreshed = 0, jobReads = 0;
  const { fetch, calls } = bridge(key => ({ 'POST propose': { status: 'proposal', proposalId: 'p1', confirmText: 'T' }, 'POST confirm': { status: 'running', jobId: 'job-1' },
    'GET job': ++jobReads < 2 ? { status: 'running' } : { status: 'done', changeId: 'chg-1' }, 'POST revert': { status: 'reverted' } })[key]);
  const c = M.createMembrainController({ fetch, invalidate: () => redraws++, refreshOntology: () => refreshed++, sleep: async () => {} });
  const req = M.proposeRequest({ run: run(), messages });
  await Promise.all([c.ensure('k', req), c.ensure('k', req)]);
  assert.equal(calls.filter(x => x[1] === 'propose').length, 1);
  assert.equal(c.entry('k').status, 'proposal');
  assert.equal(calls.find(x => x[1] === 'propose')[3]['X-EGDesk-Ontology-Token'], 'b'.repeat(64));
  await c.confirm('k', req.turn);
  assert.deepEqual(c.entry('k'), { status: 'done', changeId: 'chg-1' });
  assert.equal(refreshed, 1);
  assert.deepEqual(calls.find(x => x[1] === 'confirm')[2], { proposalId: 'p1', turn: req.turn });
  await c.undo('k');
  assert.equal(c.entry('k').status, 'dismissed'); assert.equal(refreshed, 2);
  assert.ok(redraws >= 4);
});
test('controller: a failed job or an unreachable bridge shows the short failure; nothing proposed shows nothing; close hides', async () => {
  const failing = bridge(key => ({ 'POST propose': { status: 'proposal', proposalId: 'p', confirmText: 'T' }, 'POST confirm': { status: 'running', jobId: 'job-9' }, 'GET job': { status: 'failed', reason: 'engine_failed' } })[key]);
  const c = M.createMembrainController({ fetch: failing.fetch, sleep: async () => {} });
  await c.ensure('k', M.proposeRequest({ run: run(), messages })); await c.confirm('k', {});
  assert.deepEqual(c.entry('k'), { status: 'failed', reason: 'engine_failed' }); assert.equal(M.chipView(c.entry('k')).tone, 'error');
  const none = M.createMembrainController({ fetch: bridge(() => ({ status: 'none' })).fetch });
  await none.ensure('k', M.proposeRequest({ run: run(), messages })); assert.equal(M.chipView(none.entry('k')), null);
  const down = M.createMembrainController({ fetch: bridge(() => null).fetch });
  await down.ensure('k', M.proposeRequest({ run: run(), messages })); assert.equal(M.chipView(down.entry('k')), null);
  const d = M.createMembrainController({ fetch: bridge(() => ({ status: 'proposal', proposalId: 'p', confirmText: 'T' })).fetch });
  await d.ensure('k', M.proposeRequest({ run: run(), messages })); d.dismiss('k'); assert.equal(M.chipView(d.entry('k')), null);
});

test('particle helper follows the last syllable; other endings keep the old form', () => {
  assert.equal(objectParticle('회사 서버 · 미래'), '를'); assert.equal(objectParticle('v2 배포안'), '을'); assert.equal(objectParticle('전산'), '을');
  assert.equal(objectParticle('A사'), '를'); assert.equal(objectParticle('v2'), '을(를)'); assert.equal(objectParticle(''), '을(를)');
});

test('bridge marks the activity only with the flag key: flag off, the row is exactly as before', () => {
  const emitted = [];
  const make = membrainOntology => ({ decisionContext: membrainOntology ? { membrainOntology } : {}, recordCalibration() {}, callLog: () => null,
    put() {}, emit: (r, name, activity) => emitted.push(activity) });
  const result = answerType => ({ status: 'ready', selected: [], answerType, receipt: null });
  const note = (self, answerType) => CodexChatRuntime.prototype.noteDecisionContext.call(self, { answerId: 'a', requestId: 'q' }, { mode: 'on', result: result(answerType) });
  note(make(null), 'timeline_update'); note(make(() => true), 'answer'); note(make(() => true), 'timeline_update');
  assert.equal(emitted[0].detail.timelineUpdate, undefined, 'flag off');
  assert.equal(emitted[1].detail.timelineUpdate, undefined, 'another answer_type');
  assert.equal(emitted[2].detail.timelineUpdate, true);
  const off = JSON.stringify(emitted[0].detail), same = JSON.stringify({ ...emitted[1].detail });
  assert.equal(off, same);
  assert.match(server, /process\.env\.EGDESK_MEMBRAIN_ONTOLOGY === 'on' \? \{ membrainOntology: \(\) => true \}/);
});

test('screen: the chip is behind the capability and uses only the module; the graph keeps working with membrainLog', () => {
  assert.match(source, /if \(codex\.membrainOntologyUi === true && run\) \{/);
  assert.match(source, /membrainOntologyUi: bridgeState\?\.capabilities\?\.membrainOntology === true/);
  // EGDESK_CHAT_SETTINGS_BY_TALK adds a second (flag-gated) import of the same module; the membrain chip itself still imports it once.
  // EGDESK_RUN_PROJECT_BY_TALK (round n) adds a third (flag-gated) import of the same module: its pure rules are read outside the render block (the input tray and the send).
  assert.equal((source.match(/EGDeskMembrainOntology\.sys\.mjs/g) || []).length, 3);
  const zone = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8');
  const start = zone.indexOf('function validateOntologyGraph'); const fn = new Function(`const ONTOLOGY_GRAPH_SCHEMA_VERSION = 3; ${zone.slice(start, zone.indexOf('\n  }', start) + 4)}; return validateOntologyGraph;`)();
  const graph = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));
  assert.equal(fn({ ...graph, membrainLog: [{ changeId: 'x', changes: [] }] }).membrainLog.length, 1);
  // round l (L109): the window reads the log only behind the bridge's windowLog mark (flag EGDESK_ONTOLOGY_WINDOW_LOG); every read sits in the marked block or the panel it feeds
  assert.equal(zone.split('\n').filter(line => /membrainLog/.test(line) && !/^\s*\/\//.test(line)).every(line => /graph\??\.membrainLog/.test(line)), true);
  assert.match(zone, /if \(graph\?\.windowLog === true\) appendWindowLog\(/);
});

test('round j iso: the job poll waits with a timer that exists where it runs (no bare setTimeout in the system module; the screen passes the window timer)', async () => {
  const mod = readFileSync(new URL('../overlay/resources/EGDeskMembrainOntology.sys.mjs', import.meta.url), 'utf8');
  assert.equal(/(^|[^.\w])setTimeout\(/m.test(mod.replace(/^\s*(\/\/|\*).*$/gm, '')), false, 'a bare setTimeout( call is undefined in a .sys.mjs scope');
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  assert.match(surface, /Membrain\.createMembrainController\(\{ fetch: \(\.\.\.args\) => fetch\(\.\.\.args\), sleep: ms => new Promise\(resolve => window\.setTimeout\(resolve, ms\)\)/);
  const waited = [];
  const systemScope = { ChromeUtils: { importESModule: url => (url === 'resource://gre/modules/Timer.sys.mjs' ? { setTimeout: (fn, ms) => { waited.push(ms); fn(); } } : null) } };
  await M.makeSleep(systemScope)(600);
  assert.deepEqual(waited, [600]);
  await M.makeSleep({})(600); // neither timer: resolves at once instead of throwing
  const flow = [];
  const fetch = async url => { const u = String(url); flow.push(u.split('/').pop());
    if (!u.includes('/ontology/transitions/')) return { ok: true, json: async () => ({ version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }) };
    if (u.endsWith('/propose')) return { ok: true, json: async () => ({ status: 'proposal', proposalId: 'p1', confirmText: 'T' }) };
    if (u.endsWith('/confirm')) return { ok: true, json: async () => ({ status: 'running', jobId: 'j1' }) };
    return { ok: true, json: async () => ({ status: 'done', jobId: 'j1', changeId: 'c1' }) }; };
  const c = M.createMembrainController({ fetch, sleep: M.makeSleep(systemScope) });
  await c.ensure('k', { message: 'm', turn: {} });
  await c.confirm('k', {});
  assert.deepEqual(c.entry('k'), { status: 'done', changeId: 'c1' });
});

test('L101 create: the screen asks for a proposal on every finished turn only while the bridge lists membrainCreate; default stays marked-only', () => {
  const unmarked = run({ activities: [{ kind: 'decisionContext', detail: {} }] });
  assert.equal(M.proposeRequest({ run: unmarked, messages }), null);
  assert.equal(M.proposeRequest({ run: unmarked, messages, create: false }), null);
  assert.deepEqual(M.proposeRequest({ run: unmarked, messages, create: true }), { message: '회사 서버를 서버 랙으로 옮겼어', turn: { conversationId: 'c', runId: 'r', answerId: 'a' } });
  assert.equal(M.proposeRequest({ run: run({ status: 'running' }), messages, create: true }), null);
  assert.equal(M.proposeRequest({ run: run({ answerId: null }), messages, create: true }), null);
  assert.equal(M.membrainCreateEnabled({ capabilities: {} }), false);
  assert.equal(M.membrainCreateEnabled({ capabilities: { membrainOntology: true } }), false);
  assert.equal(M.membrainCreateEnabled({ capabilities: { membrainCreate: true } }), true);
  assert.match(source, /membrainCreateUi: bridgeState\?\.capabilities\?\.membrainCreate === true/);
  assert.match(source, /Membrain\.proposeRequest\(\{ run, messages: activeThread\.messages, create: codex\.membrainCreateUi === true \}\)/);
  assert.match(server, /createEnabled: \(\) => process\.env\.EGDESK_MEMBRAIN_CREATE === 'on'/);
  assert.match(server, /membrainOntology && process\.env\.EGDESK_MEMBRAIN_CREATE === 'on' \? \{ membrainCreate: true \} : \{\}/);
});
