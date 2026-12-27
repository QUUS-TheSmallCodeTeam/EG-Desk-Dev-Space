// A small, conservative reader of one shell command line, for the command gate (egdesk-terminal-command-gate.mjs).
// It does not run or expand anything. It recovers the simple commands a line would run, in order, with:
//   - quoting ('…', "…", \x), comments, line continuations;
//   - separators ; && || & newline, pipelines | |&, subshells ( … ) (a cd inside does not leak out), { … } groups;
//   - redirections (> >> < 2> &> >& <> and the fd forms), here-strings <<< and here-documents <<EOF … EOF (their text is kept
//     as the command's standard input);
//   - command substitution $( … ) and `…`, process substitution <( … ) >( … ): their inner commands are read too (they run);
//     a word that contains one, or a $variable, is "dynamic" (its value is not known before it runs).
// What it cannot know it says so (dynamic), so a caller can treat it as unknown rather than as harmless.
export const SHELL_PARSE_LIMITS = Object.freeze({ chars: 8000, depth: 4, commands: 64 })

const ANSI_C_ESCAPES = Object.freeze({ a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' })

function readAnsiC(text, start) {
  let value = '', j = start
  while (j < text.length && text[j] !== "'") {
    if (text[j] === '\\' && j + 1 < text.length) {
      const next = text[j + 1]
      if (Object.hasOwn(ANSI_C_ESCAPES, next)) { value += ANSI_C_ESCAPES[next]; j += 2; continue }
      if (next === 'x') {
        const hex = /^[0-9A-Fa-f]{1,2}/.exec(text.slice(j + 2))
        if (hex) {
          const code = Number.parseInt(hex[0], 16)
          if (code !== 0) value += String.fromCharCode(code)
          j += 2 + hex[0].length; continue
        }
      }
      if (next === 'u' || next === 'U') {
        const max = next === 'u' ? 4 : 8
        const hex = new RegExp(`^[0-9A-Fa-f]{1,${max}}`).exec(text.slice(j + 2))
        if (hex) {
          const cp = Number.parseInt(hex[0], 16)
          if (cp > 0 && cp <= 0x10ffff) value += (cp >= 0xd800 && cp <= 0xdfff) ? '\uFFFD' : String.fromCodePoint(cp)
          j += 2 + hex[0].length; continue
        }
      }
      if (next >= '0' && next <= '7') {
        const oct = /^[0-7]{1,3}/.exec(text.slice(j + 1))
        const code = Number.parseInt(oct[0], 8) & 0xff
        if (code !== 0) value += String.fromCharCode(code)
        j += 1 + oct[0].length; continue
      }
      value += '\\' + next; j += 2; continue
    }
    value += text[j]; j++
  }
  return { value, end: j < text.length ? j + 1 : text.length }
}

function readBacktick(text, start, inDoubleQuote) {
  let inner = '', j = start
  while (j < text.length) {
    const c = text[j]
    if (c === '`') return { inner, end: j + 1 }
    if (c === '\\' && j + 1 < text.length) {
      const next = text[j + 1]
      if (next === '\n') { j += 2; continue }
      if (next === '$' || next === '`' || next === '\\' || (inDoubleQuote && next === '"')) { inner += next; j += 2; continue }
      inner += '\\' + next; j += 2; continue
    }
    inner += c; j++
  }
  return { inner, end: text.length }
}

function readBalanced(text, start) {
  const makeFrame = frameStart => ({
    start: frameStart,
    depth: 1,
    quote: null,
    braceDepth: 0,
    innerQuote: null,
    caseStack: [],
    curWord: '',
    atCmdStart: true,
  })
  const frames = [makeFrame(start)]
  const finishWord = frame => {
    if (!frame.curWord) return
    if (frame.curWord === 'case' && frame.atCmdStart) frame.caseStack.push({ awaitingIn: true, inPat: false, patParen: false })
    else if (frame.curWord === 'in' && frame.caseStack.length && frame.caseStack[frame.caseStack.length - 1].awaitingIn) {
      frame.caseStack[frame.caseStack.length - 1].awaitingIn = false
      frame.caseStack[frame.caseStack.length - 1].inPat = true
    } else if (frame.curWord === 'esac' && frame.caseStack.length) {
      frame.caseStack.pop()
      frame.atCmdStart = true
    } else if (['if', 'then', 'else', 'elif', 'do', '{', '!'].includes(frame.curWord)) {
      frame.atCmdStart = true
    } else {
      frame.atCmdStart = false
    }
    frame.curWord = ''
  }
  for (let j = start; j < text.length; j++) {
    const frame = frames[frames.length - 1]
    const c = text[j]
    if (frame.quote) {
      if (frame.quote === '"') {
        if (frame.innerQuote) {
          if (c === '\\' && frame.innerQuote === '"') { j++; continue }
          if (c === '$' && text[j + 1] === '(' && frame.innerQuote === '"') { frames.push(makeFrame(j + 2)); j++; continue }
          if (c === '`' && frame.innerQuote === '"') { const r = readBacktick(text, j + 1, true); j = r.end - 1; continue }
          if (c === frame.innerQuote) frame.innerQuote = null
          continue
        }
        if (c === '\\') { j++; continue }
        if (c === '$' && text[j + 1] === '(') { frames.push(makeFrame(j + 2)); j++; continue }
        if (c === '`') { const r = readBacktick(text, j + 1, true); j = r.end - 1; continue }
        if (c === '$' && text[j + 1] === '{') { frame.braceDepth++; j++; continue }
        if (frame.braceDepth > 0) {
          if (c === '"' || c === "'") { frame.innerQuote = c; continue }
          if (c === '}') { frame.braceDepth--; continue }
          continue
        }
        if (c === '"') frame.quote = null
        continue
      }
      if (c === '\\' && frame.quote === "$'") { j++; continue }
      if (c === (frame.quote === "$'" ? "'" : frame.quote)) frame.quote = null
      continue
    }
    if (c === '$' && text[j + 1] === "'") { finishWord(frame); frame.quote = "$'"; j++; continue }
    if (c === '$' && text[j + 1] === '"') { finishWord(frame); frame.quote = '"'; j++; continue }
    if (c === "'" || c === '"') { finishWord(frame); frame.quote = c; continue }
    if (c === '\\') { frame.curWord += text[j + 1] ?? ''; j++; continue }
    if (c === '#' && (j === frame.start || /[\s;&|()<>]/.test(text[j - 1]))) {
      finishWord(frame)
      const nl = text.indexOf('\n', j)
      if (nl < 0) return { inner: text.slice(start), end: text.length }
      frame.atCmdStart = true
      j = nl; continue
    }
    if (c === '`') { finishWord(frame); const r = readBacktick(text, j + 1, false); j = r.end - 1; continue }
    if (c === '$' && text[j + 1] === '(') { finishWord(frame); frames.push(makeFrame(j + 2)); j++; continue }
    if (c === ';' && (text[j + 1] === ';' || text[j + 1] === '&')) {
      finishWord(frame)
      if (frame.caseStack.length) {
        frame.caseStack[frame.caseStack.length - 1].inPat = true
        frame.caseStack[frame.caseStack.length - 1].patParen = false
      }
      frame.atCmdStart = true
      j += text[j + 1] === ';' && text[j + 2] === '&' ? 2 : 1
      continue
    }
    if (c === ';' || c === '&' || c === '|' || c === '\n') {
      finishWord(frame)
      if (!(c === '|' && frame.caseStack.length && frame.caseStack[frame.caseStack.length - 1].inPat)) frame.atCmdStart = true
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') { finishWord(frame); continue }
    if (c === '(') {
      finishWord(frame)
      if (frame.caseStack.length && frame.caseStack[frame.caseStack.length - 1].inPat && !frame.caseStack[frame.caseStack.length - 1].patParen) {
        frame.caseStack[frame.caseStack.length - 1].patParen = true
      } else {
        frame.depth++
        frame.atCmdStart = true
      }
      continue
    }
    if (c === ')') {
      finishWord(frame)
      if (frame.caseStack.length && frame.caseStack[frame.caseStack.length - 1].inPat) {
        frame.caseStack[frame.caseStack.length - 1].inPat = false
        frame.caseStack[frame.caseStack.length - 1].patParen = false
        frame.atCmdStart = true
      } else if (--frame.depth === 0) {
        if (frames.length > 1) frames.pop()
        else return { inner: text.slice(start, j), end: j + 1 }
      }
      continue
    }
    frame.curWord += c
  }
  return { inner: text.slice(start), end: text.length }
}

function heredocSubs(body) {
  const subs = []
  for (let j = 0; j < body.length;) {
    const c = body[j]
    if (c === '\\' && j + 1 < body.length) { j += 2; continue }
    if (c === '$' && body[j + 1] === '(') { const r = readBalanced(body, j + 2); subs.push(r.inner); j = r.end; continue }
    if (c === '`') { const r = readBacktick(body, j + 1, false); subs.push(r.inner); j = r.end; continue }
    j++
  }
  return subs
}

const MAX_NUL_SCAN_CHARS = 1024 * 1024

function safeShellText(input) {
  const raw = typeof input === 'string' ? input : (typeof input === 'number' || typeof input === 'boolean') ? String(input) : ''
  const limit = SHELL_PARSE_LIMITS.chars
  if (!raw.includes('\0')) return raw.slice(0, limit).toWellFormed()
  const scanLimit = Math.min(raw.length, MAX_NUL_SCAN_CHARS)
  let out = ''
  for (let offset = 0; offset < scanLimit && out.length < limit; offset += limit) {
    const chunk = raw.slice(offset, Math.min(scanLimit, offset + limit)).replace(/\0/g, '')
    if (chunk) out += chunk
  }
  return out.slice(0, limit).toWellFormed()
}

/** Tokens: { t: 'w', v, dyn, subs: [inner text], proc? } | { t: 'op', v } | { t: 'doc', v, subs? } (here-document text). */
export function lexShell(input) {
  const text = safeShellText(input)
  const tokens = []
  let word = null, i = 0, parens = 0
  const docs = [] // pending here-document delimiters
  const start = () => { if (!word) word = { t: 'w', v: '', dyn: false, subs: [], quoted: false } }
  const end = () => { if (word) { delete word.quoted; tokens.push(word); word = null } }
  const substitute = (inner, mark) => { start(); word.subs.push(inner); word.dyn = true; word.v += mark }
  while (i < text.length) {
    const c = text[i], two = text.slice(i, i + 2), three = text.slice(i, i + 3)
    if (c === '\\') { if (text[i + 1] === '\n') { i += 2; continue } start(); word.quoted = true; word.v += text[i + 1] ?? ''; i += 2; continue }
    if (c === "'") { start(); word.quoted = true; const j = text.indexOf("'", i + 1), stop = j < 0 ? text.length : j; word.v += text.slice(i + 1, stop); i = stop + 1; continue }
    if (c === '$' && text[i + 1] === "'") { start(); word.quoted = true; const r = readAnsiC(text, i + 2); word.v += r.value; i = r.end; continue }
    if (c === '"' || (c === '$' && text[i + 1] === '"')) {
      start(); word.quoted = true; i += c === '$' ? 2 : 1
      let braceDepth = 0, innerQuote = null
      while (i < text.length) {
        const ch = text[i]
        if (innerQuote) {
          if (ch === '\\' && innerQuote === '"' && i + 1 < text.length) {
            const next = text[i + 1]
            if (next === '\n') { i += 2; continue }
            if (next === '$' || next === '`' || next === '"' || next === '\\') { word.v += next; i += 2; continue }
            word.v += '\\' + next; i += 2; continue
          }
          if (ch === '$' && text[i + 1] === '(' && innerQuote === '"') { const r = readBalanced(text, i + 2); substitute(r.inner, '$(…)'); i = r.end; continue }
          if (ch === '`' && innerQuote === '"') { const r = readBacktick(text, i + 1, true); substitute(r.inner, '`…`'); i = r.end; continue }
          if (ch === innerQuote) { innerQuote = null; word.v += ch; i++; continue }
          word.v += ch; i++; continue
        }
        if (braceDepth === 0 && ch === '"') break
        if (ch === '\\' && i + 1 < text.length) {
          const next = text[i + 1]
          if (next === '\n') { i += 2; continue }
          if (next === '$' || next === '`' || next === '"' || next === '\\') { word.v += next; i += 2; continue }
          word.v += '\\' + next; i += 2; continue
        }
        if (ch === '$' && text[i + 1] === '(') { const r = readBalanced(text, i + 2); substitute(r.inner, '$(…)'); i = r.end; continue }
        if (ch === '`') { const r = readBacktick(text, i + 1, true); substitute(r.inner, '`…`'); i = r.end; continue }
        if (ch === '$' && text[i + 1] === '{') { word.dyn = true; braceDepth++; word.v += '${'; i += 2; continue }
        if (braceDepth > 0) {
          if (ch === '"' || ch === "'") { innerQuote = ch; word.v += ch; i++; continue }
          if (ch === '}') { braceDepth--; word.v += '}'; i++; continue }
        }
        if (ch === '$' && /[A-Za-z_{@*#?!$0-9]/.test(text[i + 1] ?? '')) word.dyn = true
        word.v += ch; i++
      }
      if (i < text.length && text[i] === '"') i++
      continue
    }
    if (c === '$' && text[i + 1] === '(') { const r = readBalanced(text, i + 2); substitute(r.inner, '$(…)'); i = r.end; continue }
    if (c === '`') { const r = readBacktick(text, i + 1, false); substitute(r.inner, '`…`'); i = r.end; continue }
    if ((c === '<' || c === '>') && text[i + 1] === '(') { end(); const r = readBalanced(text, i + 2); tokens.push({ t: 'w', v: `${c}(…)`, dyn: true, subs: [r.inner], proc: true }); i = r.end; continue }
    if (!word && c === '=' && text[i + 1] === '(') { const r = readBalanced(text, i + 2); tokens.push({ t: 'w', v: '=(…)', dyn: true, subs: [r.inner], proc: true }); i = r.end; continue }
    if (c === '$') { start(); if (/[A-Za-z_{@*#?!$0-9]/.test(text[i + 1] ?? '')) word.dyn = true; word.v += c; i++; continue }
    if (c === '\n') {
      end(); tokens.push({ t: 'op', v: '\n' }); i++
      while (docs.length) { // here-document bodies follow the line that opened them
        const { delimiter, strip, quoted } = docs.shift(), lines = []
        while (i < text.length) {
          const j = text.indexOf('\n', i), stop = j < 0 ? text.length : j, line = text.slice(i, stop)
          i = stop + 1
          if ((strip ? line.replace(/^\t+/, '') : line) === delimiter) break
          lines.push(line)
        }
        const body = lines.join('\n')
        tokens.push({ t: 'doc', v: body, ...(quoted ? {} : { subs: heredocSubs(body) }) })
      }
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') { end(); i++; continue }
    if (c === '#' && !word) { const j = text.indexOf('\n', i); i = j < 0 ? text.length : j; continue }
    if (three === '<<<') { end(); tokens.push({ t: 'op', v: '<<<' }); i += 3; continue }
    if (two === '<<') {
      end(); const strip = text[i + 2] === '-'; i += strip ? 3 : 2
      while (text[i] === ' ' || text[i] === '\t') i++
      let delimiter = '', quoted = false
      while (i < text.length && !/[\s;&|<>()]/.test(text[i])) {
        if (text[i] === "'") { quoted = true; const j = text.indexOf("'", i + 1), stop = j < 0 ? text.length : j; delimiter += text.slice(i + 1, stop); i = stop + 1; continue }
        if (text[i] === '"') {
          quoted = true; i++
          while (i < text.length && text[i] !== '"') {
            if (text[i] === '\\' && i + 1 < text.length) { delimiter += text[i + 1]; i += 2; continue }
            delimiter += text[i]; i++
          }
          i++; continue
        }
        if (text[i] === '\\' && i + 1 < text.length) { quoted = true; delimiter += text[i + 1]; i += 2; continue }
        delimiter += text[i]; i++
      }
      tokens.push({ t: 'op', v: '<<' }); docs.push({ delimiter, strip, quoted }); continue
    }
    if (c === '<' || c === '>' || (c === '&' && text[i + 1] === '>')) {
      let fd = null
      if (word && !word.quoted && /^\d+$/.test(word.v) && !word.dyn) { fd = word.v; word = null } // an unquoted file descriptor number
      end()
      let op = c; i++
      if (c === '&') { op = '&>'; i++ }
      if (text[i] === '>' || text[i] === '&' || (c === '<' && text[i] === '>') || (c === '>' && text[i] === '|')) { op += text[i]; i++ }
      if (op.endsWith('&')) {
        const dupMatch = /^[ \t]*(\d+-?|-)(?=$|[\s;&|<>()])/.exec(text.slice(i))
        if (dupMatch) { i += dupMatch[0].length; tokens.push({ t: 'op', v: 'dup', fd, op, target: dupMatch[1] }); continue } // 2>&1, 1>&2, 2>&10, >&-: no file
      }
      tokens.push({ t: 'op', v: 'redir', fd, op }); continue
    }
    if (three === ';;&') { end(); tokens.push({ t: 'op', v: ';;&' }); i += 3; continue }
    if (two === '&&' || two === '||' || two === '|&' || two === ';;' || two === ';&') { end(); tokens.push({ t: 'op', v: two === '|&' ? '|' : two }); i += 2; continue }
    if (c === ';' || c === '&' || c === '|') { end(); tokens.push({ t: 'op', v: c }); i++; continue }
    if (c === '(' && !word) { parens++; tokens.push({ t: 'op', v: c }); i++; continue }
    if (c === ')' && (parens > 0 || !word)) { end(); if (parens > 0) parens--; tokens.push({ t: 'op', v: c }); i++; continue }
    start(); word.v += c; i++
  }
  end()
  return tokens
}

/**
 * parseShell(text) → the simple commands in order:
 *   { words: [{ v, dyn, subs }], redirects: [{ target, dyn, subs, op, fd? }], dups?: [{ fd, op, target }], stdin: [text], heredoc: boolean, pipedFrom: index | null, group: depth, scope: 'open'|'close'|undefined }
 * Subshell boundaries are kept as { scope: 'open' } / { scope: 'close' } entries so a caller can restore the working directory.
 */
export function parseShell(text) {
  const tokens = lexShell(text)
  const out = []
  let cur = null, pipeFrom = null, pendingRedirect = null, pendingString = false, pendingDoc = 0
  const caseStack = []
  const fresh = () => ({ words: [], redirects: [], stdin: [], heredoc: false, pipedFrom: null })
  const pushSubsOnly = subs => {
    if (!subs?.length) return
    const hidden = fresh()
    hidden.words.push({ v: '', dyn: true, subs, hidden: true })
    out.push(hidden)
  }
  const finish = (piped = false) => {
    pendingRedirect = null
    pendingString = false
    if (cur && (cur.words.length || cur.stdin.length || cur.redirects.length || cur.dups?.length)) {
      cur.pipedFrom = pipeFrom
      out.push(cur)
      pipeFrom = piped ? out.length - 1 : null
    } else if (!piped) pipeFrom = null
    cur = null
  }
  for (const token of tokens) {
    if (out.length >= SHELL_PARSE_LIMITS.commands) break
    if (token.t === 'doc') { // the body of the oldest open here-document, for the command that opened it
      const owner = out.find(entry => entry.heredocOpen > 0)
      if (owner) {
        owner.stdin.push(token.v)
        if (token.subs?.length) owner.words.push({ v: '', dyn: true, subs: token.subs, hidden: true })
        owner.heredocOpen--
        if (!owner.heredocOpen) delete owner.heredocOpen
      }
      continue
    }
    const topCase = caseStack.length ? caseStack[caseStack.length - 1] : null
    if (topCase && topCase.stage !== 'body') {
      if (topCase.stage === 'word') {
        if (token.t === 'w') {
          if (token.subs?.length) pushSubsOnly(token.subs)
          if (token.v === 'in' && !token.dyn) topCase.stage = 'pat'
        }
        continue
      }
      if (topCase.stage === 'pat') {
        if (token.t === 'op') {
          if (token.v === ')') topCase.stage = 'body'
          continue
        }
        if (token.subs?.length) pushSubsOnly(token.subs)
        if (token.v === 'esac' && !token.dyn) { caseStack.pop(); continue }
        if (token.v.endsWith(')')) topCase.stage = 'body'
        continue
      }
    }
    if (token.t === 'op') {
      if (token.v === 'redir') { pendingRedirect = { fd: token.fd ?? null, op: token.op }; continue }
      if (token.v === 'dup') { cur ??= fresh(); (cur.dups ??= []).push({ fd: token.fd ?? null, op: token.op, target: token.target }); continue }
      if (token.v === '<<<') { pendingString = true; continue }
      if (token.v === '<<') { cur ??= fresh(); cur.heredoc = true; pendingDoc++; continue }
      const docs = pendingDoc; pendingDoc = 0
      if (cur && docs) cur.heredocOpen = docs
      if (token.v === '|') { finish(true); continue }
      if (token.v === ';;' || token.v === ';&' || token.v === ';;&') { finish(); if (topCase) topCase.stage = 'pat'; continue }
      if (token.v === '(') { finish(); out.push({ scope: 'open' }); continue }
      if (token.v === ')') { finish(); out.push({ scope: 'close' }); continue }
      finish(); continue
    }
    if (!cur?.words.length && !pendingRedirect && !pendingString && token.v === 'case' && !token.dyn) {
      caseStack.push({ stage: 'word' })
      continue
    }
    if (!cur?.words.length && !pendingRedirect && !pendingString && token.v === 'esac' && !token.dyn && topCase) {
      caseStack.pop()
      continue
    }
    cur ??= fresh()
    if (pendingRedirect) {
      cur.redirects.push({ target: token.v, dyn: token.dyn, subs: token.subs, op: pendingRedirect.op, ...(pendingRedirect.fd !== null ? { fd: pendingRedirect.fd } : {}) })
      pendingRedirect = null; continue
    }
    if (pendingString) { cur.stdin.push(token.v); cur.hereString = true; pendingString = false; if (token.subs.length) cur.words.push({ v: '', dyn: true, subs: token.subs, hidden: true }); continue }
    // reserved words that only shape control flow: the command after them is what runs
    if (!cur.words.length && ['{', '}', 'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', 'fi', 'done', 'esac'].includes(token.v) && !token.dyn) continue
    cur.words.push(token)
  }
  if (cur && pendingDoc) cur.heredocOpen = pendingDoc
  finish()
  for (const entry of out) delete entry.heredocOpen
  return out
}
