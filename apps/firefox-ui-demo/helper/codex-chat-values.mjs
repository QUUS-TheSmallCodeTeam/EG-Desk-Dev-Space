import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { publicEpochMs } from './codex-account-usage.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { isHardLinkToProtected, isKeyFileName, isKeynoteFile, isProtectedUnlessKeynote } from './egdesk-protected-path.mjs'

export const MAX_TEXT = 20000

// Shell-like argument tokens, including quoted/escaped values. This is a
// redaction aid, not a shell parser or a guarantee of detecting every secret.
const argumentValue = String.raw`(?:(?:"(?:\\.|[^"\\\uFDD2])*(?:"|$|(?=\uFDD2))|'[^'\uFDD2]*(?:'|$|(?=\uFDD2))|\\[\s\S]|[^\s;&|"'\\\uFDD2]+)+)`
// A shell drops \ and empty quotes before a flag, so they do not hide one: mysql \-p…, mysql ""-p…
const unseen = String.raw`(?:\\|""|'')*`
const credentialFlag = String.raw`(?:--(?:password|passwd|pwd|password-file|token|access[-_]token|refresh[-_]token|session[-_]token|bearer[-_]token|private[-_]token|api[-_]?key|secret|client[-_]secret|secret[-_]access[-_]key|access[-_]key(?:[-_]id)?|authorization|auth|user|proxy-user|cookie)|-[uUp])`
const credentialArgument = new RegExp(String.raw`(^|[\s(])(${unseen}${credentialFlag}(?:\s*=\s*|(?:\\\r?\n|\s)+))(?!\\\r?\n|${unseen}${credentialFlag}[\s=])${argumentValue}`, 'gi')
const attachedCredentialArgument = new RegExp(String.raw`(^|[\s(])(${unseen}-[uUp])(${argumentValue})`, 'g')
const quotedCredentialArgument = /(^|[\s(])((?:""|'')*(["'])-[uUp])(?!\3|(?:ath|erm|rint0?|rune|ort|roject|rofile|ser|rl|pdate|pgrade)\3)((?:(?!\3)(?:\\[^\r\n]|[^\\\r\n]))+)(?=\3)/g // mysql "-p…"
// A few everyday uses where -p or -u can be no password: 'mkdir -p 견적', 'sort -u a.txt', 'find . -path …', 'git push -u origin', 'sudo -u root'. The text is walked as a
// shell reads it, so the command a flag belongs to decides, and nothing else near it. What is not plainly one of these is masked like any other.
const shellWord = /(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[<>][&|]|[^\s;&|()`"'\\])+/y
const plainName = /^(["']?)[\p{L}\p{N}_][\p{L}\p{N}._/-]{0,99}\1$/u
const plainCommands = new Map([...['mkdir', 'cp', 'install', 'tar', 'touch'].map(name => [name, 'keep']), ...['sort', 'uniq', 'date', 'diff'].map(name => [name, 'sort']), ...['grep', 'egrep', 'fgrep', 'rg'].map(name => [name, 'grep']), ['find', 'find'], ['git', 'git'], ['sudo', 'sudo'],
  ...['sh', 'bash', 'zsh'].map(name => [name, 'shell']), ['python', 'python'], ['python3', 'python'], ['node', 'node'], ['pip', 'pip'], ['pip3', 'pip'], ...['ssh', 'docker', 'npx', 'curl'].map(name => [name, name])])
// The flags that are plain wherever they stand after the command. What follows the program that python or node runs is of that program, so theirs are read below.
const plainAfter = new Map([['keep', /^-p[a-zA-Z]{0,6}$/], ['sort', /^-u[a-zA-Z0-9,]{0,6}$/], ['grep', /^-u{1,3}[EFGHILRachilnoqrsvwx]{0,6}$/], ['pip', /^-U$/], ['git reading', /^-(?:p|u|uno|uall|unormal|U\d{1,3})$/], ['find', /^-(?:path|perm|print0?|prune)$/]])
// A port ('ssh -p 22', 'docker run -p 3000:80'), a package ('npx -p typescript'): shown when the value looks like one, and only among the flags of that command itself. The first other word is the server, the image or the program, and what
// runs there has flags of its own ('docker run mysql mysql -p …'). So each flag before it has to be known: alone, or with a value (the rest of the word, or the next word). then: ssh takes flags after the server too.
const port = String.raw`\d{1,5}(?:-\d{1,5})?`
const ssh = { value: /^\d{1,5}$/, alone: /^-[46AaCfGgKkMNnqsTtVvXxYy]+$/, valued: /^-[46AaCfGgKkMNnqsTtVvXxYy]*[BDEFIJLOPQRSWbceilmopw]/ }
const plainValues = new Map([
  ['ssh', { ...ssh, then: 'ssh server', other: /^(["']?)(?:[\w.$-]+@)?[\w.$-]+\1$/ }], ['ssh server', ssh],
  ['docker run', { value: new RegExp(String.raw`^(["']?)(?:(?:\d{1,3}(?:\.\d{1,3}){3}|localhost):)?(?:(?:${port})?:)?${port}(?:/(?:tcp|udp|sctp))?\1$`), alone: /^(?:-[Pdiqt]+|--(?:detach|init|interactive|privileged|publish-all|quiet|read-only|rm|tty))$/,
    valued: /^(?:-[Pdiqt]*[acehlmpuvw]|--(?:[a-z][a-z0-9-]*=|(?:add-host|cap-add|cpus|device|dns|entrypoint|env|env-file|expose|gpus|hostname|ip|label|link|log-driver|log-opt|memory|mount|name|net|network|network-alias|pid|platform|publish|pull|restart|security-opt|shm-size|tmpfs|ulimit|user|volume|workdir)$))/ }],
  ['npx', { value: /^(["']?)(?:@[\w.-]+\/)?\w[\w.-]*(?:@[\w.^~-]+)?\1$/, alone: /^(?:-[qy]+|--(?:no|no-install|quiet|yes))$/, valued: /^(?:-c|--(?:call|package))$/ }],
])
// Unquoted, or as "$@", what a shell puts in its place may be more than one word: which word is the server or the image can then not be told.
const maybeMore = word => /\$(?:@|\{[^}$]*@)/.test(word) || /[$*?{[]/.test(word.replace(/"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]/g, ''))
const cookieFile = /^(?:(?:~\/|\.{1,2}\/|\/)?[\p{L}\p{N}_$][\p{L}\p{N}._$/-]*|(["'])(?:~\/|\.{1,2}\/|\/)?[\p{L}\p{N}_$][\p{L}\p{N}._$/ -]*\1)$/u // for curl a cookie has a =
// The script inside a quoted word ('/bin/zsh -lc …'), and the place of each of its letters in the text around it.
function unquoted(word, from) {
  let text = '', quote = ''
  const places = []
  for (let at = 0; at < word.length; at += 1) {
    const char = word[at]
    if (quote ? char === quote : char === '"' || char === "'") { quote = quote ? '' : char; continue }
    const escaped = char === '\\' && quote !== "'" && at + 1 < word.length && (!quote || /["\\$`\n]/.test(word[at + 1]))
    if (escaped) at += 1
    if (escaped && word[at] === '\n') continue
    text += word[at]
    places.push([from + at - (escaped ? 1 : 0), from + at + 1])
  }
  return { text, places }
}
// 'curl -b sid=…' sends a cookie; what has no = in it is the name of a file of cookies. Read from each curl to the end of its command, also where the shell cannot be followed.
const curlName = /(?<![\w.-])curl(?![\w.-])/g, curlGap = /(?:\\\r?\n|[^\S\r\n])*/y
const curlWord = /(?:\$\([^()\r\n]*\)|(?<==)`[^`\r\n]*`|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\\(?!\r?\n-)[\s\S]|[<>]&|&(?=[\w.-]+=)|[^\s;&|"'\\$`<>]+|[$`<>])+/y
const curlCookieFlag = /^(?:\\|["'])*-[0-9#aBfgGiIjJklLMnNOpqRsSvVZ]*b(?:["']+$)?/ // the letters before the b are those of curl that take no value
const endsWithFlag = new RegExp(String.raw`\\\s${credentialFlag}$`, 'i')
const wordAt = (pattern, text, at) => { pattern.lastIndex = at; return pattern.exec(text)?.[0] ?? '' }
function curlCookies(text, words) {
  const cookies = [], seen = new Set()
  let index = 0, last = null
  for (const match of text.matchAll(curlName)) {
    while (index < words.length && words[index].to <= match.index) index += 1
    const word = words[index]?.from <= match.index ? words[index] : null
    if (word && (word === last || !/^(?:\\\r?\n|\S)*curl["']*$/.test((last = word).text))) continue // within other words: read on its own (readShell)
    for (let at = word ? word.to : match.index + 4, given = ''; ;) { // given: what stands before the word, a '-b' or 'more' of the cookie
      at += wordAt(curlGap, text, at).length
      const key = `${at}${given}`, whole = seen.has(key) ? '' : wordAt(curlWord, text, at)
      const part = word?.tick ? /^(?:\\[^]|[^\\`])*/.exec(whole)[0] : whole // in ` ` it ends with them
      seen.add(key)
      if (!part) break
      const flag = given ? 0 : curlCookieFlag.exec(part)?.[0].length, from = at + (flag || 0)
      const more = /[:=]$/.test(part) && secretKeyName.test(part), cookie = flag !== undefined && flag < part.length && (more || given === 'more' || part.includes('=', flag))
      at += part.length
      // What a value after it is known by stays: '"curl … "-bCookie: sid=…', where it stands outside these words, and '-b sid=…\ --password …'.
      const name = (more ? at === text.length && /(?:set-)?cookie\s*:$/i.exec(part) : endsWithFlag.exec(part))?.[0]?.length ?? 0
      given = flag === part.length ? '-b' : cookie && more ? 'more' : '' // more: '-b a=1Cookie: sid=…'
      if (!cookie) continue
      cookies.push([from, at - name - (flag && /^["']/.test(part) && part.at(-1) === part[0] ? 1 : /[)`]*$/.exec(part)[0].length)])
      // Typed without quotes it goes on over the ; as 'name=value'.
      for (let name; (name = wordAt(/;[ \t]*[\w.-]+=/y, text, at)); ) { const value = wordAt(curlWord, text, at + name.length); at += name.length + value.length; if (value) cookies.push([at - value.length, at]) }
    }
  }
  return cookies
}
// Reads the text as a shell would. found.plain: the flags above. found.values: the values of cookie headers, up to where another command plainly follows. found.cookies: those of curl -b.
function readShell(text, found, place = at => [at, at + 1]) {
  const words = []
  const inside = (word, found) => { const script = unquoted(word.text, word.from); readShell(script.text, found, at => [place(script.places[at][0])[0], place(script.places[at][1] - 1)[1]]) }
  const done = stop => {
    for (const [at, word] of words.entries()) {
      // What a -p, a -u or a --password can have no value from: the end of the quotes it stands in, of its $( ) or ` `, or a command on the next line.
      if (word.inside?.goesOn) continue
      if (/^(["'])[^]*\s-(?:[uUp]|-[a-z])[^]*\1$/i.test(word.text)) { if (!/\s-(?:[uUp]|-[a-z][a-z_-]*).$/i.test(word.text) || !/^[ \t]+$/.test(text.slice(word.to, words[at + 1]?.from ?? word.to))) found.ends.push(place(word.to - 2)[1]) }
      else if (/^-(?:[uUp]|-[a-z][a-z_-]*)$/i.test(word.text)) {
        const gap = text.slice(word.to, words[at + 1]?.from ?? stop)
        if (gap[0] === ')' || (gap[0] === '`' && word.tick) || (/^\s*[\r\n]\s*$/.test(gap) && typedCommand(words[at + 1]?.text))) found.ends.push(place(word.to - 1)[1])
      }
    }
    for (const word of words) if (!word.script && /["']/.test(word.text) && word.text.includes('curl') && word.text.includes('-')) inside(word, { plain: [], values: [], ends: [], cookies: found.cookies })
    for (const [from, to] of curlCookies(text, words)) if (to > from) found.cookies.push([place(from)[0], place(to - 1)[1]])
    for (const [from, to] of headerValues(text, words, stop)) { const start = place(from - 1)[1]; found.values.push([start, to > from ? place(to - 1)[1] : start]) }
    return found
  }
  // Open $( and ` and (. What is put into another command's words that way is not loosened: 'tool --password $(mkdir -p a)…' goes on after it. A ` that quotes a command in a sentence is no such place.
  const open = [], taken = [] // taken: those of them that are such a place
  const loosen = span => { if (!taken.length) found.plain.push(span) }
  const enter = part => { open.push(part); if (part.argument) taken.push(part) }
  const leave = tick => {
    if (!tick && open.at(-1)?.tick !== false) return
    for (let part; (part = open.pop()); ) { part.goesOn = at + 1 < text.length && !/[\s;&|()`<>]/.test(text[at + 1]); if (part.argument) taken.pop(); if (part.tick === tick) return }
  }
  let at = 0, quoted = false, command = 'none yet', waiting = null // waiting: a -u that is plain only when a plain name follows, as { span, value }; without a span, the value of another flag
  const next = state => { command = state; waiting = null }
  while (at < text.length) {
    const char = text[at]
    if (char === '(') enter({ tick: false, argument: text[at - 1] === '$' })
    if (/[\r\n;&|(]/.test(char)) { next('none yet'); at += 1; continue }
    if (char === ')') { leave(false); next(null); at += 1; continue }
    if (char === '`') {
      quoted = !quoted
      if (quoted) enter({ tick: true, argument: /[^\s(`[*>]/.test(text[at - 1] ?? ' ') || (/^-/.test(words.at(-1)?.text) && /^[ \t]*$/.test(text.slice(words.at(-1).to, at))) })
      else leave(true)
      next(quoted ? 'none yet' : null); at += 1; continue
    }
    if (/\s/.test(char)) { at += 1; continue }
    shellWord.lastIndex = at
    const word = shellWord.exec(text)?.[0]
    if (!word) return done(at) // a quote that never closes: nothing after it is plain
    const from = at, span = [place(at)[0], place(at + word.length - 1)[1]]
    at += word.length
    words.push({ from, to: at, text: word, tick: quoted, inside: taken.at(-1) })
    const ended = at >= text.length || /[\s;&|)]/.test(text[at]) || (quoted && text[at] === '`') // else `…` or $(…) goes on in the same word
    if (waiting) { if (waiting.span && ended && waiting.value.test(word)) loosen(waiting.span); else if (plainValues.has(command) && (!ended || maybeMore(word))) command = null; waiting = null; continue }
    if (command === 'sudo' && word === '-u') { waiting = { span, value: plainName }; continue }
    if (command === 'sudo' && /^-[nEHSkis]+$/.test(word)) continue
    if (command === 'none yet' || command === 'sudo') {
      if (!/^(?:[A-Za-z_]\w*=.*|do|then|else|[{!])$/s.test(word)) command = plainCommands.get(/^(?:(?:\/usr)?\/bin\/)?([a-z]+3?)$/.exec(word)?.[1]) ?? null
    } else if (plainAfter.has(command)) { if (plainAfter.get(command).test(word)) loosen(span); else if (command === 'find' && /^-(?:exec|ok)(?:dir)?$/.test(word)) command = null
    } else if (command === 'python') { if (word === '-u') loosen(span); else if (!/^-[bBdEiIOqsSvx]+$/.test(word)) command = word === '-m' ? 'python module' : null
    } else if (command === 'python module') command = word === 'pip' ? 'pip' : null
    else if (command === 'node') { if (word === '-p') loosen(span); command = null
    } else if (command === 'git') command = word === 'push' ? 'push' : word === '-C' ? 'git folder' : /^(?:add|diff|log|show|stash|status)$/.test(word) ? 'git reading' : null
    else if (command === 'git folder') command = 'git'
    else if (command === 'push') { if (word === '-u') waiting = { span, value: plainName }
    } else if (command === 'curl') { if (word === '--cookie') waiting = { span, value: cookieFile }
    } else if (command === 'docker') command = word === 'run' ? 'docker run' : null
    else if (plainValues.has(command)) {
      const { value, alone, valued, then = null, other = /^/ } = plainValues.get(command), flag = valued.exec(word)?.[0]
      if (!ended || maybeMore(word)) command = null
      else if (word === '-p') waiting = { span, value }
      else if (/^-p/.test(word) && command !== 'npx' && value.test(word.slice(2))) loosen(span)
      else if (flag === word) waiting = {}
      else if (!flag && !alone.test(word)) command = !word.startsWith('-') && other.test(word) ? then : null
    } else if (command === 'shell') command = /^-l?c$/.test(word) ? 'script' : word === '-l' ? 'shell' : null
    else if (command === 'script') {
      if (/^["'][^]*["']$/.test(word)) { words.at(-1).script = true; inside(words.at(-1), taken.length ? { ...found, plain: [] } : found) }
      command = null
    }
  }
  return done(at)
}
// A cookie is 'name=value; name=value' and may hold ; | & and spaces, so its value ends only where a command plainly begins: a name everyone types, a script by its
// path, or a word with a flag after it. What could be either stays masked, and what is masked is read in full before it is allowed (approvalText).
const headerWithValue = /(?:\b|(?<=\\[nr]))(?:(?:set-)?cookie\s*:|(?:proxy-)?authorization\s*[:=]\s*digest(?=\s))\s*/gi
const typedCommands = new Set(`rm mv cp ls cat echo printf cd pwd mkdir rmdir touch chmod chown chflags xattr ln find grep egrep rg sed awk sort uniq head tail wc tr cut tee xargs less more diff cmp patch curl wget nc ssh scp sftp rsync
  git gh npm npx pnpm yarn bun node deno tsx tsc python python3 pip pip3 uv ruby perl php java go cargo swift xcodebuild make cmake docker kubectl brew open osascript launchctl defaults diskutil hdiutil security dscl crontab kill pkill killall sudo su doas
  sh bash zsh dash ksh fish eval exec source . export unset env nohup sleep wait test [ [[ true false exit return break continue if then elif else fi for while until do done case esac { } ! trap tar zip unzip gzip gunzip dd shred truncate mkfs jq sqlite3 mysql
  mysqldump psql redis-cli mongosh aws gcloud az say pbcopy pbpaste which command whoami uname ps df du stat base64 openssl gpg shasum md5 mail sendmail textutil sips mdfind ditto trash reboot shutdown codex claude gemini agy`.split(/\s+/))
const cookieWord = /^(?:secure|httponly|path|domain|expires|max-age|samesite|partitioned|priority)$/i
const typedCommand = word => typedCommands.has(/^\\?(?:(?:\/usr(?:\/local)?|\/opt\/homebrew)?\/s?bin\/)?([^\s/\\]+)$/.exec(word)?.[1]) || /^(?:\.{1,2}|~)\/[^=]+$/.test(word)
function beginsCommand(words, at, gap, assigned) {
  const word = words[at].text
  if (/^\s*$/.test(gap) && !/[\r\n]/.test(gap)) return /^(?:https?:\/\/|--[a-z]|-[A-Za-z]$|\d?[<>]|\\\r?\n)/.test(word) || (assigned && typedCommand(word)) // still the same command
  if (!/^[\s)`]*(?:[\r\n]|;;?|&&?|\|[|&]?)[\s(]*$/.test(gap)) return false
  if (typedCommand(word)) return true
  return !/^[)`]*[&|]$/.test(gap) && /^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(word) && !cookieWord.test(word) && /^--?\p{L}/u.test(words[at + 1]?.text) && words[at + 1].from - words[at].to === 1
}
function headerValues(text, words, stop) {
  const values = []
  let at = 0, last = 0, scanned = -1, seen = 0, quote = ''
  for (const match of text.matchAll(headerWithValue)) {
    const from = match.index
    let start = from + match[0].length
    if (from < last) continue
    while (at < words.length && words[at].to <= from) at += 1
    const word = words[at]?.from <= from ? words[at] : null
    if (word?.script) continue
    if (word) { // is the header inside quotes?
      if (scanned !== at) { scanned = at; seen = word.from; quote = '' }
      for (; seen < from; seen += 1) { const char = text[seen]; if (char === '\\' && quote !== "'") seen += 1; else if (quote ? char === quote : char === '"' || char === "'") quote = quote ? '' : char }
    }
    if (word && !quote && !word.inside?.goesOn) {
      let index = at, end = start, assigned = false, depth = 0 // depth: in $( … ) or ` … ` that is part of the value, where nothing ends it
      if (word.to <= start) {
        const name = from + match[0].trimEnd().length, first = words[at + 1], gap = text.slice(name, first?.from ?? name)
        if (/[\r\n]/.test(match[0]) && (!first || !/^\s*$/.test(gap) || beginsCommand(words, at + 1, gap, false))) { values.push([name, name]); continue } // nothing of it on the next line
        if (first && /^\s*$/.test(gap)) { index = at + 1; end = first.to }
      } else end = word.to
      for (;; index += 1) {
        const following = words[index + 1], gap = text.slice(words[index].to, following?.from ?? stop)
        if (/[\r\n]/.test(gap)) break
        if (!following) { if (stop < text.length) end = stop + /^[^\r\n]*/.exec(text.slice(stop))[0].length; break }
        const [leaving] = /^[\s)`]*/.exec(gap), ticks = leaving.split('`').length - 1
        depth = Math.max(0, depth - (leaving.split(')').length - 1))
        if (!depth && (word.tick || words[index].tick === (ticks % 2 === 1)) && beginsCommand(words, index + 1, gap, assigned)) break
        depth += gap.split('(').length - 1
        assigned = /^\w+=/.test(following.text) && (assigned || /[;&|]/.test(gap))
        end = following.to
      }
      values.push([start, last = end])
      continue
    }
    // Inside quotes, or where the shell cannot be followed: up to the end of the line or the next quote, but a value that is itself in quotes is taken whole.
    const open = /["']/.test(text[from - 1]) ? text[from - 1] : quote
    let end = start
    for (;;) {
      while (end < text.length && !/["'\r\n]/.test(text[end])) end += 1
      const char = text[end]
      if (end >= text.length || /[\r\n]/.test(char) || char === open || (word && char === quote) || !(end === start || /[=:$]/.test(text[end - 1]))) break
      let close = end + 1
      while (close < text.length && text[close] !== char && !/[\r\n]/.test(text[close]) && !(word && text[close] === quote)) close += text[close] === '\\' && char === '"' ? 2 : 1
      end = text[close] === char ? close + 1 : Math.min(close, text.length)
    }
    values.push([start, last = end])
    // 'Cookie: sid='"…": what goes on right after the closing quote is of the same value.
    if (/["']/.test(text[end])) {
      const more = /^[^\s,;}|&]*/.exec(text.slice(end + 1, end + 513))[0]
      if (word && text[end] === quote) { if (word.to > end + 1) values.push([end + 1, word.to]) } else if (/[^"'`)\]]/.test(more)) values.push([end + 1, end + 1 + more.length])
    }
  }
  return values
}
function redactCredentialFlags(text) {
  // A flag's value may run over a mark of a cookie's value (below); the mark is put back, so the rest of the cookie is masked too.
  const hide = (match, lead, flag) => { const marks = match.match(/[\uFDD0\uFDD1]/g); return masked(match, lead + flag) + (marks?.[0] === '\uFDD1' ? '\uFDD1' : '') + (marks?.at(-1) === '\uFDD0' ? '\uFDD0' : '') }
  const mask = part => part.replace(quotedCredentialArgument, hide).replace(credentialArgument, hide).replace(attachedCredentialArgument, hide)
  const flags = /(?:^|\s)-(?:[uUp]|-[a-z])/i.test(text) && /["'\r\n)`]|\b(?:mkdir|cp|install|tar|touch|find|git|sudo|sort|uniq|date|diff|[ef]?grep|rg|python3?|node|pip3?|ssh|docker|npx|curl)\b/.test(text), headers = /cookie\s*:|digest\s/i.test(text), curl = /\bcurl\b/.test(text) && /[\s"'\\]-[\w#]*b/.test(text)
  if (!flags && !headers && !curl) return mask(text)
  const { plain, values, ends, cookies } = readShell(text, { plain: [], values: [], ends: [], cookies: [] })
  values.push(...cookies)
  // Two marks go around each value; publicText masks what is between them, and nothing masked runs on past the second. A third one ends the value of a flag.
  const marks = []
  for (const [from, to] of values.sort((a, b) => a[0] - b[0])) {
    if (marks.length && from <= marks.at(-1)[0]) marks.at(-1)[0] = Math.max(to, marks.at(-1)[0])
    else marks.push([from, '\uFDD0'], [to, '\uFDD1'])
  }
  if (ends.length) { marks.push(...ends.map(end => [end, '\uFDD2'])); marks.sort((a, b) => a[0] - b[0]) }
  let out = '', last = 0, mark = 0
  const part = to => { let taken = ''; for (; mark < marks.length && marks[mark][0] <= to; mark += 1) { taken += text.slice(last, marks[mark][0]) + marks[mark][1]; last = marks[mark][0] } taken += text.slice(last, to); last = to; return taken }
  for (const [from, to] of plain.sort((a, b) => a[0] - b[0])) out += mask(part(from)) + part(to)
  return out + mask(part(text.length))
}
const masked = (match, prefix = '', label = '[REDACTED]') => prefix + label + (match.slice(prefix.length).match(/\r\n|\r|\n/g) || []).join('')
const secretKeyName = /(?:password|passwd|secret|api[_-]?key|token|cookie|authorization)/i
const secretFieldPrefix = /(?<![\w-])(["']?[\w-]+["']?\s*[:=]\s*)/g
const secretFieldValue = /(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}\uFDD1]+)/y
const koSecretLabels = ['비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키']
const koCountUnit = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|')
const koSecretField = new RegExp(
  `(?<![0-9](?:[kKmM]|${koCountUnit})?)((?:${[...new Set(koSecretLabels.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4})(?!\\[REDACTED\\])(?:"[^"\\n]{1,512}"|'[^'\\n]{1,512}'|[^\\s,;})\\]]{1,512})`,
  'gi',
)
const basicAuthToken = /\b(Basic[ \t]{1,4})([A-Za-z0-9+/=_-]{8,512})(?![A-Za-z0-9+/=_-])/gi
const isPlausibleBasicToken = tok =>
  /^[A-Za-z0-9+/]{7,}={1,2}$/.test(tok) ||
  (tok.length >= 12 && /[a-z]/.test(tok) && (/[A-Z]/.test(tok.slice(1)) || /[0-9+/=]/.test(tok)))

function redactSecretFields(text) {
  let out = '', last = 0
  secretFieldPrefix.lastIndex = 0
  for (let match; (match = secretFieldPrefix.exec(text)); ) {
    if (!secretKeyName.test(match[1])) continue
    secretFieldValue.lastIndex = match.index + match[0].length
    const val = secretFieldValue.exec(text)
    if (!val) continue
    out += text.slice(last, match.index) + match[1] + '[REDACTED]'
    last = secretFieldPrefix.lastIndex = val.index + val[0].length
  }
  return last === 0 ? text : out + text.slice(last)
}

export function safeSlice(text, limit) {
  if (typeof text !== 'string') return ''
  if (limit === Infinity || limit === undefined) return text
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) return ''
  if (limit >= text.length) return text
  let end = Math.trunc(limit)
  if (end > 0 && end < text.length) {
    const hi = text.charCodeAt(end - 1), lo = text.charCodeAt(end)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end--
  }
  return text.slice(0, end)
}

// 'https://<token>@…' and 'https://<token>:@…': a token stands where a name would. A short name of letters only (https://kim@…) is shown, and so is what only holds the
// place of a token in code: a variable or a blank ({token}, ${process.env.GH_TOKEN}, %s), when what stands in it is short or says what it is for, or words that say so (YOUR_GITHUB_TOKEN, personal-access-token). What may be a token itself is masked.
const addressName = /(?<![a-z0-9+.-])((?:[a-z][a-z0-9.-]{0,16}\+)?https?:\/\/)([\p{L}\p{N}._~%+=${}-]{1,2048}):?@/giu
const heldPlace = /^(?:\$?\{{1,2}([^{}%$]*)\}{1,2}|\$([^{}%$]+)|%([^{}%$]+)%|%[a-z])$/u, partOfName = /^(?:(?:\p{Lu}{0,14}|[\p{Ll}\p{Lo}]{0,14}|\p{Ll}{0,12}(?:\p{Lu}{1,4}\p{Ll}{2,12}){1,5}\p{Lu}{0,4})\d{0,2}|[\p{L}\p{N}]{1,6})$/u // TOKEN, token2, accessToken, K8S; not 3f786850e…
const saysToken = /(?:^|[._-]|(?<=\p{Ll})(?=\p{Lu}))(?:tokens?|secrets?|password|credentials?|TOKENS?|SECRETS?|PASSWORD|CREDENTIALS?|Tokens?|Secrets?|Password|Credentials?|pat|PAT|key|KEY|Key|user|USER|User|username|USERNAME|Username)(?=$|\d|[._-]|\p{Lu}\p{Ll})/u
const tokenHead = /(?:gh[pousr]_|github_pat_|gl(?:pat|dt|cbt|rt|ptt|oas|ft)-|dckr_(?:pat|oat)_|xox[abeprs]-|pypi-|sb_secret_|AT(?:BB|CTT|ATT))[\p{L}\p{N}_-]{6}/u // what a service writes before a token of its own, also behind words ({token_glpat-…})
function plainAddressName(name) {
  if (tokenHead.test(name)) return false
  const held = heldPlace.exec(name)
  if (held) { const inside = held[1] ?? held[2] ?? held[3] ?? ''; return inside.split(/[._-]/).every(part => partOfName.test(part)) && (inside.length <= 12 || /^\$\{?\w+\}?$/.test(name) || saysToken.test(inside)) }
  return /^\p{L}[\p{L}._-]{0,14}$/u.test(name) || (/^(?:[a-z]{1,12}(?:[_-](?=.)|$)){2,}$|^(?:[A-Z]{1,12}(?:[_-](?=.)|$)){2,}$/.test(name) && /(?:^|[_-])(?:your|token|pat)(?:[_-]|$)/i.test(name))
}

// No raw tool arguments/results, diffs, environment or reasoning enter public state.
// Text that is intentionally public still gets common credential patterns redacted.
export function publicText(value, limit = MAX_TEXT) {
  if (typeof value !== 'string') return ''
  const redacted = redactSecretFields(redactCredentialFlags(value.replace(/[\uFDD0-\uFDD2]/g, '\uFFFD'))
    .replace(/\uFDD0([^\uFDD0\uFDD1]*)\uFDD1/g, (match, value) => masked(value) + '\uFDD1')
    .replace(/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,24}:\/\/)[^\s/@:]{1,128}:[^\s/@]{1,256}@/gi, '$1[REDACTED]@')
    .replace(addressName, (match, scheme, name) => (plainAddressName(name) ? match : `${scheme}[REDACTED]@`))
    .replace(/(\b(?:proxy-)?authorization\s*[:=]\s*)Digest\s+[^"'\r\n\uFDD1]*/gi, (match, prefix) => masked(match, prefix))
    .replace(/(\b(?:proxy-)?authorization\s*[:=]\s*)(?:(?:basic|bearer|token|negotiate)\s+)?(?:"[^"\n]*"|'[^'\n]*'|[^\s"'\uFDD1]+)/gi, (match, prefix) => masked(match, prefix))
    .replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^"'\r\n\uFDD1]*/gi, '$1[REDACTED]')
    .replace(/-----BEGIN [^-]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [^-]{0,40}PRIVATE KEY-----|$)/gi, match => masked(match, '', '[REDACTED PRIVATE KEY]'))
    .replace(/\b(?:sk-[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|xox[baprs]-[A-Za-z0-9-]+)(?![A-Za-z0-9_-])/g, '[REDACTED]')
    .replace(/\b(?:(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})(?![A-Za-z0-9_-])/gi, '[REDACTED]')
    .replace(/(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+={0,2}(?![A-Za-z0-9_=-])/g, '[REDACTED]')
    .replace(/\b(Bearer[ \t]+)\S+/gi, '$1[REDACTED]')
    .replace(basicAuthToken, (match, prefix, tok) => (isPlausibleBasicToken(tok) ? prefix + '[REDACTED]' : match))
    .replace(koSecretField, '$1[REDACTED]'))
    .replace(/([?&](?:token|key|code|secret|access_token|api_key)=)[^&#\s]+/gi, '$1[REDACTED]')
    .replace(/[\uFDD0-\uFDD2]/g, '')
  return safeSlice(redacted, limit)
}

export function publicNetworkContext(value) {
  if (!value || typeof value !== 'object') return null
  const { host, protocol } = value
  if (typeof host !== 'string' || host.length > 260 || !/^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?|\[[0-9a-f:]+\](?::\d{1,5})?)$/i.test(host)) return null
  // Values generated by CLI 0.156.1's NetworkApprovalProtocol schema.
  if (!['http', 'https', 'socks5Tcp', 'socks5Udp'].includes(protocol)) return null
  return { host, protocol }
}

export const ERROR_KINDS = ['auth', 'quota', 'permission', 'network', 'model', 'unknown']

// CodexErrorInfo string variants of the codex 0.162.1 app-server schema
// (ErrorNotification/TurnCompleted TurnError) by recovery: auth = sign in again,
// quota = wait for reset or another account, permission = policy/sandbox/
// approval block, network = retry the connection, model = change the request
// or start a new conversation. 'other' carries no cause and falls through.
const CODEX_ERROR_KINDS = new Map([
  ['unauthorized', 'auth'],
  ['usageLimitExceeded', 'quota'], ['rateLimitExceeded', 'quota'],
  ['apiKeySpendLimitExceeded', 'quota'], ['projectSpendLimitExceeded', 'quota'], ['organizationSpendLimitExceeded', 'quota'],
  ['cyberPolicy', 'permission'], ['misalignmentPolicyViolation', 'permission'], ['tooManyDenials', 'permission'], ['sandboxError', 'permission'],
  ['serverOverloaded', 'network'], ['internalServerError', 'network'],
  ['contextWindowExceeded', 'model'], ['sessionBudgetExceeded', 'model'], ['flexUnavailable', 'model'], ['badRequest', 'model'],
  ['threadRollbackFailed', 'unknown'],
])
// Object variants carrying an optional upstream httpStatusCode.
const CODEX_TRANSPORT_ERRORS = ['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts']
const HTTP_STATUS_KINDS = new Map([[401, 'auth'], [403, 'permission'], [429, 'quota']])
// Bridge-issued codes whose cause is unambiguous; other codes stay unknown.
// Engine codes mirror ENGINE_ERRORS in engine-adapter.mjs (a test keeps them equal).
const BRIDGE_CODE_KINDS = new Map([['LOGIN_REQUIRED', 'auth'], ['CONNECTION_LOST', 'network'], ['BRIDGE_OFFLINE', 'network'], ['RPC_TIMEOUT', 'network'],
  ['ENGINE_LOGIN_REQUIRED', 'auth'], ['ENGINE_PROFILE_MISMATCH', 'auth'], ['ENGINE_UNAVAILABLE', 'network']])
// Last resort for messages without a structured cause (e.g. JSON-RPC rejects).
const MESSAGE_KINDS = [
  ['quota', /\b(?:usage limit|rate limit|quota exceeded)\b/i],
  ['auth', /\b(?:unauthori[sz]ed|not (?:logged|signed) in|(?:log|sign) in again|re-?authenticate|token (?:has )?expired)\b/i],
  ['permission', /\b(?:permission denied|forbidden|access denied|not permitted)\b/i],
  ['network', /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network error|stream disconnected|connection (?:refused|reset|closed|lost)|is not connected)\b/i],
]

function codexInfoKind(info) {
  if (typeof info === 'string') return CODEX_ERROR_KINDS.get(info) || null
  if (!info || typeof info !== 'object' || Array.isArray(info)) return null
  if (Object.hasOwn(info, 'activeTurnNotSteerable')) return 'unknown'
  const variant = CODEX_TRANSPORT_ERRORS.find(name => Object.hasOwn(info, name))
  if (!variant) return null
  return HTTP_STATUS_KINDS.get(info[variant]?.httpStatusCode) || 'network'
}

export function publicErrorKind(error, code) {
  const fromInfo = error && typeof error === 'object' ? codexInfoKind(error.codexErrorInfo) : null
  if (fromInfo) return fromInfo
  const fromCode = BRIDGE_CODE_KINDS.get(String(code)) || (typeof error?.code === 'string' ? BRIDGE_CODE_KINDS.get(error.code) : null)
  if (fromCode) return fromCode
  const message = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : ''
  return MESSAGE_KINDS.find(([, pattern]) => pattern.test(message.slice(0, 2000)))?.[0] || 'unknown'
}

// What stopped a turn, for the causes a person can act on: Codex CodexErrorInfo names and Claude's own code tokens.
// The screen says it in Korean; `message` keeps the engine's words.
export const STOP_CAUSES = new Map([
  ['contextWindowExceeded', 'too-long'], ['prompt_too_long', 'too-long'],
  ['sessionBudgetExceeded', 'budget'],
  ['flexUnavailable', 'model-busy'], ['model_not_found', 'model-missing'],
  ['max_output_tokens', 'answer-too-long'],
  ['error_max_turns', 'steps'], ['max_turns', 'steps'],
  ['badRequest', 'refused'], ['invalid_request', 'refused'],
])
function stopCause(error, origin) {
  if (!error || typeof error !== 'object') return null
  const own = typeof error.code === 'string' ? STOP_CAUSES.get(error.code) : null
  // Claude's failures all travel as one Codex name per kind; only its own token tells them apart.
  return own || (origin !== 'claude' && typeof error.codexErrorInfo === 'string' ? STOP_CAUSES.get(error.codexErrorInfo) : null) || null
}

// code/origin/message are unchanged; kind is added, cause when it is known, and retryAt (quota reset,
// epoch ms) only when the caller or a bridge error supplies one.
export function publicError(error, code = 'CHAT_ERROR', origin = 'bridge', { retryAt } = {}) {
  const result = { code: String(code), origin, message: publicText(extractErrorText(error), 2000) || 'Codex request failed', kind: publicErrorKind(error, code) }
  const cause = stopCause(error, origin)
  if (cause) result.cause = cause
  // Only bridge-made Error objects may carry retryAt; native payloads cannot.
  const resetAt = publicEpochMs(retryAt ?? (error instanceof Error ? error.retryAt : undefined))
  if (resetAt !== null) result.retryAt = resetAt
  return result
}

export function chatError(code, message, httpStatus = 400) {
  return Object.assign(new Error(message), { code, httpStatus })
}

export function validateChatCwd(body) {
  if (body.cwd === undefined) return undefined
  if (typeof body.cwd !== 'string' || !path.isAbsolute(body.cwd) || body.cwd.includes('\0')) {
    throw chatError('INVALID_CWD', 'cwd must be an absolute local path')
  }
  return body.cwd
}

const artifactExtensions = new Set(['.pdf', '.docx', '.xlsx', '.xls', '.pptx', '.csv', '.tsv', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp', '.gif'])
const scriptExtensions = /\.(?:[cm]?js|jsx|tsx?|sh|bash|zsh|fish|py|rb|pl|php|ps1|bat|cmd|exe|app|html?|svg|wasm)$/i

export async function verifyLocalFile(candidate, { artifact = false } = {}) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate) || /[\u0000-\u001f]/.test(candidate)) return null
  if (candidate.startsWith('//') || isProtectedUnlessKeynote(candidate)) return null
  if (artifact && (!artifactExtensions.has(path.extname(candidate).toLowerCase()) || scriptExtensions.test(candidate))) return null
  try {
    const canonical = await realpath(candidate)
    if (isProtectedUnlessKeynote(canonical)) return null
    if (artifact && (!artifactExtensions.has(path.extname(canonical).toLowerCase()) || scriptExtensions.test(canonical))) return null
    const info = await stat(canonical)
    if (!info.isFile() || (artifact && (info.mode & 0o111))) return null
    if ((isKeyFileName(candidate) || isKeyFileName(canonical)) && !isKeynoteFile(canonical)) return null
    if (info.nlink > 1 && isHardLinkToProtected(canonical)) return null
    return canonical
  } catch { return null }
}

// Only explicit Markdown file links. Ordinary text, URLs, labels and commands
// are never evidence of a file write, nor are they converted into documents.
export function explicitFileLinks(text) {
  const links = []
  for (const match of String(text || '').matchAll(/\[([^\]\n]{1,160})\]\((?:<([^>\n]+)>|(\/[^)\n]+))\)/g)) {
    const raw = (match[2] || match[3] || '').replace(/:\d+(?::\d+)?$/, '')
    if (path.isAbsolute(raw) && !raw.startsWith('//')) links.push({ label: publicText(match[1], 160), path: raw })
    if (links.length === 20) break
  }
  return links
}
