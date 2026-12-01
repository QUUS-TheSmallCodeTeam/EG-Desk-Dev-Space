import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { introspectDatabases, storeFilesIn, DB_INTROSPECT_SCHEMA } from './egdesk-db-introspect.mjs'

function fixture() {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'introspect-'))
  mkdirSync(path.join(dir, 'chat')); mkdirSync(path.join(dir, 'desk'))
  const chat = new DatabaseSync(path.join(dir, 'chat', 'chat-abc.sqlite'))
  chat.exec(`CREATE TABLE rooms (id TEXT PRIMARY KEY, title TEXT, body TEXT, apiToken TEXT, updatedAt INTEGER); CREATE INDEX rooms_updated ON rooms(updatedAt);
    CREATE TABLE empty_t (id INTEGER PRIMARY KEY, name TEXT); PRAGMA user_version=5;`)
  const ins = chat.prepare('INSERT INTO rooms VALUES (?,?,?,?,?)')
  for (let i = 1; i <= 8; i++) ins.run(`r${i}`, i === 8 ? 'contact a@b.com token=abc123 ' + 'x'.repeat(100) : `room ${i}`, 'SECRET BODY', 'tok', i)
  chat.close()
  const desk = new DatabaseSync(path.join(dir, 'desk', 'desk-zz.sqlite'))
  desk.exec('CREATE TABLE boards (id TEXT PRIMARY KEY, title TEXT) WITHOUT ROWID; INSERT INTO boards VALUES (\'b1\',\'one\'); PRAGMA user_version=4;')
  desk.close()
  return dir
}
const snap = dir => readdirSync(path.join(dir, 'chat')).concat(readdirSync(path.join(dir, 'desk'))).map(n => [n, statSync(path.join(dir, n.startsWith('chat') ? 'chat' : 'desk', n)).size])

test('structure, row counts, recent rows and masking', () => {
  const dir = fixture()
  try {
    const files = storeFilesIn(dir)
    assert.deepEqual(files.map(f => f.kind), ['chat', 'desk'])
    const out = introspectDatabases({ stores: files })
    assert.equal(out.schema, DB_INTROSPECT_SCHEMA)
    const [chat, desk] = out.stores
    assert.equal(chat.userVersion, 5); assert.equal(desk.userVersion, 4)
    const rooms = chat.tables.find(t => t.name === 'rooms')
    assert.equal(rooms.rows, 8)
    assert.deepEqual(rooms.columns.map(c => c.name), ['id', 'title', 'body', 'apiToken', 'updatedAt'])
    assert.equal(rooms.columns[0].primaryKey, true)
    assert.ok(rooms.indexes.some(i => i.name === 'rooms_updated' && i.columns[0] === 'updatedAt'))
    assert.equal(rooms.recent.length, 5)
    assert.equal(rooms.recent[0].id, 'r8')
    assert.ok(rooms.recent[0].title.length <= 60)
    assert.ok(!/a@b\.com|abc123/.test(rooms.recent[0].title))
    const text = JSON.stringify(out)
    assert.ok(!text.includes('SECRET BODY') && !text.includes('"tok"'), 'bodies and secret columns are never read back')
    assert.equal(chat.tables.find(t => t.name === 'empty_t').rows, 0)
    assert.equal(desk.tables[0].recent[0].id, 'b1')
    assert.equal(introspectDatabases({ stores: files, recent: 2 }).stores[0].tables.find(t => t.name === 'rooms').recent.length, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('read only: user_version and files stay the same, writes fail', () => {
  const dir = fixture()
  try {
    const before = snap(dir); const hashes = readdirSync(path.join(dir, 'chat')).map(n => createHash('sha256').update(readFileSync(path.join(dir, 'chat', n))).digest('hex'))
    introspectDatabases({ stores: storeFilesIn(dir) })
    assert.deepEqual(snap(dir), before)
    assert.deepEqual(readdirSync(path.join(dir, 'chat')).map(n => createHash('sha256').update(readFileSync(path.join(dir, 'chat', n))).digest('hex')), hashes)
    const db = new DatabaseSync(path.join(dir, 'chat', 'chat-abc.sqlite')); assert.equal(db.prepare('PRAGMA user_version').get().user_version, 5); db.close()
    const ro = new DatabaseSync(path.join(dir, 'chat', 'chat-abc.sqlite'), { readOnly: true })
    assert.throws(() => ro.exec('PRAGMA user_version=9')); ro.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('size cap drops recent rows, then tables; missing file reports an error', () => {
  const dir = fixture()
  try {
    const files = storeFilesIn(dir)
    const small = introspectDatabases({ stores: files, maxBytes: 900 })
    assert.equal(small.truncated, true)
    assert.ok(Buffer.byteLength(JSON.stringify(small)) <= 900)
    assert.ok(small.stores.every(s => s.tables.every(t => t.recent.length === 0)))
    const bad = introspectDatabases({ stores: [{ name: 'x', kind: 'chat', file: path.join(dir, 'nope.sqlite') }] })
    assert.ok(bad.stores[0].error)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('bridge route exists only behind EGDESK_SCREEN_MAP and the check lists the flag', () => {
  const src = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(src, /route === '\/v1\/introspect\/db' && process\.env\.EGDESK_SCREEN_MAP === 'on'/)
  assert.equal(src.split("'/v1/introspect/db'").length - 1, 1)
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_SCREEN_MAP'/)
})
