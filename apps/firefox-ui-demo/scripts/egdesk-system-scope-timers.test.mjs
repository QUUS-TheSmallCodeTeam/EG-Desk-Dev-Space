// Round j: modules read with ChromeUtils.importESModule (no { global: 'current' }) run in Firefox's system scope, which has no setTimeout,
// clearTimeout, setInterval or requestAnimationFrame. Two features failed on that in the isolated real window while their node tests
// passed (node has the globals): EGDeskMembrainOntology's job poll and EGDeskCardSleep's wake frame. This keeps the whole class out.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { systemTimers, setSystemTimeout, clearSystemTimeout } from '../overlay/resources/EGDeskSystemTimer.sys.mjs'

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const resources = path.join(app, 'overlay', 'resources')
const walk = dir => readdirSync(dir).flatMap(name => {
  const full = path.join(dir, name)
  return statSync(full).isDirectory() ? walk(full) : [full]
})
const sources = [...walk(path.join(app, 'overlay', 'JS')).filter(f => f.endsWith('.uc.js')), ...walk(resources).filter(f => /\.m?js$/.test(f))]
const IMPORT = /ChromeUtils\.importESModule\(\s*['"]chrome:\/\/userchrome\/content\/([\w/.-]+\.sys\.mjs)['"]\s*(,\s*\{[^}]*\})?\s*\)/g
const STATIC = /^\s*import\s+[^'"]*from\s+['"](\.\/[\w/.-]+\.sys\.mjs)['"]/gm
const BARE = /(^|[^.\w$])(setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame)\s*\(/m
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1')

function systemScopeModules() {
  const found = new Set()
  for (const file of sources) {
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) if (!(m[2] && /global/.test(m[2]))) found.add(m[1])
  }
  const queue = [...found]
  while (queue.length) {
    const name = queue.pop()
    const file = path.join(resources, name)
    if (!existsSync(file)) continue
    for (const m of readFileSync(file, 'utf8').matchAll(STATIC)) {
      const next = path.normalize(path.join(path.dirname(name), m[1]))
      if (!found.has(next)) { found.add(next); queue.push(next) }
    }
  }
  return [...found].filter(name => existsSync(path.join(resources, name))).sort()
}

test('no module read in the system scope calls a bare timer (it would throw in Firefox, not in node)', () => {
  const modules = systemScopeModules()
  assert.ok(modules.length > 50, `found ${modules.length} system-scope modules`)
  assert.ok(modules.includes('EGDeskMembrainOntology.sys.mjs') && modules.includes('EGDeskCardSleep.sys.mjs'))
  const offenders = modules.filter(name => BARE.test(withoutComments(readFileSync(path.join(resources, name), 'utf8'))))
  assert.deepEqual(offenders, [])
})

test('the shared system timer: the scope\'s own timers, else Timer.sys.mjs, else a throw the caller can catch', () => {
  const native = systemTimers()
  assert.equal(typeof native.setTimeout, 'function')
  const waited = []
  const fromModule = systemTimers({ ChromeUtils: { importESModule: url => (url === 'resource://gre/modules/Timer.sys.mjs'
    ? { setTimeout: (fn, ms) => { waited.push(ms); return 3 }, clearTimeout: id => waited.push(`clear ${id}`) } : null) } })
  assert.equal(fromModule.setTimeout(() => {}, 150), 3)
  fromModule.clearTimeout(3)
  assert.deepEqual(waited, [150, 'clear 3'])
  assert.equal(systemTimers({}), null)
  const id = setSystemTimeout(() => {}, 1)
  clearSystemTimeout(id)
})
