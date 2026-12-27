import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'

test('B2-1: HTTP 204 No Content on GET-only fetchBridgeJson fails with EGDESK_BRIDGE_INVALID_JSON', async () => {
  const server = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async () => new Response(null, { status: 204 }),
  })

  const guidance = await server.callTool('egdesk', {}, { sessionId: 'r3-204' })
  const gBody = JSON.parse(guidance.content[0].text)
  assert.equal(gBody.context.boardRead, false)
  assert.equal(gBody.context.status, 'partial')

  const list = await server.callTool(
    'egdesk',
    { action: 'egdesk_list_cards', args: {}, sessionToken: gBody.sessionToken },
    { sessionId: 'r3-204' },
  )
  assert.equal(list.isError, true)
  assert.equal(JSON.parse(list.content[0].text).error.code, 'EGDESK_BRIDGE_INVALID_JSON')
})
