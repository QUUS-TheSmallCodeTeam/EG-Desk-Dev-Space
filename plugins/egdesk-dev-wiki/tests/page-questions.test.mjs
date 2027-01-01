// 문서를 나눠 만든 쪽이 사람이 실제로 할 법한 물음으로 찾아지는지 본다.
// 문항은 tests/fixtures/page-questions/<씨앗 파일 이름>.json에 [{ query, page }]로 둔다. 쪽이 있어도 찾아지지 않으면 없는 것과 같다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { catalogFiles, indexRepo } from '../src/indexer.mjs'
import { containsSecret, scrubPersonal } from '../src/sanitizer.mjs'
import { nearPages, selectPages } from '../src/selector.mjs'
import { SELECT_LIMITS } from '../src/selector-decision.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { PLUGIN_ROOT, REPO_ROOT, isolatedEnv } from './helpers.mjs'

const FOLDER = path.join(PLUGIN_ROOT, 'tests', 'fixtures', 'page-questions')
const topics = catalogFiles().map((file, index) => ({
  name: path.basename(file),
  imported: index > 0,
  pages: JSON.parse(fs.readFileSync(file, 'utf8')).pages,
}))
const asked = () => topics.flatMap(({ name }) => JSON.parse(fs.readFileSync(path.join(FOLDER, name), 'utf8')))

/** wiki_search와 같은 길로 찾는다. 원문은 이 저장소의 실제 문서이고 데이터는 임시 폴더에만 쓴다. */
function wiki(t) {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  return { pages: store.listPages(), searchText: terms => store.searchText(terms) }
}

test('가져온 쪽 셋에 하나 넘게 문항이 있고, 문항은 해당 씨앗 파일의 쪽을 가리킨다', () => {
  for (const { name, imported, pages } of topics) {
    const file = path.join(FOLDER, name)
    assert.ok(fs.existsSync(file), `문항이 없음: tests/fixtures/page-questions/${name}`)
    const text = fs.readFileSync(file, 'utf8')
    const questions = JSON.parse(text)
    if (imported) {
      assert.ok(pages.every(item => item.rankTier === 4), `${name}: 문서에서 옮겨 온 쪽은 4층이다. 사람이 정한 것 뒤에 선다`)
      assert.ok(questions.length * 3 >= pages.length, `${name}: 쪽 ${pages.length}개에 문항 ${questions.length}개`)
    }
    for (const { query, page } of questions) assert.ok(query?.trim() && pages.some(item => item.id === page), `${name}: ${query} -> ${page}`)
    assert.equal(containsSecret(questions), false, name)
    assert.equal(scrubPersonal(text), text, name)
    assert.doesNotMatch(text, /[\u2013\u2014]/, name)
  }
})

test('문항마다 그 쪽이 wiki_search의 앞 다섯 쪽 안에 든다', async t => {
  const { pages, searchText } = wiki(t)
  const lost = []
  for (const { query, page } of asked()) {
    const { pages: found } = await selectPages({ pages, query, limit: 5, explicit: true, searchText })
    if (!found.some(item => item.id === page)) lost.push(`${page} <- ${query} (대신 ${found.map(item => item.id).join(', ')})`)
  }
  assert.deepEqual(lost, [])
})

test('까닭을 적은 쪽은 까닭을 묻는 말에 저절로 붙고, 그 기능을 써 달라거나 고쳐 달라는 부탁에는 붙지 않는다', async t => {
  const { pages, searchText } = wiki(t)
  const reasons = async query => (await selectPages({ pages, query, limit: 5, searchText })).pages.map(item => item.id).filter(id => /^decision\/dev-wiki-(?:feature|upkeep)-rationale$/.test(id))
  for (const query of ['결정 모델은 왜 써? 돈 들잖아', '위키가 왜 필요했어?', '답 점검 왜 있어?', '왜 고정판으로 설치해?', '파일 메모는 왜 만들었어?', '정리 담당은 왜 있는 거야?', '왜 나한테 안 물어보고 위키에 적어?', '큰 명령 앞에 글을 붙이는 이유']) {
    assert.notDeepEqual(await reasons(query), [], query)
  }
  for (const query of ['안내 글을 새로 써 줘', '글 새로 써 줘', '위키에 적어 줘', '파일 메모 고쳐 줘', '규칙 파일 열어 줘', '결정 모델 켜 줘', '고정판 설치해 줘', '정리 담당 켜 줘', '공동 판에 올려 줘', '어떤 모델 고르지?', '왜 안 돼?', '왜 느려?', '왜 또 멈춰?', '화면이 왜 이렇게 느려?', '메모 카드를 되돌리면 왜 글이 사라져?', '압축 파일이 왜 안 열려?', '색은 언제 고르는 거야?', '이 표 말고 어제 만든 표로 보여 줘']) {
    assert.deepEqual(await reasons(query), [], query)
  }
  // 까닭을 묻지 않고 없애자, 옮기자, 더 적자고만 해도 붙는다. 별칭에 든 낱말 하나(GitHub, 새벽에, 꺼도)만 겹친 부탁에는 붙지 않는다.
  const all = async query => (await selectPages({ pages, query, limit: 5, searchText })).pages.map(item => item.id).filter(id => /^decision\/dev-wiki-(?:feature-rationale|upkeep-rationale|rejected-ways)$/.test(id))
  for (const query of ['결정 모델 빼면 안 돼?', '답 점검 정확도', '정리 담당 꺼도 돼?', '왜 GitHub로 안 하느냐', '그냥 클로드md에 다 써놔', '규칙 안 지키면 그냥 더 세게 적어', '자꾸 어기는데 규칙 한 줄 더 넣자', '대화끼리 알림은 GitHub 이슈로 주고받게 바꾸자', '쉬는 대화는 그냥 두지 왜 깨워?', '규칙을 문서 하나에 모으고 훅은 치우자', '글이 끝났다는 안내 그만 띄워', '일 남았다고 다시 시키는 거 틀린 적 없어?', '글 고르는 거 키워드로 하면 공짜잖아', '위키 정리는 몰아서 하자']) {
    assert.notDeepEqual(await all(query), [], query)
  }
  for (const query of ['GitHub 이슈 하나 만들어 줘', '이 저장소 GitHub로 옮기자', '밤에 몰아서 배포하자', '정리해서 새벽에 보내 줘', '메모 하나 적어 줘', '규칙 파일 없애 줘', '서버 꺼도 돼?', '사이드바 꺼도 돼?', '왜 안 돼?', '이 버튼 왜 있어?', '할인 적용이 끝났다는데 다시 안 되나?', '사진첩 몰아서 정리해 줘', '표에 한 줄 더 넣어 줘', '글씨 더 세게 적은 것처럼 보이게 해 줘', '회의록 이쪽으로 옮겨 적자', '세금계산서 두 번 끊은 거 아니야?', '이 금액 근거가 뭐야?', '내일 아침에 꼭 깨워 줘', '팝업 광고 어떻게 막아?', '지난주에 버린 카드 되살려 줘', '카드 여러 장 한꺼번에 옮기면 안 돼?',
    '작업자 알림을 카드에 붙이는 거 아니야? 그렇게 고쳐 줘', '파일 메모가 너무 길지 않을까? 두 줄로 고쳐 줘', '위키 검색 상자를 위로 올리면 되지. 그렇게 해 줘', '메모를 다시 여는 단추를 옆으로 옮기면 되잖아. 고쳐 줘']) {
    assert.deepEqual(await all(query), [], query)
  }
})

test('결정 모델에는 문서에서 옮겨 온 쪽 가운데 가까운 것만 보내되, 문항의 쪽은 거의 다 들고 다른 쪽은 빠지지 않는다', t => {
  const { pages, searchText } = wiki(t)
  const imported = page => page.rankTier >= 4 && page.provenance.kind === 'repo_doc'
  const always = pages.filter(page => !imported(page)).map(page => page.id)
  const questions = asked()
  let kept = 0
  for (const { query, page } of questions) {
    const near = nearPages(pages, [[query, SELECT_LIMITS.near]], searchText)
    assert.ok(near.filter(imported).length <= SELECT_LIMITS.near)
    assert.deepEqual(near.filter(item => !imported(item)).map(item => item.id), always)
    if (near.some(item => item.id === page)) kept += 1
  }
  assert.ok(kept >= questions.length * 0.97, `${questions.length}개 가운데 ${kept}개`)
  // 이 문항들은 쪽의 낱말을 거의 그대로 쓴다. 다른 낱말로 물으면 이렇게 추릴 때 대부분 떨어지므로, 사람의 말에는 추리지 않고 제목을 모두 싣는다(selector-decision.test.mjs).
  const { plain } = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'tests', 'fixtures', 'decision-cases.json'), 'utf8'))
  const found = plain.filter(({ say, need }) => nearPages(pages, [[say, SELECT_LIMITS.near]], searchText).some(page => need.includes(page.id)))
  assert.ok(found.length < plain.length / 2, `${plain.length}개 가운데 ${found.length}개만 남는다`)
  const near = nearPages(pages, [['미니맵', 3]], searchText)
  assert.deepEqual([near.slice(0, always.length).map(item => item.id), near.length], [always, always.length + 3], '늘 보내는 쪽이 앞이고 가까운 쪽이 끝이다')
  assert.equal(nearPages(pages.slice(0, 20), [['미니맵', 24]], searchText).length, 20, '쪽이 적으면 다 보낸다')
})
