import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, realpathSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { AVATAR_PALETTE, OWNER_MAX, composeDeveloperInstructions, diffProfileBodies, normalizeProfileBody, openProfileStore, profileHash } from './egdesk-profile-store.mjs'
import { profileFormFromBody, validateProfileForm, PROFILE_OWNER_LIMIT } from '../overlay/resources/EGDeskChatState.sys.mjs'

// Round i (L65): Agent owner kept inside the profile body JSON; no schema change, no hash change for bodies without it.
const base = (extra = {}) => ({ name: '리오', avatar: { kind: 'emoji', value: '🦊', color: AVATAR_PALETTE[1] }, role: '회의 준비', ...extra })
function fixture(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-profile-owner-test-')
  const handles = []
  t.after(() => { for (const h of handles) h.close(); assert.equal(realpathSync.native(dataDir), dataDir); rmSync(dataDir, { recursive: true, force: true }) })
  return { dataDir, open: () => { const s = openProfileStore({ dataDir, ownerHash: 'local-desktop-v1' }); handles.push(s); return s } }
}

test('no owner: the canonical body and hash are exactly what they were before the field', () => {
  const body = normalizeProfileBody(base())
  assert.equal(Object.hasOwn(body, 'owner'), false)
  assert.equal(JSON.stringify(normalizeProfileBody(base({ owner: '' }))), JSON.stringify(body))
  assert.equal(JSON.stringify(normalizeProfileBody(base({ owner: '   ' }))), JSON.stringify(body))
  assert.equal(profileHash(base({ owner: null })), profileHash(base()))
})

test('owner is one trimmed line, appended last, and changes the hash', () => {
  const body = normalizeProfileBody(base({ owner: '  A사 ' }))
  assert.equal(body.owner, 'A사')
  assert.equal(Object.keys(body).at(-1), 'owner')
  assert.notEqual(profileHash(base({ owner: 'A사' })), profileHash(base()))
  assert.throws(() => normalizeProfileBody(base({ owner: 'A사\n개인' })), e => e.code === 'INVALID_PROFILE')
  assert.throws(() => normalizeProfileBody(base({ owner: 'x'.repeat(OWNER_MAX + 1) })), e => e.code === 'INVALID_PROFILE')
  assert.throws(() => normalizeProfileBody(base({ owner: 5 })), e => e.code === 'INVALID_PROFILE')
  assert.doesNotThrow(() => normalizeProfileBody(base({ owner: 'x'.repeat(OWNER_MAX) })))
})

test('owner never enters what the Agent is told (ownership is not instructions)', () => {
  assert.equal(composeDeveloperInstructions(base({ owner: 'A사' })), composeDeveloperInstructions(base()))
})

test('diff reports an owner change and nothing for equal bodies', () => {
  assert.deepEqual(diffProfileBodies(base(), base({ owner: '개인' })), [{ field: 'owner', before: '', after: '개인' }])
  assert.deepEqual(diffProfileBodies(base({ owner: '개인' }), base({ owner: '개인' })), [])
  assert.deepEqual(diffProfileBodies(base(), base()), [])
})

test('store: owner saves as a new revision, reads back, old revision unchanged, user_version stays 3', t => {
  const { dataDir, open } = fixture(t)
  const store = open()
  const created = store.createDraft(base())
  const saved = store.saveDraft(created.id, base({ owner: 'A사' }), 1)
  assert.equal(saved.revision, 2)
  assert.equal(store.getRevision(created.id, 2).body.owner, 'A사')
  assert.equal(Object.hasOwn(store.getRevision(created.id, 1).body, 'owner'), false)
  assert.equal(store.getRevision(created.id, 1).hash, created.hash)
  const same = store.saveDraft(created.id, base({ owner: 'A사' }), 2)
  assert.equal(same.unchanged, true)
  const cleared = store.saveDraft(created.id, base(), 2)
  assert.equal(Object.hasOwn(store.getRevision(created.id, cleared.revision).body, 'owner'), false)
  const files = readdirSync(dataDir).filter(name => /^profiles-.*\.sqlite$/.test(name))
  assert.equal(files.length, 1)
  const raw = new DatabaseSync(path.join(dataDir, files[0]), { readOnly: true })
  t.after(() => raw.close())
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, 3)
})

test('owner limit equals the store limit', () => { assert.equal(PROFILE_OWNER_LIMIT, OWNER_MAX) })

test('editor form: owner is kept through edits, added only when typed, absent bodies stay absent', () => {
  const withOwner = profileFormFromBody({ ...base(), owner: 'A사' })
  assert.equal(withOwner.owner, 'A사')
  const out = validateProfileForm({ ...withOwner, name: '리오' })
  assert.equal(out.ok, true, JSON.stringify(out.errors))
  assert.equal(out.body.owner, 'A사')
  const none = profileFormFromBody(base())
  assert.equal(Object.hasOwn(none, 'owner'), false)
  const plain = validateProfileForm(none)
  assert.equal(plain.ok, true)
  assert.equal(Object.hasOwn(plain.body, 'owner'), false)
  const typed = validateProfileForm({ ...none, owner: ' 개인 ' })
  assert.equal(typed.body.owner, '개인')
  const cleared = validateProfileForm({ ...withOwner, owner: '' })
  assert.equal(Object.hasOwn(cleared.body, 'owner'), false)
  const tooLong = validateProfileForm({ ...none, owner: 'x'.repeat(PROFILE_OWNER_LIMIT + 1) })
  assert.equal(tooLong.ok, false)
  assert.equal(tooLong.errors[0].field, 'owner')
  assert.equal(validateProfileForm({ ...none, owner: 'a\nb' }).ok, false)
  // the form body the editor sends is accepted by the store's own normalizer
  assert.equal(normalizeProfileBody(out.body).owner, 'A사')
})
