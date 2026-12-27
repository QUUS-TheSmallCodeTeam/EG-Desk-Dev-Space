import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateDeskConnectPayload,
  createDeskToolsHttpHandler,
} from '../helper/egdesk-desk-tools-http.mjs'

const VPC_ID = 'vpc:revfix2'
const vpcHeaders = { 'x-egdesk-vpc-id': VPC_ID, 'x-egdesk-vpc-lease-revision': '1' }

function makeReq(method, headers = {}) {
  return { method, headers }
}

function captureSend() {
  const out = {}
  return {
    out,
    send(_res, status, payload) {
      out.status = status
      out.payload = payload
    },
  }
}

function makeFakeVpc({ allowTools = ['desk_write', 'desk_inspect', 'desk_arrange'], allowBoardIds = ['board-allowed'], maxBytes = 1048576 } = {}) {
  let active = true
  let leaseRevision = 1
  const receipts = []
  const session = {
    vpcId: VPC_ID,
    resourceHost: 'host-a',
    leaseRevision,
    lease: { allowTools, allowBoardIds, maxBytes },
  }
  const registry = {
    getSession(id) { return id === VPC_ID ? session : null },
    isLeaseActive(id, { expectedRevision } = {}) {
      if (id !== VPC_ID) return { active: false, code: 'VPC_NOT_FOUND' }
      if (!active) return { active: false, code: 'LEASE_REVOKED', reason: 'revoked' }
      if (expectedRevision !== undefined && expectedRevision !== leaseRevision) {
        return { active: false, code: 'LEASE_REVISION_MISMATCH', reason: 'revision mismatch' }
      }
      return { active: true, session }
    },
  }
  const broker = {
    recordExternalAuditReceipt(r) {
      receipts.push(r)
      return { id: `rcpt-${receipts.length}`, ...r }
    },
    async executeFeed({ vpcId, leaseRevision: rev }) {
      const check = registry.isLeaseActive(vpcId, { expectedRevision: rev })
      if (!check.active) return { ok: false, code: check.code, error: check.reason }
      return { ok: true, data: { board: { id: 'board-allowed' } }, receipt: { id: 'feed-1' } }
    },
  }
  return {
    registry,
    broker,
    receipts,
    revoke() { active = false },
  }
}

function makeBudgetBustingDecoy(buckets = 18, perBucket = 256) {
  const out = {}
  for (let b = 0; b < buckets; b += 1) {
    out[`b${b}`] = Array.from({ length: perBucket }, () => ({}))
  }
  return out
}

test('C2-P3: preBoardScope fails closed when request body exceeds boardId scan budget', async () => {
  const vpc = makeFakeVpc()
  const { out, send } = captureSend()
  const handler = createDeskToolsHttpHandler({
    send,
    readBody: async () => ({
      mode: 'storyline',
      dryRun: true,
      ...makeBudgetBustingDecoy(18, 256),
      items: [{ id: 'c1', boardId: 'board-secret' }],
    }),
    broadcast: () => {},
    clientCount: () => 0,
    vpcBroker: vpc.broker,
    vpcRegistry: vpc.registry,
  })
  await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
  assert.equal(out.status, 403)
  assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
})

test('C2-P3b: preBoardScope fails closed when array exceeds 256 entries with forbidden boardId past index 255', async () => {
  const vpc = makeFakeVpc()
  const { out, send } = captureSend()
  const decoy = Array.from({ length: 260 }, () => ({}))
  decoy.push({ boardId: 'board-secret' })
  const handler = createDeskToolsHttpHandler({
    send,
    readBody: async () => ({
      mode: 'storyline',
      cardIds: ['c1'],
      dryRun: true,
      decoy,
    }),
    broadcast: () => {},
    clientCount: () => 0,
    vpcBroker: vpc.broker,
    vpcRegistry: vpc.registry,
  })
  await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
  assert.equal(out.status, 403)
  assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
})

test('C2-P1/P2/P4/P5: postBoardScope blocks nested arrays, depth 7..12, board child properties, and >budget replies', async () => {
  let depth7 = { boardId: 'board-secret', secret: 'DEPTH7_LEAK' }
  for (let i = 0; i < 6; i += 1) depth7 = { child: depth7 }

  const cases = [
    ['nested array (C2-P1)', { boardId: 'board-allowed', rows: [[{ boardId: 'board-secret', secret: 'NESTED_ARRAY_LEAK' }]] }],
    ['depth 7 (C2-P2)', { boardId: 'board-allowed', tree: depth7 }],
    ['budget overflow (C2-P4)', { boardId: 'board-allowed', ...makeBudgetBustingDecoy(18, 256), leak: { boardId: 'board-secret', secret: 'BUDGET_LEAK' } }],
    ['board child cards (C2-P5)', { board: { id: 'board-allowed', cards: [{ id: 'c1', boardId: 'board-secret', secret: 'BOARD_CHILD_LEAK' }] } }],
  ]

  for (const [label, result] of cases) {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let reqBody = { placements: [{ cardId: 'c1', x: 0, y: 0 }] }
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => reqBody,
      broadcast: () => {},
      dispatchEvent: (ev) => {
        queueMicrotask(async () => {
          reqBody = { requestId: ev.requestId, transportId: 't1', ok: true, result }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 403, `${label} must return 403`)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED', `${label} code`)
    const serialized = JSON.stringify(out.payload)
    assert.ok(!serialized.includes('LEAK'), `${label} leaked secret payload`)
  }
})

test('C2-P6: GET /v1/desk/inspect checks lease active/revision before duplicate boardId allowlist', async () => {
  // revoked lease + duplicate boardId with forbidden value
  {
    const vpc = makeFakeVpc()
    vpc.revoke()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({}),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(
      makeReq('GET', { 'x-egdesk-vpc-id': VPC_ID, 'x-egdesk-vpc-lease-revision': '999' }),
      {},
      new URL('http://127.0.0.1/v1/desk/inspect?boardId=board-allowed&boardId=board-secret'),
    )
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'LEASE_REVOKED')
    assert.equal(vpc.receipts.length, 0)
  }

  // active lease + wrong revision + duplicate boardId with forbidden value
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({}),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(
      makeReq('GET', { 'x-egdesk-vpc-id': VPC_ID, 'x-egdesk-vpc-lease-revision': '999' }),
      {},
      new URL('http://127.0.0.1/v1/desk/inspect?boardId=board-allowed&boardId=board-secret'),
    )
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'LEASE_REVISION_MISMATCH')
    assert.equal(vpc.receipts.length, 0)
  }
})

test('C2-P7: offline catalog with other boards does not false-positive when activeBoardId is permitted', async () => {
  const vpc = makeFakeVpc()
  const { out, send } = captureSend()
  const handler = createDeskToolsHttpHandler({
    send,
    readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: true }),
    broadcast: () => {},
    clientCount: () => 0,
    getOfflineContext: () => ({ activeBoardId: 'board-allowed', boards: [{ id: 'board-allowed' }, { id: 'board-other' }] }),
    vpcBroker: vpc.broker,
    vpcRegistry: vpc.registry,
  })
  await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
  assert.equal(out.status, 200)
  assert.equal(out.payload?.ok, true)
})

test('C4-P2 & C4-P3: rejects empty-ID prefixes, mixed prefixes, kind/type conflicts, and invisible control-char connector labels', () => {
  const badEndpoints = [
    { from: 'card:', to: 'frame:', label: 'next' },
    { from: 'CARD:', to: 'c2', label: 'next' },
    { from: 'card:frame:ef-1', to: 'frame:ef-1', label: 'next' },
    { from: 'card:c1', to: { kind: 'frame', id: 'frame:card:c1' }, label: 'next' },
    { from: 'c1', to: { kind: 'card', type: 'frame', id: 'c1' }, label: 'next' },
    { from: 'CARD:c1', to: { kind: 'card', id: 'c1' }, label: 'next' },
  ]
  for (const body of badEndpoints) {
    assert.equal(validateDeskConnectPayload(body).ok, false, `must block ${JSON.stringify(body)}`)
  }

  for (const invisible of ['\u3164', '\u2800', '\u180e', '\u034f', '\x01', '\x7f', '\t\n']) {
    const addRes = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: invisible })
    assert.equal(addRes.ok, false, `add must block invisible label ${JSON.stringify(invisible)}`)
    assert.equal(addRes.reason, 'decorative-arrow-blocked')

    const updRes = validateDeskConnectPayload({ action: 'update', id: 'conn-1', label: invisible })
    assert.equal(updRes.ok, false, `update must block invisible label ${JSON.stringify(invisible)}`)
    assert.equal(updRes.reason, 'decorative-arrow-blocked')
  }

  // Tabs/newlines still act as word separators so 7-word verbose label cannot collapse to 1 word
  const tabVerbose = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: 'a\tb\nc\td\ne\tf\ng' })
  assert.equal(tabVerbose.ok, false)
  assert.equal(tabVerbose.reason, 'label-too-verbose')

  // Benign labels stay allowed
  assert.equal(validateDeskConnectPayload({ from: 'c1', to: 'c2', label: '정산 결과 전달' }).ok, true)
  assert.equal(validateDeskConnectPayload({ from: 'c1', to: 'c2', label: '하나 둘 셋 넷 다섯 여섯' }).ok, true)
})
