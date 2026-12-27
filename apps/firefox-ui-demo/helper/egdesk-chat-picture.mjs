import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { chatError, publicText, verifyLocalFile } from './codex-chat-values.mjs'
import { modelTakesPictures } from './codex-model-catalog.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { isOwnedAndPrivate } from './egdesk-private-files.mjs'
import { cleanPicture } from './egdesk-profile-store.mjs'
import { isProtectedFilePath } from './egdesk-protected-path.mjs'

// Pictures a person puts on a conversation: checked, stripped of what a photo
// carries besides the picture (place, camera, time), and handed to the engine
// with the words they belong to. Nothing here decodes pixels: a picture that
// has to be redrawn (too large, turned, moving) goes back to the screen, which
// draws it in Firefox's separate process and sends the new bytes.
//
// Until a message is accepted the bytes are in memory only. An ordinary
// conversation then keeps them on this computer beside its words, and deleting
// the conversation deletes them. A conversation started without saved history
// never writes them.
export const CHAT_PICTURE_LIMIT = 5 // in one message
export const MAX_CHAT_PICTURE_BYTES = 2 * 1024 * 1024 // five as base64 stay under Claude's 16 Mi-character input line
export const MAX_CHAT_PICTURE_SIDE = 2000
// Codex returns every earlier picture when a conversation is opened again, and
// an answer over 32 MiB is dropped (codex-app-server-rpc.mjs). 16 MiB is about
// 21 Mi characters of base64, which leaves room for the rest of the talk.
// Every sending counts, also of a picture sent before: it is written into the
// conversation again. A branched conversation begins with what its source held.
export const MAX_ROOM_PICTURE_BYTES = 16 * 1024 * 1024
const MAX_MEMORY_BYTES = 64 * 1024 * 1024
const MAX_SOURCE_BYTES = 4 * 1024 * 1024 // before the metadata is taken off
const MAX_BODY = 6 * 1024 * 1024
export const CHAT_PICTURE_ENGINES = Object.freeze(['codex', 'claude'])
const CHAT_PICTURE_ENGINES_MULTIMODAL = Object.freeze([...CHAT_PICTURE_ENGINES, 'antigravity']) // only with antigravityPictures (EGDESK_MULTIMODAL_DOCS)
const PICTURE_ID = /^pic-[0-9a-f]{64}$/
const EXTENSIONS = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' })
const SENT_FILE = 'sent' // how many bytes of pictures went into the conversation
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

const sha256 = value => createHash('sha256').update(value).digest('hex')
const pictureName = value => publicText(String(value ?? '').split(/[\\/]+/).pop(), 200).trim() || '그림'
const publicRow = ({ pictureId, name, mediaType, width, height, byteSize }) => ({ pictureId, name, mediaType, width, height, byteSize })
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function createChatPictures({ dataDir = null, antigravityPictures = false } = {}) {
  const engines = antigravityPictures === true ? CHAT_PICTURE_ENGINES_MULTIMODAL : CHAT_PICTURE_ENGINES
  const root = dataDir ? path.join(dataDir, 'chat-pictures') : null
  const held = new Map() // pictureId -> { row, bytes }, least recently used first
  const rooms = new Map() // clientThreadId -> pictureIds sent there, so a deletion also empties memory
  const sent = new Map() // clientThreadId -> bytes sent there, each time counted; an ordinary conversation keeps the number beside its pictures
  let heldBytes = 0

  const drop = id => {
    const entry = held.get(id)
    if (entry) { held.delete(id); heldBytes -= entry.bytes.length }
  }
  const hold = entry => {
    drop(entry.row.pictureId)
    held.set(entry.row.pictureId, entry)
    heldBytes += entry.bytes.length
    while (heldBytes > MAX_MEMORY_BYTES && held.size > 1) drop(held.keys().next().value)
    return entry
  }
  const roomDir = clientThreadId => (root && typeof clientThreadId === 'string' && clientThreadId ? path.join(root, sha256(clientThreadId)) : null)
  const roomFiles = clientThreadId => {
    const dir = roomDir(clientThreadId)
    if (!dir) return []
    try { return fs.readdirSync(dir).filter(name => /^pic-[0-9a-f]{64}\.(?:png|jpg|webp)$/.test(name)).map(name => path.join(dir, name)) } catch { return [] }
  }
  const anywhere = pictureId => {
    if (!root) return null
    let folders = []
    try { folders = fs.readdirSync(root).filter(name => /^[0-9a-f]{64}$/.test(name)) } catch {}
    for (const folder of folders) for (const extension of Object.values(EXTENSIONS)) {
      const file = path.join(root, folder, `${pictureId}.${extension}`)
      if (fs.existsSync(file)) return file
    }
    return null
  }
  const privateDir = dir => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!isOwnedAndPrivate(dir, undefined, 0o077)) throw chatError('CHAT_PICTURE_STORE', 'The folder for sent pictures is not private', 503)
  }
  const replaceFile = (file, data) => {
    const temporary = path.join(path.dirname(file), `.${path.basename(file).split('.')[0]}.${randomBytes(6).toString('hex')}`)
    try {
      fs.writeFileSync(temporary, data, { flag: 'wx', mode: 0o600 })
      fs.renameSync(temporary, file)
    } finally { try { fs.unlinkSync(temporary) } catch {} }
  }
  // The larger of what is remembered and written down. Pictures kept for a message the engine refused did not go, so the files
  // are added up only when there is no number or a damaged one: that never lets more in.
  const sentIn = clientThreadId => {
    let written = null
    try { written = fs.readFileSync(path.join(roomDir(clientThreadId), SENT_FILE), 'utf8') } catch {}
    const known = [sent.get(clientThreadId), written !== null && /^\d{1,15}$/.test(written) ? Number(written) : undefined].filter(value => value !== undefined)
    if (known.length) return Math.max(...known)
    let kept = 0
    for (const file of roomFiles(clientThreadId)) { try { kept += fs.statSync(file).size } catch {} }
    return kept
  }
  const setSent = (clientThreadId, total, dir) => {
    const left = Math.max(0, total), empty = !left && !roomFiles(clientThreadId).length
    if (empty) sent.delete(clientThreadId); else sent.set(clientThreadId, left)
    if (!dir) return
    if (empty) fs.rmSync(path.join(dir, SENT_FILE), { force: true }); else replaceFile(path.join(dir, SENT_FILE), String(left))
  }
  const clean = bytes => cleanPicture(bytes, { maxBytes: MAX_SOURCE_BYTES, maxSide: MAX_CHAT_PICTURE_SIDE })

  function find(pictureId, clientThreadId) {
    if (typeof pictureId !== 'string' || !PICTURE_ID.test(pictureId)) return null
    const kept = held.get(pictureId)
    if (kept) return hold(kept)
    // The screen names a conversation anew while its account is being looked up after a restart, and a branched one has a name of its own:
    // the picture is then in another folder. Its ID is what is in it, so what is found there is that very picture.
    const file = roomFiles(clientThreadId).find(name => path.basename(name).startsWith(`${pictureId}.`)) || anywhere(pictureId)
    if (!file) return null
    try {
      const bytes = fs.readFileSync(file)
      if (`pic-${sha256(bytes)}` !== pictureId) return null // changed outside EG-Desk
      const { mediaType, width, height } = clean(bytes)
      return hold({ bytes, row: { pictureId, name: '그림', mediaType, width, height, byteSize: bytes.length } })
    } catch { return null }
  }

  return {
    /** { name, path?, relativePath?, imageBase64 } → the picture as it will be sent, or the reason it cannot be. */
    async add(input) {
      if (!plainObject(input) || Object.keys(input).some(key => !['name', 'path', 'relativePath', 'imageBase64'].includes(key)) ||
          ['name', 'path', 'relativePath'].some(key => input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > 4096))) {
        throw chatError('CHAT_PICTURE_INPUT', 'Send {name, path?, relativePath?, imageBase64}')
      }
      const refused = () => chatError('CHAT_PICTURE_PROTECTED', 'A file with this name is protected and is not sent', 403)
      if ([input.name, input.path, input.relativePath].some(value => value && isProtectedFilePath(value))) throw refused()
      if (input.path !== undefined && !await verifyLocalFile(input.path)) throw refused()
      const text = input.imageBase64
      if (typeof text !== 'string' || !BASE64.test(text)) throw chatError('CHAT_PICTURE_INPUT', 'imageBase64 must be plain base64')
      let picture
      try {
        picture = clean(Buffer.from(text, 'base64'))
      } catch { throw chatError('CHAT_PICTURE_REDRAW', 'This picture has to be drawn again before it can be sent', 422) }
      // A turned photo is drawn upright first: an engine need not read the turn mark.
      if (picture.orientation || picture.bytes.length > MAX_CHAT_PICTURE_BYTES) throw chatError('CHAT_PICTURE_REDRAW', 'This picture has to be drawn again before it can be sent', 422)
      const row = { pictureId: `pic-${sha256(picture.bytes)}`, name: pictureName(input.name || input.relativePath || input.path), mediaType: picture.mediaType, width: picture.width, height: picture.height, byteSize: picture.bytes.length }
      hold({ row, bytes: picture.bytes })
      return publicRow(row)
    },
    read(pictureId, clientThreadId) {
      const entry = find(pictureId, clientThreadId)
      return entry ? { ...publicRow(entry.row), imageBase64: entry.bytes.toString('base64') } : null
    },
    /**
     * The pictures of one new message, checked before anything of it is saved or
     * sent: refusing here leaves the message with the person. null = none.
     */
    forMessage(list, { engineId, model = null, clientThreadId }) {
      if (list === undefined || list === null) return null
      if (!Array.isArray(list) || list.some(item => !plainObject(item) || Object.keys(item).some(key => key !== 'pictureId' && key !== 'name') ||
          typeof item.pictureId !== 'string' || !PICTURE_ID.test(item.pictureId) || (item.name !== undefined && (typeof item.name !== 'string' || item.name.length > 4096)))) {
        throw chatError('CHAT_PICTURE_INPUT', 'pictures must be a list of {pictureId, name}')
      }
      if (!list.length) return null
      if (list.length > CHAT_PICTURE_LIMIT || new Set(list.map(item => item.pictureId)).size !== list.length) throw chatError('CHAT_PICTURE_LIMIT', `At most ${CHAT_PICTURE_LIMIT} different pictures go with one message`, 409)
      if (!engines.includes(engineId)) throw chatError('CHAT_PICTURE_ENGINE', 'This AI engine connection does not take pictures', 409)
      if (engineId === 'codex' && !modelTakesPictures(model)) throw chatError('CHAT_PICTURE_MODEL', 'The chosen model does not take pictures', 409)
      const entries = list.map(item => {
        if (item.name && isProtectedFilePath(item.name)) throw chatError('CHAT_PICTURE_PROTECTED', 'A file with this name is protected and is not sent', 403)
        const entry = find(item.pictureId, clientThreadId)
        if (!entry) throw chatError('CHAT_PICTURE_MISSING', 'A picture is no longer here; attach it again', 409)
        return { bytes: entry.bytes, row: { ...entry.row, name: pictureName(item.name || entry.row.name) } }
      })
      if (sentIn(clientThreadId) + entries.reduce((sum, entry) => sum + entry.bytes.length, 0) > MAX_ROOM_PICTURE_BYTES) {
        throw chatError('CHAT_PICTURE_ROOM_LIMIT', 'This conversation already holds as many pictures as can be opened again', 409)
      }
      return {
        rows: entries.map(entry => publicRow(entry.row)),
        parts: entries.map(entry => ({ type: 'image', url: `data:${entry.row.mediaType};base64,${entry.bytes.toString('base64')}` })),
        entries,
      }
    },
    /**
     * Called right before the message is saved; the returned function takes back only what this call wrote.
     * With { keepFiles: true } it takes back the count alone: the engine refused the message, and its pictures wait for the next try.
     */
    keep(pictures, { clientThreadId, stateless = false }) {
      if (clientThreadId) {
        const ids = rooms.get(clientThreadId) || new Set()
        for (const { row } of pictures.entries) ids.add(row.pictureId)
        rooms.set(clientThreadId, ids)
      }
      const dir = stateless ? null : roomDir(clientThreadId)
      const written = [], before = sentIn(clientThreadId), bytes = pictures.entries.reduce((sum, entry) => sum + entry.bytes.length, 0)
      let counted = 0
      const undo = ({ keepFiles = false } = {}) => {
        const left = sentIn(clientThreadId) - counted
        if (!keepFiles) for (const file of written.splice(0)) { try { fs.unlinkSync(file) } catch {} }
        if (counted) { try { setSent(clientThreadId, left, dir) } catch {} }
        counted = 0
      }
      if (clientThreadId && !dir) { counted = bytes; setSent(clientThreadId, before + bytes) }
      if (!dir) return undo
      try {
        privateDir(root)
        privateDir(dir)
        const present = new Set(roomFiles(clientThreadId))
        for (const { row, bytes } of pictures.entries) {
          const file = path.join(dir, `${row.pictureId}.${EXTENSIONS[row.mediaType]}`)
          if (present.has(file)) continue
          replaceFile(file, bytes)
          written.push(file)
        }
        counted = bytes
        setSent(clientThreadId, before + bytes, dir)
      } catch (error) {
        undo()
        throw error?.code === 'CHAT_PICTURE_STORE' ? error : chatError('CHAT_PICTURE_STORE', 'The picture could not be kept on this computer, so the message was not sent', 503)
      }
      return undo
    },
    /**
     * A branch holds the pictures of the conversation it came from: its count begins there, and it has files of its own.
     * after: the pictures sent there after the point the branch begins at, once for each sending; before: the ids of those sent up to it.
     */
    branched(fromClientThreadId, clientThreadId, { after = [], before = [] } = {}) {
      const total = sentIn(fromClientThreadId) - after.reduce((sum, row) => sum + row.byteSize, 0), dir = roomDir(clientThreadId)
      if (total <= 0) return
      sent.set(clientThreadId, total)
      if (!dir) return
      const later = new Set(after.map(row => row.pictureId).filter(id => !before.includes(id)))
      try {
        privateDir(root); privateDir(dir); setSent(clientThreadId, total, dir)
        for (const file of roomFiles(fromClientThreadId)) if (!later.has(path.basename(file).split('.')[0])) replaceFile(path.join(dir, path.basename(file)), fs.readFileSync(file))
      } catch {} // the branch stands; until a restart the number is in memory, and the pictures are read where they were
    },
    forgetConversation(clientThreadId) {
      const ids = new Set(rooms.get(clientThreadId) || [])
      const dir = roomDir(clientThreadId)
      for (const file of roomFiles(clientThreadId)) ids.add(path.basename(file).split('.')[0])
      rooms.delete(clientThreadId)
      sent.delete(clientThreadId)
      const elsewhere = new Set([...rooms.values()].flatMap(set => [...set]))
      for (const id of ids) if (!elsewhere.has(id)) drop(id)
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
      return ids.size
    },
  }
}

/** The part of a send that carries pictures (codex-chat-runtime.mjs send). null when the message has none. */
export function picturesForSend(chat, body, { engineId, slot, model, clientThreadId, conversationId }) {
  if (body.pictures === undefined || (Array.isArray(body.pictures) && !body.pictures.length)) return null
  if (!chat.pictures) throw chatError('CHAT_PICTURE_ENGINE', 'Pictures cannot be sent here', 409)
  let used = model ?? (conversationId ? chat.threads.get(conversationId)?.model : null) ?? null
  if (!used && engineId === 'codex') { try { used = chat.engines.get(engineId)?.models?.(slot)?.find(row => row.isDefault)?.id ?? null } catch {} }
  return chat.pictures.forMessage(body.pictures, { engineId, model: used, clientThreadId })
}

/**
 * POST /chat/pictures {name, path?, relativePath?, imageBase64} → 201 {pictureId, name, mediaType, width, height, byteSize}
 * GET  /chat/pictures/:pictureId[?clientThreadId=]              → the same with imageBase64
 */
export function createChatPictureHttpHandler({ pictures, port = 39218, readJson = readJsonBody }) {
  return async (req, res, url) => {
    const match = /^\/chat\/pictures(?:\/(pic-[0-9a-f]{64}))?$/.exec(url.pathname)
    if (!match) return false
    try {
      if (!guardBridgeRequest(req, port)) throw chatError('CHAT_LOOPBACK_REQUIRED', 'Untrusted picture request origin', 403)
      if (req.method === 'POST' && !match[1]) sendJson(res, 201, await pictures.add(await readJson(req, { maxBytes: MAX_BODY })))
      else if (req.method === 'GET' && match[1]) {
        const picture = pictures.read(match[1], url.searchParams.get('clientThreadId'))
        if (!picture) throw chatError('CHAT_PICTURE_MISSING', 'This picture is not kept here', 404)
        sendJson(res, 200, picture)
      } else throw chatError('METHOD_NOT_ALLOWED', 'Method not allowed', 405)
    } catch (error) {
      sendJson(res, Number.isInteger(error?.httpStatus) ? error.httpStatus : 500, { code: typeof error?.code === 'string' ? error.code : 'CHAT_PICTURE_FAILED', error: publicText(extractErrorText(error), 500) || 'The picture request failed' })
    }
    return true
  }
}
