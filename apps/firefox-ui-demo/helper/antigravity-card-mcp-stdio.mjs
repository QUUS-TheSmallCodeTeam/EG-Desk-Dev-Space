// Minimal stdio JSON-RPC 2.0 MCP transport shim for ACP `McpServerStdio`.
//
// Reads NDJSON JSON-RPC 2.0 lines from `stdin`, forwards each message to the
// local loopback EG-Desk card MCP HTTP server (`127.0.0.1` only), and writes
// JSON-RPC 2.0 responses back to `stdout`. Never writes diagnostics to stdout
// and never accepts non-loopback target URLs.
import readline from 'node:readline'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const HEADER_NAME = 'X-EGDesk-Mcp-Nonce'
const MAX_LINE_BYTES = 256 * 1024

export function isLoopbackMcpUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && parsed.pathname === '/mcp' && Boolean(parsed.port)
  } catch {
    return false
  }
}

/**
 * Attaches a newline-delimited JSON-RPC 2.0 MCP stdio bridge to arbitrary
 * readable/writable streams (also used directly in stub tests without spawn).
 */
export function attachStdioMcpBridge({
  input,
  output,
  forward,
  maxLineBytes = MAX_LINE_BYTES,
} = {}) {
  if (!input || !output || typeof forward !== 'function') {
    throw new TypeError('attachStdioMcpBridge requires input, output, and forward')
  }
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  let chain = Promise.resolve()
  const writeLine = obj => {
    if (obj === null || obj === undefined) return
    if (!output.writableEnded && !output.destroyed) {
      output.write(`${JSON.stringify(obj)}\n`)
    }
  }

  rl.on('line', rawLine => {
    const line = rawLine.trim()
    if (!line) return
    chain = chain.then(async () => {
      if (Buffer.byteLength(line, 'utf8') > maxLineBytes) {
        writeLine({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds maximum size' } })
        return
      }
      let message
      try { message = JSON.parse(line) } catch {
        writeLine({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        return
      }
      try {
        const reply = await forward(message)
        if (reply !== null && reply !== undefined) writeLine(reply)
      } catch (error) {
        if (message && Object.hasOwn(message, 'id') && message.id !== undefined) {
          writeLine({
            jsonrpc: '2.0',
            id: message.id,
            error: { code: -32603, message: typeof error?.message === 'string' ? error.message.slice(0, 300) : 'MCP bridge error' },
          })
        }
      }
    })
  })

  return {
    close() { rl.close() },
    drained: () => chain,
  }
}

async function runCli() {
  const url = process.env.EGDESK_CARD_MCP_URL || ''
  const nonce = process.env.EGDESK_CARD_MCP_NONCE || ''
  if (!isLoopbackMcpUrl(url) || !nonce) {
    process.stderr.write('EG-Desk card MCP stdio bridge requires loopback EGDESK_CARD_MCP_URL and EGDESK_CARD_MCP_NONCE\n')
    process.exit(2)
  }
  const bridge = attachStdioMcpBridge({
    input: process.stdin,
    output: process.stdout,
    async forward(message) {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [HEADER_NAME]: nonce,
        },
        body: JSON.stringify(message),
      })
      if (response.status === 202) return null
      const text = await response.text()
      if (!response.ok) {
        try {
          const parsed = JSON.parse(text)
          if (parsed && parsed.jsonrpc === '2.0') return parsed
        } catch {}
        throw new Error(`EG-Desk card MCP server returned HTTP ${response.status}`)
      }
      return text ? JSON.parse(text) : null
    },
  })
  process.stdin.on('end', () => {
    void bridge.drained().finally(() => process.exit(0))
  })
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null
if (invokedPath && import.meta.url === invokedPath) {
  void runCli()
}
