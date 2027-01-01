// 이 맥의 물리 기기, macOS, 그리고 현재 저장소·작업 폴더의 Codex/Claude/Antigravity 훅 선언 상태를
// schema-1 capability 관측 구조로 검증·동기화한다.
// --codex-list는 요청한 폴더에서 방금 읽은 목록, 신뢰, 활성화만 별도 구성으로 기록한다.
// 어느 쪽도 실행·수신·인용을 증명하지 않는다.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertPlainAncestors, openReadOnlyDatabase, storagePaths } from './schema.mjs'

const STORE_MODULE = fileURLToPath(new URL('../../../apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs', import.meta.url))
const CAPABILITIES_MODULE = fileURLToPath(new URL('../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs', import.meta.url))
const PROVIDERS = Object.freeze(['codex', 'claude', 'antigravity'])
const PROFILE_RE = /^[a-f0-9]{64}$/
const TOKEN_RE = /^[a-z][a-z0-9-]{0,39}$/
const MAC_MODEL_RE = /^[A-Za-z][A-Za-z0-9,._-]{1,38}$/
const MACOS_VERSION_RE = /^\d{1,5}(?:\.\d{1,6}){1,2}$/
const sha256 = text => createHash('sha256').update(text).digest('hex')

export const CAPABILITY_SYNC_SUBJECT = 'workspace-wiki-settings'
const CODEX_LIST_SUBJECT = 'codex-hook-list'
export const CAPABILITY_SYNC_CONCEPT = 'dev-wiki'

function resolveTargetOntology({ env = process.env, profile, ontologyDir } = {}) {
  const explicitDir = ontologyDir ?? env.EGDESK_DEV_WIKI_ONTOLOGY_DIR
  const explicitProfile = profile ?? env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE
  if (explicitDir !== undefined) {
    if (typeof explicitDir !== 'string' || !path.isAbsolute(explicitDir) || path.resolve(explicitDir) !== explicitDir) {
      throw new Error('--ontology-dir는 정규화된 절대 경로여야 해요.')
    }
    assertPlainAncestors(explicitDir)
    if (explicitProfile === undefined) {
      throw new Error('--ontology-dir를 지정할 때는 --profile(64자리 hex)도 함께 지정해 주세요.')
    }
  }
  if (explicitProfile !== undefined && (typeof explicitProfile !== 'string' || !PROFILE_RE.test(explicitProfile))) {
    throw new Error('--profile은 64자리 소문자 16진수 ID여야 해요.')
  }
  const dir = explicitDir ?? storagePaths(env).ontologyDir
  assertPlainAncestors(dir)
  if (explicitProfile !== undefined) {
    const profileDir = path.join(dir, explicitProfile)
    assertPlainAncestors(profileDir)
    const dbPath = path.join(profileDir, 'ontology.sqlite')
    if (!fs.lstatSync(dbPath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('지정한 프로필의 ontology.sqlite를 찾지 못했어요.')
    }
    return { ontologyDir: dir, profile: explicitProfile, dbPath }
  }
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && PROFILE_RE.test(entry.name)) }
  catch { throw new Error('온톨로지 프로필 폴더를 읽지 못했어요. --ontology-dir와 --profile을 지정해 주세요.') }
  const choices = entries
    .map(entry => ({ profile: entry.name, dbPath: path.join(dir, entry.name, 'ontology.sqlite') }))
    .filter(({ dbPath }) => {
      try { assertPlainAncestors(path.dirname(dbPath)); return fs.lstatSync(dbPath, { throwIfNoEntry: false })?.isFile() }
      catch { return false }
    })
  if (choices.length !== 1) {
    throw new Error(choices.length === 0
      ? '온톨로지 저장소를 찾지 못했어요. 앱을 한 번 켜거나 --ontology-dir와 --profile을 지정해 주세요.'
      : '온톨로지 프로필이 여러 개예요. 어느 저장소에 쓸지 --profile을 지정해 주세요.')
  }
  return { ontologyDir: dir, ...choices[0] }
}

function probeLocalMac({ platform = process.platform, run = execFileSync } = {}) {
  if (platform !== 'darwin') return null
  const read = (file, args, pattern) => {
    const out = run(file, args, {
      encoding: 'utf8', shell: false, env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 1500, maxBuffer: 64,
    })
    if ((typeof out !== 'string' && !Buffer.isBuffer(out)) || out.length > 64) return null
    const value = out.toString().replace(/\r?\n$/, '').trim()
    return pattern.test(value) ? value : null
  }
  let model = null, version = null
  try { model = read('/usr/sbin/sysctl', ['-n', 'hw.model'], MAC_MODEL_RE) } catch { /* unavailable */ }
  try { version = read('/usr/bin/sw_vers', ['-productVersion'], MACOS_VERSION_RE) } catch { /* unavailable */ }
  if (!model || !version) return null
  const target = model.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (!TOKEN_RE.test(target)) return null
  return { model, target, version }
}

function matchingCurrent(existing, record) {
  return existing.find(row =>
    row.timeSlice === 'present' && row.status === 'observed' && !row.stale &&
    row.feature === record.feature && row.target === record.target && row.provider === record.provider &&
    row.version === record.version && row.environment === record.environment && row.aspect === record.aspect &&
    row.layer === record.layer && row.kind === record.kind && row.source === record.source &&
    row.state === record.state && row.sourceHash === record.sourceHash &&
    row.observedCount === record.observedCount && row.expectedCount === record.expectedCount
  ) ?? null
}

function readGraphReadOnly(dbPath) {
  const db = openReadOnlyDatabase(dbPath)
  try {
    db.exec('BEGIN')
    try {
      const row = db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get()
      if (!row) return null
      const graph = JSON.parse(row.envelope_json)
      for (const [name, table] of [
        ['nodes', 'ontology_concepts'],
        ['edges', 'ontology_edges'],
        ['snapshots', 'ontology_snapshots'],
        ['occurrences', 'ontology_occurrences'],
        ['referenceEdges', 'ontology_reference_edges'],
      ]) {
        graph[name] = db.prepare(`SELECT payload_json FROM ${table} ORDER BY position`).all().map(r => JSON.parse(r.payload_json))
      }
      return { graph, graphHash: sha256(JSON.stringify(graph)) }
    } finally { db.exec('ROLLBACK') }
  } finally { db.close() }
}

function buildSyncPlan(graph, graphHash, { subject, collected, relations }, { root, timestamp, capabilityView, planCapabilitySnapshot }) {
  const existing = capabilityView(graph, { root, now: timestamp }).records
  const matches = collected.map(item => matchingCurrent(existing, item.observation))
  // The three parts of one hooks/list response share an observation clock.
  // A partial match must never mix an older listing with a new trust decision.
  if (subject === CODEX_LIST_SUBJECT && !matches.every(row => row && row.at === matches[0].at)) matches.fill(null)
  const parts = []
  const summaryRecords = []
  for (const [index, { key, parentKey, observation }] of collected.entries()) {
    const reused = matches[index]
    parts.push({ key, ...(parentKey ? { parentKey } : {}), ...(reused ? { evidenceId: reused.id } : { observation }) })
    const { feature, target, provider, version, layer, aspect, source, state, at, observedCount, expectedCount } = reused ?? observation
    summaryRecords.push({
      role: key, feature, target, provider, version, layer, aspect, source, state, at,
      ...(observedCount != null ? { observedCount, expectedCount } : {}),
      action: reused ? 'reused' : 'record',
    })
  }
  const input = {
    subject,
    concept: CAPABILITY_SYNC_CONCEPT,
    layer: 'virtual',
    timeSlice: 'present',
    parts,
    relations,
    expectedGraphHash: graphHash,
  }
  const preview = planCapabilitySnapshot(graph, input, { root })
  return { input, preview, summaryRecords }
}

function declarations({ realRoot, platform, run, at }, { bindHostObservation, inspectHookDeclaration, inspectHookSettings }) {
  const skipped = []
  const collected = []

  const mac = probeLocalMac({ platform, run })
  if (mac) {
    collected.push({
      key: 'host',
      parentKey: null,
      observation: bindHostObservation({
        feature: 'computer',
        target: mac.target,
        provider: 'apple',
        version: 'unversioned',
        environment: 'device',
        aspect: 'presence',
        layer: 'physical',
        kind: 'observation',
        source: 'device',
        state: 'yes',
        at,
        sourceHash: sha256(JSON.stringify(['computer', mac.model, mac.version])),
        timeSlice: 'present',
      }, realRoot),
    })
    collected.push({
      key: 'os',
      parentKey: 'host',
      observation: bindHostObservation({
        feature: 'operating-system',
        target: 'macos',
        provider: 'apple',
        version: mac.version,
        environment: 'device',
        aspect: 'presence',
        layer: 'virtual',
        kind: 'observation',
        source: 'device',
        state: 'yes',
        at,
        sourceHash: sha256(JSON.stringify(['operating-system', mac.model, mac.version])),
        timeSlice: 'present',
      }, realRoot),
    })
  } else {
    skipped.push({ role: 'host', reason: platform === 'darwin' ? 'probe_unavailable' : 'unsupported_platform' })
  }

  const hookParent = mac ? 'os' : null
  for (const provider of PROVIDERS) {
    try {
      const settingsRecord = { ...inspectHookSettings(provider, realRoot), at }
      collected.push({
        key: `${provider}-settings`,
        parentKey: hookParent,
        observation: bindHostObservation(settingsRecord, realRoot),
      })
    } catch {
      skipped.push({ role: `${provider}-settings`, reason: 'missing_or_unreadable' })
    }
    try {
      const manifestRecord = { ...inspectHookDeclaration(provider, realRoot), at }
      collected.push({
        key: `${provider}-manifest`,
        parentKey: hookParent,
        observation: bindHostObservation(manifestRecord, realRoot),
      })
    } catch {
      skipped.push({ role: `${provider}-manifest`, reason: 'missing_or_unreadable' })
    }
  }

  if (!collected.length) {
    throw new Error('기록할 수 있는 로컬 기기 또는 훅 선언 관측 항목이 없어요.')
  }

  const relations = mac ? [{ sourceRole: 'os', relation: 'runs_on', targetRole: 'host' }] : []
  return { subject: CAPABILITY_SYNC_SUBJECT, collected, relations, skipped, observationBoundary: 'device_presence_and_hook_declaration_only' }
}

async function codexListing(realRoot, { probeCodexWikiHooks }) {
  const { records, events, error, at } = await probeCodexWikiHooks({ cwd: realRoot })
  // A missing hook in a complete listing is a measurement. An ambiguous
  // command or failed listing cannot displace an earlier measurement.
  const issue = events.find(row => row.issue && row.issue !== 'missing' && row.issue !== 'other-source')?.issue
  if (error || issue || records.length !== 3) {
    throw new Error('Codex 훅 목록을 확인하지 못해 기존 기록을 유지합니다. ' + (error ?? issue ?? 'incomplete-list'))
  }
  return {
    subject: CODEX_LIST_SUBJECT, observationBoundary: 'codex_listing_trust_and_activation_only', measuredAt: at,
    collected: records.map(observation => ({
      key: observation.aspect, parentKey: observation.aspect === 'presence' ? null : 'presence', observation,
    })),
    relations: [], skipped: [],
  }
}

/**
 * 로컬 기기(Mac/macOS) 및 세 제공자(Codex/Claude/Antigravity)의 훅 선언 상태를
 * 온톨로지 schema-1 capability 관측 노드로 안전하게 동기화한다.
 * apply=false(기본값)이면 저장소를 수정하지 않고 미리보기만 돌려준다.
 */
export async function syncLocalCapabilities({
  env = process.env,
  root,
  apply = false,
  codexList = false,
  profile,
  ontologyDir,
  platform = process.platform,
  run = execFileSync,
  now = () => Date.now(),
} = {}) {
  if (!root) throw new Error('EG-Desk 저장소 또는 worktree 폴더가 필요해요.')
  const realRoot = fs.realpathSync.native(root)
  if (apply && env.EGDESK_DEV_WIKI_READONLY === 'on') {
    throw new Error('읽기 전용(EGDESK_DEV_WIKI_READONLY=on)에서는 온톨로지에 관측을 기록하지 않아요.')
  }
  const target = resolveTargetOntology({ env, profile, ontologyDir })
  const [{ openOntologyStore }, caps] = await Promise.all([
    import(STORE_MODULE),
    import(CAPABILITIES_MODULE),
  ])
  const timestamp = typeof now === 'function' ? now() : now
  const measurement = codexList
    ? await codexListing(realRoot, caps)
    : declarations({ realRoot, platform, run, at: new Date(timestamp).toISOString() }, caps)
  const { subject, observationBoundary, skipped, measuredAt } = measurement
  const planFor = (graph, hash) => buildSyncPlan(graph, hash, measurement, {
    root: realRoot, timestamp: measuredAt ? Date.parse(measuredAt) : timestamp,
    capabilityView: caps.capabilityView, planCapabilitySnapshot: caps.planCapabilitySnapshot,
  })
  const result = (plan, graphHash, saved) => ({
    applied: Boolean(saved), unchanged: Boolean(plan.preview.unchanged),
    profile: target.profile, subject, snapshotId: saved?.snapshotId ?? plan.preview.snapshotId,
    ...(saved ? { changeId: saved.changeId } : {}), graphHash: saved?.graphHash ?? graphHash,
    observationBoundary, ...(measuredAt ? { measuredAt } : {}), records: plan.summaryRecords, skipped,
  })
  const loaded = readGraphReadOnly(target.dbPath)
  if (!loaded?.graph) throw new Error('초기화되지 않은 온톨로지 저장소예요.')
  const plan = planFor(loaded.graph, loaded.graphHash)
  if (!apply || plan.preview.unchanged) return result(plan, loaded.graphHash)

  const store = openOntologyStore({ dbPath: target.dbPath })
  try {
    const graph = store.readGraph()
    if (!graph) throw new Error('초기화되지 않은 온톨로지 저장소예요.')
    const { graphHash } = store.status()
    const fresh = planFor(graph, graphHash)
    if (fresh.preview.unchanged) return result(fresh, graphHash)
    return result(fresh, graphHash, store.recordCapabilitySnapshot(fresh.input, { root: realRoot }))
  } finally {
    store.close()
  }
}
