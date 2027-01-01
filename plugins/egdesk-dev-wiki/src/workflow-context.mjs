import fs from 'node:fs'
import path from 'node:path'
import { claudeTranscriptPath, worktreeOwner } from './claude-trace.mjs'
import { rootKeyOf } from './indexer.mjs'
import { routingDigest } from './routing-events.mjs'
import { assertPlainAncestors } from './schema.mjs'

const safeId = value => typeof value === 'string' && /^[a-z0-9_-]{1,200}$/i.test(value)
const MAX_AGE = 10 * 60_000
const MAX_SCRIPT = 1024 * 1024
const JOURNAL_TAIL = 1024 * 1024
// 본 대화가 요약되어 구간이 바뀌어도, 그 뒤에 시작하는 작업자가 찾을 수 있게 따로 적는다.
const CALLS = 'workflow'
const slot = call => 'workflow:' + routingDigest(call)

/** 스크립트 글. 파일 자리만 넘겼으면 그 파일을 읽는다. */
export function workflowScript({ input, cwd }) {
  if (typeof input.script === 'string') return input.script
  if (typeof input.scriptPath !== 'string') return
  try { return readText(fs.realpathSync.native(path.resolve(cwd, input.scriptPath)), MAX_SCRIPT) } catch { /* 없는 파일은 도구가 알린다. */ }
}

// Ordinary Agent calls have a one-use handoff. A Workflow call can produce
// several children, so keep only reusable page IDs, keyed by the parent call.
// 고른 쪽이 없어도 적는다. 그래야 그 작업자가 앞 워크플로의 글을 받지 않는다.
export function leaveWorkflow(context, pages) {
  const { payload, input, delivery, store, channel = 'common' } = context
  if (!delivery.recording || !safeId(payload.tool_use_id)) return
  store.routingState(delivery.sessionId, CALLS, channel, slot(payload.tool_use_id), { at: Date.now(), pages: pages.map(page => page.id),
    ...(typeof input.script === 'string' && { script: routingDigest(input.script) }), ...(safeId(input.resumeFromRunId) && { run: input.resumeFromRunId }) })
}

/** 부모가 맡겨 둔 것을 읽는다. 따로 만든 작업 사본의 작업자는 부모 저장소의 이름으로 찾는다. */
export function fromParent({ store, root, channel, env }, read) {
  const owner = channel === 'claude' && worktreeOwner(env, root)
  if (!owner) return read()
  const own = store.rootKey
  try {
    store.rootKey = rootKeyOf(owner)
    return read()
  } finally { store.rootKey = own }
}

function readText(file, limit, part) {
  let fd
  try {
    assertPlainAncestors(path.dirname(file))
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || (!part && info.size > limit) ||
        (process.getuid && info.uid !== process.getuid())) return
    const buffer = Buffer.alloc(Math.min(info.size, limit))
    const bytes = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, part === 'tail' ? info.size - buffer.length : 0))
    const end = part === 'first' ? bytes.indexOf(10) : bytes.length
    if (end >= 0) return bytes.subarray(0, end).toString('utf8')
  } catch { /* Claude can still be writing this artifact. */ }
  finally { if (fd !== undefined) fs.closeSync(fd) }
}

function readOwned(file, limit, part) {
  try { return JSON.parse(readText(file, limit, part)) } catch { /* 없거나 아직 적는 중이다. */ }
}

function childPaths({ payload, delivery, env, root }) {
  if (!safeId(payload.agent_id)) return
  const transcript = claudeTranscriptPath(env, delivery.sessionId, root) ?? claudeTranscriptPath(env, delivery.sessionId, worktreeOwner(env, root))
  if (!transcript) return
  const agent = payload.agent_id.startsWith('agent-') ? payload.agent_id : 'agent-' + payload.agent_id
  return { transcript, agent, dir: path.join(transcript.slice(0, -'.jsonl'.length), 'subagents') }
}

/** Claude Workflow workers keep their own recorded assignment, without the
 * ordinary Agent metadata's parent tool ID. Match the exact child before
 * reading its first recorded user row. */
export function workflowTask(context) {
  const { env, payload, delivery, root } = context
  if (env.CODEX_THREAD_ID !== undefined || env.CODEX_SESSION_ID !== undefined) return
  const paths = childPaths(context)
  if (!paths) return
  const folder = path.join(paths.dir, 'workflows')
  try {
    assertPlainAncestors(folder)
    const runs = fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory() && safeId(entry.name))
    for (const run of runs.slice(-100)) {
      const base = path.join(folder, run.name, paths.agent)
      const transcript = base + '.jsonl'
      if (payload.transcript_path && ![paths.transcript, transcript].includes(payload.transcript_path)) continue
      const meta = readOwned(base + '.meta.json', 16_384)
      if (meta?.inWorkflowRun !== true || meta.spawnDepth !== 1) continue
      const row = readOwned(transcript, 32_768, 'first')
      if (row?.type === 'user' && row.isSidechain === true && row.rowSource === 'recorded' &&
          row.sessionId === delivery.sessionId && 'agent-' + row.agentId === paths.agent && row.cwd === root &&
          row.message?.role === 'user' && typeof row.message.content === 'string') return row.message.content
    }
  } catch { /* There may be no workflow directory in this session. */ }
}

function parentCall(context) {
  const { payload, channel } = context
  if (safeId(payload.parent_tool_use_id)) return payload.parent_tool_use_id
  if (channel !== 'claude') return
  const paths = childPaths(context)
  if (!paths || (payload.transcript_path && payload.transcript_path !== paths.transcript)) return
  const meta = readOwned(path.join(paths.dir, paths.agent + '.meta.json'), 16_384)
  return safeId(meta?.toolUseId) ? meta.toolUseId : undefined
}

/**
 * 이 작업자가 속한 실행. Claude Code는 작업자를 시작하기 직전에 실행 폴더의 journal.jsonl에 번호를 적는다.
 * 작업자의 기록과 meta.json은 시작 훅이 끝난 뒤에 생기므로 여기서는 읽을 수 없다.
 */
function workflowRun(context) {
  const paths = childPaths(context)
  if (!paths) return
  const folder = path.join(paths.dir, 'workflows')
  const agentId = paths.agent.slice('agent-'.length)
  const started = line => {
    if (!line.includes(agentId)) return false
    try { const row = JSON.parse(line); return row.type === 'started' && row.agentId === agentId } catch { return false }
  }
  try {
    assertPlainAncestors(folder)
    const runs = fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isDirectory() && safeId(entry.name)).flatMap(({ name }) => {
      const journal = path.join(folder, name, 'journal.jsonl')
      const at = fs.statSync(journal, { throwIfNoEntry: false })?.mtimeMs
      return Date.now() - at <= 60_000 ? [{ name, journal, at }] : []
    }).sort((a, b) => b.at - a.at)
    const run = runs.find(item => readText(item.journal, JOURNAL_TAIL, 'tail')?.split('\n').some(started))
    if (!run) return
    // 글로 넘긴 스크립트는 실행 번호를 이름 끝에 단 사본으로 남는다.
    const scripts = path.join(paths.transcript.slice(0, -'.jsonl'.length), 'workflows', 'scripts')
    const copy = fs.existsSync(scripts) && fs.readdirSync(scripts).find(name => name.endsWith(`-${run.name}.js`))
    const script = copy ? readText(path.join(scripts, copy), MAX_SCRIPT) : undefined
    return { name: run.name, born: fs.statSync(path.join(folder, run.name)).birthtimeMs, script: script === undefined ? undefined : routingDigest(script) }
  } catch { /* There may be no workflow directory in this session. */ }
}

/** 이 작업자의 워크플로를 부를 때 고른 쪽. 워크플로 작업자가 아니면 undefined다. */
export function workflowPages(context) {
  const { payload, delivery, store, channel = 'common' } = context
  if (!delivery.recording) return
  const call = parentCall(context)
  if (call) return store.routingState(delivery.sessionId, CALLS, channel, slot(call))?.pages
  const run = channel === 'claude' ? workflowRun(context) : undefined
  if (!run && payload.agent_type !== 'workflow-subagent') return
  const calls = store.routingStates(delivery.sessionId, CALLS, channel, 'workflow:')
  if (!run) return calls.find(item => Date.now() - item.at <= MAX_AGE)?.pages ?? []
  // 이어서 돌린 실행은 번호로, 글로 넘긴 스크립트는 글로, 파일로 넘긴 것은 실행 폴더가 생기기 바로 전의 호출로 찾는다.
  const before = calls.filter(item => item.at <= run.born)
  return (calls.find(item => item.run === run.name) ?? before.find(item => item.script === run.script) ??
    before.find(item => !run.script || !item.script))?.pages ?? []
}
