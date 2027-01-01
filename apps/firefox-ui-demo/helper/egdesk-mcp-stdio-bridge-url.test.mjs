// `egdesk` MCP started from another program's settings (T3 Code): the bridge address may come from EGDESK_BRIDGE_URL, and the board check takes strictAlignment.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { startEgdeskStdioMcp } from './egdesk-mcp-stdio.mjs'

const SCRIPT = fileURLToPath(new URL('./egdesk-mcp-stdio.mjs', import.meta.url))

/** Start the server in this process with a fetch that only writes down what it was asked. */
async function started(t, { answerAfterMs = 0, ...options }) {
  const asked = []
  const { server, bridge } = startEgdeskStdioMcp({
    input: new PassThrough(), output: new PassThrough(), ...options,
    fetchImpl: async (url, init = {}) => {
      asked.push({ origin: new URL(url).origin, path: new URL(url).pathname, body: init.body ? JSON.parse(init.body) : null })
      if (answerAfterMs) await new Promise((resolve, reject) => { setTimeout(resolve, answerAfterMs); init.signal?.addEventListener('abort', () => reject(init.signal.reason)) })
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  t.after(() => bridge.close())
  let id = 0
  const call = async args => {
    const { result } = await server.handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: 'egdesk', arguments: args } })
    return JSON.parse(result.content[0].text)
  }
  const { sessionToken } = await call({})
  return { asked, run: (action, args) => call({ action, args, sessionToken }) }
}

test('EGDESK_BRIDGE_URL names the bridge for the first guidance and for every action, and an address given in code wins over it', async t => {
  const url = 'http://127.0.0.1:41236'
  for (const [options, origin] of [
    [{ env: { EGDESK_BRIDGE_URL: url } }, url],
    [{ env: { EGDESK_BRIDGE_URL: ` ${url}/ ` } }, url],
    [{ env: { EGDESK_BRIDGE_URL: url, EGDESK_BRIDGE_PORT: '41237' } }, url],
    [{ env: { EGDESK_BRIDGE_URL: '', EGDESK_BRIDGE_PORT: '41237' } }, 'http://127.0.0.1:41237'],
    [{ env: { EGDESK_BRIDGE_PORT: '41237' } }, 'http://127.0.0.1:41237'],
    [{ env: { EGDESK_BRIDGE_URL: url }, port: 41238 }, 'http://127.0.0.1:41238'],
    [{ env: { EGDESK_BRIDGE_URL: url }, baseUrl: 'http://127.0.0.1:41239' }, 'http://127.0.0.1:41239'],
  ]) {
    const { asked, run } = await started(t, options)
    await run('desk_inspect', {})
    assert.ok(asked.length > 1)
    assert.deepEqual([...new Set(asked.map(item => item.origin))], [origin], JSON.stringify(options))
  }
})

test('an address outside this computer stops the server before it says or asks anything, and the reason hides the password', () => {
  for (const url of ['http://169.254.169.254/latest/meta-data', 'http://example.test:39218', 'https://127.0.0.1:41236', 'http://127.0.0.1:41236/v1', 'http://user:pw@127.0.0.1:41236']) {
    assert.throws(() => startEgdeskStdioMcp({ input: new PassThrough(), output: new PassThrough(), env: { EGDESK_BRIDGE_URL: url } }), TypeError, url)
  }
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], { env: { EGDESK_BRIDGE_URL: 'http://user:plain-word@127.0.0.1:41236' }, input: '', encoding: 'utf8', timeout: 10_000 })
  assert.deepEqual([status, stdout], [2, ''])
  assert.match(stderr, /^\[egdesk-mcp-stdio\] EGDESK_BRIDGE_URL .*loopback.*\n$/)
  assert.equal(stderr.includes('plain-word'), false)
})

test('desk_audit_visual passes strictAlignment on to the bridge and refuses anything but true or false', async t => {
  const { asked, run } = await started(t, { env: { EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236' } })
  const before = asked.length
  const refused = await run('desk_audit_visual', { strictAlignment: 'yes' })
  assert.equal(refused.error.code, 'INVALID_ARGS')
  assert.equal(asked.length, before)
  await run('desk_audit_visual', { cardIds: ['a', 'b'], strictAlignment: true, runDecisionAudit: false })
  assert.deepEqual(asked.at(-1), { origin: 'http://127.0.0.1:41236', path: '/v1/desk/visual-audit', body: { cardIds: ['a', 'b'], strictAlignment: true, runDecisionAudit: false } })
})

test('desk_audit_visual waits for the board and then the decision model, so a slow model does not lose the overlap and clipping result', async t => {
  const { run } = await started(t, { env: { EGDESK_BRIDGE_URL: 'http://127.0.0.1:41236' }, timeoutMs: 40, answerAfterMs: 160 })
  assert.equal((await run('desk_inspect', {})).error, 'Bridge request timed out')
  assert.equal((await run('desk_audit_visual', { cardIds: ['a'] })).ok, true)
})
