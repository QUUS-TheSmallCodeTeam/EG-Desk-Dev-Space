// "비밀번호는 …야"처럼 말로 풀어 쓴 비밀값. 바깥 모델로 가지도 저장되지도 않고, 비밀번호를 이야기하는 평범한 말은 막지 않는다.
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { decisionWire } from '../src/decision-privacy.mjs'
import { containsSecret, withoutSecrets } from '../src/sanitizer.mjs'
import { SPOKEN_SECRET } from '../src/spoken-secret.mjs'
import { bytesContain, decisionBridge, fixtureRepo, HELPER_DIR, hookRunner } from './helpers.mjs'

// 이 파일이 비밀이 든 글로 보이지 않게 이름, 값, 맺음을 나눠 적는다.
const SAID = [
  ['비밀번호는 ', 'qwer1234', '야'], ['비번은 ', '4821', '이야'], ['관리자 비밀번호는 ', 'hunter2-a!', '입니다'], ['비번 ', 'egdesk2026', ' 이걸로 들어가 봐'],
  ['비밀번호가 ', 'Abc!2345', '예요'], ['비밀번호를 ', 'zz99yy88', '로 바꿔 줘'], ['인증번호는 ', '482913', '입니다'], ['패스워드는 ', 'dkssudgktpdy', '야'],
  ['password is ', 'hunter2x', ''], ['pw는 ', 'test1234!', ''], ['PIN은 ', '0911', '이에요'], ['비밀번호는 그냥 ', '1234', '야'], ["비밀번호는 '", 'winter-2207', "'이야"],
  ['비밀번호는 `', 's3cret!pw', '`야'], ['비번은 ', '1q2w3e4r', '. 확인해 줘'], ['토큰은 ', 'a1b2c3d4e5f6a7b8c9d0e1f2', '야'], ['비번 ', '7788', '!'],
]
const ORDINARY = [
  '비밀번호는 저장하지 마', '비밀번호는 8자 이상이어야 해', '비밀번호는 4자리야', '비밀번호는 어디에 적어?', '비밀번호는 왜 안 먹어?', '비밀번호는 2026년에 바꿨어',
  '비밀번호는 sha256으로 저장해', '암호는 AES-256으로 해', '암호화는 aes256으로 해', '비밀번호는 bcrypt로 해시해', '비밀번호는 oauth2로 대신해', '비밀번호는 base64로 바꾸지 마',
  '비밀번호는 .env에 있어', '비밀번호는 EGDESK_PASSWORD로 읽어', '비밀번호는 docs/security.md에 적혀 있어', '비밀번호는 README.md에 적지 마', '비밀번호는 step-2에서 물어',
  '비밀번호는 null이야', '비밀번호는 required야', '비밀번호는 password 칸이야', '비밀번호 input이 안 눌려', '비밀번호 화면 v2.1을 봐', '비번 바꾸는 단추 색을 바꿔', '비번은 12/30에 바꿔',
  '토큰은 20000개야', '토큰은 120000이야', '토큰은 120k 남았어', '토큰은 gemini-decision-2로 세', '인증번호는 6자리야', 'password is required', 'the pin is 6 digits', 'Pin w-E3d-fix to the new base',
]

test('말로 풀어 쓴 비밀번호를 알아보고, 비밀번호를 이야기하는 평범한 말은 지나간다', () => {
  for (const parts of SAID) assert.equal(containsSecret(parts.join('')), true, parts[0])
  for (const line of ORDINARY) assert.equal(containsSecret(line), false, line)
  assert.equal(decisionWire({ stage: 'catalog', pages: [], latestMessage: SAID[0].join('') }), null)
})

test('그 값만 빼고 나머지 말은 남긴다', () => {
  for (const [before, secret, after] of SAID) {
    const left = withoutSecrets(`카드가 겹쳐요. ${before}${secret}${after}\n단추도 봐 줘`)
    assert.ok(!left.includes(secret) && left.startsWith('카드가 겹쳐요.') && left.endsWith('\n단추도 봐 줘'), left)
  }
})

test('앱의 중계도 같은 무늬로 막는다', async () => {
  const app = await import(path.join(HELPER_DIR, 'egdesk-spoken-secret.mjs'))
  assert.equal(String(app.SPOKEN_SECRET), String(SPOKEN_SECRET))
})

test('말로 풀어 쓴 비밀번호가 든 말은 이 컴퓨터에서 고른 글과 보내지 않았다는 한 줄만 받는다', async t => {
  const { env, root } = fixtureRepo(), bridge = await decisionBridge(t), [name, value, end] = SAID[0]
  const text = await hookRunner({ ...env, ...bridge.env }, root).async('UserPromptSubmit', { prompt: `CSS 동결 구간이 어디까지야? ${name}${value}${end}.` })
  assert.match(text, /외부 결정 모델에 보내지 않았어요/)
  assert.ok(text.includes('rule/surface-css') && !text.includes(value), text.slice(0, 300))
  assert.equal(bridge.hits.length, 0)
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)
})
