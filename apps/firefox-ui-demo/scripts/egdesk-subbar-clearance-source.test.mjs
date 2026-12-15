import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs'

// Round 20261215 R11 L5 (임시 이름: subbarClearanceForCard at function scope). The Focus View top clearance for the secondary chrome
// row (EGDESK_CARD_CHROME_SUBBAR on) used to spell the row heights (browser 32, memo 28, ontology 22, chat 40) twice in uc.js, once
// for 2-split and once for single Focus View, next to the chrome layer's own CARD_CHROME_*_SUBBAR_HEIGHT_PX. Now both places call one
// helper that asks the layer's resolveCardChromeSubbarHeight, so the layer and Focus View cannot drift apart. Flag off never calls it.

const HERE = path.dirname(fileURLToPath(import.meta.url))
const surfaceJs = readFileSync(path.join(HERE, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8')

function focusStageSyncFrameSource() {
  const start = surfaceJs.indexOf('  function focusStageSyncFrame(card, fullscreen, safe) {')
  assert.ok(start > 0, 'focusStageSyncFrame exists')
  const end = surfaceJs.indexOf('\n  }\n', start)
  assert.ok(end > start)
  return surfaceJs.slice(start, end + 4)
}
function helperSource() {
  const fn = focusStageSyncFrameSource()
  const start = fn.indexOf('    const subbarClearanceForCard = (targetCard) => {')
  assert.ok(start > 0, 'the helper is declared at function scope (4-space indent)')
  const end = fn.indexOf('\n    };\n', start)
  assert.ok(end > start)
  return fn.slice(start, end + 7)
}
function runHelper(module, targetCard) {
  const ctx = vm.createContext(module === undefined ? {} : { cardChromeLayerModule: module })
  vm.runInContext(`${helperSource()}\nglobalThis.__h = subbarClearanceForCard;`, ctx)
  return ctx.__h(targetCard)
}
const card = (cls, { head = false, subbarNodeHead = false } = {}) => ({
  classList: { contains: c => c === cls },
  _egdChromeSubbarNode: subbarNodeHead ? { classList: { contains: c => c === 'egd-codex-conversation-hud-head' } } : null,
  querySelector: sel => (head && sel === '.egd-codex-conversation-hud-head') ? {} : null,
})

test('R11 L5: the helper returns the chrome layer heights for each kind; chat only with its conversation head', () => {
  assert.equal(runHelper(CardChromeLayer, card('egd-browser-card')), CardChromeLayer.CARD_CHROME_BROWSER_SUBBAR_HEIGHT_PX)
  assert.equal(runHelper(CardChromeLayer, card('egd-memo-card')), CardChromeLayer.CARD_CHROME_MEMO_SUBBAR_HEIGHT_PX)
  assert.equal(runHelper(CardChromeLayer, card('egd-ontology-card')), CardChromeLayer.CARD_CHROME_ONTOLOGY_SUBBAR_HEIGHT_PX)
  assert.equal(runHelper(CardChromeLayer, card('egd-chat-card', { head: true })), CardChromeLayer.CARD_CHROME_CHAT_SUBBAR_HEIGHT_PX)
  assert.equal(runHelper(CardChromeLayer, card('egd-chat-card', { subbarNodeHead: true })), CardChromeLayer.CARD_CHROME_CHAT_SUBBAR_HEIGHT_PX)
  assert.equal(runHelper(CardChromeLayer, card('egd-chat-card')), 0, 'chat without a conversation head adds nothing')
  assert.equal(runHelper(CardChromeLayer, card('egd-settings-card')), 0)
  assert.equal(runHelper(CardChromeLayer, null), 0)
  // the values the old literals held are still what the layer says (so the refactor changed no number)
  assert.deepEqual(['browser', 'memo', 'ontology', 'chat'].map(k => CardChromeLayer.resolveCardChromeSubbarHeight(k)), [32, 28, 22, 40])
})

test('R11 L5: a sliced harness without cardChromeLayerModule gets 0 instead of a ReferenceError', () => {
  assert.equal(runHelper(undefined, card('egd-browser-card')), 0)
  assert.equal(runHelper(null, card('egd-browser-card')), 0)
})

test('R11 L5 (static): both Focus View places use the one helper; no subbar height literal is left in focusStageSyncFrame', () => {
  const fn = focusStageSyncFrameSource()
  assert.equal(fn.split('cardChromeLayerModule?.resolveCardChromeSubbarHeight').length - 1, 1, 'one call into the layer')
  assert.equal(fn.split('const subbarClearanceForCard').length - 1, 1, 'one helper')
  assert.match(fn, /const splitSubbarExtra = \(state\.cardChromeLayer\?\.isCardChromeSubbar\?\.\(\) === true\)\n\s+\? Math\.max\(subbarClearanceForCard\(card\), subbarClearanceForCard\(secondCard\)\)\n\s+: 0;/)
  assert.match(fn, /const focusSubbarExtra = \(state\.cardChromeLayer\?\.isCardChromeSubbar\?\.\(\) === true\)\n\s+\? subbarClearanceForCard\(card\)\n\s+: 0;/)
  assert.doesNotMatch(fn, /return (32|28|22|40);/)
  assert.doesNotMatch(fn, /\? (28|22|40)\n/)
})
