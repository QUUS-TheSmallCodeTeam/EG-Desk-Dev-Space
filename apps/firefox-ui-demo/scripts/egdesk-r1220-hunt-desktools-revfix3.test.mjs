import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateDeskConnectPayload,
  createDeskToolsHttpHandler,
} from '../helper/egdesk-desk-tools-http.mjs'

const VPC_ID = 'vpc:revfix3'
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
      return id === VPC_ID ? { active: true, session } : { active: false, code: 'VPC_NOT_FOUND' }
    },
  }
  const broker = {
    recordExternalAuditReceipt(r) {
      receipts.push(r)
      return { id: `rcpt-${receipts.length}`, ...r }
    },
    async executeFeed({ vpcId, tool }) {
      const check = registry.isLeaseActive(vpcId)
      if (!check.active) return { ok: false, code: check.code, error: 'not active' }
      if (!allowTools.includes(tool)) return { ok: false, code: 'TOOL_NOT_PERMITTED', error: 'tool denied' }
      return { ok: true, data: { board: { id: 'board-allowed' } }, receipt: { id: 'feed-1' } }
    },
  }
  return { registry, broker, receipts }
}

test('P-A1a~d & P-A2a: VPC rejects disallowed boardId inside boardIds objects/arrays and nested boards arrays', async () => {
  // reply.result cases
  const resultCases = [
    ['P-A1a boardIds object array', { boardId: 'board-allowed', boardIds: [{ boardId: 'board-secret', secret: 'LEAK_A1A' }] }],
    ['P-A1b boardIds nested object', { boardId: 'board-allowed', boardIds: { nested: { boardId: 'board-secret', secret: 'LEAK_A1B' } } }],
    ['P-A1d boardIds nested string array', { boardId: 'board-allowed', boardIds: [['board-secret']], secret: 'LEAK_A1D' }],
    ['P-A2a boards nested object array', { boardId: 'board-allowed', boards: [[{ id: 'board-secret', secret: 'LEAK_A2A' }]] }],
  ]
  for (const [label, result] of resultCases) {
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
    assert.ok(!JSON.stringify(out.payload).includes('LEAK_'), `${label} leaked payload`)
  }

  // P-A1c request body.boardIds nested object / object array
  for (const [label, boardIds] of [
    ['body.boardIds nested object', { nested: { boardId: 'board-secret' } }],
    ['body.boardIds object array', [{ boardId: 'board-secret' }]],
  ]) {
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: true, boardIds }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange'))
    assert.equal(out.status, 403, `${label} must return 403`)
    assert.equal(out.payload?.code, 'BOARD_NOT_PERMITTED', `${label} code`)
  }

  // Cyclic boardIds array must fail safe without RangeError
  {
    const cyc = ['board-allowed']
    cyc.push(cyc)
    const vpc = makeFakeVpc()
    const { out, send } = captureSend()
    const handler = createDeskToolsHttpHandler({
      send,
      readBody: async () => ({ mode: 'storyline', cardIds: ['c1'], dryRun: true, boardIds: cyc }),
      broadcast: () => {},
      clientCount: () => 0,
      vpcBroker: vpc.broker,
      vpcRegistry: vpc.registry,
    })
    await assert.doesNotReject(() => handler(makeReq('POST', vpcHeaders), {}, new URL('http://127.0.0.1/v1/desk/arrange')))
    assert.equal(out.status, 200)
  }
})

test('P-B1: GET /v1/desk/inspect checks allowTools desk_inspect before duplicate boardId allowlist', async () => {
  const vpc = makeFakeVpc({ allowTools: ['file_list'], allowBoardIds: ['board-allowed', 'board-allowed-2'] })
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
  assert.equal(out.status, 403)
  assert.equal(out.payload?.code, 'TOOL_NOT_PERMITTED')
  assert.equal(vpc.receipts.length, 0)
})

test('P-C1a~e: rejects blocked safe ID names after stripping card:/frame: prefixes', () => {
  const blocked = [
    { from: 'card:__proto__', to: 'c2', label: 'next' },
    { from: { kind: 'card', id: 'card:__proto__' }, to: 'c2', label: 'next' },
    { from: { id: 'frame:constructor' }, to: 'c2', label: 'next' },
    { from: { id: 'card:prototype' }, to: 'c2', label: 'next' },
    { from: 'FRAME:__PROTO__', to: 'c2', label: 'next' },
  ]
  for (const body of blocked) {
    assert.equal(validateDeskConnectPayload(body).ok, false, `must block ${JSON.stringify(body)}`)
  }
})

test('P-D1a~g: rejects C1 control, halfwidth Hangul filler, variation selector, Khmer invisible, and Unicode tag labels', () => {
  for (const invisible of ['\uffa0', '\u0085', '\u009b', '\ufe0f', '\u17b4', '\u{e0020}']) {
    const addRes = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: invisible })
    assert.equal(addRes.ok, false, `add must block ${JSON.stringify(invisible)}`)
    assert.equal(addRes.reason, 'decorative-arrow-blocked')

    const updRes = validateDeskConnectPayload({ action: 'update', id: 'conn-1', label: invisible })
    assert.equal(updRes.ok, false, `update must block ${JSON.stringify(invisible)}`)
    assert.equal(updRes.reason, 'decorative-arrow-blocked')
  }

  const nelVerbose = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: 'a\u0085b\u0085c\u0085d\u0085e\u0085f\u0085g' })
  assert.equal(nelVerbose.ok, false)
  assert.equal(nelVerbose.reason, 'label-too-verbose')

  // Benign labels stay allowed
  assert.equal(validateDeskConnectPayload({ from: 'c1', to: 'c2', label: '정산 결과 전달' }).ok, true)
  assert.equal(validateDeskConnectPayload({ from: 'c1', to: 'c2', label: '⚠️ 주의' }).ok, true)
})
