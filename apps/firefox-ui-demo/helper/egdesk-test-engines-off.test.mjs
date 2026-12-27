// A test that starts the real bridge must not wake the person's own engines. On 2026-12-24 tests run by hand started the person's Antigravity command
// line: they had written EGDESK_ANTIGRAVITY, a name nothing reads, where EGDESK_ENGINE_ANTIGRAVITY turns that engine off (and EGDESK_AGY_BIN names its file).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ANTIGRAVITY_ENGINE_FLAG } from './antigravity-engine-auth.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const tests = [HERE, path.join(HERE, '..', 'scripts')].flatMap(dir => readdirSync(dir).filter(name => name.endsWith('.test.mjs')).map(name => path.join(dir, name)))

test('tests turn Antigravity off by the name the bridge reads', () => {
  assert.equal(ANTIGRAVITY_ENGINE_FLAG, 'EGDESK_ENGINE_ANTIGRAVITY')
  const unread = new RegExp(['EGDESK', 'ANTIGRAVITY'].join('_') + '(?:_BIN)?\\s*(?::|=(?!=))')
  assert.deepEqual(tests.filter(file => unread.test(readFileSync(file, 'utf8'))).map(file => path.basename(file)), [])
})

test('a test that starts the bridge with this shell\'s own settings turns all three engines off', () => {
  const open = tests.filter(file => {
    const text = readFileSync(file, 'utf8')
    if (!/\.\.\.process\.env\b/.test(text) || !/spawn\([^)]*(?:BRIDGE_SCRIPT|bridgePath|bridgeEntry|codex-bridge-server)/.test(text)) return false
    return !['EGDESK_CODEX_BIN', 'EGDESK_CLAUDE_BIN'].every(name => new RegExp(`${name}\\s*[:=]`).test(text)) || !/EGDESK_(?:ENGINE_ANTIGRAVITY|AGY_BIN)\s*[:=]/.test(text)
  })
  assert.deepEqual(open.map(file => path.basename(file)), [])
})
