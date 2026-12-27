import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateDeskArrangePayload,
  validateDeskConnectPayload,
  createDeskToolsHttpHandler,
} from '../helper/egdesk-desk-tools-http.mjs'

const VPC_ID = 'vpc:revfix1220'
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

function makeFakeVpc({ allowTools = ['desk_write', 'desk_inspect', 'desk_arrange'], allowBoardIds = ['board-allowed'], maxBytes = 65536 } = {}) {
  let active = true
  const receipts = []
  const session = {
    vpcId: VPC_ID,
    resourceHost: 'host-a',
    leaseRevision: 1,
    lease: { allowTools, allowBoardIds, maxBytes },
  }
  const registry = {
    getSession(id) { return id === VPC_ID ? session : null },
    isLeaseActive(id) {
      if (id !== VPC_ID) return { active: false, code: 'VPC_NOT_FOUND' }
      if (!active) return { active: false, code: 'LEASE_REVOKED', reason: 'revoked' }
      return { active: true, session }
    },
  }
  const broker = {
    recordExternalAuditReceipt(r) {
      receipts.push(r)
      return { id: `rcpt-${receipts.length}`, ...r }
    },
    async executeFeed({ vpcId }) {
      if (vpcId !== VPC_ID) {
        return { ok: false, code: 'VPC_NOT_FOUND', error: `Virtual PC session not found: ${vpcId}` }
      }
      return { ok: true, data: { board: { id: 'board-allowed' } }, receipt: { id: 'feed-1' } }
    },
  }
  return { registry, broker, receipts, revoke() { active = false } }
}

test('R1: blocks Teredo private/loopback, documentation, and benchmark IPv6 URLs', () => {
  for (const url of [
    'http://[2001:0:4136:e378:8000:63bf:80ff:fffe]/',
    'http://[2001:db8::1]/',
    'http://[2001:2::1]/',
  ]) {
    const res = validateDeskArrangePayload({ openCards: [{ kind: 'browser', url }] })
    assert.equal(res.ok, false, `must block ${url}`)
    assert.equal(res.reason, 'unsafe-browser-url')
  }
})

test('C2-1: missing VPC with duplicate boardId params returns 404 VPC_NOT_FOUND without bogus receipt', async () => {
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
    makeReq('GET', { 'x-egdesk-vpc-id': 'vpc:missing' }),
    {},
    new URL('http://127.0.0.1/v1/desk/inspect?boardId=a&boardId=b'),
  )
  assert.equal(out.status, 404)
  assert.equal(out.payload?.code, 'VPC_NOT_FOUND')
  assert.equal(vpc.receipts.length, 0)
})

test('C2-3 & C2-4: VPC rejects disallowed boardId in body.items, connectors, cards[].board.id, topographySummary.activeBoardId, and boards[].id', async () => {
  // body.items[].boardId
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', items: [{ id: 'c1', boardId: 'board-secret' }], dryRun: true }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
  }

  for (const [label, result] of [
    ['connectors[].boardId', { boardId: 'board-allowed', connectors: [{ id: 'k1', boardId: 'board-secret' }] }],
    ['cards[].board.id', { boardId: 'board-allowed', cards: [{ id: 'c1', board: { id: 'board-secret' } }] }],
    ['topographySummary.activeBoardId', { boardId: 'board-allowed', topographySummary: { activeBoardId: 'board-secret' } }],
    ['boards[].id', { boardId: 'board-allowed', boards: [{ id: 'board-secret' }] }],
  ]) {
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
    assert.equal(out.status, 403, `${label} must be denied`)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED', `${label} code`)
  }
})

test('C2-5 & C2-6: storyline revokes before live dispatchEvent and omits offline 503 dryPlan on revoke or maxBytes breach', async () => {
  // C2-5 live dispatch prevented
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let dispatched = 0
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: false }),
      broadcast: () => {},
      dispatchEvent: () => {
        dispatched += 1
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
      storylineDryPlanBuilder: async () => {
        vpc.revoke()
        return { ok: true, placements: [{ id: 'c1', x: 0, y: 0 }] }
      },
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(dispatched, 0, 'must not dispatch surface mutation after lease revocation')
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'LEASE_REVOKED_MID_FLIGHT')
  }

  // C2-6 offline 503 dryPlan omitted after revoke
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: false }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
      storylineDryPlanBuilder: async () => {
        vpc.revoke()
        return { ok: true, placements: [{ id: 'c1', x: 0, y: 0 }] }
      },
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 503)
    assert.equal(out.payload?.dryPlan, undefined)
  }

  // C2-6 offline 503 dryPlan omitted when exceeding maxBytes
  {
    const vpc = makeFakeVpc({ maxBytes: 50 })
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: false }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
      storylineDryPlanBuilder: async () => ({
        ok: true,
        placements: [{ id: 'c1', x: 0, y: 0, note: 'x'.repeat(200) }],
      }),
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 503)
    assert.equal(out.payload?.dryPlan, undefined)
  }
})

test('C3-1 & C3-2: invalid computedPlan returns 500 STORYLINE_PLAN_FAILED and non-VPC inspect fallbackReason is redacted', async () => {
  // C3-1 null computedPlan
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: false }),
      broadcast: () => {},
      dispatchEvent: () => ({ ok: true, transportId: 't1' }),
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
      storylineDryPlanBuilder: async () => null,
    })
    await assert.doesNotReject(() =>
      handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange')),
    )
    assert.equal(out.status, 500)
    assert.equal(out.payload?.code, 'STORYLINE_PLAN_FAILED')
    assert.ok(vpc.receipts.some(r => r.ok === false && r.code === 'STORYLINE_PLAN_FAILED'))
  }

  // C3-2 fallbackReason redaction
  {
    const { out, send } = captureSend()
    let reqBody = {}
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => reqBody,
      broadcast: () => {},
      dispatchEvent: (ev) => {
        queueMicrotask(async () => {
          reqBody = { requestId: ev.requestId, transportId: 't1', ok: false, error: 'boom /tmp/secret.txt sk-1234567890abcdef1234' }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
    })
    await handler(makeReq('GET'), {}, new URL('http://127.0.0.1/v1/desk/inspect'))
    assert.equal(out.status, 200)
    assert.ok(!String(out.payload?.fallbackReason || '').includes('/tmp/secret.txt'))
    assert.ok(!String(out.payload?.fallbackReason || '').includes('sk-1234567890abcdef1234'))
  }
})

test('C3-3 & C3-4: offline nested/cyclic arrays are sanitized safely and string-leaf DAG fanout is bounded', async () => {
  // C3-3a nested array redaction
  {
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({}),
      broadcast: () => {},
      clientCount: () => 0,
      getOfflineContext: () => ({ matrix: [['secret /tmp/doc.txt sk-1234567890abcdef1234']] }),
    })
    await handler(makeReq('GET'), {}, new URL('http://127.0.0.1/v1/desk/inspect'))
    const serialized = JSON.stringify(out.payload)
    assert.ok(!serialized.includes('/tmp/doc.txt'), 'nested array leaked local path')
    assert.ok(!serialized.includes('sk-1234567890abcdef1234'), 'nested array leaked secret')
  }

  // C3-3b cyclic array
  {
    const cyc = []
    cyc.push(cyc)
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({}),
      broadcast: () => {},
      clientCount: () => 0,
      getOfflineContext: () => ({ cyc }),
    })
    await handler(makeReq('GET'), {}, new URL('http://127.0.0.1/v1/desk/inspect'))
    assert.doesNotThrow(() => JSON.stringify(out.payload))
  }

  // C3-4 string-leaf DAG fanout
  {
    let node = Array.from({ length: 256 }, (_, i) => `s${i}`)
    for (let i = 0; i < 6; i += 1) node = { a: node, b: node, c: node, d: node }
    const { out, send } = captureSend()
    let reqBody = { placements: [{ cardId: 'c1', x: 0, y: 0 }] }
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => reqBody,
      broadcast: () => {},
      dispatchEvent: (ev) => {
        queueMicrotask(async () => {
          reqBody = { requestId: ev.requestId, transportId: 't1', ok: true, result: node }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
    })
    const start = Date.now()
    await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    const elapsed = Date.now() - start
    assert.equal(out.status, 200)
    assert.ok(elapsed < 300, `string-leaf DAG traversal too slow: ${elapsed}ms`)
  }
})

test('C4-2 & C4-3: blocks repeated-prefix, omitted-kind, mismatched-kind self-loops and ZWSP-only connector label', () => {
  const blocked = [
    { from: 'frame:ef-1', to: { kind: 'frame', id: 'frame:frame:ef-1' }, label: 'next' },
    { from: 'card:c1', to: 'card:card:c1', label: 'next' },
    { from: 'ef-1', to: { id: 'ef-1', side: 'left' }, label: 'next' },
    { from: 'frame:ef-1', to: { id: 'frame:ef-1' }, label: 'next' },
    { from: 'card:c1', to: { kind: 'frame', id: 'card:c1' }, label: 'next' },
  ]
  for (const body of blocked) {
    assert.equal(validateDeskConnectPayload(body).ok, false, `must block ${JSON.stringify(body)}`)
  }

  const zwsp = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: '\u200b' })
  assert.equal(zwsp.ok, false)
  assert.equal(zwsp.reason, 'decorative-arrow-blocked')
})
