// Three things a person asks of the Desk in plain words, done the way an Agent in T3
// does them: the first guidance, then a call or two over the registered stdio command.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { mcpClient, REPO_ROOT } from '../../../plugins/egdesk-dev-wiki/tests/helpers.mjs'
import { registerFixtureFolder } from './egdesk-blind-desk-fixtures.mjs'
import { bootRealTwoProcessStack, createPrivateTmpDir, privateDeskEnv, waitUntil } from './egdesk-real-firefox-bridge.support.mjs'
import { startFixtureServer } from './real-window-qa/fixture-server.mjs'

const cli = path.join(REPO_ROOT, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki.mjs')
const QUOTES = {
  '가온 견적.md': '# 가온 상자\n\n- 단가: 1,200원\n- 납기: 7일\n',
  '나래 견적.md': '# 나래 포장\n\n- 단가: 1,050원\n- 납기: 14일\n',
  '다온 견적.md': '# 다온 패키지\n\n- 단가: 1,340원\n- 납기: 5일\n',
}
const PAGE = '<!doctype html><html lang="ko"><meta charset="utf-8"><title>공방 방문 안내</title><h1>공방 방문 안내</h1><p>시연은 금요일 오후 2시에 시작합니다.</p>'

test('T3에서 보통 말로 한 부탁이 한두 번의 호출로 책상에 놓이고, 고쳐지고, 치워진다', { timeout: 120000 }, async t => {
  const stack = await bootRealTwoProcessStack({ width: 1440, height: 900, resetCameraToUnity: true, entry: 'project', signal: t.signal })
  const { bridge, firefox, profileId, dataDir } = stack
  const capture = process.env.EGDESK_QA_CAPTURE_UIUX === '1' ? createPrivateTmpDir('desk-asks-') : null
  let web = null
  let mcp = null
  const snap = async name => {
    if (!capture) return
    const { value } = await firefox.send('WebDriver:TakeScreenshot', { full: false, hash: false })
    fs.writeFileSync(path.join(capture, name + '.png'), Buffer.from(value, 'base64'), { flag: 'wx', mode: 0o600 })
  }
  // The person's own hand on the Desk.
  const drag = async (from, to) => {
    const at = ({ x, y }, duration = 0) => ({ type: 'pointerMove', origin: 'viewport', x: Math.round(x), y: Math.round(y), duration })
    try {
      await firefox.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
        at(from), { type: 'pointerDown', button: 0 }, at({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, 80), at(to, 160), { type: 'pointerUp', button: 0 },
      ] }] })
    } finally { await firefox.send('WebDriver:ReleaseActions', {}) }
  }
  const apart = (a, b) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y

  try {
    const files = path.join(dataDir, 'sample-quotes')
    const site = path.join(dataDir, 'sample-site')
    for (const dir of [files, site]) fs.mkdirSync(dir, { mode: 0o700 })
    for (const [name, text] of Object.entries(QUOTES)) fs.writeFileSync(path.join(files, name), text, { mode: 0o600 })
    fs.writeFileSync(path.join(site, 'index.html'), PAGE, { mode: 0o600 })
    web = await startFixtureServer({ dir: site, port: 0 })
    const { rootId, directoryId, name } = await registerFixtureFolder(bridge.baseUrl, files)
    const folderId = await firefox.callChrome((record, placement) => window.__egdesk.cardRuntime.openFileCard({ openMode: 'new', restore: true, placement, record }).id,
      { version: 1, root: { rootId, directoryId, name } }, { x: 130, y: 130, width: 330, height: 250 })
    const pageId = await firefox.callChrome((url, placement) => window.__egdesk.cardRuntime.openBrowserCard(url, { openMode: 'new', background: true, placement }).id,
      'http://127.0.0.1:' + web.port + '/index.html', { x: 490, y: 130, width: 520, height: 250 })
    await waitUntil(() => firefox.callChrome(id => document.getElementById(id)?.querySelectorAll('.egdesk-file-tree [data-kind="file"]').length === 3, folderId), { label: 'the folder card lists its files' })

    const env = {
      ...privateDeskEnv(dataDir), EGDESK_DATA_DIR: dataDir, EGDESK_BRIDGE_URL: bridge.baseUrl,
      EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(dataDir, 'ontology/profiles'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profileId,
    }
    const { server } = JSON.parse(execFileSync(process.execPath, [cli, 't3-mcp-config', '--this-checkout', '--with-ontology', '--with-desk'],
      { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 10000 })).find(entry => entry.name === 'egdesk')
    mcp = mcpClient(t, { ...server, cwd: REPO_ROOT, env: { ...env, ...server.env } })
    await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } })
    mcp.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    const { sessionToken } = (await mcp.call('egdesk', {})).data
    const call = async (action, args = {}) => {
      const { data } = await mcp.call('egdesk', { action, args, sessionToken })
      assert.equal(data.ok, true, action + ': ' + data.error)
      return data
    }
    const before = await call('desk_inspect')
    const standing = id => before.cards.find(card => card.id === id).geometry
    const personsCardsStand = async () => {
      const now = await call('desk_inspect')
      assert.deepEqual(now.camera, before.camera, '사용자가 보던 자리는 그대로다')
      for (const id of [folderId, pageId]) assert.deepEqual(now.cards.find(card => card.id === id).geometry, standing(id), '사용자가 둔 카드는 그 자리에 있다')
      return now
    }

    await t.test('이 폴더의 파일 세 개를 나란히 펼쳐 줘', async () => {
      const folder = before.cards.find(card => card.files)
      assert.equal(folder.id, folderId)
      assert.deepEqual([...folder.files].sort(), Object.keys(QUOTES))
      const opened = await call('desk_arrange', { openCards: folder.files.map(name => ({ kind: 'file', folder: folder.id, name, topic: '견적 비교' })) })
      try {
        assert.equal(opened.cards.length, 3)
        await waitUntil(() => firefox.callChrome((ids, texts) => ids.every((id, i) => document.getElementById(id)?.querySelector('.egdesk-file-editor')?.value === texts[i]),
          opened.cards.map(card => card.id), folder.files.map(name => QUOTES[name])), { label: 'each card shows its own file' })
        await snap('1-files')
        const row = opened.cards.map(card => card.geometry)
        for (const card of opened.cards) {
          assert.equal(card.inView, true, card.title + ': 화면에 보여야 한다')
          assert.equal(card.covers, undefined, card.title + ': 다른 카드를 덮지 않는다')
        }
        assert.equal(new Set(row.map(rect => rect.y)).size, 1, '한 줄로 선다')
        assert.equal(row.every((rect, i) => i === 0 || rect.x > row[i - 1].x + row[i - 1].width), true, '서로 떨어져 선다')
        await personsCardsStand()
      } finally {
        assert.deepEqual((await call('desk_arrange', { takeBack: ['all'] })).kept, [])
      }
    })

    let notes
    await t.test('이 웹 페이지 옆에 메모로 붙여 줘, 그리고 방금 놓은 것 중 두 번째 것만 고쳐 줘', async () => {
      const openCards = ['시연: 금요일 오후 2시', '준비물: 견본 상자'].map(text => ({ kind: 'memo', text, near: [pageId], topic: '방문 안내 핵심' }))
      notes = (await call('desk_arrange', { openCards })).cards
      assert.equal(notes.length, 2)
      const page = standing(pageId)
      for (const note of notes) {
        assert.equal(note.inView, true)
        assert.equal(apart(note.geometry, page), true, '페이지를 가리지 않는다')
      }
      const fixed = await call('desk_annotate', { kind: 'memo', targetCardId: notes[1].id, text: '준비물: 견본 상자 두 개와 도면 한 장' })
      assert.equal(fixed.updatedExisting, true)
      assert.equal(fixed.createdId, notes[1].id)
      const shown = await firefox.callChrome(ids => ids.map(id => {
        const paper = document.getElementById(id).querySelector('textarea')
        return { text: paper.value, whole: paper.scrollHeight <= paper.clientHeight + 2 }
      }), notes.map(note => note.id))
      assert.deepEqual(shown, [{ text: '시연: 금요일 오후 2시', whole: true }, { text: '준비물: 견본 상자 두 개와 도면 한 장', whole: true }])
      const now = await personsCardsStand()
      const second = now.cards.find(card => card.id === notes[1].id)
      assert.deepEqual([second.laidBy, second.why, second.near, second.linkedTo], ['Claude', '방문 안내 핵심', [pageId], [pageId]], '왜 여기 있고 무엇과 이어지는지 안다')
      await snap('2-notes')
    })

    await t.test('내가 옮겨 둔 것은 두고 나머지만 치워 줘', async () => {
      const [moved, other] = notes
      const handle = { x: moved.geometry.x + moved.geometry.width / 2, y: moved.geometry.y + 14 }
      await drag(handle, { x: 300, y: 560 })
      const put = (await personsCardsStand()).cards.find(card => card.id === moved.id)
      assert.notDeepEqual(put.geometry, moved.geometry, '사람이 끌면 메모가 움직인다')
      const far = await call('desk_arrange', { openCards: [{ kind: 'memo', text: '멀리 둔 메모', geometry: { x: 2600, y: 200 } }] })
      const offered = () => firefox.callChrome(() => !!document.querySelector('[data-testid="agent-desk-show"]'))
      assert.match(far.next, /^오른쪽 화면 밖/)
      assert.equal(await offered(), true, '화면 밖에 둔 것은 알리고 데려갈 단추를 준다')
      const cleared = await call('desk_arrange', { takeBack: ['all'] })
      assert.deepEqual(cleared.takenBack.map(card => card.id).sort(), [other.id, far.cards[0].id].sort())
      await waitUntil(async () => !(await offered()), { label: 'the notice leaves with the card it goes to' })
      assert.deepEqual(cleared.kept.map(card => [card.id, card.why]), [[moved.id, '사용자가 옮겼어요']])
      const left = await personsCardsStand()
      assert.deepEqual(left.cards.map(card => card.id).sort(), [folderId, pageId, moved.id].sort())
      assert.deepEqual(left.cards.find(card => card.id === moved.id).geometry, put.geometry)
      await snap('3-cleared')
    })
    if (capture) t.diagnostic('QA capture ' + capture)
  } finally {
    try { if (mcp) { const timer = setTimeout(() => mcp.kill('SIGTERM'), 1000); await mcp.close(); clearTimeout(timer) } } finally {
      try { await web?.stop() } finally { await stack.teardown() }
    }
  }
})
