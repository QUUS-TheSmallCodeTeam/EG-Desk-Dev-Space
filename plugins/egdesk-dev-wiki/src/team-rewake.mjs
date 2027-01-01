import { setTimeout as delay } from 'node:timers/promises'
import { teamHooksOn, teamSettings } from './team-connection.mjs'
import { hookConversation, stillWorking } from './team-conversation.mjs'
import { talkNames } from './team-direct-input.mjs'
import { mailRequest } from './team-news.mjs'
import { waitTeamChange } from './team-signal.mjs'
import { lockTeamWake, mailboxNotice, noticeSource } from './team-wake.mjs'

const events = ['SessionStart', 'UserPromptSubmit', 'Stop']

export async function claudeTeamWake(event, raw, env, owner) {
  if (!events.includes(event) || owner <= 1 || env.EGDESK_DEV_WIKI_TEAM_WAKE === 'off' ||
      env.EGDESK_DEV_WIKI_HOOKS === 'off' || !teamHooksOn(env)) return ''
  const payload = JSON.parse(raw)
  if (payload?.hook_event_name !== event || !payload.session_id || payload.agent_id) return ''
  // A run started by a command inside this conversation must not take the mail its parent is waiting for.
  const who = hookConversation(env, payload.session_id)
  const settings = who.own ? teamSettings(who.env) : null
  if (!settings) return ''
  const unlock = lockTeamWake(settings, 'claude')
  if (!unlock) return ''

  const lifetime = new AbortController()
  const checkOwner = () => {
    if (process.ppid !== owner) lifetime.abort()
  }
  const heartbeat = setInterval(checkOwner, 10000)
  heartbeat.unref()
  try {
    // The mailbox path can stay resident without loading the wiki index or its editor.
    const team = request => mailRequest(settings, { ...request, watch: true }, { signal: lifetime.signal })
    let version = null
    checkOwner()
    while (!lifetime.signal.aborted) {
      const wake = await team({ action: 'wake_peek' })
      if (!wake.ok || !wake.watching) break
      if (wake.pending && stillWorking(env, wake)) {
        await delay(1500, undefined, { signal: lifetime.signal })
        continue
      }
      if (wake.pending) {
        const message = noticeSource + '\n' + mailboxNotice(wake.pending, talkNames(env, settings.device))
        checkOwner()
        if (lifetime.signal.aborted) break
        let finish
        while (!(finish = lockTeamWake(settings))) {
          // A T3 handoff started before this hook became the preferred sender.
          await delay(250, undefined, { signal: lifetime.signal })
        }
        try {
          const accepted = await team({ action: 'wake_accept', id: wake.pending.id })
          if (!accepted.ok) break
          if (accepted.recorded) {
            checkOwner()
            return lifetime.signal.aborted ? '' : message
          }
        } finally { finish() }
        continue // The human prompt or an acknowledgement may have arrived first.
      }
      const nextAt = Math.min(wake.until ?? Infinity, wake.nextAt ?? Infinity)
      const timer = Number.isFinite(nextAt) ? AbortSignal.timeout(Math.max(1, nextAt - wake.at)) : null
      const signal = timer ? AbortSignal.any([timer, lifetime.signal]) : lifetime.signal
      try {
        let next
        do { next = await waitTeamChange(settings, version, signal, null) } while (next === version)
        version = next
      } catch (error) {
        if (!signal.aborted) throw error
      }
    }
    return ''
  } finally {
    clearInterval(heartbeat)
    unlock()
  }
}
