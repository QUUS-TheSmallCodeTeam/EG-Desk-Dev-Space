// Executable used only in temporary test homes. No model, login, or turn
// handler is started. The server returns static replies on its loopback port.
export function fakeCodexProgram({ signedIn = false, recordPid = false } = {}) {
  const account = signedIn ? { type: 'chatgpt', email: 'fixture@example.invalid', planType: 'plus' } : null
  const replies = {
    initialize: { userAgent: 'fake/9.9.9' },
    getAuthStatus: { authMethod: signedIn ? 'chatgpt' : null },
    'account/read': { account, requiresOpenaiAuth: true },
    'model/list': { data: [], nextCursor: null },
    'config/read': { config: {}, layers: [] },
  }
  return `#!${process.execPath}
const { appendFileSync } = require('node:fs'), { createServer } = require('node:http'), { createHash } = require('node:crypto')
if (process.argv.includes('--version')) { console.log('codex-cli 9.9.9-fake'); process.exit(0) }
if (process.argv[2] !== 'app-server' || !process.argv.includes('--listen')) process.exit(1)
const origin = new URL(process.argv[process.argv.indexOf('--listen') + 1])
if (origin.protocol !== 'ws:' || origin.hostname !== '127.0.0.1' || Number(origin.port) < 1024) process.exit(1)
let terms = 0; process.on('SIGTERM', () => { if (++terms === (Number(process.env.EGDESK_TEST_TERMS) || 1)) process.exit(0) })
const answer = ${JSON.stringify(replies)}
const server = createServer().on('upgrade', (request, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\\r\\n\\r\\n')
  let left = Buffer.alloc(0)
  socket.on('error', () => {}).on('data', chunk => {
    left = Buffer.concat([left, chunk])
    for (;;) {
      if (left.length < 6) return
      let size = left[1] & 127, at = 2
      if (size === 127 || !(left[1] & 128)) return socket.destroy()
      if (size === 126) { size = left.readUInt16BE(2); at = 4 }
      if (left.length < at + 4 + size) return
      const mask = left.subarray(at, at + 4), text = Buffer.from(left.subarray(at + 4, at + 4 + size).map((byte, i) => byte ^ mask[i % 4])).toString()
      const op = left[0] & 15; left = left.subarray(at + 4 + size)
      if (op === 8) return socket.end()
      if (op !== 1) continue
      const message = JSON.parse(text); if (message.id === undefined) continue
      const reply = Object.hasOwn(answer, message.method)
        ? { result: answer[message.method] } : { error: { code: -32601, message: 'Read-only test engine' } }
      const body = Buffer.from(JSON.stringify({ id: message.id, ...reply }))
      socket.write(Buffer.concat([body.length < 126 ? Buffer.from([129, body.length]) : Buffer.from([129, 126, body.length >> 8, body.length & 255]), body]))
    }
  })
})
server.listen(Number(origin.port), '127.0.0.1', () => {
  if (${recordPid}) appendFileSync(process.env.EGDESK_DATA_DIR + '/engines', process.pid + '\\n')
})
`
}
