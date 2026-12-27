// What a request for permission would really do, as facts a person can read before answering. Nothing here allows anything: a fact that cannot be shown
// whole is counted or named so that the runtime can take the yes away (acceptDisabledReason).
import { publicText } from './codex-chat-values.mjs'

export const MAX_SHOWN_FILES = 500
const MAX_SHOWN_FILE_CHARS = 100000
const MAX_PATH = 4096

// Characters nobody sees, and those that turn the direction of a line, could make one command or path read as another, or as a second line of facts: they
// are written out (\u202e). The one place for it: commands, paths and the questions about the computer all pass here. The mark that only colours the
// picture sign before it stays.
const HIDDEN_CHARS = /(?!(?<=\p{Extended_Pictographic})\ufe0f)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu
const writtenOut = char => { const code = char.codePointAt(0).toString(16); return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, '0')}` }
const spelledOut = (text, keep = '') => text.replace(HIDDEN_CHARS, char => keep.includes(char) ? char : writtenOut(char))
export const factText = value => spelledOut(publicText(value, Infinity))
// A command, or words of more than one line: line breaks and tabs stay as they are.
export const commandText = value => spelledOut(publicText(value, Infinity), '\n\t')
// The same words with nothing masked. Only for the person who is asked, on request (CodexChatRuntime.approvalText): in no event, snapshot or saved record.
export const wholeText = value => typeof value === 'string' ? spelledOut(value) : ''
export const wholeCommand = value => typeof value === 'string' ? spelledOut(value, '\n\t') : ''
const wholePath = value => typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH

/**
 * Native FileUpdateChange rows ({ path, kind: { type, move_path } }) → { changes: [{ path, kind, movePath? }], changeCount, unshown }.
 * kind 'move': a file leaves its place for one that was not told. changeCount is how many there are; unshown is how many of them are not in changes (over the limit, or without a readable path).
 */
export function fileChangeRows(value) {
  const rows = Array.isArray(value) ? value : [], changes = []
  let chars = 0
  for (const row of rows.slice(0, MAX_SHOWN_FILES)) {
    const move = row?.kind?.move_path ?? null
    if (!wholePath(row?.path) || (move !== null && !wholePath(move))) continue
    if ((chars += row.path.length + (move?.length ?? 0)) > MAX_SHOWN_FILE_CHARS) break
    changes.push({ path: row.path, kind: ['add', 'update', 'delete', 'move'].includes(row.kind?.type) ? row.kind.type : 'update', ...(move !== null ? { movePath: move } : {}) })
  }
  return { changes, changeCount: rows.length, unshown: rows.length - changes.length }
}

/** Why a change to files cannot be allowed, or null when every file of it is shown. */
export function fileChangeRefusal({ changes, changeCount, unshown }) {
  if (!changes.length) return '어느 파일을 바꾸는지 보여 드릴 수 없어서 허용할 수 없습니다. 거절하고 어느 파일을 바꾸려는지 알려 달라고 해 주세요.'
  if (changes.some(change => change.kind === 'move' && !change.movePath)) return '파일을 어디로 옮기는지 보여 드릴 수 없어서 허용할 수 없습니다. 거절하거나 취소할 수 있습니다.'
  if (unshown) return `바꾸려는 파일 ${changeCount}개 가운데 ${unshown}개를 보여 드릴 수 없어서 허용할 수 없습니다. 거절하고 나누어 바꿔 달라고 해 주세요.`
  return null
}

const ANY_CHARS = '(* 자리에는 무엇이든 들어갑니다)'
// In Claude's rules for files one leading '/' is the folder the conversation works in; the top of the computer is '//'.
const rulePlace = rule => rule.startsWith('//') ? wholeText(rule.slice(1)) : /^~(?:\/|$)/.test(rule) ? wholeText(rule) : `프로젝트 폴더 안의 ${wholeText(rule.replace(/^\.?\//, ''))}`
/**
 * The allow rules Claude's session choice would add (rule contents of one tool, null = the whole tool) → what would then be done without asking, in words.
 * null when there are none or when one of them cannot be said whole: the choice is then not offered. Nothing is masked: they are read on request only.
 */
export function sessionAllowLines(rules, kind) {
  if (!Array.isArray(rules) || !rules.length || rules.length > 100) return null
  if (rules.some(rule => rule !== null && (typeof rule !== 'string' || !rule.trim() || rule.length > 2000))) return null
  const files = kind === 'fileChange'
  return [...new Set(rules.map(rule => {
    if (rule === null || /^(?::?\*)+$/.test(rule.trim())) return files ? '모든 파일을 새로 만들거나 고치기' : '모든 명령'
    if (files) return `${rule.includes('*') ? `이 모양에 맞는 파일을 모두 새로 만들거나 고치기 ${ANY_CHARS}` : '이 파일(폴더이면 그 안의 모든 파일)을 새로 만들거나 고치기'}: ${rulePlace(rule)}`
    const start = rule.match(/^([^*]*\S)(?::\*| \*)$/)?.[1]
    if (start) return `이렇게 시작하는 모든 명령: ${wholeText(start)}`
    return `${rule.includes('*') ? `이 모양에 맞는 모든 명령 ${ANY_CHARS}` : '이 명령'}: ${wholeText(rule)}`
  }))]
}

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
const onlyKeys = (value, keys) => Object.keys(value).every(key => keys.includes(key) || value[key] == null)
const pathLine = (value, text) => wholePath(value) ? `${text(value)} (폴더이면 그 안의 모든 파일)` : null
const SPECIAL_PLACES = { root: '이 컴퓨터의 모든 폴더', minimal: '기본 시스템 폴더', project_roots: '프로젝트 폴더', tmpdir: '임시 폴더', slash_tmp: '/tmp 폴더' }
function placeLine(place, text) {
  if (place?.type === 'path') return pathLine(place.path, text)
  if (place?.type === 'glob_pattern') return wholePath(place.pattern) ? `${text(place.pattern)} ${ANY_CHARS}` : null
  const special = place?.type === 'special' ? plain(place.value) : null
  if (!special || !Object.hasOwn(SPECIAL_PLACES, special.kind) || !onlyKeys(special, ['kind', 'subpath'])) return null
  if (special.subpath == null) return `${SPECIAL_PLACES[special.kind]}와 그 안의 모든 파일`
  return wholePath(special.subpath) ? `${SPECIAL_PLACES[special.kind]} 안의 ${pathLine(special.subpath, text)}` : null
}

// CommandExecutionRequestApproval.additionalPermissions (AdditionalPermissionProfile) → its lines, or null when any part of it is not known here.
function permissionLines(value, text) {
  const profile = plain(value), lines = []
  if (!profile || !onlyKeys(profile, ['fileSystem', 'network'])) return null
  if (profile.network != null) {
    const network = plain(profile.network)
    if (!network || !onlyKeys(network, ['enabled']) || (network.enabled != null && typeof network.enabled !== 'boolean')) return null
    if (network.enabled) lines.push('네트워크 사용')
  }
  if (profile.fileSystem != null) {
    const files = plain(profile.fileSystem)
    if (!files || !onlyKeys(files, ['entries', 'globScanMaxDepth', 'read', 'write'])) return null
    for (const [key, word] of [['read', '읽기'], ['write', '쓰기']]) {
      if (files[key] != null && !Array.isArray(files[key])) return null
      for (const item of files[key] ?? []) { const place = pathLine(item, text); if (!place) return null; lines.push(`${word}: ${place}`) }
    }
    if (files.entries != null && !Array.isArray(files.entries)) return null
    for (const entry of files.entries ?? []) {
      const word = { read: '읽기', write: '읽기와 쓰기', deny: '막기' }[entry?.access], place = placeLine(entry?.path, text)
      if (!word || !place) return null
      lines.push(`${word}: ${place}`)
    }
  }
  return lines.length <= 100 ? lines : null
}

/**
 * What a native request carries besides its command or files → { lines, refusal, session }. Nothing filled in: no lines, no refusal.
 * lines are shown with the request; refusal says why it cannot be allowed; session: the yes would hold beyond this request.
 * text: factText for what is kept (masked), wholeText for the person who is asked.
 */
export function requestExtras(params, text = factText) {
  const lines = []
  const refuse = what => ({ lines, session: false, refusal: `${what} 보여 드릴 수 없어서 허용할 수 없습니다. 거절하거나 취소할 수 있습니다.` })
  if (params.environmentId != null && params.environmentId !== '') {
    if (typeof params.environmentId !== 'string' || params.environmentId.length > 300) return refuse('명령을 어느 환경에서 실행하는지')
    // 'local' is Codex's own name for this computer: that is where every command runs, so it is not a fact to read.
    if (params.environmentId !== 'local') lines.push(`실행할 환경: ${text(params.environmentId)}`)
  }
  // Set by the engine adapters when the engine asks to leave its own protection.
  if (params.wholeFile === true) lines.push('파일 전체를 새로 씁니다 (없으면 새로 만들고, 있으면 지금 내용이 모두 바뀝니다)')
  if (params.outsideSandbox === true) lines.push('이 명령에 더 허용하는 것 · 파일과 네트워크 제한(샌드박스) 밖에서 실행')
  if (Array.isArray(params.otherInput)) {
    const said = [...new Set(params.otherInput.map(([name, value]) => `명령과 함께 보내는 값 · ${text(name)}: ${text(JSON.stringify(value))}`))]
    if (said.join('').length > MAX_PATH) return refuse('명령과 함께 무엇을 보내는지')
    lines.push(...said)
  }
  if (params.additionalPermissions != null) {
    const more = permissionLines(params.additionalPermissions, text)
    if (!more) return refuse('이 명령에 무엇을 더 허용하는지')
    lines.push(...more.map(line => `이 명령에 더 허용하는 것 · ${line}`))
  }
  if (params.grantRoot != null && params.grantRoot !== '') {
    if (!wholePath(params.grantRoot)) return refuse('어느 폴더에 쓰기를 허용하는지')
    lines.push(`이번 연결 세션 동안 이 폴더 안의 모든 파일에 쓰기 허용: ${text(params.grantRoot)}`)
    return { lines, refusal: null, session: true }
  }
  return { lines, refusal: null, session: false }
}
