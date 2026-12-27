import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserToolService } from '../helper/egdesk-browser-tool-runtime.mjs'
import { requestedSiteEvidence } from '../helper/egdesk-browser-authority.mjs'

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
      { ref: 'el_1', role: 'button', label: 'Save', href: '', value: '', tag: 'button', disabled: false, bounds: { x: 10, y: 10, width: 80, height: 30 } },
    ],
    text: ['Page'],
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

test('RT-02a: request_site timeout after cancelRun rejects BROWSER_RUN_ENDED instead of returning site-pending', async () => {
  let rejectSite = null
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: req => {
      if (req.kind === 'bind') return Promise.resolve(bindReply(req))
      if (req.kind === 'cancel') return Promise.resolve({ requestId: req.requestId, status: 'cancelled' })
      if (req.kind === 'allow-site') {
        return new Promise((_, reject) => {
          rejectSite = () => reject(Object.assign(new Error('timeout'), { code: 'BROWSER_UI_TIMEOUT' }))
        })
      }
      return Promise.resolve({ requestId: req.requestId, status: 'ok' })
    },
  })
  const run = { answerId: 'ans-lc-1', runId: 'run-lc-1', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))

  const pendingSite = service.dispatch(run, {
    tool: 'egdesk_browser_request_site',
    callId: 'site-1',
    arguments: { cardId: 'browser-1', site: 'other.test' },
  })
  while (!rejectSite) await new Promise(r => setImmediate(r))
  await service.cancelRun(run)
  rejectSite()

  await assert.rejects(pendingSite, { code: 'BROWSER_RUN_ENDED' })
})

test('RT-02b: request_site with stale requestedSiteEvidence does not wipe pointer-click fallback eligibility', async () => {
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'observe') return { requestId: req.requestId, status: 'observed', snapshot: makeSnapshot() }
      if (req.kind === 'act') {
        if (req.action.type === 'click') {
          return {
            requestId: req.requestId,
            status: 'acted',
            receipt: {
              after: makeSnapshot(),
              dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, clickInputRoute: 'dom-click-no-pointerdown', targetClickObserved: true },
              observation: { visibleTextChanged: false, settle: { endedBy: 'quiet', domChanges: 0, requests: [] } },
            },
          }
        }
        return {
          requestId: req.requestId,
          status: 'acted',
          receipt: {
            after: makeSnapshot({ text: ['Saved'] }),
            dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, inputRoute: 'trusted-pointer', trustedInput: true, apiRoute: 'sendMouseEvent', downDispatched: true, upDispatched: true, compensatedUp: false, targetPointerObserved: true },
          },
        }
      }
      return { requestId: req.requestId, status: 'cancelled' }
    },
  })
  const run = { answerId: 'ans-lc-2', runId: 'run-lc-2', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))
  const obs1 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o1', arguments: { cardId: 'browser-1' } })
  const target = { ref: 'el_1', role: 'button', label: 'Save', href: '', value: '', tag: 'button' }
  const clicked = await service.dispatch(run, {
    tool: 'egdesk_browser_click',
    callId: 'c1',
    arguments: { cardId: 'browser-1', observationId: obs1.observationId, expectedRevision: 1, ref: 'el_1', expectedTarget: target, postcondition: { kind: 'visible-text', value: 'Saved' } },
  })
  assert.equal(clicked.status, 'postcondition-unverified')

  const obs2 = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o2', arguments: { cardId: 'browser-1' } })
  await assert.rejects(
    service.dispatch(run, {
      tool: 'egdesk_browser_request_site',
      callId: 'rs-stale',
      arguments: {
        cardId: 'browser-1',
        site: 'other.test',
        [requestedSiteEvidence]: { observationId: 'wrong-obs', revision: 99, href: 'https://other.test/', ref: 'missing' },
      },
    }),
    { code: 'BROWSER_OBSERVATION_STALE' }
  )

  const pressed = await service.dispatch(run, {
    tool: 'egdesk_browser_pointer_click',
    callId: 'pc1',
    arguments: { cardId: 'browser-1', observationId: obs2.observationId, expectedRevision: 1, ref: 'el_1', expectedTarget: target, postcondition: { kind: 'visible-text', value: 'Saved' } },
  })
  assert.equal(pressed.status, 'postcondition-observed', 'rejected request_site before UI dispatch must not wipe pointer fallback')
})

test('RT-02c: open_card resolved after cancelRun sends a cancel tombstone for the newly opened card', async () => {
  const cancelledCards = []
  let releaseOpen = null
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: req => {
      if (req.kind === 'bind') return Promise.resolve(bindReply(req))
      if (req.kind === 'cancel') {
        cancelledCards.push({ cardId: req.cardId, cardEpoch: req.cardEpoch })
        return Promise.resolve({ requestId: req.requestId, status: 'cancelled' })
      }
      if (req.kind === 'open-card') {
        return new Promise(resolve => {
          releaseOpen = () => resolve({
            requestId: req.requestId,
            status: 'card-opened',
            binding: {
              cardId: 'browser-2',
              cardEpoch: 'epoch-2',
              profileId: 'prof-1',
              accountId: 'acc-1',
              userContextId: 0,
              engineAccountKey: 'owner-1',
              authorityEpoch: 1,
              url: req.url,
            },
          })
        })
      }
      return Promise.resolve({ requestId: req.requestId, status: 'ok' })
    },
  })
  const run = { answerId: 'ans-lc-3', runId: 'run-lc-3', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))

  const opening = service.dispatch(run, {
    tool: 'egdesk_browser_open_card',
    callId: 'open-1',
    arguments: { cardId: 'browser-1', url: 'https://example.test/second' },
  })
  while (!releaseOpen) await new Promise(r => setImmediate(r))
  await service.cancelRun(run)
  releaseOpen()

  await assert.rejects(opening, { code: 'BROWSER_RUN_ENDED' })
  assert.deepEqual(
    cancelledCards,
    [
      { cardId: 'browser-1', cardEpoch: 'epoch-browser-1' },
      { cardId: 'browser-2', cardEpoch: 'epoch-2' },
    ],
    'late card-opened after cancelRun must also receive a cancel tombstone'
  )
})

test('RT-02d: cancelRun during pending bind sends cancel RPC exactly once (no duplicate from bind catch)', async () => {
  let cancelCount = 0
  let releaseBind = null
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: req => {
      if (req.kind === 'bind') {
        return new Promise(resolve => {
          releaseBind = () => resolve(bindReply(req))
        })
      }
      if (req.kind === 'cancel') {
        cancelCount++
        return Promise.resolve({ requestId: req.requestId, status: 'cancelled' })
      }
      return Promise.resolve({ requestId: req.requestId, status: 'ok' })
    },
  })
  const run = { answerId: 'ans-lc-4', runId: 'run-lc-4', clientThreadId: 'thread-1', status: 'inProgress' }
  const binding = service.bind(run, service.prepare({ selectedSources: [makeSource()] }))
  while (!releaseBind) await new Promise(r => setImmediate(r))
  await service.cancelRun(run)
  releaseBind()
  await assert.rejects(binding, { code: 'BROWSER_RUN_ENDED' })
  assert.equal(cancelCount, 1, 'bind catch must not duplicate cancel RPC already sent by cancelRun')
})

test('RT-02e: reconcile resolving after cancelRun does not clear card lock or throw BROWSER_OBSERVATION_STALE', async () => {
  let releaseReconcile = null
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: req => {
      if (req.kind === 'bind') return Promise.resolve(bindReply(req))
      if (req.kind === 'observe') return Promise.resolve({ requestId: req.requestId, status: 'observed', snapshot: makeSnapshot() })
      if (req.kind === 'cancel') return Promise.resolve({ requestId: req.requestId, status: 'cancelled' })
      if (req.kind === 'act') return Promise.reject(Object.assign(new Error('timeout'), { code: 'BROWSER_UI_TIMEOUT' }))
      if (req.kind === 'reconcile') {
        return new Promise(resolve => {
          releaseReconcile = () => resolve({
            requestId: req.requestId,
            status: 'reconciled',
            reconcile: { callId: req.callId, entered: false, fenced: true, documentId: 'doc-1' },
          })
        })
      }
      return Promise.resolve({ requestId: req.requestId, status: 'ok' })
    },
  })
  const run = { answerId: 'ans-lc-5', runId: 'run-lc-5', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))
  const obs = await service.dispatch(run, { tool: 'egdesk_browser_observe', callId: 'o1', arguments: { cardId: 'browser-1' } })

  const clicking = service.dispatch(run, {
    tool: 'egdesk_browser_click',
    callId: 'c-rec-1',
    arguments: {
      cardId: 'browser-1',
      observationId: obs.observationId,
      expectedRevision: 1,
      ref: 'el_1',
      expectedTarget: { ref: 'el_1', role: 'button', label: 'Save', href: '', value: '', tag: 'button' },
      postcondition: { kind: 'visible-text', value: 'Saved' },
    },
  })
  while (!releaseReconcile) await new Promise(r => setImmediate(r))
  await service.cancelRun(run)
  releaseReconcile()

  await assert.rejects(clicking, err => err?.code === 'BROWSER_RUN_ENDED' || err?.code === 'BROWSER_UI_TIMEOUT', 'must not report BROWSER_OBSERVATION_STALE on a cancelled run')
  await assert.rejects(clicking, err => err?.code !== 'BROWSER_OBSERVATION_STALE')
})
