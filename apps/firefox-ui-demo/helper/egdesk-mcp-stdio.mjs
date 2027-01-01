#!/usr/bin/env node
// Standalone NDJSON JSON-RPC 2.0 MCP stdio server (`egdesk`) exposing a single
// unified tool (`egdesk`) with hook-style initial guidance and server-enforced
// action ordering across Desk, Card, and Brief handlers.
//
// Environment:
//   EGDESK_BRIDGE_URL                      : optional loopback bridge address, http://127.0.0.1:<port> (wins over the port)
//   EGDESK_BRIDGE_PORT / EGDESK_BRIEF_PORT : optional loopback port override (default 39218)
//   EGDESK_AGENT / EGDESK_BRIEF_AGENT      : default source agent badge (e.g. 'antigravity', 'claude-code')
//   EGDESK_PROJECT_DESK                    : bind the dedicated T3 desk to a prepared local profile
//
// Never writes diagnostics to stdout (protocol stream only).

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { attachStdioMcpBridge, MAX_LINE_BYTES } from './antigravity-card-mcp-stdio.mjs'
import { endStdioProcessGracefully, gracefulExitOn } from './egdesk-graceful-exit.mjs' // 임시 이름 (round 20261215 EXITFIX), flag default off
import { isLoopbackOrigin } from './egdesk-brief-mcp-core.mjs'
import { parsePortEnv } from './egdesk-bridge-ports.mjs'
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'

/** EGDESK_BRIDGE_URL, as the other EG-Desk MCP servers read it. The refusal does not repeat the address: it may hold a password. */
function envBridgeUrl(env) {
  const url = env?.EGDESK_BRIDGE_URL?.trim().replace(/\/+$/, '')
  if (!url) return null
  if (!isLoopbackOrigin(`${url}/`)) throw new TypeError('EGDESK_BRIDGE_URL must be a loopback address, http://127.0.0.1:<port>')
  return url
}

export function startEgdeskStdioMcp({ // 임시 이름
  input = process.stdin,
  output = process.stdout,
  env = process.env,
  fetchImpl = fetch,
  baseUrl = null,
  port = null,
  maxLineBytes = MAX_LINE_BYTES,
  maxResponseBytes = undefined,
  timeoutMs = undefined,
  cardServer = null,
  cardReader = null,
  beforeMessage = () => {},
  getServerCode = null,
} = {}) {
  const defaultAgent = env?.EGDESK_AGENT || env?.EGDESK_BRIEF_AGENT || 'external'
  const address = baseUrl ?? (port === null ? envBridgeUrl(env) : null)
  // A typo in an isolated desk must never select the person's default desk.
  // Older installers use port 1 to check initialize/tools/list without a bridge.
  const key = env?.EGDESK_BRIEF_PORT ? 'EGDESK_BRIEF_PORT' : 'EGDESK_BRIDGE_PORT'
  const badPort = !address && (port !== null
    ? !Number.isInteger(port) || port < 1024 || port > 65535
    : env?.[key] !== undefined && env[key] !== '' && parsePortEnv(key, null, env, () => {}) === null)
  const projectProbe = Object.hasOwn(env ?? {}, 'EGDESK_PROJECT_DESK') ? async origin => {
    const { probeProjectDesk } = await import('../scripts/run-egdesk-project.mjs')
    return probeProjectDesk(env, origin)
  } : null
  const server = createEgdeskMcpServer({
    baseUrl: address,
    invalidBridgePort: badPort,
    port,
    env,
    fetchImpl,
    defaultAgent,
    projectProbe,
    getServerCode,
    ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(cardServer ? { cardServer } : {}),
    ...(cardReader ? { cardReader } : {}),
  })
  const bridge = attachStdioMcpBridge({
    input,
    output,
    maxLineBytes,
    abortOnEof: false,
    forward: (message, opts) => {
      if (!badPort && (message?.method === 'initialize' || message?.method === 'tools/call')) beforeMessage()
      return server.handleMessage(message, opts)
    },
  })
  return { server, bridge }
}

/** The whole process: serve on standard input and output until the input ends or a stop signal comes. Also run by `egdesk-dev-wiki desk` (the dev-wiki plugin). */
export function runEgdeskStdioMcp(options) {
  let bridge = null
  try {
    const desk = startEgdeskStdioMcp(options)
    bridge = desk.bridge
    process.once('exit', desk.server.dispose)
  } catch (error) {
    process.stderr.write(`[egdesk-mcp-stdio] ${error.message}\n`)
    process.exitCode = 2
  }
  const shutdown = () => {
    bridge.close()
    if (gracefulExitOn()) return endStdioProcessGracefully({ code: 0, label: 'egdesk-mcp-stdio' }) // EGDESK_GRACEFUL_EXIT=on only: stdin stops holding the loop, natural exit
    process.exit(0)
  }
  if (bridge) {
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) runEgdeskStdioMcp()
