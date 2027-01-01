import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { readPrivateTeamFile } from './team-connection.mjs'

const exec = promisify(execFile)
const denied = 'runtime_mode_escalation_denied'

function runtimeDenied(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return false }
  }
  return value?.code === denied || value?.error?.code === denied || value?.data?.code === denied
}

function runtimeOrigin(base) {
  const file = path.join(base, 'userdata', 'server-runtime.json')
  const { origin } = JSON.parse(readPrivateTeamFile(file, 64 * 1024).toString())
  const url = new URL(origin)
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('이 맥의 T3 Code 연결을 확인해 주세요')
  }
  return new URL('/mcp', url)
}

// Credentials are issued by the installed T3 CLI for this one local session.
// They never go in command arguments, files, wiki data, or notice output.
export function createT3Delivery(env, { signal } = {}) {
  const base = path.resolve(env.T3CODE_HOME || path.join(env.HOME, '.t3'))
  const cli = env.T3CODE_CLI_PATH || path.join(base, 'bin', 't3')
  const run = (args, cancellation = signal) => exec(cli, [...args, '--base-dir', base], {
    env, signal: cancellation, timeout: 6500, maxBuffer: 65536,
  })

  let providerAllowed = true
  return async function deliver(threadId, clientRequestId, message) {
    let credential, authorization, url, sessionId
    let protocolVersion = '2025-06-18'
    try {
      url = runtimeOrigin(base)
      if (providerAllowed && env.T3_ACP_MCP_ENDPOINT === url.href && /^Bearer \S+$/.test(env.T3_ACP_MCP_AUTHORIZATION ?? '')) {
        // Reuse T3's already authorized provider connection when it was supplied to this process.
        authorization = env.T3_ACP_MCP_AUTHORIZATION
      } else {
        const { stdout } = await run(['auth', 'session', 'issue', '--scope', 'orchestration:read',
          '--scope', 'orchestration:operate', '--subject', 'mcp-client', '--ttl', '2m', '--label', 'EG-Desk 위키 알림', '--json'])
        credential = JSON.parse(stdout)
        if (typeof credential.token !== 'string' || typeof credential.sessionId !== 'string') return 'retry'
        authorization = 'Bearer ' + credential.token
      }
      let number = 0
      async function rpc(method, params) {
        const notification = method.startsWith('notifications/')
        const id = notification ? undefined : ++number
        const response = await fetch(url, {
          method: 'POST', redirect: 'error',
          signal: AbortSignal.any([AbortSignal.timeout(4500), ...(signal ? [signal] : [])]),
          headers: {
            authorization, accept: 'application/json, text/event-stream',
            'content-type': 'application/json', 'mcp-protocol-version': protocolVersion,
            ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        })
        if (!response.ok) {
          if (!credential && [401, 403].includes(response.status)) providerAllowed = false
          throw new Error('T3 Code의 알림 요청을 확인하지 못했어요')
        }
        sessionId = response.headers.get('mcp-session-id') ?? sessionId
        if (notification) { await response.body?.cancel(); return null }
        const data = await response.text()
        const lines = response.headers.get('content-type')?.includes('text/event-stream')
          ? data.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim())
          : [data]
        for (const line of lines) {
          const reply = JSON.parse(line)
          if (reply.id !== id) continue
          if (reply.error) throw new Error(runtimeDenied(reply.error) ? denied : 'T3 Code의 알림 요청을 확인하지 못했어요')
          return reply.result
        }
        throw new Error('T3 Code가 알림 요청에 답하지 않았어요')
      }
      const initialization = await rpc('initialize', { protocolVersion, capabilities: {},
        clientInfo: { name: 'egdesk-wiki-notices', version: '1.0.0' } })
      protocolVersion = initialization.protocolVersion
      await rpc('notifications/initialized', {})
      const call = (name, args) => rpc('tools/call', { name, arguments: args })
      const inspected = await call('t3_thread_read', { threadId, limit: 1, maxCharsPerItem: 1, runLimit: 1 })
      const thread = inspected?.structuredContent?.thread
      if (!thread || thread.threadId !== threadId) return 'retry'
      if (thread.archived || thread.settled || thread.readOnly || thread.delegatedFrom ||
          thread.relationshipToParent === 'subagent') return 'closed'
      if (thread.snoozed || thread.pendingRequestCount !== 0) return 'retry'
      const response = await call('t3_thread_send', { threadId, clientRequestId, mode: 'queue', message })
      if (!response?.isError && response?.structuredContent?.threadId === threadId &&
          ['started', 'queued'].includes(response.structuredContent.delivery)) return 'accepted'
      if (runtimeDenied(response?.structuredContent) ||
          (Array.isArray(response?.content) && response.content.some(item => item.type === 'text' && runtimeDenied(item.text)))) return denied
      return 'retry'
    } catch (error) { return error.message === denied ? denied : 'retry' }
    finally {
      if (sessionId && authorization) {
        await fetch(url, { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(1000),
          headers: { authorization, 'mcp-session-id': sessionId,
            'mcp-protocol-version': protocolVersion } }).then(response => response.body?.cancel()).catch(() => {})
      }
      if (credential?.sessionId) await run(['auth', 'session', 'revoke', credential.sessionId], AbortSignal.timeout(6500)).catch(() => {})
    }
  }
}
