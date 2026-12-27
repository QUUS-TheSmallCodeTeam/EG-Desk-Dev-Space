import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openChatStore } from './egdesk-chat-store.mjs';

test('F10: whitespace-only memoryOwnerKey does not permanently pin roomMemoryOwnerKey', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-merge-mem-owner-'));
  const store = openChatStore({ dataDir: dir, ownerScope: 'local-desktop-test' });
  try {
    store.createConversation({ clientThreadId: 'room-ws', title: 'WS Test' });
    store.switchRoomAccount({
      clientThreadId: 'room-ws',
      engineProfileId: 'codex-b',
      memoryOwnerKey: '   ',
    });
    assert.equal(store.roomMemoryOwnerKey('room-ws'), null);

    store.switchRoomAccount({
      clientThreadId: 'room-ws',
      engineProfileId: 'codex-c',
      memoryOwnerKey: 'owner-b',
    });
    assert.equal(store.roomMemoryOwnerKey('room-ws'), 'owner-b');
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
