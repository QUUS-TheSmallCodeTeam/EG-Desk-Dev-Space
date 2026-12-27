import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-flist-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('file_list does not set truncated:true when only sensitive files or escaping symlinks remain beyond maxEntries', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.mkdirSync(outside, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(leased, 'credentials.json'), 'blocked');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(leased, 'z_escape'));

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:flist-oracle',
    label: 'Flist Oracle',
    agentProfileId: 'qa',
    computeAccount: 'acct:flist-oracle',
    lease: { allowTools: ['file_list'], allowPaths: [leased] },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  const res = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_list',
    params: { path: leased, maxEntries: 1 },
  });

  assert.equal(res.ok, true);
  assert.deepEqual(res.data.entries.map((e) => e.name), ['a.txt']);
  assert.equal(
    res.data.truncated,
    false,
    'hidden sensitive files or escaping symlinks must not trigger truncated:true',
  );
});

test('file_list accounts for exact envelope byte size on deep relativePath and does not set redacted:true from truncated entries', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  const deepRel = 'packages/sub-module-alpha/components/workspace/canvas-layout-engine/nested-directory-for-broker-test';
  const deepDir = path.join(leased, deepRel);
  fs.mkdirSync(deepDir, { recursive: true, mode: 0o700 });
  for (let i = 0; i < 12; i += 1) {
    fs.writeFileSync(path.join(deepDir, `file-${String(i).padStart(2, '0')}.txt`), 'x');
  }

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:flist-bytes',
    label: 'Flist Bytes',
    agentProfileId: 'qa',
    computeAccount: 'acct:flist-bytes',
    lease: { allowTools: ['file_list'], allowPaths: [leased], maxBytes: 512 },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  const deepRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_list',
    params: { path: deepDir, maxBytes: 512 },
  });

  assert.equal(deepRes.ok, true, 'file_list must truncate entries cleanly instead of failing PAYLOAD_TOO_LARGE');
  assert.equal(deepRes.data.truncated, true);
  assert.ok(deepRes.data.entries.length >= 1, 'at least one entry must fit within 512 bytes');
  assert.ok(deepRes.bytesFed <= 512, `bytesFed (${deepRes.bytesFed}) must stay within maxBytes (512)`);

  // Verify an entry dropped by maxBytes cap does not spuriously mark redacted:true.
  const redDir = path.join(leased, 'red-check');
  fs.mkdirSync(redDir, { mode: 0o700 });
  fs.writeFileSync(path.join(redDir, 'a-clean.txt'), 'ok');
  fs.writeFileSync(path.join(redDir, 'z-TAG_MASK_ME.txt'), 'ok');

  const customBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    sanitizer: (text) => text.replace(/TAG_MASK_ME/g, '[MASKED]'),
  });
  const redRes = await customBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_list',
    params: { path: redDir, maxBytes: 135 },
  });

  assert.equal(redRes.ok, true);
  assert.deepEqual(redRes.data.entries.map((e) => e.name), ['a-clean.txt']);
  assert.equal(redRes.data.truncated, true);
  assert.equal(redRes.redacted, false, 'an entry dropped by maxBytes must not flip redacted to true');
});

test('resolveAllowedRootsAndTarget re-validates allowedRootResolver targetPath overrides against empty and sensitive paths', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:resolver-override',
    label: 'Resolver Override',
    agentProfileId: 'qa',
    computeAccount: 'acct:resolver-override',
    lease: { allowTools: ['file_list', 'file_read'], allowPaths: [leased] },
  });

  const emptyOverrideBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    allowedRootResolver: async () => ({ allowedRoots: [leased], targetPath: '   ' }),
  });
  const emptyRes = await emptyOverrideBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_list',
    params: { path: 'anything.txt' },
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.code, 'INVALID_PATH');

  const sensitiveOverrideBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    allowedRootResolver: async () => ({ allowedRoots: [leased], targetPath: path.join(leased, '.env') }),
  });
  const missingEnvRes = await sensitiveOverrideBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: 'alias' },
  });
  assert.equal(missingEnvRes.ok, false);
  assert.equal(missingEnvRes.code, 'SENSITIVE_PATH_BLOCKED', 'missing sensitive targetPath must not leak existence via PATH_NOT_FOUND');
});
