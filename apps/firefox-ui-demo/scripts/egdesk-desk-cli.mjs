#!/usr/bin/env node
// Zero-friction CLI for the 6 native EG-Desk Canvas Design & Choreography tools (`desk_*`).
//
// Usage:
//   egdesk-desk-cli.mjs inspect [--port 39218] [--json]
//   egdesk-desk-cli.mjs posture [--port 39218] [--json]
//   egdesk-desk-cli.mjs arrange --file spec.json | --stdin [--port 39218]
//   egdesk-desk-cli.mjs connect --from <id> --to <id> --label <text> [--state idle|active|done|blocked] [--port 39218]
//   egdesk-desk-cli.mjs annotate --file spec.json | --stdin [--port 39218]
//   egdesk-desk-cli.mjs choreograph --file spec.json | --stdin [--port 39218]
//   egdesk-desk-cli.mjs health [--port 39218]
//   egdesk-desk-cli.mjs setup [--agent antigravity|claude-code|all] [--skill] [--install [--apply --out <path>]]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDeskBridgeBaseUrl } from '../helper/egdesk-desk-mcp-core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_STDIO_PATH = path.resolve(HERE, '..', 'helper', 'egdesk-desk-mcp-stdio.mjs');
const CANONICAL_SKILL_PATH = path.resolve(HERE, '..', 'docs', 'skills', 'egdesk-desk-briefing', 'SKILL.md');
const DEFAULT_TIMEOUT_MS = 6000;
const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

export function parseDeskCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'help';
  const positional = [];
  const flags = Object.create(null);
  const start = args[0] && !args[0].startsWith('-') ? 1 : 0;
  const boolFlags = new Set(['stdin', 'json', 'help', 'skill', 'install', 'apply', 'dry-run', 'bidirectional']);
  let afterStop = false;
  for (let i = start; i < args.length; i += 1) {
    const tok = args[i];
    if (afterStop) {
      positional.push(tok);
      continue;
    }
    if (tok === '--') {
      afterStop = true;
      continue;
    }
    if (!tok.startsWith('--')) {
      positional.push(tok);
      continue;
    }
    const eq = tok.indexOf('=');
    if (eq > 2) {
      const key = tok.slice(2, eq);
      const rawVal = tok.slice(eq + 1);
      if (boolFlags.has(key)) {
        const lower = rawVal.trim().toLowerCase();
        if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') {
          flags[key] = false;
        } else {
          flags[key] = true;
        }
      } else {
        flags[key] = rawVal;
      }
    } else {
      const key = tok.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--') && !boolFlags.has(key)) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { command, positional, flags };
}

async function readStreamText(stream, maxBytes = MAX_STDIN_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error(`stdin payload exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function fetchJson(url, { method = 'GET', body = null, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: body !== null ? { 'Content-Type': 'application/json' } : {},
    body: body !== null ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  return { ok: res.ok, status: res.status, data, rawText: text };
}

export function buildDeskSkillMarkdown() {
  try {
    if (existsSync(CANONICAL_SKILL_PATH)) {
      return readFileSync(CANONICAL_SKILL_PATH, 'utf8').trimEnd();
    }
  } catch {}
  return '# EG-Desk Briefing as a Principle\nUse desk_inspect, desk_arrange, desk_connect, desk_annotate, desk_choreograph, and desk_resource_posture.';
}

export function buildDeskInstallPlan({
  agent = 'antigravity',
  nodePath = process.execPath,
  mcpScriptPath = MCP_STDIO_PATH,
  port = null,
  skill = false,
  existingText = null,
} = {}) {
  if (skill) {
    return { format: 'markdown', content: `${buildDeskSkillMarkdown()}\n` };
  }
  const normalizedAgent = agent === 'claude' || agent === 'claude-code' ? 'claude-code' : 'antigravity';
  const entry = {
    command: nodePath,
    args: [mcpScriptPath],
    env: {
      EGDESK_AGENT: normalizedAgent,
      ...(port ? { EGDESK_BRIDGE_PORT: String(port) } : {}),
    },
  };
  let base = {};
  if (typeof existingText === 'string' && existingText.trim()) {
    try {
      const parsed = JSON.parse(existingText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed;
    } catch {
      throw new Error('Existing target JSON file could not be parsed; aborting safe merge');
    }
  }
  const merged = {
    ...base,
    mcpServers: {
      ...(base.mcpServers && typeof base.mcpServers === 'object' && !Array.isArray(base.mcpServers) ? base.mcpServers : {}),
      'egdesk-desk': entry,
    },
  };
  return { format: 'json', content: `${JSON.stringify(merged, null, 2)}\n` };
}

export function buildDeskSetupInstructions({
  agent = 'all',
  nodePath = process.execPath,
  mcpScriptPath = MCP_STDIO_PATH,
  port = null,
  includeSkill = false,
} = {}) {
  let validPort = null;
  if (port !== null && port !== undefined && port !== '') {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) {
      throw new RangeError('port must be an integer between 1024 and 65535');
    }
    validPort = n;
  }
  const portEnvClaude = validPort ? ` -e EGDESK_BRIDGE_PORT=${validPort}` : '';
  const envAgy = validPort ? { EGDESK_AGENT: 'antigravity', EGDESK_BRIDGE_PORT: String(validPort) } : { EGDESK_AGENT: 'antigravity' };
  const sections = [];
  if (agent === 'all' || agent === 'claude-code' || agent === 'claude') {
    sections.push(
      '=== Claude Code MCP Setup (egdesk-desk, 6 native canvas tools) ===',
      `claude mcp add egdesk-desk -e EGDESK_AGENT=claude-code${portEnvClaude} -- ${shellQuote(nodePath)} ${shellQuote(mcpScriptPath)}`,
      '',
    );
  }
  if (agent === 'all' || agent === 'antigravity' || agent === 'agy') {
    sections.push(
      '=== Antigravity MCP Setup (~/.gemini/antigravity/mcp_config.json) ===',
      JSON.stringify({
        mcpServers: {
          'egdesk-desk': { command: nodePath, args: [mcpScriptPath], env: envAgy },
        },
      }, null, 2),
    );
  }
  if (includeSkill) {
    sections.push('', '=== EG-Desk Briefing-as-Principle Skill ===', buildDeskSkillMarkdown());
  }
  return sections.join('\n');
}

async function readJsonPayload(flags, stdin, readFile) {
  let raw = '';
  if (typeof flags.file === 'string' && flags.file.trim()) {
    try {
      raw = readFile(flags.file.trim());
    } catch (err) {
      return { ok: false, error: `Cannot read file "${flags.file.trim()}": ${err.message}` };
    }
  } else if (flags.stdin) {
    try {
      raw = await readStreamText(stdin);
    } catch (err) {
      return { ok: false, error: `Cannot read stdin: ${err.message}` };
    }
  } else {
    return { ok: false, error: 'Provide --file <path> or --stdin with JSON payload.' };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'JSON payload must be an object.' };
    }
    return { ok: true, payload: parsed };
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${err.message}` };
  }
}

export async function runDeskCli(argv = process.argv.slice(2), {
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  fetchImpl = fetch,
  readFile = (p) => readFileSync(p, 'utf8'),
  writeFile = (p, data) => {
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, data, 'utf8');
  },
} = {}) {
  const writeOut = (text) => stdout.write(`${text}\n`);
  const writeErr = (text) => stderr.write(`${text}\n`);
  const { command, flags } = parseDeskCliArgs(argv);

  if (command === 'help' || flags.help) {
    writeOut([
      'EG-Desk Native Canvas Tools CLI (6 desk_* tools)',
      '',
      'Commands:',
      '  inspect      Snapshot open Desk cards, Entity Frames, connectors, and zoom',
      '  posture      Inspect local host CPU/RAM/disk posture',
      '  arrange      Arrange real cards / Entity Frames (--file <path> | --stdin)',
      '  connect      Connect two cards/frames (--from <id> --to <id> --label <text> [--state ...] | --file)',
      '  annotate     Spawn memo/highlight/arrow or 4 visual widgets (--file <path> | --stdin)',
      '  choreograph  Register an opt-in Storyline tour (--file <path> | --stdin)',
      '  health       Check EG-Desk bridge reachability & deskTools capability',
      '  setup        Print or safely install MCP config (--agent antigravity|claude-code|all [--skill] [--install [--apply --out <path>]])',
    ].join('\n'));
    return 0;
  }

  const parsedPort = flags.port !== undefined ? Number(flags.port) : null;
  if (flags.port !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
    writeErr(`Invalid --port: ${flags.port} (expected integer 1024..65535)`);
    return 1;
  }

  if (command === 'setup') {
    const agent = typeof flags.agent === 'string' ? flags.agent.toLowerCase() : 'all';
    if (flags.install === true) {
      const outPath = typeof flags.out === 'string' && flags.out.trim() ? path.resolve(flags.out.trim()) : null;
      let plan;
      try {
        const existingText = outPath && existsSync(outPath) ? readFile(outPath) : null;
        plan = buildDeskInstallPlan({
          agent: agent === 'all' ? 'antigravity' : agent,
          port: parsedPort,
          skill: flags.skill === true,
          existingText,
        });
      } catch (err) {
        writeErr(`Setup install plan failed: ${err.message}`);
        return 1;
      }
      if (flags.apply === true && flags['dry-run'] !== true) {
        if (!outPath) {
          writeErr('Refusing to write without explicit --out <path>');
          return 1;
        }
        try {
          writeFile(outPath, plan.content);
        } catch (err) {
          writeErr(`Failed writing ${outPath}: ${err.message}`);
          return 1;
        }
        writeOut(`Wrote ${plan.format} configuration to ${outPath}`);
        return 0;
      }
      writeOut(plan.content.trimEnd());
      return 0;
    }
    writeOut(buildDeskSetupInstructions({ agent, port: parsedPort, includeSkill: flags.skill === true }));
    return 0;
  }

  const origin = resolveDeskBridgeBaseUrl({ port: parsedPort, env });

  if (command === 'health') {
    try {
      const res = await fetchJson(`${origin}/health`, { fetchImpl });
      writeOut(JSON.stringify({ ok: res.ok && res.data?.deskTools === true, origin, status: res.status, health: res.data }, null, 2));
      return res.ok && res.data?.deskTools === true ? 0 : 1;
    } catch (err) {
      writeErr(`Bridge unreachable at ${origin}: ${err.message}`);
      return 1;
    }
  }

  if (command === 'inspect' || command === 'posture') {
    const route = command === 'inspect' ? '/v1/desk/inspect' : '/v1/resource-utilization';
    try {
      const res = await fetchJson(`${origin}${route}`, { fetchImpl });
      writeOut(JSON.stringify(res.data ?? { ok: false, status: res.status }, null, 2));
      return res.ok ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling ${route}: ${err.message}`);
      return 1;
    }
  }

  if (command === 'connect' && !flags.file && !flags.stdin) {
    if (!flags.from || !flags.to || !flags.label) {
      writeErr('connect requires --from <id> --to <id> --label <text> (or --file / --stdin).');
      return 1;
    }
    const payload = {
      from: String(flags.from),
      to: String(flags.to),
      label: String(flags.label),
      ...(typeof flags.state === 'string' ? { state: flags.state } : {}),
      ...(flags.bidirectional ? { direction: 'bidirectional' } : {}),
      ...(typeof flags.undoGroupId === 'string' ? { undoGroupId: flags.undoGroupId } : {}),
    };
    try {
      const res = await fetchJson(`${origin}/v1/desk/connect`, { method: 'POST', body: payload, fetchImpl });
      writeOut(JSON.stringify(res.data ?? { ok: false, status: res.status }, null, 2));
      return res.ok ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling /v1/desk/connect: ${err.message}`);
      return 1;
    }
  }

  if (['arrange', 'connect', 'annotate', 'choreograph'].includes(command)) {
    const loaded = await readJsonPayload(flags, stdin, readFile);
    if (!loaded.ok) {
      writeErr(loaded.error);
      return 1;
    }
    try {
      const res = await fetchJson(`${origin}/v1/desk/${command}`, { method: 'POST', body: loaded.payload, fetchImpl });
      writeOut(JSON.stringify(res.data ?? { ok: false, status: res.status }, null, 2));
      return res.ok ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling /v1/desk/${command}: ${err.message}`);
      return 1;
    }
  }

  writeErr(`Unknown command: ${command} (run with --help)`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDeskCli().then((code) => { process.exitCode = code; });
}
