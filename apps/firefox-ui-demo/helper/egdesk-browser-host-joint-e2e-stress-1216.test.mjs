// 임시 이름(승인 대기): Cross-Module E2E Integration Stress Wave 2 regression suite
// Covers real cross-module bugs across Browser Tool Runtime, Procedure Capture/Replay,
// Host/Egress/Ceiling/Screen Context/Recording, and Joint Workspace/Portable Export.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { classifyAction, RECOMMENDED_ACTION_GATE_POLICY } from './egdesk-browser-action-classifier.mjs'
import { pickFieldText } from './egdesk-browser-field-text.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { createActJournal } from './egdesk-browser-procedure-journal.mjs'
import { runProcedure } from './egdesk-browser-procedure-run.mjs'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { normalizeProcedure } from './egdesk-browser-procedure.mjs'
import { buildReflexCandidates, fieldDisplaySafe, isSensitiveLabel } from './egdesk-browser-reflex.mjs'
import { createBrowserToolService, sameSiteNavigation } from './egdesk-browser-tool-runtime.mjs'
import { createCodexBrowserToolProvider } from './codex-browser-tool-provider.mjs'
import { ceilingBrowserSelection, effectiveToolCeiling } from './codex-chat-tool-ceiling.mjs'
import { modelDataPermissions } from './egdesk-decision-egress.mjs'
import { createHostInputGate, HOST_GATE_CODES } from './egdesk-host-input-gate.mjs'
import { planScreenContext } from './egdesk-screen-context.mjs'
import { createScreenRecordingService } from './egdesk-screen-recording.mjs'
import { createScreenSnapshotHttp, createScreenSnapshotStore } from './egdesk-screen-snapshot.mjs'
import { startJointServer } from './egdesk-joint-board-server.mjs'
import { createJointStore } from './egdesk-joint-board-store.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { createPortableService } from './egdesk-portable-service.mjs'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'

function mockReq({ method = 'GET', url = '/', headers = {}, body = undefined, remoteAddress = '127.0.0.1' } = {}) {
  const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(payload)
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:39218', ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }
  req.socket = { remoteAddress, remotePort: 54321, localPort: 39218 }
  return req
}

function mockRes() {
  const res = new EventEmitter()
  res.status = null
  res.headers = {}
  res.body = null
  res.destroyed = false
  res.writableEnded = false
  res.headersSent = false
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v }
  res.writeHead = (s, h = {}) => { res.status = s; res.headersSent = true; for (const [k, v] of Object.entries(h)) res.headers[k.toLowerCase()] = v }
  res.end = chunk => {
    if (chunk !== undefined) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      try { res.body = JSON.parse(text) } catch { res.body = text }
    }
    res.writableEnded = true
    res.emit('close')
  }
  return res
}

function makeBrowserSource(cardId, threadId, uri) {
  return {
    id: `src-${cardId}`, kind: 'browser', selectedByUser: true, browserToolPermission: 'interact',
    sourceRef: { viewId: cardId, profileId: 'p1', accountId: '', uri },
    browserToolIdentity: { cardEpoch: `ep-${cardId}`, engineAccountKey: 'owner-1', authorityEpoch: 1, userContextId: 1 },
    browserToolSelection: { token: `tok-${cardId}`, threadId },
  }
}

test('S1-B1: action gate blocks egdesk_browser_press(Enter), link OAuth href, and malformed/double-encoded consent paths', async () => {
  for (const consentUrl of [
    'https://bank.corp.example/%6fauth/%ZZ/confirm',
    'https://bank.corp.example/%256fauth/confirm',
  ]) {
    assert.equal(classifyAction({ mode: 'activate', label: 'Continue', role: 'button', tag: 'button', url: consentUrl }).category, 'grant')
  }

  let actCalls = 0
  const sendToUi = async req => {
    if (req.kind === 'cancel') return { requestId: req.requestId, status: 'cancelled' }
    if (req.kind === 'bind') {
      return {
        requestId: req.requestId, status: 'bound',
        binding: { ...req.selection, cardId: req.cardId, url: 'https://pay.corp.example/checkout', accountStatus: 'verified' },
      }
    }
    if (req.kind === 'observe') {
      return {
        requestId: req.requestId, status: 'observed',
        snapshot: {
          cardId: req.cardId, documentId: 'doc-1', revision: 1,
          url: 'https://pay.corp.example/checkout', title: 'Checkout', readyState: 'complete',
          viewport: { width: 1200, height: 800, devicePixelRatio: 2 }, scroll: { x: 0, y: 0, maxY: 200 },
          interactiveElements: [
            { ref: 'el_pay', role: 'button', label: '결제하기', href: '', value: '', tag: 'button', disabled: false, bounds: { x: 10, y: 10, width: 100, height: 40 } },
            { ref: 'el_oauth', role: 'link', label: 'Continue', href: 'https://pay.corp.example/%6fauth/confirm', value: '', tag: 'a', disabled: false, bounds: { x: 10, y: 60, width: 100, height: 30 } },
          ],
          text: ['Checkout'],
        },
      }
    }
    if (req.kind === 'act') actCalls++
    return { requestId: req.requestId, status: 'rejected', error: 'unexpected' }
  }

  const service = createBrowserToolService({ sendToUi, getOwnerKey: () => 'owner-1', actionGatePolicy: RECOMMENDED_ACTION_GATE_POLICY })
  const run = { answerId: 'a1', runId: 'r1', clientThreadId: 'th-a', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeBrowserSource('card-a', 'th-a', 'https://pay.corp.example/checkout')] }))
  const obs = await service.dispatch(run, { tool: 'egdesk_browser_observe', arguments: { cardId: 'card-a' }, callId: 'c1' })

  await assert.rejects(
    service.dispatch(run, {
      tool: 'egdesk_browser_press',
      arguments: {
        cardId: 'card-a', observationId: obs.observationId, expectedRevision: 1,
        ref: 'el_pay', expectedTarget: obs.snapshot.interactiveElements[0], key: 'Enter',
        postcondition: { kind: 'visible-text', value: 'Done' },
      },
      callId: 'c2',
    }),
    { code: 'BROWSER_ACTION_NEEDS_PERSON' },
  )
  await assert.rejects(
    service.dispatch(run, {
      tool: 'egdesk_browser_click',
      arguments: {
        cardId: 'card-a', observationId: obs.observationId, expectedRevision: 1,
        ref: 'el_oauth', expectedTarget: obs.snapshot.interactiveElements[1],
        postcondition: { kind: 'visible-text', value: 'Done' },
      },
      callId: 'c3',
    }),
    { code: 'BROWSER_ACTION_NEEDS_PERSON' },
  )
  assert.equal(actCalls, 0)
  await service.cancelRun(run)
})

test('S1-B2: runtime closes auth-opaque leaks in list_cards, rejected observe topLocation, and post-act transition', async t => {
  const saved = process.env.EGDESK_TERMINAL_OPEN_URL
  process.env.EGDESK_TERMINAL_OPEN_URL = 'on'
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_TERMINAL_OPEN_URL; else process.env.EGDESK_TERMINAL_OPEN_URL = saved })

  const journal = createActJournal()
  let failObserve = true
  const sendToUi = async req => {
    if (req.kind === 'cancel') return { requestId: req.requestId, status: 'cancelled' }
    if (req.kind === 'bind') {
      const url = req.cardId === 'card-opaque' ? 'https://claude.ai/login' : 'https://app.corp.example/home'
      return { requestId: req.requestId, status: 'bound', binding: { ...req.selection, cardId: req.cardId, url, accountStatus: 'verified' } }
    }
    if (req.kind === 'observe') {
      if (failObserve) {
        failObserve = false
        return { requestId: req.requestId, status: 'rejected', topLocation: { url: 'https://claude.ai/oauth/code?code=SECRET_TOP_1' }, error: 'nav' }
      }
      return {
        requestId: req.requestId, status: 'observed',
        snapshot: {
          cardId: req.cardId, documentId: 'doc-1', revision: 1,
          url: 'https://app.corp.example/home', title: 'App', readyState: 'complete',
          viewport: { width: 1200, height: 800, devicePixelRatio: 2 }, scroll: { x: 0, y: 0, maxY: 100 },
          interactiveElements: [{ ref: 'btn1', role: 'button', label: 'Next', href: '', value: '', tag: 'button', disabled: false, bounds: { x: 1, y: 1, width: 50, height: 20 } }],
          text: ['App'],
        },
      }
    }
    if (req.kind === 'act') {
      return {
        requestId: req.requestId, status: 'acted',
        receipt: {
          after: {
            cardId: req.cardId, documentId: 'doc-opaque', revision: 1,
            url: 'https://auth.openai.com/callback?code=SECRET_OAUTH_4499',
            title: 'OpenAI Auth', readyState: 'complete',
            viewport: { width: 1200, height: 800, devicePixelRatio: 2 }, scroll: { x: 0, y: 0, maxY: 0 },
            interactiveElements: [], text: ['SECRET_OAUTH_4499'],
          },
          dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, clickInputRoute: 'dom-click-no-pointerdown', targetClickObserved: true },
        },
      }
    }
    return { requestId: req.requestId, status: 'rejected', error: 'unexpected' }
  }

  const service = createBrowserToolService({ sendToUi, getOwnerKey: () => 'owner-1', procedureJournal: journal, procedureFlag: () => true })
  const run = { answerId: 'a2', runId: 'r2', clientThreadId: 'th-2', status: 'inProgress' }
  await service.bind(run, service.prepare({
    selectedSources: [
      makeBrowserSource('card-safe', 'th-2', 'https://app.corp.example/home'),
      makeBrowserSource('card-opaque', 'th-2', 'https://claude.ai/login'),
    ],
  }))

  const listed = await service.dispatch(run, { tool: 'egdesk_browser_list_cards', arguments: { cardId: 'card-safe' }, callId: 'c-list' })
  const opaqueCard = listed.cards.find(c => c.cardId === 'card-opaque')
  assert.equal(opaqueCard.url, null)

  const rejErr = await service.dispatch(run, { tool: 'egdesk_browser_observe', arguments: { cardId: 'card-safe' }, callId: 'c-obs1' }).catch(e => e)
  assert.equal(String(rejErr?.arrival?.url ?? '').includes('claude.ai'), false)

  const obs = await service.dispatch(run, { tool: 'egdesk_browser_observe', arguments: { cardId: 'card-safe' }, callId: 'c-obs2' })
  await assert.rejects(
    service.dispatch(run, {
      tool: 'egdesk_browser_click',
      arguments: {
        cardId: 'card-safe', observationId: obs.observationId, expectedRevision: 1,
        ref: 'btn1', expectedTarget: obs.snapshot.interactiveElements[0],
        postcondition: { kind: 'visible-text', value: 'SECRET_OAUTH_4499' },
      },
      callId: 'c-act',
    }),
    { code: 'BROWSER_CARD_OPAQUE' },
  )
  assert.equal(JSON.stringify(journal.lastRun('th-2', 'card-safe')).includes('SECRET_OAUTH_4499'), false)
  await service.cancelRun(run)
})

test('S1-B3: empty DNS label URLs rejected consistently across sameSiteNavigation, runtime open_card, and provider prepare', async () => {
  assert.equal(sameSiteNavigation('https://example..com/a', 'https://example..com/b'), false)
  const goodSource = makeBrowserSource('card-ok', 'th-bad', 'https://safe.corp.example/home')
  const badSource = makeBrowserSource('card-bad', 'th-bad', 'https://example..com/form')
  const runtime = createBrowserToolService({
    sendToUi: async req => {
      if (req.kind === 'cancel') return { requestId: req.requestId, status: 'cancelled' }
      if (req.kind === 'bind') return { requestId: req.requestId, status: 'bound', binding: { ...req.selection, cardId: req.cardId, url: 'https://safe.corp.example/home', accountStatus: 'verified' } }
      return { requestId: req.requestId, status: 'rejected', error: 'unexpected' }
    },
    getOwnerKey: () => 'owner-1',
  })
  const run = { answerId: 'a-bad', runId: 'r-bad', clientThreadId: 'th-bad', status: 'inProgress' }
  await runtime.bind(run, runtime.prepare({ selectedSources: [goodSource] }))
  await assert.rejects(
    runtime.dispatch(run, { tool: 'egdesk_browser_open_card', arguments: { cardId: 'card-ok', url: 'https://example..com/next' }, callId: 'c-bad-open' }),
    { code: 'INVALID_BROWSER_TOOL' },
  )
  await runtime.cancelRun(run)

  const provider = createCodexBrowserToolProvider({
    service: runtime,
    transport: { hasClient: () => true, sendToUi: async () => ({ status: 'rejected' }), runs: new Map() },
    getOwnerKey: () => 'owner-1',
    schemaReady: () => true,
  })
  assert.throws(
    () => provider.prepare({
      selectedSources: [badSource],
      effectiveExecutionPolicy: 'browserBounded',
      browserTransportId: 't1',
      clientThreadId: 'th-bad',
    }, {}),
    { code: 'INVALID_BROWSER_SELECTION' },
  )
})

test('S1-B4: Korean NFD, zero-width, fullwidth sensitive labels and auth-opaque host refused in reflex & pickFieldText', async t => {
  const saved = process.env.EGDESK_TERMINAL_OPEN_URL
  process.env.EGDESK_TERMINAL_OPEN_URL = 'on'
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_TERMINAL_OPEN_URL; else process.env.EGDESK_TERMINAL_OPEN_URL = saved })

  const labels = ['비밀번호'.normalize('NFD'), '카드번호'.normalize('NFD'), '비밀\u200B번호', 'ｐａｓｓｗｏｒｄ', '계좌번호']
  for (const label of labels) {
    assert.equal(isSensitiveLabel(label), true, label)
    assert.equal(fieldDisplaySafe({ displayValueSafe: true, label }), false, label)
  }
  const built = buildReflexCandidates({
    url: 'https://pay.corp.example/checkout',
    interactiveElements: labels.map((label, i) => ({ ref: `f${i}`, role: 'textbox', tag: 'input', label, value: '', displayValueSafe: true })),
  })
  assert.equal(built.options.length, 0)

  let decideCalls = 0
  const client = { decide: async () => { decideCalls++; return { answers: {} } } }
  for (const label of labels) {
    const out = await pickFieldText({ client, goal: '입력', message: '값 입력', field: label, host: 'pay.corp.example', spans: ['MySecret123'] })
    assert.equal(out.text, null)
  }
  const opaqueOut = await pickFieldText({ client, goal: '입력', message: '코드 입력', field: '검색어', host: 'auth.openai.com', spans: ['123456'] })
  assert.equal(opaqueOut.text, null)
  assert.equal(decideCalls, 0)
})

test('S2-B5: procedure capture -> disk journal -> cold reopen scrubs NFD/zero-width/facts-password/token secrets & drops opaque URLs', async t => {
  const saved = process.env.EGDESK_TERMINAL_OPEN_URL
  process.env.EGDESK_TERMINAL_OPEN_URL = 'on'
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_TERMINAL_OPEN_URL; else process.env.EGDESK_TERMINAL_OPEN_URL = saved })

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'egd-t-s2b5-'))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const journalFile = path.join(tmpDir, 'journal.sqlite')
  const storeDir = path.join(tmpDir, 'wf')

  const SECRETS = ['NFD_PW_7711', 'NFD_CARD_4111', 'ZW_PW_8822', 'FACTS_PW_9933', 'sk-proj-PROCSECRET9999']
  const elements = [
    { ref: 'e_name', role: 'textbox', tag: 'input', label: '받는 분', href: '', value: '', displayValueSafe: true },
    { ref: 'e_nfd_pw', role: 'textbox', tag: 'input', label: '비밀번호'.normalize('NFD'), href: '', value: '', displayValueSafe: true },
    { ref: 'e_nfd_card', role: 'textbox', tag: 'input', label: '카드번호'.normalize('NFD'), href: '', value: '', displayValueSafe: true },
    { ref: 'e_zw_pw', role: 'textbox', tag: 'input', label: '비밀\u200B번호', href: '', value: '', displayValueSafe: true },
    { ref: 'e_facts_pw', role: 'textbox', tag: 'input', label: '확인란', href: '', value: '', displayValueSafe: true, nav: { type: 'password' } },
    { ref: 'e_memo', role: 'textbox', tag: 'input', label: '메모', href: '', value: '', displayValueSafe: true },
  ]
  let rev = 1
  const filled = new Map()
  const sendToUi = async req => {
    if (req.kind === 'cancel') return { requestId: req.requestId, status: 'cancelled' }
    if (req.kind === 'bind') return { requestId: req.requestId, status: 'bound', binding: { ...req.selection, cardId: req.cardId, url: 'https://shop.corp.example/order', accountStatus: 'verified' } }
    if (req.kind === 'observe') {
      return {
        requestId: req.requestId, status: 'observed',
        snapshot: {
          cardId: req.cardId, documentId: 'doc-1', revision: rev, url: 'https://shop.corp.example/order', title: '주문', readyState: 'complete',
          viewport: { width: 1200, height: 800, devicePixelRatio: 2 }, scroll: { x: 0, y: 0, maxY: 100 },
          interactiveElements: elements.map(e => ({ ...e, value: filled.get(e.ref) ?? '' })), text: ['주문'],
        },
      }
    }
    if (req.kind === 'act') {
      if (req.action.type === 'fill') filled.set(req.action.ref, req.action.text)
      rev++
      return {
        requestId: req.requestId, status: 'acted',
        receipt: {
          after: {
            cardId: req.cardId, documentId: 'doc-1', revision: rev, url: 'https://shop.corp.example/order', title: '주문', readyState: 'complete',
            viewport: { width: 1200, height: 800, devicePixelRatio: 2 }, scroll: { x: 0, y: 0, maxY: 100 },
            interactiveElements: elements.map(e => ({ ...e, value: filled.get(e.ref) ?? '' })), text: ['주문'],
          },
          dispatchReceipt: { actor: 'JSWindowActor', eventDispatched: true, documentStillCurrent: true, inputRoute: 'dom-value-setter' },
        },
      }
    }
    return { requestId: req.requestId, status: 'rejected', error: 'unexpected' }
  }

  let journal = openDiskActJournal({ filename: journalFile })
  const service = createBrowserToolService({ sendToUi, getOwnerKey: () => 'owner-1', procedureJournal: journal, procedureFlag: () => true })
  const run = { answerId: 'a-s2', runId: 'r-s2', clientThreadId: 'room-a', status: 'inProgress' }
  await service.bind(run, service.prepare({ selectedSources: [makeBrowserSource('card-s2', 'room-a', 'https://shop.corp.example/order')] }))
  const pairs = [['e_name', '김하늘'], ['e_nfd_pw', SECRETS[0]], ['e_nfd_card', SECRETS[1]], ['e_zw_pw', SECRETS[2]], ['e_facts_pw', SECRETS[3]], ['e_memo', `토큰 ${SECRETS[4]}`]]
  for (let i = 0; i < pairs.length; i++) {
    const [ref, text] = pairs[i]
    const obs = await service.dispatch(run, { tool: 'egdesk_browser_observe', arguments: { cardId: 'card-s2' }, callId: `o${i}` })
    const { displayValueSafe: _d, nav: _n, ...expectedTarget } = obs.snapshot.interactiveElements.find(e => e.ref === ref)
    await service.dispatch(run, {
      tool: 'egdesk_browser_fill',
      arguments: { cardId: 'card-s2', observationId: obs.observationId, expectedRevision: obs.snapshot.revision, ref, expectedTarget, text, postcondition: { kind: 'target-value', value: text } },
      callId: `f${i}`,
    })
  }
  await service.cancelRun(run)

  // Auth-opaque entry must never be persisted to disk journal
  journal.record('room-a', 'card-s2', { runId: 'r-opaque', tool: 'egdesk_browser_navigate', url: 'https://claude.ai/oauth/code?code=OPAQUE_DISK_1', pageUrl: 'https://claude.ai/login' })
  journal.close()

  for (const file of [journalFile, `${journalFile}-wal`]) {
    const raw = await readFile(file).catch(() => Buffer.alloc(0))
    for (const secret of [...SECRETS, 'OPAQUE_DISK_1']) {
      assert.equal(raw.includes(Buffer.from(secret)), false, `${secret} leaked into ${path.basename(file)}`)
    }
  }

  // Cold reopen & capture
  journal = openDiskActJournal({ filename: journalFile })
  const wfStore = openWorkflowStore({ directory: storeDir })
  t.after(() => { journal.close(); wfStore.close() })
  const procSvc = createProcedureService({ store: wfStore, journal })
  const savedProc = procSvc.saveCaptured({ clientThreadId: 'room-a', cardId: 'card-s2', runId: 'r-s2', name: '주문' })
  assert.equal(savedProc.ok, true)
  const savedStr = JSON.stringify(savedProc.procedure)
  for (const secret of SECRETS) assert.equal(savedStr.includes(secret), false, `${secret} leaked into procedure`)

  // normalizeProcedure rejects NFD sensitive raw text, token-like raw text, empty DNS label, and auth-opaque start URL
  assert.equal(normalizeProcedure({
    name: 'bad1', start: { url: 'https://shop.corp.example/order' }, params: [],
    steps: [{ id: 's1', op: 'fill', target: { label: '비밀번호'.normalize('NFD'), role: 'textbox' }, value: { text: 'raw-pw' } }],
  }).ok, false)
  assert.equal(normalizeProcedure({
    name: 'bad2', start: { url: 'https://shop.corp.example/order' }, params: [],
    steps: [{ id: 's1', op: 'fill', target: { label: '메모', role: 'textbox' }, value: { text: 'sk-proj-RAWSECRET1234' } }],
  }).ok, false)
  assert.equal(normalizeProcedure({
    name: 'bad3', start: { url: 'https://example..com/order' }, params: [],
    steps: [{ id: 's1', op: 'scroll', direction: 'down' }],
  }).ok, false)
  assert.equal(normalizeProcedure({
    name: 'bad4', start: { url: 'https://claude.ai/login' }, params: [],
    steps: [{ id: 's1', op: 'scroll', direction: 'down' }],
  }).ok, false)

  // In-memory journal forgetThread drops only target thread
  const mem = createActJournal()
  mem.record('t1', 'c1', { runId: 'r1', tool: 'egdesk_browser_scroll' })
  mem.record('t2', 'c1', { runId: 'r2', tool: 'egdesk_browser_scroll' })
  assert.equal(mem.forgetThread('t1'), 1)
  assert.deepEqual(mem.lastRun('t1', 'c1'), [])
  assert.equal(mem.lastRun('t2', 'c1').length, 1)
})

test('S2-B6: procedure replay fails closed on refused navigate, OAuth link href, role=password, and unsafe displayValue', async () => {
  // Refused startPage navigate on sibling subdomain with drifting query must NEVER count as landed
  let obsCount = 0
  const refusedOut = await runProcedure({
    procedure: {
      id: 'proc-111122223333', version: 1, name: '관리자', createdAt: 1, updatedAt: 1,
      start: { url: 'https://admin.corp.example/panel', host: 'admin.corp.example' },
      params: [{ name: '받는 분', default: '김하늘', sensitive: false }],
      steps: [{ id: 's1', op: 'fill', target: { label: '받는 분', role: 'textbox' }, value: { param: '받는 분' } }],
    },
    cardId: 'card-x',
    tools: {
      callTool: async name => {
        if (name === 'egdesk_browser_observe') {
          obsCount++
          return { observationId: `o${obsCount}`, snapshot: { url: `https://public.corp.example/home?t=${obsCount}`, revision: 1, interactiveElements: [{ ref: 'e1', label: '받는 분', role: 'textbox', tag: 'input', value: '' }] } }
        }
        if (name === 'egdesk_browser_wait') return {}
        if (name === 'egdesk_browser_navigate') throw Object.assign(new Error('blocked'), { code: 'BROWSER_NAVIGATE_OUT_OF_SCOPE' })
        return { status: 'ok' }
      },
    },
  })
  assert.equal(refusedOut.status, 'cannot_proceed')
  assert.equal(refusedOut.code, 'BROWSER_NAVIGATE_OUT_OF_SCOPE')
  assert.deepEqual(refusedOut.done, [])

  // Link href pointing to /oauth/authorize -> human_step, 0 acts
  let linkActs = 0
  const linkOut = await runProcedure({
    procedure: {
      id: 'proc-222233334444', version: 1, name: '링크', createdAt: 1, updatedAt: 1,
      start: { url: 'https://shop.corp.example/order', host: 'shop.corp.example' }, params: [],
      steps: [{ id: 's1', op: 'click', target: { label: '다음', role: 'link' }, expect: { kind: 'changed' } }],
    },
    cardId: 'card-x',
    tools: {
      callTool: async name => {
        if (name === 'egdesk_browser_observe') {
          return { observationId: 'o1', snapshot: { url: 'https://shop.corp.example/order', revision: 1, interactiveElements: [{ ref: 'l1', label: '다음', role: 'link', tag: 'a', href: 'https://shop.corp.example/oauth/authorize?client=1', value: '' }] } }
        }
        linkActs++
        return { status: 'ok' }
      },
    },
  })
  assert.equal(linkOut.status, 'human_step')
  assert.equal(linkActs, 0)

  // role: 'password' with innocuous label -> human_step, 0 acts
  let pwActs = 0
  const pwOut = await runProcedure({
    procedure: {
      id: 'proc-333344445555', version: 1, name: '비밀란', createdAt: 1, updatedAt: 1,
      start: { url: 'https://shop.corp.example/order', host: 'shop.corp.example' },
      params: [{ name: '입력', default: 'abc', sensitive: false }],
      steps: [{ id: 's1', op: 'fill', target: { label: '코드란' }, value: { param: '입력' } }],
    },
    cardId: 'card-x',
    tools: {
      callTool: async name => {
        if (name === 'egdesk_browser_observe') {
          return { observationId: 'o1', snapshot: { url: 'https://shop.corp.example/order', revision: 1, interactiveElements: [{ ref: 'p1', label: '코드란', role: 'password', tag: 'input', value: '' }] } }
        }
        pwActs++
        return { status: 'ok' }
      },
    },
  })
  assert.equal(pwOut.status, 'human_step')
  assert.equal(pwActs, 0)

  // onStep displayValue suppresses unsafe / secret-looking fill values
  const steps = []
  await runProcedure({
    procedure: {
      id: 'proc-444455556666', version: 1, name: '토큰', createdAt: 1, updatedAt: 1,
      start: { url: 'https://shop.corp.example/order', host: 'shop.corp.example' },
      params: [{ name: '메모', default: null, sensitive: false }],
      steps: [{ id: 's1', op: 'fill', target: { label: '메모', role: 'textbox' }, value: { param: '메모' } }],
    },
    cardId: 'card-x',
    values: { 메모: 'sk-proj-LEAKED_STEP_TOKEN_777' },
    onStep: (_r, ev) => steps.push(ev),
    tools: {
      callTool: async name => {
        if (name === 'egdesk_browser_observe') {
          return { observationId: 'o1', snapshot: { url: 'https://shop.corp.example/order', revision: 1, interactiveElements: [{ ref: 'm1', label: '메모', role: 'textbox', tag: 'input', value: '', displayValueSafe: false }] } }
        }
        return { status: 'ok' }
      },
    },
  })
  assert.equal(JSON.stringify(steps).includes('sk-proj-LEAKED_STEP_TOKEN_777'), false)
})

test('S3-B7: input gate explicit seq:null, ceiling browser:none selection drop, and egress malformed ceiling fail closed', () => {
  const gate = createHostInputGate({ now: () => 1000, heartbeatTimeoutMs: 1500 })
  gate.noteLeaseStatus({ state: 'ready' })
  const st = gate.heartbeat({ alive: true, seq: null })
  assert.equal(st.reason, 'heartbeat-replay')
  assert.equal(st.heartbeatAgeMs, null)
  const opened = gate.open({ epoch: st.epoch })
  assert.equal(opened.ok, false)
  assert.equal(opened.code, HOST_GATE_CODES.NO_HEARTBEAT)

  const ceiling = effectiveToolCeiling({ browser: 'none', files: 'read', terminal: 'none', network: 'off', mcp: 'none' })
  const sel = ceilingBrowserSelection(ceiling, [
    { kind: 'browser', browserToolPermission: 'interact', browserToolSelection: { token: 't' } },
    { kind: 'document', id: 'doc-1' },
  ])
  assert.equal(sel.downgraded, true)
  assert.deepEqual(sel.sources, [{ kind: 'document', id: 'doc-1' }])

  const perms = modelDataPermissions({ toolCeiling: { terminal: 'invalid', browser: null }, browserGranted: true })
  assert.equal(perms.terminal, false)
  assert.equal(perms.browser, false)
})

test('S3-B8: screen snapshot & screen context drop sensitive/opaque windows, redact secrets, and close snapshot flag-off CSRF oracle', async t => {
  const saved = process.env.EGDESK_TERMINAL_OPEN_URL
  process.env.EGDESK_TERMINAL_OPEN_URL = 'on'
  t.after(() => { if (saved === undefined) delete process.env.EGDESK_TERMINAL_OPEN_URL; else process.env.EGDESK_TERMINAL_OPEN_URL = saved })

  const offStore = createScreenSnapshotStore({ enabled: () => false })
  const offHttp = createScreenSnapshotHttp({
    store: offStore, send: (res, s, b) => { res.writeHead(s); res.end(JSON.stringify(b)) },
    readBody: async () => ({}), broadcast: () => {}, port: 39218,
  })
  for (const origin of ['https://evil.example', 'null']) {
    const res = mockRes()
    await offHttp(mockReq({ method: 'GET', url: '/v1/screen/snapshot', headers: { origin } }), res, new URL('http://127.0.0.1:39218/v1/screen/snapshot'))
    assert.equal(res.status, 403)
  }

  const store = createScreenSnapshotStore({ enabled: () => true })
  store.put({
    reason: 'turn', capturedAt: Date.now(), viewport: { width: 1200, height: 800 },
    activeBoard: 'Board sk-proj-BOARDSECRET1111',
    windows: [
      { id: 'w-priv', kind: 'browser', title: 'Vault sk-proj-PRIVWIN2222', sensitive: true, focused: true },
      { id: 'w-opaque', kind: 'browser', title: 'Claude Auth 888999', url: 'https://claude.ai/login' },
      { id: 'w-pub', kind: 'chat', title: 'Chat Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.sig999', selected: true },
    ],
    panels: ['chat'],
    testids: [{ testid: 'btn-save', label: '저장' }],
    controls: [
      { label: '비공개 버튼', kind: 'button', windowId: 'w-priv' },
      { label: '저장', kind: 'button', windowId: 'w-pub' },
    ],
  })
  const snap = store.get()
  const snapStr = JSON.stringify(snap)
  for (const leak of ['w-priv', 'PRIVWIN2222', 'w-opaque', '888999', 'sk-proj-BOARDSECRET1111', 'eyJhbGciOiJIUzI1NiJ9', '비공개 버튼']) {
    assert.equal(snapStr.includes(leak), false, `snapshot leaked ${leak}`)
  }

  const payloads = []
  const ctx = await planScreenContext({
    message: '버튼 오류 sk-proj-MSGSECRET3333',
    recent: ['이전 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig888'],
    snapshot: { ...snap, windows: [...snap.windows, { id: 'w-raw-priv', kind: 'browser', title: 'Direct sk-proj-DIRECT4444', sensitive: true }] },
    map: { elements: [{ id: 'el1', file: 'overlay/ui.mjs', line: 10, fn: 'render', ariaLabel: '저장', testid: 'btn-save', kind: 'button' }], endpoints: [], modules: [], edges: [] },
    client: {
      decide: async req => {
        payloads.push(JSON.stringify(req))
        const q = req.questions[0]
        const pick = q.choices?.[1]?.value ?? q.choices?.[0]?.value
        return { answers: { [q.name]: { type: 'choice', choice: pick, confidence: 0.95, probabilities: [{ value: pick, probability: 0.95 }] } }, usage: {} }
      },
    },
  })
  const all = payloads.join('\n') + '\n' + JSON.stringify(ctx.extraContext)
  for (const leak of ['sk-proj-MSGSECRET3333', 'eyJhbGciOiJIUzI1NiJ9', 'sk-proj-DIRECT4444', 'w-raw-priv']) {
    assert.equal(all.includes(leak), false, `screenContext leaked ${leak}`)
  }
})

test('S3-B9: screen recording closes flag-off CSRF oracle and concurrent startWindows/stop race', async t => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'egd-t-s3b9-'))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))

  const fakeProc = () => {
    const proc = new EventEmitter()
    proc.stdout = new PassThrough()
    proc.stderr = new PassThrough()
    proc.stdin = new PassThrough()
    proc.exitCode = null
    proc.signalCode = null
    proc.kill = sig => { if (proc.exitCode === null && proc.signalCode === null) { proc.signalCode = sig || 'SIGKILL'; proc.emit('exit', null, proc.signalCode) } }
    proc.stdin.on('data', c => { if (String(c).includes('q') && proc.exitCode === null && proc.signalCode === null) { proc.exitCode = 0; proc.emit('exit', 0, null) } })
    return proc
  }

  let on = false
  let recId = null
  let proc = null
  let resolveSpawn = null
  const spawnReady = new Promise(r => { resolveSpawn = r })
  const svc = createScreenRecordingService({
    enabled: () => on,
    broadcast: ev => { if (ev?.command === 'locate') recId = ev.id },
    dataDir: tmpDir, exists: async () => true,
    spawn: () => { proc = fakeProc(); resolveSpawn?.(proc); return proc },
    verify: async () => ({ by: 'bridge', ok: true }),
    startupMs: 2000, quitMs: 500, intMs: 200,
  })
  t.after(() => svc.closing({ capMs: 500 }))

  for (const origin of ['https://evil.example', 'null']) {
    const res = mockRes()
    await svc.handle(mockReq({ method: 'GET', url: '/v1/recording', headers: { origin } }), res, new URL('http://127.0.0.1:39218/v1/recording'))
    assert.equal(res.status, 403)
  }

  // Race 1: 'started' and stop() in the same tick
  on = true
  const pStart = svc.start({ label: 'race1' })
  await new Promise(r => setImmediate(r))
  await svc.report({ id: recId, state: 'located', pid: 12345 })
  await spawnReady
  proc.stdout.write(JSON.stringify({ event: 'started', video: {}, display: { width: 1200, height: 800 }, windowIds: [1] }) + '\n')
  const pStop = svc.stop()
  await Promise.all([pStart, pStop])
  assert.equal(svc.snapshot().status, 'idle')
  const sc1 = JSON.parse(await readFile(path.join(tmpDir, 'recordings', `${recId}.json`), 'utf8'))
  assert.equal(sc1.state, 'finished')

  // Race 2: stop() while still 'starting' before 'started' arrives
  let rec2Id = null, resolveSpawn2 = null
  const spawnReady2 = new Promise(r => { resolveSpawn2 = r })
  const svc2 = createScreenRecordingService({
    enabled: () => true,
    broadcast: ev => { if (ev?.command === 'locate') rec2Id = ev.id },
    dataDir: path.join(tmpDir, 'r2'), exists: async () => true,
    spawn: () => { const p = fakeProc(); resolveSpawn2?.(p); return p },
    verify: async () => ({ by: 'bridge', ok: true }),
    startupMs: 2000, quitMs: 500, intMs: 200,
  })
  t.after(() => svc2.closing({ capMs: 500 }))
  const pStart2 = svc2.start({ label: 'race2' })
  await new Promise(r => setImmediate(r))
  await svc2.report({ id: rec2Id, state: 'located', pid: 22345 })
  await spawnReady2
  const [, stopRes2] = await Promise.all([pStart2, svc2.stop()])
  assert.equal(stopRes2.code, 200)
  assert.equal(svc2.snapshot().status, 'idle')
  const sc2 = JSON.parse(await readFile(path.join(tmpDir, 'r2', 'recordings', `${rec2Id}.json`), 'utf8'))
  assert.equal(sc2.state, 'finished')
  assert.equal(sc2.error, null)
})

test('S4-B10: joint board server rejects Origin: null and Sec-Fetch-Site: cross-site on GET and POST', async t => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'egd-t-s4b10-'))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const store = createJointStore(path.join(tmpDir, 'joint.sqlite'))
  const keyA = store.issueAccount('alice', 'Alice')
  store.issueAccount('bob', 'Bob')
  const server = await startJointServer(store, 0)
  t.after(async () => {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
    store.close()
  })
  const base = `http://127.0.0.1:${server.address().port}`
  for (const headers of [{ Origin: 'null' }, { 'Sec-Fetch-Site': 'cross-site' }, { Origin: 'https://evil.example' }]) {
    const rGet = await fetch(`${base}/v1/joint/view`, { headers: { Authorization: `Bearer ${keyA}`, ...headers } })
    assert.equal(rGet.status, 403)
    const rPost = await fetch(`${base}/v1/joint/action`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${keyA}`, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ action: 'propose', to: 'bob', title: 'CSRF', request: randomUUID() }),
    })
    assert.equal(rPost.status, 403)
  }
  assert.equal(store.view('bob').invites.length, 0)
})

test('S4-B11: portable export excludes archived/trashed/purged boards across cold reopen (both scope=board and scope=desk)', async t => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'egd-t-s4b11-'))
  t.after(() => rm(tmpDir, { recursive: true, force: true }))
  const srcDeskDir = path.join(tmpDir, 'src-desk')
  const dstDeskDir = path.join(tmpDir, 'dst-desk')
  const exportDir = path.join(tmpDir, 'exports')

  let deskA = openDeskStore({ dataDir: srcDeskDir, ownerScope: 'owner-src' })
  deskA.saveCurrent({ parentGeneration: null, reason: 'explicit', state: { cards: [{ id: 'c1', type: 'memo', title: 'Desk' }], shapes: [] } })
  deskA.saveBoard('b-active', { expectedRevision: null, title: 'Active', body: { agenda: { id: 'b-active', title: 'Active' }, cards: [{ id: 'ca', type: 'memo', title: 'KEEP' }] } })
  deskA.saveBoard('b-archived', { expectedRevision: null, title: 'Archived', body: { agenda: { id: 'b-archived', title: 'Archived' }, cards: [{ id: 'cb', type: 'memo', title: 'ARCHIVED_SECRET' }] } })
  deskA.saveBoard('b-trashed', { expectedRevision: null, title: 'Trashed', body: { agenda: { id: 'b-trashed', title: 'Trashed' }, cards: [{ id: 'cc', type: 'memo', title: 'TRASHED_SECRET' }] } })
  deskA.saveBoard('b-purged', { expectedRevision: null, title: 'Purged', body: { agenda: { id: 'b-purged', title: 'Purged' }, cards: [{ id: 'cd', type: 'memo', title: 'PURGED_SECRET' }] } })
  deskA.boardAgentAskLifecycle('b-trashed', 'trash', deskA.boardAgentAskLifecycle('b-trashed', 'get').version)
  deskA.boardAgentAskLifecycle('b-purged', 'purge', deskA.boardAgentAskLifecycle('b-purged', 'get').version)
  deskA.close()

  const srcDbFile = path.join(srcDeskDir, (await readdir(srcDeskDir)).find(f => f.startsWith('desk-') && f.endsWith('.sqlite')))
  const rawDb = new DatabaseSync(srcDbFile)
  try { rawDb.prepare("UPDATE boards SET lifecycle='archived' WHERE board_id='b-archived'").run() } finally { rawDb.close() }

  // Cold reopen source store
  deskA = openDeskStore({ dataDir: srcDeskDir, ownerScope: 'owner-src' })
  const deskB = openDeskStore({ dataDir: dstDeskDir, ownerScope: 'owner-dst' })
  t.after(() => { deskA.close(); deskB.close() })

  const location = () => ({ directory: exportDir, folder: 'custom' })
  const svcA = createPortableService({ desk: deskA, location })
  for (const deadId of ['b-archived', 'b-trashed', 'b-purged']) {
    await assert.rejects(
      svcA.exportBundle({ scope: 'board', boardId: deadId, passphrase: 'StrongPassphrase!2026' }),
      { code: 'BOARD_NOT_FOUND' },
    )
  }
  const exported = await svcA.exportBundle({ scope: 'desk', passphrase: 'StrongPassphrase!2026' })
  assert.equal(exported.contents.boards, 1)

  const svcB = createPortableService({ desk: deskB, location })
  const imported = await svcB.importBundle({ fileRef: exported.fileRef, passphrase: 'StrongPassphrase!2026' })
  assert.equal(imported.verified, true)
  const importedBoards = deskB.listBoards().boards
  assert.equal(importedBoards.length, 1)
  assert.equal(importedBoards[0].title, 'Active')
  const dump = JSON.stringify(importedBoards.map(b => deskB.board(b.boardId)))
  for (const ghost of ['ARCHIVED_SECRET', 'TRASHED_SECRET', 'PURGED_SECRET']) {
    assert.equal(dump.includes(ghost), false)
  }
})
