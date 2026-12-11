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

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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

export function parseCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : []
  const command = args[0] && !args[0].startsWith('-') ? args[0] : 'help'
  const positional = []
  const flags = {}
  const start = args[0] && !args[0].startsWith('-') ? 1 : 0
  for (let i = start; i < args.length; i++) {
    const tok = args[i]
    if (!tok.startsWith('--')) {
      positional.push(tok)
      continue
    }
    const eq = tok.indexOf('=')
    if (eq > 2) {
      flags[tok.slice(2, eq)] = tok.slice(eq + 1)
    } else {
      const key = tok.slice(2)
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith('--') && !['stdin', 'md-stdin', 'pin', 'dry-run', 'json', 'help', 'skill', 'install', 'apply'].includes(key)) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    }
  }
  return { command, positional, flags }
}

async function readStreamText(stream) {
  const chunks = []
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function fetchJson(url, { method = 'GET', body = null, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: body !== null ? { 'Content-Type': 'application/json' } : {},
    body: body !== null ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await res.text()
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
  const normalizedAgent = agent === 'claude' || agent === 'claude-code' ? 'claude-code' : 'antigravity'
  const entry = {
    command: nodePath,
    args: [mcpScriptPath],
    env: {
      EGDESK_BRIEF_AGENT: normalizedAgent,
      ...(port ? { EGDESK_BRIDGE_PORT: String(port) } : {}),
    },
  }
  let base = {}
  if (typeof existingText === 'string' && existingText.trim()) {
    try {
      const parsed = JSON.parse(existingText)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed
    } catch {
      throw new Error('Existing target JSON file could not be parsed; aborting safe merge')
    }
  }
  const merged = {
    ...base,
    mcpServers: {
      ...(base.mcpServers && typeof base.mcpServers === 'object' && !Array.isArray(base.mcpServers) ? base.mcpServers : {}),
      'egdesk-brief': entry,
    },
  }
  return {
    format: 'json',
    content: `${JSON.stringify(merged, null, 2)}\n`,
  }
}

export function buildSetupInstructions({ agent = 'all', nodePath = process.execPath, mcpScriptPath = MCP_STDIO_PATH, port = null, includeSkill = false } = {}) {
  const portEnvClaude = port ? ` -e EGDESK_BRIDGE_PORT=${port}` : ''
  const envAgy = port ? { EGDESK_BRIEF_AGENT: 'antigravity', EGDESK_BRIDGE_PORT: String(port) } : { EGDESK_BRIEF_AGENT: 'antigravity' }

  const claudeCmd = `claude mcp add egdesk-brief -e EGDESK_BRIEF_AGENT=claude-code${portEnvClaude} -- ${JSON.stringify(nodePath)} ${JSON.stringify(mcpScriptPath)}`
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
            env: { EGDESK_BRIEF_AGENT: 'claude-code', ...(port ? { EGDESK_BRIDGE_PORT: String(port) } : {}) },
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
  readFile = p => readFileSync(p, 'utf8'),
} = {}) {
  const writeOut = text => stdout.write(`${text}\n`)
  const writeErr = text => stderr.write(`${text}\n`)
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

  const parsedPort = flags.port !== undefined ? Number(flags.port) : null
  if (flags.port !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
    writeErr(`Invalid --port: ${flags.port} (expected integer 1024..65535)`)
    return 1
  }

  if (command === 'setup') {
    const agent = typeof flags.agent === 'string' ? flags.agent.toLowerCase() : 'all'
    if (flags.install === true) {
      const outPath = typeof flags.out === 'string' && flags.out.trim() ? path.resolve(flags.out.trim()) : null
      const apply = flags.apply === true
      if (apply && !outPath) {
        writeErr('Safety guard: setup --install --apply requires an explicit --out <path> (never auto-mutates ~/.claude or ~/.gemini).')
        return 1
      }
      let existingText = null
      if (outPath && existsSync(outPath)) {
        try { existingText = readFile(outPath) } catch {}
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
      mkdirSync(path.dirname(outPath), { recursive: true })
      writeFileSync(outPath, plan.content, 'utf8')
      if (flags.json) {
        writeOut(JSON.stringify({ ok: true, dryRun: false, written: outPath, format: plan.format }, null, 2))
      } else {
        writeOut(`Wrote EG-Desk Visual Brief ${plan.format} config to ${outPath}`)
      }
      return 0
    }
    writeOut(buildSetupInstructions({ agent, port: parsedPort, includeSkill: flags.skill === true }))
    return 0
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

  let origin
  try {
    origin = resolveBriefBridgeOrigin({ port: parsedPort, env })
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
    const limit = flags.limit ? Number(flags.limit) : 10
    try {
      const res = await fetchJson(`${origin}/v1/brief/list?limit=${Number.isInteger(limit) && limit > 0 ? limit : 10}`, { fetchImpl })
      if (!res.ok) {
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
    const endpoint = id ? `/v1/brief/${encodeURIComponent(id)}` : '/v1/brief/latest'
    try {
      const res = await fetchJson(`${origin}${endpoint}`, { fetchImpl })
      if (!res.ok) {
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
    try {
      const res = await fetchJson(`${origin}/v1/brief/${encodeURIComponent(id)}`, { method: 'DELETE', fetchImpl })
      if (!res.ok) {
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
    let patch = {}
    if (typeof flags.file === 'string') {
      try { patch = JSON.parse(readFile(flags.file)) } catch (error) {
        writeErr(`Failed to read JSON file '${flags.file}': ${error.message}`)
        return 1
      }
    } else if (flags.stdin) {
      try { patch = JSON.parse(await readStreamText(stdin)) } catch (error) {
        writeErr(`Failed to parse JSON from stdin: ${error.message}`)
        return 1
      }
    } else if (typeof flags.markdown === 'string' || flags['md-stdin']) {
      try {
        patch.markdown = flags['md-stdin'] ? await readStreamText(stdin) : readFile(flags.markdown)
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
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
      try {
        rawPayload = JSON.parse(readFile(flags.file))
      } catch (error) {
        writeErr(`Failed to read JSON file '${flags.file}': ${error.message}`)
        return 1
      }
    } else if (flags.stdin) {
      try {
        const text = await readStreamText(stdin)
        rawPayload = JSON.parse(text)
      } catch (error) {
        writeErr(`Failed to parse JSON from stdin: ${error.message}`)
        return 1
      }
    } else if (typeof flags.markdown === 'string' || flags['md-stdin']) {
      let mdText = ''
      try {
        mdText = flags['md-stdin'] ? await readStreamText(stdin) : readFile(flags.markdown)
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
      rawPayload.source = { ...(typeof rawPayload.source === 'object' ? rawPayload.source : {}), agent: flags.source }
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
        writeErr(res.data?.error || `HTTP ${res.status}`)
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
  runBriefCli().then(code => { process.exitCode = code })
}
