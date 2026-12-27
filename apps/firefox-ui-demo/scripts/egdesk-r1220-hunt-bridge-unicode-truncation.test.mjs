import test from 'node:test'
import assert from 'node:assert/strict'

import { sanitizeGuidanceText } from '../helper/egdesk-mcp-core.mjs'

test('sanitizeGuidanceText never returns a lone UTF-16 surrogate when truncating astral characters', () => {
  const raw = `${'a'.repeat(199)}😀tail`
  const out = sanitizeGuidanceText(raw, 200)
  assert.ok(out.length <= 200)
  assert.equal(out.isWellFormed(), true, `expected well-formed string, got trailing unit 0x${out.charCodeAt(out.length - 1).toString(16)}`)
  assert.equal(out, 'a'.repeat(199))

  const shortRaw = `${'가'.repeat(119)}😀extra`
  const shortOut = sanitizeGuidanceText(shortRaw, 120)
  assert.ok(shortOut.length <= 120)
  assert.equal(shortOut.isWellFormed(), true)
  assert.equal(shortOut, '가'.repeat(119))
})
