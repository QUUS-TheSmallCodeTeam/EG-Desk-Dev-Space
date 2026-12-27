import test from 'node:test'
import assert from 'node:assert/strict'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('MCP: an empty list does not turn an opaque single item into an unfiltered envelope', () => {
  for (const key of ['cards', 'frames', 'connections', 'connectors']) {
    const out = redactLegacyToolPayload({ id: 'p', auth_opaque: true, description: 'hidden', [key]: [] })
    assert.doesNotMatch(JSON.stringify(out), /hidden/)
    const normal = { id: 'ok', description: 'public', [key]: [] }
    assert.deepEqual(redactLegacyToolPayload(normal), normal)
  }
})

test('MCP: nested metadata and invalid graph rows cannot carry a second unredacted card', () => {
  const cards = [{ id: 'ok', title: 'public' }]
  const privateCard = { id: 'p', opaque: true, title: 'hidden' }
  for (const extra of [{ meta: { cards: [privateCard] } }, { frames: [[privateCard]] }, { connections: [[privateCard]] }]) {
    const out = redactLegacyToolPayload({ cards, ...extra })
    assert.doesNotMatch(JSON.stringify(out), /hidden/)
    assert.deepEqual(out.cards, cards)
  }
})
