import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as BA from '../overlay/resources/EGDeskBoardAgents.sys.mjs'

const body = (agents) => ({ version: 1, agenda: { id: 'b1', title: 'A', ...(agents === undefined ? {} : { agents }) }, cards: [{ id: 'c' }] })

test('flag reads only the bridge capability, default off', () => {
  assert.equal(BA.boardAgentsEnabled(null), false)
  assert.equal(BA.boardAgentsEnabled({}), false)
  assert.equal(BA.boardAgentsEnabled({ capabilities: {} }), false)
  assert.equal(BA.boardAgentsEnabled({ capabilities: { boardAgents: 'on' } }), false)
  assert.equal(BA.boardAgentsEnabled({ capabilities: { boardAgents: true } }), true)
})

test('addAgent puts {profileId, scope:board}, keeps the rest, never mutates', () => {
  const b = body()
  const frozen = structuredClone(b)
  const r = BA.addAgent(b, 'p1')
  assert.equal(r.changed, true)
  assert.deepEqual(r.body.agenda.agents, [{ profileId: 'p1', scope: 'board' }])
  assert.deepEqual(r.body.cards, b.cards)
  assert.deepEqual(b, frozen)
})

test('same Agent is never added twice, other Agents are', () => {
  let r = BA.addAgent(body(), 'p1')
  const dup = BA.addAgent(r.body, 'p1')
  assert.equal(dup.changed, false); assert.equal(dup.reason, 'duplicate')
  assert.equal(dup.body, r.body)
  r = BA.addAgent(r.body, 'p2')
  assert.deepEqual(r.body.agenda.agents.map(a => a.profileId), ['p1', 'p2'])
})

test('invalid input is refused', () => {
  assert.equal(BA.addAgent(body(), '').reason, 'invalid')
  assert.equal(BA.addAgent(body(), 7).reason, 'invalid')
  assert.equal(BA.addAgent(body(), 'p', 'sideways').reason, 'invalid')
  assert.equal(BA.addAgent(null, 'p').reason, 'invalid')
  assert.equal(BA.addAgent({ cards: [] }, 'p').reason, 'invalid')
  assert.equal(BA.addAgent({ agenda: [] }, 'p').reason, 'invalid')
})

test('setAgentScope changes one Agent among four scopes only', () => {
  const start = BA.addAgent(BA.addAgent(body(), 'p1').body, 'p2').body
  for (const scope of ['up', 'down', 'tree']) {
    const r = BA.setAgentScope(start, 'p1', scope)
    assert.equal(r.changed, true)
    assert.deepEqual(r.body.agenda.agents, [{ profileId: 'p1', scope }, { profileId: 'p2', scope: 'board' }])
  }
  assert.equal(BA.setAgentScope(start, 'p1', 'board').reason, 'same')
  assert.equal(BA.setAgentScope(start, 'zz', 'up').reason, 'missing')
  assert.equal(BA.setAgentScope(start, 'p1', 'all').reason, 'invalid')
  assert.deepEqual(BA.BOARD_AGENT_SCOPES, ['board', 'up', 'down', 'tree'])
})

test('removeAgent takes one out and leaves the rest', () => {
  const start = BA.addAgent(BA.addAgent(body(), 'p1').body, 'p2').body
  const r = BA.removeAgent(start, 'p1')
  assert.deepEqual(r.body.agenda.agents, [{ profileId: 'p2', scope: 'board' }])
  assert.equal(BA.removeAgent(r.body, 'p1').reason, 'missing')
  assert.deepEqual(BA.removeAgent(r.body, 'p2').body.agenda.agents, [])
})

test('normalizeAgents repairs a stored list: duplicates, junk, missing scope', () => {
  assert.deepEqual(BA.normalizeAgents([{ profileId: 'a', scope: 'tree' }, { profileId: 'a', scope: 'up' }, null, { profileId: '' }, { profileId: 'b' }, { profileId: 'c', scope: 'x' }]),
    [{ profileId: 'a', scope: 'tree' }, { profileId: 'b', scope: 'board' }, { profileId: 'c', scope: 'board' }])
  assert.deepEqual(BA.normalizeAgents(undefined), [])
  assert.deepEqual(BA.agentsOf({}), [])
})

test('regionAtPoint: smallest containing region wins; none outside', () => {
  const regions = [
    { id: 'p', boardId: 'parent', x: 0, y: 0, width: 1000, height: 800 },
    { id: 'c', boardId: 'child', x: 100, y: 100, width: 300, height: 200 },
    { id: 'z', boardId: 'bad', x: 0, y: 0, width: 0, height: 10 },
  ]
  assert.equal(BA.regionAtPoint({ x: 150, y: 150 }, regions).boardId, 'child')
  assert.equal(BA.regionAtPoint({ x: 600, y: 600 }, regions).boardId, 'parent')
  assert.equal(BA.regionAtPoint({ x: 1500, y: 5 }, regions), null)
  assert.equal(BA.regionAtPoint({ x: NaN, y: 5 }, regions), null)
  assert.equal(BA.regionAtPoint({ x: 1, y: 1 }, []), null)
  assert.equal(BA.regionAtPoint({ x: 1, y: 1 }, null), null)
})

test('drag payload round trips and refuses foreign text', () => {
  assert.equal(BA.readDragPayload(BA.dragPayload('p1')), 'p1')
  assert.equal(BA.readDragPayload('hello'), null)
  assert.equal(BA.readDragPayload('{"kind":"other","profileId":"p"}'), null)
})

test('initial circle text', () => {
  assert.equal(BA.agentInitial('minsoo'), 'M')
  assert.equal(BA.agentInitial('  가나'), '가')
  assert.equal(BA.agentInitial(''), '?')
})

test('every new human-facing word is in BOARD_AGENT_TEXT and the four scopes are named', () => {
  assert.deepEqual(Object.keys(BA.BOARD_AGENT_TEXT.scopeLabels), BA.BOARD_AGENT_SCOPES)
  for (const value of [BA.BOARD_AGENT_TEXT.scopeMenuTitle, BA.BOARD_AGENT_TEXT.remove, BA.BOARD_AGENT_TEXT.ownerLabel]) assert.ok(value)
})

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const bridge = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8')
const fnBody = (name) => { const at = surface.indexOf('function ' + name + '('); assert.ok(at > 0, name); return surface.slice(at, at + 1100) }

test('flag off: every surface entry point returns before it draws, saves or listens', () => {
  assert.match(surface, /EGDeskBoardAgents\.sys\.mjs/)
  assert.match(fnBody('boardAgentsOn'), /state\.codex\?\.boardAgentsUi === true/)
  assert.match(fnBody('buildBoardAgentRailStrip'), /if \(!boardAgentsOn\(\)\) return null;\s+installBoardAgentDrop\(\)/)
  assert.match(fnBody('commitBoardAgents'), /if \(!boardAgentsOn\(\)/)
  assert.match(fnBody('syncBoardRegionAgents'), /if \(!boardAgentsOn\(\)\) return;/)
  assert.match(fnBody('syncBoardRegionMarks'), /typeof boardAgentsOn === 'function' && boardAgentsOn\(\)\) syncBoardRegionAgents/)
  assert.match(fnBody('toggleBoardAgentMenu'), /!boardAgentsOn\(\)\) return null/)
  // listeners exist only inside installBoardAgentDrop, which only the flag-on rail strip calls, and each one re-checks the flag
  assert.equal((surface.match(/installBoardAgentDrop\(\)/g) || []).length, 2) // definition + the one call
  const drop = surface.slice(surface.indexOf('function installBoardAgentDrop'), surface.indexOf('function buildBoardAgentRailStrip'))
  assert.equal((drop.match(/if \(!boardAgentsOn\(\) \|\| !ours\(ev\)\) return;/g) || []).length, 2)
  // the owner row in the editor and detail view
  assert.equal((surface.match(/typeof boardAgentsOn === 'function' && boardAgentsOn\(\) \? /g) || []).length, 2)
})

test('flag off: the capability reaches the screen only from the bridge flag, off by default', () => {
  assert.match(bridge, /process\.env\.EGDESK_BOARD_AGENTS === 'on' \? \{ boardAgents: true \}/)
  assert.deepEqual(BA.BOARD_AGENTS_FLAG, 'EGDESK_BOARD_AGENTS')
  // the rail strip and the region circles are the only new UI; DM start is untouched
  assert.match(surface, /onclick: \(\) => codexBridge\.createThread\('dm', \{ openConversation: true \}\)/)
})

test('placing an Agent uses the existing Board save path and leaves canvas edits unsaved', () => {
  const body = fnBody('commitBoardAgents') + surface.slice(surface.indexOf('function commitBoardAgents') + 700, surface.indexOf('function commitBoardAgents') + 1700)
  assert.match(body, /writeAgendaStoreAndSync\(store\)/)
  assert.match(body, /syncBoardToStore\(id, snapshot, meta\.title\)/)
  assert.doesNotMatch(body, /serializeAgendaSnapshot|saveCurrentAgendaState/)
})

test('fake Board store: drop twice, rescope, remove; saved shape is what the Desk store contract asks', () => {
  const saved = new Map()
  const saveBoard = (id, snap) => { const agents = snap.agenda.agents; assert.ok(Array.isArray(agents)); assert.equal(new Set(agents.map(a => a.profileId)).size, agents.length); for (const a of agents) assert.ok(BA.BOARD_AGENT_SCOPES.includes(a.scope)); saved.set(id, structuredClone(snap)) }
  let current = body()
  const apply = (r) => { if (r.changed) { current = r.body; saveBoard('b1', current) } return r }
  apply(BA.addAgent(current, 'p1')); apply(BA.addAgent(current, 'p1')); apply(BA.addAgent(current, 'p2'))
  assert.equal(saved.get('b1').agenda.agents.length, 2)
  apply(BA.setAgentScope(current, 'p2', 'tree'))
  assert.deepEqual(saved.get('b1').agenda.agents[1], { profileId: 'p2', scope: 'tree' })
  apply(BA.removeAgent(current, 'p1'))
  assert.deepEqual(saved.get('b1').agenda.agents, [{ profileId: 'p2', scope: 'tree' }])
  assert.equal(saved.get('b1').agenda.parentBoardId, undefined) // never invents a parent
})
