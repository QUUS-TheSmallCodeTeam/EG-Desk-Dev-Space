import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rcpt-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('normalizePersistedReceipt rejects control chars across consecutive lines without regex lastIndex leak', (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const receiptsPath = path.join(dir, 'audit-receipts.jsonl');

  const lines = [
    // Control char at index 15 leaves a global regex lastIndex at 16 if .test() is misused.
    JSON.stringify({
      receiptId: 'rcpt-0123456789\u0007',
      vpcId: 'vpc:alpha',
      resourceHost: 'pc:owner',
      tool: 'file_read',
      ok: true,
      code: 'OK',
      bytesFed: 10,
      redacted: false,
      ts: 1000,
    }),
    // Shorter receiptId with control char at index 3 must STILL be rejected.
    JSON.stringify({
      receiptId: 'bad\nid',
      vpcId: 'vpc:alpha',
      resourceHost: 'pc:owner',
      tool: 'file_read',
      ok: true,
      code: 'OK',
      bytesFed: 10,
      redacted: false,
      ts: 1001,
    }),
    // Control char in resourceHost followed by control char in tool at earlier index.
    JSON.stringify({
      receiptId: 'rcpt-host-ctrl',
      vpcId: 'vpc:alpha',
      resourceHost: 'pc:owner-host\u0000',
      tool: 'file_read',
      ok: true,
      code: 'OK',
      bytesFed: 10,
      redacted: false,
      ts: 1002,
    }),
    JSON.stringify({
      receiptId: 'rcpt-tool-ctrl',
      vpcId: 'vpc:alpha',
      resourceHost: 'pc:owner',
      tool: 'f\n',
      ok: true,
      code: 'OK',
      bytesFed: 10,
      redacted: false,
      ts: 1003,
    }),
    // Valid line must survive.
    JSON.stringify({
      receiptId: 'rcpt-valid-1',
      vpcId: 'vpc:alpha',
      resourceHost: 'pc:owner',
      tool: 'file_read',
      ok: true,
      code: 'OK',
      bytesFed: 12,
      redacted: false,
      ts: 1004,
    }),
  ];
  fs.writeFileSync(receiptsPath, `${lines.join('\n')}\n`, { mode: 0o600 });

  const broker = createOwnerResourceBroker({ registry, receiptsPath });
  const loaded = broker.getAuditReceipts({ limit: 20 });
  assert.deepEqual(
    loaded.map((entry) => entry.receiptId),
    ['rcpt-valid-1'],
    'only the clean receipt must load; every control-char receipt must be rejected',
  );
});

test('recordReceipt does not retain unpersisted ghost receipts in memory when persistence fails', (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const receiptsPath = path.join(dir, 'audit-receipts.jsonl');

  const broker = createOwnerResourceBroker({ registry, receiptsPath });
  broker.recordExternalAuditReceipt({
    vpcId: 'vpc:alpha',
    tool: 'file_read',
    ok: true,
    code: 'OK',
  });

  // Tamper permissions so append fails with INVALID_STORE_SCOPE.
  fs.chmodSync(receiptsPath, 0o644);
  assert.throws(
    () => broker.recordExternalAuditReceipt({
      vpcId: 'vpc:alpha',
      tool: 'file_read',
      ok: true,
      code: 'GHOST_ENTRY',
    }),
    (err) => err?.code === 'INVALID_STORE_SCOPE',
  );
  fs.chmodSync(receiptsPath, 0o600);

  const inMemory = broker.getAuditReceipts({ limit: 20 }).map((r) => r.code);
  const reloaded = createOwnerResourceBroker({ registry, receiptsPath })
    .getAuditReceipts({ limit: 20 })
    .map((r) => r.code);
  assert.deepEqual(inMemory, ['OK'], 'failed persistence must not leave a ghost receipt in memory');
  assert.deepEqual(reloaded, ['OK'], 'disk must match in-memory receipts');
});

test('recordReceipt normalizes non-integer, NaN, and negative clock timestamps so receipts survive reload', (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const receiptsPath = path.join(dir, 'audit-receipts.jsonl');

  const clockValues = [1_760_000_000_000.75, Number.NaN, -50, Number.POSITIVE_INFINITY, 1_760_000_000_123];
  let idx = 0;
  const broker = createOwnerResourceBroker({
    registry,
    receiptsPath,
    clock: () => clockValues[Math.min(idx++, clockValues.length - 1)],
  });

  for (let i = 0; i < clockValues.length; i += 1) {
    const rec = broker.recordExternalAuditReceipt({
      vpcId: 'vpc:alpha',
      tool: 'file_read',
      ok: true,
      code: `CODE_${i}`,
    });
    assert.equal(Number.isSafeInteger(rec.ts) && rec.ts >= 0, true, `receipt ${i} ts must be a safe non-negative integer`);
  }

  const reloaded = createOwnerResourceBroker({ registry, receiptsPath }).getAuditReceipts({ limit: 20 });
  assert.equal(reloaded.length, clockValues.length, 'all recorded receipts must survive reload');
  assert.equal(reloaded[0].ts, 1_760_000_000_000);
  assert.equal(reloaded[4].ts, 1_760_000_000_123);
});
