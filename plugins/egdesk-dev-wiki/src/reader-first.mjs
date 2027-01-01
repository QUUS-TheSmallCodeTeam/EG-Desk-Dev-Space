// 사람이 읽을 글을 고치기 바로 앞에, 읽는 사람의 자리에서 쓰는 쪽을 대화마다 한 번 함께 붙인다.
// AI나 개발자가 읽는 글(맡기는 글, 스킬, AGENTS.md, 위키 자료)과 코드 주석을 고치거나 읽기만 할 때는 붙이지 않는다.
import { locateFile } from './readers.mjs'
import { copyChanges, excluded, isDoc, isUi, patchCopyChanges } from './reader-copy-review.mjs'

const GUIDE = 'rule/reader-first-writing'
const FOR_AGENTS = /(?:^|\/)(?:\.[^/]+|codex|skills?|agents?|agent-memory|prompts?|briefs?|catalog)\/|(?:^|\/)(?:AGENTS|CLAUDE|GEMINI|SKILL|MEMORY)\b[^/]*\.md$/i
const SCRATCH = /^(?:\/private)?\/(?:tmp|var)\//
export const KOREAN = /[가-힣]\S* +\S*[가-힣]/
const PROSE = /[가-힣]\S* +\S*[가-힣]|[A-Za-z]{2,} +[A-Za-z]{2,} +[A-Za-z]{2,}/

/** 사람이 읽는 파일인지. 다른 저장소의 파일과 임시 폴더의 글은 AI끼리 주고받는 것이 많아 뺀다. */
export function readByPeople(name, cwd) {
  const { path: file, root, known } = locateFile(name, cwd)
  return (root ? known : !SCRATCH.test(file)) && !excluded.test('/' + file) && !FOR_AGENTS.test(file) && (isDoc(file) || isUi('/' + file))
}

/** 읽는 사람에게 보이는 글이 든 줄인지. 화면 코드에서는 따옴표나 태그 사이의 글만 보인다. */
export function shown(line, file) {
  if (isDoc(file)) return PROSE.test(line)
  const code = line.trim()
  if (/^(?:\/\/|\/?\*|<!--|#)/.test(code)) return false
  if (!/\.[cm]?js$/i.test(file)) return KOREAN.test(code)
  return [...code.replace(/(^|\s)\/\/ .*$/, '').matchAll(/(["'`])((?:\\.|(?!\1).)*)\1|>([^<>]+)</g)].some(([, , text, inTag]) => KOREAN.test(text ?? inTag))
}

/** 셸에서 `cat > 파일 <<끝`으로 쓴 글. */
function heredocs(command) {
  const files = new Map()
  if (typeof command !== 'string' || !command.includes('<<')) return files
  const lines = command.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const [mark, , end] = /<<-?\s*(['"]?)(\w+)\1/.exec(lines[i]) ?? []
    if (!end) continue
    const target = /(?:>>?|\btee(?:\s+-a)?)\s*(['"]?)([^\s'"<>|;&]+)\1/.exec(lines[i].replace(mark, ' '))?.[2]
    const from = i + 1
    while (++i < lines.length && lines[i].trim() !== end);
    if (target) files.set(target, lines.slice(from, i))
  }
  return files
}

/** 이번 도구가 파일마다 새로 적는 줄. 세 엔진의 고침 도구와 셸을 같은 모양으로 돌려준다. */
export function addedLines({ payload, origin }) {
  const tool = payload.tool_name ?? origin?.toolCall?.name
  const input = payload.tool_input ?? origin?.toolCall?.args
  if (!input) return new Map()
  if (tool === 'apply_patch') return patchCopyChanges(input.command ?? input.input ?? input.patch)
  const name = input.file_path ?? input.path ?? input.Path
  return typeof name === 'string' ? new Map([[name, copyChanges(name, input, tool)]]) : heredocs(input.command ?? input.cmd ?? input.CommandLine)
}

/** 이번 고침에 사람이 읽을 글이 있으면 함께 붙일 쪽. 이미 받은 대화에 다시 싣지 않는 것은 Delivery가 맡는다. */
export function writingGuide(context, pages) {
  if (!context.delivery.recording) return []
  for (const [name, lines] of addedLines(context)) {
    if (lines.some(line => shown(line, name)) && readByPeople(name, context.cwd)) return pages.filter(page => page.id === GUIDE)
  }
  return []
}
