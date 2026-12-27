import test from 'node:test'
import assert from 'node:assert/strict'
import { retryingClient } from './egdesk-decision-compare.mjs'

test('retryingClient keeps rpm limit under concurrent calls', async () => {
  let t = 0
  const sentAt = []
  const client = retryingClient(
    { async decide() { sentAt.push(t); return { answers: {} } } },
    {
      rpm: 1,
      now: () => t,
      sleep: async ms => { t += ms },
    },
  )

  await Promise.all([client.decide({}), client.decide({}), client.decide({})])
  assert.equal(sentAt.length, 3)
  assert.ok(sentAt[1] - sentAt[0] >= 60_000, `expected >= 60000ms gap, got ${sentAt[1] - sentAt[0]}`)
  assert.ok(sentAt[2] - sentAt[1] >= 60_000, `expected >= 60000ms gap, got ${sentAt[2] - sentAt[1]}`)
})

test('retryingClient keeps rpm limit when sleep wakes early', async () => {
  let t = 0
  const sentAt = []
  const client = retryingClient(
    { async decide() { sentAt.push(t); return { answers: {} } } },
    {
      rpm: 1,
      now: () => t,
      sleep: async ms => { t += Math.max(1, ms - 10) },
    },
  )

  await client.decide({})
  await client.decide({})
  assert.equal(sentAt.length, 2)
  assert.ok(sentAt[1] - sentAt[0] >= 60_000, `expected >= 60000ms gap after early wake, got ${sentAt[1] - sentAt[0]}`)
})
