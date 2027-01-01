import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { openOntologyStore } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs'
import { syncLocalCapabilities, CAPABILITY_SYNC_SUBJECT } from '../src/capability-sync.mjs'
import { timelineProofs } from '../src/capability-evidence.mjs'
import { questionContext } from '../src/ontology-context.mjs'
import { readCapabilityRows, readOntologyTimeline } from '../src/readers.mjs'
import { fixtureRepo, REPO_ROOT, WRAPPER } from './helpers.mjs'

const PROFILE = 'd'.repeat(64)
const GRAPH_FILE = path.join(REPO_ROOT, 'apps/firefox-ui-demo/overlay/resources/ontology/graph.json')

function syncFixture(t) {
  const { root, env, dir } = fixtureRepo()
  const ontologyDir = path.join(dir, 'ontology-profiles')
  const profileDir = path.join(ontologyDir, PROFILE)
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  const dbPath = path.join(profileDir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(JSON.parse(fs.readFileSync(GRAPH_FILE, 'utf8')))
  store.close()

  const wrapper = path.join(root, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')
  const commonHooks = {
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: `"${wrapper}" hook SessionStart` }] }],
      UserPromptSubmit: [{ hooks: [{ type: 'command', command: `"${wrapper}" hook UserPromptSubmit` }] }],
    },
  }
  const agyHooks = {
    'egdesk-dev-wiki': {
      SessionStart: [{ type: 'command', command: `"${wrapper}" hook-agy SessionStart` }],
      PreInvocation: [{ type: 'command', command: `"${wrapper}" hook-agy PreInvocation` }],
    },
  }
  fs.mkdirSync(path.join(root, '.codex'), { recursive: true })
  fs.mkdirSync(path.join(root, '.claude'), { recursive: true })
  fs.mkdirSync(path.join(root, '.agents'), { recursive: true })
  fs.mkdirSync(path.join(root, 'plugins/egdesk-dev-wiki/hooks'), { recursive: true })
  fs.writeFileSync(path.join(root, '.codex/hooks.json'), JSON.stringify(commonHooks))
  fs.writeFileSync(path.join(root, '.claude/settings.json'), JSON.stringify(commonHooks))
  fs.writeFileSync(path.join(root, '.agents/hooks.json'), JSON.stringify(agyHooks))
  for (const name of ['hooks.json', 'codex-hooks.json', 'antigravity-hooks.json']) {
    fs.copyFileSync(
      path.join(REPO_ROOT, 'plugins/egdesk-dev-wiki/hooks', name),
      path.join(root, 'plugins/egdesk-dev-wiki/hooks', name),
    )
  }

  const pinnedEnv = {
    ...env,
    EGDESK_DEV_WIKI_ONTOLOGY_DIR: ontologyDir,
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: PROFILE,
  }
  const stubRun = (file, args) => {
    if (file === '/usr/sbin/sysctl' && args[1] === 'hw.model') return 'Mac16,1\n'
    if (file === '/usr/bin/sw_vers' && args[0] === '-productVersion') return '26.6.2\n'
    throw new Error('unexpected probe: ' + file)
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return { root, env: pinnedEnv, dir, ontologyDir, dbPath, stubRun, wrapper }
}

test('capability-sync dry-run leaves DB untouched, --apply writes schema-1 observations that round-trip through readers and hooks', async t => {
  const { root, env, ontologyDir, dbPath, stubRun } = syncFixture(t)
  const beforeBytes = fs.readFileSync(dbPath)
  const t1 = Date.parse('2026-12-30T10:00:00.000Z')

  // Dry-run preview writes zero bytes to ontology.sqlite.
  const preview = await syncLocalCapabilities({
    env, root, ontologyDir, profile: PROFILE, apply: false, platform: 'darwin', run: stubRun, now: () => t1,
  })
  assert.equal(preview.applied, false)
  assert.equal(preview.unchanged, false)
  assert.equal(preview.subject, CAPABILITY_SYNC_SUBJECT)
  assert.equal(preview.observationBoundary, 'device_presence_and_hook_declaration_only')
  assert.deepEqual(fs.readFileSync(dbPath), beforeBytes)
  assert.ok(preview.records.every(r => ['presence', 'declaration'].includes(r.aspect)))
  assert.ok(preview.records.every(r => !['execution', 'receipt', 'citation', 'trust', 'activation', 'installation'].includes(r.aspect)))

  // Apply writes device presence + macOS + Codex/Claude/Antigravity declarations.
  const applied = await syncLocalCapabilities({
    env, root, ontologyDir, profile: PROFILE, apply: true, platform: 'darwin', run: stubRun, now: () => t1,
  })
  assert.equal(applied.applied, true)
  assert.equal(applied.unchanged, false)
  assert.ok(applied.changeId)
  const roles = new Set(applied.records.map(r => r.role))
  for (const role of ['host', 'os', 'codex-settings', 'codex-manifest', 'claude-settings', 'claude-manifest', 'antigravity-settings', 'antigravity-manifest']) {
    assert.ok(roles.has(role), `missing role ${role}`)
  }

  // Second apply with no changes is strictly idempotent and reuses existing observations.
  const t2 = Date.parse('2026-12-30T10:05:00.000Z')
  const second = await syncLocalCapabilities({
    env, root, ontologyDir, profile: PROFILE, apply: true, platform: 'darwin', run: stubRun, now: () => t2,
  })
  assert.equal(second.applied, false)
  assert.equal(second.unchanged, true)
  assert.equal(second.graphHash, applied.graphHash)
  assert.ok(second.records.every(r => r.action === 'reused'))

  // Round-trip verification through readCapabilityRows, readOntologyTimeline, and questionContext.
  const workspace = createHash('sha256').update(fs.realpathSync(root)).digest('hex')
  const rows = readCapabilityRows(env, workspace)
  assert.equal(rows.length, 8)
  assert.ok(rows.every(row => row.record.kind === 'observation' && row.record.timeSlice === 'present'))
  assert.ok(rows.every(row => !['execution', 'receipt', 'citation', 'trust', 'activation'].includes(row.record.aspect)))

  const graph = readOntologyTimeline(env, root, raw => timelineProofs(raw, root))
  const sysSnap = graph.snapshots.find(s => s.subjectId.startsWith('system-') && s.timeSlice === 'present')
  assert.ok(sysSnap)
  assert.equal(sysSnap.example, false)
  assert.equal(sysSnap.evidenceAt, '2026-12-30T10:00:00.000Z')
  assert.ok(sysSnap.refs.some(r => r.layer === 'physical' && r.label.includes('mac16-1')))
  assert.ok(sysSnap.refs.some(r => r.layer === 'virtual' && r.label.includes('macos · 26.6.2')))
  assert.ok(graph.edges.some(e => e.relation === 'runs_on'))

  const { timeline, evidence } = questionContext({ env, root }, '이 작업 폴더의 Codex 훅 등록 선언 상태는?')
  assert.match(timeline, /현재 관측.*기기 apple mac16-1\[물리\].*OS apple macos 26\.6\.2\[가상\].*codex 작업 폴더 설정 · 훅 등록 선언\[가상\]/)
  assert.match(timeline, /목록·승인·활성화·실행은 별도 확인/)
  assert.doesNotMatch(timeline + evidence, /실행 있음|위키 근거 수신 있음|claude|antigravity/)

  // Changing .codex/hooks.json invalidates only the changed observation; resync updates cleanly.
  fs.writeFileSync(path.join(root, '.codex/hooks.json'), JSON.stringify({ hooks: {} }))
  const stale = questionContext({ env, root }, '이 작업 폴더의 Codex 훅 등록 선언 상태는?')
  assert.equal(stale.timeline, '')
  assert.match(stale.evidence, /원본이 바뀌었거나/)

  const t3 = Date.parse('2026-12-30T10:10:00.000Z')
  const updated = await syncLocalCapabilities({
    env, root, ontologyDir, profile: PROFILE, apply: true, platform: 'darwin', run: stubRun, now: () => t3,
  })
  assert.equal(updated.applied, true)
  assert.equal(updated.records.find(r => r.role === 'codex-settings').action, 'record')
  assert.equal(updated.records.find(r => r.role === 'codex-settings').state, 'unknown')
  assert.equal(updated.records.find(r => r.role === 'host').action, 'reused')

  const store = openOntologyStore({ dbPath })
  t.after(() => store.close())
  assert.equal(store.integrity().ok, true)
})

test('CLI egdesk-dev-wiki capability-sync enforces options, dry-run, --apply, and read-only guardrails', t => {
  const { root, env, ontologyDir, dbPath } = syncFixture(t)
  const runCli = (args, extraEnv = {}) => spawnSync(WRAPPER, ['capability-sync', ...args], {
    cwd: root,
    env: { ...env, ...extraEnv },
    encoding: 'utf8',
  })

  const beforeBytes = fs.readFileSync(dbPath)
  const dry = runCli(['--ontology-dir', ontologyDir, '--profile', PROFILE])
  assert.equal(dry.status, 0, dry.stderr)
  const dryJson = JSON.parse(dry.stdout)
  assert.equal(dryJson.applied, false)
  assert.equal(dryJson.unchanged, false)
  assert.deepEqual(fs.readFileSync(dbPath), beforeBytes)

  // Read-only refuses --apply.
  const denied = runCli(['--apply', '--ontology-dir', ontologyDir, '--profile', PROFILE], { EGDESK_DEV_WIKI_READONLY: 'on' })
  assert.notEqual(denied.status, 0)
  assert.match(denied.stderr, /읽기 전용/)
  assert.deepEqual(fs.readFileSync(dbPath), beforeBytes)

  // Invalid profile and relative dir fail cleanly.
  assert.notEqual(runCli(['--profile', 'not-a-hex']).status, 0)
  assert.notEqual(runCli(['--ontology-dir', '../relative', '--profile', PROFILE]).status, 0)
  assert.notEqual(runCli(['--unknown']).status, 0)

  // Actual --apply succeeds and passes DB integrity.
  const apply = runCli(['--apply', '--ontology-dir', ontologyDir, '--profile', PROFILE])
  assert.equal(apply.status, 0, apply.stderr)
  const applyJson = JSON.parse(apply.stdout)
  assert.equal(applyJson.applied, true)
  assert.equal(applyJson.subject, CAPABILITY_SYNC_SUBJECT)

  const store = openOntologyStore({ dbPath })
  t.after(() => store.close())
  assert.equal(store.integrity().ok, true)
})

test('capability-sync --codex-list keeps one local listing separate from declarations and rejects a failed refresh', async t => {
  const { root, env, dir, dbPath, stubRun, wrapper } = syncFixture(t)
  const declarations = await syncLocalCapabilities({ env, root, apply: true, platform: 'darwin', run: stubRun })
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  // An isolated stdio server exercises the same local client as the CLI. It never runs the listed commands.
  const names = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'SubagentStart', 'PostToolUse', 'Stop']
  const hooks = names.map((name, displayOrder) => ({
    handlerType: 'command', command: '"' + wrapper + '" hook ' + name,
    eventName: name[0].toLowerCase() + name.slice(1), source: 'project', sourcePath: path.join(root, '.codex/hooks.json'),
    trustStatus: 'modified', enabled: true, isManaged: false, key: 'private-' + displayOrder,
    currentHash: 'private-hash', displayOrder, timeoutSec: 10,
  }))
  fs.writeFileSync(path.join(bin, 'codex'), `#!/usr/bin/env node
const hooks = ${JSON.stringify(hooks)}
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') console.log(JSON.stringify({ id, result: { userAgent: 'codex/0.180.0' } }))
  if (method !== 'hooks/list') return
  if (process.env.MODE === 'approved') hooks[0].trustStatus = 'trusted'
  if (process.env.MODE === 'unknown') hooks[1].command = '"/other/bin/egdesk-dev-wiki" hook UserPromptSubmit'
  const result = { data: [{ cwd: params.cwds[0], hooks, warnings: [], errors: process.env.MODE === 'error' ? ['private'] : [] }] }
  console.log(JSON.stringify({ id, result }))
})
`, { mode: 0o700 })
  const list = (mode, ...args) => spawnSync(WRAPPER, ['capability-sync', '--codex-list', ...args], {
    cwd: root, env: { ...env, PATH: bin + path.delimiter + env.PATH, MODE: mode,
      ...(mode === 'readonly' ? { EGDESK_DEV_WIKI_READONLY: 'on' } : {}) }, encoding: 'utf8',
  })
  const success = result => {
    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stdout, /private-|\/bin\/|\.codex|currentHash/)
    return JSON.parse(result.stdout)
  }
  const before = fs.readFileSync(dbPath)
  const preview = success(list('first'))
  assert.equal(preview.applied, false)
  assert.equal(preview.subject, 'codex-hook-list')
  assert.equal(preview.observationBoundary, 'codex_listing_trust_and_activation_only')
  assert.deepEqual(preview.records.map(r => [r.role, r.state, r.observedCount, r.expectedCount]), [
    ['presence', 'yes', 6, 6], ['trust', 'no', 0, 6], ['activation', 'yes', 6, 6],
  ])
  assert.notEqual(list('readonly', '--apply').status, 0)
  assert.deepEqual(fs.readFileSync(dbPath), before)
  const first = success(list('first', '--apply'))
  assert.equal(first.applied, true)
  const same = success(list('first', '--apply'))
  assert.equal(same.unchanged, true)
  assert.equal(same.graphHash, first.graphHash)
  assert.ok(same.records.every(r => r.action === 'reused'))
  const applied = fs.readFileSync(dbPath)
  for (const mode of ['error', 'unknown']) {
    const bad = list(mode, '--apply')
    assert.notEqual(bad.status, 0)
    assert.doesNotMatch(bad.stderr, /private|\/other\//)
    assert.deepEqual(fs.readFileSync(dbPath), applied)
  }
  const next = success(list('approved', '--apply'))
  assert.equal(next.applied, true)
  assert.equal(next.records[1].observedCount, 1)
  assert.ok(next.records.every(r => r.action === 'record' && r.at === next.records[0].at))
  const graph = readOntologyTimeline(env, root, raw => timelineProofs(raw, root))
  const byId = id => graph.snapshots.find(s => s.snapshotId === id)?.timeSlice
  assert.equal(byId(declarations.snapshotId), 'present')
  assert.equal(byId(first.snapshotId), 'past')
  assert.equal(byId(next.snapshotId), 'present')
  const { timeline } = questionContext({ env, root }, 'Codex 훅 승인과 활성화 상태는?')
  assert.match(timeline, /신뢰 승인 1\/6개.*활성화 6\/6개.*실행·수신은 별도 확인/)
  const store = openOntologyStore({ dbPath })
  try { assert.equal(store.integrity().ok, true) } finally { store.close() }
})
