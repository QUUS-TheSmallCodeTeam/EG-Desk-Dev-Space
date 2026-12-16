// Cycle U6 (final-scripts-and-helper-rewrite-hygiene-1216) pure-Node regression suite.
// 임시 이름(승인 대기): egdesk-final-scripts-and-helper-rewrite-hygiene-1216.test.mjs
// Covers all 12 modified files (11 scripts + helper/egdesk-real-engine-rewrite.mjs).
// Zero Firefox launches, zero live ports, zero live app-data touches; cleans up all temp dirs/servers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const NODE_BIN = process.execPath;
const PY_BIN = fs.existsSync('/opt/anaconda3/bin/python3') ? '/opt/anaconda3/bin/python3' : 'python3';

function makeTmpDir(t, prefix = 'egd-u6-') {
  const base = fs.realpathSync('/private/tmp');
  const dir = fs.mkdtempSync(path.join(base, prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function isolatedEnv(tmpHome, extra = {}) {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: tmpHome,
    TMPDIR: '/private/tmp',
    PYTHONDONTWRITEBYTECODE: '1',
    EGDESK_FIREFOX_BIN: '/nonexistent',
    ...extra,
  };
}

function runNodeScript(relName, args = [], { env, cwd = APP_DIR } = {}) {
  return spawnSync(NODE_BIN, [path.join(HERE, relName), ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
}

function runPyScript(relName, args = [], { env, cwd = APP_DIR } = {}) {
  return spawnSync(PY_BIN, [path.join(HERE, relName), ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
}

function runPyScriptAsync(relName, args = [], { env, cwd = APP_DIR } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(PY_BIN, [path.join(HERE, relName), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function importMjsSubprocess(relName, env) {
  const url = pathToFileURL(path.join(HERE, relName)).href;
  return spawnSync(NODE_BIN, ['--input-type=module', '-e', `await import(${JSON.stringify(url)}); console.log('IMPORT_OK');`], {
    cwd: APP_DIR,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
}

function importPySubprocess(relName, env) {
  const file = path.join(HERE, relName);
  const code = `import importlib.util; s = importlib.util.spec_from_file_location('m', ${JSON.stringify(file)}); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); print('PY_IMPORT_OK')`;
  return spawnSync(PY_BIN, ['-c', code], {
    cwd: APP_DIR,
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
}

function rdpFrame(obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  return Buffer.concat([Buffer.from(`${buf.length}:`, 'ascii'), buf]);
}

async function startMockRdpServer(t, evalReply) {
  const server = net.createServer((socket) => {
    socket.write(rdpFrame({ from: 'root', applicationType: 'browser', traits: {} }));
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const colon = buf.indexOf(58);
        if (colon < 0) break;
        const len = Number.parseInt(buf.subarray(0, colon).toString('ascii'), 10);
        if (!Number.isFinite(len) || buf.length < colon + 1 + len) break;
        const msg = JSON.parse(buf.subarray(colon + 1, colon + 1 + len).toString('utf8'));
        buf = buf.subarray(colon + 1 + len);
        if (msg.type === 'listProcesses') {
          socket.write(rdpFrame({ from: 'root', processes: [{ actor: 'server0.conn0.processDescriptor1', isParent: true }] }));
        } else if (msg.type === 'getTarget') {
          socket.write(rdpFrame({ from: msg.to, process: { consoleActor: 'server0.conn0.consoleActor2' } }));
        } else if (msg.type === 'evaluateJSAsync') {
          if (evalReply) socket.write(rdpFrame(evalReply));
          socket.end();
        }
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(() => resolve())));
  return server.address().port;
}

async function getClosedLocalPort() {
  const srv = net.createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

// ============================================================================
// 1. rdp-run-file.py
// ============================================================================

test('1a. rdp-run-file.py: removes hardcoded live port 6000, blocks live ports, requires explicit port, defaults dry-run', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const src = fs.readFileSync(path.join(HERE, 'rdp-run-file.py'), 'utf8');
  assert.doesNotMatch(src, /HOST,\s*PORT\s*=\s*['"]127\.0\.0\.1['"],\s*6000/);
  assert.match(src, /EGDESK_RDP_PORT/);

  const imp = importPySubprocess('rdp-run-file.py', env);
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'PY_IMPORT_OK');

  const jsFile = path.join(tmp, 'sample.js');
  fs.writeFileSync(jsFile, '1 + 1;\n', { mode: 0o600 });

  // No --port and no EGDESK_RDP_PORT must fail (never fall back to live 6000)
  const noPort = runPyScript('rdp-run-file.py', [jsFile], { env });
  assert.notEqual(noPort.status, 0);

  // All reserved live ports must be blocked via both --port and EGDESK_RDP_PORT
  for (const livePort of ['6000', '2828', '39218', '39219']) {
    const r1 = runPyScript('rdp-run-file.py', ['--port', livePort, jsFile], { env });
    assert.notEqual(r1.status, 0, `must block --port ${livePort}`);
    const r2 = runPyScript('rdp-run-file.py', [jsFile], { env: isolatedEnv(tmp, { EGDESK_RDP_PORT: livePort }) });
    assert.notEqual(r2.status, 0, `must block EGDESK_RDP_PORT=${livePort}`);
  }

  // Dry-run by default without --run
  const dry = runPyScript('rdp-run-file.py', ['--port', '16055', jsFile], { env });
  assert.equal(dry.status, 0, dry.stderr);
  const parsed = JSON.parse(dry.stdout.trim());
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.port, 16055);
  assert.deepEqual(parsed.blockedLivePorts, [2828, 6000, 39218, 39219]);
});

test('1b. rdp-run-file.py: rejects symlinks, dangling symlinks, symlink ancestors, trailing slash, live paths, and invalid CLI', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const jsFile = path.join(tmp, 'ok.js');
  fs.writeFileSync(jsFile, '2 + 2;\n', { mode: 0o600 });

  const symJs = path.join(tmp, 'sym.js'); fs.symlinkSync(jsFile, symJs);
  const danglingJs = path.join(tmp, 'dangling.js'); fs.symlinkSync(path.join(tmp, 'nope.js'), danglingJs);
  const realDir = path.join(tmp, 'realdir'); fs.mkdirSync(realDir);
  fs.writeFileSync(path.join(realDir, 'a.js'), '3;\n');
  const linkDir = path.join(tmp, 'linkdir'); fs.symlinkSync(realDir, linkDir);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const liveJs = path.join(liveDir, 'probe.js'); fs.writeFileSync(liveJs, '1;\n');

  for (const badPath of [symJs, danglingJs, path.join(linkDir, 'a.js'), `${jsFile}/`, liveJs]) {
    const r = runPyScript('rdp-run-file.py', ['--port', '16056', badPath], { env });
    assert.equal(r.status, 2, `must reject path ${badPath} with exit 2 (got ${r.status}: ${r.stderr})`);
    assert.match(r.stderr, /symlink|trailing|live|regular|exist/i, `unexpected rejection reason for ${badPath}: ${r.stderr}`);
  }

  for (const badArgs of [
    ['--port', '0', jsFile],
    ['--port', '-1', jsFile],
    ['--port', 'NaN', jsFile],
    ['--port', 'Infinity', jsFile],
    ['--port', '0x1770', jsFile],
    ['--port', '--run', jsFile],
    ['--port', '16056', '--port', '16057', jsFile],
    ['--port', '16056', '--timeout', '0', jsFile],
    ['--port', '16056', '--unknown', jsFile],
    ['--port', '16056', jsFile, 'extra.js'],
  ]) {
    const r = runPyScript('rdp-run-file.py', badArgs, { env });
    assert.equal(r.status, 2, `must reject ${badArgs.join(' ')} with exit 2 (got ${r.status}: ${r.stderr})`);
    assert.match(r.stderr, /Invalid|Duplicate|Unknown|Unexpected|requires/i, `unexpected stderr: ${r.stderr}`);
  }
});

test('1c. rdp-run-file.py: --run evaluates against isolated mock RDP server, scrubs secrets, and fails closed on errors/exceptions', async (t) => {
  const tmp = makeTmpDir(t);
  const jsFile = path.join(tmp, 'eval.js');
  fs.writeFileSync(jsFile, '"hello";\n', { mode: 0o600 });

  const okPort = await startMockRdpServer(t, {
    from: 'server0.conn0.consoleActor2',
    type: 'evaluationResult',
    result: '안녕 sk-secret-token-123456789012',
    hasException: false,
  });
  const env = isolatedEnv(tmp, { OPENAI_API_KEY: 'sk-env-secret-must-redact-987654' });
  const okRes = await runPyScriptAsync('rdp-run-file.py', ['--port', String(okPort), '--run', jsFile], { env });
  assert.equal(okRes.status, 0, okRes.stderr);
  assert.match(okRes.stdout, /안녕 \[REDACTED\]/);
  assert.doesNotMatch(okRes.stdout, /sk-secret-token/);

  const excPort = await startMockRdpServer(t, {
    from: 'server0.conn0.consoleActor2',
    type: 'evaluationResult',
    hasException: true,
    exceptionMessage: 'ReferenceError: boom sk-secret-token-123456789012',
  });
  const excRes = await runPyScriptAsync('rdp-run-file.py', ['--port', String(excPort), '--run', jsFile], { env });
  assert.notEqual(excRes.status, 0, 'hasException must exit non-zero');
  assert.doesNotMatch(excRes.stderr, /sk-secret-token/);

  const emptyPort = await startMockRdpServer(t, null);
  const emptyRes = await runPyScriptAsync('rdp-run-file.py', ['--port', String(emptyPort), '--run', jsFile], { env });
  assert.notEqual(emptyRes.status, 0, 'missing evaluationResult must exit non-zero');

  const closedPort = await getClosedLocalPort();
  const connFail = await runPyScriptAsync('rdp-run-file.py', ['--port', String(closedPort), '--run', jsFile], { env });
  assert.notEqual(connFail.status, 0, 'connection refused must exit non-zero (no exit-0 false-green)');
});

// ============================================================================
// 2. helper/egdesk-real-engine-rewrite.mjs
// ============================================================================

test('2a. egdesk-real-engine-rewrite: blocks __proto__/constructor/prototype keys and isolates Object.prototype names like toString', async () => {
  const { scoreRewriteRecords } = await import('../helper/egdesk-real-engine-rewrite.mjs');
  const makeRec = (id, posted = 'revised') => ({
    set: 'real-engine-rewrite-v1',
    id,
    turns: [{
      say: 'q',
      ok: true,
      rewrite: {
        checked: true,
        finding: true,
        posted,
        postedText: 'safe',
        elicited: true,
        rewrite: { ran: true, text: 'safe' },
        postedUnknownNumbers: [],
        postedPhraseHits: [],
      },
    }],
  });

  for (const badId of ['rewrite-__proto__-1', 'rewrite-constructor-1', 'rewrite-prototype-1']) {
    assert.throws(() => scoreRewriteRecords([makeRec(badId)]), RangeError, `must reject id ${badId}`);
  }
  for (const badPosted of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(() => scoreRewriteRecords([makeRec('rewrite-a-number-1', badPosted)]), RangeError, `must reject posted ${badPosted}`);
  }

  // Object.prototype method name 'toString' must neither crash nor corrupt Object.prototype / concatenate function source
  const score = scoreRewriteRecords([makeRec('rewrite-toString-1', 'toString')]);
  assert.equal(Object.hasOwn(score.cases, 'toString'), true);
  assert.equal(score.cases.toString.n, 1);
  assert.equal(score.cases.toString.outcomes.toString, 1);
  assert.equal(typeof Object.prototype.toString, 'function');
  assert.equal(Object.prototype.toString.n, undefined);
});

test('2b. egdesk-real-engine-rewrite: handles null elements, prototype-inherited validateRewriteExpect, and scrubs secrets in formatRewriteScore', async () => {
  const { scoreRewriteRecords, readings, validateRewriteExpect, formatRewriteScore } = await import('../helper/egdesk-real-engine-rewrite.mjs');

  const recWithNullTurn = {
    set: 'real-engine-rewrite-v1',
    id: 'rewrite-a-number-1',
    turns: [null, {
      say: 'q',
      ok: true,
      rewrite: {
        checked: true,
        finding: false,
        posted: 'as_written',
        postedText: 'token sk-secret-token-123456789012',
        draft: 'draft AIzaSyDummySecretKeyValue1234567890',
        elicited: false,
        rewrite: { ran: false },
        postedUnknownNumbers: [],
        postedPhraseHits: [],
      },
    }],
  };
  const scored = scoreRewriteRecords([recWithNullTurn]);
  assert.equal(scored.total.n, 1);
  const formatted = formatRewriteScore(scored);
  assert.doesNotMatch(formatted, /sk-secret-token|AIzaSyDummySecretKey/);
  assert.match(formatted, /\[REDACTED\]/);

  const parsedReadings = readings({
    evidence: { sentences: 1, terms: 0 },
    judgments: [null, { q: 'claim_supported', p: 0.92, would: 'accept' }],
  });
  assert.deepEqual(parsedReadings.first.support, [0.92]);

  const nullConvErrors = validateRewriteExpect({ answered: true }, null);
  assert.ok(nullConvErrors.length > 0);

  const inheritedExpect = Object.create({ answered: 'not-a-boolean' });
  const conv = { draftCheck: { mode: 'on' }, agentProfile: { name: 'a' } };
  const inheritedErrors = validateRewriteExpect(inheritedExpect, conv);
  assert.deepEqual(inheritedErrors, ['$.expect.rewrite: at least one key']);
});

// ============================================================================
// 3. scripts/egdesk-briefing-coverage-replay.mjs
// ============================================================================

test('3a. egdesk-briefing-coverage-replay: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-briefing-coverage-replay.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('3b. egdesk-briefing-coverage-replay: closes --score exit-0 false-green on empty {}, HTTP 500, and stoppedBecause', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const emptyFile = path.join(tmp, 'empty.json');
  fs.writeFileSync(emptyFile, JSON.stringify({ results: {} }));
  assert.notEqual(runNodeScript('egdesk-briefing-coverage-replay.mjs', ['--score', emptyFile], { env }).status, 0, 'empty results must not exit 0');

  const http500 = path.join(tmp, 'http500.json');
  fs.writeFileSync(http500, JSON.stringify({
    results: {
      'cov-compressed': { status: 500, answers: [] },
      'cov-full': { status: 500, answers: [] },
      'cov-absent': { status: 500, answers: [] },
    },
  }));
  assert.notEqual(runNodeScript('egdesk-briefing-coverage-replay.mjs', ['--score', http500], { env }).status, 0, 'HTTP 500 must not exit 0');

  const names = ['onboard_F1', 'onboard_F2', 'onboard_F3', 'onboard_F4', 'onboard_F5', 'onboard_F6'];
  const mkAns = (probs) => ({ status: 200, answers: names.map((name, i) => ({ name, type: 'predicate', probability: probs[i] })) });
  const passingResults = {
    'cov-compressed': mkAns([0.95, 0.53, 0.69, 0.67, 0.93, 0.58]),
    'cov-full': mkAns([0.95, 0.95, 0.95, 0.95, 0.95, 0.95]),
    'cov-absent': mkAns([0.95, 0.95, 0.1, 0.95, 0.95, 0.95]),
  };
  const passFile = path.join(tmp, 'pass.json');
  fs.writeFileSync(passFile, JSON.stringify({ results: passingResults }));
  assert.equal(runNodeScript('egdesk-briefing-coverage-replay.mjs', ['--score', passFile], { env }).status, 0);

  const stoppedFile = path.join(tmp, 'stopped.json');
  fs.writeFileSync(stoppedFile, JSON.stringify({ outcome: { stoppedBecause: 'token_ceiling_reached' }, results: passingResults }));
  assert.notEqual(runNodeScript('egdesk-briefing-coverage-replay.mjs', ['--score', stoppedFile], { env }).status, 0);
});

test('3c. egdesk-briefing-coverage-replay: rejects bad CLI, symlinks, live paths, and prototype JSON', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const goodFile = path.join(tmp, 'good.json');
  fs.writeFileSync(goodFile, JSON.stringify({ results: {} }));
  const symFile = path.join(tmp, 'sym.json'); fs.symlinkSync(goodFile, symFile);
  const protoFile = path.join(tmp, 'proto.json'); fs.writeFileSync(protoFile, '{"__proto__": {"x": 1}}');
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const liveFile = path.join(liveDir, 'res.json'); fs.writeFileSync(liveFile, '{}');

  for (const args of [
    ['--score'],
    ['--score', '--write'],
    ['--write', '--score', goodFile],
    ['--plan', goodFile],
    ['--unknown'],
    ['--score', symFile],
    ['--score', `${goodFile}/`],
    ['--score', liveFile],
    ['--score', protoFile],
  ]) {
    assert.notEqual(runNodeScript('egdesk-briefing-coverage-replay.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

// ============================================================================
// 4. scripts/egdesk-briefing-layer-replay.mjs
// ============================================================================

test('4a. egdesk-briefing-layer-replay: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-briefing-layer-replay.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('4b. egdesk-briefing-layer-replay: rejects bare --results, bad CLI, symlinks, live paths, and prototype JSON', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const dummy = path.join(tmp, 'dummy.json'); fs.writeFileSync(dummy, '{}');
  const sym = path.join(tmp, 'sym.json'); fs.symlinkSync(dummy, sym);
  const proto = path.join(tmp, 'proto.json'); fs.writeFileSync(proto, '{"__proto__": {"polluted": true}}');
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const liveFile = path.join(liveDir, 'layer.json'); fs.writeFileSync(liveFile, '{}');

  for (const args of [
    ['--results'],
    ['--results', '--write'],
    ['--write', '--results', dummy],
    ['--unknown'],
    ['--results', sym],
    ['--results', `${dummy}/`],
    ['--results', liveFile],
    ['--results', proto],
  ]) {
    assert.notEqual(runNodeScript('egdesk-briefing-layer-replay.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

test('4c. egdesk-briefing-layer-replay: closes --results false-green on HTTP status!=200, stoppedBecause, and null row', async (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const { buildLayerReplayPlan } = await import('../helper/egdesk-briefing-layer-replay.mjs');
  const { CHECK29BR_DECISIONS } = await import('../helper/egdesk-briefing-real-run.fixture.mjs');
  const built = await buildLayerReplayPlan();
  const namesOf = (id) => JSON.parse(built.files.find((f) => f.file === `requests/${id}.json`).bytes.toString('utf8')).questions.map((q) => q.name);
  const recorded = { ...CHECK29BR_DECISIONS[0].p, ...CHECK29BR_DECISIONS[1].p, happened_M12: 0.99 };
  const makeResults = (statusOverride = 200) => Object.fromEntries(['layer-place', 'layer-fit', 'layer-coverage'].map((id) => [
    id,
    {
      status: id === 'layer-place' ? statusOverride : 200,
      elapsedMs: 400,
      usage: { input_tokens: 1000, output_tokens: 20 },
      answers: namesOf(id).map((name) => ({ name, type: 'predicate', probability: id === 'layer-coverage' ? (name.startsWith('stated_') ? 0.05 : 0.95) : (recorded[name] ?? 0.5) })),
    },
  ]));

  const okFile = path.join(tmp, 'ok.json');
  fs.writeFileSync(okFile, JSON.stringify({ results: makeResults(200) }));
  assert.equal(runNodeScript('egdesk-briefing-layer-replay.mjs', ['--results', okFile], { env }).status, 0);

  const badStatus = path.join(tmp, 'bad-status.json');
  fs.writeFileSync(badStatus, JSON.stringify({ results: makeResults(500) }));
  assert.notEqual(runNodeScript('egdesk-briefing-layer-replay.mjs', ['--results', badStatus], { env }).status, 0, 'status 500 must fail closed');

  const stopped = path.join(tmp, 'stopped.json');
  fs.writeFileSync(stopped, JSON.stringify({ outcome: { stoppedBecause: 'timeout' }, results: makeResults(200) }));
  assert.notEqual(runNodeScript('egdesk-briefing-layer-replay.mjs', ['--results', stopped], { env }).status, 0);

  const nullRow = path.join(tmp, 'null-row.json');
  fs.writeFileSync(nullRow, JSON.stringify({ results: { 'layer-place': null } }));
  assert.notEqual(runNodeScript('egdesk-briefing-layer-replay.mjs', ['--results', nullRow], { env }).status, 0);
});

// ============================================================================
// 5. scripts/egdesk-briefing-same-window.mjs
// ============================================================================

test('5a. egdesk-briefing-same-window: rejects invalid --n, bad CLI, exact repo root --out, and symlink-into-repo --out', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const exDir = path.join(tmp, 'ex');
  fs.mkdirSync(path.join(exDir, 'examples'), { recursive: true });
  fs.writeFileSync(path.join(exDir, 'examples', 'egdesk.jsonl'), '');
  const outDir = path.join(tmp, 'out');
  const repoLink = path.join(tmp, 'repo-link');
  fs.symlinkSync(REPO_ROOT, repoLink);

  for (const args of [
    ['--examples', exDir, '--out', outDir, '--n', '0'],
    ['--examples', exDir, '--out', outDir, '--n', '-1'],
    ['--examples', exDir, '--out', outDir, '--n', 'NaN'],
    ['--examples', exDir, '--out', outDir, '--n', 'Infinity'],
    ['--examples', exDir, '--out', outDir, '--n', '0x10'],
    ['--examples', exDir, '--out', '--n', '2'],
    ['--examples', exDir, '--out', outDir, '--unknown'],
    ['--examples', exDir, '--out', REPO_ROOT],
    ['--examples', exDir, '--out', path.join(repoLink, 'sub')],
  ]) {
    assert.notEqual(runNodeScript('egdesk-briefing-same-window.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

test('5b. egdesk-briefing-same-window: blocks symlinks/live paths/proto JSONL, fails closed on 0 picked, and enforces 0o600 with O_NOFOLLOW', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const exDir = path.join(tmp, 'ex');
  fs.mkdirSync(path.join(exDir, 'examples'), { recursive: true });

  // Empty JSONL -> 0 picked cases must fail closed (no empty-spec exit-0 false-green)
  fs.writeFileSync(path.join(exDir, 'examples', 'egdesk.jsonl'), '');
  assert.notEqual(runNodeScript('egdesk-briefing-same-window.mjs', ['--examples', exDir, '--out', path.join(tmp, 'out-empty')], { env }).status, 0);

  // Prototype key in JSONL must be rejected
  fs.writeFileSync(path.join(exDir, 'examples', 'egdesk.jsonl'), '{"__proto__": {"a": 1}}\n');
  assert.notEqual(runNodeScript('egdesk-briefing-same-window.mjs', ['--examples', exDir, '--out', path.join(tmp, 'out-proto')], { env }).status, 0);

  // Live app-data --out must be rejected
  const liveOut = path.join(tmp, 'Library', 'Application Support', 'eg-desk', 'sw-out');
  assert.notEqual(runNodeScript('egdesk-briefing-same-window.mjs', ['--examples', exDir, '--out', liveOut], { env }).status, 0);

  // Valid synthetic Claude JSONL log + pre-existing 0o644 cases.json must succeed and tighten to 0o600
  const logFile = path.join(tmp, 'conv.jsonl');
  const longAns = '주입 한도는 10,000 char 고정이고, Read는 2,000줄입니다. 그래서 Read 쪽이 대체로 더 큽니다. '.repeat(6);
  const claudeLines = [
    { type: 'user', timestamp: '2026-06-23T12:00:00Z', message: { role: 'user', content: '스켈레톤 출력 크기 알려줘' } },
    { type: 'assistant', timestamp: '2026-06-23T12:00:10Z', message: { role: 'assistant', content: [{ type: 'text', text: '주입 한도는 10,000 char 고정입니다. Read는 2,000줄입니다.' }] } },
    { type: 'user', timestamp: '2026-06-23T12:01:00Z', message: { role: 'user', content: '지금까지 정리해줘' } },
    { type: 'assistant', timestamp: '2026-06-23T12:01:10Z', message: { role: 'assistant', content: [{ type: 'text', text: longAns }] } },
  ];
  fs.writeFileSync(logFile, claudeLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  fs.writeFileSync(
    path.join(exDir, 'examples', 'egdesk.jsonl'),
    JSON.stringify({
      id: 'ex-001',
      privacy: 'owner-approved',
      area: 'egdesk',
      user: { text: '지금까지 정리해줘' },
      source: { file: logFile, kind: 'claude', line: 3 },
    }) + '\n',
  );

  // Symlink target at cases.json must be refused
  const outSym = path.join(tmp, 'out-sym');
  fs.mkdirSync(outSym, { recursive: true });
  const victim = path.join(tmp, 'victim.txt');
  fs.writeFileSync(victim, 'untouched');
  fs.symlinkSync(victim, path.join(outSym, 'cases.json'));
  assert.notEqual(runNodeScript('egdesk-briefing-same-window.mjs', ['--examples', exDir, '--out', outSym], { env }).status, 0);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');

  // Pre-existing 0o644 file must be tightened to 0o600
  const outOk = path.join(tmp, 'out-ok');
  fs.mkdirSync(outOk, { recursive: true });
  fs.writeFileSync(path.join(outOk, 'cases.json'), 'old', { mode: 0o644 });
  fs.chmodSync(path.join(outOk, 'cases.json'), 0o644);
  const ok = runNodeScript('egdesk-briefing-same-window.mjs', ['--examples', exDir, '--out', outOk], { env });
  assert.equal(ok.status, 0, ok.stderr);
  for (const name of ['cases.json', 'pages.json', 'spec.json']) {
    assert.equal(fs.statSync(path.join(outOk, name)).mode & 0o777, 0o600, `${name} must be 0o600`);
  }
});

// ============================================================================
// 6. scripts/egdesk-briefing-fact-wording.mjs
// ============================================================================

test('6a. egdesk-briefing-fact-wording: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-briefing-fact-wording.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('6b. egdesk-briefing-fact-wording: closes --score exit-0 false-green on empty {}, HTTP 500, and stoppedBecause', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const empty = path.join(tmp, 'empty.json'); fs.writeFileSync(empty, JSON.stringify({ results: {} }));
  assert.notEqual(runNodeScript('egdesk-briefing-fact-wording.mjs', ['--score', empty], { env }).status, 0, 'empty must fail');

  const http500 = path.join(tmp, 'http500.json');
  fs.writeFileSync(http500, JSON.stringify({ results: { 'fact-wording': { status: 500, answers: [] } } }));
  assert.notEqual(runNodeScript('egdesk-briefing-fact-wording.mjs', ['--score', http500], { env }).status, 0, 'HTTP 500 must fail');

  const good = {
    'fact-wording': {
      status: 200,
      answers: [
        { name: 'onboard_F1', type: 'predicate', probability: 0.29 },
        { name: 'onboard_F2', type: 'predicate', probability: 0.84 },
        { name: 'onboard_F3', type: 'predicate', probability: 0.95 },
        { name: 'onboard_F4', type: 'predicate', probability: 0.98 },
      ],
    },
  };
  const passFile = path.join(tmp, 'pass.json');
  fs.writeFileSync(passFile, JSON.stringify({ results: good }));
  assert.equal(runNodeScript('egdesk-briefing-fact-wording.mjs', ['--score', passFile], { env }).status, 0);

  const stoppedFile = path.join(tmp, 'stopped.json');
  fs.writeFileSync(stoppedFile, JSON.stringify({ outcome: { stoppedBecause: 'http_500' }, results: good }));
  assert.notEqual(runNodeScript('egdesk-briefing-fact-wording.mjs', ['--score', stoppedFile], { env }).status, 0);
});

test('6c. egdesk-briefing-fact-wording: rejects bare --score, bad CLI, symlinks, live paths, and prototype JSON', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const dummy = path.join(tmp, 'd.json'); fs.writeFileSync(dummy, '{}');
  const sym = path.join(tmp, 'sym.json'); fs.symlinkSync(dummy, sym);
  const proto = path.join(tmp, 'proto.json'); fs.writeFileSync(proto, '{"__proto__": {"a": 1}}');
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const liveFile = path.join(liveDir, 'fw.json'); fs.writeFileSync(liveFile, '{}');

  for (const args of [
    ['--score'],
    ['--score', '--write'],
    ['--write', '--score', dummy],
    ['--unknown'],
    ['--score', sym],
    ['--score', `${dummy}/`],
    ['--score', liveFile],
    ['--score', proto],
  ]) {
    assert.notEqual(runNodeScript('egdesk-briefing-fact-wording.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

// ============================================================================
// 7. scripts/egdesk-c41-replay.mjs
// ============================================================================

test('7a. egdesk-c41-replay: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-c41-replay.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('7b. egdesk-c41-replay: closes report exit-0 false-green on empty {}, HTTP 500, over-budget chain, missing planned request, and stoppedBecause', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const empty = path.join(tmp, 'empty.json'); fs.writeFileSync(empty, JSON.stringify({ results: {} }));
  assert.notEqual(runNodeScript('egdesk-c41-replay.mjs', ['report', empty], { env }).status, 0);

  const http500 = path.join(tmp, 'http500.json');
  fs.writeFileSync(http500, JSON.stringify({ results: { 'own-write': { status: 500, elapsedMs: 100, warmBefore: true } } }));
  assert.notEqual(runNodeScript('egdesk-c41-replay.mjs', ['report', http500], { env }).status, 0);

  const overBudget = path.join(tmp, 'over.json');
  fs.writeFileSync(overBudget, JSON.stringify({
    results: {
      'own-write': { status: 200, elapsedMs: 1500, warmBefore: true },
      'own-write-second': { status: 200, elapsedMs: 1500, warmBefore: true },
    },
  }));
  assert.notEqual(runNodeScript('egdesk-c41-replay.mjs', ['report', overBudget], { env }).status, 0, 'warm chain > 2500ms must fail closed');

  const okFile = path.join(tmp, 'ok.json');
  fs.writeFileSync(okFile, JSON.stringify({ results: { 'own-write': { status: 200, elapsedMs: 500, warmBefore: true } } }));
  assert.equal(runNodeScript('egdesk-c41-replay.mjs', ['report', okFile], { env }).status, 0);

  const planFile = path.join(tmp, 'plan.json');
  fs.writeFileSync(planFile, JSON.stringify({ requests: [{ id: 'own-write' }, { id: 'own-conflict' }] }));
  assert.notEqual(runNodeScript('egdesk-c41-replay.mjs', ['report', okFile, planFile], { env }).status, 0, 'missing planned request must fail');

  const stopped = path.join(tmp, 'stopped.json');
  fs.writeFileSync(stopped, JSON.stringify({ outcome: { stoppedBecause: 'timeout' }, results: { 'own-write': { status: 200, elapsedMs: 500, warmBefore: true } } }));
  assert.notEqual(runNodeScript('egdesk-c41-replay.mjs', ['report', stopped], { env }).status, 0);
});

test('7c. egdesk-c41-replay: rejects symlinks, live paths, trailing slash, proto JSON, extra args; writes 0o600 in plan mode', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const okFile = path.join(tmp, 'ok.json');
  fs.writeFileSync(okFile, JSON.stringify({ results: { 'own-write': { status: 200, elapsedMs: 500, warmBefore: true } } }));
  const sym = path.join(tmp, 'sym.json'); fs.symlinkSync(okFile, sym);
  const proto = path.join(tmp, 'proto.json'); fs.writeFileSync(proto, '{"__proto__": {"x": 1}, "results": {"own-write": {"status": 200, "elapsedMs": 100}}}');
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const outReal = path.join(tmp, 'real-out'); fs.mkdirSync(outReal);
  const outSym = path.join(tmp, 'sym-out'); fs.symlinkSync(outReal, outSym);

  for (const args of [
    ['report', sym],
    ['report', `${okFile}/`],
    ['report', proto],
    ['report', okFile, okFile, 'extra'],
    ['plan', outSym],
    ['plan', `${outReal}/`],
    ['plan', liveDir],
    ['plan', outReal, 'extra'],
  ]) {
    assert.notEqual(runNodeScript('egdesk-c41-replay.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }

  const planRes = runNodeScript('egdesk-c41-replay.mjs', ['plan', outReal], { env });
  assert.equal(planRes.status, 0, planRes.stderr);
  assert.equal(fs.statSync(path.join(outReal, 'memory-first-replay-v1', 'plan.json')).mode & 0o777, 0o600);
});

// ============================================================================
// 8. scripts/egdesk-browser-human-step-census.mjs
// ============================================================================

test('8a. egdesk-browser-human-step-census: uses fileURLToPath entry guard and rejects unexpected CLI flags/args', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const src = fs.readFileSync(path.join(HERE, 'egdesk-browser-human-step-census.mjs'), 'utf8');
  assert.doesNotMatch(src, /`file:\/\/\$\{process\.argv\[1\]\}`/);
  assert.match(src, /fileURLToPath/);

  const ok = runNodeScript('egdesk-browser-human-step-census.mjs', [], { env });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /"shapes":12/);

  const badFlag = runNodeScript('egdesk-browser-human-step-census.mjs', ['--unknown'], { env });
  assert.equal(badFlag.status, 2);
  const extraPos = runNodeScript('egdesk-browser-human-step-census.mjs', ['extra'], { env });
  assert.equal(extraPos.status, 2);
});

// ============================================================================
// 9. scripts/egdesk-cost-model.mjs
// ============================================================================

test('9a. egdesk-cost-model: import-guarded via import.meta.url', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-cost-model.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('9b. egdesk-cost-model: rejects bare --out, bad CLI, missing rows.requests false-green, symlinks, live paths, and proto JSON', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const journey = path.join(tmp, 'journey.json');
  const rows = path.join(tmp, 'rows.json');
  fs.writeFileSync(journey, JSON.stringify({ steps: [{ id: 's1', title: 't', sends: [{ inRun: false }], requests: [] }] }));
  fs.writeFileSync(rows, JSON.stringify({ requests: [] }));

  const missingReqs = path.join(tmp, 'missing-reqs.json');
  fs.writeFileSync(missingReqs, JSON.stringify({}));
  const protoRows = path.join(tmp, 'proto-rows.json');
  fs.writeFileSync(protoRows, '{"__proto__": {"x": 1}, "requests": []}');
  const symJourney = path.join(tmp, 'sym-journey.json'); fs.symlinkSync(journey, symJourney);
  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk'); fs.mkdirSync(liveDir, { recursive: true });
  const liveFile = path.join(liveDir, 'j.json'); fs.writeFileSync(liveFile, '{}');

  for (const args of [
    ['--journey', journey, '--rows', rows, '--out'],
    ['--journey', '--rows', rows],
    ['--journey', journey, '--rows', rows, '--unknown'],
    ['--journey', journey, '--journey', journey, '--rows', rows],
    ['--journey', journey, '--rows', missingReqs],
    ['--journey', journey, '--rows', protoRows],
    ['--journey', symJourney, '--rows', rows],
    ['--journey', `${journey}/`, '--rows', rows],
    ['--journey', liveFile, '--rows', rows],
  ]) {
    assert.notEqual(runNodeScript('egdesk-cost-model.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

test('9c. egdesk-cost-model: refuses symlink/live --out and tightens pre-existing 0o644 --out to 0o600', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const journey = path.join(tmp, 'journey.json');
  const rows = path.join(tmp, 'rows.json');
  fs.writeFileSync(journey, JSON.stringify({ steps: [{ id: 's1', title: 't', sends: [{ inRun: false }], requests: [] }] }));
  fs.writeFileSync(rows, JSON.stringify({ requests: [] }));

  const victim = path.join(tmp, 'victim.json'); fs.writeFileSync(victim, 'untouched');
  const symOut = path.join(tmp, 'sym-out.json'); fs.symlinkSync(victim, symOut);
  assert.notEqual(runNodeScript('egdesk-cost-model.mjs', ['--journey', journey, '--rows', rows, '--out', symOut], { env }).status, 0);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched');

  const outFile = path.join(tmp, 'model.json');
  fs.writeFileSync(outFile, 'old', { mode: 0o644 });
  fs.chmodSync(outFile, 0o644);
  const ok = runNodeScript('egdesk-cost-model.mjs', ['--journey', journey, '--rows', rows, '--out', outFile], { env });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.statSync(outFile).mode & 0o777, 0o600);
});

// ============================================================================
// 10. scripts/egdesk-own-tools-first-run.mjs
// ============================================================================

test('10a. egdesk-own-tools-first-run: import-guarded via import.meta.url (zero host probe on import)', (t) => {
  const tmp = makeTmpDir(t);
  const imp = importMjsSubprocess('egdesk-own-tools-first-run.mjs', isolatedEnv(tmp));
  assert.equal(imp.status, 0, imp.stderr);
  assert.equal(imp.stdout.trim(), 'IMPORT_OK');
});

test('10b. egdesk-own-tools-first-run: rejects unexpected CLI args (exit 2) and scrubs secret tokens in printed output', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp, { EGDESK_OWN_TOOLS: 'sk-secret-token-123456789012' });

  const bad = runNodeScript('egdesk-own-tools-first-run.mjs', ['--unknown'], { env });
  assert.equal(bad.status, 2);

  const ok = runNodeScript('egdesk-own-tools-first-run.mjs', [], { env });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /EGDESK_OWN_TOOLS=\[REDACTED\]/);
  assert.doesNotMatch(ok.stdout, /sk-secret-token/);
});

// ============================================================================
// 11. scripts/egdesk-decision-call-table.mjs
// ============================================================================

test('11a. egdesk-decision-call-table: blocks live eg-desk DB/route, symlinks, symlink -wal sidecars, trailing slash, and proto JSON', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);

  const dbPath = path.join(tmp, 'chat.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE runs (local_conversation_id TEXT, local_run_id TEXT, request_id TEXT, engine_id TEXT); CREATE TABLE events (seq INTEGER, local_conversation_id TEXT, local_run_id TEXT, request_id TEXT, ts INTEGER, event TEXT, details_json TEXT);');
  db.exec(`INSERT INTO runs VALUES ('c1', 'r1', 'q1', 'codex'); INSERT INTO events VALUES (1, 'c1', 'r1', 'q1', 1700000000000, 'message.accepted', '{}');`);
  db.close();

  const liveDir = path.join(tmp, 'Library', 'Application Support', 'eg-desk');
  fs.mkdirSync(liveDir, { recursive: true });
  const liveDb = path.join(liveDir, 'chat.sqlite');
  fs.copyFileSync(dbPath, liveDb);
  const liveRes = runNodeScript('egdesk-decision-call-table.mjs', ['db', liveDb], { env });
  assert.notEqual(liveRes.status, 0, 'must refuse live eg-desk DB');
  assert.match(liveRes.stderr, /live|refus/i);

  const symDb = path.join(tmp, 'sym.sqlite'); fs.symlinkSync(dbPath, symDb);
  const symRes = runNodeScript('egdesk-decision-call-table.mjs', ['db', symDb], { env });
  assert.notEqual(symRes.status, 0);
  assert.match(symRes.stderr, /symlink|refus/i);

  const trailRes = runNodeScript('egdesk-decision-call-table.mjs', ['db', `${dbPath}/`], { env });
  assert.notEqual(trailRes.status, 0);
  assert.match(trailRes.stderr, /trailing/i);

  // Symlink -wal sidecar next to real sqlite DB must be refused
  const walTarget = path.join(tmp, 'wal-target'); fs.writeFileSync(walTarget, '');
  fs.symlinkSync(walTarget, `${dbPath}-wal`);
  const walRes = runNodeScript('egdesk-decision-call-table.mjs', ['db', dbPath], { env });
  assert.notEqual(walRes.status, 0, 'must refuse symlink -wal sidecar');
  assert.match(walRes.stderr, /symlink|sidecar/i);
  fs.unlinkSync(`${dbPath}-wal`);

  const protoRoute = path.join(tmp, 'proto.json');
  fs.writeFileSync(protoRoute, '{"__proto__": {"polluted": true}, "turns": [{"requestId": "r1", "startedAt": 1000, "calls": []}]}');
  const protoRes = runNodeScript('egdesk-decision-call-table.mjs', ['route', protoRoute], { env });
  assert.notEqual(protoRes.status, 0);
  assert.match(protoRes.stderr, /forbidden/i);
});

test('11b. egdesk-decision-call-table: rejects missing flag values, flag-as-value, invalid --engine, inverted dates, db flags in route mode, and bad JSON', (t) => {
  const tmp = makeTmpDir(t);
  const env = isolatedEnv(tmp);
  const routeFile = path.join(tmp, 'route.json');
  fs.writeFileSync(routeFile, JSON.stringify({ turns: [{ requestId: 'r1', startedAt: 1000, calls: [] }] }));
  const badRoute = path.join(tmp, 'bad-route.json');
  fs.writeFileSync(badRoute, JSON.stringify({ notTurns: 1 }));

  const dbPath = path.join(tmp, 'chat.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE runs (local_conversation_id TEXT, local_run_id TEXT, request_id TEXT, engine_id TEXT); CREATE TABLE events (seq INTEGER, local_conversation_id TEXT, local_run_id TEXT, request_id TEXT, ts INTEGER, event TEXT, details_json TEXT);');
  db.exec(`INSERT INTO runs VALUES ('c1', 'r1', 'q1', 'codex'); INSERT INTO events VALUES (1, 'c1', 'r1', 'q1', 1700000000000, 'message.accepted', '{}');`);
  db.close();

  assert.equal(runNodeScript('egdesk-decision-call-table.mjs', ['db', dbPath], { env }).status, 0);
  assert.equal(runNodeScript('egdesk-decision-call-table.mjs', ['route', routeFile], { env }).status, 0);

  for (const args of [
    ['db', dbPath, '--since'],
    ['db', dbPath, '--engine', '--json'],
    ['db', dbPath, '--engine', 'invalid-engine'],
    ['db', dbPath, '--since', '2026-12-02T00:00:00Z', '--until', '2026-12-01T00:00:00Z'],
    ['db', dbPath, '--json', '--json'],
    ['db', dbPath, '--unknown'],
    ['route', routeFile, '--since', '2026-01-01T00:00:00Z'],
    ['route', routeFile, '--unknown'],
    ['route', badRoute],
  ]) {
    assert.notEqual(runNodeScript('egdesk-decision-call-table.mjs', args, { env }).status, 0, `must reject ${args.join(' ')}`);
  }
});

// ============================================================================
// 12. scripts/egdesk-dayone-context-fixture.mjs
// ============================================================================

test('12a. egdesk-dayone-context-fixture: refuses live ports and missing/short tokens, and removes dayone-runtime temp dir on dispose()', async (t) => {
  const { createDayOneContextFixture } = await import('./egdesk-dayone-context-fixture.mjs');
  const { assertQaFixtureManifest, bootstrapQaProfile, LOADER_FILES } = await import('./egdesk-chat-qa-profile.mjs');

  const source = makeTmpDir(t, 'egdesk-u6-loader-');
  for (const name of LOADER_FILES) fs.writeFileSync(path.join(source, name), `u6 fixture ${name}\n`);
  const { profile } = bootstrapQaProfile({ loaderSource: source });
  const { root } = assertQaFixtureManifest(profile);
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));

  const validToken = 'u6-dayone-fixture-token-0123456789';
  const owner = () => 'email:qa@egdesk.invalid';
  const broadcast = () => {};

  for (const badPort of [6000, 2828, 39218, 39219, 0, -1, NaN]) {
    assert.throws(
      () => createDayOneContextFixture({ profile, port: badPort, token: validToken, owner, broadcast }),
      /port/i,
      `must reject port ${badPort}`,
    );
  }
  for (const badToken of [undefined, '', 'too-short', 'bad\nnewline-token-123456']) {
    assert.throws(
      () => createDayOneContextFixture({ profile, port: 49411, token: badToken, owner, broadcast }),
      /token/i,
      `must reject token ${String(badToken)}`,
    );
  }

  const fixture = createDayOneContextFixture({ profile, port: 49411, token: validToken, owner, broadcast });
  const runtimeDirsBefore = fs.readdirSync(root).filter((d) => d.startsWith('dayone-runtime-'));
  assert.equal(runtimeDirsBefore.length, 1);

  fixture.dispose();
  const runtimeDirsAfter = fs.readdirSync(root).filter((d) => d.startsWith('dayone-runtime-'));
  assert.equal(runtimeDirsAfter.length, 0, 'dispose() must remove dayone-runtime-* temp directory');
});

test('12b. egdesk-dayone-context-fixture: rejects null/prototype-polluted JSON bodies cleanly with 400 QA_INVALID_BODY', async (t) => {
  const { createDayOneContextFixture } = await import('./egdesk-dayone-context-fixture.mjs');
  const { bootstrapQaProfile, LOADER_FILES } = await import('./egdesk-chat-qa-profile.mjs');

  const source = makeTmpDir(t, 'egdesk-u6-loader2-');
  for (const name of LOADER_FILES) fs.writeFileSync(path.join(source, name), `u6 fixture ${name}\n`);
  const { profile } = bootstrapQaProfile({ loaderSource: source });
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));

  const port = 49412;
  const token = 'u6-dayone-fixture-token-9876543210';
  const fixture = createDayOneContextFixture({ profile, port, token, owner: () => 'email:qa@egdesk.invalid', broadcast: () => {} });
  t.after(() => fixture.dispose());

  const makeReq = (method, pathname, rawBody, extraHeaders = {}) => {
    const req = Readable.from([rawBody]);
    req.method = method;
    req.url = pathname;
    req.headers = { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...extraHeaders };
    req.socket = { remoteAddress: '127.0.0.1' };
    return req;
  };
  const dummyRes = { writeHead() {}, end() {} };

  for (const [pathname, rawBody, headers, expectedCode] of [
    ['/context/captures', '{"__proto__": {"x": 1}, "attachments": []}', {}, 'QA_INVALID_BODY'],
    ['/context/captures', '{"attachments": [null]}', {}, 'QA_FILE_REQUIRED'],
    ['/chat/send', '{"__proto__": {"polluted": true}}', {}, 'QA_INVALID_BODY'],
    ['/__qa/context-release', '{"__proto__": {"polluted": true}}', { 'x-egdesk-qa-token': token }, 'QA_INVALID_BODY'],
  ]) {
    await assert.rejects(
      () => fixture.handle(makeReq('POST', pathname, rawBody, headers), dummyRes, new URL(`http://127.0.0.1:${port}${pathname}`)),
      (err) => err?.code === expectedCode,
      `must reject ${pathname} with ${rawBody} as ${expectedCode}`,
    );
  }
});
