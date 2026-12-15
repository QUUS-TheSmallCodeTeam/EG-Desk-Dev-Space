// Round m (L161): a read-only description of the bridge's own SQLite stores (kind, user_version, tables and columns, indexes, row counts,
// the latest few rows' short fields) so the decision model can be offered "the database structure and its present state" as a candidate.
// Facts only, no judgment. Never writes: every file opens with readOnly, no PRAGMA that sets anything runs. Short fields pass maskSecrets.
// Served by GET /v1/introspect/db only while EGDESK_SCREEN_MAP=on (default off).
import { DatabaseSync } from 'node:sqlite'
import { lstatSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { maskSecrets } from './egdesk-secret-mask.mjs'

export const DB_INTROSPECT_SCHEMA = 'egdesk.db-introspect/1'
export const DB_INTROSPECT_LIMITS = Object.freeze({ recent: 5, maxRecent: 20, field: 60, fields: 6, maxBytes: 200 * 1024 })
// Folders under the app data directory and which store kind each file prefix is. Ontology files are passed in by the caller (profile-bound).
const LOCATIONS = Object.freeze([
  { dir: 'chat', files: [{ prefix: 'chat-', kind: 'chat' }, { prefix: 'profiles-', kind: 'profile' }] },
  { dir: 'desk', files: [{ prefix: 'desk-', kind: 'desk' }] },
  { dir: 'workflow-store', files: [{ prefix: 'workflow', kind: 'workflow' }, { prefix: 'procedure-journal', kind: 'act-journal' }] },
  { dir: 'file-drafts', files: [{ prefix: '', kind: 'file-drafts' }] },
])
// Only short descriptive columns are read back; bodies, JSON payloads and secrets are never selected.
const SHORT_COLUMN = /^(id|[a-z]*Id|title|name|label|kind|type|status|role|state|lifecycle|reason|origin|engine|createdAt|updatedAt|at|ts|time)$/i
const SECRET_COLUMN = /secret|token|password|key|hash|cookie|auth/i
const ORDER_COLUMN = /^(updatedAt|createdAt|at|ts|time|seq|sequence)$/i
const quote = name => `"${String(name).replaceAll('"', '""')}"`
const safeLabel = (value, fallback) => (typeof value === 'string' && value ? value : fallback)
function statRegularFile(file) {
  if (typeof file !== 'string' || !file || file.includes('\0') || !path.isAbsolute(file)) return null
  try {
    const st = lstatSync(file)
    return !st.isSymbolicLink() && st.isFile() ? st : null
  } catch { return null }
}

/** storeFilesIn(dataDir, extra=[]) → [{ name, kind, file }] for the existing store files of the known folders (+ extra entries). */
export function storeFilesIn(dataDir, extra = []) {
  if (typeof dataDir !== 'string' || !dataDir || dataDir.includes('\0') || !path.isAbsolute(dataDir)) return []
  const cleanDataDir = path.resolve(dataDir)
  try {
    const rootStat = lstatSync(cleanDataDir)
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return []
  } catch { return [] }
  const out = []
  for (const { dir, files } of LOCATIONS) {
    const folder = path.join(cleanDataDir, dir)
    let entries = []
    try {
      const st = lstatSync(folder)
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      entries = readdirSync(folder, { withFileTypes: true })
        .filter(e => !e.isSymbolicLink() && e.isFile() && e.name.endsWith('.sqlite'))
        .map(e => e.name)
        .sort()
    } catch { continue }
    for (const n of entries) {
      const hit = files.find(f => n.startsWith(f.prefix))
      if (hit) out.push({ name: `${dir}/${n.length > 28 ? `${n.slice(0, 24)}....sqlite` : n}`, kind: hit.kind, file: path.join(folder, n) })
    }
  }
  if (Array.isArray(extra)) {
    for (const e of extra) {
      if (e && typeof e === 'object' && statRegularFile(e.file)) {
        const kind = safeLabel(e.kind, 'other')
        out.push({ name: safeLabel(e.name, kind), kind, file: e.file })
      }
    }
  }
  return out
}

function shortValue(v) {
  if (v === null || v === undefined) return null
  if (typeof v === 'number' || typeof v === 'bigint') return Number(v)
  if (typeof v !== 'string') return null
  const one = maskSecrets(v.replace(/\s+/g, ' ').trim())
  return one.length > DB_INTROSPECT_LIMITS.field ? `${one.slice(0, DB_INTROSPECT_LIMITS.field - 1)}…` : one
}

function describeTable(db, table, recent) {
  if (typeof table?.name !== 'string' || !table.name || table.name.includes('\0')) return null
  const columns = db.prepare(`PRAGMA table_xinfo(${quote(table.name)})`).all().filter(c => typeof c?.name === 'string' && !c.name.includes('\0'))
  const entry = {
    name: table.name,
    virtual: /^\s*CREATE\s+VIRTUAL/i.test(table.sql || ''),
    columns: columns.filter(c => !c.hidden).map(c => ({ name: c.name, type: c.type || '', notNull: !!c.notnull, primaryKey: c.pk > 0 })),
    indexes: db.prepare(`PRAGMA index_list(${quote(table.name)})`).all().filter(i => typeof i?.name === 'string' && !i.name.includes('\0')).map(i => ({
      name: i.name, unique: !!i.unique, columns: db.prepare(`PRAGMA index_info(${quote(i.name)})`).all().map(c => c.name) })),
    rows: null,
    recent: [],
  }
  try { entry.rows = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quote(table.name)}`).get().n) } catch { return entry }
  if (entry.virtual || recent <= 0 || !entry.rows) return entry
  const pk = columns.filter(c => c.pk > 0).sort((a, b) => a.pk - b.pk).map(c => c.name)
  const picked = columns.filter(c => !c.hidden && !SECRET_COLUMN.test(c.name) && (c.pk > 0 || SHORT_COLUMN.test(c.name))).slice(0, DB_INTROSPECT_LIMITS.fields)
  if (!picked.length) return entry
  const orderCol = columns.find(c => ORDER_COLUMN.test(c.name))
  const hasRowid = !/WITHOUT\s+ROWID/i.test(table.sql || '')
  const order = orderCol ? `${quote(orderCol.name)} DESC` : hasRowid ? 'rowid DESC' : pk.length ? pk.map(c => `${quote(c)} DESC`).join(', ') : ''
  try {
    const rows = db.prepare(`SELECT ${picked.map(c => quote(c.name)).join(', ')} FROM ${quote(table.name)}${order ? ` ORDER BY ${order}` : ''} LIMIT ${recent}`).all()
    entry.recent = rows.map(r => Object.fromEntries(picked.map(c => [c.name, shortValue(r[c.name])]).filter(([, v]) => v !== null)))
  } catch { /* a table that cannot be read back keeps its structure and count */ }
  return entry
}

function describeStore(spec, recent) {
  const safeSpec = spec && typeof spec === 'object' ? spec : {}
  const info = { name: safeLabel(safeSpec.name, 'unknown'), kind: safeLabel(safeSpec.kind, 'other'), userVersion: null, bytes: null, tables: [] }
  const st = statRegularFile(safeSpec.file)
  if (!st) { info.error = 'UNSAFE_OR_MISSING_FILE'; return info }
  info.bytes = st.size
  let db
  try {
    db = new DatabaseSync(safeSpec.file, { readOnly: true })
    info.userVersion = Number(db.prepare('PRAGMA user_version').get().user_version)
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all()
    const virtuals = tables.filter(t => /^\s*CREATE\s+VIRTUAL/i.test(t.sql || '')).map(t => t.name)
    for (const t of tables) {
      const shadow = virtuals.some(v => t.name.startsWith(`${v}_`))
      const d = describeTable(db, t, shadow ? 0 : recent)
      if (d) info.tables.push(shadow ? { ...d, shadow: true } : d)
    }
  } catch (error) {
    info.error = String(error?.code || 'OPEN_FAILED')
  } finally { try { db?.close() } catch { /* ignore */ } }
  return info
}

/** introspectDatabases({ stores, recent=5, maxBytes }) → { schema, stores, truncated }. The JSON stays within maxBytes: recent rows go first, then tables of the last stores. */
export function introspectDatabases(params = {}) {
  const { stores = [], recent = DB_INTROSPECT_LIMITS.recent, maxBytes = DB_INTROSPECT_LIMITS.maxBytes } = params && typeof params === 'object' ? params : {}
  const parsedRecent = typeof recent === 'number' || (typeof recent === 'string' && recent.trim() !== '') ? Number(recent) : Number.NaN
  const n = Math.max(0, Math.min(DB_INTROSPECT_LIMITS.maxRecent, Number.isFinite(parsedRecent) ? Math.floor(parsedRecent) : DB_INTROSPECT_LIMITS.recent))
  const byteCap = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : DB_INTROSPECT_LIMITS.maxBytes
  const list = Array.isArray(stores) ? stores.slice(0, 64) : []
  const result = { schema: DB_INTROSPECT_SCHEMA, stores: list.map(s => describeStore(s, n)), truncated: false }
  const size = () => Buffer.byteLength(JSON.stringify(result))
  if (size() > byteCap) {
    result.truncated = true
    for (const s of result.stores) for (const t of s.tables) t.recent = []
    while (size() > byteCap && result.stores.some(s => s.tables.length)) {
      const last = [...result.stores].reverse().find(s => s.tables.length)
      last.tables.pop()
      last.tablesOmitted = (last.tablesOmitted || 0) + 1
    }
  }
  return result
}
