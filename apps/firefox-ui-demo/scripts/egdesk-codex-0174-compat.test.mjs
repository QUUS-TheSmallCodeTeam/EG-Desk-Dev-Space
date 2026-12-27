// w-07e: Codex CLI 0.174.0-alpha.17 schema probe compatibility and SUB-13 ordinary chat fallback.
// Verifies:
// (a) 0.174.0-alpha.17 schema fragments (DynamicToolCallResponse anyOf union + ThreadDeleteParams
//     optional savedSideChatIds) pass unit, directory, and installed-binary probes, while 0.171
//     fixtures stay passing.
// (b) Tampered/incompatible schemas (M2: oneOf multiplicity, success enum, anyOf root
//     additionalProperties=false, InputText type/required, definitions prototype lookup; L1:
//     ThreadDeleteParams oneOf/anyOf/allOf and threadId const/enum; plus required/type mutations)
//     strictly return false.
// (c) SUB-13 fallback (H1 + M1): with real signed-in authStatus (and roomAccountMode="on" slot
//     login), BASE(33af9273) attaches contextCapabilities while HEAD omits it when schemaMatch is
//     false, capabilities.context omits 'native-dynamic-tools', or live engines[].versionSupported
//     is false (even over stale nativeSchemaMatch=true); live SSE syncNativeContextFromEngines
//     keeps nativeSchemaMatch/contextCapabilities synced; when schemaMatch===true, request bytes
//     are 100% identical to BASE_COMMIT (33af9273e445cad74d58a0331e72634aa516a380) via EGUARD-safe
//     git show comparison.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import {
  verifyDynamicToolCallResponseSchema,
  verifyNativeSchemaDirectory,
  verifyThreadDeleteSchema,
} from '../helper/codex-native-schema-probe.mjs';
import { inspectNativeCapabilities } from '../helper/egdesk-native-capabilities.mjs';
import { ContextRuntime } from '../helper/egdesk-context-runtime.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const FIXTURE_0171 = path.join(APP_DIR, 'scripts', 'real-engine', 'fixtures', 'native-schema-0.171.0-alpha.13');
const FIXTURE_0171_2 = `${FIXTURE_0171}.2`;
const BASE_COMMIT = '33af9273e445cad74d58a0331e72634aa516a380';
const CANDIDATE_COMMIT = 'ad25082319ab43d4f70816293c828e00daef6700';
const HEX64 = /^[a-f0-9]{64}$/;

// Verbatim schema fragments from codex-cli 0.174.0-alpha.17 (`codex app-server generate-json-schema --experimental`).
const FIXTURE_0174 = path.join(path.dirname(FIXTURE_0171), 'native-schema-0.174.0-alpha.17');
const DYNAMIC_TOOL_CALL_RESPONSE_0174 = JSON.parse(fs.readFileSync(path.join(FIXTURE_0174, 'DynamicToolCallResponse.json'), 'utf8'));

const THREAD_DELETE_PARAMS_0174 = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  properties: {
    savedSideChatIds: {
      description: 'Verified saved TUI side chats to include in the same deletion.',
      items: { type: 'string' },
      type: ['array', 'null'],
    },
    threadId: { type: 'string' },
  },
  required: ['threadId'],
  title: 'ThreadDeleteParams',
  type: 'object',
});

const THREAD_DELETE_RESPONSE_0174 = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'ThreadDeleteResponse',
  type: 'object',
});

const CLIENT_REQUEST_THREAD_DELETE = Object.freeze({
  oneOf: [
    { properties: { id: {}, method: { enum: ['thread/archive'], type: 'string' } } },
    {
      properties: {
        id: {},
        method: { enum: ['thread/delete'], type: 'string' },
        params: { $ref: '#/definitions/ThreadDeleteParams' },
      },
      required: ['id', 'method', 'params'],
    },
  ],
});

const clone = value => JSON.parse(JSON.stringify(value));
const isGuardError = err => err?.code === 'EGUARD' || String(err?.message || '').includes('EGUARD');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (isGuardError(err)) return { ok: false, guarded: true, reason: 'git blocked by guard (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out.replace(/\r\n/g, '\n') };
}

async function importChatStateFromCommit(commit) {
  const files = [
    'overlay/resources/EGDeskChatState.sys.mjs',
    'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs',
    'overlay/resources/EGDeskBrowserStepsView.sys.mjs',
  ];
  const contents = [];
  for (const rel of files) {
    const res = gitShow(commit, rel);
    if (!res.ok) return res;
    contents.push([path.basename(rel), res.out]);
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-0174-cs-'));
  try {
    for (const [name, source] of contents) {
      await writeFile(path.join(dir, name), source, 'utf8');
    }
    const mod = await import(`${pathToFileURL(path.join(dir, 'EGDeskChatState.sys.mjs')).href}?c=${commit}`);
    return { ok: true, mod, dir };
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

// =========================================================================
// (a) Valid 0.174.0-alpha.17 schema fragments pass unit, directory, and live probes
// =========================================================================

test('(a) 0.174 DynamicToolCallResponse anyOf union and ThreadDeleteParams optional savedSideChatIds pass probes', async () => {
  assert.equal(verifyDynamicToolCallResponseSchema(clone(DYNAMIC_TOOL_CALL_RESPONSE_0174)), true);
  assert.equal(
    verifyThreadDeleteSchema(
      clone(CLIENT_REQUEST_THREAD_DELETE),
      clone(THREAD_DELETE_PARAMS_0174),
      clone(THREAD_DELETE_RESPONSE_0174),
    ),
    true,
  );

  // Legacy 0.171.0-alpha.13 and 0.171.0-alpha.13.2 fixtures stay passing unchanged.
  for (const dir of [FIXTURE_0171, FIXTURE_0171_2]) {
    const legacyProof = verifyNativeSchemaDirectory(dir);
    assert.equal(legacyProof?.contextContract, true, `${path.basename(dir)} contextContract`);
    assert.equal(legacyProof?.qaContract, true, `${path.basename(dir)} qaContract`);
  }

  // Full directory probe with 0.174 DynamicToolCallResponse + 0.174 ThreadDeleteParams.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-0174-ok-'));
  try {
    await cp(FIXTURE_0171_2, dir, { recursive: true });
    await cp(FIXTURE_0174, dir, { recursive: true });
    await writeFile(path.join(dir, 'ClientRequest.json'), JSON.stringify(CLIENT_REQUEST_THREAD_DELETE));
    await writeFile(path.join(dir, 'v2', 'ThreadDeleteParams.json'), JSON.stringify(THREAD_DELETE_PARAMS_0174));
    await writeFile(path.join(dir, 'v2', 'ThreadDeleteResponse.json'), JSON.stringify(THREAD_DELETE_RESPONSE_0174));
    const proof = verifyNativeSchemaDirectory(dir);
    assert.equal(proof?.contextContract, true);
    assert.equal(proof?.qaContract, true);
    assert.match(proof?.schemaFingerprint || '', HEX64);
    assert.match(proof?.threadDeleteSchemaFingerprint || '', HEX64);
    const inspect = (version, schema = proof) => inspectNativeCapabilities({ executable: '/selected/native',
      run: () => ({ status: 0, stdout: 'codex-cli ' + version }), probe: () => schema,
      fingerprint: () => 'a'.repeat(64), deleteProbe: () => null, steerProbe: () => null });
    const version = '0.174.0-alpha.17';
    const native = inspect(version);
    assert.deepEqual([native.schemaMatch, native.dynamicTools, native.readerReadOnly, native.qaReadOnly], [true, true, true, true]);
    assert.equal(inspect(version, { ...proof, qaContract: false }).qaReadOnly, false);
    assert.equal(inspect(version, null).schemaMatch, false);
    assert.equal(inspect('0.174.0-alpha.18').schemaMatch, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('0.174 checks delete and steer independently when the model list schema is missing', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-0174-independent-'));
  try {
    await cp(FIXTURE_0171_2, dir, { recursive: true });
    await cp(FIXTURE_0174, dir, { recursive: true });
    const request = clone(CLIENT_REQUEST_THREAD_DELETE);
    request.oneOf.push({ properties: { method: { enum: ['turn/steer'] } } });
    await writeFile(path.join(dir, 'ClientRequest.json'), JSON.stringify(request));
    await writeFile(path.join(dir, 'v2', 'ThreadDeleteParams.json'), JSON.stringify(THREAD_DELETE_PARAMS_0174));
    await writeFile(path.join(dir, 'v2', 'ThreadDeleteResponse.json'), JSON.stringify(THREAD_DELETE_RESPONSE_0174));
    for (const name of ['TurnSteerParams', 'TurnSteerResponse']) {
      await cp(path.join(path.dirname(FIXTURE_0171), name + '-0.171.0-alpha.13.json'), path.join(dir, 'v2', name + '.json'));
    }
    const inspect = () => inspectNativeCapabilities({ executable: '/selected/native', fingerprint: () => 'a'.repeat(64),
      run: (_bin, args) => {
        if (args[0] === '--version') return { status: 0, stdout: 'codex-cli 0.174.0-alpha.17' };
        assert.deepEqual(args.slice(0, -1), ['app-server', 'generate-json-schema', '--experimental', '--out']);
        fs.cpSync(dir, args.at(-1), { recursive: true });
        return { status: 0 };
      } });
    const full = inspect();
    assert.equal(full.schemaMatch, true);
    assert.equal(full.threadDelete, true);
    assert.match(full.steerContract, HEX64);
    await rm(path.join(dir, 'v2', 'ModelListResponse.json'));
    const partial = inspect();
    assert.deepEqual([partial.schemaMatch, partial.dynamicTools, partial.readerReadOnly, partial.qaReadOnly], [false, false, false, false]);
    assert.equal(partial.threadDelete, true);
    assert.equal(partial.steerContract, full.steerContract);
    assert.deepEqual([full.versionStatus, partial.versionStatus], ['untested', 'untested']);
    await rm(path.join(dir, 'v2', 'ThreadDeleteParams.json'));
    const noDelete = inspect();
    assert.equal(noDelete.threadDelete, false);
    assert.equal(noDelete.steerContract, full.steerContract);
    await rm(path.join(dir, 'v2', 'TurnSteerParams.json'));
    assert.equal(inspect().steerContract, null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('(a) installed 0.174.0-alpha.17 Codex CLI generated schema passes contextContract, qaContract, and threadDelete (EGUARD-safe)', async t => {
  const codexBin = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
  if (!fs.existsSync(codexBin)) { t.skip('installed ChatGPT.app codex CLI not present'); return; }
  let ver;
  try {
    ver = spawnSync(codexBin, ['--version'], { encoding: 'utf8', timeout: 5000 });
  } catch (err) {
    if (isGuardError(err)) { t.skip('child_process blocked by guard (EGUARD)'); return; }
    throw err;
  }
  if (ver.error) {
    if (isGuardError(ver.error)) { t.skip('child_process blocked by guard (EGUARD)'); return; }
    t.skip(`codex --version failed: ${ver.error.message}`);
    return;
  }
  if (ver.status !== 0 || String(ver.stdout || '').trim() !== 'codex-cli 0.174.0-alpha.17') {
    t.skip(`installed codex is not 0.174 (${String(ver.stdout || '').trim()})`);
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-0174-live-'));
  try {
    const gen = spawnSync(codexBin, ['app-server', 'generate-json-schema', '--experimental', '--out', dir], {
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(gen.status, 0, gen.stderr);
    const proof = verifyNativeSchemaDirectory(dir);
    assert.equal(proof?.contextContract, true, 'live 0.174 contextContract must be true');
    assert.equal(proof?.qaContract, true, 'live 0.174 qaContract must be true');
    assert.match(proof?.schemaFingerprint || '', HEX64);
    assert.match(proof?.threadDeleteSchemaFingerprint || '', HEX64);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// (b) Tampered / incompatible schemas strictly return false (incl. M2 & L1)
// =========================================================================

test('(b) tampered DynamicToolCallResponse schemas (incl. M2 guards) strictly fail unit and directory probes', async () => {
  const cases = [
    ['missing contentItems in required', s => { s.definitions.DynamicToolCallContentItems.required = ['success']; }],
    ['missing success in required', s => { s.definitions.DynamicToolCallContentItems.required = ['contentItems']; }],
    ['missing contentItems in properties', s => { delete s.definitions.DynamicToolCallContentItems.properties.contentItems; }],
    ['missing success in properties', s => { delete s.definitions.DynamicToolCallContentItems.properties.success; }],
    ['extra required field added', s => { s.definitions.DynamicToolCallContentItems.required.push('extraRequired'); }],
    ['success type changed from boolean', s => { s.definitions.DynamicToolCallContentItems.properties.success = { type: 'string' }; }],
    ['success constrained to const false', s => { s.definitions.DynamicToolCallContentItems.properties.success = { type: 'boolean', const: false }; }],
    ['M2: success constrained with enum [false]', s => { s.definitions.DynamicToolCallContentItems.properties.success = { type: 'boolean', enum: [false] }; }],
    ['M2: success constrained with enum [true]', s => { s.definitions.DynamicToolCallContentItems.properties.success = { type: 'boolean', enum: [true] }; }],
    ['contentItems type changed from array', s => { s.definitions.DynamicToolCallContentItems.properties.contentItems.type = 'object'; }],
    ['contentItems items ref broken', s => { s.definitions.DynamicToolCallContentItems.properties.contentItems.items = { $ref: '#/definitions/UnknownItem' }; }],
    ['anyOf ref dangling', s => { s.anyOf[0] = { $ref: '#/definitions/DoesNotExist' }; }],
    ['anyOf missing contentItems branch', s => { s.anyOf = s.anyOf.slice(1); }],
    ['M2: anyOf root additionalProperties=false', s => { s.additionalProperties = false; }],
    ['M2: oneOf matches 0 branches for {success, contentItems}', s => { s.oneOf = [{ required: ['contentItems', 'extraKey'] }, { required: ['structuredContent'] }]; }],
    ['M2: oneOf matches 2 branches for {success, contentItems}', s => { s.oneOf = [{ required: ['contentItems'] }, { required: ['success'] }]; }],
    ['M2: oneOf has unconstrained second branch matching reply', s => { s.oneOf = [{ required: ['contentItems'] }, {}]; }],
    ['InputText missing inputText enum', s => { s.definitions.DynamicToolCallOutputContentItem.oneOf[0].properties.type.enum = ['other']; }],
    ['InputText missing text property', s => { delete s.definitions.DynamicToolCallOutputContentItem.oneOf[0].properties.text; }],
    ['M2: InputText type !== object', s => { s.definitions.DynamicToolCallOutputContentItem.oneOf[0].type = 'array'; }],
    ['M2: InputText extra required field', s => { s.definitions.DynamicToolCallOutputContentItem.oneOf[0].required = ['text', 'type', 'extraField']; }],
    ['M2: resolveDefinitionRef rejects prototype key constructor', s => { s.anyOf = [{ $ref: '#/definitions/constructor' }]; }],
  ];

  for (const [label, mutate] of cases) {
    const damaged = clone(DYNAMIC_TOOL_CALL_RESPONSE_0174);
    mutate(damaged);
    assert.equal(verifyDynamicToolCallResponseSchema(damaged), false, `must reject: ${label}`);
  }

  // M2: resolveDefinitionRef rejects inherited (non-own) definitions on prototype chain.
  const inheritedProto = {
    DynamicToolCallContentItems: clone(DYNAMIC_TOOL_CALL_RESPONSE_0174.definitions.DynamicToolCallContentItems),
  };
  const protoDefs = Object.create(inheritedProto);
  protoDefs.DynamicToolCallOutputContentItem = clone(DYNAMIC_TOOL_CALL_RESPONSE_0174.definitions.DynamicToolCallOutputContentItem);
  const protoSchema = { ...clone(DYNAMIC_TOOL_CALL_RESPONSE_0174), definitions: protoDefs };
  assert.equal(verifyDynamicToolCallResponseSchema(protoSchema), false, 'must reject inherited prototype definition');

  // Legacy root shape tampering must also remain strictly rejected.
  const legacyRaw = JSON.parse(fs.readFileSync(path.join(FIXTURE_0171, 'DynamicToolCallResponse.json'), 'utf8'));
  assert.equal(verifyDynamicToolCallResponseSchema(legacyRaw), true);
  for (const [label, mutate] of [
    ['legacy missing success', s => { s.required = ['contentItems']; }],
    ['legacy missing contentItems', s => { delete s.properties.contentItems; }],
    ['legacy extra required', s => { s.required.push('extra'); }],
    ['legacy success enum', s => { s.properties.success = { type: 'boolean', enum: [false] }; }],
  ]) {
    const damaged = clone(legacyRaw);
    mutate(damaged);
    assert.equal(verifyDynamicToolCallResponseSchema(damaged), false, `must reject: ${label}`);
  }

  // Directory probe returns contextContract=false & qaContract=false on tampered 0.174 response.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-0174-bad-'));
  try {
    await cp(FIXTURE_0171, dir, { recursive: true });
    const badToolOut = clone(DYNAMIC_TOOL_CALL_RESPONSE_0174);
    badToolOut.definitions.DynamicToolCallContentItems.required = ['success'];
    await writeFile(path.join(dir, 'DynamicToolCallResponse.json'), JSON.stringify(badToolOut));
    const proof = verifyNativeSchemaDirectory(dir);
    assert.deepEqual([proof?.contextContract, proof?.qaContract], [false, false]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('(b) tampered ThreadDeleteParams schemas (incl. L1 guards) strictly fail verifyThreadDeleteSchema and directory probe', async () => {
  const req = clone(CLIENT_REQUEST_THREAD_DELETE);
  const res = clone(THREAD_DELETE_RESPONSE_0174);
  const cases = [
    ['new required field savedSideChatIds', p => { p.required = ['threadId', 'savedSideChatIds']; }],
    ['new required field force', p => { p.required = ['threadId', 'force']; p.properties.force = { type: 'boolean' }; }],
    ['threadId omitted from required', p => { p.required = []; }],
    ['threadId replaced in required', p => { p.required = ['savedSideChatIds']; }],
    ['threadId property deleted', p => { delete p.properties.threadId; }],
    ['threadId type changed to integer', p => { p.properties.threadId = { type: 'integer' }; }],
    ['threadId type made nullable', p => { p.properties.threadId = { type: ['string', 'null'] }; }],
    ['L1: params.oneOf present', p => { p.oneOf = [{ required: ['threadId', 'mode'] }]; }],
    ['L1: params.anyOf present', p => { p.anyOf = [{ required: ['savedSideChatIds'] }]; }],
    ['L1: params.allOf present', p => { p.allOf = [{ required: ['extra'] }]; }],
    ['L1: threadId has const constraint', p => { p.properties.threadId = { type: 'string', const: 'fixed-id' }; }],
    ['L1: threadId has enum constraint', p => { p.properties.threadId = { type: 'string', enum: ['id-a', 'id-b'] }; }],
    ['wrong title', p => { p.title = 'OtherParams'; }],
  ];
  for (const [label, mutate] of cases) {
    const damaged = clone(THREAD_DELETE_PARAMS_0174);
    mutate(damaged);
    assert.equal(verifyThreadDeleteSchema(req, damaged, res), false, `must reject: ${label}`);
  }
  assert.equal(
    verifyThreadDeleteSchema({ oneOf: req.oneOf.slice(0, 1) }, clone(THREAD_DELETE_PARAMS_0174), res),
    false,
    'must reject when thread/delete is absent from ClientRequest',
  );
  assert.equal(
    verifyThreadDeleteSchema(req, clone(THREAD_DELETE_PARAMS_0174), { title: 'Other', type: 'object' }),
    false,
    'must reject invalid response title',
  );

  // Directory probe returns threadDeleteSchemaFingerprint=null on new required field.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'codex-0174-del-'));
  try {
    await cp(FIXTURE_0171, dir, { recursive: true });
    await writeFile(path.join(dir, 'DynamicToolCallResponse.json'), JSON.stringify(DYNAMIC_TOOL_CALL_RESPONSE_0174));
    await writeFile(path.join(dir, 'ClientRequest.json'), JSON.stringify(CLIENT_REQUEST_THREAD_DELETE));
    const badDelete = clone(THREAD_DELETE_PARAMS_0174);
    badDelete.required = ['threadId', 'savedSideChatIds'];
    await writeFile(path.join(dir, 'v2', 'ThreadDeleteParams.json'), JSON.stringify(badDelete));
    await writeFile(path.join(dir, 'v2', 'ThreadDeleteResponse.json'), JSON.stringify(THREAD_DELETE_RESPONSE_0174));
    const proof = verifyNativeSchemaDirectory(dir);
    assert.equal(proof?.contextContract, true);
    assert.equal(proof?.threadDeleteSchemaFingerprint, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// =========================================================================
// (c) SUB-13 ordinary chat fallback + M1 live SSE sync + H1 BASE vs HEAD diff
// =========================================================================

test('(c) surface bridgeNativeContextField and M1 syncNativeContextFromEngines keep state aligned with /v1/state and SSE engine.status', () => {
  const surface = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
  const extractFn = name => {
    const start = surface.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `${name} exists in surface`);
    return surface.slice(start, surface.indexOf('\n  }\n', start) + 4);
  };
  const api = compileFunction(
    `${extractFn('bridgeNativeContextField')}\n${extractFn('syncNativeContextFromEngines')}\nreturn { bridgeNativeContextField, syncNativeContextFromEngines };`,
    [],
  )();

  assert.deepEqual(api.bridgeNativeContextField(null), { nativeSchemaMatch: null, contextCapabilities: null });
  assert.deepEqual(
    api.bridgeNativeContextField({
      native: { schemaMatch: false },
      capabilities: { context: ['capture', 'immutable-inspect', 9] },
    }),
    { nativeSchemaMatch: false, contextCapabilities: ['capture', 'immutable-inspect'] },
  );
  assert.deepEqual(
    api.bridgeNativeContextField({
      native: { schemaMatch: true },
      capabilities: { context: ['capture', 'immutable-inspect', 'native-dynamic-tools', 'smart-read'] },
    }),
    {
      nativeSchemaMatch: true,
      contextCapabilities: ['capture', 'immutable-inspect', 'native-dynamic-tools', 'smart-read'],
    },
  );

  // M1: live SSE engine.status mismatch syncs nativeSchemaMatch and clears stale native-dynamic-tools.
  const staleTrue = {
    nativeSchemaMatch: true,
    contextCapabilities: ['capture', 'immutable-inspect', 'native-dynamic-tools', 'smart-read'],
  };
  assert.deepEqual(
    api.syncNativeContextFromEngines([{ id: 'codex', versionSupported: false }], staleTrue),
    {
      nativeSchemaMatch: false,
      contextCapabilities: ['capture', 'immutable-inspect', 'smart-read'],
    },
  );
  // Matching true -> no-op.
  assert.deepEqual(api.syncNativeContextFromEngines([{ id: 'codex', versionSupported: true }], staleTrue), {});
  // Recovery false -> true clears stale contextCapabilities lacking native-dynamic-tools.
  assert.deepEqual(
    api.syncNativeContextFromEngines([{ id: 'codex', versionSupported: true }], {
      nativeSchemaMatch: false,
      contextCapabilities: ['capture', 'immutable-inspect'],
    }),
    { nativeSchemaMatch: true, contextCapabilities: null },
  );
  // Unknown / non-boolean versionSupported -> no-op.
  assert.deepEqual(api.syncNativeContextFromEngines([{ id: 'codex', versionSupported: null }], staleTrue), {});

  assert.equal((surface.match(/\.\.\.bridgeNativeContextField\(bridgeState\),/g) || []).length, 2, 'connect and refreshAuthStatus both populate it');
  assert.equal((surface.match(/\.\.\.bridgeNativeContextField\(null\)/g) || []).length, 1, 'fallback /auth/status clears it');
  assert.match(surface, /apply: \(engines\) => update\(\{ engines, \.\.\.syncNativeContextFromEngines\(engines, state\.codex\) \}\),/);
  assert.deepEqual(scopeProblems(surface).problems, [], 'V9 hook scope invariant holds');
});

const SUB13_AUTH = Object.freeze({ isLoggedIn: true, authMode: 'chatgpt', accountEmail: 'user@example.test', identityStatus: 'known' });
const SUB13_LOGGED_OUT = Object.freeze({ isLoggedIn: false });
const SUB13_NEW_THREAD = Object.freeze({ id: 'room-new', type: 'dm', engineId: 'codex', clientBindingId: 'bind-new', profileEnabled: false });
const SUB13_SLOT_THREAD = Object.freeze({ ...SUB13_NEW_THREAD, id: 'room-slot', engineProfileId: 'codex-slot-a' });
const SUB13_UNAVAILABLE_STATES = [
  ['nativeSchemaMatch: false', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, nativeSchemaMatch: false, contextCapabilities: ['capture', 'immutable-inspect'] }],
  ['nativeSchemaMatch: false only', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, nativeSchemaMatch: false }],
  ['native.schemaMatch: false', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, native: { schemaMatch: false } }],
  ['schemaMatch: false', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, schemaMatch: false }],
  ['contextCapabilities without native-dynamic-tools', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, contextCapabilities: ['capture', 'immutable-inspect'] }],
  ['capabilities.context without native-dynamic-tools', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, capabilities: { context: ['capture', 'immutable-inspect'] } }],
  ['engines codex versionSupported: false', SUB13_NEW_THREAD, SUB13_AUTH, { authStatus: SUB13_AUTH, nativeSchemaMatch: null, contextCapabilities: null, engines: [{ id: 'codex', versionSupported: false }] }],
  ['M1: stale nativeSchemaMatch=true + contextCapabilities overridden by live versionSupported=false', SUB13_NEW_THREAD, SUB13_AUTH, {
    authStatus: SUB13_AUTH,
    nativeSchemaMatch: true,
    contextCapabilities: ['capture', 'immutable-inspect', 'native-dynamic-tools'],
    engines: [{ id: 'codex', versionSupported: false }],
  }],
  ['H1: roomAccountMode="on" slot signed-in with schemaMatch=false', SUB13_SLOT_THREAD, SUB13_LOGGED_OUT, {
    roomAccountMode: 'on',
    authStatus: SUB13_LOGGED_OUT,
    nativeSchemaMatch: false,
    contextCapabilities: ['capture', 'immutable-inspect'],
    engines: [{
      id: 'codex',
      versionSupported: false,
      status: 'ready',
      profiles: [
        { id: 'codex-default', active: true, auth: { status: 'signedOut', account: null } },
        { id: 'codex-slot-a', auth: { status: 'signedIn', account: 'slot@example.test' } },
      ],
    }],
  }],
];

test('(c) H1+M1 SUB-13 fallback: signed-in codex omits contextCapabilities on mismatch and passes ContextRuntime.prepare', async () => {
  // Prove signedIn is actually non-null for every unavailable case so nativeContextToolsAvailable(codex) is genuinely exercised.
  for (const [label, thread, reqAuth, codexState] of SUB13_UNAVAILABLE_STATES) {
    assert.ok(ChatState.roomAccountScope(thread, codexState).accountKey, `signedIn must be truthy (${label})`);
    assert.equal(ChatState.contextCapabilitiesForRequest(thread, reqAuth, [], codexState), null, `new thread (${label})`);
    assert.equal(ChatState.contextCapabilitiesForRequest({ ...thread, conversationId: 'conv-1', contextToolsAvailable: true }, reqAuth, [], codexState), null, `modern thread (${label})`);
    // Explicit attached sources never silently drop their requested capability.
    assert.deepEqual(
      ChatState.contextCapabilitiesForRequest(thread, reqAuth, ['src-explicit'], codexState),
      { read: true, reader: true, publishBriefing: true },
      `explicit source (${label})`,
    );
  }

  // Build actual wire request for a signed-in new Codex conversation under schemaMatch===false.
  const codexMismatch = { authStatus: SUB13_AUTH, nativeSchemaMatch: false, contextCapabilities: ['capture', 'immutable-inspect'] };
  assert.ok(ChatState.roomAccountScope(SUB13_NEW_THREAD, codexMismatch).accountKey, 'codexMismatch must be signed in');
  const caps = ChatState.contextCapabilitiesForRequest(SUB13_NEW_THREAD, SUB13_AUTH, [], codexMismatch);
  assert.equal(caps, null);
  const plainBody = ChatState.buildChatRequest(SUB13_NEW_THREAD, 'hello', 'req-plain-1', {
    engineId: 'codex',
    contextSnapshotIds: [],
    contextCapabilities: caps,
  });
  assert.equal(Object.hasOwn(plainBody, 'contextCapabilities'), false, 'plain fallback request omits contextCapabilities');

  // Feed that exact wire request into ContextRuntime.prepare with schemaReady=false.
  const authority = { ownerKey: 'codex:user@example.test', epoch: 1, engineId: 'codex', engineProfileId: 'codex-default', clientThreadId: 'bind-new' };
  const runtime = new ContextRuntime({
    store: {},
    reader: null,
    getOwnerKey: () => authority.ownerKey,
    getAuthority: () => authority,
    schemaReady: () => false,
  });
  const prepared = await runtime.prepare(plainBody, authority);
  assert.equal(prepared, null, 'ordinary Codex chat succeeds under schemaMatch===false when contextCapabilities is omitted');

  // The screen may not know yet that the tools are closed: what it adds to every message does not stop plain words either.
  const added = { engineId: 'codex', contextSnapshotIds: [], contextCapabilities: { read: true, reader: true, publishBriefing: true } };
  assert.equal(await runtime.prepare(ChatState.buildChatRequest(SUB13_NEW_THREAD, 'hello', 'req-plain-2', added), authority), null);

  // Contrast: picked material when schemaReady===false triggers NATIVE_SCHEMA_MISMATCH.
  const blockedBody = ChatState.buildChatRequest(SUB13_NEW_THREAD, 'hello', 'req-blocked-1', { ...added, contextSnapshotIds: ['picked'] });
  await assert.rejects(
    () => runtime.prepare(blockedBody, authority),
    err => err?.code === 'NATIVE_SCHEMA_MISMATCH',
  );
});

test('(c) H1 differential: BASE(33af9273) attaches contextCapabilities while HEAD omits it for signed-in unavailable states (EGUARD-safe)', async t => {
  const baseRes = await importChatStateFromCommit(BASE_COMMIT);
  if (!baseRes.ok) {
    if (baseRes.guarded) { t.skip(baseRes.reason); return; }
    assert.fail(`git show BASE_COMMIT failed: ${baseRes.reason}`);
  }
  const hasPinnedCandidate = CANDIDATE_COMMIT !== '0000000000000000000000000000000000000000';
  let candRes = null;
  try {
    if (hasPinnedCandidate) {
      candRes = await importChatStateFromCommit(CANDIDATE_COMMIT);
      if (!candRes.ok) {
        if (candRes.guarded) { t.skip(candRes.reason); return; }
        assert.fail(`git show CANDIDATE_COMMIT failed: ${candRes.reason}`);
      }
    }
    const baseChat = baseRes.mod;
    const headTargets = [
      ['workspace', ChatState],
      ...(candRes ? [[`pinned ${CANDIDATE_COMMIT.slice(0, 8)}`, candRes.mod]] : []),
    ];
    for (const [label, thread, reqAuth, codexState] of SUB13_UNAVAILABLE_STATES) {
      const baseCaps = baseChat.contextCapabilitiesForRequest(thread, reqAuth, [], codexState);
      assert.deepEqual(
        baseCaps,
        { read: true, reader: true, publishBriefing: true },
        `BASE(33af9273) must attach contextCapabilities for signed-in thread (${label})`,
      );
      const baseReq = baseChat.buildChatRequest(thread, 'hello', 'req-diff-1', {
        engineId: 'codex',
        contextSnapshotIds: [],
        contextCapabilities: baseCaps,
      });
      assert.equal(Object.hasOwn(baseReq, 'contextCapabilities'), true, `BASE attaches (${label})`);
      for (const [targetName, mod] of headTargets) {
        const headCaps = mod.contextCapabilitiesForRequest(thread, reqAuth, [], codexState);
        assert.equal(headCaps, null, `${targetName} must omit contextCapabilities (${label})`);
        const headReq = mod.buildChatRequest(thread, 'hello', 'req-diff-1', {
          engineId: 'codex',
          contextSnapshotIds: [],
          contextCapabilities: headCaps,
        });
        assert.equal(Object.hasOwn(headReq, 'contextCapabilities'), false, `${targetName} omits (${label})`);
      }
    }
  } finally {
    await rm(baseRes.dir, { recursive: true, force: true });
    if (candRes?.dir) await rm(candRes.dir, { recursive: true, force: true });
  }
});

test('(c) schemaMatch===true request bytes are 100% identical to BASE_COMMIT (git show EGUARD-safe)', async t => {
  const baseRes = await importChatStateFromCommit(BASE_COMMIT);
  if (!baseRes.ok) {
    if (baseRes.guarded) { t.skip(baseRes.reason); return; }
    assert.fail(`git show BASE_COMMIT failed: ${baseRes.reason}`);
  }
  const hasPinnedCandidate = CANDIDATE_COMMIT !== '0000000000000000000000000000000000000000';
  let candRes = null;
  try {
    if (hasPinnedCandidate) {
      candRes = await importChatStateFromCommit(CANDIDATE_COMMIT);
      if (!candRes.ok) {
        if (candRes.guarded) { t.skip(candRes.reason); return; }
        assert.fail(`git show CANDIDATE_COMMIT failed: ${candRes.reason}`);
      }
    }
    const baseChat = baseRes.mod;
    const targets = [
      ['workspace', ChatState],
      ...(candRes ? [[`pinned ${CANDIDATE_COMMIT.slice(0, 8)}`, candRes.mod]] : []),
    ];

    const authSignedIn = { isLoggedIn: true, authMode: 'chatgpt', accountEmail: 'known@example.test', identityStatus: 'known' };
    const authUnknown = { ...authSignedIn, identityStatus: 'unknown' };
    const authLoggedOut = { isLoggedIn: false };
    const codexMatched = {
      nativeSchemaMatch: true,
      contextCapabilities: ['capture', 'immutable-inspect', 'native-dynamic-tools', 'smart-read', 'read-only-reader', 'answer-briefing'],
      engines: [{ id: 'codex', versionSupported: true, status: 'ready', profiles: [{ id: 'codex-default', active: true, auth: { status: 'signedIn', account: 'known@example.test' } }] }],
      authStatus: authSignedIn,
      roomAccountMode: 'off',
    };
    const codexUnknownAuth = { ...codexMatched, authStatus: authUnknown };
    const codexLoggedOut = { ...codexMatched, authStatus: authLoggedOut };
    const codexSlotOn = {
      ...codexMatched,
      roomAccountMode: 'on',
      authStatus: authLoggedOut,
      engines: [{
        id: 'codex',
        versionSupported: true,
        status: 'ready',
        profiles: [
          { id: 'codex-default', active: true, auth: { status: 'signedOut', account: null } },
          { id: 'codex-slot-a', auth: { status: 'signedIn', account: 'slot@example.test' } },
        ],
      }],
    };

    // [label, thread, auth, sourceIds, codex, extraRuntime, expectHasContextCapabilities]
    const scenarios = [
      ['new codex thread, schemaMatch=true', { id: 't1', type: 'dm', engineId: 'codex', clientBindingId: 'b1', profileEnabled: false }, authSignedIn, [], codexMatched, { engineId: 'codex', model: 'gpt-5', effort: 'high' }, true],
      ['new codex thread, codex=null (legacy caller)', { id: 't1', type: 'dm', engineId: 'codex', clientBindingId: 'b1', profileEnabled: false }, authSignedIn, [], null, { engineId: 'codex' }, true],
      ['modern codex thread, schemaMatch=true', { id: 't2', type: 'dm', engineId: 'codex', conversationId: 'c-mod', contextToolsAvailable: true, clientBindingId: 'b2', profileEnabled: false }, authSignedIn, [], codexMatched, { engineId: 'codex' }, true],
      ['legacy codex thread, schemaMatch=true', { id: 't3', type: 'dm', engineId: 'codex', conversationId: 'c-leg', clientBindingId: 'b3', profileEnabled: false }, authSignedIn, [], codexMatched, { engineId: 'codex' }, false],
      ['legacy codex thread with explicit sourceIds', { id: 't3', type: 'dm', engineId: 'codex', conversationId: 'c-leg', clientBindingId: 'b3', profileEnabled: false }, authSignedIn, ['snap-1'], codexMatched, { engineId: 'codex' }, true],
      ['unknown identity', { id: 't4', type: 'dm', engineId: 'codex', clientBindingId: 'b4', profileEnabled: false }, authUnknown, [], codexUnknownAuth, { engineId: 'codex' }, false],
      ['logged out', { id: 't5', type: 'dm', engineId: 'codex', clientBindingId: 'b5', profileEnabled: false }, authLoggedOut, [], codexLoggedOut, { engineId: 'codex' }, false],
      ['antigravity thread', { id: 't6', type: 'dm', engineId: 'antigravity', clientBindingId: 'b6', profileEnabled: false }, authSignedIn, ['snap-1'], codexMatched, { engineId: 'antigravity' }, false],
      ['roomAccountMode on profile slot, schemaMatch=true', { id: 't7', type: 'dm', engineId: 'codex', engineProfileId: 'codex-slot-a', clientBindingId: 'b7', profileEnabled: false }, authLoggedOut, [], codexSlotOn, { engineId: 'codex', engineProfileId: 'codex-slot-a' }, true],
    ];

    const buildWire = (mod, thread, auth, sourceIds, codex, extraRuntime) => {
      const caps = mod.contextCapabilitiesForRequest(thread, auth, sourceIds, codex);
      const body = mod.buildChatRequest(thread, 'verify byte identity', 'req-id-1', {
        ...extraRuntime,
        contextSnapshotIds: sourceIds,
        contextCapabilities: caps,
      });
      return { body, bytes: Buffer.from(JSON.stringify(body), 'utf8') };
    };

    for (const [targetName, mod] of targets) {
      for (const [label, thread, auth, sourceIds, codex, extraRuntime, expectCaps] of scenarios) {
        const base = buildWire(baseChat, thread, auth, sourceIds, codex, extraRuntime);
        const cand = buildWire(mod, thread, auth, sourceIds, codex, extraRuntime);
        assert.equal(Object.hasOwn(base.body, 'contextCapabilities'), expectCaps, `BASE contextCapabilities presence (${label})`);
        assert.equal(Object.hasOwn(cand.body, 'contextCapabilities'), expectCaps, `${targetName} contextCapabilities presence (${label})`);
        assert.equal(
          Buffer.compare(base.bytes, cand.bytes),
          0,
          `${targetName} bytes diverged from BASE_COMMIT for [${label}]:\nbase=${base.bytes.toString('utf8')}\ncand=${cand.bytes.toString('utf8')}`,
        );
      }
    }
  } finally {
    await rm(baseRes.dir, { recursive: true, force: true });
    if (candRes?.dir) await rm(candRes.dir, { recursive: true, force: true });
  }
});

test('no new feature flag added to BRIDGE_COMPOSITION (EGUARD-safe)', t => {
  const res = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  if (!res.ok) {
    if (res.guarded) { t.skip(res.reason); return; }
    assert.fail(`git show failed: ${res.reason}`);
  }
  const cand = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  if (!cand.ok) {
    if (cand.guarded) { t.skip(cand.reason); return; }
    assert.fail(`git show CANDIDATE_COMMIT failed: ${cand.reason}`);
  }
  assert.equal(cand.out, res.out, 'egdesk-real-engine-check.mjs (BRIDGE_COMPOSITION) must be unchanged in w-07e');
  assert.ok(BRIDGE_COMPOSITION && typeof BRIDGE_COMPOSITION === 'object');
});
