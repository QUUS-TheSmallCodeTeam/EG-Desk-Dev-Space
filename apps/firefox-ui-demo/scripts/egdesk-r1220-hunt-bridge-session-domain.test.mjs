import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'

function makeServer() {
  const baseUrl = 'http://127.0.0.1:49999'
  return createEgdeskMcpServer({
    baseUrl,
    readFile: () => '',
    customActions: [
      {
        action: 'ping_op',
        group: 'desk',
        description: 'Synthetic ping action for session key domain separation',
        argsSchema: { type: 'object', properties: {} },
        execute: async () => ({ content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }),
      },
    ],
    getGuidanceContext: async () => ({
      bridgeOrigin: baseUrl,
      reachable: true,
      status: 'ok',
      note: 'synthetic',
      board: { id: 'board-a', title: 'Board A' },
      boardRead: true,
      visibleCards: [],
      visibleCardsCount: 0,
      visibleCardsRead: true,
      selectedCards: [],
      selectedCardsRead: true,
      ongoingWork: { activeRuns: [], storyline: null, activeWorkers: 0, backlog: null },
      ongoingWorkRead: true,
    }),
  })
}

test('1A: forged sha256:<hex> short sessionId cannot collide with hashed >160-char session', async () => {
  const server = makeServer()
  const longSession = 'L'.repeat(161)
  const forged = `sha256:${createHash('sha256').update(longSession).digest('hex')}`
  assert.ok(forged.length <= 160)

  const gLong = await server.callTool('egdesk', {}, { sessionId: longSession })
  const tokenLong = JSON.parse(gLong.content[0].text).sessionToken

  assert.equal(server.isGuided(forged), false)
  assert.equal(server.currentSessionToken(forged), null)

  const steal = await server.callTool(
    'egdesk',
    { action: 'ping_op', args: {}, sessionToken: tokenLong },
    { sessionId: forged },
  )
  assert.equal(steal.isError, true)
  assert.equal(JSON.parse(steal.content[0].text).error.code, 'GUIDANCE_REQUIRED')

  server.clearSession(forged)
  assert.equal(server.isGuided(longSession), true)
  assert.equal(server.currentSessionToken(longSession), tokenLong)
})

test('1A-default: literal "default" sessionId does not collide with omitted/blank sessionId', async () => {
  const server = makeServer()
  await server.callTool('egdesk', {}, {})
  assert.equal(server.isGuided(undefined), true)
  assert.equal(server.isGuided('   '), true)
  assert.equal(server.isGuided('default'), false)
  assert.equal(server.isGuided('raw:default'), false)
})
