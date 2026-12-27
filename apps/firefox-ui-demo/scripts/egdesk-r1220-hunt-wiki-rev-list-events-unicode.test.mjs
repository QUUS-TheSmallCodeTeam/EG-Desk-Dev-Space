import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openAgentWikiStore } from '../helper/egdesk-wiki-adapter.mjs'

function makeDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('listEvents({ sourceRef }) matches legacy Kelvin sign (U+212A) and whitespace-padded legacy NFD rows', t => {
  const dir = makeDir(t, 'egdesk-r1220-rev-kelvin-')
  const dbPath = path.join(dir, 'wiki.sqlite')
  const store = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
  t.after(() => store.close())

  const nfcKr = 'file://root/보고서/회의록.md'.normalize('NFC')
  const nfdKrPadded = `  ${'file://root/보고서/회의록.md'.normalize('NFD')}  `

  const rawDb = new DatabaseSync(dbPath)
  try {
    const ins = rawDb.prepare(`
      INSERT INTO agent_wiki_events
        (agent_id, event_id, idempotency_key, kind, title, summary, body, source_ref, occurred_at, registered_at, scope, ownership, provenance_json)
      VALUES
        ('agent-a', ?, ?, 'file', 'Legacy', 'Legacy', 'Legacy', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'agent:agent-a', 'personal', '{"kind":"agent_note","by":"agent-a"}')
    `)
    ins.run('evt/kelvin', 'evt/kelvin', 'file://root/\u212A')
    ins.run('evt/padded-nfd', 'evt/padded-nfd', nfdKrPadded)
  } finally {
    rawDb.close()
  }

  assert.deepEqual(store.listEvents({ sourceRef: 'file://root/K' }).map(e => e.eventId), ['evt/kelvin'])
  assert.deepEqual(store.listEvents({ sourceRef: nfcKr }).map(e => e.eventId), ['evt/padded-nfd'])
})
