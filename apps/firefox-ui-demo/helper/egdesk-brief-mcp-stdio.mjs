#!/usr/bin/env node
// Standalone NDJSON JSON-RPC 2.0 MCP stdio server for EG-Desk Visual Briefs
// and read-only resource-utilization posture (`egdesk_resource_utilization`).
//
// Register directly in Claude Code or Antigravity:
//   Claude Code:
//     claude mcp add egdesk-brief -- node /abs/path/to/apps/firefox-ui-demo/helper/egdesk-brief-mcp-stdio.mjs
//   Antigravity (~/.gemini/antigravity/mcp_config.json):
//     { "mcpServers": { "egdesk-brief": { "command": "node", "args": ["/abs/path/to/egdesk-brief-mcp-stdio.mjs"] } } }
//
// Environment:
//   EGDESK_BRIEF_PORT / EGDESK_BRIDGE_PORT : optional loopback port override (default 39218)
//   EGDESK_BRIEF_AGENT                     : default source agent badge (e.g. 'claude-code' or 'antigravity')
//
// Never writes diagnostics to stdout (protocol stream only).

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { attachStdioMcpBridge, MAX_LINE_BYTES } from './antigravity-card-mcp-stdio.mjs'
import { endStdioProcessGracefully, gracefulExitOn } from './egdesk-graceful-exit.mjs' // 임시 이름 (round 20261215 EXITFIX), flag default off
import { createBriefMcpServer, resolveBriefBridgeOrigin } from './egdesk-brief-mcp-core.mjs'
import { createLegacyToolRedactor, isLegacyToolRedactEnabled } from './egdesk-mcp-core.mjs'

export function startBriefStdioMcp({
  input = process.stdin,
  output = process.stdout,
  env = process.env,
  fetchImpl = fetch,
  baseUrl = null,
  port = null,
  maxLineBytes = MAX_LINE_BYTES,
} = {}) {
  const defaultAgent = env?.EGDESK_BRIEF_AGENT || 'external'
  const server = createBriefMcpServer({
    baseUrl,
    port,
    env,
    fetchImpl,
    defaultAgent,
  })
  // 임시 이름: EGDESK_LEGACY_TOOL_REDACT(기본 꺼짐). 꺼짐이면 forward 는 기존과 같다.
  const legacyRedactor = isLegacyToolRedactEnabled(env)
    ? createLegacyToolRedactor({ origin: resolveBriefBridgeOrigin({ baseUrl, port, env }), fetchImpl })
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
  const { bridge } = startBriefStdioMcp()
  const shutdown = () => {
    bridge.close()
    if (gracefulExitOn()) return endStdioProcessGracefully({ code: 0, label: 'egdesk-brief-mcp-stdio' }) // EGDESK_GRACEFUL_EXIT=on only: stdin stops holding the loop, natural exit
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
