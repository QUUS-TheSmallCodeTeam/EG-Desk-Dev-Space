import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { blindDeskInput, readBlindDeskCommand, serveBlindDesk } from './egdesk-blind-desk.mjs'

test('좌표·키 입력만 허용하고 동작 전에 본 기대와 나중에 확인한 결과를 기록할 수 있다', () => {
  const click = readBlindDeskCommand('click 20 30 | {"expect":"보드 목록이 열린다","candidates":["보드"]}')
  assert.deepEqual(click.values, [20, 30])
  assert.equal(click.metadata.expect, '보드 목록이 열린다')
  assert.equal(blindDeskInput(readBlindDeskCommand('double-click 20 30')).actions.filter(action => action.type === 'pointerDown').length, 2)
  assert.equal(blindDeskInput(readBlindDeskCommand('key Cmd+z')).actions.length, 4)
  assert.equal(readBlindDeskCommand('key Cmd+z').name, 'Cmd+z')
  assert.equal(blindDeskInput(readBlindDeskCommand('type "한글 입력"')).actions[0].value, '한')
  assert.equal(blindDeskInput(readBlindDeskCommand('wheel 20 30 0 -40')).actions[0].deltaY, -40)
  assert.equal(readBlindDeskCommand('look | {"actual":"보드 목록이 열렸다","match":"same"}').metadata.match, 'same')
  assert.deepEqual(readBlindDeskCommand('again "/자리/둘째 날/T16/run" 1280 800'), { action: 'again', run: '/자리/둘째 날/T16/run', width: 1280, height: 800 })
  for (const input of ['eval 1', 'click #selector', 'start /outside', 'again T16', 'again "T16"', 'again "/자리/T16" 10 10', 'drag 10 20 30', 'key Surprise',
    'click 20 30 | {"actual":"before"}', 'look | {"candidates":[]}', 'look | {"returnSteps":-1}']) {
    assert.throws(() => readBlindDeskCommand(input), input)
  }
})

test('출력은 매번 PNG 경로 한 줄이며 입력·측정 기록과 종료 확인은 다른 폴더에 쓴다', async t => {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-seen-test-')))
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  const artifacts = path.join(parent, 'run')
  const input = new PassThrough()
  const output = new PassThrough()
  const errors = new PassThrough()
  let typed = '', stdout = '', finished = 0, stopped = 0, asked
  output.on('data', chunk => { stdout += chunk })
  const png = Buffer.from('89504e470d0a1a0a', 'hex'), caret = Buffer.concat([png, Buffer.from('caret')])
  const table = { key: 'table', name: '표', kind: 'card', agent: true, inside: { view: { x: 0, y: 0, w: 400, h: 300 }, reach: { x: 0, y: 0, w: 400, h: 100 }, shown: [{ x: 0, y: 0, w: 400, h: 100 }], line: 20 } }
  // 입력칸 하나와, 상자가 없는 빈 책상이 있는 화면이다. 입력칸을 누른 뒤에는 커서가 있다.
  const f = {
    callChrome: async (fn, _, point) => fn.name === 'readScale' ? { vw: 1440, vh: 900, zoom: 1, browserZoom: 1 }
      : fn.name === 'visibleControls' ? ['메모 본문', '메모 닫기']
      : fn.name === 'drawCaret' ? (typed ? caret.toString('base64') : null)
      : fn.name === 'readInsides' ? { zoom: 1, browserZoom: 1, places: [table], desk: { cards: [] } }
        : fn.name === 'hitMap' && point.x < 100 ? { x: 20, y: 20, rows: Array(40).fill('1'.repeat(40)), label: '메모 본문', neighbors: [] } : null,
    send: async (method, args) => {
      if (method === 'WebDriver:PerformActions') typed += args.actions[0].actions[0].value ?? ''
      return { value: png.toString('base64') }
    },
  }
  const done = serveBlindDesk({ input, output, errors, artifacts, events: new EventEmitter(),
    oneMinuteLoad: () => 15, version: () => ({ commit: 'aaaaaaa', at: '2026-12-29T22:20:28+09:00', edited: 0 }), boot: async options => { asked = options; return { firefox: f, teardown: async () => { finished++ } } }, switches: ['EGDESK_BOARD_AGENTS'],
    seed: async () => ({ stop: async () => { stopped++ } }),
  })
  input.end(['start review 1440 900',
    'click 40 40 | {"expect":"커서가 생긴다","candidates":["메모 본문"]}', 'look | {"actual":"생겼다","match":"same"}',
    'type 가 | {"expect":"글자가 보인다"}', 'look | {"actual":"보인다","match":"same","kept":["글"],"returnSteps":1}',
    'click 640 40 | {"expect":"편집이 끝난다","candidates":["빈 책상"]}', 'look | {"actual":"끝났다","match":"same"}',
    'wheel 640 400 0 120 | {"expect":"아래가 보인다"}', 'stop', ''].join('\n'))
  assert.equal(await done, 0)
  assert.deepEqual([typed, stopped, finished], ['가', 1, 1])
  const shots = stdout.trimEnd().split('\n')
  assert.deepEqual(shots, [1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => path.join(artifacts, 'screens', '00' + i + '.png')))
  assert.ok(shots.every(file => fs.statSync(file).mode & 0o077 ? false : true))
  // 글을 쓰는 동안의 그림에는 커서를 덧그린 것이 남는다.
  assert.deepEqual([shots[0], shots.at(-1)].map(file => fs.readFileSync(file)), [png, caret])
  const rows = fs.readFileSync(path.join(artifacts, 'observations/actions.jsonl'), 'utf8').trimEnd().split('\n').map(JSON.parse)
  // 다른 일로 바쁜 컴퓨터에서도 열리고, 얼마나 바빴는지, 어느 때의 화면인지, 어느 화면 스위치를 켰는지가 남는다.
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(artifacts, 'observations/run.json'), 'utf8')), { scene: 'review', width: 1440, height: 900, load: 15, version: { commit: 'aaaaaaa', at: '2026-12-29T22:20:28+09:00', edited: 0 }, switches: ['EGDESK_BOARD_AGENTS'] })
  assert.deepEqual(asked.switches, ['EGDESK_BOARD_AGENTS'])
  assert.equal(asked.fixtureAccount, false)
  assert.equal(rows[0].match, 'same')
  assert.deepEqual(rows[2].kept, ['글'])
  // 써 보는 쪽이 따로 적지 않아도 한 회차에서 여섯 갈래의 숫자가 나온다.
  const { outcome, motion, usage } = JSON.parse(fs.readFileSync(path.join(artifacts, 'observations/metrics.json'), 'utf8'))
  assert.deepEqual([outcome.missed, outcome.back, outcome.stuck, outcome.ambiguous], [0, 0, 0, 0])
  // 마지막 걸음은 누르고 나서 본 것을 적지 않았다. '모르겠음'으로 세지 않는다.
  assert.deepEqual(outcome.matches, { same: 3, different: 0, unknown: 0, unanswered: 1 })
  assert.deepEqual([motion.counts.click, motion.counts.key, motion.switches, motion.klmSeconds], [2, 2, 2, 3.96])
  assert.deepEqual([motion.distancePx, motion.unboxed], [600, 1])
  assert.deepEqual(usage, [{ id: '메모 본문', seen: 2, used: 1 }, { id: '메모 닫기', seen: 2, used: 0 }])
  // 책상을 닫으면 AI와 앱이 놓은 것의 빈자리도 저절로 나온다.
  const { places } = JSON.parse(fs.readFileSync(path.join(artifacts, 'observations/space.json'), 'utf8'))
  assert.deepEqual(places.map(({ name, shot, empty }) => [name, shot, empty.h]), [['표', '001.png', 200]])
  assert.doesNotMatch(stdout, /selector|metrics|observations|cardId|space/)
})

test('글을 쓰는 중에 AI가 끼어드는 책상에서는 남은 것이 저절로 적히고, 화면에 없는 단축키로 간 걸음이 따로 남는다', async t => {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-cut-test-'))), artifacts = path.join(parent, 'run')
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  const input = new PassThrough(), output = new PassThrough().resume(), png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'), happened = []
  // 처음에는 커서가 어느 칸에도 없고, 메모를 누르면 생긴다.
  const desk = { field: null, text: '오늘 할 일', caret: 6, view: { zoom: 1, x: 0, y: 0, scroll: 0 }, open: 9, cards: { 'memo-1': [10, 20, 200, 160] } }
  const firefox = {
    callChrome: async (fn, name) => fn.name === 'readScale' ? { vw: 1440, vh: 900, zoom: 1, browserZoom: 1 } : fn.name === 'readPlace' ? structuredClone(desk)
      : fn.name === 'readShortcut' ? { keys: name, shown: false } : fn.name === 'visibleControls' ? [] : fn.name === 'readInsides' ? { zoom: 1, browserZoom: 1, places: [], desk: { cards: [] } } : null,
    send: async (method, args) => {
      if (method === 'WebDriver:PerformActions' && args.actions[0].id !== 'keyboard') desk.field = 'memo-1'
      else if (method === 'WebDriver:PerformActions') {
        const typed = args.actions[0].actions.filter(({ type }) => type === 'keyDown').map(({ value }) => value).join('')
        happened.push(typed)
        if (desk.field && !typed.includes('z')) { desk.text += typed; desk.caret += typed.length }
      }
      return { value: png }
    },
  }
  const midway = { by: 'AI가 표를 놓고 승인을 물음', run: async () => { happened.push('끼어듦'); desk.open = 6 } }
  const done = serveBlindDesk({ input, output, errors: new PassThrough().resume(), artifacts, events: new EventEmitter(), boot: async options => {
    assert.equal(options.fixtureAccount, true)
    return { firefox, teardown: async () => {} }
  }, seed: async () => ({ stop: async () => {}, midway }) })
  input.end(['start interrupted', 'type 허공 | {"expect":"글자가 보인다"}', 'click 40 40 | {"expect":"커서가 생긴다"}', 'type 가 | {"expect":"글자가 보인다"}', 'type 나다라마 | {"expect":"글자가 보인다"}', 'look | {"actual":"보인다","match":"same"}', 'type 바사 | {"expect":"글자가 보인다"}', 'key Cmd+z | {"expect":"지워진다"}', 'stop', ''].join('\n'))
  assert.equal(await done, 0)
  // 커서가 없으면 쓰던 글이 없고, 한 글자만 칠 때는 끼어들 틈이 없다. 그때는 다음 문장을 기다린다. 끼어드는 것은 한 번뿐이다.
  assert.deepEqual(happened.slice(0, 6), ['허공', '가', '나다', '끼어듦', '라마', '바사'])
  const rows = fs.readFileSync(path.join(artifacts, 'observations/actions.jsonl'), 'utf8').trimEnd().split('\n').map(JSON.parse)
  assert.deepEqual(rows.map(({ seq, kind }) => [seq, kind]), [[1, 'key'], [2, 'click'], [3, 'key'], [4, 'key'], [5, 'interrupt'], [6, 'key'], [7, 'key']])
  assert.deepEqual([rows[3].match, rows[3].cut], ['same', undefined], '본 것은 끼어든 줄이 아니라 글을 친 걸음에 적힌다')
  const { by, kept, lost, covered, shot } = rows[4]
  assert.deepEqual({ by, kept, lost, covered, shot }, { by: midway.by, kept: ['쓰던 칸', '쓰던 글', '커서 자리', '보던 자리', '놓여 있던 카드', '이어 친 글'], lost: [], covered: true, shot: '005.png' })
  assert.deepEqual(rows.map(row => row.shortcut), [undefined, undefined, undefined, undefined, undefined, undefined, { keys: 'Cmd+z', shown: false }])
  assert.doesNotMatch(JSON.stringify(rows), /오늘 할 일/, '쓰던 글 자체는 기록에 남기지 않는다')
  const { outcome, interruptions } = JSON.parse(fs.readFileSync(path.join(artifacts, 'observations/metrics.json'), 'utf8'))
  assert.deepEqual([outcome.offScreen, interruptions.length, interruptions[0].by], [1, 1, midway.by])
})

test('stop으로 닫은 책상은 남아서 같은 크기로 다시 열리고, 다시 켠 화면에서 달라진 것이 저절로 적힌다', async t => {
  const parent = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-again-test-'))), at = name => path.join(parent, name)
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64'), asked = []
  const memo = (id, text) => ({ id, type: 'memo', geometry: { x: 1, y: 2, width: 3, height: 4 }, runtimeState: { text } })
  const folders = { tempRoot: at('egdesk-qa-desk-one'), profile: at('egdesk-chat-test-one') }
  const boot = async options => {
    asked.push(options)
    for (const dir of [path.join(folders.tempRoot, 'bridge-data'), folders.profile]) fs.mkdirSync(dir, { recursive: true })
    const firefox = { callChrome: async fn => fn.name === 'deskNow' ? { cards: [memo('a', '일정 메모')] } : fn.name === 'readInsides' ? { zoom: 1, browserZoom: 1, places: [], desk: { cards: [] } } : null, send: async () => ({ value: png }) }
    return { firefox, teardown: async keep => { keep?.(folders); for (const dir of Object.values(folders)) fs.rmSync(dir, { recursive: true }) } }
  }
  const use = async (name, lines, more = {}) => {
    const input = new PassThrough(), output = new PassThrough().resume(), errors = new PassThrough().setEncoding('utf8')
    const done = serveBlindDesk({ input, output, errors, artifacts: at(name), events: new EventEmitter(), boot, seed: async () => ({ stop: async () => {}, web: 0 }), ...more })
    input.end(lines.join('\n') + '\n')
    return [await done, errors.read()]
  }
  const seen = (name, file) => JSON.parse(fs.readFileSync(at(`${name}/observations/${file}`), 'utf8'))

  assert.deepEqual(await use('day', ['start messy 1280 800', 'stop'], { switches: ['EGDESK_BOARD_AGENTS'] }), [0, null])
  assert.deepEqual([asked[0].closed, asked[0].resetCameraToUnity], [null, true])
  fs.writeFileSync(at('day/observations/desk-end.json'), JSON.stringify({ cards: [memo('a', '일정 메모\n오후 2시'), memo('b', '공방 방문')] }))
  // 크기와 켜 둔 화면 스위치는 다시 적지 않아도 어제 것이고, 책상을 새로 차리지 않는다.
  assert.deepEqual(await use('next', [`again ${JSON.stringify(at('day'))}`, 'stop'], { seed: () => assert.fail('책상을 새로 차렸다') }), [0, null])
  const { width, height, switches, resetCameraToUnity, closed } = asked[1]
  assert.deepEqual([width, height, switches, resetCameraToUnity, closed.profile], [1280, 800, ['EGDESK_BOARD_AGENTS'], false, folders.profile])
  assert.deepEqual([seen('next', 'run.json').scene, seen('next', 'run.json').again], ['messy', at('day')])
  assert.deepEqual(seen('next', 'again.json'), { cards: 2, missing: ['공방 방문'], added: [], moved: [], rewritten: ['일정 메모'], view: null, apart: [] })
  assert.ok(fs.existsSync(at('next/kept/kept.json')), '다음 날 닫은 것도 그 다음 날 다시 열 수 있다')

  // 닫지 않고 끝난 책상은 남지 않고, 까닭을 말하고 바로 끝난다.
  await use('left', ['start messy'])
  assert.equal(fs.existsSync(at('left/kept')), false)
  assert.deepEqual(await use('none', [`again ${JSON.stringify(at('left'))}`, 'look']), [1, '이 폴더에는 다시 열 책상이 없습니다. stop으로 닫은 책상의 폴더를 적어 주세요.\n'])
  assert.deepEqual([asked.length, fs.existsSync(at('none'))], [3, false])
})
