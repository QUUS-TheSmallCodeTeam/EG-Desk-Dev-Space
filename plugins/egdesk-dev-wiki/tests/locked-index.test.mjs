// 다른 프로세스가 색인을 오래 잠근 때. 엔진은 도구 앞 훅을 5초, 나머지를 10초에 끊는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { WRAPPER, fixtureRepo } from './helpers.mjs'
import { storagePaths } from '../src/schema.mjs'

const CSS = 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'

test('색인이 잠겨 있어도 세 엔진의 훅은 끊기기 전에 스스로 끝나고, 풀린 뒤 같은 파일을 열면 못 받은 글이 온다', async t => {
  const { env, root } = fixtureRepo()
  const call = (command, event, fields) => new Promise((resolve, reject) => {
    const at = performance.now()
    const child = spawn(WRAPPER, [command, event], { cwd: root, env })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
    child.on('error', reject).on('close', () => resolve({ ms: performance.now() - at, text: out && JSON.parse(out).hookSpecificOutput?.additionalContext }))
    child.stdin.end(JSON.stringify({ hook_event_name: event, cwd: root, ...fields }))
  })
  const open = session_id => call('hook', 'PreToolUse', { session_id, tool_name: 'Bash', tool_input: { command: `cat ${CSS}` } })
  await call('hook', 'SessionStart', { session_id: 'one', source: 'startup' })
  const lock = new DatabaseSync(storagePaths(env).indexPath)
  t.after(() => lock.close())
  lock.exec('BEGIN IMMEDIATE')
  const agy = { conversationId: 'agy', workspacePaths: [root] }
  const [tool, agyTool, ...rest] = await Promise.all([
    open('one'),
    call('hook-agy', 'PreToolUse', { ...agy, toolCall: { name: 'read_file', args: { Path: path.join(root, CSS) } } }),
    call('hook', 'SessionStart', { session_id: 'two', source: 'startup' }),
    call('hook', 'UserPromptSubmit', { session_id: 'one', prompt: 'semantic zoom 문턱값 알려줘' }),
    call('hook-agy', 'PreInvocation', { ...agy, invocationNum: 0, lastUserInput: 'semantic zoom 문턱값 알려줘' }),
  ])
  for (const { ms } of [tool, agyTool]) assert.ok(ms < 4900, `도구 앞 훅 ${Math.round(ms)}ms`)
  for (const { ms } of rest) assert.ok(ms < 9800, `나머지 훅 ${Math.round(ms)}ms`)
  lock.exec('ROLLBACK')
  assert.match((await open('one')).text, /\[rule\/surface-css, /)
})
