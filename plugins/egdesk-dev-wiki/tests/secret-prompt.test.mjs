// 비밀값처럼 보이는 글이 든 말에도 이 컴퓨터에서 고른 위키 글은 붙고, 그 말은 바깥 모델로 나가거나 저장되지 않는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { bytesContain, decisionBridge, fakeSecrets, fixtureRepo, WRAPPER, hookRunner } from './helpers.mjs'
import { withoutSecrets, containsSecret } from '../src/sanitizer.mjs'
import { spawn } from 'node:child_process'

const ASK = 'CSS 동결 구간이 어디까지야?'
const KEPT = /비밀값처럼 보이는 글이 있어 이 요청은 외부 결정 모델에 보내지 않았어요/

const antigravity = (env, cwd) => (lastUserInput, more) => new Promise((resolve, reject) => {
  const child = spawn(WRAPPER, ['hook-agy', 'PreInvocation'], { cwd, env })
  let out = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
  child.on('error', reject)
  child.on('close', () => resolve(out ? JSON.parse(out).injectSteps[0].systemMessage.systemMessage : ''))
  child.stdin.end(JSON.stringify({ cwd, hookEventName: 'PreInvocation', invocationNum: 0, conversationId: 'secret', lastUserInput, ...more }))
})
const ENGINES = {
  Codex: (env, cwd) => (prompt, more) => hookRunner(env, cwd).async('UserPromptSubmit', { prompt, session_id: 'secret', ...more }),
  Claude: (env, cwd) => (prompt, more) => hookRunner({ ...env, CLAUDE_PROJECT_DIR: cwd }, cwd).async('UserPromptSubmit', { prompt, session_id: 'secret', ...more }),
  Antigravity: antigravity,
}

for (const [name, engine] of Object.entries(ENGINES)) {
  test(`${name}: 비밀값이 든 말은 바깥 모델에 보내지 않고, 로컬에서 고른 글과 그 사실을 알린다`, async t => {
    const { env, root } = fixtureRepo()
    const bridge = await decisionBridge(t)
    const secret = fakeSecrets().google
    const prompt = `${ASK} 열쇠는 ${secret} 이야.`
    const on = engine({ ...env, ...bridge.env }, root)
    const text = await on(prompt)
    assert.match(text, KEPT)
    assert.ok(text.includes('rule/surface-css'), text.slice(0, 300))
    assert.equal(bridge.asked.length, 0)
    assert.equal(text.includes(secret) || bytesContain(env.EGDESK_DATA_DIR, secret), false, '비밀값은 붙이지도 저장하지도 않는다')
    // 결정 모델을 켜지 않았으면 나갈 일이 없어 글만 붙는다. 다른 대화가 넘긴 글이면 그 글로 고르지 않는다.
    const off = engine({ ...env, EGDESK_DEV_WIKI_DECISION: 'off' }, root)
    const local = await off(prompt, name === 'Antigravity' ? { conversationId: 'quiet' } : { session_id: 'quiet' })
    assert.ok(local.includes('rule/surface-css') && !KEPT.test(local), local.slice(0, 300))
    assert.equal(await on(`[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\n${prompt}`, name === 'Antigravity' ? { conversationId: 'relay' } : { session_id: 'relay' }), '')
  })
}

test('알려진 비밀값 모양을 빼고 나머지 말은 남긴다', () => {
  for (const [kind, secret] of Object.entries(fakeSecrets())) {
    const rest = withoutSecrets(`${ASK} ${secret} 확인해 줘`)
    assert.equal(containsSecret(rest), false, kind)
    assert.ok(rest.startsWith(ASK) && rest.endsWith('확인해 줘'), kind)
  }
})
