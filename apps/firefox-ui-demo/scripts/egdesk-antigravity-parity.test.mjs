import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { windowLogRoomName, windowLogRunRoomName } from '../helper/egdesk-ontology-window-log.mjs'
import { boardDeliveryIntent, classifyBoardDelivery } from '../overlay/resources/EGDeskBoardThread.sys.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const surfaceJs = readFileSync(path.join(REPO_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8')

test('1. Ontology window log names untitled Antigravity rooms as Antigravity (never blank)', () => {
  assert.equal(windowLogRoomName({ title: '', engineId: 'antigravity' }), 'Antigravity')
  assert.equal(windowLogRoomName({ title: '', engineId: 'claude' }), 'Claude')
  assert.equal(windowLogRoomName({ title: '', engineId: 'codex' }), 'Codex')
  assert.equal(
    windowLogRunRoomName({
      run: { clientThreadId: 'thread-agy-1', engine: { id: 'antigravity' } },
      titleOf: () => '',
    }),
    'Antigravity',
  )
})

test('2. BoardThread delivery classifies and labels Antigravity rooms as Antigravity (never Codex)', () => {
  const classified = classifyBoardDelivery({
    message: '@Antigravity 요약해줘',
    members: [{ kind: 'user', label: '나', role: 'owner' }],
    engine: 'antigravity',
  })
  assert.equal(classified.route, 'room')
  assert.equal(classified.explicitEngine, true)

  const intent = boardDeliveryIntent(
    { id: 'room-1', type: 'group', engineId: 'antigravity', members: [] },
    '안녕하세요',
    { engine: 'antigravity' },
  )
  assert.equal(intent.ok, true)
  assert.equal(intent.recipients.length, 1)
  assert.equal(intent.recipients[0].engine, 'antigravity')
  assert.equal(intent.recipients[0].label, 'Antigravity')
})

test('3. Surface send path preserves Antigravity follow-up routing, authorName, and omits Codex contextCapabilities/contextResolution', () => {
  assert.ok(
    surfaceJs.includes(": ['codex', 'claude', 'antigravity'].includes(activeThread?.engineId) ? activeThread.engineId"),
    'follow-up sends keep activeThread.engineId when bound to antigravity',
  )
  assert.ok(
    surfaceJs.includes("engineId === 'antigravity' ? (ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity') : 'Codex'"),
    'registerPending stamps Antigravity authorName on Antigravity runs',
  )
  assert.ok(
    surfaceJs.includes("runtimeConfig.contextCapabilities = engineId === 'antigravity' ? null"),
    'fresh Antigravity sends never attach Codex contextCapabilities before activeThread refreshes',
  )
  assert.ok(
    surfaceJs.includes("runtimeConfig.contextResolution = (engineId === 'claude' || engineId === 'antigravity') ? null"),
    'Antigravity sends never attach Codex contextResolution',
  )
  assert.ok(
    surfaceJs.includes("const contextResolution = (engine === 'claude' || engine === 'antigravity') ? null"),
    'boardComposerDelivery omits Codex contextResolution for Antigravity',
  )
})

test('4. Surface working bubble & Agent Peek recognize Antigravity natively even if Codex is offline', () => {
  assert.ok(
    surfaceJs.includes("const activeEngineLabel = activeEngine.engineId === 'claude' ? 'Claude'")
      && surfaceJs.includes("activeEngine.engineId === 'antigravity' ? (ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity') : 'Codex'"),
    'activeEngineLabel resolves Antigravity for working rows and camera follow',
  )
  assert.ok(
    surfaceJs.includes('if (workingEffective) {')
      && surfaceJs.includes('messages.appendChild(codexAgentWorkingRow(workingEffective, {'),
    'working indicator uses workingEffective so Antigravity renders while Codex is disconnected',
  )
  assert.ok(
    surfaceJs.includes("!['Claude', 'Codex', ChatState.ANTIGRAVITY_UI_TEXT?.label || 'Antigravity'].includes(author)"),
    'Agent Peek recognizes Antigravity as an active native engine rather than recordedOnly',
  )
})
