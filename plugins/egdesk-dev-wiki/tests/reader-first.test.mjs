// 사람이 읽을 글을 쓰거나 고치는 AI가, 읽는 사람의 자리에서 쓰라는 글을 먼저 받는지 본다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { indexRepo } from '../src/indexer.mjs'
import { readByPeople, shown } from '../src/reader-first.mjs'
import { selectPages } from '../src/selector.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { REPO_ROOT, fixtureRepo, isolatedEnv } from './helpers.mjs'

const PAGE = 'rule/reader-first-writing'
const SCREEN = 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js'
const count = text => text.split(`[${PAGE}, `).length - 1

test('글을 써 달라는 말에는 그 쪽이 오고, 글을 읽거나 화면을 고치는 말에는 오지 않는다', async t => {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  const pages = store.listPages(), searchText = terms => store.searchText(terms)
  const picked = async query => (await selectPages({ pages, query, limit: 5, searchText })).pages.map(page => page.id)
  for (const query of ['설정 화면에 들어갈 안내 글을 새로 써 줘', '설명회 안내문 문구를 써 줘', '보고서를 작성해 줘', '카드 상단 바의 안내 문구를 고쳐 줘', '제안서 초안 써 줘', '사용자에게 보이는 알림 글을 고쳐 줘']) {
    assert.equal((await picked(query))[0], PAGE, query)
  }
  for (const query of ['문서 읽고 진행해 줘', '이 문서대로 구현해 줘', '보고서 읽고 어디가 틀렸는지 알려 줘', '지금 상태 보고해 줘', '글자가 너무 작아', '안내 카드가 화면 밖으로 나가', '사용자가 고른 글을 카드로 만들게 해 줘', '쉽게 설명해 줘']) {
    assert.equal((await picked(query)).includes(PAGE), false, query)
  }
})

test('공지사항, 메일, 답장처럼 채팅으로 부탁하는 글에도 먼저 오고, 함께 오던 글은 그대로 남는다', async t => {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  const pages = store.listPages(), searchText = terms => store.searchText(terms), rest = pages.filter(page => page.id !== PAGE)
  const picked = async (query, more) => (await selectPages({ pages, query, limit: 5, searchText, ...more })).pages.map(page => page.id)
  for (const query of ['공지사항 하나 써 줘', '공지 글 하나 써 줘', '고객한테 보낼 메일 좀 써 줘', '학부모님께 보낼 문자 써 줘', '소개 글 하나 써 줘', '블로그 글 써 줘', '사용 설명서 써 줘', '도움말 문구 다듬어 줘', '버튼 문구 바꿔 줘',
    '화면 글이 어려워. 쉽게 고쳐 줘', '발표 자료 글 써 줘', '회의록 정리해 줘', '홈페이지 첫 화면 문구 써 줘', '신청 페이지 문구 써 줘', '이메일 답장 써 줘', '이 메일에 정중하게 답장해 줘', '공지문을 짧게 써줘', '메일을 영어로 써 주세요', '회의록 작성 좀 부탁해', '안내문이 너무 길어. 줄여 줘']) {
    const got = await picked(query)
    assert.equal(got[0], PAGE, query)
    const others = (await selectPages({ pages: rest, query, limit: 5, searchText })).pages.map(page => page.id)
    assert.deepEqual(others.filter(id => !got.includes(id)), [], query)
  }
  // 결정 모델이 고른 쪽도 그대로 두고 앞에 하나만 더한다.
  assert.deepEqual(await picked('공지사항 하나 써 줘', { decide: async () => ['protocol/live-qa', PAGE] }), [PAGE, 'protocol/live-qa'])
  for (const query of ['메일 서버가 안 돼', '메일 서버 고쳐 줘', '메일 보내는 기능을 만들어 줘', '메일을 써 주는 기능을 만들어 줘', '메일 연동 코드를 작성해 줘', '메일 정리해 줘', '메일 써 둔 거 어디 있어?', '회의록 어디 있어?', '회의록 카드를 왼쪽으로 옮겨 줘', '회의록 저장이 안 돼. 고쳐 줘',
    '보고서 카드 위치를 옮겨 줘', '안내 데스크 카드를 지워 줘', '제안서 카드 어디 갔어?', '제안서 파일 이름이 뭐였지?', '안내문 카드 고쳐 줘', '보고서를 왼쪽에 놓아 줘', '버튼 눌러도 반응이 없어', '답장 버튼 고쳐 줘', '발표 자료 열어 줘', '발표 자료 카드 크기를 줄여 줘', '문자가 깨져 보여 고쳐 줘', '문자열 고쳐 줘', '블로그 링크가 안 눌려 고쳐 줘', '안내 창 크기를 줄여 줘', '글자 크기를 줄여 줘', '구글 써 줘']) {
    assert.equal((await picked(query)).includes(PAGE), false, query)
  }
})

// 낱말로 가리지 못한 말들. 요지는 말을 듣기 앞에 이미 와 있어야 한다.
const ANYHOW = ['안내 메일 하나 부탁해', '사과문 써 줘', '발표할 때 읽을 원고 써 줘', '이용약관 초안 만들어 줘', '환불 규정을 손님이 알아듣게 풀어 써 줘', '오류 났을 때 뜨는 말이 너무 딱딱해. 부드럽게 바꿔 줘']
const gist = text => text.split('사람이 읽을 글을 쓸 때: ').length - 1

for (const engine of ENGINES) {
  test(engine + '에서 대화를 열 때와 작업자가 시작할 때 요지가 늘 한 번 오고, 어떤 말로 글을 부탁해도 이미 받은 상태다', async () => {
    const repo = fixtureRepo()
    for (const [i, say] of ANYHOW.entries()) {
      const talk = engineTalk(repo, engine, { id: 'open-' + i })
      const start = await talk.start()
      assert.equal(gist(start), 1, say)
      assert.match(start, /사람이 읽을 글을 쓸 때: 읽는 사람이 알 사실과 할 일만 적는다\. .*넣지 않는다\. \[rule\/reader-first-writing\]/)
      assert.equal(count(start), 0, '전문은 아직 싣지 않는다')
      assert.equal(gist(await talk.ask(say)), 0, say)
      if (i) continue
      // 요지를 받은 대화에도 글을 부탁하면 전문이 한 번 온다.
      assert.equal(count(await talk.ask('공지사항 하나 써 줘')), 1)
      const { start: worker } = await talk.entrust('설명회 원고를 다듬어 줘', 'docs/speech.md')
      assert.equal(gist(worker), 1)
    }
  })

  test(engine + '에서 사람이 읽을 글을 고치기 바로 앞에 한 번 온다', async () => {
    const repo = fixtureRepo()
    for (const [id, file, added] of [['doc', 'apps/firefox-ui-demo/README.md', '닫은 메모는 책상 아래에 남아요.'], ['screen', SCREEN, "  label.textContent = '닫은 메모 다시 열기'"]]) {
      const talk = engineTalk(repo, engine, { id })
      await talk.ask('이어서 해 줘')
      const first = await talk.edit(file, added)
      // Antigravity는 도구 앞에 글을 붙이지 못해 다음 부름에서 받는다.
      const text = engine === 'Antigravity' ? first.after : first.before
      assert.equal(count(text), 1, file)
      assert.match(text, /읽을 사람과 그 사람이 읽은 뒤 할 일을 먼저 정한다/)
      assert.match(text, /나쁜 보기: .+\n- 좋은 보기: /)
      const again = await talk.edit(file, added)
      assert.equal(count(again.before + again.after), 0, file)
    }
    const typed = engineTalk(repo, engine, { id: 'typed' })
    await typed.ask('이어서 해 줘')
    const wrote = await typed.shell("cat > docs/notice.md <<'END'\n닫은 메모는 책상 아래에 남아요.\nEND")
    assert.equal(count(wrote.before + wrote.after), 1)
  })

  test(engine + '에서 AI나 개발자가 읽는 글과 코드만 고칠 때, 이미 받았을 때는 오지 않는다', async () => {
    const repo = fixtureRepo()
    const talk = engineTalk(repo, engine)
    await talk.ask('이어서 해 줘')
    for (const [file, added] of [['AGENTS.md', '화면을 고칠 때는 이 차례로 한다.'], ['.claude/agents/sample.md', '너는 화면을 고치는 작업자다.'],
      ['plugins/egdesk-dev-wiki/skills/sample/SKILL.md', '이 도구를 먼저 부른다.'], [SCREEN, '  // 닫은 메모를 다시 여는 자리다'], [SCREEN, '  const memo = open(card)']]) {
      const { before, after } = await talk.edit(file, added)
      assert.equal(count(before + after), 0, file + added)
    }
    if (engine === 'Claude') assert.equal(count(await talk.call('PreToolUse', { tool_name: 'Read', tool_input: { file_path: repo.root + '/apps/firefox-ui-demo/README.md' } })), 0)
    const knows = engineTalk(repo, engine, { id: 'knows' })
    assert.equal(count(await knows.ask('설정 화면에 들어갈 안내 글을 새로 써 줘')), 1)
    const { before, after } = await knows.edit('apps/firefox-ui-demo/README.md', '닫은 메모는 책상 아래에 남아요.')
    assert.equal(count(before + after), 0)
  })
}

test('사람이 읽는 파일과 보이는 글을 가린다', () => {
  const people = file => readByPeople(file, REPO_ROOT)
  for (const file of ['README.md', 'docs/guide.md', 'apps/firefox-ui-demo/docs/design/SAMPLE.md', SCREEN, 'overlay/notice.html']) assert.equal(people(file), true, file)
  for (const file of ['CLAUDE.md', 'apps/firefox-ui-demo/AGENTS.md', '.claude/CLAUDE.md', 'docs/codex/project-context.md', 'briefs/copy.md', 'prompts/copy.md', 'plugins/egdesk-dev-wiki/catalog/note.md',
    'plugins/egdesk-dev-wiki/tests/fixtures/sample.md', 'plugins/egdesk-dev-wiki/src/hooks.mjs', '/private/tmp/work/brief.md']) assert.equal(people(file), false, file)
  assert.equal(shown("  button.textContent = open ? '메모 다시 열기' : ''", SCREEN), true)
  assert.equal(shown("  notify(`${name} 카드를 닫았어요`)", SCREEN), true)
  for (const line of ["  if (word === '메모') open()", '  run() // 메모를 다시 연다', '   * 메모를 다시 연다']) assert.equal(shown(line, SCREEN), false, line)
})
