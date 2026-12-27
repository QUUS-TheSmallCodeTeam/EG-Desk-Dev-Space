#!/usr/bin/env node
// 명령줄 입구. 모듈은 명령을 돌릴 때 불러온다. Node가 오래돼 불러오지 못해도 훅은 조용히 끝나야 하기 때문이다.
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `쓰는 법: egdesk-dev-wiki <명령>
  mcp                      표준 입출력 MCP 서버
  desk                     책상을 다루는 이 저장소의 egdesk MCP 서버를 같은 Node로 띄운다
  index [--force|--stamp]  씨앗을 반영하고 바뀐 원문을 살핀다. --stamp는 요지를 고친 뒤 원문 지문을 새로 적는다
  search <찾을 말>         쪽 찾기
  files <경로...>          파일에 걸린 규칙과 짝 시험
  corrections              열려 있는 대기 정정
  resolve <id> applied|rejected   대기 정정을 닫는다 (원문에 반영함, 받아들이지 않음)
  decision-session on|off|status  이 작업 폴더의 현재 Codex 대화에서만 직접 질문의 Gemini 판정을 설정하거나 확인한다
  decision-session recover [--apply <확인값>]  현재 진행 중인 대화에서 누락된 마감과 Standard 지시를 대조하거나 복구한다
  decision-session trace [--sequence]  이 대화의 질문별 준비, 위키 수신, 제목 인용, 첫 요청과 반환을 내용 없이 확인한다
  decision-session reader [--sequence] <절대경로.html>  현재 대화의 시각과 공개 구성을 담은 개인용 사본을 새로 만든다
  doctor [--days 14] [--json]     Node, 데이터베이스, 원문, 결정 모델에 쓴 값, 앞 답이 어긋난 까닭. 설치된 플러그인이 쓸 Node도 적어 둔다
  t3-mcp-config [--readonly] [--with-desk] [--with-ontology]   T3 Code의 t3_mcp_server_update에 넣을 JSON. --with-desk면 egdesk까지 두 벌
  codex-config [--json] [--with-ontology]    Codex 설정과 훅. --json이면 훅 정의만 출력
  antigravity-config [--json] [--with-ontology]     Antigravity의 .agents/hooks.json에 넣을 JSON
  hook <시점>              Claude Code와 Codex 훅 (표준 입력으로 JSON을 받는다)
  hook-agy <시점>          Antigravity 훅 (표준 입력으로 JSON을 받는다)`

async function openHere({ force = false } = {}) {
  const [{ openDevWikiStore }, { indexRepo }, { findRepo }] = await Promise.all([import('../src/store.mjs'), import('../src/indexer.mjs'), import('../src/readers.mjs')])
  const repo = findRepo(process.env.EGDESK_DEV_WIKI_ROOT || process.cwd())
  if (!repo?.known) throw new Error('여기는 EG-Desk 개발 저장소가 아니에요. 저장소나 worktree 안에서 불러 주세요')
  const store = openDevWikiStore({ readOnly: process.env.EGDESK_DEV_WIKI_READONLY === 'on' })
  try { return { store, repo, index: indexRepo(store, repo.root, { force }) } } catch (error) { store.close(); throw error }
}

/** 플러그인이 저장소 밖(엔진의 캐시)에 설치되면 고정 Node를 찾을 길이 없다. 방금 위키를 제대로 연 이 Node의 자리를 래퍼가 읽을 수 있게 남긴다. */
function rememberNode(dir) {
  const file = path.join(dir, 'egdesk-dev-wiki.node')
  if (existsSync(file) && readFileSync(file, 'utf8') === `${process.execPath}\n`) return
  const draft = `${file}.${process.pid}`
  writeFileSync(draft, `${process.execPath}\n`, { mode: 0o600, flag: 'wx' })
  renameSync(draft, file)
}

/** 설정에 적을 래퍼 자리. worktree는 지워질 수 있으므로 본 저장소에 같은 파일이 있으면 그것을 쓴다. */
async function lastingWrapper() {
  const { findRepo, mainCheckoutForHooks } = await import('../src/readers.mjs')
  const here = fileURLToPath(new URL('egdesk-dev-wiki', import.meta.url))
  const repo = findRepo(path.dirname(here))
  const project = repo?.known && mainCheckoutForHooks(repo.root)
  const main = project && path.join(project, path.relative(repo.root, here))
  if (main && lstatSync(main, { throwIfNoEntry: false })?.isFile() && realpathSync(main) === main) return main
  if (main) process.stderr.write('egdesk-dev-wiki: 본 저장소에 아직 이 플러그인이 없어 지금 worktree의 경로를 적었어요. worktree를 지우면 설정도 다시 내야 해요\n')
  return here
}

const print = text => process.stdout.write(`${text}\n`)

async function readInput(limit = 16 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) if ((size += chunk.length) <= limit) chunks.push(chunk)
  return size <= limit ? Buffer.concat(chunks).toString('utf8') : ''
}

// 훅은 어떤 경우에도 작업을 막지 않는다. 모듈을 불러오지 못해도 조용히 끝낸다.
async function writeHook(handler, event) {
  try {
    const input = await readInput()
    const hooks = await import('../src/hooks.mjs')
    process.stdout.write(await hooks[handler](event, input))
  } catch { /* 조용히 끝낸다 */ }
}

function ontologyBinding(args) {
  if (!args.includes('--with-ontology')) return {}
  const {EGDESK_DEV_WIKI_ONTOLOGY_DIR:dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:profile}=process.env
  if (!dir || !path.isAbsolute(dir) || path.resolve(dir)!==dir || !/^[\p{L}\p{M}\p{N}_.() /-]+$/u.test(dir) ||
      !/^[a-f0-9]{64}$/.test(profile??'') || process.platform==='win32')
    throw new Error('개발 온톨로지 폴더의 절대 경로와 64자리 프로필 ID를 확인해 주세요.')
  return {EGDESK_DEV_WIKI_ONTOLOGY_DIR:dir,EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:profile}
}

async function configuredHooks(provider,wrapper,binding) {
  const hooks = await readFile(new URL('../hooks/'+provider+'-hooks.json', import.meta.url), 'utf8')
  // 유닉스에서는 sh가 큰따옴표 안에서도 해석하는 글자를 먼저 보호한다.
  const quoted = process.platform === 'win32' ? wrapper : wrapper.replace(/["\\$`]/g, '\\$&')
  const output = hooks.trim().replaceAll('${CLAUDE_PLUGIN_ROOT}/bin/egdesk-dev-wiki', () => JSON.stringify(quoted).slice(1, -1))
  if (!binding.EGDESK_DEV_WIKI_ONTOLOGY_DIR) return output
  const config=JSON.parse(output)
  const prefix='/usr/bin/env EGDESK_DEV_WIKI_ONTOLOGY_DIR="'+binding.EGDESK_DEV_WIKI_ONTOLOGY_DIR+
    '" EGDESK_DEV_WIKI_ONTOLOGY_PROFILE='+binding.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE+' '
  const events = provider==='codex' ? config.hooks : config['egdesk-dev-wiki']
  for (const groups of Object.values(events)) for (const group of groups)
    for (const item of group.hooks??[group]) item.command=prefix+item.command
  return JSON.stringify(config,null,2)
}

function currentCodexSession() {
  const { CODEX_THREAD_ID: thread, CODEX_SESSION_ID: session } = process.env
  if (thread !== undefined && session !== undefined && thread !== session) return null
  return thread ?? session
}

async function promptStatus(store, id) {
  const { codexPromptMode } = await import('../src/selector-decision.mjs')
  const source = codexPromptMode(process.env, store, id)
  return { optedIn: store.codexPromptOptIn(id), enabled: source !== 'off', source }
}

const COMMANDS = {
  async mcp() { await (await import('../src/mcp-server.mjs')).serve() },

  async 'decision-session'(args) {
    const [{ openDevWikiStore, openPromptTraceStore, validHookSession }, { rootKeyOf }, { findRepo }] = await Promise.all([
      import('../src/store.mjs'), import('../src/indexer.mjs'), import('../src/readers.mjs'),
    ])
    const id = currentCodexSession()
    const repo = findRepo(process.cwd())
    const includeSequence = ['trace', 'reader'].includes(args[0]) && args[1] === '--sequence'
    if (includeSequence) args = [args[0], ...args.slice(2)]
    const [action, file] = args
    if (action === 'recover') {
      if (args.length !== 1 && !(args.length === 3 && file === '--apply' && /^[a-f0-9]{64}$/.test(args[2])))
        throw new Error('decision-session recover [--apply <확인값>]')
    } else if (action === 'reader') {
      if (args.length !== 2 || !path.isAbsolute(file) || !file.endsWith('.html'))
        throw new Error('decision-session reader <절대경로.html>')
    } else if (args.length !== 1 || !['on', 'off', 'status', 'trace'].includes(action)) {
      throw new Error('decision-session on|off|status|trace|reader|recover')
    }
    if (!repo?.known || !validHookSession(id))
      throw new Error('EG-Desk 작업 폴더의 현재 Codex 대화를 확인할 수 없어요.')
    if (process.env.EGDESK_DEV_WIKI_READONLY === 'on') throw new Error('읽기 전용에서는 대화 설정을 열지 않아요.')
    const inspect = action === 'trace' || action === 'reader' || (action === 'recover' && args.length === 1)
    let store
    try { store = inspect ? openPromptTraceStore() : openDevWikiStore() }
    catch (error) {
      if (!inspect) throw error
      if (action === 'recover') return print(JSON.stringify({status:'unavailable'}))
      if (action === 'trace') return print(JSON.stringify({status:'unavailable',entries:[]}))
      throw new Error('이 대화에서 읽을 수 있는 기존 위키 기록이 없어요.')
    }
    try {
      store.rootKey = rootKeyOf(repo.root)
      const helper = new URL('../../../apps/firefox-ui-demo/helper/egdesk-ontology-prompt-trace.mjs',import.meta.url)
      if (action === 'recover') {
        const result = existsSync(helper) ? (await import(helper)).recoverCurrentConditions({
          env:process.env,root:repo.root,store,proof:args[2],
        }) : {status:'unavailable'}
        return print(JSON.stringify(result))
      }
      if (inspect) {
        let validate
        const trace = existsSync(helper) ? (await import(helper)).currentPromptTrace({
          env:process.env, root:repo.root, store, includeSequence, onValidate: fn => { validate = fn },
        }) : {status:'unavailable',entries:[]}
        // An immutable reader opened before a WAL appeared can retain the old consent.
        // Check the index at the active path again immediately before returning data.
        const stillCurrent = () => {
          let current
          try {
            if (!validate) return false
            current = openPromptTraceStore()
            current.rootKey = rootKeyOf(repo.root)
            return validate(current)
          } catch { return false }
          finally { current?.close() }
        }
        if (action === 'reader') {
          if (trace.status !== 'available') throw new Error('현재 대화의 동의, 질문 기록과 고정된 개발 위키를 확인해 주세요.')
          const { renderWikiConversationSnapshot } = await import('../../../apps/firefox-ui-demo/scripts/egdesk-ontology-reader-export.mjs')
          const env = { ...process.env, EGDESK_DEV_WIKI_READER_ROOT: repo.root }
          const html = renderWikiConversationSnapshot({ env, dataDir: env.EGDESK_DATA_DIR, trace })
          // Loading the renderer and assembling the graph can span a revocation.
          if (!stillCurrent()) throw new Error('저장 전에 동의 상태나 대화 기록이 바뀌었어요. 다시 확인해 주세요.')
          try { writeFileSync(file, html, { encoding:'utf8', flag:'wx', mode:0o600 }) }
          catch { throw new Error('개인용 사본을 만들 수 없어요. 쓰기 가능한 폴더의 새 파일을 지정하세요.') }
          print(JSON.stringify({ status:'saved', count:trace.entries.length }))
        } else print(JSON.stringify(stillCurrent() ? trace : { status:'unavailable', entries:[] }))
        return
      }
      if (action === 'on' || action === 'off') store.setCodexPromptOptIn(id, action === 'on')
      print(JSON.stringify(await promptStatus(store, id)))
    } finally { store.close() }
  },

  async desk() {
    const server = new URL('../../../apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs', import.meta.url)
    if (!existsSync(server)) throw new Error('egdesk MCP를 찾지 못했어요. EG-Desk 저장소 안의 플러그인으로 불러 주세요')
    const { runEgdeskStdioMcp } = await import(server)
    runEgdeskStdioMcp()
  },

  hook: ([event]) => writeHook('runHook', event),
  'hook-agy': ([event]) => writeHook('runAntigravityHook', event),

  async index(args) {
    if (args.includes('--stamp')) {
      const [{ CATALOG_PATH, stampCatalog }, { findRepo }] = await Promise.all([import('../src/indexer.mjs'), import('../src/readers.mjs')])
      const repo = findRepo(process.cwd())
      if (!repo?.known) throw new Error('여기는 EG-Desk 개발 저장소가 아니에요')
      const { stamped, missing } = stampCatalog(CATALOG_PATH, repo.root)
      if (missing.length) throw new Error(`원문이나 절을 찾지 못해 적지 않았어요: ${missing.join(', ')}`)
      print(`원문 지문 ${stamped}곳을 새로 적었어요. 요지를 고쳤으면 씨앗 목록의 version도 올려 주세요`)
    }
    const { store, index: { pages, sources } } = await openHere({ force: args.includes('--force') })
    try {
      print(`위키 ${store.listPages().length}쪽 (새로 ${pages.added}, 고침 ${pages.updated}, 그대로 ${pages.kept}, 건너뜀 ${pages.skipped}, 내림 ${pages.retired})`)
      print(`원문 ${sources.checked}곳 가운데 ${sources.read}곳을 읽음, 바뀐 원문 ${sources.stale.length}, 없는 원문 ${sources.missing.length}`)
      for (const [label, items] of [['바뀜', sources.stale], ['없음', sources.missing]]) for (const item of items) print(`  ${label}: ${item.id} <- ${item.path}`)
    } finally { store.close() }
  },

  async search(args) {
    const [{ selectPages }, { labelOf }] = await Promise.all([import('../src/selector.mjs'), import('../src/formatter.mjs')])
    const { store } = await openHere()
    try {
      const { pages } = await selectPages({ pages: store.listPages(), query: args.join(' '), limit: 8, explicit: true, searchText: terms => store.searchText(terms) })
      print(pages.map(page => `[${labelOf(page)}] ${page.id}\n  ${page.title}: ${page.summary}`).join('\n') || '맞는 쪽이 없어요')
    } finally { store.close() }
  },

  async files(args) {
    const [{ matchFiles }, { renderContext }, { locateFile }] = await Promise.all([import('../src/selector.mjs'), import('../src/formatter.mjs'), import('../src/readers.mjs')])
    const { store } = await openHere()
    try {
      const pages = matchFiles(store.listPages(), args.map(file => locateFile(file, process.cwd()))).flatMap(match => match.pages)
      print(renderContext(pages, { max: 12_000 }).text || '걸린 규칙이 없어요')
    } finally { store.close() }
  },

  async corrections() {
    const { store } = await openHere()
    try {
      const pending = store.listPages().filter(page => page.correctionState === 'pending')
      print(pending.map(page => `${page.id} -> ${page.corrects}\n  ${page.title}: ${page.summary}`).join('\n') || '열려 있는 대기 정정이 없어요')
    } finally { store.close() }
  },

  async resolve([id, outcome]) {
    if (!id || !outcome) throw new Error('쓰는 법: resolve <id> applied|rejected')
    const { store } = await openHere()
    try {
      const done = store.resolveCorrection(id, outcome)
      print(`${done.id}을(를) 닫았어요 (${done.outcome}). ${done.corrects}에는 이제 붙지 않아요`)
    } finally { store.close() }
  },

  async doctor(args) {
    const days = args.includes('--days') ? Number(args[args.indexOf('--days') + 1]) : 14
    if (!Number.isInteger(days) || days < 1 || days > 180) throw new Error('--days는 1에서 180까지의 정수여야 해요')
    const [{ DatabaseSync }, { storagePaths }, { capabilityDeliveryScope, readCodeMap, readOntology }, { decisionSummary }] = await Promise.all([import('node:sqlite'), import('../src/schema.mjs'), import('../src/readers.mjs'), import('../src/selector-decision.mjs')])
    const memory = new DatabaseSync(':memory:')
    const { version } = memory.prepare('SELECT sqlite_version() AS version').get()
    memory.close()
    const home = process.env.HOME || process.env.USERPROFILE
    const short = file => (home && file.startsWith(home) ? `~${file.slice(home.length)}` : file)
    const say = args.includes('--json') ? () => {} : print
    say(`Node ${process.version}${process.version === 'v24.22.1' ? ' (고정 판)' : ' (고정 판 v24.22.1이 아님)'} ${short(process.execPath)}`)
    say(`SQLite ${version}`)
    say(`데이터 ${short(storagePaths().mainPath)}`)
    const { store, repo, index: { sources } } = await openHere()
    try {
      const wiki = store.health()
      const { proposals, ...feedback } = store.feedback.summary(days)
      const decision = decisionSummary(process.env, store)
      const sessionId = currentCodexSession()
      const { validHookSession } = await import('../src/store.mjs')
      const decisionSession = !store.readOnly && validHookSession(sessionId) ? await promptStatus(store, sessionId) : undefined
      const ontology = readOntology(process.env, repo.root)?.concepts.length ?? null
      const scope = capabilityDeliveryScope(process.env, repo.root, { pinnedOnly:true })
      const hookCoverage = store.hookCoverage(scope, days)
      const localDecision = store.localDecisionSummary(scope, days)
      const decisionRoute = store.decisionRouteSummary?.(scope, days) ?? null
      const preToolEntry = store.preToolEntrySummary?.(scope, days) ?? null
      const { ontologyStructure: inspectStructure } = await import('../src/ontology-context.mjs')
      const ontologyStructure = inspectStructure({env:process.env,root:repo.root,store})
      const codeMap = readCodeMap(process.env, repo)?.length ?? null
      say(`위키 ${wiki.pages}쪽, 정본 ${wiki.main}, 보조 ${wiki.index}, 대기 정정 ${wiki.pending}, 앱에서 잊은 씨앗 ${wiki.forgottenSeeds}`)
      say(`원문 ${sources.checked}곳, 바뀐 원문 ${sources.stale.length}, 없는 원문 ${sources.missing.length}`)
      for (const [label, items] of [['바뀜', sources.stale], ['없음', sources.missing]]) for (const item of items) say(`  ${label}: ${item.id} <- ${item.path}`)
      say(`온톨로지 ${ontology ?? '없음'}, 코드 지도 메모 ${codeMap ?? '없음'}`)
      const { turn, page, work } = decision.usableByPurpose
      say(`공용 결정 모델 설정 ${decision.switchOn ? '켜짐' : '꺼짐'}${decision.switchOn && !decision.enabled ? ' (읽기 전용)' : ''}. ${decision.month} UTC 장부 ${decision.ledgerRows}건 중 정상 응답 ${decision.usableResponses}건 (반응 ${turn}, 문서 ${page}, 위임 ${work}).`)
      if (decisionSession) say(`현재 Codex 대화의 직접 질문 설정 ${decisionSession.enabled ? '켜짐' : '꺼짐'} (대화별 동의 ${decisionSession.optedIn ? '있음' : '없음'}).`)
      say(`거절 ${decision.denied}건, 미확인 ${decision.unknown}건, 대기 ${decision.pending}건, 오류 ${decision.failed}건. 로컬로 돌아간 요청 ${decision.fallbackCount}건${decision.lastFallbackReason ? ` (마지막 까닭 ${decision.lastFallbackReason})` : ''}.`)
      say(`확인한 입력 ${decision.inputTokens}토큰, 추정 입력 ${decision.estimatedTokens}토큰, 합산 비용 ${decision.costUsd}달러 (월 한도 ${decision.monthlyCapUsd}달러).`)
      say(`앞 답에 대한 반응 (${days}일) ${feedback.measuredTurns}턴 가운데 ${feedback.reactionTurns}턴, 거센 반응 ${feedback.strongTurns}, 까닭을 모르는 반응 ${feedback.unclassifiedReactionTurns}`)
      for (const item of proposals) say(`  보강할 곳: ${item.pageId ?? item.kind} (${item.cause} ${item.count}번) ${item.action}`)
      if (hookCoverage) {
        say(`질문 훅이 준비한 근거 (${hookCoverage.firstDay} ~ ${hookCoverage.lastDay} UTC). 실제 수신과 답변 반영은 별도 확인이 필요합니다.`)
        const labels = {hookEvidence:'훅 근거', composition:'구성 이력', design:'설계 기준'}
        for (const [channel,sections] of Object.entries(hookCoverage.channels))
          for (const [section,n] of Object.entries(sections))
            say(`  ${channel} · ${labels[section]} 준비 ${n.prepared}회, 중복 생략 ${n.repeated}회, 누락 ${n.missing}회`)
      }
      if (localDecision) {
        say(`로컬 훅이 준비한 행동 안내 (${localDecision.firstDay} ~ ${localDecision.lastDay} UTC). 호출마다 종류별 한 번씩 세며, 실제 수신이나 이행은 별도 확인이 필요합니다.`)
        const labels = {
          guidancePrepared:'판단 안내', guidanceRepeated:'중복 생략', rulePrepared:'작업자 수 조건', ruleUncertain:'조건 확인 필요',
          ruleEnded:'조건 종료', ruleUnrecorded:'조건 기록 미확인', delegationChecked:'위임 대조 안내', delegationConflict:'위임 충돌 경고',
          directiveReplaced:'지시 교체', directiveExpired:'기한 만료', directiveWithdrawn:'지시 철회', directiveUncertain:'효력 확인 필요',
        }
        for (const [channel,counts] of Object.entries(localDecision.channels))
          say(`  ${channel} · ${Object.entries(counts).map(([k,n])=>labels[k]+' '+n+'회').join(', ')}`)
      }
      if (decisionRoute) {
        const purpose = { prompt: '질문', delegation: '내부 위임', assignment: '독립 배정' }
        const labels = {
          switchOn: '설정 켜짐', switchOff: '설정 꺼짐', priority: '로컬 우선',
          local: '로컬 선별', model: '모델 선별', fallback: '오류 후 로컬 선별',
          attempted: '중계 시도', blocked: '전송 전 중단', answered: '유효한 답', unconfirmed: '전송 미확인',
          invalidReply: '사용량 보고·응답 형식 오류',
        }
        say('자료 선별 경로 (' + decisionRoute.firstDay + ' ~ ' + decisionRoute.lastDay + ' UTC). 당시 훅에서 관측한 항목만 표시합니다. 한 호출에서 여러 단계가 겹칠 수 있습니다.')
        if (!Object.keys(decisionRoute.channels).length) say('  관측 기록 없음')
        for (const [channel, jobs] of Object.entries(decisionRoute.channels)) {
          for (const [key, counts] of Object.entries(jobs)) {
            const parts = Object.entries(counts).map(([event, n]) => labels[event] + ' ' + n + '회')
            say('  ' + channel + ' · ' + purpose[key] + ' · ' + parts.join(', '))
          }
        }
      }
      if (preToolEntry) {
        const tools = {
          command: '직접 명령', functionsWrapper: '감싼 코드', read: '읽기', edit: '편집',
          delegate: '내부 위임', t3Delegate: 'T3 독립 배정', t3Followup: 'T3 후속 요청',
        }
        say('실행 전 훅에 도착한 요청 (' + preToolEntry.firstDay + ' ~ ' + preToolEntry.lastDay + ' UTC). 도구 수락·실행과 지시 이행은 따로 확인해야 합니다.')
        if (!Object.keys(preToolEntry.channels).length) say('  관측 기록 없음')
        for (const [channel, counts] of Object.entries(preToolEntry.channels)) {
          say('  ' + channel + ' · ' + Object.entries(counts).map(([kind, n]) => tools[kind] + ' ' + n + '회').join(', '))
        }
      }
      if (ontologyStructure) {
        say(`조회 가능한 온톨로지 구성 · 설계 기준 ${ontologyStructure.designAvailable ? '있음' : '미확인'}`)
        for (const [label,g] of [['공개 기록',ontologyStructure.records], ['설계 예시',ontologyStructure.examples]]) {
          say(`  ${label} · 주체 ${g.subjects}개, 과거 ${g.byTime.past}건, 현재 ${g.byTime.present}건, 미래 ${g.byTime.future}건, 시점 연결 ${g.continuations}개`)
          say(`  개념 ${g.concepts}개 (여러 번 등장 ${g.reusedConcepts}개), 등장 ${g.occurrences}개 (물리 ${g.layers.physical}개, 가상 ${g.layers.virtual}개), 참조 관계 ${g.referenceEdges}개`)
        }
      }
      if (args.includes('--json')) print(JSON.stringify({ node: process.version, sqlite: version, data: short(storagePaths().mainPath), wiki, sources, ontology, ontologyStructure, codeMap, decision, decisionSession, feedback, proposals, hookCoverage, localDecision, decisionRoute, preToolEntry }, null, 2))
      if (wiki.main !== 'ok' || wiki.index !== 'ok') process.exitCode = 1
      else if (!store.readOnly) {
        rememberNode(storagePaths().rootDir)
        say('저장소 밖에 설치된 플러그인도 이 Node를 쓰도록 적어 두었어요')
      }
    } finally { store.close() }
  },

  async 't3-mcp-config'(args) {
    const { configuredOrigin } = await import('../src/bridge-client.mjs')
    const bridge = process.env.EGDESK_BRIDGE_URL || process.env.EGDESK_BRIDGE_PORT ? { EGDESK_BRIDGE_URL: configuredOrigin() } : {}
    if (bridge.EGDESK_BRIDGE_URL === null) throw new Error('EGDESK_BRIDGE_URL과 EGDESK_BRIDGE_PORT에는 이 컴퓨터 안의 주소만 쓸 수 있어요. 포트는 1024에서 65535까지이고 경로는 붙이지 않아요')
    const command = await lastingWrapper()
    const entry = (name, arg, env) => ({ name, server: { command, args: [arg], env: { EGDESK_NODE: process.execPath, ...env, ...bridge } } })
    const wiki = entry('egdesk-dev-wiki', 'mcp', { ...ontologyBinding(args),
      ...(args.includes('--readonly') ? { EGDESK_DEV_WIKI_READONLY: 'on' } : {}) })
    print(JSON.stringify(args.includes('--with-desk') ? [wiki, entry('egdesk', 'desk', { EGDESK_AGENT: 't3-code' })] : wiki, null, 2))
  },

  async 'antigravity-config'(args) {
    print(await configuredHooks('antigravity',await lastingWrapper(),ontologyBinding(args)))
  },

  async 'codex-config'(args) {
    const wrapper = await lastingWrapper()
    const binding = ontologyBinding(args)
    const hooks = await configuredHooks('codex',wrapper,binding)
    if (args.includes('--json')) return print(hooks)
    const entries=Object.entries({EGDESK_NODE:process.execPath,...binding})
      .map(([key,value])=>key+' = '+JSON.stringify(value))
    print(`# 아래 네 줄은 <저장소>/.codex/config.toml에 넣는다\n[mcp_servers.egdesk_dev_wiki]\ncommand = ${JSON.stringify(wrapper)}\nargs = ["mcp"]\nenv = { ${entries.join(', ')} }\n`)
    print(`# 아래 정의는 본 저장소의 .codex/hooks.json에 기존 항목과 합친다. 연결된 작업 폴더에서만 등록하면 목록에 없을 수 있다.\n# Codex의 /hooks에서 실제 목록과 명령을 검토한 뒤 신뢰한다.\n${hooks}`)
  },
}

const [name, ...args] = process.argv.slice(2)
if (!Object.hasOwn(COMMANDS, name ?? '')) {
  process.stderr.write(`${USAGE}\n`)
  process.exitCode = 2
} else {
  try { await COMMANDS[name](args) } catch (error) {
    process.stderr.write(`egdesk-dev-wiki: ${error.message}\n`)
    process.exitCode = 1
  }
}
