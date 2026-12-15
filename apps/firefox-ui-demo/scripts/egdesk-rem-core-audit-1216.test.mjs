// 임시 이름(승인 대기): Round 2026-12-16 Remaining Core Overlay & Permissions/Decision Audit regressions
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'

import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs'
import * as ChromeA11y from '../overlay/resources/EGDeskCardChromeA11y.sys.mjs'
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs'
import * as ZoomCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs'
import * as BrowserIdentity from '../overlay/resources/EGDeskBrowserIdentity.sys.mjs'
import * as BoardAgents from '../overlay/resources/EGDeskBoardAgents.sys.mjs'
import * as BoardDraw from '../overlay/resources/EGDeskBoardDraw.sys.mjs'

import {
  createClaudePermissionBroker,
  routePermissionRequest,
} from '../helper/claude-engine-permissions.mjs'
import { createBoardPresentationHttpHandler } from '../helper/egdesk-board-presentation-http.mjs'
import {
  DecisionError,
  createDecisionBudget,
  createDecisionClient,
  normalizeDecisionResponse,
} from '../helper/egdesk-decision-client.mjs'
import {
  HEARTBEAT_LIMITS,
  createHeartbeat,
  createHeartbeats,
  createWindowWatch,
} from '../helper/egdesk-heartbeat.mjs'
import { checkDraft, collectTerms } from '../helper/egdesk-draft-check.mjs'
import {
  ClaudeReaderClient,
  claudeReaderCapacityObservation,
} from '../helper/egdesk-claude-reader.mjs'

const sha256 = (s) => createHash('sha256').update(s).digest('hex')

// ============================================================================
// 1. EGDeskCardMinimize.sys.mjs
// ============================================================================
test('CardMinimize (1A): PEM_PRIVATE_KEY_RE & SECRET_ASSIGN_RE linear-time ReDoS immunity', () => {
  const pemProbe = '-----BEGIN' + ' '.repeat(25000) + 'X'
  let t0 = performance.now()
  CardMinimize.resolveMinimizedCardTile({ kind: 'memo', memoText: pemProbe })
  const pemMs = performance.now() - t0
  assert.ok(pemMs < 60, `PEM_PRIVATE_KEY_RE took ${pemMs.toFixed(1)}ms (expected linear <60ms)`)

  const secProbe = 'TOKEN'.repeat(8000) + '! a=1'
  t0 = performance.now()
  CardMinimize.resolveMinimizedCardTile({ kind: 'memo', memoText: secProbe })
  const secMs = performance.now() - t0
  assert.ok(secMs < 40, `SECRET_ASSIGN_RE took ${secMs.toFixed(1)}ms (expected linear <40ms)`)
})

test('CardMinimize (1B): redacts Bearer/sk- tokens and protects malformed file/credential/data URLs', () => {
  const bearerTile = CardMinimize.resolveMinimizedCardTile({
    kind: 'memo',
    memoText: 'Authorization Bearer eyJhbGciOiJIUzI1NiJ9.abcdef1234',
  })
  assert.ok(!bearerTile.title.includes('eyJhbGci'), `Bearer token leaked: ${bearerTile.title}`)

  const skTile = CardMinimize.resolveMinimizedCardTile({
    kind: 'memo',
    memoText: 'Key sk-proj-0123456789abcdef123456',
  })
  assert.ok(!skTile.title.includes('0123456789abcdef'), `sk- token leaked: ${skTile.title}`)

  const multiAssign = CardMinimize.resolveMinimizedCardTile({
    kind: 'memo',
    memoText: 'env=prod, API_KEY=supersecretvalue',
  })
  assert.ok(!multiAssign.title.includes('supersecretvalue'), `secret leaked: ${multiAssign.title}`)

  const badPct = CardMinimize.resolveMinimizedCardTile({
    kind: 'browser',
    url: 'file:///Users/alice/private/100%report.pdf',
  })
  assert.equal(badPct.title, '100%report.pdf')
  assert.ok(!badPct.title.includes('/Users/alice'), `path leaked: ${badPct.title}`)

  const badCreds = CardMinimize.resolveMinimizedCardTile({
    kind: 'browser',
    url: 'http://admin:s3cr3tpass@broken host/page',
  })
  assert.ok(!badCreds.title.includes('s3cr3tpass') && !badCreds.subtitle.includes('s3cr3tpass'))

  const dataUrl = CardMinimize.resolveMinimizedCardTile({
    kind: 'browser',
    url: 'data:text/html,<h1>secret</h1>',
  })
  assert.ok(!dataUrl.title.includes('secret') && !dataUrl.subtitle.includes('secret'))
})

test('CardMinimize (1C): uncollapse clears callbacks and detached favicon error is ignored', () => {
  const makeNode = (tag) => {
    const attrs = new Map()
    const listeners = new Map()
    return {
      tagName: tag.toUpperCase(),
      className: '',
      hidden: false,
      children: [],
      parentNode: null,
      textContent: '',
      get firstChild() { return this.children[0] || null },
      setAttribute(k, v) { attrs.set(k, String(v)) },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null },
      removeAttribute(k) { attrs.delete(k) },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child },
      removeChild(child) {
        const idx = this.children.indexOf(child)
        if (idx >= 0) this.children.splice(idx, 1)
        child.parentNode = null
        return child
      },
      remove() { if (this.parentNode) this.parentNode.removeChild(this) },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, [])
        listeners.get(type).push(fn)
      },
      dispatch(type) { for (const fn of listeners.get(type) || []) fn() },
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null
        for (const c of this.children) {
          if (cls && c.className.split(/\s+/).includes(cls)) return c
          const nested = c.querySelector?.(sel)
          if (nested) return nested
        }
        return null
      },
    }
  }
  const doc = { createElement: makeNode }
  const card = makeNode('div')
  card.kind = 'browser'
  card.url = 'https://example.com'
  card.faviconUrl = 'https://example.com/a.png'
  card.style = { width: '500px', height: '400px' }

  const onExpand = () => {}
  CardMinimize.syncMinimizedCardTileDom(card, doc, { collapsed: true, onExpand })
  const container = card.querySelector('.egd-minimized-tile')
  const iconWrap = container.querySelector('.egd-minimized-tile-icon')
  const firstImg = iconWrap.firstChild
  assert.equal(firstImg.tagName, 'IMG')

  card.faviconUrl = ''
  CardMinimize.syncMinimizedCardTileDom(card, doc, { collapsed: true, onExpand })
  iconWrap.removeChild(iconWrap.firstChild)
  firstImg.dispatch('error')
  assert.equal(iconWrap.children.length, 0, 'detached img error must not mutate iconWrap')

  CardMinimize.syncMinimizedCardTileDom(card, doc, { collapsed: false })
  assert.equal(container._onExpand, null)
  assert.equal(container._onClose, null)
})

// ============================================================================
// 2. EGDeskCardChromeA11y.sys.mjs
// ============================================================================
function makeChromeEl({ classes = [], attrs = {}, dataset = {}, drawn = true, disabled = false, hidden = false } = {}) {
  const attrMap = new Map(Object.entries(attrs))
  const children = []
  const el = {
    classList: { contains: (c) => classes.includes(c) },
    dataset: { ...dataset },
    isConnected: true,
    hidden,
    disabled,
    tabIndex: 0,
    children,
    parentNode: null,
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => { attrMap.set(k, String(v)) },
    hasAttribute: (k) => attrMap.has(k),
    closest: (sel) => {
      if (sel.includes('[hidden]') && el.hidden) return el
      if (sel === '.egd-card-chrome-item' && classes.includes('egd-card-chrome-item')) return el
      if (sel === '.egd-card-chrome-bar' && classes.includes('egd-card-chrome-bar')) return el
      return el.parentNode?.closest?.(sel) || null
    },
    checkVisibility: () => drawn && !el.hidden,
    focus: () => {},
    appendChild(c) { c.parentNode = el; children.push(c); return c },
    contains(target) { return target === el || children.some((c) => c.contains(target)) },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null },
    querySelectorAll(sel) {
      const out = []
      const matches = (node) => {
        if (sel.startsWith('.')) return node.classList.contains(sel.slice(1))
        if (sel === '[data-chrome-action="maximize"]') return node.dataset.chromeAction === 'maximize'
        return false
      }
      const walk = (n) => {
        for (const c of n.children) {
          if (matches(c)) out.push(c)
          walk(c)
        }
      }
      walk(el)
      return out
    },
  }
  return el
}

test('CardChromeA11y (2A): planFocusHandoff restores board-menu and rejects disabled buttons', () => {
  const host = makeChromeEl({ classes: ['host'] })
  const itemA = makeChromeEl({ classes: ['egd-card-chrome-item'], dataset: { cardId: 'card-a' } })
  const barA = makeChromeEl({ classes: ['egd-card-chrome-bar'] })
  const menuA = makeChromeEl({ classes: ['egd-desk-window-board-menu'], drawn: true })
  const disabledMinA = makeChromeEl({ classes: ['egd-card-chrome-btn'], dataset: { chromeAction: 'minimize' }, disabled: true })
  barA.appendChild(menuA)
  barA.appendChild(disabledMinA)
  itemA.appendChild(barA)
  host.appendChild(itemA)
  const doc = { getElementById: () => null }

  const menuPlan = ChromeA11y.planFocusHandoff({ doc, host, cardId: 'card-a', key: 'board-menu', order: ['card-a'] })
  assert.equal(menuPlan?.element, menuA)
  assert.equal(menuPlan?.via, 'same-control')

  const disabledPlan = ChromeA11y.planFocusHandoff({ doc, host, cardId: 'card-a', key: 'minimize', order: ['card-a'] })
  assert.equal(disabledPlan, null)
})

test('CardChromeA11y (2B): neighbor-grip skips hidden/undrawn grips and tolerates missing/non-array order', () => {
  const host = makeChromeEl({ classes: ['host'] })
  const itemB = makeChromeEl({ classes: ['egd-card-chrome-item'], dataset: { cardId: 'card-b' } })
  itemB.appendChild(makeChromeEl({ classes: ['egd-card-chrome-grip'], drawn: false }))
  const itemC = makeChromeEl({ classes: ['egd-card-chrome-item'], dataset: { cardId: 'card-c' } })
  const gripC = makeChromeEl({ classes: ['egd-card-chrome-grip'], drawn: true })
  itemC.appendChild(gripC)
  host.appendChild(itemB)
  host.appendChild(itemC)
  const doc = { getElementById: () => null }

  const plan = ChromeA11y.planFocusHandoff({ doc, host, cardId: 'card-gone', key: 'grip', order: ['card-gone', 'card-b', 'card-c'] })
  assert.equal(plan?.element, gripC)
  assert.equal(plan?.via, 'neighbor-grip')
  assert.equal(ChromeA11y.planFocusHandoff(), null)
  assert.equal(ChromeA11y.planFocusHandoff({ doc, host, cardId: 'card-gone', key: 'grip', order: null }), null)
})

test('CardChromeA11y (2C): destroy() clears retained focusMemory references', () => {
  const host = makeChromeEl({ classes: ['host'] })
  const itemA = makeChromeEl({ classes: ['egd-card-chrome-item'], dataset: { cardId: 'card-a' } })
  const barA = makeChromeEl({ classes: ['egd-card-chrome-bar'] })
  const menuA = makeChromeEl({ classes: ['egd-desk-window-board-menu'], drawn: true })
  barA.appendChild(menuA)
  itemA.appendChild(barA)
  host.appendChild(itemA)
  const layer = makeChromeEl({ classes: ['layer'] })
  const listeners = new Map()
  const mockDoc = {
    activeElement: null, body: {}, documentElement: {}, getElementById: () => null,
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) },
  }
  const api = ChromeA11y.attachCardChromeA11y({ document: mockDoc, host, layer, bindToolbar: () => {} })
  listeners.get('focusin')({ target: menuA })
  assert.equal(api.getState().hasFocusMemory, true)
  api.destroy()
  assert.equal(api.getState().hasFocusMemory, false)
})

// ============================================================================
// 3. EGDeskFirstRun.sys.mjs
// ============================================================================
test('FirstRun (3A): non-empty liveCards prevent forced browser focus launch', () => {
  assert.equal(
    FirstRun.shouldLaunchIntoBrowserFocus({
      lifecycle: { mode: 'desk' }, deskSession: null, legacyStore: null, liveCards: [{ id: 'live-1' }],
    }),
    false,
  )
  assert.equal(
    FirstRun.shouldLaunchIntoBrowserFocus({
      deskSession: { cards: [{ type: 'browser', url: FirstRun.BROWSER_FIRST_DEFAULT_START_URI }] },
      liveCards: [{ id: 'live-1' }, { id: 'live-2' }],
    }),
    false,
  )
})

test('FirstRun (3B): buildFirstDeskRevealPlan ignores null/empty/boolean coords instead of coercing to 0', () => {
  const planNull = FirstRun.buildFirstDeskRevealPlan({ browserCard: { x: null, y: '', width: 800, height: 600 } })
  assert.deepEqual([planNull.browserRect.x, planNull.browserRect.y], [120, 80])
  const planBool = FirstRun.buildFirstDeskRevealPlan({ browserCard: { x: false, y: true, width: 800, height: 600 } })
  assert.deepEqual([planBool.browserRect.x, planBool.browserRect.y], [120, 80])
})

// ============================================================================
// 4. EGDeskZoomTileRailCraft.sys.mjs
// ============================================================================
test('ZoomTileRailCraft (4A): PEM_PRIVATE_KEY_RE & SECRET_ASSIGN_RE linear-time ReDoS immunity', () => {
  const pemProbe = '-----BEGIN' + ' '.repeat(25000) + 'X'
  let t0 = performance.now()
  ZoomCraft.redactSensitiveInlineText(pemProbe)
  const pemMs = performance.now() - t0
  assert.ok(pemMs < 60, `W15 PEM_PRIVATE_KEY_RE took ${pemMs.toFixed(1)}ms`)

  const secProbe = 'TOKEN'.repeat(8000) + '! a=1'
  t0 = performance.now()
  ZoomCraft.redactSensitiveInlineText(secProbe)
  const secMs = performance.now() - t0
  assert.ok(secMs < 40, `W15 SECRET_ASSIGN_RE took ${secMs.toFixed(1)}ms`)
})

test('ZoomTileRailCraft (4B/4C): craftTrimLine(0), maxLines: 0, uppercase display:NONE, and cyclic DOM graph', () => {
  assert.equal(ZoomCraft.craftTrimLine('hello world', 0), '')
  assert.equal(ZoomCraft.craftTrimLine('hello world', -5), '')

  assert.equal(ZoomCraft.compactMemoPreviewLineLimit({ height: 20 }), 0)
  assert.deepEqual(ZoomCraft.sanitizeMemoPreviewLines('첫 줄\n둘째 줄', { maxLines: 0 }).lines, [])

  const cyclic = { children: [] }
  cyclic.children.push({ style: { display: ' NONE ' }, textContent: 'secret text' }, { textContent: 'visible label' }, cyclic)
  assert.equal(ZoomCraft.extractNormalizedElementText(cyclic), 'visible label')
})

// ============================================================================
// 5. EGDeskBrowserIdentity.sys.mjs
// ============================================================================
function makeIdentityHarness() {
  let iconLookups = 0
  const service = {
    getPublicIdentities: () => [
      { userContextId: 1, public: true, name: 'Work', icon: 'briefcase', color: 'blue' },
      { userContextId: 2, public: true, name: 'Personal', icon: 'circle', color: 'green' },
    ],
    getContainerIconURL: (icon) => {
      iconLookups++
      if (typeof icon !== 'string') throw new TypeError('native expects string')
      return icon === 'briefcase' ? 'chrome://icon' : null
    },
    getContainerColorCode: (color) => (color === 'blue' ? '#00f' : null),
    create: () => { throw new Error('native create boom') },
  }
  const services = {
    prefs: { getBoolPref: () => true },
    scriptSecurityManager: {
      createNullPrincipal: () => ({ isNullPrincipal: true, isSystemPrincipal: false }),
      getSystemPrincipal: () => ({ isSystemPrincipal: true }),
    },
    io: { newURI: (url) => ({ spec: url }) },
  }
  const original = {
    isConnected: true,
    browsingContext: { originAttributes: { userContextId: 1, privateBrowsingId: 0 } },
    currentURI: { spec: 'https://example.com/' },
    getAttribute: (k) => (k === 'usercontextid' ? '1' : null),
  }
  const state = { warnCount: 0, get iconLookups() { return iconLookups } }
  const lifecycle = {
    snapshot: () => ({ cardId: 'c1', browser: original, userContextId: 1, frame: { x: 0, y: 0, width: 400, height: 300 }, revision: 1 }),
    inspectForm: async () => 'clean',
    createCandidate: async () => null,
    mountCandidate: async () => {},
    watchCandidate: () => ({ ready: Promise.resolve(true), dispose() {} }),
    replaceInner: () => true,
    restoreInner: () => true,
    discardCandidate: async () => true,
    retireOriginal: async () => true,
    warnEnteredForm: async () => { state.warnCount++ },
  }
  const adapter = BrowserIdentity.createBrowserIdentityAdapter({ identityService: service, services, lifecycle })
  return { adapter, lifecycle, original, state }
}

test('BrowserIdentity (5A): createContainer validates string icon/color before native lookup and catches native create throw', () => {
  const { adapter, state } = makeIdentityHarness()
  const badIcon = adapter.createContainer({ name: 'Test', icon: { bad: 1 }, color: 'blue', explicitUserRequest: true })
  assert.equal(badIcon.status, 'invalid-container')
  assert.equal(state.iconLookups, 0)

  const throwCreate = adapter.createContainer({ name: 'Test', icon: 'briefcase', color: 'blue', explicitUserRequest: true })
  assert.equal(throwCreate.status, 'unverified')
})

test('BrowserIdentity (5B/5C): cancelled inspectForm skips warnEnteredForm; rejecting initial inspectForm fails closed', async () => {
  const { adapter, lifecycle, original, state } = makeIdentityHarness()
  let inspectResolve
  lifecycle.inspectForm = () => new Promise((r) => { inspectResolve = r })
  const ac = new AbortController()
  const switching = adapter.switchCardContext({
    cardId: 'c1', expectedBrowser: original, expectedRevision: 1,
    targetUserContextId: 2, explicitUserRequest: true, signal: ac.signal,
  })
  ac.abort()
  inspectResolve('entered')
  const res = await switching
  assert.equal(res.status, 'cancelled')
  assert.equal(state.warnCount, 0)

  lifecycle.inspectForm = async () => { throw new Error('ipc crashed') }
  const failed = await adapter.switchCardContext({
    cardId: 'c1', expectedBrowser: original, expectedRevision: 1,
    targetUserContextId: 2, explicitUserRequest: true,
  })
  assert.deepEqual(failed, { status: 'blocked', reason: 'form-inspection-unavailable' })
})

// ============================================================================
// 6. EGDeskBoardAgents.sys.mjs
// ============================================================================
test('BoardAgents (6A): resolveBoardLeadAgent falls back to board.agenda when board.source is non-agenda metadata', () => {
  assert.deepEqual(
    BoardAgents.resolveBoardLeadAgent({ id: 'b-1', source: 'bridge', agenda: { agents: [{ profileId: 'a1', scope: 'down' }] } }),
    { profileId: 'a1', scope: 'down' },
  )
  assert.deepEqual(
    BoardAgents.resolveBoardLeadAgent({ id: 'b-2', source: { origin: 'store' }, agenda: { agents: [{ profileId: 'a2', scope: 'tree' }] } }),
    { profileId: 'a2', scope: 'tree' },
  )
  assert.deepEqual(
    BoardAgents.resolveBoardLeadAgent({ source: { agenda: { agents: [{ profileId: 'a3', scope: 'up' }] } } }),
    { profileId: 'a3', scope: 'up' },
  )
})

// ============================================================================
// 8. EGDeskBoardDraw.sys.mjs
// ============================================================================
test('BoardDraw (8A/8B/8C): rejects negative rects, handles NaN minSize/maxChars, and preserves emoji surrogate pairs', () => {
  assert.equal(BoardDraw.rectContains({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 10, width: -50, height: -50 }), false)
  assert.equal(BoardDraw.drawnRegionRect({ x: 0, y: 0, width: -50, height: 100 }), null)
  assert.deepEqual(
    BoardDraw.drawRect({ x: 0, y: 0 }, { x: 100, y: 100 }, { minSize: Number.NaN }),
    { x: 0, y: 0, width: 100, height: 100 },
  )
  const emojiText = BoardDraw.boardPathText(['🚀'.repeat(20)], { maxChars: 10 })
  assert.ok(!/[\uD800-\uDFFF]/.test(emojiText.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')))
  assert.ok(emojiText.length <= 10)
  assert.equal(BoardDraw.boardPathText(['A사', '전산'], { maxChars: Number.NaN }), 'A사 › 전산')
})

// ============================================================================
// 9. claude-engine-permissions.mjs
// ============================================================================
const BASH_WITH_RULE = {
  type: 'control_request',
  request_id: 'req-1',
  request: {
    subtype: 'can_use_tool',
    tool_name: 'Bash',
    tool_use_id: 'toolu_1',
    input: { command: 'npm test' },
    permission_suggestions: [{
      type: 'addRules',
      behavior: 'allow',
      rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }],
    }],
  },
}

test('ClaudePermissions (9A): default broker (offerSessionGrant: false) denies forged acceptForSession', () => {
  const broker = createClaudePermissionBroker({ threadId: 'thread-perm-1' })
  const req = broker.request(BASH_WITH_RULE, { turnId: 'turn-1' })
  assert.deepEqual(req.serverRequest.params.availableDecisions, ['accept', 'decline', 'cancel'])
  const forged = broker.respond(req.serverRequest.id, { decision: 'acceptForSession' })
  assert.equal(forged.write.response.response.behavior, 'deny')
  assert.equal(forged.write.response.response.updatedPermissions, undefined)
})

test('ClaudePermissions (9B/9C/9D): resists raw kind spoofing, missing requestId, colliding rpcId, and sparse addDirectories', () => {
  const broker = createClaudePermissionBroker({ threadId: 'thread-perm-2' })
  const spoofedRes = broker.request({ ...BASH_WITH_RULE, request_id: 'req-spoof', kind: 'ignoredKind' }, { turnId: 't1' })
  assert.ok(spoofedRes.serverRequest)
  assert.deepEqual(broker.request({ kind: 'canUseTool', requestId: '', request: BASH_WITH_RULE.request }), {})
  assert.deepEqual(broker.request({ kind: 'hookCallback', requestId: '', subtype: 'hook_callback' }), {})

  const colliding = createClaudePermissionBroker({ threadId: 'thread-perm-3', nextRpcId: () => 'dup-rpc' })
  colliding.request({ ...BASH_WITH_RULE, request_id: 'r-first' }, { turnId: 't1' })
  const second = colliding.request({ ...BASH_WITH_RULE, request_id: 'r-second' }, { turnId: 't1' })
  assert.equal(second.write.response.response.behavior, 'deny')
  assert.equal(colliding.size(), 1)
  assert.equal(colliding.respond('dup-rpc', { decision: 'accept' }).write.response.request_id, 'r-first')

  const sparseDirs = []
  sparseDirs[1] = '/work'
  const routedSparse = routePermissionRequest({
    tool_name: 'Edit', tool_use_id: 'toolu_sparse', input: { file_path: '/work/a.js' },
    permission_suggestions: [{ type: 'addDirectories', directories: sparseDirs }],
  }, { threadId: 'thread-perm-4', rpcId: 'rpc-s' })
  assert.equal(routedSparse.pending.suggestions, null)
})

// ============================================================================
// 10. egdesk-board-presentation-http.mjs
// ============================================================================
const TEST_PORT = 39999
async function invokeBoardHttp(handler, method, pathname, bodyObj, resOverrides = {}) {
  const raw = bodyObj === undefined ? '' : JSON.stringify(bodyObj)
  const req = new EventEmitter()
  req.method = method
  req.url = pathname
  req.headers = { host: `127.0.0.1:${TEST_PORT}`, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(raw)) }
  req.socket = { remoteAddress: '127.0.0.1' }
  req[Symbol.asyncIterator] = async function* () { if (raw) yield Buffer.from(raw) }
  req.iterator = () => req[Symbol.asyncIterator]()
  req.resume = () => {}

  const res = new EventEmitter()
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.statusCode = 0
  res.headers = {}
  res.setHeader = (k, v) => {
    if (res.headersSent || res.writableEnded) {
      const err = new Error('Cannot set headers after they are sent')
      err.code = 'ERR_HTTP_HEADERS_SENT'
      throw err
    }
    res.headers[k.toLowerCase()] = v
  }
  res.writeHead = (code) => {
    if (res.headersSent) throw new Error('ERR_HTTP_HEADERS_SENT')
    res.statusCode = code
    res.headersSent = true
  }
  res.end = (chunk) => {
    res.body = chunk ? JSON.parse(String(chunk)) : null
    res.writableEnded = true
  }
  Object.assign(res, resOverrides)
  await handler(req, res, new URL(`http://127.0.0.1:${TEST_PORT}${pathname}`))
  return res
}

test('BoardPresentationHttp (10A): concurrent observe deduplicates across claimed.idle()', async () => {
  const credentials = { getApiKey: () => 'sk-test-key', savedAt: () => 1 }
  const budget = { canSpend: () => true, record: () => {} }
  let releaseJudge, unblockJudge
  const judgeStarted = new Promise((r) => { releaseJudge = r })
  const judgeGate = new Promise((r) => { unblockJudge = r })
  let fetchCount = 0
  const handler = createBoardPresentationHttpHandler({
    credentials, getMode: () => 'on', budget, port: TEST_PORT,
    fetchImpl: async () => {
      if (++fetchCount === 1) { releaseJudge(); await judgeGate }
      return Response.json({ answers: [] })
    },
    briefing: {
      order: 'skeleton', prefill: 'on',
      runFor: () => ({ conversationId: 'conv-2', runId: 'run-2', answerId: 'ans-2', status: 'completed' }),
      materialsFor: () => [{ id: 'm1', kind: 'document', title: 'Doc', text: 'Alpha beta' }],
      engineFor: () => async () => null,
      propose: async () => ({ id: 'b2', steps: [] }),
    },
  })
  const pfP = handler.prefill({ run: { conversationId: 'conv-2', runId: 'run-2', answerId: 'ans-2' }, request: 'Summarize' })
  await judgeStarted
  const payload = { flow: 'on', conversationId: 'conv-2', runId: 'run-2', currentAnswerId: 'ans-2', report: 'Final answer.' }
  const p1 = invokeBoardHttp(handler, 'POST', '/decision/briefing-observe', payload)
  const p2 = invokeBoardHttp(handler, 'POST', '/decision/briefing-observe', payload)
  unblockJudge()
  const [r1, r2] = await Promise.all([p1, p2, pfP])
  assert.deepEqual([r1.body.status, r2.body.status].sort(), ['observed', 'skipped'])
  assert.equal((r1.body.status === 'skipped' ? r1.body : r2.body).reason, 'already')
})

test('BoardPresentationHttp (10B/10C): ended non-POST does not throw ERR_HTTP_HEADERS_SENT; prefill setup throw finishes judges', async () => {
  const credentials = { getApiKey: () => 'sk-test-key', savedAt: () => 1 }
  const budget = { canSpend: () => true, record: () => {} }
  const runObj = { conversationId: 'conv-1', runId: 'run-1', answerId: 'ans-1', status: 'completed' }
  const handler = createBoardPresentationHttpHandler({
    credentials, getMode: () => 'on', budget, port: TEST_PORT,
    fetchImpl: async () => Response.json({ answers: [] }),
    briefing: {
      order: 'skeleton', prefill: 'on',
      runFor: () => runObj,
      materialsFor: () => [{ id: 'm1', text: 'material' }],
      engineFor: () => async () => null,
      propose: async () => ({ id: 'b1', steps: [] }),
    },
  })
  await assert.doesNotReject(() => invokeBoardHttp(handler, 'GET', '/decision/board-presentation/prepare', undefined, { headersSent: true }))
  await assert.doesNotReject(() => invokeBoardHttp(handler, 'GET', '/decision/briefing-observe', undefined, { headersSent: true }))

  const badViewport = {}
  Object.defineProperty(badViewport, 'x', { get() { throw new Error('bad viewport getter') } })
  assert.deepEqual(await handler.prefill({ run: runObj, request: 'Summarize', viewport: badViewport }), { status: 'skipped', reason: 'unavailable' })

  const obsRace = await Promise.race([
    invokeBoardHttp(handler, 'POST', '/decision/briefing-observe', {
      flow: 'on', conversationId: 'conv-1', runId: 'run-1', currentAnswerId: 'ans-1', report: 'Done report.',
    }).then((r) => ({ done: true, body: r.body })),
    new Promise((resolve) => { const t = setTimeout(() => resolve({ done: false }), 250); t.unref?.() }),
  ])
  assert.equal(obsRace.done, true)
  assert.equal(obsRace.body.status, 'observed')
})

// ============================================================================
// 11. egdesk-decision-client.mjs
// ============================================================================
test('DecisionClient (11A): choiceKey handles object with broken toString/valueOf without TypeError', () => {
  const qChoice = { type: 'choice', name: 'pick', instructions: 'Pick one', choices: [{ value: 'a' }, { value: 'b' }] }
  const malformedObj = JSON.parse('{"answers":[{"type":"choice","name":"pick","choice":{"toString":"x","valueOf":"y"},"confidence":0.9,"probabilities":[{"value":{"toString":"x","valueOf":"y"},"probability":0.9}]}]}')
  assert.deepEqual(normalizeDecisionResponse(malformedObj, [qChoice]).answers.pick, { type: 'invalid', reason: 'choice' })
})

test('DecisionClient (11B): legacy text-only response.text() honors timeoutMs', async () => {
  const qPred = { type: 'predicate', name: 'ok', instructions: 'Is ok?' }
  const client = createDecisionClient({
    getApiKey: () => 'sk-test',
    fetchImpl: async () => ({
      ok: true, status: 200,
      text: () => new Promise((resolve) => {
        const t = setTimeout(() => resolve(JSON.stringify({ answers: [{ type: 'predicate', name: 'ok', probability: 0.9 }] })), 120)
        t.unref?.()
      }),
    }),
  })
  await assert.rejects(
    client.decide({ input: 'x', questions: [qPred], timeoutMs: 15 }),
    (err) => err instanceof DecisionError && err.code === 'timeout',
  )
})

test('DecisionClient (11C/11D): NaN/overflow timeoutMs safe, decide(null) safe, NaN clock never wipes budget', async () => {
  const qPred = { type: 'predicate', name: 'ok', instructions: 'Is ok?' }
  const delayedClient = createDecisionClient({
    getApiKey: () => 'sk-test',
    timeoutMs: 1000,
    fetchImpl: (_url, init) => new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        if (init.signal.aborted) reject(new Error('aborted'))
        else resolve(Response.json({ answers: [{ type: 'predicate', name: 'ok', probability: 0.8 }] }))
      }, 35)
      t.unref?.()
      init.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) }, { once: true })
    }),
  })
  assert.equal((await delayedClient.decide({ input: 'x', questions: [qPred], timeoutMs: Number.NaN })).answers.ok.probability, 0.8)
  assert.equal((await delayedClient.decide({ input: 'x', questions: [qPred], timeoutMs: 3_000_000_000 })).answers.ok.probability, 0.8)
  await assert.rejects(delayedClient.decide(null), (err) => err instanceof DecisionError && err.code === 'invalid_request')

  let nowVal = Date.UTC(2026, 11, 10)
  const budget = createDecisionBudget({ monthlyInputTokenCap: 100, now: () => nowVal, initial: { month: '2026-12', inputTokens: 80 } })
  nowVal = Number.NaN
  assert.equal(budget.canSpend(), true)
  assert.deepEqual({ ...budget.snapshot() }, { month: '2026-12', inputTokens: 80, cap: 100 })

  const badInit = createDecisionBudget({ monthlyInputTokenCap: 100, now: () => Date.UTC(2026, 11, 10), initial: { month: 'not-a-month', inputTokens: 50 } })
  assert.equal(badInit.snapshot().month, '2026-12')
})

// ============================================================================
// 12. egdesk-heartbeat.mjs
// ============================================================================
function makeClockwork() {
  let clock = 10_000
  const timers = []
  return {
    monotonicNow: () => clock,
    setTimer: (fn, ms) => { const t = { fn, at: clock + ms, ms }; timers.push(t); return t },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1) },
    advance: async (ms) => {
      const end = clock + ms
      for (;;) {
        timers.sort((a, b) => a.at - b.at)
        const next = timers[0]
        if (!next || next.at > end) break
        timers.shift()
        clock = next.at
        next.fn()
        await Promise.resolve()
      }
      clock = end
    },
  }
}

test('Heartbeat (12A): rejects undefined/null/null-proto provider & question names', async () => {
  const cw = makeClockwork()
  const hb = createHeartbeat({ ...cw })
  hb.register(undefined, () => ({ stepsDone: 1 }))
  hb.register(null, () => ({ stepsDone: 1 }))
  hb.register(Object.create(null), () => ({ stepsDone: 1 }))
  assert.deepEqual(hb.snapshot().providers, [])

  const judged = []
  hb.register('p', { propose: () => [{ type: 'predicate', instructions: 'Should post?' }] })
  hb.setJudge(async ({ questions }) => { judged.push(...questions); return {} })
  hb.start()
  await cw.advance(HEARTBEAT_LIMITS.beatMs)
  assert.equal(judged.length, 0)
  hb.stop('cancel')
})

test('Heartbeat (12B): stale timed-out round settling during Round 2 does not clobber Round 2 or fire stale verdicts', async () => {
  const cw = makeClockwork()
  let resolveR1, resolveR2, judgeCall = 0
  const verdictsSeen = []
  const hb = createHeartbeat({ ...cw, limits: { beatMs: 1000, askGapMs: 1000, roundMs: 2500, maxAsks: 10 } })
  hb.register('p', {
    propose: () => [{ name: 'check', type: 'predicate', instructions: 'Check now?', topic: `t${judgeCall}` }],
    onVerdict: ({ verdicts }) => { verdictsSeen.push(verdicts[0].value) },
  })
  hb.setJudge(async () => {
    judgeCall++
    if (judgeCall === 1) return new Promise((r) => { resolveR1 = r })
    if (judgeCall === 2) return new Promise((r) => { resolveR2 = r })
    return {}
  })
  hb.start()
  await cw.advance(1000) // starts Round 1
  await cw.advance(2500) // roundCap expires Round 1
  await cw.advance(500)  // starts Round 2
  assert.equal(judgeCall, 2)

  resolveR1({ p__check: { value: 'yes', accepted: true, confidence: 0.9 } })
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()

  await cw.advance(1000) // Round 2 still busy -> must NOT start Round 3
  assert.equal(judgeCall, 2)
  assert.deepEqual(verdictsSeen, [])

  resolveR2({ p__check: { value: 'yes', accepted: true, confidence: 0.95 } })
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(verdictsSeen, ['yes'])
  hb.stop('cancel')
})

test('Heartbeat (12C): validates null/NaN limits and WindowWatch NaN/negative graceMs', () => {
  const cw = makeClockwork()
  const hbNull = createHeartbeat({ ...cw, limits: null })
  hbNull.stop('cancel')

  const hbLim = createHeartbeat({ ...cw, limits: { maxProviders: Number.NaN, maxListeners: Number.NaN } })
  for (let i = 0; i < HEARTBEAT_LIMITS.maxProviders + 5; i++) hbLim.register(`p${i}`, () => ({ stepsDone: 1 }))
  assert.equal(hbLim.snapshot().providers.length, HEARTBEAT_LIMITS.maxProviders)
  hbLim.stop('cancel')

  const pool = createHeartbeats({ ...cw, limits: { maxLive: Number.NaN } })
  for (let i = 0; i < HEARTBEAT_LIMITS.maxLive + 2; i++) pool.open(`k-${i}`)?.start()
  assert.equal(pool.size, HEARTBEAT_LIMITS.maxLive)
  pool.stopAll('cancel')

  const delays = []
  createWindowWatch({ graceMs: Number.NaN, setTimer: (_fn, ms) => { delays.push(ms); return {} }, clearTimer: () => {} }).left(0)
  createWindowWatch({ graceMs: -100, setTimer: (_fn, ms) => { delays.push(ms); return {} }, clearTimer: () => {} }).left(0)
  assert.deepEqual(delays, [10_000, 10_000])
})

// ============================================================================
// 13. egdesk-draft-check.mjs
// ============================================================================
test('DraftCheck (13A): collectTerms resists null inputs, whitespace-only terms, null userText coercion, and opaque placeholders', () => {
  const terms = collectTerms({
    draft: '```   ``` `   ` `null` `internal_flag`',
    userText: null,
    evidence: [null, { opaque: true, text: 'internal_flag content not available' }],
    internalVocabulary: null,
  })
  const map = Object.fromEntries(terms.map((t) => [t.term, t.exposure]))
  assert.equal(map[''], undefined)
  assert.equal(map.null, 'internal_only')
  assert.equal(map.internal_flag, 'internal_only')
  assert.doesNotThrow(() => collectTerms({ draft: 'hello', evidence: null, internalVocabulary: ['   '] }))
})

test('DraftCheck (13B/13C): fallback trim removes internal_term from questions and NaN clock keeps finite timeoutMs', async () => {
  const timeoutsSeen = []
  const client = {
    async decide({ questions, timeoutMs }) {
      timeoutsSeen.push(timeoutMs)
      const answers = {}
      for (const q of questions) {
        if (q.name.startsWith('sup_')) answers[q.name] = { type: 'predicate', probability: 0.95 }
        else if (q.name.startsWith('tense_')) answers[q.name] = { type: 'predicate', probability: 0.05 }
        else if (q.name.startsWith('term_')) answers[q.name] = { type: 'predicate', probability: 0.95 }
      }
      return { answers }
    },
  }
  const result = await checkDraft({
    draft: '배포 파이프라인 점검은 월요일에 끝났습니다. internal_secret_flag 값을 바꿀까요?',
    evidence: [{ id: 'e1', time: 'present', text: '배포 파이프라인 점검은 월요일에 끝났습니다.' }],
    mode: 'on',
    client,
    revise: null,
    now: () => Number.NaN,
  })
  assert.equal(result.outcome, 'certain_part')
  assert.ok(!result.text.includes('internal_secret_flag'))
  assert.ok(timeoutsSeen.length > 0 && timeoutsSeen.every(Number.isFinite))
})

// ============================================================================
// 14. egdesk-claude-reader.mjs
// ============================================================================
function makeReaderHarness(createWorkspace, createTransport) {
  const scope = { engineId: 'claude', engineProfileId: 'p1', ownerKey: 'owner-1', epoch: 1 }
  const metaHash = sha256('meta')
  return new ClaudeReaderClient({
    getScope: () => scope,
    snapshot: () => ({ version: '2.1.300', auth: { status: 'signedIn', method: 'claudeai' } }),
    executablePath: '/usr/local/bin/claude',
    getReadCapacity: () => ({
      capacity: {
        status: 'verified', source: 'native-observation', engineId: 'claude', fallback: false,
        model: 'claude-sonnet-4-6', engineBuild: '2.1.300', metadataHash: metaHash,
        usableContextWindow: 100000, toolOutputLimitTokens: 8000, inputOverheadTokens: 100,
        estimator: { kind: 'utf8-upper-bound', verified: true, version: 'v1' },
      },
      usage: { usedTokens: 0 },
      readerBudget: { maxInputTokens: 50000, inputOverheadTokens: 100 },
    }),
    getIsolationProof: () => ({
      status: 'verified', ...scope, engineBuild: '2.1.300', metadataHash: metaHash,
      expiresAt: Date.now() + 60_000, hooksDisabled: true, noApiKey: true,
    }),
    createWorkspace,
    createTransport,
  })
}

const readerArgs = (extra = {}) => ({
  model: 'claude-sonnet-4-6', effort: 'low', readerSessionId: 'rs-1', parentThreadId: 'pt-1',
  sourceId: 'src-1', sourceHash: sha256('hello'), text: 'hello', range: { startOffset: 0, endOffset: 5 },
  intent: 'Read it', maxOutputChars: 1000, cwd: '/tmp/parent-proj', ...extra,
})

test('ClaudeReader (14A/14B): rejects missing model in observation, NUL executablePath, and null options', async () => {
  assert.throws(
    () => claudeReaderCapacityObservation({ maxTokens: 1000, rawMaxTokens: 1000, totalTokens: 10 }),
    (err) => err.code === 'ENGINE_CAPACITY_UNKNOWN',
  )
  assert.throws(
    () => new ClaudeReaderClient({
      getScope: () => ({ engineId: 'claude', engineProfileId: null, ownerKey: 'o', epoch: 0 }),
      snapshot: () => ({ version: '2.1.300', auth: { status: 'signedIn', method: 'claudeai' } }),
      executablePath: '/usr/local/bin/claude\0evil',
    }),
    TypeError,
  )
  const basic = makeReaderHarness(async () => ({ cwd: '/tmp/ws', dispose: async () => {} }), () => ({}))
  assert.equal(basic.readiness(null).code, 'READER_CONFIGURATION_REQUIRED')
  assert.deepEqual(await basic.disconnect(null), [])
})

test('ClaudeReader (14C/14D): rejects path-equivalent parent cwd and rejects undefined/null assistant blocks as READER_INVALID_PACKET', async () => {
  const sameDir = makeReaderHarness(
    async () => ({ cwd: '/tmp/parent-proj/sub/..', dispose: async () => {} }),
    () => { throw new Error('transport must not start') },
  )
  await assert.rejects(sameDir.read(readerArgs()), (err) => err.code === 'READER_ISOLATION_UNAVAILABLE')

  const makeFakeTransport = (onSend) => (opts) => ({
    async start() { return { managedMcpConfig: false, initialize: { models: [{ value: 'claude-sonnet-4-6' }] } } },
    async request(method) {
      if (method === 'mcp_status') return { mcpServers: [] }
      if (method === 'get_context_usage') return { model: 'claude-sonnet-4-6', maxTokens: 100000, rawMaxTokens: 100000, totalTokens: 0, memoryFiles: [], mcpTools: [], agents: [] }
      return {}
    },
    sendUserMessage() { onSend(opts) },
    async interrupt() {},
    async close() { return { code: 0, signal: null } },
    state() { return 'exited' },
    info() { return { pid: 123 } },
  })

  const undefReader = makeReaderHarness(
    async () => ({ cwd: '/tmp/isolated-ws-1', dispose: async () => {} }),
    makeFakeTransport((opts) => { queueMicrotask(() => opts.onMessage(undefined)) }),
  )
  await assert.rejects(undefReader.read(readerArgs({ readerSessionId: 'rs-undef' })), (err) => err.code === 'READER_INVALID_PACKET')

  const nullBlockReader = makeReaderHarness(
    async () => ({ cwd: '/tmp/isolated-ws-2', dispose: async () => {} }),
    makeFakeTransport((opts) => {
      queueMicrotask(() => {
        opts.onMessage({
          type: 'system', subtype: 'init', session_id: opts.sessionId,
          uuid: '11111111-1111-4111-8111-111111111111', cwd: opts.cwd,
          claude_code_version: '2.1.300', model: 'claude-sonnet-4-6', effort: 'low',
          permissionMode: 'dontAsk', apiKeySource: 'none',
          tools: [], mcp_servers: [], skills: [], plugins: [], slash_commands: [], capabilities: [],
        })
        opts.onMessage({
          type: 'assistant', session_id: opts.sessionId,
          message: { id: 'msg-1', model: 'claude-sonnet-4-6', content: [null] },
        })
      })
    }),
  )
  await assert.rejects(nullBlockReader.read(readerArgs({ readerSessionId: 'rs-nullblock' })), (err) => err.code === 'READER_INVALID_PACKET')
})
