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
import { maskSecrets } from './egdesk-secret-mask.mjs'

const MAX_JSON_DEPTH = 32
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

const safeRpcId = value =>
  (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : null

function isLoopbackDeskEnvOrigin(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:') return false
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) return false
    if (parsed.username || parsed.password) return false
    const port = Number(parsed.port)
    return Number.isInteger(port) && port >= 1024 && port <= 65535 && parsed.pathname === '/' && !parsed.search && !parsed.hash
  } catch {
    return false
  }
}

function resolveEnvBridgeUrl({ baseUrl, env }) {
  if (typeof baseUrl === 'string' && baseUrl.trim()) return baseUrl
  const raw = env && typeof env === 'object' && Object.hasOwn(env, 'EGDESK_BRIDGE_URL') ? env.EGDESK_BRIDGE_URL : null
  if (typeof raw !== 'string' || !raw.trim()) return baseUrl
  const normalized = `${raw.trim().replace(/\/+$/, '')}/`
  if (!isLoopbackDeskEnvOrigin(normalized)) {
    throw new TypeError(`EGDESK_BRIDGE_URL must be loopback http://127.0.0.1:<port> (got ${maskSecrets(raw.slice(0, 80))})`)
  }
  return normalized.slice(0, -1)
}

function sanitizeIncomingMessage(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) return { ok: false, value: null }
  if (value === null || typeof value !== 'object') return { ok: true, value }
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) {
      const child = sanitizeIncomingMessage(value[i], depth + 1)
      if (!child.ok) return child
      out[i] = child.value
    }
    return { ok: true, value: out }
  }
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    const child = sanitizeIncomingMessage(value[key], depth + 1)
    if (!child.ok) return child
    out[key] = child.value
  }
  return { ok: true, value: out }
}

const EMBEDDED_TOKEN_RE = /(?<![A-Za-z0-9])(?:ya29\.[A-Za-z0-9._-]{16,}|AIza[0-9A-Za-z_-]{20,}|(?:sk|pk|rk)-[A-Za-z0-9_-]{16,})/g
const scrubErrorText = raw => (typeof raw === 'string' ? maskSecrets(raw).replace(EMBEDDED_TOKEN_RE, '[token]').toWellFormed() : '')

function scrubJsonStrings(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) return value
  if (typeof value === 'string') return scrubErrorText(value)
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => scrubJsonStrings(item, depth + 1))
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    out[key] = scrubJsonStrings(value[key], depth + 1)
  }
  return out
}

function sanitizeErrorReply(reply) {
  if (!reply || typeof reply !== 'object') return reply
  if (reply.error && typeof reply.error === 'object') {
    return {
      ...reply,
      error: {
        ...reply.error,
        ...(typeof reply.error.message === 'string' ? { message: scrubErrorText(reply.error.message) } : {}),
      },
    }
  }
  if (reply.result?.isError === true && Array.isArray(reply.result.content)) {
    return {
      ...reply,
      result: {
        ...reply.result,
        content: reply.result.content.map(item => {
          if (!item || typeof item !== 'object' || typeof item.text !== 'string') return item
          try {
            const parsed = JSON.parse(item.text)
            const scrubbed = scrubJsonStrings(parsed)
            const pretty = item.text.startsWith('{\n') || item.text.startsWith('[\n')
            return { ...item, text: pretty ? JSON.stringify(scrubbed, null, 2) : JSON.stringify(scrubbed) }
          } catch {
            return { ...item, text: scrubErrorText(item.text) }
          }
        }),
      },
    }
  }
  return reply
}

export function startDeskStdioMcp(options = {}) {
  const {
    input = process.stdin,
    output = process.stdout,
    env = process.env,
    fetchImpl = fetch,
    baseUrl = null,
    port = null,
    maxLineBytes = MAX_LINE_BYTES,
  } = options && typeof options === 'object' ? options : {}
  const effectiveBaseUrl = resolveEnvBridgeUrl({ baseUrl, env })
  const server = createDeskMcpServer({
    baseUrl: effectiveBaseUrl,
    port,
    env,
    fetchImpl,
  })
  // 임시 이름: EGDESK_LEGACY_TOOL_REDACT(기본 꺼짐). 꺼짐이면 forward 는 기존과 같다.
  const legacyRedactor = isLegacyToolRedactEnabled(env)
    ? createLegacyToolRedactor({ origin: server.baseUrl, fetchImpl })
    : null
  const forward = async (message, opts) => {
    const clean = sanitizeIncomingMessage(message)
    if (!clean.ok) {
      return { jsonrpc: '2.0', id: safeRpcId(message?.id), error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request: nesting depth limit exceeded' } }
    }
    const rawReply = await server.handleMessage(clean.value, opts)
    const reply = legacyRedactor ? await legacyRedactor.redactReply(clean.value, rawReply, opts) : rawReply
    return sanitizeErrorReply(reply)
  }
  const rawBridge = attachStdioMcpBridge({
    input,
    output,
    maxLineBytes,
    abortOnEof: false,
    forward,
  })
  const bridge = {
    ...rawBridge,
    close() {
      rawBridge.close()
      if (input === process.stdin) {
        try { input.pause?.() } catch {}
        try { input.unref?.() } catch {}
      }
    },
  }
  return { server, bridge }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  let bridge = null
  try {
    bridge = startDeskStdioMcp().bridge
  } catch (error) {
    process.stderr.write(`[egdesk-desk-mcp-stdio] ${scrubErrorText(String(error?.message || 'Invalid configuration')).slice(0, 200)}\n`)
    process.exitCode = 2
  }
  const shutdown = () => {
    bridge.close()
    if (gracefulExitOn()) return endStdioProcessGracefully({ code: 0, label: 'egdesk-desk-mcp-stdio' }) // EGDESK_GRACEFUL_EXIT=on only: stdin stops holding the loop, natural exit
    process.exit(0)
  }
  if (bridge) {
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
  }
}
