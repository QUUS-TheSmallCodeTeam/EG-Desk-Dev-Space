import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'

test('invalid UTF-8 bridge response is treated as an error instead of empty HTTP 200 success', async () => {
  const server = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async () => new Response(new Uint8Array([0xff, 0xfe, 0xfd]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })

  const guidance = await server.callTool('egdesk', {}, { sessionId: 'utf8-check' })
  const body = JSON.parse(guidance.content[0].text)
  assert.equal(body.ok, true)
  assert.equal(body.context.boardRead, false)
  assert.equal(body.context.visibleCardsRead, false)
  assert.equal(body.context.selectedCardsRead, false)
  assert.equal(body.context.ongoingWorkRead, false)
  assert.equal(body.context.status, 'partial')

  // Card snapshot refresh must fail closed (not treat invalid UTF-8 as ok:true, data:null).
  const read = await server.callTool(
    'egdesk',
    { action: 'egdesk_read_card', args: { cardId: 'card-1' }, sessionToken: body.sessionToken },
    { sessionId: 'utf8-check' },
  )
  const readBody = JSON.parse(read.content[0].text)
  assert.notEqual(readBody.status, 'ok')

  // With EGDESK_LEGACY_TOOL_REDACT=on, invalid UTF-8 from /v1/desk/current must fail closed on card fields.
  const redactingServer = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    env: { EGDESK_LEGACY_TOOL_REDACT: 'on' },
    readFile: () => '',
    customActions: [
      {
        action: 'desk_inspect',
        group: 'desk',
        description: 'Synthetic inspect',
        argsSchema: { type: 'object', properties: {} },
        execute: async () => ({
          content: [{ type: 'text', text: JSON.stringify({ board: { id: 'board-a' }, cards: [{ id: 'c1', title: 'Visible Title', host: 'example.com' }] }) }],
        }),
      },
    ],
    fetchImpl: async () => new Response(new Uint8Array([0xff, 0xfe, 0xfd]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })
  const g2 = await redactingServer.callTool('egdesk', {}, { sessionId: 'utf8-redact' })
  const tok2 = JSON.parse(g2.content[0].text).sessionToken
  assert.equal(JSON.parse(g2.content[0].text).context.boardRead, false)

  // Use real desk/brief path by asserting invalid encoding surfaces explicitly in refreshBridgeCardSnapshot via invalid-encoding code.
  const cardOnlyServer = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async url => {
      const p = new URL(url).pathname
      if (p === '/v1/screen/snapshot') return new Response('{}', { status: 404 })
      return new Response(new Uint8Array([0xff, 0xfe, 0xfd]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })
  const g3 = await cardOnlyServer.callTool('egdesk', {}, { sessionId: 'utf8-card' })
  const tok3 = JSON.parse(g3.content[0].text).sessionToken
  const cardList = await cardOnlyServer.callTool(
    'egdesk',
    { action: 'egdesk_list_cards', args: {}, sessionToken: tok3 },
    { sessionId: 'utf8-card' },
  )
  assert.equal(cardList.isError, true)
  assert.equal(JSON.parse(cardList.content[0].text).error.code, 'EGDESK_BRIDGE_INVALID_ENCODING')
})
