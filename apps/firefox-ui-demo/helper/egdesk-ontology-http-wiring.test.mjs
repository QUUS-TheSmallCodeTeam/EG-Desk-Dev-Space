// Round p (Main): the ontology HTTP handler factory forwards a list of names to handleOntologyHttp. A name forwarded but not declared in the factory's own
// parameters is a ReferenceError on the first request, which took the whole bridge down in a real window (lane MEMSHOW forwarded memoryShowTalk undeclared).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createOntologyHttpHandler } from './egdesk-ontology-http.mjs'

const src = readFileSync(new URL('./egdesk-ontology-http.mjs', import.meta.url), 'utf8')

test('every name the factory forwards to handleOntologyHttp is one of its own parameters', () => {
  const lines = src.split('\n')
  const i = lines.findIndex(line => line.startsWith('export function createOntologyHttpHandler('))
  assert.ok(i >= 0)
  const declared = new Set([...lines[i].matchAll(/([A-Za-z_$][\w$]*)\s*(?:=|,|\})/g)].map(m => m[1]))
  const call = lines[i + 1].slice(lines[i + 1].indexOf('handleOntologyHttp(req, url, {') + 'handleOntologyHttp(req, url, {'.length)
  const forwarded = call.slice(0, call.indexOf('send:')).split(',').map(part => part.trim()).filter(Boolean)
  assert.ok(forwarded.length >= 10, 'the forwarded list was read')
  for (const name of forwarded) assert.ok(declared.has(name), `forwarded but not declared: ${name}`)
})

test('the real factory answers a request without throwing (an unknown route is a clean 404, not a crash)', async () => {
  const handler = createOntologyHttpHandler({ binding: () => null, store: () => null, runtime: null })
  let status = null
  const res = { writeHead (code) { status = code; return this }, setHeader () {}, end () {}, headersSent: false }
  const req = { method: 'GET', headers: {}, url: '/ontology/not-a-route', on () {}, socket: {} }
  await assert.doesNotReject(async () => { await handler(req, res, new URL('http://127.0.0.1/ontology/not-a-route')) })
  assert.ok(status === null || status >= 400, 'an unknown route is answered as an error, never by a crash')
})
