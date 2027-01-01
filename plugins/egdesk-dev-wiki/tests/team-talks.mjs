// 이 맥의 공동 판을 함께 쓰는 여러 T3 대화. 세 엔진이 실제로 보내는 모양의 훅 입력을 진짜 진입점에 넣는다.
// 라이브 공동 판과 T3 기록에는 닿지 않는다: 모두 시험마다 새로 만드는 임시 폴더에 있다.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { callTeam, teamRequest } from '../src/team-service.mjs'
import { teamDirectory, teamSettings } from '../src/team-connection.mjs'
import { fixtureRepo, PLUGIN_ROOT, WRAPPER } from './helpers.mjs'

const now = () => new Date().toISOString()

const DECLARED = { claude: 'hooks.json', codex: 'codex-hooks.json', antigravity: 'antigravity-hooks.json' }
/** 엔진은 자기 선언이 이름을 통째로 듣는 도구에만 훅을 부른다. 저장소의 선언 파일을 그대로 읽는다. */
function heard(engine, event, tool) {
  const source = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks', DECLARED[engine]), 'utf8'))
  return ((source.hooks ?? source['egdesk-dev-wiki'])[event] ?? []).some(({ matcher }) => new RegExp('^(?:' + matcher + ')$').test(tool))
}

/** 표준 입력으로 훅을 부르고 표준 출력을 그대로 돌려준다. 어떤 경우에도 0으로 끝나야 한다. */
function call(wrapper, command, event, env, cwd, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(wrapper, [command, event], { cwd, env })
    let out = '', err = ''
    child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk })
    child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk })
    child.on('close', status => status === 0 && !err ? resolve(out) : reject(new Error('훅이 조용히 끝나지 않음: ' + status + ' ' + err)))
    child.stdin.end(JSON.stringify(input))
  })
}

export function talks(t, { repo = fixtureRepo() } = {}) {
  const state = path.join(repo.dir, 't3-state.sqlite')
  const db = new DatabaseSync(state, { timeout: 5000 }) // 명령을 지켜보는 프로세스가 읽는 동안에도 적는다.
  t.after(() => db.close())
  // 실제 T3 기록과 같은 표와 칸(공동 판이 읽는 것만).
  db.exec(`
    CREATE TABLE projection_projects(project_id TEXT,workspace_root TEXT,deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY,project_id TEXT,title TEXT,updated_at TEXT,deleted_at TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages(message_id TEXT,thread_id TEXT,run_id TEXT,created_at TEXT,role TEXT,streaming INTEGER,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id TEXT PRIMARY KEY,thread_id TEXT,driver TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs(run_id TEXT PRIMARY KEY,thread_id TEXT,provider_thread_id TEXT,status TEXT,payload_json TEXT,requested_at TEXT,completed_at TEXT,ordinal INTEGER);
    CREATE TABLE orchestration_v2_projection_turn_items(turn_item_id TEXT PRIMARY KEY,thread_id TEXT,type TEXT,status TEXT,run_id TEXT,ordinal INTEGER,updated_at TEXT,payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents(subagent_id TEXT,thread_id TEXT,provider_thread_id TEXT,child_thread_id TEXT,status TEXT,started_at TEXT,updated_at TEXT,payload_json TEXT);
  `)
  db.prepare('INSERT INTO projection_projects VALUES (?,?,NULL)').run('p', repo.root)
  const shared = { ...repo.env, EGDESK_DEV_WIKI_T3_STATE: state, EGDESK_DEV_WIKI_TEAM_DECISION: 'off' }
  let ordinal = 0

  function talk(engine, title, { thread = 'mcp:' + randomUUID(), native = randomUUID(), hookEnv = {}, known = true, wrapper = WRAPPER } = {}) {
    const run = 'run:' + native
    const provider = 'provider:' + native
    db.prepare("INSERT OR IGNORE INTO orchestration_v2_projection_threads VALUES (?,'p',?,?,NULL,'{}')").run(thread, title, now())
    const record = () => db.prepare('INSERT OR REPLACE INTO orchestration_v2_projection_provider_threads VALUES (?,?,?,?)')
      .run(provider, thread, { claude: 'claudeAgent', codex: 'codex', antigravity: 'antigravity' }[engine], JSON.stringify({ nativeThreadRef: known ? { nativeId: native } : null }))
    record()
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?,?,?,'running','{}',?,NULL,?)").run(run, thread, provider, now(), ++ordinal)
    // MCP와 셸은 세 엔진 모두 자기 대화 번호를 받는다. Codex의 훅만 받지 못한다.
    const own = { ...shared, T3CODE_THREAD_ID: thread }
    const env = { claude: { ...own, CLAUDECODE: '1', CLAUDE_PROJECT_DIR: repo.root }, codex: shared, antigravity: own }[engine]
    const home = repo.env.HOME
    const file = engine === 'claude' ? path.join(home, '.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/gu, '-'), native + '.jsonl')
      : engine === 'codex' ? path.join(home, '.codex', 'sessions', '2026', '12', '30', 'rollout-2026-12-30T09-00-00-' + native + '.jsonl')
      : path.join(home, '.gemini', 'antigravity-cli', 'brain', native, '.system_generated', 'logs', 'transcript_full.jsonl')
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    if (!fs.existsSync(file)) fs.writeFileSync(file, '')
    let invocation = 0

    const self = {
      engine, title, thread, native, run, provider, file, env: { ...env, ...hookEnv }, own, settings: teamSettings(own), db, state, repo,
      /** 훅 하나. 붙은 글이나 질문 카드를 돌려준 까닭만 돌려준다. */
      async hook(event, fields = {}, { env: extra = {}, cwd = repo.root } = {}) {
        const using = { ...self.env, ...extra }
        if (engine === 'antigravity') {
          const out = await call(wrapper, 'hook-agy', event, using, cwd, { conversationId: native, workspacePaths: [repo.root], transcriptPath: file,
            artifactDirectoryPath: path.dirname(file), modelName: 'auto', lastUserInput: '', hookEventName: event, cwd, stepIdx: 5, ...fields })
          const reply = out ? JSON.parse(out) : {}
          if (Object.keys(reply).some(key => key !== 'injectSteps')) throw new Error('Antigravity 답 모양이 다름: ' + out.slice(0, 200))
          return (reply.injectSteps ?? []).map(step => step.systemMessage.systemMessage).join('\n\n')
        }
        const out = await call(wrapper, 'hook', event, using, cwd, { session_id: native, transcript_path: file, cwd, hook_event_name: event,
          permission_mode: 'bypassPermissions', ...(engine === 'codex' && { turn_id: 'turn-' + native, model: 'fixture' }), ...fields })
        if (!out) return ''
        const reply = JSON.parse(out)
        if (Object.keys(reply).some(key => !['hookSpecificOutput', 'systemMessage'].includes(key)) || reply.hookSpecificOutput.hookEventName !== event) {
          throw new Error('훅 답 모양이 다름: ' + out.slice(0, 200))
        }
        return reply.hookSpecificOutput.permissionDecisionReason ?? reply.hookSpecificOutput.additionalContext
      },
      /** 도구 하나의 입력. 결과 칸은 엔진마다 다르다. */
      tool(command, id, { agent, ...more } = {}) {
        if (engine === 'antigravity') return { toolCall: { id: 'call_' + id, name: 'run_command', args: { CommandLine: command, Cwd: repo.root, WaitMsBeforeAsync: 500, ...more } } }
        return { tool_name: 'Bash', tool_use_id: (engine === 'claude' ? 'toolu_' : 'exec-') + id, tool_input: { command, ...more }, ...(agent && { agent_id: agent, agent_type: 'worker' }) }
      },
      /** 명령이 돌기 직전. Antigravity는 글을 바로 붙이지 못해 다음 모델 호출에서 받는다. */
      async before(command, id, more) {
        const text = await self.hook('PreToolUse', self.tool(command, id, more))
        return engine === 'antigravity' ? text + await self.hook('PreInvocation', { invocationNum: ++invocation }) : text
      },
      /** 명령이 끝난 직후. Codex에 설치된 선언은 셸의 끝에 훅을 부르지 않고, Claude는 실패한 도구에 다른 훅을 부른다. */
      async after(command, id, { ok = true, out = 'done', ...more } = {}) {
        self.finish(command, id, { ok, out })
        const tool = self.tool(command, id, more)
        if (engine === 'codex') return ''
        if (engine === 'antigravity') {
          const text = await self.hook('PostToolUse', { ...tool, ...(!ok && { error: 'exit status 1' }) })
          return text + await self.hook('PreInvocation', { invocationNum: ++invocation })
        }
        return ok ? self.hook('PostToolUse', { ...tool, tool_response: { stdout: out, stderr: '', interrupted: false, isImage: false } })
          : self.hook('PostToolUseFailure', { ...tool, error: 'Exit code 1\n' + out, is_interrupt: false })
      },
      /** T3에 일을 맡기기 직전. 도구 이름은 엔진마다 다르고, Antigravity는 붙는 글을 다음 모델 호출에서 받는다. */
      async handing(args, tool = 'delegate_task') {
        if (engine !== 'antigravity') return self.hook('PreToolUse', { tool_name: (engine === 'claude' ? 'mcp__t3-code__' : tool === 'delegate_task' ? 'mcp__t3_code_direct__' : 'mcp__t3_code__') + tool, tool_use_id: randomUUID(), tool_input: args })
        const text = await self.hook('PreToolUse', { toolCall: { id: 'call_' + randomUUID(), name: 'mcp_t3-code_' + tool, args } })
        return text + await self.hook('PreInvocation', { invocationNum: ++invocation })
      },
      /**
       * T3의 PR 도구 하나. 선언이 듣지 않는 시점에는 실제 엔진처럼 훅을 부르지 않는다. packed는 도구를 tool_call 하나로 묶어 주는 모양이다.
       * Claude와 Codex는 결과를 훅에 주고, Antigravity는 주지 않아 T3 기록에만 남는다. Codex는 실패한 도구에 끝 훅을 부르지 않는다.
       */
      prTool(tool, args, id, { packed = false } = {}) {
        const name = { claude: 'mcp__t3-code__', codex: 'mcp__t3_code__', antigravity: 'mcp_t3-code_' }[engine] + (packed ? 'tool_call' : tool)
        const key = (engine === 'claude' ? 'toolu_' : 'call_') + id, input = packed ? { name: tool, arguments: args } : args
        const use = engine === 'antigravity' ? { toolCall: { id: key, name, args: input } } : { tool_name: name, tool_use_id: key, tool_input: input }
        const fire = async (event, more) => {
          const text = heard(engine, event, name) ? await self.hook(event, { ...use, ...more }) : ''
          return engine === 'antigravity' ? text + await self.hook('PreInvocation', { invocationNum: ++invocation }) : text
        }
        const record = (status, output) => db.prepare("INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?,?,'dynamic_tool',?,?,?,?,?)")
          .run('item:' + key, thread, status, run, ++ordinal, now(), JSON.stringify({ nativeItemRef: { nativeId: key }, name: tool, input, output, startedAt: now() }))
        return {
          before: () => fire('PreToolUse'),
          after(result) {
            const content = [{ type: 'text', text: JSON.stringify(result) }]
            if (engine === 'antigravity') record('completed', JSON.stringify(result))
            return fire('PostToolUse', { claude: { tool_response: content }, codex: { tool_response: { content, structuredContent: result, isError: false } }, antigravity: {} }[engine])
          },
          refused(error) {
            if (engine === 'claude') return fire('PostToolUseFailure', { error, is_interrupt: false })
            if (engine === 'antigravity') return fire('PostToolUse', { error })
            record('failed', error)
          },
        }
      },
      /** 엔진과 T3가 기록에 남기는 끝. */
      finish(command, id, { ok = true, out = 'done', status = ok ? 'completed' : 'failed' } = {}) {
        const key = { claude: 'toolu_', codex: 'exec-', antigravity: 'call_' }[engine] + id
        if (engine === 'claude') self.log({ type: 'user', sessionId: native, toolUseResult: ok ? { stdout: out, stderr: '', interrupted: false, isImage: false } : 'Error: Exit code 1\n' + out,
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: key, content: ok ? out : 'Exit code 1\n' + out, ...(!ok && { is_error: true }) }] } })
        if (engine === 'codex') self.log({ type: 'event_msg', payload: { type: 'item_completed', thread_id: native, turn_id: 'turn-' + native,
          item: { type: 'CommandExecution', id: key, command, status: ok ? 'completed' : 'failed', exit_code: ok ? 0 : 1, aggregated_output: out } } })
        db.prepare("INSERT OR REPLACE INTO orchestration_v2_projection_turn_items VALUES (?,?,'command_execution',?,?,?,?,?)").run('item:' + key, thread, status, run, ++ordinal, now(),
          JSON.stringify({ nativeItemRef: { nativeId: key }, input: command, output: out, startedAt: now(), ...(engine !== 'claude' && { exitCode: ok ? 0 : 1 }) }))
      },
      log: (...rows) => fs.appendFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n'),
      runIs: status => db.prepare('UPDATE orchestration_v2_projection_runs SET status=?,completed_at=? WHERE run_id=?').run(status, status === 'running' ? null : now(), run),
      /** 새 대화는 T3가 엔진 번호를 조금 늦게 적는다. */
      learn() { known = true; record() },
      team: request => callTeam(request, { env: own }),
      board: request => teamRequest(self.settings, request),
      address: { device: 'local', session: teamSettings(own).session },
      send: (to, body, more = {}) => callTeam({ action: 'send', requestId: randomUUID(), to: to.address, body, ...more }, { env: own }),
      leases: async () => (await callTeam({ action: 'check' }, { env: own })).leases,
    }
    return self
  }
  return { repo, db, state, talk, env: shared, dir: teamDirectory(shared) }
}

/** 그 시각대의 시계로 읽은 시:분. 오늘이 아니면 날짜도 붙는다. 판에 묻고 답을 받는 사이 분이 넘어갈 수 있어 바로 뒤의 분도 함께 준다. */
export const minutesIn = (zone, at) => [at, at + 3000].map(time => {
  const [day, today] = [time, Date.now()].map(when => new Date(when).toLocaleDateString('en-US', { timeZone: zone, month: 'numeric', day: 'numeric' }))
  return (day === today ? '' : day + ' ') + new Date(time).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })
})

/** 조건이 될 때까지 짧게 되풀이해 본다. 되면 바로 끝난다. 바쁜 컴퓨터에서는 프로세스가 뜨는 데만 몇 초가 걸린다. */
export async function until(check, { tries = 150, ms = 100 } = {}) {
  for (let i = 0; i < tries; i++) {
    const value = await check()
    if (value) return value
    await delay(ms)
  }
  return null
}
