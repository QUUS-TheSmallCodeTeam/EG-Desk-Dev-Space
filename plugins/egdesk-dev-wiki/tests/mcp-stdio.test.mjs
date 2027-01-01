// MCP 서버 시험. 모두 래퍼로 띄운 실제 하위 프로세스와 표준 입출력으로 이야기한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { loadCatalog } from '../src/indexer.mjs'
import { SERVER_MODULES, createServer } from '../src/mcp-server.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { APP_DIR, HELPER_DIR, PLUGIN_ROOT, REPO_ROOT, WRAPPER, bytesContain, fakeSecrets, fixtureRepo, installed, isolatedEnv, mcpClient, tempDir, skipMeasuring } from './helpers.mjs'

const CSS = `${APP_DIR}/overlay/CSS/eg-desk-surface.uc.css`
const SEED_PAGES = new Map(loadCatalog().pages.map(page => [page.id, page]))
const SEEDS = SEED_PAGES.size
/** 씨앗에 걸린 파일 가운데 이름이 그대로 적힌 것. */
const exactGlobs = () => [...SEED_PAGES.values()].flatMap(page => page.fileGlobs ?? []).filter(glob => !glob.includes('*'))
/** 하위 프로세스 없이 서버에 바로 묻는다. 큰 목록을 끼워 넣어 볼 때만 쓴다. */
const ask = async (server, name, args = {}) => { const { text } = (await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.content[0]; return { text, data: JSON.parse(text) } }
const TOOLS = ['wiki_bootstrap', 'wiki_catalog', 'wiki_search', 'wiki_get', 'wiki_for_files', 'wiki_get_file_memo', 'wiki_record_file_memo', 'wiki_record_correction', 'wiki_apply_correction', 'wiki_record_feedback', 'wiki_sync']
const WRITERS = ['wiki_record_file_memo', 'wiki_record_correction', 'wiki_apply_correction', 'wiki_record_feedback']
const correction = { area: 'css', kind: 'rule', title: '동결 끝 줄 변경', readWhen: 'CSS를 고칠 때', note: '동결 끝 줄이 바뀐다', why: '구역을 새로 열었다', evidence: { kind: 'said', quote: '줄을 옮기자' } }

test('처음 인사: 아는 판이면 그대로, 모르면 최신 판으로 답하고, 훅이 없는 엔진에게 첫 호출을 알려 준다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  for (const version of ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']) assert.equal((await mcp.request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'x', version: '1' } })).result.protocolVersion, version)
  const { result } = await mcp.request('initialize', { protocolVersion: '1999-01-01' })
  assert.equal(result.protocolVersion, '2025-11-25')
  assert.equal(result.serverInfo.name, 'egdesk-dev-wiki')
  assert.match(result.instructions, /wiki_bootstrap/)
  assert.match(result.instructions, /wiki_for_files/)
  assert.match(result.instructions, /serverCode.*불러온 버전.*설정 활성화.*데이터 정확성.*별도로/)
  assert.ok(result.instructions.length < 1200)
  mcp.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
  assert.deepEqual((await mcp.request('ping')).result, {})
  const { tools } = (await mcp.request('tools/list')).result
  assert.deepEqual(tools.map(tool => tool.name), TOOLS)
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name)
    assert.ok(tool.inputSchema.properties.cwd && !(tool.inputSchema.required ?? []).includes('cwd'), tool.name)
    assert.equal(tool.annotations.readOnlyHint, !WRITERS.includes(tool.name))
    // 위키에 켜 둔 결정 모델에는 찾는 말이 나간다. 환경 변수로 켜지 않았어도 그렇게 알린다.
    assert.equal(tool.annotations.openWorldHint, ['wiki_bootstrap', 'wiki_search'].includes(tool.name), tool.name)
  }
  assert.equal(await mcp.close(), 0)
  assert.equal(mcp.stderr, '')
  assert.deepEqual(mcp.loose, [], '알림에는 답하지 않는다')
})

test('wiki_bootstrap: 적용 기준과 주제, 파일에 맞는 쪽을 8,000자 안에서 한 번에 준다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const plain = await mcp.call('wiki_bootstrap')
  assert.equal(plain.data.included.filter(id => id.startsWith('rule/')).length, 5)
  assert.ok(plain.data.text.includes('적용 기준: 활성 구현 경로'))
  assert.equal('bridge' in plain.data, false)
  const full = await mcp.call('wiki_bootstrap', { topic: 'semantic zoom 문턱값', files: [CSS, `${APP_DIR}/helper/agent-wiki-runtime.mjs`] })
  for (const id of ['protocol/semantic-zoom', 'rule/surface-css', 'protocol/agent-llm-wiki']) assert.ok(full.data.included.includes(id), id)
  assert.ok(full.text.length <= 8000, `${full.text.length}자`)
  const all = await mcp.call('wiki_bootstrap', { topic: '브리핑 온톨로지 결정 모델 카메라 사이드 독 자원 활용', files: exactGlobs().slice(0, 20) })
  assert.ok(all.text.length <= 8000 && all.data.omitted.length > 0)
  assert.ok(all.data.included.includes('rule/active-path'))
})

test('wiki_catalog: 본문 없이 12,000자 안에서 답하고, 갈래와 분야로 거르면 쪽마다 모든 칸이 있다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const { text, data } = await mcp.call('wiki_catalog')
  assert.ok(text.length <= 12_000, `${text.length}자`)
  assert.equal(data.total, SEEDS)
  assert.ok((await mcp.call('wiki_catalog', { kind: 'vision' })).data.pages.every(page => page.kind === 'vision'))
  const css = (await mcp.call('wiki_catalog', { area: 'css' })).data
  assert.deepEqual(css.pages.map(page => page.id).sort(), [...SEED_PAGES.values()].filter(page => page.area === 'css').map(page => page.id).sort())
  assert.deepEqual(css.areas, { css: css.total })
  assert.deepEqual(Object.keys(css.pages[0]).sort(), ['aliases', 'area', 'fileGlobs', 'id', 'kind', 'pendingCount', 'readWhen', 'rev', 'title'])
  const pinned = (await mcp.call('wiki_catalog', { pinnedOnly: true })).data
  assert.deepEqual([pinned.total, pinned.pages.length], [5, 5])
  assert.equal(pinned.trimmed, undefined, '넉넉하면 아무것도 줄이지 않는다')
  assert.deepEqual(pinned.pages.map(page => page.aliases.length), pinned.pages.map(page => SEED_PAGES.get(page.id).aliases.length))
})

test('wiki_catalog: 쪽이 수백 개면 제목과 분야별 쪽 수를 먼저 주고, 이어 보면 빠지는 쪽 없이 끝까지 간다', async () => {
  const { env, root } = fixtureRepo()
  const seed = loadCatalog()
  const extra = Array.from({ length: 400 }, (_, i) => ({ ...seed.pages[0], id: `protocol/extra-${String(i).padStart(3, '0')}`, pinned: false, area: i % 4 ? 'extra' : 'other', title: `더한 화면 규칙 ${i}번의 이름`, links: [], fileGlobs: [] }))
  const server = createServer({ env, cwd: root, catalog: { ...seed, pages: [...seed.pages, ...extra] } })
  const ids = [...seed.pages, ...extra].map(page => page.id).sort()
  const seen = []
  let calls = 0
  for (let after; calls < 20;) {
    const { text, data } = await ask(server, 'wiki_catalog', after ? { after } : {})
    calls += 1
    assert.ok(text.length <= 12_000, `${text.length}자`)
    assert.equal(data.total, ids.length)
    assert.equal(data.areas.extra, 300)
    assert.equal(Object.values(data.areas).reduce((sum, count) => sum + count, 0), ids.length)
    assert.ok(data.pages.every(page => page.title && page.area))
    seen.push(...data.pages.map(page => page.id))
    if (!data.next) break
    assert.equal(data.next, data.pages.at(-1).id)
    after = data.next
  }
  assert.deepEqual(seen.toSorted(), ids, '겹치거나 빠지는 쪽이 없다')
  assert.ok(calls <= 6, `${calls}번에 나눠 옴`)
  const lost = await ask(server, 'wiki_catalog', { after: 'protocol/none' })
  assert.deepEqual([lost.data.code, lost.data.message.includes('after')], ['NOT_FOUND', true])
})

test('wiki_search와 wiki_get: 찾은 쪽을 원문 줄 번호와 짝 시험까지 읽는다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const found = await mcp.call('wiki_search', { query: 'CSS 동결' })
  assert.equal(found.data.results[0].id, 'rule/surface-css')
  assert.equal(found.data.results[0].label, '적용 기준')
  assert.ok(found.text.length <= 10_000)
  assert.equal('body' in found.data.results[0], false)
  assert.equal((await mcp.call('wiki_search', { query: '카드', limit: 2 })).data.results.length, 2)

  const got = await mcp.call('wiki_get', { ids: ['rule/surface-css', 'rule/없음'] })
  const [page] = got.data.pages
  assert.deepEqual(got.data.notFound, ['rule/없음'])
  assert.match(page.body, /L1\.\.L17856/)
  assert.ok(page.pairedTests.includes(`${APP_DIR}/scripts/egdesk-r1223-has-cost.test.mjs`))
  assert.match(page.testCommands[0], /^node --test --test-concurrency=2 /)
  const [source] = page.sources
  const lines = fs.readFileSync(path.join(root, source.sourcePath), 'utf8').split('\n')
  assert.match(lines[source.sourceLines[0][0] - 1], /Hard Repo Guardrails/)
  assert.deepEqual([page.provenance.kind, page.links.includes('rule/has-audit')], ['repo_doc', true])
  const short = (await mcp.call('wiki_get', { ids: ['rule/surface-css'], maxBodyChars: 200 })).data.pages[0]
  assert.ok(short.bodyTruncated && short.body.length <= 400 && short.sources[0].sourceLines.length, '넘치면 요약과 원문 줄 범위')
  const many = await mcp.call('wiki_get', { ids: (await mcp.call('wiki_catalog')).data.pages.slice(0, 10).map(item => item.id) })
  assert.ok(many.text.length <= 12_000)
  assert.equal(many.data.pages.length + (many.data.omitted ?? 0), 10)
})

test('wiki_for_files: 상대, 절대, worktree 경로에 같은 규칙과 짝 시험 명령을 주고 8,000자를 넘지 않는다', async t => {
  const { env, root, addWorktree } = fixtureRepo()
  const tree = addWorktree('작업 나무')
  const mcp = mcpClient(t, { env, cwd: root })
  const old = `${APP_DIR}/scripts/egdesk-design-v9-haslite.test.mjs`
  fs.mkdirSync(path.join(root, APP_DIR, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(root, old), "const old = git(['show', `${BASE}:a.css`])\n")
  const { data } = await mcp.call('wiki_for_files', { paths: [CSS, path.join(tree, CSS), `${APP_DIR}/docs/design/EGDESK_STATE_TABLE.md`, 'package.json'] })
  assert.equal(data.files[0].testCommands[1], `node --test --test-concurrency=1 ${old}`)
  assert.ok(data.text.includes(`짝 시험: ${data.files[0].testCommands[1]}`))
  assert.deepEqual((await mcp.call('wiki_get', { ids: ['rule/surface-css'] })).data.pages[0].testCommands, data.files[0].testCommands)
  assert.deepEqual(data.files.map(file => file.ids), [['rule/surface-css'], ['rule/surface-css'], ['protocol/state-table'], []])
  assert.deepEqual(data.files[2].testCommands, [`node --test --test-concurrency=2 ${APP_DIR}/scripts/egdesk-state-table-doc.test.mjs`])
  assert.equal(data.text.split('L1..L17856').length, 2, '같은 쪽은 한 번만 싣는다')
  const paths = exactGlobs().slice(0, 20)
  const many = await mcp.call('wiki_for_files', { paths })
  assert.ok(many.text.length <= 8000, `${many.text.length}자`)
  assert.equal(many.data.files.length, 20)
})

test('wiki_record_correction: 대기 정정으로 남아 곧바로 다른 도구에 보이고, 비밀값과 판 충돌은 거절한다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const saved = await mcp.call('wiki_record_correction', { ...correction, targetId: 'rule/surface-css', baseRev: 1, requestId: 'req-1' })
  assert.deepEqual([saved.data.status, saved.data.corrects], ['pending', 'rule/surface-css'])
  assert.equal((await mcp.call('wiki_record_correction', { ...correction, targetId: 'rule/surface-css', baseRev: 1, requestId: 'req-1' })).data.duplicate, true)
  const files = await mcp.call('wiki_for_files', { paths: [CSS] })
  assert.deepEqual(files.data.files[0].ids, [saved.data.id, 'rule/surface-css'])
  assert.ok(files.data.text.indexOf('대기 정정 -> rule/surface-css') < files.data.text.indexOf('적용 기준: eg-desk-surface'))
  assert.equal((await mcp.call('wiki_get', { ids: ['rule/surface-css'] })).data.pages[0].pending[0].id, saved.data.id)
  assert.equal((await mcp.call('wiki_catalog', { area: 'css' })).data.pages.find(page => page.id === 'rule/surface-css').pendingCount, 1)

  const conflict = await mcp.call('wiki_record_correction', { ...correction, targetId: 'rule/surface-css', baseRev: 7 })
  assert.deepEqual([conflict.isError, conflict.data.code, conflict.data.details.currentRev], [true, 'CONFLICT', 1])
  for (const [name, secret] of Object.entries(fakeSecrets())) {
    const refused = await mcp.call('wiki_record_correction', { ...correction, note: `메모 ${secret}` })
    assert.deepEqual([refused.isError, refused.data.code], [true, 'SECRET_BLOCKED'], name)
    assert.equal(refused.text.includes(secret), false)
    assert.equal(bytesContain(env.EGDESK_DATA_DIR, secret), false, name)
  }
  for (const [args, word] of [[{ ...correction, kind: 'vision' }, 'kind'], [{ ...correction, title: undefined }, 'title'], [{ ...correction, extra: 1 }, 'extra'], [{ ...correction, evidence: 'x' }, 'evidence']]) {
    const bad = await mcp.call('wiki_record_correction', args)
    assert.deepEqual([bad.isError, bad.data.code, bad.data.message.includes(word)], [true, 'INVALID_INPUT', true], word)
  }
})

test('지시를 교체하면 자동 전달 후보와 직접 검색에는 새 제약만 보이고 과거 조회는 따로 표시된다', async () => {
  const { env, root } = fixtureRepo()
  const server = createServer({ env, cwd: root })
  const targetId = 'rule/surface-css'
  const firstAt = '2025-05-01T02:00:00Z'
  const nextAt = '2025-05-01T02:01:00Z'
  const directive = { source: 'user', issuer: 'owner', authority: 'project', subject: 'styles', purpose: 'review', scope: 'round-b', constraint: 'parallelism', action: 'set' }
  const save = (saidAt, userMessage, title, note, change, quote = userMessage) => ask(server, 'wiki_record_correction', {
    ...correction, targetId, saidAt, userMessage, title, note, directive: { ...directive, ...change },
    evidence: { kind: 'said', quote },
  })
  const old = await save(firstAt, '검토 담당은 동시에 5명까지만 배정해', '병렬 검토 상한', '스타일 검토는 최대 다섯 명까지 맡긴다.')
  assert.equal(old.data.status, 'pending')
  const replace = { action: 'replace', previousId: old.data.id }
  const question = await save(nextAt, '세 명으로 바꿀까요?', '검토 질문', '검토 방법을 확인한다.', replace)
  assert.equal(question.data.code, 'EVIDENCE_REQUIRED')
  const current = await save(nextAt, '적어도 5명은 배정해. 다섯에서 멈추라는 뜻이겠냐?', '병렬 검토 하한', '스타일 검토 인원은 최소 다섯 명이다.', replace, '적어도 5명은 배정해')
  assert.equal(current.data.supersedes, old.data.id)
  for (const [name, args] of [
    ['wiki_get', { ids: [targetId] }], ['wiki_search', { query: '병렬 검토' }],
    ['wiki_for_files', { paths: [CSS] }], ['wiki_bootstrap', { files: [CSS] }], ['wiki_catalog', { area: 'css' }],
  ]) {
    const { text } = await ask(server, name, args)
    assert.ok(text.includes(current.data.id), name)
    assert.doesNotMatch(text, /병렬 검토 상한|최대 다섯 명/, name)
  }
  const ids = [old.data.id, current.data.id]
  assert.deepEqual((await ask(server, 'wiki_get', { ids })).data.notFound, [old.data.id])
  const historical = (await ask(server, 'wiki_search', { query: '병렬 검토', directiveAsOf: firstAt })).data
  assert.deepEqual(historical.results.map(row => row.id), [old.data.id])
  assert.match(historical.results[0].label, /과거 시점/)
  assert.equal(historical.directiveAsOf, firstAt)
  assert.equal('ontologyTimeline' in historical, false)
  const boundary = (await ask(server, 'wiki_get', { ids, directiveAsOf: nextAt })).data
  assert.deepEqual(boundary.notFound, [old.data.id])
  assert.equal(boundary.pages[0].provenance.directive.previousId, old.data.id)
  assert.match(boundary.pages[0].label, /과거 시점/)
  const closed = await save('2025-05-01T02:02:00Z', '인원수 제한은 철회해', '검토 제한 종료', '인원수 기준을 해제한다.', { action: 'withdraw', previousId: current.data.id })
  assert.equal(closed.data.status, 'withdrawn')
  assert.deepEqual((await ask(server, 'wiki_get', { ids: [targetId] })).data.pages[0].pending, [])
  assert.doesNotMatch((await ask(server, 'wiki_for_files', { paths: [CSS] })).text, /병렬 검토|검토 제한 종료/)
})

test('읽기 전용 bootstrap이 브리지 응답을 기다릴 때 다른 연결이 철회한 지시만 빠진다', async t => {
  const { env, root } = fixtureRepo()
  const writer = openDevWikiStore({ env })
  t.after(() => writer.close())
  const reader = createServer({ env: { ...env, EGDESK_DEV_WIKI_READONLY: 'on' }, cwd: root })
  const save = (userMessage, scope, previousId) => writer.recordCorrection({
    ...correction, fileGlobs: [CSS], userMessage, evidence: { kind: 'said', quote: userMessage },
    saidAt: previousId ? '2025-05-02T02:01:00Z' : '2025-05-02T02:00:00Z',
    directive: { source: 'user', issuer: 'owner', authority: 'project', subject: 'styles', purpose: 'review', scope,
      constraint: 'parallelism', action: previousId ? 'withdraw' : 'set', previousId },
  })
  const first = save('검토는 한 명만 맡아 줘', 'first')
  const other = save('여기는 두 명으로 진행해', 'other')
  const before = await ask(reader, 'wiki_bootstrap', { files: [CSS] })
  assert.ok(before.data.included.includes(first.id) && before.data.included.includes(other.id))
  // 실제 브리지에는 연결하지 않는다. 첫 요청을 받은 뒤 응답이 끊기기 직전에 철회를 기록한다.
  let closed
  t.mock.method(http, 'get', () => {
    closed ??= save('첫 번째 제한은 취소해', 'first', first.id)
    throw new Error('offline')
  })
  const after = await ask(reader, 'wiki_bootstrap', { files: [CSS], includeBridge: true })
  assert.equal(closed?.status, 'withdrawn')
  assert.equal(after.data.bridge.reachable, false)
  assert.ok(after.data.included.includes(other.id))
  assert.equal(after.text.includes(first.id), false)
})

test('재접속을 알리려고 지켜보는 목록에 서버가 부르는 플러그인 모듈이 빠짐없이 든다', () => {
  const seen = new Set()
  const walk = file => {
    if (seen.has(file) || path.relative(PLUGIN_ROOT, file).startsWith('..')) return
    seen.add(file)
    for (const [, name] of fs.readFileSync(file, 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*'(\.[^']+\.mjs)'/g)) walk(path.resolve(path.dirname(file), name))
  }
  walk(path.join(PLUGIN_ROOT, 'src', 'mcp-server.mjs'))
  assert.deepEqual([...seen].filter(file => !SERVER_MODULES.includes(file)).map(file => path.relative(PLUGIN_ROOT, file)), [])
})

test('서버 시작 후 설치본의 모듈 내용이 바뀌면 동기화와 시작 글에 재접속 안내가 남는다', async t => {
  const { env, root, dir, plugin } = installed({ extraEnv: { EGDESK_DEV_WIKI_READONLY: 'on' } })
  // 작업 저장소 밖에 둔 임시 설치본만 교체한다.
  const copy = path.join(dir, '설치본')
  fs.renameSync(plugin, copy)
  const start = () => mcpClient(t, { env, cwd: root, command: path.join(copy, 'bin', 'egdesk-dev-wiki') })
  const file = path.join(copy, 'src', 'ontology-context.mjs')
  const source = fs.readFileSync(file, 'utf8')
  const replace = marker => {
    const draft = `${file}.tmp`
    fs.writeFileSync(draft, `${source}\n// private-module-marker-${marker}\n`)
    fs.utimesSync(draft, 1_700_000_000, 1_700_000_000)
    fs.renameSync(draft, file)
  }
  replace('a')
  const old = start()
  await old.request('initialize', {})
  replace('b') // 첫 도구 호출 전, 크기와 수정 시각이 같은 새 파일
  for (const [name, limit] of [['wiki_sync', 12_000], ['wiki_bootstrap', 8000]]) {
    const { data, text } = await old.call(name)
    assert.ok(data.ok && text.length <= limit)
    assert.equal(data.serverCode.status, 'changed')
    assert.equal(data.serverCode.reconnectRequired, true)
    assert.match(data.serverCode.note, /재접속/)
    assert.deepEqual(Object.keys(data.serverCode).sort(), ['note', 'reconnectRequired', 'status'])
    assert.ok(!text.includes(dir) && !text.includes('private-module-marker'))
    assert.doesNotMatch(JSON.stringify(data.serverCode), /\.mjs|[a-f0-9]{32}/i)
    assert.equal((await old.call(name, { modulePath: file })).data.code, 'INVALID_INPUT')
  }
  assert.equal(await old.close(), 0)
  assert.equal(old.stderr, '')

  const fresh = start()
  await fresh.request('initialize', {})
  replace('b') // 내용이 같은 재설치와 관계없는 모듈 추가
  fs.writeFileSync(path.join(copy, 'src', 'unused.mjs'), 'throw new Error()')
  const same = (await fresh.call('wiki_bootstrap')).data.serverCode
  assert.equal(same.status, 'unchanged')
  assert.equal(same.reconnectRequired, undefined)
  if (process.platform !== 'win32') {
    const src = path.dirname(file)
    fs.renameSync(src, `${src}.saved`)
    fs.symlinkSync(`${src}.saved`, src, 'dir')
    assert.equal((await fresh.call('wiki_sync')).data.serverCode.status, 'unknown')
    fs.unlinkSync(src)
    fs.renameSync(`${src}.saved`, src)
  }
  fs.renameSync(file, `${file}.saved`)
  const missing = await fresh.call('wiki_sync')
  assert.ok(missing.data.ok && !missing.text.includes(dir))
  // 새 판에서 연 대화는 판을 되돌리면 옛 판에 없는 파일을 겪는다. 확인하지 못한 것이 아니라 바뀐 것이다.
  assert.deepEqual([missing.data.serverCode.status, missing.data.serverCode.reconnectRequired], ['changed', true])
  if (process.platform !== 'win32') {
    fs.symlinkSync(`${file}.saved`, file)
    assert.deepEqual((await fresh.call('wiki_bootstrap')).data.serverCode, { status: 'unknown', note: '서버 모듈 파일 변경 여부 확인 안 됨.' })
    fs.unlinkSync(file)
  }
  replace('c')
  assert.equal((await fresh.call('wiki_sync')).data.serverCode.reconnectRequired, true)
  assert.equal(await fresh.close(), 0)
  assert.equal(fresh.stderr, '')
})

test('wiki_sync: 바뀐 원문과 두 데이터베이스의 상태를 알려 준다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const first = (await mcp.call('wiki_sync')).data
  assert.deepEqual([first.pages.added, first.sources.stale, first.health.main, first.health.index], [SEEDS, [], 'ok', 'ok'])
  assert.deepEqual([first.ontology, first.codeMap, 'bridge' in first], [{ available: false }, { available: false }, false])
  const doc = path.join(root, 'ontology/index.md')
  fs.writeFileSync(doc, fs.readFileSync(doc, 'utf8').replace('## Boundary\n', '## Boundary\n\n바뀐 줄\n'))
  const second = (await mcp.call('wiki_sync')).data
  assert.deepEqual([second.pages.added, second.sources.stale], [0, [{ id: 'concept/ontology', path: 'ontology/index.md' }]])
  assert.ok((await mcp.call('wiki_sync', { force: true })).data.sources.read > 40)
})

test('wiki_sync: 원문이 사라지거나 바뀐 것이 아주 많아도 12,000자 안의 올바른 JSON이고, 뺀 수를 적는다', async () => {
  const { env, root } = fixtureRepo()
  const seed = loadCatalog()
  const catalog = { ...seed, pages: Array.from({ length: 300 }, (_, i) => ({ ...seed.pages[0], id: `ref/many-${i}`, pinned: false, links: [], sources: [i % 3 ? { path: `docs/없는-문서-${i}-${'긴이름'.repeat(8)}.md`, headings: ['가'], sha256: '' } : { ...seed.pages[0].sources[0], sha256: '0' }] })) }
  const { text, data } = await ask(createServer({ env, cwd: root, catalog }), 'wiki_sync', { force: true })
  assert.ok(text.length <= 12_000, `${text.length}자`)
  assert.deepEqual([data.ok, data.pages.added, data.sources.checked, data.sources.truncated, data.health.main], [true, 300, 300, true, 'ok'])
  assert.equal(data.sources.missing.length + data.sources.stale.length + data.sources.omitted, 300)
  assert.ok(data.sources.missing.length > 20 && data.sources.missing.every(item => item.id && item.path))
})

test('곁들이는 온톨로지와 메모가 아무리 커도 찾기와 시작 글은 한도를 지키고, 찾은 쪽이 먼저 남는다', async () => {
  const { env, root } = fixtureRepo()
  const profile = path.join(env.EGDESK_DATA_DIR, 'ontology', 'profiles', 'c'.repeat(64))
  skipMeasuring(env, 'c'.repeat(64))
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(profile, 'ontology.sqlite'))
  db.exec(`CREATE TABLE ontology_meta (id INTEGER PRIMARY KEY, envelope_json TEXT); INSERT INTO ontology_meta VALUES (1, '{}');
    CREATE TABLE ontology_concepts (id TEXT, type TEXT, layer TEXT, source_path TEXT, body TEXT, payload_json TEXT); CREATE TABLE ontology_edges (id TEXT, source TEXT, target TEXT, relation TEXT, payload_json TEXT);
    CREATE TABLE ontology_snapshots (snapshot_id TEXT, document_id TEXT, status TEXT, payload_json TEXT)`)
  const long = n => `카드.미니맵.동결.${n}.${'x'.repeat(900)}`
  for (let i = 0; i < 6; i += 1) {
    db.prepare("INSERT INTO ontology_concepts VALUES (?, 'product_concept', 'virtual', ?, '', ?)").run(long(i), `ontology/${'깊은/'.repeat(100)}${i}.md`, JSON.stringify({ label: `카드 미니맵 동결 ${i}`, summary: '카드 미니맵 동결 '.repeat(40) }))
    for (let j = 0; j < 6; j += 1) db.prepare("INSERT INTO ontology_edges VALUES (?, ?, ?, '가리킴', '{}')").run(`${i}-${j}`, long(i), long(j))
  }
  db.close()
  const map = new DatabaseSync(env.EGDESK_DEV_WIKI_CODE_MAP_DB)
  map.exec('CREATE TABLE notes (id TEXT, path TEXT, kind TEXT, text TEXT, stale INTEGER, replaced_by TEXT, updated_at INTEGER)')
  for (let i = 0; i < 6; i += 1) map.prepare("INSERT INTO notes VALUES (?, ?, 'note', ?, 0, NULL, 1)").run(String(i), `${'폴더/'.repeat(300)}${i}`, `카드 미니맵 동결 ${'메모 '.repeat(200)}`)
  map.close()
  const server = createServer({ env, cwd: root })
  for (const limit of [1, 8, 15]) {
    const { text, data } = await ask(server, 'wiki_search', { query: '카드 미니맵 동결', limit })
    assert.ok(text.length <= 10_000, `${text.length}자`)
    assert.deepEqual([data.results.length, data.omitted, data.trimmed.includes('codeMap')], [limit, undefined, true], '쪽보다 곁들이는 칸을 먼저 던다')
  }
  const { text, data } = await ask(server, 'wiki_bootstrap', { topic: '카드 미니맵 동결' })
  assert.ok(text.length <= 8000, `${text.length}자`)
  assert.equal(data.included.filter(id => id.startsWith('rule/')).length >= 5, true)
  assert.ok(data.included.includes('protocol/viewport-layers') || data.omitted.length)
  const paths = Array.from({ length: 20 }, (_, i) => `${'아주긴폴더/'.repeat(600)}${i}.mjs`)
  assert.ok((await ask(server, 'wiki_for_files', { paths })).text.length <= 8000)
})

test('온톨로지에서 기억 금지로 적힌 것은 어디에 어떻게 적혀 있든 개념도 연결도 보이지 않는다', async () => {
  const { env, root } = fixtureRepo()
  const { openOntologyStore } = await import(path.join(HELPER_DIR, 'egdesk-ontology-store.mjs'))
  const profile = path.join(env.EGDESK_DATA_DIR, 'ontology', 'profiles', 'b'.repeat(64))
  skipMeasuring(env, 'b'.repeat(64))
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  const dbPath = path.join(fs.realpathSync(profile), 'ontology.sqlite')
  const raw = fs.readFileSync(path.join(REPO_ROOT, APP_DIR, 'overlay/resources/ontology/graph.json'))
  const ontology = openOntologyStore({ dbPath })
  ontology.importGraph(JSON.parse(raw.toString('utf8')), { rawGraphJson: raw })
  ontology.close()
  const db = new DatabaseSync(dbPath)
  const server = createServer({ env, cwd: root })
  const counts = async () => (await ask(server, 'wiki_sync')).data.ontology
  const search = async query => ((await ask(server, 'wiki_search', { query, limit: 1 })).data.ontology ?? []).map(item => item.id)
  const plain = await counts()
  const query = '카드와 원본 참조'
  const expected = { tool: 'egdesk', action: 'desk_arrange', relation: 'binds',
    args: { openCards: [{ kind: 'ontology', subjectId: 'egdesk.card', relatedId: 'source.ref' }] } }
  assert.deepEqual((await ask(server, 'wiki_search', { query })).data.deskLink, expected)
  assert.deepEqual((await ask(server, 'wiki_bootstrap', { topic: query })).data.deskLink, expected)
  assert.equal((await ask(server, 'wiki_search', { query: '무관한검색어베타' })).data.deskLink, undefined)
  let position = 9000
  const add = (id, payload = {}, type = 'product_concept') => db.prepare('INSERT INTO ontology_concepts (id, type, layer, source_path, body, position, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, type, 'space', `ontology/${id}.md`, '쿼카바라 기록', (position += 1), JSON.stringify({ id, label: '쿼카바라', ...payload }))
  add('q.open')
  const secret = fakeSecrets().openai
  const hidden = {
    'q.status': { status: 'Forbidden' }, 'q.forbid': { forbid: true }, 'q.kind': { kind: 'prohibition' }, 'q.tomb': { status: 'tombstoned' }, 'q.tombstone': { type: 'tombstone' }, 'q.never': { memoryPolicy: 'never' }, 'q.nfkc': { memoryPolicy: '\uff4e\uff45\uff56\uff45\uff52' },
    'q.dnr': { doNotRemember: true }, 'q.deleted': { deleted: true }, 'q.prov': { provenance: { prohibited: true } }, 'q.prov2': { provenance: { kind: 'x', provenance: { forbidden: true } } }, 'q.scoped': { scope: { agentProfileId: 'a' } },
    'q.about': { about: 'q.status' }, 'q.about2': { subjectId: 'q.about' }, 'q.fact2': { type: 'fact' }, 'q.title': { label: `쿼카바라 ${secret}` }, 'q.summary': { summary: `쿼카바라 ${secret}` }, 'q.alias': { aliases: ['쿼카바라', secret] },
  }
  for (const [id, payload] of Object.entries(hidden)) add(id, payload)
  for (const type of ['fact', 'agent_note', 'place', 'tombstone']) add(`q.type.${type}`, {}, type)
  const listed = ['q.rule', 'q.rule2', 'q.grave', 'q.dnrlist', 'q.string', 'q.log', 'q.logitem', 'q.logprov']
  for (const id of listed) add(id)
  const envelope = JSON.parse(db.prepare('SELECT envelope_json FROM ontology_meta WHERE id = 1').get().envelope_json)
  const save = value => db.prepare('UPDATE ontology_meta SET envelope_json = ? WHERE id = 1').run(JSON.stringify(value))
  save({
    ...envelope, prohibitions: [{ id: 'r1', factId: 'q.rule' }], forbidRules: [{ conceptId: 'q.rule2' }], tombstones: [{ nodeId: 'q.grave' }], doNotRemember: [{ targetId: 'q.dnrlist' }, 'q.string'],
    membrainLog: [{ kind: 'forbid', targetId: 'q.log' }, { kind: 'memory_forbid', removed: [{ key: 'q.logitem' }] }, { kind: 'change', provenance: { prohibited: true }, changes: [{ before: { id: 'q.logprov' } }] }, { kind: 'change', added: [{ key: 'q.open' }] }],
  })
  assert.deepEqual(await search('쿼카바라'), ['q.open'])
  assert.deepEqual([(await counts()).concepts, (await counts()).edges], [plain.concepts + 1, plain.edges])
  const edge = db.prepare("INSERT INTO ontology_edges (id, source, target, relation, declared_by, position, payload_json) VALUES (?, 'q.open', 'egdesk.agenda', ?, ?, ?, ?)")
  const scoped = { scope: {agentProfileId:'other'} }
  const relations = [
    ['each-agent',scoped], ['each-owner',{ownerAgentId:'other'}], ['each-origin',{provenance:scoped}],
    ['each-mask',{redacted:true}], ['each-statement',{declaredBy:'q.scoped'}], ['each-sql',{},'q.scoped'], ['public-link',{}],
  ]
  for(const [id,attrs,declaredBy] of relations) edge.run(id,id,declaredBy||null,++position,JSON.stringify(attrs))
  const scopedQuery = await ask(server, 'wiki_search', { query:'쿼카바라',limit:1 })
  assert.deepEqual(scopedQuery.data.ontology.find(row=>row.id==='q.open').edges,['public-link -> egdesk.agenda'])
  const reverse = (await ask(server, 'wiki_search', { query:'보드와 쿼카바라', limit:1 })).data.ontology
  const incoming = reverse.find(item => item.id === 'egdesk.agenda').incomingEdges
  assert.deepEqual(incoming.filter(edge => edge.source === 'q.open'), [{ source: 'q.open', relation: 'public-link' }])
  assert.doesNotMatch(JSON.stringify(reverse), /each-|q\.scoped/)
  assert.equal((await counts()).edges,plain.edges+1)
  const { source, target } = db.prepare("SELECT source, target FROM ontology_edges WHERE source = 'egdesk.agenda' LIMIT 1").get()
  save({ ...envelope, prohibitions: [{ nodeId: target }] })
  const left = (await ask(server, 'wiki_search', { query: 'agenda' })).data.ontology.find(item => item.id === source)
  assert.ok(!left || left.edges.every(edge => !edge.endsWith(`-> ${target}`)), '금지된 것으로 가는 연결도 빠진다')
  save({ ...envelope, tombstones: [{ nodeId: 'source.ref' }] })
  const retired = (await ask(server, 'wiki_search', { query })).data
  assert.equal(retired.deskLink, undefined)
  db.exec('DROP TABLE ontology_meta')
  assert.deepEqual(await counts(), { available: false }, '금지 목록을 읽을 수 없으면 아무 개념도 주지 않는다')
  db.close()
})

test('링크로 이어 놓은 온톨로지와 코드 지도 파일은 읽지 않는다', { skip: process.platform === 'win32' }, async () => {
  const { env, root, dir } = fixtureRepo()
  const real = path.join(dir, '바깥.sqlite')
  const db = new DatabaseSync(real)
  db.exec("CREATE TABLE notes (id TEXT, path TEXT, kind TEXT, text TEXT, stale INTEGER, replaced_by TEXT, updated_at INTEGER); INSERT INTO notes VALUES ('1', '.', 'note', '메모', 0, NULL, 1)")
  db.close()
  const server = createServer({ env, cwd: root })
  const state = async () => (await ask(server, 'wiki_sync')).data.codeMap
  fs.copyFileSync(real, env.EGDESK_DEV_WIKI_CODE_MAP_DB)
  assert.deepEqual(await state(), { available: true, notes: 1 })
  fs.rmSync(env.EGDESK_DEV_WIKI_CODE_MAP_DB)
  fs.symlinkSync(real, env.EGDESK_DEV_WIKI_CODE_MAP_DB)
  assert.deepEqual(await state(), { available: false })
})

test('온톨로지와 코드 지도가 있으면 제품 개념과 파일 메모만 읽기 전용으로 함께 보인다', async t => {
  const { env, root } = fixtureRepo()
  const { openOntologyStore } = await import(path.join(HELPER_DIR, 'egdesk-ontology-store.mjs'))
  const profile = path.join(env.EGDESK_DATA_DIR, 'ontology', 'profiles', 'a'.repeat(64))
  skipMeasuring(env, 'a'.repeat(64))
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 })
  const dbPath = path.join(fs.realpathSync(profile), 'ontology.sqlite')
  const raw = fs.readFileSync(path.join(REPO_ROOT, APP_DIR, 'overlay/resources/ontology/graph.json'))
  const ontology = openOntologyStore({ dbPath })
  ontology.importGraph(JSON.parse(raw.toString('utf8')), { rawGraphJson: raw })
  ontology.close()
  const direct = new DatabaseSync(dbPath)
  const insert = direct.prepare('INSERT INTO ontology_concepts (id, type, layer, source_path, body, position, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
  insert.run('fact.private', 'fact', 'space', 'ontology/facts/private.md', 'agenda 사적인 기록 하나', 9001, JSON.stringify({ id: 'fact.private', scope: 'agent:someone' }))
  insert.run('fact.loose', 'fact', 'space', null, 'agenda 사적인 기록 둘', 9002, '{}')
  insert.run('fact.forbidden', 'product_concept', 'space', 'ontology/facts/forbidden.md', 'agenda 사적인 기록 셋', 9003, JSON.stringify({ doNotRemember: true }))
  direct.close()
  const before = fs.readFileSync(dbPath)

  const map = new DatabaseSync(env.EGDESK_DEV_WIKI_CODE_MAP_DB)
  map.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, path TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL, time_state TEXT NOT NULL, author TEXT NOT NULL, source TEXT, anchor_blob TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, replaced_by TEXT, stale INTEGER NOT NULL DEFAULT 0)")
  const note = map.prepare("INSERT INTO notes (id, path, text, kind, time_state, author, created_at, updated_at, replaced_by, stale) VALUES (?, ?, ?, ?, 'present', 'agent', 1, ?, ?, ?)")
  note.run('n1', CSS, '그림자 겹은 두 개까지', 'rule', 3, null, 0)
  note.run('n2', `${APP_DIR}/overlay`, '이 폴더는 화면 쪽이다', 'note', 2, null, 1)
  note.run('n3', CSS, '바뀐 옛 메모', 'note', 1, 'n1', 0)
  note.run('n4', CSS, `열쇠 ${fakeSecrets().openai}`, 'note', 4, null, 0)
  map.close()

  const mcp = mcpClient(t, { env, cwd: root })
  const found = await mcp.call('wiki_search', { query: 'agenda 그림자' })
  assert.ok(found.data.ontology.some(item => item.id === 'egdesk.agenda'))
  assert.ok(found.data.ontology.every(item => item.path.startsWith('ontology/')))
  assert.doesNotMatch(found.text, /사적인 기록/)
  assert.deepEqual(found.data.codeMap.map(item => item.text), ['그림자 겹은 두 개까지'])
  assert.equal('codeMap' in (await mcp.call('wiki_search', { query: '그림자', includeCodeMap: false })).data, false)
  const files = await mcp.call('wiki_for_files', { paths: [CSS] })
  assert.deepEqual(files.data.files[0].codeMap.map(item => [item.path, item.kind, item.stale]), [[CSS, 'rule', false], [`${APP_DIR}/overlay`, 'note', true]])
  assert.equal(files.text.includes(fakeSecrets().openai), false)
  assert.ok((await mcp.call('wiki_bootstrap', { topic: 'agenda' })).data.ontology.some(item => item.id === 'egdesk.agenda'))
  for (const [term, id] of [['카드', 'egdesk.card'], ['카드는'.normalize('NFD'), 'egdesk.card'], ['Card', 'egdesk.card'],
    ['책상', 'egdesk.desk'], ['보드', 'egdesk.agenda'], ['온톨로지', 'egdesk.ontology.index'], ['원본 참조', 'source.ref']]) {
    for (const [name, args] of [['wiki_search', { query: term }], ['wiki_bootstrap', { topic: term }]]) {
      const response = await mcp.call(name, args)
      assert.equal(response.data.ontology?.[0]?.id, id, name + ' ' + term)
      assert.ok(response.text.length <= (name === 'wiki_search' ? 12000 : 8000))
    }
  }
  const pair = (await mcp.call('wiki_search', { query: '카드와 원본 참조는 어떻게 이어져?' })).data.ontology
  assert.equal(pair.find(row => row.id === 'egdesk.card').edges[0], 'binds -> source.ref')
  assert.deepEqual(pair.find(row => row.id === 'source.ref').incomingEdges[0], { source: 'egdesk.card', relation: 'binds' })
  assert.equal((await mcp.call('wiki_search', { query: '신용카드' })).data.ontology.some(row => row.id === 'egdesk.card'), false)
  const sync = (await mcp.call('wiki_sync')).data
  assert.equal(sync.ontology.available, true)
  assert.ok(sync.ontology.concepts > 50 && sync.ontology.edges > 50)
  assert.deepEqual(sync.codeMap, { available: true, notes: 2 })
  assert.ok(fs.readFileSync(dbPath).equals(before), '남의 데이터베이스는 한 바이트도 바꾸지 않는다')
  assert.deepEqual(fs.readdirSync(profile).filter(name => /-(wal|shm)$/.test(name)), [])
})

test('읽기 전용 모드에는 쓰기 도구가 없고, 디스크에 아무것도 만들지 않는다', async t => {
  const { env, root } = fixtureRepo({ extraEnv: { EGDESK_DEV_WIKI_READONLY: 'on' } })
  const mcp = mcpClient(t, { env, cwd: root })
  assert.deepEqual((await mcp.request('tools/list')).result.tools.map(tool => tool.name), TOOLS.filter(name => !WRITERS.includes(name)))
  for (const input of [correction, {}, { 모르는칸: 1 }]) {
    const refused = await mcp.call('wiki_record_correction', input)
    assert.deepEqual([refused.isError, refused.data.code], [true, 'READ_ONLY'], '입력이 틀렸어도 쓸 수 없다는 것부터 알린다')
  }
  assert.ok((await mcp.call('wiki_bootstrap')).data.included.length >= 5)
  assert.equal((await mcp.call('wiki_sync')).data.readOnly, true)
  await mcp.close()
  assert.equal(fs.existsSync(env.EGDESK_DATA_DIR), false)
})

test('어느 작업 폴더인지: cwd 인자, 환경변수, 실행 폴더 차례이고, 플러그인 폴더에서 뜨면 cwd를 꼭 받는다', async t => {
  const { env, root, dir, addWorktree } = fixtureRepo()
  const tree = addWorktree('작업 나무')
  const required = async client => (await client.request('tools/list')).result.tools.map(tool => (tool.inputSchema.required ?? []).includes('cwd'))
  const fromPlugin = mcpClient(t, { env, cwd: PLUGIN_ROOT })
  assert.ok((await required(fromPlugin)).every(Boolean))
  const missing = await fromPlugin.call('wiki_catalog')
  assert.deepEqual([missing.isError, missing.data.code, missing.data.message.includes('cwd')], [true, 'CWD_REQUIRED', true])
  assert.equal((await fromPlugin.call('wiki_catalog', { cwd: tree })).data.total, SEEDS)

  assert.ok((await required(mcpClient(t, { env: { ...env, EGDESK_DEV_WIKI_ROOT: root }, cwd: PLUGIN_ROOT }))).every(value => !value))
  assert.ok((await required(mcpClient(t, { env: { ...env, CLAUDE_PROJECT_DIR: root }, cwd: dir }))).every(value => !value))
  // 지정한 폴더가 없으면 서버가 뜬 저장소로 넘어가지 않고, 상대 경로도 풀지 않는다. 절대 경로로 받은 폴더는 그대로 쓴다.
  for (const EGDESK_DEV_WIKI_ROOT of ['does-not-exist', '   ', path.join(root, 'none')]) {
    const broken = mcpClient(t, { env: { ...env, EGDESK_DEV_WIKI_ROOT, CLAUDE_PROJECT_DIR: root }, cwd: root })
    assert.ok((await required(broken)).every(Boolean))
    for (const args of [{}, { cwd: '.' }, { cwd: 'docs' }]) {
      const refused = await broken.call('wiki_catalog', args)
      assert.deepEqual([refused.isError, refused.data.code], [true, 'CWD_REQUIRED'], JSON.stringify(args))
      assert.match(refused.data.message, /EGDESK_DEV_WIKI_ROOT[\s\S]*절대 경로/)
      assert.equal(refused.text.includes(dir), false)
    }
    assert.equal((await broken.call('wiki_catalog', { cwd: tree })).data.total, SEEDS)
  }
  assert.ok((await required(mcpClient(t, { env: { ...env, EGDESK_DEV_WIKI_ROOT: '' }, cwd: root }))).every(value => !value))
  const relative = mcpClient(t, { env: { ...env, EGDESK_DEV_WIKI_ROOT: path.basename(tree) }, cwd: dir })
  assert.ok((await required(relative)).every(value => !value))
  assert.equal((await relative.call('wiki_catalog')).data.total, SEEDS)

  const outside = mcpClient(t, { env, cwd: dir })
  assert.ok((await required(outside)).every(Boolean))
  const other = await outside.call('wiki_bootstrap', { cwd: dir })
  assert.deepEqual([other.isError, other.data.code], [true, 'NOT_EGDESK_REPO'])
  assert.equal(other.text.includes(dir), false, '오류 글에 폴더 경로를 싣지 않는다')
  assert.equal(fs.existsSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki')), true)
})

test('작업 폴더를 모르는 채 뜬 서버는 상대 경로나 글자가 아닌 cwd를 풀지 않고, 아는 서버는 상대 경로도 받는다', async t => {
  const { env, root, dir } = fixtureRepo()
  // 플러그인 폴더에서 ../..은 이 플러그인을 담은 저장소라, 풀면 사용자가 고르지 않은 저장소를 읽게 된다.
  for (const cwd of [PLUGIN_ROOT, path.join(PLUGIN_ROOT, 'src'), dir]) {
    const lost = mcpClient(t, { env, cwd })
    for (const value of ['.', '..', '../..', './', 'src', path.basename(root), '', ' ', '~', 3, null, [root], { path: root }]) {
      const refused = await lost.call('wiki_catalog', { cwd: value })
      assert.deepEqual([refused.isError, refused.data.code], [true, 'CWD_REQUIRED'], JSON.stringify(value))
      assert.match(refused.data.message, /^cwd에 [\s\S]*절대 경로/, '폴더 지정이 틀린 것은 아니므로 그 까닭은 붙이지 않는다')
      assert.equal(refused.text.includes(dir), false)
    }
    assert.equal(fs.existsSync(env.EGDESK_DATA_DIR), false, '거절한 호출은 위키를 열지 않는다')
  }
  assert.equal((await mcpClient(t, { env, cwd: PLUGIN_ROOT }).call('wiki_catalog', { cwd: root })).data.total, SEEDS)
  const known = mcpClient(t, { env, cwd: root })
  for (const cwd of ['.', 'docs']) assert.equal((await known.call('wiki_catalog', { cwd })).data.total, SEEDS, cwd)
})

test('깨진 줄, 4 MiB를 넘는 줄, 묶음, 모르는 메서드와 도구에도 규격대로 답하고 계속 돈다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const loose = async (text, code) => {
    const reply = mcp.wait(null)
    mcp.write(text)
    assert.equal((await reply).error.code, code)
  }
  await loose('{깨짐\n', -32700)
  await loose(Buffer.from([0x22, 0xff, 0xfe, 0x22, 0x0a]), -32700)
  await loose(`{"jsonrpc":"2.0","id":7,"method":"ping","params":{"x":"${'a'.repeat(4 * 1024 * 1024)}"}}\n`, -32600)
  await loose('[]\n', -32600)
  await loose('42\n', -32600)
  await loose(`${JSON.stringify(Array(65).fill({ jsonrpc: '2.0', id: 1, method: 'ping' }))}\n`, -32600)
  assert.equal((await mcp.request('없는/메서드')).error.code, -32601)
  assert.equal((await mcp.request('tools/call', { name: 'wiki_없음' })).error.code, -32602)
  assert.equal((await mcp.request('tools/call', [1])).error.code, -32602)
  const batch = mcp.wait('batch')
  mcp.write(`${JSON.stringify([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/x' }, { jsonrpc: '2.0', id: 'b', method: 'nope' }])}\n`)
  assert.deepEqual((await batch).map(item => [item.id, item.error?.code]), [['a', undefined], ['b', -32601]])
  const split = mcp.wait('조각')
  const bytes = Buffer.from(`\r\n${JSON.stringify({ jsonrpc: '2.0', id: '조각', method: 'ping' })}\r\n`)
  for (const byte of bytes) mcp.write(Buffer.from([byte]))
  assert.deepEqual((await split).result, {}, '한 바이트씩 와도 한글이 깨지지 않는다')
  assert.equal(await mcp.close(), 0)
  assert.equal(mcp.stderr, '')
})

test('데이터베이스를 열 수 없으면 서버는 살아 있고 도구만 알기 쉬운 오류를 준다', async t => {
  const { env, root } = fixtureRepo()
  fs.mkdirSync(path.join(env.EGDESK_DATA_DIR, 'agent-wiki'), { recursive: true, mode: 0o700 })
  const file = path.join(env.EGDESK_DATA_DIR, 'agent-wiki', 'egdesk-dev-wiki.sqlite')
  fs.writeFileSync(file, '데이터베이스가 아님'.repeat(200), { mode: 0o600 })
  const before = fs.readFileSync(file)
  const mcp = mcpClient(t, { env, cwd: root })
  const broken = await mcp.call('wiki_catalog')
  assert.deepEqual([broken.isError, broken.data.code], [true, 'WIKI_CORRUPT'])
  assert.equal(broken.text.includes(env.EGDESK_DATA_DIR), false)
  assert.ok(fs.readFileSync(file).equals(before))
  assert.deepEqual((await mcp.request('ping')).result, {})
})

// ---- 래퍼와 명령줄 ----

test('래퍼는 정해 준 Node, 저장소의 고정 Node, PATH의 Node 차례로 고르고, 없으면 까닭을 말한다', () => {
  const dir = tempDir('래퍼 시험')
  const node = (file, name) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `#!/bin/sh\necho "${name} $2"\n`, { mode: 0o755 }); return file }
  const bin = path.join(dir, 'main 저장소', 'plugins', 'egdesk-dev-wiki', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.copyFileSync(WRAPPER, path.join(bin, 'egdesk-dev-wiki'))
  const env = { HOME: dir, PATH: '/usr/bin:/bin' }
  const run = (extra = {}, args = ['doctor'], command = path.join(bin, 'egdesk-dev-wiki')) => spawnSync(command, args, { cwd: dir, env: { ...env, ...extra }, encoding: 'utf8' })
  const none = run()
  assert.equal(none.status, 127)
  assert.match(none.stderr, /EGDESK_NODE/)
  assert.equal(none.stdout, '')
  assert.deepEqual([run({}, ['hook', 'Stop']).status, run({}, ['hook', 'Stop']).stdout], [0, ''], '훅은 Node가 없어도 막지 않는다')
  const onPath = path.dirname(node(path.join(dir, 'path-bin', 'node'), 'path'))
  assert.match(run({ PATH: `${onPath}:${env.PATH}` }).stdout, /^path .*egdesk-dev-wiki\.mjs/)
  node(path.join(dir, 'main 저장소', APP_DIR, '.tmp/node-runtime/node-v24.22.1-x/bin/node'), 'pinned')
  node(path.join(dir, 'main 저장소', APP_DIR, '.tmp/node-runtime/node-v99.0.0-x/bin/node'), 'other')
  assert.match(run({ PATH: `${onPath}:${env.PATH}` }).stdout, /^pinned /)
  const chosen = node(path.join(dir, '고른 node'), 'chosen')
  assert.match(run({ EGDESK_NODE: chosen }).stdout, /^chosen /)
  assert.match(run({ EGDESK_NODE: path.join(dir, '없음') }).stdout, /^pinned /)
  fs.symlinkSync(path.join(bin, 'egdesk-dev-wiki'), path.join(dir, 'link'))
  assert.match(run({}, ['doctor'], path.join(dir, 'link')).stdout, /^pinned /, '심볼릭 링크로 불러도 자기 자리를 찾는다')
})

test('래퍼는 doctor가 적어 둔 Node를 절대 경로이고 링크를 거치지 않는 자리에서만 읽는다', { skip: process.platform === 'win32' }, () => {
  const dir = tempDir()
  const bin = path.join(dir, '설치본', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.copyFileSync(WRAPPER, path.join(bin, 'egdesk-dev-wiki'))
  const noted = path.join(dir, 'noted-node')
  fs.writeFileSync(noted, '#!/bin/sh\necho noted\n', { mode: 0o755 })
  const data = path.join(dir, 'data')
  const wiki = path.join(data, 'agent-wiki')
  const note = path.join(wiki, 'egdesk-dev-wiki.node')
  const reset = () => { fs.rmSync(data, { recursive: true, force: true }); fs.mkdirSync(wiki, { recursive: true }); fs.writeFileSync(note, `${noted}\n`) }
  const run = (dataDir = data) => { const { status, stdout } = spawnSync(path.join(bin, 'egdesk-dev-wiki'), ['doctor'], { cwd: dir, env: { HOME: dir, PATH: '/usr/bin:/bin', EGDESK_DATA_DIR: dataDir }, encoding: 'utf8' }); return stdout.trim() || status }
  reset()
  assert.equal(run(), 'noted')
  assert.equal(run('data'), 127, '상대 경로')
  fs.writeFileSync(note, 'noted-node\n')
  assert.equal(run(), 127, '적힌 것이 상대 경로')
  for (const [name, target] of [['파일', note], ['위키 폴더', wiki], ['데이터 폴더', data]]) {
    reset()
    const moved = path.join(dir, `옮긴 ${name}`)
    fs.renameSync(target, moved)
    fs.symlinkSync(moved, target)
    assert.equal(run(), 127, `${name}가 링크`)
    fs.unlinkSync(target)
  }
})

test('worktree의 래퍼는 본 저장소의 고정 Node를 찾는다', () => {
  const { env, root, addWorktree } = fixtureRepo()
  const pinned = path.join(root, APP_DIR, '.tmp/node-runtime/node-v24.22.1-x/bin/node')
  fs.mkdirSync(path.dirname(pinned), { recursive: true })
  fs.writeFileSync(pinned, '#!/bin/sh\necho pinned\n', { mode: 0o755 })
  const tree = addWorktree('작업 나무')
  const bin = path.join(tree, 'plugins/egdesk-dev-wiki/bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.copyFileSync(WRAPPER, path.join(bin, 'egdesk-dev-wiki'))
  const { EGDESK_NODE, ...rest } = env
  assert.equal(execFileSync(path.join(bin, 'egdesk-dev-wiki'), ['doctor'], { cwd: env.HOME, env: { ...rest, PATH: '/usr/bin:/bin', GIT_DIR: '/없는/자리' }, encoding: 'utf8' }), 'pinned\n')
})

test('명령줄: index, search, files가 사람이 읽는 글로 답한다', () => {
  const { env, root } = fixtureRepo()
  const run = (...args) => execFileSync(WRAPPER, args, { cwd: root, env, encoding: 'utf8' })
  assert.match(run('index'), new RegExp(`${SEEDS}쪽`))
  assert.match(run('search', 'CSS 동결'), /rule\/surface-css/)
  assert.match(run('files', CSS), /L1\.\.L17856/)
  const bad = spawnSync(WRAPPER, ['없는명령'], { cwd: root, env, encoding: 'utf8' })
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /mcp/)
  const outside = spawnSync(WRAPPER, ['index'], { cwd: env.HOME, env, encoding: 'utf8' })
  assert.equal(outside.status, 1)
  assert.match(outside.stderr, /EG-Desk 개발 저장소/)
  assert.ok(isolatedEnv().EGDESK_DATA_DIR)
})
