import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { openDecisionCredentialStore } from './egdesk-decision-credential.mjs'
import { createDecisionHttpHandler } from './egdesk-decision-http.mjs'
import { createDecisionProviderUi, decisionProviderUiEnabled } from './egdesk-decision-provider-ui.mjs'
import { createFallbackDecisionClient, nextKstMidnight } from './egdesk-decision-provider-fallback.mjs'
import { DecisionError } from './egdesk-decision-client.mjs'
import { decisionProviderView, decisionSettingsView, DECISION_PROVIDER_UI_TEXT } from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs'

const GKEY = 'AIzaSyntheticGeminiKey-0123456789abcd'
const FILEKEY = 'AIzaSyntheticFileKey-9876543210wxyz'
const OKEY = 'sk-proj-TESTKEY-0123456789abcdefWXYZ'

const req = (method, url, body) => { const r = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); r.method = method; r.url = url
  r.headers = { host: '127.0.0.1:39218', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }; r.socket = { remoteAddress: '127.0.0.1' }; return r }
const resp = () => ({ status: null, body: '', writeHead(s) { this.status = s }, end(b) { this.body = b ?? '' } })

function world(t, { fileKey = false, fallbackFlag = true, main = 'gemini', ui = true, verdict = 'verified', named = false } = {}) {
  const root = createPrivateQaTempDirectory('egdesk-l121-'); t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'settings'), logs = []
  const keyFile = path.join(root, 'gemini-decision-key.txt')
  if (fileKey) { writeFileSync(keyFile, `GEMINI_API_KEY=${FILEKEY}\n`, { mode: 0o600 }); chmodSync(keyFile, 0o600) }
  const open = provider => openDecisionCredentialStore({ dataDir, provider, log: m => logs.push(m), keyFile: provider === 'gemini' ? keyFile : null, keyFilePriority: ui })
  const stores = { gemini: open('gemini'), openai: open('openai') }
  const verified = []
  const verifiers = Object.fromEntries(['gemini', 'openai'].map(p => [p, async key => { verified.push([p, key]); return { status: verdict, retryable: false } }]))
  let clock = Date.UTC(2026, 11, 1, 0, 0, 0)
  const now = () => clock
  const calls = []
  const side = (provider, fail) => ({ provider, hasKey: () => stores[provider].getApiKey() !== null,
    client: { model: provider, decide: async r => { calls.push(provider); if (fail?.()) throw fail(); return { answers: {} } }, verifyKey: async () => ({ status: 'verified' }) } })
  let mainFail = null
  const fb = fallbackFlag ? createFallbackDecisionClient({ main: side(main, () => (mainFail ? mainFail() : null)), other: side(main === 'gemini' ? 'openai' : 'gemini'), now }) : null
  const providerUi = createDecisionProviderUi({ main, stores, verifiers, fallback: fb?.fallback ?? null, now })
  const handler = createDecisionHttpHandler({ store: stores[main], verifyKey: verifiers[main], model: 'm', ...(named ? { provider: main } : {}), ...(ui ? { providerUi } : {}) })
  const call = async (method, url, body) => { const res = resp(); await handler(req(method, url, body), res, new URL(url, 'http://127.0.0.1:39218')); return { status: res.status, raw: res.body, data: res.body ? JSON.parse(res.body) : null } }
  return { root, dataDir, keyFile, stores, verified, call, logs, fb, setMainFail: f => { mainFail = f }, tick: ms => { clock += ms }, now, calls }
}

test('flag word: only "on" turns it on', () => {
  assert.equal(decisionProviderUiEnabled({}), false); assert.equal(decisionProviderUiEnabled({ EGDESK_DECISION_PROVIDER_UI: 'yes' }), false)
  assert.equal(decisionProviderUiEnabled({ EGDESK_DECISION_PROVIDER_UI: 'on' }), true)
})

test('status block: fallback off (no key) / ready / active with reason and day pin; keys saved flags only', async t => {
  const w = world(t)
  let s = (await w.call('GET', '/decision/status')).data.providers
  assert.deepEqual(s.main, { provider: 'gemini', model: s.models.gemini }); assert.equal(s.fallback.state, 'off', 'the other provider has no key')
  assert.deepEqual(s.keys, { gemini: { saved: false, source: null }, openai: { saved: false, source: null } })
  assert.equal((await w.call('POST', '/decision/credential', { apiKey: OKEY, provider: 'openai' })).status, 200)
  s = (await w.call('GET', '/decision/status')).data.providers
  assert.equal(s.fallback.state, 'ready'); assert.deepEqual(s.keys.openai, { saved: true, source: 'saved' })
  w.setMainFail(() => new DecisionError('spend_limit_reached', 'x'))
  await w.fb.decide({ questions: [] })
  s = (await w.call('GET', '/decision/status')).data.providers
  assert.equal(s.fallback.state, 'active'); assert.equal(s.fallback.reason, 'spend_limit_reached'); assert.equal(s.fallback.until, nextKstMidnight(w.now()))
  w.tick(26 * 3600 * 1000)
  assert.equal((await w.call('GET', '/decision/status')).data.providers.fallback.state, 'active', 'L135: the pin ended but the main provider has not answered since (was ready by the 60 second rule)')
  w.setMainFail(null); await w.fb.decide({ questions: [] })
  assert.equal((await w.call('GET', '/decision/status')).data.providers.fallback.state, 'ready', 'after the main provider answers')
  const w2 = world(t, { fallbackFlag: false }); await w2.call('POST', '/decision/credential', { apiKey: OKEY, provider: 'openai' })
  assert.equal((await w2.call('GET', '/decision/status')).data.providers.fallback.state, 'off', 'fallback flag off: 꺼짐 even with a key')
})

test('a short limit shows its reason and a short until; no key value anywhere in the status', async t => {
  const w = world(t); await w.call('POST', '/decision/credential', { apiKey: OKEY, provider: 'openai' }); await w.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'gemini' })
  w.setMainFail(() => new DecisionError('rate_limited', 'x')); await w.fb.decide({ questions: [] })
  const out = await w.call('GET', '/decision/status')
  assert.equal(out.data.providers.fallback.reason, 'rate_limited'); assert.equal(out.data.providers.fallback.until, w.now() + 60_000)
  // the main provider's existing …last-4 hint is unchanged; the other provider shows only a saved flag
  for (const k of [OKEY, GKEY, 'WXYZ']) assert.ok(!out.raw.includes(k), `status has no key material (${k.slice(0, 4)})`)
})

test('Gemini key: saved from the screen path (0600, stored format), verified first, cleared; the other provider untouched', async t => {
  const w = world(t)
  await w.call('POST', '/decision/credential', { apiKey: OKEY, provider: 'openai' })
  const save = await w.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'gemini' })
  assert.equal(save.status, 200); assert.deepEqual(w.verified.at(-1), ['gemini', GKEY]); assert.ok(!save.raw.includes(GKEY))
  const file = path.join(w.dataDir, 'egdesk-decision-credential-gemini.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const saved = JSON.parse(readFileSync(file, 'utf8')); assert.deepEqual([saved.version, saved.provider, saved.apiKey], [1, 'gemini', GKEY])
  assert.deepEqual(readdirSync(w.dataDir).filter(n => n.includes('tmp-')), [])
  assert.equal(w.stores.openai.getApiKey(), OKEY)
  const del = await w.call('DELETE', '/decision/credential?provider=gemini')
  assert.equal(del.status, 200); assert.equal(del.data.providers.keys.gemini.saved, false); assert.equal(del.data.providers.keys.openai.saved, true)
  assert.equal(w.stores.openai.getApiKey(), OKEY); assert.throws(() => statSync(file))
})

test('a rejected Gemini key is not saved; a bad provider word is refused; a bad key shape is refused before any check', async t => {
  const w = world(t, { verdict: 'invalid_key' })
  const r = await w.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'gemini' })
  assert.equal(r.status, 422); assert.equal(r.data.code, 'DECISION_KEY_REJECTED'); assert.equal(w.stores.gemini.getApiKey(), null)
  assert.equal((await w.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'claude' })).data.code, 'DECISION_PROVIDER_INVALID')
  assert.equal((await w.call('POST', '/decision/credential', { apiKey: 'short', provider: 'gemini' })).data.code, 'DECISION_KEY_INVALID')
  assert.equal(w.verified.length, 1)
})

test('a key that is plainly another company\'s is not sent for a check and not saved; the answer says whose it looks like', async t => {
  const AUTHKEY = ['AQ', 'SyntheticAuthKey-0123456789abcdef'].join('.'), CLAUDEKEY = ['sk', 'ant', 'synthetic-0123456789abcdef'].join('-')
  const w = world(t)
  for (const [apiKey, provider, code] of [[GKEY, 'openai', 'DECISION_KEY_IS_GEMINI'], [AUTHKEY, 'openai', 'DECISION_KEY_IS_GEMINI'], [OKEY, 'gemini', 'DECISION_KEY_IS_OPENAI'],
    [OKEY, undefined, 'DECISION_KEY_IS_OPENAI'], [CLAUDEKEY, 'openai', 'DECISION_KEY_IS_OTHER'], [CLAUDEKEY, 'gemini', 'DECISION_KEY_IS_OTHER']]) {
    const r = await w.call('POST', '/decision/credential', { apiKey, ...(provider ? { provider } : {}) })
    assert.equal(r.status, 400); assert.equal(r.data.code, code); assert.ok(!r.raw.includes(apiKey))
  }
  assert.deepEqual(w.verified, [], 'no company received a key'); assert.deepEqual([w.stores.gemini.getApiKey(), w.stores.openai.getApiKey()], [null, null])
  assert.ok(!JSON.stringify(w.logs).includes('Synthetic'))
  // the right field, and a key whose shape says nothing, are checked by the company as before
  const plain = 'synthetic-key-of-an-unknown-shape-0123'
  for (const [apiKey, provider] of [[AUTHKEY, 'gemini'], [OKEY, 'openai'], [plain, 'openai'], [plain, 'gemini']]) assert.equal((await w.call('POST', '/decision/credential', { apiKey, provider })).status, 200)
  assert.deepEqual(w.verified, [['gemini', AUTHKEY], ['openai', OKEY], ['openai', plain], ['gemini', plain]])
})

test('one key field only: the field belongs to the company in use, and a plainly different key is not sent there', async t => {
  for (const [main, wrong, code] of [['openai', GKEY, 'DECISION_KEY_IS_GEMINI'], ['gemini', OKEY, 'DECISION_KEY_IS_OPENAI']]) {
    const w = world(t, { ui: false, main, named: true })
    const r = await w.call('POST', '/decision/credential', { apiKey: wrong })
    assert.deepEqual([r.status, r.data.code], [400, code]); assert.deepEqual(w.verified, []); assert.equal(w.stores[main].getApiKey(), null)
  }
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /createDecisionHttpHandler\(\{ store: decisionCredentials, provider: decisionProvider, /)
})

test('a Gemini key file wins and is never overwritten or removed; a saved key does not beat it', async t => {
  const w = world(t, { fileKey: true })
  assert.equal(w.stores.gemini.getApiKey(), FILEKEY)
  const s = (await w.call('GET', '/decision/status')).data.providers
  assert.deepEqual(s.keys.gemini, { saved: true, source: 'file' })
  const before = readFileSync(w.keyFile, 'utf8')
  const save = await w.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'gemini' })
  assert.equal(save.status, 409); assert.equal(save.data.code, 'DECISION_KEY_FILE_IN_USE'); assert.equal(w.verified.length, 0, 'not even sent for a check')
  assert.equal((await w.call('DELETE', '/decision/credential?provider=gemini')).data.code, 'DECISION_KEY_FILE_IN_USE')
  assert.equal(readFileSync(w.keyFile, 'utf8'), before); assert.equal(w.stores.gemini.getApiKey(), FILEKEY)
  // a saved JSON key from before the file existed: the file still wins after a restart
  const w2 = world(t); await w2.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'gemini' })
  writeFileSync(w2.keyFile, `GEMINI_API_KEY=${FILEKEY}\n`, { mode: 0o600 })
  const again = openDecisionCredentialStore({ dataDir: w2.dataDir, provider: 'gemini', keyFile: w2.keyFile, keyFilePriority: true, log: () => {} })
  assert.equal(again.getApiKey(), FILEKEY); assert.equal(again.source, 'file')
  const old = openDecisionCredentialStore({ dataDir: w2.dataDir, provider: 'gemini', keyFile: w2.keyFile, log: () => {} })
  assert.equal(old.getApiKey(), GKEY, 'without the flag the old rule holds: a saved key first'); assert.equal(old.source, 'saved')
})

test('without the provider block (flag off) the routes answer exactly as before', async t => {
  const off = world(t, { ui: false })
  const status = (await off.call('GET', '/decision/status')).data
  assert.ok(!('providers' in status)); assert.deepEqual(Object.keys(status), ['configured', 'store', 'keyHint', 'savedAt', 'model', 'budget', 'mode'])
  const r = await off.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'openai' })   // provider word ignored: the main store gets it
  assert.equal(r.status, 200); assert.equal(off.stores.gemini.getApiKey(), GKEY); assert.equal(off.stores.openai.getApiKey(), null)
  assert.ok(!('providers' in r.data))
  assert.equal((await off.call('DELETE', '/decision/credential?provider=openai')).status, 200); assert.equal(off.stores.gemini.getApiKey(), null)
  // a file key with the store opened as before (no priority) can still be replaced by a save
  const file = world(t, { fileKey: true, ui: false }); assert.equal((await file.call('POST', '/decision/credential', { apiKey: GKEY })).status, 200)
})

test('a key never reaches the log lines', async t => {
  const w = world(t, { fileKey: true }); await w.call('POST', '/decision/credential', { apiKey: OKEY, provider: 'openai' })
  await w.call('POST', '/decision/credential', { apiKey: GKEY, provider: 'gemini' }); await w.call('DELETE', '/decision/credential?provider=openai')
  const log = JSON.stringify(w.logs); for (const k of [OKEY, GKEY, FILEKEY]) assert.ok(!log.includes(k))
})

// ---- the line ----
const block = (fallback, keys = { gemini: { saved: true, source: 'saved' }, openai: { saved: false, source: null } }) =>
  ({ main: { provider: 'gemini', model: 'gemini-test' }, models: { gemini: 'gemini-test', openai: 'openai-test' }, fallback, keys })
test('the status line: 꺼짐 / 준비됨 / 지금 대체 중 with reason and time (KST)', () => {
  const T = Date.UTC(2026, 11, 1, 0, 0, 0)  // 09:00 KST 12-01
  assert.equal(decisionProviderView(block({ state: 'off', reason: null, until: null }), { now: T }).line, '주력 Gemini gemini-test · 대체 꺼짐 · Gemini 키 저장됨 · OpenAI 키 없음')
  assert.equal(decisionProviderView(block({ state: 'ready', reason: null, until: null }, { gemini: { saved: true, source: 'file' }, openai: { saved: true, source: 'saved' } }), { now: T }).line,
    '주력 Gemini gemini-test · 대체 준비됨 · Gemini 키 저장됨 · OpenAI 키 저장됨')
  assert.match(decisionProviderView(block({ state: 'active', reason: 'spend_limit_reached', until: nextKstMidnight(T) }), { now: T }).line, /대체 지금 대체 중 \(사용 한도, 내일 0시까지\)/)
  assert.match(decisionProviderView(block({ state: 'active', reason: 'rate_limited', until: T + 3600_000 + 30 * 60_000 }), { now: T }).line, /\(요청 한도, 오늘 10시 30분까지\)/)
  assert.match(decisionProviderView(block({ state: 'active', reason: null, until: null }), { now: T }).line, /\(잠시 동안\)/)
  assert.match(decisionProviderView(block({ state: 'active', reason: 'weird', until: null }), { now: T }).line, /\(오류, 잠시 동안\)/)
  assert.equal(decisionProviderView(null), null); assert.equal(decisionProviderView({ main: { provider: 'x' } }), null)
  const rows = decisionProviderView(block({ state: 'off' }, { gemini: { saved: true, source: 'file' }, openai: { saved: true, source: 'saved' } }), { now: T }).rows
  assert.deepEqual(rows.map(r => [r.provider, r.canSave, r.canDelete, r.fromFile]), [['gemini', false, false, true], ['openai', true, true, false]])
  assert.equal(rows[0].text, 'Gemini 키 저장됨 (키 파일)')
})
test('the view carries providers only when the status does; the text lives in one constant and has no em dash', () => {
  const plain = decisionSettingsView({ configured: true, mode: 'on', store: 'configured', keyHint: '…WXYZ', budget: null }, { connected: true })
  assert.ok(!('providers' in plain))
  assert.ok('providers' in decisionSettingsView({ configured: true, mode: 'on', store: 'configured', providers: block({ state: 'off' }) }, { connected: true }))
  const all = JSON.stringify(Object.values(DECISION_PROVIDER_UI_TEXT).map(v => typeof v === 'function' ? v('Gemini', true, true) : v))
  assert.ok(!all.includes('\u2014')); assert.ok(!/설정 파일|바꾸려면/.test(all), 'no hint about changing the main provider')
  assert.equal(DECISION_PROVIDER_UI_TEXT.deleteKey('Gemini'), 'Gemini 키 삭제')
})

test('the bridge wires the flag; the real-engine check lists it; no new bare timers or key reads in the module', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridge, /decisionProviderUiEnabled\(process\.env\)/); assert.match(bridge, /providerUi: decisionProviderUi/)
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_DECISION_PROVIDER_UI'/)
  const mod = readFileSync(new URL('./egdesk-decision-provider-ui.mjs', import.meta.url), 'utf8')
  assert.ok(!/getApiKey\(\)\s*[^!=\s]/.test(mod.replace(/getApiKey\(\) (!==|===) null/g, '')), 'the module only asks whether a key exists')
})

test('L135: while the other provider keeps answering the line stays active whatever the time; one main success makes it ready; a pin still shows its own until', async t => {
  const w = world(t); await w.call('POST', '/decision/credential', { apiKey: OKEY, provider: 'openai' })
  w.setMainFail(() => new DecisionError('invalid_key', 'x'))
  await w.fb.decide({ questions: [] })
  let f = (await w.call('GET', '/decision/status')).data.providers.fallback
  assert.equal(f.state, 'active'); assert.equal(f.reason, 'invalid_key'); assert.ok(f.until)
  w.tick(10 * 60_000)
  f = (await w.call('GET', '/decision/status')).data.providers.fallback
  assert.equal(f.state, 'active', 'minutes later, no main success since'); assert.equal(f.reason, 'invalid_key'); assert.equal(f.until, null); assert.equal(f.ongoing, true)
  await w.fb.decide({ questions: [] }); w.tick(10 * 60_000)
  assert.equal((await w.call('GET', '/decision/status')).data.providers.fallback.state, 'active', 'the latest call was answered by the other provider again')
  w.setMainFail(null); await w.fb.decide({ questions: [] }); w.tick(10 * 60_000)
  assert.equal((await w.call('GET', '/decision/status')).data.providers.fallback.state, 'ready', 'the main provider answered')
  // a day pin keeps its own until
  w.setMainFail(() => new DecisionError('spend_limit_reached', 'x')); await w.fb.decide({ questions: [] }); w.tick(3 * 60_000)
  f = (await w.call('GET', '/decision/status')).data.providers.fallback
  assert.equal(f.state, 'active'); assert.equal(f.until, nextKstMidnight(w.now() - 3 * 60_000)); assert.equal(f.ongoing, undefined)
  // the line: ongoing shows the reason without a time word
  const T = Date.UTC(2026, 11, 1, 1)
  const line = decisionProviderView({ main: { provider: 'gemini', model: 'm' }, models: {}, keys: { gemini: { saved: true, source: 'saved' }, openai: { saved: true, source: 'saved' } }, fallback: { state: 'active', reason: 'invalid_key', until: null, ongoing: true } }, { now: T }).line
  assert.match(line, /대체 지금 대체 중 \(키 오류\)/); assert.doesNotMatch(line, /잠시 동안/)
})

test('L135: the surface reads the status again when a turn ends on the account tab (no timer)', () => {
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(src, /const refreshDecisionOnTurnEnd = \(\) => \{[\s\S]{0,500}ended && activeTab === 'account' && decision\.loaded && decision\.status\?\.providers[\s\S]{0,80}void loadDecision\(\)/)
  assert.match(src, /const onCodexChange = \(\) => \{\n      refreshDecisionOnTurnEnd\(\);/)
})
