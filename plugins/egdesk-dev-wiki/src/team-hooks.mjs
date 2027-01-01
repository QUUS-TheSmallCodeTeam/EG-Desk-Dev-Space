// Advisory signals for a configured team. Never transfer a prompt, shell
// command, hook input, local path, sender text or provider session ID.
// Every hook loads this file, so whatever opens the shared board is loaded only when a hook has to ask it.
import { linkedTeam, t3Thread, teamCommandsOn, teamHooksOn, teamSessionForThread, teamSettings } from './team-connection.mjs'
import { commandChoice, commandScores, teamPrivateText } from './team-decision.mjs'
import { shellIntents, teamMcpIntent, teamShellArgv } from './team-command-intent.mjs'
import { commandRepo, currentBranch } from './team-command-repo.mjs'
import { commandMemo, jobId, saveCommandMemo, teamDigest as digest } from './team-command-state.mjs'
import { teamResult } from './team-command-evidence.mjs'
import { printed } from './team-command-result.mjs'
import { talkNames } from './team-direct-input.mjs'
import { busyLine, clock, localTime, noticeText } from './team-notice.mjs'

const JOB_LIFE = 16 * 60_000
const MODEL_LIFE = 30 * 86_400_000
const client = (env, worker) => teamHooksOn(env) && teamSettings(env, { worker })
const send = async (settings, request) => (await import('./team-service.mjs')).teamRequest(settings, request, 650)

/** turn은 새 차례가 시작될 때, spoken은 그 차례를 사람이 열었을 때다. 다른 대화가 깨운 차례를 사람이 말한 것으로 적으면 연속 깨우기 한도가 풀린다. */
export async function teamNotice({ env, delivery, channel = 'common' }, turn, spoken = turn) {
  const settings = client(env)
  if (!settings || !delivery.recording) return ''
  const agentKey = '#team:' + digest([channel, settings.url ?? 'local', settings.device, settings.session]).slice(0, 20)
  const once = key => delivery.once('team:' + key, { agentKey })
  const reply = await send(settings, { action: 'check', ...(spoken ? { active: true }
    : t3Thread(env) ? { register: true } : { notify: true }) })
  if (!reply.ok) return once('offline') ? '공동 판에 연결하지 못했습니다. 새 소식과 작업 차례는 확인 전입니다.' : ''
  // 온 글의 첫 줄은 사람이 말한 때와 도구를 쓸 때 붙는다. 대화를 열 때 전하면 말 없이 닫힌 대화에 묻힌다.
  const news = turn ? await send(settings, { action: 'news', turn: true }) : {}
  const name = talkNames(env, settings.device)
  const notes = []
  // 첫 줄을 내주지 않는 앞 판의 서버에서는 몇 건이 누구에게서 왔는지만 안다.
  if (turn && !news.ok && reply.unread > 0 && once('unread:' + reply.newestUnread)) {
    notes.push('읽지 않은 알림 ' + reply.unread + '건(' + reply.senders.slice(0, 4).map(row => name(row) + ' ' + row.count + '건').join(', ') +
      ')은 wiki_team의 read로 볼 수 있습니다.')
  }
  const free = ['main', 'db'].filter(resource => [reply, news].some(from => from.ready?.includes(resource)))
  const ready = free.length ? (await import('./team-command-observer.mjs')).postponed(env, settings, free) : []
  if (reply.reminders?.length) {
    notes.push('아직 답하지 않은 물음이 ' + reply.reminders.length + '건 있습니다: ' +
      reply.reminders.slice(0, 3).map(row => name(row) + '(replyTo ' + row.id + ')').join(', '))
  }
  const overdue = reply.unanswered?.filter(row => row.overdue === true) ?? []
  const redirected = reply.redirected?.filter(row => once('other-inbox:' + row.id)) ?? []
  const olderQuestions = reply.olderQuestions?.filter(row => once('other-outbox:' + row.id)) ?? []
  if (redirected.length) notes.push('이 기기의 다른 대화에 30분 넘게 읽지 않은 물음이 ' + redirected.length + '건 있습니다.')
  if (olderQuestions.length) notes.push('이 기기의 다른 대화에서 보낸 물음 가운데 이틀 넘게 답이 없는 것이 ' + olderQuestions.length + '건입니다.')
  if (overdue.length && once('waiting:' + overdue[0].id)) notes.push('보낸 물음 중 하루 넘게 답이 없는 것이 ' + overdue.length + '건입니다.')
  // 다른 컴퓨터의 결정이 이미 이 위키에 들어왔으면 따로 찾아보게 하지 않는다.
  const taken = linkedTeam(env) && (await import('./team-share.mjs')).caughtUp(delivery.store, env, reply.sharedHead)
  if (Number.isSafeInteger(reply.sharedHead) && reply.sharedHead > 0 && !taken && once('head:' + reply.sharedHead)) {
    notes.push('결정 공유 이력이 ' + reply.sharedHead + '번까지 있습니다. wiki_team의 current로 유효한 요지만 확인하세요.')
  }
  return noticeText(env, settings, { ...news, ready }, notes.map(note => '- ' + note))
}

export const commandIntent = command => shellIntents(command).intents.find(intent => intent.resource) ?? null

// Merge tools name another repository in their own fields, not by a folder.
export const repositoryOf = ({ repository, owner, repo }) => [repository, owner && repo && owner + '/' + repo].find(value => typeof value === 'string' && value)

function commandInfo({ env, payload, delivery, root, origin, cwd, channel = 'common' }, command) {
  const agy = channel === 'antigravity'
  const input = (agy ? origin.toolCall?.args : payload.tool_input) ?? {}
  const tool = agy ? origin.toolCall?.name : payload.tool_name
  const id = agy ? origin.toolCall?.id : payload.tool_use_id ?? payload.tool_call_id
  const worker = delivery.agentKey === 'main' ? undefined : delivery.agentKey
  const settings = client(env, worker)
  if (!settings || typeof id !== 'string' || !id.trim() || id.length > 256) return null
  const key = digest([settings.device, settings.session, channel, delivery.sessionId, worker ?? null, id])
  const shell = Array.isArray(input.command) ? teamShellArgv(input.command) : command
  const parsed = shellIntents(shell, { cwd, home: env.HOME, locate: place => commandRepo(place, cwd), branch: repo => currentBranch(repo.root) })
  const mcp = command ? null : teamMcpIntent(tool, input)
  if (mcp && commandRepo({ dir: cwd, repo: repositoryOf(input.arguments ?? input) }, cwd)) {
    if (mcp.candidate) parsed.candidates.push([mcp.candidate])
    else {
      parsed.intents.push(mcp)
      const name = /_tool_call$/u.test(tool) ? input.name : /^mcp_+(.+?)__?/u.exec(tool)?.[1] ?? tool
      parsed.works.push({ ...mcp, key: mcp.resource ?? mcp.kind, tool: name, mcp: true, sure: true, draft: (input.arguments ?? input).draft === true })
    }
  }
  const explicitBackground = !!(input.run_in_background || input.background || input.RunInBackground)
  const error = payload.error || origin?.error
  return { settings, key, id, worker, channel, root, cwd, tool, input, parsed, explicitBackground,
    terminal: agy ? origin.toolResult : payload.tool_response,
    failed: !!(error || payload.tool_response?.isError || origin?.toolResult?.isError),
    started: !error || /^exit (?:code|status)\b/iu.test(error),
    transcript: payload.transcript_path, session: delivery.sessionId }
}

async function decideCommand(env, { parsed, settings, cwd, root }, command, budget) {
  if (!parsed.candidates.length || budget < 50 || env.EGDESK_DEV_WIKI_TEAM_DECISION === 'off' ||
    (command && teamPrivateText(command))) return []
  // Include the checkout and execution directory only in the local digest.
  // Values of environment assignments, local paths and tool arguments stay here.
  const text = parsed.candidates.map(([entry, first, second, ...args]) => {
    const name = entry.split('/').at(-1)
    const part = token => /^[a-zA-Z0-9_.:-]{1,100}$/u.test(token ?? '') ? token : ''
    if (['sh', 'bash', 'zsh', 'node', 'python', 'python3', 'ruby', 'deno'].includes(name)) {
      return [name, part(first?.split('/').at(-1))].filter(Boolean).join(' ')
    }
    if (['make', 'npm', 'pnpm', 'yarn', 'bun'].includes(name)) {
      return [name, part(first), first === 'run' || first === 'exec' ? part(second) : '',
        [second, ...args].find(value => ['--prod', '--production', 'production', 'staging'].includes(value))].filter(Boolean).join(' ')
    }
    return part(name)
  }).filter(Boolean).join('\n')
  if (text.length > 1500 || teamPrivateText(text)) return []
  const key = 'intent:' + digest([root, cwd, command ?? text])
  const cached = commandMemo(settings.dir, key)
  if (Array.isArray(cached)) return cached
  if (!saveCommandMemo(settings.dir, key, [], MODEL_LIFE, true)) return []
  const intents = commandChoice(await commandScores(env, text, budget))
  saveCommandMemo(settings.dir, key, intents, MODEL_LIFE)
  return intents
}

/** 도구가 끝났다. 시작할 때 적어 둔 일을 보고 차례를 돌려주고, 확실히 한 일은 다른 대화에 알린다. */
async function afterCommand({ settings, key, channel, terminal, failed, started, explicitBackground }, command) {
  const job = commandMemo(settings.dir, 'job:' + key)
  if (!job?.intents) return ''
  const { closeCommand, sendCommand } = await import('./team-command-observer.mjs')
  // 셸이 아닌 도구는 결과에 상태가 없다. 결과가 왔으면 그 자리에서 끝난 것이다. 결과를 주지 않는 엔진에서는 지켜보는 쪽이 끝을 찾는다.
  const state = command || terminal === undefined ? teamResult(terminal, { claude: channel === 'claude' }) : { done: true, successful: true }
  if (state.handle != null) saveCommandMemo(settings.dir, 'handle:' + key, state.handle, JOB_LIFE)
  if (state.running && !failed) {
    await Promise.all(job.intents.filter(intent => intent.resource).map(({ resource }) => sendCommand(settings, {
      action: 'running_command', commandId: jobId(key, resource), resource,
    })))
  }
  if ((!state.done && !failed) || (explicitBackground && !failed && state.handle == null && !terminal?.status && !terminal?.Status)) return ''
  // 시작도 못 한 명령이면 모두 끝났고, 돌다가 끝났으면 셸의 &로 보낸 부분은 아직 돌 수 있다.
  const ending = started ? job.intents.filter(intent => !intent.shellBackground) : job.intents
  const replies = await closeCommand(settings, key, ending, !failed && state.successful, { ...job, output: printed(terminal) })
  // 제때 돌려준 것은 알리지 않는다. 쥐었던 대화가 할 일이 없고, 잡을 때 이미 저절로 돌려준다고 말했다.
  return replies.map(({ ok, code, resource, taken }) => taken ? '명령이 끝나기 전에 ' + resource + ' 차례의 시간이 지나 다른 대화가 차례를 이어 잡았습니다. 두 일이 겹쳤을 수 있습니다.'
    : !ok && code !== 'stale_fence' && resource ? resource + ' 차례의 종료 결과를 확인하지 못했습니다.' : '').filter(Boolean).join(' ')
}

export async function teamCommand(context, event, command) {
  const at = Date.now()
  const { env, delivery } = context
  if (!teamCommandsOn(env) || !delivery.recording) return ''
  const info = commandInfo(context, command)
  if (!info) return ''
  if (event === 'PostToolUse') return afterCommand(info, command)
  const { settings, key, parsed, input, explicitBackground, channel } = info
  if (event !== 'PreToolUse' || !(parsed.intents.length || parsed.candidates.length)) return ''
  const model = await decideCommand(env, info, command, Math.max(0, 580 - (Date.now() - at)))
  const unique = new Map()
  for (const intent of [...parsed.intents, ...model]) {
    const kind = intent.resource ?? intent.kind
    const previous = unique.get(kind)
    const shellBackground = previous?.shellBackground || parsed.backgroundKeys.has(kind) ||
      (parsed.backgroundCandidate && model.includes(intent))
    const selected = previous && intent.kind !== 'deploy' ? previous : { ...intent, ...(previous?.about && { about: previous.about }) }
    unique.set(kind, { ...selected, shellBackground })
  }
  const intents = [...unique.values()]
  if (!intents.length) return ''
  const background = explicitBackground || input.tty === true
  const timeout = input.timeout_ms ?? input.timeout ?? input.TimeoutMs
  const seconds = Number.isFinite(timeout) ? Math.ceil(timeout / 1000) : 0
  const ttlFor = intent => Math.min(900, Math.max(!background && !intent.shellBackground && intent.kind === 'merge' ? 300 : 900, seconds + 180))
  // `team wait`와 할 일을 한 줄로 돌린 명령. 그 차례는 여기서 먼저 잡으므로, 셸의 기다림이 이 명령의 몫임을 알아보게 적는다.
  // 놓치면 제 차례에 막히므로 글자로 넉넉히 찾는다. 기다렸다가 이어진다고 말할 때는 셸을 읽은 parsed.waited로 가린다.
  const waits = [...String(command ?? '').matchAll(/\bteam\s+wait\s+(main|db)\b/gu)].map(match => match[1])
  // 이 맥에만 둔다. 끝을 확인할 때 이 훅, 지켜보는 프로세스, 다음에 차례를 보는 대화가 함께 쓴다.
  const job = {
    key, id: info.id, worker: info.worker, owner: settings.session, thread: t3Thread(env), channel, root: info.root,
    session: info.session, transcript: info.transcript, background, explicitBackground, ...(waits.length && { waits }),
    ...(channel === 'antigravity' && command && { commandHash: digest([command]) }),
    at, ttl: Math.max(...intents.map(ttlFor)), intents, works: parsed.works,
  }
  saveCommandMemo(settings.dir, 'job:' + key, job, JOB_LIFE)
  // 하위 작업자가 쥔 차례와 끝낸 일을 맡긴 대화의 이름으로 부르게 한다. 끝난 일은 하루 동안 읽힌다.
  if (settings.session.startsWith('work:')) saveCommandMemo(settings.dir, 'talk:' + settings.session, teamSessionForThread(job.thread), 86_400_000)
  const { sendCommand, settleHolder, watchCommand } = await import('./team-command-observer.mjs')
  const replies = await Promise.all(intents.filter(intent => intent.resource).map(async intent => {
    const { resource, shellBackground: _, ...details } = intent
    const begin = () => sendCommand(settings, { action: 'begin_command', commandId: jobId(key, resource), resource, ...details, ttlSeconds: ttlFor(intent) })
    const reply = await begin()
    return { resource, reply: reply.code === 'busy' && await settleHolder(env, settings, reply.lease) ? await begin() : reply }
  }))
  // Claude는 앞에서 돌린 명령의 끝을 훅으로 알려 준다. 나머지는 기록을 지켜봐야 끝난 것을 알고, 쥔 차례는 Claude에서도
  // 훅이 오지 않을 때(중간에 꺼짐)를 대비해 지켜본다. 남이 쥔 동안 돌린 명령도 한 일은 알려야 한다.
  const held = replies.some(({ reply }) => reply.managed && (reply.ok || reply.code === 'unread'))
  if (held || channel !== 'claude' || background || intents.some(intent => intent.shellBackground)) watchCommand(env, settings, job)
  return replies.map(({ resource, reply }) => {
    if (reply.code === 'busy' && reply.lease) return busyLine(env, settings, resource, reply, { waits: parsed.waited.has(resource), channel })
    if (!reply.ok && reply.code !== 'unread') return resource + ' 차례를 확인하지 못했습니다. wiki_team의 check에서 현재 차례를 볼 수 있습니다.'
    return [reply.managed && resource + ' 차례를 잡았습니다. 명령이 끝나면 저절로 돌려줍니다(늦어도 ' + clock(localTime(reply.until, reply)) + ').',
      reply.code === 'unread' && '이 작업에 관해 읽지 않은 글이 있습니다. wiki_team의 read로 볼 수 있습니다.'].filter(Boolean).join(' ')
  }).filter(Boolean).join(' ')
}
