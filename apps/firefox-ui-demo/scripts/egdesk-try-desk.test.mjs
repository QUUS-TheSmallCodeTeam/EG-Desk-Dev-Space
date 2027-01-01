import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { readBlindDeskCommand } from './egdesk-blind-desk.mjs'
import { BLIND_DESKS } from './egdesk-blind-desk-fixtures.mjs'

const TOOL = fileURLToPath(new URL('./egdesk-try-desk.py', import.meta.url))
const APP = fs.realpathSync(fileURLToPath(new URL('../', import.meta.url)))
// 책상 대신 받은 줄을 적고 그림 경로 하나로 답한다.
const DESK = `#!/bin/sh
here=$(dirname "$0")
printf '%s\\n' "$PWD" "$@" > "$here/argv"
while IFS= read -r line; do
  printf '%s\\n' "$line" >> "$here/said"
  case "$line" in eval*) echo '명령과 인자를 확인하세요.' >&2 ;; *) echo "/shots/$(wc -l < "$here/said" | tr -d ' ').png" ;; esac
  [ "$line" = stop ] && exit 0
done
`

test('써 보는 쪽이 적은 동작, 기대, 본 것이 책상이 읽는 명령 그대로 가고 그림 경로 하나가 돌아온다', t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'try-desk-')))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const desk = path.join(home, 'desk'), run = path.join(home, 'T1')
  fs.writeFileSync(desk, DESK, { mode: 0o700 })
  const { EGDESK_TRY_APP: _, ...env } = process.env
  const tool = (...args) => {
    const { status, stdout } = spawnSync('python3', [TOOL, ...args], { encoding: 'utf8', timeout: 20_000,
      env: { ...env, EGDESK_NODE: desk, EGDESK_TRY_LOCK: path.join(home, 'lock'), EGDESK_TRY_WAIT: '0.01' } })
    return [status, stdout.trim()]
  }
  const said = () => fs.readFileSync(path.join(home, 'said'), 'utf8').trimEnd().split('\n')
  for (const wrong of [['open', 'relative', '1'], ['open', run, '7'], ['open', run], ['open', run, '1', '1440']]) assert.equal(tool(...wrong)[0], 2)
  assert.equal(fs.existsSync(run), false)

  assert.deepEqual(tool('open', run, '1', '1280', '800'), [0, '/shots/1.png'])
  assert.deepEqual(fs.readFileSync(path.join(home, 'argv'), 'utf8').trimEnd().split('\n'),
    [APP, 'scripts/egdesk-blind-desk.mjs', '--artifacts', path.join(run, 'run')])
  assert.deepEqual(readBlindDeskCommand(said()[0]), { action: 'start', scene: 'messy', width: 1280, height: 800 })

  assert.equal(tool('act', run, 'click 720 450')[0], 2, '기대를 적지 않으면 누르지 않는다')
  assert.equal(said().length, 1)
  assert.deepEqual(tool('act', run, 'click 720 450', '--expect', '목록이 펼쳐진다', '--candidate', '목록', '--candidate', '화살표'), [0, '/shots/2.png'])
  const click = readBlindDeskCommand(said()[1])
  assert.deepEqual([click.values, click.metadata], [[720, 450], { expect: '목록이 펼쳐진다', candidates: ['목록', '화살표'] }])
  tool('act', run, 'type 금요일 오후 2시', '--expect', '글이 보인다', '--stuck', '어디에 쓰는지 모르겠다')
  assert.equal(readBlindDeskCommand(said()[2]).value, '금요일 오후 2시')
  tool('saw', run, '--actual', '글이 보였다', '--match', 'same', '--back')
  assert.deepEqual(readBlindDeskCommand(said()[3]).metadata, { actual: '글이 보였다', match: 'same', back: true })
  tool('saw', run, '--kept', '쓰던 글', '--lost', '커서', '--return-steps', '3', '--covered')
  assert.deepEqual(readBlindDeskCommand(said()[4]).metadata, { kept: ['쓰던 글'], lost: ['커서'], returnSteps: 3, covered: true })
  assert.deepEqual(tool('act', run, 'eval 1', '--expect', '안 된다'), [1, '명령과 인자를 확인하세요.'])
  assert.deepEqual(tool('stop', run), [0, '/shots/7.png'])
  assert.throws(() => process.kill(Number(fs.readFileSync(path.join(run, 'pid'), 'utf8')), 0), { code: 'ESRCH' }, '책상이 다 꺼진 뒤에 돌아온다')

  // 닫은 책상은 책상 번호 대신 그 폴더를 적어 다음 날처럼 다시 연다. 크기를 적지 않으면 닫을 때의 크기다.
  for (const [name, size, want] of [['T20', [], [null, null]], ['T21', ['1280', '800'], [1280, 800]]]) {
    fs.rmSync(path.join(home, 'said'))
    assert.deepEqual(tool('open', path.join(home, name), run, ...size), [0, '/shots/1.png'])
    assert.deepEqual(readBlindDeskCommand(said()[0]), { action: 'again', run: path.join(run, 'run'), width: want[0], height: want[1] })
    tool('stop', path.join(home, name))
  }

  // 과제에 적힌 책상 번호는 모두 저마다 다른 책상을 연다.
  const { people } = JSON.parse(fs.readFileSync(new URL('../docs/design/first-use-tryout/tasks.json', import.meta.url), 'utf8')), opened = new Set()
  for (const number of Object.keys(people)) {
    fs.rmSync(path.join(home, 'said'))
    assert.deepEqual(tool('open', path.join(home, 'D' + number), number), [0, '/shots/1.png'])
    opened.add(readBlindDeskCommand(said()[0]).scene)
    tool('stop', path.join(home, 'D' + number))
  }
  assert.deepEqual([...opened].sort(), [...BLIND_DESKS].sort())
})
