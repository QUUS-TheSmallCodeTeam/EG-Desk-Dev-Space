import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { DECISION_CREDENTIAL_FILE, GEMINI_DECISION_CREDENTIAL_FILE, GEMINI_PAID_DECISION_CREDENTIAL_FILE, createGeminiTierCredentialStore, decisionKeyHint, openDecisionCredentialStore, validDecisionApiKey } from './egdesk-decision-credential.mjs'

const KEY = 'sk-proj-TESTKEY-0123456789abcdefWXYZ'
const posixOnly = { skip: process.platform === 'win32' ? 'POSIX permissions' : false }

function fixture(t) {
  const root = createPrivateQaTempDirectory('egdesk-decision-credential-test-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'data')
  const logs = []
  const open = () => openDecisionCredentialStore({ dataDir, log: message => logs.push(message), now: () => 1_795_000_000_000 })
  const file = path.join(dataDir, DECISION_CREDENTIAL_FILE)
  const plant = (text, mode = 0o600) => { mkdirSync(dataDir, { recursive: true, mode: 0o700 }); writeFileSync(file, text, { mode }); chmodSync(file, mode) }
  return { root, dataDir, file, logs, open, plant }
}

test('key format and hint', () => {
  assert.equal(validDecisionApiKey(KEY), true)
  for (const bad of ['', 'short', 'has a space 0123456789abcdef', 'x'.repeat(513), 42, null, undefined]) assert.equal(validDecisionApiKey(bad), false)
  assert.equal(decisionKeyHint(KEY), '…WXYZ')
  assert.equal(decisionKeyHint('short'), null)
})

test('a saved key survives reopening, stays private and never reaches logs', posixOnly, t => {
  const { dataDir, file, logs, open } = fixture(t)
  const store = open()
  assert.equal(store.status, 'missing')
  assert.equal(store.getApiKey(), null)
  assert.equal(store.save(KEY), true)
  assert.equal(store.status, 'configured')
  assert.equal(store.hint(), '…WXYZ')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(dataDir).mode & 0o777, 0o700)
  const again = open()
  assert.equal(again.status, 'configured')
  assert.equal(again.getApiKey(), KEY)
  assert.equal(again.savedAt(), 1_795_000_000_000)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, provider: 'openai', apiKey: KEY, savedAt: 1_795_000_000_000 })
  assert.deepEqual(readdirSync(dataDir), [DECISION_CREDENTIAL_FILE])
  assert.equal(again.clear(), true)
  assert.equal(again.status, 'missing')
  assert.equal(open().getApiKey(), null)
  assert.ok(logs.every(line => !line.includes(KEY)))
})

test('an implausible key is refused with a fixed message', t => {
  const { open } = fixture(t)
  const store = open()
  for (const bad of ['', 'short', 'has a space 0123456789abcdef', 42]) {
    assert.throws(() => store.save(bad), error => error instanceof TypeError && error.message === 'Not a plausible decision model API key')
  }
  assert.equal(store.getApiKey(), null)
})

test('a damaged file is set aside and a newer version is left alone', posixOnly, t => {
  const { dataDir, file, logs, open, plant } = fixture(t)
  plant('not json')
  const recovered = open()
  assert.equal(recovered.status, 'recovered')
  assert.equal(recovered.getApiKey(), null)
  assert.ok(readdirSync(dataDir).some(name => name.startsWith(`${DECISION_CREDENTIAL_FILE}.corrupt-`)))
  plant(JSON.stringify({ version: 9, provider: 'openai', apiKey: KEY }))
  const newer = open()
  assert.equal(newer.status, 'unsupported')
  assert.equal(newer.writable, false)
  assert.equal(newer.save(KEY), false)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 9)
  assert.ok(logs.every(line => !line.includes(KEY)))
})

test('a group-readable file or a symlink is not trusted', posixOnly, t => {
  const { root, file, open, plant } = fixture(t)
  plant(JSON.stringify({ version: 1, provider: 'openai', apiKey: KEY, savedAt: 1 }), 0o644)
  const loose = open()
  assert.equal(loose.status, 'recovered')
  assert.equal(loose.getApiKey(), null)
  const elsewhere = path.join(root, 'elsewhere.json')
  writeFileSync(elsewhere, JSON.stringify({ version: 1, provider: 'openai', apiKey: KEY, savedAt: 1 }), { mode: 0o600 })
  rmSync(file, { force: true })
  symlinkSync(elsewhere, file)
  const linked = open()
  assert.equal(linked.getApiKey(), null)
  assert.notEqual(linked.status, 'configured')
})

test('a directory others can read keeps the decision model off', posixOnly, t => {
  const { dataDir, open } = fixture(t)
  mkdirSync(dataDir, { recursive: true, mode: 0o755 })
  chmodSync(dataDir, 0o755)
  const store = open()
  assert.equal(store.status, 'unavailable')
  assert.equal(store.writable, false)
  assert.equal(store.save(KEY), false)
  assert.equal(store.clear(), false)
})

test('default Gemini key file is found through a dataDir spelled with different case; symlinked key file is refused', posixOnly, t => {
  const root = createPrivateQaTempDirectory('egdesk-decision-keyfile-case-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const real = path.join(root, 'Data', 'settings')
  const wrong = path.join(root, 'data', 'settings')
  mkdirSync(real, { recursive: true, mode: 0o700 })
  let insensitive = true
  try { statSync(wrong) } catch { insensitive = false }
  const keyText = `GEMINI_API_KEY=${'A'.repeat(39)}\n`
  const name = 'gemini-decision-key.txt'
  if (insensitive) {
    writeFileSync(path.join(real, name), keyText, { mode: 0o600 }); chmodSync(path.join(real, name), 0o600)
    const store = openDecisionCredentialStore({ dataDir: wrong, provider: 'gemini', keyFileName: name, log: () => {} })
    assert.equal(store.status, 'configured')
    assert.equal(store.getApiKey(), 'A'.repeat(39))
  } else t.diagnostic('case-sensitive volume: case-mismatch part skipped')
  const linkDir = path.join(root, 'link-settings')
  mkdirSync(linkDir, { mode: 0o700 })
  const target = path.join(root, 'target.txt')
  writeFileSync(target, keyText, { mode: 0o600 })
  symlinkSync(target, path.join(linkDir, name))
  const refused = openDecisionCredentialStore({ dataDir: linkDir, provider: 'gemini', keyFileName: name, log: () => {} })
  assert.equal(refused.getApiKey(), null)
  // A user-provided non-canonical keyFile stays refused.
  if (insensitive) {
    const explicit = openDecisionCredentialStore({ dataDir: path.join(root, 'other'), provider: 'gemini', keyFile: path.join(wrong, name), log: () => {} })
    assert.equal(explicit.getApiKey(), null)
  }
})

test('gemini_paid uses its own 0600 file and never reads or overwrites a free keyFile', posixOnly, t => {
  const root = createPrivateQaTempDirectory('egdesk-gem-paid-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'settings')
  const PAID_KEY = 'egd-synthetic-gemini-paid-key-0001-PAID'
  const FREE_KEY = 'egd-synthetic-gemini-free-key-0002-FREE'
  const FILE_KEY = 'egd-synthetic-gemini-file-key-0003-FILE'
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  const keyFile = path.join(dataDir, 'gemini-decision-key.txt')
  writeFileSync(keyFile, `GEMINI_API_KEY=${FILE_KEY}\n`, { mode: 0o600 })
  chmodSync(keyFile, 0o600)

  const logs = []
  const paid = openDecisionCredentialStore({ dataDir, provider: 'gemini_paid', keyFile, keyFileName: 'gemini-decision-key.txt', keyFilePriority: true, log: m => logs.push(m), now: () => 1_796_000_000_000 })
  const free = openDecisionCredentialStore({ dataDir, provider: 'gemini', keyFile, keyFileName: 'gemini-decision-key.txt', keyFilePriority: true, log: m => logs.push(m), now: () => 1_796_000_000_100 })
  assert.equal(paid.status, 'missing')
  assert.equal(paid.getApiKey(), null, 'gemini_paid must never read the free keyFile')
  assert.equal(free.getApiKey(), FILE_KEY)
  assert.equal(free.source, 'file')

  assert.equal(paid.save(PAID_KEY), true)
  const paidFile = path.join(dataDir, GEMINI_PAID_DECISION_CREDENTIAL_FILE)
  assert.equal(statSync(paidFile).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(paidFile, 'utf8')), { version: 1, provider: 'gemini_paid', apiKey: PAID_KEY, savedAt: 1_796_000_000_000 })
  assert.equal(readFileSync(keyFile, 'utf8'), `GEMINI_API_KEY=${FILE_KEY}\n`, 'free keyFile untouched')
  assert.equal(openDecisionCredentialStore({ dataDir, provider: 'gemini_paid', log: () => {} }).getApiKey(), PAID_KEY)

  // Free JSON store stays completely separate from paid JSON store
  const dataDir2 = path.join(root, 'settings-no-file')
  const paid2 = openDecisionCredentialStore({ dataDir: dataDir2, provider: 'gemini_paid', log: () => {} })
  const free2 = openDecisionCredentialStore({ dataDir: dataDir2, provider: 'gemini', log: () => {} })
  assert.equal(paid2.save(PAID_KEY), true)
  assert.equal(free2.save(FREE_KEY), true)
  assert.deepEqual(readdirSync(dataDir2).sort(), [GEMINI_PAID_DECISION_CREDENTIAL_FILE, GEMINI_DECISION_CREDENTIAL_FILE].sort())
  assert.equal(paid2.clear(), true)
  assert.equal(paid2.getApiKey(), null)
  assert.equal(free2.getApiKey(), FREE_KEY)
  assert.ok(logs.every(line => !line.includes(PAID_KEY) && !line.includes(FREE_KEY) && !line.includes(FILE_KEY)))
})

test('createGeminiTierCredentialStore dynamically switches tiers and is strictly fail-closed', t => {
  const root = createPrivateQaTempDirectory('egdesk-gem-tier-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dataDir = path.join(root, 'settings')
  const PAID_KEY = 'egd-synthetic-gemini-paid-key-0001-PAID'
  const FREE_KEY = 'egd-synthetic-gemini-free-key-0002-FREE'
  const paidStore = openDecisionCredentialStore({ dataDir, provider: 'gemini_paid', log: () => {}, now: () => 1000 })
  const freeStore = openDecisionCredentialStore({ dataDir, provider: 'gemini', log: () => {}, now: () => 2000 })
  let tier = 'paid'
  const store = createGeminiTierCredentialStore({ paidStore, freeStore, getTier: () => tier })

  // Fail-closed: paid selected, only free saved → NEVER falls back to free
  assert.equal(freeStore.save(FREE_KEY), true)
  assert.equal(store.tier, 'paid')
  assert.equal(store.getApiKey(), null)
  assert.equal(store.hint(), null)
  assert.equal(store.status, 'missing')
  assert.equal(store.source, null)

  // Switch to free → immediately exposes free key without restart
  tier = 'free'
  assert.equal(store.tier, 'free')
  assert.equal(store.getApiKey(), FREE_KEY)
  assert.equal(store.hint(), '…FREE')
  assert.equal(store.savedAt(), 2000)
  assert.equal(store.status, 'configured')
  assert.equal(store.source, 'saved')

  // Fail-closed reverse: free cleared, paid saved → free NEVER falls back to paid
  assert.equal(freeStore.clear(), true)
  assert.equal(paidStore.save(PAID_KEY), true)
  assert.equal(store.getApiKey(), null)
  assert.equal(store.hint(), null)
  assert.equal(store.status, 'missing')

  // Switch to paid → immediately exposes paid key; unexpected tier defaults fail-closed to paid
  tier = 'paid'
  assert.equal(store.getApiKey(), PAID_KEY)
  assert.equal(store.hint(), '…PAID')
  assert.equal(store.savedAt(), 1000)
  tier = 'unexpected'
  assert.equal(store.tier, 'paid')
  assert.equal(store.getApiKey(), PAID_KEY)
})
