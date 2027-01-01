// Exercise the T3 registration's real stdio commands against an isolated Gecko window.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { mcpClient, REPO_ROOT } from '../../../plugins/egdesk-dev-wiki/tests/helpers.mjs'
import { bootRealTwoProcessStack, createPrivateTmpDir, privateDeskEnv, waitUntil } from './egdesk-real-firefox-bridge.support.mjs'

const cli = path.join(REPO_ROOT, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki.mjs')

function connect(t, server, env) {
  const mcp = mcpClient(t, { ...server, cwd: REPO_ROOT, env: { ...env, ...server.env } })
  return {
    async init(client, protocolVersion = '2025-06-18') {
      const hello = await mcp.request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: client, version: '1' } })
      assert.ok(hello.result.serverInfo.name)
      mcp.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
      return (await mcp.request('tools/list')).result.tools
    },
    async call(name, args) {
      return (await mcp.call(name, args)).data
    },
    async close() {
      const timer = setTimeout(() => mcp.kill('SIGTERM'), 1000)
      try { assert.equal(await mcp.close(), 0) } finally { clearTimeout(timer) }
    },
  }
}

test('T3 등록과 같은 MCP stdio로 카드를 놓고, 고치고, 짚고, 위키 관계를 연 뒤 결과를 읽고 되돌린다', { timeout: 90000 }, async t => {
  const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true, entry: 'project', signal: t.signal })
  const { bridge, firefox, profileId, dataDir } = stack
  const clients = []
  const env = {
    ...privateDeskEnv(dataDir),
    EGDESK_DATA_DIR: dataDir, EGDESK_BRIDGE_URL: bridge.baseUrl,
    EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(dataDir, 'ontology/profiles'),
    EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profileId,
  }
  const capture = process.env.EGDESK_QA_CAPTURE_UIUX === '1' ? createPrivateTmpDir('desk-stdio-') : null
  const snap = async name => {
    if (!capture) return
    const { value } = await firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false })
    fs.writeFileSync(path.join(capture, name + '.png'), Buffer.from(value, 'base64'), { flag: 'wx', mode: 0o600 })
  }
  const savedDesk = async () => {
    const reply = await fetch(bridge.baseUrl + '/v1/desk/current', {
      headers: { Origin: bridge.baseUrl, 'Sec-Fetch-Site': 'same-origin' },
      signal: AbortSignal.timeout(1500),
    })
    return reply.ok ? (await reply.json()).state : null
  }
  try {
    const config = JSON.parse(execFileSync(process.execPath, [cli, 't3-mcp-config', '--this-checkout', '--with-ontology', '--with-desk'],
      { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 10000 }))
    const wiki = connect(t, config.find(entry => entry.name === 'egdesk-dev-wiki').server, env)
    clients.push(wiki)
    assert.ok((await wiki.init('t3-wiki-qa')).some(tool => tool.name === 'wiki_search'))
    const { deskLink } = await wiki.call('wiki_search', { query: '카드와 원본 참조' })
    assert.equal(deskLink.relation, 'binds')
    let catalog
    let lastCall
    for (const provider of ['codex', 'claude', 'antigravity']) {
      const desk = connect(t, config.find(entry => entry.name === 'egdesk').server, env)
      clients.push(desk)
      const tools = await desk.init(provider, provider === 'antigravity' ? '2024-11-05' : '2025-06-18')
      assert.deepEqual(tools.map(tool => tool.name), ['egdesk'])
      catalog ??= tools
      assert.deepEqual(tools, catalog)
      assert.equal((await desk.call('egdesk', { action: 'desk_inspect' })).error.code, 'GUIDANCE_REQUIRED')
      const { sessionToken, context } = await desk.call('egdesk', {})
      assert.equal(context.screenOpen, true)
      assert.equal(context.ontologyMapReady, true)
      const call = (action, args = {}) => desk.call('egdesk', { action, args, sessionToken })
      lastCall = call
      const before = await call('desk_inspect')
      assert.equal(before.live, true)
      const undoGroupId = 'source-link-' + provider
      const geometry = { x: 145, y: 160, width: 390, height: 255 }
      const spec = {
        id: 'source-link-table', widgetType: 'compare', variant: 'matrix', title: '카드와 원본 연결',
        columns: ['확인 대상', '상태'],
        rows: [{ label: '카드', cells: ['책상에서 열린 카드', '확인 완료'] }, { label: '원본 참조', cells: ['카드의 원본', '확인 대기'] }],
      }
      const card = await call('desk_annotate', { kind: 'widget', spec, geometry, undoGroupId })
      assert.equal(card.ok, true, card.error)
      assert.match(card.undoReceipt, /^[a-f0-9-]{36}$/)
      const fixed = { ...spec, rows: [spec.rows[0], { label: '원본 참조', cells: ['카드의 원본', '연결 확인'] }] }
      const edit = await call('desk_annotate', { kind: 'widget', spec: fixed, undoGroupId, targetCardId: card.createdId })
      assert.equal(edit.ok, true, edit.error)
      assert.equal(edit.updatedExisting, true)
      assert.equal(edit.createdId, card.createdId)
      assert.deepEqual(edit.geometry, card.geometry)
      assert.equal((await call('desk_annotate', { kind: 'widget', spec: fixed, targetCardId: 'closed-card' })).code, 'DESK_EDIT_UNAVAILABLE')
      assert.equal((await call('desk_arrange', { undoReceipt: card.undoReceipt })).code, 'DESK_UNDO_UNAVAILABLE')

      const point = await call('desk_annotate', { kind: 'highlight', label: '확인한 연결',
        geometry: { x: geometry.x - 8, y: geometry.y - 70, width: geometry.width + 16, height: geometry.height + 78 }, undoGroupId })
      assert.equal(point.ok, true, point.error)
      const map = await call(deskLink.action, { ...deskLink.args, undoGroupId })
      assert.equal(map.ok, true, map.error)
      assert.equal(map.ontologyInView, true)
      assert.deepEqual(map.ontology.relations, [{ source: 'egdesk.card', target: 'source.ref', relation: 'binds' }])

      const readback = await call('desk_inspect')
      assert.deepEqual(readback.camera, before.camera)
      assert.deepEqual(readback.cards.map(item => item.id).sort(), [card.createdId, map.ontology.cardId].sort())
      assert.deepEqual(readback.cards.find(item => item.id === card.createdId).geometry, geometry)
      assert.equal(readback.cards.find(item => item.id === map.ontology.cardId).ontologyInView, true)
      const expected = [...fixed.columns, ...fixed.rows.flatMap(item => [item.label, ...item.cells])]
      let readCard
      try {
        await waitUntil(async () => {
          readCard = await call('egdesk_read_card', { cardId: card.createdId })
          return readCard.status === 'read'
        }, { label: 'MCP card readback', timeoutMs: 5000 })
      } catch {
        assert.fail('MCP readback was unavailable: ' + JSON.stringify(readCard))
      }
      assert.deepEqual(readCard.visibleText, expected)
      if (provider === 'codex') await snap('readback')
      const dom = await firefox.callChrome((cardId, pointId) => {
        const table = document.getElementById(cardId)
        const highlight = document.getElementById(pointId)
        const rows = [...table.querySelectorAll('tbody tr')].map(row => [...row.cells].map(cell => cell.textContent.trim()))
        const box = table.getBoundingClientRect()
        const frame = highlight.getBoundingClientRect()
        const label = highlight.querySelector('.egd-canvas-shape-label-text')
        const tag = label.getBoundingClientRect()
        const labelVisible = document.elementFromPoint(tag.x + tag.width / 2, tag.y + tag.height / 2) === label
        const allRowsVisible = [...table.querySelectorAll('td')].every(cell => {
          const r = cell.getBoundingClientRect()
          return r.width > 0 && r.height > 0 && cell.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })
        return { rows, surrounds: frame.left < box.left && frame.right > box.right &&
          frame.top < box.top && frame.bottom > box.bottom,
        label: label.textContent, labelVisible, allRowsVisible,
        viewport: [innerWidth, innerHeight], zoom: window.__egdesk.state.zoom,
        browserZoom: window.browsingContext?.fullZoom ?? window.docShell?.browsingContext?.fullZoom }
      }, card.createdId, point.createdId)
      assert.deepEqual(dom.rows, fixed.rows.map(item => [item.label, ...item.cells]))
      assert.equal(dom.surrounds, true)
      assert.equal(dom.label, '확인한 연결')
      assert.equal(dom.labelVisible, true)
      assert.equal(dom.allRowsVisible, true, '기억 지도가 가리면 바뀐 표를 책상에서 볼 수 없다')
      assert.deepEqual([dom.zoom, dom.browserZoom], [1, 1])
      const savedCard = await waitUntil(async () => {
        const saved = (await savedDesk())?.cards?.find(item => item.id === card.createdId)
        return saved && JSON.stringify(saved).includes('연결 확인') && saved
      }, { label: 'edited table in the persisted desk', timeoutMs: 8000 })
      assert.equal(savedCard.type, 'widget')

      assert.equal((await call('desk_arrange', { undoReceipt: map.undoReceipt })).undone, true)
      assert.equal((await call('desk_arrange', { undoReceipt: map.undoReceipt })).code, 'DESK_UNDO_UNAVAILABLE')
      const restored = await call('desk_inspect')
      assert.deepEqual(restored.cards, before.cards)
      assert.deepEqual(restored.camera, before.camera)
      assert.equal(await firefox.callChrome(id => document.getElementById(id) === null, point.createdId), true)
      await waitUntil(async () => {
        const saved = await savedDesk()
        return Array.isArray(saved?.cards) && !saved.cards.some(item => item.id === card.createdId)
      }, { label: 'undone table removed from the persisted desk', timeoutMs: 8000 })
      assert.equal((await call('egdesk_read_card', { cardId: card.createdId })).status === 'read', false)
      if (provider === 'codex') await snap('undone')
      t.diagnostic(provider + ': 같은 egdesk 도구와 인자, 카드 한 장을 제자리 수정, 공개 관계와 실제 표 확인, 한번에 되돌림')
    }

    const memo = await lastCall('desk_annotate', { kind: 'memo', text: '초안',
      geometry: { x: 140, y: 160, width: 320, height: 224 } })
    assert.equal(memo.ok, true, JSON.stringify(memo))
    // Emulate typing in a card before its edit history has been committed by blur.
    await firefox.callChrome(id => {
      const input = document.getElementById(id).querySelector('textarea')
      input.focus()
      input.value = '사용자가 이어서 쓴 문장'
      return true
    }, memo.createdId)
    assert.equal((await lastCall('desk_arrange', { undoReceipt: memo.undoReceipt })).code, 'DESK_UNDO_UNAVAILABLE')
    assert.equal(await firefox.callChrome(id => document.getElementById(id).querySelector('textarea').value, memo.createdId), '사용자가 이어서 쓴 문장')

    await firefox.close()
    const saved = await waitUntil(async () => {
      const snapshot = await lastCall('desk_inspect')
      return snapshot.live === false && snapshot
    }, { label: 'saved desk after the isolated Firefox window closes' })
    assert.equal(saved.ok, true)
    assert.equal((await lastCall('desk_annotate', { kind: 'memo', text: '창이 필요합니다' })).code, 'DESK_SURFACE_OFFLINE')
    if (capture) t.diagnostic('QA capture ' + capture)
  } finally {
    try { await Promise.all(clients.map(client => client.close())) }
    finally { await stack.teardown() }
  }
})
