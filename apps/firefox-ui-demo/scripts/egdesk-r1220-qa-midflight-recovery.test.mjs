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

function makePrivateTmpDir(t, prefix = 'egdesk-r1220-qa-mid-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    assert.equal(fs.realpathSync.native(base), base);
    assert.ok(path.basename(base).startsWith(prefix));
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

function dumpAllChatTables(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    const out = {};
    for (const table of tables) {
      const cols = db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
      const rows = db.prepare(`SELECT * FROM "${table}"`).all();
      out[table] = rows
        .map((row) => JSON.stringify(cols.map((c) => row[c] ?? null)))
        .sort();
    }
    return out;
  } finally {
    db.close();
  }
}

function createOwnerDb(registry, ownerScope, threads) {
  const store = openChatStore({ dataDir: registry.chatDir, ownerScope });
  const dbPath = path.join(
    registry.chatDir,
    `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`,
  );
  const baseTs = 1_800_400_000_000;
  try {
    for (let i = 0; i < threads.length; i += 1) {
      const th = threads[i];
      const ts = baseTs + i * 1000;
      store.createConversation({
        clientThreadId: th.clientThreadId,
        localConversationId: th.localConversationId,
        title: th.title,
        createdAt: ts,
      });
      store.acceptRequest({
        clientThreadId: th.clientThreadId,
        requestId: `req-${th.clientThreadId}`,
        fingerprint: `fp-${th.clientThreadId}`,
        ts: ts + 1,
        localMessageId: `lm-${th.clientThreadId}`,
        message: {
          id: `m-${th.clientThreadId}`,
          role: 'user',
          text: th.text || `msg for ${th.clientThreadId}`,
          status: 'complete',
        },
      });
    }
  } finally {
    store.close();
  }
  return dbPath;
}

test('A19: migrateLegacyQaThreadsToVpc rejects client_thread_id collision in vpcDb with 409 MIGRATION_CONFLICT', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const vpcId = 'vpc:r1220-qa-cid-conflict';
  const vpcDbPath = registry.resolveTranscriptPath(vpcId);

  // First migration puts clientThreadId 'qa-dup-client' with localConversationId 'loc-first' into vpcDb.
  const ownerDb1 = createOwnerDb(registry, 'desktop/r1220-owner-1', [
    { clientThreadId: 'qa-dup-client', localConversationId: 'loc-first', title: 'First copy' },
  ]);
  const first = migrateLegacyQaThreadsToVpc({
    ownerDbPath: ownerDb1,
    vpcDbPath,
    registry,
    vpcId,
    predicate: () => true,
    dryRun: false,
    backupDir,
  });
  assert.equal(first.migrated, true);

  // Second owner DB has same client_thread_id 'qa-dup-client' but DIFFERENT local_conversation_id 'loc-second'.
  const ownerDb2 = createOwnerDb(registry, 'desktop/r1220-owner-2', [
    { clientThreadId: 'qa-dup-client', localConversationId: 'loc-second', title: 'Second copy' },
  ]);
  const owner2DumpBefore = dumpAllChatTables(ownerDb2);
  const vpcDumpBefore = dumpAllChatTables(vpcDbPath);

  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath: ownerDb2,
      vpcDbPath,
      registry,
      vpcId,
      predicate: () => true,
      dryRun: false,
      backupDir,
    }),
    (err) => err?.code === 'MIGRATION_CONFLICT' && err?.httpStatus === 409,
    'client_thread_id collision must fail closed with 409 MIGRATION_CONFLICT',
  );

  assert.deepEqual(dumpAllChatTables(ownerDb2), owner2DumpBefore, 'ownerDb2 unchanged on conflict');
  assert.deepEqual(dumpAllChatTables(vpcDbPath), vpcDumpBefore, 'vpcDb unchanged on conflict');
});

test('A19: mid-migration failure during registry step compensates vpcDb cleanly (preserving prior archived threads) so retry succeeds', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const vpcId = 'vpc:r1220-qa-reg-fail';
  const vpcDbPath = registry.resolveTranscriptPath(vpcId);

  const ownerDbPath = createOwnerDb(registry, 'desktop/r1220-reg-fail', [
    { clientThreadId: 'owner-keep', localConversationId: 'loc-keep', title: 'Keep' },
    { clientThreadId: 'qa-batch-1', localConversationId: 'loc-qa-1', title: 'QA Batch 1' },
    { clientThreadId: 'qa-batch-2', localConversationId: 'loc-qa-2', title: 'QA Batch 2' },
  ]);

  // First migrate qa-batch-1 so vpcDb already contains prior archived data.
  const batch1 = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId,
    predicate: (th) => th.clientThreadId === 'qa-batch-1',
    dryRun: false,
    backupDir,
  });
  assert.equal(batch1.migrated, true);

  const ownerBeforeBatch2 = dumpAllChatTables(ownerDbPath);
  const vpcBeforeBatch2 = dumpAllChatTables(vpcDbPath);

  // Inject a failure in archiveSession AFTER insertRowsIntoDb(vpcDb) and verifyDbParity succeeded.
  const failingRegistry = {
    getSession: (id) => registry.getSession(id),
    createSession: (args) => registry.createSession(args),
    resolveTranscriptPath: (id) => registry.resolveTranscriptPath(id),
    archiveSession: () => {
      throw Object.assign(new Error('Simulated registry failure'), { code: 'SIMULATED_REGISTRY_ERROR', httpStatus: 500 });
    },
  };

  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath,
      registry: failingRegistry,
      vpcId,
      predicate: (th) => th.clientThreadId === 'qa-batch-2',
      dryRun: false,
      backupDir,
    }),
    (err) => err?.code === 'SIMULATED_REGISTRY_ERROR',
  );

  // Owner DB must stay untouched AND vpcDb must NOT retain partial qa-batch-2 rows (while keeping qa-batch-1!).
  assert.deepEqual(dumpAllChatTables(ownerDbPath), ownerBeforeBatch2, 'ownerDb unchanged after registry failure');
  assert.deepEqual(dumpAllChatTables(vpcDbPath), vpcBeforeBatch2, 'vpcDb compensated back to exact pre-batch2 state');

  // Retry with healthy registry must succeed cleanly without MIGRATION_CONFLICT!
  const retry = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId,
    predicate: (th) => th.clientThreadId === 'qa-batch-2',
    dryRun: false,
    backupDir,
  });
  assert.equal(retry.migrated, true);
  assert.deepEqual(retry.matchedThreadIds, ['qa-batch-2']);

  // Third run with same predicate finds 0 remaining matches.
  const rerun = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId,
    predicate: (th) => th.clientThreadId === 'qa-batch-2',
    dryRun: false,
    backupDir,
  });
  assert.equal(rerun.migrated, false);
  assert.equal(rerun.matchedThreadCount, 0);
});

test('A19: concurrent INSERT or in-place UPDATE in ownerDb between copy and delete aborts cleanly, compensates vpcDb, and loses zero data', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerScope = 'desktop/r1220-concurrent';
  const ownerDbPath = createOwnerDb(registry, ownerScope, [
    { clientThreadId: 'owner-keep', localConversationId: 'loc-keep', title: 'Personal' },
    { clientThreadId: 'qa-race-insert', localConversationId: 'loc-race-ins', title: 'Race Insert' },
    { clientThreadId: 'qa-race-update', localConversationId: 'loc-race-upd', title: 'Original Title' },
  ]);

  // Subcase A: concurrent INSERT into ownerDb right before deleteRowsFromDb.
  const vpcInsPath = registry.resolveTranscriptPath('vpc:r1220-race-ins');
  let injectedInsert = false;
  const insertRaceRegistry = {
    getSession: (id) => registry.getSession(id),
    createSession: (args) => registry.createSession(args),
    resolveTranscriptPath: (id) => registry.resolveTranscriptPath(id),
    archiveSession: (id, opts) => {
      const res = registry.archiveSession(id, opts);
      if (!injectedInsert) {
        injectedInsert = true;
        const concurrentStore = openChatStore({ dataDir: registry.chatDir, ownerScope });
        try {
          concurrentStore.acceptRequest({
            clientThreadId: 'qa-race-insert',
            requestId: 'req-concurrent-extra',
            fingerprint: 'fp-concurrent-extra',
            ts: 1_800_400_050_000,
            localMessageId: 'lm-concurrent-extra',
            message: {
              id: 'm-concurrent-extra',
              role: 'user',
              text: 'Concurrent message written mid-migration',
              status: 'complete',
            },
          });
        } finally {
          concurrentStore.close();
        }
      }
      return res;
    },
  };

  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath: vpcInsPath,
      registry: insertRaceRegistry,
      vpcId: 'vpc:r1220-race-ins',
      predicate: (th) => th.clientThreadId === 'qa-race-insert',
      dryRun: false,
      backupDir,
    }),
    (err) => err?.code === 'MIGRATION_DELETE_FAILED',
    'concurrent INSERT must abort delete with MIGRATION_DELETE_FAILED',
  );

  // vpcDb must be compensated (0 rows for loc-race-ins) so retry succeeds cleanly and includes the new message!
  const vpcInsAfterAbort = new DatabaseSync(vpcInsPath, { readOnly: true });
  try {
    assert.equal(vpcInsAfterAbort.prepare('SELECT COUNT(*) AS n FROM threads').get().n, 0);
  } finally {
    vpcInsAfterAbort.close();
  }

  const retryInsert = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath: vpcInsPath,
    registry,
    vpcId: 'vpc:r1220-race-ins',
    predicate: (th) => th.clientThreadId === 'qa-race-insert',
    dryRun: false,
    backupDir,
  });
  assert.equal(retryInsert.migrated, true);
  assert.equal(retryInsert.tableCounts.messages, 2, 'retry must include the concurrently inserted message');

  // Subcase B: concurrent in-place UPDATE (same row count!) in ownerDb right before deleteRowsFromDb.
  const vpcUpdPath = registry.resolveTranscriptPath('vpc:r1220-race-upd');
  let injectedUpdate = false;
  const updateRaceRegistry = {
    getSession: (id) => registry.getSession(id),
    createSession: (args) => registry.createSession(args),
    resolveTranscriptPath: (id) => registry.resolveTranscriptPath(id),
    archiveSession: (id, opts) => {
      const res = registry.archiveSession(id, opts);
      if (!injectedUpdate) {
        injectedUpdate = true;
        const writerDb = new DatabaseSync(ownerDbPath);
        try {
          writerDb.prepare('UPDATE threads SET title = ? WHERE local_conversation_id = ?')
            .run('Updated Title Mid-Migration', 'loc-race-upd');
        } finally {
          writerDb.close();
        }
      }
      return res;
    },
  };

  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath: vpcUpdPath,
      registry: updateRaceRegistry,
      vpcId: 'vpc:r1220-race-upd',
      predicate: (th) => th.clientThreadId === 'qa-race-update',
      dryRun: false,
      backupDir,
    }),
    (err) => err?.code === 'MIGRATION_DELETE_FAILED',
    'concurrent in-place UPDATE must abort delete instead of silently losing the edit',
  );

  // Verify the updated title is still preserved in ownerDb and vpcDb is compensated.
  const ownerCheck = new DatabaseSync(ownerDbPath, { readOnly: true });
  try {
    const row = ownerCheck.prepare('SELECT title FROM threads WHERE local_conversation_id = ?').get('loc-race-upd');
    assert.equal(row?.title, 'Updated Title Mid-Migration');
  } finally {
    ownerCheck.close();
  }

  // Retry succeeds and copies the UPDATED title into vpcDb!
  const retryUpdate = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath: vpcUpdPath,
    registry,
    vpcId: 'vpc:r1220-race-upd',
    predicate: (th) => th.clientThreadId === 'qa-race-update',
    dryRun: false,
    backupDir,
  });
  assert.equal(retryUpdate.migrated, true);
  const vpcUpdCheck = new DatabaseSync(vpcUpdPath, { readOnly: true });
  try {
    const row = vpcUpdCheck.prepare('SELECT title FROM threads WHERE local_conversation_id = ?').get('loc-race-upd');
    assert.equal(row?.title, 'Updated Title Mid-Migration', 'retry must migrate the updated content losslessly');
  } finally {
    vpcUpdCheck.close();
  }
});

test('A19: mid-rollback failure during vpcDb cleanup compensates ownerDb cleanly so retry succeeds without ROLLBACK_CONFLICT', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const vpcId = 'vpc:r1220-rb-fail';
  const vpcDbPath = registry.resolveTranscriptPath(vpcId);

  const ownerDbPath = createOwnerDb(registry, 'desktop/r1220-rb-fail', [
    { clientThreadId: 'owner-keep', localConversationId: 'loc-keep', title: 'Personal' },
    { clientThreadId: 'qa-rb-1', localConversationId: 'loc-rb-1', title: 'QA Rollback Target' },
  ]);
  const preMigrationDump = dumpAllChatTables(ownerDbPath);

  const migrated = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId,
    predicate: (th) => th.clientThreadId === 'qa-rb-1',
    dryRun: false,
    backupDir,
  });
  assert.equal(migrated.migrated, true);
  const ownerBeforeRollback = dumpAllChatTables(ownerDbPath);
  const vpcBeforeRollback = dumpAllChatTables(vpcDbPath);

  // Add a BEFORE DELETE trigger on vpcDb.threads to simulate a cleanup failure AFTER insertRowsIntoDb(ownerDb) succeeds.
  const triggerDb = new DatabaseSync(vpcDbPath);
  try {
    triggerDb.exec(`
      CREATE TRIGGER fail_delete_on_threads
      BEFORE DELETE ON threads
      BEGIN
        SELECT RAISE(ABORT, 'simulated_vpc_cleanup_failure');
      END;
    `);
  } finally {
    triggerDb.close();
  }

  assert.throws(
    () => rollbackVpcMigration({
      ownerDbPath,
      vpcDbPath,
      threadIds: ['qa-rb-1'],
    }),
    /simulated_vpc_cleanup_failure/,
  );

  // ownerDb MUST be compensated back (no duplicate qa-rb-1 left in ownerDb) and vpcDb retains qa-rb-1!
  assert.deepEqual(dumpAllChatTables(ownerDbPath), ownerBeforeRollback, 'ownerDb compensated cleanly after failed rollback cleanup');
  assert.deepEqual(dumpAllChatTables(vpcDbPath), vpcBeforeRollback, 'vpcDb still intact after aborted cleanup');

  // Drop the simulated fault trigger and retry rollback -> must succeed cleanly without ROLLBACK_CONFLICT!
  const dropDb = new DatabaseSync(vpcDbPath);
  try {
    dropDb.exec('DROP TRIGGER fail_delete_on_threads;');
  } finally {
    dropDb.close();
  }

  const retryRollback = rollbackVpcMigration({
    ownerDbPath,
    vpcDbPath,
    threadIds: ['qa-rb-1'],
  });
  assert.equal(retryRollback.rolledBack, true);
  assert.equal(retryRollback.restoredThreadCount, 1);
  assert.deepEqual(dumpAllChatTables(ownerDbPath), preMigrationDump, 'retried rollback restores exact pre-migration parity');
});
