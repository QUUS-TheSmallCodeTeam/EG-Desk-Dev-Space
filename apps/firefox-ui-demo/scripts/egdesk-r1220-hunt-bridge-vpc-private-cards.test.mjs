import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const FORBIDDEN_PORTS = new Set([2828, 39218, 39219, 39228, 39229])

function tmpBase() {
  const candidate = process.env.TMPDIR || os.tmpdir()
  return fs.realpathSync.native(candidate)
}

async function freePort(exclude = new Set()) {
  for (let i = 0; i < 25; i += 1) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer()
      srv.unref()
      srv.on('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const p = typeof addr === 'object' && addr ? addr.port : 0
        srv.close(err => (err ? reject(err) : resolve(p)))
      })
    })
    if (port >= 1024 && port <= 65535 && !FORBIDDEN_PORTS.has(port) && !exclude.has(port)) {
      return port
    }
  }
  throw new Error('Could not reserve free loopback port')
}

test('VPC deskInspector strips privateBrowsing, userExcluded, authRole, role=auth, codexRole=auth, and auth-opaque lastObservedUrl cards', async t => {
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-vpc-priv-'))
  const dataDir = path.join(tmpDir, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })

  const bridgePort = await freePort()
  const appPort = await freePort(new Set([bridgePort]))
  const baseUrl = `http://127.0.0.1:${bridgePort}`
  const env = {
    ...process.env,
    EGDESK_BRIDGE_PORT: String(bridgePort),
    EGDESK_APP_SERVER_PORT: String(appPort),
    EGDESK_DATA_DIR: dataDir,
    EGDESK_SCREEN_MAP: 'on',
    EGDESK_VPC: 'on',
    EGDESK_ENGINE_ANTIGRAVITY: 'off',
    EGDESK_CODEX_BIN: '/nonexistent/codex-disabled',
    EGDESK_CLAUDE_BIN: '/nonexistent/claude-disabled',
  }
  delete env.EGDESK_FIREFOX_PROFILE
  delete env.GEMINI_API_KEY
  delete env.OPENAI_API_KEY

  const child = spawn(process.execPath, ['helper/codex-bridge-server.mjs'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })

  t.after(async () => {
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      if (child.exitCode !== null) return resolve()
      child.once('exit', resolve)
      setTimeout(resolve, 3000).unref()
    })
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const reqJson = async (method, route, body) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    return { status: res.status, text, json }
  }

  let ready = false
  for (let i = 0; i < 80; i += 1) {
    try {
      const h = await reqJson('GET', '/health')
      if (h.status === 200 && h.json?.ok === true) { ready = true; break }
    } catch {}
    await new Promise(r => setTimeout(r, 100))
  }
  assert.equal(ready, true, `Isolated bridge failed to start: ${stderr}`)

  const createVpc = await reqJson('POST', '/v1/vpc/sessions', {
    vpcId: 'vpc:r1220-priv',
    label: 'R1220 Privacy Check',
    agentProfileId: 'r1220-agent',
    computeAccount: 'local:r1220',
    lease: { allowTools: ['desk_inspect'], allowPaths: [], allowBoardIds: ['board-public'] },
  })
  assert.equal(createVpc.status, 201)

  const saveDesk = await reqJson('PUT', '/v1/desk/current', {
    parentGeneration: null,
    reason: 'explicit',
    state: {
      agenda: { id: 'board-public', title: 'Public Board' },
      cards: [
        { id: 'c-safe', type: 'browser', title: 'PUBLIC_SAFE_DOC', runtimeState: { uri: 'https://docs.example.com/' } },
        { id: 'c-priv', type: 'browser', title: 'LEAK_PRIVATE_BROWSING', privateBrowsing: true, runtimeState: { uri: 'https://docs.example.com/p' } },
        { id: 'c-oa-priv', type: 'browser', title: 'LEAK_OA_PRIVATE', browserIdentity: { originAttributes: { privateBrowsingId: 1 } }, runtimeState: { uri: 'https://docs.example.com/oa' } },
        { id: 'c-auth-role', type: 'browser', title: 'LEAK_AUTH_ROLE', authRole: true, runtimeState: { uri: 'https://docs.example.com/a' } },
        { id: 'c-user-excl', type: 'browser', title: 'LEAK_USER_EXCLUDED', userExcluded: true, runtimeState: { uri: 'https://docs.example.com/u' } },
        { id: 'c-role-auth', type: 'browser', title: 'LEAK_ROLE_AUTH', role: 'auth', runtimeState: { uri: 'https://docs.example.com/r' } },
        { id: 'c-codex-role-auth', type: 'browser', title: 'LEAK_CODEX_ROLE_AUTH', codexRole: 'auth', runtimeState: { uri: 'https://docs.example.com/cr' } },
        { id: 'c-last-obs', type: 'browser', title: 'LEAK_LAST_OBS_URL', lastObservedUrl: 'https://auth.openai.com/authorize', runtimeState: { uri: 'https://docs.example.com/o' } },
        { id: 'c-nested-priv', type: 'browser', title: 'LEAK_NESTED_PRIV', runtimeState: { privateBrowsing: true, uri: 'https://docs.example.com/np' } },
      ],
    },
  })
  assert.equal(saveDesk.status, 201)

  const inspect = await reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-priv/feed', {
    tool: 'desk_inspect',
    leaseRevision: 1,
    params: {},
  })
  assert.equal(inspect.status, 200, inspect.text)
  assert.deepEqual(inspect.json.feed.data.cards.map(c => c.cardId), ['c-safe'])
  for (const needle of [
    'LEAK_PRIVATE_BROWSING',
    'LEAK_OA_PRIVATE',
    'LEAK_AUTH_ROLE',
    'LEAK_USER_EXCLUDED',
    'LEAK_ROLE_AUTH',
    'LEAK_CODEX_ROLE_AUTH',
    'LEAK_LAST_OBS_URL',
    'LEAK_NESTED_PRIV',
  ]) {
    assert.equal(inspect.text.includes(needle), false, `desk_inspect leaked ${needle}`)
  }
})
