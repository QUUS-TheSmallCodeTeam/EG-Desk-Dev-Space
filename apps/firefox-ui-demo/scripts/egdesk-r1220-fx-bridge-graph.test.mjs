import test from 'node:test'
import assert from 'node:assert/strict'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'

test('MCP propagates opacity from members to frames and connections without tainting other members', () => {
  for (const roomScoped of [false, true]) {
    const out = redactLegacyToolPayload({
      cards: [{ id: 'p', opaque: true }, { id: 'ok', title: 'public' }],
      frames: [
        { id: 'outer', cardIds: [{ frameId: 'f' }], label: 'hidden' },
        { id: 'f', cardIds: ['p', 'ok'], label: 'hidden' },
        { id: 'safe', cardIds: ['ok'], label: 'public' },
      ],
      connections: [{ fromFrameId: 'f', label: 'hidden' }, { from: 'frame:outer', label: 'hidden' }, { from: 'safe', label: 'public' }],
      connectors: [{ source: { viewId: 'outer' }, label: 'hidden' }],
    }, { roomScoped })
    assert.doesNotMatch(JSON.stringify(out), /hidden/)
    assert.equal(out.cards[1].title, 'public')
    assert.equal(out.frames[2].label, 'public')
    assert.equal(out.connections[2].label, 'public')
  }
})

test('MCP single private card cannot return description, label, or nested details without title', () => {
  for (const fields of [{ description: 'hidden' }, { label: 'hidden' }, { meta: { title: 'hidden' } }, { source: 'hidden' }]) {
    const out = redactLegacyToolPayload({ id: 'p', opaque: true, ...fields })
    assert.equal(out.opaque, true)
    assert.doesNotMatch(JSON.stringify(out), /hidden/)
    const linked = redactLegacyToolPayload({ id: 'p', ...fields }, { deskState: { cards: [{ id: 'p', opaque: true }] } })
    assert.doesNotMatch(JSON.stringify(linked), /hidden/)
  }
})

test('MCP malformed card collections and throwing properties do not bypass redaction or abort the response', () => {
  const marker = { id: 'p', title: 'hidden', opaque: true }
  for (const record of [
    [marker],
    { ...marker, get privateBrowsing() { throw new Error('unreadable') } },
    new Proxy(marker, { get(target, key) { if (key === 'opaque') throw new Error('unreadable'); return target[key] } }),
    new Proxy(marker, { ownKeys() { throw new Error('unreadable') } }),
  ]) {
    const out = redactLegacyToolPayload({ cards: [record] })
    assert.doesNotMatch(JSON.stringify(out), /hidden/)
  }
})

test('MCP mixed object member list is a one-way reference, not an identity alias', () => {
  const out = redactLegacyToolPayload({
    cards: [{ id: 'p', opaque: true }, { id: 'ok', title: 'public' }],
    frames: [{ id: 'f', cardIds: [{ id: 'p' }, { id: 'ok' }], label: 'hidden' }],
    connections: [{ fromFrameId: 'f', label: 'hidden' }, { from: 'ok', label: 'public' }],
  })
  assert.doesNotMatch(JSON.stringify(out), /hidden/)
  assert.equal(out.cards[1].title, 'public')
  assert.equal(out.connections[1].label, 'public')
})

test('MCP nested copies of opaque cards are not retained as unredacted metadata', () => {
  const out = redactLegacyToolPayload({ cards: [{ id: 'p', opaque: true }], meta: { cards: [{ id: 'p', title: 'hidden' }] } })
  assert.doesNotMatch(JSON.stringify(out), /hidden/)
})
