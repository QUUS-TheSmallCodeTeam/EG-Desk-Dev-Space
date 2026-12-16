// Bounded Visual Brief store with optional atomic JSON persistence under
// <dataDir>/briefs/visual-briefs.json. Never stores secrets or unvalidated HTML;
// every persisted entry passes through validateVisualBrief().

import { randomBytes } from 'node:crypto'
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import { publicText } from './codex-chat-values.mjs'
import { hasSymlinkAncestorSync, withPrivateFileLockSync } from './egdesk-private-files.mjs'
import {
  VISUAL_BRIEF_CHECK_STATUSES,
  VISUAL_BRIEF_LIMITS,
  markdownToVisualBrief,
  normalizeBriefUserNotes,
  sanitizeBriefUserNoteText,
  summarizeVisualBrief,
  validateVisualBrief,
} from './egdesk-brief-schema.mjs'

function sanitizeWellFormed(value, depth = 0) {
  if (depth > 32 || value === null || value === undefined) return value
  if (typeof value === 'string') return value.isWellFormed() ? value : value.toWellFormed()
  if (Array.isArray(value)) return value.map(item => sanitizeWellFormed(item, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeWellFormed(v, depth + 1)
    return out
  }
  return value
}

const NOTE_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/
const USER_NOTE_BLOCK_ID_RE = /^user-note-[A-Za-z0-9_.:-]{1,64}$/

export const DEFAULT_MAX_BRIEFS = 40

export function createVisualBriefStore({
  dataDir = null,
  maxBriefs = DEFAULT_MAX_BRIEFS,
  now = () => Date.now(),
} = {}) {
  const cap = Number.isSafeInteger(maxBriefs) && maxBriefs > 0 ? Math.min(maxBriefs, 200) : DEFAULT_MAX_BRIEFS
  const cleanDataDir = typeof dataDir === 'string' && dataDir.trim() && !dataDir.includes('\0')
    ? path.resolve(dataDir)
    : null

  function resolveSafeBriefFile({ create = false } = {}) {
    if (!cleanDataDir) return null
    try {
      if (hasSymlinkAncestorSync(cleanDataDir)) return null
      let rootStat = null
      try { rootStat = lstatSync(cleanDataDir) } catch (error) { if (error?.code !== 'ENOENT') return null }
      if (rootStat && (rootStat.isSymbolicLink() || !rootStat.isDirectory())) return null
      if (!rootStat) {
        if (!create) return null
        mkdirSync(cleanDataDir, { recursive: true, mode: 0o700 })
        if (hasSymlinkAncestorSync(cleanDataDir)) return null
        rootStat = lstatSync(cleanDataDir)
        if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null
      }
      const canonicalRoot = realpathSync.native(cleanDataDir)
      const briefsDir = path.join(canonicalRoot, 'briefs')
      let briefsStat = null
      try { briefsStat = lstatSync(briefsDir) } catch (error) { if (error?.code !== 'ENOENT') return null }
      if (briefsStat && (briefsStat.isSymbolicLink() || !briefsStat.isDirectory())) return null
      if (!briefsStat) {
        if (!create) return null
        try { mkdirSync(briefsDir, { recursive: false, mode: 0o700 }) } catch (error) { if (error?.code !== 'EEXIST') return null }
        briefsStat = lstatSync(briefsDir)
        if (briefsStat.isSymbolicLink() || !briefsStat.isDirectory()) return null
      }
      return path.join(briefsDir, 'visual-briefs.json')
    } catch {
      return null
    }
  }

  let initialDirSafe = false
  if (cleanDataDir && !hasSymlinkAncestorSync(cleanDataDir)) {
    try {
      const rootStat = lstatSync(cleanDataDir)
      initialDirSafe = !rootStat.isSymbolicLink() && rootStat.isDirectory()
    } catch (error) {
      initialDirSafe = error?.code === 'ENOENT'
    }
  }
  const filePath = cleanDataDir && initialDirSafe
    ? path.join(cleanDataDir, 'briefs', 'visual-briefs.json')
    : null

  /** Ordered newest-first list of normalized Visual Brief objects. */
  let items = []
  let seq = 0
  let unsupportedVersion = false
  let lastDiskSig = null

  const statSignature = targetFile => {
    try {
      const st = lstatSync(targetFile, { bigint: true })
      if (!st.isFile() || st.isSymbolicLink()) return null
      return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`
    } catch {
      return null
    }
  }

  const safeTs = value => (Number.isSafeInteger(value) && value > 0 ? value : 0)
  const nextMonotonicTs = brief => Math.max(now(), Math.max(safeTs(brief?.updatedAt), safeTs(brief?.createdAt)) + 1)

  function quarantineCorruptFile(targetFile = filePath) {
    if (!targetFile) return
    try {
      const st = lstatSync(targetFile)
      if (!st.isFile() && !st.isSymbolicLink()) return
      const stamp = safeTs(now()) || Date.now()
      const aside = `${targetFile}.corrupt-${stamp}-${randomBytes(4).toString('hex')}`
      renameSync(targetFile, aside)
    } catch {}
  }

  function loadFromDisk() {
    const safeFile = resolveSafeBriefFile({ create: false })
    if (!safeFile) return
    let raw
    try {
      const fd = openSync(safeFile, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
      try { raw = readFileSync(fd, 'utf8') } finally { closeSync(fd) }
    } catch (error) {
      if (error?.code === 'ENOENT') return
      if (error?.code === 'ELOOP') quarantineCorruptFile(safeFile)
      return
    }
    try {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        quarantineCorruptFile(safeFile)
        return
      }
      if (Object.hasOwn(parsed, '__proto__') || Object.hasOwn(parsed, 'constructor') || Object.hasOwn(parsed, 'prototype')) {
        quarantineCorruptFile(safeFile)
        return
      }
      if (Number.isSafeInteger(parsed.version) && parsed.version > 2) {
        unsupportedVersion = true
        return
      }
      if (!Array.isArray(parsed.briefs)) {
        quarantineCorruptFile(safeFile)
        return
      }
      const loaded = []
      const seen = new Set()
      for (const candidate of parsed.briefs.slice(0, cap)) {
        const seedTs = safeTs(candidate?.createdAt) || now()
        const res = validateVisualBrief(candidate, { now: seedTs, assignId: false })
        if (!res.ok || seen.has(res.brief.id)) continue
        seen.add(res.brief.id)
        loaded.push(res.brief)
      }
      items = loaded.map(item => sanitizeWellFormed(item))
      seq = Number.isSafeInteger(parsed.seq) && parsed.seq >= 0 ? parsed.seq : loaded.length
      lastDiskSig = statSignature(safeFile)
    } catch {
      // Corrupted file is set aside and store starts cleanly empty; never crash bridge boot.
      quarantineCorruptFile(safeFile)
      lastDiskSig = null
    }
  }

  function syncFromDiskIfChanged() {
    if (!filePath || unsupportedVersion) return
    const safeFile = resolveSafeBriefFile({ create: false })
    if (!safeFile) return
    const sig = statSignature(safeFile)
    if (sig && sig !== lastDiskSig) loadFromDisk()
  }

  function withMutationLock(fn) {
    if (!filePath || unsupportedVersion) return fn()
    const safeFile = resolveSafeBriefFile({ create: true })
    if (!safeFile) return fn()
    return withPrivateFileLockSync(`${safeFile}.lock`, () => {
      syncFromDiskIfChanged()
      return fn()
    })
  }

  function persistToDisk() {
    if (!filePath || unsupportedVersion) return
    const safeFile = resolveSafeBriefFile({ create: true })
    if (!safeFile) return
    const tmp = `${safeFile}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
    let fd = null
    try {
      const payload = JSON.stringify({ version: 2, seq, briefs: items }, null, 2)
      const bytes = Buffer.from(payload, 'utf8')
      fd = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW || 0), 0o600)
      let written = 0
      while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written)
      fsyncSync(fd)
      closeSync(fd)
      fd = null
      renameSync(tmp, safeFile)
      lastDiskSig = statSignature(safeFile)
    } catch {
      if (fd !== null) { try { closeSync(fd) } catch {} }
      try {
        // Best-effort cleanup if write or rename failed.
        unlinkSync(tmp)
      } catch {}
    }
  }

  loadFromDisk()

  return {
    filePath,
    maxBriefs: cap,

    present(rawInput, { replaceActive = true } = {}) {
      return withMutationLock(() => {
        const ts = now()
        const res = validateVisualBrief(sanitizeWellFormed(rawInput), { now: ts, assignId: true })
        if (!res.ok) return { ok: false, errors: res.errors }

        const brief = sanitizeWellFormed(res.brief)
        // If updating an existing id, preserve its original createdAt and move to top.
        const existingIdx = items.findIndex(item => item.id === brief.id)
        if (existingIdx >= 0) {
          brief.createdAt = items[existingIdx].createdAt
          brief.updatedAt = ts
          items.splice(existingIdx, 1)
        }
        items.unshift(brief)
        if (items.length > cap) items.length = cap
        seq += 1
        persistToDisk()
        return {
          ok: true,
          brief: structuredClone(brief),
          warnings: res.warnings,
          seq,
          replaceActive: replaceActive !== false,
        }
      })
    },

    latest() {
      syncFromDiskIfChanged()
      return items.length > 0 ? structuredClone(items[0]) : null
    },

    get(id) {
      syncFromDiskIfChanged()
      if (typeof id !== 'string' || !id) return null
      const found = items.find(item => item.id === id)
      return found ? structuredClone(found) : null
    },

    list({ limit = 20, full = false } = {}) {
      syncFromDiskIfChanged()
      const n = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, cap) : 20
      const slice = items.slice(0, n)
      return full ? slice.map(item => structuredClone(item)) : slice.map(summarizeVisualBrief)
    },

    dismiss(id) {
      return withMutationLock(() => {
        if (typeof id !== 'string' || !id) return false
        const idx = items.findIndex(item => item.id === id)
        if (idx < 0) return false
        items.splice(idx, 1)
        seq += 1
        persistToDisk()
        return true
      })
    },

    updateChecklistItem(id, { blockId, itemIndex, status } = {}) {
      return withMutationLock(() => {
        if (typeof id !== 'string' || !id) {
          return { ok: false, code: 'INVALID_BRIEF_ID', error: 'Brief id is required' }
        }
        if (typeof blockId !== 'string' || !blockId.trim()) {
          return { ok: false, code: 'INVALID_CHECKLIST_UPDATE', error: 'blockId is required' }
        }
        if (!Number.isSafeInteger(itemIndex) || itemIndex < 0) {
          return { ok: false, code: 'INVALID_CHECKLIST_UPDATE', error: 'itemIndex must be a non-negative integer' }
        }
        if (typeof status !== 'string' || !VISUAL_BRIEF_CHECK_STATUSES.includes(status)) {
          return { ok: false, code: 'INVALID_CHECKLIST_UPDATE', error: `status must be one of ${VISUAL_BRIEF_CHECK_STATUSES.join(', ')}` }
        }
        const brief = items.find(item => item.id === id)
        if (!brief) {
          return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` }
        }
        const block = (brief.blocks || []).find(b => b.id === blockId && b.type === 'checklist' && b.variant !== 'matrix')
        if (!block || !Array.isArray(block.items) || itemIndex >= block.items.length) {
          return { ok: false, code: 'CHECKLIST_ITEM_NOT_FOUND', error: `Checklist item ${publicText(blockId, 120)}[${itemIndex}] not found` }
        }
        block.items[itemIndex] = { ...block.items[itemIndex], status }
        brief.updatedAt = now()
        seq += 1
        persistToDisk()
        return { ok: true, brief: structuredClone(brief), seq }
      })
    },

    setApprovalReceiptStatus(id, { blockId = null, requestId = null, decision } = {}) {
      return withMutationLock(() => {
        if (typeof id !== 'string' || !id) {
          return { ok: false, code: 'INVALID_BRIEF_ID', error: 'Brief id is required' }
        }
        const normalizedDecision = decision === 'approve' ? 'approved'
          : decision === 'cancel' ? 'cancelled'
          : decision
        if (normalizedDecision !== 'approved' && normalizedDecision !== 'cancelled') {
          return {
            ok: false,
            code: 'INVALID_APPROVAL_DECISION',
            error: 'decision must be approved or cancelled',
          }
        }
        const cleanBlockId = typeof blockId === 'string' && blockId.trim() ? blockId.trim() : null
        const cleanRequestId = typeof requestId === 'string' && requestId.trim() ? requestId.trim() : null
        if (!cleanBlockId && !cleanRequestId) {
          return {
            ok: false,
            code: 'INVALID_APPROVAL_TARGET',
            error: 'blockId or requestId is required',
          }
        }
        const brief = items.find(item => item.id === id)
        if (!brief) {
          return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` }
        }
        const block = (brief.blocks || []).find(b => b && b.type === 'approval-receipt' && (
          (cleanBlockId && b.id === cleanBlockId)
          || (cleanRequestId && b.requestId === cleanRequestId)
        ))
        if (!block) {
          return {
            ok: false,
            code: 'APPROVAL_BLOCK_NOT_FOUND',
            error: `Approval receipt '${publicText(cleanBlockId || cleanRequestId, 120)}' not found`,
          }
        }
        if (block.status && block.status !== 'pending') {
          if (block.status === normalizedDecision) {
            return {
              ok: true,
              alreadySettled: true,
              brief: structuredClone(brief),
              blockId: block.id,
              requestId: block.requestId || null,
              status: block.status,
              decidedAt: block.decidedAt || brief.updatedAt || null,
              seq,
            }
          }
          return {
            ok: false,
            code: 'ALREADY_DECIDED',
            error: `Approval receipt '${block.id}' was already settled as '${block.status}'`,
            status: block.status,
          }
        }
        const ts = nextMonotonicTs(brief)
        block.status = normalizedDecision
        block.decidedAt = ts
        brief.updatedAt = ts
        seq += 1
        persistToDisk()
        return {
          ok: true,
          alreadySettled: false,
          brief: structuredClone(brief),
          blockId: block.id,
          requestId: block.requestId || null,
          status: normalizedDecision,
          decidedAt: ts,
          seq,
        }
      })
    },

    upsertBriefUserNote(id, { nodeId, blockIndex, blockId, text } = {}) {
      return withMutationLock(() => {
      if (typeof id !== 'string' || !id) {
        return { ok: false, code: 'INVALID_BRIEF_ID', error: 'Brief id is required' }
      }
      if (typeof text !== 'string') {
        return { ok: false, code: 'INVALID_NOTE_TEXT', error: 'text must be a string' }
      }
      text = text.isWellFormed() ? text : text.toWellFormed()
      const cleanNodeId = typeof nodeId === 'string' && NOTE_TOKEN_RE.test(nodeId.trim()) ? nodeId.trim() : null
      const cleanBlockId = typeof blockId === 'string' && NOTE_TOKEN_RE.test(blockId.trim()) ? blockId.trim() : null
      let cleanBlockIndex = null
      if (Number.isSafeInteger(blockIndex) && blockIndex >= 0 && blockIndex < VISUAL_BRIEF_LIMITS.maxBlocks) {
        cleanBlockIndex = blockIndex
      } else if (typeof blockIndex === 'string' && /^\d+$/.test(blockIndex.trim())) {
        const parsed = Number(blockIndex.trim())
        if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed < VISUAL_BRIEF_LIMITS.maxBlocks) {
          cleanBlockIndex = parsed
        }
      }
      if (!cleanNodeId && cleanBlockIndex === null) {
        return { ok: false, code: 'INVALID_NOTE_TARGET', error: 'Valid nodeId or non-negative blockIndex is required' }
      }
      const brief = items.find(item => item.id === id)
      if (!brief) {
        return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` }
      }

      const ts = nextMonotonicTs(brief)
      const cleanText = sanitizeBriefUserNoteText(text, VISUAL_BRIEF_LIMITS.maxUserNoteChars)
      const currentNotes = Array.isArray(brief.userNotes) ? brief.userNotes.map(n => ({ ...n })) : []
      const blocks = Array.isArray(brief.blocks) ? brief.blocks : []

      let targetBlock = null
      if (cleanBlockId) {
        targetBlock = blocks.find(b => b && b.id === cleanBlockId) || null
      }
      if (!targetBlock && cleanNodeId) {
        targetBlock = blocks.find(b => b && b.id && cleanNodeId === `sb-${brief.id}-${b.id}`) || null
      }
      if (!targetBlock && cleanBlockIndex !== null && blocks[cleanBlockIndex]) {
        targetBlock = blocks[cleanBlockIndex]
      }
      const isUserNoteCardTarget = Boolean(
        targetBlock
        && targetBlock.type === 'callout'
        && typeof targetBlock.id === 'string'
        && USER_NOTE_BLOCK_ID_RE.test(targetBlock.id)
      )

      let matchIdx = -1
      if (cleanNodeId) {
        matchIdx = currentNotes.findIndex(n => n.nodeId === cleanNodeId)
        if (matchIdx < 0 && cleanBlockIndex !== null) {
          matchIdx = currentNotes.findIndex(n => !n.nodeId && n.blockIndex === cleanBlockIndex)
        }
      } else {
        matchIdx = currentNotes.findIndex(n => !n.nodeId && n.blockIndex === cleanBlockIndex)
        if (matchIdx < 0) {
          matchIdx = currentNotes.findIndex(n => n.blockIndex === cleanBlockIndex)
        }
      }

      if (!cleanText) {
        if (matchIdx >= 0) {
          currentNotes.splice(matchIdx, 1)
          if (isUserNoteCardTarget) {
            targetBlock.body = '새 메모'
          }
        }
      } else {
        const prev = matchIdx >= 0 ? currentNotes[matchIdx] : null
        const resolvedBlockIndex = cleanBlockIndex !== null
          ? cleanBlockIndex
          : (Number.isSafeInteger(prev?.blockIndex) ? prev.blockIndex : null)
        const resolvedBlockId = cleanBlockId || prev?.blockId || (isUserNoteCardTarget ? targetBlock.id : null)
        const nextEntry = {
          ...(cleanNodeId ? { nodeId: cleanNodeId } : (prev?.nodeId ? { nodeId: prev.nodeId } : {})),
          ...(resolvedBlockIndex !== null ? { blockIndex: resolvedBlockIndex } : {}),
          ...(resolvedBlockId ? { blockId: resolvedBlockId } : {}),
          text: cleanText,
          updatedAt: ts,
        }
        if (matchIdx >= 0) {
          currentNotes[matchIdx] = nextEntry
        } else {
          currentNotes.push(nextEntry)
        }
        if (isUserNoteCardTarget) {
          targetBlock.body = cleanText
        }
      }

      const normalizedNotes = normalizeBriefUserNotes(currentNotes, { now: ts })
      if (normalizedNotes.length > 0) {
        brief.userNotes = normalizedNotes
      } else {
        delete brief.userNotes
      }
      brief.updatedAt = ts
      seq += 1
      persistToDisk()
      return {
        ok: true,
        brief: structuredClone(brief),
        userNotes: structuredClone(normalizedNotes),
        userNotesCount: normalizedNotes.length,
        seq,
      }
      })
    },

    appendBriefUserCard(id, { blockId, title, body } = {}) {
      return withMutationLock(() => {
      if (typeof id !== 'string' || !id) {
        return { ok: false, code: 'INVALID_BRIEF_ID', error: 'Brief id is required' }
      }
      const existingIdx = items.findIndex(item => item.id === id)
      if (existingIdx < 0) {
        return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` }
      }
      const existing = items[existingIdx]
      const currentBlocks = Array.isArray(existing.blocks) ? existing.blocks : []
      if (currentBlocks.length >= VISUAL_BRIEF_LIMITS.maxBlocks) {
        return {
          ok: false,
          code: 'MAX_BLOCKS_REACHED',
          error: `Brief already has maximum ${VISUAL_BRIEF_LIMITS.maxBlocks} blocks`,
        }
      }

      const usedIds = new Set(currentBlocks.map(b => b?.id).filter(Boolean))
      const requestedId = typeof blockId === 'string' && NOTE_TOKEN_RE.test(blockId.trim()) ? blockId.trim() : ''
      let chosenBlockId = requestedId && !usedIds.has(requestedId) ? requestedId : ''
      if (!chosenBlockId) {
        let counter = 1
        while (usedIds.has(`user-note-${counter}`)) counter += 1
        chosenBlockId = `user-note-${counter}`
      }

      const cleanTitle = sanitizeBriefUserNoteText(typeof title === 'string' ? (title.isWellFormed() ? title : title.toWellFormed()) : '', 120).replace(/\n+/g, ' ').trim() || '내 메모'
      const cleanBody = sanitizeBriefUserNoteText(typeof body === 'string' ? (body.isWellFormed() ? body : body.toWellFormed()) : '', 600) || '새 메모'
      const ts = nextMonotonicTs(existing)

      const candidate = structuredClone(existing)
      candidate.blocks = [
        ...currentBlocks.map(b => structuredClone(b)),
        {
          id: chosenBlockId,
          type: 'callout',
          tone: 'tip',
          title: cleanTitle,
          body: cleanBody,
        },
      ]
      candidate.updatedAt = ts

      const checked = validateVisualBrief(candidate, { now: ts, assignId: false })
      if (!checked.ok) {
        return { ok: false, code: 'INVALID_BRIEF', error: 'Failed to append user card', errors: checked.errors }
      }
      checked.brief.createdAt = existing.createdAt
      checked.brief.updatedAt = ts
      items[existingIdx] = checked.brief
      seq += 1
      persistToDisk()

      const blockIndex = checked.brief.blocks.length - 1
      const addedBlock = checked.brief.blocks[blockIndex]
      const userNotes = Array.isArray(checked.brief.userNotes) ? checked.brief.userNotes : []
      return {
        ok: true,
        brief: structuredClone(checked.brief),
        block: structuredClone(addedBlock),
        blockIndex,
        nodeId: `sb-${checked.brief.id}-${addedBlock.id}`,
        userNotes: structuredClone(userNotes),
        userNotesCount: userNotes.length,
        seq,
      }
      })
    },

    removeBriefUserCard(id, blockIdOrOpts) {
      return withMutationLock(() => {
      if (typeof id !== 'string' || !id) {
        return { ok: false, code: 'INVALID_BRIEF_ID', error: 'Brief id is required' }
      }
      const rawBlockId = typeof blockIdOrOpts === 'string'
        ? blockIdOrOpts
        : (blockIdOrOpts && typeof blockIdOrOpts === 'object' ? blockIdOrOpts.blockId : '')
      const cleanBlockId = typeof rawBlockId === 'string' ? rawBlockId.trim() : ''
      if (!cleanBlockId || !NOTE_TOKEN_RE.test(cleanBlockId)) {
        return { ok: false, code: 'INVALID_BLOCK_ID', error: 'Valid blockId is required' }
      }
      if (!USER_NOTE_BLOCK_ID_RE.test(cleanBlockId)) {
        return {
          ok: false,
          code: 'PROTECTED_BLOCK',
          error: 'Only user-added user-note-* cards can be removed',
        }
      }
      const existingIdx = items.findIndex(item => item.id === id)
      if (existingIdx < 0) {
        return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` }
      }
      const existing = items[existingIdx]
      const currentBlocks = Array.isArray(existing.blocks) ? existing.blocks : []
      const targetIdx = currentBlocks.findIndex(b => b?.id === cleanBlockId)
      if (targetIdx < 0) {
        return { ok: false, code: 'BLOCK_NOT_FOUND', error: `User note card '${publicText(cleanBlockId, 120)}' not found` }
      }
      const remainingBlocks = currentBlocks
        .filter((_, idx) => idx !== targetIdx)
        .map(b => structuredClone(b))
      if (remainingBlocks.length === 0) {
        return {
          ok: false,
          code: 'CANNOT_REMOVE_LAST_BLOCK',
          error: 'Brief must retain at least one block',
        }
      }

      const removedNodeId = `sb-${existing.id}-${cleanBlockId}`
      const ts = nextMonotonicTs(existing)
      const candidate = structuredClone(existing)
      candidate.blocks = remainingBlocks
      if (Array.isArray(candidate.userNotes) && candidate.userNotes.length > 0) {
        const filteredNotes = []
        for (const note of candidate.userNotes) {
          if (
            note.nodeId === removedNodeId
            || note.blockId === cleanBlockId
            || (!note.nodeId && !note.blockId && note.blockIndex === targetIdx)
          ) {
            continue
          }
          const copy = { ...note }
          if (Number.isSafeInteger(copy.blockIndex) && copy.blockIndex > targetIdx) {
            copy.blockIndex -= 1
          }
          filteredNotes.push(copy)
        }
        const normalizedNotes = normalizeBriefUserNotes(filteredNotes, { now: ts })
        if (normalizedNotes.length > 0) candidate.userNotes = normalizedNotes
        else delete candidate.userNotes
      }
      candidate.updatedAt = ts

      const checked = validateVisualBrief(candidate, { now: ts, assignId: false })
      if (!checked.ok) {
        return { ok: false, code: 'INVALID_BRIEF', error: 'Failed to remove user card', errors: checked.errors }
      }
      checked.brief.createdAt = existing.createdAt
      checked.brief.updatedAt = ts
      items[existingIdx] = checked.brief
      seq += 1
      persistToDisk()

      const userNotes = Array.isArray(checked.brief.userNotes) ? checked.brief.userNotes : []
      return {
        ok: true,
        brief: structuredClone(checked.brief),
        removedBlockId: cleanBlockId,
        removedNodeId,
        userNotes: structuredClone(userNotes),
        userNotesCount: userNotes.length,
        seq,
      }
      })
    },

    updateBrief(id, patch = {}) {
      return withMutationLock(() => {
      if (typeof id !== 'string' || !id) {
        return { ok: false, code: 'INVALID_BRIEF_ID', error: 'Brief id is required' }
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, code: 'INVALID_BRIEF_PATCH', error: 'Update patch must be a JSON object' }
      }
      patch = sanitizeWellFormed(patch)
      const existingIdx = items.findIndex(item => item.id === id)
      if (existingIdx < 0) {
        return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${publicText(id, 120)}' not found` }
      }
      const existing = items[existingIdx]
      const ts = nextMonotonicTs(existing)

      let nextCandidate = structuredClone(existing)

      if (typeof patch.markdown === 'string' && patch.markdown.trim() && !Array.isArray(patch.blocks)) {
        const mdRes = markdownToVisualBrief(patch.markdown, {
          title: typeof patch.title === 'string' ? patch.title : existing.title,
          subtitle: typeof patch.subtitle === 'string' ? patch.subtitle : (existing.subtitle || ''),
          layout: typeof patch.layout === 'string' ? patch.layout : existing.layout,
          displayMode: typeof patch.displayMode === 'string' ? patch.displayMode : existing.displayMode,
          accent: typeof patch.accent === 'string' ? patch.accent : existing.accent,
          source: patch.source || existing.source,
          tags: Array.isArray(patch.tags) ? patch.tags : (existing.tags || []),
          autoSteps: patch.autoSteps !== false,
          now: ts,
        })
        if (!mdRes.ok) {
          return { ok: false, code: 'INVALID_BRIEF', error: 'Visual Brief markdown conversion failed', errors: mdRes.errors }
        }
        nextCandidate = {
          ...mdRes.brief,
          id: existing.id,
          ...(Array.isArray(existing.userNotes) && existing.userNotes.length ? { userNotes: structuredClone(existing.userNotes) } : {}),
          createdAt: existing.createdAt,
          updatedAt: ts,
        }
      } else {
        for (const field of ['title', 'subtitle', 'summary', 'layout', 'accent', 'displayMode', 'source', 'tags', 'steps', 'userNotes']) {
          if (Object.hasOwn(patch, field) && patch[field] !== undefined) {
            nextCandidate[field] = patch[field]
          }
        }
        if (Array.isArray(patch.blocks)) {
          nextCandidate.blocks = patch.blocks
        }
        if (Array.isArray(patch.appendBlocks) && patch.appendBlocks.length > 0) {
          nextCandidate.blocks = [
            ...(Array.isArray(nextCandidate.blocks) ? nextCandidate.blocks : []),
            ...patch.appendBlocks,
          ].slice(0, VISUAL_BRIEF_LIMITS.maxBlocks)
        }
        nextCandidate.id = existing.id
        nextCandidate.createdAt = existing.createdAt
        nextCandidate.updatedAt = ts
      }

      const checked = validateVisualBrief(nextCandidate, { now: ts, assignId: false })
      if (!checked.ok) {
        return { ok: false, code: 'INVALID_BRIEF', error: 'Visual Brief update validation failed', errors: checked.errors }
      }
      checked.brief = sanitizeWellFormed(checked.brief)
      checked.brief.createdAt = existing.createdAt
      checked.brief.updatedAt = ts

      items.splice(existingIdx, 1)
      items.unshift(checked.brief)
      seq += 1
      persistToDisk()
      return {
        ok: true,
        brief: structuredClone(checked.brief),
        warnings: checked.warnings,
        seq,
      }
      })
    },

    clear() {
      return withMutationLock(() => {
        const count = items.length
        if (!count) return 0
        items = []
        seq += 1
        persistToDisk()
        return count
      })
    },

    stats() {
      syncFromDiskIfChanged()
      return { count: items.length, maxBriefs: cap, seq }
    },
  }
}
