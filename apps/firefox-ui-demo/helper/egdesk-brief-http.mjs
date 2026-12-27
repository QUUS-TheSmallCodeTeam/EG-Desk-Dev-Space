// Loopback-only HTTP route handler for EG-Desk Visual Briefs.
// Mounted inside codex-bridge-server.mjs dispatchBridgeRoute (behind default-on
// EGDESK_VISUAL_BRIEF flag).
//
// Routes:
//   POST   /v1/brief/present       -> validate, store, broadcast SSE `brief.presented`
//   GET    /v1/brief/latest        -> latest presented Visual Brief (or null)
//   GET    /v1/brief/list          -> list summaries (?limit=20&full=1)
//   GET    /v1/brief/templates     -> schema metadata + 5 starter templates
//   GET    /v1/brief/:id           -> fetch one brief by id
//   DELETE /v1/brief/:id           -> dismiss/remove brief (CLI / MCP) + SSE `brief.dismissed`
//   POST   /v1/brief/:id/note      -> upsert user note, append or remove user memo card + SSE `brief.note.updated`
//   POST   /v1/brief/:id/dismiss   -> dismiss/remove brief (Firefox overlay; preserves pinned OPTIONS header!)

import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import {
  VISUAL_BRIEF_AGENTS,
  VISUAL_BRIEF_BLOCK_TYPES,
  VISUAL_BRIEF_DISPLAY_MODES,
  VISUAL_BRIEF_LAYOUTS,
  VISUAL_BRIEF_LIMITS,
  VISUAL_BRIEF_SCHEMA_VERSION,
  VISUAL_BRIEF_TEMPLATES,
  VISUAL_BRIEF_TONES,
  markdownToVisualBrief,
  sanitizeCanvasContext,
  summarizeBriefApprovals,
  summarizeBriefDecisions,
  summarizeBriefUserNotes,
} from './egdesk-brief-schema.mjs'

const ID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/

function hasForgedApprovalBlock(blocks) {
  if (!Array.isArray(blocks)) return false
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue
    if (block.type !== 'approval-receipt') continue
    if (block.status !== undefined && block.status !== 'pending') return true
    if (block.decidedAt !== undefined && block.decidedAt !== null) return true
  }
  return false
}

function hasSettledApprovalReceipts(brief) {
  if (!brief || !Array.isArray(brief.blocks)) return false
  return brief.blocks.some(b => b && b.type === 'approval-receipt' && (b.status === 'approved' || b.status === 'cancelled'))
}

export function createVisualBriefHttpHandler({
  store,
  enabled = () => true,
  port,
  send = sendJson,
  readBody = readJsonBody,
  broadcast = () => {},
  clientCount = () => 0,
  getCanvasContext = null,
} = {}) {
  if (!store || typeof store.present !== 'function') {
    throw new TypeError('createVisualBriefHttpHandler requires a visual brief store')
  }

  const reply = (res, status, data) => {
    if (res && (res.destroyed === true || res.writableEnded === true || res.headersSent === true)) return false
    return send(res, status, data)
  }

  const validErrorStatus = (value, fallback = 400) => (
    Number.isInteger(value) && value >= 400 && value <= 599 ? value : fallback
  )

  const methodNotAllowed = (res, message) => {
    reply(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: message })
    return true
  }

  const decodeBriefId = (res, rawSegment) => {
    let id = ''
    try { id = decodeURIComponent(rawSegment) } catch { id = '' }
    if (!ID_SEGMENT_RE.test(id)) {
      reply(res, 400, { ok: false, code: 'INVALID_BRIEF_ID', error: 'Invalid brief id' })
      return null
    }
    return id
  }

  const readJsonOrReply = async (req, res, maxBytes) => {
    try {
      return { ok: true, body: await readBody(req, { maxBytes }) }
    } catch (error) {
      reply(res, validErrorStatus(error?.httpStatus, 400), {
        ok: false,
        code: typeof error?.code === 'string' && error.code ? error.code : 'INVALID_BODY',
        error: publicText(extractErrorText(error), 2000) || 'Invalid JSON body',
      })
      return { ok: false, body: null }
    }
  }

  const safeBroadcast = event => {
    try { broadcast(event) } catch {}
  }

  const getDeliveredClientCount = () => {
    if (typeof clientCount !== 'function') return 0
    try {
      const count = clientCount()
      return typeof count === 'number' && Number.isFinite(count) && count >= 0 ? Math.floor(count) : 0
    } catch {
      return 0
    }
  }

  const dismissBriefById = (res, id) => {
    const existedBefore = typeof store.get === 'function' ? Boolean(store.get(id)) : false
    const deleted = store.dismiss(id)
    if (!deleted) {
      if (existedBefore && typeof store.get === 'function' && store.get(id)) {
        reply(res, 500, { ok: false, code: 'PERSIST_FAILED', error: 'Failed to persist brief store to disk' })
        return true
      }
      reply(res, 404, { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` })
      return true
    }
    safeBroadcast({ type: 'brief.dismissed', id })
    reply(res, 200, { ok: true, id, deleted: true })
    return true
  }

  const sanitizeNoteTargetForBroadcast = body => {
    const safeNodeId = typeof body?.nodeId === 'string' && ID_SEGMENT_RE.test(body.nodeId.trim())
      ? body.nodeId.trim()
      : null
    let safeBlockIndex = null
    if (Number.isSafeInteger(body?.blockIndex) && body.blockIndex >= 0 && body.blockIndex < VISUAL_BRIEF_LIMITS.maxBlocks) {
      safeBlockIndex = body.blockIndex
    } else if (typeof body?.blockIndex === 'string' && /^\d+$/.test(body.blockIndex.trim())) {
      const parsedIndex = Number(body.blockIndex.trim())
      if (Number.isSafeInteger(parsedIndex) && parsedIndex >= 0 && parsedIndex < VISUAL_BRIEF_LIMITS.maxBlocks) {
        safeBlockIndex = parsedIndex
      }
    }
    return { nodeId: safeNodeId, blockIndex: safeBlockIndex }
  }

  return async function handleVisualBriefHttp(req, res, url) {
    const pathname = url?.pathname || ''
    if (pathname !== '/v1/brief' && !pathname.startsWith('/v1/brief/')) return false

    try {
    if (typeof enabled === 'function' ? enabled() !== true : enabled !== true) {
      reply(res, 404, { ok: false, code: 'VISUAL_BRIEF_DISABLED', error: 'Visual Brief feature is disabled' })
      return true
    }

    if (!guardBridgeRequest(req, port)) {
      reply(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Loopback origin required' })
      return true
    }

    // POST /v1/brief/present
    if (pathname === '/v1/brief/present') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'Use POST /v1/brief/present')
      const parsed = await readJsonOrReply(req, res, VISUAL_BRIEF_LIMITS.maxBodyBytes)
      if (!parsed.ok) return true
      const body = parsed.body

      // Accept `{ brief: {...}, replaceActive? }`, a top-level brief object, OR `{ markdown, ... }` shorthand!
      let payload = body && typeof body.brief === 'object' && body.brief !== null && !Array.isArray(body.brief)
        ? body.brief
        : body
      const replaceActive = body?.replaceActive !== false

      if (payload && typeof payload.markdown === 'string' && payload.markdown.trim() && !Array.isArray(payload.blocks)) {
        const mdRes = markdownToVisualBrief(payload.markdown, {
          title: typeof payload.title === 'string' ? payload.title : '',
          subtitle: typeof payload.subtitle === 'string' ? payload.subtitle : '',
          layout: typeof payload.layout === 'string' ? payload.layout : 'story',
          displayMode: typeof payload.displayMode === 'string' ? payload.displayMode : 'auto',
          accent: typeof payload.accent === 'string' ? payload.accent : 'primary',
          source: payload.source || null,
          tags: Array.isArray(payload.tags) ? payload.tags : [],
          autoSteps: payload.autoSteps !== false,
        })
        if (!mdRes.ok) {
          reply(res, 400, {
            ok: false,
            code: 'INVALID_BRIEF',
            error: 'Visual Brief markdown conversion failed',
            errors: mdRes.errors,
          })
          return true
        }
        payload = typeof payload.id === 'string' && payload.id.trim()
          ? { ...mdRes.brief, id: payload.id.trim() }
          : mdRes.brief
      }

      if (hasForgedApprovalBlock(payload?.blocks)) {
        reply(res, 403, {
          ok: false,
          code: 'APPROVAL_STATUS_FORBIDDEN',
          error: 'approval-receipt blocks presented via /v1/brief/present must start as pending without decidedAt',
        })
        return true
      }
      const existingId = typeof payload?.id === 'string' && payload.id.trim() ? payload.id.trim() : null
      const existingBrief = existingId && typeof store.get === 'function' ? store.get(existingId) : null
      if (existingBrief && hasSettledApprovalReceipts(existingBrief)) {
        reply(res, 409, {
          ok: false,
          code: 'ALREADY_DECIDED',
          error: 'Cannot overwrite a Visual Brief containing user-settled approval receipts',
        })
        return true
      }

      const result = store.present(payload, { replaceActive })
      if (!result.ok) {
        const statusCode = result.code === 'PERSIST_FAILED' ? 500 : 400
        reply(res, statusCode, {
          ok: false,
          code: result.code || 'INVALID_BRIEF',
          error: publicText(String(result.error || ''), 2000) || 'Visual Brief validation failed',
          ...(result.errors ? { errors: result.errors } : {}),
        })
        return true
      }

      safeBroadcast({
        type: 'brief.presented',
        brief: result.brief,
        replaceActive: result.replaceActive,
        seq: result.seq,
      })

      reply(res, 201, {
        ok: true,
        brief: result.brief,
        warnings: result.warnings || [],
        seq: result.seq,
        deliveredClients: getDeliveredClientCount(),
      })
      return true
    }

    // GET /v1/brief/latest
    if (pathname === '/v1/brief/latest') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'Use GET /v1/brief/latest')
      const includeHistory = url?.searchParams?.get('includeHistory') === '1'
      const latest = store.latest()
      const decisionSummary = summarizeBriefDecisions(latest)
      const approvalSummary = summarizeBriefApprovals(latest)
      const notesSummary = latest ? summarizeBriefUserNotes(latest) : null
      const stats = store.stats()
      reply(res, 200, {
        ok: true,
        brief: latest,
        ...(decisionSummary ? { decisionSummary } : {}),
        ...(approvalSummary ? { approvalSummary } : {}),
        ...(notesSummary ? { userNotes: notesSummary.userNotes, userNotesCount: notesSummary.userNotesCount } : {}),
        count: stats.count,
        seq: stats.seq,
        ...(includeHistory ? { history: store.list({ limit: 20, full: false }) } : {}),
      })
      return true
    }

    // GET /v1/brief/list
    if (pathname === '/v1/brief/list') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'Use GET /v1/brief/list')
      const rawLimit = url?.searchParams?.get('limit') ?? null
      let limit = 20
      if (rawLimit !== null) {
        if (!/^[1-9]\d{0,2}$/.test(rawLimit)) {
          reply(res, 400, { ok: false, code: 'INVALID_QUERY', error: 'limit must be a positive integer' })
          return true
        }
        limit = Number(rawLimit)
      }
      const full = url?.searchParams?.get('full') === '1'
      const stats = store.stats()
      reply(res, 200, {
        ok: true,
        briefs: store.list({ limit, full }),
        count: stats.count,
        maxBriefs: stats.maxBriefs,
        seq: stats.seq,
      })
      return true
    }

    // GET /v1/brief/templates
    if (pathname === '/v1/brief/templates') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'Use GET /v1/brief/templates')
      reply(res, 200, {
        ok: true,
        schemaVersion: VISUAL_BRIEF_SCHEMA_VERSION,
        layouts: VISUAL_BRIEF_LAYOUTS,
        displayModes: VISUAL_BRIEF_DISPLAY_MODES,
        tones: VISUAL_BRIEF_TONES,
        agents: VISUAL_BRIEF_AGENTS,
        blockTypes: VISUAL_BRIEF_BLOCK_TYPES,
        limits: VISUAL_BRIEF_LIMITS,
        templates: VISUAL_BRIEF_TEMPLATES,
      })
      return true
    }

    // GET /v1/brief/context (sanitized open board + cards metadata for Antigravity & Claude Code)
    if (pathname === '/v1/brief/context') {
      if (req.method !== 'GET') return methodNotAllowed(res, 'Use GET /v1/brief/context')
      if (typeof getCanvasContext !== 'function') {
        reply(res, 200, sanitizeCanvasContext(null))
        return true
      }
      try {
        const raw = await getCanvasContext()
        reply(res, 200, sanitizeCanvasContext(raw))
      } catch {
        reply(res, 200, sanitizeCanvasContext(null))
      }
      return true
    }

    // POST /v1/brief/:id/update (live in-place brief update + broadcast SSE brief.updated)
    const updateMatch = /^\/v1\/brief\/([^/]+)\/update$/.exec(pathname)
    if (updateMatch) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'Use POST /v1/brief/:id/update')
      const id = decodeBriefId(res, updateMatch[1])
      if (!id) return true
      const parsed = await readJsonOrReply(req, res, VISUAL_BRIEF_LIMITS.maxBodyBytes)
      if (!parsed.ok) return true
      const body = parsed.body
      if (typeof store.updateBrief !== 'function') {
        reply(res, 501, { ok: false, code: 'BRIEF_UPDATE_UNSUPPORTED', error: 'Store does not support brief updates' })
        return true
      }
      const patch = body && typeof body.brief === 'object' && body.brief !== null && !Array.isArray(body.brief)
        ? body.brief
        : body
      if (hasForgedApprovalBlock(patch?.blocks) || hasForgedApprovalBlock(patch?.appendBlocks)) {
        reply(res, 403, {
          ok: false,
          code: 'APPROVAL_STATUS_FORBIDDEN',
          error: 'approval-receipt blocks cannot set a non-pending status or decidedAt via /v1/brief/:id/update',
        })
        return true
      }
      const existingForUpdate = typeof store.get === 'function' ? store.get(id) : null
      if (existingForUpdate && hasSettledApprovalReceipts(existingForUpdate) && (Array.isArray(patch?.blocks) || (typeof patch?.markdown === 'string' && patch.markdown.trim()))) {
        reply(res, 409, {
          ok: false,
          code: 'ALREADY_DECIDED',
          error: 'Cannot replace blocks on a Visual Brief containing user-settled approval receipts',
        })
        return true
      }
      const updated = store.updateBrief(id, patch)
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' ? 404
          : updated.code === 'PERSIST_FAILED' ? 500
          : 400
        reply(res, statusCode, {
          ok: false,
          code: updated.code || 'INVALID_BRIEF',
          error: publicText(String(updated.error || ''), 2000) || 'Visual Brief update failed',
          ...(updated.errors ? { errors: updated.errors } : {}),
        })
        return true
      }
      safeBroadcast({
        type: 'brief.updated',
        id,
        brief: updated.brief,
        seq: updated.seq,
      })
      reply(res, 200, {
        ok: true,
        brief: updated.brief,
        warnings: updated.warnings || [],
        seq: updated.seq,
        deliveredClients: getDeliveredClientCount(),
      })
      return true
    }

    // POST /v1/brief/:id/checklist (persist interactive checklist item status + broadcast SSE)
    const checklistMatch = /^\/v1\/brief\/([^/]+)\/checklist$/.exec(pathname)
    if (checklistMatch) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'Use POST /v1/brief/:id/checklist')
      const id = decodeBriefId(res, checklistMatch[1])
      if (!id) return true
      const parsed = await readJsonOrReply(req, res, 4096)
      if (!parsed.ok) return true
      const body = parsed.body
      if (typeof store.updateChecklistItem !== 'function') {
        reply(res, 501, { ok: false, code: 'CHECKLIST_UPDATE_UNSUPPORTED', error: 'Store does not support checklist updates' })
        return true
      }
      const updated = store.updateChecklistItem(id, {
        blockId: body?.blockId,
        itemIndex: body?.itemIndex,
        itemId: body?.itemId,
        status: body?.status,
      })
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' || updated.code === 'CHECKLIST_ITEM_NOT_FOUND' ? 404
          : updated.code === 'CHECKLIST_ITEM_MISMATCH' ? 409
          : updated.code === 'PERSIST_FAILED' ? 500
          : 400
        reply(res, statusCode, { ok: false, code: updated.code, error: publicText(String(updated.error || ''), 2000) || 'Checklist update failed' })
        return true
      }
      const updatedBlock = (updated.brief?.blocks || []).find(b => b?.id === body.blockId)
      const resolvedItemId = updatedBlock?.items?.[body.itemIndex]?.id || (typeof body?.itemId === 'string' ? body.itemId : null)
      safeBroadcast({
        type: 'brief.checklist.updated',
        id,
        blockId: body.blockId,
        itemIndex: body.itemIndex,
        ...(resolvedItemId ? { itemId: resolvedItemId } : {}),
        status: body.status,
        brief: updated.brief,
        seq: updated.seq,
      })
      const decisionSummary = summarizeBriefDecisions(updated.brief)
      reply(res, 200, {
        ok: true,
        brief: updated.brief,
        ...(decisionSummary ? { decisionSummary } : {}),
        seq: updated.seq,
      })
      return true
    }

    // POST /v1/brief/:id/approval (persist 1st-person approval receipt decision + broadcast SSE brief.approval.updated)
    const approvalMatch = /^\/v1\/brief\/([^/]+)\/approval$/.exec(pathname)
    if (approvalMatch) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'Use POST /v1/brief/:id/approval')
      const id = decodeBriefId(res, approvalMatch[1])
      if (!id) return true
      const parsed = await readJsonOrReply(req, res, 4096)
      if (!parsed.ok) return true
      const body = parsed.body
      if (typeof store.setApprovalReceiptStatus !== 'function') {
        reply(res, 501, { ok: false, code: 'APPROVAL_UNSUPPORTED', error: 'Store does not support approval decisions' })
        return true
      }
      const updated = store.setApprovalReceiptStatus(id, {
        blockId: body?.blockId,
        requestId: body?.requestId,
        decision: body?.decision ?? body?.status,
      })
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' || updated.code === 'APPROVAL_BLOCK_NOT_FOUND'
          ? 404
          : updated.code === 'ALREADY_DECIDED' ? 409
          : updated.code === 'PERSIST_FAILED' ? 500
          : 400
        reply(res, statusCode, { ok: false, code: updated.code, error: publicText(String(updated.error || ''), 2000) || 'Approval update failed' })
        return true
      }
      if (!updated.alreadySettled) {
        safeBroadcast({
          type: 'brief.approval.updated',
          id,
          blockId: updated.blockId,
          requestId: updated.requestId,
          status: updated.status,
          decidedAt: updated.decidedAt,
          brief: updated.brief,
          seq: updated.seq,
        })
      }
      const approvalSummary = summarizeBriefApprovals(updated.brief)
      reply(res, 200, {
        ok: true,
        alreadySettled: Boolean(updated.alreadySettled),
        blockId: updated.blockId,
        requestId: updated.requestId,
        status: updated.status,
        decidedAt: updated.decidedAt,
        ...(approvalSummary ? { approvalSummary } : {}),
        brief: updated.brief,
        seq: updated.seq,
      })
      return true
    }

    // POST /v1/brief/:id/note (persist inline user node annotation OR append new user memo card + broadcast SSE)
    const noteMatch = /^\/v1\/brief\/([^/]+)\/note$/.exec(pathname)
    if (noteMatch) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'Use POST /v1/brief/:id/note')
      const id = decodeBriefId(res, noteMatch[1])
      if (!id) return true
      const parsed = await readJsonOrReply(req, res, 8192)
      if (!parsed.ok) return true
      const body = parsed.body

      const replyNoteMutation = (action, result, extraBroadcast = {}, extraResponse = {}) => {
        safeBroadcast({
          type: 'brief.note.updated',
          action,
          id,
          ...extraBroadcast,
          brief: result.brief,
          userNotes: result.userNotes,
          userNotesCount: result.userNotesCount,
          seq: result.seq,
        })
        const decisionSummary = summarizeBriefDecisions(result.brief)
        reply(res, 200, {
          ok: true,
          brief: result.brief,
          ...extraResponse,
          userNotes: result.userNotes,
          userNotesCount: result.userNotesCount,
          ...(decisionSummary ? { decisionSummary } : {}),
          seq: result.seq,
        })
        return true
      }

      const isRemoveCard = body?.action === 'remove-card' || body?.removeCard === true
      if (isRemoveCard) {
        if (typeof store.removeBriefUserCard !== 'function') {
          reply(res, 501, { ok: false, code: 'NOTE_UNSUPPORTED', error: 'Store does not support removing user cards' })
          return true
        }
        const removed = store.removeBriefUserCard(id, body?.blockId)
        if (!removed.ok) {
          const statusCode = removed.code === 'BRIEF_NOT_FOUND' || removed.code === 'BLOCK_NOT_FOUND' ? 404
            : removed.code === 'PERSIST_FAILED' ? 500
            : 400
          reply(res, statusCode, { ok: false, code: removed.code, error: publicText(String(removed.error || ''), 2000) || 'User card remove failed' })
          return true
        }
        return replyNoteMutation(
          'remove-card',
          removed,
          { blockId: removed.removedBlockId, nodeId: removed.removedNodeId },
          { removedBlockId: removed.removedBlockId, removedNodeId: removed.removedNodeId }
        )
      }

      const isAddCard = body?.action === 'add-card'
        || body?.kind === 'card'
        || body?.addCard === true
        || (body?.body !== undefined && body?.nodeId === undefined && body?.blockIndex === undefined)

      if (isAddCard) {
        if (typeof store.appendBriefUserCard !== 'function') {
          reply(res, 501, { ok: false, code: 'NOTE_UNSUPPORTED', error: 'Store does not support adding user cards' })
          return true
        }
        const added = store.appendBriefUserCard(id, {
          blockId: body?.blockId,
          title: body?.title,
          body: body?.body ?? body?.text,
        })
        if (!added.ok) {
          const statusCode = added.code === 'BRIEF_NOT_FOUND' ? 404
            : added.code === 'PERSIST_FAILED' ? 500
            : 400
          reply(res, statusCode, { ok: false, code: added.code, error: publicText(String(added.error || ''), 2000) || 'User card append failed' })
          return true
        }
        const cardFields = { block: added.block, blockIndex: added.blockIndex, nodeId: added.nodeId }
        return replyNoteMutation('add-card', added, cardFields, cardFields)
      }

      if (typeof store.upsertBriefUserNote !== 'function') {
        reply(res, 501, { ok: false, code: 'NOTE_UNSUPPORTED', error: 'Store does not support user notes' })
        return true
      }
      const updated = store.upsertBriefUserNote(id, {
        nodeId: body?.nodeId,
        blockIndex: body?.blockIndex,
        blockId: body?.blockId,
        text: body?.text,
      })
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' ? 404
          : updated.code === 'PERSIST_FAILED' ? 500
          : 400
        reply(res, statusCode, { ok: false, code: updated.code, error: publicText(String(updated.error || ''), 2000) || 'User note update failed' })
        return true
      }
      return replyNoteMutation('upsert-note', updated, sanitizeNoteTargetForBroadcast(body))
    }

    // POST /v1/brief/:id/dismiss (Firefox overlay safe dismiss route)
    const dismissMatch = /^\/v1\/brief\/([^/]+)\/dismiss$/.exec(pathname)
    if (dismissMatch) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'Use POST /v1/brief/:id/dismiss')
      const id = decodeBriefId(res, dismissMatch[1])
      if (!id) return true
      return dismissBriefById(res, id)
    }

    // GET /v1/brief/:id and DELETE /v1/brief/:id
    const itemMatch = /^\/v1\/brief\/([^/]+)$/.exec(pathname)
    if (itemMatch) {
      const id = decodeBriefId(res, itemMatch[1])
      if (!id) return true
      if (req.method === 'GET') {
        const brief = store.get(id)
        if (!brief) {
          reply(res, 404, { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` })
          return true
        }
        const decisionSummary = summarizeBriefDecisions(brief)
        const approvalSummary = summarizeBriefApprovals(brief)
        const notesSummary = summarizeBriefUserNotes(brief)
        reply(res, 200, {
          ok: true,
          brief,
          ...(decisionSummary ? { decisionSummary } : {}),
          ...(approvalSummary ? { approvalSummary } : {}),
          userNotes: notesSummary.userNotes,
          userNotesCount: notesSummary.userNotesCount,
        })
        return true
      }
      if (req.method === 'DELETE') {
        return dismissBriefById(res, id)
      }
      return methodNotAllowed(res, 'Use GET or DELETE on /v1/brief/:id')
    }

    reply(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown brief route' })
    return true
    } catch {
      reply(res, 500, { ok: false, code: 'BRIEF_ERROR', error: 'Visual Brief request could not be completed' })
      return true
    }
  }
}
