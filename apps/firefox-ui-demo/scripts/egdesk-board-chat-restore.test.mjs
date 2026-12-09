import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
const check = readFileSync(new URL('../helper/egdesk-real-engine-check.mjs', import.meta.url), 'utf8');
const mount = surface.slice(surface.indexOf('function mountBoardMember('), surface.indexOf('// Most recently activated Board projections'));

test('L127 chat member restore sits behind EGDESK_BOARD_CHAT_RESTORE and needs a stored conversation', () => {
  assert.match(server, /isDefaultOnFlag\(process\.env\.EGDESK_BOARD_CHAT_RESTORE\) \? \{ boardChatRestore: true \} : \{\}/);
  assert.match(check, /'EGDESK_BOARD_CHAT_RESTORE'/);
  assert.match(surface, /function bridgeBoardChatRestoreField\(bridgeState\) \{[\s\S]*?capabilities\?\.boardChatRestore === true/);
  assert.equal((surface.match(/\.\.\.bridgeBoardChatRestoreField\(bridgeState\),/g) || []).length, 2);
  const branch = mount.match(/else if \(record\.type === 'chat'[\s\S]*?view = spawnCodexChatCard\(\);\n      \}/)?.[0];
  assert.ok(branch, 'chat branch');
  assert.match(branch, /on: state\.codex\?\.boardChatRestoreUi === true/);
  assert.match(branch, /getCodexThreadById\(state\.codex, id\)/);
  assert.match(branch, /document\.getElementById\(state\.codex\.chatCardEntityId\)\?\.isConnected/);
  assert.match(branch, /restoreChatCardThreadBinding\(record\.runtimeState\?\.threadBinding\)/);
  // the branch is after terminal and before the check-card fallback, so flag off / deleted conversation keeps the check card
  assert.ok(mount.indexOf(branch) > mount.indexOf("record.type === 'terminal' && options.newTerminal"));
  assert.ok(mount.indexOf(branch) < mount.indexOf('if (!view) {'));
});

test('L127 saved Boards scrub the chat card (flag off: to nothing, flag on: to the binding only)', () => {
  assert.match(surface, /if \(record\.type === 'chat' \|\| record\.type === 'terminal'\) \{\s*record\.runtimeState = record\.type === 'chat' \? boardStoredChatRuntime\(record\.runtimeState, state\.codex\?\.boardChatRestoreUi === true\) : \{\};\s*record\.sourceRef = null;/);
});

test('L127 a stand-in projection never draws a Board region', () => {
  assert.match(surface, /function refreshBoardRegion\(projection\) \{\n    if \(!projection\?\.id \|\| !projection\.boardId \|\| !Array\.isArray\(projection\.members\)\) return null;/);
  assert.match(mount, /if \(owner\.id\) refreshBoardRegion\(owner\);/);
  assert.match(mount, /if \(!projection\.id\) \{[\s\S]*?item\?\.viewId === view\.id/);
  assert.doesNotMatch(mount, /\n        refreshBoardRegion\(projection\);/);
});

// Round p (BOARDCHATREC): behaviour of the two helpers, taken out of the surface source.
function helper(name) {
  const start = surface.indexOf(`function ${name}(`);
  assert.ok(start > 0, name);
  const next = surface.indexOf('\n  }\n', start);
  return new Function(`${surface.slice(start, next + 4)}\nreturn ${name};`)();
}
const stored = helper('boardStoredChatRuntime');
const reopens = helper('boardChatMemberReopens');
const runtime = { activeThreadId: 'codex-9', chatDockMode: 'canvas', draft: 'x', threadBinding: { clientThreadId: 'c-1', agent: { profileId: 'p-1', revision: 3, extra: 'z' }, note: 'n' } };

test('round p: with the flag on the Board store copy keeps only the conversation reference', () => {
  assert.deepEqual(stored(runtime, true), { threadBinding: { clientThreadId: 'c-1', agent: { profileId: 'p-1', revision: 3 } } });
  assert.deepEqual(stored({ threadBinding: { clientThreadId: 'c-2', agent: null } }, true), { threadBinding: { clientThreadId: 'c-2', agent: null } });
  assert.deepEqual(stored({ activeThreadId: 'codex-9' }, true), {});
  assert.deepEqual(stored({ threadBinding: { clientThreadId: '' } }, true), {});
});

test('round p: with the flag off (or not true) the Board store copy strips everything', () => {
  assert.deepEqual(stored(runtime, false), {});
  assert.deepEqual(stored(runtime, undefined), {});
  assert.deepEqual(stored(runtime, 'on'), {});
});

test('round p: restore with a binding opens that conversation only while it exists', () => {
  const record = { type: 'chat', runtimeState: { threadBinding: { clientThreadId: 'c-1' } } };
  assert.equal(reopens(record, { on: true, chatOpen: false, threadExists: id => id === 'c-1' }), true);
  assert.equal(reopens(record, { on: true, chatOpen: false, threadExists: () => false }), false);
});

test('round p: restore without a binding opens the Chat card when none is open', () => {
  for (const runtimeState of [{}, undefined, null]) {
    assert.equal(reopens({ type: 'chat', runtimeState }, { on: true, chatOpen: false, threadExists: () => false }), true);
  }
  assert.equal(reopens({ type: 'chat', runtimeState: {} }, { on: true, chatOpen: true, threadExists: () => true }), false);
  assert.equal(reopens({ type: 'chat', runtimeState: {} }, { on: false, chatOpen: false, threadExists: () => true }), false);
});

test('round p: terminal members and other types never reopen as a Chat card and the terminal store copy stays empty', () => {
  assert.equal(reopens({ type: 'terminal', runtimeState: {} }, { on: true, chatOpen: false, threadExists: () => true }), false);
  assert.equal(reopens({ type: 'browser', runtimeState: {} }, { on: true, chatOpen: false, threadExists: () => true }), false);
  assert.match(surface, /record\.type === 'chat' \? boardStoredChatRuntime\([^)]*\) : \{\};/);
});

test('round p: the retry button remounts with the flag and threads of that moment', () => {
  // retry removes the check card and runs mountBoardMember again, which reads state.codex at that time (the late bridge field also clicks it)
  assert.match(mount, /view\.remove\(\);[\s\S]*?mountBoardMember\(owner, ownerMember, \{ newTerminal: terminal \}\)/);
  assert.match(surface, /card\._savedBoardMember\?\.type === 'chat'\) card\.querySelector\('\[data-testid="board-member-retry"\]'\)\?\.click\(\)/);
});
