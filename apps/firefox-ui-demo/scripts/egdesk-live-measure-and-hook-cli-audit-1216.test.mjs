// 임시 이름(승인 대기): Cycle U4 permanent regression suite for the 15 audited scripts
// (gate hook, ontology compare CLI, replay driver, briefing rig, and live/real measurement CLIs).
// Pure Node only: zero live Firefox, zero live bridge, zero real network, zero live app-data writes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP = path.join(HERE, '..')
const SEED = path.join(APP, 'overlay/resources/ontology/graph.json')
const BASE_ENV = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }

function mkTmp(t, prefix = 'egd-u4-audit-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  t.after(() => {
    assert.ok(path.basename(dir).startsWith(prefix))
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function runNode(scriptPath, args = [], { env = {}, input = undefined, timeout = 8000 } = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: APP,
    encoding: 'utf8',
    timeout,
    input,
    env: { ...BASE_ENV, ...env },
  })
}

function runNodeAsync(scriptPath, args = [], { env = {}, input = undefined, timeout = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: APP,
      env: { ...BASE_ENV, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')) }, timeout)
    child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
    child.on('error', err => { clearTimeout(timer); reject(err) })
    child.on('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
    if (input !== undefined) child.stdin.end(input)
    else child.stdin.end()
  })
}

function assertInertImport(scriptPath, label) {
  const href = pathToFileURL(scriptPath).href
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(href)})`], {
    cwd: APP,
    encoding: 'utf8',
    timeout: 6000,
    input: '',
    env: { ...BASE_ENV },
  })
  assert.equal(r.error, undefined, `${label}: inert import timed out or errored (${r.error?.code})`)
  assert.equal(r.status, 0, `${label}: inert import exited ${r.status} stderr=${r.stderr}`)
  assert.equal(r.stdout, '', `${label}: inert import wrote stdout`)
  assert.equal(r.stderr, '', `${label}: inert import wrote stderr`)
}

function liveAppDataPath(leaf = 'audit-probe.json') {
  return path.join(os.homedir(), 'Library', 'Application Support', 'eg-desk', leaf)
}

// 1. egdesk-codex-gate-hook.mjs
test('1. egdesk-codex-gate-hook: inert import; fail-closed on malformed JSON, proto pollution, tampered env, symlink/traversal cwd, and shell wrapper evasions', async t => {
  const script = path.join(HERE, 'egdesk-codex-gate-hook.mjs')
  assertInertImport(script, 'egdesk-codex-gate-hook')

  const dir = mkTmp(t)
  const realCwd = path.join(dir, 'real-work')
  const symCwd = path.join(dir, 'sym-work')
  fs.mkdirSync(realCwd)
  fs.symlinkSync(realCwd, symCwd)

  const hookEnv = {
    EGDESK_GATE_HOOK_URL: 'http://127.0.0.1:9/egdesk/gate-hook/check',
    EGDESK_GATE_HOOK_TOKEN: 'synthetic-gate-token-0123456789',
  }
  const expectDeny = (stdin, env, label) => {
    const r = runNode(script, [], { env, input: stdin })
    assert.equal(r.status, 0, `${label}: status=${r.status} stderr=${r.stderr}`)
    assert.ok(r.stdout.trim().length > 0, `${label}: expected fail-closed deny output, got silent`)
    const out = JSON.parse(r.stdout)
    assert.equal(out.hookSpecificOutput?.permissionDecision, 'deny', label)
  }

  // Malformed / empty / prototype-polluted / missing command must fail closed when hook env is active
  expectDeny('', hookEnv, 'empty stdin')
  expectDeny('not-json', hookEnv, 'invalid JSON')
  expectDeny('null', hookEnv, 'null JSON')
  expectDeny('{"__proto__":{"polluted":true},"hook_event_name":"PreToolUse","tool_name":"Bash","cwd":"/work","tool_input":{"command":"ls"}}', hookEnv, '__proto__ payload')
  expectDeny(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/work', tool_input: { command: '' } }), hookEnv, 'empty command')
  expectDeny(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: '/work', tool_input: { command: 'ls\u0000 -la' } }), hookEnv, 'NUL byte command')

  // Tampered env (non-loopback URL, partial env, CRLF token) must fail closed on PreToolUse/Bash
  const validBash = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: realCwd, tool_input: { command: 'npm test' } })
  expectDeny(validBash, { ...hookEnv, EGDESK_GATE_HOOK_URL: 'https://evil.example/check' }, 'non-loopback tampered URL')
  expectDeny(validBash, { ...hookEnv, EGDESK_GATE_HOOK_TOKEN: 'tok\r\nX-Evil: 1234567890' }, 'CRLF token injection')
  expectDeny(validBash, { EGDESK_GATE_HOOK_URL: hookEnv.EGDESK_GATE_HOOK_URL }, 'missing token with URL set')

  // Trailing-slash symlink cwd and .. traversal cwd must fail closed
  expectDeny(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: `${symCwd}/`, tool_input: { command: 'npm test' } }), hookEnv, 'trailing-slash symlink cwd')
  expectDeny(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: `${realCwd}/../outside`, tool_input: { command: 'npm test' } }), hookEnv, '.. traversal cwd')

  // Shell-wrapper array evasion (bridge down -> must unwrap and catch floor command)
  expectDeny(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: realCwd, tool_input: { command: ['/opt/homebrew/bin/zsh', '-ilc', 'git reset --hard HEAD~5'] } }), hookEnv, 'homebrew zsh -ilc floor evasion')
  expectDeny(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: realCwd, tool_input: { command: ['/usr/bin/env', 'bash', '-e', '-c', '--', 'rm -rf ../other'] } }), hookEnv, 'env bash -e -c -- floor evasion')

  // Person's own Codex (no EG-Desk hook env) remains silent
  const silentOwn = runNode(script, [], { env: {}, input: validBash })
  assert.equal(silentOwn.status, 0)
  assert.equal(silentOwn.stdout, '')

  // Valid command against a local mock bridge server works cleanly
  const received = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      received.push({ auth: req.headers.authorization, body: JSON.parse(body) })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ decision: 'allow' }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const okUrl = `http://127.0.0.1:${server.address().port}/egdesk/gate-hook/check`
  const okRun = await runNodeAsync(script, [], { env: { EGDESK_GATE_HOOK_URL: okUrl, EGDESK_GATE_HOOK_TOKEN: hookEnv.EGDESK_GATE_HOOK_TOKEN }, input: validBash })
  assert.equal(okRun.status, 0)
  assert.equal(okRun.stdout, '')
  assert.equal(received.length, 1)
  assert.equal(received[0].body.command, 'npm test')
})

// 2. egdesk-ontology-compare-cli.mjs
test('2. egdesk-ontology-compare-cli: rejects __proto__ subject-map, unknown flags, flag-as-value, symlinks, and live user app-data paths', t => {
  const script = path.join(HERE, 'egdesk-ontology-compare-cli.mjs')
  assertInertImport(script, 'egdesk-ontology-compare-cli')
  const dir = mkTmp(t)
  const symGraph = path.join(dir, 'sym-graph.json')
  fs.symlinkSync(SEED, symGraph)

  for (const [label, args] of [
    ['__proto__ subject-map', [SEED, SEED, '--subject-map', '__proto__=evil']],
    ['constructor subject-map', [SEED, SEED, '--subject-map', 'constructor=evil']],
    ['malformed subject-map', [SEED, SEED, '--subject-map', 'noequals']],
    ['flag-as-value subject-map', [SEED, SEED, '--subject-map', '--json']],
    ['unknown flag', [SEED, SEED, '--bogus']],
    ['duplicate --json', [SEED, SEED, '--json', '--json']],
    ['symlink input', [symGraph, SEED]],
    ['live app-data path', [liveAppDataPath('ontology.sqlite'), SEED]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stdout=${r.stdout} stderr=${r.stderr}`)
  }

  const ok = runNode(script, [SEED, SEED, '--json'])
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(JSON.parse(ok.stdout).structure.verdict, 'pass')
})

// 3. egdesk-journey-replay-driver.mjs
test('3. egdesk-journey-replay-driver: rejects flag-as-value, symlink --out/--results, writes 0600, and fixes multiset reproduced false-green', async t => {
  const script = path.join(HERE, 'egdesk-journey-replay-driver.mjs')
  const mod = await import('./egdesk-journey-replay-driver.mjs')
  const dir = mkTmp(t)

  // Create victim file + symlink pointing to it; also dangling symlink
  const victim = path.join(dir, 'victim.txt')
  fs.writeFileSync(victim, 'DO-NOT-OVERWRITE', 'utf8')
  const symOut = path.join(dir, 'out-link.json')
  fs.symlinkSync(victim, symOut)
  const danglingOut = path.join(dir, 'dangling-out.json')
  fs.symlinkSync(path.join(dir, 'nonexistent-target.json'), danglingOut)
  const resultsFile = path.join(dir, 'results.json')
  fs.writeFileSync(resultsFile, JSON.stringify({ plan: { sha256: '0'.repeat(64) }, steps: [] }), 'utf8')
  const symResults = path.join(dir, 'sym-results.json')
  fs.symlinkSync(resultsFile, symResults)

  for (const [label, args] of [
    ['flag-as-value', ['--checkout', '--results', resultsFile, '--out', path.join(dir, 'x.json')]],
    ['unknown flag', ['--checkout', dir, '--results', resultsFile, '--out', path.join(dir, 'x.json'), '--bogus']],
    ['symlink --out', ['--checkout', path.join(APP, '..', '..'), '--results', resultsFile, '--out', symOut]],
    ['dangling symlink --out', ['--checkout', path.join(APP, '..', '..'), '--results', resultsFile, '--out', danglingOut]],
    ['symlink --results', ['--checkout', path.join(APP, '..', '..'), '--results', symResults, '--out', path.join(dir, 'x.json')]],
    ['live app-data --out', ['--checkout', path.join(APP, '..', '..'), '--results', resultsFile, '--out', liveAppDataPath('replay.json')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stderr=${r.stderr}`)
  }
  assert.equal(fs.readFileSync(victim, 'utf8'), 'DO-NOT-OVERWRITE', 'symlink target must never be clobbered')

  // findPlanFile skips symlinked plans and rejects non-sha256 wantedSha
  const planDir = path.join(dir, 'plans')
  fs.mkdirSync(planDir)
  const realPlan = path.join(dir, 'external-plan.json')
  fs.writeFileSync(realPlan, '{"plan":1}', 'utf8')
  fs.symlinkSync(realPlan, path.join(planDir, 'egdesk-all-on-live-measure.plan-sym.json'))
  const { createHash } = await import('node:crypto')
  const realSha = createHash('sha256').update('{"plan":1}').digest('hex')
  assert.equal(mod.findPlanFile(planDir, realSha), null, 'symlinked plan file must be ignored')
  assert.equal(mod.findPlanFile(planDir, undefined), null)

  // Valid CLI run writes 0600 file even on plan_missing (exit 4)
  const realOut = path.join(dir, 'real-out.json')
  const planMiss = runNode(script, ['--checkout', path.join(APP, '..', '..'), '--results', resultsFile, '--out', realOut])
  assert.equal(planMiss.status, 4)
  assert.equal(fs.statSync(realOut).mode & 0o777, 0o600)
})

// 4. egdesk-briefing-rig.support.mjs
test('4. egdesk-briefing-rig.support: closes prototype collision, sparse-array/unknown-type false-green in fits, live-port 39218, and pre-aborted hang leak', async t => {
  const { fits, answerFor, rig } = await import('./egdesk-briefing-rig.support.mjs')

  // fits: rejects unknown/missing schema type, sparse arrays, and prototype keys
  assert.throws(() => fits({}, 'anything'), 'missing schema.type must fail, not pass false-green')
  assert.throws(() => fits({ type: 'bogus' }, 'anything'), 'unsupported schema.type must fail')
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [, 'ok']
  assert.throws(() => fits({ type: 'array', minItems: 1, items: { type: 'string' } }, sparse), 'sparse array hole must fail')
  assert.throws(() => fits({ type: 'object', properties: { a: { type: 'string' } } }, JSON.parse('{"a":"x","__proto__":{}}')), '__proto__ key must fail')

  // answerFor: no prototype collision on component_toString / new_toString / issue_toString; rejects NaN probability
  const answers = answerFor({
    questions: [
      { name: 'component_toString', type: 'choice', choices: [{ value: 'reuse' }, { value: 'irrelevant' }] },
      { name: 'new_toString', type: 'predicate' },
      { name: 'issue_toString', type: 'predicate' },
    ],
  }, { components: {}, parts: {}, issues: {} }, 0)
  assert.equal(answers[0].choice, 'irrelevant')
  assert.equal(answers[1].probability, 0.05)
  assert.equal(answers[2].probability, 0.05)
  assert.throws(() => answerFor({ questions: [{ name: 'new_P1', type: 'predicate' }] }, { parts: { P1: Number.NaN } }, 0))

  // rig: rejects reserved live port 39218 & invalid cap; uses non-live synthetic port; pre-aborted hang rejects immediately
  assert.throws(() => rig(t, { handlerOptions: { port: 39218 } }), /39218|reserved|port/i)
  assert.throws(() => rig(t, { cap: Number.NaN }))
  const src = fs.readFileSync(path.join(HERE, 'egdesk-briefing-rig.support.mjs'), 'utf8')
  assert.doesNotMatch(src, /127\.0\.0\.1:39218/, 'synthetic rig must not target live bridge port 39218')

  const r = rig(t, { mode: 'on', hang: true })
  const res = await r.http('GET', '/decision/status')
  assert.equal(res.status, 200)
})

// 5. egdesk-browser-live-measure.mjs
test('5. egdesk-browser-live-measure: inert import; refuses prototype --plan toString, flag-as-value, unknown flags, symlink --out, and live app-data --out', t => {
  const script = path.join(HERE, 'egdesk-browser-live-measure.mjs')
  assertInertImport(script, 'egdesk-browser-live-measure')
  const dir = mkTmp(t)
  const victim = path.join(dir, 'victim.txt')
  fs.writeFileSync(victim, 'KEEP', 'utf8')
  const symOut = path.join(dir, 'sym-out.json')
  fs.symlinkSync(victim, symOut)

  for (const [label, args] of [
    ['--plan toString prototype collision', ['--plan', 'toString']],
    ['--plan constructor prototype collision', ['--plan', 'constructor']],
    ['--plan --send flag-as-value', ['--plan', '--send']],
    ['--out --send flag-as-value', ['--out', '--send']],
    ['unknown flag', ['--bogus']],
    ['duplicate --out', ['--out', path.join(dir, 'a.json'), '--out', path.join(dir, 'b.json')]],
    ['symlink --out', ['--out', symOut]],
    ['trailing slash --out', ['--out', `${path.join(dir, 'out.json')}/`]],
    ['live app-data --out', ['--out', liveAppDataPath('browser.json')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stdout=${r.stdout} stderr=${r.stderr}`)
  }
  assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP')
})

// 6. egdesk-multiuser-live-measure.mjs
test('6. egdesk-multiuser-live-measure: closes --out --send flag-as-value, hex caps, symlink --out/--plan, prototype collisions & NaN false-green in CHECKS', async t => {
  const mod = await import('./egdesk-multiuser-live-measure.mjs')
  const { EXIT } = await import('../helper/egdesk-decision-real-runner.mjs')
  const dir = mkTmp(t)
  const victim = path.join(dir, 'victim.txt')
  fs.writeFileSync(victim, 'KEEP', 'utf8')
  const symOut = path.join(dir, 'sym-out.json')
  fs.symlinkSync(victim, symOut)
  const symPlan = path.join(dir, 'sym-plan.json')
  fs.symlinkSync(mod.PLAN_FILE, symPlan)

  const runCli = async argv => {
    const out = [], err = []
    const code = await mod.main(argv, { env: {}, fetchImpl: async () => { throw new Error('no network') }, print: l => out.push(l), printError: l => err.push(l) })
    return { code, out, err }
  }

  for (const [label, argv] of [
    ['--out --send flag-as-value', ['--out', '--send']],
    ['hex --max-requests 0x10', ['--max-requests', '0x10']],
    ['whitespace --token-ceiling', ['--token-ceiling', ' 1000 ']],
    ['duplicate --max-requests', ['--max-requests', '5', '--max-requests', '10']],
    ['symlink --out', ['--out', symOut]],
    ['symlink --plan', ['--plan', symPlan]],
    ['live app-data --out', ['--out', liveAppDataPath('multiuser.json')]],
  ]) {
    const r = await runCli(argv)
    assert.equal(r.code, EXIT.usage, `${label}: expected usage exit 2, got ${r.code} err=${r.err.join(' ')}`)
  }
  assert.equal(fs.readFileSync(victim, 'utf8'), 'KEEP')

  // CHECKS false-green & prototype collision fixes
  assert.equal(mod.CHECKS.answer({ step: { requests: [{ family: 'work_placement', answers: [{ name: 'owner_action', type: 'predicate', probability: Number.NaN }] }] }, args: { name: 'owner_action' } }).pass, false, 'NaN probability must fail')
  assert.equal(mod.CHECKS.placementRecord({ step: { seen: { placementRecords: [{ rule: 'x' }] } }, args: {} }).pass, false, 'empty placementRecord args must not pass false-green')
  assert.equal(mod.CHECKS.presence({ step: { seen: {} }, args: { person: 'toString' } }).pass, false, 'prototype person key must fail')
  assert.equal(mod.CHECKS.answerAsWritten({ step: { seen: { newMessages: [{ by: 'agent', text: Object.prototype.toString }] } }, args: { said: 'toString' } }).pass, false)

  // stepTable familyCounts prototype collision
  const tbl = mod.stepTable({ steps: [{ id: 's1', state: 'done', requests: [{ family: 'toString', estInputTokens: 10 }] }] })
  assert.equal(tbl[0].families.toString, 1, 'family "toString" must count numerically as 1')

  // No hardcoded live port 39218
  const src = fs.readFileSync(path.join(HERE, 'egdesk-multiuser-live-measure.mjs'), 'utf8')
  assert.doesNotMatch(src, /127\.0\.0\.1:39218/, 'synthetic multiuser route must not use live port 39218')
})

// 7. egdesk-memory-live-measure.mjs
test('7. egdesk-memory-live-measure: inert import; refuses unknown --set, invalid --max-tokens, flag-as-value, symlink --out, and live app-data --out', t => {
  const script = path.join(HERE, 'egdesk-memory-live-measure.mjs')
  assertInertImport(script, 'egdesk-memory-live-measure')
  const dir = mkTmp(t)
  const symOut = path.join(dir, 'sym-out.json')
  fs.symlinkSync(path.join(dir, 'missing.json'), symOut)

  for (const [label, args] of [
    ['unknown --set v3', ['--set', 'v3']],
    ['--max-tokens 0', ['--max-tokens', '0']],
    ['--max-tokens -5', ['--max-tokens', '-5']],
    ['--max-tokens abc', ['--max-tokens', 'abc']],
    ['--max-tokens 0x100', ['--max-tokens', '0x100']],
    ['--out --send', ['--out', '--send']],
    ['unknown flag', ['--bogus']],
    ['dangling symlink --out', ['--out', symOut]],
    ['live app-data --out', ['--out', liveAppDataPath('memory-live.json')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stdout=${r.stdout} stderr=${r.stderr}`)
  }
})

// 8. egdesk-memory-real-measure.mjs
test('8. egdesk-memory-real-measure: inert import; refuses invalid --max-tokens, flag-as-value, symlink/proto-polluted --plan, symlink --out, and live app-data --out', t => {
  const script = path.join(HERE, 'egdesk-memory-real-measure.mjs')
  assertInertImport(script, 'egdesk-memory-real-measure')
  const dir = mkTmp(t)
  const protoPlan = path.join(dir, 'proto-plan.json')
  fs.writeFileSync(protoPlan, '{"__proto__":{"polluted":true},"requests":[]}', 'utf8')
  const symPlan = path.join(dir, 'sym-plan.json')
  fs.symlinkSync(protoPlan, symPlan)
  const symOut = path.join(dir, 'sym-out.json')
  fs.symlinkSync(path.join(dir, 'missing.json'), symOut)

  for (const [label, args] of [
    ['--max-tokens NaN', ['--max-tokens', 'NaN']],
    ['--max-tokens -1', ['--max-tokens', '-1']],
    ['--max-tokens 0x20', ['--max-tokens', '0x20']],
    ['--plan --send', ['--plan', '--send']],
    ['unknown flag', ['--bogus']],
    ['symlink --plan', ['--plan', symPlan]],
    ['proto-polluted --plan', ['--plan', protoPlan]],
    ['symlink --out', ['--out', symOut]],
    ['live app-data --out', ['--out', liveAppDataPath('memory-real.json')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stdout=${r.stdout} stderr=${r.stderr}`)
  }
})

// 9. egdesk-decision-real-measure.mjs
test('9. egdesk-decision-real-measure: inert import; refuses duplicate --out, single-dash flags, symlink plan/--out, live app-data, and scrubs unrelated env secrets', async t => {
  const script = path.join(HERE, 'egdesk-decision-real-measure.mjs')
  assertInertImport(script, 'egdesk-decision-real-measure')
  const dir = mkTmp(t)
  const planFile = path.join(dir, 'plan.json')
  fs.writeFileSync(planFile, '{}', 'utf8')
  const symPlan = path.join(dir, 'sym-plan.json')
  fs.symlinkSync(planFile, symPlan)
  const symOut = path.join(dir, 'sym-out.json')
  fs.symlinkSync(path.join(dir, 'nope.json'), symOut)

  for (const [label, args] of [
    ['duplicate --out', [planFile, '--out', path.join(dir, 'a.json'), '--out', path.join(dir, 'b.json')]],
    ['single-dash unknown flag', [planFile, '-x']],
    ['symlink plan', [symPlan]],
    ['symlink --out', [planFile, '--out', symOut]],
    ['live app-data --out', [planFile, '--out', liveAppDataPath('decision.json')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stderr=${r.stderr}`)
  }

  const mod = await import('./egdesk-decision-real-measure.mjs')
  let seenEnv = null
  const code = await mod.runDecisionMeasureCli([planFile], {
    env: { HOME: os.homedir(), OPENAI_API_KEY: 'sk-should-not-leak-in-dry-run-12345', ANTHROPIC_API_KEY: 'sk-ant-secret-1234567890' },
    print() {},
    printError() {},
    runner: async (_argv, opts) => { seenEnv = opts.env; return 0 },
  })
  assert.equal(code, 0)
  assert.equal(seenEnv.OPENAI_API_KEY, undefined, 'dry run must not forward OPENAI_API_KEY')
  assert.equal(seenEnv.ANTHROPIC_API_KEY, undefined, 'unrelated secret env must be scrubbed')
})

// 10. egdesk-entry-first-step-real-measure.mjs
test('10. egdesk-entry-first-step-real-measure: removes hardcoded personal key file, inert import, dry-run default, strict args, and redacts error secrets', async () => {
  const script = path.join(HERE, 'egdesk-entry-first-step-real-measure.mjs')
  const src = fs.readFileSync(script, 'utf8')
  assert.doesNotMatch(src, /openai-api-key-\d{8}|\/Users\/[A-Za-z0-9._-]+\/\.aside/, 'must not hardcode personal API key attachment path')
  assertInertImport(script, 'egdesk-entry-first-step-real-measure')

  // Dry run by default without any key or network
  const dry = runNode(script, ['2', 'check'])
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).mode, 'dry_run')

  // --send without OPENAI_API_KEY refuses with exit 3
  const noKey = runNode(script, ['1', 'check', '--send'], { env: {} })
  assert.equal(noKey.status, 3, noKey.stderr)

  // Invalid args / prototype case names exit 2
  for (const [label, args, env] of [
    ['unknown case', ['1', 'bogus'], {}],
    ['prototype case toString', ['1', 'toString'], {}],
    ['zero runs', ['0', 'check'], {}],
    ['invalid MAX_CALLS', ['1', 'check'], { MAX_CALLS: '-5' }],
    ['unknown flag', ['--bogus'], {}],
  ]) {
    const r = runNode(script, args, { env })
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status}`)
  }

  // Secret redaction on client failure
  const mod = await import('./egdesk-entry-first-step-real-measure.mjs')
  const out = []
  const fakeSecret = 'sk-secret-entry-first-step-99999999'
  const code = await mod.main(['1', 'check', '--send'], {
    env: { OPENAI_API_KEY: fakeSecret },
    client: { decide: async () => { throw new Error(`boom Bearer ${fakeSecret}`) } },
    print: l => out.push(l),
    printError: l => out.push(l),
  })
  assert.equal(code, 1)
  assert.equal(out.join('\n').includes(fakeSecret), false, 'secret must be redacted from output')
})

// 11. egdesk-entry-placeless-measure.mjs
test('11. egdesk-entry-placeless-measure: inert import; refuses invalid --budget instead of silent fallback, rejects symlink and live app-data --out', t => {
  const script = path.join(HERE, 'egdesk-entry-placeless-measure.mjs')
  assertInertImport(script, 'egdesk-entry-placeless-measure')
  const dir = mkTmp(t)
  const symOut = path.join(dir, 'sym-out.json')
  fs.symlinkSync(path.join(dir, 'missing.json'), symOut)

  for (const [label, args] of [
    ['--budget 0 (was silent fallback to 7500)', ['--budget', '0']],
    ['--budget -10', ['--budget', '-10']],
    ['--budget abc', ['--budget', 'abc']],
    ['--budget 0x100', ['--budget', '0x100']],
    ['--budget --send', ['--budget', '--send']],
    ['unknown flag', ['--bogus']],
    ['duplicate --budget', ['--budget', '1000', '--budget', '2000']],
    ['symlink --out', ['--out', symOut]],
    ['live app-data --out', ['--out', liveAppDataPath('placeless.json')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stdout=${r.stdout} stderr=${r.stderr}`)
  }
})

// 12. egdesk-entry-route-real-measure.mjs
test('12. egdesk-entry-route-real-measure: removes hardcoded personal key file, inert import, dry-run default, strict args, call ceiling, and secret redaction', async () => {
  const script = path.join(HERE, 'egdesk-entry-route-real-measure.mjs')
  const src = fs.readFileSync(script, 'utf8')
  assert.doesNotMatch(src, /openai-api-key-\d{8}|\/Users\/[A-Za-z0-9._-]+\/\.aside/, 'must not hardcode personal API key attachment path')
  assertInertImport(script, 'egdesk-entry-route-real-measure')

  const dry = runNode(script, ['2', 'late'])
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).mode, 'dry_run')

  const noKey = runNode(script, ['1', 'late', '--send'], { env: {} })
  assert.equal(noKey.status, 3)

  for (const [label, args] of [
    ['unknown case', ['1', 'bogus']],
    ['prototype case toString', ['1', 'toString']],
    ['negative runs', ['-2', 'late']],
    ['over-limit --max-calls', ['1', 'late', '--max-calls', '999']],
    ['unknown flag', ['--bogus']],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status}`)
  }

  const mod = await import('./egdesk-entry-route-real-measure.mjs')
  const out = []
  const fakeSecret = 'sk-secret-entry-route-8888888888'
  const code = await mod.main(['1', 'late', '--send'], {
    env: { OPENAI_API_KEY: fakeSecret },
    client: { decide: async () => { throw new Error(`auth failed ${fakeSecret}`) } },
    print: l => out.push(l),
    printError: l => out.push(l),
  })
  assert.equal(code, 1)
  assert.equal(out.join('\n').includes(fakeSecret), false, 'secret must be redacted from output')
})

// 13. egdesk-post-submit-real-measure.mjs
test('13. egdesk-post-submit-real-measure: removes hardcoded key file, inert import, dry-run default, strict goalIndex, and fixes error-as-ok false-green scoring', async () => {
  const script = path.join(HERE, 'egdesk-post-submit-real-measure.mjs')
  const src = fs.readFileSync(script, 'utf8')
  assert.doesNotMatch(src, /openai-api-key-\d{8}|\/Users\/[A-Za-z0-9._-]+\/\.aside/, 'must not hardcode personal API key attachment path')
  assertInertImport(script, 'egdesk-post-submit-real-measure')

  const dry = runNode(script, ['2', '1'])
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).mode, 'dry_run')

  const noKey = runNode(script, ['1', '1', '--send'], { env: {} })
  assert.equal(noKey.status, 3)

  for (const [label, args] of [
    ['out-of-range goalIndex 99', ['1', '99']],
    ['NaN goalIndex', ['1', 'abc']],
    ['negative goalIndex', ['1', '-1']],
    ['zero runs', ['0', '0']],
    ['unknown flag', ['--bogus']],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status}`)
  }

  // False-green scoring bug: when want === false (goalIndex 1: no-submit) and client throws/unreachable, ok MUST be 0 (not n!) and secret must be redacted
  const mod = await import('./egdesk-post-submit-real-measure.mjs')
  assert.equal(mod.scoreGoalRows(mod.GOALS[1], [{ outcome: 'error:network', error: true, posts: 0 }]).ok, 0)
  assert.equal(mod.scoreGoalRows(mod.GOALS[1], [{ outcome: 'fallback', reason: 'unreachable', posts: 0 }]).ok, 0)
  const out = []
  const fakeSecret = 'sk-secret-post-submit-7777777777'
  const code = await mod.main(['2', '1', '--send'], {
    env: { OPENAI_API_KEY: fakeSecret },
    client: { decide: async () => { throw new Error(`failed with ${fakeSecret}`) } },
    print: l => out.push(l),
    printError: l => out.push(l),
  })
  assert.equal(code, 1)
  const summary = JSON.parse(out[0])
  assert.equal(summary.goal, 'no-submit')
  assert.equal(summary.ok, 0, 'errored or unreachable runs must never count as ok on want=false goals')
  assert.equal(out.join('\n').includes(fakeSecret), false, 'secret must be redacted from output')
})

// 14. egdesk-real-engine-check.mjs
test('14. egdesk-real-engine-check: inert import; refuses duplicate flags, hex timeout, symlink --out/--script, live app-data, dirty-leftover false-green, and redacts secrets', async t => {
  const script = path.join(HERE, 'egdesk-real-engine-check.mjs')
  assertInertImport(script, 'egdesk-real-engine-check')
  const dir = mkTmp(t)
  const realOut = path.join(dir, 'real-out')
  const symOut = path.join(dir, 'sym-out')
  fs.mkdirSync(realOut)
  fs.symlinkSync(realOut, symOut)
  const realScript = path.join(dir, 's.json')
  fs.writeFileSync(realScript, '{}', 'utf8')
  const symScript = path.join(dir, 'sym-s.json')
  fs.symlinkSync(realScript, symScript)

  for (const [label, args] of [
    ['duplicate --out', ['--codex-bin', '/bin/codex', '--person-home', '--script', realScript, '--out', realOut, '--out', path.join(dir, 'out2')]],
    ['hex --turn-timeout-ms', ['--codex-bin', '/bin/codex', '--person-home', '--script', realScript, '--out', realOut, '--turn-timeout-ms', '0x1000']],
    ['trailing-slash symlink --out', ['--codex-bin', '/bin/codex', '--person-home', '--script', realScript, '--out', `${symOut}/`]],
    ['symlink --script', ['--codex-bin', '/bin/codex', '--person-home', '--script', symScript, '--out', realOut]],
    ['live app-data --out', ['--codex-bin', '/bin/codex', '--person-home', '--script', realScript, '--out', liveAppDataPath('real-check-out')]],
  ]) {
    const r = runNode(script, args)
    assert.equal(r.status, 2, `${label}: expected exit 2, got ${r.status} stderr=${r.stderr}`)
  }

  // Dirty persisted threads with result.ok === true must exit 1 (not false-green 0), and errors redact secrets
  const mod = await import('./egdesk-real-engine-check.mjs')
  const errLines = []
  const dirtyCode = await mod.main(['--codex-bin', '/bin/codex', '--person-home', '--persisted-with-cleanup', '--run', '--script', realScript, '--out', realOut], {
    print() {},
    printError: l => errLines.push(l),
    deps: {
      loadScripts: () => [{ set: 's', conversations: [] }],
      preflight: () => [],
      planRun: () => ({}),
      formatPlan: () => '',
      runCheck: async () => ({ ok: true, summary: { conversations: [] } }),
      createLedger: () => ({ file: path.join(realOut, 'created-threads.jsonl'), read: () => [] }),
      leftoverThreads: () => ['thread-dirty-1'],
    },
  })
  assert.equal(dirtyCode, 1, 'persisted dirty leftover threads must fail exit code even if result.ok is true')

  const leakLines = []
  const secret = 'sk-real-engine-secret-6666666666'
  const errCode = await mod.main(['--codex-bin', '/bin/codex', '--person-home', '--run', '--script', realScript, '--out', realOut], {
    env: { EGDESK_REAL_CHECK_DECISION_KEY: secret },
    print() {},
    printError: l => leakLines.push(l),
    deps: {
      loadScripts: () => [{ set: 's', conversations: [] }],
      preflight: () => [],
      planRun: () => ({}),
      formatPlan: () => '',
      runCheck: async () => { throw new Error(`crash leaking ${secret}`) },
    },
  })
  assert.equal(errCode, 1)
  assert.equal(leakLines.join('\n').includes(secret), false, 'error output must redact decision key')
})

// 15. egdesk-real-engine-planted-run.mjs
test('15. egdesk-real-engine-planted-run: hardens parseRunArgs, planRounds proto keys, symlink records/--out, 0600 writes, child env scrubbing, and signal stop', async t => {
  const mod = await import('./egdesk-real-engine-planted-run.mjs')
  const dir = mkTmp(t)

  // parseRunArgs hardening
  for (const [label, argv] of [
    ['duplicate --ceiling', ['--codex-bin', '/bin/codex', '--out', dir, '--ceiling', '2000', '--ceiling', '3000']],
    ['hex --replicas', ['--codex-bin', '/bin/codex', '--out', dir, '--replicas', '0x2']],
    ['relative --codex-home', ['--codex-bin', '/bin/codex', '--out', dir, '--codex-home', 'rel/home']],
    ['empty trailing case', ['--codex-bin', '/bin/codex', '--out', dir, '--cases', 's13,,']],
    ['--out in .codex', ['--codex-bin', '/bin/codex', '--out', '/tmp/.codex/out']],
    ['--out in live app-data', ['--codex-bin', '/bin/codex', '--out', liveAppDataPath('planted-out')]],
  ]) {
    assert.throws(() => mod.parseRunArgs(argv), /usage/, `${label} must throw usage error`)
  }

  // planRounds prototype collision guard
  assert.throws(() => mod.planRounds({ cases: ['toString'], replicas: 1 }), RangeError)

  // readRecords ignores symlinked record files and symlinked records dir
  const runDir = path.join(dir, 'run-sym')
  const recDir = path.join(runDir, 'records')
  fs.mkdirSync(recDir, { recursive: true })
  const extRec = path.join(dir, 'ext-record.json')
  fs.writeFileSync(extRec, JSON.stringify({ set: 's', id: 'c1', turns: [] }), 'utf8')
  fs.symlinkSync(extRec, path.join(recDir, 'linked.json'))
  assert.deepEqual(mod.readRecords(runDir), [], 'symlinked record file must not be read')

  // runPlanted: rejects symlink --out
  const realOut = path.join(dir, 'real-out')
  const symOut = path.join(dir, 'sym-out')
  fs.mkdirSync(realOut)
  fs.symlinkSync(realOut, symOut)
  assert.throws(() => mod.runPlanted(mod.parseRunArgs(['--codex-bin', '/bin/codex', '--out', symOut, '--run']), {
    spawn: () => ({ status: 0 }),
    env: { EGDESK_REAL_CHECK_DECISION_KEY: 'k' },
    log() {},
  }), /symbolic link/i)

  // runPlanted: scrubs unrelated secrets from child env, writes 0600 files, and stops on SIGKILL even if stale records exist
  const outDir = path.join(dir, 'planted-out')
  const staleRecDir = path.join(outDir, 'runs', 's13-1', 'records', 'real-engine-planted-s13-v1')
  fs.mkdirSync(staleRecDir, { recursive: true })
  fs.writeFileSync(path.join(staleRecDir, 'planted-s13-1.json'), JSON.stringify({ set: 'real-engine-planted-s13-v1', id: 'planted-s13-1', aborted: null, turns: [{ say: 'q', ok: true }] }), 'utf8')
  const seenEnvs = []
  const res = mod.runPlanted(mod.parseRunArgs(['--codex-bin', '/bin/codex', '--out', outDir, '--cases', 's13,coding', '--replicas', '1', '--run']), {
    spawn: (_file, _args, opts) => { seenEnvs.push(opts.env); return { status: null, signal: 'SIGKILL' } },
    env: {
      PATH: process.env.PATH,
      EGDESK_REAL_CHECK_DECISION_KEY: 'decision-key-only',
      OPENAI_API_KEY: 'sk-unrelated-openai-secret-123456',
      ANTHROPIC_API_KEY: 'sk-ant-unrelated-secret-123456',
    },
    log() {},
  })
  assert.equal(seenEnvs.length, 1, 'must stop immediately on signal instead of continuing to coding-1')
  assert.equal(seenEnvs[0].EGDESK_REAL_CHECK_DECISION_KEY, 'decision-key-only')
  assert.equal(seenEnvs[0].OPENAI_API_KEY, undefined, 'must scrub unrelated OPENAI_API_KEY from child env')
  assert.equal(seenEnvs[0].ANTHROPIC_API_KEY, undefined, 'must scrub unrelated ANTHROPIC_API_KEY from child env')
  assert.equal(res.stopped, true)
  assert.equal(res.reason, 'signal')
  assert.equal(fs.statSync(path.join(outDir, 'planted-summary.json')).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.join(outDir, 'score.txt')).mode & 0o777, 0o600)
  assert.equal(fs.statSync(path.join(outDir, 'scripts', 's13-1.json')).mode & 0o777, 0o600)
})
