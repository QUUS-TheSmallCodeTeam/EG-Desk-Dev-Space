// 셸 명령 앞에는 그 명령이 실제로 건드리는 것에 걸린 글만 붙는다.
// 임시 폴더를 지우거나 git 이력을 읽는 명령에 화면과 제품을 설명한 글이 붙던 것을 막는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { loadCatalog } from '../src/indexer.mjs'
import { majorAction, majorPages, majorWork } from '../src/major-actions.mjs'
import { appDataDirectory } from '../src/schema.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, optionFor, WRAPPER } from './helpers.mjs'

const HOME = '/home/fixture', cwd = HOME + '/work/repo'
const env = { HOME, TMPDIR: HOME + '/scratch', EGDESK_DATA_DIR: HOME + '/desk data' }
const kind = (command, options = {}) => majorAction(command, { cwd, env, ...options })

test('지우는 자리가 사용자의 자료나 커밋 이력일 때만 큰 지우기로 읽는다', () => {
  const wiki = '이 컴퓨터에 저장된 위키와 온톨로지 자료 지우기', desk = '이 컴퓨터에 저장된 사용자의 책상 자료 지우기', history = '저장소나 커밋 이력 지우기'
  for (const [command, expected] of [
    ['rm -rf /private/tmp/fixture-run', ''],
    ['T=$(mktemp -d); trap \'rm -rf "$T"\' EXIT', ''],
    ['T=$(mktemp -d); node build.mjs; rm -rf "$T"', ''],
    ['rm -rf "$TMPDIR/run" dist node_modules', ''],
    ['rm -f .git/index.lock', ''],
    ['rm -rf /tmp/clone/.git', ''],
    // 값을 모르는 변수는 무엇을 지우는지 알 수 없다. 짐작으로 붙이지 않는다.
    ['rm -rf "$SOMEWHERE/agent-wiki"', ''],
    ['cd "$SOMEWHERE" && rm -rf agent-wiki .git', ''],
    ['echo "rm -rf $HOME"', ''],
    ['rm -rf "$EGDESK_DATA_DIR/agent-wiki"', wiki],
    ["rm -f '/home/fixture/desk data/ontology/store.sqlite'", wiki],
    ['rm -rf ~/desk\\ data/ontology/*', wiki],
    ['cd "$HOME/desk data" && rm -rf dev-wiki-team', wiki],
    ['D="$HOME/desk data"; rm -rf "$D/desk"', desk],
    ['rm -rf ~', desk],
    ['sudo rm -rf ~/.mozilla/firefox', desk],
    ['rm -rf .git', history],
    ['cd packages && rm -rf ../.git/refs', history],
    ['gh repo delete owner/name', history],
  ]) assert.equal(kind(command), expected, command)
  const standard = path.join(appDataDirectory({}, HOME), 'agent-wiki')
  assert.equal(kind(`rm -rf '${standard}'`, { env: { HOME } }), wiki)
})

test('합치거나 올리거나 되돌리는 git 명령만 읽고, 보기만 하거나 미리 해 보는 명령은 지나간다', () => {
  for (const command of ['git merge-base main HEAD', 'git merge-tree --write-tree main HEAD', 'git merge --abort', 'git push --dry-run origin main', 'git push -n',
    'git reset', 'git reset -q src/a.mjs', 'git restore --staged a', 'git clean -nd', 'git revert --continue', 'git log --grep="git push"', "rg 'git push ; git merge'"]) {
    assert.equal(kind(command), '', command)
  }
  for (const [command, expected] of [['git merge --no-ff topic', '병합'], ['echo "literal; git push"; git merge feature', '병합'], ['gh pr merge 3', '병합'],
    ['git push origin topic', '원격에 올리기 (git push)'], ['git -C "/some where" push', '원격에 올리기 (git push)'], ['if ok; then git push; fi', '원격에 올리기 (git push)'],
    ['git reset --hard origin/main', '커밋이나 고친 파일 되돌리기 (git)'], ['git reset HEAD~1', '커밋이나 고친 파일 되돌리기 (git)'], ['git restore a.mjs', '커밋이나 고친 파일 되돌리기 (git)'],
    ['git clean -fdx', '커밋이나 고친 파일 되돌리기 (git)'], ['npm run deploy', '배포'], ['supabase db push', '데이터베이스 변경']]) {
    assert.equal(kind(command), expected, command)
  }
})

test('사람이 정한 것에, 자료를 지울 때는 지우기를 다룬 글을, 그 밖의 행동에는 개발 절차를 더해 고른다', () => {
  const { pages } = loadCatalog()
  const said = { id: 'note/fixture', decidedBy: 'user', provenance: { verified: 'said' }, sources: [] }
  for (const kind of ['이 컴퓨터에 저장된 위키와 온톨로지 자료 지우기', '이 컴퓨터에 저장된 사용자의 책상 자료 지우기']) {
    const erasing = majorPages(kind, [...pages, said]).map(page => page.id)
    for (const id of ['protocol/managed-data-erasure', 'protocol/desk-recovery-generations', 'note/fixture']) assert.ok(erasing.includes(id), id)
    for (const id of ['vision/uiux-philosophy', 'protocol/briefing', 'protocol/atlas-external-boundary']) assert.ok(!erasing.includes(id), id)
  }
  const ids = majorPages('병합', [...pages, said]).map(page => page.id)
  assert.ok(ids.includes('protocol/dev-wiki-team-edition-and-lease'))
  assert.ok(ids.includes('note/fixture'))
  for (const id of ['vision/uiux-philosophy', 'vision/interaction-contract', 'rule/design-p2-receipt-and-undo', 'protocol/managed-data-erasure', 'protocol/briefing']) {
    assert.ok(pages.some(page => page.id === id), id)
    assert.ok(!ids.includes(id), id)
  }
})

test('세 엔진 모두 임시 폴더를 지울 때는 아무 글도 붙이지 않고, 위키 자료를 지우려 하면 고른 글을 붙인다', async t => {
  const { pages } = loadCatalog()
  const title = pages.find(page => page.id === 'protocol/managed-data-erasure').title
  let broken = false
  const bridge = await decisionBridge(t, { answer: body => {
    if (broken) return { model: 'gemini-decision-2', answers: {} }
    const option = optionFor(body, title)
    return decisionAnswers(body, { weights: Object.fromEntries(Object.keys(body.questions).map(key => [key, option ? { [option]: 0.8 } : {}])) })
  } })
  const repo = fixtureRepo({ extraEnv: bridge.env })
  const data = path.join(appDataDirectory(repo.env, repo.env.HOME), 'agent-wiki', 'old-copy')
  const call = (args, input, provider) => new Promise((resolve, reject) => {
    const child = spawn(WRAPPER, args, { cwd: repo.root, env: { ...repo.env, ...(provider === 'claude' && { CLAUDE_PROJECT_DIR: repo.root }) } })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
    child.on('error', reject)
    child.on('close', () => {
      const reply = out ? JSON.parse(out) : null
      assert.ok(!reply?.decision && !reply?.hookSpecificOutput?.permissionDecision)
      resolve(reply?.hookSpecificOutput?.additionalContext ?? reply?.injectSteps?.[0]?.systemMessage.systemMessage ?? '')
    })
    child.stdin.end(JSON.stringify({ cwd: repo.root, ...input }))
  })
  const run = async (provider, session, command) => {
    if (provider !== 'antigravity') return call(['hook', 'PreToolUse'], { session_id: session, ...(provider === 'claude'
      ? { tool_name: 'Bash', tool_input: { command } } : { tool_name: 'exec_command', tool_input: { cmd: command } }) }, provider)
    assert.equal(await call(['hook-agy', 'PreToolUse'], { conversationId: session, toolCall: { name: 'run_command', args: { CommandLine: command } } }), '')
    return call(['hook-agy', 'PreInvocation'], { conversationId: session, invocationNum: 1 })
  }
  for (const provider of ['claude', 'codex', 'antigravity']) {
    assert.equal(await run(provider, provider + '-one', 'rm -rf /private/tmp/fixture-run && git merge-base main HEAD'), '', provider)
    assert.equal(bridge.asked.length, 0, provider)
    const said = await run(provider, provider + '-one', `rm -rf '${data}'`)
    assert.match(said, /\[protocol\/managed-data-erasure, /, provider)
    assert.equal(bridge.asked.length, 1, provider)
    assert.doesNotMatch(JSON.stringify(bridge.asked), /old-copy|rm -rf/)
    assert.match(JSON.stringify(bridge.asked), /위키와 온톨로지 자료 지우기/)
    bridge.asked.length = 0
  }
  // 결정 모델이 답하지 못하면 낱말로 고른 글을 대신 붙이지 않는다.
  broken = true
  assert.equal(await run('claude', 'claude-two', `rm -rf '${data}'`), '')
  assert.ok(bridge.asked.length > 0)
  assert.doesNotMatch(majorWork('병합'), /git/)
})
