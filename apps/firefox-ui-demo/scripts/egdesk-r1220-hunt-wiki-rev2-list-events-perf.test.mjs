import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { DatabaseSync } from 'node:sqlite'
import { openAgentWikiStore } from '../helper/egdesk-wiki-adapter.mjs'

function makeDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.chmodSync(dir, 0o700)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('listEvents({ sourceRef }) uses indexed fast path on 5,000 rows x 100 lookups while preserving full Unicode and legacy parity', t => {
  const dir = makeDir(t, 'egdesk-r1220-rev2-events-perf-')
  const dbPath = path.join(dir, 'wiki.sqlite')
  const store = openAgentWikiStore({ dbPath, agentId: 'agent-a' })
  t.after(() => store.close())

  store.transaction(() => {
    for (let i = 0; i < 5000; i += 1) {
      store.registerEvent({
        eventId: `evt/ascii-${i}`,
        title: `Event ${i}`,
        body: `Body payload for event ${i}`,
        sourceRef: `file://root/item-${i}.md`,
      })
    }
    store.registerEvent({
      eventId: 'evt/kr-nfc',
      title: 'Korean NFC',
      body: 'Modern NFC row',
      sourceRef: 'file://root/보고서/회의록.md'.normalize('NFC'),
    })
  })

  // Measure 100 indexed ASCII lookups on 5,000+ rows (full scan takes ~700-900ms; indexed takes ~20-40ms)
  const t0 = performance.now()
  for (let i = 0; i < 100; i += 1) {
    const found = store.listEvents({ sourceRef: `file://root/item-${2500 + (i % 50)}.md` })
    assert.equal(found.length, 1)
    assert.equal(found[0].eventId, `evt/ascii-${2500 + (i % 50)}`)
  }
  const elapsedMs = performance.now() - t0
  assert.ok(elapsedMs < 200, `Expected indexed listEvents fast path (< 200ms for 100 lookups on 5000 rows), got ${elapsedMs.toFixed(2)}ms`)

  // External connection adds legacy non-canonical rows AFTER initial cache warmup; data_version invalidation must detect all of them
  const nfcKr = 'file://root/보고서/회의록.md'.normalize('NFC')
  const nfdKrPadded = `  ${'file://root/보고서/회의록.md'.normalize('NFD')}  `
  const rawDb = new DatabaseSync(dbPath)
  try {
    const ins = rawDb.prepare(`
      INSERT INTO agent_wiki_events
        (agent_id, event_id, idempotency_key, kind, title, summary, body, source_ref, occurred_at, registered_at, scope, ownership, provenance_json)
      VALUES
        ('agent-a', ?, ?, 'file', 'Legacy', 'Legacy', 'Legacy', ?, ?, '2026-01-01T00:00:00.000Z', 'agent:agent-a', 'personal', '{"kind":"agent_note","by":"agent-a"}')
    `)
    ins.run('evt/kr-nfd-legacy', 'evt/kr-nfd-legacy', nfdKrPadded, '2025-12-01T00:00:00.000Z')
    ins.run('evt/kelvin', 'evt/kelvin', 'file://root/\u212A', '2025-12-02T00:00:00.000Z')
    ins.run('evt/ohm', 'evt/ohm', 'file://root/\u2126', '2025-12-03T00:00:00.000Z')
    ins.run('evt/angstrom', 'evt/angstrom', 'file://root/\u212B', '2025-12-04T00:00:00.000Z')
  } finally {
    rawDb.close()
  }

  // Exact match and canonical chronological ordering across NFC + legacy NFD
  const krBoth = store.listEvents({ sourceRef: nfcKr })
  assert.deepEqual(krBoth.map(e => e.eventId), ['evt/kr-nfd-legacy', 'evt/kr-nfc'])
  const krViaNfd = store.listEvents({ sourceRef: nfcKr.normalize('NFD') })
  assert.deepEqual(krViaNfd.map(e => e.eventId), ['evt/kr-nfd-legacy', 'evt/kr-nfc'])
  assert.deepEqual(store.listEvents({ sourceRef: 'file://root/K' }).map(e => e.eventId), ['evt/kelvin'])
  assert.deepEqual(store.listEvents({ sourceRef: 'file://root/\u03A9' }).map(e => e.eventId), ['evt/ohm'])
  assert.deepEqual(store.listEvents({ sourceRef: 'file://root/\u00C5' }).map(e => e.eventId), ['evt/angstrom'])

  // Even with legacy rows present in the DB, ASCII lookups remain on the indexed fast path
  const t1 = performance.now()
  for (let i = 0; i < 100; i += 1) {
    const found = store.listEvents({ sourceRef: `file://root/item-${100 + (i % 50)}.md` })
    assert.equal(found.length, 1)
  }
  const elapsedWithLegacyMs = performance.now() - t1
  assert.ok(elapsedWithLegacyMs < 200, `Expected indexed fast path with legacy rows present (< 200ms), got ${elapsedWithLegacyMs.toFixed(2)}ms`)
})
