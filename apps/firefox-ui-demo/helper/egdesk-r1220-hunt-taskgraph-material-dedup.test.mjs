import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWiki } from './egdesk-wiki-reconstruction.mjs'
import { SYNTHETIC_PAGES } from './egdesk-wiki-reconstruction.fixture.mjs'
import { memoryEvidence, memoryMaterials } from './egdesk-turn-memory.mjs'

const SCOPE = { allowedScopes: ['dm:this-room'] }

test('memoryMaterials and memoryEvidence deduplicate repeated held page IDs and preserve sequential aliases', () => {
  const wiki = buildWiki(SYNTHETIC_PAGES)
  const result = {
    memory: { status: 'ready', delivered: { 'db/pg-plan': {} }, picks: [] },
    held: ['db/pg-design', 'db/pg-design', 'db/pg-health'],
  }

  const rows = memoryMaterials(result, wiki, { scope: SCOPE, max: 3 })
  assert.deepEqual(rows.map(r => r.alias), ['M1', 'M2', 'M3'])
  assert.deepEqual(
    rows.map(r => r.title),
    ['db/pg-plan', 'db/pg-design', 'db/pg-health'].map(id => wiki.pages.get(id).title),
  )

  const evidence = memoryEvidence(result, wiki, { scope: SCOPE, max: 3 })
  assert.deepEqual(evidence.map(e => e.id), ['mem1', 'mem2', 'mem3'])
  assert.deepEqual(
    evidence.map(e => e.text.split('\n')[0]),
    ['db/pg-plan', 'db/pg-design', 'db/pg-health'].map(id => wiki.pages.get(id).title),
  )
})
