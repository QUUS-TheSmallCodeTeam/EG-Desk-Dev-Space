// 위키가 통째로 멎었을 때 대화와 사람이 그 사실을 아는지 본다. 일은 막지 않고, 자료에는 손대지 않는다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { troubleAtStart } from '../src/wiki-trouble.mjs'
import { fixtureRepo, hookRunner, installed } from './helpers.mjs'

const LINE = /^EG-Desk 개발 위키 자료가 깨져 있어 이 대화에는 위키 글이 붙지 않아요\.[^\n]*doctor에서 봐요\.$/u

/** 위키를 한 번 만들어 둔 저장소. raw는 훅이 낸 답 그대로, agy는 Antigravity가 받는 글이다. */
function place(extraEnv) {
  const repo = installed({ extraEnv })
  const command = path.join(repo.plugin, 'bin/egdesk-dev-wiki')
  const main = path.join(repo.env.EGDESK_DATA_DIR, 'agent-wiki/egdesk-dev-wiki.sqlite')
  const call = (args, input, env = repo.env) => {
    const { status, stdout, stderr } = spawnSync(command, args, { cwd: repo.root, env, encoding: 'utf8', input: JSON.stringify(input) })
    assert.deepEqual([status, stderr], [0, ''])
    return stdout ? JSON.parse(stdout) : null
  }
  const raw = (event, input, env) => call(['hook', event], { hook_event_name: event, cwd: repo.root, ...input }, env)
  const agy = (event, input) => call(['hook-agy', event], { hookEventName: event, cwd: repo.root, ...input })?.injectSteps[0].systemMessage.systemMessage
  assert.match(raw('SessionStart', { session_id: 'healthy', source: 'startup' }).hookSpecificOutput.additionalContext, /활성 구현 경로/)
  return { ...repo, command, main, raw, agy, broken() { fs.writeFileSync(main, '깨진 위키'.repeat(400)); for (const end of ['-wal', '-shm']) fs.rmSync(main + end, { force: true }) } }
}

test('위키 자료가 깨지면 새로 연 대화마다 한 줄로 한 번만 알리고 자료는 그대로 둔다', () => {
  const { env, raw, agy, main, broken } = place()
  broken()
  const before = fs.readFileSync(main)
  for (const [name, extra] of [['codex', env], ['claude', { ...env, CLAUDECODE: '1', CLAUDE_PROJECT_DIR: env.HOME }]]) {
    const told = raw('SessionStart', { session_id: name, source: 'startup' }, extra)
    assert.match(told.hookSpecificOutput.additionalContext, LINE)
    assert.equal(told.systemMessage, told.hookSpecificOutput.additionalContext, '사람에게도 같은 줄이 보인다')
    for (const source of ['resume', 'compact', 'startup']) assert.equal(raw('SessionStart', { session_id: name, source }, extra), null, '같은 대화에서 되풀이하지 않는다')
    assert.equal(raw('UserPromptSubmit', { session_id: name, prompt: '카드가 겹쳐요' }, extra), null)
    assert.equal(raw('PreToolUse', { session_id: name, tool_name: 'Bash', tool_input: { command: 'git status' } }, extra), null, '도구를 막지 않는다')
  }
  assert.match(agy('SessionStart', { conversationId: 'agy' }), LINE)
  assert.equal(agy('SessionStart', { conversationId: 'agy' }), undefined)
  const late = raw('SessionStart', { session_id: 'late', source: 'resume' }).hookSpecificOutput.additionalContext
  assert.match(late, LINE, '깨지기 전에 연 대화도 다시 열 때 한 번은 안다')
  // 이 플러그인이 아직 없는 저장소에서 연 대화의 셸에서도 적힌 명령이 그대로 돈다.
  const [, command] = /자세한 상태는 (.+?)에서 봐요/u.exec(late)
  const doctor = spawnSync('/bin/sh', ['-c', command], { cwd: fixtureRepo().root, env: { ...env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  assert.match(doctor.stderr, /위키 데이터베이스(?:를 읽을 수 없어요|가 깨져 있어요)/u)
  assert.deepEqual(fs.readFileSync(main), before)
})

test('적을 수 없는 읽기 전용에서는 새로 연 대화에만 알리고 아무 파일도 만들지 않는다', () => {
  const { env, raw, broken } = place()
  broken()
  const list = () => fs.readdirSync(env.EGDESK_DATA_DIR, { recursive: true }).sort()
  const before = list()
  const readOnly = { ...env, EGDESK_DEV_WIKI_READONLY: 'on' }
  assert.match(raw('SessionStart', { session_id: 'r', source: 'startup' }, readOnly).hookSpecificOutput.additionalContext, LINE)
  assert.equal(raw('SessionStart', { session_id: 'r', source: 'compact' }, readOnly), null)
  assert.deepEqual(list(), before)
})

test('위키가 멀쩡하거나 잠깐 잠긴 것은 알리지 않고, 모르는 모양이면 그 까닭을 적는다', () => {
  const { env, main, raw } = place()
  const said = source => JSON.stringify(raw('SessionStart', { session_id: 's' + source, source }) ?? '')
  assert.doesNotMatch(said('startup'), /위키 글이 붙지 않아요/)
  const busy = Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5 })
  assert.equal(troubleAtStart('SessionStart', JSON.stringify({ session_id: 'busy', source: 'startup' }), env, busy), '')
  const db = new DatabaseSync(main)
  db.exec('PRAGMA user_version=99')
  db.close()
  assert.match(said('fork'), /이 플러그인이 아는 모양이 아니어서 이 대화에는 위키 글이 붙지 않아요/)
})

test('지금 상태를 모으는 명령에도 같은 사실이 보이고, 고치면 사라진다', () => {
  const { env, root, plugin, command, main, broken } = place()
  const app = path.join(root, 'apps/firefox-ui-demo/helper')
  fs.mkdirSync(app, { recursive: true })
  fs.writeFileSync(path.join(app, 'egdesk-ontology-dev-space.mjs'), `export const refreshDevSpace = async () => ({ view: { measuredAt: '2026-12-30T00:00:00.000Z', parts: [], open: ['앞서 있던 문제'] } })
export const describeDevSpace = view => ['이지데스크 지금 상태', ...view.open.map(text => '- ' + text)].join('\\n')\n`)
  const now = () => { const { status, stdout, stderr } = spawnSync(command, ['now', '--no-record'], { cwd: root, env, encoding: 'utf8' }); assert.equal(status, 0, stderr); return stdout.trim().split('\n') }
  assert.deepEqual(now(), ['이지데스크 지금 상태', '- 앞서 있던 문제'])
  const good = fs.readFileSync(main)
  broken()
  assert.deepEqual(now(), ['이지데스크 지금 상태', '- EG-Desk 개발 위키 자료가 깨져 있어 AI들의 대화에 위키 글이 붙지 않음', '- 앞서 있던 문제'])
  fs.writeFileSync(main, good)
  assert.equal(now().length, 2)
  assert.ok(hookRunner(env, root, path.join(plugin, 'bin/egdesk-dev-wiki'))('SessionStart', { source: 'startup' }).includes('활성 구현 경로'), '고치면 다음 대화에 위키 글이 다시 붙는다')
})
