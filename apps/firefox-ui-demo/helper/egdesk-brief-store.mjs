// Bounded Visual Brief store with optional atomic JSON persistence under
// <dataDir>/briefs/visual-briefs.json. Never stores secrets or unvalidated HTML;
// every persisted entry passes through validateVisualBrief().

import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { VISUAL_BRIEF_CHECK_STATUSES, summarizeVisualBrief, validateVisualBrief } from './egdesk-brief-schema.mjs'

export const DEFAULT_MAX_BRIEFS = 40

export function createVisualBriefStore({
  dataDir = null,
  maxBriefs = DEFAULT_MAX_BRIEFS,
  now = () => Date.now(),
} = {}) {
  const cap = Number.isSafeInteger(maxBriefs) && maxBriefs > 0 ? Math.min(maxBriefs, 200) : DEFAULT_MAX_BRIEFS
  const filePath = typeof dataDir === 'string' && dataDir.trim()
    ? path.join(dataDir, 'briefs', 'visual-briefs.json')
    : null

  /** Ordered newest-first list of normalized Visual Brief objects. */
  let items = []
  let seq = 0

  function loadFromDisk() {
    if (!filePath) return
    try {
      const raw = readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.briefs)) return
      const loaded = []
      const seen = new Set()
      for (const candidate of parsed.briefs.slice(0, cap)) {
        const res = validateVisualBrief(candidate, { now: candidate?.createdAt || now(), assignId: false })
        if (!res.ok || seen.has(res.brief.id)) continue
        seen.add(res.brief.id)
        loaded.push(res.brief)
      }
      items = loaded
      seq = Number.isSafeInteger(parsed.seq) && parsed.seq >= 0 ? parsed.seq : loaded.length
    } catch {
      // Missing or corrupted file starts cleanly empty; never crash bridge boot.
    }
  }

  function persistToDisk() {
    if (!filePath) return
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
    try {
      const dir = path.dirname(filePath)
      mkdirSync(dir, { recursive: true })
      const payload = JSON.stringify({ version: 2, seq, briefs: items }, null, 2)
      writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, filePath)
    } catch {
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
      const ts = now()
      const res = validateVisualBrief(rawInput, { now: ts, assignId: true })
      if (!res.ok) return { ok: false, errors: res.errors }

      const brief = res.brief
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
    },

    latest() {
      return items.length > 0 ? structuredClone(items[0]) : null
    },

    get(id) {
      if (typeof id !== 'string' || !id) return null
      const found = items.find(item => item.id === id)
      return found ? structuredClone(found) : null
    },

    list({ limit = 20, full = false } = {}) {
      const n = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, cap) : 20
      const slice = items.slice(0, n)
      return full ? slice.map(item => structuredClone(item)) : slice.map(summarizeVisualBrief)
    },

    dismiss(id) {
      if (typeof id !== 'string' || !id) return false
      const idx = items.findIndex(item => item.id === id)
      if (idx < 0) return false
      items.splice(idx, 1)
      seq += 1
      persistToDisk()
      return true
    },

    updateChecklistItem(id, { blockId, itemIndex, status } = {}) {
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
        return { ok: false, code: 'BRIEF_NOT_FOUND', error: `Brief '${id}' not found` }
      }
      const block = (brief.blocks || []).find(b => b.id === blockId && b.type === 'checklist' && b.variant !== 'matrix')
      if (!block || !Array.isArray(block.items) || itemIndex >= block.items.length) {
        return { ok: false, code: 'CHECKLIST_ITEM_NOT_FOUND', error: `Checklist item ${blockId}[${itemIndex}] not found` }
      }
      block.items[itemIndex] = { ...block.items[itemIndex], status }
      brief.updatedAt = now()
      seq += 1
      persistToDisk()
      return { ok: true, brief: structuredClone(brief), seq }
    },

    clear() {
      const count = items.length
      if (!count) return 0
      items = []
      seq += 1
      persistToDisk()
      return count
    },

    stats() {
      return { count: items.length, maxBriefs: cap, seq }
    },
  }
}
