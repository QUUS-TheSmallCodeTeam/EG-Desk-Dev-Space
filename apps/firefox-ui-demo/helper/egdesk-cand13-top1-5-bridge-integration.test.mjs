// The five newest pieces of work and the ones about conversations and memory, together in the real bridge process: documents in the chat, a Board room with three
// engines, browser procedures that shorten themselves, the desk's writing tools, sign-ins in the background, the list by Agent with its projects, search and
// reminders, and the memory's upkeep. Every bridge here has its own home, data folder, Firefox profile folder and free loopback ports, and small stand-in programs
// for Codex, Claude and Antigravity: nothing reaches a running EG-Desk, a real engine, a model or the network, and no window is opened.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateRawSync } from 'node:zlib'
import { prepareOntologyProfileBinding } from './egdesk-ontology-http.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const POSIX = { skip: process.platform === 'win32', timeout: 180_000 }
const FLAGS = ['EGDESK_MULTIMODAL_DOCS', 'EGDESK_BOARD_MULTI_COLLAB', 'EGDESK_BROWSER_PROCEDURE_AUTO', 'EGDESK_DESK_AUTHORING_PLUS', 'EGDESK_BROWSER_BACKGROUND_LIVE', 'EGDESK_AGENT_CHAT_LIST', 'EGDESK_AGENT_PROJECTS',
  'EGDESK_AGENT_MULTI_SEARCH', 'EGDESK_AGENT_REMINDERS', 'EGDESK_MEMORY_UPKEEP']
const ON = Object.fromEntries(FLAGS.map(flag => [flag, 'on']))
const KEYS = ['multimodalDocs', 'boardMultiCollab', 'browserProcedureAuto', 'deskAuthoringPlus', 'browserBackgroundLive', 'agentChatList', 'agentProjects', 'agentMultiSearch', 'agentReminders', 'memoryUpkeep']
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const SCHEMA = path.join(HERE, '..', 'scripts', 'real-engine', 'fixtures', 'native-schema-0.180.0')

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
async function until(fn, ms, what) {
  for (const start = Date.now(); ;) {
    const got = await fn()
    if (got) return got
    if (Date.now() - start > ms) assert.fail(`waited ${ms} ms for ${what()}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

// ---- the three stand-in programs ----
// Each answers what the bridge asks it when it starts, reads the sources it was told of the way its real program does, and writes down everything it was given.
const HEAD = log => `#!${process.execPath}
const { appendFileSync, cpSync } = require('node:fs'), argv = process.argv.slice(2)
const note = row => appendFileSync(${JSON.stringify(log)}, JSON.stringify(row) + '\\n')
const say = text => { console.log(text); process.exit(0) }
const sourcesIn = text => { try { return JSON.parse(text).captures.map(row => row.sourceId) } catch { return [] } }
// EG-Desk gives an engine one tool: called with nothing it tells how to go on and gives a token, and with that the sources are read.
async function readAll(sources, call) {
  const read = []
  if (!sources.length) return read
  const { sessionToken } = JSON.parse(await call({}))
  for (const snapshotId of sources) read.push(await call({ action: 'egdesk_read_source', args: { snapshotId, intent: 'Read the selected source' }, sessionToken }))
  return read
}
const lines = use => { let left = ''; process.stdin.setEncoding('utf8').on('data', chunk => { left += chunk; for (let at; (at = left.indexOf('\\n')) >= 0; left = left.slice(at + 1)) if (left.slice(0, at).trim()) use(JSON.parse(left.slice(0, at))) }).on('end', () => process.exit(0)) }
`
const CODEX = log => `${HEAD(log)}
if (argv[0] === '--version') say('codex-cli 0.180.0')
if (argv[0] === 'app-server' && argv[1] === 'generate-json-schema') { cpSync(${JSON.stringify(SCHEMA)}, argv[argv.indexOf('--out') + 1], { recursive: true }); process.exit(0) }
if (argv[0] !== 'app-server' || !argv.includes('--listen')) process.exit(1)
const { createHash } = require('node:crypto')
let count = 0
const waiting = new Map()
const simple = { initialize: { userAgent: 'codex_cli/0.180.0' }, getAuthStatus: { authMethod: 'chatgpt' }, 'account/read': { account: { type: 'chatgpt', email: 'board-test\x40example.com', planType: 'plus' }, requiresOpenaiAuth: true }, 'config/read': { config: {}, layers: [] }, 'model/list': { data: [], nextCursor: null }, 'thread/unsubscribe': { status: 'unsubscribed' } }
function serve(send) {
  const ask = (method, params) => new Promise(resolve => { const id = 'ask-' + ++count; waiting.set(id, resolve); send({ id, method, params }) })
  async function turn({ threadId, input, additionalContext }, turnId) {
    send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { modelContextWindow: 258400, last: { totalTokens: 9000 }, total: { totalTokens: 9000 } } } })
    const read = await readAll(sourcesIn(additionalContext?.egdesk_context?.value), async given => (await ask('item/tool/call', { threadId, turnId, callId: 'call-' + ++count, tool: 'egdesk', arguments: given })).contentItems[0].text)
    note({ engine: 'codex', threadId, told: JSON.stringify([input, additionalContext ?? null]), read })
    send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'say-' + ++count, type: 'agentMessage', phase: 'final_answer', text: '코덱스가 읽었어요.' } } })
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } })
  }
  return message => {
    if (message.method === undefined) { waiting.get(message.id)?.(message.result ?? message.error); waiting.delete(message.id); return }
    if (message.id === undefined) return
    const { method, params } = message, reply = result => send({ id: message.id, result })
    if (method === 'thread/start') return reply({ thread: { id: 'codex-thread-' + ++count, turns: [] }, cwd: params.cwd ?? process.cwd(), model: 'stand-in' })
    if (method === 'thread/resume') return reply({ thread: { id: params.threadId, turns: [] }, cwd: params.cwd ?? process.cwd(), model: 'stand-in' })
    if (method === 'thread/delete') note({ engine: 'codex', deleted: params.threadId })
    if (method !== 'turn/start') return reply(simple[method] ?? {})
    const id = 'codex-turn-' + ++count
    reply({ turn: { id, status: 'inProgress', items: [] } })
    setTimeout(() => turn(params, id), 20)
  }
}
require('node:http').createServer().on('upgrade', (request, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\\r\\n\\r\\n')
  const use = serve(message => {
    const body = Buffer.from(JSON.stringify(message)), head = Buffer.alloc(body.length < 126 ? 2 : body.length < 65536 ? 4 : 10)
    head[0] = 129
    if (head.length === 2) head[1] = body.length
    else if (head.length === 4) { head[1] = 126; head.writeUInt16BE(body.length, 2) } else { head[1] = 127; head.writeBigUInt64BE(BigInt(body.length), 2) }
    socket.write(Buffer.concat([head, body]))
  })
  let left = Buffer.alloc(0), words = []
  socket.on('error', () => {}).on('data', chunk => {
    for (left = Buffer.concat([left, chunk]); left.length >= 2;) {
      const short = left[1] & 127, at = short === 126 ? 4 : short === 127 ? 10 : 2
      if (left.length < at) return
      const size = short === 126 ? left.readUInt16BE(2) : short === 127 ? Number(left.readBigUInt64BE(2)) : short, end = at + 4 + size
      if (left.length < end) return
      const mask = left.subarray(at, at + 4), data = Buffer.from(left.subarray(at + 4, end))
      for (let i = 0; i < size; i++) data[i] ^= mask[i % 4]
      const op = left[0] & 15, last = left[0] >= 128
      left = left.subarray(end)
      if (op > 1) continue
      words.push(data)
      if (last) { const text = Buffer.concat(words).toString(); words = []; use(JSON.parse(text)) }
    }
  })
}).listen(Number(new URL(argv[argv.indexOf('--listen') + 1]).port), '127.0.0.1')
process.on('SIGTERM', () => process.exit(0))
const bridge = process.ppid
setInterval(() => { if (process.ppid !== bridge) process.exit(0) }, 500) // it has no line to the bridge that would close with it
`
const CLAUDE = log => `${HEAD(log)}
if (argv[0] === '--version') say('2.1.300 (Claude Code)')
if (argv[0] === 'auth') say(JSON.stringify({ loggedIn: true, authMethod: 'claudeai', email: 'board-test\x40example.com', subscriptionType: 'max' }))
const session_id = argv.find(arg => /^--(session-id|resume)=/.test(arg)).split('=')[1], waiting = new Map()
const send = message => process.stdout.write(JSON.stringify(message) + '\\n')
let count = 0
const ask = request => new Promise(resolve => { const request_id = 'ask-' + ++count; waiting.set(request_id, resolve); send({ type: 'control_request', request_id, request }) })
async function turn(content) {
  const told = typeof content === 'string' ? content : content.map(block => block.text ?? '').join('\\n'), head = '[EG-Desk context: egdesk_context]\\n'
  send({ type: 'system', subtype: 'init', session_id, model: 'stand-in', cwd: process.cwd(), claude_code_version: '2.1.300', permissionMode: 'manual', apiKeySource: 'none', tools: ['Read', 'mcp__egdesk__egdesk'], mcp_servers: [{ name: 'egdesk', status: 'connected' }], capabilities: ['interrupt_receipt_v1'] })
  const sources = typeof content === 'string' ? null : content.find(block => block.text?.startsWith(head))
  const read = await readAll(sources ? sourcesIn(sources.text.slice(head.length)) : [], async given => (await ask({ subtype: 'mcp_message', server_name: 'egdesk', message: { jsonrpc: '2.0', id: ++count, method: 'tools/call', params: { name: 'egdesk', arguments: given } } })).response.mcp_response.result.content[0].text)
  note({ engine: 'claude', threadId: session_id, told, read })
  const text = '클로드가 읽었어요.', id = 'msg-' + ++count, event = body => send({ type: 'stream_event', session_id, parent_tool_use_id: null, event: body })
  event({ type: 'message_start', message: { id } })
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
  send({ type: 'assistant', session_id, parent_tool_use_id: null, message: { id, role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 3, output_tokens: 1 } } })
  event({ type: 'content_block_stop', index: 0 })
  send({ type: 'result', subtype: 'success', is_error: false, session_id, result: text, duration_ms: 12, usage: { input_tokens: 3, output_tokens: 1 } })
}
lines(message => {
  if (message.type === 'control_response') { waiting.get(message.response.request_id)?.(message.response); waiting.delete(message.response.request_id) }
  else if (message.type === 'control_request') send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } })
  else if (message.type === 'user') turn(message.message.content)
})
`
const ANTIGRAVITY = log => `${HEAD(log)}
if (argv[0] === '--version') say('1.5.24')
if (argv[0] === 'models') say('stand-in-model  Stand-in model')
if (argv[0] !== 'acp') process.exit(1)
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
lines(({ id, method, params }) => {
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } })
  if (method === 'session/new') return send({ id, result: { sessionId: 'agy-' + process.pid } })
  if (method === 'session/prompt') {
    note({ engine: 'antigravity', threadId: params.sessionId, told: params.prompt.map(block => block.text ?? '').join('\\n'), read: [] })
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '안티그래비티가 읽었어요.' } } } })
    return send({ id, result: { stopReason: 'end_turn' } })
  }
  if (id !== undefined) send({ id, result: {} })
})
`
// The launcher as the ChatGPT app has it: the bridge asks for the engine's schema only through a program it knows.
const LAUNCHER = `#!/bin/sh
set -eu
entry="$0"
while [ -L "$entry" ]; do
  parent=$(CDPATH= cd -P -- "$(dirname -- "$entry")" && pwd)
  entry=$(readlink "$entry")
  case "$entry" in /*) ;; *) entry="$parent/$entry" ;; esac
done
bin_dir=$(CDPATH= cd -P -- "$(dirname -- "$entry")" && pwd)
exec "$bin_dir/../CodexCLI.app/Contents/MacOS/codex" "$@"
`

// ---- one desk ----
function place(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-cand13-')))
  const closing = []
  t.after(async () => { for (const close of closing) await close(); rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }) })
  const at = Object.fromEntries(['home', 'data', 'tmp', 'profile', 'desk', 'engines/bin', 'engines/CodexCLI.app/Contents/MacOS'].map(name => { const folder = path.join(dir, name); mkdirSync(folder, { recursive: true, mode: 0o700 }); return [name, folder] }))
  writeFileSync(path.join(at.profile, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 })
  const log = path.join(dir, 'given.jsonl'), program = (file, text) => { const target = path.join(dir, 'engines', file); writeFileSync(target, text, { mode: 0o755 }); return target }
  program('CodexCLI.app/Contents/MacOS/codex', CODEX(log))
  return { ...at, dir, closing, binding: prepareOntologyProfileBinding({ profilePath: at.profile, dataDir: at.data }),
    programs: { EGDESK_CODEX_BIN: program('bin/codex', LAUNCHER), EGDESK_CLAUDE_BIN: program('bin/claude', CLAUDE(log)), EGDESK_AGY_BIN: program('bin/agy', ANTIGRAVITY(log)), EGDESK_SCREEN_RECORDER_BIN: program('bin/recorder', '#!/bin/sh\nexit 0\n') },
    /** Everything the engines were given, in order. */
    given: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []),
    file(name, bytes) { const file = path.join(at.desk, name); mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, bytes); return file } }
}

async function bridge(t, at, flags) {
  const port = await freePort(), base = `http://127.0.0.1:${port}`
  const env = { PATH: '/usr/bin:/bin', HOME: at.home, TMPDIR: at.tmp, EGDESK_DATA_DIR: at.data, EGDESK_FIREFOX_PROFILE: at.profile, EGDESK_FIREFOX_BIN: '/nonexistent', EGDESK_CONTEXT_ROOTS: at.tmp, EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(await freePort()), ...at.programs, ...flags }
  const child = spawn(process.execPath, [path.join(HERE, 'codex-bridge-server.mjs')], { cwd: path.join(HERE, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = '', ended = null
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  const exited = new Promise(resolve => child.once('exit', (code, signal) => { ended = { code, signal }; resolve(ended) }))
  // A test that failed half way: the bridge is asked to end, so that it ends its engines too, and only then made to.
  at.closing.push(async () => {
    if (ended) return
    child.kill('SIGTERM')
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 10_000).unref())])
    if (!ended) { child.kill('SIGKILL'); await exited }
  })
  await until(() => ended || out.includes(`listening on ${base}`), 30_000, () => `the bridge; ${err.slice(-400)}`)
  assert.equal(ended, null, err.slice(-600))
  const ask = async (route, body, headers = {}, method = body === undefined ? 'GET' : 'POST') => {
    const res = await fetch(base + route, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { 'x-egdesk-ontology-profile': at.binding.profileId, 'x-egdesk-ontology-token': at.binding.token, 'content-type': 'application/json', connection: 'close', ...headers } })
    const text = await res.text()
    return [res.status, text ? JSON.parse(text) : null]
  }
  const ok = async (...args) => { const [status, body] = await ask(...args); assert.ok(status < 300, `${args[0]} ${status} ${JSON.stringify(body)}`); return body }
  return { base, ask, ok, stderr: () => err, capabilities: async () => (await ok('/v1/state')).capabilities, async stop() { child.kill('SIGTERM'); await until(() => ended, 20_000, () => `the end; ${err.slice(-400)}`); return ended } }
}

// ---- documents made by hand ----
function zip(files) {
  const parts = [], central = []
  let at = 0
  for (const [name, text] of Object.entries(files)) {
    const plain = Buffer.from(text), body = deflateRawSync(plain), label = Buffer.from(name), head = Buffer.alloc(30), row = Buffer.alloc(46)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8); head.writeUInt32LE(crc32(plain), 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(plain.length, 22); head.writeUInt16LE(label.length, 26)
    row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(20, 4); row.writeUInt16LE(20, 6); row.writeUInt16LE(8, 10); row.writeUInt32LE(crc32(plain), 16); row.writeUInt32LE(body.length, 20); row.writeUInt32LE(plain.length, 24); row.writeUInt16LE(label.length, 28); row.writeUInt32LE(at, 42)
    parts.push(head, label, body); central.push(row, label)
    at += 30 + label.length + body.length
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(files).length
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, directory, end])
}
const paragraph = text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const docx = lines => zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${lines.map(line => (Array.isArray(line)
  ? `<w:tbl><w:tr>${line.map(cell => `<w:tc>${paragraph(cell)}</w:tc>`).join('')}</w:tr></w:tbl>` : paragraph(line))).join('')}</w:body></w:document>` })
const xlsx = rows => zip({ '[Content_Types].xml': '<Types/>',
  'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="견적내역" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((cell, c) => `<c r="${'ABC'[c]}${r + 1}" t="inlineStr"><is><t>${cell}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>` })
const hwpx = lines => zip({ mimetype: 'application/hwp+zip',
  'Contents/content.hpf': '<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="s0" href="Contents/section0.xml"/></opf:manifest><opf:spine><opf:itemref idref="s0"/></opf:spine></opf:package>',
  'Contents/section0.xml': `<hs:sec xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section">${lines.map(line => `<hp:p id="0"><hp:run charPrIDRef="0"><hp:t>${line}</hp:t></hp:run></hp:p>`).join('')}</hs:sec>` })

/** Latin words, one line a page: enough for a program that reads PDF files. */
function pdf(lines) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, n) => `${4 + n * 2} 0 R`).join(' ')}] /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', ...lines.flatMap((line, n) => { const show = `BT /F1 12 Tf 50 780 Td (${line}) Tj ET`; return [`<< /Type /Page /Parent 2 0 R /Contents ${5 + n * 2} 0 R >>`, `<< /Length ${show.length} >>\nstream\n${show}\nendstream`] })]
  let text = '%PDF-1.4\n'
  const offsets = objects.map((object, n) => { const start = text.length; text += `${n + 1} 0 obj\n${object}\nendobj\n`; return start }), end = text.length, size = objects.length + 1
  return Buffer.from(`${text}xref\n0 ${size}\n0000000000 65535 f \n${offsets.map(start => `${String(start).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${end}\n%%EOF\n`)
}

// ---- a Board room with an Agent on each engine ----
const TEAM = [['지안', 'codex'], ['도윤', 'claude'], ['서연', 'antigravity']], ALL = '@지안 @도윤 @서연'
const states = ({ body }) => body.recipients.map(row => [row.label, row.status, row.code ?? null])
const denied = ({ body }) => Object.fromEntries(body.recipients.filter(row => row.deniedAttachments).map(row => [row.label, row.deniedAttachments]))
const TURNS = [['지안', 'started', null], ['도윤', 'deferred', 'BOARD_PEER_TURN_WAIT'], ['서연', 'deferred', 'BOARD_PEER_TURN_WAIT']] // one after another
const shared = told => { const head = '[EG-Desk context: egdesk_board_attachments]\n', at = told.indexOf(head); return at < 0 ? null : told.slice(at + head.length).split('\n').slice(0, 2) }
/** The sources one turn came with, as words: what its own tool read, or what was written into the message (Antigravity). */
const wordsOf = row => (row.engine === 'antigravity' ? JSON.parse(shared(row.told)?.[1] ?? '[]') : row.read.map(answer => JSON.parse(answer).content)).map(({ text }) => text)
async function room(at, w, { lead = null } = {}) {
  const clientThreadId = 'room-cand13', members = [{ kind: 'user', role: 'owner' }], ids = {}
  await until(async () => (await w.ok('/v1/state')).engines.filter(row => row.status === 'ready').length === 3, 30_000, () => 'three engines')
  for (const [name, engine] of TEAM) {
    const { id, revision } = await w.ok('/profiles', { body: { name, avatar: { kind: 'initial', value: name[0], color: '#49634f' }, role: '검토', personality: { tone: 'plain', traits: [], speechNotes: '' }, expertise: [], instructions: '', toolPreferences: [], model: { engine, modelId: null, effort: null } } })
    await w.ok(`/profiles/${id}/activate`, { revision, expectedActiveRevision: null })
    ids[name] = id
    members.push({ kind: 'agent', profileId: id, label: name, role: 'member' })
  }
  const files = async (route, body, headers) => (await w.ok(`/v1/files/${route}`, body, headers)).result
  const picker = { 'x-egdesk-picker-channel': (await files('picker/channel', {})).token }
  const choose = async (purpose, more) => (await files('picker/complete', { requestId: (await files('picker/begin', { purpose }, picker)).requestId, ...more }, picker)).selectionId
  const byPath = (file, id) => ({ id, kind: 'file', label: path.basename(file), capturedAt: 1, sourceRef: { kind: 'file', resourceId: file, path: file }, captureScope: { type: 'file' } })
  let sent = 0
  return { ids, clientThreadId, members, byPath,
    /** The person picks files for this room, as the native picker tells it. */
    pick: (files, room = clientThreadId) => Promise.all(files.map(async file => { const id = `in-${++sent}`; return { ...byPath(file, id), pickedFileId: await choose('chat-file', { absolutePath: file, clientThreadId: room, attachmentId: id }) } })),
    /** The person gives a folder to an Agent as its project. */
    entrust: async (name, folder) => (await files('projects/entrust', { agentId: ids[name], selectionId: await choose('folder', { absolutePath: folder }), title: path.basename(folder) }, picker)).projectId,
    withdraw: (name, projectId) => files('projects/withdraw', { agentId: ids[name], projectId }),
    /** A document open in a File card. */
    async card(file) {
      const { directoryId } = await files('roots', { selectionId: await choose('folder', { absolutePath: path.dirname(file) }) }, picker)
      const { id: fileId } = (await files('list', { directoryId })).entries.find(entry => entry.name === path.basename(file)), { sha256, diskRevision } = await files('read', { fileId })
      return { id: `card-${++sent}`, kind: 'file', label: path.basename(file), capturedAt: 1, sourceRef: { kind: 'file', resourceId: fileId, viewId: 'card-1' }, captureScope: { type: 'file' }, managedFileView: { fileId, mode: 'document', sha256, diskRevision } }
    },
    /** One message to the room, and what the engines were given for it once `turns` members have answered. A refused message is watched for a moment: nobody may start. */
    async send(message, boardAttachments = null, turns = 0, more = {}) {
      const before = at.given().length, given = () => at.given().slice(before)
      const [status, body] = await w.ask('/chat/board/send', { clientThreadId, requestId: `req-${++sent}`, members, message, ...(lead ? { profileId: ids[lead] } : {}), leadProfileId: lead && ids[lead], ...(boardAttachments ? { boardAttachments } : {}), ...more })
      if (turns) {
        await until(() => given().length >= turns, 15_000, () => `${turns} answers; ${given().length} came; ${JSON.stringify(body)}`)
        await until(async () => (await w.ok('/chat/state')).runs.every(run => ['completed', 'failed', 'interrupted'].includes(run.status)), 10_000, () => 'the answers to end')
      } else await new Promise(resolve => setTimeout(resolve, 300))
      assert.equal(given().length, turns, 'who was asked, and nobody else')
      return { status, body, given: given() }
    } }
}

const GETS = [['/v1/workflow/browser-awaits', { ok: true, awaits: [] }], ['/chat/reminders', { ok: true, reminders: [] }], ['/chat/history/search?agentId=direct:&q=%EA%B2%AC%EC%A0%81', { results: [], nextCursor: null, hasMore: false }],
  ['/ontology/upkeep/notices', { status: 'ok', notices: [] }], ['/ontology/upkeep/history', { status: 'ok', changes: [], pages: [] }], ['/ontology/upkeep/status', { status: 'ok', pending: 0, failed: 0, running: false, usable: true }],
  ['/v1/procedures/recordings', { recordings: [] }]]
const PROJECTS = ['agent', 'list', 'entrust', 'withdraw', 'rename', 'bind-room'].map(name => `/v1/files/projects/${name}`)
/** The places that belong to none of the new pieces, and answer the same with and without them. */
const always = async w => Object.fromEntries(await Promise.all(['/profiles', '/profiles/tool-presets', '/chat/history/threads', '/v1/boards', '/v1/desk/current', '/v1/no-such-place'].map(async route => [route, await w.ask(route)])))

test('all ten switches off: the bridge names none of them and has none of their addresses, whatever other word stands there', POSIX, async t => {
  const at = place(t), base = { EGDESK_BROWSER_PROCEDURES: 'on' } // the recorded procedures themselves, which came before
  const w = await bridge(t, at, base), before = await w.capabilities(), plain = await always(w)
  assert.deepEqual(KEYS.filter(key => key in before), [])
  const absent = async bridge => {
    for (const [route] of GETS) {
      const [status, body] = await bridge.ask(route)
      assert.deepEqual([status, body], [404, route.startsWith('/ontology/') ? { code: 'ONTOLOGY_ROUTE_NOT_FOUND', error: 'Unknown ontology endpoint' } : route.startsWith('/v1/procedures/') ? { status: 'not-found' } : { error: 'Not found' }], route)
    }
    for (const route of PROJECTS) assert.deepEqual(await bridge.ask(route, {}), [404, { ok: false, code: 'NOT_FOUND', error: 'Unknown file operation' }], route)
    for (const [route, body] of [['/chat/reminders/propose', { text: '내일 오전 9시에 알려 줘' }], ['/chat/rooms/project', { agentId: 'a', projectId: 'p' }]]) assert.equal((await bridge.ask(route, body))[0], 404, route)
  }
  await absent(w)
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  // Only the word on opens a switch.
  const words = ['', 'off', '0', 'false', '1', 'true', 'ON', 'yes', ' on', 'on '], other = await bridge(t, at, { ...base, ...Object.fromEntries(FLAGS.map((flag, n) => [flag, words[n]])) })
  assert.deepEqual(await other.capabilities(), before)
  await absent(other)
  assert.deepEqual(await always(other), plain)
  assert.deepEqual(await other.stop(), { code: 0, signal: null })
  assert.equal(w.stderr() + other.stderr(), '')
})

test('all ten switches on: the bridge starts, names every one of them and nothing else, every address answers, and without them the same data opens as before', POSIX, async t => {
  const at = place(t), base = { EGDESK_BROWSER_PROCEDURES: 'on' }
  const off = await bridge(t, at, base), before = await off.capabilities(), plain = await always(off)
  assert.deepEqual(await off.stop(), { code: 0, signal: null })
  const w = await bridge(t, at, { ...base, ...ON }), after = await w.capabilities()
  assert.deepEqual(Object.keys(after).filter(key => !(key in before)).sort(), [...KEYS].sort())
  for (const key of KEYS) assert.equal(after[key], true, key)
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([key]) => key in before)), before, 'what was there stays as it was')
  await until(async () => (await w.ok('/ontology/upkeep/status')).running === false, 10_000, () => 'the first upkeep')
  for (const [route, body] of GETS) assert.deepEqual(await w.ask(route), [200, body], route)
  assert.deepEqual(await w.ok('/v1/files/projects/list', {}), { ok: true, result: { projects: [] } })
  assert.equal((await w.ok('/chat/reminders/propose', { text: '내일 오전 9시에 견적서를 다시 봐 달라고 알려 줘', now: Date.UTC(2027, 0, 4, 3), tzOffsetMin: 540 })).ok, true)
  assert.deepEqual(await always(w), plain)
  const [status, health] = await until(async () => { const answer = await w.ask('/health'); return answer[1].appServerReady && answer }, 15_000, () => 'the engine to be ready')
  assert.deepEqual([status, health.appServerReady, health.chatStorageReady, health.profileStorageReady, health.deskStorageReady, health.ontology.ready], [200, true, true, true, true, true])
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  const again = await bridge(t, at, base)
  assert.deepEqual([await again.capabilities(), await always(again)], [before, plain])
  assert.deepEqual(await again.stop(), { code: 0, signal: null })
  assert.equal(off.stderr() + w.stderr() + again.stderr(), '')
  assert.deepEqual(at.given(), [], 'and no engine was asked anything')
})

test('a Board room with three engines: picked Word, Excel, Hangul and PDF files reach all three members as the same words, secrets covered', POSIX, async t => {
  const at = place(t), w = await bridge(t, at, ON), r = await room(at, w), word = ['gam7', 'Zebra!91'].join('-')
  const files = [at.file('계약.docx', docx(['계약서', ['설치비', '1,250,000원'], ['비밀번호', word]])), at.file('내역.xlsx', xlsx([['품목', '금액'], ['운송비', '330,000원'], ['비밀번호', word]])), at.file('공문.hwpx', hwpx(['시행 안내', '지급 기준 10일', `비밀번호: ${word}`]))]
  const out = await r.send(`${ALL} 비교해 줘`, await r.pick(files), 3)
  assert.equal(out.status, 202)
  assert.deepEqual(states(out), TURNS)
  assert.deepEqual(out.given.map(row => row.engine), ['codex', 'claude', 'antigravity'])
  const [codex, claude, antigravity] = out.given.map(wordsOf)
  assert.deepEqual(codex, ['[문서] 계약.docx (DOCX, 1구역)\n\n--- [본문] ---\n계약서\n| 설치비 | 1,250,000원 |\n| --- | --- |\n| 비밀번호 | [REDACTED] |\n| --- | --- |',
    '[문서] 내역.xlsx (XLSX, 시트 1개)\n\n--- [시트: 견적내역] ---\n| 품목 | 금액 |\n| --- | --- |\n| 운송비 | 330,000원 |\n| 비밀번호 | [REDACTED] |', '[문서] 공문.hwpx (HWPX, 1구역)\n\n--- [본문] ---\n시행 안내\n지급 기준 10일\n비밀번호: [REDACTED]'])
  assert.deepEqual(claude, codex)
  assert.deepEqual(antigravity, codex.with(2, codex[2].replace('비밀번호:', '비밀번호')), 'covered once more on its way into the message, which takes the colon too')
  const everything = JSON.stringify(out.given)
  assert.equal(everything.includes(word), false)
  assert.equal(everything.includes(at.desk), false, 'and no place on this computer')

  const second = await r.send(`${ALL} 이것도`, await r.pick([at.file('quote.pdf', pdf(['Quotation 7', 'Install 1,250,000 KRW']))]), 3)
  for (const row of second.given) { const [text, ...more] = wordsOf(row); assert.deepEqual(more, []); assert.match(text, /^\[문서\] quote\.pdf \(PDF, 2쪽\)[\s\S]*Quotation 7[\s\S]*Install 1,250,000 KRW/, row.engine) }

  // Open in a File card, the same document is the same words.
  const card = await r.send('@지안 @서연 카드에 연 것도', [await r.card(files[0])], 2)
  assert.deepEqual(card.given.map(wordsOf), [[codex[0]], [codex[0]]])

  // For Antigravity one source is cut at 12,000 characters and the whole block at 32,000, and it is told so.
  const line = '가나다라마바사 '.repeat(20), long = [at.file('긴 글.docx', docx(Array(130).fill(line))), at.file('긴 표.xlsx', xlsx(Array(130).fill([line]))), at.file('긴 공문.hwpx', hwpx(Array(130).fill(line)))]
  const block = async files => { const { given: [row] } = await r.send('@서연 긴 것도', await r.pick(files), 1), [head, rows] = shared(row.told); return { head, size: head.length + 1 + rows.length, rows: JSON.parse(rows) } }
  const one = await block(long.slice(0, 1)), three = await block(long)
  assert.deepEqual(one.rows.map(row => [row.name, row.text.length, row.truncated]), [['긴 글.docx', 12_000, true]])
  assert.match(one.head, /shown only in part/)
  assert.deepEqual(three.rows.map(row => row.truncated), [true, true, true])
  assert.ok(three.size <= 32_000 && three.size > 31_000, String(three.size))

  // Documents that cannot be read are named with the reason, all of them and to every member alike.
  const unread = [['옛 문서.hwp', 'DOC_LEGACY_UNSUPPORTED', Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(600)])], ['폭탄.docx', 'DOC_ZIP_BOMB', docx(['0'.repeat(30_000_000)])],
    ['바깥을 부르는.docx', 'DOC_UNSAFE_XML', zip({ '[Content_Types].xml': '<Types/>', 'word/document.xml': '<!DOCTYPE d [<!ENTITY out SYSTEM "file:///etc/hosts">]><d>&out;</d>' })], ['너무 큰.docx', 'DOC_TOO_LARGE', Buffer.concat([docx(['큰 문서']), Buffer.alloc(21 * 1024 * 1024)])]]
  for (const row of unread) at.file(row[0], row[2])
  for (const rows of [...unread.map(row => [row]), unread.slice(0, 3)]) {
    const [good, ...bad] = await r.pick([files[0], ...rows.map(([name]) => path.join(at.desk, name))]), names = rows.map(([label, code]) => ({ label, code }))
    const none = await r.send(`${ALL} 읽어 줘`, rows.length === 1 ? [good, ...bad] : bad)
    assert.deepEqual([none.status, none.body.accepted, states(none)], [202, false, TEAM.map(([name]) => [name, 'failed', names[0].code])])
    assert.deepEqual(denied(none), Object.fromEntries(TEAM.map(([name]) => [name, names])))
    assert.equal(new Set(none.body.recipients.map(row => row.error)).size, 1)
  }
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  assert.equal(w.stderr(), '')
})

test('a Board room with three engines: a member without the project gets nothing of the document, and what stops the whole room names the file', POSIX, async t => {
  const at = place(t), w = await bridge(t, at, ON), r = await room(at, w), secret = '마진 42퍼센트'
  // The outer folder: 지안 has it, it was taken back from 서연. The inner one was 도윤's and was taken back.
  const file = at.file('원가/견적/원가표.docx', docx([secret])), open = at.file('공용/공지.xlsx', xlsx([['공지'], ['공용 안내']])), outer = await r.entrust('지안', path.join(at.desk, '원가'))
  await r.entrust('서연', path.join(at.desk, '원가')); await r.withdraw('서연', outer)
  await r.withdraw('도윤', await r.entrust('도윤', path.dirname(file)))
  const refusal = code => [{ label: '원가표.docx', code }]
  const out = await r.send(`${ALL} 봐 줘`, await r.pick([file, open]), 1)
  assert.deepEqual([out.status, states(out)], [202, [['지안', 'started', null], ['도윤', 'failed', 'PROJECT_WITHDRAWN'], ['서연', 'failed', 'PROJECT_WITHDRAWN']]])
  assert.deepEqual(denied(out), { 도윤: refusal('PROJECT_WITHDRAWN'), 서연: refusal('PROJECT_WITHDRAWN') })
  assert.deepEqual([out.given[0].engine, wordsOf(out.given[0]).map(text => text.split('\n').at(-1))], ['codex', [secret, '| --- |'].map((text, n) => (n ? '| 공용 안내 |' : text))])

  // Taken back from the last one too: the message is answered with who was refused and why, and nobody is asked.
  await r.withdraw('지안', outer)
  const none = await r.send(`${ALL} 다시 봐 줘`, await r.pick([file]))
  assert.deepEqual([none.status, none.body.accepted, states(none)], [202, false, TEAM.map(([name]) => [name, 'failed', 'PROJECT_WITHDRAWN'])])
  assert.deepEqual(denied(none), Object.fromEntries(TEAM.map(([name]) => [name, refusal('PROJECT_WITHDRAWN')])))

  // What stops the message for the whole room is an error answer, and it names the files as well.
  const [good] = await r.pick([open]), hidden = r.byPath(at.file('공용/credentials.json', '{}'), 'hidden'), unpicked = r.byPath(file, 'by-path')
  // A place on another system is no name either, and what looks like a key in a name is not said again.
  const windows = { ...r.byPath('C:\\업무\\견적\\원가표.docx', 'windows'), label: '원가표.docx' }, key = ['sk', 'live', 'Abcdefghij0123456789'].join('_')
  const page = { id: 'page', kind: 'browser', label: `로그인 ${key}`, capturedAt: 1, sourceRef: { kind: 'browser', resourceId: 'https://example.com/login', url: 'https://example.com/login', viewId: 'card-1' }, captureScope: { type: 'document-text', locator: 'body' }, content: { text: '본문', mime: 'text/plain', truncated: false } }
  for (const [attachments, status, names] of [[[good, unpicked], 403, refusal('SOURCE_OUTSIDE_ROOT')], [[good, hidden, unpicked], 403, [{ label: 'credentials.json', code: 'SOURCE_UNAVAILABLE' }, ...refusal('SOURCE_OUTSIDE_ROOT')]], [[good, page], 409, [{ label: '로그인 [REDACTED]', code: 'BOARD_ATTACHMENT_OPAQUE' }]],
    [[good, windows], 403, refusal('SOURCE_UNAVAILABLE')]]) {
    const stopped = await r.send(`${ALL} 봐 줘`, attachments), { requestId, error, ...body } = stopped.body
    assert.deepEqual([stopped.status, body], [status, { accepted: false, conversationId: '', deniedAttachments: names, code: names[0].code }])
    assert.ok(error)
  }
  // Any other refusal answers as it always did.
  const [status, body] = await w.ask('/chat/board/send', { clientThreadId: r.clientThreadId, requestId: 'plain', members: r.members, message: '아무도 부르지 않은 말', leadProfileId: null })
  assert.deepEqual([status, Object.keys(body).sort(), body.code], [409, ['accepted', 'code', 'conversationId', 'error', 'requestId'], 'BOARD_NO_RECIPIENT'])

  for (const row of at.given()) if (row.engine !== 'codex') assert.fail(`${row.engine} was asked`)
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  assert.equal(w.stderr(), '')
})

test('a Board room with three engines: whoever names a pick is held to that very pick, also in a folder EG-Desk may read anyway', POSIX, async t => {
  const at = place(t), w = await bridge(t, at, ON), r = await room(at, w), words = '안쪽 계약 조건'
  for (const folder of [at.tmp, at.desk]) { // the first is one of EGDESK_CONTEXT_ROOTS
    const [inside, link, first, second] = ['안쪽', '바로가기', '한 파일', '두 이름'].map(name => path.join(folder, `${name}.docx`))
    writeFileSync(inside, docx([words])); symlinkSync(inside, link)
    writeFileSync(first, docx([words])); linkSync(first, second)
    const [mine] = await r.pick([inside]), [elsewhere] = await r.pick([inside], 'another-room'), from = file => ({ sourceRef: { kind: 'file', resourceId: file, path: file } })
    for (const [why, attachment, label = '안쪽.docx'] of [['made up', { ...mine, pickedFileId: 'made-up' }], ['empty', { ...mine, pickedFileId: '' }], ['of another room', elsewhere], ['of another attachment', { ...mine, id: 'another' }],
      ['by way of a link', { ...mine, ...from(link) }, '바로가기.docx'], ['made up, for a file with two names', { ...mine, ...from(second), pickedFileId: 'made-up' }, '두 이름.docx'], ['of another file, for one with two names', { ...mine, ...from(second) }, '두 이름.docx']]) {
      const { status, body: { requestId, error, ...body } } = await r.send(`${ALL} 봐 줘`, [attachment])
      assert.deepEqual([status, body], [403, { accepted: false, conversationId: '', deniedAttachments: [{ label, code: 'SOURCE_OUTSIDE_ROOT' }], code: 'SOURCE_OUTSIDE_ROOT' }], `${folder === at.tmp ? 'inside' : 'outside'}: ${why}`)
    }
    const own = await r.send(`${ALL} 봐 줘`, [mine], 3)
    for (const row of own.given) assert.match(wordsOf(row)[0], new RegExp(words), row.engine)
  }
  // By its path alone, a file in such a folder needs no pick, as before.
  const plain = await r.send(`${ALL} 봐 줘`, [r.byPath(path.join(at.tmp, '안쪽.docx'), 'by-path')], 3)
  for (const row of plain.given) assert.match(wordsOf(row)[0], new RegExp(words), row.engine)
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  assert.equal(w.stderr(), '')
})

test('documents switched off: Antigravity refuses a picked document on the Board as before, and reads plain text as before', POSIX, async t => {
  const at = place(t), w = await bridge(t, at, { ...ON, EGDESK_MULTIMODAL_DOCS: 'off' }), r = await room(at, w)
  assert.equal('multimodalDocs' in await w.capabilities(), false)
  for (const [name, bytes] of [['계약.docx', docx(['계약서'])], ['내역.xlsx', xlsx([['품목']])], ['공문.hwpx', hwpx(['시행 안내'])]]) {
    const out = await r.send('@서연 봐 줘', await r.pick([at.file(name, bytes)]))
    assert.deepEqual([out.status, states(out), denied(out)], [202, [['서연', 'failed', 'UNSUPPORTED_SOURCE_FORMAT']], { 서연: [{ label: name, code: 'UNSUPPORTED_SOURCE_FORMAT' }] }])
  }
  const both = await r.send('@지안 @도윤 @서연 봐 줘', await r.pick([at.file('계약.docx', docx(['계약서']))]), 1)
  assert.deepEqual(states(both), [...TURNS.slice(0, 2), ['서연', 'failed', 'UNSUPPORTED_SOURCE_FORMAT']])
  // Without the switch the other two cannot read such a file either: Codex is told so by its tool, Claude's turn does not start.
  assert.match(both.given[0].read[0], /UNSUPPORTED_SOURCE_FORMAT/)
  const later = await until(async () => (await w.ok(`/chat/history?clientThreadId=${r.clientThreadId}`)).events.at(-1).details.recipients.find(row => row.label === '도윤' && row.status === 'failed'), 10_000, () => 'the word on Claude')
  assert.equal(later.code, 'UNSUPPORTED_SOURCE_FORMAT')
  const text = await r.send('@서연 글은?', await r.pick([at.file('메모.md', '합계 1,250,000원')]), 1)
  assert.deepEqual(wordsOf(text.given[0]), ['합계 1,250,000원'])
  // In a folder EG-Desk may read anyway the file needs no pick, so a pick that is none is not looked at, as before.
  const inside = path.join(at.tmp, '안쪽.md')
  writeFileSync(inside, '안쪽 메모')
  assert.deepEqual(wordsOf((await r.send('@서연 이것은?', [{ ...r.byPath(inside, 'inside'), pickedFileId: 'made-up' }], 1)).given[0]), ['안쪽 메모'])
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  assert.equal(w.stderr(), '')
})

test('a document goes on to later messages only as it was, and a deleted room leaves nothing to go on with: no document, no picture, no reminder', POSIX, async t => {
  const at = place(t), w = await bridge(t, at, { ...ON, EGDESK_BOARD_THREAD_BIND: 'on', EGDESK_BOARD_CONSENT: 'on' }), r = await room(at, w, { lead: '지안' }), id = r.clientThreadId
  await w.ok('/v1/boards/board-1', { expectedRevision: null, title: '견적', body: { version: 1, agenda: { id: 'board-1', title: '견적', consent: { features: ['evidenceRead'], grantedAt: 1 } }, cards: [], shapes: [] } }, {}, 'PUT')
  await w.ok('/chat/board/members', { clientThreadId: id, members: r.members, boardId: 'board-1' })
  const contract = at.file('계약.docx', docx(['처음 계약 조건'])), prices = at.file('내역.xlsx', xlsx([['처음 금액']]))
  const { pictureId, name } = await w.ok('/chat/pictures', { name: '도면.png', imageBase64: PNG })
  const first = await r.send('@지안 @도윤 봐 줘', await r.pick([contract, prices]), 2, { pictures: [{ pictureId, name }] })
  for (const row of first.given) assert.deepEqual(wordsOf(row).map(text => /처음 (계약 조건|금액)/.exec(text)?.[1]), ['계약 조건', '금액'], row.engine)
  writeFileSync(prices, xlsx([['나중 금액']]))
  const next = await r.send('@서연 그럼 할인하면?', null, 1), [only, ...more] = wordsOf(next.given[0])
  assert.match(only, /처음 계약 조건/, 'the file that is still the same')
  assert.deepEqual(more, [], 'the one that is another now is not given in its place')
  assert.equal(JSON.stringify(at.given()).includes('나중 금액'), false)
  assert.equal(shared((await r.send('@서연 정리해 줘', null, 1)).given[0].told), null, 'what it has read is not written again')

  const promise = { agentId: r.ids.서연, dueAt: Date.now() + 3_600_000, summary: '계약 조건 다시 보기' }
  assert.equal((await w.ask('/chat/reminders', { ...promise, agentId: r.ids.지안, clientThreadId: id }))[1].code, 'REMINDER_ROOM_UNSUPPORTED', 'a room of several keeps none')
  const projectId = await r.entrust('서연', path.dirname(at.file('현장/메모.md', '현장 메모'))), { thread: talk } = await w.ok('/chat/rooms/project', { agentId: r.ids.서연, projectId })
  const { reminder } = await w.ok('/chat/reminders', { ...promise, projectId, clientThreadId: talk.clientThreadId })
  assert.equal(reminder.status, 'pending')

  // The room goes, and with it what its members were given for later messages and its picture; the talk beside it keeps its reminder.
  assert.equal((await w.ask(`/chat/pictures/${pictureId}?clientThreadId=${id}`))[0], 200)
  const roomGone = await w.ok('/chat/conversation/forget', { clientThreadId: id }), { modules } = roomGone
  assert.deepEqual([roomGone.accepted, roomGone.history.deleted, modules.board_collab > 0, modules.chat_pictures > 0, modules.agent_reminders], [true, true, true, true, 0], JSON.stringify(roomGone))
  assert.equal(Object.values(modules).every(Number.isInteger), true, `no piece failed to forget: ${JSON.stringify(modules)}`)
  assert.equal((await w.ask(`/chat/history?clientThreadId=${id}`))[0], 404)
  const rows = async () => (await w.ok('/chat/history/threads')).threads.map(row => row.clientThreadId)
  // Each member's own conversation is a conversation of its own, as before: it stays until the person deletes it too, without the room's picture.
  // The copies the sources were captured into (data folder, context/) belong to no room and stay as well, as they did before.
  const own = (await rows()).filter(row => row !== talk.clientThreadId)
  assert.deepEqual([own.length, own.every(row => row.startsWith('board-member:'))], [2, true], own.join())
  for (const clientThreadId of [id, ...own]) assert.equal((await w.ask(`/chat/pictures/${pictureId}?clientThreadId=${clientThreadId}`))[0], 404, clientThreadId)
  assert.deepEqual((await w.ok('/chat/reminders')).reminders.map(row => [row.reminderId, row.status]), [[reminder.reminderId, 'pending']])
  // A room made again in its place, on the same Board and with its consent, starts with nothing.
  await w.ok('/chat/board/members', { clientThreadId: id, members: r.members, boardId: 'board-1' })
  assert.equal(shared((await r.send('@서연 아까 그 문서는?', null, 1)).given[0].told), null)
  // The talk goes, and its reminder waits no more; so do the rest, and nothing is left in the list.
  const talkGone = await w.ok('/chat/conversation/forget', { clientThreadId: talk.clientThreadId })
  assert.deepEqual([talkGone.history.deleted, talkGone.modules.agent_reminders, Object.values(talkGone.modules).every(Number.isInteger)], [true, 1, true], JSON.stringify(talkGone))
  for (const { clientThreadId } of (await w.ok('/chat/history/threads')).threads) assert.equal((await w.ok('/chat/conversation/forget', { clientThreadId })).history.deleted, true, clientThreadId)
  assert.deepEqual([(await w.ok('/chat/reminders?status=pending')).reminders, await rows()], [[], []])
  assert.deepEqual(await w.stop(), { code: 0, signal: null })
  assert.equal(w.stderr(), '')
})
