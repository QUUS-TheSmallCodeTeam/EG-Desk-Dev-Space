import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { openBridgeSettings } from './egdesk-bridge-settings.mjs'
import { createDecisionBudget } from './egdesk-decision-client.mjs'
import { createGeminiTierCredentialStore, openDecisionCredentialStore } from './egdesk-decision-credential.mjs'
import { createDecisionGeminiTier, createDecisionHttpHandler, decisionGeminiTierEnabled } from './egdesk-decision-http.mjs'

const KEY = 'sk-proj-TESTKEY-0123456789abcdefWXYZ'

function fakeRequest(method, url, body, headers = {}) {
  const raw = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = Readable.from(raw)
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:39218', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }
  req.socket = { remoteAddress: '127.0.0.1' }
  return req
}
function fakeResponse() {
  return { status: null, body: '', writeHead(status) { this.status = status }, end(body) { this.body = body ?? '' } }
}
function fixture(t, verdict = 'verified') {
  const root = createPrivateQaTempDirectory('egdesk-decision-http-test-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = openDecisionCredentialStore({ dataDir: path.join(root, 'data'), log: () => {} })
  const verified = []
  const verifyKey = async key => { verified.push(key); return { status: typeof verdict === 'function' ? verdict(key) : verdict, retryable: false } }
  const handler = createDecisionHttpHandler({ store, verifyKey, model: 'gpt-6-luna', budget: createDecisionBudget({ monthlyInputTokenCap: 1000 }) })
  const call = async (method, url, body, headers) => {
    const res = fakeResponse()
    const handled = await handler(fakeRequest(method, url, body, headers), res, new URL(url, 'http://127.0.0.1:39218'))
    return { handled, status: res.status, raw: res.body, data: res.body ? JSON.parse(res.body) : null }
  }
  return { store, verified, call }
}

test('status, verified save and removal never echo the key', async t => {
  const { store, verified, call } = fixture(t)
  const empty = await call('GET', '/decision/status')
  assert.equal(empty.status, 200)
  assert.equal(empty.data.configured, false)
  assert.equal(empty.data.store, 'missing')
  assert.equal(empty.data.model, 'gpt-6-luna')
  assert.equal(empty.data.budget.cap, 1000)
  const saved = await call('POST', '/decision/credential', { apiKey: KEY })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.configured, true)
  assert.equal(saved.data.keyHint, '…WXYZ')
  assert.equal(saved.data.verification, 'verified')
  assert.ok(!saved.raw.includes(KEY))
  assert.deepEqual(verified, [KEY])
  assert.equal(store.getApiKey(), KEY)
  const removed = await call('DELETE', '/decision/credential')
  assert.equal(removed.status, 200)
  assert.equal(removed.data.configured, false)
  assert.equal(store.getApiKey(), null)
})

test('a rejected key is not saved; an authenticated key without credits is saved and reported', async t => {
  const rejected = fixture(t, 'invalid_key')
  const response = await rejected.call('POST', '/decision/credential', { apiKey: KEY })
  assert.equal(response.status, 422)
  assert.equal(response.data.verification, 'invalid_key')
  assert.equal(rejected.store.getApiKey(), null)
  assert.ok(!response.raw.includes(KEY))
  const noCredit = fixture(t, 'no_credit')
  const kept = await noCredit.call('POST', '/decision/credential', { apiKey: KEY })
  assert.equal(kept.status, 200)
  assert.equal(kept.data.verification, 'no_credit')
  assert.equal(noCredit.store.getApiKey(), KEY)
})

test('bad input, foreign origins and other paths are refused without verification', async t => {
  const { verified, call } = fixture(t)
  assert.equal((await call('POST', '/decision/credential', { apiKey: 'short' })).status, 400)
  assert.equal((await call('POST', '/decision/credential', 'not json', { 'content-type': 'application/json' })).status, 400)
  assert.equal((await call('POST', '/decision/credential', JSON.stringify({ apiKey: KEY }), { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await call('PUT', '/decision/credential', { apiKey: KEY })).status, 405)
  assert.equal((await call('POST', '/decision/status', { apiKey: KEY })).status, 405)
  const foreign = await call('POST', '/decision/credential', { apiKey: KEY }, { origin: 'https://evil.example' })
  assert.equal(foreign.status, 403)
  assert.equal((await call('GET', '/decision/other')).handled, false)
  assert.deepEqual(verified, [])
})

test('decision mode: read, saved through the settings adapter, bad values refused, absent adapter answers 404', async t => {
  const root = createPrivateQaTempDirectory('egdesk-decision-mode-test-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = openDecisionCredentialStore({ dataDir: path.join(root, 'data'), log: () => {} })
  let value = null, fail = false
  const mode = { get mode() { return value ?? 'off' }, get saved() { return value !== null }, persisted: true,
    save: next => { if (fail) return false; value = next; return true } }
  let verificationCalls = 0
  const handler = createDecisionHttpHandler({ store, verifyKey: async () => { verificationCalls++; return { status: 'verified' } }, mode })
  const call = async (method, url, body, h = handler) => {
    const res = fakeResponse()
    const handled = await h(fakeRequest(method, url, body), res, new URL(url, 'http://127.0.0.1:39218'))
    return { handled, status: res.status, data: res.body ? JSON.parse(res.body) : null }
  }
  const first = await call('GET', '/decision/mode')
  assert.deepEqual(first.data, { mode: 'off', saved: false, persisted: true, modes: ['off', 'advisory', 'on'] })
  assert.equal((await call('GET', '/decision/status')).data.mode, 'off')
  const advisory = await call('POST', '/decision/mode', { mode: 'advisory' })
  assert.equal(advisory.status, 200)
  assert.equal(advisory.data.mode, 'advisory')
  assert.equal(advisory.data.saved, true)
  assert.equal((await call('GET', '/decision/status')).data.mode, 'advisory')
  assert.equal((await call('POST', '/decision/mode', { mode: 'always' })).status, 400)
  assert.equal((await call('DELETE', '/decision/mode')).status, 405)
  assert.equal((await call('POST', '/decision/mode', { mode: 'on' })).data.mode, 'on')
  assert.equal((await call('POST', '/decision/mode', { mode: 'off' })).data.mode, 'off')
  assert.equal((await call('POST', '/decision/mode', { mode: 'advisory' })).data.mode, 'advisory')
  assert.equal(verificationCalls, 0, 'status and all mode changes must not verify a key or contact a provider')
  fail = true
  const failed = await call('POST', '/decision/mode', { mode: 'on' })
  assert.equal(failed.status, 500)
  assert.equal(failed.data.mode, 'advisory')
  const bare = createDecisionHttpHandler({ store, verifyKey: async () => ({ status: 'verified' }) })
  assert.equal((await call('GET', '/decision/mode', undefined, bare)).status, 404)
  assert.equal((await call('GET', '/decision/status', undefined, bare)).data.mode, null)
})

test('a saved key is replaced only by a verified key; an unusable new key leaves it in place', async t => {
  const OLD_KEY = 'sk-proj-OLDKEY-0123456789abcdefWXYZ'
  for (const status of ['no_credit', 'spend_limit_reached', 'rate_limited', 'invalid_key', 'timeout', 'server_error']) {
    const f = fixture(t, status)
    assert.equal(f.store.save(OLD_KEY), true)
    const savedAt = f.store.savedAt()
    const response = await f.call('POST', '/decision/credential', { apiKey: KEY })
    assert.equal(response.status, 422, status)
    assert.equal(f.store.getApiKey(), OLD_KEY, status)
    assert.equal(f.store.savedAt(), savedAt, status)
    assert.ok(!response.raw.includes(KEY) && !response.raw.includes(OLD_KEY))
    if (['no_credit', 'spend_limit_reached', 'rate_limited'].includes(status)) assert.equal(response.data.code, 'DECISION_KEY_NOT_REPLACED')
  }
  const ok = fixture(t)
  ok.store.save(OLD_KEY)
  assert.equal((await ok.call('POST', '/decision/credential', { apiKey: KEY })).status, 200)
  assert.equal(ok.store.getApiKey(), KEY)
  // Entering the key that is already saved again still refreshes it, even when it has no credit.
  const same = fixture(t, 'no_credit')
  same.store.save(KEY)
  assert.equal((await same.call('POST', '/decision/credential', { apiKey: KEY })).status, 200)
})

test('geminiTier off-path: /decision/gemini-tier answers 404 and /decision/status omits geminiTier', async t => {
  assert.equal(decisionGeminiTierEnabled({}), false)
  assert.equal(decisionGeminiTierEnabled({ EGDESK_DECISION_GEMINI_TIER: 'true' }), false)
  assert.equal(decisionGeminiTierEnabled({ EGDESK_DECISION_GEMINI_TIER: 'on' }), true)
  const f = fixture(t)
  const st = await f.call('GET', '/decision/status')
  assert.equal(st.status, 200)
  assert.ok(!('geminiTier' in st.data))
  assert.equal((await f.call('GET', '/decision/gemini-tier')).status, 404)
  assert.equal((await f.call('POST', '/decision/gemini-tier', { tier: 'free' })).status, 404)
})

test('geminiTier routes: independent paid/free save & delete, manual switch, fail-closed status, file key protection, never leaks raw keys', async t => {
  const root = createPrivateQaTempDirectory('egdesk-http-tier-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'settings')
  const PAID_KEY = 'egd-synthetic-gemini-paid-key-0001-PAID'
  const FREE_KEY = 'egd-synthetic-gemini-free-key-0002-FREE'
  const FILE_KEY = 'egd-synthetic-gemini-file-key-0003-FILE'
  const settings = openBridgeSettings({ dataDir, log: () => {} })
  const paidStore = openDecisionCredentialStore({ dataDir, provider: 'gemini_paid', log: () => {} })
  const freeStore = openDecisionCredentialStore({ dataDir, provider: 'gemini', log: () => {} })
  const activeStore = createGeminiTierCredentialStore({ paidStore, freeStore, getTier: () => settings.decisionGeminiTier.tier })
  const verified = []
  let invalidations = 0, changes = 0
  const verifyKey = async key => { verified.push(key); return { status: 'verified', retryable: false } }
  const geminiTier = createDecisionGeminiTier({ settings: settings.decisionGeminiTier, paidStore, freeStore, verifyKey })
  const handler = createDecisionHttpHandler({
    store: activeStore, verifyKey, model: 'gemini-decision-1', mode: settings.decisionContext, geminiTier,
    boardPresentation: { invalidate: () => { invalidations++ }, settingsRevision: () => 'r'.repeat(64) },
    onSettingsChanged: () => { changes++ },
  })
  const call = async (method, url, body) => {
    const res = fakeResponse()
    const handled = await handler(fakeRequest(method, url, body), res, new URL(url, 'http://127.0.0.1:39218'))
    return { handled, status: res.status, raw: res.body, data: res.body ? JSON.parse(res.body) : null }
  }

  // Default tier is paid, both slots empty
  const initTier = await call('GET', '/decision/gemini-tier')
  assert.equal(initTier.status, 200)
  assert.deepEqual(initTier.data, {
    tier: 'paid', saved: false, persisted: true, tiers: ['paid', 'free'],
    keys: { paid: { saved: false, hint: null, source: null }, free: { saved: false, hint: null, source: null } },
  })

  // Save only free key while paid tier is active → status stays configured: false (fail-closed!)
  const saveFree = await call('POST', '/decision/credential', { apiKey: FREE_KEY, provider: 'gemini_free' })
  assert.equal(saveFree.status, 200)
  assert.equal(saveFree.data.configured, false, 'paid tier active with empty paid key must not fall back to free key')
  assert.equal(saveFree.data.geminiTier.keys.free.saved, true)
  assert.equal(saveFree.data.geminiTier.keys.free.hint, '…FREE')
  assert.equal(saveFree.data.geminiTier.keys.paid.saved, false)
  assert.ok(!saveFree.raw.includes(FREE_KEY))

  // Invalid tier and invalid method refused
  assert.equal((await call('POST', '/decision/gemini-tier', { tier: 'enterprise' })).data.code, 'DECISION_GEMINI_TIER_INVALID')
  assert.equal((await call('DELETE', '/decision/gemini-tier')).status, 405)
  assert.equal((await call('POST', '/decision/credential', { apiKey: PAID_KEY, provider: 'bogus' })).data.code, 'DECISION_PROVIDER_INVALID')

  // An OpenAI key in a Gemini slot is not sent to Gemini; the slot stays as it was
  const verifiedBefore = verified.length
  for (const provider of ['gemini_paid', 'gemini_free']) assert.equal((await call('POST', '/decision/credential', { apiKey: KEY, provider })).data.code, 'DECISION_KEY_IS_OPENAI')
  assert.equal(verified.length, verifiedBefore); assert.equal(paidStore.getApiKey(), null); assert.equal(freeStore.getApiKey(), FREE_KEY)

  // Switch to free → immediately configured with free key; board invalidated & settings notified
  const invBefore = invalidations, chgBefore = changes
  const toFree = await call('POST', '/decision/gemini-tier', { tier: 'free' })
  assert.equal(toFree.status, 200)
  assert.equal(toFree.data.tier, 'free')
  assert.equal(toFree.data.configured, true)
  assert.equal(toFree.data.keyHint, '…FREE')
  assert.equal(toFree.data.geminiTier.tier, 'free')
  assert.equal(activeStore.getApiKey(), FREE_KEY)
  assert.equal(invalidations, invBefore + 1)
  assert.equal(changes, chgBefore + 1)
  assert.ok(!toFree.raw.includes(FREE_KEY))

  // Save paid key independently while free is active → free stays active until switched
  const savePaid = await call('POST', '/decision/credential', { apiKey: PAID_KEY, provider: 'gemini_paid' })
  assert.equal(savePaid.status, 200)
  assert.equal(savePaid.data.keyHint, '…FREE')
  assert.equal(savePaid.data.geminiTier.keys.paid.saved, true)
  assert.equal(savePaid.data.geminiTier.keys.paid.hint, '…PAID')
  assert.ok(!savePaid.raw.includes(PAID_KEY) && !savePaid.raw.includes(FREE_KEY))

  // Switch back to paid → immediately switches to paid key
  const toPaid = await call('POST', '/decision/gemini-tier', { tier: 'paid' })
  assert.equal(toPaid.status, 200)
  assert.equal(toPaid.data.configured, true)
  assert.equal(toPaid.data.keyHint, '…PAID')
  assert.equal(activeStore.getApiKey(), PAID_KEY)

  // Delete paid key leaves free key untouched and paid tier fail-closed
  const delPaid = await call('DELETE', '/decision/credential?provider=gemini_paid')
  assert.equal(delPaid.status, 200)
  assert.equal(delPaid.data.configured, false)
  assert.equal(delPaid.data.geminiTier.keys.paid.saved, false)
  assert.equal(delPaid.data.geminiTier.keys.free.saved, true)
  assert.equal(freeStore.getApiKey(), FREE_KEY)

  // Key file protection on gemini_free: 409 DECISION_KEY_FILE_IN_USE without calling verifyKey, paid still writable
  const root2 = createPrivateQaTempDirectory('egdesk-http-file-')
  t.after(() => rmSync(root2, { recursive: true, force: true }))
  const dir2 = path.join(root2, 'settings')
  const keyFile = path.join(root2, 'gemini-decision-key.txt')
  writeFileSync(keyFile, `GEMINI_API_KEY=${FILE_KEY}\n`, { mode: 0o600 })
  chmodSync(keyFile, 0o600)
  const s2 = openBridgeSettings({ dataDir: dir2, log: () => {} })
  const p2 = openDecisionCredentialStore({ dataDir: dir2, provider: 'gemini_paid', log: () => {} })
  const f2 = openDecisionCredentialStore({ dataDir: dir2, provider: 'gemini', keyFile, keyFilePriority: true, log: () => {} })
  const a2 = createGeminiTierCredentialStore({ paidStore: p2, freeStore: f2, getTier: () => s2.decisionGeminiTier.tier })
  let verifyCalls2 = 0
  const v2 = async () => { verifyCalls2++; return { status: 'verified', retryable: false } }
  const h2 = createDecisionHttpHandler({ store: a2, verifyKey: v2, geminiTier: createDecisionGeminiTier({ settings: s2.decisionGeminiTier, paidStore: p2, freeStore: f2, verifyKey: v2 }) })
  const call2 = async (method, url, body) => { const res = fakeResponse(); await h2(fakeRequest(method, url, body), res, new URL(url, 'http://127.0.0.1:39218')); return { status: res.status, raw: res.body, data: res.body ? JSON.parse(res.body) : null } }
  assert.equal((await call2('POST', '/decision/credential', { apiKey: FREE_KEY, provider: 'gemini_free' })).status, 409)
  assert.equal((await call2('DELETE', '/decision/credential?provider=gemini_free')).data.code, 'DECISION_KEY_FILE_IN_USE')
  assert.equal(verifyCalls2, 0)
  assert.equal((await call2('POST', '/decision/credential', { apiKey: PAID_KEY, provider: 'gemini_paid' })).status, 200)
  assert.equal(verifyCalls2, 1)
  assert.equal(p2.getApiKey(), PAID_KEY)
  assert.equal(f2.getApiKey(), FILE_KEY)

  // Bridge wiring check
  const bridgeSrc = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(bridgeSrc, /decisionGeminiTierEnabled\(process\.env\)/)
  assert.match(bridgeSrc, /createGeminiTierCredentialStore\(/)
  assert.match(bridgeSrc, /geminiTier: decisionGeminiTier/)
  assert.match(bridgeSrc, /decisionGeminiTier: true/)
})

