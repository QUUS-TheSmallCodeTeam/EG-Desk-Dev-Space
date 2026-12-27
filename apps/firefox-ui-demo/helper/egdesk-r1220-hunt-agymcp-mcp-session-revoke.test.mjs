import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  createAntigravityCardMcpServer,
} from './antigravity-card-mcp-server.mjs'

function sendSlowJsonPost(urlStr, nonce, firstHalf, secondHalf, onFirstChunkFlushed) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr)
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [ANTIGRAVITY_CARD_MCP_HEADER]: nonce,
        'Transfer-Encoding': 'chunked',
      },
    }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({
        status: res.statusCode,
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    req.write(firstHalf, () => {
      Promise.resolve(onFirstChunkFlushed()).then(() => {
        req.end(secondHalf)
      }, reject)
    })
  })
}

test('MCP-2: revoking a session during POST body read or in-flight readCard blocks execution and response', async t => {
  let readCalls = 0
  let releaseRead = null
  const readStarted = new Promise(resolve => {
    releaseRead = resolve
  })
  let resolveCardBody = null
  const cardReader = {
    async listCards() {
      return { status: 'ok', readOnly: true, count: 0, cards: [], truncated: false }
    },
    async readCard(cardId) {
      readCalls++
      if (cardId === 'slow-card') {
        releaseRead()
        await new Promise(resolve => { resolveCardBody = resolve })
        return {
          isError: false,
          body: { status: 'read', readOnly: true, source: 'desk', cardId, type: 'memo', title: 'Secret', visibleText: ['REVOKED_SESSION_SECRET_PAYLOAD'], truncated: false },
        }
      }
      return {
        isError: false,
        body: { status: 'read', readOnly: true, source: 'desk', cardId, type: 'memo', title: 'Normal', visibleText: ['SHOULD_NOT_RUN_AFTER_REVOKE'], truncated: false },
      }
    },
  }

  const server = createAntigravityCardMcpServer({ cardReader })
  t.after(() => server.close())
  const started = await server.ensureStarted()

  // Case A: session unregistered while POST body is still streaming
  const nonceA = server.registerSession({ threadId: 't-revoke-body' })
  const payloadA = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'egdesk_read_card', arguments: { cardId: 'body-race-card' } },
  })
  const split = Math.floor(payloadA.length / 2)
  const resA = await sendSlowJsonPost(
    started.url,
    nonceA,
    payloadA.slice(0, split),
    payloadA.slice(split),
    async () => {
      await new Promise(r => setTimeout(r, 30))
      server.unregisterSession(nonceA)
    },
  )
  assert.equal(resA.status, 403, `revoked session must get 403, got ${resA.status}: ${resA.body}`)
  assert.equal(readCalls, 0, 'cardReader.readCard must not execute after session revocation')
  assert.equal(resA.body.includes('SHOULD_NOT_RUN_AFTER_REVOKE'), false)

  // Case B: session deleted via DELETE /mcp while readCard is in-flight
  const nonceB = server.registerSession({ threadId: 't-revoke-inflight' })
  const inFlightReq = fetch(started.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      [ANTIGRAVITY_CARD_MCP_HEADER]: nonceB,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'egdesk_read_card', arguments: { cardId: 'slow-card' } },
    }),
  }).then(async r => ({ status: r.status, body: await r.text() }))

  await readStarted
  const delRes = await fetch(started.url, {
    method: 'DELETE',
    headers: { [ANTIGRAVITY_CARD_MCP_HEADER]: nonceB },
  })
  assert.equal(delRes.status, 200)
  resolveCardBody()

  const resB = await inFlightReq
  assert.equal(resB.status, 403, `revoked in-flight request must not return 200, got ${resB.status}: ${resB.body}`)
  assert.equal(resB.body.includes('REVOKED_SESSION_SECRET_PAYLOAD'), false)
  assert.ok(server.stats().authFailed >= 2)
})
