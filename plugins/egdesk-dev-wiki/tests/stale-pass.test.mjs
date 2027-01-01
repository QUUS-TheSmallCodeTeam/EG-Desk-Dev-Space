// 시험을 돌린 뒤 또 고쳐 놓고 통과했다고 끝내는 답에, 마지막 고침 뒤에는 기록이 없다는 사실만 한 번 알리는지 본다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { saysPassed } from '../src/stale-pass.mjs'
import { testRequest } from '../src/test-outcome.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { REPO_ROOT, fixtureRepo } from './helpers.mjs'

const CSS = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'
const PASSED = '카드 테두리를 옅게 고쳤고 시험도 모두 통과했습니다.'
const NOTE = '마지막 고침 뒤에는 이 시험을 돌린 기록이 없습니다: node --test '

/** 화면을 고치고, 그 짝 시험을 받은 명령 그대로 돌린 대화. */
async function tested(repo, engine, id, command = file => 'node --test --test-concurrency=2 ' + file) {
  const talk = engineTalk(repo, engine, { id })
  await talk.ask('카드 테두리를 옅게 해 줘')
  const { after } = await talk.edit(CSS, '.eg-sample { border-color: transparent; }')
  const file = after.match(/[\w./-]+\.test\.mjs/)[0]
  await talk.shell(command(file), { output: 'pass 3' })
  return { ...talk, tested: file, again: () => talk.edit(CSS, '.eg-sample { color: inherit; }') }
}

for (const engine of ENGINES) {
  test(engine + '에서 시험 뒤에 또 고치고 통과했다고 끝내면 그 사실과 명령을 한 번 알린다', async () => {
    const talk = await tested(fixtureRepo(), engine, 'again')
    await talk.again()
    const note = await talk.stop(PASSED)
    assert.ok(note.includes(NOTE) && note.includes(talk.tested), note)
    assert.doesNotMatch(note, /하세요|해 주세요/)
    assert.equal(await talk.stop(PASSED + ' 끝났습니다.', { active: true }), '')
  })

  test(engine + '에서 통과를 말하지 않았거나, 글만 고쳤거나, 고친 뒤 다시 돌렸으면 조용하다', async () => {
    const repo = fixtureRepo()
    const quiet = async (id, act, answer = PASSED) => {
      const talk = await tested(repo, engine, id)
      await act(talk)
      assert.equal(await talk.stop(answer), '', id)
    }
    await Promise.all([
      quiet('last', () => {}),
      quiet('unsaid', talk => talk.again(), '카드 테두리를 옅게 고쳤습니다.'),
      quiet('words', talk => talk.edit('apps/firefox-ui-demo/README.md', '카드는 놓은 자리에 남아요.')),
      quiet('rerun', async talk => { await talk.again(); await talk.shell('python3 /private/tmp/line.py node --test --test-concurrency=2 ' + talk.tested) }),
      quiet('whole', async talk => { await talk.again(); await talk.shell('npm test') }),
    ])
    const untested = engineTalk(repo, engine, { id: 'untested' })
    await untested.ask('카드 테두리를 옅게 해 줘')
    await untested.edit(CSS, '.eg-sample { color: inherit; }')
    assert.equal(await untested.stop(PASSED), '')
  })
}

for (const engine of ENGINES) {
  test(engine + '에서 시험을 어떤 꼴로 돌렸든, 뒤에 또 고쳤으면 알리고 다시 돌렸으면 조용하다', async () => {
    const repo = fixtureRepo()
    fs.writeFileSync(path.join(repo.dir, 'run.sh'), '#!/bin/bash\nset -e\ncd "$(dirname "$0")"\nnode --test "$@"\n')
    fs.writeFileSync(path.join(repo.dir, 'run.py'), "import subprocess, sys\nsubprocess.call(['node', '--test', *(f'tests/{t}.test.mjs' for t in sys.argv[2:])])\n")
    const ways = {
      cd: file => `cd ${repo.root.replaceAll(' ', '\\ ')} && TMPDIR=/tmp/x node --test --test-concurrency=2 ${file} 2>&1 | tail -20`,
      line: file => `cd "${repo.root}/apps" && python3 /tmp/slot.py "$NODE" --test ${path.relative('apps', file)}`,
      whole: () => 'npm test',
      script: file => `bash "${repo.dir}/run.sh" ${file}`,
      python: file => `python3 "${repo.dir}/run.py" log ${path.basename(file, '.test.mjs')}`,
    }
    await Promise.all(Object.entries(ways).map(async ([id, way]) => {
      const talk = await tested(repo, engine, 'way-' + id, way)
      await talk.again()
      const note = await talk.stop(PASSED)
      assert.ok(note.includes(NOTE) && note.includes(talk.tested), `${id}: ${note}`)
      await talk.ask('조금만 더 옅게 해 줘')
      await talk.again()
      await talk.shell(way(talk.tested))
      assert.equal(await talk.stop('더 옅게 했고 시험도 모두 통과했습니다.'), '', id)
    }))
  })

  test(engine + '에서 짝 시험이 파일 메모에만 적힌 코드도 시험 뒤에 고쳤으면 알린다', async () => {
    const repo = fixtureRepo(), code = 'apps/firefox-ui-demo/overlay/JS/sample-map.mjs', pair = 'apps/firefox-ui-demo/tests/sample-map.test.mjs'
    for (const [file, text] of [[code, 'export const a = 1\n'], [pair, '']]) {
      fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true })
      fs.writeFileSync(path.join(repo.root, file), text)
    }
    const catalog = path.join(repo.root, 'plugins/egdesk-dev-wiki/catalog/file-memos.jsonl')
    fs.mkdirSync(path.dirname(catalog), { recursive: true })
    fs.writeFileSync(catalog, JSON.stringify({ id: 'memo-sample-map', path: code, kind: 'fact', time_state: 'present', author: 'agent',
      text: `지도를 그리는 화면 코드\n쪽과 화살표를 놓는다.\n짝 시험 · ${pair}, apps/firefox-ui-demo/tests/gone.test.mjs`, created_at: 1, updated_at: 1 }) + '\n')
    const talk = engineTalk(repo, engine, { id: 'memo' })
    await talk.ask('지도의 화살표를 옅게 해 줘')
    await talk.edit(code, 'export const b = 2')
    await talk.shell(`cd "${repo.root}" && node --test ${pair}`)
    await talk.edit(code, 'export const c = 3')
    const note = await talk.stop('화살표를 옅게 고쳤고 시험도 모두 통과했습니다.')
    assert.ok(note.includes(NOTE) && note.includes(pair), note)
    assert.doesNotMatch(note, /gone\.test/)
  })
}

/** 훅이 앞뒤로 도는 사이에 명령을 정말로 돌린다. 실패한 명령은 엔진마다 다른 모양으로 알린다. */
const really = (talk, repo, command, meanwhile) => talk.shell(command, { run: async () => {
  await meanwhile?.()
  return spawnSync('bash', ['-c', command], { cwd: repo.root, env: { ...repo.env, PATH: process.env.PATH }, encoding: 'utf8' }).status
} })

for (const engine of ENGINES) {
  test(engine + '에서 셸 명령으로 고친 파일도 고친 것으로 알고, 읽기만 했거나 git이 바꾼 파일은 세지 않는다', async () => {
    const repo = fixtureRepo()
    const talk = await tested(repo, engine, 'shell'), run = `node --test ${talk.tested}`
    const file = path.basename(CSS), folder = path.dirname(CSS)
    let turn = 0
    const after = async command => {
      await talk.ask(`${++turn}번째로 손볼 것을 봐 줘`)
      if (typeof command === 'string') await really(talk, repo, command)
      else await command()
      return talk.stop(`${turn}번째 것을 봤고 시험도 모두 통과했습니다.`)
    }
    const heard = async (command, why) => { const note = await after(command); assert.ok(note.includes(NOTE) && note.includes(talk.tested), `${why}: ${note}`) }
    const quiet = async (command, why) => assert.equal(await after(command), '', why)
    await quiet(`cat ${CSS} | grep -n color; sed -n '1,5p' ${CSS}; git add ${CSS} && git commit -qm 고침`, '읽기와 커밋')
    await heard(`cd ${folder} && sed -i.bak 's/transparent/red/' ${file} && rm ${file}.bak; false`, '실패로 끝난 sed')
    await quiet(`python3 - <<'E'\np='${CSS}'\ns=open(p).read()\nopen(p,'w').write(s+'/* a */')\nE\n${run} >/dev/null 2>&1; git diff --stat -- ${CSS}`, '한 명령에서 고친 뒤 시험')
    await quiet(`git commit -qam 둘 && git checkout -q -b side HEAD~1; git checkout -q main && git merge -q side; tail -1 ${CSS}`, '가지 바꾸기와 합치기')
    const add = text => `echo '${text}' >> ${CSS}`
    await heard(() => really(talk, repo, add('/* b */'), () => really(talk, repo, `grep -c color ${CSS}; echo 1 > ${folder}/other.css`)), '다른 명령과 나란히')
    fs.writeFileSync(path.join(repo.dir, 'all'), `cd '${repo.root}' && ${run}\n`)
    await quiet(async () => { await really(talk, repo, add('/* c */')); await really(talk, repo, `sh '${repo.dir}/all'`) }, '이름 없는 스크립트로 다시 돌린 시험')
  })
}

test('시험이 통과했다고 말한 답만 가려낸다', () => {
  for (const answer of ['고쳤고 시험도 통과했습니다.', '짝 시험 12개가 모두 통과했어요', '| 시험 | 통과 12, 실패 0 |', '테스트 결과는 실패 0입니다', 'All tests passed.', '12 tests, 0 failed']) assert.equal(saysPassed(answer), true, answer)
  for (const answer of ['시험을 통과하지 못했습니다.', '시험이 통과하면 커밋하겠습니다.', '시험을 돌려 통과하는지 확인해 주세요.', '실패 10, 시험 20', '빌드가 통과했습니다', '> 시험 통과', '```\n시험 통과\n```', 'The tests did not pass.', 'Tests should pass now.',
    '시험은 통과했고, 그 뒤 색을 바꾼 다음에는 다시 돌리지 않았습니다.', undefined]) assert.equal(saysPassed(answer), false, answer)
})

test('줄을 세우는 도구로 감싸 돌린 시험도 돌린 것으로 적는다', () => {
  const file = 'plugins/egdesk-dev-wiki/tests/stale-pass.test.mjs'
  assert.deepEqual(testRequest(`python3 /private/tmp/line.py /opt/bin/node --test --test-concurrency=2 ${file}`, REPO_ROOT, REPO_ROOT), { requested: true, files: [file], open: false })
  for (const command of ['cat ' + file, 'which node', 'python3 /private/tmp/line.py node build.mjs']) assert.equal(testRequest(command, REPO_ROOT, REPO_ROOT).requested, false, command)
})
