import { lstatSync, realpathSync, watch as fsWatch } from 'node:fs'
import path from 'node:path'
import { relativeRootPath } from './egdesk-event-bus.mjs'

const ROOT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/
const positiveInt = (value, fallback, cap = 10000) => (Number.isSafeInteger(value) && value > 0 ? Math.min(value, cap) : fallback)
const nonNegativeMs = (value, fallback, cap = 60_000) => (Number.isFinite(value) && value >= 0 ? Math.min(Math.floor(value), cap) : fallback)

/**
 * RT-06 file watcher for connected roots only (folders the user opened in a
 * File Card through the native picker). Never watches arbitrary paths.
 *
 * Bounds: at most maxRoots distinct folders (later ones are refused and
 * counted), per-root debounce, at most maxEventsPerSecond published per root,
 * at most maxPendingPaths distinct paths waiting per root. Events carry the
 * opaque rootId and the root-relative path only, never the absolute path.
 *
 * createConnectedRootWatcher({ bus, owner }) -> { watchRoot({rootId, absolutePath}), unwatchRoot(rootId), snapshot(), close() }
 */
export function createConnectedRootWatcher(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const {
    bus, owner,
    watch = fsWatch, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now,
  } = opts
  const maxRoots = positiveInt(opts.maxRoots, 8, 256)
  const maxRootIdsPerFolder = positiveInt(opts.maxRootIdsPerFolder, 16, 256)
  const debounceMs = nonNegativeMs(opts.debounceMs, 250)
  const maxEventsPerSecond = positiveInt(opts.maxEventsPerSecond, 20, 10000)
  const maxPendingPaths = positiveInt(opts.maxPendingPaths, 64, 10000)
  if (!bus?.publish) throw new TypeError('Workflow event bus is required')
  if (typeof owner !== 'string' || !owner) throw new TypeError('An owner scope is required')
  const folders = new Map() // absolute folder -> { watcher, rootIds:Set, pending:Map, timer, window }
  const folderOfRoot = new Map()
  let dropped = 0
  let refused = 0
  let closed = false

  function flush(folder, entry) {
    entry.timer = null
    if (closed || folders.get(folder) !== entry) return
    const changes = [...entry.pending]
    entry.pending.clear()
    for (const [relativePath, change] of changes) {
      if (closed || folders.get(folder) !== entry) return
      const at = now()
      if (at - entry.window.start >= 1000) entry.window = { start: at, count: 0 }
      if (entry.window.count >= maxEventsPerSecond) { dropped += 1; continue }
      entry.window.count += 1
      for (const rootId of [...entry.rootIds]) {
        if (closed || folders.get(folder) !== entry || !entry.rootIds.has(rootId)) continue
        try { bus.publish({ topic: 'file.changed', owner, payload: { rootId, relativePath, change } }) }
        catch { dropped += 1 }
      }
    }
  }

  // What was already seen is told before a folder or a handle goes, not thrown away with the timer.
  function tellSeen(folder, entry) {
    if (!entry?.pending.size) return
    if (entry.timer) clearTimer(entry.timer)
    flush(folder, entry)
  }

  function observe(folder, entry, eventType, filename) {
    if (closed || folders.get(folder) !== entry || filename == null) return
    const raw = Buffer.isBuffer(filename) ? filename.toString('utf8') : typeof filename === 'string' ? filename : ''
    if (!raw || !raw.isWellFormed()) return
    const relativePath = relativeRootPath(raw.normalize('NFC').split(path.sep).join('/'))
    if (!relativePath) return
    if (!entry.pending.has(relativePath) && entry.pending.size >= maxPendingPaths) { dropped += 1; return }
    const change = eventType === 'rename' || entry.pending.get(relativePath) === 'rename' ? 'rename' : 'change'
    entry.pending.set(relativePath, change)
    // Trailing throttle, not a resettable debounce: constant writes still flush.
    if (!entry.timer) {
      entry.timer = setTimer(() => flush(folder, entry), debounceMs)
      entry.timer?.unref?.()
    }
  }

  function stopFolder(folder, expected = null) {
    const entry = folders.get(folder)
    if (!entry || (expected && entry !== expected)) return
    tellSeen(folder, entry)
    folders.delete(folder)
    if (entry.timer) clearTimer(entry.timer)
    entry.timer = null
    entry.pending.clear()
    for (const rootId of entry.rootIds) {
      if (folderOfRoot.get(rootId) === folder) folderOfRoot.delete(rootId)
    }
    try { entry.watcher.close() } catch {}
  }

  function watchRoot(input = {}) {
    if (closed) return false
    const { rootId, absolutePath } = input && typeof input === 'object' ? input : {}
    if (typeof rootId !== 'string' || !ROOT_ID_RE.test(rootId)) return false
    if (typeof absolutePath !== 'string' || !path.isAbsolute(absolutePath) || absolutePath.includes('\0')) return false
    let folder = path.resolve(absolutePath)
    if (watch === fsWatch) {
      try {
        const st = lstatSync(folder)
        if (st.isSymbolicLink() || !st.isDirectory()) { refused += 1; return false }
        folder = realpathSync.native(folder)
      } catch { refused += 1; return false }
    }
    const previousFolder = folderOfRoot.get(rootId) ?? null
    const existing = folders.get(folder)
    if (existing) {
      if (previousFolder && previousFolder !== folder) unwatchRoot(rootId)
      if (!existing.rootIds.has(rootId)) {
        existing.rootIds.add(rootId)
        folderOfRoot.set(rootId, folder)
        // The same folder picked many times keeps only its newest handles.
        if (existing.rootIds.size > maxRootIdsPerFolder) tellSeen(folder, existing)
        while (existing.rootIds.size > maxRootIdsPerFolder) {
          const oldest = existing.rootIds.values().next().value
          existing.rootIds.delete(oldest)
          if (folderOfRoot.get(oldest) === folder) folderOfRoot.delete(oldest)
        }
      }
      return true
    }
    const willFreePrevious = previousFolder !== null && previousFolder !== folder && folders.get(previousFolder)?.rootIds.size === 1
    if (folders.size >= maxRoots && !willFreePrevious) { refused += 1; return false }
    const entry = { watcher: null, rootIds: new Set([rootId]), pending: new Map(), timer: null, window: { start: 0, count: 0 } }
    try {
      const handle = watch(folder, { recursive: true, persistent: false, encoding: 'utf8' }, (eventType, filename) => observe(folder, entry, eventType, filename))
      if (!handle || typeof handle.close !== 'function') throw new TypeError('watcher must provide close()')
      entry.watcher = handle
      entry.watcher.on?.('error', () => stopFolder(folder, entry))
    } catch {
      try { entry.watcher?.close?.() } catch {}
      refused += 1
      return false
    }
    if (previousFolder && previousFolder !== folder) unwatchRoot(rootId)
    folders.set(folder, entry)
    folderOfRoot.set(rootId, folder)
    return true
  }

  function unwatchRoot(rootId) {
    const folder = folderOfRoot.get(rootId)
    if (!folder) return false
    const entry = folders.get(folder)
    tellSeen(folder, entry)
    folderOfRoot.delete(rootId)
    entry?.rootIds.delete(rootId)
    if (entry && !entry.rootIds.size) stopFolder(folder)
    return true
  }

  return {
    watchRoot, unwatchRoot,
    snapshot: () => ({ watchedRoots: folders.size, maxWatchedRoots: maxRoots, refusedRoots: refused, droppedFileEvents: dropped }),
    close() { for (const folder of [...folders.keys()]) stopFolder(folder); closed = true },
  }
}
