import test from 'node:test'
import assert from 'node:assert/strict'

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
        description: 'Synthetic ping action for session isolation check',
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

test('sessionId values longer than 160 chars with same prefix stay isolated', async () => {
  const server = makeServer()
  const prefix = 'p'.repeat(160)
  const sessA = `${prefix}-session-A`
  const sessB = `${prefix}-session-B`

  const guidanceA = await server.callTool('egdesk', {}, { sessionId: sessA })
  const tokenA = JSON.parse(guidanceA.content[0].text).sessionToken
  assert.ok(typeof tokenA === 'string' && tokenA.startsWith('egd-sess-'))

  // Session B has never called guidance, so it must not inherit session A's state.
  assert.equal(server.isGuided(sessB), false)
  assert.equal(server.currentSessionToken(sessB), null)

  const steal = await server.callTool(
    'egdesk',
    { action: 'ping_op', args: {}, sessionToken: tokenA },
    { sessionId: sessB },
  )
  assert.equal(steal.isError, true)
  assert.equal(JSON.parse(steal.content[0].text).error.code, 'GUIDANCE_REQUIRED')

  // Clearing session B must not clear session A.
  server.clearSession(sessB)
  assert.equal(server.isGuided(sessA), true)
  assert.equal(server.currentSessionToken(sessA), tokenA)

  // Session B completes its own guidance and gets a distinct token.
  const guidanceB = await server.callTool('egdesk', {}, { sessionId: sessB })
  const tokenB = JSON.parse(guidanceB.content[0].text).sessionToken
  assert.notEqual(tokenB, tokenA)
})
