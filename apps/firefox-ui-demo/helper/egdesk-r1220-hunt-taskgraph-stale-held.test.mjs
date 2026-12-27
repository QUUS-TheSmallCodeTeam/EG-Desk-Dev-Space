import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { buildWiki } from './egdesk-wiki-reconstruction.mjs'
import { SYNTHETIC_PAGES } from './egdesk-wiki-reconstruction.fixture.mjs'
import { createWikiWriter, prepareTurnMemory } from './egdesk-turn-memory.mjs'

const SCOPE = { allowedScopes: ['dm:this-room'], writeScope: 'dm:this-room' }
const MID = { kind: 'mid', reason: 'live_thread' }
const THREAD = 'thread-r1220-stale'
const sha = s => createHash('sha256').update(s).digest('hex')

test('prepareTurnMemory excludes stale receipts from triage held list and keeps them in unheld catalog', async () => {
  const wiki = buildWiki(SYNTHETIC_PAGES)
  const plan = wiki.pages.get('db/pg-plan')
  const oldRev = plan.revision
  const oldHash = sha(plan.body)
  const fresh = wiki.pages.get('db/pg-design')

  const writer = createWikiWriter(wiki, { enabled: true, canWrite: () => true })
  const updated = writer.apply({
    op: 'update_status',
    pageId: 'db/pg-plan',
    baseRevision: oldRev,
    proposedStatus: 'done',
    time: { slice: 'past' },
    provenance: { kind: 'utterance', by: 'user' },
    spokenAt: '2026-11-24T05:30:00.000Z',
  }, { message: '배포 완료', scope: SCOPE, operationId: 'op-stale-1' })
  assert.equal(updated.status, 'recorded_pending')

  const seen = []
  const client = {
    async decide(req) {
      seen.push(req)
      const answers = Object.fromEntries(req.questions.map(q => [q.name, { type: 'predicate', probability: 0.01 }]))
      return { answers, usage: {} }
    },
  }

  const delivered = {
    usable: true,
    threadKey: THREAD,
    pages: {
      'db/pg-plan': { revision: oldRev, hash: oldHash },
      'db/pg-design': { revision: fresh.revision, hash: sha(fresh.body) },
    },
  }

  const res = await prepareTurnMemory({
    message: '계획 상태 확인해줘',
    wiki,
    client,
    scope: SCOPE,
    position: MID,
    threadKey: THREAD,
    delivered,
  })

  const triageText = seen[0].input.map(m => m.content).join('\n')
  const heldSection = triageText.slice(triageText.indexOf('Held in the'), triageText.indexOf('Stored pages'))
  const storedSection = triageText.slice(triageText.indexOf('Stored pages'))

  assert.equal(heldSection.includes(plan.title), false, 'stale page must not be reported as held to triage')
  assert.equal(storedSection.includes(plan.title), true, 'stale page must appear in unheld catalog for triage')
  assert.equal(res.triage.held, 1, 'triage held count must match unchanged held pages only')
  assert.deepEqual(res.held, ['db/pg-design'])
})

test('prepareTurnMemory does not skip fetch when the only receipt is stale', async () => {
  const wiki = buildWiki(SYNTHETIC_PAGES)
  const plan = wiki.pages.get('db/pg-plan')
  const oldRev = plan.revision
  const oldHash = sha(plan.body)

  const writer = createWikiWriter(wiki, { enabled: true, canWrite: () => true })
  writer.apply({
    op: 'update_status',
    pageId: 'db/pg-plan',
    baseRevision: oldRev,
    proposedStatus: 'done',
    time: { slice: 'past' },
    provenance: { kind: 'utterance', by: 'user' },
    spokenAt: '2026-11-24T05:30:00.000Z',
  }, { message: '배포 완료', scope: SCOPE, operationId: 'op-stale-only' })

  const client = {
    async decide(req) {
      const answers = Object.fromEntries(req.questions.map(q => [q.name, { type: 'predicate', probability: 0.01 }]))
      return { answers, usage: {} }
    },
  }

  const res = await prepareTurnMemory({
    message: '계획 상태 확인해줘',
    wiki,
    client,
    scope: SCOPE,
    position: MID,
    threadKey: THREAD,
    delivered: {
      usable: true,
      threadKey: THREAD,
      pages: { 'db/pg-plan': { revision: oldRev, hash: oldHash } },
    },
  })

  assert.equal(res.triage.held, 0)
  assert.notEqual(res.memory.status, 'skipped', 'must not skip fetch when zero unchanged pages are held')
})
