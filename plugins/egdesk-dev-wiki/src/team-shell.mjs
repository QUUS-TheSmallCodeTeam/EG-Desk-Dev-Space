// 셸을 돌리거나 값을 펼치지 않고, 실행될 명령과 그 명령이 도는 폴더를 읽는다.
// 모르는 것은 모른다고 남긴다. 어느 쪽으로 볼지는 부르는 쪽이 정한다.
import path from 'node:path'

const LIMIT = 32768
/** 돌려 봐야 아는 자리(변수, 명령 치환). */
export const HOLE = '\0'
const variable = /\u0001(\w+)\u0002/gu
const name = /[A-Za-z_]\w*/uy
const assignment = /^([A-Za-z_]\w*)\+?=/u
const RESERVED = ['if', 'then', 'elif', 'else', 'do', 'while', 'until', '{', '!']
// 묶음 안의 명령은 돌지 않았을 수도 있다. 여는 말과 닫는 말을 세어 가린다.
const OPENING = ['if', 'while', 'until', 'for', 'case', 'select', '{']
const CLOSING = ['fi', 'done', 'esac', '}']
// 뒤의 명령을 그대로 부르는 것들. 값은 뒤에 말이 하나 더 붙는 짧은 옵션이다.
const CARRIERS = { env: 'uCSP', sudo: 'ugpCThrtD', time: 'fo', nohup: '', caffeinate: 'tw', nice: 'n', timeout: 'sk', gtimeout: 'sk', command: '', exec: 'a', builtin: '' }
const SHELLS = ['bash', 'sh', 'zsh']
const unreadable = Symbol('unreadable')
const stop = () => { throw unreadable }

function parse(source) {
  let i = 0
  const waiting = [] // 본문을 기다리는 here-doc

  function bodies() {
    for (const { item, end, tabs } of waiting.splice(0)) {
      const lines = []
      while (i < source.length) {
        const next = source.indexOf('\n', i)
        const raw = source.slice(i, next < 0 ? source.length : next)
        const line = tabs ? raw.replace(/^\t+/u, '') : raw
        i = next < 0 ? source.length : next + 1
        if (line === end) break
        lines.push(line)
      }
      item.input = lines.join('\n')
    }
  }

  // from부터 닫는 짝까지. 안의 따옴표는 건너뛴다.
  function pair(from, open, close) {
    let depth = 1
    for (let at = from; at < source.length; at++) {
      const c = source[at]
      if (c === '\\') at++
      else if (c === "'" || c === '"') {
        at = source.indexOf(c, at + 1)
        if (at < 0) stop()
      } else if (c === open) depth++
      else if (c === close && !--depth) return at
    }
    return stop()
  }

  function backtick(add, subs) {
    let text = ''
    for (i++; source[i] !== '`'; i++) {
      if (source[i] === '\\' && /[`\\$]/u.test(source[i + 1] ?? '')) i++
      if (i >= source.length) stop()
      text += source[i]
    }
    i++
    subs.push(parse(text))
    add(HOLE)
  }

  function expand(add, subs, quoting = false) {
    const next = source[i + 1] ?? ''
    if (next === '(' && source[i + 2] === '(') {
      i = pair(i + 2, '(', ')') + 1
      add(HOLE)
    } else if (next === '(') {
      i += 2
      subs.push(list(true))
      add(HOLE)
    } else if (next === '{') {
      const end = pair(i + 2, '{', '}')
      const key = source.slice(i + 2, end)
      add(/^[A-Za-z_]\w*$/u.test(key) ? '\u0001' + key + '\u0002' : HOLE)
      i = end + 1
    } else if (/[A-Za-z_]/u.test(next)) {
      name.lastIndex = i + 1
      const [key] = name.exec(source)
      add('\u0001' + key + '\u0002')
      i += key.length + 1
    } else if (/[0-9@*#?$!-]/u.test(next)) {
      add(HOLE)
      i += 2
    } else if (!quoting && next === "'") {
      for (i += 2; source[i] !== "'"; i++) {
        if (source[i] === '\\') i++
        if (i >= source.length) stop()
        add(source[i])
      }
      i++
    } else {
      if (quoting || next !== '"') add('$') // $"…"는 보통 큰따옴표와 같다.
      i++
    }
  }

  function quoted(add, subs) {
    for (;;) {
      const c = source[i]
      if (c === undefined) stop()
      if (c === '"') return void i++
      if (c === '\\') {
        const next = source[i + 1]
        if (next === undefined) stop()
        if (next !== '\n') add(/["\\$`]/u.test(next) ? next : c + next)
        i += 2
      } else if (c === '$') expand(add, subs, true)
      else if (c === '`') backtick(add, subs)
      else { add(c); i++ }
    }
  }

  function list(nested) {
    const items = []
    let item = { words: [], subs: [] }, word = null, bare = true, target = false
    const add = text => { word = (word ?? '') + text }
    const push = () => {
      if (word !== null && !target) item.words.push(word)
      if (target === 'out' && word !== null && !/^\d+$/u.test(word)) (item.outs ??= []).push(word)
      if (word !== null) target = false
      word = null
      bare = true
    }
    const end = op => {
      push()
      target = false
      if (!item.words.length && !item.subs.length && !item.group) return
      items.push(Object.assign(item, { op }))
      item = { words: [], subs: [] }
    }
    const redirect = () => {
      if (bare && /^\d+$/u.test(word ?? '')) word = null // 2>&1의 2는 낱말이 아니라 파일 번호다.
      else push()
      const [op] = /^(?:&>>?|<<<|<<-?|<[>&(]|>[>&|(]|[<>])/u.exec(source.slice(i, i + 3))
      i += op.length
      if (op.endsWith('(')) {
        item.subs.push(list(true))
        add(HOLE)
        bare = false
      } else if (op === '<<' || op === '<<-') {
        while (source[i] === ' ' || source[i] === '\t') i++
        let close = ''
        while (i < source.length && !/[\s;&|<>()]/u.test(source[i])) {
          const c = source[i++]
          if (c === "'" || c === '"') {
            const next = source.indexOf(c, i)
            if (next < 0) stop()
            close += source.slice(i, next)
            i = next + 1
          } else close += c === '\\' ? source[i++] ?? '' : c
        }
        waiting.push({ item, end: close, tabs: op === '<<-' })
      } else target = op.includes('>') ? 'out' : 'in'
    }
    while (i < source.length) {
      const c = source[i]
      if (c === '\\') {
        const next = source[i + 1]
        if (next === undefined) stop()
        if (next !== '\n') { add(next); bare = false }
        i += 2
      } else if (c === "'") {
        const next = source.indexOf("'", i + 1)
        if (next < 0) stop()
        add(source.slice(i + 1, next))
        bare = false
        i = next + 1
      } else if (c === '"') {
        i++
        add('')
        bare = false
        quoted(add, item.subs)
      } else if (c === '$' || c === '`') {
        bare = false
        if (c === '$') expand(add, item.subs)
        else backtick(add, item.subs)
      } else if (c === '#' && word === null) {
        while (i < source.length && source[i] !== '\n') i++
      } else if (c === '\n') {
        i++
        end(';')
        bodies()
      } else if (/\s/u.test(c)) {
        i++
        push()
      } else if (c === '<' || c === '>' || (c === '&' && source[i + 1] === '>')) redirect()
      else if (';&|'.includes(c)) {
        const [op] = /^(?:&&|\|\||\|&|;;?&?|[&|])/u.exec(source.slice(i, i + 3))
        i += op.length
        end(op[0] === ';' ? ';' : op === '|&' ? '|' : op)
      } else if (c === '(') {
        i++
        if (/^\w+\+?=$/u.test(word ?? '')) { list(true); add(HOLE) } // 배열
        else if (word === null && item.words.every(before => before === 'time' || before === '-p' || RESERVED.includes(before))) item.group = list(true) // do ( … ), if ( … )도 묶음이다.
        else { list(true); item.words = []; word = null } // 함수 이름 뒤의 ()
      } else if (c === ')') {
        i++
        end(';')
        if (nested) return items
      } else if (c === '~' && (word === null || /^\w+=$/u.test(word))) {
        i++
        add(/[^/\s;&|)]/u.test(source[i] ?? '') ? HOLE : '\u0001HOME\u0002') // ~이름은 남의 홈이다.
      } else { add(c); i++ }
    }
    if (nested) stop()
    end(';')
    return items
  }

  return list(false)
}

const quits = item => ['exit', 'return', 'false'].includes(item?.words[0]) && item.words[1] !== '0'
const copy = state => ({ ...state, vars: new Map(state.vars), stack: [...state.stack] })

/** cd 다음에 있을 폴더. 모르면 null. */
export function folderAt(dir, target) {
  if (typeof target !== 'string' || target.includes(HOLE)) return null
  return path.isAbsolute(target) ? path.normalize(target) : dir === null ? null : path.resolve(dir, target)
}

/**
 * 실행될 명령을 차례대로 준다. words[0]은 sudo나 env를 벗긴 프로그램이다.
 * input은 here-doc으로 준 글, outs는 > 로 쓰는 파일이다. dir은 그때의 폴더(모르면 null), sure는 전체가 0으로 끝났으면 이 명령도 성공했다는 뜻이다.
 */
export function shellCommands(source, { dir = null, home } = {}) {
  const found = []
  const read = (text, state, how, depth) => {
    if (typeof text !== 'string' || text.length > LIMIT || depth > 3) return
    let items
    try { items = parse(text.replace(/[\u0001\u0002]/gu, HOLE)) }
    catch (error) {
      if (error !== unreadable) throw error
      return // 짝이 맞지 않으면 셸도 돌리지 않는다.
    }
    walk(items, state, how, depth)
  }

  function walk(items, state, { sure, background }, depth) {
    // 종료 코드는 ;와 &로 끊은 묶음 가운데 마지막 것에서 온다.
    for (let from = 0, to; from < items.length; from = to) {
      to = items.findIndex((item, at) => at >= from && (item.op === ';' || item.op === '&')) + 1 || items.length // 비어서 버린 끝 조각이 있으면 끊은 표 없이 끝난다.
      const run = items.slice(from, to)
      const behind = run.at(-1).op === '&'
      const plain = run.every(({ op }, at) => op !== '||' || quits(run[at + 1]))
      const alone = run.every(item => item.op !== '&&')
      const known = sure && plain && !behind && (to >= items.length || (state.strict && alone))
      const shared = behind ? copy(state) : state
      let piped = false
      run.forEach((item, at) => {
        const more = item.op === '|' && at < run.length - 1
        const own = piped || more ? copy(shared) : shared
        command(item, own, { sure: known && (!more || state.pipefail), background: background || behind }, depth)
        piped = more
      })
    }
  }

  function command(item, state, how, depth) {
    for (const sub of item.subs) walk(sub, copy(state), { sure: false, background: how.background }, depth)
    if (item.group) {
      for (const word of item.words) if (OPENING.includes(word)) state.block.depth++
      return walk(item.group, copy(state), item.words.includes('!') ? { ...how, sure: false } : how, depth)
    }
    const filled = word => word.replace(variable, (_, key) => (key === 'PWD' ? state.dir : state.vars.get(key)) ?? HOLE)
    let words = item.words.map(filled)
    let at = state.dir, sure = how.sure
    const env = {}
    for (;;) {
      const [first] = words
      if (OPENING.includes(first)) state.block.depth++
      if (CLOSING.includes(first)) state.block.depth--
      if (CLOSING.includes(first) || ['for', 'case', 'select'].includes(first)) return
      const [assigned, key] = assignment.exec(first ?? '') ?? []
      if (assigned) env[key] = first.slice(assigned.length)
      else if (first === '!') sure = false
      else if (!RESERVED.includes(first)) {
        const carrier = first?.split('/').at(-1)
        if (!Object.hasOwn(CARRIERS, carrier ?? '')) break
        words = words.slice(1)
        if (carrier === 'command' && /^-[vV]/u.test(words[0] ?? '')) return
        while (/^-./u.test(words[0] ?? '')) {
          const option = words.shift()
          if (option === '--') break
          if (carrier === 'env' && /^--chdir(?:=|$)/u.test(option)) {
            at = folderAt(at, option.includes('=') ? option.slice(8) : words.shift())
            continue
          }
          if (!/^-[A-Za-z]$/u.test(option) || !CARRIERS[carrier].includes(option[1])) continue
          const value = words.shift()
          if (carrier === 'env' && option === '-C') at = folderAt(at, value)
        }
        if (carrier.endsWith('timeout')) words.shift()
        continue
      }
      words = words.slice(1)
    }
    const [program, ...args] = words
    if (program === undefined) {
      for (const [key, value] of Object.entries(env)) state.vars.set(key, value)
      return
    }
    const base = program.split('/').at(-1)
    const inner = { ...copy(state), dir: at, strict: false, pipefail: false, block: { depth: 0 } }
    if (base === 'cd' || base === 'pushd') {
      const target = args.find(arg => !/^(?:-[LPe@]+|--)$/u.test(arg))
      const next = target === undefined ? state.vars.get('HOME') ?? null : target === '-' ? state.old : folderAt(state.dir, target)
      if (base === 'pushd') state.stack.push(state.dir)
      Object.assign(state, { old: state.dir, dir: next })
    } else if (base === 'popd') Object.assign(state, { old: state.dir, dir: state.stack.pop() ?? null })
    else if (base === 'export') {
      for (const arg of args) {
        const [assigned, key] = assignment.exec(arg) ?? []
        if (assigned) state.vars.set(key, arg.slice(assigned.length))
      }
    } else if (base === 'set') {
      if (args.some(arg => /^-[a-z]*e/u.test(arg)) || args.includes('errexit')) state.strict = true
      if (args.includes('pipefail')) state.pipefail = true
    } else if (SHELLS.includes(base) && args.some(arg => /^-[a-z]*c$/u.test(arg))) {
      const script = args[args.findIndex(arg => /^-[a-z]*c$/u.test(arg)) + 1]
      read(script, inner, { ...how, sure: sure && state.block.depth === 0 }, depth + 1)
    } else if (SHELLS.includes(base) && item.input !== undefined && args.every(arg => arg.startsWith('-'))) {
      read(item.input, inner, { ...how, sure: sure && state.block.depth === 0 }, depth + 1)
    } else {
      const outs = item.outs?.map(filled).filter(word => !word.startsWith('/dev/'))
      found.push({ words, dir: at, env, sure: sure && state.block.depth === 0, background: how.background,
        ...(item.input !== undefined && { input: item.input }), ...(outs?.length && { outs }) })
    }
  }

  read(source, { dir, old: null, stack: [], strict: false, pipefail: false, block: { depth: 0 }, vars: new Map(home ? [['HOME', home]] : []) },
    { sure: true, background: false }, 0)
  return found
}
