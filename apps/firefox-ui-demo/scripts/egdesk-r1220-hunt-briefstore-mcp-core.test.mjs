import test from 'node:test'
import assert from 'node:assert/strict'

import { createBriefMcpServer } from '../helper/egdesk-brief-mcp-core.mjs'

test('MCP present_brief and update_brief fail closed on non-JSON-serializable arguments', async () => {
  let called = 0
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39299',
    fetchImpl: async () => {
      called += 1
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, brief: { id: 'b1', title: 'T', blocks: [] } }),
      }
    },
  })

  const circ = { a: 1 }
  circ.self = circ
  const updRes = await mcp.callTool('egdesk_update_brief', {
    id: 'b1',
    blocks: [{ type: 'approval-receipt', status: 'approved', headline: 'H', targetLabel: 'T', previewLines: ['p'], extra: circ }],
  })
  assert.equal(updRes.isError, true)
  assert.equal(JSON.parse(updRes.content[0].text).error.code, 'INVALID_PARAMS')
  assert.equal(called, 0)

  const presRes = await mcp.callTool('egdesk_present_brief', {
    markdown: '# Heading\n\nBody',
    blocks: [{ type: 'approval-receipt', status: 'approved', headline: 'H', targetLabel: 'T', previewLines: ['p'], extra: 1n }],
  })
  assert.equal(presRes.isError, true)
  assert.equal(JSON.parse(presRes.content[0].text).error.code, 'INVALID_PARAMS')
  assert.equal(called, 0)
})

test('MCP bridge tools reject HTTP 200 HTML, empty body, and JSON array payloads', async () => {
  const cases = [
    ['html', '<html>502 Bad Gateway</html>', 'EGDESK_BRIDGE_INVALID_JSON'],
    ['empty', '', 'EGDESK_BRIDGE_INVALID_JSON'],
    ['array', '[1,2,3]', 'EGDESK_BRIDGE_INVALID_JSON'],
  ]
  for (const [label, body, expectedCode] of cases) {
    const mcp = createBriefMcpServer({
      baseUrl: 'http://127.0.0.1:39299',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => body }),
    })
    const listRes = await mcp.callTool('egdesk_brief_list', {})
    assert.equal(listRes.isError, true, `${label}: egdesk_brief_list should fail`)
    assert.equal(JSON.parse(listRes.content[0].text).error.code, expectedCode)

    const getRes = await mcp.callTool('egdesk_brief_get', { id: 'b1' })
    assert.equal(getRes.isError, true, `${label}: egdesk_brief_get should fail`)
    assert.equal(JSON.parse(getRes.content[0].text).error.code, expectedCode)

    const resUtil = await mcp.callTool('egdesk_resource_utilization', {})
    assert.equal(resUtil.isError, true, `${label}: egdesk_resource_utilization should fail`)
    assert.equal(JSON.parse(resUtil.content[0].text).error.code, expectedCode)
  }
})

test('MCP egdesk_brief_get rejects non-string and whitespace-only id instead of fetching latest', async () => {
  const urls = []
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39299',
    fetchImpl: async (url) => {
      urls.push(url)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, brief: { id: 'latest', title: 'L', blocks: [] } }) }
    },
  })

  for (const badId of [123, true, {}, '   ', '']) {
    const res = await mcp.callTool('egdesk_brief_get', { id: badId })
    assert.equal(res.isError, true, `expected INVALID_BRIEF_ID for ${JSON.stringify(badId)}`)
    assert.equal(JSON.parse(res.content[0].text).error.code, 'INVALID_BRIEF_ID')
  }
  assert.equal(urls.length, 0)

  const latest = await mcp.callTool('egdesk_brief_get', {})
  assert.equal(latest.isError, undefined)
  assert.deepEqual(urls, ['http://127.0.0.1:39299/v1/brief/latest'])
})

test('MCP egdesk_update_brief blocks forged approval receipt inside nested brief wrapper before network call', async () => {
  let called = 0
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39299',
    fetchImpl: async () => {
      called += 1
      return { ok: false, status: 403, text: async () => JSON.stringify({ ok: false, code: 'APPROVAL_STATUS_FORBIDDEN' }) }
    },
  })
  const res = await mcp.callTool('egdesk_update_brief', {
    id: 'b1',
    brief: {
      blocks: [{ type: 'approval-receipt', status: 'approved', headline: 'H', targetLabel: 'T', previewLines: ['p'] }],
    },
  })
  assert.equal(res.isError, true)
  assert.equal(JSON.parse(res.content[0].text).error.code, 'APPROVAL_STATUS_FORBIDDEN')
  assert.equal(called, 0)
})

test('MCP bridgeJsonFetch distinguishes caller abort from timeout', async () => {
  const ac = new AbortController()
  ac.abort()
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39299',
    timeoutMs: 5000,
    fetchImpl: async (_url, opts) => {
      if (opts.signal.aborted) {
        const err = new Error('aborted')
        err.name = 'AbortError'
        throw err
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, briefs: [] }) }
    },
  })
  const res = await mcp.callTool('egdesk_brief_list', {}, { signal: ac.signal })
  assert.equal(res.isError, true)
  assert.equal(JSON.parse(res.content[0].text).error.code, 'REQUEST_ABORTED')
})

test('MCP bridgeJsonFetch classifies timeout before late caller abort as EGDESK_BRIDGE_TIMEOUT (F5-4)', async () => {
  const ac = new AbortController()
  const mcp = createBriefMcpServer({
    baseUrl: 'http://127.0.0.1:39299',
    timeoutMs: 20,
    fetchImpl: async () => {
      await new Promise(resolve => setTimeout(resolve, 40))
      ac.abort('late-cancel')
      await new Promise(resolve => setTimeout(resolve, 20))
      const err = new Error('timeout')
      err.name = 'TimeoutError'
      throw err
    },
  })
  const res = await mcp.callTool('egdesk_brief_list', {}, { signal: ac.signal })
  assert.equal(res.isError, true)
  assert.equal(JSON.parse(res.content[0].text).error.code, 'EGDESK_BRIDGE_TIMEOUT')
})
