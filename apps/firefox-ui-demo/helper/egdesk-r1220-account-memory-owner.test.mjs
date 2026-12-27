import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openChatStore } from './egdesk-chat-store.mjs'

test('roomMemoryOwnerKey ignores an earlier empty pre-send switch segment and keeps the first real owner across further switches', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-mem-owner-'))
  const store = openChatStore({ dataDir: dir, ownerScope: 'local-desktop-test' })
  try {
    store.createConversation({ clientThreadId: 'room-pre-switch', title: 'Synthetic room' })

    // Switch 1 before any native conversation exists -> records a segment with memory_owner_key = null.
    store.switchRoomAccount({ clientThreadId: 'room-pre-switch', engineProfileId: 'codex-slot-b', memoryOwnerKey: null })
    assert.equal(store.roomMemoryOwnerKey('room-pre-switch'), null, 'no owner recorded yet before first turn')

    // First real turn runs on slot B and binds native conversation.
    store.bindNative({
      clientThreadId: 'room-pre-switch',
      conversationId: 'cid-b-1',
      engineId: 'codex',
      engineProfileId: 'codex-slot-b',
    })

    // Switch 2 moves from B to C, recording B as the first real memory owner.
    store.switchRoomAccount({ clientThreadId: 'room-pre-switch', engineProfileId: 'codex-slot-c', memoryOwnerKey: 'owner-b' })
    assert.equal(
      store.roomMemoryOwnerKey('room-pre-switch'),
      'owner-b',
      'roomMemoryOwnerKey must return the first non-null memory owner key instead of stopping at row 1 NULL',
    )

    // First turn on C binds cid-c-1, then switch 3 moves to D with owner-c candidate: must still keep owner-b.
    store.bindNative({
      clientThreadId: 'room-pre-switch',
      conversationId: 'cid-c-1',
      engineId: 'codex',
      engineProfileId: 'codex-slot-c',
    })
    store.switchRoomAccount({ clientThreadId: 'room-pre-switch', engineProfileId: 'codex-slot-d', memoryOwnerKey: 'owner-c' })
    assert.equal(
      store.roomMemoryOwnerKey('room-pre-switch'),
      'owner-b',
      'subsequent switches must retain owner-b rather than overwriting with owner-c',
    )
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
