// 임시 이름(승인 대기): Pure-Node security, isolation, shell-hook & correctness regression tests
// for Wave 3A verify-harness, all-on live measure, and security hooks audit (Round 20261216).
// Never launches Firefox or connects to live ports (:39218, :39219, :2828, :6000).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CHECK_FUNCTIONS,
  PLAN_FILE,
  PlanError,
  loadJourneyPlan,
  main as runAllOnMeasureMain,
  writeJourneyResults,
} from './egdesk-all-on-live-measure.mjs';
import { EXIT } from '../helper/egdesk-decision-real-runner.mjs';
import {
  parseRunnerReadyLines,
  teardownTeamAppsHarness,
} from './verify-joint-team-apps-offline.mjs';
import {
  assertFirstCodexSend,
  firstCodexAuthOptions,
} from './verify-firefox-mcp-first-codex-auth-flow.mjs';
import {
  parseBaselineOptions,
  runChatBaseline,
} from './verify-firefox-mcp-chat-baseline.mjs';
import {
  assertOriginRoomProjectReview,
  chatOriginFileOptions,
  originEditorVisible,
  readOriginEditorGeometry,
} from './verify-firefox-mcp-chat-origin-file-flow.mjs';
import {
  evaluateChatProfileChecks,
  resolveChatProfilesConfig,
} from './verify-firefox-mcp-chat-profiles.mjs';
import {
  assertRealTurnEnvironment,
  isCanonicalEmptyDir,
  matchesLocalFileUri,
} from './verify-firefox-mcp-chat-real-turn.mjs';
import {
  assertRunOutputMetaLayout,
  assertRunOutputViewPersistence,
  chatRunOutputsOptions,
  runOutputClickAction,
} from './verify-firefox-mcp-chat-run-outputs-flow.mjs';
import {
  guardedJson,
  parseDurableHistoryOptions,
  pathExistsNoFollow,
} from './verify-firefox-mcp-durable-history.mjs';
import {
  cleanupOwnedProcesses,
  writePrivateNoFollow,
} from './verify-firefox-mcp-board-two-profiles.mjs';
import {
  assertBriefingMultiIsolation,
  assertHeldCaptureReceipt,
  parseBriefingMultiCli,
} from './verify-firefox-mcp-briefing-multi-target.mjs';
import {
  LONG_NOTE_VALUE,
  brw08Failures,
  evaluateObservationCheck,
  resolveBrowserAgentObservationConfig,
} from './verify-firefox-mcp-browser-agent-observation.mjs';
import {
  evaluateBrowserControlsCheck,
  resolveBrowserControlsConfig,
} from './verify-firefox-mcp-browser-controls.mjs';
import { boundedFieldValue } from '../helper/egdesk-browser-tool-runtime.mjs';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPTS_DIR, '../../..');
const HOOK_GUARD_SH = path.join(REPO_ROOT, '.claude/hooks/agent-bash-guard.sh');
const SOURCE_FACTS_SH = path.join(SCRIPTS_DIR, 'codex-hooks/source-facts-check.sh');

function makeTmpDir(t, prefix = 'egdesk-wave3-audit-') {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runGuardHook(stdinPayload) {
  return spawnSync('/bin/bash', [HOOK_GUARD_SH], {
    input: stdinPayload,
    encoding: 'utf8',
    timeout: 5000,
  });
}

function runSourceFactsHook(args, env) {
  return spawnSync('/bin/bash', [SOURCE_FACTS_SH, ...args], {
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
}

function makeFakeChild({ pid = 999999, exitOnSignal = null } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = null;
  child.signalCode = null;
  child.kills = [];
  child.kill = (sig) => {
    child.kills.push(sig);
    if (exitOnSignal === sig) {
      child.signalCode = sig;
      queueMicrotask(() => child.emit('exit', null, sig));
    }
    return true;
  };
  return child;
}

// ============================================================================
// 1. .claude/hooks/agent-bash-guard.sh
// ============================================================================

test('1a. agent-bash-guard.sh passes bash -n and fails closed on malformed/non-object JSON', () => {
  const syntax = spawnSync('/bin/bash', ['-n', HOOK_GUARD_SH], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const malformedInputs = [
    '',
    '   ',
    '{not valid json',
    'null',
    '[]',
    '"string"',
    '123',
    '{"subagent_type":"coding","tool_input":"not-an-object"}',
    '{"subagent_type":"coding","tool_input":{"command":123}}',
    '{"subagent_type":"coding","tool_input":{"command":["git","push"]}}',
    '{"subagent_type":"main"}{"subagent_type":"coding","tool_input":{"command":"git push"}}',
  ];
  for (const payload of malformedInputs) {
    const res = runGuardHook(payload);
    assert.equal(res.status, 2, `must fail-closed (exit 2) for payload=${JSON.stringify(payload)}; stderr=${res.stderr}`);
  }
});

test('1b. agent-bash-guard.sh allows main session and missing/empty subagent_type on valid JSON', () => {
  const mainCases = [
    { subagent_type: 'main', tool_input: { command: 'git push --force' } },
    { subagent_type: '', tool_input: { command: 'git reset --hard' } },
    { tool_input: { command: 'git clean -fdx' } },
    { subagent_type: null, tool_input: { command: 'git branch -D feat' } },
  ];
  for (const obj of mainCases) {
    const res = runGuardHook(JSON.stringify(obj));
    assert.equal(res.status, 0, `main session must be allowed for ${JSON.stringify(obj)}; stderr=${res.stderr}`);
  }
});

test('1c. agent-bash-guard.sh blocks destructive git commands and evasion bypasses for subagents', () => {
  const blockedCommands = [
    'git push',
    'git push origin main',
    'cd /tmp && git push',
    'true; git reset --hard',
    'false || git clean -fd',
    'echo ok\ngit push',
    '(git push)',
    '{ git reset --hard; }',
    'git -C /repo push origin main',
    'git --git-dir=/tmp/g --work-tree=/tmp/w reset --hard',
    'git -c push.default=current push',
    'git --no-pager push',
    '/usr/bin/git push',
    '/opt/homebrew/bin/git clean -fdx',
    'FOO=1 BAR=2 git push',
    'env FOO=1 git reset HEAD --hard',
    'env -i git clean -df',
    'env -S "git push"',
    'command git clean -f',
    'exec git push',
    '\\git push',
    '"git" \'push\'',
    "g'i't p\"us\"h",
    "$'\\x67it' push",
    'git reset HEAD~1 --hard',
    'git reset --merge',
    'git clean -f',
    'git clean -df',
    'git clean -fdx',
    'git clean -f -d',
    'git clean --force',
    'git checkout .',
    'git checkout -- .',
    'git checkout HEAD -- .',
    'git checkout -f main',
    'git checkout --force',
    'git restore .',
    'git restore -- .',
    'git restore -S -W .',
    'git branch -D feat',
    'git branch -df feat',
    'git branch -d -f feat',
    'git branch --delete --force feat',
    'git stash drop',
    'git stash clear',
    'echo "$(git push)"',
    'echo "`git reset --hard`"',
    'bash -c "git push"',
    "sh -lc 'git reset --hard'",
    'eval "git clean -fd"',
    'echo origin | xargs git push',
    'git -c alias.p=push p',
    "git -c alias.x='!git push' x",
  ];
  for (const command of blockedCommands) {
    const res = runGuardHook(JSON.stringify({ subagent_type: 'coding-agent', tool_input: { command } }));
    assert.equal(res.status, 2, `must BLOCK subagent command: ${command}`);
    assert.match(res.stderr, /Blocked:/);
  }
});

test('1d. agent-bash-guard.sh allows benign subagent commands without false positives', () => {
  const allowedCommands = [
    'git status',
    'git diff --stat',
    'git checkout main',
    'git checkout -b feature/safe',
    'git branch',
    'git branch -a',
    'git branch -d merged-branch',
    'git clean -n',
    'git clean --dry-run',
    'git restore --staged .',
    'git reset --soft HEAD~1',
    'git commit -m "fix git push && git reset --hard guard"',
    'git log --grep="git push"',
    'echo "git push && git clean -fdx"',
    "printf '%s\\n' 'git checkout .'",
    'command -v git',
    'git status # git push comment',
    '-n echo hello',
    '',
  ];
  for (const command of allowedCommands) {
    const res = runGuardHook(JSON.stringify({ subagent_type: 'coding-agent', tool_input: { command } }));
    assert.equal(res.status, 0, `must ALLOW benign subagent command: ${command}; stderr=${res.stderr}`);
  }
});

// ============================================================================
// 2. apps/firefox-ui-demo/scripts/codex-hooks/source-facts-check.sh
// ============================================================================

const ALL_FACTS_FIXTURE = {
  'registry.rs': 'let env = Arc::new(std::env::vars_os().collect());\n',
  'command_runner.rs': 'if is_non_inheritable_env_var(k) {} command.envs(snap);\n',
  'shell_environment.rs': 'new_case_insensitive("*TOKEN*"); "CODEX_GUARDIAN_DECISIONS_API_KEY";\n',
  'session.rs': '// session_id is equal to the root thread\n',
  'hook_runtime.rs': 'session_id: sess.session_id().into(), turn_id: turn_context.sub_id.clone()\n',
  'pre-tool-use.schema.json': '{"properties":{"turn_id":{},"session_id":{}}}\n',
  'InitializeResponse.json': '{"properties":{"userAgent":{}}}\n',
};

function installStubCurl(binDir, { status = '200', omitFile = null, logFile }) {
  const curlPath = path.join(binDir, 'curl');
  const fixtureDir = path.join(binDir, 'fixtures');
  fs.mkdirSync(fixtureDir, { recursive: true, mode: 0o700 });
  for (const [name, content] of Object.entries(ALL_FACTS_FIXTURE)) {
    fs.writeFileSync(path.join(fixtureDir, name), name === omitFile ? '// omitted\n' : content, { mode: 0o600 });
  }
  const script = `#!/bin/bash
set -u
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    --) shift; break ;;
    *) shift ;;
  esac
done
url="$1"
base=$(basename "$out")
if [ ${JSON.stringify(status)} = "200" ]; then
  cp "${fixtureDir}/$base" "$out"
else
  printf 'error body' > "$out"
fi
printf '%s' ${JSON.stringify(status)}
`;
  fs.writeFileSync(curlPath, script, { mode: 0o700 });
  return `${binDir}:${process.env.PATH || '/usr/bin:/bin'}`;
}

test('2a. source-facts-check.sh passes bash -n and rejects ref traversal, injection, bad args and symlinks', (t) => {
  const syntax = spawnSync('/bin/bash', ['-n', SOURCE_FACTS_SH], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const tmp = makeTmpDir(t);
  const logFile = path.join(tmp, 'curl.log');
  const stubPath = installStubCurl(path.join(tmp, 'bin'), { logFile });
  const env = { ...process.env, PATH: stubPath, TMPDIR: tmp };

  // Missing args and extra args
  assert.equal(runSourceFactsHook([], env).status, 2);
  assert.equal(runSourceFactsHook(['main', path.join(tmp, 'w'), 'extra'], env).status, 2);

  // Hostile ref values (traversal, query/fragment injection, curl globbing, leading dash/slash)
  for (const badRef of [
    '../../evil/repo/main',
    'main/..',
    'main//sub',
    'main?token=1',
    'main#frag',
    '-o/tmp/pwn',
    '/main',
    'main/',
    'main[0-9]',
    'main{a,b}',
    'main with space',
    'main/./sub',
  ]) {
    const res = runSourceFactsHook([badRef, path.join(tmp, 'work-ref')], env);
    assert.equal(res.status, 2, `must reject hostile ref: ${badRef}`);
  }
  assert.equal(fs.existsSync(logFile), false, 'curl must never be invoked for invalid refs');

  // Symlink work-dir rejected
  const realTarget = path.join(tmp, 'real-dir');
  const linkDir = path.join(tmp, 'link-dir');
  fs.mkdirSync(realTarget, { mode: 0o700 });
  fs.symlinkSync(realTarget, linkDir);
  assert.equal(runSourceFactsHook(['rust-v0.175.0', linkDir], env).status, 2);

  // Pre-planted symlink output file rejected without overwriting target
  const workDir = path.join(tmp, 'work-symlink-out');
  const victim = path.join(tmp, 'victim.txt');
  fs.mkdirSync(workDir, { mode: 0o700 });
  fs.writeFileSync(victim, 'ORIGINAL_SECRET', { mode: 0o600 });
  fs.symlinkSync(victim, path.join(workDir, 'registry.rs'));
  const resLinkOut = runSourceFactsHook(['rust-v0.175.0', workDir], env);
  assert.equal(resLinkOut.status, 2);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'ORIGINAL_SECRET', 'symlink target must remain untouched');
});

test('2b. source-facts-check.sh enforces https/globoff flags, verifies all 11 facts, catches missing fact, cleans up temp dir on failure', (t) => {
  const tmp = makeTmpDir(t);

  // Happy path: all 11 facts hold -> exit 0
  const logOk = path.join(tmp, 'curl-ok.log');
  const okWork = path.join(tmp, 'work-ok');
  const okPath = installStubCurl(path.join(tmp, 'bin-ok'), { logFile: logOk });
  const okRes = runSourceFactsHook(['rust-v0.175.0', okWork], { ...process.env, PATH: okPath, TMPDIR: tmp });
  assert.equal(okRes.status, 0, okRes.stderr + okRes.stdout);
  assert.match(okRes.stdout, /result=all-facts-hold/);
  const curlCalls = fs.readFileSync(logOk, 'utf8').trim().split('\n');
  assert.equal(curlCalls.length, 7);
  for (const call of curlCalls) {
    assert.match(call, /--proto =https/);
    assert.match(call, /--globoff/);
    assert.match(call, /-- https:\/\/raw\.githubusercontent\.com\/openai\/codex\/rust-v0\.175\.0\/codex-rs\//);
  }

  // Negative control: one missing fact -> exit 1
  const logMiss = path.join(tmp, 'curl-miss.log');
  const missWork = path.join(tmp, 'work-miss');
  const missPath = installStubCurl(path.join(tmp, 'bin-miss'), { omitFile: 'InitializeResponse.json', logFile: logMiss });
  const missRes = runSourceFactsHook(['rust-v0.175.0', missWork], { ...process.env, PATH: missPath, TMPDIR: tmp });
  assert.equal(missRes.status, 1);
  assert.match(missRes.stdout, /MISS.*userAgent/);
  assert.match(missRes.stdout, /result=facts-missing/);

  // Download failure (HTTP 404) with auto-created temp dir -> exit 2 and cleans up temp dir
  const failTmp = path.join(tmp, 'fail-tmpdir');
  fs.mkdirSync(failTmp, { mode: 0o700 });
  const log404 = path.join(tmp, 'curl-404.log');
  const failPath = installStubCurl(path.join(tmp, 'bin-404'), { status: '404', logFile: log404 });
  const failRes = runSourceFactsHook(['rust-v0.175.0'], { ...process.env, PATH: failPath, TMPDIR: failTmp });
  assert.equal(failRes.status, 2);
  assert.deepEqual(fs.readdirSync(failTmp), [], 'auto-created temp dir must be cleaned up on download failure');
});

// ============================================================================
// 3. apps/firefox-ui-demo/scripts/egdesk-all-on-live-measure.mjs
// ============================================================================

test('3a. all-on-live-measure: writeJourneyResults refuses symlinks and enforces 0600 on overwrite', (t) => {
  const tmp = makeTmpDir(t);
  const victim = path.join(tmp, 'victim.json');
  const link = path.join(tmp, 'results-link.json');
  fs.writeFileSync(victim, '{"untouched":true}', { mode: 0o644 });
  fs.symlinkSync(victim, link);

  assert.throws(() => writeJourneyResults(link, { overwritten: true }));
  assert.equal(fs.readFileSync(victim, 'utf8'), '{"untouched":true}');

  const regular = path.join(tmp, 'existing.json');
  fs.writeFileSync(regular, '{}', { mode: 0o644 });
  fs.chmodSync(regular, 0o644);
  writeJourneyResults(regular, { ok: true });
  assert.equal(fs.statSync(regular).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(regular, 'utf8')), { ok: true });
});

test('3b. all-on-live-measure: CLI parser rejects --out --send smuggling, trailing --switch, duplicates, non-decimal ints', async () => {
  const calls = [];
  const fetchImpl = async (...args) => { calls.push(args); throw new Error('network must not run'); };
  const runCli = async (argv) => {
    const err = [];
    const code = await runAllOnMeasureMain(argv, {
      env: { OPENAI_API_KEY: 'sk-synthetic-not-a-key-wave3-00000001' },
      fetchImpl,
      print: () => {},
      printError: line => err.push(line),
    });
    return { code, err };
  };

  for (const badArgv of [
    ['--out', '--send'],
    ['--plan', '--send'],
    ['--switch', 'foo', '--switch'],
    ['--out', '/tmp/a.json', '--out', '/tmp/b.json'],
    ['--token-ceiling', '0x100'],
    ['--token-ceiling', '1e3'],
    ['--max-requests', '10', '--max-requests', '20'],
  ]) {
    const res = await runCli(badArgv);
    assert.equal(res.code, EXIT.usage, `must refuse malformed argv: ${JSON.stringify(badArgv)}`);
  }
  assert.equal(calls.length, 0);
});

test('3c. all-on-live-measure: loadJourneyPlan throws PlanError (not TypeError) on null sw.env / array switches / prototype keys', (t) => {
  const tmp = makeTmpDir(t);
  const basePlan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'));
  const badMutations = [
    p => { p.world = []; },
    p => { p.world = { switches: [] }; },
    p => { p.world = { switches: { demo: { default: 'off', owner: 'L2', env: null } } }; },
    p => { p.world = { switches: { constructor: { default: 'off', owner: 'L2', env: { EGDESK_X: '1' } } } }; },
  ];
  for (const [idx, mutate] of badMutations.entries()) {
    const copy = structuredClone(basePlan);
    mutate(copy);
    const file = path.join(tmp, `bad-plan-${idx}.json`);
    fs.writeFileSync(file, JSON.stringify(copy), { mode: 0o600 });
    assert.throws(() => loadJourneyPlan(file), err => err instanceof PlanError);
  }
});

test('3d. all-on-live-measure: CHECK_FUNCTIONS reject NaN, null, negative elapsedMs and string coercions', () => {
  // calibrationValue: NaN / Infinity / '' / '0.9' must fail even with no min/max bounds
  for (const badP of [NaN, Infinity, -Infinity, '', '0.9', true]) {
    const res = CHECK_FUNCTIONS.calibrationValue({
      step: { seen: { calibration: [{ feature: 'f', judgments: [{ q: 'q1', p: badP }] }] } },
      args: { feature: 'f', q: 'q1' },
    });
    assert.equal(res.pass, false, `calibrationValue must fail for p=${String(badP)}`);
  }
  assert.equal(CHECK_FUNCTIONS.calibrationValue({
    step: { seen: { calibration: [{ feature: 'f', judgments: [{ q: 'q1', p: 0.8 }] }] } },
    args: { feature: 'f', q: 'q1', min: 0.5, max: 1.0 },
  }).pass, true);

  // elapsedTrue: null - 0 <= 2 must NOT pass
  assert.equal(CHECK_FUNCTIONS.elapsedTrue({
    step: { seen: { writerSeconds: [{ kind: 'explain_wait', claimed: null, actual: 0 }] } },
    args: { kind: 'explain_wait', within: 2 },
  }).pass, false);
  assert.equal(CHECK_FUNCTIONS.elapsedTrue({
    step: { seen: { writerSeconds: [{ kind: 'explain_wait', claimed: 10, actual: 11 }] } },
    args: { kind: 'explain_wait', within: 2 },
  }).pass, true);

  // layersMs: negative elapsedMs or null maxMs must fail
  assert.equal(CHECK_FUNCTIONS.layersMs({
    step: { requests: [{ family: 'memory', elapsedMs: -5000 }, { family: 'memory', elapsedMs: 6000 }] },
    args: { families: ['memory'], maxMs: 2000 },
  }).pass, false);
  assert.equal(CHECK_FUNCTIONS.layersMs({
    step: { requests: [{ family: 'memory', elapsedMs: 0 }] },
    args: { families: ['memory'], maxMs: null },
  }).pass, false);

  // taskChoices: null min must NOT pass (0 >= null === true)
  assert.equal(CHECK_FUNCTIONS.taskChoices({
    step: { seen: { browser: { note: { next: 'ask_user_in_chat', candidates: [] } } } },
    args: { min: null },
  }).pass, false);
});

// ============================================================================
// 4. apps/firefox-ui-demo/scripts/verify-joint-team-apps-offline.mjs
// ============================================================================

test('4. verify-joint-team-apps-offline: safe line parser and resilient SIGKILL teardown', async (t) => {
  // Non-JSON npm notices + multi-line chunks do not throw
  const parsed = parseRunnerReadyLines('npm warn config\n{bad json\n{"ready":false,"pid":55}\n{"ready":true,"pid":4242}\nextra');
  assert.equal(parsed.pid, 4242);
  assert.equal(parsed.remainder, 'extra');

  const noPid = parseRunnerReadyLines('{"ready":true,"pid":1}\n{"ready":true,"pid":"42"}\n');
  assert.equal(noPid.pid, null);

  // Teardown escalates SIGTERM -> SIGKILL when child hangs and still cleans mock + scratch on kill EPERM
  const scratch = makeTmpDir(t, 'egdesk-team-apps-teardown-');
  const child = makeFakeChild({ pid: 54321, exitOnSignal: 'SIGKILL' });
  const finished = new Promise(resolve => child.once('exit', resolve));
  const killCalls = [];
  let mockClosed = false;
  let mockConnClosed = false;
  const mock = {
    closeAllConnections() { mockConnClosed = true; },
    close() { mockClosed = true; },
  };
  await teardownTeamAppsHarness({
    runnerPid: 54322,
    proc: child,
    finished,
    mock,
    scratch,
    waitMs: 20,
    killWaitMs: 50,
    kill(pid, sig) {
      killCalls.push([pid, sig]);
      if (pid === 54322) {
        const err = new Error('operation not permitted');
        err.code = 'EPERM';
        throw err;
      }
      child.kill(sig);
    },
  });
  assert.ok(killCalls.some(([pid, sig]) => pid === -54321 && sig === 'SIGTERM'));
  assert.ok(killCalls.some(([pid, sig]) => pid === -54321 && sig === 'SIGKILL'));
  assert.equal(mockConnClosed, true);
  assert.equal(mockClosed, true);
  assert.equal(fs.existsSync(scratch), false);
});

// ============================================================================
// 5. apps/firefox-ui-demo/scripts/verify-firefox-mcp-first-codex-auth-flow.mjs
// ============================================================================

test('5. first-codex-auth-flow: rejects live ports 2828/6000 even when CLI+env agree and rejects falsy engineId', () => {
  const baseEnv = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1',
    EGDESK_QA_FIRST_CODEX_AUTH_FIXTURE: '1',
    EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '48832',
    EGDESK_QA_FIXTURE_TOKEN: 'only-a-synthetic-test-token',
    EGDESK_MARIONETTE_PORT: '28832',
    EGDESK_QA_REMOTE_AGENT_PORT: '60832',
    MOZ_HEADLESS: '1',
  };
  const now = Date.parse('2026-10-28T21:55:00Z');
  const makeArgs = (m, r) => [
    '--profile', '/tmp/egdesk-chat-test-example', '--evidence-root', '/tmp',
    '--marionette-port', m, '--remote-agent-port', r, '--deadline-utc', '2026-10-28T22:00:00Z',
  ];

  // Live Marionette 2828 rejected even when CLI & env both specify 2828
  assert.throws(
    () => firstCodexAuthOptions(makeArgs('2828', '60832'), { ...baseEnv, EGDESK_MARIONETTE_PORT: '2828' }, now),
    /reserved live/i,
  );
  // Live Remote Agent 6000 rejected even when CLI & env both specify 6000
  assert.throws(
    () => firstCodexAuthOptions(makeArgs('28832', '6000'), { ...baseEnv, EGDESK_QA_REMOTE_AGENT_PORT: '6000' }, now),
    /reserved live/i,
  );
  // Fixture port 2828 / 6000 rejected
  for (const livePort of ['2828', '6000']) {
    assert.throws(
      () => firstCodexAuthOptions(makeArgs('28832', '60832'), { ...baseEnv, EGDESK_QA_FIXTURE_PORT: livePort }, now),
    );
  }

  // assertFirstCodexSend rejects falsy non-null engineId values
  const opts = firstCodexAuthOptions(makeArgs('28832', '60832'), baseEnv, now);
  const draft = 'EGDESK_QA_TEXT_ONLY wave3';
  const before = { draft, wireClientThreadId: 'wire-room' };
  const mkPeer = (engineId) => ({
    fixture: true, firstCodexAuthFixture: true, profile: opts.profile,
    host: opts.bridge.host, port: opts.bridge.port, origin: opts.bridge.origin,
    firstCodexAuthBoundary: {
      kind: 'first-codex-auth-fixture-boundary-v1', auth: 'synthetic-fixture', chat: 'synthetic-fixture',
      providerIntegration: 'none-configured-for-first-auth', providerTurnObservation: 'not-instrumented',
      nativeProcessSpawnObservation: 'not-instrumented',
    },
    runs: [{ runId: 'qa-run-1', clientThreadId: 'wire-room' }],
    observed: {
      sends: [{ message: draft, clientThreadId: 'wire-room', profileEnabled: false, engineId, scenario: 'TEXT_ONLY', runId: 'qa-run-1' }],
      chatSendPostAttempts: { total: 1, signedOut: 0, signedIn: 1 },
      authBlockedSends: 0,
      authWrites: [{ route: '/auth/start' }, { route: '/auth/start' }],
      authResults: [{ outcome: 'cancel' }, { outcome: 'success' }],
    },
  });
  assert.equal(assertFirstCodexSend(mkPeer('codex'), before, opts), true);
  assert.equal(assertFirstCodexSend(mkPeer(undefined), before, opts), true);
  for (const badEngine of [false, 0, '']) {
    assert.throws(() => assertFirstCodexSend(mkPeer(badEngine), before, opts));
  }
});

// ============================================================================
// 6. apps/firefox-ui-demo/scripts/verify-firefox-mcp-chat-baseline.mjs
// ============================================================================

test('6. chat-baseline: refuses live port 2828, rejects flag-as-value, reports actual harness port', async () => {
  assert.deepEqual(parseBaselineOptions(['--help'], {}), { help: true });
  assert.throws(() => parseBaselineOptions(['--profile', '/tmp/egdesk-chat-test-a'], { EGDESK_MARIONETTE_PORT: '2828' }), /2828/);
  assert.throws(() => parseBaselineOptions(['--profile', '--help'], { EGDESK_MARIONETTE_PORT: '2829' }));
  assert.throws(() => parseBaselineOptions(['--profile', '--other'], { EGDESK_MARIONETTE_PORT: '2829' }));
  assert.throws(() => parseBaselineOptions(['--profile', '/tmp/a/../b'], { EGDESK_MARIONETTE_PORT: '2829' }));
  const parsed = parseBaselineOptions(['--profile', '/tmp/egdesk-chat-test-a'], { EGDESK_MARIONETTE_PORT: '28831' });
  assert.equal(parsed.marionettePort, 28831);

  let closed = false;
  const outputs = [];
  const report = await runChatBaseline(parsed, {
    createHarness: ({ profile, marionettePort }) => ({
      profile,
      marionettePort,
      stderrTail: '',
      async connect() {},
      async inspect(sel) {
        if (sel === '#egd-dock') return [{ visible: true, rect: { x: 0, y: 0, width: 120, height: 48 } }];
        return [];
      },
      async evaluateChrome() { return { connected: true, chatSurfaceVisible: false, visibleStatusText: [] }; },
      async screenshot() { return '/tmp/fake.png'; },
      async close() { closed = true; },
    }),
    stdout: line => outputs.push(line),
    stderr: () => {},
  });
  assert.equal(closed, true);
  assert.equal(report.marionettePort, 28831, 'must report actual attached port, not hardcoded 2829');
  assert.equal(JSON.parse(outputs[0]).marionettePort, 28831);
});

// ============================================================================
// 7. apps/firefox-ui-demo/scripts/verify-firefox-mcp-chat-origin-file-flow.mjs
// ============================================================================

test('7. chat-origin-file-flow: rejects non-canonical profile, guards zero offsetWidth, null scrollHeight, bad clips & null afterSequence', () => {
  const env = {
    EGDESK_QA_CHAT_ORIGIN_FILE_FIXTURE: '1', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '49321', EGDESK_QA_FIXTURE_TOKEN: 'owned-origin-verifier-token',
    MOZ_HEADLESS: '1', EGDESK_MARIONETTE_PORT: '2829',
  };
  const now = Date.parse('2026-10-25T22:40:00Z');
  assert.throws(() => chatOriginFileOptions(['--profile', '/owned/../evil', '--deadline-utc', '2026-10-25T22:46:00Z'], env, now));

  // readOriginEditorGeometry: null scrollHeight must NOT pass contentFits
  const rect = { left: 10, top: 10, right: 210, bottom: 130, width: 200, height: 120 };
  const style = { display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible' };
  const node = {
    isConnected: true, hidden: false, style,
    clientWidth: 200, clientHeight: 120, scrollWidth: 200, scrollHeight: null, scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => rect, contains: () => false,
    parentElement: {
      hidden: false, style: { ...style, overflowY: 'hidden' },
      offsetWidth: 0, offsetHeight: 0, clientWidth: 0, clientHeight: 0, clientLeft: 0, clientTop: 0,
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
      parentElement: null,
    },
  };
  node.ownerDocument = {
    elementFromPoint: () => node,
    defaultView: { innerWidth: 800, innerHeight: 600, getComputedStyle: n => n.style },
  };
  const geom = readOriginEditorGeometry(node);
  assert.equal(geom.contentFits, false, 'null scrollHeight must not coerce to <= clientHeight');
  assert.equal(Number.isNaN(geom.clips[0].rect.width), false, 'zero offsetWidth must not produce NaN');
  assert.equal(originEditorVisible(geom), false);

  // originEditorVisible: malformed clip returns false instead of throwing
  assert.equal(originEditorVisible({
    styledVisible: true, rect, viewport: { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 },
    contentFits: true, hits: Array(9).fill(true), clips: [null],
  }), false);
  assert.equal(originEditorVisible({
    styledVisible: true, rect, viewport: { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 },
    contentFits: true, hits: Array(9).fill(true), clips: [{ rect, x: 0, y: 0 }],
  }), false);

  // assertOriginRoomProjectReview rejects null afterSequence
  const room = { id: 'r1', clientThreadId: 'c1' };
  const peer = {
    original: null, fakeRpc: [], persisted: { requests: 0, events: 0, origins: [] }, preparedRoom: null,
    requests: [{
      sequence: 1, path: '/v1/files/projects/room-default', method: 'POST', status: 200, delegated: true,
      query: {}, request: { roomId: 'c1' },
      response: { ok: true, result: { roomId: 'c1', status: 'none', source: null, inheritance: null, override: null, project: null } },
    }],
  };
  const validGeom = {
    styledVisible: true, rect, viewport: { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 },
    contentFits: true, hits: Array(9).fill(true), clips: [],
  };
  const view = {
    thread: { id: 'r1', clientThreadId: 'c1', conversationId: null, messages: 0, requestProjectTarget: null },
    panelCount: 1, panelThreadId: 'r1', summary: { status: 'none', source: 'none' },
    effective: { source: 'none', geometry: validGeom }, chip: { count: 1, source: 'none' },
  };
  assert.throws(() => assertOriginRoomProjectReview(view, peer, room, 'none', null));
});

// ============================================================================
// 8. apps/firefox-ui-demo/scripts/verify-firefox-mcp-chat-profiles.mjs
// ============================================================================

test('8. chat-profiles: defaults away from 2828, rejects live ports/symlinks, catches NaN hudRightGap/hudRect', (t) => {
  const cfg = resolveChatProfilesConfig([], {});
  assert.equal(cfg.marionettePort, '2829', 'must default to isolated QA port 2829, never live 2828');
  for (const livePort of ['2828', '6000', '39218', '39219', '80', '99999', 'abc']) {
    assert.throws(() => resolveChatProfilesConfig([], { EGDESK_MARIONETTE_PORT: livePort }));
  }

  const tmp = makeTmpDir(t);
  const target = path.join(tmp, 'target.png');
  const link = path.join(tmp, 'shot.png');
  fs.writeFileSync(target, 'x', { mode: 0o600 });
  fs.symlinkSync(target, link);
  assert.throws(() => resolveChatProfilesConfig([link], {}), /symlink/i);

  const valid = {
    profileCheck: {
      profileIds: ['conversational-coding', 'tool-operator', 'coding-project-manager', 'codebase-explorer', 'implementation-worker', 'review-verifier'],
      dmProfile: 'conversational-coding', agendaProfile: 'coding-project-manager',
      createdProfile: 'implementation-worker', updatedProfile: 'review-verifier',
      updatedToolMode: 'verification', updatedPrompt: 'review and verification agent',
    },
    payloadCheck: {
      sentProfile: 'review-verifier', sentToolMode: 'verification',
      sentPrompt: 'review and verification agent', conversationId: 'conv-1',
    },
    visualCheck: {
      hudOpen: true, hudApp: 'chat', hudView: 'conversation', hudHidden: false,
      hudRect: { width: 420, height: 640 }, hudInsideViewport: true, hudRightGap: 12,
      userBubbleInsideHud: true, hasVisibleReviewChip: false, hasVisibleVerificationToolChip: false,
      selectedProfileInMenu: '검증',
    },
  };
  assert.deepEqual(evaluateChatProfileChecks(valid), []);

  // NaN false-green negative controls
  const nanGap = structuredClone(valid);
  nanGap.visualCheck.hudRightGap = NaN;
  assert.ok(evaluateChatProfileChecks(nanGap).includes('chat hud right dock'));

  const nanWidth = structuredClone(valid);
  nanWidth.visualCheck.hudRect.width = NaN;
  assert.ok(evaluateChatProfileChecks(nanWidth).includes('chat hud rectangle'));
});

// ============================================================================
// 9. apps/firefox-ui-demo/scripts/verify-firefox-mcp-chat-real-turn.mjs
// ============================================================================

test('9. chat-real-turn: rejects live 2828, no hardcoded 39218 fetch, validates canonical empty dir & file:// scheme', (t) => {
  const src = fs.readFileSync(path.join(SCRIPTS_DIR, 'verify-firefox-mcp-chat-real-turn.mjs'), 'utf8');
  assert.doesNotMatch(src, /http:\/\/127\.0\.0\.1:39218/);
  assert.match(src, /fixtureProbe\.body\?\.cancel\?\.\(\)/);

  assert.throws(() => assertRealTurnEnvironment({ EGDESK_QA_REAL_TURN: '1', EGDESK_MARIONETTE_PORT: '2828' }), /2828/);
  assert.throws(() => assertRealTurnEnvironment({ EGDESK_QA_REAL_TURN: '0', EGDESK_MARIONETTE_PORT: '2829' }));
  assert.throws(() => assertRealTurnEnvironment({ EGDESK_QA_REAL_TURN: '1', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_MARIONETTE_PORT: '2829' }));
  assert.equal(assertRealTurnEnvironment({ EGDESK_QA_REAL_TURN: '1', EGDESK_MARIONETTE_PORT: '2829' }).marionettePort, 2829);

  const tmp = makeTmpDir(t);
  const emptyDir = path.join(tmp, 'empty');
  const linkDir = path.join(tmp, 'link');
  fs.mkdirSync(emptyDir, { mode: 0o700 });
  fs.symlinkSync(emptyDir, linkDir);
  assert.equal(isCanonicalEmptyDir(emptyDir), true);
  assert.equal(isCanonicalEmptyDir(linkDir), false, 'symlink dir must be rejected');
  fs.writeFileSync(path.join(emptyDir, 'a.txt'), '1');
  assert.equal(isCanonicalEmptyDir(emptyDir), false, 'non-empty dir must be rejected');

  assert.equal(matchesLocalFileUri('file:///tmp/egdesk-real-abc.txt', '/tmp/egdesk-real-abc.txt'), true);
  assert.equal(matchesLocalFileUri('https://evil.invalid/tmp/egdesk-real-abc.txt', '/tmp/egdesk-real-abc.txt'), false, 'non-file URL must not match');
});

// ============================================================================
// 10. apps/firefox-ui-demo/scripts/verify-firefox-mcp-chat-run-outputs-flow.mjs
// ============================================================================

test('10. chat-run-outputs-flow: rejects non-canonical profile and null/NaN layout & scroll false-greens', () => {
  const env = {
    EGDESK_QA_RUN_OUTPUTS_FIXTURE: '1', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '39220', EGDESK_QA_FIXTURE_TOKEN: 'test-token-only-123456',
    MOZ_HEADLESS: '1', EGDESK_MARIONETTE_PORT: '2829',
  };
  const now = Date.parse('2026-10-26T00:00:00Z');
  assert.throws(() => chatRunOutputsOptions(['--profile', '/tmp/a/../b', '--deadline-utc', '2026-10-26T00:10:00Z'], env, now));

  const validLayout = () => ({
    visible: true, cardOverflowX: 0, metaOverflowX: 0,
    card: { left: 0, right: 300, top: 0, bottom: 180, width: 300, height: 180 },
    parts: [
      { left: 10, right: 110, top: 20, bottom: 40, width: 100, height: 20 },
      { left: 118, right: 158, top: 20, bottom: 40, width: 40, height: 20 },
      { left: 166, right: 236, top: 20, bottom: 40, width: 70, height: 20 },
    ],
  });
  assert.doesNotThrow(() => assertRunOutputMetaLayout(validLayout()));

  // Null/empty/NaN overflow & overlapping labels with null top/bottom must FAIL
  for (const mutate of [
    l => { l.cardOverflowX = null; },
    l => { l.metaOverflowX = ''; },
    l => { l.visible = 1; },
    l => { l.parts[0].top = null; l.parts[0].bottom = null; l.parts[1].left = 50; },
    l => { l.card.top = NaN; },
  ]) {
    const bad = validLayout();
    mutate(bad);
    assert.throws(() => assertRunOutputMetaLayout(bad));
  }

  // assertRunOutputViewPersistence: clientHeight=null (10 > null === true) must FAIL
  const badEntries = [
    {
      scope: '#s1',
      ui: {
        count: 1, fileOpenButtons: 0, details: [{ open: true }],
        result: { outcome: 'passed', headline: 'ok', tail: 'x', tailVisible: true },
        diffCount: 0, diffVisible: false, diffLines: [], text: '', commandState: 'ok',
        localScroll: [{ className: 'egdesk-run-result-tail', top: 5, scrollHeight: 10, clientHeight: null }],
      },
    },
    {
      scope: '#s2',
      ui: {
        count: 1, fileOpenButtons: 0, details: [{ open: true }],
        result: null, diffCount: 1, diffVisible: true, diffLines: [], text: '', commandState: null,
        localScroll: [],
      },
    },
  ];
  assert.throws(() => assertRunOutputViewPersistence(badEntries, badEntries));

  // runOutputClickAction returns 'blocked' (never throws) on malformed clips
  const box = { left: 10, right: 100, top: 10, bottom: 50, width: 90, height: 40 };
  const vp = { left: 0, right: 800, top: 0, bottom: 600, width: 800, height: 600 };
  assert.equal(runOutputClickAction({
    count: 1, visible: true, disabled: false, rect: box, bodyRect: vp, viewport: vp,
    scrollTop: 0, maxScroll: 100, clips: [null], hittable: true,
  }), 'blocked');
});

// ============================================================================
// 11. apps/firefox-ui-demo/scripts/verify-firefox-mcp-durable-history.mjs
// ============================================================================

test('11. durable-history: import-safe, refuses live 2828, guardedJson blocks symlinks/hardlinks/proto-pollution & dangling symlinks', (t) => {
  assert.throws(() => parseDurableHistoryOptions(['--phase', 'before'], { EGDESK_MARIONETTE_PORT: '2828' }), /2828/);
  assert.throws(() => parseDurableHistoryOptions(['--phase', '--other'], { EGDESK_MARIONETTE_PORT: '2829' }));
  assert.throws(() => parseDurableHistoryOptions(['--phase', 'before', '--phase', 'after'], { EGDESK_MARIONETTE_PORT: '2829' }));
  assert.equal(parseDurableHistoryOptions(['--phase', 'before'], { EGDESK_MARIONETTE_PORT: '2829' }).phase, 'before');

  const tmp = makeTmpDir(t);
  const goodFile = path.join(tmp, 'good.json');
  fs.writeFileSync(goodFile, JSON.stringify({ ok: true, nested: { a: 1 } }), { mode: 0o600 });
  assert.deepEqual(guardedJson(goodFile), { ok: true, nested: { a: 1 } });

  // Relative path rejected
  assert.throws(() => guardedJson('relative.json'), /absolute/i);

  // Symlink rejected
  const sym = path.join(tmp, 'sym.json');
  fs.symlinkSync(goodFile, sym);
  assert.throws(() => guardedJson(sym));

  // Hardlink (nlink > 1) rejected
  const linked = path.join(tmp, 'hard.json');
  fs.linkSync(goodFile, linked);
  assert.throws(() => guardedJson(linked));
  fs.unlinkSync(linked);

  // Prototype pollution keys rejected
  const protoFile = path.join(tmp, 'proto.json');
  fs.writeFileSync(protoFile, '{"__proto__":{"polluted":true}}', { mode: 0o600 });
  assert.throws(() => guardedJson(protoFile), /forbidden key/i);

  const ctorFile = path.join(tmp, 'ctor.json');
  fs.writeFileSync(ctorFile, '{"nested":{"constructor":{}}}', { mode: 0o600 });
  assert.throws(() => guardedJson(ctorFile), /forbidden key/i);

  // Malformed JSON includes filename context
  const badJson = path.join(tmp, 'broken-cp.json');
  fs.writeFileSync(badJson, '{invalid', { mode: 0o600 });
  assert.throws(() => guardedJson(badJson), /broken-cp\.json/);

  // Dangling symlink detected by pathExistsNoFollow (fs.existsSync returns false!)
  const dangling = path.join(tmp, 'dangling-checkpoint.json');
  fs.symlinkSync(path.join(tmp, 'nonexistent-target'), dangling);
  assert.equal(fs.existsSync(dangling), false);
  assert.equal(pathExistsNoFollow(dangling), true);
});

// ============================================================================
// 12. apps/firefox-ui-demo/scripts/verify-firefox-mcp-board-two-profiles.mjs
// ============================================================================

test('12. board-two-profiles: symlink-safe private writes, SIGKILL escalation & FD close check', async (t) => {
  const tmp = makeTmpDir(t);
  const victim = path.join(tmp, 'victim.json');
  const link = path.join(tmp, 'link.json');
  fs.writeFileSync(victim, 'KEEP', { mode: 0o644 });
  fs.symlinkSync(victim, link);
  assert.throws(() => writePrivateNoFollow(link, 'OVERWRITE'));
  assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP');

  const outFile = path.join(tmp, 'verification.json');
  fs.writeFileSync(outFile, '{}', { mode: 0o644 });
  fs.chmodSync(outFile, 0o644);
  writePrivateNoFollow(outFile, '{"ok":true}');
  assert.equal(fs.statSync(outFile).mode & 0o777, 0o600);

  // cleanupOwnedProcesses escalates to SIGKILL and survives throwing kill on one child
  const hungChild = makeFakeChild({ pid: 1001, exitOnSignal: 'SIGKILL' });
  const throwingChild = makeFakeChild({ pid: 1002 });
  throwingChild.kill = () => { throw new Error('EPERM'); };
  await cleanupOwnedProcesses([
    { child: hungChild, h: null, exited: new Promise(r => hungChild.once('exit', r)) },
    { child: throwingChild, h: { async close() { throw new Error('close fail'); } }, exited: Promise.resolve() },
  ], { waitMs: 15, killWaitMs: 50 });
  assert.deepEqual(hungChild.kills, ['SIGTERM', 'SIGKILL']);

  // Verify FD leak fix and stub error capture in source
  const src = fs.readFileSync(path.join(SCRIPTS_DIR, 'verify-firefox-mcp-board-two-profiles.mjs'), 'utf8');
  assert.match(src, /fs\.closeSync\(logFd\)/);
  assert.match(src, /stubErrors\.push\(err\)/);
});

// ============================================================================
// 13. apps/firefox-ui-demo/scripts/verify-firefox-mcp-briefing-multi-target.mjs
// ============================================================================

test('13. briefing-multi-target: refuses live ports 2828/6000, non-canonical profile, and non-finite receipt timestamps', () => {
  const now = Date.parse('2026-10-28T19:00:00Z');
  assert.throws(() => parseBriefingMultiCli([
    '--profile', '/explicit/../etc', '--deadline-utc', '2026-10-28T22:00:00Z', '--scenario', 'complete',
  ], now));

  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const scope = {
    engineId: 'codex', engineProfileId: 'codex-default', clientThreadId: 'room-a',
    conversationId: 'conv-a', sourceId: id(1), startLine: 5, endLine: 8,
  };
  const baseReceipt = {
    holdId: id(5), requestId: id(6), kind: 'capture-get', R: scope, account: 'a', epoch: 0,
    receivedAt: 100, deadlineAt: 1000, snapshotHash: 'f'.repeat(64), terminalCause: null, writeAttempted: false,
  };
  assert.doesNotThrow(() => assertHeldCaptureReceipt(baseReceipt, id(5), scope, 200));
  for (const patch of [
    { receivedAt: true },
    { receivedAt: '100' },
    { receivedAt: -Infinity },
    { deadlineAt: Infinity },
    { deadlineAt: '1000' },
  ]) {
    assert.throws(() => assertHeldCaptureReceipt({ ...baseReceipt, ...patch }, id(5), scope, 200));
  }

  const goodEnv = {
    EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_STATE_FIXTURES: '1', EGDESK_QA_REAL_TURN: '0',
    EGDESK_QA_FIXTURE_PORT: '49322', EGDESK_QA_FIXTURE_TOKEN: 'briefing-multi-test-token-1234',
    EGDESK_MARIONETTE_PORT: '2829',
  };
  assert.equal(assertBriefingMultiIsolation(goodEnv).marionettePort, 2829);
  for (const patch of [
    { EGDESK_MARIONETTE_PORT: '2828' },
    { EGDESK_QA_FIXTURE_PORT: '2828' },
    { EGDESK_QA_FIXTURE_PORT: '6000' },
    { EGDESK_QA_FIXTURE_PORT: '2829' },
    { EGDESK_QA_REMOTE_AGENT_PORT: '6000' },
  ]) {
    assert.throws(() => assertBriefingMultiIsolation({ ...goodEnv, ...patch }), undefined, JSON.stringify(patch));
  }
});

// ============================================================================
// 14. apps/firefox-ui-demo/scripts/verify-firefox-mcp-browser-agent-observation.mjs
// ============================================================================

test('14. browser-agent-observation: defaults to 2829, private mkdtemp screenshot, rejects live ports & limitedNotificationSummary length bug', (t) => {
  const cfg = resolveBrowserAgentObservationConfig([], {});
  assert.equal(cfg.marionettePort, '2829');
  assert.equal(cfg.screenshotPath, null, 'must not hardcode predictable /tmp path');
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => resolveBrowserAgentObservationConfig([], { EGDESK_MARIONETTE_PORT: livePort }));
  }

  const tmp = makeTmpDir(t);
  const target = path.join(tmp, 'victim.png');
  const link = path.join(tmp, 'shot.png');
  fs.writeFileSync(target, 'x', { mode: 0o600 });
  fs.symlinkSync(target, link);
  assert.throws(() => resolveBrowserAgentObservationConfig([link], {}), /symlink/i);

  // brw08Failures rejects non-string shadowButton.ref
  const brw08 = {
    frameButton: { ref: 'f1/el_1' }, frameInput: { ref: 'f1/el_2' },
    shadowButton: { ref: true },
    editor: { ref: 'el_3', value: boundedFieldValue('Draft', { editor: true }) },
    longNote: { ref: 'el_4', value: boundedFieldValue(LONG_NOTE_VALUE) },
    frameClickOk: true, shadowClickOk: true, editorFillOk: true, fillLongNoteOk: true, longNoteAfterLength: 8000,
  };
  assert.ok(brw08Failures(brw08).includes('open shadow root element'));

  // evaluateObservationCheck catches limitedNotificationSummary returning 2 items instead of 1
  const validCheck = {
    timeout: false, revealRef: 'el_1', inputRef: 'el_2', continueRef: 'el_3',
    clickOk: true, fillOk: true,
    clickObservation: {
      titleChanged: true, newVisibleText: ['Details ready for the agent'],
      newInteractiveElements: [{ label: 'Continue' }], focusedElement: { ref: 'el_2' },
    },
    fillFocusedElement: { value: '한글 입력' },
    clickHistoryLength: 1, fillHistoryLength: 2,
    clickActionEntry: { id: 'a1', titleChanged: true },
    fillActionEntry: { id: 'a2', focusedValue: '한글 입력' },
    clickNotification: { type: 'browser-dom-change', changed: true, summary: 'Details ready for the agent' },
    fillNotification: { type: 'browser-dom-change', changed: true, summary: '한글 입력', changes: { focusedElementChanged: true } },
    historySummary: [{ id: 'a1', notificationSummary: 'Details ready for the agent' }, { id: 'a2', notificationSummary: '한글 입력' }],
    limitedHistorySummary: [{ id: 'a2' }],
    notificationSummary: [{ summary: 'Details ready for the agent' }, { summary: '한글 입력' }],
    limitedNotificationSummary: [{ summary: '한글 입력' }],
    eventSummary: [{ id: 'a1' }, { id: 'a2', notificationSummary: '한글 입력' }],
    clearResult: { removed: 2 }, historyAfterClearLength: 0, cleanupCardCount: 0,
    brw08: { ...brw08, shadowButton: { ref: 'el_9' } },
  };
  assert.deepEqual(evaluateObservationCheck(validCheck), []);
  const extraNotif = structuredClone(validCheck);
  extraNotif.limitedNotificationSummary.push({ summary: 'extra' });
  assert.ok(evaluateObservationCheck(extraNotif).includes('limited notification summary'));

  const src = fs.readFileSync(path.join(SCRIPTS_DIR, 'verify-firefox-mcp-browser-agent-observation.mjs'), 'utf8');
  assert.match(src, /'--no-install'/);
  assert.match(src, /leafName\.startsWith\('egdesk-chat-test-'\)/);
});

// ============================================================================
// 15. apps/firefox-ui-demo/scripts/verify-firefox-mcp-browser-controls.mjs
// ============================================================================

test('15. browser-controls: import-safe, defaults to 2829, passes privilegedContext, rejects NaN titlebarHeight', (t) => {
  const cfg = resolveBrowserControlsConfig([], {});
  assert.equal(cfg.marionettePort, '2829');
  assert.equal(cfg.screenshotPath, null, 'must not hardcode predictable /tmp path');
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => resolveBrowserControlsConfig([], { EGDESK_MARIONETTE_PORT: livePort }));
  }

  const tmp = makeTmpDir(t);
  const target = path.join(tmp, 'victim.png');
  const link = path.join(tmp, 'shot.png');
  fs.writeFileSync(target, 'x', { mode: 0o600 });
  fs.symlinkSync(target, link);
  assert.throws(() => resolveBrowserControlsConfig([link], {}), /symlink/i);

  const valid = {
    hasBrowserApi: true, hasControls: true,
    afterNav: { uri: 'https://example.com/browser-control-b' },
    finalState: { uri: 'https://example.org/browser%20typed?x=1', historyLength: 4, historyIndex: 3 },
    sourceUri: 'https://example.org/browser%20typed?x=1',
    duplicateCreated: true, duplicateUri: 'https://example.com/browser-control-b',
    reloadResult: true, stopResult: true, homeResult: true,
    afterHome: { uri: 'https://duckduckgo.com/' },
    afterTypedEnter: { uri: 'https://example.org/browser%20typed?x=1' },
    enterDefaultPrevented: true,
    escapeValueBefore: 'https://example.org/browser%20typed?x=1',
    escapeValueAfter: 'https://example.org/browser%20typed?x=1',
    emptyBlurValue: 'https://example.org/browser%20typed?x=1',
    afterBack: { uri: 'https://duckduckgo.com/' },
    afterForward: { uri: 'https://example.org/browser%20typed?x=1' },
    homeUri: 'https://example.org/browser%20typed?x=1',
    buttonTitles: ['홈', '복제', '더보기'],
    pageTitle: 'Example', pageStatus: 'Ready', securityText: 'HTTPS',
    menuOpen: true, menuLabels: ['a', 'b', 'c', 'd', 'URL 복사'],
    deskWindowShell: {
      mounted: true, kind: 'browser', inputPolicy: 'native-content',
      titlebarCount: 1, identityCount: 1, toolbarCount: 1, progressCount: 1,
      resizeHandleCount: 8, minimizeDisabled: true, maximizeInteractive: true, titlebarHeight: 32,
    },
    dirty: true,
  };
  assert.deepEqual(evaluateBrowserControlsCheck(valid), []);

  // NaN / undefined titlebarHeight must FAIL (previously Math.abs(NaN - 32) > 0.75 === false!)
  for (const badHeight of [NaN, undefined, null, Infinity]) {
    const mutated = structuredClone(valid);
    mutated.deskWindowShell.titlebarHeight = badHeight;
    assert.ok(evaluateBrowserControlsCheck(mutated).includes('Browser Desk Window Shell'), `must fail for titlebarHeight=${String(badHeight)}`);
  }

  // String historyLength must FAIL
  const strHist = structuredClone(valid);
  strHist.finalState.historyLength = '4';
  assert.ok(evaluateBrowserControlsCheck(strHist).includes('history snapshot'));

  // Verify privilegedContext, --no-install and disposable profile guard in source
  const src = fs.readFileSync(path.join(SCRIPTS_DIR, 'verify-firefox-mcp-browser-controls.mjs'), 'utf8');
  assert.match(src, /context:\s*privilegedContext/);
  assert.match(src, /'--no-install'/);
  assert.match(src, /leafName\.startsWith\('egdesk-chat-test-'\)/);
});
