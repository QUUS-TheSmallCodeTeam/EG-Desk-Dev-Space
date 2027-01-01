// R2 -> R3 backend: live synchronization, verified seeding, and read-only enrichment
// between Rust `code-map` stdio bridge (`egdesk-codemap-bridge.mjs`) and `ontology_code_links`
// (`egdesk-ontology-store.mjs`).
//
// Invariants:
// - Never mutates `ontology_code_links` when `codeMap` is disabled, unavailable, or errors out.
// - Never fabricates non-existent files, symbols, or concepts during seeding (reports `skipped`).
// - Confirmed links always require non-empty `basis` and valid git `commitSha`, and are refused
//   for shallow or unconfirmable repositories (AGENT_LLM_WIKI_DESIGN.md 14.4, 14.7).
// - `enrichCodeLinks` is strictly read-only on both `ontology.sqlite` and `map.sqlite`.
import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { egdeskGitEnv } from './egdesk-git-review.mjs'
import { secretsIn } from './egdesk-secret-mask.mjs'

const COMMIT_SHA_RE = /^[0-9a-f]{7,64}$/i
const LINE_RANGE_RE = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/
const REMOTE_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:\/\/|\\\\)/i
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/
const CTRL_RE = /[\u0000-\u001f\u007f]/
const FILE_LINKS_LIMIT = 200
const MAX_FINGERPRINT_BATCH = 900

function syncError(code, message, httpStatus = 400) {
  return Object.assign(new Error(message), { code, httpStatus })
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeErrorMessage(error) {
  const code = typeof error?.code === 'string' && error.code ? error.code : 'ERROR'
  return code
}

/**
 * Core EG-Desk ontology concept -> repository implementation anchor candidates.
 * Every entry is filtered against live `ontology_concepts` rows and verified through
 * Rust `code-map` before any link is written; missing concepts/files/symbols are skipped.
 */
export const DEFAULT_EGDESK_CONCEPT_MAPPINGS = Object.freeze([
  Object.freeze({
    conceptId: 'egdesk.dev.firefox_overlay',
    filePath: 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    relation: 'implemented_in',
    note: 'Firefox Shell primary Desk surface overlay script',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.firefox_overlay',
    filePath: 'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs',
    symbolName: 'createOntologyZone',
    relation: 'implemented_in',
    note: 'Ontology spatial map zone renderer in Firefox overlay',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.helper_bridge',
    filePath: 'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    relation: 'implemented_in',
    note: 'Local loopback EG-Desk helper bridge HTTP/SSE server',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.helper_bridge',
    filePath: 'apps/firefox-ui-demo/helper/codex-chat-runtime.mjs',
    relation: 'implemented_in',
    note: 'Local chat runtime orchestrating engines and turn context',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.membrain_wiki',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-ontology-store.mjs',
    symbolName: 'openOntologyStore',
    relation: 'implemented_in',
    note: 'Canonical SQLite ontology store and code-links persistence',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.membrain_wiki',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-ontology-http.mjs',
    symbolName: 'handleOntologyHttp',
    relation: 'implemented_in',
    note: 'Loopback profile-guarded ontology HTTP endpoints',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.membrain_wiki',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-membrain-ontology.mjs',
    symbolName: 'createMembrainOntology',
    relation: 'implemented_in',
    note: 'MemBrain proposal, confirmation, and revert runtime',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.membrain_wiki',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-wiki-adapter.mjs',
    symbolName: 'openAgentWikiStore',
    relation: 'implemented_in',
    note: 'Per-agent SQLite WAL llm-wiki store adapter',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.decision_engine_v2',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-decision-client.mjs',
    symbolName: 'createDecisionClient',
    relation: 'implemented_in',
    note: 'Structured closed-choice decision model HTTP client',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.decision_engine_v2',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-context-setup.mjs',
    relation: 'implemented_in',
    note: 'Decision-model turn context selection setup',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.unified_mcp',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs',
    symbolName: 'runEgdeskStdioMcp',
    relation: 'implemented_in',
    note: 'Unified single-tool egdesk MCP stdio entrypoint',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.unified_mcp',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-mcp-core.mjs',
    symbolName: 'isSingleToolMcpEnabled',
    relation: 'implemented_in',
    note: 'Unified single-tool egdesk MCP core policy and schema',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.rust_native',
    filePath: 'apps/firefox-ui-demo/helper-rust/src/main.rs',
    symbolName: 'main',
    relation: 'implemented_in',
    note: 'Rust egdesk-helper native host binary entrypoint',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.rust_native',
    filePath: 'apps/firefox-ui-demo/helper-rust/code-map/core/src/mcp.rs',
    symbolName: 'Server.handle',
    relation: 'implemented_in',
    note: 'Rust code-map JSON-RPC stdio server handler',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.rust_native',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-codemap-bridge.mjs',
    symbolName: 'createCodeMapBridge',
    relation: 'implemented_in',
    note: 'Node stdio bridge client for Rust code-map',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.wiki_plugin',
    filePath: 'plugins/egdesk-dev-wiki/src/mcp-server.mjs',
    relation: 'implemented_in',
    note: 'EG-Desk development wiki plugin MCP server',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.wiki_plugin',
    filePath: 'plugins/egdesk-dev-wiki/src/hooks.mjs',
    relation: 'implemented_in',
    note: 'EG-Desk development wiki plugin hook runner',
  }),
  Object.freeze({
    conceptId: 'egdesk.dev.source',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-ontology-codemap-sync.mjs',
    symbolName: 'reconcileCodeLinksForFiles',
    relation: 'implemented_in',
    note: 'Ontology code-links to Rust code-map synchronization module',
  }),
  Object.freeze({
    conceptId: 'egdesk.desk',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs',
    symbolName: 'openDeskStore',
    relation: 'implemented_in',
    note: 'Desk SQLite store entrypoint',
  }),
  Object.freeze({
    conceptId: 'egdesk.desk',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-desk-tools-http.mjs',
    symbolName: 'createDeskToolsHttpHandler',
    relation: 'implemented_in',
    note: 'Desk canvas tools HTTP route handler',
  }),
  Object.freeze({
    conceptId: 'egdesk.card',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-desk-tools-http.mjs',
    symbolName: 'validateDeskArrangePayload',
    relation: 'implemented_in',
    note: 'Desk card layout arrangement payload validator',
  }),
  Object.freeze({
    conceptId: 'egdesk.card',
    filePath: 'apps/firefox-ui-demo/overlay/resources/EGDeskBriefSchema.sys.mjs',
    symbolName: 'validateVisualBrief',
    relation: 'implemented_in',
    note: 'Card visual brief schema validator',
  }),
  Object.freeze({
    conceptId: 'egdesk.agenda',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs',
    symbolName: 'mergeBoardBodies',
    relation: 'implemented_in',
    note: 'Board (Agenda) revision merge logic in desk store',
  }),
  Object.freeze({
    conceptId: 'egdesk.source_ref',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-context-store.mjs',
    symbolName: 'ImmutableContextStore',
    relation: 'implemented_in',
    note: 'Immutable source capture and reference store',
  }),
  Object.freeze({
    conceptId: 'source.ref',
    filePath: 'apps/firefox-ui-demo/helper/egdesk-context-store.mjs',
    symbolName: 'ImmutableContextStore',
    relation: 'implemented_in',
    note: 'Immutable source capture and reference store',
  }),
  Object.freeze({
    conceptId: 'entity.llm_chat_session',
    filePath: 'apps/firefox-ui-demo/helper/codex-chat-runtime.mjs',
    relation: 'implemented_in',
    note: 'LLM chat session runtime',
  }),
  Object.freeze({
    conceptId: 'egdesk.world',
    filePath: 'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs',
    symbolName: 'createOntologyZone',
    relation: 'implemented_in',
    note: 'EG-Desk world visual ontology surface',
  }),
])

export function isCodeMapAvailable(codeMap) {
  const active = typeof codeMap === 'function' ? codeMap() : codeMap
  if (!active || typeof active !== 'object' || typeof active.links !== 'function') return false
  if (typeof active.isEnabled === 'function') {
    try { return active.isEnabled() === true } catch { return false }
  }
  if (typeof active.enabled === 'function') {
    try { return active.enabled() === true } catch { return false }
  }
  if (typeof active.enabled === 'boolean') return active.enabled
  return true
}

function resolveCodeMapObject(codeMap) {
  const active = typeof codeMap === 'function' ? codeMap() : codeMap
  return isCodeMapAvailable(active) ? active : null
}

function normalizeRepoRoot(repoRoot) {
  if (repoRoot === undefined || repoRoot === null || repoRoot === '') return null
  if (typeof repoRoot !== 'string' || CTRL_RE.test(repoRoot) || REMOTE_SCHEME_RE.test(repoRoot.trim())) {
    return undefined
  }
  const trimmed = repoRoot.trim()
  if (!path.isAbsolute(trimmed)) return undefined
  return path.resolve(trimmed)
}

function normalizeRepoRelativeFilePath(raw, repoRoot = null) {
  if (typeof raw !== 'string') return null
  let value = raw.trim()
  if (!value || value.length > 1024 || CTRL_RE.test(value) || REMOTE_SCHEME_RE.test(value)) return null
  if (value.includes('#') || value.includes('\\') || value.startsWith('~') || WINDOWS_DRIVE_RE.test(value)) return null
  if (path.isAbsolute(value)) {
    if (!repoRoot) return null
    const rel = path.relative(path.resolve(repoRoot), path.resolve(value))
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null
    value = rel.split(path.sep).join('/')
  }
  while (value.startsWith('./')) value = value.slice(2)
  const segments = value.split('/')
  if (segments.length === 0 || segments.some(seg => !seg || seg === '.' || seg === '..')) return null
  return segments.join('/')
}

// Keep the join on the profile side. No private graph, note text or declaration
// evidence is part of either the Rust request or this turn's concept block.
export async function codeMapConceptText({ store, codeMap, params, result }) {
  const repoRoot = normalizeRepoRoot(params?.cwd)
  const repoId = result?.repo_id
  if (!repoRoot || result?.root !== repoRoot || result.has_map !== true || result.shallow !== false ||
      typeof repoId !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(repoId) ||
      typeof store?.turnCodeConcepts !== 'function') return ''
  const files = new Set()
  const add = value => {
    if (files.size >= 8 || typeof value !== 'string' || value.length > 220 ||
        !/^[\p{L}\p{N}._ /@+-]+$/u.test(value) || normalizeRepoRelativeFilePath(value) !== value ||
        secretsIn(value).length) return
    files.add(value)
  }
  for (const file of params.paths ?? []) add(file)
  if (Array.isArray(result.notes)) for (const note of result.notes.slice(0, 6)) {
    if (note && !note.stale && typeof note.path === 'string') add(note.path.split('#', 1)[0])
  }
  if (!files.size) return ''
  const query = { repoRoot, repoId, filePaths: [...files] }
  const candidates = store.turnCodeConcepts(query)
  if (!candidates.length || typeof codeMap?.links !== 'function') return ''
  // File watchers can lag behind the editor. Check today's fingerprints even
  // before the watcher marks old links stale. Send only the file names already
  // seen by code-map, never a concept id or a stored declaration.
  const snapshots = new Map()
  await Promise.all([...new Set(candidates.map(row => row.filePath))].map(async file => {
    if (!files.has(file)) return
    try {
      const live = await codeMap.links(buildLinksParams(repoRoot, file, { includeBundles: true, limit: FILE_LINKS_LIMIT }))
      if (live?.root !== repoRoot || live.repo_id !== repoId || live.shallow !== false) return
      const snap = extractFileSnapshot(live, file)
      if (snap.exists) snapshots.set(file, snap)
    } catch { /* No verified fingerprint, no turn hint. */ }
  }))
  if (!snapshots.size) return ''
  let text = ''
  // Re-read visibility and confirmation after the asynchronous check.
  for (const row of store.turnCodeConcepts(query)) {
    const snap = snapshots.get(row.filePath)
    if (!snap || !row.fingerprint) continue
    const current = row.nodeId === row.filePath ? snap.fileFingerprint : snap.byNodeId.get(row.nodeId)?.fingerprint
    if (current !== row.fingerprint) continue
    const state = row.confirmation === 'confirmed' ? '확정' : '제안'
    const line = '[' + state + '] ' + row.conceptId + ' · ' + row.relation + ' · ' + row.filePath
    const next = (text ? '\n' : '온톨로지 코드 연결\n') + line
    if (secretsIn(line).length || next.length + text.length > 320) continue
    text += next
  }
  return text
}

function extractFileSnapshot(res, filePath) {
  const tech = isPlainObject(res?.technical_bundle) ? res.technical_bundle : null
  const byNodeId = new Map()
  const byName = new Map()

  let exists = typeof res?.exists === 'boolean' ? res.exists : (typeof tech?.exists === 'boolean' ? tech.exists : false)
  let fileFingerprint = null
  const rawBlob = res?.anchor_blob ?? tech?.blob ?? res?.fingerprint ?? null
  if (typeof rawBlob === 'string' && rawBlob.trim()) fileFingerprint = rawBlob.trim()

  const rawSymbols = Array.isArray(tech?.symbols) ? tech.symbols : (Array.isArray(res?.symbols) ? res.symbols : [])
  for (const sym of rawSymbols) {
    if (!isPlainObject(sym)) continue
    const symPath = typeof sym.path === 'string' && sym.path
      ? sym.path
      : (typeof sym.node_id === 'string' && sym.node_id
        ? sym.node_id
        : (typeof sym.nodeId === 'string' && sym.nodeId
          ? sym.nodeId
          : (typeof sym.name === 'string' && sym.name ? `${filePath}#${sym.name}` : null)))
    if (!symPath) continue
    const hashIdx = symPath.indexOf('#')
    const symName = typeof sym.name === 'string' && sym.name
      ? sym.name
      : (typeof sym.symbol_name === 'string' && sym.symbol_name
        ? sym.symbol_name
        : (hashIdx >= 0 ? symPath.slice(hashIdx + 1) : null))
    const rawFp = sym.fingerprint ?? sym.anchor_blob ?? sym.blob ?? null
    const fingerprint = typeof rawFp === 'string' && rawFp.trim() ? rawFp.trim() : null
    const line = Number.isInteger(sym.line) ? sym.line : null
    const endLine = Number.isInteger(sym.end_line) ? sym.end_line : (Number.isInteger(sym.endLine) ? sym.endLine : line)
    const entry = { nodeId: symPath, name: symName, fingerprint, line, endLine }
    byNodeId.set(symPath, entry)
    if (symName) byName.set(symName, entry)
  }

  if (Array.isArray(res?.anchors)) {
    for (const anchor of res.anchors) {
      if (!isPlainObject(anchor)) continue
      const aPath = typeof anchor.path === 'string' ? anchor.path : (typeof anchor.node_id === 'string' ? anchor.node_id : null)
      if (!aPath) continue
      const aBlob = typeof anchor.anchor_blob === 'string' && anchor.anchor_blob.trim()
        ? anchor.anchor_blob.trim()
        : (typeof anchor.fingerprint === 'string' && anchor.fingerprint.trim() ? anchor.fingerprint.trim() : null)
      if (aPath === filePath) {
        if (typeof anchor.exists === 'boolean') exists = anchor.exists
        if (aBlob) fileFingerprint = aBlob
      } else if (aPath.startsWith(`${filePath}#`)) {
        const symName = aPath.slice(filePath.length + 1)
        if (anchor.exists !== false) {
          const line = Number.isInteger(anchor.line) ? anchor.line : null
          const endLine = Number.isInteger(anchor.end_line) ? anchor.end_line : (Number.isInteger(anchor.endLine) ? anchor.endLine : line)
          const entry = { nodeId: aPath, name: symName, fingerprint: aBlob, line, endLine }
          byNodeId.set(aPath, entry)
          byName.set(symName, entry)
        }
      }
    }
  }

  const possiblyTruncated = rawSymbols.length >= FILE_LINKS_LIMIT
    || (rawSymbols.length === 0 && !Array.isArray(tech?.symbols) && !Array.isArray(res?.anchors))

  return {
    repoId: typeof res?.repo_id === 'string' && res.repo_id.trim() ? res.repo_id.trim() : null,
    head: typeof res?.head === 'string' && res.head.trim() ? res.head.trim() : null,
    root: typeof res?.root === 'string' && res.root.trim() ? res.root.trim() : null,
    shallow: res?.shallow === true,
    confirmable: res?.confirmable !== false && res?.shallow !== true,
    exists,
    fileFingerprint,
    byNodeId,
    byName,
    possiblyTruncated,
  }
}

function extractSymbolProbe(res, nodeId, symbolName) {
  const tech = isPlainObject(res?.technical_bundle) ? res.technical_bundle : null
  const exists = res?.exists === true || tech?.exists === true
  if (!exists) return null
  const rawFp = res?.anchor_blob ?? tech?.blob ?? res?.fingerprint ?? null
  const fingerprint = typeof rawFp === 'string' && rawFp.trim() ? rawFp.trim() : null
  const line = Number.isInteger(tech?.line) ? tech.line : (Number.isInteger(res?.line) ? res.line : null)
  const endLine = Number.isInteger(tech?.end_line)
    ? tech.end_line
    : (Number.isInteger(res?.end_line) ? res.end_line : (Number.isInteger(res?.endLine) ? res.endLine : line))
  return { nodeId, name: symbolName, fingerprint, line, endLine }
}

function buildLinksParams(repoRoot, targetPath, extra = {}) {
  return {
    ...(repoRoot ? { cwd: repoRoot } : {}),
    path: targetPath,
    ...extra,
  }
}

function parseLineRange(symbolName) {
  const match = typeof symbolName === 'string' ? LINE_RANGE_RE.exec(symbolName) : null
  if (!match) return null
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : start
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null
  return { start, end }
}

const FULL_REPO_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const runGit = promisify(execFile)

// Mirror code-map/core/src/scan.rs repo_id even when the optional Rust bridge
// is off. Git must not discover a checkout above this Board's connected root.
async function projectRepoId(root) {
  const env = egdeskGitEnv({ PATH: process.env.PATH, HOME: process.env.HOME,
    GIT_CEILING_DIRECTORIES: path.dirname(root), GIT_ALLOW_PROTOCOL: '' })
  const git = async (...args) => (await runGit('git', [
    '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'safe.bareRepository=explicit', ...args,
  ], { cwd: root, env, timeout: 3000, maxBuffer: 256 * 1024, windowsHide: true })).stdout.trim()
  if (await git('rev-parse', '--show-toplevel', '--is-shallow-repository') !== root + '\nfalse') return null
  const roots = (await git('rev-list', '--max-parents=0', 'HEAD')).split(/\s+/)
  return roots.every(id => FULL_REPO_ID.test(id)) ? roots.sort()[0] : null
}

// Reject symlinks and nested checkouts, including submodules. Check each
// directory before looking below it, even when a map is unavailable.
async function projectFile(root, file) {
  const segments = file.split('/')
  const name = segments.pop()
  let dir = root
  for (const segment of segments) {
    dir = path.join(dir, segment)
    if (!(await lstat(dir)).isDirectory()) return null
    try { await lstat(path.join(dir, '.git')); return null }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  const target = await lstat(path.join(dir, name))
  return target.isFile() ? target : null
}

// The project itself must be a checkout. Linked worktrees use a marker file.
async function checkoutMarker(root) {
  if (await realpath(root) !== root) return null
  const marker = await lstat(path.join(root, '.git'))
  return marker.isDirectory() || marker.isFile() ? marker : null
}

async function probeCodeLinkFile({ repoRoot, file, codeMap, expectedRepoId }) {
  const unavailable = { code: 'CODE_LINK_UNAVAILABLE' }
  if (!repoRoot || normalizeRepoRoot(repoRoot) !== repoRoot ||
      !file || normalizeRepoRelativeFilePath(file) !== file || /^(?:[a-z][a-z0-9+.-]*:)|[?]|%(?:2e|2f|5c)/i.test(file) ||
      file.split('/').some(part => part.toLowerCase() === '.git')) return unavailable

  const marker = await checkoutMarker(repoRoot).catch(() => null)
  if (!marker) return unavailable
  const target = await projectFile(repoRoot, file).catch(() => null)
  if (!target && !expectedRepoId) return unavailable
  const active = target && resolveCodeMapObject(codeMap)
  let live
  if (active) {
    try {
      live = await active.links(buildLinksParams(repoRoot, file, { includeBundles: !!expectedRepoId, limit: FILE_LINKS_LIMIT }))
    } catch { /* A missing map can still leave a verifiable project file. */ }
  }
  if (live && (live.root !== repoRoot || live.shallow !== false || live.confirmable === false ||
      (live.path !== undefined && live.path !== file))) return unavailable
  const repoId = live ? live.repo_id : await projectRepoId(repoRoot).catch(() => null)
  if (typeof repoId !== 'string' || !FULL_REPO_ID.test(repoId)) return unavailable
  if (expectedRepoId && repoId !== expectedRepoId) return { code: 'CODE_LINK_OTHER_REPO' }
  if (!target) return unavailable
  return { repoId, live, active, marker, target }
}

// Recheck the checkout and regular file after both the map/Git probe and
// the Board lookup. Neither a replacement nor a new symlink may inherit a hit.
export async function resolveCodeLinkFile({ repoRoot, filePath, codeMap, isProjectCurrent }) {
  const probe = await probeCodeLinkFile({ repoRoot, file: filePath, codeMap })
  if (probe.code) return probe
  if (!await isProjectCurrent()) return { code: 'CODE_LINK_NO_PROJECT' }
  const same = (a, b) => b && a.dev === b.dev && a.ino === b.ino && (!a.isFile() || a.ctimeMs === b.ctimeMs)
  const marker = await checkoutMarker(repoRoot).catch(() => null)
  if (!same(probe.marker, marker) || !same(probe.target, await projectFile(repoRoot, filePath).catch(() => null))) {
    return { code: 'CODE_LINK_UNAVAILABLE' }
  }
  return { repoId: probe.repoId }
}

// One stored link and one server-resolved Board project. Never consult the
// first mounted root, a remembered checkout, or a caller-supplied node path.
export async function resolveCodeLinkLocation({ link, repoRoot, codeMap }) {
  const unavailable = { code: 'CODE_LINK_UNAVAILABLE' }
  if (!FULL_REPO_ID.test(link.repoId)) return unavailable
  const file = link.filePath
  const result = await probeCodeLinkFile({ repoRoot, file, codeMap, expectedRepoId: link.repoId })
  if (result.code) return result
  const { repoId, live, active } = result

  // Only a live, exact fingerprint may supply a line. A stale or deleted
  // symbol can still lead to the verified file, never to its previous line.
  if (!live || link.status !== 'active' || !link.fingerprint || !link.symbolName ||
      link.nodeId !== file + '#' + link.symbolName) return { line: null }
  const snap = extractFileSnapshot(live, file)
  if (!snap.exists) return { line: null }
  const range = parseLineRange(link.symbolName)
  let anchor = range ? { line: range.start, fingerprint: snap.fileFingerprint } : snap.byNodeId.get(link.nodeId)
  if (!anchor && snap.possiblyTruncated) {
    try {
      const probe = await active.links(buildLinksParams(repoRoot, link.nodeId, { includeBundles: true }))
      if (probe?.root !== repoRoot || probe.repo_id !== repoId || probe.shallow !== false ||
          probe.confirmable === false || probe.path !== link.nodeId) return unavailable
      anchor = extractSymbolProbe(probe, link.nodeId, link.symbolName)
    } catch { return { line: null } }
  }
  return { line: anchor?.fingerprint === link.fingerprint && Number.isSafeInteger(anchor.line) && anchor.line > 0 ? anchor.line : null }
}

/**
 * Derive seed candidate mappings from an ontology graph's existing concepts:
 * - Filters `DEFAULT_EGDESK_CONCEPT_MAPPINGS` to concepts that actually exist in `graph.nodes`
 * - Optionally includes concepts' own `path` (`source_path`) as `documented_in` links
 */
export function deriveSeedMappingsFromGraph(graph, { includeCoreMappings = true, includeSourcePaths = false } = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const conceptIds = new Set()
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string' || !node.id) continue
    if (node.prohibited === true || node.private === true || node.hidden === true || Boolean(node.secret)) continue
    conceptIds.add(node.id)
  }

  const out = []
  const seen = new Set()
  const pushUnique = entry => {
    if (!conceptIds.has(entry.conceptId)) return
    const key = `${entry.conceptId}\0${entry.filePath}\0${entry.symbolName ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(entry)
  }

  if (includeCoreMappings) {
    for (const item of DEFAULT_EGDESK_CONCEPT_MAPPINGS) {
      pushUnique({ ...item })
    }
  }

  if (includeSourcePaths) {
    for (const node of nodes) {
      if (!node || !conceptIds.has(node.id)) continue
      const rel = normalizeRepoRelativeFilePath(node.path ?? node.sourcePath ?? null)
      if (!rel) continue
      pushUnique({
        conceptId: node.id,
        filePath: rel,
        relation: 'documented_in',
        note: 'Ontology concept source document',
      })
    }
  }

  return out
}

/**
 * Reconcile stored `ontology_code_links` for the given repository and optional file paths against
 * live fingerprints reported by the Rust `code-map` bridge.
 *
 * - Changed or missing anchors transition to `stale` (`reason: 'codemap_reconcile'`).
 * - Previously stale anchors whose fingerprint matches again recover to `active`.
 * - If `codeMap` is disabled or errors out, returns `{ ok: false, ... }` and leaves the store untouched.
 */
export async function reconcileCodeLinksForFiles({
  store,
  codeMap,
  repoRoot = null,
  filePaths = null,
  repoId = null,
  now = undefined,
} = {}) {
  const empty = (ok, extra = {}) => ({
    ok,
    repoId: extra.repoId ?? null,
    head: extra.head ?? null,
    evaluatedFiles: [],
    evaluatedCount: 0,
    markedStaleCount: 0,
    recoveredCount: 0,
    staleIds: [],
    recoveredIds: [],
    errors: [],
    ...extra,
  })

  if (!store || typeof store.listCodeLinks !== 'function' || typeof store.markCodeLinksStale !== 'function') {
    return empty(false, { reason: 'store_unavailable', code: 'ONTOLOGY_STORE_UNAVAILABLE' })
  }

  const activeCodeMap = resolveCodeMapObject(codeMap)
  if (!activeCodeMap) {
    return empty(false, { reason: 'codemap_unavailable', code: 'CODEMAP_UNAVAILABLE' })
  }

  const normalizedRoot = normalizeRepoRoot(repoRoot)
  if (normalizedRoot === undefined) {
    return empty(false, { reason: 'invalid_repo_root', code: 'INVALID_CODE_LINK_PATH' })
  }

  let normalizedFiles = null
  if (filePaths !== undefined && filePaths !== null) {
    if (!Array.isArray(filePaths)) {
      return empty(false, { reason: 'invalid_file_paths', code: 'INVALID_CODE_LINK' })
    }
    const dedup = new Set()
    for (const rawPath of filePaths) {
      const rel = normalizeRepoRelativeFilePath(rawPath, normalizedRoot)
      if (rel) dedup.add(rel)
    }
    normalizedFiles = [...dedup]
    if (normalizedFiles.length === 0) {
      return empty(true, { repoId: typeof repoId === 'string' && repoId ? repoId : null })
    }
  }

  const snapshotCache = new Map()
  let resolvedRepoId = typeof repoId === 'string' && repoId.trim() ? repoId.trim() : null
  let resolvedHead = null
  let effectiveRoot = normalizedRoot

  const fetchFileSnapshot = async targetFile => {
    if (snapshotCache.has(targetFile)) return snapshotCache.get(targetFile)
    const res = await activeCodeMap.links(
      buildLinksParams(effectiveRoot, targetFile, { includeBundles: true, limit: FILE_LINKS_LIMIT }),
    )
    const snap = extractFileSnapshot(res, targetFile)
    if (!resolvedRepoId && snap.repoId) resolvedRepoId = snap.repoId
    if (!resolvedHead && snap.head) resolvedHead = snap.head
    if (!effectiveRoot && snap.root && path.isAbsolute(snap.root)) effectiveRoot = snap.root
    snapshotCache.set(targetFile, snap)
    return snap
  }

  // Probe repoId via code-map first (without mutating store if code-map errors or fails).
  try {
    if (!resolvedRepoId) {
      if (normalizedFiles && normalizedFiles.length > 0) {
        await fetchFileSnapshot(normalizedFiles[0])
      } else {
        const repoRes = await activeCodeMap.links(buildLinksParams(effectiveRoot, ''))
        const repoSnap = extractFileSnapshot(repoRes, '')
        resolvedRepoId = repoSnap.repoId
        resolvedHead = repoSnap.head
        if (!effectiveRoot && repoSnap.root && path.isAbsolute(repoSnap.root)) effectiveRoot = repoSnap.root
      }
    }
  } catch (error) {
    return empty(false, {
      reason: 'codemap_error',
      code: safeErrorMessage(error),
      errors: [{ stage: 'probe', code: safeErrorMessage(error) }],
    })
  }

  if (!resolvedRepoId) {
    return empty(false, { reason: 'repo_id_unavailable', code: 'CODEMAP_REPO_ID_UNAVAILABLE' })
  }

  let repoLinks
  try {
    repoLinks = store.listCodeLinks({ repoId: resolvedRepoId, includeStale: true })
  } catch (error) {
    return empty(false, {
      repoId: resolvedRepoId,
      head: resolvedHead,
      reason: 'store_error',
      code: safeErrorMessage(error),
    })
  }

  const filterSet = normalizedFiles ? new Set(normalizedFiles) : null
  const byFile = new Map()
  for (const link of repoLinks) {
    if (!link || typeof link.filePath !== 'string') continue
    if (filterSet && !filterSet.has(link.filePath)) continue
    let list = byFile.get(link.filePath)
    if (!list) { list = []; byFile.set(link.filePath, list) }
    list.push(link)
  }

  if (byFile.size === 0) {
    return empty(true, { repoId: resolvedRepoId, head: resolvedHead })
  }

  const evaluatedFiles = []
  const staleIds = []
  const recoveredIds = []
  const errors = []
  let evaluatedCount = 0
  let markedStaleCount = 0
  let recoveredCount = 0

  for (const [filePath, linksForFile] of byFile) {
    let snap
    try {
      snap = await fetchFileSnapshot(filePath)
    } catch (error) {
      errors.push({ filePath, code: safeErrorMessage(error) })
      continue
    }

    const fingerprints = Object.create(null)
    let fileProbeFailed = false

    if (!snap.exists) {
      fingerprints[filePath] = null
      for (const link of linksForFile) {
        fingerprints[link.nodeId] = null
      }
    } else {
      for (const link of linksForFile) {
        if (link.symbolName === null) {
          fingerprints[link.nodeId] = snap.fileFingerprint ?? null
          continue
        }
        if (LINE_RANGE_RE.test(link.symbolName)) {
          if (snap.byNodeId.has(link.nodeId)) {
            fingerprints[link.nodeId] = snap.byNodeId.get(link.nodeId).fingerprint ?? null
          } else if (snap.fileFingerprint) {
            fingerprints[link.nodeId] = snap.fileFingerprint
          }
          continue
        }

        let sym = snap.byNodeId.get(link.nodeId) ?? snap.byName.get(link.symbolName) ?? null
        if ((!sym || sym.fingerprint === null) && (snap.possiblyTruncated || (sym && sym.fingerprint === null))) {
          try {
            const symRes = await activeCodeMap.links(
              buildLinksParams(effectiveRoot, link.nodeId, { includeBundles: true }),
            )
            sym = extractSymbolProbe(symRes, link.nodeId, link.symbolName)
          } catch (error) {
            errors.push({ filePath, nodeId: link.nodeId, code: safeErrorMessage(error) })
            fileProbeFailed = true
            break
          }
        }
        fingerprints[link.nodeId] = sym?.fingerprint ?? null
      }
    }

    if (fileProbeFailed) continue

    const entries = Object.entries(fingerprints)
    if (entries.length === 0) continue

    try {
      for (let i = 0; i < entries.length; i += MAX_FINGERPRINT_BATCH) {
        const chunk = Object.fromEntries(entries.slice(i, i + MAX_FINGERPRINT_BATCH))
        const res = store.markCodeLinksStale(
          { repoId: resolvedRepoId, filePath, fingerprints: chunk, reason: 'codemap_reconcile' },
          now !== undefined ? { now } : undefined,
        )
        evaluatedCount += res.evaluatedCount
        markedStaleCount += res.markedStaleCount
        recoveredCount += res.recoveredCount
        staleIds.push(...res.staleIds)
        recoveredIds.push(...res.recoveredIds)
      }
      evaluatedFiles.push(filePath)
    } catch (error) {
      errors.push({ filePath, code: safeErrorMessage(error) })
    }
  }

  return {
    ok: errors.length === 0,
    repoId: resolvedRepoId,
    head: resolvedHead,
    evaluatedFiles,
    evaluatedCount,
    markedStaleCount,
    recoveredCount,
    staleIds,
    recoveredIds,
    errors,
  }
}

function normalizeMappingEntries(mappings, repoRoot) {
  const expanded = []
  for (const raw of mappings) {
    if (!isPlainObject(raw)) continue
    const conceptId = typeof raw.conceptId === 'string' ? raw.conceptId.trim() : ''
    if (!conceptId) continue
    const rawNodeId = typeof raw.nodeId === 'string' ? raw.nodeId.trim() : (typeof raw.anchor === 'string' ? raw.anchor.trim() : '')
    let filePart = typeof raw.filePath === 'string' ? raw.filePath.trim() : ''
    let symPart = typeof raw.symbolName === 'string' && raw.symbolName.trim() ? raw.symbolName.trim() : null
    if (!filePart && rawNodeId) {
      const hashIdx = rawNodeId.indexOf('#')
      filePart = hashIdx >= 0 ? rawNodeId.slice(0, hashIdx) : rawNodeId
      if (symPart === null && hashIdx >= 0) symPart = rawNodeId.slice(hashIdx + 1) || null
    }
    const filePath = normalizeRepoRelativeFilePath(filePart, repoRoot)
    const base = {
      conceptId,
      rawFilePath: filePart,
      filePath,
      relation: typeof raw.relation === 'string' && raw.relation.trim() ? raw.relation.trim() : 'implemented_in',
      note: typeof raw.note === 'string' ? raw.note : null,
      source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : 'code-map',
      confirmation: raw.confirmation,
      basis: raw.basis,
      commitSha: raw.commitSha ?? raw.commit,
      declaredBy: raw.declaredBy,
    }
    if (Array.isArray(raw.symbols) && raw.symbols.length > 0) {
      for (const s of raw.symbols) {
        if (typeof s === 'string' && s.trim()) expanded.push({ ...base, symbolName: s.trim() })
      }
    } else {
      expanded.push({ ...base, symbolName: symPart })
    }
  }
  return expanded
}

/**
 * Verify candidate concept-to-code mappings against Rust `code-map` and register only
 * actually existing file/symbol anchors in `ontology_code_links`.
 *
 * - Missing concepts, files, or symbols are never fabricated; they are returned in `skipped`.
 * - When `confirmation === 'confirmed'`, both non-empty `basis` and valid git `commitSha` are required.
 */
export async function seedCodeLinksFromCodeMap({
  store,
  codeMap,
  repoRoot = null,
  mappings = null,
  declaredBy = null,
  commitSha = null,
  confirmation = 'proposed',
  basis = null,
  dryRun = false,
  includeSourcePaths = false,
  now = undefined,
} = {}) {
  if (confirmation !== 'proposed' && confirmation !== 'confirmed') {
    throw syncError('INVALID_CODE_LINK', 'confirmation must be proposed or confirmed', 400)
  }
  if (confirmation === 'confirmed') {
    if (typeof basis !== 'string' || !basis.trim()) {
      throw syncError('CODE_LINK_BASIS_REQUIRED', 'Confirmed code links require a non-empty basis', 400)
    }
    if (typeof commitSha !== 'string' || !COMMIT_SHA_RE.test(commitSha.trim())) {
      throw syncError('CODE_LINK_COMMIT_REQUIRED', 'Confirmed code links require a valid commitSha', 400)
    }
  }

  if (!store || typeof store.readGraph !== 'function' || typeof store.upsertCodeLink !== 'function') {
    return {
      ok: false,
      dryRun: Boolean(dryRun),
      reason: 'store_unavailable',
      code: 'ONTOLOGY_STORE_UNAVAILABLE',
      repoId: null,
      commitSha: null,
      created: [],
      updated: [],
      skipped: [],
      errors: [],
    }
  }

  const activeCodeMap = resolveCodeMapObject(codeMap)
  if (!activeCodeMap) {
    return {
      ok: false,
      dryRun: Boolean(dryRun),
      reason: 'codemap_unavailable',
      code: 'CODEMAP_UNAVAILABLE',
      repoId: null,
      commitSha: null,
      created: [],
      updated: [],
      skipped: [],
      errors: [],
    }
  }

  const normalizedRoot = normalizeRepoRoot(repoRoot)
  if (normalizedRoot === undefined) {
    return {
      ok: false,
      dryRun: Boolean(dryRun),
      reason: 'invalid_repo_root',
      code: 'INVALID_CODE_LINK_PATH',
      repoId: null,
      commitSha: null,
      created: [],
      updated: [],
      skipped: [],
      errors: [],
    }
  }

  const graph = store.readGraph()
  if (!graph || !Array.isArray(graph.nodes)) {
    throw syncError('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409)
  }

  const conceptIds = new Set(graph.nodes.map(n => n?.id).filter(Boolean))
  const rawMappings = Array.isArray(mappings)
    ? mappings
    : deriveSeedMappingsFromGraph(graph, { includeCoreMappings: true, includeSourcePaths })
  const candidates = normalizeMappingEntries(rawMappings, normalizedRoot)

  // Validate per-entry confirmation requirements up front before touching the store.
  for (const entry of candidates) {
    const entryConf = entry.confirmation ?? confirmation
    if (entryConf !== 'proposed' && entryConf !== 'confirmed') {
      throw syncError('INVALID_CODE_LINK', 'confirmation must be proposed or confirmed', 400)
    }
    if (entryConf === 'confirmed') {
      const entryBasis = entry.basis ?? basis
      const entryCommit = entry.commitSha ?? commitSha
      if (typeof entryBasis !== 'string' || !entryBasis.trim()) {
        throw syncError('CODE_LINK_BASIS_REQUIRED', 'Confirmed code links require a non-empty basis', 400)
      }
      if (typeof entryCommit !== 'string' || !COMMIT_SHA_RE.test(entryCommit.trim())) {
        throw syncError('CODE_LINK_COMMIT_REQUIRED', 'Confirmed code links require a valid commitSha', 400)
      }
    }
  }

  const snapshotCache = new Map()
  let resolvedRepoId = null
  let resolvedHead = null
  let resolvedConfirmable = true
  let effectiveRoot = normalizedRoot

  const getFileSnapshot = async targetFile => {
    if (snapshotCache.has(targetFile)) return snapshotCache.get(targetFile)
    const res = await activeCodeMap.links(
      buildLinksParams(effectiveRoot, targetFile, { includeBundles: true, limit: FILE_LINKS_LIMIT }),
    )
    const snap = extractFileSnapshot(res, targetFile)
    if (!resolvedRepoId && snap.repoId) resolvedRepoId = snap.repoId
    if (!resolvedHead && snap.head) resolvedHead = snap.head
    if (!snap.confirmable) resolvedConfirmable = false
    if (!effectiveRoot && snap.root && path.isAbsolute(snap.root)) effectiveRoot = snap.root
    snapshotCache.set(targetFile, snap)
    return snap
  }

  const created = []
  const updated = []
  const skipped = []
  const errors = []
  const seenKeys = new Set()

  for (const entry of candidates) {
    if (!conceptIds.has(entry.conceptId)) {
      skipped.push({
        conceptId: entry.conceptId,
        filePath: entry.filePath ?? entry.rawFilePath,
        symbolName: entry.symbolName,
        reason: 'concept_not_found',
      })
      continue
    }
    if (!entry.filePath) {
      skipped.push({
        conceptId: entry.conceptId,
        filePath: entry.rawFilePath,
        symbolName: entry.symbolName,
        reason: 'invalid_file_path',
      })
      continue
    }

    const dedupKey = `${entry.conceptId}\0${entry.filePath}\0${entry.symbolName ?? ''}`
    if (seenKeys.has(dedupKey)) continue
    seenKeys.add(dedupKey)

    let snap
    try {
      snap = await getFileSnapshot(entry.filePath)
    } catch (error) {
      errors.push({
        conceptId: entry.conceptId,
        filePath: entry.filePath,
        symbolName: entry.symbolName,
        code: safeErrorMessage(error),
      })
      continue
    }

    if (!snap.exists) {
      skipped.push({
        conceptId: entry.conceptId,
        filePath: entry.filePath,
        symbolName: entry.symbolName,
        reason: 'file_not_found',
      })
      continue
    }

    const repoId = snap.repoId ?? resolvedRepoId
    if (!repoId) {
      skipped.push({
        conceptId: entry.conceptId,
        filePath: entry.filePath,
        symbolName: entry.symbolName,
        reason: 'repo_id_unavailable',
      })
      continue
    }

    let nodeId = entry.filePath
    let symbolName = null
    let fingerprint = snap.fileFingerprint
    let line = null
    let endLine = null

    if (entry.symbolName !== null) {
      if (LINE_RANGE_RE.test(entry.symbolName)) {
        const range = parseLineRange(entry.symbolName)
        if (!range) {
          skipped.push({
            conceptId: entry.conceptId,
            filePath: entry.filePath,
            symbolName: entry.symbolName,
            reason: 'invalid_line_range',
          })
          continue
        }
        nodeId = `${entry.filePath}#${entry.symbolName}`
        symbolName = entry.symbolName
        line = range.start
        endLine = range.end
      } else {
        const expectedNodeId = `${entry.filePath}#${entry.symbolName}`
        let sym = snap.byNodeId.get(expectedNodeId) ?? snap.byName.get(entry.symbolName) ?? null
        if ((!sym || sym.fingerprint === null) && (snap.possiblyTruncated || (sym && sym.fingerprint === null))) {
          try {
            const symRes = await activeCodeMap.links(
              buildLinksParams(effectiveRoot, expectedNodeId, { includeBundles: true }),
            )
            sym = extractSymbolProbe(symRes, expectedNodeId, entry.symbolName)
          } catch (error) {
            errors.push({
              conceptId: entry.conceptId,
              filePath: entry.filePath,
              symbolName: entry.symbolName,
              code: safeErrorMessage(error),
            })
            continue
          }
        }
        if (!sym) {
          skipped.push({
            conceptId: entry.conceptId,
            filePath: entry.filePath,
            symbolName: entry.symbolName,
            reason: 'symbol_not_found',
          })
          continue
        }
        nodeId = sym.nodeId
        symbolName = sym.name ?? entry.symbolName
        fingerprint = sym.fingerprint ?? snap.fileFingerprint
        line = sym.line
        endLine = sym.endLine
      }
    }

    const entryConf = entry.confirmation ?? confirmation
    const entryBasis = entry.basis ?? basis
    const entryCommit = entry.commitSha ?? commitSha ?? (entryConf === 'proposed' ? resolvedHead : null)
    const entryDeclaredBy = entry.declaredBy ?? declaredBy

    if (entryConf === 'confirmed' && !resolvedConfirmable) {
      skipped.push({
        conceptId: entry.conceptId,
        filePath: entry.filePath,
        symbolName,
        reason: 'repo_not_confirmable',
      })
      continue
    }

    const payload = {
      conceptId: entry.conceptId,
      repoId,
      nodeId,
      filePath: entry.filePath,
      ...(symbolName !== null ? { symbolName } : {}),
      ...(fingerprint ? { fingerprint } : {}),
      relation: entry.relation,
      ...(entry.note !== null ? { note: entry.note } : {}),
      source: entry.source,
      confirmation: entryConf,
      ...(entryBasis ? { basis: entryBasis } : {}),
      ...(entryCommit ? { commitSha: entryCommit } : {}),
      ...(entryDeclaredBy ? { declaredBy: entryDeclaredBy } : {}),
    }

    // Use the same classification on a preview and on the row actually found
    // under the store's write lock. Reconciliation compares the old fingerprint.
    const keep = existing => {
      const reason = existing.confirmation === 'confirmed' ? 'already_confirmed'
        : existing.source !== 'code-map' ? 'manual_link'
          : existing.fingerprint !== (fingerprint ?? null) ? 'fingerprint_changed' : 'unchanged'
      skipped.push({ conceptId: entry.conceptId, filePath: entry.filePath, symbolName, reason })
    }
    if (dryRun) {
      let existing = null
      if (typeof store.listCodeLinks === 'function') {
        const currentLinks = store.listCodeLinks({
          conceptId: entry.conceptId,
          repoId,
          filePath: entry.filePath,
          includeStale: true,
        })
        existing = currentLinks.find(link => link.nodeId === nodeId) ?? null
      }
      const preview = { ...payload, line, endLine, dryRun: true }
      if (existing && entryConf === 'proposed') keep(existing)
      else if (existing) updated.push({ ...preview, id: existing.id })
      else created.push(preview)
      continue
    }

    try {
      const upsertOpts = {
        createOnly: entryConf === 'proposed',
        ...(effectiveRoot ? { repoRoot: effectiveRoot } : {}),
        ...(now !== undefined ? { now } : {}),
      }
      const res = store.upsertCodeLink(payload, upsertOpts)
      const record = { ...res.link, line, endLine }
      if (!res.created && res.updated === false) keep(res.link)
      else if (res.created) created.push(record)
      else updated.push(record)
    } catch (error) {
      errors.push({
        conceptId: entry.conceptId,
        filePath: entry.filePath,
        symbolName,
        code: safeErrorMessage(error),
      })
    }
  }

  return {
    ok: errors.length === 0,
    dryRun: Boolean(dryRun),
    repoId: resolvedRepoId,
    commitSha: commitSha ?? resolvedHead ?? null,
    created,
    updated,
    skipped,
    errors,
    counts: {
      created: created.length,
      updated: updated.length,
      skipped: skipped.length,
      errors: errors.length,
    },
  }
}

/**
 * Read-only list of code links, optionally enriched with live line range and anchor existence
 * (`anchorState: 'current' | 'stale' | 'missing' | 'unverified'`) ONLY when `codeMap` is active.
 * When `codeMap` is disabled or unavailable, returns the exact unmodified `store.listCodeLinks(...)` array.
 */
export async function enrichCodeLinks({
  store,
  codeMap,
  conceptId = undefined,
  repoId = undefined,
  filePath = undefined,
  includeStale = true,
  repoRoot = null,
} = {}) {
  if (!store || typeof store.listCodeLinks !== 'function') {
    throw syncError('ONTOLOGY_STORE_UNAVAILABLE', 'Ontology storage is unavailable', 503)
  }

  const links = store.listCodeLinks({ conceptId, repoId, filePath, includeStale })
  const activeCodeMap = resolveCodeMapObject(codeMap)
  if (!activeCodeMap || links.length === 0) {
    return links
  }

  const normalizedRoot = normalizeRepoRoot(repoRoot)
  if (normalizedRoot === undefined) {
    return links.map(link => ({
      ...link,
      anchorState: 'unverified',
      anchorExists: null,
      line: null,
      endLine: null,
      lineRange: null,
      currentFingerprint: null,
    }))
  }

  const snapshotCache = new Map()
  let liveRepoId = null
  let effectiveRoot = normalizedRoot

  const fetchSnapshot = async targetFile => {
    if (snapshotCache.has(targetFile)) return snapshotCache.get(targetFile)
    try {
      const res = await activeCodeMap.links(
        buildLinksParams(effectiveRoot, targetFile, { includeBundles: true, limit: FILE_LINKS_LIMIT }),
      )
      const snap = extractFileSnapshot(res, targetFile)
      if (!liveRepoId && snap.repoId) liveRepoId = snap.repoId
      if (!effectiveRoot && snap.root && path.isAbsolute(snap.root)) effectiveRoot = snap.root
      snapshotCache.set(targetFile, { ok: true, snap })
      return { ok: true, snap }
    } catch {
      const failed = { ok: false, snap: null }
      snapshotCache.set(targetFile, failed)
      return failed
    }
  }

  // Probe the active checkout's repo_id using the first file (avoids an extra RPC on single-file queries).
  const firstProbe = await fetchSnapshot(links[0].filePath)
  if (!firstProbe.ok && !liveRepoId) {
    return links.map(link => ({
      ...link,
      anchorState: 'unverified',
      anchorExists: null,
      line: null,
      endLine: null,
      lineRange: null,
      currentFingerprint: null,
    }))
  }

  const enriched = []
  for (const link of links) {
    if (liveRepoId && link.repoId !== liveRepoId) {
      enriched.push({
        ...link,
        anchorState: 'unverified',
        anchorExists: null,
        line: null,
        endLine: null,
        lineRange: null,
        currentFingerprint: null,
      })
      continue
    }

    const fetched = await fetchSnapshot(link.filePath)
    if (!fetched.ok || !fetched.snap) {
      enriched.push({
        ...link,
        anchorState: 'unverified',
        anchorExists: null,
        line: null,
        endLine: null,
        lineRange: null,
        currentFingerprint: null,
      })
      continue
    }

    const snap = fetched.snap
    if (!snap.exists) {
      enriched.push({
        ...link,
        anchorState: 'missing',
        anchorExists: false,
        line: null,
        endLine: null,
        lineRange: null,
        currentFingerprint: null,
      })
      continue
    }

    if (link.symbolName === null) {
      const currentFp = snap.fileFingerprint
      const anchorState = !link.fingerprint || !currentFp
        ? 'unverified'
        : (link.fingerprint === currentFp ? 'current' : 'stale')
      enriched.push({
        ...link,
        anchorState,
        anchorExists: true,
        line: null,
        endLine: null,
        lineRange: null,
        currentFingerprint: currentFp,
      })
      continue
    }

    const lineRange = parseLineRange(link.symbolName)
    if (lineRange) {
      const currentFp = snap.byNodeId.get(link.nodeId)?.fingerprint ?? snap.fileFingerprint
      const anchorState = !link.fingerprint || !currentFp
        ? 'unverified'
        : (link.fingerprint === currentFp ? 'current' : 'stale')
      enriched.push({
        ...link,
        anchorState,
        anchorExists: true,
        line: lineRange.start,
        endLine: lineRange.end,
        lineRange,
        currentFingerprint: currentFp,
      })
      continue
    }

    let sym = snap.byNodeId.get(link.nodeId) ?? snap.byName.get(link.symbolName) ?? null
    if ((!sym || sym.fingerprint === null || sym.line === null) && (snap.possiblyTruncated || (sym && (sym.fingerprint === null || sym.line === null)))) {
      try {
        const symRes = await activeCodeMap.links(
          buildLinksParams(effectiveRoot, link.nodeId, { includeBundles: true }),
        )
        sym = extractSymbolProbe(symRes, link.nodeId, link.symbolName)
      } catch {
        enriched.push({
          ...link,
          anchorState: 'unverified',
          anchorExists: null,
          line: null,
          endLine: null,
          lineRange: null,
          currentFingerprint: null,
        })
        continue
      }
    }

    if (!sym) {
      enriched.push({
        ...link,
        anchorState: 'missing',
        anchorExists: false,
        line: null,
        endLine: null,
        lineRange: null,
        currentFingerprint: null,
      })
      continue
    }

    const currentFp = sym.fingerprint
    const anchorState = !link.fingerprint || !currentFp
      ? 'unverified'
      : (link.fingerprint === currentFp ? 'current' : 'stale')
    const line = Number.isInteger(sym.line) ? sym.line : null
    const endLine = Number.isInteger(sym.endLine) ? sym.endLine : line
    enriched.push({
      ...link,
      anchorState,
      anchorExists: true,
      line,
      endLine,
      lineRange: line !== null ? { start: line, end: endLine ?? line } : null,
      currentFingerprint: currentFp,
    })
  }

  return enriched
}
