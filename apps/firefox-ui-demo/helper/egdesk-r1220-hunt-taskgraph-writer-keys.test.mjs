import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWiki } from './egdesk-wiki-reconstruction.mjs'
import { SYNTHETIC_PAGES } from './egdesk-wiki-reconstruction.fixture.mjs'
import { createWikiWriter } from './egdesk-turn-memory.mjs'

const SCOPE = { allowedScopes: ['dm:this-room'], writeScope: 'dm:this-room' }
const proposalFor = (baseRevision = '1') => ({
  op: 'update_status',
  pageId: 'db/pg-plan',
  baseRevision,
  proposedStatus: 'done',
  time: { slice: 'past' },
  provenance: { kind: 'utterance', by: 'user' },
  spokenAt: '2026-11-24T05:30:00.000Z',
})

test('createWikiWriter separates apply, promote, and reject idempotency keys even when IDs or scopes contain NUL', () => {
  const wiki = buildWiki(SYNTHETIC_PAGES)
  const writer = createWikiWriter(wiki, { enabled: true, canWrite: () => true })

  const r1 = writer.apply(proposalFor('1'), { scope: SCOPE, operationId: 'promote\u0000op-1' })
  assert.equal(r1.status, 'recorded_pending')

  const promoted = writer.promote('db/pg-plan', {
    scope: SCOPE,
    confirmation: { by: 'user', at: '2026-11-24T06:00:00.000Z' },
    operationId: 'op-1',
  })
  assert.equal(promoted.status, 'status_updated', 'apply with embedded NUL must not collide with promote')

  const r2 = writer.apply(proposalFor(promoted.revision), { scope: SCOPE, operationId: 'reject\u0000r-1' })
  assert.equal(r2.status, 'recorded_pending')

  const rejected = writer.reject('db/pg-plan', {
    scope: SCOPE,
    objection: { by: 'user', at: '2026-11-24T07:00:00.000Z' },
    operationId: 'r-1',
  })
  assert.equal(rejected.status, 'reading_withdrawn', 'apply with embedded NUL must not collide with reject')

  const newPageProposal = {
    op: 'new_page',
    time: { slice: 'past' },
    status: 'done',
    provenance: { kind: 'utterance', by: 'user' },
    links: [],
    spokenAt: '2026-11-24T05:30:00.000Z',
  }
  const n1 = writer.apply(newPageProposal, { message: '첫 메모', scope: { writeScope: 'a\u0000b' }, operationId: 'c' })
  const n2 = writer.apply(newPageProposal, { message: '둘째 메모', scope: { writeScope: 'a' }, operationId: 'b\u0000c' })
  assert.equal(n1.status, 'stored')
  assert.equal(n2.status, 'stored', 'scope and operationId containing NUL must not collide')
  assert.notEqual(n1.pageId, n2.pageId)
})
