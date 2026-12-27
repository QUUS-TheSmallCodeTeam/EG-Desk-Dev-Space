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
const request = (command, cwd = root) => testRequest(command, cwd, root)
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
    'node --test-name-pattern foo.test.mjs', 'node --test-only foo.test.mjs', 'node script.js --test a.test.mjs',
    'node -e "node --test a.test.mjs"', 'node --eval=code --test a.test.mjs', 'python3 main.py test_other.py',
    'python -m compileall test_other.py', '*/node --test a.test.mjs', 'echo "$(echo "x; node --test fake.test.mjs; x")"',
    'echo "x \\"; node --test fake.test.mjs"', "git commit -m 'a\nnode --test fake.test.mjs'",
    "sh -c 'node --test fake.test.mjs'", "cat <<'END'\nnode --test fake.test.mjs\nEND",
    'echo $(node --test fake.test.mjs)', 'echo foo # node --test fake.test.mjs', 'node --test "broken.test.mjs',
  ]) assert.deepEqual(request(cmd), none, cmd)
})

test('전체 시험과 스크립트 요청에서 개별 파일의 포함 여부를 추정하지 않는다', () => {
  for (const cmd of ['npm test', 'npm run test', 'pnpm test', 'yarn run test', 'cargo test', 'node --test',
    'npm test -- a.test.mjs', 'cargo test example.test.mjs', 'node --test **/*.test.mjs "$TARGET.test.mjs"',
    'node --test $(echo pretend.test.mjs)']) {
    assert.deepEqual(request(cmd), expected(), cmd)
  }
})

test('작업 폴더가 바뀌거나 유효하지 않으면 그 뒤의 경로를 추정하지 않는다', () => {
  for (const cmd of ['cd a && node --test same.test.mjs', 'pushd b; python3 test_pair.py',
    'env -C a node --test same.test.mjs', 'env --chdir=b node --test same.test.mjs']) {
    assert.deepEqual(request(cmd), expected(), cmd)
  }
  assert.deepEqual(request('node --test first.test.mjs; cd b; node --test second.test.mjs'), expected('first.test.mjs'))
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
  for (const invalid of [null, {}, [], 1, '', 'node --test \0a.test.mjs', 'node --test ' + 's'.repeat(20_000)]) {
    assert.deepEqual(request(invalid), none)
  }
  const files = Array.from({ length: 45 }, (_, i) => 'a/' + i + '.test.mjs')
  assert.deepEqual(request('node --test ' + files.join(' ')), expected(...files.slice(0, 40)))
})
