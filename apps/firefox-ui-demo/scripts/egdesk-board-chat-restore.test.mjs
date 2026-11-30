import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
const check = readFileSync(new URL('../helper/egdesk-real-engine-check.mjs', import.meta.url), 'utf8');
const mount = surface.slice(surface.indexOf('function mountBoardMember('), surface.indexOf('// Most recently activated Board projections'));

test('L127 chat member restore sits behind EGDESK_BOARD_CHAT_RESTORE and needs a stored conversation', () => {
  assert.match(server, /process\.env\.EGDESK_BOARD_CHAT_RESTORE === 'on' \? \{ boardChatRestore: true \} : \{\}/);
  assert.match(check, /'EGDESK_BOARD_CHAT_RESTORE'/);
  assert.match(surface, /function bridgeBoardChatRestoreField\(bridgeState\) \{[\s\S]*?capabilities\?\.boardChatRestore === true/);
  assert.equal((surface.match(/\.\.\.bridgeBoardChatRestoreField\(bridgeState\),/g) || []).length, 2);
  const branch = mount.match(/else if \(record\.type === 'chat'[\s\S]*?view = spawnCodexChatCard\(\);\n      \}/)?.[0];
  assert.ok(branch, 'chat branch');
  assert.match(branch, /state\.codex\?\.boardChatRestoreUi === true/);
  assert.match(branch, /getCodexThreadById\(state\.codex, record\.runtimeState\?\.threadBinding\?\.clientThreadId\)/);
  assert.match(branch, /!\(state\.codex\.chatCardEntityId && document\.getElementById\(state\.codex\.chatCardEntityId\)\?\.isConnected\)/);
  assert.match(branch, /restoreChatCardThreadBinding\(record\.runtimeState\.threadBinding\)/);
  // the branch is after terminal and before the check-card fallback, so flag off / deleted conversation keeps the check card
  assert.ok(mount.indexOf(branch) > mount.indexOf("record.type === 'terminal' && options.newTerminal"));
  assert.ok(mount.indexOf(branch) < mount.indexOf('if (!view) {'));
});

test('L127 saved Boards still scrub the chat card to no conversation', () => {
  assert.match(surface, /if \(record\.type === 'chat' \|\| record\.type === 'terminal'\) \{\s*record\.runtimeState = \{\};/);
});

test('L127 a stand-in projection never draws a Board region', () => {
  assert.match(surface, /function refreshBoardRegion\(projection\) \{\n    if \(!projection\?\.id \|\| !projection\.boardId \|\| !Array\.isArray\(projection\.members\)\) return null;/);
  assert.match(mount, /if \(owner\.id\) refreshBoardRegion\(owner\);/);
  assert.match(mount, /if \(!projection\.id\) \{[\s\S]*?item\?\.viewId === view\.id/);
  assert.doesNotMatch(mount, /\n        refreshBoardRegion\(projection\);/);
});
