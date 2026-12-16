#!/usr/bin/env node
// Zero-friction CLI for sending, listing, inspecting, and setting up EG-Desk Visual Briefs
// from Antigravity, Claude Code, Codex, or any local terminal.
//
// Usage:
//   egdesk-brief-cli.mjs present --file brief.json [--port 39218] [--pin] [--dry-run]
//   egdesk-brief-cli.mjs present --stdin [--source claude-code]
//   egdesk-brief-cli.mjs present --template architecture-explainer [--title "..."]
//   egdesk-brief-cli.mjs templates [--name <name>] [--json]
//   egdesk-brief-cli.mjs list [--limit 10] [--port 39218] [--json]
//   egdesk-brief-cli.mjs latest [--port 39218] [--json]
//   egdesk-brief-cli.mjs dismiss <id> [--port 39218]
//   egdesk-brief-cli.mjs health [--port 39218]
//   egdesk-brief-cli.mjs setup [--agent claude-code|antigravity|all]

import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveBriefBridgeOrigin } from '../helper/egdesk-brief-mcp-core.mjs'
import {
  VISUAL_BRIEF_TEMPLATES,
  getVisualBriefTemplate,
  markdownToVisualBrief,
  validateVisualBrief,
} from '../helper/egdesk-brief-schema.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MCP_STDIO_PATH = path.resolve(HERE, '..', 'helper', 'egdesk-brief-mcp-stdio.mjs')
const CANONICAL_SKILL_PATH = path.resolve(HERE, '..', 'docs', 'skills', 'egdesk-visual-brief', 'SKILL.md')
const DEFAULT_TIMEOUT_MS = 5000
const MAX_BODY_BYTES = 10 * 1024 * 1024
const MAX_JSON_DEPTH = 64
const FORBIDDEN_FLAG_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const PORT_DECIMAL_RE = /^\d{4,5}$/
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(Authorization\s*:\s*)[^\r\n]+/gi,
  /\b((?:x-api-key|x-egdesk-ontology-token|x-auth-token)\s*:\s*)[^\s\r\n]+/gi,
  /\b((?:access_token|refresh_token|api_key|apikey|token|secret|password)\s*=\s*)[^\s&;\r\n"']+/gi,
  /(https?:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/g,
]

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v)

export function redactCliSecrets(value) {
  let text = typeof value === 'string' ? value : String(value ?? '')
  for (const re of SECRET_PATTERNS) {
    text = text.replace(re, (match, g1, g2, g3) => {
      if (/^https?:\/\//i.test(match) && g1 && g3) return `${g1}[REDACTED]${g3}`
      if (/^(?:Authorization|x-api-key|x-egdesk-ontology-token|x-auth-token)\s*:/i.test(match)) return `${g1}[REDACTED]`
      if (/^(?:access_token|refresh_token|api_key|apikey|token|secret|password)\s*=/i.test(match)) return `${g1}[REDACTED]`
      if (/^(Bearer|Basic)\s+/i.test(match)) return `${g1} [REDACTED]`
      return '[REDACTED]'
    })
  }
  return text
}

function assertJsonDepthBounded(raw, maxDepth = MAX_JSON_DEPTH) {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === 92) { // \
        escaped = true
      } else if (ch === 34) { // "
        inString = false
      }
      continue
    }
    if (ch === 34) {
      inString = true
    } else if (ch === 123 || ch === 91) { // { or [
      depth += 1
      if (depth > maxDepth) {
        throw new Error(`JSON nesting depth exceeded maximum limit (${maxDepth})`)
      }
    } else if (ch === 125 || ch === 93) { // } or ]
      if (depth > 0) depth -= 1
    }
  }
}

function parseJsonObjectBounded(raw, maxDepth = MAX_JSON_DEPTH) {
  assertJsonDepthBounded(raw, maxDepth)
  const parsed = JSON.parse(raw)
  if (!isPlainObject(parsed)) throw new Error('JSON payload must be an object')
  return parsed
}

function parsePortValue(raw) {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : NaN
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!PORT_DECIMAL_RE.test(trimmed)) return NaN
    const n = Number(trimmed)
    return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : NaN
  }
  return NaN
}

function isValidBriefId(id) {
  return typeof id === 'string' && id.length > 0 && id.length <= 200 && id !== '.' && id !== '..' && !/[\u0000-\u001f\u007f/\\]/.test(id)
}

function hasUnsafePathChars(raw) {
  return typeof raw !== 'string' || !raw.trim() || /[\0\r\n]/.test(raw)
}

function isDarwinSystemRootSymlink(candidate) {
  if (process.platform !== 'darwin') return false
  if (candidate !== '/tmp' && candidate !== '/var' && candidate !== '/etc') return false
  try {
    const target = readlinkSync(candidate)
    return target === `private${candidate}` || target === `/private${candidate}`
  } catch {
    return false
  }
}

function assertNoSymlinkAncestors(targetPath) {
  const resolved = path.resolve(targetPath)
  const { root } = path.parse(resolved)
  const rel = resolved.slice(root.length)
  const parts = rel ? rel.split(path.sep).filter(Boolean) : []
  let current = root
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i])
    let stat = null
    try {
      stat = lstatSync(current)
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
    const isLast = i === parts.length - 1
    if (stat.isSymbolicLink() && !isDarwinSystemRootSymlink(current)) {
      throw new Error(`Refusing symlink or symlinked ancestor path: ${targetPath}`)
    }
    if (!isLast && !stat.isDirectory() && !isDarwinSystemRootSymlink(current)) {
      throw new Error(`Refusing non-directory ancestor path: ${targetPath}`)
    }
  }
}

function assertSafeOutputPath(outPath) {
  assertNoSymlinkAncestors(outPath)
  let stat = null
  try { stat = lstatSync(outPath) } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
  if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
    throw new Error(`Refusing symlink or non-regular output path: ${outPath}`)
  }
  return stat
}

function writeFileAtomically(outPath, content) {
  assertSafeOutputPath(outPath)
  const dir = path.dirname(outPath)
  mkdirSync(dir, { recursive: true })
  const tmpPath = `${outPath}.egdesk-${process.pid}-${randomBytes(8).toString('hex')}.tmp`
  let created = false
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    created = true
    assertSafeOutputPath(outPath)
    renameSync(tmpPath, outPath)
    created = false
  } finally {
    if (created) {
      try { unlinkSync(tmpPath) } catch {}
    }
  }
}

function shellDoubleQuote(value, label) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) {
    throw new Error(`Invalid ${label}: control characters or NUL bytes are not allowed`)
  }
  return `"${value.replace(/[\\"$`]/g, '\\$&')}"`
}

function formatBridgeError(res) {
  const err = res?.data?.error
  if (typeof err === 'string' && err.trim() && err.trim() !== '[object Object]') return redactCliSecrets(err.trim())
  if (err && typeof err === 'object') {
    const msg = typeof err.message === 'string' && err.message.trim() && err.message.trim() !== '[object Object]' ? err.message.trim() : ''
    const code = typeof err.code === 'string' && err.code.trim() ? err.code.trim() : ''
    if (msg) return redactCliSecrets(msg)
    if (code) return redactCliSecrets(code)
  }
  return `HTTP ${res?.status ?? 'error'}`
}

export function parseCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : []
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'help'
  const positional = []
  const flags = {}
  const start = args[0] && !args[0].startsWith('-') ? 1 : 0
  for (let i = start; i < args.length; i++) {
    const tok = args[i]
    if (typeof tok !== 'string') continue
    if (!tok.startsWith('--')) {
      positional.push(tok)
      continue
    }
    const eq = tok.indexOf('=')
    if (eq > 2) {
      const key = tok.slice(2, eq)
      if (!key || FORBIDDEN_FLAG_KEYS.has(key)) continue
      flags[key] = tok.slice(eq + 1)
    } else {
      const key = tok.slice(2)
      if (!key || FORBIDDEN_FLAG_KEYS.has(key)) continue
      const next = args[i + 1]
      if (next !== undefined && typeof next === 'string' && !next.startsWith('--') && !['stdin', 'md-stdin', 'pin', 'dry-run', 'json', 'help', 'skill', 'install', 'apply'].includes(key)) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    }
  }
  return { command, positional, flags }
}

async function readStreamText(stream, maxBytes = MAX_BODY_BYTES) {
  if (stream?.isTTY === true) {
    throw new Error('No piped input on stdin (interactive TTY is not supported with --stdin)')
  }
  const chunks = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw new Error(`Input exceeded ${maxBytes} byte limit`)
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readResponseTextBounded(res, maxBytes = MAX_BODY_BYTES) {
  const declared = Number(res.headers?.get?.('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Bridge response exceeded ${maxBytes} byte limit`)
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks = []
    let total = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const buf = Buffer.from(value)
        total += buf.length
        if (total > maxBytes) {
          try { await reader.cancel() } catch {}
          throw new Error(`Bridge response exceeded ${maxBytes} byte limit`)
        }
        chunks.push(buf)
      }
    } finally {
      try { reader.releaseLock() } catch {}
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  const text = await res.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error(`Bridge response exceeded ${maxBytes} byte limit`)
  }
  return text
}

async function fetchJson(url, { method = 'GET', body = null, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const safeTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const res = await fetchImpl(url, {
    method,
    redirect: 'error',
    headers: body !== null ? { 'Content-Type': 'application/json' } : {},
    body: body !== null ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(safeTimeout),
  })
  const text = await readResponseTextBounded(res, MAX_BODY_BYTES)
  let data = null
  if (text) {
    try { data = JSON.parse(text) } catch { data = null }
  }
  return { ok: res.ok, status: res.status, data, rawText: text }
}

export function buildSkillMarkdown() {
  try {
    if (existsSync(CANONICAL_SKILL_PATH)) {
      return readFileSync(CANONICAL_SKILL_PATH, 'utf8').trimEnd()
    }
  } catch {}
  return [
    '---',
    'name: egdesk-visual-brief',
    'description: Express complex explanations, architectures, diffs, decisions, charts, tabs, layers, and timelines as live visual EG-Desk Briefs.',
    '---',
    'When explaining a system architecture, multi-file refactor, diff, trade-off decision, metrics comparison, or bug root cause:',
    '1. Optionally call `egdesk_canvas_context` to inspect open Desk cards (`cardId`, `kind`, `title`, `host`) for live spotlight linking.',
    '2. Call `egdesk_present_brief` with structured visual blocks (`hero`, `metrics`, `flow`, `layers`, `tabs`, `compare`, `code`, `checklist`, `callout`, `spotlight`, `bar-chart`, `timeline`) OR pass `markdown` shorthand.',
    '3. Call `egdesk_brief_templates` first if you need starter templates.',
    '4. Keep text concise and visual-first; use `displayMode: "side-dock"` when the user is reading alongside a canvas card.',
  ].join('\n')
}

export function buildInstallPlan({
  agent = 'antigravity',
  nodePath = process.execPath,
  mcpScriptPath = MCP_STDIO_PATH,
  port = null,
  skill = false,
  existingText = null,
} = {}) {
  if (skill) {
    return {
      format: 'markdown',
      content: `${buildSkillMarkdown()}\n`,
    }
  }
  const validatedPort = parsePortValue(port)
  if (port !== null && port !== undefined && !Number.isInteger(validatedPort)) {
    throw new Error('Invalid port for install plan (expected integer 1024..65535)')
  }
  const normalizedAgent = agent === 'claude' || agent === 'claude-code' ? 'claude-code' : 'antigravity'
  const entry = {
    command: nodePath,
    args: [mcpScriptPath],
    env: {
      EGDESK_BRIEF_AGENT: normalizedAgent,
      ...(validatedPort ? { EGDESK_BRIDGE_PORT: String(validatedPort) } : {}),
    },
  }
  let base = {}
  if (typeof existingText === 'string' && existingText.trim()) {
    let parsed
    try {
      assertJsonDepthBounded(existingText)
      parsed = JSON.parse(existingText)
    } catch (error) {
      if (/nesting depth/i.test(error?.message || '')) throw error
      throw new Error('Existing target JSON file could not be parsed; aborting safe merge')
    }
    if (!isPlainObject(parsed)) {
      throw new Error('Existing target JSON file must be a JSON object; aborting safe merge')
    }
    base = parsed
  }
  const merged = {
    ...base,
    mcpServers: {
      ...(isPlainObject(base.mcpServers) ? base.mcpServers : {}),
      'egdesk-brief': entry,
    },
  }
  return {
    format: 'json',
    content: `${JSON.stringify(merged, null, 2)}\n`,
  }
}

export function buildSetupInstructions({ agent = 'all', nodePath = process.execPath, mcpScriptPath = MCP_STDIO_PATH, port = null, includeSkill = false } = {}) {
  const validatedPort = parsePortValue(port)
  if (port !== null && port !== undefined && !Number.isInteger(validatedPort)) {
    throw new Error('Invalid port for setup instructions (expected integer 1024..65535)')
  }
  const portEnvClaude = validatedPort ? ` -e EGDESK_BRIDGE_PORT=${validatedPort}` : ''
  const envAgy = validatedPort ? { EGDESK_BRIEF_AGENT: 'antigravity', EGDESK_BRIDGE_PORT: String(validatedPort) } : { EGDESK_BRIEF_AGENT: 'antigravity' }

  const claudeCmd = `claude mcp add egdesk-brief -e EGDESK_BRIEF_AGENT=claude-code${portEnvClaude} -- ${shellDoubleQuote(nodePath, 'nodePath')} ${shellDoubleQuote(mcpScriptPath, 'mcpScriptPath')}`
  const agyConfig = {
    mcpServers: {
      'egdesk-brief': {
        command: nodePath,
        args: [mcpScriptPath],
        env: envAgy,
      },
    },
  }

  const sections = []
  if (agent === 'all' || agent === 'claude-code' || agent === 'claude') {
    sections.push(
      '=== Claude Code MCP Setup ===',
      claudeCmd,
      '',
      'Or add to .mcp.json in your project:',
      JSON.stringify({
        mcpServers: {
          'egdesk-brief': {
            command: nodePath,
            args: [mcpScriptPath],
            env: { EGDESK_BRIEF_AGENT: 'claude-code', ...(validatedPort ? { EGDESK_BRIDGE_PORT: String(validatedPort) } : {}) },
          },
        },
      }, null, 2),
    )
  }
  if (agent === 'all' || agent === 'antigravity' || agent === 'agy') {
    sections.push(
      '=== Antigravity MCP Setup (~/.gemini/antigravity/mcp_config.json) ===',
      JSON.stringify(agyConfig, null, 2),
    )
  }
  if (includeSkill) {
    sections.push(
      '',
      '=== Ready-to-Save Agent Skill (Antigravity SKILL.md / Claude Code CLAUDE.md) ===',
      buildSkillMarkdown(),
    )
  }
  return sections.join('\n')
}

export async function runBriefCli(argv = process.argv.slice(2), {
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  env = process.env,
  fetchImpl = fetch,
  readFile = null,
} = {}) {
  const safeReadFile = typeof readFile === 'function'
    ? readFile
    : p => {
      if (hasUnsafePathChars(p)) throw new Error('Invalid file path')
      const resolved = path.resolve(p)
      assertNoSymlinkAncestors(resolved)
      const stat = lstatSync(resolved)
      if (!stat.isFile()) throw new Error('Input path must be a regular file')
      if (stat.size > MAX_BODY_BYTES) throw new Error(`Input file exceeded ${MAX_BODY_BYTES} byte limit`)
      return readFileSync(resolved, 'utf8')
    }
  const writeOut = text => stdout.write(`${text}\n`)
  const writeErr = text => stderr.write(`${redactCliSecrets(text)}\n`)
  const { command, positional, flags } = parseCliArgs(argv)

  if (command === 'help' || flags.help) {
    writeOut([
      'EG-Desk Visual Brief CLI (v2)',
      '',
      'Commands:',
      '  present    Send a Visual Brief (--file <path> | --stdin | --template <name> | --title "..." --summary "...")',
      '             Options: --subtitle, --layout story|compare|flow-detail, --source antigravity|claude-code|cli,',
      '                      --pin (displayMode=side-dock), --port <port>, --dry-run, --json',
      '  update     Update an existing Visual Brief in place (update <id> --file|--stdin|--markdown|--md-stdin|--title ...)',
      '  templates  List starter templates (--name <name> --json)',
      '  list       List briefs stored in running EG-Desk (--limit 10 --port <port> --json)',
      '  get        Fetch one brief by ID (or latest if omitted) with 2-way decisionSummary & approvalSummary (--port <port> --json)',
      '  latest     Fetch the latest brief (--port <port> --json)',
      '  context    Read sanitized open board & cards metadata from EG-Desk (--port <port> --json)',
      '  dismiss    Dismiss a brief by ID (dismiss <id> --port <port>)',
      '  health     Check whether EG-Desk bridge is reachable & visualBrief capability is enabled',
      '  setup      Print copy-paste MCP config (--agent claude-code|antigravity|all --skill)',
      '             Safe installer: setup --install [--agent ...] [--skill] (dry-run by default; writes ONLY with --apply --out <path>)',
    ].join('\n'))
    return 0
  }

  const parsedPort = flags.port !== undefined ? parsePortValue(flags.port) : null
  if (flags.port !== undefined && !Number.isInteger(parsedPort)) {
    writeErr(`Invalid --port: ${flags.port} (expected integer 1024..65535)`)
    return 1
  }

  if (command === 'setup') {
    const agent = typeof flags.agent === 'string' ? flags.agent.toLowerCase() : 'all'
    if (flags.install === true) {
      if (flags.out !== undefined && (typeof flags.out !== 'string' || hasUnsafePathChars(flags.out) || /[\\/]+$/.test(flags.out.trim()))) {
        writeErr('Invalid --out path (empty, directory-trailing slash, NUL, or control characters are not allowed).')
        return 1
      }
      const outPath = typeof flags.out === 'string' ? path.resolve(flags.out.trim()) : null
      const apply = flags.apply === true
      if (apply && !outPath) {
        writeErr('Safety guard: setup --install --apply requires an explicit --out <path> (never auto-mutates ~/.claude or ~/.gemini).')
        return 1
      }
      let existingText = null
      if (outPath) {
        let outStat = null
        try {
          outStat = assertSafeOutputPath(outPath)
        } catch (error) {
          writeErr(error.message)
          return 1
        }
        if (outStat) {
          try {
            existingText = safeReadFile(outPath)
          } catch (error) {
            writeErr(`Existing target file could not be read; aborting safe merge: ${error.message}`)
            return 1
          }
        }
      }
      let plan
      try {
        plan = buildInstallPlan({
          agent: agent === 'all' ? 'antigravity' : agent,
          port: parsedPort,
          skill: flags.skill === true,
          existingText,
        })
      } catch (error) {
        writeErr(error.message)
        return 1
      }
      if (!apply) {
        if (flags.json) {
          writeOut(JSON.stringify({ ok: true, dryRun: true, outPath, format: plan.format, content: plan.content }, null, 2))
        } else {
          writeOut(`[dry-run] Would write ${plan.format} config${outPath ? ` to ${outPath}` : ' (pass --apply --out <path> to write)'}:\n\n${plan.content.trimEnd()}`)
        }
        return 0
      }
      try {
        writeFileAtomically(outPath, plan.content)
      } catch (error) {
        writeErr(`Failed to write config: ${error.message}`)
        return 1
      }
      if (flags.json) {
        writeOut(JSON.stringify({ ok: true, dryRun: false, written: outPath, format: plan.format }, null, 2))
      } else {
        writeOut(`Wrote EG-Desk Visual Brief ${plan.format} config to ${outPath}`)
      }
      return 0
    }
    try {
      writeOut(buildSetupInstructions({ agent, port: parsedPort, includeSkill: flags.skill === true }))
      return 0
    } catch (error) {
      writeErr(error.message)
      return 1
    }
  }

  if (command === 'templates') {
    if (typeof flags.name === 'string') {
      const tpl = getVisualBriefTemplate(flags.name)
      if (!tpl) {
        writeErr(`Unknown template '${flags.name}'. Available: ${VISUAL_BRIEF_TEMPLATES.map(t => t.name).join(', ')}`)
        return 1
      }
      writeOut(JSON.stringify(tpl, null, 2))
      return 0
    }
    if (flags.json) {
      writeOut(JSON.stringify(VISUAL_BRIEF_TEMPLATES, null, 2))
      return 0
    }
    for (const t of VISUAL_BRIEF_TEMPLATES) {
      writeOut(`- ${t.name} [${t.recommendedLayout}]: ${t.description}`)
    }
    return 0
  }

  if (flags.url !== undefined && (typeof flags.url !== 'string' || !flags.url.trim())) {
    writeErr('Invalid --url value (expected loopback http://127.0.0.1:<port>)')
    return 1
  }
  if (flags['base-url'] !== undefined && (typeof flags['base-url'] !== 'string' || !flags['base-url'].trim())) {
    writeErr('Invalid --base-url value (expected loopback http://127.0.0.1:<port>)')
    return 1
  }
  const rawBaseUrl = typeof flags.url === 'string'
    ? flags.url
    : (typeof flags['base-url'] === 'string'
      ? flags['base-url']
      : (typeof env?.EGDESK_BRIEF_URL === 'string' && env.EGDESK_BRIEF_URL.trim()
        ? env.EGDESK_BRIEF_URL
        : (typeof env?.EGDESK_BRIDGE_URL === 'string' && env.EGDESK_BRIDGE_URL.trim()
          ? env.EGDESK_BRIDGE_URL
          : null)))
  if (rawBaseUrl === null && parsedPort === null) {
    const rawEnvPort = env?.EGDESK_BRIEF_PORT ?? env?.EGDESK_BRIDGE_PORT
    if (rawEnvPort !== undefined && String(rawEnvPort).trim() !== '') {
      const checkedEnvPort = parsePortValue(String(rawEnvPort))
      if (!Number.isInteger(checkedEnvPort)) {
        writeErr(`Invalid bridge port environment value: ${String(rawEnvPort)} (expected integer 1024..65535)`)
        return 1
      }
    }
  }

  let origin
  try {
    origin = resolveBriefBridgeOrigin({ baseUrl: rawBaseUrl, port: parsedPort, env })
  } catch (error) {
    writeErr(error.message)
    return 1
  }

  if (command === 'health') {
    try {
      const res = await fetchJson(`${origin}/v1/state`, { fetchImpl })
      const visualBrief = res.data?.capabilities?.visualBrief === true
      const out = { ok: res.ok && visualBrief, origin, status: res.status, visualBrief }
      writeOut(JSON.stringify(out, null, 2))
      return out.ok ? 0 : 2
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}. Is EG-Desk running?`)
      return 2
    }
  }

  if (command === 'list') {
    const rawLimit = typeof flags.limit === 'string' && /^\d+$/.test(flags.limit.trim()) ? Number(flags.limit.trim()) : 10
    const safeLimit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 10
    try {
      const res = await fetchJson(`${origin}/v1/brief/list?limit=${safeLimit}`, { fetchImpl })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        return 2
      }
      if (flags.json) {
        writeOut(JSON.stringify(res.data, null, 2))
      } else {
        const briefs = res.data?.briefs || []
        if (!briefs.length) writeOut('No Visual Briefs currently presented.')
        for (const b of briefs) {
          const ds = b.decisionSummary
          const decBadge = ds ? `  [선택됨: ${ds.checkedCount}/${ds.totalCount}]` : ''
          writeOut(`${b.id}  [${b.source?.agent || 'external'} · ${b.layout}]  ${b.title} (${b.blockCount} blocks)${decBadge}`)
          if (ds && Array.isArray(ds.checkedLabels) && ds.checkedLabels.length) {
            writeOut(`    ✓ ${ds.checkedLabels.join(', ')}`)
          }
        }
      }
      return 0
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}`)
      return 2
    }
  }

  if (command === 'get') {
    const id = positional[0] || (typeof flags.id === 'string' ? flags.id : '')
    if (id && !isValidBriefId(id)) {
      writeErr(`Invalid brief ID '${id}'`)
      return 1
    }
    const endpoint = id ? `/v1/brief/${encodeURIComponent(id)}` : '/v1/brief/latest'
    try {
      const res = await fetchJson(`${origin}${endpoint}`, { fetchImpl })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        return 2
      }
      if (flags.json) {
        writeOut(JSON.stringify(res.data, null, 2))
      } else {
        const b = res.data?.brief
        if (!b) {
          writeOut('No Visual Brief currently presented.')
          return 0
        }
        writeOut(`${b.id}  [${b.source?.agent || 'external'} · ${b.layout}]  ${b.title} (${Array.isArray(b.blocks) ? b.blocks.length : 0} blocks)`)
        const ds = res.data?.decisionSummary
        if (ds) {
          writeOut(`선택됨: ${ds.checkedCount}/${ds.totalCount}`)
          for (const lbl of ds.checkedLabels || []) writeOut(`  [x] ${lbl}`)
          for (const lbl of ds.uncheckedLabels || []) writeOut(`  [ ] ${lbl}`)
        }
        const as = res.data?.approvalSummary
        const safeCount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0)
        const safeStr = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '')
        if (as && typeof as === 'object' && safeCount(as.total) > 0) {
          const approved = safeCount(as.approved)
          const pending = safeCount(as.pending)
          const cancelled = safeCount(as.cancelled)
          writeOut(`승인 영수증: 승인 ${approved} · 대기 ${pending} · 취소 ${cancelled}`)
          if (Array.isArray(as.receipts)) {
            for (const rec of as.receipts) {
              if (!rec || typeof rec !== 'object') continue
              const tag = rec.status === 'approved' ? '승인됨' : rec.status === 'cancelled' ? '취소됨' : '대기'
              const label = safeStr(rec.headline) || safeStr(rec.blockId) || safeStr(rec.requestId) || '(unnamed)'
              const target = safeStr(rec.targetLabel)
              writeOut(`  [${tag}] ${label}${target ? ` (${target})` : ''}`)
            }
          }
        }
      }
      return 0
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}`)
      return 2
    }
  }

  if (command === 'latest') {
    try {
      const res = await fetchJson(`${origin}/v1/brief/latest`, { fetchImpl })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        return 2
      }
      writeOut(JSON.stringify(res.data, null, 2))
      return 0
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}`)
      return 2
    }
  }

  if (command === 'context') {
    try {
      const res = await fetchJson(`${origin}/v1/brief/context`, { fetchImpl })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        return 2
      }
      if (flags.json) {
        writeOut(JSON.stringify(res.data, null, 2))
      } else {
        const board = res.data?.board?.title || '(no active board)'
        const cards = Array.isArray(res.data?.cards) ? res.data.cards : []
        writeOut(`Board: ${board} (${cards.length} open cards)`)
        for (const c of cards) {
          writeOut(`- [${c.kind}] ${c.title} (id=${c.cardId}${c.host ? `, host=${c.host}` : ''}${c.pinned ? ', pinned' : ''})`)
        }
      }
      return 0
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}`)
      return 2
    }
  }

  if (command === 'dismiss') {
    const id = positional[0] || (typeof flags.id === 'string' ? flags.id : '')
    if (!id) {
      writeErr('Usage: egdesk-brief-cli.mjs dismiss <briefId>')
      return 1
    }
    if (!isValidBriefId(id)) {
      writeErr(`Invalid brief ID '${id}'`)
      return 1
    }
    try {
      const res = await fetchJson(`${origin}/v1/brief/${encodeURIComponent(id)}`, { method: 'DELETE', fetchImpl })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        return 2
      }
      writeOut(JSON.stringify(res.data, null, 2))
      return 0
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}`)
      return 2
    }
  }

  if (command === 'update') {
    const id = positional[0] || (typeof flags.id === 'string' ? flags.id : '')
    if (!id) {
      writeErr('Usage: egdesk-brief-cli.mjs update <briefId> [--file <patch.json> | --stdin | --markdown <file.md> | --md-stdin | --title "..."]')
      return 1
    }
    if (!isValidBriefId(id)) {
      writeErr(`Invalid brief ID '${id}'`)
      return 1
    }
    let patch = {}
    if (typeof flags.file === 'string') {
      if (hasUnsafePathChars(flags.file)) {
        writeErr('Invalid --file path')
        return 1
      }
      try {
        patch = parseJsonObjectBounded(safeReadFile(flags.file))
      } catch (error) {
        writeErr(`Failed to read JSON file '${flags.file}': ${error.message}`)
        return 1
      }
    } else if (flags.stdin) {
      try {
        patch = parseJsonObjectBounded(await readStreamText(stdin))
      } catch (error) {
        writeErr(`Failed to parse JSON from stdin: ${error.message}`)
        return 1
      }
    } else if (typeof flags.markdown === 'string' || flags['md-stdin']) {
      if (typeof flags.markdown === 'string' && hasUnsafePathChars(flags.markdown)) {
        writeErr('Invalid --markdown path')
        return 1
      }
      try {
        patch.markdown = flags['md-stdin'] ? await readStreamText(stdin) : safeReadFile(flags.markdown)
      } catch (error) {
        writeErr(`Failed to read markdown input: ${error.message}`)
        return 1
      }
    }
    if (typeof flags.title === 'string') patch.title = flags.title
    if (typeof flags.subtitle === 'string') patch.subtitle = flags.subtitle
    if (typeof flags.summary === 'string') patch.summary = flags.summary
    if (typeof flags.layout === 'string') patch.layout = flags.layout
    if (flags.pin) patch.displayMode = 'side-dock'
    if (Object.keys(patch).length === 0) {
      writeErr('Provide at least one update field (--file, --stdin, --markdown, --md-stdin, --title, --subtitle, --summary, --layout, or --pin)')
      return 1
    }
    try {
      const res = await fetchJson(`${origin}/v1/brief/${encodeURIComponent(id)}/update`, {
        method: 'POST',
        body: patch,
        fetchImpl,
      })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        return 2
      }
      if (flags.json) {
        writeOut(JSON.stringify(res.data, null, 2))
      } else {
        const b = res.data?.brief
        writeOut(`Updated Visual Brief "${b?.title || id}" (${id}) -> ${origin} (${res.data?.deliveredClients ?? 0} live UI clients)`)
      }
      return 0
    } catch {
      writeErr(`EG-Desk bridge unreachable at ${origin}`)
      return 2
    }
  }

  if (command === 'present') {
    let rawPayload = null
    if (typeof flags.file === 'string') {
      if (hasUnsafePathChars(flags.file)) {
        writeErr('Invalid --file path')
        return 1
      }
      try {
        rawPayload = parseJsonObjectBounded(safeReadFile(flags.file))
      } catch (error) {
        writeErr(`Failed to read JSON file '${flags.file}': ${error.message}`)
        return 1
      }
    } else if (flags.stdin) {
      try {
        const text = await readStreamText(stdin)
        rawPayload = parseJsonObjectBounded(text)
      } catch (error) {
        writeErr(`Failed to parse JSON from stdin: ${error.message}`)
        return 1
      }
    } else if (typeof flags.markdown === 'string' || flags['md-stdin']) {
      if (typeof flags.markdown === 'string' && hasUnsafePathChars(flags.markdown)) {
        writeErr('Invalid --markdown path')
        return 1
      }
      let mdText = ''
      try {
        mdText = flags['md-stdin'] ? await readStreamText(stdin) : safeReadFile(flags.markdown)
      } catch (error) {
        writeErr(`Failed to read markdown input: ${error.message}`)
        return 1
      }
      const mdRes = markdownToVisualBrief(mdText, {
        title: typeof flags.title === 'string' ? flags.title : '',
        subtitle: typeof flags.subtitle === 'string' ? flags.subtitle : '',
        layout: typeof flags.layout === 'string' ? flags.layout : 'story',
        displayMode: flags.pin ? 'side-dock' : 'auto',
        source: typeof flags.source === 'string' ? { agent: flags.source } : { agent: 'cli' },
      })
      if (!mdRes.ok) {
        writeErr(`Markdown conversion failed:\n- ${mdRes.errors.join('\n- ')}`)
        return 1
      }
      rawPayload = mdRes.brief
    } else if (typeof flags.template === 'string') {
      const tpl = getVisualBriefTemplate(flags.template)
      if (!tpl) {
        writeErr(`Unknown template '${flags.template}'. Available: ${VISUAL_BRIEF_TEMPLATES.map(t => t.name).join(', ')}`)
        return 1
      }
      rawPayload = structuredClone(tpl.example)
    } else if (typeof flags.title === 'string') {
      rawPayload = {
        title: flags.title,
        ...(typeof flags.subtitle === 'string' ? { subtitle: flags.subtitle } : {}),
        ...(typeof flags.summary === 'string' ? { summary: flags.summary } : {}),
        blocks: [
          {
            id: 'hero-1',
            type: 'hero',
            headline: flags.title,
            ...(typeof flags.summary === 'string' ? { lead: flags.summary } : {}),
            tone: 'primary',
          },
        ],
      }
    } else {
      writeErr('Provide --file <brief.json>, --stdin, --template <name>, or --title "..."')
      return 1
    }

    if (typeof flags.title === 'string') rawPayload.title = flags.title
    if (typeof flags.subtitle === 'string') rawPayload.subtitle = flags.subtitle
    if (typeof flags.layout === 'string') rawPayload.layout = flags.layout
    if (typeof flags.source === 'string') {
      rawPayload.source = { ...(isPlainObject(rawPayload.source) ? rawPayload.source : {}), agent: flags.source }
    }
    if (flags.pin) rawPayload.displayMode = 'side-dock'

    const checked = validateVisualBrief(rawPayload, { assignId: true })
    if (!checked.ok) {
      writeErr(`Visual Brief validation failed:\n- ${checked.errors.join('\n- ')}`)
      return 1
    }

    if (flags['dry-run']) {
      writeOut(JSON.stringify({ ok: true, dryRun: true, brief: checked.brief, warnings: checked.warnings }, null, 2))
      return 0
    }

    try {
      const res = await fetchJson(`${origin}/v1/brief/present`, {
        method: 'POST',
        body: { brief: checked.brief, replaceActive: true },
        fetchImpl,
      })
      if (!res.ok) {
        writeErr(formatBridgeError(res))
        if (Array.isArray(res.data?.errors)) {
          for (const e of res.data.errors) writeErr(`  - ${e}`)
        }
        return 2
      }
      if (flags.json) {
        writeOut(JSON.stringify(res.data, null, 2))
      } else {
        const b = res.data?.brief || checked.brief
        writeOut(`Presented Visual Brief "${b.title}" (${b.id}) -> ${origin} (${res.data?.deliveredClients ?? 0} live UI clients)`)
      }
      return 0
    } catch {
      writeErr(`Could not reach EG-Desk bridge at ${origin}. Start EG-Desk or pass --dry-run to validate offline.`)
      return 2
    }
  }

  writeErr(`Unknown command '${command}'. Run with --help for usage.`)
  return 1
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  runBriefCli()
    .then(code => { process.exitCode = code })
    .catch(error => {
      process.stderr.write(`${redactCliSecrets(error?.message || String(error))}\n`)
      process.exitCode = 1
    })
}
