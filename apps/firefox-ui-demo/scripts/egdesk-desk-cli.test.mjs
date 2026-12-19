import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  parseDeskCliArgs,
  buildDeskInstallPlan,
  buildDeskSetupInstructions,
  runDeskCli,
} from './egdesk-desk-cli.mjs';

function makeCapture() {
  let out = '';
  let err = '';
  return {
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
    getOut: () => out,
    getErr: () => err,
  };
}

test('egdesk-desk-cli: parses flags, builds safe install plans, and preserves existing MCP servers', () => {
  const parsed = parseDeskCliArgs(['connect', '--from', 'card-1', '--to', 'card-2', '--label', '단가 근거', '--bidirectional', '--port=39218']);
  assert.equal(parsed.command, 'connect');
  assert.equal(parsed.flags.from, 'card-1');
  assert.equal(parsed.flags.to, 'card-2');
  assert.equal(parsed.flags.label, '단가 근거');
  assert.equal(parsed.flags.bidirectional, true);
  assert.equal(parsed.flags.port, '39218');
  assert.equal(Object.getPrototypeOf(parsed.flags), null);

  const existing = JSON.stringify({ mcpServers: { existingServer: { command: 'node', args: ['a.js'] } } });
  const plan = buildDeskInstallPlan({ agent: 'antigravity', port: 39218, existingText: existing });
  assert.equal(plan.format, 'json');
  const merged = JSON.parse(plan.content);
  assert.ok(merged.mcpServers.existingServer);
  assert.ok(merged.mcpServers['egdesk-desk']);
  assert.equal(merged.mcpServers['egdesk-desk'].env.EGDESK_BRIDGE_PORT, '39218');

  const skillPlan = buildDeskInstallPlan({ skill: true });
  assert.equal(skillPlan.format, 'markdown');
  assert.match(skillPlan.content, /egdesk-desk-briefing/);
  assert.match(skillPlan.content, /desk_inspect/);

  const instructions = buildDeskSetupInstructions({ agent: 'all', includeSkill: true });
  assert.match(instructions, /claude mcp add egdesk-desk/);
  assert.match(instructions, /Antigravity MCP Setup/);
  assert.match(instructions, /3-Question Self-Gate/);
});

test('egdesk-desk-cli: executes health, inspect, connect, and choreograph against mock fetch safely', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/health')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, deskTools: true }) };
    }
    if (url.endsWith('/v1/desk/inspect')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ live: true, cards: [{ id: 'c1' }] }) };
    }
    if (url.endsWith('/v1/resource-utilization')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, posture: 'calm' }) };
    }
    if (url.endsWith('/v1/desk/connect')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, connectorId: 'conn-1' }) };
    }
    if (url.endsWith('/v1/desk/choreograph')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, cameraMoved: false }) };
    }
    return { ok: false, status: 404, text: async () => '{}' };
  };

  const c1 = makeCapture();
  assert.equal(await runDeskCli(['health', '--port', '39218'], { ...c1, fetchImpl: mockFetch }), 0);
  assert.match(c1.getOut(), /"ok": true/);

  const c2 = makeCapture();
  assert.equal(await runDeskCli(['inspect', '--port', '39218'], { ...c2, fetchImpl: mockFetch }), 0);
  assert.match(c2.getOut(), /"live": true/);

  const cPosture = makeCapture();
  assert.equal(await runDeskCli(['posture', '--port', '39218'], { ...cPosture, fetchImpl: mockFetch }), 0);
  assert.match(cPosture.getOut(), /"posture": "calm"/);

  const c3 = makeCapture();
  assert.equal(await runDeskCli(['connect', '--from', 'card-a', '--to', 'card-b', '--label', '원본 단가', '--state', 'done', '--port', '39218'], { ...c3, fetchImpl: mockFetch }), 0);
  assert.equal(calls[3].body.label, '원본 단가');
  assert.equal(calls[3].body.state, 'done');

  const c4 = makeCapture();
  const stdin = Readable.from([JSON.stringify({ title: '검토 흐름', steps: [{ targetId: 'card-a', zoom: 'micro' }] })]);
  assert.equal(await runDeskCli(['choreograph', '--stdin', '--port', '39218'], { ...c4, stdin, fetchImpl: mockFetch }), 0);
  assert.match(c4.getOut(), /"cameraMoved": false/);

  // Rejects invalid port and refuses --apply without --out
  const c5 = makeCapture();
  assert.equal(await runDeskCli(['health', '--port', '80'], { ...c5, fetchImpl: mockFetch }), 1);
  assert.match(c5.getErr(), /Invalid --port/);

  const c6 = makeCapture();
  assert.equal(await runDeskCli(['setup', '--install', '--apply'], { ...c6 }), 1);
  assert.match(c6.getErr(), /Refusing to write without explicit --out/);

  // Handles missing --file cleanly without uncaught stack trace, and honors --dry-run without writing
  const c7 = makeCapture();
  assert.equal(await runDeskCli(['annotate', '--file', '/nonexistent-desk-payload.json'], {
    ...c7,
    readFile: () => { throw new Error('ENOENT'); },
  }), 1);
  assert.match(c7.getErr(), /Cannot read file/);

  const c8 = makeCapture();
  assert.equal(await runDeskCli(['setup', '--install', '--apply', '--dry-run', '--skill'], { ...c8 }), 0);
  assert.match(c8.getOut(), /egdesk-desk-briefing/);

  // Explicit --dry-run=true MUST coerce boolean and NEVER write to disk
  assert.equal(parseDeskCliArgs(['setup', '--dry-run=true']).flags['dry-run'], true);
  assert.equal(parseDeskCliArgs(['setup', '--dry-run=false']).flags['dry-run'], false);
  const c8b = makeCapture();
  let wroteDuringDryRun = false;
  assert.equal(await runDeskCli(['setup', '--install', '--apply', '--dry-run=true', '--out', '/tmp/should-never-write.json'], {
    ...c8b,
    writeFile: () => { wroteDuringDryRun = true; },
  }), 0);
  assert.equal(wroteDuringDryRun, false, '--dry-run=true must block writeFile');
  assert.doesNotMatch(c8b.getOut(), /^Wrote /m);

  const c9 = makeCapture();
  assert.equal(await runDeskCli(['setup', '--install', '--out', fileURLToPath(import.meta.url)], {
    ...c9,
    readFile: () => '{broken json',
  }), 1);
  assert.match(c9.getErr(), /Setup install plan failed/);
});

test('egdesk-desk-cli: supports 7th tool visual-audit / audit via --card, --cards, --no-decision, and --stdin', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/v1/desk/visual-audit')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, status: 'pass', geometryAudit: { ok: true, defects: [] } }) };
    }
    return { ok: false, status: 404, text: async () => '{}' };
  };

  // Single --card with --goal and --no-decision
  const c1 = makeCapture();
  assert.equal(
    await runDeskCli(['audit', '--card', 'egd-widget-card-2', '--goal', '배치 검수', '--no-decision', '--port', '39218'], { ...c1, fetchImpl: mockFetch }),
    0,
  );
  assert.equal(calls[0].url, 'http://127.0.0.1:39218/v1/desk/visual-audit');
  assert.deepEqual(calls[0].body, { cardId: 'egd-widget-card-2', goal: '배치 검수', runDecisionAudit: false });

  // Multi --cards comma list
  const c2 = makeCapture();
  assert.equal(
    await runDeskCli(['visual-audit', '--cards', 'card-1, card-2', '--port', '39218'], { ...c2, fetchImpl: mockFetch }),
    0,
  );
  assert.deepEqual(calls[1].body, { cardIds: ['card-1', 'card-2'] });

  // --stdin payload forwarding
  const c3 = makeCapture();
  const stdin = Readable.from([JSON.stringify({ cardIds: ['c1', 'c2'], goal: '스토리보드 검증', runDecisionAudit: true })]);
  assert.equal(await runDeskCli(['audit', '--stdin', '--port', '39218'], { ...c3, stdin, fetchImpl: mockFetch }), 0);
  assert.deepEqual(calls[2].body, { cardIds: ['c1', 'c2'], goal: '스토리보드 검증', runDecisionAudit: true });

  // Missing selector fails cleanly without fetching
  const c4 = makeCapture();
  assert.equal(await runDeskCli(['audit', '--port', '39218'], { ...c4, fetchImpl: mockFetch }), 1);
  assert.match(c4.getErr(), /audit requires --card/);

  // Help mentions 7 desk_* tools and audit command
  const cHelp = makeCapture();
  assert.equal(await runDeskCli(['--help'], { ...cHelp }), 0);
  assert.match(cHelp.getOut(), /7 desk_\* tools/);
  assert.match(cHelp.getOut(), /\baudit\b/);
});

test('egdesk-desk-cli: validates --vpc / --lease-revision (and env fallback) fail-closed and forwards VPC headers on all desk HTTP calls', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body ? JSON.parse(init.body) : null,
    });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        vpcBrokered: true,
        vpcBrokerReceipt: { receiptId: 'rcpt-1', ok: true, tool: 'desk_inspect' },
      }),
    };
  };

  // Forward --vpc and --lease-revision on inspect
  const cInspect = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--vpc', 'vpc:mcp-ro', '--lease-revision', '1', '--port', '39218'], { ...cInspect, fetchImpl: mockFetch, env: {} }),
    0,
  );
  assert.equal(calls[0].url, 'http://127.0.0.1:39218/v1/desk/inspect');
  assert.equal(calls[0].headers['X-EGDesk-VPC-Id'], 'vpc:mcp-ro');
  assert.equal(calls[0].headers['X-EGDesk-VPC-Lease-Revision'], '1');

  // Forward env fallback EGDESK_VPC_ID + EGDESK_VPC_LEASE_REVISION on connect, arrange, annotate, choreograph, audit
  const envFallback = { EGDESK_VPC_ID: 'vpc:env_agent.01', EGDESK_VPC_LEASE_REVISION: '0' };
  const cConnect = makeCapture();
  assert.equal(
    await runDeskCli(['connect', '--from', 'c1', '--to', 'c2', '--label', '근거', '--port', '39218'], { ...cConnect, fetchImpl: mockFetch, env: envFallback }),
    0,
  );
  assert.equal(calls[1].headers['X-EGDesk-VPC-Id'], 'vpc:env_agent.01');
  assert.equal(calls[1].headers['X-EGDesk-VPC-Lease-Revision'], '0');

  for (const [cmd, payload] of [
    ['arrange', { placements: [{ cardId: 'c1', x: 10, y: 20 }] }],
    ['annotate', { kind: 'memo', text: '요약' }],
    ['choreograph', { steps: [{ targetId: 'c1', zoom: 'meso' }] }],
    ['audit', { cardId: 'c1', runDecisionAudit: false }],
  ]) {
    const cap = makeCapture();
    const stdin = Readable.from([JSON.stringify(payload)]);
    assert.equal(
      await runDeskCli([cmd, '--stdin', '--port', '39218'], { ...cap, stdin, fetchImpl: mockFetch, env: envFallback }),
      0,
    );
    const last = calls.at(-1);
    assert.equal(last.headers['X-EGDesk-VPC-Id'], 'vpc:env_agent.01', `${cmd} must forward X-EGDesk-VPC-Id`);
    assert.equal(last.headers['X-EGDesk-VPC-Lease-Revision'], '0', `${cmd} must forward X-EGDesk-VPC-Lease-Revision`);
  }

  // CLI --vpc overrides env EGDESK_VPC_ID
  const cOverride = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--vpc', 'vpc:cli-wins', '--lease-revision', '4', '--port', '39218'], {
      ...cOverride,
      fetchImpl: mockFetch,
      env: envFallback,
    }),
    0,
  );
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Id'], 'vpc:cli-wins');
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Lease-Revision'], '4');

  const countBeforeNeg = calls.length;

  // Fail-closed validation: bad --vpc formats
  for (const badVpc of ['pc:owner', 'vpc:', 'vpc:a', 'vpc:-bad', 'vpc:bad/slash', 'vpc:has space', '']) {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', `--vpc=${badVpc}`, '--port', '39218'], { ...cap, fetchImpl: mockFetch, env: {} }),
      1,
      `bad --vpc "${badVpc}" must exit 1`,
    );
    assert.match(cap.getErr(), /Invalid --vpc/);
  }
  // Bare --vpc without value
  {
    const cap = makeCapture();
    assert.equal(await runDeskCli(['inspect', '--vpc', '--port', '39218'], { ...cap, fetchImpl: mockFetch, env: {} }), 1);
    assert.match(cap.getErr(), /Invalid --vpc/);
  }
  // Bad env EGDESK_VPC_ID
  {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', '--port', '39218'], { ...cap, fetchImpl: mockFetch, env: { EGDESK_VPC_ID: 'pc:owner' } }),
      1,
    );
    assert.match(cap.getErr(), /Invalid EGDESK_VPC_ID/);
  }
  // Bad --lease-revision values
  for (const badRev of ['-1', '1.5', 'abc', '', '1e3']) {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', '--vpc', 'vpc:mcp-ro', `--lease-revision=${badRev}`, '--port', '39218'], { ...cap, fetchImpl: mockFetch, env: {} }),
      1,
      `bad --lease-revision "${badRev}" must exit 1`,
    );
    assert.match(cap.getErr(), /Invalid --lease-revision/);
  }
  // --lease-revision without --vpc (CLI and env)
  {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', '--lease-revision', '1', '--port', '39218'], { ...cap, fetchImpl: mockFetch, env: {} }),
      1,
    );
    assert.match(cap.getErr(), /--lease-revision requires --vpc/);
  }
  {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', '--port', '39218'], { ...cap, fetchImpl: mockFetch, env: { EGDESK_VPC_LEASE_REVISION: '2' } }),
      1,
    );
    assert.match(cap.getErr(), /--lease-revision requires --vpc/);
  }
  assert.equal(calls.length, countBeforeNeg, 'Fail-closed VPC validation must never invoke fetch');
});

test('egdesk-desk-cli: supports vpc-status, vpc-receipts, and audit --strict-alignment with repairSuggestions & vpcBrokerReceipt preservation', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({
      url,
      method: init.method || 'GET',
      headers: init.headers || {},
      body: init.body ? JSON.parse(init.body) : null,
    });
    if (url.includes('/v1/vpc/sessions?') && !url.includes('/receipts')) {
      const includeArchived = url.includes('includeArchived=1');
      const sessions = includeArchived
        ? [{ vpcId: 'vpc:mcp-ro', status: 'active' }, { vpcId: 'vpc:archived-1', status: 'archived' }]
        : [{ vpcId: 'vpc:mcp-ro', status: 'active' }];
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, ownerHost: 'pc:owner', sessions }),
      };
    }
    if (url.includes('/v1/vpc/sessions/vpc%3Amcp-ro/receipts')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          vpcId: 'vpc:mcp-ro',
          receipts: [{ receiptId: 'r-1', vpcId: 'vpc:mcp-ro', tool: 'desk_inspect', ok: true }],
          total: 1,
        }),
      };
    }
    if (url.includes('/v1/vpc/receipts')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          receipts: [
            { receiptId: 'r-1', vpcId: 'vpc:mcp-ro', tool: 'desk_inspect', ok: true },
            { receiptId: 'r-2', vpcId: 'vpc:mcp-ro', tool: 'desk_annotate', ok: false, code: 'TOOL_NOT_PERMITTED' },
          ],
          total: 2,
        }),
      };
    }
    if (url.endsWith('/v1/desk/visual-audit')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          auditedCardIds: ['w1', 'w2'],
          audit: {
            ok: false,
            pass: false,
            status: 'geometry_failed',
            geometryAudit: { ok: false, defectCount: 1, defects: [{ code: 'card_misalignment', deltaPx: 14 }] },
            repairSuggestions: [{ action: 'align_cards', tool: 'desk_arrange', args: { placements: [{ cardId: 'w2', x: 520, y: 120 }] } }],
          },
          vpcBrokerReceipt: { receiptId: 'rcpt-audit-1', vpcId: 'vpc:mcp-ro', tool: 'desk_audit_visual', ok: true },
        }),
      };
    }
    return { ok: false, status: 404, text: async () => JSON.stringify({ ok: false, error: 'not found' }) };
  };

  // vpc-status default -> includeArchived=1
  const cStatus1 = makeCapture();
  assert.equal(await runDeskCli(['vpc-status', '--port', '39218'], { ...cStatus1, fetchImpl: mockFetch, env: {} }), 0);
  assert.equal(calls[0].url, 'http://127.0.0.1:39218/v1/vpc/sessions?includeArchived=1');
  const status1 = JSON.parse(cStatus1.getOut());
  assert.equal(status1.ok, true);
  assert.equal(status1.count, 2);
  assert.equal(status1.sessions.length, 2);

  // vpc-status --active-only -> includeArchived=0
  const cStatus2 = makeCapture();
  assert.equal(await runDeskCli(['vpc-status', '--active-only', '--port', '39218'], { ...cStatus2, fetchImpl: mockFetch, env: {} }), 0);
  assert.equal(calls[1].url, 'http://127.0.0.1:39218/v1/vpc/sessions?includeArchived=0');
  const status2 = JSON.parse(cStatus2.getOut());
  assert.equal(status2.ok, true);
  assert.equal(status2.count, 1);

  // vpc-receipts global with --limit 20
  const cRcpt1 = makeCapture();
  assert.equal(await runDeskCli(['vpc-receipts', '--limit', '20', '--port', '39218'], { ...cRcpt1, fetchImpl: mockFetch, env: {} }), 0);
  assert.equal(calls[2].url, 'http://127.0.0.1:39218/v1/vpc/receipts?limit=20');
  const rcpt1 = JSON.parse(cRcpt1.getOut());
  assert.equal(rcpt1.ok, true);
  assert.equal(rcpt1.total, 2);
  assert.equal(rcpt1.receipts.length, 2);

  // vpc-receipts scoped to --vpc vpc:mcp-ro
  const cRcpt2 = makeCapture();
  assert.equal(await runDeskCli(['vpc-receipts', '--vpc', 'vpc:mcp-ro', '--limit', '10', '--port', '39218'], { ...cRcpt2, fetchImpl: mockFetch, env: {} }), 0);
  assert.equal(calls[3].url, 'http://127.0.0.1:39218/v1/vpc/sessions/vpc%3Amcp-ro/receipts?limit=10');
  const rcpt2 = JSON.parse(cRcpt2.getOut());
  assert.equal(rcpt2.ok, true);
  assert.equal(rcpt2.total, 1);
  assert.equal(rcpt2.receipts[0].receiptId, 'r-1');

  // vpc-receipts invalid --limit and invalid --vpc fail closed without fetching
  const beforeBadLimit = calls.length;
  const cBadLimit = makeCapture();
  assert.equal(await runDeskCli(['vpc-receipts', '--limit', '0', '--port', '39218'], { ...cBadLimit, fetchImpl: mockFetch, env: {} }), 1);
  assert.match(cBadLimit.getErr(), /Invalid --limit/);
  const cBadVpc = makeCapture();
  assert.equal(await runDeskCli(['vpc-receipts', '--vpc', 'pc:owner', '--port', '39218'], { ...cBadVpc, fetchImpl: mockFetch, env: {} }), 1);
  assert.match(cBadVpc.getErr(), /Invalid --vpc/);
  assert.equal(calls.length, beforeBadLimit);

  // vpc-status HTTP error returns exit code 1 cleanly
  const cStatusErr = makeCapture();
  assert.equal(
    await runDeskCli(['vpc-status', '--port', '39218'], {
      ...cStatusErr,
      fetchImpl: async () => ({ ok: false, status: 503, text: async () => JSON.stringify({ ok: false, code: 'VPC_UNAVAILABLE' }) }),
      env: {},
    }),
    1,
  );
  assert.match(cStatusErr.getOut(), /VPC_UNAVAILABLE/);

  // audit --vpc vpc:mcp-ro --no-decision --strict-alignment (board-level + VPC headers + repairSuggestions & vpcBrokerReceipt preserved)
  const cAudit = makeCapture();
  assert.equal(
    await runDeskCli(['audit', '--vpc', 'vpc:mcp-ro', '--no-decision', '--strict-alignment', '--port', '39218'], { ...cAudit, fetchImpl: mockFetch, env: {} }),
    0,
  );
  const auditCall = calls.at(-1);
  assert.equal(auditCall.url, 'http://127.0.0.1:39218/v1/desk/visual-audit');
  assert.equal(auditCall.headers['X-EGDesk-VPC-Id'], 'vpc:mcp-ro');
  assert.deepEqual(auditCall.body, { runDecisionAudit: false, strictAlignment: true });
  const auditOut = JSON.parse(cAudit.getOut());
  assert.equal(auditOut.ok, true);
  assert.equal(auditOut.repairSuggestions?.[0]?.action, 'align_cards');
  assert.equal(auditOut.audit?.repairSuggestions?.[0]?.action, 'align_cards');
  assert.equal(auditOut.vpcBrokerReceipt?.receiptId, 'rcpt-audit-1');

  // audit --stdin combined with --strict-alignment & --no-decision
  const cAuditStdin = makeCapture();
  const stdin = Readable.from([JSON.stringify({ cardIds: ['w1', 'w2'] })]);
  assert.equal(
    await runDeskCli(['visual-audit', '--stdin', '--strict-alignment', '--no-decision', '--vpc', 'vpc:mcp-ro', '--port', '39218'], { ...cAuditStdin, stdin, fetchImpl: mockFetch, env: {} }),
    0,
  );
  assert.deepEqual(calls.at(-1).body, { cardIds: ['w1', 'w2'], strictAlignment: true, runDecisionAudit: false });
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Id'], 'vpc:mcp-ro');

  // --help includes vpc-status, vpc-receipts, --vpc, --lease-revision, --strict-alignment, --bridge
  const cHelp = makeCapture();
  assert.equal(await runDeskCli(['--help'], { ...cHelp }), 0);
  assert.match(cHelp.getOut(), /\bvpc-status\b/);
  assert.match(cHelp.getOut(), /\bvpc-receipts\b/);
  assert.match(cHelp.getOut(), /--vpc\b/);
  assert.match(cHelp.getOut(), /--lease-revision\b/);
  assert.match(cHelp.getOut(), /--strict-alignment\b/);
  assert.match(cHelp.getOut(), /--bridge http:\/\/127\.0\.0\.1:<port>/);
});

test('egdesk-desk-cli (#A7-1): --bridge targets explicit loopback origin and fails closed on invalid/conflicting bridge inputs', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', headers: init.headers || {} });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, live: true, cards: [] }),
    };
  };

  // Valid --bridge hits explicit port, NOT :39218
  const cOk = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--bridge', 'http://127.0.0.1:41234'], { ...cOk, fetchImpl: mockFetch, env: {} }),
    0,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:41234/v1/desk/inspect');

  // Valid --bridge=<url>/ with trailing slash normalizes cleanly
  const cSlash = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--bridge=http://127.0.0.1:41239/'], { ...cSlash, fetchImpl: mockFetch, env: {} }),
    0,
  );
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:41239/v1/desk/inspect');

  // Valid env.EGDESK_BRIDGE_URL is honored when neither --bridge nor --port is passed
  const cEnvOk = makeCapture();
  assert.equal(
    await runDeskCli(['inspect'], { ...cEnvOk, fetchImpl: mockFetch, env: { EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236' } }),
    0,
  );
  assert.equal(calls.at(-1).url, 'http://127.0.0.1:41236/v1/desk/inspect');

  const countBeforeNeg = calls.length;

  // Non-loopback --bridge fails closed without calling fetch
  for (const badBridge of [
    'http://evil.example:8080',
    'https://127.0.0.1:41234',
    `http://user:pass${'@'}127.0.0.1:41234`,
    'http://127.0.0.1:41234/extra',
    'not-a-url',
    'http://evil.example:8080\x1b[31mINJ\x1b[0m',
    '',
    '   ',
  ]) {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', `--bridge=${badBridge}`], { ...cap, fetchImpl: mockFetch, env: {} }),
      1,
      `bad --bridge "${badBridge}" must exit 1`,
    );
    assert.match(cap.getErr(), /Invalid --bridge/);
    assert.equal(/\x1b\[/.test(cap.getErr()), false, 'stderr must strip ANSI escapes');
  }

  // Bare --bridge (parsed as boolean true) fails closed without calling fetch
  {
    const cap = makeCapture();
    assert.equal(await runDeskCli(['inspect', '--bridge'], { ...cap, fetchImpl: mockFetch, env: {} }), 1);
    assert.match(cap.getErr(), /Invalid --bridge/);
  }
  {
    const cap = makeCapture();
    assert.equal(await runDeskCli(['inspect', '--bridge', '--json'], { ...cap, fetchImpl: mockFetch, env: {} }), 1);
    assert.match(cap.getErr(), /Invalid --bridge/);
  }

  // Combining --bridge and --port fails closed without calling fetch
  {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', '--bridge', 'http://127.0.0.1:41234', '--port', '41235'], { ...cap, fetchImpl: mockFetch, env: {} }),
      1,
    );
    assert.match(cap.getErr(), /--bridge.*--port|--port.*--bridge/i);
  }
  {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect', '--bridge', 'http://127.0.0.1:41234', '--port', '41234'], { ...cap, fetchImpl: mockFetch, env: {} }),
      1,
    );
    assert.match(cap.getErr(), /--bridge.*--port|--port.*--bridge/i);
  }

  // Invalid / non-loopback env.EGDESK_BRIDGE_URL fails closed without calling fetch
  for (const badEnvUrl of ['http://evil.example:8080', 'http://169.254.169.254:80', `http://u:p${'@'}127.0.0.1:41234`]) {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['inspect'], { ...cap, fetchImpl: mockFetch, env: { EGDESK_BRIDGE_URL: badEnvUrl } }),
      1,
      `bad env EGDESK_BRIDGE_URL "${badEnvUrl}" must exit 1`,
    );
    assert.match(cap.getErr(), /EGDESK_BRIDGE_URL|bridge/i);
  }

  assert.equal(calls.length, countBeforeNeg, 'Fail-closed bridge validation must NEVER invoke fetchImpl');
});

test('egdesk-desk-cli (#A7-2): resolveDeskVpcContext never leaks stale env EGDESK_VPC_LEASE_REVISION across different CLI --vpc', async () => {
  const calls = [];
  const mockFetch = async (url, init = {}) => {
    calls.push({ url, headers: init.headers || {} });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, live: true }),
    };
  };

  const envA = { EGDESK_VPC_ID: 'vpc:session-a', EGDESK_VPC_LEASE_REVISION: '3' };

  // Overriding env VPC with a DIFFERENT CLI --vpc MUST omit stale env lease revision
  const cDiff = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--vpc', 'vpc:session-b', '--port', '41234'], { ...cDiff, fetchImpl: mockFetch, env: envA }),
    0,
  );
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Id'], 'vpc:session-b');
  assert.equal(Object.hasOwn(calls.at(-1).headers, 'X-EGDesk-VPC-Lease-Revision'), false, 'must NOT inherit stale env lease revision for different --vpc');

  // Matching CLI --vpc (same as env EGDESK_VPC_ID) DOES inherit env lease revision
  const cSame = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--vpc', 'vpc:session-a', '--port', '41234'], { ...cSame, fetchImpl: mockFetch, env: envA }),
    0,
  );
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Id'], 'vpc:session-a');
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Lease-Revision'], '3');

  // No CLI --vpc DOES inherit both env VPC ID and env lease revision
  const cEnvOnly = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--port', '41234'], { ...cEnvOnly, fetchImpl: mockFetch, env: envA }),
    0,
  );
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Id'], 'vpc:session-a');
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Lease-Revision'], '3');

  // Explicit CLI --lease-revision with different CLI --vpc sends the explicit revision
  const cExplicit = makeCapture();
  assert.equal(
    await runDeskCli(['inspect', '--vpc', 'vpc:session-b', '--lease-revision', '7', '--port', '41234'], { ...cExplicit, fetchImpl: mockFetch, env: envA }),
    0,
  );
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Id'], 'vpc:session-b');
  assert.equal(calls.at(-1).headers['X-EGDesk-VPC-Lease-Revision'], '7');
});

test('egdesk-desk-cli (#A7-3): fails closed (exit 1) on HTTP 200 non-JSON or top-level {"ok": false}, while keeping audit exit 0 for {"ok": true, "audit": {"ok": false}}', async () => {
  const htmlFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '<html>Bad Gateway\x1b[31m!</html>',
  });
  const okFalseFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: false, error: 'disabled' }),
  });
  const arrayJsonFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => '["unexpected-array"]',
  });

  // 1. HTTP 200 with HTML Bad Gateway across commands -> ALL exit 1 with JSON ok:false
  const htmlCases = [
    ['vpc-status', '--port', '41234'],
    ['vpc-receipts', '--port', '41234'],
    ['inspect', '--port', '41234'],
    ['posture', '--port', '41234'],
    ['connect', '--from', 'c1', '--to', 'c2', '--label', 'x', '--port', '41234'],
    ['audit', '--card', 'c1', '--port', '41234'],
    ['audit', '--stdin', '--port', '41234'],
    ['annotate', '--stdin', '--port', '41234'],
    ['health', '--port', '41234'],
  ];
  for (const args of htmlCases) {
    const cap = makeCapture();
    const stdin = Readable.from([JSON.stringify({ kind: 'memo', text: 'x', cardId: 'c1' })]);
    const code = await runDeskCli(args, { ...cap, stdin, fetchImpl: htmlFetch, env: {} });
    assert.equal(code, 1, `${args[0]} must return exit 1 on HTTP 200 HTML non-JSON`);
    const parsed = JSON.parse(cap.getOut());
    assert.equal(parsed.ok, false, `${args[0]} output must have ok: false on non-JSON`);
    assert.equal(/\x1b\[/.test(cap.getOut()), false, `${args[0]} output must strip ANSI escapes from rawText`);
  }

  // 2. HTTP 200 with non-object JSON array -> exit 1 with ok: false
  for (const args of [['vpc-status', '--port', '41234'], ['inspect', '--port', '41234']]) {
    const cap = makeCapture();
    assert.equal(await runDeskCli(args, { ...cap, fetchImpl: arrayJsonFetch, env: {} }), 1);
    assert.equal(JSON.parse(cap.getOut()).ok, false);
  }

  // 3. HTTP 200 with top-level {"ok": false, "error": "disabled"} -> ALL exit 1 and preserve payload
  const okFalseCases = [
    ['vpc-status', '--port', '41234'],
    ['vpc-receipts', '--port', '41234'],
    ['inspect', '--port', '41234'],
    ['posture', '--port', '41234'],
    ['connect', '--from', 'c1', '--to', 'c2', '--label', 'x', '--port', '41234'],
    ['audit', '--card', 'c1', '--port', '41234'],
    ['annotate', '--stdin', '--port', '41234'],
  ];
  for (const args of okFalseCases) {
    const cap = makeCapture();
    const stdin = Readable.from([JSON.stringify({ kind: 'memo', text: 'x' })]);
    const code = await runDeskCli(args, { ...cap, stdin, fetchImpl: okFalseFetch, env: {} });
    assert.equal(code, 1, `${args[0]} must return exit 1 on HTTP 200 {"ok": false}`);
    const parsed = JSON.parse(cap.getOut());
    assert.equal(parsed.ok, false);
    assert.equal(parsed.error, 'disabled');
  }

  // 4. HTTP 200 with {"ok": true, "audit": {"ok": false, "pass": false}} for audit -> STILL returns exit 0!
  const auditFailResultFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, audit: { ok: false, pass: false } }),
  });
  {
    const cap = makeCapture();
    assert.equal(
      await runDeskCli(['audit', '--card', 'c1', '--port', '41234'], { ...cap, fetchImpl: auditFailResultFetch, env: {} }),
      0,
      'audit inline must still exit 0 when top-level ok:true and nested audit.ok:false',
    );
    const parsed = JSON.parse(cap.getOut());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.audit.ok, false);
    assert.equal(parsed.audit.pass, false);
  }
  {
    const cap = makeCapture();
    const stdin = Readable.from([JSON.stringify({ cardId: 'c1' })]);
    assert.equal(
      await runDeskCli(['audit', '--stdin', '--port', '41234'], { ...cap, stdin, fetchImpl: auditFailResultFetch, env: {} }),
      0,
      'audit --stdin must still exit 0 when top-level ok:true and nested audit.ok:false',
    );
  }
});
