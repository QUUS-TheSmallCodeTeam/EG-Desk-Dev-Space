#!/usr/bin/env node
// Zero-friction CLI for the 7 native EG-Desk Canvas Design & Choreography tools (`desk_*`).
//
// Usage:
//   egdesk-desk-cli.mjs inspect [--vpc <vpc:id> [--lease-revision <n>]] [--port 39218] [--json]
//   egdesk-desk-cli.mjs posture [--port 39218] [--json]
//   egdesk-desk-cli.mjs arrange (--file spec.json | --stdin | --storyline <template> --cards <id1,id2>) [--anchor <id|x,y>] [--gap <px>] [--lanes <k:v,...>] [--dry-run] [--vpc <vpc:id> [--lease-revision <n>]] [--port 39218]
//   egdesk-desk-cli.mjs connect --from <id> --to <id> --label <text> [--state idle|active|done|blocked] [--vpc <vpc:id>] [--port 39218]
//   egdesk-desk-cli.mjs annotate --file spec.json | --stdin [--vpc <vpc:id> [--lease-revision <n>]] [--port 39218]
//   egdesk-desk-cli.mjs choreograph --file spec.json | --stdin [--vpc <vpc:id> [--lease-revision <n>]] [--port 39218]
//   egdesk-desk-cli.mjs audit (--card <id> | --cards <id1,id2> | --strict-alignment | --file spec.json | --stdin) [--goal <text>] [--no-decision] [--strict-alignment] [--vpc <vpc:id>] [--port 39218]
//   egdesk-desk-cli.mjs vpc-status [--include-archived | --active-only] [--port 39218]
//   egdesk-desk-cli.mjs vpc-receipts [--vpc <vpc:id>] [--limit <n>] [--port 39218]
//   egdesk-desk-cli.mjs vpc-proposals [--vpc <vpc:id>] [--status pending|approved|rejected] [--limit <n>] [--port 39218]
//   egdesk-desk-cli.mjs vpc-proposal-approve (--proposal <id> | <id>) [--note <text>] [--port 39218]
//   egdesk-desk-cli.mjs vpc-proposal-reject (--proposal <id> | <id>) [--reason <text>] [--port 39218]
//   egdesk-desk-cli.mjs health [--port 39218]
//   egdesk-desk-cli.mjs setup [--agent antigravity|claude-code|all] [--skill] [--install [--apply --out <path>]]

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveDeskBridgeBaseUrl } from '../helper/egdesk-desk-mcp-core.mjs';
import { redactLocalPathsInSnippet, redactSensitiveText } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_STDIO_PATH = path.resolve(HERE, '..', 'helper', 'egdesk-desk-mcp-stdio.mjs');
const CANONICAL_SKILL_PATH = path.resolve(HERE, '..', 'docs', 'skills', 'egdesk-desk-briefing', 'SKILL.md');
const DEFAULT_TIMEOUT_MS = 6000;
const VISUAL_AUDIT_TIMEOUT_MS = 15000;
const MAX_STDIN_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_AUDIT_CARD_IDS = 24;
const MAX_STORYLINE_CARD_IDS = 32;
const DEFAULT_VPC_RECEIPTS_LIMIT = 50;
const MAX_VPC_RECEIPTS_LIMIT = 500;
const VPC_ID_RE = /^vpc:[a-z0-9][a-z0-9._-]{1,63}$/i;
const PROPOSAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const PROPOSAL_STATUS_SET = new Set(['pending', 'approved', 'rejected']);
const STORYLINE_TEMPLATE_SET = new Set(['row', 'grid', 'hub-and-spoke', 'compare-pair', 'swimlane', 'hero-grid']);
const HERO_POSITION_SET = new Set(['top', 'left']);
const NON_NEG_INT_RE = /^\d+$/;
const SIGNED_INT_RE = /^-?\d+$/;
const BLOCKED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ANSI_ESCAPE_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const CTRL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

function sanitizeCliToken(raw, maxLen = 80) {
  return String(raw ?? '')
    .replace(ANSI_ESCAPE_RE, '')
    .replace(CTRL_CHAR_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function sanitizeCliErrorText(raw, maxLen = 200) {
  const base = String(raw ?? '');
  let redacted = base;
  try {
    redacted = redactLocalPathsInSnippet(
      redactSensitiveText(base, {
        placeholder: '[REDACTED]',
        includePrivateKeys: true,
        includeKeyValues: true,
        includePii: true,
        preserveBearerPrefix: true,
      }),
      '[local-path]',
    );
  } catch {}
  return sanitizeCliToken(redacted, maxLen);
}

function stripProtoKeysDeep(val, depth = 0, maxDepth = 28, seen = new Set(), budget = { nodes: 0, maxNodes: 8192 }) {
  if (depth > maxDepth) return null;
  if (val === null || typeof val !== 'object') return val;
  if (seen.has(val) || budget.nodes >= budget.maxNodes) return null;
  budget.nodes += 1;
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      const cap = Math.min(val.length, 512);
      const out = [];
      for (let i = 0; i < cap; i += 1) {
        if (budget.nodes >= budget.maxNodes) break;
        out.push(stripProtoKeysDeep(val[i], depth + 1, maxDepth, seen, budget));
      }
      return out;
    }
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (BLOCKED_PROTO_KEYS.has(k)) continue;
      if (budget.nodes >= budget.maxNodes) break;
      out[k] = stripProtoKeysDeep(v, depth + 1, maxDepth, seen, budget);
    }
    return out;
  } finally {
    seen.delete(val);
  }
}

export function parseDeskCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'help';
  const positional = [];
  const flags = Object.create(null);
  const start = args[0] && !args[0].startsWith('-') ? 1 : 0;
  const boolFlags = new Set([
    'stdin',
    'json',
    'help',
    'skill',
    'install',
    'apply',
    'dry-run',
    'bidirectional',
    'no-decision',
    'strict-alignment',
    'include-archived',
    'active-only',
    'board',
  ]);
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

export function resolveDeskVpcContext(flags = {}, env = process.env, { allowEnvFallback = true } = {}) {
  let flagVpcId = null;
  if (flags.vpc !== undefined) {
    if (typeof flags.vpc !== 'string' || !VPC_ID_RE.test(flags.vpc.trim())) {
      return {
        ok: false,
        error: `Invalid --vpc: ${sanitizeCliToken(flags.vpc, 64)} (expected vpc:<id> matching ${VPC_ID_RE})`,
      };
    }
    flagVpcId = flags.vpc.trim();
  }

  let envVpcId = null;
  if (flagVpcId === null && allowEnvFallback && typeof env?.EGDESK_VPC_ID === 'string' && env.EGDESK_VPC_ID.trim() !== '') {
    const trimmed = env.EGDESK_VPC_ID.trim();
    if (!VPC_ID_RE.test(trimmed)) {
      return {
        ok: false,
        error: `Invalid EGDESK_VPC_ID: ${sanitizeCliToken(trimmed, 64)} (expected vpc:<id> matching ${VPC_ID_RE})`,
      };
    }
    envVpcId = trimmed;
  }

  const vpcId = flagVpcId ?? envVpcId ?? null;

  let flagLeaseRevision = null;
  if (flags['lease-revision'] !== undefined) {
    const rawRev = flags['lease-revision'];
    const trimmed = typeof rawRev === 'string' ? rawRev.trim() : '';
    const parsed = NON_NEG_INT_RE.test(trimmed) ? Number(trimmed) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return {
        ok: false,
        error: `Invalid --lease-revision: ${sanitizeCliToken(rawRev, 64)} (expected non-negative integer)`,
      };
    }
    flagLeaseRevision = String(parsed);
  }

  let envLeaseRevision = null;
  const canInheritEnvLeaseRevision = flagVpcId === null
    || (typeof env?.EGDESK_VPC_ID === 'string' && env.EGDESK_VPC_ID.trim() === flagVpcId);
  if (
    flagLeaseRevision === null
    && allowEnvFallback
    && canInheritEnvLeaseRevision
    && typeof env?.EGDESK_VPC_LEASE_REVISION === 'string'
    && env.EGDESK_VPC_LEASE_REVISION.trim() !== ''
  ) {
    const trimmed = env.EGDESK_VPC_LEASE_REVISION.trim();
    const parsed = NON_NEG_INT_RE.test(trimmed) ? Number(trimmed) : NaN;
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      return {
        ok: false,
        error: `Invalid EGDESK_VPC_LEASE_REVISION: ${sanitizeCliToken(trimmed, 64)} (expected non-negative integer)`,
      };
    }
    envLeaseRevision = String(parsed);
  }

  const leaseRevision = flagLeaseRevision ?? envLeaseRevision ?? null;
  if (leaseRevision !== null && !vpcId) {
    return {
      ok: false,
      error: '--lease-revision requires --vpc <vpc:id> (or EGDESK_VPC_ID).',
    };
  }

  const headers = {};
  if (vpcId) {
    headers['X-EGDesk-VPC-Id'] = vpcId;
    if (leaseRevision !== null) {
      headers['X-EGDesk-VPC-Lease-Revision'] = leaseRevision;
    }
  }
  return { ok: true, vpcId, flagVpcId, leaseRevision, headers };
}

const isJsonObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function buildNonJsonErrorPayload(res) {
  const rawSnippet = typeof res?.rawText === 'string' && res.rawText.trim()
    ? sanitizeCliErrorText(res.rawText.slice(0, 2048), 200)
    : '';
  return {
    ok: false,
    status: res?.status ?? 0,
    error: (isJsonObject(res?.data) && typeof res.data.error === 'string' && res.data.error)
      ? res.data.error
      : 'Non-JSON response from bridge',
    ...(rawSnippet ? { rawText: rawSnippet } : {}),
  };
}

function formatJsonBridgeOutput(res) {
  if (!isJsonObject(res.data)) {
    return buildNonJsonErrorPayload(res);
  }
  if (!res.ok) {
    return {
      ...res.data,
      ok: false,
      ...(res.data.status === undefined ? { status: res.status } : {}),
    };
  }
  return res.data;
}

function isBridgeResponseOk(res) {
  return Boolean(res.ok && isJsonObject(res.data) && res.data.ok !== false);
}

function formatVisualAuditOutput(res) {
  if (!isJsonObject(res.data)) {
    return buildNonJsonErrorPayload(res);
  }
  const repairSuggestions = Array.isArray(res.data.repairSuggestions)
    ? res.data.repairSuggestions
    : (Array.isArray(res.data.audit?.repairSuggestions)
      ? res.data.audit.repairSuggestions
      : (Array.isArray(res.data.audit?.geometryAudit?.repairSuggestions)
        ? res.data.audit.geometryAudit.repairSuggestions
        : undefined));
  return {
    ...res.data,
    ...(!res.ok ? { ok: false, ...(res.data.status === undefined ? { status: res.status } : {}) } : {}),
    ...(repairSuggestions !== undefined ? { repairSuggestions } : {}),
    ...(res.data.vpcBrokerReceipt !== undefined ? { vpcBrokerReceipt: res.data.vpcBrokerReceipt } : {}),
  };
}

async function readBoundedResponseText(res, maxBytes = MAX_RESPONSE_BYTES) {
  const rawLen = typeof res?.headers?.get === 'function' ? res.headers.get('content-length') : null;
  if (typeof rawLen === 'string' && /^\d+$/.test(rawLen.trim())) {
    const declared = Number(rawLen.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await res.body?.cancel?.(); } catch {}
      throw new Error(`Bridge response exceeds ${maxBytes} bytes`);
    }
  }
  if (res?.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.isBuffer(value)
          ? value
          : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        total += buf.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw new Error(`Bridge response exceeds ${maxBytes} bytes`);
        }
        chunks.push(buf);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }
  if (res?.body && typeof res.body[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        try { res.body.destroy?.(); } catch {}
        throw new Error(`Bridge response exceeds ${maxBytes} bytes`);
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks, total).toString('utf8');
  }
  const text = await res.text();
  if (typeof text === 'string' && Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`Bridge response exceeds ${maxBytes} bytes`);
  }
  return text;
}

async function fetchJson(url, { method = 'GET', body = null, headers = null, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS, maxResponseBytes = MAX_RESPONSE_BYTES } = {}) {
  const reqHeaders = {
    ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
    ...(headers && typeof headers === 'object' ? headers : {}),
  };
  const res = await fetchImpl(url, {
    method,
    headers: reqHeaders,
    body: body !== null ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await readBoundedResponseText(res, maxResponseBytes);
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
  return '# EG-Desk Briefing as a Principle\nUse desk_inspect, desk_arrange, desk_connect, desk_annotate, desk_choreograph, desk_audit_visual, and desk_resource_posture.';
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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = stripProtoKeysDeep(parsed) || {};
      }
    } catch {
      throw new Error('Existing target JSON file could not be parsed; aborting safe merge');
    }
  }
  const existingServers = base.mcpServers && typeof base.mcpServers === 'object' && !Array.isArray(base.mcpServers)
    ? (stripProtoKeysDeep(base.mcpServers) || {})
    : {};
  const merged = {
    ...base,
    mcpServers: {
      ...existingServers,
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
      '=== Claude Code MCP Setup (egdesk-desk, 7 native canvas tools) ===',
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

async function readJsonPayload(flags, stdin, readFile, statFile = null) {
  let raw = '';
  if (typeof flags.file === 'string' && flags.file.trim()) {
    const filePath = flags.file.trim();
    if (typeof statFile === 'function') {
      let st;
      try {
        st = statFile(filePath);
      } catch (err) {
        return { ok: false, error: `Cannot read file "${sanitizeCliErrorText(filePath, 120)}": ${sanitizeCliErrorText(err?.message || 'stat error', 160)}` };
      }
      if (st && typeof st.isFile === 'function' && !st.isFile()) {
        return { ok: false, error: `Cannot read file "${sanitizeCliErrorText(filePath, 120)}": not a regular file` };
      }
      if (st && Number.isFinite(st.size) && st.size > MAX_STDIN_BYTES) {
        return { ok: false, error: `File payload exceeds ${MAX_STDIN_BYTES} bytes.` };
      }
    }
    try {
      raw = readFile(filePath);
    } catch (err) {
      return { ok: false, error: `Cannot read file "${sanitizeCliErrorText(filePath, 120)}": ${sanitizeCliErrorText(err?.message || 'read error', 160)}` };
    }
    if (typeof raw !== 'string') {
      return { ok: false, error: 'File payload must be UTF-8 text.' };
    }
    if (Buffer.byteLength(raw, 'utf8') > MAX_STDIN_BYTES) {
      return { ok: false, error: `File payload exceeds ${MAX_STDIN_BYTES} bytes.` };
    }
  } else if (flags.stdin) {
    try {
      raw = await readStreamText(stdin);
    } catch (err) {
      return { ok: false, error: `Cannot read stdin: ${sanitizeCliErrorText(err?.message || 'read error', 160)}` };
    }
  } else {
    return { ok: false, error: 'Provide --file <path> or --stdin with JSON payload.' };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'JSON payload must be an object.' };
    }
    return { ok: true, payload: stripProtoKeysDeep(parsed) || {} };
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${sanitizeCliErrorText(err?.message || 'parse error', 160)}` };
  }
}

export async function runDeskCli(argv = process.argv.slice(2), opts = {}) {
  const {
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    env = process.env,
    fetchImpl = fetch,
    readFile = (p) => readFileSync(p, 'utf8'),
    statFile = typeof opts?.readFile === 'function' ? null : (p) => statSync(p),
    writeFile = (p, data) => {
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, data, 'utf8');
    },
  } = opts;
  const writeOut = (text) => stdout.write(`${text}\n`);
  const writeErr = (text) => stderr.write(`${text}\n`);
  const { command, positional, flags } = parseDeskCliArgs(argv);

  if (command === 'help' || flags.help) {
    writeOut([
      'EG-Desk Native Canvas Tools CLI (7 desk_* tools)',
      '',
      'Commands:',
      '  inspect               Snapshot open Desk cards, Entity Frames, connectors, and zoom',
      '  posture               Inspect local host CPU/RAM/disk posture',
      '  arrange               Arrange real cards / Entity Frames (--file <path> | --stdin | --storyline <template> --cards <id1,id2> [--anchor ...] [--gap <px>] [--lanes ...] [--dry-run])',
      '  connect               Connect two cards/frames (--from <id> --to <id> --label <text> [--state ...] | --file)',
      '  annotate              Spawn memo/highlight/arrow or visual widgets (--file <path> | --stdin)',
      '  choreograph           Register an opt-in Storyline tour (--file <path> | --stdin)',
      '  audit                 Run 2-layer visual & decision-model audit (--card <id> | --cards <a,b> | --strict-alignment | --file | --stdin) [--no-decision]',
      '  vpc-status            List Virtual PC sessions ([--include-archived | --active-only])',
      '  vpc-receipts          Inspect VPC broker audit receipts ([--vpc <vpc:id>] [--limit <n>])',
      '  vpc-proposals         List VPC ontology proposals ([--vpc <vpc:id>] [--status pending|approved|rejected] [--limit <n>])',
      '  vpc-proposal-approve  Approve a VPC ontology proposal (--proposal <id> [--note <text>])',
      '  vpc-proposal-reject   Reject a VPC ontology proposal (--proposal <id> [--reason <text>])',
      '  health                Check EG-Desk bridge reachability & deskTools capability',
      '  setup                 Print or safely install MCP config (--agent antigravity|claude-code|all [--skill] [--install [--apply --out <path>]])',
      '',
      'Bridge Flags:',
      '  --bridge http://127.0.0.1:<port>  Explicit loopback bridge URL (env: EGDESK_BRIDGE_URL; cannot combine with --port)',
      '  --port <1024..65535>              Loopback bridge port (env: EGDESK_BRIDGE_PORT)',
      '',
      'VPC Flags (forwarded on inspect/audit/arrange/connect/annotate/choreograph):',
      '  --vpc <vpc:id>            Scope desk call to a Virtual PC session (env: EGDESK_VPC_ID)',
      '  --lease-revision <n>      Expected non-negative VPC lease revision (env: EGDESK_VPC_LEASE_REVISION; requires --vpc)',
    ].join('\n'));
    return 0;
  }

  const rawPortStr = flags.port !== undefined ? String(flags.port) : null;
  const parsedPort = rawPortStr !== null && /^\d{4,5}$/.test(rawPortStr) ? Number(rawPortStr) : null;
  if (flags.port !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
    writeErr(`Invalid --port: ${sanitizeCliToken(flags.port, 64)} (expected integer 1024..65535)`);
    return 1;
  }

  let flagBridgeOrigin = null;
  if (flags.bridge !== undefined) {
    if (flags.port !== undefined) {
      writeErr('Cannot combine --bridge with --port; specify either --bridge <url> or --port <port>.');
      return 1;
    }
    if (typeof flags.bridge !== 'string' || flags.bridge.trim() === '') {
      writeErr(`Invalid --bridge: ${sanitizeCliToken(flags.bridge, 80)} (expected loopback http://127.0.0.1:<port>)`);
      return 1;
    }
    try {
      flagBridgeOrigin = resolveDeskBridgeBaseUrl({ baseUrl: flags.bridge.trim(), port: parsedPort, env });
    } catch (err) {
      writeErr(`Invalid --bridge: ${sanitizeCliErrorText(err?.message || 'expected loopback http://127.0.0.1:<port>', 160)}`);
      return 1;
    }
  }

  if (command === 'setup') {
    const agent = typeof flags.agent === 'string' ? flags.agent.toLowerCase() : 'all';
    if (flags.install === true) {
      const outPath = typeof flags.out === 'string' && flags.out.trim() ? path.resolve(flags.out.trim()) : null;
      let plan;
      try {
        let existingText = null;
        if (outPath && existsSync(outPath)) {
          if (typeof statFile === 'function') {
            const st = statFile(outPath);
            if (st && Number.isFinite(st.size) && st.size > MAX_STDIN_BYTES) {
              throw new Error(`Existing target file exceeds ${MAX_STDIN_BYTES} bytes`);
            }
          }
          existingText = readFile(outPath);
        }
        plan = buildDeskInstallPlan({
          agent: agent === 'all' ? 'antigravity' : agent,
          port: parsedPort,
          skill: flags.skill === true,
          existingText,
        });
      } catch (err) {
        writeErr(`Setup install plan failed: ${sanitizeCliErrorText(err?.message || 'install plan error', 200)}`);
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
          writeErr(`Failed writing ${sanitizeCliErrorText(outPath, 120)}: ${sanitizeCliErrorText(err?.message || 'write error', 200)}`);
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

  const envBridgeUrl = flagBridgeOrigin === null
    && flags.port === undefined
    && env
    && typeof env === 'object'
    && Object.hasOwn(env, 'EGDESK_BRIDGE_URL')
    && typeof env.EGDESK_BRIDGE_URL === 'string'
    && env.EGDESK_BRIDGE_URL.trim() !== ''
    ? env.EGDESK_BRIDGE_URL.trim()
    : null;

  let origin;
  try {
    origin = flagBridgeOrigin ?? resolveDeskBridgeBaseUrl({ baseUrl: envBridgeUrl, port: parsedPort, env });
  } catch (err) {
    writeErr(`Invalid EGDESK_BRIDGE_URL: ${sanitizeCliErrorText(err?.message || 'expected loopback http://127.0.0.1:<port>', 160)}`);
    return 1;
  }

  if (command === 'health') {
    try {
      const res = await fetchJson(`${origin}/health`, { fetchImpl });
      const healthy = isBridgeResponseOk(res) && res.data.deskTools === true;
      writeOut(JSON.stringify({
        ok: healthy,
        origin,
        status: res.status,
        health: isJsonObject(res.data) ? res.data : null,
        ...(!isJsonObject(res.data)
          ? {
              error: 'Non-JSON response from bridge',
              ...(res.rawText ? { rawText: sanitizeCliErrorText(res.rawText.slice(0, 2048), 200) } : {}),
            }
          : {}),
      }, null, 2));
      return healthy ? 0 : 1;
    } catch (err) {
      writeErr(`Bridge unreachable at ${origin}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  if (command === 'vpc-status') {
    const includeArchived = flags['active-only'] === true
      ? false
      : (flags['include-archived'] === false ? false : true);
    const route = `/v1/vpc/sessions?includeArchived=${includeArchived ? '1' : '0'}`;
    try {
      const res = await fetchJson(`${origin}${route}`, { fetchImpl });
      if (!isJsonObject(res.data)) {
        writeOut(JSON.stringify(buildNonJsonErrorPayload(res), null, 2));
        return 1;
      }
      if (!res.ok || res.data.ok === false) {
        writeOut(JSON.stringify({
          ...res.data,
          ok: false,
          ...(!res.ok && res.data.status === undefined ? { status: res.status } : {}),
        }, null, 2));
        return 1;
      }
      const sessions = Array.isArray(res.data.sessions) ? res.data.sessions : [];
      writeOut(JSON.stringify({
        ok: true,
        sessions,
        count: sessions.length,
        ...(res.data.ownerHost ? { ownerHost: res.data.ownerHost } : {}),
        ...(res.data.isolationNotice ? { isolationNotice: res.data.isolationNotice } : {}),
      }, null, 2));
      return 0;
    } catch (err) {
      writeErr(`Failed calling ${route}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  if (command === 'vpc-receipts') {
    const vpcCtx = resolveDeskVpcContext(flags, env, { allowEnvFallback: false });
    if (!vpcCtx.ok) {
      writeErr(vpcCtx.error);
      return 1;
    }
    let limit = DEFAULT_VPC_RECEIPTS_LIMIT;
    if (flags.limit !== undefined) {
      const rawLimit = typeof flags.limit === 'string' ? flags.limit.trim() : '';
      const parsedLimit = NON_NEG_INT_RE.test(rawLimit) ? Number(rawLimit) : NaN;
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_VPC_RECEIPTS_LIMIT) {
        writeErr(`Invalid --limit: ${sanitizeCliToken(flags.limit, 64)} (expected integer 1..${MAX_VPC_RECEIPTS_LIMIT})`);
        return 1;
      }
      limit = parsedLimit;
    }
    const route = vpcCtx.flagVpcId
      ? `/v1/vpc/sessions/${encodeURIComponent(vpcCtx.flagVpcId)}/receipts?limit=${limit}`
      : `/v1/vpc/receipts?limit=${limit}`;
    try {
      const res = await fetchJson(`${origin}${route}`, { fetchImpl });
      if (!isJsonObject(res.data)) {
        writeOut(JSON.stringify(buildNonJsonErrorPayload(res), null, 2));
        return 1;
      }
      if (!res.ok || res.data.ok === false) {
        writeOut(JSON.stringify({
          ...res.data,
          ok: false,
          ...(!res.ok && res.data.status === undefined ? { status: res.status } : {}),
        }, null, 2));
        return 1;
      }
      const receipts = Array.isArray(res.data.receipts) ? res.data.receipts : [];
      const total = Number.isInteger(res.data.total) ? res.data.total : receipts.length;
      const scopedVpcId = res.data.vpcId || vpcCtx.flagVpcId || null;
      writeOut(JSON.stringify({
        ok: true,
        ...(scopedVpcId ? { vpcId: scopedVpcId } : {}),
        receipts,
        total,
      }, null, 2));
      return 0;
    } catch (err) {
      writeErr(`Failed calling ${route}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  if (command === 'vpc-proposals') {
    const vpcCtx = resolveDeskVpcContext(flags, env, { allowEnvFallback: false });
    if (!vpcCtx.ok) {
      writeErr(vpcCtx.error);
      return 1;
    }
    const qs = new URLSearchParams();
    if (vpcCtx.flagVpcId) qs.set('vpcId', vpcCtx.flagVpcId);
    if (flags.status !== undefined) {
      const statusStr = typeof flags.status === 'string' ? flags.status.trim().toLowerCase() : '';
      if (!PROPOSAL_STATUS_SET.has(statusStr)) {
        writeErr(`Invalid --status: ${sanitizeCliToken(flags.status, 64)} (expected pending, approved, or rejected)`);
        return 1;
      }
      qs.set('status', statusStr);
    }
    if (flags.limit !== undefined) {
      const rawLimit = typeof flags.limit === 'string' ? flags.limit.trim() : '';
      const parsedLimit = NON_NEG_INT_RE.test(rawLimit) ? Number(rawLimit) : NaN;
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_VPC_RECEIPTS_LIMIT) {
        writeErr(`Invalid --limit: ${sanitizeCliToken(flags.limit, 64)} (expected integer 1..${MAX_VPC_RECEIPTS_LIMIT})`);
        return 1;
      }
      qs.set('limit', String(parsedLimit));
    }
    const query = qs.toString();
    const route = query ? `/v1/vpc/proposals?${query}` : '/v1/vpc/proposals';
    try {
      const res = await fetchJson(`${origin}${route}`, { fetchImpl });
      writeOut(JSON.stringify(formatJsonBridgeOutput(res), null, 2));
      return isBridgeResponseOk(res) ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling ${route}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  if (command === 'vpc-proposal-approve' || command === 'vpc-proposal-reject') {
    const rawProposal = typeof flags.proposal === 'string'
      ? flags.proposal.trim()
      : (typeof flags.id === 'string' ? flags.id.trim() : (typeof positional[0] === 'string' ? positional[0].trim() : ''));
    if (
      !rawProposal
      || !PROPOSAL_ID_RE.test(rawProposal)
      || rawProposal.includes('..')
      || BLOCKED_PROTO_KEYS.has(rawProposal.toLowerCase())
    ) {
      writeErr(`${command} requires a valid --proposal <id> (got ${sanitizeCliToken(rawProposal || flags.proposal || '', 64)}).`);
      return 1;
    }
    const action = command === 'vpc-proposal-approve' ? 'approve' : 'reject';
    const route = `/v1/vpc/proposals/${encodeURIComponent(rawProposal)}/${action}`;
    const body = {};
    if (action === 'approve') {
      const noteText = typeof flags.note === 'string' && flags.note.trim()
        ? sanitizeCliToken(flags.note, 240)
        : '';
      const reasonText = typeof flags.reason === 'string' && flags.reason.trim()
        ? sanitizeCliToken(flags.reason, 240)
        : '';
      if (reasonText || noteText) {
        body.reason = reasonText || noteText;
      }
      if (noteText) {
        body.note = noteText;
      }
    }
    if (action === 'reject' && typeof flags.reason === 'string' && flags.reason.trim()) {
      body.reason = sanitizeCliToken(flags.reason, 240);
    }
    try {
      const res = await fetchJson(`${origin}${route}`, { method: 'POST', body, fetchImpl });
      writeOut(JSON.stringify(formatJsonBridgeOutput(res), null, 2));
      return isBridgeResponseOk(res) ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling ${route}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  if (command === 'posture') {
    const route = '/v1/resource-utilization';
    try {
      const res = await fetchJson(`${origin}${route}`, { fetchImpl });
      writeOut(JSON.stringify(formatJsonBridgeOutput(res), null, 2));
      return isBridgeResponseOk(res) ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling ${route}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  if (['inspect', 'arrange', 'connect', 'annotate', 'choreograph', 'audit', 'visual-audit'].includes(command)) {
    const vpcCtx = resolveDeskVpcContext(flags, env, { allowEnvFallback: true });
    if (!vpcCtx.ok) {
      writeErr(vpcCtx.error);
      return 1;
    }
    const vpcHeaders = vpcCtx.headers;

    if (command === 'inspect') {
      const route = '/v1/desk/inspect';
      try {
        const res = await fetchJson(`${origin}${route}`, { headers: vpcHeaders, fetchImpl });
        writeOut(JSON.stringify(formatJsonBridgeOutput(res), null, 2));
        return isBridgeResponseOk(res) ? 0 : 1;
      } catch (err) {
        writeErr(`Failed calling ${route}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
        return 1;
      }
    }

    if (command === 'arrange' && flags.storyline !== undefined) {
      const rawTemplate = typeof flags.storyline === 'string' ? flags.storyline.trim().toLowerCase() : '';
      if (!STORYLINE_TEMPLATE_SET.has(rawTemplate)) {
        writeErr(`Invalid --storyline template: ${sanitizeCliToken(flags.storyline, 64)} (expected row, grid, hub-and-spoke, compare-pair, swimlane, or hero-grid)`);
        return 1;
      }

      let basePayload = {};
      if (flags.file || flags.stdin) {
        const loaded = await readJsonPayload(flags, stdin, readFile, statFile);
        if (!loaded.ok) {
          writeErr(loaded.error);
          return 1;
        }
        basePayload = loaded.payload;
      }

      let cardIds = Array.isArray(basePayload.cardIds) ? basePayload.cardIds : undefined;
      if (flags.cards !== undefined) {
        if (typeof flags.cards !== 'string' || !flags.cards.trim()) {
          writeErr('arrange --cards requires a comma-separated list of card IDs.');
          return 1;
        }
        const parsedIds = flags.cards.split(',').map((s) => s.trim()).filter(Boolean);
        if (parsedIds.length === 0 || parsedIds.length > MAX_STORYLINE_CARD_IDS) {
          writeErr(`arrange --cards must contain 1..${MAX_STORYLINE_CARD_IDS} card IDs (got ${parsedIds.length}).`);
          return 1;
        }
        if (parsedIds.some((id) => id.length > 96 || BLOCKED_PROTO_KEYS.has(id.toLowerCase()))) {
          writeErr('arrange --cards contains an invalid card ID.');
          return 1;
        }
        cardIds = parsedIds;
      }

      if (
        (!Array.isArray(cardIds) || cardIds.length === 0)
        && (!Array.isArray(basePayload.items) || basePayload.items.length === 0)
        && (!Array.isArray(basePayload.placements) || basePayload.placements.length === 0)
      ) {
        writeErr('arrange --storyline requires --cards <id1,id2,...> (or --file / --stdin with cardIds/items).');
        return 1;
      }

      let anchor = basePayload.anchor;
      if (flags.anchor !== undefined) {
        if (typeof flags.anchor !== 'string' || !flags.anchor.trim()) {
          writeErr('Invalid --anchor: expected card/frame ID or x,y coordinates.');
          return 1;
        }
        const anchorStr = flags.anchor.trim();
        const xyMatch = /^(-?\d+),(-?\d+)$/.exec(anchorStr);
        if (xyMatch) {
          anchor = { x: Number(xyMatch[1]), y: Number(xyMatch[2]) };
        } else if (anchorStr.length > 96 || BLOCKED_PROTO_KEYS.has(anchorStr.toLowerCase())) {
          writeErr('Invalid --anchor: invalid card/frame ID.');
          return 1;
        } else {
          anchor = anchorStr;
        }
      }

      let gap = basePayload.gap;
      if (flags.gap !== undefined) {
        const gapStr = typeof flags.gap === 'string' ? flags.gap.trim() : '';
        const parsedGap = SIGNED_INT_RE.test(gapStr) ? Number(gapStr) : NaN;
        if (!Number.isSafeInteger(parsedGap) || parsedGap < 16 || parsedGap > 240) {
          writeErr(`Invalid --gap: ${sanitizeCliToken(flags.gap, 64)} (expected integer 16..240)`);
          return 1;
        }
        gap = parsedGap;
      }

      let columns = basePayload.columns;
      if (flags.columns !== undefined) {
        const colStr = typeof flags.columns === 'string' ? flags.columns.trim() : '';
        const parsedCols = NON_NEG_INT_RE.test(colStr) ? Number(colStr) : NaN;
        if (!Number.isSafeInteger(parsedCols) || parsedCols < 1 || parsedCols > 12) {
          writeErr(`Invalid --columns: ${sanitizeCliToken(flags.columns, 64)} (expected integer 1..12)`);
          return 1;
        }
        columns = parsedCols;
      }

      let heroPosition = basePayload.heroPosition;
      if (flags['hero-position'] !== undefined) {
        const hp = typeof flags['hero-position'] === 'string' ? flags['hero-position'].trim().toLowerCase() : '';
        if (!HERO_POSITION_SET.has(hp)) {
          writeErr(`Invalid --hero-position: ${sanitizeCliToken(flags['hero-position'], 64)} (expected top or left)`);
          return 1;
        }
        heroPosition = hp;
      }

      let laneMap = basePayload.laneMap;
      if (flags.lanes !== undefined) {
        if (typeof flags.lanes !== 'string' || !flags.lanes.trim()) {
          writeErr('Invalid --lanes: expected cardId:laneName comma pairs or JSON object.');
          return 1;
        }
        const rawLanes = flags.lanes.trim();
        const parsedMap = Object.create(null);
        if (rawLanes.startsWith('{')) {
          try {
            const obj = JSON.parse(rawLanes);
            if (!isJsonObject(obj)) throw new Error('must be object');
            for (const [k, v] of Object.entries(obj)) {
              const key = k.trim();
              if (!key || key.length > 96 || BLOCKED_PROTO_KEYS.has(key.toLowerCase())) continue;
              if (typeof v === 'string' && v.trim()) parsedMap[key] = sanitizeCliToken(v, 64);
            }
          } catch (err) {
            writeErr(`Invalid --lanes JSON: ${sanitizeCliErrorText(err?.message || 'parse error', 120)}`);
            return 1;
          }
        } else {
          for (const pair of rawLanes.split(',')) {
            const trimmed = pair.trim();
            if (!trimmed) continue;
            const sep = trimmed.indexOf(':');
            if (sep <= 0) {
              writeErr(`Invalid --lanes entry "${sanitizeCliToken(trimmed, 48)}" (expected cardId:laneName).`);
              return 1;
            }
            const k = trimmed.slice(0, sep).trim();
            const v = trimmed.slice(sep + 1).trim();
            if (!k || k.length > 96 || BLOCKED_PROTO_KEYS.has(k.toLowerCase()) || !v) {
              writeErr(`Invalid --lanes entry "${sanitizeCliToken(trimmed, 48)}".`);
              return 1;
            }
            parsedMap[k] = sanitizeCliToken(v, 64);
          }
        }
        laneMap = parsedMap;
      }

      const undoGroupId = typeof flags['undo-group'] === 'string' && flags['undo-group'].trim()
        ? flags['undo-group'].trim()
        : (typeof flags.undoGroupId === 'string' && flags.undoGroupId.trim() ? flags.undoGroupId.trim() : basePayload.undoGroupId);

      const payload = {
        ...basePayload,
        mode: 'storyline',
        template: rawTemplate,
        ...(Array.isArray(cardIds) ? { cardIds } : {}),
        ...(anchor !== undefined ? { anchor } : {}),
        ...(gap !== undefined ? { gap } : {}),
        ...(columns !== undefined ? { columns } : {}),
        ...(heroPosition !== undefined ? { heroPosition } : {}),
        ...(laneMap !== undefined ? { laneMap } : {}),
        ...(flags['dry-run'] === true ? { dryRun: true } : {}),
        ...(undoGroupId ? { undoGroupId } : {}),
      };
      try {
        const res = await fetchJson(`${origin}/v1/desk/arrange`, {
          method: 'POST',
          body: payload,
          headers: vpcHeaders,
          fetchImpl,
        });
        writeOut(JSON.stringify(formatJsonBridgeOutput(res), null, 2));
        return isBridgeResponseOk(res) ? 0 : 1;
      } catch (err) {
        writeErr(`Failed calling /v1/desk/arrange: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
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
        const res = await fetchJson(`${origin}/v1/desk/connect`, { method: 'POST', body: payload, headers: vpcHeaders, fetchImpl });
        writeOut(JSON.stringify(formatJsonBridgeOutput(res), null, 2));
        return isBridgeResponseOk(res) ? 0 : 1;
      } catch (err) {
        writeErr(`Failed calling /v1/desk/connect: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
        return 1;
      }
    }

    if ((command === 'audit' || command === 'visual-audit') && !flags.file && !flags.stdin) {
      const rawCard = typeof flags.card === 'string' ? flags.card.trim() : '';
      const rawCards = typeof flags.cards === 'string'
        ? flags.cards.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
      const boardWide = flags['strict-alignment'] === true || flags.board === true;
      if (!rawCard && rawCards.length === 0 && !boardWide) {
        writeErr('audit requires --card <id>, --cards <id1,id2>, --strict-alignment, --file <path>, or --stdin.');
        return 1;
      }
      if (rawCards.length > MAX_AUDIT_CARD_IDS) {
        writeErr(`audit --cards exceeds maximum of ${MAX_AUDIT_CARD_IDS} card IDs (got ${rawCards.length}).`);
        return 1;
      }
      if (rawCard && (rawCard.length > 96 || BLOCKED_PROTO_KEYS.has(rawCard.toLowerCase()))) {
        writeErr('audit --card contains an invalid card ID.');
        return 1;
      }
      if (rawCards.some((id) => id.length > 96 || BLOCKED_PROTO_KEYS.has(id.toLowerCase()))) {
        writeErr('audit --cards contains an invalid card ID.');
        return 1;
      }
      const payload = {
        ...(rawCard ? { cardId: rawCard } : {}),
        ...(rawCards.length > 0 ? { cardIds: rawCards } : {}),
        ...(typeof flags.goal === 'string' && flags.goal.trim() ? { goal: flags.goal.trim() } : {}),
        ...(flags['no-decision'] === true ? { runDecisionAudit: false } : {}),
        ...(flags['strict-alignment'] === true ? { strictAlignment: true } : {}),
      };
      try {
        const res = await fetchJson(`${origin}/v1/desk/visual-audit`, { method: 'POST', body: payload, headers: vpcHeaders, fetchImpl, timeoutMs: VISUAL_AUDIT_TIMEOUT_MS });
        writeOut(JSON.stringify(formatVisualAuditOutput(res), null, 2));
        return isBridgeResponseOk(res) ? 0 : 1;
      } catch (err) {
        writeErr(`Failed calling /v1/desk/visual-audit: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
        return 1;
      }
    }

    const loaded = await readJsonPayload(flags, stdin, readFile, statFile);
    if (!loaded.ok) {
      writeErr(loaded.error);
      return 1;
    }
    const routeName = command === 'audit' ? 'visual-audit' : command;
    const isAudit = routeName === 'visual-audit';
    const requestPayload = isAudit
      ? {
          ...loaded.payload,
          ...(flags['strict-alignment'] === true ? { strictAlignment: true } : {}),
          ...(flags['no-decision'] === true ? { runDecisionAudit: false } : {}),
        }
      : loaded.payload;
    try {
      const res = await fetchJson(`${origin}/v1/desk/${routeName}`, {
        method: 'POST',
        body: requestPayload,
        headers: vpcHeaders,
        fetchImpl,
        timeoutMs: isAudit ? VISUAL_AUDIT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS,
      });
      const out = isAudit ? formatVisualAuditOutput(res) : formatJsonBridgeOutput(res);
      writeOut(JSON.stringify(out, null, 2));
      return isBridgeResponseOk(res) ? 0 : 1;
    } catch (err) {
      writeErr(`Failed calling /v1/desk/${routeName}: ${sanitizeCliErrorText(err?.message || 'request failed', 200)}`);
      return 1;
    }
  }

  writeErr(`Unknown command: ${sanitizeCliToken(command, 64)} (run with --help)`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runDeskCli().then((code) => { process.exitCode = code; });
}
