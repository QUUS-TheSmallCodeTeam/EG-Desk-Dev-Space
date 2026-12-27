import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev-ts-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('recordReceipt clamps clock timestamps exceeding Number.MAX_SAFE_INTEGER so receipts survive reload', (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const receiptsPath = path.join(dir, 'audit-receipts.jsonl');

  const clockValues = [
    Number.MAX_SAFE_INTEGER + 10,
    1e20,
    -0,
    1_760_000_000_500.9,
  ];
  let idx = 0;
  const broker = createOwnerResourceBroker({
    registry,
    receiptsPath,
    clock: () => clockValues[Math.min(idx++, clockValues.length - 1)],
  });

  for (let i = 0; i < clockValues.length; i += 1) {
    const rec = broker.recordExternalAuditReceipt({
      vpcId: 'vpc:rev-ts',
      tool: 'file_read',
      ok: true,
      code: `TS_${i}`,
    });
    assert.equal(
      Number.isSafeInteger(rec.ts) && rec.ts >= 0,
      true,
      `receipt ${i} ts (${rec.ts}) must be a safe non-negative integer`,
    );
  }

  const reloaded = createOwnerResourceBroker({ registry, receiptsPath }).getAuditReceipts({ limit: 20 });
  assert.deepEqual(
    reloaded.map((r) => r.code),
    ['TS_0', 'TS_1', 'TS_2', 'TS_3'],
    'all receipts including those recorded with >MAX_SAFE_INTEGER clock values must survive reload',
  );
  assert.equal(reloaded[3].ts, 1_760_000_000_500);
});
