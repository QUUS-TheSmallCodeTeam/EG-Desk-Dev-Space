import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { editsLeft, editsOf, watchShell } from '../src/shell-edits.mjs'
import { fixtureRepo } from './helpers.mjs'

const CSS = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css', FOLDER = path.dirname(CSS), FILE = path.basename(CSS)

function shell() {
  const { root, dir, env } = fixtureRepo(), full = path.join(root, CSS)
  const ask = (session = 'a') => ({ env, payload: { session_id: session } })
  const run = command => spawnSync('bash', ['-c', command], { cwd: root, env: { ...env, PATH: process.env.PATH }, encoding: 'utf8' })
  const watch = (command, session) => watchShell(command, { ...ask(session), cwd: root, root })
  /** 앞 훅, 명령, 뒤 훅을 차례대로 부르고 고친 것으로 센 파일을 준다. */
  const edited = command => {
    watch(command)
    run(command)
    const { before = [], after = [] } = editsOf(command, ask()) ?? {}
    return [...before, ...after]
  }
  run(`git add ${CSS} && git commit -qm 처음`)
  return { dir, full, ask, run, watch, edited }
}

test('어떤 셸 명령으로 고쳤든 고친 파일만 안다', () => {
  const { dir, edited } = shell(), python = text => `open('${CSS}', 'a').write('/* ${text} */')`
  fs.writeFileSync(path.join(dir, 'edit.py'), python('스크립트') + '\n')
  for (const command of [
    `sed -i.bak 's/$/ /' ${CSS}`,
    `cd ${FOLDER} && perl -pi -e 's/$/ /' ${FILE}`,
    `python3 '${dir}/edit.py'`,
    `python3 - <<'E'\nimport os\nR='${FOLDER}'\nopen(os.path.join(R, '${FILE}'), 'a').write('/* 나눈 이름 */')\nE`,
    `cat > '${dir}/made.py' <<'E'\n${python('방금 만든 스크립트')}\nE\npython3 '${dir}/made.py'`,
    `node -e "require('fs').appendFileSync('${CSS}', '/* node */')"; false`,
    `echo '/* 덧붙이기 */' >> ${CSS}`,
    `cp ${CSS} '${dir}/x' && echo a >> '${dir}/x' && mv '${dir}/x' ${CSS}`,
  ]) assert.deepEqual(edited(command).filter(file => !file.endsWith('.bak')), [CSS], command)
  assert.deepEqual(edited(`echo 'a{}' > ${FOLDER}/new.css; grep -c a ${CSS}`), [FOLDER + '/new.css'], '새로 만든 파일')
})

test('읽기만 했거나, 내용이 그대로거나, git이 바꾼 파일은 고친 것으로 세지 않는다', () => {
  const { dir, run, edited } = shell()
  for (const command of [
    `cat ${CSS} | grep -n color; sed -n '1,5p' ${CSS}; wc -c < ${CSS}`,
    `python3 -c "p='${CSS}'; s=open(p).read(); open(p,'w').write(s)"`,
    `touch ${CSS}`,
    `cp ${CSS} '${dir}/keep' && echo x >> ${CSS} && cp '${dir}/keep' ${CSS}`,
    `echo '${CSS}' >> README.md`,
  ]) assert.deepEqual(edited(command), [], command)
  run(`git checkout -qf -b side && echo b >> ${CSS} && git commit -qam 곁 && git checkout -q main`)
  for (const command of [`git merge -q --no-edit side; python3 -c "print('${CSS}')"`, `git checkout -q HEAD~1 -- ${CSS}; node -e 0 ${CSS}`, `git reset -q --hard; node -e 0 ${CSS}`]) assert.deepEqual(edited(command), [], command)
  assert.deepEqual(edited(`git checkout -q side && python3 -c "open('${CSS}','a').write('c')"`), [CSS], '가지를 바꾼 뒤 고쳤다')
})

test('다른 대화의 것은 섞지 않고, 뒤 훅이 오지 않은 명령은 다음 명령 앞에서 한 번만 센다', () => {
  const { full, ask, watch } = shell(), change = text => fs.appendFileSync(full, text), mine = `sed -i '' s/a/b/ ${CSS}`
  watch(mine)
  change('1')
  assert.deepEqual(editsLeft(ask('b')), [], '다른 대화')
  assert.deepEqual(editsLeft(ask()).map(({ after }) => after), [[CSS]])
  change('2')
  assert.deepEqual(editsLeft(ask()), [], '그 뒤에 바뀐 것은 누가 고쳤는지 모른다')
  assert.deepEqual(editsOf(mine, ask())?.after, [CSS], '나란히 돌던 명령의 뒤 훅이 오면 나머지를 센다')
  assert.equal(editsOf(mine, ask()), null)
})

test('한 명령에서 고친 뒤 시험까지 돌렸는지를 함께 준다', () => {
  const { full, ask, watch } = shell(), run = 'node --test plugins/egdesk-dev-wiki/tests/a.test.mjs', fix = `echo a >> ${CSS}`
  const loop = '( N=node; $N --test plugins/egdesk-dev-wiki/tests/$t.test.mjs > /dev/null 2>&1 ) & done; wait'
  for (const [command, key, files] of [[`${fix}; ${run}`, 'before', 1], [`${run}; ${fix}`, 'after', 1], [`${fix}\nfor t in a b; do ${loop}`, 'before', 0]]) {
    watch(command)
    fs.appendFileSync(full, 'x')
    const edits = editsOf(command, ask())
    assert.deepEqual([edits[key], edits.tests.files.length, edits.tests.open], [[CSS], files, !files], command)
  }
})
