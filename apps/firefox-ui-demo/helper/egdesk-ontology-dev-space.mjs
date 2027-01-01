// The state of the EG-Desk development space on this Mac, now: measured by reading only, and carried on in the app's ontology
// (subject egdesk-dev-space) when a value that means something changed. The bridge does not load this module, so a change here
// does not make a running server another build. No path, name or conversation goes into the ontology.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BRIDGE_START_RECORD, bridgeFolderId, computeBridgeBuildHash } from './egdesk-bridge-build.mjs'
import { configuredBridgePort } from './egdesk-bridge-ports.mjs'
import { appDataDirectory } from './egdesk-context-store.mjs'
import { managedBridgePid } from './egdesk-managed-bridge.mjs'
import { UPKEEP_SOURCE } from './egdesk-memory-expiry.mjs'
import { graphForAgent, isProhibitedRecord, isScoped } from './egdesk-ontology-agent-scope.mjs'
import { planSeedImport } from './egdesk-ontology-seed-plan.mjs'

export const DEV_SPACE_SUBJECT = 'egdesk-dev-space'
const BY = 'dev_space'
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const KEPT_PASTS = 30
const UNKNOWN = '확인 못 함', ON = '켜져 있음', OFF = '꺼져 있음', OPEN = '열려 있음', CLOSED = '닫혀 있음'
const LENT = 'T3가 켠 서버, 이지데스크를 열면 함께 열림' // it gives its port to the app: nobody has to stop it
const APP = 'apps/firefox-ui-demo'
const HERE = fileURLToPath(new URL('../../..', import.meta.url))

// parent and relation: where a part hangs in the snapshot. A concept the store already has is used as it is; only a missing one is added.
const PARTS = [
  { key: 'screen', label: 'EG-Desk 화면', concept: 'egdesk.dev.firefox_overlay', layer: 'virtual', parent: null, relation: 'contains' },
  { key: 'server', label: 'EG-Desk 서버', concept: 'egdesk.dev.helper_bridge', layer: 'virtual', parent: 'screen', relation: 'connects_to' },
  { key: 'ontology', label: '온톨로지', concept: 'egdesk.dev.membrain_wiki', layer: 'virtual', parent: 'server', relation: 'manages' },
  { key: 'source', label: '본 저장소 main', concept: 'egdesk.dev.source', layer: 'virtual', parent: 'screen', relation: 'derived_from' },
  { key: 'hooks', label: 'AI들이 쓰는 위키 플러그인', concept: 'egdesk.dev.wiki_plugin', layer: 'virtual', parent: 'source', relation: 'branches_into' },
  { key: 'mac', label: '이 맥', concept: 'macbook', layer: 'physical', parent: 'screen', relation: 'runs_on' },
  { key: 'macos', label: 'macOS', concept: 'macos', layer: 'virtual', parent: 'mac', relation: 'runs' },
]
const LINKS = [['server', 'runs_on', 'mac'], ['hooks', 'uses', 'ontology']]
const NEW_CONCEPTS = {
  'egdesk.dev.source': ['EG-Desk 본 저장소 코드', 'product_concept', 'runtime', 'EG-Desk를 만드는 코드가 모이는 본 저장소의 main.'],
  'egdesk.dev.wiki_plugin': ['EG-Desk 개발 위키 플러그인', 'product_concept', 'runtime', 'T3에서 일하는 AI에게 개발 위키와 지금 상태를 붙여 주는 훅과 도구.'],
  macbook: ['MacBook', 'hardware_resource', 'architecture', 'EG-Desk가 도는 애플 노트북.'],
  computer: ['컴퓨터', 'concept_handle', 'architecture', 'EG-Desk가 도는 컴퓨터.'],
  macos: ['macOS', 'software_resource', 'runtime', '맥의 운영 체제.'],
}
const sha256 = value => createHash('sha256').update(value).digest('hex')
const two = value => String(value).padStart(2, '0')
const dayOf = iso => { const at = new Date(iso); return `${at.getMonth() + 1}/${at.getDate()}` }
const timeOf = iso => { const at = new Date(iso); return `${dayOf(iso)} ${two(at.getHours())}:${two(at.getMinutes())}` }
const isoOf = value => { const at = new Date(value ?? NaN); return Number.isFinite(at.getTime()) ? at.toISOString() : null }

// ---- Where the app keeps it ----

// The profile of the EG-Desk window that was used last. The development ontology a hook may be pinned to is another store and is not looked at.
function appStore(env) {
  const folder = path.join(appDataDirectory(env, env.HOME || env.USERPROFILE || os.homedir()), 'ontology')
  let newest = null
  for (const profile of fs.readdirSync(path.join(folder, 'profiles'))) {
    if (!/^[0-9a-f]{64}$/.test(profile)) continue
    const file = path.join(folder, 'profiles', profile, 'ontology.sqlite')
    const times = [file, `${file}-wal`].map(name => fs.lstatSync(name, { throwIfNoEntry: false }))
    if (!times[0]?.isFile() || !times[0].size) continue
    const at = Math.max(...times.map(info => info?.mtimeMs ?? 0))
    if (!newest || at > newest.at) newest = { profile, file, at }
  }
  return newest && { ...newest, last: path.join(folder, '.egdesk-dev-space.json') }
}

function readLast({ last, profile }) {
  try {
    const value = JSON.parse(fs.readFileSync(last, 'utf8'))
    return value.profile === profile && Number.isFinite(value.at) && Array.isArray(value.parts) ? value : null
  } catch { return null }
}
function writeLast({ last, profile }, value) {
  const draft = `${last}.${process.pid}`
  try {
    fs.writeFileSync(draft, JSON.stringify({ profile, ...value }), { mode: 0o600, flag: 'wx' })
    fs.renameSync(draft, last)
  } catch { fs.rmSync(draft, { force: true }) }
}

// Opening an OntologyStore can create or change the file; a reader must do neither. Without a log beside it the file itself is complete.
function readHistory(file) {
  const wal = fs.lstatSync(`${file}-wal`, { throwIfNoEntry: false })
  const db = new DatabaseSync(wal?.size ? file : new URL(`${pathToFileURL(file).href}?immutable=1`), { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200; BEGIN')
    const rows = sql => db.prepare(sql).all().map(row => JSON.parse(row.payload_json))
    const envelope = JSON.parse(db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get()?.envelope_json ?? '{}'), log = envelope.membrainLog ?? []
    const all = rows('SELECT payload_json FROM ontology_snapshots ORDER BY position').filter(item => !isProhibitedRecord(item))
    // What is there besides the development space, for a question about it: only names every AI may read, never a fact or what one Agent keeps for itself.
    const forgotten = new Set([...(envelope.prohibitions ?? []).map(rule => rule?.factId), ...log.map(row => (row?.kind === 'forbid' ? row.targetId : null))])
    const names = new Map(rows("SELECT payload_json FROM ontology_concepts WHERE type='product_concept' OR id IN (SELECT concept_id FROM ontology_occurrences) OR id IN (SELECT subject_id FROM ontology_snapshots)")
      .filter(node => !isProhibitedRecord(node) && !isScoped(node) && !forgotten.has(node.id)).map(node => [node.id, node]))
    const subjects = Map.groupBy(all.filter(item => item.timeSlice === 'present' || (item.timeSlice === 'future' && item.status === 'planned')), item => item.subjectId)
    const { concepts, links } = db.prepare('SELECT (SELECT COUNT(*) FROM ontology_concepts) AS concepts, (SELECT COUNT(*) FROM ontology_edges) AS links').get()
    return { log, snapshots: all.filter(item => item.subjectId === DEV_SPACE_SUBJECT), holds: { concepts, links,
      products: [...names.values()].filter(node => node.type === 'product_concept').map(node => conceptName(node.label)),
      subjects: [...subjects].filter(([id]) => id !== DEV_SPACE_SUBJECT).map(([id, slices]) => {
        const partsIn = item => item.occurrences.filter(part => names.has(part.conceptId) && !isProhibitedRecord(part))
        return { label: names.get(id)?.label ?? partsIn(slices[0]).find(part => part.parentRef == null)?.label, slices: slices.sort((a, b) => (a.timeSlice < b.timeSlice ? 1 : -1)).map(item => ({ slice: item.timeSlice, at: item.evidenceAt ?? null, parts: partsIn(item).filter(part => part.parentRef != null).map(part => part.label) })) }
      }).filter(item => item.label) } }
  } finally { db.close() }
}

// ---- Measuring ----

function run(file, args, { cwd, deadline, input, encoding = 'utf8' }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  return new Promise(resolve => {
    const left = deadline - Date.now()
    if (left <= 0) return resolve({ code: null, out: null })
    let child
    try { child = execFile(file, args, { cwd, encoding, timeout: left, maxBuffer: 64 * 1024 * 1024, env: { ...env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' } },
      (error, out) => resolve({ code: error ? (Number.isInteger(error.code) ? error.code : null) : 0, out: encoding === 'utf8' ? out.trim() : out }))
    } catch { return resolve({ code: null, out: null }) } // a sandbox may refuse one command (ps); the others still answer
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

// false: nothing listens there. null: something does, but it could not be read.
function readLocal(port, pathname, deadline) {
  return new Promise(resolve => {
    const request = http.get({ host: '127.0.0.1', port, path: pathname, timeout: Math.max(1, deadline - Date.now()) }, response => {
      let text = ''
      response.setEncoding('utf8').on('data', chunk => { if ((text += chunk).length > 1024 * 1024) request.destroy() })
        .on('end', () => { try { resolve(JSON.parse(text) ?? null) } catch { resolve(null) } }).on('error', () => resolve(null))
    })
    request.on('timeout', () => request.destroy()).on('error', error => resolve(error.code === 'ECONNREFUSED' ? false : null))
  })
}
const readHealth = async (port, deadline) => { const value = await readLocal(port, '/health', deadline); return value === false || value?.bridge ? value : null }

/** What is there now. Every value that could not be read stays null. */
export async function measureDevSpace({ env, root, profile, deadline, builds }) {
  const sh = async (file, args, options) => { const { code, out } = await run(file, args, { deadline, ...options }); return code === 0 ? out : null }
  const git = (cwd, args, options) => sh('git', args, { cwd, ...options })
  const commitOf = async (cwd, name) => { const [id, at] = (await git(cwd, ['log', '-1', '--format=%H %cI', name, '--']))?.split(' ') ?? []; return at ? { id, at: isoOf(at) } : null }
  const headAt = (cwd, iso) => iso && git(cwd, ['rev-parse', '-q', '--verify', `HEAD@{${iso.slice(0, 19).replace('T', ' ')} +0000}`])
  const startOf = async pid => isoOf(await sh('ps', ['-o', 'lstart=', '-p', String(pid)]))

  const places = async cwd => (await git(cwd, ['worktree', 'list', '--porcelain']))?.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9)) ?? null
  const trees = await places(HERE) ?? await places(root) ?? []
  const [main] = trees

  // The build a window or a server says it is, from the files of a commit: the answer is exact, and each commit is read once.
  async function buildOf(commit) {
    if (builds[commit] || deadline - Date.now() < 150) return builds[commit] ?? null
    const files = (await git(main, ['ls-tree', '-rz', commit, '--', `${APP}/helper/`]))?.split('\0').map(line => /^\d+ blob ([0-9a-f]+)\t(.+\.m?js)$/.exec(line)).filter(match => match && !/\.test\.m?js$/.test(match[2]))
    const out = files?.length ? await git(main, ['cat-file', '--batch'], { input: files.map(match => match[1]).join('\n') + '\n', encoding: 'buffer' }) : null
    if (!out) return null
    const texts = new Map()
    let at = 0
    for (const [, , name] of files) {
      const start = out.indexOf(10, at) + 1, size = Number(out.toString('latin1', at, start).split(' ')[2])
      texts.set(path.resolve('/', name), out.subarray(start, at = start + size))
      at += 1
    }
    builds[commit] = computeBridgeBuildHash({ entry: path.resolve('/', APP, 'helper/codex-bridge-server.mjs'), readFile: file => {
      if (!texts.has(file)) throw Object.assign(new Error('not in this commit'), { code: 'ENOENT' })
      return texts.get(file).toString('utf8')
    } })
    return builds[commit]
  }
  async function versionOf(build, names) {
    for (const name of new Set(names)) if (name && build && await buildOf(name) === build) return commitOf(main, name)
    return null
  }

  async function machine() {
    if (process.platform !== 'darwin') return {}
    const [board, model, version] = await Promise.all([sh('ioreg', ['-rn', 'product', '-d1']), sh('sysctl', ['-n', 'hw.model']), sh('sw_vers', ['-productVersion'])])
    return { model: /"product-name" = <"([^"]{1,80})">/.exec(board ?? '')?.[1] ?? (model || null), version: version || null }
  }

  async function code() {
    if (!main) return {}
    // The three AIs are pointed at one plugin folder by the settings of the main checkout; this module may be running from another one.
    // A pinned install points them at its own bin instead, and keeps each release as a plain folder named by the commit it was made from.
    let hooked = null, release = HERE
    try {
      const at = /"(\/[^"\\]+)\/bin\/egdesk-dev-wiki\\?"/.exec(fs.readFileSync(path.join(main, '.codex/hooks.json'), 'utf8'))?.[1]
      if (at?.endsWith('/plugins/egdesk-dev-wiki')) hooked = path.resolve(at, '../..')
      else if (at) release = fs.realpathSync(path.join(at, 'current/release'))
    } catch { /* not declared there */ }
    const folder = hooked && fs.existsSync(hooked) ? hooked : HERE, pinned = hooked ? null : /^[0-9a-f]{40}$/.exec(path.basename(release))?.[0]
    const [source, hooks, branch, { version }] = await Promise.all([commitOf(main, 'refs/heads/main'), pinned ? commitOf(main, pinned) : commitOf(folder, 'HEAD'), git(folder, ['symbolic-ref', '-q', '--short', 'HEAD']), desk])
    if (!hooks) return { source }
    const yesterday = new Date(new Date().setHours(0, 0, 0, 0) - DAY / 2).setHours(0, 0, 0, 0)
    const [ahead, screens, recent] = await Promise.all([
      source && git(main, ['rev-list', '--count', `${source.id}..${hooks.id}`]),
      version && git(main, ['rev-list', '--count', `${version.id}..${hooks.id}`, '--', `${APP}/overlay`]),
      git(main, ['log', '--no-merges', '--max-count=400', `--since=${new Date(yesterday).toISOString()}`, '--format=%ct%x00%s', hooks.id]),
    ])
    const days = Map.groupBy((recent ?? '').split('\n').filter(Boolean).map(line => line.split('\0')), ([at]) => dayOf(at * 1000))
    return { source, hooks, ahead: ahead ? Number(ahead) : null, build: await buildOf(hooks.id), work: { branch, screens: screens ? Number(screens) : null,
      days: [...days].map(([day, rows]) => ({ day, count: rows.length, titles: rows.map(([, title]) => title.replace(/^\w+\([\w-]+\): /, '')).filter(title => /[가-힣]/.test(title) && !title.startsWith('시험')).slice(0, 4) })) } }
  }

  async function server() {
    const health = await readHealth(configuredBridgePort(env), deadline)
    if (!health) return { state: health === false ? OFF : null }
    const { pid, folderId, screens } = health.process ?? {}, build = health.bridge.buildHash ?? null
    const folder = trees.find(tree => { try { return bridgeFolderId(path.join(tree, APP)) === folderId } catch { return false } })
    const since = Number.isInteger(pid) ? await startOf(pid) : null
    const names = folder ? await Promise.all([headAt(folder, since), git(folder, ['rev-parse', 'HEAD'])]) : []
    const { ready, profileId } = health.ontology ?? {}
    const why = !profileId ? Number.isInteger(pid) && pid === managedBridgePid(env) ? LENT : '프로필 지정 없이 켜짐' : profileId !== profile ? '다른 프로필로 켜짐' : ready ? null : '저장소가 아직 열리지 않음'
    return { state: ON, since, build, screens: Number.isInteger(screens) ? screens : null, version: await versionOf(build, names), ontology: { state: why ? CLOSED : OPEN, note: why, since: profileId === profile ? null : since } }
  }

  async function screen() {
    const { ontologyProfileId } = await import('./egdesk-ontology-http.mjs')
    const profiles = path.join(env.HOME || os.homedir(), 'Library/Application Support/Firefox/Profiles')
    const folder = fs.readdirSync(profiles).map(name => path.join(profiles, name)).find(name => ontologyProfileId(name) === profile)
    if (!folder) return {}
    const record = path.join(folder, 'chrome/resources', BRIDGE_START_RECORD)
    let installed = null
    try { installed = { ...JSON.parse(fs.readFileSync(record, 'utf8')), at: fs.statSync(record).mtime.toISOString() } } catch { /* not installed by the launcher */ }
    // Firefox keeps this file open for as long as it runs; the file itself stays after it quits.
    const lock = path.join(folder, '.parentlock')
    const { code: exit, out } = fs.existsSync(lock) ? await run('lsof', ['-t', '--', lock], { deadline }) : { code: 1, out: '' }
    const pid = exit === 0 ? out.split('\n')[0] : null
    const names = installed && main ? await Promise.all([headAt(installed.root, installed.at), git(main, ['rev-parse', 'refs/heads/main'])]) : []
    const state = pid ? ON : exit === 1 && !out ? OFF : null
    // Firefox writes this file as it starts and as it stops, and the last step is in it only after it closed by itself.
    let stoppedAt = null
    const steps = path.join(folder, 'sessionCheckpoints.json')
    if (state === OFF) try { stoppedAt = JSON.parse(fs.readFileSync(steps, 'utf8'))['profile-before-change'] === true ? fs.statSync(steps).mtime.toISOString() : null } catch { /* it never ran, or it did not close by itself */ }
    return { state, since: pid && await startOf(pid), stoppedAt, installedAt: installed?.at ?? null, build: installed?.buildHash ?? null, version: await versionOf(installed?.buildHash, names) }
  }

  // A local project window doesn't prove which desk T3 registered. Never
  // inspect the first responding port or fall back from a named checkout.
  async function trial() {
    const base = path.join(fs.realpathSync.native(env.HOME || os.homedir()), '.egdesk-projects')
    const source = env.EGDESK_PROJECT_DESK_ROOT
    if (source && (!path.isAbsolute(source) || fs.realpathSync.native(source) !== source)) return null
    const keys = source ? [sha256(source).slice(0, 20)] : fs.readdirSync(base).filter(key => /^[a-f0-9]{20}$/.test(key))
    const desks = []
    for (const key of keys) {
      const folder = path.join(base, key)
      try {
        const file = path.join(folder, 'project.json')
        const stat = fs.lstatSync(file)
        if (!stat.isFile() || stat.size > 1024 || fs.realpathSync.native(file) !== file) continue
        const { version, key: named, ports: [port] } = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (version !== 1 || named !== key || !Number.isInteger(port) || port < 1024 || port > 65535) continue
        desks.push({ port, folder })
      } catch { continue }
      if (desks.length > 1) return { state: '작업 폴더가 여러 개여서 연결 대상 확인 필요' }
    }
    if (!desks.length) return null
    const [{ port, folder }] = desks
    const { ontologyProfileId } = await import('./egdesk-ontology-http.mjs')
    const expected = ontologyProfileId(path.join(folder, 'profile'))
    if (env.EGDESK_PROJECT_DESK && env.EGDESK_PROJECT_DESK !== expected) return { state: '지정한 프로필이 다름' }
    const health = await readHealth(port, deadline)
    if (!health) return { state: health === false ? OFF : null }
    if (!health.ontology?.profileId) return { state: '서버 프로필 확인 필요' }
    if (health.ontology.profileId !== expected) return { state: '다른 프로필의 서버가 응답함' }
    const { screens } = health.process ?? {}, look = screens > 0 && await readLocal(port, '/v1/desk/inspect', deadline)
    return { state: ON, screens: Number.isInteger(screens) ? screens : null, covered: typeof look?.ontologyMapObstruction === 'string' ? look.ontologyMapObstruction : null }
  }

  const calm = task => task().catch(() => ({}))
  const desk = calm(screen)
  const [mac, codes, bridge, own] = await Promise.all([calm(machine), calm(code), calm(server), trial().catch(() => null)])
  return { mac, code: codes, server: bridge, screen: await desk, trial: own }
}

// ---- What was measured, as parts ----

function partsOf({ mac = {}, code = {}, server = {}, screen = {} }) {
  const commit = value => ({ version: value?.id?.slice(0, 9) ?? null, versionAt: value?.at ?? null })
  const seen = value => ({ state: value ? null : UNKNOWN })
  const values = {
    screen: { ...screen, ...commit(screen.version), state: screen.state ?? UNKNOWN },
    server: { ...server, ...commit(server.version), state: server.state ?? UNKNOWN, ontology: undefined },
    ontology: server.state === OFF ? { state: CLOSED, note: '서버가 꺼져 있음' } : { ...server.ontology, state: server.ontology?.state ?? UNKNOWN },
    source: { ...seen(code.source), ...commit(code.source) },
    hooks: { ...seen(code.hooks), ...commit(code.hooks), build: code.build, ahead: code.ahead },
    mac: { ...seen(mac.model), version: mac.model },
    macos: { ...seen(mac.version), version: mac.version },
  }
  return PARTS.map(({ key, label, layer }) => ({ key, label, layer, state: null, version: null, since: null, note: null, ...Object.fromEntries(Object.entries(values[key]).filter(([, value]) => value != null)) }))
}
const pickVersion = old => (old?.versionAt ? { version: old.version, versionAt: old.versionAt } : {})
const versionText = part => (part.versionAt ? `${dayOf(part.versionAt)} 판(${part.version})` : part.version ?? (part.build ? `몇 월 며칠 판인지는 ${UNKNOWN}(${part.build.slice(0, 9)})` : ''))
const stateText = part => [part.state, part.note && `(${part.note})`].filter(Boolean).join(' ')
const partName = part => (part.key === 'mac' ? part.version ?? `${part.label} · ${UNKNOWN}` : part.key === 'macos' ? `macOS ${part.version ?? UNKNOWN}` : [part.label, stateText(part), versionText(part)].filter(Boolean).join(' · '))

// Not being able to read a value now says nothing about the value: that alone is no change, and what was known is carried on.
const sameVersion = (old, part) => (old.version && part.version ? part.version === old.version : !old.build || !part.build || part.build === old.build)
const sameState = (old, part) => part.state === UNKNOWN || (old.state === part.state && (old.note ?? null) === (part.note ?? null))
const samePart = (old, part) => Boolean(old?.key) && sameState(old, part) && sameVersion(old, part)
const known = (old, part) => ({ ...part, ...(part.state === UNKNOWN ? { state: old.state, note: old.note, since: old.since } : {}),
  ...(sameVersion(old, part) ? { version: part.version ?? old.version, versionAt: part.versionAt ?? old.versionAt, build: part.build ?? old.build } : {}) })
const previousOf = (occurrences, { key, concept }) => occurrences.find(item => item.key === key) ?? occurrences.find(item => !item.key && item.conceptId === concept)
// Commits move many times a day. A commit alone is written once a day; anything else that changed takes the commits of that moment along.
const nothingNew = (before, parts, commitsToo) => parts.every(part => { const old = previousOf(before, part); return samePart(old, part) || (commitsToo && Boolean(old?.key) && ['source', 'hooks'].includes(part.key)) })
const presentIn = snapshots => snapshots.find(item => item.subjectId === DEV_SPACE_SUBJECT && item.timeSlice === 'present') ?? null

// ---- Carrying it on in the ontology ----

const conceptName = label => label.replace(/\s*\([^()]*`[^()]*\)\s*$/, '')

/** The graph with a new present after the one it has, and that present's id; null when nothing that means something changed. folded: the places of the present this one takes the place of. */
function nextGraph(graph, parts, at, folded = null) {
  const own = graph.snapshots.filter(item => item.subjectId === DEV_SPACE_SUBJECT), previous = presentIn(own)
  if (!own.length || own.filter(item => item.timeSlice === 'present').length > 1 || own.some(isProhibitedRecord) || graph.nodes.some(node => node.subjectId === DEV_SPACE_SUBJECT && (node.capability || node.capabilitySubject))) return null
  if (Date.parse(previous?.evidenceAt) > at) return null // another process measured later than this one and wrote first
  const before = previous ? graph.occurrences.filter(item => item.snapshotId === previous.snapshotId) : []
  const told = new Set(graphForAgent(graph, null).nodes.map(node => node.id)), stored = new Map(graph.nodes.map(node => [node.id, node]))
  const forbidden = new Set((graph.prohibitions ?? []).map(rule => rule?.factId))
  const allowed = id => (stored.has(id) ? told.has(id) && !isProhibitedRecord(stored.get(id)) : Object.hasOwn(NEW_CONCEPTS, id)) && !forbidden.has(id)
  const measured = PARTS.map((place, index) => ({ ...place, ...parts[index] })).map(part => (part.key === 'mac' && !part.version?.startsWith('MacBook') ? { ...part, concept: 'computer' } : part)).filter(part => allowed(part.concept))
  if (measured[0]?.key !== 'screen' || nothingNew(before, measured, at - Date.parse(previous?.evidenceAt) < DAY)) return null

  const next = structuredClone(graph), moment = new Date(at), evidenceAt = moment.toISOString()
  const stamp = `${moment.getFullYear()}${two(moment.getMonth() + 1)}${two(moment.getDate())}-${two(moment.getHours())}${two(moment.getMinutes())}`
  const taken = new Set([...graph.snapshots.map(item => item.snapshotId), ...stored.keys()])
  let name = `present-${stamp}`
  for (let index = 2; taken.has(`${DEV_SPACE_SUBJECT}@${name}`) || taken.has(`snapshot.egdesk_dev_space.${name}`); index += 1) name = `present-${stamp}-${index}`
  const snapshotId = `${DEV_SPACE_SUBJECT}@${name}`, docId = `snapshot.egdesk_dev_space.${name}`, rootRef = `${name}.egdesk_dev`
  const occurrences = [], referenceEdges = [], refs = new Map(), carried = new Map()
  // When a part became what it is: as its own files and processes tell it, otherwise when it was seen to have changed. Seen for the first time is no change.
  const began = (time, old) => (time && time > (previous?.evidenceAt ?? '') ? time : old?.key ? evidenceAt : null)
  const place = (refId, conceptId, parentRef, relation, layer, label, more = {}) => occurrences.push({ refId, conceptId, parentRef, relation, layer, label, order: (occurrences.length + 1) * 10, ...more })
  const link = (sourceRef, relation, targetRef) => sourceRef && targetRef && referenceEdges.push({ sourceRef, relation, targetRef })
  for (const seen of measured) {
    const old = previousOf(before, seen), earlier = folded && previousOf(folded, seen), part = old?.key ? known(old, seen) : seen
    const refId = part.parent === null ? rootRef : `${rootRef}.${part.key}`
    refs.set(part.key, refId)
    if (old) carried.set(old.refId, refId)
    const { key, state, version, versionAt, build, since, note } = part
    const stateFrom = old?.key && sameState(old, seen) ? old.stateFrom : earlier?.key && sameState(earlier, seen) ? earlier.stateFrom : began(since ?? part.stoppedAt, old)
    const versionFrom = old?.key && sameVersion(old, seen) ? old.versionFrom : earlier?.key && sameVersion(earlier, seen) ? earlier.versionFrom : began(part.installedAt ?? (key === 'server' ? since : versionAt), old)
    place(refId, part.concept, part.parent === null ? null : refs.get(part.parent) ?? rootRef, part.relation, part.layer, partName(part),
      { key, state, version, versionAt: versionAt ?? null, build: build ?? null, since: since ?? null, note: note ?? null, stateFrom, versionFrom })
    if (old) link(old.refId, part.parent === null || samePart(old, seen) ? 'continues_as' : old.conceptId === part.concept ? 'reconfigured_as' : 'replaced_by', refId)
  }
  // What is not measured here stays in the present under its plain name: the results an earlier snapshot told with it were of that day.
  const others = before.filter(old => old.parentRef != null && !carried.has(old.refId) && allowed(old.conceptId) && !isProhibitedRecord(old))
  for (const old of others) {
    let refId = `${rootRef}.${old.refId.split('.').at(-1)}`
    while ([...carried.values(), ...refs.values()].includes(refId)) refId += '-2'
    carried.set(old.refId, refId)
  }
  for (const old of others) {
    place(carried.get(old.refId), old.conceptId, carried.get(old.parentRef) ?? rootRef, old.relation, old.layer, conceptName(stored.get(old.conceptId).label))
    link(old.refId, 'continues_as', carried.get(old.refId))
  }
  for (const [from, relation, to] of LINKS) link(refs.get(from), relation, refs.get(to))
  for (const edge of previous ? graph.referenceEdges : []) {
    const [from, to] = [carried.get(edge.sourceRef), carried.get(edge.targetRef)]
    if (edge.declaredBy === previous.id && from && to && !referenceEdges.some(item => item.sourceRef === from && item.targetRef === to)) link(from, edge.relation, to)
  }

  const node = (id, label, type, layer, body, more = {}) => ({ id, label, type, layer, summary: body.split('\n').find(line => line && !line.startsWith('#')), aliases: [], abbreviations: {},
    path: `ontology/concepts/${id}.md`, ontologyPath: `concepts/${id}.md`, relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null,
    continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body, ...more })
  for (const { conceptId } of occurrences) if (!stored.has(conceptId)) next.nodes.push(node(conceptId, ...NEW_CONCEPTS[conceptId]))
  const label = 'EG-Desk 개발 공간 · 현재', continuesFrom = previous?.snapshotId ?? null, docPath = `snapshots/${DEV_SPACE_SUBJECT}.${name}.md`
  const body = `# ${label}\n\n${timeOf(at)}에 이 맥에서 자동으로 잰 상태입니다.\n\n${occurrences.filter(item => item.key).map(item => `- ${item.label}`).join('\n')}`
  const copies = () => ({ occurrences: structuredClone(occurrences), referenceEdges: structuredClone(referenceEdges) })
  next.nodes.push(node(docId, label, 'composite_snapshot', 'runtime', body, { path: `ontology/${docPath}`, ontologyPath: docPath, subjectId: DEV_SPACE_SUBJECT, snapshotId, timeSlice: 'present', snapshotStatus: 'observed', continuesFrom, rootRef, evidenceAt, ...copies() }))
  next.snapshots.push({ id: docId, subjectId: DEV_SPACE_SUBJECT, snapshotId, timeSlice: 'present', status: 'observed', continuesFrom, rootRef, sourcePath: `ontology/${docPath}`, label, evidenceAt, ...copies() })
  for (const item of occurrences) next.occurrences.push({ ...item, snapshotDocId: docId, snapshotId, subjectId: DEV_SPACE_SUBJECT, timeSlice: 'present', status: 'observed' })
  referenceEdges.forEach((edge, index) => next.referenceEdges.push({ id: `${docId}:reference:${index}:${edge.sourceRef}:${edge.relation}:${edge.targetRef}`, ...edge, declaredBy: docId }))
  if (previous) {
    // Each past says which moment it is, so that no two carry the same name.
    const past = text => text.replace(/^현재(?= 상태 스냅샷)/, '과거').replace(/ · 현재$/, () => `${previous.evidenceAt ? ` (${timeOf(previous.evidenceAt)})` : ''} · 과거`)
    const doc = next.nodes.find(item => item.id === previous.id), snapshot = next.snapshots.find(item => item.snapshotId === previous.snapshotId)
    Object.assign(snapshot, { timeSlice: 'past', status: 'superseded', label: past(snapshot.label) })
    Object.assign(doc, { timeSlice: 'past', snapshotStatus: 'superseded', label: past(doc.label), body: doc.body.replace(`# ${doc.label}`, () => `# ${past(doc.label)}`) })
    for (const item of next.occurrences) if (item.snapshotId === previous.snapshotId) Object.assign(item, { timeSlice: 'past', status: 'superseded' })
    for (const plan of next.snapshots) if (plan.timeSlice === 'future' && plan.status === 'planned' && plan.continuesFrom === previous.snapshotId) {
      plan.continuesFrom = snapshotId
      next.nodes.find(item => item.id === plan.id).continuesFrom = snapshotId
    }
  }
  forgetOldest(next)
  return { graph: next, subjectId: DEV_SPACE_SUBJECT, snapshotId }
}

// Every present it measured becomes a past the window loads and every write checks. The oldest of them leaves; one that anything else names stays, and what was there before is never touched.
function forgetOldest(graph) {
  const mine = item => item.subjectId === DEV_SPACE_SUBJECT && item.occurrences.some(part => part.key)
  const pasts = graph.snapshots.filter(item => item.timeSlice === 'past' && mine(item))
  for (const old of pasts.slice(0, Math.max(0, pasts.length - KEPT_PASTS))) {
    const followers = graph.snapshots.filter(item => item.continuesFrom === old.snapshotId), [after] = followers
    if (followers.length !== 1 || !mine(after)) continue
    const own = new Set([old.id, after.id]), refs = new Set(old.occurrences.map(part => part.refId))
    const others = JSON.stringify([graph.nodes.filter(item => !own.has(item.id)), graph.edges, graph.snapshots.filter(item => !own.has(item.id)), graph.occurrences.filter(item => !own.has(item.snapshotDocId)),
      graph.referenceEdges.filter(item => !own.has(item.declaredBy)), (graph.membrainLog ?? []).filter(row => !row?.revertedAt)])
    if ([old.id, old.snapshotId, ...refs].some(id => others.includes(JSON.stringify(id)))) continue
    const older = new Map(old.referenceEdges.filter(edge => !refs.has(edge.sourceRef)).map(edge => [edge.targetRef, edge]))
    const joined = edge => {
      if (!refs.has(edge.sourceRef)) return [edge]
      const from = older.get(edge.sourceRef)
      if (!from) return []
      const next = { ...edge, sourceRef: from.sourceRef, relation: edge.relation === 'continues_as' ? from.relation : edge.relation }
      return [edge.id ? { ...next, id: `${after.id}:reference:${next.sourceRef}:${next.relation}:${next.targetRef}` } : next]
    }
    for (const item of [after, graph.nodes.find(node => node.id === after.id)]) Object.assign(item, { continuesFrom: old.continuesFrom, referenceEdges: item.referenceEdges.flatMap(joined) })
    graph.referenceEdges = graph.referenceEdges.filter(edge => edge.declaredBy !== old.id).flatMap(edge => (edge.declaredBy === after.id ? joined(edge) : [edge]))
    graph.occurrences = graph.occurrences.filter(item => item.snapshotId !== old.snapshotId)
    graph.snapshots = graph.snapshots.filter(item => item !== old)
    graph.nodes = graph.nodes.filter(item => item.id !== old.id)
  }
}

// The app may be writing right now. A hook does not wait for it: what is not written this time is written after the next measuring.
function isBusy(file) {
  const db = new DatabaseSync(file)
  try { db.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE; ROLLBACK'); return false } catch { return true } finally { db.close() }
}

const lastOf = log => (log ?? []).findLast(row => row?.provenance?.by === BY && row.revertedBy?.by !== BY)
// A person took this back. It stays away until a state is really another one: a new commit, or a value that cannot be read, says nothing against them.
const takenBack = (mine, parts) => Boolean(mine?.revertedAt) && nothingNew(mine.added.filter(item => item.collection === 'occurrences').map(item => item.record), parts.map((part, index) => ({ ...PARTS[index], ...part })), true)

/** What to write in the ontology it is given. before: the graph before this measurer's own last change was taken back, once the store has done so. */
function planPresent(graph, parts, at, before) {
  const mine = lastOf(graph.membrainLog)
  if (takenBack(mine, parts)) return null
  const next = nextGraph(graph, parts, at, before && before.occurrences.filter(item => item.snapshotId === presentIn(before.snapshots)?.snapshotId))
  if (!next) return null
  // Several changes in an hour are one snapshot: the last one is taken back and written again with what is there now.
  const { firstAt = null } = (before ? lastOf(before.membrainLog) : mine && !mine.revertedAt && mine.snapshotId === presentIn(graph.snapshots)?.snapshotId ? mine : null)?.provenance ?? {}
  const fold = at - Date.parse(firstAt) < HOUR
  // The same source as the background upkeep: the window then keeps these apart from the person's own newest change, which stays the one to take back.
  return { ...next, provenance: { source: UPKEEP_SOURCE, firstAt: fold ? firstAt : new Date(at).toISOString() }, ...(fold && !before ? { fold: mine.changeId } : {}) }
}

async function recordPresent({ file }, parts, at) {
  if (isBusy(file)) return false
  const { OntologyStore } = await import('./egdesk-ontology-store.mjs')
  const store = new OntologyStore({ dbPath: file })
  try { return store.applyMeasuredPresent({ by: BY, plan: (graph, before) => planPresent(graph, parts, at, before) }).changed > 0 } finally { store.close() }
}

// ---- Reading it ----

function changesOf(snapshots) {
  const byId = new Map(snapshots.map(item => [item.snapshotId, item])), chain = [], changes = []
  for (let item = presentIn(snapshots); item && chain.length < 12; item = byId.get(item.continuesFrom)) chain.push(item)
  for (const { key, label } of PARTS) {
    const seen = chain.map(item => item.occurrences.find(part => part.key === key)).filter(Boolean)
    seen.forEach((part, index) => {
      const old = seen[index + 1], put = (at, from, to) => at && to && changes.push({ at, key, label, from, to })
      const version = !old || !sameVersion(old, part), state = part.state !== UNKNOWN && (!old || !sameState(old, part))
      // A new version and a new state are two things, each with its own time: a screen installed on one day may have been closed on another.
      if (version && state && part.versionFrom === part.stateFrom) return put(part.stateFrom, old && [versionText(old), stateText(old)].filter(Boolean).join(', '), [versionText(part), stateText(part)].filter(Boolean).join(', '))
      if (version) put(part.versionFrom, old && versionText(old), versionText(part))
      if (state) put(part.stateFrom, old && stateText(old), stateText(part))
    })
  }
  return changes.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, 12)
}

function planSaidAt(snapshot, log) {
  if (snapshot.evidenceAt) return snapshot.evidenceAt
  const updated = (log ?? []).findLast(row => !row?.revertedAt && row?.provenance?.by !== BY && (
    row.added?.some(added => added.collection === 'snapshots' && added.key === snapshot.snapshotId) ||
    row.changes?.some(change => change.collection === 'snapshots' && change.key === snapshot.snapshotId &&
      Object.keys(change.after ?? {}).some(field => field !== 'continuesFrom'))
  ))
  return updated?.at ?? null
}

function plansOf({ snapshots, log }) {
  return snapshots.filter(item => item.timeSlice === 'future' && item.status === 'planned').map(item => {
    const root = item.occurrences.find(part => part.parentRef == null)
    return { label: root?.label ?? item.label, parts: item.occurrences.filter(part => part !== root).map(part => part.label), saidAt: planSaidAt(item, log) }
  })
}

const PLAN_BY = 'dev_space_plan'
const PLAN_LABEL_FORBIDDEN = /[\p{C}<>{}]/u
const PLAN_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,48}$/i

function readFullGraphReadOnly(file) {
  const wal = fs.lstatSync(`${file}-wal`, { throwIfNoEntry: false })
  const db = new DatabaseSync(wal?.size ? file : new URL(`${pathToFileURL(file).href}?immutable=1`), { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200; BEGIN')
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

function findDevSpacePlan(graph, snapshotId = null) {
  const plans = (graph?.snapshots ?? []).filter(item =>
    item.subjectId === DEV_SPACE_SUBJECT && item.timeSlice === 'future' && item.status === 'planned' && !isProhibitedRecord(item)
  )
  if (snapshotId) return plans.find(item => item.snapshotId === snapshotId) ?? null
  return plans.find(item => item.snapshotId === `${DEV_SPACE_SUBJECT}@future-v1`) ?? plans[0] ?? null
}

function summarizePlan(graph, snapshot) {
  if (!snapshot) return null
  const doc = (graph.nodes ?? []).find(node => node.id === snapshot.id)
  if (!doc || isProhibitedRecord(doc) || doc.capability || doc.capabilitySubject) return null
  const root = snapshot.occurrences.find(part => part.parentRef == null)
  return {
    snapshotId: snapshot.snapshotId,
    documentId: snapshot.id,
    subjectId: DEV_SPACE_SUBJECT,
    timeSlice: 'future',
    status: 'planned',
    continuesFrom: snapshot.continuesFrom ?? null,
    label: snapshot.label,
    rootRef: snapshot.rootRef,
    rootLabel: root?.label ?? snapshot.label,
    body: typeof doc.body === 'string' ? doc.body : '',
    saidAt: planSaidAt(snapshot, graph.membrainLog),
    parts: snapshot.occurrences.filter(part => part.parentRef != null).map(({ refId, conceptId, parentRef, relation, layer, label }) => ({
      refId, conceptId, parentRef, relation, layer, label,
    })),
  }
}

function cleanPlanLabel(value, field) {
  if (typeof value !== 'string') throw Object.assign(new Error(`${field} must be a non-empty string`), { code: 'INVALID_PLAN_UPDATE' })
  const text = value.normalize('NFC').trim()
  if (!text || text.length > 160 || PLAN_LABEL_FORBIDDEN.test(text)) {
    throw Object.assign(new Error(`${field} contains invalid characters or exceeds 160 chars`), { code: 'INVALID_PLAN_UPDATE' })
  }
  return text
}

/** Reads the active planned future snapshot (e.g. egdesk-dev-space@future-v1) strictly read-only. Returns null when unavailable. */
export function readDevSpacePlan({ env = process.env, dbPath = null, snapshotId = null } = {}) {
  try {
    const file = dbPath ?? appStore(env)?.file
    if (!file || !fs.existsSync(file)) return null
    const loaded = readFullGraphReadOnly(file)
    if (!loaded?.graph) return null
    return summarizePlan(loaded.graph, findDevSpacePlan(loaded.graph, snapshotId))
  } catch { return null }
}

function buildUpdatedFuturePlan(graph, { snapshotId = null, label, rootLabel, parts, body } = {}) {
  const target = findDevSpacePlan(graph, snapshotId)
  if (!target) throw Object.assign(new Error('Active planned egdesk-dev-space snapshot not found'), { code: 'DEV_SPACE_PLAN_NOT_FOUND' })
  const doc = graph.nodes.find(node => node.id === target.id)
  if (!doc || isProhibitedRecord(doc) || doc.capability || doc.capabilitySubject) {
    throw Object.assign(new Error('Target planned snapshot cannot be updated'), { code: 'DEV_SPACE_PLAN_UNAVAILABLE' })
  }
  const told = new Set(graphForAgent(graph, null).nodes.map(node => node.id))
  const stored = new Map(graph.nodes.map(node => [node.id, node]))
  const forbidden = new Set((graph.prohibitions ?? []).map(rule => rule?.factId))
  const allowedConcept = id => typeof id === 'string' && stored.has(id) && told.has(id) && !isProhibitedRecord(stored.get(id)) && !isScoped(stored.get(id)) && !forbidden.has(id)

  const existingRoot = target.occurrences.find(item => item.refId === target.rootRef && item.parentRef == null)
  if (!existingRoot) throw Object.assign(new Error('Planned snapshot root occurrence missing'), { code: 'DEV_SPACE_PLAN_UNAVAILABLE' })

  const nextLabel = label !== undefined ? cleanPlanLabel(label, 'label') : target.label
  const nextRootLabel = rootLabel !== undefined ? cleanPlanLabel(rootLabel, 'rootLabel') : existingRoot.label
  const nextRoot = { ...existingRoot, label: nextRootLabel }

  const existingChildren = target.occurrences.filter(item => item.refId !== target.rootRef)
  let nextChildren = existingChildren.map(item => ({ ...item }))
  if (parts !== undefined) {
    if (!Array.isArray(parts) || parts.length > 24) {
      throw Object.assign(new Error('parts must be an array of at most 24 items'), { code: 'INVALID_PLAN_UPDATE' })
    }
    const existingByRef = new Map(existingChildren.map(item => [item.refId, item]))
    const takenRefs = new Set([target.rootRef])
    nextChildren = parts.map((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw Object.assign(new Error(`parts[${index}] must be an object`), { code: 'INVALID_PLAN_UPDATE' })
      }
      const prev = typeof raw.refId === 'string' ? existingByRef.get(raw.refId) : null
      const conceptId = raw.conceptId ?? prev?.conceptId
      if (!allowedConcept(conceptId)) {
        throw Object.assign(new Error(`Unknown or prohibited conceptId: ${String(conceptId)}`), { code: 'INVALID_PLAN_UPDATE' })
      }
      const partLabel = cleanPlanLabel(raw.label, `parts[${index}].label`)
      const layer = raw.layer ?? prev?.layer ?? 'virtual'
      if (layer !== 'physical' && layer !== 'virtual') {
        throw Object.assign(new Error(`parts[${index}].layer must be physical or virtual`), { code: 'INVALID_PLAN_UPDATE' })
      }
      const relation = typeof raw.relation === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(raw.relation)
        ? raw.relation : (prev?.relation ?? 'contains')
      let refId = prev?.refId
      if (!refId) {
        const baseKey = typeof raw.key === 'string' && PLAN_KEY_RE.test(raw.key)
          ? raw.key : `part_${index + 1}`
        refId = `${target.rootRef}.${baseKey}`
        for (let suffix = 2; takenRefs.has(refId); suffix += 1) refId = `${target.rootRef}.${baseKey}_${suffix}`
      }
      if (takenRefs.has(refId)) {
        throw Object.assign(new Error(`Duplicate part refId: ${refId}`), { code: 'INVALID_PLAN_UPDATE' })
      }
      takenRefs.add(refId)
      const parentRef = raw.parentRef ?? prev?.parentRef ?? target.rootRef
      const entry = prev ? { ...prev } : {}
      Object.assign(entry, { refId, conceptId, parentRef, relation, layer, label: partLabel })
      return entry
    })
    for (const child of nextChildren) {
      if (!takenRefs.has(child.parentRef)) {
        throw Object.assign(new Error(`Unknown parentRef: ${child.parentRef}`), { code: 'INVALID_PLAN_UPDATE' })
      }
    }
  }

  const nextOccurrences = [nextRoot, ...nextChildren]
  const keptRefSet = new Set(nextOccurrences.map(item => item.refId))
  const nextContinuesFrom = presentIn(graph.snapshots)?.snapshotId ?? target.continuesFrom ?? null
  const nextBody = body !== undefined
    ? (() => {
        if (typeof body !== 'string' || !body.trim() || body.length > 16000 || body.includes('\0')) {
          throw Object.assign(new Error('body must be a non-empty string of at most 16000 chars'), { code: 'INVALID_PLAN_UPDATE' })
        }
        return body
      })()
    : `# ${nextLabel}\n\n- ${nextRootLabel}\n${nextChildren.map(item => `- ${item.label} [${item.layer}]`).join('\n')}`
  const nextSummary = nextBody.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? nextLabel

  const next = structuredClone(graph)
  const snapIdx = next.snapshots.findIndex(item => item.snapshotId === target.snapshotId)
  const docIdx = next.nodes.findIndex(item => item.id === target.id)
  const oldOwnRefs = new Set(target.occurrences.map(item => item.refId))
  const keepEdge = edge => (!oldOwnRefs.has(edge.sourceRef) || keptRefSet.has(edge.sourceRef)) &&
    (!oldOwnRefs.has(edge.targetRef) || keptRefSet.has(edge.targetRef))
  const nextRefEdges = (target.referenceEdges ?? []).filter(keepEdge)

  Object.assign(next.snapshots[snapIdx], {
    label: nextLabel,
    timeSlice: 'future',
    status: 'planned',
    continuesFrom: nextContinuesFrom,
    occurrences: structuredClone(nextOccurrences),
    referenceEdges: structuredClone(nextRefEdges),
  })
  Object.assign(next.nodes[docIdx], {
    label: nextLabel,
    summary: nextSummary,
    body: nextBody,
    timeSlice: 'future',
    snapshotStatus: 'planned',
    continuesFrom: nextContinuesFrom,
    occurrences: structuredClone(nextOccurrences),
    referenceEdges: structuredClone(nextRefEdges),
  })
  next.occurrences = [
    ...next.occurrences.filter(item => item.snapshotId !== target.snapshotId),
    ...nextOccurrences.map(item => ({
      ...item,
      snapshotDocId: target.id,
      snapshotId: target.snapshotId,
      subjectId: DEV_SPACE_SUBJECT,
      timeSlice: 'future',
      status: 'planned',
    })),
  ]
  next.referenceEdges = next.referenceEdges.filter(edge => edge.declaredBy !== target.id || keepEdge(edge))

  const diff = planSeedImport(graph, next)
  if (diff.unsupported.length || diff.dangers.length) {
    throw Object.assign(new Error(`Plan update refused: ${[...diff.unsupported, ...diff.dangers].slice(0, 3).join('; ')}`), { code: 'ONTOLOGY_CHANGE_REFUSED' })
  }
  // Never touch any past or present snapshot.
  const touchedOtherSnapshot = [...diff.changes, ...diff.added, ...diff.removed]
    .some(item => item.collection === 'snapshots' && item.key !== target.snapshotId)
  if (touchedOtherSnapshot) {
    throw Object.assign(new Error('Plan update cannot modify past or present snapshots'), { code: 'ONTOLOGY_CHANGE_REFUSED' })
  }
  return { next, target, diff, preview: summarizePlan(next, next.snapshots[snapIdx]) }
}

/**
 * Safely previews (apply=false) or updates (apply=true) the planned future snapshot
 * of egdesk-dev-space (e.g. egdesk-dev-space@future-v1) without touching past/present
 * snapshots and while preserving `timeSlice: 'future'` and `status: 'planned'`.
 */
export async function updateDevSpacePlan({
  env = process.env,
  dbPath = null,
  snapshotId = null,
  label,
  rootLabel,
  parts,
  body,
  apply = false,
  expectedGraphHash = null,
  provenance = {},
} = {}) {
  if (apply && env.EGDESK_DEV_WIKI_READONLY === 'on') {
    throw Object.assign(new Error('Read-only mode refuses plan updates'), { code: 'ONTOLOGY_READONLY' })
  }
  const file = dbPath ?? appStore(env)?.file
  if (!file || !fs.existsSync(file)) {
    throw Object.assign(new Error('Ontology database not found'), { code: 'ONTOLOGY_NOT_FOUND' })
  }
  const loaded = readFullGraphReadOnly(file)
  if (!loaded?.graph) throw Object.assign(new Error('Ontology database is not initialized'), { code: 'ONTOLOGY_NOT_INITIALIZED' })
  if (expectedGraphHash && loaded.graphHash !== expectedGraphHash) {
    throw Object.assign(new Error('The ontology changed after the preview was made'), { code: 'ONTOLOGY_CHANGED_SINCE' })
  }
  const planned = buildUpdatedFuturePlan(loaded.graph, { snapshotId, label, rootLabel, parts, body })
  const unchanged = planned.diff.counts.changed + planned.diff.counts.added + planned.diff.counts.removed === 0
  if (!apply || unchanged) {
    return {
      applied: false,
      unchanged,
      snapshotId: planned.target.snapshotId,
      graphHash: loaded.graphHash,
      counts: planned.diff.counts,
      plan: planned.preview,
    }
  }
  if (isBusy(file)) throw Object.assign(new Error('Ontology database is busy'), { code: 'ONTOLOGY_BUSY' })
  const { OntologyStore } = await import('./egdesk-ontology-store.mjs')
  const store = new OntologyStore({ dbPath: file })
  try {
    const liveGraph = store.readGraph()
    const currentHash = store.status().graphHash
    const fresh = buildUpdatedFuturePlan(liveGraph, { snapshotId, label, rootLabel, parts, body })
    const seedHash = sha256(JSON.stringify({
      snapshotId: fresh.target.snapshotId,
      label: fresh.preview.label,
      rootLabel: fresh.preview.rootLabel,
      parts: fresh.preview.parts,
      body: fresh.preview.body,
    }))
    const result = store.applySeedImport({
      seedGraph: fresh.next,
      expectedGraphHash: expectedGraphHash ?? currentHash,
      provenance: { source: PLAN_BY, by: PLAN_BY, confirmedByPerson: false, seedHash, ...provenance },
    })
    const updatedGraph = store.readGraph()
    return {
      applied: result.changed > 0,
      unchanged: result.changed === 0,
      changeId: result.changeId ?? null,
      snapshotId: fresh.target.snapshotId,
      graphHash: store.status().graphHash,
      counts: result.counts ?? { changed: 0, added: 0, removed: 0 },
      plan: summarizePlan(updatedGraph, findDevSpacePlan(updatedGraph, fresh.target.snapshotId)),
    }
  } finally {
    store.close()
  }
}

function problemsOf(parts) {
  const by = Object.fromEntries(parts.map(part => [part.key, part])), found = []
  if (by.server?.state === OFF) found.push('EG-Desk 서버가 꺼져 있어 온톨로지도 닫혀 있음')
  else if (by.ontology?.state === CLOSED) found.push(`EG-Desk 서버는 켜져 있지만 앱의 온톨로지는 ${stateText(by.ontology)}`)
  const groups = Map.groupBy([['화면', by.screen], ['서버', by.server], ['플러그인', by.hooks]].filter(([, part]) => part?.build), ([, part]) => part.build)
  if (groups.size > 1) found.push(`${[...groups.values()].map(group => group.map(([name]) => name).join('·')).join(', ')}의 판이 서로 다름`)
  return found
}

function viewOf(history, last) {
  const present = presentIn(history.snapshots)
  const parts = last?.parts ?? (present?.occurrences ?? []).filter(item => item.key).map(({ key, layer, state, version, versionAt, build, since, note }) => ({ key, label: PARTS.find(part => part.key === key)?.label ?? key, layer, state, version, versionAt, build, since, note }))
  const at = last?.at ?? present?.evidenceAt
  return { subject: DEV_SPACE_SUBJECT, measuredAt: parts.length ? isoOf(at) : null, parts, changes: changesOf(history.snapshots), plans: plansOf(history), open: problemsOf(parts), work: last?.work ?? null, trial: last?.trial ?? null, holds: history.holds ?? null }
}

/**
 * Measures when the last measuring is older than maxAgeMs, and carries a change on in the app's ontology. Never throws.
 * → { view, measured, recorded }; view is null when the app has no ontology here.
 * budgetMs 0 tells what was measured last; EGDESK_DEV_WIKI_READONLY=on or record: false writes nothing at all.
 */
export async function refreshDevSpace({ env = process.env, root = process.cwd(), now = Date.now(), maxAgeMs = 10 * 60_000, budgetMs = 1500, record = true, measure = measureDevSpace } = {}) {
  let store = null, last = null, measured = false, recorded = false, history = { snapshots: [], log: [] }
  try {
    store = appStore(env)
    if (!store) return { view: null, measured, recorded }
    const at = typeof now === 'function' ? now() : now
    last = readLast(store)
    try { history = readHistory(store.file) } catch { /* what is there now is still measured and told */ }
    // What another conversation measured a moment later is as good as now; further ahead the clock was set back.
    if (budgetMs > 0 && !(last && at - last.at <= maxAgeMs && last.at - at < 5 * 60_000)) {
      const builds = { ...last?.builds }
      const found = await measure({ env, root, profile: store.profile, deadline: Date.now() + budgetMs, builds })
      // On a busy machine the commit of a build may not be read in time. The same build was named by an earlier measuring.
      const named = part => (part.build && !part.version ? { ...part, ...pickVersion(last?.parts?.find(old => old.key === part.key && old.build === part.build)) } : part)
      last = { at, parts: partsOf(found).map(named), work: found.code?.work ?? null, trial: found.trial ?? null, builds: Object.fromEntries(Object.entries(builds).slice(-40)) }
      measured = true
      if (record && env.EGDESK_DEV_WIKI_READONLY !== 'on') {
        writeLast(store, last)
        const present = presentIn(history.snapshots), places = PARTS.map((place, index) => ({ ...place, ...last.parts[index] }))
        if (history.snapshots.length && !nothingNew(present?.occurrences ?? [], places, at - Date.parse(present?.evidenceAt) < DAY) && !takenBack(lastOf(history.log), last.parts)) {
          recorded = await recordPresent(store, last.parts, at)
          history = readHistory(store.file)
        }
      }
    }
  } catch { if (!store) return { view: null, measured, recorded } } // the store refused or cannot be read now: what was measured is still told
  return { view: viewOf(history, last), measured, recorded }
}

const ASKS_PAST = /언제|바뀌|바뀐|바꼈|달라|과거|예전|이전|지난|어제|그동안|history|chang|before|when/i
const ASKS_DAYS = /달라|어제|오늘|그동안|며칠|최근/
const ASKS_HOLDS = /(?:온톨로지|기억)(?:에는|에|엔) .{0,24}있|(?:들어|담겨|적혀|기록[돼되]어?) ?있/
const ASKS_HOW = /켜(?!져)|켤|열어|띄워|살려|시작|문제|왜 안|(?:온톨로지|서버|브리지).*(?:왜|어떻게|안 ?(?:돼|되|돌|떠|뜨|열))/
const COVERED = { 'window-dialog': 'Firefox 안내 창이 가리고 있음. 약관이나 개인정보 선택은 사용자가 직접 확인', 'initial-browser': '첫 브라우저 화면이 덮고 있음' }
const NAMED = { screen: /화면|이지데스크|앱/, server: /서버|브리지|헬퍼/, ontology: /온톨로지|기억/, source: /main|본 저장소/, hooks: /플러그인|훅|위키/ }

const REST = '- 여기 다 싣지 못한 상태는 plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki now에서 봄'
/**
 * The head and its lines within max letters. A line is never cut: one that comes as several versions, longest first, gives way to a shorter one,
 * and when a line still does not fit it is left out and the last line says where the rest is.
 */
function fitLines(max, head, lines) {
  const rows = lines.filter(Boolean).map(line => [line].flat())
  if (!rows.length) return ''
  const depth = Math.max(...rows.map(versions => versions.length)), at = level => rows.map(versions => versions[Math.min(level, versions.length - 1)])
  for (let level = 0; level < depth; level++) {
    const whole = [head, ...at(level)].join('\n')
    if (whole.length <= max) return whole
  }
  let text = head
  for (const line of at(depth - 1)) if (text.length + line.length + REST.length + 2 <= max) text += `\n${line}`
  return text === head ? '' : `${text}\n${REST}`
}

/**
 * The view as the text an AI reads at the start of its turn: what changes its next step first, each thing once, within max letters. '' when there is nothing to tell.
 * more: lines the caller knows and the ontology does not (what the person decided, which engines read this). They stand before the plans, which may be older than them.
 */
export function describeDevSpace(view, { now: at = Date.now(), max = 600, query = '', more = [] } = {}) {
  if (!view?.measuredAt && !view?.plans?.length) return ''
  const plain = text => text.replace(/\s+/g, ''), asked = plain(query), { concepts, links, products = [], subjects = [] } = view.holds ?? {}
  const fit = (head, lines) => fitLines(max, head, lines)
  const slicesOf = ({ label, slices }) => slices.map(({ slice, at: saidAt, parts }) => `- ${label} · ${slice === 'present' ? '현재' : '계획'}${saidAt ? `(${dayOf(saidAt)}에 적음)` : ''}: ${parts.join(' / ')}`)
  // Another subject called by its name is what is asked about, not the server of EG-Desk.
  const named = subjects.filter(({ label }) => plain(label).length > 2 && asked.includes(plain(label)))
  if (named.length && !/이지데스크|eg-?desk/i.test(query)) return fit('이지데스크 온톨로지에 적힌 것 (기기를 잰 값이 아님)', named.flatMap(slicesOf))

  const { screen, server, ontology, source, hooks, mac, macos } = Object.fromEntries(view.parts.map(part => [part.key, part])), work = view.work ?? {}, trial = view.trial, ahead = hooks?.ahead > 0
  const row = (name, ...words) => { const text = words.filter(Boolean).join(', '); return text && `- ${name}: ${text}` }
  const screenState = screen?.state === ON && screen.since ? `${timeOf(screen.since)}부터 ${ON}` : screen?.state === OFF && screen.stoppedAt ? `${timeOf(screen.stoppedAt)}에 꺼짐` : screen?.state
  const now = view.measuredAt ? [
    ...view.open.map(text => `- ${text}`),
    ASKS_HOW.test(query) && ontology?.state === CLOSED && ontology.note !== LENT && `- 온톨로지를 여는 법: ${server.state === OFF ? '' : '지금 서버를 끄고 '}EGDESK_FIREFOX_PROFILE에 EG-Desk 화면의 Firefox 프로필 폴더를 넣어 ${APP}/scripts/run-codex-bridge.sh를 켬`,
    screen && row('화면', versionText(screen), screen.installedAt && `${timeOf(screen.installedAt)}에 설치`, screenState),
    work.screens > 0 && `- 고친 화면은 아직 설치되지 않음: 설치된 판 뒤로 화면 코드 커밋 ${work.screens}개가 ${work.branch ?? '플러그인 판'}에 있고${ahead ? ' main에도 안 합쳐짐' : ' main에는 합쳐짐'}`,
    server && server.state !== OFF && row('서버', versionText(server), server.since ? `${timeOf(server.since)}부터 ${ON}` : server.state, server.screens ? `연결된 화면 ${server.screens}개` : '', ontology?.state === OPEN ? '온톨로지를 읽고 쓸 수 있음' : ontology?.state !== CLOSED && `온톨로지 ${ontology?.state}`),
    trial?.state && row('이 컴퓨터의 전용 책상(T3 연결은 egdesk-project에서 확인)', trial.state === ON && trial.screens === 0 ? '서버만 켜져 있고 창은 닫혀 있음' : trial.state, COVERED[trial.covered]),
    source && row('본 저장소 main', versionText(source), source.state),
    hooks && row('AI들이 쓰는 위키 플러그인', versionText(hooks), hooks.state, ahead && `main보다 커밋 ${hooks.ahead}개 앞섬`),
    mac && row('이 맥', partName(mac), partName(macos)),
  ] : []
  const about = item => (NAMED[item.key]?.test(query) ? 0 : 1)
  const changes = [...view.changes ?? []].sort((a, b) => about(a) - about(b)).slice(0, 5).map(({ at: when, label, from, to }) => `- ${timeOf(when)} ${label.replace('EG-Desk ', '')}${from ? ` 바뀜: ${from} →` : ':'} ${to}`)
  const plans = (view.plans ?? []).map(item => `- 계획${item.saidAt ? `(${dayOf(item.saidAt)}에 적음)` : ''}: ${[item.label, ...item.parts ?? []].join(' / ')}`)
  const past = ASKS_PAST.test(query), byDay = ASKS_DAYS.test(query), days = work.days ?? []
  const titled = ({ day, count, titles }, given) => `- ${day} 커밋 ${count}개${given.length ? `${given.length < count ? `, 그중 최근 ${given.length}개` : ''}: ${given.join(' / ')}` : ''}`
  const commits = byDay ? [...days.map(item => (item.titles.length ? item.titles.map((_, i, all) => titled(item, all.slice(0, all.length - i))) : titled(item, []))),
      days.some(({ count, titles }) => titles.length < count) && `- 커밋 전부: git log ${work.branch ?? hooks?.version ?? ''}`.trimEnd()]
    : days.length ? [`- 요즘 커밋: ${days.map(({ day, count }) => `${day} ${count}개`).join(', ')}${days[0].titles.length ? `. 가장 최근: ${days[0].titles[0]}` : ''}`] : []
  const holds = view.holds && ASKS_HOLDS.test(query) ? [
    `- 온톨로지에 든 것: 개념 ${concepts}개, 관계 ${links}개. 과거·현재·계획을 이어 적는 것은 EG-Desk 개발 공간${subjects.map(({ label }) => `, ${label}`).join('')}`,
    ...subjects.flatMap(slicesOf), products.length && `- 제품 개념: ${products.slice(0, 12).join(', ')}`] : []

  const old = at - Date.parse(view.measuredAt) > HOUR ? '. 그 뒤로는 다시 재지 않음' : ''
  const head = view.measuredAt ? `이지데스크 지금 상태 (${timeOf(view.measuredAt)}에 이 맥에서 잼${old})` : '이지데스크 (지금 상태는 아직 재지 않음)'
  return fit(head, [...holds, ...(byDay ? commits : []), ...(past ? changes : []), ...now, ...more, ...(byDay ? [] : commits), ...plans])
}
