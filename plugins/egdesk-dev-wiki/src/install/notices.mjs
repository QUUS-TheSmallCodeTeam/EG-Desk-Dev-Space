import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { findRepo } from '../readers.mjs'
import { failureText, repeatedFailure } from './failures.mjs'
import { fetchLater, followed, shortName } from './follow.mjs'
import { atomicFile, commitId, gitEnv, installHome, json, managedRelease, privateDir, readJson, releaseState, stat } from './paths.mjs'

const day = 86_400_000
const fourHours = day / 6
const reconnect = '개발 위키의 판이 바뀌었어요. 열린 MCP 연결은 하던 요청을 마친 뒤 T3 Code에서 다시 연결해 주세요.'
// 고정판은 Claude 플러그인을 꺼서 어느 엔진의 셸에서도 이름만으로는 명령을 찾지 못한다. 판이 바뀌어도 남는 실행 파일의 자리를 적는다.
const command = base => '"' + path.join(base, 'bin/egdesk-dev-wiki') + '"'
const availableText = (base, available) => {
  const failed = repeatedFailure(base)
  return failed?.commit === available ? failureText(failed) : `개발 위키 새 판을 준비했어요. 바꾸려면 ${command(base)} release update --apply를 실행해 주세요.`
}

export function runningRelease(url, env = process.env) {
  try {
    const loaded = managedRelease(url)
    if (!loaded || installHome(env) !== loaded.base) return null
    return loaded
  } catch { return null }
}

export function mcpReleaseNotice(url, env) {
  try {
    const loaded = runningRelease(url, env)
    if (!loaded) return null
    const active = releaseState(loaded.base)
    if (active && active.commit !== loaded.commit) return { ...active, loaded: loaded.commit, reconnectRequired: true, note: reconnect }
    const available = readJson(path.join(loaded.base, 'available.json'))?.commit
    return { loaded: loaded.commit, ...(commitId.test(available ?? '') && active?.commit !== available && { available, note: availableText(loaded.base, available) }) }
  } catch { return null }
}

// Desk responses are visible to outside clients. Do not include installation
// paths, local branch names, upgrade commands or any other state.json fields.
export function deskReleaseStatus(url, env = process.env) {
  const loaded = runningRelease(url, env)
  if (!loaded) return null
  let active
  try { active = releaseState(loaded.base) } catch { /* unreadable during maintenance */ }
  if (!active) return { status: 'unknown', loaded: loaded.commit, note: '책상의 설치판을 확인하지 못했습니다.' }
  if (active.commit === loaded.commit) return { status: 'unchanged', loaded: loaded.commit }
  return {
    status: 'changed', loaded: loaded.commit, commit: active.commit, reconnectRequired: true,
    note: '책상 연결이 이전 판입니다. 배치는 desk_inspect로 확인하고 하던 요청을 마친 뒤 T3 Code에서 이 MCP를 다시 연결하세요.',
  }
}

function workspace(input, agy) {
  const workspaces = agy && Array.isArray(input.workspacePaths) ? input.workspacePaths : []
  const paths = input.cwd ? [input.cwd] : [...workspaces, process.cwd()]
  for (let value of paths) {
    if (typeof value !== 'string') continue
    if (value.startsWith('file://')) {
      try { value = new URL(value).pathname; value = decodeURIComponent(value) } catch { continue }
    }
    if (!path.isAbsolute(value)) continue
    const repo = findRepo(value)
    if (repo?.known) return repo.root
  }
  return null
}
// 위키 글은 이미 엔진이 받는 한도에 맞춰 나온다. Claude는 훅 하나의 글을 10,000자에서, Codex는 훅 선언의
// additionalContextLimit에서 끊는다. 안내가 들어갈 자리가 없으면 위키 글을 자르지 않고 안내를 뺀다.
const CAP = { claude: { SessionStart: 9900, UserPromptSubmit: 9900 }, codex: { SessionStart: 5000, UserPromptSubmit: 8000 } }
function roomFor(output, provider, event) {
  const cap = CAP[provider]?.[event]
  if (!cap) return Infinity
  const body = output ? JSON.parse(output).hookSpecificOutput?.additionalContext : ''
  return cap - (body ? body.length + 2 : 0)
}
function addNotice(output, message, agy, event) {
  const object = output ? JSON.parse(output) : {}
  if (agy) {
    const step = object.injectSteps?.[0]?.systemMessage
    if (step && typeof step.systemMessage === 'string') step.systemMessage = message + '\n\n' + step.systemMessage
    else object.injectSteps = [{ systemMessage: { systemMessage: message } }, ...object.injectSteps ?? []]
  } else {
    const body = object.hookSpecificOutput ??= { hookEventName: event }
    body.additionalContext = [message, body.additionalContext].filter(Boolean).join('\n\n')
  }
  return JSON.stringify(object)
}

/** 이 컴퓨터에서 그 동안(하루나 네 시간) 처음 하는 일이면 그 표시의 자리, 이미 했으면 null. */
function first(base, what, span) {
  const file = path.join(base, 'notices', createHash('sha256').update([what, span, Math.floor(Date.now() / span)].join('\0')).digest('hex') + '.json')
  return stat(file) ? null : file
}
/** 함께 열린 다른 대화가 먼저 적었으면 던진다. */
function mark(file) {
  privateDir(path.dirname(file), { create: true })
  fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
}

/** 놓인 판이 따라가는 가지(없으면 원격 기본 가지)보다 뒤처졌다는 말. 한 컴퓨터에서 네 시간에 한 대화에만, 같은 판은 하루에 한 번만 준다. 받아 오기는 뒤에서 하므로 새로 온 것은 다음 대화가 안다. */
function behindNotice(base, repo, { commit, previous, branch }, room, env) {
  const told = first(base, 'behind', fourHours)
  if (!told) return ''
  const git = (...args) => spawnSync('/usr/bin/git', ['-C', repo, ...args], { env: gitEnv, encoding: 'utf8', timeout: 400 })
  const rows = followed(repo, branch)
  const fetched = env.EGDESK_DEV_WIKI_FETCH !== 'off' && first(base, 'fetch', fourHours)
  if (fetched) try { mark(fetched); fetchLater(repo, rows.map(([name]) => name)) } catch { /* 다른 대화가 받아 오고 있다. */ }
  for (const [name, head] of rows) {
    // 앞 판이 더 새 판이면 사람이 되돌린 것이다. 그 판을 다시 권하지 않는다.
    if ([commit, previous, repeatedFailure(base)?.commit].includes(head)) continue
    const same = first(base, head, day)
    if (!same) return ''
    // 놓인 판에만 있는 커밋이 있으면 갈라진 것이다. 그 가지를 놓으면 그 커밋을 잃으므로 권하지 않는다.
    const [ours, behind] = git('rev-list', '--left-right', '--count', `${commit}...${head}`).stdout.trim().split('\t')
    if (ours !== '0' || git('diff-tree', '--quiet', commit, head, '--', 'plugins/egdesk-dev-wiki').status !== 1) continue
    const short = shortName(name)
    const text = `이 컴퓨터에 놓인 개발 위키가 ${short}보다 커밋 ${behind}개 뒤예요. 새 판을 준비하려면 답을 마치고 뒤에서 ${command(base)} release stage --ref ${short} --apply를 실행해 주세요.`
    if (text.length > room) return ''
    mark(told)
    mark(same)
    return text
  }
  return ''
}

export async function withInstallNotice({ url, output, handler, event, raw, env = process.env }) {
  if (env.EGDESK_DEV_WIKI_HOOKS === 'off' || !['SessionStart', 'UserPromptSubmit', 'PreInvocation'].includes(event)) return output
  try {
    const base = installHome(env)
    if (!stat(path.join(base, 'current'))) return output
    const agy = handler === 'runAntigravityHook'
    const input = JSON.parse(raw)
    if (agy && ((input.hookEventName && input.hookEventName !== event) || (event === 'PreInvocation' && input.invocationNum !== 0))) return output
    const active = releaseState(base)
    const repo = workspace(input, agy)
    if (!active || !repo) return output
    const id = agy ? input.conversationId : input.session_id
    const provider = agy ? 'antigravity' : (env.CLAUDE_PROJECT_DIR || env.CLAUDECODE ? 'claude' : 'codex')
    const loaded = runningRelease(url, env)?.commit
    const available = readJson(path.join(base, 'available.json'))?.commit
    const fresh = commitId.test(available ?? '') && available !== active.commit
    const room = roomFor(output, provider, event)
    let message = ''
    if (event === 'SessionStart') {
      const { installedDoctor } = await import('./release.mjs')
      const { engineLabels } = await import('./settings.mjs')
      const check = installedDoctor({ base, repo, env })
      // 훅 설정을 적은 적이 없거나 되돌린 폴더에는 어긋난 것이 없다. 최근에 대조하지 않았다는 것만으로 확인을 시키지도 않는다.
      const drift = Object.entries(check.providers ?? {}).filter(([, state]) => ['stale', 'missing'].includes(state)).map(([name]) => engineLabels[name])
      if (!loaded) drift.unshift('현재 훅')
      if (!check.configured) drift.length = 0
      if (drift.length) message = `${drift.join(', ')}의 개발 위키 연결을 점검해 주세요. ${command(base)} release doctor에서 확인할 수 있어요.`
      if (message.length > room) message = ''
    }
    if (typeof id === 'string' && id.length > 0 && id.length < 200) {
      const key = createHash('sha256').update(provider + '\0' + repo + '\0' + id).digest('hex')
      const file = path.join(base, 'notices', key + '.json')
      const previous = readJson(file)
      let version = ''
      if (fresh && previous?.available !== available) version = availableText(base, available)
      else if (active.previous && (previous?.commit !== active.commit) && (previous || event !== 'SessionStart')) version = reconnect
      const deferred = version !== '' && (message ? message.length + 1 : 0) + version.length > room
      if (deferred) version = ''
      if (version) message = message ? message + ' ' + version : version
      if (event === 'SessionStart' || version) {
        try {
          privateDir(path.dirname(file), { create: true })
          // 자리가 없어 미룬 안내는 받은 것으로 적지 않는다. 다음 말에서 다시 본다.
          atomicFile(file, json(deferred ? { commit: previous?.commit ?? active.commit, available: previous?.available ?? null, at: Date.now() }
            : { commit: active.commit, available: fresh ? available : null, at: Date.now() }))
        } catch { /* A full disk still allows an advisory. */ }
      }
    }
    if (!message && !fresh && loaded && event === 'SessionStart' && input.source !== 'compact') message = behindNotice(base, repo, active, room, env)
    return message ? addNotice(output, message, agy, event) : output
  } catch { return output }
}

export function pruneNotices(base) {
  try {
    const directory = privateDir(path.join(base, 'notices'))
    const cutoff = Date.now() - 30 * day
    for (const name of fs.readdirSync(directory)) {
      const file = path.join(directory, name)
      if (/^[a-f0-9]{64}\.json$/.test(name) && stat(file)?.mtimeMs < cutoff) fs.rmSync(file, { force: true })
    }
  } catch { /* advisory only */ }
}

export async function requestManagedBridge(url, env = process.env) {
  if (!runningRelease(url, env)) return
  try {
    const { kickManagedBridge } = await import('../../../../apps/firefox-ui-demo/helper/egdesk-managed-bridge.mjs')
    kickManagedBridge(env)
  } catch { /* The tool can still report the desk as offline. */ }
}
