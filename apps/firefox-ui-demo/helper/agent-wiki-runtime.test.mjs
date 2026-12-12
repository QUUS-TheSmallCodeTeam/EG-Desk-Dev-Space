import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'
import {
  containsTechnicalSecret,
  createAgentWikiRuntime,
  createAgentWikiHttpHandler,
} from './agent-wiki-runtime.mjs'

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-agent-wiki-rt-'))
}

function makeFakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: null,
  }
}

test('W1 event bus auto-ingest records objective facts idempotently without storing technical secrets', async () => {
  const dir = makeTempDir()
  const rt = createAgentWikiRuntime({ dataDir: dir })
  const bus = createWorkflowEventBus()
  try {
    rt.attachWorkflowEventBus(bus, { owner: 'local', agentId: 'agent-main' })
    const ev1 = bus.publish({
      topic: 'file.changed',
      owner: 'local',
      payload: { rootId: 'repo-1', relativePath: 'docs/plan.md', change: 'change' },
    })
    const ev2 = bus.publish({
      topic: 'terminal.exit',
      owner: 'local',
      payload: { sessionId: 'term-42', exitCode: 0, signal: null },
    })
    const ev3 = bus.publish({
      topic: 'browser.loaded',
      owner: 'local',
      payload: { cardId: 'card-7', origin: 'https://example.com', path: '/guide' },
    })
    await bus.flush()
    // Re-ingest exact same event id -> idempotent (no duplicate row)
    rt.ingestWorkflowEvent(ev1, { agentId: 'agent-main' })

    const idx = rt.listIndex({ agentId: 'agent-main' })
    assert.equal(idx.ok, true)
    assert.equal(idx.count, 3)
    const titles = idx.items.map(i => i.title)
    assert.ok(titles.some(t => t.includes('docs/plan.md')))
    assert.ok(titles.some(t => t.includes('code=0')))
    assert.ok(titles.some(t => t.includes('https://example.com/guide')))

    // Philosophy #1: human intent/decision/preference interpretation requires explicit confirmation
    assert.throws(() => {
      rt.putPage({
        agentId: 'agent-main',
        title: 'User prefers dark mode',
        summary: 'Inferred preference',
        body: 'Inferred without asking',
        isInterpretation: true,
        confirmedByHuman: false,
      })
    }, err => err.code === 'CONFIRMATION_REQUIRED')

    const confirmed = rt.putPage({
      agentId: 'agent-main',
      title: 'User prefers dark mode',
      summary: 'Confirmed preference',
      body: 'User confirmed dark theme',
      isInterpretation: true,
      confirmedByHuman: true,
    })
    assert.equal(confirmed.ok, true)

    // Philosophy #10: technical secrets never enter Agent Wiki (0 bytes)
    const fakeKey = ['sk', 'live1234567890abcdefghij'].join('-')
    assert.equal(containsTechnicalSecret(fakeKey), true)
    assert.throws(() => {
      rt.putPage({
        agentId: 'agent-main',
        title: 'API key note',
        summary: 'secret',
        body: `token=${fakeKey}`,
      })
    }, err => err.code === 'SECRET_POLICY_VIOLATION')
  } finally {
    bus.close()
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Philosophy #2 Read-Time Live ACL Re-Verification quarantines derived memories immediately on source revocation and restores on grant', () => {
  const dir = makeTempDir()
  const rt = createAgentWikiRuntime({ dataDir: dir })
  try {
    const pFinance = rt.putPage({
      agentId: 'agent-sales',
      title: 'Q4 Pricing Policy',
      summary: 'Internal margin rules',
      body: 'Margin floor 18%',
      sourceRef: 'drive://finance-restricted/q4-pricing.xlsx',
    })
    const pPublic = rt.putPage({
      agentId: 'agent-sales',
      title: 'Product Catalog',
      summary: 'Public product specs',
      body: 'Standard lineup',
      sourceRef: 'drive://public/catalog.pdf',
    })

    const before = rt.listIndex({ agentId: 'agent-sales' })
    assert.equal(before.count, 2)
    assert.equal(before.quarantinedCount, 0)

    // Revoke finance-restricted ACL dynamically
    const rev = rt.revokeSourceAcl({
      sourcePattern: 'drive://finance-restricted/*',
      agentId: 'agent-sales',
      reason: 'role_downgraded',
    })
    assert.equal(rev.ok, true)
    assert.equal(rev.aclEpoch, 2)

    const afterRevoke = rt.listIndex({ agentId: 'agent-sales' })
    assert.equal(afterRevoke.count, 1)
    assert.equal(afterRevoke.quarantinedCount, 1)
    assert.equal(afterRevoke.items[0].id, pPublic.page.id)

    // Direct inspect on revoked item must be quarantined with ZERO content leak
    const insp = rt.inspectEntry({ agentId: 'agent-sales', itemType: 'page', id: pFinance.page.id })
    assert.equal(insp.quarantined, true)
    assert.equal(insp.body, undefined)
    assert.equal(insp.summary, undefined)

    // Re-grant restores access immediately
    const granted = rt.grantSourceAcl({
      sourcePattern: 'drive://finance-restricted/*',
      agentId: 'agent-sales',
    })
    assert.equal(granted.ok, true)
    assert.equal(granted.aclEpoch, 3)

    const afterGrant = rt.listIndex({ agentId: 'agent-sales' })
    assert.equal(afterGrant.count, 2)
    assert.equal(afterGrant.quarantinedCount, 0)
  } finally {
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Philosophy #11 Ownership-Based Forget: personal 0-byte total vanish vs org 0-byte body wipe + minimal audit tombstone', () => {
  const dir = makeTempDir()
  const rt = createAgentWikiRuntime({ dataDir: dir })
  try {
    const pPersonal = rt.putPage({
      agentId: 'agent-personal',
      ownership: 'personal',
      title: 'Personal Draft',
      summary: 'Private thoughts',
      body: 'Delete with zero trace',
    })
    const forgotPersonal = rt.forgetEntry({
      agentId: 'agent-personal',
      ownership: 'personal',
      itemType: 'page',
      id: pPersonal.page.id,
    })
    assert.equal(forgotPersonal.ok, true)
    assert.equal(forgotPersonal.ownership, 'personal')
    assert.equal(forgotPersonal.tombstoneRecorded, false)
    assert.equal(forgotPersonal.tombstone, null)
    assert.equal(rt.inspectEntry({ agentId: 'agent-personal', itemType: 'page', id: pPersonal.page.id }), null)
    assert.equal(rt.listOrgTombstones().length, 0)

    const pOrg = rt.putPage({
      agentId: 'org-ops',
      ownership: 'org',
      title: 'Sensitive Vendor Memo',
      summary: 'Confidential summary',
      body: 'Confidential body text',
    })
    const forgotOrg = rt.forgetEntry({
      agentId: 'org-ops',
      ownership: 'org',
      itemType: 'page',
      id: pOrg.page.id,
    })
    assert.equal(forgotOrg.ok, true)
    assert.equal(forgotOrg.ownership, 'org')
    assert.equal(forgotOrg.tombstoneRecorded, true)
    assert.ok(forgotOrg.tombstone.requestedAt)
    assert.ok(forgotOrg.tombstone.deletedAt)
    // Strictly zero content/title/summary/sourceRef in tombstone
    const serializedTombstone = JSON.stringify(forgotOrg.tombstone)
    assert.equal(serializedTombstone.includes('Sensitive Vendor Memo'), false)
    assert.equal(serializedTombstone.includes('Confidential'), false)
    assert.equal(rt.inspectEntry({ agentId: 'org-ops', itemType: 'page', id: pOrg.page.id }), null)
    assert.equal(rt.listOrgTombstones().length, 1)
  } finally {
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('HTTP handler serves /v1/agent-wiki/* routes cleanly with health lint, correction, org-share, and ACL revoke', async () => {
  const dir = makeTempDir()
  const rt = createAgentWikiRuntime({ dataDir: dir })
  const send = (res, status, body) => { res.statusCode = status; res.body = body }
  let nextBody = {}
  const readBody = async () => nextBody
  const handler = createAgentWikiHttpHandler({ runtime: rt, send, readBody })

  try {
    // POST page
    nextBody = {
      agentId: 'agent-main',
      title: 'Release Checklist',
      summary: 'Steps before deploy',
      body: 'Run tests and hygiene scan',
      sourceRef: 'file://repo/checklist.md',
    }
    const rCreate = makeFakeRes()
    assert.equal(await handler({ method: 'POST' }, rCreate, new URL('http://127.0.0.1:39218/v1/agent-wiki/pages')), true)
    assert.equal(rCreate.statusCode, 201)
    const pageId = rCreate.body.page.id

    // GET index
    const rIdx = makeFakeRes()
    assert.equal(await handler({ method: 'GET' }, rIdx, new URL('http://127.0.0.1:39218/v1/agent-wiki/index?agentId=agent-main')), true)
    assert.equal(rIdx.statusCode, 200)
    assert.equal(rIdx.body.count, 1)

    // POST correct
    nextBody = { agentId: 'agent-main', pageId, reason: 'Add blind audit step', body: 'Run tests, blind audit, hygiene scan' }
    const rCorr = makeFakeRes()
    assert.equal(await handler({ method: 'POST' }, rCorr, new URL('http://127.0.0.1:39218/v1/agent-wiki/correct')), true)
    assert.equal(rCorr.statusCode, 200)

    // GET health
    const rHealth = makeFakeRes()
    assert.equal(await handler({ method: 'GET' }, rHealth, new URL('http://127.0.0.1:39218/v1/agent-wiki/health?agentId=agent-main')), true)
    assert.equal(rHealth.statusCode, 200)
    assert.equal(rHealth.body.ok, true)
    assert.ok(rHealth.body.health)

    // POST org-share
    const correctedPageId = rCorr.body.page?.id || rCorr.body.result?.current?.id || rCorr.body.result?.replacement?.id
    assert.ok(correctedPageId, 'corrected page id must be returned')
    nextBody = { agentId: 'agent-main', orgId: 'org-hq', itemType: 'page', id: correctedPageId, approvedBy: 'owner', reason: 'Team checklist' }
    const rShare = makeFakeRes()
    assert.equal(await handler({ method: 'POST' }, rShare, new URL('http://127.0.0.1:39218/v1/agent-wiki/org-share')), true)
    assert.equal(rShare.statusCode, 200)
    assert.equal(rShare.body.shared.shared, true)

    // POST acl revoke -> inspect returns 403 quarantined
    nextBody = { sourcePattern: 'file://repo/*', agentId: 'agent-main', reason: 'revoked' }
    const rRev = makeFakeRes()
    assert.equal(await handler({ method: 'POST' }, rRev, new URL('http://127.0.0.1:39218/v1/agent-wiki/acl/revoke')), true)
    assert.equal(rRev.statusCode, 200)

    const rInsp = makeFakeRes()
    assert.equal(await handler({ method: 'GET' }, rInsp, new URL(`http://127.0.0.1:39218/v1/agent-wiki/inspect?agentId=agent-main&itemType=page&id=${encodeURIComponent(correctedPageId)}`)), true)
    assert.equal(rInsp.statusCode, 403)
    assert.equal(rInsp.body.quarantined, true)
  } finally {
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('listIndex orgShared: only org-default for the current agent and item type survives refresh, edits and restart', async () => {
  const dir = makeTempDir()
  let rt = createAgentWikiRuntime({ dataDir: dir })
  const agentId = 'agent-main'
  const id = 'same/id'
  const approval = { orgId: 'org-default', approvedBy: 'private-approver', reason: 'private-reason' }
  const flags = () => {
    const result = rt.listIndex({ agentId })
    assert.doesNotMatch(JSON.stringify(result), /private-approver|private-reason|approvedBy|shareReason|sharedAt|shareUpdatedAt|ownerAgentId|orgId/)
    return result.items.map(row => [row.itemType, row.id, row.orgShared])
  }
  try {
    const store = rt.getStore(agentId)
    const page = { id, title: 'same page', body: 'page body', sourceRef: 'file://notes/page' }
    rt.putPage({ agentId, ...page })
    store.registerEvent({ eventId: id, idempotencyKey: 'same-event', kind: 'utterance', title: 'same event', summary: 'summary', sourceRef: 'file://notes/event' })
    rt.shareToOrg({ ...approval, orgId: 'org-other', agentId, itemType: 'page', id })
    // Even when two agents use the same physical DB, another owner's approval is not ours.
    const other = openAgentWikiStore({ dbPath: store.dbPath, agentId: 'agent-other' })
    try {
      other.putPage(page)
      other.shareWikiEntryToOrg({ ...approval, pageId: id })
    } finally { other.close() }
    rt.shareToOrg({ ...approval, agentId, itemType: 'event', id })
    assert.deepEqual(flags(), [['page', id, false], ['event', id, true]])
    rt.shareToOrg({ ...approval, agentId, itemType: 'page', id })
    rt.putPage({ agentId, id: 'z-other', title: 'new page', body: 'unrelated' })
    const both = [['page', id, true], ['page', 'z-other', false], ['event', id, true]]
    assert.deepEqual(flags(), both)
    rt.close()
    rt = createAgentWikiRuntime({ dataDir: dir })
    assert.deepEqual(flags(), both)
    rt.revokeOrgShare({ agentId, orgId: 'org-default', itemType: 'page', id })
    assert.deepEqual(flags(), [['page', id, false], ['page', 'z-other', false], ['event', id, true]])
    const handle = createAgentWikiHttpHandler({ runtime: rt, send: (res, status, body) => { res.statusCode = status; res.body = body } })
    const response = makeFakeRes()
    await handle({ method: 'GET' }, response, new URL('http://localhost/v1/agent-wiki/index?orgId=org-other&q=same'))
    assert.equal(response.statusCode, 200)
    assert.deepEqual(response.body.items.map(row => row.orgShared), [false, true])
    rt.revokeOrgShare({ agentId, orgId: 'org-default', itemType: 'event', id })
    assert.ok(flags().every(([, , flag]) => flag === false))
  } finally {
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('listIndex orgShared: one bounded query after ACL, filtering and limit, including shares beyond 200', t => {
  const dir = makeTempDir()
  const rt = createAgentWikiRuntime({ dataDir: dir })
  try {
    const store = rt.getStore()
    store.transaction(() => {
      for (let i = 0; i < 410; i++) {
        const id = `row/${String(i).padStart(3, '0')}`
        const sourceRef = i < 205 ? 'file://hidden/path' : null
        store.putPage({ id, title: id, body: 'not-indexed', sourceRef })
        store.shareWikiEntryToOrg({ orgId: 'org-default', pageId: id, approvedBy: 'private-approver' })
      }
    })
    rt.revokeSourceAcl({ agentId: store.agentId, sourcePattern: 'file://hidden/*' })
    const spies = ['get', 'all'].map(name => t.mock.method(StatementSync.prototype, name))
    const shareReads = () => spies.flatMap(s => s.mock.calls).filter(call => call.this.sourceSQL.includes('agent_wiki_org_shares'))
    const batch = rt.listIndex({ limit: 200 })
    assert.deepEqual([batch.quarantinedCount, batch.totalActiveCount, batch.count], [205, 205, 200])
    assert.ok(batch.items.every(row => row.orgShared === true))
    assert.equal(shareReads().length, 1)
    const last = rt.listIndex({ query: 'row/409', limit: 1 })
    assert.deepEqual(last.items.map(row => [row.id, row.orgShared]), [['row/409', true]])
    assert.equal(shareReads().length, 2)
    assert.doesNotMatch(JSON.stringify(shareReads()[1].arguments), /row\/000|row\/205|private-approver|not-indexed/)
    assert.equal(rt.listIndex({ query: 'row/000' }).count, 0)
    assert.equal(shareReads().length, 2, 'no share lookup for a quarantined-only result')
  } finally {
    rt.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function openWikiFixture(t) {
  const dataDir = makeTempDir()
  const runtimes = []
  t.after(() => {
    for (const rt of runtimes) rt.close()
    fs.rmSync(dataDir, { recursive: true, force: true })
  })
  return () => {
    const rt = createAgentWikiRuntime({ dataDir })
    runtimes.push(rt)
    return rt
  }
}

test('forget validates but cannot override registered or implicit ownership', t => {
  const open = openWikiFixture(t)
  const writer = open()
  const cases = [
    ['implicit', undefined, 'personal'],
    ['explicit', 'personal', 'personal'],
    ['team', 'org', 'org'],
    ['org-legal', 'personal', 'org'],
  ]
  for (const [agentId, ownership, expected] of cases) {
    const saved = writer.putPage({ agentId, ownership, id: 'p', title: 'Note', body: 'Draft' })
    assert.equal(saved.ownership, expected)
  }
  writer.close()
  const rt = open()
  for (const [agentId, , expected] of cases) {
    const target = { agentId, id: 'p' }
    assert.throws(() => rt.forgetEntry({ ...target, ownership: 'unknown' }), { code: 'AGENT_WIKI_INVALID_OWNERSHIP' })
    const result = rt.forgetEntry({ ...target, ownership: expected === 'org' ? 'personal' : 'org' })
    assert.equal(result.ownership, expected)
    assert.equal(result.tombstoneRecorded, expected === 'org')
    assert.equal(rt.inspectEntry(target), null)
  }
  assert.deepEqual(rt.listOrgTombstones().map(x => x.agentId), ['team', 'org-legal'])
})

test('rejected pages cannot register ownership or promote a personal agent', t => {
  const open = openWikiFixture(t)
  const rt = open()
  const agentId = 'author'
  const page = { agentId, id: 'original', title: 'Note', body: 'Draft' }
  const ownerFile = path.join(rt.rootDir, 'agent-ownership.json')
  assert.throws(() => rt.putPage({ ...page, ownership: 'unknown' }), { code: 'AGENT_WIKI_INVALID_OWNERSHIP' })
  assert.equal(rt.inspectEntry(page), null)
  rt.putPage({ ...page, ownership: 'personal' })
  rt.correctPage({ agentId, pageId: page.id, newPageId: 'revision', body: 'Revised' })
  const before = fs.readFileSync(ownerFile, 'utf8')
  assert.throws(() => rt.putPage({ ...page, ownership: 'org' }), { code: 'AGENT_WIKI_ALREADY_SUPERSEDED' })
  assert.equal(fs.readFileSync(ownerFile, 'utf8'), before)
  assert.equal(rt.listIndex({ agentId }).ownership, 'personal')
  rt.close()
  const reopened = open()
  assert.equal(reopened.forgetEntry(page).tombstoneRecorded, false)
  assert.ok(reopened.inspectEntry({ agentId, id: 'revision' }))
})

test('two wiki runtimes observe ownership upgrades and preserve other registrations', t => {
  const open = openWikiFixture(t)
  const a = open()
  const b = open()
  const page = { agentId: 'team', id: 'draft', title: 'Note', body: 'Draft' }
  a.putPage({ ...page, ownership: 'personal' })
  assert.equal(b.listIndex(page).ownership, 'personal')
  a.putPage({ ...page, id: 'next', ownership: 'org' })
  assert.equal(b.listIndex(page).ownership, 'org')
  b.getStore('other', { ownership: 'org' })
  assert.equal(a.listIndex({ agentId: 'other' }).ownership, 'org')
  assert.equal(b.putPage({ ...page, id: 'last', ownership: 'personal' }).ownership, 'org')
  assert.equal(b.forgetEntry(page).tombstoneRecorded, true)
  assert.equal(a.listOrgTombstones().length, 1)
  const reopened = open()
  for (const agentId of ['team', 'other']) assert.equal(reopened.listIndex({ agentId }).ownership, 'org')
})

test('syncing a newer epoch drops forgotten IDs but keeps other agents and entries', t => {
  const open = openWikiFixture(t)
  const a = open()
  const b = open()
  const page = { agentId: 'first', id: 'shared', title: 'Note', body: 'Draft' }
  a.putPage(page)
  b.listIndex(page)
  const other = a.putPage({ ...page, agentId: 'second' })
  a.forgetEntry(page)
  const epochFile = path.join(a.rootDir, 'state-epoch.json')
  const read = () => JSON.parse(fs.readFileSync(epochFile, 'utf8'))
  const deleted = read()
  assert.deepEqual(deleted.entryEpochs, { 'second\0shared': other.stateEpoch })
  const next = b.putPage({ ...page, id: 'kept' })
  assert.equal(next.stateEpoch, deleted.stateEpoch + 1)
  assert.deepEqual(read().entryEpochs, { ...deleted.entryEpochs, 'first\0kept': next.stateEpoch })
  assert.equal(open().inspectEntry(page), null)
})

for (const [op, file] of [
  ['replace', 'agent-ownership.json'], ['insert', 'agent-ownership.json'],
  ['replace', 'state-epoch.json'], ['insert', 'state-epoch.json'],
  ['correct', 'state-epoch.json'], ['forget', 'state-epoch.json'],
  ['forget', 'org-forget-tombstones.json'],
]) {
  test(`${op}: a failed ${file} publication preserves committed data and epoch`, t => {
    const open = openWikiFixture(t)
    const rt = open()
    const agentId = 'writer'
    const page = { agentId, id: 'old', title: 'Note', body: 'Original' }
    rt.putPage({ ...page, ownership: op === 'forget' ? 'org' : 'personal' })
    rt.putPage({ ...page, id: 'other' })
    if (op === 'forget') rt.forgetEntry({ agentId, id: 'other' })
    const snapshot = wiki => ({
      page: wiki.getStore(agentId).getPage(page.id),
      count: wiki.getStore(agentId).countPages(),
      owner: wiki.listIndex({ agentId }).ownership,
      epoch: wiki.getStateEpoch({ agentId }).stateEpoch,
      files: Object.fromEntries(fs.readdirSync(wiki.rootDir).filter(f => !f.includes('.sqlite'))
        .map(f => [f, fs.readFileSync(path.join(wiki.rootDir, f), 'utf8')])),
    })
    const before = snapshot(rt)
    const original = fs.renameSync
    let injected = false
    const fail = t.mock.method(fs, 'renameSync', (src, dest) => {
      if (!injected && dest === path.join(rt.rootDir, file)) {
        injected = true
        throw Object.assign(new Error('Synthetic publication failure'), { code: 'ENOSPC' })
      }
      return original(src, dest)
    })
    const write = () => {
      if (op === 'forget') return rt.forgetEntry(page)
      if (op === 'correct') return rt.correctPage({ agentId, pageId: page.id, newPageId: 'new', body: 'Revision' })
      return rt.putPage({ ...page, ownership: 'org', id: op === 'insert' ? 'new' : page.id, body: 'New' })
    }
    try { assert.throws(write, { code: 'ENOSPC' }) } finally { fail.mock.restore() }
    assert.equal(injected, true)
    assert.deepEqual(snapshot(rt), before)
    rt.close()
    const reopened = open()
    assert.deepEqual(snapshot(reopened), before)
    assert.equal(reopened.inspectEntry({ agentId, id: 'new' }), null)
    assert.equal(reopened.forgetEntry(page).tombstoneRecorded, op === 'forget')
  })
}

test('missing, invalid or downgraded organization ownership fails closed across reopen', t => {
  const open = openWikiFixture(t)
  let rt = open()
  const page = { agentId: 'team', id: 'p', title: 'Note', body: 'Retain' }
  rt.putPage({ ...page, ownership: 'org' })
  const file = path.join(rt.rootDir, 'agent-ownership.json')
  const before = fs.readFileSync(file)
  for (const value of [null, '{', '{}', '{"team":"organization"}', '{"team":"personal"}']) {
    if (value === null) fs.unlinkSync(file)
    else fs.writeFileSync(file, value)
    for (let i = 0; i < 2; ++i) {
      assert.throws(() => rt.forgetEntry(page), { httpStatus: 503 })
      assert.throws(() => rt.putPage({ ...page, ownership: 'personal' }), { httpStatus: 503 })
      assert.equal(rt.inspectEntry(page).body, page.body)
      assert.equal(rt.listOrgTombstones().length, 0)
      rt.close()
      rt = open()
    }
    fs.writeFileSync(file, before)
  }
  assert.equal(rt.forgetEntry(page).tombstoneRecorded, true)
})

test('a damaged ownership value cannot affect another agent; unreadable audits prevent org deletion', t => {
  const rt = openWikiFixture(t)()
  const page = { agentId: 'team', id: 'p', title: 'Note', body: 'Keep' }
  rt.putPage({ ...page, ownership: 'org' })
  const file = path.join(rt.rootDir, 'agent-ownership.json')
  const audit = path.join(rt.rootDir, 'org-forget-tombstones.json')
  fs.writeFileSync(file, '{"team":"invalid"}')
  rt.putPage({ ...page, agentId: 'other', ownership: 'personal' })
  assert.equal(JSON.parse(fs.readFileSync(file)).team, 'invalid')
  assert.throws(() => rt.forgetEntry(page), { httpStatus: 503 })
  assert.equal(rt.forgetEntry({ ...page, agentId: 'other' }).tombstoneRecorded, false)
  assert.equal(rt.getStore('other').orgOwnershipConfirmed, false)
  fs.writeFileSync(file, '{"team":"org","other":"personal"}')
  fs.writeFileSync(audit, '{')
  const epoch = rt.getStateEpoch(page).stateEpoch
  assert.throws(() => rt.forgetEntry(page), { httpStatus: 503 })
  assert.equal(rt.inspectEntry(page).body, page.body)
  assert.equal(rt.getStateEpoch(page).stateEpoch, epoch)
  assert.equal(fs.readFileSync(audit, 'utf8'), '{')
})

for (const op of ['put', 'correct', 'forget', 'org-forget']) {
  test(`${op}: successful publication needs no rollback file or post-commit unlink`, t => {
    const open = openWikiFixture(t)
    const rt = open()
    const page = { agentId: 'writer', id: 'page/target', title: 'Note', body: 'Original' }
    const org = op === 'org-forget'
    rt.putPage({ ...page, ownership: org ? 'org' : 'personal' })
    const foreign = path.join(rt.rootDir, 'state-epoch.json.other.rollback')
    fs.writeFileSync(foreign, 'not ours')
    const before = rt.getStateEpoch(page).stateEpoch
    const original = fs.unlinkSync
    let attempted = 0
    const block = t.mock.method(fs, 'unlinkSync', file => {
      if (path.dirname(file) === rt.rootDir) {
        attempted++
        throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      }
      return original(file)
    })
    try {
      if (op === 'put') rt.putPage({ ...page, body: 'Updated' })
      else if (op === 'correct') rt.correctPage({ agentId: page.agentId, pageId: page.id, newPageId: 'next', body: 'Updated' })
      else assert.equal(rt.forgetEntry(page).tombstoneRecorded, org)
    } finally { block.mock.restore() }
    assert.equal(attempted, 0)
    rt.close()
    const next = open()
    assert.equal(next.getStateEpoch(page).stateEpoch, before + 1)
    assert.equal(next.listOrgTombstones().length, Number(org))
    assert.equal(fs.readFileSync(foreign, 'utf8'), 'not ours')
    assert.deepEqual(fs.readdirSync(next.rootDir).filter(f => /\.(rollback|tmp)$/.test(f)), [path.basename(foreign)])
    if (op.endsWith('forget')) {
      assert.equal(next.inspectEntry(page), null)
      assert.equal(fs.readFileSync(path.join(next.rootDir, 'state-epoch.json')).includes(page.id), false)
    } else assert.equal(next.inspectEntry({ ...page, id: op === 'correct' ? 'next' : page.id }).body, 'Updated')
  })
}

test('a peer reading during failed registration never remembers an uncommitted org owner', t => {
  const open = openWikiFixture(t)
  const a = open(), b = open()
  const page = { agentId: 'writer', id: 'p', title: 'Note', body: 'Original' }
  a.putPage({ ...page, ownership: 'personal' })
  const owners = path.join(a.rootDir, 'agent-ownership.json')
  const originalBytes = '{ "writer" : "personal" }\n\n'
  fs.writeFileSync(owners, originalBytes)
  const rename = fs.renameSync
  let seen
  const fail = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest === path.join(a.rootDir, 'state-epoch.json')) {
      seen = b.listIndex(page).ownership
      throw Object.assign(new Error('Not published'), { code: 'ENOSPC' })
    }
    return rename(src, dest)
  })
  try { assert.throws(() => a.putPage({ ...page, ownership: 'org' }), { code: 'ENOSPC' }) } finally { fail.mock.restore() }
  assert.equal(seen, 'personal')
  assert.equal(fs.readFileSync(owners, 'utf8'), originalBytes)
  assert.equal(b.listIndex(page).ownership, 'personal')
  a.putPage({ ...page, ownership: 'org' })
  assert.equal(b.listIndex(page).ownership, 'org')
})

test('an interrupted first audit restore retries only its own transient cleanup', t => {
  const rt = openWikiFixture(t)()
  const page = { agentId: 'writer', id: 'p', title: 'Note', body: 'Original', ownership: 'org' }
  rt.putPage(page)
  const audit = path.join(rt.rootDir, 'org-forget-tombstones.json')
  const rename = fs.renameSync, unlink = fs.unlinkSync
  const fail = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest === path.join(rt.rootDir, 'state-epoch.json')) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    return rename(src, dest)
  })
  let interrupted = false
  const busy = t.mock.method(fs, 'unlinkSync', file => {
    if (file === audit && !interrupted) {
      interrupted = true
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    }
    return unlink(file)
  })
  try { assert.throws(() => rt.forgetEntry(page), { code: 'ENOSPC' }) } finally { fail.mock.restore(); busy.mock.restore() }
  assert.equal(interrupted, true)
  assert.equal(fs.existsSync(audit), false)
  assert.equal(rt.inspectEntry(page).body, page.body)
})

test('a failed publication cannot strand entry IDs in a persistently busy temporary file', t => {
  const rt = openWikiFixture(t)()
  const page = { agentId: 'writer', id: 'erase', title: 'Note', body: 'Original' }
  rt.putPage(page)
  const epoch = path.join(rt.rootDir, 'state-epoch.json')
  const rename = fs.renameSync, unlink = fs.unlinkSync
  let temp
  const fail = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (dest !== epoch) return rename(src, dest)
    temp = src
    throw Object.assign(new Error('full'), { code: 'ENOSPC' })
  })
  const busy = t.mock.method(fs, 'unlinkSync', file => {
    if (file === temp) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return unlink(file)
  })
  try { assert.throws(() => rt.putPage({ ...page, id: 'other' }), { code: 'ENOSPC' }) } finally {
    fail.mock.restore()
    busy.mock.restore()
  }
  assert.ok(temp)
  assert.equal(rt.forgetEntry(page).ok, true)
  if (fs.existsSync(temp)) assert.equal(fs.statSync(temp).size, 0)
})

test('SQLite commit failure restores prior files without a second rename', t => {
  const open = openWikiFixture(t)
  const a = open(), b = open()
  const page = { agentId: 'writer', id: 'p', title: 'Note', body: 'Original' }
  a.putPage({ ...page, ownership: 'personal' })
  const epoch = a.getStateEpoch(page).stateEpoch
  const files = () => ['agent-ownership.json', 'state-epoch.json'].map(f => fs.readFileSync(path.join(a.rootDir, f)))
  const prior = files()
  b.listIndex(page)
  const exec = DatabaseSync.prototype.exec, rename = fs.renameSync
  let failed = false, recoveryRenames = 0
  const commit = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql === 'COMMIT') {
      failed = true
      assert.equal(b.listIndex(page).ownership, 'personal')
      assert.equal(b.getStateEpoch(page).stateEpoch, epoch)
      throw new Error('commit unavailable')
    }
    return exec.call(this, sql)
  })
  const blocked = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (failed) { recoveryRenames++; throw new Error('rename unavailable') }
    return rename(src, dest)
  })
  try { assert.throws(() => a.putPage({ ...page, body: 'New', ownership: 'org' }), /commit unavailable/) } finally {
    commit.mock.restore()
    blocked.mock.restore()
  }
  assert.equal(recoveryRenames, 0)
  assert.deepEqual(files(), prior)
  assert.equal(a.inspectEntry(page).body, page.body)
  assert.equal(b.listIndex(page).ownership, 'personal')
  assert.equal(open().getStateEpoch(page).stateEpoch, epoch)
})

for (const audit of [true, false]) {
  test(`a locked first ${audit ? 'audit' : 'ownership'} file cannot preserve an uncommitted registration`, t => {
    const open = openWikiFixture(t)
    const rt = open()
    const page = { agentId: 'writer', id: 'p', title: 'Note', body: 'Original' }
    rt.putPage({ ...page, ownership: audit ? 'org' : undefined })
    const locked = path.join(rt.rootDir, audit ? 'org-forget-tombstones.json' : 'agent-ownership.json')
    const rename = fs.renameSync, unlink = fs.unlinkSync
    const fail = t.mock.method(fs, 'renameSync', (src, dest) => {
      if (dest === path.join(rt.rootDir, 'state-epoch.json')) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
      return rename(src, dest)
    })
    const busy = t.mock.method(fs, 'unlinkSync', file => {
      if (file === locked) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
      return unlink(file)
    })
    try {
      assert.throws(() => audit ? rt.forgetEntry(page) : rt.putPage({ ...page, body: 'New', ownership: 'org' }), { httpStatus: 503 })
    } finally { fail.mock.restore(); busy.mock.restore() }
    rt.close()
    const fresh = open()
    assert.equal(fresh.listIndex(page).ownership, audit ? 'org' : 'personal')
    assert.equal(fresh.inspectEntry(page).body, page.body)
    assert.deepEqual(fresh.listOrgTombstones(), [])
    assert.equal(fresh.forgetEntry(page).tombstoneRecorded, audit)
  })
}
