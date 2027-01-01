// 큰 행동: 이 저장소의 글이 실제로 걸리는 셸 명령. 합치기, 올리기, 배포, 데이터베이스 변경, 되돌리기와 사용자의 자료 지우기다.
// 보기만 하거나 미리 해 보는 명령, 임시 폴더와 빌드 결과를 지우는 명령에는 걸리는 글이 없다. 명령은 글자로만 읽고 돌리지 않는다.
import os from 'node:os'
import path from 'node:path'
import { decidedByUser } from './formatter.mjs'
import { appDataDirectory } from './schema.mjs'

const NOT_TRIAL = String.raw`(?!.*\s(?:--dry-run|-\w*n\w*)(?:\s|$))`
const NOT_ENDING = String.raw`(?!\s+--(?:abort|quit|continue|skip)\b)`
const GIT_HISTORY = '저장소나 커밋 이력 지우기'
const MAJOR = [
  ['병합', String.raw`git\s+merge(?![\w-])${NOT_ENDING}|gh\s+pr\s+merge\b`],
  ['원격에 올리기 (git push)', String.raw`git\s+push\b${NOT_TRIAL}`],
  ['배포', String.raw`vercel\s+(?:deploy|promote|rollback)\b|fly\s+deploy\b|firebase\s+deploy\b|kubectl\s+(?:apply|rollout)\b|(?:npm|pnpm|yarn)\s+run\s+deploy\b`],
  ['데이터베이스 변경', String.raw`prisma\s+migrate\s+deploy\b|supabase\s+db\s+(?:push|reset)\b|drizzle-kit\s+(?:push|migrate)\b`],
  ['커밋이나 고친 파일 되돌리기 (git)', String.raw`git\s+(?:reset\b(?=.*\s(?:--(?:hard|soft|merge|keep)\b|head[~^@]))|revert\b${NOT_ENDING}|clean\b(?=.*\s(?:-\w*f|--force\b))${NOT_TRIAL}|restore\b(?!.*\s(?:--staged|-S)\b))`],
  [GIT_HISTORY, String.raw`gh\s+repo\s+delete\b`],
].map(([kind, pattern]) => [kind, new RegExp(`^(?:${pattern})`, 'i')])

const WIKI_DATA = '이 컴퓨터에 저장된 위키와 온톨로지 자료 지우기', DESK_DATA = '이 컴퓨터에 저장된 사용자의 책상 자료 지우기'
const WIKI_FOLDERS = new Set(['agent-wiki', 'dev-wiki-team', 'ontology'])
const FIREFOX = [['Library', 'Application Support', 'Firefox'], ['.mozilla', 'firefox'], ['AppData', 'Roaming', 'Mozilla', 'Firefox']]

const START = /^(?:(?:sudo|env|time|command|nohup|then|do|else|[{!])\s+|\w+=\S*\s+)*/
const QUOTED = /\\[\s\S]|"(?:[^"\\]|\\.)*(?:"|$)|'[^']*(?:'|$)/g
const WORD = /(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\[\s\S]|[^\s'"\\])+/g
const PIECE = /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\([\s\S])|([^'"\\]+)/g
const DELETE = /(?:^|\/)(?:rm|rmdir|unlink|trash)$/

/** 셸 낱말에서 따옴표를 벗기고 아는 변수를 채운다. 모르는 변수가 있으면 무엇을 가리키는지 알 수 없으므로 빈 글이다. */
function plainWord(word, vars) {
  let unknown = false
  const fill = text => text.replace(/\$\{(\w+)\}|\$(\w+)/g, (_, braced, bare) => {
    const value = vars.get(braced ?? bare)
    unknown ||= value === undefined
    return value ?? ''
  })
  const text = [...word.matchAll(PIECE)].map(([, single, double, escaped, bare]) => single ??
    (double !== undefined ? fill(double.replace(/\\(["\\`])/g, '$1')) : escaped ?? fill(bare))).join('')
  if (unknown || /\$/.test(text)) return ''
  return /^~(?=\/|$)/.test(word) ? (vars.get('HOME') ?? '~') + text.slice(1) : text
}

const within = (folder, file) => file === folder || file.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)

/** 지우는 자리가 사용자의 자료나 커밋 이력이면 그 이름. 별표가 있으면 그 앞의 폴더로 본다. */
function erases(target, cwd, vars, env) {
  const file = path.resolve(cwd, target.replace(/[^/]*[*?[{][\s\S]*$/, '') || '.')
  const home = vars.get('HOME') ?? os.homedir()
  const data = appDataDirectory(env, home)
  if (within(data, file)) return WIKI_FOLDERS.has(path.relative(data, file).split(path.sep)[0]) ? WIKI_DATA : DESK_DATA
  if (within(file, data) || FIREFOX.some(parts => within(path.join(home, ...parts), file))) return DESK_DATA
  const temporary = [os.tmpdir(), vars.get('TMPDIR'), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
    .some(folder => folder && within(path.resolve(folder), file))
  return !temporary && /(?:^|[\\/])\.git(?:[\\/]|$)/.test(file) && !file.endsWith('.lock') ? GIT_HISTORY : ''
}

/** 큰 행동의 이름. 아니면 빈 글이다. */
export function majorAction(command, { cwd = process.cwd(), env = process.env } = {}) {
  if (typeof command !== 'string') return ''
  const text = command.slice(0, 20_000)
  // 따옴표와 이스케이프 안의 글은 인자다. 길이를 지켜 가리고, 지우는 자리만 원래 글에서 다시 읽는다.
  const masked = text.replace(QUOTED, part => '_'.repeat(part.length))
  const vars = new Map(['HOME', 'TMPDIR', 'EGDESK_DATA_DIR'].filter(name => env[name]).map(name => [name, env[name]]))
  let at = 0, folder = cwd
  for (const part of masked.split(/([;&|()\n])/)) {
    const from = at
    at += part.length
    const run = part.trimStart().replace(START, '').replace(/^\/(?:[^/\s]+\/)+/, '').replace(/^git(?:\s+-[cC]\s+\S+)+\s+/, 'git ')
    const kind = MAJOR.find(([, pattern]) => pattern.test(run))?.[0]
    if (kind) return kind
    const words = text.slice(from, at).match(WORD) ?? []
    if (words.length && words.every(word => /^\w+=/.test(word))) {
      for (const word of words) {
        const equal = word.indexOf('=')
        vars.set(word.slice(0, equal), plainWord(word.slice(equal + 1), vars) || undefined)
      }
    } else if (/^(?:cd|pushd)\s/.test(run)) {
      const target = plainWord(words[words.findIndex(word => word === 'cd' || word === 'pushd') + 1] ?? '', vars)
      folder = target && (folder || path.isAbsolute(target)) ? path.resolve(folder, target) : ''
    } else if (/^(?:rm|rmdir|unlink|trash)\s/.test(run)) {
      for (const word of words.slice(words.findIndex(word => DELETE.test(word)) + 1)) {
        const target = !word.startsWith('-') && plainWord(word, vars)
        const found = target && (folder || path.isAbsolute(target)) && erases(target, folder, vars, env)
        if (found) return found
      }
    }
  }
  return ''
}

const PROCEDURE = /^(?:AGENTS\.md|CLAUDE\.md|\.agents\/|\.claude\/|docs\/codex\/|plugins\/)/
const ABOUT_ERASING = /삭제|백업|복구 (?:기록|사본)/

/** 그 행동 앞에서 고를 수 있는 쪽. 사람이 정한 것에, 자료를 지울 때는 지우기와 복구를 다룬 쪽을, 그 밖에는 이 저장소의 개발 절차를 더한다.
 * 화면과 제품을 설명한 쪽은 낱말이 겹쳐도 셸의 행동에 걸리지 않는다. */
export const majorPages = (kind, pages) => pages.filter(page => decidedByUser(page) || (kind === WIKI_DATA || kind === DESK_DATA
  ? ABOUT_ERASING.test(`${page.title} ${page.readWhen}`) : page.sources?.some(source => PROCEDURE.test(source.path))))

/** 쪽을 고르는 말. 명령의 글자는 보내지 않는다. */
export const majorWork = kind => `터미널 명령으로 곧 하려는 일: ${kind}. 이 일을 하기 직전에 지켜야 할 규칙이나 사람이 정한 조건이 적힌 글을 고른다. 낱말만 겹치는 글은 고르지 않는다.`
