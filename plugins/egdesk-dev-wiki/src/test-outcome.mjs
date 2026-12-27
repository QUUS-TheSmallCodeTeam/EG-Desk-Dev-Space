// PreToolUse에서 보인 요청만 분류한다. 셸을 실행하거나 변수와 파일 패턴을 펼치지 않는다.
import path from 'node:path'
import { locateFile } from './readers.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'

// 명령 구분자는 인용 밖에서만 유효하다. 치환·이스케이프 결과는 입력에
// 허용하지 않는 NUL로 표시해 파일이나 실행 이름과 일치하지 않게 한다.
function* commands(text) {
  let words = [], word = '', quote = '', started = false, redirected = false
  for (let i = 0; i <= text.length; i++) {
    const c = text[i] ?? '\n'
    if (c === '$' && text[i + 1] === '(' && quote !== "'") {
      const end = text.indexOf(')', i + 2)
      if (end < 0 || /[('"\\\x60\n]/.test(text.slice(i + 2, end))) return
      i = end
      word += '\0'
      started = true
    } else if (c === '\x60' && quote !== "'") {
      return
    } else if (c === '\\' && quote !== "'") {
      const next = text[++i]
      if (!next) return
      if (next !== '\n') {
        word += next === ' ' ? ' ' : '\0'
        started = true
      }
    } else if (quote) {
      if (c === quote) quote = ''
      else if (quote === "'" && c === '$') word += '\0'
      else word += c
    } else if (c === '"' || c === "'") {
      quote = c
      started = true
    } else if (c === '#' && !started) {
      const end = text.indexOf('\n', i)
      i = (end < 0 ? text.length : end) - 1
    } else if (/[ \t\r\n;&|<>]/.test(c)) {
      if (started && !redirected) words.push(word)
      word = ''
      started = false
      if (c === '<' || c === '>') {
        if (text[i + 1] === '<' || text[i + 1] === '(') return
        if (text[i + 1] === '&') i++
        redirected = true
      } else if (/[;&|\n]/.test(c)) {
        if (words.length) yield words
        words = []
        redirected = false
      }
    } else if (c === '(' || c === ')') {
      return
    } else {
      word += c
      started = true
    }
  }
}

const nodeValues = new Set([
  '-r', '-C', '--require', '--import', '--loader', '--experimental-loader', '--conditions', '--env-file',
  '--max-old-space-size', '--stack-trace-limit', '--trace-event-categories', '--diagnostic-dir',
  '--test-concurrency', '--test-timeout', '--test-name-pattern', '--test-skip-pattern', '--test-reporter',
  '--test-reporter-destination', '--test-shard', '--test-isolation', '--test-coverage-include',
  '--test-coverage-exclude', '--test-coverage-lines', '--test-coverage-branches', '--test-coverage-functions',
])
const nodeFlag = /^--(?:no-warnings|enable-source-maps|experimental-sqlite|experimental-test-coverage|watch|test-only|test-force-exit|test-update-snapshots)$/

// 스크립트에 넘긴 --test와 옵션값으로 쓴 시험 파일 이름은 대상이 아니다.
function nodeTests(words, i) {
  let test = false
  for (; i < words.length && words[i].startsWith('-'); i++) {
    const flag = words[i]
    if (flag === '--test') test = true
    else if (flag === '--') {
      i++
      break
    } else if (nodeValues.has(flag)) i++
    else if (!nodeFlag.test(flag) && !nodeValues.has(flag.split('=', 1)[0])) return test ? [] : null
  }
  if (!test) return null
  const targets = []
  for (; i < words.length && !words[i].startsWith('-'); i++) {
    if (/\.test\.[cm]?js$/.test(words[i])) targets.push(words[i])
  }
  return targets
}

const safePath = value => value.length <= 500 && /^[\p{L}\p{M}\p{N}_./+-]+$/u.test(value)
  && scrubPersonal(value) === value && !containsSecret(value)

function relativeTest(file, cwd, root) {
  if (!cwd || !root || file.length > 500) return
  if (!path.isAbsolute(cwd) || !path.isAbsolute(root)) return
  const relative = path.relative(root, path.resolve(cwd, file))
  if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return
  // 원래 인자를 대조해야 link/..를 먼저 접어 다른 작업 폴더로 오인하지 않는다.
  const input = file.startsWith(root + path.sep) ? file.slice(root.length + 1) : file
  if (!safePath(input) || input.split('/').length > 48) return
  const located = locateFile(file, cwd)
  if (located.known && located.root === root && located.path === relative.normalize('NFC') && safePath(located.path)) return located.path
}

/** 파일을 특정할 수 없는 전체 시험이나 스크립트 호출도 요청으로는 남긴다. */
export function testRequest(command, cwd, root) {
  const files = new Set()
  let requested = false, candidates = 0
  if (typeof command !== 'string' || command.length > 20_000 || command.includes('\0')) return { requested, files: [] }
  for (const words of commands(command)) {
    let i = 0, at = cwd
    while (/^(?:sudo|env|time|command|nohup)$|^[a-zA-Z_]\w*=/.test(words[i])) {
      if (words[i++] === 'env' && /^(?:-C|--chdir)(?:=|$)/.test(words[i])) {
        at = null
        i += words[i].includes('=') ? 1 : 2
      }
    }
    const exe = words[i++]
    if (!exe || exe.length > 500 || /[\0*?\[\];&|]/.test(exe)) continue
    if (/^(?:cd|pushd|popd|chdir|source|\.)$/.test(exe)) {
      cwd = null
      continue
    }
    let targets
    if (/^(?:.*\/)?node$/.test(exe) || (exe.includes('NODE') && /^\$(?:\w+|\{\w+\})$/.test(exe))) {
      targets = nodeTests(words, i)
    } else if (/^(?:.*\/)?python(?:3(?:\.\d+)?)?$/.test(exe)) {
      while (/^-[BIu]+$/.test(words[i])) i++
      if (/(?:^|\/)test_\w+\.py$/.test(words[i])) targets = [words[i]]
    } else if (/^(?:npm|pnpm|yarn)$/.test(exe)) {
      if (words[i] === 'run') i++
      if (words[i] === 'test') targets = []
    } else if (exe === 'cargo' && words[i] === 'test') targets = []
    if (!targets) continue
    requested = true
    for (const file of targets) {
      if (++candidates > 40) break
      try {
        const relative = relativeTest(file, at, root)
        if (relative) files.add(relative)
      } catch { /* 경로가 사라져도 요청과 다른 파일은 남긴다. */ }
    }
  }
  return { requested, files: [...files] }
}
