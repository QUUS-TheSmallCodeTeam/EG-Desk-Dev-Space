import test from 'node:test'
import assert from 'node:assert/strict'
import { engineWaitOptionsFromEnv, retryFact } from './egdesk-engine-wait-status.mjs'

import { scenario } from './egdesk-engine-wait-fixture.mjs'
const error = (notify, message) => notify('error', { willRetry: true, error: { message } })
const answer = (notify, text) => notify('item/started', { item: { type: 'agentMessage', phase: 'final_answer', id: 'a', text } })
const enabled = { engineWaitStatus: true }

test('60 s after acceptance: preamble, reasoning and empty answer do not count; repeated retry facts, no resend; visible answer clears; later retry is record only', async t => {
  const w = await scenario(t, undefined, { ...enabled, engineStall: { firstEventMs: 5000 } }); const { notify } = w
  await notify('turn/started', { turn: { id: 't1', status: 'inProgress', items: [] } }); await notify('item/started', { item: { type: 'reasoning', id: 'r' } }); await answer(notify, '')
  w.advance(59999); assert.deepEqual(w.waits(), []); w.advance(1); assert.deepEqual(w.run.engineWait, { reason: 'waiting' })
  await error(notify, '429 Too Many Requests. Retry in 478 s'); assert.deepEqual(w.run.engineWait, { reason: 'rateLimit', retrySeconds: 478 })
  for (const n of [301,337,345]) { await error(notify, `Selected model is at capacity. Retrying in ${n}s`); assert.deepEqual(w.chat.snapshot('c1').runs[0].engineWait, { reason: 'capacity', retrySeconds: n }) }
  await notify('item/agentMessage/delta', { itemId: 'a', delta: 'answer now ' }); assert.equal(w.run.engineWait, undefined); assert.deepEqual(w.waits().at(-1), { wait: null })
  await error(notify, 'Selected model is at capacity'); assert.deepEqual(w.waits().at(-1), { wait: null, retry: { reason: 'capacity' } }); w.advance(1982000)
  assert.equal(w.calls.filter(m => m === 'turn/start').length, 1); assert.equal(w.calls.includes('turn/interrupt'), false)
})
test('accepted buffered retry immediately visible; no foreign or private data; timer cannot overwrite it', async t => {
  const w = await scenario(t, undefined, enabled, notify => notify('error', { error: { message: 'Reconnecting', additionalDetails: 'private label: Selected model is at capacity. Try again in 337 seconds' }, willRetry: true })); w.advance(60000)
  assert.deepEqual(w.waits(), [{ wait: { reason: 'capacity', retrySeconds: 337 } }]); await w.notify('error', { turnId: 'other', error: { message: 'Too Many Requests' } }); assert.equal(w.waits().length, 1)
})
test('real tool before or after threshold suppresses generic wait; later confirmed retry still reported', async t => {
  for (const [early, type] of [[true, 'commandExecution'], [false, 'webSearch']]) {
    const w = await scenario(t, undefined, enabled); if (!early) w.advance(60000)
    await w.notify('item/started', { item: { type, id: 'tool-1' } }); w.advance(60000); assert.equal(w.run.engineWait, undefined)
    await error(w.notify, 'Too Many Requests'); assert.deepEqual(w.waits().at(-1), { wait: { reason: 'rateLimit' } })
  }
})
test('terminal and disconnect dispose pending timer; unrelated errors stay in existing path', async t => {
  for (const end of ['completed', 'disconnected']) { const w = await scenario(t, undefined, enabled); await error(w.notify, 'permission denied'); assert.equal(w.run.error.kind, 'permission'); if (end === 'completed') await w.notify('turn/completed', { turn: { id: 't1', status: 'completed', items: [] } }); else w.chat.setConnection(false); w.advance(1982000); assert.deepEqual(w.waits(), []) }
})
test('default off: no event, run key or timer at the threshold or after retry', async t => { const w = await scenario(t); await error(w.notify, '429 Too Many Requests. Retry in 478 s'); w.advance(1982000); assert.equal(w.chat.waitStatus, undefined); assert.equal(Object.hasOwn(w.run, 'engineWait'), false); assert.deepEqual(w.waits(), []) })
test('retry facts use closed fields only; unrelated times, explicitly final errors and unknown errors do not predict a retry', () => {
  assert.equal(retryFact({ willRetry: false, error: { message: 'Too Many Requests' } }), null); assert.equal(retryFact({ error: { message: 'network issue after 429s' } }), null)
  assert.deepEqual(retryFact({ error: { message: 'Selected model is at capacity. Request took 301s' } }), { reason: 'capacity' }); assert.deepEqual(retryFact({ error: { codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } }, retryAfterMs: 478000 } }), { reason: 'rateLimit', retrySeconds: 478 })
})

test('existing stop sends the only interrupt and cancels the wait, without a later resurrection', async t => { const w = await scenario(t, undefined, enabled); w.advance(60000); await w.chat.interrupt({ conversationId: 'c1', runId: 't1' }); await error(w.notify, 'Too Many Requests'); w.advance(1982000); assert.equal(w.run.engineWait, undefined); assert.deepEqual(w.waits(), [{ wait: { reason: 'waiting' } }, { wait: null }]); assert.deepEqual(w.calls.filter(m => m.startsWith('turn/')), ['turn/start','turn/interrupt']) })

test('compound minutes and seconds and HTTP Retry-After seconds are preserved', () => { for (const [message, n] of [['Try again in 7m58s',478],['retry after 5 min 37 sec',337],['Retry-After: 301',301]]) assert.deepEqual(retryFact({ error:{message:'Too Many Requests. '+message} }), {reason:'rateLimit',retrySeconds:n}) })

test('threshold override: off does not even read the override or change runtime options', async t => {
  for (const flag of [undefined, 'off', 'true']) {
    const options = engineWaitOptionsFromEnv({ EGDESK_ENGINE_WAIT_STATUS: flag, get EGDESK_ENGINE_WAIT_STATUS_AFTER_MS() { throw Error('must not be read') } })
    assert.deepEqual(options, {}); const w = await scenario(t, undefined, options); w.advance(600001); assert.deepEqual(w.waits(), []); assert.equal(w.chat.waitStatus, undefined)
  }
})
test('threshold override: inclusive bounds and intermediate values; unset, malformed or out of range still use 60 seconds', async t => {
  for (const [raw, expected] of [['1000',1000],['2500',2500],['600000',600000], ...[undefined,'','999','600001','-1','1000.5','1e3','1000ms'].map(x => [x,60000])]) {
    const w = await scenario(t, undefined, engineWaitOptionsFromEnv({ EGDESK_ENGINE_WAIT_STATUS:'on', EGDESK_ENGINE_WAIT_STATUS_AFTER_MS:raw }))
    w.advance(expected - 1); assert.deepEqual(w.waits(), [], String(raw)); w.advance(1); assert.deepEqual(w.waits(), [{ wait: { reason:'waiting' } }], String(raw))
  }
})
