// Extract literal paths only. Shell expansions and JavaScript are never run.
import path from 'node:path'

const CODE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx|css|scss|sass|less|html?|xhtml|svelte|vue|rs|py|pyi|sh|bash|zsh|fish|ps1|go|java|kt|kts|scala|c|h|cc|hh|cpp|hpp|cxx|cs|m|mm|swift|rb|php|lua|pl|exs?|erl|hrl|sql|gql|graphql|proto|zig|dart|r|jl|tf|wgsl|glsl)$/i
export const isMemoPath = file => typeof file === 'string' && file.length <= 4096 && !/[\0-\x1f\x7f]/u.test(file) && CODE.test(file)
export const patchMemoPaths = patch => [...String(patch ?? '').matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map(match => match[1])

const WORD = /'(?:[^']*)'|"(?:\\.|[^"\\])*"|\\[^\n]|[^\s'"`;&|<>()\\]+/g
const TOKEN = /#[^\n]*|\n|&&|\|\||>>?|[;&|<>()]|(?:'(?:[^']*)'|"(?:\\.|[^"\\])*"|\\[^\n]|[^\s'"`;&|<>()\\])+/g
const BREAK = new Set(['\n', '&&', '||', ';', '&', '|', '(', ')'])
const TEXT_ONLY = new Set(['echo', 'printf', 'true', 'false', 'test', '[', 'export', 'unset'])
const VARIABLE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)|\$/g

function expand(word, vars) {
  let unknown = false
  const value = [...word.matchAll(WORD)].map(([part]) => {
    if (part.startsWith("'")) return part.slice(1, -1)
    if (part.startsWith('\\')) return part.slice(1)
    return (part.startsWith('"') ? part.slice(1, -1) : part).replace(VARIABLE, (_, braced, bare) => {
      const key = braced ?? bare
      if (!vars.has(key)) unknown = true
      return vars.get(key) ?? ''
    })
  }).join('')
  return unknown ? '' : value
}

const absolute = (value, cwd) => path.isAbsolute(value) ? value : cwd + path.sep + value

export function shellMemoPaths(command, cwd) {
  if (typeof command !== 'string' || !cwd || command.length > 40_000) return []
  const vars = new Map()
  const found = new Set()
  // Here-doc bodies and shell substitutions can contain arbitrary lookalike commands.
  if (/<<|\$\(|`/.test(command)) return []
  const scopes = []
  let words = []
  const flush = () => {
    if (!words.length) return
    const statement = words
    words = []
    let i = 0
    while (/^[A-Za-z_]\w*=/.test(statement[i] ?? '')) {
      const equal = statement[i].indexOf('=')
      vars.set(statement[i].slice(0, equal), expand(statement[i].slice(equal + 1), vars))
      i += 1
    }
    if (statement[i] === 'export') {
      for (const word of statement.slice(i + 1)) {
        const equal = word.indexOf('=')
        if (equal > 0 && /^[A-Za-z_]\w*$/.test(word.slice(0, equal))) vars.set(word.slice(0, equal), expand(word.slice(equal + 1), vars))
      }
      return
    }
    if (statement[i] === 'unset') {
      for (const word of statement.slice(i + 1)) vars.delete(word)
      return
    }
    while (['sudo', 'env', 'command', 'time', 'nohup'].includes(statement[i])) i += 1
    const executable = path.basename(expand(statement[i] ?? '', vars))
    const args = statement.slice(i + 1)
    if (executable === 'cd') {
      const dest = expand(args[0] === '--' ? args[1] ?? '' : args[0] ?? '', vars)
      if (dest && !dest.startsWith('-')) cwd = absolute(dest, cwd)
      return
    }
    let at = cwd
    let searchPattern = ['rg', 'grep', 'egrep', 'fgrep'].includes(executable)
    for (let n = 0; n < args.length && found.size < 40; n += 1) {
      if (executable === 'git' && args[n] === '-C' && n + 1 < args.length) {
        const target = expand(args[++n], vars)
        if (!target) return
        at = absolute(target, at)
        continue
      }
      const redirected = ['>', '>>', '<'].includes(args[n - 1])
      if (!redirected && (!executable || TEXT_ONLY.has(executable))) continue
      const file = expand(args[n], vars)
      if (searchPattern && !redirected) {
        if (file === '-e' || file === '--regexp' || file === '-g' || file === '--glob' || file === '-t' || file === '--type' ||
            file === '-T' || file === '--type-not') {
          if (file === '-e' || file === '--regexp') searchPattern = false
          n += 1
          continue
        }
        if (file.startsWith('--regexp=')) searchPattern = false
        if (!file || file.startsWith('-')) continue
        searchPattern = false
        continue
      }
      if (isMemoPath(file) && !file.startsWith('-') && !file.includes('://')) found.add(absolute(file, at))
    }
  }
  for (const [token] of command.matchAll(TOKEN)) {
    if (BREAK.has(token)) {
      flush()
      if (token === '(') scopes.push({ cwd, vars: new Map(vars) })
      if (token === ')' && scopes.length) {
        const previous = scopes.pop()
        cwd = previous.cwd
        vars.clear()
        for (const [name, value] of previous.vars) vars.set(name, value)
      }
    } else if (!token.startsWith('#')) words.push(token)
  }
  flush()
  return [...found]
}

/** Recognize only literal calls in Codex's code-mode shell wrapper. */
export function wrappedMemoPaths(source, cwd, resolveDirectory) {
  if (typeof source !== 'string' || source.length > 40_000) return []
  const tokenPattern = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\w$]+|[^\s]/g
  const tokens = (source.match(tokenPattern) ?? []).filter(token => !token.startsWith('//') && !token.startsWith('/*'))
  const decoded = token => {
    if (!token) return null
    if (/^'(?:[^'\\])*'$/.test(token) || /^`[^`\\]*`$/.test(token) && !token.includes('${')) return token.slice(1, -1)
    try { return token.startsWith('"') ? JSON.parse(token) : null } catch { return null }
  }
  const files = new Set()
  for (let at = 0; at < tokens.length && files.size < 40; at += 1) {
    if (tokens[at] !== 'tools' || tokens[at + 1] !== '.' || tokens[at + 3] !== '(' || tokens[at - 1] === '.') continue
    const method = tokens[at + 2]
    if (method === 'apply_patch' && tokens[at + 5] === ')') {
      for (const file of patchMemoPaths(decoded(tokens[at + 4]))) if (isMemoPath(file)) files.add(absolute(file, cwd))
    }
    if (method !== 'exec_command' || tokens[at + 4] !== '{') continue
    let end = at + 5
    const args = Object.create(null)
    while (/^\w+$/.test(tokens[end] ?? '') && tokens[end + 1] === ':' && [',', '}'].includes(tokens[end + 3])) {
      const key = tokens[end]
      if (key === 'cmd' || key === 'command' || key === 'workdir') args[key] = decoded(tokens[end + 2])
      end += 3
      if (tokens[end] === '}') break
      end += 1
    }
    if (tokens[end] !== '}' || tokens[end + 1] !== ')' || args.workdir === null) continue
    let dir = cwd
    if (args.workdir !== undefined) {
      try { dir = resolveDirectory({ workdir: args.workdir }, cwd) } catch { continue }
    }
    for (const file of shellMemoPaths(args.cmd ?? args.command, dir)) files.add(file)
  }
  return [...files].slice(0, 40)
}
