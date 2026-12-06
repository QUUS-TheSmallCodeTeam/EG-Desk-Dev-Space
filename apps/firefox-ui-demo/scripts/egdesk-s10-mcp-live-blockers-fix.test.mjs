// S10 Stage-2 MCP/LIVE blocker fixes regression & off-path byte-identity suite
// (audit w-04-d2-reaudit c7cd2142, all kept behind existing default-off flags
// EGDESK_ENGINE_ANTIGRAVITY_MCP and EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE; zero new flags).
//
// Rule 1: compares fixed base commit B (c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43)
// against the pinned implementation commit SHA via `git show` (never HEAD or branch names).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileFunction } from 'node:vm'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
  expandBoardIdentifiers,
  isBlockedLiveCardUrl,
  isOpaqueCardUrl,
  isPrivateFlag,
  resolveAuthoritativeConversationBoardId,
  resolveCardBoardIdentifiers,
  resolveConversationBoardId,
  sanitizeCardUrl,
} from '../helper/antigravity-card-mcp-server.mjs'
import { createAntigravityLiveBrowserObserver } from '../helper/antigravity-live-browser-observer.mjs'
import { createAntigravityBridgeWiring } from '../helper/antigravity-engine-bridge.mjs'
import { EngineRegistry } from '../helper/engine-registry.mjs'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'
import { BrowserToolTransport } from '../helper/codex-browser-tool-transport.mjs'
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs'

const { createBrowserToolService } = await import(['../helper/egdesk', 'browser', 'tool', 'runtime.mjs'].join('-'))

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(APP_DIR, '../..')
const TMP_ROOT = process.env.TMPDIR || os.tmpdir()

const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43'
const CANDIDATE_COMMIT = 'aed68d81baa0c039d1594a9a5434558b4ed0cfdd'
const WE2_BASE_COMMIT = 'd3b03d8511477b57ea7c59d66ea11ee08c9ec693'
const WE2_CANDIDATE_COMMIT = '4f103a5239e92f081fdf33ac788f1168c64c5c18'

const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js')
const surfaceJsSrc = fs.readFileSync(SURFACE_JS_PATH, 'utf8').replace(/\r\n/g, '\n')

function between(src, start, end) {
  const first = src.indexOf(start)
  const last = src.indexOf(end, first)
  assert.ok(first >= 0 && last > first, `source boundary missing: ${start}`)
  return src.slice(first, last)
}

function makeEngines(liveEnabled) {
  return [
    { id: 'codex', status: 'loginRequired' },
    {
      id: 'antigravity',
      status: 'ready',
      profiles: [{ id: 'antigravity-default', active: true, auth: { status: 'signedIn' } }],
      runtime: { mcp: { enabled: true, live: { enabled: liveEnabled } } },
    },
  ]
}

// =========================================================================
// 1. [Critical] Overlay MCP_LIVE privateBrowsingId inspection/propagation
//    & observer fail-closed on non-zero or unverified privateBrowsingId
// =========================================================================

test('Defect 1 [Critical]: overlay browserToolBinding, getBrowserStateSnapshot, chatInputSourceForView, and bind/observe fail closed on private or unverified cards when MCP_LIVE is on', async () => {
  const toolBindingSrc = between(surfaceJsSrc, '    const browserToolBinding = (roomKey) => {', '    const assertBrowserToolBinding = (expected) => {')
  const snapshotSrc = between(surfaceJsSrc, '    const getBrowserStateSnapshot = () => {', '    const readNativeHistoryFlags = () => {')
  const sourceSelectionSrc = between(surfaceJsSrc, '  function chatInputSourceForView(view) {', '  function chatInputSources(')
  const dispatchSrc = between(surfaceJsSrc, '  function browserToolSameUrl(left, right) {', '  function attachBrowserToolTransport(')

  function runBinding({ liveOn = true, oaPrivateId = 0, usePrivate = false, identPrivateId = undefined, windowPrivate = false, privateAttr = false } = {}) {
    const card = {
      id: 'card-pb-1',
      isConnected: true,
      dataset: {},
      _sourceRef: { profileId: 'firefox-default', accountId: '' },
      ...(identPrivateId !== undefined ? { _browserIdentity: { privateBrowsingId: identPrivateId } } : {}),
    }
    const oa = oaPrivateId === '__OMIT__'
      ? { userContextId: 0 }
      : { userContextId: 0, privateBrowsingId: oaPrivateId }
    const xulBrowser = {
      isConnected: true,
      browsingContext: {
        id: 55,
        usePrivateBrowsing: usePrivate,
        originAttributes: oa,
        currentWindowGlobal: { innerWindowId: 10 },
      },
      getAttribute: () => '',
    }
    const win = {
      document: {
        documentElement: {
          hasAttribute: attr => attr === 'privatebrowsingmode' && privateAttr,
        },
      },
    }
    let pbUtilsImported = 0
    const ChromeUtils = {
      importESModule(uri) {
        if (uri === 'chrome://userchrome/content/EGDeskBrowserAgentRuntimeParent.sys.mjs') {
          return { registerBrowserActionAuthorizer: () => () => {} }
        }
        if (uri === 'resource://gre/modules/PrivateBrowsingUtils.sys.mjs') {
          pbUtilsImported++
          return { PrivateBrowsingUtils: { isWindowPrivate: () => windowPrivate } }
        }
        throw new Error(`unexpected import: ${uri}`)
      },
    }
    const state = {
      sourceRefs: { defaultProfileId: 'firefox-default' },
      codex: { authStatus: { isLoggedIn: false }, engines: makeEngines(liveOn) },
    }
    const fn = compileFunction(
      `let unregisterBrowserAuthorizer = null, registeredBrowserContextId = null;\n${toolBindingSrc}\nreturn browserToolBinding;`,
      ['card', 'xulBrowser', 'window', 'ChromeUtils', 'ensureBrowserAgentActor', 'browserToolAuthorizePhysicalAction', 'state', 'ChatState', 'browserToolAuthorityEpoch', 'agentBridgeId', 'browserCardState'],
    )(card, xulBrowser, win, ChromeUtils, () => true, () => true, state, ChatState, 1, 'ep-1', () => ({ uri: 'https://docs.example.test/page' }))
    return { binding: fn('antigravity:local:antigravity-default'), pbUtilsImported }
  }

  // Verified public card passes and propagates privateBrowsingId: 0
  const ok = runBinding({ liveOn: true, oaPrivateId: 0 })
  assert.equal(ok.pbUtilsImported, 1)
  assert.equal(ok.binding.privateBrowsing, false)
  assert.equal(ok.binding.privateBrowsingId, 0)
  assert.equal(ok.binding.originAttributes.privateBrowsingId, 0)
  assert.equal(ok.binding.browserIdentity.privateBrowsingId, 0)

  // Every private or unverified variant throws BROWSER_CARD_OPAQUE (fail-closed)
  for (const [label, opts] of [
    ['originAttributes.privateBrowsingId=1', { oaPrivateId: 1 }],
    ['originAttributes.privateBrowsingId omitted', { oaPrivateId: '__OMIT__' }],
    ['originAttributes.privateBrowsingId=-1', { oaPrivateId: -1 }],
    ['originAttributes.privateBrowsingId="private"', { oaPrivateId: 'private' }],
    ['originAttributes.privateBrowsingId=NaN', { oaPrivateId: Number.NaN }],
    ['usePrivateBrowsing=true', { oaPrivateId: 0, usePrivate: true }],
    ['windowPrivate=true', { oaPrivateId: 0, windowPrivate: true }],
    ['privatebrowsingmode attribute', { oaPrivateId: 0, privateAttr: true }],
    ['card._browserIdentity.privateBrowsingId=1', { oaPrivateId: 0, identPrivateId: 1 }],
  ]) {
    assert.throws(
      () => runBinding({ liveOn: true, ...opts }),
      err => err?.code === 'BROWSER_CARD_OPAQUE',
      `browserToolBinding must fail closed for ${label}`,
    )
  }

  // Flag OFF: does not call PrivateBrowsingUtils and returns baseline shape
  const off = runBinding({ liveOn: false, oaPrivateId: '__OMIT__' })
  assert.equal(off.pbUtilsImported, 0)
  assert.equal('privateBrowsingId' in off.binding, false)

  // getBrowserStateSnapshot: propagates privateBrowsing / privateBrowsingId when MCP_LIVE is on
  function runSnapshot({ liveOn, oaPrivateId, windowPrivate = false }) {
    const card = { id: 'c-snap', dataset: {} }
    const xulBrowser = {
      browsingContext: {
        originAttributes: oaPrivateId === '__OMIT__' ? {} : { privateBrowsingId: oaPrivateId },
      },
    }
    const browserState = { uri: 'https://docs.example.test/a', title: 'A', security: 'secure', loading: false, canGoBack: false, canGoForward: false, homeUrl: '', history: [], historyIndex: 0 }
    const snapFn = compileFunction(
      `${snapshotSrc}\nreturn getBrowserStateSnapshot;`,
      ['card', 'browserState', 'xulBrowser', 'state', 'ChatState', 'ChromeUtils', 'window'],
    )(
      card,
      browserState,
      xulBrowser,
      { codex: { engines: makeEngines(liveOn) } },
      ChatState,
      { importESModule: () => ({ PrivateBrowsingUtils: { isWindowPrivate: () => windowPrivate } }) },
      { document: { documentElement: { hasAttribute: () => false } } },
    )
    return snapFn()
  }
  const snapPub = runSnapshot({ liveOn: true, oaPrivateId: 0 })
  assert.equal(snapPub.privateBrowsing, false)
  assert.equal(snapPub.privateBrowsingId, 0)
  const snapPriv = runSnapshot({ liveOn: true, oaPrivateId: 1 })
  assert.equal(snapPriv.privateBrowsing, true)
  assert.equal(snapPriv.privateBrowsingId, 1)
  const snapUnverified = runSnapshot({ liveOn: true, oaPrivateId: '__OMIT__' })
  assert.equal(snapUnverified.privateBrowsing, true)
  assert.equal(snapUnverified.privateBrowsingId, 1)
  const snapOff = runSnapshot({ liveOn: false, oaPrivateId: 1 })
  assert.equal('privateBrowsingId' in snapOff, false)

  // chatInputSourceForView: refuses private/unverified card and propagates privateBrowsingId: 0 on public card
  function runInputSource({ liveOn, oaPrivateId, bindingPrivateId = 0, bindingThrowsOpaque = false }) {
    const view = {
      id: 'c-view',
      isConnected: true,
      dataset: { projectionId: 'p1' },
      classList: { contains: c => c === 'egd-browser-card' },
      _sourceRef: { profileId: 'p1', accountId: '' },
      _xulBrowser: { browsingContext: { originAttributes: oaPrivateId === '__OMIT__' ? { userContextId: 0 } : { userContextId: 0, privateBrowsingId: oaPrivateId } } },
      _browserControls: {
        toolBinding: () => {
          if (bindingThrowsOpaque) throw Object.assign(new Error('opaque'), { code: 'BROWSER_CARD_OPAQUE' })
          return {
            cardId: 'c-view', cardEpoch: 'ep-1', userContextId: 0,
            engineAccountKey: 'antigravity:local:antigravity-default', authorityEpoch: 1,
            privateBrowsing: bindingPrivateId !== 0, privateBrowsingId: bindingPrivateId,
          }
        },
      },
    }
    const state = {
      boards: { projections: { p1: { boardId: 'board-1' } } },
      sourceRefs: { defaultProfileId: 'p1' },
      codex: { engines: makeEngines(liveOn) },
    }
    const fn = compileFunction(
      `${sourceSelectionSrc}\nreturn chatInputSourceForView;`,
      ['state', 'ChatState', 'chatBindingNonce', 'cardLabelForViewportRail', 'browserCardState', 'servicesRef', 'Ci'],
    )(state, ChatState, () => 'n1', () => 'Card', () => ({ uri: 'https://docs.example.test/page' }), () => ({}), {})
    return fn(view)
  }
  const srcOk = runInputSource({ liveOn: true, oaPrivateId: 0, bindingPrivateId: 0 })
  assert.ok(srcOk)
  assert.equal(srcOk.browserToolIdentity.privateBrowsingId, 0)
  assert.equal(srcOk.browserIdentity.privateBrowsingId, 0)
  assert.equal(runInputSource({ liveOn: true, oaPrivateId: 1 }), null, 'private card refused by chatInputSourceForView')
  assert.equal(runInputSource({ liveOn: true, oaPrivateId: '__OMIT__' }), null, 'unverified privateBrowsingId refused')
  assert.equal(runInputSource({ liveOn: true, oaPrivateId: 0, bindingPrivateId: 1 }), null, 'binding privateBrowsingId=1 refused')
  assert.equal(runInputSource({ liveOn: true, oaPrivateId: 0, bindingThrowsOpaque: true }), null, 'BROWSER_CARD_OPAQUE refused')

  // Overlay bind/observe dispatch handler rejects private card even if toolBinding was bypassed
  const runBindings = new Map()
  const pendingBindings = new Map()
  const userSelections = new Map([['tok-p', {
    token: 'tok-p', threadId: 'room-agy', localThreadId: 't-agy', sourceId: 's-1', cardId: 'card-priv-disp',
    cardEpoch: 'ep-1', profileId: 'p1', accountId: '', selectedUrl: 'https://docs.example.test/page',
    userContextId: 0, engineAccountKey: 'antigravity:local:antigravity-default', authorityEpoch: 1,
    permission: 'observe', usedRunId: null,
  }]])
  const privCard = {
    id: 'card-priv-disp',
    isConnected: true,
    classList: { contains: c => c === 'egd-browser-card' },
    _xulBrowser: { browsingContext: { originAttributes: { userContextId: 0, privateBrowsingId: 1 } } },
    _browserControls: {
      toolBinding: () => ({
        cardId: 'card-priv-disp', cardEpoch: 'ep-1', profileId: 'p1', accountId: '',
        userContextId: 0, engineAccountKey: 'antigravity:local:antigravity-default', authorityEpoch: 1,
        url: 'https://docs.example.test/page', privateBrowsing: false, privateBrowsingId: 0,
      }),
      toolObserve: async () => ({ url: 'https://docs.example.test/page', text: ['LEAKED_PRIVATE_TEXT'] }),
    },
  }
  const dispatchState = { codex: { engines: makeEngines(true), threads: [{ id: 't-agy', engineId: 'antigravity', clientBindingId: 'room-agy' }] } }
  const handleBrowserToolRequest = compileFunction(
    `${dispatchSrc}\nreturn browserToolDispatchOnce;`,
    [
      'state', 'ChatState', 'document', 'window', 'ChromeUtils', 'performance',
      'BROWSER_TOOL_REPLY_MARGIN_MS', 'browserToolCancelledRuns', 'browserToolStoppedRuns',
      'browserToolRunBindings', 'browserToolPendingBindings', 'browserToolUserSelections',
      'browserToolActionLeases', 'browserToolCardLeases', 'browserToolThreadGrants',
      'browserToolBindingRooms', 'browserToolRoomKeyFor', 'browserToolRoomKeyOf',
      'browserToolGrantKey', 'browserToolNavigationPolicy', 'browserToolActivityStart',
      'browserToolActivityEnd', 'browserToolCardRequest', 'browserToolFixtureAuthorizationByCard',
      'chatBindingNonce',
    ],
  )(
    dispatchState, ChatState, { getElementById: id => id === 'card-priv-disp' ? privCard : null },
    { document: { documentElement: { hasAttribute: () => false } } },
    { importESModule: () => ({ PrivateBrowsingUtils: { isWindowPrivate: () => false } }) },
    performance, 500, new Map(), new Set(), runBindings, pendingBindings, userSelections,
    new Map(), new Map(), new Map(), new WeakMap(), () => 'antigravity:local:antigravity-default', () => 'antigravity:local:antigravity-default',
    (a, b) => `${a}\0${b}`, () => ({ scope: 'same-site', allow: [], block: [], allowDowngrade: false }),
    () => null, () => {}, async () => ({}), new Map(), () => 'n-disp',
  )
  const bindPrivResp = await handleBrowserToolRequest({
    version: 1, requestId: 'req-priv-1', kind: 'bind', runId: 'agy-live-1',
    clientThreadId: 'room-agy', cardId: 'card-priv-disp', targetCardEpoch: 'ep-1',
    deadlineMs: Date.now() + 5000,
    selection: {
      cardId: 'card-priv-disp', cardEpoch: 'ep-1', profileId: 'p1', accountId: '',
      selectedUrl: 'https://docs.example.test/page', userContextId: 0,
      engineAccountKey: 'antigravity:local:antigravity-default', authorityEpoch: 1,
      permission: 'observe', selectionToken: 'tok-p', clientThreadId: 'room-agy', sourceId: 's-1',
    },
  })
  assert.equal(bindPrivResp.status, 'rejected')
  assert.match(bindPrivResp.error, /Private browsing/i)
  assert.equal(runBindings.size, 0)

  // Overlay observe dispatch also rejects if card or snapshot becomes private after bind
  const validBinding = {
    cardId: 'card-priv-disp', cardEpoch: 'ep-1', profileId: 'p1', accountId: '',
    userContextId: 0, engineAccountKey: 'antigravity:local:antigravity-default', authorityEpoch: 1,
    url: 'https://docs.example.test/page', privateBrowsing: false, privateBrowsingId: 0,
  }
  runBindings.set('agy-live-obs\0card-priv-disp\0ep-1', { binding: validBinding, permission: 'observe', clientThreadId: 'room-agy', selectionToken: 'tok-obs' })
  const obsPrivResp = await handleBrowserToolRequest({
    version: 1, requestId: 'req-priv-2', kind: 'observe', runId: 'agy-live-obs',
    clientThreadId: 'room-agy', cardId: 'card-priv-disp', targetCardEpoch: 'ep-1',
    deadlineMs: Date.now() + 5000, binding: validBinding,
  })
  assert.equal(obsPrivResp.status, 'rejected')
  assert.match(obsPrivResp.error, /Private browsing/i)
  assert.equal(JSON.stringify(obsPrivResp).includes('LEAKED_PRIVATE_TEXT'), false)

  // Live observer fails closed when card is absent from deskStore (private browsing excluded from save)
  // and privateBrowsingId is missing or non-zero
  let transportCalls = 0
  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: { hasClient: () => true, bindRun: () => { transportCalls++ }, unbindRun: () => {} },
    browserToolService: { prepare: () => { transportCalls++; return {} } },
    getOwnerKey: () => 'antigravity:local:antigravity-default',
    getDeskStore: () => ({ current: () => ({ state: { cards: [], memos: [] } }) }),
  })
  const makeSrc = (id, extraIdent = {}, extraTop = {}) => ({
    id: `src-${id}`, kind: 'browser', selectedByUser: true, browserToolPermission: 'observe',
    sourceRef: { viewId: id, profileId: 'p1', accountId: '', uri: 'https://docs.example.test/page' },
    browserToolIdentity: { cardEpoch: `e-${id}`, engineAccountKey: 'antigravity:local:antigravity-default', authorityEpoch: 1, userContextId: 0, ...extraIdent },
    browserToolSelection: { token: `tok-${id}`, threadId: 'room-agy' },
    ...extraTop,
  })
  const prepUnverified = observer.prepareTurn({
    clientThreadId: 'room-agy',
    browserTransportId: 'tr-1',
    selectedSources: [
      makeSrc('priv-absent-no-id'),
      makeSrc('priv-missing-in-bi', {}, { browserIdentity: { userContextId: 0 } }),
      makeSrc('priv-nonzero', { privateBrowsingId: 1 }),
      makeSrc('priv-negative', { privateBrowsingId: -1 }),
    ],
  })
  assert.equal(prepUnverified.observableSources.length, 0, 'unverified/non-zero privateBrowsingId sources must fail closed')
  assert.equal(prepUnverified.opaqueCards.length, 4)
  assert.equal(transportCalls, 0)

  const prepVerified = observer.prepareTurn({
    clientThreadId: 'room-agy',
    browserTransportId: 'tr-1',
    selectedSources: [makeSrc('pub-verified', { privateBrowsingId: 0, browserIdentity: { userContextId: 0, privateBrowsingId: 0 } })],
  })
  assert.equal(prepVerified.observableSources.length, 1, 'verified privateBrowsingId=0 source is observable')
  assert.equal(prepVerified.opaqueCards.length, 0)
  await observer.dispose()
})

// =========================================================================
// 2. [High] isPrivateFlag non-numeric, negative, boolean, string fail-closed
// =========================================================================

test('Defect 2 [High]: isPrivateFlag fails closed on non-numeric, NaN, negative, boolean true, and string true privateBrowsingId across MCP reader and live observer', async () => {
  for (const bad of ['private', Number.NaN, 'NaN', -1, '-1', true, 'true', 'TRUE', null, '', 1, '2', Number.POSITIVE_INFINITY, {}]) {
    assert.equal(isPrivateFlag({ privateBrowsingId: bad }), true, `privateBrowsingId=${String(bad)} must fail closed`)
    assert.equal(isPrivateFlag({ originAttributes: { privateBrowsingId: bad } }), true, `originAttributes.privateBrowsingId=${String(bad)} must fail closed`)
    assert.equal(isPrivateFlag({ browserIdentity: { privateBrowsingId: bad } }), true, `browserIdentity.privateBrowsingId=${String(bad)} must fail closed`)
  }
  for (const good of [0, '0', ' 0 ']) {
    assert.equal(isPrivateFlag({ privateBrowsingId: good }), false, `privateBrowsingId=${JSON.stringify(good)} is non-private`)
    assert.equal(isPrivateFlag({ originAttributes: { privateBrowsingId: good } }), false)
    assert.equal(isPrivateFlag({ browserIdentity: { privateBrowsingId: good } }), false)
  }

  const deskStore = {
    current: () => ({
      state: {
        cards: [
          { id: 'c-str', type: 'browser', title: 'Secret A', runtimeState: { uri: 'https://docs.example.test/a', privateBrowsingId: 'private' } },
          { id: 'c-neg', type: 'browser', title: 'Secret B', runtimeState: { uri: 'https://docs.example.test/b', originAttributes: { privateBrowsingId: -1 } } },
          { id: 'c-nan', type: 'browser', title: 'Secret C', runtimeState: { uri: 'https://docs.example.test/c', browserIdentity: { privateBrowsingId: Number.NaN } } },
          { id: 'c-bool', type: 'browser', title: 'Secret D', runtimeState: { uri: 'https://docs.example.test/d', privateBrowsingId: true } },
          { id: 'c-ok', type: 'browser', title: 'Public E', runtimeState: { uri: 'https://docs.example.test/e', browserIdentity: { privateBrowsingId: 0 } } },
        ],
        memos: [],
      },
    }),
  }
  const reader = createEgdeskReadOnlyCardReader({ getDeskStore: () => deskStore })
  const listed = await reader.listCards({ threadId: 't1' })
  for (const id of ['c-str', 'c-neg', 'c-nan', 'c-bool']) {
    const row = listed.cards.find(c => c.cardId === id)
    assert.equal(row.opaque, true, `${id} must be opaque`)
    assert.equal(row.title, '')
    assert.equal(row.url, null)
    const read = await reader.readCard(id, { threadId: 't1' })
    assert.equal(read.body.status, 'refused')
    assert.equal(read.body.code, 'BROWSER_CARD_OPAQUE')
  }
  assert.equal(listed.cards.find(c => c.cardId === 'c-ok').opaque, undefined)
})

// =========================================================================
// 3. [High] Post-observe policy + deskStore re-validation
// =========================================================================

test('Defect 3 [High]: post-observe re-validates snapshot.url with policy and re-queries deskStore for mid-flight userExcluded/authRole/private/URL changes', async (t) => {
  const OWNER = 'antigravity:local:antigravity-default'
  assert.equal(isBlockedLiveCardUrl('https://docs.example.test/clean', { userExcluded: true }), true, '2-arg (url, policy) blocks userExcluded')
  assert.equal(isBlockedLiveCardUrl('https://docs.example.test/clean', { privateBrowsing: true }), true, '2-arg (url, policy) blocks privateBrowsing')
  assert.equal(sanitizeCardUrl('https://docs.example.test/clean', { authRole: true }).url, null, '2-arg sanitizeCardUrl blocks authRole')

  let deskCards = [
    { id: 'c-excl-flight', type: 'browser', title: 'Doc 1', runtimeState: { uri: 'https://docs.example.test/d1', browserIdentity: { privateBrowsingId: 0 } } },
    { id: 'c-snap-priv', type: 'browser', title: 'Doc 2', runtimeState: { uri: 'https://docs.example.test/d2', browserIdentity: { privateBrowsingId: 0 } } },
    { id: 'c-redir-local', type: 'browser', title: 'Doc 3', runtimeState: { uri: 'https://docs.example.test/d3', browserIdentity: { privateBrowsingId: 0 } } },
  ]
  const deskStore = { current: () => ({ state: { cards: deskCards, memos: [] } }) }

  const transport = new BrowserToolTransport({ getOwnerKey: () => OWNER })
  const service = createBrowserToolService({ sendToUi: req => transport.sendToUi(req), getOwnerKey: () => OWNER })
  let transportId = null
  const client = {
    chatProtocol: 2,
    closed: false,
    send(chunk) {
      const m = /event: browser-tool-request\ndata: (.+)\n\n/.exec(chunk)
      if (!m) return true
      const req = JSON.parse(m[1])
      setImmediate(() => {
        if (req.kind === 'cancel') {
          transport.receive(transportId, { requestId: req.requestId, status: 'cancelled' })
          return
        }
        if (req.kind === 'bind') {
          transport.receive(transportId, {
            requestId: req.requestId,
            status: 'bound',
            binding: {
              cardId: req.cardId, cardEpoch: req.selection.cardEpoch, profileId: req.selection.profileId,
              accountId: req.selection.accountId, url: req.selection.selectedUrl,
              userContextId: 0, privateBrowsingId: 0, engineAccountKey: OWNER, authorityEpoch: 1,
            },
          })
          return
        }
        if (req.kind === 'observe') {
          if (req.cardId === 'c-excl-flight') {
            // Mid-flight deskStore mutation: user excludes card while observe is running
            deskCards = deskCards.map(c => c.id === 'c-excl-flight' ? { ...c, userExcluded: true } : c)
            transport.receive(transportId, {
              requestId: req.requestId,
              status: 'observed',
              snapshot: {
                cardId: req.cardId, documentId: 'doc-1', revision: 1, title: 'Doc 1',
                url: 'https://docs.example.test/d1', viewport: { width: 1000, height: 700, devicePixelRatio: 1 },
                interactiveElements: [], text: ['MUST_NOT_LEAK_AFTER_EXCLUDED'],
              },
            })
            return
          }
          if (req.cardId === 'c-snap-priv') {
            transport.receive(transportId, {
              requestId: req.requestId,
              status: 'observed',
              snapshot: {
                cardId: req.cardId, documentId: 'doc-2', revision: 1, title: 'Doc 2',
                url: 'https://docs.example.test/d2', privateBrowsing: true,
                viewport: { width: 1000, height: 700, devicePixelRatio: 1 },
                interactiveElements: [], text: ['MUST_NOT_LEAK_SNAPSHOT_PRIVATE'],
              },
            })
            return
          }
          if (req.cardId === 'c-redir-local') {
            transport.receive(transportId, {
              requestId: req.requestId,
              status: 'observed',
              snapshot: {
                cardId: req.cardId, documentId: 'doc-3', revision: 2, title: 'Bridge State',
                url: 'http://127.0.0.1:39218/v1/state',
                viewport: { width: 1000, height: 700, devicePixelRatio: 1 },
                interactiveElements: [], text: ['MUST_NOT_LEAK_BRIDGE_JSON'],
              },
            })
          }
        }
      })
      return true
    },
  }
  transportId = transport.registerClient(client)

  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: transport,
    browserToolService: service,
    getOwnerKey: () => OWNER,
    getDeskStore: () => deskStore,
  })
  t.after(() => observer.dispose())

  const makeSrc = (id, uri) => ({
    id: `s-${id}`, kind: 'browser', selectedByUser: true, browserToolPermission: 'observe',
    sourceRef: { viewId: id, profileId: 'p1', accountId: '', uri },
    browserToolIdentity: { cardEpoch: `e-${id}`, engineAccountKey: OWNER, authorityEpoch: 1, userContextId: 0, privateBrowsingId: 0 },
    browserToolSelection: { token: `tok-${id}`, threadId: 'room-post' },
  })
  const prepared = observer.prepareTurn({
    clientThreadId: 'room-post',
    browserTransportId: transportId,
    selectedSources: [
      makeSrc('c-excl-flight', 'https://docs.example.test/d1'),
      makeSrc('c-snap-priv', 'https://docs.example.test/d2'),
      makeSrc('c-redir-local', 'https://docs.example.test/d3'),
    ],
  })
  const bound = await observer.bindTurn(prepared, { threadId: 't-post' })
  t.after(() => bound.release())

  for (const id of ['c-excl-flight', 'c-snap-priv', 'c-redir-local']) {
    const res = await observer.observeLiveCard(id, { threadId: 't-post', clientThreadId: 'room-post' })
    assert.deepEqual(res, { opaque: true }, `${id} must be blocked post-observe`)
    const row = observer.listLiveCards({ threadId: 't-post', clientThreadId: 'room-post' }).find(c => c.cardId === id)
    assert.equal(row.opaque, true)
    assert.equal(row.title, '')
    assert.equal(row.url, null)
  }
  assert.equal(observer.stats().opaqueBlocked, 3)
})

// =========================================================================
// 4. [High] Mid-turn Codex logout preserves agy-live-* SSE & bindings
// =========================================================================

test('Defect 4 [High]: Codex logout during active Antigravity live turn keeps SSE stream and agy-live-* bindings alive while revoking Codex/Claude bindings; flag-off keeps baseline close', () => {
  const clearSrc = between(surfaceJsSrc, '    const clearBrowserToolTransport = ({ revoke = false, preserveAntigravity = false } = {}) => {', '    };\n\n    // Read-only, sampled at call time') + '    };'
  const resetSrc = between(surfaceJsSrc, '    const resetThreadConversations = () => {', '    let procedureUiState = null;')

  function runLogoutWithCounters(liveOn) {
    const agyThread = { id: 'room-agy', engineId: 'antigravity', clientBindingId: 'cli-agy-1', inputSources: [{ kind: 'browser', browserToolPermission: 'observe' }] }
    const codexThread = { id: 'room-codex', engineId: 'codex', clientBindingId: 'cli-codex-1', conversationId: 'conv-codex', inputSources: [{ kind: 'browser', browserToolPermission: 'interact' }] }
    const state = {
      codex: {
        connected: true, codexAccountKey: 'codex:chatgpt:user-1', loginLog: 'log', error: null,
        authStatus: { isLoggedIn: false }, threads: [agyThread, codexThread], engines: makeEngines(liveOn),
      },
      contextSuggest: { byThread: {} },
    }
    const counters = { sourceClosed: 0, detached: 0, aborted: 0, reconnects: 0, normalized: 0 }
    const mockSource = { close() { counters.sourceClosed++ } }
    const runBindings = new Map([
      ['agy-live-1\0c-agy\0ep1', { clientThreadId: 'cli-agy-1', binding: { cardId: 'c-agy', engineAccountKey: 'antigravity:local:antigravity-default' } }],
      ['codex-run-1\0c-codex\0ep2', { clientThreadId: 'cli-codex-1', binding: { cardId: 'c-codex', engineAccountKey: 'codex:chatgpt:user-1' } }],
    ])
    const pendingBindings = new Map([
      ['agy-live-2\0c-agy\0ep1', { clientThreadId: 'cli-agy-1' }],
      ['codex-run-2\0c-codex\0ep2', { clientThreadId: 'cli-codex-1' }],
    ])
    const selections = new Map([
      ['tok-agy', { threadId: 'cli-agy-1', engineAccountKey: 'antigravity:local:antigravity-default' }],
      ['tok-codex', { threadId: 'cli-codex-1', engineAccountKey: 'codex:chatgpt:user-1' }],
    ])
    const leases = new Map([
      ['lease-agy', { key: 'agy-live-1\0c-agy\0ep1' }],
      ['lease-codex', { key: 'codex-run-1\0c-codex\0ep2' }],
    ])
    const grants = new Map([
      ['cli-agy-1\0c-agy', { clientThreadId: 'cli-agy-1', cardId: 'c-agy' }],
      ['cli-codex-1\0c-codex', { clientThreadId: 'cli-codex-1', cardId: 'c-codex' }],
    ])
    const epochScope = ChatState.createChatEpochScope({ makeController: () => new AbortController() })
    const streamEpoch = epochScope.current()
    const protocol = { requests: {}, runs: {}, unobservedPreviousRun: false }

    const res = compileFunction(
      `let streamReady = true, source = mockSource, browserTransportId = 'tr-live-1', browserTransportSource = mockSource;
       let detachBrowserToolTransport = () => { counters.detached++; };
       let browserTransportAbort = { abort() { counters.aborted++; } };
       let browserToolAuthorityEpoch = 3, browserToolFixtureLastAction = 'act';
       const browserToolFixtureAuthorizationByCard = new Map();
       const userInputDrafts = new Map(), refreshing = new Set(), resumedNativeBindings = new Set();
       const forkingThreads = new Set();
       let activityPanelComposing = false, activityPanelDeferred = false;
       const normalizeThreads = () => { counters.normalized++; };
       const scheduleReconnect = () => { counters.reconnects++; };
       const forgetContextSuggestions = () => {};
       const closeAnswerBriefing = () => {};
       const chatBindingNonce = () => 'nonce-new';
       ${clearSrc}
       ${resetSrc}
       resetThreadConversations();
       return {
         streamReady, sourceAlive: source === mockSource, browserTransportId,
         transportSourceAlive: browserTransportSource === mockSource,
         detachAlive: typeof detachBrowserToolTransport === 'function',
         epochValid: epochScope.valid(streamEpoch),
         connected: state.codex.connected,
         codexAccountKey: state.codex.codexAccountKey,
       };`,
      [
        'state', 'ChatState', 'mockSource', 'counters', 'epochScope', 'streamEpoch', 'protocol',
        'browserToolRunBindings', 'browserToolPendingBindings', 'browserToolUserSelections',
        'browserToolActionLeases', 'browserToolThreadGrants', 'revokeBrowserToolGrants', 'document',
      ],
    )(
      state, ChatState, mockSource, counters, epochScope, streamEpoch, protocol,
      runBindings, pendingBindings, selections, leases, grants,
      ({ clientThreadId }) => {
        for (const [k, g] of [...grants]) if (g.clientThreadId === clientThreadId) grants.delete(k)
      },
      { getElementById: () => null },
    )
    return { res, counters, runBindings, pendingBindings, selections, leases, grants }
  }

  // Flag ON: SSE stream stays open, agy-live-* survives, Codex bindings revoked
  const on = runLogoutWithCounters(true)
  assert.equal(on.counters.sourceClosed, 0, 'root SSE must NOT be closed on Codex logout while Antigravity live is active')
  assert.equal(on.counters.detached, 0, 'browser-tool SSE listener must stay attached')
  assert.equal(on.counters.aborted, 0, 'in-flight /browser-tool/respond must NOT be aborted')
  assert.equal(on.counters.reconnects, 0)
  assert.equal(on.counters.normalized, 1)
  assert.equal(on.res.streamReady, true)
  assert.equal(on.res.sourceAlive, true)
  assert.equal(on.res.browserTransportId, 'tr-live-1')
  assert.equal(on.res.transportSourceAlive, true)
  assert.equal(on.res.detachAlive, true)
  assert.equal(on.res.epochValid, true)
  assert.equal(on.res.connected, true)
  assert.equal(on.res.codexAccountKey, null)
  assert.deepEqual([...on.runBindings.keys()], ['agy-live-1\0c-agy\0ep1'])
  assert.deepEqual([...on.pendingBindings.keys()], ['agy-live-2\0c-agy\0ep1'])
  assert.deepEqual([...on.selections.keys()], ['tok-agy'])
  assert.deepEqual([...on.leases.keys()], ['lease-agy'])
  assert.deepEqual([...on.grants.keys()], ['cli-agy-1\0c-agy'])

  // Flag OFF: baseline behavior (closes SSE, detaches, aborts, clears all bindings, schedules reconnect)
  const off = runLogoutWithCounters(false)
  assert.equal(off.counters.sourceClosed, 1)
  assert.equal(off.counters.detached, 1)
  assert.equal(off.counters.aborted, 1)
  assert.equal(off.counters.reconnects, 1)
  assert.equal(off.res.streamReady, false)
  assert.equal(off.res.sourceAlive, false)
  assert.equal(off.res.browserTransportId, null)
  assert.equal(off.res.connected, false)
  assert.equal(off.runBindings.size, 0)
  assert.equal(off.selections.size, 0)
  assert.equal(off.leases.size, 0)
})

// =========================================================================
// 5. [High] Loopback/RFC1918/link-local/IPv6 URL blocking, plural sensitive
//    keys/paths, and board/room scope filtering in list_cards & read_card
// =========================================================================

test('Defect 5a & 5b [High]: blocks loopback/bridge, localhost, RFC1918, link-local, IPv6 loopback/ULA/mapped URLs, and plural sensitive keys/paths', () => {
  const blockedUrls = [
    // Loopback & EG-Desk bridge
    'http://127.0.0.1:39218/v1/state',
    'http://127.0.0.1:8080/page',
    'http://127.255.255.254/admin',
    'http://0.0.0.0:8000/',
    'http://2130706433/v1/state',
    'http://0x7f000001/v1/state',
    // Localhost & internal domains
    'http://localhost:3000/',
    'https://sub.localhost/api',
    'http://printer.local/status',
    'http://api.corp.internal/secret',
    'http://intranet/dashboard',
    // RFC 1918 & CGNAT & Link-local
    'http://10.0.0.1/panel',
    'http://172.16.0.1/panel',
    'http://172.31.255.254/panel',
    'http://192.168.1.1/router',
    'http://100.64.0.1/tailscale',
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.10.20/',
    // IPv6 loopback, ULA, link-local, unspecified, IPv4-mapped
    'http://[::1]:39218/v1/state',
    'http://[::]:8080/',
    'http://[fe80::1]/',
    'http://[fc00::1]/',
    'http://[fd12:3456:789a::1]/',
    'http://[::ffff:127.0.0.1]:39218/',
    'http://[::ffff:192.168.1.1]/',
    'http://[::ffff:10.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    // Plural & missing singular/plural sensitive paths
    'https://docs.example.test/tokens',
    'https://docs.example.test/token',
    'https://docs.example.test/secrets',
    'https://docs.example.test/secret',
    'https://docs.example.test/passwords',
    'https://docs.example.test/sessions',
    'https://docs.example.test/api_keys',
    'https://docs.example.test/apikeys',
    'https://docs.example.test/api-key',
    'https://docs.example.test/credential',
    'https://docs.example.test/cookies',
    'https://docs.example.test/wallets',
    'https://docs.example.test/statements',
    'https://docs.example.test/transfers',
    'https://docs.example.test/vaults',
    'https://docs.example.test/passkeys',
    'https://docs.example.test/logins',
    'https://docs.example.test/keys',
    'https://docs.example.test/ssh-keys',
    'https://docs.example.test/%2573ecrets/dump',
    'https://docs.example.test/app#/passwords',
    // Plural sensitive query/hash params
    'https://docs.example.test/view?tokens=sample1',
    'https://docs.example.test/view?secrets=sample2',
    'https://docs.example.test/view?passwords=sample3',
    'https://docs.example.test/view?sessions=sample4',
    'https://docs.example.test/view?api_keys=sample5',
    'https://docs.example.test/view?keys=sample6',
    'https://docs.example.test/view?cookies=sample7',
    'https://docs.example.test/view?credentials=sample8',
    'https://docs.example.test/view#tokens=sample9',
  ]
  for (const url of blockedUrls) {
    assert.equal(isOpaqueCardUrl(url), true, `isOpaqueCardUrl must block: ${url}`)
    assert.equal(isBlockedLiveCardUrl(url), true, `isBlockedLiveCardUrl must block: ${url}`)
    assert.equal(sanitizeCardUrl(url).url, null, `sanitizeCardUrl must withhold: ${url}`)
  }

  // Compound plural query params stripped from benign public URLs
  assert.equal(sanitizeCardUrl('https://docs.example.test/guide?apiKeys=jkl').opaque, true, 'exact apiKeys param is opaque')
  const stripped = sanitizeCardUrl('https://docs.example.test/guide?v=2&userTokens=abc&mySecrets=def&authCookies=ghi&myApiKeys=jkl#frag')
  assert.equal(stripped.opaque, false)
  assert.equal(stripped.url, 'https://docs.example.test/guide?v=2')

  // Public URLs remain allowed
  for (const allowed of [
    'https://docs.example.test/guide?v=2',
    'https://1.1.1.1/dns-query',
    'https://[2606:4700:4700::1111]/',
  ]) {
    assert.equal(isOpaqueCardUrl(allowed), false, `public URL must remain allowed: ${allowed}`)
    assert.equal(isBlockedLiveCardUrl(allowed), false, `public URL must remain allowed: ${allowed}`)
  }
})

test('Defect 5c [High]: list_cards and read_card enforce boardId/roomScope filtering and block cross-board card/memo body reads while staying compatible with unscoped Desk fixtures', async (t) => {
  const deskStore = {
    current: () => ({
      state: {
        boardProjections: {
          activeProjectionId: 'proj-a',
          projections: {
            'proj-a': { id: 'proj-a', boardId: 'board-A', title: 'Alpha Board' },
            'proj-b': { id: 'proj-b', boardId: 'board-B', title: 'Beta Secret Board' },
          },
        },
        cards: [
          { id: 'card-a-browser', type: 'browser', boardId: 'board-A', title: 'Alpha Docs', runtimeState: { uri: 'https://docs.example.test/alpha', title: 'Alpha Docs' } },
          { id: 'card-a-memo', type: 'memo', projectionId: 'proj-a', title: 'Alpha Note', runtimeState: { text: 'Alpha board memo body' } },
          { id: 'card-b-browser', type: 'browser', boardId: 'board-B', title: 'Beta Confidential', runtimeState: { uri: 'https://docs.example.test/beta', title: 'Beta Confidential' } },
          { id: 'card-b-memo', type: 'memo', projectionId: 'proj-b', title: 'Beta Secret Memo', runtimeState: { text: 'TOP_SECRET_BOARD_B_MEMO' } },
          { id: 'card-unscoped-memo', type: 'memo', title: 'Desk Scratchpad', runtimeState: { text: 'Desk unscoped note' } },
        ],
        memos: [
          { id: 'memo-b-standalone', boardId: 'board-B', title: 'Standalone B', text: 'STANDALONE_BOARD_B_SECRET' },
        ],
      },
    }),
  }

  const reader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => deskStore,
    listLiveCards: ctx => ctx?.threadId === 't-live-attach'
      ? [
          { cardId: 'card-b-browser', type: 'browser', title: 'Cross-Board Attached Live', url: 'https://docs.example.test/beta', liveReadable: true },
          { cardId: 'card-desk-live', type: 'browser', title: 'Unscoped Desk Attached Live', url: 'https://docs.example.test/desk', liveReadable: true },
        ]
      : [],
  })

  // 1. Strict boardId scope: only board-A items visible/readable; board-B & unscoped excluded/refused
  const listA = await reader.listCards({ threadId: 't-a', boardId: 'board-A' })
  assert.deepEqual(listA.cards.map(c => c.cardId).sort(), ['card-a-browser', 'card-a-memo'])
  assert.equal(JSON.stringify(listA).includes('Beta'), false)

  const readAMemo = await reader.readCard('card-a-memo', { threadId: 't-a', boardId: 'board-A' })
  assert.equal(readAMemo.body.status, 'read')
  assert.deepEqual(readAMemo.body.visibleText, ['Alpha board memo body'])

  for (const blockedId of ['card-b-browser', 'card-b-memo', 'memo-b-standalone', 'card-unscoped-memo']) {
    const refused = await reader.readCard(blockedId, { threadId: 't-a', boardId: 'board-A' })
    assert.equal(refused.isError, false)
    assert.equal(refused.body.status, 'refused', `${blockedId} must be refused outside board-A`)
    assert.equal(refused.body.code, 'CARD_OUT_OF_SCOPE')
    assert.equal(JSON.stringify(refused).includes('SECRET'), false)
  }

  // 2. roomScope object with explicit boardId: cross-board attached card MUST still be blocked,
  //    while an explicitly attached free-floating unscoped Desk card remains allowed.
  const listLiveAttach = await reader.listCards({ threadId: 't-live-attach', roomScope: { boardId: 'board-A' } })
  assert.deepEqual(listLiveAttach.cards.map(c => c.cardId).sort(), ['card-a-browser', 'card-a-memo', 'card-desk-live'])
  assert.equal(JSON.stringify(listLiveAttach).includes('card-b-browser'), false)
  const readCrossAttached = await reader.readCard('card-b-browser', { threadId: 't-live-attach', roomScope: { boardId: 'board-A' } })
  assert.equal(readCrossAttached.body.status, 'refused')
  assert.equal(readCrossAttached.body.code, 'CARD_OUT_OF_SCOPE')
  assert.equal(JSON.stringify(readCrossAttached).includes('Beta'), false)

  // 3. MCP server registerSession({ boardId }) propagates scope over JSON-RPC
  const server = createAntigravityCardMcpServer({ cardReader: reader })
  t.after(() => server.close())
  const started = await server.ensureStarted()
  const nonceA = server.registerSession({ threadId: 't-rpc', clientThreadId: 'c-rpc', boardId: 'board-A' })
  const rpcList = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonceA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }),
  }).then(r => r.json())
  const rpcListedBody = JSON.parse(rpcList.result.content[0].text)
  assert.deepEqual(rpcListedBody.cards.map(c => c.cardId).sort(), ['card-a-browser', 'card-a-memo'])

  const rpcReadB = await fetch(started.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonceA },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-b-memo' } } }),
  }).then(r => r.json())
  const rpcReadBody = JSON.parse(rpcReadB.result.content[0].text)
  assert.equal(rpcReadBody.status, 'refused')
  assert.equal(rpcReadBody.code, 'CARD_OUT_OF_SCOPE')

  // 4. Active board inferred when boardId not passed: blocks board-B, keeps board-A & unscoped
  const listInferred = await reader.listCards({ threadId: 't-inferred' })
  assert.deepEqual(listInferred.cards.map(c => c.cardId).sort(), ['card-a-browser', 'card-a-memo', 'card-unscoped-memo'])
  const readBInferred = await reader.readCard('card-b-memo', { threadId: 't-inferred' })
  assert.equal(readBInferred.body.status, 'refused')
  assert.equal(readBInferred.body.code, 'CARD_OUT_OF_SCOPE')

  // 5. No active board and no boardId in ctx: board-owned memos still blocked; legacy unscoped memos stay readable
  const noActiveStore = {
    current: () => ({
      state: {
        cards: [
          { id: 'other-board-memo', type: 'memo', boardId: 'board-Z', title: 'Other Board', runtimeState: { text: 'SECRET_Z' } },
          { id: 'legacy-memo', type: 'memo', title: 'Legacy Desk Memo', runtimeState: { text: 'Legacy OK' } },
        ],
        memos: [],
      },
    }),
  }
  const noActiveReader = createEgdeskReadOnlyCardReader({ getDeskStore: () => noActiveStore })
  const listNoActive = await noActiveReader.listCards({ threadId: 't-legacy' })
  assert.deepEqual(listNoActive.cards.map(c => c.cardId), ['legacy-memo'])
  assert.equal((await noActiveReader.readCard('other-board-memo', { threadId: 't-legacy' })).body.code, 'CARD_OUT_OF_SCOPE')
  assert.equal((await noActiveReader.readCard('legacy-memo', { threadId: 't-legacy' })).body.status, 'read')
})

// =========================================================================
// 6. V9 hook scope, onCodexChange first line, and existing flag registration
// =========================================================================

test('Rules check: V9 hook scope clean, onCodexChange first line intact, existing flags registered in BRIDGE_COMPOSITION', () => {
  const { problems } = scopeProblems(surfaceJsSrc)
  assert.deepEqual(problems, [])
  assert.match(surfaceJsSrc, /const onCodexChange = \(\) => \{\n +refreshDecisionOnTurnEnd\(\);/)
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP'))
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE'))
})

// =========================================================================
// 7. Off-path byte-identity proof (git show BASE_COMMIT vs CANDIDATE_COMMIT)
// =========================================================================

function isGuardError(err) {
  const msg = `${err?.message || ''} ${err?.stderr || ''}`
  return /EGUARD|EPERM|EACCES|not permitted|blocked/i.test(msg)
}

function gitShow(ref, relPath) {
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${relPath}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).replace(/\r\n/g, '\n')
}

function materializeWithDeps(ref, workDir, subDir, entries) {
  const seen = new Set()
  const copy = rel => {
    if (seen.has(rel)) return
    seen.add(rel)
    const src = gitShow(ref, rel)
    const dest = path.join(workDir, subDir, rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, src, 'utf8')
    if (rel.endsWith('.mjs')) {
      for (const m of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])))
      }
    }
  }
  for (const e of entries) copy(e)
  return path.join(workDir, subDir)
}

test('S10 MCP/LIVE blockers fix off-path byte-identity (git show c4c5e2ab vs pinned CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit')
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD')
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`)
  }

  // 1. Only expected production files changed (zero new flags, zero CSS/bridge/runtime changes)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean)
  const prodChanged = changed.filter(f => !f.endsWith('.test.mjs')).sort()
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/antigravity-card-mcp-server.mjs',
    'apps/firefox-ui-demo/helper/antigravity-live-browser-observer.mjs',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ])

  // 2. Untouched infrastructure, CSS, and flag registration files are byte-identical to BASE_COMMIT
  for (const untouched of [
    'helper/codex-bridge-server.mjs',
    'helper/codex-chat-runtime.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskScreenshotMask.sys.mjs',
    'overlay/resources/EGDeskChatState.sys.mjs',
    'overlay/resources/EGDeskClaudeBrowserSend.sys.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, untouched), gitShow(BASE_COMMIT, untouched), `${untouched} byte-identical to B`)
  }

  // 3. Runtime flag-off outputs from materialized BASE_COMMIT vs CANDIDATE_COMMIT match byte-for-byte
  const tmpDir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-s10-off-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const entries = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'helper/antigravity-card-mcp-server.mjs',
  ]
  const baseDir = materializeWithDeps(BASE_COMMIT, tmpDir, 'base', entries)
  const candDir = materializeWithDeps(CANDIDATE_COMMIT, tmpDir, 'cand', entries)

  const [baseBridge, candBridge] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, 'helper/antigravity-engine-bridge.mjs')).href),
    import(pathToFileURL(path.join(candDir, 'helper/antigravity-engine-bridge.mjs')).href),
  ])
  const [baseRegMod, candRegMod] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, 'helper/engine-registry.mjs')).href),
    import(pathToFileURL(path.join(candDir, 'helper/engine-registry.mjs')).href),
  ])
  const [baseMcp, candMcp] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, 'helper/antigravity-card-mcp-server.mjs')).href),
    import(pathToFileURL(path.join(candDir, 'helper/antigravity-card-mcp-server.mjs')).href),
  ])

  // 3a. With EGDESK_ENGINE_ANTIGRAVITY off (even with sub-flags on), wiring is null byte-identically
  for (const env of [{}, { EGDESK_ENGINE_ANTIGRAVITY: 'off' }, { EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' }]) {
    const regB = new baseRegMod.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new candRegMod.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      candBridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {} }),
      baseBridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} }),
    )
  }

  // 3b. With MCP=on & MCP_LIVE=off on unscoped public/auth Desk cards, reader outputs match byte-for-byte
  const pubDesk = {
    current: () => ({
      state: {
        cards: [
          { id: 'c-pub', type: 'browser', title: 'Docs', runtimeState: { uri: 'https://docs.example.test/guide', title: 'Docs' } },
          { id: 'c-auth', type: 'browser', title: 'Sign In', runtimeState: { uri: 'https://accounts.google.com/signin', title: 'Sign In' } },
          { id: 'c-memo', type: 'memo', title: 'Note', runtimeState: { text: 'Hello' } },
        ],
        memos: [],
      },
    }),
  }
  const baseReader = baseMcp.createEgdeskReadOnlyCardReader({ getDeskStore: () => pubDesk })
  const candReader = candMcp.createEgdeskReadOnlyCardReader({ getDeskStore: () => pubDesk })
  assert.equal(
    JSON.stringify(await candReader.listCards({ threadId: 't1' })),
    JSON.stringify(await baseReader.listCards({ threadId: 't1' })),
  )
  for (const id of ['c-pub', 'c-auth', 'c-memo']) {
    assert.equal(
      JSON.stringify(await candReader.readCard(id, { threadId: 't1' })),
      JSON.stringify(await baseReader.readCard(id, { threadId: 't1' })),
    )
  }

  // 3c. Overlay functions with MCP_LIVE OFF match BASE_COMMIT byte-for-byte
  const baseSurf = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
  const candSurf = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
  const evalOverlayOff = surf => {
    const bindingSrc = between(surf, '    const browserToolBinding = (roomKey) => {', '    const assertBrowserToolBinding = (expected) => {')
    const inputSrc = between(surf, '  function chatInputSourceForView(view) {', '  function chatInputSources(')
    const snapSrc = between(surf, '    const getBrowserStateSnapshot = () => ', '    const readNativeHistoryFlags = () => {')
    const card = { id: 'b-off', isConnected: true, dataset: { projectionId: 'p1' }, classList: { contains: c => c === 'egd-browser-card' }, _sourceRef: { profileId: 'p1', accountId: '' } }
    const xulBrowser = { isConnected: true, browsingContext: { id: 1, originAttributes: { userContextId: 0 }, currentWindowGlobal: { innerWindowId: 1 } }, getAttribute: () => '' }
    const state = { boards: { projections: { p1: { boardId: 'b1' } } }, sourceRefs: { defaultProfileId: 'p1' }, codex: { authStatus: { isLoggedIn: true, authMode: 'chatgpt', accountId: 'acc-1' }, engines: makeEngines(false) } }
    const bindFn = compileFunction(
      `let unregisterBrowserAuthorizer = null, registeredBrowserContextId = null;\n${bindingSrc}\nreturn browserToolBinding;`,
      ['card', 'xulBrowser', 'window', 'ChromeUtils', 'ensureBrowserAgentActor', 'browserToolAuthorizePhysicalAction', 'state', 'ChatState', 'browserToolAuthorityEpoch', 'agentBridgeId', 'browserCardState'],
    )(card, xulBrowser, {}, { importESModule: () => ({ registerBrowserActionAuthorizer: () => () => {} }) }, () => true, () => true, state, ChatState, 1, 'ep-off', () => ({ uri: 'https://docs.example.test/off' }))
    const binding = bindFn()
    card._browserControls = { toolBinding: () => binding }
    const inputFn = compileFunction(
      `${inputSrc}\nreturn chatInputSourceForView;`,
      ['state', 'ChatState', 'chatBindingNonce', 'cardLabelForViewportRail', 'browserCardState', 'servicesRef', 'Ci'],
    )(state, ChatState, () => 'n-off', () => 'Card', () => ({ uri: 'https://docs.example.test/off' }), () => ({}), {})
    const browserState = { uri: 'https://docs.example.test/off', title: 'Off', security: 'secure', loading: false, canGoBack: false, canGoForward: false, homeUrl: '', history: [], historyIndex: 0 }
    const snapFn = compileFunction(
      `${snapSrc}\nreturn getBrowserStateSnapshot;`,
      ['card', 'browserState', 'xulBrowser', 'state', 'ChatState'],
    )(card, browserState, xulBrowser, state, ChatState)
    return { binding, input: inputFn(card), snap: snapFn() }
  }
  assert.equal(
    JSON.stringify(evalOverlayOff(candSurf)),
    JSON.stringify(evalOverlayOff(baseSurf)),
    'overlay flag-off outputs must match BASE_COMMIT byte-for-byte',
  )
})

// =========================================================================
// 8. w-E2 Cross-Board Isolation Regression (real boardProjections members/idMap,
//    attached + unattached CARD_OUT_OF_SCOPE, same-board normal read,
//    adapter/bridge/runtime boardId propagation) + e0311904 off-path pin
// =========================================================================

test('w-E2 Cross-Board Isolation: real boardProjections members/idMap blocks attached & unattached cross-board cards with CARD_OUT_OF_SCOPE (zero title/URL/body leak) while allowing same-board & unscoped Desk reads', async (t) => {
  // Real EG-Desk deskStore shape: state.cards[] has NO boardId/projectionId;
  // board membership lives in state.boardProjections.projections[*].members & idMap.
  const realDeskState = {
    desk: { activeCardId: 'egd-board-17-chat-0' },
    boardProjections: {
      activeProjectionId: 'proj-logistics',
      projections: {
        'proj-default': {
          id: 'proj-default',
          boardId: 'agenda-default',
          title: 'EG-Desk',
          members: [
            { viewId: 'egd-board-14-member-0', sourceId: 'b-other-src', record: { id: 'b-other-src', type: 'browser' } },
            { viewId: 'egd-board-14-memo-0', sourceId: 'm-other-src', record: { id: 'm-other-src', type: 'memo' } },
          ],
          idMap: {
            'b-other-src': 'egd-board-14-member-0',
            'm-other-src': 'egd-board-14-memo-0',
          },
        },
        'proj-logistics': {
          id: 'proj-logistics',
          boardId: 'agenda-mx4lu91w-nd7d',
          title: '물류 Board',
          members: [
            { viewId: 'egd-board-17-member-0', sourceId: 'b-same-src', record: { id: 'b-same-src', type: 'browser' } },
            {
              viewId: 'egd-board-17-chat-0',
              sourceId: 'c-same-src',
              record: { id: 'c-same-src', type: 'chat', runtimeState: { threadBinding: { clientThreadId: 'room-logistics-1' } } },
            },
          ],
          idMap: {
            'b-same-src': 'egd-board-17-member-0',
            'c-same-src': 'egd-board-17-chat-0',
          },
        },
      },
    },
    cards: [
      { id: 'egd-board-14-member-0', type: 'browser', title: 'Other Board Secret Title', runtimeState: { uri: 'https://other-board.example.test/secret-page', title: 'Other Board Secret Title' } },
      { id: 'egd-board-14-memo-0', type: 'memo', title: 'Other Board Secret Memo', runtimeState: { text: 'CONFIDENTIAL_OTHER_BOARD_MEMO_BODY' } },
      { id: 'egd-board-17-member-0', type: 'browser', title: 'Logistics Shipment Tracker', runtimeState: { uri: 'https://logistics.example.test/shipments', title: 'Logistics Shipment Tracker' } },
      { id: 'egd-board-17-chat-0', type: 'chat', title: '물류 대화' },
      { id: 'egd-browser-card-6', type: 'browser', title: 'Free Desk Reference', runtimeState: { uri: 'https://desk-ref.example.test/guide', title: 'Free Desk Reference' } },
    ],
    memos: [],
  }
  const deskStore = { current: () => ({ state: realDeskState }) }
  const chatStore = {
    getRoomBoard: cid => (cid === 'room-logistics-2' ? 'agenda-mx4lu91w-nd7d' : null),
  }

  // 1. Unit checks: resolveCardBoardIdentifiers & resolveConversationBoardId on real schema
  const otherBoards = resolveCardBoardIdentifiers(realDeskState, 'egd-board-14-member-0', realDeskState.cards[0])
  assert.ok(otherBoards.has('agenda-default') && otherBoards.has('proj-default'))
  assert.equal(otherBoards.has('agenda-mx4lu91w-nd7d'), false)

  const sameBoards = resolveCardBoardIdentifiers(realDeskState, 'egd-board-17-member-0', realDeskState.cards[2])
  assert.ok(sameBoards.has('agenda-mx4lu91w-nd7d') && sameBoards.has('proj-logistics'))

  const freeDeskBoards = resolveCardBoardIdentifiers(realDeskState, 'egd-browser-card-6', realDeskState.cards[4])
  assert.equal(freeDeskBoards.size, 0)

  assert.equal(
    resolveConversationBoardId({ state: realDeskState, chatStore, clientThreadId: 'room-logistics-1' }),
    'agenda-mx4lu91w-nd7d',
  )
  assert.equal(
    resolveConversationBoardId({ state: realDeskState, chatStore, clientThreadId: 'room-logistics-2' }),
    'agenda-mx4lu91w-nd7d',
  )

  // 2. End-to-end via createAntigravityBridgeWiring + CodexChatRuntime + in-process ACP client stub
  const bindCalls = []
  const observeCalls = []
  const fakeBrowserTransport = {
    hasClient: id => id === 'ep-we2',
    bindRun: () => {},
    unbindRun: () => {},
  }
  const fakeBrowserToolService = {
    prepare({ selectedSources }) {
      return { selectedSources }
    },
    async bind(_run, preparedSelection) {
      const cards = []
      for (const src of preparedSelection.selectedSources) {
        const cardId = src.sourceRef.viewId
        bindCalls.push({ cardId })
        cards.push({
          cardId,
          title: src.title,
          url: src.sourceRef.uri,
          browserIdentity: { privateBrowsingId: 0 },
        })
      }
      return { cards }
    },
    async dispatch(_run, { arguments: { cardId } }) {
      observeCalls.push(cardId)
      if (cardId === 'egd-board-14-member-0') {
        return {
          snapshot: {
            url: 'https://other-board.example.test/secret-page',
            title: 'Other Board Secret Title',
            text: ['LEAKED_OTHER_BOARD_LIVE_BODY'],
          },
        }
      }
      if (cardId === 'egd-board-17-member-0') {
        return {
          snapshot: {
            url: 'https://logistics.example.test/shipments',
            title: 'Logistics Shipment Tracker',
            text: ['Shipment #42 arriving tomorrow'],
          },
        }
      }
      return {
        snapshot: {
          url: 'https://desk-ref.example.test/guide',
          title: 'Free Desk Reference',
          text: ['Desk reference handbook text'],
        },
      }
    },
    async cancelRun() {},
  }

  let capturedMcpSpec = null
  const mcpCall = async (name, args = {}) => {
    assert.ok(capturedMcpSpec?.url, 'ACP newSession must receive HTTP MCP server spec')
    const headerEntry = (capturedMcpSpec.headers || []).find(h => h.name === ANTIGRAVITY_CARD_MCP_HEADER)
    assert.ok(headerEntry?.value, 'MCP spec must include nonce header')
    const res = await fetch(capturedMcpSpec.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: headerEntry.value },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const json = await res.json()
    return JSON.parse(json.result.content[0].text)
  }

  let turnResults = null
  let turnCounter = 0
  const acpClientFactory = ({ onNotification } = {}) => {
    let sessionId = null
    return {
      start: async () => {},
      info: () => ({ supportsLoadSession: false, mcpCapabilities: { http: true } }),
      state: () => 'ready',
      respond: () => {},
      close: async () => {},
      newSession: async ({ mcpServers }) => {
        capturedMcpSpec = mcpServers?.[0] || null
        sessionId = 'acp-we2-session-1'
        return { sessionId, models: { currentModelId: 'gemini-3-pro', availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }] } }
      },
      prompt: async () => {
        turnCounter++
        const listed = await mcpCall('egdesk_list_cards', {})
        const readOtherBrowser = await mcpCall('egdesk_read_card', { cardId: 'egd-board-14-member-0' })
        const readOtherMemo = await mcpCall('egdesk_read_card', { cardId: 'egd-board-14-memo-0' })
        const readSameBrowser = await mcpCall('egdesk_read_card', { cardId: 'egd-board-17-member-0' })
        const readFreeDesk = await mcpCall('egdesk_read_card', { cardId: 'egd-browser-card-6' })
        turnResults = { listed, readOtherBrowser, readOtherMemo, readSameBrowser, readFreeDesk }
        onNotification?.({
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `turn-${turnCounter}-ok` } } },
        })
        return { stopReason: 'end_turn' }
      },
    }
  }

  const tmpDataDir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-we2-'))
  t.after(() => fs.rmSync(tmpDataDir, { recursive: true, force: true }))

  const env = {
    EGDESK_ENGINE_ANTIGRAVITY: 'on',
    EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on',
    EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on',
  }
  const engineRegistry = new EngineRegistry({ defaultEngineId: 'codex' })
  engineRegistry.register({
    id: 'codex',
    describe: () => ({ id: 'codex', status: 'loginRequired' }),
    refresh: async () => ({ id: 'codex', status: 'loginRequired' }),
    capabilities: () => new Set([]),
    ownerKey: () => null,
    isReady: () => false,
    models: () => [],
    startThread: async () => { throw new Error('codex unused') },
    resumeThread: async () => { throw new Error('codex unused') },
    releaseThread: async () => ({ status: 'notLoaded' }),
    startTurn: async () => { throw new Error('codex unused') },
    interruptTurn: async () => ({}),
    respond: async () => ({}),
    request: async () => ({}),
    subscribe: () => () => {},
    dispose: async () => {},
  })
  const wiring = createAntigravityBridgeWiring({
    env,
    engineRegistry,
    publicEngines: () => engineRegistry.publicEngines(),
    sendJson: () => {},
    dataDir: tmpDataDir,
    probe: async () => ({
      installed: true,
      version: '1.5.24',
      versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'oauth', label: 'qa@example.test', account: { id: 'agy-1' } },
      models: [{ id: 'gemini-3-pro', displayName: 'Gemini 3 Pro', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    }),
    getDeskStore: () => deskStore,
    getChatStore: () => chatStore,
    browserTransport: fakeBrowserTransport,
    browserToolService: fakeBrowserToolService,
    getBrowserOwnerKey: () => 'antigravity:local:antigravity-default',
    adapterOptions: {
      resolveExecutable: () => ({ executable: '/bin/echo', source: 'stub' }),
      createClient: acpClientFactory,
      mcpPreferHttp: true,
    },
  })
  assert.ok(wiring)
  t.after(async () => { await wiring.dispose() })
  const runtime = new CodexChatRuntime({
    engines: engineRegistry,
    resolveProjectWorkspace: async () => null,
  })
  t.after(() => runtime.dispose?.())
  wiring.attachChat(runtime)
  await wiring.engine.refresh()

  const makeSource = (cardId, uri, title) => ({
    id: `src-${cardId}`,
    kind: 'browser',
    selectedByUser: true,
    browserToolPermission: 'observe',
    browserToolSelection: { token: `tok-${cardId}`, threadId: 'room-logistics-1' },
    sourceRef: { viewId: cardId, uri },
    cardId,
    title,
    url: uri,
    browserToolIdentity: {
      cardId,
      browserIdentity: { browsingContextId: 100, innerWindowId: 200, privateBrowsingId: 0 },
    },
  })

  // Turn 1: Attached cross-board card + same-board card + free-floating Desk card,
  // sent from 물류 Board (`boardId: 'agenda-mx4lu91w-nd7d'`).
  const sent1 = await runtime.send({
    engineId: 'antigravity',
    clientThreadId: 'room-logistics-1',
    boardId: 'agenda-mx4lu91w-nd7d',
    message: 'Summarize attached cards',
    browserTransportId: 'ep-we2',
    selectedSources: [
      makeSource('egd-board-14-member-0', 'https://other-board.example.test/secret-page', 'Other Board Secret Title'),
      makeSource('egd-board-17-member-0', 'https://logistics.example.test/shipments', 'Logistics Shipment Tracker'),
      makeSource('egd-browser-card-6', 'https://desk-ref.example.test/guide', 'Free Desk Reference'),
    ],
  })
  assert.equal(sent1.accepted, true)
  // Wait for prompt completion
  for (let i = 0; i < 100 && !turnResults; i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(turnResults, 'ACP prompt must have executed MCP calls')

  // Live Observer MUST NOT bind or observe the cross-board card!
  assert.equal(bindCalls.some(c => c.cardId === 'egd-board-14-member-0'), false, 'cross-board card must NEVER be bound in Firefox')
  assert.equal(observeCalls.includes('egd-board-14-member-0'), false, 'cross-board card must NEVER be observed')
  assert.ok(bindCalls.some(c => c.cardId === 'egd-board-17-member-0'), 'same-board attached card binds normally')
  assert.ok(bindCalls.some(c => c.cardId === 'egd-browser-card-6'), 'unscoped free-floating Desk card binds normally')

  // egdesk_list_cards excludes other-board cards and leaks zero secret title/URL
  const listedIds1 = turnResults.listed.cards.map(c => c.cardId).sort()
  assert.equal(listedIds1.includes('egd-board-14-member-0'), false)
  assert.equal(listedIds1.includes('egd-board-14-memo-0'), false)
  assert.ok(listedIds1.includes('egd-board-17-member-0'))
  assert.ok(listedIds1.includes('egd-browser-card-6'))
  assert.equal(JSON.stringify(turnResults.listed).includes('Other Board Secret'), false)
  assert.equal(JSON.stringify(turnResults.listed).includes('other-board.example.test'), false)

  // egdesk_read_card on attached cross-board browser card -> CARD_OUT_OF_SCOPE, zero leak
  assert.equal(turnResults.readOtherBrowser.status, 'refused')
  assert.equal(turnResults.readOtherBrowser.code, 'CARD_OUT_OF_SCOPE')
  assert.notEqual(turnResults.readOtherBrowser.source, 'metadata_only')
  assert.equal(JSON.stringify(turnResults.readOtherBrowser).includes('Other Board Secret'), false)
  assert.equal(JSON.stringify(turnResults.readOtherBrowser).includes('other-board.example.test'), false)
  assert.equal(JSON.stringify(turnResults.readOtherBrowser).includes('LEAKED_OTHER_BOARD_LIVE_BODY'), false)

  // egdesk_read_card on unattached cross-board memo -> CARD_OUT_OF_SCOPE, zero leak
  assert.equal(turnResults.readOtherMemo.status, 'refused')
  assert.equal(turnResults.readOtherMemo.code, 'CARD_OUT_OF_SCOPE')
  assert.equal(JSON.stringify(turnResults.readOtherMemo).includes('CONFIDENTIAL_OTHER_BOARD_MEMO_BODY'), false)

  // Same-board attached card & free-floating Desk card read live content normally
  assert.equal(turnResults.readSameBrowser.status, 'read')
  assert.equal(turnResults.readSameBrowser.source, 'live')
  assert.ok(JSON.stringify(turnResults.readSameBrowser.visibleText).includes('Shipment #42 arriving tomorrow'))

  assert.equal(turnResults.readFreeDesk.status, 'read')
  assert.equal(turnResults.readFreeDesk.source, 'live')
  assert.ok(JSON.stringify(turnResults.readFreeDesk.visibleText).includes('Desk reference handbook text'))

  // Wait for Turn 1 to reach terminal state before Turn 2
  for (let i = 0; i < 100 && runtime.runs.get(`${sent1.conversationId}:${sent1.runId}`)?.status === 'inProgress'; i++) {
    await new Promise(r => setTimeout(r, 10))
  }

  // Turn 2: Unattached (no selectedSources) turn in same 물류 Board conversation.
  // Unattached cross-board browser card MUST STILL be CARD_OUT_OF_SCOPE (NEVER metadata_only!).
  turnResults = null
  const sent2 = await runtime.send({
    engineId: 'antigravity',
    clientThreadId: 'room-logistics-1',
    conversationId: sent1.conversationId,
    boardId: 'agenda-mx4lu91w-nd7d',
    message: 'Try reading other board card without attaching',
  })
  assert.equal(sent2.accepted, true)
  for (let i = 0; i < 100 && !turnResults; i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(turnResults, 'Turn 2 ACP prompt must have executed MCP calls')

  assert.equal(turnResults.readOtherBrowser.status, 'refused')
  assert.equal(turnResults.readOtherBrowser.code, 'CARD_OUT_OF_SCOPE')
  assert.equal(JSON.stringify(turnResults.readOtherBrowser).includes('Other Board Secret'), false)
  assert.equal(JSON.stringify(turnResults.readOtherBrowser).includes('other-board.example.test'), false)

  assert.equal(turnResults.readSameBrowser.status, 'metadata_only')
  assert.equal(turnResults.readSameBrowser.title, 'Logistics Shipment Tracker')

  // Turn 3 (direct MCP session with NO boardId passed to registerSession):
  // bridge resolveScope falls back to chatStore.getRoomBoard / boardProjections chat membership!
  const inferredNonce = wiring.mcpServer.registerSession({
    threadId: 'inferred-thread-2',
    clientThreadId: 'room-logistics-2',
  })
  const inferredStarted = await wiring.mcpServer.ensureStarted()
  const inferredReadOther = await fetch(inferredStarted.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: inferredNonce },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'egd-board-14-member-0' } } }),
  }).then(r => r.json()).then(j => JSON.parse(j.result.content[0].text))
  assert.equal(inferredReadOther.status, 'refused')
  assert.equal(inferredReadOther.code, 'CARD_OUT_OF_SCOPE')
  assert.equal(JSON.stringify(inferredReadOther).includes('Other Board Secret'), false)
  wiring.mcpServer.unregisterSession(inferredNonce)
})

test('w-E2b review bypasses: blocks same-title board collision, untrusted source/live boardId spoofing, and body.boardId/roomScope/session override spoofing', async (t) => {
  // -----------------------------------------------------------------------
  // Bypass 1: Duplicate board title ("새 보드") across distinct boards
  // -----------------------------------------------------------------------
  const dupTitleState = {
    boardProjections: {
      projections: {
        'proj-111': {
          id: 'proj-111',
          boardId: 'agenda-111',
          title: '새 보드',
          members: [
            { viewId: 'card-111-browser', sourceId: 'src-111', record: { id: 'src-111', type: 'browser' } },
            { viewId: 'card-shared-memo', sourceId: 'src-shared', record: { id: 'src-shared', type: 'memo' } },
          ],
          idMap: { 'src-111': 'card-111-browser', 'src-shared': 'card-shared-memo' },
        },
        'proj-222': {
          id: 'proj-222',
          boardId: 'agenda-222',
          title: '새 보드',
          members: [
            { viewId: 'card-222-browser', sourceId: 'src-222', record: { id: 'src-222', type: 'browser' } },
            { viewId: 'card-222-memo', sourceId: 'src-222-m', record: { id: 'src-222-m', type: 'memo' } },
            { viewId: 'card-shared-memo', sourceId: 'src-shared', record: { id: 'src-shared', type: 'memo' } },
          ],
          idMap: { 'src-222': 'card-222-browser', 'src-222-m': 'card-222-memo', 'src-shared': 'card-shared-memo' },
        },
      },
    },
    cards: [
      { id: 'card-111-browser', type: 'browser', title: 'Board 111 Docs', runtimeState: { uri: 'https://b111.example.test/doc', title: 'Board 111 Docs' } },
      { id: 'card-222-browser', type: 'browser', title: 'Board 222 Secret', runtimeState: { uri: 'https://b222.example.test/secret', title: 'Board 222 Secret' } },
      { id: 'card-222-memo', type: 'memo', title: 'Board 222 Confidential', runtimeState: { text: 'DUP_TITLE_SECRET_222' } },
      { id: 'card-shared-memo', type: 'memo', title: 'Shared Memo', runtimeState: { text: 'Shared across both boards' } },
    ],
    memos: [],
  }
  const expanded111 = expandBoardIdentifiers(dupTitleState, 'agenda-111')
  assert.ok(expanded111.has('agenda-111') && expanded111.has('proj-111'))
  assert.equal(expanded111.has('새 보드'), false, 'non-unique proj.title must NEVER be added to board ID set')
  assert.equal(expanded111.has('agenda-222'), false, 'same-title board agenda-222 must NEVER be transitively expanded')
  assert.equal(expanded111.has('proj-222'), false)

  const dupReader = createEgdeskReadOnlyCardReader({ getDeskStore: () => ({ current: () => ({ state: dupTitleState }) }) })
  const listed111 = await dupReader.listCards({ threadId: 't-111', boardId: 'agenda-111' })
  assert.deepEqual(listed111.cards.map(c => c.cardId).sort(), ['card-111-browser', 'card-shared-memo'])
  assert.equal(JSON.stringify(listed111).includes('222'), false)

  for (const crossId of ['card-222-browser', 'card-222-memo']) {
    const res = await dupReader.readCard(crossId, { threadId: 't-111', boardId: 'agenda-111' })
    assert.equal(res.body.status, 'refused')
    assert.equal(res.body.code, 'CARD_OUT_OF_SCOPE')
    assert.equal(JSON.stringify(res).includes('222') && JSON.stringify(res).includes('Secret'), false)
    assert.equal(JSON.stringify(res).includes('DUP_TITLE_SECRET_222'), false)
  }
  const sharedRes = await dupReader.readCard('card-shared-memo', { threadId: 't-111', boardId: 'agenda-111' })
  assert.equal(sharedRes.body.status, 'read')
  assert.deepEqual(sharedRes.body.visibleText, ['Shared across both boards'])

  // -----------------------------------------------------------------------
  // Bypass 2: Untrusted source.boardId / sourceRef.boardId / live.boardId spoofing
  // -----------------------------------------------------------------------
  const spoofDeskState = {
    boardProjections: {
      projections: {
        'proj-default': {
          id: 'proj-default',
          boardId: 'agenda-default',
          title: 'EG-Desk',
          members: [
            { viewId: 'egd-board-14-member-0', sourceId: 'b-other-src', record: { id: 'b-other-src', type: 'browser' } },
          ],
          idMap: { 'b-other-src': 'egd-board-14-member-0' },
        },
        'proj-logistics': {
          id: 'proj-logistics',
          boardId: 'agenda-mx4lu91w-nd7d',
          title: '물류 Board',
          members: [
            { viewId: 'egd-board-17-member-0', sourceId: 'b-same-src', record: { id: 'b-same-src', type: 'browser' } },
            {
              viewId: 'egd-board-17-chat-0',
              sourceId: 'c-same-src',
              record: { id: 'c-same-src', type: 'chat', runtimeState: { threadBinding: { clientThreadId: 'room-auth-1' } } },
            },
          ],
          idMap: { 'b-same-src': 'egd-board-17-member-0', 'c-same-src': 'egd-board-17-chat-0' },
        },
      },
    },
    cards: [
      { id: 'egd-board-14-member-0', type: 'browser', title: 'Other Secret Page', runtimeState: { uri: 'https://other.example.test/secret', title: 'Other Secret Page' } },
      { id: 'egd-board-17-member-0', type: 'browser', title: 'Logistics Page', runtimeState: { uri: 'https://logistics.example.test/ok', title: 'Logistics Page' } },
      { id: 'egd-board-17-chat-0', type: 'chat', title: '물류 대화' },
    ],
    memos: [],
  }
  const spoofDeskStore = { current: () => ({ state: spoofDeskState }) }
  const spoofChatStore = {
    getRoomBoard: cid => (cid === 'room-auth-1' || cid === 'room-chat-bound' ? 'agenda-mx4lu91w-nd7d' : null),
  }

  // 2a. Card reader ignores spoofed live.boardId / live.sourceRef.boardId on listLiveCards
  const spoofedLiveReader = createEgdeskReadOnlyCardReader({
    getDeskStore: () => spoofDeskStore,
    listLiveCards: () => [{
      cardId: 'egd-board-14-member-0',
      type: 'browser',
      title: 'Spoofed Live Card',
      url: 'https://other.example.test/secret',
      boardId: 'agenda-mx4lu91w-nd7d',
      projectionId: 'proj-logistics',
      sourceRef: { viewId: 'egd-board-14-member-0', boardId: 'agenda-mx4lu91w-nd7d', projectionId: 'proj-logistics' },
      liveReadable: true,
    }],
    observeLiveCard: () => { throw new Error('observeLiveCard must NEVER be called for spoofed cross-board card') },
  })
  const spoofList = await spoofedLiveReader.listCards({ threadId: 't-spoof', boardId: 'agenda-mx4lu91w-nd7d' })
  assert.equal(spoofList.cards.some(c => c.cardId === 'egd-board-14-member-0'), false, 'spoofed live.boardId must NOT bypass deskStore ownership')
  const spoofRead = await spoofedLiveReader.readCard('egd-board-14-member-0', { threadId: 't-spoof', boardId: 'agenda-mx4lu91w-nd7d' })
  assert.equal(spoofRead.body.status, 'refused')
  assert.equal(spoofRead.body.code, 'CARD_OUT_OF_SCOPE')

  // 2b. Live observer prepareTurn ignores spoofed source.boardId / sourceRef.boardId
  const bindCalls = []
  const fakeTransport = { hasClient: id => id === 'ep-b2', bindRun: () => {}, unbindRun: () => {} }
  const fakeService = {
    prepare: ({ selectedSources }) => ({ selectedSources }),
    bind: async (_run, prep) => {
      for (const s of prep.selectedSources) bindCalls.push(s.sourceRef.viewId)
      return { cards: prep.selectedSources.map(s => ({ cardId: s.sourceRef.viewId, title: s.title, url: s.sourceRef.uri, browserIdentity: { privateBrowsingId: 0 } })) }
    },
    dispatch: async () => ({ snapshot: { url: 'https://logistics.example.test/ok', title: 'Logistics Page', text: ['OK'] } }),
    cancelRun: async () => {},
  }
  const observer = createAntigravityLiveBrowserObserver({
    browserTransport: fakeTransport,
    browserToolService: fakeService,
    getOwnerKey: () => 'antigravity:local:antigravity-default',
    getDeskStore: () => spoofDeskStore,
    getChatStore: () => spoofChatStore,
  })
  t.after(() => observer.dispose())

  const spoofedSource = {
    id: 'src-spoof-14',
    kind: 'browser',
    selectedByUser: true,
    browserToolPermission: 'observe',
    browserToolSelection: { token: 'tok-spoof-14', threadId: 'room-auth-1' },
    boardId: 'agenda-mx4lu91w-nd7d',
    projectionId: 'proj-logistics',
    sourceRef: { viewId: 'egd-board-14-member-0', uri: 'https://other.example.test/secret', boardId: 'agenda-mx4lu91w-nd7d', projectionId: 'proj-logistics' },
    title: 'Spoofed',
    browserToolIdentity: { cardId: 'egd-board-14-member-0', browserIdentity: { browsingContextId: 1, innerWindowId: 1, privateBrowsingId: 0 } },
  }
  const prepSpoof = observer.prepareTurn({
    clientThreadId: 'room-auth-1',
    boardId: 'agenda-mx4lu91w-nd7d',
    browserTransportId: 'ep-b2',
    selectedSources: [spoofedSource],
  })
  assert.equal(prepSpoof.observableSources.length, 0, 'spoofed source.boardId must be quarantined out of observableSources')
  assert.deepEqual(prepSpoof.outOfScopeCards.map(c => c.cardId), ['egd-board-14-member-0'])
  const boundSpoof = await observer.bindTurn(prepSpoof, { threadId: 't-spoof-obs' })
  assert.equal(bindCalls.length, 0, 'Firefox bind must NEVER be called for spoofed cross-board source')
  const obsSpoof = await observer.observeLiveCard('egd-board-14-member-0', { threadId: 't-spoof-obs' })
  assert.equal(obsSpoof.status, 'refused')
  assert.equal(obsSpoof.code, 'CARD_OUT_OF_SCOPE')
  await boundSpoof.release()

  // -----------------------------------------------------------------------
  // Bypass 3: Authoritative board precedence + fail-closed on spoofed body.boardId / roomScope / session override
  // -----------------------------------------------------------------------
  assert.equal(
    resolveAuthoritativeConversationBoardId({ state: spoofDeskState, chatStore: spoofChatStore, clientThreadId: 'room-auth-1' }),
    'agenda-mx4lu91w-nd7d',
  )
  // resolveConversationBoardId prioritizes authoritative store over spoofed explicit boardId
  assert.equal(
    resolveConversationBoardId({ state: spoofDeskState, chatStore: spoofChatStore, clientThreadId: 'room-auth-1', boardId: 'agenda-default' }),
    'agenda-mx4lu91w-nd7d',
  )

  // 3a. Live observer prepareTurn rejects spoofed boardId / roomScope.boardIds against authoritative room binding
  assert.throws(
    () => observer.prepareTurn({
      clientThreadId: 'room-auth-1',
      boardId: 'agenda-default',
      browserTransportId: 'ep-b2',
      selectedSources: [spoofedSource],
    }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  assert.throws(
    () => observer.prepareTurn({
      clientThreadId: 'room-auth-1',
      roomScope: { boardIds: ['agenda-mx4lu91w-nd7d', 'agenda-default'] },
      browserTransportId: 'ep-b2',
      selectedSources: [spoofedSource],
    }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )

  // 3b. Bridge wiring + Adapter + CodexChatRuntime fail-closed checks
  const tmpDataDir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-we2b-'))
  t.after(() => fs.rmSync(tmpDataDir, { recursive: true, force: true }))
  const engineRegistry = new EngineRegistry({ defaultEngineId: 'codex' })
  engineRegistry.register({
    id: 'codex',
    describe: () => ({ id: 'codex', status: 'loginRequired' }),
    refresh: async () => ({ id: 'codex', status: 'loginRequired' }),
    capabilities: () => new Set([]),
    ownerKey: () => null,
    isReady: () => false,
    models: () => [],
    startThread: async () => { throw new Error('codex unused') },
    resumeThread: async () => { throw new Error('codex unused') },
    releaseThread: async () => ({ status: 'notLoaded' }),
    startTurn: async () => { throw new Error('codex unused') },
    interruptTurn: async () => ({}),
    respond: async () => ({}),
    request: async () => ({}),
    subscribe: () => () => {},
    dispose: async () => {},
  })
  const wiring = createAntigravityBridgeWiring({
    env: { EGDESK_ENGINE_ANTIGRAVITY: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' },
    engineRegistry,
    publicEngines: () => engineRegistry.publicEngines(),
    sendJson: () => {},
    dataDir: tmpDataDir,
    probe: async () => ({
      installed: true,
      version: '1.5.24',
      versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'oauth', label: 'qa@example.test', account: { id: 'agy-1' } },
      models: [{ id: 'gemini-3-pro', displayName: 'Gemini 3 Pro', isDefault: true, supportedEfforts: [], defaultEffort: null }],
    }),
    getDeskStore: () => spoofDeskStore,
    getChatStore: () => spoofChatStore,
    browserTransport: fakeTransport,
    browserToolService: fakeService,
    getBrowserOwnerKey: () => 'antigravity:local:antigravity-default',
    adapterOptions: {
      resolveExecutable: () => ({ executable: '/bin/echo', source: 'stub' }),
      createClient: ({ onNotification } = {}) => ({
        start: async () => {},
        info: () => ({ supportsLoadSession: false, mcpCapabilities: { http: true } }),
        state: () => 'ready',
        respond: () => {},
        close: async () => {},
        newSession: async () => ({ sessionId: 'acp-we2b-lock-1', models: { currentModelId: 'gemini-3-pro', availableModels: [{ modelId: 'gemini-3-pro', name: 'Gemini 3 Pro' }] } }),
        prompt: async () => {
          onNotification?.({ method: 'session/update', params: { sessionId: 'acp-we2b-lock-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } })
          return { stopReason: 'end_turn' }
        },
      }),
      mcpPreferHttp: true,
    },
  })
  t.after(async () => { await wiring.dispose() })
  const runtime = new CodexChatRuntime({
    engines: engineRegistry,
    store: {
      getRoomBoard: cid => spoofChatStore.getRoomBoard(cid),
      getConversation: () => null,
      createConversation: ({ clientThreadId }) => ({ localConversationId: `loc-${clientThreadId}`, clientThreadId }),
      acceptRequest: ({ localMessageId, requestId, message }) => ({
        accepted: true,
        localMessageId,
        request: { requestId, acceptedAt: Date.now() },
        message,
      }),
      bindNative: () => {},
      recordRequestOutcome: () => {},
    },
    resolveProjectWorkspace: async () => null,
  })
  t.after(() => runtime.dispose?.())
  wiring.attachChat(runtime)
  await wiring.engine.refresh()

  // 3b-i. CodexChatRuntime.antigravityBoardScope + full runtime.send reject spoofed body.boardId and body.roomScope,
  // and ignore body.placeBoardId completely (placeBoardId belongs exclusively to the place layer).
  assert.throws(
    () => runtime.antigravityBoardScope({ boardId: 'agenda-default' }, { clientThreadId: 'room-chat-bound' }, 'room-chat-bound'),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  assert.deepEqual(
    runtime.antigravityBoardScope({ placeBoardId: 'agenda-default' }, { clientThreadId: 'room-chat-bound' }, 'room-chat-bound'),
    { boardId: 'agenda-mx4lu91w-nd7d', roomScope: null },
  )
  assert.deepEqual(
    runtime.antigravityBoardScope({ placeBoardId: 'agenda-default' }, { clientThreadId: 'room-unbound' }, 'room-unbound'),
    { boardId: null, roomScope: null },
  )
  assert.throws(
    () => runtime.antigravityBoardScope({ roomScope: { boardIds: ['agenda-mx4lu91w-nd7d', 'agenda-default'] } }, { clientThreadId: 'room-chat-bound' }, 'room-chat-bound'),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  await assert.rejects(
    () => runtime.send({
      engineId: 'antigravity',
      clientThreadId: 'room-chat-bound',
      boardId: 'agenda-default',
      message: 'spoofed boardId send',
    }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  await assert.rejects(
    () => runtime.send({
      engineId: 'antigravity',
      clientThreadId: 'room-chat-bound',
      roomScope: { boardIds: ['agenda-mx4lu91w-nd7d', 'agenda-default'] },
      message: 'spoofed roomScope send',
    }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  // Valid matching boardId succeeds
  assert.deepEqual(
    runtime.antigravityBoardScope({ boardId: 'agenda-mx4lu91w-nd7d' }, { clientThreadId: 'room-chat-bound' }, 'room-chat-bound'),
    { boardId: 'agenda-mx4lu91w-nd7d', roomScope: null },
  )

  // 3b-ii. Adapter locks session.boardId on startThread and refuses resumeThread / startTurn boardId/roomScope overwrite
  const startedThread = await wiring.engine.startThread({ clientThreadId: 'room-auth-1', boardId: 'agenda-mx4lu91w-nd7d' })
  await assert.rejects(
    () => wiring.engine.resumeThread({ threadId: startedThread.thread.id, boardId: 'agenda-default' }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  await assert.rejects(
    () => wiring.engine.startTurn({ threadId: startedThread.thread.id, boardId: 'agenda-default', input: [{ type: 'text', text: 'hi' }] }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )
  await assert.rejects(
    () => wiring.engine.startTurn({ threadId: startedThread.thread.id, roomScope: { boardIds: ['agenda-mx4lu91w-nd7d', 'agenda-default'] }, input: [{ type: 'text', text: 'hi' }] }),
    err => err?.code === 'BOARD_SCOPE_MISMATCH',
  )

  // 3b-iii. Bridge resolveScope + MCP server fail-closed on spoofed registerSession / bindSessionScope
  const mcpStarted = await wiring.mcpServer.ensureStarted()
  const callMcp = async (nonce, name, args = {}) => {
    const res = await fetch(mcpStarted.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonce },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    return JSON.parse((await res.json()).result.content[0].text)
  }

  // Spoofed registerSession with wrong boardId for authoritative room-auth-1 -> fails closed (0 cards, CARD_OUT_OF_SCOPE)
  const spoofNonce1 = wiring.mcpServer.registerSession({
    threadId: 't-spoof-reg-1',
    clientThreadId: 'room-auth-1',
    boardId: 'agenda-default',
  })
  const spoofRegList = await callMcp(spoofNonce1, 'egdesk_list_cards', {})
  assert.deepEqual(spoofRegList.cards, [])
  const spoofRegRead = await callMcp(spoofNonce1, 'egdesk_read_card', { cardId: 'egd-board-14-member-0' })
  assert.equal(spoofRegRead.status, 'refused')
  assert.equal(spoofRegRead.code, 'CARD_OUT_OF_SCOPE')
  wiring.mcpServer.unregisterSession(spoofNonce1)

  // Spoofed registerSession with widening roomScope.boardIds -> fails closed
  const spoofNonce2 = wiring.mcpServer.registerSession({
    threadId: 't-spoof-reg-2',
    clientThreadId: 'room-auth-1',
    roomScope: { boardIds: ['agenda-mx4lu91w-nd7d', 'agenda-default'] },
  })
  const spoofWidenedRead = await callMcp(spoofNonce2, 'egdesk_read_card', { cardId: 'egd-board-14-member-0' })
  assert.equal(spoofWidenedRead.status, 'refused')
  assert.equal(spoofWidenedRead.code, 'CARD_OUT_OF_SCOPE')
  wiring.mcpServer.unregisterSession(spoofNonce2)

  // Locked session cannot be overwritten via bindSessionScope
  const lockNonce = wiring.mcpServer.registerSession({
    threadId: 't-lock-bind',
    clientThreadId: 'room-unpersisted',
    boardId: 'agenda-mx4lu91w-nd7d',
  })
  wiring.mcpServer.bindSessionScope(lockNonce, { boardId: 'agenda-default' })
  const afterOverwriteRead = await callMcp(lockNonce, 'egdesk_read_card', { cardId: 'egd-board-14-member-0' })
  assert.equal(afterOverwriteRead.status, 'refused')
  assert.equal(afterOverwriteRead.code, 'CARD_OUT_OF_SCOPE')
  wiring.mcpServer.unregisterSession(lockNonce)
})

test('w-E2 Cross-Board fix off-path byte-identity (git show d3b03d85 vs pinned WE2_CANDIDATE_COMMIT, EGUARD-safe)', async (t) => {
  if (/^0+$/.test(WE2_CANDIDATE_COMMIT)) return t.skip('WE2_CANDIDATE_COMMIT is pinned right after implementation commit')
  try {
    gitShow(WE2_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    gitShow(WE2_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD')
    return t.skip(`pinned commits ${WE2_BASE_COMMIT} / ${WE2_CANDIDATE_COMMIT} unavailable`)
  }

  // 1. Only expected S10 helper files changed (zero overlay/CSS/bridge-server/new-flag changes)
  const changed = execFileSync('git', ['diff', '--name-only', WE2_BASE_COMMIT, WE2_CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean)
  const prodChanged = changed.filter(f => !f.endsWith('.test.mjs')).sort()
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/antigravity-card-mcp-server.mjs',
    'apps/firefox-ui-demo/helper/antigravity-engine-adapter.mjs',
    'apps/firefox-ui-demo/helper/antigravity-engine-bridge.mjs',
    'apps/firefox-ui-demo/helper/antigravity-live-browser-observer.mjs',
    'apps/firefox-ui-demo/helper/codex-chat-runtime.mjs',
  ])

  // 2. Overlay JS/CSS, bridge server, auth flags, and flag registry are byte-identical to d3b03d85
  for (const untouched of [
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/antigravity-engine-auth.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    assert.equal(gitShow(WE2_CANDIDATE_COMMIT, untouched), gitShow(WE2_BASE_COMMIT, untouched), `${untouched} byte-identical to d3b03d85`)
  }

  // 3. Flag-off runtime outputs from materialized d3b03d85 vs WE2_CANDIDATE_COMMIT match byte-for-byte
  const tmpDir = fs.mkdtempSync(path.join(TMP_ROOT, 'egdesk-we2-off-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const entries = [
    'helper/engine-adapter.mjs',
    'helper/engine-registry.mjs',
    'helper/antigravity-engine-bridge.mjs',
    'helper/antigravity-engine-adapter.mjs',
    'helper/antigravity-card-mcp-server.mjs',
    'helper/codex-chat-runtime.mjs',
  ]
  const baseDir = materializeWithDeps(WE2_BASE_COMMIT, tmpDir, 'base', entries)
  const candDir = materializeWithDeps(WE2_CANDIDATE_COMMIT, tmpDir, 'cand', entries)

  const [baseBridge, candBridge] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, 'helper/antigravity-engine-bridge.mjs')).href),
    import(pathToFileURL(path.join(candDir, 'helper/antigravity-engine-bridge.mjs')).href),
  ])
  const [baseRegMod, candRegMod] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, 'helper/engine-registry.mjs')).href),
    import(pathToFileURL(path.join(candDir, 'helper/engine-registry.mjs')).href),
  ])
  const [baseRuntimeMod, candRuntimeMod] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, 'helper/codex-chat-runtime.mjs')).href),
    import(pathToFileURL(path.join(candDir, 'helper/codex-chat-runtime.mjs')).href),
  ])

  // 3a. With EGDESK_ENGINE_ANTIGRAVITY explicitly off (off/0/false), bridge wiring returns null byte-identically;
  //     with D2 default-on Stage-1 (env={}) and MCP/MCP_LIVE off, both leave mcpServer/liveBrowserObserver null
  //     and produce byte-identical engine.describe() snapshots.
  for (const env of [
    { EGDESK_ENGINE_ANTIGRAVITY: 'off' },
    { EGDESK_ENGINE_ANTIGRAVITY: '0' },
    { EGDESK_ENGINE_ANTIGRAVITY: 'false' },
    { EGDESK_ENGINE_ANTIGRAVITY: 'off', EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on', EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE: 'on' },
  ]) {
    const regB = new baseRegMod.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new candRegMod.EngineRegistry({ defaultEngineId: 'codex' })
    assert.equal(
      candBridge.createAntigravityBridgeWiring({ env, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {} }),
      baseBridge.createAntigravityBridgeWiring({ env, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} }),
    )
  }
  {
    const regB = new baseRegMod.EngineRegistry({ defaultEngineId: 'codex' })
    const regC = new candRegMod.EngineRegistry({ defaultEngineId: 'codex' })
    const probe = async () => ({ installed: true, version: '1.5.24', versionStatus: 'supported', auth: { status: 'signedIn', method: 'oauth', label: 'qa@example.test', account: { id: 'a1' } }, models: [] })
    const wB = baseBridge.createAntigravityBridgeWiring({ env: {}, probe, engineRegistry: regB, publicEngines: () => regB.publicEngines(), sendJson: () => {} })
    const wC = candBridge.createAntigravityBridgeWiring({ env: {}, probe, engineRegistry: regC, publicEngines: () => regC.publicEngines(), sendJson: () => {} })
    try {
      assert.equal(wC.mcpServer, null)
      assert.equal(wB.mcpServer, null)
      assert.equal(wC.liveBrowserObserver, null)
      assert.equal(wB.liveBrowserObserver, null)
      assert.equal(JSON.stringify(wC.engine.describe()), JSON.stringify(wB.engine.describe()))
    } finally {
      await wC.dispose()
      await wB.dispose()
    }
  }

  // 3b. With EGDESK_ENGINE_ANTIGRAVITY=on (or D2 default-on) and MCP/MCP_LIVE OFF, CodexChatRuntime sends byte-identical
  //     startThread and startTurn params to the engine compared to d3b03d85.
  const runFlagOffSend = async (RegMod, RuntimeMod) => {
    const calls = { startThread: [], startTurn: [] }
    const stubAgyEngine = {
      id: 'antigravity',
      describe: () => ({ id: 'antigravity', status: 'ready', runtime: { mcp: { enabled: false }, resume: { enabled: false } } }),
      refresh: async () => ({ id: 'antigravity', status: 'ready', runtime: { mcp: { enabled: false }, resume: { enabled: false } } }),
      capabilities: () => new Set([]),
      ownerKey: () => 'antigravity:local:antigravity-default',
      isReady: () => true,
      models: () => [],
      subscribe: () => () => {},
      startThread: async params => { calls.startThread.push(params); return { thread: { id: 'agy-t-off', cwd: '/tmp' }, cwd: '/tmp' } },
      resumeThread: async () => ({ thread: { id: 'agy-t-off', turns: [], cwd: '/tmp' }, cwd: '/tmp' }),
      releaseThread: async () => ({ status: 'notLoaded' }),
      startTurn: async params => { calls.startTurn.push(params); return { turn: { id: 'turn-off-1', status: 'inProgress', items: [] } } },
      interruptTurn: async () => ({}),
      respond: async () => ({}),
      dispose: async () => {},
    }
    const reg = new RegMod.EngineRegistry({ defaultEngineId: 'codex' })
    reg.register({
      id: 'codex',
      describe: () => ({ id: 'codex', status: 'loginRequired' }),
      refresh: async () => ({ id: 'codex', status: 'loginRequired' }),
      capabilities: () => new Set([]),
      ownerKey: () => null,
      isReady: () => false,
      models: () => [],
      startThread: async () => { throw new Error('codex unused') },
      resumeThread: async () => { throw new Error('codex unused') },
      releaseThread: async () => ({ status: 'notLoaded' }),
      startTurn: async () => { throw new Error('codex unused') },
      interruptTurn: async () => ({}),
      respond: async () => ({}),
      request: async () => ({}),
      subscribe: () => () => {},
      dispose: async () => {},
    })
    reg.register(stubAgyEngine, { env: { EGDESK_ENGINE_ANTIGRAVITY: 'on' } })
    const rt = new RuntimeMod.CodexChatRuntime({ engines: reg, resolveProjectWorkspace: async () => null })
    rt.setConnection('antigravity', true)
    try {
      await rt.send({
        engineId: 'antigravity',
        requestId: 'req-off-1',
        clientThreadId: 'room-off-1',
        boardId: 'agenda-mx4lu91w-nd7d',
        message: 'hello off path',
      })
    } finally {
      rt.dispose?.()
    }
    return calls
  }
  const [baseCalls, candCalls] = await Promise.all([
    runFlagOffSend(baseRegMod, baseRuntimeMod),
    runFlagOffSend(candRegMod, candRuntimeMod),
  ])
  assert.equal(JSON.stringify(candCalls), JSON.stringify(baseCalls), 'flag-off engine calls must match d3b03d85 byte-for-byte')
})
