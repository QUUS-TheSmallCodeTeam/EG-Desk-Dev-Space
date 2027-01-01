import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { routingDigest } from './routing-events.mjs'

const PART_EVENTS = new Set(['SessionStart', 'UserPromptSubmit', 'SubagentStart'])
const PART_LIMIT = 9700
const WAIT_MS = 8800
const ARRIVAL_GRACE_MS = 700

function send(socketPath, text) {
  return new Promise(resolve => {
    const socket = net.createConnection(socketPath)
    socket.once('connect', () => socket.end(text))
    socket.setTimeout(150, () => socket.destroy())
    socket.once('error', () => socket.destroy())
    socket.once('close', resolve)
  })
}

/** The companion receives an optional packet from this invocation. Only its
 * socket address is stored briefly. It never indexes or selects pages. */
export function contextPacket(context, event, raw) {
  const { store, delivery, channel, started } = context
  if (channel !== 'claude' || !delivery.recording || !PART_EVENTS.has(event) || process.platform === 'win32') return null
  const key = '#context-packet:' + delivery.agentKey
  const slot = event + ':' + routingDigest(raw)
  const state = update => store.routingState(delivery.sessionId, key, channel, slot, update)
  const waiting = () => {
    const request = state()
    return request?.socket && request.at >= started - ARRIVAL_GRACE_MS ? request.socket : ''
  }
  let recipient
  return {
    get room() {
      recipient = waiting()
      return recipient ? PART_LIMIT : 0
    },
    async finish(text = '') {
      const socket = waiting()
      state({ at: started, done: true, sent: !!socket })
      if (socket) await send(socket, socket === recipient ? text : '')
    },
    async receive() {
      const folder = fs.mkdtempSync(path.join(context.env.TMPDIR || os.tmpdir(), 'wk-'))
      const socketPath = path.join(folder, 'c')
      const server = net.createServer()
      let connection
      try {
        if (Buffer.byteLength(socketPath) > 100) return ''
        const message = new Promise(resolve => server.once('connection', socket => {
          connection = socket
          socket.setEncoding('utf8')
          let text = ''
          socket.on('data', part => { text += part; if (text.length > PART_LIMIT) socket.destroy() })
          socket.once('close', () => resolve(text.length <= PART_LIMIT ? text : ''))
          socket.once('error', () => socket.destroy())
        }))
        server.listen(socketPath)
        await once(server, 'listening')
        const previous = state()
        if (previous?.done && previous.at >= started - ARRIVAL_GRACE_MS) return ''
        state({ at: started, socket: socketPath })
        const monitor = new AbortController()
        const untilDone = async () => {
          while (Date.now() - started < WAIT_MS) {
            const current = state()
            if (current?.done && !current.sent) return ''
            await delay(25, undefined, { signal: monitor.signal })
          }
          return ''
        }
        try { return await Promise.race([message, untilDone()]) }
        finally { monitor.abort() }
      } finally {
        connection?.destroy()
        server.close()
        if (state()?.socket === socketPath) state(null)
        fs.rmSync(folder, { recursive: true, force: true })
      }
    },
  }
}

// Existing Codex declarations may still use the default token window.
// Generated declarations carry an explicit per-event budget.
export function contextLimit(context, phase, standard) {
  const { env, channel, room } = context
  if (room?.[phase] !== undefined) return room[phase]
  if (channel === 'claude') return { start: 9400, prompt: 9400, worker: 9400, action: 6200 }[phase] ?? standard
  if (channel === 'antigravity') return { start: 8600, prompt: 9400, worker: 8600, action: 6000 }[phase] ?? standard
  if (env.EGDESK_DEV_WIKI_CODEX_CONTEXT === 'expanded') return { start: 9400, prompt: 9400, worker: 9400, action: 6200 }[phase] ?? standard
  return standard
}
