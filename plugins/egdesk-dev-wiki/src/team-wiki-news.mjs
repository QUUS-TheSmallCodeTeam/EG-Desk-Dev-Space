import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertPlainAncestors, SAFE_ID, storagePaths } from './schema.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { privateTeamDirectory } from './team-connection.mjs'

export const noticePageId = id => typeof id === 'string' && SAFE_ID.test(id) && !containsSecret(id) && scrubPersonal(id) === id

// Read only the committed record of visible development-wiki changes. Neither
// the page body nor the text that supported a correction leaves the wiki.
export function localWikiNews(env, after) {
  const { rootDir, mainPath, agentId } = storagePaths(env)
  let db
  try {
    assertPlainAncestors(rootDir)
    const stat = fs.lstatSync(mainPath)
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || (stat.mode & 0o077)) return null
    db = new DatabaseSync(mainPath, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=75;')
    const { head } = db.prepare("SELECT coalesce(max(rowid),0) AS head FROM agent_wiki_events WHERE agent_id=? AND idempotency_key LIKE 'dev-wiki:%'").get(agentId)
    const changes = after === undefined ? [] : db.prepare(`SELECT e.rowid AS seq, e.event_id AS event,
      coalesce(p.id, json_extract(e.payload_json, '$.closes')) AS id, coalesce(p.revision, json_extract(e.payload_json, '$.rev')) AS rev,
      json_extract(e.payload_json, '$.status') AS status FROM agent_wiki_events AS e
      LEFT JOIN agent_wiki_pages AS p ON e.agent_id=p.agent_id AND p.id=json_extract(e.payload_json, '$.pageId')
      WHERE e.agent_id=? AND e.idempotency_key LIKE 'dev-wiki:%' AND e.rowid>? ORDER BY e.rowid LIMIT 20`)
      .all(agentId, after).map(row => ({ ...row }))
    return { head, changes }
  } catch (error) { return error.code === 'ENOENT' ? { head: 0, changes: [] } : null }
  finally { db?.close() }
}

export function watchLocalWiki(env, onChange) {
  const { rootDir, mainPath } = storagePaths(env)
  try {
    privateTeamDirectory(rootDir, true)
    const file = path.basename(mainPath)
    const watcher = fs.watch(rootDir, (_event, name) => {
      if (!name || name === file || name === file + '-wal') onChange()
    })
    watcher.on('error', () => watcher.close())
    return () => watcher.close()
  } catch { return () => {} }
}
