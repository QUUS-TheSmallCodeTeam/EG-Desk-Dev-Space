import { createHash } from 'node:crypto'
import { openTeamDatabase } from './schema.mjs'

export const teamDigest = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
export const jobId = (key, resource) => {
  const hash = teamDigest([key, resource])
  return 'job:' + hash.slice(0, 12) + ':' + hash.slice(12, 24)
}

function withState(dir, operation) {
  let db
  try {
    db = openTeamDatabase(dir, { timeoutMs: 30 })
    db.exec(`CREATE TABLE IF NOT EXISTS local_team_command_memos (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, until INTEGER NOT NULL
    ) STRICT; CREATE INDEX IF NOT EXISTS local_team_command_memo_age ON local_team_command_memos(until);`)
    return operation(db, Date.now())
  } catch { return null }
  finally { db?.close() }
}

const get = (db, key, at) => db.prepare('SELECT value FROM local_team_command_memos WHERE key=? AND until>?').get(key, at)?.value
export const commandMemo = (dir, key) => withState(dir, (db, at) => {
  const value = get(db, key, at)
  return value === undefined ? null : JSON.parse(value)
})

/** 이 맥의 대화들이 시작하고 아직 끝을 확인하지 못한 명령들. */
export const openJobs = dir => withState(dir, (db, at) => {
  const all = name => db.prepare('SELECT key,value FROM local_team_command_memos WHERE key GLOB ? AND until>?').all(name + ':*', at)
  const closed = new Set(all('closed').map(row => row.key))
  return all('job').map(row => JSON.parse(row.value))
    .filter(job => job.intents?.some(({ resource, kind }) => !closed.has('closed:' + jobId(job.key, resource ?? kind))))
}) ?? []

export function saveCommandMemo(dir, key, value, ttl, once = false) {
  return withState(dir, (db, at) => {
    db.prepare('DELETE FROM local_team_command_memos WHERE until<=?').run(at)
    const sql = (once ? 'INSERT OR IGNORE' : 'INSERT OR REPLACE') +
      ' INTO local_team_command_memos(key,value,until) VALUES(?,?,?)'
    return Boolean(db.prepare(sql).run(key, JSON.stringify(value), at + ttl).changes)
  })
}
