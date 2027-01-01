// 커밋 바로 앞과 답을 끝낼 때, 새로 쓴 글에 쓰는 쪽의 지시나 스스로 매긴 평가가 섞였는지 결정 모델에 한 번 묻는다.
// 고칠 때마다 묻지 않고, 한 대화에서 같은 글을 다시 묻거나 알리지 않는다. 결정 모델이 꺼졌거나 늦으면 "TODO:"처럼 모양이 뻔한 메모만 글자로 찾아 알린다.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { forModel } from './conversation.mjs'
import { isDoc, leftoverNote } from './reader-copy-review.mjs'
import { KOREAN, readByPeople, shown } from './reader-first.mjs'
import { locateFile } from './readers.mjs'
import { containsSecret } from './sanitizer.mjs'

const WRITING = ['md', 'mdx', 'txt', 'rst', 'html', 'htm', 'xhtml', 'ftl', 'properties', 'jsx', 'tsx'].map(type => '*.' + type)
  .concat(['JS', 'resources'].map(folder => 'apps/firefox-ui-demo/overlay/' + folder))
const MOST = { bytes: 256 * 1024, around: 8 * 1024 * 1024, before: 6, chars: 400, sentences: 40, questions: 4, told: 2 }
// 지어낸 글과 실제 커밋의 글로 정한 문턱. 맞게 짚은 것 가운데 가장 낮은 값이 0.641이었다.
const FLOOR = 0.6
const sentences = new Intl.Segmenter('ko', { granularity: 'sentence' })
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
// 같은 명령에서 담는 파일은 훅이 돌 때 아직 담기지 않았다.
const addsNow = /\bgit\b[^;&|\n]*\sadd\s|\bcommit\b[^;&|\n]*\s(?:-[a-z]*[aio][a-z]*|--(?:all|include|only|patch)?)(?=\s|$)/

/** 저장소를 읽기만 한다. 답 점검과 나란히 도는 동안 서로 기다리게 하지 않는다. */
const git = (root, ...args) => new Promise(resolve => {
  execFile('git', ['--no-optional-locks', '-C', root, '-c', 'core.quotePath=false', ...args, '--', ...WRITING],
    { encoding: 'utf8', timeout: 900, maxBuffer: 4 * 1024 * 1024 }, (error, text) => resolve(error ? '' : text))
})

function readText(file, most = MOST.bytes) {
  try {
    const info = fs.lstatSync(file)
    return info.isFile() && info.size <= most ? fs.readFileSync(file, 'utf8') : ''
  } catch { return '' }
}

/** 덧붙은 줄과 그 줄 번호, 빠진 줄. 머리에 적힌 줄 수만큼만 읽어, 글이 머리와 닮아도 헷갈리지 않는다. */
function changed(diff) {
  const lines = []
  let file = '', line = 0, minus = 0, plus = 0
  for (const text of diff.split('\n')) {
    if (minus && text.startsWith('-')) {
      lines.push({ file, text: text.slice(1), gone: true })
      minus--
    } else if (plus && text.startsWith('+')) {
      lines.push({ file, line: line++, text: text.slice(1) })
      plus--
    } else if (text.startsWith('+++ ')) file = /^\+\+\+ b\/([^\t]+)/.exec(text)?.[1] ?? ''
    else if (text.startsWith('@@ ')) {
      const [, before = 1, from = 0, after = 1] = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))?/.exec(text) ?? [];
      [minus, line, plus] = [before, from, after].map(Number)
    }
  }
  return lines
}

async function newLines(root, staged) {
  const [diff, untracked] = await Promise.all([
    git(root, 'diff', ...(staged ? ['--cached'] : []), 'HEAD', '-U0', '-M', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'),
    staged ? '' : git(root, 'ls-files', '-o', '--exclude-standard', '-z'),
  ])
  return [...changed(diff), ...untracked.split('\0').filter(Boolean)
    .flatMap(file => readText(path.join(root, file)).split('\n').map((text, i) => ({ file, line: i + 1, text })))]
}

/** 문서에서 코드, 인용, 주석에 든 줄. 독자에게 하는 말이 아니다. */
function asides(text) {
  const inside = new Set()
  let fence = '', comment = false
  for (const [i, line] of text.split('\n').entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence || mark || comment || /^\s*(?:>|<!--)/.test(line)) inside.add(i + 1)
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) fence = fence ? '' : mark
    else if (!fence && (comment || /^\s*<!--/.test(line))) comment = !line.includes('-->')
  }
  return inside
}

/** 그 줄에서 사람에게 보이는 글. 화면 코드에서는 따옴표와 태그 사이의 글만 보고, 잘린 코드 조각은 버린다. */
function visible(line, file) {
  if (isDoc(file)) return [line]
  const quoted = [...line.replace(/(^|\s)\/\/ .*$/, '').matchAll(/(["'`])((?:\\.|(?!\1).)*)\1|>([^<>]+)</g)].map(([, , text, inTag]) => text ?? inTag)
  const texts = /\.[cm]?js$/i.test(file) || quoted.some(text => KOREAN.test(text)) ? quoted : [line.replace(/<[^>]*>/g, ' ').replace(/^\s*[\w.-]+\s*=/, '')]
  return texts.map(text => text.replace(/\$\{[^{}]*\}/g, '○')).filter(text => KOREAN.test(text) && !/[{}]|=>|===|&&|\|\|/.test(text))
}

/** 그 줄에서 사람에게 하는 말을 문장으로 나눈다. 비밀값이 든 줄은 통째로 뺀다. */
function sentencesIn({ file, line, text }, aside) {
  if (aside.has(line) || !shown(text, file) || containsSecret(text)) return []
  return visible(text, file).flatMap(part => [...sentences.segment(part.trim())])
    .map(({ segment }) => ({ file, line, text: segment.trim() })).filter(({ text }) => /[가-힣A-Za-z]{2}/.test(text))
}

/** 새 글이 적을 때 함께 보낼 바로 앞의 글. 한 문장만 보내면 무엇에 대한 글인지 몰라 놓친다. */
function justBefore(whole, file, line, fresh, aside) {
  const found = []
  for (let at = line - 1; at > Math.max(0, line - 200) && found.length < MOST.before; at--) {
    if (!fresh.has(at)) found.unshift(...sentencesIn({ file, line: at, text: whole[at - 1] ?? '' }, aside))
  }
  return found.slice(-MOST.before).map(row => ({ ...row, old: true }))
}

/** 이 커밋에 담길 파일인지. 담을 파일을 적은 명령이면 적힌 것만 본다. */
function inCommit(command, root, cwd) {
  const named = [...command.matchAll(/\bgit\b[^;&|\n]*?\sadd\s+([^;&|\n]+)/g)].flatMap(([, list]) => list.split(/\s+/))
    .map(name => name.replace(/^['"]|['"]$/g, '').replace(/\/$/, '')).filter(name => name && !name.startsWith('-'))
  return file => !named.length || named.some(name => {
    const [whole, at] = [path.join(root, file) + '/', path.resolve(cwd, name) + '/']
    return whole.startsWith(at) || whole.includes('/' + name + '/')
  })
}

/**
 * 새로 쓴 글에서 독자에게 할 말이 아닌 듯한 문장을 알리는 글. 없으면 빈 글이다.
 * command를 주면 그 커밋에 담길 글을, files를 주면 그 파일의 아직 커밋하지 않은 글을 본다.
 */
export async function newCopyNote({ store, delivery, root, cwd }, { decider, until, command = '', files = null }) {
  if (!delivery.recording || (files && !files.length)) return ''
  const away = /(?:^|[;&|\n]\s*)(?:cd|git\s+-C)\s+(['"]?)(\/[^'"\s;&|]+)\1/.exec(command)?.[2]
  if (away && locateFile(path.join(away, 'README.md'), cwd).root !== root) return ''
  const wanted = files ? file => files.includes(file) : inCommit(command, root, cwd)
  const agentKey = '#new-copy:' + store.rootKey
  const known = new Set(store.deliveries(delivery.sessionId, agentKey).map(({ key }) => key))
  const rows = []
  const asked = []
  const plain = []
  for (const [file, lines] of Map.groupBy(await newLines(root, !files && !addsNow.test(command)), ({ file }) => file)) {
    if (!file || !wanted(file) || !readByPeople(path.join(root, file), root)) continue
    const text = readText(path.join(root, file), MOST.around)
    const aside = isDoc(file) ? asides(text) : new Set()
    const gone = new Set(lines.filter(row => row.gone).flatMap(row => sentencesIn(row, new Set())).map(({ text }) => text))
    // 한 줄에 여러 문장이 든 문서가 많다. 고친 줄에 그대로 남은 문장은 앞서 있던 글이다.
    const said = lines.filter(row => !row.gone).flatMap(row => sentencesIn(row, aside)).map(row => ({ ...row, old: gone.has(row.text) }))
    const fresh = said.filter(({ old, text }) => !old && !known.has('told:' + digest(file, text)))
    plain.push(...fresh.filter(({ text }) => leftoverNote(text)))
    if (!decider) continue
    const key = 'asked:' + digest(file, said.filter(({ old }) => !old).map(({ text }) => text))
    if (!fresh.length || known.has(key)) continue
    asked.push(key)
    if (fresh.length < 8) rows.push(...justBefore(text.split('\n'), file, said[0].line, new Set(lines.map(({ line }) => line)), aside))
    rows.push(...said.filter(row => row.old || fresh.includes(row)))
  }
  const groups = Array.from({ length: Math.min(MOST.questions, Math.ceil(rows.length / MOST.sentences)) }, (_, i) => rows.slice(i * MOST.sentences, (i + 1) * MOST.sentences))
  // 사람의 말은 보내지 않는다. 글만 보내 그 글이 독자에게 하는 말인지 묻는다.
  const ask = group => decider.reviewAnswer({ latestMessage: 'Write this text for its readers.',
    paragraphs: group.map(({ text }) => forModel(text, MOST.chars).trim() || '[생략]'), rules: [], earlierMessages: [],
    background: { tasks: 0, crons: 0, delegated: 0 }, at: new Date().toISOString(), terms: [], until })
  const answers = []
  // 앱은 모든 대화의 물음을 한꺼번에 여섯 개까지만 받는다. 둘씩 보내 다른 대화의 자리를 남긴다.
  for (let i = 0; i < groups.length; i += 2) answers.push(...await Promise.all(groups.slice(i, i + 2).map(ask)))
  if (answers.some(answer => answer?.findings)) for (const key of asked) delivery.once(key, { agentKey })
  const found = [...new Set([...plain, ...answers.flatMap((answer, i) => (answer?.findings ?? []).filter(({ kind, probability }) => kind === 'draft' && probability >= FLOOR)
    .flatMap(({ sentence }) => groups[i][sentence - 1] ?? []))])].filter(({ old }) => !old).slice(0, MOST.told)
    .filter(({ file, text }) => delivery.once('told:' + digest(file, text), { agentKey }))
  return found.length ? ['새로 쓴 글에 독자가 볼 필요 없는 말이 섞인 것 같습니다.',
    ...found.map(({ file, line, text }) => `- ${file} ${line}번째 줄: “${text.length > 120 ? text.slice(0, 119) + '…' : text}”`),
    '쓰는 쪽의 지시나 스스로 매긴 평가면 빼고, 독자에게 필요한 말이면 그대로 두세요.'].join('\n') : ''
}
