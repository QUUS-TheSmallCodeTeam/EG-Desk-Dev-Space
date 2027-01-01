// A preparation is local to one opted-in conversation and pinned checkout.
// This is not a receipt. Only the host can supply the matching message.
import { createHash } from 'node:crypto'

export function promptDigest(scope, sessionId, kind, value) {
  return createHash('sha256').update(JSON.stringify([scope, sessionId, kind, value])).digest('hex')
}

// These comparisons stay inside one consenting session and checkout. The
// page key alone cannot establish that two versions carried the same text.
// Keep the reported source state separate from the edition it qualifies.
function traceEditions(scope, sessionId, included, pages) {
  if (!Number.isSafeInteger(included) || included < 1 || included > 32 ||
      !Array.isArray(pages) || pages.length !== included) return
  const seen = new Set()
  const editions = []
  for (const page of pages) {
    if (!page || page.provenance?.directive || typeof page.id !== 'string' || !page.id.trim() ||
        seen.has(page.id) || !Number.isSafeInteger(page.rev) || page.rev < 1 ||
        typeof page.title !== 'string' || typeof page.body !== 'string' ||
        typeof page.stale !== 'boolean') return
    seen.add(page.id)
    const pageHash = promptDigest(scope, sessionId, 'page', page.id)
    const editionHash = promptDigest(scope, sessionId, 'edition', [page.id, page.rev, page.title, page.body])
    editions.push({ pageHash, rev: page.rev, editionHash, stale: page.stale })
  }
  return editions
}

// Take a copy at selection time. Late callbacks (for example a timeout)
// cannot change what the hook observed before composing its response.
export function tracePreparation({ scope, sessionId, serial, turnId, prompt, stages, route, selected, cursor }) {
  if (!scope || !Number.isSafeInteger(serial) || serial < 1 || turnId === undefined) return null
  const promptHash = promptDigest(scope, sessionId, 'prompt', prompt)
  const observed = { serial, turnId, promptHash, route, ...stages, selected,
    ...(cursor === undefined ? {} : { cursor }) }
  return (store, text, included, rendered) => {
    const textHash = text ? promptDigest(scope, sessionId, 'context', text) : null
    const editions = textHash && turnId != null && typeof text === 'string' && rendered?.text &&
      text.endsWith(rendered.text) && traceEditions(scope, sessionId, included, rendered.included)
    store.recordPromptTrace(sessionId, scope, { ...observed, textHash, included, ...(editions ? { editions } : {}) })
  }
}

// PreInvocation can append queued file pages and then a notice after the
// question. Keep the two formatter results in output order. Never count an
// unnumbered directive, an omitted candidate or a previous delivery.
export function antigravityPreparation({ scope, sessionId, serial, turnId, prompt, stages, route, cursor }) {
  if (!scope || !Number.isSafeInteger(serial) || serial < 1 || turnId === undefined) return null
  const selected = new Set(), blocks = []
  // A local request number distinguishes preparations when the host omits
  // the turn ID. It is never evidence of a corresponding transcript step.
  const observed = { serial, turnId: turnId ?? 'local:' + serial, route, ...stages,
    promptHash: promptDigest(scope, sessionId, 'prompt', prompt), ...(cursor === undefined ? {} : { cursor }) }
  return {
    selected, blocks,
    record(store, text) {
      const pages = []
      let offset = 0
      for (const block of blocks) {
        const start = text.indexOf(block.text, offset)
        if (!block.text || start < 0) return
        offset = start + block.text.length
        pages.push(...block.included)
      }
      const textHash = text ? promptDigest(scope, sessionId, 'context', text) : null
      const editions = traceEditions(scope, sessionId, pages.length, pages)
      store.recordPromptTrace(sessionId, scope, { ...observed, textHash, selected: selected.size,
        included: pages.length, ...(editions ? { editions } : {}) }, 'antigravity')
    },
  }
}
