// 임시 이름(승인 대기): Cycle P5 regression suite for repo-wide POSIX trailing-slash/dot-segment
// symlink bypass hardening (Class A) and central secret/token masking + ReDoS + surrogate-pair
// hardening (Class B).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

import { openDeskStore } from './egdesk-desk-store.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openEGDeskProjectStore } from './egdesk-project-store.mjs'
import { openEGDeskManagedDraftStore } from './egdesk-managed-drafts.mjs'
import { createVisualBriefStore } from './egdesk-brief-store.mjs'
import { openMemoryFragmentLedger } from './egdesk-memory-fragment-ledger.mjs'
import { createUserGuidanceStore } from './egdesk-user-guidance.mjs'
import { openPrivateJsonStore } from './egdesk-private-json-store.mjs'
import { openBriefingBindings } from './egdesk-briefing-bindings.mjs'
import { openBridgeSettings } from './egdesk-bridge-settings.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { failLeftoverSidecars, readLeftoverSidecar, removeLeftoverSidecarTemps } from './egdesk-screen-recording.mjs'
import { closeLeftoverTimelines, createRecordingTimelineService } from './egdesk-recording-timeline.mjs'
import { createEGDeskFileMount } from './egdesk-file-mount.mjs'
import { createSpillStore } from './egdesk-working-memory-gate.mjs'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { openOntologyDraftLifecycleStore } from './egdesk-ontology-draft-lifecycle.mjs'
import { ontologyStoragePaths } from './egdesk-ontology-http.mjs'
import { readOntologySeed } from './egdesk-ontology-migration.mjs'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import { createAgentWikiRuntime } from './agent-wiki-runtime.mjs'
import { readSendStamp, writeSendStamp } from './egdesk-decision-send-stamp.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { createLocalQuotaWindowStore } from './resource-utilization.mjs'
import { prepareEngineFolder } from './egdesk-own-tools-wiring.mjs'
import { createTerminalOpenUrl } from './egdesk-terminal-open-url.mjs'
import { createAntigravityEngineAdapter, prepareAntigravityNeutralFolder } from './antigravity-engine-adapter.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { createExportSink, ensureExportDirectory } from './egdesk-portable-service.mjs'
import { deleteClaudeSessionFiles } from './claude-session-files.mjs'
import { storeFilesIn } from './egdesk-db-introspect.mjs'
import { createSocketDirectory } from './egdesk-host-agent.mjs'
import { buildCommandOptions, readGitState } from './egdesk-decision-first-commands.mjs'
import { readPersonalFlags } from './egdesk-personal-flags.mjs'
import { loadOwnerExclusions } from './egdesk-scenario-exclusion.mjs'
import { openDecisionCredentialStore } from './egdesk-decision-credential.mjs'
import { openCalibrationLog } from './egdesk-decision-calibration-log.mjs'
import { createBoardAgentDraftConfigReader } from './egdesk-board-agent-draft-config.mjs'
import { createConnectedRootWatcher } from './egdesk-file-watch.mjs'
import { createEGDeskFileService } from './egdesk-file-service.mjs'
import { loadTeamApps } from './egdesk-joint-miniapp-runner.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'

import { publicText } from './codex-chat-values.mjs'
import { maskSecrets, secretsIn } from './egdesk-secret-mask.mjs'
import { enumerateLogBlocks, redactStructuredSecrets, redactTail } from './egdesk-terminal-judge.mjs'
import { maskSecrets as maskBriefingSecrets, parseLedger, parseReport } from './egdesk-briefing-ledger-materials.mjs'
import { looksSecret } from './egdesk-task-sources.mjs'

function makeSandbox(t, label) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join('/private/tmp', `egdesk-p5-${label}-`)))
  fs.chmodSync(root, 0o700)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function makeLinkVariants(root, name) {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  const victim = path.join(dir, 'victim')
  fs.mkdirSync(victim, { mode: 0o700 })
  fs.chmodSync(victim, 0o700)
  const sym = path.join(dir, 'sym')
  fs.symlinkSync(victim, sym)
  return {
    dir,
    victim,
    sym,
    variants: [
      ['bare', sym],
      ['trailing-slash', `${sym}/`],
      ['triple-slash', `${sym}///`],
      ['dot-segment', `${sym}/.`],
      ['dot-slash', `${sym}/./`],
      ['nul-byte', `${victim}\0`],
    ],
  }
}

// ============================================================================
// CLASS A: POSIX Trailing-Slash / Dot-Segment Symlink & NUL-Byte Sweep
// ============================================================================

test('Class A1: SQLite & JSON directory stores reject symDir/, symDir///, symDir/., and NUL bytes', async t => {
  const root = makeSandbox(t, 'a1')

  for (const [label, dir] of makeLinkVariants(root, 'desk').variants) {
    assert.throws(() => openDeskStore({ dataDir: dir, ownerScope: 'owner-1' }), { code: 'INVALID_STORE_SCOPE' }, `desk:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'desk', 'victim')), [])

  for (const [label, dir] of makeLinkVariants(root, 'chat').variants) {
    assert.throws(() => openChatStore({ dataDir: dir, ownerScope: 'owner-1' }), { code: 'INVALID_STORE_SCOPE' }, `chat:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'chat', 'victim')), [])

  for (const [label, dir] of makeLinkVariants(root, 'project').variants) {
    await assert.rejects(() => openEGDeskProjectStore({ directory: dir, ownerScope: 'owner-1' }), { code: 'INVALID_STORE_SCOPE' }, `project:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'project', 'victim')), [])

  for (const [label, dir] of makeLinkVariants(root, 'drafts').variants) {
    await assert.rejects(() => openEGDeskManagedDraftStore({ directory: dir, ownerScope: 'owner-1' }), { code: 'INVALID_STORE_SCOPE' }, `drafts:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'drafts', 'victim')), [])

  for (const [label, dir] of makeLinkVariants(root, 'pjson').variants) {
    const s = openPrivateJsonStore({ dataDir: dir, file: 's.json', version: 1, maxBytes: 1024, empty: () => ({ ok: 1 }), normalize: x => x, log: () => {} })
    assert.equal(s.status, 'unavailable', `pjson:${label}`)
    assert.equal(s.save({ ok: 2 }), false, `pjson save:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'pjson', 'victim')), [])

  for (const [label, dir] of makeLinkVariants(root, 'settings').variants) {
    const s = openBridgeSettings({ dataDir: dir, log: () => {} })
    assert.equal(s.status, 'unavailable', `settings:${label}`)
    assert.equal(s.writable, false, `settings writable:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'settings', 'victim')), [])

  for (const [label, dir] of makeLinkVariants(root, 'bindings').variants) {
    const s = openBriefingBindings({ dataDir: dir, log: () => {} })
    assert.equal(s.status, 'unavailable', `bindings:${label}`)
  }
  assert.deepEqual(fs.readdirSync(path.join(root, 'bindings', 'victim')), [])

  // Already-safe baseline stores stay fail-closed
  for (const [label, dir] of makeLinkVariants(root, 'cred').variants) {
    assert.equal(openDecisionCredentialStore({ dataDir: dir, log: () => {} }).status, 'unavailable', `cred:${label}`)
    assert.equal(openCalibrationLog({ dataDir: dir, log: () => {} }).status, 'unavailable', `calib:${label}`)
  }
})

test('Class A2: SQLite dbPath/filename stores reject symDir//db.sqlite, symDir/./db.sqlite, trailing slashes, and symlinked db files', t => {
  const root = makeSandbox(t, 'a2')
  const fileVariants = (name, fileName) => {
    const { victim, sym } = makeLinkVariants(root, name)
    return {
      victim,
      sym,
      cases: [
        ['bare-parent', `${sym}/${fileName}`],
        ['double-slash-parent', `${sym}//${fileName}`],
        ['triple-slash-parent', `${sym}///${fileName}`],
        ['dot-parent', `${sym}/./${fileName}`],
        ['trailing-slash', `${sym}/`],
        ['nul-byte', `${victim}/${fileName}\0`],
      ],
    }
  }

  const mfl = fileVariants('mfl', 'ledger.sqlite')
  for (const [label, dbPath] of mfl.cases) {
    assert.throws(() => openMemoryFragmentLedger({ dbPath }), { code: 'MEMORY_FRAGMENT_INVALID_PATH' }, `mfl:${label}`)
  }
  assert.deepEqual(fs.readdirSync(mfl.victim), [])

  const ont = fileVariants('ont', 'ontology.sqlite')
  for (const [label, dbPath] of ont.cases) {
    assert.throws(() => openOntologyStore({ dbPath }), { code: 'INVALID_STORE_SCOPE' }, `ont:${label}`)
  }
  assert.deepEqual(fs.readdirSync(ont.victim), [])

  const draft = fileVariants('ont-draft', 'draft.sqlite')
  for (const [label, dbPath] of draft.cases) {
    assert.throws(() => openOntologyDraftLifecycleStore({ dbPath }), { code: 'ONTOLOGY_DRAFT_INVALID_PATH' }, `draft:${label}`)
  }
  assert.deepEqual(fs.readdirSync(draft.victim), [])

  const wiki = fileVariants('wiki', 'wiki.sqlite')
  for (const [label, dbPath] of wiki.cases) {
    assert.throws(() => openAgentWikiStore({ dbPath, agentId: 'a1' }), { code: 'AGENT_WIKI_INVALID_PATH' }, `wiki:${label}`)
  }
  assert.deepEqual(fs.readdirSync(wiki.victim), [])

  const journal = fileVariants('journal', 'journal.sqlite')
  for (const [label, filename] of journal.cases) {
    assert.throws(() => openDiskActJournal({ filename }), TypeError, `journal:${label}`)
  }
  // Symlinked target file inside a real directory must also be rejected
  const realDir = path.join(root, 'journal-real')
  fs.mkdirSync(realDir, { mode: 0o700 })
  const targetFile = path.join(journal.victim, 'real-target.sqlite')
  fs.writeFileSync(targetFile, '')
  const linkFile = path.join(realDir, 'link.sqlite')
  fs.symlinkSync(targetFile, linkFile)
  assert.throws(() => openDiskActJournal({ filename: linkFile }), TypeError, 'journal:symlink-file')
  assert.deepEqual(fs.readdirSync(journal.victim), ['real-target.sqlite'])
})

test('Class A3: Brief, User Guidance, Context, Agent Wiki Runtime, Working-Memory Spill, Ontology HTTP/Migration, Send Stamp, and Quota stores reject symlinked dirs', async t => {
  const root = makeSandbox(t, 'a3')

  // Brief store
  const brief = makeLinkVariants(root, 'brief')
  for (const [label, dir] of brief.variants) {
    const store = createVisualBriefStore({ dataDir: dir })
    store.present({ title: 'Demo Brief', blocks: [{ type: 'callout', title: 'Note', body: 'Hello' }] })
    assert.deepEqual(fs.readdirSync(brief.victim), [], `brief:${label}`)
  }

  // User guidance store
  const guidance = makeLinkVariants(root, 'guidance')
  for (const [label, dir] of guidance.variants) {
    if (label === 'nul-byte') {
      assert.throws(() => createUserGuidanceStore({ dataDir: dir, log: () => {} }), TypeError, `guidance:${label}`)
      continue
    }
    const store = createUserGuidanceStore({ dataDir: dir, log: () => {} })
    const res = store.propose({ guidance: 'language', value: 'korean', kind: 'correction', strength: 'strong', sourceRef: 'chat-message:m1', thread: 't1' })
    assert.equal(res, null, `guidance:${label}`)
  }
  assert.deepEqual(fs.readdirSync(guidance.victim), [])

  // ImmutableContextStore
  const ctx = makeLinkVariants(root, 'context')
  for (const [label, dir] of ctx.variants) {
    if (label === 'nul-byte') {
      assert.throws(() => new ImmutableContextStore({ dataDir: dir, allowedRoots: [root] }), { code: 'INVALID_DATA_DIR' })
      continue
    }
    const store = new ImmutableContextStore({ dataDir: dir, allowedRoots: [root] })
    await assert.rejects(() => store.blob('owner-1', Buffer.from('hello')), { code: 'INVALID_DATA_DIR' }, `context:${label}`)
  }
  assert.deepEqual(fs.readdirSync(ctx.victim), [])

  // Agent Wiki Runtime
  const awr = makeLinkVariants(root, 'awr')
  for (const [label, dir] of awr.variants) {
    assert.throws(() => createAgentWikiRuntime({ dataDir: dir }), Error, `awr:${label}`)
  }
  assert.deepEqual(fs.readdirSync(awr.victim), [])

  // Working-memory spill store (must NEVER chmod victim dir through symlink!)
  const spill = makeLinkVariants(root, 'spill')
  fs.chmodSync(spill.victim, 0o755)
  for (const [label, dir] of spill.variants) {
    assert.throws(() => createSpillStore({ dir }), Error, `spill:${label}`)
  }
  assert.equal(fs.statSync(spill.victim).mode & 0o777, 0o755, 'spill must never chmod symlink target')
  assert.deepEqual(fs.readdirSync(spill.victim), [])

  // Ontology HTTP storage paths
  const ohttp = makeLinkVariants(root, 'ohttp')
  for (const [label, dir] of ohttp.variants) {
    assert.throws(() => ontologyStoragePaths({ dataDir: dir, profileId: 'a'.repeat(64) }), Error, `ohttp:${label}`)
  }
  assert.deepEqual(fs.readdirSync(ohttp.victim), [])

  // Ontology migration readOntologySeed (dot-segment bypass fix)
  const omig = makeLinkVariants(root, 'omig')
  const graphFile = path.join(omig.dir, 'graph.json')
  fs.writeFileSync(graphFile, JSON.stringify({ version: 1, sourceRoot: 'docs', sourceHash: 'da39a3ee5e6b4b0d3255bfef95601890afd80709', nodes: [], edges: [] }))
  for (const [label, dir] of omig.variants) {
    assert.throws(() => readOntologySeed({ graphPath: graphFile, ontologyRoot: dir }), { code: 'INVALID_ONTOLOGY_SOURCE' }, `omig:${label}`)
  }

  // Decision send stamp
  const stamp = makeLinkVariants(root, 'stamp')
  for (const [label, dir] of stamp.variants) {
    const file = label === 'nul-byte' ? dir : `${dir}/stamp.json`
    assert.throws(() => writeSendStamp(file, { startedAt: new Date().toISOString(), runner: 'test' }), Error, `stamp-write:${label}`)
    assert.throws(() => readSendStamp(file), Error, `stamp-read:${label}`)
  }
  assert.throws(() => writeSendStamp(`${stamp.sym}/`, { startedAt: new Date().toISOString(), runner: 'test' }), Error, 'stamp-dir-slash')
  assert.deepEqual(fs.readdirSync(stamp.victim), [])

  // Local quota window store (resource-utilization)
  const quota = makeLinkVariants(root, 'quota')
  for (const [label, dir] of quota.variants) {
    assert.throws(() => createLocalQuotaWindowStore({ dataDir: dir }), Error, `quota:${label}`)
  }
  assert.deepEqual(fs.readdirSync(quota.victim), [])
})

test('Class A4: Runtime guards, recording, portable, session-cleanup, antigravity, host-agent, and file readers reject symlink/slash/dot/NUL bypasses', async t => {
  const root = makeSandbox(t, 'a4')

  // egdesk-file-mount (symDir/. bypass fix)
  const fm = makeLinkVariants(root, 'fm')
  for (const [label, dir] of fm.variants) {
    assert.throws(
      () => createEGDeskFileMount({ dataDir: dir, createHttpAdapter: () => ({}), createNativeAdapter: () => ({ capability: 'unavailable' }) }),
      TypeError,
      `file-mount:${label}`,
    )
  }

  // egdesk-portable-service (symDir/. bypass fix)
  const port = makeLinkVariants(root, 'portable')
  for (const [label, dir] of port.variants) {
    await assert.rejects(() => ensureExportDirectory(dir), Error, `portable-ensure:${label}`)
    await assert.rejects(() => createExportSink(dir, 'bundle.egdesk'), Error, `portable-sink:${label}`)
  }
  assert.deepEqual(fs.readdirSync(port.victim), [])

  // claude-session-files (CRITICAL: symDir/. previously DELETED files inside victim!)
  const csf = makeLinkVariants(root, 'csf')
  const sid = '11111111-1111-4111-8111-111111111111'
  fs.mkdirSync(path.join(csf.victim, 'file-history'), { recursive: true })
  const sentinel = path.join(csf.victim, 'file-history', sid)
  fs.writeFileSync(sentinel, 'must-not-be-deleted')
  for (const [label, dir] of csf.variants) {
    const res = deleteClaudeSessionFiles({ configDir: dir, sessionId: sid, recorded: true })
    assert.equal(res.state, 'remains', `csf:${label}`)
    assert.equal(fs.existsSync(sentinel), true, `csf sentinel preserved:${label}`)
  }

  // egdesk-recording-timeline (symDir/. bypass fix)
  const rtl = makeLinkVariants(root, 'rtl')
  for (const [label, dir] of rtl.variants) {
    const svc = createRecordingTimelineService({ env: { EGDESK_SCREEN_RECORDING: 'on', EGDESK_RECORDING_TIMELINE: 'on' } })
    const r = svc.onRecordingEvent({ type: 'recording', state: 'started', id: 'rec-20261215120000-abcdef', dir })
    svc.closing?.()
    assert.notEqual(r?.ok, true, `rtl:${label}`)
    assert.deepEqual(closeLeftoverTimelines({ dir }), [], `rtl-leftover:${label}`)
  }
  assert.deepEqual(fs.readdirSync(rtl.victim), [])

  // egdesk-screen-recording leftover sidecar helpers
  const sr = makeLinkVariants(root, 'sr')
  const recId = 'rec-20261215120000-abcdef'
  const sidecarFile = path.join(sr.victim, `${recId}.json`)
  const sidecarOrig = JSON.stringify({ schema: 'egdesk-screen-recording/1', id: recId, state: 'recording', runtime: { bridgePid: 999999 } })
  fs.writeFileSync(sidecarFile, sidecarOrig)
  const tmpSidecar = path.join(sr.victim, `${recId}.json.999999.deadbeef.tmp`)
  fs.writeFileSync(tmpSidecar, 'tmp')
  for (const [label, dir] of sr.variants) {
    assert.equal(readLeftoverSidecar(dir, recId, { isAlive: () => false }), null, `sr-read:${label}`)
    assert.deepEqual(failLeftoverSidecars({ dir, isAlive: () => false }), [], `sr-fail:${label}`)
    assert.deepEqual(removeLeftoverSidecarTemps({ dir, isAlive: () => false }), [], `sr-tmp:${label}`)
  }
  assert.equal(fs.readFileSync(sidecarFile, 'utf8'), sidecarOrig, 'sidecar untouched')
  assert.equal(fs.existsSync(tmpSidecar), true, 'temp file untouched')

  // egdesk-own-tools-wiring
  const otw = makeLinkVariants(root, 'otw')
  for (const [label, dir] of otw.variants) {
    assert.equal(prepareEngineFolder(dir), null, `otw:${label}`)
  }
  assert.deepEqual(fs.readdirSync(otw.victim), [])

  // egdesk-terminal-open-url
  const tou = makeLinkVariants(root, 'tou')
  for (const [label, dir] of tou.variants) {
    assert.throws(() => createTerminalOpenUrl({ dir, port: 39218 }).install(), Error, `tou:${label}`)
  }
  assert.deepEqual(fs.readdirSync(tou.victim), [])

  // antigravity-engine-adapter (dataDir, TMPDIR, validateResumeCwd) & codex-chat-runtime (isValidAntigravityRecordedCwd)
  const agy = makeLinkVariants(root, 'agy')
  const adapter = createAntigravityEngineAdapter({ env: {} })
  for (const [label, dir] of agy.variants) {
    assert.equal(prepareAntigravityNeutralFolder({ dataDir: dir }), null, `agy-data:${label}`)
    assert.equal(prepareAntigravityNeutralFolder({ dataDir: null, env: { TMPDIR: dir } }), null, `agy-tmp:${label}`)
    assert.equal(adapter.validateResumeCwd(dir), false, `agy-resume:${label}`)
    assert.equal(CodexChatRuntime.prototype.isValidAntigravityRecordedCwd.call({}, null, dir), false, `ccr-resume:${label}`)
  }
  assert.deepEqual(fs.readdirSync(agy.victim), [])

  // egdesk-db-introspect
  const dbi = makeLinkVariants(root, 'dbi')
  fs.mkdirSync(path.join(dbi.victim, 'desk'), { recursive: true })
  fs.writeFileSync(path.join(dbi.victim, 'desk', 'desk-abc.sqlite'), 'x')
  for (const [label, dir] of dbi.variants) {
    assert.deepEqual(storeFilesIn(dir), [], `dbi:${label}`)
  }

  // egdesk-host-agent
  const ha = makeLinkVariants(root, 'ha')
  for (const [label, dir] of ha.variants) {
    assert.throws(() => createSocketDirectory({ base: dir }), { code: 'HOST_AGENT_SOCKET_PATH' }, `ha:${label}`)
  }
  assert.deepEqual(fs.readdirSync(ha.victim), [])

  // egdesk-decision-first-commands
  const dfc = makeLinkVariants(root, 'dfc')
  fs.mkdirSync(path.join(dfc.victim, '.git', 'refs', 'heads'), { recursive: true })
  fs.writeFileSync(path.join(dfc.victim, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  for (const [label, dir] of dfc.variants) {
    assert.equal(readGitState(dir), null, `dfc-git:${label}`)
    assert.deepEqual(buildCommandOptions(dir), [], `dfc-opts:${label}`)
  }

  // egdesk-personal-flags & egdesk-scenario-exclusion
  const pf = makeLinkVariants(root, 'pf')
  fs.writeFileSync(path.join(pf.victim, 'flags.json'), JSON.stringify({ flags: { EGDESK_TEST_FLAG: 'on' } }), { mode: 0o600 })
  for (const [label, dir] of pf.variants) {
    const file = label === 'nul-byte' ? dir : `${dir}/flags.json`
    assert.deepEqual(readPersonalFlags(file), {}, `pf:${label}`)
  }

  const se = makeLinkVariants(root, 'se')
  fs.writeFileSync(path.join(se.victim, 'exclude.json'), JSON.stringify({ excludeTerms: ['secret-term'] }))
  for (const [label, dir] of se.variants) {
    const file = label === 'nul-byte' ? dir : `${dir}/exclude.json`
    assert.throws(() => loadOwnerExclusions({ file }), /owner exclusion file/, `se:${label}`)
  }

  // egdesk-joint-board-server CLI refuses symDir/ and dangling joint.sqlite symlink
  const jb = makeLinkVariants(root, 'jb')
  const serverScript = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'egdesk-joint-board-server.mjs')
  const keyOut = path.join(jb.dir, 'out.key')
  const resSym = spawnSync(process.execPath, [serverScript, 'issue', `${jb.sym}/`, 'alice', 'Alice', keyOut], { encoding: 'utf8', timeout: 5000 })
  assert.notEqual(resSym.status, 0, 'joint-board-server must reject symDir/')
  assert.deepEqual(fs.readdirSync(jb.victim), [])

  const jbDanglingDir = path.join(jb.dir, 'real-jb')
  fs.mkdirSync(jbDanglingDir, { mode: 0o700 })
  fs.chmodSync(jbDanglingDir, 0o700)
  fs.symlinkSync(path.join(jb.victim, 'escaped.sqlite'), path.join(jbDanglingDir, 'joint.sqlite'))
  const resDangling = spawnSync(process.execPath, [serverScript, 'issue', jbDanglingDir, 'alice', 'Alice', keyOut], { encoding: 'utf8', timeout: 5000 })
  assert.notEqual(resDangling.status, 0, 'joint-board-server must reject dangling joint.sqlite symlink')
  assert.deepEqual(fs.readdirSync(jb.victim), [])

  // Already-safe modules stay fail-closed
  const safeCheck = makeLinkVariants(root, 'already-safe')
  const svc = createEGDeskFileService({ draftStore: { create: async () => {}, get: async () => null, compareAndSwap: async () => {}, list: async () => [] } })
  const watcher = createConnectedRootWatcher({ bus: { publish() {} }, owner: 'o1' })
  t.after(() => watcher.close())
  const cfgDir = path.join(safeCheck.victim, 'settings')
  fs.mkdirSync(cfgDir, { mode: 0o700 })
  fs.writeFileSync(path.join(cfgDir, 'board-agent-draft-service.json'), JSON.stringify({ version: 1, provider: 'openai', model: 'gpt-4.1-mini-2025-04-14', apiKey: 'sk-12345678901234567890123456' }), { mode: 0o600 })
  const descFile = path.join(safeCheck.victim, 'desc.json')
  fs.writeFileSync(descFile, JSON.stringify({ origin: 'http://127.0.0.1:41234', secret: 'a'.repeat(64) }), { mode: 0o600 })
  const capDir = path.join(safeCheck.dir, 'cap')
  fs.mkdirSync(capDir, { mode: 0o700 })
  const captures = new ImmutableContextStore({ dataDir: capDir, allowedRoots: [root] })
  for (const [label, dir] of safeCheck.variants) {
    await assert.rejects(() => svc.registerRoot(dir), Error, `file-service:${label}`)
    assert.equal(watcher.watchRoot({ rootId: 'r1', absolutePath: dir }), false, `file-watch:${label}`)
    assert.equal(createBoardAgentDraftConfigReader({ dataDir: dir })(), null, `draft-config:${label}`)
    const runnerPath = label === 'nul-byte' ? dir : `${dir}/desc.json`
    assert.throws(() => loadTeamApps(runnerPath), Error, `miniapp-runner:${label}`)
    if (label !== 'nul-byte') {
      const mem = new MemoryEvidenceStore({ dataDir: dir, captures })
      assert.equal(mem.enableSpeech({ ownerKey: 'o1', clientThreadId: 't1' }), null, `memory-evidence:${label}`)
      mem.close()
    }
  }
})

test('Class A5: legitimate os.tmpdir() paths (including macOS /var -> /private/var ancestor) still work end-to-end', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-p5-legit-'))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const desk = openDeskStore({ dataDir: dir, ownerScope: 'owner-legit' })
  desk.close()
  const chat = openChatStore({ dataDir: dir, ownerScope: 'owner-legit' })
  chat.close()
  const proj = await openEGDeskProjectStore({ directory: dir, ownerScope: 'owner-legit' })
  proj.close()
  const drafts = await openEGDeskManagedDraftStore({ directory: dir, ownerScope: 'owner-legit' })
  drafts.close()
  const pj = openPrivateJsonStore({ dataDir: dir, file: 'ok.json', version: 1, maxBytes: 1024, empty: () => ({ n: 1 }), normalize: x => x, log: () => {} })
  assert.equal(pj.status, 'missing')
  assert.equal(pj.save({ n: 2 }), true)
  const quota = createLocalQuotaWindowStore({ dataDir: dir })
  assert.equal(quota.upsert({ provider: 'claude', window: 'weekly', remainingPct: 75 }).ok, true)
})

// ============================================================================
// CLASS B: Central Secret/Token Masking, Surrogate Pairs, & Linear-Time ReDoS
// ============================================================================

const SECRET_CORPUS = [
  ['gemini_aiza', 'AI' + 'zaSyD4x9KmPqR2vT8wN1bC5fH7jL0mZ3qW6eR', 'AIzaSyD4x9'],
  ['google_ya29', 'ya29.a0AfH6SMBx9K2mPqR8vT1wN5bC7fH3jL0mZ6qW', 'ya29.a0Af'],
  ['google_refresh', '1//0gHx9KmPqR2vT8wN1bC5fH7jL0mZ3qW6eR9tY2uI', '1//0gHx9'],
  ['openai_sk', 'sk-' + '1234567890abcdef1234567890abcdef', '1234567890abcdef'],
  ['openai_proj', 'sk-proj-1234567890abcdef1234567890abcdef', '1234567890abcdef'],
  ['anthropic_sk', 'sk-ant-api03-1234567890abcdef1234567890', '1234567890abcdef'],
  ['github_ghp', 'ghp_' + '1234567890abcdef1234567890abcdef1234', '1234567890abcdef'],
  ['github_pat', 'github_pat_' + '11AAAAAA0123456789abcdef_ABCDEF1234567890', '11AAAAAA'],
  ['slack_xoxb', 'xoxb-' + '123456789012-1234567890123-AbCdEfGhIjKlMnOpQrStUvWx', 'AbCdEfGhIjKl'],
  ['aws_akia', 'AK' + 'IAIOSFODNN7EXAMPLE', 'AK' + 'IAIOSFODNN7EXAMPLE'],
  ['bearer_header', 'Bearer eyAbCdEfGhIjKlMnOpQr123456', 'eyAbCdEfGhIj'],
  ['basic_padded', 'Basic dXNlcjpzZWNyZXRwYXNzd29yZA==', 'dXNlcjpzZWNy'],
  ['basic_unpadded', 'Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
  ['jwt', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNCJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c', 'SflKxwRJSMeK'],
  ['pem_key', '-----BEG' + 'IN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ\n-----END PRIVATE KEY-----', 'MIIEvQIBADAN'],
  ['url_userinfo', 'https://alice:SuperSecret99@db.example.com/app', 'SuperSecret99'],
  ['api_key_kv', 'api_key=mySuperSecretVal123', 'mySuperSecretVal123'],
  ['token_kv', 'token=mySecretTok987', 'mySecretTok987'],
  ['ko_pw_nfc', '비밀번호: myKoreanSecret123', 'myKoreanSecret123'],
  ['ko_pw_nfd', `${'비밀번호'.normalize('NFD')}: myKoreanNfdSecret123`, 'myKoreanNfdSecret123'],
  ['ko_tok_nfc', '토큰: myKoreanToken456', 'myKoreanToken456'],
  ['ko_tok_nfd', `${'토큰'.normalize('NFD')}: myKoreanNfdToken456`, 'myKoreanNfdToken456'],
  ['ko_key_nfc', '인증키: myKoreanKey789', 'myKoreanKey789'],
  ['ko_key_nfd', `${'인증키'.normalize('NFD')}: myKoreanNfdKey789`, 'myKoreanNfdKey789'],
]

test('Class B1: all 6 central masking/detection modules redact or reject the full modern + Korean NFC/NFD secret corpus', t => {
  const root = makeSandbox(t, 'b1')
  const quotaStore = createLocalQuotaWindowStore({ dataDir: root })

  for (const [name, sample, needle] of SECRET_CORPUS) {
    assert.equal(publicText(sample).includes(needle), false, `publicText leaked ${name}`)
    const masked = maskSecrets(sample)
    assert.equal(masked.includes(needle), false, `egdesk-secret-mask leaked ${name}`)
    assert.deepEqual(secretsIn(masked), [], `secretsIn residual after maskSecrets for ${name}`)
    assert.ok(secretsIn(sample).length > 0, `secretsIn missed ${name}`)
    assert.equal(redactStructuredSecrets(sample).includes(needle), false, `redactStructuredSecrets leaked ${name}`)
    assert.equal(redactTail(sample).includes(needle), false, `redactTail leaked ${name}`)
    assert.equal(maskBriefingSecrets(sample).includes(needle), false, `egdesk-briefing-ledger-materials leaked ${name}`)
    assert.equal(looksSecret(sample), true, `looksSecret missed ${name}`)
    assert.throws(
      () => quotaStore.upsert({ provider: 'claude', window: 'weekly', remainingPct: 50, label: sample }),
      { code: 'INVALID_QUOTA_WINDOW' },
      `resource-utilization allowed secret ${name}`,
    )
  }

  // Compound Korean secret labels (e.g. 접근토큰:) still redact while numeric token counts (13,579토큰:) do not false-positive
  const compoundSecret = '접근토큰: myCompoundToken456'
  assert.equal(publicText(compoundSecret).includes('myCompoundToken456'), false, 'publicText leaked compound token')
  assert.equal(maskSecrets(compoundSecret).includes('myCompoundToken456'), false, 'maskSecrets leaked compound token')
  assert.ok(secretsIn(compoundSecret).length > 0, 'secretsIn missed compound token')
  assert.equal(maskBriefingSecrets(compoundSecret).includes('myCompoundToken456'), false, 'maskBriefingSecrets leaked compound token')
  assert.equal(looksSecret(compoundSecret), true, 'looksSecret missed compound token')

  // Benign prose must not false-positive (including Korean numeric LLM token counts before colon)
  const benignCases = [
    'Basic authentication works as expected',
    'Basic Authentication setup complete',
    'BASIC MODE active',
    '실호출 3건·2,399토큰 3/3.',
    '첫 턴 2건·13,579토큰: PG 통과(계획 .99)',
    '중간 턴 3.4k토큰: 통과',
    '요약 10만토큰: 완료',
    `${'요약 10만토큰'.normalize('NFD')}: 완료`,
    '빠른 길로 가 주세요',
  ]
  for (const text of benignCases) {
    assert.equal(publicText(text), text, `publicText FP: ${text}`)
    assert.equal(maskSecrets(text), text, `maskSecrets FP: ${text}`)
    assert.deepEqual(secretsIn(text), [], `secretsIn FP: ${text}`)
    assert.equal(maskBriefingSecrets(text), text, `maskBriefingSecrets FP: ${text}`)
    assert.equal(looksSecret(text), false, `looksSecret FP: ${text}`)
  }
})

test('Class B2: UTF-16 surrogate pairs at truncation boundaries stay isWellFormed() === true across all central modules', t => {
  const root = makeSandbox(t, 'b2')
  const quotaStore = createLocalQuotaWindowStore({ dataDir: root })

  const spaced199 = `${'a '.repeat(99)}x😀 tail`
  assert.equal(publicText(spaced199, 200).isWellFormed(), true, 'publicText(200)')
  assert.equal(redactTail(spaced199, { lineChars: 200, tailLines: 5, tailChars: 500 }).isWellFormed(), true, 'redactTail(lineChars=200)')

  const tailCut = `${'a '.repeat(10)}😀${'b '.repeat(100)}`
  assert.equal(redactTail(tailCut, { lineChars: 1000, tailLines: 5, tailChars: 200 }).isWellFormed(), true, 'redactTail(tailChars=200)')

  const blockSpaced = `Error: ${'a '.repeat(346)}😀 tail`
  const blocks = enumerateLogBlocks(blockSpaced, { lineChars: 1000, blockChars: 700, blocks: 5 })
  assert.equal(blocks[0]?.text.isWellFormed(), true, 'enumerateLogBlocks(blockChars=700)')

  const ledger = parseLedger(`- 12-15 10:00 ${'A'.repeat(66)}😀${'B'.repeat(50)}`, { year: 2026 })
  assert.equal(ledger[0]?.title.isWellFormed(), true, 'parseLedger title cut(80)')

  const report = parseReport('l4-c99.md', `# ${'A'.repeat(78)}😀tail\n\nBody text.`)
  assert.equal(report?.title.isWellFormed(), true, 'parseReport title cut(80)')

  const saved = quotaStore.upsert({ provider: 'claude', window: 'daily', remainingPct: 60, label: `${'a '.repeat(31)}x😀 end` })
  const daily = saved.quotas.find(q => q.window === 'daily')
  assert.equal(daily?.label.isWellFormed(), true, 'resource-utilization label cut(64)')
})

test('Class B3: 50KB adversarial non-matching inputs stay strictly linear-time (< 25ms per call, zero ReDoS)', t => {
  const root = makeSandbox(t, 'b3')
  const quotaStore = createLocalQuotaWindowStore({ dataDir: root })
  const adversarial = {
    url_many_colons: `https://${'a:'.repeat(25000)}`,
    pem_open: `-----BEGIN ${'A '.repeat(25000)}`,
    pem_dash: `-----BEGIN ${'X'.repeat(50000)}`,
    arg_quotes: `--token ${'a"'.repeat(12000)}`,
    email_dots: `a@${'b.'.repeat(25000)}!`,
    basic_long: `Basic ${'a'.repeat(50000)}`,
    ko_ws: `비밀번호${' '.repeat(50000)}!`,
    digits_spaces: '4 '.repeat(25000),
  }

  const runners = [
    ['publicText', s => publicText(s)],
    ['maskSecrets', s => maskSecrets(s)],
    ['secretsIn', s => secretsIn(s)],
    ['redactStructuredSecrets', s => redactStructuredSecrets(s)],
    ['redactTail', s => redactTail(s)],
    ['maskBriefingSecrets', s => maskBriefingSecrets(s)],
    ['looksSecret', s => looksSecret(s)],
    ['quotaStore', s => { try { quotaStore.upsert({ provider: 'claude', window: 'weekly', remainingPct: 50, label: s }) } catch {} }],
  ]

  // Warm up JIT once on tiny strings
  for (const [, fn] of runners) fn('warmup')

  for (const [fnName, fn] of runners) {
    for (const [inputName, payload] of Object.entries(adversarial)) {
      const t0 = performance.now()
      fn(payload)
      const elapsed = performance.now() - t0
      assert.ok(elapsed < 25, `${fnName} took ${elapsed.toFixed(2)}ms on 50KB ${inputName} (limit 25ms)`)
    }
  }
})
