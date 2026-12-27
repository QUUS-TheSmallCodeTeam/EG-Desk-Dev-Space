import test from 'node:test'
import assert from 'node:assert/strict'
import { createDeskToolsHttpHandler } from '../helper/egdesk-desk-tools-http.mjs'

const VPC_ID = 'vpc:hunt1220'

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

function makeFakeVpc({ allowTools = ['desk_write', 'desk_inspect', 'desk_arrange', 'desk_connect', 'desk_annotate', 'desk_choreograph'], allowBoardIds = ['board-allowed'], maxBytes = 65536 } = {}) {
  let active = true
  let rev = 1
  const receipts = []
  const session = {
    vpcId: VPC_ID,
    resourceHost: 'host-a',
    leaseRevision: rev,
    lease: { allowTools, allowBoardIds, maxBytes },
  }
  const registry = {
    getSession(id) { return id === VPC_ID ? session : null },
    isLeaseActive(id, { expectedRevision } = {}) {
      if (id !== VPC_ID) return { active: false, code: 'VPC_NOT_FOUND' }
      if (!active) return { active: false, code: 'LEASE_REVOKED', reason: 'revoked' }
      if (expectedRevision !== undefined && expectedRevision !== rev) {
        return { active: false, code: 'LEASE_REVISION_MISMATCH', reason: 'mismatch' }
      }
      return { active: true, session }
    },
  }
  const broker = {
    recordExternalAuditReceipt(r) {
      receipts.push(r)
      return { id: `rcpt-${receipts.length}`, ...r }
    },
    async executeFeed({ params }) {
      return { ok: true, data: { board: { id: params?.boardId || 'board-allowed' } }, receipt: { id: 'feed-1' } }
    },
  }
  return {
    registry,
    broker,
    receipts,
    revoke() { active = false },
  }
}

const vpcHeaders = { 'x-egdesk-vpc-id': VPC_ID, 'x-egdesk-vpc-lease-revision': '1' }

test('VPC storyline dryRun rechecks lease after async plan builder and drops revoked result', async () => {
  const vpc = makeFakeVpc()
  const { out, send } = captureSend()
  const handler = createDeskToolsHttpHandler({
    send,
    readBody: async () => ({ mode: 'storyline', cardIds: ['c1', 'c2'], dryRun: true }),
    broadcast: () => {},
    clientCount: () => 0,
    vpcBroker: vpc.broker,
    vpcRegistry: vpc.registry,
    storylineDryPlanBuilder: async () => {
      vpc.revoke()
      return {
        ok: true,
        mode: 'storyline',
        template: 'row',
        placements: [{ id: 'c1', x: 0, y: 0 }],
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        warnings: [],
      }
    },
  })

  await handler(
    makeReq('POST', vpcHeaders),
    {},
    new URL('http://127.0.0.1/v1/desk/arrange?boardId=board-allowed'),
  )

  assert.equal(out.status, 403)
  assert.equal(out.payload?.ok, false)
  assert.equal(out.payload?.code, 'LEASE_REVOKED_MID_FLIGHT')
  assert.equal(out.payload?.placements, undefined)
  assert.ok(vpc.receipts.some(r => r.ok === false && r.code === 'LEASE_REVOKED_MID_FLIGHT'))
})

test('VPC rejects duplicate boardId query params when any value is outside allowBoardIds', async () => {
  // GET /v1/desk/inspect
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
      makeReq('GET', vpcHeaders),
      {},
      new URL('http://127.0.0.1/v1/desk/inspect?boardId=board-allowed&boardId=board-secret'),
    )
    assert.equal(out.status, 403, 'inspect must reject disallowed duplicate boardId')
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
    assert.ok(vpc.receipts.some(r => r.tool === 'desk_inspect' && r.ok === false && r.code === 'BOARD_NOT_PERMITTED'))
  }

  // POST /v1/desk/arrange
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let dispatched = 0
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ placements: [{ cardId: 'c1', x: 0, y: 0 }] }),
      broadcast: () => {},
      dispatchEvent: () => { dispatched += 1; return { ok: true, transportId: 't1' } },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(
      makeReq('POST', vpcHeaders),
      {},
      new URL('http://127.0.0.1/v1/desk/arrange?boardId=board-allowed&boardId=board-secret'),
    )
    assert.equal(out.status, 403, 'arrange must reject disallowed duplicate boardId')
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
    assert.equal(dispatched, 0)
  }

  // POST /v1/desk/visual-audit
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let dispatched = 0
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ goal: 'audit', runDecisionAudit: false }),
      broadcast: () => {},
      dispatchEvent: () => { dispatched += 1; return { ok: true, transportId: 't1' } },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(
      makeReq('POST', vpcHeaders),
      {},
      new URL('http://127.0.0.1/v1/desk/visual-audit?boardId=board-allowed&boardId=board-secret'),
    )
    assert.equal(out.status, 403, 'visual-audit must reject disallowed duplicate boardId')
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
    assert.equal(dispatched, 0)
  }
})

test('VPC enforces board scope for offlineContext.activeBoardId, body.boardIds, and nested result arrays', async () => {
  // offlineContext.activeBoardId
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: true }),
      broadcast: () => {},
      clientCount: () => 0,
      getOfflineContext: () => ({ activeBoardId: 'board-secret' }),
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
  }

  // body.boardIds
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: true, boardIds: ['board-allowed', 'board-secret'] }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
  }

  // visual-audit reply.result.topographySummary.cards[].boardId
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let reqBody = { goal: 'check', runDecisionAudit: false }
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
            result: {
              boardId: 'board-allowed',
              geometryAudit: { ok: true, boardId: 'board-allowed', elements: [] },
              topographySummary: { cards: [{ id: 'leak', boardId: 'board-secret', title: 'Secret' }] },
            },
          }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/visual-audit'))
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
  }

  // arrange reply.result.placements[].boardId
  {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    let reqBody = { placements: [{ cardId: 'c1', x: 0, y: 0 }] }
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
            result: {
              boardId: 'board-allowed',
              placements: [{ cardId: 'c1', boardId: 'board-secret' }],
            },
          }
          await handler(makeReq('POST'), {}, new URL('http://127.0.0.1/v1/desk/respond'))
        })
        return { ok: true, transportId: 't1' }
      },
      clientCount: () => 1,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 403)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED')
  }
})
