// 화면이 "어느 회사에 보내는지"를 실제로 묻는 회사로 말하는지 본다. 결정 모델 회사는 앱을 켤 때 하나로 정해지고(OpenAI 또는 Gemini),
// 회사 이름을 알아내는 자리는 decisionProviderOf 하나다. 진짜 요청은 없다: 회사의 응답은 모두 가짜다.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs'
import { createJointPresentation, createPresentationController, readPresentationDecision, PRESENTATION_DECISION_PATHS as paths }
  from '../overlay/resources/EGDeskJointPresentation.sys.mjs'
import { createBoardPresentationHttpHandler } from '../helper/egdesk-board-presentation-http.mjs'
import { createDecisionHttpHandler } from '../helper/egdesk-decision-http.mjs'
import { createDecisionBudget, DECISION_PROVIDERS } from '../helper/egdesk-decision-client.mjs'

const REV = 'a'.repeat(64)
const box = (x, y, width, height) => ({ x, y, width, height })
const status = (provider, extra = {}) => ({ configured: true, mode: 'on', model: DECISION_PROVIDERS[provider].model, boardRevision: REV, ...extra })

test('one place names the company: it knows exactly the companies, models and addresses the bridge uses', () => {
  const of = AccountSettingsView.decisionProviderOf
  for (const [provider, { model, endpoint }] of Object.entries(DECISION_PROVIDERS)) {
    const known = of({ model })
    assert.equal(known.provider, provider)
    assert.equal(known.model, model)
    assert.equal(known.endpoint, endpoint)
    assert.equal(known.name, AccountSettingsView.DECISION_PROVIDER_UI_TEXT.names[provider])
    assert.equal(known.destination, AccountSettingsView.DECISION_PROVIDER_UI_TEXT.destinations[provider])
    assert.equal(of({ model, providers: { main: { provider, model } } }).provider, provider)
  }
  assert.equal(of({ model: 'gemini-decision-3' }).provider, 'gemini', 'a later model of the same company is still that company')
  assert.equal(of({ model: 'gpt-7' }).provider, 'openai')
  // nothing is guessed: no model word, an unknown company, or two facts that disagree
  for (const bad of [null, undefined, {}, { model: '' }, { model: 'other-1' }, { model: 42 }, { model: 'gpt-6-luna', providers: { main: { provider: 'gemini' } } },
    { model: 'gemini-decision-2', providers: { main: { provider: '__proto__' } } }]) assert.equal(of(bad), null, JSON.stringify(bad))
})

test('failure sentences name the company that was asked; OpenAI keeps its sentences to the letter', () => {
  const { decisionFailureText, DECISION_FAILURE_COPY } = AccountSettingsView
  for (const [reason, words] of Object.entries(DECISION_FAILURE_COPY)) {
    assert.equal(decisionFailureText(reason, 'openai'), words)
    assert.equal(decisionFailureText(reason, null), words)
    assert.doesNotMatch(decisionFailureText(reason, 'gemini'), /OpenAI/)
  }
  assert.equal(decisionFailureText('invalid_key', 'gemini'), 'Gemini가 저장한 API 키를 받아들이지 않았습니다. 설정에서 키를 확인해 주세요.')
  assert.equal(decisionFailureText('unreachable', 'gemini'), 'Gemini에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도할 수 있습니다.')
  assert.equal(decisionFailureText('constructor', 'gemini'), null)
  assert.equal(decisionFailureText(undefined, 'gemini'), null)
})

test('the arrangement recommendation is available for whichever company is really asked', async () => {
  const read = body => readPresentationDecision(async () => ({ status: 200, body }))
  for (const provider of ['openai', 'gemini']) {
    assert.deepEqual(await read(status(provider)), { available: true, mode: 'on', revision: REV, provider, model: DECISION_PROVIDERS[provider].model })
  }
  assert.equal(await read(status('gemini', { model: 'other-1' })), null, 'an unknown company is not offered')
  assert.equal(await read(status('gemini', { mode: 'off' })), null)
  assert.equal(await read(status('gemini', { configured: false })), null)
})

// ---- the real Board handler and settings handler, a fake provider answer, the real controller ----
function rig(provider, { reason = null } = {}) {
  const S = { asked: [], mode: 'on', key: 'egd-synthetic-not-a-key-0005', status: null }
  const store = { status: 'configured', writable: true, getApiKey: () => S.key, savedAt: () => 17, hint: () => null, save: k => { S.key = k; return true }, clear: () => { S.key = null; return true } }
  const mode = { get mode() { return S.mode }, saved: true, persisted: true, save: m => { S.mode = m; return true } }
  const board = createBoardPresentationHttpHandler({ credentials: store, getMode: () => S.mode, provider, budget: createDecisionBudget({ monthlyInputTokenCap: 10_000 }),
    fetchImpl: async (url, init) => {
      S.asked.push({ url: String(url), body: JSON.parse(init.body) })
      if (reason) return Response.json({ error: { code: 401, message: 'no', status: 'UNAUTHENTICATED' } }, { status: 401 })
      const pair = '선택한 두 장 나란히 비교', keep = '현재 배치 유지'
      return provider === 'gemini'
        ? Response.json({ answers: { [Object.keys(S.asked.at(-1).body.questions)[0]]: { type: 'choice', choice: pair, confidence: .94, probabilities: { [pair]: .94, [keep]: .06 } } }, usage: { total_input_tokens: 10 } })
        : Response.json({ answers: [{ name: 'board_view', type: 'choice', choice: pair, confidence: .94, probabilities: [{ value: pair, probability: .94 }, { value: keep, probability: .06 }] }], usage: { input_tokens: 10 } })
    } })
  const settings = createDecisionHttpHandler({ store, mode, model: DECISION_PROVIDERS[provider].model, verifyKey: async () => ({ status: 'verified' }), boardPresentation: board })
  const http = async (method, path, body) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { url: path, method, headers: { host: '127.0.0.1:39218', origin: 'chrome://browser', 'content-type': 'application/json' } })
    const res = Object.assign(new EventEmitter(), { writeHead(s) { this.status = s }, end(j) { this.body = JSON.parse(j); this.writableEnded = true } })
    const url = new URL(path, 'http://127.0.0.1:39218')
    assert.equal(await settings(req, res, url) || await board(req, res, url), true)
    return { status: res.status, body: path === '/decision/status' && S.status ? S.status(res.body) : res.body }
  }
  const card = (id, x) => ({ id, title: id, rect: box(x, 10, 442, 258), visible: true, canRead: true, revision: 'v1', kind: '자료', movable: true, pinned: false, maySendDescriptor: true })
  const scene = { ready: true, revision: 'r', viewport: box(22, 40, 900, 490), camera: { x: 40, y: 36, zoom: 1, minZoom: .01, maxZoom: 4 }, cards: [card('A', 10), card('B', 490)], obstacles: [], decision: null }
  const commits = []
  const host = { read: () => scene, commit: (key, plan) => { commits.push(plan); return true }, readDecision: () => readPresentationDecision(http), verifyDecisionAuthority: async () => true,
    request: async (path, body) => (await http('POST', path, body)).body }
  return { S, host, scene, commits, http, async begin(api) { scene.decision = await readPresentationDecision(http); assert.equal(api.open('board'), true) } }
}

for (const provider of ['openai', 'gemini']) {
  test(`${provider}: review, confirm and preview work end to end, and only that company is asked`, async t => {
    const r = rig(provider), api = createPresentationController(r.host)
    t.after(() => api.close())
    await r.begin(api)
    assert.equal(api.view().canPrepare, true)
    assert.equal(api.view().provider, provider)
    await api.prepare('두 자료 비교')
    assert.equal(api.view().phase, 'review', api.view().message)
    assert.equal(api.view().packet.model, DECISION_PROVIDERS[provider].model, 'the reviewed request carries the model that is really asked')
    assert.deepEqual(r.S.asked, [])
    await api.confirm()
    assert.deepEqual(r.S.asked.map(x => x.url), [DECISION_PROVIDERS[provider].endpoint])
    assert.equal(api.view().choice, 'pair', api.view().message)
    assert.equal(r.commits.length, 0, 'still only a preview')
  })
}

test('an approval is for one company: when the company or its model changes, the reviewed request is not sent', async t => {
  for (const change of [body => ({ ...body, model: DECISION_PROVIDERS.gemini.model }), body => ({ ...body, model: 'gpt-7' })]) {
    const r = rig('openai'), api = createPresentationController(r.host)
    t.after(() => api.close())
    await r.begin(api)
    await api.prepare('두 자료 비교')
    assert.equal(api.view().phase, 'review')
    r.S.status = change // same mode and the same settings revision word: only the company or model differs
    await api.confirm()
    assert.deepEqual(r.S.asked, [])
    assert.equal(api.view().message, '결정 모델 설정이나 자료 권한이 바뀌었습니다. 수동으로 정리하거나 새로 검토하세요.')
  }
})

test('a refused key is reported with the name of the company that refused it', async t => {
  const r = rig('gemini', { reason: 'invalid_key' }), api = createPresentationController(r.host)
  t.after(() => api.close())
  await r.begin(api)
  await api.prepare('두 자료 비교'); await api.confirm()
  assert.equal(r.S.asked.length, 1)
  assert.match(api.view().message, /Gemini/)
  assert.doesNotMatch(api.view().message, /OpenAI/)
})

// ---- the panel's own words (synthetic element tree) ----
function panelHost(provider) {
  let doc
  const node = tag => {
    const kids = [], attrs = new Map(), on = new Map()
    return { tag, kids, dataset: {}, style: { setProperty() {} }, isConnected: true, setAttribute: (k, v) => attrs.set(k, v), getAttribute: k => attrs.get(k) ?? null, hasAttribute: k => attrs.has(k),
      addEventListener: (k, f) => on.set(k, f), fire: k => on.get(k)?.({ stopPropagation() {} }), append(...n) { kids.push(...n) }, replaceChildren(...n) { kids.splice(0, kids.length, ...n) },
      querySelector: () => null, querySelectorAll: () => [], contains: () => false, focus() { doc.activeElement = this }, remove() { this.isConnected = false }, getBoundingClientRect: () => box(0, 0, 10, 10) }
  }
  const root = node('root'), canvas = node('canvas')
  doc = { documentElement: root, activeElement: null, createElementNS: (_ns, tag) => node(tag) }
  const image = 'data:image/png;base64,AAAA', { model } = DECISION_PROVIDERS[provider]
  const card = (id, x) => ({ id, title: id, rect: box(x, 10, 300, 200), z: 1, inFrame: true, visible: true, canRead: true, revision: 'v1', kind: '자료', movable: true, pinned: false, maySendDescriptor: true })
  const scene = { ready: true, overall: true, topZ: 2, links: [], revision: 'r', viewport: box(0, 0, 1320, 840), camera: { x: 0, y: 0, zoom: 1, minZoom: .1, maxZoom: 4 }, cards: [card('A', 40), card('B', 500)], obstacles: [],
    decision: { available: true, mode: 'on', revision: REV, provider, model } }
  const calm = { overlap: 'none', frame: 'inside', clip: 'inside', target: 'title', reach: 'hit', obscured: false }
  let preview = null
  const ui = createJointPresentation({ document: doc, window: { innerWidth: 1400, innerHeight: 900, addEventListener() {}, removeEventListener() {} }, canvas: () => canvas, read: () => scene, commit: () => true,
    measure: async (_k, ids) => ({ scene: ids.map(() => calm), photo: { image, width: 16, height: 10 } }),
    request: async (path, body) => {
      if (path !== paths.prepare) return {}
      const names = { keep: '현재 배치 유지', overview: '선택 자료 전체 보기', focus: '지정 자료 한 장에 집중', pair: '선택한 두 장 나란히 비교', tidy: '자리를 살려 전체 정리', handoff: '업무 순서대로 인계 보기', workbench: '주 작업과 참고 자료 함께 보기' }
      const options = ['keep', 'overview', 'focus', ...(body.visual.allowPair ? ['pair'] : []), ...body.visual.candidates]
      preview = { cue: body.cue, wide: body.wide, tall: body.tall, options, items: body.items.map((c, i) => ({ slot: String.fromCharCode(65 + i), ...c })),
        packet: { model, input: [{ role: 'user', content: [{ type: 'input_text', text: body.cue }, { type: 'input_json', data: {} }, { type: 'input_image', image_url: image, detail: 'low' }] }], questions: [{ choices: options.map(k => ({ value: names[k] })) }] } }
      return { status: 'prepared', ticket: 'a'.repeat(48), mode: 'on', expiresInMs: 60_000, preview }
    } })
  const all = n => n.kids.flatMap(k => [k, ...all(k)])
  const byId = id => all(root).filter(n => n.isConnected).find(n => n.getAttribute('data-testid') === 'joint-presentation-' + id)
  return { ui, byId, text: () => all(root).map(n => n.textContent).filter(Boolean).join('\n') }
}

test('the review names the company, its address and the button by the company that is really asked', async t => {
  const review = async provider => {
    const h = panelHost(provider)
    t.after(() => h.ui.close())
    assert.equal(h.ui.open('@desk'), true)
    h.byId('prepare').fire('click')
    for (let i = 0; i < 20 && !h.byId('confirm'); i++) await new Promise(r => setImmediate(r))
    assert.ok(h.byId('confirm'), h.text())
    return { text: h.text(), confirm: h.byId('confirm').textContent }
  }
  const gemini = await review('gemini')
  assert.equal(gemini.confirm, '동의하고 Gemini에 보내기')
  assert.match(gemini.text, /이 이미지에 보이는 자료의 글자도 Gemini로 전달됩니다\./)
  assert.ok(gemini.text.includes(`수신처: Gemini (${DECISION_PROVIDERS.gemini.endpoint})`))
  assert.doesNotMatch(gemini.text, /OpenAI|openai/)
  const openai = await review('openai')
  assert.equal(openai.confirm, '동의하고 OpenAI에 보내기')
  assert.match(openai.text, /이 이미지에 보이는 자료의 글자도 OpenAI로 전달됩니다\./)
  assert.ok(openai.text.includes(`수신처: OpenAI Decisions (${DECISION_PROVIDERS.openai.endpoint})`))
  assert.doesNotMatch(openai.text, /Gemini/)
})
