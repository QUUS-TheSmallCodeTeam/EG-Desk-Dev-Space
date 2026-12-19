import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  OWNER_HOST_ID,
  VPC_ID_PATTERN,
  VPC_ISOLATION_NOTICE,
  VPC_PURGED_SOURCE_NOTICE,
  openVpcSessionRegistry,
} from '../helper/egdesk-vpc-session.mjs';
import {
  BROKER_ALLOWED_TOOLS,
  BROKER_FORBIDDEN_SCOPES,
  BROKER_MAX_READ_BYTES,
  createLocalLoopbackBrokerTransport,
  createOwnerResourceBroker,
} from '../helper/egdesk-resource-broker.mjs';
import {
  migrateLegacyQaThreadsToVpc,
  proposeOntologyFactFromVpc,
  resolveVpcOntologySource,
  rollbackVpcMigration,
} from '../helper/egdesk-vpc-ontology-bridge.mjs';
import { openChatStore } from '../helper/egdesk-chat-store.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';

const RAW_ONTOLOGY_GRAPH = fs.readFileSync(
  new URL('../overlay/resources/ontology/graph.json', import.meta.url),
);

function makePrivateTmpDir(t, prefix = 'egdesk-vpc-test-') {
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

test('VPC session registry enforces 5-axis isolation, 0700/0600 permissions, revision monotonicity, revocation, archive, and purge stub', (t) => {
  assert.equal(OWNER_HOST_ID, 'pc:owner');
  assert.equal(
    VPC_ISOLATION_NOTICE,
    '논리적 가상 PC 세션(같은 기기 내 데이터·대화·권한 분리; OS VM 격리 아님)',
  );
  assert.equal(VPC_ID_PATTERN.test('vpc:qa-runner-01'), true);
  assert.equal(VPC_ID_PATTERN.test('pc:owner'), false);
  assert.equal(VPC_ID_PATTERN.test('vpc:../escape'), false);
  assert.equal(VPC_ID_PATTERN.test('vpc:UPPER'), false);

  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const workspaceDir = path.join(root, 'workspace');
  fs.mkdirSync(workspaceDir, { mode: 0o700 });

  let now = 1_800_000_000_000;
  const registry = openVpcSessionRegistry({ dataDir, clock: () => now });

  // Verify 0700 dir permissions on created vpc/chat dirs.
  assert.equal(fs.lstatSync(registry.vpcDir).mode & 0o777, 0o700);
  assert.equal(fs.lstatSync(registry.chatDir).mode & 0o777, 0o700);

  const created = registry.createSession({
    vpcId: 'vpc:qa-alpha',
    label: 'QA Runner Alpha',
    agentProfileId: 'qa-reviewer',
    computeAccount: { provider: 'openai', accountId: 'team-qa-slot', billingOwner: 'qa-team' },
    lease: {
      allowTools: ['file_read', 'file_list', 'desk_inspect'],
      allowPaths: [workspaceDir],
      allowBoardIds: ['board-shared-1'],
      expiresAt: now + 60_000,
    },
  });

  // Verify 5 orthogonal axes and P7 honesty notice.
  assert.equal(created.resourceHost, 'pc:owner');
  assert.equal(created.agentHost, 'vpc:qa-alpha');
  assert.deepEqual(created.computeAccount, {
    provider: 'openai',
    accountId: 'team-qa-slot',
    billingOwner: 'qa-team',
  });
  assert.equal(created.transcriptSink.isolatedFromOwner, true);
  assert.equal(created.transcriptSink.path, path.join(registry.chatDir, 'vpc-qa-alpha.sqlite'));
  assert.equal(created.transcriptStorePath, created.transcriptSink.path);
  assert.equal(created.ontologySink, 'pc:owner');
  assert.equal(created.isolationNotice, VPC_ISOLATION_NOTICE);
  assert.equal(created.leaseRevision, 1);
  assert.equal(created.status, 'active');
  assert.equal(created.revokedAt, null);

  // Verify 0600 permissions on registry.json.
  assert.equal(fs.lstatSync(registry.registryPath).mode & 0o777, 0o600);

  // Duplicate VPC rejected.
  assert.throws(
    () => registry.createSession({
      vpcId: 'vpc:qa-alpha',
      label: 'Dup',
      agentProfileId: 'qa-reviewer',
      computeAccount: 'acct:dup',
    }),
    (err) => err.code === 'VPC_ALREADY_EXISTS',
  );

  // Forbidden scopes rejected at registry creation/update layer too.
  for (const forbidden of BROKER_FORBIDDEN_SCOPES) {
    assert.throws(
      () => registry.createSession({
        vpcId: 'vpc:bad-scope',
        label: 'Bad',
        agentProfileId: 'qa-reviewer',
        computeAccount: 'acct:bad',
        lease: { allowTools: ['file_read', forbidden] },
      }),
      (err) => err.code === 'FORBIDDEN_LEASE_SCOPE',
    );
  }

  // Persistence survives fresh registry reopen.
  const reopened = openVpcSessionRegistry({ dataDir, clock: () => now });
  assert.equal(reopened.getSession('vpc:qa-alpha')?.vpcId, 'vpc:qa-alpha');
  assert.equal(reopened.listSessions().length, 1);

  // Lease active check, revision check, expiration check.
  assert.equal(reopened.isLeaseActive('vpc:qa-alpha', { now, expectedRevision: 1 }).active, true);
  assert.equal(reopened.isLeaseActive('vpc:qa-alpha', { now, expectedRevision: 99 }).code, 'LEASE_REVISION_MISMATCH');
  assert.equal(reopened.isLeaseActive('vpc:qa-alpha', { now: now + 60_000, expectedRevision: 1 }).code, 'LEASE_EXPIRED');
  assert.equal(reopened.isLeaseActive('vpc:missing-one').code, 'VPC_NOT_FOUND');

  // Monotonic lease revision bump on updateLease.
  now += 1000;
  const updated = registry.updateLease('vpc:qa-alpha', {
    allowTools: ['file_read', 'ontology_propose'],
    expiresAt: now + 120_000,
  });
  assert.equal(updated.leaseRevision, 2);
  assert.equal(registry.isLeaseActive('vpc:qa-alpha', { now, expectedRevision: 1 }).code, 'LEASE_REVISION_MISMATCH');
  assert.equal(registry.isLeaseActive('vpc:qa-alpha', { now, expectedRevision: 2 }).active, true);

  // Immediate revocation bumps revision and sets revokedAt; revoked lease cannot be patched.
  now += 500;
  const revoked = registry.revokeLease('vpc:qa-alpha', { reason: 'owner_cancelled' });
  assert.equal(revoked.leaseRevision, 3);
  assert.equal(revoked.revokedAt, now);
  assert.equal(revoked.lease.revokedAt, now);
  assert.equal(revoked.lease.revokedReason, 'owner_cancelled');
  // Both pre-revocation and post-revocation expectedRevision report LEASE_REVOKED.
  assert.equal(reopened.isLeaseActive('vpc:qa-alpha', { now, expectedRevision: 2 }).code, 'LEASE_REVOKED');
  assert.equal(reopened.isLeaseActive('vpc:qa-alpha', { now, expectedRevision: 3 }).code, 'LEASE_REVOKED');
  assert.throws(
    () => registry.updateLease('vpc:qa-alpha', { allowTools: ['file_read'] }),
    (err) => err.code === 'LEASE_REVOKED',
  );

  // Archive hides from default listSessions, visible with includeArchived: true.
  const archived = registry.archiveSession('vpc:qa-alpha');
  assert.equal(archived.status, 'archived');
  assert.equal(registry.listSessions().length, 0);
  assert.equal(registry.listSessions({ includeArchived: true }).length, 1);

  // Create fake VPC transcript + sidecar + owner chat file; purgeTranscripts deletes ONLY VPC files and keeps stub.
  const vpcDbFile = created.transcriptStorePath;
  const ownerDbFile = path.join(registry.chatDir, 'chat-owner-do-not-touch.sqlite');
  fs.writeFileSync(vpcDbFile, 'vpc-data', { mode: 0o600 });
  fs.writeFileSync(`${vpcDbFile}-wal`, 'vpc-wal', { mode: 0o600 });
  fs.writeFileSync(ownerDbFile, 'owner-personal-data', { mode: 0o600 });

  const purgeRes = registry.purgeTranscripts('vpc:qa-alpha', { reason: 'cleanup_done' });
  assert.equal(purgeRes.purged, true);
  assert.equal(purgeRes.notice, VPC_PURGED_SOURCE_NOTICE);
  assert.equal(fs.existsSync(vpcDbFile), false);
  assert.equal(fs.existsSync(`${vpcDbFile}-wal`), false);
  assert.equal(fs.existsSync(ownerDbFile), true, 'Owner personal chat DB must NEVER be touched by VPC purge');
  const stub = registry.getSession('vpc:qa-alpha');
  assert.ok(stub, 'Provenance stub must remain after purgeTranscripts');
  assert.equal(stub.transcriptsPurgedAt, now);

  // Negative control: symlink dataDir and loose permissions dataDir rejected.
  const realDir = path.join(root, 'real-dir');
  fs.mkdirSync(realDir, { mode: 0o700 });
  const symDir = path.join(root, 'sym-data');
  fs.symlinkSync(realDir, symDir);
  assert.throws(() => openVpcSessionRegistry({ dataDir: symDir }), (err) => err.code === 'INVALID_STORE_SCOPE');

  const looseDir = path.join(root, 'loose-data');
  fs.mkdirSync(looseDir, { mode: 0o755 });
  fs.chmodSync(looseDir, 0o755);
  assert.throws(() => openVpcSessionRegistry({ dataDir: looseDir }), (err) => err.code === 'INVALID_STORE_SCOPE');
});

test('Resource Broker enforces file allowlist, secret redaction, 128 KiB cap, and hard-blocks traversal, symlinks, sensitive files, and forbidden scopes', async (t) => {
  assert.deepEqual(BROKER_ALLOWED_TOOLS, ['file_read', 'file_list', 'desk_inspect', 'board_read', 'ontology_read']);
  assert.deepEqual(BROKER_FORBIDDEN_SCOPES, ['owner_private_dm', 'browser_cookies', 'credentials', 'external_send']);
  assert.equal(BROKER_MAX_READ_BYTES, 128 * 1024);

  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const allowedDir = path.join(root, 'allowed-project');
  const outsideDir = path.join(root, 'outside-private');
  fs.mkdirSync(allowedDir, { mode: 0o700 });
  fs.mkdirSync(outsideDir, { mode: 0o700 });
  fs.mkdirSync(path.join(allowedDir, '.ssh'), { mode: 0o700 });

  // Build synthetic secrets dynamically via .join('') (zero hardcoded secret literals).
  const fakeApiKey = ['sk', '-', 'test', '9876543210abcdef1234'].join('');
  const fakeGhToken = ['ghp', '_', 'A1b2C3d4E5f6G7h8I9j0K1l2M3'].join('');
  const fakeBearer = ['Bear', 'er ', 'ey', 'JhbGciOiJIUzI1NiJ9', '.', 'ey', 'JzdWIiOiJ0ZXN0In0', '.sig12345678'].join('');
  const fakeEmail = ['owner', '@', 'example.org'].join('');
  const fakePhone = ['010', '-', '1234', '-', '5678'].join('');

  const safeDocPath = path.join(allowedDir, 'report.md');
  fs.writeFileSync(safeDocPath, '# Quarterly Summary\nAll systems nominal.\n', 'utf8');

  const secretDocPath = path.join(allowedDir, 'debug-notes.txt');
  fs.writeFileSync(
    secretDocPath,
    [
      'Diagnostics output:',
      `token=${fakeApiKey}`,
      `gh=${fakeGhToken}`,
      `Authorization: ${fakeBearer}`,
      `contact: ${fakeEmail} / ${fakePhone}`,
      'end-of-log',
    ].join('\n'),
    'utf8',
  );

  // Oversized > 128 KiB file with multi-byte Korean text.
  const largeDocPath = path.join(allowedDir, 'large-korean.txt');
  const chunk = '가나다라마바사아자차카타파하-0123456789\n';
  fs.writeFileSync(largeDocPath, chunk.repeat(4000), 'utf8');
  assert.ok(fs.statSync(largeDocPath).size > BROKER_MAX_READ_BYTES);

  // Outside file & symlinks attempting escape.
  const outsideSecret = path.join(outsideDir, 'private-ledger.txt');
  fs.writeFileSync(outsideSecret, 'TOP SECRET OUTSIDE DATA', 'utf8');
  const escapingFileLink = path.join(allowedDir, 'escape-link.txt');
  fs.symlinkSync(outsideSecret, escapingFileLink);
  const escapingDirLink = path.join(allowedDir, 'escape-dir');
  fs.symlinkSync(outsideDir, escapingDirLink);

  // Sensitive dotfiles / credential files placed INSIDE allowedDir.
  const sensitiveFiles = [
    path.join(allowedDir, '.env'),
    path.join(allowedDir, '.env.production'),
    path.join(allowedDir, '.ssh', 'id_rsa'),
    path.join(allowedDir, 'credentials'),
    path.join(allowedDir, 'credentials.json'),
    path.join(allowedDir, 'key4.db'),
    path.join(allowedDir, 'cookies.sqlite'),
    path.join(allowedDir, 'gemini-decision-key.txt'),
  ];
  for (const sf of sensitiveFiles) {
    fs.writeFileSync(sf, `SENSITIVE=${fakeApiKey}\n`, 'utf8');
  }
  // Symlink inside allowedDir pointing to .env inside allowedDir.
  const sneakyEnvLink = path.join(allowedDir, 'innocent-readme.txt');
  fs.symlinkSync(path.join(allowedDir, '.env'), sneakyEnvLink);

  const registry = openVpcSessionRegistry({ dataDir });
  const session = registry.createSession({
    vpcId: 'vpc:analyst-01',
    label: 'Project Analyst',
    agentProfileId: 'analyst',
    computeAccount: 'acct:analyst',
    lease: {
      allowTools: ['file_read', 'file_list'],
      allowPaths: [allowedDir],
      allowBoardIds: ['board-alpha'],
    },
  });

  const broker = createOwnerResourceBroker({ registry });
  const transport = createLocalLoopbackBrokerTransport(broker);
  assert.equal(transport.transportKind, 'local-loopback');

  // 1. Clean allowed file_read succeeds & audit receipt is content-free.
  const cleanRes = await transport.invokeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: safeDocPath },
  });
  assert.equal(cleanRes.ok, true);
  assert.equal(cleanRes.code, 'OK');
  assert.equal(cleanRes.redacted, false);
  assert.equal(cleanRes.data.content, '# Quarterly Summary\nAll systems nominal.\n');
  assert.equal(cleanRes.receipt.ok, true);
  assert.equal(cleanRes.receipt.resourceHost, OWNER_HOST_ID);
  assert.equal(JSON.stringify(cleanRes.receipt).includes('Quarterly Summary'), false, 'Audit receipt must be content-free');

  // 2. Secret redaction in fed file content.
  const redactedRes = await transport.invokeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: secretDocPath },
  });
  assert.equal(redactedRes.ok, true);
  assert.equal(redactedRes.redacted, true);
  assert.equal(redactedRes.receipt.redacted, true);
  for (const secret of [fakeApiKey, fakeGhToken, fakeBearer, fakeEmail, fakePhone]) {
    assert.equal(redactedRes.data.content.includes(secret), false, 'Raw secret must never leak into VPC feed');
    assert.equal(JSON.stringify(redactedRes.receipt).includes(secret), false, 'Raw secret must never appear in audit receipt');
  }
  assert.ok(redactedRes.data.content.includes('[REDACTED]'));
  assert.ok(redactedRes.data.content.includes('Diagnostics output:'));

  // 3. 128 KiB maxBytes cap enforced even when caller requests 512 KiB, with clean Korean UTF-8 boundary.
  const largeRes = await transport.invokeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: largeDocPath, maxBytes: 512 * 1024 },
  });
  assert.equal(largeRes.ok, true);
  assert.equal(largeRes.data.truncated, true);
  assert.equal(largeRes.data.maxBytes, BROKER_MAX_READ_BYTES);
  assert.ok(Buffer.byteLength(largeRes.data.content, 'utf8') <= BROKER_MAX_READ_BYTES);
  assert.equal(largeRes.data.content.includes('\uFFFD'), false, 'UTF-8 boundary must not produce replacement char');

  // 4. file_list hides sensitive files and escaping symlinks completely.
  const listRes = await transport.invokeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_list',
    params: { path: allowedDir },
  });
  assert.equal(listRes.ok, true);
  const listedNames = listRes.data.entries.map((e) => e.name);
  assert.ok(listedNames.includes('report.md'));
  assert.ok(listedNames.includes('debug-notes.txt'));
  for (const hidden of ['.env', '.env.production', '.ssh', 'credentials', 'credentials.json', 'key4.db', 'cookies.sqlite', 'gemini-decision-key.txt', 'escape-link.txt', 'escape-dir', 'innocent-readme.txt']) {
    assert.equal(listedNames.includes(hidden), false, `file_list must not expose ${hidden}`);
  }

  // 5. Hard-block path traversal (../ and NUL byte).
  for (const badPath of [
    '../outside-private/private-ledger.txt',
    `${allowedDir}/../outside-private/private-ledger.txt`,
    `${safeDocPath}\0.md`,
  ]) {
    const res = await transport.invokeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'file_read',
      params: { path: badPath },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PATH_TRAVERSAL_BLOCKED');
    assert.equal(res.data, null);
    assert.equal(res.bytesFed, 0);
  }

  // 6. Hard-block symlink escape (file symlink & directory symlink).
  for (const escapePath of [escapingFileLink, path.join(escapingDirLink, 'private-ledger.txt')]) {
    const res = await transport.invokeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'file_read',
      params: { path: escapePath },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'SYMLINK_ESCAPE_BLOCKED');
    assert.equal(res.data, null);
    assert.equal(res.bytesFed, 0);
  }

  // 7. Hard-block ALL sensitive dotfiles/credential files + symlink to .env.
  for (const sf of [...sensitiveFiles, sneakyEnvLink]) {
    const res = await transport.invokeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'file_read',
      params: { path: sf },
    });
    assert.equal(res.ok, false, `Expected sensitive file blocked: ${sf}`);
    assert.equal(res.code, 'SENSITIVE_PATH_BLOCKED');
    assert.equal(res.data, null);
    assert.equal(res.bytesFed, 0);
  }

  // 8. Hard-block outside absolute path directly.
  const outsideRes = await transport.invokeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: outsideSecret },
  });
  assert.equal(outsideRes.ok, false);
  assert.equal(outsideRes.code, 'PATH_NOT_PERMITTED');
  assert.equal(outsideRes.data, null);

  // 9. Hard-block forbidden scopes both as tool and as params.scope (even with forged registry!).
  for (const forbidden of BROKER_FORBIDDEN_SCOPES) {
    const resTool = await transport.invokeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: forbidden,
      params: {},
    });
    assert.equal(resTool.ok, false);
    assert.equal(resTool.code, 'TOOL_NOT_PERMITTED');
    assert.equal(resTool.data, null);

    const resParam = await transport.invokeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool: 'file_read',
      params: { path: safeDocPath, scope: forbidden },
    });
    assert.equal(resParam.ok, false);
    assert.equal(resParam.code, 'TOOL_NOT_PERMITTED');
    assert.equal(resParam.data, null);
  }

  // Defense-in-depth: even if a forged mock registry returns a lease claiming to allow owner_private_dm / browser_cookies, broker STILL refuses!
  const forgedBroker = createOwnerResourceBroker({
    registry: {
      isLeaseActive: () => ({
        active: true,
        code: 'LEASE_ACTIVE',
        session: {
          vpcId: 'vpc:forged-test',
          resourceHost: OWNER_HOST_ID,
          leaseRevision: 1,
          lease: {
            allowTools: ['owner_private_dm', 'browser_cookies', 'credentials', 'external_send'],
            allowPaths: [allowedDir],
            allowBoardIds: ['board-alpha'],
          },
        },
      }),
    },
  });
  for (const forbidden of BROKER_FORBIDDEN_SCOPES) {
    const blocked = await forgedBroker.executeFeed({
      vpcId: 'vpc:forged-test',
      leaseRevision: 1,
      tool: forbidden,
      params: {},
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'TOOL_NOT_PERMITTED');
    assert.equal(blocked.data, null);
  }
});

test('Resource Broker enforces desk/board allowBoardIds, strips opaque & owner_private_dm cards, and drops mid-flight revoked feeds with ZERO payload', async (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const registry = openVpcSessionRegistry({ dataDir });
  const fakeToken = ['sk', '-', 'proj', 'ABCDEF1234567890'].join('');

  const session = registry.createSession({
    vpcId: 'vpc:board-helper',
    label: 'Board Helper',
    agentProfileId: 'board-reviewer',
    computeAccount: 'acct:board-team',
    lease: {
      allowTools: ['desk_inspect', 'board_read', 'ontology_read'],
      allowPaths: [],
      allowBoardIds: ['board-public-1'],
    },
  });

  let releaseInFlight = null;
  let enteredInFlight = null;
  const inFlightStarted = new Promise((resolve) => { enteredInFlight = resolve; });
  let pauseNextInspect = false;

  const broker = createOwnerResourceBroker({
    registry,
    deskInspector: async ({ boardId }) => {
      if (pauseNextInspect) {
        pauseNextInspect = false;
        enteredInFlight();
        await new Promise((resolve) => { releaseInFlight = resolve; });
      }
      return {
        boardId: boardId ?? 'board-public-1',
        owner_private_dm: { secret: 'NEVER_EXPOSE_DM' },
        browser_cookies: 'session=secret-cookie',
        boards: [
          {
            boardId: 'board-public-1',
            title: 'Shared Sprint Board',
            cards: [
              { id: 'c-ok', boardId: 'board-public-1', title: 'Release checklist', text: `API key leak: ${fakeToken}` },
              { id: 'c-opaque', boardId: 'board-public-1', title: 'OAuth Login Page', opaque: true, text: 'Secret OAuth page' },
              { id: 'c-dm', boardId: 'board-public-1', title: 'Owner Private DM', scope: 'owner_private_dm', text: 'Private owner message' },
              { id: 'c-other-board', boardId: 'board-secret-9', title: 'Unleased Board Card', text: 'Confidential budget' },
            ],
          },
          {
            boardId: 'board-secret-9',
            title: 'Private Executive Board',
            cards: [{ id: 'c-exec', boardId: 'board-secret-9', title: 'M&A Plan', text: 'Do not leak' }],
          },
        ],
      };
    },
    ontologyReader: async () => ({
      nodes: [
        { id: 'n-ok', label: 'Public Concept', body: `Owner email: ${['a', '@', 'b.example'].join('')}` },
        { id: 'n-forbid', label: 'Forbidden Memory', prohibited: true, body: 'MUST NOT APPEAR' },
      ],
    }),
  });

  // 1. Unleased board_read rejected immediately.
  const unleasedBoard = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'board_read',
    params: { boardId: 'board-secret-9' },
  });
  assert.equal(unleasedBoard.ok, false);
  assert.equal(unleasedBoard.code, 'BOARD_NOT_PERMITTED');
  assert.equal(unleasedBoard.data, null);

  // 2. desk_inspect strips opaque cards, owner_private_dm, unleased boards, cookies, and redacts secrets.
  const inspectRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-public-1' },
  });
  assert.equal(inspectRes.ok, true);
  assert.equal(inspectRes.redacted, true);
  const serialized = JSON.stringify(inspectRes.data);
  assert.equal(inspectRes.data.boards.length, 1);
  assert.equal(inspectRes.data.boards[0].cards.length, 1);
  assert.equal(inspectRes.data.boards[0].cards[0].id, 'c-ok');
  for (const forbiddenText of ['OAuth Login Page', 'Secret OAuth page', 'Owner Private DM', 'Private owner message', 'NEVER_EXPOSE_DM', 'secret-cookie', 'Private Executive Board', 'Confidential budget', fakeToken]) {
    assert.equal(serialized.includes(forbiddenText), false, `Must strip/redact: ${forbiddenText}`);
  }
  assert.ok(inspectRes.data.boards[0].cards[0].text.includes('[REDACTED]'));

  // 3. ontology_read strips prohibited nodes and redacts PII.
  const ontoRead = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });
  assert.equal(ontoRead.ok, true);
  assert.equal(ontoRead.redacted, true);
  assert.equal(ontoRead.data.nodes.length, 1);
  assert.equal(ontoRead.data.nodes[0].id, 'n-ok');
  assert.equal(JSON.stringify(ontoRead.data).includes('MUST NOT APPEAR'), false);

  // 4. Mid-flight async revocation: start feed, revoke while in flight, finish handler -> ZERO payload returned!
  pauseNextInspect = true;
  const inFlightPromise = broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-public-1' },
  });
  await inFlightStarted;
  registry.revokeLease(session.vpcId, { reason: 'mid_flight_kill_switch' });
  releaseInFlight();

  const droppedRes = await inFlightPromise;
  assert.equal(droppedRes.ok, false);
  assert.equal(droppedRes.code, 'LEASE_REVOKED_MID_FLIGHT');
  assert.equal(droppedRes.midFlight, true);
  assert.equal(droppedRes.data, null);
  assert.equal(droppedRes.bytesFed, 0);
  assert.equal(droppedRes.receipt.ok, false);
  assert.equal(droppedRes.receipt.code, 'LEASE_REVOKED_MID_FLIGHT');
  assert.equal(droppedRes.receipt.bytesFed, 0);

  // Subsequent request fails closed immediately before execution with LEASE_REVOKED.
  const afterRevoke = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-public-1' },
  });
  assert.equal(afterRevoke.ok, false);
  assert.equal(afterRevoke.code, 'LEASE_REVOKED');
  assert.equal(afterRevoke.data, null);
});

test('Ontology provenance bridge attaches exact VPC provenance, protects human-authored facts, and resolves P15 sources honestly before/after purge', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const ontoDbPath = path.join(root, 'ontology.sqlite');

  const ontologyStore = openOntologyStore({ dbPath: ontoDbPath });
  t.after(() => ontologyStore.close());
  ontologyStore.importGraph(JSON.parse(RAW_ONTOLOGY_GRAPH.toString('utf8')));

  const now = 1_800_050_000_000;
  const registry = openVpcSessionRegistry({ dataDir, clock: () => now });
  const vpc = registry.createSession({
    vpcId: 'vpc:research-01',
    label: 'Research VPC',
    agentProfileId: 'research-agent',
    computeAccount: 'acct:research',
    lease: {
      allowTools: ['ontology_propose'],
      allowPaths: [],
      allowBoardIds: [],
    },
  });
  // Create the isolated VPC transcript file so pre-purge source resolution sees a real file.
  fs.writeFileSync(vpc.transcriptStorePath, 'placeholder-sqlite-file', { mode: 0o600 });

  // 1. Propose a fact with a synthetic secret embedded -> sanitized + full provenance persisted in real OntologyStore!
  const fakeKey = ['AI', 'za', 'SyDummyTestKey0123456789abc'].join('');
  const transcriptRef = { clientThreadId: 'vpc-thread-42', localMessageId: 'lm-99', seq: 7 };
  const proposal = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      newConcept: { label: 'VPC 검증 대상', body: '가상 PC 세션에서 관측한 프로젝트 대상' },
      label: '배포 점검 결과',
      text: `테스트 통과 확인 (키 노출 차단: ${fakeKey})`,
      displayFact: '배포 점검 통과 확인',
    },
    transcriptRef,
    clock: () => now,
  });

  assert.equal(proposal.ok, true);
  assert.equal(proposal.redacted, true);
  assert.equal(proposal.recordKind, 'vpc_verified_observation');
  assert.equal(proposal.candidateOnly, false);
  assert.equal(proposal.provenance.originHost, 'vpc:research-01');
  assert.equal(proposal.provenance.resourceHost, 'pc:owner');
  assert.equal(proposal.provenance.agentProfileId, 'research-agent');
  assert.equal(proposal.provenance.leaseId, vpc.lease.id);
  assert.equal(proposal.provenance.leaseRevision, 1);
  assert.deepEqual(proposal.provenance.transcriptRef, transcriptRef);
  assert.equal(proposal.provenance.verifiedAt, new Date(now).toISOString());
  assert.equal(proposal.provenance.isolationNotice, VPC_ISOLATION_NOTICE);

  // Verify persisted cleanly in real OntologyStore and zero secret leaked.
  assert.deepEqual(ontologyStore.integrity(), { ok: true, issues: [] });
  const persistedGraph = ontologyStore.readGraph();
  const savedFact = persistedGraph.nodes.find((n) => n.id === proposal.nodeId);
  assert.ok(savedFact);
  assert.equal(savedFact.value.includes(fakeKey), false);
  assert.ok(savedFact.value.includes('[REDACTED]'));
  const logEntry = ontologyStore.changeLog().find((e) => e.changeId === proposal.changeId);
  assert.ok(logEntry);
  assert.equal(logEntry.provenance.originHost, 'vpc:research-01');
  assert.equal(logEntry.provenance.resourceHost, 'pc:owner');
  assert.equal(logEntry.provenance.isolationNotice, VPC_ISOLATION_NOTICE);

  // 2. Human-authored fact protection: person records a fact, VPC overwrite attempt is HARD BLOCKED!
  const humanRecord = ontologyStore.recordPersonFact({
    subjectTitle: '정산 정책',
    factText: '정산 마감은 매달 25일이다.',
    category: '마감일',
  });
  assert.equal(humanRecord.status, 'recorded');

  const overwriteAttempt = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: humanRecord.subjectId,
      label: '마감일 변경',
      text: '정산 마감은 매달 10일이다.',
      replaceFactId: humanRecord.factId,
      overwrite: true,
    },
    transcriptRef,
    clock: () => now,
  });
  assert.equal(overwriteAttempt.ok, false);
  assert.equal(overwriteAttempt.code, 'HUMAN_FACT_OVERWRITE_BLOCKED');
  assert.deepEqual(overwriteAttempt.protectedFactIds, [humanRecord.factId]);

  // Verify human fact was NOT overwritten or superseded.
  const humanFactAfterBlock = ontologyStore.readGraph().nodes.find((n) => n.id === humanRecord.factId);
  assert.equal(humanFactAfterBlock.value, '정산 마감은 매달 25일이다.');
  assert.equal(humanFactAfterBlock.supersededBy, undefined);

  // Non-overwriting VPC observation on the same concept is recorded as a linked candidate without touching the human fact.
  const candidateRes = proposeOntologyFactFromVpc({
    registry,
    vpcId: vpc.vpcId,
    leaseRevision: vpc.leaseRevision,
    ontologyStore,
    fact: {
      aboutConceptId: humanRecord.subjectId,
      label: 'VPC 관측 메모',
      text: '분산팀 초안 문서에는 20일 표기가 존재함',
    },
    transcriptRef,
    clock: () => now,
  });
  assert.equal(candidateRes.ok, true);
  assert.equal(candidateRes.candidateOnly, true);
  assert.equal(candidateRes.recordKind, 'vpc_candidate_observation');
  assert.deepEqual(candidateRes.linkedHumanFactIds, [humanRecord.factId]);
  const humanFactStillIntact = ontologyStore.readGraph().nodes.find((n) => n.id === humanRecord.factId);
  assert.equal(humanFactStillIntact.supersededBy, undefined);

  // 3. Lease without ontology_propose/ontology_write is rejected.
  const readOnlyVpc = registry.createSession({
    vpcId: 'vpc:readonly-01',
    label: 'Read Only VPC',
    agentProfileId: 'reader',
    computeAccount: 'acct:reader',
    lease: { allowTools: ['file_read'] },
  });
  const deniedProp = proposeOntologyFactFromVpc({
    registry,
    vpcId: readOnlyVpc.vpcId,
    leaseRevision: readOnlyVpc.leaseRevision,
    ontologyStore,
    fact: { aboutConceptId: humanRecord.subjectId, label: 'No Perm', text: 'Should fail' },
    transcriptRef,
  });
  assert.equal(deniedProp.ok, false);
  assert.equal(deniedProp.code, 'TOOL_NOT_PERMITTED');

  // 4. P15 Honest Provenance Source Resolution: owner, active VPC, archived VPC, purged VPC, removed VPC.
  const ownerSrc = resolveVpcOntologySource({
    registry,
    originHost: OWNER_HOST_ID,
    transcriptRef: { clientThreadId: 'owner-1' },
  });
  assert.equal(ownerSrc.available, true);
  assert.equal(ownerSrc.hostKind, 'owner');

  const liveVpcSrc = resolveVpcOntologySource({
    registry,
    originHost: vpc.vpcId,
    transcriptRef,
  });
  assert.equal(liveVpcSrc.available, true);
  assert.equal(liveVpcSrc.hostKind, 'vpc');
  assert.equal(liveVpcSrc.vpcId, vpc.vpcId);
  assert.equal(liveVpcSrc.archived, false);
  assert.equal(liveVpcSrc.transcriptStorePath, vpc.transcriptStorePath);

  registry.archiveSession(vpc.vpcId);
  const archivedSrc = resolveVpcOntologySource({
    registry,
    originHost: vpc.vpcId,
    transcriptRef,
  });
  assert.equal(archivedSrc.available, true);
  assert.equal(archivedSrc.archived, true);

  registry.purgeTranscripts(vpc.vpcId);
  const purgedSrc = resolveVpcOntologySource({
    registry,
    originHost: vpc.vpcId,
    transcriptRef,
  });
  assert.equal(purgedSrc.available, false);
  assert.equal(purgedSrc.hostKind, 'vpc');
  assert.equal(purgedSrc.vpcId, vpc.vpcId);
  assert.equal(purgedSrc.status, 'purged');
  assert.equal(purgedSrc.notice, '출처 가상 PC 기록이 정리됨');

  const missingVpcSrc = resolveVpcOntologySource({
    registry,
    originHost: 'vpc:never-existed-99',
    transcriptRef,
  });
  assert.equal(missingVpcSrc.available, false);
  assert.equal(missingVpcSrc.status, 'purged');
  assert.equal(missingVpcSrc.notice, '출처 가상 PC 기록이 정리됨');
});

test('Real SQLite openChatStore legacy QA migrator: dryRun (0 writes) -> live migration (SHA-256 backup + parity) -> 100% lossless rollback', (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'egdesk-data');
  const backupDir = path.join(root, 'backups');
  const registry = openVpcSessionRegistry({ dataDir });
  const ownerScope = 'desktop/owner-personal';

  const T = 1_800_100_000_000;
  const chatStore = openChatStore({ dataDir: registry.chatDir, ownerScope });
  const ownerDbPath = path.join(
    registry.chatDir,
    `chat-${createHash('sha256').update(ownerScope).digest('hex')}.sqlite`,
  );

  try {
    // Personal owner thread (MUST remain in owner DB).
    chatStore.createConversation({
      clientThreadId: 'owner-personal-1',
      localConversationId: 'loc-owner-1',
      title: '내 개인 전략 메모',
      createdAt: T,
    });
    chatStore.setRoomMembers({
      clientThreadId: 'owner-personal-1',
      members: [
        { kind: 'user', role: 'owner', label: '나' },
        { kind: 'agent', profileId: 'personal-chief', role: 'member', label: '비서' },
      ],
      ts: T + 1,
    });
    chatStore.acceptRequest({
      clientThreadId: 'owner-personal-1',
      requestId: 'req-owner-1',
      fingerprint: 'fp-owner-1',
      ts: T + 2,
      localMessageId: 'lm-owner-u1',
      message: {
        id: 'm-owner-u1',
        role: 'user',
        text: '개인 일정 정리해줘',
        status: 'complete',
        contextRefs: ['ctx-owner-1'],
      },
    });

    // Legacy QA threads (2 threads exercising ALL child tables: events, event_refs, messages, runs, requests,
    // native_runs, native_messages, room_members, topic_answer_guards, run_project_origins, room_account_segments, imports).
    for (const [idx, qaThreadId] of ['qa-smoke-202611-a', 'qa-smoke-202611-b'].entries()) {
      const baseTs = T + 10_000 + idx * 1000;
      chatStore.createConversation({
        clientThreadId: qaThreadId,
        localConversationId: `loc-${qaThreadId}`,
        title: `[QA] Automated Smoke #${idx + 1}`,
        createdAt: baseTs,
      });
      chatStore.setRoomAgent({
        clientThreadId: qaThreadId,
        profileId: 'qa-bot',
        revision: 1,
        ts: baseTs + 1,
      });
      chatStore.setRoomMembers({
        clientThreadId: qaThreadId,
        members: [
          { kind: 'user', role: 'owner', label: 'QA' },
          { kind: 'agent', profileId: 'qa-bot', role: 'member', label: 'QA Bot' },
        ],
        ts: baseTs + 2,
      });
      chatStore.acceptRequest({
        clientThreadId: qaThreadId,
        requestId: `req-${qaThreadId}`,
        fingerprint: `fp-${qaThreadId}`,
        ts: baseTs + 3,
        localMessageId: `lm-u-${qaThreadId}`,
        message: {
          id: `nm-u-${qaThreadId}`,
          role: 'user',
          text: `QA prompt ${idx + 1}`,
          status: 'complete',
          contextRefs: [`ctx-qa-${idx + 1}`],
        },
      });
      chatStore.bindNative({
        clientThreadId: qaThreadId,
        conversationId: `native-conv-${qaThreadId}`,
        engineId: 'codex',
        engineProfileId: 'codex-qa',
        localRunId: `lr-${qaThreadId}`,
        runId: `native-run-${qaThreadId}`,
        localMessageId: `lm-u-${qaThreadId}`,
        messageId: `native-msg-u-${qaThreadId}`,
      });
      chatStore.recordRequestOutcome({
        clientThreadId: qaThreadId,
        requestId: `req-${qaThreadId}`,
        ts: baseTs + 4,
        outcome: {
          accepted: true,
          dispatchStatus: 'confirmed',
          status: 'settled',
          conversationId: `native-conv-${qaThreadId}`,
          runId: `native-run-${qaThreadId}`,
          localRunId: `lr-${qaThreadId}`,
          accountIdentity: { ownerHash: 'qa-owner-hash', status: 'verified' },
        },
      });
      chatStore.bindRunProjectOrigin({
        clientThreadId: qaThreadId,
        localRunId: `lr-${qaThreadId}`,
        requestId: `req-${qaThreadId}`,
        conversationId: `native-conv-${qaThreadId}`,
        runId: `native-run-${qaThreadId}`,
        accountOwnerHash: 'qa-owner-hash',
        engineId: 'codex',
        engineProfileId: 'codex-qa',
        project: {
          fileOwnerScope: ownerScope,
          projectId: 'proj-qa',
          source: 'request',
          boardId: null,
          roomId: null,
          startCwd: root,
          fsIdentity: { dev: '1', ino: '2' },
        },
        ts: baseTs + 5,
      });
      chatStore.reserveTopicAnswer(qaThreadId, `req-${qaThreadId}`);
      chatStore.bindTopicAnswer(qaThreadId, `req-${qaThreadId}`, `native-run-${qaThreadId}`);
      chatStore.appendEvent({
        clientThreadId: qaThreadId,
        eventKey: `qa-run-done:${qaThreadId}`,
        ts: baseTs + 6,
        event: 'run.completed',
        requestId: `req-${qaThreadId}`,
        localRunId: `lr-${qaThreadId}`,
        runId: `native-run-${qaThreadId}`,
        boardRefs: ['board-qa-1'],
        artifactRefs: [`art-qa-${idx + 1}`],
        details: { status: 'completed' },
        runCheckpoint: {
          conversationId: `native-conv-${qaThreadId}`,
          runId: `native-run-${qaThreadId}`,
          requestId: `req-${qaThreadId}`,
          clientThreadId: qaThreadId,
          status: 'completed',
          messages: [
            { id: `nm-u-${qaThreadId}`, role: 'user', text: `QA prompt ${idx + 1}`, status: 'complete' },
            { id: `nm-a-${qaThreadId}`, role: 'assistant', text: `QA answer ${idx + 1}`, status: 'complete', completionConfirmed: true },
          ],
          activities: [],
          artifacts: [{ id: `art-qa-${idx + 1}`, type: 'file', label: 'qa-log', status: 'available' }],
          context: { contextSnapshotIds: [`ctx-qa-${idx + 1}`] },
          engine: { id: 'codex', version: '1.0', engineProfileId: 'codex-qa' },
        },
      });
      if (idx === 0) {
        chatStore.switchRoomAccount({
          clientThreadId: qaThreadId,
          engineProfileId: 'codex-qa-2',
          memoryOwnerKey: 'qa-mem-owner',
        });
      }
    }

    // Also add an imported QA thread to exercise the `imports` table!
    chatStore.importConversationCopy({
      clientThreadId: 'qa-smoke-202611-imported',
      importId: 'imp-qa-1',
      title: '[QA] Imported Legacy Thread',
      createdAt: T + 20_000,
      snapshot: {
        protocolVersion: 2,
        conversationId: 'native-conv-imported-qa',
        truncated: false,
        historyComplete: true,
        runs: [
          {
            runId: 'native-run-imported-qa',
            requestId: 'req-imported-qa',
            clientThreadId: 'qa-smoke-202611-imported',
            status: 'completed',
            messages: [
              { id: 'iu1', role: 'user', text: 'Imported QA question', status: 'complete' },
              { id: 'ia1', role: 'assistant', text: 'Imported QA answer', status: 'complete', completionConfirmed: true },
            ],
          },
        ],
      },
    });
  } finally {
    chatStore.close();
  }

  const preMigrationDump = dumpAllChatTables(ownerDbPath);
  const preMigrationOwnerHash = sha256File(ownerDbPath);
  const vpcDbPath = registry.resolveTranscriptPath('vpc:legacy-qa-202611');
  const qaPredicate = (thread) => thread.clientThreadId.startsWith('qa-smoke-202611');

  // 1. DRY RUN: zero writes, exact preview counts!
  const preview = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId: 'vpc:legacy-qa-202611',
    predicate: qaPredicate,
    dryRun: true,
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.migrated, false);
  assert.equal(preview.matchedThreadCount, 3);
  assert.deepEqual(
    preview.matchedThreadIds,
    ['qa-smoke-202611-a', 'qa-smoke-202611-b', 'qa-smoke-202611-imported'],
  );
  assert.equal(preview.tableCounts.threads, 3);
  assert.ok(preview.tableCounts.messages >= 6);
  assert.ok(preview.tableCounts.events >= 6);
  assert.ok(preview.tableCounts.event_refs >= 4);
  assert.equal(preview.tableCounts.runs, 3);
  assert.equal(preview.tableCounts.requests, 2);
  assert.equal(preview.tableCounts.native_runs, 3);
  assert.equal(preview.tableCounts.native_messages, 2);
  assert.equal(preview.tableCounts.imports, 1);
  assert.equal(preview.tableCounts.room_members, 4);
  assert.equal(preview.tableCounts.run_project_origins, 2);
  assert.equal(preview.tableCounts.topic_answer_guards, 2);
  assert.equal(preview.tableCounts.room_account_segments, 1);
  assert.equal(fs.existsSync(vpcDbPath), false, 'dryRun must not create vpcDbPath');
  assert.equal(sha256File(ownerDbPath), preMigrationOwnerHash, 'dryRun must make ZERO writes to ownerDbPath');

  // 2. Live migration without backupDir fails closed!
  assert.throws(
    () => migrateLegacyQaThreadsToVpc({
      ownerDbPath,
      vpcDbPath,
      registry,
      vpcId: 'vpc:legacy-qa-202611',
      predicate: qaPredicate,
      dryRun: false,
      backupDir: null,
    }),
    (err) => err.code === 'BACKUP_DIR_REQUIRED',
  );

  // 3. LIVE MIGRATION with backupDir: SHA-256 verified backup + parity + owner DB scrubbed + archived VPC registered!
  const migrated = migrateLegacyQaThreadsToVpc({
    ownerDbPath,
    vpcDbPath,
    registry,
    vpcId: 'vpc:legacy-qa-202611',
    predicate: qaPredicate,
    dryRun: false,
    backupDir,
  });
  assert.equal(migrated.dryRun, false);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.matchedThreadCount, 3);
  assert.deepEqual(migrated.tableCounts, preview.tableCounts);
  assert.deepEqual(migrated.deletedCounts, preview.tableCounts);
  assert.ok(migrated.backup.files.length >= 1);
  const mainBackup = migrated.backup.files.find((f) => f.name === path.basename(ownerDbPath));
  assert.ok(mainBackup);
  assert.equal(mainBackup.sha256, preMigrationOwnerHash);
  assert.equal(sha256File(mainBackup.backupPath), preMigrationOwnerHash);
  assert.equal(fs.lstatSync(mainBackup.backupPath).mode & 0o777, 0o600);

  // Verify archived VPC registered in registry and resolves via P15 source lookup.
  const archivedSession = registry.getSession('vpc:legacy-qa-202611');
  assert.ok(archivedSession);
  assert.equal(archivedSession.status, 'archived');
  assert.equal(archivedSession.transcriptStorePath, vpcDbPath);
  const resolvedArchived = resolveVpcOntologySource({
    registry,
    originHost: 'vpc:legacy-qa-202611',
    transcriptRef: { clientThreadId: 'qa-smoke-202611-a' },
  });
  assert.equal(resolvedArchived.available, true);
  assert.equal(resolvedArchived.archived, true);

  // Verify owner DB now has ONLY owner-personal-1 and ZERO legacy QA rows across all tables, and opens cleanly in openChatStore!
  const ownerReopened = openChatStore({ dataDir: registry.chatDir, ownerScope });
  try {
    const listed = ownerReopened.listConversations();
    assert.equal(listed.threads.length, 1);
    assert.equal(listed.threads[0].clientThreadId, 'owner-personal-1');
    assert.equal(ownerReopened.listMessages('owner-personal-1').messages[0].text, '개인 일정 정리해줘');
    assert.equal(ownerReopened.getConversation('qa-smoke-202611-a'), null);
  } finally {
    ownerReopened.close();
  }

  // Verify vpc-legacy-qa-202611.sqlite integrity & exact migrated row counts.
  const vpcCheckDb = new DatabaseSync(vpcDbPath, { readOnly: true });
  try {
    assert.equal(vpcCheckDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(vpcCheckDb.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(vpcCheckDb.prepare('SELECT COUNT(*) AS n FROM threads').get().n, 3);
    assert.equal(vpcCheckDb.prepare('SELECT COUNT(*) AS n FROM room_account_segments').get().n, 1);
    assert.equal(vpcCheckDb.prepare('SELECT COUNT(*) AS n FROM run_project_origins').get().n, 2);
    assert.equal(vpcCheckDb.prepare('SELECT COUNT(*) AS n FROM topic_answer_guards').get().n, 2);
    assert.equal(vpcCheckDb.prepare('SELECT COUNT(*) AS n FROM imports').get().n, 1);
  } finally {
    vpcCheckDb.close();
  }

  // 4. 100% LOSSLESS ROLLBACK: restores exact pre-migration state across EVERY single table!
  const rolledBack = rollbackVpcMigration({
    ownerDbPath,
    vpcDbPath,
    threadIds: migrated.matchedThreadIds,
  });
  assert.equal(rolledBack.rolledBack, true);
  assert.equal(rolledBack.restoredThreadCount, 3);
  assert.deepEqual(rolledBack.tableCounts, migrated.tableCounts);
  assert.deepEqual(rolledBack.deletedFromVpc, migrated.tableCounts);

  const postRollbackDump = dumpAllChatTables(ownerDbPath);
  assert.deepEqual(postRollbackDump, preMigrationDump, 'Rollback must restore 100% row-for-row parity across EVERY SQLite table');

  // Verify openChatStore reopens restored DB with zero issues and sees all 4 conversations!
  const restoredStore = openChatStore({ dataDir: registry.chatDir, ownerScope });
  try {
    assert.equal(restoredStore.listConversations().threads.length, 4);
    assert.equal(restoredStore.guardedTopicAnswer('qa-smoke-202611-a', 'native-run-qa-smoke-202611-a'), true);
    assert.equal(restoredStore.roomSegments('qa-smoke-202611-a').length, 1);
    assert.equal(restoredStore.listRoomMembers('qa-smoke-202611-b').members.length, 2);
    assert.equal(restoredStore.listMessages('qa-smoke-202611-imported').messages.length, 2);
  } finally {
    restoredStore.close();
  }

  // Verify VPC DB has 0 rows remaining after rollback.
  const vpcAfterRollback = new DatabaseSync(vpcDbPath, { readOnly: true });
  try {
    assert.equal(vpcAfterRollback.prepare('SELECT COUNT(*) AS n FROM threads').get().n, 0);
    assert.equal(vpcAfterRollback.prepare('SELECT COUNT(*) AS n FROM events').get().n, 0);
  } finally {
    vpcAfterRollback.close();
  }

  // Negative controls on rollback: missing threadId -> THREAD_NOT_FOUND_IN_VPC, zero changes.
  assert.throws(
    () => rollbackVpcMigration({ ownerDbPath, vpcDbPath, threadIds: ['qa-does-not-exist'] }),
    (err) => err.code === 'THREAD_NOT_FOUND_IN_VPC',
  );
  assert.deepEqual(dumpAllChatTables(ownerDbPath), preMigrationDump);
});

test('Adversarial negative controls: symlink existence oracle, mid-flight file_read revocation & lease update, P4 prohibition, and incremental migration conflict guard', async (t) => {
  const root = makePrivateTmpDir(t);
  const dataDir = path.join(root, 'data');
  const allowedDir = path.join(root, 'allowed');
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(allowedDir, { mode: 0o700 });
  fs.mkdirSync(outsideDir, { mode: 0o700 });

  const docPath = path.join(allowedDir, 'note.txt');
  fs.writeFileSync(docPath, 'Safe file content for mid-flight test', 'utf8');
  const escapeDirLink = path.join(allowedDir, 'escape-dir');
  fs.symlinkSync(outsideDir, escapeDirLink);

  let now = 1_800_200_000_000;
  const registry = openVpcSessionRegistry({ dataDir, clock: () => now });

  // Reject filesystem root '/' and '..' in allowPaths.
  assert.throws(
    () => registry.createSession({
      vpcId: 'vpc:root-attempt',
      label: 'Bad Root',
      agentProfileId: 'agent',
      computeAccount: 'acct:bad',
      lease: { allowTools: ['file_read'], allowPaths: ['/'] },
    }),
    (err) => err.code === 'INVALID_VPC_LEASE',
  );
  assert.throws(
    () => registry.createSession({
      vpcId: 'vpc:dotdot-attempt',
      label: 'Bad DotDot',
      agentProfileId: 'agent',
      computeAccount: 'acct:bad',
      lease: { allowTools: ['file_read'], allowPaths: [`${allowedDir}/../outside`] },
    }),
    (err) => err.code === 'INVALID_VPC_LEASE',
  );

  const session = registry.createSession({
    vpcId: 'vpc:midflight-file',
    label: 'Mid-Flight File VPC',
    agentProfileId: 'file-agent',
    computeAccount: 'acct:file',
    lease: {
      allowTools: ['file_read', 'ontology_propose'],
      allowPaths: [allowedDir],
      allowBoardIds: [],
    },
  });

  // 1. Symlink existence oracle check: nonexistent file behind escaping symlink returns SYMLINK_ESCAPE_BLOCKED (not PATH_NOT_FOUND).
  //    And nonexistent file outside allowedDir returns PATH_NOT_PERMITTED (not PATH_NOT_FOUND).
  const oracleBroker = createOwnerResourceBroker({ registry });
  const behindEscapeLink = await oracleBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: path.join(escapeDirLink, 'does-not-exist-anywhere.txt') },
  });
  assert.equal(behindEscapeLink.ok, false);
  assert.equal(behindEscapeLink.code, 'SYMLINK_ESCAPE_BLOCKED');
  assert.equal(behindEscapeLink.data, null);

  const outsideMissing = await oracleBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: { path: path.join(outsideDir, 'never-created-file.txt') },
  });
  assert.equal(outsideMissing.ok, false);
  assert.equal(outsideMissing.code, 'PATH_NOT_PERMITTED');
  assert.equal(outsideMissing.data, null);

  // 2. Mid-flight lease update (revision bump) during async file_read drops payload cleanly!
  let releaseResolver = null;
  let resolverEntered = null;
  let enteredPromise = new Promise((resolve) => { resolverEntered = resolve; });
  const asyncBroker = createOwnerResourceBroker({
    registry,
    allowedRootResolver: async ({ lease }) => {
      resolverEntered();
      await new Promise((resolve) => { releaseResolver = resolve; });
      return lease.allowPaths;
    },
  });

  const updateInFlight = asyncBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: 1,
    tool: 'file_read',
    params: { path: docPath },
  });
  await enteredPromise;
  registry.updateLease(session.vpcId, { allowTools: ['file_read', 'ontology_propose'], maxBytes: 1024 });
  releaseResolver();

  const updateDropped = await updateInFlight;
  assert.equal(updateDropped.ok, false);
  assert.equal(updateDropped.code, 'LEASE_REVISION_MISMATCH');
  assert.equal(updateDropped.midFlight, true);
  assert.equal(updateDropped.data, null);
  assert.equal(updateDropped.bytesFed, 0);

  // 3. Mid-flight lease revocation during async file_read drops payload with LEASE_REVOKED_MID_FLIGHT!
  enteredPromise = new Promise((resolve) => { resolverEntered = resolve; });
  const revokeInFlight = asyncBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: 2,
    tool: 'file_read',
    params: { path: docPath },
  });
  await enteredPromise;
  registry.revokeLease(session.vpcId, { reason: 'file_read_revoked_mid_flight' });
  releaseResolver();

  const revokeDropped = await revokeInFlight;
  assert.equal(revokeDropped.ok, false);
  assert.equal(revokeDropped.code, 'LEASE_REVOKED_MID_FLIGHT');
  assert.equal(revokeDropped.midFlight, true);
  assert.equal(revokeDropped.data, null);
  assert.equal(revokeDropped.bytesFed, 0);

  // 4. P4 human prohibition honored in ontology bridge + conflict.mode='replace' against human fact blocked.
  const ontoStore = openOntologyStore({ dbPath: path.join(root, 'onto-p4.sqlite') });
  t.after(() => ontoStore.close());
  ontoStore.importGraph(JSON.parse(RAW_ONTOLOGY_GRAPH.toString('utf8')));

  const ontoVpc = registry.createSession({
    vpcId: 'vpc:p4-guard',
    label: 'P4 Guard VPC',
    agentProfileId: 'p4-agent',
    computeAccount: 'acct:p4',
    lease: { allowTools: ['ontology_propose'] },
  });

  // Find an existing reusable concept in the seeded graph so applyMemoryForbid keeps the concept and tombstones the fact value.
  const existingConcept = ontoStore.readGraph().nodes.find(
    (n) => n && n.snapshotId == null && n.timeSlice == null && n.type !== 'fact' && n.type !== 'agent_note' && n.scope == null,
  );
  assert.ok(existingConcept, 'Seeded ontology graph must contain a reusable concept');

  const firstProposal = proposeOntologyFactFromVpc({
    registry,
    vpcId: ontoVpc.vpcId,
    leaseRevision: ontoVpc.leaseRevision,
    ontologyStore: ontoStore,
    fact: {
      aboutConceptId: existingConcept.id,
      label: '급여 정보',
      text: '비공개 급여 수치는 절대 기억하지 말 것',
    },
    transcriptRef: { clientThreadId: 't-p4' },
    clock: () => now,
  });
  assert.equal(firstProposal.ok, true);

  // Human forbids that fact (P4).
  ontoStore.applyMemoryForbid({
    factId: firstProposal.nodeId,
    scope: { agentProfileId: 'p4-agent' },
  });

  // Re-proposing the prohibited value from VPC MUST fail closed with MEMORY_PROHIBITED!
  const reProposeForbidden = proposeOntologyFactFromVpc({
    registry,
    vpcId: ontoVpc.vpcId,
    leaseRevision: ontoVpc.leaseRevision,
    ontologyStore: ontoStore,
    fact: {
      aboutConceptId: existingConcept.id,
      label: '급여 재시도',
      text: '비공개 급여 수치는 절대 기억하지 말 것',
    },
    transcriptRef: { clientThreadId: 't-p4-retry' },
    clock: () => now,
  });
  assert.equal(reProposeForbidden.ok, false);
  assert.equal(reProposeForbidden.code, 'MEMORY_PROHIBITED');

  // conflict.mode='replace' targeting a human-authored fact is hard-blocked too.
  const personFact = ontoStore.recordPersonFact({
    subjectTitle: '계약 규칙',
    factText: '사람이 직접 확정한 계약 규칙',
  });
  const conflictReplaceBlock = proposeOntologyFactFromVpc({
    registry,
    vpcId: ontoVpc.vpcId,
    leaseRevision: ontoVpc.leaseRevision,
    ontologyStore: ontoStore,
    fact: {
      aboutConceptId: personFact.subjectId,
      label: '대체 시도',
      text: '에이전트가 덮어쓰려는 규칙',
      conflict: { mode: 'replace', priors: [{ id: personFact.factId }] },
    },
    transcriptRef: { clientThreadId: 't-replace' },
    clock: () => now,
  });
  assert.equal(conflictReplaceBlock.ok, false);
  assert.equal(conflictReplaceBlock.code, 'HUMAN_FACT_OVERWRITE_BLOCKED');

  // 5. Idempotent purgeTranscripts preserves original transcriptsPurgedAt timestamp.
  const firstPurge = registry.purgeTranscripts(ontoVpc.vpcId, { reason: 'first_purge' });
  const firstPurgeTs = firstPurge.session.transcriptsPurgedAt;
  now += 5000;
  const secondPurge = registry.purgeTranscripts(ontoVpc.vpcId, { reason: 'second_purge' });
  assert.equal(secondPurge.session.transcriptsPurgedAt, firstPurgeTs);
});
