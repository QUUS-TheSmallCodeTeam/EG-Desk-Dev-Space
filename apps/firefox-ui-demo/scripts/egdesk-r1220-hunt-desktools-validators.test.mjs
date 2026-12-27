import test from 'node:test'
import assert from 'node:assert/strict'
import {
  validateDeskArrangePayload,
  validateDeskConnectPayload,
} from '../helper/egdesk-desk-tools-http.mjs'

test('validateDeskArrangePayload rejects null-prototype and throwing-toString traps without throwing', () => {
  const nullProto = Object.create(null)
  const throwingObj = { toString() { throw new Error('boom') } }

  for (const trap of [nullProto, throwingObj]) {
    assert.equal(validateDeskArrangePayload({ frames: [{ action: trap }] }).ok, false)
    assert.equal(validateDeskArrangePayload({ mode: trap }).ok, false)
    assert.equal(validateDeskArrangePayload({ mode: 'storyline', cardIds: ['c1'], template: trap }).ok, false)
  }
})

test('validateDeskConnectPayload rejects self-loops when object endpoint repeats card:/frame: prefix', () => {
  assert.equal(
    validateDeskConnectPayload({ from: 'frame:ef-1', to: { kind: 'frame', id: 'frame:ef-1' }, label: 'next' }).ok,
    false,
  )
  assert.equal(
    validateDeskConnectPayload({ from: 'card:c1', to: { kind: 'card', id: 'card:c1' }, label: 'next' }).ok,
    false,
  )
  assert.equal(
    validateDeskConnectPayload({ from: 'frame:ef-1', to: { kind: 'frame', id: 'ef-2' }, label: 'next' }).ok,
    true,
  )
})

test('validateDeskConnectPayload enforces 6-word label limit before 32-char truncation on add and update', () => {
  const verbose = 'alpha beta gamma delta epsilon zeta eta'
  const addRes = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: verbose })
  assert.equal(addRes.ok, false)
  assert.equal(addRes.reason, 'label-too-verbose')

  const updRes = validateDeskConnectPayload({ action: 'update', id: 'conn-1', label: verbose })
  assert.equal(updRes.ok, false)
  assert.equal(updRes.reason, 'label-too-verbose')

  const concise = validateDeskConnectPayload({ from: 'c1', to: 'c2', label: '정산 결과 전달' })
  assert.equal(concise.ok, true)
})
