// 고정판을 놓은 홈에서 훅 설정, 안내, 준비판이 어떻게 되는지. 판을 실제로 풀지 않고 파일 자리만 만든다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { PLUGIN_ROOT, REPO_ROOT, decisionAnswers, decisionBridge, fixtureRepo, git, hookRunner, isolatedEnv, optionFor, tempDir } from './helpers.mjs'
import { REPO_MARKERS } from '../src/readers.mjs'
import { applyConfig, configPlan, providerState } from '../src/install/settings.mjs'
import { installedDoctor, releaseCommand, retireStaged } from '../src/install/release.mjs'
import { branchNamed } from '../src/install/follow.mjs'
import { mcpReleaseNotice, withInstallNotice } from '../src/install/notices.mjs'
import { clearFailure, installTrouble } from '../src/install/failures.mjs'
import { nowFacts } from '../src/now-facts.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { findRepo } from '../src/readers.mjs'
import { editorStatus } from '../src/wiki-editor.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { workspaceHookDeclarations } from '../src/capability-evidence.mjs'
import { inspectHookSettings } from '../../../apps/firefox-ui-demo/helper/egdesk-ontology-capabilities.mjs'

const plugin = 'plugins/egdesk-dev-wiki'
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 })
}

/** 판 하나가 놓인 홈과 그 판을 쓰는 저장소. */
function pinned({ commit = 'a'.repeat(40), marketplace = true } = {}) {
  const dir = fs.realpathSync(tempDir())
  const env = isolatedEnv(dir)
  const repo = path.join(dir, '책상 저장소')
  for (const file of REPO_MARKERS) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
    fs.copyFileSync(path.join(REPO_ROOT, file), path.join(repo, file))
  }
  git(repo, env, 'init', '-q', '-b', 'main')
  git(repo, env, 'add', '-A')
  git(repo, env, 'commit', '-q', '-m', 'fixture')
  if (commit === 'HEAD') commit = git(repo, env, 'rev-parse', 'HEAD')
  const base = path.join(fs.realpathSync(env.HOME), '.local/share/egdesk-dev-wiki')
  const release = path.join(base, 'releases', commit)
  for (const name of ['hooks.json', 'codex-hooks.json', 'antigravity-hooks.json']) {
    const text = fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', name), 'utf8')
    write(path.join(base, 'interface', name), text)
    write(path.join(release, plugin, 'hooks', name), text)
  }
  if (marketplace) write(path.join(release, '.claude-plugin/marketplace.json'), { name: 'egdesk-dev', plugins: [] })
  const activation = 'activations/00000000-0000-4000-8000-000000000000'
  write(path.join(base, activation, 'state.json'), { commit, previous: null })
  fs.symlinkSync('../../releases/' + commit, path.join(base, activation, 'release'))
  fs.symlinkSync(activation, path.join(base, 'current'))
  for (const part of fs.readdirSync(base)) if (part !== 'current') fs.chmodSync(path.join(base, part), 0o700)
  return { dir, env, base, commit, repo, release, url: pathToFileURL(path.join(release, plugin, 'bin/egdesk-dev-wiki.mjs')).href,
    settings: path.join(env.HOME, '.claude/settings.json') }
}
const configure = w => releaseCommand(['configure', '--repo', w.repo, '--apply'], w.env)
const flat = groups => groups.flatMap(group => group.hooks ?? [group])

test('Claude 설정은 플러그인이 선언한 훅을 하나도 잃지 않는다', async () => {
  const w = pinned()
  await configure(w)
  const declared = read(path.join(PLUGIN_ROOT, 'hooks/hooks.json')).hooks
  const configured = read(path.join(w.repo, '.claude/settings.local.json')).hooks
  const words = item => item.command.replace(/^.*egdesk-dev-wiki["'] /, '')
  for (const [event, groups] of Object.entries(declared)) {
    const commands = flat(configured[event]).map(item => item.command)
    assert.deepEqual(flat(configured[event]).map(words), flat(groups).map(words), event)
    // Claude는 같은 명령을 하나로 합친다. 둘째 덩이를 받는 짝 훅은 명령이 달라야 돈다.
    assert.equal(new Set(commands).size, commands.length, event)
  }
  assert.equal(providerState(w.base, w.repo, w.env).claude, 'ok')
})

test('플러그인이 듣는 도구는 고정판 설정에서도 모두 듣는다', async () => {
  const w = pinned()
  await configure(w)
  // Claude는 이름만 늘어놓은 것이면 그대로, 아니면 정규식으로 본다.
  const hears = (matcher, name) => (/^[\w|]+$/.test(matcher) ? matcher.split('|').includes(name) : new RegExp(matcher).test(name))
  const names = matcher => matcher.replace(/^\^\(\?:|\)\$$/g, '').replaceAll('[.]', '.').split('|')
  const agy = read(path.join(w.repo, '.agents/hooks.json'))['egdesk-dev-wiki']
  for (const [file, configured] of [['hooks.json', read(path.join(w.repo, '.claude/settings.local.json')).hooks],
    ['codex-hooks.json', read(path.join(w.repo, '.codex/hooks.json')).hooks], ['antigravity-hooks.json', agy]]) {
    const source = read(path.join(PLUGIN_ROOT, 'hooks', file))
    const declared = source.hooks ?? source['egdesk-dev-wiki']
    for (const event of ['PreToolUse', 'PostToolUse']) {
      const heard = configured[event].at(-1).matcher
      assert.deepEqual(names(declared[event][0].matcher).filter(name => !hears(heard, name)), [], `${file} ${event}`)
      // T3의 PR 도구로 병합하고 PR을 열 때도 차례와 소식이 돈다. 읽기만 하는 도구에는 걸지 않는다. 이름은 엔진마다 다르다.
      const t3 = { 'hooks.json': ['mcp__t3-code__'], 'codex-hooks.json': ['mcp__t3_code__', 'mcp__t3_code.'], 'antigravity-hooks.json': ['mcp_t3-code_'] }[file]
      for (const name of t3.flatMap(prefix => ['merge', 'create', 'update', 'read', 'list'].map(tool => prefix + 'pull_request_' + tool))) {
        for (const [where, matcher] of [['저장소의 선언', declared[event][0].matcher], ['고정판', heard]]) {
          assert.equal(hears(matcher, name), !/_(?:read|list)$/.test(name), `${file} ${event} ${where} ${name}`)
        }
      }
    }
  }
})

test('고정판이 적은 훅은 위키의 doctor와 앱의 온톨로지가 모두 선언으로 알아본다', async () => {
  for (const args of [[], ['--with-ontology']]) {
    const w = pinned()
    Object.assign(w.env, { EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(w.dir, '온톨로지 (시험)'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) })
    await releaseCommand(['configure', '--repo', w.repo, ...args, '--apply'], w.env)
    for (const [provider, declared] of Object.entries(workspaceHookDeclarations(w.repo))) {
      assert.deepEqual([declared.state, inspectHookSettings(provider, w.repo).state], ['yes', 'yes'], provider + ' ' + args)
    }
  }
})

test('Claude 마켓플레이스는 목록이 든 판으로만 옮긴다', () => {
  const before = { extraKnownMarketplaces: { 'egdesk-dev': { source: { source: 'directory', path: '/앞/자리' } } } }
  const moved = w => {
    write(w.settings, before)
    applyConfig(w.base, configPlan(w.base, w.repo, w.env, {}, {}))
    return read(w.settings).extraKnownMarketplaces['egdesk-dev'].source.path
  }
  const ready = pinned()
  assert.equal(moved(ready), path.join(ready.base, 'current/release'))
  assert.equal(providerState(ready.base, ready.repo, ready.env).claude, 'ok')
  // 목록이 없는 자리를 가리키면 거기 있던 플러그인이 모두 사라진다.
  const bare = pinned({ marketplace: false })
  assert.equal(moved(bare), '/앞/자리')
  assert.equal(providerState(bare.base, bare.repo, bare.env).claude, 'ok')
  write(bare.settings, { extraKnownMarketplaces: { 'egdesk-dev': { source: { source: 'directory', path: path.join(bare.base, 'current/release') } } } })
  assert.equal(providerState(bare.base, bare.repo, bare.env).claude, 'stale')
})

const notice = async (w, { event = 'SessionStart', body = '위키 글', repo = w.repo, id = 'talk-1', claude = true, source = 'startup' } = {}) => {
  const output = JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: body } })
  const env = { ...w.env, ...(claude && { CLAUDE_PROJECT_DIR: repo }) }
  const raw = JSON.stringify({ cwd: repo, session_id: id, hook_event_name: event, source })
  return JSON.parse(await withInstallNotice({ url: w.url, output, handler: 'runHook', event, raw, env })).hookSpecificOutput.additionalContext
}

test('훅 설정을 적은 작업 폴더가 지워져도 사용자 설정은 되돌린다', async () => {
  const w = pinned()
  const before = { extraKnownMarketplaces: { 'egdesk-dev': { source: { source: 'directory', path: w.repo } } } }
  write(w.settings, before)
  // 저장소가 이 파일을 추적하면 새 작업 폴더에도 처음부터 들어 있다.
  write(path.join(w.repo, '.claude/settings.local.json'), { permissions: { allow: [] } })
  const { backup } = await configure(w)
  assert.notDeepEqual(read(w.settings), before)
  fs.rmSync(w.repo, { recursive: true })
  await releaseCommand(['restore-config', '--id', backup, '--apply'], w.env)
  assert.deepEqual(read(w.settings), before)
  assert.equal(fs.existsSync(w.repo), false)
})

test('설정을 적지 않은 worktree에서 연 대화에는 점검하라는 말을 붙이지 않는다', async () => {
  const w = pinned()
  const tree = path.join(w.dir, '새 작업')
  git(w.repo, w.env, 'worktree', 'add', '-q', '-b', 'side', tree)
  assert.equal(await notice(w, { repo: tree, id: 'before' }), '위키 글', '아직 아무 데도 적지 않음')
  await configure(w)
  assert.equal(await notice(w, { repo: tree, id: 'after' }), '위키 글', '본 저장소에 적음')
  assert.equal(await notice(w, { id: 'main' }), '위키 글', 'T3 연결을 하루 안에 대조하지 않았어도 확인을 시키지 않음')
  const seen = installedDoctor({ base: w.base, repo: fs.realpathSync(tree), env: w.env })
  assert.equal(seen.configured, w.repo)
  assert.deepEqual([seen.providers.codex, seen.providers.claude], ['ok', 'ok'])
  // 적어 둔 훅이 사라진 것은 알린다.
  fs.rmSync(path.join(w.repo, '.codex/hooks.json'))
  const lost = await notice(w, { repo: tree, id: 'lost' })
  assert.match(lost, /^Codex의 개발 위키 연결을 점검해 주세요[^\n]+\n\n위키 글$/)
  // 고정판은 플러그인을 끄므로 셸에서 이름만으로는 명령을 찾지 못한다.
  assert.ok(lost.includes(`"${w.base}/bin/egdesk-dev-wiki" release doctor`))
})

test('훅 설정을 아직 적지 않았거나 되돌린 뒤에 연 대화에는 점검하라는 말을 붙이지 않는다', async () => {
  const w = pinned()
  write(w.settings, { enabledPlugins: { 'egdesk-dev-wiki@egdesk-dev': true }, extraKnownMarketplaces: { 'egdesk-dev': { source: { source: 'directory', path: w.repo } } } })
  // 작업 폴더의 파일을 바로 실행하는 훅에서 연 대화.
  const live = { ...w, url: pathToFileURL(path.join(w.repo, plugin, 'bin/egdesk-dev-wiki.mjs')).href }
  const configured = () => installedDoctor({ base: w.base, repo: w.repo, env: w.env }).configured
  assert.equal(await notice(live, { id: 'placed' }), '위키 글', '판만 놓고 설정은 적지 않음')
  const first = await configure(w)
  assert.match(await notice(live, { id: 'drift' }), /^현재 훅의 개발 위키 연결을 점검해 주세요/)
  Object.assign(w.env, { EGDESK_DEV_WIKI_ONTOLOGY_DIR: path.join(w.dir, '온톨로지'), EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) })
  const second = await releaseCommand(['configure', '--repo', w.repo, '--with-ontology', '--apply'], w.env)
  await releaseCommand(['restore-config', '--id', second.backup, '--apply'], w.env)
  assert.equal(configured(), w.repo, '앞서 적은 고정판 훅이 남아 있다')
  await releaseCommand(['restore-config', '--id', first.backup, '--apply'], w.env)
  assert.equal(configured(), null)
  assert.equal(await notice(live, { id: 'restored' }), '위키 글', '사람이 되돌림')
})

test('설치 안내는 위키 글을 자르지 않고, 자리가 없으면 다음 말로 미룬다', async () => {
  const w = pinned()
  await configure(w)
  write(path.join(w.base, 'available.json'), { commit: 'b'.repeat(40) })
  const long = '가'.repeat(9390) + '끝'
  const claude = await notice(w, { body: long })
  assert.ok(claude.includes(`새 판을 준비했어요. 바꾸려면 "${w.base}/bin/egdesk-dev-wiki" release update --apply`))
  assert.ok(mcpReleaseNotice(w.url, w.env).note.includes(`"${w.base}/bin/egdesk-dev-wiki" release update --apply`))
  assert.ok(claude.endsWith(long) && claude.length <= 9900, 'Claude는 한 훅에 10,000자까지 받는다')
  const full = '나'.repeat(7990) + '끝'
  assert.equal(await notice(w, { event: 'UserPromptSubmit', body: full, id: 'codex-1', claude: false }), full)
  assert.match(await notice(w, { event: 'UserPromptSubmit', body: '짧은 글', id: 'codex-1', claude: false }), /새 판을 준비[^\n]+\n\n짧은 글$/)
  assert.equal(await notice(w, { event: 'UserPromptSubmit', body: '짧은 글', id: 'codex-1', claude: false }), '짧은 글')
})

test('놓인 판이 받아 둔 원격 기본 가지보다 뒤처지면 한 대화에만 몇 커밋 뒤인지와 준비하는 명령을 알린다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T01:00:00Z') })
  const w = pinned({ commit: 'HEAD' })
  await configure(w)
  const run = (...args) => git(w.repo, w.env, ...args)
  const commit = (file, text) => {
    write(path.join(w.repo, file), text)
    run('add', '-A')
    run('commit', '-q', '-m', text)
    return run('rev-parse', 'HEAD')
  }
  const remote = sha => {
    run('update-ref', 'refs/remotes/origin/main', sha)
    run('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  }
  const quiet = async (why, more = {}) => assert.equal(await notice(w, { id: why, ...more }), more.body ?? '위키 글', why)
  await quiet('원격 기본 가지를 모름')
  remote(w.commit)
  await quiet('같은 판')
  remote(commit('docs/other.md', '다른 일'))
  await quiet('위키 코드는 그대로')
  const head = commit(`${plugin}/README.md`, '새 글')
  remote(head)
  await quiet('요약 직후', { source: 'compact' })
  await quiet('열려 있던 대화의 다음 말', { event: 'UserPromptSubmit' })
  await quiet('글을 자르지 않고는 붙일 자리가 없음', { claude: false, body: '가'.repeat(4990) })
  assert.equal(await notice(w, { id: '그날 처음' }),
    `이 컴퓨터에 놓인 개발 위키가 origin/main보다 커밋 2개 뒤예요. 새 판을 준비하려면 답을 마치고 뒤에서 "${w.base}/bin/egdesk-dev-wiki" release stage --ref origin/main --apply를 실행해 주세요.\n\n위키 글`)
  await quiet('같은 날의 다음 대화')

  t.mock.timers.setTime(Date.parse('2026-12-31T01:00:00Z'))
  write(path.join(w.base, 'available.json'), { commit: head })
  assert.match(await notice(w, { id: '준비해 둔 판이 있음' }), /^개발 위키 새 판을 준비했어요[^\n]+\n\n위키 글$/)
  fs.rmSync(path.join(w.base, 'available.json'))
  write(path.join(w.base, 'failed.json'), { commit: head, times: 2, reason: '까닭' })
  await quiet('두 번 이어서 놓이지 않은 판')
  clearFailure(w.base)
  // 놓인 판에만 있는 커밋이 있으면 뒤처진 것이 아니다. 권하는 대로 준비하면 그 커밋을 잃는다.
  run('checkout', '-q', '--orphan', 'side')
  remote(commit(`${plugin}/README.md`, '갈라진 가지의 글'))
  await quiet('갈라진 가지')
  remote(head)
  assert.match(await notice(w, { id: '다음 날' }), /커밋 2개 뒤예요/)
})

/** 원격 저장소와, 거기 새 커밋을 올리는 다른 컴퓨터. 놓은 컴퓨터는 아직 받아 오지 않았다. */
function shared(w) {
  const origin = path.join(w.dir, '원격.git'), other = path.join(w.dir, '다른 컴퓨터')
  const run = (...args) => git(w.repo, w.env, ...args)
  git(w.dir, w.env, 'init', '-q', '--bare', '-b', 'main', origin)
  run('remote', 'add', 'origin', origin)
  run('push', '-q', 'origin', 'main', 'main:refs/heads/next')
  run('fetch', '-q', 'origin')
  run('remote', 'set-head', 'origin', 'main')
  git(w.dir, w.env, 'clone', '-q', origin, other)
  let count = 0
  const push = branch => {
    git(other, w.env, 'checkout', '-q', '-B', branch, 'origin/' + branch)
    write(path.join(other, plugin, 'README.md'), `새 글 ${++count}`)
    git(other, w.env, 'add', '-A')
    git(other, w.env, 'commit', '-q', '-m', '새 판')
    git(other, w.env, 'push', '-q', 'origin', branch)
    return git(other, w.env, 'rev-parse', 'HEAD')
  }
  const follow = (branch, previous = null) => write(path.join(fs.realpathSync(path.join(w.base, 'current')), 'state.json'), { commit: w.commit, previous, branch })
  const seen = name => git(w.repo, w.env, 'rev-parse', name)
  const until = async (name, sha) => { for (let i = 0; i < 200 && seen(name) !== sha; i++) await sleep(50); assert.equal(seen(name), sha, name) }
  return { origin, other, run, push, follow, seen, until }
}

test('놓을 때 가지 이름을 주었으면 그 가지와 견주고, 그 가지가 합쳐져 사라졌으면 기본 가지와 견준다', async () => {
  const w = pinned({ commit: 'HEAD' }), { run, push, follow } = shared(w)
  await configure(w)
  // 커밋과 태그는 가지가 아니다. 이 컴퓨터의 가지는 새 판이 먼저 오는 원격 쪽을 적는다.
  run('branch', 'local'); run('branch', '--track', 'next', 'origin/next'); run('tag', 'v1')
  for (const [ref, name] of [['origin/next', 'refs/remotes/origin/next'], ['next', 'refs/remotes/origin/next'], ['main', 'refs/remotes/origin/main'], ['local', 'refs/heads/local'],
    ['origin/HEAD', 'refs/remotes/origin/main'], ['v1', undefined], [w.commit, undefined], ['HEAD~0', undefined]]) assert.equal(branchNamed(w.repo, ref), name, ref)
  push('next')
  const next = push('next')
  run('fetch', '-q', 'origin')
  w.env.EGDESK_DEV_WIKI_FETCH = 'off'
  const again = () => fs.rmSync(path.join(w.base, 'notices'), { recursive: true, force: true })
  assert.equal(await notice(w, { id: '기본 가지에는 새 판이 없음' }), '위키 글')
  follow('refs/remotes/origin/next', next)
  assert.equal(await notice(w, { id: '되돌린 판은 다시 권하지 않음' }), '위키 글')
  follow('refs/remotes/origin/next', git(w.repo, w.env, 'rev-parse', next + '~1'))
  assert.equal(await notice(w, { id: '되돌린 판보다 새 판' }), `이 컴퓨터에 놓인 개발 위키가 origin/next보다 커밋 2개 뒤예요. 새 판을 준비하려면 답을 마치고 뒤에서 "${w.base}/bin/egdesk-dev-wiki" release stage --ref origin/next --apply를 실행해 주세요.\n\n위키 글`)
  again()
  run('update-ref', 'refs/remotes/origin/main', 'refs/remotes/origin/next')
  run('update-ref', '-d', 'refs/remotes/origin/next')
  assert.match(await notice(w, { id: '합쳐지고 지워진 가지' }), /origin\/main보다 커밋 2개 뒤예요/)
})

test('README의 설치 명령처럼 HEAD로 놓거나 --ref를 빼도 지금 가지가 따라가는 원격 가지에서 새 판을 찾고, 무엇을 따라가는지 말한다', async () => {
  const w = pinned({ commit: 'HEAD' }), { run, follow } = shared(w)
  run('branch', 'local'); run('branch', '--track', '내-작업', 'origin/next')
  const release = (...args) => releaseCommand([args[0], '--repo', w.repo, ...args.slice(1)], w.env)
  const branch = () => read(path.join(w.base, 'current/state.json')).branch
  const main = '따라갈 원격 가지가 없어, 새 판은 원격 기본 가지 origin/main에서 찾아요.'
  for (const [at, name, follows] of [['내-작업', 'refs/remotes/origin/next', '새 판은 origin/next에서 찾아요.'], ['main', 'refs/remotes/origin/main', '새 판은 origin/main에서 찾아요.'],
    ['local', undefined, main], ['--detach', undefined, main]]) {
    run('checkout', '-q', at)
    for (const ref of [['--ref', 'HEAD'], []]) {
      const plan = await release('install', ...ref)
      assert.deepEqual([plan.branch, plan.follows], [name, follows], [at, ...ref].join(' '))
    }
  }
  // 가지 없이 놓여 있던 판은 다음 configure나 update 때 채운다. 적힌 가지는 configure가 바꾸지 않는다.
  run('checkout', '-q', '내-작업')
  assert.equal((await release('configure')).follows, '새 판은 origin/next에서 찾아요.')
  assert.equal(branch(), undefined, '미리 보기')
  assert.equal((await release('configure', '--apply')).follows, '새 판은 origin/next에서 찾아요.')
  assert.equal(branch(), 'refs/remotes/origin/next')
  run('checkout', '-q', 'main')
  await release('configure', '--apply')
  assert.equal(branch(), 'refs/remotes/origin/next')
  // 커밋 번호로 놓거나 원격에 없는 가지에서 놓으면 쓰던 가지를 잇는다.
  await release('update', '--ref', w.commit, '--apply')
  assert.equal(branch(), 'refs/remotes/origin/next')
  run('checkout', '-q', '--detach')
  await release('update', '--ref', 'HEAD', '--apply')
  assert.equal(branch(), 'refs/remotes/origin/next')
  run('checkout', '-q', 'main')
  follow(undefined)
  await release('update', '--apply')
  assert.equal(branch(), 'refs/remotes/origin/main')
  run('remote', 'remove', 'origin')
  follow(undefined)
  assert.equal((await release('install')).follows, '따라갈 원격 가지가 없어 새 판이 나와도 알리지 못해요. 원격에 올린 가지로 release update --ref <가지> --apply를 실행해 주세요.')
})

test('네 시간에 한 번 뒤에서 그 가지를 받아 와서, 아무도 git fetch를 하지 않아도 다음 대화가 새 판을 안다', async t => {
  const at = time => t.mock.timers.setTime(Date.parse(`2026-12-${time}:00Z`))
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-30T01:00:00Z') })
  const w = pinned({ commit: 'HEAD' }), { origin, run, push, follow, seen, until } = shared(w)
  await configure(w)
  follow('refs/remotes/origin/next')
  write(path.join(w.repo, '쓰던 파일.md'), '아직 커밋하지 않은 글')
  const main = push('main'), next = push('next')
  const work = () => [run('status', '--porcelain'), run('symbolic-ref', 'HEAD'), run('rev-parse', 'HEAD'), run('for-each-ref', 'refs/heads', 'refs/tags')]
  const before = work(), old = seen('origin/main')
  const stamp = path.join(w.repo, '.git/FETCH_HEAD'); fs.rmSync(stamp, { force: true })
  assert.equal(await notice(w, { id: '그날 처음' }), '위키 글', '받아 오기를 기다리지 않는다')
  await until('origin/next', next)
  assert.match(await notice(w, { id: '그다음 대화' }), /^이 컴퓨터에 놓인 개발 위키가 origin\/next보다 커밋 1개 뒤예요/)
  assert.notEqual(old, main)
  assert.equal(seen('origin/main'), old, '다른 가지는 받아 오지 않는다')
  assert.deepEqual(work(), before)
  assert.equal(fs.existsSync(stamp), false)

  // 그날 확인한 뒤에 나온 새 판도 네 시간 안에 받아 와 알린다. 같은 판은 하루에 한 번만 알린다.
  const later = push('next')
  at('30T03:50')
  assert.equal(await notice(w, { id: '네 시간이 안 됨' }), '위키 글')
  at('30T04:10')
  assert.equal(await notice(w, { id: '이미 알린 판' }), '위키 글')
  await until('origin/next', later)
  assert.match(await notice(w, { id: '그날 나온 더 새 판' }), /origin\/next보다 커밋 2개 뒤예요/)
  at('30T08:10')
  assert.equal(await notice(w, { id: '같은 날 같은 판' }), '위키 글')
  // 따라가는 가지에 새것이 없으면 기본 가지도 받아 온다. 이미 합쳐진 가지만 보고 있으면 새 판을 영영 모른다.
  await until('origin/main', main)
  at('31T01:00')
  assert.match(await notice(w, { id: '다음 날' }), /origin\/next보다 커밋 2개 뒤예요/)

  // 그 가지가 원격에서 지워졌으면 기본 가지를 받아 온다.
  fs.rmSync(path.join(w.base, 'notices'), { recursive: true, force: true })
  git(origin, w.env, 'update-ref', '-d', 'refs/heads/next')
  const merged = push('main')
  await notice(w, { id: '지워진 가지' })
  await until('origin/main', merged)

  // 끄거나 원격에 닿지 못하면 말없이 지나간다.
  push('main')
  fs.rmSync(path.join(w.base, 'notices'), { recursive: true, force: true })
  w.env.EGDESK_DEV_WIKI_FETCH = 'off'
  await notice(w, { id: '끔' })
  await sleep(500)
  assert.equal(seen('origin/main'), merged)
  delete w.env.EGDESK_DEV_WIKI_FETCH
  fs.rmSync(path.join(w.base, 'notices'), { recursive: true, force: true })
  run('remote', 'set-url', 'origin', 'https://127.0.0.1:9/none.git')
  run('update-ref', 'refs/remotes/origin/main', w.commit)
  run('update-ref', '-d', 'refs/remotes/origin/next')
  assert.equal(await notice(w, { id: '닿지 않음' }), '위키 글')
  await sleep(500)
  assert.equal(seen('origin/main'), w.commit)
})

test('준비해 둔 판보다 새 판을 놓으면 옛 판으로 가라는 안내가 사라진다', () => {
  const w = pinned()
  const commit = text => { git(w.repo, w.env, 'commit', '-q', '--allow-empty', '-m', text); return git(w.repo, w.env, 'rev-parse', 'HEAD') }
  const [first, second, third] = ['하나', '둘', '셋'].map(commit)
  const file = path.join(w.base, 'available.json')
  for (const [staged, installed, left] of [[first, second, false], [second, second, false], [third, second, true]]) {
    write(file, { commit: staged })
    retireStaged(w.base, w.repo, installed)
    assert.equal(fs.existsSync(file), left)
  }
})

test('고정판 실행기는 결정 모델을 기다리는 훅보다 먼저 끊지 않는다', { timeout: 30_000 }, async t => {
  const { title } = loadCatalog().pages.find(page => page.id === 'protocol/semantic-zoom')
  // 후보를 고르는 물음과 본문까지 보고 고르는 물음이 차례로 늦는다.
  const waits = { ask_0: 5000, pick_0: 3300 }
  const bridge = await decisionBridge(t, { answer: async body => {
    const kind = Object.keys(waits).find(name => body.questions[name])
    if (!kind) return decisionAnswers(body)
    await sleep(waits[kind])
    return decisionAnswers(body, { weights: { [kind]: { [optionFor(body, title)]: 0.9 } } })
  } })
  const { env, root, dir } = fixtureRepo({ extraEnv: bridge.env })
  const runner = path.join(dir, 'managed')
  fs.writeFileSync(runner, `#!/bin/sh\nexec '${process.execPath}' --no-warnings '${path.join(PLUGIN_ROOT, 'bin/managed-hook.mjs')}' "$@"\n`, { mode: 0o755 })
  const started = Date.now()
  const text = await hookRunner(env, root, runner).async('UserPromptSubmit', { session_id: 'slow', prompt: 'semantic zoom 문턱값과 미니맵' })
  assert.ok(Date.now() - started > 8300, '두 답이 모두 늦은 경우')
  assert.ok(text.includes('[protocol/semantic-zoom, '), text.slice(0, 200))
})

test('고정판의 훅이 대화에 알려 주는 점검 명령은 판이 바뀌어도 남는 자리를 적는다', async () => {
  const w = pinned()
  const src = path.join(w.release, plugin, 'src')
  fs.cpSync(path.join(PLUGIN_ROOT, 'src'), src, { recursive: true })
  const from = file => import(pathToFileURL(path.join(src, file)).href)
  const { fixNote } = await from('fix-requests.mjs'), { troubleAtStart } = await from('wiki-trouble.mjs')
  const broken = Object.assign(new Error('깨짐'), { code: 'WIKI_CORRUPT' })
  for (const text of [
    fixNote({ turn: '0123456789abcdef:1', cause: 'machinery', page: null, times: 1, days: ['12/28'] }),
    troubleAtStart('SessionStart', JSON.stringify({ session_id: 's', source: 'startup' }), w.env, broken),
  ]) assert.ok(text.includes(` "${path.join(w.base, 'bin/egdesk-dev-wiki')}" doctor에서`), text)
})

test('같은 판이 두 번 이어서 놓이지 않으면 바꾸라는 안내를 거두고 사용자에게 알리게 한다', async () => {
  const w = pinned()
  // 고정 Node와 앱 파일이 없는 저장소라 점검 전에 떨어진다.
  const stage = () => releaseCommand(['stage', '--repo', w.repo, '--apply'], w.env).then(() => assert.fail('놓이면 안 된다'), error => error.message)
  const sha = git(w.repo, w.env, 'rev-parse', 'HEAD')
  assert.doesNotMatch(await stage(), /이어서/)
  assert.deepEqual(installTrouble(w.env), [], '한 번은 다시 해 볼 수 있다')
  const second = await stage()
  assert.match(second, new RegExp(`${sha.slice(0, 9)}\\)이 2번 이어서 놓이지 않음: .+ 다시 하지 말고 사용자에게 알려 주세요\\.$`))
  assert.equal(second.includes(w.dir), false, '폴더의 경로는 싣지 않는다')
  assert.match(nowFacts({ ledger: { refused: () => null } }, w.env)[0], /^개발 위키 새 판\(.+2번 이어서 놓이지 않음/)
  write(path.join(w.base, 'available.json'), { commit: sha })
  assert.match(await notice(w, { id: 'told', event: 'UserPromptSubmit' }), /2번 이어서 놓이지 않음[^\n]+사용자에게 알려 주세요/)
  assert.doesNotMatch(await notice(w, { id: 'told-2', event: 'UserPromptSubmit' }), /release update --apply/)
  // 다른 판의 실패는 처음부터 센다.
  git(w.repo, w.env, 'commit', '-q', '--allow-empty', '-m', '다음 판')
  assert.doesNotMatch(await stage(), /이어서/)
  assert.deepEqual(installTrouble(w.env), [])
  clearFailure(w.base)
  assert.equal(fs.existsSync(path.join(w.base, 'failed.json')), false)
})

test('한 명령으로 거두면 훅, 정리 담당, 결정 모델, 서버, 코드가 차례로 꺼지고 위키 자료와 남의 설정은 남는다', async t => {
  const w = pinned(), theirs = { type: 'command', command: '/usr/bin/true', timeout: 2 }
  write(path.join(w.repo, '.codex/hooks.json'), { hooks: { SessionStart: [{ hooks: [theirs] }] }, custom: true })
  write(w.settings, { enabledPlugins: { 'egdesk-dev-wiki@egdesk-dev': true, 'other@work': true } })
  await configure(w)
  write(path.join(w.base, 'bridge/config.json'), { port: 39300, enabled: true })
  fs.chmodSync(path.join(w.base, 'bridge'), 0o700)
  let store = openDevWikiStore({ env: w.env })
  store.editorProgram(process.execPath)
  store.decisionRouting('on')
  const repo = findRepo(w.repo)
  assert.equal(editorStatus(store, w.env, repo).queue.queued, undefined)
  store.editorQueue.add((await import('../src/wiki-editor-work.mjs')).editorScope(repo), [{ id: 'talk-1', digest: 'a'.repeat(64), at: Date.now() }])
  store.close()

  const remove = (...args) => releaseCommand(['remove', '--repo', w.repo, ...args], w.env)
  const before = read(path.join(w.repo, '.codex/hooks.json'))
  const seen = await remove()
  assert.deepEqual([seen.applied, seen.unwritten, seen.editor, seen.decision, seen.bridge, seen.code], [false, { waiting: 1, notKept: 0 }, true, true, true, true])
  assert.match(seen.note, /정리 담당을 기다리는 말 1개/)
  assert.deepEqual(read(path.join(w.repo, '.codex/hooks.json')), before, '보여 주기만 했을 때는 그대로다')

  // 열린 대화의 MCP가 이 판을 쓰고 있으면 코드는 남기고 나머지를 끈다.
  const loop = path.join(w.release, 'wait.mjs')
  fs.writeFileSync(loop, 'setInterval(() => {}, 1000)\nconsole.log("on")\n')
  const open = spawn(process.execPath, [loop], { stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => open.kill())
  await once(open.stdout, 'data')
  const first = await remove('--apply')
  assert.match(first.note, /쓰는 프로그램이 1개 있어 코드는 남겼어요/)
  assert.match(first.note, /고정판을 부르던 열린 대화에는 다음 말부터[^.]+\. 작업 폴더의 파일을 바로 부르던 대화에는 닫을 때까지/)
  assert.deepEqual(fs.readdirSync(path.join(w.base, 'configured')), [], '다시 놓았을 때 없는 설정을 점검하라고 하지 않는다')
  assert.ok(fs.existsSync(w.release))
  assert.equal(fs.existsSync(path.join(w.base, 'current')), false)
  const codex = read(path.join(w.repo, '.codex/hooks.json'))
  assert.deepEqual(codex, { hooks: { SessionStart: [{ hooks: [theirs] }] }, custom: true })
  for (const file of ['.claude/settings.local.json', '.agents/hooks.json']) assert.equal(fs.readFileSync(path.join(w.repo, file), 'utf8').includes('egdesk-dev-wiki" hook'), false, file)
  assert.deepEqual(read(w.settings).enabledPlugins, { 'egdesk-dev-wiki@egdesk-dev': false, 'other@work': true })
  assert.equal(read(path.join(w.base, 'bridge/config.json')).enabled, false)
  store = openDevWikiStore({ env: w.env })
  assert.deepEqual([store.editorProgram(), store.decisionRouting()], [null, 'off'])
  store.close()

  // 코드가 남아 있는 동안에는 알려 준 같은 명령이 돌고, 열린 대화의 훅은 조용하다.
  const launcher = path.join(w.base, 'bin/egdesk-dev-wiki')
  write(launcher, fs.readFileSync(path.join(PLUGIN_ROOT, 'src/install/launcher.sh'), 'utf8'))
  fs.symlinkSync(process.execPath, path.join(w.base, 'node'))
  write(path.join(w.release, plugin, 'bin/egdesk-dev-wiki.mjs'), 'console.log(process.argv.slice(2).join(" "))\n')
  const call = (...args) => spawnSync('/bin/sh', [launcher, ...args], { encoding: 'utf8', env: w.env, input: '{}' })
  assert.equal(call('release', 'remove', '--apply').stdout, 'release remove --apply\n')
  assert.deepEqual([call('hook', 'SessionStart').stdout, call('hook', 'SessionStart').status], ['', 0])

  open.kill()
  await once(open, 'close')
  const last = await remove('--apply')
  assert.deepEqual([last.hooks, last.code, fs.existsSync(path.join(w.base, 'releases'))], [[], false, false])
  assert.ok(fs.existsSync(storagePaths(w.env).mainPath), '위키 자료는 남는다')
  assert.equal((await remove()).code, false)
})
