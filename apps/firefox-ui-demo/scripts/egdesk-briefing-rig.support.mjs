// Support module (not a test): host rig for Answer Briefing journeys. ONE credential store, mode, budget and calibration log behind the production
// Board/Decisions HTTP handler; provider fetch is a synthetic script (key egd-synthetic-not-a-key-0004, no network). Copied from the cycle-6 flow test and
// extended with the reuse judge's answers (component_<alias> choices, new_<part> predicates).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONTEXT_TOOL_SPECS } from '../helper/egdesk-context-runtime.mjs';
import { createBoardPresentationHttpHandler } from '../helper/egdesk-board-presentation-http.mjs';
import { createDecisionHttpHandler } from '../helper/egdesk-decision-http.mjs';
import { createDecisionBudget, DECISION_MODEL } from '../helper/egdesk-decision-client.mjs';
import { openCalibrationLog } from '../helper/egdesk-decision-calibration-log.mjs';

export const KEY = 'egd-synthetic-not-a-key-0004';
const SYNTHETIC_PORT = 49218;
const RESERVED_LIVE_PORTS = new Set([39218, 39219, 2828, 6000]);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isInside(child, parent) {
  const norm = p => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);
  return norm(child) === norm(parent) || norm(child).startsWith(norm(parent) + path.sep);
}

function createIsolatedRigDir(t) {
  const tmpRoot = realpathSync.native(os.tmpdir());
  const homeDir = os.homedir();
  const liveRoots = [
    path.join(homeDir, 'Library', 'Application Support', 'eg-desk'),
    path.join(homeDir, 'Library', 'Application Support', 'Firefox'),
    path.join(homeDir, '.config', 'eg-desk'),
    path.join(homeDir, '.mozilla', 'firefox'),
  ].map(p => path.resolve(p));
  assert.ok(!liveRoots.some(root => isInside(tmpRoot, root)), 'TMPDIR must not point inside live user app data');
  const dir = mkdtempSync(path.join(tmpRoot, 'egdesk-briefing-flow-'));
  chmodSync(dir, 0o700);
  if (t && typeof t.after === 'function') {
    t.after(() => {
      assert.match(path.basename(dir), /^egdesk-briefing-flow-/);
      rmSync(dir, { recursive: true, force: true });
    });
  }
  return dir;
}

// the schema of the EXISTING publish tool: a proposal must fit it, nothing new
export function fits(schema, value, at = 'args') {
  assert.ok(schema && typeof schema === 'object' && typeof schema.type === 'string', `${at} schema must declare a type`);
  if (schema.type === 'object') {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), at + ' is an object');
    for (const k of schema.required || []) assert.ok(Object.hasOwn(value, k), `${at}.${k} required`);
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    for (const k of Object.keys(value)) {
      assert.ok(!FORBIDDEN_KEYS.has(k), `${at}.${k} forbidden key`);
      if (schema.additionalProperties === false) assert.ok(Object.hasOwn(props, k), `${at}.${k} not allowed`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (Object.hasOwn(props, k)) fits(props[k], v, `${at}.${k}`);
    }
  } else if (schema.type === 'array') {
    assert.ok(Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity), at + ' array bounds');
    for (let i = 0; i < value.length; i++) {
      assert.ok(i in value, `${at}[${i}] sparse array hole`);
      if (schema.items) fits(schema.items, value[i], `${at}[${i}]`);
    }
  } else if (schema.type === 'string') {
    assert.equal(typeof value, 'string', at);
    if (schema.enum) assert.ok(schema.enum.includes(value), at + ' enum');
  } else if (schema.type === 'integer') {
    assert.ok(Number.isSafeInteger(value), at);
  } else if (schema.type === 'number') {
    assert.ok(typeof value === 'number' && Number.isFinite(value), at);
  } else if (schema.type === 'boolean') {
    assert.equal(typeof value, 'boolean', at);
  } else {
    assert.fail(`${at} unsupported schema type ${schema.type}`);
  }
}
export const publishSchema = CONTEXT_TOOL_SPECS.find(t => t.name === 'egdesk_publish_briefing_multi').inputSchema;

function assertUnitProb(p, label) {
  assert.ok(typeof p === 'number' && Number.isFinite(p) && p >= 0 && p <= 1, `${label} probability must be in [0, 1]`);
  return p;
}

function own(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

// ---------------- host rig ----------------
export function answerFor(body, script, n) {
  assert.ok(body && Array.isArray(body.questions), 'body.questions must be an array');
  const rawStep = typeof script === 'function' ? script(n, body) : script;
  const step = rawStep && typeof rawStep === 'object' ? rawStep : {};
  return body.questions.map(q => {
    if (q.name === 'placement') {
      const p = step.placement ?? { value: 'board', p: .9 };
      const prob = assertUnitProb(p.p, 'placement');
      return { name: 'placement', type: 'choice', choice: p.value, confidence: prob, probabilities: [{ value: p.value, probability: prob }, { value: p.value === 'board' ? 'bubble' : 'board', probability: 1 - prob }] };
    }
    if (q.name.startsWith('component_')) {
      const alias = q.name.slice(10);
      const d = own(step.components, alias) ?? { value: 'irrelevant', p: .9 };
      const prob = assertUnitProb(d.p, q.name);
      const choices = Array.isArray(q.choices) ? q.choices.map(c => c.value) : [];
      const other = choices.find(v => v !== d.value);
      const probs = other !== undefined ? [{ value: d.value, probability: prob }, { value: other, probability: 1 - prob }] : [{ value: d.value, probability: prob }];
      return { name: q.name, type: 'choice', choice: d.value, confidence: prob, probabilities: probs };
    }
    if (q.name.startsWith('new_')) {
      const rawP = own(step.parts, q.name.slice(4));
      return { name: q.name, type: 'predicate', probability: assertUnitProb(rawP === undefined ? .05 : rawP, q.name) };
    }
    if (q.type === 'predicate') {
      const rawP = q.name === 'understandable' ? step.u : own(step.issues, q.name.replace(/^issue_/, ''));
      return { name: q.name, type: 'predicate', probability: assertUnitProb(rawP === undefined ? .05 : rawP, q.name) };
    }
    const values = Array.isArray(q.choices) ? q.choices.map(c => c.value) : [];
    const pick = step.where?.value && values.includes(step.where.value) ? step.where.value : 'none';
    const prob = assertUnitProb(step.where?.p === undefined ? .5 : step.where.p, q.name);
    const other = values.find(v => v !== pick);
    const probs = other !== undefined ? [{ value: pick, probability: prob }, { value: other, probability: 1 - prob }] : [{ value: pick, probability: prob }];
    return { name: q.name, type: 'choice', choice: pick, confidence: prob, probabilities: probs };
  });
}

export function rig(t, { mode = 'on', script, cap = 100000, hang = false, handlerOptions = {} } = {}) {
  assert.ok(Number.isSafeInteger(cap) && cap >= 0, 'cap must be a non-negative safe integer');
  const port = handlerOptions?.port ?? SYNTHETIC_PORT;
  assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535 && !RESERVED_LIVE_PORTS.has(port), `refusing reserved live port ${port}`);
  const dir = createIsolatedRigDir(t);
  const S = { key: KEY, mode };
  const store = { status: 'configured', writable: true, getApiKey: () => S.key, savedAt: () => 17, hint: () => null, save: k => { S.key = k; return true; }, clear: () => { S.key = null; return true; } };
  const modeStore = { get mode() { return S.mode; }, saved: true, persisted: true, save: m => { S.mode = m; return true; } };
  const budget = createDecisionBudget({ monthlyInputTokenCap: cap });
  const calibration = openCalibrationLog({ dataDir: path.join(dir, 'settings'), log() {} });
  const calls = [];
  const provider = async (_u, init) => {
    const body = JSON.parse(init.body); calls.push(body);
    if (hang) {
      if (init?.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      return new Promise((_, reject) => {
        if (!init?.signal) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
    }
    return Response.json({ answers: answerFor(body, script, calls.length - 1), usage: { input_tokens: 11 } });
  };
  const board = createBoardPresentationHttpHandler({ credentials: store, getMode: () => modeStore.mode, budget, fetchImpl: provider, calibrationLog: calibration, port, ...handlerOptions });
  const settings = createDecisionHttpHandler({ store, mode: modeStore, model: DECISION_MODEL, budget, port, verifyKey: async () => ({ status: 'verified' }), boardPresentation: board });
  const originHost = `127.0.0.1:${port}`;
  const http = async (method, p, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { url: p, method, headers: { host: originHost, origin: 'chrome://browser', 'content-type': 'application/json' } });
    const res = Object.assign(new EventEmitter(), {
      status: 200,
      body: null,
      writableEnded: false,
      setHeader() {},
      writeHead(s) { this.status = s; },
      end(j) {
        if (j === undefined || j === null || j === '') this.body = null;
        else { try { this.body = JSON.parse(j); } catch { this.body = String(j); } }
        this.writableEnded = true;
        this.emit('finish');
      },
    });
    const url = new URL(p, `http://${originHost}`);
    assert.equal(await settings(req, res, url) || await board(req, res, url), true, p);
    return { status: res.status, body: res.body };
  };
  const route = root => ({ prepare: async dto => (await http('POST', `${root}/prepare`, dto)).body, run: async ticket => (await http('POST', `${root}/run`, { ticket, confirm: true })).body, cancel: async ticket => (await http('POST', `${root}/cancel`, { ticket })).body });
  return { S, calls, budget, calibration, http, board, decide: { placement: route('/decision/briefing-placement'), reuse: route('/decision/briefing-reuse'), check: route('/decision/briefing-check') } };
}
export const engineOf = (log, fn) => {
  assert.ok(Array.isArray(log), 'log must be an array');
  assert.equal(typeof fn, 'function', 'fn must be a function');
  return async request => { log.push(request); return fn(request, log.length - 1); };
};
