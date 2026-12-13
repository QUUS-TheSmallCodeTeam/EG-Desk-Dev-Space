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
