// Round k (L85, EGDESK_CLAUDE_BROWSER_MIXED): a Claude conversation that carries a live Browser Card AND what the person picked (file, canvas element, briefing input, attached recommended source).
// REPLAY over the real runtime, Claude adapter, MCP bridge, context runtime and Browser/page-tool providers; the Claude process and the page are fake. Nothing real runs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ContextRuntime } from './egdesk-context-runtime.mjs'
import { ImmutableContextStore } from './egdesk-context-store.mjs'
import { world, callTool } from './egdesk-claude-browser-world.fixture.mjs'
import { claudeBrowserSendPlan, claudeBrowserMixedCapable } from '../overlay/resources/EGDeskClaudeBrowserSend.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'

const here = path.dirname(new URL(import.meta.url).pathname)
const surface = fs.readFileSync(path.join(here, '..', 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8')
const bridge = fs.readFileSync(path.join(here, 'codex-bridge-server.mjs'), 'utf8')
const route = { engineId: 'claude', engineProfileId: 'claude-default', clientThreadId: 'ui-claude' }
let ctx
const ctxWorld = t => world(t, { hold: true, init: 'real', contexts: (getChat, base) => (ctx = new ContextRuntime({ store: new ImmutableContextStore({ dataDir: path.join(base, 'context'), allowedRoots: [base] }),
  reader: { read() { assert.fail('a native Reader must not run') }, disconnect() {} }, getOwnerKey: () => null, getAuthority: hints => getChat().contextAuthority(hints), schemaReady: () => true })) })
const capture = async (w, attachments) => {
  const authority = w.chat.contextAuthority(route), scope = ctx.capabilities(authority).expectedContextScope
  const { captures } = await ctx.capture({ ...route, expectedContextScope: scope, attachments }, authority)
  return { ids: captures.map(c => c.sourceId), scope }
}
const mixedSend = async (w, ids, scope, message = '자료 보고 페이지 읽어줘') => w.browserSend(message, { contextSnapshotIds: ids, expectedContextScope: scope, contextCapabilities: { read: true, reader: false, publishBriefing: false } })
const toolNames = async w => (await w.transports.at(-1).options.controlHandlers.mcp_message({ subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 9, method: 'tools/list' } }, { requestId: `l-${Math.random()}` })).write.response.response.mcp_response.result.tools.map(x => x.name)
const read = (w, snapshotId) => callTool(w, 'egdesk_read_source', { snapshotId, intent: 'read the selected source', range: { startLine: 1, endLine: 1 } })
const browserNote = (label, text, extra = {}) => ({ kind: 'browser', label, sourceRef: { resourceId: `r-${label}`, viewId: `v-${label}`, url: `https://x.invalid/${label}`, ...extra }, captureScope: { type: 'selection' }, content: { text, truncated: false } })

async function checkMixed(t, attachmentsOf, expectText) {
  const w = ctxWorld(t)
  const { ids, scope } = await capture(w, attachmentsOf(w))
  const sent = await mixedSend(w, ids, scope); assert.equal(sent.accepted, true)
  assert.equal(sent.executionPolicy.mode, 'browserBounded'); await w.drain()
  const options = w.transports.at(-1).options
  // the bounded boundary is the same as without the files: no built-in tool, dontAsk, EG-Desk MCP only
  assert.deepEqual([options.bounded, options.tools, options.permissionMode], [true, [], 'dontAsk'])
  const names = await toolNames(w)
  assert.ok(names.includes('egdesk_read_source') && names.includes('egdesk_list_context') && names.includes('egdesk_card_read'), names.join())
  assert.ok(names.every(name => name.startsWith('egdesk_')), 'only EG-Desk tools')
  assert.ok(!names.some(name => /publish|run_command|write|shell/.test(name)), `no write or publish tool: ${names.join()}`)
  const user = JSON.stringify(w.transports.at(-1).sent)
  assert.ok(!user.includes(expectText), 'the body is not in the prompt: it is read through the tool')
  const packet = await read(w, ids[0]); assert.ok(JSON.stringify(packet).includes(expectText), JSON.stringify(packet))
  assert.equal((await callTool(w, 'egdesk_card_read', {})).status, 'read', 'the live Card works in the same turn')
  // a capture the person did not select for this turn is refused
  const other = await capture(w, [browserNote('other', 'NOT_SELECTED_BODY')])
  const refused = await read(w, other.ids[0]); assert.ok(!JSON.stringify(refused).includes('NOT_SELECTED_BODY'), JSON.stringify(refused))
  assert.equal(refused.error?.code, 'CONTEXT_FORBIDDEN')
  w.transports.at(-1).finish(); await w.settled(sent)
}

test('Browser Card + a file the person picked: accepted, the file is read through the MCP tools of the bounded process', async t => {
  await checkMixed(t, w => { const file = path.join(w.root, 'notes.md'); fs.writeFileSync(file, 'FILE_BODY_OK\n'); return [{ kind: 'file', label: 'notes.md', sourceRef: { path: file, resourceId: 'file-1' }, captureScope: { type: 'file' } }] }, 'FILE_BODY_OK')
})
test('Browser Card + a canvas element (a Board selection capture)', async t => {
  await checkMixed(t, () => [{ kind: 'board', label: 'Board 선택', sourceRef: { resourceId: 'bd-1', viewId: 'bd-view', url: 'https://x.invalid/board' }, captureScope: { type: 'board-selection' }, content: { text: 'CANVAS_BODY_OK', truncated: false } }], 'CANVAS_BODY_OK')
})
test('Browser Card + an attached recommended source (it is an ordinary capture once attached) and a briefing-input style capture', async t => {
  await checkMixed(t, () => [browserNote('recommended', 'RECOMMENDED_BODY_OK', { browserProfileId: 'p' }), browserNote('briefing', 'BRIEFING_BODY_OK')], 'RECOMMENDED_BODY_OK')
})

test('the plan (pure): flag on, mixed live send carries the other inputs as captures; unattached picks are still refused; Cards go live, not captured', () => {
  const card = (permission, id = 'b1') => ({ id, kind: 'browser', selectedByUser: true, browserToolPermission: permission })
  const file = { id: 'f1', kind: 'file' }, canvas = { id: 'c1', kind: 'board' }, rec = { id: 'r1', kind: 'browser', resolverRef: 'x' }
  const plan = (over = {}) => claudeBrowserSendPlan({ engineId: 'claude', capable: true, mixed: true, selectedInputs: [], threadInputs: over.selectedInputs ?? [], contextPicked: 0, briefingInputs: 0, ...over })
  const out = plan({ selectedInputs: [card('interact'), card('observe', 'b2'), file, canvas, rec] })
  assert.deepEqual([out.refuse, out.live], [false, true]); assert.deepEqual(out.captureInputs, [file, canvas, rec])
  assert.equal(plan({ selectedInputs: [card('interact')], briefingInputs: 2 }).refuse, false, 'a briefing input rides along (already a capture reference)')
  assert.equal(plan({ selectedInputs: [card('interact'), file], contextPicked: 1 }).refuse, true, 'a checked-but-unattached recommendation has no Claude path')
  assert.equal(plan({ selectedInputs: [file], threadInputs: [card('interact')] }).refuse, true, 'a stale grant without its Card is not a live send')
  assert.deepEqual(plan({ selectedInputs: [card('interact')] }).captureInputs, [])
  // the capability needs the base one too
  assert.equal(claudeBrowserMixedCapable(['claude-browser-mixed']), false); assert.equal(claudeBrowserMixedCapable(['claude-browser', 'claude-browser-mixed']), true)
  assert.equal(ChatState.claudeBrowserMixedCapable, claudeBrowserMixedCapable)
})

test('flag off (no mixed capability): exactly today: a file with an operate Card, a briefing input, a picked source are refused; read-only Cards stay captures', () => {
  const card = (permission, id = 'b1') => ({ id, kind: 'browser', selectedByUser: true, browserToolPermission: permission })
  const file = { id: 'f1', kind: 'file' }
  for (const mixed of [false, undefined]) {
    const plan = (over = {}) => claudeBrowserSendPlan({ engineId: 'claude', capable: true, mixed, selectedInputs: [], threadInputs: over.selectedInputs ?? [], contextPicked: 0, briefingInputs: 0, ...over })
    for (const over of [{ selectedInputs: [card('interact'), file] }, { selectedInputs: [card('interact')], briefingInputs: 1 }, { selectedInputs: [card('interact')], contextPicked: 1 }]) assert.equal(plan(over).refuse, true)
    assert.deepEqual(plan({ selectedInputs: [card('observe'), file] }), { refuse: false, live: false, captureInputs: [card('observe'), file] })
    assert.deepEqual(plan({ selectedInputs: [card('interact')] }), { refuse: false, live: true, captureInputs: [] })
  }
})

test('Codex and other engines: the plan ignores the mixed capability', () => {
  const inputs = [{ id: 'b', kind: 'browser', selectedByUser: true, browserToolPermission: 'interact' }, { id: 'f', kind: 'file' }]
  const a = claudeBrowserSendPlan({ engineId: 'codex', capable: true, mixed: true, selectedInputs: inputs }), b = claudeBrowserSendPlan({ engineId: 'codex', capable: true, mixed: false, selectedInputs: inputs })
  assert.deepEqual(a, b); assert.deepEqual(a.captureInputs, [inputs[1]])
  assert.deepEqual(claudeBrowserSendPlan({ engineId: 'other', capable: true, mixed: true, selectedInputs: inputs, contextPicked: 2 }), { refuse: false, live: false, captureInputs: inputs })
})

test('the screen and the bridge: the capability is read at send time from the bridge list (a late one counts on the next send), the live send never turns on a native Reader, the flag is read in the bridge only with the base capability', () => {
  assert.ok(surface.includes('const claudeBrowserMixed = ChatState.claudeBrowserMixedCapable(state.codex.chatCapabilities);'))
  assert.equal(surface.split('mixed: claudeBrowserMixed').length - 1, 2, 'the gate and the plan use the same value')
  assert.ok(surface.includes('claudeBrowserPlan.live ? { ...token.claudeContextCapabilities, reader: false }'))
  assert.ok(surface.includes("(claudeBrowserPlan.live && !claudeBrowserPlan.captureInputs.length)) && submittedDraft.briefingInputs.length) await requireClaudeContext"))
  assert.ok(bridge.includes("...(process.env.EGDESK_CLAUDE_BROWSER_MIXED === 'on' && pageToolsWiring && ownToolsWiring?.ownTools?.claudeHarness?.() ? ['claude-browser-mixed'] : [])"))
  assert.ok(fs.readFileSync(path.join(here, 'egdesk-real-engine-check.mjs'), 'utf8').includes("'EGDESK_CLAUDE_BROWSER_MIXED'"))
})
