// 씨앗 목록, 색인기, 선별기, 글 모양 시험. 씨앗이 가리키는 원문은 이 저장소의 실제 파일로 확인한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DEV_KINDS, SAFE_ID } from '../src/schema.mjs'
import { containsSecret, scrubPersonal } from '../src/sanitizer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { catalogFiles, indexRepo, loadCatalog, readSections, stampCatalog } from '../src/indexer.mjs'
import { findRepo, locateFile } from '../src/readers.mjs'
import { isNoise, matchFiles, passageFor, selectAssignmentPages, selectPages } from '../src/selector.mjs'
import { fitExtras, fitJson, fitList, labelOf, renderAssignment, renderContext, renderPage, sayOnce, testCommands } from '../src/formatter.mjs'
import { APP_DIR, PLUGIN_ROOT, REPO_ROOT, fixtureRepo, isolatedEnv, tempDir } from './helpers.mjs'

const catalog = loadCatalog()
const CSS = `${APP_DIR}/overlay/CSS/eg-desk-surface.uc.css`
const ids = pages => pages.map(page => page.id)

/** 실제 저장소를 원문으로 삼되 데이터는 임시 폴더에만 쓰는 위키. */
function realWiki(t) {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  return store
}

// ---- 씨앗 목록 ----

test('씨앗은 30쪽이 넘고, 모든 원문 경로와 절 제목이 이 저장소에 실제로 있다', () => {
  assert.ok(catalog.pages.length >= 30, `${catalog.pages.length}쪽`)
  assert.equal(new Set(ids(catalog.pages)).size, catalog.pages.length)
  for (const page of catalog.pages) {
    assert.match(page.id, SAFE_ID)
    assert.doesNotMatch(page.id, /^(topic|speech|browser-task)\//, '본체가 따로 쓰는 머리글')
    assert.ok(DEV_KINDS.includes(page.kind), page.id)
    assert.ok(['Locked', 'Proposed', 'Sunset'].includes(page.docStatus), page.id)
    assert.ok(page.readWhen && page.aliases.length >= 3 && page.sources.length, page.id)
    assert.ok(page.body.length <= 3500, `${page.id} 본문은 요지만 담는다`)
    for (const source of page.sources) {
      const file = path.join(REPO_ROOT, source.path)
      assert.ok(fs.existsSync(file), `${page.id}: ${source.path}`)
      const found = readSections(fs.readFileSync(file, 'utf8'), source.headings)
      assert.deepEqual(found.missing, [], `${page.id}: ${source.path}`)
      assert.match(source.sha256, /^[0-9a-f]{64}$/, `${page.id}: 원문 지문`)
    }
    for (const file of [...(page.pairedTests ?? []), ...(page.fileGlobs ?? []).filter(glob => !glob.includes('*'))]) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `${page.id}: ${file}`)
    }
    for (const link of page.links ?? []) assert.ok(ids(catalog.pages).includes(link), `${page.id} -> ${link}`)
  }
})

test('씨앗 글에는 비밀값, 개인 흔적, 긴 대시가 없다', () => {
  for (const file of catalogFiles()) {
    const text = fs.readFileSync(file, 'utf8')
    assert.equal(containsSecret(JSON.parse(text)), false, file)
    assert.equal(scrubPersonal(text), text, file)
    assert.doesNotMatch(text, /[\u2013\u2014]/, file)
  }
})

test('주제별 씨앗 파일을 이름 차례로 함께 읽고, 판은 파일마다 올려도 목록 전체가 새 판이 된다', () => {
  const file = path.join(tempDir(), 'seed.json')
  const pages = path.join(path.dirname(file), 'pages')
  const page = id => ({ id, body: ['첫 줄', '둘째 줄'], sources: [] })
  const write = (name, version, ...list) => fs.writeFileSync(name === 'seed.json' ? file : path.join(pages, name), JSON.stringify({ version, pages: list.map(page) }))
  write('seed.json', 6, 'rule/a')
  assert.deepEqual([loadCatalog(file).version, ids(loadCatalog(file).pages)], [6, ['rule/a']], '폴더가 없어도 기본 목록만으로 읽는다')
  fs.mkdirSync(pages)
  write('canvas.json', 1, 'protocol/c')
  write('browser.json', 2, 'protocol/b')
  fs.writeFileSync(path.join(pages, '메모.md'), '씨앗이 아닌 파일')
  assert.deepEqual([loadCatalog(file).version, ids(loadCatalog(file).pages)], [9, ['rule/a', 'protocol/b', 'protocol/c']])
  assert.equal(loadCatalog(file).pages[1].body, '첫 줄\n둘째 줄')
  write('canvas.json', 2, 'protocol/c')
  assert.equal(loadCatalog(file).version, 10, '한 파일의 판만 올려도 목록이 새 판이다')
  write('canvas.json', 2, 'rule/a')
  assert.throws(() => loadCatalog(file), /rule\/a \(seed\.json, canvas\.json\)/)
  for (const version of [0, 1.5, '2', undefined]) { write('canvas.json', version, 'protocol/c'); assert.throws(() => loadCatalog(file), /canvas\.json/) }
})

test('늘 붙는 적용 기준은 붙는 모양 그대로 3,500자 안에 모두 들어간다', t => {
  const pinned = realWiki(t).listPages().filter(page => page.pinned)
  assert.deepEqual(ids(pinned).sort(), ['rule/active-path', 'rule/anti-slop-briefing', 'rule/desk-experience', 'rule/doc-precedence', 'rule/hygiene-tests'])
  const { text, omitted } = renderContext(pinned, { max: 3500 })
  assert.deepEqual(omitted, [])
  assert.ok(text.length <= 3500, `${text.length}자`)
  for (const must of ['apps/firefox-ui-demo', 'Desk', '5계명', 'v24.22.1', '--test-concurrency=2', 'Sunset']) assert.ok(text.includes(must), must)
})

test('시험이 글자를 읽는 문서는 README 4절의 표와 짝 시험이 모두 맞는다', t => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, APP_DIR, 'docs', 'README.md'), 'utf8')
  const section = readSections(readme, ['4. Test-Pinned Documentation Guardrails'])
  // 칸에는 앱 폴더 기준 `경로`와 문서 폴더 기준 [이름](경로)가 섞여 있고, 폴더 없는 이름은 바로 앞 문서와 같은 폴더다.
  const named = cell => {
    let dir = ''
    return [...cell.matchAll(/`([^`]+\.(?:md|mjs))`|\]\(([^)\s]+)\)/g)].map(([, code, href]) => {
      if (href) return path.posix.join(APP_DIR, 'docs', decodeURIComponent(href))
      if (code.includes('/')) dir = path.posix.dirname(code)
      return path.posix.join(APP_DIR, dir, path.posix.basename(code))
    })
  }
  const rows = section.text.split('\n').filter(line => line.startsWith('|')).map(line => line.split('|').slice(1, -1)).filter(cells => named(cells[0]).length)
  assert.equal(rows.length, 12)
  const pages = realWiki(t).listPages()
  const docs = new Set()
  for (const cells of rows) {
    const tests = named(cells[1])
    assert.ok(tests.length, cells[0])
    for (const doc of named(cells[0])) {
      docs.add(doc)
      const paired = matchFiles(pages, [doc]).flatMap(match => match.pages.flatMap(page => page.pairedTests))
      for (const file of tests) assert.ok(paired.includes(file), `${doc}에 ${file}`)
    }
  }
  assert.equal(docs.size, 13)
})

// ---- 색인기 ----

test('색인은 바뀐 원문만 다시 읽고, 요지를 쓴 뒤 원문 절이 바뀌면 그 쪽만 낡음으로 표시한다', t => {
  const { env, root } = fixtureRepo()
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  const first = indexRepo(store, root)
  assert.equal(first.pages.added, catalog.pages.length)
  assert.ok(first.sources.read >= 40)
  assert.deepEqual([first.sources.stale, first.sources.missing], [[], []])
  const again = indexRepo(store, root)
  assert.deepEqual([again.pages.added, again.pages.updated, again.sources.read], [0, 0, 0])

  const doc = path.join(root, APP_DIR, 'docs/design/EGDESK_BRIEFING_AS_PRINCIPLE_AND_CANVAS_DESIGN_TOOLS.md')
  const text = fs.readFileSync(doc, 'utf8')
  const later = seconds => fs.utimesSync(doc, new Date(), new Date(Date.now() + seconds * 1000))
  later(5)
  assert.deepEqual(indexRepo(store, root).sources.stale, [], '시각만 바뀌면 낡지 않는다')

  const lines = text.split('\n')
  const { lines: [[start]] } = readSections(text, ['7. 소유자 확정 결정 기록 (`2026-12-13`)'])
  lines.splice(start, 0, '', '- 시험으로 더한 결정')
  fs.writeFileSync(doc, lines.join('\n'))
  later(10)
  const changed = indexRepo(store, root)
  assert.deepEqual(changed.sources.stale.map(item => item.id), ['protocol/briefing'])
  assert.equal(store.getPage('protocol/briefing').stale, true)
  assert.equal(store.getPage('rule/anti-slop-briefing').stale, false, '같은 파일의 다른 절을 쓴 쪽은 그대로다')

  fs.writeFileSync(doc, text.replace('## 브리핑 원리 5계명', '## 다른 제목').replace('### 브리핑 원리 5계명', '### 다른 제목'))
  later(15)
  assert.deepEqual(indexRepo(store, root).sources.missing.map(item => item.id), ['rule/anti-slop-briefing'])
  fs.rmSync(doc)
  assert.ok(indexRepo(store, root).sources.missing.some(item => item.id === 'protocol/briefing'))
})

test('한 문서에 걸린 쪽이 많아도 그 문서는 한 번만 나눠 읽는다', t => {
  // 새 작업 폴더에서 여는 대화의 시작 훅이 원문을 모두 읽는다. 쪽마다 문서를 다시 나누면 그 대화의 첫 글이 늦는다.
  const root = tempDir()
  const names = Array.from({ length: 30 }, (_, at) => `절 ${at}`)
  fs.writeFileSync(path.join(root, 'a.md'), names.map(name => `## ${name}\n${name}의 글\n`).join('\n'))
  const pages = names.map((name, at) => ({ id: `rule/${at}`, sources: [{ path: 'a.md', headings: [name], sha256: '' }] }))
  const rows = []
  const store = { putSeedPages: () => ({}), sourceStates: () => [], putSourceStates: list => rows.push(...list) }
  const { mock } = t.mock.method(String.prototype, 'normalize') // 제목 하나를 견줄 때마다 한 번 부른다.
  indexRepo(store, root, { catalog: { version: 1, pages } })
  assert.deepEqual(rows.map(row => [row.missing, row.lines]), names.map((_, at) => [false, [[at * 3 + 1, at * 3 + 2]]]))
  assert.ok(mock.callCount() <= names.length * 2 + 1, `제목을 ${mock.callCount()}번 견줌`)
})

test('원문 상태는 worktree마다 따로이고, 쪽과 정정은 함께 쓴다', t => {
  const { env, root, addWorktree } = fixtureRepo()
  const tree = addWorktree('작업 나무')
  fs.appendFileSync(path.join(tree, 'ontology/index.md'), '\n')
  const text = fs.readFileSync(path.join(tree, 'ontology/index.md'), 'utf8')
  fs.writeFileSync(path.join(tree, 'ontology/index.md'), text.replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  assert.deepEqual(indexRepo(store, tree).sources.stale.map(item => item.id), ['concept/ontology'])
  const fix = store.recordCorrection({ targetId: 'concept/ontology', area: 'ontology', kind: 'decision', title: '경계 글 바뀜', readWhen: '온톨로지 경계를 볼 때', note: '경계가 바뀌었다', why: '시험', evidence: { kind: 'said', quote: '경계를 바꾸자' } })
  assert.deepEqual(indexRepo(store, root).sources.stale, [])
  assert.equal(store.getPage('concept/ontology').stale, false)
  assert.equal(store.pendingFor('concept/ontology')[0].id, fix.id)
  assert.equal(findRepo(tree).commonDir, findRepo(root).commonDir)
})

test('지문을 다시 찍으면 낡음이 풀리고, 없는 절이 있으면 찍지 않는다', () => {
  const { root } = fixtureRepo()
  const file = path.join(tempDir(), 'seed.json')
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'catalog', 'egdesk-seed.json'), file)
  const doc = path.join(root, 'ontology/index.md')
  fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  assert.deepEqual(stampCatalog(file, root), { stamped: 1, missing: [] })
  assert.deepEqual(stampCatalog(file, root), { stamped: 0, missing: [] })
  fs.rmSync(doc)
  const before = fs.readFileSync(file, 'utf8')
  assert.deepEqual(stampCatalog(file, root).missing, ['ontology/index.md'])
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})

test('지문은 바뀐 씨앗 파일에만 적고, 한 파일이라도 절이 없으면 어느 파일에도 적지 않는다', () => {
  const root = tempDir()
  const file = path.join(root, 'catalog', 'seed.json')
  const extra = path.join(root, 'catalog', 'pages', 'extra.json')
  fs.mkdirSync(path.dirname(extra), { recursive: true })
  const write = (name, source, sha256) => fs.writeFileSync(name, JSON.stringify({ version: 1, pages: [{ id: `rule/${path.basename(name, '.json')}`, body: ['글'], sources: [{ path: source, headings: ['절'], sha256 }] }] }))
  fs.writeFileSync(path.join(root, 'a.md'), '## 절\n글\n')
  fs.writeFileSync(path.join(root, 'b.md'), '## 절\n글\n')
  write(file, 'a.md', '')
  write(extra, 'b.md', '')
  assert.deepEqual(stampCatalog(file, root), { stamped: 2, missing: [] })
  const kept = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(path.join(root, 'b.md'), '## 절\n바뀐 글\n')
  assert.deepEqual(stampCatalog(file, root), { stamped: 1, missing: [] })
  assert.equal(fs.readFileSync(file, 'utf8'), kept)
  const before = fs.readFileSync(extra, 'utf8')
  fs.writeFileSync(path.join(root, 'a.md'), '## 다른 제목\n')
  fs.writeFileSync(path.join(root, 'b.md'), '## 절\n또 바뀐 글\n')
  assert.deepEqual(stampCatalog(file, root), { stamped: 0, missing: ['a.md'] })
  assert.deepEqual([fs.readFileSync(file, 'utf8'), fs.readFileSync(extra, 'utf8')], [kept, before])
})

test('절 읽기는 코드 울타리 안의 #을 제목으로 보지 않고, 다음 같은 단계 제목 앞에서 멈춘다', () => {
  const text = ['# 문서', '## 가', '글', '```sh', '# 주석', '## 나', '```', '### 가-1', '끝', '## 나', '다른 글'].join('\n')
  assert.deepEqual(readSections(text, ['가']).lines, [[2, 9]])
  assert.deepEqual(readSections(text, ['나']).lines, [[10, 11]])
  assert.deepEqual(readSections(text, ['없음']).missing, ['없음'])
  assert.deepEqual(readSections('## 가 \u2014 나\n글', ['가 - 나']).missing, [], '긴 대시는 붙임표와 같은 글자로 본다')
})

// ---- 저장소와 파일 짝짓기 ----

test('저장소 판별은 EG-Desk 저장소와 그 worktree만 맞다고 한다', () => {
  const { root, dir, addWorktree } = fixtureRepo()
  const tree = addWorktree('작업 나무')
  assert.equal(findRepo(path.join(root, APP_DIR, 'docs')).root, root)
  assert.equal(findRepo(root).known, true)
  assert.equal(findRepo(tree).known, true)
  const other = path.join(dir, '다른 저장소')
  fs.mkdirSync(path.join(other, '.git'), { recursive: true })
  assert.equal(findRepo(other).known, false)
  assert.equal(findRepo(dir), null)
  assert.equal(findRepo(path.join(dir, '없는 폴더')), null)
})

test('절대 경로, 상대 경로, worktree 경로, 아직 없는 파일이 모두 같은 규칙에 걸린다', t => {
  const { env, root, addWorktree } = fixtureRepo()
  const tree = addWorktree('작업 나무')
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  indexRepo(store, root)
  const pages = store.listPages()
  const rulesOf = (file, cwd) => matchFiles(pages, [locateFile(file, cwd)]).flatMap(match => ids(match.pages))
  for (const [file, cwd] of [
    [path.join(root, CSS), root], [CSS, root], [`./${CSS}`, root], ['eg-desk-surface.uc.css', path.join(root, APP_DIR, 'overlay/CSS')],
    [path.join(tree, CSS), root], [CSS, tree], [path.join(tree, CSS), '/'], [`/어딘가/없는/나무/${CSS}`, root],
  ]) assert.deepEqual(rulesOf(file, cwd), ['rule/surface-css'], `${file} @ ${cwd}`)
  assert.deepEqual(rulesOf(path.join(tree, `${APP_DIR}/helper/antigravity-new-adapter.mjs`), root), ['rule/bridge-engines'])
  assert.deepEqual(rulesOf(`${APP_DIR}/overlay/CSS/other.uc.css`, root), [])
  assert.deepEqual(rulesOf('docs/README.md', root), [], '루트의 docs/README.md는 앱 문서 목록이 아니다')
  assert.deepEqual(rulesOf('/어딘가/docs/README.md', root), [])
})

// ---- 선별기 ----

const QUESTIONS = [
  ['CSS 동결 구간이 어디까지야?', 'rule/surface-css'],
  ['eg-desk-surface.uc.css에 그림자 스타일 추가해줘', 'rule/surface-css'],
  [':has() 선택자가 느린지 봐줘', 'rule/has-audit'],
  ['오른쪽 채팅에서 에이전트에게 말 걸기를 고치려고 해', 'vision/side-agent-chat'],
  ['사이드 독에 카드를 고정하면 크기가 이상해', 'protocol/side-space'],
  ['에이전트 기억에서 망각은 어떻게 처리해?', 'protocol/agent-llm-wiki'],
  ['결정 모델에 어떤 데이터를 내보낼 수 있어?', 'protocol/decision-model'],
  ['온톨로지 md를 고치면 앱에도 반영돼?', 'concept/ontology'],
  ['semantic zoom 문턱값 알려줘', 'protocol/semantic-zoom'],
  ['미니맵이 확대할 때 같이 커져', 'protocol/viewport-layers'],
  ['제품 비전이 뭐야', 'vision/product-frame'],
  ['브리핑 5계명 다시 보여줘', 'rule/anti-slop-briefing'],
  ['어두운 화면에서 글자 대비가 낮아', 'protocol/design-contrast'],
  ['antigravity 로그인 토큰을 읽어도 돼?', 'rule/bridge-engines'],
  ['유휴 작업에 할당량을 쓰게 하자', 'protocol/resource-use'],
  ['electron 쪽 src 폴더에 구현하면 돼?', 'rule/active-path'],
]
const NOISE = ['테스트 돌려줘', '고마워', '네', '계속 진행해줘', '확인해줘 고마워요!', '이 파일 좀 고쳐줘', 'run the tests', 'ok thanks', 'README 고쳐줘', '1번으로 하자', '새 PR 만들어서 올려줘', "TypeError: Cannot read properties of undefined (reading 'length')", '<task-notification>\n<status>completed</status> CSS 동결 구간', '   ', '']

test('질문에 맞는 쪽이 맨 앞에 오고, 잡담과 알림에는 한 쪽도 고르지 않는다', async t => {
  const store = realWiki(t)
  const pages = store.listPages()
  const wrong = []
  for (const [query, expected] of QUESTIONS) {
    const { pages: picked } = await selectPages({ pages, query, searchText: terms => store.searchText(terms) })
    if (picked[0]?.id !== expected) wrong.push([query, expected, ids(picked)])
    assert.ok(picked.length <= 5, query)
  }
  assert.deepEqual(wrong, [])
  for (const query of NOISE) assert.deepEqual(ids((await selectPages({ pages, query })).pages), [], query)
  assert.equal(isNoise('가'.repeat(200 * 1024)), true, '너무 긴 말은 고르지 않는다')
})

test('독립 배정에서 제품명만으로 화면 자료를 고르지 않고 구체적인 주제와 파일을 우선한다', () => {
  const pick = (topic, limit) => ids(selectAssignmentPages(catalog.pages, topic, limit))
  assert.deepEqual(pick('EG-Desk'), [])
  for (const topic of [
    'EG-Desk 개발 위키의 온톨로지와 Codex 훅을 확인하고 과거 작업자 수 규칙으로 병렬 실행을 줄여도 되는지 검토해 줘',
    'Check Codex hooks and the EG-Desk ontology for evidence of delivery.',
  ]) {
    const selected = pick(topic)
    assert.equal(selected[0], 'concept/ontology')
    assert.ok(!selected.includes('rule/surface-js') && !selected.includes('rule/surface-css'))
  }
  assert.equal(pick('EG-Desk 한글 입력과 Enter 전송이 이상해')[0], 'rule/surface-js')
  assert.equal(pick('EG-Desk 화면 본체 스크립트 검토')[0], 'rule/surface-js')
  assert.equal(pick('semantic zoom 문턱값 알려줘')[0], 'protocol/semantic-zoom')
  for (const ref of ['rule/surface-js', 'eg-desk-surface.uc.js', `${APP_DIR}/overlay/JS/eg-desk-surface.uc.js`]) {
    assert.deepEqual(pick(ref), ['rule/surface-js'], ref)
    assert.deepEqual(pick(`온톨로지 구조를 보면서 \`${ref}\`를 검토해 줘`, 1), ['rule/surface-js'])
  }
  assert.deepEqual(pick(`./${CSS}`), ['rule/surface-css'])
  assert.deepEqual(pick(`${APP_DIR}/helper/antigravity-new-adapter.mjs`), ['rule/bridge-engines'])
  assert.deepEqual(pick('온톨로지', 0), [])
  assert.deepEqual(pick('<task-notification>온톨로지</task-notification>'), [])
})

test('독립 배정에서 본문 우연 일치와 같은 단서의 반복은 별칭과 사용 조건을 밀어내지 않는다', () => {
  const pages = [
    { id: 'rule/other', title: '규칙', readWhen: '규칙', body: '풍향 풍속 기류 분포', rankTier: 1 },
    { id: 'concept/air', title: '관측 자료', readWhen: '풍향과 풍속을 잴 때', rankTier: 2 },
    { id: 'concept/map', title: '분석 자료', aliases: ['기류 분포'], rankTier: 3 },
  ]
  const topic = '기류 분포 규칙과 풍향, 풍속'
  assert.deepEqual(selectAssignmentPages(pages, topic), [pages[2], pages[1]])
  assert.deepEqual(selectAssignmentPages([...pages].reverse(), topic, 1), [pages[2]])
})

test('행동만 시키는 말, 딴말의 앞부분, 때맞춰 오는 알림에는 고르지 않고, 알림에 섞인 진짜 질문에는 고른다', async t => {
  const store = realWiki(t)
  const pages = store.listPages()
  const pick = async query => ids((await selectPages({ pages, query, searchText: terms => store.searchText(terms) })).pages)
  const reminder = '<system-reminder>\nCSS 동결 구간과 온톨로지 문서를 지켜라\n</system-reminder>'
  for (const query of [
    '커밋해 줘', '커밋하고 푸시까지 해줘', '머지해도 돼?', '설치해 줘', 'commit and push please', '사용량 확인해 줘', '사용량이 얼마나 남았어?', '진행 상황 알려줘', '주석 달아줘',
    '[15분 점검 예약] 현재 실행 중인 워커 목록을 확인하고 멈춘 워커를 깨워 이어서 진행하세요.', '[정기 점검] 온톨로지 작업이 멈췄는지 보세요', '[scheduled check] continue the css work',
    reminder, `${reminder}\n응 그대로 진행해`, '<system-reminder>닫히지 않은 온톨로지 알림', '<task-notification>온톨로지 작업 끝</task-notification>\n고마워', `${reminder}${reminder}`,
  ]) assert.deepEqual(await pick(query), [], query)
  for (const [query, expected] of [
    [`${reminder}\nsemantic zoom 문턱값 알려줘`, 'protocol/semantic-zoom'], ['semantic zoom 문턱값 알려줘 <system-reminder>온톨로지</system-reminder>', 'protocol/semantic-zoom'],
    ['커밋 규칙이 뭐야', 'rule/hygiene-tests'], ['[알림 카드] 미니맵 위에 겹쳐 보여', 'protocol/viewport-layers'], ['<system-reminder> 글자가 미니맵에 그대로 보여', null], ['동결구간에 한 줄만 넣자', 'rule/surface-css'],
  ]) assert.equal((await pick(query))[0] ?? null, expected, query)
  const started = performance.now()
  assert.equal(isNoise('<system-reminder>'.repeat(15_000)), true)
  assert.ok(performance.now() - started < 1000, '알림 표식이 잔뜩 든 긴 말에도 멈추지 않는다')
})

test('"우리"나 "에이전트"처럼 어느 일에나 나오는 말 하나로는 고르지 않고, 무엇에 관한 말인지 함께 나오면 고른다', async t => {
  const store = realWiki(t)
  const ours = store.recordCorrection({ area: 'process', kind: 'decision', title: '우리 것이 먼저 만든 쪽보다 모자라면 안 된다', readWhen: '다음에 할 일을 고를 때', note: '먼저 만든 쪽과 항목별로 견준다', why: '시험', evidence: { kind: 'code', path: 'a.mjs' } })
  const pages = store.listPages()
  const pick = async (query, explicit) => ids((await selectPages({ pages, query, explicit, searchText: terms => store.searchText(terms) })).pages)
  for (const query of [
    '에이전트한테 맡겨 줘', '에이전트들한테 나눠서 시켜 줘', '다른 에이전트가 한 거 확인해 줘', '우리 이제 뭐 하면 돼?', '우리가 어제 정한 대로 해', '우리 팀 에이전트한테 넘겨 줘',
    '잠시 중단', '잠시 중단해 줘', '그거 말고 다른 걸로 해 줘',
  ]) assert.deepEqual(await pick(query), [], query)
  assert.equal((await pick('에이전트가 브라우저를 어떻게 조작해?'))[0], 'protocol/browser-agent')
  assert.ok((await pick('우리 것이 먼저 만든 쪽보다 모자란 게 있어?')).includes(ours.id))
  for (const word of ['에이전트', '우리']) assert.ok((await pick(word, true)).length > 0, `직접 찾을 때는 ${word}만으로도 찾는다`)
})

test('붙여 넣은 로그와 표의 시각이나 줄 번호로는 고르지 않고, 함께 쓴 말과 "CU-01" 같은 번호로는 고른다', async t => {
  const store = realWiki(t)
  const pages = store.listPages()
  const pick = async (query, explicit) => ids((await selectPages({ pages, query, explicit, searchText: terms => store.searchText(terms) })).pages)
  const lines = (count, line) => Array.from({ length: count }, (_, i) => line(String(i % 60).padStart(2, '0'), i)).join('\n')
  const log = lines(120, (second, i) => `[2026-12-30T03:0${i / 60 | 0}:${second}.120Z] warn retry=${i % 17} elapsed=1${second}ms`)
  const table = lines(30, (row, i) => `${row}\t${i * 37 % 100}\t${i * 13 % 100}%`)
  for (const query of [`이거 왜 이래? 로그 붙일게\n\n${log}`, `이 표에서 느린 것만 골라 줘\n\n${table}`]) {
    assert.deepEqual((await pick(query)).filter(id => id.startsWith('ref/atlas-gap-')), [], query.slice(0, 20))
  }
  assert.equal((await pick(`대화 입력창에서 채팅이 자꾸 안 보내져\n\n${log}`))[0], 'rule/native-chat-composer')
  assert.equal((await pick('CU-01은 어디까지 됐어?'))[0], 'ref/atlas-gap-local-host-input')
  assert.equal((await pick('CU-01', true))[0], 'ref/atlas-gap-local-host-input')
})

test('T3 전달문은 첫머리에서만 거르고 같은 문구를 인용한 질문과 정정은 남긴다', () => {
  const scheduled = '[T3 Code: scheduled task "작업 점검" sent this prompt, not the user typing in this chat.]'
  const agent = '[T3 Code: the agent in T3 thread "mcp:worker" sent this message, not the user.]'
  const done = 'Delegated task finished. Read the result with task_status {"taskId":"review"}'
  const group = 'Delegated tasks finished. Call task_status once per taskId in ["node:one","node:two"]'
  // 일하는 중에 온 완료 알림은 결과 글을 바로 달고 온다. 그 글은 작업자의 말이다.
  const inline = 'Delegated task node:delegated-task:command%3Amcp%3Aa (T3 Claude가 (새) 카드를 올린다) in child thread thread:delegated-task:b [completed]:'
  const handoff = 'Context handoff (full_thread_summary):'
  const history = '[Historical user; user_message; thread=mcp:before; turn=3]'
  for (const header of [scheduled, agent, done, inline, inline.replace('completed', 'failed'), group, group + '.', handoff + '\r\nProvider context handoff. Thread: mcp:before', history]) {
    assert.equal(isNoise(header), true, header)
    assert.equal(isNoise('<system-reminder>설정</system-reminder>\r\n' + header + '\r\n\r\n아니, 작업자 최소 4명으로 해'), true, header)
    assert.equal(isNoise('이 알림의 설명을 정정할게.\n' + header), false, header)
  }
  for (const query of [
    'T3 Code에서 예약 작업을 어떻게 확인해?', '[T3 Code: scheduled task "작업 점검"] 미니맵도 확인해?',
    scheduled + '라는 알림은 왜 왔어?', '> ' + agent + '\n아니, semantic zoom 문턱값은 0.5야.',
    group + ' 이 알림이 왜 온 거야?', '> ' + group + '\n아니, 작업자 수는 변경하지 마.',
    done + ' 문구를 정정해 줘', inline + ' 이건 누가 보낸 거야?', '> ' + inline + '\n작업자 수는 그대로 둬.', handoff + '\n이 제목의 뜻이 뭐야?', history + '는 내가 보낸 말이 아니야.',
  ]) assert.equal(isNoise(query), false, query)
})

test('직접 찾기는 문턱 없이 관련 있는 차례로 준다', async t => {
  const store = realWiki(t)
  const search = async (query, limit) => ids((await selectPages({ pages: store.listPages(), query, limit, explicit: true, searchText: terms => store.searchText(terms) })).pages)
  assert.equal((await search('CSS 동결', 5))[0], 'rule/surface-css')
  assert.ok((await search('테스트', 5)).length > 0, '흔한 말이라도 직접 찾으면 찾는다')
  assert.equal((await search('카드', 3)).length, 3)
  assert.deepEqual(await search('쿼크글루온플라즈마', 5), [])
})

test('대기 정정은 원래 쪽과 함께 골라진다', async t => {
  const store = realWiki(t)
  const fix = store.recordCorrection({ targetId: 'protocol/semantic-zoom', area: 'canvas', kind: 'decision', title: '접히는 문턱 변경', readWhen: '확대 문턱을 고칠 때', note: '접히는 문턱을 0.5배로 바꾼다', why: '시험', evidence: { kind: 'said', quote: '0.5배로 하자' } })
  const { pages } = await selectPages({ pages: store.listPages(), query: 'semantic zoom 문턱값 알려줘' })
  assert.deepEqual(ids(pages).slice(0, 2).sort(), [fix.id, 'protocol/semantic-zoom'].sort())
})

test('2단계 고르기를 끼우면 그 결과를 쓰고, 오류나 시간 초과나 엉뚱한 답이면 로컬 결과로 돌아간다', async t => {
  const pages = realWiki(t).listPages()
  const query = 'semantic zoom 문턱값과 미니맵'
  const local = await selectPages({ pages, query })
  assert.equal(local.by, 'local')
  let asked
  const chosen = await selectPages({ pages, query, decide: async input => { asked = input; return [input.pages.at(-1).id, 'rule/없는-쪽'] } })
  assert.equal(chosen.by, 'decide')
  assert.deepEqual(ids(chosen.pages), [pages.at(-1).id])
  assert.equal(asked.pages, pages, '로컬이 찾지 못한 쪽도 고를 수 있게 전부 넘긴다')
  for (const decide of [async () => { throw new Error('끊김') }, () => new Promise(() => {}), async () => 'x']) {
    const back = await selectPages({ pages, query, decide, timeoutMs: 30 })
    assert.equal(back.by, 'fallback')
    assert.deepEqual(ids(back.pages), ids(local.pages))
  }
  let called = 0
  await selectPages({ pages, query: '고마워', decide: async () => { called += 1; return [] } })
  assert.equal(called, 0, '잡담에는 2단계도 부르지 않는다')
})

// ---- 글 모양 ----

test('이름표와 차례는 정해져 있다: 대기 정정, 적용 기준, 참고 자료, AI 작성 참고 자료', t => {
  const store = realWiki(t)
  const evidence = { kind: 'code', path: 'a.mjs' }
  const note = store.recordCorrection({ area: 'css', kind: 'rule', title: 'AI가 적은 규칙', readWhen: '시험', note: '메모', why: '시험', evidence })
  const fix = store.recordCorrection({ targetId: 'rule/surface-css', area: 'css', kind: 'rule', title: '동결 줄 변경', readWhen: '시험', note: '동결 끝 줄이 바뀐다', why: '시험', userMessage: '동결 구간의 줄을 옮기자', evidence: { kind: 'said', quote: '줄을 옮기자' } })
  const pick = id => store.getPage(id)
  assert.equal(labelOf(pick('rule/surface-css')), '적용 기준')
  assert.equal(labelOf(pick('protocol/side-space')), '참고 자료')
  assert.equal(labelOf(pick(note.id)), 'AI 작성 참고 자료', 'AI가 적은 규칙은 적용 기준으로 올리지 않는다')
  assert.match(labelOf(pick(fix.id)), /^대기 정정 -> rule\/surface-css \(사람이 정함, \d{1,2}\/\d{1,2}\)$/)
  const mixed = [pick(note.id), pick('protocol/side-space'), pick('rule/surface-css'), pick(fix.id), pick('rule/surface-css')]
  const { text, included } = renderContext(mixed, { max: 8000 })
  assert.deepEqual(ids(included), [fix.id, 'rule/surface-css', 'protocol/side-space', note.id], '같은 쪽은 한 번만')
  const at = included.map(page => text.indexOf(page.title))
  assert.deepEqual(at, [...at].sort((a, b) => a - b))
  assert.ok(text.includes('짝 시험:') && text.includes(`${APP_DIR}/scripts/egdesk-r1223-has-cost.test.mjs`))
  assert.ok(text.includes('원문:'))
})

test('한도를 넘으면 뒤쪽을 통째로 빼고 이름을 남기며, 낡은 원문은 낡았다고 적는다', t => {
  const { env, root } = fixtureRepo()
  const doc = path.join(root, 'ontology/index.md')
  fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  indexRepo(store, root)
  const pages = store.listPages()
  for (const max of [600, 2000, 8000]) {
    const { text, included, omitted } = renderContext(pages, { max })
    assert.ok(text.length <= max, `${text.length} > ${max}`)
    assert.equal(included.length + omitted.length, pages.length)
    assert.match(text, new RegExp(`생략 ${omitted.length}쪽`))
  }
  assert.deepEqual(renderContext([], { max: 1000 }), { text: '', included: [], omitted: [] })
  const long = store.getPage('concept/ontology')
  assert.match(renderContext([long], { max: 4000 }).text, /요지를 쓴 뒤 원문이 바뀜: ontology\/index\.md/)
  // 앞서 알린 쪽을 아는 자리에서는 요지로 한 번 알리고, 그 뒤로는 이름도 다시 적지 않는다.
  const brief = renderContext([long], { max: 900, told: new Set() })
  assert.ok(brief.text.length <= 900)
  assert.match(brief.text, /\[concept\/ontology, 1판\]\n요지 · .+\n요지를 쓴 뒤 원문이 바뀜: ontology\/index\.md.*\n전문은 wiki_get/)
  assert.deepEqual([ids(brief.included), ids(brief.omitted), ids(brief.noted)], [[], [long.id], [long.id]])
  assert.equal(renderContext([long], { max: 900, told: new Set([long.id]) }).text, '')
})

test('요지와 본문이 같은 문장을 되풀이하면 저장할 때도 붙일 때도 한 번만 보인다', t => {
  const { env } = fixtureRepo()
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  const lead = '카드는 놓인 자리를 지킨다.', end = '정렬은 시킬 때만 한다.'
  const note = lead + ' ' + end
  const { id } = store.recordCorrection({ area: 'desk', kind: 'ref', title: '카드 자리', readWhen: '카드를 옮길 때', note, why: '자리가 저절로 바뀌었다.',
    body: `${lead}\n\n- ${end} 줄이 넘쳐도 같다.\n- 새 카드는 빈 곳에 놓는다.`, evidence: { kind: 'code', path: 'a.mjs' } })
  const saved = store.getPage(id)
  assert.match(saved.body, /^카드는 놓인 자리를 지킨다\. 정렬은 시킬 때만 한다\.\n\n- 줄이 넘쳐도 같다\.\n- 새 카드는 빈 곳에 놓는다\.\n\n까닭: /)
  // 고치기 전에 겹쳐 저장된 쪽도 붙일 때는 한 번만 보인다. 저장소 문서를 옮긴 쪽은 그대로 둔다.
  const twice = { ...saved, body: `${note}\n\n${lead}\n\n- 새 카드는 빈 곳에 놓는다.\n\n까닭: 자리가 바뀌었다.` }
  assert.ok(renderPage(twice).includes(`${note}\n\n- 새 카드는 빈 곳에 놓는다.\n\n까닭: 자리가 바뀌었다.`))
  assert.ok(renderPage({ ...twice, authoredBy: 'seed' }).includes(twice.body))
  // 하위 항목이 딸린 줄과 코드, 짧은 말은 겹쳐도 남긴다.
  for (const body of [`- ${lead}\n  - 끌어 놓은 자리다.`, '```\n' + lead + '\n```']) assert.equal(sayOnce(note, body), body)
  assert.equal(sayOnce('네. 맞다.', '네. 다르다.'), '네. 다르다.')
  assert.equal(sayOnce(note, `${lead}\n${end}`), '')
})

const assignmentHeader = '배정 자료'
const assignmentPage = (name, fields = {}) => ({
  id: `concept/${name}`, title: name, kind: 'concept', authoredBy: 'repo_doc', rev: 7,
  docStatus: 'Locked', sources: [], summary: `${name} 요약`, body: `${name} 본문 `.repeat(40), ...fields,
})

test('배정 요지는 문서 상태와 원문 경고까지 들어가야 한 쪽으로 기록한다', () => {
  const header = assignmentHeader
  for (const [docStatus, note] of [['Proposed', '(제안, 승인 전)'], ['Sunset', '(걷어 내는 중)']]) {
    const page = assignmentPage('tide', {
      docStatus, summary: '  조위 관측  ',
      sources: [{ path: 'old.md', headings: ['조위'], stale: true }, { path: 'gone.md', headings: [], missing: true }],
    })
    const heading = `## 참고 자료: tide ${note} [concept/tide, 7판]`
    const warnings = ['요지를 쓴 뒤 원문이 바뀜: old.md (원문이 우선)', '이 작업 폴더에서 원문이나 절을 찾지 못함: gone.md']
    const brief = [header, '', heading, '요지 · 조위 관측', ...warnings, '전문은 wiki_get으로 확인할 수 있어요.'].join('\n')
    const full = header + '\n\n' + renderPage(page)
    const fit = max => renderAssignment([page], { header, max })
    for (const max of [-1, 0, header.length, brief.length - 1]) assert.deepEqual(fit(max), { text: '', included: [] })
    for (const max of [brief.length, full.length - 1]) {
      assert.deepEqual(fit(max), { text: brief, included: [{ page, brief: true }] })
    }
    const exact = fit(full.length)
    assert.deepEqual(exact, { text: full, included: [{ page, brief: false }] })
    for (const line of [heading, ...warnings]) assert.ok(exact.text.includes(line), line)
  }
})

test('배정 순서대로 두 요지를 확보한 뒤 남은 한도로 앞쪽부터 전문을 싣는다', () => {
  const header = assignmentHeader
  const first = assignmentPage('z')
  const second = assignmentPage('a')
  const brief = page => `\n\n## 참고 자료: ${page.title} [${page.id}, 7판]\n요지 · ${page.summary}\n전문은 wiki_get으로 확인할 수 있어요.`
  const both = header + brief(first) + brief(second)
  const expanded = header + '\n\n' + renderPage(first) + brief(second)
  const full = header + '\n\n' + renderPage(first) + '\n\n' + renderPage(second)
  assert.deepEqual(renderAssignment([first, second], { header, max: both.length - 1 }), {
    text: header + brief(first), included: [{ page: first, brief: true }],
  })
  for (const [max, text, topBrief, nextBrief] of [
    [both.length, both, true, true],
    [expanded.length - 1, both, true, true],
    [expanded.length, expanded, false, true],
    [full.length - 1, expanded, false, true],
    [full.length, full, false, false],
  ]) {
    assert.deepEqual(renderAssignment([first, second], { header, max }), {
      text, included: [{ page: first, brief: topBrief }, { page: second, brief: nextBrief }],
    }, `한도 ${max}자`)
  }
})

test('배정 요지가 없거나 전문보다 길면 전문을 쓰고, 건너뛴 쪽은 출력과 기록에서 모두 빠진다', () => {
  const header = assignmentHeader
  const summaries = [undefined, '', '   ', '긴 요지'.repeat(100)]
  const oversized = summaries.map((summary, i) => assignmentPage(`long-${i}`, { summary }))
  const pages = summaries.map((summary, i) => assignmentPage(`short-${i}`, { summary, body: `본문 ${i}` }))
  const text = header + pages.map(page => '\n\n' + renderPage(page)).join('')
  const max = text.length
  assert.deepEqual(renderAssignment([...oversized, ...pages], { header, max }), {
    text, included: pages.map(page => ({ page, brief: false })),
  })
  for (const skipped of [[], oversized]) assert.deepEqual(renderAssignment(skipped, { header, max }), { text: '', included: [] })
})

test('응답 JSON은 한도를 넘으면 뒤 항목부터 빼고 늘 올바른 JSON이다', () => {
  const items = Array.from({ length: 100 }, (_, i) => ({ id: `쪽-${i}`, text: '가나다'.repeat(20) }))
  const fitted = fitJson({ ok: true, items }, 'items', 3000)
  const text = JSON.stringify(fitted)
  assert.ok(text.length <= 3000)
  assert.equal(fitted.truncated, true)
  assert.equal(fitted.items.length + fitted.omitted, 100)
  assert.equal(fitted.items[0].id, '쪽-0')
  assert.deepEqual(fitJson({ ok: true, items: [1] }, 'items', 3000), { ok: true, items: [1] })
})

test('곁들이는 칸은 먼저 적은 것부터 덜고, 다 덜어도 넘으면 빼며, 덜어 낸 칸을 적는다', () => {
  const extras = { codeMap: Array.from({ length: 5 }, () => '가'.repeat(300)), ontology: Array.from({ length: 5 }, () => '나'.repeat(100)), bridge: { reachable: true } }
  assert.equal(fitExtras(extras, 10_000), extras)
  const some = fitExtras(extras, 1600)
  assert.ok(JSON.stringify(some).length <= 1600)
  assert.deepEqual([some.codeMap.length < 5, some.ontology.length, some.trimmed], [true, 5, ['codeMap']])
  const less = fitExtras(extras, 500)
  assert.ok(JSON.stringify(less).length <= 500)
  assert.deepEqual(['codeMap' in less, less.ontology.length > 0, less.trimmed], [false, true, ['codeMap', 'ontology']])
  for (const room of [120, 40, 2, 0, -50]) assert.ok(JSON.stringify(fitExtras(extras, room)).length <= Math.max(room, 2), `${room}`)
  assert.deepEqual(fitList([1, 2, 3], 10, (kept, omitted) => ({ kept, omitted })).kept, [], '한 항목도 못 실으면 빈 목록')
})

test('짝 시험 명령은 묶어서 한 줄로 주고, 옛 판을 git show로 꺼내는 시험은 한 번에 하나씩 돌리는 명령으로 따로 준다', () => {
  assert.deepEqual(testCommands([`${APP_DIR}/scripts/a.test.mjs`, `${APP_DIR}/scripts/b.test.mjs`, `${APP_DIR}/scripts/a.test.mjs`]), [`node --test --test-concurrency=2 ${APP_DIR}/scripts/a.test.mjs ${APP_DIR}/scripts/b.test.mjs`])
  assert.deepEqual(testCommands(['plugins/code-map/tests/test_code_map.py']), ['python3 plugins/code-map/tests/test_code_map.py'])
  assert.deepEqual(testCommands([]), [])

  const root = tempDir(), at = name => `scripts/${name}.test.mjs`
  const write = (name, text) => fs.writeFileSync(path.join(root, at(name)), text)
  fs.mkdirSync(path.join(root, 'scripts'))
  write('plain', "// 옛 판과 견줄 때 git show 는 쓰지 않는다.\nassert.ok(events.includes('show'))\n")
  write('old', "const old = git(['show', `${BASE}:a.js`])\n")
  write('helper', "const old = gitShowCached(BASE, 'a.js')\n")
  assert.deepEqual(testCommands([at('plain'), at('old'), at('helper'), at('gone'), 'tests/a.py'], root), [
    `node --test --test-concurrency=2 ${at('plain')} ${at('gone')}`, `node --test --test-concurrency=1 ${at('old')} ${at('helper')}`, 'python3 tests/a.py',
  ])
  write('old', 'assert.ok(true)\n')
  fs.utimesSync(path.join(root, at('old')), new Date(), new Date(Date.now() + 5000))
  assert.deepEqual(testCommands([at('old')], root), [`node --test --test-concurrency=2 ${at('old')}`], '오래 떠 있는 서버도 고친 시험을 다시 읽는다')
})

test('본문에서 물음과 맞는 대목을 고른다: 이 줄에만 있는 말로 고르고, 긴 줄은 맞는 문장부터 자르고, 맞는 말이 없으면 비운다', () => {
  const page = { summary: '창가의 화분을 돌보는 법', body: ['- 물은 아침에 준다. 저녁에는 주지 않는다.', '- 화분은 창가의 화분을 돌보는 법', '- 가지치기는 봄에 한다. 잘린 가지는 다시 심는다.'].join('\n') }
  assert.equal(passageFor(page, '가지치기는 언제 해?'), '- 가지치기는 봄에 한다. 잘린 가지는 다시 심는다.')
  assert.equal(passageFor(page, '우편함은 어디 있어?'), '')
  assert.equal(passageFor(page, '가지치기는 언제 해?', { least: 2 }), '', '물은 낱말 하나만 든 대목은 뒤의 쪽에서는 싣지 않는다')
  assert.equal(passageFor(page, ''), '')
  assert.equal(passageFor({ summary: '', body: '' }, '가지치기'), '')
  const long = { summary: '', body: `- ${Array.from({ length: 12 }, (_, i) => `${i + 1}번째 서랍에는 종이와 풀과 가위가 들어 있다.`).join(' ')} 열쇠는 액자 뒤에 걸어 둔다. 불은 마지막에 끈다.\n- 짧은 줄.` }
  const piece = passageFor(long, '열쇠는 어디 걸어 두지?', { max: 90 })
  assert.match(piece, /^… .*열쇠는 액자 뒤에 걸어 둔다\. 불은 마지막에 끈다\.$/)
  assert.ok(piece.length <= 94)
})
