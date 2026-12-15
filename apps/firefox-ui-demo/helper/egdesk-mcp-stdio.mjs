#!/usr/bin/env node
// Standalone NDJSON JSON-RPC 2.0 MCP stdio server (`egdesk`) exposing a single
// unified tool (`egdesk`) with hook-style initial guidance and server-enforced
// action ordering across Desk, Card, and Brief handlers.
//
// Environment:
//   EGDESK_BRIDGE_PORT / EGDESK_BRIEF_PORT : optional loopback port override (default 39218)
//   EGDESK_AGENT / EGDESK_BRIEF_AGENT      : default source agent badge (e.g. 'antigravity', 'claude-code')
//
// Never writes diagnostics to stdout (protocol stream only).

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { attachStdioMcpBridge, MAX_LINE_BYTES } from './antigravity-card-mcp-stdio.mjs'
import { endStdioProcessGracefully, gracefulExitOn } from './egdesk-graceful-exit.mjs' // 임시 이름 (round 20261215 EXITFIX), flag default off
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'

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
} = {}) {
  const defaultAgent = env?.EGDESK_AGENT || env?.EGDESK_BRIEF_AGENT || 'external'
  const server = createEgdeskMcpServer({
    baseUrl,
    port,
    env,
    fetchImpl,
    defaultAgent,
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
    forward: (message, opts) => server.handleMessage(message, opts),
  })
  return { server, bridge }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const { bridge } = startEgdeskStdioMcp()
  const shutdown = () => {
    bridge.close()
    if (gracefulExitOn()) return endStdioProcessGracefully({ code: 0, label: 'egdesk-mcp-stdio' }) // EGDESK_GRACEFUL_EXIT=on only: stdin stops holding the loop, natural exit
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
