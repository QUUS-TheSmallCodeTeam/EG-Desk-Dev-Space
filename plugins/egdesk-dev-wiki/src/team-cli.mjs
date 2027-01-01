import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { settleHolder, takeTurn, waitingCommand } from './team-command-observer.mjs'
import { openJobs } from './team-command-state.mjs'
import { saveTeamConnection, t3Thread, teamDirectory, teamPort, teamSettings } from './team-connection.mjs'
import { wakeSharing } from './team-share.mjs'
import { teamRequest } from './team-service.mjs'
import { importTeamDevice } from './team-transport.mjs'
import { waitForTurn, watchTeam } from './team-watch.mjs'

async function child(name, args) {
  const command = spawn(name, args, { stdio: ['inherit', 'ignore', 'inherit'] })
  const [code] = await once(command, 'exit')
  if (code !== 0) throw new Error('SSH 연결이나 기기 파일 전송을 확인해 주세요')
}

async function join(env, url, source) {
  if (!teamPort(url) || !source) throw new Error('team join <루프백 주소> <기기 파일>을 사용하세요')
  const dir = teamDirectory(env)
  const connection = { url, ...importTeamDevice(dir, path.resolve(source)) }
  const result = await teamRequest({ ...connection, session: 'setup' }, { action: 'shared_news' })
  if (!result.ok) throw new Error('공동 판 연결을 확인하지 못했어요. 서버와 포트 전달, 기기 파일을 확인해 주세요')
  saveTeamConnection(dir, connection)
  wakeSharing(env, process.cwd())
  return { ok: true, device: connection.device, message: '이제 사람의 말로 정한 결정과 규칙이 두 컴퓨터 사이에 저절로 오가요. 이 컴퓨터의 것을 올리지 않으려면 team share off를 쓰세요' }
}

async function joinSSH(env, target, source, selectedPort) {
  const port = Number(selectedPort ?? 48120)
  const url = 'http://127.0.0.1:' + port
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,253}$/.test(target ?? '') || !path.isAbsolute(source ?? '') ||
      /[\p{Cc}'"`$\\]/u.test(source) || !teamPort(url)) {
    throw new Error('team join --ssh <SSH 대상> <서버의 기기 파일 절대 경로> [포트]를 사용하세요')
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'egwiki-join-'))
  const file = path.join(temp, 'device.key')
  try {
    await child('scp', ['--', target + ':' + source, file])
    fs.chmodSync(file, 0o600)
    await child('ssh', ['-fNT', '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:127.0.0.1:${port}`, '--', target])
    return await join(env, url, file)
  } finally { fs.rmSync(temp, { force: true, recursive: true }) }
}

function untilInterrupted() {
  const controller = new AbortController()
  const stop = () => controller.abort()
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  for (const signal of signals) process.once(signal, stop)
  return { signal: controller.signal, close: () => { for (const signal of signals) process.removeListener(signal, stop) } }
}

export async function runTeamCLI(args, env, print) {
  const [action, first, second, third, fourth] = args
  if (action === 'join') {
    const result = first === '--ssh' && args.length <= 5
      ? await joinSSH(env, second, third, fourth)
      : args.length === 3 ? await join(env, first, second) : null
    if (result) return print(JSON.stringify(result))
  }
  if (action === 'watch' && args.length <= 2) {
    const context = first ? { ...env, T3CODE_THREAD_ID: first } : env
    if (!teamSettings(context) || !context.T3CODE_THREAD_ID) throw new Error('team watch <T3 대화 ID>를 사용하세요')
    const cancellation = untilInterrupted()
    print('이 T3 대화에 공동 판과 위키 소식을 전합니다. Ctrl+C를 누르면 대기를 끝냅니다.')
    try { await watchTeam(context, cancellation.signal) }
    finally { cancellation.close() }
    return
  }
  if (action === 'wait' && args.length === 2 && ['main', 'db'].includes(first)) {
    const cancellation = untilInterrupted()
    try {
      const settings = teamSettings(env)
      if (!settings) throw new Error('T3 Code 대화와 공동 판 연결을 확인해 주세요')
      const own = await waitingCommand(env, settings, first)
      const talk = t3Thread(env) ?? settings.session
      const ours = lease => lease.device === settings.device && (own ? lease.session === own.owner : openJobs(settings.dir).some(job =>
        job.owner === lease.session && (job.thread ?? job.owner) === talk && job.waits?.includes(first)))
      const result = await waitForTurn(settings, first, { ...cancellation, ours, relieve: lease => settleHolder(env, settings, lease),
        ...(own && { take: () => takeTurn(env, settings, own, first).catch(() => true) }) })
      print(JSON.stringify(result))
      if (!result.ok) process.exitCode = 1
    } finally { cancellation.close() }
    return
  }
  throw new Error('team provision, serve, join, call, watch, wait, share 중 하나를 사용하세요')
}
