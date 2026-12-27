import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createBrowserToolService,
  inputDeniedReasonOf,
} from '../helper/egdesk-browser-tool-runtime.mjs'

const RUN = { answerId: 'ans-malformed-1', runId: 'run-malformed-1', clientThreadId: 'thread-1', status: 'inProgress' }

function makeSource(cardId = 'browser-1') {
  return {
    id: `src-${cardId}`,
    kind: 'browser',
    selectedByUser: true,
    browserToolPermission: 'interact',
    sourceRef: { viewId: cardId, profileId: 'prof-1', accountId: 'acc-1', uri: 'https://example.test/page' },
    browserToolIdentity: { cardEpoch: `epoch-${cardId}`, engineAccountKey: 'owner-1', authorityEpoch: 1, userContextId: 0 },
    browserToolSelection: { token: `tok-${cardId}`, threadId: 'thread-1' },
  }
}

function makeSnapshot(overrides = {}) {
  return {
    cardId: 'browser-1',
    documentId: 'doc-1',
    revision: 1,
    readyState: 'complete',
    url: 'https://example.test/page',
    viewport: { width: 800, height: 600, devicePixelRatio: 1 },
    scroll: { x: 0, y: 0, maxY: 500 },
    interactiveElements: [
      { ref: 'el_1', role: 'textbox', label: 'Name', href: '', value: '', tag: 'input', disabled: false, bounds: { x: 10, y: 10, width: 100, height: 30 } },
    ],
    text: ['Form page'],
    ...overrides,
  }
}

function bindReply(req) {
  return {
    requestId: req.requestId,
    status: 'bound',
    binding: {
      cardId: req.cardId,
      cardEpoch: req.selection.cardEpoch,
      profileId: 'prof-1',
      accountId: 'acc-1',
      userContextId: 0,
      engineAccountKey: 'owner-1',
      authorityEpoch: 1,
      url: req.selection.selectedUrl,
    },
  }
}

test('RT-01a: malformed observe snapshot with null interactiveElements entry is rejected and never bricks card.busy', async () => {
  let observeCalls = 0
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'observe') {
        observeCalls++
        if (observeCalls === 1) {
          return {
            requestId: req.requestId,
            status: 'observed',
            snapshot: makeSnapshot({
              interactiveElements: [
                null,
                { ref: 'el_1', role: 'textbox', label: 'Name', href: '', value: '', tag: 'input', disabled: false },
              ],
            }),
          }
        }
        return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot() }
      }
      return { requestId: req.requestId, status: 'cancelled' }
    },
  })
  await service.bind(RUN, service.prepare({ selectedSources: [makeSource()] }))

  await assert.rejects(
    service.dispatch(RUN, { tool: 'egdesk_browser_observe', callId: 'obs-1', arguments: { cardId: 'browser-1' } }),
    { code: 'BROWSER_OBSERVATION_UNAVAILABLE' },
    'malformed interactiveElements must not pass validSnapshot'
  )

  const recovered = await service.dispatch(RUN, { tool: 'egdesk_browser_observe', callId: 'obs-2', arguments: { cardId: 'browser-1' } })
  assert.equal(recovered.status, 'observed', 'card must remain usable after malformed observe snapshot')
})

test('RT-01b: malformed after.interactiveElements on acted fill marks card uncertain instead of throwing TypeError without locking', async () => {
  let actCount = 0
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'observe') return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot() }
      if (req.kind === 'act') {
        actCount++
        return {
          requestId: req.requestId,
          status: 'acted',
          receipt: {
            dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true },
            after: makeSnapshot({
              interactiveElements: [null],
            }),
          },
        }
      }
      return { requestId: req.requestId, status: 'cancelled' }
    },
  })
  const run = { ...RUN, answerId: 'ans-malformed-2', runId: 'run-malformed-2' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))
  const obs1 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o1', arguments: { cardId: 'browser-1' } })

  const filled = await service.dispatch(run, {
    tool: 'egdesk_browser_fill',
    callId: 'f1',
    arguments: {
      cardId: 'browser-1',
      observationId: obs1.observationId,
      expectedRevision: 1,
      ref: 'el_1',
      expectedTarget: { ref: 'el_1', role: 'textbox', label: 'Name', href: '', value: '', tag: 'input' },
      text: 'Alice',
      postcondition: { kind: 'target-value', value: 'Alice' },
    },
  })
  assert.equal(filled.status, 'postcondition-unverified', 'malformed after snapshot must not confirm postcondition or throw TypeError')
  assert.equal(actCount, 1)

  const obs2 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o2', arguments: { cardId: 'browser-1' } })
  await assert.rejects(
    service.dispatch(run, {
      tool: 'egdesk_browser_fill',
      callId: 'f2',
      arguments: {
        cardId: 'browser-1',
        observationId: obs2.observationId,
        expectedRevision: 1,
        ref: 'el_1',
        expectedTarget: { ref: 'el_1', role: 'textbox', label: 'Name', href: '', value: '', tag: 'input' },
        text: 'Alice',
        postcondition: { kind: 'target-value', value: 'Alice' },
      },
    }),
    { code: 'BROWSER_OUTCOME_UNKNOWN' },
    'dispatched fill with malformed readback must lock the card against blind retry'
  )
  assert.equal(actCount, 1)
})

test('RT-01c: negative snapshot revision is rejected by validSnapshot', async () => {
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'observe') return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot({ revision: -1 }) }
      return { requestId: req.requestId, status: 'cancelled' }
    },
  })
  const run = { ...RUN, answerId: 'ans-malformed-3', runId: 'run-malformed-3' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))
  await assert.rejects(
    service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o-neg', arguments: { cardId: 'browser-1' } }),
    { code: 'BROWSER_OBSERVATION_UNAVAILABLE' }
  )
})

test('RT-01d: inputDeniedReasonOf tolerates null, undefined, and non-object inputs', () => {
  assert.equal(inputDeniedReasonOf(null), null)
  assert.equal(inputDeniedReasonOf(undefined), null)
  assert.equal(inputDeniedReasonOf('error'), null)
  assert.equal(inputDeniedReasonOf({ inputDeniedBy: 'run-cancelled' }), 'run-cancelled')
})
