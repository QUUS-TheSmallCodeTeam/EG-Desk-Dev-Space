import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { closedDesk, keepDesk, whatChanged } from './egdesk-tryout-again.mjs'
import { startFixtureServer } from './real-window-qa/fixture-server.mjs'

const write = (at, text) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text) }
const read = at => fs.readFileSync(at, 'utf8')

test('닫은 책상은 있던 자리에 같은 자료로 다시 놓이고, 저장된 때는 어제 저녁이며, 몇 번이고 다시 열린다', async t => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'again-'))), at = name => path.join(home, name), { TMPDIR } = process.env
  t.after(() => { process.env.TMPDIR = TMPDIR; if (TMPDIR === undefined) delete process.env.TMPDIR; fs.rmSync(home, { recursive: true, force: true }) })
  const tempRoot = at('t/egdesk-qa-desk-one'), profile = at('t/egdesk-chat-test-one'), run = at('T16/run')
  fs.mkdirSync(run, { recursive: true })
  // 하루를 쓴 책상. 화면 파일과 시험 표식은 다시 켤 때 새로 놓이므로 남기지 않는다.
  write(path.join(tempRoot, 'bridge-data/web-example/index.html'), '시연 안내')
  fs.mkdirSync(path.join(tempRoot, 'bridge-data/desk'))
  const db = new DatabaseSync(path.join(tempRoot, 'bridge-data/desk/desk-one.sqlite'))
  db.exec('CREATE TABLE desk_generations(generation INTEGER, created INTEGER, window_start INTEGER); CREATE TABLE board_revisions(created INTEGER); CREATE TABLE boards(created INTEGER, updated INTEGER)')
  db.exec(`INSERT INTO desk_generations VALUES (1, ${Date.now()}, ${Date.now()})`)
  db.close()
  for (const [name, text] of Object.entries({ 'prefs.js': '어제의 책상', 'storage/one': '어제의 글', 'user.js': '어제의 주소', 'chrome/desk.js': '어제의 화면', 'qa-fixtures/manifest.json': '어제의 표식', 'cache2/one': '임시', 'security_state/list': '내려받은 목록', 'storage/permanent/list': '내려받은 목록', '.egdesk-mark': '어제의 표식' })) write(path.join(profile, name), text)
  const web = await startFixtureServer({ dir: path.join(tempRoot, 'bridge-data/web-example'), port: 0 })
  await web.stop()

  assert.throws(() => closedDesk(run), /다시 열 책상이 없습니다/)
  keepDesk(run, { tempRoot, profile }, { scene: 'messy', width: 1280, height: 800, switches: ['EGDESK_BOARD_AGENTS'], web: web.port })
  assert.deepEqual(fs.readdirSync(path.join(run, 'kept/profile'), { recursive: true }).sort(), ['prefs.js', 'storage', 'storage/one'])
  assert.throws(() => closedDesk(run), /지금 열려 있습니다/, '끄기 전에는 같은 자리에 또 열지 않는다')

  for (let day = 0; day < 2; day++) {
    for (const folder of [tempRoot, profile]) fs.rmSync(folder, { recursive: true, force: true })
    const closed = closedDesk(run)
    assert.deepEqual([closed.scene, closed.width, closed.height, closed.switches, closed.saved], ['messy', 1280, 800, ['EGDESK_BOARD_AGENTS'], null])
    assert.equal(closed.layData(), tempRoot)
    assert.equal(os.tmpdir(), at('t'), '시험 프로필은 임시 폴더 바로 아래에 있어야 받아 준다')
    const laid = new DatabaseSync(path.join(tempRoot, 'bridge-data/desk/desk-one.sqlite'), { readOnly: true }), { created } = laid.prepare('SELECT created FROM desk_generations').get()
    laid.close()
    const evening = new Date()
    evening.setDate(evening.getDate() - 1)
    assert.equal(new Date(created).toDateString(), evening.toDateString())
    const fresh = at('t/egdesk-chat-test-new')
    for (const [name, text] of Object.entries({ 'user.js': '오늘의 주소', 'chrome/desk.js': '오늘의 화면', 'qa-fixtures/manifest.json': JSON.stringify({ profile: fresh }), '.egdesk-mark': '오늘의 표식' })) write(path.join(fresh, name), text)
    assert.equal(closed.moveProfile(fresh), profile)
    assert.equal(fs.existsSync(fresh), false)
    await closed.layProfile()
    assert.deepEqual(['prefs.js', 'storage/one', 'user.js', 'chrome/desk.js', '.egdesk-mark'].map(name => read(path.join(profile, name))), ['어제의 책상', '어제의 글', '오늘의 주소', '오늘의 화면', '오늘의 표식'])
    assert.deepEqual(JSON.parse(read(path.join(profile, 'qa-fixtures/manifest.json'))), { profile })
    // 책상에 남은 웹 페이지 카드의 주소가 그대로 열린다.
    assert.equal(await (await fetch(`http://127.0.0.1:${web.port}/index.html`)).text(), '시연 안내')
    await closed.stop()
  }
})

test('다시 켠 화면에서 사라진 것, 새로 생긴 것, 자리와 글이 달라진 것, 폴더와 끊긴 것을 이름으로 가르고, 보던 자리가 옮겨진 것도 적는다', () => {
  const card = (id, text, x = 0) => ({ id, type: 'memo', geometry: { x, y: 0, width: 100, height: 100, zIndex: 1 }, runtimeState: { text } })
  const before = { cards: [card('a', '공방 방문\n견본 상자'), card('b', '일정 메모\n오후 2시'), card('c', '남긴 글'), { ...card('w'), type: 'browser', runtimeState: { title: '공방 방문 안내' } }, { id: 'd', type: 'file', geometry: { x: 1, y: 1, width: 9, height: 9 }, runtimeState: { root: { name: '견본 자료' }, name: '방문 준비.txt' } }] }
  const same = { cards: 5, missing: [], added: [], moved: [], rewritten: [], view: null, apart: [] }, seen = (x, zoom = 1) => ({ ...before, desk: { pan: { x, y: 0 }, zoom } })
  assert.deepEqual(whatChanged(before, before), same)
  assert.deepEqual(whatChanged(before, { ...before, apart: ['d'] }), { ...same, apart: ['방문 준비.txt'] })
  assert.deepEqual(whatChanged(seen(0), seen(0.2)), same)
  assert.deepEqual(whatChanged(seen(0), seen(-74, 0.8)), { ...same, view: { from: { x: 0, y: 0, zoom: 1 }, to: { x: -74, y: 0, zoom: 0.8 } } }, '카드가 제자리여도 책상이 밀렸으면 그대로가 아니다')
  assert.deepEqual(whatChanged(before, { cards: [card('a', '공방 방문\n견본 상자', 0.3), card('b', '일정 메모'), card('c', '남긴 글', 40), card('e', '모르는 글')] }),
    { ...same, missing: ['공방 방문 안내', '방문 준비.txt'], added: ['모르는 글'], moved: ['남긴 글'], rewritten: ['일정 메모'] })
  for (const pair of [[null, before], [before, null]]) assert.equal(whatChanged(...pair), null, '못 읽었으면 그대로라고 하지 않는다')
})
