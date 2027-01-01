// 문서를 고쳐 커밋하거나 답을 끝내는 대화를 엔진마다 따라가며, 새로 쓴 글을 한 번만 묻고 섞인 말의 자리를 알리는지 본다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { newCopyNote } from '../src/new-copy.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { decisionAnswers, decisionBridge, fakeSecrets, fixtureRepo, git } from './helpers.mjs'

const GUIDE = 'docs/guide.md'
const SCREEN = 'apps/firefox-ui-demo/overlay/JS/sample.uc.js'
const NOTE = '새로 쓴 글에 독자가 볼 필요 없는 말이 섞인 것 같습니다.'
const ASIDE = '초보자도 한눈에 알 수 있게 아주 쉽게 풀어 썼습니다.'
const OLD = '처음 여는 방법을 적은 글입니다.'
const PLAIN = '카드를 끌어 놓으면 그 자리에 남습니다.'
const PROMPT = '안내 문서에 카드 옮기는 법을 넣어 줘.'

const inputOf = body => JSON.parse(body.input)
const aboutCopy = body => inputOf(body).latestMessage === 'Write this text for its readers.'
const pointed = body => {
  const place = aboutCopy(body) && Object.entries(inputOf(body).sentences).find(([, text]) => text === ASIDE)?.[0]
  return decisionAnswers(body, { weights: place ? { draft: { [place]: 0.9 } } : {} })
}

function writing() {
  const repo = fixtureRepo()
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true })
    fs.writeFileSync(path.join(repo.root, file), text)
  }
  const commit = () => { git(repo.root, repo.env, 'add', '-A'); git(repo.root, repo.env, 'commit', '-qm', 'docs: 안내') }
  put(GUIDE, `# 안내\n\n${OLD}\n`)
  put(SCREEN, "const label = '처음 여는 화면'\n")
  commit()
  return { ...repo, put, commit, stage: () => git(repo.root, repo.env, 'add', '-A') }
}

for (const engine of ENGINES) {
  test(engine + '에서 문서를 커밋하기 바로 앞에 새로 쓴 글만 한 번 묻고, 섞인 말의 자리를 알린다', async t => {
    const repo = writing()
    const relay = await decisionBridge(t, { answer: pointed })
    const asked = () => relay.asked.filter(aboutCopy)
    const talk = engineTalk(repo, engine, { env: relay.env })
    const commit = async () => Object.values(await talk.shell('git commit -qm "docs: 옮기는 법을 넣는다"')).join('\n')
    await talk.ask(PROMPT)

    repo.put(GUIDE, `# 안내\n\n${OLD}\n\n${PLAIN} ${ASIDE}\n`)
    repo.stage()
    const note = await commit()
    assert.ok(note.includes(`${NOTE}\n- ${GUIDE} 5번째 줄: “${ASIDE}”`), note)
    assert.equal(asked().length, 1)
    assert.deepEqual(Object.values(inputOf(asked()[0]).sentences), [OLD, PLAIN, ASIDE])
    assert.equal(JSON.stringify(asked()).includes(PROMPT), false)

    // 커밋이 안 되어 같은 글로 다시 해도 되풀이하지 않는다.
    assert.equal((await commit()).includes(NOTE), false)
    assert.equal(asked().length, 1)

    repo.put(GUIDE, `# 안내\n\n${OLD}\n\n${PLAIN}\n`)
    repo.stage()
    assert.equal((await commit()).includes(NOTE), false)
    assert.equal(asked().length, 2)
  })

  test(engine + '에서 커밋하지 않고 답을 끝내면 이 대화가 고친 문서의 새 글을 한 번 묻는다', async t => {
    const repo = writing()
    const relay = await decisionBridge(t, { answer: pointed })
    const asked = () => relay.asked.filter(aboutCopy)
    const talk = engineTalk(repo, engine, { env: relay.env })
    // 다른 대화가 고쳐 둔 문서는 보지 않는다.
    repo.put('docs/other.md', ASIDE + '\n')
    await talk.ask(PROMPT)
    await talk.edit(GUIDE, ASIDE)
    assert.equal(asked().length, 0)
    const note = await talk.stop('안내 문서에 옮기는 법을 넣었습니다.')
    assert.ok(note.includes(`${NOTE}\n- ${GUIDE} 4번째 줄: “${ASIDE}”`), note)
    assert.equal(asked().length, 1)
    assert.deepEqual(Object.values(inputOf(asked()[0]).sentences), [OLD, ASIDE])
    assert.equal((await talk.stop('독자에게 필요한 말이라 그대로 두었습니다.', { active: true })).includes(NOTE), false)
    assert.equal(asked().length, 1)
  })
}

for (const engine of ENGINES) {
  test(engine + '에서 결정 모델이 꺼져 있어도 모양이 뻔한 제작 메모는 고친 바로 뒤와 커밋 앞, 답을 끝낼 때 알린다', async () => {
    const repo = writing()
    const env = { EGDESK_DEV_WIKI_DECISION: 'off' }
    const told = text => text.split('편집 메모가 독자에게 보이는지').length - 1
    for (const [i, memo] of ['TODO: 가격 확정되면 채우기', '(담당자 이름 넣기)', '※ 디자이너 확인 필요'].entries()) {
      const talk = engineTalk(repo, engine, { env, id: 'memo-' + i }), file = `docs/memo-${i}.md`
      repo.put(file, '# 안내\n')
      await talk.ask(PROMPT)
      const { before, after } = await talk.edit(file, memo)
      assert.equal(told(before + after), 1, memo)
      const end = await talk.stop('안내 문서에 옮기는 법을 넣었습니다.')
      assert.ok(end.includes(`${NOTE}\n- ${file} 2번째 줄: “${memo}”`), end)
      assert.equal((await talk.stop('그대로 두었습니다.', { active: true })).includes(NOTE), false)
    }
    const other = engineTalk(repo, engine, { env, id: 'memo-commit' })
    await other.ask(PROMPT)
    repo.stage()
    const { before, after } = await other.shell('git commit -qm "docs: 안내"')
    assert.ok((before + after).includes('docs/memo-0.md 2번째 줄: “TODO: 가격 확정되면 채우기”'), before + after)

    // 코드 주석의 TODO, 단추 이름, 독자가 할 일, 그 모양을 설명하는 글에는 알리지 않는다.
    const quiet = engineTalk(repo, engine, { env, id: 'memo-quiet' })
    await quiet.ask(PROMPT)
    for (const [file, added] of [[SCREEN, '// TODO: 가격 확정되면 채우기'], [SCREEN, "const open = '열기' // TODO: 이름 바꾸기"], [GUIDE, '[사진 넣기] 단추를 누르세요.'], [GUIDE, '※ 방문 전 예약 확인 필요'], [GUIDE, '`TODO:`로 시작하는 줄을 찾습니다.']]) {
      const { before, after } = await quiet.edit(file, added)
      assert.equal(told(before + after), 0, added)
    }
    assert.equal((await quiet.stop('안내 문서에 옮기는 법을 넣었습니다.')).includes(NOTE), false)
  })
}

test('결정 모델이 꺼졌거나 답하지 않으면 알리지 않고, 답하지 않은 글은 다음 커밋에서 다시 묻는다', async t => {
  const repo = writing()
  repo.put(GUIDE, ASIDE + '\n')
  repo.stage()
  const off = await decisionBridge(t, { answer: pointed })
  const quiet = engineTalk(repo, 'Claude', { env: { ...off.env, EGDESK_DEV_WIKI_DECISION: 'off' }, id: 'talk-off' })
  await quiet.ask(PROMPT)
  assert.equal((await quiet.shell('git commit -qm "docs: 안내"')).before.includes(NOTE), false)
  assert.equal(off.asked.length, 0)

  let broken = true
  const relay = await decisionBridge(t, { answer: body => broken && aboutCopy(body) ? { answers: {} } : pointed(body) })
  const talk = engineTalk(repo, 'Claude', { env: relay.env, id: 'talk-broken' })
  await talk.ask(PROMPT)
  assert.equal((await talk.shell('git commit -qm "docs: 안내"')).before.includes(NOTE), false)
  broken = false
  assert.ok((await talk.shell('git commit -qm "docs: 안내"')).before.includes(NOTE))
})

/** 훅을 띄우지 않고, 무엇을 묻는지만 본다. */
async function askedAbout(repo, { point, ...options }) {
  const said = [], seen = new Set()
  const delivery = { recording: true, sessionId: 'one', once: key => !seen.has(key) && Boolean(seen.add(key)) }
  const store = { rootKey: 'root', deliveries: () => [...seen].map(key => ({ key })) }
  const decider = { reviewAnswer: async ({ paragraphs }) => { said.push(...paragraphs); return { findings: point ? [{ kind: 'draft', sentence: paragraphs.indexOf(point) + 1, probability: 0.9 }] : [] } } }
  const note = await newCopyNote({ store, delivery, root: repo.root, cwd: repo.root }, { decider, until: Date.now() + 1000, ...options })
  return point ? note : said
}

test('사람이 읽는 글만 묻는다', async () => {
  const repo = writing()
  const secret = fakeSecrets().koreanPassword
  repo.put('AGENTS.md', '작업자는 이 순서로 일한다.\n')
  repo.put('.claude/agents/helper.md', '작업자는 이 순서로 일한다.\n')
  repo.put('docs/new.md', ['---', '```sh', '# 이 줄은 셸의 주석이다', '```', '> 앞에서 옮겨 온 말이다.', '<!-- 다음에 고칠 자리다', '여기도 주석 안이다 -->', `접속할 때 ${secret} 를 쓴다.`, PLAIN].join('\n') + '\n')
  repo.put(SCREEN, ["const label = '처음 여는 화면'", '// 여기는 개발자가 읽는 주석이다', "const title = '새 카드를 놓았어요'", 'const count = `카드 ${n}개를 옮겼어요`', "const state = '열려 있는 카드' // 뒤에 붙은 주석이다", 'const broken = `앞 줄 글 ${items.map(item => `'].join('\n') + '\n')
  repo.stage()
  assert.deepEqual((await askedAbout(repo, { command: 'git commit -qm "docs: 안내"' })).toSorted(),
    [PLAIN, '처음 여는 화면', '새 카드를 놓았어요', '카드 ○개를 옮겼어요', '열려 있는 카드'].toSorted())
})

test('커밋에 담길 글만 묻고, 옮기기만 한 글은 묻지 않는다', async () => {
  const repo = writing()
  repo.put('docs/long.md', Array.from({ length: 12 }, (_, i) => `${i + 1}번 카드는 오른쪽 끝에 놓습니다.`).join('\n') + '\n')
  repo.commit()
  git(repo.root, repo.env, 'mv', 'docs/long.md', 'docs/moved.md')
  repo.put('docs/one.md', '첫째 문서에 새로 쓴 글입니다.\n')
  repo.put('docs/two.md', '둘째 문서에 새로 쓴 글입니다.\n')
  const commit = ' && git commit -qm "docs: 안내"'
  assert.deepEqual(await askedAbout(repo, { command: 'git commit -qm "docs: 안내"' }), [])
  assert.deepEqual(await askedAbout(repo, { command: 'git add docs/one.md' + commit }), ['첫째 문서에 새로 쓴 글입니다.'])
  assert.deepEqual((await askedAbout(repo, { command: 'git add -A docs' + commit })).length, 2)
  assert.deepEqual((await askedAbout(repo, { command: 'git add -A' + commit })).length, 2)
  assert.deepEqual(await askedAbout(repo, { command: `cd ${repo.addWorktree('other')} && git add -A` + commit }), [])
  assert.deepEqual(await askedAbout(repo, { files: ['docs/two.md'] }), ['둘째 문서에 새로 쓴 글입니다.'])
  assert.deepEqual(await askedAbout(repo, { files: [] }), [])
})

test('앞서 있던 글은 함께 보내기만 하고 짚지 않는다', async () => {
  const repo = writing()
  repo.put(GUIDE, [OLD, ASIDE, PLAIN].join('\n') + '\n')
  repo.commit()
  const added = '잠긴 카드는 끌어도 움직이지 않습니다.'
  repo.put(GUIDE, [OLD, ASIDE, PLAIN, added].join('\n') + '\n')
  const command = 'git commit -qam "docs: 안내"'
  assert.deepEqual(await askedAbout(repo, { command }), [OLD, ASIDE, PLAIN, added])
  assert.equal(await askedAbout(repo, { command, point: ASIDE }), '')
  assert.ok((await askedAbout(repo, { command, point: added })).includes(`- ${GUIDE} 4번째 줄: “${added}”`))

  // 한 줄에 이어 쓴 글에서 끝 문장만 새로 썼다.
  repo.put(GUIDE, [OLD, `${ASIDE} ${PLAIN}`].join('\n') + '\n')
  repo.commit()
  repo.put(GUIDE, [OLD, `${ASIDE} ${PLAIN} ${added}`].join('\n') + '\n')
  assert.deepEqual(await askedAbout(repo, { command }), [OLD, ASIDE, PLAIN, added])
  assert.equal(await askedAbout(repo, { command, point: ASIDE }), '')
  assert.ok((await askedAbout(repo, { command, point: added })).includes(`- ${GUIDE} 2번째 줄: “${added}”`))
  // 문장을 빼거나 자리만 바꾼 것은 묻지 않는다.
  repo.put(GUIDE, [OLD, `${PLAIN} ${ASIDE}`].join('\n') + '\n')
  assert.deepEqual(await askedAbout(repo, { command }), [])
})

test('긴 글은 나눠 묻고, 한꺼번에 둘까지만 보낸다', async () => {
  const repo = writing()
  const lines = Array.from({ length: 200 }, (_, i) => `${i + 1}번 카드는 오른쪽 끝에 놓습니다.`)
  repo.put('docs/long.md', lines.join('\n') + '\n')
  let now = 0, most = 0
  const sizes = []
  const decider = { reviewAnswer: async ({ paragraphs }) => {
    sizes.push(paragraphs.length)
    most = Math.max(most, ++now)
    await new Promise(done => setTimeout(done, 5))
    now--
    return { findings: sizes.length === 2 ? [{ kind: 'draft', sentence: 3, probability: 0.9 }] : [] }
  } }
  const note = await newCopyNote({ store: { rootKey: 'root', deliveries: () => [] }, delivery: { recording: true, sessionId: 'one', once: () => true }, root: repo.root, cwd: repo.root },
    { decider, until: Date.now() + 1000, command: 'git add -A && git commit -qm "docs: 안내"' })
  assert.deepEqual([sizes, most], [[40, 40, 40, 40], 2])
  assert.match(note, /docs\/long\.md (?:3|43)번째 줄/)
})
