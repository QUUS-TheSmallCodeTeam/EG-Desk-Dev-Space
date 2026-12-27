import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  createAntigravityCardMcpServer,
} from './antigravity-card-mcp-server.mjs'

test('MCP-1: JSON-RPC requests with invalid id members return -32600 instead of 202 notification', async t => {
  const server = createAntigravityCardMcpServer()
  t.after(() => server.close())
  const started = await server.ensureStarted()
  const nonce = server.registerSession({ threadId: 't-rpc-id' })

  const post = async body => {
    const res = await fetch(started.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [ANTIGRAVITY_CARD_MCP_HEADER]: nonce,
      },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, text, json: text ? JSON.parse(text) : null }
  }

  // True notification (no id member) still returns null / HTTP 202
  const notifReply = await server.handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, {}, nonce)
  assert.equal(notifReply, null)
  const notifHttp = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(notifHttp.status, 202)
  assert.equal(notifHttp.text, '')
  assert.equal(server.stats().rejected, 0)

  // Valid edge-case IDs (0 and empty string) continue to work
  const zeroRes = await post({ jsonrpc: '2.0', id: 0, method: 'ping' })
  assert.equal(zeroRes.status, 200)
  assert.deepEqual(zeroRes.json, { jsonrpc: '2.0', id: 0, result: {} })
  const emptyStrRes = await post({ jsonrpc: '2.0', id: '', method: 'ping' })
  assert.equal(emptyStrRes.status, 200)
  assert.deepEqual(emptyStrRes.json, { jsonrpc: '2.0', id: '', result: {} })

  // Invalid present id members must NOT be treated as notifications (202)
  const invalidIds = [
    null,
    1.5,
    true,
    false,
    {},
    [],
    'a'.repeat(301),
    9007199254740993,
  ]
  for (const badId of invalidIds) {
    const direct = await server.handleRpc({ jsonrpc: '2.0', id: badId, method: 'tools/list' }, {}, nonce)
    assert.ok(direct && direct.error, `handleRpc must reject invalid id ${JSON.stringify(badId)}`)
    assert.equal(direct.id, null)
    assert.equal(direct.error.code, -32600)

    const httpRes = await post({ jsonrpc: '2.0', id: badId, method: 'tools/list' })
    assert.equal(httpRes.status, 200, `HTTP POST must return JSON-RPC error for invalid id ${JSON.stringify(badId)}`)
    assert.equal(httpRes.json?.id, null)
    assert.equal(httpRes.json?.error?.code, -32600)
  }

  assert.equal(server.stats().rejected, invalidIds.length * 2)
})
