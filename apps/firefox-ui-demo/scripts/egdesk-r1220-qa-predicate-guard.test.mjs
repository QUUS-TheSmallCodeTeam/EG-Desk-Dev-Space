import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openChatStore } from '../helper/egdesk-chat-store.mjs';
import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { migrateLegacyQaThreadsToVpc } from '../helper/egdesk-vpc-ontology-bridge.mjs';

function makePrivateTmpDir(t, prefix = 'egdesk-r1220-qa-pred-') {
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

function seedSyntheticOwnerDb(registry, ownerScope = 'desktop/r1220-qa-pred') {
  const chatStore = openChatStore({ dataDir: registry.chatDir, ownerScope });
  const ownerDbPath = path.join(
    registry.chatDir,
    `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`,
  );
  const T = 1_800_300_000_000;
  try {
    chatStore.createConversation({
      clientThreadId: 'owner-personal-keep',
      localConversationId: 'loc-owner-keep',
      title: 'Personal thread',
      createdAt: T,
    });
    chatStore.createConversation({
      clientThreadId: 'qa-synth-1',
      localConversationId: 'loc-qa-synth-1',
      title: '[QA] Synthetic room',
      createdAt: T + 1000,
    });
  } finally {
    chatStore.close();
  }
  return ownerDbPath;
}

test('A18: migrateLegacyQaThreadsToVpc rejects async and generator predicates up front (dryRun and live, including empty DB)', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerDbPath = seedSyntheticOwnerDb(registry);
  const ownerHashBefore = sha256File(ownerDbPath);
  const vpcDbPath = registry.resolveTranscriptPath('vpc:r1220-qa-async');

  // async () => false used to coerce Promise to Boolean(Promise) === true and match ALL rows!
  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath,
      registry,
      vpcId: 'vpc:r1220-qa-async',
      predicate: async () => false,
      dryRun: true,
    }),
    (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
    'dryRun must reject async predicate instead of treating Promise as true',
  );

  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath,
      registry,
      vpcId: 'vpc:r1220-qa-async',
      predicate: async () => false,
      dryRun: false,
      backupDir,
    }),
    (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
    'live migration must reject async predicate before backup or writes',
  );
  assert.deepEqual(fs.readdirSync(backupDir), [], 'no backup created on async predicate rejection');
  assert.equal(fs.existsSync(vpcDbPath), false, 'no vpcDbPath created on async predicate rejection');
  assert.equal(sha256File(ownerDbPath), ownerHashBefore, 'owner DB untouched on async predicate rejection');

  // Generator and async generator functions must also be rejected up front.
  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath,
      registry,
      vpcId: 'vpc:r1220-qa-async',
      predicate: function* () { yield false; },
      dryRun: true,
    }),
    (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
    'generator predicate must be rejected',
  );

  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath,
      registry,
      vpcId: 'vpc:r1220-qa-async',
      predicate: async function* () { yield false; },
      dryRun: true,
    }),
    (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
    'async generator predicate must be rejected',
  );

  // Even on an empty DB (0 threads), async predicate must still fail closed.
  const emptyScope = 'desktop/r1220-qa-empty';
  const emptyStore = openChatStore({ dataDir: registry.chatDir, ownerScope: emptyScope });
  emptyStore.close();
  const emptyOwnerDbPath = path.join(
    registry.chatDir,
    `chat-${createHash('sha256').update(emptyScope).digest('hex')}.sqlite`,
  );
  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath: emptyOwnerDbPath,
      vpcDbPath,
      registry,
      vpcId: 'vpc:r1220-qa-async',
      predicate: async () => false,
      dryRun: true,
    }),
    (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
    'async predicate must fail closed even when DB has 0 threads',
  );
});

test('A18: migrateLegacyQaThreadsToVpc rejects non-boolean and Promise return values from synchronous predicates (dryRun and live)', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerDbPath = seedSyntheticOwnerDb(registry);
  const ownerHashBefore = sha256File(ownerDbPath);
  const vpcDbPath = registry.resolveTranscriptPath('vpc:r1220-qa-nonbool');

  const invalidPredicates = [
    { label: "string 'false'", fn: () => 'false' },
    { label: "string '0'", fn: () => '0' },
    { label: 'Promise.resolve(false)', fn: () => Promise.resolve(false) },
    { label: 'Promise.reject(err)', fn: () => Promise.reject(new Error('late-rejection')) },
    { label: 'thenable object', fn: () => ({ then: () => {} }) },
    { label: 'plain object', fn: () => ({}) },
    { label: 'empty array', fn: () => [] },
    { label: 'number 1', fn: () => 1 },
    { label: 'number 0', fn: () => 0 },
    { label: 'null', fn: () => null },
    { label: 'undefined', fn: () => undefined },
  ];

  for (const { label, fn } of invalidPredicates) {
    assert.throws(
      () => migrateLegacyQaThreadsToVpc({
        ownerDbPath,
        vpcDbPath,
        registry,
        vpcId: 'vpc:r1220-qa-nonbool',
        predicate: fn,
        dryRun: true,
      }),
      (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
      `dryRun must reject predicate returning ${label}`,
    );

    assert.throws(
      () => migrateLegacyQaThreadsToVpc({
        ownerDbPath,
        vpcDbPath,
        registry,
        vpcId: 'vpc:r1220-qa-nonbool',
        predicate: fn,
        dryRun: false,
        backupDir,
      }),
      (err) => err?.code === 'INVALID_MIGRATION_OPTIONS',
      `live migration must reject predicate returning ${label}`,
    );
  }

  assert.equal(fs.existsSync(vpcDbPath), false, 'no stray vpcDbPath created after non-boolean predicate rejection');
  assert.equal(sha256File(ownerDbPath), ownerHashBefore, 'owner DB untouched after non-boolean predicate rejection');
});

test('A18/A19: explicit boolean predicate gives identical selection in dryRun and live, and 0-match live run does not create an empty vpcDbPath', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerDbPath = seedSyntheticOwnerDb(registry);
  const ownerHashBefore = sha256File(ownerDbPath);
  const zeroVpcDbPath = registry.resolveTranscriptPath('vpc:r1220-qa-zero');

  // 0-match live run must NOT leave an uninitialized 0-byte vpcDbPath file behind.
  const zeroRes = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath: zeroVpcDbPath,
    registry,
    vpcId: 'vpc:r1220-qa-zero',
    predicate: () => false,
    dryRun: false,
    backupDir,
  });
  assert.equal(zeroRes.dryRun, false);
  assert.equal(zeroRes.migrated, false);
  assert.equal(zeroRes.matchedThreadCount, 0);
  assert.equal(fs.existsSync(zeroVpcDbPath), false, '0-match live run must not create a 0-byte vpcDbPath file');
  assert.equal(sha256File(ownerDbPath), ownerHashBefore, '0-match live run must not modify owner DB');

  // Explicit boolean selection matches identically between default dryRun and live apply.
  const pred = (thread) => thread.clientThreadId === 'qa-synth-1';
  const vpcDbPath = registry.resolveTranscriptPath('vpc:r1220-qa-match');
  const preview = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId: 'vpc:r1220-qa-match',
    predicate: pred,
  });
  assert.equal(preview.dryRun, true, 'dryRun defaults to true');
  assert.deepEqual(preview.matchedThreadIds, ['qa-synth-1']);
  assert.deepEqual(preview.matchedLocalConversationIds, ['loc-qa-synth-1']);
  assert.equal(sha256File(ownerDbPath), ownerHashBefore);

  const live = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId: 'vpc:r1220-qa-match',
    predicate: pred,
    dryRun: false,
    backupDir,
  });
  assert.equal(live.migrated, true);
  assert.deepEqual(live.matchedThreadIds, preview.matchedThreadIds);
  assert.deepEqual(live.matchedLocalConversationIds, preview.matchedLocalConversationIds);
  assert.deepEqual(live.tableCounts, preview.tableCounts);
});
