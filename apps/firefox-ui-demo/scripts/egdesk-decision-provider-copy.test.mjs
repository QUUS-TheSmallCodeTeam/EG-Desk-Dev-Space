// L133 (flag EGDESK_DECISION_PROVIDER_UI): the decision model panel and the choice panel name the main provider.
// Off (no `providers` in the status): every sentence is the old one, byte for byte.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs'

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const T = AccountSettingsView.DECISION_PROVIDER_UI_TEXT
const providers = main => ({ main: { provider: main, model: `${main}-decision-1` }, models: { gemini: 'g', openai: 'o' }, fallback: { state: 'off', reason: null, until: null },
  keys: { gemini: { saved: true, source: 'saved' }, openai: { saved: false, source: null } } })
const view = (extra = {}) => AccountSettingsView.decisionSettingsView({ configured: true, mode: 'on', store: 'configured', keyHint: '…abcd', budget: null, ...extra }, { connected: true })
const OLD_OFF = '자동 선별에 OpenAI Decisions를 사용하지 않습니다.'
const OLD_SEND = '지원되는 요청에서 메시지와 후보 설명을 OpenAI에 보낼 수 있습니다. API 비용이 들 수 있으며, '

test('panel: Gemini main names Gemini in title, mode notes; no OpenAI credit note', () => {
  const v = view({ providers: providers('gemini') })
  assert.equal(v.title, '결정 모델 · Gemini')
  assert.equal(v.modes.find(m => m.value === 'off').note, '자동 선별에 Gemini를 사용하지 않습니다.')
  for (const value of ['advisory', 'on']) {
    const note = v.modes.find(m => m.value === value).note
    assert.ok(note.startsWith('지원되는 요청에서 메시지와 후보 설명을 Gemini에 보낼 수 있습니다. API 비용이 들 수 있으며, '), note)
    assert.ok(!/OpenAI/.test(note))
  }
  assert.ok(!/OpenAI/.test(v.modeNote), v.modeNote)
  assert.equal(v.creditNote, null)
  assert.match(v.providers.line, /^주력 Gemini gemini-decision-1 · 대체 꺼짐 · Gemini 키 저장됨 · OpenAI 키 없음$/)
})
test('panel: OpenAI main keeps the old words exactly (title gets OpenAI Decisions)', () => {
  const v = view({ providers: providers('openai') })
  assert.equal(v.title, '결정 모델 · OpenAI Decisions')
  assert.equal(v.modes.find(m => m.value === 'off').note, OLD_OFF)
  assert.deepEqual(v.modes.map(m => m.note), AccountSettingsView.DECISION_MODES.map(m => m.note))
  assert.equal(v.creditNote, AccountSettingsView.DECISION_CREDIT_NOTE)
  assert.equal(v.modeNote, AccountSettingsView.DECISION_MODES.find(m => m.value === 'on').note)
})
test('flag off (no providers block): same view bytes as before', () => {
  const v = view()
  assert.ok(!('title' in v) && !('providers' in v))
  assert.equal(JSON.stringify(v.modes), JSON.stringify(AccountSettingsView.DECISION_MODES.map(m => ({ ...m, selected: m.value === 'on' }))))
  assert.equal(v.creditNote, AccountSettingsView.DECISION_CREDIT_NOTE)
  assert.equal(AccountSettingsView.DECISION_SECTION_TITLE, '결정 모델 · OpenAI Decisions')
  assert.ok(AccountSettingsView.DECISION_MODES[1].note.startsWith(OLD_SEND))
  // a malformed block counts as absent
  assert.ok(!('title' in view({ providers: { main: { provider: 'x' } } })))
})
test('new words: one constant, particles right, no em dash, no new fact claims', () => {
  assert.equal(T.destinations.gemini, 'Gemini'); assert.equal(T.destinations.openai, 'OpenAI Decisions')
  assert.equal(T.unreachable('Gemini'), 'Gemini에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도할 수 있습니다.')
  assert.equal(T.unreachable('OpenAI Decisions'), 'OpenAI Decisions에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도할 수 있습니다.')
  assert.equal(T.settingsOpenFailed('OpenAI Decisions'), '설정의 계정 화면에서 OpenAI Decisions를 열 수 없습니다. 설정에서 직접 확인해 주세요. 대화에는 API 키를 입력하지 마세요.')
  assert.equal(T.settingsOpenFailed('Gemini'), '설정의 계정 화면에서 Gemini를 열 수 없습니다. 설정에서 직접 확인해 주세요. 대화에는 API 키를 입력하지 마세요.')
  assert.equal(T.modeSendNote('OpenAI'), OLD_SEND)
  assert.equal(T.modeOffNote('OpenAI Decisions'), OLD_OFF)
  assert.equal(T.destinationLine('OpenAI Decisions'), '수신처: OpenAI Decisions · 저장한 API 키 사용. 사용량에 따라 API 비용이 청구됩니다. 위 질문과 보기만 보내며, 대화 기록이나 자료는 보내지 않습니다.')
  const all = JSON.stringify([T.destinations, T.sectionTitle('Gemini'), T.modeOffNote('Gemini'), T.modeSendNote('Gemini'), T.settingsOpenFailed('Gemini'), T.unreachable('Gemini'), T.destinationLine('Gemini')])
  assert.ok(!all.includes('\u2014')); assert.ok(!/무료|학습|데이터 조건/.test(all))
})

// ---- choice panel (surface source, fake DOM) ----
function section(from, to) { const a = surface.indexOf(from), b = surface.indexOf(to, a + from.length); assert.ok(a >= 0 && b > a); return surface.slice(a, b) }
const source = section('  function openChatChoiceSettings(', '  function mountCodexHUD(')
const notices = []
function el(tag, props = {}, ...children) {
  return { tag, props, children: children.filter(x => x != null), textContent: '', hidden: false, disabled: false, focus() {}, replaceChildren(...n) { this.children = n },
    querySelector(s) { return this.find(s.match(/data-testid="([^"]+)"/)?.[1])[0] || null },
    find(id) { return [...(this.props.data?.testid === id ? [this] : []), ...this.children.flatMap(x => x.find?.(id) || [])] },
    get text() { return this.textContent + ' ' + this.children.map(x => typeof x === 'string' ? x : x.text).join(' ') },
    click() { this.props.onclick?.() }, type(v) { this.value = v }, addEventListener() {} }
}
const tick = () => new Promise(r => setImmediate(r))
async function drive({ status, reply, withView = true, openSettingsCalls = [] }) {
  const ctx = { boardNotice: m => notices.push(m), spawnSettingsCard: () => null, revealOpenCanvasCard() {}, state: {} }
  if (withView) ctx.AccountSettingsView = AccountSettingsView
  const mount = vm.runInNewContext(`${source}\nmountChatChoiceComposer`, ctx)
  const rev = 'a'.repeat(64)
  let n = 0
  const choice = mount({ el, readMode: async () => status(++n), postChoice: async () => reply, openSettings: (...a) => openSettingsCalls.push(a),
    makeController: () => new AbortController(), makeRequestId: () => 'choice-1' })
  const input = Object.assign(el('textarea'), { isConnected: true, value: '어느 쪽이 좋을까요?', dataset: {} })
  choice.attach({ input, readScope: () => ({ key: 'k', editKey: 'e', clientThreadId: 't', conversationId: 'c', profileId: 'p', question: input.value }), setDraft() {} })
  choice.sync(); choice.trigger.click()
  choice.panel.find('chat-choice-option').forEach((node, i) => node.props.oninput ? (node.value = ['가', '나'][i], node.props.oninput()) : null)
  return { choice, rev }
}
const find = (choice, id) => choice.panel.find(`chat-choice-${id}`)
async function review(provider, replyReason) {
  const rev = 'a'.repeat(64)
  const status = () => ({ configured: true, mode: 'on', boardRevision: rev, ...(provider ? { providers: providers(provider) } : {}) })
  const settingsCalls = []
  const { choice } = await drive({ status, reply: { status: 'manual', reason: replyReason }, openSettingsCalls: settingsCalls })
  find(choice, 'review')[0].click(); await tick(); await tick()
  const reviewText = choice.panel.text.replace(/\s+/g, ' ')
  find(choice, 'confirm')[0]?.click(); await tick(); await tick(); await tick()
  return { reviewText, outcome: find(choice, 'outcome')[0]?.text.replace(/\s+/g, ' ').trim(), settingsCalls, choice }
}
test('choice panel: Gemini main names Gemini in the destination line and the unreachable sentence', async () => {
  const r = await review('gemini', 'unreachable')
  assert.ok(r.reviewText.includes('수신처: Gemini · 저장한 API 키 사용. 사용량에 따라 API 비용이 청구됩니다.'), r.reviewText)
  assert.ok(!/OpenAI/.test(r.reviewText))
  assert.match(r.outcome, /^Gemini에 연결하지 못했습니다\./)
})
test('choice panel: OpenAI main and flag off keep the old sentences', async () => {
  for (const provider of ['openai', null]) {
    const r = await review(provider, 'unreachable')
    assert.ok(r.reviewText.includes('수신처: OpenAI Decisions · 저장한 API 키 사용. 사용량에 따라 API 비용이 청구됩니다. 위 질문과 보기만 보내며, 대화 기록이나 자료는 보내지 않습니다.'))
    assert.match(r.outcome, /^OpenAI Decisions에 연결하지 못했습니다\. 네트워크를 확인한 뒤 다시 시도할 수 있습니다\./)
  }
})
test('choice panel: the settings-open failure notice follows the provider word; no word gives the old text', () => {
  const run = provider => { notices.length = 0; vm.runInNewContext(`${source}\nopenChatChoiceSettings(${provider ? `'key', '${provider}'` : "'key'"})`, { boardNotice: m => notices.push(m), spawnSettingsCard: () => { throw new Error('x') }, AccountSettingsView }); return notices[0] }
  assert.equal(run('gemini'), '설정의 계정 화면에서 Gemini를 열 수 없습니다. 설정에서 직접 확인해 주세요. 대화에는 API 키를 입력하지 마세요.')
  assert.equal(run('openai'), '설정의 계정 화면에서 OpenAI Decisions를 열 수 없습니다. 설정에서 직접 확인해 주세요. 대화에는 API 키를 입력하지 마세요.')
  assert.equal(run(null), '설정의 계정 화면에서 OpenAI Decisions를 열 수 없습니다. 설정에서 직접 확인해 주세요. 대화에는 API 키를 입력하지 마세요.')
})
test('choice panel: without the settings module in scope (harness) the old text, no throw', async () => {
  const rev = 'a'.repeat(64)
  const { choice } = await drive({ status: () => ({ configured: true, mode: 'on', boardRevision: rev, providers: providers('gemini') }), reply: { status: 'manual', reason: 'unreachable' }, withView: false })
  find(choice, 'review')[0].click(); await tick(); await tick()
  assert.ok(choice.panel.text.includes('수신처: OpenAI Decisions'))
})
test('surface wiring: panel uses view.title; openSettings only gets a provider when the status had one; no bare timers added', () => {
  assert.match(surface, /view\.title \|\| AccountSettingsView\.DECISION_SECTION_TITLE/)
  assert.match(surface, /if \(item\.provider\) openSettings\('key', item\.provider\); else openSettings\('key'\);/)
  const sys = fs.readFileSync(new URL('../overlay/resources/EGDeskAccountSettingsView.sys.mjs', import.meta.url), 'utf8')
  assert.ok(!/(^|[^.\w])(setTimeout|clearTimeout|fetch)\(/.test(sys.replace(/\/\/.*$/gm, '')))
})
