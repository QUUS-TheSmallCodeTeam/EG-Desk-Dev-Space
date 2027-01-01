import { openSync, closeSync, constants, fstatSync, readSync } from 'node:fs'
import path from 'node:path'
import { locateFile } from './readers.mjs'

const LIMIT = 256 * 1024
const declaredInstruction = /^\s*(?:[-*]\s+)?(?:\[(?:작성\s*지시|편집자\s*(?:메모|지시)|제작\s*메모|편집\s*메모|작업자에게|editor'?s?\s+note|editorial\s+instruction|copy\s+todo)\s*[:：\]]|\[(?:여기에|이곳에)\s+.{1,75}(?:입력|추가|삽입)\s*\]|(?:작성자|편집자|제작자|작업자)에게\s*[:：]|(?:제작|편집|검수)\s*(?:메모|지시)\s*[:：])/iu
const productionAside = /^\s*(?:[-*]\s+)?(?:(?:문구|카피|시안)\s*(?:작업|검수)\s*메모|(?:이|현재)\s*문구(?:는|를)\s*[^.!?\n]{0,45}(?:실제\s*문구로\s*(?:교체|바꿀)|작업자에게\s*(?:전달|넘길))|(?:작업|검토)\s*브랜치에서\s*(?:이\s*문구|이\s*화면)[^.!?\n]{0,35}(?:바꿨|수정했))/iu

// 모양이 뻔한 제작 메모: "TODO: 가격 채우기", "(담당자 이름 넣기)", "※ 디자이너 확인 필요". 표가 없어도, 줄 가운데 있어도 찾는다.
// "[사진 넣기] 단추를 누르세요"처럼 단추 이름을 대괄호로 적거나, "※ 방문 전 예약 확인 필요"처럼 독자가 할 일을 적은 글은 건드리지 않는다.
const WHOSE = '(?:(?:디자이너|디자인|기획자?|개발자?|담당자?|작성자|편집자?|검수자?|번역|법무|마케팅|대표님?|팀장님?|내용|문구|금액|가격|날짜|일정|연락처|전화번호|주소|링크|수치|숫자|이름|사진|이미지|출처|최종|추후|나중에)[은는이가을를]?\\s*){0,2}'
const LATER = '(?:확인|검토|수정|보완|교체|업데이트)\\s*(?:필요|요망|예정)'
const leftover = new RegExp([
  '(?:^|[\\s([【<*_~-])(?:TODO|FIXME|TBD)(?:\\([^)]*\\))?\\s*[:：]',
  '(?<![\\w가-힣])[(\\[【]\\s*(?:TODO|FIXME|TBD)(?![\\w-])[^)\\]】]*[)\\]】](?![(가-힣])',
  '\\(\\s*[^()]{1,30}?\\s(?:넣기|채우기)\\s*\\)(?![가-힣])',
  '[(\\[【]\\s*[^()\\[\\]【】]{1,30}?\\s(?:(?:넣을|채울|적을|바꿀)\\s*것|(?:나중에|추후)\\s*(?:작성|입력|추가|수정|교체))\\s*[)\\]】](?!\\()',
  `※\\s*${WHOSE}${LATER}`,
  '(?:여기|이\\s*(?:자리|부분|그림|사진))[은는]?\\s*(?:나중에|추후에?)\\s*[^.!?\\n]{0,30}(?:바꿀|교체할|채울|넣을|추가할)\\s*(?:예정|것)',
].join('|'), 'iu')
/** 사람이 읽는 글에 뻔한 제작 메모가 남았는지. 코드로 적거나 따옴표로 옮긴 것은 그 모양을 설명하는 글이라 뺀다. */
export const leftoverNote = text => leftover.test(text.replace(/`[^`]*`|<!--.*?-->|“[^”]*”|‘[^’]*’|"[^"]*"/g, ' '))

export const excluded = /(?:^|\/)(?:tests?|fixtures?|node_modules|\.git)(?:\/|$)|(?:\.test\.[^/]+|\/(?:AGENTS|SKILL|CHANGELOG)\.md)$/iu
export const isDoc = file => /\.(?:md|mdx|txt|rst)$/iu.test(file)
export const isUi = file => /\.(?:html?|xhtml|ftl|properties|jsx|tsx)$/iu.test(file) || /\/overlay\/(?:JS|resources)\/.+\.[cm]?js$/iu.test(file)

export function readerCopyCandidates(file, text) {
  if (!file || excluded.test('/' + file) || typeof text !== 'string' || text.length > LIMIT || (!isDoc(file) && !isUi(file))) return []
  const hits = []
  let fence = null
  let comment = false
  let quotedHtml = null
  for (const [i, line] of text.split('\n').entries()) {
    const trimmed = line.trimStart()
    if (comment || /^(?:<!--|\/\*)/.test(trimmed)) {
      comment = !/(?:-->|\*\/)\s*$/.test(trimmed)
      continue
    }
    if (/^(?:>|\/\/|\*\s+\/)/.test(trimmed) || (!isDoc(file) && /^\*/.test(trimmed))) continue
    const marker = /^(\x60{3,}|~{3,})/.exec(trimmed)?.[1]
    if (marker) {
      if (fence && marker[0] === fence[0] && marker.length >= fence.length) fence = null
      else if (!fence) fence = marker
      continue
    }
    if (fence) continue
    const block = /^<(blockquote|pre|code|q)(?:\s|>)/iu.exec(trimmed)?.[1]?.toLowerCase()
    if (block || quotedHtml) {
      quotedHtml ||= block
      if (trimmed.toLowerCase().includes('</' + quotedHtml + '>')) quotedHtml = null
      continue
    }
    const copy = isDoc(file) ? line : uiCopy(trimmed, file)
    if (copy && (declaredInstruction.test(copy) || productionAside.test(copy) || leftoverNote(copy))) hits.push({ line: i + 1, source: line })
  }
  return hits
}

function uiCopy(line, file) {
  if (/\.[cm]?[jt]sx?$/u.test(file)) {
    // Preserve quoted strings while removing trailing JS comments.
    line = line.match(/^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\/(?![/*])|[^"'\x60/])*/u)?.[0] ?? ''
  }
  return /(?:\b(?:label|title|description|placeholder|message|textContent|innerText|aria-label|tooltiptext)\s*[:=]\s*|\b(?:label|title|message)\s*=\s*)["'\x60]([^"'\x60]+)/iu.exec(line)?.[1]
    ?? /<(?!(?:blockquote|q|code|pre|script|style)\b)[\w-]+(?:\s+[^<>]*)?>([^<]+)</iu.exec(line)?.[1]
    ?? (/\.\s*=/.test(line) ? line.split('=', 2)[1] : null)
}

export function copyChanges(file, input, tool) {
  if (!file || !input || !tool || excluded.test('/' + file) || (!isDoc(file) && !isUi(file))) return []
  const parts = tool === 'MultiEdit' ? (Array.isArray(input.edits) ? input.edits.slice(0, 30).map(edit => edit?.new_string) : [])
    : [input.new_string ?? input.newText ?? input.ReplacementContent ?? input.CodeContent ?? input.Content ?? input.content]
  return (parts ?? []).filter(part => typeof part === 'string' && part.length <= LIMIT).flatMap(part => part.split('\n'))
}

export function patchCopyChanges(patch) {
  const files = new Map()
  if (typeof patch !== 'string' || patch.length > LIMIT) return files
  let key
  for (const line of patch.split('\n')) {
    const file = /^\*\*\* (?:Add|Update) File: (.+)$/.exec(line)?.[1]
    if (file) {
      key = file
      files.set(key, [])
    } else if (/^\*\*\* /.test(line)) key = null
    else if (key && line.startsWith('+')) files.get(key).push(line.slice(1))
  }
  return files
}

export function readerCopyNotice({ files, cwd, root }) {
  for (const [name, added] of files) {
    if (!added.length) continue
    const file = locateFile(name, cwd)
    if (!file.known || file.root !== root || excluded.test('/' + file.path) || (!isDoc(file.path) && !isUi(file.path))) continue
    let fd
    try {
      fd = openSync(path.join(file.root, file.path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = fstatSync(fd)
      if (!info.isFile() || info.size > LIMIT) continue
      const data = Buffer.alloc(info.size)
      if (readSync(fd, data, 0, data.length, 0) !== data.length) continue
      const text = data.toString('utf8')
      const lines = text.split('\n')
      const hit = readerCopyCandidates(file.path, text).find(item => added.includes(item.source) &&
        lines.indexOf(item.source) === lines.lastIndexOf(item.source))
      if (hit) return '방금 쓴 글의 ' + hit.line + '번째 줄에 편집 메모가 독자에게 보이는지 확인하세요.'
    } catch { /* No reliable copy was found on disk. */ }
    finally { if (fd !== undefined) closeSync(fd) }
  }
  return ''
}
