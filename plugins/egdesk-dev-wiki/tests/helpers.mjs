// 시험 공용 준비물. 실제 앱 데이터 폴더는 절대 쓰지 않는다: 모든 시험이 임시 폴더의 EGDESK_DATA_DIR 만 쓴다.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { REPO_MARKERS } from '../src/readers.mjs'

export const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..')
export const HELPER_DIR = path.join(REPO_ROOT, 'apps', 'firefox-ui-demo', 'helper')
export const APP_DIR = 'apps/firefox-ui-demo'

const made = []
process.on('exit', () => {
  for (const dir of made) try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 이미 없음 */ }
})

export function tempDir(label = 'egdw') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${label}-`)))
  made.push(dir)
  return dir
}

/** 격리 환경: 데이터 폴더, 홈, code-map DB 위치까지 모두 임시 폴더 안. */
export function isolatedEnv(dir = tempDir(), extra = {}) {
  const home = path.join(dir, 'home')
  fs.mkdirSync(home, { recursive: true })
  // Pass only the runner's numeric heap limit into isolated hook and MCP
  // processes. Never inherit loaders or other options from the user's shell.
  const heap = process.env.NODE_OPTIONS?.trim().match(/^--max-old-space-size=[1-9]\d*$/)?.[0]
  return {
    PATH: process.env.PATH,
    TMPDIR: process.env.TMPDIR ?? os.tmpdir(),
    HOME: home,
    USERPROFILE: home,
    LANG: 'ko_KR.UTF-8',
    EGDESK_DATA_DIR: path.join(dir, 'egdesk-data'),
    EGDESK_DEV_WIKI_CODE_MAP_DB: path.join(dir, 'code-map.sqlite'),
    EGDESK_NODE: process.execPath,
    GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'tester', GIT_AUTHOR_EMAIL: 'tester', GIT_COMMITTER_NAME: 'tester', GIT_COMMITTER_EMAIL: 'tester',
    ...extra,
    ...(heap ? { NODE_OPTIONS: [extra.NODE_OPTIONS, heap].filter(Boolean).join(' ') } : {}),
  }
}

export const git = (cwd, env, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** 비밀값처럼 보이는 글자는 저장소에 그대로 적지 않고 실행할 때 조립한다. */
export const fakeSecrets = () => {
  const run = (ch, n) => ch.repeat(n)
  return {
    openai: 'sk' + '-' + run('a1B2', 8),
    google: 'AI' + 'za' + run('Q7x', 12),
    github: 'gh' + 'p_' + run('Zz9', 12),
    jwt: ['ey' + 'J' + run('hbGci', 4), 'ey' + 'J' + run('zdWIi', 4), run('s1G_', 6)].join('.'),
    bearer: 'Bear' + 'er ' + run('t0K', 8),
    koreanPassword: '비밀' + '번호: ' + 'qwer' + '1234!',
    privateKey: '-----BEGIN ' + 'PRIVATE KEY-----\nMII' + run('x', 24),
    aws: 'AK' + 'IA' + run('A1B2', 4),
  }
}

/** 폴더 아래 모든 파일 바이트에 이 글자가 있는지. 데이터베이스 옆 파일(-wal 등)까지 본다. */
export function bytesContain(dir, text) {
  const needle = Buffer.from(text)
  if (!fs.existsSync(dir)) return false
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .some(entry => fs.readFileSync(path.join(entry.parentPath, entry.name)).includes(needle))
}

/** 빈칸과 한글이 든 임시 git 저장소. 씨앗 목록이 가리키는 실제 문서와 시험 파일 자리를 그대로 옮겨 둔다. */
export function fixtureRepo({ dir = tempDir(), name = '이지 데스크 저장소', extraEnv } = {}) {
  const env = isolatedEnv(dir, extraEnv)
  const root = path.join(dir, name)
  const catalog = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'catalog', 'egdesk-seed.json'), 'utf8'))
  const files = new Set([...REPO_MARKERS, ...catalog.pages.flatMap(page => page.sources.map(source => source.path))])
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.copyFileSync(path.join(REPO_ROOT, file), path.join(root, file))
  }
  const css = path.join(root, APP_DIR, 'overlay', 'CSS', 'eg-desk-surface.uc.css')
  fs.mkdirSync(path.dirname(css), { recursive: true })
  fs.writeFileSync(css, '/* 시험용 */\n')
  git(root, env, 'init', '-q', '-b', 'main')
  git(root, env, 'add', '-A')
  git(root, env, 'commit', '-q', '-m', 'fixture')
  return { dir, env, root, css, addWorktree: label => { const tree = path.join(dir, label); git(root, env, 'worktree', 'add', '-q', '-b', `tree-${label.length}`, tree); return tree } }
}

/** 플러그인이 든 저장소와 worktree. withDesk면 책상 MCP(egdesk)가 읽는 앱의 코드와 규칙 문서도 옮긴다. */
export function installed({ withDesk = false, ...options } = {}) {
  const repo = fixtureRepo(options)
  const plugin = path.join(repo.root, 'plugins', 'egdesk-dev-wiki')
  const copy = (part, keep) => fs.cpSync(path.join(REPO_ROOT, part), path.join(repo.root, part), { recursive: true, filter: file => keep(file) })
  copy('plugins/egdesk-dev-wiki', file => !file.includes(`${path.sep}tests`))
  if (withDesk) {
    const app = path.join(REPO_ROOT, APP_DIR)
    const modules = folder => file => file === path.join(app, folder) || (path.dirname(file) === path.join(app, folder) && file.endsWith('.mjs') && !file.endsWith('.test.mjs'))
    for (const folder of ['helper', 'overlay/resources']) copy(`${APP_DIR}/${folder}`, modules(folder))
    for (const folder of ['docs/skills', 'docs/design']) copy(`${APP_DIR}/${folder}`, () => true)
  }
  git(repo.root, repo.env, 'add', '-A')
  git(repo.root, repo.env, 'commit', '-q', '-m', 'plugin')
  return { ...repo, plugin }
}

export const WRAPPER = path.join(PLUGIN_ROOT, 'bin', 'egdesk-dev-wiki')

/** 래퍼로 실제 MCP 서버를 띄우고 줄 단위 JSON-RPC로 이야기한다. 표준 출력에 온 줄은 모두 그대로 모아 둔다. */
export function mcpClient(t, { env, cwd, command = WRAPPER, args = ['mcp'] }) {
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  const waiting = new Map()
  const loose = []
  let rest = ''
  let stderr = ''
  let nextId = 0
  child.stdout.setEncoding('utf8').on('data', chunk => {
    const parts = (rest + chunk).split('\n')
    rest = parts.pop()
    for (const line of parts) {
      lines.push(line)
      const message = JSON.parse(line)
      const key = Array.isArray(message) ? 'batch' : message.id
      if (waiting.has(key)) { waiting.get(key)(message); waiting.delete(key) } else loose.push(message)
    }
  })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const closed = new Promise(resolve => child.on('close', code => resolve(code)))
  const wait = id => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`응답 없음: ${id} ${stderr}`)) }, 15_000)
    waiting.set(id, message => { clearTimeout(timer); resolve(message) })
  })
  const client = {
    lines, loose, wait, closed, get stderr() { return stderr },
    write: text => child.stdin.write(text),
    request(method, params) {
      const id = ++nextId
      const reply = wait(id)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`)
      return reply
    },
    async call(name, args = {}) {
      const { result, error } = await client.request('tools/call', { name, arguments: args })
      if (error) throw Object.assign(new Error(error.message), { rpc: error })
      const text = result.content[0].text
      return { text, isError: result.isError === true, data: JSON.parse(text) }
    },
    close() { child.stdin.end(); return closed },
    kill: signal => child.kill(signal),
  }
  t.after(() => { child.kill() })
  return client
}

const hookInput = (event, cwd, input) => (typeof input === 'string' ? input : JSON.stringify({ session_id: 's1', cwd, hook_event_name: event, ...input }))
const hookReply = (event, { status, stdout, stderr }) => {
  if (status !== 0 || stderr) throw new Error(`훅이 조용히 끝나지 않음: ${status} ${stderr}`)
  if (!stdout) return ''
  const reply = JSON.parse(stdout)
  if (Object.keys(reply).join() !== 'hookSpecificOutput' || Object.keys(reply.hookSpecificOutput).sort().join() !== 'additionalContext,hookEventName' || reply.hookSpecificOutput.hookEventName !== event) throw new Error(`훅 답 모양이 다름: ${stdout.slice(0, 200)}`)
  return reply.hookSpecificOutput.additionalContext
}

/** 래퍼로 훅을 실제로 돌리고 붙은 글만 돌려준다. 막는 답(decision, permissionDecision)이나 오류가 섞이면 실패한다. */
export function hookRunner(env, cwd) {
  const run = (event, input = {}) => hookReply(event, spawnSync(WRAPPER, ['hook', event], { cwd, env, input: hookInput(event, cwd, input), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
  run.async = (event, input = {}) => new Promise((resolve, reject) => {
    const child = spawn(WRAPPER, ['hook', event], { cwd, env })
    const out = { stdout: '', stderr: '' }
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', chunk => { out[name] += chunk })
    child.on('close', status => { try { resolve(hookReply(event, { ...out, status })) } catch (error) { reject(error) } })
    child.stdin.end(hookInput(event, cwd, input))
  })
  run.tool = (tool_name, tool_input, extra = {}) => run('PreToolUse', { tool_name, tool_input, ...extra })
  return run
}

/** 시험용 결정 모델 답. weights는 물음마다 보기의 확률이고, 남은 몫은 none이나 no가 가져간다. */
export function decisionAnswers(body, { weights = {}, noul = 0, tokens = 1000 } = {}) {
  const answers = {}
  for (const [name, question] of Object.entries(body.questions)) {
    if (question.type === 'noul') { answers[name] = { type: 'noul', noul, confidence: Math.max(noul, 1 - noul) }; continue }
    const options = Object.keys(question.criteria)
    const given = weights[name] ?? {}
    const quiet = options.includes('none') ? 'none' : 'no'
    const left = 1 - Object.values(given).reduce((sum, p) => sum + p, 0)
    const probabilities = Object.fromEntries(options.map(option => [option, given[option] ?? (option === quiet ? left : 0)]))
    const choice = options.reduce((best, option) => (probabilities[option] > probabilities[best] ? option : best))
    answers[name] = { type: 'choice', choice, probabilities, confidence: probabilities[choice] }
  }
  return { model: 'gemini-decision-2', answers, usage: { total_input_tokens: tokens, total_output_tokens: 0, total_tokens: tokens } }
}
/** 쪽의 이름표(p0 ...)를 제목으로 찾는다. */
export const optionFor = (body, title) => Object.entries(JSON.parse(body.input).pages ?? Object.fromEntries(Object.entries(body.questions.pick_0?.criteria ?? {}))).find(([, line]) => line.startsWith(`${title} - `))?.[0]

/**
 * 본체 브리지의 실제 중계 처리기(helper/egdesk-decision-relay.mjs)와 결정 모델 클라이언트를 임시 포트에 띄운다. 바깥으로 나가는 요청만 answer(body)가 대신한다.
 * asked에는 결정 모델이 받았을 요청이, hits에는 이 서버에 온 요청이 쌓인다.
 */
export async function decisionBridge(t, { answer = body => decisionAnswers(body), status = 200, delayMs = 0, mode = 'on', key = ['AI', 'za', 'devWikiTestKey0123456789abc'].join(''), cap = null } = {}) {
  const [{ createDecisionRelayHttpHandler }, { createDecisionBudget, createDecisionClient }] = await Promise.all(['egdesk-decision-relay.mjs', 'egdesk-decision-client.mjs'].map(file => import(path.join(HELPER_DIR, file))))
  const asked = []
  const hits = []
  const client = createDecisionClient({
    provider: 'gemini', getApiKey: () => key, budget: createDecisionBudget({ monthlyInputTokenCap: cap }),
    async fetchImpl(url, init) {
      const body = JSON.parse(init.body)
      asked.push(body)
      if (delayMs) await new Promise((resolve, reject) => { const timer = setTimeout(resolve, delayMs); init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')) }, { once: true }) })
      return new Response(JSON.stringify(status === 200 ? await answer(body) : { error: { code: status, message: `업스트림 글 ${key}` } }), { status })
    },
  })
  let handler
  const server = http.createServer(async (req, res) => {
    hits.push({ url: req.url, headers: req.headers })
    if (!await handler(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"Not found"}') }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const { port } = server.address()
  handler = createDecisionRelayHttpHandler({ client: () => client, mode: () => mode, port })
  return { env: { EGDESK_BRIDGE_URL: `http://127.0.0.1:${port}`, EGDESK_DEV_WIKI_DECISION: 'on' }, asked, hits, key }
}

/** 엔진이 남기는 대화 기록 파일. rows는 [누가, 글]의 목록이다. */
export function transcript(dir, rows, { engine = 'claude' } = {}) {
  const file = path.join(dir, `${engine}-${rows.length}.jsonl`)
  fs.writeFileSync(file, rows.map(([role, text]) => JSON.stringify(engine === 'claude'
    ? { type: role, message: { role, content: role === 'user' ? text : [{ type: 'thinking', thinking: '속말' }, { type: 'text', text }, { type: 'tool_use', name: 'Read', input: {} }] } }
    : { type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })).join('\n') + '\n')
  return file
}
