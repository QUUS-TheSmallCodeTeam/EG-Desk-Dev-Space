// 결과가 크다는 이유로 통째로 오류가 되거나 가운데가 말없이 빠지지 않는지. 처음 말과 이어서 보낸 말을 모두 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { desk } from './egdesk-r1224-tool-results.fixture.mjs'
import { createCommandRunner } from './egdesk-command-runner.mjs'
import { OWN_TOOLS_INSTRUCTIONS } from './egdesk-own-tools-isolation.mjs'

const line = i => `${i}번째 줄: 12월 "배차" 정산 확인 자료입니다. 거래처와 금액을 맞춰 봅니다.`
const korean = n => Array.from({ length: n }, (_, i) => line(i + 1)).join('\n') + '\n'
const fits = (answer, what) => assert.ok(answer.size <= answer.limit, `${what}: ${answer.size} / ${answer.limit}`)

for (const engine of ['claude', 'codex']) test(`${engine}: 파일을 크게 고쳐도 고쳐졌다는 말과 되돌릴 번호가 오고, 덮어쓸 때의 물음이 온다`, async t => {
  const d = desk(t, { engine })
  for (const [turn, said] of ['첫 말', '이어서 보낸 말'].entries()) {
    await d.say(said)
    const name = `정산-${turn}.md`, rows = engine === 'claude' ? 300 : 900
    const made = await d.act('egdesk_edit_file', { path: name, mode: 'write', content: korean(rows) })
    assert.equal(made.isError, false, `${said}: ${made.text.slice(0, 300)}`)
    assert.deepEqual([made.body.status, made.body.kind, made.body.path, made.body.truncated], ['edited', 'create', name, true], said)
    assert.match(made.body.editId, /^edit-\d+$/)
    assert.match(made.body.diff, /1번째 줄/, '바뀐 내용은 앞부분이 온다')
    assert.match(made.body.note, /egdesk_read_file/, '줄였다고 말하고 나머지를 읽는 길을 준다')
    assert.equal(made.text.includes('\uFFFD'), false)
    fits(made, '새 파일')
    assert.equal(readFileSync(path.join(d.root, name), 'utf8'), korean(rows))
    const asked = await d.act('egdesk_edit_file', { path: name, mode: 'write', content: korean(rows + 100).replaceAll('배차', '배송') })
    assert.equal(asked.isError, false, `${said}: ${asked.text.slice(0, 300)}`)
    assert.deepEqual([asked.body.status, asked.body.next, asked.body.kind, asked.body.written, asked.body.truncated], ['needs_person', 'ask_user_in_chat', 'overwrite', false, true], said)
    assert.ok(asked.body.reasons.length > 0 && asked.body.options.length > 0, '무엇을 고를 수 있는지도 온다')
    assert.doesNotMatch(asked.body.note, /egdesk_read_file/, '아직 쓰지 않은 내용은 파일을 읽어도 없다')
    fits(asked, '덮어쓰기')
    assert.equal(readFileSync(path.join(d.root, name), 'utf8'), korean(rows), '묻는 동안 파일은 그대로다')
    const undone = await d.act('egdesk_undo_edit', { editId: made.body.editId })
    assert.equal(undone.body.status, 'undone', '받은 번호로 되돌린다')
    await d.finish()
  }
})

for (const engine of ['claude', 'codex']) test(`${engine}: 긴 명령을 돌리면 끝난 값과 시험 요약이 오고 출력은 끝부분이 남는다`, async t => {
  const d = desk(t, { engine, runner: async () => ({ exitCode: 1, durationMs: 40, stderr: '경고: 오래된 설정입니다\n'.repeat(300),
    stdout: `${korean(700)}# tests 12\n# pass 11\n# fail 1\nℹ tests 12\nℹ pass 11\nℹ fail 1\n끝에서 멈췄습니다\n` }) })
  for (const said of ['첫 말', '이어서 보낸 말']) {
    await d.say(said)
    const ran = await d.act('egdesk_run_command', { command: 'npm test' })
    assert.equal(ran.isError, false, `${said}: ${ran.text.slice(0, 300)}`)
    assert.deepEqual([ran.body.status, ran.body.exitCode, ran.body.truncated], ['ran', 1, true], said)
    assert.deepEqual([ran.body.tests?.passed, ran.body.tests?.failed], [11, 1])
    assert.match(ran.body.stdout, /끝에서 멈췄습니다\n$/, '출력의 끝이 남는다')
    assert.match(ran.body.stderr, /경고: 오래된 설정입니다\n$/)
    assert.match(ran.body.note, /last part/)
    fits(ran, '명령')
    await d.finish()
  }
  assert.deepEqual(d.ran, ['npm test', 'npm test'], '한 말에 한 번씩만 돌았다')
})

/** 다리에서 쓰는 실행기 그대로에, 정한 글을 찍고 정한 대로 끝나는 가짜 프로그램. */
const printing = (text, { code = 0, signal = null } = {}) => createCommandRunner({ env: {}, spawn: () => {
  const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true })
  setImmediate(() => { child.stdout.end(text); child.stdout.on('end', () => child.emit('close', code, signal)) })
  return child
} })

for (const engine of ['claude', 'codex']) for (const [what, rows] of [['한글 900줄', korean(900)], ['영어 900줄', Array.from({ length: 900 }, (_, i) => `row ${i + 1}: delivery settled, customer and amount checked`).join('\n') + '\n']]) test(`${engine}: 명령의 긴 출력에서 빠진 데가 있으면 빠졌다고 말한다: ${what}`, async t => {
  const d = desk(t, { engine, runner: printing(rows) })
  await d.say('첫 말')
  const ran = await d.act('egdesk_run_command', { command: 'node list.mjs' })
  assert.deepEqual([ran.isError, ran.body.status, ran.body.exitCode], [false, 'ran', 0])
  assert.doesNotMatch(ran.body.stdout, /450번째 줄|row 450:/, '가운데는 오지 않았다')
  assert.match(ran.body.stdout, /900번째 줄|row 900:/)
  assert.equal(ran.body.truncated, true)
  assert.match(ran.body.note, /part of it is missing/)
  assert.match(ran.body.note, /narrower command/, '빠진 데를 보는 길을 준다')
  fits(ran, what)
})

test('명령의 출력이 다 들어갔으면 빠졌다고 말하지 않는다', async t => {
  const d = desk(t, { engine: 'codex', runner: printing(korean(100)) })
  await d.say('첫 말')
  const ran = await d.act('egdesk_run_command', { command: 'node list.mjs' })
  assert.deepEqual([ran.body.stdout, ran.body.truncated, ran.body.note], [korean(100), false, undefined])
})

for (const engine of ['claude', 'codex']) test(`${engine}: 시간이 넘어 중간에 끝난 명령은 끝까지 돌았다고 말하지 않는다`, async t => {
  let long = true
  const d = desk(t, { engine, runner: async () => ({ exitCode: null, signal: 'SIGTERM', timedOut: true, durationMs: 120000, stdout: long ? korean(700) : '3개째 옮기는 중\n', stderr: '' }) })
  await d.say('첫 말')
  for (const size of ['긴 출력', '짧은 출력']) {
    long = size === '긴 출력'
    const ran = await d.act('egdesk_run_command', { command: `node move.mjs ${long ? 1 : 2}` })
    assert.deepEqual([ran.isError, ran.body.status, ran.body.timedOut, ran.body.truncated], [false, 'ran', true, long], size)
    assert.match(ran.body.note, /time limit/, size)
    assert.match(ran.body.note, /partway/, size)
    assert.doesNotMatch(ran.body.note, /not cut short|do not run it again/, `${size}: 끊긴 명령을 끊기지 않았다고 하지 않는다`)
    if (long && engine === 'claude') assert.match(ran.body.note, /last part/) // Codex에는 실행기가 남긴 끝 12,000자가 그대로 들어간다
    fits(ran, size)
  }
})

test('사람이 멈춘 명령의 긴 출력에도 끝까지 돌았다는 말이 붙지 않는다', async t => {
  const d = desk(t, { runner: async () => ({ exitCode: null, signal: 'SIGTERM', aborted: true, timedOut: false, durationMs: 900, stdout: korean(700), stderr: '' }) })
  await d.say('첫 말')
  const ran = await d.act('egdesk_run_command', { command: 'npm test' })
  assert.deepEqual([ran.body.status, ran.body.truncated], ['stopped', true])
  assert.match(ran.body.note, /last part/)
  assert.doesNotMatch(ran.body.note, /not cut short/)
})

for (const engine of ['claude', 'codex']) for (const [how, end] of [['신호로 죽음', { code: null, signal: 'SIGKILL' }], ['이어 돌리던 것 하나가 죽음', { code: 137 }]]) test(`${engine}: 도중에 죽은 명령은 끝까지 돌았다고 말하지 않는다: ${how}`, async t => {
  let text = ''
  const d = desk(t, { engine, runner: input => printing(text, end)(input) })
  await d.say('첫 말')
  for (const [size, said] of [['긴 출력', korean(700)], ['짧은 출력', '3개째 옮기는 중\n']]) {
    text = said
    const ran = await d.act('egdesk_run_command', { command: `node convert.mjs ${size === '긴 출력' ? 1 : 2}` })
    assert.deepEqual([ran.isError, ran.body.status, ran.body.exitCode, ran.body.signal], [false, 'ran', end.code, end.signal], size)
    assert.match(ran.body.note, /ended partway/, size)
    assert.match(ran.body.note, /half done/, size)
    assert.doesNotMatch(ran.body.note, /not cut short|Look again/, `${size}: 다 돌았으니 다시 돌리지 말라고도, 그냥 다시 돌리라고도 하지 않는다`)
    fits(ran, size)
  }
})

for (const engine of ['claude', 'codex']) test(`${engine}: 없는 폴더에서 돌리려던 명령은 돌았다고 하지 않고, 폴더가 없다고 말한다`, async t => {
  const d = desk(t, { engine, runner: createCommandRunner({ env: {}, spawn }) }) // 진짜로 시작해 본다: 폴더가 없어 아무것도 시작되지 않는다
  await d.say('첫 말')
  writeFileSync(path.join(d.root, '메모.md'), '하나\n')
  for (const [cwd, why] of [['없는폴더', /does not exist/], ['메모.md', /is not a folder/]]) {
    const ran = await d.act('egdesk_run_command', { command: 'pwd', cwd })
    assert.deepEqual([ran.isError, ran.body.status, ran.body.executed, ran.body.exitCode], [false, 'not_started', false, undefined], cwd)
    assert.match(ran.body.note, /Nothing was run/)
    assert.match(ran.body.note, why)
    assert.ok(ran.body.note.includes(cwd), '어느 폴더인지 말한다')
  }
  mkdirSync(path.join(d.root, '있는폴더'))
  const ran = await d.act('egdesk_run_command', { command: 'pwd', cwd: '있는폴더' })
  assert.deepEqual([ran.body.status, ran.body.exitCode], ['ran', 0])
  assert.match(ran.body.stdout.normalize('NFC'), /있는폴더\n$/)
})

test('짧은 결과는 전과 같은 글로 온다', async t => {
  const d = desk(t, { runner: async () => ({ exitCode: 0, stdout: 'ok\n', stderr: '', durationMs: 5 }) })
  await d.say('첫 말')
  const ran = await d.act('egdesk_run_command', { command: 'true' })
  assert.deepEqual([ran.body.stdout, ran.body.truncated, ran.body.note], ['ok\n', false, undefined])
  const made = await d.act('egdesk_edit_file', { path: 'a.md', mode: 'write', content: '하나\n' })
  assert.deepEqual([made.body.status, made.body.truncated, made.body.note], ['edited', false, undefined])
})

for (const engine of ['claude', 'codex']) test(`${engine}: 긴 파일은 나누어 읽고, 다음에 읽을 줄을 따라가면 빠진 줄이 없다`, async t => {
  const d = desk(t, { engine })
  // 한 줄이 아주 긴 것, 따옴표와 역슬래시가 많은 것, 그림 글자가 섞인 것도 같은 파일 안에 둔다
  const source = `${korean(900)}${'"\\'.repeat(900)}\n${'한'.repeat(1990)}\n${'🙂'.repeat(900)}\n${korean(300)}마지막 줄`
  writeFileSync(path.join(d.root, '긴 자료.md'), source)
  for (const said of ['첫 말', '이어서 보낸 말']) {
    await d.say(said)
    const got = []
    let offset = 1, pages = 0
    while (offset) {
      const page = await d.act('egdesk_read_file', { path: '긴 자료.md', offset, limit: 2000 })
      assert.equal(page.isError, false, `${said}: ${page.text.slice(0, 300)}`)
      fits(page, `${offset}번째 줄부터`)
      const rows = page.body.content.split('\n')
      assert.equal(rows[0].startsWith(`${offset}: `), true)
      got.push(...rows.map(row => row.replace(/^\d+: /, '')))
      assert.equal(page.body.next ?? source.split('\n').length + 1, got.length + 1, '다음 줄은 받은 줄 바로 다음이다')
      if (page.body.next) assert.equal(page.body.stoppedBy, 'bytes')
      offset = page.body.next
      assert.ok(++pages < 100)
    }
    assert.equal(got.join('\n'), source, said)
    await d.finish()
  }
})

for (const engine of ['claude', 'codex']) test(`${engine}: 찾은 줄이 많으면 들어가는 만큼 주고, 더 있다고 말한다`, async t => {
  const d = desk(t, { engine })
  writeFileSync(path.join(d.root, '자료.md'), Array.from({ length: 150 }, (_, i) => `${i + 1} 배차 ${'정산 '.repeat(120)}`).join('\n'))
  mkdirSync(path.join(d.root, '작은 폴더'))
  writeFileSync(path.join(d.root, '작은 폴더', '메모.md'), '둘째 배송\n')
  for (const said of ['첫 말', '이어서 보낸 말']) {
    await d.say(said)
    const found = await d.act('egdesk_search_files', { pattern: '배차' })
    assert.equal(found.isError, false, `${said}: ${found.text.slice(0, 300)}`)
    assert.deepEqual([found.body.status, found.body.stoppedBy], ['searched', 'bytes'])
    assert.ok(found.body.matches.length > 5 && found.body.matches.length < 150)
    assert.match(found.body.note, /smaller folder/)
    fits(found, '찾기')
    const few = await d.act('egdesk_search_files', { pattern: '배송' })
    assert.deepEqual([few.body.matches.length, few.body.stoppedBy, few.body.note], [1, undefined, undefined])
    await d.finish()
  }
})

/** 붙인 자료를 끝까지 읽는다. 말을 건네받는 모델처럼, 답에 적힌 다음 자리를 그대로 따라간다. */
async function readAll(d, sourceId, more = {}) {
  const parts = []
  let readerSessionId
  do {
    const got = await d.act('egdesk_read_source', { snapshotId: sourceId, intent: '자료를 읽고 답한다', ...more, ...(readerSessionId ? { readerSessionId } : {}) })
    assert.equal(got.isError, false, got.text.slice(0, 400))
    fits(got, `자료 ${parts.length + 1}번째 부분`)
    assert.deepEqual(got.body.content.ranges, got.body.coverage.reviewedRanges, '화면이 확인하는 모양 그대로다')
    readerSessionId = got.body.coverage.continuation?.readerSessionId
    assert.equal(got.body.coverage.complete, !readerSessionId)
    if (readerSessionId) assert.match(got.body.note, new RegExp(`readerSessionId "${readerSessionId}"`), '아직 다 읽지 않았고 이어 읽는 길이 있다고 말한다')
    else assert.equal(got.body.note, undefined)
    parts.push(got.body)
    assert.ok(parts.length < 60)
  } while (readerSessionId)
  return parts
}
const listed = async d => (await d.act('egdesk_list_context', {})).body.captures.map(c => c.sourceId)
const joined = parts => parts.map(p => p.content.text).join('')

test('claude: 새 대화에 긴 자료를 붙여도 말이 나가고, 나누어 끝까지 읽는다. 이어서 보낸 말에서도 같다', async t => {
  const d = desk(t, { engine: 'claude' })
  // 한글 832자부터 막히던 것, 줄이 하나뿐인 긴 글, 따옴표와 그림 글자가 섞인 글
  const long = korean(400), oneLine = '배차와 정산을 함께 봅니다. '.repeat(900), mixed = `${'"\\'.repeat(3000)}🙂${'가🙂'.repeat(3000)}`
  for (const [said, usage] of [['이 자료들을 정리해 줘', { usedTokens: 60000, window: 200000 }], ['이 자료도 함께 봐 줘', { usedTokens: 120000, window: 200000 }], ['하나 더', null]]) {
    const run = await d.say(said, { attach: [long, oneLine, mixed, korean(20)] })
    assert.equal(run.status ?? 'inProgress', 'inProgress')
    assert.ok(d.transports.at(-1).sent.length > 0, '말이 엔진으로 갔다')
    const ids = await listed(d)
    assert.equal(ids.length, 4)
    const read = []
    for (const id of ids) read.push(await readAll(d, id))
    assert.deepEqual(read.map(joined), [long, oneLine, mixed, korean(20)], `${said}: 부분을 이으면 원문이다`)
    assert.ok(read[0].length > 1 && read[1].length > 1 && read[2].length > 1)
    assert.equal(read[3].length, 1, '짧은 자료는 한 번에 온다')
    assert.equal(read[3][0].content.lines, undefined, '짧은 자료의 답은 전과 같은 모양이다')
    assert.deepEqual([read[0][0].content.lines.first, read[0].at(-1).content.lines.last, read[0][0].content.lines.total], [1, 401, 401])
    await Promise.all([...d.contexts.calls.values()]) // 기록은 건넨 다음에 남는다
    await d.drain()
    const completed = d.events.filter(e => e.event === 'context.read.completed' && e.runId === run.runId).length
    assert.equal(completed, read.flat().length, '읽었다는 기록은 실제로 건넨 만큼이다')
    assert.equal(d.events.some(e => e.event === 'context.read.failed'), false)
    await d.finish(usage)
  }
})

test('claude: 긴 자료에서 줄이나 낱말을 골라 읽어도 들어가는 만큼 오고 이어진다', async t => {
  const d = desk(t, { engine: 'claude' })
  const source = Array.from({ length: 1200 }, (_, i) => (i % 3 ? `${i + 1}번 줄` : `${i + 1}번 줄에 확인이 있습니다`)).join('\n')
  await d.say('확인만 찾아 줘', { attach: [source] })
  const [id] = await listed(d)
  const byLine = await readAll(d, id, { range: { startLine: 100, endLine: 900 } })
  assert.equal(joined(byLine), source.split('\n').slice(99, 900).join('\n'))
  assert.ok(byLine.length > 1)
  const byWord = await readAll(d, id, { query: '1번 줄에 확인' })
  const seen = byWord.flatMap(p => p.coverage.reviewedRanges)
  for (const row of source.split('\n').filter(l => l.includes('1번 줄에 확인'))) assert.ok(seen.some(r => source.slice(r.startOffset, r.endOffset).includes(row)), row)
  const past = await d.act('egdesk_read_source', { snapshotId: id, intent: '더', readerSessionId: `at-${source.length}` })
  assert.equal(past.isError, true, '남은 것이 없으면 없다고 한다')
  await d.finish()
})

for (const engine of ['claude', 'codex']) test(`${engine}: 안내를 한 번 받으면 이어서 보낸 말에서도 그 token으로 바로 일한다`, async t => {
  const d = desk(t, { engine })
  writeFileSync(path.join(d.root, 'a.md'), '하나\n')
  let guided = 0
  for (const said of ['첫 말', '이어서 보낸 말', '한 번 더']) {
    await d.say(said)
    if (!guided++) await d.guide()
    const read = await d.act('egdesk_read_file', { path: 'a.md' })
    assert.deepEqual([read.isError, read.body.content], [false, '1: 하나\n2: '], said)
    await d.finish()
  }
  if (engine === 'claude') assert.equal(d.transports.length, 3, '말마다 새로 띄운 프로세스에서도 듣는다')
  const wrong = { action: 'egdesk_read_file', args: { path: 'a.md' }, sessionToken: 'x'.repeat(43) }
  await d.say('다른 token')
  assert.equal((await d.egdesk(wrong)).isError, true, '받은 적 없는 token은 여전히 듣지 않는다')
  await d.finish()
})

for (const engine of ['claude', 'codex']) test(`${engine}: 긴 파일을 한 번에 쓴다. 넘치면 까닭과 나누어 쓰는 길이 모델에게 간다`, async t => {
  const d = desk(t, { engine })
  for (const [turn, said] of ['첫 말', '이어서 보낸 말'].entries()) {
    await d.say(said)
    const content = korean(4000) // 글자로 17만 자가 넘는다
    const made = await d.act('egdesk_edit_file', { path: `큰 글-${turn}.md`, mode: 'write', content })
    assert.equal(made.isError, false, `${said}: ${made.text.slice(0, 300)}`)
    assert.equal(made.body.status, 'edited')
    assert.equal(readFileSync(path.join(d.root, `큰 글-${turn}.md`), 'utf8'), content)
    const over = await d.act('egdesk_edit_file', { path: '너무 큰 글.md', mode: 'write', content: 'a'.repeat(3 * 1024 * 1024) })
    assert.equal(over.isError, true)
    assert.match(over.text, /TOOL_ARGUMENTS_TOO_LONG/)
    assert.match(over.text, /Nothing was done.*at most 1048576 bytes/)
    const large = await d.act('egdesk_edit_file', { path: '너무 큰 글.md', mode: 'write', content: korean(14000) })
    assert.deepEqual([large.body.code, large.body.limit, large.body.size, large.body.written], ['EDIT_TOO_LARGE', 1048576, Buffer.byteLength(korean(14000)), false])
    assert.equal(existsSync(path.join(d.root, '너무 큰 글.md')), false)
    const command = await d.act('egdesk_run_command', { command: `echo ${'a'.repeat(70000)}` })
    assert.match(command.text, /TOOL_ARGUMENTS_TOO_LONG.*Send less in one call/, '다른 도구의 한도는 전과 같다')
    await d.finish()
  }
  assert.deepEqual(d.ran, [])
})

for (const engine of ['claude', 'codex']) test(`${engine}: 이어서 보낸 말에 붙인 자료도 읽힌다. 앞 말에서 잰 사용량으로 본다`, async t => {
  const d = desk(t, { engine })
  await d.say('첫 말')
  await d.guide()
  await d.finish({ usedTokens: 60000, window: 200000 })
  const text = korean(30) // 어림 2,048토큰을 넘고 한 번에는 들어가는 길이
  await d.say('이 자료를 봐 줘', { attach: [text] })
  const [id] = await listed(d)
  const [first, again] = await Promise.all([0, 1].map(() => d.act('egdesk_read_source', { snapshotId: id, intent: '읽는다' })))
  for (const read of [first, again]) assert.deepEqual([read.isError, read.body.content?.text, read.body.mode], [false, text, 'direct'], read.text.slice(0, 300))
  await d.finish({ usedTokens: 194500, window: 200000 })
  // 대화가 거의 찼으면 보내기 전에 까닭을 말하는 것은 전과 같다 (Codex는 읽을 때 본다)
  if (engine === 'claude') await assert.rejects(d.say('거의 찼을 때', { attach: ['짧은 자료'] }), { code: 'CONTEXT_CAPACITY_REQUIRED' })
})

test('claude: 자료를 열여섯 개 붙여도 목록이 온다', async t => {
  const d = desk(t, { engine: 'claude' })
  await d.say('모두 비교해 줘', { attach: Array.from({ length: 16 }, (_, i) => `${i + 1}번 자료\n${korean(30)}`) })
  const list = await d.act('egdesk_list_context', {})
  assert.equal(list.isError, false, list.text.slice(0, 300))
  assert.deepEqual(list.body.captures.map(c => [c.label, c.shape.lineCount]), Array(16).fill(['배차 정산 안내', 32]))
  fits(list, '목록')
  // 한꺼번에 읽어 달라고 해도 서로를 막지 않는다
  const reads = await Promise.all(list.body.captures.map(c => d.act('egdesk_read_source', { snapshotId: c.sourceId, intent: '읽는다' })))
  assert.deepEqual(reads.map(r => r.isError), Array(16).fill(false), reads.find(r => r.isError)?.text)
  await d.finish()
})

test('claude: `egdesk`는 찾지 않아도 처음부터 보인다', async t => {
  const d = desk(t, { engine: 'claude' })
  for (const said of ['첫 말', '이어서 보낸 말']) {
    await d.say(said)
    const { options } = d.transports.at(-1)
    assert.equal(options.mcpConfig.mcpServers.egdesk.alwaysLoad, true, said)
    assert.equal(options.extraEnv.ENABLE_TOOL_SEARCH, undefined, '다른 도구의 설정은 건드리지 않는다')
    const reply = await options.controlHandlers.mcp_message({ subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }, { requestId: `list-${said}` })
    const { tools } = reply.write.response.response.mcp_response.result
    assert.deepEqual(tools.map(tool => [tool.name, tool._meta?.['anthropic/alwaysLoad']]), [['egdesk', true]])
    await d.finish()
  }
})

test('codex: `egdesk` 하나로 시작한 새 대화에는 그 도구부터 부르라는 안내가 가고, 다시 불러올 때의 글은 전과 같다', async t => {
  const d = desk(t, { engine: 'codex' })
  await d.say('첫 말')
  const start = d.codexCalls.find(c => c.method === 'thread/start').params
  assert.deepEqual(start.dynamicTools.map(tool => tool.name), ['egdesk'])
  assert.ok(start.developerInstructions.startsWith(OWN_TOOLS_INSTRUCTIONS))
  assert.match(start.developerInstructions, /action of the one tool `egdesk`.*Call `egdesk` with no arguments first/)
  await d.finish()
  await d.say('이어서 보낸 말')
  // 도구를 하나씩 등록해 시작한 옛 대화도 이 길로 다시 불러오므로, 없는 도구를 부르라고 하지 않는다
  assert.equal(d.codexCalls.find(c => c.method === 'thread/resume').params.developerInstructions, OWN_TOOLS_INSTRUCTIONS)
  await d.finish()
})
