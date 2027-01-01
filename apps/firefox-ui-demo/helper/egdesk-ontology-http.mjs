import { configuredBridgePort } from './egdesk-bridge-ports.mjs'
import { spawnSync } from 'node:child_process'
import { scopeSeed } from './egdesk-ontology-seed-scope.mjs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { windowLogRevert } from './egdesk-ontology-window-log.mjs'
import { lintOntologyGraph, lintOntologyStore } from './egdesk-ontology-lint.mjs' // round o (ONTOLINT, flag EGDESK_ONTOLOGY_LINT)
import { projectResourceNodesIntoOntologyGraph } from './resource-utilization.mjs'
import { appDataDirectory } from './egdesk-context-store.mjs'
import { hasSymlinkAncestorSync, isOwnedAndPrivate } from './egdesk-private-files.mjs'
import { graphForAgent, isProhibitedRecord, stripProhibitedFromGraph } from './egdesk-ontology-agent-scope.mjs'
import { redactLocalPathsInSnippet, redactSensitiveText } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'
import { inspectHookDeclaration, projectReaderEvidence, projectWikiReaderGraph, validateCapability } from './egdesk-ontology-capabilities.mjs'
import { BRIDGE_ENTRY, bridgeFolderId, computeBridgeBuildHash } from './egdesk-bridge-build.mjs'
import { isPatchedSqliteVersion } from './egdesk-sqlite-runtime.mjs'
import { enrichCodeLinks, isCodeMapAvailable, reconcileCodeLinksForFiles, resolveCodeLinkFile, resolveCodeLinkLocation } from './egdesk-ontology-codemap-sync.mjs'
import { validateFirefoxProfile } from '../scripts/validate-firefox-profile.mjs' // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VALIDATOR = path.join(HERE, '../scripts/validate-firefox-profile.mjs')
const BUILTIN_SEED = path.join(HERE, '../overlay/resources/ontology/graph.json')
const BINDING_NAME = 'egdesk-ontology-binding.json'
const SEED_NAME = 'legacy-graph.json'
const MAX_SEED_BYTES = 8 * 1024 * 1024
const HEX = /^[a-f0-9]{64}$/

// Only a launcher-validated local path is authority. No HTTP field ever selects
// a profile, a directory or a seed. Revalidate even for direct bridge starts.
function verifiedProfile(profilePath) {
  if (typeof profilePath !== 'string' || !path.isAbsolute(profilePath)) throw new Error('Firefox profile binding is unavailable')
  if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on') { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    let validated = null
    try { validated = validateFirefoxProfile(profilePath) } catch {}
    if (validated === profilePath) return profilePath
  } else {
    const result = spawnSync(process.execPath, [VALIDATOR, profilePath], { encoding: 'utf8', timeout: 10000, maxBuffer: 8192 })
    if (result.status === 0 && result.stdout.trim() === profilePath) return profilePath
  }
  // The Windows launcher has an existing, exact persistent profile authority
  // (separate from the marker-based disposable-profile validator).
  if (process.platform === 'win32') {
    const expected = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Mozilla', 'Firefox', 'Profiles', 'egdesk-windows-poc')
    const stat = fs.lstatSync(profilePath)
    if (profilePath === expected && path.resolve(profilePath) === profilePath && stat.isDirectory()
        && !stat.isSymbolicLink() && fs.realpathSync.native(profilePath) === profilePath
        && isOwnedAndPrivate(profilePath, stat)) return profilePath
  }
  throw new Error('Firefox profile binding could not be verified')
}

export function ontologyProfileId(profilePath) {
  return createHash('sha256').update('egdesk-firefox-profile-v1\0').update(profilePath).digest('hex')
}

function reuseError(code, message) {
  return Object.assign(new Error(message), { code })
}

function bridgeHealth(port, timeoutMs) {
  return new Promise((resolve, reject) => {
    let finished = false
    let response
    const finish = (error, value) => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const req = httpRequest({ hostname: '127.0.0.1', port, path: '/health', method: 'GET', headers: { Accept: 'application/json' }, agent: false }, res => {
      response = res
      if (res.statusCode !== 200) {
        res.resume()
        finish(reuseError('BRIDGE_HEALTH_UNAVAILABLE', 'Existing bridge health could not be verified'))
        return
      }
      let size = 0
      const chunks = []
      res.on('data', chunk => {
        size += chunk.length
        if (size > 256 * 1024) {
          finish(reuseError('BRIDGE_HEALTH_UNAVAILABLE', 'Existing bridge health exceeded its limit'))
          res.destroy()
        } else chunks.push(chunk)
      })
      res.on('end', () => {
        try {
          const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid health object')
          finish(null, value)
        }
        catch { finish(reuseError('BRIDGE_HEALTH_UNAVAILABLE', 'Existing bridge health is invalid')) }
      })
      res.on('error', () => finish(reuseError('BRIDGE_HEALTH_UNAVAILABLE', 'Existing bridge health could not be read')))
    })
    req.on('error', error => {
      if (error.code === 'ECONNREFUSED') finish(null, null)
      else finish(reuseError('BRIDGE_HEALTH_UNAVAILABLE', 'Existing bridge health could not be reached'))
    })
    const timer = setTimeout(() => {
      finish(reuseError('BRIDGE_HEALTH_UNAVAILABLE', 'Existing bridge health timed out'))
      response?.destroy()
      req.destroy()
    }, timeoutMs)
    req.end()
  })
}

// Read-only reuse check; no profile files, store or process is changed. A
// stopped bridge is distinct from an occupied port with unverifiable health.
export async function checkExistingOntologyBridge({ profilePath, port = configuredBridgePort(), timeoutMs = 3000, expectedBuild } = {}) {
  const profileId = ontologyProfileId(verifiedProfile(profilePath))
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) throw new TypeError('Invalid bridge probe bounds')
  const health = await bridgeHealth(port, timeoutMs)
  if (!health) return { state: 'absent' }
  if (health.ok !== true || health.port !== port || health.ontology?.profileId !== profileId) throw reuseError('BRIDGE_PROFILE_MISMATCH', 'Existing bridge profile is missing or different')
  const runtime = health.ontology?.sqlite
  const nodeMatch = typeof runtime?.nodeVersion === 'string' && runtime.nodeVersion.match(/^(\d+)\.\d+\.\d+$/)
  if (!nodeMatch || Number(nodeMatch[1]) < 24 || runtime.patched !== true || runtime.supported !== true || runtime.error !== null || !isPatchedSqliteVersion(runtime.sqliteVersion)) throw reuseError('BRIDGE_SQLITE_UNSAFE', 'Existing bridge SQLite runtime is not verified as patched')
  const expected = expectedBuild === undefined ? computeBridgeBuildHash() : expectedBuild
  if (!HEX.test(expected || '') || health.bridge?.buildHash !== expected) throw reuseError('BRIDGE_BUILD_MISMATCH', 'Existing bridge build is missing or different')
  // ready=false is allowed: the correct app can present a retryable store error.
  return { state: 'compatible' }
}

const processLine = pid => {
  const result = spawnSync('/bin/ps', ['-ww', '-o', 'uid=,ppid=,command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 })
  const match = result.status === 0 && result.stdout.match(/^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/s)
  return match ? { uid: Number(match[1]), ppid: Number(match[2]), command: match[3] } : null
}

// A bridge of this same folder and profile that still runs older code, with nothing running in it and no window on it, is ended
// the ordinary way (SIGTERM) and waited for. Anything else, or anything that cannot be read, is refused and nothing is stopped.
export async function stopIdleOutdatedBridge({ profilePath, port = configuredBridgePort(), timeoutMs = 3000, expectedBuild, stopMs = 45000,
  folder = path.dirname(path.dirname(BRIDGE_ENTRY)), lineOf = processLine, signal = (pid, name) => process.kill(pid, name) } = {}) {
  const profileId = ontologyProfileId(verifiedProfile(profilePath))
  const refuse = detail => { throw reuseError('BRIDGE_BUILD_MISMATCH', `Existing bridge build is missing or different and ${detail}`) }
  const read = async () => {
    const health = await bridgeHealth(port, timeoutMs)
    if (!health) return null
    const running = health.process
    if (health.ok !== true || health.port !== port || health.ontology?.profileId !== profileId) throw reuseError('BRIDGE_PROFILE_MISMATCH', 'Existing bridge profile is missing or different')
    if (!running || !Number.isInteger(running.pid) || running.pid < 2) refuse('it does not tell whether work is running')
    if (running.folderId !== bridgeFolderId(folder)) refuse('it runs from another folder')
    if (!Number.isInteger(running.work) || !Number.isInteger(running.screens)) refuse('its running work could not be read')
    if (running.work !== 0) refuse(`work is still running in it (${running.work})`)
    if (running.screens !== 0) refuse(`an EG-Desk window is still open on it (${running.screens})`)
    return running.pid
  }
  const pid = await read()
  if (pid === null) return { state: 'absent' }
  const entry = path.join(fs.realpathSync(folder), 'helper', path.basename(BRIDGE_ENTRY))
  const own = lineOf(pid)
  if (!own || own.uid !== process.getuid?.() || !(own.command.endsWith(` ${entry}`) || own.command.endsWith(` ${path.join(folder, 'helper', path.basename(BRIDGE_ENTRY))}`))) refuse('its process could not be confirmed')
  const parent = own.ppid > 1 ? lineOf(own.ppid) : null
  const supervisor = parent && /run-codex-bridge\.sh(?:\s|$)/.test(parent.command) ? own.ppid : null
  const again = await read() // work or a window may have arrived while the process was looked up
  if (again === null) return { state: 'absent' }
  if (again !== pid) refuse('it changed while it was being checked')
  signal(pid, 'SIGTERM')
  const end = Date.now() + stopMs
  const gone = id => { const line = lineOf(id); return !line || !(id === pid ? line.command === own.command : line.command === parent.command) }
  while (Date.now() < end) {
    if (gone(pid) && (!supervisor || gone(supervisor)) && await bridgeHealth(port, timeoutMs).then(health => health === null, () => false)) return { state: 'absent' }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw reuseError('BRIDGE_STOP_TIMEOUT', 'Existing bridge was asked to stop and has not ended yet')
}

function privateDirectory(directory) {
  if (typeof directory !== 'string' || !directory || directory.includes('\0') || !path.isAbsolute(directory)) throw new Error('Ontology directory is not private')
  const cleanDir = path.resolve(directory)
  if (hasSymlinkAncestorSync(cleanDir)) throw new Error('Ontology directory is not private')
  let existing = null
  try { existing = fs.lstatSync(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) throw new Error('Ontology directory is not private')
  if (!existing) fs.mkdirSync(cleanDir, { recursive: true, mode: 0o700 })
  const stat = fs.lstatSync(cleanDir)
  const canonical = fs.realpathSync.native(cleanDir)
  if (!stat.isDirectory() || stat.isSymbolicLink() || !isOwnedAndPrivate(canonical, stat)) throw new Error('Ontology directory is not private')
  return canonical
}

function privateFile(filename, maxBytes) {
  const stat = fs.lstatSync(filename)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxBytes || !isOwnedAndPrivate(filename, stat, 0o077)) throw new Error('Ontology binding or baseline is not private')
  return fs.readFileSync(filename)
}

// A temp file is published create-only: concurrent launchers cannot replace
// the first baseline or token, and a failed write never becomes the baseline.
function createOnce(filename, bytes) {
  const temp = path.join(path.dirname(filename), `.ontology-${randomBytes(16).toString('hex')}.tmp`)
  let descriptor
  try {
    descriptor = fs.openSync(temp, 'wx', 0o600)
    if (process.platform === 'win32') {
      // Windows ignores POSIX mode bits. Set an explicit private DACL while
      // the new file is still empty, before writing a profile token or seed.
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const script = "$ErrorActionPreference='Stop';$p=$env:EGDESK_ONTOLOGY_ACL_FILE;$a=Get-Acl -LiteralPath $p;$u=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a.SetAccessRuleProtection($true,$false);$a.SetOwner($u);foreach($s in @($u.Value,'S-1-5-18','S-1-5-32-544')){$r=[Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($s),[Security.AccessControl.FileSystemRights]::FullControl,[Security.AccessControl.AccessControlType]::Allow);$a.AddAccessRule($r)};Set-Acl -LiteralPath $p -AclObject $a"
      const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, timeout: 10000, env: { ...process.env, EGDESK_ONTOLOGY_ACL_FILE: temp },
      })
      if (result.status !== 0 || !isOwnedAndPrivate(temp, fs.lstatSync(temp), 0o077)) throw new Error('Private ontology file permissions unavailable')
    }
    fs.writeFileSync(descriptor, bytes)
    fs.fsyncSync(descriptor)
    fs.closeSync(descriptor)
    descriptor = undefined
    try { fs.linkSync(temp, filename) } catch (error) { if (error.code !== 'EEXIST') throw error }
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor)
    try { fs.unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function profileDataDirectory(dataDir, profileId) {
  if (typeof dataDir !== 'string' || !dataDir || dataDir.includes('\0') || !path.isAbsolute(dataDir) || !HEX.test(profileId)) throw new Error('Invalid ontology data binding')
  let directory = privateDirectory(dataDir)
  for (const component of ['ontology', 'profiles', profileId]) directory = privateDirectory(path.join(directory, component))
  return directory
}

function bindingFilename(profilePath) {
  return path.join(profilePath, 'chrome', 'resources', BINDING_NAME)
}

function parseBinding(profilePath, bytes) {
  const binding = JSON.parse(bytes.toString('utf8'))
  if (!binding || binding.version !== 1 || binding.profileId !== ontologyProfileId(profilePath) || !HEX.test(binding.token || '') || Object.keys(binding).sort().join(',') !== 'profileId,token,version') throw new Error('Firefox ontology binding is invalid')
  return Object.freeze({ profileId: binding.profileId, token: binding.token })
}

export function readOntologyProfileBinding(profilePath) {
  const verified = verifiedProfile(profilePath)
  return parseBinding(verified, privateFile(bindingFilename(verified), 4096))
}

// Called by the launcher BEFORE it installs overlay resources. Preserve the
// actual profile's existing graph first; the bundled seed is used only for a
// newly created profile without one. Neither source is deleted or edited here.
export function prepareOntologyProfileBinding({ profilePath, dataDir = appDataDirectory() }) {
  const verified = verifiedProfile(profilePath)
  const profileId = ontologyProfileId(verified)
  const directory = profileDataDirectory(dataDir, profileId)
  const baseline = path.join(directory, SEED_NAME)
  if (!fs.existsSync(baseline)) {
    const existing = path.join(verified, 'chrome', 'resources', 'ontology', 'graph.json')
    const source = fs.existsSync(existing) ? existing : BUILTIN_SEED
    const stat = fs.lstatSync(source)
    const real = fs.realpathSync.native(source)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_SEED_BYTES || (source === existing && !real.startsWith(`${verified}${path.sep}`))) throw new Error('Ontology baseline cannot be preserved')
    createOnce(baseline, fs.readFileSync(source))
  }
  privateFile(baseline, MAX_SEED_BYTES)
  const chrome = privateDirectory(path.join(verified, 'chrome'))
  const resources = privateDirectory(path.join(chrome, 'resources'))
  const marker = path.join(resources, BINDING_NAME)
  if (!fs.existsSync(marker)) createOnce(marker, Buffer.from(JSON.stringify({ version: 1, profileId, token: randomBytes(32).toString('hex') })))
  return parseBinding(verified, privateFile(marker, 4096))
}

export function ontologyStoragePaths({ dataDir, profileId }) {
  const directory = profileDataDirectory(dataDir, profileId)
  return { baselinePath: path.join(directory, SEED_NAME), dbPath: path.join(directory, 'ontology.sqlite') }
}

// Called only before the first import. An initialized DB does not depend on a
// seed continuing to exist, and a changed seed cannot overwrite that DB.
export function verifyOntologyBaseline(baselinePath) {
  privateFile(baselinePath, MAX_SEED_BYTES)
}

export function openBoundOntologyStore({ binding, dataDir, openStore, seedScope = 'full' }) {
  if (!binding || !HEX.test(binding.profileId || '') || typeof openStore !== 'function') throw new Error('Ontology store binding unavailable')
  const { dbPath, baselinePath } = ontologyStoragePaths({ dataDir, profileId: binding.profileId })
  let opened = null
  try {
    const fastBoot = process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on' // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    opened = fastBoot ? openStore({ dbPath, fastOpen: true }) : openStore({ dbPath }) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    const initialized = fastBoot && typeof opened.isInitialized === 'function' ? opened.isInitialized() : opened.status().initialized // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    if (!initialized) {
      verifyOntologyBaseline(baselinePath)
      // A deployed graph may not correspond to the current repository's
      // Markdown. Preserve its exact bytes without claiming any match.
      const rawGraphJson = privateFile(baselinePath, MAX_SEED_BYTES)
      const graph = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawGraphJson).replace(/^\uFEFF/, ''))
      // Round l (L100): 'system' leaves the work subjects out of the FIRST import only; any other value is the unchanged whole seed.
      const seed = seedScope === 'system' ? scopeSeed({ graph, rawGraphJson, sourceDocuments: [] }, 'system') : { graph, rawGraphJson, sourceDocuments: [] }
      opened.importGraph(seed.graph, { rawGraphJson: seed.rawGraphJson, sourceDocuments: seed.sourceDocuments, sourceLabel: seedScope === 'system' ? 'legacy-graph-baseline:system-scope' : 'legacy-graph-baseline' })
    }
    const integrity = fastBoot && typeof opened.quickIntegrity === 'function' ? opened.quickIntegrity() : opened.integrity() // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    if (!integrity.ok) throw new Error('Ontology integrity check failed')
    return opened
  } catch (error) {
    try { opened?.close() } catch {}
    throw error
  }
}

function runtimeHealth(runtime) {
  return {
    nodeVersion: typeof runtime?.nodeVersion === 'string' ? runtime.nodeVersion : null,
    sqliteVersion: typeof runtime?.sqliteVersion === 'string' ? runtime.sqliteVersion : null,
    patched: runtime?.patched === true,
    supported: runtime?.supported === true,
    error: runtime?.error ? 'SQLite runtime probe failed' : null,
  }
}

const HEALTH_KEYS = new Set(['initialized', 'schemaVersion', 'graphSchemaVersion', 'sourceHash', 'graphHash', 'rawGraphHash', 'importedAt', 'sourceDocumentCount', 'counts', 'nodes', 'edges', 'snapshots', 'occurrences', 'referenceEdges', 'import'])
function publicSummary(value, depth = 0) {
  if (depth > 3) return null
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return /^[A-Za-z0-9_.:+-]{1,128}$/.test(value) ? value : null
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return Object.fromEntries(Object.entries(value).filter(([key]) => HEALTH_KEYS.has(key)).map(([key, item]) => [key, publicSummary(item, depth + 1)]))
}

// EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN
const ontologyHealthCache = new WeakMap()
// EGDESK_PERF_FAST_BRIDGE_BOOT-END

export async function ontologyHealth({ binding, store, runtime }) {
  let detail = null
  let ready = Boolean(binding && store)
  if (ready) {
    try {
      const cacheKey = process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on' && typeof store?.healthCacheKey === 'function' ? store.healthCacheKey() : null // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
      const cached = cacheKey ? ontologyHealthCache.get(store) : null // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
      if (cached && cached.key === cacheKey) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
        ready = cached.ready
        detail = cached.detail ? structuredClone(cached.detail) : null
      } else {
        const status = await store.status()
        detail = publicSummary(status)
        const integrity = await store.integrity()
        ready = detail?.initialized === true && integrity?.ok === true
        detail = { ...detail, sourceMode: status?.initialized ? (status.sourceDocumentCount > 0 ? 'graph-and-archived-documents' : 'graph-only') : null, integrity: { ok: integrity?.ok === true } }
        if (cacheKey) ontologyHealthCache.set(store, { key: cacheKey, ready, detail: structuredClone(detail) }) // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
      }
    }
    catch { ready = false }
  }
  return { profileId: binding?.profileId || null, ready, sqlite: runtimeHealth(runtime), baseline: detail }
}

function tokenMatches(actual, expected) {
  return typeof actual === 'string' && HEX.test(actual) && typeof expected === 'string' && HEX.test(expected)
    && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'))
}

const windowLogOn = flag => { try { return (typeof flag === 'function' ? flag() : flag) === true } catch { return false } }

// Per-question evidence belongs exclusively to the owner's local snapshot.
// Keep both HTTP sources independent of the command's private projection.
const privateReaderFields = ['readerPromptTrace', 'readerConversation', 'readerConversationTrace']
const storedReaderFields = [...privateReaderFields, 'productAccess', 'wikiReaderAvailable', 'readerActivity',
  'readerCoverage', 'readerDecisionRoute', 'readerPreToolEntry', 'readerNeedsRecheck']

// Product navigation is narrower than the owner's map. Only IDs cross this
// boundary, never a second copy of a title, a fact, an excerpt or a path.
export function productMapAccess(graph, checked) {
  if (!checked?.nodes || !checked?.edges || !graph || graph.wikiWorkspaces != null || graph.readerOnly) return null
  const publicRow = row => row && !row.private && !row.hidden && !row.secret && !row.redacted &&
    !isProhibitedRecord(row) && row.scope == null && row.ownerAgentId == null && row.agentProfileId == null &&
    row.wikiWorkspace == null && row.workspace == null && row.workspaceId == null && row.provenance == null
  const safeText = text => typeof text === 'string' && redactSensitiveText(text) === text && redactLocalPathsInSnippet(text) === text
  const view = graphForAgent(graph, null)
  const excluded = new Set(['fact', 'agent_note', 'place', 'composite_snapshot', 'source_statement'])
  const known = new Set()
  const candidates = (view.nodes || []).filter(n => publicRow(n) && checked.nodes.has(n.id) &&
    typeof n.path === 'string' && n.path.startsWith('ontology/') && !excluded.has(n.type) && !n.snapshotId && !n.capability &&
    !/^capability[.-]/.test(n.id) && safeText(n.id) && safeText(n.label))
  for (const n of candidates) known.add(n.id)
  // A public-looking item linked to a hidden record is not a public concept.
  const visible = row => [row.about, row.aboutConceptId, row.partId, row.targetId, row.subjectId,
    row.conceptId, row.declaredBy].every(id => id == null || known.has(id))
  for (let n = -1; n !== known.size;) {
    n = known.size
    for (const row of candidates) if (!visible(row)) known.delete(row.id)
  }
  if (!known.size) return null
  const edges = (view.edges || []).filter(edge => publicRow(edge) && checked.edges.has(edge.id) &&
    known.has(edge.source) && known.has(edge.target) && visible(edge) && !edge.snapshotId &&
    typeof edge.relation === 'string' && /^[a-z][a-z0-9_-]{0,63}$/u.test(edge.relation))
  return { nodes: [...known], edges: edges.map(e => e.id) }
}

function withoutReaderFields(view, fields) {
  if (!fields.some(key => Object.hasOwn(view, key))) return view
  return Object.fromEntries(Object.keys(view).filter(key => !fields.includes(key)).map(key => [key, view[key]]))
}

// A missing or closed development source cannot take down the app graph.
// Discovery only asks whether there is a view. The reader's own route can
// also say that a lock, not a closed store, kept it from answering.
function readWikiView(wikiReader, { discovery = false } = {}) {
  try {
    const view = discovery ? wikiReader({ includeActivity: false }) : wikiReader()
    return { view: view?.readerOnly === true && view.mapV2 === true && view.schemaVersion === 3
      ? withoutReaderFields(view, privateReaderFields) : null }
  } catch (error) { return { view: null, busy: error?.code === 'ONTOLOGY_STORE_BUSY' } }
}

const VPC_SOURCE_ID_RE = /^vpc:[a-z0-9][a-z0-9_-]{1,47}$/
const MAX_VPC_SOURCES = 200
const VPC_SOURCE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f]/g
const VPC_SOURCE_PATH_RE = /(?:file:\/\/\/[^\s"'`<>|),;]+|(?<![A-Za-z0-9._:/-])\/(?:private\/(?:tmp|var)|Users|home|tmp|var|etc|opt|Library)\/[^\s"'`<>|),;]+|(?<![A-Za-z0-9._:/-])[A-Za-z]:\\[^\s"'`<>|),;]+)/gi

function sanitizeVpcSourceText(raw, maxLen) {
  if (typeof raw !== 'string') return null
  const clean = raw
    .toWellFormed()
    .replace(VPC_SOURCE_PATH_RE, '[local-path]')
    .replace(VPC_SOURCE_CTRL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return null
  return clean.length <= maxLen ? clean : clean.slice(0, maxLen)
}

async function resolveGraphVpcSources(graph, resolveVpcSource) {
  if (typeof resolveVpcSource !== 'function' || !Array.isArray(graph?.membrainLog) || graph.membrainLog.length === 0) {
    return null
  }
  const unique = new Map()
  for (const entry of graph.membrainLog) {
    const prov = entry?.provenance
    const originHost = typeof prov?.originHost === 'string' ? prov.originHost.trim() : ''
    if (!originHost || !originHost.startsWith('vpc:') || !VPC_SOURCE_ID_RE.test(originHost)) continue
    const resourceHost = typeof prov.resourceHost === 'string' && prov.resourceHost.trim() ? prov.resourceHost.trim() : null
    const transcriptRef = prov.transcriptRef !== undefined ? prov.transcriptRef : null
    if (!unique.has(originHost)) {
      if (unique.size >= MAX_VPC_SOURCES) continue
      unique.set(originHost, { originHost, resourceHost, transcriptRef })
    } else {
      const prev = unique.get(originHost)
      if (!prev.resourceHost && resourceHost) prev.resourceHost = resourceHost
      if (prev.transcriptRef === null && transcriptRef !== null) prev.transcriptRef = transcriptRef
    }
  }
  if (unique.size === 0) return null

  const vpcSources = {}
  let count = 0
  for (const { originHost, resourceHost, transcriptRef } of unique.values()) {
    let resolved
    try {
      resolved = await resolveVpcSource({ originHost, resourceHost, transcriptRef })
    } catch {
      continue
    }
    if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) continue
    const status = sanitizeVpcSourceText(resolved.status, 48)
      || (resolved.available === false ? 'purged' : 'active')
    const projected = {
      originHost,
      resourceHost: sanitizeVpcSourceText(resolved.resourceHost, 96) || sanitizeVpcSourceText(resourceHost, 96),
      status,
      notice: sanitizeVpcSourceText(resolved.notice, 240),
      label: sanitizeVpcSourceText(resolved.label, 120),
      purgedAt: Number.isSafeInteger(resolved.purgedAt) && resolved.purgedAt >= 0
        ? resolved.purgedAt
        : (Number.isSafeInteger(resolved.transcriptsPurgedAt) && resolved.transcriptsPurgedAt >= 0 ? resolved.transcriptsPurgedAt : null),
      archivedAt: Number.isSafeInteger(resolved.archivedAt) && resolved.archivedAt >= 0
        ? resolved.archivedAt
        : null,
    }
    Object.defineProperty(vpcSources, originHost, {
      value: projected,
      enumerable: true,
      writable: true,
      configurable: true,
    })
    count += 1
  }
  return count > 0 ? vpcSources : null
}

async function handleMembrainRoute(req, url, membrain, send) {
  try {
    const route = url.pathname.slice('/ontology/transitions/'.length)
    if (req.method === 'GET' && route.startsWith('jobs/') && !url.search) {
      const job = membrain.job(route.slice(5))
      return job ? send(200, job) : send(404, { code: 'ONTOLOGY_JOB_NOT_FOUND', error: 'Unknown job' })
    }
    if (req.method === 'GET' && route === 'receipts' && typeof membrain.receipts === 'function' && /^\?conversationId=[^&]*$/.test(url.search)) {
      // Flag EGDESK_MEMBRAIN_AUTO: the automatic records of one conversation; without the flag membrain.receipts() is null and this is an unknown route as before
      const found = await membrain.receipts({ conversationId: url.searchParams.get('conversationId') })
      if (found) return send(200, found)
    }
    if (req.method === 'POST' && route === 'keep' && !url.search && membrain.unsureOn?.()) {
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
      const result = await membrain.keep({ token: body?.token })
      return result ? send(200, result) : send(404, { code: 'ONTOLOGY_KEEP_NOT_FOUND', error: 'Unknown or expired offer' })
    }
    if (req.method !== 'POST' || url.search || !['propose', 'confirm', 'revert'].includes(route)) return send(404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' })
    const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
    const turn = body?.turn && typeof body.turn === 'object' ? body.turn : {}
    const result = route === 'propose' ? await membrain.propose({ message: body?.message, turn })
      : route === 'confirm' ? membrain.confirm({ proposalId: body?.proposalId, turn, ...(body?.scope === 'common' ? { scope: 'common' } : {}) })
        : await membrain.revert({ changeId: body?.changeId })
    return send(result.status === 'running' ? 202 : 200, result)
  } catch { return send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
}

// Memory upkeep (flag EGDESK_MEMORY_UPKEEP; absent flag: no such route). What could not be put right, what was changed or put away in the background, and bringing one of those back.
async function handleUpkeepRoute(req, url, upkeep, send, windowLog = false) {
  const route = url.pathname.slice('/ontology/upkeep/'.length), dismissed = /^notices\/([A-Za-z0-9-]{1,80})\/dismiss$/.exec(route)
  try {
    if (!url.search && req.method === 'GET' && route === 'notices') return send(200, { status: 'ok', notices: upkeep.notices() })
    if (!url.search && req.method === 'GET' && route === 'history') return send(200, { status: 'ok', ...upkeep.history({ forPeople: true, windowLog }) })
    if (!url.search && req.method === 'GET' && route === 'status') return send(200, { status: 'ok', ...upkeep.status() })
    if (!url.search && req.method === 'POST' && dismissed) return upkeep.dismiss(dismissed[1]) ? send(200, { status: 'dismissed' }) : send(404, { code: 'ONTOLOGY_NOTICE_NOT_FOUND', error: 'Unknown notice' })
    if (!url.search && req.method === 'POST' && route === 'restore') {
      const body = await readJsonBody(req, { maxBytes: 4 * 1024 }), text = value => typeof value === 'string' && value.length > 0 && value.length <= 300
      if (text(body?.factId)) return send(200, upkeep.restore({ factId: body.factId }))
      if (text(body?.agentId) && text(body?.pageId)) return send(200, upkeep.restore({ agentId: body.agentId, pageId: body.pageId }))
      return send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' })
    }
  } catch (error) { return send(Number.isInteger(error?.httpStatus) ? error.httpStatus : 400, { code: error?.code || 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be done' }) }
  return send(404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' })
}

const CODE_LINK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const CODE_LINK_RESERVED_IDS = new Set(['stale', 'export', 'sync', 'for-file'])
const CODE_LINK_POST_KEYS = new Set([
  'id', 'conceptId', 'repoId', 'nodeId', 'anchor', 'filePath', 'symbolName',
  'fingerprint', 'anchorFingerprint', 'relation', 'note', 'source', 'status',
  'confirmation', 'basis', 'commitSha', 'commit', 'declaredBy', 'staleReason',
])
const CODE_LINK_STALE_KEYS = new Set(['repoId', 'filePath', 'nodeIds', 'fingerprints', 'reason'])
const CODE_LINK_SYNC_KEYS = new Set(['repoRoot', 'filePaths'])
const CODE_LINK_CONFIRM_KEYS = new Set(['basis', 'declaredBy', 'commitSha', 'commit', 'note', 'expectedUpdatedAt'])
const CODE_LINK_SAFE_ERRORS = Object.freeze({
  INVALID_CODE_LINK: [400, 'Invalid code link request'],
  INVALID_CODE_LINK_PATH: [400, 'Invalid code link path or node id'],
  INVALID_CODE_LINK_QUERY: [400, 'Invalid code link query'],
  CODE_LINK_BASIS_REQUIRED: [400, 'Confirmed code links require a basis'],
  CODE_LINK_COMMIT_REQUIRED: [400, 'Confirmed code links require a valid commitSha'],
  SECRET_POLICY_VIOLATION: [400, 'Technical secrets are not allowed in code links'],
  INVALID_JSON: [400, 'Expected a JSON object'],
  BODY_TOO_LARGE: [413, 'Request body is too large'],
  CONTENT_TYPE: [415, 'Expected application/json'],
  ONTOLOGY_CONCEPT_NOT_FOUND: [404, 'Ontology concept not found'],
  ONTOLOGY_CODE_LINK_NOT_FOUND: [404, 'Code link not found'],
  MEMORY_PROHIBITED: [409, 'Prohibited memory cannot be linked'],
  CODE_LINK_CONFLICT: [409, 'Code link conflict'],
  ONTOLOGY_NOT_INITIALIZED: [409, 'Ontology is not initialized'],
  ONTOLOGY_STORE_CLOSED: [409, 'Ontology storage is closed'],
  CODEMAP_UNAVAILABLE: [503, 'Code-map bridge is unavailable'],
  CODEMAP_SYNC_FAILED: [503, 'Code-map synchronization failed'],
})

function sendCodeLinkError(send, error) {
  const code = typeof error?.code === 'string' ? error.code : null
  const mapped = code && Object.hasOwn(CODE_LINK_SAFE_ERRORS, code) ? CODE_LINK_SAFE_ERRORS[code] : null
  if (mapped) {
    send(mapped[0], { code, error: mapped[1] })
    return
  }
  send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' })
}

function parseCodeLinksQuery(url, allowedKeys) {
  const allowed = new Set(allowedKeys)
  const out = {}
  const seen = new Set()
  for (const [key, value] of url.searchParams) {
    if (!allowed.has(key) || seen.has(key)) {
      throw Object.assign(new Error('Invalid query'), { code: 'INVALID_CODE_LINK_QUERY', httpStatus: 400 })
    }
    seen.add(key)
    if (key === 'includeStale' || key === 'enrich') {
      if (value === 'true' || value === '1') out[key] = true
      else if (value === 'false' || value === '0') out[key] = false
      else throw Object.assign(new Error(`Invalid ${key}`), { code: 'INVALID_CODE_LINK_QUERY', httpStatus: 400 })
    } else {
      if (!value || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) {
        throw Object.assign(new Error('Invalid query value'), { code: 'INVALID_CODE_LINK_QUERY', httpStatus: 400 })
      }
      out[key] = value
    }
  }
  return out
}

function assertAllowedBodyKeys(body, allowedSet) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Expected JSON object'), { code: 'INVALID_CODE_LINK', httpStatus: 400 })
  }
  for (const key of Object.keys(body)) {
    if (!allowedSet.has(key)) {
      throw Object.assign(new Error('Unknown code link field'), { code: 'INVALID_CODE_LINK', httpStatus: 400 })
    }
  }
}

function extractCodeLinkId(req, url, suffix = '') {
  const rawPath = typeof req?.url === 'string' ? req.url.split('?')[0] : url.pathname
  const prefix = '/ontology/code-links/'
  if (!rawPath.startsWith(prefix) || !rawPath.endsWith(suffix)) return null
  const rawSegment = rawPath.slice(prefix.length, rawPath.length - suffix.length)
  if (!rawSegment || rawSegment.includes('/') || rawSegment.includes('\\') || /%(?:2e|2f|5c)/i.test(rawSegment)) {
    throw Object.assign(new Error('Invalid code link id'), { code: 'INVALID_CODE_LINK', httpStatus: 400 })
  }
  let decoded
  try { decoded = decodeURIComponent(rawSegment) }
  catch { throw Object.assign(new Error('Invalid code link id'), { code: 'INVALID_CODE_LINK', httpStatus: 400 }) }
  if (CODE_LINK_RESERVED_IDS.has(decoded)) return null
  if (!CODE_LINK_ID_RE.test(decoded) || decoded.includes('..')) {
    throw Object.assign(new Error('Invalid code link id'), { code: 'INVALID_CODE_LINK', httpStatus: 400 })
  }
  return decoded
}

function resolveCodeMapHandle(codeMapBridge) {
  try { return typeof codeMapBridge === 'function' ? codeMapBridge() : codeMapBridge }
  catch { return null }
}

function resolveCodeMapRoot(codeMapRepoRoot, activeCodeMap) {
  let root = null
  try { root = typeof codeMapRepoRoot === 'function' ? codeMapRepoRoot() : codeMapRepoRoot }
  catch { root = null }
  if (typeof root === 'string' && root.trim()) return root.trim()
  try {
    const fallback = typeof activeCodeMap?.defaultRepoRoot === 'function' ? activeCodeMap.defaultRepoRoot() : null
    if (typeof fallback === 'string' && fallback.trim()) return fallback.trim()
  } catch {}
  return null
}

async function resolveCodeLinksStore(store, methodName) {
  let activeStore
  try { activeStore = typeof store === 'function' ? await store() : store }
  catch { return null }
  const methods = Array.isArray(methodName) ? methodName : [methodName]
  if (!activeStore || methods.some(name => typeof activeStore[name] !== 'function')) return null
  return activeStore
}

function validProjectId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    value === value.trim() && !/[\\/\u0000-\u001f\u007f]/.test(value)
}

async function connectedCodeProject(resolveProjectWorkspace, boardId) {
  const project = await resolveProjectWorkspace?.({ boardId })
  if (project?.source !== 'board' || project.boardId !== boardId || project.status !== 'connected' ||
      !validProjectId(project.projectId) || !validProjectId(project.rootId)) return null
  // Snapshot the binding even if the resolver reuses a mutable object.
  const { projectId, rootId, absolutePath } = project
  return { boardId, projectId, rootId, absolutePath }
}

async function sameCodeProject(resolveProjectWorkspace, project) {
  const latest = await connectedCodeProject(resolveProjectWorkspace, project.boardId)
  return latest && latest.projectId === project.projectId && latest.rootId === project.rootId &&
    latest.absolutePath === project.absolutePath
}

function fileCodeLinks(store, repoId, filePath) {
  const rows = store.listCodeLinks({ repoId, filePath, includeStale: true })
    .filter(row => row.repoId === repoId && row.filePath === filePath)
  // Only a checked, public map label may supplement a link. Never fall back
  // to a note, a declaration basis, a graph body or a reader excerpt.
  const titles = new Map()
  if (rows.length && typeof store.readGraphForMap === 'function') {
    const { graph, checked } = store.readGraphForMap()
    const publicGraph = stripProhibitedFromGraph(graph)
    const visible = new Set(productMapAccess(publicGraph, checked)?.nodes)
    for (const { id, type, label } of publicGraph.nodes) {
      if (visible.has(id) && ['product_concept', 'canonical_concept', 'primitive', 'world'].includes(type) &&
          /^[\p{L}\p{N} ._()-]{1,256}$/u.test(label)) titles.set(id, label)
    }
  }
  // A private or unavailable concept must not leave an ID or a symbol behind.
  return rows.filter(row => titles.has(row.conceptId)).map(({ id, conceptId, relation, confirmation, status, symbolName }) => {
    if (![id, conceptId, relation, confirmation, status, symbolName ?? ''].every(value =>
      typeof value === 'string' && !/[\\/\u0000-\u001f\u007f]/.test(value))) throw new Error('Invalid code link')
    return { id, conceptId, conceptTitle: titles.get(conceptId), relation, confirmation, status, symbolName: symbolName ?? null }
  })
}

async function handleCodeLinksRoute(req, url, { activeBinding, store, resolveProjectWorkspace = null, codeMapBridge = null, codeMapRepoRoot = null, send }) {
  const profileHeaders = { 'X-EGDesk-Ontology-Profile': activeBinding.profileId }
  const hasUnexpectedBody = req.headers['transfer-encoding'] != null || (req.headers['content-length'] ?? '0') !== '0'
  if (req.method === 'GET' && url.pathname === '/ontology/code-links/for-file') {
    if (hasUnexpectedBody || req.url.split('?')[0] !== url.pathname || req.url.includes('#')) {
      return send(400, { code: 'CODE_LINK_UNAVAILABLE' })
    }
    let query
    try {
      decodeURIComponent(url.search) // URLSearchParams silently repairs invalid escapes and UTF-8.
      query = parseCodeLinksQuery(url, ['boardId', 'projectId', 'rootId', 'relativePath'])
    } catch { return send(400, { code: 'CODE_LINK_UNAVAILABLE' }) }
    const { boardId, projectId, rootId, relativePath } = query
    if (![boardId, projectId, rootId].every(validProjectId)) return send(400, { code: 'CODE_LINK_NO_PROJECT' })
    if (!relativePath) return send(400, { code: 'CODE_LINK_UNAVAILABLE' })
    try {
      const activeStore = await resolveCodeLinksStore(store, 'listCodeLinks')
      if (!activeStore) return send(503, { code: 'CODE_LINK_UNAVAILABLE' })
      const project = await connectedCodeProject(resolveProjectWorkspace, boardId)
      if (!project || project.projectId !== projectId || project.rootId !== rootId) {
        return send(409, { code: 'CODE_LINK_NO_PROJECT' })
      }
      const result = await resolveCodeLinkFile({
        repoRoot: project.absolutePath, filePath: relativePath, codeMap: resolveCodeMapHandle(codeMapBridge),
        isProjectCurrent: () => sameCodeProject(resolveProjectWorkspace, project),
      })
      if (result.code) return send(result.code === 'CODE_LINK_NO_PROJECT' ? 409 : 503, { code: result.code })
      const links = fileCodeLinks(activeStore, result.repoId, relativePath)
      return send(200, { boardId, projectId, rootId, relativePath, links }, profileHeaders)
    } catch { return send(503, { code: 'CODE_LINK_UNAVAILABLE' }) }
  }
  if (req.method === 'GET' && url.pathname.endsWith('/location')) {
    if (hasUnexpectedBody) return send(400, { code: 'CODE_LINK_UNAVAILABLE' })
    let id, boardId
    try {
      id = extractCodeLinkId(req, url, '/location')
      boardId = parseCodeLinksQuery(url, ['boardId']).boardId
    } catch { return send(400, { code: 'CODE_LINK_UNAVAILABLE' }) }
    if (!id) return send(404, { code: 'CODE_LINK_NOT_FOUND' })
    if (!validProjectId(boardId)) return send(400, { code: 'CODE_LINK_NO_PROJECT' })
    try {
      const activeStore = await resolveCodeLinksStore(store, 'getCodeLink')
      if (!activeStore) return send(503, { code: 'CODE_LINK_UNAVAILABLE' })
      const link = activeStore.getCodeLink(id)
      if (!link || link.id !== id) return send(404, { code: 'CODE_LINK_NOT_FOUND' })
      const project = await connectedCodeProject(resolveProjectWorkspace, boardId)
      if (!project) return send(409, { code: 'CODE_LINK_NO_PROJECT' })
      const result = await resolveCodeLinkLocation({ link, repoRoot: project.absolutePath, codeMap: resolveCodeMapHandle(codeMapBridge) })
      if (result.code) return send(result.code === 'CODE_LINK_OTHER_REPO' ? 409 : 503, { code: result.code })
      // A map lookup may outlive a Board rebind or a deleted link. Do not
      // retarget the click to the replacement project or send an old anchor.
      if (!await sameCodeProject(resolveProjectWorkspace, project)) {
        return send(409, { code: 'CODE_LINK_NO_PROJECT' })
      }
      const current = activeStore.getCodeLink(id)
      if (!current) return send(404, { code: 'CODE_LINK_NOT_FOUND' })
      if (!['id', 'repoId', 'filePath', 'nodeId', 'symbolName', 'fingerprint', 'status'].every(key => current[key] === link[key])) {
        return send(409, { code: 'CODE_LINK_UNAVAILABLE' })
      }
      const { projectId, rootId } = project
      return send(200, { location: { boardId, projectId, rootId, relativePath: link.filePath, line: result.line } }, profileHeaders)
    } catch { return send(503, { code: 'CODE_LINK_UNAVAILABLE' }) }
  }
  try {
    if (req.method === 'GET' && url.pathname === '/ontology/code-links') {
      if (hasUnexpectedBody) throw Object.assign(new Error('Unexpected body'), { code: 'INVALID_CODE_LINK_QUERY', httpStatus: 400 })
      const query = parseCodeLinksQuery(url, ['conceptId', 'repoId', 'filePath', 'includeStale', 'enrich'])
      const { enrich = false, ...listQuery } = query
      const activeStore = await resolveCodeLinksStore(store, 'listCodeLinks')
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const activeCodeMap = enrich ? resolveCodeMapHandle(codeMapBridge) : null
      if (enrich && isCodeMapAvailable(activeCodeMap)) {
        const repoRoot = resolveCodeMapRoot(codeMapRepoRoot, activeCodeMap)
        const links = await enrichCodeLinks({
          store: activeStore,
          codeMap: activeCodeMap,
          conceptId: listQuery.conceptId,
          repoId: listQuery.repoId,
          filePath: listQuery.filePath,
          includeStale: listQuery.includeStale ?? false,
          repoRoot,
        })
        send(200, { links, count: links.length }, profileHeaders)
        return
      }
      const links = activeStore.listCodeLinks(listQuery)
      send(200, { links, count: links.length }, profileHeaders)
      return
    }
    if (req.method === 'GET' && url.pathname === '/ontology/code-links/export') {
      if (hasUnexpectedBody) throw Object.assign(new Error('Unexpected body'), { code: 'INVALID_CODE_LINK_QUERY', httpStatus: 400 })
      const query = parseCodeLinksQuery(url, ['repoId', 'conceptId'])
      const activeStore = await resolveCodeLinksStore(store, 'exportCodeLinksJsonl')
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const jsonl = activeStore.exportCodeLinksJsonl(query)
      send(200, jsonl, { 'Content-Type': 'application/x-ndjson; charset=utf-8', ...profileHeaders })
      return
    }
    if (req.method === 'POST' && url.pathname === '/ontology/code-links' && !url.search) {
      const body = await readJsonBody(req, { maxBytes: 32 * 1024 })
      assertAllowedBodyKeys(body, CODE_LINK_POST_KEYS)
      const activeStore = await resolveCodeLinksStore(store, 'upsertCodeLink')
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const result = activeStore.upsertCodeLink(body)
      send(result?.created ? 201 : 200, result, profileHeaders)
      return
    }
    if (req.method === 'POST' && url.pathname === '/ontology/code-links/stale' && !url.search) {
      const body = await readJsonBody(req, { maxBytes: 256 * 1024 })
      assertAllowedBodyKeys(body, CODE_LINK_STALE_KEYS)
      const activeStore = await resolveCodeLinksStore(store, 'markCodeLinksStale')
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const result = activeStore.markCodeLinksStale(body)
      send(200, result, profileHeaders)
      return
    }
    if (req.method === 'POST' && url.pathname === '/ontology/code-links/sync' && !url.search) {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      assertAllowedBodyKeys(body, CODE_LINK_SYNC_KEYS)
      if (body.repoRoot !== undefined && body.repoRoot !== null) {
        if (typeof body.repoRoot !== 'string' || !body.repoRoot.trim() || !path.isAbsolute(body.repoRoot.trim()) || /[\0\r\n]/.test(body.repoRoot) || /^(?:[a-z][a-z0-9+.-]*:\/\/|\\\\)/i.test(body.repoRoot.trim())) {
          throw Object.assign(new Error('Invalid repoRoot'), { code: 'INVALID_CODE_LINK_PATH', httpStatus: 400 })
        }
      }
      if (body.filePaths !== undefined && body.filePaths !== null) {
        if (!Array.isArray(body.filePaths) || body.filePaths.length > 64 || body.filePaths.some(p => typeof p !== 'string' || !p.trim() || /[\0\r\n]/.test(p))) {
          throw Object.assign(new Error('Invalid filePaths'), { code: 'INVALID_CODE_LINK', httpStatus: 400 })
        }
      }
      const activeCodeMap = resolveCodeMapHandle(codeMapBridge)
      if (!isCodeMapAvailable(activeCodeMap)) {
        send(503, { code: 'CODEMAP_UNAVAILABLE', error: 'Code-map bridge is unavailable' })
        return
      }
      const activeStore = await resolveCodeLinksStore(store, ['listCodeLinks', 'markCodeLinksStale'])
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const effectiveRepoRoot = body.repoRoot ? body.repoRoot.trim() : resolveCodeMapRoot(codeMapRepoRoot, activeCodeMap)
      const result = await reconcileCodeLinksForFiles({
        store: activeStore,
        codeMap: activeCodeMap,
        repoRoot: effectiveRepoRoot,
        filePaths: body.filePaths ?? null,
      })
      if (!result.ok) {
        if (result.code === 'CODEMAP_UNAVAILABLE') {
          send(503, { code: 'CODEMAP_UNAVAILABLE', error: 'Code-map bridge is unavailable' })
        } else if (result.code === 'CODEMAP_BRIDGE_PATH_DENIED' || result.code === 'INVALID_CODE_LINK_PATH' || result.code === 'CODEMAP_BRIDGE_INVALID_PARAMS') {
          send(400, { code: 'INVALID_CODE_LINK_PATH', error: 'Invalid code link path or node id' })
        } else if (result.code === 'CODEMAP_BRIDGE_SECRET_BLOCKED') {
          send(400, { code: 'SECRET_POLICY_VIOLATION', error: 'Technical secrets are not allowed in code links' })
        } else {
          send(503, { code: 'CODEMAP_SYNC_FAILED', error: 'Code-map synchronization failed' })
        }
        return
      }
      send(200, result, profileHeaders)
      return
    }
    if (req.method === 'POST' && url.pathname.startsWith('/ontology/code-links/') && url.pathname.endsWith('/confirm') && !url.search) {
      const id = extractCodeLinkId(req, url, '/confirm')
      if (!id) {
        send(404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' })
        return
      }
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
      assertAllowedBodyKeys(body, CODE_LINK_CONFIRM_KEYS)
      if (typeof body.basis !== 'string' || !body.basis.trim()) {
        throw Object.assign(new Error('Confirmed code links require a basis'), { code: 'CODE_LINK_BASIS_REQUIRED', httpStatus: 400 })
      }
      const activeStore = await resolveCodeLinksStore(store, ['getCodeLink', 'upsertCodeLink'])
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const existing = activeStore.getCodeLink(id)
      if (!existing) {
        send(404, { code: 'ONTOLOGY_CODE_LINK_NOT_FOUND', error: 'Code link not found' })
        return
      }
      const nextCommit = body.commitSha !== undefined ? body.commitSha : (body.commit !== undefined ? body.commit : existing.commitSha)
      // The map is confirming the exact proposal it showed. Do not carry an
      // earlier decision across a refresh, a different anchor or a stale link.
      if (body.expectedUpdatedAt !== undefined) {
        const basis = /^chat:\S+/.exec(existing.basis || '')?.[0] ?? existing.basis
        if (!body.expectedUpdatedAt || existing.updatedAt !== body.expectedUpdatedAt ||
            existing.status !== 'active' || existing.confirmation !== 'proposed' ||
            !existing.commitSha || nextCommit !== existing.commitSha || body.basis !== basis) {
          send(409, { code: 'CODE_LINK_CHANGED' }, profileHeaders)
          return
        }
      }
      const result = activeStore.upsertCodeLink({
        id: existing.id,
        conceptId: existing.conceptId,
        repoId: existing.repoId,
        nodeId: existing.nodeId,
        filePath: existing.filePath,
        symbolName: existing.symbolName,
        fingerprint: existing.fingerprint,
        relation: existing.relation,
        note: body.note !== undefined ? body.note : existing.note,
        source: existing.source,
        status: existing.status,
        staleReason: existing.staleReason,
        confirmation: 'confirmed',
        basis: body.basis,
        commitSha: nextCommit,
        declaredBy: body.declaredBy !== undefined ? body.declaredBy : existing.declaredBy,
      })
      send(200, { ...result, confirmed: true }, profileHeaders)
      return
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/ontology/code-links/') && !url.search) {
      if (hasUnexpectedBody) throw Object.assign(new Error('Unexpected body'), { code: 'INVALID_CODE_LINK', httpStatus: 400 })
      const id = extractCodeLinkId(req, url)
      if (!id) {
        send(404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' })
        return
      }
      const activeStore = await resolveCodeLinksStore(store, 'deleteCodeLink')
      if (!activeStore) { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return }
      const result = activeStore.deleteCodeLink(id)
      if (!result?.deleted) {
        send(404, { code: 'ONTOLOGY_CODE_LINK_NOT_FOUND', error: 'Code link not found' })
        return
      }
      send(200, result, profileHeaders)
      return
    }
    send(404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' })
  } catch (error) {
    sendCodeLinkError(send, error)
  }
}

export async function handleOntologyHttp(req, url, { binding, store, runtime, send, port = 39218, membrain = null, windowLog = null, settingsTalk = null, boardBindTalk = null, runProjectTalk = null, boardMembershipTalk = null, lint = null, logLink = null, mapV2 = null, wikiReader = null, factSplit = null, showTalk = null, boardOpenTalk = null, memoTalk = null, memoryShowTalk = null, memoryFlowTalk = null, talkUndoLayout = null, readResourceNodes = null, resolveVpcSource = null, upkeep = null, resolveProjectWorkspace = null, codeMapBridge = null, codeMapRepoRoot = null } = {}) {
  if (url.pathname !== '/ontology' && !url.pathname.startsWith('/ontology/')) return false
  if (typeof send !== 'function') throw new TypeError('send is required')
  if (!guardBridgeRequest(req, port)) {
    send(403, { code: 'ONTOLOGY_LOOPBACK_REQUIRED', error: 'Trusted local origin required' })
    return true
  }
  const activeBinding = typeof binding === 'function' ? binding() : binding
  if (!activeBinding) {
    send(503, { code: 'ONTOLOGY_PROFILE_UNAVAILABLE', error: 'Firefox profile binding is unavailable' })
  } else if (req.headers['x-egdesk-ontology-profile'] !== activeBinding.profileId) {
    send(409, { code: 'ONTOLOGY_PROFILE_MISMATCH', error: 'The bridge belongs to a different Firefox profile' })
  } else if (!tokenMatches(req.headers['x-egdesk-ontology-token'], activeBinding.token)) {
    send(403, { code: 'ONTOLOGY_TOKEN_REQUIRED', error: 'The ontology profile token is invalid' })
  } else if (url.pathname === '/ontology/code-links' || url.pathname.startsWith('/ontology/code-links/')) {
    await handleCodeLinksRoute(req, url, { activeBinding, store, resolveProjectWorkspace, codeMapBridge, codeMapRepoRoot, send })
  } else if (req.method === 'GET' && url.pathname === '/ontology/wiki-reader' && req.url === url.pathname &&
      !url.search && req.headers['transfer-encoding'] == null && (req.headers['content-length'] ?? '0') === '0' &&
      typeof wikiReader === 'function' && windowLogOn(mapV2)) {
    const { view, busy } = readWikiView(wikiReader)
    if (view) send(200, view, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    else if (busy) send(503, { code: 'ONTOLOGY_STORE_BUSY', error: 'Ontology storage is busy' })
    else send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' })
  } else if (url.pathname === '/ontology/capabilities' && !url.search && ['GET', 'POST'].includes(req.method)) {
    let change
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req, { maxBytes: 4096 })
        if (!body || Object.keys(body).length !== 2 || typeof body.expectedGraphHash !== 'string' ||
            !/^[a-f0-9]{64}$/.test(body.expectedGraphHash)) throw new Error()
        // Claims and plans stay attributed. Only the host reads the actual checkout.
        const record = Object.hasOwn(body, 'inspectHooks') ? inspectHookDeclaration(body.inspectHooks) : validateCapability(body.record)
        change = { expectedGraphHash: body.expectedGraphHash, record }
      } catch (error) {
        const status = error.httpStatus === 403 ? 403 : error.httpStatus === 409 ? 409 : 400
        send(status, { code: status === 403 ? 'CAPABILITY_PROBE_REQUIRED' : status === 409 ? 'CAPABILITY_SOURCE_UNAVAILABLE' : 'CAPABILITY_INVALID' })
        return true
      }
    }
    try {
      const active = typeof store === 'function' ? await store() : store
      if (!active) throw new Error()
      send(200, change ? active.recordCapability(change) : active.readCapabilities())
    } catch (error) {
      if (error.httpStatus === 409) send(409, { code: error.code === 'ONTOLOGY_CHANGED_SINCE' ? error.code : 'CAPABILITY_CONFLICT' })
      else send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' })
    }
  } else if (settingsTalk && req.method === 'POST' && url.pathname === '/ontology/chat-settings-intent' && !url.search) {
    // Flag EGDESK_CHAT_SETTINGS_BY_TALK: one decision question about the person's message; the screen applies the effort step. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
      send(200, await settingsTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (settingsTalk && typeof settingsTalk.receipts === 'function' && req.method === 'GET' && url.pathname === '/ontology/chat-settings-receipts' && /^\?conversationId=[^&]*$/.test(url.search)) {
    // Flag EGDESK_CHAT_SETTINGS_BY_TALK: the receipts of effort changes made by talk in one conversation, so each line is drawn again under its own answer after a redraw or restart.
    try { send(200, { status: 'ok', receipts: settingsTalk.receipts(url.searchParams.get('conversationId') || '') }) }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  } else if (boardBindTalk && req.method === 'POST' && url.pathname === '/ontology/board-bind-intent' && !url.search) {
    // Flag EGDESK_BOARD_BIND_BY_TALK: one decision question about the person's message; the screen saves the Board through the Board members route. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      send(200, await boardBindTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (boardBindTalk && req.method === 'GET' && url.pathname === '/ontology/board-bind-receipts' && /^\?clientThreadId=[^&]*$/.test(url.search)) {
    // Flag EGDESK_BOARD_BIND_BY_TALK: the receipts of Board changes made by talk in one Board Thread, so each line is drawn again under its own answer after a redraw or restart.
    try { send(200, { status: 'ok', receipts: boardBindTalk.receipts(url.searchParams.get('clientThreadId') || '') }) }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  } else if (runProjectTalk && req.method === 'POST' && (url.pathname === '/ontology/run-project-pick' || url.pathname === '/ontology/run-project-receipt') && !url.search) {
    // Flag EGDESK_RUN_PROJECT_BY_TALK: before a send, one decision question about the person's message (pick); after it, the receipt of that pick under its turn. Absent flag: unknown routes.
    try {
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
      send(200, url.pathname === '/ontology/run-project-pick' ? await runProjectTalk.pick(body) : runProjectTalk.record(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (runProjectTalk && req.method === 'GET' && url.pathname === '/ontology/run-project-receipts' && /^\?conversationId=[^&]*$/.test(url.search)) {
    // Flag EGDESK_RUN_PROJECT_BY_TALK: the receipts of one conversation, so each line is drawn again under its own answer after a redraw or restart.
    try { send(200, { status: 'ok', receipts: runProjectTalk.receipts(url.searchParams.get('conversationId') || '') }) }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  } else if (boardMembershipTalk && req.method === 'POST' && url.pathname === '/ontology/board-membership-intent' && !url.search) {
    // Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK: one decision request about the person's message; the screen changes the card's Board through the View bar menu's path. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      send(200, await boardMembershipTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (boardMembershipTalk && req.method === 'GET' && url.pathname === '/ontology/board-membership-receipts' && /^\?clientThreadId=[^&]*$/.test(url.search)) {
    // Flag EGDESK_BOARD_MEMBERSHIP_BY_TALK: the receipts of card Board changes made by talk in one conversation, so each line is drawn again under its own answer after a redraw or restart.
    try { send(200, { status: 'ok', receipts: boardMembershipTalk.receipts(url.searchParams.get('clientThreadId') || '') }) }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  } else if (showTalk && req.method === 'POST' && url.pathname === '/ontology/show-card-intent' && !url.search) {
    // Flag EGDESK_SHOW_BY_TALK: one decision request about the person's message; the screen brings the card into view and rings it. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      send(200, await showTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (boardOpenTalk && req.method === 'POST' && url.pathname === '/ontology/board-open-intent' && !url.search) {
    // Flag EGDESK_BOARD_OPEN_BY_TALK: one decision request about the person's message; the screen opens the Board through the rail's own function. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      send(200, await boardOpenTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (memoryFlowTalk && req.method === 'POST' && url.pathname === '/ontology/memory-flow-intent' && !url.search) {
    try { send(200, await memoryFlowTalk.intent(await readJsonBody(req, { maxBytes: 64 * 1024 }))) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (memoryShowTalk && req.method === 'POST' && url.pathname === '/ontology/memory-show-intent' && !url.search) {
    // Flag EGDESK_MEMORY_SHOW_BY_TALK: one decision question about the person's message; the screen opens the Ontology window on that concept. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      send(200, await memoryShowTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (memoTalk && req.method === 'POST' && url.pathname === '/ontology/memo-by-talk-intent' && !url.search) {
    // Flag EGDESK_MEMO_BY_TALK: one decision question about the person's message; the screen makes (or removes) the memo through its own new-memo path. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 64 * 1024 })
      send(200, await memoTalk.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (memoTalk && req.method === 'GET' && url.pathname === '/ontology/memo-by-talk-receipts' && /^\?clientThreadId=[^&]*$/.test(url.search)) {
    // Flag EGDESK_MEMO_BY_TALK: the receipts of memos made by talk in one conversation, so each line is drawn again under its own answer after a redraw or restart.
    try { send(200, { status: 'ok', receipts: memoTalk.receipts(url.searchParams.get('clientThreadId') || '') }) }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  } else if (talkUndoLayout && req.method === 'POST' && url.pathname === '/ontology/talk-undo-layout-intent' && !url.search) {
    // Flag EGDESK_TALK_UNDO_LAYOUT: one decision question about the person's message; the screen runs undoLayout/redoLayout on its shared layout history. Absent flag: this path is an unknown route.
    try {
      const body = await readJsonBody(req, { maxBytes: 16 * 1024 })
      send(200, await talkUndoLayout.intent(body))
    } catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }) }
  } else if (membrain && url.pathname.startsWith('/ontology/transitions/')) {
    // Round j (L71, flag EGDESK_MEMBRAIN_ONTOLOGY): the person's confirmation of a proposed plan change, and its background job. Absent flag: no route.
    await handleMembrainRoute(req, url, membrain, send)
  } else if (upkeep && url.pathname.startsWith('/ontology/upkeep/') && (typeof upkeep !== 'function' || upkeep())) {
    await handleUpkeepRoute(req, url, typeof upkeep === 'function' ? upkeep() : upkeep, send, windowLogOn(windowLog))
  } else if (windowLogOn(windowLog) && req.method === 'POST' && url.pathname === '/ontology/log/revert' && !url.search) {
    // Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG): the window's revert of the newest MemBrain log entry. Absent flag: this path is an unknown route.
    let body
    try { body = await readJsonBody(req, { maxBytes: 4 * 1024 }) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    send(200, windowLogRevert({ store: activeStore, changeId: body?.changeId }))
  } else if (windowLogOn(windowLog) && req.method === 'POST' && url.pathname === '/ontology/conflict/resolve' && !url.search) {
    // Direct user conflict resolution: keeps the chosen fact as a person-confirmed decision and supersedes conflicting peer(s) reversibly.
    let body
    try { body = await readJsonBody(req, { maxBytes: 8 * 1024 }) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    if (!activeStore || typeof activeStore.resolveFactConflict !== 'function') {
      send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true
    }
    try {
      const result = activeStore.resolveFactConflict({
        keepFactId: body?.keepFactId,
        ...(Array.isArray(body?.supersedeFactIds) ? { supersedeFactIds: body.supersedeFactIds } : {}),
        provenance: { source: 'ontology-ui-conflict-resolve' },
      })
      send(200, result, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 400
      send(status, { code: error?.code || 'ONTOLOGY_CONFLICT_RESOLVE_FAILED', error: extractErrorText(error) || 'Could not resolve conflict' })
    }
  } else if (windowLogOn(windowLog) && req.method === 'POST' && url.pathname === '/ontology/fact/forbid' && !url.search) {
    // Direct P4/P15 user forbid action from Ontology UI: removes and permanently blocks a fact without keeping its text.
    let body
    try { body = await readJsonBody(req, { maxBytes: 4 * 1024 }) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    if (!activeStore || typeof activeStore.applyMemoryForbid !== 'function') {
      send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true
    }
    try {
      const result = activeStore.applyMemoryForbid({
        factId: body?.factId,
        provenance: { source: 'ontology-ui-forbid' },
      })
      membrain?.forgetWaiting?.(); // words of a conversation that stand in for a record (EGDESK_MEMBRAIN_CORRECTION_FIRST) may hold it too
      send(200, { status: 'forbidden', ...result }, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 400
      send(status, { code: error?.code || 'ONTOLOGY_FORBID_FAILED', error: extractErrorText(error) || 'Could not forbid memory' })
    }
  } else if (windowLogOn(windowLog) && req.method === 'POST' && url.pathname === '/ontology/fact/record' && !url.search) {
    // Phase 8: direct person-verified memory capture from Ontology UI (transactional, lossless-reversible via revertChange).
    let body
    try { body = await readJsonBody(req, { maxBytes: 8 * 1024 }) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    if (!activeStore || typeof activeStore.recordPersonFact !== 'function') {
      send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true
    }
    try {
      const result = activeStore.recordPersonFact({
        ...(typeof body?.subjectId === 'string' && body.subjectId.trim() ? { subjectId: body.subjectId.trim() } : {}),
        ...(typeof body?.subjectTitle === 'string' ? { subjectTitle: body.subjectTitle } : {}),
        factText: body?.factText,
        ...(typeof body?.category === 'string' ? { category: body.category } : {}),
        ...(typeof body?.timeSlice === 'string' ? { timeSlice: body.timeSlice } : {}),
        ...(typeof body?.note === 'string' ? { note: body.note } : {}),
        provenance: { source: 'ontology-ui-person-record' },
      })
      if (result?.ok === false && result?.reason === 'duplicate_fact') {
        send(409, { ok: false, code: 'ONTOLOGY_DUPLICATE_FACT', reason: 'duplicate_fact', error: 'Duplicate fact already exists', existingFactId: result.existingFactId, subjectId: result.subjectId }, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
        return true
      }
      send(200, result, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 400
      send(status, { code: error?.code || 'ONTOLOGY_RECORD_FAILED', error: extractErrorText(error) || 'Could not record memory' })
    }
  } else if (windowLogOn(windowLog) && req.method === 'POST' && url.pathname === '/ontology/fact/edit' && !url.search) {
    // Phase 10: direct person-verified fact edit from Ontology UI (transactional, preserves history, lossless-reversible via revertChange).
    let body
    try { body = await readJsonBody(req, { maxBytes: 8 * 1024 }) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    if (!activeStore || typeof activeStore.editPersonFact !== 'function') {
      send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true
    }
    try {
      const result = activeStore.editPersonFact({
        factId: body?.factId,
        newFactText: body?.newFactText,
        ...(typeof body?.timeSlice === 'string' && body.timeSlice.trim() ? { timeSlice: body.timeSlice.trim() } : {}),
        ...(typeof body?.note === 'string' ? { note: body.note } : {}),
        provenance: { source: 'ontology-ui-person-edit' },
      })
      if (result?.ok === false && result?.reason === 'duplicate_fact') {
        send(409, { ok: false, code: 'ONTOLOGY_DUPLICATE_FACT', reason: 'duplicate_fact', error: 'Duplicate fact already exists', existingFactId: result.existingFactId, subjectId: result.subjectId }, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
        return true
      }
      send(200, result, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 400
      send(status, { code: error?.code || 'ONTOLOGY_EDIT_FAILED', error: extractErrorText(error) || 'Could not edit memory' })
    }
  } else if (windowLogOn(windowLog) && req.method === 'POST' && url.pathname === '/ontology/subject/merge' && !url.search) {
    // Lossless reversible merge of near-duplicate subjects (sourceId into targetId).
    let body
    try { body = await readJsonBody(req, { maxBytes: 4 * 1024 }) }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    if (!activeStore || typeof activeStore.mergeSubjects !== 'function') {
      send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true
    }
    try {
      const result = activeStore.mergeSubjects(body?.targetId, body?.sourceId, {
        provenance: { source: 'ontology-ui-subject-merge' },
      })
      send(200, result, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 400
      send(status, { code: error?.code || 'ONTOLOGY_MERGE_FAILED', error: extractErrorText(error) || 'Could not merge subjects' })
    }
  } else if (windowLogOn(lint) && req.method === 'GET' && url.pathname === '/ontology/lint' && !url.search) {
    // Round o (ONTOLINT, flag EGDESK_ONTOLOGY_LINT): read-only structure findings of the store's current graph. Absent flag: this path is an unknown route.
    try {
      const activeStore = typeof store === 'function' ? await store() : store
      const result = await lintOntologyStore(activeStore)
      if (result.status === 'ok') send(200, result, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
      else send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' })
    } catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  } else if (windowLogOn(lint) && req.method === 'POST' && url.pathname === '/ontology/lint/repair' && !url.search) {
    // Safe, deterministic, reversible structural cleanup for mechanical lint findings (duplicate_relation, self_relation).
    let body = {}
    try { body = await readJsonBody(req, { maxBytes: 4 * 1024 }) || {} }
    catch { send(400, { code: 'ONTOLOGY_REQUEST_INVALID', error: 'The request could not be read' }); return true }
    let activeStore
    try { activeStore = typeof store === 'function' ? await store() : store }
    catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true }
    if (!activeStore || typeof activeStore.repairLintFindings !== 'function') {
      send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }); return true
    }
    try {
      const result = activeStore.repairLintFindings({
        ...(Array.isArray(body?.kinds) ? { kinds: body.kinds } : {}),
        provenance: { source: 'ontology-ui-lint-repair' },
      })
      send(200, result, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 400
      send(status, { code: error?.code || 'ONTOLOGY_LINT_REPAIR_FAILED', error: extractErrorText(error) || 'Could not repair lint findings' })
    }
  } else if (req.method !== 'GET' || !['/ontology/graph', '/ontology/health'].includes(url.pathname) || (url.search && !(url.pathname === '/ontology/graph' && url.search === '?includeResources=1'))) {
    send(404, { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' })
  } else {
    try {
      const activeStore = typeof store === 'function' ? await store() : store
      if (url.pathname === '/ontology/health') send(200, await ontologyHealth({ binding: activeBinding, store: activeStore, runtime }))
      else if (!activeStore) send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' })
      else {
        const mapOn = windowLogOn(mapV2)
        const mapRead = mapOn && typeof activeStore.readGraphForMap === 'function' ? await activeStore.readGraphForMap() : null
        const rawGraph = mapRead ? mapRead.graph : await activeStore.readGraph()
        if (!rawGraph) throw new Error('Ontology is not initialized')
        // A hook DB is a separate, checkout-scoped source. Never add owner
        // controls, resources or source lookups to its public read model.
        if (rawGraph.schemaVersion === 1 && Object.hasOwn(rawGraph, 'wikiWorkspaces')) {
          if (!mapOn) throw new Error('The development wiki requires the read-only map')
          send(200, projectWikiReaderGraph(rawGraph), { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
          return true
        }
        const graph = stripProhibitedFromGraph(rawGraph)
        // Lane ONTOLINK (flag EGDESK_MEMBRAIN_AUTO): recordLinks marks the graph only while AUTO is on; off, the body is what it was
        let recordLinks = false
        try { recordLinks = membrain?.recordLinks?.() === true } catch { recordLinks = false }
        const marked = windowLogOn(windowLog) ? { ...graph, windowLog: true } : graph
        // Round o (ONTOLINT): with the lint flag on, the findings ride on the graph so the window log can list them; off, the body is what it was
        const linted = windowLogOn(lint) ? { ...marked, lint: lintOntologyGraph(graph).findings } : marked
        // Lane CONFLICT2 (flag EGDESK_ONTOLOGY_LOG_LINK, only with the window log): the log rows may link to their fact; off, the body is what it was
        const linkedBody = windowLogOn(windowLog) && windowLogOn(logLink) ? { ...linted, logLink: true } : linted
        // Flag EGDESK_ONTOLOGY_MAP_V2 (default off): power-user ontology world debug view; off, the body is what it was
        const v2Body = mapOn ? { ...projectReaderEvidence(linkedBody), mapV2: true } : linkedBody
        // Flag EGDESK_MEMBRAIN_FACT_SPLIT (default off): model-normalized displayFact vs verbatim provenance quote; off, the body is what it was
        const splitBody = windowLogOn(factSplit) ? { ...v2Body, factSplit: true } : v2Body
        const linksBody = recordLinks ? { ...splitBody, recordLinks: true } : splitBody
        // Flag EGDESK_MEMORY_UPKEEP (default off): the window asks for what was put right in the background only when this is here; off, the body is what it was
        let upkeepOn = false
        try { upkeepOn = (typeof upkeep === 'function' ? upkeep() : upkeep)?.on?.() === true } catch { upkeepOn = false }
        const baseBody = upkeepOn ? { ...linksBody, upkeep: true } : linksBody
        let responseBody = baseBody
        if (url.search === '?includeResources=1' && typeof readResourceNodes === 'function') {
          let resourceNodes = null
          try { resourceNodes = await readResourceNodes() } catch { resourceNodes = null }
          if (resourceNodes) responseBody = projectResourceNodesIntoOntologyGraph(baseBody, resourceNodes)
        }
        if (typeof resolveVpcSource === 'function') {
          const vpcSources = await resolveGraphVpcSources(graph, resolveVpcSource)
          if (vpcSources) responseBody = { ...responseBody, vpcSources }
        }
        // Availability belongs to this host. A saved graph cannot enable it.
        responseBody = withoutReaderFields(responseBody, storedReaderFields)
        const productAccess = productMapAccess(graph, mapRead?.checked)
        if (productAccess) responseBody = { ...responseBody, productAccess }
        if (mapOn && typeof wikiReader === 'function' && readWikiView(wikiReader, { discovery: true }).view) {
          responseBody = { ...responseBody, wikiReaderAvailable: true }
        }
        send(200, responseBody, { 'X-EGDesk-Ontology-Profile': activeBinding.profileId })
      }
    } catch { send(503, { code: 'ONTOLOGY_STORE_UNAVAILABLE', error: 'Ontology storage is unavailable' }) }
  }
  return true
}

export function createOntologyHttpHandler({ binding, store, runtime, port = 39218, membrain = null, windowLog = null, settingsTalk = null, boardBindTalk = null, runProjectTalk = null, boardMembershipTalk = null, lint = null, logLink = null, mapV2 = null, wikiReader = null, factSplit = null, showTalk = null, boardOpenTalk = null, memoTalk = null, memoryShowTalk = null, memoryFlowTalk = null, talkUndoLayout = null, readResourceNodes = null, resolveVpcSource = null, upkeep = null, resolveProjectWorkspace = null, codeMapBridge = null, codeMapRepoRoot = null } = {}) {
  return (req, res, url) => handleOntologyHttp(req, url, { binding, store, runtime, port, membrain, windowLog, settingsTalk, boardBindTalk, runProjectTalk, boardMembershipTalk, lint, showTalk, boardOpenTalk, memoTalk, memoryShowTalk, memoryFlowTalk, talkUndoLayout, logLink, mapV2, wikiReader, factSplit, readResourceNodes, resolveVpcSource, upkeep, resolveProjectWorkspace, codeMapBridge, codeMapRepoRoot, send: (status, data, headers) => {
    if (!res || res.destroyed === true || res.writableEnded === true || res.headersSent === true) return
    let rawContentType = null
    if (headers) {
      for (const [name, value] of Object.entries(headers)) {
        if (name.toLowerCase() === 'content-type') rawContentType = value
        else res.setHeader(name, value)
      }
      res.setHeader('Access-Control-Expose-Headers', 'X-EGDesk-Ontology-Profile')
    }
    if (typeof data === 'string' && typeof rawContentType === 'string' && !/^application\/json\b/i.test(rawContentType)) {
      const outHeaders = {
        'Content-Type': rawContentType,
        'Content-Length': Buffer.byteLength(data, 'utf8'),
        'Cache-Control': 'no-store',
      }
      if (res.req && res.req.complete === false) outHeaders.Connection = 'close'
      res.writeHead(status, outHeaders)
      res.end(data)
      return
    }
    sendJson(res, status, data)
  } })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 4) throw new Error('Invalid ontology binding command')
    if (process.argv[2] === '--prepare-profile') prepareOntologyProfileBinding({ profilePath: process.argv[3] })
    else if (process.argv[2] === '--check-existing-bridge') {
      const result = await checkExistingOntologyBridge({ profilePath: process.argv[3] }).catch(error => {
        if (process.env.EGDESK_REPLACE_IDLE_BRIDGE !== '1' || error.code !== 'BRIDGE_BUILD_MISMATCH' || process.platform === 'win32') throw error
        return stopIdleOutdatedBridge({ profilePath: process.argv[3] })
      })
      process.stdout.write(`${result.state}\n`)
    } else throw new Error('Invalid ontology binding command')
  } catch (error) {
    if (process.argv[2] === '--check-existing-bridge') {
      const detail = ['BRIDGE_HEALTH_UNAVAILABLE', 'BRIDGE_PROFILE_MISMATCH', 'BRIDGE_SQLITE_UNSAFE', 'BRIDGE_BUILD_MISMATCH'].includes(error.code)
        ? error.message : 'Existing bridge health or local build could not be verified'
      if (error.code === 'BRIDGE_STOP_TIMEOUT') console.error(`[egdesk-ontology] Bridge reuse refused: ${error.message}`)
      else console.error(`[egdesk-ontology] Bridge reuse refused: ${detail}; no process was stopped`)
    }
    else console.error('[egdesk-ontology] Profile binding or baseline preservation failed')
    process.exitCode = 1
  }
}
