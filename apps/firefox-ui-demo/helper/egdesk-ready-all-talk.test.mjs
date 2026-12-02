// Round p READYALL: every talk capability is listed only while its flag is on AND decisions are usable; the screen derives its hidden controls from that list.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { procedureTalkEnabled } from '../overlay/resources/EGDeskProcedureView.sys.mjs'
import { memoAskTalkEnabled } from '../overlay/resources/EGDeskThreadRouting.sys.mjs'
import { showTalkEnabled } from '../overlay/resources/EGDeskShowByTalk.sys.mjs'
import { membershipTalkEnabled } from '../overlay/resources/EGDeskBoardMembership.sys.mjs'

const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')

test('decisions unusable: each talk capability is absent from the bridge list', () => {
  for (const name of ['procedureByTalk', 'chatSettingsTalk', 'boardMembershipByTalk', 'showByTalk', 'runProjectTalk', 'memoAskByTalk', 'boardBindByTalk']) {
    const line = server.split('\n').find(l => l.includes(`{ ${name}: true }`))
    assert.ok(line, name)
    assert.match(line, /decisionUsable\(\) \? \{/, `${name} needs decisionUsable() in front of the capability`)
  }
  assert.match(server, /const decisionUsable = \(\) => \{ try \{ const mode = bridgeSettings\.decisionContext\.mode; return \(mode === 'on' \|\| mode === 'advisory'\) && decisionConfigured\(\) === true \}/)
})

test('decisions unusable: the screen reads the list, so manual controls are visible (no capability = no talk flag)', () => {
  assert.equal(procedureTalkEnabled({ capabilities: { browserProcedures: true } }), false)
  assert.equal(memoAskTalkEnabled({ capabilities: {} }), false)
  assert.equal(showTalkEnabled({ capabilities: {} }), false)
  assert.equal(membershipTalkEnabled({ capabilities: {} }), false)
  assert.match(surface, /chatSettingsTalkUi: bridgeState\?\.capabilities\?\.chatSettingsTalk === true/)
  assert.match(surface, /runProjectTalkUi: bridgeState\?\.capabilities\?\.runProjectTalk === true/)
  // usable again: the next state read lists them and the same functions turn true
  assert.equal(procedureTalkEnabled({ capabilities: { browserProcedures: true, procedureByTalk: true } }), true)
  assert.equal(memoAskTalkEnabled({ capabilities: { memoAskByTalk: true } }), true)
})
