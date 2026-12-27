import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeskToolsHttpHandler } from '../helper/egdesk-desk-tools-http.mjs'

const VPC_ID = 'vpc:hunt1220b'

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

function makeFakeVpc() {
  const receipts = []
  const session = {
    vpcId: VPC_ID,
    resourceHost: 'host-a',
    leaseRevision: 1,
    lease: { allowTools: ['desk_write', 'desk_inspect', 'desk_arrange'], allowBoardIds: ['board-allowed'], maxBytes: 65536 },
  }
  const registry = {
    getSession(id) { return id === VPC_ID ? session : null },
    isLeaseActive(id) {
      return id === VPC_ID ? { active: true, session } : { active: false, code: 'VPC_NOT_FOUND' }
    },
  }
  const broker = {
    recordExternalAuditReceipt(r) {
      receipts.push(r)
      return { id: `rcpt-${receipts.length}`, ...r }
    },
    async executeFeed() { return { ok: true, data: {} } },
  }
  return { registry, broker, receipts }
}

test('storyline dryRun and visual-audit catch unexpected builder/decision throws with 500 redacted error and VPC receipt', async () => {
  // storyline dryRun throws
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: true }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
      storylineDryPlanBuilder: async () => {
        throw new Error('plan boom /tmp/secret-key.txt sk-1234567890abcdef1234')
      },
    })
    await assert.doesNotReject(() =>
      handler(
        makeReq('POST', { 'x-egdesk-vpc-id': VPC_ID, 'x-egdesk-vpc-lease-revision': '1' }),
        {},
        new URL('http://127.0.0.1/v1/desk/arrange?boardId=board-allowed'),
      ),
    )
    assert.equal(out.status, 500)
    assert.equal(out.payload?.ok, false)
    assert.equal(out.payload?.code, 'STORYLINE_PLAN_FAILED')
    assert.ok(!JSON.stringify(out.payload).includes('/tmp/secret-key.txt'))
    assert.ok(!JSON.stringify(out.payload).includes('sk-1234567890abcdef1234'))
    assert.ok(vpc.receipts.some(r => r.ok === false && r.code === 'STORYLINE_PLAN_FAILED'))
  }

  // offline non-dryRun storyline still returns 503 if dry plan builder throws
  {
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: false }),
      broadcast: () => {},
      clientCount: () => 0,
      storylineDryPlanBuilder: async () => {
        throw new Error('offline dry plan boom')
      },
    })
    await assert.doesNotReject(() =>
      handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/arrange')),
    )
    assert.equal(out.status, 503)
    assert.equal(out.payload?.code, 'DESK_SURFACE_OFFLINE')
  }

  // visual-audit decision client throws
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let reqBody = { goal: 'check', runDecisionAudit: true }
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => reqBody,
      broadcast: () => {},
      dispatchEvent: (ev) => {
        queueMicrotask(async () => {
          reqBody = {
            requestId: ev.requestId,
            transportId: 't1',
            ok: true,
            result: { boardId: 'board-allowed', geometryAudit: { ok: true, elements: [] }, auditedCardIds: [] },
          }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
      getDecisionClient: () => {
        throw new Error('decision boom /tmp/dec.key sk-1234567890abcdef1234')
      },
      isDecisionConfigured: () => true,
    })
    await assert.doesNotReject(() =>
      handler(
        makeReq('POST', { 'x-egdesk-vpc-id': VPC_ID, 'x-egdesk-vpc-lease-revision': '1' }),
        {},
        new URL('http://127.0.0.1/v1/desk/visual-audit'),
      ),
    )
    assert.equal(out.status, 500)
    assert.equal(out.payload?.ok, false)
    assert.equal(out.payload?.code, 'VISUAL_AUDIT_FAILED')
    assert.ok(!JSON.stringify(out.payload).includes('/tmp/dec.key'))
    assert.ok(!JSON.stringify(out.payload).includes('sk-1234567890abcdef1234'))
    assert.ok(vpc.receipts.some(r => r.tool === 'desk_audit_visual' && r.ok === false && r.code === 'VISUAL_AUDIT_FAILED'))
  }
})

test('RPC error responses redact local paths and secrets in reply.reason', async () => {
  for (const route of ['/v1/desk/arrange', '/v1/desk/visual-audit']) {
    const { out, send } = captureSend()
    let reqBody = route.endsWith('arrange')
      ? { placements: [{ cardId: 'c1', x: 0, y: 0 }] }
      : { goal: 'check', runDecisionAudit: false }
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => reqBody,
      broadcast: () => {},
      dispatchEvent: (ev) => {
        queueMicrotask(async () => {
          reqBody = {
            requestId: ev.requestId,
            transportId: 't1',
            ok: false,
            status: 400,
            reason: 'denied at /tmp/private/doc.txt with sk-1234567890abcdef1234',
            error: 'denied at /tmp/private/doc.txt with sk-1234567890abcdef1234',
          }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
    })
    await handler(makeReq('POST'), {}, new URL(`http://127.0.0.1${route}`))
    assert.equal(out.status, 400)
    assert.ok(!String(out.payload?.reason || '').includes('/tmp/private/doc.txt'), `${route} reason leaked local path`)
    assert.ok(!String(out.payload?.reason || '').includes('sk-1234567890abcdef1234'), `${route} reason leaked secret`)
  }
})

test('redactLiveInspectDeep and sanitizeOfflineContextDeep bound shared-reference DAG traversal', async () => {
  let dag = { leaf: 'ok' }
  for (let i = 0; i < 10; i += 1) {
    dag = { a: dag, b: dag, c: dag, d: dag } // 4^10 = 1,048,576 paths without budget
  }

  // redactLiveInspectDeep via RPC result
  {
    const { out, send } = captureSend()
    let reqBody = { placements: [{ cardId: 'c1', x: 0, y: 0 }] }
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => reqBody,
      broadcast: () => {},
      dispatchEvent: (ev) => {
        queueMicrotask(async () => {
          reqBody = { requestId: ev.requestId, transportId: 't1', ok: true, result: dag }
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
    assert.ok(elapsed < 250, `redactLiveInspectDeep DAG traversal too slow: ${elapsed}ms`)
  }

  // sanitizeOfflineContextDeep via offline GET /v1/desk/inspect
  {
    let smallDag = { leaf: 'ok' }
    for (let i = 0; i < 7; i += 1) {
      smallDag = { a: smallDag, b: smallDag, c: smallDag, d: smallDag, e: smallDag } // 5^7 = 78,125 paths
    }
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({}),
      broadcast: () => {},
      clientCount: () => 0,
      getOfflineContext: () => smallDag,
    })
    const start = Date.now()
    await handler(makeReq('GET'), {}, new URL('http://127.0.0.1/v1/desk/inspect'))
    const elapsed = Date.now() - start
    assert.equal(out.status, 200)
    assert.ok(elapsed < 250, `sanitizeOfflineContextDeep DAG traversal too slow: ${elapsed}ms`)
  }
})
