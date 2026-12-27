import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openChatStore } from '../helper/egdesk-chat-store.mjs';
import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import {
  migrateLegacyQaThreadsToVpc,
  rollbackVpcMigration,
} from '../helper/egdesk-vpc-ontology-bridge.mjs';

function makePrivateTmpDir(t, prefix = 'egdesk-r1220-qa-rb-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    assert.equal(fs.realpathSync.native(base), base);
    assert.ok(path.basename(base).startsWith(prefix));
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

function sha256File(filePath) {
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function hashRowsForLocalId(dbPath, localId) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    const perTable = {};
    for (const table of tables) {
      const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
      if (!cols.includes('local_conversation_id')) continue;
      const rows = db
        .prepare(`SELECT * FROM "${table}" WHERE local_conversation_id = ?`)
        .all(localId)
        .map((row) => JSON.stringify(cols.map((c) => row[c] ?? null)))
        .sort();
      perTable[table] = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
    }
    return perTable;
  } finally {
    db.close();
  }
}

test('A19: rollbackVpcMigration rejects ambiguous cross-column threadIds while allowing non-colliding aliases and full matchedThreadIds rollback', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerScope = 'desktop/r1220-cross-col';
  const store = openChatStore({ dataDir: registry.chatDir, ownerScope });
  const ownerDbPath = path.join(
    registry.chatDir,
    `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`,
  );
  const T = 1_800_500_000_000;
  try {
    store.createConversation({ clientThreadId: 'owner-keep', localConversationId: 'loc-owner', title: 'Owner', createdAt: T });
    // P has client_thread_id === 'shared-key', Q has local_conversation_id === 'shared-key'.
    store.createConversation({ clientThreadId: 'shared-key', localConversationId: 'loc-p', title: 'Thread P', createdAt: T + 100 });
    store.createConversation({ clientThreadId: 'client-q', localConversationId: 'shared-key', title: 'Thread Q', createdAt: T + 200 });
    store.createConversation({ clientThreadId: 'client-r', localConversationId: 'loc-r', title: 'Thread R', createdAt: T + 300 });
  } finally {
    store.close();
  }

  const preHashes = {
    owner: hashRowsForLocalId(ownerDbPath, 'loc-owner'),
    p: hashRowsForLocalId(ownerDbPath, 'loc-p'),
    q: hashRowsForLocalId(ownerDbPath, 'shared-key'),
    r: hashRowsForLocalId(ownerDbPath, 'loc-r'),
  };

  const vpcId = 'vpc:r1220-cross-col';
  const vpcDbPath = registry.resolveTranscriptPath(vpcId);
  const migrated = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId,
    predicate: (th) => th.clientThreadId !== 'owner-keep',
    dryRun: false,
    backupDir,
  });
  assert.deepEqual(migrated.matchedThreadIds, ['shared-key', 'client-q', 'client-r']);

  const ownerHashBefore = sha256File(ownerDbPath);
  const vpcHashBefore = sha256File(vpcDbPath);

  // 1. Single colliding ID ['shared-key'] matches both P and Q -> must fail closed!
  assert.throws(
    () => rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['shared-key'] }),
    (err) => err?.code === 'INVALID_ROLLBACK_SCOPE',
    'ambiguous cross-column threadId must fail closed instead of restoring extra thread Q',
  );
  assert.equal(sha256File(ownerDbPath), ownerHashBefore, 'owner DB file hash untouched on ambiguous rollback');
  assert.equal(sha256File(vpcDbPath), vpcHashBefore, 'vpc DB file hash untouched on ambiguous rollback');

  // 2. Passing both aliases of P ['shared-key', 'loc-p'] is still ambiguous with Q -> must fail closed!
  assert.throws(
    () => rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['shared-key', 'loc-p'] }),
    (err) => err?.code === 'INVALID_ROLLBACK_SCOPE',
    'aliases of P colliding with Q must fail closed',
  );
  assert.equal(sha256File(ownerDbPath), ownerHashBefore);
  assert.equal(sha256File(vpcDbPath), vpcHashBefore);

  // 3. Non-colliding aliases of a single thread ['client-r', 'loc-r'] succeed and restore ONLY R.
  const rbR = rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['client-r', 'loc-r'] });
  assert.equal(rbR.rolledBack, true);
  assert.equal(rbR.restoredThreadCount, 1);
  assert.deepEqual(rbR.restoredThreadIds, ['client-r']);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-r'), preHashes.r);
  assert.deepEqual(hashRowsForLocalId(vpcDbPath, 'loc-p'), preHashes.p);
  assert.deepEqual(hashRowsForLocalId(vpcDbPath, 'shared-key'), preHashes.q);

  // 4. Full rollback of the colliding pair using their clientThreadIds ['shared-key', 'client-q'] succeeds cleanly.
  const rbPQ = rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['shared-key', 'client-q'] });
  assert.equal(rbPQ.rolledBack, true);
  assert.equal(rbPQ.restoredThreadCount, 2);
  assert.deepEqual(rbPQ.restoredThreadIds, ['shared-key', 'client-q']);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-owner'), preHashes.owner);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-p'), preHashes.p);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'shared-key'), preHashes.q);
});

test('A19: rollback path preserves backup file SHA-256 and exact row hashes (event_hash, message_hash, payload_hash) across partial and full rollback', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerScope = 'desktop/r1220-hashes';
  const store = openChatStore({ dataDir: registry.chatDir, ownerScope });
  const ownerDbPath = path.join(
    registry.chatDir,
    `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`,
  );
  const T = 1_800_600_000_000;
  try {
    store.createConversation({ clientThreadId: 'owner-personal', localConversationId: 'loc-pers', title: 'Personal', createdAt: T });
    store.acceptRequest({
      clientThreadId: 'owner-personal',
      requestId: 'req-pers',
      fingerprint: 'fp-pers',
      ts: T + 1,
      localMessageId: 'lm-pers',
      message: { id: 'm-pers', role: 'user', text: 'Keep private', status: 'complete' },
    });

    store.createConversation({ clientThreadId: 'qa-hash-1', localConversationId: 'loc-q1', title: 'QA 1', createdAt: T + 100 });
    store.acceptRequest({
      clientThreadId: 'qa-hash-1',
      requestId: 'req-q1',
      fingerprint: 'fp-q1',
      ts: T + 101,
      localMessageId: 'lm-q1',
      message: { id: 'm-q1', role: 'user', text: 'QA message 1', status: 'complete' },
    });
    store.switchRoomAccount({ clientThreadId: 'qa-hash-1', engineProfileId: 'codex-2', memoryOwnerKey: 'mem-q1' });

    store.importConversationCopy({
      clientThreadId: 'qa-hash-imp',
      importId: 'imp-hash-1',
      title: 'QA Imported',
      createdAt: T + 200,
      snapshot: {
        protocolVersion: 2,
        conversationId: 'conv-imp-1',
        truncated: false,
        historyComplete: true,
        runs: [{
          runId: 'run-imp-1',
          requestId: 'req-imp-1',
          clientThreadId: 'qa-hash-imp',
          status: 'completed',
          messages: [{ id: 'im1', role: 'user', text: 'Imported QA', status: 'complete' }],
        }],
      },
    });
  } finally {
    store.close();
  }

  const importedLocalId = (() => {
    const db = new DatabaseSync(ownerDbPath, { readOnly: true });
    try {
      return db.prepare('SELECT local_conversation_id FROM threads WHERE client_thread_id = ?').get('qa-hash-imp').local_conversation_id;
    } finally {
      db.close();
    }
  })();

  const preOwnerFileHash = sha256File(ownerDbPath);
  const prePersHashes = hashRowsForLocalId(ownerDbPath, 'loc-pers');
  const preQ1Hashes = hashRowsForLocalId(ownerDbPath, 'loc-q1');
  const preImpHashes = hashRowsForLocalId(ownerDbPath, importedLocalId);

  const vpcId = 'vpc:r1220-hashes';
  const vpcDbPath = registry.resolveTranscriptPath(vpcId);
  const pred = (th) => th.clientThreadId.startsWith('qa-hash-');

  // Dry run preserves original file SHA-256 byte-for-byte.
  const dry = migrateLegacyQaThreadsToVpc({ ownerDbPath, vpcDbPath, registry, vpcId, predicate: pred, dryRun: true });
  assert.equal(dry.matchedThreadCount, 2);
  assert.equal(sha256File(ownerDbPath), preOwnerFileHash);
  assert.equal(fs.existsSync(vpcDbPath), false);

  // Live migration preserves exact backup file SHA-256 and copies identical row hashes to vpcDb.
  const live = migrateLegacyQaThreadsToVpc({ ownerDbPath, vpcDbPath, registry, vpcId, predicate: pred, dryRun: false, backupDir });
  const mainBackup = live.backup.files.find((f) => f.name === path.basename(ownerDbPath));
  assert.equal(mainBackup.sha256, preOwnerFileHash);
  assert.equal(sha256File(mainBackup.backupPath), preOwnerFileHash);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-pers'), prePersHashes);
  assert.deepEqual(hashRowsForLocalId(vpcDbPath, 'loc-q1'), preQ1Hashes);
  assert.deepEqual(hashRowsForLocalId(vpcDbPath, importedLocalId), preImpHashes);

  // Partial rollback restores qa-hash-1 with identical row hashes while preserving backup and unrolled qa-hash-imp in vpcDb.
  const rb1 = rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['qa-hash-1'] });
  assert.equal(rb1.restoredThreadCount, 1);
  assert.equal(sha256File(mainBackup.backupPath), preOwnerFileHash, 'backup file hash remains immutable across rollback');
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-pers'), prePersHashes);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-q1'), preQ1Hashes);
  assert.deepEqual(hashRowsForLocalId(vpcDbPath, importedLocalId), preImpHashes);

  // Failed rollback (already rolled-back ID) leaves both DB file hashes untouched.
  const ownerHashMid = sha256File(ownerDbPath);
  const vpcHashMid = sha256File(vpcDbPath);
  assert.throws(
    () => rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['qa-hash-1'] }),
    (err) => err?.code === 'THREAD_NOT_FOUND_IN_VPC',
  );
  assert.equal(sha256File(ownerDbPath), ownerHashMid);
  assert.equal(sha256File(vpcDbPath), vpcHashMid);

  // Remaining rollback restores imported thread with identical payload_hash & row hashes.
  const rb2 = rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['qa-hash-imp'] });
  assert.equal(rb2.restoredThreadCount, 1);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, importedLocalId), preImpHashes);
  assert.deepEqual(hashRowsForLocalId(ownerDbPath, 'loc-pers'), prePersHashes);
  assert.equal(sha256File(mainBackup.backupPath), preOwnerFileHash);
});
