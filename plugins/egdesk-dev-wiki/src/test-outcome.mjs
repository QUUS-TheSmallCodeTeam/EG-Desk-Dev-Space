// PreToolUse에서 보인 요청만 분류한다. 셸을 돌리거나 파일 패턴을 펼치지 않는다.
// 어느 폴더에서 무엇이 도는지는 병합 차례와 같은 판독기가 읽고, 여기서는 그 가운데 시험만 고른다.
import fs from 'node:fs'
import path from 'node:path'
import { locateFile } from './readers.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { HOLE, shellCommands } from './team-shell.mjs'

const nodeValues = new Set([
  '-r', '-C', '--require', '--import', '--loader', '--experimental-loader', '--conditions', '--env-file',
  '--max-old-space-size', '--stack-trace-limit', '--trace-event-categories', '--diagnostic-dir',
  '--test-concurrency', '--test-timeout', '--test-name-pattern', '--test-skip-pattern', '--test-reporter',
  '--test-reporter-destination', '--test-shard', '--test-isolation', '--test-coverage-include',
  '--test-coverage-exclude', '--test-coverage-lines', '--test-coverage-branches', '--test-coverage-functions',
])
const nodeFlag = /^--(?:no-warnings|enable-source-maps|experimental-sqlite|experimental-test-coverage|watch|test-only|test-force-exit|test-update-snapshots)$/
// 뒤에 적힌 명령을 돌리지 않고 보여 주거나 찾기만 하는 것들. 모르는 프로그램은 뒤의 명령을 부르는 것으로 본다.
const MENTIONS = new Set(('echo printf cat tee grep egrep fgrep rg ag ack sed awk git gh which whereis type man ls stat file head tail less more wc diff cmp ' +
  'sort uniq jq touch rm cp mv ln mkdir chmod open code kill pkill pgrep ps lsof test [ [[ true false : read alias unset trap source .').split(' '))
const PYTHON = /^python(?:3(?:\.\d+)?)?$/, SCRIPTS = /^(?:npm|pnpm|yarn|bun)$/, SHELL = /^(?:bash|sh|zsh)$/, RUNNER = /^(?:pytest|vitest|jest|mocha|ava|ctest|tox|nox)$/
const TOOL = /^(?:cargo|go|swift|deno|dotnet|mvn|gradlew?|xcodebuild|playwright|make|just|rake|turbo|nx)$/
const TASK = /(?:^|[^a-z])(?:tests?|specs?)(?![a-z])/i, MAKE_TASK = /(?:^|[^a-z])(?:tests?|specs?|check)(?![a-z])/i
// 이름으로 시험인 줄 아는 스크립트. edit-tests.py나 check.py처럼 시험을 돌리지 않는 것이 많아 좁게 본다.
const RUNS_TESTS = /^run[-_]?(?:\w+[-_])*tests?(?![a-z])/i
const NODE_TEST = /^[^\0*?[\]{}]+\.test\.[cm]?js$/, PYTHON_TEST = /^(?:[^\0*?[\]{}]*\/)?test_\w+\.py$/
const WRITTEN = /--test\b|\.test\.[cm]?js\b|\bpytest\b|\btest_\w+\.py\b|\b(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b/
// 파이썬이나 node로 쓴 글이 시험을 부르는 자리. 명령을 적어 두기만 한 문장과 가르려고 인자로 따로 적었거나 부르는 말과 한 줄에 있는 것만 본다.
const CALLS = /(['"`])(?:--test|pytest|vitest)\1|(?:system|run|call|output|Popen|exec\w*|spawn\w*)\([^\n]*(?:\s--test(?![-\w])|\bpytest\b|\bnpm (?:run )?test\b)/
const UNKNOWN = { files: [], open: true }

const base = word => word.split('/').at(-1)
/** 셸이 펼치는 {a,b}를 펼친 낱말들. */
const braced = word => {
  const [, before, choices, after] = /^([^{}]*)\{([^{}]*,[^{}]*)\}([^{}]*)$/.exec(word) ?? []
  return choices === undefined ? [word] : choices.split(',').map(choice => before + choice + after)
}
const known = name => name === 'node' || [PYTHON, SCRIPTS, SHELL, RUNNER, TOOL].some(kind => kind.test(name)) || /^(?:npx|bunx)$/.test(name)

/** 줄을 세우거나 시간을 재는 도구처럼 다른 명령을 감싸 부른 자리에서, 안쪽 명령의 시험을 찾는다. */
function inside(words) {
  let calls = null
  for (let i = 0; i < words.length; i++) {
    const found = words[i] === HOLE ? words.includes('--test', i) && nodeTests(words.slice(i + 1)) : known(base(words[i])) && testsIn(words.slice(i))
    if (found && !found.calls) return found
    calls ??= found || null
  }
  return calls
}

// 스크립트에 넘긴 --test와 옵션값으로 쓴 시험 파일 이름은 대상이 아니다.
function nodeTests(words) {
  let test = false, i = 0
  for (; i < words.length && words[i].startsWith('-'); i++) {
    const flag = words[i]
    if (flag === '--test') test = true
    else if (flag === '--') {
      i++
      break
    } else if (nodeValues.has(flag)) i++
    else if (!nodeFlag.test(flag) && !nodeValues.has(flag.split('=', 1)[0])) return test ? UNKNOWN : null
  }
  if (!test) return scriptTests(words.slice(i), NODE_TEST)
  const end = words.findIndex((word, at) => at >= i && word.startsWith('-'))
  const targets = words.slice(i, end < 0 ? words.length : end).flatMap(braced)
  const files = targets.filter(target => NODE_TEST.test(target))
  return { files, open: !files.length || files.length < targets.length }
}

/** node나 python에 준 스크립트. 시험 파일이면 그 시험이고, 뒤의 명령을 감싼 것일 수 있다. 둘 다 아니면 스크립트의 글을 봐야 안다(calls). */
function scriptTests([script, ...rest], file) {
  if (!script || script.startsWith('-')) return null
  if (file.test(script)) return { files: [script], open: false }
  const inner = RUNS_TESTS.test(base(script)) ? UNKNOWN : inside(rest)
  return inner && !inner.calls ? inner : { calls: [script, ...(inner?.calls ?? [])], args: rest }
}

function pythonFiles(words) {
  const files = words.flatMap(braced).map(word => word.split('::', 1)[0]).filter(word => PYTHON_TEST.test(word))
  return { files, open: !files.length }
}

/** 낱말로 나눈 명령 하나가 돌리는 시험. 시험이 아니면 null, 어느 파일인지 모르면 open, 셸에 준 글이나 스크립트면 그것과 넘긴 말을 준다. */
function testsIn([program, ...args]) {
  const name = base(program)
  if (MENTIONS.has(name) || /[*?[\]]/.test(program)) return null
  if (name === 'node') return nodeTests(args)
  if (name === HOLE) return nodeTests(args) ?? (args.some(arg => NODE_TEST.test(arg) || PYTHON_TEST.test(arg)) ? UNKNOWN : null)
  if (name === 'eval') return { source: args.join(' '), args: [] }
  if (PYTHON.test(name)) {
    const at = args.findIndex(arg => !/^-[BIEsSuqvO]+$/.test(arg))
    if (args[at] === '-m') return /^(?:pytest|unittest)$/.test(args[at + 1] ?? '') ? pythonFiles(args.slice(at + 2)) : null
    return at < 0 ? null : scriptTests(args.slice(at), PYTHON_TEST)
  }
  if (RUNNER.test(name)) return pythonFiles(args)
  const rest = args.filter((arg, at) => !arg.startsWith('-') && !/^(?:-[CFw]|--(?:prefix|dir|cwd|filter|workspace))$/.test(args[at - 1] ?? ''))
  if (name === 'npx' || name === 'bunx') return rest.length ? testsIn(rest) : null
  if (SCRIPTS.test(name)) {
    if (/^(?:run|run-script)$/.test(rest[0])) return TASK.test(rest[1] ?? '') ? UNKNOWN : null
    if (/^(?:exec|x|dlx)$/.test(rest[0])) return rest[1] ? testsIn(rest.slice(1)) : null
    return /^(?:t|tst|it|cit)$|^test(?:$|:)/.test(rest[0] ?? '') ? UNKNOWN : null
  }
  if (TOOL.test(name)) return rest.some(arg => (/^(?:make|just|rake|turbo|nx)$/.test(name) ? MAKE_TASK : /^(?:nex)?test$/).test(arg)) ? UNKNOWN : null
  if (SHELL.test(name)) {
    const code = args.findIndex(arg => /^-[a-z]*c$/.test(arg)), at = code < 0 ? args.findIndex(arg => !arg.startsWith('-')) : code + 1
    return args[at] === undefined ? null : { [code < 0 ? 'script' : 'source']: args[at], args: args.slice(at + 1) }
  }
  if (/\.(?:sh|bash|zsh|command)$/.test(name)) return { script: program, args }
  return inside(args)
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

const realFolder = dir => { try { return fs.realpathSync(dir) } catch { return dir } }
/** 스크립트의 글을 주는 함수. 같은 명령에서 만들어 바로 돌리는 스크립트는 아직 디스크에 없으므로 명령에 적힌 글을 준다. */
export function scriptTexts(parts) {
  const made = new Map()
  for (const { words, dir, input, outs = [] } of parts) if (input !== undefined) {
    for (const out of base(words[0]) === 'tee' ? [...outs, ...words.slice(1)] : outs) made.set(path.resolve(dir ?? '/', out), input)
  }
  return file => {
    if (made.has(file)) return made.get(file)
    try {
      const stat = fs.statSync(file)
      return stat.isFile() && stat.size <= 65_536 ? fs.readFileSync(file, 'utf8') : null
    } catch { return null }
  }
}

/** 요청한 시험의 파일. 파일을 특정할 수 없는 전체 시험이나 스크립트 호출이 섞였으면 open이다. 이미 나눈 명령(parts)에서 하나(only)만 볼 수도 있다. */
export function testRequest(command, cwd, root, home = process.env.HOME, { parts, only } = {}) {
  const files = new Set()
  let requested = false, open = false, candidates = 0
  const read = (source, dir, depth, given) => {
    const all = (depth === 0 && parts) || shellCommands(source, { dir, home }), textOf = scriptTexts(all)
    for (const { words, dir: at, input = '' } of depth === 0 && only ? [only] : all) {
      const handed = words.some(word => word.includes(HOLE)) ? given : []
      const place = name => name && !name.includes(HOLE) && (at || path.isAbsolute(name)) ? path.resolve(at ?? '/', name) : null
      let found = testsIn(words)
      if (found?.calls || (!found && (PYTHON.test(base(words[0])) || base(words[0]) === 'node' || words[0] === HOLE))) {
        // 시험을 부르는 스크립트에 넘긴 시험 파일은 돌린 것이고, 넘긴 것이 없으면 무엇을 돌렸는지 모른다.
        const texts = found ? found.calls.map(place).map(file => file && textOf(file)) : [input, ...words.slice(1)]
        const names = (found?.args ?? []).flatMap(braced).filter(word => NODE_TEST.test(word) || PYTHON_TEST.test(word))
        found = texts.some(text => text && CALLS.test(text)) ? { files: names, open: !names.length, handed: true } : null
      }
      if (found && !found.files) {
        const file = place(found.script)
        const text = found.source ?? (file && textOf(file))
        if (text && depth < 3) read(text, at, depth + 1, [...found.args, ...handed])
        // 읽지 못한 스크립트는 이름이나 이 명령에 시험이 적혀 있을 때만 돌린 것으로 남긴다.
        found = !text && (RUNS_TESTS.test(base(found.script ?? '')) || WRITTEN.test(command)) ? UNKNOWN : null
      }
      if (!found) continue
      // 스크립트가 "$@"로 받아 돌린 시험은 그 스크립트에 넘긴 시험 파일이다.
      const named = found.open ? handed.flatMap(braced).filter(word => /\.test\.[cm]?js$|(?:^|\/)test_\w+\.py$/.test(word)) : []
      if (named.length) found = { files: [...found.files, ...named], open: named.some(word => !NODE_TEST.test(word) && !PYTHON_TEST.test(word)), handed: true }
      requested = true
      const before = files.size
      let same = false
      for (const file of found.files) {
        if (++candidates > 40) break
        // 스크립트가 폴더를 붙여 돌리는 이름은 여기서 찾을 수 없다. 엉뚱한 자리의 시험으로 적지 않는다.
        if (found.handed && !fs.existsSync(path.resolve(at ?? '/', file))) { open = true; continue }
        try {
          const relative = relativeTest(file, at && realFolder(at), root)
          if (relative && files.has(relative)) same = true
          if (relative) files.add(relative)
        } catch { /* 경로가 사라져도 요청과 다른 파일은 남긴다. */ }
      }
      if (found.open || (files.size === before && !same)) open = true
    }
  }
  if (typeof command === 'string' && command.length <= 32_768 && !command.includes('\0')) read(command, path.isAbsolute(cwd ?? '') ? cwd : null, 0, [])
  return { requested, files: [...files], open }
}
