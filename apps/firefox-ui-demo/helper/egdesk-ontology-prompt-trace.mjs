// Local, on-demand observation of the opted-in Codex conversation.
// No transcript path supplied by a prompt, HTTP request or tool is accepted.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hasSymlinkAncestorSync, isOwnedAndPrivate } from './egdesk-private-files.mjs'
import { checkConditionInput, measureFollowingEvents, measureCompletionNotice, measureHostPrompt, measurePromptTrace, measureSteeredReceipt } from '../scripts/egdesk-ontology-hook-receipt.mjs'
import { rootKeyOf } from '../../../plugins/egdesk-dev-wiki/src/indexer.mjs'
import { capabilityDeliveryScope } from '../../../plugins/egdesk-dev-wiki/src/readers.mjs'
import { codexPromptMode } from '../../../plugins/egdesk-dev-wiki/src/selector-decision.mjs'
import { promptDigest } from '../../../plugins/egdesk-dev-wiki/src/prompt-trace.mjs'
import { resolveMissingConditions } from '../../../plugins/egdesk-dev-wiki/src/directive-context.mjs'

const DAY = 86400000
const limit = 32
const headerBytes = 256 * 1024
const tailBytes = 16 * 1024 * 1024
const eventBytes = 512 * 1024
const beforeCursor = 128 * 1024
const afterCursor = 384 * 1024
const nativeId = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const unavailable = () => ({status:'unavailable',entries:[]})

function sessionFile(home,id) {
  // UUIDv7 is issued at session creation. Compute the two known clock
  // conventions directly. Never enumerate another conversation or day.
  if (!path.isAbsolute(home) || hasSymlinkAncestorSync(home)) return
  const at = new Date(parseInt(id.replaceAll('-','').slice(0,12),16))
  const local = new Date(at.getTime() - at.getTimezoneOffset() * 60000)
  const names = new Set([at,local].map(date => {
    const stamp = date.toISOString().slice(0,19).replaceAll(':','-')
    return path.join(home,'sessions',...stamp.slice(0,10).split('-'),'rollout-'+stamp+'-'+id+'.jsonl')
  }))
  let file
  for (const name of names) {
    const info = fs.lstatSync(name,{throwIfNoEntry:false})
    if (!info) continue
    if (file || !info.isFile() || !isOwnedAndPrivate(name,info)) return
    for (let dir = path.dirname(name);;) {
      if (!isOwnedAndPrivate(dir)) return
      if (dir === path.resolve(home)) break
      if (dir === path.dirname(dir)) return
      dir = path.dirname(dir)
    }
    file = name
  }
  return file
}

function readBlock(fd,offset,size) {
  const buffer = Buffer.alloc(size)
  let n = 0
  while (n < size) {
    const bytes = fs.readSync(fd,buffer,n,size-n,offset+n)
    if (bytes === 0) throw new Error('Incomplete observation window')
    n += bytes
  }
  return buffer
}

// A submit can run before or after the host flushes the beginning of the
// turn. An extra span never makes a neighbouring turn eligible for display.
// The maximum extra read is 32 x 512 KiB plus one LF per disjoint span.
function rangesFor(rows,begin,tail,size) {
  const hints = new Map()
  const spans = [{lo:tail,hi:size}]
  for (const {cursor,turnHash} of rows) {
    if (!turnHash || !Number.isSafeInteger(cursor) || cursor < 1 || cursor > size) continue
    const lo = Math.max(begin,cursor-beforeCursor)
    if (lo >= tail) continue
    const hi = Math.min(size,cursor+afterCursor)
    hints.set(turnHash,{lo,hi})
    spans.push({lo,hi})
  }
  // Merge overlaps before reading. Two neighbouring cursors must not
  // create a duplicate task_started, nor splice events across a gap.
  const ranges = []
  for (const span of spans.sort((a,b) => a.lo-b.lo)) {
    const prev = ranges.at(-1)
    if (prev && prev.hi >= span.lo) prev.hi = Math.max(prev.hi,span.hi)
    else ranges.push(span)
  }
  return {ranges,hints}
}

// Bound both IO and retained memory even during a multi-day run. Neither a
// partial leading line nor an append in progress may be used as an event.
function readWindow(home,sessionId,cwd,rows) {
  const file = sessionFile(home,sessionId)
  if (!file) return
  const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || !isOwnedAndPrivate(file,info) || !Number.isSafeInteger(info.size)) return
    const head = readBlock(fd,0,Math.min(info.size,headerBytes))
    const end = head.indexOf(10)
    if (end <= 0) return
    const header = head.toString('utf8',0,end)
    const meta = JSON.parse(header)
    if (!unambiguousEvent(meta,header) || meta.type !== 'session_meta' || meta.payload?.id !== sessionId ||
        meta.payload?.cwd !== cwd || meta.payload.session_id !== sessionId ||
        meta.payload.thread_source !== 'user' || meta.payload.source !== 'vscode') return
    const tail = Math.max(end+1,info.size-tailBytes)
    const {ranges,hints} = rangesFor(rows,end+1,tail,info.size)
    const blocks = ranges.map(({lo,hi}) => ({lo,data:readBlock(fd,lo-1,hi-lo+1)}))
    if (!isOwnedAndPrivate(file,info) || fs.fstatSync(fd).size < info.size) return
    return {header,blocks,hints,tail,trimmed:tail > end+1}
  } finally { fs.closeSync(fd) }
}

const calls = new Set(['custom_tool_call','function_call','mcp_tool_call','web_search_call'])
const outputs = new Set(['function_call_output','custom_tool_call_output'])

function callIdentity(p) {
  return p.call_id ?? (p.type === 'mcp_tool_call' || p.type === 'web_search_call' ? p.id : undefined)
}

// JSON.parse keeps only the last value of a repeated key. Count structural
// colons against the surviving keys, including nested objects and escaped
// names. Quoted arguments and tool output are opaque strings.
function unambiguousEvent(event,line) {
  const p = event?.payload
  if (event?.type === 'response_item' && p && (calls.has(p.type) || outputs.has(p.type))) {
    const id = callIdentity(p)
    if ((Object.hasOwn(p,'callId') && p.callId !== id) ||
        [event.call_id,event.callId].some(value => value != null && value !== id)) return false
  }
  let keys = 0
  for (const [token] of line.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token === ':') keys++
  const pending = [event]
  while (pending.length) {
    const object = pending.pop()
    if (!object || typeof object !== 'object') continue
    if (Object.hasOwn(object,'call_id') && Object.hasOwn(object,'callId') && object.call_id !== object.callId) return false
    const values = Object.values(object)
    if (!Array.isArray(object)) keys -= values.length
    for (const value of values) if (value && typeof value === 'object') pending.push(value)
  }
  return keys === 0
}

// measureFollowingEvents validates the contents but can stop early. Only
// allow events that keep that parser inside the first request's window.
function keepsRequestOpen(type,p) {
  if (type === 'event_msg') return ['token_count','configuration_update'].includes(p.type) ||
    (['item_started','item_completed'].includes(p.type) &&
      ['McpToolCall','CommandExecution','SubAgentActivity','AgentMessage'].includes(p.item?.type))
  if (type === 'response_item') return ['configuration_update','reasoning','additional_tools'].includes(p.type) ||
    (p.type === 'message' && p.role === 'assistant' && p.phase === 'commentary')
  return type === 'configuration_update' || type === 'token_usage_record'
}

// Keep sequence evidence apart from the original receipt. Do not cross an
// input boundary, read another span or extend the reader's byte budget.
function followingWindow(lines,args,{lo,data},pos,decoder,stop) {
  const prefix = lines.slice()
  let reply, call, output, cut, expected, lastAt, awaitingReply
  try {
    for (let n=0;n<96;n++) {
      const end = data.indexOf(10,pos+1)
      if (end < 0 || lo+end > stop || end-pos-1 > eventBytes) break
      const line = decoder.decode(data.subarray(pos+1,end))
      const event = JSON.parse(line)
      if (!unambiguousEvent(event,line)) return
      const {type,payload:p,timestamp} = event
      if (type === 'response_item' && p.role === 'user') {
        if (n === 0) return {boundary:lo+pos}
        if (expected && !awaitingReply) cut = {cursor:lo+pos,lastAt,expected,remaining:96-n,stop}
        break
      }
      if (type === 'event_msg' && (p.item?.type === 'UserMessage' ||
          ['task_started','turn_aborted','task_complete','user_message'].includes(p.type))) break
      prefix.push(line)
      pos = end
      lastAt = timestamp
      if (expected && !keepsRequestOpen(type,p)) expected = undefined
      awaitingReply = type === 'event_msg' && p.item?.type === 'AgentMessage'
      if (type !== 'response_item') continue
      if (!reply && p.role === 'assistant') reply = p.id
      if (!call && calls.has(p.type)) {
        call = p.call_id
        if (p.type === 'function_call' || p.type === 'custom_tool_call') expected = p.type+'_output'
      }
      if (call && p.call_id === call && outputs.has(p.type)) {
        output = true
        break
      }
    }
    const facts = measureFollowingEvents(prefix,args)
    if (!facts || (facts.replyAt && !reply) || (facts.requestedAt && !call) || (facts.returnedAt && !output)) return
    return {facts,reply:facts.replyAt && reply,call:facts.requestedAt && call,cut}
  } catch { /* Keep only independently verified receipt evidence. */ }
}

// Accept only a native, unambiguous output envelope for the exception.
// Optional ownership fields must agree even when both spellings occur.
function validLateOutput(event,turn,{sessionId,cwd,now}) {
  const {timestamp,payload:p} = event
  if (typeof timestamp !== 'string' || typeof p.output !== 'string') return false
  const time = Date.parse(timestamp)
  if (!Number.isFinite(time) || time > now || new Date(time).toISOString() !== timestamp) return false
  const allowed = (value,keys) => Object.keys(value).every(k => {
    if (['turn_id','turnId','root_turn_id','rootTurnId'].includes(k)) return value[k] === turn
    if (['session_id','sessionId','thread_id','threadId'].includes(k)) return value[k] === sessionId
    if (k === 'cwd') return value[k] === cwd
    return keys.includes(k)
  })
  return allowed(event,['timestamp','type','payload']) && allowed(p,['type','call_id','callId','output'])
}

// An output outside the prefix can explain the global count only. Require
// consecutive, independently verified inputs up to that output. Never feed
// the output back to the sequence parser or expose its time or contents.
function afterVerifiedInput(follow,row,eligible,output) {
  const cut = follow.cut
  if (!cut || !output || output.type !== cut.expected || output.end > cut.stop) return false
  let {cursor,lastAt,remaining} = cut
  let serial = row.serial
  while (cursor < output.offset) {
    const next = eligible.find(v => v.row.cursor === cursor && v.row.turnHash === row.turnHash)
    if (!next || next.row.serial <= serial || next.inputAt < lastAt || next.end <= cursor) return false
    remaining -= next.result.status === 'matched' ? 3 : 2
    if (remaining < 1) return false
    cursor = next.end
    lastAt = next.endAt
    serial = next.row.serial
  }
  return serial !== row.serial && cursor === output.offset && output.at >= lastAt
}

function normalizeId(id) {
  return typeof id === 'string' && id.startsWith('msg_') ? id.slice(4) : id
}

// Only size the inline URL here. The receipt parser validates the complete
// pair, including the image format, before any following events are used.
function cursorImageUrl(input) {
  const user = input?.payload
  if (input?.type !== 'response_item' || user?.type !== 'message' || user.role !== 'user' ||
      !Array.isArray(user.content) || user.content.length !== 2) return
  const image = user.content[1]
  if (image?.type === 'input_image' && image.detail === 'original' &&
      typeof image.image_url === 'string' && /^data:image\/[a-z0-9.+-]+;base64,./.test(image.image_url)) return image.image_url
}

// During a long-running turn, each direct submission can have its own
// preparation and cursor. Treat only an exact aligned triple as a receipt.
// Neither a nearby timestamp nor another input sharing the turn can fill a gap.
function cursorSubmissions({header,blocks},options) {
  const {rows} = options
  const turns = new Map()
  for (const row of rows) turns.set(row.turnHash,(turns.get(row.turnHash) || 0)+1)
  const pending = [], uses = new Map(), callUses = new Map()
  const decoder = new TextDecoder('utf-8',{fatal:true})
  for (const row of rows) {
    const offset = row.cursor
    if (!Number.isSafeInteger(offset) || offset < 1) continue
    const receiptPossible = turns.get(row.turnHash) > 1 && !!row.textHash
    const span = blocks.find(({lo,data}) => offset >= lo && offset < lo+data.length-1)
    if (!span) continue
    // Each block includes the preceding byte. Verify a real UTF-8 line start
    // and complete adjacent records in this range, never a joined suffix.
    const {lo,data} = span
    const lines = [header]
    let pos = offset-lo, stop = offset+afterCursor
    if (data[pos] !== 10) continue
    const take = bound => {
      const next = data.indexOf(10,pos+1)
      if (next < 0 || next-pos-1 > eventBytes || lo+next > bound) return
      const line = decoder.decode(data.subarray(pos+1,next))
      lines.push(line)
      pos = next
      return JSON.parse(line)
    }
    let input, completion, delivery, notice
    try {
      // Probe only within this already-read block. Charge every byte except
      // the two identical URLs, including delimiters and JSON escape overhead.
      input = take(receiptPossible ? lo+data.length-1 : stop)
      if (!input) continue
      const url = receiptPossible && cursorImageUrl(input)
      const bytes = url ? Buffer.byteLength(url) : 0
      if (lo+pos > stop+bytes) continue
      completion = take(stop+2*bytes)
      const done = completion?.payload
      if (!done) continue
      const item = done.item
      notice = typeof item?.client_id === 'string' && item.client_id.startsWith('message:thread:')
      if (!notice && url && completion.type === 'event_msg' && done.type === 'item_completed' &&
          item?.type === 'UserMessage' && Array.isArray(item.content) && item.content.length === 2 &&
          item.content[1]?.type === 'image' && item.content[1].image_url === url) stop += 2*bytes
      if (lo+pos > stop) continue
      if (!notice) {
        if (!receiptPossible) continue
        delivery = take(stop)
        if (!delivery) continue
      }
    } catch { continue }
    const args = {...options,serial:row.serial}
    const result = notice ? measureCompletionNotice(lines,args) : measureSteeredReceipt(lines,args)
    if (result.status !== (notice ? 'prepared' : 'matched') || result.serial !== row.serial) continue
    const done = completion.payload
    const ids = [input.payload.id.slice(4),done.item.id,done.item.client_id]
    if (!notice) ids.push(delivery.payload.id.slice(4))
    for (const id of ids) uses.set(id,0)
    const follow = !notice && options.includeSequence ? followingWindow(lines,args,span,pos,decoder,stop) : null
    if (follow?.reply) uses.set(normalizeId(follow.reply),0)
    if (follow?.call) callUses.set(follow.call,{requests:0,outputs:0,turn:follow.cut && done.turn_id})
    pending.push({result,ids,follow,row,inputAt:input.timestamp,end:lo+pos,
      endAt:notice ? completion.timestamp : result.receivedAt})
  }
  // Count IDs in the whole bounded read, including triples that could not
  // be verified. A replay or collision must invalidate both uses of an ID.
  const count = id => {
    if (typeof id !== 'string') return
    const key = normalizeId(id)
    if (uses.has(key)) uses.set(key,uses.get(key)+1)
  }
  return {
    observe(event,offset,end,ambiguousLine) {
      if (!pending.length) return
      if (ambiguousLine) {
        // An overwritten ID can be missing from the parsed object. Veto
        // every affected candidate, even beyond its first clean output.
        for (const [,key,value] of ambiguousLine.matchAll(/("(?:[^"\\]|\\.)*")(?:\s*:\s*("(?:[^"\\]|\\.)*"))?/g)) {
          if (!value) continue
          const name = JSON.parse(key)
          if (name === 'call_id' || name === 'callId' || name === 'id') callUses.delete(JSON.parse(value))
          if (name === 'id' || name === 'client_id') uses.delete(normalizeId(JSON.parse(value)))
        }
        return
      }
      const {type,payload:p} = event ?? {}
      if (type === 'response_item') {
        count(p?.id)
        const seen = p && callUses.get(callIdentity(p))
        if (seen) {
          if (calls.has(p.type)) seen.requests++
          else if (outputs.has(p.type)) {
            seen.outputs++
            if (seen.turn && seen.outputs === 1 && validLateOutput(event,seen.turn,options)) {
              seen.output = {offset,end,type:p.type,at:event.timestamp}
            }
          }
        }
      }
      if (type === 'event_msg' && p?.type === 'item_completed') {
        count(p.item?.id)
        count(p.item?.client_id)
      }
    },
    observations() {
      const eligible = pending.filter(v => v.ids.every(id => uses.get(id) === 1))
      return eligible.map(({result,row,follow}) => {
        if (!follow) return result
        if (follow.boundary != null) {
          const next = eligible.find(v => v.row.cursor === follow.boundary && v.row.turnHash === row.turnHash)
          if (next?.result.status !== 'matched' || next.row.serial <= row.serial ||
              next.result.submittedAt <= result.receivedAt) return result
          return {...result,following:{nextSubmittedAt:next.result.submittedAt}}
        }
        if (follow.reply && uses.get(normalizeId(follow.reply)) !== 2) return result
        if (follow.call) {
          const seen = callUses.get(follow.call)
          if (!seen || seen.requests !== 1 || seen.outputs > 1) return result
          if (seen.outputs !== Number(!!follow.facts.returnedAt) &&
              !(seen.outputs === 1 && afterVerifiedInput(follow,row,eligible,seen.output))) return result
        }
        return {...result,following:follow.facts}
      })
    },
  }
}

// Use a contiguous prefix, ending at the first request's own result. Do
// not splice through a relay, a missing line, or later user input. Keep
// scanning turn starts to rule out replays even after finding a prefix.
function promptWindows({header,blocks,hints,tail}, cutoff, now,scope,sessionId,inspect) {
  const starts = new Set(), windows = new Map()
  for (const block of blocks) {
    const accept = (turn,offset) => {
      if (offset >= tail) return true
      const span = hints.get(promptDigest(scope,sessionId,'turn',turn))
      return span && offset >= span.lo && offset < span.hi
    }
    if (!collectWindows(block,header,cutoff,now,starts,windows,accept,inspect)) return
  }
  return windows
}

function collectWindows({lo,data},header,cutoff,now,starts,windows,accept,inspect) {
  const decoder = new TextDecoder('utf-8',{fatal:true})
  let current
  const finish = () => {
    if (!current) return
    windows.set(current.turn,current.lines)
    if (windows.size > limit) windows.delete(windows.keys().next().value)
    current = null
  }
  let pos = data.indexOf(10)
  while (pos !== -1) {
    const next = data.indexOf(10,pos+1)
    if (next === -1) break
    const offset = lo+pos
    const bytes = data.subarray(pos+1,next)
    pos = next
    let event,line
    try {
      if (!bytes.length || bytes.length > eventBytes) { current = null; continue }
      line = decoder.decode(bytes)
      event = JSON.parse(line)
    } catch { current = null; continue }
    const p = event?.payload
    if (event?.type === 'session_meta') return
    const clear = unambiguousEvent(event,line)
    inspect(event,offset,lo+pos,clear ? undefined : line)
    if (event?.type === 'event_msg' && p?.type === 'task_started') {
      finish()
      const turn = p.turn_id
      if (typeof turn !== 'string' || !turn.length || turn.length > 200) continue
      if (starts.has(turn)) { windows.delete(turn); continue }
      starts.add(turn)
      if (!clear) continue
      const at = Date.parse(event.timestamp)
      if (!(at >= cutoff && at <= now) || p.turn_attribution?.turn_trigger !== 'user' || !accept(turn,offset)) continue
      current = {turn,lines:[header,line]}
      continue
    }
    if (!clear) { current = null; continue }
    if (!current) continue
    if (current.lines.length >= 256) { current = null; continue }
    current.lines.push(line)
    if (event?.type === 'response_item') {
      if (!current.first && calls.has(p?.type)) current.first = p
      else if (current.first?.call_id && current.first.call_id === p?.call_id &&
               p.type === current.first.type+'_output') finish()
    } else if (event?.type === 'event_msg' && p?.type === 'task_complete') finish()
  }
  finish()
  return true
}

function preparation({at,preparedAt,route,pick_s1,pick_s2,classify_turn,selected,included}) {
  return {at,preparedAt,route,pick_s1,pick_s2,classify_turn,selected,included}
}

// A saved instruction and a delivered block describe different events.
// Show them together only for the exact submission matched to both records.
function savedConditions(row, observation) {
  if (observation.status !== 'matched' || !row?.turnHash || !row.textHash ||
      !Number.isSafeInteger(row.cursor) || row.cursor < 1 || !row.saved) return {}
  const validTime = value => typeof value === 'string' && value.length === 24 &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
  const { at, deadline, tier } = row.saved
  if (!validTime(at) || at < row.at || at > row.preparedAt || row.preparedAt > observation.submittedAt ||
      !validTime(observation.submittedAt) || !validTime(observation.receivedAt) ||
      observation.receivedAt < observation.submittedAt) return {}
  const saved = { at }
  if (deadline !== undefined) {
    if (deadline !== 'withdraw' && (!validTime(deadline) || deadline <= at ||
        Date.parse(deadline) - Date.parse(row.at) > 30 * DAY)) return {}
    saved.deadline = deadline
  }
  if (tier !== undefined) {
    if (!['withdraw','standard','fast'].includes(tier)) return {}
    saved.tier = tier
  }
  return deadline === undefined && tier === undefined ? {} : { saved }
}

// The public projection only carries an ordinal and two observed clocks.
// The session-specific page and edition fingerprints never enter a reader.
function connectEditions(entries, snapshots) {
  const unique = row => entries.filter(e => (e.submittedAt ?? e.at) === row.submittedAt).length === 1
  for (const [i,row] of entries.entries()) {
    const marks = snapshots.get(row)
    if (!marks) continue
    row.editions = marks.map(({pageHash,editionHash,rev,stale}) => {
      const mark = {rev,stale}
      if (!unique(row)) return mark
      for (let j = i+1; j < entries.length; j++) {
        const prior = entries[j], earlier = snapshots.get(prior)
        if (!earlier) continue
        const slot = earlier.findIndex(page => page.pageHash === pageHash)
        if (slot < 0) continue
        // A conflicting or concurrent observation cannot be bypassed by
        // jumping to an older, more convenient version of the same page.
        const previous = earlier[slot]
        if (!unique(prior) || !(prior.receivedAt < row.submittedAt) ||
            (rev === previous.rev) !== (editionHash === previous.editionHash)) break
        const {submittedAt,receivedAt} = prior
        mark.prior = {submittedAt,receivedAt,slot:slot+1}
        break
      }
      return mark
    })
  }
}

function editionEvidence(prepared, observation) {
  if (observation.status !== 'matched' || observation.hookReceipt !== true) return
  const source = prepared?.editions
  if (!Array.isArray(source) || !source.length || source.length > 32 || source.length !== prepared.included) return
  const seen = new Set()
  const hash = key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key)
  const picked = []
  for (const record of source) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || Reflect.ownKeys(record).length !== 4) return
    const get = key => Object.getOwnPropertyDescriptor(record,key)?.value
    const pageHash = get('pageHash'), editionHash = get('editionHash'), rev = get('rev'), stale = get('stale')
    if (!hash(pageHash) || !hash(editionHash) || seen.has(pageHash) ||
        !Number.isSafeInteger(rev) || rev < 1 || typeof stale !== 'boolean') return
    picked.push({pageHash,editionHash,rev,stale})
    seen.add(pageHash)
  }
  return picked
}

function observedEntries(windows,options) {
  const {sessionId,scope,rows} = options
  const prepared = new Map(rows.map(row => [row.serial,{status:'prepared',...preparation(row)}]))
  const earliest = Math.min(...rows.map(row => Date.parse(row.at)))
  const observed = [], snapshots = new Map()
  const add = (serial, observation) => {
    const source = rows.find(row => row.serial === serial)
    const conditions = options.includeSequence ? savedConditions(source, observation) : {}
    const entry = {...prepared.get(serial),...observation,...conditions}
    const editions = options.includeSequence && editionEvidence(source, observation)
    if (editions) snapshots.set(entry,editions)
    observed.push(entry)
    prepared.delete(serial)
  }
  for (const [turn,lines] of windows ?? []) {
    const digest = promptDigest(scope,sessionId,'turn',turn)
    if (rows.some(row => row.turnHash === digest)) {
      const {serial,...result} = measurePromptTrace(lines,options)
      if (result.status !== 'matched' || !prepared.has(serial)) continue
      add(serial,result)
    } else if (options.allowUnpaired) {
      const result = measureHostPrompt(lines,options)
      if (result.status === 'host' && Date.parse(result.receivedAt) < earliest) observed.push(result)
    }
  }
  if (windows) for (const {serial,...observation} of options.cursors.observations()) {
    if (!prepared.has(serial)) continue
    add(serial,observation)
  }
  const entries = [...observed,...prepared.values()]
    .sort((a,b) => Date.parse(b.submittedAt ?? b.at) - Date.parse(a.submittedAt ?? a.at)).slice(0,limit)
  if (snapshots.size) connectEditions(entries,snapshots)
  return entries
}

// Read only in the local command invoked by the owner of this conversation.
// Never invoked while constructing a hook, a public graph, or a model input.
export function currentPromptTrace({env,root,store,now=Date.now(),onValidate,includeSequence=false}) {
  try {
    const sessionId = env.CODEX_THREAD_ID ?? env.CODEX_SESSION_ID
    if (typeof sessionId !== 'string' || !nativeId.test(sessionId) ||
        !Number.isSafeInteger(now) || store.rootKey !== rootKeyOf(root) ||
        root !== fs.realpathSync(root) || codexPromptMode(env,store,sessionId) !== 'session') return unavailable()
    const since = store.codexPromptSince(sessionId)
    const scope = capabilityDeliveryScope(env,root,{pinnedOnly:true})
    if (!since || !scope) return unavailable()
    const start = since === 'legacy' ? 0 : Date.parse(since)
    if (!Number.isFinite(start) || start > now) return unavailable()
    const cutoff = Math.max(now - 14 * DAY,start)
    const boundary = store.promptTraceBoundary(sessionId,scope)
    if (!boundary || !Number.isSafeInteger(boundary.count) || boundary.count < 0 || boundary.count > limit ||
        typeof boundary.hasOtherScope !== 'boolean' || typeof boundary.atLimit !== 'boolean') return unavailable()
    const readRows = current => current.promptTraces(sessionId,scope,{
      includeConditions:includeSequence === true,includeEditions:includeSequence === true,
    })
    const rows = readRows(store)
    if (rows.length !== boundary.count || rows.some(r => !(Date.parse(r.at) >= cutoff && Date.parse(r.preparedAt) <= now)))
      return unavailable()
    // A missing match can mean a different profile or an evicted record.
    // A legacy opt-in has no start clock for independent host observations.
    const allowUnpaired = since !== 'legacy' && !boundary.hasOtherScope && !boundary.atLimit
    const home = env.CODEX_HOME ?? path.join(env.HOME ?? os.homedir(),'.codex')
    const window = (allowUnpaired || rows.length) && readWindow(home,sessionId,root,rows)
    const options = {sessionId,cwd:root,scope,rows,now,allowUnpaired,includeSequence:includeSequence === true}
    const cursors = window && cursorSubmissions(window,options)
    const windows = window && promptWindows(window,cutoff,now,scope,sessionId,cursors.observe)
    if (allowUnpaired && !windows && !rows.length) return unavailable()
    const entries = observedEntries(windows || null,{...options,cursors})
    const validate = (current = store) => {
      try {
        const last = current.promptTraceBoundary(sessionId,scope)
        return last?.count === boundary.count && last.hasOtherScope === boundary.hasOtherScope &&
          last.atLimit === boundary.atLimit && current.rootKey === rootKeyOf(root) &&
          (env.CODEX_THREAD_ID ?? env.CODEX_SESSION_ID) === sessionId &&
          current.codexPromptSince(sessionId) === since && codexPromptMode(env,current,sessionId) === 'session' &&
          root === fs.realpathSync(root) && capabilityDeliveryScope(env,root,{pinnedOnly:true}) === scope &&
          JSON.stringify(readRows(current)) === JSON.stringify(rows)
      } catch { return false }
    }
    if (!validate()) return unavailable()
    onValidate?.(validate)
    return {status:'available',entries,hostAvailable:!!windows,trimmed:!!window?.trimmed,
      ...(allowUnpaired ? {} : {unpairedHidden:true})}
  } catch { return unavailable() }
}

// Explicit local migration only. Walk back to the open task, never to a
// different conversation. The hook and the ordinary reader stay on their
// much smaller windows. A partial or oversized turn cannot establish that
// no later instruction superseded the one being restored.
const migrationBytes = 64 * 1024 * 1024
const recordBytes = 2 * 1024 * 1024
function activeTurnOffset(fd,begin,size,decode) {
  const floor = Math.max(begin-1,size-migrationBytes-1)
  let end = size
  let suffix = Buffer.alloc(0)
  while (end > floor) {
    const pos = Math.max(floor,end-eventBytes)
    const block = readBlock(fd,pos,end-pos)
    if (end === size && block.at(-1) !== 10) return
    const data = suffix.length ? Buffer.concat([block,suffix]) : block
    let high = data.length - Number(end === size)
    while (high > 0) {
      const sep = data.lastIndexOf(10,high-1)
      if (high-sep-1 > recordBytes) return
      if (sep < 0) break
      const line = data.subarray(sep+1,high)
      if (line.includes('"task_started"')) {
        const row = decode(line)
        if (row.type === 'event_msg' && row.payload?.type === 'task_started') return pos+sep+1
      }
      high = sep
    }
    suffix = data.subarray(0,high)
    end = pos
  }
}

function *turnRecords(fd,lo,hi,decode) {
  let pending = Buffer.alloc(0)
  for (let pos=lo;pos<hi;pos+=eventBytes) {
    const block = readBlock(fd,pos,Math.min(hi-pos,eventBytes))
    const bytes = pending.length ? Buffer.concat([pending,block]) : block
    const base = pos-pending.length
    let a = 0
    for (let b=bytes.indexOf(10);b>=0;b=bytes.indexOf(10,a)) {
      if (b-a > recordBytes) throw new Error('Record too large')
      yield {offset:base+a,row:decode(bytes.subarray(a,b))}
      a = b+1
    }
    pending = bytes.subarray(a)
    if (pending.length > recordBytes) throw new Error('Record too large')
  }
  if (pending.length) throw new Error('Incomplete turn')
}

// Only the user's plain submissions enter the resolver. A task notification
// cannot supply a condition or take the place of a missing user record.
function conditionEvidence(stream,{header,rows,sessionId,cwd,scope,since,now}) {
  const digest = (kind,value) => promptDigest(scope,sessionId,kind,value)
  const inputs = [], evidence = [], counts = new Map()
  let start, turn, context = false, pending, count = 0
  let previous = Date.parse(header.timestamp)
  const cutoff = Math.max(now-14*DAY,since === 'legacy' ? 0 : Date.parse(since))
  if (!Number.isFinite(cutoff) || !Number.isFinite(previous)) return
  const note = id => {
    if (typeof id !== 'string') return
    const key = id.startsWith('msg_') ? id.slice(4) : id
    counts.set(key,(counts.get(key) || 0)+1)
  }
  for (const {offset,row} of stream) {
    const {type,payload:p,timestamp} = row
    const time = Date.parse(timestamp)
    if (++count > 100000 || !p || typeof p !== 'object' || Array.isArray(p) ||
        !Number.isSafeInteger(time) || new Date(time).toISOString() !== timestamp ||
        time > now || time < previous || time < cutoff) return
    previous = time
    if (!start) {
      if (type !== 'event_msg' || p.type !== 'task_started' || typeof p.turn_id !== 'string') return
      start = row
      turn = p.turn_id
    } else if (type === 'session_meta' || (type === 'event_msg' &&
        ['task_started','task_complete','turn_aborted','user_message'].includes(p.type))) return
    if ([row,p].some(v => [v.turn_id,v.turnId,v.root_turn_id,v.rootTurnId].some(id => id != null && id !== turn) ||
        [v.thread_id,v.threadId,v.session_id,v.sessionId].some(id => id != null && id !== sessionId))) return
    if (type === 'turn_context') {
      if (p.turn_id !== turn || p.cwd !== cwd) return
      context = true
    }
    if (type === 'response_item') note(p.id)
    if (type === 'event_msg' && p.type === 'item_completed') {
      note(p.item?.id)
      note(p.item?.client_id)
    }
    if (pending) {
      const user = pending.row
      const match = checkConditionInput({header,start,user,completion:row,first:!inputs.length,sessionId,cwd,now})
      if (!match || (!inputs.length && match.kind !== 'direct') || evidence.length >= 1024) return
      const text = user.payload.content[0].text
      const ids = [user.payload.id.slice(4),p.item.id]
      if (p.item.client_id != null) ids.push(p.item.client_id)
      const promptHash = digest('prompt',text)
      evidence.push({ids,at:match.at,cursor:pending.offset,promptHash,kind:match.kind})
      if (match.kind === 'direct') {
        if (inputs.length >= limit || text.length > 16384) return
        inputs.push({at:match.at,text})
      }
      pending = null
    } else if (type === 'response_item' && p.role === 'user') {
      if (!context) return
      pending = {row,offset}
    } else if (p.item?.type === 'UserMessage' || p.role === 'user' || p.type === 'user_message') return
  }
  if (pending || !inputs.length || evidence.some(e => e.ids.some(id => counts.get(id) !== 1))) return
  const turnHash = digest('turn',turn)
  const same = rows.filter(r => r.turnHash === turnHash)
  if (!same.length || same[0] !== rows[0]) return
  // Require a preparation on this pin in this turn. Before installation,
  // the initial host input may lack a trace. Every intervening direct
  // submission, including later corrections, must have its own exact cursor.
  const matched = new Set()
  for (const r of same) {
    const e = evidence.find(v => v.cursor === r.cursor)
    if (!e || matched.has(e) || e.promptHash !== r.promptHash || r.at < start.timestamp || r.preparedAt > e.at) return
    matched.add(e)
  }
  if (![...matched].some(e => e.kind === 'direct') ||
      evidence.slice(1).some(e => e.kind === 'direct' && !matched.has(e))) return
  const conditions = resolveMissingConditions(inputs,now)
  if (!conditions) return
  const proof = digest('conditions-v1',[turnHash,since,same.map(r => r.serial),evidence,conditions])
  return {proof,...conditions}
}

// Reviewing a candidate is read-only. Applying it always rereads the same
// current turn and requires the exact review digest. Neither operation
// invokes a hook, calls the model, or imports old grants or delivery events.
export function recoverCurrentConditions({env,root,store,now=Date.now(),proof}) {
  const unavailable = {status:'unavailable'}
  try {
    const sessionId = env.CODEX_THREAD_ID ?? env.CODEX_SESSION_ID
    if (typeof sessionId !== 'string' || !nativeId.test(sessionId) ||
        (env.CODEX_SESSION_ID != null && env.CODEX_SESSION_ID !== sessionId) ||
        env.EGDESK_DEV_WIKI_READONLY === 'on' || !Number.isSafeInteger(now) ||
        root !== fs.realpathSync(root) || store.rootKey !== rootKeyOf(root) ||
        codexPromptMode(env,store,sessionId) !== 'session') return unavailable
    const since = store.codexPromptSince(sessionId)
    const scope = capabilityDeliveryScope(env,root,{pinnedOnly:true})
    if (!scope || !since) return unavailable
    const boundary = store.promptTraceBoundary(sessionId,scope)
    const rows = store.promptTraces(sessionId,scope)
    if (!rows.length || boundary?.count !== rows.length || boundary.hasOtherScope !== false ||
        boundary.atLimit !== false || rows.length >= limit) return unavailable
    const home = env.CODEX_HOME ?? path.join(env.HOME ?? os.homedir(),'.codex')
    const file = sessionFile(home,sessionId)
    if (!file) return unavailable
    const fd = fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const info = fs.fstatSync(fd)
      if (!info.isFile() || !isOwnedAndPrivate(file,info) || !Number.isSafeInteger(info.size)) return unavailable
      const decoder = new TextDecoder('utf-8',{fatal:true})
      const decode = bytes => JSON.parse(decoder.decode(bytes))
      const head = readBlock(fd,0,Math.min(info.size,headerBytes))
      const end = head.indexOf(10)
      if (end <= 0) return unavailable
      const header = decode(head.subarray(0,end))
      if (header.type !== 'session_meta' || header.payload?.id !== sessionId ||
          header.payload?.cwd !== root || header.payload?.thread_source !== 'user') return unavailable
      const offset = activeTurnOffset(fd,end+1,info.size,decode)
      if (!offset) return unavailable
      const evidence = conditionEvidence(turnRecords(fd,offset,info.size,decode),
        {header,rows,sessionId,cwd:root,scope,since,now})
      if (!evidence || store.codexPromptSince(sessionId) !== since ||
          codexPromptMode(env,store,sessionId) !== 'session' ||
          root !== fs.realpathSync(root) || capabilityDeliveryScope(env,root,{pinnedOnly:true}) !== scope ||
          JSON.stringify(store.promptTraces(sessionId,scope)) !== JSON.stringify(rows) ||
          sessionFile(home,sessionId) !== file) return unavailable
      const current = fs.lstatSync(file)
      if (current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size ||
          current.ctimeMs !== info.ctimeMs || current.mtimeMs !== info.mtimeMs) return unavailable
      if (proof === undefined) return {status:'candidate',...evidence}
      if (proof !== evidence.proof) return unavailable
      const restored = store.recoverSessionConditions(sessionId,{scope,...evidence})
      return restored ? {status:'restored',...restored} : {status:'unchanged'}
    } finally { fs.closeSync(fd) }
  } catch { return unavailable }
}
