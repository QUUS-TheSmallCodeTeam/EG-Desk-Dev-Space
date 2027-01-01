import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'
import { bootRealTwoProcessStack } from './egdesk-real-firefox-bridge.support.mjs'
import { probeProjectDesk } from './run-egdesk-project.mjs'

test('전용 Firefox만 책상과 카드 그림을 전송하며 대화상자가 가린 모습도 응답한다', { timeout: 90000 }, async t => {
  const stack = await bootRealTwoProcessStack({ width: 1720, height: 940, resetCameraToUnity: true, entry: 'project', signal: t.signal, projectLook: true })
  const { bridge, firefox, project } = stack
  let normal, mcp
  try {
    const config = await project.config()
    const env = { ...config.find(entry => entry.name === 'egdesk').server.env, HOME: project.home }
    assert.equal(env.EGDESK_PROJECT_LOOK_PROFILE, undefined)
    const baseUrl = bridge.baseUrl
    normal = createEgdeskMcpServer({ baseUrl, env: {} })
    mcp = createEgdeskMcpServer({ baseUrl, env, projectProbe: origin => probeProjectDesk(env, origin) })
    const body = result => JSON.parse(result.content[0].text)
    const guide = body(await mcp.callTool('egdesk', {}))
    const call = (action, args = {}) => mcp.callTool('egdesk', { action, sessionToken: guide.sessionToken, args })
    assert.ok(guide.actions.some(item => item.action === 'desk_look'))
    const ordinary = body(await normal.callTool('egdesk', {}))
    const refused = await normal.callTool('egdesk', { action: 'desk_look', sessionToken: ordinary.sessionToken })
    assert.equal(body(refused).error.code, 'PROJECT_DESK_ONLY')
    assert.equal(refused.content.length, 1)
    const before = body(await call('desk_inspect')).camera
    const memo = body(await call('desk_annotate', { kind: 'memo', text: '시연 메모', geometry: { x: 200, y: 210, width: 320, height: 224 } }))
    assert.equal(memo.ok, true)
    assert.match(memo.screenCheck, /desk_look/)
    const verify = response => {
      assert.equal(response.isError, undefined)
      const metadata = body(response)
      const image = response.content[1]
      assert.equal(image.type, 'image')
      assert.equal(image.mimeType, 'image/jpeg')
      assert.ok(Math.max(metadata.width, metadata.height) <= 1600)
      const bytes = Buffer.from(image.data, 'base64')
      assert.ok(bytes.length <= 2_000_000 && bytes.length > 200)
      assert.deepEqual(fs.readFileSync(metadata.imagePath), bytes)
      assert.equal(fs.statSync(metadata.imagePath).mode & 0o777, 0o600)
      return metadata
    }
    const full = verify(await call('desk_look'))
    assert.equal(full.width, 1600)
    assert.equal((await fetch(bridge.baseUrl + '/v1/desk/look')).status, 403)
    const cropped = verify(await call('desk_look', { cardId: memo.createdId }))
    assert.equal(cropped.coverage, 'unmasked')
    assert.equal(cropped.maskedPixels, 0)
    const paintedSize = await firefox.callChrome(id => {
      const r = document.getElementById(id).getBoundingClientRect()
      return [Math.ceil(r.right) - Math.floor(r.left), Math.ceil(r.bottom) - Math.floor(r.top)]
    }, memo.createdId)
    assert.deepEqual([cropped.width, cropped.height], paintedSize)
    assert.equal(body(await call('desk_look', { cardId: 'closed-card' })).error.code, 'CARD_OUTSIDE_VIEW')
    assert.deepEqual(body(await call('desk_inspect')).camera, before)
    await firefox.callChrome(() => {
      const dialog = document.createElementNS('http://www.w3.org/1999/xhtml', 'dialog')
      dialog.id = 'test-window-dialog'
      dialog.textContent = '선택해야 하는 창'
      document.documentElement.appendChild(dialog)
      dialog.showModal()
      return true
    })
    const covered = verify(await call('desk_look', { cardId: memo.createdId }))
    assert.deepEqual([covered.width, covered.height], [full.width, full.height])
    assert.equal(covered.obstruction, 'window-dialog')
    assert.equal(covered.coverage, 'obstructed')
    assert.match(covered.screenCheck, /가려.*확인할 수 없/)
    assert.match(covered.screenCheck, /desk_look/)
    const hidden = body(await call('desk_inspect'))
    assert.equal(hidden.visibleCardsRead, false)
    assert.deepEqual(hidden.screenEvidence, { source: 'obstructed', image: false })
    assert.equal(hidden.cards.some(c => c.id === memo.createdId), true)
    assert.match(covered.note, /카드 내용은 확인할 수 없/)
    assert.match(covered.note, /사용자가 창에서/)
    assert.notDeepEqual(fs.readFileSync(full.imagePath), fs.readFileSync(covered.imagePath))
    await firefox.callChrome(() => {
      const dialog = document.getElementById('test-window-dialog')
      dialog.close()
      dialog.remove()
    })
    const restored = verify(await call('desk_look', { cardId: memo.createdId }))
    assert.equal(restored.coverage, 'unmasked')
    assert.deepEqual([restored.width, restored.height], paintedSize)
    assert.match(restored.screenCheck, /imagePath.*read_file/)
    assert.equal(body(await call('desk_inspect')).screenEvidence, undefined)
    assert.deepEqual(body(await call('desk_inspect')).camera, before)
    mcp.dispose()
    assert.equal(fs.existsSync(full.imagePath), false)
    await firefox.close()
    const offline = await call('desk_look')
    assert.equal(body(offline).error.code, 'DESK_SURFACE_OFFLINE')
    assert.match(body(offline).error.message, /run-egdesk-project/)
    assert.equal(offline.content.length, 1)
  } finally {
    normal?.dispose()
    mcp?.dispose()
    await stack.teardown()
  }
})
