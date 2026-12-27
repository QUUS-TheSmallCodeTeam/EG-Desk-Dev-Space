import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openChatStore } from './egdesk-chat-store.mjs';

test('P5b: legacy SQLite room_account_segments row containing tab/newline does not pin roomMemoryOwnerKey', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-merge-p5b-'));
  try {
    const store1 = openChatStore({ dataDir: dir, ownerScope: 'local-desktop-test' });
    store1.createConversation({ clientThreadId: 'room-legacy-tab', title: 'T2' });
    store1.switchRoomAccount({ clientThreadId: 'room-legacy-tab', engineProfileId: 'codex-b', memoryOwnerKey: null });
    store1.close();

    const dbFile = fs.readdirSync(dir).find(f => f.endsWith('.sqlite') || f.endsWith('.db'));
    const rawDb = new DatabaseSync(path.join(dir, dbFile));
    const row = rawDb.prepare('SELECT local_conversation_id FROM threads WHERE client_thread_id=?').get('room-legacy-tab');
    rawDb.prepare('UPDATE room_account_segments SET memory_owner_key=? WHERE local_conversation_id=?').run('\t\n\r ', row.local_conversation_id);
    rawDb.close();

    const store2 = openChatStore({ dataDir: dir, ownerScope: 'local-desktop-test' });
    assert.equal(store2.roomMemoryOwnerKey('room-legacy-tab'), null);
    store2.switchRoomAccount({ clientThreadId: 'room-legacy-tab', engineProfileId: 'codex-c', memoryOwnerKey: 'owner-real-2' });
    assert.equal(store2.roomMemoryOwnerKey('room-legacy-tab'), 'owner-real-2');
    store2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
