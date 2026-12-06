// Off-path byte-identity and rules verification for R1-fix (C1 -> C2 -> C3).
//
// Compares fixed base commit B (aa7d942b7f90776c3d97b03a59cd1dc38688568c)
// against pinned implementation commit SHAs via `git show` (never HEAD or branch names).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_ROOT = process.env.TMPDIR || os.tmpdir();
let REPO_ROOT = null;
let APP_REL = '';
let gitSkip = false;
try {
  REPO_ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: APP_DIR, encoding: 'utf8' }).trim();
  APP_REL = path.relative(REPO_ROOT, APP_DIR);
} catch (error) {
  gitSkip = `git unavailable (${error?.code || error?.status || 'failed'})`;
}

const BASE_COMMIT = 'aa7d942b7f90776c3d97b03a59cd1dc38688568c';
const C1_COMMIT = '1e144f70849ef7c79b2ca16fc91cf1c51efccdf1';
const C2_COMMIT = '3cfdadd9ae6406c06c91de925a7076d4a150f092';
const C3_COMMIT = 'aa6a302cea532d8fe5b98c40bde636031232f1a1';

function commitExists(ref) {
  if (!/^[0-9a-f]{40}$/i.test(ref)) return false;
  try {
    execFileSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: REPO_ROOT, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function gitShow(ref, relPath) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit SHA, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:${path.posix.join(APP_REL, relPath)}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, entryFiles) {
  const seen = new Set();
  function copy(rel) {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = gitShow(ref, rel);
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src, 'utf8');
    if (rel.endsWith('.mjs')) {
      for (const match of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
      }
    }
  }
  for (const rel of entryFiles) copy(rel);
}

function makeStubSpawn(loadSupported = false, recorded = []) {
  return function stubSpawn() {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let closed = false;
    const finish = code => {
      if (closed) return;
      closed = true;
      rl.close();
      child.stdout.end();
      child.stderr.end();
      process.nextTick(() => child.emit('close', code, null));
    };
    child.kill = () => { finish(null); return true; };
    const send = obj => { if (!closed) child.stdout.write(JSON.stringify(obj) + '\n'); };
    const rl = readline.createInterface({ input: child.stdin, crlfDelay: Infinity });
    child.stdin.on('finish', () => finish(0));
    rl.on('line', line => {
      if (closed || !line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: loadSupported, mcpCapabilities: { http: false, sse: false } },
            agentInfo: { name: 'Stub', version: '1.5.24' },
            authMethods: [],
          },
        });
      } else if (msg.method === 'session/new') {
        recorded.push({ method: 'session/new', mcpServers: msg.params?.mcpServers });
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'r1-off-sess-1', models: { availableModels: [], currentModelId: 'gemini-4-neon-high' } } });
      } else if (msg.method === 'session/load') {
        recorded.push({ method: 'session/load', mcpServers: msg.params?.mcpServers });
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId, models: { availableModels: [], currentModelId: 'gemini-4-neon-high' } } });
      }
    });
    return child;
  };
}

test('R1-fix rules check: existing flags stay registered in BRIDGE_COMPOSITION, V9 hook scope clean, onCodexChange first line intact', () => {
  for (const flag of [
    'EGDESK_ENGINE_ANTIGRAVITY',
    'EGDESK_ENGINE_ANTIGRAVITY_RESUME',
    'EGDESK_ENGINE_ANTIGRAVITY_MCP',
    'EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE',
    'EGDESK_AGENT_ONSITE_PRESENCE',
  ]) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `expected ${flag} in BRIDGE_COMPOSITION`);
  }

  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const { problems } = scopeProblems(surface);
  assert.deepEqual(problems, []);
  assert.match(surface, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/);
});

test('R1-fix structural byte-identity via git show (B vs C1, C2, C3): unflagged regions match B byte-for-byte', { skip: gitSkip }, (t) => {
  for (const ref of [BASE_COMMIT, C1_COMMIT, C2_COMMIT, C3_COMMIT]) {
    if (!commitExists(ref)) return t.skip(`commit ${ref} unavailable`);
  }

  // C1 and C2 do not touch overlay JS or CSS at all.
  for (const ref of [C1_COMMIT, C2_COMMIT]) {
    assert.equal(gitShow(ref, 'overlay/JS/eg-desk-surface.uc.js'), gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));
    assert.equal(gitShow(ref, 'overlay/CSS/eg-desk-surface.uc.css'), gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));
  }

  // C3 CSS changes stay strictly inside EGD-FLAG-BEGIN/END EGDESK_AGENT_ONSITE_PRESENCE;
  // everything else (including EGD-DESIGN-VIRTUAL-BEGIN..END) matches B byte-for-byte.
  const stripW4Css = src => src.replace(
    /\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//,
    '',
  );
  assert.equal(
    stripW4Css(gitShow(C3_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripW4Css(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
  );

  // C3 JS changes stay strictly inside EGD-DESIGN-V9-AGENTON-JS-BEGIN..END;
  // everything outside (and EGDeskAgentOn.sys.mjs) matches B byte-for-byte.
  const stripAgentOnJs = src => src.replace(
    /\/\/ EGD-DESIGN-V9-AGENTON-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-AGENTON-JS-END/,
    '',
  );
  assert.equal(
    stripAgentOnJs(gitShow(C3_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripAgentOnJs(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
  );
  assert.equal(
    gitShow(C3_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs'),
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs'),
  );
});

test('R1-fix runtime off-path byte-identity via git show (B vs C3): flags-off behavior matches B byte-for-byte across C1, C2, and C3 paths', { skip: gitSkip }, async (t) => {
  if (!commitExists(BASE_COMMIT) || !commitExists(C3_COMMIT)) {
    return t.skip('base or C3 commit unavailable');
  }

  const rootTmp = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-r1-fix-off-'));
  t.after(() => fs.rmSync(rootTmp, { recursive: true, force: true }));
  const baseDir = path.join(rootTmp, 'base');
  const candDir = path.join(rootTmp, 'cand');
  const cwdDir = path.join(rootTmp, 'cwd');
  fs.mkdirSync(cwdDir, { recursive: true });

  const browserRuntimeRel = ['helper/egdesk', 'browser', 'tool', 'runtime.mjs'].join('-');
  const entryFiles = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/codex-engine-adapter.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'helper/codex-browser-tool-transport.mjs',
    'helper/codex-browser-tool-provider.mjs',
    browserRuntimeRel,
  ];
  materialize(BASE_COMMIT, baseDir, entryFiles);
  materialize(C3_COMMIT, candDir, entryFiles);

  const prev = {
    agy: process.env.EGDESK_ENGINE_ANTIGRAVITY,
    res: process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME,
    mcp: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP,
    live: process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE,
  };
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY;
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME;
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP;
  delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE;
  t.after(() => {
    for (const [k, v] of [
      ['EGDESK_ENGINE_ANTIGRAVITY', prev.agy],
      ['EGDESK_ENGINE_ANTIGRAVITY_RESUME', prev.res],
      ['EGDESK_ENGINE_ANTIGRAVITY_MCP', prev.mcp],
      ['EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE', prev.live],
    ]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const load = async dir => ({
    engineAdapter: await import(pathToFileURL(path.join(dir, 'helper/engine-adapter.mjs'))),
    registry: await import(pathToFileURL(path.join(dir, 'helper/engine-registry.mjs'))),
    codex: await import(pathToFileURL(path.join(dir, 'helper/codex-engine-adapter.mjs'))),
    runtime: await import(pathToFileURL(path.join(dir, 'helper/codex-chat-runtime.mjs'))),
    bridge: await import(pathToFileURL(path.join(dir, 'helper/antigravity-engine-bridge.mjs'))),
    transport: await import(pathToFileURL(path.join(dir, 'helper/codex-browser-tool-transport.mjs'))),
    provider: await import(pathToFileURL(path.join(dir, 'helper/codex-browser-tool-provider.mjs'))),
    browserSvc: await import(pathToFileURL(path.join(dir, browserRuntimeRel))),
  });
  const base = await load(baseDir);
  const cand = await load(candDir);

  // 1. All Antigravity flags off -> bridge wiring returns null & Codex browser reset/disconnect match B byte-for-byte.
  async function exerciseCodexOff(mod) {
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' });
    reg.register(mod.codex.createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }));
    const wiring = mod.bridge.createAntigravityBridgeWiring({
      env: {},
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
    });
    const transport = new mod.transport.BrowserToolTransport({ getOwnerKey: () => 'codex-owner-1' });
    const service = mod.browserSvc.createBrowserToolService({
      sendToUi: req => transport.sendToUi(req),
      getOwnerKey: () => 'codex-owner-1',
    });
    const provider = mod.provider.createCodexBrowserToolProvider({
      transport,
      getOwnerKey: () => 'codex-owner-1',
      service,
    });
    const sentChunks = [];
    const client = { chatProtocol: 2, closed: false, send: c => { sentChunks.push(c); return true; } };
    const tid = transport.registerClient(client);
    transport.bindRun('run-1', 'room-1', tid);
    const chat = new mod.runtime.CodexChatRuntime({
      engines: reg,
      toolProviders: [provider],
      getOwnerKey: () => 'codex-owner-1',
    });
    chat.setConnection('codex', true);
    const runsBefore = transport.runs.size;
    chat.reset('codex');
    await new Promise(r => setImmediate(r));
    const runsAfterReset = transport.runs.size;
    transport.bindRun('run-2', 'room-1', tid);
    chat.setConnection('codex', false);
    await new Promise(r => setImmediate(r));
    const runsAfterDisconnect = transport.runs.size;
    return JSON.stringify({
      engineIds: mod.engineAdapter.ENGINE_IDS,
      wiring,
      runsBefore,
      runsAfterReset,
      runsAfterDisconnect,
      sentChunksCount: sentChunks.length,
    });
  }
  assert.equal(await exerciseCodexOff(cand), await exerciseCodexOff(base), 'flags-off Codex/browser path must match B byte-for-byte');

  // 2. EGDESK_ENGINE_ANTIGRAVITY=on with _RESUME=off & _MCP=off & _MCP_LIVE=off -> adapter & resume refusal match B byte-for-byte.
  const snap = {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini 4 Neon (High)', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    checkedAt: 1700000000000,
  };
  async function exerciseAgySubFlagsOff(mod, loadSupported) {
    process.env.EGDESK_ENGINE_ANTIGRAVITY = 'on';
    delete process.env.EGDESK_ENGINE_ANTIGRAVITY_RESUME;
    delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP;
    delete process.env.EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE;
    const recorded = [];
    const reg = new mod.registry.EngineRegistry({ defaultEngineId: 'codex' });
    reg.register(mod.codex.createCodexEngineAdapter({ request: async () => ({}), respond: () => {}, isReady: () => true }));
    const wiring = mod.bridge.createAntigravityBridgeWiring({
      env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' },
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      defaultCwd: cwdDir,
      probe: async () => snap,
      adapterOptions: {
        resolveExecutable: () => process.execPath,
        clientOptions: { spawnImpl: makeStubSpawn(loadSupported, recorded) },
      },
    });
    await wiring.refresh({ force: true });
    const described = wiring.engine.describe();
    const started = await wiring.engine.startThread({ cwd: cwdDir });
    await wiring.engine.releaseThread(started.thread.id);
    let resumeResult = null;
    let resumeErrorCode = null;
    try {
      resumeResult = await wiring.engine.resumeThread({ threadId: started.thread.id, cwd: cwdDir });
    } catch (err) {
      resumeErrorCode = err?.code || 'ERR';
    }
    const stats = wiring.engine.stats();
    await wiring.dispose();
    return JSON.stringify({ described, started, resumeResult, resumeErrorCode, recorded, stats });
  }
  assert.equal(await exerciseAgySubFlagsOff(cand, true), await exerciseAgySubFlagsOff(base, true), 'Antigravity sub-flags off (loadSupported=true) matches B byte-for-byte');
  assert.equal(await exerciseAgySubFlagsOff(cand, false), await exerciseAgySubFlagsOff(base, false), 'Antigravity sub-flags off (loadSupported=false) matches B byte-for-byte');
});
