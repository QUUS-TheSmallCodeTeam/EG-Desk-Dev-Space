// 처음 온 사람으로 책상 써 보기의 네 몫을 저마다 새 대화로 띄운다.
// 저장소 밖의 빈 폴더에서 시작하고, 지침, 기억, 훅, 스킬, 플러그인, MCP를 하나도 붙이지 않는다. 몫마다 받는 글은 docs/design/first-use-tryout/에 있다.
//
//   정말 비었나     egdesk-tryout-fresh.mjs check [--engine claude|antigravity] [--model <이름>] [--effort <수준>]
//   고치기 전 화면  egdesk-tryout-fresh.mjs old <새 폴더> <고치기 바로 앞의 커밋>
//   준비하는 쪽     egdesk-tryout-fresh.mjs prepare <새 폴더> <과제 번호 ...>
//   써 보는 쪽      egdesk-tryout-fresh.mjs try <새 폴더> <과제 번호 ...>
//   그 다음 날      egdesk-tryout-fresh.mjs next <새 폴더> <써 본 폴더>/T16 ...
//   재는 쪽         egdesk-tryout-fresh.mjs measure <새 폴더> <써 본 폴더>/T9 ...
//   판정하는 쪽     egdesk-tryout-fresh.mjs judge <새 폴더> <써 본 폴더>/T9 ... [--before <앞선 판정 폴더>]
//   왜 있는지 묻기  egdesk-tryout-fresh.mjs why <써 본 폴더> <판정한 폴더>
//   숫자를 준 뒤    egdesk-tryout-fresh.mjs after <판정한 폴더> <써 본 폴더 ...> [<옮겨 적은 폴더>]
//
// 폴더는 절대 경로로 적는다. 답은 그 폴더의 answer.md에, 주고받은 것은 talk.jsonl에 남는다.
// 기본은 설치된 Claude Code의 로그인으로 돌고, --engine antigravity를 주면 설치된 Antigravity CLI(agy)로 돈다. 모델과 추론 깊이는 --model, --effort로 고른다.
// check는 모델 자리만 이 컴퓨터의 가짜 서버로 바꿔, 써 보는 쪽의 모델이 받는 글을 그대로 보여 준다. 사용량이 들지 않는다.
import { execFileSync, spawn } from 'node:child_process'
import { randomInt } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { judgeTables, numbersFor, readJson, readPrepared, taskOf } from './egdesk-tryout-judge.mjs'
import { readVersion, sayVersion } from './egdesk-tryout-version.mjs'

const HERE = fileURLToPath(new URL('./', import.meta.url))
const TOOL = HERE + 'egdesk-try-desk.py'
const BRIEFS = fileURLToPath(new URL('../docs/design/first-use-tryout/', import.meta.url))
const ENGINES = ['claude', 'antigravity']
const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
// 부르는 쪽의 환경은 이것만 넘긴다. API 열쇠가 섞이면 구독이 아니라 돈으로 돌고, 안쪽 이름이 새기도 한다.
const KEPT = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'CLAUDE_CONFIG_DIR', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']
const AGY_KEPT = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'TMPDIR', 'TZ', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']
// 책상을 여는 데 쓰는 값. 써 보는 쪽의 환경에 두지 않고 책상 도구 안에만 적는다.
const FOR_DESK = ['EGDESK_NODE', 'EGDESK_FIREFOX_BIN', 'EGDESK_TRY_APP', 'EGDESK_TRY_LOCK', 'EGDESK_TRY_WAIT', 'EGDESK_TRY_SWITCHES']
const ROLE = '받은 글에 적힌 몫만 한다. 받은 글과 허락된 폴더 밖의 것은 찾지 않는다. 한국어로 답한다.'
const AGY_DIR = '.tryout-agy'
const AGY_AGENT = 'tryout'
const AGY_GUARD_HOOK = 'seat-guard'
const AGY_MCP_WRAPPERS = new Set(['call_mcp_tool', 'list_resources', 'read_resource'])
const AGY_FORBIDDEN_TOOLS = new Set(['write_file', 'edit_file', 'multi_replace_file_content', 'sed_file', 'notebook_edit', 'notebook_execution', 'search_web', 'read_url_content', 'open_browser_url', 'browser_subagent', 'invoke_subagent', 'define_subagent', 'run_workflow', 'swarm', 'schedule'])
// 써 보는 쪽은 책상 도구 하나만 놓인 자리(seat)에 앉아 도구와 그림만 쓴다. 자리 안의 파일은 셸로도 읽을 수 있어, 화면에 없는 이름이 든 기록은 자리 밖에 둔다.
const HAND = folder => ({ role: 'hand', seat: path.join(folder, 'seat'), tools: ['Bash', 'Read'], agyTools: ['run_command', 'read_file'], allowed: ['Bash(./desk:*)', `Read(/${folder}/*/run/screens/**)`], denied: [`Read(/${folder}/seat/desk)`] })
// 나머지 몫은 받은 폴더를 보고 자기 폴더에만 적는다.
const PAPER = folder => ({ role: 'paper', seat: folder, tools: ['Read', 'Write'], agyTools: ['read_file', 'write_file'], allowed: [`Edit(/${folder}/**)`], denied: [] })
// 화면에는 없고 코드와 설계 글에만 있는 이름이다. 써 보는 쪽이 이런 말을 쓰면 처음 온 눈이 아니었던 것이라 그 회차는 버린다.
const INNER = /\b(?:egd|egdesk)[-_][\w-]+|\bEGDESK_\w+|\bdesk_[a-z]+\b|__egdesk\b|\.uc\.(?:js|css)|\.sys\.mjs|\b(?:CLAUDE|AGENTS|GEMINI)\.md\b|\bdata-[a-z]+(?:-[a-z]+)*\b|\bMarionette\b|\bWebDriver\b/giu
export const innerNames = text => [...new Set(text.match(INNER) ?? [])]

export function normalizeEngine(value) {
  if (value == null || String(value).trim() === '') return 'claude'
  const engine = String(value).trim().toLowerCase()
  if (!ENGINES.includes(engine)) throw new Error(`알 수 없는 엔진입니다: ${value}. ${ENGINES.join(' 또는 ')}를 적어 주세요.`)
  return engine
}

export function normalizeEffort(value) {
  if (value == null || String(value).trim() === '') return undefined
  const effort = String(value).trim().toLowerCase()
  if (!EFFORTS.includes(effort)) throw new Error(`알 수 없는 effort입니다: ${value}. ${EFFORTS.join(', ')} 가운데 하나를 적어 주세요.`)
  return effort
}

export function parseCli(given, fromEnv = process.env) {
  const how = {}, words = []
  if (fromEnv?.EGDESK_TRYOUT_ENGINE) how.engine = fromEnv.EGDESK_TRYOUT_ENGINE
  if (fromEnv?.EGDESK_TRYOUT_MODEL) how.model = fromEnv.EGDESK_TRYOUT_MODEL
  if (fromEnv?.EGDESK_TRYOUT_EFFORT) how.effort = fromEnv.EGDESK_TRYOUT_EFFORT
  const flags = new Set(['--engine', '--model', '--effort', '--before'])
  for (let i = 0; i < given.length; i++) {
    const token = given[i]
    const eq = token.startsWith('--') ? token.indexOf('=') : -1
    const flag = eq > 0 ? token.slice(0, eq) : token
    if (flags.has(flag)) {
      const value = eq > 0 ? token.slice(eq + 1) : given[++i]
      if (value == null || value === '' || (eq < 0 && value.startsWith('--'))) throw new Error(`${flag} 뒤에 값을 적어 주세요.`)
      how[flag.slice(2)] = value
    } else if (token.startsWith('--')) {
      throw new Error(`알 수 없는 선택지입니다: ${token}`)
    } else {
      words.push(token)
    }
  }
  how.engine = normalizeEngine(how.engine)
  if (how.effort !== undefined) how.effort = normalizeEffort(how.effort)
  return { how, words }
}

// ── 몫마다 받는 글 ──

/** 글의 빈칸을 채운다. 채우지 못한 빈칸이 있으면 띄우지 않는다. */
function brief(name, blanks) {
  const text = Object.entries(blanks).reduce((filled, [blank, value]) => filled.replaceAll(`{{${blank}}}`, () => value), fs.readFileSync(BRIEFS + name, 'utf8'))
  const left = /\{\{[^{}\n]*\}\}/.exec(text)
  if (left) throw new Error(`${name}의 빈칸 ${left[0]}을 채우지 못했습니다.`)
  return text
}

const lines = (items, line) => items.map(line).join('\n')
function tasksOf(numbers) {
  const { people, day, tasks } = readJson(BRIEFS + 'tasks.json'), none = numbers.find(number => !tasks[number])
  if (none !== undefined) throw new Error(`${none}번 과제가 없습니다. 있는 것은 ${Object.keys(tasks).join(', ')}번입니다.`)
  const chosen = numbers.map(number => ({ number, size: [1440, 900], ...tasks[number] }))
  return { chosen, desks: [...new Set(chosen.map(task => task.desk))], people, day, said: lines(chosen, ({ number, say }) => `- T${number}: ${say}`) }
}
function numbersOf(tasks) {
  const stray = tasks.find(at => !taskOf(at))
  if (stray) throw new Error(`${stray}: 써 본 폴더 안의 T와 과제 번호로 된 폴더를 적어 주세요. 예: T9`)
  return [...new Set(tasks.map(taskOf))].sort((a, b) => a - b)
}

/** 써 보는 쪽에 줄 글. 인물과 과제 글만 넣는다. 성공 기준과 맞는 첫 누름이 든 준비하는 쪽의 글은 여기서 읽지 않는다. */
export function tryBrief(numbers) {
  const { chosen, people, day } = tasksOf(numbers)
  // 같은 책상을 다른 사람이 되어 쓰는 일에는 그 일의 인물이 간다.
  return brief('try.md', { 인물: [...new Set(chosen.map(task => task.who ? `- T${task.number}: ${task.who}` : `- 책상 ${task.desk}: ${people[task.desk]}`))].join('\n'),
    '할 일': chosen.map((task, i) => `${i + 1}. T${task.number}, 책상 ${task.desk}, ${task.size.join(' ')}. ${task.say}${task.day ? ' ' + day : ''}`).join('\n') })
}

const prepareBrief = (numbers, folder) => brief('prepare.md', { '쓸 곳': folder, 과제: lines(tasksOf(numbers).chosen, ({ number, desk, say }) => `- T${number} (책상 ${desk}): ${say}`) })
// 재는 쪽에는 옮겨 적을 것의 물음만 넣고, 먼저 셈해 둔 값은 넣지 않는다.
const factsOf = tasks => { const { facts } = readPrepared(); return tasksOf(numbersOf(tasks)).desks.flatMap(desk => facts[desk] ?? []) }
const measureBrief = (tasks, folder, see) => brief('measure.md', { '쓸 곳': folder, '볼 곳': lines(see, dir => '- ' + dir), 과제: tasksOf(numbersOf(tasks)).said, 사실: lines(factsOf(tasks), ({ id, ask }) => `- "${id}": ${ask}`) })
const listOf = ({ items }) => lines(items, ({ n, what, where }) => `${n}. ${what} (${where})`)
const judgeBrief = (tasks, folder, see, before) => brief('judge.md', { '쓸 곳': folder, '볼 곳': lines(see, dir => '- ' + dir), 과제: tasksOf(numbersOf(tasks)).said, '앞선 목록': before ? listOf(before) : '없다. 1번부터 붙인다.' })
function afterBrief(tasks, seen, folder) {
  const prepared = readPrepared(), tried = [...new Set(tasks.map(at => path.dirname(at)))]
  return brief('judge-after.md', { '쓸 곳': folder, '볼 곳': [...tasks.map(at => `- ${at}: 그림은 run/screens, 저장된 책상과 기록은 run/observations`), ...tried.map(at => `- ${at}/answer.md: 써 본 쪽의 답`)].join('\n'),
    '성공 기준': lines(numbersOf(tasks), number => `- T${number}: ${prepared.tasks[number].done}`), 숫자: numbersFor(tasks, seen, prepared) })
}

// ── 빈자리에서 띄우기 ──

/** 개발 글이 붙을 자리가 아닌 곳에 새 폴더를 만든다. */
export function emptyFolder(target) {
  if (!path.isAbsolute(target)) throw new Error('새 폴더의 절대 경로를 적어 주세요.')
  const folder = path.join(fs.realpathSync.native(path.dirname(target)), path.basename(target))
  for (let at = path.dirname(folder); ; at = path.dirname(at)) {
    const found = ['.git', '.jj', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].find(name => fs.existsSync(path.join(at, name)))
    if (found) throw new Error(`${at}에 ${found}가 있습니다. 저장소 밖의 폴더를 적어 주세요.`)
    if (at === path.dirname(at)) break
  }
  fs.mkdirSync(folder, { mode: 0o700 })
  return folder
}

const claudeArgs = ({ say, tools, allowed, denied, see = [], resume, model, effort }) => ['-p', say, ...(resume ? ['--resume', resume] : []), ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
  '--safe-mode', '--setting-sources', '', '--settings', '{"attribution":{"commit":"","pr":""}}', '--strict-mcp-config', '--disable-slash-commands', '--no-chrome', '--system-prompt', ROLE,
  '--tools', tools.join(','), '--allowedTools', ...allowed, ...(denied.length ? ['--disallowedTools', ...denied] : []), ...see.flatMap(dir => ['--add-dir', dir]),
  '--permission-mode', 'dontAsk', '--output-format', 'stream-json', '--verbose']

const claudeEnv = more => ({ ...Object.fromEntries(KEPT.filter(name => process.env[name]).map(name => [name, process.env[name]])),
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', DISABLE_AUTOUPDATER: '1', BASH_DEFAULT_TIMEOUT_MS: '600000', BASH_MAX_TIMEOUT_MS: '900000', ...more })

export function resolveAgy(fromEnv = process.env) {
  const isExec = at => { try { fs.accessSync(at, fs.constants.X_OK); return fs.statSync(at).isFile() } catch { return false } }
  const override = typeof fromEnv?.EGDESK_AGY_BIN === 'string' ? fromEnv.EGDESK_AGY_BIN.trim() : ''
  if (override) {
    if (!path.isAbsolute(override) || !isExec(override)) throw new Error(`EGDESK_AGY_BIN을 실행할 수 없습니다: ${override}`)
    return override
  }
  const search = (fromEnv?.PATH ?? '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, 'agy'))
  const home = fromEnv?.HOME || os.homedir()
  if (home) search.push(path.join(home, '.local', 'bin', 'agy'))
  search.push('/opt/homebrew/bin/agy', '/usr/local/bin/agy')
  return search.find(isExec) ?? 'agy'
}

function agyEnv(more = {}) {
  const out = Object.fromEntries(AGY_KEPT.filter(name => process.env[name]).map(name => [name, process.env[name]]))
  const customHome = typeof process.env.EGDESK_TRYOUT_AGY_HOME === 'string' ? process.env.EGDESK_TRYOUT_AGY_HOME.trim() : ''
  if (customHome && !more.HOME) {
    if (!path.isAbsolute(customHome) || !fs.existsSync(customHome) || !fs.statSync(customHome).isDirectory()) {
      throw new Error(`EGDESK_TRYOUT_AGY_HOME 폴더를 열 수 없습니다: ${customHome}`)
    }
    out.HOME = customHome
  }
  return { ...out, AGY_CLI_GRAPHICS: 'off', AGY_CLI_OSC94: 'off', ...more }
}

const tryReadJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }

// 개인 설정의 플러그인과 훅 이름만 읽어 작업 폴더에서 끈다. 로그인 열쇠나 토큰 파일은 읽지 않는다.
function globalAgyCustomizations(homeDir) {
  const plugins = new Set(), hooks = new Set(), mcpServers = new Set()
  if (!homeDir) return { plugins: [], hooks: [], mcpServers: [] }
  const gCfg = path.join(homeDir, '.gemini', 'config')
  const addHookFile = file => {
    const data = tryReadJson(file)
    if (data && typeof data === 'object' && !Array.isArray(data)) for (const key of Object.keys(data)) if (key !== AGY_GUARD_HOOK) hooks.add(key)
  }
  addHookFile(path.join(gCfg, 'hooks.json'))
  const pluginsDir = path.join(gCfg, 'plugins')
  try {
    for (const ent of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      plugins.add(ent.name)
      addHookFile(path.join(pluginsDir, ent.name, 'hooks.json'))
    }
  } catch {}
  const cfgJson = tryReadJson(path.join(gCfg, 'config.json'))
  if (cfgJson?.plugins && typeof cfgJson.plugins === 'object') for (const name of Object.keys(cfgJson.plugins)) plugins.add(name)
  const pluginsJson = tryReadJson(path.join(gCfg, 'plugins.json'))
  for (const entry of Array.isArray(pluginsJson?.entries) ? pluginsJson.entries : []) {
    if (typeof entry?.path === 'string') plugins.add(path.basename(entry.path))
    for (const item of Array.isArray(entry?.include_only) ? entry.include_only : []) if (typeof item === 'string') plugins.add(item)
  }
  const mcpJson = tryReadJson(path.join(gCfg, 'mcp_config.json'))
  if (mcpJson?.mcpServers && typeof mcpJson.mcpServers === 'object') for (const name of Object.keys(mcpJson.mcpServers)) mcpServers.add(name)
  return { plugins: [...plugins], hooks: [...hooks], mcpServers: [...mcpServers] }
}

// Antigravity의 PreToolUse 훅으로 허락된 도구, ./desk 명령, 폴더 경계 밖의 접근을 실행 전에 차단한다.
const AGY_GUARD_SOURCE = `import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const deny = reason => { process.stdout.write(JSON.stringify({ decision: 'deny', reason }) + '\\n'); process.exit(0) }
const allow = () => { process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\\n'); process.exit(0) }

function realDeep(target) {
  let cur = path.resolve(target)
  const tail = []
  while (true) {
    try { return path.join(fs.realpathSync.native(cur), ...tail.reverse()) }
    catch {
      const parent = path.dirname(cur)
      if (parent === cur) return path.join(cur, ...tail.reverse())
      tail.push(path.basename(cur))
      cur = parent
    }
  }
}

function inside(target, root) {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function parseSafeCommand(line) {
  if (typeof line !== 'string' || !line.trim() || /[\\0\\r\\n]/.test(line)) return null
  const tokens = []
  let cur = '', inToken = false, quote = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote === "'") {
      if (ch === "'") quote = null
      else cur += ch
    } else if (quote === '"') {
      if (ch === '"') quote = null
      else if (ch === '\\\\') {
        if (i + 1 >= line.length) return null
        const next = line[++i]
        if (next === '$' || next === '\`') return null
        cur += next
      } else if (ch === '$' || ch === '\`') return null
      else cur += ch
    } else {
      if (ch === ' ' || ch === '\\t') {
        if (inToken) { tokens.push(cur); cur = ''; inToken = false }
      } else if (ch === "'" || ch === '"') {
        quote = ch; inToken = true
      } else if (/[;&|<>()\`$#*?[\\]~\\\\]/.test(ch)) {
        return null
      } else {
        cur += ch; inToken = true
      }
    }
  }
  if (quote !== null) return null
  if (inToken) tokens.push(cur)
  return tokens
}

try {
  const policy = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'policy.json'), 'utf8'))
  const ev = JSON.parse(fs.readFileSync(0, 'utf8'))
  const name = ev?.toolCall?.name || ''
  const args = ev?.toolCall?.args || {}
  if (!Array.isArray(policy.tools) || !policy.tools.includes(name)) deny('허락되지 않은 도구입니다.')

  if (name === 'run_command') {
    if (policy.role !== 'hand') deny('허락되지 않은 도구입니다.')
    if (args.Cwd && realDeep(path.resolve(policy.seat, String(args.Cwd))) !== policy.seat) deny('허락되지 않은 자리입니다.')
    const tokens = parseSafeCommand(String(args.CommandLine ?? ''))
    if (!tokens || tokens[0] !== './desk') deny('허락되지 않은 명령입니다.')
    allow()
  }

  if (name === 'read_file') {
    if (typeof args.Path !== 'string' || !args.Path.trim()) deny('파일 경로가 없습니다.')
    const target = realDeep(path.resolve(policy.seat, args.Path))
    if (inside(target, policy.cfg) || target.split(path.sep).includes(${JSON.stringify(AGY_DIR)})) deny('허락되지 않은 파일입니다.')
    if (policy.role === 'hand') {
      if (inside(target, policy.seat)) deny('허락되지 않은 파일입니다.')
      const rel = path.relative(policy.folder, target).split(path.sep).join('/')
      if (/^[^/]+\\/run\\/screens\\/.+/.test(rel)) allow()
      deny('허락되지 않은 파일입니다.')
    }
    if (target === path.join(policy.folder, 'fresh.json') || path.basename(target) === 'talk.jsonl') deny('허락되지 않은 파일입니다.')
    if (inside(target, policy.folder) || policy.see.some(dir => inside(target, dir))) allow()
    deny('허락되지 않은 파일입니다.')
  }

  if (name === 'write_file') {
    if (policy.role !== 'paper' || typeof args.Path !== 'string' || !args.Path.trim()) deny('허락되지 않은 쓰기입니다.')
    const target = realDeep(path.resolve(policy.seat, args.Path))
    if (inside(target, policy.cfg) || target.split(path.sep).includes(${JSON.stringify(AGY_DIR)})) deny('허락되지 않은 쓰기입니다.')
    if (target === policy.folder || target === path.join(policy.folder, 'fresh.json') || path.basename(target) === 'talk.jsonl') deny('허락되지 않은 쓰기입니다.')
    if (inside(target, policy.folder)) allow()
    deny('허락되지 않은 쓰기입니다.')
  }

  deny('허락되지 않은 도구입니다.')
} catch {
  deny('접근 검사를 마칠 수 없습니다.')
}
`

function layAgyConfig({ folder, seat, role, agyTools, see = [], homeDir }) {
  const cfg = path.join(folder, AGY_DIR)
  const agentsRoot = path.join(cfg, '.agents')
  const agentDir = path.join(agentsRoot, 'agents')
  fs.mkdirSync(agentDir, { recursive: true, mode: 0o700 })
  const agentDoc = `---\nname: ${AGY_AGENT}\ndescription: Isolated tryout seat\nexcludeDefaultComponents: true\nmainAgent: true\nsubagent: false\nmcpServers: []\ntools:\n${agyTools.map(name => `  - ${name}`).join('\n')}\n---\n${ROLE}\n`
  fs.writeFileSync(path.join(agentDir, `${AGY_AGENT}.md`), agentDoc, { mode: 0o600 })
  const { plugins, hooks } = globalAgyCustomizations(homeDir)
  fs.writeFileSync(path.join(agentsRoot, 'plugins.json'), JSON.stringify({ exclude: plugins }, null, 2) + '\n', { mode: 0o600 })
  const guardPath = path.join(agentsRoot, 'guard.mjs')
  fs.writeFileSync(guardPath, AGY_GUARD_SOURCE, { mode: 0o700 })
  fs.writeFileSync(path.join(agentsRoot, 'policy.json'), JSON.stringify({
    folder: real(folder), seat: real(seat), cfg: real(cfg), role, tools: agyTools, see: see.map(real),
  }, null, 2) + '\n', { mode: 0o600 })
  const hookConfig = {}
  for (const name of hooks) hookConfig[name] = { enabled: false }
  hookConfig[AGY_GUARD_HOOK] = {
    PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${quoted(process.execPath)} ${quoted(guardPath)}`, timeout: 10 }] }],
  }
  fs.writeFileSync(path.join(agentsRoot, 'hooks.json'), JSON.stringify(hookConfig, null, 2) + '\n', { mode: 0o600 })
  return { cfg, agent: AGY_AGENT, logFile: path.join(cfg, 'agy.log') }
}

function agySettings({ role, seat, cfg, see = [], model, more = {} }) {
  const settings = {
    agentMode: role === 'paper' ? 'accept-edits' : '',
    toolPermission: 'always-proceed',
    artifactReviewPolicy: 'always-proceed',
    enableTerminalSandbox: false,
    allowNonWorkspaceAccess: true,
    disableSlashCommands: true,
    sharedServer: 'off',
    notifications: false,
    showTips: false,
    showFeedbackSurvey: false,
    historySize: 0,
    trustedWorkspaces: [...new Set([seat, cfg, ...see])],
    permissions: {
      deny: [
        'mcp(*)', 'read_url(*)', 'execute_url(*)',
        `read_file(${cfg})`, `write_file(${cfg})`,
        ...(role === 'hand' ? ['write_file(*)', `read_file(${seat})`] : ['command(*)']),
      ],
    },
  }
  if (more.GOOGLE_GEMINI_BASE_URL && more.GEMINI_API_KEY) {
    const fakeName = model || 'fake-tryout-model'
    settings.modelProvider = 'gemini'
    settings.customModelsConfig = {
      customModels: {
        [fakeName]: {
          modelName: `gemini-api://${more.GOOGLE_GEMINI_BASE_URL}/models/${fakeName}`,
          label: fakeName,
          toolFormatterType: 'TOOL_FORMATTER_TYPE_NONE',
        },
      },
    }
  }
  return settings
}

function agyArgs({ say, see = [], resume, model, effort, cfg, agent, logFile, settings, more = {} }) {
  const effectiveModel = model || (more.GOOGLE_GEMINI_BASE_URL && more.GEMINI_API_KEY ? 'fake-tryout-model' : undefined)
  return [
    '-p', say,
    ...(resume ? ['--resume', resume] : []),
    ...(effectiveModel ? ['--model', effectiveModel] : []),
    ...(effort ? ['--effort', effort] : []),
    '--no-server',
    '--disable-slash-commands',
    '--agent', agent,
    '--add-dir', cfg,
    ...see.flatMap(dir => ['--add-dir', dir]),
    '--log-file', logFile,
    '--settings', JSON.stringify(settings),
    '--output-format', 'stream-json',
  ]
}

// 그림은 폴더에 그대로 있으므로 대화 기록에는 자리만 남긴다.
const light = value => JSON.stringify(value, (key, item) => key === 'data' && typeof item === 'string' && item.length > 2000 ? '(그림)' : item)

/** 한 대화를 끝까지 돌리고, 시작할 때 붙은 것과 마지막 답을 돌려준다. 붙어서는 안 될 것이 있으면 바로 멈춘다. */
async function talk({ folder, seat, more = {}, engine, ...asked }) {
  const chosen = normalizeEngine(engine)
  if (asked.effort !== undefined) asked.effort = normalizeEffort(asked.effort)
  if (chosen === 'antigravity') return talkAntigravity({ folder, seat, more, ...asked })
  return talkClaude({ folder, seat, more, ...asked })
}

async function talkClaude({ folder, seat, more = {}, ...asked }) {
  const child = spawn('claude', claudeArgs(asked), { cwd: seat, env: claudeEnv(more), stdio: ['ignore', 'pipe', 'pipe'] })
  const stop = () => child.kill('SIGTERM')
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, stop)
  let errors = '', said = '', start = null, end = null, attached = []
  child.stderr.setEncoding('utf8').on('data', part => { errors = (errors + part).slice(-2000) })
  const over = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      let event
      try { event = JSON.parse(line) } catch { continue }
      fs.appendFileSync(path.join(folder, 'talk.jsonl'), light(event) + '\n', { mode: 0o600 })
      if (event.type === 'system' && event.subtype === 'init') {
        start = event
        attached = [...event.tools.filter(name => !asked.tools.includes(name)).map(name => '도구 ' + name), ...event.mcp_servers.map(({ name }) => 'MCP ' + name),
          ...event.slash_commands.map(name => '명령 ' + name), ...event.skills.map(name => '스킬 ' + name),
          ...event.plugins.filter(({ path: at }) => at !== 'builtin').map(({ name }) => '플러그인 ' + name)]
        if (attached.length) stop()
      }
      if (event.type === 'assistant') for (const part of event.message.content) said += '\n' + (part.text ?? (part.input ? JSON.stringify(part.input) : ''))
      if (event.type === 'result') end = event
    }
    await over
  } finally {
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(name, stop)
    child.kill('SIGKILL')
  }
  if (attached.length) throw new Error('빈자리가 아닙니다. 붙은 것: ' + attached.join(', '))
  if (!end || end.is_error) throw new Error('대화가 끝까지 가지 못했습니다. ' + (end?.result ?? errors))
  return { engine: 'claude', session: end.session_id, model: start?.model ?? null, ...(asked.effort ? { effort: asked.effort } : {}), turns: end.num_turns ?? null, answer: end.result, inner: innerNames(said.replaceAll(folder, '')) }
}

async function talkAntigravity({ folder, seat, more = {}, ...asked }) {
  const childEnv = agyEnv(more)
  const { cfg, agent, logFile } = layAgyConfig({ folder, seat, role: asked.role, agyTools: asked.agyTools, see: asked.see, homeDir: childEnv.HOME })
  const settings = agySettings({ role: asked.role, seat, cfg, see: asked.see, model: asked.model, more })
  const child = spawn(resolveAgy(), agyArgs({ ...asked, cfg, agent, logFile, settings, more }), { cwd: seat, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  const stop = () => child.kill('SIGTERM')
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, stop)
  let errors = '', said = '', start = null, end = null, attached = [], lastStep = null
  const userInputSteps = new Set(), systemMessages = new Set()
  const maxSystemMessages = asked.resume ? 1 : 0
  child.stderr.setEncoding('utf8').on('data', part => { errors = (errors + part).slice(-2000) })
  const over = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      let event
      try { event = JSON.parse(line) } catch { continue }
      fs.appendFileSync(path.join(folder, 'talk.jsonl'), light(event) + '\n', { mode: 0o600 })
      if (event.event === 'init') {
        start = event.init ?? {}
        if (start.agent !== agent) attached.push('에이전트 미적용')
        for (const name of start.tools ?? []) if (/^mcp[_:/-]/i.test(name)) attached.push('MCP ' + name)
        if (attached.length) stop()
      }
      if (event.event === 'step_update') {
        const step = event.step_update ?? {}
        if (step.step_type === 'system_message') {
          systemMessages.add(step.step_index ?? systemMessages.size)
          if (systemMessages.size > maxSystemMessages) { attached.push('훅 주입'); stop() }
        }
        if (step.step_type === 'user_input' && step.step_index != null) {
          userInputSteps.add(step.step_index)
          if (userInputSteps.size > 1) { attached.push('훅 주입'); stop() }
        }
        if (step.subagent_info) { attached.push('하위 에이전트'); stop() }
        if (step.step_type === 'tool' && step.state === 'DONE' && !step.tool_info?.error) {
          const toolName = step.tool_name || step.tool_info?.name || ''
          if (toolName && !asked.agyTools.includes(toolName)) {
            attached.push((AGY_MCP_WRAPPERS.has(toolName) || /^mcp[_:/-]/i.test(toolName) ? 'MCP ' : '도구 ') + toolName)
            stop()
          }
        }
        if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
          if (lastStep !== step.step_index) { said += '\n'; lastStep = step.step_index }
          said += step.text_delta
        }
        if (step.step_type === 'tool' && step.state !== 'ACTIVE' && step.tool_info?.parameters) {
          said += '\n' + JSON.stringify(step.tool_info.parameters)
        }
      }
      if (event.event === 'result') {
        end = event.result ?? {}
        if (typeof end.response === 'string') said += '\n' + end.response
      }
    }
    await over
  } finally {
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(name, stop)
    child.kill('SIGKILL')
  }
  if (attached.length) throw new Error('빈자리가 아닙니다. 붙은 것: ' + [...new Set(attached)].join(', '))
  if (!end || end.status !== 'SUCCESS') throw new Error('대화가 끝까지 가지 못했습니다. ' + (end?.error || errors))
  const answer = String(end.response ?? '').trimEnd()
  return { engine: 'antigravity', session: end.conversation_id, model: start?.model ?? asked.model ?? null, ...(asked.effort ? { effort: asked.effort } : {}), turns: end.num_turns ?? null, answer, inner: innerNames(said.replaceAll(folder, '')) }
}

const note = (folder, name, content) => fs.writeFileSync(path.join(folder, name), content, { mode: 0o600 })
const real = at => fs.realpathSync.native(at)
/** 답은 글로, 이어 물을 때와 표를 낼 때 쓸 것은 fresh.json에 남긴다. */
function keep(folder, name, { answer, ...about }) {
  note(folder, name, answer + '\n')
  note(folder, 'fresh.json', JSON.stringify(about, null, 2) + '\n')
  return { folder, answer, ...about }
}

/** 같은 대화에 이어 묻는다. */
async function ask(folder, say, how = {}, more = {}) {
  const last = { ...readJson(path.join(folder, 'fresh.json')), ...more }
  const engine = normalizeEngine(how.engine ?? last.engine)
  if (last.engine && how.engine && normalizeEngine(last.engine) !== engine) {
    throw new Error(`이 폴더는 ${last.engine}로 시작했습니다. ${engine}로 이어 물을 수 없습니다.`)
  }
  const done = await talk({ folder, say, resume: last.session, ...(last.kind === 'try' ? HAND : PAPER)(folder), see: last.see, ...how, engine })
  const count = fs.readdirSync(folder).filter(name => /^answer(?:-\d+)?\.md$/.test(name)).length + 1
  return keep(folder, `answer-${count}.md`, { ...last, ...done, inner: [...new Set([...last.inner, ...done.inner])] })
}

/** 적어 온 파일의 모양이 어긋났으면 같은 대화에 까닭을 말하고 한 번 더 받는다. */
async function written(done, name, check, how) {
  for (let again = false; ; again = true) {
    try { check(readJson(path.join(done.folder, name))); return done }
    catch (error) {
      if (again) throw new Error(`${name}을 쓸 수 없습니다. ${error.message}`)
      done = await ask(done.folder, `${name}의 모양이 어긋났다. 다른 것은 그대로 두고 그 파일만 고쳐 적는다. ${error.message}`, how)
    }
  }
}

// ── 네 몫 ──

const shuffled = numbers => numbers.map(number => [randomInt(2 ** 32), number]).sort((a, b) => a[0] - b[0]).map(([, number]) => number)
const quoted = text => "'" + text.replaceAll("'", "'\\''") + "'"
// closed: 어제 닫은 책상을 다시 여는 일. 일의 이름마다 그 폴더를 도구 안에만 적고, 써 보는 쪽은 여느 때처럼 책상 번호로 연다.
function layDesk(folder, given, closed) {
  fs.mkdirSync(path.join(folder, 'seat'), { mode: 0o700 })
  fs.writeFileSync(path.join(folder, 'seat', 'desk'), `#!/bin/sh
[ $# -ge 2 ] || { echo '쓰는 법은 받은 글에 있습니다.' >&2; exit 2; }
what=$1; name=$2; shift 2
case $name in */*|.*) echo '일의 이름만 적습니다. 예: T1' >&2; exit 2;; esac
${Object.entries(closed).map(([number, at]) => `[ "$what $name" != 'open T${number}' ] || { shift; set -- ${quoted(at)} "$@"; }\n`).join('')}${FOR_DESK.filter(name => given[name]).map(name => `export ${name}=${quoted(given[name])}\n`).join('')}exec python3 ${quoted(TOOL)} "$what" ${quoted(folder)}/"$name" "$@"
`, { mode: 0o700 })
}

// 다른 사본의 책상은 그 사본에 든 도구로 열린다. 도구가 다르면 화면이 아니라 도구의 차이를 재게 되므로, 모델을 부르기 전에 알린다.
// 마지막 것은 켜 둔 설정을 책상에 넘긴다. 옛것이면 그 설정이 말없이 빠진다.
export const DESK_TOOLS = ['egdesk-blind-desk.mjs', 'egdesk-blind-desk-fixtures.mjs', 'egdesk-agent-uiux-metrics.mjs', 'egdesk-tryout-again.mjs', 'egdesk-tryout-space.mjs', 'egdesk-tryout-steps.mjs', 'egdesk-tryout-version.mjs', 'egdesk-real-firefox-bridge.support.mjs', 'egdesk-fake-codex-ws.support.mjs']
function sameTools(app) {
  const read = at => fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null
  const odd = DESK_TOOLS.filter(name => read(path.join(app, 'scripts', name)) !== read(HERE + name))
  if (odd.length) throw new Error(`${app}의 책상 도구가 여기와 달라 두 화면을 견줄 수 없습니다: ${odd.join(', ')}`)
}

/** 고치기 전 화면의 사본을 차린다. 그 커밋을 통째로 꺼내고 책상 도구만 지금 것으로 바꾼다. */
export function layOld(target, commit, repo = HERE) {
  const git = (...given) => execFileSync('git', ['-C', repo, ...given], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  let from
  try { from = git('rev-parse', '--verify', '--quiet', commit + '^{commit}') }
  catch { throw new Error(`${commit}: 이 저장소에 없는 커밋입니다.`) }
  const folder = emptyFolder(target), app = path.join(folder, git('rev-parse', '--show-prefix'), '..')
  git('worktree', 'add', '--detach', folder, from)
  for (const name of DESK_TOOLS) fs.copyFileSync(HERE + name, path.join(app, 'scripts', name))
  return { folder, app, version: readVersion(app) }
}

// 닫지 않고 끝낸 책상이 있으면 다음 회차가 기다리지 않게 닫아 준다.
async function closeDesks(folder) {
  const left = fs.readdirSync(folder).filter(name => fs.existsSync(path.join(folder, name, 'in')) && !fs.existsSync(path.join(folder, name, 'run', 'observations', 'metrics.json')))
  for (const name of left) await new Promise(resolve => spawn(path.join(folder, 'seat', 'desk'), ['stop', name], { stdio: 'ignore' }).on('close', resolve).on('error', resolve))
  return left
}

export async function tryOut(target, numbers, { order = shuffled, desk = process.env, closed = {}, ...how } = {}) {
  if (desk.EGDESK_TRY_APP) sameTools(desk.EGDESK_TRY_APP)
  const { tasks } = readJson(BRIEFS + 'tasks.json'), early = numbers.find(number => tasks[number]?.after && !closed[number])
  if (early) throw new Error(`${early}번은 ${tasks[early].after}번을 마친 다음 날의 일입니다. 이렇게 띄워 주세요: next <새 폴더> <써 본 폴더>/T${tasks[early].after}`)
  const work = order(numbers), say = tryBrief(work), folder = emptyFolder(target)
  layDesk(folder, desk, closed)
  let done, left
  try { done = await talk({ folder, say, ...HAND(folder), ...how }) }
  finally { left = await closeDesks(folder) }
  return keep(folder, 'answer.md', { kind: 'try', tasks: work.map(number => path.join(folder, 'T' + number)), see: [], left, ...done })
}

/** 하루를 마치고 닫은 책상을 다음 날 아침에 다시 연다. 새 대화라서 어제 한 일은 책상에 남은 것으로만 안다. */
export async function nextDay(target, tried, how) {
  const { tasks } = readJson(BRIEFS + 'tasks.json'), days = Object.entries(tasks).filter(([, { after }]) => after), closed = {}
  for (const at of tried.map(real)) {
    const [number] = days.find(([, { after }]) => String(after) === taskOf(at)) ?? []
    if (!number) throw new Error(`${at}: 다음 날이 있는 과제는 ${days.map(([, { after }]) => after).join(', ')}번입니다.`)
    if (closed[number]) throw new Error('같은 과제의 다음 날은 한 번에 하나만 적어 주세요.')
    if (!fs.existsSync(path.join(at, 'run', 'kept', 'kept.json'))) throw new Error(`${at}: 다시 열 책상이 없습니다. 써 본 쪽이 끝까지 하고 닫은 책상이어야 합니다.`)
    closed[number] = at
  }
  return tryOut(target, Object.keys(closed), { ...how, closed })
}

async function paper(kind, target, say, { tasks = [], see = tasks.map(at => path.join(at, 'run', 'screens')) }, how) {
  const folder = emptyFolder(target)
  return keep(folder, 'answer.md', { kind, tasks, see, ...await talk({ folder, say: say(folder, see), ...PAPER(folder), see, ...how }) })
}

export async function prepare(target, numbers, how = {}) {
  return written(await paper('prepare', target, folder => prepareBrief(numbers, folder), {}, how), 'prepared.json', ({ tasks, facts }) => {
    const none = numbers.filter(number => !tasks[number]?.done)
    if (none.length || !facts) throw new Error(`성공 기준이 빠진 과제: ${none.join(', ') || '없음'}. facts도 적는다.`)
  }, how)
}

export async function measure(target, tried, how = {}) {
  const tasks = tried.map(real), known = factsOf(tasks).map(({ id }) => id)
  return written(await paper('measure', target, (folder, see) => measureBrief(tasks, folder, see), { tasks }, how), 'seen.json', seen => {
    const wrong = seen.find(({ id, where, value }) => !known.includes(id) || !where || value == null)
    if (wrong) throw new Error('id는 받은 이름 그대로 쓰고, where와 value를 빠짐없이 적는다: ' + JSON.stringify(wrong))
  }, how)
}

const checkJudge = folder => judge => { judgeTables([{ name: path.basename(folder), judge }]) }
export async function judge(target, tried, { before, ...how } = {}) {
  const tasks = tried.map(real), earlier = before && readJson(path.join(before, 'judge.json'))
  return written(await paper('judge', target, (folder, see) => judgeBrief(tasks, folder, see, earlier), { tasks }, how), 'judge.json', checkJudge(target), how)
}

/** 넷째 물음. 판정하는 쪽이 붙인 번호와 이름만 보이고, 그것이 왜 거기 있는지 써 본 쪽에게 묻는다. */
export async function why(target, judged, how = {}) {
  const list = readJson(path.join(judged, 'judge.json')), done = await ask(real(target), brief('why.md', { 목록: listOf(list) }), how)
  const reply = JSON.parse(/\{[^]*\}/.exec(done.answer)?.[0] ?? 'null')
  judgeTables([{ name: path.basename(done.folder), judge: list, asked: [reply ?? {}] }])
  if (!reply) throw new Error('답을 읽지 못했습니다. 한 번 더 물어 주세요: ' + done.answer)
  note(done.folder, 'asked.json', JSON.stringify(reply, null, 2) + '\n')
  return done
}

/** 그림만 보고 적은 답을 받은 뒤에야 숫자, 써 본 쪽의 답, 성공 기준을 준다. */
export async function after(target, folders, how = {}) {
  const folder = real(target), kinds = folders.map(real).map(at => ({ at, ...readJson(path.join(at, 'fresh.json')) }))
  const tried = kinds.filter(({ kind }) => kind === 'try'), seen = kinds.filter(({ kind }) => kind === 'measure').map(({ at }) => at), tasks = tried.flatMap(one => one.tasks)
  if (!tasks.length) throw new Error('써 본 폴더를 하나 이상 적어 주세요.')
  const first = checkJudge(folder), say = afterBrief(tasks, seen, folder)
  const done = await ask(folder, say, how, { tasks, see: tried.map(({ at }) => at) })
  return written(await written(done, 'verdict.json', ({ runs, flaws }) => {
    const none = tasks.filter(at => ![true, false, null].includes(runs.find(run => run.run === at)?.completed))
    if (none.length || !Array.isArray(flaws)) throw new Error(`runs에 completed가 없는 회차: ${none.join(', ') || '없음'}. flaws는 없으면 빈 배열로 적는다.`)
  }, how), 'judge.json', first, how)
}

// ── 정말 아무 글도 붙지 않는지 ──

// Loopback Responses API for installed Codex CLI integration tests.
export async function fakeResponsesModel(reply) {
  const key = 'local-engine-test', keys = new Set()
  let index = 0
  const server = http.createServer(async (req, res) => {
    if (!req.url.endsWith('/responses')) return res.writeHead(404).end('{}')
    keys.add(req.headers.authorization)
    let raw = ''
    for await (const part of req.setEncoding('utf8')) raw += part
    const call = await reply(JSON.parse(raw)), id = String(++index)
    const item = call
      ? { type: 'function_call', name: call[0], namespace: call[2], id: 'fc_' + id, call_id: 'c_' + id, arguments: JSON.stringify(call[1]) }
      : { type: 'message', role: 'assistant', id: 'msg_' + id, content: [{ type: 'output_text', text: '끝냈습니다.' }] }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n')
    send('response.created', { response: { id: 'resp_' + id } })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', { response: { id: 'resp_' + id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: 'http://127.0.0.1:' + server.address().port, keys, more: { TRIAL_API_KEY: key },
    close: () => { server.closeAllConnections(); server.close() } }
}

/** 정한 도구를 차례로 부르고 끝내는 가짜 모델. 받은 요청을 모두 모아 둔다. */
export async function fakeModel(steps = [], { engine = 'claude' } = {}) {
  const chosen = normalizeEngine(engine)
  // A local integration test can reply using the preceding MCP result (for
  // example the session token of this particular connection).
  const reply = (body, index) => typeof steps === 'function' ? steps(body, index) : steps[index]
  const requests = [], results = new Map(), keys = new Set()
  if (chosen === 'antigravity') {
    let index = 0
    const server = http.createServer((req, res) => {
      let raw = ''
      req.setEncoding('utf8').on('data', part => { raw += part }).on('end', async () => {
        const body = raw ? JSON.parse(raw) : null
        keys.add(req.headers['x-goog-api-key'] ?? req.headers.authorization)
        if (!req.url.includes('GenerateContent') && !req.url.includes('generateContent')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{}')
        requests.push(body)
        for (const item of body?.contents ?? []) {
          for (const part of item?.parts ?? []) {
            const fr = part?.functionResponse
            if (fr) results.set(fr.id ?? `${fr.name}_${results.size}`, { name: fr.name, is_error: Boolean(fr.response?.error), content: fr.response?.error ?? JSON.stringify(fr.response ?? {}) })
          }
        }
        const call = await reply(body, index++) ?? '끝냈습니다.'
        const parts = Array.isArray(call) ? [{ functionCall: { name: call[0], args: call[1] ?? {} } }] : [{ text: call }]
        const payload = { candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } }
        if (req.url.includes('alt=sse') || req.url.includes('streamGenerateContent')) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.end(`data: ${JSON.stringify(payload)}\n\n`)
        } else {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify(payload))
        }
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    return {
      requests, results: () => [...results.values()], keys,
      more: { GEMINI_API_KEY: 'only-for-this-check', GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:' + server.address().port },
      close: () => { server.closeAllConnections(); server.close() },
    }
  }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8').on('data', part => { raw += part }).on('end', async () => {
      const body = raw ? JSON.parse(raw) : null
      keys.add(req.headers.authorization ?? req.headers['x-api-key'])
      if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
      const call = body.tools?.length ? await reply(body, requests.filter(({ tools }) => tools?.length).length) : null
      requests.push(body)
      for (const { content } of body.messages) if (Array.isArray(content)) for (const part of content) if (part.type === 'tool_result') results.set(part.tool_use_id, part)
      const tool = Array.isArray(call), block = tool ? { type: 'tool_use', id: 'toolu_' + requests.length, name: call[0], input: {} } : { type: 'text', text: '' }
      const delta = tool ? { type: 'input_json_delta', partial_json: JSON.stringify(call[1]) } : { type: 'text_delta', text: call ?? '끝냈습니다.' }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const [type, data] of [
        ['message_start', { message: { id: 'msg_' + requests.length, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }],
        ['content_block_start', { index: 0, content_block: block }], ['content_block_delta', { index: 0, delta }], ['content_block_stop', { index: 0 }],
        ['message_delta', { delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }], ['message_stop', {}],
      ]) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
      res.end()
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { requests, results: () => [...results.values()], keys, more: { ANTHROPIC_API_KEY: 'only-for-this-check', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' },
  close: () => { server.closeAllConnections(); server.close() } }
}

const textsOf = content => typeof content === 'string' ? [content] : (content ?? []).map(part => part.text ?? '').filter(Boolean)

function agyGuideLines(homeDir) {
  if (!homeDir) return []
  const files = [
    path.join(homeDir, '.gemini', 'GEMINI.md'),
    path.join(homeDir, '.gemini', 'AGENTS.md'),
    path.join(homeDir, '.gemini', 'config', 'GEMINI.md'),
    path.join(homeDir, '.gemini', 'config', 'AGENTS.md'),
  ]
  const rulesDir = path.join(homeDir, '.gemini', 'config', 'rules')
  try {
    for (const ent of fs.readdirSync(rulesDir, { withFileTypes: true })) if (ent.isFile() && ent.name.endsWith('.md')) files.push(path.join(rulesDir, ent.name))
  } catch {}
  const lines = []
  for (const file of files) {
    if (!fs.existsSync(file)) continue
    for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
      const line = raw.trim()
      if (line.length > 15 && line !== '---') lines.push(line)
    }
  }
  return [...new Set(lines)]
}

/** 실제와 같은 선택지로 한 번 띄워, 모델이 받은 글에서 우리가 준 것을 뺀 나머지를 돌려준다. */
export async function lookAtInput(numbers, { more = {}, ...how } = {}) {
  const engine = normalizeEngine(how.engine)
  const parent = real(fs.mkdtempSync(path.join(os.tmpdir(), 'first-use-check-'))), model = await fakeModel([], { engine })
  try {
    const { folder } = await tryOut(path.join(parent, 'desk'), numbers, { ...how, engine, more: { ...model.more, ...more } }), say = tryBrief(numbers)
    if (engine === 'antigravity') {
      const [req] = model.requests
      const sysParts = (req?.systemInstruction?.parts ?? []).map(part => part.text ?? '').filter(Boolean)
      const userParts = (req?.contents ?? []).flatMap(item => (item?.parts ?? []).map(part => part.text ?? '').filter(Boolean))
      const sysWrap = `<System Prompt>\n${ROLE}\n</System Prompt>`
      const userWrap = `<USER_REQUEST>\n${say}\n</USER_REQUEST>`
      const clean = text => text.replaceAll(sysWrap, '').replaceAll(userWrap, '').replaceAll(say, '').replaceAll(ROLE, '').replaceAll(folder, '(빈 폴더)').trim()
      const rest = [...sysParts, ...userParts].map(clean).filter(Boolean)
      const tools = (req?.tools ?? []).flatMap(tool => (tool.functionDeclarations ?? []).map(fn => fn.name))
      const allowed = new Set(HAND(folder).agyTools)
      const homeDir = more.HOME || process.env.EGDESK_TRYOUT_AGY_HOME || process.env.HOME || ''
      const own = agyGuideLines(homeDir)
      const { mcpServers } = globalAgyCustomizations(homeDir)
      const rawReqText = [...rest, JSON.stringify(req?.tools ?? [])].join('\n')
      const leakedTools = tools.filter(name => /^mcp[_:/-]/i.test(name) || AGY_FORBIDDEN_TOOLS.has(name)).map(name => '도구 ' + name)
      const leakedMcp = mcpServers.filter(name => name.length > 2 && new RegExp(`\\b${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\b`, 'i').test(rawReqText)).map(name => 'MCP ' + name)
      const found = [...new Set([...innerNames(rest.join('\n')), ...own.filter(line => rest.some(text => text.includes(line))), ...leakedTools, ...leakedMcp])]
      return { engine, rest, tools, blockedTools: tools.filter(name => !allowed.has(name)), guide: own.length, found }
    }
    const [{ system, messages, tools }] = model.requests.filter(body => body.tools?.length)
    const rest = [...textsOf(system), ...messages.flatMap(({ content }) => textsOf(content))].filter(text => text !== say && text !== ROLE).map(text => text.replaceAll(folder, '(빈 폴더)').trim())
    // 사용자의 지침에서 나온 줄이 하나라도 들었는지는 그 파일과 직접 견준다.
    const guide = path.join(more.CLAUDE_CONFIG_DIR || process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME ?? '', '.claude'), 'CLAUDE.md')
    const own = fs.existsSync(guide) ? fs.readFileSync(guide, 'utf8').split('\n').map(line => line.trim()).filter(line => line.length > 15) : []
    return { engine, rest, tools: tools.map(tool => tool.name), guide: own.length, found: [...innerNames(rest.join('\n')), ...own.filter(line => rest.some(text => text.includes(line)))] }
  } finally {
    model.close()
    fs.rmSync(parent, { recursive: true, force: true })
  }
}

const HOW = `쓰는 법
  egdesk-tryout-fresh.mjs check [--engine claude|antigravity] [--model <이름>] [--effort <수준>]
  egdesk-tryout-fresh.mjs old <새 폴더> <고치기 바로 앞의 커밋>
  egdesk-tryout-fresh.mjs prepare|try <새 폴더> <과제 번호 ...> [공통 선택지]
  egdesk-tryout-fresh.mjs next <새 폴더> <써 본 폴더>/T16 ... [공통 선택지]
  egdesk-tryout-fresh.mjs measure|judge <새 폴더> <써 본 폴더>/T9 ... [--before <앞선 판정 폴더>] [공통 선택지]
  egdesk-tryout-fresh.mjs why <써 본 폴더> <판정한 폴더> [공통 선택지]
  egdesk-tryout-fresh.mjs after <판정한 폴더> <써 본 폴더 ...> [<옮겨 적은 폴더>] [공통 선택지]

공통 선택지: --engine claude|antigravity  --model <이름>  --effort none|low|medium|high|xhigh|max
환경 변수:   EGDESK_TRYOUT_ENGINE  EGDESK_TRYOUT_MODEL  EGDESK_TRYOUT_EFFORT  EGDESK_TRYOUT_AGY_HOME
`

async function main(given) {
  const { how, words } = parseCli(given)
  const [what, target, ...rest] = words
  if (what === 'check' && !target) {
    const { engine, rest: left, tools, blockedTools = [], guide, found } = await lookAtInput(['1'], how)
    const label = engine === 'antigravity' ? 'Antigravity' : 'Claude Code'
    const blockedLine = blockedTools.length ? `\n훅과 권한으로 막은 도구: ${blockedTools.join(', ')}` : ''
    process.stdout.write(`${found.length ? '붙어서는 안 될 글이 있습니다: ' + found.join(' / ') : `우리가 준 글 말고는 개발 글이 없습니다(이 컴퓨터의 지침 ${guide}줄 가운데 0줄).`}\n쓸 수 있는 도구: ${tools.filter(name => !blockedTools.includes(name)).join(', ')}${blockedLine}\n\n${label}가 스스로 붙인 글 ${left.length}개:\n${left.map(text => '---\n' + text).join('\n')}\n`)
    return found.length ? 1 : 0
  }
  if (what === 'old' && target && rest.length === 1) {
    const { folder, app, version } = layOld(target, rest[0])
    process.stdout.write(`${sayVersion(version)}에 지금의 책상 도구를 얹었습니다.\n써 볼 때: EGDESK_TRY_APP=${app}\n다 쓰면: git worktree remove --force ${folder}\n`)
    return 0
  }
  const numbers = rest.length > 0 && rest.every(word => /^\d+$/.test(word))
  const run = { prepare: numbers && prepare, try: numbers && tryOut, next: rest.length && nextDay, measure: rest.length && measure, judge: rest.length && judge, why: rest.length === 1 && why, after: rest.length && after }[what]
  if (!run) { process.stderr.write(HOW); return 2 }
  const done = await run(target, what === 'why' ? rest[0] : rest, how)
  if (done.left?.length) process.stdout.write(`닫지 않은 책상을 닫았습니다: ${done.left.join(', ')}\n\n`)
  process.stdout.write(done.answer + '\n\n' + done.folder + '\n')
  if (done.kind !== 'try' || !done.inner.length) return 0
  process.stdout.write(`이 회차는 버립니다. 화면에 없는 안쪽 이름을 썼습니다: ${done.inner.join(', ')}\n`)
  return 1
}

if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)) }
  catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 1 }
}
