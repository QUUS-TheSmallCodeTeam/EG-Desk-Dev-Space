#!/usr/bin/env node
// 명령줄 입구. 모듈은 명령을 돌릴 때 불러온다. Node가 오래돼 불러오지 못해도 훅은 조용히 끝나야 하기 때문이다.
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, writeFileSync, accessSync, constants } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const USAGE = `쓰는 법: egdesk-dev-wiki <명령>
  release <명령>           고정판 설치·교체·복구와 설정 점검
  mcp                      표준 입출력 MCP 서버
  team provision <기기>     공동 판 전용 폴더에 기기 파일을 만든다. 기존 열쇠를 바꾸지 않는다
  team serve [--port 번호]  이 컴퓨터에서만 받는 공동 판을 연다. 기본은 빈 포트를 고른다
  team call                표준 입력으로 받은 JSON 요청 하나를 공동 판에 보낸다
  team join --ssh <대상> <기기 파일 경로> [포트]    다른 기기의 공동 판에 연결한다
  team watch [T3 대화 ID]   공동 판과 위키의 새 소식을 T3 대화에 전한다
  team wait main|db        요청한 차례가 빌 때까지 기다린다
  team share [on|off|status]  다른 컴퓨터와 결정과 규칙을 지금 맞춘다. off는 이 컴퓨터의 것을 저절로 올리지 않고, status는 올리지 않은 글과 까닭을 보인다
  desk                     책상을 다루는 이 저장소의 egdesk MCP 서버를 같은 Node로 띄운다
  index [--force|--stamp]  씨앗을 반영하고 바뀐 원문을 살핀다. --stamp는 요지를 고친 뒤 원문 지문을 새로 적는다
  search <찾을 말>         쪽 찾기
  files <경로...>          파일에 걸린 규칙과 짝 시험
  now [--json] [--no-record]  이 맥에서 지금 켜져 있는 화면, 서버, 코드의 판을 재고 바뀌었으면 앱의 온톨로지에 적는다. --no-record는 재기만 한다
  capability-sync [--codex-list] [--apply] [--profile ID] [--ontology-dir DIR] [--json]  기기·macOS와 세 엔진의 훅 선언 또는 Codex의 훅 목록·신뢰·활성화(--codex-list)를 점검한다. --apply로 해당 관측을 기록한다
  corrections              열려 있는 대기 정정
  wiki-updates             T3에서 놓친 말을 다시 찾아 위키에 반영한다
  wiki-upkeep [--apply | --restore ID]    위키 한 쪽의 손질에 필요한 근거와 다음 조작을 본다
  resolve <id> applied|rejected   대기 정정을 닫는다 (원문에 반영함, 받아들이지 않음)
  hide <id> [--apply <확인값>]  잘못 적힌 쪽을 모든 판에서 지우고 같은 글이 다시 적히지 않게 한다. 되돌릴 수 없어 사람이 시킨 때만 쓴다. --apply가 없으면 무엇이 지워지는지만 본다
  decision on|off|status  이 위키를 쓰는 모든 EG-Desk 개발 대화의 Gemini 선별을 설정하거나 확인한다
  editor on [경로]|off|status  T3에서 놓친 말로 쪽을 다시 쓰는 일을 구독 로그인된 Claude Code에 맡긴다. 훅 명령은 바꾸지 않는다
  decision-session on|off|status  이 작업 폴더의 현재 Codex 대화에서만 직접 질문의 Gemini 판정을 설정하거나 확인한다
  decision-session recover [--apply <확인값>]  현재 진행 중인 대화에서 누락된 마감과 Standard 지시를 대조하거나 복구한다
  decision-session trace [--sequence]  이 대화의 질문별 준비, 위키 수신, 제목 인용, 첫 요청과 반환을 내용 없이 확인한다
  decision-session reader [--sequence] <절대경로.html>  현재 대화의 시각과 공개 구성을 담은 개인용 사본을 새로 만든다
  doctor [--days 14] [--json]     Node, 데이터베이스, 원문, 결정 모델에 쓴 값, 앞 답이 어긋난 까닭, 세 제공자의 대화 동의와 훅 선언. 설치된 플러그인이 쓸 Node도 적어 둔다
  t3-mcp-config [--json] [--readonly] [--with-desk] [--with-ontology] [--with-editor] [--this-checkout]   T3 등록용 JSON. --this-checkout은 지금 실행한 작업 사본에 두 서버를 맞춘다
  codex-config [--json] [--with-ontology] [--with-editor]    Codex 설정과 훅. --json이면 훅 정의만 출력
  claude-config [--json] [--with-ontology] [--with-editor]  Claude Code의 훅 JSON. --json을 붙여도 출력은 같다
  claude-trace on|off|status|show  EGDESK_DEV_WIKI_CLAUDE_SESSION, CLAUDE_CODE_SESSION_ID 또는 CLAUDE_SESSION_ID로 지정한 한 대화의 로컬 수신 대조
  claude-trace reader <절대경로.html>  그 대화의 시각과 전달된 판, 공개 구성을 담은 개인용 사본을 새로 만든다
  antigravity-config [--json] [--with-ontology] [--with-editor]     Antigravity의 .agents/hooks.json에 넣을 JSON. --json을 붙여도 출력은 같다
  antigravity-trace on|off|status|show  EGDESK_DEV_WIKI_AGY_SESSION으로 지정한 한 대화의 로컬 수신 대조
  antigravity-trace reader <절대경로.html>  그 대화의 시각과 전달된 판, 공개 구성을 담은 개인용 사본을 새로 만든다
  hook <시점>              Claude Code와 Codex 훅 (표준 입력으로 JSON을 받는다)
  hook-agy <시점>          Antigravity 훅 (표준 입력으로 JSON을 받는다)`

/** 일하는 저장소. 호스트가 다른 폴더에서 띄웠으면 EGDESK_DEV_WIKI_ROOT를 따르고, 그 폴더가 없으면 현재 폴더로 넘어가지 않고 멈춘다. */
async function workingRepo() {
  const { findRepo, pinnedFolder } = await import('../src/readers.mjs')
  return findRepo(pinnedFolder(process.env, process.cwd()) ?? process.cwd())
}
const isReadOnly = () => process.env.EGDESK_DEV_WIKI_READONLY === 'on'

async function openHere({ force = false, inspect = false } = {}) {
  const [{ openDevWikiStore, openIntactStore }, { indexRepo }] = await Promise.all([import('../src/store.mjs'), import('../src/indexer.mjs')])
  const repo = await workingRepo()
  if (!repo?.known) throw new Error('여기는 EG-Desk 개발 저장소가 아니에요. 저장소나 worktree 안에서 불러 주세요')
  // 조회 명령은 색인을 열 수 없으면 읽기 전용일 때처럼 메모리 사본으로 일한다.
  const store = (inspect && !isReadOnly() && openIntactStore()) || openDevWikiStore({ readOnly: inspect || isReadOnly() })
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
  try {
    const { installHome, releaseState } = await import('../src/install/paths.mjs')
    const home = installHome()
    if (releaseState(home)) return path.join(home, 'bin/egdesk-dev-wiki')
  } catch { /* 기존의 작업 폴더 설정 출력은 이어 간다. */ }
  const { findRepo, mainCheckoutForHooks } = await import('../src/readers.mjs')
  const here = fileURLToPath(new URL('egdesk-dev-wiki', import.meta.url))
  const repo = findRepo(path.dirname(here))
  const project = repo?.known && mainCheckoutForHooks(repo.root)
  const main = project && path.join(project, path.relative(repo.root, here))
  if (main && lstatSync(main, { throwIfNoEntry: false })?.isFile() && realpathSync(main) === main) return main
  if (main) process.stderr.write('egdesk-dev-wiki: 본 저장소에 아직 이 플러그인이 없어 지금 worktree의 경로를 적었어요. worktree를 지우면 설정도 다시 내야 해요\n')
  return here
}

/** 모르거나 두 번 쓴 옵션을 넘기면 부른 사람의 뜻과 다른 결과가 조용히 나간다. 아무것도 하기 전에 멈춘다. */
function onlyOptions(args, flags, withValue = []) {
  const seen = new Set()
  for (let i = 0; i < args.length; i += 1) {
    const option = args[i], takesValue = withValue.includes(option)
    if (!takesValue && !flags.includes(option)) throw new Error(`알 수 없는 옵션이에요: ${JSON.stringify(option)}. 쓸 수 있는 옵션: ${[...flags, ...withValue].join(', ')}`)
    if (seen.has(option)) throw new Error(`중복된 옵션이에요: ${JSON.stringify(option)}`)
    seen.add(option)
    if (takesValue && (i += 1) >= args.length) throw new Error(`값이 필요한 옵션이에요: ${JSON.stringify(option)}`)
  }
}

const print = text => process.stdout.write(`${text}\n`)

async function readInput(limit = 16 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of process.stdin) if ((size += chunk.length) <= limit) chunks.push(chunk)
  return size <= limit ? Buffer.concat(chunks).toString('utf8') : ''
}

// 훅은 어떤 경우에도 작업을 막지 않는다. 모듈을 불러오지 못해도 조용히 끝낸다.
async function writeHook(handler, event, part = false) {
  try {
    const input = await readInput()
    const [hooks, { waitForLocksUntil }] = await Promise.all([import('../src/hooks.mjs'), import('../src/schema.mjs')])
    // 엔진은 도구 앞 훅을 5초, 나머지를 10초에 끊는다. 잠긴 색인을 기다리다 끊기지 않고 그 전에 끝낸다.
    waitForLocksUntil(performance.timeOrigin + (event === 'PreToolUse' ? 3000 : 8000))
    let output = await hooks[handler](event, input, { part })
    if (!part && ['SessionStart', 'UserPromptSubmit', 'PreInvocation'].includes(event)) {
      try {
        const { withInstallNotice } = await import('../src/install/notices.mjs')
        output = await withInstallNotice({ url: import.meta.url, output, handler, event, raw: input })
      } catch { /* 설치 안내가 위키 출력을 막지 않는다. */ }
    }
    await new Promise(resolve => process.stdout.write(output, resolve))
  } catch { /* 조용히 끝낸다 */ }
  // 기한 안에 답하지 않은 측정이 남긴 연결이나 타이머가 훅을 붙잡지 않게 한다.
  process.exit(0)
}

function ontologyBinding(args) {
  if (!args.includes('--with-ontology')) return {}
  const {EGDESK_DEV_WIKI_ONTOLOGY_DIR:dir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:profile}=process.env
  if (!dir || !path.isAbsolute(dir) || path.resolve(dir)!==dir || !/^[\p{L}\p{M}\p{N}_.() /-]+$/u.test(dir) ||
      !/^[a-f0-9]{64}$/.test(profile??'') || process.platform==='win32')
    throw new Error('개발 온톨로지 폴더의 절대 경로와 64자리 프로필 ID를 확인해 주세요.')
  return {EGDESK_DEV_WIKI_ONTOLOGY_DIR:dir,EGDESK_DEV_WIKI_ONTOLOGY_PROFILE:profile}
}

function hookBinding(args) {
  const ontology = ontologyBinding(args)
  if (!args.includes('--with-editor')) return ontology
  const binary = process.env.EGDESK_DEV_WIKI_CLAUDE_EDITOR
  try {
    if (!binary || !path.isAbsolute(binary) || /[\r\n]/.test(binary) || process.platform === 'win32') throw new Error()
    accessSync(binary, constants.X_OK)
  } catch {
    throw new Error('EGDESK_DEV_WIKI_CLAUDE_EDITOR에 Claude Code 실행 파일의 절대 경로를 지정해 주세요.')
  }
  return { ...ontology, EGDESK_DEV_WIKI_CLAUDE_EDITOR: binary }
}

async function configuredHooks(provider,wrapper,binding) {
  const template = provider === 'claude' ? 'hooks.json' : provider + '-hooks.json'
  const hooks = await readFile(new URL('../hooks/' + template, import.meta.url), 'utf8')
  // 유닉스에서는 sh가 큰따옴표 안에서도 해석하는 글자를 먼저 보호한다.
  const quoted = process.platform === 'win32' ? wrapper : wrapper.replace(/["\\$`]/g, '\\$&')
  const output = hooks.trim().replaceAll('${CLAUDE_PLUGIN_ROOT}/bin/egdesk-dev-wiki', () => JSON.stringify(quoted).slice(1, -1))
  if (provider !== 'codex' && !Object.keys(binding).length) return output
  const config = JSON.parse(output)
  const assignments = Object.entries(binding).map(([key, value]) => {
    const safe = value.replace(/["\\$`]/g, '\\$&')
    return key + '=' + (key === 'EGDESK_DEV_WIKI_ONTOLOGY_PROFILE' ? safe : '"' + safe + '"')
  })
  const events = provider === 'antigravity' ? config['egdesk-dev-wiki'] : config.hooks
  const expanded = new Set(['SessionStart', 'UserPromptSubmit', 'SubagentStart', 'PreToolUse'])
  for (const [event, groups] of Object.entries(events)) for (const group of groups)
    for (const item of group.hooks ?? [group]) {
      const additions = [...assignments]
      if (provider === 'codex' && expanded.has(event)) {
        item.additionalContextLimit = 10000
        additions.push('EGDESK_DEV_WIKI_CODEX_CONTEXT=expanded')
      }
      if (!additions.length) continue
      const prefix = '/usr/bin/env ' + additions.join(' ') + ' '
      item.command = item.command.startsWith('exec ') ? 'exec ' + prefix + item.command.slice(5) : prefix + item.command
    }
  return JSON.stringify(config,null,2)
}

/** 개인용 사본은 늘 새 파일로만, 본인만 읽을 수 있게 만든다. 있는 파일과 링크는 덮거나 따라가지 않는다. */
function savePrivateCopy(file, html) {
  try { writeFileSync(file, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 }) }
  catch { throw new Error('개인용 사본을 만들 수 없어요. 쓰기 가능한 폴더의 새 파일을 지정하세요.') }
}

/** 폴더 가운데 하나가 링크이거나 경로를 거슬러 오르면 사본이 다른 곳에 놓일 수 있다. 기록을 읽기 전과 저장 직전에 부른다. */
async function copyFolderCheck(file) {
  const { assertPlainAncestors } = await import('../src/schema.mjs')
  return () => {
    try {
      if (path.resolve(file) !== file) throw new Error()
      assertPlainAncestors(path.dirname(file))
    } catch { throw new Error('개인용 사본은 링크나 상위 폴더 표시(..)가 없는 실제 폴더에만 만들어요.') }
  }
}

/** 그리지 못한 까닭에는 이 컴퓨터의 경로가 들어 있을 수 있어 그대로 내보내지 않는다. */
async function renderPrivateCopy(root, trace) {
  try {
    const { renderWikiConversationSnapshot } = await import('../../../apps/firefox-ui-demo/scripts/egdesk-ontology-reader-export.mjs')
    const env = { ...process.env, EGDESK_DEV_WIKI_READER_ROOT: root }
    return renderWikiConversationSnapshot({ env, dataDir: env.EGDESK_DATA_DIR, trace })
  } catch { throw new Error('사본에 넣을 공개 구성을 읽지 못했어요. 개발 온톨로지 폴더와 프로필을 확인해 주세요.') }
}

function currentCodexSession() {
  const { CODEX_THREAD_ID: thread, CODEX_SESSION_ID: session } = process.env
  if (thread !== undefined && session !== undefined && thread !== session) return null
  return thread ?? session
}

async function promptStatus(store, id, readOnly) {
  const { codexPromptMode } = await import('../src/selector-decision.mjs')
  // 읽기 전용이거나 색인을 열 수 없으면 훅도 결정 모델을 부르지 않는다. 저장된 동의는 그대로 보여 준다.
  const source = readOnly ? 'off' : codexPromptMode(process.env, store, id)
  return { optedIn: store.codexPromptOptIn(id), enabled: source !== 'off', source }
}

/** 로컬 대조에 쓸 한 대화. 직접 지정한 번호가 Claude Code의 값과 다르면 어느 대화인지 정하지 않는다. */
async function localTraceSession(provider) {
  const env = process.env
  if (provider === 'claude') {
    const { claudeHostSession, validClaudeSession } = await import('../src/claude-trace.mjs')
    const host = claudeHostSession(env)
    const id = env.EGDESK_DEV_WIKI_CLAUDE_SESSION ?? host
    return { id, valid: validClaudeSession(id) && (host == null || host === id) }
  }
  const { validAntigravitySession } = await import('../src/antigravity-trace.mjs')
  const id = env.EGDESK_DEV_WIKI_AGY_SESSION
  return { id, valid: validAntigravitySession(id) }
}

/** 세 제공자의 대화 설정. 대화 번호는 결과에 넣지 않는다. */
async function sessionConsents(opened) {
  const { openPromptTraceStore, validHookSession } = await import('../src/store.mjs')
  let store = opened
  // 읽기 전용으로 연 위키의 색인은 메모리 사본이라 대화 설정이 없다. 이미 있는 색인만 따로 읽는다.
  if (opened.readOnly) {
    try {
      store = openPromptTraceStore()
      store.rootKey = opened.rootKey
    } catch { store = null }
  }
  try {
    // 색인이 잠겼거나 깨져 읽지 못한 동의는 모르는 것으로 두고, doctor의 나머지 진단은 이어 간다.
    const consentOf = read => {
      try { return !store ? 'unknown' : read(store) ? 'on' : 'off' } catch { return 'unknown' }
    }
    const state = ({ id, valid }, read) => ({
      sessionDetected: valid,
      consent: valid ? consentOf(read) : id === undefined || id === '' ? 'unspecified' : 'invalid',
    })
    const codex = currentCodexSession()
    const codexSession = { id: codex, valid: validHookSession(codex) }
    return {
      decisionSession: store && codexSession.valid ? await promptStatus(store, codex, opened.readOnly).catch(() => undefined) : undefined,
      codexTrace: state(codexSession, reader => reader.readPromptConsent(codex, 'common')),
      claudeTrace: await localTraceSession('claude').then(session => state(session, reader => reader.readPromptConsent(session.id, 'claude'))),
      antigravityTrace: await localTraceSession('antigravity').then(session => state(session, reader => reader.readPromptConsent(session.id, 'antigravity'))),
    }
  } finally { if (store !== opened) store?.close() }
}

const COMMANDS = {
  async 'hook-team-wake'([event]) {
    const owner = process.ppid
    try {
      const input = await readInput(16 * 1024 * 1024)
      const { claudeTeamWake } = await import('../src/team-rewake.mjs')
      const notice = await claudeTeamWake(event, input, process.env, owner)
      if (notice) {
        await new Promise(resolve => process.stderr.write(notice + '\n', resolve))
        process.exitCode = 2
      }
    } catch { /* No wake on missing configuration, failed transport or malformed input. */ }
  },

  async release(args) { print(JSON.stringify(await (await import('../src/install/release.mjs')).releaseCommand(args), null, 2)) },

  async mcp() { await (await import('../src/mcp-server.mjs')).serve() },

  async team(args) {
    if (isReadOnly()) throw new Error('읽기 전용에서는 공동 판을 변경하거나 호출하지 않아요')
    const { teamDirectory, startTeamService, callTeam } = await import('../src/team-service.mjs')
    const [command, option, value] = args
    if (command === 'provision' && args.length === 2) {
      const { provisionTeamDevice } = await import('../src/team-transport.mjs')
      return print(JSON.stringify(provisionTeamDevice(teamDirectory(process.env), option)))
    }
    if (command === 'serve' && (args.length === 1 ||
        (args.length === 3 && option === '--port' && /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 65535))) {
      const server = await startTeamService({ dir: teamDirectory(process.env), port: Number(value ?? 0) })
      const stop = () => server.close().catch(() => { process.exitCode = 1 })
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop)
      print(JSON.stringify({ ok: true, url: server.url }))
      return
    }
    if (command === 'call' && args.length === 1) {
      let request
      try { request = JSON.parse(await readInput(16384)) } catch { throw new Error('표준 입력으로 JSON 요청 하나를 보내 주세요') }
      const opened = ['publish', 'withdraw'].includes(request?.action) ? await openHere() : null
      try {
        const result = await callTeam(request, { env: process.env, store: opened?.store })
        if (!result.ok) process.exitCode = 1
        return print(JSON.stringify(result))
      } finally { opened?.store.close() }
    }
    if (command === 'share' && args.length <= 2 && [undefined, 'on', 'off', 'status', '--background'].includes(option)) {
      const { shareNow, shareStatus } = await import('../src/team-share.mjs')
      const { store } = await openHere()
      try {
        if (['on', 'off'].includes(option)) store.teamSharing(option)
        const done = ['off', 'status'].includes(option) ? {} : await shareNow(store, process.env, { retry: option !== '--background' })
        if (option !== '--background') print(JSON.stringify({ ...done, ...shareStatus(store, process.env) }, null, 2))
        return
      } finally { store.close() }
    }
    return (await import('../src/team-cli.mjs')).runTeamCLI(args, process.env, print)
  },

  async now(args) {
    onlyOptions(args, ['--json', '--no-record'])
    const { refreshDevSpace, describeDevSpace } = await import('../../../apps/firefox-ui-demo/helper/egdesk-ontology-dev-space.mjs')
      .catch(() => { throw new Error('이 설치에는 지금 상태를 재는 모듈이 없어요. 저장소 안의 egdesk-dev-wiki로 불러 주세요') })
    const result = await refreshDevSpace({ root: (await workingRepo())?.root, maxAgeMs: 0, record: !args.includes('--no-record') })
    if (result.view) result.view.open = [...(await import('../src/wiki-trouble.mjs')).troubleNow(), ...result.view.open ?? []]
    if (args.includes('--json')) return print(JSON.stringify(result, null, 2))
    if (!result.view) throw new Error('이 컴퓨터에 EG-Desk 앱의 온톨로지가 없어요. 앱을 한 번 켠 뒤 다시 불러 주세요')
    print(describeDevSpace(result.view, { max: 4000, more: (await import('../src/usage-left.mjs')).usageRows(process.env) }) + (result.recorded ? '\n앱의 온톨로지에 새 현재로 적었어요.' : ''))
  },

  async 'capability-sync'(args) {
    onlyOptions(args, ['--apply', '--json', '--codex-list'], ['--profile', '--ontology-dir'])
    const repo = await workingRepo()
    if (!repo?.known) throw new Error('EG-Desk 개발 저장소나 worktree 안에서 불러 주세요')
    const option = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
    const { syncLocalCapabilities } = await import('../src/capability-sync.mjs')
    const result = await syncLocalCapabilities({
      env: process.env,
      root: repo.root,
      codexList: args.includes('--codex-list'),
      apply: args.includes('--apply'),
      profile: option('--profile'),
      ontologyDir: option('--ontology-dir'),
    })
    print(JSON.stringify(result, null, 2))
  },

  async decision(args) {
    if (args.length !== 1 || !['on', 'off', 'status'].includes(args[0])) throw new Error('쓰는 법: decision on|off|status')
    if (!(await workingRepo())?.known) throw new Error('EG-Desk 개발 저장소나 worktree 안에서 불러 주세요')
    const [{ openDevWikiStore }, { decisionSetting }] = await Promise.all([import('../src/store.mjs'), import('../src/selector-decision.mjs')])
    const inspect = args[0] === 'status'
    const store = openDevWikiStore({ readOnly: inspect || isReadOnly() })
    try {
      if (!inspect) store.decisionRouting(args[0])
      const result = decisionSetting(process.env, store)
      // 상태만 볼 때의 읽기 전용 연결과 실제 훅의 읽기 전용 설정은 별개다.
      if (inspect && !isReadOnly() && result.disabledReason === 'read_only') {
        result.enabled = result.switchOn
        result.disabledReason = result.enabled ? null : 'switch_off'
      }
      print(JSON.stringify(result))
    } finally { store.close() }
  },

  async editor(args) {
    const [action, given] = args
    if (!['on', 'off', 'status'].includes(action) || args.length > (action === 'on' ? 2 : 1)) throw new Error('쓰는 법: editor on [Claude Code 실행 파일의 절대 경로]|off|status')
    const repo = await workingRepo()
    if (!repo?.known) throw new Error('EG-Desk 개발 저장소나 worktree 안에서 불러 주세요')
    const [{ openDevWikiStore }, { editorStatus, editorSubscribed }, { editorTrouble }] = await Promise.all([import('../src/store.mjs'), import('../src/wiki-editor.mjs'), import('../src/editor-trouble.mjs')])
    const program = action !== 'on' ? null : given ?? (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, 'claude')).find(file => existsSync(file))
    if (action === 'on' && !(program && editorSubscribed(program, process.env))) throw new Error('구독으로 로그인된 Claude Code를 찾지 못했어요. claude에 로그인한 뒤 실행 파일의 절대 경로와 함께 다시 불러 주세요')
    const store = openDevWikiStore({ readOnly: action === 'status' || isReadOnly() })
    try {
      if (action !== 'status') store.editorProgram(program)
      const { subscription } = editorStatus(store, process.env, repo)
      const trouble = editorTrouble(store)
      print(JSON.stringify({ editor: subscription === 'configured' ? 'on' : 'off', program: store.editorProgram(), ...(trouble.length && { trouble }) }))
    } finally { store.close() }
  },

  async 'decision-session'(args) {
    const [{ openDevWikiStore, openIntactStore, openPromptTraceStore, validHookSession }, { rootKeyOf }] = await Promise.all([
      import('../src/store.mjs'), import('../src/indexer.mjs'),
    ])
    const id = currentCodexSession()
    const repo = await workingRepo()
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
    const readOnly = isReadOnly()
    const preview = action === 'recover' && args.length === 1
    if (readOnly && action === 'reader') throw new Error('읽기 전용에서는 개인용 사본을 만들지 않아요.')
    if (readOnly && !preview && !['status', 'trace'].includes(action)) throw new Error('읽기 전용에서는 대화 설정을 바꾸지 않아요.')
    const checkFolder = action === 'reader' ? await copyFolderCheck(file) : null
    checkFolder?.()
    let inspect = action === 'trace' || action === 'reader' || preview || readOnly
    let store
    try {
      if (!inspect) {
        store = action === 'status' ? openIntactStore() : openDevWikiStore()
        inspect = !store
      }
      store ??= openPromptTraceStore()
    } catch (error) {
      if (!inspect) throw error
      if (action === 'recover' || action === 'status') return print(JSON.stringify({status:'unavailable'}))
      if (action === 'trace') return print(JSON.stringify({status:'unavailable',entries:[]}))
      throw new Error('이 대화에서 읽을 수 있는 기존 위키 기록이 없어요.')
    }
    try {
      store.rootKey = rootKeyOf(repo.root)
      if (action === 'status') return print(JSON.stringify(await promptStatus(store, id, inspect).catch(() => ({status:'unavailable'}))))
      const helper = new URL('../../../apps/firefox-ui-demo/helper/egdesk-ontology-prompt-trace.mjs',import.meta.url)
      if (action === 'recover') {
        // 앱의 함수는 저장까지 막으려고 읽기 전용을 통째로 거절한다. 미리보기는 확인값을 넘기지 않고
        // 저장할 길이 없는 조회 전용 색인만 건네므로 그 표시를 빼고 부른다.
        const env = preview ? { ...process.env, EGDESK_DEV_WIKI_READONLY: undefined } : process.env
        const result = existsSync(helper) ? (await import(helper)).recoverCurrentConditions({
          env,root:repo.root,store,proof:args[2],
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
          const html = await renderPrivateCopy(repo.root, trace)
          // Loading the renderer and assembling the graph can span a revocation.
          if (!stillCurrent()) throw new Error('저장 전에 동의 상태나 대화 기록이 바뀌었어요. 다시 확인해 주세요.')
          checkFolder()
          savePrivateCopy(file, html)
          print(JSON.stringify({ status:'saved', count:trace.entries.length }))
        } else print(JSON.stringify(stillCurrent() ? trace : { status:'unavailable', entries:[] }))
        return
      }
      store.setCodexPromptOptIn(id, action === 'on')
      print(JSON.stringify(await promptStatus(store, id, readOnly)))
    } finally { store.close() }
  },

  async desk() {
    const server = new URL('../../../apps/firefox-ui-demo/helper/egdesk-mcp-stdio.mjs', import.meta.url)
    if (!existsSync(server)) throw new Error('egdesk MCP를 찾지 못했어요. EG-Desk 저장소 안의 플러그인으로 불러 주세요')
    const { runEgdeskStdioMcp } = await import(server)
    const { requestManagedBridge, deskReleaseStatus } = await import('../src/install/notices.mjs')
    runEgdeskStdioMcp({
      beforeMessage: () => { void requestManagedBridge(import.meta.url) },
      getServerCode: () => deskReleaseStatus(import.meta.url),
    })
  },

  hook: ([event, option]) => writeHook('runHook', event, option === 'context-part'),
  'hook-agy': ([event]) => writeHook('runAntigravityHook', event),

  async index(args) {
    onlyOptions(args, ['--force', '--stamp'])
    if (args.includes('--stamp')) {
      const { CATALOG_PATH, stampCatalog } = await import('../src/indexer.mjs')
      const repo = await workingRepo()
      if (!repo?.known) throw new Error('여기는 EG-Desk 개발 저장소가 아니에요')
      const { stamped, missing } = stampCatalog(CATALOG_PATH, repo.root)
      if (missing.length) throw new Error(`원문이나 절을 찾지 못해 적지 않았어요: ${missing.join(', ')}`)
      print(`원문 지문 ${stamped}곳을 새로 적었어요. 요지를 고쳤으면 그 씨앗 파일의 version도 올려 주세요`)
      // 아래의 "바뀐 원문 0"은 지금 폴더에 맞는다는 뜻이다. 씨앗이 든 폴더와 다르면 그 폴더에서는 어긋난다.
      if ((await import('../src/readers.mjs')).findRepo(CATALOG_PATH)?.root !== repo.root)
        print(`이 씨앗이 든 폴더가 아니라 ${repo.root.replace(process.env.HOME || '\0', '~')}의 원문을 읽었어요. 씨앗이 든 폴더로 맞추려면 그 폴더에서 다시 실행해 주세요`)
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
      print(renderContext(pages, { max: 12_000, root: store.repoRoot }).text || '걸린 규칙이 없어요')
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
    const { store, repo } = await openHere()
    try {
      const done = store.resolveCorrection(id, outcome)
      print(`${done.id}을(를) 닫았어요 (${done.outcome}). ${done.corrects}에는 이제 붙지 않아요`)
      ;(await import('../src/team-share.mjs')).wakeSharing(process.env, repo.root)
    } finally { store.close() }
  },

  async hide([id, ...args]) {
    if (!id || id.startsWith('--')) throw new Error('쓰는 법: hide <id> [--apply <확인값>]')
    onlyOptions(args, [], ['--apply'])
    const confirm = args[0] && args[1]
    const { store, repo } = await openHere({ inspect: !confirm })
    try {
      const { hidden, pages, confirm: value, emptied } = store.hidePage(id, confirm)
      const list = pages.map(page => `- ${page.id}: ${page.title}${page.editions ? ` (${page.editions}판)` : ''}${page.fromRepo ? '. 저장소의 글로 돌아온다' : ''}`).join('\n')
      if (!hidden) return print(`지울 글이에요. 되돌릴 수 없어요.\n${list}\n지우려면: ${(await import('../src/install/paths.mjs')).ownCommand()} hide ${id} --apply ${value}`)
      const { indexRepo } = await import('../src/indexer.mjs')
      indexRepo(store, repo.root)
      print(`모든 판에서 지웠어요. 같은 글은 다시 적히지 않고, 이 글을 받은 대화는 다음 말에 알게 돼요.\n${list}`)
      if (!emptied) print('다른 대화가 위키를 읽는 중이라 임시 기록에 글이 잠깐 남아 있어요. 다음에 위키를 여는 대화가 비워요.')
      const { linkedTeam } = await import('../src/team-connection.mjs')
      const shared = linkedTeam(process.env) && await (await import('../src/team-share.mjs')).shareNow(store, process.env).catch(() => ({ ok: false }))
      if (shared) print(shared.ok ? '다른 컴퓨터에 나눈 글도 거뒀어요. 그 컴퓨터에서 직접 고쳐 적은 글이면 지우지 않고 보이지 않게만 해요.' : '다른 컴퓨터에 나눈 글은 아직 그대로예요. 공동 판에 이어지면 저절로 거둬요.')
      print('이미 받은 대화의 기록과 전에 만든 보관본에는 글이 남아 있어요.' + (shared ? '' : ' 다른 기기와 나눴으면 wiki_team의 withdraw로 따로 거둬 주세요.'))
    } finally { store.close() }
  },

  async 'wiki-upkeep'(args) {
    onlyOptions(args, ['--apply'], ['--restore'])
    const restore = args.includes('--restore') ? args[args.indexOf('--restore') + 1] : null
    if (args.includes('--restore') && (!restore || restore.startsWith('--') || args.includes('--apply'))) throw new Error('--restore 뒤에 복원할 쪽 ID를 적어 주세요')
    const [{ nextWikiUpkeep, SELF_UPKEEP }, { wikiUpdateStatus }] = await Promise.all([import('../src/wiki-upkeep.mjs'), import('../src/wiki-editor.mjs')])
    const apply = args.includes('--apply')
    const { store, repo } = await openHere({ inspect: !apply && !restore })
    try {
      if (restore) return print(JSON.stringify({ restored: store.restoreEditorShelf(restore) }))
      const task = nextWikiUpkeep(store, repo)
      const { manualUpkeep, manualUpkeepLeft, manualUpkeepUnchecked } = wikiUpdateStatus(store, process.env, repo, 20)
      const result = apply && SELF_UPKEEP.has(task?.action) ? store.applyWikiUpkeep(task) : null
      print(JSON.stringify({ task, result, manualUpkeep, manualUpkeepLeft, manualUpkeepUnchecked }))
    } finally { store.close() }
  },

  async 'wiki-updates'(args) {
    onlyOptions(args, ['--background'])
    const background = args.includes('--background')
    if (isReadOnly() || process.env.EGDESK_DEV_WIKI_AUTO_RECORD === 'off') return
    const { updateWikiFromT3 } = await import('../src/wiki-editor.mjs')
    const { store, repo } = await openHere({})
    try {
      const result = await updateWikiFromT3(store, process.env, repo, { force: !background })
      const { shareWaits, wakeSharing } = await import('../src/team-share.mjs')
      if (shareWaits(store, process.env)) wakeSharing(process.env, repo.root)
      if (!background) print(JSON.stringify(result))
    } finally { store.close() }
  },

  async doctor(args) {
    onlyOptions(args, ['--json'], ['--days'])
    const written = args.includes('--days') ? args[args.indexOf('--days') + 1] : '14'
    const days = Number(written)
    if (!/^[1-9]\d{0,2}$/.test(written) || days < 1 || days > 180) throw new Error('--days는 1에서 180까지의 정수여야 해요')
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
    const currentRepo = await workingRepo()
    const installation = currentRepo?.known
      ? await import('../src/install/release.mjs')
        .then(({ installedDoctor }) => installedDoctor({ repo: currentRepo.root }))
        .catch(() => ({ status: 'unverified' }))
      : { status: 'unverified' }
    if (installation.status === 'installed') {
      const labels = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', t3: 'T3 Code' }
      const drift = Object.entries(installation.providers).filter(([, value]) => value !== 'ok')
        .map(([name, value]) => labels[name] + (value === 'unverified' ? ' 미확인' : ' 점검 필요'))
      const release = '~/.local/share/egdesk-dev-wiki/bin/egdesk-dev-wiki release'
      if (!installation.configured && ['codex', 'claude', 'antigravity'].every(name => installation.providers[name] !== 'ok'))
        say(`개발 위키 설정: 고정판을 놓아 두었고 훅은 아직 그 판을 부르지 않아요. 옮기려면 ${release} configure로 훅 변경을 미리 보세요.`)
      else if (drift.length) say(`개발 위키 설정: ${drift.join(', ')}. ${release} doctor에서 확인하고 ${release} configure로 훅 변경을 미리 보세요. T3 Code 연결은 t3_mcp_servers_read에서 확인해 주세요.`)
      if (installation.available && installation.available !== installation.failed?.commit) say(`개발 위키 새 판을 준비했어요. ${release} update --apply로 바꿀 수 있어요.`)
    }
    if (installation.failed) say((await import('../src/install/failures.mjs')).failureText(installation.failed))
    let opened
    try { opened = await openHere({ inspect: true }) } catch (error) {
      if (installation.status === 'installed' && error.code !== 'UNSAFE_PATH' && args.includes('--json'))
        print(JSON.stringify({ node: process.version, sqlite: version, installation, wiki: { main: 'unavailable', index: 'unverified' } }, null, 2))
      throw error
    }
    const { store, repo, index: { sources } } = opened
    // 읽기 전용을 요청하지 않았는데 읽기 전용으로 열렸으면 색인을 열 수 없어 메모리 사본으로 진단하는 것이다.
    const indexFallback = store.readOnly && !isReadOnly()
    try {
      const wiki = store.health()
      const { wikiUpdateStatus } = await import('../src/wiki-editor.mjs')
      const wikiUpdates = { ...wikiUpdateStatus(store, process.env, repo), timings: store.correctionTimings(days) }
      if (wikiUpdates.upkeep) say(`위키가 다음에 스스로 할 손질 · ${wikiUpdates.upkeep.pageId} ${wikiUpdates.upkeep.next}`)
      for (const { title, pageId, next } of wikiUpdates.manualUpkeep) say(`사람이 볼 손질 · 「${title ?? pageId}」 [${pageId}] ${next}`)
      if (wikiUpdates.manualUpkeepLeft) say(`  그 밖에 ${wikiUpdates.manualUpkeepLeft}건`)
      if (wikiUpdates.manualUpkeepUnchecked) say(`  이 작업 폴더의 원문과 달라 보이지만 아직 견주지 않은 쪽 ${wikiUpdates.manualUpkeepUnchecked}개. 바뀌지 않았을 수도 있어요`)
      if (wikiUpdates.shelved) say(`바탕 문서와 기능이 함께 지워져 거둔 쪽 · ${wikiUpdates.shelved.map(({ title, pageId }) => `「${title}」 [${pageId}]`).join(', ')}. 되살리려면 wiki-upkeep --restore <쪽 ID>`)
      const { commits, editorCalls, trouble = [] } = wikiUpdates
      for (const line of trouble) say(line)
      if (commits) say(`새 커밋 · ${commits.seen}까지 위키와 견줬어요. 아직 보지 않은 커밋 ${commits.waiting ?? '?'}개${commits.skipped ? `, 답을 얻지 못하고 넘긴 묶음 ${commits.skipped.map(item => `${item.from}..${item.to}`).join(', ')}` : ''}`)
      const callLabels = { ownerSpeech: '사람의 말', reactionCause: '되물은 까닭', sourceChanged: '바뀐 문서', sourceMoved: '옮긴 문서', allSourcesDeleted: '지운 문서', commitReview: '새 커밋', commitDraft: '새 커밋 다시 묻기', expiredPage: '기한이 끝난 쪽', splitPage: '긴 쪽 나누기', renamePage: '겹친 이름', coveredPage: '저장소가 이어받은 쪽' }
      const calls = Object.entries(editorCalls).map(([kind, { calls: count, elapsedMs }]) => `${callLabels[kind] ?? kind} ${count}번 ${Math.round(elapsedMs / 1000)}초`)
      if (calls.length) say(`정리 담당을 부른 일 · ${calls.join(', ')}`)
      const timeLabels = { pending: '대기 정정', saved: '새 쪽', applied: '본문 새 판' }
      const span = seconds => seconds < 90 ? `${Math.round(seconds)}초` : seconds < 5400 ? `${Math.round(seconds / 60)}분` : `${Math.round(seconds / 3600)}시간`
      for (const [kind, { count, soon, later }] of Object.entries(wikiUpdates.timings)) {
        const parts = [soon.count && `말한 자리에서 적은 것 ${soon.count}건은 가운데 ${span(soon.medianSeconds)}`,
          later.count && `나중에 옮긴 것 ${later.count}건은 가운데 ${span(later.medianSeconds)}, 가장 긴 ${span(later.maxSeconds)}`].filter(Boolean)
        say(`발언부터 ${timeLabels[kind]}까지 (${days}일) ${count}건${parts.length ? ` · ${parts.join(', ')}` : ''}`)
      }
      if (wikiUpdates.queue) say(`T3에서 다시 찾은 말 · 대기 ${wikiUpdates.queue.queued ?? 0}건, 보류 ${wikiUpdates.queue.deferred ?? 0}건, 반영 ${wikiUpdates.queue.saved ?? 0}건`)
      const { proposals, ...feedback } = store.feedback.summary(days)
      const decision = decisionSummary(process.env, store)
      const { decisionSession, codexTrace, claudeTrace, antigravityTrace } = await sessionConsents(store)
      const { workspaceHookDeclarations } = await import('../src/capability-evidence.mjs')
      const workspaceHooks = workspaceHookDeclarations(repo.root)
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
      if (wiki.indexRebuiltAt) say(`  보조 기록이 깨져 ${wiki.indexRebuiltAt}에 새로 만들었어요. 그 앞의 전달 기록, 지난 판과 셈은 남아 있지 않아요`)
      if (indexFallback) say('  보조 색인을 열 수 없어 파일은 그대로 두고 메모리 사본으로 진단했어요. 위의 보조 상태는 그 사본의 것이에요')
      say(`원문 ${sources.checked}곳, 바뀐 원문 ${sources.stale.length}, 없는 원문 ${sources.missing.length}`)
      for (const [label, items] of [['바뀜', sources.stale], ['없음', sources.missing]]) for (const item of items) say(`  ${label}: ${item.id} <- ${item.path}`)
      say(`온톨로지 ${ontology ?? '없음'}, 코드 지도 메모 ${codeMap ?? '없음'}`)
      const { turn, page, work, search = 0, review = 0, asked = 0 } = decision.usableByPurpose
      const decisionReasons = { hooks_off: '훅 꺼짐', read_only: indexFallback ? '색인을 열 수 없음' : '읽기 전용', switch_off: '공용 설정 꺼짐',
        relay_off: '브리지의 중계 꺼짐', decision_mode_off: '앱의 결정 모델 설정 꺼짐', not_configured: '앱에 결정 모델이 준비되지 않음',
        bridge_not_running: '브리지에 연결할 수 없음', budget_exceeded: '사용 한도 도달', timeout: '응답 시간 초과' }
      const reason = decision.disabledReason ?? decision.lastOutcome?.reason
      const last = decision.lastResponse ? `${decision.lastResponse.at} (${decision.lastResponse.latencyMs ?? '?'}ms)` : '없음'
      say(`공용 결정 모델 설정 ${decision.switchOn ? '켜짐' : '꺼짐'}${decision.switchOn && !decision.enabled ? ` (${decisionReasons[reason]})` : ''}. ${decision.month} UTC ${decision.costUsd}달러 / ${decision.monthlyCapUsd}달러, 마지막 실제 응답 ${last}.${reason ? ` 판정하지 못한 까닭은 ${decisionReasons[reason] ?? reason}이에요.` : decision.lastOutcome ? '' : ' 이 장부에 호출 기록이 없어요.'}`)
      say(`장부 ${decision.ledgerRows}건 중 정상 응답 ${decision.usableResponses}건 (반응 ${turn}, 문서 ${page}, 위임 ${work}, 찾기 ${search}, 답 점검 ${review}, 묻기 전 ${asked}).`)
      if (decisionSession) say(`현재 Codex 대화의 직접 질문 설정 ${decisionSession.enabled ? '켜짐' : '꺼짐'} (대화별 동의 ${decisionSession.optedIn ? '있음' : '없음'}).`)
      say(`거절 ${decision.denied}건, 미확인 ${decision.unknown}건, 대기 ${decision.pending}건, 오류 ${decision.failed}건. 로컬로 돌아간 요청 ${decision.fallbackCount}건${decision.lastFallbackReason ? ` (마지막 까닭 ${decision.lastFallbackReason})` : ''}.`)
      say(`확인한 입력 ${decision.inputTokens}토큰, 캐시 입력 ${decision.cachedTokens}토큰, 사용량 미확인 요청의 추정 입력 ${decision.estimatedTokens}토큰.`)
      const providers = { codex: 'Codex', claude: 'Claude Code', antigravity: 'Antigravity' }
      say('이 셸에 지정된 대화의 추적 동의 (Codex는 decision-session, 나머지는 claude-trace와 antigravity-trace). 훅 실행과 실제 수신은 별도 확인이 필요합니다.')
      const consents = { on: '대화 감지, 동의 on', off: '대화 감지, 동의 off', unknown: '대화 감지, 동의 확인 못 함', unspecified: '세션 미지정', invalid: '대화 번호가 올바르지 않거나 서로 다름' }
      for (const [provider, { consent }] of Object.entries({ codex: codexTrace, claude: claudeTrace, antigravity: antigravityTrace }))
        say(`  ${providers[provider]} · ${consents[consent]}`)
      const checks = store.engineReceipts(), { deadlineClock } = await import('../src/formatter.mjs')
      const hookReceipts = Object.fromEntries([...(checks ?? [])].filter(([, at]) => at !== null))
      const unavailableProviders = Object.keys(providers).filter(provider => checks?.get(provider) === null)
      const hookReceiptEvidence = {
        available: checks !== null, event: 'state-check', scope: 'all-sessions', currentSessionDelivery: 'unknown',
        ...(unavailableProviders.length ? { unavailableProviders } : {}),
      }
      const times = checks ? Object.entries(providers).map(([provider, name]) => {
        const at = checks.get(provider)
        return `${name} ${at === null ? '확인 불가' : at ? deadlineClock(at) : '기록 없음'}`
      }).join(', ') : '확인 불가'
      say(`훅의 최근 상태 확인(이 기기의 모든 대화) · ${times}`)
      say('  상태를 확인해도 글을 보내지 않을 수 있습니다. 이 대화의 자동 수신은 미확인입니다.')
      say('이 작업 폴더의 설정 파일에 적힌 위키 훅 선언. 플러그인과 사용자 설정의 훅은 보지 않으며 설치, 승인, 실행은 별도 확인이 필요합니다.')
      const reasons = { declared: '위키 훅 명령 있음', missing_file: '설정 파일 없음', not_declared: '위키 훅 명령 없음', disabled: '위키 훅을 꺼 둠', unreadable: '파일을 안전하게 읽지 못함', invalid_format: '형식을 해석하지 못함' }
      const describe = ({ state, reason }) => `${state} (${reason}: ${reasons[reason]})`
      for (const [provider, declared] of Object.entries(workspaceHooks)) {
        say(`  ${providers[provider]} · ${declared.files.join(' + ')} · ${describe(declared)}`)
        if (declared.mainCheckout) say(`  ${providers[provider]} · 본 저장소의 ${declared.files.join(' + ')} · ${describe(declared.mainCheckout)}`)
      }
      const { corrections } = feedback
      say(`바로잡거나 앞으로 지킬 것을 정한 말 (${days}일) ${corrections.said}번 가운데 ${corrections.kept}번 위키에 남음, 같은 말을 다시 함 ${corrections.again}번${corrections.none ? `, 남길 것이 없었음 ${corrections.none}번` : ''}`)
      for (const day of corrections.byDay) say(`  ${day.date} · ${day.said}번, 남음 ${day.kept}번, 다시 함 ${day.again}번`)
      say(`앞 답에 대한 반응 (${days}일) ${feedback.measuredTurns}턴 가운데 ${feedback.reactionTurns}턴, 거센 반응 ${feedback.strongTurns}`)
      const why = feedback.byCause
      say(`되묻거나 바로잡은 말의 까닭 (${days}일) 위키에 없음 ${why.absent}, 있는데 붙지 않음 ${why.unattached}, 낡음 ${why.outdated}, 지켜지지 않음 ${why.unheeded}, 도구의 고장 ${why.machinery}, 위키와 상관없음 ${why.unrelated}, 모름 ${why.unknown}, 아직 살피지 않음 ${feedback.uncheckedTurns}`)
      const { checked, flagged, byKind, byRule, uncompared, waitingFollowups, skipped, byEngine } = feedback.answerChecks
      say(`결과를 아직 기다리는지 되물은 횟수 (${days}일) ${waitingFollowups}건`)
      say(`답변 점검 (${days}일) ${checked}건 중 재검토 후보 ${flagged}건 · 결과 대기 ${byKind.waiting}, 사용자에게 넘김 ${byKind.handoff}, 미루기 ${byKind.deferred}, 작성 지시 ${byKind.draft}, 확인 없는 짐작 ${byKind.unchecked}, 미기록 ${byKind.unrecorded}`)
      if (Object.keys(byRule).length) say(`  답이 어긴 기준 · ${Object.entries(byRule).map(([id, count]) => `[${id}] ${count}건`).join(', ')}`)
      if (uncompared.rules) say(`  결정 모델의 답을 받지 못해 대조하지 못한 기준 ${uncompared.rules}개 · 답 ${uncompared.answers}건`)
      say(`  살피지 않고 지나간 차례 ${Object.values(skipped).reduce((sum, count) => sum + count, 0)}건 · 사용자가 멈춤 ${skipped.stopped}, 사람이 시키지 않음 ${skipped.notAsked}, 다음 말이 와 있음 ${skipped.newer}, 답만 바람 ${skipped.answerOnly}, 요청이나 답을 읽지 못함 ${skipped.unread}, 점검 실패 ${skipped.failed}`)
      for (const [engine, count] of Object.entries(byEngine)) say(`  ${providers[engine]} · 살핌 ${count.checked}건, 지나감 ${count.skipped}건`)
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
      if (args.includes('--json')) print(JSON.stringify({ node: process.version, sqlite: version, data: short(storagePaths().mainPath), wiki, ...(indexFallback && { indexFallback }), sources, ontology, ontologyStructure, codeMap, decision, decisionSession, codexTrace, claudeTrace, antigravityTrace, hookReceipts, hookReceiptEvidence, workspaceHooks, installation, wikiUpdates, feedback, proposals, hookCoverage, localDecision, decisionRoute, preToolEntry }, null, 2))
      if (wiki.main !== 'ok' || wiki.index !== 'ok') process.exitCode = 1
      else if (!store.readOnly) {
        rememberNode(storagePaths().rootDir)
        say('저장소 밖에 설치된 플러그인도 이 Node를 쓰도록 적어 두었어요')
      }
    } finally { store.close() }
  },

  async 't3-mcp-config'(args) {
    onlyOptions(args, ['--json', '--readonly', '--with-desk', '--with-ontology', '--with-editor', '--this-checkout'])
    const { configuredOrigin } = await import('../src/bridge-client.mjs')
    const bridge = process.env.EGDESK_BRIDGE_URL || process.env.EGDESK_BRIDGE_PORT ? { EGDESK_BRIDGE_URL: configuredOrigin() } : {}
    if (bridge.EGDESK_BRIDGE_URL === null) throw new Error('EGDESK_BRIDGE_URL과 EGDESK_BRIDGE_PORT에는 이 컴퓨터 안의 주소만 쓸 수 있어요. 포트는 1024에서 65535까지이고 경로는 붙이지 않아요')
    const command = args.includes('--this-checkout')
      ? fileURLToPath(new URL('egdesk-dev-wiki', import.meta.url))
      : await lastingWrapper()
    const entry = (name, arg, env) => ({ name, server: { command, args: [arg], env: { EGDESK_NODE: process.execPath, ...env, ...bridge } } })
    const wiki = entry('egdesk-dev-wiki', 'mcp', { ...hookBinding(args),
      ...(args.includes('--readonly') ? { EGDESK_DEV_WIKI_READONLY: 'on' } : {}) })
    print(JSON.stringify(args.includes('--with-desk') ? [wiki, entry('egdesk', 'desk', { EGDESK_AGENT: 't3-code' })] : wiki, null, 2))
  },

  async 'antigravity-config'(args) {
    onlyOptions(args, ['--json', '--with-ontology', '--with-editor'])
    print(await configuredHooks('antigravity',await lastingWrapper(),hookBinding(args)))
  },

  async 'claude-config'(args) {
    onlyOptions(args, ['--json', '--with-ontology', '--with-editor'])
    print(await configuredHooks('claude', await lastingWrapper(), hookBinding(args)))
  },

  'antigravity-trace': localTrace('antigravity'),
  'claude-trace': localTrace('claude'),

  async 'codex-config'(args) {
    onlyOptions(args, ['--json', '--with-ontology', '--with-editor'])
    const wrapper = await lastingWrapper()
    const binding = hookBinding(args)
    const hooks = await configuredHooks('codex',wrapper,binding)
    if (args.includes('--json')) return print(hooks)
    const entries=Object.entries({EGDESK_NODE:process.execPath,...binding})
      .map(([key,value])=>key+' = '+JSON.stringify(value))
    print(`# 아래 설정은 <저장소>/.codex/config.toml에 넣는다\n[mcp_servers.egdesk_dev_wiki]\ncommand = ${JSON.stringify(wrapper)}\nargs = ["mcp"]\nenv_vars = ["T3CODE_THREAD_ID"]\nenv = { ${entries.join(', ')} }\n`)
    print(`# 아래 정의는 본 저장소의 .codex/hooks.json에 기존 항목과 합친다. 연결된 작업 폴더에서만 등록하면 목록에 없을 수 있다.\n# Codex의 /hooks에서 실제 목록과 명령을 검토한 뒤 신뢰한다.\n${hooks}`)
  },
}

// Both local-only readers share the same consent, path and save checks.
function localTrace(provider) {
  return async args => {
    const claude = provider === 'claude'
    const name = claude ? 'Claude Code' : 'Antigravity'
    const [action, file] = args
    if (action === 'reader') {
      if (args.length !== 2 || !path.isAbsolute(file) || !file.endsWith('.html'))
        throw new Error(provider + '-trace reader <절대경로.html>')
    } else if (args.length !== 1 || !['on', 'off', 'status', 'show'].includes(action)) {
      throw new Error(provider + '-trace on|off|status|show|reader')
    }
    const { openDevWikiStore, openPromptTraceStore } = await import('../src/store.mjs')
    const { rootKeyOf } = await import('../src/indexer.mjs')
    const { capabilityDeliveryScope } = await import('../src/readers.mjs')
    const api = claude ? await import('../src/claude-trace.mjs') : await import('../src/antigravity-trace.mjs')
    const inspect = claude ? api.claudePromptTrace : api.antigravityPromptTrace
    const env = process.env
    const { id: sessionId, valid } = await localTraceSession(provider)
    const repo = await workingRepo()
    if (!repo?.known || !valid)
      throw new Error('EG-Desk 작업 폴더와 ' + name + ' 대화 번호를 확인해 주세요.')
    if (action === 'show') return print(JSON.stringify(inspect({ env, root: repo.root, sessionId })))
    if (action === 'reader') {
      if (isReadOnly()) throw new Error('읽기 전용에서는 개인용 사본을 만들지 않아요.')
      const checkFolder = await copyFolderCheck(file)
      checkFolder()
      let stillCurrent
      const trace = inspect({ env, root: repo.root, sessionId, onValidate: fn => { stillCurrent = fn } })
      if (trace.status !== 'available') throw new Error('이 ' + name + ' 대화의 동의와 고정된 개발 위키를 확인해 주세요.')
      if (claude) {
        // Older readers discard a host submission that predates the hook.
        // Never report a saved count for entries the renderer would omit.
        const reader = await import('../../../apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceConversationTrace.mjs')
          .catch(() => null)
        if (!reader?.conversationMoments) throw new Error('이 설치에서 개인용 대화 리더를 찾을 수 없어요.')
        if (reader.conversationMoments(trace)?.entries.length !== trace.entries.length)
          throw new Error('이 리더에서 Claude Code의 제출 시각을 모두 표시할 수 없어 사본을 저장하지 않았어요.')
      }
      const html = await renderPrivateCopy(repo.root, trace)
      // 그리는 동안 동의를 거두거나 기록이 바뀌었으면 저장하지 않는다.
      if (!stillCurrent()) throw new Error('저장 전에 동의 상태나 대화 기록이 바뀌었어요. 다시 확인해 주세요.')
      checkFolder()
      savePrivateCopy(file, html)
      return print(JSON.stringify({ status: 'saved', count: trace.entries.length }))
    }
    if (action !== 'status' && isReadOnly()) throw new Error('읽기 전용에서는 대화 설정을 바꾸지 않아요.')
    if (action === 'on' && !capabilityDeliveryScope(env, repo.root, { pinnedOnly: true }))
      throw new Error('훅과 같은 개발 위키 프로필을 지정해 주세요.')
    let store
    try {
      store = action === 'status' ? openPromptTraceStore() : openDevWikiStore()
      store.rootKey = rootKeyOf(repo.root)
      if (action !== 'status') {
        if (claude) store.setClaudePromptOptIn(sessionId, action === 'on')
        else store.setAntigravityPromptOptIn(sessionId, action === 'on')
      }
      print(JSON.stringify({ optedIn: store.readPromptConsent(sessionId, provider) }))
    } catch {
      if (action === 'status') return print(JSON.stringify({ status: 'unavailable' }))
      throw new Error('이 대화의 로컬 대조 설정을 저장할 수 없어요.')
    } finally { store?.close() }
  }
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
