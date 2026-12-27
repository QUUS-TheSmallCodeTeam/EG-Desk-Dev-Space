// 임시 이름(승인 대기): Round 2026-12-20 hunt-store regression tests for egdesk-context-runtime.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { ContextRuntime } from './egdesk-context-runtime.mjs'

test('HUNT-CTX-01: missing conversationId does not collide with literal "null" conversation in source-change tracking', () => {
  const auth = { engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }
  const emitted = []
  const rt = new ContextRuntime({ store: {}, getAuthority: () => auth })
  rt.runtime = { emit: (_run, event, details) => emitted.push({ event, details }) }
  rt.noteRoot({ rootId: 'r1', absolutePath: '/tmp/egdesk-hunt-root' })
  rt.trackBound('acct-1', 'null', [{ sourceId: 's-literal-null', kind: 'file', sourceRef: { path: '/tmp/egdesk-hunt-root/a.md' } }])
  assert.equal(rt.noteSourceEvent({ topic: 'file.changed', payload: { rootId: 'r1', relativePath: 'a.md' } }), 1)

  assert.deepEqual(rt.pendingChanges('acct-1', undefined, []), [])
  assert.deepEqual(rt.pendingChanges('acct-1', null, []), [])
  assert.deepEqual(rt.staleSourcesFor('acct-1', undefined, ['s-literal-null']), [])
  assert.deepEqual(rt.staleSourcesFor('acct-1', null, ['s-literal-null']), [])
  assert.equal(rt.staleSourcesFor('acct-1', 'null', ['s-literal-null']).length, 1)

  rt.announceChanges(
    { conversationId: undefined },
    { ownerKey: 'acct-1', authority: auth, changes: [{ sourceId: 's-literal-null', kind: 'file', reason: 'fileChanged', changedAt: 1, changeVersion: 1 }] },
  )
  assert.equal(emitted.length, 0)
  assert.equal(rt.pendingChanges('acct-1', 'null', []).length, 1)
})

test('HUNT-CTX-02: prepare rejects non-array attachments and combined >16 sources before capturing orphans', async () => {
  const captured = []
  const store = {
    async captureAttachments(_owner, body) {
      const out = body.attachments.map((a, i) => ({
        sourceId: `new-${i}`,
        kind: 'board',
        hash: 'h',
        label: a.label,
        sourceRef: {},
        captureScope: { type: 'board-selection' },
        truncated: false,
      }))
      captured.push(...out)
      return out
    },
    async getCapture(_o, id) { return { sourceId: id, hash: 'h', sourceRef: {} } },
  }
  const rt = new ContextRuntime({ store, getAuthority: () => ({ engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }) })

  await assert.rejects(
    () => rt.prepare({ attachments: { length: 1 }, contextCapabilities: { read: true } }),
    { code: 'INVALID_CONTEXT', httpStatus: 400 },
  )
  await assert.rejects(
    () => rt.prepare({
      contextSnapshotIds: Array.from({ length: 16 }, (_, i) => `old-${i}`),
      attachments: [{ id: 'a1', kind: 'board', label: 'Extra' }],
      contextCapabilities: { read: true },
    }),
    { code: 'INVALID_CONTEXT', httpStatus: 400 },
  )
  assert.equal(captured.length, 0)
  assert.equal(rt.pendingSources.size, 0)

  // Direct capture() entry point (POST /context/captures) must also reject non-array or null items without TypeError.
  const rtClaude = new ContextRuntime({
    store,
    getAuthority: () => ({ engineId: 'claude', engineProfileId: 'p1', ownerKey: 'acct-c', epoch: 1 }),
    schemaReady: () => true,
  })
  const scope = rtClaude.expectedContextScope(rtClaude.authority({ engineId: 'claude', engineProfileId: 'p1' }))
  await assert.rejects(
    () => rtClaude.capture({ engineId: 'claude', engineProfileId: 'p1', expectedContextScope: scope, attachments: { length: 1 } }),
    { code: 'INVALID_CAPTURE', httpStatus: 400 },
  )
  await assert.rejects(
    () => rtClaude.capture({ engineId: 'claude', engineProfileId: 'p1', expectedContextScope: scope, attachments: [null] }),
    { code: 'INVALID_CAPTURE', httpStatus: 400 },
  )
  assert.equal(captured.length, 0)
})

test('HUNT-CTX-03: disconnect and pruneBindings do not delete calls of sibling bindingKeys sharing a slash prefix', async () => {
  const authA = { engineId: 'codex', ownerKey: 'acct-a', epoch: 1 }
  const authB = { engineId: 'codex', ownerKey: 'acct-b', epoch: 1 }
  const rt = new ContextRuntime({ store: {}, getAuthority: () => authA })
  rt.runtime = { respond: () => true, emit: () => {} }
  const runA = { conversationId: 'c1', runId: 'r1', answerId: 'ans-1', clientThreadId: 't1', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  const runB = { conversationId: 'c2', runId: 'r2', answerId: 'ans-1/sub', clientThreadId: 't2', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  rt.bindings.set(rt.bindingKey(runA), { ...runA, authority: authA, ownerKey: 'acct-a', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })
  rt.bindings.set(rt.bindingKey(runB), { ...runB, authority: authB, ownerKey: 'acct-b', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })

  await rt.dispatch(runA, { rpcId: 'rpc-a', callId: 'call-a', tool: 'egdesk_list_context', arguments: {} })
  // Simulate runB having an active/recorded call in flight.
  rt.getAuthority = () => authB
  let releaseB
  const waitB = new Promise(resolve => { releaseB = resolve })
  rt.runtime.respond = () => { return true }
  rt.bindings.get('ans-1/sub').captures = []
  rt.store = {
    async getCapture() { await waitB; return { sourceId: 's1', hash: 'h', sourceRef: {} } },
    async directory() { await waitB; return '/tmp' },
  }
  rt.bindings.get('ans-1/sub').sourceIds = ['s1']
  const callB = rt.dispatch(runB, { rpcId: 'rpc-b', callId: 'call-b', tool: 'egdesk_read_source', arguments: { snapshotId: 's1', intent: 'read' } })
  const callBKey = 'ans-1/sub/call-b'
  assert.equal(rt.calls.has('ans-1/call-a'), true)
  assert.equal(rt.calls.has(callBKey), true)
  assert.equal(rt.activeCalls.has(callBKey), true)

  rt.disconnect({ ownerKey: 'acct-a' })
  assert.equal(rt.calls.has('ans-1/call-a'), false)
  assert.equal(rt.calls.has(callBKey), true, 'sibling call must not be deleted by prefix match')
  assert.equal(rt.activeCalls.has(callBKey), true, 'sibling activeCall must not be deleted by prefix match')

  releaseB()
  await callB

  // Also verify pruneBindings does not evict a sibling binding's cached call via prefix match.
  rt.bindings.set('p-1', { authority: authA, ownerKey: 'acct-a', controllers: new Set() })
  rt.bindings.set('p-1/sub', { authority: authB, ownerKey: 'acct-b', controllers: new Set() })
  rt.calls.set('p-1/call-x', Promise.resolve())
  rt.callOwners.set('p-1/call-x', 'p-1')
  rt.calls.set('p-1/sub/call-y', Promise.resolve())
  rt.callOwners.set('p-1/sub/call-y', 'p-1/sub')
  for (let i = 0; i < 260; i++) rt.bindings.set(`filler-${i}`, { authority: authA, ownerKey: 'acct-a', controllers: new Set() })
  rt.pruneBindings('p-1/sub')
  assert.equal(rt.calls.has('p-1/call-x'), false)
  assert.equal(rt.calls.has('p-1/sub/call-y'), true)

  // Fallback for directly inserted keys must not delete a sibling key even after the sibling binding is removed.
  rt.bindings.delete('p-1/sub')
  rt.bindings.set('orphan-1', { authority: authA, ownerKey: 'acct-a', controllers: new Set() })
  rt.calls.set('orphan-1/sub/call-z', Promise.resolve())
  rt.disconnect({ ownerKey: 'acct-a' })
  assert.equal(rt.calls.has('orphan-1/sub/call-z'), true)

  // dispatch() itself must not collide when answerId/callId boundaries share a slash string.
  const responded = []
  let activeAuth = authA
  const rt2 = new ContextRuntime({ store: {}, getAuthority: () => activeAuth })
  rt2.runtime = { respond: id => { responded.push(id); return true }, emit: () => {} }
  const rA = { conversationId: 'ca', runId: 'ra', answerId: 'ans-1', clientThreadId: 'ta', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  const rB = { conversationId: 'cb', runId: 'rb', answerId: 'ans-1/sub', clientThreadId: 'tb', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  rt2.bindings.set(rt2.bindingKey(rA), { ...rA, authority: authA, ownerKey: 'acct-a', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })
  rt2.bindings.set(rt2.bindingKey(rB), { ...rB, authority: authB, ownerKey: 'acct-b', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })
  await rt2.dispatch(rA, { rpcId: 'rpc-a', callId: 'sub/c1', tool: 'egdesk_list_context', arguments: {} })
  activeAuth = authB
  await rt2.dispatch(rB, { rpcId: 'rpc-b', callId: 'c1', tool: 'egdesk_list_context', arguments: {} })
  assert.deepEqual(responded, ['rpc-a', 'rpc-b'])
  // Existing tests read contexts.calls.get(`${answerId}/${callId}`) for non-colliding calls.
  assert.equal(rt2.calls.has('ans-1/sub/c1'), true)
})

test('HUNT-CTX-04: authority(null), changesOnlyPrepared(null), and publishOutput(run, null) fail cleanly without TypeError', async () => {
  const auth = { engineId: 'codex', ownerKey: 'acct-1', epoch: 1 }
  const rt = new ContextRuntime({ store: {}, getAuthority: () => auth })
  assert.throws(() => rt.authority(null), { code: 'INVALID_CONTEXT_ROUTE', httpStatus: 400 })
  assert.equal(await rt.changesOnlyPrepared(null, 1, auth), null)

  const run = { conversationId: 'c1', runId: 'r1', answerId: 'a1', clientThreadId: 't1', status: 'inProgress', engineId: 'codex', context: { outputs: [] } }
  rt.bindings.set(rt.bindingKey(run), { ...run, authority: auth, ownerKey: 'acct-1', capabilities: { publishBriefing: true }, sourceIds: [], captures: [], controllers: new Set() })
  await assert.rejects(() => rt.publishOutput(run, null), { code: 'INVALID_CONTEXT_TOOL', httpStatus: 400 })
  await assert.rejects(() => rt.publish(run, null), { code: 'INVALID_BRIEFING', httpStatus: 400 })
})

test('HUNT-CTX-05: dispatch avoids NUL key collisions, preserves activeCalls on disconnect redispatch, and bounds sync calls', async () => {
  // 1. F6-a: NUL bytes in answerId/callId must not collide in dispatchCalls.
  const authA = { engineId: 'codex', ownerKey: 'acct-a', epoch: 1 }
  const authB = { engineId: 'codex', ownerKey: 'acct-b', epoch: 1 }
  const responded = []
  let activeAuth = authA
  const rtNul = new ContextRuntime({ store: {}, getAuthority: () => activeAuth })
  rtNul.runtime = { respond: id => { responded.push(id); return true }, emit: () => {} }
  const rA = { conversationId: 'ca', runId: 'ra', answerId: 'a\0b', clientThreadId: 'ta', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  const rB = { conversationId: 'cb', runId: 'rb', answerId: 'a', clientThreadId: 'tb', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  rtNul.bindings.set(rtNul.bindingKey(rA), { ...rA, authority: authA, ownerKey: 'acct-a', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })
  rtNul.bindings.set(rtNul.bindingKey(rB), { ...rB, authority: authB, ownerKey: 'acct-b', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })
  await rtNul.dispatch(rA, { rpcId: 'rpc-a', callId: 'c', tool: 'egdesk_list_context', arguments: {} })
  activeAuth = authB
  await rtNul.dispatch(rB, { rpcId: 'rpc-b', callId: 'b\0c', tool: 'egdesk_list_context', arguments: {} })
  assert.deepEqual(responded, ['rpc-a', 'rpc-b'])

  // 2. F6-b: After disconnect + redispatch under the same ownerKey, op1's finally must not delete op2's activeCalls marker.
  const releases = []
  const store = {
    async captureOutput() {
      await new Promise(resolve => releases.push(resolve))
      return { sourceId: 'src-1', source: { resourceId: 'art-1' }, sourceRef: {}, hash: 'h' }
    },
    async bind() {},
  }
  const rtRace = new ContextRuntime({ store, getAuthority: () => authA })
  rtRace.runtime = { respond: () => true, emit: () => {}, threads: new Map([['cr', { cwd: '/tmp' }]]) }
  const runRace = { conversationId: 'cr', runId: 'rr', answerId: 'ans-race', clientThreadId: 'tr', status: 'inProgress', engineId: 'codex', artifacts: [{ id: 'art-1', type: 'file' }], activities: [], context: { captures: [], packets: [] } }
  rtRace.bindings.set(rtRace.bindingKey(runRace), { ...runRace, authority: authA, ownerKey: 'acct-a', capabilities: { publishBriefing: true }, sourceIds: [], captures: [], controllers: new Set() })
  const op1 = rtRace.dispatch(runRace, { rpcId: 'rpc-1', callId: 'c1', tool: 'egdesk_capture_output', arguments: { artifactId: 'art-1' } })
  rtRace.disconnect({ ownerKey: 'acct-a' })
  const op2 = rtRace.dispatch(runRace, { rpcId: 'rpc-2', callId: 'c1', tool: 'egdesk_capture_output', arguments: { artifactId: 'art-1' } })
  assert.equal(releases.length, 2, 'both op1 and op2 must be suspended in store.captureOutput')
  assert.equal(rtRace.activeCalls.has('ans-race/c1'), true)
  // Resolve op1 first while op2 is still in flight.
  releases[0]()
  await op1
  assert.equal(rtRace.activeCalls.has('ans-race/c1'), true, 'op1 finally must not clear activeCalls of op2')
  releases[1]()
  await op2
  assert.equal(rtRace.activeCalls.has('ans-race/c1'), false)

  // 3. F6-d: Synchronously completing tools (egdesk_list_context) must not leak into activeCalls/calls past MAX_CONTEXT_CALLS (512).
  const rtSync = new ContextRuntime({ store: {}, getAuthority: () => authA })
  rtSync.runtime = { respond: () => true, emit: () => {} }
  const runSync = { conversationId: 'cs', runId: 'rs', answerId: 'ans-sync', clientThreadId: 'ts', status: 'inProgress', engineId: 'codex', context: { captures: [], packets: [] } }
  rtSync.bindings.set(rtSync.bindingKey(runSync), { ...runSync, authority: authA, ownerKey: 'acct-a', capabilities: { read: true }, sourceIds: [], captures: [], controllers: new Set() })
  for (let i = 0; i < 520; i++) {
    await rtSync.dispatch(runSync, { rpcId: `rpc-${i}`, callId: `list-${i}`, tool: 'egdesk_list_context', arguments: {} })
  }
  assert.equal(rtSync.activeCalls.size, 0, 'settled sync calls must not remain in activeCalls')
  assert.equal(rtSync.dispatchCalls.size, 512)
  assert.equal(rtSync.calls.size, 512)
})
