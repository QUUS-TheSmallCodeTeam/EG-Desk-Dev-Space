import { createEGDeskCodeEditor, loadEGDeskCodeEditorBundle } from './EGDeskCodeEditor.sys.mjs'
import { extractErrorCode, extractErrorText } from './EGDeskErrorText.sys.mjs'
import { createEGDeskFilePicture } from './EGDeskFilePicture.sys.mjs'

export const EGDESK_FILE_CLIENT_ENDPOINTS = Object.freeze({
  openPickerChannel: '/v1/files/picker/channel',
  beginPicker: '/v1/files/picker/begin', completePicker: '/v1/files/picker/complete',
  registerRoot: '/v1/files/roots', releaseRoot: '/v1/files/roots/release', listDirectory: '/v1/files/list', search: '/v1/files/search', searchContents: '/v1/files/search/contents', readFile: '/v1/files/read',
  createDraft: '/v1/files/drafts/create', readDraft: '/v1/files/drafts/read', updateDraft: '/v1/files/drafts/update',
  saveDraft: '/v1/files/drafts/save', diffDraft: '/v1/files/drafts/diff', sourceStatus: '/v1/files/drafts/source-status', reconnectDraft: '/v1/files/drafts/reconnect', saveAs: '/v1/files/save-as',
  gitStatus: '/v1/files/git/status', gitChanges: '/v1/files/git/changes', gitFileDiff: '/v1/files/git/diff',
  resolvePath: '/v1/files/resolve', saveOriginal: '/v1/files/drafts/save-original',
  revertReviewed: '/v1/files/review/revert', deleteCreated: '/v1/files/review/delete-created',
  attachProject: '/v1/files/projects/attach', openProject: '/v1/files/projects/open', inheritRoomProject: '/v1/files/projects/inherit',
  detachProject: '/v1/files/projects/detach', setProjectScripts: '/v1/files/projects/scripts', suggestProjectScripts: '/v1/files/projects/script-suggestions',
  // EGDESK_AGENT_PROJECTS (default off: the bridge answers none of these)
  entrustProject: '/v1/files/projects/entrust', withdrawProject: '/v1/files/projects/withdraw', renameProject: '/v1/files/projects/rename',
  listAgentProjects: '/v1/files/projects/agent', listProjects: '/v1/files/projects/list',
  bindAgentProjectRoom: '/v1/files/projects/bind-room',
})

// Display parts load on first use: EGDeskDiffView and EGDeskRunResult (1-D),
// EGDeskChangeReview (2-X) and EGDeskFileDocument (the first document read). A part that fails to load leaves the File
// view working with its plain layout instead of failing the whole card.
const FILE_VIEW_PARTS = Object.freeze({ diffView: 'EGDeskDiffView.sys.mjs', runResult: 'EGDeskRunResult.sys.mjs', changeReview: 'EGDeskChangeReview.mjs', fileDocument: 'EGDeskFileDocument.sys.mjs' })
export async function loadEGDeskFileViewPart(name) {
  const file = typeof name === 'string' && Object.hasOwn(FILE_VIEW_PARTS, name) ? FILE_VIEW_PARTS[name] : null
  if (!file) return null
  const url = new URL(file, import.meta.url).href
  try { if (typeof globalThis.ChromeUtils?.importESModule === 'function') return globalThis.ChromeUtils.importESModule(url) } catch {}
  try { return await import(url) } catch { return null }
}

export const BOARD_PROJECT_SELECT_REQUIRED_TEXT = '프로젝트를 연결할 보드를 먼저 선택해 주세요.'

// The file service's own limit for a working copy. Text past it could not be
// kept, so it is refused as it is typed instead of being lost at quit.
const MAX_TEXT_BYTES = 8 * 1024 * 1024

export const FILE_META_COPY = Object.freeze({
  sourceMissing: '원본 위치 확인 필요',
  sizeBytes: size => `${size}바이트`,
  checksumShort: sha256 => `확인값 ${String(sha256 || '').slice(0, 12)}`,
  techSummary: '기술 정보',
  sha256Full: sha256 => `SHA-256 ${sha256}`,
})

// Korean messages for the 2-X helper codes (original save, review, resolve).
const FILE_ERROR_MESSAGES = Object.freeze({
  NOT_IN_ROOT: '이 파일은 연결된 폴더 밖에 있어 열지 않습니다.',
  RESOURCE_UNAVAILABLE: '파일을 찾을 수 없거나 열 수 없습니다.',
  FILE_TOO_LARGE: '파일이 허용된 크기를 넘습니다.',
  EACCES: '읽을 권한이 없는 자료입니다',
  EPERM: '읽을 권한이 없는 자료입니다',
  SOURCE_RECONNECT_REQUIRED: '원본 파일 연결이 끊겼습니다. 원본을 다시 연결한 뒤 저장해 주세요. 작업사본은 유지됩니다.',
  SOURCE_MUTATION_UNAVAILABLE: '이 외부 원본은 여기서 안전하게 덮어쓸 수 없습니다.',
  SAVE_UNCERTAIN: '저장은 끝났지만 결과를 확인하지 못했습니다. 다시 저장하기 전에 파일을 확인해 주세요. 작업사본은 유지됩니다.',
  SAVE_FAILED: '원본에 저장하지 못했습니다. 원본은 바뀌지 않았고 작업사본은 유지됩니다.',
  RESOURCE_CHANGED: '원본 파일이 다른 파일로 바뀌었습니다. 원본을 다시 연결해 주세요. 작업사본은 유지됩니다.',
  PROJECT_RECONNECT_REQUIRED: '프로젝트 폴더를 다시 골라 주세요.',
  DRAFT_CONFLICT: '다른 카드에서 이 파일의 작업사본을 먼저 고쳤습니다.',
  BUFFER_CONFLICT: '다른 카드에서 이 파일의 작업사본을 먼저 고쳤습니다.',
})

// One letter per git state, as in VS Code's explorer; the label is what a
// screen reader hears. 'contains' marks a folder with changes inside. State
// names follow t3code toGitStatus (apps/web/src/components/diffs/
// diffFileTree.logic.ts:17-29, MIT) — pattern only.
export const EGDESK_GIT_STATE_LABELS = Object.freeze({
  modified: Object.freeze({ letter: 'M', label: '수정됨' }),
  added: Object.freeze({ letter: 'A', label: '새 파일' }),
  deleted: Object.freeze({ letter: 'D', label: '삭제됨' }),
  renamed: Object.freeze({ letter: 'R', label: '이름 바뀜' }),
  untracked: Object.freeze({ letter: 'U', label: '추적 안 함' }),
  conflicted: Object.freeze({ letter: 'C', label: '충돌' }),
  contains: Object.freeze({ letter: '•', label: '안에 변경 있음' }),
})

// gitStatus entries → stateFor(root-relative POSIX path). Keys are NFC so a
// Finder-made (NFD) Korean file name still finds git's precomposed path.
export function createEGDeskGitStateIndex(entries = []) {
  const files = new Map()
  const containing = new Set()
  const untrackedFolders = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry.relativePath !== 'string' || !entry.relativePath || entry.state === 'contains' || !Object.hasOwn(EGDESK_GIT_STATE_LABELS, entry.state)) continue
    const key = entry.relativePath.normalize('NFC')
    files.set(key, entry.state)
    if (entry.directory === true && entry.state === 'untracked') untrackedFolders.push(key)
    const parts = key.split('/')
    for (let depth = 1; depth < parts.length; depth++) containing.add(parts.slice(0, depth).join('/'))
  }
  return Object.freeze({
    size: files.size,
    stateFor(relativePath) {
      if (typeof relativePath !== 'string' || !relativePath) return null
      const key = relativePath.normalize('NFC')
      if (files.has(key)) return files.get(key)
      if (untrackedFolders.some(folder => key.startsWith(`${folder}/`))) return 'untracked'
      return containing.has(key) ? 'contains' : null
    },
  })
}

function validRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || relativePath.length > 1024 || relativePath.startsWith('/') || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\\]/.test(relativePath)) return false
  return relativePath.split('/').every(part => part && part !== '.' && part !== '..')
}

// The helper watcher's `file.changed` payload ({rootId, relativePath, change}),
// alone or inside a bus envelope. Anything else is ignored.
export function normalizeFileChangedEvent(event) {
  const payload = event && typeof event === 'object' && event.payload && typeof event.payload === 'object' ? event.payload : event
  if (!payload || typeof payload !== 'object') return null
  const { rootId, relativePath, change } = payload
  if (typeof rootId !== 'string' || !rootId || rootId.length > 512 || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(rootId)) return null
  if (!validRelativePath(relativePath)) return null
  return Object.freeze({ rootId, relativePath, change: change === 'rename' ? 'rename' : 'change' })
}

export function parentFolderOf(relativePath) {
  const at = String(relativePath).lastIndexOf('/')
  return at < 0 ? '' : String(relativePath).slice(0, at)
}

// 임시 이름 (TLOBJ3 / R4-L9): 파일 서비스 기본 실패 문구(기존 문구 재사용) 및 공통 오류 해석 옵션.
const FILE_REQUEST_FAILED_TEXT = '파일 요청에 실패했습니다.'
const FILE_ERROR_TEXT_OPTIONS = Object.freeze({ ignoreErrorCodes: Object.freeze(['FILE_REQUEST_FAILED']) })

// request(path, body, {headers}?) sends POST and returns parsed {ok,result}.
export function createEGDeskFileServiceCallbacks({ request }) {
  if (typeof request !== 'function') throw new TypeError('File request callback is required')
  return Object.fromEntries(Object.entries(EGDESK_FILE_CLIENT_ENDPOINTS).map(([name, path]) => [name, async (body, requestOptions) => {
    const packet = await request(path, body, requestOptions)
    if (packet?.ok !== true || !Object.hasOwn(packet, 'result')) {
      const errorText = extractErrorText(packet?.error, FILE_ERROR_TEXT_OPTIONS)
      const errorCode = extractErrorCode(packet) || 'FILE_REQUEST_FAILED'
      throw Object.assign(new Error(errorText), { code: errorCode, details: packet?.details })
    }
    return packet.result
  }]))
}

export function suggestEGDeskCopyName(fileName) {
  const name = typeof fileName === 'string' && fileName ? fileName : '파일.txt'
  const extensionAt = name.lastIndexOf('.')
  return extensionAt > 0 && extensionAt < name.length - 1
    ? `${name.slice(0, extensionAt)} 사본${name.slice(extensionAt)}`
    : `${name} 사본`
}

// Privileged Firefox requests omit Origin/Sec-Fetch-Site. The helper binds this
// native channel to an ephemeral nonce; never persist it or synthesize Origin.
export function createEGDeskNativeFilePickers({ service, pickDirectory, pickSaveFile }) {
  let channel = null, opening = null
  // Many files let go together all ask at once: they share the one channel being opened, for the helper keeps only a few.
  async function channelOptions() {
    if (!channel || typeof channel.token !== 'string' || !channel.token || !Number.isFinite(channel.expiresAt) || channel.expiresAt <= Date.now()) channel = await (opening ||= Promise.resolve(service.openPickerChannel({})).finally(() => { opening = null }))
    return Object.freeze({ headers: Object.freeze({ 'X-EGDesk-Picker-Channel': channel.token }) })
  }
  // register(selectionId, requestOptions) turns the consumed selection into
  // the result: a root (registerRoot) or a Board project (attachProject).
  async function select(purpose, picker, register = (selectionId, requestOptions) => service.registerRoot({ selectionId }, requestOptions)) {
    if (typeof picker !== 'function') throw new Error('파일 선택기가 연결되지 않았습니다.')
    let requestOptions = await channelOptions()
    let grant
    try { grant = await service.beginPicker({ purpose }, requestOptions) }
    catch (error) {
      if (error.code !== 'PICKER_CHANNEL_EXPIRED') throw error
      channel = null; requestOptions = await channelOptions()
      grant = await service.beginPicker({ purpose }, requestOptions)
    }
    let picked
    try {
      const selection = await picker()
      // Pin the native result before any renewal await. Neither a new default
      // nor a mutable picker result may substitute another destination.
      picked = selection && typeof selection === 'object'
        ? Object.freeze({ parentPath: selection.parentPath, fileName: selection.fileName }) : selection
    }
    catch (error) { await service.completePicker({ requestId: grant.requestId, cancelled: true }, requestOptions).catch(() => {}); throw error }
    const resolvedPath = purpose === 'folder'
      ? (typeof picked === 'string' ? picked : null)
      : (picked && typeof picked === 'object' && typeof picked.parentPath === 'string' ? picked.parentPath : null)
    if (picked !== undefined && picked !== null && picked !== '' && !resolvedPath) {
      await service.completePicker({ requestId: grant.requestId, cancelled: true }, requestOptions).catch(() => {})
      throw new Error('선택한 폴더의 연결 준비를 확인하지 못했습니다.')
    }
    const completeAndRegister = async currentGrant => {
      const completed = await service.completePicker({ requestId: currentGrant.requestId, ...(resolvedPath ? { absolutePath: resolvedPath } : { cancelled: true }) }, requestOptions)
      if (completed.cancelled) return null
      const root = await register(completed.selectionId, requestOptions)
      if (root?.cancelled) return null
      return { root, picked }
    }
    try { return await completeAndRegister(grant) }
    catch (error) {
      if (!picked && ['PICKER_GRANT_EXPIRED', 'PICKER_CHANNEL_EXPIRED'].includes(error.code)) return null
      try {
        if (error.code !== 'PICKER_GRANT_EXPIRED') throw error
        // One bounded renewal, using the original nonce and purpose. The server
        // must still validate that channel; never bootstrap a new one here.
        const renewed = await service.beginPicker({ purpose }, requestOptions)
        return await completeAndRegister(renewed)
      } catch (cause) {
        if (picked) {
          cause.pickerSelection = Object.freeze({ purpose, picked })
          cause.selectionPreserved = true
          if (['PICKER_GRANT_EXPIRED', 'PICKER_CHANNEL_EXPIRED'].includes(cause.code)) cause.message = '선택한 위치는 유지되었지만 연결 시간이 만료되었습니다. 연결을 다시 확인해 주세요.'
        }
        throw cause
      }
    }
  }
  // A file the person just picked for a chat message. The helper looks at the
  // file itself and answers with an ID for this one attachment.
  async function grantChatFile({ absolutePath, clientThreadId, attachmentId }) {
    let used
    const grant = async () => {
      const requestOptions = await channelOptions()
      used = channel
      const { requestId } = await service.beginPicker({ purpose: 'chat-file' }, requestOptions)
      return (await service.completePicker({ requestId, absolutePath, clientThreadId, attachmentId }, requestOptions)).selectionId
    }
    try { return await grant() }
    catch (error) { if (error.code !== 'PICKER_CHANNEL_EXPIRED') throw error; if (channel === used) channel = null; return grant() }
  }
  // Prepare is not a project binding. Only an explicit consume (Save) attaches
  // the original room. The caller must fence that Save and signal by the same
  // account/room/view epoch; this local picker channel is not account authority.
  async function prepareProjectFolder({ roomId, title = null, signal } = {}) {
    if (typeof roomId !== 'string' || !roomId.trim() || roomId.length > 512 || /[\u0000-\u001f\u007f]/.test(roomId)) throw new TypeError('프로젝트를 연결할 원래 대화방이 필요합니다.')
    if (title != null && (typeof title !== 'string' || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title))) throw new TypeError('프로젝트 이름이 올바르지 않습니다.')
    if (typeof pickDirectory !== 'function' || typeof service.attachProject !== 'function') throw new Error('프로젝트 폴더 선택이 준비되지 않았습니다.')
    const target = Object.freeze({ roomId, ...(title ? { title } : {}) })
    return prepareFolder((selectionId, requestOptions) => service.attachProject({ ...target, selectionId }, requestOptions), signal)
  }
  // The same for an Agent: the picked folder becomes a project entrusted to it only by an explicit consume({ title } for a new one, { projectId } for one it has).
  async function prepareAgentProjectFolder({ agentId, signal } = {}) {
    if (typeof agentId !== 'string' || !agentId.trim() || agentId.length > 512 || /[\u0000-\u001f\u007f]/.test(agentId)) throw new TypeError('프로젝트를 맡길 Agent가 필요합니다.')
    if (typeof pickDirectory !== 'function' || typeof service.entrustProject !== 'function') throw new Error('프로젝트 폴더 선택이 준비되지 않았습니다.')
    return prepareFolder((selectionId, requestOptions, fields) => service.entrustProject({ ...fields, agentId, selectionId }, requestOptions), signal)
  }
  async function prepareFolder(use, signal) {
    const aborted = () => signal?.aborted === true
    if (aborted()) return null
    const requestOptions = await channelOptions()
    if (aborted()) return null
    const grant = await service.beginPicker({ purpose: 'folder' }, requestOptions)
    const abandon = () => service.completePicker({ requestId: grant.requestId, cancelled: true }, requestOptions).catch(() => {})
    if (aborted()) { await abandon(); return null }
    let picked
    try { picked = await pickDirectory() }
    catch (cause) { await abandon(); if (aborted()) return null; throw cause }
    if (aborted() || picked == null || picked === '') { await abandon(); return null }
    if (typeof picked !== 'string') { await abandon(); throw new Error('선택한 폴더의 연결 준비를 확인하지 못했습니다.') }
    // No renewal of an expired selection and no root registration during
    // preparation. A failed/late picker must require a new explicit choice.
    const completed = await service.completePicker({ requestId: grant.requestId, absolutePath: picked }, requestOptions)
    if (aborted() || completed?.cancelled) return null
    if (typeof completed?.selectionId !== 'string' || !completed.selectionId
        || !Number.isSafeInteger(completed.expiresAt) || !Number.isSafeInteger(grant.expiresAt)) {
      throw new Error('선택한 폴더의 연결 준비를 확인하지 못했습니다.')
    }
    const expiresAt = Math.min(grant.expiresAt, completed.expiresAt)
    const unavailable = (code, message) => Object.assign(new Error(message), { code })
    if (expiresAt <= Date.now()) throw unavailable('PICKER_GRANT_EXPIRED', '폴더 선택 시간이 만료되었습니다. 폴더를 다시 선택하세요.')
    let selectionId = completed.selectionId, state = 'ready'
    const cancel = () => {
      if (state !== 'ready') return false
      state = 'cancelled'; selectionId = null
      // The unused server selection expires by its existing TTL. No revoke API
      // or new authority is introduced by dismissing this local handle.
      return true
    }
    const consume = async fields => {
      if (state === 'cancelled' || aborted() && state === 'ready') {
        cancel(); throw unavailable('PICKER_PREPARATION_CANCELLED', '폴더 선택이 취소되었습니다.')
      }
      if (state !== 'ready') throw unavailable('PICKER_PREPARATION_USED', '이미 사용했거나 완료를 확인해야 하는 폴더 선택입니다.')
      if (expiresAt <= Date.now()) {
        state = 'expired'; selectionId = null
        throw unavailable('PICKER_GRANT_EXPIRED', '폴더 선택 시간이 만료되었습니다. 폴더를 다시 선택하세요.')
      }
      const selected = selectionId
      state = 'consuming'; selectionId = null // Claim once, before the first await.
      try {
        const project = await use(selected, requestOptions, fields)
        state = 'consumed'
        // Cancellation after dispatch is not rollback. Preserve the real reply;
        // a failure is also terminal, since the helper may already have bound it.
        return project
      } catch (cause) { state = 'failed'; throw cause }
    }
    return Object.freeze({ displayPath: picked, expiresAt, consume, cancel })
  }
  return { grantChatFile,
    prepareProjectFolder, prepareAgentProjectFolder,
    chooseRoot: async () => (await select('folder', pickDirectory))?.root || null,
    // D-X3: pick a project folder for a Board (or one room). The helper
    // stores it and answers the project view (see openProject in the view).
    chooseProjectFolder: async ({ boardId = null, roomId = null, title = null } = {}) => {
      if (typeof service.attachProject !== 'function') throw new Error('프로젝트 폴더 연결이 준비되지 않았습니다.')
      const target = { ...(boardId != null ? { boardId } : {}), ...(roomId != null ? { roomId } : {}), ...(title ? { title } : {}) }
      return (await select('folder', pickDirectory, (selectionId, requestOptions) => service.attachProject({ ...target, selectionId }, requestOptions)))?.root || null
    },
    chooseSaveAs: async options => {
      const selected = await select('save-as-directory', () => pickSaveFile?.(options))
      return selected ? { directoryId: selected.root.directoryId, fileName: selected.picked.fileName } : null
    },
  }
}

// Which parts of the File window exist for the current connection. Before a
// folder is connected the window is one prompt and its connect buttons; find
// and tabs need a folder, and save/compare need a chosen editable file. A
// restored working copy without its folder ('unconnected') keeps the copy.
export function egdeskFileViewRegions({ connected = false, hasFile = false, editable = false } = {}) {
  const empty = !connected && !hasFile
  return Object.freeze({
    state: empty ? 'empty' : connected ? 'connected' : 'unconnected',
    empty, search: !!connected, treePanel: !!connected, workspace: !empty,
    details: !!hasFile, actions: !!hasFile && !!editable,
  })
}

// Native, keyboard-operable File surface. The shell supplies authorized picker
// results and bridge operations; no renderer-controlled filesystem paths exist.
// Optional service callbacks gitStatus/gitChanges/gitFileDiff/searchContents
// light up the '변경' tab, content search and tree state letters.
// onAttachDocument(shown), when given, puts a '채팅에 첨부' button on a document read here (EGDeskFileDocument).
// External sources are read-only. The editor saves managed working copies
// or explicitly creates a new file. openProject() opens a Board project (D-X3).
// runCheck({projectId, rootId, script}) runs one of the project's typed
// commands (D-X6) and may answer {command, exitCode, output, durationMs} for a
// result card; resolvePath lights up openAt({path, line}); showChangeReview()
// hosts the after-apply change review (D-X2). parts = {diffView, runResult,
// changeReview, fileDocument} may inject the display modules (null turns one off).
// The editor only knows \n. Give back `value` with the line ends of `text`: lines that
// were not touched keep their own, new ones take the end of the line above.
export function keepLineEnds(value, text) {
  const own = text.match(/\r\n|\r|\n/g) || []
  const after = value.split(/\r\n|\r|\n/)
  if (own.every(end => end === own[0])) return after.join(own[0] || '\n')
  const from = sameLines(text.split(/\r\n|\r|\n/), after)
  let out = after[0]
  let last = own[0]
  for (let i = 0; i < after.length - 1; i++) {
    last = own[from[i]] || last
    // \r, an empty line, \n would read as one line end.
    if (last === '\n' && !after[i] && out.endsWith('\r')) last = '\r'
    out += last + after[i + 1]
  }
  return out
}

// For each line of `after`, the line of `before` it was, or -1 for a new one. Lines that read the same
// between two far edits made at once are found too, so they keep their own ends.
function sameLines(before, after) {
  const from = new Int32Array(after.length).fill(-1)
  const most = Math.min(before.length, after.length)
  let head = 0
  while (head < most && before[head] === after[head]) from[head] = head++
  let bEnd = before.length
  let aEnd = after.length
  while (bEnd > head && aEnd > head && before[bEnd - 1] === after[aEnd - 1]) from[--aEnd] = --bEnd
  let b = head
  let a = head
  for (const [kb, ka] of [...commonLines(before, after, head, bEnd, aEnd), [bEnd, aEnd]]) {
    // What is left between two common lines was edited in place; when lines were joined, the last end stays.
    const gone = Math.max(0, (kb - b) - (ka - a))
    for (let i = a; i < ka && i - a + b + gone < kb; i++) from[i] = i - a + b + gone
    if (ka < aEnd) from[ka] = kb
    b = kb + 1
    a = ka + 1
  }
  return from
}

function commonLines(before, after, head, bEnd, aEnd) {
  const rows = bEnd - head
  const cols = aEnd - head
  const pairs = []
  if (!rows || !cols) return pairs
  if (rows * cols <= 1e6) {
    const wide = cols + 1
    const length = new Uint16Array((rows + 1) * wide)
    for (let r = rows - 1; r >= 0; r--) {
      for (let c = cols - 1; c >= 0; c--) {
        length[r * wide + c] = before[head + r] === after[head + c] ? length[(r + 1) * wide + c + 1] + 1
          : Math.max(length[(r + 1) * wide + c], length[r * wide + c + 1])
      }
    }
    for (let r = 0, c = 0; r < rows && c < cols;) {
      if (before[head + r] === after[head + c]) pairs.push([head + r++, head + c++])
      else if (length[(r + 1) * wide + c] >= length[r * wide + c + 1]) r++
      else c++
    }
    return pairs
  }
  // Too many lines for that: only lines written once on both sides, in the longest run that keeps their order.
  const seen = new Map()
  const note = (lines, end, side) => {
    for (let i = head; i < end; i++) {
      const at = seen.get(lines[i]) || seen.set(lines[i], [-1, -1]).get(lines[i])
      at[side] = at[side] === -1 ? i : -2
    }
  }
  note(before, bEnd, 0)
  note(after, aEnd, 1)
  const once = [...seen.values()].filter(at => at[0] >= 0 && at[1] >= 0).sort((x, y) => x[1] - y[1])
  const ends = []
  const previous = new Int32Array(once.length)
  once.forEach((at, i) => {
    let low = 0
    let high = ends.length
    while (low < high) { const mid = (low + high) >> 1; if (once[ends[mid]][0] < at[0]) low = mid + 1; else high = mid }
    previous[i] = low ? ends[low - 1] : -1
    ends[low] = i
  })
  for (let i = ends.length ? ends[ends.length - 1] : -1; i >= 0; i = previous[i]) pairs.push(once[i])
  return pairs.reverse()
}

export function createEGDeskFileView({ document, service, chooseRoot, chooseProject, getProjectTarget, lookupConcepts, canLookupConcepts, hasOpenBoard, chooseSaveAs, runCheck, onLongWait, projectChecksOnly = false, onState = () => {}, onFolderShown = () => {}, onFileOpened = () => {}, fileAsked = () => undefined, onAttachDocument = null, fileChangeDelayMs = 250, parts = {}, loadCodeEditor = () => loadEGDeskCodeEditorBundle(document) }) {
  if (!document?.createElement || !service || !['listDirectory', 'search', 'readFile', 'createDraft', 'updateDraft', 'saveDraft', 'saveAs', 'diffDraft'].every(name => typeof service[name] === 'function')) {
    throw new Error('File view requires a document and file-service callbacks')
  }
  // Privileged Firefox modules do not expose timers on their global; the
  // document's window does. Node/fake documents use their normal globals.
  const timers = typeof document.defaultView?.setTimeout === 'function' && typeof document.defaultView?.clearTimeout === 'function'
    ? document.defaultView : globalThis
  const el = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text != null) node.textContent = text
    return node
  }
  const operationId = prefix => `${prefix}-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`
  const button = (label, className, action) => {
    const node = el('button', className, label)
    node.type = 'button'
    node.addEventListener('click', action)
    return node
  }
  // Card-local layout only: retain the shared File surface's colors, controls
  // and focus treatment without changing the concurrently owned stylesheet.
  const layout = (node, declarations) => node.setAttribute('style', declarations)
  const hasGitChanges = typeof service.gitChanges === 'function' && typeof service.gitFileDiff === 'function'
  const hasContentSearch = typeof service.searchContents === 'function'
  const loadedParts = new Map()
  const part = async name => {
    if (Object.hasOwn(parts, name)) return parts[name] || null
    if (!loadedParts.has(name)) loadedParts.set(name, loadEGDeskFileViewPart(name))
    return loadedParts.get(name)
  }
  const viewKey = operationId('egdesk-file')
  // Roving radio/tab keys (APG): arrows and Home/End move and select.
  const bindRovingKeys = (container, items, select) => container.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.which === 229) return
    const enabled = items().filter(item => !item.disabled && item.getAttribute('aria-disabled') !== 'true')
    const index = enabled.indexOf(event.target)
    if (index < 0) return
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? enabled[(index + 1) % enabled.length]
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? enabled[(index - 1 + enabled.length) % enabled.length]
        : event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1) : null
    if (!next) return
    event.preventDefault(); select(next); next.focus()
  })
  const root = el('section', 'egdesk-file-view')
  root.setAttribute('aria-label', '파일 작업')
  const emptyState = el('div', 'egdesk-file-empty')
  emptyState.append(el('p', 'egdesk-file-empty-hint', '폴더를 연결하면 이 창에서 파일을 찾아 열고 고칠 수 있습니다.'))
  const toolbar = el('div', 'egdesk-file-toolbar')
  layout(toolbar, 'flex-wrap: wrap; gap: 6px; min-width: 0;')
  const connections = el('div', 'egdesk-file-connections')
  layout(connections, 'display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; max-width: 100%;')
  const connectionChoices = el('div', 'egdesk-file-connection-choices')
  connectionChoices.id = `${viewKey}-connection-choices`
  layout(connectionChoices, 'display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0;')
  let folderOptionsOpen = false
  // One press goes to the folder picker. Only with a Board open are there two things to open, and the press shows both.
  const folderOptions = button('다른 폴더 열기', 'egdesk-file-folder-options', () => {
    refreshProjectTarget()
    if (projectConnectButton.hidden) return connectFolder()
    folderOptionsOpen = !folderOptionsOpen
    refreshFolderControls()
  })
  const projectActions = el('div', 'egdesk-file-project-actions')
  layout(projectActions, 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 0 0 auto;')
  const treePanel = el('section', 'egdesk-file-tree-panel')
  // The tab strip already prints '파일'; the heading stays for assistive technology only.
  const treeHeading = el('h2', 'egdesk-file-tree-heading egdesk-file-visually-hidden', '파일')
  const tree = el('ul', 'egdesk-file-tree')
  tree.setAttribute('role', 'tree')
  tree.setAttribute('aria-label', '연결된 폴더의 파일')
  tree.id = `${viewKey}-tree`
  const tabs = el('div', 'egdesk-file-tabs')
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', '파일 카드 보기')
  const tabButton = (label, name, panel) => {
    const node = button(label, 'egdesk-file-tab', () => selectTab(name))
    node.setAttribute('role', 'tab')
    node.setAttribute('aria-controls', panel.id)
    node.dataset.tab = name
    return node
  }
  const changesPanel = el('section', 'egdesk-file-changes')
  changesPanel.id = `${viewKey}-changes`
  changesPanel.setAttribute('role', 'tabpanel')
  changesPanel.setAttribute('aria-label', '변경')
  changesPanel.hidden = true
  const filesTab = tabButton('파일', 'files', tree)
  const changesTab = tabButton('변경', 'changes', changesPanel)
  changesTab.disabled = !hasGitChanges
  changesTab.title = hasGitChanges ? '커밋하지 않은 변경을 봅니다.' : '변경 보기가 연결되지 않았습니다.'
  tabs.append(filesTab, changesTab)
  bindRovingKeys(tabs, () => [filesTab, changesTab], node => selectTab(node.dataset.tab))
  // Scope chips: '이번 회차' needs the chat runtime's turn diff (bundle 1-R).
  // Uncommitted / latest-turn scopes as in t3code DiffPanel.tsx:287-304 (MIT), pattern only.
  const scopeGroup = el('div', 'egdesk-file-change-scopes')
  scopeGroup.setAttribute('role', 'radiogroup')
  scopeGroup.setAttribute('aria-label', '변경 범위')
  const scopeChip = (label, scope, enabled) => {
    const node = button(label, 'egdesk-file-change-scope', () => {})
    node.setAttribute('role', 'radio')
    node.setAttribute('aria-checked', String(scope === 'uncommitted'))
    node.tabIndex = scope === 'uncommitted' ? 0 : -1
    node.dataset.scope = scope
    if (!enabled) { node.setAttribute('aria-disabled', 'true'); node.title = '대화 회차 변경 보기는 준비 중입니다.' }
    return node
  }
  scopeGroup.append(scopeChip('커밋 안 한 변경', 'uncommitted', true), scopeChip('이번 회차', 'turn', false))
  const refreshChangesButton = button('새로 고침', 'egdesk-file-change-refresh', () => act(refreshChanges))
  const changesSummary = el('p', 'egdesk-file-change-summary')
  const changeList = el('ul', 'egdesk-file-change-list')
  changeList.setAttribute('aria-label', '바뀐 파일')
  changesPanel.append(scopeGroup, refreshChangesButton, changesSummary, changeList)
  treePanel.append(treeHeading, tabs, tree, changesPanel)
  const searchForm = el('form', 'egdesk-file-search')
  searchForm.setAttribute('role', 'search')
  searchForm.setAttribute('aria-label', '폴더에서 파일 찾기')
  // Its field wants 20rem. While the button that connects the original again shares the row, the search that is put away asks for no more
  // than its own button, so the row stays one row and the words below keep their height.
  function layoutSearch() { layout(searchForm, `flex: 1 1 ${searchFields.hidden && !reconnectButton.hidden ? 'auto' : '20rem'}; flex-wrap: wrap; min-width: 0; max-width: 100%;`) }
  const modeGroup = el('div', 'egdesk-file-search-modes')
  layout(modeGroup, 'display: flex; gap: 5px; flex: 0 0 auto;')
  modeGroup.setAttribute('role', 'radiogroup')
  modeGroup.setAttribute('aria-label', '검색 범위')
  const modeRadio = (label, mode, enabled) => {
    const node = button(label, 'egdesk-file-search-mode', () => setSearchMode(mode))
    node.setAttribute('role', 'radio')
    node.dataset.mode = mode
    node.disabled = !enabled
    if (!enabled) node.title = '내용 검색이 연결되지 않았습니다.'
    return node
  }
  const nameModeButton = modeRadio('이름 검색', 'names', true)
  const contentModeButton = modeRadio('내용 검색', 'contents', hasContentSearch)
  modeGroup.append(nameModeButton, contentModeButton)
  bindRovingKeys(modeGroup, () => [nameModeButton, contentModeButton], node => setSearchMode(node.dataset.mode))
  const searchLabel = el('label', 'egdesk-file-search-label')
  layout(searchLabel, 'flex: 1 1 6rem; min-width: 0;')
  // The input's placeholder prints this label; the text stays as its accessible name.
  const searchLabelText = el('span', 'egdesk-file-search-label-text egdesk-file-visually-hidden', '파일 이름 검색')
  layout(searchLabelText, 'white-space: nowrap; flex: 0 0 auto;')
  const searchInput = el('input', 'egdesk-file-search-input')
  layout(searchInput, 'flex: 1 1 8rem; width: 0; min-width: 4rem; box-sizing: border-box;')
  searchInput.type = 'search'
  searchInput.maxLength = 256
  searchInput.setAttribute('aria-controls', `${viewKey}-search-results`)
  searchInput.setAttribute('aria-keyshortcuts', 'ArrowDown ArrowUp')
  searchInput.addEventListener('input', clearSearchResults)
  let searchComposing = false
  let searchCompositionEndedAt = 0
  searchInput.addEventListener('compositionstart', () => { searchComposing = true })
  searchInput.addEventListener('compositionend', () => { searchComposing = false; searchCompositionEndedAt = Date.now() })
  searchInput.addEventListener('keydown', ev => {
    const isEnter = ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter'
    const isIme = searchComposing || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process'
    if (isIme) {
      if (isEnter) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
      }
      return
    }
    if (isEnter && searchCompositionEndedAt > 0 && Date.now() - searchCompositionEndedAt < 60) {
      searchCompositionEndedAt = 0
      ev.preventDefault?.()
      ev.stopPropagation?.()
    }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') moveInResults(ev)
  })
  searchInput.addEventListener('keyup', ev => {
    if (ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter' || ev.keyCode === 13) searchCompositionEndedAt = 0
  })
  searchLabel.append(searchLabelText, searchInput)
  const searchButton = button('검색', 'egdesk-file-search-button', () => {})
  layout(searchButton, 'flex: 0 0 auto; white-space: nowrap;')
  searchButton.type = 'submit'
  const searchFields = el('div', 'egdesk-file-search-fields')
  searchFields.id = `${viewKey}-search-fields`
  layout(searchFields, 'display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0;')
  const searchFind = button('이 폴더에서 찾기', 'egdesk-file-search-find', () => setSearchOpen(searchFields.hidden))
  searchFind.setAttribute('aria-controls', searchFields.id)
  searchFind.setAttribute('aria-expanded', 'false')
  function setSearchOpen(open) {
    const returnFocus = !open && (searchFields.contains(document.activeElement) || searchResults.contains(document.activeElement))
    if (!open) cancelSearch()
    searchFields.hidden = !open
    searchResults.hidden = !open
    searchFind.setAttribute('aria-expanded', String(open))
    layoutSearch(); refreshFold(); refreshFound()
    if (open) searchInput.focus?.()
    else if (returnFocus) searchFind.focus?.()
  }
  searchFields.hidden = true
  searchFields.append(modeGroup, searchLabel, searchButton)
  searchForm.append(searchFind, searchFields)
  searchForm.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.which === 229 || searchComposing || searchFields.hidden) return
    event.preventDefault()
    event.stopPropagation()
    setSearchOpen(false)
  })
  const searchResults = el('div', 'egdesk-file-search-results')
  searchResults.id = `${viewKey}-search-results`
  searchResults.hidden = true
  searchResults.setAttribute('role', 'group')
  searchResults.setAttribute('aria-label', '검색 결과')
  searchResults.addEventListener('keydown', moveInResults)
  // Keep the native buttons (Enter and Space). Escape goes back one step at a time.
  function moveInResults(event) {
    if (searchFields.hidden || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.which === 229 ||
        event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.key === 'Escape' || event.key === 'ArrowLeft') {
      const back = searchResults.querySelector('.egdesk-file-search-back')
      if (!back && event.key === 'ArrowLeft') return
      event.preventDefault()
      event.stopPropagation()
      if (back) back.click()
      else { cancelSearch(); searchInput.focus() }
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...searchResults.querySelectorAll('.egdesk-file-search-result')].filter(node => !node.disabled)
    const index = items.indexOf(event.target)
    if (!items.length || (event.target !== searchInput && index < 0)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Home') items[0].focus()
    else if (event.key === 'End' || index < 0 && event.key === 'ArrowUp') items.at(-1).focus()
    else if (event.key === 'ArrowUp') (items[index - 1] || searchInput).focus()
    else items[Math.min(index + 1, items.length - 1)].focus()
  }
  // On a narrow card what was found stands in the place of the names, as long as the search is open.
  function refreshFound() { if (searchFields.hidden) delete root.dataset.search; else root.dataset.search = searchResults.children.length > 1 ? 'found' : 'open' }
  const workspace = el('section', 'egdesk-file-workspace')
  layout(workspace, 'min-width: 0;')
  const fileHeading = el('div', 'egdesk-file-heading')
  // Empty until a folder or file names it: the Desk reads this as the window's
  // name (minimap, recommended material) and falls back to '파일' while it is empty.
  const title = el('h2', 'egdesk-file-title', '')
  layout(title, 'min-width: 0; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;')
  const setTitle = text => { title.textContent = text; title.title = text }
  const fileDetails = el('details', 'egdesk-file-details')
  fileDetails.append(el('summary', 'egdesk-file-details-summary', '파일 정보'))
  const meta = el('div', 'egdesk-file-meta')
  const renderFileMeta = (size, sha256) => {
    const validSize = typeof size === 'number' && Number.isFinite(size) && size >= 0
    const sizeText = !validSize ? FILE_META_COPY.sourceMissing : FILE_META_COPY.sizeBytes(Math.trunc(size))
    const summaryText = sha256 ? `${sizeText} · ${FILE_META_COPY.checksumShort(sha256)}` : sizeText
    const line = el('span', 'egdesk-file-meta-summary', summaryText)
    if (!sha256) { meta.replaceChildren(line); return }
    const tech = el('details', 'egdesk-file-meta-tech')
    tech.append(el('summary', 'egdesk-file-tech-toggle', FILE_META_COPY.techSummary), el('span', 'egdesk-file-meta-hash', FILE_META_COPY.sha256Full(sha256)))
    meta.replaceChildren(line, tech)
  }
  const copyPathButton = button('상대 경로 복사', 'egdesk-file-copy-path', copyFilePath)
  copyPathButton.title = '연결한 폴더를 기준으로 경로를 복사합니다. 텍스트를 선택하면 시작 줄 번호도 붙습니다.'
  const copyPathStatus = el('span', 'egdesk-file-copy-path-status')
  copyPathStatus.setAttribute('role', 'status')
  layout(copyPathStatus, 'margin-inline-start: 6px; overflow-wrap: anywhere;')
  fileDetails.append(meta, copyPathButton, copyPathStatus)
  const findConcepts = button('기억 지도에서 찾기', 'egdesk-file-find-concepts', findFileConcepts)
  findConcepts.hidden = true
  const conceptStatus = el('div', 'egdesk-file-concept-status')
  conceptStatus.setAttribute('role', 'status')
  const conceptRows = el('div', 'egdesk-file-concepts')
  layout(conceptRows, 'display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; max-height: 8rem; overflow: auto;')
  fileDetails.append(findConcepts, conceptStatus, conceptRows)
  fileDetails.addEventListener('toggle', () => {
    if (fileDetails.open) refreshConceptAction(copyablePath())
    else clearFileConcepts()
  })
  fileHeading.append(title, fileDetails)
  const editorLabel = el('label', 'egdesk-file-editor-label')
  // The file's name stands right above. The words stay as the editor's name for assistive technology.
  editorLabel.append(el('span', 'egdesk-file-visually-hidden', '텍스트 작업사본'))
  const editor = el('textarea', 'egdesk-file-editor')
  editor.setAttribute('spellcheck', 'false')
  // CODE-04: CodeMirror 6 replaces the textarea once its bundle loads; the
  // textarea stays the text model (editor.value) and the fallback editor.
  const codeEditorHost = el('div', 'egdesk-file-code-editor')
  editorLabel.append(editor, codeEditorHost)
  editorLabel.hidden = true
  // CodeMirror mirrors the text into the textarea, but keeps its own selection.
  let EditorView
  const loadBundle = async () => {
    const bundle = await loadCodeEditor()
    EditorView = bundle?.EditorView
    return bundle
  }
  const codeEditor = createEGDeskCodeEditor({ textarea: editor, host: codeEditorHost, loadBundle, timers, maxBytes: MAX_TEXT_BYTES })
  const codeEditorReady = codeEditor.mount()
  const viewer = el('div', 'egdesk-file-viewer')
  viewer.hidden = true
  const picture = createEGDeskFilePicture({ document, viewer, timers })
  // The document viewer comes with the first document, before the card turns to it. Without it a document is a file that cannot be edited here.
  let docParts = null, docViewer = null
  const isDocument = read => read.kind === 'document' || read.kind === 'document-error'
  async function readyForDocument() {
    if (docViewer) return
    try {
      docParts ||= await part('fileDocument')
      if (typeof docParts?.createEGDeskFileDocument !== 'function' || typeof docParts.fileDocumentErrorText !== 'function') return
      // Who takes the document gets it as this card knows it: with its handle and its place in the folder.
      const onAttach = typeof onAttachDocument === 'function' ? () => { const shown = shownDocument(); if (shown) onAttachDocument(shown) } : null
      const made = docParts.createEGDeskFileDocument({ document, viewer, onAttach, timers })
      if (['show', 'clear', 'current', 'revealLine'].every(name => typeof made?.[name] === 'function')) docViewer ||= made
    } catch { /* a viewer that does not come leaves the file as one that cannot be edited here */ }
  }
  const actions = el('div', 'egdesk-file-actions')
  const reviewPanel = el('section', 'egdesk-file-review')
  reviewPanel.hidden = true
  reviewPanel.setAttribute('aria-label', '원본과 비교')
  const changeDiffPanel = el('section', 'egdesk-file-change-diff')
  changeDiffPanel.hidden = true
  changeDiffPanel.dataset.diffView = 'git'
  changeDiffPanel.setAttribute('aria-label', '커밋 안 한 변경 보기')
  const checkPanel = el('section', 'egdesk-file-check-result')
  layout(checkPanel, 'flex: 0 0 auto; min-width: 0; max-width: 100%; box-sizing: border-box; overflow-wrap: anywhere;')
  checkPanel.hidden = true
  checkPanel.setAttribute('aria-label', '검사 결과')
  const scriptPanel = el('section', 'egdesk-file-script-settings')
  layout(scriptPanel, 'display: flex; flex-direction: column; gap: 8px; flex: 0 1 auto; min-width: 0; min-height: 0; max-height: 100%; overflow: hidden;')
  scriptPanel.hidden = true
  scriptPanel.setAttribute('aria-label', '검사 명령 설정')
  const changeReviewPanel = el('section', 'egdesk-file-change-review-panel')
  changeReviewPanel.hidden = true
  changeReviewPanel.setAttribute('aria-label', '변경 검토')
  const status = el('p', 'egdesk-file-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  const error = el('p', 'egdesk-file-error')
  error.setAttribute('role', 'alert')
  error.hidden = true
  const connectFolder = async () => {
    if (!chooseRoot) return
    try { const selected = await chooseRoot(); if (selected && !disposed) await openRoot(selected, { project: null }) }
    catch (cause) { showError(cause) }
  }
  const connectButton = button('폴더 연결', 'egdesk-file-connect', connectFolder)
  connectButton.disabled = typeof chooseRoot !== 'function'
  connectButton.title = chooseRoot ? '이 창에서 열어 볼 폴더를 고릅니다.' : '폴더 선택기가 연결되지 않았습니다.'
  const projectConnectButton = button('보드 프로젝트 연결', 'egdesk-file-project-connect', () => act(async () => {
    if (projectConnecting || typeof chooseProject !== 'function') return
    // Read the Board once, synchronously with the click, never after a picker.
    const selectedTarget = getProjectTarget?.()
    if (!selectedTarget?.boardId) { announce(BOARD_PROJECT_SELECT_REQUIRED_TEXT); return }
    const target = Object.freeze({ boardId: selectedTarget.boardId, title: selectedTarget.title || '선택한 보드' })
    projectConnecting = true
    projectConnectButton.disabled = true; connectButton.disabled = true
    showProjectTarget(target)
    try {
      const project = await chooseProject(target)
      if (project && !disposed) await openProject(project)
    } finally {
      projectConnecting = false
      projectConnectButton.disabled = typeof chooseProject !== 'function'
      connectButton.disabled = typeof chooseRoot !== 'function'
    }
  }))
  const projectActionLabel = el('span', 'egdesk-file-project-connect-label', '보드 프로젝트 연결')
  const projectTargetLabel = el('span', 'egdesk-file-project-target')
  layout(projectConnectButton, 'display: inline-flex; align-items: center; min-width: 0; max-width: 100%; white-space: nowrap; overflow: hidden;')
  layout(projectActionLabel, 'flex: 0 0 auto;')
  layout(projectTargetLabel, 'flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;')
  projectConnectButton.replaceChildren(projectActionLabel, projectTargetLabel)
  const showProjectTarget = target => {
    projectTargetLabel.textContent = target?.title ? ` · ${target.title}` : ''
    projectConnectButton.setAttribute('aria-label', `보드 프로젝트 연결${target?.title ? ` · ${target.title}` : ''}`)
    projectConnectButton.title = target?.boardId ? `${target.title || '선택한 보드'}의 기존 프로젝트를 열거나 폴더를 연결합니다.` : BOARD_PROJECT_SELECT_REQUIRED_TEXT
  }
  projectConnectButton.hidden = true
  const refreshProjectTarget = () => {
    // A file can stay on the desk while its board leaves the selection.
    // Clear its old results even if the folder chooser is hidden or busy.
    refreshConceptAction(copyablePath())
    if (projectConnecting) return
    // With no Board open there is nothing to connect a project to.
    projectConnectButton.hidden = typeof chooseProject !== 'function' || typeof getProjectTarget !== 'function' || hasOpenBoard?.() === false
    refreshFolderControls()
    if (projectConnectButton.hidden) return
    const target = getProjectTarget?.()
    showProjectTarget(target)
  }
  projectConnectButton.addEventListener('focus', refreshProjectTarget)
  projectConnectButton.addEventListener('mouseenter', refreshProjectTarget)
  function closeReview({ restoreFocus = false } = {}) {
    reviewPanel.hidden = true
    reviewPanel.replaceChildren()
    reviewButton.setAttribute('aria-pressed', 'false')
    refreshFileActions()
    if (restoreFocus && reviewButton.isConnected) {
      if (!reviewButton.hidden) reviewButton.focus?.()
      else if (!editorLabel.hidden) codeEditor.focus()
    }
  }
  const reviewButton = button('원본과 비교', 'egdesk-file-review-button', () => act(async () => {
    if (!reviewPanel.hidden) { closeReview({ restoreFocus: true }); return }
    await review()
  }))
  reviewButton.setAttribute('aria-pressed', 'false')
  reviewButton.title = '작업사본을 현재 원본 또는 보관된 기준본과 비교합니다.'
  const sourceSaveNotice = el('p', 'egdesk-file-source-save-notice')
  fileDetails.append(sourceSaveNotice)
  const saveButton = button('작업사본 저장', 'egdesk-file-save-button', () => act(save))
  saveButton.title = '작업사본을 저장합니다. 원본은 유지됩니다.'
  const saveAsButton = button('다른 이름으로 새 파일 저장', 'egdesk-file-save-as-button', () => act(saveAs))
  const checkButton = button('검사', 'egdesk-file-check-button', () => act(check))
  // The line that says the original is not connected names this button. It stands first in the row at the top, which no size of the card
  // takes away: under the words it was out of sight on a small card.
  const reconnectButton = button('원본 다시 연결', 'egdesk-file-reconnect-button', () => act(beginReconnect))
  reconnectButton.hidden = true
  layoutSearch()
  // Text typed before a folder was connected again; pressing opens that copy.
  const leftCopyButton = button('보관 사본 · 원본 재연결 필요', 'egdesk-file-left-copy-button', () => act(() => {
    const left = leftCopy()
    if (left) leftCopyPresses.set(left.id, ++leftCopyPress)
    return left && openFile(typeof service.readDraft === 'function' ? null : left.fileId, left.id)
  }))
  leftCopyButton.hidden = true
  layout(leftCopyButton, 'align-self: flex-start; justify-self: start; margin: 4px 0; max-width: 100%; text-align: left; white-space: normal; overflow-wrap: anywhere;')
  reconnectButton.disabled = !chooseRoot || typeof service.reconnectDraft !== 'function'
  saveAsButton.disabled = typeof chooseSaveAs !== 'function'
  checkButton.disabled = typeof runCheck !== 'function'
  checkButton.hidden = projectChecksOnly || typeof runCheck !== 'function'
  saveAsButton.title = chooseSaveAs ? '기존 파일은 덮어쓰지 않습니다.' : '저장 위치 선택기가 연결되지 않았습니다.'
  checkButton.title = runCheck ? '현재 저장된 작업사본에 검사를 실행합니다.' : '검사 실행기가 연결되지 않았습니다.'
  const projectCheckButton = button('검사', 'egdesk-file-project-check', () => act(() => check()))
  projectCheckButton.hidden = true
  const scriptSettingsButton = button('검사 명령 설정', 'egdesk-file-script-settings-button', () => act(showScriptSettings))
  scriptSettingsButton.hidden = true
  projectActions.hidden = true
  for (const control of [reconnectButton, connectButton, scriptSettingsButton, projectCheckButton, nameModeButton, contentModeButton, searchButton]) {
    layout(control, 'white-space: nowrap; flex-shrink: 0;')
  }
  actions.append(reviewButton, saveButton, saveAsButton, checkButton)
  connectionChoices.append(connectButton, projectConnectButton)
  connections.append(reconnectButton, folderOptions, connectionChoices)
  projectActions.append(scriptSettingsButton, projectCheckButton)
  toolbar.append(connections, projectActions, searchForm)
  workspace.append(fileHeading, leftCopyButton, scriptPanel, editorLabel, viewer, actions, reviewPanel, changeDiffPanel, checkPanel, changeReviewPanel)
  root.append(emptyState, toolbar, treePanel, searchResults, workspace, status, error)

  let activeRoot = null
  let rootMissing = false
  let activeProject = null
  let projectConnecting = false
  let checking = false
  let projectRevision = 0
  let checkReceipt = null
  let changeReview = null
  let changeReviewToken = 0
  let activeFileId = null
  let draft = null
  let readReceipt = null
  let sourceDisconnected = false
  let pendingReconnect = false
  let operation = 0
  let treeGeneration = 0
  let disposed = false
  let composing = false
  let compositionEndedAt = 0
  let timer = null
  let flushPromise = null
  let notWritten = '' // what the card said when words did not get through; it goes once they are written
  let waitingSince = 0 // when the first of the words not written yet was typed: they go in a pause, or after a second of typing on
  let savePromise = null
  let localRevision = 0
  const unackedEditOps = new Set()
  let activeTab = 'files'
  let searchMode = 'names'
  let gitIndex = createEGDeskGitStateIndex([])
  let inRepo = false
  let statusToken = 0
  let changesToken = 0
  let diffToken = 0
  let searchToken = 0
  let searchNotice = ''
  let fileChangeTimer = null
  // Retain the stream guard with each pending folder. A newer stream may
  // refresh the same folder while a now-stale stream's event is still queued.
  const pendingFolders = new Map()
  const unscopedFileChange = () => true
  const unscopedFileAuthority = async () => true
  const fileChangeCurrent = guard => { try { return guard() === true } catch { return false } }
  const fileChangeAuthorized = async (authorize, current) => {
    if (!fileChangeCurrent(current)) return false
    try { return await authorize() === true && fileChangeCurrent(current) } catch { return false }
  }
  // NFC folder path ('' = root) → the loaded tree group, for onFileChanged.
  const loadedGroups = new Map()
  const itemHandles = new WeakMap()
  const itemAuthorities = new WeakMap()
  const itemBadges = new WeakMap()
  const draftsByFile = new Map()
  // Scoped to this view's current tree binding; never persisted or populated
  // by restoration, a run-origin open, or a Save As destination handle.
  const treeDraftsBySource = new Map()
  // The working copy last opened from a row. A file edited outside gets a new
  // handle and a new binding, and only the row still says it is the same file.
  const draftsByRow = new WeakMap()
  // The same for a link: every link makes a new handle, so its path says which
  // working copy is meant. Paths belong to the connected folder only.
  const draftsByPath = new Map()
  const pathKey = relativePath => String(relativePath).normalize('NFC')
  // Edited copies made before the folder was connected anew, the last one open
  // at the end. No handle of theirs carries over to the new connection.
  const leftCopies = new Map()
  function leaveCopies() {
    for (const left of otherEditedCopies()) if (left.gone) leftCopies.set(left.id, left)
    for (const copy of [...draftsByFile.values(), ...(draft ? [draft] : [])]) {
      const gone = leftCopies.get(copy.id)?.gone === true || !rowLeadsTo(copy)
      leftCopies.delete(copy.id)
      if (copy.text !== copy.baseText) leftCopies.set(copy.id, { id: copy.id, fileId: copy.fileId, name: copy.name, ...(gone ? { gone } : {}) })
    }
  }
  const leftCopiesNamed = name => [...leftCopies.values()].reverse().filter(left => left.id !== draft?.id && (!name || pathKey(left.name) === pathKey(name)))
  // Where each copy's file was, as far as this view has learned it. Kept here
  // only: a path is never saved with the card.
  const copyPaths = new Map()
  const notePath = copy => { const place = copy?.relativePath || copy?.sourcePath; if (copy?.id && place) copyPaths.set(copy.id, pathKey(place)) }
  // Paths without a row to open: deleted, renamed or replaced outside.
  const gonePaths = new Set()
  // Paths with a row that did not open as text the last time it was tried.
  const closedPaths = new Set()
  let copyChecks = 0
  const pathOpens = key => !!key && !gonePaths.has(key) && !closedPaths.has(key)
  // Whether a row is known to lead to this copy: it opens it, or it opens the
  // file of an earlier copy, whose name then brings the button. Anything else
  // is offered by the button at once, since nothing else would lead there.
  function rowLeadsTo(copy) {
    for (const [key, kept] of draftsByPath) if (kept.id === copy.id && pathOpens(key)) return true
    return leftCopies.has(copy.id) && (copyPaths.has(copy.id) ? pathOpens(copyPaths.get(copy.id)) : copyChecks > 0)
  }
  // Every copy with typed text except the one on screen, the last one at the end.
  function otherEditedCopies() {
    const entry = (copy, fileId) => ({ id: copy.id, fileId, name: copy.name, ...(copy.gone || leftCopies.get(copy.id)?.gone || !rowLeadsTo(copy) ? { gone: true } : {}) })
    const copies = new Map([...leftCopies].filter(([, left]) => left.id !== draft?.id).map(([id, left]) => [id, entry(left, left.fileId)]))
    for (const [fileId, kept] of draftsByFile) {
      if (kept.id === draft?.id || kept.text === kept.baseText) continue
      copies.delete(kept.id)
      copies.set(kept.id, entry(kept, kept.fileId || fileId))
    }
    return [...copies.values()]
  }
  // A copy of the open file's name comes first. A copy no row leads to is
  // offered whatever is open: the button is the only way to its text.
  // Pressing again goes on to the next copy, so none stays behind two others.
  const leftCopyPresses = new Map()
  let leftCopyPress = 0
  const nextCopy = copies => copies.reduce((next, left) => (!next || (leftCopyPresses.get(left.id) || 0) < (leftCopyPresses.get(next.id) || 0) ? left : next), null)
  const leftCopy = () => nextCopy(leftCopiesNamed(activeFileId ? readReceipt?.name : null)) ||
    nextCopy(otherEditedCopies().reverse().filter(left => left.gone || sourceDisconnected))
  // Copies known to belong to the open project though their handle is gone, and
  // where the original of the one on screen is now: '원본과 비교' reads that.
  const projectCopies = new Set()
  let originalNow = null
  // The same project under a new root. A copy whose file is not where it was
  // opened from has no row that leads to it.
  async function noteUnlistedCopies() {
    const rootId = activeRoot?.rootId
    if (!rootId || !leftCopies.size) { showLeftCopy(); return }
    copyChecks++
    try {
      for (const { id } of [...leftCopies.values()]) {
        let listed = false, keptFileId = null
        try {
          const kept = await service.readDraft({ draftId: id })
          if (disposed || activeRoot?.rootId !== rootId) return
          notePath(kept)
          keptFileId = kept?.fileId || null
          listed = !!kept.sourcePath && (await service.resolvePath({ rootId, path: kept.sourcePath })).kind === 'file'
        } catch { /* offered below: better once too often than never */ }
        if (disposed || activeRoot?.rootId !== rootId) return
        const left = leftCopies.get(id)
        if (!left) continue
        const { gone, ...rest } = left
        const updated = keptFileId ? { ...rest, fileId: keptFileId } : rest
        leftCopies.set(id, listed ? updated : { ...updated, gone: true })
      }
    } finally { copyChecks--; if (!disposed) showLeftCopy() }
  }
  function noteGoneRows(removed, entries, parentPath, complete) {
    const inside = (key, folder) => key === folder || key.startsWith(`${folder}/`)
    const gone = removed.map(node => pathKey(node.dataset.relativePath))
    for (const key of [...draftsByPath.keys(), ...copyPaths.values()]) if (gone.some(folder => inside(key, folder))) gonePaths.add(key)
    noteListing(parentPath, entries, complete)
    if (removed.length) onState(snapshot())
  }
  // What a listed folder says about the files copies were made from. Only the
  // file's own row brings a path back: a folder of the old name may be empty.
  function noteListing(parentPath, entries, complete) {
    const parent = parentPath ? `${pathKey(parentPath)}/` : ''
    const kinds = new Map(entries.map(entry => [pathKey(entry.name), entry.kind]))
    for (const key of new Set([...draftsByPath.keys(), ...copyPaths.values()])) {
      if (!key.startsWith(parent)) continue
      const rest = key.slice(parent.length), at = rest.indexOf('/'), kind = kinds.get(at < 0 ? rest : rest.slice(0, at))
      if (kind === undefined ? complete : kind !== (at < 0 ? 'file' : 'directory')) gonePaths.add(key)
      else if (kind === 'file') gonePaths.delete(key)
    }
    showLeftCopy()
  }
  function restoreCopies(copies) {
    for (const left of Array.isArray(copies) ? copies : []) if (left?.id && left.fileId && left.id !== draft?.id) leftCopies.set(left.id, { ...left })
    showLeftCopy()
    if (activeRoot && leftCopies.size) noteUnlistedCopies().catch(() => {})
  }
  function showLeftCopy() {
    const left = leftCopy()
    leftCopyButton.hidden = !left
    leftCopyButton.title = left ? left.name : ''
    leftCopyButton.textContent = [left?.name, '보관 사본 · 원본 재연결 필요'].filter(Boolean).join(' · ')
  }
  let activeTreeRow = null
  let activePlace = '' // where the open file is in the folder: a link or a search opens it without a row
  // Where the open file is in this folder. A listing gives the same file another handle than a search, an Agent or a card that comes back.
  let openPlace = ''
  const isOpenRow = node => !!activeFileId && (node === activeTreeRow || itemHandles.get(node) === activeFileId || (!!openPlace && pathKey(node.dataset.relativePath) === openPlace))
  const token = () => ++operation
  const present = generation => !disposed && generation === operation
  // Optional original-run fence. It is authority supplied by the caller, not
  // derived from a printed path or the currently selected Board.
  const scopeCurrent = scope => {
    if (disposed || scope?.signal?.aborted) return false
    if (!scope) return true
    try { return typeof scope.rootId === 'string' && !!scope.rootId && typeof scope.isCurrent === 'function' && scope.isCurrent() === true } catch { return false }
  }
  const openCurrent = (generation, rootId, scope) => present(generation) && scopeCurrent(scope)
    && (activeRoot?.rootId || null) === rootId && (!scope || scope.rootId === rootId)
  // `heardOnly`: the words are on the screen already, so the line only reads them out.
  const announce = (message, { heardOnly = false } = {}) => {
    status.className = `egdesk-file-status${heardOnly ? ' egdesk-file-visually-hidden' : ''}`
    status.textContent = message
    refreshFileActions()
    onState(snapshot())
  }
  const isTransientNetworkError = cause => {
    if (!cause || typeof cause !== 'object') return false
    if (cause.isNetworkError === true || cause.code === 'BRIDGE_UNREACHABLE' || cause.code === 'NETWORK_ERROR') return true
    const msg = typeof cause.message === 'string' ? cause.message : ''
    return (cause.name === 'TypeError' && /NetworkError|Failed to fetch|Load failed|fetch/i.test(msg))
      || /^NetworkError\b|ECONNREFUSED|Failed to fetch/i.test(msg)
  }
  const showError = cause => {
    const details = cause?.details
    const transientNetwork = !(details?.fileMayExist === true)
      && !['TARGET_EXISTS', 'SAVE_AS_UNAVAILABLE', 'SAVE_AS_FAILED'].includes(cause?.code || '')
      && !Object.hasOwn(FILE_ERROR_MESSAGES, cause?.code || '')
      && isTransientNetworkError(cause)
    if (details?.fileMayExist === true) {
      const target = typeof details.targetName === 'string' && details.targetName.length > 0 && details.targetName.length <= 256
        && !/[\\/\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(details.targetName)
        ? details.targetName : '새 파일'
      error.textContent = details.created === true
        ? `‘${target}’ 파일은 만들어졌지만 저장을 완료하지 못했습니다. 파일을 확인한 뒤 다른 이름으로 저장하세요. 작업사본은 유지됩니다.`
        : `‘${target}’ 파일이 만들어졌는지 확인되지 않았습니다. 다시 저장하기 전에 파일을 확인하세요. 작업사본은 유지됩니다.`
    } else if (cause?.code === 'TARGET_EXISTS') error.textContent = '같은 이름의 파일이 있습니다. 다른 이름을 선택하세요.'
    else if (cause?.code === 'SAVE_AS_UNAVAILABLE') error.textContent = '새 파일 저장 기능을 사용할 수 없습니다. 작업사본은 유지됩니다.'
    else if (cause?.code === 'SAVE_AS_FAILED') error.textContent = '새 파일을 만들지 못했습니다. 저장 위치를 확인하세요. 작업사본은 유지됩니다.'
    else if (Object.hasOwn(FILE_ERROR_MESSAGES, cause?.code || '')) error.textContent = FILE_ERROR_MESSAGES[cause.code]
    else if (transientNetwork) error.textContent = FILE_REQUEST_FAILED_TEXT
    else error.textContent = extractErrorText(cause, FILE_ERROR_TEXT_OPTIONS) || FILE_REQUEST_FAILED_TEXT
    if (error.dataset) {
      if (transientNetwork) error.dataset.transientNetwork = 'true'
      else delete error.dataset.transientNetwork
    }
    error.hidden = !error.textContent
    announce(details?.fileMayExist === true ? '새 파일 확인 필요 · 작업사본 유지' : draft ? '작업에 실패했습니다. 편집 중인 내용은 그대로 남아 있습니다.' : '작업에 실패했습니다.') // nothing is being edited when a file or folder could not be opened
  }
  const clearError = () => {
    if (error.dataset) delete error.dataset.transientNetwork
    error.textContent = ''
    error.hidden = true
  }
  async function onBridgeRecovered() {
    if (disposed) return false
    const hadTransientError = error.dataset?.transientNetwork === 'true' && !error.hidden
    if (hadTransientError) {
      clearError()
      if (rootMissing) announce(`${activeRoot?.name || '프로젝트'} 폴더를 다시 골라 주세요.`)
      else if (dirty() || draft) announce(dirty() ? '저장되지 않은 변경이 있습니다.' : '작업사본 저장됨 · 원본 유지')
      else announce(activeRoot ? '폴더가 연결되었습니다.' : '', { heardOnly: !!activeRoot })
    }
    // What was typed while the server was away is only on this card. It is written down now, not at the next key: there may be none before the Desk is closed.
    if (draft && bufferText() !== draft.text) { try { await flush() } catch (cause) { showError(cause) } }
    if (activeRoot) {
      try {
        await refreshGitStatus()
        if (activeTab === 'changes') await refreshChanges()
      } catch {}
    }
    return hadTransientError
  }
  // The viewer also carries read-only file information. Only its no-file
  // prompt yields to a rendered result, never to a pending run or script chooser.
  const refreshViewerVisibility = () => {
    const hasResult = !checkPanel.hidden && (checkPanel.querySelector('.egdesk-run-result') || checkPanel.querySelector('.egdesk-file-check-body'))
    viewer.hidden = !editorLabel.hidden || (!activeFileId && !!hasResult)
  }
  const showCheckPanel = () => { checkPanel.hidden = false; refreshViewerVisibility() }
  const hideDiskCheckConfirmation = () => {
    if (!checkPanel.querySelector('.egdesk-file-check-confirm-disk')) return
    checkPanel.replaceChildren()
    checkPanel.hidden = true
    refreshViewerVisibility()
  }
  function refreshFolderControls() {
    const connected = !!activeRoot && !rootMissing
    const twoWays = connected && !projectConnectButton.hidden
    folderOptions.hidden = !connected
    folderOptions.disabled = !twoWays && typeof chooseRoot !== 'function'
    if (twoWays) {
      folderOptions.setAttribute('aria-expanded', String(folderOptionsOpen))
      folderOptions.setAttribute('aria-controls', connectionChoices.id)
    } else for (const name of ['aria-expanded', 'aria-controls']) folderOptions.removeAttribute?.(name)
    connectionChoices.hidden = connected && !(twoWays && folderOptionsOpen)
    connectButton.textContent = rootMissing ? '폴더 다시 연결' : connected ? '폴더 고르기' : '폴더 연결'
    if (connectionChoices.hidden && connectionChoices.contains(document.activeElement)) folderOptions.focus?.()
  }
  // Once a file is open its words want the room the list had: the style may fold the list behind the buttons about it. Not where a file
  // is still to be chosen from it, and not in a Git folder, where it says what changed. A row that was pressed is done with it, until the
  // hand comes back.
  function refreshFold() { treePanel.toggleAttribute?.('data-folds', !!activeFileId && searchFields.hidden && !pendingReconnect && !inRepo) }
  treePanel.addEventListener('pointerenter', () => treePanel.toggleAttribute?.('data-picked', false))
  const refreshRegions = () => {
    const regions = egdeskFileViewRegions({ connected: !!activeRoot, hasFile: !!activeFileId, editable: !editorLabel.hidden })
    root.dataset.fileState = regions.state
    root.toggleAttribute?.('data-file-open', regions.details)
    refreshFold()
    emptyState.hidden = !regions.empty
    searchForm.hidden = !regions.search
    refreshFolderControls()
    treePanel.hidden = !regions.treePanel
    workspace.hidden = !regions.workspace
    fileDetails.hidden = !regions.details
    refreshFileActions()
  }
  const setEditable = enabled => {
    editorLabel.hidden = !enabled
    saveAsButton.disabled = !enabled || !canSaveAs()
    saveAsButton.title = canSaveAs() ? '기존 파일은 덮어쓰지 않습니다.' : '이 환경에서는 새 파일을 안전하게 만들 수 없습니다.'
    sourceSaveNotice.textContent = sourceSaveGuidance()
    reconnectButton.hidden = !enabled || !sourceDisconnected
    layoutSearch()
    refreshRegions()
    refreshViewerVisibility()
  }
  // Text from an older Korean program takes up to half as much room again as a copy: every edit of a file past the limit would be refused, so it is not offered.
  const TOO_LONG_TO_EDIT = '이 파일은 글로 풀면 8MB를 넘어, 여기서는 읽기만 할 수 있습니다.'
  const readOnlyWhenTooLong = text => {
    codeEditor.setReadOnly(text.length * 3 > MAX_TEXT_BYTES && new TextEncoder().encode(text).length > MAX_TEXT_BYTES)
  }
  const sayWhenTooLong = () => {
    if (codeEditor.readOnly) announce(status.className.includes('visually-hidden') || !status.textContent ? TOO_LONG_TO_EDIT : `${status.textContent} ${TOO_LONG_TO_EDIT}`)
  }
  const refreshProjectCheck = () => {
    const scripts = activeProject?.scripts || []
    projectCheckButton.hidden = !scripts.length || typeof runCheck !== 'function'
    projectCheckButton.title = `${scripts.length === 1 ? `${scripts[0].name}: ${scripts[0].command}` : '프로젝트에 저장한 명령 중 하나를 실행합니다.'} · 디스크에 저장된 원본 기준`
    projectCheckButton.disabled = checking
    scriptSettingsButton.hidden = !activeProject || typeof service.setProjectScripts !== 'function'
    projectActions.hidden = scriptSettingsButton.hidden && projectCheckButton.hidden
    checkButton.disabled = typeof runCheck !== 'function' || checking
    checkButton.hidden = projectChecksOnly || !!activeProject || typeof runCheck !== 'function'
    refreshFileActions()
  }
  // The editor only knows \n. Opening a file must not rewrite its line ends, and an
  // edit keeps the ones the file came with.
  const lf = text => text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text
  function bufferText() {
    const value = editor.value
    const text = draft?.text
    if (typeof text !== 'string') return value
    if (text.includes('\r') && lf(value) === lf(text)) return text
    const base = typeof draft.baseText === 'string' ? draft.baseText : text
    if (!base.includes('\r')) return value
    if (lf(value) === lf(base)) return base
    // A copy that lost every line end takes them from the file again.
    return keepLineEnds(value, /[\r\n]/.test(text) ? text : base)
  }
  const dirty = (text) => !!draft && ((text ?? bufferText()) !== draft.text || draft.bufferRevision !== draft.savedRevision)
  let conceptRequest = 0, conceptFile = null
  function clearFileConcepts() {
    conceptRequest++
    conceptFile = null
    findConcepts.disabled = false
    conceptRows.replaceChildren()
    conceptStatus.textContent = ''
  }
  function refreshConceptAction(place) {
    findConcepts.hidden = !place || !activeProject?.projectId || activeProject.rootId !== activeRoot?.rootId ||
      typeof lookupConcepts !== 'function' || canLookupConcepts?.() === false
    if (conceptFile && (findConcepts.hidden || !conceptFile())) clearFileConcepts()
  }
  async function findFileConcepts() {
    if (findConcepts.disabled || findConcepts.hidden) return
    const relativePath = copyablePath()
    refreshConceptAction(relativePath)
    if (findConcepts.hidden) return
    clearFileConcepts()
    const { projectId, rootId } = activeProject
    const fileId = activeFileId, request = conceptRequest
    const current = () => request === conceptRequest && !disposed && fileId === activeFileId &&
      activeRoot?.rootId === rootId && activeProject?.projectId === projectId && copyablePath() === relativePath
    const { boardId, projectionId, selectionRevision } = getProjectTarget?.() || {}
    conceptFile = () => {
      const now = getProjectTarget?.()
      return current() && boardId === now?.boardId && projectionId === now?.projectionId &&
        selectionRevision === now?.selectionRevision
    }
    findConcepts.disabled = true
    conceptStatus.textContent = '연결된 개념을 찾고 있습니다…'
    let rows
    try { rows = await lookupConcepts({ projectId, rootId, relativePath }, current) } catch {}
    if (!current()) return
    findConcepts.disabled = false
    if (!Array.isArray(rows)) {
      conceptStatus.textContent = '개념을 찾지 못했습니다. 보드와 프로젝트 연결을 확인한 뒤 다시 시도하세요.'
      return
    }
    conceptStatus.textContent = rows.length ? `연결된 개념 ${rows.length}개` : '이 파일에 연결된 개념이 없습니다.'
    for (const row of rows) {
      const entry = button(`${row.title} · ${row.detail}`, 'egdesk-file-concept-open', async () => {
        if (!current() || findConcepts.disabled) return
        findConcepts.disabled = true
        conceptStatus.textContent = '기억 지도를 여는 중…'
        let opened = false
        try { opened = await row.open() } catch {}
        if (!current()) return
        findConcepts.disabled = false
        if (!opened) clearFileConcepts()
        conceptStatus.textContent = opened ? `기억 지도에서 열었습니다 · ${row.title}` : '개념을 열지 못했습니다. 다시 찾아보세요.'
      })
      layout(entry, 'text-align: start; white-space: normal; overflow-wrap: anywhere; height: auto; min-width: 0;')
      conceptRows.append(entry)
    }
  }
  function refreshFileActions() {
    const place = copyablePath()
    refreshConceptAction(place)
    if (place !== lastCopyPath) {
      lastCopyPath = place
      copyAttempt++
      copyPathStatus.textContent = ''
    }
    copyPathButton.hidden = !place
    const editable = !!draft && !!activeFileId && !editorLabel.hidden
    const text = editable ? bufferText() : null
    const pending = editable && dirty(text)
    const returnToEditor = !saveButton.hidden && !pending && editable && document.activeElement === saveButton
    const differs = editable && (text !== draft.baseText || originalNote === ORIGINAL_DIFFERS)
    reviewButton.hidden = !editable || (!differs && reviewPanel.hidden)
    saveButton.hidden = !pending
    saveAsButton.hidden = !editable || !canSaveAs()
    sourceSaveNotice.hidden = !editable
    actions.hidden = !editable || [reviewButton, saveButton, saveAsButton, checkButton].every(button => button.hidden)
    if (returnToEditor) codeEditor.focus()
  }
  // The picture this card shows, with its place in the folder: a protected folder is known by it.
  const shownPicture = () => { const shown = !draft && activeFileId ? picture.current() : null; return shown && { ...shown, relativePath: activeTreeRow?.dataset.relativePath || shown.name } }
  // The document this card shows (EGDESK_MULTIMODAL_DOCS, default off: the helper answers none), with its place in the folder.
  const shownDocument = () => { const shown = !draft && activeFileId && docViewer ? docViewer.current() : null; return shown && { ...shown, fileId: activeFileId, relativePath: activeTreeRow?.dataset.relativePath || shown.name } }
  // Only a text reference to a file in the connected folder. Never use the
  // computer's path, the title, a resource handle or a document attachment.
  let lastCopyPath = '', copyAttempt = 0
  function copyablePath() {
    if (disposed || !activeRoot?.rootId || !activeFileId || rootMissing || sourceDisconnected || pendingReconnect) return ''
    if (draft && (draft.rootId !== activeRoot.rootId || draft.sourceConnection === 'reconnect-required')) return ''
    const place = draft?.relativePath || draft?.sourcePath || activePlace
    // Keep the colon for a line number only. Drive names and URLs cannot be shared here.
    return validRelativePath(place) && place === place.trim() && !/[:\u2028\u2029]|^~[^/]*\//.test(place) ? place : ''
  }
  function selectedLine() {
    if (!draft || editorLabel.hidden) return null
    if (codeEditor.mode === 'codemirror') {
      const state = EditorView?.findFromDOM?.(codeEditorHost)?.state
      const range = state?.selection?.main
      return range && !range.empty ? state.doc.lineAt(range.from).number : null
    }
    const start = editor.selectionStart
    if (!(editor.selectionEnd > start)) return null
    const value = editor.value
    let line = 1
    for (let at = value.indexOf('\n'); at >= 0 && at < start; at = value.indexOf('\n', at + 1)) line++
    return line
  }
  async function copyFilePath() {
    const place = copyablePath()
    if (!place) return
    const attempt = ++copyAttempt
    copyPathStatus.textContent = ''
    let copied = ''
    try {
      const line = selectedLine()
      const text = line ? `${place}:${line}` : place
      const win = document.defaultView
      const clipboard = win?.navigator?.clipboard
      if (typeof clipboard?.writeText === 'function') {
        if (await clipboard.writeText(text) !== false) copied = text
      } else {
        // Browser chrome can have the native helper alone. Never retry a rejected write.
        const helper = (win?.Cc || globalThis.Cc)?.['@mozilla.org/widget/clipboardhelper;1']
        if (helper) {
          helper.getService((win?.Ci || globalThis.Ci).nsIClipboardHelper).copyString(text)
          copied = text
        }
      }
    } catch { /* A clipboard error can contain machine-local information. */ }
    if (disposed || attempt !== copyAttempt || place !== copyablePath()) return
    copyPathStatus.textContent = copied ? `${copied} 복사됨 · 대화에 붙여 넣으세요.` : '경로를 복사하지 못했습니다. 다시 시도해 주세요.'
  }
  // Where the open file is on this computer: what else on the Desk names that file finds this card by it. Asked for each time, never kept.
  const openFilePath = () => {
    const folder = disposed || !activeFileId || (draft?.rootId && draft.rootId !== activeRoot?.rootId) ? '' : activeRoot?.displayPath || ''
    const place = draft?.relativePath || activePlace
    if (!folder || !place) return null
    return folder.startsWith('/') ? `${folder.replace(/\/+$/, '')}/${place}` : `${folder.replace(/[\\/]+$/, '')}\\${place.replace(/\//g, '\\')}`
  }
  // What a chat message takes of it: which bytes were read here, and which part of them. range: the part a chip was made with (none of it named: the whole document); left out, the part chosen on the card now.
  const documentCaptureRef = options => {
    const shown = disposed ? null : shownDocument()
    if (!shown?.sha256 || !shown.diskRevision) return null
    const part = options && Object.hasOwn(options, 'range') ? options.range : shown.selectedRange
    return Object.freeze({ fileId: shown.fileId, mode: 'document', sha256: shown.sha256, diskRevision: shown.diskRevision, ...(part ? { range: part } : {}) })
  }
  // A file that is not text: a document's words and tables, why it cannot be opened, or else what the picture viewer has for it.
  function showWithoutText(read, options) {
    if (!docViewer || !isDocument(read)) { docViewer?.clear(); void picture.show(read, options); return }
    // Also ends a picture still being read. Under a document already there is none, and its place would be lost.
    if (!options?.follows || viewer.dataset.document !== 'true') picture.say('')
    docViewer.show(read, options)
  }
  const snapshot = () => ({ ...(draft && projectCopies.has(draft.id) ? { projectCopy: true } : {}), ...(copies => (copies.length ? { copies } : {}))(otherEditedCopies()), rootId: activeRoot?.rootId || null, rootName: activeRoot?.name || null, projectId: activeProject?.projectId || null, fileId: activeFileId, fileName: activeFileId ? title.textContent || null : null, draftId: draft?.id || null, sourceRevision: readReceipt?.diskRevision || null, sourceConnection: sourceDisconnected ? 'reconnect-required' : 'connected', bufferRevision: draft?.bufferRevision ?? null, savedRevision: draft?.savedRevision ?? null, dirty: dirty(), originalDirty: !!draft && typeof draft.baseText === 'string' && bufferText() !== draft.baseText, scrollTop: editorLabel.hidden ? viewer.scrollTop : codeEditor.scrollTop, document: shownDocument() })

  function markCheckStale() {
    projectRevision++
    if (!checkReceipt) return
    checkReceipt.stale = true
    refreshCheckStale()
  }
  function refreshCheckStale() {
    if (!checkReceipt) return
    let label = checkPanel.querySelector('.egdesk-file-check-stale')
    if (!label) { label = el('p', 'egdesk-file-check-stale'); label.setAttribute('role', 'status'); label.setAttribute('data-testid', 'file-check-stale'); checkPanel.append(label) }
    label.textContent = checkReceipt.stale ? '실행 이후 변경 있음 · 아래 결과는 실행을 시작한 폴더·내용 기준입니다.' : ''
    label.hidden = !checkReceipt.stale
  }

  async function act(work) { clearError(); try { await work() } catch (cause) { showError(cause) } }

  function treeItems() { return [...tree.querySelectorAll('[role="treeitem"]')].filter(item => !item.closest('[hidden]')) }
  tree.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.which === 229) return
    const item = event.target.closest?.('[role="treeitem"]')
    if (!item || !tree.contains(item)) return
    const items = treeItems()
    const index = items.indexOf(item)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault(); items[Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault(); items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault(); items[items.length - 1]?.focus()
    } else if (event.key === 'ArrowRight' && item.dataset.kind === 'directory') {
      event.preventDefault(); if (item.getAttribute('aria-expanded') !== 'true') item.click()
      else item.querySelector('[role="treeitem"]')?.focus()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault(); if (item.dataset.kind === 'directory' && item.getAttribute('aria-expanded') === 'true') item.click()
      else item.parentElement?.closest('[role="treeitem"]')?.focus()
    } else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); item.click() }
  })

  const keyOf = relativePath => String(relativePath).normalize('NFC')
  const joinRelative = (parent, name) => parent ? `${parent}/${name}` : name

  function decorateItem(item) {
    const badge = itemBadges.get(item)
    if (!badge) return
    const state = gitIndex.stateFor(item.dataset.relativePath)
    const label = state ? EGDESK_GIT_STATE_LABELS[state] : null
    badge.textContent = label ? label.letter : ''
    badge.hidden = !label
    if (label) item.dataset.gitState = state
    else delete item.dataset.gitState
    item.setAttribute('aria-label', label ? `${item.dataset.name}, ${label.label}` : item.dataset.name)
  }

  function syncActiveTreeItem() {
    for (const node of tree.querySelectorAll('[role="treeitem"]')) {
      const selected = isOpenRow(node)
      if (selected) {
        node.setAttribute('aria-selected', 'true')
        node.setAttribute('aria-current', 'true')
      } else if (typeof node.removeAttribute === 'function') {
        node.removeAttribute('aria-selected')
        node.removeAttribute('aria-current')
      } else {
        node.setAttribute('aria-selected', 'false')
        node.setAttribute('aria-current', 'false')
      }
    }
  }

  function makeTreeItem(entry, parentPath) {
    const item = el('li', `egdesk-file-tree-item egdesk-file-${entry.kind}`, entry.name)
    item.setAttribute('role', 'treeitem')
    item.setAttribute('aria-label', entry.name)
    item.tabIndex = -1
    item.dataset.kind = entry.kind
    item.dataset.name = entry.name
    item.dataset.relativePath = joinRelative(parentPath, entry.name)
    if (entry.id) itemHandles.set(item, entry.id)
    if (isOpenRow(item)) {
      item.setAttribute('aria-selected', 'true')
      item.setAttribute('aria-current', 'true')
    }
    const badge = el('span', 'egdesk-file-tree-state')
    badge.setAttribute('aria-hidden', 'true')
    badge.hidden = true
    item.append(badge)
    itemBadges.set(item, badge)
    if (entry.kind === 'blocked') {
      item.setAttribute('aria-disabled', 'true')
      item.title = entry.reason === 'symlink' ? '심볼릭 링크는 열지 않습니다.' : '이 항목은 열 수 없습니다.'
    } else if (entry.kind === 'directory') {
      item.setAttribute('aria-expanded', 'false')
      item.addEventListener('click', event => { event.stopPropagation(); if (event.target.closest('[role="treeitem"]') !== item) return; act(async () => {
        const expanded = item.getAttribute('aria-expanded') === 'true'
        item.setAttribute('aria-expanded', expanded ? 'false' : 'true')
        let children = item.querySelector('[role="group"]')
        const readBefore = !!children
        if (!children) {
          children = el('ul', 'egdesk-file-tree-group')
          children.setAttribute('role', 'group')
          item.append(children)
          try {
            const loaded = await appendDirectory(itemHandles.get(item), children, 0, treeGeneration, item.dataset.relativePath)
            if (!loaded && !children.children?.length && !loadedGroups.has(keyOf(item.dataset.relativePath))) {
              children.remove()
              if (item.isConnected !== false) item.setAttribute('aria-expanded', 'false')
              return
            }
          } catch (cause) {
            children.remove()
            if (item.isConnected !== false) item.setAttribute('aria-expanded', 'false')
            throw cause
          }
        }
        children.hidden = item.getAttribute('aria-expanded') !== 'true'
        if (readBefore && !children.hidden) onFolderShown()
      }) })
    } else {
      item.addEventListener('click', event => {
        event.stopPropagation()
        const id = itemHandles.get(item)
        act(async () => { if (await (pendingReconnect ? reconnectSource(id) : openFile(id, null, { treeRow: item }))) treePanel.toggleAttribute?.('data-picked', true) })
      })
    }
    decorateItem(item)
    return item
  }

  // An opened folder with nothing in it. Not a tree row: there is nothing to open.
  function emptyRow() {
    const row = el('li', 'egdesk-file-tree-empty', '표시할 항목이 없습니다.')
    layout(row, 'padding: 2px 8px; opacity: 0.7;')
    return row
  }
  const isMoreRow = node => node.className === 'egdesk-file-tree-more-row'

  function moreRow(directoryId, group, nextCursor, generation, parentPath) {
    const holder = el('li', 'egdesk-file-tree-more-row')
    let loading = false
    const holderLive = () => holder.isConnected !== false && (typeof group.contains !== 'function' || group.contains(holder))
    const more = button('더 보기', 'egdesk-file-tree-more', () => act(async () => {
      if (loading || disposed || generation !== treeGeneration || !holderLive()) return
      const loaded = loadedGroups.get(keyOf(parentPath))
      if (!loaded || loaded.group !== group) return
      loading = true; more.disabled = true
      try {
        // Parent listings reissue opaque IDs even for the same directory.
        // Use the live handle, keeping this exact cursor and the button until
        // the requested page has actually arrived. If a handle is reissued
        // during the request, retry once with the same cursor on this click.
        let directoryId = loaded.directoryId
        for (let attempt = 0; attempt < 2; attempt++) {
          if (await appendDirectory(directoryId, group, nextCursor, generation, parentPath, null, false, holderLive)) { holder.remove(); break }
          if (disposed || generation !== treeGeneration || !holderLive() || loadedGroups.get(keyOf(parentPath)) !== loaded ||
              loaded.group !== group || !loaded.directoryId || loaded.directoryId === directoryId) break
          directoryId = loaded.directoryId
        }
      } finally { loading = false; more.disabled = false }
    }))
    more.addEventListener('click', event => event.stopPropagation())
    holder.append(more)
    return holder
  }

  async function appendDirectory(directoryId, group, cursor = 0, generation = treeGeneration, parentPath = '', opening = null, retryOnRebound = true, stillCurrent = null) {
    const ownerItem = parentPath ? group.parentElement?.closest?.('[role="treeitem"]') : null
    const treeCurrent = () => !disposed && generation === treeGeneration && (!opening || openCurrent(opening.generation, opening.rootId, opening.scope))
    const groupCurrent = () => !parentPath || !!ownerItem && ownerItem.isConnected !== false && ownerItem.contains(group)
    const current = () => treeCurrent() && groupCurrent() && (!ownerItem || itemHandles.get(ownerItem) === directoryId) && (!stillCurrent || stillCurrent())
    const retryRebound = () => {
      if (!parentPath || !treeCurrent() || !groupCurrent()) return
      const replacementId = itemHandles.get(ownerItem)
      if (!replacementId || replacementId === directoryId) return
      const key = keyOf(parentPath)
      let loaded = loadedGroups.get(key)
      if (loaded && loaded.group !== group) return
      if (!loaded) { loaded = { group, directoryId: replacementId, parentPath, loaded: 0 }; loadedGroups.set(key, loaded) }
      else loaded.directoryId = replacementId
      queueFileChange(key, () => treeCurrent() && groupCurrent() && loadedGroups.get(key) === loaded, false,
        itemAuthorities.get(ownerItem) || unscopedFileAuthority)
    }
    if (!current()) { if (retryOnRebound) retryRebound(); return false }
    let result
    try { result = await service.listDirectory({ directoryId, cursor, limit: 100 }) }
    catch (cause) { if (!current()) { if (retryOnRebound) retryRebound(); return false } throw cause }
    if (!current()) { if (retryOnRebound) retryRebound(); return false }
    // A card that comes back keeps no path of its folder; the folder says where it is.
    if (!parentPath && result.displayPath && activeRoot && !activeRoot.displayPath) activeRoot = { ...activeRoot, displayPath: result.displayPath }
    const key = keyOf(parentPath)
    if (cursor === 0) loadedGroups.set(key, { group, directoryId, parentPath, loaded: 0 })
    const registered = loadedGroups.get(key)
    if (registered?.group === group) registered.loaded += result.entries.length
    for (const entry of result.entries) group.append(makeTreeItem(entry, parentPath))
    if (result.nextCursor != null && result.nextCursor !== cursor) group.append(moreRow(directoryId, group, result.nextCursor, generation, parentPath))
    else if (parentPath && cursor === 0 && !result.entries.length) group.append(emptyRow())
    noteListing(parentPath, [...group.children].filter(node => node.getAttribute?.('role') === 'treeitem').map(node => ({ name: node.dataset.name, kind: node.dataset.kind })), result.nextCursor == null)
    return true
  }

  function forgetLoaded(relativePath) {
    const key = keyOf(relativePath)
    for (const loaded of [...loadedGroups.keys()]) if (loaded === key || loaded.startsWith(`${key}/`)) loadedGroups.delete(loaded)
  }

  function ensureRovingTabStop() {
    const items = treeItems()
    if (items.length && !items.some(item => item.getAttribute('tabindex') === '0')) items[0].setAttribute('tabindex', '0')
  }

  // Rows added or removed above the ones being read must not move them. Returns
  // a step that puts the top row of a scrolled list back where it was.
  function holdTopRow(removed) {
    let scroller = tree
    while (scroller && scroller !== root && !(scroller.scrollTop > 0)) scroller = scroller.parentElement
    if (!(scroller?.scrollTop > 0) || scroller === root) return () => {}
    const place = node => node.getBoundingClientRect()
    const edge = place(scroller).top
    const row = treeItems().find(item => place(item).top >= edge && !removed.some(node => node.contains(item)))
    if (!row) return () => {}
    // The Desk draws a card larger or smaller; scrolling counts in its own pixels.
    const scale = place(scroller).height / scroller.offsetHeight || 1
    const before = place(row).top
    return () => { const moved = (place(row).top - before) / scale; if (moved) scroller.scrollTop += moved }
  }

  // Re-list one loaded folder and reconcile by name: kept items (and their
  // expanded subtrees) stay, new names are added in listing order, gone names
  // are removed. Handles are refreshed from the new listing.
  async function reconcileFolder(folderKey, generation, isCurrent = unscopedFileChange, isAuthorized = unscopedFileAuthority) {
    if (!await fileChangeAuthorized(isAuthorized, isCurrent)) return
    const loaded = loadedGroups.get(folderKey)
    if (!loaded) return
    const refreshSequence = (loaded.refreshSequence || 0) + 1
    loaded.refreshSequence = refreshSequence
    const directoryId = loaded.directoryId
    const sameRefresh = () => !disposed && generation === treeGeneration && loadedGroups.get(folderKey) === loaded &&
      loaded.refreshSequence === refreshSequence && fileChangeCurrent(isCurrent)
    const current = () => sameRefresh() && loaded.directoryId === directoryId
    const retryRebound = () => {
      // Opaque child IDs are reissued by a parent listing. Never apply a
      // response from the prior ID, even if the same name stayed expanded.
      // Debounce a fresh listing without guessing a rename or recursing here.
      if (sameRefresh() && loaded.directoryId !== directoryId) queueFileChange(folderKey, isCurrent, false, isAuthorized)
    }
    if (!current()) return
    const wanted = Math.max(loaded.loaded, 1)
    const listed = []
    let cursor = 0
    let nextCursor = null
    const seenCursors = new Set([0])
    try {
      do {
        const page = await service.listDirectory({ directoryId, cursor, limit: Math.min(200, Math.max(100, wanted - listed.length)) })
        if (!current()) { retryRebound(); return }
        if (!await fileChangeAuthorized(isAuthorized, current)) { if (!current()) retryRebound(); return }
        const entries = Array.isArray(page?.entries) ? page.entries : []
        listed.push(...entries)
        const prevCursor = cursor
        nextCursor = page?.nextCursor ?? null
        if (!entries.length || nextCursor == null || nextCursor === prevCursor || seenCursors.has(nextCursor)) { nextCursor = null; break }
        seenCursors.add(nextCursor)
        cursor = nextCursor
      } while (listed.length < wanted)
    } catch {
      // The folder itself is gone or replaced; its parent's reconcile removes it.
      // A failed old request is also not authority to forget current state.
      if (!await fileChangeAuthorized(isAuthorized, current)) { if (!current()) retryRebound(); return }
      if (folderKey && current()) forgetLoaded(folderKey)
      else retryRebound()
      return
    }
    const currentItems = [...loaded.group.children].filter(node => node.getAttribute?.('role') === 'treeitem')
    const hadMore = [...loaded.group.children].some(isMoreRow)
    const existing = new Map(currentItems.map(node => [node.dataset.name, node]))
    const items = []
    for (const entry of listed) {
      const kept = existing.get(entry.name)
      if (kept && kept.dataset.kind === entry.kind) {
        existing.delete(entry.name)
        if (entry.id) { itemHandles.set(kept, entry.id); itemAuthorities.set(kept, isAuthorized) }
        if (entry.id && entry.kind === 'directory') { const child = loadedGroups.get(keyOf(kept.dataset.relativePath)); if (child) child.directoryId = entry.id }
        decorateItem(kept)
        items.push(kept)
      } else items.push(makeTreeItem(entry, loaded.parentPath))
    }
    const removed = [...existing.values()]
    loaded.loaded = listed.length
    noteGoneRows(removed, listed, loaded.parentPath, nextCursor == null)
    // Content edits leave the listing as it was: no DOM churn, no focus loss.
    if (!removed.length && !hadMore && nextCursor == null && items.length === currentItems.length && items.every((item, index) => item === currentItems[index])) return
    const active = document.activeElement
    const focusLost = removed.some(node => node.contains(active))
    const focusKept = !focusLost && items.some(node => node.contains(active)) ? active : null
    for (const node of removed) forgetLoaded(node.dataset.relativePath)
    const holdRow = holdTopRow(removed)
    loaded.group.replaceChildren(...items, ...(nextCursor != null ? [moreRow(loaded.directoryId, loaded.group, nextCursor, generation, loaded.parentPath)] : loaded.parentPath && !items.length ? [emptyRow()] : []))
    holdRow()
    if (focusKept && document.activeElement !== focusKept) focusKept.focus?.({ preventScroll: true })
    if (focusLost) (loaded.group.parentElement?.closest?.('[role="treeitem"]') || items[0])?.focus?.({ preventScroll: true })
    ensureRovingTabStop()
  }

  async function refreshGitStatus(isCurrent = unscopedFileChange, isAuthorized = unscopedFileAuthority) {
    if (!await fileChangeAuthorized(isAuthorized, isCurrent) || !activeRoot || typeof service.gitStatus !== 'function') return null
    const currentToken = ++statusToken
    const generation = treeGeneration
    const current = () => !disposed && generation === treeGeneration && currentToken === statusToken && fileChangeCurrent(isCurrent)
    let result
    try { result = await service.gitStatus({ rootId: activeRoot.rootId }) }
    catch { return null }
    if (!await fileChangeAuthorized(isAuthorized, current)) return null
    gitIndex = createEGDeskGitStateIndex(result?.available && result?.isRepo ? result.entries : [])
    inRepo = result?.available === true && result.isRepo === true
    refreshFold()
    showChangesTab(!(result?.available === true && result.isRepo === false))
    for (const item of tree.querySelectorAll('[role="treeitem"]')) decorateItem(item)
    return result
  }

  async function openRoot(rootHandle, { preserveDraft = false, project = undefined, scope = null } = {}) {
    if (!rootHandle?.rootId || !rootHandle?.directoryId) throw new Error('허용된 폴더 핸들이 없습니다.')
    if (!scopeCurrent(scope) || scope && scope.rootId !== rootHandle.rootId) return false
    // Claim the operation before the first await; an older flush may not adopt
    // a new root after a more recent file/root selection or close.
    const generation = token()
    rootHandle = { ...rootHandle }
    if (draft && bufferText() !== draft.text) {
      try { await flush() }
      catch (cause) { if (!present(generation) || !scopeCurrent(scope)) return false; throw cause }
      if (!present(generation) || !scopeCurrent(scope)) return false
    }
    treeGeneration++
    changeReviewToken++
    hideDiskCheckConfirmation()
    markCheckStale()
    scriptPanel.hidden = true
    activeProject = project !== undefined ? project : activeProject?.rootId === rootHandle.rootId ? activeProject : null
    refreshProjectCheck()
    changeReview?.dispose(); changeReview = null; changeReviewPanel.hidden = true
    activeRoot = rootHandle; rootMissing = false; folderOptionsOpen = false; inRepo = false; openPlace = ''
    setSearchOpen(false)
    if (!preserveDraft) leaveCopies()
    if (!preserveDraft) { closeReview(); activeFileId = null; activeTreeRow = null; draft = null; readReceipt = null; sourceDisconnected = false; pendingReconnect = false; originalNote = ''; originalLook = null; unackedEditOps.clear() }
    refreshRegions()
    loadedGroups.clear(); pendingFolders.clear(); treeDraftsBySource.clear(); draftsByPath.clear(); gonePaths.clear(); closedPaths.clear(); gitIndex = createEGDeskGitStateIndex([])
    if (fileChangeTimer) { timers.clearTimeout(fileChangeTimer); fileChangeTimer = null }
    tree.replaceChildren()
    clearSearchResults()
    changeList.replaceChildren(); changesSummary.textContent = ''; changeDiffPanel.hidden = true; delete workspace.dataset.changeDiffActive
    if (!preserveDraft) { setTitle(rootHandle.name || '연결된 폴더'); setEditable(false); docViewer?.clear(); picture.say('목록에서 파일 이름을 누르세요.'); showLeftCopy() }
    const listed = await appendDirectory(rootHandle.directoryId, tree, 0, treeGeneration, '', scope ? { generation, rootId: rootHandle.rootId, scope } : null)
    if (openCurrent(generation, rootHandle.rootId, scope)) {
      const first = tree.querySelector('[role="treeitem"]')
      first?.setAttribute('tabindex', '0')
      if (listed && !first && !preserveDraft) picture.say('빈 폴더입니다.')
      announce('폴더가 연결되었습니다.', { heardOnly: true })
      if (leftCopies.size) noteUnlistedCopies().catch(() => {})
      // Background: a slow git status must not hold the tree or a restore.
      // An original-run read opens only files, not an implicit git subprocess.
      if (!scope) {
        refreshGitStatus().catch(() => {})
        if (activeTab === 'changes') refreshChanges().catch(() => {})
      }
      return true
    }
    return false
  }

  function selectTab(name) {
    if (name === 'changes' && !hasGitChanges) return
    activeTab = name === 'changes' ? 'changes' : 'files'
    for (const tab of [filesTab, changesTab]) {
      const selected = tab.dataset.tab === activeTab
      tab.setAttribute('aria-selected', String(selected))
      tab.tabIndex = selected ? 0 : -1
    }
    tree.hidden = activeTab !== 'files'
    changesPanel.hidden = activeTab !== 'changes'
    if (activeTab === 'files') {
      if (!changeDiffPanel.hidden) {
        changeDiffPanel.hidden = true
        for (const prev of changeList.querySelectorAll('.egdesk-file-change-row[aria-current="true"]')) {
          prev.removeAttribute('aria-current')
        }
        if (draft) announce(draft.name || draft.relativePath || '파일')
      }
      delete workspace.dataset.changeDiffActive
      try { workspace.scrollTop = 0 } catch {}
    } else if (activeTab === 'changes') {
      if (!changeDiffPanel.hidden) workspace.dataset.changeDiffActive = 'true'
      act(refreshChanges)
    }
  }

  // A folder outside git has no changes to list, and one tab alone chooses nothing.
  function showChangesTab(shown) {
    tabs.hidden = !shown
    if (!shown && activeTab === 'changes') selectTab('files')
  }

  function setSearchMode(mode) {
    if (mode === 'contents' && !hasContentSearch) return
    const nextMode = mode === 'contents' ? 'contents' : 'names'
    if (nextMode !== searchMode) clearSearchResults()
    searchMode = nextMode
    for (const radio of [nameModeButton, contentModeButton]) {
      const checked = radio.dataset.mode === searchMode
      radio.setAttribute('aria-checked', String(checked))
      radio.tabIndex = checked ? 0 : -1
    }
    searchLabelText.textContent = searchMode === 'contents' ? '파일 내용 검색' : '파일 이름 검색'
    searchInput.placeholder = searchLabelText.textContent
    searchInput.title = searchMode === 'names' ? '파일 이름이나 경로로 검색' : searchLabelText.textContent
    searchInput.setAttribute('aria-description', `${searchInput.title}. 검색 후 위아래 방향키로 고르고 Enter로 여세요.`)
  }

  const formatHunkLineSpan = (startLine, lines) => {
    const start = Number.isFinite(Number(startLine)) ? Math.max(1, Math.trunc(Number(startLine))) : 1
    const count = Array.isArray(lines) ? lines.length : 0
    if (count <= 0) return `${start}번째 줄 (0줄)`
    if (count === 1) return `${start}번째 줄 (1줄)`
    return `${start}~${start + count - 1}번째 줄 (${count}줄)`
  }

  function hunkSections(hunks, { before, after, heading }) {
    const list = (Array.isArray(hunks) ? hunks : []).filter(h => h && typeof h === 'object').slice(0, 200)
    return list.map(hunk => {
      const baseLines = Array.isArray(hunk.baseLines) ? hunk.baseLines.slice(0, 2000).map(l => String(l ?? '')) : []
      const currentLines = Array.isArray(hunk.currentLines) ? hunk.currentLines.slice(0, 2000).map(l => String(l ?? '')) : []
      const safeHunk = { ...hunk, baseLines, currentLines }
      const section = el('section', 'egdesk-file-hunk')
      section.append(el('h4', 'egdesk-file-hunk-title', heading(safeHunk)))
      const baseText = el('pre', 'egdesk-file-hunk-before', baseLines.join('\n'))
      baseText.setAttribute('aria-label', before)
      const currentText = el('pre', 'egdesk-file-hunk-after', currentLines.join('\n'))
      currentText.setAttribute('aria-label', after)
      if (baseLines.length) section.append(el('div', 'egd-hunk-band egd-hunk-band-del', `− ${before}`))
      section.append(baseText)
      if (currentLines.length) section.append(el('div', 'egd-hunk-band egd-hunk-band-add', `+ ${after}`))
      section.append(currentText)
      return section
    })
  }

  async function refreshChanges(isCurrent = unscopedFileChange, isAuthorized = unscopedFileAuthority) {
    if (!await fileChangeAuthorized(isAuthorized, isCurrent) || !hasGitChanges) return null
    if (!activeRoot) { changeList.replaceChildren(); changesSummary.textContent = '먼저 폴더를 연결하세요.'; return null }
    const currentToken = ++changesToken
    const generation = treeGeneration
    const current = () => !disposed && generation === treeGeneration && currentToken === changesToken && fileChangeCurrent(isCurrent)
    changesPanel.setAttribute('aria-busy', 'true')
    try {
      const result = await service.gitChanges({ rootId: activeRoot.rootId, scope: 'uncommitted' })
      if (!await fileChangeAuthorized(isAuthorized, current)) return null
      renderChanges(result)
      return result
    } finally { if (currentToken === changesToken) changesPanel.setAttribute('aria-busy', 'false') }
  }

  const gitStateLabelFor = status => (typeof status === 'string' && Object.hasOwn(EGDESK_GIT_STATE_LABELS, status)
    ? EGDESK_GIT_STATE_LABELS[status] : EGDESK_GIT_STATE_LABELS.modified)

  function renderChanges(result) {
    changeList.replaceChildren()
    if (!result || typeof result !== 'object') { changesSummary.textContent = 'git을 찾을 수 없어 변경을 볼 수 없습니다.'; return }
    const branch = result.branch ? `${result.branch} · ` : ''
    if (!result.available) { changesSummary.textContent = 'git을 찾을 수 없어 변경을 볼 수 없습니다.'; return }
    if (!result.isRepo) { changesSummary.textContent = '이 폴더는 git 저장소 안에 있지 않습니다.'; return }
    const files = Array.isArray(result.files) ? result.files.filter(f => f && typeof f === 'object').slice(0, 500) : []
    if (!files.length) { changesSummary.textContent = `${branch}커밋 안 한 변경이 없습니다.`; return }
    const totals = result.totals || { files: files.length, additions: 0, deletions: 0 }
    changesSummary.textContent = `${branch}파일 ${totals.files}개${result.countsAvailable === false ? '' : ` · +${totals.additions} −${totals.deletions}`}${result.truncated ? ' · 일부만 표시' : ''}`
    for (const file of files) {
      const label = gitStateLabelFor(file.status)
      const counts = file.binary ? '이진 파일' : Number.isInteger(file.additions) ? `+${file.additions} −${file.deletions}` : ''
      const row = el('li', 'egdesk-file-change-item')
      row.dataset.status = file.status
      const open = button('', 'egdesk-file-change-row', () => act(() => showChangeDiff(file, open)))
      const letter = el('span', 'egdesk-file-change-state', label.letter)
      letter.setAttribute('aria-hidden', 'true')
      open.append(letter, el('span', 'egdesk-file-change-path', file.previousPath ? `${file.previousPath} → ${file.relativePath}` : file.relativePath), el('span', 'egdesk-file-change-counts', counts))
      open.setAttribute('aria-label', `${file.relativePath}, ${label.label}${counts ? `, ${counts}` : ''}`)
      row.append(open)
      changeList.append(row)
    }
  }

  async function showChangeDiff(file, rowButton = null) {
    const currentToken = ++diffToken
    const generation = treeGeneration
    const diff = await service.gitFileDiff({ changeId: file.changeId })
    if (disposed || generation !== treeGeneration || currentToken !== diffToken) return
    for (const prev of changeList.querySelectorAll('.egdesk-file-change-row[aria-current="true"]')) {
      prev.removeAttribute('aria-current')
    }
    if (rowButton && rowButton.isConnected !== false) rowButton.setAttribute('aria-current', 'true')
    const label = gitStateLabelFor(diff?.status)
    const diffHunks = Array.isArray(diff?.hunks) ? diff.hunks.filter(h => h && typeof h === 'object') : []
    changeDiffPanel.replaceChildren(el('h3', 'egdesk-file-change-diff-heading', `${diff.relativePath} · ${label.label}`))
    if (diff.previousPath) changeDiffPanel.append(el('p', 'egdesk-file-change-previous', `이전 이름: ${diff.previousPath}`))
    if (diff.fileId && diff.status !== 'deleted') changeDiffPanel.append(button('파일 열기', 'egdesk-file-change-open', () => act(() => openFile(diff.fileId, null, { keepChangeDiff: true }))))
    if (diff.binary) changeDiffPanel.append(el('p', 'egdesk-file-no-changes', '이진 파일은 줄 비교를 보여 주지 않습니다.'))
    else if (diff.tooLarge) changeDiffPanel.append(el('p', 'egdesk-file-no-changes', '파일이 1MB보다 커서 비교를 보여 주지 않습니다.'))
    else if (!diffHunks.length) changeDiffPanel.append(el('p', 'egdesk-file-no-changes', diff.status === 'renamed' ? '이름만 바뀌었습니다.' : '내용 변경이 없습니다.'))
    else changeDiffPanel.append(...hunkSections(diffHunks, { before: '커밋된 내용', after: '지금 내용', heading: hunk => `커밋 ${formatHunkLineSpan(hunk.baseStartLine, hunk.baseLines)} ↔ 지금 ${formatHunkLineSpan(hunk.currentStartLine, hunk.currentLines)}` }))
    if (diff.truncated && !diff.tooLarge) changeDiffPanel.append(el('p', 'egdesk-file-change-truncated', '비교가 길어 앞부분만 보여 줍니다.'))
    changeDiffPanel.hidden = false
    if (activeTab === 'changes') workspace.dataset.changeDiffActive = 'true'
    else delete workspace.dataset.changeDiffActive
    try { workspace.scrollTop = 0 } catch {}
    try { changeDiffPanel.scrollIntoView?.({ block: 'start' }) } catch {}
    announce(`변경 보기 · ${diff.relativePath}`)
  }

  // Watcher entry point (`file.changed` relayed to the screen). Changes are
  // collected for fileChangeDelayMs (trailing, not reset by later events),
  // then only the affected loaded folders are re-listed — the changed-paths-only
  // refresh of vibe-kanban diff_stream.rs:379-420 (Apache-2.0), pattern only.
  function queueFileChange(folder, isCurrent, refreshGit, isAuthorized = unscopedFileAuthority) {
    let scopes = pendingFolders.get(folder)
    if (!scopes) { scopes = new Map(); pendingFolders.set(folder, scopes) }
    scopes.set(isCurrent, { refreshGit: scopes.get(isCurrent)?.refreshGit === true || refreshGit !== false, isAuthorized })
    if (!fileChangeTimer) fileChangeTimer = timers.setTimeout(() => { fileChangeTimer = null; flushFileChanges().catch(() => {}) }, fileChangeDelayMs)
  }

  function onFileChanged(event, { isCurrent = unscopedFileChange, isAuthorized = unscopedFileAuthority, refreshGit = true } = {}) {
    const change = normalizeFileChangedEvent(event)
    if (typeof isCurrent !== 'function' || typeof isAuthorized !== 'function' || !fileChangeCurrent(isCurrent) || disposed || !change || !activeRoot || change.rootId !== activeRoot.rootId) return false
    markCheckStale()
    const folder = keyOf(parentFolderOf(change.relativePath))
    queueFileChange(folder, isCurrent, refreshGit, isAuthorized)
    if (change.change === 'rename') {
      const childKey = keyOf(change.relativePath), child = loadedGroups.get(childKey)
      const item = child?.group.parentElement?.closest?.('[role="treeitem"]')
      // A rename event on an expanded directory says only that this path
      // changed. Re-list that path after its parent; infer no old/new pair.
      if (item?.getAttribute('aria-expanded') === 'true') queueFileChange(childKey, isCurrent, false, isAuthorized)
    }
    return true
  }

  // Whether the rows of a loaded folder still match the disk. This reads names
  // without new handles and touches no row, so a match costs one small request.
  async function folderDiffers(loaded) {
    const rows = [...loaded.group.children].filter(node => node.getAttribute?.('role') === 'treeitem')
    const hadMore = [...loaded.group.children].some(isMoreRow)
    const page = await service.listDirectory({ directoryId: loaded.directoryId, cursor: 0, limit: Math.max(rows.length, 1), handles: false })
    const entries = Array.isArray(page?.entries) ? page.entries : []
    return entries.length !== rows.length || (page.nextCursor != null) !== hadMore ||
      entries.some((entry, index) => entry.name !== rows[index].dataset.name || entry.kind !== rows[index].dataset.kind)
  }

  // Said once when the connected folder itself is gone, and once when it is
  // back. Its rows stay: they are what was read last.
  function noteRootMissing(missing) {
    if (!activeRoot || missing === rootMissing) return
    rootMissing = missing
    refreshFolderControls()
    announce(missing ? `${activeRoot.name || '프로젝트'} 폴더를 다시 골라 주세요.` : '폴더가 연결되었습니다.', { heardOnly: !missing })
  }

  // A file event can be lost: macOS drops some under load, and the watcher
  // refuses more than it may publish in a second. The card calls this when the
  // person looks at the tree again. Only folders open on screen are compared,
  // and a difference takes the same way as the event that never came.
  async function recheckFolders({ isCurrent = unscopedFileChange, isAuthorized = unscopedFileAuthority, refreshGit = true } = {}) {
    const generation = treeGeneration
    const current = () => !disposed && !!activeRoot && generation === treeGeneration && fileChangeCurrent(isCurrent)
    if (!await fileChangeAuthorized(isAuthorized, current)) return 0
    const open = group => {
      for (let node = group; node && node !== tree; node = node.parentElement) if (node.hidden) return false
      return true
    }
    let found = 0
    for (const [folder, loaded] of [...loadedGroups]) {
      if (loadedGroups.get(folder) !== loaded || !open(loaded.group)) continue
      let differs = false, replaced = false, missing = null
      try { differs = await folderDiffers(loaded); missing = false }
      catch (cause) {
        // Another folder under the same name: only its parent can hand out the new one.
        replaced = !!folder && cause?.code === 'RESOURCE_CHANGED'
        if (cause?.code === 'ROOT_UNAVAILABLE' || cause?.code === 'ROOT_CHANGED') missing = true
      }
      if (!current()) return found
      if (missing !== null) noteRootMissing(missing)
      if (missing) return found
      if (!differs && !replaced) continue
      found += 1
      if (replaced) queueFileChange(keyOf(parentFolderOf(folder)), isCurrent, refreshGit, isAuthorized)
      queueFileChange(folder, isCurrent, refreshGit, isAuthorized)
    }
    if (found) markCheckStale()
    return found
  }

  // What the status line says about the open file's original, and what the last
  // look at it found, so an original that did not change is not read again.
  const ORIGINAL_DIFFERS = '원본이 열 때와 다릅니다.', ORIGINAL_GONE = FILE_ERROR_MESSAGES.RESOURCE_UNAVAILABLE
  let originalNote = '', originalLook = null
  function noteOriginal(note) {
    if (note === originalNote) return
    const before = originalNote
    originalNote = note
    if (note) announce(note)
    else if (status.textContent.includes(before)) announce(draft ? '작업사본을 열었습니다. 원본은 유지됩니다.' : '읽기 전용 파일 정보가 열렸습니다.', { heardOnly: true })
  }
  // Typing changes the status line; what it said about the original stays.
  const sayEdited = (message, { heardOnly = false } = {}) => announce(originalNote ? `${message} ${originalNote}` : message,
    { heardOnly: heardOnly && !originalNote && !sourceDisconnected })

  // Brings the open file to what the disk holds now. It never touches a copy
  // with anything typed in it, saved or not: that text stays as it is until the
  // person opens the file again, and the status line says its original changed.
  // A file that is gone is said the same way. File events only refresh the list, so this is
  // the one way a change reaches the text and it can never arrive twice.
  let openFileRecheck = null
  function recheckOpenFile(scope = {}) {
    openFileRecheck ||= followOpenFile(scope).catch(() => false).finally(() => { openFileRecheck = null })
    return openFileRecheck
  }
  async function followOpenFile({ isCurrent = unscopedFileChange, isAuthorized = unscopedFileAuthority } = {}) {
    const generation = operation, fileId = activeFileId, opened = draft, receipt = readReceipt
    const watching = () => present(generation) && activeFileId === fileId && draft?.id === opened?.id &&
      !sourceDisconnected && !pendingReconnect && !composing && !codeEditor.composing && fileChangeCurrent(isCurrent)
    const untouched = () => watching() && draft === opened && readReceipt === receipt && (!opened || (!dirty() && bufferText() === opened.baseText))
    if (!activeRoot || !fileId || !receipt?.stamp || !watching() || !await fileChangeAuthorized(isAuthorized, watching)) return false
    const follows = untouched()
    const shown = opened ? opened.sourceRevision : receipt.diskRevision
    const last = originalLook?.fileId === fileId && originalLook.draftId === opened?.id && originalLook.follows === follows ? originalLook : null
    const placePath = opened?.relativePath || activeTreeRow?.dataset.relativePath || null
    const stamp = last ? last.stamp : shown === receipt.diskRevision ? receipt.stamp : null
    const told = note => { if (watching()) noteOriginal(note); return false }
    const remember = note => { originalLook = { fileId, draftId: opened?.id, follows, id, stamp: read.stamp, note }; return told(note) }
    let id = last?.id || fileId, read
    try { read = await service.readFile(stamp ? { fileId: id, unlessStamp: stamp } : { fileId: id }) }
    catch (cause) {
      if (cause?.code === 'FILE_TOO_LARGE') return told(ORIGINAL_DIFFERS)
      // Many programs save by putting a new file in the old one's place.
      if (!['RESOURCE_CHANGED', 'RESOURCE_UNAVAILABLE', 'SYMLINK'].includes(cause?.code) || !placePath || typeof service.resolvePath !== 'function' || !watching()) return false
      let found
      try { found = await service.resolvePath({ rootId: activeRoot.rootId, path: placePath }) }
      catch (gone) { return gone?.code === 'RESOURCE_UNAVAILABLE' && told(ORIGINAL_GONE) }
      if (found?.kind !== 'file') return told(ORIGINAL_GONE)
      if (!watching()) return false
      id = found.id
      try { read = await service.readFile({ fileId: id }) }
      catch (again) { return again?.code === 'FILE_TOO_LARGE' && told(ORIGINAL_DIFFERS) }
    }
    if (read.unchanged) return told(last ? last.note : '')
    if (!watching()) return false
    if (!follows) return remember(opened.sourceHash && read.sha256 && read.sha256 !== opened.sourceHash ? ORIGINAL_DIFFERS : '')
    if (!untouched()) return false
    if (!!opened !== (read.kind === 'text')) return remember(ORIGINAL_DIFFERS)
    if (id === fileId && read.diskRevision === shown) { receipt.stamp = read.stamp; return told('') }
    // The same copy takes the new content; a file written all day must not leave a copy for each change.
    let next = null
    if (opened) {
      try { next = await service.createDraft({ fileId: id, replaces: opened.id, expectedHead: opened.head, operationId: operationId('file-follow') }) }
      catch (cause) {
        // Another card shows the same copy and was first. Take what it holds, unless something was typed there.
        if (cause?.code !== 'DRAFT_CONFLICT' || typeof service.readDraft !== 'function') return false
        next = await service.readDraft({ draftId: opened.id })
        if (next.head === opened.head || next.text !== next.baseText || next.bufferRevision !== next.savedRevision) return false
        id = next.fileId
      }
    }
    if (isDocument(read)) await readyForDocument()
    if (!untouched()) return false
    activeFileId = id
    originalLook = null
    noteOriginal('')
    readReceipt = { name: read.name, size: read.size, sha256: read.sha256, diskRevision: read.diskRevision, stamp: read.stamp }
    renderFileMeta(read.size, read.sha256)
    if (next) {
      draft = next
      draftsByFile.delete(fileId); draftsByFile.set(id, next)
      if (activeTreeRow) draftsByRow.set(activeTreeRow, { id: next.id, fileId: id })
      notePath(next)
      if (next.relativePath) draftsByPath.set(pathKey(next.relativePath), { id: next.id, fileId: id })
      closeReview()
      if (next.text !== opened.text) { readOnlyWhenTooLong(next.text); codeEditor.setText(next.text, { keepPlace: true }); sayWhenTooLong() }
      refreshFileActions()
      markCheckStale()
    }
    else showWithoutText(read, { follows: true })
    onState(snapshot())
    return true
  }

  async function flushFileChanges() {
    if (fileChangeTimer) { timers.clearTimeout(fileChangeTimer); fileChangeTimer = null }
    const generation = treeGeneration
    const depth = key => key ? key.split('/').length : 0
    const folders = [...pendingFolders].sort(([a], [b]) => depth(a) - depth(b))
    pendingFolders.clear()
    for (const [folder, scopes] of folders) {
      if (disposed || generation !== treeGeneration) return
      const current = () => [...scopes.keys()].some(fileChangeCurrent)
      const authorized = async () => {
        for (const [guard, scope] of scopes) if (await fileChangeAuthorized(scope.isAuthorized, guard)) return true
        return false
      }
      if (current()) await reconcileFolder(folder, generation, current, authorized)
    }
    if (disposed || generation !== treeGeneration) return
    const gitCurrent = () => folders.some(([, scopes]) => [...scopes].some(([guard, scope]) => scope.refreshGit && fileChangeCurrent(guard)))
    const gitAuthorized = async () => {
      for (const [, scopes] of folders) for (const [guard, scope] of scopes) {
        if (scope.refreshGit && await fileChangeAuthorized(scope.isAuthorized, guard)) return true
      }
      return false
    }
    if (gitCurrent()) await Promise.all([refreshGitStatus(gitCurrent, gitAuthorized), activeTab === 'changes' ? refreshChanges(gitCurrent, gitAuthorized).catch(() => null) : null])
  }

  // Move the caret to a 1-based line of the open working copy (content search
  // results, later activity/result links). Only on an explicit user action.
  const OPENED_DIFFERENT = `작업사본을 열었습니다. ${ORIGINAL_DIFFERS}`
  function revealLine(lineNumber) {
    if (!draft && docViewer?.revealLine(lineNumber)) { announce(`‘${docViewer.current().sectionLabel}’ 위치로 이동했습니다.`); return true }
    if (!draft || editorLabel.hidden || !Number.isInteger(lineNumber) || lineNumber < 1) return false
    const line = codeEditor.revealLine(lineNumber)
    const moved = `${line}행으로 이동했습니다.`
    announce(status.textContent === OPENED_DIFFERENT ? `${OPENED_DIFFERENT} ${moved}` : moved)
    return true
  }

  // asked: what fileAsked() said when the person asked for this file, handed back to onFileOpened; null: nobody did, a card is coming back by itself.
  async function openFile(fileId, restoredDraftId = null, options = {}) {
    const { asked = fileAsked() } = options
    const place = !restoredDraftId && pathKey(options.treeRow?.dataset.relativePath || options.relativePath || '')
    const noteClosed = closed => {
      if (!place || disposed || closed === closedPaths.has(place)) return
      if (closed) closedPaths.add(place); else closedPaths.delete(place)
      showLeftCopy()
    }
    try {
      const opened = await openFileNow(fileId, restoredDraftId, options)
      if (opened) { noteClosed(!draft); if (asked !== null) onFileOpened(asked) }
      return opened
    } catch (cause) { noteClosed(true); throw cause }
  }
  async function openFileNow(fileId, restoredDraftId = null, { focus = true, keepChangeDiff = false, scope = null, operationGeneration = null, treeRow = null, relativePath = null } = {}) {
    const rootId = activeRoot?.rootId || null
    if (!scopeCurrent(scope) || scope && scope.rootId !== rootId) return false
    const generation = operationGeneration ?? token()
    const selectedId = fileId
    const placeKey = pathKey(treeRow?.dataset.relativePath || relativePath || '')
    const placeDraft = () => restoredDraftId || scope ? null : (placeKey && draftsByPath.get(placeKey)) || (treeRow && draftsByRow.get(treeRow)) || null
    const current = () => openCurrent(generation, rootId, scope) &&
      (!treeRow || (tree.contains(treeRow) && itemHandles.get(treeRow) === selectedId))
    const readOrStale = promise => Promise.resolve(promise).catch(cause => { if (current()) throw cause; return null })
    if (!current()) return false
    const restored = restoredDraftId && typeof service.readDraft === 'function' ? await readOrStale(service.readDraft({ draftId: restoredDraftId })) : null
    if (!current()) return false
    if (!fileId && restored?.fileId) {
      fileId = restored.fileId
      if (leftCopies.has(restored.id)) leftCopies.set(restored.id, { ...leftCopies.get(restored.id), fileId })
    }
    let read
    let disconnected = false
    try { read = await (typeof onLongWait === 'function' ? onLongWait(service.readFile({ fileId }), treeRow) : service.readFile({ fileId })) } // flag EGDESK_LONG_WAIT_LINE: the card may watch this read
    catch (cause) {
      if (!current()) return false
      if (scope || !restored || restored.fileId !== fileId) throw cause
      read = { name: restored.name, size: null, sha256: restored.sourceHash, diskRevision: restored.sourceRevision, kind: 'text' }
      disconnected = true
    }
    if (!current()) return false
    if (scope && read.fileId !== fileId) throw new Error('확인한 파일과 읽은 파일이 일치하지 않습니다.')
    // The original is not text any more: typed text is still shown, as its own copy.
    if (restored && !scope && read.kind !== 'text' && restored.fileId === fileId && restored.text !== restored.baseText) read = { ...read, kind: 'text' }
    if (isDocument(read)) {
      await readyForDocument()
      if (!current()) return false
    }
    let nextDraft = null
    let keptEdits = false
    let sameOriginal = false
    let takenBack = false
    let changedOriginal = false
    // The copy this file already has here. What is typed into it must stay on screen.
    const ownDraftId = restoredDraftId ? null : placeDraft()?.id || draftsByFile.get(fileId)?.id || null
    let ownReachable = true
    if (ownDraftId && draft?.id === ownDraftId) {
      await readOrStale(flush())
      if (!current()) return false
    }
    const treeBinding = treeRow && !scope && !restoredDraftId && read.fileId === selectedId && read.sourceBinding
    if (read.kind === 'text') {
      const existing = treeBinding && treeDraftsBySource.get(treeBinding)
      const prior = draftsByFile.get(fileId)
      // Text typed here outlives a new handle and a change made to the file
      // outside: a link, a search or the list all lead back to that copy.
      const place = typeof service.readDraft === 'function' ? placeDraft() : null
      if (place && place.fileId !== selectedId && place.id !== prior?.id && place.id !== existing?.id) {
        const kept = await readOrStale(service.readDraft({ draftId: place.id }).catch(() => null))
        if (!current()) return false
        if (kept?.fileId === place.fileId && kept.rootId === rootId && (kept.text !== kept.baseText || draft?.id === kept.id)) {
          ownReachable = await service.readFile({ fileId: kept.fileId }).then(source => source.diskRevision === read.diskRevision, () => false)
          if (!current()) return false
          if (kept.text !== kept.baseText) {
            nextDraft = kept
            keptEdits = true
            sameOriginal = ownReachable && kept.sourceRevision === read.diskRevision
            disconnected = !ownReachable
            fileId = kept.fileId
          }
        }
      }
      // The folder was connected anew. The very same file (device, inode, bytes
      // and name) takes back the text typed before; a same-named file elsewhere
      // or one changed since never does, and only shows the way to that copy.
      if (!keptEdits && !prior && !existing && !scope && !restoredDraftId && typeof service.reconnectDraft === 'function') {
        for (const left of leftCopiesNamed(read.name)) {
          const kept = await readOrStale(service.readDraft({ draftId: left.id }).catch(() => null))
          if (!current()) return false
          if (!kept || kept.text === kept.baseText || !kept.sourceRevision || kept.sourceRevision !== read.diskRevision) continue
          const reconnected = await readOrStale(service.reconnectDraft({ draftId: kept.id, expectedHead: kept.head, fileId: selectedId, operationId: operationId('file-reconnect') }).catch(() => null))
          if (reconnected) left.fileId = selectedId
          if (!current()) return false
          if (!reconnected) continue
          nextDraft = reconnected.draft
          keptEdits = sameOriginal = takenBack = true
          break
        }
      }
      const reopen = !keptEdits && !prior && existing && existing.fileId !== selectedId && typeof service.readDraft === 'function'
      if (reopen) {
        // Revalidate both the old authority and the exact new read. Keep the
        // draft on its original file ID instead of reconnecting it implicitly.
        const authorized = await readOrStale(service.readFile({ fileId: existing.fileId }))
        if (!current()) return false
        if (authorized.fileId !== existing.fileId || authorized.sourceBinding !== treeBinding || authorized.diskRevision !== read.diskRevision) {
          throw new Error('파일 연결 또는 내용이 읽는 동안 바뀌었습니다. 현재 파일 열기를 다시 선택하세요.')
        }
        fileId = existing.fileId
      }
      if (restoredDraftId && typeof service.readDraft !== 'function') throw new Error('작업사본 재열기 기능이 연결되지 않았습니다.')
      if (!keptEdits) nextDraft = await readOrStale(restored || (restoredDraftId ? service.readDraft({ draftId: restoredDraftId })
        : reopen ? service.readDraft({ draftId: existing.id })
          : prior && typeof service.readDraft === 'function' ? service.readDraft({ draftId: prior.id })
            : prior || service.createDraft({ fileId })))
      if (!current()) return false
      // Same handle, but the file changed on disk since this copy was made.
      if (prior && !keptEdits && !restored && !disconnected && nextDraft.sourceRevision && read.diskRevision && nextDraft.sourceRevision !== read.diskRevision) {
        const typed = draft?.id === nextDraft.id && bufferText() !== draft.text
        if (typed || nextDraft.text !== nextDraft.baseText) keptEdits = true
        else {
          nextDraft = await readOrStale(service.createDraft({ fileId }))
          if (!current()) return false
        }
      }
      // Typed text brought back: say what its original is now. After a restart
      // the copy's own handle is dead though the file is still in its place.
      if (restored && restored.text !== restored.baseText) {
        let now = disconnected ? null : read
        if (disconnected && originalNow?.draftId === restored.id && originalNow.rootId === rootId && restored.sourcePath) {
          try {
            const found = await service.resolvePath({ rootId, path: restored.sourcePath })
            if (found?.kind === 'file') { now = await service.readFile({ fileId: found.id }); originalNow = { ...originalNow, fileId: found.id } }
          } catch { /* not there now: it has to be connected again */ }
          if (!current()) return false
        }
        changedOriginal = !!now?.sha256 && !!restored.sourceHash && now.sha256 !== restored.sourceHash
      }
      if (nextDraft.fileId !== fileId || (reopen && nextDraft.id !== existing.id)) throw new Error('작업사본과 파일 대상이 일치하지 않습니다.')
      if ((scope || reopen) && (nextDraft.rootId !== rootId || nextDraft.sourceHash !== read.sha256 || nextDraft.sourceRevision !== read.diskRevision)) {
        throw new Error('파일 연결 또는 내용이 읽는 동안 바뀌었습니다. 현재 파일 열기를 다시 선택하세요.')
      }
    }

    // A remains the active visual/editing target while B is prepared. Preserve
    // edits arriving during either read or draft creation, including additional
    // typing while that preservation write is in flight, before adopting B.
    while (draft) {
      if (composing) { announce('입력을 마친 후 파일을 다시 여세요.'); return }
      await readOrStale(flush())
      if (!current()) return false
      if (composing) { announce('입력을 마친 후 파일을 다시 여세요.'); return }
      if (!draft || bufferText() === draft.text) break
    }
    if (!current()) return false
    // Reopening the same draft must use the freshly preserved revision, not the
    // candidate read before the user's intervening input.
    if (nextDraft && draft?.id === nextDraft.id) nextDraft = draft
    else if (nextDraft && draft && draft.id === ownDraftId && draft.text !== draft.baseText) {
      // Typed while the fresh copy was being made: stay on the copy that has it.
      if (scope) throw new Error('파일 연결 또는 내용이 읽는 동안 바뀌었습니다. 현재 파일 열기를 다시 선택하세요.')
      nextDraft = draft
      keptEdits = true
      disconnected = !ownReachable
      fileId = draft.fileId
    }
    if (timer) { timers.clearTimeout(timer); timer = null }
    if (draft?.id !== nextDraft?.id) unackedEditOps.clear()

    // No asynchronous work occurs between changing the identity/title and its
    // visible buffer. A failed load or preservation write leaves A intact.
    activeFileId = fileId
    activeTreeRow = treeRow
    activePlace = treeRow?.dataset.relativePath || relativePath || read.relativePath || ''
    openPlace = placeKey || (nextDraft?.rootId === rootId ? pathKey(nextDraft.relativePath || nextDraft.sourcePath || '') : '')
    syncActiveTreeItem()
    sourceDisconnected = disconnected
    pendingReconnect = false
    originalLook = null
    readReceipt = { name: read.name, size: read.size, sha256: read.sha256, diskRevision: read.diskRevision, stamp: read.stamp || null }
    setTitle(read.name)
    renderFileMeta(read.size, read.sha256)
    closeReview()
    hideDiskCheckConfirmation()
    checkPanel.hidden = true
    if (!keepChangeDiff) changeDiffPanel.hidden = true
    delete workspace.dataset.changeDiffActive
    try { workspace.scrollTop = 0 } catch {}
    if (read.kind === 'text') {
      draft = nextDraft
      notePath(draft)
      draftsByFile.set(fileId, draft)
      if (takenBack) leftCopies.delete(draft.id)
      if (treeRow) draftsByRow.set(treeRow, { id: draft.id, fileId })
      // A restored copy is opened by its handle alone; the copy says its path.
      const copyKey = placeKey || (!scope && draft.rootId === rootId && draft.relativePath ? pathKey(draft.relativePath) : '')
      if (copyKey) draftsByPath.set(copyKey, { id: draft.id, fileId })
      if (treeBinding && draft.rootId === rootId && draft.sourceHash === read.sha256 && draft.sourceRevision === read.diskRevision) {
        const previous = treeDraftsBySource.get(treeBinding)
        if (!treeDraftsBySource.has(treeBinding)) treeDraftsBySource.set(treeBinding, { id: draft.id, fileId })
        else if (previous && (previous.id !== draft.id || previous.fileId !== fileId)) treeDraftsBySource.set(treeBinding, null)
      }
      codeEditor.setLanguage(read.name)
      readOnlyWhenTooLong(draft.text) // before the cursor goes in
      codeEditor.setText(draft.text)
      setEditable(true)
      docViewer?.clear()
      picture.say('')
      if (focus) codeEditor.focus()
      const different = keptEdits && !sameOriginal || changedOriginal
      originalNote = different ? ORIGINAL_DIFFERS : ''
      if (takenBack) announce('원본을 다시 연결했습니다. 작업사본은 유지됩니다.')
      else announce(different ? OPENED_DIFFERENT : disconnected ? '작업사본을 열었습니다. 원본을 다시 연결해 주세요.' : '작업사본을 열었습니다. 원본은 유지됩니다.', { heardOnly: !different && !disconnected })
      sayWhenTooLong()
    } else {
      draft = null
      originalNote = ''
      setEditable(false)
      showWithoutText(read)
      viewer.tabIndex = 0
      if (focus) viewer.focus()
      if (docViewer && read.kind === 'document-error') announce(docParts.fileDocumentErrorText(read.documentError), { heardOnly: true })
      else announce(docViewer && read.kind === 'document' ? '읽기 전용 문서가 열렸습니다.' : '읽기 전용 파일 정보가 열렸습니다.')
    }
    showLeftCopy()
    return true
  }

  async function beginReconnect() {
    if (!draft || !chooseRoot || typeof service.reconnectDraft !== 'function') return
    const selected = await chooseRoot()
    if (!selected) return
    await openRoot(selected, { preserveDraft: true })
    pendingReconnect = true
    refreshFold()
    announce('다시 연결할 파일을 선택해 주세요.')
  }

  const sameBase = (a, b) => !!a && (b.baseText == null ? a.baseText == null : a.baseText === b.baseText) && (b.sourceHash == null ? a.sourceHash == null : a.sourceHash === b.sourceHash)
  const sameText = (a, b) => typeof a?.text === 'string' && a.text === b.text && sameBase(a, b)
  const untouchedDraft = copy => typeof copy?.baseText === 'string' && copy.text === copy.baseText && copy.bufferRevision === copy.savedRevision

  async function reconnectSource(fileId) {
    if (!draft || typeof service.reconnectDraft !== 'function') return
    const generation = operation
    await flush()
    if (!present(generation) || !draft) return
    const target = draft
    const targetDraftId = target.id
    const previousFileId = activeFileId
    const reconnect = copy => service.reconnectDraft({ draftId: copy.id, expectedHead: copy.head, fileId, operationId: operationId('file-reconnect') })
    let reconnected
    let currentTarget = target
    for (let attempt = 0; attempt < 3; attempt++) {
      try { reconnected = await reconnect(currentTarget); break }
      catch (cause) {
        if (attempt === 2 || cause?.code !== 'DRAFT_CONFLICT' || typeof service.readDraft !== 'function') throw cause
        const latest = await service.readDraft({ draftId: targetDraftId })
        if (!present(generation) || draft?.id !== targetDraftId) return
        if (!sameText(latest, target)) throw cause
        currentTarget = latest
      }
    }
    if (!present(generation) || draft?.id !== targetDraftId) return
    if (draftsByFile.get(previousFileId)?.id === targetDraftId) draftsByFile.delete(previousFileId)
    draftsByFile.set(fileId, reconnected.draft)
    draft = reconnected.draft; activeFileId = fileId; activeTreeRow = null; readReceipt = reconnected.source
    // Its new file's row leads to it from now on.
    notePath(draft)
    if (draft.relativePath) draftsByPath.set(pathKey(draft.relativePath), { id: draft.id, fileId })
    leftCopies.delete(draft.id); projectCopies.delete(draft.id)
    if (originalNow?.draftId === draft.id) originalNow = null
    openPlace = draft.rootId === activeRoot?.rootId ? pathKey(draft.relativePath || draft.sourcePath || '') : ''
    syncActiveTreeItem()
    sourceDisconnected = false; pendingReconnect = false; originalNote = ''; originalLook = null
    setTitle(reconnected.source.name)
    renderFileMeta(reconnected.source.size, reconnected.source.sha256)
    setEditable(true)
    showLeftCopy()
    announce('원본을 다시 연결했습니다. 작업사본은 유지됩니다.')
  }

  // Keep activeFileId, path/row indexes, leftCopies and connection state aligned
  // with the server's authoritative draft record after an update, fork, or save.
  function adoptDraft(updated, previous) {
    const previousFileId = activeFileId
    const nextFileId = updated.fileId || previousFileId
    const forked = updated.id !== previous.id
    const fileChanged = !!previousFileId && previousFileId !== nextFileId
    draft = updated
    if (fileChanged) {
      if (draftsByFile.get(previousFileId)?.id === previous.id) draftsByFile.delete(previousFileId)
      activeFileId = nextFileId
    }
    draftsByFile.set(activeFileId, updated)
    notePath(updated)
    const inActiveRoot = !!activeRoot && updated.rootId === activeRoot.rootId
    const sameRootOrUnscoped = !activeRoot || updated.rootId == null || updated.rootId === activeRoot.rootId
    const nowConnected = inActiveRoot && updated.sourceConnection === 'authorized-handle'
    if (forked) {
      leftCopies.delete(previous.id)
      if (projectCopies.delete(previous.id) && !nowConnected) projectCopies.add(updated.id)
      if (originalNow?.draftId === previous.id) originalNow = nowConnected ? null : { ...originalNow, draftId: updated.id }
    }
    if (sourceDisconnected && nowConnected) {
      sourceDisconnected = false
      pendingReconnect = false
      leftCopies.delete(updated.id)
      projectCopies.delete(updated.id)
      originalLook = null
      originalNow = null
      if (readReceipt) readReceipt = { ...readReceipt, ...(updated.sourceRevision ? { diskRevision: updated.sourceRevision } : {}), ...(updated.sourceHash ? { sha256: updated.sourceHash } : {}) }
      if (!readReceipt?.sha256 || !updated.sourceHash || readReceipt.sha256 === updated.sourceHash) originalNote = ''
      setEditable(true)
    }
    const updatedPlace = inActiveRoot ? pathKey(updated.relativePath || updated.sourcePath || '') : ''
    if (updatedPlace && (!openPlace || forked || fileChanged)) openPlace = updatedPlace
    if (forked || fileChanged) {
      if (sameRootOrUnscoped) {
        if (activeTreeRow) draftsByRow.set(activeTreeRow, { id: updated.id, fileId: activeFileId })
        if (openPlace) draftsByPath.set(openPlace, { id: updated.id, fileId: activeFileId })
      } else if (forked) {
        if (activeTreeRow && draftsByRow.get(activeTreeRow)?.id === previous.id) draftsByRow.delete(activeTreeRow)
        if (openPlace && draftsByPath.get(openPlace)?.id === previous.id) draftsByPath.delete(openPlace)
      }
      syncActiveTreeItem()
      showLeftCopy()
    }
  }

  // Written while a syllable is still open as well: the last one of Korean always is, and the next begins in the same moment. Waiting for it to close
  // left whole sentences only on the card, and quitting the Desk lost them.
  async function flush() {
    if (!draft) return
    if (savePromise) await savePromise
    if (!draft || disposed) return
    if (flushPromise) { await flushPromise; if (draft && bufferText() !== draft.text) return flush(); return }
    if (bufferText() === draft.text) return
    const text = bufferText()
    const currentDraft = draft
    const revision = localRevision
    const sendEdit = (copy, extra = {}) => {
      const opId = operationId('file-edit')
      return service.updateDraft({ draftId: copy.id, expectedHead: copy.head, text, operationId: opId, ...extra })
        .catch(cause => {
          if (isTransientNetworkError(cause) && copy.id === currentDraft.id && unackedEditOps.size < 32) unackedEditOps.add(opId)
          throw cause
        })
    }
    flushPromise = sendEdit(currentDraft)
      .catch(async cause => {
        if (cause?.code !== 'DRAFT_CONFLICT' || typeof service.readDraft !== 'function') throw cause
        const openedAs = { baseText: currentDraft.baseText, sourceHash: currentDraft.sourceHash, sourceRevision: currentDraft.sourceRevision, fileId: currentDraft.fileId }
        const latest = await service.readDraft({ draftId: currentDraft.id })
        // Our own write already reached the server before a dropped answer, or both sides wrote the exact same text.
        if (latest?.text === text && sameBase(latest, currentDraft)) return latest
        // Our earlier dropped write landed and typing continued, or a non-text update (reconnect/save) moved head without editing text.
        if ((typeof latest?.lastOperationId === 'string' && unackedEditOps.has(latest.lastOperationId) && sameBase(latest, currentDraft))
          || (sameText(latest, currentDraft) && latest.bufferRevision === currentDraft.bufferRevision)) {
          return sendEdit(latest)
        }
        // The first key can meet the copy just as it takes a changed file (here or in another card): put it back under this text.
        if (untouchedDraft(currentDraft) && untouchedDraft(latest)) return sendEdit(latest, latest.baseText === currentDraft.baseText ? {} : { openedAs })
        // A duplicated Board shows the same copy in a second card, and that one was typed in first. Both texts stay: this one goes on in a copy of its own.
        const own = await service.createDraft({ copyOf: currentDraft.id }).catch(() => { throw cause })
        return sendEdit(own, own.baseText === currentDraft.baseText ? {} : { openedAs })
      })
    let into = currentDraft.id
    try {
      const updated = await flushPromise
      unackedEditOps.clear()
      if (notWritten && error.textContent === notWritten) clearError()
      notWritten = ''
      if (draft?.id === currentDraft.id) {
        into = updated.id
        adoptDraft(updated, currentDraft)
        if (!disposed) sayEdited(revision === localRevision && bufferText() === text ? '작업사본에 변경을 기록했습니다. 저장은 별도입니다.' : '입력 중인 새 변경이 남아 있습니다.', { heardOnly: true })
      }
    } finally { flushPromise = null }
    if (!disposed && draft?.id === into && bufferText() !== draft.text) return flush()
  }

  const onEditorCompositionStart = () => { composing = true }
  const onEditorCompositionEnd = () => { composing = false; compositionEndedAt = Date.now(); scheduleFlush() }
  const onEditorInput = () => {
    localRevision++
    markCheckStale()
    // The card header already shows that the working copy is unsaved.
    sayEdited('저장되지 않은 변경이 있습니다.', { heardOnly: true })
    scheduleFlush()
  }
  for (const [type, listener] of [['compositionstart', onEditorCompositionStart], ['compositionend', onEditorCompositionEnd], ['input', onEditorInput]]) {
    editor.addEventListener(type, listener)
    codeEditor.on(type, listener)
  }
  codeEditor.on('toolarge', () => act(async () => {
    if (timer) { timers.clearTimeout(timer); timer = null }
    await flush()
    throw Object.assign(new Error('Draft text must be at most 8 MiB'), { code: 'FILE_TOO_LARGE' })
  }))
  // A write that did not get through is tried again by itself, a little later each time and never further apart than a minute: a busy Mac holds one up
  // while the server is there all along, and there may be no further key before the Desk is closed. What waiting does not mend is only said.
  const mendsWithTime = cause => !Object.hasOwn(FILE_ERROR_MESSAGES, cause?.code || '')
  function sayNotWritten(cause, again = 0) {
    if (!again || error.hidden || !mendsWithTime(cause)) { showError(cause); notWritten = error.textContent }
    if (!timer && !disposed && mendsWithTime(cause)) scheduleFlush(again + 1)
  }
  function scheduleFlush(again = 0) {
    if (timer) timers.clearTimeout(timer)
    else waitingSince = Date.now()
    timer = timers.setTimeout(async () => {
      timer = null
      if (!draft || bufferText() === draft.text) return
      if (!again) clearError()
      try { await flush() } catch (cause) { sayNotWritten(cause, again) }
    }, again ? Math.min(3000 * 2 ** (again - 1), 60000) : Math.max(0, Math.min(250, waitingSince + 1000 - Date.now())))
  }

  // The displayed left side is either a fresh disk read or the stored baseline.
  // A baseline comparison never says anything about the unread disk contents.
  async function review() {
    if (!draft) return
    const generation = operation
    await flush()
    if (!present(generation) || !draft) return
    const targetDraftId = draft.id
    const current = () => present(generation) && draft?.id === targetDraftId
    let live = null
    let unavailable = '현재 원본을 읽을 수 없습니다.'
    const movedTo = originalNow?.draftId === targetDraftId ? originalNow.fileId : null
    if (!sourceDisconnected || movedTo) {
      try {
        const read = await service.readFile({ fileId: movedTo || activeFileId })
        if (read?.kind === 'text' && typeof read.text === 'string') live = read
        else unavailable = '현재 원본을 텍스트로 비교할 수 없습니다.'
      } catch (cause) {
        if (!current()) return
        if (cause?.code === 'FILE_TOO_LARGE') unavailable = '현재 원본이 너무 커서 읽을 수 없습니다.'
        if (['RESOURCE_CHANGED', 'RESOURCE_UNAVAILABLE', 'EACCES', 'EPERM', 'UNKNOWN_RESOURCE', 'UNKNOWN_ROOT', 'ROOT_CHANGED', 'ROOT_UNAVAILABLE', 'SYMLINK', 'ROOT_ESCAPE', 'WRONG_KIND'].includes(cause?.code)) {
          sourceDisconnected = true
          setEditable(true)
        }
      }
    }
    if (!current()) return
    const diffView = (live || typeof draft.baseText === 'string') ? await part('diffView') : null
    if (!current()) return
    const label = live ? '현재 디스크 원본' : '보관된 기준본'
    const comparison = `${label} ↔ 작업사본`
    const liveChanged = !!live?.sha256 && !!draft.sourceHash && live.sha256 !== draft.sourceHash
    const note = live ? (liveChanged ? '원본이 열 때와 다릅니다. ' : '') + '방금 읽은 디스크 내용과 비교합니다. 원본에는 쓰지 않습니다.'
      : `${unavailable} 작업사본에 보관된 기준본과 비교하며, 디스크 변경 여부는 이 비교로 알 수 없습니다.`
    const before = live ? live.text : draft.baseText
    let changes = []
    const renderHunks = hunks => hunkSections(hunks, { before: label, after: '현재 작업사본', heading: hunk => `${label} ${formatHunkLineSpan(hunk.baseStartLine, hunk.baseLines)} ↔ 작업사본 ${formatHunkLineSpan(hunk.currentStartLine, hunk.currentLines)}` })
    if (typeof before !== 'string' || before !== draft.text) {
      if (diffView) {
        const file = diffView.fileDiffFromTexts({ path: draft.name || readReceipt?.name || '', oldText: before, newText: draft.text, change: 'update' })
        changes = [diffView.renderDiffView({ document, files: [file], openFiles: 1 })]
      } else if (live && live.text !== draft.baseText) {
        changes = renderHunks([{ baseStartLine: 1, baseLines: live.text.split('\n'), currentStartLine: 1, currentLines: draft.text.split('\n') }])
      } else {
        const diff = await service.diffDraft({ draftId: targetDraftId })
        if (!current()) return
        changes = renderHunks(diff.hunks)
      }
    }
    const reviewHeader = el('div', 'egdesk-file-review-header')
    layout(reviewHeader, 'display: flex; align-items: center; justify-content: space-between; gap: 8px;')
    const reviewCloseButton = button('닫기', 'egdesk-file-review-close', () => closeReview({ restoreFocus: true }))
    reviewCloseButton.setAttribute('aria-label', '닫기')
    layout(reviewCloseButton, 'flex: 0 0 auto; white-space: nowrap;')
    reviewHeader.append(el('h3', 'egdesk-file-review-heading', `원본과 비교 · ${comparison}`), reviewCloseButton)
    reviewPanel.replaceChildren(reviewHeader, el('p', 'egdesk-file-review-note', note),
      ...(changes.length ? changes : [el('p', 'egdesk-file-no-changes', `${label}과 작업사본 사이에 내용 차이가 없습니다.`)]))
    reviewPanel.hidden = false
    reviewButton.setAttribute('aria-pressed', 'true')
    try { reviewPanel.scrollIntoView?.({ block: 'nearest' }) } catch {}
    announce('원본과 비교', { heardOnly: true })
  }

  function canSaveAs() { return typeof chooseSaveAs === 'function' && draft?.saveAsAvailable === true }
  function sourceSaveGuidance() {
    return `원본 파일은 여기서 바뀌지 않습니다. 고친 글은 ${canSaveAs() ? "'작업사본 저장'이나 '다른 이름으로 새 파일 저장'으로 남겨 주세요." : "'작업사본 저장'으로 남겨 주세요. 지금은 새 파일로 저장할 수 없습니다."}`
  }
  // Compatibility for existing callers. Even explicit comparison/force
  // arguments cannot authorize a write; there is no qualified backend.
  async function saveOriginal() {
    if (draft) announce(sourceSaveGuidance())
    return null
  }

  async function save() {
    if (!dirty()) return
    const generation = operation
    await flush()
    if (!present(generation) || !draft) return
    const target = draft
    const commit = copy => service.saveDraft({ draftId: copy.id, expectedHead: copy.head, bufferRevision: copy.bufferRevision, operationId: operationId('file-save') })
    savePromise = commit(target).catch(async cause => {
      if ((cause?.code !== 'DRAFT_CONFLICT' && cause?.code !== 'BUFFER_CONFLICT') || typeof service.readDraft !== 'function') throw cause
      const latest = await service.readDraft({ draftId: target.id })
      if (!sameText(latest, target)) throw cause
      if (latest.bufferRevision === latest.savedRevision) return { draft: latest }
      return commit(latest)
    })
    try {
      const result = await savePromise
      if (draft?.id === target.id && result?.draft) adoptDraft(result.draft, target)
      if (present(generation) && draft?.id === target.id) sayEdited(bufferText() === target.text ? '작업사본 저장됨 · 원본 유지' : '작업사본 저장됨 · 새 변경 있음')
    } finally { savePromise = null }
  }

  async function saveAs() {
    if (!draft || !canSaveAs()) return
    if (composing) { announce('입력을 마친 후 저장하세요.'); return }
    const generation = operation
    await flush()
    if (!present(generation) || !draft) return
    const targetDraftId = draft.id
    const target = await chooseSaveAs({ defaultName: suggestEGDeskCopyName(readReceipt?.name), createOnly: true })
    if (!present(generation) || draft?.id !== targetDraftId) return
    if (!target) { announce('다른 이름 저장을 취소했습니다.'); return }
    const asked = fileAsked()
    await flush()
    if (!present(generation) || !draft) return
    if (composing || bufferText() !== draft.text) { announce('입력을 마친 후 다시 저장하세요.'); return }
    const sentDraft = draft
    const sentText = sentDraft.text
    const exportCopy = copy => service.saveAs({ draftId: copy.id, expectedHead: copy.head, directoryId: target.directoryId, fileName: target.fileName, operationId: operationId('file-save-as') })
    let result
    try { result = await exportCopy(sentDraft) }
    catch (cause) {
      if (cause?.code !== 'DRAFT_CONFLICT' || typeof service.readDraft !== 'function') throw cause
      const latest = await service.readDraft({ draftId: sentDraft.id })
      if (!present(generation) || draft?.id !== sentDraft.id) return
      if (!sameText(latest, sentDraft)) throw cause
      result = await exportCopy(latest)
    }
    if (!present(generation) || draft?.id !== sentDraft.id) return
    const latestText = bufferText()
    const opened = await openFile(result.resourceId, null, { asked })
    if (!opened || disposed || activeFileId !== result.resourceId) return
    if (latestText !== sentText) { codeEditor.setText(latestText, { keepHistory: true }); localRevision++; await flush() }
    if (disposed || activeFileId !== result.resourceId) return
    const newWay = result.encodingChanged ? `. '${result.encodingChanged.missing}' 글자는 원래 파일의 옛 한글 방식에 없어 UTF-8로 저장했습니다.` : ''
    announce(`새 파일 ${result.targetName} 저장됨${latestText !== sentText ? ' · 새 변경 있음' : ''}${newWay}`)
  }

  // D-X6: a project command the user typed, run by the shell in the terminal.
  // Several commands → the user picks one (the exact command is shown). The
  // command runs on the files on disk, so working-copy text that was not
  // saved to the original is reported first instead of tested silently.
  function showScriptSettings() {
    if (!activeProject || typeof service.setProjectScripts !== 'function') return
    const projectId = activeProject.projectId, rootId = activeRoot?.rootId
    const fields = el('fieldset', 'egdesk-file-script-fields')
    fields.setAttribute('aria-label', '저장할 검사 명령')
    layout(fields, 'display: flex; flex-direction: column; gap: 12px; flex: 1 1 auto; min-width: 0; min-height: 0; max-height: 20rem; overflow: auto; margin: 0; padding: 2px; border: 0;')
    const rows = []
    const add = value => {
      if (rows.length >= 12) return
      const row = el('div', 'egdesk-file-script-row')
      layout(row, 'display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 6px; flex: 0 0 auto; min-width: 0;')
      const nameLabel = el('label', 'egdesk-file-script-name-label', '이름')
      layout(nameLabel, 'display: flex; flex-direction: column; gap: 4px; min-width: 0; grid-column: 1; grid-row: 1;')
      const name = el('input', 'egdesk-file-script-name')
      name.type = 'text'; name.maxLength = 60; name.value = value?.name || ''
      name.setAttribute('aria-label', '검사 명령 이름')
      name.setAttribute('data-testid', 'file-script-name')
      const commandLabel = el('label', 'egdesk-file-script-command-label', '명령')
      layout(commandLabel, 'display: flex; flex-direction: column; gap: 4px; min-width: 0; grid-column: 1 / -1; grid-row: 2;')
      const command = el('input', 'egdesk-file-script-command')
      command.type = 'text'; command.maxLength = 1000; command.value = value?.command || ''
      command.setAttribute('aria-label', '실행할 정확한 명령')
      command.setAttribute('data-testid', 'file-script-command')
      for (const input of [name, command]) {
        layout(input, `width: 100%; min-width: 0; box-sizing: border-box; font: ${input === command ? '13px/1.55 ui-monospace, monospace' : 'inherit'}; color: inherit; background: var(--egd-surface-elevated); border: 1px solid var(--egd-outline); border-radius: 6px; padding: 4px 7px;`)
      }
      command.setAttribute('spellcheck', 'false')
      const entry = { row, name, command, id: value?.id || `script-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, kind: value?.kind }
      const remove = button('삭제', 'egdesk-file-script-remove', () => {
        const at = rows.indexOf(entry)
        if (at < 0) return
        rows.splice(at, 1)
        row.remove()
        addButton.disabled = false
      })
      layout(remove, 'grid-column: 2; grid-row: 1; white-space: nowrap;')
      nameLabel.append(name); commandLabel.append(command)
      row.append(nameLabel, commandLabel, remove); fields.append(row); rows.push(entry)
      addButton.disabled = rows.length >= 12
    }
    const addButton = button('명령 추가', 'egdesk-file-script-add', () => add())
    const saveButton = button('명령 저장', 'egdesk-file-script-save', () => act(async () => {
      if (fields.disabled || disposed || activeProject?.projectId !== projectId || activeRoot?.rootId !== rootId) return
      const scripts = rows.map(({ id, name, command, kind }) => {
        const typedName = name.value.trim(), typedCommand = command.value.trim()
        if (!typedName || typedName.length > 60 || !typedCommand || typedCommand.length > 1000 || /[\u0000-\u001f\u007f\u2028\u2029]/.test(typedName + typedCommand)) {
          throw new Error('이름(60자 이내)과 실행할 명령(1000자 이내)을 한 줄씩 입력하세요.')
        }
        return { id, name: typedName, command: typedCommand, ...(kind ? { kind } : {}) }
      })
      fields.disabled = true; saveButton.disabled = true; addButton.disabled = true
      try {
        const result = await service.setProjectScripts({ projectId, scripts })
        if (result?.projectId !== projectId || !Array.isArray(result.scripts)) throw new Error('검사 명령 저장 결과를 확인하지 못했습니다.')
        if (disposed || activeProject?.projectId !== projectId || activeRoot?.rootId !== rootId) return
        setProjectScripts(result.scripts)
        scriptPanel.hidden = true
        announce('검사 명령을 저장했습니다. 실행하려면 검사를 누르세요.')
      } finally { fields.disabled = false; saveButton.disabled = false; addButton.disabled = rows.length >= 12 }
    }))
    saveButton.setAttribute('data-testid', 'file-script-save')
    const heading = el('h3', '', '검사 명령 설정')
    layout(heading, 'flex: 0 0 auto; margin: 4px 0 0; font: inherit; font-weight: bold;')
    const hint = el('p', '', '직접 입력한 명령만 저장합니다. 저장하거나 프로젝트를 여는 것만으로 실행하지 않습니다.')
    layout(hint, 'flex: 0 0 auto; margin: 0;')
    const editorActions = el('div', 'egdesk-file-script-actions')
    layout(editorActions, 'display: flex; flex-wrap: wrap; gap: 5px; flex: 0 0 auto; padding: 2px 0;')
    const closeButton = button('닫기', 'egdesk-file-script-cancel', () => { scriptPanel.hidden = true })
    for (const control of [addButton, saveButton, closeButton]) layout(control, 'white-space: nowrap; flex-shrink: 0;')
    editorActions.append(addButton, saveButton, closeButton)
    scriptPanel.replaceChildren(heading, hint, fields, editorActions)
    const scripts = activeProject.scripts || []
    for (const script of scripts) add(script)
    if (!scripts.length) add()
    scriptPanel.hidden = false
  }

  async function check(chosen = null) {
    if (typeof runCheck !== 'function' || checking) return
    const scripts = activeProject?.scripts || []
    if (!scripts.length) {
      if (activeProject || projectChecksOnly) { announce(activeProject ? '검사 명령 설정에서 실행할 명령을 먼저 저장하세요.' : '검사할 보드 프로젝트를 먼저 연결하세요.'); return }
      return legacyCheck()
    }
    const script = chosen || (scripts.length === 1 ? scripts[0] : null)
    if (!script) { showScriptChooser(scripts); return }
    const scriptIsCurrent = () => activeProject?.scripts.some(saved => saved.id === script.id && saved.name === script.name && saved.command === script.command)
    if (!scriptIsCurrent()) {
      announce('검사 명령이 바뀌었습니다. 저장된 명령을 다시 선택하세요.'); return
    }
    const projectId = activeProject.projectId, rootId = activeRoot?.rootId
    const generation = operation, rootGeneration = treeGeneration
    const current = () => present(generation) && rootGeneration === treeGeneration && activeRoot?.rootId === rootId && activeProject?.projectId === projectId && scriptIsCurrent() && !checking
    const finishTyping = () => {
      if (!composing) return true
      announce('입력을 마친 후 검사하세요.')
      return false
    }
    if (!finishTyping()) return
    if (draft) await flush()
    if (!current() || !finishTyping()) return
    if (draft && (dirty() || bufferText() !== draft.baseText)) {
      const warning = '검사는 디스크 파일만 사용합니다. 작업사본의 내용은 검사에 포함되지 않으며 그대로 유지됩니다.'
      const cancel = button('취소', 'egdesk-file-check-cancel', () => {
        if (checkPanel.hidden || !checkPanel.contains(cancel)) return
        hideDiskCheckConfirmation()
        projectCheckButton.focus()
        announce('검사를 취소했습니다.')
      })
      const confirm = button('디스크 버전으로 검사 실행', 'egdesk-file-check-confirm-disk', () => act(async () => {
        const confirmationCurrent = () => current() && !checkPanel.hidden && checkPanel.contains(confirm)
        if (!confirmationCurrent() || !finishTyping()) return
        confirm.disabled = true
        try {
          await flush()
          if (confirmationCurrent() && finishTyping()) await runProjectCheck(script, projectId, rootId)
        } finally { confirm.disabled = false }
      }))
      const confirmation = el('div', 'egdesk-file-check-confirmation')
      confirmation.setAttribute('role', 'group')
      confirmation.setAttribute('aria-label', warning)
      confirmation.append(el('p', 'egdesk-file-check-confirm-note', warning), el('p', 'egdesk-file-check-command-name', script.name),
        el('code', 'egdesk-file-check-command', script.command), cancel, confirm)
      checkReceipt = null
      checkPanel.replaceChildren(el('h3', 'egdesk-file-check-heading', '디스크 버전으로 검사할까요?'), confirmation)
      showCheckPanel()
      cancel.focus()
      announce(warning)
      return
    }
    await runProjectCheck(script, projectId, rootId)
  }

  async function runProjectCheck(script, projectId, rootId) {
    const receipt = { projectId, rootId, projectTitle: activeProject.title || activeRoot?.name || projectId,
      cwd: activeRoot?.displayPath || null, revision: projectRevision, stale: false }
    checkReceipt = receipt
    checking = true; refreshProjectCheck()
    checkPanel.replaceChildren(el('h3', 'egdesk-file-check-heading', `검사 중 · ${script.name}`))
    showCheckPanel()
    checkPanel.setAttribute('aria-busy', 'true')
    announce(`검사를 시작했습니다 · ${script.name}`)
    let result
    try { result = await runCheck({ projectId, rootId, script: { ...script } }) }
    catch (cause) {
      const notStarted = ['TERMINAL_RUN_REQUEST', 'TERMINAL_RUN_BUSY', 'TERMINAL_INPUT_INACTIVE', 'TERMINAL_INPUT_STALE', 'TERMINAL_PROJECT_CHANGED', 'TERMINAL_RUN_SHELL', 'TERMINAL_NOT_READY'].includes(cause?.code)
      result = { command: script.command, status: notStarted ? 'not-started' : 'unknown', exitCode: null, output: extractErrorText(cause, FILE_ERROR_TEXT_OPTIONS) || '검사 실행을 확인하지 못했습니다.' }
    }
    finally { checking = false; refreshProjectCheck(); checkPanel.setAttribute('aria-busy', 'false') }
    if (disposed) return
    receipt.stale ||= receipt.revision !== projectRevision || activeProject?.projectId !== projectId || activeRoot?.rootId !== rootId
    await renderCheckResult(result, script, receipt)
  }

  function showScriptChooser(scripts) {
    checkPanel.replaceChildren(el('h3', 'egdesk-file-check-heading', '어떤 검사를 실행할까요?'))
    const list = el('div', 'egdesk-file-check-scripts')
    list.setAttribute('role', 'group')
    list.setAttribute('aria-label', '프로젝트 명령')
    for (const script of scripts) {
      const choice = button(script.name, 'egdesk-file-check-script', () => act(() => check(script)))
      choice.title = script.command
      choice.setAttribute('aria-label', `${script.name}: ${script.command}`)
      choice.append(el('code', 'egdesk-file-check-command', script.command))
      list.append(choice)
    }
    checkPanel.append(list)
    showCheckPanel()
    announce('실행할 명령을 고르세요.')
  }

  async function renderCheckResult(result, script, receipt) {
    const runResult = result && (Object.hasOwn(result, 'output') || Object.hasOwn(result, 'exitCode')) ? await part('runResult') : null
    if (disposed || checkReceipt !== receipt) return
    // Keep the original run's identity, not the currently selected project.
    // Native details makes the full path available by keyboard/click without
    // putting several path lines ahead of the actual outcome on a narrow Card.
    const context = el('details', 'egdesk-file-check-context')
    context.setAttribute('data-testid', 'file-check-location-details')
    const locationToggle = el('summary', 'egdesk-file-check-context-summary')
    locationToggle.setAttribute('data-testid', 'file-check-location-toggle')
    layout(locationToggle, 'white-space: nowrap; cursor: pointer;')
    const locationLabel = el('span', 'egdesk-file-check-context-label', `실행 위치 · ${receipt.projectTitle}`)
    layout(locationLabel, 'display: inline-block; max-width: calc(100% - 1.5em); vertical-align: bottom; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;')
    locationToggle.append(locationLabel)
    const projectLabel = el('p', 'egdesk-file-check-project-name', `프로젝트 · ${receipt.projectTitle}`)
    const fullPath = el('p', 'egdesk-file-check-cwd', `실행 폴더 · ${receipt.cwd || '확인되지 않음'}`)
    fullPath.setAttribute('data-testid', 'file-check-cwd')
    context.append(locationToggle, projectLabel, fullPath)
    context.append(el('p', 'egdesk-file-check-source', '검사 대상 · 실행 위치의 디스크 파일 (작업사본 제외)'))
    if (runResult) {
      const summary = runResult.summarizeRunResult({ command: result.command || script.command, exitCode: result.exitCode, status: result.status, durationMs: result.durationMs, output: result.output ?? '', cwd: receipt.cwd, projectRoot: receipt.cwd })
      const card = runResult.renderRunResultCard({ document, result: summary, onOpenLocation: location => act(() => {
        if (activeRoot?.rootId !== receipt.rootId || activeProject?.projectId !== receipt.projectId) { announce('이 결과를 실행한 프로젝트를 먼저 열어 주세요.'); return }
        return openAt(location)
      }) })
      const meta = card.querySelector('.egdesk-run-result-meta')
      const contents = [...card.children]
      const metaIndex = contents.indexOf(meta)
      contents.splice(metaIndex < 0 ? contents.length : metaIndex, 0, context)
      card.replaceChildren(...contents)
      // A run that never started, or whose reply never arrived, is not a
      // finished result with a quiet output: File says so above the shared
      // card, whose own headline only describes what the output contains.
      const unconfirmed = result.status === 'not-started' ? '검사를 시작하지 못했습니다.'
        : result.status === 'unknown' ? '검사가 끝까지 실행됐는지 확인하지 못했습니다.' : ''
      const note = unconfirmed ? el('p', 'egdesk-file-check-unconfirmed', unconfirmed) : null
      if (note) { note.setAttribute('role', 'status'); note.setAttribute('data-testid', 'file-check-unconfirmed') }
      checkPanel.replaceChildren(el('h3', 'egdesk-file-check-heading', `검사 결과 · ${script.name}`), ...(note ? [note] : []), card)
      layoutCheckResult()
      showCheckPanel()
      refreshCheckStale()
      announce(unconfirmed ? `검사 결과 · ${unconfirmed}` : `검사 결과 · ${summary.headline}`)
      return
    }
    const safeSummary = typeof result?.summary === 'string' ? extractErrorText(result.summary) : ''
    checkPanel.replaceChildren(el('h3', 'egdesk-file-check-heading', `검사 결과 · ${script.name}`), el('pre', 'egdesk-file-check-body', safeSummary || '검사 결과를 확인할 수 없습니다.'), context)
    layoutCheckResult()
    showCheckPanel()
    refreshCheckStale()
    announce(`검사 결과 · ${script.name}`)
  }

  function layoutCheckResult() {
    // Shared RunResult classes are styled once by the surface stylesheet.
    // Only File's own context/fallback and native keyboard scrolling live here.
    for (const selector of ['.egdesk-file-check-context', '.egdesk-file-check-unconfirmed']) {
      for (const node of checkPanel.querySelectorAll(selector)) {
        layout(node, 'min-width: 0; max-width: 100%; margin: 8px 0; overflow-wrap: anywhere;')
      }
    }
    for (const node of checkPanel.querySelectorAll('.egdesk-file-check-body')) {
      layout(node, 'display: block; width: 100%; min-width: 0; max-width: 100%; max-height: 18rem; box-sizing: border-box; overflow: auto; white-space: pre; overflow-wrap: normal; word-break: normal; font-family: ui-monospace, monospace;')
    }
    for (const selector of ['.egdesk-run-result-command', '.egdesk-run-result-tail', '.egdesk-file-check-body']) {
      for (const node of checkPanel.querySelectorAll(selector)) {
        node.tabIndex = 0 // Native keyboard scrolling of text, not another action.
      }
    }
  }

  async function legacyCheck() {
    if (!draft || !runCheck || checking) return
    const generation = operation
    checking = true; refreshProjectCheck()
    let checked
    try {
      await flush()
      if (!present(generation) || !draft) return
      const targetDraftId = draft.id
      if (draft.bufferRevision !== draft.savedRevision) { announce('검사 전에 현재 작업사본을 저장하세요.'); return }
      const targetRevision = draft.savedRevision
      checked = await runCheck({ draftId: draft.id, revision: targetRevision, sha256: draft.savedHash })
      if (!present(generation) || draft?.id !== targetDraftId) return
      const safeSummary = typeof checked?.summary === 'string' ? extractErrorText(checked.summary) : ''
      checkPanel.replaceChildren(el('h3', 'egdesk-file-check-heading', '검사 결과'), el('pre', 'egdesk-file-check-body', safeSummary || '검사 결과를 확인할 수 없습니다.'))
      layoutCheckResult()
      showCheckPanel()
      announce(`검사 결과 · 작업사본 ${targetRevision}${draft.bufferRevision !== targetRevision ? ' · 이후 변경 있음' : ''}`)
    } finally { checking = false; refreshProjectCheck() }
  }

  // A Board project (helper projects/open or attach result) → its folder in
  // this view, with its commands behind '검사'.
  async function openProject(project, { preserveDraft = false } = {}) {
    if (!project?.projectId) throw new Error('프로젝트가 없습니다.')
    if (project.status !== 'connected' || !project.rootId || !project.directoryId) {
      announce(`${project.title || project.name || '프로젝트'} 폴더를 다시 골라 주세요.`)
      return false
    }
    const scripts = Array.isArray(project.scripts) ? project.scripts.filter(script => script && typeof script.name === 'string' && typeof script.command === 'string').map(script => ({ ...script })) : []
    return await openRoot({ rootId: project.rootId, directoryId: project.directoryId, name: project.title || project.name, displayPath: project.displayPath, saveAsAvailable: project.saveAsAvailable }, { preserveDraft, project: { projectId: project.projectId, rootId: project.rootId, title: project.title || project.name, scripts } })
  }

  // The card's project came back under a new root (the helper was restarted)
  // while `held` was open. `fromProject`: held is known to be this project's.
  // Typed text never leaves the screen: the project is opened around it, the
  // same original is taken back, and a changed or missing one is only told.
  async function resumeProject(project, held = null, { fromProject = false } = {}) {
    if (!held || held.text === held.baseText || draft?.id !== held.id) {
      const opened = await openProject(project)
      await noteUnlistedCopies()
      if (opened && fromProject && held?.sourcePath && activeRoot?.rootId === project.rootId) await openAt({ relativePath: held.sourcePath }, { focus: false, asked: null }).catch(() => false)
      return opened
    }
    leaveCopies()
    if (fromProject) projectCopies.add(held.id)
    // Whatever the old handle still reaches, it is not a file of this root.
    sourceDisconnected = true
    const opened = await openProject(project, { preserveDraft: true })
    await noteUnlistedCopies()
    const here = () => !disposed && activeRoot?.rootId === project.rootId && draft?.id === held.id
    if (!opened || !here()) return opened
    let now = null
    try {
      const found = held.sourcePath && await service.resolvePath({ rootId: project.rootId, path: held.sourcePath })
      if (found?.kind === 'file') now = { ...await service.readFile({ fileId: found.id }), id: found.id }
    } catch { /* missing or unreadable: told below */ }
    if (!here()) return true
    if (now && (now.diskRevision === held.sourceRevision || (fromProject && now.sha256 === held.sourceHash))) {
      await reconnectSource(now.id).catch(() => {})
      if (!here()) return true
      if (draft.fileId === now.id) {
        // The file's row leads to this copy, not to a new one beside it.
        leftCopies.delete(held.id); projectCopies.delete(held.id)
        draftsByPath.set(pathKey(held.sourcePath), { id: held.id, fileId: now.id })
        showLeftCopy(); announce(status.textContent, { heardOnly: true }) // nothing changed for the reader
        return true
      }
    }
    if (now && fromProject) originalNow = { draftId: held.id, fileId: now.id, rootId: project.rootId }
    originalNote = originalNow ? ORIGINAL_DIFFERS : ''
    announce(originalNow ? OPENED_DIFFERENT : '작업사본을 열었습니다. 원본을 다시 연결해 주세요.')
    setEditable(true)
    onState(snapshot())
    return true
  }
  const hasInput = () => localRevision > 0 || composing || codeEditor.composing

  function setProjectScripts(scripts) {
    if (!activeProject) return false
    hideDiskCheckConfirmation()
    markCheckStale()
    activeProject = { ...activeProject, scripts: Array.isArray(scripts) ? scripts.map(script => ({ ...script })) : [] }
    refreshProjectCheck()
    onState(snapshot())
    return true
  }

  // A path printed by an Agent, a test run or a file link → that file in this
  // view at the line. Only inside the connected folder (helper resolve).
  async function openAt({ path: printed, relativePath, line } = {}, { scope = null, focus = true, asked = fileAsked() } = {}) {
    if (!scopeCurrent(scope)) return false
    if (!activeRoot || typeof service.resolvePath !== 'function') { announce('먼저 폴더를 연결하세요.'); return false }
    const rootId = activeRoot.rootId
    if (scope && scope.rootId !== rootId) return false
    const generation = token()
    // Original-run links use their pinned absolute path, never a relative-path
    // hint that could reinterpret an outside location under another root.
    let found
    try { found = await service.resolvePath({ rootId, path: scope ? printed : relativePath || printed }) }
    catch (cause) { if (!openCurrent(generation, rootId, scope)) return false; throw cause }
    if (!openCurrent(generation, rootId, scope)) return false
    if (found?.kind !== 'file') { announce('폴더는 트리에서 열 수 있습니다.'); return false }
    const opened = await openFile(found.id, null, { scope, focus, asked, operationGeneration: generation, relativePath: found.relativePath })
    if (!opened || !openCurrent(generation, rootId, scope)) return false
    // The copy already being edited keeps the handle it was made with.
    if (scope && activeFileId !== found.id) return false
    if (Number.isInteger(line) && line > 0) revealLine(line)
    return true
  }
  // Whether text typed here into this file of this folder differs from its original.
  function editedCopy({ rootId, relativePath } = {}) {
    if (!activeRoot || activeRoot.rootId !== rootId || !relativePath) return null
    const kept = draftsByPath.get(pathKey(relativePath))
    const copy = kept && (draft?.id === kept.id ? draft : draftsByFile.get(kept.fileId))
    return copy && copy.id === kept.id && (copy === draft ? bufferText() : copy.text) !== copy.baseText ? copy : null
  }
  const hasEditedCopy = place => !!editedCopy(place)
  // And whether that original still says what it said when the copy was made.
  async function editedCopyIsCurrent(place) {
    const copy = editedCopy(place)
    if (!copy || typeof service.sourceStatus !== 'function') return false
    const now = await service.sourceStatus({ draftId: copy.id })
    return now?.status !== 'unavailable' && now?.sourceHash === copy.sourceHash
  }

  // D-X2 after-apply review of an Agent's changes in the connected folder.
  async function showChangeReview(changes, { fileCount } = {}) {
    if (disposed || !activeRoot) { announce('먼저 폴더를 연결하세요.'); return null }
    const generation = treeGeneration
    const rootId = activeRoot.rootId
    const reviewToken = ++changeReviewToken
    const current = () => !disposed && generation === treeGeneration && activeRoot?.rootId === rootId && reviewToken === changeReviewToken
    const module = await part('changeReview')
    if (!current()) return null
    if (!module?.createChangeReview) throw new Error('변경 검토 화면을 불러오지 못했습니다.')
    changeReview?.dispose()
    const nextReview = module.createChangeReview({ document, service, rootId, changes: Array.isArray(changes) ? changes : [], fileCount, makeOperationId: operationId, onOpenFile: location => act(() => openAt(location)) })
    changeReview = nextReview
    changeReviewPanel.replaceChildren(nextReview.element)
    changeReviewPanel.hidden = false
    await nextReview.load()
    if (!current() || changeReview !== nextReview) {
      if (changeReview === nextReview) {
        changeReview.dispose?.()
        changeReview = null
        changeReviewPanel.hidden = true
      }
      return null
    }
    announce('변경 검토')
    return nextReview
  }

  async function captureRef() {
    const reject = (code, message) => { throw Object.assign(new Error(message), { code }) }
    if (disposed || !draft || !activeFileId || typeof service.readDraft !== 'function') reject('CAPTURE_UNAVAILABLE', '읽을 수 있는 작업사본을 먼저 여세요.')
    if (composing) reject('CAPTURE_COMPOSING', '한글 입력을 마친 뒤 다시 첨부하세요.')
    const generation = operation
    const fileId = activeFileId
    const draftId = draft.id
    const revision = localRevision
    await flush()
    if (composing) reject('CAPTURE_COMPOSING', '한글 입력을 마친 뒤 다시 첨부하세요.')
    if (!present(generation) || activeFileId !== fileId || draft?.id !== draftId ||
      localRevision !== revision || bufferText() !== draft.text) reject('CAPTURE_STALE', '작업사본이 바뀌었습니다. 다시 첨부하세요.')
    const current = await service.readDraft({ draftId })
    if (composing) reject('CAPTURE_COMPOSING', '한글 입력을 마친 뒤 다시 첨부하세요.')
    if (!present(generation) || activeFileId !== fileId || draft?.id !== draftId ||
      localRevision !== revision || bufferText() !== draft.text ||
      current.fileId !== fileId || current.head !== draft.head || current.bufferRevision !== draft.bufferRevision) {
      reject('CAPTURE_STALE', '작업사본이 바뀌었습니다. 다시 첨부하세요.')
    }
    return Object.freeze({ fileId, draftId, head: draft.head, revision: draft.bufferRevision })
  }

  // A content result line with its fixed-string matches marked.
  function matchedLine(match) {
    const line = el('span', 'egdesk-file-content-line')
    const content = typeof match?.lineContent === 'string' ? match.lineContent : ''
    let at = 0
    const ranges = Array.isArray(match?.matchRanges) ? match.matchRanges.slice(0, 128) : []
    for (const range of ranges) {
      if (!Number.isInteger(range?.start) || !Number.isInteger(range?.end) || range.start < at || range.end <= range.start || range.end > content.length) continue
      if (range.start > at) line.append(el('span', 'egdesk-file-content-text', content.slice(at, range.start)))
      line.append(el('mark', 'egdesk-file-content-match', content.slice(range.start, range.end)))
      at = range.end
    }
    if (at < content.length) line.append(el('span', 'egdesk-file-content-text', content.slice(at)))
    return line
  }

  function reportSearch(text, heardOnly = false) {
    searchNotice = text
    announce(text, { heardOnly })
  }

  function cancelSearch() {
    searchToken++
    searchResults.removeAttribute?.('aria-busy')
    if (searchNotice && status.textContent === searchNotice) status.textContent = ''
    searchNotice = ''
  }

  function clearSearchResults() {
    cancelSearch()
    searchResults.replaceChildren()
    refreshFound()
  }

  // Search and opening a folder from its results share one place. An older
  // request can neither replace a newer list nor report an error over it.
  async function loadSearchResults(request, render) {
    const generation = operation
    const currentSearch = ++searchToken
    searchResults.setAttribute('aria-busy', 'true')
    reportSearch('불러오는 중…')
    try {
      const found = await request()
      if (present(generation) && currentSearch === searchToken) render(found)
    } catch (cause) {
      if (present(generation) && currentSearch === searchToken) throw cause
    } finally {
      if (currentSearch === searchToken) searchResults.removeAttribute?.('aria-busy')
    }
  }

  // Only the open buttons participate in arrow navigation. Tab reaches the
  // adjacent copy button without opening a file or changing the current draft.
  function withSearchCopy(result, { relativePath: place, rootId = activeRoot?.rootId }, line = null) {
    if (!validRelativePath(place) || place !== place.trim() || /[:\u2028\u2029]|^~[^/]*\//.test(place)) return result
    if (line !== null && (!Number.isSafeInteger(line) || line < 1)) return result
    const text = line === null ? place : `${place}:${line}`
    const label = line === null ? '상대 경로' : '상대 경로와 줄 번호'
    const available = () => !disposed && rootId && activeRoot?.rootId === rootId && !rootMissing && !pendingReconnect && !sourceDisconnected
    if (!available()) return result
    const copy = button('복사', 'egdesk-file-search-copy', async () => {
      const current = () => available() && !searchResults.hidden && searchResults.contains(copy)
      if (!current() || searchComposing) return
      // A newer copy in File information also supersedes this message.
      const attempt = ++copyAttempt, token = searchToken, notice = status.textContent
      let copied = false
      try {
        const win = document.defaultView
        const clipboard = win?.navigator?.clipboard
        if (typeof clipboard?.writeText === 'function') copied = await clipboard.writeText(text) !== false
        else {
          const helper = (win?.Cc || globalThis.Cc)?.['@mozilla.org/widget/clipboardhelper;1']
          if (helper) {
            helper.getService((win?.Ci || globalThis.Ci).nsIClipboardHelper).copyString(text)
            copied = true
          }
        }
      } catch { /* Clipboard errors may include local paths. */ }
      if (!current() || token !== searchToken || attempt !== copyAttempt || notice !== status.textContent) return
      reportSearch(copied ? `${label} 복사됨 · 대화에 붙여 넣으세요.` : '경로를 복사하지 못했습니다. 다시 시도해 주세요.')
    })
    copy.title = `${label} 복사 · ${text}`
    copy.setAttribute('aria-label', copy.title)
    copy.addEventListener('keydown', event => {
      if (searchComposing || event.isComposing || event.keyCode === 229 || event.which === 229) {
        if (event.key === 'Enter' || event.key === ' ' || event.code === 'NumpadEnter') {
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        moveInResults({ key: event.key, target: result, preventDefault: () => event.preventDefault(), stopPropagation: () => event.stopPropagation() })
      }
    })
    const row = el('div', 'egdesk-file-search-row')
    layout(row, 'display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px; margin-bottom: 2px;')
    layout(result, 'min-width: 0; margin-bottom: 0; white-space: normal;')
    layout(copy, 'align-self: start; min-height: 24px; padding: 2px 6px; white-space: nowrap;')
    row.append(result, copy)
    return row
  }

  function nameResult(match, nested = false) {
    const { id, relativePath, kind, name } = match
    const folder = kind === 'directory'
    const blocked = !id || (!folder && kind !== 'file')
    const label = blocked ? '열 수 없음' : folder ? '폴더' : '파일'
    const result = button(`${nested ? name : relativePath} (${label})`, 'egdesk-file-search-result', () => act(async () => {
      if (blocked || !searchResults.contains(result)) return
      if (folder) return searchFolderPage(id, relativePath, result)
      if (pendingReconnect) await reconnectSource(id)
      else await openFile(id, null, { relativePath })
    }))
    result.disabled = blocked
    if (nested) result.title = relativePath
    return blocked || folder ? result : withSearchCopy(result, match)
  }

  // Use the directory handle the search returned, even if its parents have
  // never been expanded in the tree. Back restores the same page and row.
  function searchFolderPage(directoryId, path, trigger, cursor = 0) {
    if (disposed || !searchResults.contains(trigger)) return
    return loadSearchResults(() => service.listDirectory({ directoryId, cursor, limit: 100 }), page => {
      const focused = document.activeElement === trigger
      if (cursor === 0) {
        const previous = [...searchResults.children], top = searchResults.scrollTop
        const label = searchResults.querySelector('.egdesk-file-search-back') ? '상위 폴더로' : '검색 결과로'
        const back = button(label, 'egdesk-file-search-result egdesk-file-search-back', () => {
          if (disposed || !searchResults.contains(back)) return
          cancelSearch()
          clearError()
          searchResults.replaceChildren(...previous)
          searchResults.scrollTop = top
          trigger.focus({ preventScroll: true })
          reportSearch(previous[0].textContent, true)
        })
        back.setAttribute('data-testid', 'file-search-back')
        const heading = el('h3', 'egdesk-file-search-heading', path)
        layout(heading, 'overflow-wrap: anywhere;')
        searchResults.replaceChildren(heading, back)
        searchResults.scrollTop = 0
      } else trigger.remove()
      const rows = page.entries.map(entry => nameResult({ ...entry, relativePath: joinRelative(path, entry.name) }, true))
      const next = page.nextCursor
      if (rows.length && Number.isInteger(next) && next > cursor) {
        const more = button('더 보기', 'egdesk-file-search-result egdesk-file-search-more', () => act(() => searchFolderPage(directoryId, path, more, next)))
        more.setAttribute('data-testid', 'file-search-more')
        rows.push(more)
      }
      searchResults.append(...rows)
      if (focused) {
        const first = rows.find(row => !row.disabled) || searchResults.querySelector('.egdesk-file-search-back')
        const target = first.querySelector('.egdesk-file-search-result') || first
        target.focus()
      }
      if (!cursor && !rows.length) reportSearch('빈 폴더입니다.')
      else reportSearch(`${path} 폴더`, true)
    })
  }

  function showContentResults(found) {
    searchResults.replaceChildren(el('h3', 'egdesk-file-search-heading', `내용 검색 결과 ${found.matches.length}개${found.truncated ? ' · 일부만 표시' : ''}`))
    for (const match of found.matches) {
      const result = button('', 'egdesk-file-search-result egdesk-file-content-result', () => act(async () => {
        if (pendingReconnect) { await reconnectSource(match.fileId); return }
        const opened = await openFile(match.fileId, null, { relativePath: match.relativePath })
        if (opened) revealLine(match.lineNumber)
      }))
      // In a document the line number is the helper's own; its page or sheet is what a person knows.
      const documentPlace = typeof match.sectionLabel === 'string' && match.sectionLabel ? `${match.relativePath} (${match.sectionLabel})` : ''
      const locationEl = el('span', 'egdesk-file-content-location', documentPlace || `${match.relativePath}:${match.lineNumber}`)
      layout(locationEl, 'display: block; font-weight: 600; margin-bottom: 2px;')
      const sepEl = el('span', 'egdesk-file-content-sep', ' ')
      sepEl.setAttribute('aria-hidden', 'true')
      result.append(locationEl, sepEl, matchedLine(match))
      result.setAttribute('aria-label', `${documentPlace || `${match.relativePath} ${match.lineNumber}행`}: ${match.lineContent}`)
      searchResults.append(match.fileId && match.lineNumber != null ? withSearchCopy(result, match, match.lineNumber) : result)
    }
    refreshFound()
    announceResults(found)
  }

  function announceResults(found) {
    searchResults.scrollTop = 0
    reportSearch(found.truncated ? '검색 상한에 도달했습니다. 검색어를 좁혀 주세요.'
      : found.matches.length ? '↑↓ 선택 · Enter 열기 · Esc 돌아가기' : '검색 결과가 없습니다.')
  }

  searchForm.addEventListener('submit', event => { event.preventDefault(); if (searchComposing || (searchCompositionEndedAt > 0 && Date.now() - searchCompositionEndedAt < 60)) return; act(async () => {
    if (!activeRoot) { announce('먼저 폴더를 연결하세요.'); return }
    const query = searchInput.value.trim()
    if (!query) { clearSearchResults(); reportSearch('검색을 지웠습니다.'); return }
    const rootId = activeRoot.rootId
    // Whitespace is significant in a content query, so it is sent untrimmed.
    if (searchMode === 'contents') return loadSearchResults(() => service.searchContents({ rootId, query: searchInput.value, limit: 50 }), showContentResults)
    await loadSearchResults(() => service.search({ rootId, query, limit: 50 }), found => {
      searchResults.replaceChildren(el('h3', 'egdesk-file-search-heading', `검색 결과 ${found.matches.length}개${found.truncated ? ' · 일부만 표시' : ''}`))
      for (const match of found.matches) searchResults.append(nameResult(match))
      refreshFound()
      announceResults(found)
    })
  }) })

  setSearchMode('names')
  selectTab('files')
  refreshProjectTarget()
  refreshRegions()

  root.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || composing || event.keyCode === 229 || event.which === 229 || Date.now() - compositionEndedAt < 100) return
    if (event.key === 'Escape' && !scriptPanel.hidden && scriptPanel.contains(document.activeElement)) {
      event.preventDefault(); event.stopPropagation()
      scriptPanel.hidden = true
      ;(scriptSettingsButton?.isConnected && !scriptSettingsButton.hidden ? scriptSettingsButton : projectCheckButton)?.focus?.()
      return
    }
    if (event.key === 'Escape' && !reviewPanel.hidden && !searchComposing
      && (reviewPanel.contains(document.activeElement) || reviewPanel.contains(event.target)
        || ((root.contains(document.activeElement) || root.contains(event.target)) && document.activeElement !== searchInput && !searchForm.contains(document.activeElement)))) {
      event.preventDefault(); event.stopPropagation()
      closeReview({ restoreFocus: true })
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && root.contains(document.activeElement)) {
      event.preventDefault(); act(save)
    }
  })
  function destroySync() {
    if (disposed) return true
    if (timer) { timers.clearTimeout(timer); timer = null }
    unackedEditOps.clear()
    if (fileChangeTimer) { timers.clearTimeout(fileChangeTimer); fileChangeTimer = null }
    pendingFolders.clear()
    changeReview?.dispose(); changeReview = null
    disposed = true; token(); treeGeneration++; searchToken++; docViewer?.clear(); codeEditor.destroy(); root.remove(); return true
  }
  // Nothing typed is left only on this card. It goes on being used: cards that close together are asked this before any of them goes.
  async function writeDown() {
    if (disposed) return true
    if (composing) { announce('입력을 마친 후 닫아 주세요.'); return false }
    if (timer) { timers.clearTimeout(timer); timer = null }
    try { await flush() }
    catch (cause) { sayNotWritten(cause); return false }
    return true
  }
  const close = async () => await writeDown() && destroySync()
  return { element: root, openRoot, openFile, reconnectSource, captureRef, refreshProjectTarget, restoreDraft: async ({ fileId, draftId }) => {
    const saved = fileId ? null : await service.readDraft({ draftId })
    return openFile(fileId || saved.fileId, draftId, { focus: false, asked: null })
  }, snapshot, connectedRoot: () => (!disposed && !rootMissing && activeRoot?.rootId && typeof activeRoot?.displayPath === 'string' && (/^\//.test(activeRoot.displayPath) || /^[A-Za-z]:[\\/]/.test(activeRoot.displayPath))
    ? { rootId: activeRoot.rootId, displayPath: activeRoot.displayPath } : null), openFilePath, shownPicture, shownDocument, documentCaptureRef, flush, writeDown, close, dispose: close, destroySync,
  onFileChanged, recheckFolders, recheckOpenFile, restoreCopies, noteRootMissing, flushFileChanges, revealLine, refreshGitStatus, refreshChanges, onBridgeRecovered, showTab: selectTab,
  saveOriginal, openProject, resumeProject, hasInput, setProjectScripts, openAt, hasEditedCopy, editedCopyIsCurrent, showChangeReview, check,
  codeEditorReady, setReadOnly: value => codeEditor.setReadOnly(value), get editorMode() { return codeEditor.mode } }
}
