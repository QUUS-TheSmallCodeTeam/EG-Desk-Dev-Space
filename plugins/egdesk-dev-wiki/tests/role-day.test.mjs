// 역할과 하루를 말하면 써 보는 방법의 쪽이 오고, 같은 낱말이 든 보통 말에는 오지 않는다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { indexRepo } from '../src/indexer.mjs'
import { selectPages } from '../src/selector.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { fixtureRepo, isolatedEnv, REPO_ROOT } from './helpers.mjs'

const PAGE = 'protocol/first-use-tryout'
/** 붙은 참고 자료의 차례. 적용 기준은 늘 그 앞에 놓인다. */
const guides = text => [...text.matchAll(/^## 참고 자료.*\[([\w./-]+), \d+판\]/gm)].map(([, id]) => id)

test('역할의 하루를 따라가 보라는 말에는 앞에 오고, 하루나 역할이라는 낱말만 든 말에는 오지 않는다', async t => {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  const pages = store.listPages(), searchText = terms => store.searchText(terms)
  const place = async query => (await selectPages({ pages, query, limit: 5, searchText })).pages.map(page => page.id).indexOf(PAGE) + 1
  for (const query of [
    '역할별로 하루 동안 쓰는 시나리오로 화면을 살펴봐 줘',
    '신입 직원의 하루를 따라가며 화면을 검수해 줘',
    '신입 직원과 대표가 하루 동안 이 프로그램을 쓰는 시나리오를 만들어 줘',
    '사용자 시뮬레이션 돌려서 화면 불편한 데 찾아 줘',
    '직원들 하루 업무 흐름대로 이 화면 써 봐',
    '처음 보는 사람으로 써 봐 줘',
    '시뮬레이션 돌려 줘', '하루 시뮬레이션 만들어 줘', '사용자 시뮬레이션 해 줘', 'UX 시뮬레이션 해 줘', '하루 사이클로 써 봐 줘',
  ]) assert.equal(await place(query), 1, query)
  for (const query of ['하루 흐름 검수를 만들어 줘', '현장 시뮬 돌려 봐', '현장 시뮬 해 줘']) assert.ok(await place(query), query)
  for (const query of [
    '하루 종일 켜 둔 화면이 느려져', '하루 지나면 책상이 비어 있어', '아침에 켜면 어제 카드가 안 보여', '하루 사용량이 얼마야',
    '역할별 권한을 나눠 줘', '역할별로 화면을 나눠 보여 줘', '신입 직원 계정 만들어 줘', '물리 시뮬레이션 넣어 줘',
    '사용자 이름 바꾸는 시나리오에서 오류가 나', '이 화면 불편해', '처음 화면이 비어 보여', '화면 검수해 줘',
  ]) assert.equal(await place(query), 0, query)
  // 역할의 시나리오가 적힌 문서를 찾는 말이다.
  assert.ok(await place('시나리오 문서 어디 있어?'))
})

// 다른 이름은 낱말로도 나뉘어 하나씩 세므로 하루, 시뮬레이션을 그대로 적으면 하루 종일이나 물리 시뮬레이션에도 붙는다.
// 한 글자 낱말은 세지 않고 말마디는 띄어쓰기를 가리지 않으므로, 그 말마디로만 붙을 이름은 씨앗에 한 글자씩 띄어 적는다.
test('새 화면을 그려 달라는 말에는 그리기 전에 볼 쪽이 오고, 작은 고침이나 화면이 이상하다는 말에는 오지 않는다', async t => {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  const pages = store.listPages(), searchText = terms => store.searchText(terms)
  const comes = async query => (await selectPages({ pages, query, limit: 5, searchText })).pages.some(page => page.id === 'protocol/day-before-drawing')
  for (const query of [
    '새 화면 그려 줘', '새 화면 하나 만들어 줘', '시안 세 개 그려 봐', '화면 초안 잡아 줘', '예약 관리 화면을 새로 그려 줘',
    '온보딩 화면을 디자인해 줘', '화면 흐름을 확 바꿔 줘', '설정 화면 다시 설계해 줘',
  ]) assert.ok(await comes(query), query)
  for (const query of [
    '단추 색 좀 바꿔 줘', '화면 여백 줄여 줘', '화면 글자 크기 키워 줘', '카드 모서리 둥글게 해 줘', '화면에 카드가 안 보여', '새 화면이 안 떠',
    '새 화면 언제 설치돼?', '화면 새로 고침하면 카드가 사라져', '다른 사람 화면이 안 보여', '하루 종일 켜 둔 화면이 느려져', '안내문 초안을 써 줘',
  ]) assert.ok(!await comes(query), query)
})

for (const engine of ENGINES) {
  test(engine + '에서 역할과 하루를 말하면 써 보는 방법의 쪽이 참고 자료 가운데 첫째로 붙는다', async () => {
    const repo = fixtureRepo()
    const [roles, newcomer] = await Promise.all(['역할별로 하루 동안 쓰는 시나리오로 화면을 살펴봐 줘', '신입 직원의 하루를 따라가며 화면을 검수해 줘']
      .map((query, i) => engineTalk(repo, engine, { id: 'day-' + i }).ask(query)))
    assert.equal(guides(roles)[0], PAGE)
    assert.equal(guides(newcomer)[0], PAGE)
  })
}
