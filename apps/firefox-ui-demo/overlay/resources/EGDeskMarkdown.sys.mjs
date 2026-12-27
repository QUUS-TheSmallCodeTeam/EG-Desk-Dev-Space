import { usableArtifact } from './EGDeskChatState.sys.mjs';

// Deliberately small renderer: retain the existing fences, emphasis, code and
// web links, while treating code/link destinations as opaque before emphasis.
const control = /[\u0000-\u001f\u007f]/;
const unsafeUrlChars = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const loneSurrogate = /[\uD800-\uDFFF]/u;
const word = value => typeof value === 'string' && /[\p{L}\p{N}_]/u.test(value);
const space = value => value === undefined || typeof value === 'string' && /\s/.test(value);
const unescape = text => text.replace(/\\([\\`*_[\]()<> ])/g, '$1');
function textToken(tokens, value) {
  if (!value) return;
  const last = tokens.at(-1);
  if (last?.type === 'text') last.value += value;
  else tokens.push({ type: 'text', value });
}

const AUTO_LINK_Y = /<(https?:\/\/[^<>\s]+)>/iy;
const HTML_TAG_Y = /<\/?[A-Za-z][^>]*>/y;
const BARE_URL_Y = /https?:\/\/[^\s<>]+/iy;

function indexBrackets(text) {
  const closeMap = new Map();
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '[') stack.push(i);
    else if (ch === ']' && stack.length) closeMap.set(stack.pop(), i);
  }
  return closeMap;
}

function indexParens(text) {
  const closeMap = new Map();
  const stack = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '(') stack.push(i);
    else if (ch === ')' && stack.length) closeMap.set(stack.pop(), i);
  }
  return closeMap;
}

function indexBackticks(text) {
  const runs = [];
  for (let i = 0; i < text.length;) {
    if (text[i] === '`') {
      let count = 1;
      while (text[i + count] === '`') count++;
      runs.push({ start: i, count });
      i += count;
    } else i++;
  }
  const nextAt = new Map();
  const closeByStart = new Map();
  for (let idx = runs.length - 1; idx >= 0; idx--) {
    const { start, count } = runs[idx];
    const match = nextAt.get(count);
    if (match !== undefined) closeByStart.set(start, match);
    nextAt.set(count, start);
  }
  return closeByStart;
}

function indexAngleInfo(text) {
  const angleParenClose = new Map();
  const parensInAngle = new Set();
  const unescapedGts = [];
  const stack = [];
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '<') { angle = true; continue; }
    if (ch === '>') { angle = false; unescapedGts.push(i); continue; }
    if (angle) {
      if (ch === '(') parensInAngle.add(i);
      continue;
    }
    if (ch === '(') stack.push(i);
    else if (ch === ')' && stack.length) angleParenClose.set(stack.pop(), i);
  }
  return { angleParenClose, parensInAngle, unescapedGts };
}

function nextGtAfter(unescapedGts, pos) {
  let lo = 0, hi = unescapedGts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (unescapedGts[mid] <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo < unescapedGts.length ? unescapedGts[lo] : -1;
}

function readLink(text, start, bracketClose, parenClose, angleInfo, lastLt, lastGt, lastParen, budget) {
  const close = bracketClose ? bracketClose.get(start) : undefined;
  if (close === undefined || text[close] !== ']' || text[close + 1] !== '(') return null;
  const openParen = close + 1;
  if (openParen >= lastParen) return null;
  let end = -1;
  const nextLt = openParen + 1 <= lastLt ? text.indexOf('<', openParen + 1) : -1;
  const fastEnd = parenClose ? parenClose.get(openParen) : undefined;
  if (nextLt < 0 || (fastEnd !== undefined && fastEnd < nextLt)) {
    end = fastEnd !== undefined ? fastEnd : -1;
  } else if (angleInfo && !angleInfo.parensInAngle.has(openParen)) {
    const mapped = angleInfo.angleParenClose.get(openParen);
    end = mapped !== undefined ? mapped : -1;
  } else {
    let depth = 1;
    for (let pos = openParen + 1; pos < text.length; pos++) {
      if (budget && --budget.remaining < 0) break;
      if (text[pos] === '\\') { pos++; continue; }
      if (text[pos] === '<') {
        if (pos >= lastGt) break;
        const gt = angleInfo ? nextGtAfter(angleInfo.unescapedGts, pos) : text.indexOf('>', pos + 1);
        if (gt < 0) break;
        pos = gt;
        continue;
      }
      if (text[pos] === '(') depth++;
      if (text[pos] === ')' && --depth === 0) { end = pos; break; }
    }
  }
  if (end < 0 || text[end] !== ')') return null;
  let destination = text.slice(close + 2, end).trim();
  if (destination.startsWith('<') && destination.endsWith('>')) destination = destination.slice(1, -1);
  return { token: { type: 'link', label: text.slice(start + 1, close), destination: unescape(destination) }, end: end + 1 };
}

function trimBareUrl(raw) {
  let url = raw.replace(/[.,;!?]+$/, '');
  for (const [open, close] of [['(', ')'], ['[', ']']]) {
    let extra = [...url].filter(c => c === close).length - [...url].filter(c => c === open).length;
    while (extra > 0 && url.endsWith(close)) { url = url.slice(0, -1); extra--; }
  }
  return url;
}

function protectedInline(text, allowLinks) {
  const tokens = [];
  const hasBackticks = text.includes('`');
  const backtickClose = hasBackticks ? indexBackticks(text) : null;
  const canLink = allowLinks && text.includes('[') && text.includes('](') && text.includes(')');
  const bracketClose = canLink ? indexBrackets(text) : null;
  const parenClose = canLink ? indexParens(text) : null;
  const lastLt = text.lastIndexOf('<');
  const lastGt = lastLt >= 0 ? text.lastIndexOf('>') : -1;
  const lastParen = canLink ? text.lastIndexOf(')') : -1;
  const angleInfo = canLink && lastLt >= 0 ? indexAngleInfo(text) : null;
  const linkBudget = { remaining: Math.max(8192, text.length * 4) };
  for (let i = 0; i < text.length;) {
    if (text[i] === '\\' && /[\\`*_[\]()<>]/.test(text[i + 1] || '')) {
      tokens.push({ type: 'literal', value: text[i + 1] }); i += 2; continue;
    }
    if (text[i] === '`') {
      let count = 1;
      while (text[i + count] === '`') count++;
      const end = backtickClose ? backtickClose.get(i) : undefined;
      if (end !== undefined) {
        let value = text.slice(i + count, end).replace(/\r?\n/g, ' ');
        if (/^ .* $/.test(value) && /\S/.test(value)) value = value.slice(1, -1);
        tokens.push({ type: 'code', value }); i = end + count; continue;
      }
      textToken(tokens, '`'.repeat(count)); i += count; continue;
    }
    if (canLink && text[i] === '[') {
      const link = readLink(text, i, bracketClose, parenClose, angleInfo, lastLt, lastGt, lastParen, linkBudget);
      if (link) { tokens.push(link.token); i = link.end; continue; }
    }
    if (text[i] === '<' && i < lastGt) {
      if (allowLinks) {
        AUTO_LINK_Y.lastIndex = i;
        const autoLink = AUTO_LINK_Y.exec(text);
        if (autoLink) {
          tokens.push({ type: 'link', label: autoLink[1], destination: autoLink[1] }); i += autoLink[0].length; continue;
        }
      }
      HTML_TAG_Y.lastIndex = i;
      const html = HTML_TAG_Y.exec(text);
      if (html) { tokens.push({ type: 'literal', value: html[0] }); i += html[0].length; continue; }
    }
    if (allowLinks && (text[i] === 'h' || text[i] === 'H')) {
      BARE_URL_Y.lastIndex = i;
      const bare = BARE_URL_Y.exec(text);
      if (bare) {
        const url = trimBareUrl(bare[0]);
        tokens.push({ type: 'link', label: url, destination: url }); i += url.length; continue;
      }
    }
    textToken(tokens, text[i++]);
  }
  return tokens;
}

const ascii = value => typeof value === 'string' && /[A-Za-z0-9]/.test(value);
export function inlineMarkdown(text, allowLinks = true, keepNames = false) {
  const units = protectedInline(String(text || ''), allowLinks).flatMap(token => token.type === 'text' ? [...token.value] : [token]);
  const closers = { '*': [], '**': [], '_': [], '__': [] };
  const runLength = i => units[i + 1] === units[i] ? 2 : 1;
  // `src/*.js`, `2**3` and `__init__.py` carry the mark as part of the name or the sum.
  const partOfName = (i, length, opening) => {
    if (!keepNames) return false;
    const before = units[i - 1], after = units[i + length];
    // In `**yes**/**no**` and `**10%**/**(b)**` the slash stands between two bold words. In `src/**`, `src/**.js` and `src/**, lib` it is a path.
    const inner = opening ? after : before;
    if (length === 2 && units[i] === '*' && (opening ? before : after) === '/' && !space(inner)
        && !(typeof inner === 'string' && (opening ? /[/*.,;:!?)\]}]/ : /[/*]/).test(inner))) return false;
    return before === '/' || after === '/' || ascii(before) && ascii(after) || after === '.' && ascii(units[i + length + 1]);
  };
  for (let i = 0; i < units.length; i++) {
    const marker = units[i];
    if (!['*', '_'].includes(marker) || units[i - 1] === marker) continue;
    const length = runLength(i);
    if (!space(units[i - 1]) && (marker !== '_' || !word(units[i + length])) && !partOfName(i, length, false)) closers[marker.repeat(length)].push(i);
  }
  const closingAfter = (list, minimum, end) => {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid] < minimum) lo = mid + 1; else hi = mid; }
    return list[lo] < end ? list[lo] : -1;
  };
  const parse = (start, end, depth = 0) => {
    const tokens = [];
    for (let i = start; i < end;) {
      const unit = units[i];
      if (typeof unit !== 'string') { tokens.push(unit); i++; continue; }
      const length = runLength(i);
      if (depth < 8 && ['*', '_'].includes(unit) && units[i - 1] !== unit
          && !space(units[i + length]) && (unit !== '_' || !word(units[i - 1])) && !partOfName(i, length, true)
          && !(keepNames && unit === '*' && length === 1 && ascii(units[i - 1]))) {
        const close = closingAfter(closers[unit.repeat(length)], i + length + 1, end);
        if (close >= 0 && close + length <= end) {
          tokens.push({ type: length === 2 ? 'strong' : 'em', children: parse(i + length, close, depth + 1) });
          i = close + length; continue;
        }
      }
      textToken(tokens, unit); i++;
    }
    return tokens;
  };
  return parse(0, units.length);
}

function localPaths(destination) {
  if (control.test(destination)) return [];
  let path = destination;
  if (/^file:/i.test(path)) {
    const match = path.match(/^file:\/\/([^/]*)(\/[^?#]*)/i);
    if (!match || match[1] && match[1].toLowerCase() !== 'localhost') return [];
    path = match[2];
  }
  if (!/^\/(?!\/)/.test(path)) return [];
  const paths = [path];
  try { const decoded = decodeURIComponent(path); if (!control.test(decoded) && decoded !== path) paths.push(decoded); } catch {}
  return paths;
}

export function verifiedFileLink(destination, context = {}) {
  const ctx = context && typeof context === 'object' ? context : {};
  if (!ctx.answerId || !ctx.conversationId || !ctx.runId) return null;
  for (const path of localPaths(destination)) {
    const artifact = (Array.isArray(ctx.artifacts) ? ctx.artifacts : []).find(item => usableArtifact(item)
      && item.answerId === ctx.answerId && item.conversationId === ctx.conversationId
      && item.runId === ctx.runId && item.target.path === path);
    if (artifact) return artifact;
  }
  return null;
}

const webDestination = value => {
  if (typeof value !== 'string' || !value || unsafeUrlChars.test(value) || loneSurrogate.test(value)) return false;
  if (!/^https?:\/\/[^\s/?#<>"']+[^\s<>"']*$/i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch { return false; }
};
function plainInline(tokens) {
  return tokens.map(token => token.children ? plainInline(token.children) : token.type === 'link' ? plainInline(inlineMarkdown(token.label, false)) : token.value || '').join('');
}

function parseFenceLang(info) {
  const trimmed = String(info || '').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/[\uD800-\uDFFF]/gu, '').trim();
  if (!trimmed) return { label: '', className: '' };
  const token = trimmed.split(/\s+/)[0] || '';
  const safeClass = token.toLowerCase().replace(/[^a-z0-9_+#.-]/g, '');
  const label = trimmed.length > 32 ? token.slice(0, 32) : trimmed;
  return { label, className: safeClass ? `language-${safeClass}` : '' };
}

export function appendCodeBlock(container, body, infoString = '', context = {}) {
  const doc = container.ownerDocument;
  const element = (tag, className) => { const node = doc.createElement(tag); if (className) node.setAttribute('class', className); return node; };
  const cleanBody = String(body || '').replace(/\n$/, '');
  const { label: langLabel, className: langClass } = parseFenceLang(infoString);
  const wrap = element('div', 'egd-codex-code-wrap');
  const head = element('div', 'egd-codex-code-head');
  if (langLabel) {
    const langNode = element('span', 'egd-codex-code-lang');
    langNode.appendChild(doc.createTextNode(langLabel));
    head.appendChild(langNode);
  }
  const copyBtn = element('button', 'egd-codex-code-copy');
  copyBtn.setAttribute('type', 'button');
  copyBtn.setAttribute('data-testid', 'chat-code-copy');
  copyBtn.setAttribute('aria-label', langLabel ? `${langLabel} 코드 복사` : '코드 복사');
  const copyLabel = doc.createTextNode('복사');
  copyBtn.appendChild(copyLabel);
  const setLabel = value => {
    if ('nodeValue' in copyLabel) copyLabel.nodeValue = value;
    else copyLabel.value = value;
  };
  let resetTimer = null;
  copyBtn.addEventListener('click', event => {
    event?.stopPropagation?.();
    let ok = false;
    try {
      if (typeof context?.copyCode === 'function') {
        ok = context.copyCode(cleanBody) !== false;
      } else {
        const writeText = doc?.defaultView?.navigator?.clipboard?.writeText;
        if (typeof writeText === 'function') {
          Promise.resolve(writeText.call(doc.defaultView.navigator.clipboard, cleanBody)).catch(() => {});
          ok = true;
        }
      }
    } catch { ok = false; }
    setLabel(ok ? '복사했습니다' : '복사 실패');
    copyBtn.setAttribute('data-copied', ok ? 'true' : 'error');
    if (resetTimer && typeof globalThis.clearTimeout === 'function') globalThis.clearTimeout(resetTimer);
    if (typeof globalThis.setTimeout === 'function') {
      resetTimer = globalThis.setTimeout(() => {
        resetTimer = null;
        if (copyBtn.isConnected === false) return;
        setLabel('복사');
        if (typeof copyBtn.removeAttribute === 'function') copyBtn.removeAttribute('data-copied');
        else copyBtn.setAttribute('data-copied', 'false');
      }, 1800);
    }
  });
  head.appendChild(copyBtn);
  wrap.appendChild(head);
  const pre = element('pre', 'egd-codex-code-block');
  pre.setAttribute('tabindex', '0');
  const code = element('code', langClass);
  if (cleanBody) code.appendChild(doc.createTextNode(cleanBody));
  pre.appendChild(code);
  wrap.appendChild(pre);
  container.appendChild(wrap);
  return wrap;
}

export function appendMarkdown(container, text, context = {}) {
  text = String(text || '');
  const ctx = context && typeof context === 'object' ? context : {};
  const doc = container.ownerDocument;
  const element = (tag, className) => { const node = doc.createElement(tag); if (className) node.setAttribute('class', className); return node; };
  const literal = (parent, value, breaks = true) => {
    const lines = breaks ? value.split('\n') : [value];
    lines.forEach((line, index) => { if (index) parent.appendChild(element('br')); if (line) parent.appendChild(doc.createTextNode(line)); });
  };
  const render = (parent, tokens) => {
    for (const token of tokens) {
      if (token.type === 'text' || token.type === 'literal') { literal(parent, token.value); continue; }
      if (token.type === 'code') { const code = element('code', 'egd-codex-inline-code'); literal(code, token.value, false); parent.appendChild(code); continue; }
      if (token.children) { const node = element(token.type); render(node, token.children); parent.appendChild(node); continue; }
      const artifact = verifiedFileLink(token.destination, ctx);
      const web = webDestination(token.destination);
      const clickable = artifact && typeof ctx.openArtifact === 'function' || web && typeof ctx.openWeb === 'function';
      const node = element(clickable ? 'a' : 'span', clickable ? 'egd-codex-inline-link' : 'egd-codex-inline-unverified');
      node.setAttribute('title', artifact ? artifact.target.path : web ? token.destination : '연결을 확인하지 않은 참조');
      if (clickable) {
        node.setAttribute('role', 'link'); node.setAttribute('tabindex', '0');
        if (artifact) {
          node.setAttribute('data-testid', 'chat-inline-artifact');
          node.setAttribute('data-artifact-id', artifact.id);
          node.setAttribute('data-answer-id', artifact.answerId);
          node.setAttribute('aria-label', `참조된 파일 열기: ${plainInline(inlineMarkdown(token.label, false))}`);
        } else node.setAttribute('href', token.destination);
        const activate = event => {
          event.preventDefault(); event.stopPropagation();
          if (artifact) { const current = verifiedFileLink(token.destination, ctx); if (current) ctx.openArtifact(current); }
          else ctx.openWeb(token.destination);
        };
        node.addEventListener('click', activate);
        // File references have no href: every activation must use the verified object.
        if (artifact) node.addEventListener('keydown', event => { if (event?.isComposing || event?.keyCode === 229 || event?.which === 229) return; if (event.key === 'Enter') activate(event); });
      } else node.setAttribute('data-verification', 'unverified');
      render(node, inlineMarkdown(token.label, false));
      parent.appendChild(node);
    }
  };
  let last = 0;
  while (last < text.length) {
    const open = text.indexOf('```', last);
    if (open < 0) break;
    let infoEnd = open + 3;
    while (infoEnd < text.length && text[infoEnd] !== '\n' && text[infoEnd] !== '`' && text[infoEnd] !== '~') infoEnd++;
    const bodyStart = text[infoEnd] === '\n' ? infoEnd + 1 : infoEnd;
    const close = text.indexOf('```', bodyStart);
    if (close < 0) break;
    render(container, inlineMarkdown(text.slice(last, open)));
    appendCodeBlock(container, text.slice(bodyStart, close), text.slice(open + 3, infoEnd), ctx);
    last = close + 3;
  }
  render(container, inlineMarkdown(text.slice(last)));
}

// Shows a brief's text with its marks drawn; the text itself stays as it was written.
export function setInlineMarkdown(node, text) {
  const tokens = inlineMarkdown(text, true, true);
  const marked = list => list.some(token => token.children || token.type === 'code' || token.type === 'link' && token.label !== token.destination);
  node.textContent = marked(tokens) ? '' : String(text ?? '');
  if (!marked(tokens)) return node;
  const doc = node.ownerDocument;
  const make = tag => node.namespaceURI && typeof doc.createElementNS === 'function' ? doc.createElementNS(node.namespaceURI, tag) : doc.createElement(tag);
  const draw = (parent, list) => {
    for (const token of list) {
      if (token.children) draw(parent.appendChild(make(token.type)), token.children);
      else if (token.type === 'code') parent.appendChild(make('code')).textContent = token.value;
      else if (token.type === 'link') {
        const label = parent.appendChild(make('span'));
        label.setAttribute('title', token.destination);
        draw(label, inlineMarkdown(token.label, false, true));
      } else parent.appendChild(doc.createTextNode(token.value));
    }
  };
  draw(node, tokens);
  return node;
}

export function plainMarkdownText(text) {
  return plainInline(inlineMarkdown(String(text || '').replace(/```[\s\S]*?```/g, '[code]'))).replace(/\n/g, ' ').trim();
}
