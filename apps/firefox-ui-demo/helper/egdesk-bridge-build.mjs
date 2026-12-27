import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { open as openAsync, readFile as readFileAsync, realpath as realpathAsync } from 'node:fs/promises' // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Which helper build a running bridge is. The overlay sends the build it was
// installed with; /v1/state answers whether the running bridge is older or
// newer source (a bridge left running across an update).
export const OVERLAY_BUILD_HEADER = 'x-egdesk-overlay-build'
export const OVERLAY_BUILD_QUERY = 'overlayBuild'
export const BRIDGE_ENTRY = fileURLToPath(new URL('./codex-bridge-server.mjs', import.meta.url))

const BUILD_HASH = /^[a-f0-9]{64}$/
const MODULE_REFERENCE = [
  // import x from './a.mjs' · import './a.mjs' · export { x } from './a.mjs'
  /(?:\bfrom|\bimport)\s*['"](\.{1,2}\/[^'"\n]+)['"]/g,
  // import('./a.mjs') with a literal specifier
  /\bimport\s*\(\s*['"](\.{1,2}\/[^'"\n]+)['"]\s*\)/g,
  // new URL('./worker.mjs', import.meta.url): helper code started by path
  /\bnew URL\(\s*['"](\.{1,2}\/[^'"\n]+\.m?js)['"]\s*,\s*import\.meta\.url\s*\)/g,
]

const OPEN_LOCAL_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)

function isWithinRoot(name) {
  return Boolean(name) && name !== '..' && !name.startsWith('../') && !path.isAbsolute(name) && !name.includes('\0')
}

function readLocalFileSync(file, realRoot) {
  const fd = openSync(file, OPEN_LOCAL_FLAGS)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ELOOP' })
    const realFile = realpathSync(file)
    if (!realFile.startsWith(realRoot + path.sep)) throw Object.assign(new Error('symlink escapes helper root'), { code: 'ELOOP' })
    return readFileSync(fd, 'utf8')
  } finally {
    closeSync(fd)
  }
}

async function readLocalFileAsync(file, realRoot) {
  const fh = await openAsync(file, OPEN_LOCAL_FLAGS)
  try {
    const stat = await fh.stat()
    if (!stat.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'ELOOP' })
    const realFile = await realpathAsync(file)
    if (!realFile.startsWith(realRoot + path.sep)) throw Object.assign(new Error('symlink escapes helper root'), { code: 'ELOOP' })
    return await fh.readFile('utf8')
  } finally {
    await fh.close()
  }
}

export function localModuleReferences(source) {
  if (typeof source !== 'string') return []
  const found = new Set()
  for (const pattern of MODULE_REFERENCE) for (const match of source.matchAll(pattern)) found.add(match[1])
  return [...found]
}

// The helper modules the entry loads: its relative import graph, limited to
// the entry's directory. Packages and Node builtins are not helper source.
// Line endings are normalized so one checkout hashes the same on every OS.
export function bridgeSourceFiles(options = {}) {
  const { entry = BRIDGE_ENTRY, readFile = readFileSync } = options && typeof options === 'object' ? options : {}
  if (typeof entry !== 'string' || !entry || entry.includes('\0')) return []
  const resolvedEntry = path.resolve(entry)
  const root = path.dirname(resolvedEntry)
  let realRoot = null
  if (readFile === readFileSync) {
    try { realRoot = realpathSync(root) } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  }
  const files = new Map()
  const seen = new Set()
  const visit = file => {
    const name = path.relative(root, file).split(path.sep).join('/')
    if (seen.has(name) || !isWithinRoot(name)) return
    seen.add(name)
    let text
    try { text = readFile === readFileSync ? readLocalFileSync(file, realRoot) : readFile(file, 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    text = String(text).replace(/\r\n/g, '\n')
    files.set(name, text)
    for (const specifier of localModuleReferences(text)) visit(path.resolve(path.dirname(file), specifier))
  }
  visit(resolvedEntry)
  return [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, text]) => ({ name, text }))
}

export function computeBridgeBuildHash(options = {}) {
  const hash = createHash('sha256')
  for (const { name, text } of bridgeSourceFiles(options)) {
    const bytes = Buffer.from(text, 'utf8')
    hash.update(`${name}\0${bytes.length}\0`)
    hash.update(bytes)
  }
  return hash.digest('hex')
}

// Read once when the bridge starts. A failed read leaves buildHash null and
// keeps the bridge running; it never reports a mismatch it cannot know.
export function startBridgeBuild(options = {}) {
  const { now = Date.now, compute = computeBridgeBuildHash } = options && typeof options === 'object' ? options : {}
  if (process.env.EGDESK_PERF_FAST_BRIDGE_BOOT === 'on' && compute === computeBridgeBuildHash) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    return createDeferredBridgeBuild({ now })
  }
  let buildHash = null
  try {
    const value = compute()
    if (typeof value === 'string' && BUILD_HASH.test(value)) buildHash = value
  } catch {}
  return Object.freeze({ buildHash, startedAt: now() })
}

// EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN
const deferredBridgeBuilds = new WeakMap()

export async function bridgeSourceFilesAsync(options = {}) {
  const { entry = BRIDGE_ENTRY, readFile = readFileAsync, concurrency = 16 } = options && typeof options === 'object' ? options : {}
  if (typeof entry !== 'string' || !entry || entry.includes('\0')) return []
  const resolvedEntry = path.resolve(entry)
  const root = path.dirname(resolvedEntry)
  let realRoot = null
  if (readFile === readFileAsync) {
    try { realRoot = await realpathAsync(root) } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
  }
  const files = new Map()
  const seen = new Set()
  const queue = []
  let active = 0
  let firstError = null
  const limit = Number.isInteger(concurrency) && concurrency > 0 ? concurrency : 16
  const enqueue = file => {
    const name = path.relative(root, file).split(path.sep).join('/')
    if (seen.has(name) || !isWithinRoot(name)) return
    seen.add(name)
    queue.push({ file, name })
  }
  enqueue(resolvedEntry)
  await new Promise((resolve, reject) => {
    const pump = () => {
      if (firstError) {
        if (active === 0) reject(firstError)
        return
      }
      if (queue.length === 0 && active === 0) {
        resolve()
        return
      }
      while (!firstError && active < limit && queue.length > 0) {
        const { file, name } = queue.shift()
        active += 1
        Promise.resolve().then(() => (readFile === readFileAsync ? readLocalFileAsync(file, realRoot) : readFile(file, 'utf8'))).then(raw => {
          const text = String(raw).replace(/\r\n/g, '\n')
          files.set(name, text)
          for (const specifier of localModuleReferences(text)) enqueue(path.resolve(path.dirname(file), specifier))
        }, error => {
          if (error?.code !== 'ENOENT' && !firstError) firstError = error
        }).finally(() => {
          active -= 1
          pump()
        })
      }
    }
    pump()
  })
  return [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, text]) => ({ name, text }))
}

export async function computeBridgeBuildHashAsync(options = {}) {
  const hash = createHash('sha256')
  for (const { name, text } of await bridgeSourceFilesAsync(options)) {
    const bytes = Buffer.from(text, 'utf8')
    hash.update(`${name}\0${bytes.length}\0`)
    hash.update(bytes)
  }
  return hash.digest('hex')
}

export function createDeferredBridgeBuild(options = {}) {
  const { now = Date.now, compute = computeBridgeBuildHashAsync } = options && typeof options === 'object' ? options : {}
  const startedAt = now()
  let buildHash = null
  let pending = null
  const build = Object.freeze({
    get buildHash() { return buildHash },
    startedAt,
  })
  const start = () => {
    if (!pending) {
      pending = Promise.resolve().then(() => compute()).then(value => {
        if (typeof value === 'string' && BUILD_HASH.test(value)) buildHash = value
        return build
      }, () => build)
    }
    return pending
  }
  deferredBridgeBuilds.set(build, { start })
  return build
}

export function startDeferredBridgeBuild(build) {
  const control = deferredBridgeBuilds.get(build)
  return control ? control.start() : Promise.resolve(build)
}

export function waitForBridgeBuild(build) {
  return startDeferredBridgeBuild(build)
}
// EGDESK_PERF_FAST_BRIDGE_BOOT-END

// The overlay's expected build from the X-EGDesk-Overlay-Build header, or the
// overlayBuild query when a header cannot be sent. Anything else counts as
// not sent.
export function expectedOverlayBuild(headers = {}, searchParams = null) {
  const fromHeader = headers && typeof headers === 'object' && Object.hasOwn(headers, OVERLAY_BUILD_HEADER) ? headers[OVERLAY_BUILD_HEADER] : null
  const raw = fromHeader ?? searchParams?.get?.(OVERLAY_BUILD_QUERY) ?? null
  if (typeof raw !== 'string') return null
  const value = raw.trim().toLowerCase()
  return BUILD_HASH.test(value) ? value : null
}

export function bridgeBuildState(build, expected = null) {
  const buildHash = build?.buildHash ?? null
  return {
    buildHash,
    startedAt: build?.startedAt ?? null,
    sourceMismatch: Boolean(buildHash && expected && expected !== buildHash),
  }
}

// Which folder a bridge runs from, without telling the path.
export function bridgeFolderId(root = path.dirname(path.dirname(BRIDGE_ENTRY))) {
  return createHash('sha256').update('egdesk-bridge-folder-v1\0').update(realpathSync(root)).digest('hex')
}

// What an EG-Desk window opened without the launcher (its icon) needs to start this same bridge. Secrets are never written: a
// variable that carries one is left out, a path to one is kept. The window reads by the same two rules (EGDeskBridgePort.sys.mjs).
export const BRIDGE_START_RECORD = 'egdesk-bridge-start.json'
const START_ENV = /^(?:PATH|LANG|LC_[A-Z]+|CODEX_HOME|CLAUDE_CONFIG_DIR|EGDESK_[A-Z0-9_]+)$/
const START_ENV_NOT = /^EGDESK_(?:FIREFOX|QA)_|^EGDESK_ALLOW_FIREFOX_AUTO_UPDATE$|(?:KEY|TOKEN|SECRET|PASSWORD|NONCE|SESSION|CREDENTIALS?)$/
export function bridgeStartRecord({ profile, port, node, env = process.env, root = path.dirname(path.dirname(BRIDGE_ENTRY)), buildHash = computeBridgeBuildHash() }) {
  return { version: 1, profile, root, node, port, buildHash,
    env: Object.fromEntries(Object.entries(env).filter(([name, value]) => START_ENV.test(name) && !START_ENV_NOT.test(name) && typeof value === 'string' && !value.includes('\0')).sort(([a], [b]) => (a < b ? -1 : 1))) }
}
export function writeBridgeStartRecord(profile, options = {}) {
  const file = path.join(profile, 'chrome', 'resources', BRIDGE_START_RECORD), temp = `${file}.${process.pid}`
  try {
    writeFileSync(temp, JSON.stringify(bridgeStartRecord({ profile, ...options })) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temp, file)
  } catch (error) { rmSync(temp, { force: true }); rmSync(file, { force: true }); throw error }
}

// `node helper/egdesk-bridge-build.mjs` prints the hash of this checkout's
// helper source, the value an installed overlay sends as its expected build.
// `--start-record <profile>` writes the record above into that profile.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--start-record') {
    const [{ pinnedNodeExecutable }, { configuredBridgePort }] = await Promise.all([import('./egdesk-node-runtime.mjs'), import('./egdesk-bridge-ports.mjs')])
    writeBridgeStartRecord(process.argv[3], { node: pinnedNodeExecutable(), port: configuredBridgePort() })
  } else process.stdout.write(computeBridgeBuildHash() + '\n')
}
