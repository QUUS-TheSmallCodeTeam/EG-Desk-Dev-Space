import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { REPO_MARKERS } from '../src/readers.mjs'
import { testRequest } from '../src/test-outcome.mjs'
import { fakeSecrets, tempDir } from './helpers.mjs'

// 시험 문자열을 실행하지 않고, 저장소 판별에 필요한 빈 표지만 만든다.
const dir = tempDir()
const root = path.join(dir, '작업 폴더')
for (const file of REPO_MARKERS) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), '')
}
for (const sub of ['.git', 'a', 'b']) fs.mkdirSync(path.join(root, sub))
for (const file of ['a/x.test.mjs', 'b/x.test.mjs', 'b/y.test.mjs']) fs.writeFileSync(path.join(root, file), '')
const request = (command, cwd = root) => {
  const { requested, files } = testRequest(command, cwd, root, '/home/me')
  return { requested, files }
}
const expected = (...files) => ({ requested: true, files })
const none = { requested: false, files: [] }

test('실행 폴더에서 상대 경로를 풀고 같은 파일만 한 번 남긴다', () => {
  const cwd = path.join(root, 'a')
  const cmd = 'env TMPDIR="/tmp/test dir" time "도구 폴더/bin/node" --test --test-concurrency=2 ' +
    'same.test.mjs "./same.test.mjs" ../b/same.test.mjs "' + root + '/b/extra.test.cjs"'
  assert.deepEqual(request(cmd, cwd), expected('a/same.test.mjs', 'b/same.test.mjs', 'b/extra.test.cjs'))
  for (const node of ['node', './bin/node', '"$NODE_EGD"', '"$NODE"', '$EGDESK_NODE', '${NODE_EGD}', 'bin\\ dir/node']) {
    assert.deepEqual(request(node + ' --no-warnings --test --test-concurrency 1 a/x.test.js'), expected('a/x.test.js'), node)
  }
  assert.deepEqual(request('TMPDIR=$(mktemp -d) "$NODE_EGD" --max-old-space-size=832 --test a/test.test.mjs'), expected('a/test.test.mjs'))
})

test('각 명령의 시험 인자만 남기고 인용, 주석, 출력 파일과 커밋 문구는 제외한다', () => {
  const command = [
    'echo "준비 && node --test fake.test.mjs" && node --test a/first.test.mjs > capture.test.mjs 2>&1',
    'git commit -m "설명; node --test quoted.test.mjs" -m "message.test.mjs" && git status',
    "node --test 'b/second.test.mjs' | cat log.test.mjs; # node --test comment.test.mjs",
    'python3 tests/test_pair.py other.test.mjs',
  ].join('\n')
  assert.deepEqual(request(command), expected('a/first.test.mjs', 'b/second.test.mjs', 'tests/test_pair.py'))
  assert.deepEqual(request('node --test a.test.mjs "한 줄 b.test.mjs" "여러\n줄.test.mjs" && git commit -m "bar.test.mjs"'), expected('a.test.mjs'))
})

test('옵션값과 스크립트 인자를 시험 파일로 올리지 않는다', () => {
  const command = 'node --require setup.test.js --test --test-name-pattern pretend.test.mjs ' +
    '--test-reporter=spec --test-reporter-destination out.test.mjs -- a/real.test.mjs'
  assert.deepEqual(request(command), expected('a/real.test.mjs'))
  assert.deepEqual(request('node --test --unknown fake.test.mjs'), expected())
  assert.deepEqual(request("'/tool dir/python3' -B tests/test_pair.py tests/test_other.py"), expected('tests/test_pair.py'))
  for (const cmd of [
    'node --test-name-pattern foo.test.mjs', 'node script.js --test a.test.mjs',
    'node -e "node --test a.test.mjs"', 'node --eval=code --test a.test.mjs', 'python3 main.py test_other.py',
    'python -m compileall test_other.py', '*/node --test a.test.mjs', 'echo "$(echo "x; node --test fake.test.mjs; x")"',
    'echo "x \\"; node --test fake.test.mjs"', "git commit -m 'a\nnode --test fake.test.mjs'",
    "cat <<'END'\nnode --test fake.test.mjs\nEND", 'echo node --test fake.test.mjs', 'git commit -m npm test', 'rg pytest tests/test_pair.py',
    'echo foo # node --test fake.test.mjs', 'node --test "broken.test.mjs', 'test -f a.test.mjs', 'cat a.test.mjs', 'npm install vitest', 'cargo check',
    'python3 edit-tests.py a.test.mjs', 'python3 check.py "$ROOT" a.test.mjs', 'node scripts/live-check.mjs', 'npm run check', 'bash -c', 'python3 /tmp/slot.py bash -c',
  ]) assert.deepEqual(request(cmd), none, cmd)
})

test('전체 시험과 스크립트 요청에서 개별 파일의 포함 여부를 추정하지 않는다', () => {
  for (const cmd of ['npm test', 'npm run test', 'pnpm test', 'yarn run test', 'cargo test', 'node --test',
    'npm test -- a.test.mjs', 'cargo test example.test.mjs', 'node --test **/*.test.mjs "$TARGET.test.mjs"',
    'node --test $(echo pretend.test.mjs)']) {
    assert.deepEqual(request(cmd), expected(), cmd)
  }
})

test('앞에 붙은 폴더 옮기기, 환경 변수, 감싸는 명령을 떼고 그 폴더의 시험으로 읽는다', () => {
  for (const [cmd, ...files] of [
    ['cd a && node --test same.test.mjs', 'a/same.test.mjs'], [`cd "${root}" && node --test a/x.test.mjs`, 'a/x.test.mjs'],
    ['pushd b; python3 test_pair.py', 'b/test_pair.py'], ['env -C a node --test same.test.mjs', 'a/same.test.mjs'],
    ['env --chdir=b node --test same.test.mjs', 'b/same.test.mjs'], ['env --chdir b node --test same.test.mjs', 'b/same.test.mjs'],
    ['node --test first.test.mjs; cd b; node --test second.test.mjs', 'first.test.mjs', 'b/second.test.mjs'],
    ["bash -lc 'cd a && node --test inner.test.mjs'", 'a/inner.test.mjs'], ['out=$(cd b && node --test inner.test.mjs 2>&1); echo "$out"', 'b/inner.test.mjs'],
    ['(cd a; node --test in.test.mjs); node --test out.test.mjs', 'a/in.test.mjs', 'out.test.mjs'],
    ['NODE=$(command -v node); cd a && TMPDIR=/tmp/x python3 /tmp/slot.py "$NODE" --test q.test.mjs', 'a/q.test.mjs'],
    ["perl -e 'alarm 60; exec @ARGV' node --test q.test.mjs", 'q.test.mjs'], ['timeout 60 node a/direct.test.mjs', 'a/direct.test.mjs'], ['node --test-only q.test.mjs', 'q.test.mjs'],
    ['node --test a/{x,y}.test.mjs', 'a/x.test.mjs', 'a/y.test.mjs'], ['"$NODE_EGD" --no-warnings a/direct.test.mjs', 'a/direct.test.mjs'],
    ['python3 -m pytest -q tests/test_pair.py::test_one', 'tests/test_pair.py'], ['eval "node --test q.test.mjs"', 'q.test.mjs'], ["python3 /tmp/slot.py bash -c 'node --test q.test.mjs'", 'q.test.mjs'],
  ]) assert.deepEqual(request(cmd), expected(...files), cmd)
  // 폴더나 파일을 모르면 돌린 것만 남기고 이름은 짐작하지 않는다.
  for (const cmd of ['cd "$SOMEWHERE" && node --test same.test.mjs', 'cd "$NODE_DIR" && node --test same.test.mjs', 'for f in a b; do node --test "$f"; done',
    'npm run test:unit', 'npm --prefix a test', 'npx -y vitest run', 'python3 -m unittest', 'make test', 'ls a | xargs node --test', '"$RUN" --quiet a.test.mjs']) {
    assert.deepEqual(request(cmd), expected(), cmd)
  }
  const both = testRequest('npm test && node --test a/x.test.mjs', root, root)
  assert.deepEqual(both, { requested: true, files: ['a/x.test.mjs'], open: true }, '이름을 아는 시험과 모르는 시험을 함께 남긴다')
})

test('셸 스크립트로 돌린 시험은 그 스크립트에 적힌 명령으로 읽는다', () => {
  fs.writeFileSync(path.join(root, 'a/run.sh'), 'set -e\ncd "' + root + '/b"\nTMPDIR=/tmp/x node --test script.test.mjs\n')
  fs.writeFileSync(path.join(root, 'a/build.sh'), '#!/bin/sh\necho "node --test fake.test.mjs"\n')
  fs.writeFileSync(path.join(root, 'a/loop.sh'), 'bash a/loop.sh\n')
  for (const cmd of ['bash a/run.sh', 'cd a && ./run.sh', 'python3 /tmp/slot.py bash a/run.sh', 'cd a && sh -e run.sh']) assert.deepEqual(request(cmd), expected('b/script.test.mjs'), cmd)
  for (const cmd of ['bash a/build.sh', 'bash a/build.sh x.test.mjs', 'bash a/loop.sh', 'bash a/missing.sh']) assert.deepEqual(request(cmd), none, cmd)
  // 시험 파일을 받아 돌리는 스크립트. 넘긴 파일이 곧 돌린 시험이고, 폴더나 이름을 모르면 짐작하지 않는다.
  fs.writeFileSync(path.join(root, 'a/each.sh'), 'log=$1; shift\nfor f in "$@"; do "$NODE" --test "$f" >> "$log"; done\n')
  fs.writeFileSync(path.join(root, 'a/line.sh'), 'python3 /tmp/slot.py bash a/each.sh /tmp/log "$@" 2>&1 | tail -5\n')
  fs.writeFileSync(path.join(root, 'a/there.sh'), 'cd "$1" && shift && node --test "$@"\n')
  assert.deepEqual(testRequest('bash a/each.sh /tmp/log a/x.test.mjs b/y.test.mjs', root, root), { requested: true, files: ['a/x.test.mjs', 'b/y.test.mjs'], open: false })
  assert.deepEqual(testRequest('zsh a/line.sh b/{x,y}.test.mjs', root, root), { requested: true, files: ['b/x.test.mjs', 'b/y.test.mjs'], open: false })
  for (const cmd of ['bash a/each.sh /tmp/log x y', 'bash a/there.sh b x.test.mjs', 'bash a/each.sh /tmp/log a/*.test.mjs', 'bash a/each.sh /tmp/log y.test.mjs']) assert.deepEqual(testRequest(cmd, root, root), { ...expected(), open: true }, cmd)
  // 같은 명령에서 방금 만드는 스크립트는 아직 디스크에 없다. 명령에 적힌 글로 읽는다.
  assert.deepEqual(request("cat > a/new.sh <<'END'\nnode --test x.test.mjs\nEND\nbash a/new.sh"), expected('x.test.mjs'))
})

test('파이썬이나 node 스크립트가 부르는 시험도 돌린 것으로 읽고, 시험의 이름만 받는 스크립트는 세지 않는다', () => {
  const runs = "import subprocess, sys\nsubprocess.call([node, '--test', *(f'tests/{t}.test.mjs' for t in sys.argv[2:])])\n"
  fs.writeFileSync(path.join(root, 'a/run.py'), runs)
  fs.writeFileSync(path.join(root, 'a/all.mjs'), "spawnSync(process.execPath, ['--test', ...files])\n")
  fs.writeFileSync(path.join(root, 'a/shell.py'), "import os\nos.system('node --test x.test.mjs')\n")
  fs.writeFileSync(path.join(root, 'a/swap.py'), "import sys\ns = open(sys.argv[1]).read()\nprint('다시 돌릴 것: node --test')\n")
  for (const cmd of ['python3 a/run.py log one two', 'python3 /tmp/slot.py python3 a/run.py log one', '"$NODE" a/all.mjs', 'cd a && python3 shell.py',
    `cat > a/later.py <<'E'\n${runs}E\npython3 a/later.py log one`, `python3 - <<'E'\n${runs}E`]) assert.deepEqual(request(cmd), expected(), cmd)
  assert.deepEqual(testRequest('python3 a/run.py log a/x.test.mjs', root, root), { ...expected('a/x.test.mjs'), open: false })
  assert.deepEqual(testRequest('python3 a/run.py log y.test.mjs', root, root), { ...expected(), open: true }, '스크립트가 폴더를 붙여 돌리는 이름')
  for (const cmd of ['python3 a/swap.py a/x.test.mjs', 'python3 a/gone.py a/x.test.mjs', "python3 - <<'E'\nopen('a/x.test.mjs', 'a').write('node --test')\nE", 'node a/build.mjs']) assert.deepEqual(request(cmd), none, cmd)
})

test('작업 폴더가 유효하지 않으면 그 뒤의 경로를 추정하지 않는다', () => {
  assert.deepEqual(request('node --test file.test.mjs', null), expected())
  assert.deepEqual(request('node --test ../outside.test.mjs'), expected())
  fs.symlinkSync(dir, path.join(root, 'outside'), 'dir')
  fs.symlinkSync(path.join(root, 'b'), path.join(root, 'alias'), 'dir')
  assert.deepEqual(request('node --test alias/different.test.mjs'), expected())
  assert.deepEqual(request('node --test outside/link.test.mjs outside/../x.test.mjs'), expected())
})

test('비밀값이 든 폴더와 파일, 확장식, 잘못된 입력을 버리고 탐색 횟수를 제한한다', () => {
  const { google, github } = fakeSecrets()
  assert.deepEqual(request('node --test ' + google + '/a.test.mjs ' + github + '.test.mjs ' +
    'a/*.test.mjs b/[12].test.js "$DIR/a.test.mjs" ./ok.test.mjs'), expected('ok.test.mjs'))
  for (const invalid of [null, {}, [], 1, '', 'node --test \0a.test.mjs', 'node --test ' + 's'.repeat(33_000)]) {
    assert.deepEqual(request(invalid), none)
  }
  const files = Array.from({ length: 45 }, (_, i) => 'a/' + i + '.test.mjs')
  assert.deepEqual(request('node --test ' + files.join(' ')), expected(...files.slice(0, 40)))
})
