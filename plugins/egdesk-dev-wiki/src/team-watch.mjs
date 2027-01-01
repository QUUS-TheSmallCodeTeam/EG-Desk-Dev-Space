import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { linkedTeam, privateTeamDirectory, readPrivateTeamFile, teamSettings, t3Thread } from './team-connection.mjs'
import { stillWorking } from './team-conversation.mjs'
import { talkNames } from './team-direct-input.mjs'
import { teamRequest } from './team-service.mjs'
import { waitTeamChange } from './team-signal.mjs'
import { createT3Delivery } from './team-t3.mjs'
import { lockTeamWake, mailboxNotice, noticeSource } from './team-wake.mjs'
import { localWikiNews, noticePageId, watchLocalWiki } from './team-wiki-news.mjs'

const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const newsLabel = { pending: '대기 정정', applied: '정정 반영', updated: '쪽 수정', created: '새 결정',
  withdrawn: '결정 철회', saved: '새 쪽' }
const fromOthers = status => ['shared', 'closed'].includes(status)

function loadProgress(settings) {
  const dir = privateTeamDirectory(settings.dir, true)
  const file = path.join(dir, 'watch-' + hash([settings.url, settings.device, settings.session]).slice(0, 32) + '.json')
  try { return { file, state: JSON.parse(readPrivateTeamFile(file, 16384).toString()) } }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    return { file, state: { ready: {} } }
  }
}

function saveProgress(file, state) {
  const scratch = file + '.' + randomUUID()
  try {
    fs.writeFileSync(scratch, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    fs.renameSync(scratch, file)
  } finally { fs.rmSync(scratch, { force: true }) }
}

const LOOK_MS = 5000
const AGAIN_MS = 1000
const PASSING = ['TEAM_OFFLINE', 'TEAM_TIMEOUT', 'TEAM_FAILED'] // 서버가 다시 켜지거나 판이 잠깐 잠긴 때

/**
 * 차례가 빌 때까지 기다린다. 막혔을 때 적힌 줄이 아니라 차례를 직접 본다. 엔진 안의 하위 작업자가 막힌 줄은 그 작업자
 * 이름으로 적혀, 어느 작업자의 셸인지 모르는 이 명령에는 보이지 않는다.
 * relieve에는 쥔 쪽의 차례를 준다. 끝났다는 신호 없이 멈춘 쪽도 있어 기다리는 동안 가끔 확인한다.
 * ours는 이 기다림이 든 명령의 몫으로 이미 잡은 차례인지 가린다. 그것이 비기를 기다리면 뒤의 할 일이 시작되지 않는다.
 * take는 빈 차례를 그 명령의 몫으로 잡는다. 남이 먼저 잡아 false이면 이어 기다린다.
 * 잠깐 끊긴 것으로 끝내면 뒤에 이은 할 일이 시작되지 않는다. 이어 기다리되 lostMs 동안 돌아오지 않으면 그대로 알린다.
 */
export async function waitForTurn(settings, resource, { signal, timeoutMs = 3 * 3600000, lostMs = 120_000, relieve, ours, take = () => true } = {}) {
  const end = performance.now() + timeoutMs
  let version = null
  let seen = performance.now()
  for (;;) {
    const current = await teamRequest(settings, { action: 'view' }, 650)
    if (!current.ok) {
      if (!PASSING.includes(current.code) || performance.now() >= Math.min(end, seen + lostMs)) return current
      await delay(AGAIN_MS, undefined, { signal })
      continue
    }
    seen = performance.now()
    const lease = current.leases.find(row => row.resource === resource)
    if (lease ? ours?.(lease) : await take()) return { ok: true, resource, ready: true }
    const remaining = end - performance.now()
    if (remaining <= 0) return { ok: false, code: 'TEAM_WAIT_TIMEOUT', message: '차례가 빌 때까지 기다린 시간이 지났어요.' }
    if (lease) await relieve?.(lease)
    // 시간이 지나 풀리는 차례는 신호를 보내지 않으므로 신호가 없어도 가끔 다시 본다.
    const timeout = AbortSignal.timeout(Math.ceil(Math.min(remaining, LOOK_MS)))
    const pending = signal ? AbortSignal.any([signal, timeout]) : timeout
    try { version = await waitTeamChange(settings, version, pending) }
    catch { if (!timeout.aborted || signal?.aborted) await delay(AGAIN_MS, undefined, { signal }) }
  }
}

/** 공동 판의 이 순번까지 이 위키에 들인다. 들이지 못했으면 거짓이다. */
async function takeShared(env, head) {
  const [{ openDevWikiStore }, { caughtUp, receiveShared }] = await Promise.all([import('./store.mjs'), import('./team-share.mjs')])
  const store = openDevWikiStore({ env })
  try {
    await receiveShared(store, env, 5000)
    return caughtUp(store, env, head)
  } finally { store.close() }
}

// The watch process is opt-in and may run outside the provider's lifetime.
// All three providers receive the same T3 message with the same provenance.
export async function watchTeam(env, signal, {
  deliver = createT3Delivery(env, { signal }), retryMs = 1000,
} = {}) {
  const settings = teamSettings(env)
  const thread = t3Thread(env)
  if (!settings || !thread || env.EGDESK_DEV_WIKI_READONLY === 'on') throw new Error('T3 Code 대화와 공동 판 연결을 확인해 주세요')
  const { file, state } = loadProgress(settings)
  let watching // 이 대화로 보내는 쪽이 곧 깨어날지 안다. 이미 다른 watch가 돌거나 쥐지 못해도 그대로 돈다.
  try { watching = lockTeamWake(settings, 'watch') } catch { /* 보내는 쪽에 깨우는 길이 한 번 더 붙을 뿐이다. */ }
  const team = request => teamRequest(settings, request, 650)
  let version = null
  let localChanged = true
  let resumeAt = null
  let wait
  let retry = retryMs
  const stopWiki = watchLocalWiki(env, () => {
    localChanged = true
    wait?.abort()
  })

  async function notify(kind, key, text) {
    const clientRequestId = 'egdesk-wiki-' + hash([thread, settings.device, settings.session, kind, key]).slice(0, 32)
    const result = await deliver(thread, clientRequestId, noticeSource + '\n' + text)
    if (result !== 'accepted') throw new Error(result)
  }

  async function notifyMailbox(pending) {
    while (!signal.aborted) {
      try {
        await notify('message', [pending.id, pending.sentAt], mailboxNotice(pending, talkNames(env, settings.device)))
        return
      } catch (error) {
        if (error.message !== 'retry') throw error
        // Retry an uncertain handoff with the same T3 request ID before releasing
        // the mailbox to Claude. Otherwise both transports could wake this message.
        await delay(retry, undefined, { signal })
        retry = Math.min(60000, retry * 2)
        const current = await team({ action: 'wake_peek' })
        if (current.ok && current.pending?.id !== pending.id) return
      }
    }
    signal.throwIfAborted()
  }

  async function checkTeam() {
    const [wake, shared, status] = await Promise.all([
      team({ action: 'wake_peek' }),
      team({ action: 'shared_news', ...(state.shared === undefined ? {} : { after: state.shared }) }),
      team({ action: 'wait_status' }),
    ])
    if (!wake.ok || !shared.ok || !status.ok) throw new Error('retry')
    resumeAt = wake.nextAt === undefined ? null : performance.now() + wake.nextAt - wake.at
    if (wake.pending && stillWorking(env, wake)) resumeAt = performance.now() + 1500
    else if (wake.pending) {
      const claude = lockTeamWake(settings, 'claude')
      claude?.()
      const unlock = claude && lockTeamWake(settings)
      if (!unlock) resumeAt = performance.now() + retryMs
      else try {
        const current = await team({ action: 'wake_peek' })
        if (!current.ok) throw new Error('retry')
        if (current.pending) {
          const { id } = current.pending
          await notifyMailbox(current.pending)
          while (!(await team({ action: 'wake_accept', id })).ok) {
            await delay(retry, undefined, { signal })
            retry = Math.min(60000, retry * 2)
          }
        }
        resumeAt = performance.now()
      } finally { unlock() }
    }
    if (state.shared === undefined || state.shared > shared.head) state.shared = shared.head
    // 다른 컴퓨터와 이어져 있으면 이 위키에 들인다. 들어온 글은 아래 checkLocal이 이 위키의 소식으로 한 번에 알린다.
    let behind = false
    if (linkedTeam(env)) {
      if (state.shared < shared.head) {
        behind = !await takeShared(env, shared.head)
        localChanged = true // 맥이 파일이 바뀐 소식을 빠뜨려도 들어온 글을 바로 본다.
      }
      if (!behind) state.shared = shared.head
    } else for (const page of shared.changes) {
      if (noticePageId(page.id)) {
        await notify('shared', [page.id, page.rev], `공유 위키 ${page.withdrawn ? '공유 철회' : '새 판'} · ${page.id} ${page.rev}판. wiki_team의 history로 확인하세요.`)
      }
      state.shared = page.seq
      saveProgress(file, state)
    }
    if (state.shared < shared.head && !behind) resumeAt = performance.now()
    for (const { resource, ready, until, expires } of status.rows) {
      if (ready && state.ready[resource] !== ready) {
        await notify('ready', [resource, ready], `${resource} 차례가 비었습니다. 미룬 명령을 돌리면 차례가 다시 잡힙니다.`)
        state.ready[resource] = ready
        saveProgress(file, state)
      }
      if (!ready && until) resumeAt = Math.min(resumeAt ?? Infinity, performance.now() + Math.min(until, expires) - status.at)
    }
    saveProgress(file, state)
    // 들이지 못한 소식을 본 것으로 적으면 쉬는 대화는 끝내 모른다.
    if (behind) throw new Error('retry')
  }

  async function checkLocal() {
    localChanged = false
    const news = localWikiNews(env, state.local)
    if (!news) return
    if (state.local === undefined || state.local > news.head) state.local = news.head
    // 처음 이으면 다른 컴퓨터의 결정이 한꺼번에 들어온다. 이어서 들어온 것은 글마다 깨우지 않고 한 번에 알린다.
    const arrived = news.changes.filter(row => fromOthers(row.status) && noticePageId(row.id))
    if (arrived.length) {
      const [came, closed] = ['shared', 'closed'].map(status => [...new Set(arrived.filter(row => row.status === status).map(row => row.id))])
      const list = ids => ids.slice(0, 5).join(', ') + (ids.length > 5 ? ` 밖에 ${ids.length - 5}개` : '')
      await notify('elsewhere', arrived.map(row => row.event), `다른 컴퓨터에서 정한 것이 이 위키에 들어왔습니다. ${[came.length && `새 판 · ${list(came)}`, closed.length && `닫힘 · ${list(closed)}`].filter(Boolean).join('. ')}. wiki_get으로 확인하세요.`)
    }
    for (const row of news.changes) {
      if (Object.hasOwn(newsLabel, row.status) && noticePageId(row.id) && Number.isSafeInteger(row.rev)) {
        await notify('wiki', [row.event, row.rev], `개발 위키 ${newsLabel[row.status]} · ${row.id} ${row.rev}판. wiki_get으로 확인하세요.`)
      }
      state.local = row.seq
      saveProgress(file, state)
    }
    localChanged ||= state.local < news.head
    saveProgress(file, state)
  }

  try {
    let check = true
    while (!signal.aborted) {
      try {
        if (localChanged) await checkLocal()
        if (check) await checkTeam()
        if (localChanged) { check = false; continue }
        // Set the timer alongside the subscription. A lease or quiet period
        // may end even when nobody writes to the coordination database.
        wait = new AbortController()
        const timer = resumeAt === null ? null : AbortSignal.timeout(Math.max(1, Math.ceil(resumeAt - performance.now())))
        const combined = AbortSignal.any([signal, wait.signal, ...(timer ? [timer] : [])])
        try {
          const next = await waitTeamChange(settings, version, combined)
          check = next !== version
          version = next
        } catch (error) {
          if (!combined.aborted) throw error
          check = timer?.aborted === true
        } finally { wait = null }
        retry = retryMs
      } catch (error) {
        if (signal.aborted || error.message === 'closed') break
        if (error.message === 'runtime_mode_escalation_denied') {
          throw new Error('T3 Code가 이 대화의 실행 권한 때문에 team watch의 자동 전송을 거절했어요. Claude에서는 개발 위키의 깨우기 훅을 사용하고, 그 밖의 대화에서는 다음 입력 때 wiki_team으로 확인하세요.')
        }
        await delay(retry, undefined, { signal }).catch(() => {})
        retry = Math.min(60000, retry * 2)
        check = true
        localChanged = true
      }
    }
  } finally {
    stopWiki()
    watching?.()
  }
}
