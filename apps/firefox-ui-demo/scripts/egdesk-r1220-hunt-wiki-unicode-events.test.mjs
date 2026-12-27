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

test('listEvents({ sourceRef }) returns both NFC and legacy NFD rows when both coexist in the database', t => {
  const dir = makeDir(t, 'egdesk-r1220-nfc-nfd-')
  const dbPath = path.join(dir, 'wiki.sqlite')
  const store = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
  t.after(() => store.close())

  const nfcRef = 'file://root/보고서/회의록.md'.normalize('NFC')
  const nfdRef = 'file://root/보고서/회의록.md'.normalize('NFD')
  assert.notEqual(nfcRef, nfdRef)

  store.registerEvent({
    eventId: 'evt/nfc-row',
    title: 'NFC event',
    body: 'Written after NFC normalization',
    sourceRef: nfcRef,
  })

  // Simulate a pre-existing legacy NFD row in the same SQLite database
  const rawDb = new DatabaseSync(dbPath)
  try {
    rawDb.prepare(`
      INSERT INTO agent_wiki_events
        (agent_id, event_id, idempotency_key, kind, title, summary, body, source_ref, occurred_at, registered_at, scope, ownership, provenance_json)
      VALUES
        ('agent-a', 'evt/nfd-legacy', 'evt/nfd-legacy', 'file', 'Legacy NFD event', 'Legacy summary', 'Legacy body', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'agent:agent-a', 'personal', '{"kind":"agent_note","by":"agent-a"}')
    `).run(nfdRef)
  } finally {
    rawDb.close()
  }

  const byNfc = store.listEvents({ sourceRef: nfcRef })
  const byNfd = store.listEvents({ sourceRef: nfdRef })
  assert.deepEqual(byNfc.map(e => e.eventId).sort(), ['evt/nfc-row', 'evt/nfd-legacy'])
  assert.deepEqual(byNfd.map(e => e.eventId).sort(), ['evt/nfc-row', 'evt/nfd-legacy'])
})
