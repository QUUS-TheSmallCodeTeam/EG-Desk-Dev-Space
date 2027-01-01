// 훅 하나가 공동 판과 할 일. 위키 글을 고르는 안쪽 훅과 따로 돌아서, 위키가 할 말이 없거나 멈춘 때에도 차례를 잡고 돌려준다.
// 알려 주기만 한다. 공동 판에 무슨 일이 있어도 안쪽 훅의 답은 그대로 나가고 명령을 막지 않는다.
import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { isClaudeHook } from './claude-trace.mjs'
import { findRepo } from './readers.mjs'
import { validHookSession } from './store.mjs'
import { t3Thread, teamCommandsOn, teamSettings } from './team-connection.mjs'
import { shellIntents, teamMcpIntent } from './team-command-intent.mjs'
import { hookConversation } from './team-conversation.mjs'
import { appendNote, sweepTalkFiles, takeNotes } from './team-later.mjs'
import { workingNews } from './team-news.mjs'

// Claude Code는 실패한 도구에 PostToolUse 대신 PostToolUseFailure를 부른다.
const TOOL_EVENTS = ['PreToolUse', 'PostToolUse', 'PostToolUseFailure']
const SHELL_TOOLS = ['Bash', 'shell', 'local_shell', 'exec_command', 'run_command']
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const switchedOff = env => env.EGDESK_DEV_WIKI_HOOKS === 'off' || env.EGDESK_DEV_WIKI_READONLY === 'on' ||
  env.EGDESK_DEV_WIKI_TEAM_MODE === 'off' || env.EGDESK_DEV_WIKI_TEAM_HOOKS === 'off'

const commandOf = ({ command, cmd, CommandLine }) => Array.isArray(command) ? command.join('\n')
  : [command, cmd, CommandLine].find(value => typeof value === 'string') ?? ''

/** 도구가 따로 정한 실행 폴더. 서로 다르거나 없는 폴더면 어느 저장소의 일인지 알 수 없어 null이다. */
function folderOf(input, cwd) {
  const named = ['workdir', 'cwd', 'Cwd', 'WorkingDirectory'].map(key => input[key]).filter(value => value != null)
  if (!named.length) return cwd
  if (named.some(value => typeof value !== 'string' || !value.trim() || value.includes('\0'))) return null
  // "link/.."은 링크가 가리키는 곳의 위다. 글자로 줄이지 않고 그대로 푼다.
  const real = new Set(named.map(value => realpathSync.native(path.isAbsolute(value) ? value : cwd + path.sep + value)))
  return real.size === 1 ? [...real][0] : null
}

/** 병합, 배포, 데이터베이스 변경일 수 있는 도구만 본다. 나머지 명령에는 무거운 모듈을 읽지 않는다. */
function mayNeedTurn(tool, input, command) {
  if (!SHELL_TOOLS.includes(tool)) return !!teamMcpIntent(tool, input)
  const { intents, candidates } = shellIntents(command, { branch: () => 'main' })
  return !!(intents.length || candidates.length)
}

async function turnNote({ event, env, native, worker, channel, codex, payload, origin, tool, input, cwd }) {
  const failure = event === 'PostToolUseFailure'
  const command = SHELL_TOOLS.includes(tool) ? commandOf(input) : ''
  if (!mayNeedTurn(tool, input, command)) return ''
  const at = folderOf(input, cwd)
  if (at === null) return ''
  const who = hookConversation(env, native, { codex })
  if (!teamCommandsOn(who.env)) return ''
  // 따로 띄운 실행의 차례는 부모 대화의 차례와 섞지 않는다.
  const agentKey = [!who.own && 'run:' + native, worker].filter(Boolean).join('/') || 'main'
  return (await import('./team-hooks.mjs')).teamCommand({ env: who.env, payload: failure ? { ...payload, error: payload.error || 'failed' } : payload,
    origin, channel, cwd: at, root: findRepo(cwd)?.root ?? cwd, delivery: { sessionId: native, agentKey, recording: true } },
  failure ? 'PostToolUse' : event, command)
}

/** 이 대화가 다시 열리기 전에 돌리던 명령의 차례가 남아 있으면 돌려준다. reopened는 엔진이 새로 떴다는 뜻이다. */
async function settleOwn(env, native, reopened) {
  const settings = teamCommandsOn(env) && teamSettings(env)
  if (!settings || !existsSync(settings.dir)) return
  const thread = t3Thread(env)
  const { settleCommands } = await import('./team-command-observer.mjs')
  await settleCommands(env, settings, job => thread ? job.thread === thread : job.owner === settings.session,
    job => reopened && job.session === native)
}

/** 시작, 질문, 종료 때 안쪽 훅이 쓸 환경변수. 따로 띄운 실행에는 부모 대화의 소식을 붙이지 않는다. */
async function talkEnv(event, env, native, { codex, reopened, working = event === 'Stop' } = {}) {
  if (event === 'SessionStart') sweepTalkFiles(env)
  const who = hookConversation(env, native, { codex })
  if (!who.own) return { ...env, EGDESK_DEV_WIKI_TEAM_HOOKS: 'off' }
  if (!working) await settleOwn(who.env, native, reopened)
  return who.env
}

function attach(event, output, note) {
  if (!note) return output
  const reply = output ? JSON.parse(output) : {}
  const { additionalContext: inner, ...given } = reply.hookSpecificOutput ?? {}
  // 질문 카드를 돌려주는 답이면 그 까닭 뒤에 잇는다.
  const why = given.permissionDecisionReason
  return JSON.stringify({ ...reply, hookSpecificOutput: { ...given, hookEventName: event,
    ...(why ? { permissionDecisionReason: why + '\n\n' + note } : { additionalContext: [note, inner].filter(Boolean).join('\n\n') }) } })
}

async function around(open, wiki) {
  let turn
  try { turn = await open() } catch { /* 공동 판의 고장이 위키 글을 막으면 안 된다. */ }
  const output = await wiki(turn ?? {})
  try { return turn?.close ? await turn.close(output) : output } catch { return output }
}

/** Claude Code와 Codex의 훅 하나. wiki는 위키 글을 고르는 안쪽 훅이다. */
export const commonTurn = (event, raw, env, wiki) => around(async () => {
  if (switchedOff(env)) return
  const payload = JSON.parse(raw)
  // 기록만 남기는 검토(review_only)에서는 명령이 돌지 않고 끝도 오지 않는다.
  if (!isObject(payload) || !validHookSession(payload.session_id) || payload.review_only === true) return
  const native = payload.session_id
  const file = payload.transcript_path
  const claude = typeof file === 'string' ? path.basename(file) === native + '.jsonl' : isClaudeHook(env, payload)
  const codex = !claude && (payload.turn_id !== undefined || typeof file === 'string')
  if (!TOOL_EVENTS.includes(event)) {
    // Claude Code는 대화마다 프로세스가 따로 있어, 새로 뜨면 앞에서 돌리던 명령은 뒤에서 돌던 것까지 남아 있지 않다.
    const reopened = claude && event === 'SessionStart' && ['startup', 'resume'].includes(payload.source)
    return { env: await talkEnv(event, env, native, { codex, reopened }) }
  }
  const cwd = typeof payload.cwd === 'string' && path.isAbsolute(payload.cwd) ? payload.cwd : env.CLAUDE_PROJECT_DIR || process.cwd()
  const worker = typeof payload.agent_id === 'string' && payload.agent_id ? payload.agent_id.slice(0, 200) : undefined
  const note = await turnNote({ event, env, native, codex, payload, cwd, tool: payload.tool_name, worker,
    input: isObject(payload.tool_input) ? payload.tool_input : {}, ...(claude && { channel: 'claude' }) })
  // 사람이 멈춘 도구의 결과 뒤에는 모델이 이어 가지 않는다. 그때 붙이면 전한 것으로만 적히고 묻힌다.
  const listening = !worker && payload.is_interrupt !== true
  return { close: async output => attach(event, output, [note, listening && await workingNews(env, native, { codex })].filter(Boolean).join('\n')) }
}, wiki)

/** Antigravity는 도구 전후에 글을 붙일 수 없다. 그때 생긴 말은 두었다가 다음 모델 호출에서 전한다. */
export const antigravityTurn = (event, raw, env, wiki) => around(async () => {
  if (switchedOff(env)) return
  const input = JSON.parse(raw)
  const own = input?.conversationId
  if (!isObject(input) || !validHookSession(own) || (input.hookEventName && input.hookEventName !== event)) return
  const root = validHookSession(input.rootConversationId) ? input.rootConversationId : own
  if (event === 'PreInvocation') {
    // 0번째 호출은 사람이나 다른 대화의 말로 시작하는 차례다. 그때의 소식은 안쪽 훅이 질문과 함께 붙인다.
    const news = own === root && input.invocationNum > 0 ? await workingNews(env, own) : ''
    const note = [...takeNotes(env, own), news].filter(Boolean).join('\n')
    return { env: await talkEnv(event, env, root, { working: input.invocationNum > 0 }), note, close: output => inject(output, note) }
  }
  if (!TOOL_EVENTS.includes(event)) return { env: await talkEnv(event, env, root) }
  const { name: tool, args } = input.toolCall ?? {}
  if (!isObject(args)) return
  const places = input.cwd ? [input.cwd] : Array.isArray(input.workspacePaths) && input.workspacePaths.length ? input.workspacePaths : [process.cwd()]
  const cwd = places.find(dir => typeof dir === 'string' && findRepo(dir)?.known)
  if (!cwd) return
  appendNote(env, own, await turnNote({ event, env, native: root, worker: own === root ? undefined : own, channel: 'antigravity',
    payload: { transcript_path: input.transcriptPath }, origin: input, tool, input: args, cwd }))
}, wiki)

/** 안쪽 훅이 이미 실어 보낸 글이면 그대로, 할 말이 없어 비운 답이면 새로 싣는다. */
function inject(output, note) {
  if (!note) return output
  const steps = output ? JSON.parse(output).injectSteps ?? [] : []
  const [first, ...rest] = steps.map(step => step.systemMessage?.systemMessage)
  if (first?.includes(note)) return output
  return JSON.stringify({ injectSteps: [[note, first].filter(Boolean).join('\n\n'), ...rest].map(text => ({ systemMessage: { systemMessage: text } })) })
}
