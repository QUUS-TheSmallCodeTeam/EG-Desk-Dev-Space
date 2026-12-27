import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'

async function assertInvalidJsonOnBody(sessionId, body) {
  const server = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:49999',
    readFile: () => '',
    fetchImpl: async () => new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  })
  const guidance = await server.callTool('egdesk', {}, { sessionId })
  const gBody = JSON.parse(guidance.content[0].text)
  assert.equal(gBody.context.boardRead, false)
  assert.equal(gBody.context.status, 'partial')

  const list = await server.callTool(
    'egdesk',
    { action: 'egdesk_list_cards', args: {}, sessionToken: gBody.sessionToken },
    { sessionId },
  )
  assert.equal(list.isError, true)
  assert.equal(JSON.parse(list.content[0].text).error.code, 'EGDESK_BRIDGE_INVALID_JSON')
}

test('F3-1 empty: HTTP 200 empty body fails with EGDESK_BRIDGE_INVALID_JSON', async () => {
  await assertInvalidJsonOnBody('f3-empty', '')
})

test('F3-1 whitespace: HTTP 200 whitespace-only body fails with EGDESK_BRIDGE_INVALID_JSON', async () => {
  await assertInvalidJsonOnBody('f3-ws', '   \n\t  ')
})

test('F3-2 null: HTTP 200 JSON null fails with EGDESK_BRIDGE_INVALID_JSON', async () => {
  await assertInvalidJsonOnBody('f3-null', 'null')
})

test('F3-2 array: HTTP 200 JSON array fails with EGDESK_BRIDGE_INVALID_JSON', async () => {
  await assertInvalidJsonOnBody('f3-array', '[]')
})

test('F3-2 string: HTTP 200 JSON string primitive fails with EGDESK_BRIDGE_INVALID_JSON', async () => {
  await assertInvalidJsonOnBody('f3-string', '"<html>502</html>"')
})
