#!/usr/bin/env node
// Standalone NDJSON JSON-RPC 2.0 MCP stdio server (`egdesk-desk`)
// exposing the 6 native Desk Canvas Choreography tools:
//   desk_inspect, desk_arrange, desk_connect, desk_annotate, desk_choreograph, desk_resource_posture
//
// Never writes diagnostics to stdout (protocol stream only).

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { attachStdioMcpBridge, MAX_LINE_BYTES } from './antigravity-card-mcp-stdio.mjs'
import { endStdioProcessGracefully, gracefulExitOn } from './egdesk-graceful-exit.mjs' // 임시 이름 (round 20261215 EXITFIX), flag default off
import { createDeskMcpServer } from './egdesk-desk-mcp-core.mjs'
import { createLegacyToolRedactor, isLegacyToolRedactEnabled } from './egdesk-mcp-core.mjs'

export function startDeskStdioMcp({
  input = process.stdin,
  output = process.stdout,
  env = process.env,
  fetchImpl = fetch,
  baseUrl = null,
  port = null,
  maxLineBytes = MAX_LINE_BYTES,
} = {}) {
  const server = createDeskMcpServer({
    baseUrl,
    port,
    env,
    fetchImpl,
  })
  // 임시 이름: EGDESK_LEGACY_TOOL_REDACT(기본 꺼짐). 꺼짐이면 forward 는 기존과 같다.
  const legacyRedactor = isLegacyToolRedactEnabled(env)
    ? createLegacyToolRedactor({ origin: server.baseUrl, fetchImpl })
    : null
  const bridge = attachStdioMcpBridge({
    input,
    output,
    maxLineBytes,
    abortOnEof: false,
    forward: legacyRedactor
      ? async (message, opts) => legacyRedactor.redactReply(message, await server.handleMessage(message, opts), opts)
      : (message, opts) => server.handleMessage(message, opts),
  })
  return { server, bridge }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const { bridge } = startDeskStdioMcp()
  const shutdown = () => {
    bridge.close()
    if (gracefulExitOn()) return endStdioProcessGracefully({ code: 0, label: 'egdesk-desk-mcp-stdio' }) // EGDESK_GRACEFUL_EXIT=on only: stdin stops holding the loop, natural exit
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
