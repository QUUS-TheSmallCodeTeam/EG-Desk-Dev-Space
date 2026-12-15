// Round g (L59): the act journal. In memory only, bounded; written by the Browser tool service when EGDESK_BROWSER_PROCEDURES is on.
// Key: (clientThreadId, cardId). Each entry carries its runId, so a draft takes the most recent run on that card in that thread.
export const JOURNAL_LIMITS = Object.freeze({ entries: 200, keys: 50 })
const keyOf = (clientThreadId, cardId) => JSON.stringify([clientThreadId, cardId])

export function createActJournal(options) {
  const { maxEntries = JOURNAL_LIMITS.entries, maxKeys = JOURNAL_LIMITS.keys } = options && typeof options === 'object' ? options : {}
  const entriesCap = Number.isSafeInteger(maxEntries) && maxEntries >= 1 ? maxEntries : JOURNAL_LIMITS.entries
  const keysCap = Number.isSafeInteger(maxKeys) && maxKeys >= 1 ? maxKeys : JOURNAL_LIMITS.keys
  const keys = new Map() // most recently written last
  return {
    record(clientThreadId, cardId, entry) {
      if (typeof clientThreadId !== 'string' || !clientThreadId || typeof cardId !== 'string' || !cardId || !entry || typeof entry !== 'object' || Array.isArray(entry)) return
      let snapshot
      try { snapshot = structuredClone(entry) } catch { return }
      const key = keyOf(clientThreadId, cardId)
      const list = keys.get(key) ?? []
      keys.delete(key)
      list.push(snapshot)
      if (list.length > entriesCap) list.splice(0, list.length - entriesCap)
      keys.set(key, list)
      while (keys.size > keysCap) keys.delete(keys.keys().next().value)
    },
    /** The acts of the most recent run (by runId) on this card in this thread, oldest first; [] when none. */
    lastRun(clientThreadId, cardId) {
      if (typeof clientThreadId !== 'string' || !clientThreadId || typeof cardId !== 'string' || !cardId) return []
      const list = keys.get(keyOf(clientThreadId, cardId)) ?? []
      if (!list.length) return []
      const runId = list[list.length - 1].runId
      return list.filter(entry => entry.runId === runId).map(entry => structuredClone(entry))
    },
    forgetThread(clientThreadId) {
      if (typeof clientThreadId !== 'string' || !clientThreadId) return 0
      let removed = 0
      for (const key of [...keys.keys()]) {
        try {
          const [thread] = JSON.parse(key)
          if (thread === clientThreadId) {
            const list = keys.get(key)
            removed += Array.isArray(list) ? list.length : 1
            keys.delete(key)
          }
        } catch { /* ignore */ }
      }
      return removed
    },
    size: () => keys.size,
    clear: () => keys.clear(),
  }
}
