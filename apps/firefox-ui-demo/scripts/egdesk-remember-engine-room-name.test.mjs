// L92 (EGDESK_REMEMBER_ENGINE): a new default room / Agent DM is named for the engine that will answer it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readSurfaceSource } from './egdesk-surface-source.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';

const engines = [{ id: 'codex', label: 'Codex', status: 'ready' }, { id: 'claude', label: 'Claude', status: 'ready' }];
const codex = (patch = {}) => ({ engines, authStatus: null, recentEngineId: 'claude', profileEngines: null, ...patch });

test('rememberEngineListed reads the capability list only', () => {
  assert.equal(ChatState.rememberEngineListed(['remember-engine']), true);
  assert.equal(ChatState.rememberEngineListed([]), false);
  assert.equal(ChatState.rememberEngineListed(null), false);
});

test('remembered Claude names a new room Claude; Codex or unknown stays Codex', () => {
  assert.equal(ChatState.newRoomPeerName(codex(), { remember: true }), 'Claude');
  assert.equal(ChatState.newRoomPeerName(codex({ recentEngineId: 'codex' }), { remember: true }), 'Codex');
  assert.equal(ChatState.newRoomPeerName(codex({ recentEngineId: null }), { remember: true }), 'Codex');
  assert.equal(ChatState.newRoomPeerName(codex({ recentEngineId: 'nope' }), { remember: true }), 'Codex');
  assert.equal(ChatState.newRoomPeerName(codex({ engines: [{ id: 'claude', label: 'Claude', status: 'disabled' }] }), { remember: true }), 'Codex');
  assert.equal(ChatState.newRoomPeerName(null, { remember: true }), 'Codex');
});

test('Agent DM follows the Agent saved engine under the flag; flag off matches the old read', () => {
  const profileEngines = { 'agent-a': 'codex' };
  const ctx = codex({ profileEngines });
  assert.equal(ChatState.newRoomPeerName(ctx, { remember: true, profileEnabled: true, agentProfileId: 'agent-a' }), 'Codex');
  assert.equal(ChatState.newRoomPeerName(ctx, { remember: false, profileEnabled: true, agentProfileId: 'agent-a' }), 'Claude');
  assert.equal(ChatState.newRoomPeerName(codex({ profileEngines: { 'agent-a': 'claude' }, recentEngineId: 'codex' }), { remember: true, profileEnabled: true, agentProfileId: 'agent-a' }), 'Claude');
});

test('the relabel rule keeps the name consistent: "Claude 3" is a default name for Claude', () => {
  const thread = { id: 't', type: 'dm', title: 'Claude 3', participants: ['나', 'Claude'], messages: [] };
  assert.equal(ChatState.relabelDefaultRoom(thread, 'Claude', '나'), null);
});

test('surface wiring: createThread and normalizeThreads use the pure rule behind typeof guards, flag off keeps the old read', () => {
  const src = readSurfaceSource();
  assert.match(src, /function defaultCodexThreads\(peer = 'Codex'\) \{/);
  assert.match(src, /typeof ChatState\.rememberEngineListed === 'function' && typeof ChatState\.newRoomPeerName === 'function' && ChatState\.rememberEngineListed\(state\.codex\.chatCapabilities\)/);
  assert.match(src, /const engineId = ChatState\.chatThreadEngineId\(\{\}, state\.codex\);/);
  assert.match(src, /this\.createThread\('dm', \{ engineId: 'codex', \.\.\.this\.goesOnStateless\(thread\), openConversation: true \}\)/);
});
