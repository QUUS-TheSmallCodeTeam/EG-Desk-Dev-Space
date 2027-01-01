import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { findRepo, mainCheckoutForHooks } from '../readers.mjs'
import { containsSecret } from '../sanitizer.mjs'
import { absolute, atomicFile, atomicLink, commitId, gitEnv, installHome, json, own, privateDir, readJson, releaseState, stat, wrapperPath } from './paths.mjs'
import { applyConfig, configPlan, providerState, publicPlan, restoreConfig } from './settings.mjs'
import { backupData, bindingFor, restoreData } from './data.mjs'
import { pruneNotices } from './notices.mjs'
import { clearFailure, failedRelease, repeatedFailure } from './failures.mjs'
import { branchNamed, followText } from './follow.mjs'

const app = 'apps/firefox-ui-demo'
const plugin = 'plugins/egdesk-dev-wiki'
// Claude의 폴더형 마켓플레이스가 이 판을 가리킨다. 목록과 거기 적힌 플러그인이 함께 있어야 읽힌다.
const marketplace = ['.claude-plugin', 'plugins/code-map']
const commands = 'install|stage|update|rollback|configure|restore-config|doctor|t3|backup|restore-data|bridge|remove'
const flags = ['--apply', '--with-ontology', '--record', '--json', '--off']
const values = ['--repo', '--ref', '--id', '--from', '--to', '--t3-snapshot', '--codex-hooks', '--claude-hooks', '--antigravity-hooks', '--project-root', '--port', '--data-dir']
const accepted = {
  install: ['--apply', '--repo', '--ref', '--with-ontology'], stage: ['--apply', '--repo', '--ref', '--with-ontology'],
  update: ['--apply', '--repo', '--ref', '--with-ontology'], rollback: ['--apply', '--repo', '--with-ontology'],
  configure: ['--apply', '--repo', '--with-ontology', '--codex-hooks', '--claude-hooks', '--antigravity-hooks'],
  'restore-config': ['--apply', '--id'], doctor: ['--json', '--repo', '--t3-snapshot'],
  t3: ['--repo', '--from', '--with-ontology', '--record', '--project-root'],
  bridge: ['--apply', '--port', '--data-dir', '--off'],
  remove: ['--apply', '--repo', '--codex-hooks', '--claude-hooks', '--antigravity-hooks'],
  backup: ['--apply', '--to', '--with-ontology'], 'restore-data': ['--apply', '--from', '--to'],
}
function options(action, args) {
  const result = {}
  for (let i = 0; i < args.length; i++) {
    const key = args[i]
    if (!accepted[action]?.includes(key) || Object.hasOwn(result, key)) throw new Error('알 수 없거나 중복된 옵션이에요: ' + JSON.stringify(key))
    const value = flags.includes(key) ? true : args[++i]
    if (!value || (values.includes(key) && value.startsWith('--'))) throw new Error('값이 필요한 옵션이에요: ' + key)
    result[key] = value
  }
  return result
}
function git(repo, args, output = {}) {
  const done = spawnSync('/usr/bin/git', ['-C', repo, ...args], { env: gitEnv, timeout: 60_000, encoding: 'utf8', ...output })
  if (done.status !== 0) throw new Error('저장소 또는 배포할 커밋을 읽지 못했어요. 저장소와 커밋을 확인해 주세요.')
  return done.stdout?.trim()
}
function repository(opts) {
  const named = opts['--repo'] ? fs.realpathSync(absolute(opts['--repo'])) : process.cwd()
  const repo = findRepo(named)
  if (!repo?.known) throw new Error('EG-Desk 작업 폴더에서 실행하거나 --repo를 지정해 주세요.')
  return repo.root
}

function releasePath(base, sha) { return path.join(base, 'releases', sha) }
function initBase(base) {
  for (const name of ['', 'bin', 'releases', 'activations', 'interface']) privateDir(path.join(base, name), { create: true })
  const launcher = path.join(base, 'bin/egdesk-dev-wiki')
  const wanted = fs.readFileSync(new URL('launcher.sh', import.meta.url))
  if (!stat(launcher)) atomicFile(launcher, wanted, 0o700)
  else {
    const installed = fs.readFileSync(launcher)
    const current = path.join(base, 'current/release', plugin, 'src/install/launcher.sh')
    if (!installed.equals(wanted) && stat(current) && installed.equals(fs.readFileSync(current))) atomicFile(launcher, wanted, 0o700)
  }
}
function installNode(base, repo, sha) {
  const existing = path.join(releasePath(base, sha), app, '.node-version')
  const pin = stat(existing) ? fs.readFileSync(existing, 'utf8').trim() : git(repo, ['show', sha + ':' + app + '/.node-version'])
  if (!/^24\.\d+\.\d+$/.test(pin) || process.version !== 'v' + pin) throw new Error('이 커밋이 고정한 Node로 실행해 주세요.')
  const dest = path.join(base, 'node')
  if (!stat(dest)) {
    const draft = path.join(base, '.node-' + randomUUID())
    try {
      fs.copyFileSync(process.execPath, draft, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
      fs.chmodSync(draft, 0o700)
      fs.renameSync(draft, dest)
    } finally { fs.rmSync(draft, { force: true }) }
  }
  // 방금 옮긴 실행 파일은 macOS가 처음 한 번 검사한다. 바쁜 맥에서는 그것만 4초를 넘긴다.
  if (!stat(dest)?.isFile() || spawnSync(dest, ['--version'], { encoding: 'utf8', timeout: 30_000 }).stdout?.trim() !== process.version)
    throw new Error('고정한 Node 판을 확인할 수 없어요.')
}

async function guard(base, operation) {
  privateDir(base)
  const target = path.join(base, 'change.lock')
  const fd = fs.openSync(target, fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK, 0o600)
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o077))
      throw new Error('개발 위키의 변경 잠금을 확인해 주세요.')
    const [program, args] = process.platform === 'darwin' ? ['/usr/bin/lockf', ['-s', '-t', '0', '3']] : ['flock', ['-n', '-E', '75', '3']]
    const lock = spawnSync(program, args, { stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 1500 })
    if (lock.status === 75) throw new Error('개발 위키의 다른 변경이 끝난 뒤 다시 실행해 주세요.')
    if (lock.status !== 0) throw new Error('개발 위키의 변경 잠금을 얻지 못했어요.')
    return await operation()
  } finally { fs.closeSync(fd) }
}

function materialize(base, repo, sha) {
  const finalPath = releasePath(base, sha)
  if (stat(finalPath)) return { dir: privateDir(finalPath), fresh: false }
  const dir = fs.mkdtempSync(path.join(base, 'releases/.checking-'))
  const tar = path.join(dir, 'release.tar')
  try {
    git(repo, ['archive', '--format=tar', '--output=' + tar, sha, 'AGENTS.md', app, plugin, ...marketplace, 'docs', 'ideas', 'ontology'])
    const unpack = spawnSync('/usr/bin/tar', ['-xf', tar, '-C', dir], { timeout: 60_000 })
    if (unpack.status !== 0) throw new Error('개발 위키와 책상 MCP 파일을 풀지 못했어요.')
    fs.rmSync(tar)
    return { dir, fresh: true }
  } catch (error) { fs.rmSync(dir, { recursive: true, force: true }); throw error }
}

function probeCommand(node, args, env, root, input) {
  return spawnSync(node, ['--no-warnings', ...args], { env, cwd: root, input,
    encoding: 'utf8', timeout: 9500, maxBuffer: 2 * 1024 * 1024 })
}

const rpc = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params })
function probeOutput(node, cli, command, inputs, env, repo) {
  const output = probeCommand(node, [cli, command], env, repo, inputs.map(item => JSON.stringify(item)).join('\n') + '\n')
  if (output.status !== 0) throw new Error(command + ' MCP를 시작할 수 없어요.')
  const replies = new Map(output.stdout.trim().split('\n').filter(Boolean).map(line => {
    const reply = JSON.parse(line)
    return [reply.id, reply]
  }))
  return id => {
    const reply = replies.get(id)
    if (!reply?.result || reply.result.isError === true) throw new Error(command + ' MCP가 자체 점검에 응답하지 않았어요.')
    return reply.result
  }
}

async function smoke(base, candidate, repo, binding) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-install-')))
  try {
    const env = { HOME: home, USERPROFILE: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8',
      EGDESK_DATA_DIR: path.join(home, 'data'), EGDESK_BRIDGE_PORT: '1',
      EGDESK_DEV_WIKI_DECISION: 'off', EGDESK_DEV_WIKI_HOOKS: 'on' }
    const node = path.join(base, 'node')
    const cli = path.join(candidate, wrapperPath + '.mjs')
    const supervisor = path.join(path.dirname(cli), 'managed-hook.mjs')
    const common = { source: 'startup', cwd: repo, hook_event_name: 'SessionStart' }
    for (const [engine, verb, body, shape, extra] of [
      ['Codex', 'hook', { ...common, session_id: 'install-codex' }, value => value.hookSpecificOutput?.additionalContext, {}],
      ['Claude', 'hook', { ...common, session_id: 'install-claude' }, value => value.hookSpecificOutput?.additionalContext, { CLAUDE_PROJECT_DIR: repo }],
      ['Antigravity', 'hook-agy', { cwd: repo, hookEventName: 'SessionStart', conversationId: 'install-agy' }, value => value.injectSteps?.[0]?.systemMessage?.systemMessage, {}],
    ]) {
      const checked = probeCommand(node, [supervisor, verb, 'SessionStart'], { ...env, ...extra }, repo, JSON.stringify(body))
      if (checked.status !== 0 || !checked.stdout || !shape(JSON.parse(checked.stdout))) throw new Error(engine + ' 세션 시작 훅이 자체 점검에 응답하지 않았어요.')
    }
    const hello = rpc(1, 'initialize', { protocolVersion: '2025-06-18' })
    const wiki = probeOutput(node, cli, 'mcp', [hello, rpc(2, 'tools/list'), rpc(3, 'tools/call',
      { name: 'wiki_catalog', arguments: { cwd: repo } }), rpc(4, 'tools/call',
      { name: 'wiki_get', arguments: { cwd: repo, ids: ['rule/active-path'] } })], env, repo)
    if (wiki(1).serverInfo?.name !== 'egdesk-dev-wiki' || !wiki(2).tools?.some(tool => tool.name === 'wiki_get') ||
        !JSON.stringify(wiki(3)).includes('rule/active-path') || !JSON.stringify(wiki(4)).includes('rule/active-path'))
      throw new Error('위키 MCP에서 목차와 원문을 읽지 못했어요.')
    const desk = probeOutput(node, cli, 'desk', [hello, rpc(2, 'tools/list')], env, repo)
    if (!desk(1).serverInfo || !desk(2).tools?.some(tool => tool.name === 'egdesk'))
      throw new Error('책상 MCP에서 egdesk 도구를 읽지 못했어요.')
    const doctor = probeCommand(node, [cli, 'doctor', '--json'], env, repo)
    const status = doctor.status === 0 && JSON.parse(doctor.stdout)
    if (status?.wiki?.main !== 'ok' || status?.wiki?.index !== 'ok' || !status.wiki.pages)
      throw new Error('새 판에서 위키 자료를 열지 못했어요.')
    const { storagePaths } = await import('../schema.mjs')
    if (stat(storagePaths().mainPath) || binding.EGDESK_DEV_WIKI_ONTOLOGY_DIR) {
      const snapshot = path.join(home, 'existing')
      const restored = path.join(home, 'restored')
      await backupData(process.env, binding, snapshot)
      const copy = await restoreData(process.env, snapshot, restored, true)
      const inspected = probeCommand(node, [cli, 'doctor', '--json'], { ...env, EGDESK_DATA_DIR: restored, EGDESK_DEV_WIKI_AGENT_ID: copy.agent,
        ...(copy.profile && { EGDESK_DEV_WIKI_ONTOLOGY_DIR: copy.ontologyDir, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: copy.profile }) }, repo)
      const status = inspected.status === 0 && JSON.parse(inspected.stdout)
      if (status?.wiki?.main !== 'ok' || status?.wiki?.index !== 'ok' || (copy.profile && status.ontology === null))
        throw new Error('지금 쓰는 자료의 사본을 새 판에서 읽지 못했어요.')
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }) }
}

function activate(base, commit, previous, branch) {
  const name = 'activations/' + randomUUID()
  const dir = privateDir(path.join(base, name), { create: true })
  atomicFile(path.join(dir, 'state.json'), json({ commit, previous, branch }))
  fs.symlinkSync('../../releases/' + commit, path.join(dir, 'release'))
  atomicLink(path.join(base, 'current'), name)
}
/** 준비해 둔 판이 방금 놓은 판이거나 그보다 오래됐으면 치운다. 남겨 두면 새 판이 있다는 안내가 옛 판으로 되돌리게 한다. */
export function retireStaged(base, repo, sha) {
  const file = path.join(base, 'available.json')
  const staged = readJson(file)?.commit
  if (!commitId.test(staged ?? '')) return
  if (staged === sha || spawnSync('/usr/bin/git', ['-C', repo, 'merge-base', '--is-ancestor', staged, sha],
    { env: gitEnv, timeout: 10_000, stdio: 'ignore' }).status === 0) fs.rmSync(file, { force: true })
}
function pinInterface(base, from) {
  for (const name of ['hooks.json', 'codex-hooks.json', 'antigravity-hooks.json']) {
    const target = path.join(base, 'interface', name)
    if (!stat(target)) atomicFile(target, fs.readFileSync(path.join(from, plugin, 'hooks', name)))
  }
}

function scopeFile(base, repo, dir) {
  return path.join(base, dir, createHash('sha256').update(repo).digest('hex') + '.json')
}
export function configuredPaths(base, repo) {
  return readJson(scopeFile(base, repo, 'configured')) ?? {}
}
/** 훅 설정을 적어 둔 폴더. 따로 적지 않은 worktree는 본 저장소의 것을 함께 쓴다. 적은 적이 없으면 null. */
function configuredRepo(base, repo) {
  return [repo, mainCheckoutForHooks(repo)].find(root => root && stat(scopeFile(base, root, 'configured'))) ?? null
}

const names = { 'egdesk-dev-wiki': 'mcp', egdesk: 'desk', 'egdesk-project': 'desk' }
const has = (v, key) => Object.hasOwn(v, key)
function projectRoot(item, selected) {
  if (selected) return fs.realpathSync(absolute(selected))
  if (typeof item.command !== 'string' || !item.command.endsWith('/' + wrapperPath)) return null
  const root = item.command.slice(0, -wrapperPath.length - 1)
  return findRepo(root)?.root === root ? root : null
}

const isProjectDesk = (name, env) => name === 'egdesk-project' || (name === 'egdesk' && !!env?.EGDESK_PROJECT_DESK)

// The pinned launcher and the checkout that owns the profile can be different.
// Check the same checkout key as run-egdesk-project without opening a desk.
function matchesProjectDesk(env) {
  const root = env?.EGDESK_PROJECT_DESK_ROOT
  const dir = env?.EGDESK_DATA_DIR
  if (typeof root !== 'string' || !path.isAbsolute(root)) return false
  try {
    if (fs.realpathSync.native(root) !== root || !fs.statSync(root).isDirectory()) return false
  } catch { return false }
  if (dir === undefined) return true // Older desk registrations only stored the launcher.
  const key = createHash('sha256').update(root).digest('hex').slice(0, 20)
  return typeof dir === 'string' && path.isAbsolute(dir) && path.normalize(dir) === dir &&
    dir.endsWith(path.sep + path.join('.egdesk-projects', key, 'data'))
}

export function t3Entries(base, repo, source, binding = {}, selectedProject) {
  const command = path.join(base, 'bin/egdesk-dev-wiki')
  const servers = source ? source.servers : { 'egdesk-dev-wiki': null, egdesk: null }
  if (!own(servers)) throw new Error('T3 Code의 t3_mcp_servers_read 결과에서 servers를 확인해 주세요.')
  const updates = [], undo = []
  for (const [name, arg] of Object.entries(names)) {
    if (!has(servers, name)) continue
    const old = servers[name]
    if (old?.url) throw new Error('같은 이름의 다른 연결이 있어요. T3 Code에서 확인해 주세요.')
    if (containsSecret(old)) throw new Error('T3 Code 설정에 비밀값처럼 보이는 글이 있어요. 저장된 참조로 읽은 결과를 사용해 주세요.')
    const env = { ...old?.env }
    delete env.EGDESK_NODE
    if (name === 'egdesk-dev-wiki') Object.assign(env, binding)
    if (name !== 'egdesk-dev-wiki') env.EGDESK_AGENT ??= 't3-code'
    if (isProjectDesk(name, env)) {
      if (selectedProject || !env.EGDESK_PROJECT_DESK_ROOT) env.EGDESK_PROJECT_DESK_ROOT = projectRoot(old ?? {}, selectedProject)
      if (!matchesProjectDesk(env)) throw new Error('전용 책상의 데이터 폴더에 맞는 원래 작업 폴더를 --project-root로 지정해 주세요.')
    }
    if (!old && name === 'egdesk-dev-wiki') env.EGDESK_DEV_WIKI_ROOT = repo
    const server = { ...old, command, args: [arg], env }
    if (!isDeepStrictEqual(old, server)) {
      updates.push({ name, server })
      undo.push({ name, server: old ?? null })
    }
  }
  return { updates, undo }
}

function t3Inspection(base, snapshot) {
  if (!own(snapshot?.servers)) return 'unverified'
  const command = path.join(base, 'bin/egdesk-dev-wiki')
  const namesInScope = Object.keys(names).filter(name => has(snapshot.servers, name))
  if (!namesInScope.length) return 'missing'
  for (const key of namesInScope) {
    const entry = snapshot.servers[key]
    if (!entry || entry.enabled === false || entry.command !== command || !isDeepStrictEqual(entry.args, [names[key]]) ||
        entry.env?.EGDESK_NODE || (isProjectDesk(key, entry.env) && !matchesProjectDesk(entry.env)) ||
        /[/](?:tmp|\.tmp)[/]/.test(entry.env?.EGDESK_DEV_WIKI_ONTOLOGY_DIR ?? '')) return 'stale'
  }
  return 'ok'
}

export function installedDoctor({ repo, snapshot, env = process.env, base = installHome(env) }) {
  const active = releaseState(base)
  const staged = readJson(path.join(base, 'available.json'))?.commit
  const failed = repeatedFailure(base)
  if (!active) return { status: 'missing', ...(failed && { failed }) }
  const configured = configuredRepo(base, repo)
  const site = configured ?? repo
  const saved = snapshot ? null : readJson(scopeFile(base, site, 't3-observations'))
  const t3 = snapshot ? t3Inspection(base, snapshot) : saved && Date.now() - saved.at < 86_400_000 ? saved.status : 'unverified'
  return { status: 'installed', ...active, ...(commitId.test(staged ?? '') && staged !== active.commit && { available: staged }), ...(failed && { failed }),
    configured, providers: { ...providerState(base, site, env, configuredPaths(base, site)), t3 } }
}

async function changeRelease(base, repo, action, opts, binding) {
  const old = releaseState(base)
  const available = readJson(path.join(base, 'available.json'))
  const ref = opts['--ref'] ?? 'HEAD'
  const ready = action === 'rollback' ? { commit: old?.previous, branch: old?.branch } : action === 'update' && !opts['--ref'] && available?.commit ? available : null
  const sha = ready ? ready.commit : git(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
  if (!commitId.test(sha ?? '')) throw new Error('되돌릴 앞 판이 없어요.')
  // 새 판을 찾을 가지. 커밋 번호나 원격에 없는 가지로 놓았으면 쓰던 가지를 잇고, 적힌 것이 없으면 지금 작업 폴더의 가지에서 정한다.
  const branch = (ready ? ready.branch : branchNamed(repo, ref)) ?? old?.branch ?? branchNamed(repo, 'HEAD')
  const plan = { action, commit: sha, ...(branch && { branch }), follows: followText(repo, branch), current: old?.commit ?? null, target: releasePath(base, sha), applied: false }
  if (!opts['--apply']) return plan
  if (action === 'install' && old && old.commit !== sha) throw new Error('이미 쓰는 판이 있어요. release update로 바꿔 주세요.')
  if (action !== 'stage' && old?.commit === sha) {
    if (branch && branch !== old.branch) activate(base, sha, old.previous, branch)
    return { ...plan, applied: true }
  }
  let candidate = {}
  try {
    installNode(base, repo, sha)
    candidate = materialize(base, repo, sha)
    await smoke(base, candidate.dir, repo, binding)
    if (candidate.fresh) fs.renameSync(candidate.dir, plan.target)
    if (action === 'stage') atomicFile(path.join(base, 'available.json'), json({ commit: sha, branch }))
    else {
      pinInterface(base, plan.target)
      activate(base, sha, old?.commit ?? null, branch)
      // 새 판의 목차와 원문을 여기서 읽어 둔다. 미루면 다음에 여는 대화의 시작 훅이 떠안고, 바쁜 맥에서는 시한에 끊겨 그 대화가 글을 통째로 잃는다.
      spawnSync(path.join(base, 'node'), ['--no-warnings', path.join(plan.target, wrapperPath + '.mjs'), 'index'], { cwd: repo, stdio: 'ignore', timeout: 60_000 })
      if (action !== 'rollback') retireStaged(base, repo, sha)
    }
    pruneNotices(base)
    clearFailure(base)
    return { ...plan, applied: true, checked: ['Codex', 'Claude', 'Antigravity', '위키 MCP', '책상 MCP', 'SQLite'] }
  } catch (error) { throw failedRelease(base, sha, error) } finally { if (candidate.fresh) fs.rmSync(candidate.dir, { recursive: true, force: true }) }
}

export async function releaseCommand([action, ...args], env = process.env) {
  if (!assigned(action)) throw new Error('쓰는 법: release ' + commands)
  const opts = options(action, args)
  const base = installHome(env)
  const binding = bindingFor(env, opts['--with-ontology'])
  const apply = Boolean(opts['--apply'])
  if (action === 'bridge') {
    if (!releaseState(base)) throw new Error('먼저 release install --apply로 개발 위키를 놓아 주세요.')
    const portText = opts['--port'] ?? '39218'
    const port = Number(portText)
    const named = opts['--data-dir']
    if (!/^\d{4,5}$/.test(portText) || port < 1024 || port > 65535) throw new Error('브리지 포트 번호를 확인해 주세요.')
    const configured = readJson(path.join(base, 'bridge/config.json'))
    const plan = opts['--off'] ? { ...configured, port: configured?.port ?? port, enabled: false }
      : { port, enabled: true, ...(named && { dataDir: fs.realpathSync(absolute(named)) }) }
    if (apply) {
      privateDir(path.join(base, 'bridge'), { create: true })
      const { writeManagedBridgeConfig } = await import('../../../../apps/firefox-ui-demo/helper/egdesk-managed-bridge.mjs')
      writeManagedBridgeConfig(env, plan)
    }
    return { ...plan, applied: apply }
  }
  if (action === 'backup') return apply ? backupData(env, binding, opts['--to']) : { saved: false, target: absolute(opts['--to']) }
  if (action === 'restore-data') return restoreData(env, opts['--from'], opts['--to'], apply)
  if (action === 'restore-config') return apply ? guard(base, () => restoreConfig(base, opts['--id'] ?? '', true)) : restoreConfig(base, opts['--id'] ?? '', false)
  const repo = repository(opts)
  if (action === 'doctor') return installedDoctor({ base, repo, env, snapshot: opts['--t3-snapshot'] && readJson(absolute(opts['--t3-snapshot'])) })
  if (action === 't3') {
    if (!releaseState(base)) throw new Error('먼저 release install --apply로 개발 위키를 놓아 주세요.')
    const source = opts['--from'] && readJson(absolute(opts['--from']))
    if (opts['--from'] && !source) throw new Error('T3 Code 설정 읽기 결과를 찾을 수 없어요.')
    const plan = t3Entries(base, repo, source, binding, opts['--project-root'])
    if (opts['--record']) {
      if (!source) throw new Error('t3_mcp_servers_read로 읽은 결과를 --from에 지정해 주세요.')
      const file = scopeFile(base, configuredRepo(base, repo) ?? repo, 't3-observations')
      privateDir(path.dirname(file), { create: true })
      atomicFile(file, json({ at: Date.now(), status: t3Inspection(base, source) }))
    }
    return plan
  }
  const overrides = Object.fromEntries(['codex', 'claude', 'antigravity'].filter(name => opts['--' + name + '-hooks'])
    .map(name => [name, opts['--' + name + '-hooks']]))
  if (action === 'remove') {
    const { removeWiki } = await import('./remove.mjs')
    if (apply) privateDir(base, { create: true })
    const run = () => removeWiki({ base, repo, env, overrides, apply })
    return apply ? guard(base, run) : run()
  }
  if (action === 'configure') {
    const makePlan = () => {
      const active = releaseState(base)
      if (!active) throw new Error('먼저 release install --apply로 개발 위키를 놓아 주세요.')
      const plan = configPlan(base, repo, env, binding, overrides)
      // 가지를 적지 않던 때 놓인 판이면 여기서 채운다.
      const branch = active.branch ?? branchNamed(repo, 'HEAD')
      const shown = { ...publicPlan(plan), follows: followText(repo, branch) }
      if (!apply) return shown
      const backup = applyConfig(base, plan)
      if (branch !== active.branch) activate(base, active.commit, active.previous, branch)
      const file = scopeFile(base, repo, 'configured')
      privateDir(path.dirname(file), { create: true })
      atomicFile(file, json(plan.files))
      return { ...shown, applied: true, ...(backup && { backup }) }
    }
    return apply ? guard(base, makePlan) : makePlan()
  }
  if (apply) {
    initBase(base)
    return guard(base, () => changeRelease(base, repo, action, opts, binding))
  }
  return changeRelease(base, repo, action, opts, binding)
}

function assigned(action) { return Object.hasOwn(accepted, action ?? '') }
