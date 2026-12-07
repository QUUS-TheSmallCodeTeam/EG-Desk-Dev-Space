// Regression and full-scope TDZ audit for eg-desk-surface.uc.js boot path.
// Fails before the Z-C4-tdz-fix with:
//   ReferenceError: Cannot access 'ChatHistoryView' before initialization
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import * as ChatHistoryViewMod from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import * as ChatStateMod from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as BridgePortMod from '../overlay/resources/EGDeskBridgePort.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SURFACE_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');

function readSurfaceSource() {
  return fs.readFileSync(SURFACE_PATH, 'utf8').replace(/\r\n/g, '\n');
}

function createMockModule(uri, { realModules, threadKindCalls }) {
  if (uri === 'chrome://userchrome/content/EGDeskChatHistoryView.sys.mjs') {
    return new Proxy(realModules.ChatHistoryView, {
      get(target, prop, receiver) {
        if (prop === 'threadKindView') {
          return (type) => {
            const view = target.threadKindView(type);
            threadKindCalls.push({ type, label: view?.label });
            return view;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  if (uri === 'chrome://userchrome/content/EGDeskChatState.sys.mjs') {
    return realModules.ChatState;
  }
  if (uri === 'chrome://userchrome/content/EGDeskBridgePort.sys.mjs') {
    return realModules.BridgePort;
  }
  return new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      if (
        prop === 'createOntologyZone'
        || prop === 'createFileCardZone'
        || prop === 'createTerminalZone'
        || prop === 'createAnnotationZone'
      ) {
        return () => new Proxy({}, { get: () => () => {} });
      }
      if (prop === 'createLayerStack') {
        return () => ({ register: () => {}, handleKeydown: () => false, push: () => {}, pop: () => {}, remove: () => {} });
      }
      if (prop === 'watchDesignVirtual') {
        return () => ({ isOn: () => false, subscribe: () => () => {} });
      }
      if (prop === 'displayRootAttributes') {
        return () => ({});
      }
      return new Proxy(function mockFn() { return {}; }, {
        get(_fnTarget, nestedProp) {
          if (nestedProp === 'then') return undefined;
          return () => ({});
        },
      });
    },
  });
}

function runSurfaceTopLevelInVm(source, { readyState = 'loading', exposeHook = false } = {}) {
  const importedUris = [];
  const threadKindCalls = [];
  const consoleWarns = [];
  const consoleErrors = [];
  const loadListeners = [];

  const realModules = {
    ChatHistoryView: ChatHistoryViewMod,
    ChatState: ChatStateMod,
    BridgePort: BridgePortMod,
  };

  const win = {
    crypto: { randomUUID: () => '00000000-0000-4000-8000-000000000000' },
    addEventListener: (ev, fn) => { loadListeners.push({ ev, fn }); },
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 2,
    location: { href: 'chrome://browser/content/browser.xhtml' },
  };
  const doc = {
    readyState,
    documentElement: {
      classList: { add() {}, remove() {}, toggle() {} },
      dataset: {},
      style: { setProperty() {}, removeProperty() {} },
      setAttribute() {},
      removeAttribute() {},
      getAttribute: () => null,
    },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const ctx = vm.createContext({
    window: win,
    document: doc,
    console: {
      log() {},
      debug() {},
      info() {},
      warn(...args) {
        consoleWarns.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' '));
      },
      error(...args) {
        consoleErrors.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(' '));
      },
    },
    ChromeUtils: {
      importESModule(uri) {
        importedUris.push(uri);
        return createMockModule(uri, { realModules, threadKindCalls });
      },
    },
    Services: {
      prefs: {
        prefHasUserValue: () => false,
        getPrefType: () => 0,
        getBoolPref: (_k, d) => d,
        getStringPref: (_k, d) => d,
        getIntPref: (_k, d) => d,
        addObserver: () => {},
      },
      obs: { addObserver: () => {} },
      appinfo: { version: '130.0', OS: 'Darwin', processID: 1234 },
    },
    IOUtils: {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    Event: class Event { constructor(type) { this.type = type; } },
    CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    Map, Set, WeakMap, WeakSet, Proxy, Reflect, Promise, Symbol, Object, Array,
    Number, String, Boolean, Math, Date, JSON, RegExp, Error, TypeError, ReferenceError, RangeError, SyntaxError,
  });
  ctx.globalThis = ctx;
  ctx.self = ctx;

  let codeToRun = source;
  if (exposeHook) {
    const marker = "  if (document.readyState === 'complete') boot();";
    const idx = source.lastIndexOf(marker);
    assert.ok(idx >= 0, 'boot trigger marker must exist');
    const hook = '  globalThis.__bootProbe = { state, defaultCodexThreads, buildThreadSubtitle };\n';
    codeToRun = source.slice(0, idx) + hook + source.slice(idx);
  }

  vm.runInContext(codeToRun, ctx, { filename: 'eg-desk-surface.uc.js' });
  return { importedUris, threadKindCalls, consoleWarns, consoleErrors, loadListeners, probe: ctx.__bootProbe };
}

// Tokenizer supporting comments, strings, nested template literals, and regex literals.
function tokenizeJs(code) {
  const tokens = [];
  const len = code.length;
  let i = 0;
  let line = 1;
  const templateBraceStack = [];
  const isIdentStart = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36 || c > 127;
  const isIdentPart = (c) => isIdentStart(c) || (c >= 48 && c <= 57);
  const regexPrevKeywords = new Set([
    'return', 'throw', 'case', 'in', 'instanceof', 'typeof', 'void', 'delete',
    'new', 'do', 'else', 'yield', 'await', 'of',
  ]);
  const canStartRegex = () => {
    if (tokens.length === 0) return true;
    const prev = tokens[tokens.length - 1];
    if (prev.type === 'punct') return ![']', ')', '}', '++', '--'].includes(prev.value);
    if (prev.type === 'ident') return regexPrevKeywords.has(prev.value);
    return false;
  };
  let braceDepth = 0;

  while (i < len) {
    const ch = code.charCodeAt(i);
    if (ch === 10) { line++; i++; continue; }
    if (ch === 32 || ch === 9 || ch === 13 || ch === 12 || ch === 11) { i++; continue; }
    if (ch === 47 && code.charCodeAt(i + 1) === 47) {
      while (i < len && code.charCodeAt(i) !== 10) i++;
      continue;
    }
    if (ch === 47 && code.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i < len && !(code.charCodeAt(i) === 42 && code.charCodeAt(i + 1) === 47)) {
        if (code.charCodeAt(i) === 10) line++;
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === 39 || ch === 34) {
      const startLine = line;
      const quote = ch;
      i++;
      while (i < len && code.charCodeAt(i) !== quote) {
        if (code.charCodeAt(i) === 92) {
          i++;
          if (i < len) { if (code.charCodeAt(i) === 10) line++; i++; }
        } else {
          if (code.charCodeAt(i) === 10) line++;
          i++;
        }
      }
      if (i < len) i++;
      tokens.push({ type: 'string', value: '""', line: startLine });
      continue;
    }
    if (ch === 96) {
      const startLine = line;
      i++;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) {
          i++;
          if (i < len) { if (code.charCodeAt(i) === 10) line++; i++; }
        } else if (c === 96) {
          i++;
          tokens.push({ type: 'template', value: '``', line: startLine });
          break;
        } else if (c === 36 && code.charCodeAt(i + 1) === 123) {
          i += 2;
          tokens.push({ type: 'template_head', value: '`', line: startLine });
          templateBraceStack.push(braceDepth);
          braceDepth++;
          tokens.push({ type: 'punct', value: '${', line });
          break;
        } else {
          if (c === 10) line++;
          i++;
        }
      }
      continue;
    }
    if (ch === 125 && templateBraceStack.length > 0 && braceDepth - 1 === templateBraceStack[templateBraceStack.length - 1]) {
      braceDepth--;
      templateBraceStack.pop();
      tokens.push({ type: 'punct', value: '}$', line });
      i++;
      const startLine = line;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) {
          i++;
          if (i < len) { if (code.charCodeAt(i) === 10) line++; i++; }
        } else if (c === 96) {
          i++;
          tokens.push({ type: 'template_tail', value: '`', line: startLine });
          break;
        } else if (c === 36 && code.charCodeAt(i + 1) === 123) {
          i += 2;
          tokens.push({ type: 'template_mid', value: '`', line: startLine });
          templateBraceStack.push(braceDepth);
          braceDepth++;
          tokens.push({ type: 'punct', value: '${', line });
          break;
        } else {
          if (c === 10) line++;
          i++;
        }
      }
      continue;
    }
    if (ch === 47 && canStartRegex()) {
      const startLine = line;
      i++;
      let inClass = false;
      while (i < len) {
        const c = code.charCodeAt(i);
        if (c === 92) i += 2;
        else if (c === 91) { inClass = true; i++; }
        else if (c === 93) { inClass = false; i++; }
        else if (c === 47 && !inClass) {
          i++;
          while (i < len && isIdentPart(code.charCodeAt(i))) i++;
          break;
        } else if (c === 10) {
          break;
        } else {
          i++;
        }
      }
      tokens.push({ type: 'regex', value: '//', line: startLine });
      continue;
    }
    if ((ch >= 48 && ch <= 57) || (ch === 46 && code.charCodeAt(i + 1) >= 48 && code.charCodeAt(i + 1) <= 57)) {
      const startLine = line;
      let val = '';
      while (i < len && (isIdentPart(code.charCodeAt(i)) || code.charCodeAt(i) === 46)) val += code[i++];
      tokens.push({ type: 'number', value: val, line: startLine });
      continue;
    }
    if (isIdentStart(ch)) {
      const startLine = line;
      let val = '';
      while (i < len && isIdentPart(code.charCodeAt(i))) val += code[i++];
      tokens.push({ type: 'ident', value: val, line: startLine });
      continue;
    }
    const startLine = line;
    const three = code.slice(i, i + 3);
    const two = code.slice(i, i + 2);
    if (['===', '!==', '...', '>>>', '||=', '&&=', '??=', '**='].includes(three)) {
      tokens.push({ type: 'punct', value: three, line: startLine });
      i += 3;
      continue;
    }
    if (['=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '**', '<<', '>>'].includes(two)) {
      tokens.push({ type: 'punct', value: two, line: startLine });
      i += 2;
      continue;
    }
    const one = code[i++];
    if (one === '{') braceDepth++;
    if (one === '}') braceDepth--;
    tokens.push({ type: 'punct', value: one, line: startLine });
  }
  return tokens;
}

function analyzeTopLevelTdz(source) {
  const tokens = tokenizeJs(source);
  let iifeStart = -1;
  for (let k = 0; k < 20; k++) {
    if (tokens[k]?.type === 'punct' && tokens[k].value === '{') { iifeStart = k; break; }
  }
  assert.ok(iifeStart >= 0, 'top-level IIFE opening brace not found');
  let iifeEnd = -1;
  {
    let b = 0;
    for (let k = iifeStart; k < tokens.length; k++) {
      if (tokens[k].type === 'punct') {
        if (tokens[k].value === '{' || tokens[k].value === '${') b++;
        else if (tokens[k].value === '}' || tokens[k].value === '}$') {
          b--;
          if (b === 0) { iifeEnd = k; break; }
        }
      }
    }
  }
  assert.ok(iifeEnd > iifeStart, 'top-level IIFE closing brace not found');

  const topDecls = [];
  const topStmts = [];
  const topFunctions = new Map();

  let k = iifeStart + 1;
  while (k < iifeEnd) {
    const stmtStart = k;
    const t = tokens[k];
    const startLine = t.line;
    if (t.type === 'punct' && t.value === ';') { k++; continue; }

    if (
      (t.type === 'ident' && t.value === 'function' && tokens[k + 1]?.type === 'ident')
      || (t.type === 'ident' && t.value === 'async' && tokens[k + 1]?.type === 'ident' && tokens[k + 1].value === 'function' && tokens[k + 2]?.type === 'ident')
    ) {
      const fnName = t.value === 'async' ? tokens[k + 2].value : tokens[k + 1].value;
      let p = 0;
      while (k < iifeEnd && !(tokens[k].type === 'punct' && tokens[k].value === '{' && p === 0)) {
        if (tokens[k].type === 'punct' && tokens[k].value === '(') p++;
        else if (tokens[k].type === 'punct' && tokens[k].value === ')') p--;
        k++;
      }
      let b = 1;
      k++;
      while (k < iifeEnd && b > 0) {
        if (tokens[k].type === 'punct' && (tokens[k].value === '{' || tokens[k].value === '${')) b++;
        else if (tokens[k].type === 'punct' && (tokens[k].value === '}' || tokens[k].value === '}$')) b--;
        k++;
      }
      topFunctions.set(fnName, { name: fnName, startTok: stmtStart, endTok: k - 1, startLine, endLine: tokens[k - 1].line });
      topDecls.push({ kind: 'function', name: fnName, line: startLine, tokIdx: stmtStart });
      continue;
    }

    if (t.type === 'ident' && t.value === 'class' && tokens[k + 1]?.type === 'ident') {
      const className = tokens[k + 1].value;
      while (k < iifeEnd && !(tokens[k].type === 'punct' && tokens[k].value === '{')) k++;
      let b = 1;
      k++;
      while (k < iifeEnd && b > 0) {
        if (tokens[k].type === 'punct' && (tokens[k].value === '{' || tokens[k].value === '${')) b++;
        else if (tokens[k].type === 'punct' && (tokens[k].value === '}' || tokens[k].value === '}$')) b--;
        k++;
      }
      topDecls.push({ kind: 'class', name: className, line: startLine, tokIdx: stmtStart, stmtStart, stmtEnd: k - 1 });
      topStmts.push({ kind: 'class', names: [className], startLine, startTok: stmtStart, endTok: k - 1 });
      continue;
    }

    if (t.type === 'ident' && ['const', 'let', 'var'].includes(t.value)) {
      const declKind = t.value;
      const names = [];
      const initRanges = [];
      let b = 0, p = 0, br = 0;
      let inInit = false, initStart = -1, expectingName = true;
      k++;
      while (k < iifeEnd) {
        const tk = tokens[k];
        if (tk.type === 'punct' && (tk.value === '{' || tk.value === '${')) { b++; k++; continue; }
        if (tk.type === 'punct' && (tk.value === '}' || tk.value === '}$')) { b--; k++; continue; }
        if (tk.type === 'punct' && tk.value === '(') { p++; k++; continue; }
        if (tk.type === 'punct' && tk.value === ')') { p--; k++; continue; }
        if (tk.type === 'punct' && tk.value === '[') { br++; k++; continue; }
        if (tk.type === 'punct' && tk.value === ']') { br--; k++; continue; }
        if (b === 0 && p === 0 && br === 0) {
          if (tk.type === 'punct' && tk.value === ';') {
            if (inInit) initRanges.push([initStart, k - 1]);
            k++;
            break;
          }
          if (tk.type === 'punct' && tk.value === '=' && !inInit) {
            inInit = true; initStart = k + 1; k++; continue;
          }
          if (tk.type === 'punct' && tk.value === ',' && inInit) {
            initRanges.push([initStart, k - 1]);
            inInit = false; expectingName = true; k++; continue;
          }
          if (!inInit && expectingName && tk.type === 'ident') {
            names.push({ name: tk.value, line: tk.line, tokIdx: k });
            expectingName = false; k++; continue;
          }
          if (!inInit && tk.type === 'punct' && tk.value === ',') {
            expectingName = true; k++; continue;
          }
        } else if (!inInit && (b === 1 || br === 1) && p === 0) {
          if (tk.type === 'ident' && !(tokens[k + 1]?.type === 'punct' && tokens[k + 1].value === ':')) {
            names.push({ name: tk.value, line: tk.line, tokIdx: k });
          }
        }
        k++;
      }
      const stmtEnd = k - 1;
      for (const n of names) {
        topDecls.push({ kind: declKind, name: n.name, line: n.line, tokIdx: n.tokIdx, stmtStart, stmtEnd });
      }
      topStmts.push({ kind: declKind, names: names.map((n) => n.name), startLine, startTok: stmtStart, endTok: stmtEnd, initRanges });
      continue;
    }

    if (t.type === 'ident' && ['if', 'try', 'for', 'while', 'switch'].includes(t.value)) {
      const kind = t.value;
      let b = 0, p = 0, br = 0;
      while (k < iifeEnd) {
        const tk = tokens[k];
        if (tk.type === 'punct' && (tk.value === '{' || tk.value === '${')) { b++; k++; continue; }
        if (tk.type === 'punct' && (tk.value === '}' || tk.value === '}$')) {
          b--; k++;
          if (b === 0 && p === 0 && br === 0) {
            const nxt = tokens[k];
            if (nxt?.type === 'ident' && ['else', 'catch', 'finally'].includes(nxt.value)) continue;
            break;
          }
          continue;
        }
        if (tk.type === 'punct' && tk.value === '(') { p++; k++; continue; }
        if (tk.type === 'punct' && tk.value === ')') { p--; k++; continue; }
        if (tk.type === 'punct' && tk.value === '[') { br++; k++; continue; }
        if (tk.type === 'punct' && tk.value === ']') { br--; k++; continue; }
        if (b === 0 && p === 0 && br === 0 && tk.type === 'punct' && tk.value === ';') {
          k++;
          if (tokens[k]?.type === 'ident' && tokens[k].value === 'else') continue;
          break;
        }
        k++;
      }
      topStmts.push({ kind, startLine, startTok: stmtStart, endTok: k - 1 });
      continue;
    }

    let b = 0, p = 0, br = 0;
    while (k < iifeEnd) {
      const tk = tokens[k];
      if (tk.type === 'punct' && (tk.value === '{' || tk.value === '${')) { b++; k++; continue; }
      if (tk.type === 'punct' && (tk.value === '}' || tk.value === '}$')) { b--; k++; continue; }
      if (tk.type === 'punct' && tk.value === '(') { p++; k++; continue; }
      if (tk.type === 'punct' && tk.value === ')') { p--; k++; continue; }
      if (tk.type === 'punct' && tk.value === '[') { br++; k++; continue; }
      if (tk.type === 'punct' && tk.value === ']') { br--; k++; continue; }
      if (b === 0 && p === 0 && br === 0 && tk.type === 'punct' && tk.value === ';') { k++; break; }
      k++;
    }
    if (k === stmtStart) k++;
    topStmts.push({ kind: 'expr', startLine, startTok: stmtStart, endTok: k - 1 });
  }

  const lexicalMap = new Map();
  for (const d of topDecls) {
    if (['const', 'let', 'class'].includes(d.kind)) lexicalMap.set(d.name, d);
  }

  function extractSyncRefs(startTok, endTok) {
    const refs = [];
    const calls = [];
    let i = startTok;
    while (i <= endTok) {
      const tk = tokens[i];
      const isFnExpr = (tk.type === 'ident' && tk.value === 'function')
        || (tk.type === 'ident' && tk.value === 'async' && tokens[i + 1]?.type === 'ident' && tokens[i + 1].value === 'function');
      if (isFnExpr) {
        let j = i, p = 0;
        while (j <= endTok && !(tokens[j].type === 'punct' && tokens[j].value === '{' && p === 0)) {
          if (tokens[j].type === 'punct' && tokens[j].value === '(') p++;
          else if (tokens[j].type === 'punct' && tokens[j].value === ')') p--;
          j++;
        }
        if (j <= endTok) {
          const bodyStart = j + 1;
          let b = 1;
          j++;
          while (j <= endTok && b > 0) {
            if (tokens[j].type === 'punct' && (tokens[j].value === '{' || tokens[j].value === '${')) b++;
            else if (tokens[j].type === 'punct' && (tokens[j].value === '}' || tokens[j].value === '}$')) b--;
            j++;
          }
          let after = j;
          if (tokens[after]?.type === 'punct' && tokens[after].value === ')') after++;
          if (tokens[after]?.type === 'punct' && tokens[after].value === '(') {
            const sub = extractSyncRefs(bodyStart, j - 2);
            refs.push(...sub.refs);
            calls.push(...sub.calls);
          }
          i = j;
          continue;
        }
      }
      if (tk.type === 'punct' && tk.value === '=>') {
        if (tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '{') {
          let j = i + 2, b = 1;
          while (j <= endTok && b > 0) {
            if (tokens[j].type === 'punct' && (tokens[j].value === '{' || tokens[j].value === '${')) b++;
            else if (tokens[j].type === 'punct' && (tokens[j].value === '}' || tokens[j].value === '}$')) b--;
            j++;
          }
          let after = j;
          if (tokens[after]?.type === 'punct' && tokens[after].value === ')') after++;
          if (tokens[after]?.type === 'punct' && tokens[after].value === '(') {
            const sub = extractSyncRefs(i + 2, j - 2);
            refs.push(...sub.refs);
            calls.push(...sub.calls);
          }
          i = j;
          continue;
        }
        let j = i + 1, b = 0, p = 0, br = 0;
        while (j <= endTok) {
          const t2 = tokens[j];
          if (t2.type === 'punct') {
            if (t2.value === '{' || t2.value === '${') b++;
            else if (t2.value === '}' || t2.value === '}$') { if (b === 0) break; b--; }
            else if (t2.value === '(') p++;
            else if (t2.value === ')') { if (p === 0) break; p--; }
            else if (t2.value === '[') br++;
            else if (t2.value === ']') { if (br === 0) break; br--; }
            else if (b === 0 && p === 0 && br === 0 && (t2.value === ',' || t2.value === ';')) break;
          }
          j++;
        }
        i = j;
        continue;
      }
      if (tk.type === 'ident') {
        const prev = tokens[i - 1];
        const next = tokens[i + 1];
        const isProp = prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.');
        const isObjKey = next?.type === 'punct' && next.value === ':' && prev?.type === 'punct' && ['{', ',', ';'].includes(prev.value);
        if (!isProp && !isObjKey) {
          const isTypeof = prev?.type === 'ident' && prev.value === 'typeof';
          refs.push({ name: tk.value, line: tk.line, isTypeof });
          if (next?.type === 'punct' && (next.value === '(' || next.value === '?.')) {
            calls.push({ name: tk.value, line: tk.line });
          }
        }
      }
      i++;
    }
    return { refs, calls };
  }

  const fnInfo = new Map();
  for (const [name, fn] of topFunctions.entries()) {
    let j = fn.startTok;
    while (j <= fn.endTok && !(tokens[j].type === 'punct' && tokens[j].value === '{')) j++;
    const locals = new Set();
    let p = fn.startTok;
    while (p < j && !(tokens[p].type === 'punct' && tokens[p].value === '(')) p++;
    for (let q = p + 1; q < j; q++) if (tokens[q].type === 'ident') locals.add(tokens[q].value);
    for (let q = j + 1; q < fn.endTok; q++) {
      if (tokens[q].type === 'ident' && ['const', 'let', 'var', 'function', 'class'].includes(tokens[q].value) && tokens[q + 1]?.type === 'ident') {
        locals.add(tokens[q + 1].value);
      }
    }
    const { refs, calls } = extractSyncRefs(j + 1, fn.endTok - 1);
    fnInfo.set(name, {
      ...fn,
      refs: refs.filter((r) => !locals.has(r.name)),
      calls: calls.filter((c) => !locals.has(c.name) && topFunctions.has(c.name)),
    });
  }

  const bootPathTdz = [];
  for (const stmt of topStmts) {
    const ranges = stmt.initRanges || [[stmt.startTok, stmt.endTok]];
    const directRefs = [];
    const directCalls = [];
    for (const [a, b] of ranges) {
      const { refs, calls } = extractSyncRefs(a, b);
      directRefs.push(...refs);
      directCalls.push(...calls);
    }
    for (const r of directRefs) {
      const decl = lexicalMap.get(r.name);
      if (decl && decl.stmtStart >= stmt.startTok) {
        bootPathTdz.push(`direct L${stmt.startLine} -> ${r.name}@L${r.line} (${decl.kind} @L${decl.line})`);
      }
    }
    const visited = new Set();
    const queue = directCalls.filter((c) => topFunctions.has(c.name)).map((c) => ({ fn: c.name, chain: [`${c.name}@L${c.line}`] }));
    while (queue.length > 0) {
      const { fn, chain } = queue.shift();
      if (visited.has(fn)) continue;
      visited.add(fn);
      const info = fnInfo.get(fn);
      if (!info) continue;
      for (const r of info.refs) {
        const decl = lexicalMap.get(r.name);
        if (decl && decl.stmtStart >= stmt.startTok) {
          bootPathTdz.push(`transitive L${stmt.startLine} (${chain.join(' -> ')}) -> ${r.isTypeof ? 'typeof ' : ''}${r.name}@L${r.line} (${decl.kind} @L${decl.line})`);
        }
      }
      for (const c of info.calls) {
        if (!visited.has(c.name)) queue.push({ fn: c.name, chain: [...chain, `${c.name}@L${c.line}`] });
      }
    }
  }

  // Find every top-level `const X = ChromeUtils.importESModule(...)` and ensure no reference (direct or typeof) appears above its declaration.
  const importConsts = [];
  for (const stmt of topStmts) {
    if (stmt.kind !== 'const' || stmt.names.length !== 1 || !stmt.initRanges?.length) continue;
    const [a, b] = stmt.initRanges[0];
    let hasImportCall = false;
    for (let q = a; q <= b - 2; q++) {
      if (
        tokens[q].type === 'ident' && tokens[q].value === 'ChromeUtils'
        && tokens[q + 1].type === 'punct' && tokens[q + 1].value === '.'
        && tokens[q + 2].type === 'ident' && tokens[q + 2].value === 'importESModule'
      ) {
        hasImportCall = true;
        break;
      }
    }
    if (hasImportCall) {
      const decl = lexicalMap.get(stmt.names[0]);
      if (decl) importConsts.push(decl);
    }
  }

  const importBeforeDecl = [];
  const importConstByName = new Map(importConsts.map((d) => [d.name, d]));
  for (let idx = iifeStart + 1; idx < iifeEnd; idx++) {
    const tk = tokens[idx];
    if (tk.type !== 'ident') continue;
    const decl = importConstByName.get(tk.value);
    if (!decl || idx >= decl.stmtStart) continue;
    const prev = tokens[idx - 1];
    const next = tokens[idx + 1];
    const isProp = prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.');
    const isObjKey = next?.type === 'punct' && next.value === ':' && prev?.type === 'punct' && ['{', ',', ';'].includes(prev.value);
    if (isProp || isObjKey) continue;
    const isTypeof = prev?.type === 'ident' && prev.value === 'typeof';
    importBeforeDecl.push(`${isTypeof ? 'typeof ' : ''}${tk.value}@L${tk.line} before const ${decl.name}@L${decl.line}`);
  }

  return { bootPathTdz, importBeforeDecl, topFunctionCount: topFunctions.size, importConstCount: importConsts.length };
}

test('eg-desk-surface.uc.js top-level IIFE boots cleanly in mock ChromeUtils/window VM without TDZ ReferenceError', () => {
  const source = readSurfaceSource();
  const result = runSurfaceTopLevelInVm(source, { readyState: 'loading', exposeHook: true });

  assert.equal(result.consoleErrors.length, 0, `unexpected console.error during top-level init: ${result.consoleErrors.join('; ')}`);
  assert.ok(result.importedUris.includes('chrome://userchrome/content/EGDeskChatHistoryView.sys.mjs'), 'ChatHistoryView module must be imported');
  assert.ok(result.loadListeners.some((l) => l.ev === 'load'), 'boot load listener must be registered');

  // Verify initial state.codex.threads and buildThreadSubtitle used ChatHistoryView with zero-diff copy.
  assert.ok(result.threadKindCalls.some((c) => c.type === 'dm' && c.label === 'Agent DM'), 'defaultCodexThreads must resolve DM label via ChatHistoryView');
  const initialThreads = result.probe.state.codex.threads;
  assert.equal(initialThreads.length, 1);
  assert.equal(initialThreads[0].subtitle, 'Agent DM · Codex');
  assert.equal(result.probe.buildThreadSubtitle('dm', ['나', '도우미']), 'Agent DM · 도우미');
  assert.equal(result.probe.buildThreadSubtitle('group', ['나', 'A', 'B']), 'Board Thread · 멤버 3명');
  assert.equal(result.probe.defaultCodexThreads('Agent')[0].subtitle, 'Agent DM · Agent');
});

test('static full-file audit: zero top-level boot-path TDZ violations and zero references before const ChromeUtils.importESModule declarations', () => {
  const source = readSurfaceSource();
  const analysis = analyzeTopLevelTdz(source);

  assert.ok(analysis.topFunctionCount > 1000, `expected >1000 top-level functions, got ${analysis.topFunctionCount}`);
  assert.ok(analysis.importConstCount >= 40, `expected >=40 top-level importESModule consts, got ${analysis.importConstCount}`);
  assert.deepEqual(analysis.bootPathTdz, [], `boot-path TDZ violations found:\n${analysis.bootPathTdz.join('\n')}`);
  assert.deepEqual(analysis.importBeforeDecl, [], `references before const ChromeUtils.importESModule declarations:\n${analysis.importBeforeDecl.join('\n')}`);
});

test('declaration order invariant: ChatHistoryView is declared before buildThreadSubtitle, defaultCodexThreads, and state', () => {
  const source = readSurfaceSource();
  const importIdx = source.indexOf("const ChatHistoryView = ChromeUtils.importESModule('chrome://userchrome/content/EGDeskChatHistoryView.sys.mjs');");
  const buildSubIdx = source.indexOf('  function buildThreadSubtitle(');
  const defaultThreadsIdx = source.indexOf('  function defaultCodexThreads(');
  const stateIdx = source.indexOf('  const state = {');

  assert.ok(importIdx >= 0, 'ChatHistoryView import declaration must exist');
  assert.ok(buildSubIdx > importIdx, 'ChatHistoryView must be declared before buildThreadSubtitle');
  assert.ok(defaultThreadsIdx > importIdx, 'ChatHistoryView must be declared before defaultCodexThreads');
  assert.ok(stateIdx > importIdx, 'ChatHistoryView must be declared before state');
});
