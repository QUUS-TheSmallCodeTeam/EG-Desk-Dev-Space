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

test('REV-03a (F3b): open_card rejected for identity mismatch (BROWSER_BINDING_STALE) sends cancel tombstone for the unadopted card', async () => {
  const cancelledCards = []
  const service = createBrowserToolService({
    getOwnerKey: () => 'owner-1',
    sendToUi: async req => {
      if (req.kind === 'bind') return bindReply(req)
      if (req.kind === 'cancel') {
        cancelledCards.push({ cardId: req.cardId, cardEpoch: req.cardEpoch })
        return { requestId: req.requestId, status: 'cancelled' }
      }
      if (req.kind === 'open-card') {
        return {
          requestId: req.requestId,
          status: 'card-opened',
          binding: {
            cardId: 'browser-2',
            cardEpoch: 'epoch-2',
            profileId: 'prof-1',
            accountId: 'acc-1',
            userContextId: 0,
            engineAccountKey: 'owner-1',
            authorityEpoch: 999,
            url: req.url,
          },
        }
      }
      return { requestId: req.requestId, status: 'ok' }
    },
  })
  const run = { answerId: 'ans-rev-t1', runId: 'run-rev-t1', clientThreadId: 'thread-1', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeSource()] }))

  await assert.rejects(
    service.dispatch(run, {
      tool: 'egdesk_browser_open_card',
      callId: 'open-mismatch',
      arguments: { cardId: 'browser-1', url: 'https://example.test/second' },
    }),
    { code: 'BROWSER_BINDING_STALE' }
  )

  assert.deepEqual(
    cancelledCards,
    [{ cardId: 'browser-2', cardEpoch: 'epoch-2' }],
    'unadopted card from mismatched open-card must receive a cancel tombstone'
  )
})

test('REV-03b (Finding 5): bind() cancelled mid-flight waits for the single cancel RPC to settle before rejecting', async () => {
  let cancelCount = 0
  let cancelSettled = false
  let releaseBind = null
  let releaseCancel = null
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
        return new Promise(resolve => {
          releaseCancel = () => {
            cancelSettled = true
            resolve({ requestId: req.requestId, status: 'cancelled' })
          }
        })
      }
      return Promise.resolve({ requestId: req.requestId, status: 'ok' })
    },
  })
  const run = { answerId: 'ans-rev-t2', runId: 'run-rev-t2', clientThreadId: 'thread-1', status: 'inProgress' }
  const bindingPromise = service.bind(run, service.prepare({ selectedSources: [makeSource()] }))
  while (!releaseBind) await new Promise(r => setImmediate(r))

  const cancelling = service.cancelRun(run)
  while (!releaseCancel) await new Promise(r => setImmediate(r))

  let bindRejectedBeforeCancelSettled = false
  const observedBind = bindingPromise.catch(err => {
    if (!cancelSettled) bindRejectedBeforeCancelSettled = true
    return err
  })

  releaseBind()
  await new Promise(r => setImmediate(r))
  await new Promise(r => setImmediate(r))
  releaseCancel()

  const err = await observedBind
  await cancelling
  assert.equal(err.code, 'BROWSER_RUN_ENDED')
  assert.equal(cancelCount, 1, 'must still send cancel RPC only once')
  assert.equal(bindRejectedBeforeCancelSettled, false, 'bind() must not reject before the in-flight cancel RPC settles')
})
