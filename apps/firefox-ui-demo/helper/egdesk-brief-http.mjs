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
  summarizeBriefDecisions,
  summarizeBriefUserNotes,
} from './egdesk-brief-schema.mjs'

const ID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/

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

  return async function handleVisualBriefHttp(req, res, url) {
    const pathname = url?.pathname || ''
    if (pathname !== '/v1/brief' && !pathname.startsWith('/v1/brief/')) return false

    if (typeof enabled === 'function' ? enabled() !== true : enabled !== true) {
      send(res, 404, { ok: false, code: 'VISUAL_BRIEF_DISABLED', error: 'Visual Brief feature is disabled' })
      return true
    }

    if (!guardBridgeRequest(req, port)) {
      send(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Loopback origin required' })
      return true
    }

    // POST /v1/brief/present
    if (pathname === '/v1/brief/present') {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST /v1/brief/present' })
        return true
      }
      let body
      try {
        body = await readBody(req, { maxBytes: VISUAL_BRIEF_LIMITS.maxBodyBytes })
      } catch (error) {
        send(res, error?.httpStatus || 400, {
          ok: false,
          code: error?.code || 'INVALID_BODY',
          error: error?.message || 'Invalid JSON body',
        })
        return true
      }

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
          send(res, 400, {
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

      const result = store.present(payload, { replaceActive })
      if (!result.ok) {
        send(res, 400, {
          ok: false,
          code: 'INVALID_BRIEF',
          error: 'Visual Brief validation failed',
          errors: result.errors,
        })
        return true
      }

      try {
        broadcast({
          type: 'brief.presented',
          brief: result.brief,
          replaceActive: result.replaceActive,
          seq: result.seq,
        })
      } catch {}

      const deliveredClients = typeof clientCount === 'function' ? Number(clientCount()) || 0 : 0
      send(res, 201, {
        ok: true,
        brief: result.brief,
        warnings: result.warnings || [],
        seq: result.seq,
        deliveredClients,
      })
      return true
    }

    // GET /v1/brief/latest
    if (pathname === '/v1/brief/latest') {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use GET /v1/brief/latest' })
        return true
      }
      const includeHistory = url.searchParams.get('includeHistory') === '1'
      const latest = store.latest()
      const decisionSummary = summarizeBriefDecisions(latest)
      const notesSummary = latest ? summarizeBriefUserNotes(latest) : null
      const stats = store.stats()
      send(res, 200, {
        ok: true,
        brief: latest,
        ...(decisionSummary ? { decisionSummary } : {}),
        ...(notesSummary ? { userNotes: notesSummary.userNotes, userNotesCount: notesSummary.userNotesCount } : {}),
        count: stats.count,
        seq: stats.seq,
        ...(includeHistory ? { history: store.list({ limit: 20, full: false }) } : {}),
      })
      return true
    }

    // GET /v1/brief/list
    if (pathname === '/v1/brief/list') {
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use GET /v1/brief/list' })
        return true
      }
      const rawLimit = url.searchParams.get('limit')
      let limit = 20
      if (rawLimit !== null) {
        if (!/^[1-9]\d{0,2}$/.test(rawLimit)) {
          send(res, 400, { ok: false, code: 'INVALID_QUERY', error: 'limit must be a positive integer' })
          return true
        }
        limit = Number(rawLimit)
      }
      const full = url.searchParams.get('full') === '1'
      const stats = store.stats()
      send(res, 200, {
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
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use GET /v1/brief/templates' })
        return true
      }
      send(res, 200, {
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
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use GET /v1/brief/context' })
        return true
      }
      if (typeof getCanvasContext !== 'function') {
        send(res, 200, sanitizeCanvasContext(null))
        return true
      }
      try {
        const raw = await getCanvasContext()
        send(res, 200, sanitizeCanvasContext(raw))
      } catch {
        send(res, 200, sanitizeCanvasContext(null))
      }
      return true
    }

    // POST /v1/brief/:id/update (live in-place brief update + broadcast SSE brief.updated)
    const updateMatch = /^\/v1\/brief\/([^/]+)\/update$/.exec(pathname)
    if (updateMatch) {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST /v1/brief/:id/update' })
        return true
      }
      let id
      try { id = decodeURIComponent(updateMatch[1]) } catch { id = '' }
      if (!ID_SEGMENT_RE.test(id)) {
        send(res, 400, { ok: false, code: 'INVALID_BRIEF_ID', error: 'Invalid brief id' })
        return true
      }
      let body
      try {
        body = await readBody(req, { maxBytes: VISUAL_BRIEF_LIMITS.maxBodyBytes })
      } catch (error) {
        send(res, error?.httpStatus || 400, {
          ok: false,
          code: error?.code || 'INVALID_BODY',
          error: error?.message || 'Invalid JSON body',
        })
        return true
      }
      if (typeof store.updateBrief !== 'function') {
        send(res, 501, { ok: false, code: 'BRIEF_UPDATE_UNSUPPORTED', error: 'Store does not support brief updates' })
        return true
      }
      const patch = body && typeof body.brief === 'object' && body.brief !== null && !Array.isArray(body.brief)
        ? body.brief
        : body
      const updated = store.updateBrief(id, patch)
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' ? 404 : 400
        send(res, statusCode, {
          ok: false,
          code: updated.code || 'INVALID_BRIEF',
          error: updated.error || 'Visual Brief update failed',
          ...(updated.errors ? { errors: updated.errors } : {}),
        })
        return true
      }
      try {
        broadcast({
          type: 'brief.updated',
          id,
          brief: updated.brief,
          seq: updated.seq,
        })
      } catch {}
      const deliveredClients = typeof clientCount === 'function' ? Number(clientCount()) || 0 : 0
      send(res, 200, {
        ok: true,
        brief: updated.brief,
        warnings: updated.warnings || [],
        seq: updated.seq,
        deliveredClients,
      })
      return true
    }

    // POST /v1/brief/:id/checklist (persist interactive checklist item status + broadcast SSE)
    const checklistMatch = /^\/v1\/brief\/([^/]+)\/checklist$/.exec(pathname)
    if (checklistMatch) {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST /v1/brief/:id/checklist' })
        return true
      }
      let id
      try { id = decodeURIComponent(checklistMatch[1]) } catch { id = '' }
      if (!ID_SEGMENT_RE.test(id)) {
        send(res, 400, { ok: false, code: 'INVALID_BRIEF_ID', error: 'Invalid brief id' })
        return true
      }
      let body
      try {
        body = await readBody(req, { maxBytes: 4096 })
      } catch (error) {
        send(res, error?.httpStatus || 400, {
          ok: false,
          code: error?.code || 'INVALID_BODY',
          error: error?.message || 'Invalid JSON body',
        })
        return true
      }
      if (typeof store.updateChecklistItem !== 'function') {
        send(res, 501, { ok: false, code: 'CHECKLIST_UPDATE_UNSUPPORTED', error: 'Store does not support checklist updates' })
        return true
      }
      const updated = store.updateChecklistItem(id, {
        blockId: body?.blockId,
        itemIndex: body?.itemIndex,
        status: body?.status,
      })
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' || updated.code === 'CHECKLIST_ITEM_NOT_FOUND' ? 404 : 400
        send(res, statusCode, { ok: false, code: updated.code, error: updated.error })
        return true
      }
      try {
        broadcast({
          type: 'brief.checklist.updated',
          id,
          blockId: body.blockId,
          itemIndex: body.itemIndex,
          status: body.status,
          brief: updated.brief,
          seq: updated.seq,
        })
      } catch {}
      const decisionSummary = summarizeBriefDecisions(updated.brief)
      send(res, 200, {
        ok: true,
        brief: updated.brief,
        ...(decisionSummary ? { decisionSummary } : {}),
        seq: updated.seq,
      })
      return true
    }

    // POST /v1/brief/:id/note (persist inline user node annotation OR append new user memo card + broadcast SSE)
    const noteMatch = /^\/v1\/brief\/([^/]+)\/note$/.exec(pathname)
    if (noteMatch) {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST /v1/brief/:id/note' })
        return true
      }
      let id
      try { id = decodeURIComponent(noteMatch[1]) } catch { id = '' }
      if (!ID_SEGMENT_RE.test(id)) {
        send(res, 400, { ok: false, code: 'INVALID_BRIEF_ID', error: 'Invalid brief id' })
        return true
      }
      let body
      try {
        body = await readBody(req, { maxBytes: 8192 })
      } catch (error) {
        send(res, error?.httpStatus || 400, {
          ok: false,
          code: error?.code || 'INVALID_BODY',
          error: error?.message || 'Invalid JSON body',
        })
        return true
      }

      const isRemoveCard = body?.action === 'remove-card' || body?.removeCard === true
      if (isRemoveCard) {
        if (typeof store.removeBriefUserCard !== 'function') {
          send(res, 501, { ok: false, code: 'NOTE_UNSUPPORTED', error: 'Store does not support removing user cards' })
          return true
        }
        const removed = store.removeBriefUserCard(id, body?.blockId)
        if (!removed.ok) {
          const statusCode = removed.code === 'BRIEF_NOT_FOUND' || removed.code === 'BLOCK_NOT_FOUND' ? 404 : 400
          send(res, statusCode, { ok: false, code: removed.code, error: removed.error })
          return true
        }
        try {
          broadcast({
            type: 'brief.note.updated',
            action: 'remove-card',
            id,
            blockId: removed.removedBlockId,
            nodeId: removed.removedNodeId,
            brief: removed.brief,
            userNotes: removed.userNotes,
            userNotesCount: removed.userNotesCount,
            seq: removed.seq,
          })
        } catch {}
        const decisionSummary = summarizeBriefDecisions(removed.brief)
        send(res, 200, {
          ok: true,
          brief: removed.brief,
          removedBlockId: removed.removedBlockId,
          removedNodeId: removed.removedNodeId,
          userNotes: removed.userNotes,
          userNotesCount: removed.userNotesCount,
          ...(decisionSummary ? { decisionSummary } : {}),
          seq: removed.seq,
        })
        return true
      }

      const isAddCard = body?.action === 'add-card'
        || body?.kind === 'card'
        || body?.addCard === true
        || (body?.body !== undefined && body?.nodeId === undefined && body?.blockIndex === undefined)

      if (isAddCard) {
        if (typeof store.appendBriefUserCard !== 'function') {
          send(res, 501, { ok: false, code: 'NOTE_UNSUPPORTED', error: 'Store does not support adding user cards' })
          return true
        }
        const added = store.appendBriefUserCard(id, {
          blockId: body?.blockId,
          title: body?.title,
          body: body?.body ?? body?.text,
        })
        if (!added.ok) {
          const statusCode = added.code === 'BRIEF_NOT_FOUND' ? 404 : 400
          send(res, statusCode, { ok: false, code: added.code, error: added.error })
          return true
        }
        try {
          broadcast({
            type: 'brief.note.updated',
            action: 'add-card',
            id,
            block: added.block,
            blockIndex: added.blockIndex,
            nodeId: added.nodeId,
            brief: added.brief,
            userNotes: added.userNotes,
            userNotesCount: added.userNotesCount,
            seq: added.seq,
          })
        } catch {}
        const decisionSummary = summarizeBriefDecisions(added.brief)
        send(res, 200, {
          ok: true,
          brief: added.brief,
          block: added.block,
          blockIndex: added.blockIndex,
          nodeId: added.nodeId,
          userNotes: added.userNotes,
          userNotesCount: added.userNotesCount,
          ...(decisionSummary ? { decisionSummary } : {}),
          seq: added.seq,
        })
        return true
      }

      if (typeof store.upsertBriefUserNote !== 'function') {
        send(res, 501, { ok: false, code: 'NOTE_UNSUPPORTED', error: 'Store does not support user notes' })
        return true
      }
      const updated = store.upsertBriefUserNote(id, {
        nodeId: body?.nodeId,
        blockIndex: body?.blockIndex,
        blockId: body?.blockId,
        text: body?.text,
      })
      if (!updated.ok) {
        const statusCode = updated.code === 'BRIEF_NOT_FOUND' ? 404 : 400
        send(res, statusCode, { ok: false, code: updated.code, error: updated.error })
        return true
      }
      try {
        broadcast({
          type: 'brief.note.updated',
          action: 'upsert-note',
          id,
          nodeId: body?.nodeId ?? null,
          blockIndex: body?.blockIndex ?? null,
          brief: updated.brief,
          userNotes: updated.userNotes,
          userNotesCount: updated.userNotesCount,
          seq: updated.seq,
        })
      } catch {}
      const decisionSummary = summarizeBriefDecisions(updated.brief)
      send(res, 200, {
        ok: true,
        brief: updated.brief,
        userNotes: updated.userNotes,
        userNotesCount: updated.userNotesCount,
        ...(decisionSummary ? { decisionSummary } : {}),
        seq: updated.seq,
      })
      return true
    }

    // POST /v1/brief/:id/dismiss (Firefox overlay safe dismiss route)
    const dismissMatch = /^\/v1\/brief\/([^/]+)\/dismiss$/.exec(pathname)
    if (dismissMatch) {
      if (req.method !== 'POST') {
        send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST /v1/brief/:id/dismiss' })
        return true
      }
      let id
      try { id = decodeURIComponent(dismissMatch[1]) } catch { id = '' }
      if (!ID_SEGMENT_RE.test(id)) {
        send(res, 400, { ok: false, code: 'INVALID_BRIEF_ID', error: 'Invalid brief id' })
        return true
      }
      const deleted = store.dismiss(id)
      if (!deleted) {
        send(res, 404, { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${id}' not found` })
        return true
      }
      try { broadcast({ type: 'brief.dismissed', id }) } catch {}
      send(res, 200, { ok: true, id, deleted: true })
      return true
    }

    // GET /v1/brief/:id and DELETE /v1/brief/:id
    const itemMatch = /^\/v1\/brief\/([^/]+)$/.exec(pathname)
    if (itemMatch) {
      let id
      try { id = decodeURIComponent(itemMatch[1]) } catch { id = '' }
      if (!ID_SEGMENT_RE.test(id)) {
        send(res, 400, { ok: false, code: 'INVALID_BRIEF_ID', error: 'Invalid brief id' })
        return true
      }
      if (req.method === 'GET') {
        const brief = store.get(id)
        if (!brief) {
          send(res, 404, { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${id}' not found` })
          return true
        }
        const decisionSummary = summarizeBriefDecisions(brief)
        const notesSummary = summarizeBriefUserNotes(brief)
        send(res, 200, {
          ok: true,
          brief,
          ...(decisionSummary ? { decisionSummary } : {}),
          userNotes: notesSummary.userNotes,
          userNotesCount: notesSummary.userNotesCount,
        })
        return true
      }
      if (req.method === 'DELETE') {
        const deleted = store.dismiss(id)
        if (!deleted) {
          send(res, 404, { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${id}' not found` })
          return true
        }
        try { broadcast({ type: 'brief.dismissed', id }) } catch {}
        send(res, 200, { ok: true, id, deleted: true })
        return true
      }
      send(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use GET or DELETE on /v1/brief/:id' })
      return true
    }

    send(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown brief route' })
    return true
  }
}
