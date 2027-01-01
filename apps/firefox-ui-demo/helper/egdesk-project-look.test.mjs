import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'
import { createDeskLookFiles, describeDeskLook, readDeskLookImage } from './egdesk-project-look.mjs'
import { projectLookRect, projectMaskedPixels } from '../overlay/resources/EGDeskProjectLook.sys.mjs'

test('움직인 보호 영역은 겹친 곳을 한 번만 세고 내용과 위치를 보내지 않는다', () => {
  const first = { x: 1, y: 0, width: 4, height: 3 }, last = { x: 3, y: 1, width: 4, height: 3 }
  const image = { width: 8, height: 4 }
  assert.equal(projectMaskedPixels([], 4), 0)
  assert.equal(projectMaskedPixels([first, first], 4), 12)
  assert.equal(projectMaskedPixels([first, last, first, last], 4), 20)
  const report = maskedPixels => describeDeskLook({ ...image, maskedPixels })
  assert.deepEqual(report(0), { coverage: 'unmasked', maskedPixels: 0 })
  assert.equal(report(null).coverage, 'unknown')
  assert.equal(report(32).coverage, 'masked')
  assert.equal(report(20).coverage, 'partly-masked')
  assert.match(report(20).note, /검게 가린 부분/)
  assert.deepEqual(Object.keys(report(20)).sort(), ['coverage', 'maskedPixels', 'note'])
  assert.equal(describeDeskLook({ ...image, maskedPixels: 0, obstruction: 'window-dialog' }).coverage, 'obstructed')
})

test('화면 밖은 잘라내고 보이지 않는 카드는 캡처하지 않는다', () => {
  assert.deepEqual(projectLookRect(1440, 900), { x: 0, y: 0, width: 1440, height: 900 })
  assert.deepEqual(projectLookRect(1440, 900, { left: -50, top: 150.6, right: 510, bottom: 970 }),
    { x: 0, y: 150, width: 510, height: 750 })
  assert.equal(projectLookRect(1440, 900, { left: -70, top: 60, right: -10, bottom: 150 }), null)
})

test('MCP 그림은 JPEG 헤더의 실제 크기를 대조하고 비공개 파일은 종료 때 지운다', () => {
  // The live test covers actual Gecko JPEGs; this fixture is only a frame header.
  const bytes = Buffer.from('ffd8ffc00008080004000801ffd9', 'hex')
  const data = bytes.toString('base64')
  assert.equal(readDeskLookImage({ data, width: 7, height: 4 }), null)
  assert.equal(readDeskLookImage({ data, width: 1601, height: 4 }), null)
  assert.equal(readDeskLookImage({ data: data + '=', width: 8, height: 4 }), null)
  assert.equal(readDeskLookImage({ data: 'A'.repeat(2_700_000), width: 8, height: 4 }), null)
  assert.deepEqual(readDeskLookImage({ data, width: 8, height: 4 }).bytes, bytes)
  const sample = { data, width: 8, height: 4 }
  for (const maskedPixels of [-1, 0.5, '20', 33]) assert.equal(readDeskLookImage({ ...sample, maskedPixels }), null)
  assert.equal(readDeskLookImage({ ...sample, maskedPixels: 32 }).maskedPixels, 32)
  assert.equal(readDeskLookImage({ ...sample, obstruction: 'unknown' }), null)
  assert.equal(readDeskLookImage({ ...sample, obstruction: ['window-dialog'] }), null)
  const files = createDeskLookFiles()
  try {
    const name = files.save(bytes)
    assert.equal(path.isAbsolute(name), true)
    assert.equal(fs.statSync(path.dirname(name)).mode & 0o777, 0o700)
    assert.equal(fs.statSync(name).mode & 0o777, 0o600)
    files.dispose()
    assert.equal(fs.existsSync(name), false)
    assert.equal(fs.existsSync(path.dirname(name)), false)
  } finally {
    files.dispose()
  }
})

test('전용 책상에서 변경이 성공하면 그림 확인을 안내하고 프로필 확인 후에만 그림을 읽는다', async () => {
  let projectState = 'compatible'
  let obstruction
  let lookCalls = 0
  const mcp = createEgdeskMcpServer({
    env: { EGDESK_PROJECT_DESK: 'test-project-profile' },
    projectProbe: async () => projectState,
    fetchImpl: async (url, options) => {
      if (new URL(url).pathname === '/v1/desk/look') {
        lookCalls++
        assert.equal(options.headers['X-EGDesk-Project-Profile'], 'test-project-profile')
        return Response.json({ ok: true, width: 8, height: 4, obstruction, data: Buffer.from('ffd8ffc00008080004000801ffd9', 'hex').toString('base64') })
      }
      return Response.json({ ok: true })
    },
  })
  const read = packet => JSON.parse(packet.content[0].text)
  try {
    const guide = read(await mcp.callTool('egdesk', {}))
    const call = (action, args) => mcp.callTool('egdesk', { action, args, sessionToken: guide.sessionToken })
    assert.ok(guide.actions.some(entry => entry.action === 'desk_look'))
    assert.match(read(await call('desk_annotate', { kind: 'memo', text: '시연 메모' })).screenCheck, /desk_look/)
    const legacy = await call('desk_look', { cardId: 'test-card' })
    assert.equal(legacy.content[1].type, 'image')
    assert.equal(read(legacy).coverage, 'unknown')
    assert.match(read(legacy).screenCheck, /imagePath.*read_file/)
    for (obstruction of ['initial-browser', 'window-dialog']) {
      const covered = await call('desk_look', { cardId: 'test-card' })
      assert.equal(covered.content[1].type, 'image')
      assert.equal(read(covered).coverage, 'obstructed')
      assert.equal(read(covered).obstruction, obstruction)
      assert.match(read(covered).screenCheck, /가려.*확인할 수 없.*desk_look/)
      assert.doesNotMatch(read(covered).screenCheck, /read_file/)
    }
    assert.equal(lookCalls, 3)
    projectState = 'absent'
    assert.equal(read(await call('desk_look')).error.code, 'PROJECT_DESK_UNAVAILABLE')
    assert.equal(lookCalls, 3)
  } finally {
    mcp.dispose()
  }
})
