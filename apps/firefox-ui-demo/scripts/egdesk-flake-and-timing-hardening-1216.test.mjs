// Regression & hardening suite for Cycle K (flake-and-timing-hardening-1216; 임시 이름, 승인 대기).
// Verifies determinism under reversed spawn order, SSE/JSON/dispose hardening in
// egdesk-chat-fixture-transport.mjs, isolation hardening in egdesk-qa-fixture-isolation.mjs,
// and Marionette framing/lifecycle/cleanup hardening in egdesk-headless-gecko.support.mjs
// without ever launching real Headless Firefox.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { createCommandExecutorProvider, COMMAND_TOOL_NAME } from '../helper/egdesk-command-executor.mjs';
import { createCommandRunner } from '../helper/egdesk-command-runner.mjs';
import { bootstrapQaProfile, canonicalTempRoot, LOADER_FILES } from './egdesk-chat-qa-profile.mjs';
import { createQaFixtureTransport } from './egdesk-chat-fixture-transport.mjs';
import { prepareQaFirefox } from './run-firefox-mcp-target.mjs';
import {
  qaBridgeConfig, transformQaFixtureSource, validateQaFixtureIsolation, QA_ISOLATION_MANIFEST,
} from './egdesk-qa-fixture-isolation.mjs';
import { createEGDeskFileServiceCallbacks, createEGDeskNativeFilePickers } from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as geckoSupport from './egdesk-headless-gecko.support.mjs';

const TOKEN = 'unit-hardening-token-1216';
const FIXTURE_ENV = Object.freeze({ EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_FIXTURE_PORT: '49328' });

function setupTransport(t, extraEnv = {}) {
  const source = fs.mkdtempSync(path.join(canonicalTempRoot(), 'egdesk-loader-hardening-'));
  for (const name of LOADER_FILES) fs.writeFileSync(path.join(source, name), `unit loader ${name}\n`);
  const { profile } = bootstrapQaProfile({ loaderSource: source });
  t.after(() => {
    for (const [dir, prefix] of [[profile, 'egdesk-chat-test-'], [source, 'egdesk-loader-hardening-']]) {
      assert.equal(path.dirname(dir), canonicalTempRoot());
      assert.ok(path.basename(dir).startsWith(prefix));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  const env = { ...FIXTURE_ENV, ...extraEnv };
  prepareQaFirefox(profile, { env });
  const transport = createQaFixtureTransport({ profile, token: TOKEN, env });
  t.after(() => transport.dispose());
  return { profile, transport, env };
}

async function sendRequest(handler, method, url, { chunks = null, body = null, token = null, headers = {}, resPatch = null } = {}) {
  const payload = chunks !== null ? chunks : body !== null ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))] : [];
  const req = Readable.from(payload);
  Object.assign(req, {
    method,
    url,
    headers: { ...(token ? { 'x-egdesk-qa-token': token } : {}), ...headers },
  });
  let status = null;
  let respHeaders = {};
  let resolve;
  const done = new Promise(r => { resolve = r; });
  const res = Object.assign(new EventEmitter(), {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(code, h = {}) { status = code; respHeaders = h; this.headersSent = true; },
    end(raw = '') {
      this.writableEnded = true;
      const parsed = raw && /application\/json/.test(respHeaders['Content-Type'] || '') ? JSON.parse(raw) : raw || null;
      resolve({ status, body: parsed, headers: respHeaders });
      this.emit('finish');
      this.emit('close');
    },
    destroy() { this.destroyed = true; this.emit('close'); resolve({ status: status ?? 0, body: null, headers: respHeaders }); },
  }, resPatch || {});
  await handler(req, res);
  return { res, done };
}

function listenMockMarionette(t, onConnection) {
  const server = net.createServer(onConnection);
  t.after(async () => {
    await new Promise(resolve => server.close(() => resolve()));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('command stop targets the exact cancelled run even when concurrent spawns complete in inverted order', async () => {
  const spawned = [], signals = [];
  const spawn = (_file, args, options) => {
    const child = new EventEmitter();
    Object.assign(child, { pid: 7000 + spawned.length, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    spawned.push({ command: args[1], cwd: options.cwd, child });
    return child;
  };
  const killGroup = (child, signal) => {
    signals.push([child.pid, signal]);
    setImmediate(() => child.emit('close', null, signal));
  };
  // Deliberately delay run one's gate so run two spawns first (PID 7000) and run one gets PID 7001.
  const ledger = {
    check: async ({ command }) => {
      if (command === 'sleep 600') await new Promise(r => setTimeout(r, 25));
      return { decision: 'allow' };
    },
  };
  const provider = createCommandExecutorProvider({
    mode: () => 'on',
    ledger,
    workspaceOf: () => '/work/project',
    runner: createCommandRunner({ spawn, env: { PATH: '/usr/bin' }, killGroup, limits: { killGraceMs: 25 } }),
  });
  const one = { answerId: 'a1', runId: 'r1' }, two = { answerId: 'a2', runId: 'r2' };
  const first = provider.dispatch(one, { callId: 'c1', tool: COMMAND_TOOL_NAME, arguments: { command: 'sleep 600' } });
  const second = provider.dispatch(two, { callId: 'c2', tool: COMMAND_TOOL_NAME, arguments: { command: 'sleep 700' } });
  const deadline = Date.now() + 2000;
  while (spawned.length < 2 && Date.now() < deadline) await new Promise(r => setTimeout(r, 5));
  assert.equal(spawned.length, 2);
  const firstProc = spawned.find(p => p.command === 'sleep 600');
  const secondProc = spawned.find(p => p.command === 'sleep 700');
  assert.equal(secondProc.child.pid, 7000, 'second run spawned first under inverted scheduling');
  assert.equal(firstProc.child.pid, 7001, 'first run spawned second under inverted scheduling');
  provider.cancelRun(one);
  provider.cancelRun(one);
  assert.equal(JSON.parse((await first).contentItems[0].text).status, 'stopped');
  assert.deepEqual(signals, [[firstProc.child.pid, 'SIGTERM']]);
  secondProc.child.emit('close', 0, null);
  assert.equal(JSON.parse((await second).contentItems[0].text).status, 'ran');
});

test('transport SSE broadcast/runtime-ready/replay/reconnect isolate throwing dead clients and still deliver to healthy clients', async t => {
  const { transport } = setupTransport(t);
  const { handler } = transport;
  let brokenWrites = 0;
  const badReq = new EventEmitter();
  Object.assign(badReq, { method: 'GET', url: '/events?chatProtocol=2', headers: {} });
  const badRes = {
    writeHead() {},
    write() {
      brokenWrites++;
      if (brokenWrites > 1) throw new Error('EPIPE simulated dead SSE client');
      return true;
    },
    end() { throw new Error('EPIPE on end'); },
  };
  await handler(badReq, badRes);
  t.after(() => badReq.emit('close'));

  const goodFrames = [];
  let goodEnded = false;
  const goodReq = new EventEmitter();
  Object.assign(goodReq, { method: 'GET', url: '/events?chatProtocol=2', headers: {} });
  const goodRes = {
    writeHead() {},
    write(wire) { goodFrames.push(wire); return true; },
    end() { goodEnded = true; },
  };
  await handler(goodReq, goodRes);
  t.after(() => goodReq.emit('close'));

  // 1. broadcastFixtureEvent via /__qa/auth-diagnostics must evict badRes and still deliver to goodRes.
  const diag = await (await sendRequest(handler, 'POST', '/__qa/auth-diagnostics', { body: {}, token: TOKEN })).done;
  assert.equal(diag.status, 200);
  assert.ok(goodFrames.some(f => f.includes('"type":"auth.lifecycle"')), 'healthy client received broadcastFixtureEvent');
  assert.equal((await (await sendRequest(handler, 'GET', '/__qa/state', { token: TOKEN })).done).body.clients, 1);

  // 2. Re-attach another broken client and test /__qa/runtime-ready + /__qa/reconnect.
  let brokenWrites2 = 0;
  const badReq2 = new EventEmitter();
  Object.assign(badReq2, { method: 'GET', url: '/events?chatProtocol=2', headers: {} });
  await handler(badReq2, {
    writeHead() {},
    write() { brokenWrites2++; if (brokenWrites2 > 1) throw new Error('dead'); return true; },
    end() { throw new Error('dead end'); },
  });
  const ready = await (await sendRequest(handler, 'POST', '/__qa/runtime-ready', { body: {}, token: TOKEN })).done;
  assert.equal(ready.status, 200);
  assert.ok(goodFrames.filter(f => f.startsWith('event: ready')).length >= 2);

  // 3. Re-attach a client whose end() throws and ensure /__qa/reconnect still ends healthy client and clears set.
  const badEndReq = new EventEmitter();
  Object.assign(badEndReq, { method: 'GET', url: '/events?chatProtocol=2', headers: {} });
  await handler(badEndReq, { writeHead() {}, write() { return true; }, end() { throw new Error('end failed'); } });
  const reconnected = await (await sendRequest(handler, 'POST', '/__qa/reconnect', { body: {}, token: TOKEN })).done;
  assert.equal(reconnected.status, 200);
  assert.equal(goodEnded, true, 'healthy client was cleanly ended despite throwing peer');
  assert.equal((await (await sendRequest(handler, 'GET', '/__qa/state', { token: TOKEN })).done).body.clients, 0);
});

test('transport bodyJson decodes split multi-byte UTF-8 safely, enforces exact 64 KiB bytes, rejects prototype pollution and non-object JSON', async t => {
  const { transport } = setupTransport(t);
  const { handler } = transport;

  // 1. Multi-byte UTF-8 (Korean Hangul '한' = 0xED 0x95 0x9C) split across two Buffer chunks.
  const msg = 'EGDESK_QA_TEXT_ONLY 한글분할테스트';
  const rawBuf = Buffer.from(JSON.stringify({ message: msg, profileEnabled: false, clientThreadId: 'utf8-room', requestId: 'utf8-req' }), 'utf8');
  const splitIdx = rawBuf.indexOf(Buffer.from('한', 'utf8')) + 1;
  assert.ok(splitIdx > 1 && splitIdx < rawBuf.length - 1);
  const splitSend = await (await sendRequest(handler, 'POST', '/chat/send', {
    chunks: [rawBuf.subarray(0, splitIdx), rawBuf.subarray(splitIdx)],
  })).done;
  assert.equal(splitSend.status, 202);
  const state = (await (await sendRequest(handler, 'GET', '/__qa/state', { token: TOKEN })).done).body;
  assert.equal(state.observed.sends.at(-1).message, msg, 'split UTF-8 Hangul must not corrupt into U+FFFD');

  // 2. Exact 64 KiB byte limit: 22,000 Korean chars is < 64K UTF-16 code units but 66,000+ UTF-8 bytes -> 413.
  const bigUtf8 = JSON.stringify({ message: '가'.repeat(22000) });
  assert.ok(bigUtf8.length < 64 * 1024 && Buffer.byteLength(bigUtf8, 'utf8') > 64 * 1024);
  const tooBig = await (await sendRequest(handler, 'POST', '/chat/send', { body: bigUtf8 })).done;
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.body.code, 'BODY_TOO_LARGE');

  // 3. Prototype pollution keys rejected everywhere in bodyJson.
  for (const payload of [
    '{"__proto__":{"polluted":true}}',
    '{"nested":{"constructor":{"prototype":{"polluted":true}}}}',
    '{"prototype":{"polluted":true}}',
  ]) {
    const resp = await (await sendRequest(handler, 'POST', '/chat/resume', { body: payload })).done;
    assert.equal(resp.status, 400);
    assert.equal(resp.body.code, 'FORBIDDEN_JSON_KEY');
  }
  assert.equal(({}).polluted, undefined);

  // 4. Non-object JSON (null / array) returns clean 400 INVALID_JSON_BODY instead of raw TypeError.
  for (const [route, tok] of [
    ['/chat/resume', null], ['/chat/interrupt', null], ['/chat/approval', null],
    ['/__qa/release', TOKEN], ['/__qa/auth-refresh', TOKEN], ['/__qa/hold-resume', TOKEN],
  ]) {
    for (const raw of ['null', '[]']) {
      const resp = await (await sendRequest(handler, 'POST', route, { body: raw, token: tok })).done;
      assert.equal(resp.status, 400, `${route} with ${raw}`);
      assert.equal(resp.body.code, 'INVALID_JSON_BODY', `${route} with ${raw}`);
    }
  }

  // 5. Malformed URL returns 400 cleanly; already-sent response on error never double-writes headers.
  const badUrl = await (await sendRequest(handler, 'GET', 'http://[::1')).done;
  assert.equal(badUrl.status, 400);
  let writeHeadCalls = 0;
  let destroyed = false;
  const req = Readable.from([]);
  Object.assign(req, { method: 'GET', url: 'http://[::1', headers: {} });
  await handler(req, {
    headersSent: true,
    writeHead() { writeHeadCalls++; throw new Error('ERR_HTTP_HEADERS_SENT'); },
    end() { throw new Error('must not call end after headersSent'); },
    destroy() { destroyed = true; },
  });
  assert.equal(writeHeadCalls, 0);
  assert.equal(destroyed, true);
});

test('transport dispose cancels pending delayed-ACK/scenario timers and releases held resumes cleanly', async t => {
  const { transport } = setupTransport(t);
  const { handler } = transport;

  // 1. Start a COMPLETE run so its 14ms delta timer chain is actively ticking, then verify dispose() stops it cold.
  const sseFrames = [];
  const sseReq = Object.assign(new EventEmitter(), { method: 'GET', url: '/events?chatProtocol=2', headers: {} });
  await handler(sseReq, { writeHead() {}, write(w) { sseFrames.push(w); return true; } });
  t.after(() => sseReq.emit('close'));
  const ack = await (await sendRequest(handler, 'POST', '/chat/send', {
    body: { message: 'EGDESK_QA_COMPLETE stream-cancel', profileEnabled: false, clientThreadId: 'stream-room', requestId: 'stream-req' },
  })).done;
  assert.equal(ack.status, 202);
  await new Promise(r => setTimeout(r, 40));

  // 2. Hold a resume request AND start a second pending delayed-ACK send right before dispose().
  assert.equal((await (await sendRequest(handler, 'POST', '/__qa/hold-resume', { body: { hold: true }, token: TOKEN })).done).status, 200);
  const heldResume = await sendRequest(handler, 'POST', '/chat/resume', { body: { conversationId: 'c1', clientThreadId: 't1' } });
  const pendingAck = await sendRequest(handler, 'POST', '/chat/send', {
    body: { message: 'EGDESK_QA_TEXT_ONLY timer-cancel', profileEnabled: false, clientThreadId: 'timer-room', requestId: 'timer-req' },
  });

  await transport.dispose();
  const framesAtDispose = sseFrames.length;
  const heldResult = await heldResume.done;
  assert.equal(heldResult.status, 503);
  assert.equal(heldResult.body.code, 'QA_FIXTURE_CLOSED');
  const ackResult = await pendingAck.done;
  assert.equal(ackResult.status, 503);
  assert.equal(ackResult.body.code, 'QA_FIXTURE_CLOSED');

  await new Promise(r => setTimeout(r, 150));
  assert.equal(sseFrames.length, framesAtDispose, 'scenario delta timers must stop immediately on dispose()');
});

test('QA fixture isolation rejects live app-server port 39219, ws live-bridge URLs, prototype rule names, and tampered/extra manifest keys', t => {
  assert.throws(() => qaBridgeConfig({ EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_FIXTURE_PORT: '39219' }), /FIXTURE_PORT/);
  assert.throws(() => qaBridgeConfig(null), /QA fixture isolation/);

  // Prototype-inherited property names must not crash transformQaFixtureSource with TypeError.
  for (const name of ['toString', 'constructor', '__proto__', 'valueOf']) {
    const out = transformQaFixtureSource(name, 'const ok = 1;\n', 39220);
    assert.deepEqual(out.replacements, { endpointUrls: 0, helperPortConstants: 0 });
  }
  assert.throws(() => transformQaFixtureSource('JS/eg-desk-surface.uc.js', "new WebSocket('ws://127.0.0.1:39218/ws')", 39220), /unapproved/);
  assert.throws(() => transformQaFixtureSource('JS/eg-desk-surface.uc.js', "fetch('http://127.0.0.1:39219/rpc')", 39220), /unapproved/);

  const { profile, env } = setupTransport(t);
  const manifestPath = path.join(profile, QA_ISOLATION_MANIFEST);
  const original = fs.readFileSync(manifestPath, 'utf8');
  const parsed = JSON.parse(original);

  // Extra top-level keys, non-object JSON, corrupt JSON, and __proto__ keys must all fail closed with QA fixture isolation error.
  for (const tampered of [
    JSON.stringify({ ...parsed, extraInjected: true }),
    'null',
    '[]',
    '{corrupt-json',
    '{"__proto__":{"polluted":true},"kind":"egdesk-qa-fixture-isolation-v1"}',
  ]) {
    fs.writeFileSync(manifestPath, tampered);
    assert.throws(() => validateQaFixtureIsolation(profile, { env }), /QA fixture isolation:.*mismatch/);
  }
  fs.writeFileSync(manifestPath, original);
  assert.ok(validateQaFixtureIsolation(profile, { env }));
});

test('headless Gecko Marionette port validation, symlink refusal, and prefix traversal guards', async t => {
  assert.equal(typeof geckoSupport.parseMarionettePort, 'function');
  assert.equal(typeof geckoSupport.waitForMarionettePort, 'function');
  assert.equal(typeof geckoSupport.connectMarionette, 'function');

  for (const port of [2828, 39218, 39219, 39228, 39229]) {
    assert.throws(() => geckoSupport.parseMarionettePort(String(port)), /forbidden/i);
  }
  for (const bad of ['02828', '0', '65536', '99999', '1234x', '-1', 'abc']) {
    assert.throws(() => geckoSupport.parseMarionettePort(bad), /Malformed/);
  }
  assert.equal(geckoSupport.parseMarionettePort('   \n'), null);
  assert.equal(geckoSupport.parseMarionettePort('51234\n'), 51234);

  // Directory path must never be accepted as Firefox binary.
  const prevBin = process.env.EGDESK_FIREFOX_BIN;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-gecko-dircheck-'));
  t.after(() => {
    if (prevBin === undefined) delete process.env.EGDESK_FIREFOX_BIN;
    else process.env.EGDESK_FIREFOX_BIN = prevBin;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  process.env.EGDESK_FIREFOX_BIN = tmpDir;
  assert.equal(geckoSupport.findFirefoxBinary(), null, 'findFirefoxBinary must reject directories');

  // Symlink MarionetteActivePort must be refused immediately.
  const realPortFile = path.join(tmpDir, 'real-port');
  const linkPortFile = path.join(tmpDir, 'MarionetteActivePort');
  fs.writeFileSync(realPortFile, '51234\n');
  fs.symlinkSync(realPortFile, linkPortFile);
  await assert.rejects(
    geckoSupport.waitForMarionettePort(linkPortFile, { exitCode: null, signalCode: null }, 1000),
    /symlink|non-regular/i,
  );

  // Path-traversal prefix and non-positive timeout must be rejected before creating any temp profile.
  for (const badPrefix of ['../escape-', 'a/b-', 'a\\b-', '', 'bad\0prefix']) {
    await assert.rejects(geckoSupport.launchHeadlessGecko({ prefix: badPrefix }), /Invalid headless Gecko temp prefix/);
  }
  for (const badTimeout of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(geckoSupport.launchHeadlessGecko({ timeoutMs: badTimeout }), /Invalid headless Gecko timeoutMs/);
  }
});

test('headless Gecko connectMarionette handles prefix-garbage length, corrupt JSON, oversized header, and send-after-close cleanly', async t => {
  assert.equal(typeof geckoSupport.connectMarionette, 'function');

  // 1. Prefix-garbage packet length ("5xyz:hello") must reject cleanly without crashing JSON.parse.
  const badLen = await listenMockMarionette(t, socket => {
    socket.write('5xyz:hello');
  });
  await assert.rejects(geckoSupport.connectMarionette(badLen.port, 1500), /Malformed Marionette packet length/);

  // 2. Corrupt JSON payload must reject cleanly without uncaught SyntaxError.
  const badJson = await listenMockMarionette(t, socket => {
    socket.write('4:{bad');
  });
  await assert.rejects(geckoSupport.connectMarionette(badJson.port, 1500), /Malformed Marionette JSON payload/);

  // 3. Oversized header without ':' must reject cleanly instead of buffering unboundedly.
  const badHeader = await listenMockMarionette(t, socket => {
    socket.write('9'.repeat(64));
  });
  await assert.rejects(geckoSupport.connectMarionette(badHeader.port, 1500), /Malformed Marionette packet header/);

  // 4. send() after socket closes must reject immediately instead of hanging forever.
  let serverSide = null;
  const greeting = JSON.stringify({ applicationType: 'gecko', marionetteProtocol: 3 });
  const goodServer = await listenMockMarionette(t, socket => {
    serverSide = socket;
    socket.write(`${Buffer.byteLength(greeting)}:${greeting}`);
  });
  const conn = await geckoSupport.connectMarionette(goodServer.port, 1500);
  const closed = new Promise(resolve => conn.sock.once('close', resolve));
  serverSide.destroy();
  await closed;
  await assert.rejects(conn.send('WebDriver:Navigate', { url: 'about:blank' }), /closed/i);
});

test('headless Gecko launchHeadlessGecko handles spawn error without uncaught crash and awaits concurrent close() before deleting profile', async t => {
  // 1. Async spawn error (e.g. EACCES) must reject cleanly and delete the temp profile without hanging cleanup().
  let createdProfile = null;
  const failingSpawn = (_bin, args) => {
    createdProfile = args[args.indexOf('-profile') + 1];
    const fakeProc = new EventEmitter();
    fakeProc.pid = undefined;
    fakeProc.exitCode = null;
    fakeProc.signalCode = null;
    fakeProc.kill = () => false;
    setImmediate(() => fakeProc.emit('error', Object.assign(new Error('spawn EACCES'), { code: 'EACCES' })));
    return fakeProc;
  };
  await assert.rejects(
    geckoSupport.launchHeadlessGecko({ prefix: 'egdesk-gecko-err-', timeoutMs: 2000, spawnImpl: failingSpawn, binaryPath: '/fake/firefox' }),
    /EACCES/,
  );
  assert.ok(createdProfile, 'temp profile path was created before spawn');
  assert.equal(fs.existsSync(createdProfile), false, 'temp profile was removed after spawn error');

  // 2. Full mock Marionette handshake + concurrent close() must BOTH wait until child exits and profile is removed.
  const greeting = JSON.stringify({ applicationType: 'gecko', marionetteProtocol: 3 });
  let mockProc = null;
  const mockServer = await listenMockMarionette(t, socket => {
    socket.write(`${Buffer.byteLength(greeting)}:${greeting}`);
    let buf = Buffer.alloc(0);
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const sep = buf.indexOf(':');
        if (sep < 0) return;
        const len = Number(buf.subarray(0, sep).toString('ascii'));
        if (buf.length < sep + 1 + len) return;
        const msg = JSON.parse(buf.subarray(sep + 1, sep + 1 + len).toString('utf8'));
        buf = buf.subarray(sep + 1 + len);
        const [, mid, cmd] = msg;
        const reply = JSON.stringify([1, mid, null, { value: null }]);
        if (cmd === 'Marionette:Quit') {
          setTimeout(() => {
            socket.write(`${Buffer.byteLength(reply)}:${reply}`);
            setTimeout(() => {
              if (mockProc) { mockProc.exitCode = 0; mockProc.emit('close', 0, null); }
            }, 60);
          }, 40);
        } else {
          socket.write(`${Buffer.byteLength(reply)}:${reply}`);
        }
      }
    });
  });
  const okSpawn = (_bin, args) => {
    const profileDir = args[args.indexOf('-profile') + 1];
    mockProc = new EventEmitter();
    mockProc.pid = 999999;
    mockProc.exitCode = null;
    mockProc.signalCode = null;
    mockProc.kill = sig => { mockProc.signalCode = sig; setImmediate(() => mockProc.emit('close', null, sig)); return true; };
    setImmediate(() => fs.writeFileSync(path.join(profileDir, 'MarionetteActivePort'), `${mockServer.port}\n`, 'utf8'));
    return mockProc;
  };
  const session = await geckoSupport.launchHeadlessGecko({
    prefix: 'egdesk-gecko-ok-', timeoutMs: 4000, spawnImpl: okSpawn, binaryPath: '/fake/firefox',
  });
  assert.equal(fs.existsSync(session.profile), true);
  // Call close() twice concurrently: the second call MUST NOT return early while profile still exists!
  const [firstClose, secondClose] = [session.close(), session.close()];
  await secondClose;
  assert.equal(fs.existsSync(session.profile), false, 'concurrent close() must await actual profile cleanup');
  await firstClose;
});

test('project File watcher barrier leaves no probe directory behind, never pollutes workspace events, and rejects duplicate create-only', async t => {
  if (process.platform !== 'darwin') return t.skip('owned recursive filesystem watcher requires macOS');
  const { transport } = setupTransport(t, {
    EGDESK_QA_PROJECT_FILE_FIXTURE: '1',
    EGDESK_QA_PROJECT_FILE_WATCH: '1',
    EGDESK_QA_REAL_TURN: '0',
  });
  const { handler } = transport;
  const headers = { host: '127.0.0.1:49328', 'content-type': 'application/json' };
  const frames = [], waiters = new Set();
  const sseReq = Object.assign(new EventEmitter(), { method: 'GET', url: '/events?chatProtocol=2', headers });
  const sseRes = { writeHead() {}, write(wire) { frames.push(wire); for (const wake of [...waiters]) wake(); return true; } };
  await handler(sseReq, sseRes);
  t.after(() => sseReq.emit('close'));

  const post = async (route, body = {}, token = null, extraHeaders = {}) => (await (await sendRequest(handler, 'POST', route, {
    body,
    token,
    headers: { ...headers, ...Object.fromEntries(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v])) },
  })).done);

  assert.equal((await post('/__qa/project-file/config', { pickerResults: ['select-owned'] }, TOKEN)).status, 200);
  const service = createEGDeskFileServiceCallbacks({
    request: async (route, body, options) => (await post(route, body, null, options?.headers || {})).body,
  });
  const picker = createEGDeskNativeFilePickers({
    service,
    pickDirectory: async () => (await post('/__qa/project-file/picker')).body.selection,
  });
  const root = await picker.chooseRoot();
  const created = await post('/__qa/project-file/watch-create', {}, TOKEN);
  assert.equal(created.status, 200);
  assert.equal(created.body.relativePath, 'qa-expanded/qa-watch-created.txt');

  // Probe barrier temp directory must be removed immediately and never leak into fixture root.
  const projectState = (await (await sendRequest(handler, 'GET', '/__qa/project-file/state', { token: TOKEN, headers })).done).body;
  const leftovers = fs.readdirSync(projectState.root).filter(name => name.startsWith('watch-barrier-'));
  assert.deepEqual(leftovers, [], 'FIFO FSEvents probe directory must be cleaned up before returning');

  // Duplicate create-only must still be rejected cleanly.
  assert.equal((await post('/__qa/project-file/watch-create', {}, TOKEN)).status, 400);

  // Wait for the real file.changed SSE frame and verify no probe paths leaked into watchEvents or watchWrites.
  const parse = () => frames.filter(w => w.startsWith('event: codex\n')).map(w => JSON.parse(w.split('\ndata: ')[1]));
  const deadline = Date.now() + 4000;
  while (!parse().some(f => f.event?.payload?.relativePath === 'qa-expanded/qa-watch-created.txt') && Date.now() < deadline) {
    await new Promise(resolve => {
      let timer = null;
      const wake = () => { waiters.delete(wake); if (timer) clearTimeout(timer); resolve(); };
      waiters.add(wake);
      timer = setTimeout(wake, 50);
    });
  }
  const ev = parse().find(f => f.event?.payload?.relativePath === 'qa-expanded/qa-watch-created.txt');
  assert.equal(ev?.event?.payload?.rootId, root.rootId);
  const finalProjectState = (await (await sendRequest(handler, 'GET', '/__qa/project-file/state', { token: TOKEN, headers })).done).body;
  assert.deepEqual(finalProjectState.watchWrites.map(w => [w.relativePath, w.operation]), [['qa-expanded/qa-watch-created.txt', 'create-only']]);
  assert.equal(finalProjectState.watchEvents.some(e => String(e.payload?.relativePath || '').includes('ready-')), false);
});
