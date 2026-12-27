import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { createAntigravityEngineAdapter } from '../helper/antigravity-engine-adapter.mjs'
import { createAntigravityCardMcpServer } from '../helper/antigravity-card-mcp-server.mjs'

// Keep the real session registry. Neither an MCP listener nor an ACP child is
// started. Pause the replacement client's registration in the fallback case.
for (const path of ['startThread', 'resumeThread', 'summary_fallback']) {
  const events = ['ready', 'dispose', 'syncStatus', 'exit']
  if (path !== 'startThread') events.push('releaseThread')
  for (const event of events) {
    test(`${path} / MCP startup / ${event}`, { timeout: 2000 }, async t => {
      const registry = createAntigravityCardMcpServer({ cardReader: {} })
      const entered = Promise.withResolvers()
      const gate = Promise.withResolvers()
      const threadId = 'session-a'
      const fallback = path === 'summary_fallback'
      let signedIn = true
      let exit
      let starts = 0
      let specs = 0
      const adapter = createAntigravityEngineAdapter({
        snapshot: () => ({ installed: true, version: '1.5.24', versionStatus: 'supported',
          auth: { status: signedIn ? 'signedIn' : 'signedOut' }, checkedAt: 1 }),
        env: {}, defaultCwd: os.tmpdir(), resolveExecutable: () => '/fake',
        resumeFallbackEnabled: fallback,
        mcpServer: {
          ...registry,
          async ensureStarted() {
            if (++starts === (fallback ? 2 : 1)) {
              entered.resolve()
              await gate.promise
            }
          },
          acpServerSpec() { specs++; return {} },
        },
        createClient({ onExit }) {
          exit = () => onExit({ code: 1 })
          return {
            state: () => 'ready', info: () => ({ supportsLoadSession: true }),
            async start() {},
            async newSession() { return { sessionId: threadId } },
            async loadSession() {
              if (fallback) { onExit({ code: 1 }); throw new Error('exited') }
              return {}
            },
            // Deliberately no exit callback: a closed client can still report ready.
            async close() {},
          }
        },
      })
      t.after(async () => { gate.resolve(); await adapter.dispose(); await registry.close() })
      const request = path === 'startThread' ? adapter.startThread({}) : adapter.resumeThread({ threadId })
      await entered.promise
      assert.equal(registry.activeSessions(), 0)
      const before = specs
      if (event === 'dispose') await adapter.dispose()
      if (event === 'syncStatus') { signedIn = false; assert.equal(adapter.syncStatus(), false) }
      if (event === 'exit') exit()
      const released = event === 'releaseThread' ? adapter.releaseThread(threadId) : null
      gate.resolve()
      if (event === 'ready') {
        const result = await request
        assert.equal(result.thread.id, threadId)
        if (fallback) assert.equal(result.resumeMode, 'summary_fallback')
        assert.equal(specs, before + 1)
        assert.equal(registry.activeSessions(), 1)
        assert.deepEqual(await adapter.releaseThread(threadId), { status: 'unsubscribed' })
      } else {
        await assert.rejects(request)
        if (released) assert.deepEqual(await released, { status: 'notLoaded' })
        assert.equal(registry.activeSessions(), 0, 'no abandoned registration')
        assert.equal(specs, before, 'do not issue a connection spec even transiently')
      }
      assert.equal(registry.activeSessions(), 0)
      assert.equal(adapter.stats().residentProcesses, 0)
    })
  }
}
