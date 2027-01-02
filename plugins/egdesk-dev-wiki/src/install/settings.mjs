import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import { containsSecret } from '../sanitizer.mjs'
import { absolute, atomicFile, fileText, json, own, ownCommand, privateDir, readJson, releaseState, stat, transactionId } from './paths.mjs'

const wikiPlugin = 'egdesk-dev-wiki@egdesk-dev'
const spec = {
  codex: ['codex-hooks.json', '.codex/hooks.json'],
  claude: ['hooks.json', '.claude/settings.local.json'],
  antigravity: ['antigravity-hooks.json', '.agents/hooks.json'],
}
const program = /(?:^|[/'"\\\s])egdesk-dev-wiki(?:\.mjs)?["'\s]+(?:hook|hook-agy|hook-team-wake)\s/u
const matchesWiki = item => item?.type === 'command' && program.test(item.command ?? '')
// 플러그인이 적는 것과 같은 모양이어야 위키의 doctor와 앱의 온톨로지가 이 훅을 선언으로 알아본다.
const quote = value => '"' + value.replace(/["\\$`]/g, '\\$&') + '"'
const toolMatcher = [
  ...['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Agent', 'Task', 'Workflow', 'apply_patch', 'exec_command', 'functions[.]exec', 'local_shell', 'shell',
    'spawn_agent', 'followup_task', 'request_user_input', 'AskUserQuestion', 'update_plan', 'TodoWrite',
    'read_file', 'edit_file', 'write_file', 'run_command', 'invoke_subagent', 'todo_write', 'call_mcp_tool'],
  '.*(?:[Pp]lan|[Uu]ser[Ii]nput|[Uu]ser_[Ii]nput|[Qq]uestion).*', 'mcp[_]+t3[-_]code.*(?:delegate_task|t3_thread_send|create_threads|t3_thread_launch|tool_call|followup_task|pull_request_(?:merge|create|update))', 'mcp[_]+egdesk(?:[_]+|[.])egdesk',
].join('|')
// 위키의 둘째 덩이를 받는 Claude 전용 짝 훅. 이 말이 빠지면 같은 명령이 둘이 되어 Claude가 하나만 돌린다.
const PART = ' context-part'
const isPart = item => item.command?.endsWith(PART) === true
const stablePath = base => path.join(base, 'bin/egdesk-dev-wiki')
const currentPath = base => path.join(base, 'current/release')
// 마켓플레이스 목록이 없는 판을 가리키면 Claude가 거기 있던 플러그인을 모두 잃는다.
const hasMarketplace = base => Boolean(stat(path.join(currentPath(base), '.claude-plugin/marketplace.json')))

function hookFile(repo, name, overrides = {}) {
  return absolute(overrides[name] ?? path.join(repo, spec[name][1]))
}

function managedHooks(config) {
  const selected = {}
  for (const [event, groups] of Object.entries(config ?? {})) {
    if (!Array.isArray(groups)) throw new Error('훅 모음의 형식을 확인해 주세요.')
    const owned = groups.flatMap(group => {
      if (!Array.isArray(group?.hooks)) throw new Error('훅 항목의 형식을 확인해 주세요.')
      const hooks = group.hooks.filter(matchesWiki)
      return hooks.length ? [{ ...group, hooks }] : []
    })
    if (owned.length) selected[event] = owned
  }
  return selected
}

function withoutWiki(config) {
  return Object.fromEntries(Object.entries(config ?? {}).flatMap(([event, groups]) => {
    const kept = groups.flatMap(group => {
      const hooks = group.hooks.filter(item => !matchesWiki(item))
      if (hooks.length === group.hooks.length) return [group]
      return hooks.length ? [{ ...group, hooks }] : []
    })
    return kept.length || !groups.length ? [[event, kept]] : []
  }))
}

function desiredHooks(base, provider, binding) {
  const template = readJson(path.join(base, 'interface', spec[provider][0]))
  if (!template) throw new Error('설치한 판의 훅 정의를 찾을 수 없어요.')
  const agy = provider === 'antigravity'
  const hooks = agy ? template['egdesk-dev-wiki'] : template.hooks
  const current = provider === 'claude' && releaseState(base)
  const claude = current && readJson(path.join(base, 'releases', current.commit, 'plugins/egdesk-dev-wiki/hooks/hooks.json'))
  const vars = Object.entries(binding).map(([key, value]) => key + '=' + (key === 'EGDESK_DEV_WIKI_ONTOLOGY_PROFILE' ? value : quote(value)))
  const prefix = vars.length ? '/usr/bin/env ' + vars.join(' ') + ' ' : ''
  if (!own(hooks)) throw new Error('설치한 판의 훅 정의를 읽을 수 없어요.')
  for (const [event, groups] of Object.entries(hooks)) {
    for (const group of groups) {
      // The pinned synchronous interface predates these Claude-only additions.
      if (claude && Array.isArray(group.hooks)) {
        const added = item => item.asyncRewake === true || isPart(item)
        const latest = claude.hooks[event]?.find(item => item.matcher === group.matcher)?.hooks.filter(added) ?? []
        group.hooks = [...group.hooks.filter(item => !added(item)), ...latest]
      }
      if (['PreToolUse', 'PostToolUse'].includes(event) && Array.isArray(group.hooks)) group.matcher = toolMatcher
      for (const item of group.hooks ?? [group]) {
        const wake = provider === 'claude' && item.asyncRewake === true
        const command = wake ? 'hook-team-wake' : agy ? 'hook-agy' : 'hook'
        item.command = (wake ? 'exec ' : '') + prefix + quote(stablePath(base)) + ' ' + command + ' ' + event + (isPart(item) ? PART : '')
      }
    }
  }
  return hooks
}

function desiredAt(base, provider, old, binding) {
  const hooks = desiredHooks(base, provider, binding)
  if (provider === 'antigravity') {
    const previous = old['egdesk-dev-wiki']
    if (own(previous) && previous.enabled === false) hooks.enabled = false
    return { ...old, 'egdesk-dev-wiki': hooks }
  }
  managedHooks(old.hooks)
  const other = withoutWiki(old.hooks)
  const result = { ...old, hooks: { ...other } }
  for (const [event, groups] of Object.entries(hooks)) result.hooks[event] = [...(other[event] ?? []), ...groups]
  if (provider === 'claude') result.enabledPlugins = { ...old.enabledPlugins, [wikiPlugin]: false }
  return result
}

function hookRecords(provider, target) {
  if (provider !== 'antigravity') return managedHooks(target?.hooks)
  const group = target?.['egdesk-dev-wiki']
  return own(group) ? Object.fromEntries(Object.entries(group).filter(([event]) => event !== 'enabled')) : {}
}

function matchedFiles(repo, env, overrides) {
  const files = Object.fromEntries(Object.keys(spec).map(engine => [engine, hookFile(repo, engine, overrides)]))
  const home = fs.realpathSync(env.HOME)
  return { files, extras: {
    codex: [path.join(home, '.codex/hooks.json')].filter(file => file !== files.codex),
    claude: [path.join(repo, '.claude/settings.json'), path.join(home, '.claude/settings.json')].filter(file => file !== files.claude),
    antigravity: [],
  } }
}

const homeClaude = env => path.join(fs.realpathSync(env.HOME), '.claude')
function claudeMarketplace(base, env, changes) {
  const file = path.join(homeClaude(env), 'settings.json')
  const prior = readJson(file)
  const marketplace = prior?.extraKnownMarketplaces?.['egdesk-dev']
  if (marketplace?.source?.source !== 'directory' || !hasMarketplace(base)) return
  // Leave the cache and other marketplace registrations alone. The project setting disables the cached hooks.
  const group = changes.get(file)?.after ?? prior
  changes.set(file, { before: prior, after: { ...group, extraKnownMarketplaces: { ...group.extraKnownMarketplaces,
    'egdesk-dev': { ...marketplace, source: { ...marketplace.source, path: currentPath(base) } },
  } } })
}

export function configPlan(base, repo, env, binding, overrides) {
  const { files, extras } = matchedFiles(repo, env, overrides)
  const changes = new Map()
  for (const [engine, file] of Object.entries(files)) {
    const before = readJson(file)
    changes.set(file, { before, after: desiredAt(base, engine, before ?? {}, binding) })
    for (const extra of extras[engine]) {
      const other = readJson(extra)
      if (Object.keys(hookRecords(engine, other)).length) {
        changes.set(extra, { before: other, after: { ...other, hooks: withoutWiki(other.hooks) } })
      }
    }
  }
  claudeMarketplace(base, env, changes)
  const edits = [...changes].filter(([, pair]) => !isDeepStrictEqual(pair.before, pair.after)).map(([file, pair]) => ({ file, ...pair }))
  const codex = edits.find(edit => edit.file === files.codex)
  const review = codex ? changedHooks(hookRecords('codex', codex.before), hookRecords('codex', codex.after)) : 0
  return { files, edits, codexReview: review }
}

/** 위키의 훅을 모두 빼고 Claude 플러그인을 끄는 계획. 다른 훅과 플러그인은 그대로 둔다. recorded는 configure가 적어 둔 파일들이다. */
export function removalPlan(base, roots, env, overrides, recorded) {
  const found = new Map()
  const look = (engine, files) => { for (const file of files) if (file && !found.has(file)) found.set(file, engine) }
  for (const root of roots) {
    const { files, extras } = matchedFiles(root, env, overrides)
    for (const engine of Object.keys(spec)) look(engine, [files[engine], ...extras[engine]])
  }
  for (const files of recorded) for (const engine of Object.keys(spec)) look(engine, [files?.[engine]])
  const market = roots.find(root => stat(path.join(root, '.claude-plugin/marketplace.json')))
  return { edits: [...found].flatMap(([file, engine]) => {
    const before = readJson(file)
    if (!before) return []
    const after = { ...before }
    if (Object.keys(hookRecords(engine, before)).length) {
      if (engine === 'antigravity') delete after['egdesk-dev-wiki']
      else after.hooks = withoutWiki(before.hooks)
    }
    if (before.enabledPlugins?.[wikiPlugin]) after.enabledPlugins = { ...before.enabledPlugins, [wikiPlugin]: false }
    // 고정한 코드를 지우면 이 목록에 함께 든 다른 플러그인까지 사라진다. 목록이 든 작업 폴더로 돌려놓는다.
    const marketplace = before.extraKnownMarketplaces?.['egdesk-dev']
    if (market && marketplace?.source?.path === currentPath(base)) after.extraKnownMarketplaces = { ...before.extraKnownMarketplaces,
      'egdesk-dev': { ...marketplace, source: { ...marketplace.source, path: market } } }
    return isDeepStrictEqual(before, after) ? [] : [{ file, before, after }]
  }) }
}

function changedHooks(before, after) {
  let changed = 0
  for (const [event, groups] of Object.entries(after)) {
    for (const [index, group] of groups.entries()) {
      if (!isDeepStrictEqual(group, before[event]?.[index])) changed += group.hooks.length
    }
  }
  return changed
}

function visible(value) {
  return containsSecret(value) ? '비밀값이 들어 있을 수 있어 이 줄은 표시하지 않아요.' : value
}

export function publicPlan(plan) {
  return {
    files: plan.edits.map(({ file, before, after }) => ({
      file,
      changes: [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])]
        .filter(key => !isDeepStrictEqual(before?.[key], after[key]))
        .map(key => {
          if (key === 'hooks') return { key, before: visible(managedHooks(before?.[key])), after: visible(managedHooks(after[key])) }
          if (key === 'egdesk-dev-wiki') return { key, before: visible(before?.[key]), after: visible(after[key]) }
          if (key === 'enabledPlugins') return { key, plugin: wikiPlugin, before: before?.[key]?.[wikiPlugin], after: after[key][wikiPlugin] }
          return { key, marketplace: 'egdesk-dev', before: visible(before?.[key]?.['egdesk-dev']?.source?.path),
            after: visible(after[key]?.['egdesk-dev']?.source?.path) }
        }),
    })),
    codexReview: plan.codexReview,
    note: plan.codexReview ? `Codex /hooks에서 바뀌는 위키 훅 ${plan.codexReview}개를 검토하고 신뢰해 주세요.` : '지금 적용할 Codex 훅 변경이 없어요.',
  }
}

function checkConflict(work, canBeAfter) {
  for (const item of work) {
    const raw = stat(item.file) ? fileText(item.file) : null
    if (raw !== item.before && (!canBeAfter || raw !== item.after))
      throw new Error('설정이 그 사이에 바뀌었어요. 현재 파일에서 위키 항목을 확인한 뒤 다시 시도해 주세요.')
  }
}

function writeSetting({ file, mode }, body) {
  if (body === null) return fs.rmSync(file, { force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  atomicFile(file, body, mode)
}

export function applyConfig(base, plan) {
  if (!plan.edits.length) return null
  const work = plan.edits.map(({ file, before, after }) => {
    const info = stat(file)
    const body = info ? fileText(file) : null
    if (!isDeepStrictEqual(body === null ? null : JSON.parse(body), before)) throw new Error('설정이 방금 바뀌었어요. 다시 미리 봐 주세요.')
    return { file, before: body, after: json(after), mode: info ? info.mode & 0o777 : 0o600 }
  })
  const id = randomUUID()
  const dir = privateDir(path.join(base, 'config-backups', id), { create: true })
  atomicFile(path.join(dir, 'settings.json'), json({ work }))
  const finished = []
  try {
    checkConflict(work, false)
    for (const item of work) {
      writeSetting(item, item.after)
      finished.push(item)
    }
  } catch (error) {
    try { checkConflict(finished, true); for (const item of finished.reverse()) writeSetting(item, item.before) }
    catch { throw new Error(`설정 복구가 필요해요. ${ownCommand()} release restore-config --id ${id}로 확인해 주세요.`) }
    throw error
  }
  return id
}

function inverse(before, after, current, keys = []) {
  if (isDeepStrictEqual(before, after)) return current
  if (isDeepStrictEqual(current, after)) return before
  if (isDeepStrictEqual(current, before)) return current
  if (own(current) && (own(before) || before === undefined) && (own(after) || after === undefined)) {
    const merged = { ...current }
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
      const value = inverse(before?.[key], after?.[key], current[key], [...keys, key])
      if (value === undefined) delete merged[key]
      else merged[key] = value
    }
    return merged
  }
  if (keys.length === 2 && keys[0] === 'hooks' && [before, after, current].every(value => value === undefined || Array.isArray(value))) {
    const event = keys[1]
    const assigned = items => managedHooks({ [event]: items ?? [] })[event] ?? []
    const was = assigned(before)
    if (isDeepStrictEqual(assigned(current), assigned(after))) {
      return [...(withoutWiki({ [event]: current ?? [] })[event] ?? []), ...was]
    }
  }
  throw new Error('설치 뒤 개발 위키 설정이 다시 바뀌었어요. 해당 위키 항목을 확인한 뒤 복구해 주세요.')
}

/** configure가 적어 둔 파일에 이 고정판을 부르는 훅이 하나도 남지 않았으면 그 기록을 지운다. 남겨 두면 사람이 되돌리거나 거둔 설정을 새 대화마다 점검하라고 한다. */
export function forgetConfigured(base) {
  const dir = path.join(base, 'configured')
  for (const name of stat(dir) ? fs.readdirSync(dir) : []) {
    try {
      const calls = Object.entries(readJson(path.join(dir, name))).some(([engine, file]) => JSON.stringify(hookRecords(engine, readJson(file))).includes(stablePath(base)))
      if (!calls) fs.rmSync(path.join(dir, name), { force: true })
    } catch { /* 읽지 못한 기록은 그대로 둔다. */ }
  }
}

export function restoreConfig(base, id, apply) {
  if (!transactionId.test(id)) throw new Error('설정 보관 번호를 확인해 주세요.')
  const dir = privateDir(path.join(base, 'config-backups', id))
  const work = readJson(path.join(dir, 'settings.json'))?.work
  if (!Array.isArray(work)) throw new Error('보관된 설정을 읽을 수 없어요.')
  const reversals = work.map(item => {
    const raw = stat(item.file) ? fileText(item.file) : null
    if (raw === item.before) return null
    // 설정을 적은 작업 폴더가 지워졌으면 거기에는 되돌릴 것이 없다. 남아 있는 파일은 이어서 되돌린다.
    if (raw === null && !stat(path.dirname(path.dirname(item.file)))) return null
    if (raw === item.after) return { ...item, before: raw, after: item.before }
    const parse = value => value === null ? undefined : JSON.parse(value)
    const recovered = inverse(parse(item.before), parse(item.after), parse(raw))
    return { ...item, before: raw, after: recovered === undefined ? null : json(recovered) }
  }).filter(Boolean)
  if (apply) {
    checkConflict(reversals, false)
    const finished = []
    try {
      for (const item of reversals.reverse()) { writeSetting(item, item.after); finished.push(item) }
    } catch (error) {
      for (const item of finished.reverse()) writeSetting(item, item.before)
      throw error
    }
    forgetConfigured(base)
  }
  return { files: reversals.map(item => item.file), restored: apply }
}

function staleHookPath(text) {
  return /(?:^|[/ ])(?:\.tmp|tmp)(?:[/ ]|$)/u.test(text)
}

export function providerState(base, repo, env, overrides = {}) {
  const { files, extras } = matchedFiles(repo, env, overrides)
  const stable = quote(stablePath(base))
  const result = {}
  for (const [engine, file] of Object.entries(files)) {
    try {
      const config = readJson(file)
      const records = hookRecords(engine, config)
      const wanted = desiredHooks(base, engine, {})
      const commandItems = groups => Object.values(groups).flatMap(group => group.flatMap(item => item.hooks ?? [item]))
      const items = commandItems(records)
      const misplaced = items.some(item => !item.command?.includes(stable) || staleHookPath(item.command?.replace(stable, '') ?? ''))
      const duplicate = extras[engine].some(other => Object.keys(hookRecords(engine, readJson(other))).length > 0)
      const disabled = config?.disableAllHooks === true || config?.['egdesk-dev-wiki']?.enabled === false
      const sameShape = Object.entries(wanted).every(([event, groups]) => {
        const existing = records[event] ?? []
        return isDeepStrictEqual(groups, existing.map(group => {
          const neutral = item => ({ ...item,
            command: (item.command?.startsWith('exec ') ? 'exec ' : '') + item.command?.slice(item.command.indexOf(stable)) })
          return group.hooks ? { ...group, hooks: group.hooks.map(neutral) } : neutral(group)
        }))
      })
      result[engine] = disabled ? 'disabled' : duplicate || misplaced || (items.length && !sameShape) ? 'stale' : items.length ? 'ok' : 'missing'
    } catch { result[engine] = 'unverified' }
  }
  try {
    const home = homeClaude(env)
    const settings = readJson(path.join(home, 'settings.json'))
    const plugin = readJson(path.join(home, 'plugins/installed_plugins.json'))?.plugins?.[wikiPlugin]
    const managed = readJson(files.claude)?.enabledPlugins?.[wikiPlugin]
    const source = settings?.extraKnownMarketplaces?.['egdesk-dev']?.source
    if ((plugin?.length && managed !== false && settings?.enabledPlugins?.[wikiPlugin] !== false) ||
        (source?.source === 'directory' && (source.path === currentPath(base)) !== hasMarketplace(base))) result.claude = 'stale'
  } catch { result.claude = 'unverified' }
  return result
}

export const engineLabels = { codex: 'Codex', claude: 'Claude', antigravity: 'Antigravity', t3: 'T3 Code' }
