import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { clampScreenSnapshot } from '../helper/egdesk-screen-snapshot.mjs'
import { redactLegacyToolPayload } from '../helper/egdesk-mcp-core.mjs'
import { sanitizeCanvasContext } from '../overlay/resources/EGDeskTextSanitizer.sys.mjs'

// The two review corpora. Keep the marker-positive siblings in the inputs, not in the public result.
const doc = 'https://docs.example.test/한글?q=100%25'
const common = { boardId: 'B', threadId: 'T', clientThreadId: 'C', conversationId: 'D' }
const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f466}'
const face = '\u{1f600}'
const ordinary = {
  https: { url: doc, kind: 'browser' },
  file: { kind: 'file', sourceRef: { uri: 'file:///demo' } },
  task: { kind: 'task', uri: 'task://graph/1' },
  coord: { location: { x: 0, y: 3 } },
  origin: { origin: 'user' },
  browserOrigin: { origin: 'null', kind: 'browser' },
  reader: { url: 'about:reader?url=' + encodeURIComponent(doc), kind: 'browser' },
  wss: { url: 'wss://docs.example.test/p', kind: 'browser' },
  emoji: { url: 'https://docs.example.test/' + family },
  meta: { meta: { origin: 'user', status: 'done', location: 'section: intro' } },
  nested: { meta: { cards: [{ id: 'b', title: '공개' }] } },
  ko: { title: '공개 한글 ' + family },
  long119: { title: '가'.repeat(119) + face + '끝' },
  long120: { title: '가'.repeat(120) + '끝' },
  body: { visibleText: ['가'.repeat(16000) + face] },
  titleNote: { title: 'Note: 회의록' },
  titleTask: { title: 'Task: 회의록' },
  titleData: { title: 'Data: 매출 분석' },
  titleAbout: { title: 'About: 우리 팀' },
  source: { sourceRef: { uri: 'file:///demo', type: 'file' }, kind: 'file' },
  titleUrl: { title: 'https://docs.example.test/page' },
  percent: { title: '공정률 90%FF' },
  comment: { visibleText: ['// comment'] },
  idTask: { id: 'task:123', kind: 'task', uri: 'task://graph/1' },
  idFile: { id: 'file:123', kind: 'file', uri: 'file:///demo' },
  idNote: { id: 'note:123' },
  text: { visibleText: ['Task: 회의록'] },
  nestedCtx: { meta: { board: { id: 'B' }, thread: { id: 'T' } } },
}
const rows = Object.entries(ordinary).map(([name, data]) => [name, [{ id: 'x', kind: 'note', title: '공개', ...common, ...data }]])
rows.push(['shared', [{ id: 'p', opaque: true, ...common }, { id: 'x', title: '공개', ...common }]],
  ['sharedNested', [{ id: 'p', opaque: true, board: { id: 'B' } }, { id: 'x', title: '공개', board: { id: 'B' } }]])

const previous = rows.splice(0)
const mk = (fields = {}) => ({ id: 'item', title: '정상', kind: 'note', boardId: 'B', ...fields })
const add = (key, fields) => rows.push([key, [mk(fields)]])
for (const url of [
  'https://example.test:8443/a?b=12#c', 'https://example.test/%ED%95%9C', 'https://example.test/100%25',
  'https://example.test/한글', 'https://예시.한국/문서', 'https://example.test/path?next=https%3A%2F%2Fexample.test',
  'http://example.test/a+b', 'https://example.test/a//b', 'https://example.test/#\u{1f3d5}\ufe0f', 'https://example.test/abc?q=task:100',
]) add(url, { kind: 'browser', url })
for (const title of [
  '일정: 09:40', 'FAQ: 사내 연락처', '10:30:20', 'HTTP: 요청 결과', 'HTTPS: 사용 방법', 'FTP: 파일 전송',
  'JavaScript: 배열 정렬', 'Chrome: 새 프로필', 'Resource: 인원', 'Blob: 스토리지', 'Mailto: URI 설명',
  '//주석입니다', '// 주석입니다', '회의록 \u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466} 版', '메모: 5%EB', '도표: 100% 완료',
]) add('title:' + title, { title })
for (const id of ['memo:공유', 'room:123', 'canvas:777', 'user-010', 'project.2026:item:part', 'note:12/3', 'board:2020']) add('id:' + id, { id })
for (const key of ['board', 'thread', 'project', 'workspace', 'room', 'account', 'conversation', 'session']) {
  rows.push(['share:' + key, [mk({ id: 'q', opaque: true, title: '', [key]: { id: 'S' } }), mk({ [key]: { id: 'S' } })]])
}
add('body100k', { visibleText: ['한글'.repeat(50000)] })
add('lists', { meta: { list: [{ tasks: [{ id: 't', name: '회의' }, { id: 's', name: '예산' }] }] } })
add('list2', { visibleText: ['09:30 회의', 'Task: 내일', '방문자: 2명'] })
add('false', { privateBrowsing: false, opaque: false })
add('metadata', { meta: { summary: 'Note: 회의록' } })
const big = Array.from({ length: 1000 }, (_, i) => mk({ id: 'note:' + i, title: '회의록 ' + i }))
rows.push(['full1k', big])
for (const offset of [0, 50, 500, 950]) {
  rows.push(['page' + offset, big.slice(offset, offset + 50), { offset, total: 1000, nextCursor: offset === 950 ? null : `note:${offset + 50}` }])
}
const reviewed = rows.splice(0)
const schemes = 'HTTP HTTPS WS WSS FTP FTPS File SSH Git Mailto Tel SMS Data JavaScript About Chrome Resource Blob Jar View-Source Moz-Extension Task Note Terminal Canvas Memo DAV SFTP LDAP URN'.split(' ')
const labels = 'Name Team Date Status Scope Role Type Subject Region Plan Month Target Source Budget Cost Price Owner Deadline Stage Priority Topic Category Tag Column Field Review Score Count Language Locale Theme Font Style Width Height Length Weight Time Result Output Input Method Request Response Model Section Chapter Project Group Batch Unit Size Version Format Page Item User Mode Route Level'.split(' ')
assert.deepEqual([previous.length, reviewed.length, schemes.length, labels.length], [30, 51, 30, 60])
for (const scheme of schemes) {
  for (const tail of ['사용 방법', 'Usage guide']) {
    const title = `${scheme}: ${tail}`
    add(title, { title, label: title, text: title, description: title, visibleText: [title], meta: { summary: title } })
  }
}
for (const key of labels) add(key, { title: `${key}: value`, meta: { summary: `${key}: 한글` } })
for (const id of ['note:50', 'file:02', 'task:12/3', 'memo:가', 'room:10', 'canvas:1', 'doc:200', 'agent:abc', 'widget:30', 'board:part:1']) add('identifier ' + id, { id })
for (const cursor of ['note:50', 'file:50', 'task:100', 'memo:20', 'canvas:2', '50', 50, null]) {
  rows.push(['cursor ' + String(cursor), [mk()], { nextCursor: cursor, offset: 0, total: 1 }])
}
const groups = { previous, reviewed, supplemental: rows }
for (const [group, cases] of Object.entries(groups)) {
  for (const [name, cards, page] of cases) {
    test(`${group} public output: ${name}`, () => {
      const snapshot = clampScreenSnapshot({ windows: cards })
      const pairs = cards.slice(0, 60).filter(c => !c.opaque).map(c => [c.id, c.title.slice(0, 120)])
      assert.deepEqual(snapshot.windows.map(w => [w.id, w.title]), pairs)
      for (const roomScoped of [false, true]) {
        const payload = { cards, board: { id: 'B' }, ...page }
        const out = redactLegacyToolPayload(payload, roomScoped ? { roomScoped, deskState: { cards } } : {})
        assert.equal(out.cards?.length, cards.length, `${name}: ${roomScoped}`)
        for (const key of Object.keys(page || {})) assert.equal(out[key], page[key])
        for (const [i, c] of cards.entries()) {
          if (c.opaque || (group === 'previous' && ['reader', 'wss'].includes(name))) {
            assert.equal(out.cards[i].opaque, true)
            assert.ok(!out.cards[i].title)
          } else {
            const expected = { ...c }
            for (const key of ['title', 'url']) if (expected[key]) expected[key] = expected[key].replaceAll('\u200d', '')
            assert.deepEqual(out.cards[i], expected)
          }
        }
      }
    })
  }
}
const FORBIDDEN_PORTS = new Set([2828, 2829, 39218, 39219, 39228, 39229])

function tmpBase() {
  return fs.realpathSync.native(process.env.TMPDIR || os.tmpdir())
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
    if (port >= 1024 && port <= 65535 && !FORBIDDEN_PORTS.has(port) && !exclude.has(port)) return port
  }
  throw new Error('Could not reserve free loopback port')
}

async function withBridge(fn) {
  const tmpDir = fs.mkdtempSync(path.join(tmpBase(), 'egdesk-r1220-fx-bridge-'))
  const dataDir = path.join(tmpDir, 'data')
  fs.mkdirSync(dataDir, { mode: 0o700 })
  const bridgePort = await freePort()
  const appPort = await freePort(new Set([bridgePort]))
  const baseUrl = `http://127.0.0.1:${bridgePort}`
  const env = {
    HOME: tmpDir, TMPDIR: tmpDir, PATH: process.env.PATH,
    EGDESK_BRIDGE_PORT: String(bridgePort),
    EGDESK_APP_SERVER_PORT: String(appPort),
    EGDESK_DATA_DIR: dataDir,
    EGDESK_SCREEN_MAP: 'on',
    EGDESK_VPC: 'on',
    EGDESK_ENGINE_ANTIGRAVITY: 'off',
    EGDESK_CODEX_BIN: '/nonexistent/codex-disabled',
    EGDESK_CLAUDE_BIN: '/nonexistent/claude-disabled',
  }

  const child = spawn(process.execPath, ['helper/codex-bridge-server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })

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

  try {
    let ready = false
    for (let i = 0; i < 80; i += 1) {
      try {
        const h = await reqJson('GET', '/health')
        if (h.status === 200 && h.json?.ok === true) { ready = true; break }
      } catch {}
      await new Promise(r => setTimeout(r, 100))
    }
    assert.equal(ready, true, `Isolated bridge failed to start: ${stderr}`)
    const cv = await reqJson('POST', '/v1/vpc/sessions', {
      vpcId: 'vpc:r1220-fx-bridge',
      label: 'R1220 Bridge',
      agentProfileId: 'r1220-agent',
      computeAccount: 'local:r1220',
      lease: { allowTools: ['desk_inspect'], allowPaths: [], allowBoardIds: ['board-pub'] },
    })
    assert.equal(cv.status, 201)
    await fn({ reqJson })
  } finally {
    try { child.kill('SIGTERM') } catch {}
    await new Promise(resolve => {
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} resolve() }, 2000)
      child.once('exit', () => { clearTimeout(timer); resolve() })
    })
    try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch {}
  }
}

// Submit entire bodies to desk/current. Snapshot windows carry titles and references, not the 100k body.
// Repeat pages in batches below the smallest response cap; preserve each actual ID except fixture placeholders.
test('HTTP public output: all three corpora, four isolated routes', async () => {
  const entries = []
  for (const cases of Object.values(groups)) {
    for (const [, cards] of cases) {
      for (const card of cards) {
        const id = ['x', 'item', 'p', 'q'].includes(card.id) ? `fixture-${entries.length}` : card.id
        entries.push({ ...card, id, boardId: 'board-pub' })
      }
    }
  }
  await withBridge(async ({ reqJson }) => {
    // The current desk needs just one copy of a repeated page record.
    const cards = [...new Map(entries.map(c => [c.id, c])).values()]
    const state = { agenda: { id: 'board-pub', title: 'Pub' }, cards }
    const put = await reqJson('PUT', '/v1/desk/current', { parentGeneration: null, reason: 'explicit', state })
    assert.equal(put.status, 201)
    for (let at = 0; at < entries.length; at += 40) {
      const windows = entries.slice(at, at + 40).map(c => ({ ...c, board: 'Pub', visibleText: undefined }))
      const posted = await reqJson('POST', '/v1/screen/snapshot', { activeBoard: 'Pub', windows })
      assert.equal(posted.status, 200)
      const [snap, brief, desk, vpc] = await Promise.all([
        reqJson('GET', '/v1/screen/snapshot'), reqJson('GET', '/v1/brief/context'), reqJson('GET', '/v1/desk/inspect'),
        reqJson('POST', '/v1/vpc/sessions/vpc%3Ar1220-fx-bridge/feed', { tool: 'desk_inspect', leaseRevision: 1, params: {} }),
      ])
      for (const result of [snap, brief, desk, vpc]) assert.equal(result.status, 200)
      const visible = windows.filter(w => !w.opaque).map(c => ({ cardId: c.id, title: c.title.slice(0, 120) }))
      assert.deepEqual(snap.json.snapshot.windows.map(w => ({ cardId: w.id, title: w.title })), visible, `snapshot ${at}`)
      // The three context routes independently restrict ID characters and strip smuggled control characters.
      const pairs = list => list.map(c => [c.cardId, c.title])
      const expected = pairs(sanitizeCanvasContext({ cards: visible }).cards)
      assert.ok(expected.length)
      assert.deepEqual(pairs(brief.json.cards), expected, `brief ${at}`)
      assert.deepEqual(pairs(desk.json.cards), expected, `desk ${at}`)
      assert.deepEqual(pairs(vpc.json.feed.data.cards), expected, `VPC ${at}`)
    }
  })
})
