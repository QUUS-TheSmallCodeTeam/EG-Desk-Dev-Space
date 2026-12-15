// Codex's last.totalTokens is the current context, not the thread's accumulated billing.
// Leave at least 30% of the reported window for a large turn and tool outputs. The
// 120k cap also gives small/unknown-window clients a useful default below the native guard.
export const HOST_COMPACT_TOKENS = 120_000
export const NATIVE_COMPACT_TOKENS = 1_000_000
export const COMPACT_WAIT_MS = 90_000
export const COMPACT_MEMORY_KEY = 'egdesk_compacted_ontology'

// Read the *committed* patch (including a snapshot transition), never a proposed op,
// a change/audit id or an entire memory body. Edge endpoints name touched concepts too.
export function committedLabels(graph, changeId, cid, profile) {
  const log = Array.isArray(graph?.membrainLog) ? graph.membrainLog : []
  const entry = log.findLast(e => e?.changeId === changeId)
  if (!entry || entry.revertedAt || entry.provenance?.conversationId !== cid || (entry.provenance.agentProfileId ?? null) !== profile) return []
  const ids = new Set(), labels = new Map()
  const snapshots = Array.isArray(graph?.snapshots) ? graph.snapshots : []
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : []
  const rows = [...(Array.isArray(entry.added) ? entry.added : []), ...(Array.isArray(entry.changes) ? entry.changes : [])]
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    if (row.collection === 'nodes') ids.add(row.key)
    if (row.collection === 'snapshots') {
      const s = snapshots.find(s => s?.snapshotId === row.key)
      if (s) { ids.add(s.id); ids.add(s.subjectId); labels.set(s.snapshotId, s.label || s.timeSlice) }
    }
    if (row.collection === 'edges') { ids.add(row.record?.source); ids.add(row.record?.target) }
  }
  for (const n of nodes) if (n && ids.has(n.id) && (!n.scope?.agentProfileId || n.scope.agentProfileId === profile)) labels.set(n.id, n.label || n.type)
  return [...labels].map(([id, label]) => ({ id, label: String(label ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) }))
}

export function createHostCompaction(options = {}) {
  const { atTokens, waitMs = COMPACT_WAIT_MS, log = code => console.warn('[egdesk-compact]', code), setTimer = setTimeout, clearTimer = clearTimeout } = options && typeof options === 'object' ? options : {}
  const effectiveWaitMs = Number.isFinite(waitMs) && waitMs > 0 ? Math.min(Math.floor(waitMs), 2_147_483_647) : COMPACT_WAIT_MS
  // A supplied decimal integer replaces the whole host rule, not just its 120k ceiling.
  const parsed = typeof atTokens === 'string' && /^\d+$/.test(atTokens) ? Number(atTokens) : NaN
  const override = Number.isSafeInteger(parsed) && parsed > 0 && parsed <= NATIVE_COMPACT_TOKENS ? parsed : null
  log('threshold_tokens=' + (override ?? ('min(' + HOST_COMPACT_TOKENS + ',70%_of_reported_window)')))
  const due = new Set(), active = new Map(), late = new Map(), restore = new Map(), touched = new Map(), inflight = new Map()
  function observe(message) {
    if (!message || typeof message !== 'object') return false
    const { method, params: p } = message, cid = p?.threadId
    if (!cid) return false
    const job = active.get(cid) || late.get(cid), tid = p.turnId || p.turn?.id
    // Only an idle thread can start a manual compaction. After timeout never claim
    // an unknown new turn/started: that notification might be the person's own turn.
    if (job && tid && !job.turn && ((method === 'turn/started' && active.has(cid)) || p.item?.type === 'contextCompaction')) job.turn = tid
    if (job && tid && tid === job.turn) {
      if (p.item?.type === 'contextCompaction' && method === 'item/started') job.item = p.item.id
      if (p.item?.type === 'contextCompaction' && method === 'item/completed' && (!job.item || job.item === p.item.id)) job.itemDone = true
      if (method === 'turn/completed') {
        job.turnDone = p.turn?.status === 'completed'
        if (!job.turnDone) { late.delete(cid); job.finish('failed') }
      }
      if (job.turnDone && job.itemDone) { restore.set(cid, job); late.delete(cid); job.finish('done') }
      return true // a maintenance turn must never be adopted as a public run
    }
    if (method === 'item/completed' && p.item?.type === 'contextCompaction') due.delete(cid) // native fallback already compacted
    if (method === 'thread/tokenUsage/updated') {
      // A subsequent real model step proves the thread is usable again. Retire an orphaned timeout.
      if (late.has(cid) && tid !== late.get(cid).turn) late.delete(cid)
      const u = p.tokenUsage, limit = u?.modelContextWindow
      const threshold = override ?? Math.min(HOST_COMPACT_TOKENS, Number.isSafeInteger(limit) && limit > 0 ? Math.max(1, Math.floor(limit * .7)) : HOST_COMPACT_TOKENS)
      if (Number.isSafeInteger(u?.last?.totalTokens) && u.last.totalTokens >= threshold) due.add(cid)
    }
    return false
  }
  async function prepare(cid, callbacks = {}) {
    const { before, start, check } = callbacks && typeof callbacks === 'object' ? callbacks : {}
    if (inflight.has(cid)) {
      try { await inflight.get(cid).promise } catch {}
      check?.()
      return
    }
    const slot = { cancelled: false, promise: null }
    const run = (async () => {
      due.delete(cid)
      await before?.(cid) // DREAM owns this 90s deadline and logs dream_timeout on expiry.
      if (slot.cancelled) return
      check?.()
      if (slot.cancelled) return
      let finish, timer
      const result = new Promise(resolve => { finish = resolve }), job = { finish }
      active.set(cid, job)
      try {
        timer = setTimer(() => finish('timeout'), effectiveWaitMs)
        // Register synchronously before the RPC; completion can precede its acknowledgement.
        Promise.resolve().then(() => start()).catch(() => finish('failed'))
        const why = await result
        if (why !== 'done') {
          log('compaction_' + why)
          if (why === 'timeout' && !slot.cancelled) late.set(cid, job)
        }
      } finally {
        clearTimer(timer)
        if (active.get(cid) === job) active.delete(cid)
      }
      if (!slot.cancelled) check?.()
    })()
    slot.promise = run
    inflight.set(cid, slot)
    try { await run } finally { if (inflight.get(cid) === slot) inflight.delete(cid) }
  }
  return {
    observe, due: cid => due.has(cid) && !active.has(cid) && !late.has(cid) && !inflight.has(cid), prepare,
    record(cid, profile, rows) {
      if (!Array.isArray(rows) || !rows.length) return
      let room = touched.get(cid); if (!room) touched.set(cid, room = new Map())
      let labels = room.get(profile); if (!labels) room.set(profile, labels = new Map())
      for (const row of rows) if (row && typeof row === 'object') labels.set(row.id, row.label)
    },
    ticket: cid => restore.get(cid),
    context(cid, profile) {
      if (!restore.has(cid)) return null
      const rows = touched.get(cid)?.get(profile)
      if (!rows?.size) return null
      // A single large additionalContext entry can lose its middle in Codex. Keep complete JSON records together.
      const blocks = {}, maxBytes = 1900
      let parts = [], bytes = 2, index = 0
      const flush = () => {
        blocks[index ? COMPACT_MEMORY_KEY + '_' + (index + 1) : COMPACT_MEMORY_KEY] = { kind: 'untrusted', value: '[' + parts.join(',') + ']' }
        parts = []; bytes = 2; index++
      }
      for (const [id, label] of rows) {
        const part = JSON.stringify({ id, label }), size = Buffer.byteLength(part)
        if (parts.length && bytes + 1 + size > maxBytes) flush()
        bytes += size + (parts.length ? 1 : 0); parts.push(part)
      }
      flush(); return blocks
    },
    delivered(cid, ticket) { if (ticket && restore.get(cid) === ticket) restore.delete(cid) },
    forget(match) {
      if (typeof match !== 'function') return
      for (const [cid, slot] of [...inflight.entries()]) if (match(cid)) {
        slot.cancelled = true
        inflight.delete(cid)
      }
      for (const map of [due, restore, late, active, touched]) for (const cid of [...map.keys()]) if (match(cid)) {
        if (map === active) active.get(cid).finish('forgotten')
        map.delete(cid)
      }
    },
  }
}
