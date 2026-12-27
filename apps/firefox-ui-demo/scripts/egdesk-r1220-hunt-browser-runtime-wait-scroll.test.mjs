import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserToolService } from '../helper/egdesk-browser-tool-runtime.mjs'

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
      { ref: 'el_1', role: 'button', label: 'Open Panel', href: '', value: '', tag: 'button', disabled: false, bounds: { x: 10, y: 10, width: 80, height: 30 } },
      { ref: 'el_2', role: 'button', label: 'Panel Action', href: '', value: '', tag: 'button', disabled: false, bounds: { x: 10, y: 120, width: 80, height: 30 } },
    ],
    text: ['Initial'],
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

test('RT-03a: document scroll with an open page dialog reports postcondition-unverified instead of postcondition-observed or scroll-at-limit', async () => {
  let scrollMode = 'moved'
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'observe') {
        const scroll = scrollMode === 'at-limit' ? { x: 0, y: 500, maxY: 500 } : { x: 0, y: 0, maxY: 500 }
        return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot({ scroll }) }
      }
      if (req.kind === 'act') {
        const scroll = scrollMode === 'at-limit' ? { x: 0, y: 500, maxY: 500 } : { x: 0, y: 300, maxY: 500 }
        return {
          requestId: req.requestId,
          status: 'acted',
          dialog: { type: 'alert' },
          receipt: {
            after: makeSnapshot({ scroll }),
            dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, inputRoute: 'dom-scroll-api', scrollMode: 'document' },
          },
        }
      }
      return { requestId: req.requestId, status: 'cancelled' }
    },
  })
  const run = { answerId: 'ans-ws-1', runId: 'run-ws-1', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))

  const obs1 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o1', arguments: { cardId: 'browser-1' } })
  const moved = await service.dispatch(run, {
    tool: 'egdesk_browser_scroll',
    callId: 's1',
    arguments: { cardId: 'browser-1', observationId: obs1.observationId, expectedRevision: 1, direction: 'down' },
  })
  assert.deepEqual(moved.dialog, { type: 'alert' })
  assert.equal(moved.status, 'postcondition-unverified', 'dialog must withhold postcondition-observed on document scroll')

  scrollMode = 'at-limit'
  const obs2 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o2', arguments: { cardId: 'browser-1' } })
  const limited = await service.dispatch(run, {
    tool: 'egdesk_browser_scroll',
    callId: 's2',
    arguments: { cardId: 'browser-1', observationId: obs2.observationId, expectedRevision: 1, direction: 'down' },
  })
  assert.deepEqual(limited.dialog, { type: 'alert' })
  assert.equal(limited.status, 'postcondition-unverified', 'dialog must withhold scroll-at-limit on document scroll')
})

test('RT-03b: wait selector-visible on same document after unverified click does not send contradictory notDocumentId', async () => {
  const waits = []
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'observe') {
        if (req.options?.wait) {
          waits.push(req.options.wait)
          return {
            requestId: req.requestId,
            status: 'observed',
            snapshot: {
              ...makeSnapshot({ revision: 2, text: ['Initial', 'Panel visible'] }),
              wait: { for: req.options.wait.for, outcome: 'met', elapsedMs: 25 },
            },
          }
        }
        return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot() }
      }
      if (req.kind === 'act') {
        return {
          requestId: req.requestId,
          status: 'acted',
          receipt: {
            after: makeSnapshot(),
            dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, clickInputRoute: 'dom-click-no-pointerdown', targetClickObserved: true },
          },
        }
      }
      return { requestId: req.requestId, status: 'cancelled' }
    },
  })
  const run = { answerId: 'ans-ws-2', runId: 'run-ws-2', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))

  const obs1 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o1', arguments: { cardId: 'browser-1' } })
  const clicked = await service.dispatch(run, {
    tool: 'egdesk_browser_click',
    callId: 'c1',
    arguments: {
      cardId: 'browser-1',
      observationId: obs1.observationId,
      expectedRevision: 1,
      ref: 'el_1',
      expectedTarget: { ref: 'el_1', role: 'button', label: 'Open Panel', href: '', value: '', tag: 'button' },
      postcondition: { kind: 'visible-text', value: 'Panel visible' },
    },
  })
  assert.equal(clicked.status, 'postcondition-unverified')

  const obs2 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o2', arguments: { cardId: 'browser-1' } })
  const waited = await service.dispatch(run, {
    tool: 'egdesk_browser_wait',
    callId: 'w1',
    arguments: { cardId: 'browser-1', for: 'selector-visible', ref: 'el_2', observationId: obs2.observationId, timeoutMs: 1000 },
  })
  assert.equal(waits.length, 1)
  assert.equal(waits[0].documentId, 'doc-1')
  assert.equal(Object.hasOwn(waits[0], 'notDocumentId'), false, 'selector-visible must not send contradictory notDocumentId equal to documentId')
  assert.equal(waited.status, 'wait-condition-met')
})
