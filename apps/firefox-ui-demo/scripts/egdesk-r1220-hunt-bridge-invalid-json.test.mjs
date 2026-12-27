import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'

test('4C: HTTP 200 valid UTF-8 non-JSON bridge response fails with EGDESK_BRIDGE_INVALID_JSON instead of empty ok', async () => {
  const server = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async () => new Response('<html>502 Bad Gateway</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
  })

  const guidance = await server.callTool('egdesk', {}, { sessionId: 'html-200' })
  const guidanceBody = JSON.parse(guidance.content[0].text)
  assert.equal(guidanceBody.context.boardRead, false)
  assert.equal(guidanceBody.context.status, 'partial')

  const list = await server.callTool(
    'egdesk',
    { action: 'egdesk_list_cards', args: {}, sessionToken: guidanceBody.sessionToken },
    { sessionId: 'html-200' },
  )
  assert.equal(list.isError, true)
  assert.equal(JSON.parse(list.content[0].text).error.code, 'EGDESK_BRIDGE_INVALID_JSON')
})
