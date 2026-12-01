// Round m (L161): a read-only description of the bridge's own SQLite stores (kind, user_version, tables and columns, indexes, row counts,
// the latest few rows' short fields) so the decision model can be offered "the database structure and its present state" as a candidate.
// Facts only, no judgment. Never writes: every file opens with readOnly, no PRAGMA that sets anything runs. Short fields pass maskSecrets.
// Served by GET /v1/introspect/db only while EGDESK_SCREEN_MAP=on (default off).
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, statSync } from 'node:fs'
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

/** storeFilesIn(dataDir, extra=[]) → [{ name, kind, file }] for the existing store files of the known folders (+ extra entries). */
export function storeFilesIn(dataDir, extra = []) {
  const out = []
  for (const { dir, files } of LOCATIONS) {
    const folder = path.join(dataDir, dir)
    let names = []
    try { names = readdirSync(folder).filter(n => n.endsWith('.sqlite')).sort() } catch { continue }
    for (const n of names) {
      const hit = files.find(f => n.startsWith(f.prefix))
      if (hit) out.push({ name: `${dir}/${n.length > 28 ? `${n.slice(0, 24)}....sqlite` : n}`, kind: hit.kind, file: path.join(folder, n) })
    }
  }
  for (const e of extra) if (e?.file && existsSync(e.file)) out.push({ name: String(e.name || e.kind), kind: String(e.kind || 'other'), file: e.file })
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
  const columns = db.prepare(`PRAGMA table_xinfo(${quote(table.name)})`).all()
  const entry = {
    name: table.name,
    virtual: /^\s*CREATE\s+VIRTUAL/i.test(table.sql || ''),
    columns: columns.filter(c => !c.hidden).map(c => ({ name: c.name, type: c.type || '', notNull: !!c.notnull, primaryKey: c.pk > 0 })),
    indexes: db.prepare(`PRAGMA index_list(${quote(table.name)})`).all().map(i => ({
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
  const info = { name: spec.name, kind: spec.kind, userVersion: null, bytes: null, tables: [] }
  try { info.bytes = statSync(spec.file).size } catch { /* keep null */ }
  let db
  try {
    db = new DatabaseSync(spec.file, { readOnly: true })
    info.userVersion = Number(db.prepare('PRAGMA user_version').get().user_version)
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all()
    const virtuals = tables.filter(t => /^\s*CREATE\s+VIRTUAL/i.test(t.sql || '')).map(t => t.name)
    for (const t of tables) {
      const shadow = virtuals.some(v => t.name.startsWith(`${v}_`))
      const d = describeTable(db, t, shadow ? 0 : recent)
      info.tables.push(shadow ? { ...d, shadow: true } : d)
    }
  } catch (error) {
    info.error = String(error?.code || 'OPEN_FAILED')
  } finally { try { db?.close() } catch { /* ignore */ } }
  return info
}

/** introspectDatabases({ stores, recent=5, maxBytes }) → { schema, stores, truncated }. The JSON stays within maxBytes: recent rows go first, then tables of the last stores. */
export function introspectDatabases({ stores = [], recent = DB_INTROSPECT_LIMITS.recent, maxBytes = DB_INTROSPECT_LIMITS.maxBytes } = {}) {
  const n = Math.max(0, Math.min(DB_INTROSPECT_LIMITS.maxRecent, Number.isFinite(Number(recent)) ? Math.floor(Number(recent)) : DB_INTROSPECT_LIMITS.recent))
  const result = { schema: DB_INTROSPECT_SCHEMA, stores: stores.map(s => describeStore(s, n)), truncated: false }
  const size = () => Buffer.byteLength(JSON.stringify(result))
  if (size() > maxBytes) {
    result.truncated = true
    for (const s of result.stores) for (const t of s.tables) t.recent = []
    while (size() > maxBytes && result.stores.some(s => s.tables.length)) {
      const last = [...result.stores].reverse().find(s => s.tables.length)
      last.tables.pop()
      last.tablesOmitted = (last.tablesOmitted || 0) + 1
    }
  }
  return result
}
