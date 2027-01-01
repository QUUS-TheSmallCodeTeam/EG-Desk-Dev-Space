// 세 엔진이 훅을 부르는 모양 그대로 대화 하나를 이어 간다. 훅은 실제 명령으로 돌고, AI에게 붙은 글만 돌려준다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { WRAPPER } from './helpers.mjs'

export const ENGINES = ['Claude', 'Codex', 'Antigravity']

const attached = reply => reply?.hookSpecificOutput?.additionalContext ?? reply?.reason ??
  reply?.injectSteps?.map(step => step.systemMessage?.systemMessage ?? '').join('\n\n') ?? ''

function hook(env, cwd, name, event, payload) {
  return new Promise((resolve, reject) => {
    const child = spawn(WRAPPER, [name, event], { env, cwd })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data })
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data })
    child.on('error', reject)
    child.on('close', code => {
      try { assert.deepEqual([code, stderr], [0, '']); resolve(attached(stdout ? JSON.parse(stdout) : null)) } catch (error) { reject(error) }
    })
    child.stdin.end(JSON.stringify(payload))
  })
}

export function engineTalk(repo, engine, { env: more = {}, id = 'talk-' + engine.toLowerCase(), cwd = repo.root } = {}) {
  const agy = engine === 'Antigravity', codex = engine === 'Codex'
  const env = { ...repo.env, ...(engine === 'Claude' && { CLAUDE_PROJECT_DIR: repo.root }), ...(codex && { CODEX_THREAD_ID: id }), ...more }
  const file = codex ? path.join(env.HOME, '.codex', 'sessions', `rollout-${id}.jsonl`)
    : agy ? path.join(env.HOME, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
      : path.join(env.HOME, '.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let prompt = '', turn = 0, step = 0
  const call = (event, fields = {}) => hook(env, cwd, agy ? 'hook-agy' : 'hook', event, agy
    ? { cwd, conversationId: id, workspacePaths: [repo.root], transcriptPath: file, hookEventName: event, lastUserInput: prompt, ...fields }
    : { cwd, session_id: id, transcript_path: file, hook_event_name: event, permission_mode: 'default', ...(codex && { turn_id: 'turn-' + turn }), ...fields })
  // Antigravity는 도구 앞뒤에 글을 붙이지 못해 다음 부름에 함께 붙는다.
  const next = () => agy ? call('PreInvocation', { invocationNum: ++step }) : ''
  const use = async (name, args, reply, change = () => {}) => {
    const fields = agy ? { toolCall: { name, args } } : { tool_name: name, tool_input: args, tool_use_id: 'tool-' + ++step }
    const before = await call('PreToolUse', fields)
    await change()
    const after = await call('PostToolUse', { ...fields, ...(agy ? reply?.exit_code && { error: 'exit ' + reply.exit_code } : { tool_response: reply }) })
    return { before, after: [after, await next()].filter(Boolean).join('\n\n') }
  }
  return {
    id, env, file, call, next,
    start: () => call('SessionStart', { source: 'startup' }),
    ask(text) {
      prompt = text
      turn += 1
      if (agy) return call('PreInvocation', { invocationNum: 0 })
      const message = { role: 'user', content: text }
      fs.appendFileSync(file, JSON.stringify(codex ? { type: 'response_item', payload: { type: 'message', ...message } } : { type: 'user', message }) + '\n')
      return call('UserPromptSubmit', { prompt: text })
    },
    /** 파일 끝에 글을 더한다. 디스크의 파일도 함께 바뀐다. */
    edit(relative, added) {
      const target = path.join(repo.root, relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      const last = fs.existsSync(target) ? fs.readFileSync(target, 'utf8').trimEnd().split('\n').at(-1) : ''
      const change = () => fs.appendFileSync(target, added + '\n')
      if (codex) return use('apply_patch', { command: `*** Begin Patch\n*** Update File: ${relative}\n@@\n ${last}\n${added.split('\n').map(line => '+' + line).join('\n')}\n*** End Patch` }, 'Done!', change)
      if (agy) return use('edit_file', { Path: target, TargetContent: last, ReplacementContent: `${last}\n${added}` }, undefined, change)
      return use('Edit', { file_path: target, old_string: last, new_string: `${last}\n${added}` }, { filePath: target }, change)
    },
    /** run을 주면 앞뒤 훅 사이에 정말로 돌리고, 그 끝값으로 결과를 만든다. */
    shell: (command, { output = '', code = 0, run } = {}) => {
      const reply = agy ? { exit_code: code } : codex ? { output, exit_code: code } : { stdout: output, stderr: '', interrupted: false, ...(code && { is_error: true }) }
      return use(agy ? 'run_command' : 'Bash', agy ? { CommandLine: command } : { command }, reply, run && (async () => { const ended = await run(); if (agy || codex) reply.exit_code = ended; else if (ended) reply.is_error = true }))
    },
    /** 엔진이 스스로 띄운 작업자에게 맡긴다. 그 작업자가 시작하며 받은 글과, 파일 하나를 열거나 고치기 앞에 받은 글을 돌려준다. */
    async entrust(task, relative) {
      const who = 'worker-' + ++step, target = path.join(repo.root, relative)
      if (agy) {
        await call('PreToolUse', { toolCall: { name: 'invoke_subagent', args: { Prompt: task } } })
        const child = { conversationId: who, rootConversationId: id, lastUserInput: task }
        const start = [await call('SessionStart', { ...child, source: 'startup' }), await call('PreInvocation', { ...child, invocationNum: 0 })]
        await call('PreToolUse', { ...child, toolCall: { name: 'read_file', args: { Path: target } } })
        return { start: start.filter(Boolean).join('\n\n'), tool: await call('PreInvocation', { ...child, invocationNum: 1 }) }
      }
      await call('PreToolUse', { tool_use_id: 'entrust-' + step, ...(codex ? { tool_name: 'spawn_agent', tool_input: { message: task, agent_type: 'worker' } }
        : { tool_name: 'Agent', tool_input: { description: '맡긴 일', prompt: task, subagent_type: 'worker' } }) })
      const child = { agent_id: who, agent_type: 'worker' }
      return { start: await call('SubagentStart', child), tool: await call('PreToolUse', { ...child, tool_use_id: 'work-' + step, ...(codex
        ? { tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Update File: ${relative}\n@@\n-a\n+b\n*** End Patch` } }
        : { tool_name: 'Read', tool_input: { file_path: target } }) }) }
    },
    stop(answer, { active = false } = {}) {
      if (!agy) return call('Stop', { last_assistant_message: answer, stop_hook_active: active })
      const created_at = new Date().toISOString()
      fs.writeFileSync(file, [
        { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index: 0, created_at, content: `<USER_REQUEST>${prompt}</USER_REQUEST>` },
        { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 1, created_at, content: answer },
      ].map(row => JSON.stringify(row)).join('\n') + '\n')
      return call('Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL', continuationActive: active })
    },
  }
}
