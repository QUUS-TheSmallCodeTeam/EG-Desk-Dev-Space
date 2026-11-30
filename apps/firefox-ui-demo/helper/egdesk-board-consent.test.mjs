import assert from 'node:assert/strict'
import { rmSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import * as BC from '../overlay/resources/EGDeskBoardConsent.sys.mjs'

const runtimeSrc = readFileSync(new URL('./codex-chat-runtime.mjs', import.meta.url), 'utf8')
const body = (id, consent) => ({ version: 1, agenda: { id, title: id, ...(consent ? { consent } : {}) }, cards: [], shapes: [] })
const allows = (desk, b, feature, ctx = {}) => CodexChatRuntime.prototype.boardConsentAllows.call({ decisionContext: { placeSource: () => desk } }, b, ctx, feature)
const withFlag = (value, fn) => { const old = process.env.EGDESK_BOARD_CONSENT; if (value === undefined) delete process.env.EGDESK_BOARD_CONSENT; else process.env.EGDESK_BOARD_CONSENT = value; try { return fn() } finally { if (old === undefined) delete process.env.EGDESK_BOARD_CONSENT; else process.env.EGDESK_BOARD_CONSENT = old } }

test('six features are classified; only the ones whose meaning survives a Board can be turned on', () => {
  assert.deepEqual(BC.BOARD_CONSENT_ORDER, ['nunchiBrowser', 'decisionFirst', 'topicReuse', 'topicSave', 'pastSpeech', 'evidenceRead'])
  assert.deepEqual(BC.BOARD_CONSENT_ENABLEABLE, ['nunchiBrowser', 'decisionFirst', 'pastSpeech']) // round l (L106): pastSpeech joined (Board+room+Agent scope, L87)
  for (const id of ['topicReuse', 'topicSave', 'evidenceRead']) assert.ok(BC.BOARD_CONSENT_FEATURES[id].reason.length > 10)
  assert.deepEqual(Object.keys(BC.BOARD_CONSENT_TEXT.labels), BC.BOARD_CONSENT_ENABLEABLE)
})

test('capability: only a literal true', () => {
  assert.equal(BC.boardConsentEnabled(null), false)
  assert.equal(BC.boardConsentEnabled({ capabilities: { boardConsent: 'on' } }), false)
  assert.equal(BC.boardConsentEnabled({ capabilities: { boardConsent: true } }), true)
})

test('setConsentFeature stores agenda.consent, never mutates, removes an empty consent, refuses features that stay off', () => {
  const b = body('b1'), frozen = structuredClone(b)
  const on = BC.setConsentFeature(b, 'decisionFirst', true, 5)
  assert.deepEqual(on.body.agenda.consent, { features: ['decisionFirst'], grantedAt: 5 })
  assert.deepEqual(b, frozen)
  const two = BC.setConsentFeature(on.body, 'nunchiBrowser', true, 6)
  assert.deepEqual(two.body.agenda.consent.features, ['nunchiBrowser', 'decisionFirst'])
  assert.equal(BC.setConsentFeature(two.body, 'decisionFirst', true).reason, 'same')
  const off = BC.setConsentFeature(BC.setConsentFeature(two.body, 'decisionFirst', false).body, 'nunchiBrowser', false)
  assert.deepEqual(off.body, b)
  for (const f of ['topicReuse', 'topicSave', 'evidenceRead', 'nope']) assert.equal(BC.setConsentFeature(b, f, true).changed, false)
  assert.equal(BC.setConsentFeature({ cards: [] }, 'decisionFirst', true).reason, 'invalid')
  // a saved body that names a feature that stays off reads as not consented
  assert.deepEqual(BC.consentFeaturesOf(body('x', { features: ['topicSave', 'pastSpeech', 'decisionFirst'], grantedAt: 1 })), ['decisionFirst', 'pastSpeech'])
  assert.deepEqual(BC.consentFeaturesOf(body('x', { features: ['topicSave', 'evidenceRead', 'decisionFirst'], grantedAt: 1 })), ['decisionFirst'])
})

test('Desk store keeps agenda.consent and the helper reads it per Board (flag, other Board, no consent, unknown Board)', t => {
  const dir = createPrivateQaTempDirectory('egdesk-board-consent-')
  const desk = openDeskStore({ dataDir: dir, ownerScope: 'test' })
  t.after(() => { try { desk.close?.() } catch {} rmSync(dir, { recursive: true, force: true }) })
  desk.saveBoard('A', { body: body('A', { features: ['decisionFirst'], grantedAt: 1 }), expectedRevision: null })
  desk.saveBoard('B', { body: body('B'), expectedRevision: null })
  desk.saveBoard('C', { body: body('C', { features: ['nunchiBrowser'], grantedAt: 1 }), expectedRevision: null })
  assert.equal(desk.pragma?.('user_version') ?? 4, 4)
  withFlag('on', () => {
    assert.equal(allows(desk, { boardId: 'A' }, 'decisionFirst'), true)
    assert.equal(allows(desk, { boardId: 'A' }, 'nunchiBrowser'), false) // only the listed feature
    assert.equal(allows(desk, { boardId: 'B' }, 'decisionFirst'), false) // another Board never inherits
    assert.equal(allows(desk, { boardId: 'C' }, 'decisionFirst'), false)
    assert.equal(allows(desk, { boardId: 'C' }, 'nunchiBrowser'), true)
    assert.equal(allows(desk, { boardId: 'missing' }, 'decisionFirst'), false)
    assert.equal(allows(desk, {}, 'decisionFirst'), false) // a DM has no Board id
    assert.equal(allows(desk, { boardId: 'A' }, 'topicSave'), false)
    assert.equal(allows(desk, { boardId: 'A' }, 'decisionFirst', { stateless: true }), false)
    assert.equal(allows(desk, { boardId: 7 }, 'decisionFirst'), false)
  })
  for (const flag of [undefined, 'off', '1']) withFlag(flag, () => assert.equal(allows(desk, { boardId: 'A' }, 'decisionFirst'), false)) // flag off: as before
  withFlag('on', () => assert.equal(CodexChatRuntime.prototype.boardConsentAllows.call({ decisionContext: { placeSource: () => ({ board: () => { throw new Error('x') } }) } }, { boardId: 'A' }, {}, 'decisionFirst'), false))
})

test('the four features with a DM-only meaning keep their Board checks untouched; the two enabled ones check consent only for Board turns', () => {
  for (const frag of ['context.board || body.boardId != null ||\n          Object.hasOwn(context, \'boardActor\') || setup?.mode() !== \'on\'', 'context.board || body.boardId != null || Object.hasOwn(context,\'boardActor\') || typeof this.store?.speechSource', 'context.board || body.boardId != null || Object.hasOwn(context, \'boardActor\') || !context.profileRun?.binding?.profileId'])
    assert.ok(runtimeSrc.includes(frag), frag)
  assert.ok(!/boardConsentAllows\(body, context, '(topic|evidence)/.test(runtimeSrc))
  assert.match(runtimeSrc, /\(!context\.board && body\.boardId == null\) \|\| this\.boardConsentAllows\(body, context, 'nunchiBrowser'\)/)
  assert.match(runtimeSrc, /context\.peerDispatch \|\| \(\(context\.board \|\| body\.boardId != null\) && !this\.boardConsentAllows\(body, context, 'decisionFirst'\)\)/)
})

test('surface: menu item and capability field are behind boardConsentUi', () => {
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  assert.match(surface, /boardConsentOn === 'function' && boardConsentOn\(\) \? item\(BoardConsent\.BOARD_CONSENT_TEXT\.menu/)
  assert.match(surface, /function boardConsentOn\(\) \{ return state\.codex\?\.boardConsentUi === true; \}/)
  assert.equal((surface.match(/\.\.\.bridgeBoardConsentField\(bridgeState\)/g) || []).length, 2)
  assert.ok(!/['"`]브라우저 눈치 판정|결정 모델 빠른 경로['"`]/.test(surface), 'new words live only in EGDeskBoardConsent.sys.mjs')
})
